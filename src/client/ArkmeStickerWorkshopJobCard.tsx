// PARITY_SPEC: docs/feature-parity/sticker-p1-ux-closure.md (跨端对齐必读：产品红线、已下线项与实测避坑清单)
import { useEffect, useRef, useState, type CSSProperties } from 'react'
import {
  pickNewerStickerPackVersion,
  sanitizeStickerWorkshopJobQueryResponse,
  STICKER_WORKSHOP_JOB_DEFAULT_VISIBLE_LIMIT,
  type StickerPackLaunchRef,
  type StickerWorkshopJobItem,
  type StickerWorkshopJobQueryResponse,
  type StickerWorkshopJobReference,
} from '../sticker-pack-contract.js'
import { ArkmeClientError } from '../sdk/index.js'
import { callArkme } from './api.js'
import { ArkmeStickerMedia, safeStickerMediaUrl } from './ArkmeStickerMedia.js'
import { ArkmeStickerPackLaunchCard } from './ArkmeStickerPackLaunchCard.js'
import { arkmeTheme } from './arkme-theme.js'
import { tr, useArkmeLocale } from './locale.js'
import { arkmeStickerPackStore } from './sticker-pack-store.js'

export const STICKER_WORKSHOP_POLL_INTERVAL_MS = 3_000
export const STICKER_WORKSHOP_MAX_POLL_ATTEMPTS = 120
export const STICKER_WORKSHOP_MAX_CONSECUTIVE_ERRORS = 4
export const STICKER_WORKSHOP_MIN_PUBLISHABLE_ITEMS = 4

function isNonRetryableWorkshopError(caught: unknown): boolean {
  if (caught instanceof ArkmeClientError) {
    return caught.body.retryable === false
  }
  if (typeof caught === 'object' && caught !== null) {
    const record = caught as { retryable?: unknown; body?: unknown }
    if (record.retryable === false) return true
    if (
      typeof record.body === 'object'
      && record.body !== null
      && (record.body as { retryable?: unknown }).retryable === false
    ) {
      return true
    }
  }
  return false
}

function countReadyWorkshopItems(items: readonly StickerWorkshopJobItem[]): number {
  return items.filter(item => {
    const itemStatus = (item.status ?? '').trim().toLowerCase()
    if (itemStatus === 'ready' || itemStatus === 'succeeded' || itemStatus === 'completed' || itemStatus === 'done') return true
    if (
      itemStatus === 'failed'
      || itemStatus === 'canceled'
      || itemStatus === 'cancelled'
      || itemStatus === 'pending'
      || itemStatus === 'queued'
      || itemStatus === 'running'
      || itemStatus === 'generating'
      || itemStatus === 'processing'
    ) {
      return false
    }
    return (safeStickerMediaUrl(item.thumb_url) ?? safeStickerMediaUrl(item.preview_url) ?? safeStickerMediaUrl(item.image_url)) !== undefined
  }).length
}

export function isStickerWorkshopJobPublishReady(
  job: StickerWorkshopJobQueryResponse | undefined,
): job is StickerWorkshopJobQueryResponse & { pack_id: string } {
  if (job === undefined) return false
  const status = job.status.trim().toLowerCase()
  const publishStatus = (job.publish_status ?? '').trim().toLowerCase()
  const packId = (job.pack_id ?? '').trim()
  return (status === 'ready' || status === 'partial_ready' || status === 'succeeded')
    && publishStatus === 'succeeded'
    && job.has_pending_regenerations !== true
    && packId !== ''
}

export function isStickerWorkshopJobUnpublishablePartialReady(
  job: StickerWorkshopJobQueryResponse | undefined,
): boolean {
  if (job === undefined) return false
  const status = job.status.trim().toLowerCase()
  const publishStatus = (job.publish_status ?? '').trim().toLowerCase()
  if (publishStatus === 'succeeded' || publishStatus === 'pending' || publishStatus === 'publishing') return false
  if (job.has_pending_regenerations === true || job.is_preview_draft === true) return false

  const isPartialOutcome = status === 'partial_ready'
    || ((status === 'ready' || status === 'succeeded') && (job.failed_count ?? 0) > 0)
  if (!isPartialOutcome) return false

  const items = Array.isArray(job.items) ? job.items : []
  const readyFromItems = countReadyWorkshopItems(items)
  const readyCount = job.ready_count ?? job.completed_count ?? readyFromItems
  const baseItemsCount = Array.isArray(job.base_items) ? job.base_items.length : undefined
  const baseCount = job.base_item_count ?? baseItemsCount ?? 0
  const hasKnownBaseOrNewPack = baseItemsCount !== undefined || job.base_item_count !== undefined || (job.pack_id ?? '').trim() === ''
  const hasKnownCounts = job.ready_count !== undefined
    || job.completed_count !== undefined
    || items.length > 0
    || (job.failed_count ?? 0) > 0

  return hasKnownBaseOrNewPack && hasKnownCounts && (baseCount + readyCount) < STICKER_WORKSHOP_MIN_PUBLISHABLE_ITEMS
}

