// PARITY_SPEC: docs/feature-parity/background-sound-progressive-status.md@v1
import type {
  ArkmeMessageSnapshotBackgroundSoundPlayback,
  ArkmeMessageSnapshotDetail,
  ArkmeTimelineItem,
} from '../types.js'
import type { ArkmeChatTimelineSourceDeltaSnapshot } from './chat-directory-store.js'

export const DEFAULT_MAX_SNAPSHOT_TARGET_REFRESHES = 20
export const DEFAULT_MAX_SNAPSHOT_BROAD_REFRESHES = 5
export const DEFAULT_SNAPSHOT_RETRY_DELAYS_MS = [1_500, 3_000] as const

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
  const fullInvalidation = input.chatDelta.fullInvalidationRevision ?? 0
  const syncReset = input.chatDelta.syncReset?.access ?? ''
  return {
    targetSignal: `chat-target:${syncSig}|${String(input.itemChangeVersion)}`,
    ...(observedTargetItemSig === undefined ? {} : { observedTargetItemSig }),
    broadSignal: `chat-broad:${String(fullInvalidation)}|${syncReset}|${String(input.chatUiRevision)}`,
  }
}

export function arkmeSnapshotHasUnresolvedBackground(
  detail: Pick<ArkmeMessageSnapshotDetail, 'backgroundSound' | 'backgroundSoundUnresolved' | 'backgroundSoundMediaIncomplete'> | undefined,
): boolean {
  if (detail === undefined) return false
  return detail.backgroundSound === 'uploading'
    || detail.backgroundSound === 'failed'
    || detail.backgroundSoundUnresolved === true
    || detail.backgroundSoundMediaIncomplete === true
}

function playbackPreservesCommittedPrefix(
  previous: ArkmeMessageSnapshotBackgroundSoundPlayback | undefined,
  next: ArkmeMessageSnapshotBackgroundSoundPlayback | undefined,
): boolean {
  if (previous === undefined || previous.mediaRefs.length === 0) return true
  if (next === undefined || next.mediaRefs.length < previous.mediaRefs.length) return false
  for (let index = 0; index < previous.mediaRefs.length; index += 1) {
    if (previous.mediaRefs[index] !== next.mediaRefs[index]) return false
  }
  return true
}

function isSnapshotAccessRevokedError(error: unknown): boolean {
  if (error === null || typeof error !== 'object') return false
  const record = error as Record<string, unknown>
  const body = record.body !== null && typeof record.body === 'object'
    ? record.body as Record<string, unknown>
    : undefined
  const code = typeof body?.code === 'string'
    ? body.code
    : typeof record.code === 'string'
      ? record.code
      : ''
  if (code === 'message-snapshot-access-revoked'
    || code === 'message-snapshot-not-owned'
    || code === 'arkme-code-1000'
    || code === 'arkme-code-2001') {
    return true
  }
  const status = typeof record.httpStatus === 'number'
    ? record.httpStatus
    : typeof record.status === 'number'
      ? record.status
      : undefined
  return status === 401 || status === 403 || status === 404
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
}

type RefreshChannel = 'target' | 'broad'

interface RefreshControllerOptions {
  maxTargetRefreshes?: number
  maxBroadRefreshes?: number
  retryDelaysMs?: readonly number[]
  scheduleTimer?: (callback: () => void, delayMs: number) => unknown
  clearTimer?: (handle: unknown) => void
}

/**
 * Single-owner lifecycle & silent live-refresh coordinator for the message snapshot dialog.
 * - Strictly monotonic generations discard stale responses across reopen/close/switch.
 * - Separates target-message refresh budget from broad account/window refresh budget so
 *   unrelated record invalidations or window focus events can never starve a target update.
 * - Keeps waiting-for-upload (`backgroundSoundUnresolved`) strictly event-driven (zero polling)
 *   while giving confirmed-available transient media incompleteness (`backgroundSoundMediaIncomplete`)
 *   bounded backoff retries that never replace an active player with a degraded incomplete list
 *   and never override an explicit `protected` / denied response.
 */
export class ArkmeMessageSnapshotRefreshController {
  private readonly maxTargetRefreshes: number
  private readonly maxBroadRefreshes: number
  private readonly retryDelaysMs: readonly number[]
  private readonly scheduleTimer: (callback: () => void, delayMs: number) => unknown
  private readonly clearTimer: (handle: unknown) => void

