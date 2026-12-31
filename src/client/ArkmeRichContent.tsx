// PARITY_SPEC: docs/feature-parity/desktop-image-preview-window.md
import { arkmeMailMiniApp } from './mail-miniapp-controller.js'
import { arkmeWallClockIso } from './display-time-zone.js'
import { ArkmeCloseButton } from './ArkmeCloseButton.js'
import { ImageSquare } from '@phosphor-icons/react/dist/icons/ImageSquare'
import { VideoCamera } from '@phosphor-icons/react/dist/icons/VideoCamera'
import { WarningCircle } from '@phosphor-icons/react/dist/icons/WarningCircle'
import { TeamRepresentationBadge } from './TeamRepresentationBadge.js'
import { useMessageTextSelectionTarget, type MessageSelectionTarget } from './ArkmeMessageTextSelection.js'
import { SelectedTextSelfNoteContent } from './SelectedTextSelfNoteContent.js'
import { selectedTextNotePresentation } from '../selected-text-note.js'
import { arkmeMessageCopyText } from './message-copy-text.js'
import { ArkmeMediaAccessContext, useArkmeMediaUrl, type ArkmeMediaAccess,type ArkmeMediaReadState } from './media-access.js'
import { isAdmittedBrowserMediaUrl, renderAdmittedMediaImage } from './admitted-media-image.js'
import { runArkmeBrowserMediaSlot } from '../sdk/browser-request-admission.js'
import {TeamGalleryImage} from './team-gallery-image.js'
import { mediaPresentationStore, teamGalleryThumbnailUrl } from './media-presentation-store.js'
import { openLongArticleWindow } from './long-article-window.js'
import { AttachmentPreviewSurface, AttachmentPreviewImageContext, type AttachmentPreviewImages, attachmentPreviewBridge, attachmentPreviewFit, attachmentPreviewRevealOpener, nextAttachmentPreviewFitGeneration, showAttachmentPreview, closeAttachmentPreview, closeAttachmentPreviewSource, type AttachmentPreviewShowOptions } from './attachment-preview-window.js'
import {ArkmeAttachmentNavigationContext,attachmentNavigationBlockKey,attachmentNavigationBlocksEqual,isAttachmentNavigationBlock,type ArkmeAttachmentNavigation,type ArkmeAttachmentNavigationEntry,type ArkmeAttachmentPreviewMeta} from './attachment-preview-navigation.js'
import {
  clampImagePan,
  clampImageZoomScale,
  computeAdaptiveImageContentSize,
  computeImageFitScale,
  computeImageZoomBounds,
  normalizeWheelZoomFactor,
  PREVIEW_NATIVE_TITLEBAR_HEIGHT,
  rotateImagePreview,
  rotatedImageDimensions,
  zoomAroundViewportPoint,
  type ImagePreviewRotation,
} from './image-preview-transform.js'
import { ArkmeMediaPreviewCaption, ArkmeMediaPreviewHeader, ArkmeMediaPreviewZoomAndRotateControls } from './ArkmeMediaPreviewChrome.js'
import { tr, useArkmeLocale } from './locale.js'
import { useArkmeLivePhotoPlayback } from './live-photo-playback.js'
import { ArkmeLivePhotoBadge } from './ArkmeLivePhotoBadge.js'
import { arkmeMarkdownPlainText } from '../markdown.js'
import { preserveTextTogglePosition } from './preserve-text-toggle-position.js'
import { ArkmeMarkdownBody } from './ArkmeMarkdownBody.js'
import { ArkmeShareLinkPreview } from './ArkmeShareLinkPreview.js'
import { parseShareLink } from '../share-link-preview.js'
import { ArkmeDocsLinkCard } from './ArkmeDocsLinkCard.js'
import { ArkmeDingTalkBindNoticeCard } from './ArkmeDingTalkBoundViews.js'
import { collectDocsLinkTargets } from '../docs-contract.js'
import { useCallback, useContext, useEffect, useId, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore, type CSSProperties, type MouseEvent as ReactMouseEvent, type PointerEvent as ReactPointerEvent } from 'react'
import { ArkmeAttachmentTooltip } from './ArkmeAttachmentTooltip.js'
import { createPortal } from 'react-dom'
import { ArkmeFileIcon } from './ArkmeFileIcon.js'
import { ArkmeStickerDetailModal } from './ArkmeStickerDetailModal.js'
import { ArkmeStickerMedia } from './ArkmeStickerMedia.js'
import type { StickerPackAuthorView, StickerWorkshopStarterContext } from '../sticker-pack-contract.js'
import { arkmeTheme } from './arkme-theme.js'
import { arkmeConversationMessageText } from './conversation-message-presentation.js'
import { ARKME_DEFAULT_SHARE_WEBSITE } from '../types.js'
import type {
  ArkmeContentBlock, ArkmeLinkMetadata, ArkmeLongArticleDetail, ArkmeRelatedRecordingItem,
  ArkmeSharedRecordingPreview, ArkmeTimelineItem, ArkmeTimelineMentionTarget, ArkmeUploadedAsset,
} from '../types.js'
import { callArkme } from './api.js'
import { ArkmeCallRecordContent } from './ArkmeCallRecordContent.js'
import { ArkmeLongArticleBody } from './ArkmeLongArticleBody.js'
import { ArkmeLongArticleDialog, ArkmeLongArticleSnapshotDialog } from './ArkmeLongArticleDialog.js'
import { ArkmeVoiceContent, arkmeVoiceMediaUrl } from './ArkmeVoiceContent.js'
import {
  ArkmeFileActionNavButton, ArkmeFileActionToast, ArkmeFileViewer, ArkmeFileActions,
  arkmeLocalFileUrl, arkmeFileSize, arkmeCanPreviewFile, useArkmeFileActionNotice, useArkmeOriginal,
} from './ArkmeFileViewer.js'
import { arkmeCanInlineLocalFile, arkmeVisibleUploadFraction } from '../file-transfer-contract.js'
import { createArkmeSdk } from '../sdk/index.js'
import { ArkmeRichText, type ArkmeEntityMentionClickHandler, type ArkmeMentionClickHandler, type ArkmeMentionClickPredicate } from './ArkmeRichText.js'
import type { VerifiedRecordEntitySpan } from './entity-highlight-matcher.js'
import { useReadMentionMembers } from './mention-read-status.js'
import { arkmeEmojiPlainText } from './arkme-emoji.js'
import type { ArkmeLinkLabelMode, ArkmeLinkRenderer } from './ArkmeLinkText.js'
import { retainPartialTimelineMedia } from './timeline-media.js'
import { galleryImageDimensions, rememberGalleryImageDimensions, isLongGalleryImage, singleGalleryImageSize, type GalleryImageDimensions } from './media-gallery-layout.js'
import { arkmeAuthStore } from './auth-store.js'
import { recordingForwardItem, recordingShareTitle } from '../recording-forward-presentation.js'
import { registerClientAccountReset } from './client-account-reset.js'
import { forgetVideoPreviewFrame, rememberVideoPreviewFrame, videoPreviewAccountKey, videoPreviewFrame } from './video-preview-frame.js'
import { canPlayHevc, createVideoFallbackErrorHandler, getCachedHevcCapability, selectVideoVariantSource } from './video-codec-guard.js'

const mediaRoute = '/arkme-self/api/media'
const textCollapseCharacterThreshold = 300
const textCollapseNewlineThreshold = 5
const textCollapseMaxLines = 5
const mediaGap = 5
const fileSdk = createArkmeSdk()