export function isStickerWorkshopJobTerminalFailure(
  job: StickerWorkshopJobQueryResponse | undefined,
): boolean {
  if (job === undefined) return false
  const status = job.status.trim().toLowerCase()
  const publishStatus = (job.publish_status ?? '').trim().toLowerCase()
  if (status === 'failed' || status === 'canceled' || status === 'cancelled') return true
  if (
    (status === 'ready' || status === 'partial_ready' || status === 'succeeded')
    && publishStatus === 'failed'
    && job.has_pending_regenerations !== true
  ) {
    return true
  }
  return false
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
    justifyContent: 'space-between',
    gap: 8,
    minWidth: 0,
  },
  title: {
    fontSize: 13.5,
    fontWeight: 600,
    color: arkmeTheme.text,
    overflow: 'hidden',
    textOverflow: 'ellipsis',
    whiteSpace: 'nowrap',
    minWidth: 0,
    flex: 1,
  },
  badge: {
    padding: '1px 7px',
    borderRadius: 999,
    fontSize: 11,
    lineHeight: '16px',
    background: arkmeTheme.accentSoft,
    color: arkmeTheme.accent,
    fontWeight: 500,
    flex: 'none',
  },
  badgeError: {
    background: 'rgba(229, 72, 77, .14)',
    color: arkmeTheme.danger,
  },
  badgeWarn: {
    background: 'rgba(245, 158, 11, .14)',
    color: '#b45309',
  },
  progressWrap: {
    display: 'flex',
    flexDirection: 'column',
    gap: 6,
  },
  progressTrack: {
    width: '100%',
    height: 6,
    borderRadius: 999,
    overflow: 'hidden',
    background: arkmeTheme.subtle,
  },
  progressFill: {
    height: '100%',
    borderRadius: 999,
    background: arkmeTheme.primaryAction,
    transition: 'width 240ms ease',
  },
  progressText: {
    fontSize: 12,
    lineHeight: '16px',
    color: arkmeTheme.secondary,
  },
  thumbGrid: {
    display: 'grid',
    gridTemplateColumns: 'repeat(4, minmax(0, 1fr))',
    gap: 6,
    padding: 6,
    borderRadius: 10,
    background: arkmeTheme.subtle,
  },
  thumbCell: {
    aspectRatio: '1 / 1',
    borderRadius: 8,
    overflow: 'hidden',
    background: arkmeTheme.layer2,
    display: 'grid',
    placeItems: 'center',
    padding: 4,
    boxSizing: 'border-box',
  },
  thumbImg: {
    width: '100%',
    height: '100%',
    objectFit: 'contain',
    display: 'block',
  },
  thumbFallback: {
    fontSize: 10.5,
    color: arkmeTheme.tertiary,
    textAlign: 'center',
    overflow: 'hidden',
    textOverflow: 'ellipsis',
    whiteSpace: 'nowrap',
    maxWidth: '100%',
  },
  errorText: {
    fontSize: 12.5,
    lineHeight: '18px',
    color: arkmeTheme.secondary,
  },
  actions: {
    display: 'flex',
    alignItems: 'center',
    gap: 8,
  },
  retryBtn: {
    padding: '6px 12px',
    borderRadius: 8,
    border: `1px solid ${arkmeTheme.borderSoft}`,
    background: arkmeTheme.layer2,
    color: arkmeTheme.text,
    fontSize: 12,
    fontWeight: 500,
    cursor: 'pointer',
  },
  expandBtn: {
    marginTop: 8,
    padding: '6px 12px',
    borderRadius: 9,
    border: `1px solid ${arkmeTheme.borderSoft}`,
    background: arkmeTheme.layer1,
    color: arkmeTheme.secondary,
    fontSize: 12,
    fontWeight: 500,
    cursor: 'pointer',
    alignSelf: 'flex-start',
  },
}