  private generation = 0
  private activeRequest: { controller: AbortController; kind: 'open' | 'silent'; channel?: RefreshChannel } | undefined
  private activeTarget: { sourceRef: string; actionRef: string } | undefined
  private hasUnresolvedBackground: boolean | undefined
  private mediaIncompleteActive = false
  private lastCommittedDetail: ArkmeMessageSnapshotDetail | undefined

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
  private sameSignalRetryAttempt = 0
  private retryTimer: unknown
  private retryChannel: RefreshChannel | undefined
  private latestCallbacks: {
    fetchDetail: ArkmeSnapshotDetailFetcher
    isActive: () => boolean
    onDetail: (detail: ArkmeMessageSnapshotDetail) => void
  } | undefined

  constructor(options: RefreshControllerOptions = {}) {
    this.maxTargetRefreshes = Math.max(1, Math.trunc(options.maxTargetRefreshes ?? DEFAULT_MAX_SNAPSHOT_TARGET_REFRESHES))
    this.maxBroadRefreshes = Math.max(1, Math.trunc(options.maxBroadRefreshes ?? DEFAULT_MAX_SNAPSHOT_BROAD_REFRESHES))
    this.retryDelaysMs = options.retryDelaysMs ?? DEFAULT_SNAPSHOT_RETRY_DELAYS_MS
    this.scheduleTimer = options.scheduleTimer ?? ((callback, delayMs) => setTimeout(callback, delayMs))
    this.clearTimer = options.clearTimer ?? (handle => { clearTimeout(handle as ReturnType<typeof setTimeout>) })
  }

  open(params: ArkmeMessageSnapshotOpenParams): void {
    this.close()
    const generation = this.generation
    const controller = new AbortController()
    this.activeTarget = { sourceRef: params.sourceRef, actionRef: params.actionRef }
    this.activeRequest = { controller, kind: 'open' }
    this.hasUnresolvedBackground = undefined
    this.mediaIncompleteActive = false
    this.lastCommittedDetail = undefined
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
    this.sameSignalRetryAttempt = 0
    this.latestCallbacks = {
      fetchDetail: params.fetchDetail,
      isActive: params.isActive,
      onDetail: params.onDetail,
    }

    void params.fetchDetail(params.sourceRef, params.actionRef, controller.signal).then(detail => {
      if (this.generation !== generation || controller.signal.aborted || !params.isActive()) return
      if (this.activeRequest?.controller === controller) this.activeRequest = undefined
      this.mediaIncompleteActive = detail.backgroundSoundMediaIncomplete === true
      this.hasUnresolvedBackground = arkmeSnapshotHasUnresolvedBackground(detail)
      this.commitDetail(detail, params.onDetail)
      if (!this.hasUnresolvedBackground) {
        this.cancelRetryTimer()
        return
      }
      const newerChannel = this.selectPendingChannel()
      if (newerChannel !== undefined) {
        this.startSilentRefresh(generation, newerChannel, true)
        return
      }
      if (detail.backgroundSoundMediaIncomplete === true) {
        this.scheduleSameSignalRetry(generation, 'target', false)
      }
    }).catch(caught => {
      if (this.generation !== generation || controller.signal.aborted || !params.isActive()) return
      if (this.activeRequest?.controller === controller) this.activeRequest = undefined
      params.onError(caught)
    })
  }

  observe(params: ArkmeMessageSnapshotObserveParams): void {
    if (!params.active || params.sourceRef === undefined || params.actionRef === undefined) return
    if (this.activeTarget === undefined
      || this.activeTarget.sourceRef !== params.sourceRef
      || this.activeTarget.actionRef !== params.actionRef) {
      return
    }
    if (params.liveSignal.observedTargetItemSig !== undefined) {
      if (this.lastObservedTargetItemSig !== undefined
        && this.lastObservedTargetItemSig !== params.liveSignal.observedTargetItemSig) {
        this.targetItemChangeCount += 1
      }
      this.lastObservedTargetItemSig = params.liveSignal.observedTargetItemSig
    }
    const nextTarget = this.composeTargetToken(params.liveSignal.targetSignal)
    const targetAdvanced = nextTarget !== this.latestTargetToken
    const broadAdvanced = params.liveSignal.broadSignal !== this.latestBroadToken
    this.latestTargetToken = nextTarget
    this.latestBroadToken = params.liveSignal.broadSignal
    this.latestCallbacks = {
      fetchDetail: params.fetchDetail,
      isActive: params.isActive,
      onDetail: params.onDetail,
    }
    if (params.hasUnresolvedBackground !== undefined) {
      this.hasUnresolvedBackground = params.hasUnresolvedBackground
    }
    if (this.hasUnresolvedBackground !== true) {
      this.cancelRetryTimer()
      return
    }
    if (targetAdvanced) {
      this.sameSignalRetryAttempt = 0
      this.cancelRetryTimer()
    } else if (broadAdvanced && this.retryChannel !== 'target' && this.hasBudget('broad')) {
      this.sameSignalRetryAttempt = 0
      this.cancelRetryTimer()
    }
    if (this.activeRequest !== undefined) return
    this.maybeTriggerNextRefresh(this.generation)
  }