const styles: Record<string, CSSProperties> = {
  stack: { width: 'max-content', maxWidth: '100%', display: 'flex', flexDirection: 'column', alignItems: 'flex-start', gap: 8 },
  text: arkmeConversationMessageText,
  collapsedText: { display: '-webkit-box', overflow: 'hidden', WebkitBoxOrient: 'vertical', WebkitLineClamp: textCollapseMaxLines },
  textFrame: { position: 'relative', width: '100%', maxWidth: '100%' },
  textFade: { position: 'absolute', right: 0, bottom: 22, left: 0, height: 28, pointerEvents: 'none', background: 'linear-gradient(180deg, rgba(255,255,255,0), var(--arkme-bubble-fade, rgba(238,243,255,.96)))' },
  collapseToggle: { display: 'block', marginLeft: 'auto', border: 0, padding: '2px 0', background: 'transparent', color: 'var(--dsw-alias-label-tertiary, #9097a1)', cursor: 'pointer', font: 'inherit', fontSize: 12, lineHeight: '18px' },
  mediaGrid: { display: 'grid', gap: mediaGap, maxWidth: '100%' },
  mediaTile: { position: 'relative', display: 'block', width: '100%', aspectRatio: '1', overflow: 'hidden', border: 0, padding: 0, borderRadius: 8, background: 'rgba(127,127,127,.10)', cursor: 'pointer' },
  mediaImage: { display: 'block', width: '100%', height: '100%', objectFit: 'cover' },
  sticker: { display: 'block', width: 148, maxWidth: '42vw', height: 148, maxHeight: '24vh', objectFit: 'contain', cursor: 'pointer' },
  videoPreview: { display: 'block', width: '100%', height: '100%', objectFit: 'contain', background: '#111', pointerEvents: 'none' },
  videoBadge: { position: 'absolute', left: 6, bottom: 6, display: 'inline-flex', alignItems: 'center', gap: 4, padding: '2px 5px', borderRadius: 6, background: 'rgba(0,0,0,.62)', color: '#fff', fontSize: 10, lineHeight: '14px' },
  file: { width: 'max-content', maxWidth: '100%', minWidth: 0, minHeight: 48, display: 'flex', alignItems: 'center', gap: 10, padding: '4px 0', boxSizing: 'border-box', borderRadius: 8, color: 'inherit', background: 'transparent', textDecoration: 'none' },
  fileIconBox: { width: 40, height: 40, flex: 'none', display: 'grid', placeItems: 'center' },
  fileName: { minWidth: 0, display: 'block', overflow: 'hidden', whiteSpace: 'nowrap', textOverflow: 'ellipsis', fontSize: 12, lineHeight: '18px' },
  article: { width: 400, maxWidth: '100%', display: 'flex', flexDirection: 'column', padding: 0, boxSizing: 'border-box', borderRadius: 0, background: 'transparent', color: 'inherit' },
  articleButton: { border: 0, font: 'inherit', textAlign: 'left', cursor: 'pointer' },
  articleHeading: { display: 'flex', alignItems: 'center', gap: 6 },
  articleIcon: { width: 16, height: 16, flex: 'none', color: 'var(--dsw-alias-state-business-primary, #8295e8)' },
  articleTitle: { margin: 0, minWidth: 0, display: '-webkit-box', overflow: 'hidden', WebkitBoxOrient: 'vertical', WebkitLineClamp: 2, overflowWrap: 'anywhere', fontSize: 15, lineHeight: '22px', fontWeight: 600 },
  articlePreview: { maxWidth: '100%', margin: '8px 0 0', display: '-webkit-box', overflow: 'hidden', WebkitBoxOrient: 'vertical', overflowWrap: 'anywhere', color: 'var(--dsw-alias-label-secondary, #68707c)', fontSize: 14, lineHeight: '20px' },
  articleMeta: { margin: '8px 0 0', display: 'inline-flex', alignItems: 'center', gap: 4, color: 'var(--dsw-alias-label-tertiary, #9097a1)', fontSize: 12, lineHeight: '14px' },
  articleWordIcon: { width: 14, height: 14, flex: 'none' },
  forwardCard: { width: '100%', minWidth: 0, overflow: 'hidden', color: arkmeTheme.text },
  forwardTitle: { margin: 0, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap', fontSize: 14, lineHeight: '22px', fontWeight: 600 },
  forwardLines: { marginTop: 7, display: 'flex', flexDirection: 'column', gap: 0 },
  forwardLine: { margin: 0, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap', color: arkmeTheme.secondary, fontSize: 13, lineHeight: 1.65 },
  sharedRecordingCard: { width: '100%', minWidth: 0, overflow: 'hidden', color: arkmeTheme.text },
  sharedRecordingTop: { display: 'flex', alignItems: 'baseline', gap: 8, minWidth: 0 },
  sharedRecordingTitle: { flex: 1, minWidth: 0, margin: 0, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap', fontSize: 14, lineHeight: 1.35, fontWeight: 600 },
  sharedRecordingTime: { flex: 'none', color: arkmeTheme.tertiary, fontSize: 12, lineHeight: '16px' },
  sharedRecordingSummary: { margin: '6px 0 0', display: '-webkit-box', overflow: 'hidden', WebkitBoxOrient: 'vertical', WebkitLineClamp: 2, color: arkmeTheme.secondary, fontSize: 13, lineHeight: 1.45 },
  sharedRecordingParticipants: { margin: '7px 0 0', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap', color: arkmeTheme.tertiary, fontSize: 12, lineHeight: 1.3 },
  inlineLink: { display: 'inline-flex', alignItems: 'baseline', gap: 4, maxWidth: '100%', color: 'var(--dsw-alias-state-business-primary, #007aff)', textDecoration: 'none', cursor: 'pointer', verticalAlign: 'baseline' },
  inlineLinkTitle: { minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' },
  inlineRawLinkTitle: { minWidth: 0, overflowWrap: 'anywhere', wordBreak: 'break-word', whiteSpace: 'normal' },
  previewOverlay: { position: 'fixed', inset: 0, zIndex: 1000, display: 'grid', placeItems: 'center', padding: '20px 10px', boxSizing: 'border-box', background: 'rgba(0,0,0,.5)' },
  previewBody: { position: 'relative', width: '100%', height: '100%', minWidth: 0, minHeight: 0 },
  previewStage: { position: 'absolute', top: 30, left: 0, right: 0, bottom: 52, overflow: 'hidden', borderRadius: 12 },
  previewViewport: { width: '100%', height: '100%', overflowX: 'hidden', overscrollBehavior: 'contain', touchAction: 'none' },
  previewCanvasContained: { width: '100%', height: '100%', overflow: 'hidden' },
  previewCanvasWidth: { width: '100%', minHeight: '100%', display: 'block' },
  previewImageContained: { display: 'block', width: '100%', height: '100%', objectFit: 'contain', userSelect: 'none' },
  previewImageWidth: { display: 'block', width: '100%', height: 'auto', userSelect: 'none' },
  previewMedia: { display: 'block', width: '100%', height: '100%', objectFit: 'contain', userSelect: 'none' },
  previewClose: { position: 'absolute', top: 0, right: 8, width: 28, height: 28, display: 'grid', placeItems: 'center', padding: 0, border: 0, borderRadius: '50%', background: 'transparent', color: 'rgba(255,255,255,.92)', cursor: 'pointer' },
  previewActions: { position: 'absolute', left: 0, right: 0, bottom: 10, height: 30, display: 'flex', alignItems: 'center', justifyContent: 'center', color: '#fff' },
  previewActionWideGap: { width: 24, flex: 'none' },
  previewActionPair: { gap: 12 },
  previewActionToast: { position: 'fixed', inset: 0, alignItems: 'center', zIndex: 1 },
}

function ensureUrlScheme(value: string): string {
  return /^https?:\/\//iu.test(value) ? value : `https://${value}`
}

function linkHostCandidates(shareWebsite: string): Set<string> {
  const shortLinkHost = 'ji' + 'wo.cc'
  const hosts = new Set([shortLinkHost, `www.${shortLinkHost}`, 'app.arkme.ai'])
  try {
    const parsed = new URL(ensureUrlScheme(shareWebsite.trim()))
    if (parsed.hostname.trim() !== '') hosts.add(parsed.hostname.toLowerCase())
    if (parsed.host.trim() !== '') hosts.add(parsed.host.toLowerCase())
  } catch {
    // Keep the built-in production hosts when the runtime config is unavailable.
  }
  return hosts
}

export function arkmeMessageCopyLinkSidFromUrl(rawUrl: string, shareWebsite = ARKME_DEFAULT_SHARE_WEBSITE): string | undefined {
  let parsed: URL
  try {
    parsed = new URL(ensureUrlScheme(rawUrl.trim()))
  } catch {
    return undefined
  }
  if (parsed.protocol !== 'https:' || parsed.search !== '' || parsed.hash !== '' || parsed.username !== '' || parsed.password !== '') return undefined
  if (!linkHostCandidates(shareWebsite).has(parsed.host.toLowerCase()) && !linkHostCandidates(shareWebsite).has(parsed.hostname.toLowerCase())) return undefined
  const match = /^\/s\/([0-9A-Za-z]{16})$/u.exec(parsed.pathname)
  return match?.[1]
}

function ArkmeLinkIcon({ size = 16 }: { size?: number }) {
  return <svg width={size} height={size} viewBox="0 0 16 16" fill="none" aria-hidden focusable="false">
    <path d="M6.6 9.4L9.4 6.6" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" />
    <path d="M6.05 5.1l.8-.8a3 3 0 0 1 4.24 4.24l-.8.8" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" />
    <path d="M9.95 10.9l-.8.8a3 3 0 0 1-4.24-4.24l.8-.8" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" />
  </svg>
}

function ArkmeMessageCopyLink({
  href,
  text,
  sid,
  linkLabelMode,
  onMessageCopyLinkOpen,
}: {
  href: string
  text: string
  sid: string
  linkLabelMode: ArkmeLinkLabelMode
  onMessageCopyLinkOpen?: (sid: string) => void
}) {
  // Older editor versions could include prose after a pasted URL in its label.
  // Keep that prose visible and outside the link when showing a preview label.
  const labelText = text.trim()
  const trailingText = linkLabelMode !== 'raw' && labelText.startsWith(href)
    && /^\s/u.test(labelText.slice(href.length)) ? labelText.slice(href.length) : ''
  const open = () => {
    if (onMessageCopyLinkOpen !== undefined) {
      onMessageCopyLinkOpen(sid)
      return
    }
    if (typeof window !== 'undefined') window.open(href, '_blank', 'noopener,noreferrer')
  }
  return <><span
    role="link"
    tabIndex={0}
    style={styles.inlineLink}
    data-arkme-inline-link="message-copy-link"
    title={href}
    onClick={event => {
      event.stopPropagation()
      open()
    }}
    onKeyDown={event => {
      if (event.key === 'Enter' || event.key === ' ') {
        event.stopPropagation()
        event.preventDefault()
        open()
      }
    }}
  >
    <ArkmeLinkIcon />
    <span style={linkLabelMode === 'raw' ? styles.inlineRawLinkTitle : styles.inlineLinkTitle} data-arkme-link-label="true">{linkLabelMode === 'raw' ? text : '快记分享链接'}</span>
  </span>{trailingText && <span data-arkme-share-trailing-text="true">{trailingText}</span>}</>
}

function ArkmeMessageRichText({
  text,
  textFormat,
  textStyle,
  highlightMentions,
  linkLabelMode,
  mentionTargets,
  readMentionMembers,
  shareWebsite,
  onMessageCopyLinkOpen,
  onMentionClick,
  isMentionClickable,
  entitySpans,
  onEntityMentionClick,
}: {
  text: string
  textFormat?: 'plain' | 'markdown'
  textStyle?: Pick<CSSProperties, 'fontSize' | 'lineHeight'> | undefined
  highlightMentions: boolean
  linkLabelMode: ArkmeLinkLabelMode
  mentionTargets?: readonly ArkmeTimelineMentionTarget[]
  readMentionMembers?: ReadonlySet<string>
  shareWebsite?: string
  onMessageCopyLinkOpen?: (sid: string) => void
  onMentionClick?: ArkmeMentionClickHandler
  isMentionClickable?: ArkmeMentionClickPredicate
  entitySpans?: readonly VerifiedRecordEntitySpan[]
  onEntityMentionClick?: ArkmeEntityMentionClickHandler
}) {
  const renderLink: ArkmeLinkRenderer = link => {
    const target = linkLabelMode === 'resolved' ? parseShareLink(link.href) : undefined
    if (target) return <ArkmeShareLinkPreview target={target} text={link.text} onMessageCopyLinkOpen={onMessageCopyLinkOpen} />
    const sid = arkmeMessageCopyLinkSidFromUrl(link.href, shareWebsite)
    if (sid === undefined) return undefined
    return <ArkmeMessageCopyLink
      href={link.href}
      text={link.text}
      sid={sid}
      linkLabelMode={linkLabelMode}
      {...(onMessageCopyLinkOpen === undefined ? {} : { onMessageCopyLinkOpen })}
    />
  }
  if (textFormat === 'markdown') return <ArkmeMarkdownBody
    text={text}
    textStyle={textStyle}
    highlightMentions={highlightMentions}
    renderLink={renderLink}
    {...(mentionTargets === undefined ? {} : { mentionTargets })}
    {...(readMentionMembers === undefined ? {} : { readMentionMembers })}
    {...(onMentionClick === undefined ? {} : { onMentionClick })}
    {...(isMentionClickable === undefined ? {} : { isMentionClickable })}
  />
  return <ArkmeRichText
    text={text}
    highlightMentions={highlightMentions}
    linkLabelMode={linkLabelMode}
    {...(mentionTargets === undefined ? {} : { mentionTargets })}
    {...(readMentionMembers === undefined ? {} : { readMentionMembers })}
    renderLink={renderLink}
    {...(onMentionClick === undefined ? {} : { onMentionClick })}
    {...(isMentionClickable === undefined ? {} : { isMentionClickable })}
    {...(entitySpans === undefined ? {} : { entitySpans })}
    {...(onEntityMentionClick === undefined ? {} : { onEntityMentionClick })}
  />
}

export function arkmeContentMediaUrl(block: ArkmeContentBlock): string {
  if (block.localFileRef !== undefined) return arkmeLocalFileUrl(block.localFileRef)
  return `${mediaRoute}?ref=${encodeURIComponent(block.mediaRef)}`
}

function mediaAttemptUrl(block: ArkmeContentBlock, attempt: number, resolvedUrl?: string): string {
  const url = resolvedUrl ?? arkmeContentMediaUrl(block)
  if (url.trim() === '') return ''
  return attempt > 0 ? `${url}${url.includes('?') ? '&' : '?'}retry=${String(attempt)}` : url
}

function photoUploadInProgress(block: ArkmeContentBlock): boolean {
  return block.kind === 'image' && (block.attachmentState === 'pending' || (
    block.uploadProgress !== undefined && block.uploadProgress.phase !== 'ready'
  ))
}

function photoHasLocalPresentation(block: ArkmeContentBlock): boolean {
  return block.kind === 'image' && (block.localFileRef !== undefined || photoUploadInProgress(block))
}

function UploadProgress({ block }: { block: ArkmeContentBlock }) {
  const progress = block.uploadProgress
  if (progress?.phase === 'ready' || (progress === undefined && block.attachmentState !== 'pending')) return null
  const percent = progress === undefined ? 0 : Math.floor(arkmeVisibleUploadFraction(progress) * 100)
  const photo = block.kind === 'image'
  const photoPercent = progress?.phase === 'completing' ? 100 : progress?.phase === 'uploading' && percent > 0 ? percent : undefined
  const arcLength = photo ? photoPercent ?? 28 : percent
  return <span role="progressbar" aria-label={`${block.fileName} · ${tr('附件上传中')}`} aria-valuemin={0} aria-valuemax={100} aria-valuenow={photo ? photoPercent : percent} style={{ position: 'absolute', inset: 0, display: 'grid', placeItems: 'center', background: 'rgba(0,0,0,.38)', color: '#fff', borderRadius: 8, pointerEvents: 'none' }}>
    <span className={photo ? 'arkme-pending-attachment-ring' : undefined} style={{ position: 'relative', width: 36, height: 36, display: 'grid', placeItems: 'center', color: 'inherit', fontSize: 10, fontWeight: 600, fontVariantNumeric: 'tabular-nums' }}>
      <svg viewBox="0 0 36 36" width="36" height="36" aria-hidden style={{ position: 'absolute', inset: 0, transform: 'rotate(-90deg)' }}>
        <circle cx="18" cy="18" r="15" fill="none" stroke="currentColor" strokeOpacity=".25" strokeWidth="3" />
        <circle cx="18" cy="18" r="15" fill="none" stroke="currentColor" strokeWidth="3" pathLength="100" strokeDasharray={`${arcLength} 100`} strokeLinecap="round" />
      </svg>
      {!photo && `${percent}%`}
    </span>
  </span>
}

function durationLabel(durationSec?: number): string {
  const total = Math.max(0, Math.round(durationSec ?? 0))
  const minutes = Math.floor(total / 60)
  return `${String(minutes).padStart(2, '0')}:${String(total % 60).padStart(2, '0')}`
}

function videoBadgeLabel(durationSec?: number): string {
  if (durationSec !== undefined && Number.isFinite(durationSec) && durationSec > 0) {
    return durationLabel(durationSec)
  }
  return tr('视频')
}

const MAX_REMEMBERED_VIDEO_DURATIONS = 200
const VIDEO_DURATIONS_STORAGE_KEY = 'arkme:video-durations:v1'
const rememberedVideoDurations = new Map<string, number>()
const videoDurationListeners = new Set<() => void>()
let videoDurationVersion = 0
let videoDurationsHydrated = false

function hydrateRememberedVideoDurations(): void {
  if (videoDurationsHydrated) return
  videoDurationsHydrated = true
  try {
    const raw = typeof globalThis.localStorage !== 'undefined' ? globalThis.localStorage.getItem(VIDEO_DURATIONS_STORAGE_KEY) : null
    if (!raw) return
    const parsed = JSON.parse(raw) as unknown
    if (!Array.isArray(parsed)) return
    for (const entry of parsed) {
      if (Array.isArray(entry) && typeof entry[0] === 'string' && typeof entry[1] === 'number' && Number.isFinite(entry[1]) && entry[1] > 0) {
        rememberedVideoDurations.set(entry[0], entry[1])
        if (rememberedVideoDurations.size >= MAX_REMEMBERED_VIDEO_DURATIONS) break
      }
    }
  } catch {
    // Ignore unavailable or corrupted localStorage.
  }
}

function persistRememberedVideoDurations(): void {
  try {
    if (typeof globalThis.localStorage === 'undefined') return
    globalThis.localStorage.setItem(VIDEO_DURATIONS_STORAGE_KEY, JSON.stringify([...rememberedVideoDurations.entries()]))
  } catch {
    // Ignore storage quota or privacy-mode errors.
  }
}

function videoDurationCacheKey(scope: string | undefined, block: ArkmeContentBlock): string | undefined {
  if (!scope) return undefined
  const id = block.fileAssetUid ?? block.mediaRef
  return id ? `${scope}\0${id}` : undefined
}

function getRememberedVideoDuration(scope: string | undefined, block: ArkmeContentBlock): number | undefined {
  hydrateRememberedVideoDurations()
  const key = videoDurationCacheKey(scope, block)
  return key ? rememberedVideoDurations.get(key) : undefined
}

function subscribeVideoDurations(listener: () => void): () => void {
  videoDurationListeners.add(listener)
  return () => { videoDurationListeners.delete(listener) }
}

function videoDurationSnapshot(): number {
  return videoDurationVersion
}

function rememberVideoDuration(scope: string | undefined, block: ArkmeContentBlock, durationSec: number): void {
  hydrateRememberedVideoDurations()
  const key = videoDurationCacheKey(scope, block)
  if (!key || !Number.isFinite(durationSec) || durationSec <= 0) return
  const rounded = Math.max(1, Math.round(durationSec))
  if (rememberedVideoDurations.get(key) === rounded) return
  if (rememberedVideoDurations.size >= MAX_REMEMBERED_VIDEO_DURATIONS && !rememberedVideoDurations.has(key)) {
    const oldest = rememberedVideoDurations.keys().next().value
    if (oldest !== undefined) rememberedVideoDurations.delete(oldest)
  }
  rememberedVideoDurations.set(key, rounded)
  persistRememberedVideoDurations()
  videoDurationVersion += 1
  for (const listener of videoDurationListeners) listener()
}

export function clearRememberedVideoDurationsForAccount(
  scope: string,
  storage?: Pick<Storage, 'getItem' | 'setItem' | 'removeItem'>,
): void {
  const prefix = `${scope}\0`
  let changed = false
  for (const key of [...rememberedVideoDurations.keys()]) {
    if (key.startsWith(prefix)) {
      rememberedVideoDurations.delete(key)
      changed = true
    }
  }
  try {
    const target = storage ?? (typeof globalThis.localStorage !== 'undefined' ? globalThis.localStorage : undefined)
    if (target) {
      const raw = target.getItem(VIDEO_DURATIONS_STORAGE_KEY)
      if (raw) {
        const parsed = JSON.parse(raw) as unknown
        if (Array.isArray(parsed)) {
          const retained = parsed.filter(entry =>
            Array.isArray(entry) && typeof entry[0] === 'string' && !entry[0].startsWith(prefix),
          )
          if (retained.length === 0) target.removeItem(VIDEO_DURATIONS_STORAGE_KEY)
          else if (retained.length !== parsed.length) target.setItem(VIDEO_DURATIONS_STORAGE_KEY, JSON.stringify(retained))
        }
      }
    }
  } catch {
    // Ignore unavailable or corrupted localStorage.
  }
  if (changed) {
    videoDurationVersion += 1
    for (const listener of videoDurationListeners) listener()
  }
}

registerClientAccountReset(scope => { clearRememberedVideoDurationsForAccount(scope) })

function normalizedTextLength(value: string): number {
  return Array.from(value.replace(/\[(?:jm_emoji|im_emoji):[^\]\r\n]+\]/gu, '●').trim()).length
}

function isEmojiOnly(value: string): boolean {
  const compact = value.replace(/\s/gu, '')
  if (compact === '') return false
  const withoutCustomEmoji = compact.replace(/\[(?:jm_emoji|im_emoji):[^\]\r\n]+\]/gu, '')
  return withoutCustomEmoji.replace(/[\p{Extended_Pictographic}\p{Emoji_Presentation}\u200D\uFE0F\u20E3]/gu, '') === ''
}

function shouldCollapseText(value: string): boolean {
  if (isEmojiOnly(value)) return false
  const newlineCount = (value.match(/\n/gu) ?? []).length
  return normalizedTextLength(value) > textCollapseCharacterThreshold || newlineCount > textCollapseNewlineThreshold
}

function LongText({
  text,
  textFormat,
  highlightMentions = false,
  collapseText = true,
  expanded = false,
  linkLabelMode,
  mentionTargets,
  readMentionMembers,
  shareWebsite,
  onMessageCopyLinkOpen,
  onMentionClick,
  isMentionClickable,
  entitySpans,
  onEntityMentionClick,
}: {
  text: string
  textFormat?: 'plain' | 'markdown'
  highlightMentions?: boolean
  collapseText?: boolean
  expanded?: boolean
  linkLabelMode: ArkmeLinkLabelMode
  mentionTargets?: readonly ArkmeTimelineMentionTarget[]
  readMentionMembers?: ReadonlySet<string>
  shareWebsite?: string
  onMessageCopyLinkOpen?: (sid: string) => void
  onMentionClick?: ArkmeMentionClickHandler
  isMentionClickable?: ArkmeMentionClickPredicate
  entitySpans?: readonly VerifiedRecordEntitySpan[]
  onEntityMentionClick?: ArkmeEntityMentionClickHandler
}) {
  useArkmeLocale()
  const markdown = textFormat === 'markdown'
  const markdownBody = useRef<HTMLDivElement>(null)
  const [markdownOverflow, setMarkdownOverflow] = useState(false)
  const markdownHeight = 160
  useLayoutEffect(() => {
    const element = markdownBody.current
    if (element === null || !collapseText || expanded) return
    const measure = () => setMarkdownOverflow(element.scrollHeight > markdownHeight + 1)
    measure()
    if (typeof ResizeObserver === 'undefined') return
    const observer = new ResizeObserver(measure)
    observer.observe(element)
    return () => observer.disconnect()
  }, [text, markdown, collapseText, expanded])
  const collapsible = collapseText && !expanded && (markdown ? markdownOverflow : shouldCollapseText(text))
  const [collapsed, setCollapsed] = useState(markdown || collapsible)
  const content = <ArkmeMessageRichText
    text={text}
    textStyle={{ fontSize: styles.text?.fontSize, lineHeight: expanded ? 1.7 : styles.text?.lineHeight }}
    {...(textFormat === undefined ? {} : { textFormat })}
    highlightMentions={highlightMentions}
    linkLabelMode={linkLabelMode}
    {...(mentionTargets === undefined ? {} : { mentionTargets })}
    {...(readMentionMembers === undefined ? {} : { readMentionMembers })}
    {...(shareWebsite === undefined ? {} : { shareWebsite })}
    {...(onMessageCopyLinkOpen === undefined ? {} : { onMessageCopyLinkOpen })}
    {...(onMentionClick === undefined ? {} : { onMentionClick })}
    {...(isMentionClickable === undefined ? {} : { isMentionClickable })}
    {...(entitySpans === undefined ? {} : { entitySpans })}
    {...(onEntityMentionClick === undefined ? {} : { onEntityMentionClick })}
  />
  if (!markdown && !collapsible) return <p data-arkme-quote-prose data-arkme-plain-text style={{ ...styles.text, ...(expanded ? { width: '100%', lineHeight: 1.7 } : {}) }}>{content}</p>
  return <div data-arkme-quote-prose style={styles.textFrame} data-arkme-message-text-flow={markdown ? 'true' : undefined} {...(collapsible ? { 'data-arkme-text-collapsible': 'true' } : {})}>
    {markdown
      ? <div style={{ maxHeight: collapsible && collapsed ? markdownHeight : undefined, overflow: 'hidden' }}>
        <div ref={markdownBody}>{content}</div>
      </div>
      : <p style={{ ...styles.text, ...(expanded ? { width: '100%', lineHeight: 1.7 } : {}), ...(collapsible && collapsed ? styles.collapsedText : {}) }}>{content}</p>}
    {collapsible && collapsed && <span aria-hidden style={styles.textFade} />}
    {collapsible && <button data-arkme-text-toggle type="button" style={styles.collapseToggle} aria-expanded={!collapsed} onClick={event => {
      preserveTextTogglePosition(event.currentTarget, () => { setCollapsed(value => !value) })
    }}>
      {collapsed ? tr("展开") : tr("收起")}
    </button>}
  </div>
}

function mediaColumns(count: number): 1 | 2 | 3 {
  if (count <= 1) return 1
  if (count <= 4) return 2
  return 3
}

type MediaFailure = 'retryable' | 'unsupported'

function VisualMediaFallback({ block, failure, onRetry, onOpenAsFile, style }: { block: ArkmeContentBlock; failure: MediaFailure; onRetry: () => void; onOpenAsFile: () => void; style?: CSSProperties }) {
  const video = block.kind === 'video'
  const label = video ? '视频' : '图片'
  const unsupported = failure === 'unsupported'
  return <button
    type="button"
    aria-label={unsupported ? `接收${label} ${block.fileName}` : `重新加载${label} ${block.fileName}`}
    data-arkme-media-fallback={unsupported ? `${block.kind}-unsupported` : block.kind}
    onClick={unsupported ? onOpenAsFile : onRetry}
    style={{ ...styles.mediaTile, ...style, display: 'grid', placeItems: 'center', color: 'var(--dsw-alias-label-secondary, #68707c)' }}
  >
    <span role="status" style={{ display: 'grid', justifyItems: 'center', gap: 7, fontSize: 12 }}>
      <svg width="28" height="28" viewBox="0 0 28 28" fill="none" aria-hidden>
        <rect x="3.5" y="4.5" width="21" height="19" rx="3" stroke="currentColor" strokeWidth="1.5" />
        {video
          ? <path d="m11.5 9.5 7 4.5-7 4.5v-9Z" fill="currentColor" />
          : <><circle cx="10" cy="10" r="2" fill="currentColor" /><path d="m6.5 20 5.5-5 3.5 3 2.5-2 3.5 4" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" /></>}
      </svg>
      <span>{unsupported ? tr("接收{v0}", { v0: label }) : `${label}加载失败，点击重试`}</span>
    </span>
    {video && <span style={styles.videoBadge} aria-hidden>▶ {videoBadgeLabel(block.durationSec)}</span>}
  </button>
}

function galleryAccountScope(): string | undefined {
  const auth = arkmeAuthStore.getSnapshot().auth
  return auth?.status === 'authenticated' ? `${auth.environment}:${String(auth.userId)}` : undefined
}

function CachedGalleryMediaImage({
  cacheKey,
  scopeKeys,
  mimeType,
  hasInlinePreview,
  imageProps: {
    src,
    style,
    onLoad,
    onError,
    ...restImgProps
  },
}: {
  cacheKey?: string
  scopeKeys?: readonly string[]
  mimeType?: string
  hasInlinePreview: boolean
  imageProps: {
    src: string
    alt: string
    loading: 'lazy' | 'eager'
    decoding: 'async'
    style: CSSProperties
    onLoad: (event: { currentTarget: HTMLImageElement }) => void
    onError: () => void
  }
}) {
  const scope = useSyncExternalStore(arkmeAuthStore.subscribe, galleryAccountScope, () => undefined)
  const cached = useSyncExternalStore(
    useCallback(listener => mediaPresentationStore.subscribe(scope, cacheKey, listener), [scope, cacheKey]),
    useCallback(() => mediaPresentationStore.current(scope, cacheKey), [scope, cacheKey]),
    () => undefined,
  )
  const effectiveSrc = teamGalleryThumbnailUrl(src)
  const [loadedSrc, setLoadedSrc] = useState<string>()
  const coldReady = loadedSrc === effectiveSrc
  const useL1 = !coldReady && cached !== undefined
  const activeFence = useRef<ReturnType<typeof mediaPresentationStore.captureFence>>()

  useEffect(() => {
    if (!useL1) return
    return mediaPresentationStore.retain(scope, cacheKey)
  }, [useL1, scope, cacheKey, cached?.src])

  useEffect(() => {
    if (useL1 || !scope || !cacheKey) return
    activeFence.current = mediaPresentationStore.captureFence(scope, scopeKeys ?? [], cacheKey)
  }, [useL1, scope, cacheKey, effectiveSrc])

  if (useL1 && cached) {
    return <img
      {...restImgProps}
      src={cached.src}
      loading="eager"
      style={{ ...style, visibility: undefined }}
      onLoad={event => { onLoad(event) }}
      onError={() => {
        if (scope && cacheKey) mediaPresentationStore.invalidateItem(scope, cacheKey)
        onError()
      }}
    />
  }

  return <>
    {!coldReady && !hasInlinePreview && isAdmittedBrowserMediaUrl(effectiveSrc) && (
      <span
        data-arkme-image-loading
        aria-hidden
        className="arkme-media-shimmer"
        style={{ position: 'absolute', inset: 0, borderRadius: 'inherit', pointerEvents: 'none' }}
      />
    )}
    {renderAdmittedMediaImage({
      ...restImgProps,
      src: effectiveSrc,
      style,
      onLoad: event => {
        setLoadedSrc(effectiveSrc)
        if (scope && cacheKey) {
          mediaPresentationStore.captureImageElement(scope, cacheKey, scopeKeys ?? [], event.currentTarget, {
            ...(mimeType ? { mimeType } : {}),
            ...(activeFence.current ? { fence: activeFence.current } : {}),
          })
        }
        onLoad(event)
      },
      onError,
    })}
  </>
}

function MediaGallery({ blocks, failures, retryVersions, onOpen, onFailure, onRetry, onOpenAsFile }: {
  blocks: ArkmeContentBlock[]
  failures: ReadonlyMap<string, MediaFailure>
  retryVersions: ReadonlyMap<string, number>
  onOpen: (block: ArkmeContentBlock, image?: HTMLImageElement) => void
  onFailure: (block: ArkmeContentBlock, failure: MediaFailure) => void
  onRetry: (block: ArkmeContentBlock) => void
  onOpenAsFile: (block: ArkmeContentBlock) => void
}) {
  const mediaUrl = useArkmeMediaUrl()
  const mediaAccess=useContext(ArkmeMediaAccessContext)
  const [imageDimensions, setImageDimensions] = useState<ReadonlyMap<string, GalleryImageDimensions>>(() => new Map())
  const [failedThumbnails, setFailedThumbnails] = useState<ReadonlySet<string>>(() => new Set())
  const blockStableKey = (block: ArkmeContentBlock): string | undefined => {
    if (mediaAccess?.requireLiveCopyReauth === true) return undefined
    const accessId = mediaAccess?.imageIdentity?.(block)
    if (accessId) return accessId
    if (mediaAccess !== undefined) return undefined
    if (block.localFileRef) return undefined
    if (block.fileAssetUid) return `media:${block.fileAssetUid}`
    if (block.attachmentUid) return `media-att:${block.attachmentUid}`
    return undefined
  }
  const blockDimensionsKey = (block: ArkmeContentBlock): string =>
    blockStableKey(block) ?? mediaUrl(block) ?? arkmeContentMediaUrl(block)
  const imageSize = (block: ArkmeContentBlock) => {
    const key = blockDimensionsKey(block)
    return block.imageDimensions ?? imageDimensions.get(key) ?? galleryImageDimensions(key)
  }
  const singleImage = blocks.length === 1 && blocks[0]?.kind === 'image'
  const singleDimensions = singleImage ? imageSize(blocks[0]!) : undefined
  const singleSize = singleDimensions === undefined ? undefined : singleGalleryImageSize(singleDimensions)
  const columns = mediaColumns(blocks.length)
  const tileSize = columns === 1 ? 150 : 75
  const width = singleSize?.width ?? tileSize * columns + mediaGap * (columns - 1)
  const tileStyle = { ...styles.mediaTile, ...(singleSize === undefined ? {} : { aspectRatio: `${singleSize.width} / ${singleSize.height}` }) }
  return <div
    style={{ ...styles.mediaGrid, width, gridTemplateColumns: `repeat(${String(columns)}, minmax(0, 1fr))` }}
    data-arkme-media-count={blocks.length}
    data-arkme-media-columns={columns}
  >
    {blocks.map(block => {
      const uploadingPhoto = photoUploadInProgress(block)
      const pendingPhoto = uploadingPhoto && block.attachmentState === 'pending' && !block.localFileRef
      // A local file reference can arrive after the pending slot is already visible.
      const tileKey = photoHasLocalPresentation(block) ? `local-photo:${String(block.sortOrder)}`
        : `${block.localFileRef ?? block.attachmentUid ?? block.fileAssetUid ?? block.mediaRef}:${String(block.sortOrder)}`
      const stableKey = blockStableKey(block)
      const dimensionsKey = blockDimensionsKey(block)
      const preview = mediaAccess === undefined && !block.localFileRef && !imageDimensions.has(dimensionsKey)
        ? block.inlinePhotoPreview : undefined
      const previewStyle = preview === undefined ? tileStyle : {
        ...tileStyle, backgroundImage: `url("data:image/jpeg;base64,${preview}")`,
        backgroundPosition: 'center', backgroundRepeat: 'no-repeat', backgroundSize: 'contain',
      }
      if (block.attachmentState && !block.localFileRef && !pendingPhoto) return <PendingAttachmentCard key={tileKey} block={block} tileStyle={previewStyle} />
      const failure = failures.get(block.mediaRef)
      if (failure !== undefined && !uploadingPhoto) return <VisualMediaFallback key={tileKey} block={block} failure={failure} style={tileStyle} onRetry={() => { onRetry(block) }} onOpenAsFile={() => { onOpenAsFile(block) }} />
      const dimensions = block.kind === 'image' ? imageSize(block) : undefined
      const longImage = dimensions !== undefined && isLongGalleryImage(dimensions)
      const attempt = retryVersions.get(block.mediaRef) ?? 0
      const customMediaUrl = mediaUrl(block)
      const thumbnailKey = block.kind === 'image' && block.thumbnailRef !== undefined ? `${block.mediaRef}\0${block.thumbnailRef}\0${String(attempt)}` : undefined
      const useThumbnail = block.kind === 'image' && customMediaUrl === undefined && block.thumbnailRef !== undefined && !block.localFileRef
        && (thumbnailKey === undefined || !failedThumbnails.has(thumbnailKey))
      const resolvedUrl = customMediaUrl ?? (useThumbnail
        ? `${mediaRoute}?ref=${encodeURIComponent(block.thumbnailRef!)}` : undefined)
      const src = mediaAttemptUrl(block, attempt, resolvedUrl)
      if (block.kind === 'image' && src === '' && !uploadingPhoto) return <VisualMediaFallback key={tileKey} block={block} failure="retryable" style={tileStyle} onRetry={() => { onRetry(block) }} onOpenAsFile={() => { onOpenAsFile(block) }} />
      const imageProps={src,alt:block.fileName,loading:'lazy' as const,decoding:'async' as const,style:{...styles.mediaImage,objectFit:singleImage?'scale-down' as const:dimensions===undefined||longImage?'contain' as const:'cover' as const,
        visibility:mediaAccess===undefined&&singleImage&&dimensions===undefined?'hidden' as const:undefined},
        onLoad:(event:{currentTarget:HTMLImageElement})=>{
          const image=event.currentTarget
          const value=rememberGalleryImageDimensions(dimensionsKey,image.naturalWidth,image.naturalHeight)
          if(value===undefined)return
          setImageDimensions(current=>{
            const existing=current.get(dimensionsKey)
            if(existing?.width===value.width&&existing.height===value.height)return current
            return new Map(current).set(dimensionsKey,value)
          })
        },onError:()=>{
          if (useThumbnail && thumbnailKey !== undefined && block.mediaRef !== '') {
            setFailedThumbnails(current => current.has(thumbnailKey) ? current : new Set(current).add(thumbnailKey))
            return
          }
          onFailure(block,arkmeCanInlineLocalFile(block.mimeType,block.fileName)?'retryable':'unsupported')
        }}
      const photoPlaceholder = uploadingPhoto && (pendingPhoto || failure !== undefined || src === '')
      const scopeKeys = mediaAccess?.imageScopeKeys?.(block)
      return <button
        key={tileKey}
        type="button"
        style={previewStyle}
        disabled={photoPlaceholder}
        data-arkme-pending-attachment={pendingPhoto ? block.kind : undefined}
        aria-label={block.kind === 'video' ? `播放视频 ${block.fileName}` : tr("预览图片 {v0}", { v0: block.fileName })}
        onClick={event => { onOpen(block,block.kind==='image'?event.currentTarget.querySelector('img')??undefined:undefined) }}
      >
        {block.kind === 'image'
          ? photoPlaceholder ? null : mediaAccess?.prepareImageWhileChecking
            ? <TeamGalleryImage
                {...imageProps}
                readScopeKey={mediaAccess.readScopeKey??''}
                {...(stableKey ? { cacheKey: stableKey } : {})}
                {...(scopeKeys ? { scopeKeys } : {})}
                {...(block.mimeType ? { mimeType: block.mimeType } : {})}
                onUnavailable={imageProps.onError}
              />
            : <CachedGalleryMediaImage
                imageProps={imageProps}
                hasInlinePreview={preview !== undefined}
                {...(stableKey ? { cacheKey: stableKey } : {})}
                {...(scopeKeys ? { scopeKeys } : {})}
                {...(block.mimeType ? { mimeType: block.mimeType } : {})}
              />
          : <GalleryVideoPreview key={src} src={src} block={block} onFailure={onFailure} />}
        {block.kind === 'image' && block.dynamicPhoto !== undefined && <span style={{ position: 'absolute', display: 'flex', left: 6, bottom: 6, pointerEvents: 'none' }} aria-label={tr("实况照片")}>
          <ArkmeLivePhotoBadge variant="thumbnail" />
        </span>}
        {!singleImage && longImage && <span data-arkme-long-image style={{ position: 'absolute', right: 4, top: 4, padding: '1px 4px', borderRadius: 4, background: arkmeTheme.menu, color: arkmeTheme.secondary, fontSize: 9, lineHeight: '13px', pointerEvents: 'none' }}>{tr("长图")}</span>}
        <UploadProgress block={block} />
      </button>
    })}
  </div>
}

function GalleryVideoPreview({ src, block, onFailure }: {
  src: string
  block: ArkmeContentBlock
  onFailure: (block: ArkmeContentBlock, failure: MediaFailure) => void
}) {
  const videoRef = useRef<HTMLVideoElement>(null)
  const active = useRef(true)
  const requestedFrame = useRef(false)
  const accountKey = useSyncExternalStore(arkmeAuthStore.subscribe, videoPreviewAccountKey, videoPreviewAccountKey)
  const access = useContext(ArkmeMediaAccessContext)
  // Independent read-state owners keep their existing access/revocation lifecycle.
  const frameScope = access?.subscribeReadState ? undefined : accountKey
  const frame = videoPreviewFrame(frameScope, src)
  useSyncExternalStore(subscribeVideoDurations, videoDurationSnapshot, videoDurationSnapshot)
  const rememberedDuration = getRememberedVideoDuration(frameScope, block)
  const [posterFailed, setPosterFailed] = useState(false)
  const [measuredDuration, setMeasuredDuration] = useState<number>()
  const effectiveDuration = block.durationSec && Number.isFinite(block.durationSec) && block.durationSec > 0
    ? block.durationSec
    : (measuredDuration && Number.isFinite(measuredDuration) && measuredDuration > 0
      ? measuredDuration
      : (frame?.duration && Number.isFinite(frame.duration) && frame.duration > 0
        ? frame.duration
        : rememberedDuration))
  const explicitPosterUrl = block.videoVariants?.posterUrl
    ?? (block.thumbnailRef !== undefined && !block.localFileRef
      ? `${mediaRoute}?ref=${encodeURIComponent(block.thumbnailRef)}`
      : undefined)
  const staticPosterSrc = !posterFailed ? (explicitPosterUrl ?? frame?.poster) : undefined
  useEffect(() => { setPosterFailed(false) }, [src, explicitPosterUrl])
  useEffect(() => {
    if (staticPosterSrc !== undefined) return
    const video = videoRef.current
    active.current = true
    requestedFrame.current = false
    // React StrictMode can replay cleanup without replacing the element.
    if (video && video.getAttribute('src') !== src) video.setAttribute('src', src)
    return () => {
      active.current = false
      if (video) { video.pause(); video.removeAttribute('src'); video.load() }
    }
  }, [src, accountKey, staticPosterSrc])
  // When a poster image or cached first-frame exists, render a static <img> instead of
  // mounting <video preload="metadata"> and seeking currentTime on every mount.
  // The <video> player is mounted only on play/preview click.
  if (staticPosterSrc !== undefined) {
    return <>
      {renderAdmittedMediaImage({
        src: staticPosterSrc,
        alt: '',
        'aria-hidden': true,
        loading: 'lazy',
        style: { ...styles.mediaImage, objectFit: 'contain', background: '#111', pointerEvents: 'none' },
        onError: () => {
          if (explicitPosterUrl === undefined && frame !== undefined) {
            forgetVideoPreviewFrame(frameScope, src)
          }
          setPosterFailed(true)
        },
      })}
      <span style={styles.videoBadge} aria-hidden>▶ {videoBadgeLabel(effectiveDuration)}</span>
    </>
  }
  return <>
    <video ref={videoRef} src={src} muted playsInline preload="metadata" style={styles.videoPreview} aria-hidden
      onLoadedMetadata={event => {
        if (!active.current) return
        const video = event.currentTarget
        if (!Number.isFinite(video.duration) || video.duration <= 0) return
        setMeasuredDuration(video.duration)
        rememberVideoDuration(frameScope, block, video.duration)
        if (!requestedFrame.current) { requestedFrame.current = true; video.currentTime = Math.min(0.1, video.duration / 2) }
      }}
      onSeeked={event => {
        if (!active.current || accountKey !== videoPreviewAccountKey() || event.currentTarget.readyState < 2 || event.currentTarget.seeking) return
        rememberVideoPreviewFrame(frameScope, src, event.currentTarget)
      }}
      onError={event => {
        if (active.current) {
          forgetVideoPreviewFrame(frameScope, src)
          onFailure(block, event.currentTarget.error?.code === 4 || !arkmeCanInlineLocalFile(block.mimeType, block.fileName) ? 'unsupported' : 'retryable')
        }
      }} />
    <span style={styles.videoBadge} aria-hidden>▶ {videoBadgeLabel(effectiveDuration)}</span>
  </>
}

function PreviewVideoPlayer({ originalUrl, block }: { originalUrl: string; block: ArkmeContentBlock }) {
  const accountKey = useSyncExternalStore(arkmeAuthStore.subscribe, videoPreviewAccountKey, videoPreviewAccountKey)
  const access = useContext(ArkmeMediaAccessContext)
  const frameScope = access?.subscribeReadState ? undefined : accountKey
  const needsHevcProbe = Boolean(block.videoVariants?.hevcUrl)
  const [hevcSupported, setHevcSupported] = useState<boolean | undefined>(() =>
    needsHevcProbe ? getCachedHevcCapability() : false,
  )
  const [fallbackSrc, setFallbackSrc] = useState<string>()
  const [terminalFailed, setTerminalFailed] = useState(false)
  const [retryToken, setRetryToken] = useState(0)
  useEffect(() => {
    setFallbackSrc(undefined)
    setTerminalFailed(false)
    if (!needsHevcProbe) {
      setHevcSupported(false)
      return
    }
    const cached = getCachedHevcCapability()
    if (cached !== undefined) {
      setHevcSupported(cached)
      return
    }
    setHevcSupported(undefined)
    let active = true
    void canPlayHevc().then(supported => {
      if (active) setHevcSupported(supported)
    })
    return () => { active = false }
  }, [originalUrl, needsHevcProbe, block.videoVariants?.hevcUrl, retryToken])
  const selection = useMemo(
    () => selectVideoVariantSource(originalUrl, block.videoVariants, hevcSupported === true),
    [originalUrl, block.videoVariants, hevcSupported],
  )
  const fallbackKey = `${selection.fallbackUrls.join('\0')}|${String(retryToken)}`
  const handleError = useMemo(() => createVideoFallbackErrorHandler({
    fallbackUrls: selection.fallbackUrls,
    onFallback: nextUrl => { setFallbackSrc(nextUrl) },
    onTerminalError: () => { setTerminalFailed(true) },
  }), [fallbackKey])
  // Defer mounting <video src> while awaiting the ~1ms hardware HEVC capability check so
  // HEVC-capable desktops never start fetching H.264 only to abort and double-fetch HEVC.
  if (needsHevcProbe && hevcSupported === undefined) {
    return block.videoVariants?.posterUrl
      ? renderAdmittedMediaImage({ eagerVisibility: true, src: block.videoVariants.posterUrl, alt: block.fileName, style: styles.previewMedia })
      : <div style={{ ...styles.previewMedia, background: '#000' }} aria-label={block.fileName} />
  }
  if (terminalFailed) {
    return <div data-arkme-video-preview-error style={{ ...styles.previewMedia, background: '#111', color: '#fff', display: 'flex', flexDirection: 'column', alignItems: 'center', justifyContent: 'center', gap: 12, padding: 24, minWidth: 260, minHeight: 180 }}>
      <span style={{ fontSize: 13, opacity: 0.85 }}>{tr('视频加载失败，请重试')}</span>
      <button type="button" onClick={() => { setTerminalFailed(false); setFallbackSrc(undefined); setRetryToken(value => value + 1) }} style={{ border: '1px solid rgba(255,255,255,.35)', background: 'rgba(255,255,255,.12)', color: '#fff', borderRadius: 8, padding: '6px 14px', fontSize: 13, cursor: 'pointer' }}>{tr('重试')}</button>
    </div>
  }
  const activeSrc = fallbackSrc ?? selection.src
  return <video
    key={`${activeSrc}|${String(retryToken)}`}
    src={activeSrc}
    poster={block.videoVariants?.posterUrl}
    controls
    autoPlay
    playsInline
    style={styles.previewMedia}
    aria-label={block.fileName}
    onLoadedMetadata={event => {
      const duration = event.currentTarget.duration
      if (Number.isFinite(duration) && duration > 0) {
        rememberVideoDuration(frameScope, block, duration)
      }
    }}
    onLoadedData={event => {
      if (activeSrc === block.videoVariants?.hevcUrl && event.currentTarget.videoWidth === 0) {
        handleError()
      }
    }}
    onError={handleError}
  />
}

function PendingAttachmentCard({ block, tileStyle = styles.mediaTile }: { block: ArkmeContentBlock; tileStyle?: CSSProperties }) {
  const failed = block.attachmentState === 'failed'
  const label = tr(failed ? '附件上传失败' : '附件上传中')
  const visual = block.kind === 'image' || block.kind === 'video'
  const Icon = failed ? WarningCircle : block.kind === 'video' ? VideoCamera : ImageSquare
  if (block.kind === 'image' && !failed) return <div title={block.fileName} data-arkme-pending-attachment={block.kind} style={tileStyle}>
    <UploadProgress block={block} />
  </div>
  if (visual) return <div role="status" aria-label={`${block.fileName} · ${label}`} title={block.fileName} data-arkme-pending-attachment={block.kind}
    style={{ ...tileStyle, minWidth: 0, cursor: 'default', display: 'flex', flexDirection: 'column', justifyContent: 'center', alignItems: 'center', gap: 6, color: failed ? arkmeTheme.danger : arkmeTheme.tertiary }}>
    {failed ? <Icon size={24} weight="light" aria-hidden /> : <span className="arkme-pending-attachment-ring" role="progressbar" aria-label={`${block.fileName} · ${label}`}>
      <svg viewBox="0 0 36 36" aria-hidden>
        <circle cx="18" cy="18" r="15" fill="none" stroke="currentColor" strokeWidth="2" opacity=".18" />
        <circle cx="18" cy="18" r="15" fill="none" stroke="currentColor" strokeWidth="2" pathLength="100" strokeDasharray="28 100" strokeLinecap="round" />
      </svg>
      <Icon size={16} weight="light" aria-hidden />
    </span>}
    <span style={{ fontSize: 10, lineHeight: '14px', whiteSpace: 'nowrap' }}>{tr(failed ? '上传失败' : '上传中')}</span>
  </div>
  return <div role="status" aria-label={`${block.fileName} · ${label}`} data-arkme-pending-attachment={block.kind}
    style={{ ...styles.file, width: 240 }}>
    <span style={styles.fileIconBox}><ArkmeFileIcon fileName={block.fileName} mimeType={block.mimeType} /></span>
    <span style={{ minWidth: 0, flex: 1 }}>
      <span style={styles.fileName} title={block.fileName}>{block.fileName}</span>
      <span style={{ display: 'block', fontSize: 11, lineHeight: '16px', color: failed ? arkmeTheme.danger : arkmeTheme.tertiary }}>{arkmeFileSize(block.size)} · {tr(failed ? '上传失败' : '上传中')}</span>
      {!failed && <span className="arkme-pending-attachment-bar" role="progressbar" aria-label={`${block.fileName} · ${label}`} />}
    </span>
  </div>
}

export function ArkmeFileCard(props: { alwaysPreview?: boolean; block: ArkmeContentBlock; fallback?: boolean; onOpen?: (block: ArkmeContentBlock) => void; previewOpen?: boolean }) {
  return props.block.attachmentState && !props.block.localFileRef ? <PendingAttachmentCard block={props.block} /> : <ReadyFileCard {...props} />
}

function ReadyFileCard({ alwaysPreview = false, block, fallback = false, onOpen, previewOpen = false }: { alwaysPreview?: boolean; block: ArkmeContentBlock; fallback?: boolean; onOpen?: (block: ArkmeContentBlock) => void; previewOpen?: boolean }) {
  useArkmeLocale()
  const [open, setOpen] = useState(false)
  const [opening, setOpening] = useState(false)
  const controller = useRef<AbortController>()
  const original = useArkmeOriginal(block, false, open || previewOpen)
  const downloading = original.reception.state === 'receiving'
  const percent = original.reception.totalBytes > 0 ? Math.min(99, Math.floor(original.reception.receivedBytes / original.reception.totalBytes * 100)) : undefined
  const downloadLabel = original.localRef !== undefined ? '' : downloading ? `下载中${percent === undefined ? '' : ` ${percent}%`}` : original.reception.state === 'failed' ? '下载失败' : '未下载'
  const identity = block.fileAssetUid ?? block.localFileRef ?? block.originalRef ?? block.mediaRef
  useEffect(() => {
    setOpening(false)
    return () => controller.current?.abort()
  }, [identity])
  const showReception = () => { if (onOpen !== undefined) onOpen(block); else setOpen(true) }
  const activate = async () => {
    if (controller.current !== undefined && !controller.current.signal.aborted) return
    if (alwaysPreview || original.localRef === undefined || arkmeCanPreviewFile(block)) { showReception(); return }
    const request = new AbortController(); controller.current = request
    setOpening(true)
    try { await fileSdk.openLocalFile(original.localRef, request.signal) }
    catch {
      if (!request.signal.aborted) showReception()
    } finally {
      if (controller.current === request) { controller.current = undefined; setOpening(false) }
    }
  }
  return <><button type="button" aria-busy={opening} disabled={opening} onClick={event => { event.stopPropagation(); void activate() }} style={{ ...styles.file, border: 0, textAlign: 'left', cursor: opening ? 'progress' : 'pointer', position: 'relative' }} data-arkme-file-card={fallback ? 'fallback' : 'file'}>
    <span style={{ ...styles.fileIconBox, position: 'relative' }}><ArkmeFileIcon fileName={block.fileName} mimeType={block.mimeType} /><UploadProgress block={block} /></span>
    <span style={{ minWidth: 0, flex: '1 1 auto' }}><span style={styles.fileName} title={block.fileName || '未知文件'}>{block.fileName || '未知文件'}</span><small data-arkme-file-meta style={{ display: 'block', whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis', color: arkmeTheme.tertiary }}>{arkmeFileSize(block.size)}{downloadLabel && ` · ${downloadLabel}`}</small></span>
    {downloading && <progress aria-label={`下载 ${block.fileName}`} max={100} value={percent} style={{ position: 'absolute', left: 0, bottom: 0, height: 3, width: '100%' }} />}
  </button>{open && <ArkmeFileViewer block={block} openLocalFile onClose={() => setOpen(false)} />}</>
}

function LongArticleWordCountIcon() {
  return <svg style={styles.articleWordIcon} viewBox="0 0 14 14" fill="none" aria-hidden focusable="false">
    <path d="M8.75 1.75H4.083c-.738 0-1.166 0-1.5.167a1.5 1.5 0 0 0-.666.666c-.167.334-.167.762-.167 1.5v5.834c0 .738 0 1.166.167 1.5.146.292.374.52.666.666.334.167.762.167 1.5.167h5.834c.738 0 1.166 0 1.5-.167.292-.146.52-.374.666-.666.167-.334.167-.762.167-1.5V5.25l-3.5-3.5Z" stroke="currentColor" strokeWidth="1" strokeLinecap="round" strokeLinejoin="round" />
    <path d="M8.75 1.75v2.333c0 .37 0 .584.083.75.073.146.188.261.334.334.166.083.38.083.75.083h2.333M4.667 7.583h4.666M4.667 9.625h2.916" stroke="currentColor" strokeWidth=".875" strokeLinecap="round" strokeLinejoin="round" />
  </svg>
}

export function ArkmeForwardArticleContent({ item }: { item: ArkmeTimelineItem }) {
  useArkmeLocale()
  const [open, setOpen] = useState(false)
  const [openError, setOpenError] = useState('')
  return <>
    {openError && <p role="alert">{openError}</p>}
    <div style={{ maxWidth: '100%', minWidth: 0, padding: '10px 13px', overflow: 'hidden', overflowWrap: 'anywhere', wordBreak: 'break-word', boxSizing: 'border-box', borderRadius: '16px 5px 16px 16px', background: arkmeTheme.messageOwn, border: '1px solid rgba(83,97,145,.045)' }}>
      <ArticleCard title={item.title} text={item.textFormat === 'markdown' ? arkmeMarkdownPlainText(item.textContent) : item.textContent} onOpen={() => { void openLongArticleWindow({ sourceRef: 'snapshot', sourceKey: `snapshot:${item.itemUid}`, displayName: item.title || '转发长文' }, { mode: 'snapshot', item }).then(opened => { if (!opened) setOpen(true) }).catch(error => setOpenError(error instanceof Error ? error.message : '无法打开长文窗口')) }} />
    </div>
    {open && typeof document !== 'undefined' && createPortal(<ArkmeLongArticleSnapshotDialog item={item} onClose={() => { setOpen(false) }} />, document.body)}
  </>
}

function ArticleCard({ title, text, onOpen }: { title: string; text: string; onOpen: () => void }) {
  const heading = title.trim() || text.trim() || '无标题长文'
  const hasTitle = title.trim() !== ''
  const count = normalizedTextLength(text)
  return <button type="button" style={{ ...styles.article, ...styles.articleButton }} data-arkme-long-article="preview" data-arkme-long-article-inner="true" aria-label={`查看长文 ${arkmeEmojiPlainText(heading)}`} onClick={onOpen}>
    <div style={styles.articleHeading}>
      <h3 style={styles.articleTitle}><ArkmeRichText text={heading} presentation="preview" /></h3>
    </div>
    {hasTitle && text.trim() !== '' && <p style={{ ...styles.articlePreview, WebkitLineClamp: 2 }}><ArkmeRichText text={text} presentation="preview" /></p>}
    <span data-arkme-article-meta style={styles.articleMeta}><LongArticleWordCountIcon />{String(count)}{tr("字")}</span>
  </button>
}

type ImagePreviewMode = 'contained' | 'covered' | 'original'

export function arkmeNextImagePreviewMode(mode: ImagePreviewMode): ImagePreviewMode {
  return mode === 'contained' ? 'covered' : mode === 'covered' ? 'original' : 'contained'
}

export function arkmeImagePreviewScale(mode: ImagePreviewMode, viewportWidth: number, viewportHeight: number, imageWidth: number, imageHeight: number): number {
  if (imageWidth <= 0 || imageHeight <= 0) return 1
  if (mode === 'original') return 1
  const ratios = [viewportWidth / imageWidth, viewportHeight / imageHeight]
  return mode === 'contained' ? Math.min(...ratios) : Math.max(...ratios)
}

export function arkmeImagePreviewSpringFrames() {
  // PhotoView: AnimationController.fling(velocity: .4), Flutter's default critical spring.
  const omega = Math.sqrt(500)
  const samples = [{ time: 0, progress: 0 }]
  for (let frame = 1; frame <= 120; frame++) {
    const time = frame / 120
    const progress = Math.min(1, 1.01 + (-1.01 + (.4 - 1.01 * omega) * time) * Math.exp(-omega * time))
    samples.push({ time, progress })
    if (progress >= 1) break
  }
  const duration = samples[samples.length - 1]!.time
  return { duration: duration * 1000, frames: samples.map(({ time, progress }) => ({ offset: time / duration, progress })) }
}

function imagePreviewContentBounds(image: HTMLImageElement, mode: ImagePreviewMode): ImagePreviewRect {
  const bounds = image.getBoundingClientRect()
  const content = mode === 'contained'
    ? arkmeContainedImageRect(bounds.width, bounds.height, image.naturalWidth, image.naturalHeight)
    : { left: 0, top: 0, width: bounds.width, height: bounds.height }
  return { ...content, left: bounds.left + content.left, top: bounds.top + content.top }
}

interface ImagePreviewDragOrigin {
  clientY: number
  scrollTop: number
}

export function arkmeImagePreviewDragTop(origin: ImagePreviewDragOrigin, clientY: number): number {
  return origin.scrollTop + origin.clientY - clientY
}

export function arkmeImagePreviewAnchoredTop(imageYRatio: number, scrollHeight: number, pointerY: number): number {
  const ratio = Math.min(1, Math.max(0, imageYRatio))
  return Math.max(0, ratio * scrollHeight - pointerY)
}

interface ImagePreviewRect {
  left: number
  top: number
  width: number
  height: number
}

export function arkmeContainedImageRect(viewportWidth: number, viewportHeight: number, imageWidth: number, imageHeight: number): ImagePreviewRect {
  if (viewportWidth <= 0 || viewportHeight <= 0 || imageWidth <= 0 || imageHeight <= 0) {
    return { left: 0, top: 0, width: Math.max(0, viewportWidth), height: Math.max(0, viewportHeight) }
  }
  const scale = Math.min(viewportWidth / imageWidth, viewportHeight / imageHeight)
  const width = imageWidth * scale
  const height = imageHeight * scale
  return {
    left: (viewportWidth - width) / 2,
    top: (viewportHeight - height) / 2,
    width,
    height,
  }
}

interface PreviewImageReuse {
  key:string
  store:AttachmentPreviewImages
  current():boolean
  subscribeInvalidation(listener:()=>void):()=>void
}

/** React owns the container; the window owns at most four neighboring images.
 * Reattaching that exact element does not assign src or start a second GET. */
function ReusablePreviewImage({reuse,url,name,style,imageRef,onLoad,onError}:{reuse:PreviewImageReuse;url:string;name:string;style:CSSProperties;imageRef:{current:HTMLImageElement|null};onLoad:((reused?:boolean)=>void)|undefined;onError:(()=>void)|undefined}) {
  const container=useRef<HTMLSpanElement>(null)
  const latest=useRef({reuse,name,style,onLoad,onError});latest.current={reuse,name,style,onLoad,onError}
  const decorate=(image:HTMLImageElement)=>{
    image.alt=latest.current.name;image.draggable=false;image.setAttribute('fetchpriority','high');image.style.cssText=''
    for(const [key,value] of Object.entries(latest.current.style))if(value!==undefined)(image.style as unknown as Record<string,string>)[key]=typeof value==='number'&&value!==0?`${value}px`:String(value)
  }
  useLayoutEffect(()=>{
    const parent=container.current;if(!parent)return
    const retained=reuse.store.take(reuse.key),image=retained??parent.ownerDocument.createElement('img')
    imageRef.current=image;decorate(image)
    let disposed=false
    let finishPermit:(()=>void)|undefined
    const permit=new AbortController()
    const settlePermit=()=>{const done=finishPermit;finishPermit=undefined;done?.()}
    const load=()=>{settlePermit();latest.current.onLoad?.(retained!==undefined)}
    const error=()=>{settlePermit();latest.current.onError?.()}
    image.addEventListener('load',load);image.addEventListener('error',error);parent.append(image)
    if(retained){if(!reuse.store.isPending(image)&&image.complete&&image.naturalWidth>0&&image.naturalHeight>0)latest.current.onLoad?.(true)}
    else if(isAdmittedBrowserMediaUrl(url)){
      void runArkmeBrowserMediaSlot(permit.signal,admittedSignal=>{
        const effectiveSignal=admittedSignal??permit.signal
        effectiveSignal.throwIfAborted()
        return new Promise<void>((resolve,reject)=>{
          const abort=()=>{finishPermit=undefined;image.removeAttribute('src');reject(effectiveSignal.reason)}
          finishPermit=()=>{effectiveSignal.removeEventListener('abort',abort);resolve()}
          effectiveSignal.addEventListener('abort',abort,{once:true})
          image.setAttribute('src',url)
        })
      },'preview').catch(()=>{
        if(!disposed&&!permit.signal.aborted)latest.current.onError?.()
      })
    } else image.setAttribute('src',url)
    return()=>{
      disposed=true;settlePermit();permit.abort()
      image.removeEventListener('load',load);image.removeEventListener('error',error);imageRef.current=null;image.remove()
      reuse.store.releaseActive(image)
      const owner=latest.current.reuse
      const expected=new URL(url,parent.ownerDocument.baseURI).href
      if(image.src!==expected||image.currentSrc!==expected||!reuse.store.retain(reuse.key,image,owner.current,owner.subscribeInvalidation))image.removeAttribute('src')
    }
  },[reuse.store,reuse.key,url])
  useLayoutEffect(()=>{if(imageRef.current)decorate(imageRef.current)})
  return <span ref={container} style={{display:'contents'}} />
}

export function resolveArkmeItemPreviewMeta(
  item: Pick<ArkmeTimelineItem, 'senderName' | 'isMe' | 'sendAtMillis' | 'title' | 'textContent' | 'textFormat' | 'templateKind' | 'displayKind' | 'selfRole' | 'agentSource'>,
  overrides?: { senderName?: string | undefined; sourceLabel?: string | undefined; locate?: ArkmeAttachmentPreviewMeta['locate'] },
): ArkmeAttachmentPreviewMeta {
  const isArticle = item.templateKind === 8 || item.displayKind === 1
  const rawText = (item.textContent ?? '') || (!isArticle ? (item.title ?? '') : '')
  const caption = (item.textFormat === 'markdown' ? arkmeMarkdownPlainText(rawText) : rawText).trim()
  const baseSender = overrides?.senderName?.trim()
    || item.selfRole?.name?.trim()
    || (item.senderName ?? '').trim()
    || (item.isMe ? tr('我') : '')
  const senderName = overrides?.senderName?.trim()
    ? overrides.senderName.trim()
    : (baseSender && item.agentSource?.label ? `${baseSender} · ${item.agentSource.label}` : baseSender)
  return {
    ...(senderName !== '' ? { senderName } : {}),
    ...(overrides?.sourceLabel?.trim() ? { sourceLabel: overrides.sourceLabel.trim() } : {}),
    ...(item.sendAtMillis > 0 ? { sendAtMillis: item.sendAtMillis } : {}),
    ...(caption !== '' ? { caption } : {}),
    ...(overrides?.locate === undefined ? {} : { locate: overrides.locate }),
  }
}

export function buildAttachmentPreviewShowOptions(options: {
  selected: ArkmeContentBlock
  forceDownload?: boolean
  image?: HTMLImageElement | undefined
  meta?: ArkmeAttachmentPreviewMeta | undefined
  generation: number
}): AttachmentPreviewShowOptions {
  const { selected, forceDownload = false, image, meta, generation } = options
  if (forceDownload || selected.kind === 'file') {
    return {
      windowFeatures: 'width=800,height=600,arkmeKind=document',
      fit: { contentWidth: 800, contentHeight: 600, kind: 'document', generation },
    }
  }
  if (selected.kind === 'video') {
    return {
      windowFeatures: 'width=800,height=600,arkmeKind=video',
      fit: { contentWidth: 800, contentHeight: 600, kind: 'video', generation },
    }
  }
  const naturalWidth = image && image.complete && image.naturalWidth > 0
    ? image.naturalWidth
    : selected.imageDimensions?.width ?? 0
  const naturalHeight = image && image.complete && image.naturalHeight > 0
    ? image.naturalHeight
    : selected.imageDimensions?.height ?? 0
  const screenWidth = typeof window !== 'undefined' ? (window.screen?.availWidth || window.innerWidth || 1440) : 1440
  const screenHeight = typeof window !== 'undefined' ? (window.screen?.availHeight || window.innerHeight || 900) : 900
  const hasHeader = Boolean(meta?.senderName?.trim() || meta?.sourceLabel?.trim() || (meta?.sendAtMillis ?? 0) > 0 || meta?.locate)
  const hasCaption = Boolean(meta?.caption?.trim())
  if (naturalWidth > 0 && naturalHeight > 0) {
    const sized = computeAdaptiveImageContentSize({
      naturalWidth,
      naturalHeight,
      screenWidth,
      screenHeight,
      hasHeader,
      hasCaption,
    })
    return {
      windowFeatures: `width=${sized.contentWidth},height=${sized.contentHeight + PREVIEW_NATIVE_TITLEBAR_HEIGHT},arkmeKind=image`,
      fit: { contentWidth: sized.contentWidth, contentHeight: sized.contentHeight, kind: 'image', generation },
    }
  }
  return {
    windowFeatures: 'width=640,height=520,arkmeKind=image',
  }
}

export function ArkmeMediaPreview({ blocks, selected, onSelect, onClose, previewUrl, openLocalFile = true, forceDownload = false, navigation, active = true, onImageError, onImageLoad, imageVisible = true, imageReuse, meta, counter, fitGeneration }: {
  active?: boolean
  imageVisible?: boolean
  onImageError?: (() => void) | undefined
  onImageLoad?: ((reused?:boolean) => void) | undefined
  imageReuse?: PreviewImageReuse | undefined
  navigation?: import('./ArkmeFileViewer.js').ArkmePreviewNavigation | undefined
  meta?: ArkmeAttachmentPreviewMeta | undefined
  counter?: { current: number; total: number } | undefined
  fitGeneration?: number | undefined
  blocks: ArkmeContentBlock[]
  selected: ArkmeContentBlock
  onSelect: (block: ArkmeContentBlock) => void
  onClose: () => void
  previewUrl?: string
  openLocalFile?: boolean
  forceDownload?: boolean
}) {
  const mediaUrl = useArkmeMediaUrl()
  const previewDocument = useContext(AttachmentPreviewSurface)
  const standalone = previewDocument !== undefined
  const document = previewDocument ?? globalThis.document
  const window = document?.defaultView ?? globalThis.window
  useArkmeLocale()
  const index = Math.max(0, blocks.findIndex(block => block.mediaRef === selected.mediaRef))
  const dialogRef = useRef<HTMLDivElement>(null)
  const filePreview = selected.kind === 'file' || forceDownload
  const viewportRef = useRef<HTMLDivElement>(null)
  const previewImageRef = useRef<HTMLImageElement|null>(null)
  const liveControlRef = useRef<HTMLDivElement>(null)
  const zoomAnimationRef = useRef<Animation>()
  const zoomFromRef = useRef<ImagePreviewRect>()
  const draggedRef = useRef(false)
  const blankClickTimer = useRef<ReturnType<typeof setTimeout>>()
  const cancelBlankClick = () => {
    if (blankClickTimer.current !== undefined) clearTimeout(blankClickTimer.current)
    blankClickTimer.current = undefined
  }
  const dragOriginRef = useRef<(ImagePreviewDragOrigin & {
    pointerId: number
    clientX: number
    scrollLeft: number
    custom?: boolean
    panX?: number
    panY?: number
  }) | undefined>(undefined)
  const [imageMode, setImageMode] = useState<ImagePreviewMode>('contained')
  const [zoomSize, setZoomSize] = useState<{ width: number; height: number }>()
  const [rotation, setRotation] = useState<ImagePreviewRotation>(0)
  const [customTransform, setCustomTransform] = useState<{ scale: number; panX: number; panY: number } | undefined>(undefined)
  const [naturalSize, setNaturalSize] = useState<{ width: number; height: number } | undefined>(() => (
    selected.imageDimensions && selected.imageDimensions.width > 0 && selected.imageDimensions.height > 0
      ? { width: selected.imageDimensions.width, height: selected.imageDimensions.height }
      : undefined
  ))
  const [viewportSize, setViewportSize] = useState<{ width: number; height: number }>({ width: 0, height: 0 })
  const [dragging, setDragging] = useState(false)
  const [captionExpanded, setCaptionExpanded] = useState(false)
  const [locating, setLocating] = useState(false)
  const locatingRef = useRef(false)
  const locateTokenRef = useRef(0)
  const gestureActiveRef = useRef(false)
  const gestureBaseScaleRef = useRef<number | undefined>(undefined)
  const livePhoto = useArkmeLivePhotoPlayback(selected)
  const hasLiveControl = livePhoto.control !== null
  const original = useArkmeOriginal(selected, active && selected.kind === 'image')
  const keepLiveCoverPreview = selected.kind === 'image' && selected.dynamicPhoto !== undefined
    && !arkmeCanInlineLocalFile(selected.mimeType, selected.fileName) && selected.mediaRef !== selected.localFileRef
  const originalUrl = previewUrl ?? mediaUrl(selected) ?? (keepLiveCoverPreview ? `${mediaRoute}?ref=${encodeURIComponent(selected.mediaRef)}`
    : original.localRef === undefined ? arkmeContentMediaUrl(selected) : arkmeLocalFileUrl(original.localRef))
  const { notice: actionNotice, showNotice: showActionNotice, clearNotice: clearActionNotice } = useArkmeFileActionNotice(standalone ? 2000 : 800)
  useEffect(() => { clearActionNotice() }, [mediaUrl(selected), clearActionNotice])
  const previousDisabled = navigation === undefined ? index <= 0 : navigation.previous === undefined
  const nextDisabled = navigation === undefined ? index >= blocks.length - 1 : navigation.next === undefined
  const selectedKey = selected.attachmentUid ?? selected.fileAssetUid ?? selected.mediaRef

  const effectiveMeta = active ? meta : undefined
  const effectiveCaption = effectiveMeta?.caption?.trim() ?? ''
  const resolvedCounter = counter ?? (blocks.length > 1 ? { current: index + 1, total: blocks.length } : undefined)
  const hasHeader = Boolean(
    effectiveMeta?.senderName?.trim()
    || effectiveMeta?.sourceLabel?.trim()
    || (effectiveMeta?.sendAtMillis ?? 0) > 0
    || effectiveMeta?.locate
    || (standalone && resolvedCounter !== undefined && resolvedCounter.total > 1),
  )

  const readImageDimensions = useCallback((): { width: number; height: number } | undefined => {
    const img = previewImageRef.current
    if (img && img.naturalWidth > 0 && img.naturalHeight > 0) return { width: img.naturalWidth, height: img.naturalHeight }
    if (naturalSize && naturalSize.width > 0 && naturalSize.height > 0) return naturalSize
    if (selected.imageDimensions && selected.imageDimensions.width > 0 && selected.imageDimensions.height > 0) {
      return { width: selected.imageDimensions.width, height: selected.imageDimensions.height }
    }
    return undefined
  }, [naturalSize, selected.imageDimensions])

  const readViewportDimensions = useCallback((): { width: number; height: number } => {
    const viewport = viewportRef.current
    if (viewport && viewport.clientWidth > 0 && viewport.clientHeight > 0) {
      return { width: viewport.clientWidth, height: viewport.clientHeight }
    }
    return viewportSize
  }, [viewportSize])

  const handleImageLoaded = useCallback((reused?: boolean) => {
    const img = previewImageRef.current
    if (img && img.naturalWidth > 0 && img.naturalHeight > 0) {
      setNaturalSize(current => (
        current?.width === img.naturalWidth && current?.height === img.naturalHeight
          ? current
          : { width: img.naturalWidth, height: img.naturalHeight }
      ))
    }
    onImageLoad?.(reused)
  }, [onImageLoad])

  const admittedPreviewImage = !imageReuse && selected.kind === 'image' && isAdmittedBrowserMediaUrl(originalUrl)
  const latestDirectPreviewUrlRef = useRef<string | undefined>(undefined)
  latestDirectPreviewUrlRef.current = admittedPreviewImage ? undefined : originalUrl
  useEffect(() => {
    if (imageReuse || admittedPreviewImage) return // ReusablePreviewImage or AdmittedMediaImage solely owns src lifecycle.
    const image = previewImageRef.current
    // StrictMode replays setup after cleanup without replacing the image node.
    const directUrl = latestDirectPreviewUrlRef.current
    if (image && !image.hasAttribute('src') && directUrl) image.setAttribute('src', directUrl)
    return () => { image?.removeAttribute('src') }
  }, [imageReuse, admittedPreviewImage])

  useLayoutEffect(() => {
    const viewport = viewportRef.current
    if (!viewport) return
    const syncViewport = () => {
      const w = viewport.clientWidth ?? 0
      const h = viewport.clientHeight ?? 0
      if (w > 0 && h > 0) {
        setViewportSize(current => (current.width === w && current.height === h ? current : { width: w, height: h }))
      }
    }
    const view = previewDocument?.defaultView ?? globalThis.window
    let rafId: number | undefined
    const scheduleSyncViewport = () => {
      if (typeof view?.requestAnimationFrame === 'function') {
        if (rafId !== undefined) view.cancelAnimationFrame(rafId)
        rafId = view.requestAnimationFrame(() => {
          rafId = undefined
          syncViewport()
        })
      } else {
        syncViewport()
      }
    }
    syncViewport()
    const observer = typeof ResizeObserver !== 'undefined' && typeof Element !== 'undefined' && viewport instanceof Element
      ? new ResizeObserver(scheduleSyncViewport)
      : undefined
    observer?.observe(viewport)
    view?.addEventListener?.('resize', syncViewport)
    return () => {
      observer?.disconnect()
      if (rafId !== undefined) view?.cancelAnimationFrame?.(rafId)
      view?.removeEventListener?.('resize', syncViewport)
    }
  }, [selectedKey, previewDocument, filePreview])

  useLayoutEffect(() => {
    const img = previewImageRef.current
    if (img && img.complete && img.naturalWidth > 0 && img.naturalHeight > 0) {
      setNaturalSize(current => (
        current?.width === img.naturalWidth && current?.height === img.naturalHeight
          ? current
          : { width: img.naturalWidth, height: img.naturalHeight }
      ))
    }
  }, [selectedKey, originalUrl, imageVisible])

  // Synchronize host window bounds to tightly wrap the image (or restore reading size for docs/videos).
  useEffect(() => {
    if (!standalone) return
    if (filePreview) {
      attachmentPreviewFit({ contentWidth: 800, contentHeight: 600, kind: 'document', ...(fitGeneration === undefined ? {} : { generation: fitGeneration }) })
      return
    }
    if (selected.kind === 'video') {
      attachmentPreviewFit({ contentWidth: 800, contentHeight: 600, kind: 'video', ...(fitGeneration === undefined ? {} : { generation: fitGeneration }) })
      return
    }
    if (selected.kind !== 'image' || !naturalSize || naturalSize.width <= 0 || naturalSize.height <= 0) return
    const screenW = window?.screen?.availWidth || window?.innerWidth || 1440
    const screenH = window?.screen?.availHeight || window?.innerHeight || 900
    const sized = computeAdaptiveImageContentSize({
      naturalWidth: naturalSize.width,
      naturalHeight: naturalSize.height,
      rotation,
      screenWidth: screenW,
      screenHeight: screenH,
      hasHeader,
      hasCaption: effectiveCaption !== '',
    })
    attachmentPreviewFit({
      contentWidth: sized.contentWidth,
      contentHeight: sized.contentHeight,
      kind: 'image',
      ...(fitGeneration === undefined ? {} : { generation: fitGeneration }),
    })
  }, [standalone, filePreview, selected.kind, naturalSize?.width, naturalSize?.height, rotation, hasHeader, effectiveCaption !== '', fitGeneration, window])

  const fitScale = useMemo(() => {
    if (!naturalSize || viewportSize.width <= 0 || viewportSize.height <= 0) return 1
    return computeImageFitScale(viewportSize.width, viewportSize.height, naturalSize.width, naturalSize.height, rotation, { allowUpscale: !standalone })
  }, [naturalSize, viewportSize.width, viewportSize.height, rotation, standalone])

  const zoomBounds = useMemo(() => computeImageZoomBounds(fitScale), [fitScale])
  const isTransformed = customTransform !== undefined || rotation !== 0
  const displayedScale = useMemo(() => {
    if (customTransform !== undefined) return customTransform.scale
    if (rotation !== 0) return fitScale
    if (imageMode === 'contained') return fitScale
    if (naturalSize && viewportSize.width > 0 && viewportSize.height > 0) {
      return arkmeImagePreviewScale(imageMode, viewportSize.width, viewportSize.height, naturalSize.width, naturalSize.height)
    }
    return 1
  }, [customTransform, rotation, fitScale, imageMode, naturalSize, viewportSize.width, viewportSize.height])

  const canPanCustom = useMemo(() => {
    if (!isTransformed || !naturalSize || viewportSize.width <= 0 || viewportSize.height <= 0) return false
    const rot = rotatedImageDimensions(naturalSize.width, naturalSize.height, rotation)
    return rot.width * displayedScale > viewportSize.width + 1 || rot.height * displayedScale > viewportSize.height + 1
  }, [isTransformed, naturalSize, viewportSize.width, viewportSize.height, rotation, displayedScale])

  useLayoutEffect(() => {
    if (!customTransform || !naturalSize || viewportSize.width <= 0 || viewportSize.height <= 0) return
    const clamped = clampImagePan(customTransform.panX, customTransform.panY, customTransform.scale, viewportSize.width, viewportSize.height, naturalSize.width, naturalSize.height, rotation)
    if (Math.abs(clamped.panX - customTransform.panX) > 0.5 || Math.abs(clamped.panY - customTransform.panY) > 0.5) {
      setCustomTransform(current => (current ? { ...current, ...clamped } : current))
    }
  }, [viewportSize.width, viewportSize.height, rotation, naturalSize, customTransform])

  const applyContinuousZoom = useCallback((nextRawScale: number, anchor?: { clientX: number; clientY: number }) => {
    const dims = readImageDimensions()
    const vp = readViewportDimensions()
    if (!dims || vp.width <= 0 || vp.height <= 0) return
    zoomAnimationRef.current?.cancel()
    zoomAnimationRef.current = undefined
    zoomFromRef.current = undefined
    const curFit = computeImageFitScale(vp.width, vp.height, dims.width, dims.height, rotation, { allowUpscale: !standalone })
    const bounds = computeImageZoomBounds(curFit)
    const clampedNext = clampImageZoomScale(nextRawScale, bounds.minScale, bounds.maxScale)
    const viewport = viewportRef.current
    const rect = viewport && typeof viewport.getBoundingClientRect === 'function' ? viewport.getBoundingClientRect() : undefined
    const anchorX = anchor && rect ? anchor.clientX - rect.left : vp.width / 2
    const anchorY = anchor && rect ? anchor.clientY - rect.top : vp.height / 2
    setCustomTransform(current => {
      const baseScale = current?.scale ?? (
        rotation !== 0 || imageMode === 'contained'
          ? curFit
          : arkmeImagePreviewScale(imageMode, vp.width, vp.height, dims.width, dims.height)
      )
      const basePanX = current?.panX ?? 0
      const basePanY = current?.panY ?? 0
      return zoomAroundViewportPoint({
        scale: baseScale,
        nextScale: clampedNext,
        panX: basePanX,
        panY: basePanY,
        anchorX,
        anchorY,
        viewportWidth: vp.width,
        viewportHeight: vp.height,
        naturalWidth: dims.width,
        naturalHeight: dims.height,
        rotation,
      })
    })
    setImageMode('contained')
  }, [readImageDimensions, readViewportDimensions, rotation, standalone, imageMode])

  const resetZoomToFit = useCallback(() => {
    zoomAnimationRef.current?.cancel()
    zoomAnimationRef.current = undefined
    zoomFromRef.current = undefined
    dragOriginRef.current = undefined
    setDragging(false)
    setImageMode('contained')
    setCustomTransform(undefined)
    const viewport = viewportRef.current
    if (viewport !== null) {
      viewport.scrollLeft = 0
      viewport.scrollTop = 0
    }
  }, [])

  const rotateBy = useCallback((delta: 90 | -90) => {
    zoomAnimationRef.current?.cancel()
    zoomAnimationRef.current = undefined
    zoomFromRef.current = undefined
    dragOriginRef.current = undefined
    setDragging(false)
    setImageMode('contained')
    setCustomTransform(undefined)
    setRotation(current => rotateImagePreview(current, delta))
  }, [])

  const handleZoomStep = useCallback((direction: 'in' | 'out') => {
    const factor = direction === 'in' ? 1.25 : 1 / 1.25
    applyContinuousZoom(displayedScale * factor)
  }, [applyContinuousZoom, displayedScale])

  const zoomHandlerRef = useRef({
    applyContinuousZoom,
    displayedScale,
    zoomBounds,
    canZoom: selected.kind === 'image' && !filePreview,
  })
  zoomHandlerRef.current = {
    applyContinuousZoom,
    displayedScale,
    zoomBounds,
    canZoom: selected.kind === 'image' && !filePreview,
  }

  // Native non-passive wheel + Safari/macOS gesture listeners on the preview document's viewport.
  useEffect(() => {
    const viewport = viewportRef.current
    if (!viewport || typeof viewport.addEventListener !== 'function' || filePreview || selected.kind !== 'image') return
    const onWheel = (event: WheelEvent) => {
      if (!zoomHandlerRef.current.canZoom) return
      event.preventDefault()
      event.stopPropagation()
      if (event.ctrlKey && gestureActiveRef.current) return
      const factor = normalizeWheelZoomFactor(event.deltaY, event.deltaMode, event.ctrlKey)
      if (factor === 1) return
      const next = zoomHandlerRef.current.displayedScale * factor
      zoomHandlerRef.current.applyContinuousZoom(next, { clientX: event.clientX, clientY: event.clientY })
    }
    type GestureLikeEvent = Event & { scale?: number; clientX?: number; clientY?: number }
    const onGestureStart = (event: GestureLikeEvent) => {
      event.preventDefault()
      gestureActiveRef.current = true
      gestureBaseScaleRef.current = zoomHandlerRef.current.displayedScale
    }
    const onGestureChange = (event: GestureLikeEvent) => {
      event.preventDefault()
      if (!gestureActiveRef.current || typeof event.scale !== 'number' || !Number.isFinite(event.scale) || event.scale <= 0) return
      const base = gestureBaseScaleRef.current ?? zoomHandlerRef.current.displayedScale
      const anchor = typeof event.clientX === 'number' && typeof event.clientY === 'number'
        ? { clientX: event.clientX, clientY: event.clientY }
        : undefined
      zoomHandlerRef.current.applyContinuousZoom(base * event.scale, anchor)
    }
    const onGestureEnd = () => {
      gestureActiveRef.current = false
      gestureBaseScaleRef.current = undefined
    }
    viewport.addEventListener('wheel', onWheel, { passive: false })
    viewport.addEventListener('gesturestart', onGestureStart as EventListener, { passive: false })
    viewport.addEventListener('gesturechange', onGestureChange as EventListener, { passive: false })
    viewport.addEventListener('gestureend', onGestureEnd as EventListener)
    return () => {
      viewport.removeEventListener('wheel', onWheel)
      viewport.removeEventListener('gesturestart', onGestureStart as EventListener)
      viewport.removeEventListener('gesturechange', onGestureChange as EventListener)
      viewport.removeEventListener('gestureend', onGestureEnd as EventListener)
      gestureActiveRef.current = false
      gestureBaseScaleRef.current = undefined
    }
  }, [selectedKey, filePreview, selected.kind])

  useLayoutEffect(() => {
    const image = previewImageRef.current
    const control = liveControlRef.current
    if (image === null || control === null) return
    const placeControl = () => {
      if (image.naturalWidth === 0) return
      if (isTransformed) {
        const stage = viewportRef.current
        if (!stage || typeof stage.getBoundingClientRect !== 'function' || typeof image.getBoundingClientRect !== 'function') return
        const stageRect = stage.getBoundingClientRect()
        const imgRect = image.getBoundingClientRect()
        const left = Math.max(14, Math.min(stageRect.width - 64, imgRect.left - stageRect.left + 14))
        const top = Math.max(40, Math.min(stageRect.height - 14, imgRect.bottom - stageRect.top - 14))
        control.style.left = `${left}px`
        control.style.top = `${top}px`
        control.style.visibility = 'visible'
        return
      }
      const canvas = image.parentElement?.getBoundingClientRect()
      if (canvas === undefined) return
      const bounds = imagePreviewContentBounds(image, imageMode)
      control.style.left = `${bounds.left - canvas.left + 14}px`
      control.style.top = `${bounds.top - canvas.top + bounds.height - 14}px`
      control.style.visibility = 'visible'
    }
    placeControl()
    image.addEventListener?.('load', placeControl)
    let observer: ResizeObserver | undefined
    if (typeof ResizeObserver !== 'undefined') {
      try {
        observer = new ResizeObserver(placeControl)
        observer.observe(image)
      } catch {
        observer = undefined
      }
    }
    return () => { image.removeEventListener?.('load', placeControl); observer?.disconnect() }
  }, [selected.mediaRef, originalUrl, imageMode, hasLiveControl, isTransformed, customTransform?.scale, customTransform?.panX, customTransform?.panY, rotation])

  useEffect(() => cancelBlankClick, [selected.mediaRef, onClose])
  useEffect(() => () => {
    zoomAnimationRef.current?.cancel()
    zoomAnimationRef.current = undefined
    zoomFromRef.current = undefined
  }, [selected.mediaRef])

  useEffect(() => {
    setImageMode('contained')
    setRotation(0)
    setCustomTransform(undefined)
    setCaptionExpanded(false)
    locatingRef.current = false
    setLocating(false)
    locateTokenRef.current += 1
    setDragging(false)
    setNaturalSize(
      selected.imageDimensions && selected.imageDimensions.width > 0 && selected.imageDimensions.height > 0
        ? { width: selected.imageDimensions.width, height: selected.imageDimensions.height }
        : undefined,
    )
    clearActionNotice()
    dragOriginRef.current = undefined
    const viewport = viewportRef.current
    if (viewport !== null) {
      viewport.scrollLeft = 0
      viewport.scrollTop = 0
    }
  }, [selectedKey, clearActionNotice])

  useLayoutEffect(() => {
    if (isTransformed) return
    const viewport = viewportRef.current
    if (viewport === null) return
    if (imageMode === 'contained') {
      viewport.scrollLeft = 0
      viewport.scrollTop = 0
    } else {
      viewport.scrollLeft = Math.max(0, (viewport.scrollWidth - viewport.clientWidth) / 2)
      viewport.scrollTop = Math.max(0, (viewport.scrollHeight - viewport.clientHeight) / 2)
    }
    const from = zoomFromRef.current
    zoomFromRef.current = undefined
    const image = previewImageRef.current
    if (from === undefined || image === null || typeof image.animate !== 'function') return
    const to = imagePreviewContentBounds(image, imageMode)
    if (to.width <= 0 || to.height <= 0) return
    const dx = from.left + from.width / 2 - to.left - to.width / 2
    const dy = from.top + from.height / 2 - to.top - to.height / 2
    const scale = from.width / to.width
    const spring = arkmeImagePreviewSpringFrames()
    zoomAnimationRef.current = image.animate(spring.frames.map(({ offset, progress }) => ({
      offset,
      transform: `translate(${dx * (1 - progress)}px, ${dy * (1 - progress)}px) scale(${1 + (scale - 1) * (1 - progress)})`,
      transformOrigin: 'center center',
    })), { duration: spring.duration, easing: 'linear' })
  }, [imageMode, isTransformed])

  useEffect(() => {
    if (!active) return
    const closeOnEscape = (event: KeyboardEvent) => { if (event.key === 'Escape') onClose() }
    const previousOverflow = document.body.style.overflow
    document.body.style.overflow = 'hidden'
    window.addEventListener('keydown', closeOnEscape)
    return () => {
      window.removeEventListener('keydown', closeOnEscape)
      document.body.style.overflow = previousOverflow
    }
  }, [onClose, active])

  useEffect(() => {
    if (filePreview || !active) return
    const dialog = dialogRef.current
    const previous = document.activeElement as HTMLElement | null
    dialog?.focus()
    return () => {
      if (standalone) for (const media of dialog?.querySelectorAll<HTMLMediaElement>('video,audio') ?? []) { media.pause(); media.removeAttribute('src'); media.load() }
      if (document.activeElement === document.body || dialog?.contains(document.activeElement)) previous?.focus()
    }
  }, [filePreview, active])

  const handleLocateOriginal = useCallback(async () => {
    const locateFn = effectiveMeta?.locate
    if (!locateFn || !active || locatingRef.current) return
    const token = ++locateTokenRef.current
    locatingRef.current = true
    setLocating(true)
    try {
      const outcome = await locateFn()
      if (token !== locateTokenRef.current) return
      if (outcome === false) {
        showActionNotice({ message: tr('原消息已删除或暂不可用'), kind: 'error' })
        return
      }
      attachmentPreviewRevealOpener(previewDocument)
      showActionNotice({ message: tr('已定位到原消息'), kind: 'success' })
    } catch (error) {
      if (token !== locateTokenRef.current) return
      showActionNotice({ message: error instanceof Error && error.message ? error.message : tr('定位原消息失败'), kind: 'error' })
    } finally {
      if (token === locateTokenRef.current) {
        locatingRef.current = false
        setLocating(false)
      }
    }
  }, [effectiveMeta?.locate, active, previewDocument, showActionNotice])

  const toggleImageScale = (event?: ReactMouseEvent<HTMLDivElement>) => {
    cancelBlankClick()
    if (isTransformed) {
      const nearFit = Math.abs(displayedScale - fitScale) <= Math.max(0.02, fitScale * 0.05)
      if (!nearFit) {
        if (rotation === 0) resetZoomToFit()
        else setCustomTransform(undefined)
        return
      }
      const targetScale = Math.min(zoomBounds.maxScale, Math.max(fitScale * 2.2, 1))
      applyContinuousZoom(targetScale, event ? { clientX: event.clientX, clientY: event.clientY } : undefined)
      return
    }
    const viewport = viewportRef.current
    if (viewport === null) return
    const image = previewImageRef.current
    if (image === null || image.naturalWidth <= 0 || image.naturalHeight <= 0) return
    const scaleFor = (mode: ImagePreviewMode) => arkmeImagePreviewScale(mode, viewport.clientWidth, viewport.clientHeight, image.naturalWidth, image.naturalHeight)
    const currentScale = scaleFor(imageMode)
    let nextMode = arkmeNextImagePreviewMode(imageMode)
    while (nextMode !== imageMode && scaleFor(nextMode) === currentScale) nextMode = arkmeNextImagePreviewMode(nextMode)
    if (nextMode === imageMode) return
    if (typeof image.animate === 'function' && !window.matchMedia?.('(prefers-reduced-motion: reduce)').matches) {
      zoomFromRef.current = imagePreviewContentBounds(image, imageMode)
    }
    zoomAnimationRef.current?.cancel()
    zoomAnimationRef.current = undefined
    dragOriginRef.current = undefined
    const scale = scaleFor(nextMode)
    setZoomSize({ width: image.naturalWidth * scale, height: image.naturalHeight * scale })
    setImageMode(nextMode)
  }

  const beginImageDrag = (event: ReactPointerEvent<HTMLDivElement>) => {
    draggedRef.current = false
    if (event.button !== 0 || !event.isPrimary) return
    const viewport = viewportRef.current
    if (viewport === null) return
    if (isTransformed) {
      if (!canPanCustom) return
      dragOriginRef.current = {
        pointerId: event.pointerId,
        clientY: event.clientY,
        clientX: event.clientX,
        scrollLeft: 0,
        scrollTop: 0,
        custom: true,
        panX: customTransform?.panX ?? 0,
        panY: customTransform?.panY ?? 0,
      }
      setDragging(true)
      viewport.setPointerCapture?.(event.pointerId)
      return
    }
    if (imageMode === 'contained') return
    if (viewport.scrollHeight <= viewport.clientHeight && viewport.scrollWidth <= viewport.clientWidth) return
    dragOriginRef.current = {
      pointerId: event.pointerId,
      clientY: event.clientY,
      clientX: event.clientX,
      scrollLeft: viewport.scrollLeft,
      scrollTop: viewport.scrollTop,
    }
    setDragging(true)
    viewport.setPointerCapture?.(event.pointerId)
  }

  const moveImageDrag = (event: ReactPointerEvent<HTMLDivElement>) => {
    const origin = dragOriginRef.current
    const viewport = viewportRef.current
    if (origin === undefined || origin.pointerId !== event.pointerId || viewport === null) return
    const dx = event.clientX - origin.clientX
    const dy = event.clientY - origin.clientY
    if (Math.abs(dy) > 3 || Math.abs(dx) > 3) draggedRef.current = true
    if (origin.custom) {
      const dims = readImageDimensions()
      const vp = readViewportDimensions()
      if (dims && vp.width > 0 && vp.height > 0) {
        const clamped = clampImagePan(
          (origin.panX ?? 0) + dx,
          (origin.panY ?? 0) + dy,
          displayedScale,
          vp.width,
          vp.height,
          dims.width,
          dims.height,
          rotation,
        )
        setCustomTransform({ scale: displayedScale, ...clamped })
      }
      event.preventDefault()
      return
    }
    viewport.scrollLeft = origin.scrollLeft + origin.clientX - event.clientX
    viewport.scrollTop = arkmeImagePreviewDragTop(origin, event.clientY)
    event.preventDefault()
  }

  const endImageDrag = (event: ReactPointerEvent<HTMLDivElement>) => {
    const origin = dragOriginRef.current
    if (origin === undefined || origin.pointerId !== event.pointerId) return
    dragOriginRef.current = undefined
    setDragging(false)
    if (event.currentTarget.hasPointerCapture?.(event.pointerId)) event.currentTarget.releasePointerCapture?.(event.pointerId)
  }

  const selectMedia = (block: ArkmeContentBlock) => {
    setImageMode('contained')
    setRotation(0)
    setCustomTransform(undefined)
    setCaptionExpanded(false)
    dragOriginRef.current = undefined
    setDragging(false)
    onSelect(block)
  }

  const closeOnBlankClick = (event: ReactMouseEvent<HTMLDivElement>) => {
    event.stopPropagation()
    cancelBlankClick()
    if (event.detail > 1) return
    if (draggedRef.current) {
      draggedRef.current = false
      return
    }
    if ((event.target as Element).closest('button, video, input, [data-arkme-preview-header], [data-arkme-preview-caption], [data-arkme-media-preview-actions]')) return
    const image = previewImageRef.current
    if (image !== null) {
      const bounds = image.getBoundingClientRect()
      // object-fit leaves blank space inside the img element, just like the desktop photo stage.
      const content = !isTransformed && imageMode === 'contained'
        ? arkmeContainedImageRect(bounds.width, bounds.height, image.naturalWidth, image.naturalHeight)
        : { left: 0, top: 0, width: bounds.width, height: bounds.height }
      const x = event.clientX - bounds.left
      const y = event.clientY - bounds.top
      if (x >= content.left && x < content.left + content.width && y >= content.top && y < content.top + content.height) return
    }
    // A double-click emits clicks first; wait before dismissing newly exposed blank space.
    blankClickTimer.current = setTimeout(() => {
      blankClickTimer.current = undefined
      onClose()
    }, 500)
  }

  if (filePreview) return <ArkmeFileViewer block={selected} blocks={blocks} onSelect={onSelect} onClose={onClose} openLocalFile={openLocalFile} forceDownload={forceDownload} navigation={navigation} />

  const transformCss = isTransformed
    ? `translate3d(${customTransform?.panX ?? 0}px, ${customTransform?.panY ?? 0}px, 0) translate(-50%, -50%) scale(${displayedScale}) rotate(${rotation}deg)`
    : undefined
  const imgStyle: CSSProperties = isTransformed && naturalSize
    ? {
        position: 'absolute',
        left: '50%',
        top: '50%',
        display: 'block',
        width: naturalSize.width,
        height: naturalSize.height,
        maxWidth: 'none',
        maxHeight: 'none',
        userSelect: 'none',
        transform: transformCss,
        transformOrigin: 'center center',
        willChange: 'transform',
        cursor: 'inherit',
      }
    : {
        ...(imageMode === 'contained'
          ? styles.previewImageContained
          : { display: 'block', width: zoomSize?.width, height: zoomSize?.height, maxWidth: 'none', userSelect: 'none' as const }),
        cursor: 'inherit',
      }

  const viewportCursor = dragging
    ? 'grabbing'
    : (canPanCustom || (!isTransformed && imageMode !== 'contained'))
      ? 'grab'
      : 'default'

  const useLegacyModalLayout = !standalone && !hasHeader && effectiveCaption === ''
  return <div ref={dialogRef} tabIndex={-1} style={standalone
    ? { position: 'fixed', inset: 0, zIndex: 1000, display: 'flex', flexDirection: 'column', padding: 0, boxSizing: 'border-box', background: '#141518', color: '#fff', outline: 'none', overflow: 'hidden' }
    : styles.previewOverlay} role="dialog" aria-modal={standalone ? undefined : true} aria-label={selected.fileName} onClick={standalone ? undefined : onClose}
    onKeyDown={event => {
      event.stopPropagation()
      if (event.key === 'Escape' && !event.nativeEvent.isComposing) { event.preventDefault(); onClose(); return }
      const target = event.target as HTMLElement | null
      const inEditable = Boolean(target?.closest?.('input,textarea,select,[contenteditable="true"]'))
      if (selected.kind === 'image' && !event.nativeEvent.isComposing && !inEditable) {
        if ((event.key === '+' || event.key === '=') && !event.altKey) {
          event.preventDefault(); handleZoomStep('in'); return
        }
        if ((event.key === '-' || event.key === '_') && !event.altKey) {
          event.preventDefault(); handleZoomStep('out'); return
        }
        if (event.key === '0' && !event.altKey) {
          event.preventDefault(); setRotation(0); resetZoomToFit(); return
        }
        if ((event.key === 'r' || event.key === 'R') && !event.ctrlKey && !event.metaKey && !event.altKey) {
          event.preventDefault(); rotateBy(event.shiftKey ? -90 : 90); return
        }
      }
      if (event.key === 'Tab') {
        const controls = dialogRef.current?.querySelectorAll<HTMLElement>('button:not(:disabled),a[href],video[controls],audio[controls]')
        const first = controls?.[0], last = controls?.[controls.length - 1]
        if (event.shiftKey && (document.activeElement === first || document.activeElement === dialogRef.current)) { event.preventDefault(); last?.focus() }
        else if (!event.shiftKey && (document.activeElement === last || document.activeElement === dialogRef.current)) { event.preventDefault(); first?.focus() }
      }
    }}>
    <div style={standalone
      ? { position: 'relative', width: '100%', height: '100%', minWidth: 0, minHeight: 0, display: 'flex', flexDirection: 'column', overflow: 'hidden' }
      : useLegacyModalLayout
        ? styles.previewBody
        : { ...styles.previewBody, display: 'flex', flexDirection: 'column' }} onClick={standalone ? undefined : closeOnBlankClick}>
      <style>{`
        [data-arkme-preview-close]:hover { background: rgba(20,22,24,.4) !important; }
        [data-arkme-preview-close]:active { background: rgba(20,22,24,.5) !important; }
        [data-arkme-media-preview-actions] button:not(:disabled):hover,
        [data-arkme-preview-header] button:not(:disabled):hover,
        [data-arkme-preview-caption] button:not(:disabled):hover { box-shadow: inset 0 0 0 30px rgba(255,255,255,.14); }
        [data-arkme-media-preview-actions] button:not(:disabled):active,
        [data-arkme-preview-header] button:not(:disabled):active,
        [data-arkme-preview-caption] button:not(:disabled):active { box-shadow: inset 0 0 0 30px rgba(255,255,255,.20); }
      `}</style>
      {!standalone && <ArkmeCloseButton type="button" style={{ ...styles.previewClose, zIndex: 3 }} data-arkme-preview-close aria-label={tr("关闭预览")} title={tr("关闭预览")} onClick={onClose} />}
      <ArkmeMediaPreviewHeader
        meta={effectiveMeta}
        mediaKind={selected.kind === 'video' ? 'video' : 'image'}
        standalone={standalone}
        active={active}
        locating={locating}
        counter={standalone ? resolvedCounter : undefined}
        onLocate={effectiveMeta?.locate ? () => { void handleLocateOriginal() } : undefined}
      />
      <div style={standalone
        ? { position: 'relative', flex: '1 1 0%', minWidth: 0, minHeight: 0, overflow: 'hidden' }
        : useLegacyModalLayout
          ? styles.previewStage
          : { position: 'relative', flex: '1 1 0%', minWidth: 0, minHeight: 0, overflow: 'hidden', borderRadius: 12, marginTop: hasHeader ? 6 : 30, marginBottom: 8 }}>
        {selected.kind === 'image'
          ? <div
            ref={viewportRef}
            hidden={!imageVisible} aria-hidden={!imageVisible || undefined} {...(!imageVisible ? { inert: '' } : {})}
            style={{
              ...styles.previewViewport,
              overflow: 'hidden',
              visibility: livePhoto.playing ? 'hidden' : 'visible',
              cursor: viewportCursor,
            }}
            data-arkme-image-preview-viewport="true"
            data-arkme-image-preview-mode={isTransformed ? 'custom' : imageMode}
            data-arkme-image-preview-scale={String(Math.round(displayedScale * 100))}
            data-arkme-image-preview-rotation={String(rotation)}
            onDoubleClick={toggleImageScale}
            onPointerDown={beginImageDrag}
            onPointerMove={moveImageDrag}
            onPointerUp={endImageDrag}
            onPointerCancel={endImageDrag}
          >
            <div style={isTransformed
              ? { width: '100%', height: '100%', overflow: 'hidden', position: 'relative' }
              : { ...(imageMode === 'contained' ? styles.previewCanvasContained : { width: zoomSize?.width, height: zoomSize?.height, minWidth: '100%', minHeight: '100%', display: 'grid', placeItems: 'center' }), position: 'relative' }}>
              {imageReuse?<ReusablePreviewImage reuse={imageReuse} url={originalUrl} name={selected.fileName} imageRef={previewImageRef} onLoad={handleImageLoaded} onError={onImageError}
                style={imgStyle} />:renderAdmittedMediaImage({
                eagerVisibility: true,
                admissionLane: 'preview',
                ref: previewImageRef,
                ...({ fetchpriority: 'high' } as Record<string, unknown>),
                src: originalUrl,
                alt: selected.fileName,
                onError: onImageError,
                onLoad: () => handleImageLoaded(false),
                draggable: false,
                style: imgStyle,
              })}
              {hasLiveControl && <div ref={liveControlRef} data-arkme-live-photo-overlay style={{ position: 'absolute', display: 'flex', visibility: 'hidden', transform: 'translateY(-100%)', zIndex: 1 }} onPointerDown={event => event.stopPropagation()} onDoubleClick={event => event.stopPropagation()}>
                {livePhoto.control}
              </div>}
            </div>
          </div>
          : <PreviewVideoPlayer key={originalUrl} originalUrl={originalUrl} block={selected} />}
        {livePhoto.video !== null && <div style={{ position: 'absolute', inset: 0, overflow: 'hidden', pointerEvents: 'none' }}>
          <div style={isTransformed && naturalSize
            ? { position: 'absolute', left: '50%', top: '50%', width: naturalSize.width, height: naturalSize.height, transform: transformCss, transformOrigin: 'center center' }
            : { width: '100%', height: '100%' }}>
            {livePhoto.video}
          </div>
        </div>}
      </div>
      {effectiveCaption !== '' && (
        <ArkmeMediaPreviewCaption
          caption={effectiveCaption}
          expanded={captionExpanded}
          onToggleExpanded={() => setCaptionExpanded(value => !value)}
          standalone={standalone}
          targetDocument={document}
          onNotice={showActionNotice}
        />
      )}
      <div
        style={standalone
          ? { flexShrink: 0, display: 'flex', flexWrap: 'wrap', alignItems: 'center', justifyContent: 'center', gap: '6px 10px', padding: '7px 10px', background: 'rgba(20, 21, 24, 0.96)', borderTop: '1px solid rgba(255,255,255,.08)', color: '#fff', zIndex: 2 }
          : useLegacyModalLayout
            ? { ...styles.previewActions, gap: '6px 10px', flexWrap: 'wrap' }
            : { flexShrink: 0, display: 'flex', flexWrap: 'wrap', alignItems: 'center', justifyContent: 'center', gap: '6px 10px', padding: '6px 10px', color: '#fff', zIndex: 2 }}
        data-arkme-media-preview-actions="bottom"
        onClick={event => event.stopPropagation()}
        onDoubleClick={event => event.stopPropagation()}
        onWheel={event => event.stopPropagation()}
      >
        {selected.kind === 'image' && (
          <ArkmeMediaPreviewZoomAndRotateControls
            scale={displayedScale}
            minScale={zoomBounds.minScale}
            maxScale={zoomBounds.maxScale}
            rotation={rotation}
            disabled={!naturalSize}
            onScaleChange={nextScale => applyContinuousZoom(nextScale)}
            onZoomStep={handleZoomStep}
            onResetZoom={resetZoomToFit}
            onRotate={rotateBy}
            zoomOnly
          />
        )}
        <div style={{ display: 'inline-flex', alignItems: 'center', gap: 8, flexWrap: 'nowrap' }}>
          {(!standalone || blocks.length > 1 || navigation?.previous || navigation?.next) && (
            <div style={{ display: 'inline-flex', alignItems: 'center', gap: 6 }}>
              <ArkmeFileActionNavButton label={tr("上一个媒体")} direction="left" disabled={previousDisabled} onClick={() => { if (!previousDisabled) { if (navigation) navigation.previous?.(); else selectMedia(blocks[index - 1]!) } }} />
              {!standalone && blocks.length > 1 && <span style={{ color: 'rgba(255,255,255,.78)', fontSize: 12, fontVariantNumeric: 'tabular-nums' }}>{index + 1} / {blocks.length}</span>}
              <ArkmeFileActionNavButton label={tr("下一个媒体")} direction="right" disabled={nextDisabled} onClick={() => { if (!nextDisabled) { if (navigation) navigation.next?.(); else selectMedia(blocks[index + 1]!) } }} />
            </div>
          )}
          {selected.kind === 'image' && (
            <ArkmeMediaPreviewZoomAndRotateControls
              scale={displayedScale}
              minScale={zoomBounds.minScale}
              maxScale={zoomBounds.maxScale}
              rotation={rotation}
              disabled={!naturalSize}
              onScaleChange={nextScale => applyContinuousZoom(nextScale)}
              onZoomStep={handleZoomStep}
              onResetZoom={resetZoomToFit}
              onRotate={rotateBy}
              rotateOnly
            />
          )}
          <fieldset disabled={!active} style={{border:0,margin:0,padding:0,minWidth:0}}>
            <ArkmeFileActions block={selected} original={original} copySourceUrl={previewUrl ?? mediaUrl(selected) ?? (selected.mediaRef === selected.localFileRef ? undefined : `${mediaRoute}?ref=${encodeURIComponent(selected.mediaRef)}`)} copyImage={() => previewImageRef.current} onImageCopyNotice={showActionNotice} onDownloadNotice={standalone ? showActionNotice : undefined} showDownloadStatus={false} hideDownloadAfterSave={false} style={{ gap: 8 }} />
          </fieldset>
        </div>
      </div>
      <ArkmeFileActionToast notice={actionNotice} style={styles.previewActionToast} />
    </div>
  </div>
}

function splitVisualRuns(blocks: ArkmeContentBlock[]): Array<ArkmeContentBlock | ArkmeContentBlock[]> {
  const rows: Array<ArkmeContentBlock | ArkmeContentBlock[]> = []
  for (const block of blocks) {
    if (block.renderRole === 3 && block.kind === 'image') {
      rows.push(block)
      continue
    }
    if (block.kind !== 'image' && block.kind !== 'video') {
      rows.push(block)
      continue
    }
    const tail = rows.at(-1)
    if (Array.isArray(tail)) tail.push(block)
    else rows.push([block])
  }
  return rows
}

function arkmeSharedRecordingClockText(value: number): string {
  const millis = value > 0 && value < 100_000_000_000 ? value * 1000 : value
  if (millis <= 0) return ''
  const date = new Date(millis)
  return arkmeWallClockIso(date.getTime()).slice(11, 16)
}

export function arkmeSharedRecordingTimeText(
  recording: Pick<ArkmeSharedRecordingPreview, 'timeRangeText' | 'displayAtMillis' | 'endAtMillis'>,
): string {
  const explicit = recording.timeRangeText.trim().replace(/\s+/gu, ' ')
  if (explicit !== '') {
    const matches = [...explicit.matchAll(/(?:^|\D)([0-2]?\d):([0-5]\d)(?::[0-5]\d)?/gu)]
    if (matches.length >= 2) {
      const start = `${String(matches[0]?.[1] ?? '').padStart(2, '0')}:${matches[0]?.[2] ?? '00'}`
      const end = `${String(matches[1]?.[1] ?? '').padStart(2, '0')}:${matches[1]?.[2] ?? '00'}`
      return `${start} - ${end}`
    }
    if (matches.length === 1) return `${String(matches[0]?.[1] ?? '').padStart(2, '0')}:${matches[0]?.[2] ?? '00'}`
    return explicit
  }
  const start = arkmeSharedRecordingClockText(recording.displayAtMillis)
  const end = arkmeSharedRecordingClockText(recording.endAtMillis)
  if (start !== '' && end !== '' && end !== start) return `${start} - ${end}`
  return start || end
}

function arkmeSharedRecordingParticipantsText(recording: Pick<ArkmeSharedRecordingPreview, 'participants'>): string {
  const names = recording.participants.map(participant => participant.displayName.trim()).filter(name => name !== '')
  return names.length === 0 ? '' : `参与者：${names.join(' / ')}`
}

export function arkmeRelatedRecordingItemFromSharedRecordingPreview(
  recording: ArkmeSharedRecordingPreview,
  owner?: Pick<ArkmeTimelineItem, 'itemUid' | 'isMe'>,
): ArkmeRelatedRecordingItem {
  const startAtMillis = recording.displayAtMillis
  const endAtMillis = recording.endAtMillis > 0 ? recording.endAtMillis : startAtMillis
  const participants = recording.participants.map((participant, index) => ({
    speakerId: participant.refUserId === undefined ? `shared-recording-participant:${String(index)}` : `user:${String(participant.refUserId)}`,
    ...(participant.refUserId === undefined ? {} : { refUserId: participant.refUserId }),
    displayName: participant.displayName,
    role: participant.role,
  }))
  return {
    recordingRef: `shared-recording:${recording.sourceDigest}`,
    ...(recording.detailRef === undefined ? {} : { sharedRecordingDetailRef: recording.detailRef }),
    startAtMillis,
    endAtMillis,
    timeRangeText: arkmeSharedRecordingTimeText(recording),
    title: recording.title,
    summary: recording.summary,
    summaryStatus: 2,
    ...(recording.transcript === undefined ? {} : { transcript: recording.transcript }),
    transcriptAvailable: recording.transcriptAvailable,
    speakers: participants.map(participant => ({
      speakerId: participant.speakerId,
      ...(participant.refUserId === undefined ? {} : { refUserId: participant.refUserId }),
      nickname: participant.displayName,
    })),
    participants,
    isSharedByOther: owner?.isMe !== true,
  }
}

export function arkmeRelatedRecordingItemFromSharedRecording(item: ArkmeTimelineItem): ArkmeRelatedRecordingItem | undefined {
  return item.sharedRecording === undefined
    ? undefined
    : arkmeRelatedRecordingItemFromSharedRecordingPreview(item.sharedRecording, item)
}

export interface ArkmeMailCardContext {
  teamRef?: string
  canReply?: boolean
}

function isAuthorizedPresentedImageElement(
  image: HTMLImageElement,
  block: ArkmeContentBlock,
  mediaAccess: ArkmeMediaAccess,
): boolean {
  if (!image.isConnected || !image.complete || image.naturalWidth <= 0 || image.naturalHeight <= 0) return false
  if (image.src !== image.currentSrc) return false
  const rawUrl = mediaAccess.url(block)
  if (!rawUrl) return false
  const expected = new URL(rawUrl, image.ownerDocument.baseURI).href
  if (image.src === expected) return true
  const expectedThumb = new URL(teamGalleryThumbnailUrl(rawUrl), image.ownerDocument.baseURI).href
  if (image.src === expectedThumb) return true
  const scopeKey = galleryAccountScope()
  const assetIdentity = mediaAccess.imageIdentity?.(block)
  const cachedBlobUrl = scopeKey && assetIdentity ? mediaPresentationStore.current(scopeKey, assetIdentity)?.src : undefined
  return cachedBlobUrl !== undefined && image.src === cachedBlobUrl
}

export function ArkmeMessageContent({ sessionAttachmentPreview = false, attachmentNavigationKey, item, sourceRef, sourceIdentityKey, sourceDisplayName, onLongArticleUpdated, highlightMentions = false, collapseText = true, presentation = 'bubble', readOnly = false, shareWebsite, onMessageCopyLinkOpen, onMentionClick, isMentionClickable, entitySpans, onEntityMentionClick, mediaSelectionIsExplicit = false, onCallDetailOpen, onArticleOpen, onForwardDetailOpen, onStickerClick, onStickerForward, onOpenStickerAuthorProfile, onLaunchStickerWorkshop, onMediaRetry, selectionTarget, mailContext }: {
  sessionAttachmentPreview?: boolean
  attachmentNavigationKey?:string|undefined
  item: ArkmeTimelineItem
  selectionTarget?: MessageSelectionTarget | undefined
  presentation?: 'bubble' | 'detail'
  readOnly?: boolean
  sourceRef?: string
  sourceIdentityKey?: string
  sourceDisplayName?: string
  onLongArticleUpdated?: (detail: ArkmeLongArticleDetail) => void
  highlightMentions?: boolean
  collapseText?: boolean
  shareWebsite?: string
  onMessageCopyLinkOpen?: (sid: string) => void
  onMentionClick?: ArkmeMentionClickHandler
  isMentionClickable?: ArkmeMentionClickPredicate
  entitySpans?: readonly VerifiedRecordEntitySpan[]
  onEntityMentionClick?: ArkmeEntityMentionClickHandler
  mediaSelectionIsExplicit?: boolean
  onCallDetailOpen?: (videoUrl?: string) => void
  onForwardDetailOpen?: () => void
  onArticleOpen?: () => void
  onStickerClick?: (block: ArkmeContentBlock, src: string) => void
  onStickerForward?: () => void
  onOpenStickerAuthorProfile?: (author: StickerPackAuthorView) => void
  onLaunchStickerWorkshop?: (context: StickerWorkshopStarterContext) => void
  onMediaRetry?: (block: ArkmeContentBlock, attempt: number) => void
  mailContext?: ArkmeMailCardContext
}) {
  useArkmeLocale()
  const selectionRef = useMessageTextSelectionTarget(arkmeMessageCopyText(item), readOnly ? undefined : (selectionTarget ?? (
    sourceRef && item.status === 1 && item.messageActionRef && !item.callRecord && !item.forwardRecords && !item.sharedRecording
      && item.templateKind !== 8 && item.displayKind !== 1
      ? { item, sourceRef } : undefined)))
  const mediaRoot=useRef<HTMLElement|null>(null)
  const contentRef=useCallback((element:HTMLElement|null)=>{mediaRoot.current=element;selectionRef(element)},[selectionRef])
  const mediaUrl = useArkmeMediaUrl()
  const mediaAccess = useContext(ArkmeMediaAccessContext)
  const attachmentNavigation=useContext(ArkmeAttachmentNavigationContext)
  const [articleWindowError, setArticleWindowError] = useState('')
  const readMentionMembers = useReadMentionMembers(item.itemUid, sourceRef)
  // Access references rotate on new messages; only a different conversation ends this media scope.
  const mediaSourceKey = sourceIdentityKey ?? sourceRef
  const lastMedia = useRef<{ sourceKey: string | undefined; item: ArkmeTimelineItem }>()
  const snapshot = lastMedia.current
  const previous = snapshot !== undefined && snapshot.sourceKey === mediaSourceKey ? snapshot.item : undefined
  const version = item.recordVersion ?? item.version
  const display = mediaSelectionIsExplicit ? item : retainPartialTimelineMedia(previous, item)
  useEffect(() => {
    lastMedia.current = { sourceKey: mediaSourceKey, item: display }
  }, [display, mediaSourceKey])
  const blocks = [...(display.contentBlocks ?? [])].sort((left, right) => left.sortOrder - right.sortOrder)
  const visualBlocks = blocks.filter(block => block.kind !== 'audio')
  const mountedPresentation=useRef({blocks:visualBlocks,mediaAccess})
  mountedPresentation.current={blocks:visualBlocks,mediaAccess}
  useLayoutEffect(()=>{
    if(!attachmentNavigation||!attachmentNavigationKey||!mediaAccess?.imagePresentation)return
    return attachmentNavigation.registerPresentation(attachmentNavigationKey,String(version),(entry,target)=>{
      const current=mountedPresentation.current,access=current.mediaAccess,element=mediaRoot.current
      if(!element?.isConnected||!access?.imagePresentation?.current())return undefined
      const selected=current.blocks.find(block=>block.kind==='image'&&attachmentNavigationBlocksEqual(entry,block,target))
      if(!selected)return undefined
      try{
        const image=Array.from(element.querySelectorAll('img')).find(value=>isAuthorizedPresentedImageElement(value,selected,access))
        if(image)return {blocks:current.blocks,selected,mediaAccess:access,image}
      }catch{/* An unavailable presentation keeps the ordinary authorized read. */}
      return undefined
    })
  },[attachmentNavigation,attachmentNavigationKey,version,!!mediaAccess?.imagePresentation])
  const [preview, setPreview] = useState<{ sourceKey?: string | undefined; itemUid: string; fileAssetUid?: string | undefined; mediaRef: string; forceDownload?: boolean }>()
  const previewBlock = preview !== undefined && preview.sourceKey === mediaSourceKey && preview.itemUid === item.itemUid && item.status === 1
    ? visualBlocks.find(block => preview.fileAssetUid !== undefined ? block.fileAssetUid === preview.fileAssetUid : block.mediaRef === preview.mediaRef)
    : undefined
  useEffect(() => {
    if (preview !== undefined && previewBlock === undefined) setPreview(undefined)
  }, [preview, previewBlock])
  const [previewError, setPreviewError] = useState('')
  const [stickerDetailTarget, setStickerDetailTarget] = useState<{ block: ArkmeContentBlock; src: string }>()
  useEffect(() => {
    setStickerDetailTarget(undefined)
  }, [mediaSourceKey, item.itemUid])
  useEffect(() => {
    if (item.status !== 1) setStickerDetailTarget(undefined)
  }, [item.status])
  const isArticle = item.templateKind === 8 || item.displayKind === 1
  const bodyTextFormat = item.senderKind === 'bot' && item.textContent.trim() !== ''
    ? 'markdown' : item.textFormat ?? 'plain'
  const text = item.textContent || (!isArticle && blocks.length === 0 ? item.title : '')
  const linkLabelMode: ArkmeLinkLabelMode = presentation === 'detail' ? 'raw' : 'resolved'
  const docsTargets = useMemo(
    () => (linkLabelMode === 'resolved' && text ? collectDocsLinkTargets(text, bodyTextFormat) : []),
    [linkLabelMode, text, bodyTextFormat],
  )
  const [articleOpen, setArticleOpen] = useState(false)
  const [failures, setFailures] = useState<Map<string, MediaFailure>>(() => new Map())
  const [retryVersions, setRetryVersions] = useState<Map<string, number>>(() => new Map())
  const mediaRevision = `${sourceRef ?? ''}\0${item.itemUid}\0${String(version ?? '')}\0${blocks.map(block => `${block.mediaRef}:${block.thumbnailRef ?? ''}:${block.kind}`).join(',')}`
  useEffect(() => {
    setFailures(new Map())
    setRetryVersions(new Map())
  }, [mediaRevision])
  if (item.callRecord !== undefined) return <ArkmeCallRecordContent call={item.callRecord} revision={version} onOpenDetail={onCallDetailOpen} />
  if (item.mailCard !== undefined) {
    const mail = item.mailCard
    const subject = item.title?.trim() || tr('(无主题)')
    const senderText = mail
      ? mail.direction === 'outbound'
        ? `${tr('发往')} ${mail.primaryToEmail}`
        : mail.fromName && mail.fromEmail
          ? `${mail.fromName} <${mail.fromEmail}>`
          : mail.fromName || mail.fromEmail
      : ''
    const snippet = (item.textContent || '').replace(/^✉️\s*\[邮件]\s*[^\n]*\n?/, '').trim()
    const meta = [
      mail && mail.ccCount > 0 ? `${tr('抄送')} ${mail.ccCount}` : '',
      mail && mail.attachmentCount > 0 ? `📎 ${mail.attachmentCount}${mail.firstAttachmentName ? ` · ${mail.firstAttachmentName}` : ''}` : '',
      mail?.repliedByMemberName ? `${mail.repliedByMemberName}${tr('已回复')}` : '',
    ].filter(Boolean).join(' · ')
    const teamRef = mailContext?.teamRef
    const canReplyCard = mailContext?.canReply !== false
    return <div
      data-arkme-mail-card={mail?.mailUid ?? ''}
      role="button"
      tabIndex={0}
      onClick={() => { if (mail?.mailUid) arkmeMailMiniApp.open({ route: 'detail', mail_uid: mail.mailUid, ...(teamRef ? { team_ref: teamRef } : {}) }) }}
      onKeyDown={e => { if ((e.key === 'Enter' || e.key === ' ') && mail?.mailUid) { e.preventDefault(); arkmeMailMiniApp.open({ route: 'detail', mail_uid: mail.mailUid, ...(teamRef ? { team_ref: teamRef } : {}) }) } }}
      style={{
        display: 'grid',
        gap: 6,
        padding: '10px 12px',
        borderRadius: 10,
        border: mail?.hasUnverifiedWarning ? '1px solid #d97706' : '1px solid var(--arkme-border, #e5e7eb)',
        background: 'var(--arkme-surface, #f9fafb)',
        cursor: mail?.mailUid ? 'pointer' : 'default',
        maxWidth: 360,
      }}
    >
      <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8 }}>
        <strong style={{ fontSize: 14, lineHeight: '20px', wordBreak: 'break-word' }}>✉️ {subject}</strong>
        {mail?.hasUnverifiedWarning && <span style={{ fontSize: 11, color: '#b45309', background: '#fef3c7', padding: '1px 6px', borderRadius: 6, flexShrink: 0 }}>{tr('未验签')}</span>}
      </div>
      {senderText && <div style={{ fontSize: 12, color: 'var(--arkme-secondary, #6b7280)', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{senderText}</div>}
      {snippet && <div style={{ fontSize: 13, lineHeight: '19px', color: 'var(--arkme-text, #374151)', display: '-webkit-box', WebkitLineClamp: 3, WebkitBoxOrient: 'vertical', overflow: 'hidden' }}>{snippet}</div>}
      <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8, fontSize: 12, color: 'var(--arkme-secondary, #6b7280)', borderTop: '1px solid var(--arkme-border, #e5e7eb)', paddingTop: 6 }}>
        <span>{meta || tr('点击查看邮件详情')}</span>
        {mail?.mailUid && canReplyCard && <button
          type="button"
          data-arkme-mail-card-reply={mail.mailUid}
          onClick={e => { e.stopPropagation(); arkmeMailMiniApp.open({ route: 'reply', mail_uid: mail.mailUid, ...(teamRef ? { team_ref: teamRef } : {}) }) }}
          style={{ border: 'none', background: 'transparent', color: 'var(--arkme-accent, #2563eb)', cursor: 'pointer', fontSize: 12, fontWeight: 500, padding: 0 }}
        >{tr('回复')}</button>}
      </div>
    </div>
  }
  if (item.dingTalkBindNotice !== undefined) return <div ref={contentRef}><ArkmeDingTalkBindNoticeCard notice={item.dingTalkBindNotice} own={item.isMe} /></div>
  const selfQuote = selectedTextNotePresentation(item.textContent, item.localSelfQuote)
  if (selfQuote && item.status === 1 && item.textFormat !== 'markdown') return <div data-arkme-message-content="message" data-arkme-content-presentation={presentation}>
    <SelectedTextSelfNoteContent contentRef={contentRef} value={selfQuote} detail={presentation === 'detail'} recordUid={item.itemUid} {...(sourceRef&&item.messageActionRef?{sourceRef,messageActionRef:item.messageActionRef}:{})} />
  </div>
  if (item.forwardRecords !== undefined) {
    const recording = recordingForwardItem(item.forwardRecords)
    const forwardTitle = recording ? recordingShareTitle(recording.senderName, recording.segmentCount ?? recording.segments.length) : item.forwardRecords.title
    const itemLines = item.forwardRecords.items.flatMap(value => {
      if (value.segments?.length) return value.segments.map(segment => `${segment.speakerName}：${segment.textContent || '语音片段'}`)
      const summary = value.forwardRecords?.title || value.title.trim() || (value.textFormat === 'markdown' ? arkmeMarkdownPlainText(value.textContent) : value.textContent) || value.contentLabel || value.contentBlocks?.[0]?.fileName || '非文本内容'
      return [`${value.senderName}：${summary}`]
    })
    const previewLines = (itemLines.length > 0 ? itemLines : item.forwardRecords.summaryLines).slice(0, 3)
    const preview = <>
      <span style={{ ...styles.forwardTitle, display: 'block' }} title={arkmeEmojiPlainText(forwardTitle)}><ArkmeRichText text={forwardTitle} presentation="preview" /></span>
      <span style={styles.forwardLines}>
        {(previewLines.length > 0 ? previewLines : ['原快记暂不可查看']).map((line, index) => <span
          key={`${String(index)}:${line}`}
          style={styles.forwardLine}
        ><ArkmeRichText text={line} presentation="preview" highlightMentions={highlightMentions} /></span>)}
      </span>
    </>
    return <div ref={contentRef} style={styles.forwardCard} data-arkme-forward-records-card="true">
      {onForwardDetailOpen ? <button type="button" aria-label={forwardTitle} onClick={onForwardDetailOpen}
        style={{ display: 'block', width: '100%', padding: '10px 12px', borderRadius: 8, border: `1px solid ${arkmeTheme.borderSoft}`, background: arkmeTheme.layer1, color: 'inherit', textAlign: 'left', font: 'inherit', cursor: 'pointer' }}>
        {preview}
      </button> : preview}
    </div>
  }
  if (item.sharedRecording !== undefined) {
    const timeText = arkmeSharedRecordingTimeText(item.sharedRecording)
    const participantsText = arkmeSharedRecordingParticipantsText(item.sharedRecording)
    return <div ref={contentRef} style={styles.sharedRecordingCard} data-arkme-shared-recording-card="true">
      <div style={styles.sharedRecordingTop}>
        <p style={styles.sharedRecordingTitle} title={arkmeEmojiPlainText(item.sharedRecording.title)}><ArkmeRichText text={item.sharedRecording.title} presentation="preview" /></p>
        {item.representation && <TeamRepresentationBadge value={item.representation} />}
        {timeText !== '' && <span style={styles.sharedRecordingTime}>{timeText}</span>}
      </div>
      <p style={styles.sharedRecordingSummary}><ArkmeRichText text={item.sharedRecording.summary} presentation="preview" highlightMentions={highlightMentions} /></p>
      {participantsText !== '' && <p style={styles.sharedRecordingParticipants}>{participantsText}</p>}
    </div>
  }
  const markFailed = (block: ArkmeContentBlock, failure: MediaFailure = 'retryable') => {
    setFailures(current => new Map(current).set(block.mediaRef, failure))
  }
  const retryMedia = (block: ArkmeContentBlock) => {
    const nextAttempt = (retryVersions.get(block.mediaRef) ?? 0) + 1
    setRetryVersions(current => {
      const next = new Map(current)
      next.set(block.mediaRef, nextAttempt)
      return next
    })
    setFailures(current => {
      const next = new Map(current)
      next.delete(block.mediaRef)
      return next
    })
    onMediaRetry?.(block, nextAttempt)
  }
  const openPreview = (block: ArkmeContentBlock, forceDownload = false, image?: HTMLImageElement) => {
    if (sessionAttachmentPreview && attachmentPreviewBridge()?.version === 1) {
      try {
        const entry=!forceDownload&&(block.kind==='image'||block.kind==='video')?attachmentNavigation?.getSnapshot().find(value=>value.key===attachmentNavigationKey):undefined
        const navigation=entry&&attachmentNavigation?{owner:attachmentNavigation,entryKey:entry.key,version:entry.version}:undefined
        openSessionAttachmentPreview(visualBlocks, block, entry?.source??`${mediaSourceKey ?? ''}:${item.itemUid}`, forceDownload, mediaAccess, image, navigation, entry?.meta ?? resolveArkmeItemPreviewMeta(display))
        setPreviewError('')
      } catch { setPreviewError('无法创建预览窗口，请再次点击附件重试') }
      return
    }
    setPreview({ sourceKey: mediaSourceKey, itemUid: item.itemUid, fileAssetUid: block.fileAssetUid, mediaRef: block.mediaRef, forceDownload })
  }
  const openAsFile = (block: ArkmeContentBlock) => { openPreview(block, true) }
  // A voice note's single audio owns its transcript even with photos/files.
  // Generic attachments and ambiguous multi-audio notes retain their order.
  const isVoiceNote = item.templateKind === 3 || item.templateKind === 4
  const audioBlocks = blocks.filter(block => block.kind === 'audio' && (!block.attachmentState || block.localFileRef))
  const inlineVoice = !isArticle && audioBlocks.length === 1
    && (isVoiceNote || (item.templateKind === undefined && blocks.length === 1)) ? audioBlocks[0] : undefined
  const renderVoice = (block: ArkmeContentBlock, withTranscript = false) => <ArkmeVoiceContent
    key={block.mediaRef}
    sourceKey={`${sourceRef ?? ''}:${item.itemUid}:${block.fileAssetUid ?? block.mediaRef}`}
    src={block.localFileRef === undefined ? mediaUrl(block) ?? arkmeVoiceMediaUrl(block.mediaRef) : arkmeLocalFileUrl(block.localFileRef)}
    durationSeconds={block.durationSec ?? (isVoiceNote && item.recordDurationMillis !== undefined ? item.recordDurationMillis / 1000 : undefined)}
    downloadName={block.fileName}
    collapsible={withTranscript && presentation !== 'detail' && collapseText && shouldCollapseText(text)}
  >{withTranscript && text !== '' ? <div data-arkme-quote-prose style={{ display: 'contents' }}><ArkmeMessageRichText
      text={text}
      textFormat={bodyTextFormat}
      highlightMentions={highlightMentions}
      linkLabelMode={linkLabelMode}
      {...(display.mentions === undefined ? {} : { mentionTargets: display.mentions })}
      readMentionMembers={readMentionMembers}
      {...(shareWebsite === undefined ? {} : { shareWebsite })}
      {...(onMessageCopyLinkOpen === undefined ? {} : { onMessageCopyLinkOpen })}
      {...(onMentionClick === undefined ? {} : { onMentionClick })}
      {...(isMentionClickable === undefined ? {} : { isMentionClickable })}
      {...(entitySpans === undefined ? {} : { entitySpans })}
      {...(onEntityMentionClick === undefined ? {} : { onEntityMentionClick })}
    /></div> : undefined}</ArkmeVoiceContent>
  const renderRows = splitVisualRuns(blocks.filter(block => block !== inlineVoice)).map((row, rowIndex) => {
    if (Array.isArray(row)) {
      const photo = row.length === 1 && row[0]?.kind === 'image' ? row[0] : undefined
      const photoKey = photo === undefined ? undefined : JSON.stringify([
        mediaAccess?.readScopeKey,
        photoHasLocalPresentation(photo) ? 'local-photo' : mediaAccess?.readScopeKey
          ? photo.localFileRef ?? photo.attachmentUid ?? photo.fileAssetUid ?? photo.mediaRef
          : mediaUrl(photo) ?? (photo.localFileRef ?? photo.attachmentUid ?? photo.mediaRef),
      ])
      return <div key={`visual-row:${String(rowIndex)}`} style={styles.stack}>
        <MediaGallery key={photoKey} blocks={row} failures={failures} retryVersions={retryVersions} onOpen={(block,image)=>openPreview(block,false,image)} onFailure={markFailed} onRetry={retryMedia} onOpenAsFile={openAsFile} />
      </div>
    }
    if (row.attachmentState && !row.localFileRef) return <PendingAttachmentCard key={row.attachmentUid} block={row} />
    const failure = failures.get(row.mediaRef)
    if (failure !== undefined) return <VisualMediaFallback key={row.mediaRef} block={row} failure={failure} onRetry={() => { retryMedia(row) }} onOpenAsFile={() => { openAsFile(row) }} {...(styles.sticker === undefined ? {} : { style: styles.sticker })} />
    if (row.renderRole === 3 && row.kind === 'image') {
      const customStickerUrl = mediaUrl(row)
      const stickerImageUrl = mediaAttemptUrl(row, retryVersions.get(row.mediaRef) ?? 0, customStickerUrl)
      const stickerThumbUrl = customStickerUrl === undefined && row.thumbnailRef !== undefined && !row.localFileRef
        ? `${mediaRoute}?ref=${encodeURIComponent(row.thumbnailRef)}`
        : undefined
      const stickerIsAnimated = row.stickerMeta?.isAnimated === true || row.mimeType.toLowerCase() === 'image/gif'
      return <ArkmeStickerMedia
        key={row.mediaRef}
        isAnimated={stickerIsAnimated}
        previewUrl={stickerImageUrl}
        thumbUrl={stickerThumbUrl}
        playAnimation
        showAnimatedBadge={false}
        alt={row.stickerMeta?.caption || row.fileName}
        title={row.stickerMeta?.caption || row.fileName}
        imgStyle={styles.sticker}
        imgDataAttrs={{
          'data-arkme-chat-sticker': 'true',
          ...(row.stickerMeta?.packId ? { 'data-arkme-sticker-pack-id': row.stickerMeta.packId } : {}),
        }}
        onClick={event => {
          event.stopPropagation()
          if (readOnly) {
            openPreview(row, false)
            return
          }
          if (onStickerClick !== undefined) {
            onStickerClick(row, stickerImageUrl)
            return
          }
          setStickerDetailTarget({ block: row, src: stickerImageUrl })
        }}
        onError={() => { markFailed(row, arkmeCanInlineLocalFile(row.mimeType, row.fileName) ? 'retryable' : 'unsupported') }}
      />
    }
    if (row.kind === 'audio') return renderVoice(row)
    return <ArkmeFileCard key={row.attachmentUid ?? row.mediaRef} block={row} alwaysPreview={sessionAttachmentPreview && attachmentPreviewBridge()?.version === 1} onOpen={openPreview} previewOpen={previewBlock?.mediaRef === row.mediaRef} />
  })

  return <>
    <div ref={contentRef} style={{ ...styles.stack, ...(presentation === 'detail' ? { width: '100%' } : {}) }} data-arkme-message-content={isArticle ? 'article' : 'message'} data-arkme-content-presentation={presentation}
      data-arkme-message-media-only={!isArticle && text === '' && blocks.length > 0 && blocks.every(block => block.kind === 'image' || block.kind === 'video') && failures.size === 0 && !display.mediaUnavailable && !previewError && !articleWindowError ? 'true' : undefined}>
      {inlineVoice !== undefined ? <>{renderVoice(inlineVoice, true)}{renderRows}</> : <>
        {isArticle && presentation === 'bubble' ? <ArticleCard title={item.title} text={item.textFormat === 'markdown' ? arkmeMarkdownPlainText(item.textContent) : item.textContent} onOpen={() => {
          if (onArticleOpen !== undefined) { onArticleOpen(); return }
          if (readOnly || !sourceRef) { setArticleOpen(true); return }
          setArticleWindowError('')
          void openLongArticleWindow({ sourceRef, sourceKey: sourceIdentityKey ?? sourceRef, displayName: sourceDisplayName || item.title || '长文' }, { mode: 'existing', item })
            .then(opened => { if (!opened) setArticleOpen(true) }).catch(error => setArticleWindowError(error instanceof Error ? error.message : '无法打开长文窗口'))
        }} /> : <>
          {isArticle && item.title && <h3 style={{ margin: 0, fontSize: 14, lineHeight: 1.7 }}><ArkmeRichText text={item.title} presentation="preview" /></h3>}
          {isArticle && bodyTextFormat === 'markdown' ? <ArkmeLongArticleBody text={text} blocks={blocks} textStyle={{ fontSize: 16, lineHeight: '26px' }} /> : text !== '' && <LongText
            textFormat={bodyTextFormat}
            text={text}
            highlightMentions={highlightMentions}
            collapseText={collapseText}
            expanded={presentation === 'detail'}
            linkLabelMode={linkLabelMode}
            {...(display.mentions === undefined ? {} : { mentionTargets: display.mentions })}
            readMentionMembers={readMentionMembers}
            {...(shareWebsite === undefined ? {} : { shareWebsite })}
            {...(onMessageCopyLinkOpen === undefined ? {} : { onMessageCopyLinkOpen })}
            {...(onMentionClick === undefined ? {} : { onMentionClick })}
            {...(isMentionClickable === undefined ? {} : { isMentionClickable })}
            {...(entitySpans === undefined ? {} : { entitySpans })}
            {...(onEntityMentionClick === undefined ? {} : { onEntityMentionClick })}
          />}
        </>}
        {!(isArticle && bodyTextFormat === 'markdown') && renderRows}
      </>}
      {docsTargets.length > 0 && (
        <div data-arkme-docs-cards="true" style={{ display: 'flex', flexDirection: 'column', gap: '4px' }}>
          {docsTargets.map(target => <ArkmeDocsLinkCard key={target.canonicalUrl} target={target} readOnly={readOnly} />)}
        </div>
      )}
      {item.mediaUnavailable === true && (blocks.length > 0 || text !== '') && <p style={{ ...styles.text, color: arkmeTheme.tertiary, fontSize: 12 }}>{tr("部分媒体暂时无法加载，请刷新对话后重试")}</p>}
      {!isArticle && blocks.length === 0 && text === '' && <p style={styles.text}>
        {item.mediaUnavailable === true ? '媒体暂时无法加载' : '暂不支持的非文本内容'}
      </p>}
    </div>
    {previewError && <p role="alert">{previewError}</p>}
    {preview !== undefined && previewBlock !== undefined && typeof document !== 'undefined' && createPortal(
      <ArkmeMediaPreview
        blocks={visualBlocks}
        selected={previewBlock}
        meta={attachmentNavigation?.getSnapshot().find(value => value.key === attachmentNavigationKey)?.meta ?? resolveArkmeItemPreviewMeta(display)}
        onSelect={openPreview}
        onClose={() => { setPreview(undefined) }}
        {...(preview.forceDownload === undefined ? {} : { forceDownload: preview.forceDownload })}
      />,
      document.body,
    )}
    {stickerDetailTarget !== undefined && <ArkmeStickerDetailModal
      block={stickerDetailTarget.block}
      stickerSrc={stickerDetailTarget.src}
      onClose={() => { setStickerDetailTarget(undefined) }}
      {...(onStickerForward === undefined ? {} : { onForward: () => { setStickerDetailTarget(undefined); onStickerForward() } })}
      {...(onOpenStickerAuthorProfile === undefined ? {} : { onOpenAuthorProfile: onOpenStickerAuthorProfile })}
      {...(onLaunchStickerWorkshop === undefined ? {} : {
        onLaunchWorkshop: context => {
          setStickerDetailTarget(undefined)
          onLaunchStickerWorkshop(context)
        },
      })}
    />}
    {articleWindowError && <p role="alert">{articleWindowError}</p>}
    {articleOpen && typeof document !== 'undefined' && (readOnly ? createPortal(
      <ArkmeLongArticleSnapshotDialog
        item={item}
        hideDirectory
        articleLabel={tr('已归档长文详情')}
        onClose={() => { setArticleOpen(false) }}
      />,
      document.body,
    ) : sourceRef !== undefined ? createPortal(
      <ArkmeLongArticleDialog
        sourceRef={sourceRef}
        item={item}
        onClose={() => { setArticleOpen(false) }}
        {...(onLongArticleUpdated === undefined ? {} : { onUpdated: onLongArticleUpdated })}
      />,
      document.body,
    ) : null)}
  </>
}

/** The drawer keeps its existing text semantics while voice notes retain media. */
export function ArkmeRecordDetailContent({ item, sourceRef, showOriginal = false }: {
  item: ArkmeTimelineItem
  sourceRef?: string | undefined
  showOriginal?: boolean
}) {
  if (item.callRecord !== undefined) return <ArkmeCallRecordContent call={item.callRecord} />
  if (item.localSelfQuote) return <ArkmeMessageContent item={item} {...(sourceRef ? { sourceRef } : {})} presentation="detail" />
  const text = showOriginal && item.aiPolish?.originalText !== undefined
    ? item.aiPolish.originalText
    : item.aiPolish?.state === 'polished' && item.aiPolish.polishedText !== undefined
      ? item.aiPolish.polishedText : item.textContent
  if ((item.displayKind === 1 || item.templateKind === 8) && item.textFormat === 'markdown') return <ArkmeLongArticleBody text={text} blocks={item.contentBlocks} textStyle={{ fontSize: 16, lineHeight: '26px' }} />
  if (item.contentBlocks?.some(block => block.kind === 'audio') === true) {
    return <ArkmeMessageContent item={{ ...item, textContent: text }} {...(sourceRef === undefined ? {} : { sourceRef })} collapseText={false} presentation="detail" highlightMentions />
  }
  if (item.textFormat === 'markdown') return <ArkmeMarkdownBody text={text} textStyle={{ fontSize: 16, lineHeight: '26px' }} />
  return <p style={{ whiteSpace: 'pre-wrap', wordBreak: 'break-word', fontSize: 16, lineHeight: '26px' }}><ArkmeRichText text={text || item.title || '非文本内容'} highlightMentions linkLabelMode="raw" /></p>
}

export function ArkmeAttachmentDraftTile({ asset, previewUrl, onRemove, onOpen, disabled = false, keyboardFocused = false, preparation }: {
  asset: Pick<ArkmeUploadedAsset, 'fileName' | 'fileKind'> & Partial<Pick<ArkmeUploadedAsset, 'mimeType'>>
  previewUrl?: string
  onRemove: () => void
  onOpen?: () => void
  disabled?: boolean
  keyboardFocused?: boolean
  preparation?: { state: 'queued' | 'preparing' | 'failed'; error?: string; retry(): void }
}) {
  useArkmeLocale()
  const hintAnchor = useRef<HTMLSpanElement>(null)
  const hintId = useId()
  const [hintName, setHintName] = useState<string>()
  const closeHint = useCallback(() => setHintName(undefined), [])
  useLayoutEffect(() => {
    if (keyboardFocused) setHintName(asset.fileName)
    else if (!hintAnchor.current?.contains(hintAnchor.current.ownerDocument.activeElement)) closeHint()
  }, [keyboardFocused, asset.fileName, closeHint])
  const hintVisible = hintName === asset.fileName && asset.fileName !== ''
  const [failedPreviewUrl, setFailedPreviewUrl] = useState<string>()
  const visualPreview = previewUrl !== undefined && failedPreviewUrl !== previewUrl && (asset.fileKind === 1 || asset.fileKind === 3)
  const imagePreviewFailed = asset.fileKind === 1 && previewUrl !== undefined && failedPreviewUrl === previewUrl
  return <><span ref={hintAnchor}
    data-arkme-attachment-tile={visualPreview ? asset.fileKind === 1 ? 'image-preview' : 'video-preview' : imagePreviewFailed ? 'image-error' : 'file-icon'}
    aria-label={`附件 ${asset.fileName}`}
    aria-describedby={hintVisible ? hintId : undefined}
    onPointerEnter={event => { if (event.pointerType !== 'touch') setHintName(asset.fileName) }}
    onPointerLeave={closeHint}
    onPointerCancel={closeHint}
    onFocus={() => setHintName(asset.fileName)}
    onBlur={closeHint}
    onClickCapture={closeHint}
    style={{ position: 'relative', width: 48, height: 48, flex: 'none', display: 'inline-grid', placeItems: 'center', overflow: 'hidden', borderRadius: 8, background: 'var(--dsw-alias-bg-subtle, #f0f2f5)' }}
  >
    <button type="button" aria-label={`预览 ${asset.fileName}`} onClick={onOpen} disabled={onOpen === undefined || imagePreviewFailed} style={{ border: 0, padding: 0, width: '100%', height: '100%', display: 'grid', placeItems: 'center', background: 'transparent', cursor: imagePreviewFailed ? 'default' : 'pointer' }}>{visualPreview && asset.fileKind === 1
      ? renderAdmittedMediaImage({ src: previewUrl, alt: asset.fileName, onError: () => { setFailedPreviewUrl(previewUrl) }, style: { width: '100%', height: '100%', display: 'block', objectFit: 'cover' } })
      : visualPreview && asset.fileKind === 3
        ? <><video src={previewUrl} muted playsInline preload="metadata" aria-label={asset.fileName} onError={() => { setFailedPreviewUrl(previewUrl) }} style={{ width: '100%', height: '100%', display: 'block', objectFit: 'cover', background: '#111' }} /><span aria-hidden style={{ position: 'absolute', inset: 0, display: 'grid', placeItems: 'center', color: '#fff', fontSize: 16, textShadow: '0 1px 4px rgba(0,0,0,.55)' }}>▶</span></>
      : imagePreviewFailed
        ? <span role="status" aria-label={`${asset.fileName} 图片预览失败`} style={{ maxWidth: 42, color: 'var(--dsw-alias-label-tertiary, #7f8792)', fontSize: 9, lineHeight: '12px', textAlign: 'center' }}>{tr("图片预览失败")}</span>
        : <ArkmeFileIcon fileName={asset.fileName} {...(asset.mimeType === undefined ? {} : { mimeType: asset.mimeType })} size={32} />}</button>
    {preparation && (preparation.state === 'failed'
      ? <button type="button" disabled={disabled} aria-label={`${asset.fileName}：${tr('准备失败，点击重试')}`} title={preparation.error}
          onClick={preparation.retry} style={{ position: 'absolute', bottom: 0, left: 0, right: 0, border: 0, padding: '3px 0', background: arkmeTheme.menu, color: arkmeTheme.danger, fontSize: 10, cursor: 'pointer' }}>{tr('重试')}</button>
      : <span role="status" aria-label={`${asset.fileName}：${tr(preparation.state === 'queued' ? '等待中' : '准备中')}`}
          style={{ position: 'absolute', bottom: 0, left: 0, right: 0, padding: '3px 0', background: arkmeTheme.menu, color: arkmeTheme.text, fontSize: 10, textAlign: 'center', pointerEvents: 'none' }}>{tr(preparation.state === 'queued' ? '等待中' : '准备中…')}</span>)}
    <button
      type="button"
      aria-label={`移除${asset.fileName}`}
      disabled={disabled}
      onClick={onRemove}
      style={{ position: 'absolute', top: 2, right: 2, width: 16, height: 16, display: 'grid', placeItems: 'center', border: 0, borderRadius: 999, padding: 0, background: arkmeTheme.menu, color: arkmeTheme.text, boxShadow: '0 1px 3px rgba(0,0,0,.14)', cursor: 'pointer', fontSize: 13, lineHeight: '16px' }}
    >×</button>
  </span>{hintVisible && hintAnchor.current && <ArkmeAttachmentTooltip anchor={hintAnchor.current} id={hintId} name={asset.fileName} onClose={closeHint} />}</>
}

/** Session-only entry; owns a snapshot independent of the currently selected chat. */
interface SessionAttachmentNavigation {owner:ArkmeAttachmentNavigation;entryKey:string;version:string;readGeneration?:number;requireValidatedRead?:boolean}
const noNavigationEntries:readonly ArkmeAttachmentNavigationEntry[]=[]
const noNavigationSnapshot=()=>noNavigationEntries
const noNavigationSubscribe=()=>()=>{}
function attachmentPreviewScope(source:string,forceDownload:boolean,mediaAccess:ArkmeMediaAccess|undefined,navigation:SessionAttachmentNavigation|undefined):string {
  return JSON.stringify([source,forceDownload,mediaAccess?.readScopeKey,navigation?.owner.scopeKey,navigation?.entryKey,navigation?.version,navigation?.readGeneration])
}
function attachmentPreviewImageKey(block:ArkmeContentBlock,source:string,forceDownload:boolean,access:ArkmeMediaAccess|undefined,navigation:SessionAttachmentNavigation|undefined):string|undefined {
  if(access?.prepareImageWhileChecking!==true||block.kind!=='image'||forceDownload||block.originalRef||block.localFileRef||block.dynamicPhoto||block.attachmentState)return
  return JSON.stringify([attachmentPreviewScope(source,forceDownload,access,navigation),block.attachmentUid??block.fileAssetUid??block.mediaRef,access.url(block)])
}
function attachmentPreviewNeighbors(navigation:SessionAttachmentNavigation,selected:ArkmeContentBlock) {
  const values=navigation.owner.getSnapshot().flatMap(entry=>entry.blocks.filter(isAttachmentNavigationBlock).map(block=>({entry,block})))
  const at=values.findIndex(value=>value.entry.key===navigation.entryKey&&value.entry.version===navigation.version&&attachmentNavigationBlocksEqual(value.entry,value.block,selected))
  return at<0?[]:[values[at+1],values[at-1],values[at+2],values[at-2]].filter((value):value is NonNullable<typeof value>=>!!value).map(value=>{
    const presentation=navigation.owner.presentation(value.entry.key,value.entry.version,value.block)
    return {...value,block:presentation?.selected??value.block,access:presentation?.mediaAccess??value.entry.mediaAccess}
  })
}
export function openSessionAttachmentPreview(blocks: ArkmeContentBlock[], selected: ArkmeContentBlock, source: string, forceDownload = false, mediaAccess?: ArkmeMediaAccess, image?:HTMLImageElement,navigation?:SessionAttachmentNavigation, meta?: ArkmeAttachmentPreviewMeta): void {
  const navEntry = navigation ? navigation.owner.getSnapshot().find(entry => entry.key === navigation!.entryKey) : undefined
  if(navigation){navigation={...navigation,readGeneration:navEntry?.readGeneration??0}}
  const activeMeta = meta ?? navEntry?.meta
  const scope = attachmentPreviewScope(source,forceDownload,mediaAccess,navigation)
  const closeScope = `${source}:${scope}`
  const identity = `${closeScope}:${selected.attachmentUid ?? selected.fileAssetUid ?? selected.mediaRef}`
  const fitGeneration = nextAttachmentPreviewFitGeneration()
  const showOptions = buildAttachmentPreviewShowOptions({ selected, forceDownload, image, meta: activeMeta, generation: fitGeneration })
  showAttachmentPreview(identity, (doc,images) => {
    const imageReuseKey=attachmentPreviewImageKey(selected,source,forceDownload,mediaAccess,navigation)
    const neighborKeys=navigation?attachmentPreviewNeighbors(navigation,selected).flatMap(({entry,block,access})=>{
      const key=attachmentPreviewImageKey(block,entry.source,false,access,{owner:navigation.owner,entryKey:entry.key,version:entry.version,readGeneration:entry.readGeneration??0})
      return key===undefined?[]:[`${key}:0`]
    }):undefined
    images.select(imageReuseKey===undefined?undefined:`${imageReuseKey}:0`,neighborKeys)
    let presented:HTMLImageElement|undefined
    let presentedUrl:string|undefined
    if(!forceDownload&&selected.kind==='image'&&image&&mediaAccess?.imagePresentation?.current()){
      try {
        if (isAuthorizedPresentedImageElement(image, selected, mediaAccess)) { presented = image; presentedUrl = image.src }
      } catch {/* No presentation handoff for an invalid URL. */}
    }
    doc.title = selected.fileName || '文件预览'
    return <ArkmeMediaAccessContext.Provider value={mediaAccess}><SessionAttachmentPreview key={scope} blocks={blocks} initial={selected} source={source} closeScope={closeScope} forceDownload={forceDownload} presented={{image:presented,url:presentedUrl}} navigation={navigation} imageReuseKey={imageReuseKey} meta={activeMeta} fitGeneration={fitGeneration} /></ArkmeMediaAccessContext.Provider>
  }, showOptions)
}
function SessionAttachmentPreview({blocks, initial: initialSelected, source, closeScope, forceDownload,presented,navigation,imageReuseKey,meta,fitGeneration}: {blocks: ArkmeContentBlock[]; initial: ArkmeContentBlock; source: string; closeScope:string; forceDownload: boolean;presented:{image:HTMLImageElement|undefined;url:string|undefined};navigation:SessionAttachmentNavigation|undefined;imageReuseKey:string|undefined;meta:ArkmeAttachmentPreviewMeta|undefined;fitGeneration:number}) {
  const mediaAccess = useContext(ArkmeMediaAccessContext)
  const imageStore=useContext(AttachmentPreviewImageContext)
  const transition=useSyncExternalStore(imageStore?.subscribeTransition??noNavigationSubscribe,imageStore?.getTransition??(()=>undefined))
  const transitionSurface=useRef<HTMLDivElement>(null)
  const entries=useSyncExternalStore(navigation?.owner.subscribe??noNavigationSubscribe,navigation?.owner.getSnapshot??noNavigationSnapshot)
  useLayoutEffect(()=>imageStore?.prune(),[imageStore,entries])
  const entry=entries.find(value=>value.key===navigation?.entryKey)
  const initialKey=entry?attachmentNavigationBlockKey(entry,initialSelected):initialSelected.attachmentUid??initialSelected.fileAssetUid??initialSelected.mediaRef
  const initialPending=!!initialSelected.attachmentState&&!initialSelected.localFileRef
  const liveSelected=entry?.blocks.find(block=>attachmentNavigationBlocksEqual(entry,block,initialSelected))
  // A sibling may already be ready in this window's authorized read while the
  // list still has its upload slot. Retire this origin with the next scope.
  const slotOrigin=useRef({key:initialKey,pending:!!initialSelected.attachmentUid&&(!!initialSelected.attachmentState||!!liveSelected?.attachmentState)})
  if(slotOrigin.current.key!==initialKey)slotOrigin.current={key:initialKey,pending:!!initialSelected.attachmentUid&&(!!initialSelected.attachmentState||!!liveSelected?.attachmentState)}
  const liveReady=initialPending&&!!liveSelected&&!liveSelected.attachmentState
  const [attachmentRead,setAttachmentRead]=useState<{key:string;loading:boolean;blocks?:ArkmeContentBlock[];error?:string}>()
  const [readAttempt,setReadAttempt]=useState(0)
  const resolved=attachmentRead?.key===initialKey?attachmentRead:undefined
  const resolvedSelected=entry?resolved?.blocks?.find(block=>attachmentNavigationBlocksEqual(entry,block,initialSelected)):undefined
  const selected=initialPending?(liveReady?liveSelected!:resolvedSelected??liveSelected??initialSelected):initialSelected
  const pendingAttachment=!!selected.attachmentState&&!selected.localFileRef
  const sessionBlocks=initialPending&&resolved?.blocks?resolved.blocks:blocks
  const slotContinuation=!!navigation&&slotOrigin.current.pending&&!!initialSelected.attachmentUid&&!!entry&&entry.version!==navigation.version&&liveSelected?.attachmentUid===initialSelected.attachmentUid
  const navigationRevalidating=entry?.revalidating===true
  const navigationRenewed=!!navigation&&!!entry&&!navigationRevalidating&&entry.version===navigation.version&&(entry.readGeneration??0)!==(navigation.readGeneration??0)
  const navigationInvalid=!!navigation&&(!entry||entry.version!==navigation.version&&!slotContinuation||!liveSelected)
  useEffect(()=>{if(navigationInvalid)closeAttachmentPreviewSource(closeScope)},[navigationInvalid,closeScope])
  useEffect(()=>{
    if((slotContinuation||navigationRenewed)&&entry&&liveSelected&&navigation)openSessionAttachmentPreview(entry.blocks,liveSelected,entry.source,false,entry.mediaAccess,undefined,{owner:navigation.owner,entryKey:entry.key,version:entry.version,requireValidatedRead:navigationRenewed},entry.meta)
  },[slotContinuation,navigationRenewed,entry,liveSelected,navigation?.owner])
  useEffect(()=>{
    if(!initialPending||liveReady||navigationInvalid||slotContinuation||!navigation)return
    const controller=new AbortController()
    setAttachmentRead({key:initialKey,loading:true})
    const current=navigation.owner.getSnapshot().find(value=>value.key===navigation.entryKey)
    void (async()=>{
      if(!initialSelected.attachmentUid||!current?.load)throw new Error(tr('附件暂不可用，请重新加载'))
      const loaded=await current.load(controller.signal)
      controller.signal.throwIfAborted()
      const latest=navigation.owner.getSnapshot().find(value=>value.key===navigation.entryKey)
      if(!latest||latest.version!==navigation.version||!latest.blocks.some(block=>attachmentNavigationBlocksEqual(latest,block,initialSelected)))return
      if(!loaded.some(block=>block.attachmentUid===initialSelected.attachmentUid))throw new Error(tr('附件已移除或暂不可用'))
      setAttachmentRead({key:initialKey,loading:false,blocks:loaded})
    })().catch(error=>{if(!controller.signal.aborted)setAttachmentRead({key:initialKey,loading:false,error:error instanceof Error?error.message:tr('加载失败')})})
    return()=>controller.abort()
  },[initialKey,initialPending,liveReady,navigationInvalid,slotContinuation,navigation?.owner,navigation?.entryKey,navigation?.version,readAttempt])
  const [readState,setReadState]=useState<ArkmeMediaReadState>(()=>({status:mediaAccess?.subscribeReadState?'checking':'available'}))
  const initialCheck=useRef(true)
  const requireValidatedRead=useRef(navigation?.requireValidatedRead===true)
  const [failedImage,setFailedImage]=useState<string>()
  const imageKey=selected.attachmentUid??selected.fileAssetUid??selected.mediaRef
  const [firstImage,setFirstImage]=useState(()=>presented.image?{key:imageKey,image:presented.image,url:presented.url}:undefined)
  const lastPresentation=useRef(presented)
  if(lastPresentation.current!==presented){
    lastPresentation.current=presented
    setFirstImage(presented.image?{key:imageKey,image:presented.image,url:presented.url}:undefined)
  }
  const firstCanvas=useRef<HTMLCanvasElement>(null)
  // A revisited asset mounts a new image. Only this opening's load can retire
  // its handoff canvas; an earlier A load must not satisfy an A-B-A visit.
  const [readGeneration,setReadGeneration]=useState(0)
  const [loadedPresentation,setLoadedPresentation]=useState<{presentation:typeof presented;generation:number;reused:boolean}>()
  const imageLoaded=loadedPresentation?.presentation===presented&&loadedPresentation.generation===readGeneration
  const checkingCount=useRef(0)
  const clearFirstImage=()=>{const canvas=firstCanvas.current;if(canvas){canvas.width=0;canvas.height=0}setFirstImage(undefined)}
  const imageFailed=failedImage===imageKey
  const prepareImage=mediaAccess?.prepareImageWhileChecking===true&&selected.kind==='image'&&!forceDownload
    &&selected.originalRef===undefined&&selected.localFileRef===undefined&&selected.dynamicPhoto===undefined
  const available=readState.status==='available'&&!navigationRevalidating&&!navigationRenewed
  // This opening's no-store GET authorizes its own bytes. Actions still wait
  // for preflight; only the first check may present a successfully loaded image.
  const presentLoadedImage=!requireValidatedRead.current&&!loadedPresentation?.reused&&!navigationRevalidating&&!navigationRenewed&&prepareImage&&initialCheck.current&&readState.status==='checking'&&imageLoaded
  const showFullPreview=(available||presentLoadedImage)&&!pendingAttachment&&(!firstImage||imageLoaded)
  const showTransition=!!transition&&prepareImage&&!(showFullPreview&&imageLoaded)&&!imageFailed&&selected.attachmentState!=='failed'&&readState.status!=='unavailable'
  useLayoutEffect(()=>{
    if(!showTransition||!transition||!transitionSurface.current)return
    const canvas=transition.canvas
    canvas.setAttribute('data-arkme-transition-image','');canvas.setAttribute('role','img');canvas.setAttribute('aria-label',transition.label)
    Object.assign(canvas.style,styles.previewImageContained,{position:'absolute',inset:'0'})
    transitionSurface.current.append(canvas)
    return()=>canvas.remove()
  },[transition,showTransition])
  useLayoutEffect(()=>{if(transition&&(!prepareImage||showFullPreview&&imageLoaded||imageFailed||selected.attachmentState==='failed'||readState.status==='unavailable'))imageStore?.clearTransition()},[transition,prepareImage,showFullPreview,imageLoaded,imageFailed,selected.attachmentState,readState.status,imageStore])
  useLayoutEffect(()=>{
    presented.image=undefined
    const canvas=firstCanvas.current, owner=mediaAccess?.imagePresentation
    if(!canvas||!firstImage||firstImage.key!==imageKey)return
    const image=firstImage.image
    const clear=()=>{canvas.width=0;canvas.height=0;setFirstImage(undefined)}
    if(!owner?.current()||!image.isConnected||!image.complete||image.naturalWidth<=0||image.naturalHeight<=0||image.src!==firstImage.url||image.currentSrc!==firstImage.url){clear();return}
    const stop=owner.subscribeInvalidation(clear)
    try {
      // Match the existing window's pixels, bounded to one <=16MiB canvas.
      // This is a presentation handoff, not a second original/cache owner.
      const view=canvas.ownerDocument.defaultView
      const edge=Math.min(2048,Math.max(640,Math.ceil(Math.max(view?.innerWidth??640,view?.innerHeight??640)*Math.min(2,Math.max(1,view?.devicePixelRatio??1)))))
      const scale=Math.min(1,edge/Math.max(image.naturalWidth,image.naturalHeight))
      canvas.width=Math.max(1,Math.round(image.naturalWidth*scale));canvas.height=Math.max(1,Math.round(image.naturalHeight*scale))
      const context=canvas.getContext('2d');if(!context)throw new Error('canvas unavailable')
      context.drawImage(image,0,0,canvas.width,canvas.height)
    } catch {clear()}
    return()=>{stop();canvas.width=0;canvas.height=0}
  },[firstImage,imageKey])
  useLayoutEffect(()=>{if(firstImage&&(firstImage.key!==imageKey||showFullPreview&&imageLoaded||imageFailed||navigationRevalidating))clearFirstImage()},[imageKey,showFullPreview,imageLoaded,imageFailed,firstImage,navigationRevalidating])
  // Only the first check overlaps the owner's independently authorized image GET.
  // Later invalidation must unmount active actions, aborting copy/save as before.
  const renderMedia=!navigationRevalidating&&!navigationRenewed&&!pendingAttachment&&!imageFailed&&(available||prepareImage&&initialCheck.current&&readState.status==='checking')
  const previewDocument=useContext(AttachmentPreviewSurface)
  const windowActivity=()=>previewDocument?.visibilityState!=='visible'?'hidden':previewDocument.hasFocus()?'active':'visible'
  const [previewActivity,setPreviewActivity]=useState(windowActivity)
  useEffect(()=>{
    const view=previewDocument?.defaultView??window
    const update=()=>setPreviewActivity(windowActivity())
    update();previewDocument?.addEventListener('visibilitychange',update);view.addEventListener('focus',update);view.addEventListener('blur',update)
    return()=>{previewDocument?.removeEventListener('visibilitychange',update);view.removeEventListener('focus',update);view.removeEventListener('blur',update)}
  },[previewDocument])
  const previewSurface=useRef<HTMLDivElement>(null)
  const errorSurface=useRef<HTMLDivElement>(null)
  useEffect(()=>{
    if(available&&showFullPreview&&!imageFailed)return
    const target=previewDocument?.defaultView??globalThis.window
    const close=(event:KeyboardEvent)=>{if(event.key==='Escape'&&!event.isComposing)closeAttachmentPreview()}
    target.addEventListener('keydown',close)
    if(available&&(imageFailed||pendingAttachment))errorSurface.current?.focus()
    return()=>target.removeEventListener('keydown',close)
  },[available,showFullPreview,imageFailed,pendingAttachment,previewDocument])
  useEffect(()=>mediaAccess?.subscribeReadState?.(state=>{
    if(state.status==='checking'){if(++checkingCount.current>1){initialCheck.current=false;setReadGeneration(value=>value+1);clearFirstImage()}}
    else if(state.status!=='available')clearFirstImage()
    if(state.status!=='checking')initialCheck.current=false
    if(state.status!=='available'&&!initialCheck.current){
      imageStore?.stopPreparing(true)
      // Retire only this mounted scope's image, before React commits removal.
      for(const image of previewSurface.current?.querySelectorAll('img')??[])image.removeAttribute('src')
    }
    if(state.status!=='available')for(const media of previewDocument?.querySelectorAll('video,audio')??[]){
      const element=media as HTMLMediaElement;element.pause();element.removeAttribute('src');element.load()
    }
    if(state.status==='revoked')closeAttachmentPreviewSource(closeScope)
    else setReadState(state)
  }),[mediaAccess?.readScopeKey??mediaAccess,closeScope,previewDocument,imageStore])
  const holdCurrentImage=()=>{
    if(!imageReuse||!available||!showFullPreview||!imageLoaded)return
    const image=previewSurface.current?.querySelector<HTMLImageElement>('img')
    if(image)imageStore?.hold(image,imageReuse.current,imageReuse.subscribeInvalidation)
  }
  const select = (block: ArkmeContentBlock) => {holdCurrentImage();openSessionAttachmentPreview(sessionBlocks, block, source, forceDownload, mediaAccess,undefined,navigation,entry?.meta??meta)}
  const index = sessionBlocks.findIndex(block => (block.attachmentUid ?? block.fileAssetUid ?? block.mediaRef) === (selected.attachmentUid ?? selected.fileAssetUid ?? selected.mediaRef))
  const ordered=entries.flatMap(value=>value.blocks.filter(isAttachmentNavigationBlock).map(block=>({entry:value,block})))
  const position=entry?ordered.findIndex(value=>value.entry.key===entry.key&&attachmentNavigationBlocksEqual(entry,value.block,selected)):-1
  const move=(offset:number)=>{
    if(!navigation)return
    // Re-read the owner at action time; stale buttons cannot select a removed item.
    const current=navigation.owner.getSnapshot(),origin=current.find(value=>value.key===navigation.entryKey)
    if(!origin||origin.version!==navigation.version){closeAttachmentPreviewSource(closeScope);return}
    const values=current.flatMap(value=>value.blocks.filter(isAttachmentNavigationBlock).map(block=>({entry:value,block})))
    const at=values.findIndex(value=>value.entry.key===origin.key&&attachmentNavigationBlocksEqual(origin,value.block,selected))
    const target=at<0?undefined:values[at+offset];if(!target)return
    holdCurrentImage()
    const presentation=navigation.owner.presentation(target.entry.key,target.entry.version,target.block)
    if(presentation){
      openSessionAttachmentPreview(presentation.blocks,presentation.selected,target.entry.source,false,presentation.mediaAccess,presentation.image,{owner:navigation.owner,entryKey:target.entry.key,version:target.entry.version},target.entry.meta)
      return
    }
    const ownBlock=target.entry.key===origin.key?sessionBlocks.find(block=>attachmentNavigationBlocksEqual(origin,block,target.block)):undefined
    openSessionAttachmentPreview(ownBlock?sessionBlocks:target.entry.blocks,ownBlock??target.block,target.entry.source,false,ownBlock?mediaAccess:target.entry.mediaAccess,undefined,{owner:navigation.owner,entryKey:target.entry.key,version:target.entry.version},target.entry.meta)
  }
  const previewNavigation=navigation?{...(position>0?{previous:()=>move(-1)}:{}),...(position>=0&&position<ordered.length-1?{next:()=>move(1)}:{})}:undefined
  const retainedImageCurrent=()=>{
    if(!available||mediaAccess?.imagePresentation&&!mediaAccess.imagePresentation.current())return false
    if(!navigation)return !!mediaAccess?.imagePresentation
    if(!navigation.owner.isAttached())return false
    const latest=navigation.owner.getSnapshot().find(value=>value.key===navigation.entryKey)
    return !!latest&&!latest.revalidating&&latest.version===navigation.version&&(latest.readGeneration??0)===(navigation.readGeneration??0)&&latest.blocks.some(block=>attachmentNavigationBlocksEqual(latest,block,selected))
  }
  const imageReuse:PreviewImageReuse|undefined=imageStore&&imageReuseKey&&prepareImage&&(mediaAccess?.imagePresentation||navigation)?{
    key:`${imageReuseKey}:${readGeneration}`,store:imageStore,
    current:retainedImageCurrent,
    subscribeInvalidation:listener=>{
      const stopPresentation=mediaAccess?.imagePresentation?.subscribeInvalidation(listener)
      const stopNavigation=navigation?.owner.subscribe(()=>{if(!retainedImageCurrent())listener()})
      return()=>{stopPresentation?.();stopNavigation?.()}
    },
  }:undefined
  useEffect(()=>{
    if(!imageStore||!navigation||!previewDocument)return
    if(previewActivity!=='active'){imageStore.stopPreparing(previewActivity==='hidden');return}
    if(!available||!showFullPreview||!imageLoaded||!prepareImage){imageStore.stopPreparing();return}
    const candidates=attachmentPreviewNeighbors(navigation,selected).flatMap(({entry:target,block,access})=>{
      const key=attachmentPreviewImageKey(block,target.source,false,access,{owner:navigation.owner,entryKey:target.key,version:target.version,readGeneration:target.readGeneration??0})
      if(key===undefined||!access||target.revalidating)return []
      const current=()=>{
        if(access.imagePresentation&&!access.imagePresentation.current())return false
        const live=navigation.owner.getSnapshot().find(value=>value.key===target.key)
        return navigation.owner.isAttached()&&!!live&&!live.revalidating&&live.version===target.version&&(live.readGeneration??0)===(target.readGeneration??0)&&live.blocks.some(value=>attachmentNavigationBlocksEqual(live,value,block))
      }
      return [{key:`${key}:0`,url:access.url(block),size:block.size,current,subscribeInvalidation:(listener:()=>void)=>{
        const stopPresentation=access.imagePresentation?.subscribeInvalidation(listener)
        const stopNavigation=navigation.owner.subscribe(()=>{if(!current())listener()})
        return()=>{stopPresentation?.();stopNavigation()}
      }}]
    })
    imageStore.prepare(previewDocument,candidates)
  },[imageStore,navigation?.owner,navigation?.entryKey,navigation?.version,entries,selected,previewDocument,previewActivity,available,showFullPreview,imageLoaded,prepareImage])
  if(navigationInvalid||slotContinuation||navigationRenewed)return null
  return <div ref={previewSurface} onKeyDownCapture={event => {
    const target = event.target as HTMLElement
    if (event.nativeEvent.isComposing || event.altKey || event.ctrlKey || event.metaKey || target.closest?.('input,textarea,select,video,audio,[contenteditable="true"],[role="slider"]')) return
    if(previewNavigation&&(event.key==='ArrowLeft'||event.key==='ArrowRight')){event.preventDefault();event.stopPropagation();(event.key==='ArrowLeft'?previewNavigation.previous:previewNavigation.next)?.();return}
    const next = event.key === 'ArrowLeft' ? index - 1 : event.key === 'ArrowRight' ? index + 1 : -1
    if (next >= 0 && next < blocks.length) { event.preventDefault(); event.stopPropagation(); select(blocks[next]!) }
  }}>
    {renderMedia&&<ArkmeMediaPreview key={JSON.stringify([imageKey,readGeneration])} blocks={sessionBlocks} selected={selected} onSelect={select} onClose={closeAttachmentPreview} forceDownload={forceDownload} openLocalFile={false} active={available} navigation={previewNavigation}
        meta={available ? (entry?.meta ?? meta) : undefined}
        counter={ordered.length > 1 && position >= 0 ? { current: position + 1, total: ordered.length } : undefined}
        fitGeneration={fitGeneration}
        imageVisible={showFullPreview} imageReuse={imageReuse}
        onImageError={selected.kind==='image'&&!forceDownload?()=>{clearFirstImage();setLoadedPresentation(undefined);setFailedImage(imageKey)}:undefined} onImageLoad={reused=>setLoadedPresentation({presentation:presented,generation:readGeneration,reused:reused===true})} />
    }
    {showTransition&&<div aria-busy="true" style={{position:'fixed',inset:0,zIndex:1000,display:'flex',flexDirection:'column',padding:0,background:renderMedia?'transparent':'#141518',pointerEvents:'none'}}><div style={{position:'relative',width:'100%',height:'100%',minWidth:0,minHeight:0,display:'flex',flexDirection:'column'}}><div ref={transitionSurface} style={{position:'relative',flex:'1 1 0%',minWidth:0,minHeight:0,overflow:'hidden'}}/></div></div>}
    {!showTransition&&(firstImage?.key===imageKey||renderMedia&&!showFullPreview)&&<div style={{position:'fixed',inset:0,zIndex:1000,display:'flex',flexDirection:'column',padding:0,background:renderMedia?'transparent':'#141518',pointerEvents:'none'}}><div style={{position:'relative',width:'100%',height:'100%',minWidth:0,minHeight:0,display:'flex',flexDirection:'column'}}><div style={{position:'relative',flex:'1 1 0%',minWidth:0,minHeight:0,overflow:'hidden',display:'grid',placeItems:'center'}}>
      {firstImage?.key===imageKey
        ? <canvas ref={firstCanvas} data-arkme-presented-image role="img" aria-label={selected.fileName} style={{...styles.previewImageContained,position:'absolute',inset:0}} />
        : <p role="status" style={{color:'rgba(255,255,255,.78)'}}>{tr('图片加载中…')}</p>}
    </div></div></div>}
    {pendingAttachment&&<div style={{...styles.previewOverlay,...(showTransition?{background:'transparent'}:{})}}><div ref={errorSurface} role="dialog" aria-label={selected.fileName} tabIndex={-1} style={{display:'grid',gap:16,justifyItems:'center',color:arkmeTheme.text}}>
      {!showTransition&&<p role={resolved?.error||selected.attachmentState==='failed'?'alert':'status'}>{resolved?.loading||!resolved?tr('图片加载中…'):resolved.error??tr(selected.attachmentState==='failed'?'附件上传失败':'附件上传中')}</p>}
      <button type="button" disabled={resolved?.loading} onClick={()=>setReadAttempt(value=>value+1)}>{tr(resolved?.error?'重试':'重新加载')}</button>
      <div style={{display:'flex',gap:12}}><ArkmeFileActionNavButton label={tr('上一个媒体')} direction="left" disabled={!previewNavigation?.previous} onClick={()=>previewNavigation?.previous?.()} />
        <ArkmeFileActionNavButton label={tr('下一个媒体')} direction="right" disabled={!previewNavigation?.next} onClick={()=>previewNavigation?.next?.()} />
        <button type="button" onClick={closeAttachmentPreview}>{tr('关闭预览')}</button></div>
    </div></div>}
    {available&&imageFailed?<div ref={errorSurface} tabIndex={-1}><p role="alert">{tr('图片加载失败')}<button type="button" onClick={()=>{setFailedImage(undefined);if(initialPending){setAttachmentRead(undefined);setReadAttempt(value=>value+1)}}}>{tr('重试')}</button><button type="button" onClick={closeAttachmentPreview}>{tr('关闭预览')}</button></p>
      {(blocks.length>1||previewNavigation?.previous||previewNavigation?.next)&&<div style={{display:'flex',gap:12}}><ArkmeFileActionNavButton label={tr('上一个媒体')} direction="left" disabled={previewNavigation?!previewNavigation.previous:index<=0} onClick={()=>{if(previewNavigation)previewNavigation.previous?.();else if(index>0)select(blocks[index-1]!)}} />
        <ArkmeFileActionNavButton label={tr('下一个媒体')} direction="right" disabled={previewNavigation?!previewNavigation.next:index>=blocks.length-1} onClick={()=>{if(previewNavigation)previewNavigation.next?.();else if(index<blocks.length-1)select(blocks[index+1]!)}} /></div>}</div>
      : !available&&!renderMedia&&!pendingAttachment&&<>{!showTransition&&<p role={readState.status==='unavailable'?'alert':'status'}>{tr(readState.status==='unavailable'?'内容暂不可用，请重试':prepareImage?'图片加载中…':'正在确认访问权限…')}{readState.status==='unavailable'&&<button type="button" onClick={()=>{setFailedImage(undefined);readState.retry()}}>{tr('重试')}</button>}</p>}
        {(blocks.length>1||previewNavigation?.previous||previewNavigation?.next)&&<div style={{display:'flex',gap:12}}><ArkmeFileActionNavButton label={tr('上一个媒体')} direction="left" disabled={previewNavigation?!previewNavigation.previous:index<=0} onClick={()=>{if(previewNavigation)previewNavigation.previous?.();else if(index>0)select(blocks[index-1]!)}} />
          <ArkmeFileActionNavButton label={tr('下一个媒体')} direction="right" disabled={previewNavigation?!previewNavigation.next:index>=blocks.length-1} onClick={()=>{if(previewNavigation)previewNavigation.next?.();else if(index<blocks.length-1)select(blocks[index+1]!)}} /></div>}</>}
  </div>
}
