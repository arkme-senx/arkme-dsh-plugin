import { useEffect, useRef, useState, type CSSProperties } from 'react'
import {
  getStickerPackDraftReviewStatusLabel,
  parseStickerPackLaunchUrl,
  sanitizeStickerPackDetailResponse,
  type StickerPackDetailResponse,
  type StickerPackSubscriptionMutateResponse,
} from '../sticker-pack-contract.js'
import { callArkme } from './api.js'
import type { ArkmeLinkRenderer } from './ArkmeLinkText.js'
import { ArkmeStickerMedia, safeStickerMediaUrl } from './ArkmeStickerMedia.js'
import { arkmeTheme } from './arkme-theme.js'
import { tr, useArkmeLocale } from './locale.js'
import { arkmeStickerPackStore, useArkmeStickerPackStore } from './sticker-pack-store.js'

function packModeCountLabel(packMode: string | undefined, count: number): string {
  const n = Math.max(0, count)
  if (packMode === 'animated') return tr('动态 {v0} 个', { v0: String(n) })
  if (packMode === 'mixed') return tr('动静混排 {v0} 个', { v0: String(n) })
  return tr('静态 {v0} 个', { v0: String(n) })
}

const inlineLinkStyle: CSSProperties = {
  display: 'inline',
  padding: 0,
  border: 0,
  background: 'transparent',
  color: arkmeTheme.info,
  font: 'inherit',
  textDecoration: 'underline',
  textUnderlineOffset: 2,
  cursor: 'pointer',
  wordBreak: 'break-all',
  textAlign: 'left',
}

/** Intercepts arkme-sticker-pack://open/<pack_id> links inside Arko markdown messages. */
export function createStickerPackLinkRenderer(
  onOpenDetail: (packId: string, packVersion?: string) => void,
): ArkmeLinkRenderer {
  return link => {
    const parsed = parseStickerPackLaunchUrl(link.href)
    if (parsed === undefined) return undefined
    const label = link.text.trim() !== '' ? link.text : parsed.rawUrl
    return <button
      type="button"
      style={inlineLinkStyle}
      data-arkme-sticker-launch-link={parsed.packId}
      {...(parsed.packVersion === undefined ? {} : { 'data-arkme-sticker-launch-version': parsed.packVersion })}
      onClick={event => {
        event.preventDefault()
        event.stopPropagation()
        onOpenDetail(parsed.packId, parsed.packVersion)
      }}
    >{label}</button>
  }
}

