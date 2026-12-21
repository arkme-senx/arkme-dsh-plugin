// PARITY_SPEC: docs/feature-parity/background-sound-progressive-status.md@v1
import type {
  ArkmeMessageSnapshotDetail,
  ArkmeTimelineItem,
} from '../types.js'
import type { ArkmeChatTimelineSourceDeltaSnapshot } from './chat-directory-store.js'

export const DEFAULT_MAX_SNAPSHOT_TARGET_REFRESHES = 20
export const DEFAULT_MAX_SNAPSHOT_BROAD_REFRESHES = 5
export const DEFAULT_SNAPSHOT_TRANSIENT_RETRY_DELAY_MS = 1_500

export interface ArkmeMessageSnapshotDialogState {
  item: ArkmeTimelineItem
  actionRef: string
  detail?: ArkmeMessageSnapshotDetail
  loading: boolean
  loadError?: string
  redactPreview?: boolean
}

export interface ArkmeMessageSnapshotLiveSignalInput {
  sourceIsChat: boolean
  item: Pick<ArkmeTimelineItem, 'itemUid' | 'timelineItemKey'> | undefined
  chatDelta: ArkmeChatTimelineSourceDeltaSnapshot
  itemChangeVersion: number
  chatUiRevision: number
  sourceProjectionRevision: number
}

/**
 * Two-channel live signal separating exact target-message events from broader
 * conversation/account invalidations so broad churn can never starve target updates.
 */
export interface ArkmeMessageSnapshotLiveSignal {
  /** Monotonic target-message signal (P2.2 syncChanges + target timeline-changed, or personal record revision). */
  targetSignal: string
  /**
   * Present only while the target message is currently in `chatDelta.items`.
   * Disappearing from that rolling window when unrelated messages publish must never trigger a refresh.
   */
  observedTargetItemSig?: string
  /**
   * Independent authoritative target-deletion signal (self delete or group-owner withdrawal).
   * Immediately cancels in-flight reads and invalidates/closes the snapshot regardless of background
   * sound convergence or refresh budget.
   */
  targetDeleted?: boolean
  /** Broader conversation/account fallback signal (full invalidation / sync reset / UI revisions). */
  broadSignal: string
}

export function arkmeMessageSnapshotLiveSignal(input: ArkmeMessageSnapshotLiveSignalInput): ArkmeMessageSnapshotLiveSignal {
  if (!input.sourceIsChat) {
    // Personal record sources have no per-message chat delta channel; grant them the full target budget.
    return {
      targetSignal: `record:${String(input.sourceProjectionRevision)}`,
      broadSignal: 'record-broad',
    }
  }
  const targetKey = input.item?.timelineItemKey?.trim() ?? ''
  const targetUid = input.item?.itemUid.trim() ?? ''
  const syncChange = targetKey === '' ? undefined : input.chatDelta.syncChanges?.get(targetKey)
  const syncSig = syncChange === undefined
    ? ''
    : `${String(syncChange.revision)}:${String(syncChange.version)}:${String(syncChange.item?.textContent.length ?? -1)}`
  const matchedItem = (targetKey === '' && targetUid === '')
    ? undefined
    : input.chatDelta.items.find(candidate =>
      (targetKey !== '' && candidate.timelineItemKey === targetKey)
      || (targetUid !== '' && candidate.itemUid === targetUid))
  const observedTargetItemSig = matchedItem === undefined
    ? undefined
    : `${String(matchedItem.status)}:${String(matchedItem.textContent.length)}:${matchedItem.messageActionRef ?? ''}`
  const targetDeleted = targetKey !== ''
    && (input.chatDelta.removedItemKeys.includes(targetKey)
      || (syncChange !== undefined && syncChange.item === undefined))
  const fullInvalidation = input.chatDelta.fullInvalidationRevision ?? 0
  const syncReset = input.chatDelta.syncReset?.access ?? ''
  return {
    targetSignal: `chat-target:${syncSig}|${String(input.itemChangeVersion)}`,
    ...(observedTargetItemSig === undefined ? {} : { observedTargetItemSig }),
    ...(targetDeleted ? { targetDeleted: true } : {}),
    broadSignal: `chat-broad:${String(fullInvalidation)}|${syncReset}|${String(input.chatUiRevision)}`,
  }
}