  close(): void {
    this.generation += 1
    this.cancelRetryTimer()
    this.activeRequest?.controller.abort()
    this.activeRequest = undefined
    this.activeTarget = undefined
    this.hasUnresolvedBackground = undefined
    this.mediaIncompleteActive = false
    this.lastCommittedDetail = undefined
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
    this.sameSignalRetryAttempt = 0
    this.latestCallbacks = undefined
  }

  private commitDetail(detail: ArkmeMessageSnapshotDetail, onDetail: (detail: ArkmeMessageSnapshotDetail) => void): void {
    this.lastCommittedDetail = detail
    onDetail(detail)
  }

  private composeTargetToken(targetSignal: string): string {
    return `${targetSignal}#${String(this.targetItemChangeCount)}`
  }

  private cancelRetryTimer(): void {
    if (this.retryTimer !== undefined) {
      this.clearTimer(this.retryTimer)
      this.retryTimer = undefined
    }
    this.retryChannel = undefined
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

  private hasBudget(channel: RefreshChannel): boolean {
    return channel === 'target'
      ? this.targetRefreshCount < this.maxTargetRefreshes
      : this.broadRefreshCount < this.maxBroadRefreshes
  }

  private maybeTriggerNextRefresh(generation: number): void {
    if (this.generation !== generation || this.activeRequest !== undefined || this.hasUnresolvedBackground !== true) return
    const channel = this.selectPendingChannel()
    if (channel === undefined) return
    this.startSilentRefresh(generation, channel, true)
  }

  private startSilentRefresh(generation: number, channel: RefreshChannel, consumeEventBudget: boolean): void {
    if (this.generation !== generation || this.activeTarget === undefined || this.latestCallbacks === undefined) return
    if (this.hasUnresolvedBackground !== true || this.activeRequest !== undefined) return
    if (consumeEventBudget && !this.hasBudget(channel)) return
    const { sourceRef, actionRef } = this.activeTarget
    const callbacks = this.latestCallbacks
    if (!callbacks.isActive()) return

    this.cancelRetryTimer()
    if (consumeEventBudget) {
      if (channel === 'target') this.targetRefreshCount += 1
      else this.broadRefreshCount += 1
    }

    const attemptedTarget = this.latestTargetToken
    const attemptedBroad = this.latestBroadToken
    this.lastAttemptedTargetToken = attemptedTarget
    this.lastAttemptedBroadToken = attemptedBroad

    const controller = new AbortController()
    this.activeRequest = { controller, kind: 'silent', channel }

    void callbacks.fetchDetail(sourceRef, actionRef, controller.signal).then(detail => {
      if (this.generation !== generation || controller.signal.aborted || !callbacks.isActive()) return
      if (this.activeRequest?.controller === controller) this.activeRequest = undefined
      this.hasUnresolvedBackground = arkmeSnapshotHasUnresolvedBackground(detail)

      const sameItem = this.lastCommittedDetail?.itemUid === detail.itemUid
      const degradesActivePlayback = sameItem
        && this.lastCommittedDetail?.backgroundSoundPlayback !== undefined
        && !playbackPreservesCommittedPrefix(this.lastCommittedDetail.backgroundSoundPlayback, detail.backgroundSoundPlayback)
      // Confirmed-available transient media incompleteness OR a previously verified playing prefix transiently
      // dropping from an still-unlocked/unresolved creation-recovery response:
      // never interrupt an active player while bounded retries remain, while never polling on normal pending slots
      // and never overriding an explicit protected/denied response (which clears both flags).
      const needsMediaRecovery = detail.backgroundSoundMediaIncomplete === true
        || (degradesActivePlayback && detail.backgroundSoundUnresolved === true)
      this.mediaIncompleteActive = needsMediaRecovery

      if (needsMediaRecovery) {
        const effectiveChannel: RefreshChannel = this.latestTargetToken !== this.lastSucceededTargetToken
          ? 'target'
          : channel
        const newerChannel = this.selectPendingChannel()
        const retryAvailable = this.retryDelaysMs[this.sameSignalRetryAttempt] !== undefined
        if (!degradesActivePlayback || (newerChannel === undefined && !retryAvailable)) {
          this.commitDetail(detail, callbacks.onDetail)
        }
        if (newerChannel !== undefined) {
          this.sameSignalRetryAttempt = 0
          this.startSilentRefresh(generation, newerChannel, true)
          return
        }
        if (retryAvailable) {
          // Bounded backoff retry for confirmed-available media lag does not burn the main event budget.
          this.scheduleSameSignalRetry(generation, effectiveChannel, false)
        } else {
          this.lastSucceededTargetToken = attemptedTarget
          this.lastSucceededBroadToken = attemptedBroad
          this.sameSignalRetryAttempt = 0
        }
        return
      }

      // Normal settled or normal waiting-for-upload (`backgroundSoundUnresolved` without media regression):
      // commit immediately (including protected/denied empty playback!) and wait purely for the next event.
      this.commitDetail(detail, callbacks.onDetail)
      this.lastSucceededTargetToken = attemptedTarget
      this.lastSucceededBroadToken = attemptedBroad
      this.sameSignalRetryAttempt = 0
      if (!this.hasUnresolvedBackground) {
        this.cancelRetryTimer()
        return
      }
      this.maybeTriggerNextRefresh(generation)
    }).catch(caught => {
      if (this.generation !== generation || controller.signal.aborted) return
      if (this.activeRequest?.controller === controller) this.activeRequest = undefined
      if (isSnapshotAccessRevokedError(caught)) {
        this.hasUnresolvedBackground = false
        this.mediaIncompleteActive = false
        this.sameSignalRetryAttempt = 0
        this.cancelRetryTimer()
        if (this.lastCommittedDetail !== undefined && callbacks.isActive()) {
          const {
            backgroundSoundPlayback: _clearedPlayback,
            backgroundSoundFailureCode: _clearedFailureCode,
            backgroundSoundUnresolved: _clearedUnresolved,
            backgroundSoundMediaIncomplete: _clearedIncomplete,
            ...cleanDetail
          } = this.lastCommittedDetail
          this.commitDetail({
            ...cleanDetail,
            ...(cleanDetail.backgroundSound === 'uploading' || cleanDetail.backgroundSound === 'failed'
              ? { backgroundSound: 'unknown' as const }
              : {}),
          }, callbacks.onDetail)
        }
        return
      }
      if (this.hasUnresolvedBackground !== true) return
      const newerChannel = this.selectPendingChannel()
      if (newerChannel !== undefined) {
        this.sameSignalRetryAttempt = 0
        this.startSilentRefresh(generation, newerChannel, true)
        return
      }
      // Preserve target ownership if a target signal is still unacknowledged or confirmed-available media recovery is active.
      const targetUnacked = this.latestTargetToken !== this.lastSucceededTargetToken
      const effectiveChannel: RefreshChannel = targetUnacked || this.mediaIncompleteActive
        ? 'target'
        : channel
      this.scheduleSameSignalRetry(generation, effectiveChannel, !this.mediaIncompleteActive)
    })
  }

  private scheduleSameSignalRetry(generation: number, channel: RefreshChannel, consumeEventBudget: boolean): void {
    const delayMs = this.retryDelaysMs[this.sameSignalRetryAttempt]
    if (delayMs === undefined) return
    if (consumeEventBudget && !this.hasBudget(channel)) return
    this.sameSignalRetryAttempt += 1
    this.retryChannel = channel
    this.retryTimer = this.scheduleTimer(() => {
      this.retryTimer = undefined
      this.retryChannel = undefined
      if (this.generation !== generation || this.activeRequest !== undefined || this.hasUnresolvedBackground !== true) return
      const superseded = this.selectPendingChannel()
      if (superseded !== undefined) {
        this.sameSignalRetryAttempt = 0
        this.startSilentRefresh(generation, superseded, true)
        return
      }
      const stillNeedsRetry = !consumeEventBudget
        || (channel === 'target'
          ? this.latestTargetToken !== this.lastSucceededTargetToken
          : this.latestBroadToken !== this.lastSucceededBroadToken)
      if (stillNeedsRetry && (!consumeEventBudget || this.hasBudget(channel))) {
        this.startSilentRefresh(generation, channel, consumeEventBudget)
      }
    }, delayMs)
  }
}
