import { useEffect, useMemo, useRef, useState, type CSSProperties } from 'react'
import { createPortal } from 'react-dom'
import {
  normalizeStickerMeta,
  sanitizeStickerPackDetailResponse,
  sanitizeWorkshopLaunchPayload,
  type StickerPackAuthorListResponse,
  type StickerPackAuthorView,
  type StickerPackDetailResponse,
  type StickerPackItem,
  type StickerPackSubscriptionMutateResponse,
  type StickerPackSummary,
  type StickerPackVisibility,
  type StickerPackVisibilityUpdateResponse,
  type StickerWorkshopStarterContext,
} from '../sticker-pack-contract.js'
import type { ArkmeContentBlock, ArkmeFavoriteStickerAddInput, ArkmeFavoriteStickerList } from '../types.js'
import { callArkme } from './api.js'
import { ArkmeCloseButton } from './ArkmeCloseButton.js'
import { ArkmeCreationProvenanceCard } from './ArkmeCreationProvenanceCard.js'
import { ArkmeStickerWorkshopSheet } from './ArkmeStickerWorkshopSheet.js'
import { arkmeTheme } from './arkme-theme.js'
import { tr, useArkmeLocale } from './locale.js'
import { arkmeStickerPackStore } from './sticker-pack-store.js'
import { arkmeUi } from './ui-controller.js'

function safeStickerUrl(url: string | undefined): string | undefined {
  const value = typeof url === 'string' ? url.trim() : ''
  if (value === '') return undefined
  if (/^https?:\/\//iu.test(value) || value.startsWith('/arkme-self/') || value.startsWith('data:image/') || value.startsWith('blob:')) {
    return value
  }
  return undefined
}

function packModeLabel(packMode: string | undefined, count: number): string {
  const n = Math.max(0, count)
  if (packMode === 'animated') return tr('动态 {v0} 个', { v0: String(n) })
  if (packMode === 'mixed') return tr('动静混排 {v0} 个', { v0: String(n) })
  return tr('静态 {v0} 个', { v0: String(n) })
}