export function arkmeSnapshotHasUnresolvedBackground(
  detail: Pick<ArkmeMessageSnapshotDetail, 'backgroundSound' | 'backgroundSoundUnresolved'> | undefined,
): boolean {
  if (detail === undefined) return false
  return detail.backgroundSound === 'uploading'
    || detail.backgroundSound === 'failed'
    || detail.backgroundSoundUnresolved === true
}

/**
 * Classifies deterministic non-retryable snapshot errors (access denied, privacy lock, deleted/not found,
 * account changed, or record/chat business rejections) so silent refresh immediately clears stale detail
 * and redacts cached preview text via `onError`.
 */
export function isNonRetryableSnapshotError(error: unknown): boolean {
  if (error === null || typeof error !== 'object') return false
  const record = error as { retryable?: unknown; code?: unknown; httpStatus?: unknown; status?: unknown; body?: unknown }
  const body = record.body !== null && typeof record.body === 'object'
    ? record.body as { retryable?: unknown; code?: unknown }
    : undefined
  if (body?.retryable === false || record.retryable === false) return true
  const code = typeof body?.code === 'string'
    ? body.code
    : typeof record.code === 'string'
      ? record.code
      : ''
  if (code === 'arkme-code-40001'
    || code === 'arkme-code-2001'
    || code === 'arkme-code-2002'
    || code === 'arkme-code-1000') {
    return true
  }
  const status = typeof record.httpStatus === 'number'
    ? record.httpStatus
    : typeof record.status === 'number'
      ? record.status
      : undefined
  return status === 401 || status === 403 || status === 404
}

/** Strips cached text/title/context/location while retaining only identity/action refs needed to retry or reconcile. */
export function redactArkmeSnapshotItem(item: ArkmeTimelineItem): ArkmeTimelineItem {
  const { captureContext: _capture, locationCapture: _location, ...rest } = item
  return {
    ...rest,
    title: '',
    textContent: '',
  }
}

export function beginArkmeMessageSnapshotLoad(
  item: ArkmeTimelineItem,
  actionRef: string,
  redacted = false,
): ArkmeMessageSnapshotDialogState {
  if (redacted) {
    return { item: redactArkmeSnapshotItem(item), actionRef, loading: true, redactPreview: true }
  }
  const { captureContext: _capture, locationCapture: _location, ...preview } = item
  return { item: preview, actionRef, loading: true }
}

export function applyArkmeMessageSnapshotDetail(
  current: ArkmeMessageSnapshotDialogState | undefined,
  actionRef: string,
  detail: ArkmeMessageSnapshotDetail,
): ArkmeMessageSnapshotDialogState | undefined {
  if (current === undefined || current.actionRef !== actionRef) return current
  const { loadError: _loadError, redactPreview: _redactPreview, ...rest } = current
  const preservedPlayback = detail.backgroundSound === 'available'
    && detail.backgroundSoundUnresolved === true
    && detail.backgroundSoundPlayback === undefined
    && current.detail?.backgroundSound === 'available'
    && current.detail.backgroundSoundPlayback !== undefined
    ? current.detail.backgroundSoundPlayback
    : undefined
  return {
    ...rest,
    detail: preservedPlayback === undefined
      ? detail
      : { ...detail, backgroundSoundPlayback: preservedPlayback },
    loading: false,
  }
}

export function applyArkmeMessageSnapshotError(
  current: ArkmeMessageSnapshotDialogState | undefined,
  actionRef: string,
  caught: unknown,
  message: string,
): ArkmeMessageSnapshotDialogState | undefined {
  if (current === undefined || current.actionRef !== actionRef) return current
  const redact = current.redactPreview === true || isNonRetryableSnapshotError(caught)
  const { detail: _clearedDetail, ...rest } = current
  return {
    ...rest,
    item: redact ? redactArkmeSnapshotItem(rest.item) : rest.item,
    loading: false,
    loadError: message,
    ...(redact ? { redactPreview: true } : {}),
  }
}

export type ArkmeSnapshotDetailFetcher = (
  sourceRef: string,
  actionRef: string,
  signal: AbortSignal,
) => Promise<ArkmeMessageSnapshotDetail>

