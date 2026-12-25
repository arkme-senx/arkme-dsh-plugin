// PARITY_SPEC: docs/feature-parity/sticker-p1-ux-closure.md (跨端对齐必读：产品红线、已下线项与实测避坑清单)
import { useCallback, useEffect, useRef, useState, useSyncExternalStore, type CSSProperties } from 'react'
import { createPortal } from 'react-dom'
import {
  getStickerPackDraftReviewStatusLabel,
  sanitizeWorkshopLaunchPayload,
  type StickerPackAuthorListResponse,
  type StickerPackAuthorView,
  type StickerPackMarketListResponse,
  type StickerPackSubscriptionMutateResponse,
  type StickerPackSummary,
  type StickerWorkshopStarterContext,
} from '../sticker-pack-contract.js'
import { callArkme } from './api.js'
import { ArkmeCloseButton } from './ArkmeCloseButton.js'
import { ArkmeStickerMedia } from './ArkmeStickerMedia.js'
import {
  ArkmeStickerChildModals,
  ArkmeSubscribedStickersList,
  packModeCountLabel,
  resolveStickerPackCoverUrl as resolvePackCoverUrl,
  safeStickerThumbUrl as safeThumbUrl,
  subscribedStickerStyles,
  useSubscribedStickerPacks,
} from './ArkmeSubscribedStickersModal.js'
import { arkmeTheme } from './arkme-theme.js'
import { arkmeAuthStore } from './auth-store.js'
import { tr, useArkmeLocale } from './locale.js'
import {
  ARKME_STICKER_WORKSHOP_JOB_COMPLETED_EVENT,
  arkmeStickerPackStore,
  useArkmeStickerPackStore,
  type StickerWorkshopJobCompletedDetail,
} from './sticker-pack-store.js'

export type StickerMarketTab = 'discover' | 'subscribed' | 'mine'

