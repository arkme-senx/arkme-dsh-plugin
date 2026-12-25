// PARITY_SPEC: docs/feature-parity/sticker-p1-ux-closure.md (跨端对齐必读：产品红线、已下线项与实测避坑清单)
import { useCallback, useEffect, useRef, useState, useSyncExternalStore, type CSSProperties } from 'react'
import { createPortal } from 'react-dom'
import {
  sanitizeWorkshopLaunchPayload,
  type StickerPackAuthorView,
  type StickerPackItem,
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
import {
  ARKME_STICKER_WORKSHOP_JOB_COMPLETED_EVENT,
  arkmeStickerPackStore,
  useArkmeStickerPackStore,
  type StickerWorkshopJobCompletedDetail,
} from './sticker-pack-store.js'

export function safeStickerThumbUrl(url: string | undefined): string | undefined {
  const value = typeof url === 'string' ? url.trim() : ''
  if (value === '') return undefined
  if (/^https?:\/\//iu.test(value) || value.startsWith('/arkme-self/')) return value
  return undefined
}

export function packModeCountLabel(packMode: string | undefined, count: number): string {
  const n = Math.max(0, count)
  if (packMode === 'animated') return tr('动态 {v0} 个', { v0: String(n) })
  if (packMode === 'mixed') return tr('动静混排 {v0} 个', { v0: String(n) })
  return tr('静态 {v0} 个', { v0: String(n) })
}

export function normalizeMarketSubscriptions(raw: unknown): StickerPackSubscriptionItem[] {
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

export function resolveStickerPackCoverUrl(
  pack: StickerPackSummary | undefined,
  stickers?: readonly StickerPackItem[],
): string | undefined {
  return safeStickerThumbUrl(pack?.cover_thumb_url)
    ?? safeStickerThumbUrl(pack?.cover_preview_url)
    ?? safeStickerThumbUrl(pack?.preview_thumbs?.[0]?.thumb_url)
    ?? safeStickerThumbUrl(pack?.preview_thumbs?.[0]?.preview_url)
    ?? safeStickerThumbUrl(stickers?.[0]?.thumb_url)
    ?? safeStickerThumbUrl(stickers?.[0]?.preview_url)
}

export const subscribedStickerStyles: Record<string, CSSProperties> = {
  backdrop: { position: 'fixed', inset: 0, zIndex: 1250, display: 'grid', placeItems: 'center', padding: 20, background: 'rgba(15, 18, 24, .5)' },
  dialog: { width: 'min(780px, 100%)', maxHeight: 'min(760px, calc(100vh - 40px))', display: 'flex', flexDirection: 'column', overflow: 'hidden', borderRadius: 16, border: `1px solid ${arkmeTheme.borderSoft}`, background: arkmeTheme.layer2, color: arkmeTheme.text, boxShadow: '0 20px 56px rgba(0, 0, 0, .28)' },
  header: { display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 12, padding: '14px 18px', borderBottom: `1px solid ${arkmeTheme.borderSoft}` },
  title: { margin: 0, fontSize: 16, fontWeight: 600, color: arkmeTheme.text },
  headerActions: { display: 'flex', alignItems: 'center', gap: 8 },
  createBtn: { padding: '7px 13px', borderRadius: 9, border: 0, background: arkmeTheme.primaryAction, color: arkmeTheme.onPrimaryAction, fontSize: 12.5, fontWeight: 600, cursor: 'pointer' },
  body: { flex: 1, overflowY: 'auto', padding: '16px 18px', display: 'flex', flexDirection: 'column', gap: 14 },
  cardTitleBtn: { flex: 1, minWidth: 0, border: 0, padding: 0, background: 'transparent', color: arkmeTheme.text, textAlign: 'left', cursor: 'pointer', display: 'flex', alignItems: 'center', gap: 10 },
  coverWrap: { width: 44, height: 44, borderRadius: 10, overflow: 'hidden', background: arkmeTheme.subtle, display: 'grid', placeItems: 'center', flex: 'none' },
  coverImg: { width: 44, height: 44, objectFit: 'contain', display: 'block' },
  coverFallback: { fontSize: 15, fontWeight: 600, color: arkmeTheme.secondary },
  cardTextCol: { flex: 1, minWidth: 0 },
  cardNameRow: { display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap' },
  cardName: { fontSize: 14, fontWeight: 600, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap', maxWidth: '100%' },
  cardMeta: { marginTop: 3, fontSize: 11.5, color: arkmeTheme.tertiary, display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap' },
  badge: { padding: '1px 7px', borderRadius: 999, fontSize: 11, lineHeight: '16px', background: arkmeTheme.subtle, color: arkmeTheme.secondary, fontWeight: 500, flex: 'none' },
  badgeWarn: { background: 'rgba(245, 158, 11, .14)', color: '#b45309' },
  badgeDanger: { background: 'rgba(229, 72, 77, .14)', color: arkmeTheme.danger },
  subscribedList: { display: 'flex', flexDirection: 'column', gap: 10 },
  subscribedRow: { display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 12, padding: '10px 12px', borderRadius: 12, border: `1px solid ${arkmeTheme.borderSoft}`, background: arkmeTheme.layer1, flexWrap: 'wrap' },
  subscribedActions: { display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap', flex: 'none' },
  smallBtn: { padding: '5px 10px', borderRadius: 8, border: `1px solid ${arkmeTheme.borderSoft}`, background: arkmeTheme.layer2, color: arkmeTheme.text, fontSize: 12, cursor: 'pointer' },
  smallDangerBtn: { padding: '5px 10px', borderRadius: 8, border: `1px solid ${arkmeTheme.borderSoft}`, background: 'transparent', color: arkmeTheme.danger, fontSize: 12, cursor: 'pointer' },
  stateText: { padding: '44px 16px', textAlign: 'center', fontSize: 13, color: arkmeTheme.tertiary, display: 'flex', flexDirection: 'column', alignItems: 'center', gap: 12 },
  emptyActions: { display: 'flex', alignItems: 'center', justifyContent: 'center', gap: 8, flexWrap: 'wrap' },
  secondaryBtn: { padding: '7px 13px', borderRadius: 9, border: `1px solid ${arkmeTheme.borderSoft}`, background: arkmeTheme.layer1, color: arkmeTheme.text, fontSize: 12.5, fontWeight: 500, cursor: 'pointer' },
}

export interface UseSubscribedStickerPacksOptions {
  effectiveUserId?: number | undefined
  isActiveView: boolean
  onSubscriptionChanged?: (() => void) | undefined
  onMutated?: ((packId: string, action: 'add' | 'remove', res: StickerPackSubscriptionMutateResponse) => void) | undefined
}

export function useSubscribedStickerPacks({
  effectiveUserId,
  isActiveView,
  onSubscriptionChanged,
  onMutated,
}: UseSubscribedStickerPacksOptions) {
  const stickerPackStoreSnap = useArkmeStickerPackStore()
  const [subscribedItems, setSubscribedItems] = useState<StickerPackSubscriptionItem[]>([])
  const [subscribedLoaded, setSubscribedLoaded] = useState(false)
  const [subscribedLoading, setSubscribedLoading] = useState(false)
  const [subscribedError, setSubscribedError] = useState('')
  const [busyPackIds, setBusyPackIds] = useState<Set<string>>(() => new Set())
  const [reorderBusy, setReorderBusy] = useState(false)

  const subSeqRef = useRef(0)
  const subAbortRef = useRef<AbortController>()
  const mountedRef = useRef(true)
  const accountGenRef = useRef(0)
  const inFlightSubWritesRef = useRef(0)
  const inFlightPackIdsRef = useRef<Set<string>>(new Set())
  const reorderBusyRef = useRef(false)
  const batchStartRevRef = useRef(0)
  const localCommitsDuringBatchRef = useRef(0)
  const batchNeedsReplayRef = useRef(false)
  const syncedSubRevRef = useRef(-1)
  const selfSubRevRef = useRef(-1)
  const isActiveViewRef = useRef(isActiveView)
  isActiveViewRef.current = isActiveView
  const prevEffectiveUserIdRef = useRef(effectiveUserId)

  useEffect(() => {
    mountedRef.current = true
    return () => {
      mountedRef.current = false
      accountGenRef.current += 1
      subAbortRef.current?.abort()
    }
  }, [])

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

  useEffect(() => {
    if (prevEffectiveUserIdRef.current === effectiveUserId) return
    prevEffectiveUserIdRef.current = effectiveUserId
    accountGenRef.current += 1
    inFlightSubWritesRef.current = 0
    inFlightPackIdsRef.current.clear()
    reorderBusyRef.current = false
    batchStartRevRef.current = 0
    localCommitsDuringBatchRef.current = 0
    batchNeedsReplayRef.current = false
    syncedSubRevRef.current = -1
    selfSubRevRef.current = -1
    subAbortRef.current?.abort()
    subSeqRef.current += 1
    setSubscribedItems([])
    setSubscribedLoaded(false)
    setSubscribedLoading(false)
    setSubscribedError('')
    setBusyPackIds(new Set())
    setReorderBusy(false)
  }, [effectiveUserId])

  useEffect(() => {
    void loadSubscribedList({ silent: !isActiveViewRef.current })
  }, [loadSubscribedList, effectiveUserId])

  useEffect(() => {
    if (typeof window === 'undefined') return
    const onWorkshopJobCompleted = (event: Event) => {
      const detail = (event as CustomEvent<StickerWorkshopJobCompletedDetail | undefined>).detail
      if (detail?.fromStore === true) return
      void loadSubscribedList({ silent: !isActiveViewRef.current })
    }
    window.addEventListener(ARKME_STICKER_WORKSHOP_JOB_COMPLETED_EVENT, onWorkshopJobCompleted)
    return () => {
      window.removeEventListener(ARKME_STICKER_WORKSHOP_JOB_COMPLETED_EVENT, onWorkshopJobCompleted)
    }
  }, [loadSubscribedList])

  useEffect(() => {
    if (
      stickerPackStoreSnap.subscriptionsRevision > 0
      && stickerPackStoreSnap.subscriptionsRevision !== selfSubRevRef.current
      && stickerPackStoreSnap.subscriptionsRevision > syncedSubRevRef.current
      && inFlightSubWritesRef.current === 0
    ) {
      void loadSubscribedList({ silent: !isActiveViewRef.current })
    }
  }, [stickerPackStoreSnap.subscriptionsRevision, loadSubscribedList])

  const mutatePackSubscription = async (
    packId: string,
    action: 'add' | 'remove',
    options?: { onError?: (message: string) => void },
  ) => {
    if (inFlightPackIdsRef.current.has(packId) || reorderBusyRef.current) return
    const writeGen = accountGenRef.current
    if (inFlightSubWritesRef.current === 0) {
      batchStartRevRef.current = arkmeStickerPackStore.getSnapshot().subscriptionsRevision
      localCommitsDuringBatchRef.current = 0
      batchNeedsReplayRef.current = syncedSubRevRef.current < batchStartRevRef.current
    }
    inFlightSubWritesRef.current += 1
    inFlightPackIdsRef.current.add(packId)
    subAbortRef.current?.abort()
    subSeqRef.current += 1
    setSubscribedLoading(false)
    setBusyPackIds(current => new Set(current).add(packId))
    if (options?.onError) options.onError('')
    else setSubscribedError('')
    try {
      const res = await callArkme<StickerPackSubscriptionMutateResponse>('sticker-packs.subscriptions.mutate', {
        action,
        pack_id: packId,
      })
      const stillActive = mountedRef.current && writeGen === accountGenRef.current
      if (stillActive) {
        subAbortRef.current?.abort()
        subSeqRef.current += 1
        setSubscribedLoading(false)
        if (action === 'remove') {
          setSubscribedItems(current => current.filter(item => item.pack_id !== packId))
        } else {
          batchNeedsReplayRef.current = true
        }
        onMutated?.(packId, action, res)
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
        const message = caught instanceof Error
          ? caught.message
          : (action === 'remove' ? tr('移除表情包失败，请重试') : tr('添加表情包失败，请重试'))
        if (options?.onError) options.onError(message)
        else setSubscribedError(message)
      }
    } finally {
      if (writeGen === accountGenRef.current) {
        inFlightSubWritesRef.current = Math.max(0, inFlightSubWritesRef.current - 1)
        inFlightPackIdsRef.current.delete(packId)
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

  const removeSubscribed = (packId: string) => mutatePackSubscription(packId, 'remove')

  const moveSubscribed = async (index: number, delta: -1 | 1) => {
    const targetIndex = index + delta
    if (
      reorderBusyRef.current
      || inFlightSubWritesRef.current > 0
      || inFlightPackIdsRef.current.size > 0
      || targetIndex < 0
      || targetIndex >= subscribedItems.length
    ) return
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
    reorderBusyRef.current = true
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
        reorderBusyRef.current = false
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

  return {
    subscribedItems,
    subscribedLoaded,
    subscribedLoading,
    subscribedError,
    busyPackIds,
    reorderBusy,
    accountGenRef,
    mountedRef,
    loadSubscribedList,
    mutatePackSubscription,
    removeSubscribed,
    moveSubscribed,
  }
}

export interface ArkmeSubscribedStickersListProps {
  items: readonly StickerPackSubscriptionItem[]
  loading: boolean
  error: string
  busyPackIds: ReadonlySet<string>
  reorderBusy: boolean
  onRetry: () => void
  onOpenDetail: (target: { packId: string; packVersion?: string }) => void
  onMove: (index: number, delta: -1 | 1) => void
  onRemove: (packId: string) => void
  onLaunchWorkshop: () => void
  onGoToDiscover?: () => void
}

export function ArkmeSubscribedStickersList({
  items,
  loading,
  error,
  busyPackIds,
  reorderBusy,
  onRetry,
  onOpenDetail,
  onMove,
  onRemove,
  onLaunchWorkshop,
  onGoToDiscover,
}: ArkmeSubscribedStickersListProps) {
  useArkmeLocale()
  const styles = subscribedStickerStyles
  return <>
    {error !== '' && <div role="alert" style={{ ...styles.stateText, padding: '12px', color: arkmeTheme.danger }}>
      <div>{error}</div>
      <button type="button" style={styles.secondaryBtn} onClick={onRetry}>{tr('重试')}</button>
    </div>}
    {loading && items.length === 0 ? <div role="status" style={styles.stateText}>{tr('正在加载已添加的表情包…')}</div>
      : !loading && items.length === 0 && error === '' ? <div style={styles.stateText} data-arkme-subscribed-empty="true">
        <div>{tr('还没有添加任何表情包，去市场逛逛或亲手做一套吧')}</div>
        <div style={styles.emptyActions}>
          {onGoToDiscover !== undefined && <button
            type="button"
            style={styles.secondaryBtn}
            data-arkme-subscribed-goto-discover="true"
            onClick={onGoToDiscover}
          >{tr('去发现市场')}</button>}
          <button
            type="button"
            style={styles.createBtn}
            data-arkme-subscribed-create="true"
            onClick={onLaunchWorkshop}
          >{tr('✨ 做一套')}</button>
        </div>
      </div>
        : <div style={styles.subscribedList} data-arkme-subscribed-list="true">
          {items.map((item, index) => {
            const busy = busyPackIds.has(item.pack_id) || reorderBusy
            const packName = item.summary?.name || item.pack_id
            const isRevoked = item.availability_status === 'revoked'
            const isUnpublished = item.availability_status === 'author_unpublished'
            const coverUrl = isRevoked ? undefined : resolveStickerPackCoverUrl(item.summary, item.stickers)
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
                  onOpenDetail({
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
                      previewUrl={safeStickerThumbUrl(item.summary?.cover_preview_url) ?? coverUrl}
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
                  onClick={() => { onMove(index, -1) }}
                >{tr('上移')}</button>
                <button
                  type="button"
                  style={{ ...styles.smallBtn, opacity: index === items.length - 1 || busy || busyPackIds.size > 0 ? 0.45 : 1 }}
                  disabled={index === items.length - 1 || busy || busyPackIds.size > 0}
                  aria-label={tr('下移 {v0}', { v0: packName })}
                  data-arkme-subscribed-move-down={item.pack_id}
                  onClick={() => { onMove(index, 1) }}
                >{tr('下移')}</button>
                <button
                  type="button"
                  style={styles.smallBtn}
                  data-arkme-subscribed-detail={item.pack_id}
                  onClick={() => {
                    onOpenDetail({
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
                  onClick={() => { onRemove(item.pack_id) }}
                >{tr('移除')}</button>
              </div>
            </article>
          })}
        </div>}
  </>
}

export function ArkmeStickerChildModals({
  detailTarget,
  localWorkshopContext,
  onCloseDetail,
  onCloseWorkshop,
  onOpenAuthorProfile,
  onLaunchWorkshop,
  onOpenInPicker,
  onSubscriptionChanged,
  onVisibilityUpdated,
}: {
  detailTarget: { packId: string; packVersion?: string } | undefined
  localWorkshopContext: StickerWorkshopStarterContext | undefined
  onCloseDetail: () => void
  onCloseWorkshop: () => void
  onOpenAuthorProfile?: ((author: StickerPackAuthorView) => void) | undefined
  onLaunchWorkshop: (context: StickerWorkshopStarterContext) => void
  onOpenInPicker?: ((packId: string) => void) | undefined
  onSubscriptionChanged: () => void
  onVisibilityUpdated?: (() => void) | undefined
}) {
  return <>
    {detailTarget !== undefined && <ArkmeStickerDetailModal
      packId={detailTarget.packId}
      {...(detailTarget.packVersion === undefined ? {} : { packVersion: detailTarget.packVersion })}
      onClose={onCloseDetail}
      {...(onOpenAuthorProfile === undefined ? {} : { onOpenAuthorProfile })}
      onLaunchWorkshop={onLaunchWorkshop}
      {...(onOpenInPicker === undefined ? {} : { onOpenInPicker })}
      onSubscriptionChanged={onSubscriptionChanged}
      {...(onVisibilityUpdated === undefined ? {} : { onVisibilityUpdated })}
    />}
    {localWorkshopContext !== undefined && <ArkmeStickerWorkshopSheet
      context={localWorkshopContext}
      onClose={onCloseWorkshop}
    />}
  </>
}

export interface ArkmeSubscribedStickersModalProps {
  currentUserId?: number
  onClose: () => void
  onOpenAuthorProfile?: (author: StickerPackAuthorView) => void
  onLaunchWorkshop?: (context: StickerWorkshopStarterContext) => void
  onOpenInPicker?: (packId: string) => void
  onSubscriptionChanged?: () => void
  onGoToDiscover?: () => void
}

/**
 * Lightweight standalone modal for managing subscribed sticker packs (reorder / remove / detail)
 * without importing or prefetching the full sticker discover/mine market modal.
 */
export function ArkmeSubscribedStickersModal({
  currentUserId: propCurrentUserId,
  onClose,
  onOpenAuthorProfile,
  onLaunchWorkshop,
  onOpenInPicker,
  onSubscriptionChanged,
  onGoToDiscover,
}: ArkmeSubscribedStickersModalProps) {
  useArkmeLocale()
  const authSnapshot = useSyncExternalStore(
    arkmeAuthStore.subscribe,
    arkmeAuthStore.getSnapshot,
    arkmeAuthStore.getSnapshot,
  )
  const effectiveUserId = propCurrentUserId
    ?? (authSnapshot.auth?.status === 'authenticated' ? authSnapshot.auth.userId : undefined)

  const [detailTarget, setDetailTarget] = useState<{ packId: string; packVersion?: string } | undefined>()
  const [localWorkshopContext, setLocalWorkshopContext] = useState<StickerWorkshopStarterContext>()
  const prevEffectiveUserIdRef = useRef(effectiveUserId)

  const {
    subscribedItems,
    subscribedLoaded,
    subscribedLoading,
    subscribedError,
    busyPackIds,
    reorderBusy,
    loadSubscribedList,
    removeSubscribed,
    moveSubscribed,
  } = useSubscribedStickerPacks({
    effectiveUserId,
    isActiveView: true,
    onSubscriptionChanged,
  })

  useEffect(() => {
    if (prevEffectiveUserIdRef.current === effectiveUserId) return
    prevEffectiveUserIdRef.current = effectiveUserId
    setDetailTarget(undefined)
    setLocalWorkshopContext(undefined)
  }, [effectiveUserId])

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

  const launchScratchWorkshop = () => {
    const context = sanitizeWorkshopLaunchPayload(undefined)
    if (onLaunchWorkshop !== undefined) {
      onLaunchWorkshop(context)
      return
    }
    setLocalWorkshopContext(context)
  }

  const title = subscribedLoaded
    ? tr('已添加 ({v0})', { v0: String(subscribedItems.length) })
    : tr('已添加')
  const styles = subscribedStickerStyles

  const content = <div
    style={styles.backdrop}
    data-arkme-subscribed-stickers-backdrop="true"
    onMouseDown={event => {
      if (event.target === event.currentTarget) onClose()
    }}
  >
    <section
      role="dialog"
      aria-modal="true"
      aria-label={tr('已添加')}
      style={styles.dialog}
      data-arkme-subscribed-stickers-modal="true"
    >
      <header style={styles.header}>
        <h2 style={styles.title}>{title}</h2>
        <div style={styles.headerActions}>
          <button
            type="button"
            style={styles.createBtn}
            data-arkme-subscribed-make-mine="true"
            onClick={launchScratchWorkshop}
          >{tr('✨ 我也要做表情包')}</button>
          <ArkmeCloseButton type="button" aria-label={tr('关闭已添加表情包')} onClick={onClose} />
        </div>
      </header>

      <div style={styles.body}>
        <ArkmeSubscribedStickersList
          items={subscribedItems}
          loading={subscribedLoading}
          error={subscribedError}
          busyPackIds={busyPackIds}
          reorderBusy={reorderBusy}
          onRetry={() => { void loadSubscribedList({ silent: false }) }}
          onOpenDetail={setDetailTarget}
          onMove={(index, delta) => { void moveSubscribed(index, delta) }}
          onRemove={packId => { void removeSubscribed(packId) }}
          onLaunchWorkshop={launchScratchWorkshop}
          {...(onGoToDiscover === undefined ? {} : { onGoToDiscover })}
        />
      </div>
    </section>

    <ArkmeStickerChildModals
      detailTarget={detailTarget}
      localWorkshopContext={localWorkshopContext}
      onCloseDetail={() => { setDetailTarget(undefined) }}
      onCloseWorkshop={() => { setLocalWorkshopContext(undefined) }}
      onOpenAuthorProfile={onOpenAuthorProfile}
      onLaunchWorkshop={ctx => {
        setDetailTarget(undefined)
        if (onLaunchWorkshop !== undefined) onLaunchWorkshop(ctx)
        else setLocalWorkshopContext(ctx)
      }}
      onOpenInPicker={onOpenInPicker}
      onSubscriptionChanged={() => {
        void loadSubscribedList({ silent: false })
        onSubscriptionChanged?.()
      }}
    />
  </div>

  return typeof document === 'undefined' ? content : createPortal(content, document.body)
}