export interface ArkmeMessageSnapshotOpenParams {
  sourceRef: string
  actionRef: string
  liveSignal: ArkmeMessageSnapshotLiveSignal
  fetchDetail: ArkmeSnapshotDetailFetcher
  isActive: () => boolean
  onDetail: (detail: ArkmeMessageSnapshotDetail) => void
  onError: (error: unknown) => void
  onTargetDeleted: () => void
}

export interface ArkmeMessageSnapshotObserveParams {
  active: boolean
  sourceRef: string | undefined
  actionRef: string | undefined
  liveSignal: ArkmeMessageSnapshotLiveSignal
  hasUnresolvedBackground: boolean | undefined
  fetchDetail: ArkmeSnapshotDetailFetcher
  isActive: () => boolean
  onDetail: (detail: ArkmeMessageSnapshotDetail) => void
  onError: (error: unknown) => void
  onTargetDeleted: () => void
}

type RefreshChannel = 'target' | 'broad'

interface RefreshControllerOptions {
  maxTargetRefreshes?: number
  maxBroadRefreshes?: number
  transientRetryDelayMs?: number
}

/**
 * Single-owner, purely event-driven live-refresh coordinator for the message snapshot dialog.
 * - Strictly monotonic generations discard stale responses across reopen/close/switch.
 * - Treats authoritative target deletion (`targetDeleted`) as an immediate cancellation/invalidation
 *   signal regardless of in-flight reads, background sound convergence, or refresh budget.
 * - Separates target-message refresh budget from broad account/window refresh budget so
 *   unrelated invalidations never starve target updates.
 * - Zero polling timers: commits authoritative responses directly; on silent refresh error,
 *   non-retryable rejections close and invoke `onError`, while retryable transient failures
 *   keep the current view and wait for the next push event.
 */
export class ArkmeMessageSnapshotRefreshController {
  private readonly maxTargetRefreshes: number
  private readonly maxBroadRefreshes: number
  private readonly transientRetryDelayMs: number

  private generation = 0
  private activeRequest: { controller: AbortController; kind: 'open' | 'silent'; channel?: RefreshChannel } | undefined
  private activeTarget: { sourceRef: string; actionRef: string } | undefined
  private hasUnresolvedBackground: boolean | undefined

  private latestTargetToken = ''
  private lastSucceededTargetToken = ''
  private lastAttemptedTargetToken = ''
  private lastObservedTargetItemSig: string | undefined
  private targetItemChangeCount = 0

  private latestBroadToken = ''
  private lastSucceededBroadToken = ''
  private lastAttemptedBroadToken = ''

  private targetRefreshCount = 0
  private broadRefreshCount = 0
  private retryTimer: ReturnType<typeof globalThis.setTimeout> | undefined
  private retriedSameToken = false
  private latestCallbacks: {
    fetchDetail: ArkmeSnapshotDetailFetcher
    isActive: () => boolean
    onDetail: (detail: ArkmeMessageSnapshotDetail) => void
    onError: (error: unknown) => void
    onTargetDeleted: () => void
  } | undefined

  constructor(options: RefreshControllerOptions = {}) {
    this.maxTargetRefreshes = Math.max(1, Math.trunc(options.maxTargetRefreshes ?? DEFAULT_MAX_SNAPSHOT_TARGET_REFRESHES))
    this.maxBroadRefreshes = Math.max(1, Math.trunc(options.maxBroadRefreshes ?? DEFAULT_MAX_SNAPSHOT_BROAD_REFRESHES))
    this.transientRetryDelayMs = Math.max(0, Math.trunc(options.transientRetryDelayMs ?? DEFAULT_SNAPSHOT_TRANSIENT_RETRY_DELAY_MS))
  }

