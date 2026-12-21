// PARITY_SPEC: docs/feature-parity/background-sound-progressive-status.md@v1
import type { ArkmeMessageSnapshotDetail, ArkmeTimelineItem } from '../types.js'
import type { ArkmeChatTimelineSourceDeltaSnapshot } from './chat-directory-store.js'

export const DEFAULT_MAX_SNAPSHOT_SILENT_REFRESHES = 20

export interface ArkmeMessageSnapshotLiveSignalInput {
  sourceIsChat: boolean
  item: Pick<ArkmeTimelineItem, 'itemUid' | 'timelineItemKey'> | undefined
  chatDelta: ArkmeChatTimelineSourceDeltaSnapshot
  itemChangeVersion: number
  chatUiRevision: number
  sourceProjectionRevision: number
}

/**
 * Computes a target-message-scoped live-update token for an open message snapshot.
 * Unrelated messages arriving in the same chat conversation must not change this token.
 */
export function arkmeMessageSnapshotLiveSignal(input: ArkmeMessageSnapshotLiveSignalInput): string {
  if (!input.sourceIsChat) {
    return `record:${String(input.sourceProjectionRevision)}`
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
  const itemSig = matchedItem === undefined
    ? ''
    : `${String(matchedItem.status)}:${String(matchedItem.textContent.length)}:${matchedItem.messageActionRef ?? ''}`
  const fullInvalidation = input.chatDelta.fullInvalidationRevision ?? 0
  const syncReset = input.chatDelta.syncReset?.access ?? ''
  return `chat:${syncSig}|${String(input.itemChangeVersion)}|${itemSig}|${String(fullInvalidation)}|${syncReset}|${String(input.chatUiRevision)}`
}

export function arkmeSnapshotHasUnresolvedBackground(
  backgroundSound: ArkmeMessageSnapshotDetail['backgroundSound'] | undefined,
): boolean {
  return backgroundSound === 'uploading' || backgroundSound === 'failed'
}

export type ArkmeSnapshotDetailFetcher = (
  sourceRef: string,
  actionRef: string,
  signal: AbortSignal,
) => Promise<ArkmeMessageSnapshotDetail>

export interface ArkmeMessageSnapshotOpenParams {
  sourceRef: string
  actionRef: string
  liveSignal: string
  fetchDetail: ArkmeSnapshotDetailFetcher
  isActive: () => boolean
  onDetail: (detail: ArkmeMessageSnapshotDetail) => void
  onError: (error: unknown) => void
}

export interface ArkmeMessageSnapshotObserveParams {
  active: boolean
  sourceRef: string | undefined
  actionRef: string | undefined
  liveSignal: string
  backgroundState: ArkmeMessageSnapshotDetail['backgroundSound'] | undefined
  fetchDetail: ArkmeSnapshotDetailFetcher
  isActive: () => boolean
  onDetail: (detail: ArkmeMessageSnapshotDetail) => void
}

/**
 * Single-owner lifecycle & silent live-refresh coordinator for the message snapshot dialog.
 * - Strictly monotonic generations discard stale responses across reopen/close/switch.
 * - Captures the live signal at `open()` start so updates arriving while the initial fetch is
 *   in flight immediately trigger one follow-up refresh instead of stranding `uploading`.
 * - Single-flight silent refreshes coalesce burst signals without aborting an in-flight read
 *   and enforce a bounded silent refresh ceiling per open session.
 */
export class ArkmeMessageSnapshotRefreshController {
  private readonly maxSilentRefreshes: number
  private generation = 0
  private activeRequest: { controller: AbortController; kind: 'open' | 'silent' } | undefined
  private activeTarget: { sourceRef: string; actionRef: string } | undefined
  private lastAppliedSignal = ''
  private latestSignal = ''
  private backgroundState: ArkmeMessageSnapshotDetail['backgroundSound'] | undefined
  private pendingSilentRefresh = false
  private silentRefreshCount = 0
  private latestCallbacks: {
    fetchDetail: ArkmeSnapshotDetailFetcher
    isActive: () => boolean
    onDetail: (detail: ArkmeMessageSnapshotDetail) => void
  } | undefined

  constructor(options: { maxSilentRefreshes?: number } = {}) {
    this.maxSilentRefreshes = Math.max(1, Math.trunc(options.maxSilentRefreshes ?? DEFAULT_MAX_SNAPSHOT_SILENT_REFRESHES))
  }

  open(params: ArkmeMessageSnapshotOpenParams): void {
    this.close()
    const generation = this.generation
    const controller = new AbortController()
    this.activeTarget = { sourceRef: params.sourceRef, actionRef: params.actionRef }
    this.activeRequest = { controller, kind: 'open' }
    this.lastAppliedSignal = params.liveSignal
    this.latestSignal = params.liveSignal
    this.backgroundState = undefined
    this.pendingSilentRefresh = false
    this.silentRefreshCount = 0
    this.latestCallbacks = {
      fetchDetail: params.fetchDetail,
      isActive: params.isActive,
      onDetail: params.onDetail,
    }

    void params.fetchDetail(params.sourceRef, params.actionRef, controller.signal).then(detail => {
      if (this.generation !== generation || controller.signal.aborted || !params.isActive()) return
      if (this.activeRequest?.controller === controller) this.activeRequest = undefined
      this.backgroundState = detail.backgroundSound
      params.onDetail(detail)
      if (arkmeSnapshotHasUnresolvedBackground(detail.backgroundSound)
        && this.latestSignal !== this.lastAppliedSignal) {
        this.startSilentRefresh(generation)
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
    this.latestSignal = params.liveSignal
    this.latestCallbacks = {
      fetchDetail: params.fetchDetail,
      isActive: params.isActive,
      onDetail: params.onDetail,
    }
    if (params.backgroundState !== undefined) {
      this.backgroundState = params.backgroundState
    }
    if (!arkmeSnapshotHasUnresolvedBackground(this.backgroundState)) {
      this.pendingSilentRefresh = false
      return
    }
    if (params.liveSignal === this.lastAppliedSignal) return
    if (this.activeRequest !== undefined) {
      if (this.activeRequest.kind === 'silent') {
        this.pendingSilentRefresh = true
      }
      return
    }
    this.startSilentRefresh(this.generation)
  }

  close(): void {
    this.generation += 1
    this.activeRequest?.controller.abort()
    this.activeRequest = undefined
    this.activeTarget = undefined
    this.lastAppliedSignal = ''
    this.latestSignal = ''
    this.backgroundState = undefined
    this.pendingSilentRefresh = false
    this.silentRefreshCount = 0
    this.latestCallbacks = undefined
  }

  private startSilentRefresh(generation: number): void {
    if (this.generation !== generation || this.activeTarget === undefined || this.latestCallbacks === undefined) return
    if (!arkmeSnapshotHasUnresolvedBackground(this.backgroundState)) return
    if (this.silentRefreshCount >= this.maxSilentRefreshes) return
    if (this.activeRequest !== undefined) return
    const { sourceRef, actionRef } = this.activeTarget
    const callbacks = this.latestCallbacks
    if (!callbacks.isActive()) return
    this.silentRefreshCount += 1
    this.lastAppliedSignal = this.latestSignal
    this.pendingSilentRefresh = false
    const controller = new AbortController()
    this.activeRequest = { controller, kind: 'silent' }

    void callbacks.fetchDetail(sourceRef, actionRef, controller.signal).then(detail => {
      if (this.generation !== generation || controller.signal.aborted || !callbacks.isActive()) return
      if (this.activeRequest?.controller === controller) this.activeRequest = undefined
      this.backgroundState = detail.backgroundSound
      callbacks.onDetail(detail)
      if (arkmeSnapshotHasUnresolvedBackground(detail.backgroundSound)
        && this.pendingSilentRefresh
        && this.latestSignal !== this.lastAppliedSignal
        && this.silentRefreshCount < this.maxSilentRefreshes) {
        this.startSilentRefresh(generation)
      }
    }).catch(() => {
      if (this.generation !== generation || controller.signal.aborted) return
      if (this.activeRequest?.controller === controller) this.activeRequest = undefined
      // Keep the existing uploading/failed detail visible on transient live refresh errors.
      // Do not auto-retry in a tight loop; only follow up if a newer live signal arrived in flight.
      if (this.pendingSilentRefresh
        && this.latestSignal !== this.lastAppliedSignal
        && this.silentRefreshCount < this.maxSilentRefreshes
        && arkmeSnapshotHasUnresolvedBackground(this.backgroundState)) {
        this.startSilentRefresh(generation)
      }
    })
  }
}
