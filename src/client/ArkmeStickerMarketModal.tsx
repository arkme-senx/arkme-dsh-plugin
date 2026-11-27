import { useCallback, useEffect, useRef, useState, useSyncExternalStore, type CSSProperties } from 'react'
import { createPortal } from 'react-dom'
import {
  getStickerPackDraftReviewStatusLabel,
  sanitizeWorkshopLaunchPayload,
  type StickerPackAuthorListResponse,
  type StickerPackAuthorView,
  type StickerPackItem,
  type StickerPackMarketListResponse,
  type StickerPackSubscriptionItem,
  type StickerPackSubscriptionMutateResponse,
  type StickerPackSubscriptionsListResponse,
  type StickerPackSummary,
  type StickerWorkshopStarterContext,
} from '../sticker-pack-contract.js'
import { callArkme } from './api.js'
import { ArkmeCloseButton } from './ArkmeCloseButton.js'
import { ArkmeStickerDetailModal } from './ArkmeStickerDetailModal.js'
import { ArkmeStickerMedia } from './ArkmeStickerMedia.js'
import { ArkmeStickerWorkshopSheet } from './ArkmeStickerWorkshopSheet.js'
import { arkmeTheme } from './arkme-theme.js'
import { arkmeAuthStore } from './auth-store.js'
import { tr, useArkmeLocale } from './locale.js'
import { arkmeStickerPackStore, useArkmeStickerPackStore } from './sticker-pack-store.js'

export type StickerMarketTab = 'discover' | 'subscribed' | 'mine'

export const STICKER_MARKET_STYLE_TAGS = [
  '萌宠',
  '职场打工人',
  '软萌手绘',
  '3D 盲盒',
  '魔性简笔画',
  '像素风',
] as const