  open(params: ArkmeMessageSnapshotOpenParams): void {
    this.close()
    if (params.liveSignal.targetDeleted === true) {
      if (params.isActive()) params.onTargetDeleted()
      return
    }
    const generation = this.generation
    const controller = new AbortController()
    this.activeTarget = { sourceRef: params.sourceRef, actionRef: params.actionRef }
    this.activeRequest = { controller, kind: 'open' }
    this.hasUnresolvedBackground = undefined
    this.lastObservedTargetItemSig = params.liveSignal.observedTargetItemSig
    this.targetItemChangeCount = 0
    const initialTarget = this.composeTargetToken(params.liveSignal.targetSignal)
    this.latestTargetToken = initialTarget
    this.lastSucceededTargetToken = initialTarget
    this.lastAttemptedTargetToken = initialTarget
    this.latestBroadToken = params.liveSignal.broadSignal
    this.lastSucceededBroadToken = params.liveSignal.broadSignal
    this.lastAttemptedBroadToken = params.liveSignal.broadSignal
    this.targetRefreshCount = 0
    this.broadRefreshCount = 0
    this.latestCallbacks = {
      fetchDetail: params.fetchDetail,
      isActive: params.isActive,
      onDetail: params.onDetail,
      onError: params.onError,
      onTargetDeleted: params.onTargetDeleted,
    }

    void params.fetchDetail(params.sourceRef, params.actionRef, controller.signal).then(detail => {
      if (this.generation !== generation || controller.signal.aborted || !params.isActive()) return
      if (this.activeRequest?.controller === controller) this.activeRequest = undefined
      this.hasUnresolvedBackground = arkmeSnapshotHasUnresolvedBackground(detail)
      params.onDetail(detail)
      if (this.hasUnresolvedBackground) {
        this.maybeTriggerNextRefresh(generation)
        if (this.activeRequest === undefined && detail.backgroundSound === 'available' && detail.backgroundSoundUnresolved === true) {
          this.scheduleSameTokenRetry(generation, 'target')
        }
      }
    }).catch(caught => {
      if (this.generation !== generation || controller.signal.aborted || !params.isActive()) return
      this.close()
      params.onError(caught)
    })
  }

  observe(params: ArkmeMessageSnapshotObserveParams): void {
    if (!params.active || params.sourceRef === undefined || params.actionRef === undefined) {
      if (this.activeTarget !== undefined) this.close()
      return
    }
    if (this.activeTarget === undefined
      || this.activeTarget.sourceRef !== params.sourceRef
      || this.activeTarget.actionRef !== params.actionRef) {
      return
    }
    if (params.liveSignal.targetDeleted === true) {
      const stillActive = params.isActive()
      this.close()
      if (stillActive) params.onTargetDeleted()
      return
    }
    if (params.liveSignal.observedTargetItemSig !== undefined) {
      if (this.lastObservedTargetItemSig !== undefined
        && this.lastObservedTargetItemSig !== params.liveSignal.observedTargetItemSig) {
        this.targetItemChangeCount += 1
      }
      this.lastObservedTargetItemSig = params.liveSignal.observedTargetItemSig
    }
    this.latestTargetToken = this.composeTargetToken(params.liveSignal.targetSignal)
    this.latestBroadToken = params.liveSignal.broadSignal
    this.latestCallbacks = {
      fetchDetail: params.fetchDetail,
      isActive: params.isActive,
      onDetail: params.onDetail,
      onError: params.onError,
      onTargetDeleted: params.onTargetDeleted,
    }
    if (params.hasUnresolvedBackground !== undefined) {
      this.hasUnresolvedBackground = params.hasUnresolvedBackground
    }
    if (this.hasUnresolvedBackground !== true || this.activeRequest !== undefined) return
    this.maybeTriggerNextRefresh(this.generation)
  }

  close(): void {
    this.generation += 1
    this.cancelRetryTimer()
    this.retriedSameToken = false
    this.activeRequest?.controller.abort()
    this.activeRequest = undefined
    this.activeTarget = undefined
    this.hasUnresolvedBackground = undefined
    this.latestTargetToken = ''
    this.lastSucceededTargetToken = ''
    this.lastAttemptedTargetToken = ''
    this.lastObservedTargetItemSig = undefined
    this.targetItemChangeCount = 0
    this.latestBroadToken = ''
    this.lastSucceededBroadToken = ''
    this.lastAttemptedBroadToken = ''
    this.targetRefreshCount = 0
    this.broadRefreshCount = 0
    this.latestCallbacks = undefined
  }

  private cancelRetryTimer(): void {
    if (this.retryTimer !== undefined) {
      globalThis.clearTimeout(this.retryTimer)
      this.retryTimer = undefined
    }
  }

  private hasRefreshBudget(channel: RefreshChannel): boolean {
    return channel === 'target'
      ? this.targetRefreshCount < this.maxTargetRefreshes
      : this.broadRefreshCount < this.maxBroadRefreshes
  }

