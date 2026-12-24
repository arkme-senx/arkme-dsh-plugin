// PARITY_SPEC: docs/feature-parity/recording-fast-load-cache.md (跨端对齐必读：产品红线、持久缓存与横轴秒跳契约)
import { useCallback, useEffect, useRef, useState } from 'react'
import type {
  ArkmeRecordingTranscriptSeekPage,
  ArkmeRecordingTranscriptSource,
  ArkmeRecordingWindow,
  ArkmeRecordingWorkbenchItem,
} from '../../types.js'
import { ArkmeClientError, callArkme } from '../api.js'

export type RecordingSeekEdgeDirection = 'before' | 'after'
export type RecordingSeekEdgeStatus = 'idle' | 'loading' | 'done' | 'error' | 'changed'

export interface RecordingSeekWindowState {
  scope: string
  targetAtMillis: number
  viewRef: string
  items: ArkmeRecordingWorkbenchItem[]
  focusItemId?: string
  prevCursor: string
  nextCursor: string
  before: RecordingSeekEdgeStatus
  after: RecordingSeekEdgeStatus
  fromCache: boolean
  loading: boolean
  error: string
}

export type RecordingSeekOutcome =
  | { status: 'ready'; page: ArkmeRecordingTranscriptSeekPage }
  | { status: 'unsupported' }
  | { status: 'empty' }
  | { status: 'aborted' }
  | { status: 'error'; message: string }

function isUnsupportedSeekError(error: unknown): boolean {
  if (error instanceof ArkmeClientError) {
    return error.body.code === 'operation-unknown'
  }
  return error instanceof Error && /unexpected operation/i.test(error.message)
}

function isViewChangedSeekError(error: unknown): boolean {
  return error instanceof ArkmeClientError
    && (error.body.code === 'recording-view-changed' || error.body.code === 'recording-cursor-invalid')
}

function errorMessage(error: unknown): string {
  if (error instanceof ArkmeClientError) return error.body.message
  return error instanceof Error ? error.message : String(error)
}

function mergeSeekItems(
  existing: readonly ArkmeRecordingWorkbenchItem[],
  incoming: readonly ArkmeRecordingWorkbenchItem[],
  direction: RecordingSeekEdgeDirection,
): ArkmeRecordingWorkbenchItem[] {
  const incomingById = new Map(incoming.map(item => [item.itemId, item]))
  const kept = existing.filter(item => !incomingById.has(item.itemId))
  const orderedIncoming = [...incoming]
  return (direction === 'before' ? [...orderedIncoming, ...kept] : [...kept, ...orderedIncoming])
    .sort((left, right) => left.startAtMillis - right.startAtMillis || left.endAtMillis - right.endAtMillis || left.itemId.localeCompare(right.itemId))
}

export interface RecordingSeekAnchorSnapshot {
  targetAtMillis: number
  visibleItemId?: string | undefined
  visibleTime?: number | undefined
  playingItemId?: string | undefined
  playingTime?: number | undefined
}

function seekPageCoversAnchor(
  items: readonly ArkmeRecordingWorkbenchItem[],
  anchor: RecordingSeekAnchorSnapshot,
): boolean {
  if (items.length === 0) return false
  const firstStart = items[0]!.startAtMillis
  const lastEnd = items.at(-1)!.endAtMillis
  if (anchor.visibleItemId) {
    if (items.some(item => item.itemId === anchor.visibleItemId)) return true
    if (anchor.visibleTime !== undefined) {
      return anchor.visibleTime >= firstStart && anchor.visibleTime <= lastEnd
    }
    return false
  }
  if (anchor.visibleTime !== undefined) {
    return anchor.visibleTime >= firstStart && anchor.visibleTime <= lastEnd
  }
  if (anchor.playingItemId) {
    if (items.some(item => item.itemId === anchor.playingItemId)) return true
    if (anchor.playingTime !== undefined) {
      return anchor.playingTime >= firstStart && anchor.playingTime <= lastEnd
    }
  }
  return true
}