function safeThumbUrl(url: string | undefined): string | undefined {
  const value = typeof url === 'string' ? url.trim() : ''
  if (value === '') return undefined
  if (/^https?:\/\//iu.test(value) || value.startsWith('/arkme-self/')) return value
  return undefined
}

function packModeCountLabel(packMode: string | undefined, count: number): string {
  const n = Math.max(0, count)
  if (packMode === 'animated') return tr('动态 {v0} 个', { v0: String(n) })
  if (packMode === 'mixed') return tr('动静混排 {v0} 个', { v0: String(n) })
  return tr('静态 {v0} 个', { v0: String(n) })
}

function normalizeMarketSubscriptions(raw: unknown): StickerPackSubscriptionItem[] {
  if (raw === null || typeof raw !== 'object' || Array.isArray(raw)) return []
  const items = (raw as { items?: unknown }).items
  if (!Array.isArray(items)) return []
  const valid: StickerPackSubscriptionItem[] = []
  for (const entry of items) {
    if (entry === null || typeof entry !== 'object' || Array.isArray(entry)) continue
    const record = entry as Record<string, unknown>
    const packId = typeof record.pack_id === 'string' ? record.pack_id.trim() : ''
    const status = record.availability_status
    if (packId === '' || (status !== 'available' && status !== 'author_unpublished' && status !== 'revoked')) continue
    valid.push({
      pack_id: packId,
      ...(typeof record.pack_version === 'string' && record.pack_version.trim() !== ''
        ? { pack_version: record.pack_version.trim() }
        : {}),
      availability_status: status,
      ...(record.summary !== null && typeof record.summary === 'object'
        ? { summary: record.summary as StickerPackSummary }
        : {}),
      ...(status === 'revoked'
        ? {}
        : Array.isArray(record.stickers) ? { stickers: record.stickers as StickerPackItem[] } : {}),
    })
  }
  return valid
}

function resolvePackCoverUrl(pack: StickerPackSummary | undefined, stickers?: readonly StickerPackItem[]): string | undefined {
  return safeThumbUrl(pack?.cover_thumb_url)
    ?? safeThumbUrl(pack?.cover_preview_url)
    ?? safeThumbUrl(pack?.preview_thumbs?.[0]?.thumb_url)
    ?? safeThumbUrl(pack?.preview_thumbs?.[0]?.preview_url)
    ?? safeThumbUrl(stickers?.[0]?.thumb_url)
    ?? safeThumbUrl(stickers?.[0]?.preview_url)
}

const styles: Record<string, CSSProperties> = {
  backdrop: {
    position: 'fixed',
    inset: 0,
    zIndex: 1250,
    display: 'grid',
    placeItems: 'center',
    padding: 20,
    background: 'rgba(15, 18, 24, .5)',
  },
  dialog: {
    width: 'min(780px, 100%)',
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
    gap: 12,
    padding: '14px 18px',
    borderBottom: `1px solid ${arkmeTheme.borderSoft}`,
  },
  title: { margin: 0, fontSize: 16, fontWeight: 600, color: arkmeTheme.text },
  headerActions: { display: 'flex', alignItems: 'center', gap: 8 },
  createBtn: {
    padding: '7px 13px',
    borderRadius: 9,
    border: 0,
    background: arkmeTheme.primaryAction,
    color: arkmeTheme.onPrimaryAction,
    fontSize: 12.5,
    fontWeight: 600,
    cursor: 'pointer',
  },
  tabBar: {
    display: 'flex',
    alignItems: 'center',
    gap: 6,
    padding: '8px 18px',
    borderBottom: `1px solid ${arkmeTheme.borderSoft}`,
    background: arkmeTheme.layer1,
  },
  tabBtn: {
    padding: '6px 14px',
    borderRadius: 9,
    border: '1px solid transparent',
    background: 'transparent',
    color: arkmeTheme.secondary,
    fontSize: 13,
    fontWeight: 500,
    cursor: 'pointer',
  },
  tabBtnActive: {
    borderColor: arkmeTheme.accent,
    background: arkmeTheme.accentSoft,
    color: arkmeTheme.text,
    fontWeight: 600,
  },
  toolbar: {
    display: 'flex',
    flexDirection: 'column',
    gap: 8,
    padding: '10px 18px',
    borderBottom: `1px solid ${arkmeTheme.borderSoft}`,
    background: arkmeTheme.layer1,
  },
  toolbarRow: {
    display: 'flex',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 10,
    flexWrap: 'wrap',
  },
  filterGroup: { display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap' },
  pill: {
    padding: '5px 11px',
    borderRadius: 999,
    border: `1px solid ${arkmeTheme.borderSoft}`,
    background: 'transparent',
    color: arkmeTheme.secondary,
    fontSize: 12,
    cursor: 'pointer',
  },
  pillActive: {
    borderColor: arkmeTheme.accent,
    background: arkmeTheme.accentSoft,
    color: arkmeTheme.text,
    fontWeight: 600,
  },
  searchForm: { display: 'flex', alignItems: 'center', gap: 6, flex: '1 1 200px', maxWidth: 280 },
  searchInput: {
    flex: 1,
    minWidth: 0,
    padding: '6px 10px',
    borderRadius: 9,
    border: `1px solid ${arkmeTheme.borderSoft}`,
    background: arkmeTheme.base,
    color: arkmeTheme.text,
    font: 'inherit',
    fontSize: 12.5,
    outline: 'none',
  },
  searchBtn: {
    padding: '6px 10px',
    borderRadius: 9,
    border: `1px solid ${arkmeTheme.borderSoft}`,
    background: arkmeTheme.layer2,
    color: arkmeTheme.text,
    fontSize: 12,
    cursor: 'pointer',
  },
  body: {
    flex: 1,
    overflowY: 'auto',
    padding: '16px 18px',
    display: 'flex',
    flexDirection: 'column',
    gap: 14,
  },
  grid: {
    display: 'grid',
    gridTemplateColumns: 'repeat(auto-fill, minmax(310px, 1fr))',
    gap: 12,
  },
  card: {
    display: 'flex',
    flexDirection: 'column',
    gap: 10,
    padding: 12,
    borderRadius: 12,
    border: `1px solid ${arkmeTheme.borderSoft}`,
    background: arkmeTheme.layer1,
  },
  cardTop: {
    display: 'flex',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 10,
  },
  cardTitleBtn: {
    flex: 1,
    minWidth: 0,
    border: 0,
    padding: 0,
    background: 'transparent',
    color: arkmeTheme.text,
    textAlign: 'left',
    cursor: 'pointer',
    display: 'flex',
    alignItems: 'center',
    gap: 10,
  },
  coverWrap: {
    width: 44,
    height: 44,
    borderRadius: 10,
    overflow: 'hidden',
    background: arkmeTheme.subtle,
    display: 'grid',
    placeItems: 'center',
    flex: 'none',
  },
  coverImg: {
    width: 44,
    height: 44,
    objectFit: 'contain',
    display: 'block',
  },
  coverFallback: {
    fontSize: 15,
    fontWeight: 600,
    color: arkmeTheme.secondary,
  },
  cardTextCol: {
    flex: 1,
    minWidth: 0,
  },
  cardNameRow: {
    display: 'flex',
    alignItems: 'center',
    gap: 6,
    flexWrap: 'wrap',
  },
  cardName: {
    fontSize: 14,
    fontWeight: 600,
    overflow: 'hidden',
    textOverflow: 'ellipsis',
    whiteSpace: 'nowrap',
    maxWidth: '100%',
  },
  cardMeta: {
    marginTop: 3,
    fontSize: 11.5,
    color: arkmeTheme.tertiary,
    display: 'flex',
    alignItems: 'center',
    gap: 6,
    flexWrap: 'wrap',
  },
  badge: {
    padding: '1px 7px',
    borderRadius: 999,
    fontSize: 11,
    lineHeight: '16px',
    background: arkmeTheme.subtle,
    color: arkmeTheme.secondary,
    fontWeight: 500,
    flex: 'none',
  },
  badgePublic: {
    background: 'rgba(16, 185, 129, .14)',
    color: '#0f9f6e',
  },
  badgeDraft: {
    background: arkmeTheme.accentSoft,
    color: arkmeTheme.accent,
  },
  badgeWarn: {
    background: 'rgba(245, 158, 11, .14)',
    color: '#b45309',
  },
  badgeDanger: {
    background: 'rgba(229, 72, 77, .14)',
    color: arkmeTheme.danger,
  },
  thumbsRow: {
    display: 'grid',
    gridTemplateColumns: 'repeat(4, minmax(0, 1fr))',
    gap: 6,
    padding: 6,
    borderRadius: 10,
    background: arkmeTheme.subtle,
    border: 0,
    cursor: 'pointer',
  },
  thumbImg: {
    width: '100%',
    aspectRatio: '1 / 1',
    objectFit: 'contain',
    display: 'block',
  },
  thumbFallback: {
    width: '100%',
    aspectRatio: '1 / 1',
    display: 'grid',
    placeItems: 'center',
    fontSize: 11,
    color: arkmeTheme.tertiary,
  },
  subBtn: {
    flex: 'none',
    padding: '6px 11px',
    borderRadius: 8,
    border: 0,
    background: arkmeTheme.primaryAction,
    color: arkmeTheme.onPrimaryAction,
    fontSize: 12,
    fontWeight: 600,
    cursor: 'pointer',
  },
  subBtnAdded: {
    background: arkmeTheme.subtle,
    color: arkmeTheme.secondary,
    border: `1px solid ${arkmeTheme.borderSoft}`,
  },
  subscribedList: {
    display: 'flex',
    flexDirection: 'column',
    gap: 10,
  },
  subscribedRow: {
    display: 'flex',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 12,
    padding: '10px 12px',
    borderRadius: 12,
    border: `1px solid ${arkmeTheme.borderSoft}`,
    background: arkmeTheme.layer1,
    flexWrap: 'wrap',
  },
  subscribedActions: {
    display: 'flex',
    alignItems: 'center',
    gap: 6,
    flexWrap: 'wrap',
    flex: 'none',
  },
  smallBtn: {
    padding: '5px 10px',
    borderRadius: 8,
    border: `1px solid ${arkmeTheme.borderSoft}`,
    background: arkmeTheme.layer2,
    color: arkmeTheme.text,
    fontSize: 12,
    cursor: 'pointer',
  },
  smallDangerBtn: {
    padding: '5px 10px',
    borderRadius: 8,
    border: `1px solid ${arkmeTheme.borderSoft}`,
    background: 'transparent',
    color: arkmeTheme.danger,
    fontSize: 12,
    cursor: 'pointer',
  },
  stateText: {
    padding: '44px 16px',
    textAlign: 'center',
    fontSize: 13,
    color: arkmeTheme.tertiary,
    display: 'flex',
    flexDirection: 'column',
    alignItems: 'center',
    gap: 12,
  },
  emptyActions: {
    display: 'flex',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 8,
    flexWrap: 'wrap',
  },
  secondaryBtn: {
    padding: '7px 13px',
    borderRadius: 9,
    border: `1px solid ${arkmeTheme.borderSoft}`,
    background: arkmeTheme.layer1,
    color: arkmeTheme.text,
    fontSize: 12.5,
    fontWeight: 500,
    cursor: 'pointer',
  },
  loadMoreBtn: {
    alignSelf: 'center',
    padding: '7px 16px',
    borderRadius: 9,
    border: `1px solid ${arkmeTheme.borderSoft}`,
    background: arkmeTheme.layer1,
    color: arkmeTheme.text,
    fontSize: 12.5,
    cursor: 'pointer',
  },
}

export interface ArkmeStickerMarketModalProps {
  initialTab?: StickerMarketTab
  currentUserId?: number
  onClose: () => void
  onOpenAuthorProfile?: (author: StickerPackAuthorView) => void
  onLaunchWorkshop?: (context: StickerWorkshopStarterContext) => void
  onOpenInPicker?: (packId: string) => void
  onSubscriptionChanged?: () => void
}

export function ArkmeStickerMarketModal({
  initialTab = 'discover',
  currentUserId: propCurrentUserId,
  onClose,
  onOpenAuthorProfile,
  onLaunchWorkshop,
  onOpenInPicker,
  onSubscriptionChanged,
}: ArkmeStickerMarketModalProps) {
  useArkmeLocale()
  const authSnapshot = useSyncExternalStore(
    arkmeAuthStore.subscribe,
    arkmeAuthStore.getSnapshot,
    arkmeAuthStore.getSnapshot,
  )
  const stickerPackStoreSnap = useArkmeStickerPackStore()
  const effectiveUserId = propCurrentUserId
    ?? (authSnapshot.auth?.status === 'authenticated' ? authSnapshot.auth.userId : undefined)

  const [activeTab, setActiveTab] = useState<StickerMarketTab>(initialTab)

  // Discover tab state
  const [sort, setSort] = useState<'popular' | 'latest'>('popular')
  const [packMode, setPackMode] = useState<'all' | 'static' | 'animated'>('all')
  const [styleTag, setStyleTag] = useState('')
  const [queryInput, setQueryInput] = useState('')
  const [submittedQuery, setSubmittedQuery] = useState('')
  const [items, setItems] = useState<StickerPackSummary[]>([])
  const [nextCursor, setNextCursor] = useState<string | undefined>()
  const [hasMore, setHasMore] = useState(false)
  const [loading, setLoading] = useState(true)
  const [loadingMore, setLoadingMore] = useState(false)
  const [error, setError] = useState('')
  const [busyPackIds, setBusyPackIds] = useState<Set<string>>(() => new Set())

  // Subscribed tab state
  const [subscribedItems, setSubscribedItems] = useState<StickerPackSubscriptionItem[]>([])
  const [subscribedLoaded, setSubscribedLoaded] = useState(false)
  const [subscribedLoading, setSubscribedLoading] = useState(false)
  const [subscribedError, setSubscribedError] = useState('')
  const [reorderBusy, setReorderBusy] = useState(false)

  // My creations tab state
  const [myItems, setMyItems] = useState<StickerPackSummary[]>([])
  const [myLoaded, setMyLoaded] = useState(false)
  const [myLoading, setMyLoading] = useState(false)
  const [myLoadingMore, setMyLoadingMore] = useState(false)
  const [myNextCursor, setMyNextCursor] = useState<string | undefined>()
  const [myHasMore, setMyHasMore] = useState(false)
  const [myError, setMyError] = useState('')

  // Nested detail / workshop modals
  const [detailTarget, setDetailTarget] = useState<{ packId: string; packVersion?: string } | undefined>()
  const [localWorkshopContext, setLocalWorkshopContext] = useState<StickerWorkshopStarterContext>()

  const loadSeqRef = useRef(0)
  const loadAbortRef = useRef<AbortController>()
  const subSeqRef = useRef(0)
  const subAbortRef = useRef<AbortController>()
  const mySeqRef = useRef(0)
  const myAbortRef = useRef<AbortController>()
  const mountedRef = useRef(true)
  const accountGenRef = useRef(0)
  const inFlightSubWritesRef = useRef(0)
  const batchStartRevRef = useRef(0)
  const localCommitsDuringBatchRef = useRef(0)
  const batchNeedsReplayRef = useRef(false)
  const syncedSubRevRef = useRef(-1)
  const selfSubRevRef = useRef(-1)
  const activeTabRef = useRef<StickerMarketTab>(activeTab)
  activeTabRef.current = activeTab
  const prevEffectiveUserIdRef = useRef(effectiveUserId)
  const prevGlobalWorkshopOpenRef = useRef(stickerPackStoreSnap.workshopContext !== undefined)

  useEffect(() => {
    mountedRef.current = true
    return () => {
      mountedRef.current = false
      accountGenRef.current += 1
      loadAbortRef.current?.abort()
      subAbortRef.current?.abort()
      myAbortRef.current?.abort()
    }
  }, [])

  const loadDiscoverPage = useCallback(async (cursor?: string, append = false) => {
    loadAbortRef.current?.abort()
    const controller = new AbortController()
    loadAbortRef.current = controller
    const seq = ++loadSeqRef.current
    if (append) setLoadingMore(true)
    else setLoading(true)
    setError('')
    try {
      const page = await callArkme<StickerPackMarketListResponse>('sticker-packs.market.list', {
        sort,
        pack_mode: packMode,
        ...(styleTag === '' ? {} : { style_tag: styleTag }),
        ...(submittedQuery.trim() === '' ? {} : { query: submittedQuery.trim() }),
        ...(cursor ? { cursor } : {}),
        limit: 20,
      }, controller.signal)
      if (controller.signal.aborted || seq !== loadSeqRef.current) return
      const incoming = Array.isArray(page.items) ? page.items : []
      setItems(current => append ? [...current, ...incoming] : incoming)
      setNextCursor(page.next_cursor)
      setHasMore(page.has_more === true && Boolean(page.next_cursor))
    } catch (caught) {
      if (controller.signal.aborted || seq !== loadSeqRef.current) return
      setError(caught instanceof Error ? caught.message : tr('表情包市场加载失败，请重试'))
    } finally {
      if (!controller.signal.aborted && seq === loadSeqRef.current) {
        setLoading(false)
        setLoadingMore(false)
      }
    }
  }, [packMode, sort, styleTag, submittedQuery])

  const loadSubscribedList = useCallback(async (options?: { silent?: boolean }) => {
    const silent = options?.silent === true
    if (inFlightSubWritesRef.current > 0) {
      batchNeedsReplayRef.current = true
      return
    }
    subAbortRef.current?.abort()
    const controller = new AbortController()
    subAbortRef.current = controller
    const seq = ++subSeqRef.current
    const observedRev = arkmeStickerPackStore.getSnapshot().subscriptionsRevision
    if (!silent) {
      setSubscribedLoading(true)
      setSubscribedError('')
    }
    try {
      const result = await callArkme<StickerPackSubscriptionsListResponse>(
        'sticker-packs.subscriptions.list',
        undefined,
        controller.signal,
      )
      if (controller.signal.aborted || seq !== subSeqRef.current) return
      const normalized = normalizeMarketSubscriptions(result)
      // In silent prefetch, only mark loaded when the response matches the subscriptions shape.
      const hasValidShape = result !== null
        && typeof result === 'object'
        && Array.isArray(result.items)
        && (result.items.length === 0 || normalized.length > 0)
      if (!silent || hasValidShape) {
        syncedSubRevRef.current = Math.max(syncedSubRevRef.current, observedRev)
        setSubscribedItems(normalized)
        setSubscribedLoaded(true)
        setSubscribedError('')
      }
    } catch (caught) {
      if (controller.signal.aborted || seq !== subSeqRef.current) return
      if (!silent) {
        setSubscribedError(caught instanceof Error ? caught.message : tr('已添加表情包加载失败，请重试'))
      }
    } finally {
      if (!controller.signal.aborted && seq === subSeqRef.current) {
        setSubscribedLoading(false)
      }
    }
  }, [])

  const loadMyPacks = useCallback(async (cursor?: string, append = false, options?: { silent?: boolean }) => {
    const silent = options?.silent === true
    if (effectiveUserId === undefined || !Number.isSafeInteger(effectiveUserId) || effectiveUserId <= 0) {
      setMyItems([])
      setMyLoaded(false)
      setMyHasMore(false)
      setMyNextCursor(undefined)
      setMyLoading(false)
      setMyLoadingMore(false)
      return
    }
    myAbortRef.current?.abort()
    const controller = new AbortController()
    myAbortRef.current = controller
    const seq = ++mySeqRef.current
    if (!silent) {
      if (append) setMyLoadingMore(true)
      else setMyLoading(true)
      setMyError('')
    }
    try {
      const page = await callArkme<StickerPackAuthorListResponse>('sticker-packs.author.list', {
        author_user_id: effectiveUserId,
        ...(cursor ? { cursor } : {}),
        limit: 20,
      }, controller.signal)
      if (controller.signal.aborted || seq !== mySeqRef.current) return
      const incoming = Array.isArray(page.items) ? page.items : []
      setMyItems(current => append ? [...current, ...incoming] : incoming)
      setMyNextCursor(page.next_cursor)
      setMyHasMore(page.has_more === true && Boolean(page.next_cursor))
      setMyLoaded(true)
      setMyError('')
    } catch (caught) {
      if (controller.signal.aborted || seq !== mySeqRef.current) return
      if (!silent) {
        setMyError(caught instanceof Error ? caught.message : tr('我的创作加载失败，请重试'))
      }
    } finally {
      if (!controller.signal.aborted && seq === mySeqRef.current) {
        setMyLoading(false)
        setMyLoadingMore(false)
      }
    }
  }, [effectiveUserId])

  useEffect(() => {
    void loadDiscoverPage(undefined, false)
  }, [loadDiscoverPage])

  // Reset account-scoped state if the authenticated user changes while the modal is open.
  useEffect(() => {
    if (prevEffectiveUserIdRef.current === effectiveUserId) return
    prevEffectiveUserIdRef.current = effectiveUserId
    accountGenRef.current += 1
    inFlightSubWritesRef.current = 0
    batchStartRevRef.current = 0
    localCommitsDuringBatchRef.current = 0
    batchNeedsReplayRef.current = false
    syncedSubRevRef.current = -1
    selfSubRevRef.current = -1
    subAbortRef.current?.abort()
    myAbortRef.current?.abort()
    subSeqRef.current += 1
    mySeqRef.current += 1
    setSubscribedItems([])
    setSubscribedLoaded(false)
    setSubscribedLoading(false)
    setSubscribedError('')
    setBusyPackIds(new Set())
    setReorderBusy(false)
    setMyItems([])
    setMyLoaded(false)
    setMyLoading(false)
    setMyLoadingMore(false)
    setMyNextCursor(undefined)
    setMyHasMore(false)
    setMyError('')
    setDetailTarget(undefined)
    setLocalWorkshopContext(undefined)
  }, [effectiveUserId])

  // Warm subscribed & author counts on mount (or account switch); foreground if already on that tab.
  useEffect(() => {
    void loadSubscribedList({ silent: activeTabRef.current !== 'subscribed' })
  }, [loadSubscribedList, effectiveUserId])

  useEffect(() => {
    void loadMyPacks(undefined, false, { silent: activeTabRef.current !== 'mine' })
  }, [loadMyPacks])

  const selectTab = (nextTab: StickerMarketTab) => {
    setActiveTab(nextTab)
    if (nextTab === 'subscribed' && !subscribedLoaded && !subscribedLoading) {
      void loadSubscribedList({ silent: false })
    } else if (nextTab === 'mine' && !myLoaded && !myLoading && effectiveUserId !== undefined) {
      void loadMyPacks(undefined, false, { silent: false })
    }
  }

  // Sync when subscriptions or author packs change globally.
  useEffect(() => {
    if (
      stickerPackStoreSnap.subscriptionsRevision > 0
      && stickerPackStoreSnap.subscriptionsRevision !== selfSubRevRef.current
      && stickerPackStoreSnap.subscriptionsRevision > syncedSubRevRef.current
      && inFlightSubWritesRef.current === 0
    ) {
      void loadSubscribedList({ silent: activeTabRef.current !== 'subscribed' })
    }
  }, [stickerPackStoreSnap.subscriptionsRevision, loadSubscribedList])

  useEffect(() => {
    if (stickerPackStoreSnap.authorPacksRevision > 0 && effectiveUserId !== undefined) {
      void loadMyPacks(undefined, false, { silent: activeTabRef.current !== 'mine' })
    }
  }, [stickerPackStoreSnap.authorPacksRevision, effectiveUserId, loadMyPacks])

  // Refresh author packs when a global workshop sheet closes.
  useEffect(() => {
    const isOpen = stickerPackStoreSnap.workshopContext !== undefined
    if (prevGlobalWorkshopOpenRef.current && !isOpen && effectiveUserId !== undefined) {
      void loadMyPacks(undefined, false, { silent: activeTabRef.current !== 'mine' })
    }
    prevGlobalWorkshopOpenRef.current = isOpen
  }, [stickerPackStoreSnap.workshopContext, effectiveUserId, loadMyPacks])

  useEffect(() => {
    if (typeof document === 'undefined') return
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== 'Escape') return
      if (detailTarget !== undefined || localWorkshopContext !== undefined) return
      onClose()
    }
    document.addEventListener('keydown', onKeyDown)
    return () => { document.removeEventListener('keydown', onKeyDown) }
  }, [detailTarget, localWorkshopContext, onClose])

  const toggleSubscribe = async (pack: StickerPackSummary) => {
    if (busyPackIds.has(pack.pack_id)) return
    const writeGen = accountGenRef.current
    setBusyPackIds(current => new Set(current).add(pack.pack_id))
    setError('')
    try {
      const res = await callArkme<StickerPackSubscriptionMutateResponse>('sticker-packs.subscriptions.mutate', {
        action: pack.is_subscribed ? 'remove' : 'add',
        pack_id: pack.pack_id,
      })
      if (mountedRef.current && writeGen === accountGenRef.current) {
        setItems(current => current.map(item => item.pack_id === pack.pack_id
          ? { ...item, is_subscribed: res.is_subscribed, subscriber_count: res.subscriber_count }
          : item))
      }
      arkmeStickerPackStore.notifySubscriptionsChanged()
      onSubscriptionChanged?.()
    } catch (caught) {
      if (mountedRef.current && writeGen === accountGenRef.current) {
        setError(caught instanceof Error ? caught.message : tr('添加表情包失败，请重试'))
      }
    } finally {
      if (mountedRef.current && writeGen === accountGenRef.current) {
        setBusyPackIds(current => {
          const next = new Set(current)
          next.delete(pack.pack_id)
          return next
        })
      }
    }
  }

  const removeSubscribed = async (packId: string) => {
    if (busyPackIds.has(packId) || reorderBusy) return
    const writeGen = accountGenRef.current
    if (inFlightSubWritesRef.current === 0) {
      batchStartRevRef.current = arkmeStickerPackStore.getSnapshot().subscriptionsRevision
      localCommitsDuringBatchRef.current = 0
      batchNeedsReplayRef.current = syncedSubRevRef.current < batchStartRevRef.current
    }
    inFlightSubWritesRef.current += 1
    subAbortRef.current?.abort()
    subSeqRef.current += 1
    setSubscribedLoading(false)
    setBusyPackIds(current => new Set(current).add(packId))
    setSubscribedError('')
    try {
      const res = await callArkme<StickerPackSubscriptionMutateResponse>('sticker-packs.subscriptions.mutate', {
        action: 'remove',
        pack_id: packId,
      })
      // Always broadcast committed server mutations so other views stay consistent.
      const stillActive = mountedRef.current && writeGen === accountGenRef.current
      if (stillActive) {
        subAbortRef.current?.abort()
        subSeqRef.current += 1
        setSubscribedLoading(false)
        setSubscribedItems(current => current.filter(item => item.pack_id !== packId))
        setItems(current => current.map(item => item.pack_id === packId
          ? { ...item, is_subscribed: res.is_subscribed, subscriber_count: res.subscriber_count }
          : item))
      }
      arkmeStickerPackStore.notifySubscriptionsChanged()
      if (stillActive) {
        localCommitsDuringBatchRef.current += 1
        const nextRev = arkmeStickerPackStore.getSnapshot().subscriptionsRevision
        selfSubRevRef.current = nextRev
        const expectedRev = batchStartRevRef.current + localCommitsDuringBatchRef.current
        if (!batchNeedsReplayRef.current && nextRev === expectedRev) {
          syncedSubRevRef.current = nextRev
        } else {
          batchNeedsReplayRef.current = true
        }
      }
      onSubscriptionChanged?.()
    } catch (caught) {
      if (mountedRef.current && writeGen === accountGenRef.current) {
        setSubscribedError(caught instanceof Error ? caught.message : tr('移除表情包失败，请重试'))
      }
    } finally {
      if (writeGen === accountGenRef.current) {
        inFlightSubWritesRef.current = Math.max(0, inFlightSubWritesRef.current - 1)
      }
      if (mountedRef.current && writeGen === accountGenRef.current) {
        setBusyPackIds(current => {
          const next = new Set(current)
          next.delete(packId)
          return next
        })
        const currentRev = arkmeStickerPackStore.getSnapshot().subscriptionsRevision
        if (
          inFlightSubWritesRef.current === 0
          && (batchNeedsReplayRef.current || syncedSubRevRef.current < currentRev)
        ) {
          batchNeedsReplayRef.current = false
          void loadSubscribedList({ silent: true })
        }
      }
    }
  }

  const moveSubscribed = async (index: number, delta: -1 | 1) => {
    const targetIndex = index + delta
    if (reorderBusy || inFlightSubWritesRef.current > 0 || busyPackIds.size > 0 || targetIndex < 0 || targetIndex >= subscribedItems.length) return
    const nextList = [...subscribedItems]
    const [moved] = nextList.splice(index, 1)
    if (moved === undefined) return
    nextList.splice(targetIndex, 0, moved)
    const orderedPackIds = nextList.map(item => item.pack_id)
    const writeGen = accountGenRef.current
    batchStartRevRef.current = arkmeStickerPackStore.getSnapshot().subscriptionsRevision
    localCommitsDuringBatchRef.current = 0
    batchNeedsReplayRef.current = syncedSubRevRef.current < batchStartRevRef.current
    inFlightSubWritesRef.current += 1
    subAbortRef.current?.abort()
    subSeqRef.current += 1
    setSubscribedLoading(false)
    setReorderBusy(true)
    setSubscribedError('')
    try {
      await callArkme<StickerPackSubscriptionMutateResponse>('sticker-packs.subscriptions.mutate', {
        action: 'reorder',
        ordered_pack_ids: orderedPackIds,
      })
      const stillActive = mountedRef.current && writeGen === accountGenRef.current
      if (stillActive) {
        subAbortRef.current?.abort()
        subSeqRef.current += 1
        setSubscribedLoading(false)
        setSubscribedItems(nextList)
      }
      arkmeStickerPackStore.notifySubscriptionsChanged()
      if (stillActive) {
        localCommitsDuringBatchRef.current += 1
        const nextRev = arkmeStickerPackStore.getSnapshot().subscriptionsRevision
        selfSubRevRef.current = nextRev
        const expectedRev = batchStartRevRef.current + localCommitsDuringBatchRef.current
        if (!batchNeedsReplayRef.current && nextRev === expectedRev) {
          syncedSubRevRef.current = nextRev
        } else {
          batchNeedsReplayRef.current = true
        }
      }
      onSubscriptionChanged?.()
    } catch (caught) {
      if (mountedRef.current && writeGen === accountGenRef.current) {
        setSubscribedError(caught instanceof Error ? caught.message : tr('调整排序失败，请重试'))
      }
    } finally {
      if (writeGen === accountGenRef.current) {
        inFlightSubWritesRef.current = Math.max(0, inFlightSubWritesRef.current - 1)
      }
      if (mountedRef.current && writeGen === accountGenRef.current) {
        setReorderBusy(false)
        const currentRev = arkmeStickerPackStore.getSnapshot().subscriptionsRevision
        if (
          inFlightSubWritesRef.current === 0
          && (batchNeedsReplayRef.current || syncedSubRevRef.current < currentRev)
        ) {
          batchNeedsReplayRef.current = false
          void loadSubscribedList({ silent: true })
        }
      }
    }
  }

  const launchScratchWorkshop = () => {
    const context = sanitizeWorkshopLaunchPayload(undefined)
    if (onLaunchWorkshop !== undefined) {
      onLaunchWorkshop(context)
      return
    }
    setLocalWorkshopContext(context)
  }

  const subscribedTabLabel = subscribedLoaded
    ? tr('已添加 ({v0})', { v0: String(subscribedItems.length) })
    : tr('已添加')
  const mineTabLabel = myLoaded
    ? tr('我的创作 ({v0})', { v0: String(myItems.length) })
    : tr('我的创作')

  const content = <div
    style={styles.backdrop}
    data-arkme-sticker-market-backdrop="true"
    onMouseDown={event => {
      if (event.target === event.currentTarget) onClose()
    }}
  >
    <section
      role="dialog"
      aria-modal="true"
      aria-label={tr('表情包市场')}
      style={styles.dialog}
      data-arkme-sticker-market-modal="true"
    >
      <header style={styles.header}>
        <h2 style={styles.title}>{tr('表情包市场')}</h2>
        <div style={styles.headerActions}>
          <button
            type="button"
            style={styles.createBtn}
            data-arkme-market-make-mine="true"
            onClick={launchScratchWorkshop}
          >{tr('✨ 我也要做表情包')}</button>
          <ArkmeCloseButton type="button" aria-label={tr('关闭表情包市场')} onClick={onClose} />
        </div>
      </header>

      <div style={styles.tabBar} role="tablist" aria-label={tr('表情包市场导航')}>
        <button
          type="button"
          role="tab"
          aria-selected={activeTab === 'discover'}
          data-arkme-market-tab="discover"
          style={{ ...styles.tabBtn, ...(activeTab === 'discover' ? styles.tabBtnActive : {}) }}
          onClick={() => { selectTab('discover') }}
        >{tr('发现市场')}</button>
        <button
          type="button"
          role="tab"
          aria-selected={activeTab === 'subscribed'}
          data-arkme-market-tab="subscribed"
          style={{ ...styles.tabBtn, ...(activeTab === 'subscribed' ? styles.tabBtnActive : {}) }}
          onClick={() => { selectTab('subscribed') }}
        >{subscribedTabLabel}</button>
        <button
          type="button"
          role="tab"
          aria-selected={activeTab === 'mine'}
          data-arkme-market-tab="mine"
          style={{ ...styles.tabBtn, ...(activeTab === 'mine' ? styles.tabBtnActive : {}) }}
          onClick={() => { selectTab('mine') }}
        >{mineTabLabel}</button>
      </div>

      {activeTab === 'discover' && <div style={styles.toolbar}>
        <div style={styles.toolbarRow}>
          <div style={styles.filterGroup} role="group" aria-label={tr('排序与类型筛选')}>
            <button
              type="button"
              style={{ ...styles.pill, ...(sort === 'popular' ? styles.pillActive : {}) }}
              aria-pressed={sort === 'popular'}
              data-arkme-market-sort="popular"
              onClick={() => { setSort('popular') }}
            >{tr('热门')}</button>
            <button
              type="button"
              style={{ ...styles.pill, ...(sort === 'latest' ? styles.pillActive : {}) }}
              aria-pressed={sort === 'latest'}
              data-arkme-market-sort="latest"
              onClick={() => { setSort('latest') }}
            >{tr('最新')}</button>
            <span aria-hidden style={{ color: arkmeTheme.borderSoft }}>|</span>
            {(['all', 'static', 'animated'] as const).map(mode => <button
              key={mode}
              type="button"
              style={{ ...styles.pill, ...(packMode === mode ? styles.pillActive : {}) }}
              aria-pressed={packMode === mode}
              data-arkme-market-mode={mode}
              onClick={() => { setPackMode(mode) }}
            >{mode === 'all' ? tr('全部') : mode === 'static' ? tr('静态') : tr('动态')}</button>)}
          </div>

          <form
            style={styles.searchForm}
            onSubmit={event => {
              event.preventDefault()
              setSubmittedQuery(queryInput.trim())
            }}
          >
            <input
              type="search"
              aria-label={tr('搜索表情包')}
              placeholder={tr('搜索名称、风格或关键词')}
              value={queryInput}
              style={styles.searchInput}
              data-arkme-market-search="true"
              onChange={event => { setQueryInput(event.target.value) }}
            />
            <button type="submit" style={styles.searchBtn}>{tr('搜索')}</button>
          </form>
        </div>

        <div style={styles.filterGroup} role="group" aria-label={tr('风格标签筛选')}>
          <button
            type="button"
            style={{ ...styles.pill, ...(styleTag === '' ? styles.pillActive : {}) }}
            aria-pressed={styleTag === ''}
            data-arkme-market-style-tag="all"
            onClick={() => { setStyleTag('') }}
          >{tr('全部风格')}</button>
          {STICKER_MARKET_STYLE_TAGS.map(tag => <button
            key={tag}
            type="button"
            style={{ ...styles.pill, ...(styleTag === tag ? styles.pillActive : {}) }}
            aria-pressed={styleTag === tag}
            data-arkme-market-style-tag={tag}
            onClick={() => { setStyleTag(current => current === tag ? '' : tag) }}
          >{tr(tag)}</button>)}
        </div>
      </div>}

      <div style={styles.body}>
        {activeTab === 'discover' && <>
          {error !== '' && <div role="alert" style={{ ...styles.stateText, padding: '12px', color: arkmeTheme.danger }}>{error}</div>}
          {loading && items.length === 0 ? <div role="status" style={styles.stateText}>{tr('正在加载表情包市场…')}</div>
            : !loading && items.length === 0 ? <div style={styles.stateText} data-arkme-market-discover-empty="true">
              <div>{tr('暂无匹配的公开表情包')}</div>
              <button
                type="button"
                style={styles.createBtn}
                data-arkme-market-empty-create="true"
                onClick={launchScratchWorkshop}
              >{tr('✨ 做一套')}</button>
            </div>
              : <div style={styles.grid} data-arkme-sticker-market-grid="true">
                {items.map(pack => {
                  const busy = busyPackIds.has(pack.pack_id)
                  const thumbs = (pack.preview_thumbs ?? []).slice(0, 4)
                  return <article key={pack.pack_id} style={styles.card} data-arkme-sticker-market-card={pack.pack_id}>
                    <div style={styles.cardTop}>
                      <button
                        type="button"
                        style={styles.cardTitleBtn}
                        onClick={() => { setDetailTarget({ packId: pack.pack_id }) }}
                      >
                        <div style={styles.cardTextCol}>
                          <div style={styles.cardName}>{pack.name}</div>
                          <div style={styles.cardMeta}>
                            <span>{pack.author?.nickname || tr('创作者')}</span>
                            <span>·</span>
                            <span>{pack.pack_mode === 'animated' ? tr('动态') : pack.pack_mode === 'mixed' ? tr('混排') : tr('静态')}</span>
                            <span>·</span>
                            <span>{tr('{v0} 人添加', { v0: String(pack.subscriber_count) })}</span>
                          </div>
                        </div>
                      </button>
                      <button
                        type="button"
                        style={{ ...styles.subBtn, ...(pack.is_subscribed ? styles.subBtnAdded : {}) }}
                        disabled={busy}
                        data-arkme-market-subscribe={pack.pack_id}
                        onClick={() => { void toggleSubscribe(pack) }}
                      >{busy ? tr('处理中…') : pack.is_subscribed ? tr('已添加') : tr('添加整套')}</button>
                    </div>

                    <button
                      type="button"
                      style={styles.thumbsRow}
                      aria-label={tr('查看 {v0} 详情', { v0: pack.name })}
                      onClick={() => { setDetailTarget({ packId: pack.pack_id }) }}
                    >
                      {thumbs.length > 0 ? thumbs.map(thumb => <ArkmeStickerMedia
                        key={thumb.sticker_id}
                        isAnimated={thumb.is_animated}
                        thumbUrl={safeThumbUrl(thumb.thumb_url)}
                        previewUrl={safeThumbUrl(thumb.preview_url)}
                        playAnimation={false}
                        animateOnHover
                        showAnimatedBadge
                        alt={thumb.caption || thumb.sticker_id}
                        style={{ width: '100%', aspectRatio: '1 / 1' }}
                        imgStyle={styles.thumbImg}
                        imgDataAttrs={{ 'data-arkme-market-thumb-id': thumb.sticker_id }}
                        fallback={<span style={styles.thumbFallback}>{thumb.caption || thumb.sticker_id}</span>}
                      />) : <span style={{ gridColumn: '1 / -1', ...styles.thumbFallback }}>{tr('暂无缩略图')}</span>}
                    </button>
                  </article>
                })}
              </div>}

          {hasMore && <button
            type="button"
            style={styles.loadMoreBtn}
            disabled={loadingMore}
            onClick={() => { void loadDiscoverPage(nextCursor, true) }}
          >{loadingMore ? tr('加载中…') : tr('加载更多')}</button>}
        </>}

        {activeTab === 'subscribed' && <>
          {subscribedError !== '' && <div role="alert" style={{ ...styles.stateText, padding: '12px', color: arkmeTheme.danger }}>
            <div>{subscribedError}</div>
            <button type="button" style={styles.secondaryBtn} onClick={() => { void loadSubscribedList({ silent: false }) }}>{tr('重试')}</button>
          </div>}
          {subscribedLoading && subscribedItems.length === 0 ? <div role="status" style={styles.stateText}>{tr('正在加载已添加的表情包…')}</div>
            : !subscribedLoading && subscribedItems.length === 0 && subscribedError === '' ? <div style={styles.stateText} data-arkme-subscribed-empty="true">
              <div>{tr('还没有添加任何表情包，去市场逛逛或亲手做一套吧')}</div>
              <div style={styles.emptyActions}>
                <button
                  type="button"
                  style={styles.secondaryBtn}
                  data-arkme-subscribed-goto-discover="true"
                  onClick={() => { setActiveTab('discover') }}
                >{tr('去发现市场')}</button>
                <button
                  type="button"
                  style={styles.createBtn}
                  data-arkme-subscribed-create="true"
                  onClick={launchScratchWorkshop}
                >{tr('✨ 做一套')}</button>
              </div>
            </div>
              : <div style={styles.subscribedList} data-arkme-subscribed-list="true">
                {subscribedItems.map((item, index) => {
                  const busy = busyPackIds.has(item.pack_id) || reorderBusy
                  const packName = item.summary?.name || item.pack_id
                  const isRevoked = item.availability_status === 'revoked'
                  const isUnpublished = item.availability_status === 'author_unpublished'
                  const coverUrl = isRevoked ? undefined : resolvePackCoverUrl(item.summary, item.stickers)
                  const count = item.summary?.sticker_count ?? item.stickers?.length ?? 0
                  const initial = [...packName][0] || '表'
                  return <article
                    key={item.pack_id}
                    style={styles.subscribedRow}
                    data-arkme-subscribed-pack={item.pack_id}
                    data-availability-status={item.availability_status}
                  >
                    <button
                      type="button"
                      style={styles.cardTitleBtn}
                      onClick={() => {
                        setDetailTarget({
                          packId: item.pack_id,
                          ...(item.pack_version ? { packVersion: item.pack_version } : {}),
                        })
                      }}
                    >
                      <div style={styles.coverWrap}>
                        {coverUrl !== undefined
                          ? <ArkmeStickerMedia
                            isAnimated={item.summary?.pack_mode === 'animated'}
                            thumbUrl={coverUrl}
                            previewUrl={safeThumbUrl(item.summary?.cover_preview_url) ?? coverUrl}
                            playAnimation={false}
                            animateOnHover={!isUnpublished && !isRevoked}
                            alt={packName}
                            imgStyle={styles.coverImg}
                            fallback={<span style={styles.coverFallback}>{isRevoked ? '!' : initial}</span>}
                          />
                          : <span style={styles.coverFallback}>{isRevoked ? '!' : initial}</span>}
                      </div>
                      <div style={styles.cardTextCol}>
                        <div style={styles.cardNameRow}>
                          <span style={styles.cardName}>{packName}</span>
                          <span style={styles.badge}>{packModeCountLabel(item.summary?.pack_mode, count)}</span>
                          {isUnpublished && <span
                            style={{ ...styles.badge, ...styles.badgeWarn }}
                            data-arkme-subscribed-status="author_unpublished"
                          >{tr('作者已下架')}</span>}
                          {isRevoked && <span
                            style={{ ...styles.badge, ...styles.badgeDanger }}
                            data-arkme-subscribed-status="revoked"
                          >{tr('已违规下线')}</span>}
                        </div>
                        {item.summary?.author?.nickname && <div style={styles.cardMeta}>
                          <span>{item.summary.author.nickname}</span>
                        </div>}
                      </div>
                    </button>

                    <div style={styles.subscribedActions}>
                      <button
                        type="button"
                        style={{ ...styles.smallBtn, opacity: index === 0 || busy || busyPackIds.size > 0 ? 0.45 : 1 }}
                        disabled={index === 0 || busy || busyPackIds.size > 0}
                        aria-label={tr('上移 {v0}', { v0: packName })}
                        data-arkme-subscribed-move-up={item.pack_id}
                        onClick={() => { void moveSubscribed(index, -1) }}
                      >{tr('上移')}</button>
                      <button
                        type="button"
                        style={{ ...styles.smallBtn, opacity: index === subscribedItems.length - 1 || busy || busyPackIds.size > 0 ? 0.45 : 1 }}
                        disabled={index === subscribedItems.length - 1 || busy || busyPackIds.size > 0}
                        aria-label={tr('下移 {v0}', { v0: packName })}
                        data-arkme-subscribed-move-down={item.pack_id}
                        onClick={() => { void moveSubscribed(index, 1) }}
                      >{tr('下移')}</button>
                      <button
                        type="button"
                        style={styles.smallBtn}
                        data-arkme-subscribed-detail={item.pack_id}
                        onClick={() => {
                          setDetailTarget({
                            packId: item.pack_id,
                            ...(item.pack_version ? { packVersion: item.pack_version } : {}),
                          })
                        }}
                      >{tr('查看详情')}</button>
                      <button
                        type="button"
                        style={{ ...styles.smallDangerBtn, opacity: busy ? 0.45 : 1 }}
                        disabled={busy}
                        data-arkme-subscribed-remove={item.pack_id}
                        onClick={() => { void removeSubscribed(item.pack_id) }}
                      >{tr('移除')}</button>
                    </div>
                  </article>
                })}
              </div>}
        </>}

        {activeTab === 'mine' && <>
          {myError !== '' && <div role="alert" style={{ ...styles.stateText, padding: '12px', color: arkmeTheme.danger }}>
            <div>{myError}</div>
            <button type="button" style={styles.secondaryBtn} onClick={() => { void loadMyPacks(undefined, false, { silent: false }) }}>{tr('重试')}</button>
          </div>}
          {effectiveUserId === undefined ? <div style={styles.stateText} data-arkme-my-packs-unauthenticated="true">
            <div>{tr('请先登录后查看你的表情包创作')}</div>
          </div>
            : myLoading && myItems.length === 0 ? <div role="status" style={styles.stateText}>{tr('正在加载我的创作…')}</div>
              : !myLoading && myItems.length === 0 && myError === '' ? <div style={styles.stateText} data-arkme-my-packs-empty="true">
                <div>{tr('还没有创作过表情包，快让 Arko 帮你生成第一套吧')}</div>
                <button
                  type="button"
                  style={styles.createBtn}
                  data-arkme-my-packs-empty-create="true"
                  onClick={launchScratchWorkshop}
                >{tr('✨ 创作第一套表情包')}</button>
              </div>
                : <div style={styles.grid} data-arkme-my-packs-grid="true">
                  {myItems.map(pack => {
                    const thumbs = (pack.preview_thumbs ?? []).slice(0, 4)
                    const coverUrl = resolvePackCoverUrl(pack)
                    const initial = [...pack.name][0] || '表'
                    const isPublic = pack.visibility === 'public'
                    const draftVersion = pack.draft_version?.trim() || ''
                    const draftStatusLabel = draftVersion !== '' && pack.draft_review_status
                      ? getStickerPackDraftReviewStatusLabel(pack.draft_review_status)
                      : ''
                    return <article
                      key={pack.pack_id}
                      style={styles.card}
                      data-arkme-my-pack={pack.pack_id}
                    >
                      <div style={styles.cardTop}>
                        <button
                          type="button"
                          style={styles.cardTitleBtn}
                          data-arkme-my-pack-open={pack.pack_id}
                          onClick={() => { setDetailTarget({ packId: pack.pack_id }) }}
                        >
                          <div style={styles.coverWrap}>
                            {coverUrl !== undefined
                              ? <ArkmeStickerMedia
                                isAnimated={pack.pack_mode === 'animated'}
                                thumbUrl={coverUrl}
                                previewUrl={safeThumbUrl(pack.cover_preview_url) ?? coverUrl}
                                playAnimation={false}
                                animateOnHover
                                alt={pack.name}
                                imgStyle={styles.coverImg}
                                fallback={<span style={styles.coverFallback}>{initial}</span>}
                              />
                              : <span style={styles.coverFallback}>{initial}</span>}
                          </div>
                          <div style={styles.cardTextCol}>
                            <div style={styles.cardNameRow}>
                              <span style={styles.cardName}>{pack.name}</span>
                            </div>
                            <div style={styles.cardMeta}>
                              <span style={styles.badge}>{packModeCountLabel(pack.pack_mode, pack.sticker_count)}</span>
                              <span
                                style={{ ...styles.badge, ...(isPublic ? styles.badgePublic : {}) }}
                                data-arkme-my-pack-visibility={isPublic ? 'public' : 'private'}
                              >{isPublic ? tr('已公开') : tr('私有')}</span>
                              {draftVersion !== '' && <span
                                style={{ ...styles.badge, ...styles.badgeDraft }}
                                data-arkme-my-pack-draft={draftVersion}
                              >{draftStatusLabel !== ''
                                ? tr('草稿 v{v0} · {v1}', { v0: draftVersion, v1: draftStatusLabel })
                                : tr('草稿 v{v0}', { v0: draftVersion })}</span>}
                            </div>
                          </div>
                        </button>
                      </div>

                      <button
                        type="button"
                        style={styles.thumbsRow}
                        aria-label={tr('管理 {v0}', { v0: pack.name })}
                        onClick={() => { setDetailTarget({ packId: pack.pack_id }) }}
                      >
                        {thumbs.length > 0 ? thumbs.map(thumb => <ArkmeStickerMedia
                          key={thumb.sticker_id}
                          isAnimated={thumb.is_animated}
                          thumbUrl={safeThumbUrl(thumb.thumb_url)}
                          previewUrl={safeThumbUrl(thumb.preview_url)}
                          playAnimation={false}
                          animateOnHover
                          showAnimatedBadge
                          alt={thumb.caption || thumb.sticker_id}
                          style={{ width: '100%', aspectRatio: '1 / 1' }}
                          imgStyle={styles.thumbImg}
                          imgDataAttrs={{ 'data-arkme-my-pack-thumb-id': thumb.sticker_id }}
                          fallback={<span style={styles.thumbFallback}>{thumb.caption || thumb.sticker_id}</span>}
                        />) : <span style={{ gridColumn: '1 / -1', ...styles.thumbFallback }}>{tr('暂无缩略图')}</span>}
                      </button>
                    </article>
                  })}
                </div>}

          {myHasMore && <button
            type="button"
            style={styles.loadMoreBtn}
            disabled={myLoadingMore}
            data-arkme-my-packs-load-more="true"
            onClick={() => { void loadMyPacks(myNextCursor, true, { silent: false }) }}
          >{myLoadingMore ? tr('加载中…') : tr('加载更多')}</button>}
        </>}
      </div>
    </section>

    {detailTarget !== undefined && <ArkmeStickerDetailModal
      packId={detailTarget.packId}
      {...(detailTarget.packVersion === undefined ? {} : { packVersion: detailTarget.packVersion })}
      onClose={() => {
        setDetailTarget(undefined)
        if (effectiveUserId !== undefined) {
          void loadMyPacks(undefined, false, { silent: activeTab !== 'mine' })
        }
      }}
      {...(onOpenAuthorProfile === undefined ? {} : { onOpenAuthorProfile })}
      onLaunchWorkshop={ctx => {
        setDetailTarget(undefined)
        if (onLaunchWorkshop !== undefined) onLaunchWorkshop(ctx)
        else setLocalWorkshopContext(ctx)
      }}
      {...(onOpenInPicker === undefined ? {} : { onOpenInPicker })}
      onSubscriptionChanged={() => {
        void loadDiscoverPage(undefined, false)
        void loadSubscribedList({ silent: activeTab !== 'subscribed' })
        onSubscriptionChanged?.()
      }}
      onVisibilityUpdated={() => {
        void loadDiscoverPage(undefined, false)
        if (effectiveUserId !== undefined) {
          void loadMyPacks(undefined, false, { silent: activeTab !== 'mine' })
        }
      }}
    />}

    {localWorkshopContext !== undefined && <ArkmeStickerWorkshopSheet
      context={localWorkshopContext}
      onClose={() => {
        setLocalWorkshopContext(undefined)
        if (effectiveUserId !== undefined) {
          void loadMyPacks(undefined, false, { silent: activeTab !== 'mine' })
        }
      }}
    />}
  </div>

  return typeof document === 'undefined' ? content : createPortal(content, document.body)
}