  private scheduleSameTokenRetry(generation: number, channel: RefreshChannel): void {
    if (this.generation !== generation || this.activeRequest !== undefined || this.retryTimer !== undefined) return
    if (this.hasUnresolvedBackground !== true || this.retriedSameToken || !this.hasRefreshBudget(channel)) return
    this.retriedSameToken = true
    this.retryTimer = globalThis.setTimeout(() => {
      this.retryTimer = undefined
      if (this.generation !== generation || this.activeRequest !== undefined || this.hasUnresolvedBackground !== true) return
      this.startSilentRefresh(generation, channel)
    }, this.transientRetryDelayMs)
  }

  private composeTargetToken(targetSignal: string): string {
    return `${targetSignal}#${String(this.targetItemChangeCount)}`
  }

  private selectPendingChannel(): RefreshChannel | undefined {
    const targetPending = this.latestTargetToken !== this.lastSucceededTargetToken
      && this.latestTargetToken !== this.lastAttemptedTargetToken
    if (targetPending && this.targetRefreshCount < this.maxTargetRefreshes) return 'target'
    const broadPending = this.latestBroadToken !== this.lastSucceededBroadToken
      && this.latestBroadToken !== this.lastAttemptedBroadToken
    if (broadPending && this.broadRefreshCount < this.maxBroadRefreshes) return 'broad'
    return undefined
  }

  private maybeTriggerNextRefresh(generation: number): void {
    if (this.generation !== generation || this.activeRequest !== undefined || this.hasUnresolvedBackground !== true) return
    const channel = this.selectPendingChannel()
    if (channel === undefined) return
    this.startSilentRefresh(generation, channel)
  }

  private startSilentRefresh(generation: number, channel: RefreshChannel): void {
    if (this.generation !== generation || this.activeTarget === undefined || this.latestCallbacks === undefined) return
    if (this.hasUnresolvedBackground !== true || this.activeRequest !== undefined) return
    if (!this.hasRefreshBudget(channel)) return
    const { sourceRef, actionRef } = this.activeTarget
    const callbacks = this.latestCallbacks
    if (!callbacks.isActive()) return

    this.cancelRetryTimer()
    if (channel === 'target') this.targetRefreshCount += 1
    else this.broadRefreshCount += 1

    const attemptedTarget = this.latestTargetToken
    const attemptedBroad = this.latestBroadToken
    if (attemptedTarget !== this.lastAttemptedTargetToken || attemptedBroad !== this.lastAttemptedBroadToken) {
      this.retriedSameToken = false
    }
    this.lastAttemptedTargetToken = attemptedTarget
    this.lastAttemptedBroadToken = attemptedBroad

    const controller = new AbortController()
    this.activeRequest = { controller, kind: 'silent', channel }

    void callbacks.fetchDetail(sourceRef, actionRef, controller.signal).then(detail => {
      if (this.generation !== generation || controller.signal.aborted || !callbacks.isActive()) return
      if (this.activeRequest?.controller === controller) this.activeRequest = undefined
      this.hasUnresolvedBackground = arkmeSnapshotHasUnresolvedBackground(detail)
      callbacks.onDetail(detail)
      this.lastSucceededTargetToken = attemptedTarget
      this.lastSucceededBroadToken = attemptedBroad
      if (this.hasUnresolvedBackground) {
        this.maybeTriggerNextRefresh(generation)
        if (this.activeRequest === undefined && detail.backgroundSound === 'available' && detail.backgroundSoundUnresolved === true) {
          this.scheduleSameTokenRetry(generation, channel)
        }
      }
    }).catch(caught => {
      if (this.generation !== generation || controller.signal.aborted) return
      if (this.activeRequest?.controller === controller) this.activeRequest = undefined
      if (isNonRetryableSnapshotError(caught)) {
        const stillActive = callbacks.isActive()
        this.close()
        if (stillActive) callbacks.onError(caught)
        return
      }
      if (this.hasUnresolvedBackground === true) {
        this.maybeTriggerNextRefresh(generation)
        if (this.activeRequest === undefined) {
          this.scheduleSameTokenRetry(generation, channel)
        }
      }
    })
  }
}