export interface ArkmeStickerWorkshopJobCardProps {
  jobId: string
  label?: string
  expectedCount?: number
  /** Explicit pack IDs already rendered by ArkmeStickerPackLaunchCard in the same message. */
  existingPackIds?: ReadonlySet<string>
  onOpenDetail: (packId: string, packVersion?: string) => void
  onPublishedPack?: (packId: string, packVersion?: string) => void
  pollIntervalMs?: number
  maxPollAttempts?: number
  maxConsecutiveErrors?: number
}

export function ArkmeStickerWorkshopJobCard({
  jobId,
  label,
  expectedCount,
  existingPackIds,
  onOpenDetail,
  onPublishedPack,
  pollIntervalMs = STICKER_WORKSHOP_POLL_INTERVAL_MS,
  maxPollAttempts = STICKER_WORKSHOP_MAX_POLL_ATTEMPTS,
  maxConsecutiveErrors = STICKER_WORKSHOP_MAX_CONSECUTIVE_ERRORS,
}: ArkmeStickerWorkshopJobCardProps) {
  useArkmeLocale()
  const [jobState, setJobState] = useState<{ forJobId: string; data: StickerWorkshopJobQueryResponse } | undefined>()
  const [pollError, setPollError] = useState('')
  const [timedOut, setTimedOut] = useState(false)
  const [retryNonce, setRetryNonce] = useState(0)

  const onPublishedPackRef = useRef(onPublishedPack)
  onPublishedPackRef.current = onPublishedPack
  const job = jobState?.forJobId === jobId ? jobState.data : undefined

  useEffect(() => {
    setJobState(current => current?.forJobId === jobId ? current : undefined)
    setPollError('')
    setTimedOut(false)

    let active = true
    let timerId: ReturnType<typeof setTimeout> | undefined
    let inFlightController: AbortController | undefined
    let attempts = 0
    let consecutiveErrors = 0
    let terminal = false

    const clearTimer = () => {
      if (timerId !== undefined) {
        clearTimeout(timerId)
        timerId = undefined
      }
    }

    const isVisible = () => typeof document === 'undefined' || document.visibilityState !== 'hidden'

    const scheduleNext = () => {
      clearTimer()
      if (!active || terminal || !isVisible()) return
      timerId = setTimeout(() => {
        timerId = undefined
        void pollOnce()
      }, pollIntervalMs)
    }

    const pollOnce = async () => {
      if (!active || terminal || !isVisible()) return
      if (inFlightController !== undefined) return
      clearTimer()

      if (attempts >= maxPollAttempts) {
        terminal = true
        setTimedOut(true)
        return
      }
      attempts += 1

      const controller = new AbortController()
      inFlightController = controller
      try {
        const raw = await callArkme<StickerWorkshopJobQueryResponse>(
          'sticker-workshop.jobs.query',
          { job_uid: jobId },
          controller.signal,
        )
        if (!active || controller.signal.aborted) return
        const normalized = sanitizeStickerWorkshopJobQueryResponse(raw, jobId)
        consecutiveErrors = 0
        setPollError('')
        setTimedOut(false)

        if (isStickerWorkshopJobPublishReady(normalized)) {
          terminal = true
          const readyPackId = normalized.pack_id.trim()
          const readyVersion = normalized.published_version?.trim() || ''
          arkmeStickerPackStore.notifyWorkshopJobCompleted({
            jobUid: normalized.job_uid || jobId,
            packId: readyPackId,
            ...(readyVersion === '' ? {} : { version: readyVersion }),
          })
          onPublishedPackRef.current?.(readyPackId, readyVersion === '' ? undefined : readyVersion)
          setJobState({ forJobId: jobId, data: normalized })
          return
        }

        setJobState({ forJobId: jobId, data: normalized })

        if (
          isStickerWorkshopJobTerminalFailure(normalized)
          || isStickerWorkshopJobUnpublishablePartialReady(normalized)
        ) {
          terminal = true
          return
        }

        if (attempts >= maxPollAttempts) {
          terminal = true
          setTimedOut(true)
          return
        }
        scheduleNext()
      } catch (caught) {
        if (!active || controller.signal.aborted) return
        const nonRetryable = isNonRetryableWorkshopError(caught)
        consecutiveErrors += 1
        const message = caught instanceof Error && caught.message.trim() !== ''
          ? caught.message.trim()
          : tr('制作进度查询失败，请点击重试')
        if (nonRetryable || consecutiveErrors >= maxConsecutiveErrors) {
          terminal = true
          setPollError(message)
          return
        }
        if (attempts >= maxPollAttempts) {
          terminal = true
          setTimedOut(true)
          return
        }
        scheduleNext()
      } finally {
        if (inFlightController === controller) {
          inFlightController = undefined
        }
      }
    }

    const handleVisibilityChange = () => {
      if (!active || terminal) return
      if (isVisible()) {
        if (inFlightController === undefined && timerId === undefined) {
          void pollOnce()
        }
      } else {
        clearTimer()
      }
    }

    if (typeof document !== 'undefined') {
      document.addEventListener('visibilitychange', handleVisibilityChange)
    }

    if (isVisible()) {
      void pollOnce()
    }

    return () => {
      active = false
      clearTimer()
      inFlightController?.abort()
      if (typeof document !== 'undefined') {
        document.removeEventListener('visibilitychange', handleVisibilityChange)
      }
    }
  }, [jobId, retryNonce, pollIntervalMs, maxPollAttempts, maxConsecutiveErrors])

  const publishReady = isStickerWorkshopJobPublishReady(job)
  if (publishReady) {
    const readyPackId = job.pack_id.trim()
    if (existingPackIds?.has(readyPackId)) return null
    const publishedVersion = job.published_version?.trim() || ''
    return <ArkmeStickerPackLaunchCard
      packId={readyPackId}
      {...(publishedVersion === '' ? {} : { packVersion: publishedVersion })}
      onOpenDetail={onOpenDetail}
    />
  }

  const packName = job?.pack_name?.trim() || label?.trim() || tr('表情包')
  const jobStatus = (job?.status ?? '').trim().toLowerCase()
  const publishStatus = (job?.publish_status ?? '').trim().toLowerCase()
  const isCanceled = jobStatus === 'canceled' || jobStatus === 'cancelled'
  const isTerminalFailure = isStickerWorkshopJobTerminalFailure(job)
  const isUnpublishablePartial = isStickerWorkshopJobUnpublishablePartialReady(job)

  const rawItems = Array.isArray(job?.items) ? job.items : []
  const sortedItems = [...rawItems]
    .map((item, idx) => ({ item, idx }))
    .sort((left, right) => (left.item.sort_order ?? left.item.index ?? left.idx) - (right.item.sort_order ?? right.item.index ?? right.idx))
    .map(entry => entry.item)

  const readyThumbItems = sortedItems
    .map((item, idx) => {
      const itemStatus = (item.status ?? '').trim().toLowerCase()
      if (itemStatus === 'failed' || itemStatus === 'canceled' || itemStatus === 'cancelled') return undefined
      const thumbUrl = safeStickerMediaUrl(item.thumb_url)
      const previewUrl = safeStickerMediaUrl(item.preview_url) ?? safeStickerMediaUrl(item.image_url)
      const staticSrc = thumbUrl ?? previewUrl
      if (staticSrc === undefined) return undefined
      return {
        key: item.sticker_id || item.item_id || `item-${String(item.sort_order ?? item.index ?? idx)}`,
        caption: item.caption?.trim() || '',
        isAnimated: item.is_animated === true,
        thumbUrl: staticSrc,
        previewUrl,
      }
    })
    .filter((entry): entry is NonNullable<typeof entry> => entry !== undefined)
    .slice(0, 8)

  const readyItemCount = countReadyWorkshopItems(sortedItems)
  const completedCount = job?.ready_count ?? job?.completed_count ?? readyItemCount
  const totalCount = job?.total_count !== undefined && job.total_count > 0
    ? job.total_count
    : sortedItems.length > 0
      ? Math.max(sortedItems.length, expectedCount ?? 0)
      : expectedCount
  const clampedCompleted = totalCount !== undefined ? Math.min(completedCount, totalCount) : completedCount

  if (isTerminalFailure) {
    const failureText = job?.error_message?.trim()
      || (isCanceled ? tr('本次表情包制作已取消') : tr('表情包制作未能完成，请重试或重新发起制作'))
    return <article
      style={styles.card}
      data-arkme-workshop-job-card={jobId}
      data-state={isCanceled ? 'canceled' : 'failed'}
      onClick={event => { event.stopPropagation() }}
    >
      <div style={styles.header}>
        <span style={styles.title} data-arkme-workshop-job-title="true">{packName}</span>
        <span
          style={{ ...styles.badge, ...(isCanceled ? styles.badgeWarn : styles.badgeError) }}
          data-arkme-workshop-job-status={isCanceled ? 'canceled' : 'failed'}
        >{isCanceled ? tr('已取消') : tr('制作失败')}</span>
      </div>
      <div role="alert" style={styles.errorText} data-arkme-workshop-job-error="true">{failureText}</div>
    </article>
  }

  if (isUnpublishablePartial) {
    const partialMsg = job?.error_message?.trim()
      || (totalCount !== undefined && totalCount > 0
        ? tr('仅成功生成 {v0}/{v1} 张（至少需要 {v2} 张才能写入「我的创作」），请重新发起制作或补画失败贴纸', {
          v0: String(clampedCompleted),
          v1: String(totalCount),
          v2: String(STICKER_WORKSHOP_MIN_PUBLISHABLE_ITEMS),
        })
        : tr('仅成功生成 {v0} 张（至少需要 {v1} 张才能写入「我的创作」），请重新发起制作或补画失败贴纸', {
          v0: String(clampedCompleted),
          v1: String(STICKER_WORKSHOP_MIN_PUBLISHABLE_ITEMS),
        }))
    return <article
      style={styles.card}
      data-arkme-workshop-job-card={jobId}
      data-state="partial_failed"
      onClick={event => { event.stopPropagation() }}
    >
      <div style={styles.header}>
        <span style={styles.title} data-arkme-workshop-job-title="true">{packName}</span>
        <span
          style={{ ...styles.badge, ...styles.badgeWarn }}
          data-arkme-workshop-job-status="partial_failed"
        >{tr('部分失败')}</span>
      </div>
      <div role="alert" style={styles.errorText} data-arkme-workshop-job-error="true">{partialMsg}</div>
      {readyThumbItems.length > 0 && <div style={styles.thumbGrid} data-arkme-workshop-job-thumbs={jobId}>
        {readyThumbItems.map(item => <div key={item.key} style={styles.thumbCell}>
          <ArkmeStickerMedia
            isAnimated={item.isAnimated}
            thumbUrl={item.thumbUrl}
            previewUrl={item.previewUrl}
            playAnimation={false}
            animateOnHover={false}
            showAnimatedBadge={item.isAnimated}
            alt={item.caption || item.key}
            style={{ width: '100%', height: '100%' }}
            imgStyle={styles.thumbImg}
            imgDataAttrs={{ 'data-arkme-workshop-job-thumb-id': item.key }}
            fallback={<span style={styles.thumbFallback}>{item.caption || item.key}</span>}
          />
        </div>)}
      </div>}
      <div style={styles.actions}>
        <button
          type="button"
          style={styles.retryBtn}
          data-arkme-workshop-job-retry={jobId}
          onClick={() => { setRetryNonce(value => value + 1) }}
        >{tr('刷新状态')}</button>
      </div>
    </article>
  }

  const isGenerationDone = jobStatus === 'ready' || jobStatus === 'partial_ready' || jobStatus === 'succeeded'
  const isExplicitPublishing = publishStatus === 'pending' || publishStatus === 'publishing'
  const isImplicitPublishing = isGenerationDone
    && job?.has_pending_regenerations !== true
    && (publishStatus === '' || publishStatus === 'none')
    && (jobStatus === 'ready' || jobStatus === 'succeeded')
  const isPublishing = isGenerationDone
    && job?.is_preview_draft !== true
    && (isExplicitPublishing || isImplicitPublishing)

  const progressText = isPublishing
    ? tr('生成完成，正在写入「我的创作」…')
    : totalCount !== undefined && totalCount > 0
      ? tr('已完成 {v0}/{v1} 张', { v0: String(clampedCompleted), v1: String(totalCount) })
      : clampedCompleted > 0
        ? tr('已完成 {v0} 张', { v0: String(clampedCompleted) })
        : tr('正在策划并生成表情…')

  const progressPercent = isPublishing
    ? 95
    : totalCount !== undefined && totalCount > 0
      ? Math.max(8, Math.min(95, Math.round((clampedCompleted / totalCount) * 100)))
      : clampedCompleted > 0
        ? 50
        : 12

  const stateAttr = pollError !== ''
    ? 'error'
    : timedOut
      ? 'timeout'
      : isPublishing
        ? 'publishing'
        : 'in_progress'

  return <article
    style={styles.card}
    data-arkme-workshop-job-card={jobId}
    data-state={stateAttr}
    onClick={event => { event.stopPropagation() }}
  >
    <div style={styles.header}>
      <span style={styles.title} data-arkme-workshop-job-title="true">
        {tr('✨ 正在制作 · {v0}', { v0: packName })}
      </span>
      <span
        style={{
          ...styles.badge,
          ...(pollError !== '' ? styles.badgeError : timedOut ? styles.badgeWarn : {}),
        }}
        data-arkme-workshop-job-status={stateAttr}
      >{pollError !== '' ? tr('查询中断') : timedOut ? tr('已暂停刷新') : isPublishing ? tr('写入中') : tr('制作中')}</span>
    </div>

    <div style={styles.progressWrap}>
      <div
        role="progressbar"
        aria-valuemin={0}
        aria-valuemax={100}
        aria-valuenow={progressPercent}
        aria-label={progressText}
        style={styles.progressTrack}
        data-arkme-workshop-job-progress-bar={jobId}
      >
        <div style={{ ...styles.progressFill, width: `${String(progressPercent)}%` }} />
      </div>
      <div role="status" style={styles.progressText} data-arkme-workshop-job-progress={jobId}>
        {progressText}
      </div>
    </div>

    {readyThumbItems.length > 0 && <div style={styles.thumbGrid} data-arkme-workshop-job-thumbs={jobId}>
      {readyThumbItems.map(item => <div key={item.key} style={styles.thumbCell}>
        <ArkmeStickerMedia
          isAnimated={item.isAnimated}
          thumbUrl={item.thumbUrl}
          previewUrl={item.previewUrl}
          playAnimation={false}
          animateOnHover={false}
          showAnimatedBadge={item.isAnimated}
          alt={item.caption || item.key}
          style={{ width: '100%', height: '100%' }}
          imgStyle={styles.thumbImg}
          imgDataAttrs={{ 'data-arkme-workshop-job-thumb-id': item.key }}
          fallback={<span style={styles.thumbFallback}>{item.caption || item.key}</span>}
        />
      </div>)}
    </div>}

    {pollError !== '' && <div role="alert" style={styles.errorText} data-arkme-workshop-job-error="true">
      {pollError}
    </div>}

    {timedOut && pollError === '' && <div role="status" style={styles.errorText} data-arkme-workshop-job-timeout="true">
      {tr('制作耗时较长，已暂停自动轮询，点击重试可继续查看最新进度')}
    </div>}

    {(pollError !== '' || timedOut) && <div style={styles.actions}>
      <button
        type="button"
        style={styles.retryBtn}
        data-arkme-workshop-job-retry={jobId}
        onClick={() => { setRetryNonce(value => value + 1) }}
      >{tr('重试')}</button>
    </div>}
  </article>
}

