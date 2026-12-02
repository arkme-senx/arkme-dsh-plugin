// PARITY_SPEC: docs/feature-parity/creation-context.md (跨端对齐必读：桌面端表情包详情与上架勾选创作上下文)
// PARITY_SPEC: docs/feature-parity/unified-market-desktop.md (跨端对齐必读：桌面端统一市集、4类作品回流与老DSH插件强隔离)
import { useEffect, useMemo, useRef, useState, type CSSProperties } from 'react'
import { createPortal } from 'react-dom'
import type { CreationContext, CreationContextMessage } from '../creation-context.js'
import {
  getStickerAnimationTierMeta,
  getStickerPackDraftReviewStatusLabel,
  normalizeStickerMeta,
  sanitizeStickerPackDetailResponse,
  sanitizeWorkshopLaunchPayload,
  STICKER_ANIMATION_TIERS,
  type StickerPackAuthorListResponse,
  type StickerPackAuthorView,
  type StickerPackDerivativesListResponse,
  type StickerPackDetailResponse,
  type StickerPackItem,
  type StickerPackReviewStatus,
  type StickerPackSubscriptionMutateResponse,
  type StickerPackSummary,
  type StickerPackVisibility,
  type StickerPackVisibilityUpdateResponse,
  type StickerWorkshopStarterContext,
  type UpgradeableStickerAnimationTier,
} from '../sticker-pack-contract.js'
import type { ArkmeContentBlock, ArkmeFavoriteStickerAddInput, ArkmeFavoriteStickerList } from '../types.js'
import { callArkme } from './api.js'
import { ArkmeCloseButton } from './ArkmeCloseButton.js'
import { ArkmeCreationProvenanceCard, formatCreationContextTimestamp } from './ArkmeCreationProvenanceCard.js'
import { ArkmeStickerMedia, safeStickerMediaUrl } from './ArkmeStickerMedia.js'
import { ArkmeStickerWorkshopSheet } from './ArkmeStickerWorkshopSheet.js'
import { arkmeTheme } from './arkme-theme.js'
import { tr, useArkmeLocale } from './locale.js'
import { arkmeStickerPackStore } from './sticker-pack-store.js'
import { arkmeUi } from './ui-controller.js'

function packModeLabel(packMode: string | undefined, count: number): string {
  const n = Math.max(0, count)
  if (packMode === 'animated') return tr('动态 {v0} 个', { v0: String(n) })
  if (packMode === 'mixed') return tr('动静混排 {v0} 个', { v0: String(n) })
  return tr('静态 {v0} 个', { v0: String(n) })
}

interface AuthorDraftViewContext {
  packId: string
  draftVersion: string
  draftReviewStatus?: StickerPackReviewStatus | (string & {})
  liveVersion?: string
  returnLivePackVersion: string
  viewingDraft: boolean
}

const styles: Record<string, CSSProperties> = {
  backdrop: {
    position: 'fixed',
    inset: 0,
    zIndex: 1260,
    display: 'grid',
    placeItems: 'center',
    padding: 20,
    background: 'rgba(15, 18, 24, .54)',
  },
  dialog: {
    width: 'min(520px, 100%)',
    maxHeight: 'min(760px, calc(100vh - 40px))',
    display: 'flex',
    flexDirection: 'column',
    overflow: 'hidden',
    borderRadius: 16,
    border: `1px solid ${arkmeTheme.borderSoft}`,
    background: arkmeTheme.layer2,
    color: arkmeTheme.text,
    boxShadow: '0 20px 56px rgba(0, 0, 0, .28)',
  },
  header: {
    display: 'flex',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 10,
    padding: '12px 16px',
    borderBottom: `1px solid ${arkmeTheme.borderSoft}`,
  },
  headerTitle: {
    margin: 0,
    fontSize: 15,
    fontWeight: 600,
    color: arkmeTheme.text,
    overflow: 'hidden',
    textOverflow: 'ellipsis',
    whiteSpace: 'nowrap',
  },
  body: {
    flex: 1,
    overflowY: 'auto',
    padding: '16px',
    display: 'flex',
    flexDirection: 'column',
    gap: 14,
  },
  previewStage: {
    position: 'relative',
    display: 'flex',
    flexDirection: 'column',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 10,
    padding: '20px 16px 14px',
    borderRadius: 14,
    border: `1px solid ${arkmeTheme.borderSoft}`,
    backgroundImage: 'repeating-conic-gradient(rgba(128,128,128,.12) 0% 25%, rgba(128,128,128,.04) 0% 50%)',
    backgroundSize: '18px 18px',
    minHeight: 196,
  },
  previewImage: {
    width: 156,
    height: 156,
    objectFit: 'contain',
    display: 'block',
    userSelect: 'none',
  },
  previewCaptionRow: {
    display: 'flex',
    alignItems: 'center',
    gap: 6,
    maxWidth: '100%',
  },
  previewCaption: {
    fontSize: 14,
    fontWeight: 600,
    color: arkmeTheme.text,
    overflow: 'hidden',
    textOverflow: 'ellipsis',
    whiteSpace: 'nowrap',
  },
  badge: {
    padding: '2px 7px',
    borderRadius: 999,
    fontSize: 11,
    lineHeight: '15px',
    background: arkmeTheme.subtle,
    color: arkmeTheme.secondary,
  },
  accentBadge: {
    padding: '2px 7px',
    borderRadius: 999,
    fontSize: 11,
    lineHeight: '15px',
    background: arkmeTheme.accentSoft,
    color: arkmeTheme.accent,
    fontWeight: 500,
  },
  quickActions: {
    display: 'flex',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 8,
    marginTop: 4,
    flexWrap: 'wrap',
  },
  upgradeBtn: {
    padding: '6px 13px',
    borderRadius: 9,
    border: `1px solid ${arkmeTheme.accent}`,
    background: arkmeTheme.accentSoft,
    color: arkmeTheme.accent,
    fontSize: 12.5,
    fontWeight: 600,
    cursor: 'pointer',
  },
  upgradePopover: {
    width: '100%',
    maxWidth: 420,
    boxSizing: 'border-box',
    marginTop: 4,
    padding: '10px 12px',
    borderRadius: 12,
    border: `1px solid ${arkmeTheme.borderSoft}`,
    background: arkmeTheme.layer2,
    boxShadow: '0 8px 24px rgba(0, 0, 0, .14)',
    display: 'flex',
    flexDirection: 'column',
    gap: 8,
    textAlign: 'left',
  },
  upgradePopoverHeader: {
    display: 'flex',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 8,
    fontSize: 12,
    fontWeight: 600,
    color: arkmeTheme.secondary,
  },
  upgradeOptionBtn: {
    display: 'flex',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 10,
    width: '100%',
    padding: '8px 10px',
    borderRadius: 9,
    border: `1px solid ${arkmeTheme.borderSoft}`,
    background: arkmeTheme.layer1,
    color: arkmeTheme.text,
    cursor: 'pointer',
    textAlign: 'left',
  },
  upgradeOptionRecommended: {
    borderColor: arkmeTheme.accent,
    background: arkmeTheme.accentSoft,
  },
  upgradeOptionTitle: {
    fontSize: 12.5,
    fontWeight: 600,
    color: arkmeTheme.text,
  },
  upgradeOptionMeta: {
    fontSize: 11.5,
    color: arkmeTheme.secondary,
    marginTop: 2,
  },
  draftBanner: {
    display: 'flex',
    flexDirection: 'column',
    gap: 8,
    padding: '10px 13px',
    borderRadius: 11,
    border: `1px solid ${arkmeTheme.accent}`,
    background: arkmeTheme.accentSoft,
    color: arkmeTheme.text,
  },
  draftBannerHeader: {
    display: 'flex',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 8,
    flexWrap: 'wrap',
  },
  draftBannerTitle: {
    fontSize: 12.5,
    fontWeight: 600,
    color: arkmeTheme.text,
  },
  draftBannerSubtext: {
    fontSize: 11.5,
    lineHeight: '16px',
    color: arkmeTheme.secondary,
  },
  draftBannerActions: {
    display: 'flex',
    alignItems: 'center',
    gap: 8,
    flexWrap: 'wrap',
  },
  secondaryBtn: {
    padding: '6px 14px',
    borderRadius: 9,
    border: `1px solid ${arkmeTheme.borderSoft}`,
    background: arkmeTheme.layer2,
    color: arkmeTheme.text,
    fontSize: 12.5,
    fontWeight: 500,
    cursor: 'pointer',
  },
  primaryBtn: {
    padding: '7px 14px',
    borderRadius: 9,
    border: 0,
    background: arkmeTheme.primaryAction,
    color: arkmeTheme.onPrimaryAction,
    fontSize: 12.5,
    fontWeight: 600,
    cursor: 'pointer',
  },
  packHeaderCard: {
    display: 'flex',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 12,
    padding: '12px 14px',
    borderRadius: 12,
    border: `1px solid ${arkmeTheme.borderSoft}`,
    background: arkmeTheme.layer1,
  },
  packHeaderLeft: {
    display: 'flex',
    alignItems: 'center',
    gap: 10,
    minWidth: 0,
    flex: 1,
  },
  packCover: {
    width: 48,
    height: 48,
    borderRadius: 10,
    objectFit: 'contain',
    background: arkmeTheme.subtle,
    flex: 'none',
  },
  packName: {
    fontSize: 14.5,
    fontWeight: 600,
    color: arkmeTheme.text,
    overflow: 'hidden',
    textOverflow: 'ellipsis',
    whiteSpace: 'nowrap',
  },
  packMeta: {
    display: 'flex',
    alignItems: 'center',
    gap: 6,
    marginTop: 4,
    flexWrap: 'wrap',
  },
  gridSectionTitle: {
    fontSize: 12,
    fontWeight: 600,
    color: arkmeTheme.secondary,
    marginBottom: 8,
  },
  packGrid: {
    display: 'grid',
    gridTemplateColumns: 'repeat(4, minmax(0, 1fr))',
    gap: 8,
  },
  packCell: {
    display: 'flex',
    flexDirection: 'column',
    alignItems: 'center',
    gap: 4,
    padding: 8,
    borderRadius: 10,
    border: `1px solid ${arkmeTheme.borderSoft}`,
    background: arkmeTheme.layer1,
    color: arkmeTheme.text,
    cursor: 'pointer',
  },
  packCellSelected: {
    borderColor: arkmeTheme.accent,
    background: arkmeTheme.accentSoft,
  },
  packCellImg: {
    width: 68,
    height: 68,
    objectFit: 'contain',
    display: 'block',
  },
  packCellCaption: {
    width: '100%',
    fontSize: 11,
    lineHeight: '15px',
    color: arkmeTheme.secondary,
    textAlign: 'center',
    overflow: 'hidden',
    textOverflow: 'ellipsis',
    whiteSpace: 'nowrap',
  },
  authorPanel: {
    display: 'flex',
    flexDirection: 'column',
    gap: 10,
    padding: '12px 14px',
    borderRadius: 12,
    border: `1px solid ${arkmeTheme.borderSoft}`,
    background: arkmeTheme.layer1,
  },
  input: {
    width: '100%',
    boxSizing: 'border-box',
    padding: '8px 10px',
    borderRadius: 8,
    border: `1px solid ${arkmeTheme.borderSoft}`,
    background: arkmeTheme.base,
    color: arkmeTheme.text,
    font: 'inherit',
    fontSize: 12.5,
  },
  checkboxRow: {
    display: 'flex',
    alignItems: 'flex-start',
    gap: 8,
    fontSize: 12,
    lineHeight: '18px',
    color: arkmeTheme.secondary,
    cursor: 'pointer',
  },
  noticeBanner: {
    padding: '9px 12px',
    borderRadius: 9,
    background: arkmeTheme.subtle,
    color: arkmeTheme.secondary,
    fontSize: 12,
    lineHeight: '18px',
  },
  errorBanner: {
    padding: '9px 12px',
    borderRadius: 9,
    background: 'rgba(229, 72, 77, .12)',
    color: arkmeTheme.danger,
    fontSize: 12,
    lineHeight: '18px',
  },
  authorWorksDrawer: {
    display: 'flex',
    flexDirection: 'column',
    gap: 8,
    padding: '12px 14px',
    borderRadius: 12,
    border: `1px solid ${arkmeTheme.borderSoft}`,
    background: arkmeTheme.layer1,
  },
  authorWorkItem: {
    display: 'flex',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 8,
    padding: '6px 8px',
    borderRadius: 8,
    border: `1px solid ${arkmeTheme.borderSoft}`,
    background: arkmeTheme.layer2,
    color: arkmeTheme.text,
    cursor: 'pointer',
    textAlign: 'left',
  },
  derivativesSection: {
    display: 'flex',
    flexDirection: 'column',
    gap: 8,
    padding: '12px 14px',
    borderRadius: 12,
    border: `1px solid ${arkmeTheme.borderSoft}`,
    background: arkmeTheme.layer1,
  },
  derivativesHeader: {
    display: 'flex',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 8,
  },
  derivativesTitle: {
    fontSize: 12.5,
    fontWeight: 600,
    color: arkmeTheme.text,
  },
  derivativesStrip: {
    display: 'flex',
    alignItems: 'stretch',
    gap: 8,
    overflowX: 'auto',
    paddingBottom: 2,
  },
  derivativeCard: {
    flex: 'none',
    width: 132,
    display: 'flex',
    flexDirection: 'column',
    gap: 6,
    padding: 8,
    borderRadius: 10,
    border: `1px solid ${arkmeTheme.borderSoft}`,
    background: arkmeTheme.layer2,
    color: arkmeTheme.text,
    cursor: 'pointer',
    textAlign: 'left',
    boxSizing: 'border-box',
  },
  derivativeThumbWrap: {
    width: '100%',
    height: 76,
    borderRadius: 8,
    background: arkmeTheme.subtle,
    display: 'grid',
    placeItems: 'center',
    overflow: 'hidden',
    padding: 4,
    boxSizing: 'border-box',
  },
  derivativeThumb: {
    width: '100%',
    height: '100%',
    objectFit: 'contain',
    display: 'block',
  },
  derivativeThumbFallback: {
    fontSize: 16,
    fontWeight: 600,
    color: arkmeTheme.secondary,
  },
  derivativeName: {
    fontSize: 12,
    fontWeight: 600,
    lineHeight: '16px',
    color: arkmeTheme.text,
    overflow: 'hidden',
    textOverflow: 'ellipsis',
    whiteSpace: 'nowrap',
  },
  derivativeMeta: {
    display: 'flex',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 4,
    minWidth: 0,
  },
  derivativeAuthor: {
    minWidth: 0,
    flex: 1,
    fontSize: 11,
    lineHeight: '15px',
    color: arkmeTheme.secondary,
    overflow: 'hidden',
    textOverflow: 'ellipsis',
    whiteSpace: 'nowrap',
  },
  derivativeCountPill: {
    flex: 'none',
    padding: '1px 6px',
    borderRadius: 999,
    fontSize: 10.5,
    lineHeight: '14px',
    background: arkmeTheme.subtle,
    color: arkmeTheme.secondary,
  },
  footer: {
    display: 'flex',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 8,
    padding: '12px 16px',
    borderTop: `1px solid ${arkmeTheme.borderSoft}`,
    background: arkmeTheme.layer1,
    flexWrap: 'wrap',
  },
  ctaButton: {
    flex: 1,
    minWidth: 160,
    padding: '10px 16px',
    border: 0,
    borderRadius: 10,
    background: arkmeTheme.primaryAction,
    color: arkmeTheme.onPrimaryAction,
    fontSize: 13.5,
    fontWeight: 600,
    cursor: 'pointer',
  },
}

