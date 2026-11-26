import { useCallback, useEffect, useRef, useState, type CSSProperties } from 'react'
import { createPortal } from 'react-dom'
import {
  sanitizeWorkshopLaunchPayload,
  type StickerPackAuthorView,
  type StickerPackMarketListResponse,
  type StickerPackSubscriptionMutateResponse,
  type StickerPackSummary,
  type StickerWorkshopStarterContext,
} from '../sticker-pack-contract.js'
import { callArkme } from './api.js'
import { ArkmeCloseButton } from './ArkmeCloseButton.js'
import { ArkmeStickerDetailModal } from './ArkmeStickerDetailModal.js'
import { ArkmeStickerMedia } from './ArkmeStickerMedia.js'
import { ArkmeStickerWorkshopSheet } from './ArkmeStickerWorkshopSheet.js'
import { arkmeTheme } from './arkme-theme.js'
import { tr, useArkmeLocale } from './locale.js'
import { arkmeStickerPackStore } from './sticker-pack-store.js'

function safeThumbUrl(url: string | undefined): string | undefined {
  const value = typeof url === 'string' ? url.trim() : ''
  if (value === '') return undefined
  if (/^https?:\/\//iu.test(value) || value.startsWith('/arkme-self/')) return value
  return undefined
}

const styles: Record<string, CSSProperties> = {
  backdrop: {
    position: 'fixed',
    inset: 0,
    zIndex: 125,
    display: 'grid',
    placeItems: 'center',
    padding: 20,
    background: 'rgba(15, 18, 24, .5)',
  },
  dialog: {
    width: 'min(760px, 100%)',
    maxHeight: 'min(740px, calc(100vh - 40px))',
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
  toolbar: {
    display: 'flex',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 10,
    padding: '12px 18px',
    borderBottom: `1px solid ${arkmeTheme.borderSoft}`,
    flexWrap: 'wrap',
    background: arkmeTheme.layer1,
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
  },
  cardName: {
    fontSize: 14,
    fontWeight: 600,
    overflow: 'hidden',
    textOverflow: 'ellipsis',
    whiteSpace: 'nowrap',
  },
  cardMeta: {
    marginTop: 2,
    fontSize: 11.5,
    color: arkmeTheme.tertiary,
    display: 'flex',
    alignItems: 'center',
    gap: 6,
    flexWrap: 'wrap',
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
  stateText: {
    padding: '48px 16px',
    textAlign: 'center',
    fontSize: 13,
    color: arkmeTheme.tertiary,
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
  onClose: () => void
  onOpenAuthorProfile?: (author: StickerPackAuthorView) => void
  onLaunchWorkshop?: (context: StickerWorkshopStarterContext) => void
  onOpenInPicker?: (packId: string) => void
  onSubscriptionChanged?: () => void
}

export function ArkmeStickerMarketModal({
  onClose,
  onOpenAuthorProfile,
  onLaunchWorkshop,
  onOpenInPicker,
  onSubscriptionChanged,
}: ArkmeStickerMarketModalProps) {
  useArkmeLocale()
  const [sort, setSort] = useState<'popular' | 'latest'>('popular')
  const [packMode, setPackMode] = useState<'all' | 'static' | 'animated'>('all')
  const [queryInput, setQueryInput] = useState('')
  const [submittedQuery, setSubmittedQuery] = useState('')
  const [items, setItems] = useState<StickerPackSummary[]>([])
  const [nextCursor, setNextCursor] = useState<string | undefined>()
  const [hasMore, setHasMore] = useState(false)
  const [loading, setLoading] = useState(true)
  const [loadingMore, setLoadingMore] = useState(false)
  const [error, setError] = useState('')
  const [busyPackIds, setBusyPackIds] = useState<Set<string>>(() => new Set())
  const [detailPackId, setDetailPackId] = useState<string | undefined>()
  const [localWorkshopContext, setLocalWorkshopContext] = useState<StickerWorkshopStarterContext>()
  const loadSeqRef = useRef(0)
  const loadAbortRef = useRef<AbortController>()

  useEffect(() => () => {
    loadAbortRef.current?.abort()
  }, [])

  const loadPage = useCallback(async (cursor?: string, append = false) => {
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
  }, [packMode, sort, submittedQuery])

  useEffect(() => {
    void loadPage(undefined, false)
  }, [loadPage])

  useEffect(() => {
    if (typeof document === 'undefined') return
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== 'Escape') return
      if (detailPackId !== undefined || localWorkshopContext !== undefined) return
      onClose()
    }
    document.addEventListener('keydown', onKeyDown)
    return () => { document.removeEventListener('keydown', onKeyDown) }
  }, [detailPackId, localWorkshopContext, onClose])

  const toggleSubscribe = async (pack: StickerPackSummary) => {
    if (busyPackIds.has(pack.pack_id)) return
    setBusyPackIds(current => new Set(current).add(pack.pack_id))
    setError('')
    try {
      const res = await callArkme<StickerPackSubscriptionMutateResponse>('sticker-packs.subscriptions.mutate', {
        action: pack.is_subscribed ? 'remove' : 'add',
        pack_id: pack.pack_id,
      })
      setItems(current => current.map(item => item.pack_id === pack.pack_id
        ? { ...item, is_subscribed: res.is_subscribed, subscriber_count: res.subscriber_count }
        : item))
      arkmeStickerPackStore.notifySubscriptionsChanged()
      onSubscriptionChanged?.()
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : tr('添加表情包失败，请重试'))
    } finally {
      setBusyPackIds(current => {
        const next = new Set(current)
        next.delete(pack.pack_id)
        return next
      })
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

      <div style={styles.toolbar}>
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

      <div style={styles.body}>
        {error !== '' && <div role="alert" style={{ ...styles.stateText, padding: '12px', color: arkmeTheme.danger }}>{error}</div>}
        {loading && items.length === 0 ? <div role="status" style={styles.stateText}>{tr('正在加载表情包市场…')}</div>
          : !loading && items.length === 0 ? <div style={styles.stateText}>
            <div>{tr('暂无匹配的公开表情包')}</div>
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
                      onClick={() => { setDetailPackId(pack.pack_id) }}
                    >
                      <div style={styles.cardName}>{pack.name}</div>
                      <div style={styles.cardMeta}>
                        <span>{pack.author?.nickname || tr('创作者')}</span>
                        <span>·</span>
                        <span>{pack.pack_mode === 'animated' ? tr('动态') : pack.pack_mode === 'mixed' ? tr('混排') : tr('静态')}</span>
                        <span>·</span>
                        <span>{tr('{v0} 人添加', { v0: String(pack.subscriber_count) })}</span>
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
                    onClick={() => { setDetailPackId(pack.pack_id) }}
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
          onClick={() => { void loadPage(nextCursor, true) }}
        >{loadingMore ? tr('加载中…') : tr('加载更多')}</button>}
      </div>
    </section>

    {detailPackId !== undefined && <ArkmeStickerDetailModal
      packId={detailPackId}
      onClose={() => { setDetailPackId(undefined) }}
      {...(onOpenAuthorProfile === undefined ? {} : { onOpenAuthorProfile })}
      onLaunchWorkshop={ctx => {
        setDetailPackId(undefined)
        if (onLaunchWorkshop !== undefined) onLaunchWorkshop(ctx)
        else setLocalWorkshopContext(ctx)
      }}
      {...(onOpenInPicker === undefined ? {} : { onOpenInPicker })}
      onSubscriptionChanged={() => {
        void loadPage(undefined, false)
        onSubscriptionChanged?.()
      }}
    />}

    {localWorkshopContext !== undefined && <ArkmeStickerWorkshopSheet
      context={localWorkshopContext}
      onClose={() => { setLocalWorkshopContext(undefined) }}
    />}
  </div>

  return typeof document === 'undefined' ? content : createPortal(content, document.body)
}