const styles: Record<string, CSSProperties> = {
  ...subscribedStickerStyles,
  tabBar: { display: 'flex', alignItems: 'center', gap: 6, padding: '8px 18px', borderBottom: `1px solid ${arkmeTheme.borderSoft}`, background: arkmeTheme.layer1 },
  tabBtn: { padding: '6px 14px', borderRadius: 9, border: '1px solid transparent', background: 'transparent', color: arkmeTheme.secondary, fontSize: 13, fontWeight: 500, cursor: 'pointer' },
  tabBtnActive: { borderColor: arkmeTheme.accent, background: arkmeTheme.accentSoft, color: arkmeTheme.text, fontWeight: 600 },
  grid: { display: 'grid', gridTemplateColumns: 'repeat(auto-fill, minmax(310px, 1fr))', gap: 12 },
  card: { display: 'flex', flexDirection: 'column', gap: 10, padding: 12, borderRadius: 12, border: `1px solid ${arkmeTheme.borderSoft}`, background: arkmeTheme.layer1 },
  cardTop: { display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 10 },
  badgePublic: { background: 'rgba(16, 185, 129, .14)', color: '#0f9f6e' },
  badgePrivatePublishable: { background: arkmeTheme.accentSoft, color: arkmeTheme.accent },
  badgeDraft: { background: arkmeTheme.accentSoft, color: arkmeTheme.accent },
  thumbsRow: { display: 'grid', gridTemplateColumns: 'repeat(4, minmax(0, 1fr))', gap: 6, padding: 6, borderRadius: 10, background: arkmeTheme.subtle, border: 0, cursor: 'pointer' },
  thumbImg: { width: '100%', aspectRatio: '1 / 1', objectFit: 'contain', display: 'block' },
  thumbFallback: { width: '100%', aspectRatio: '1 / 1', display: 'grid', placeItems: 'center', fontSize: 11, color: arkmeTheme.tertiary },
  subBtn: { flex: 'none', padding: '6px 11px', borderRadius: 8, border: 0, background: arkmeTheme.primaryAction, color: arkmeTheme.onPrimaryAction, fontSize: 12, fontWeight: 600, cursor: 'pointer' },
  subBtnAdded: { background: arkmeTheme.subtle, color: arkmeTheme.secondary, border: `1px solid ${arkmeTheme.borderSoft}` },
  loadMoreBtn: { alignSelf: 'center', padding: '7px 16px', borderRadius: 9, border: `1px solid ${arkmeTheme.borderSoft}`, background: arkmeTheme.layer1, color: arkmeTheme.text, fontSize: 12.5, cursor: 'pointer' },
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
  const [items, setItems] = useState<StickerPackSummary[]>([])
  const [nextCursor, setNextCursor] = useState<string | undefined>()
  const [hasMore, setHasMore] = useState(false)
  const [loading, setLoading] = useState(true)
  const [loadingMore, setLoadingMore] = useState(false)
  const [error, setError] = useState('')
  const [discoverBusyPackIds, setDiscoverBusyPackIds] = useState<Set<string>>(() => new Set())

  const {
    subscribedItems,
    subscribedLoaded,
    subscribedLoading,
    subscribedError,
    busyPackIds: subBusyPackIds,
    reorderBusy,
    accountGenRef,
    mountedRef,
    loadSubscribedList,
    removeSubscribed,
    moveSubscribed,
  } = useSubscribedStickerPacks({
    effectiveUserId,
    isActiveView: activeTab === 'subscribed',
    onSubscriptionChanged,
    onRemoved: (packId, res) => {
      setItems(current => current.map(item => item.pack_id === packId
        ? { ...item, is_subscribed: res.is_subscribed, subscriber_count: res.subscriber_count }
        : item))
    },
  })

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
  const mySeqRef = useRef(0)
  const myAbortRef = useRef<AbortController>()
  const activeTabRef = useRef<StickerMarketTab>(activeTab)
  activeTabRef.current = activeTab
  const prevEffectiveUserIdRef = useRef(effectiveUserId)
  const prevGlobalWorkshopOpenRef = useRef(stickerPackStoreSnap.workshopContext !== undefined)

  useEffect(() => {
    return () => {
      loadAbortRef.current?.abort()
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
        sort: 'latest',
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
    myAbortRef.current?.abort()
    mySeqRef.current += 1
    setDiscoverBusyPackIds(new Set())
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

  useEffect(() => {
    void loadMyPacks(undefined, false, { silent: activeTabRef.current !== 'mine' })
  }, [loadMyPacks])

  const selectTab = (nextTab: StickerMarketTab) => {
    setActiveTab(nextTab)
    if (nextTab === 'subscribed' && !subscribedLoaded && !subscribedLoading) {
      void loadSubscribedList({ silent: false })
    } else if (nextTab === 'mine' && !myLoading && effectiveUserId !== undefined) {
      void loadMyPacks(undefined, false, { silent: false })
    }
  }

  // Listen for external workshop job completion events to refresh my packs immediately while modal is open.
  useEffect(() => {
    if (typeof window === 'undefined') return
    const onWorkshopJobCompleted = (event: Event) => {
      const detail = (event as CustomEvent<StickerWorkshopJobCompletedDetail | undefined>).detail
      if (detail?.fromStore === true) return
      if (effectiveUserId !== undefined) {
        void loadMyPacks(undefined, false, { silent: activeTabRef.current !== 'mine' })
      }
    }
    window.addEventListener(ARKME_STICKER_WORKSHOP_JOB_COMPLETED_EVENT, onWorkshopJobCompleted)
    return () => {
      window.removeEventListener(ARKME_STICKER_WORKSHOP_JOB_COMPLETED_EVENT, onWorkshopJobCompleted)
    }
  }, [effectiveUserId, loadMyPacks])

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
    if (discoverBusyPackIds.has(pack.pack_id)) return
    const writeGen = accountGenRef.current
    setDiscoverBusyPackIds(current => new Set(current).add(pack.pack_id))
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
        setDiscoverBusyPackIds(current => {
          const next = new Set(current)
          next.delete(pack.pack_id)
          return next
        })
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

      <div style={styles.body}>
        {activeTab === 'discover' && <>
          {error !== '' && <div role="alert" style={{ ...styles.stateText, padding: '12px', color: arkmeTheme.danger }}>{error}</div>}
          {loading && items.length === 0 ? <div role="status" style={styles.stateText}>{tr('正在加载表情包市场…')}</div>
            : !loading && items.length === 0 ? <div style={styles.stateText} data-arkme-market-discover-empty="true">
              <div>{tr('暂无公开表情包')}</div>
              <button
                type="button"
                style={styles.createBtn}
                data-arkme-market-empty-create="true"
                onClick={launchScratchWorkshop}
              >{tr('✨ 做一套')}</button>
            </div>
              : <div style={styles.grid} data-arkme-sticker-market-grid="true">
                {items.map(pack => {
                  const busy = discoverBusyPackIds.has(pack.pack_id)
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

        {activeTab === 'subscribed' && (
          <ArkmeSubscribedStickersList
            items={subscribedItems}
            loading={subscribedLoading}
            error={subscribedError}
            busyPackIds={subBusyPackIds}
            reorderBusy={reorderBusy}
            onRetry={() => { void loadSubscribedList({ silent: false }) }}
            onOpenDetail={setDetailTarget}
            onMove={(index, delta) => { void moveSubscribed(index, delta) }}
            onRemove={packId => { void removeSubscribed(packId) }}
            onLaunchWorkshop={launchScratchWorkshop}
            onGoToDiscover={() => { setActiveTab('discover') }}
          />
        )}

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
                                style={{ ...styles.badge, ...(isPublic ? styles.badgePublic : styles.badgePrivatePublishable) }}
                                data-arkme-my-pack-visibility={isPublic ? 'public' : 'private'}
                              >{isPublic ? tr('已公开') : tr('私有 · 可上架市场')}</span>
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

    <ArkmeStickerChildModals
      detailTarget={detailTarget}
      localWorkshopContext={localWorkshopContext}
      onCloseDetail={() => {
        setDetailTarget(undefined)
        if (effectiveUserId !== undefined) void loadMyPacks(undefined, false, { silent: activeTab !== 'mine' })
      }}
      onCloseWorkshop={() => {
        setLocalWorkshopContext(undefined)
        if (effectiveUserId !== undefined) void loadMyPacks(undefined, false, { silent: activeTab !== 'mine' })
      }}
      onOpenAuthorProfile={onOpenAuthorProfile}
      onLaunchWorkshop={ctx => {
        setDetailTarget(undefined)
        if (onLaunchWorkshop !== undefined) onLaunchWorkshop(ctx)
        else setLocalWorkshopContext(ctx)
      }}
      onOpenInPicker={onOpenInPicker}
      onSubscriptionChanged={() => {
        void loadDiscoverPage(undefined, false)
        void loadSubscribedList({ silent: activeTab !== 'subscribed' })
        onSubscriptionChanged?.()
      }}
      onVisibilityUpdated={() => {
        void loadDiscoverPage(undefined, false)
        if (effectiveUserId !== undefined) void loadMyPacks(undefined, false, { silent: activeTab !== 'mine' })
      }}
    />
  </div>

  return typeof document === 'undefined' ? content : createPortal(content, document.body)
}