export interface ArkmeStickerDetailModalProps {
  /** Clicked chat timeline sticker block, if opened from a chat message. */
  block?: ArkmeContentBlock
  /** Resolved image URL for the clicked chat sticker. */
  stickerSrc?: string
  /** Explicit sticker pack ID (defaults to block.stickerMeta.packId when omitted). */
  packId?: string
  /** Explicit sticker pack version (defaults to block.stickerMeta.packVersion when omitted). */
  packVersion?: string
  /** Explicit initial sticker ID to focus inside the pack grid. */
  initialStickerId?: string
  onClose: () => void
  onForward?: () => void
  onFavoriteAdded?: (list: ArkmeFavoriteStickerList) => void
  onOpenAuthorProfile?: (author: StickerPackAuthorView) => void
  onLaunchWorkshop?: (context: StickerWorkshopStarterContext) => void
  onOpenInPicker?: (packId: string) => void
  onSubscriptionChanged?: () => void
  onVisibilityUpdated?: (result: StickerPackVisibilityUpdateResponse) => void
  onPublishedToMarket?: (target: { packId: string; title: string }) => void
}

export function ArkmeStickerDetailModal({
  block,
  stickerSrc,
  packId: propPackId,
  packVersion: propPackVersion,
  initialStickerId,
  onClose,
  onForward,
  onFavoriteAdded,
  onOpenAuthorProfile,
  onLaunchWorkshop,
  onOpenInPicker,
  onSubscriptionChanged,
  onVisibilityUpdated,
  onPublishedToMarket,
}: ArkmeStickerDetailModalProps) {
  useArkmeLocale()
  const initialPackId = (propPackId ?? block?.stickerMeta?.packId ?? '').trim()
  const initialPackVersion = (propPackVersion ?? block?.stickerMeta?.packVersion ?? '').trim()
  const [activePackId, setActivePackId] = useState(initialPackId)
  const [activePackVersion, setActivePackVersion] = useState(initialPackVersion)
  const [detailReloadNonce, setDetailReloadNonce] = useState(0)

  const [loading, setLoading] = useState(initialPackId !== '')
  const [detail, setDetail] = useState<StickerPackDetailResponse | undefined>()
  const [selectedStickerId, setSelectedStickerId] = useState(
    (initialStickerId ?? block?.stickerMeta?.stickerId ?? '').trim(),
  )
  const [favoriteState, setFavoriteState] = useState<'idle' | 'saving' | 'saved'>('idle')
  const [subBusy, setSubBusy] = useState(false)
  const [statusMessage, setStatusMessage] = useState('')
  const [errorMessage, setErrorMessage] = useState('')

  // Author visibility management & draft preview state
  const [manageOpen, setManageOpen] = useState(false)
  const [manageTargetVersion, setManageTargetVersion] = useState<string | undefined>()
  const [draftContext, setDraftContext] = useState<AuthorDraftViewContext | undefined>()
  const [draftRecipeLoadedVersion, setDraftRecipeLoadedVersion] = useState<string | undefined>()
  const [draftRecipeLoading, setDraftRecipeLoading] = useState(false)
  const [upgradeChooserOpen, setUpgradeChooserOpen] = useState(false)
  const [hoveredGridStickerId, setHoveredGridStickerId] = useState('')
  const [editPromptVisible, setEditPromptVisible] = useState(true)
  const [editPrompt, setEditPrompt] = useState('')
  const [editHasStructuredContext, setEditHasStructuredContext] = useState(false)
  const [editContextMessages, setEditContextMessages] = useState<CreationContextMessage[]>([])
  const [editSelectedMessageIds, setEditSelectedMessageIds] = useState<string[]>([])
  const [portraitConfirmed, setPortraitConfirmed] = useState(false)
  const [visibilityBusy, setVisibilityBusy] = useState(false)
  const [visibilityResult, setVisibilityResult] = useState<StickerPackVisibilityUpdateResponse>()

  // Built-in author works popover when parent does not supply a custom profile handler
  const [authorDrawer, setAuthorDrawer] = useState<{
    author: StickerPackAuthorView
    loading: boolean
    items: StickerPackSummary[]
  }>()

  // Public derivative packs inspired by the current pack (bidirectional lineage)
  const [derivativesState, setDerivativesState] = useState<{
    packId: string
    items: StickerPackSummary[]
    totalCount: number
  }>()

  // Local fallback workshop launcher when parent does not handle onLaunchWorkshop
  const [localWorkshopContext, setLocalWorkshopContext] = useState<StickerWorkshopStarterContext>()
  const mountedRef = useRef(true)
  const requestSeqRef = useRef(0)
  const derivativesSeqRef = useRef(0)
  const derivativesAbortRef = useRef<AbortController>()
  const authorAbortRef = useRef<AbortController>()
  const draftRecipeAbortRef = useRef<AbortController>()
  const promotedRefreshAbortRef = useRef<AbortController>()
  const promptEditedRef = useRef(false)

  useEffect(() => {
    mountedRef.current = true
    return () => {
      mountedRef.current = false
      requestSeqRef.current += 1
      derivativesSeqRef.current += 1
      derivativesAbortRef.current?.abort()
      authorAbortRef.current?.abort()
      draftRecipeAbortRef.current?.abort()
      promotedRefreshAbortRef.current?.abort()
    }
  }, [])

  useEffect(() => {
    setActivePackId(initialPackId)
    setActivePackVersion(initialPackVersion)
    setSelectedStickerId((initialStickerId ?? block?.stickerMeta?.stickerId ?? '').trim())
    setDraftContext(undefined)
    setManageTargetVersion(undefined)
    setUpgradeChooserOpen(false)
  }, [initialPackId, initialPackVersion, initialStickerId, block?.stickerMeta?.stickerId])

  useEffect(() => {
    setUpgradeChooserOpen(false)
  }, [selectedStickerId, activePackId, activePackVersion])

  useEffect(() => {
    if (typeof document === 'undefined') return
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== 'Escape') return
      if (localWorkshopContext !== undefined) return
      if (upgradeChooserOpen) {
        setUpgradeChooserOpen(false)
        return
      }
      onClose()
    }
    document.addEventListener('keydown', onKeyDown)
    return () => { document.removeEventListener('keydown', onKeyDown) }
  }, [localWorkshopContext, upgradeChooserOpen, onClose])

  useEffect(() => {
    const seq = ++requestSeqRef.current
    derivativesSeqRef.current += 1
    derivativesAbortRef.current?.abort()
    authorAbortRef.current?.abort()
    draftRecipeAbortRef.current?.abort()
    promotedRefreshAbortRef.current?.abort()
    promptEditedRef.current = false
    setDetail(undefined)
    setDerivativesState(undefined)
    setStatusMessage('')
    setErrorMessage('')
    setFavoriteState('idle')
    setSubBusy(false)
    setVisibilityBusy(false)
    setPortraitConfirmed(false)
    setManageOpen(false)
    setManageTargetVersion(undefined)
    setEditHasStructuredContext(false)
    setEditContextMessages([])
    setEditSelectedMessageIds([])
    setDraftRecipeLoadedVersion(undefined)
    setDraftRecipeLoading(false)
    setUpgradeChooserOpen(false)
    setHoveredGridStickerId('')
    setVisibilityResult(undefined)
    setAuthorDrawer(undefined)
    setDraftContext(current => current?.packId === activePackId ? current : undefined)

    if (activePackId === '') {
      setLoading(false)
      return
    }

    const controller = new AbortController()
    setLoading(true)
    void callArkme<StickerPackDetailResponse>(
      'sticker-packs.detail',
      {
        pack_id: activePackId,
        ...(activePackVersion === '' ? {} : { pack_version: activePackVersion }),
      },
      controller.signal,
    ).then(raw => {
      if (controller.signal.aborted || seq !== requestSeqRef.current) return
      const sanitized = sanitizeStickerPackDetailResponse(raw)
      setDetail(sanitized)
      if (sanitized.visibility_outcome === 'full') {
        const cc = sanitized.creation_context ?? sanitized.creation_provenance?.creation_context
        const ccMsgs = Array.isArray(cc?.messages) ? cc.messages : []
        setEditHasStructuredContext(cc !== undefined)
        setEditContextMessages(ccMsgs)
        setEditSelectedMessageIds(ccMsgs.filter(m => m.selected && m.message_id).map(m => m.message_id!))
        setEditPromptVisible(cc !== undefined ? cc.show_public : sanitized.creation_provenance?.public_recipe?.visible !== false)
        setEditPrompt(sanitized.creation_provenance?.public_recipe?.prompt ?? '')
        const items = sanitized.manifest?.items ?? []
        setSelectedStickerId(current => {
          if (current !== '' && items.some(item => item.sticker_id === current)) return current
          return sanitized.manifest?.cover_sticker_id || items[0]?.sticker_id || ''
        })
        setDraftContext(current => {
          if (current === undefined || current.packId !== sanitized.pack_id) return undefined
          if (!sanitized.is_author) return undefined
          const responseDraftVersion = sanitized.draft_version?.trim() || ''
          const responseLiveVersion = sanitized.live_public_version?.trim() || sanitized.version?.trim() || ''
          if (
            !current.viewingDraft
            && responseDraftVersion === ''
            && (responseLiveVersion === current.draftVersion || sanitized.visibility !== 'public')
          ) {
            return undefined
          }
          const nextDraftVersion = responseDraftVersion || current.draftVersion
          const nextDraftStatus = sanitized.draft_review_status?.trim()
            || (current.viewingDraft && sanitized.status === 'pending_review'
              ? 'pending_review'
              : current.viewingDraft && sanitized.status === 'audit_rejected'
                ? 'rejected'
                : current.draftReviewStatus)
          const nextLiveVersion = sanitized.live_public_version?.trim() || current.liveVersion
          return {
            ...current,
            draftVersion: nextDraftVersion,
            ...(nextDraftStatus === undefined || nextDraftStatus === '' ? {} : { draftReviewStatus: nextDraftStatus }),
            ...(nextLiveVersion === undefined || nextLiveVersion === '' ? {} : { liveVersion: nextLiveVersion }),
          }
        })
      } else {
        setDraftContext(undefined)
      }
    }).catch(() => {
      if (controller.signal.aborted || seq !== requestSeqRef.current) return
      setDraftContext(undefined)
      // Graceful degradation: never crash or show a blocking error modal.
      setDetail({
        visibility_outcome: 'degraded_missing',
        pack_id: activePackId,
        is_author: false,
        is_subscribed: false,
      })
    }).finally(() => {
      if (!controller.signal.aborted && seq === requestSeqRef.current) setLoading(false)
    })

    return () => { controller.abort() }
  }, [activePackId, activePackVersion, detailReloadNonce])

  const matchesInitialTarget = activePackId === initialPackId
    && activePackVersion === initialPackVersion
    && (initialPackVersion === '' || detail?.version === undefined || detail.version === initialPackVersion)
  const activeBlock = matchesInitialTarget ? block : undefined
  const activeStickerSrc = matchesInitialTarget ? stickerSrc : undefined
  const activeDetail = !loading && detail !== undefined && detail.pack_id === activePackId ? detail : undefined
  const isFullMode = activeDetail?.visibility_outcome === 'full' && activeDetail.manifest !== undefined
  const isRevoked = activeDetail?.visibility_outcome === 'degraded_revoked'
  const derivativesTargetPackId = isFullMode && activeDetail !== undefined ? activeDetail.pack_id.trim() : ''

  useEffect(() => {
    derivativesAbortRef.current?.abort()
    const seq = ++derivativesSeqRef.current
    if (derivativesTargetPackId === '') {
      setDerivativesState(undefined)
      return
    }
    const controller = new AbortController()
    derivativesAbortRef.current = controller
    void callArkme<StickerPackDerivativesListResponse>(
      'sticker-packs.derivatives.list',
      { parentPackId: derivativesTargetPackId, limit: 12 },
      controller.signal,
    ).then(raw => {
      if (controller.signal.aborted || !mountedRef.current || seq !== derivativesSeqRef.current) return
      const rawItems = Array.isArray(raw?.items) ? raw.items : []
      const filtered = rawItems.filter(
        item => item !== null
          && typeof item === 'object'
          && typeof item.pack_id === 'string'
          && item.pack_id.trim() !== ''
          && item.pack_id.trim() !== derivativesTargetPackId,
      )
      const rawWithSnake = raw as StickerPackDerivativesListResponse & { total_count?: unknown }
      const rawTotal = typeof rawWithSnake?.totalCount === 'number' && Number.isFinite(rawWithSnake.totalCount)
        ? rawWithSnake.totalCount
        : typeof rawWithSnake?.total_count === 'number' && Number.isFinite(rawWithSnake.total_count)
          ? rawWithSnake.total_count
          : undefined
      const totalCount = rawTotal !== undefined && rawTotal >= 0
        ? Math.max(filtered.length, Math.trunc(rawTotal))
        : filtered.length
      setDerivativesState({
        packId: derivativesTargetPackId,
        items: filtered,
        totalCount,
      })
    }).catch(() => {
      // Silent graceful degradation: lineage read failures must never disrupt pack detail.
      if (!controller.signal.aborted && mountedRef.current && seq === derivativesSeqRef.current) {
        setDerivativesState(undefined)
      }
    })

    return () => { controller.abort() }
  }, [derivativesTargetPackId, detailReloadNonce])

  const visibleDerivatives = derivativesTargetPackId !== '' && derivativesState?.packId === derivativesTargetPackId
    ? derivativesState.items
    : []
  const visibleDerivativesTotal = derivativesTargetPackId !== '' && derivativesState?.packId === derivativesTargetPackId
    ? Math.max(derivativesState.items.length, derivativesState.totalCount)
    : 0
  const items = useMemo(
    () => (isFullMode ? [...(activeDetail.manifest?.items ?? [])].sort((a, b) => a.sort_order - b.sort_order) : []),
    [activeDetail, isFullMode],
  )

  const selectedItem: StickerPackItem | undefined = useMemo(() => {
    if (!isFullMode || items.length === 0) return undefined
    return items.find(item => item.sticker_id === selectedStickerId)
      ?? items.find(item => item.sticker_id === activeDetail?.manifest?.cover_sticker_id)
      ?? items[0]
  }, [activeDetail, isFullMode, items, selectedStickerId])

  const heroPreviewUrl = useMemo(() => {
    if (isRevoked) return undefined
    if (selectedItem !== undefined) {
      return safeStickerMediaUrl(selectedItem.preview_url)
        ?? safeStickerMediaUrl(selectedItem.thumb_url)
        ?? safeStickerMediaUrl(activeStickerSrc)
    }
    return safeStickerMediaUrl(activeStickerSrc)
  }, [isRevoked, selectedItem, activeStickerSrc])

  const heroThumbUrl = useMemo(() => {
    if (isRevoked) return undefined
    return safeStickerMediaUrl(selectedItem?.thumb_url)
  }, [isRevoked, selectedItem])

  const previewCaption = isRevoked
    ? ''
    : selectedItem?.caption?.trim()
      || activeBlock?.stickerMeta?.caption?.trim()
      || activeBlock?.fileName?.trim()
      || ''

  const previewIsAnimated = selectedItem?.is_animated
    ?? activeBlock?.stickerMeta?.isAnimated
    ?? (activeBlock?.mimeType.toLowerCase() === 'image/gif')

  const heroAnimationTierMeta = previewIsAnimated
    ? getStickerAnimationTierMeta(selectedItem?.animation_tier)
    : undefined

  const samePackDraftCtx = activeDetail !== undefined && draftContext?.packId === activeDetail.pack_id
    ? draftContext
    : undefined
  const currentVersion = activeDetail?.version?.trim() || ''
  const liveVersionFromDetail = activeDetail?.live_public_version?.trim() || ''
  const draftVersionFromDetail = activeDetail?.draft_version?.trim() || ''
  const effectiveDraftVersion = isFullMode && activeDetail?.is_author
    ? (draftVersionFromDetail || samePackDraftCtx?.draftVersion || '')
    : ''
  const isViewingDraft = effectiveDraftVersion !== '' && (
    samePackDraftCtx !== undefined
      ? samePackDraftCtx.viewingDraft
      : currentVersion !== '' && currentVersion === effectiveDraftVersion
  )
  const effectiveDraftReviewStatus = isFullMode && activeDetail?.is_author && effectiveDraftVersion !== ''
    ? (
      activeDetail.draft_review_status?.trim()
      || samePackDraftCtx?.draftReviewStatus
      || (isViewingDraft && activeDetail.status === 'pending_review'
        ? 'pending_review'
        : isViewingDraft && activeDetail.status === 'audit_rejected'
          ? 'rejected'
          : 'none')
    )
    : ''
  const draftAlreadyLive = effectiveDraftReviewStatus === 'approved'
    && effectiveDraftVersion !== ''
    && effectiveDraftVersion === (liveVersionFromDetail || currentVersion)
  const showAuthorDraftBanner = isFullMode
    && activeDetail?.is_author === true
    && effectiveDraftVersion !== ''
    && !draftAlreadyLive
    && (activeDetail.visibility === 'public' || isViewingDraft)
  const canToggleDraftView = showAuthorDraftBanner && (
    isViewingDraft
      ? (samePackDraftCtx !== undefined || (liveVersionFromDetail !== '' && liveVersionFromDetail !== effectiveDraftVersion))
      : effectiveDraftVersion !== currentVersion
  )
  const canSubmitDraftForReview = showAuthorDraftBanner
    && effectiveDraftReviewStatus !== 'pending_review'
    && effectiveDraftReviewStatus !== 'approved'
  const isStalePromotedLiveContent = isFullMode
    && activeDetail?.is_author === true
    && activeDetail.visibility === 'public'
    && !isViewingDraft
    && liveVersionFromDetail !== ''
    && currentVersion !== ''
    && liveVersionFromDetail !== currentVersion
  const canUpgradeSelectedSticker = isFullMode
    && activeDetail?.is_author === true
    && !isRevoked
    && selectedItem !== undefined
    && !selectedItem.is_animated

  const coverUrl = useMemo(() => {
    if (!isFullMode || activeDetail?.manifest === undefined) return undefined
    const coverItem = items.find(item => item.sticker_id === activeDetail.manifest?.cover_sticker_id) ?? items[0]
    return safeStickerMediaUrl(coverItem?.thumb_url) ?? safeStickerMediaUrl(coverItem?.preview_url)
  }, [activeDetail, isFullMode, items])

  const canForwardCurrentPreview = onForward !== undefined && !isRevoked && (
    activeBlock !== undefined
      ? selectedItem === undefined
        || (activeBlock.fileAssetUid !== undefined && selectedItem.file_asset_uid === activeBlock.fileAssetUid)
        || (activeBlock.stickerMeta?.stickerId !== undefined && selectedItem.sticker_id === activeBlock.stickerMeta.stickerId)
      : matchesInitialTarget
        && !loading
        && (initialStickerId === undefined || selectedItem === undefined || selectedItem.sticker_id === initialStickerId)
  )

  const handleFavorite = async () => {
    if (favoriteState === 'saving' || isRevoked) return
    if (loading && activeBlock === undefined) return
    const fileAssetUid = selectedItem?.file_asset_uid?.trim() || activeBlock?.fileAssetUid?.trim() || ''
    if (fileAssetUid === '') {
      setErrorMessage(tr('当前贴纸缺少可收藏的资产标识'))
      return
    }
    const seq = requestSeqRef.current
    const fallbackMeta = !isFullMode ? normalizeStickerMeta(activeBlock?.stickerMeta) : undefined
    setFavoriteState('saving')
    setErrorMessage('')
    setStatusMessage('')
    try {
      const payload: ArkmeFavoriteStickerAddInput = {
        fileAssetUid,
        fileName: selectedItem ? `${selectedItem.sticker_id}.webp` : (activeBlock?.fileName || 'sticker.webp'),
        mimeType: selectedItem?.mime_type || activeBlock?.mimeType || 'image/webp',
        size: selectedItem?.file_size ?? activeBlock?.size ?? 0,
        fileKind: 1,
        isAnimated: previewIsAnimated,
        ...(isFullMode && activeDetail !== undefined && selectedItem !== undefined
          ? {
            stickerPackId: activeDetail.pack_id,
            ...(activeDetail.version ? { stickerPackVersion: activeDetail.version } : {}),
            stickerId: selectedItem.sticker_id,
            ...(selectedItem.caption.trim() !== '' ? { stickerCaption: selectedItem.caption.trim() } : {}),
          }
          : fallbackMeta !== undefined
            ? {
              ...(fallbackMeta.packId !== '' ? { stickerPackId: fallbackMeta.packId } : {}),
              ...(fallbackMeta.packVersion ? { stickerPackVersion: fallbackMeta.packVersion } : {}),
              ...(fallbackMeta.stickerId !== '' ? { stickerId: fallbackMeta.stickerId } : {}),
              ...(fallbackMeta.caption ? { stickerCaption: fallbackMeta.caption } : {}),
            }
            : {}),
      }
      const list = await callArkme<ArkmeFavoriteStickerList>('favorite-stickers.add', { item: payload })
      arkmeStickerPackStore.notifyFavoritesChanged()
      onFavoriteAdded?.(list)
      if (!mountedRef.current || seq !== requestSeqRef.current) return
      setFavoriteState('saved')
      setStatusMessage(tr('已加入红心收藏'))
    } catch (caught) {
      if (!mountedRef.current || seq !== requestSeqRef.current) return
      setFavoriteState('idle')
      setErrorMessage(caught instanceof Error ? caught.message : tr('收藏失败，请重试'))
    }
  }

  const handleToggleSubscription = async () => {
    if (!isFullMode || activeDetail === undefined || subBusy) return
    const seq = requestSeqRef.current
    const targetPackId = activeDetail.pack_id
    const nextAction = activeDetail.is_subscribed ? 'remove' : 'add'
    setSubBusy(true)
    setErrorMessage('')
    setStatusMessage('')
    try {
      const res = await callArkme<StickerPackSubscriptionMutateResponse>('sticker-packs.subscriptions.mutate', {
        action: nextAction,
        pack_id: targetPackId,
      })
      arkmeStickerPackStore.notifySubscriptionsChanged()
      onSubscriptionChanged?.()
      if (!mountedRef.current || seq !== requestSeqRef.current) return
      setDetail(current => current === undefined || current.pack_id !== targetPackId ? current : {
        ...current,
        is_subscribed: res.is_subscribed,
        subscriber_count: res.subscriber_count,
      })
      setStatusMessage(res.is_subscribed ? tr('已添加整套表情到表情栏') : tr('已从表情栏移除'))
    } catch (caught) {
      if (!mountedRef.current || seq !== requestSeqRef.current) return
      setErrorMessage(caught instanceof Error ? caught.message : tr('订阅操作失败，请重试'))
    } finally {
      if (mountedRef.current && seq === requestSeqRef.current) setSubBusy(false)
    }
  }

  const handleAuthorClick = (author: StickerPackAuthorView) => {
    if (onOpenAuthorProfile !== undefined) {
      onOpenAuthorProfile(author)
      return
    }
    authorAbortRef.current?.abort()
    const controller = new AbortController()
    authorAbortRef.current = controller
    setAuthorDrawer({ author, loading: true, items: [] })
    void callArkme<StickerPackAuthorListResponse>('sticker-packs.author.list', {
      author_user_id: author.user_id,
      limit: 12,
    }, controller.signal).then(page => {
      if (controller.signal.aborted) return
      setAuthorDrawer(current => current?.author.user_id === author.user_id
        ? { author, loading: false, items: page.items ?? [] }
        : current)
    }).catch(() => {
      if (controller.signal.aborted) return
      setAuthorDrawer(current => current?.author.user_id === author.user_id
        ? { author, loading: false, items: [] }
        : current)
    })
  }

  const handleToggleDraftPreview = () => {
    if (!isFullMode || activeDetail === undefined || !activeDetail.is_author || effectiveDraftVersion === '' || !canToggleDraftView) return
    if (!isViewingDraft) {
      const rememberedLive = liveVersionFromDetail || currentVersion
      setDraftContext({
        packId: activeDetail.pack_id,
        draftVersion: effectiveDraftVersion,
        ...(effectiveDraftReviewStatus === '' ? {} : { draftReviewStatus: effectiveDraftReviewStatus }),
        ...(rememberedLive === '' ? {} : { liveVersion: rememberedLive }),
        returnLivePackVersion: activePackVersion,
        viewingDraft: true,
      })
      setActivePackVersion(effectiveDraftVersion)
      return
    }
    const nextLivePackVersion = samePackDraftCtx !== undefined
      ? samePackDraftCtx.returnLivePackVersion
      : (liveVersionFromDetail !== '' && liveVersionFromDetail !== effectiveDraftVersion ? liveVersionFromDetail : '')
    const rememberedLive = liveVersionFromDetail || samePackDraftCtx?.liveVersion || ''
    setDraftContext({
      packId: activeDetail.pack_id,
      draftVersion: effectiveDraftVersion,
      ...(effectiveDraftReviewStatus === '' ? {} : { draftReviewStatus: effectiveDraftReviewStatus }),
      ...(rememberedLive === '' ? {} : { liveVersion: rememberedLive }),
      returnLivePackVersion: nextLivePackVersion,
      viewingDraft: false,
    })
    setActivePackVersion(nextLivePackVersion)
  }

  const openDraftReviewConfirm = () => {
    if (!canSubmitDraftForReview || effectiveDraftVersion === '' || activeDetail === undefined) return
    draftRecipeAbortRef.current?.abort()
    promptEditedRef.current = false
    setManageTargetVersion(effectiveDraftVersion)
    setManageOpen(true)
    setPortraitConfirmed(false)
    setErrorMessage('')
    setStatusMessage('')

    if (isViewingDraft || currentVersion === effectiveDraftVersion) {
      const cc = activeDetail.creation_context ?? activeDetail.creation_provenance?.creation_context
      const ccMsgs = Array.isArray(cc?.messages) ? cc.messages : []
      setEditHasStructuredContext(cc !== undefined)
      setEditContextMessages(ccMsgs)
      setEditSelectedMessageIds(ccMsgs.filter(m => m.selected && m.message_id).map(m => m.message_id!))
      setEditPromptVisible(cc !== undefined ? cc.show_public : activeDetail.creation_provenance?.public_recipe?.visible !== false)
      setEditPrompt(activeDetail.creation_provenance?.public_recipe?.prompt ?? '')
      setDraftRecipeLoadedVersion(effectiveDraftVersion)
      setDraftRecipeLoading(false)
      return
    }

    // Currently viewing the live version: fetch the target draft version's recipe so we
    // never prefill or overwrite the draft with the live version's prompt settings.
    setDraftRecipeLoadedVersion(undefined)
    setEditHasStructuredContext(false)
    setEditContextMessages([])
    setEditSelectedMessageIds([])
    setEditPromptVisible(true)
    setEditPrompt('')
    setDraftRecipeLoading(true)
    const seq = requestSeqRef.current
    const targetPackId = activeDetail.pack_id
    const targetDraftVersion = effectiveDraftVersion
    const controller = new AbortController()
    draftRecipeAbortRef.current = controller
    void callArkme<StickerPackDetailResponse>(
      'sticker-packs.detail',
      { pack_id: targetPackId, pack_version: targetDraftVersion },
      controller.signal,
    ).then(raw => {
      if (controller.signal.aborted || !mountedRef.current || seq !== requestSeqRef.current) return
      const sanitized = sanitizeStickerPackDetailResponse(raw)
      if (sanitized.visibility_outcome !== 'full' || sanitized.pack_id !== targetPackId) return
      setDraftRecipeLoadedVersion(targetDraftVersion)
      if (!promptEditedRef.current) {
        const cc = sanitized.creation_context ?? sanitized.creation_provenance?.creation_context
        const ccMsgs = Array.isArray(cc?.messages) ? cc.messages : []
        setEditHasStructuredContext(cc !== undefined)
        setEditContextMessages(ccMsgs)
        setEditSelectedMessageIds(ccMsgs.filter(m => m.selected && m.message_id).map(m => m.message_id!))
        setEditPromptVisible(cc !== undefined ? cc.show_public : sanitized.creation_provenance?.public_recipe?.visible !== false)
        setEditPrompt(sanitized.creation_provenance?.public_recipe?.prompt ?? '')
      }
    }).catch(() => {
      // Leave draftRecipeLoadedVersion unset so submission omits optional recipe fields
      // and preserves the draft's stored recipe configuration on the server.
    }).finally(() => {
      if (!controller.signal.aborted && mountedRef.current && seq === requestSeqRef.current) {
        setDraftRecipeLoading(false)
      }
    })
  }

  const handleVisibilitySubmit = async (
    targetVisibility: 'public' | 'private',
    explicitTargetVersion?: string,
  ) => {
    if (!isFullMode || activeDetail === undefined || !activeDetail.is_author || visibilityBusy) return
    if (targetVisibility === 'public' && !portraitConfirmed) {
      setErrorMessage(tr('请先勾选肖像与版权授权确认声明'))
      return
    }
    const seq = requestSeqRef.current
    const targetPackId = activeDetail.pack_id
    const wasPublic = activeDetail.visibility === 'public'
    const trimmedExplicit = explicitTargetVersion?.trim() ?? ''
    const isDraftSubmission = targetVisibility === 'public' && trimmedExplicit !== ''
    const targetVersion = trimmedExplicit !== ''
      ? trimmedExplicit
      : targetVisibility === 'private'
        ? (liveVersionFromDetail || samePackDraftCtx?.liveVersion || activeDetail.version?.trim() || '1.0.0')
        : (activeDetail.version?.trim() || '1.0.0')
    // Only send optional public_recipe fields when the form's recipe belongs to targetVersion.
    // Never cross-contaminate a draft's prompt onto live unpublish, or stale live prompt onto a newer version.
    const matchesLoadedContentVersion = currentVersion === ''
      ? (!isViewingDraft && liveVersionFromDetail === '')
      : targetVersion === currentVersion
    const shouldIncludeRecipe = isDraftSubmission
      ? (isViewingDraft || draftRecipeLoadedVersion === targetVersion)
      : matchesLoadedContentVersion
    const submittedPromptVisible = editPromptVisible
    const hasStructuredContext = editHasStructuredContext || editContextMessages.length > 0
    const submittedSelectedIds = hasStructuredContext
      ? editContextMessages
        .map(m => m.message_id?.trim() ?? '')
        .filter(id => id !== '' && editSelectedMessageIds.includes(id))
      : undefined
    setVisibilityBusy(true)
    setErrorMessage('')
    setStatusMessage('')
    try {
      const res = await callArkme<StickerPackVisibilityUpdateResponse>('sticker-packs.visibility.update', {
        pack_id: targetPackId,
        target_version: targetVersion,
        target_visibility: targetVisibility,
        ...(shouldIncludeRecipe
          ? hasStructuredContext
            ? {
              show_creation_context: submittedPromptVisible,
              selected_context_message_ids: submittedSelectedIds ?? [],
              public_recipe_visible: submittedPromptVisible,
            }
            : {
              public_recipe_visible: submittedPromptVisible,
            }
          : {}),
        portrait_rights_confirmed: targetVisibility === 'public' ? portraitConfirmed : false,
      })
      arkmeStickerPackStore.notifySubscriptionsChanged()
      arkmeStickerPackStore.notifyAuthorPacksChanged()
      onVisibilityUpdated?.(res)
      if (!mountedRef.current || seq !== requestSeqRef.current) return
      setVisibilityResult(res)
      const nextDraftVersionFromRes = typeof res.draft_version === 'string' ? res.draft_version.trim() : undefined
      const nextLiveVersionFromRes = typeof res.live_public_version === 'string' ? res.live_public_version.trim() : undefined
      const draftPromoted = isDraftSubmission
        && res.review_status === 'approved'
        && (nextDraftVersionFromRes === undefined || nextDraftVersionFromRes === '')
      const promotedVersion = draftPromoted ? (nextLiveVersionFromRes || targetVersion) : ''

      let refreshedPromotedDetail: StickerPackDetailResponse | undefined
      let promotedRefreshFailed = false
      if (draftPromoted && !isViewingDraft && promotedVersion !== '') {
        promotedRefreshAbortRef.current?.abort()
        const refreshController = new AbortController()
        promotedRefreshAbortRef.current = refreshController
        try {
          const promotedRaw = await callArkme<StickerPackDetailResponse>(
            'sticker-packs.detail',
            { pack_id: targetPackId, pack_version: promotedVersion },
            refreshController.signal,
          )
          if (refreshController.signal.aborted || !mountedRef.current || seq !== requestSeqRef.current) return
          const sanitizedPromoted = sanitizeStickerPackDetailResponse(promotedRaw)
          if (sanitizedPromoted.visibility_outcome === 'full' && sanitizedPromoted.pack_id === targetPackId) {
            const promotedClean: StickerPackDetailResponse = {
              ...sanitizedPromoted,
              version: sanitizedPromoted.version?.trim() || promotedVersion,
              live_public_version: sanitizedPromoted.live_public_version?.trim() || promotedVersion,
              visibility: 'public',
            }
            delete promotedClean.draft_version
            delete promotedClean.draft_review_status
            refreshedPromotedDetail = sanitizeStickerPackDetailResponse(promotedClean)
          } else {
            promotedRefreshFailed = true
          }
        } catch {
          promotedRefreshFailed = true
        }
      }

      if (!mountedRef.current || seq !== requestSeqRef.current) return

      if (refreshedPromotedDetail !== undefined) {
        const promotedNext = refreshedPromotedDetail
        setDetail(promotedNext)
        const promotedCC = promotedNext.creation_context ?? promotedNext.creation_provenance?.creation_context
        const promotedCCMsgs = Array.isArray(promotedCC?.messages) ? promotedCC.messages : []
        setEditHasStructuredContext(promotedCC !== undefined)
        setEditContextMessages(promotedCCMsgs)
        setEditSelectedMessageIds(promotedCCMsgs.filter(m => m.selected && m.message_id).map(m => m.message_id!))
        setEditPromptVisible(promotedCC !== undefined ? promotedCC.show_public : promotedNext.creation_provenance?.public_recipe?.visible !== false)
        setEditPrompt(promotedNext.creation_provenance?.public_recipe?.prompt ?? '')
        const promotedItems = promotedNext.manifest?.items ?? []
        setSelectedStickerId(current => {
          if (current !== '' && promotedItems.some(item => item.sticker_id === current)) return current
          return promotedNext.manifest?.cover_sticker_id || promotedItems[0]?.sticker_id || ''
        })
      } else {
        setDetail(current => {
          if (current === undefined || current.visibility_outcome !== 'full' || current.pack_id !== targetPackId) return current
          const nextVisibility: StickerPackVisibility | undefined = res.visibility === 'public'
            ? 'public'
            : res.visibility === 'private'
              ? 'private'
              : current.visibility
          const currentRecipe = current.creation_provenance?.public_recipe
          const currentCC = current.creation_context ?? current.creation_provenance?.creation_context
          const loadedVersion = current.version?.trim() || ''
          // Keep current.version aligned with the actually loaded manifest/assets;
          // only advance live_public_version if the promoted detail refresh failed.
          const shouldPatchCurrentRecipe = shouldIncludeRecipe
            && (loadedVersion === '' ? !draftPromoted : targetVersion === loadedVersion)
          const patchedCC: CreationContext | undefined = currentCC === undefined || !shouldPatchCurrentRecipe || !hasStructuredContext
            ? currentCC
            : {
              ...currentCC,
              show_public: submittedPromptVisible,
              messages: currentCC.messages.map(m => ({
                ...m,
                selected: submittedSelectedIds !== undefined && m.message_id !== undefined
                  ? submittedSelectedIds.includes(m.message_id)
                  : m.selected,
              })),
            }
          const nextDetail: StickerPackDetailResponse = {
            ...current,
            ...(nextVisibility === undefined ? {} : { visibility: nextVisibility }),
            ...(nextLiveVersionFromRes && nextLiveVersionFromRes !== '' ? { live_public_version: nextLiveVersionFromRes } : {}),
            ...(draftPromoted && promotedVersion !== ''
              ? {
                live_public_version: promotedVersion,
                ...(isViewingDraft ? { version: promotedVersion } : {}),
              }
              : {}),
            ...(patchedCC === undefined ? {} : { creation_context: patchedCC }),
            ...(current.creation_provenance === undefined || !shouldPatchCurrentRecipe
              ? {}
              : {
                creation_provenance: {
                  ...current.creation_provenance,
                  ...(patchedCC === undefined ? {} : { creation_context: patchedCC }),
                  ...(currentRecipe === undefined ? {} : {
                    public_recipe: {
                      ...currentRecipe,
                      visible: submittedPromptVisible,
                    },
                  }),
                },
              }),
          }
          if (draftPromoted) {
            delete nextDetail.draft_version
            delete nextDetail.draft_review_status
          } else if (isDraftSubmission) {
            nextDetail.draft_version = nextDraftVersionFromRes || targetVersion
            if (typeof res.review_status === 'string' && res.review_status.trim() !== '') {
              nextDetail.draft_review_status = res.review_status.trim()
            }
          } else if (nextDraftVersionFromRes !== undefined) {
            if (nextDraftVersionFromRes === '') {
              delete nextDetail.draft_version
              delete nextDetail.draft_review_status
            } else {
              nextDetail.draft_version = nextDraftVersionFromRes
            }
          }
          return sanitizeStickerPackDetailResponse(nextDetail)
        })
      }
      if (draftPromoted) {
        setDraftContext(undefined)
        setDraftRecipeLoadedVersion(undefined)
        setDraftRecipeLoading(false)
        setManageTargetVersion(undefined)
        setManageOpen(false)
      } else if (isDraftSubmission) {
        setDraftContext(current => current?.packId !== targetPackId ? current : {
          ...current,
          draftVersion: nextDraftVersionFromRes || targetVersion,
          ...(typeof res.review_status === 'string' && res.review_status.trim() !== ''
            ? { draftReviewStatus: res.review_status.trim() }
            : {}),
          ...(nextLiveVersionFromRes ? { liveVersion: nextLiveVersionFromRes } : {}),
        })
        if (res.review_status !== 'rejected') {
          setManageTargetVersion(undefined)
          setManageOpen(false)
        }
      } else if (targetVisibility === 'private') {
        if (res.visibility === 'private') setDraftContext(undefined)
        setManageTargetVersion(undefined)
      }

      if (res.review_status === 'rejected') {
        setErrorMessage(
          res.reject_reason
            || (isDraftSubmission ? tr('草稿审核未通过，请整改后重新提审') : tr('上架审核未通过，请整改后重新提审')),
        )
      } else if (res.review_status === 'pending_review') {
        setStatusMessage(
          isDraftSubmission
            ? tr('草稿 v{v0} 已提交审核，审核期间不影响线上公开版，过审后自动切换', { v0: targetVersion })
            : tr('已提交上架审核，审核通过后将在表情包市场展示'),
        )
      } else if (targetVisibility === 'private') {
        setStatusMessage(tr('已下架为私有套包'))
      } else if (isDraftSubmission) {
        setStatusMessage(
          promotedRefreshFailed
            ? tr('草稿 v{v0} 已过审并切换为线上公开版，但新版详情加载失败，请点击下方「刷新新版」重试', { v0: promotedVersion })
            : tr('草稿 v{v0} 已审核通过并自动切换为线上公开版', { v0: promotedVersion || targetVersion }),
        )
      } else {
        setStatusMessage(tr('已上架到市集'))
        if (
          !wasPublic
          && targetVisibility === 'public'
          && res.visibility === 'public'
          && (res.review_status === undefined || res.review_status === 'approved')
        ) {
          const title = activeDetail.manifest?.name?.trim() || targetPackId
          if (onPublishedToMarket !== undefined) {
            onPublishedToMarket({ packId: targetPackId, title })
          } else {
            onClose()
            arkmeUi.showMarketplace({
              section: 'published',
              category: 'all',
              forceLatestSort: true,
              highlight: { category: 'sticker', id: targetPackId, title },
            })
          }
        }
      }
    } catch (caught) {
      if (!mountedRef.current || seq !== requestSeqRef.current) return
      setErrorMessage(caught instanceof Error ? caught.message : tr('可见性更新失败，请重试'))
    } finally {
      if (mountedRef.current && seq === requestSeqRef.current) setVisibilityBusy(false)
    }
  }

  const triggerWorkshop = (authorEdit = false) => {
    if (loading) return
    const context = sanitizeWorkshopLaunchPayload(isFullMode ? activeDetail : undefined, { authorEdit })
    if (onLaunchWorkshop !== undefined) {
      onLaunchWorkshop(context)
      return
    }
    setLocalWorkshopContext(context)
  }

  const triggerUpgradeWorkshop = (item: StickerPackItem, tier: UpgradeableStickerAnimationTier) => {
    if (loading || !isFullMode || activeDetail === undefined || !activeDetail.is_author) return
    setUpgradeChooserOpen(false)
    const context = sanitizeWorkshopLaunchPayload(activeDetail, {
      authorEdit: true,
      upgradeItem: {
        stickerId: item.sticker_id,
        ...(item.caption.trim() === '' ? {} : { caption: item.caption.trim() }),
        animationTier: tier,
      },
    })
    if (onLaunchWorkshop !== undefined) {
      onLaunchWorkshop(context)
      return
    }
    setLocalWorkshopContext(context)
  }

  const modalTitle = isFullMode
    ? activeDetail.manifest?.name || tr('表情包详情')
    : tr('表情详情')

  const degradedReason = activePackId === ''
    ? 'no_pack_meta'
    : (activeDetail?.visibility_outcome ?? 'degraded_missing')

  const modalContent = <div
    style={styles.backdrop}
    data-arkme-sticker-detail-backdrop="true"
    onMouseDown={event => {
      if (event.target === event.currentTarget) onClose()
    }}
  >
    <section
      role="dialog"
      aria-modal="true"
      aria-label={modalTitle}
      style={styles.dialog}
      data-arkme-sticker-detail-modal="true"
      data-arkme-sticker-detail-mode={loading ? 'loading' : isFullMode ? 'full' : 'degraded'}
      {...(!loading && !isFullMode ? { 'data-degraded-reason': degradedReason } : {})}
    >
      <header style={styles.header}>
        <h2 style={styles.headerTitle}>{modalTitle}</h2>
        <ArkmeCloseButton type="button" aria-label={tr('关闭表情详情')} onClick={onClose} />
      </header>

      <div style={styles.body}>
        <div style={styles.previewStage} data-arkme-sticker-preview-stage="true">
          {isRevoked ? <div role="status" style={styles.noticeBanner} data-arkme-sticker-revoked-notice="true">
            {tr('该表情资源已违规下线，暂不可预览或发送')}
          </div> : heroPreviewUrl !== undefined ? <ArkmeStickerMedia
            isAnimated={previewIsAnimated}
            previewUrl={heroPreviewUrl}
            thumbUrl={heroThumbUrl}
            playAnimation
            showAnimatedBadge={false}
            alt={previewCaption || tr('表情预览')}
            imgStyle={styles.previewImage}
            imgDataAttrs={{ 'data-arkme-sticker-preview-image': 'true' }}
            fallback={<div style={styles.noticeBanner}>{tr('暂无预览图片')}</div>}
          /> : <div style={styles.noticeBanner}>{loading ? tr('正在加载表情详情…') : tr('暂无预览图片')}</div>}

          {(previewCaption !== '' || previewIsAnimated) && <div style={styles.previewCaptionRow}>
            {previewCaption !== '' && <span style={styles.previewCaption} data-arkme-sticker-preview-caption="true">{previewCaption}</span>}
            {heroAnimationTierMeta !== undefined ? <span
              style={styles.accentBadge}
              title={`${heroAnimationTierMeta.label} · ${heroAnimationTierMeta.costHint}`}
              data-arkme-sticker-animation-tier={heroAnimationTierMeta.tier}
            >{tr(heroAnimationTierMeta.label)}</span>
              : previewIsAnimated ? <span style={styles.badge}>{tr('动图')}</span> : null}
          </div>}

          {!isRevoked && <div style={styles.quickActions}>
            <button
              type="button"
              style={styles.secondaryBtn}
              disabled={favoriteState === 'saving' || (loading && activeBlock === undefined) || (selectedItem?.file_asset_uid ?? activeBlock?.fileAssetUid ?? '') === ''}
              data-arkme-sticker-favorite-btn="true"
              onClick={() => { void handleFavorite() }}
            >{favoriteState === 'saving' ? tr('收藏中…') : favoriteState === 'saved' ? tr('已收藏') : tr('收藏')}</button>
            {canForwardCurrentPreview && <button
              type="button"
              style={styles.secondaryBtn}
              data-arkme-sticker-forward-btn="true"
              onClick={onForward}
            >{tr('转发')}</button>}
            {canUpgradeSelectedSticker && <button
              type="button"
              style={styles.upgradeBtn}
              aria-expanded={upgradeChooserOpen}
              aria-haspopup="menu"
              data-arkme-sticker-upgrade-animated-btn="true"
              onClick={() => { setUpgradeChooserOpen(value => !value) }}
            >{tr('✨ 升级动态')}</button>}
          </div>}

          {canUpgradeSelectedSticker && selectedItem !== undefined && upgradeChooserOpen && <div
            role="menu"
            aria-label={tr('选择动态升级档位')}
            style={styles.upgradePopover}
            data-arkme-sticker-upgrade-chooser="true"
          >
            <div style={styles.upgradePopoverHeader}>
              <span>{tr('选择动效档位（升级「{v0}」）', { v0: selectedItem.caption.trim() || selectedItem.sticker_id })}</span>
              <button
                type="button"
                style={{ ...styles.secondaryBtn, padding: '2px 8px', fontSize: 11 }}
                onClick={() => { setUpgradeChooserOpen(false) }}
              >{tr('收起')}</button>
            </div>
            {STICKER_ANIMATION_TIERS.map(option => <button
              key={option.tier}
              type="button"
              role="menuitem"
              style={{ ...styles.upgradeOptionBtn, ...(option.recommended ? styles.upgradeOptionRecommended : {}) }}
              data-arkme-upgrade-tier-option={option.tier}
              onClick={() => { triggerUpgradeWorkshop(selectedItem, option.tier) }}
            >
              <div>
                <div style={styles.upgradeOptionTitle}>{tr(option.upgradeTitle)}</div>
                <div style={styles.upgradeOptionMeta}>{tr(option.upgradeSummary)}</div>
              </div>
              <span style={option.recommended ? styles.accentBadge : styles.badge}>{tr(option.label)}</span>
            </button>)}
          </div>}
        </div>

        {statusMessage !== '' && <div role="status" style={styles.noticeBanner}>{statusMessage}</div>}
        {errorMessage !== '' && <div role="alert" style={styles.errorBanner}>{errorMessage}</div>}

        {loading && <div role="status" style={styles.noticeBanner}>{tr('正在加载套包信息…')}</div>}

        {!loading && isFullMode && activeDetail !== undefined && activeDetail.manifest !== undefined && <>
          {showAuthorDraftBanner && <div
            role="status"
            style={styles.draftBanner}
            data-arkme-sticker-draft-banner="true"
            data-arkme-sticker-draft-version={effectiveDraftVersion}
            data-arkme-sticker-draft-status={effectiveDraftReviewStatus}
            data-arkme-sticker-draft-viewing={isViewingDraft ? 'true' : 'false'}
          >
            <div style={styles.draftBannerHeader}>
              <span style={styles.draftBannerTitle}>
                {isViewingDraft
                  ? tr('正在预览草稿 v{v0} · {v1}', {
                    v0: effectiveDraftVersion,
                    v1: tr(getStickerPackDraftReviewStatusLabel(effectiveDraftReviewStatus)),
                  })
                  : tr('草稿 v{v0} · {v1}', {
                    v0: effectiveDraftVersion,
                    v1: tr(getStickerPackDraftReviewStatusLabel(effectiveDraftReviewStatus)),
                  })}
              </span>
              <div style={styles.draftBannerActions}>
                {canToggleDraftView && <button
                  type="button"
                  style={styles.secondaryBtn}
                  data-arkme-sticker-draft-toggle-btn="true"
                  onClick={handleToggleDraftPreview}
                >{isViewingDraft ? tr('返回线上版') : tr('预览草稿')}</button>}
                {canSubmitDraftForReview && <button
                  type="button"
                  style={styles.primaryBtn}
                  data-arkme-sticker-draft-submit-btn="true"
                  onClick={openDraftReviewConfirm}
                >{tr('提交草稿审核')}</button>}
              </div>
            </div>
            <div style={styles.draftBannerSubtext}>
              {tr('不影响线上公开版，过审后自动切换')}
            </div>
          </div>}

          {isStalePromotedLiveContent && <div
            role="status"
            style={styles.draftBanner}
            data-arkme-sticker-promoted-stale-banner="true"
            data-arkme-live-version={liveVersionFromDetail}
            data-arkme-loaded-version={currentVersion}
          >
            <div style={styles.draftBannerHeader}>
              <span style={styles.draftBannerTitle}>
                {tr('线上公开版已切换至 v{v0}（当前展示旧版 v{v1} 内容）', {
                  v0: liveVersionFromDetail,
                  v1: currentVersion,
                })}
              </span>
              <button
                type="button"
                style={styles.primaryBtn}
                data-arkme-sticker-promoted-retry-btn="true"
                onClick={() => {
                  setActivePackVersion(liveVersionFromDetail)
                  setDetailReloadNonce(value => value + 1)
                }}
              >{tr('刷新新版')}</button>
            </div>
          </div>}

          <div style={styles.packHeaderCard} data-arkme-sticker-pack-header="true">
            <div style={styles.packHeaderLeft}>
              {coverUrl !== undefined && <img src={coverUrl} alt="" style={styles.packCover} />}
              <div style={{ minWidth: 0 }}>
                <div style={styles.packName}>{activeDetail.manifest.name}</div>
                <div style={styles.packMeta}>
                  <span style={styles.badge}>{packModeLabel(activeDetail.manifest.pack_mode, items.length)}</span>
                  <span style={styles.accentBadge}>{tr('AI 创作')}</span>
                  {activeDetail.visibility === 'private' && <span style={styles.badge}>{tr('私有')}</span>}
                  {isViewingDraft && <span style={styles.accentBadge} data-arkme-sticker-draft-preview-badge="true">{tr('草稿预览')}</span>}
                </div>
              </div>
            </div>
            <div style={{ display: 'flex', alignItems: 'center', gap: 6, flex: 'none' }}>
              {activeDetail.is_subscribed && onOpenInPicker !== undefined && <button
                type="button"
                style={styles.secondaryBtn}
                onClick={() => { onOpenInPicker(activeDetail.pack_id); onClose() }}
              >{tr('去使用')}</button>}
              <button
                type="button"
                style={activeDetail.is_subscribed ? styles.secondaryBtn : styles.primaryBtn}
                disabled={subBusy}
                data-arkme-sticker-subscribe-btn="true"
                onClick={() => { void handleToggleSubscription() }}
              >{subBusy ? tr('处理中…') : activeDetail.is_subscribed ? tr('已添加') : tr('添加整套表情')}</button>
            </div>
          </div>

          <ArkmeCreationProvenanceCard
            {...(activeDetail.creation_provenance === undefined ? {} : { provenance: activeDetail.creation_provenance })}
            {...(() => {
              const cc = activeDetail.creation_context ?? activeDetail.creation_provenance?.creation_context
              return cc === undefined ? {} : { creationContext: cc }
            })()}
            isAuthor={activeDetail.is_author}
            {...(activeDetail.author === undefined ? {} : { author: activeDetail.author })}
            {...(activeDetail.subscriber_count === undefined ? {} : { subscriberCount: activeDetail.subscriber_count })}
            onAuthorClick={handleAuthorClick}
            onDerivedParentClick={derived => {
              setDraftContext(undefined)
              setActivePackId(derived.parent_id)
              setActivePackVersion(derived.parent_version)
              setSelectedStickerId('')
            }}
          />

          {visibleDerivatives.length > 0 && <section
            style={styles.derivativesSection}
            aria-label={tr('基于此灵感创作的表情包（{v0}）', { v0: String(visibleDerivativesTotal) })}
            data-arkme-sticker-derivatives-section="true"
          >
            <div style={styles.derivativesHeader}>
              <span style={styles.derivativesTitle}>
                {tr('基于此灵感创作的表情包（{v0}）', { v0: String(visibleDerivativesTotal) })}
              </span>
            </div>
            <div style={styles.derivativesStrip} data-arkme-sticker-derivatives-strip="true">
              {visibleDerivatives.map(item => {
                const coverPreviewEntry = item.preview_thumbs?.find(
                  thumb => item.cover_sticker_id !== undefined && thumb.sticker_id === item.cover_sticker_id,
                ) ?? item.preview_thumbs?.[0]
                const staticThumbUrl = safeStickerMediaUrl(item.cover_thumb_url)
                  ?? safeStickerMediaUrl(coverPreviewEntry?.thumb_url)
                  ?? safeStickerMediaUrl(item.preview_thumbs?.find(thumb => safeStickerMediaUrl(thumb.thumb_url) !== undefined)?.thumb_url)
                const previewMediaUrl = safeStickerMediaUrl(item.cover_preview_url)
                  ?? safeStickerMediaUrl(coverPreviewEntry?.preview_url)
                  ?? safeStickerMediaUrl(item.preview_thumbs?.[0]?.preview_url)
                const isDerivativeAnimated = item.pack_mode === 'animated'
                  || coverPreviewEntry?.is_animated === true
                  || (item.pack_mode === 'mixed' && coverPreviewEntry === undefined)
                const packLabel = item.name?.trim() || item.pack_id
                const authorLabel = item.author?.nickname?.trim() || tr('创作者')
                const stickerCount = Math.max(0, Math.trunc(item.sticker_count ?? 0))
                return <button
                  key={item.pack_id}
                  type="button"
                  style={styles.derivativeCard}
                  data-arkme-sticker-derivative-card={item.pack_id}
                  onClick={() => {
                    setDraftContext(undefined)
                    setActivePackId(item.pack_id)
                    setActivePackVersion(item.version ?? '')
                    setSelectedStickerId('')
                  }}
                >
                  <div style={styles.derivativeThumbWrap}>
                    <ArkmeStickerMedia
                      isAnimated={isDerivativeAnimated}
                      thumbUrl={staticThumbUrl}
                      previewUrl={previewMediaUrl}
                      playAnimation={false}
                      animateOnHover={false}
                      showAnimatedBadge={isDerivativeAnimated}
                      alt={packLabel}
                      style={{ width: '100%', height: '100%' }}
                      imgStyle={styles.derivativeThumb}
                      imgDataAttrs={{ 'data-arkme-sticker-derivative-thumb': item.pack_id }}
                      fallback={<span style={styles.derivativeThumbFallback}>{[...packLabel][0] || '表'}</span>}
                    />
                  </div>
                  <div style={styles.derivativeName}>{packLabel}</div>
                  <div style={styles.derivativeMeta}>
                    <span style={styles.derivativeAuthor}>{authorLabel}</span>
                    {stickerCount > 0 && <span style={styles.derivativeCountPill}>{tr('{v0} 张', { v0: String(stickerCount) })}</span>}
                  </div>
                </button>
              })}
            </div>
          </section>}

          {authorDrawer !== undefined && <div style={styles.authorWorksDrawer} data-arkme-sticker-author-works="true">
            <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8, flexWrap: 'wrap' }}>
              <strong style={{ fontSize: 13 }}>{tr('{v0} 的表情包作品', { v0: authorDrawer.author.nickname || tr('创作者') })}</strong>
              <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
                <button
                  type="button"
                  style={styles.secondaryBtn}
                  data-arkme-sticker-author-world-btn="true"
                  onClick={() => {
                    arkmeUi.showUserWorld({
                      userId: authorDrawer.author.user_id,
                      displayName: authorDrawer.author.nickname || tr('创作者'),
                    })
                    onClose()
                  }}
                >{tr('TA 的主页')}</button>
                <button type="button" style={styles.secondaryBtn} onClick={() => { setAuthorDrawer(undefined) }}>{tr('收起')}</button>
              </div>
            </div>
            {authorDrawer.loading ? <div style={styles.noticeBanner}>{tr('正在加载作者作品…')}</div>
              : authorDrawer.items.length === 0 ? <div style={styles.noticeBanner}>{tr('暂无其他公开表情包')}</div>
                : authorDrawer.items.map(item => <button
                  key={item.pack_id}
                  type="button"
                  style={styles.authorWorkItem}
                  onClick={() => {
                    setDraftContext(undefined)
                    setActivePackId(item.pack_id)
                    setActivePackVersion(item.version ?? '')
                    setSelectedStickerId('')
                  }}
                >
                  <span style={{ fontSize: 12.5, fontWeight: 500 }}>{item.name}</span>
                  <span style={{ fontSize: 11.5, color: arkmeTheme.tertiary }}>{tr('{v0} 人添加', { v0: String(item.subscriber_count) })}</span>
                </button>)}
          </div>}

          <div>
            <div style={styles.gridSectionTitle}>{tr('整套表情预览（点击切换大图）')}</div>
            <div style={styles.packGrid} data-arkme-sticker-pack-grid="true">
              {items.map(item => {
                const selected = item.sticker_id === selectedItem?.sticker_id
                return <button
                  key={item.sticker_id}
                  type="button"
                  style={{ ...styles.packCell, ...(selected ? styles.packCellSelected : {}) }}
                  data-arkme-sticker-grid-item={item.sticker_id}
                  aria-pressed={selected}
                  onMouseEnter={() => { setHoveredGridStickerId(item.sticker_id) }}
                  onMouseLeave={() => { setHoveredGridStickerId(current => current === item.sticker_id ? '' : current) }}
                  onFocus={() => { setHoveredGridStickerId(item.sticker_id) }}
                  onBlur={() => { setHoveredGridStickerId(current => current === item.sticker_id ? '' : current) }}
                  onClick={() => {
                    setSelectedStickerId(item.sticker_id)
                    setFavoriteState('idle')
                  }}
                >
                  <ArkmeStickerMedia
                    isAnimated={item.is_animated}
                    thumbUrl={safeStickerMediaUrl(item.thumb_url)}
                    previewUrl={safeStickerMediaUrl(item.preview_url)}
                    playAnimation={false}
                    animateOnHover
                    hovered={hoveredGridStickerId === item.sticker_id}
                    showAnimatedBadge
                    alt={item.caption || item.sticker_id}
                    style={{ width: 68, height: 68 }}
                    imgStyle={styles.packCellImg}
                    imgDataAttrs={{ 'data-arkme-sticker-grid-image': item.sticker_id }}
                    fallback={<span style={styles.badge}>{item.sticker_id}</span>}
                  />
                  <span style={styles.packCellCaption}>{item.caption || item.sticker_id}</span>
                </button>
              })}
            </div>
          </div>

          {activeDetail.is_author && manageOpen && (() => {
            const isDraftPublishMode = manageTargetVersion !== undefined && manageTargetVersion !== ''
            const effectiveManageTargetVersion = isDraftPublishMode
              ? manageTargetVersion
              : activeDetail.visibility === 'public'
                ? (liveVersionFromDetail || samePackDraftCtx?.liveVersion || activeDetail.version?.trim() || '1.0.0')
                : (activeDetail.version?.trim() || '1.0.0')
            const isUnpublishingDifferentLiveVersion = !isDraftPublishMode
              && activeDetail.visibility === 'public'
              && currentVersion !== ''
              && effectiveManageTargetVersion !== currentVersion
            const draftRecipeReady = isDraftPublishMode
              ? (isViewingDraft || draftRecipeLoadedVersion === effectiveManageTargetVersion)
              : !isUnpublishingDifferentLiveVersion
            return <div
              style={styles.authorPanel}
              data-arkme-sticker-author-visibility-panel="true"
              data-arkme-author-target-version={effectiveManageTargetVersion}
            >
              <strong style={{ fontSize: 13 }}>
                {isDraftPublishMode
                  ? tr('提交草稿审核（v{v0}）', { v0: effectiveManageTargetVersion })
                  : tr('上架 / 下架管理')}
              </strong>
              {isDraftPublishMode && <div style={styles.noticeBanner}>
                {tr('草稿 v{v0} 审核期间不影响线上公开版，过审后将自动切换上线', { v0: effectiveManageTargetVersion })}
              </div>}
              {isDraftPublishMode && draftRecipeLoading ? (
                <div role="status" style={styles.noticeBanner} data-arkme-author-draft-recipe-loading="true">
                  {tr('正在读取草稿 v{v0} 的公开提示词配置…', { v0: effectiveManageTargetVersion })}
                </div>
              ) : isUnpublishingDifferentLiveVersion ? (
                <div style={styles.noticeBanner} data-arkme-author-live-unpublish-notice="true">
                  {isViewingDraft
                    ? tr('当前处于草稿预览，下架将作用于线上公开版 v{v0}（不会覆盖线上版提示词配置）', { v0: effectiveManageTargetVersion })
                    : tr('当前页面展示的是旧版 v{v0} 内容，下架将作用于线上公开版 v{v1}（不会覆盖线上版提示词配置）', {
                      v0: currentVersion,
                      v1: effectiveManageTargetVersion,
                    })}
                </div>
              ) : draftRecipeReady ? (
                (editHasStructuredContext || editContextMessages.length > 0) ? <>
                  <div
                    style={{
                      display: 'flex',
                      flexDirection: 'column',
                      gap: 8,
                      padding: '10px 12px',
                      borderRadius: 10,
                      border: `1px solid ${arkmeTheme.borderSoft}`,
                      background: arkmeTheme.base,
                      opacity: editPromptVisible ? 1 : 0.45,
                      transition: 'opacity 0.15s ease',
                    }}
                    data-arkme-creation-context-selector="true"
                    data-arkme-creation-context-dimmed={editPromptVisible ? 'false' : 'true'}
                  >
                    <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8, flexWrap: 'wrap' }}>
                      <span style={{ fontSize: 12, fontWeight: 600, color: arkmeTheme.text }}>{tr('创作上下文预览')}</span>
                      <span style={{ fontSize: 11.5, color: arkmeTheme.tertiary }} data-arkme-creation-context-count="true">
                        {editContextMessages.length === 0
                          ? tr('暂无可公开的创作对话记录')
                          : editPromptVisible
                            ? tr('已选 {v0}/{v1} 条 · 上架后公开', {
                              v0: String(editContextMessages.filter(m => m.message_id && editSelectedMessageIds.includes(m.message_id)).length),
                              v1: String(editContextMessages.length),
                            })
                            : tr('仅自己可见，上架后不对外展示')}
                      </span>
                    </div>
                    {editContextMessages.length > 0 && <div style={{ display: 'flex', flexDirection: 'column', gap: 6, maxHeight: 200, overflowY: 'auto' }}>
                      {editContextMessages.map((msg, idx) => {
                        const msgId = msg.message_id?.trim() ?? ''
                        const checked = msgId !== '' && editSelectedMessageIds.includes(msgId)
                        const timeLabel = formatCreationContextTimestamp(msg.sent_at_ms)
                        const isCreate = msg.intent_kind === 'create' || (msg.intent_kind !== 'refine' && idx === 0)
                        return <label
                          key={`${msgId || String(msg.sent_at_ms)}:${String(idx)}`}
                          style={{
                            ...styles.checkboxRow,
                            padding: '6px 8px',
                            borderRadius: 8,
                            background: arkmeTheme.layer1,
                            cursor: editPromptVisible ? 'pointer' : 'default',
                          }}
                        >
                          <input
                            type="checkbox"
                            checked={checked}
                            disabled={!editPromptVisible || msgId === ''}
                            data-arkme-creation-context-msg-checkbox={msgId || String(idx)}
                            onChange={event => {
                              if (msgId === '') return
                              promptEditedRef.current = true
                              const nextChecked = event.target.checked
                              setEditSelectedMessageIds(current => {
                                if (nextChecked) {
                                  return current.includes(msgId) ? current : [...current, msgId]
                                }
                                return current.filter(id => id !== msgId)
                              })
                            }}
                          />
                          <div style={{ flex: 1, minWidth: 0, display: 'flex', flexDirection: 'column', gap: 2 }}>
                            <div style={{ display: 'flex', alignItems: 'center', gap: 6, fontSize: 11, color: arkmeTheme.tertiary }}>
                              {timeLabel !== '' && <span>{timeLabel}</span>}
                              <span style={isCreate ? styles.accentBadge : styles.badge}>
                                {isCreate ? tr('发起创作') : tr('调整改进')}
                              </span>
                            </div>
                            <span style={{ fontSize: 12, lineHeight: '17px', color: arkmeTheme.text, whiteSpace: 'pre-wrap', wordBreak: 'break-word' }}>
                              {msg.content}
                            </span>
                          </div>
                        </label>
                      })}
                    </div>}
                  </div>
                  <label style={styles.checkboxRow}>
                    <input
                      type="checkbox"
                      checked={editPromptVisible}
                      data-arkme-author-prompt-visible-toggle="true"
                      onChange={event => {
                        promptEditedRef.current = true
                        setEditPromptVisible(event.target.checked)
                      }}
                    />
                    <span>{tr('公开展示创作上下文（关闭后仅自己可见，上架后不对外展示）')}</span>
                  </label>
                </> : <>
                  {editPrompt.trim() !== '' && <div
                    style={{
                      padding: '8px 10px',
                      borderRadius: 8,
                      border: `1px solid ${arkmeTheme.borderSoft}`,
                      background: arkmeTheme.base,
                      fontSize: 12,
                      lineHeight: '18px',
                      color: arkmeTheme.secondary,
                      whiteSpace: 'pre-wrap',
                      wordBreak: 'break-word',
                      opacity: editPromptVisible ? 1 : 0.45,
                    }}
                    data-arkme-author-legacy-recipe-preview="true"
                  >{editPrompt.trim()}</div>}
                  <label style={styles.checkboxRow}>
                    <input
                      type="checkbox"
                      checked={editPromptVisible}
                      data-arkme-author-prompt-visible-toggle="true"
                      onChange={event => {
                        promptEditedRef.current = true
                        setEditPromptVisible(event.target.checked)
                      }}
                    />
                    <span>{tr('公开展示历史创作记录（关闭后他人仅看到风格标签与模型信息）')}</span>
                  </label>
                </>
              ) : (
                <div style={styles.noticeBanner} data-arkme-author-draft-recipe-preserved="true">
                  {tr('未能读取草稿提示词配置，提交审核时将保留草稿原有提示词设置')}
                </div>
              )}
              {isDraftPublishMode || activeDetail.visibility !== 'public' ? <>
                <label style={styles.checkboxRow}>
                  <input
                    type="checkbox"
                    checked={portraitConfirmed}
                    data-arkme-author-portrait-confirm="true"
                    onChange={event => { setPortraitConfirmed(event.target.checked) }}
                  />
                  <span>{tr('我确认本套表情包不含未经授权的他人肖像或侵权内容，公开后允许其他用户在聊天中查看与使用')}</span>
                </label>
                <button
                  type="button"
                  style={{ ...styles.primaryBtn, opacity: !portraitConfirmed || visibilityBusy || (isDraftPublishMode && draftRecipeLoading) ? 0.5 : 1 }}
                  disabled={!portraitConfirmed || visibilityBusy || (isDraftPublishMode && draftRecipeLoading)}
                  data-arkme-author-publish-btn="true"
                  onClick={() => { void handleVisibilitySubmit('public', isDraftPublishMode ? effectiveManageTargetVersion : undefined) }}
                >{visibilityBusy
                  ? tr('提交审核中…')
                  : isDraftPublishMode
                    ? tr('确认并提交草稿 v{v0} 审核', { v0: effectiveManageTargetVersion })
                    : tr('提交审核并公开上架')}</button>
              </> : <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
                <button
                  type="button"
                  style={styles.secondaryBtn}
                  disabled={visibilityBusy}
                  data-arkme-author-unpublish-btn="true"
                  onClick={() => { void handleVisibilitySubmit('private') }}
                >{visibilityBusy ? tr('处理中…') : tr('下架为私有')}</button>
              </div>}
              {visibilityResult?.rejected_sticker_ids && visibilityResult.rejected_sticker_ids.length > 0 && (
                <div style={styles.errorBanner}>
                  {tr('未通过审核的贴纸：{v0}', { v0: visibilityResult.rejected_sticker_ids.join('、') })}
                </div>
              )}
            </div>
          })()}
        </>}

        {!loading && !isFullMode && !isRevoked && <div style={styles.noticeBanner} data-arkme-sticker-degraded-hint="true">
          {activePackId === ''
            ? tr('这是一张普通收藏表情，你也可以用 AI 创作一套专属表情包')
            : tr('该表情所属套包暂不可查看详情，仍可预览、收藏或创作全新表情包')}
        </div>}
      </div>

      <footer style={styles.footer}>
        {isFullMode && activeDetail?.is_author ? <>
          <button
            type="button"
            style={styles.secondaryBtn}
            data-arkme-sticker-author-edit-btn="true"
            onClick={() => { triggerWorkshop(true) }}
          >{tr('改一改 / 补画几张')}</button>
          <button
            type="button"
            style={styles.primaryBtn}
            data-arkme-sticker-author-manage-btn="true"
            onClick={() => {
              draftRecipeAbortRef.current?.abort()
              setDraftRecipeLoading(false)
              setDraftRecipeLoadedVersion(undefined)
              promptEditedRef.current = false
              if (manageOpen && manageTargetVersion === undefined) {
                setManageOpen(false)
              } else {
                const cc = activeDetail.creation_context ?? activeDetail.creation_provenance?.creation_context
                const ccMsgs = Array.isArray(cc?.messages) ? cc.messages : []
                setEditHasStructuredContext(cc !== undefined)
                setEditContextMessages(ccMsgs)
                setEditSelectedMessageIds(ccMsgs.filter(m => m.selected && m.message_id).map(m => m.message_id!))
                setEditPromptVisible(cc !== undefined ? cc.show_public : activeDetail.creation_provenance?.public_recipe?.visible !== false)
                setEditPrompt(activeDetail.creation_provenance?.public_recipe?.prompt ?? '')
                setManageTargetVersion(undefined)
                setManageOpen(true)
              }
            }}
          >{activeDetail.visibility === 'public' ? tr('上下架管理') : tr('上架到表情包市场')}</button>
        </> : <button
          type="button"
          style={{ ...styles.ctaButton, ...(loading ? { opacity: 0.55 } : {}) }}
          disabled={loading}
          data-arkme-sticker-make-mine="true"
          onClick={() => { triggerWorkshop(false) }}
        >{tr('✨ 我也要做表情包')}</button>}
      </footer>
    </section>

    {localWorkshopContext !== undefined && <ArkmeStickerWorkshopSheet
      context={localWorkshopContext}
      onClose={() => { setLocalWorkshopContext(undefined) }}
    />}
  </div>

  return typeof document === 'undefined' ? modalContent : createPortal(modalContent, document.body)
}