const styles: Record<string, CSSProperties> = {
  backdrop: {
    position: 'fixed',
    inset: 0,
    zIndex: 130,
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
}: ArkmeStickerDetailModalProps) {
  useArkmeLocale()
  const initialPackId = (propPackId ?? block?.stickerMeta?.packId ?? '').trim()
  const initialPackVersion = (propPackVersion ?? block?.stickerMeta?.packVersion ?? '').trim()
  const [activePackId, setActivePackId] = useState(initialPackId)
  const [activePackVersion, setActivePackVersion] = useState(initialPackVersion)

  const [loading, setLoading] = useState(initialPackId !== '')
  const [detail, setDetail] = useState<StickerPackDetailResponse | undefined>()
  const [selectedStickerId, setSelectedStickerId] = useState(
    (initialStickerId ?? block?.stickerMeta?.stickerId ?? '').trim(),
  )
  const [favoriteState, setFavoriteState] = useState<'idle' | 'saving' | 'saved'>('idle')
  const [subBusy, setSubBusy] = useState(false)
  const [statusMessage, setStatusMessage] = useState('')
  const [errorMessage, setErrorMessage] = useState('')

  // Author visibility management state
  const [manageOpen, setManageOpen] = useState(false)
  const [editPromptVisible, setEditPromptVisible] = useState(true)
  const [editPrompt, setEditPrompt] = useState('')
  const [portraitConfirmed, setPortraitConfirmed] = useState(false)
  const [visibilityBusy, setVisibilityBusy] = useState(false)
  const [visibilityResult, setVisibilityResult] = useState<StickerPackVisibilityUpdateResponse>()

  // Built-in author works popover when parent does not supply a custom profile handler
  const [authorDrawer, setAuthorDrawer] = useState<{
    author: StickerPackAuthorView
    loading: boolean
    items: StickerPackSummary[]
  }>()

  // Local fallback workshop launcher when parent does not handle onLaunchWorkshop
  const [localWorkshopContext, setLocalWorkshopContext] = useState<StickerWorkshopStarterContext>()
  const mountedRef = useRef(true)
  const requestSeqRef = useRef(0)
  const authorAbortRef = useRef<AbortController>()

  useEffect(() => {
    mountedRef.current = true
    return () => {
      mountedRef.current = false
      requestSeqRef.current += 1
      authorAbortRef.current?.abort()
    }
  }, [])

  useEffect(() => {
    setActivePackId(initialPackId)
    setActivePackVersion(initialPackVersion)
    setSelectedStickerId((initialStickerId ?? block?.stickerMeta?.stickerId ?? '').trim())
  }, [initialPackId, initialPackVersion, initialStickerId, block?.stickerMeta?.stickerId])

  useEffect(() => {
    if (typeof document === 'undefined') return
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== 'Escape') return
      if (localWorkshopContext !== undefined) return
      onClose()
    }
    document.addEventListener('keydown', onKeyDown)
    return () => { document.removeEventListener('keydown', onKeyDown) }
  }, [localWorkshopContext, onClose])

  useEffect(() => {
    const seq = ++requestSeqRef.current
    authorAbortRef.current?.abort()
    setDetail(undefined)
    setStatusMessage('')
    setErrorMessage('')
    setFavoriteState('idle')
    setSubBusy(false)
    setVisibilityBusy(false)
    setPortraitConfirmed(false)
    setManageOpen(false)
    setVisibilityResult(undefined)
    setAuthorDrawer(undefined)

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
        setEditPromptVisible(sanitized.creation_provenance?.public_recipe?.visible !== false)
        setEditPrompt(sanitized.creation_provenance?.public_recipe?.prompt ?? '')
        const items = sanitized.manifest?.items ?? []
        setSelectedStickerId(current => {
          if (current !== '' && items.some(item => item.sticker_id === current)) return current
          return sanitized.manifest?.cover_sticker_id || items[0]?.sticker_id || ''
        })
      }
    }).catch(() => {
      if (controller.signal.aborted || seq !== requestSeqRef.current) return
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
  }, [activePackId, activePackVersion])

  const matchesInitialTarget = activePackId === initialPackId && activePackVersion === initialPackVersion
  const activeBlock = matchesInitialTarget ? block : undefined
  const activeStickerSrc = matchesInitialTarget ? stickerSrc : undefined
  const activeDetail = !loading && detail !== undefined && detail.pack_id === activePackId ? detail : undefined
  const isFullMode = activeDetail?.visibility_outcome === 'full' && activeDetail.manifest !== undefined
  const isRevoked = activeDetail?.visibility_outcome === 'degraded_revoked'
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

  const previewUrl = useMemo(() => {
    if (isRevoked) return undefined
    if (selectedItem !== undefined) {
      return safeStickerUrl(selectedItem.preview_url)
        ?? safeStickerUrl(selectedItem.thumb_url)
        ?? safeStickerUrl(activeStickerSrc)
    }
    return safeStickerUrl(activeStickerSrc)
  }, [isRevoked, selectedItem, activeStickerSrc])

  const previewCaption = isRevoked
    ? ''
    : selectedItem?.caption?.trim()
      || activeBlock?.stickerMeta?.caption?.trim()
      || activeBlock?.fileName?.trim()
      || ''

  const previewIsAnimated = selectedItem?.is_animated
    ?? activeBlock?.stickerMeta?.isAnimated
    ?? (activeBlock?.mimeType.toLowerCase() === 'image/gif')

  const coverUrl = useMemo(() => {
    if (!isFullMode || activeDetail?.manifest === undefined) return undefined
    const coverItem = items.find(item => item.sticker_id === activeDetail.manifest?.cover_sticker_id) ?? items[0]
    return safeStickerUrl(coverItem?.thumb_url) ?? safeStickerUrl(coverItem?.preview_url)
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

  const handleVisibilitySubmit = async (targetVisibility: 'public' | 'private') => {
    if (!isFullMode || activeDetail === undefined || !activeDetail.is_author || visibilityBusy) return
    if (targetVisibility === 'public' && !portraitConfirmed) {
      setErrorMessage(tr('请先勾选肖像与版权授权确认声明'))
      return
    }
    const seq = requestSeqRef.current
    const targetPackId = activeDetail.pack_id
    const targetVersion = activeDetail.version?.trim() || '1.0.0'
    const submittedPromptVisible = editPromptVisible
    const submittedPrompt = editPrompt.trim()
    setVisibilityBusy(true)
    setErrorMessage('')
    setStatusMessage('')
    try {
      const res = await callArkme<StickerPackVisibilityUpdateResponse>('sticker-packs.visibility.update', {
        pack_id: targetPackId,
        target_version: targetVersion,
        target_visibility: targetVisibility,
        public_recipe_visible: submittedPromptVisible,
        ...(submittedPromptVisible ? { public_recipe_prompt: submittedPrompt } : {}),
        portrait_rights_confirmed: targetVisibility === 'public' ? portraitConfirmed : false,
      })
      arkmeStickerPackStore.notifySubscriptionsChanged()
      onVisibilityUpdated?.(res)
      if (!mountedRef.current || seq !== requestSeqRef.current) return
      setVisibilityResult(res)
      setDetail(current => {
        if (current === undefined || current.visibility_outcome !== 'full' || current.pack_id !== targetPackId) return current
        const nextVisibility: StickerPackVisibility | undefined = res.visibility === 'public'
          ? 'public'
          : res.visibility === 'private'
            ? 'private'
            : current.visibility
        const currentRecipe = current.creation_provenance?.public_recipe
        return sanitizeStickerPackDetailResponse({
          ...current,
          ...(nextVisibility === undefined ? {} : { visibility: nextVisibility }),
          ...(current.creation_provenance === undefined ? {} : {
            creation_provenance: {
              ...current.creation_provenance,
              ...(currentRecipe === undefined ? {} : {
                public_recipe: {
                  ...currentRecipe,
                  visible: submittedPromptVisible,
                  ...(submittedPromptVisible ? { prompt: submittedPrompt } : {}),
                },
              }),
            },
          }),
        })
      })
      if (res.review_status === 'rejected') {
        setErrorMessage(res.reject_reason || tr('上架审核未通过，请整改后重新提审'))
      } else if (res.review_status === 'pending_review') {
        setStatusMessage(tr('已提交上架审核，审核通过后将在表情包市场展示'))
      } else if (targetVisibility === 'private') {
        setStatusMessage(tr('已下架为私有套包'))
      } else {
        setStatusMessage(tr('已上架到表情包市场'))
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
          </div> : previewUrl !== undefined ? <img
            src={previewUrl}
            alt={previewCaption || tr('表情预览')}
            draggable={false}
            style={styles.previewImage}
            data-arkme-sticker-preview-image="true"
          /> : <div style={styles.noticeBanner}>{loading ? tr('正在加载表情详情…') : tr('暂无预览图片')}</div>}

          {previewCaption !== '' && <div style={styles.previewCaptionRow}>
            <span style={styles.previewCaption} data-arkme-sticker-preview-caption="true">{previewCaption}</span>
            {previewIsAnimated && <span style={styles.badge}>{tr('动图')}</span>}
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
          </div>}
        </div>

        {statusMessage !== '' && <div role="status" style={styles.noticeBanner}>{statusMessage}</div>}
        {errorMessage !== '' && <div role="alert" style={styles.errorBanner}>{errorMessage}</div>}

        {loading && <div role="status" style={styles.noticeBanner}>{tr('正在加载套包信息…')}</div>}

        {!loading && isFullMode && activeDetail !== undefined && activeDetail.manifest !== undefined && <>
          <div style={styles.packHeaderCard} data-arkme-sticker-pack-header="true">
            <div style={styles.packHeaderLeft}>
              {coverUrl !== undefined && <img src={coverUrl} alt="" style={styles.packCover} />}
              <div style={{ minWidth: 0 }}>
                <div style={styles.packName}>{activeDetail.manifest.name}</div>
                <div style={styles.packMeta}>
                  <span style={styles.badge}>{packModeLabel(activeDetail.manifest.pack_mode, items.length)}</span>
                  <span style={styles.accentBadge}>{tr('AI 创作')}</span>
                  {activeDetail.visibility === 'private' && <span style={styles.badge}>{tr('私有')}</span>}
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
            {...(activeDetail.author === undefined ? {} : { author: activeDetail.author })}
            {...(activeDetail.subscriber_count === undefined ? {} : { subscriberCount: activeDetail.subscriber_count })}
            onAuthorClick={handleAuthorClick}
            onDerivedParentClick={derived => {
              setActivePackId(derived.parent_id)
              setActivePackVersion(derived.parent_version)
              setSelectedStickerId('')
            }}
          />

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
                const thumb = safeStickerUrl(item.thumb_url) ?? safeStickerUrl(item.preview_url)
                const selected = item.sticker_id === selectedItem?.sticker_id
                return <button
                  key={item.sticker_id}
                  type="button"
                  style={{ ...styles.packCell, ...(selected ? styles.packCellSelected : {}) }}
                  data-arkme-sticker-grid-item={item.sticker_id}
                  aria-pressed={selected}
                  onClick={() => {
                    setSelectedStickerId(item.sticker_id)
                    setFavoriteState('idle')
                  }}
                >
                  {thumb !== undefined ? <img
                    src={thumb}
                    alt={item.caption || item.sticker_id}
                    draggable={false}
                    style={styles.packCellImg}
                  /> : <span style={styles.badge}>{item.sticker_id}</span>}
                  <span style={styles.packCellCaption}>{item.caption || item.sticker_id}</span>
                </button>
              })}
            </div>
          </div>

          {activeDetail.is_author && manageOpen && <div style={styles.authorPanel} data-arkme-sticker-author-visibility-panel="true">
            <strong style={{ fontSize: 13 }}>{tr('上架 / 下架管理')}</strong>
            <label style={styles.checkboxRow}>
              <input
                type="checkbox"
                checked={editPromptVisible}
                data-arkme-author-prompt-visible-toggle="true"
                onChange={event => { setEditPromptVisible(event.target.checked) }}
              />
              <span>{tr('公开展示创作提示词（关闭后他人仅看到风格标签与模型信息）')}</span>
            </label>
            {editPromptVisible && <textarea
              aria-label={tr('公开提示词')}
              rows={3}
              value={editPrompt}
              style={styles.input}
              onChange={event => { setEditPrompt(event.target.value) }}
            />}
            {activeDetail.visibility !== 'public' ? <>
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
                style={{ ...styles.primaryBtn, opacity: !portraitConfirmed || visibilityBusy ? 0.5 : 1 }}
                disabled={!portraitConfirmed || visibilityBusy}
                data-arkme-author-publish-btn="true"
                onClick={() => { void handleVisibilitySubmit('public') }}
              >{visibilityBusy ? tr('提交审核中…') : tr('提交审核并公开上架')}</button>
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
          </div>}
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
            onClick={() => { setManageOpen(value => !value) }}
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