export interface ArkmeStickerWorkshopJobCardListProps {
  refs: readonly StickerWorkshopJobReference[]
  keyPrefix: string
  existingPackIds?: ReadonlySet<string>
  onOpenDetail: (packId: string, packVersion?: string) => void
  onPublishedPack?: (packId: string, packVersion?: string) => void
  initialVisibleCount?: number
}

export function ArkmeStickerWorkshopJobCardList({
  refs,
  keyPrefix,
  existingPackIds,
  onOpenDetail,
  onPublishedPack,
  initialVisibleCount = STICKER_WORKSHOP_JOB_DEFAULT_VISIBLE_LIMIT,
}: ArkmeStickerWorkshopJobCardListProps) {
  useArkmeLocale()
  const [expanded, setExpanded] = useState(false)
  if (refs.length === 0) return null
  const visibleLimit = Math.max(1, Math.trunc(initialVisibleCount))
  const visibleRefs = expanded || refs.length <= visibleLimit ? refs : refs.slice(0, visibleLimit)
  const hiddenCount = refs.length - visibleRefs.length

  return <>
    {visibleRefs.map(ref => <ArkmeStickerWorkshopJobCard
      key={`${keyPrefix}:workshop-job:${ref.jobId}`}
      jobId={ref.jobId}
      {...(ref.label === undefined ? {} : { label: ref.label })}
      {...(ref.expectedCount === undefined ? {} : { expectedCount: ref.expectedCount })}
      {...(existingPackIds === undefined ? {} : { existingPackIds })}
      onOpenDetail={onOpenDetail}
      {...(onPublishedPack === undefined ? {} : { onPublishedPack })}
    />)}
    {hiddenCount > 0 && <button
      type="button"
      style={styles.expandBtn}
      data-arkme-workshop-jobs-expand="true"
      onClick={event => {
        event.stopPropagation()
        setExpanded(true)
      }}
    >{tr('展开其余 {v0} 个制作任务', { v0: String(hiddenCount) })}</button>}
  </>
}