const styles: Record<string, CSSProperties> = {
  card: {
    marginTop: 8,
    width: 'min(380px, 100%)',
    boxSizing: 'border-box',
    padding: '12px 14px',
    borderRadius: 12,
    border: `1px solid ${arkmeTheme.borderSoft}`,
    background: arkmeTheme.layer1,
    color: arkmeTheme.text,
    display: 'flex',
    flexDirection: 'column',
    gap: 10,
  },
  header: {
    display: 'flex',
    alignItems: 'center',
    gap: 10,
    minWidth: 0,
  },
  coverWrap: {
    width: 46,
    height: 46,
    flex: 'none',
    borderRadius: 10,
    overflow: 'hidden',
    background: arkmeTheme.subtle,
    display: 'grid',
    placeItems: 'center',
  },
  coverImg: {
    width: 46,
    height: 46,
    objectFit: 'contain',
    display: 'block',
  },
  coverFallback: {
    fontSize: 16,
    fontWeight: 600,
    color: arkmeTheme.secondary,
  },
  metaCol: {
    minWidth: 0,
    flex: 1,
    display: 'flex',
    flexDirection: 'column',
    gap: 4,
  },
  titleRow: {
    display: 'flex',
    alignItems: 'center',
    gap: 6,
    flexWrap: 'wrap',
    minWidth: 0,
  },
  name: {
    fontSize: 14,
    fontWeight: 600,
    color: arkmeTheme.text,
    overflow: 'hidden',
    textOverflow: 'ellipsis',
    whiteSpace: 'nowrap',
    maxWidth: '100%',
  },
  badgeRow: {
    display: 'flex',
    alignItems: 'center',
    gap: 5,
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
  previewGrid: {
    display: 'grid',
    gridTemplateColumns: 'repeat(4, minmax(0, 1fr))',
    gap: 6,
    padding: 6,
    borderRadius: 10,
    background: arkmeTheme.subtle,
  },
  previewCell: {
    aspectRatio: '1 / 1',
    borderRadius: 8,
    overflow: 'hidden',
    background: arkmeTheme.layer2,
    display: 'grid',
    placeItems: 'center',
    padding: 4,
    boxSizing: 'border-box',
  },
  previewImg: {
    width: '100%',
    height: '100%',
    objectFit: 'contain',
    display: 'block',
  },
  previewFallback: {
    fontSize: 10.5,
    color: arkmeTheme.tertiary,
    textAlign: 'center',
    overflow: 'hidden',
    textOverflow: 'ellipsis',
    whiteSpace: 'nowrap',
    maxWidth: '100%',
  },
  actions: {
    display: 'flex',
    alignItems: 'center',
    gap: 8,
    flexWrap: 'wrap',
  },
  primaryBtn: {
    flex: '1 1 auto',
    padding: '7px 12px',
    borderRadius: 9,
    border: 0,
    background: arkmeTheme.primaryAction,
    color: arkmeTheme.onPrimaryAction,
    fontSize: 12.5,
    fontWeight: 600,
    cursor: 'pointer',
  },
  secondaryBtn: {
    flex: '0 0 auto',
    padding: '7px 12px',
    borderRadius: 9,
    border: `1px solid ${arkmeTheme.borderSoft}`,
    background: arkmeTheme.layer2,
    color: arkmeTheme.text,
    fontSize: 12.5,
    fontWeight: 500,
    cursor: 'pointer',
  },
  addedBtn: {
    background: arkmeTheme.subtle,
    color: arkmeTheme.secondary,
  },
  stateMsg: {
    fontSize: 12.5,
    lineHeight: '18px',
    color: arkmeTheme.secondary,
  },
  errorMsg: {
    fontSize: 12,
    lineHeight: '16px',
    color: arkmeTheme.danger,
  },
}

export interface ArkmeStickerPackLaunchCardProps {
  packId: string
  packVersion?: string
  onOpenDetail: (packId: string, packVersion?: string) => void
}

export function ArkmeStickerPackLaunchCard({
  packId,
  packVersion,
  onOpenDetail,
}: ArkmeStickerPackLaunchCardProps) {
  useArkmeLocale()
  const storeSnap = useArkmeStickerPackStore()
  const [phase, setPhase] = useState<'loading' | 'ready' | 'error'>('loading')
  const [detail, setDetail] = useState<StickerPackDetailResponse | undefined>()
  const [subBusy, setSubBusy] = useState(false)
  const [actionError, setActionError] = useState('')
  const [retryNonce, setRetryNonce] = useState(0)
  const [syncNonce, setSyncNonce] = useState(0)
  const mountedRef = useRef(true)
  const reqSeqRef = useRef(0)
  const detailAbortRef = useRef<AbortController>()
  const hasDetailRef = useRef(false)
  const subBusyRef = useRef(false)
  const syncedSubRevRef = useRef(-1)
  const selfSubRevRef = useRef(-1)
  const activeTargetRef = useRef(`${packId}::${packVersion ?? ''}`)
  const prevTargetRef = useRef<string | undefined>(undefined)
  const prevRetryNonceRef = useRef(retryNonce)
  const prevAuthorRevRef = useRef(storeSnap.authorPacksRevision)
  const prevSyncNonceRef = useRef(syncNonce)

  activeTargetRef.current = `${packId}::${packVersion ?? ''}`

  useEffect(() => {
    mountedRef.current = true
    return () => {
      mountedRef.current = false
      reqSeqRef.current += 1
      detailAbortRef.current?.abort()
    }
  }, [])

  useEffect(() => {
    const targetKey = `${packId}::${packVersion ?? ''}`
    const targetChanged = prevTargetRef.current !== targetKey
    const retryChanged = prevRetryNonceRef.current !== retryNonce
    const authorRevChanged = prevAuthorRevRef.current !== storeSnap.authorPacksRevision
    const syncChanged = prevSyncNonceRef.current !== syncNonce
    prevTargetRef.current = targetKey
    prevRetryNonceRef.current = retryNonce
    prevAuthorRevRef.current = storeSnap.authorPacksRevision
    prevSyncNonceRef.current = syncNonce

    if (!targetChanged && !retryChanged && !authorRevChanged && !syncChanged) {
      const isSelfSubEvent = storeSnap.subscriptionsRevision > 0
        && storeSnap.subscriptionsRevision === selfSubRevRef.current
      if (isSelfSubEvent || subBusyRef.current) return
    }

    detailAbortRef.current?.abort()
    const seq = ++reqSeqRef.current
    const observedRev = arkmeStickerPackStore.getSnapshot().subscriptionsRevision
    const controller = new AbortController()
    detailAbortRef.current = controller
    if (targetChanged || retryChanged) {
      if (targetChanged) {
        hasDetailRef.current = false
        syncedSubRevRef.current = -1
        selfSubRevRef.current = -1
        setDetail(undefined)
        setSubBusy(false)
        subBusyRef.current = false
      }
      setPhase('loading')
    }
    if (targetChanged || retryChanged || authorRevChanged) {
      setActionError('')
    }
    void callArkme<StickerPackDetailResponse>(
      'sticker-packs.detail',
      {
        pack_id: packId,
        ...(packVersion ? { pack_version: packVersion } : {}),
      },
      controller.signal,
    ).then(raw => {
      if (controller.signal.aborted || !mountedRef.current || seq !== reqSeqRef.current) return
      hasDetailRef.current = true
      syncedSubRevRef.current = Math.max(syncedSubRevRef.current, observedRev)
      setDetail(sanitizeStickerPackDetailResponse(raw))
      setPhase('ready')
    }).catch(() => {
      if (controller.signal.aborted || !mountedRef.current || seq !== reqSeqRef.current) return
      if (!hasDetailRef.current || targetChanged || retryChanged) setPhase('error')
    })
    return () => { controller.abort() }
  }, [packId, packVersion, retryNonce, syncNonce, storeSnap.subscriptionsRevision, storeSnap.authorPacksRevision])

  const openDetail = () => {
    onOpenDetail(packId, packVersion)
  }

  const toggleSubscribe = async () => {
    if (detail === undefined || detail.visibility_outcome !== 'full' || subBusyRef.current) return
    const targetPackId = detail.pack_id
    const targetKey = activeTargetRef.current
    const writeStartRev = arkmeStickerPackStore.getSnapshot().subscriptionsRevision
    const hadUnsyncedBeforeWrite = syncedSubRevRef.current < writeStartRev
    let needsReplay = hadUnsyncedBeforeWrite
    subBusyRef.current = true
    setSubBusy(true)
    setActionError('')
    try {
      const res = await callArkme<StickerPackSubscriptionMutateResponse>(
        'sticker-packs.subscriptions.mutate',
        {
          action: detail.is_subscribed ? 'remove' : 'add',
          pack_id: targetPackId,
        },
      )
      // Invalidate any older in-flight detail read so it cannot overwrite the fresh write result.
      detailAbortRef.current?.abort()
      reqSeqRef.current += 1
      const sameTarget = mountedRef.current && activeTargetRef.current === targetKey
      if (sameTarget) {
        hasDetailRef.current = true
        setDetail(current => current === undefined || current.pack_id !== targetPackId
          ? current
          : { ...current, is_subscribed: res.is_subscribed, subscriber_count: res.subscriber_count })
        setPhase('ready')
      }
      arkmeStickerPackStore.notifySubscriptionsChanged()
      if (sameTarget) {
        const nextRev = arkmeStickerPackStore.getSnapshot().subscriptionsRevision
        selfSubRevRef.current = nextRev
        if (!hadUnsyncedBeforeWrite && nextRev === writeStartRev + 1) {
          syncedSubRevRef.current = nextRev
        } else {
          needsReplay = true
        }
      }
    } catch (caught) {
      if (mountedRef.current && activeTargetRef.current === targetKey) {
        setActionError(caught instanceof Error ? caught.message : tr('表情包操作失败，请重试'))
      }
      if (arkmeStickerPackStore.getSnapshot().subscriptionsRevision > writeStartRev) {
        needsReplay = true
      }
    } finally {
      if (activeTargetRef.current === targetKey) {
        subBusyRef.current = false
      }
      if (mountedRef.current && activeTargetRef.current === targetKey) {
        setSubBusy(false)
        if (needsReplay || syncedSubRevRef.current < arkmeStickerPackStore.getSnapshot().subscriptionsRevision) {
          setSyncNonce(value => value + 1)
        }
      }
    }
  }

  if (phase === 'loading' && detail === undefined) {
    return <article
      style={styles.card}
      data-arkme-sticker-launch-card={packId}
      data-state="loading"
      onClick={event => { event.stopPropagation() }}
    >
      <div role="status" style={styles.stateMsg}>{tr('正在加载表情包卡片…')}</div>
      <div style={styles.actions}>
        <button
          type="button"
          style={styles.secondaryBtn}
          data-arkme-sticker-launch-primary={packId}
          onClick={openDetail}
        >{tr('查看详情')}</button>
      </div>
    </article>
  }

  if (phase === 'error' || detail === undefined) {
    return <article
      style={styles.card}
      data-arkme-sticker-launch-card={packId}
      data-state="error"
      onClick={event => { event.stopPropagation() }}
    >
      <div role="alert" style={styles.stateMsg}>{tr('表情包卡片加载失败，请重试或直接查看详情')}</div>
      <div style={styles.actions}>
        <button
          type="button"
          style={styles.secondaryBtn}
          data-arkme-sticker-launch-retry={packId}
          onClick={() => { setRetryNonce(value => value + 1) }}
        >{tr('重试')}</button>
        <button
          type="button"
          style={styles.primaryBtn}
          data-arkme-sticker-launch-primary={packId}
          onClick={openDetail}
        >{tr('查看详情')}</button>
      </div>
    </article>
  }

  if (detail.visibility_outcome !== 'full' || detail.manifest === undefined) {
    const degradedCopy = detail.visibility_outcome === 'degraded_private'
      ? tr('该表情包当前为私有，暂不可查看完整内容')
      : detail.visibility_outcome === 'degraded_revoked'
        ? tr('该表情包已违规下线')
        : tr('该表情包暂不可用')
    return <article
      style={styles.card}
      data-arkme-sticker-launch-card={packId}
      data-state={detail.visibility_outcome}
      onClick={event => { event.stopPropagation() }}
    >
      <div role="status" style={styles.stateMsg}>{degradedCopy}</div>
      <div style={styles.actions}>
        {detail.visibility_outcome === 'degraded_missing' && <button
          type="button"
          style={styles.secondaryBtn}
          data-arkme-sticker-launch-retry={packId}
          onClick={() => { setRetryNonce(value => value + 1) }}
        >{tr('重试')}</button>}
        <button
          type="button"
          style={styles.secondaryBtn}
          data-arkme-sticker-launch-primary={packId}
          onClick={openDetail}
        >{tr('查看详情')}</button>
      </div>
    </article>
  }

  const manifest = detail.manifest
  const sortedItems = [...manifest.items].sort((left, right) => left.sort_order - right.sort_order)
  const coverItem = sortedItems.find(item => item.sticker_id === manifest.cover_sticker_id) ?? sortedItems[0]
  const coverThumbUrl = safeStickerMediaUrl(coverItem?.thumb_url)
  const coverPreviewUrl = safeStickerMediaUrl(coverItem?.preview_url)
  const previewItems = sortedItems.slice(0, 4)
  const packName = manifest.name.trim() || detail.pack_id
  const initial = [...packName][0] || '表'
  const draftVersion = detail.is_author ? (detail.draft_version?.trim() || '') : ''
  const isAuthorDraft = detail.is_author && draftVersion !== ''
  const isAuthorPrivate = detail.is_author && detail.visibility !== 'public'
  const primaryLabel = isAuthorDraft
    ? tr('预览草稿 / 提审')
    : isAuthorPrivate
      ? tr('查看详情 / 上架市场')
      : tr('查看详情')
  const draftStatusText = isAuthorDraft && detail.draft_review_status
    ? getStickerPackDraftReviewStatusLabel(detail.draft_review_status)
    : ''

  return <article
    style={styles.card}
    data-arkme-sticker-launch-card={packId}
    data-state="ready"
    onClick={event => { event.stopPropagation() }}
  >
    <div style={styles.header}>
      <div style={styles.coverWrap}>
        <ArkmeStickerMedia
          isAnimated={coverItem?.is_animated === true}
          thumbUrl={coverThumbUrl}
          previewUrl={coverPreviewUrl}
          playAnimation={false}
          animateOnHover
          alt={packName}
          imgStyle={styles.coverImg}
          fallback={<span style={styles.coverFallback} aria-hidden>{initial}</span>}
        />
      </div>
      <div style={styles.metaCol}>
        <div style={styles.titleRow}>
          <span style={styles.name} data-arkme-sticker-launch-name="true">{packName}</span>
        </div>
        <div style={styles.badgeRow}>
          <span style={styles.badge} data-arkme-sticker-launch-mode="true">
            {packModeCountLabel(manifest.pack_mode, sortedItems.length)}
          </span>
          {isAuthorDraft ? <span
            style={{ ...styles.badge, ...styles.badgeDraft }}
            data-arkme-sticker-launch-badge="draft"
          >{draftStatusText !== ''
            ? tr('草稿 v{v0} · {v1}', { v0: draftVersion, v1: draftStatusText })
            : tr('草稿 v{v0}', { v0: draftVersion })}</span>
            : detail.visibility === 'public' ? <span
              style={{ ...styles.badge, ...styles.badgePublic }}
              data-arkme-sticker-launch-badge="public"
            >{tr('已公开')}</span>
              : detail.visibility === 'private' ? <span
                style={styles.badge}
                data-arkme-sticker-launch-badge="private"
              >{tr('私有')}</span>
                : null}
        </div>
      </div>
    </div>

    {previewItems.length > 0 && <div style={styles.previewGrid} data-arkme-sticker-launch-previews={packId}>
      {previewItems.map(item => {
        const label = item.caption?.trim() || item.sticker_id
        return <div key={item.sticker_id} style={styles.previewCell}>
          <ArkmeStickerMedia
            isAnimated={item.is_animated}
            thumbUrl={safeStickerMediaUrl(item.thumb_url)}
            previewUrl={safeStickerMediaUrl(item.preview_url)}
            playAnimation={false}
            animateOnHover
            showAnimatedBadge
            alt={label}
            style={{ width: '100%', height: '100%' }}
            imgStyle={styles.previewImg}
            imgDataAttrs={{ 'data-arkme-sticker-launch-thumb-id': item.sticker_id }}
            fallback={<span style={styles.previewFallback}>{label}</span>}
          />
        </div>
      })}
    </div>}

    {actionError !== '' && <div role="alert" style={styles.errorMsg}>{actionError}</div>}

    <div style={styles.actions}>
      <button
        type="button"
        style={styles.primaryBtn}
        data-arkme-sticker-launch-primary={packId}
        onClick={openDetail}
      >{primaryLabel}</button>
      <button
        type="button"
        style={{ ...styles.secondaryBtn, ...(detail.is_subscribed ? styles.addedBtn : {}) }}
        disabled={subBusy}
        data-arkme-sticker-launch-subscribe={packId}
        onClick={() => { void toggleSubscribe() }}
      >{subBusy ? tr('处理中…') : detail.is_subscribed ? tr('已添加') : tr('添加到表情栏')}</button>
    </div>
  </article>
}