/**
 * Owns instant timeline-seek window state and independent bidirectional
 * before/after edge continuation for the active recording day.
 */
export function useRecordingTranscriptSeek(
  scope: string,
  params: {
    dateStamp: number
    source: ArkmeRecordingTranscriptSource
    window?: ArkmeRecordingWindow | undefined
    beforePublish?: (() => void) | undefined
  },
) {
  const live = useRef({ scope, ...params })
  live.current = { scope, ...params }

  const [state, setState] = useState<RecordingSeekWindowState>()
  const stateRef = useRef<RecordingSeekWindowState | undefined>(state)
  stateRef.current = state

  const seekRevisionRef = useRef(0)
  const seekControllerRef = useRef<AbortController>()
  const reconcileControllerRef = useRef<AbortController>()
  const edgeControllersRef = useRef<Partial<Record<RecordingSeekEdgeDirection, AbortController>>>({})

  const abortAll = useCallback(() => {
    seekRevisionRef.current += 1
    seekControllerRef.current?.abort()
    seekControllerRef.current = undefined
    reconcileControllerRef.current?.abort()
    reconcileControllerRef.current = undefined
    edgeControllersRef.current.before?.abort()
    edgeControllersRef.current.after?.abort()
    edgeControllersRef.current = {}
  }, [])

  const clear = useCallback(() => {
    abortAll()
    stateRef.current = undefined
    setState(undefined)
  }, [abortAll])

  useEffect(() => {
    clear()
    return () => { abortAll() }
  }, [scope, clear, abortAll])

  const seek = useCallback(async (targetAtMillis: number, options?: { expectedViewRef?: string; bypassCache?: boolean }): Promise<RecordingSeekOutcome> => {
    const { scope: requestScope, dateStamp, source, window: dayWindow } = live.current
    abortAll()
    const revision = seekRevisionRef.current
    const controller = new AbortController()
    seekControllerRef.current = controller

    const previous = stateRef.current?.scope === requestScope ? stateRef.current : undefined
    const pendingState: RecordingSeekWindowState = previous
      ? {
          ...previous,
          before: previous.before === 'loading' ? 'idle' : previous.before,
          after: previous.after === 'loading' ? 'idle' : previous.after,
          targetAtMillis,
          loading: true,
          error: '',
        }
      : {
          scope: requestScope,
          targetAtMillis,
          viewRef: '',
          items: [],
          prevCursor: '',
          nextCursor: '',
          before: 'done',
          after: 'done',
          fromCache: false,
          loading: true,
          error: '',
        }
    stateRef.current = pendingState
    setState(pendingState)

    try {
      let page = await callArkme<ArkmeRecordingTranscriptSeekPage>('recordings.transcript.seek', {
        dateStamp,
        source,
        direction: 'around',
        targetAtMillis,
        beforeCount: 20,
        limit: 80,
        ...(dayWindow ? { window: dayWindow } : {}),
        ...(options?.bypassCache ? { bypassCache: true } : {}),
      }, controller.signal)
      if (controller.signal.aborted || live.current.scope !== requestScope || seekRevisionRef.current !== revision) {
        return { status: 'aborted' }
      }
      if (options?.expectedViewRef && page?.fromCache === true && page.viewRef && page.viewRef !== options.expectedViewRef && !options.bypassCache) {
        page = await callArkme<ArkmeRecordingTranscriptSeekPage>('recordings.transcript.seek', {
          dateStamp,
          source,
          direction: 'around',
          targetAtMillis,
          beforeCount: 20,
          limit: 80,
          ...(dayWindow ? { window: dayWindow } : {}),
          bypassCache: true,
        }, controller.signal)
        if (controller.signal.aborted || live.current.scope !== requestScope || seekRevisionRef.current !== revision) {
          return { status: 'aborted' }
        }
      }
      if (!page || !Array.isArray(page.items)) {
        stateRef.current = undefined
        setState(undefined)
        return { status: 'unsupported' }
      }
      if (page.items.length === 0) {
        stateRef.current = undefined
        setState(undefined)
        return { status: 'empty' }
      }
      if (options?.expectedViewRef && page.fromCache === true && page.viewRef && page.viewRef !== options.expectedViewRef) {
        stateRef.current = undefined
        setState(undefined)
        return { status: 'empty' }
      }
      const nextState: RecordingSeekWindowState = {
        scope: requestScope,
        targetAtMillis,
        viewRef: page.viewRef,
        items: page.items,
        ...(page.focusItemId ? { focusItemId: page.focusItemId } : {}),
        prevCursor: page.prevCursor ?? '',
        nextCursor: page.nextCursor ?? '',
        before: page.hasMoreBefore && page.prevCursor ? 'idle' : 'done',
        after: page.hasMoreAfter && page.nextCursor ? 'idle' : 'done',
        fromCache: page.fromCache === true,
        loading: false,
        error: '',
      }
      if (previous !== undefined) live.current.beforePublish?.()
      stateRef.current = nextState
      setState(nextState)
      return { status: 'ready', page }
    } catch (error) {
      if (controller.signal.aborted || live.current.scope !== requestScope || seekRevisionRef.current !== revision) {
        return { status: 'aborted' }
      }
      if (isUnsupportedSeekError(error)) {
        stateRef.current = undefined
        setState(undefined)
        return { status: 'unsupported' }
      }
      const message = errorMessage(error)
      // Spread pendingState (not raw previous) so any edge aborted by abortAll() stays 'idle' and retryable.
      const erroredState: RecordingSeekWindowState = {
        ...pendingState,
        targetAtMillis,
        loading: false,
        error: message,
      }
      stateRef.current = erroredState
      setState(erroredState)
      return { status: 'error', message }
    } finally {
      if (seekControllerRef.current === controller) seekControllerRef.current = undefined
    }
  }, [abortAll])

  const loadEdge = useCallback(async (direction: RecordingSeekEdgeDirection, retry = false): Promise<ArkmeRecordingWorkbenchItem[] | undefined> => {
    const current = stateRef.current
    const { scope: requestScope, dateStamp, source, window: dayWindow } = live.current
    if (!current || current.scope !== requestScope || current.loading || current.items.length === 0) return undefined
    const status = current[direction]
    if (status === 'loading' || status === 'done' || status === 'changed' || (status === 'error' && !retry)) return undefined
    const cursor = direction === 'before' ? current.prevCursor : current.nextCursor
    if (!cursor) {
      const doneState: RecordingSeekWindowState = { ...current, [direction]: 'done' }
      stateRef.current = doneState
      setState(doneState)
      return current.items
    }

    const revision = seekRevisionRef.current
    edgeControllersRef.current[direction]?.abort()
    const controller = new AbortController()
    edgeControllersRef.current[direction] = controller

    const loadingState: RecordingSeekWindowState = { ...current, [direction]: 'loading' }
    stateRef.current = loadingState
    setState(loadingState)

    try {
      const page = await callArkme<ArkmeRecordingTranscriptSeekPage>('recordings.transcript.seek', {
        dateStamp,
        source,
        direction,
        cursor,
        limit: 60,
        ...(dayWindow ? { window: dayWindow } : {}),
      }, controller.signal)
      if (controller.signal.aborted || live.current.scope !== requestScope || seekRevisionRef.current !== revision) return undefined
      const latest = stateRef.current
      if (!latest || latest.scope !== requestScope) return undefined
      if (page.viewRef && latest.viewRef && page.viewRef !== latest.viewRef) {
        const changedState: RecordingSeekWindowState = { ...latest, [direction]: 'changed' }
        stateRef.current = changedState
        setState(changedState)
        return undefined
      }
      const nextCursor = direction === 'before' ? (page.prevCursor ?? '') : (page.nextCursor ?? '')
      const hasMore = direction === 'before' ? page.hasMoreBefore : page.hasMoreAfter
      const cursorAdvanced = nextCursor !== '' && nextCursor !== cursor
      const existingIds = new Set(latest.items.map(item => item.itemId))
      const hasNewItems = page.items.some(item => !existingIds.has(item.itemId))
      if (direction === 'before' && hasNewItems) {
        live.current.beforePublish?.()
      }
      const mergedItems = hasNewItems ? mergeSeekItems(latest.items, page.items, direction) : latest.items
      // Advance whenever the backend/time-slice reports more data and the cursor moved forward;
      // overlapping utterances straddling a slice boundary legitimately repeat without ending the day.
      const nextStatus: RecordingSeekEdgeStatus = hasMore && cursorAdvanced ? 'idle' : 'done'
      const updatedState: RecordingSeekWindowState = {
        ...latest,
        items: mergedItems,
        ...(direction === 'before'
          ? { prevCursor: cursorAdvanced ? nextCursor : '', before: nextStatus }
          : { nextCursor: cursorAdvanced ? nextCursor : '', after: nextStatus }),
      }
      stateRef.current = updatedState
      setState(updatedState)
      return mergedItems
    } catch (error) {
      if (controller.signal.aborted || live.current.scope !== requestScope || seekRevisionRef.current !== revision) return undefined
      const latest = stateRef.current
      if (!latest || latest.scope !== requestScope) return undefined
      const nextStatus: RecordingSeekEdgeStatus = isViewChangedSeekError(error) ? 'changed' : 'error'
      const erroredState: RecordingSeekWindowState = { ...latest, [direction]: nextStatus }
      stateRef.current = erroredState
      setState(erroredState)
      return undefined
    } finally {
      if (edgeControllersRef.current[direction] === controller) delete edgeControllersRef.current[direction]
    }
  }, [])

  /**
   * Silent background in-place reconciliation for an active seek window.
   * Keeps `state.loading` untouched so scrolling, edge loading, and playback continue
   * uninterrupted; re-verifies the live visible reading anchor after network settlement
   * (following up to 3 scroll hops) before atomically publishing the refreshed window.
   */
  const reconcile = useCallback(async (
    getAnchor: () => RecordingSeekAnchorSnapshot | undefined,
    options?: { expectedViewRef?: string; bypassCache?: boolean; signal?: AbortSignal },
  ): Promise<RecordingSeekOutcome> => {
    const { scope: requestScope, dateStamp, source, window: dayWindow } = live.current
    if (seekControllerRef.current !== undefined || options?.signal?.aborted) return { status: 'aborted' }
    const startState = stateRef.current
    if (!startState || startState.scope !== requestScope || startState.items.length === 0) return { status: 'aborted' }
    reconcileControllerRef.current?.abort()
    const controller = new AbortController()
    reconcileControllerRef.current = controller
    const onExternalAbort = () => controller.abort()
    options?.signal?.addEventListener('abort', onExternalAbort, { once: true })
    const startRevision = seekRevisionRef.current
    const isStale = () => (
      controller.signal.aborted
      || live.current.scope !== requestScope
      || seekRevisionRef.current !== startRevision
      || seekControllerRef.current !== undefined
      || stateRef.current?.scope !== requestScope
      || (stateRef.current?.items.length ?? 0) === 0
    )
    const MAX_ANCHOR_HOPS = 3
    try {
      let anchor = getAnchor()
      if (!anchor) return { status: 'aborted' }
      let bypassCache = options?.bypassCache === true
      for (let hop = 0; hop < MAX_ANCHOR_HOPS; hop += 1) {
        if (isStale()) return { status: 'aborted' }
        let page = await callArkme<ArkmeRecordingTranscriptSeekPage>('recordings.transcript.seek', {
          dateStamp,
          source,
          direction: 'around',
          targetAtMillis: anchor.targetAtMillis,
          beforeCount: 20,
          limit: 80,
          ...(dayWindow ? { window: dayWindow } : {}),
          ...(bypassCache ? { bypassCache: true } : {}),
        }, controller.signal)
        if (isStale()) return { status: 'aborted' }
        if (options?.expectedViewRef && page?.fromCache === true && page.viewRef && page.viewRef !== options.expectedViewRef && !bypassCache) {
          bypassCache = true
          page = await callArkme<ArkmeRecordingTranscriptSeekPage>('recordings.transcript.seek', {
            dateStamp,
            source,
            direction: 'around',
            targetAtMillis: anchor.targetAtMillis,
            beforeCount: 20,
            limit: 80,
            ...(dayWindow ? { window: dayWindow } : {}),
            bypassCache: true,
          }, controller.signal)
          if (isStale()) return { status: 'aborted' }
        }
        if (!page || !Array.isArray(page.items)) {
          return { status: 'unsupported' }
        }
        if (page.items.length === 0) {
          edgeControllersRef.current.before?.abort()
          edgeControllersRef.current.after?.abort()
          edgeControllersRef.current = {}
          stateRef.current = undefined
          setState(undefined)
          return { status: 'empty' }
        }
        const liveAnchor = getAnchor()
        // Only follow a new reading anchor when the user actually moved/scrolled during the
        // network round-trip. When the anchor is unchanged and no longer covered by the
        // authoritative page (e.g. that recording was deleted or moved to another day), accept
        // the authoritative replacement immediately instead of looping 3x on a vanished row.
        const anchorMoved = liveAnchor !== undefined && (
          liveAnchor.targetAtMillis !== anchor.targetAtMillis
          || liveAnchor.visibleItemId !== anchor.visibleItemId
          || liveAnchor.visibleTime !== anchor.visibleTime
        )
        if (liveAnchor && anchorMoved && !seekPageCoversAnchor(page.items, liveAnchor)) {
          if (hop + 1 < MAX_ANCHOR_HOPS) {
            anchor = liveAnchor
            continue
          }
          return { status: 'error', message: '滚动位置已变化，稍后重试' }
        }
        edgeControllersRef.current.before?.abort()
        edgeControllersRef.current.after?.abort()
        edgeControllersRef.current = {}
        const nextState: RecordingSeekWindowState = {
          scope: requestScope,
          targetAtMillis: liveAnchor?.targetAtMillis ?? anchor.targetAtMillis,
          viewRef: page.viewRef,
          items: page.items,
          ...(page.focusItemId ? { focusItemId: page.focusItemId } : {}),
          prevCursor: page.prevCursor ?? '',
          nextCursor: page.nextCursor ?? '',
          before: page.hasMoreBefore && page.prevCursor ? 'idle' : 'done',
          after: page.hasMoreAfter && page.nextCursor ? 'idle' : 'done',
          fromCache: page.fromCache === true,
          loading: false,
          error: '',
        }
        live.current.beforePublish?.()
        stateRef.current = nextState
        setState(nextState)
        return { status: 'ready', page }
      }
      return { status: 'error', message: '滚动位置已变化，稍后重试' }
    } catch (error) {
      if (isStale()) return { status: 'aborted' }
      if (isUnsupportedSeekError(error)) return { status: 'unsupported' }
      return { status: 'error', message: errorMessage(error) }
    } finally {
      options?.signal?.removeEventListener('abort', onExternalAbort)
      if (reconcileControllerRef.current === controller) reconcileControllerRef.current = undefined
    }
  }, [])

  const retry = useCallback(() => {
    const target = stateRef.current?.targetAtMillis
    if (target !== undefined) void seek(target)
  }, [seek])

  const activeState = state?.scope === scope ? state : undefined
  return { state: activeState, seek, reconcile, loadEdge, clear, retry }
}