export interface ArkmeMessageStickerCardsProps {
  launchRefs: readonly StickerPackLaunchRef[]
  workshopJobRefs: readonly StickerWorkshopJobReference[]
  keyPrefix: string
  onOpenDetail: (packId: string, packVersion?: string) => void
  initialVisibleJobCount?: number
}

/**
 * Coordinates explicit sticker-pack launch cards and live async workshop job cards
 * for a single assistant message. When an edit job finishes with a newer published
 * version for a pack already referenced in the same message, the existing launch card
 * upgrades to the newly published version before the job card collapses, guaranteeing
 * a single deduplicated card pointing to the latest published result.
 */
export function ArkmeMessageStickerCards({
  launchRefs,
  workshopJobRefs,
  keyPrefix,
  onOpenDetail,
  initialVisibleJobCount = STICKER_WORKSHOP_JOB_DEFAULT_VISIBLE_LIMIT,
}: ArkmeMessageStickerCardsProps) {
  const [publishedVersionsByPackId, setPublishedVersionsByPackId] = useState<Readonly<Record<string, string>>>({})
  const prevKeyPrefixRef = useRef(keyPrefix)

  useEffect(() => {
    if (prevKeyPrefixRef.current !== keyPrefix) {
      prevKeyPrefixRef.current = keyPrefix
      setPublishedVersionsByPackId({})
    }
  }, [keyPrefix])

  if (launchRefs.length === 0 && workshopJobRefs.length === 0) return null

  const activeVersionOverrides = prevKeyPrefixRef.current === keyPrefix ? publishedVersionsByPackId : {}
  const explicitVersionByPackId = new Map(launchRefs.map(ref => [ref.packId, ref.packVersion]))
  const explicitPackIds = launchRefs.length > 0 && workshopJobRefs.length > 0
    ? new Set(launchRefs.map(ref => ref.packId))
    : undefined

  return <>
    {launchRefs.map(ref => {
      const effectiveVersion = pickNewerStickerPackVersion(ref.packVersion, activeVersionOverrides[ref.packId])
      return <ArkmeStickerPackLaunchCard
        key={`${keyPrefix}:sticker:${ref.packId}`}
        packId={ref.packId}
        {...(effectiveVersion === undefined ? {} : { packVersion: effectiveVersion })}
        onOpenDetail={onOpenDetail}
      />
    })}
    <ArkmeStickerWorkshopJobCardList
      refs={workshopJobRefs}
      keyPrefix={keyPrefix}
      {...(explicitPackIds === undefined ? {} : { existingPackIds: explicitPackIds })}
      onOpenDetail={onOpenDetail}
      initialVisibleCount={initialVisibleJobCount}
      onPublishedPack={(packId, packVersion) => {
        const cleanVersion = packVersion?.trim() || ''
        if (cleanVersion === '') return
        setPublishedVersionsByPackId(current => {
          const baseline = pickNewerStickerPackVersion(explicitVersionByPackId.get(packId), current[packId])
          const winner = pickNewerStickerPackVersion(baseline, cleanVersion)
          if (winner === undefined || winner === baseline || winner === current[packId]) return current
          return { ...current, [packId]: winner }
        })
      }}
    />
  </>
}
