// PARITY_SPEC: docs/feature-parity/recording-fast-load-cache.md (跨端对齐必读：产品红线、持久缓存与当天跨端实时自动发现契约)
import { useCallback, useEffect, useRef, useState } from 'react'
import type { RecordingWatchItem, RecordingWatchPage } from '../../recording-watch.js'
import type { ArkmeRecordingWindow } from '../../types.js'
import { callArkme } from '../api.js'
import { isRecordingForeground, subscribeRecordingForeground } from './recording-foreground-lifecycle.js'
import { recordingRealtimeSignals } from './recording-realtime-signal.js'
import {
  adjudicateWatchBatchResults,
  buildWatchPendingBatch,
  cloneWatchScopeState,
  computeWatchNextDelayMs,
  confirmWatchRemoval,
  CONTINUATION_SWEEP_INTERVAL_MS,
  createWatchDelta,
  createWatchScopeState,
  enqueueWatchDiscoveredRefs,
  ERROR_BACKOFF_BASE_MS,
  FOCUS_MIN_GAP_MS,
  MAX_BURST_SWEEP_PAGES,
  mergeWatchItems,
  PENDING_BATCH_LIMIT,
  reconcileWatchMissingKnownSessions,
  RESUME_DEBOUNCE_MS,
  sortWatchItems,
  SSE_DEBOUNCE_MS,
  updateWatchPendingStall,
  watchDayBounds,
  watchItemMatchesDay,
  type RecordingWatchDiscoveredCandidate,
  type WatchScopeState,
} from './recording-watch-state.js'

export type { RecordingWatchDiscoveredCandidate } from './recording-watch-state.js'

export interface UseRecordingWatchOptions {
  accountScope: string | undefined
  dateStamp: number
  window?: ArkmeRecordingWindow | undefined
  active: boolean
  /** Callback returning the authoritative full-day set of loaded sessionKeys (transcript + overview),
   * or `undefined` when the loaded day is still incomplete (e.g., multi-page day without overview). */
  getKnownSessionKeys?: (() => ReadonlySet<string> | undefined) | undefined
  /** Cloud files currently displayed for today in the Files tab (`taskKey -> sessionRef`),
   * included in full-day deletion/day-move verification so non-head removals converge even
   * for historical rows loaded before watch scanned older pages. */
  getDisplayedCloudRefs?: (() => ReadonlyMap<string, string>) | undefined
  /** Optional staleness predicate for already-known sessionKeys absorbed during initial baseline
   * or first continuation sweep (e.g. loaded transcript still processing/receiving, or same-day
   * start_at edit shifted the recording's start timestamp). Triggers a quiet transcript sync
   * without adding historical rows to `changedKeys`. */
  isBaselineItemStale?: ((
    item: RecordingWatchItem,
    context: { mode: 'initial-baseline' | 'initial-sweep'; realtimeActive: boolean },
  ) => boolean) | undefined
}

export interface RecordingWatchState {
  items: readonly RecordingWatchItem[]
  ready: boolean
  realtimeActive: boolean
  revision: number
  bodyRevision: number
  sseWakeRevision: number
  /** Increments on SSE/resume wakes where today's `/recordings/query` head saw NO change
   * (unexplained wakes that may reflect a cross-midnight hardware capture omitted by today's query). */
  crossDayWakeRevision: number
  changedKeys: ReadonlySet<string>
  removedTaskKeys: ReadonlySet<string>
  nudge(priorityRef?: { taskKey: string; sessionRef: string }): void
  /** Perform one-shot baseline reconciliation once the day's authoritative sessionKey set settles. */
  reconcileBaseline(): void
  /** Authoritatively verify cloud candidates (`taskKey -> { sessionRef, fingerprint }`) discovered
   * by read-only delivery/history scans via batch-get so valid rows join `watch.items` and clear
   * stale `removedTaskKeys` without resurrecting genuinely deleted recordings. */
  observeDiscoveredRefs(candidates: ReadonlyMap<string, RecordingWatchDiscoveredCandidate>): void
}

const EMPTY_ITEMS: readonly RecordingWatchItem[] = []
const EMPTY_KEYS: ReadonlySet<string> = new Set()

/**
 * Shared read-only live observer for today's recordings.
 * Combines SSE `recording_day_changed` real-time wakes with bounded,
 * visibility/network-aware fallback polling, atomic per-page commits,
 * and cross-page backfill/deletion reconciliation.
 */
export function useRecordingWatch({
  accountScope,
  dateStamp,
  window: dayWindow,
  active,
  getKnownSessionKeys,
  getDisplayedCloudRefs,
  isBaselineItemStale,
}: UseRecordingWatchOptions): RecordingWatchState {
  const scopeKey = accountScope
    ? `${accountScope}:${String(dateStamp)}:${dayWindow ? `${String(dayWindow.dateStamp)}-${String(dayWindow.endStamp)}` : 'local'}`
    : ''
  const getKnownSessionKeysRef = useRef(getKnownSessionKeys)
  getKnownSessionKeysRef.current = getKnownSessionKeys
  const getDisplayedCloudRefsRef = useRef(getDisplayedCloudRefs)
  getDisplayedCloudRefsRef.current = getDisplayedCloudRefs
  const isBaselineItemStaleRef = useRef(isBaselineItemStale)
  isBaselineItemStaleRef.current = isBaselineItemStale

  const [state, setState] = useState<{
    scope: string
    items: readonly RecordingWatchItem[]
    ready: boolean
    realtimeActive: boolean
    revision: number
    bodyRevision: number
    sseWakeRevision: number
    crossDayWakeRevision: number
    changedKeys: ReadonlySet<string>
    removedTaskKeys: ReadonlySet<string>
  }>(() => ({
    scope: '',
    items: EMPTY_ITEMS,
    ready: false,
    realtimeActive: false,
    revision: 0,
    bodyRevision: 0,
    sseWakeRevision: 0,
    crossDayWakeRevision: 0,
    changedKeys: EMPTY_KEYS,
    removedTaskKeys: EMPTY_KEYS,
  }))

  const nudgeRef = useRef<(priorityRef?: { taskKey: string; sessionRef: string }) => void>(() => {})
  const nudge = useCallback((priorityRef?: { taskKey: string; sessionRef: string }) => {
    nudgeRef.current(priorityRef)
  }, [])
  const reconcileBaselineRef = useRef<() => void>(() => {})
  const reconcileBaseline = useCallback(() => { reconcileBaselineRef.current() }, [])
  const observeDiscoveredRefsRef = useRef<(candidates: ReadonlyMap<string, RecordingWatchDiscoveredCandidate>) => void>(() => {})
  const observeDiscoveredRefs = useCallback((candidates: ReadonlyMap<string, RecordingWatchDiscoveredCandidate>) => {
    observeDiscoveredRefsRef.current(candidates)
  }, [])

  // Retain per-scope baseline across temporary inactive pauses (e.g. Calendar overlay
  // keeping the recording surface mounted with `active=false`), clearing strictly when `scopeKey` changes.
  const retainedScopeRef = useRef<WatchScopeState>()
  if (retainedScopeRef.current && retainedScopeRef.current.scopeKey !== scopeKey) {
    retainedScopeRef.current = undefined
  }

  useEffect(() => {
    if (!active || !accountScope || !scopeKey) {
      nudgeRef.current = () => {}
      reconcileBaselineRef.current = () => {}
      observeDiscoveredRefsRef.current = () => {}
      return
    }
    const retained = retainedScopeRef.current?.scopeKey === scopeKey ? retainedScopeRef.current : undefined
    const s = retained ? cloneWatchScopeState(retained) : createWatchScopeState(scopeKey)
    let disposed = false
    let timer: ReturnType<typeof setTimeout> | undefined
    let debounceTimer: ReturnType<typeof setTimeout> | undefined
    let inFlight: AbortController | undefined
    let requestSeq = 0
    let sseConnected = recordingRealtimeSignals.isConnected(accountScope)
    let dirty: false | 'normal' | 'sse' | 'resume' = false
    let errorCount = 0

    const clearTimers = () => {
      if (timer !== undefined) { clearTimeout(timer); timer = undefined }
      if (debounceTimer !== undefined) { clearTimeout(debounceTimer); debounceTimer = undefined }
    }
    const abortInFlight = () => {
      if (inFlight) { inFlight.abort(); inFlight = undefined }
    }
    const currentRealtimeActive = () => s.serverSupportsRealtime && sseConnected

    const scheduleNext = () => {
      if (disposed || !isRecordingForeground()) return
      if (timer !== undefined) clearTimeout(timer)
      const delayMs = computeWatchNextDelayMs(s, currentRealtimeActive(), errorCount, Date.now())
      timer = setTimeout(() => { timer = undefined; void runProbe('timer') }, delayMs)
    }

    const scheduleDebounced = (reason: 'sse' | 'resume' | 'nudge', delayMs: number) => {
      if (disposed || !isRecordingForeground()) return
      if (inFlight) {
        if (dirty !== 'sse') dirty = reason === 'sse' ? 'sse' : reason === 'resume' ? 'resume' : 'normal'
        return
      }
      if (debounceTimer !== undefined) {
        if (reason === 'sse' || reason === 'resume') clearTimeout(debounceTimer)
        else return
      }
      debounceTimer = setTimeout(() => {
        debounceTimer = undefined
        void runProbe(reason)
      }, delayMs)
    }

    const applySnapshot = (opts: {
      isBaseline: boolean
      itemsAdded?: boolean
      structuralChanged: boolean
      bodyChanged: boolean
      progressChanged: boolean
      sseWake: boolean
      crossDayWake?: boolean
    }) => {
      const realtimeActive = currentRealtimeActive()
      const crossDayWake = opts.crossDayWake === true
      if (!opts.isBaseline && !opts.itemsAdded && !opts.structuralChanged && !opts.bodyChanged && !opts.progressChanged && !opts.sseWake && !crossDayWake) {
        setState(prev => (
          prev.scope === scopeKey && prev.ready && prev.realtimeActive === realtimeActive
            ? prev
            : prev.scope === scopeKey
              ? { ...prev, ready: true, realtimeActive }
              : {
                  scope: scopeKey,
                  items: sortWatchItems(s.byTaskKey.values()),
                  ready: true,
                  realtimeActive,
                  revision: 0,
                  bodyRevision: 0,
                  sseWakeRevision: 0,
                  crossDayWakeRevision: 0,
                  changedKeys: new Set(s.changedKeys),
                  removedTaskKeys: new Set(s.removedTaskKeys),
                }
        ))
        return
      }
      const ordered = sortWatchItems(s.byTaskKey.values())
      const changedSnapshot = new Set(s.changedKeys)
      const removedSnapshot = new Set(s.removedTaskKeys)
      setState(prev => {
        const sameScope = prev.scope === scopeKey
        return {
          scope: scopeKey,
          items: ordered,
          ready: true,
          realtimeActive,
          revision: (sameScope ? prev.revision : 0) + (opts.structuralChanged ? 1 : 0),
          bodyRevision: (sameScope ? prev.bodyRevision : 0) + (opts.bodyChanged ? 1 : 0),
          sseWakeRevision: (sameScope ? prev.sseWakeRevision : 0) + (opts.sseWake ? 1 : 0),
          crossDayWakeRevision: (sameScope ? prev.crossDayWakeRevision : 0) + (crossDayWake ? 1 : 0),
          changedKeys: changedSnapshot,
          removedTaskKeys: removedSnapshot,
        }
      })
    }

    const runBaselineReconciliation = () => {
      if (disposed || !s.hasBaseline || s.pendingBaselineKeys.size === 0) return
      const known = getKnownSessionKeysRef.current?.()
      if (known === undefined) return
      const mode: 'initial-baseline' | 'initial-sweep' = s.baselineComplete ? 'initial-sweep' : 'initial-baseline'
      const realtimeActive = currentRealtimeActive()
      let needBodySync = false
      for (const key of [...s.pendingBaselineKeys]) {
        s.pendingBaselineKeys.delete(key)
        const item = s.byTaskKey.get(key)
        if (!item || !item.readable) continue
        if (!known.has(item.sessionKey)) {
          s.changedKeys.add(item.taskKey)
          needBodySync = true
        } else if (isBaselineItemStaleRef.current?.(item, { mode, realtimeActive })) {
          needBodySync = true
        }
      }
      if (needBodySync) {
        applySnapshot({
          isBaseline: false,
          structuralChanged: true,
          bodyChanged: true,
          progressChanged: false,
          sseWake: false,
        })
      }
    }
    reconcileBaselineRef.current = runBaselineReconciliation

    const mergeWithCurrentCtx = (
      incoming: readonly RecordingWatchItem[],
      mode: 'normal' | 'initial-baseline' | 'initial-sweep',
      delta: ReturnType<typeof createWatchDelta>,
    ) => {
      mergeWatchItems(s, incoming, {
        mode,
        dateStamp,
        dayWindow,
        realtimeActive: currentRealtimeActive(),
        known: getKnownSessionKeysRef.current?.(),
        displayedCloudRefs: getDisplayedCloudRefsRef.current?.(),
        isBaselineItemStale: isBaselineItemStaleRef.current,
      }, delta)
    }

    const publishMissingKnownSessions = () => {
      const missingDelta = { structuralChanged: false, bodyChanged: false }
      reconcileWatchMissingKnownSessions(
        s,
        getKnownSessionKeysRef.current?.(),
        new Set([...s.byTaskKey.values()].map(item => item.sessionKey)),
        missingDelta,
      )
      if (missingDelta.structuralChanged || missingDelta.bodyChanged) {
        applySnapshot({
          isBaseline: false,
          structuralChanged: missingDelta.structuralChanged,
          bodyChanged: missingDelta.bodyChanged,
          progressChanged: false,
          sseWake: false,
        })
      }
    }

    const runProbe = async (trigger: 'mount' | 'timer' | 'sse' | 'resume' | 'nudge') => {
      if (disposed || !isRecordingForeground()) return
      if (inFlight) {
        if (dirty !== 'sse') dirty = trigger === 'sse' ? 'sse' : trigger === 'resume' ? 'resume' : 'normal'
        return
      }
      if (trigger === 'sse' || trigger === 'resume') s.pendingWakeAdvance = true
      if (trigger === 'resume') {
        for (const entry of s.pendingDiscoveredRefs.values()) entry.nextAttemptAt = 0
      }
      if (timer !== undefined) { clearTimeout(timer); timer = undefined }
      const controller = new AbortController()
      inFlight = controller
      const seq = ++requestSeq
      const probeNow = Date.now()
      s.lastProbeAt = probeNow
      let madeDiscoveredProgress = false

      const verifyMissingSuspects = async (
        coveredKeys: ReadonlySet<string>,
        explicitSuspects?: ReadonlyMap<string, string>,
      ): Promise<boolean> => {
        const suspects = explicitSuspects ? new Map(explicitSuspects) : new Map<string, string>()
        if (!explicitSuspects) {
          const displayedCloud = getDisplayedCloudRefsRef.current?.()
          for (const [key, item] of s.byTaskKey.entries()) {
            if (!coveredKeys.has(key) && item.sessionRef) suspects.set(key, item.sessionRef)
          }
          if (displayedCloud) {
            for (const [key, sessionRef] of displayedCloud.entries()) {
              if (!coveredKeys.has(key) && !s.removedTaskKeys.has(key) && !s.pendingDiscoveredRefs.has(key) && sessionRef && !suspects.has(key)) {
                suspects.set(key, sessionRef)
              }
            }
          }
        }
        if (suspects.size === 0) return false
        let anyChanged = false
        const { from: dayFrom } = watchDayBounds(dateStamp, dayWindow)
        const suspectEntries = [...suspects.entries()]
        for (let offset = 0; offset < suspectEntries.length; offset += PENDING_BATCH_LIMIT) {
          if (disposed || controller.signal.aborted || seq !== requestSeq) return anyChanged
          const chunk = suspectEntries.slice(offset, offset + PENDING_BATCH_LIMIT)
          const verifyPage = await callArkme<RecordingWatchPage>('recordings.watch', {
            dateStamp,
            ...(dayWindow ? { window: dayWindow } : {}),
            pendingSessionRefs: chunk.map(([, ref]) => ref),
          }, controller.signal)
          if (disposed || controller.signal.aborted || seq !== requestSeq) return anyChanged

          const verifyDelta = createWatchDelta()
          const unavailable = new Set(verifyPage.unavailableTaskKeys ?? [])
          const returnedByKey = new Map(verifyPage.items.map(item => [item.taskKey, item]))
          for (const [key, sessionRef] of chunk) {
            const returned = returnedByKey.get(key)
            if (unavailable.has(key) || (returned !== undefined && !watchItemMatchesDay(returned, dateStamp, dayWindow))) {
              s.verifiedCrossDayKeys.delete(key)
              confirmWatchRemoval(s, key, verifyDelta, true)
            } else if (returned !== undefined) {
              if (returned.startAtMillis < dayFrom) s.verifiedCrossDayKeys.add(key)
              mergeWithCurrentCtx([returned], 'normal', verifyDelta)
            } else if (!s.byTaskKey.has(key) && sessionRef && !s.pendingDiscoveredRefs.has(key)) {
              s.pendingDiscoveredRefs.set(key, {
                sessionRef,
                fingerprint: '',
                attempts: 1,
                nextAttemptAt: Date.now() + ERROR_BACKOFF_BASE_MS,
              })
            }
          }
          if (verifyDelta.itemsAdded || verifyDelta.structuralChanged || verifyDelta.bodyChanged || verifyDelta.progressChanged) {
            anyChanged = true
            updateWatchPendingStall(s, Date.now())
            applySnapshot({ isBaseline: false, ...verifyDelta, sseWake: false })
          }
        }
        return anyChanged
      }

      try {
        const isBaseline = !s.hasBaseline
        const { pendingSessionRefs, attemptedPriority, attemptedDiscovered } = buildWatchPendingBatch(s, probeNow)
        const headPage = await callArkme<RecordingWatchPage>('recordings.watch', {
          dateStamp,
          ...(dayWindow ? { window: dayWindow } : {}),
          ...(pendingSessionRefs.length > 0 ? { pendingSessionRefs } : {}),
        }, controller.signal)
        if (disposed || controller.signal.aborted || seq !== requestSeq) return
        if (!headPage || !Array.isArray(headPage.items)) {
          errorCount += 1
          if (!s.hasBaseline) s.hadBaselineFailure = true
          return
        }

        s.serverSupportsRealtime = headPage.realtimeInvalidation === true
        errorCount = 0

        // 1. Apply and immediately publish the head page atomically BEFORE any continuation requests.
        const headDelta = createWatchDelta()
        const headCount = typeof headPage.headCount === 'number' && Number.isSafeInteger(headPage.headCount) && headPage.headCount >= 0
          ? Math.min(headPage.headCount, headPage.items.length)
          : headPage.items.length
        const queryHeadItems = headPage.items.slice(0, headCount)
        const queryHeadKeys = new Set(queryHeadItems.map(item => item.taskKey))
        const allReturnedKeys = new Set(headPage.items.map(item => item.taskKey))
        const fullDayCovered = headPage.nextCursor === ''
        const fullDaySuspects = new Map<string, string>()
        const headSuspects = new Map<string, string>()

        if (isBaseline) {
          mergeWithCurrentCtx(headPage.items, 'initial-baseline', headDelta)
        } else if (!s.baselineComplete && attemptedDiscovered.size > 0) {
          const normalItems: RecordingWatchItem[] = []
          const discoveredBaselineItems: RecordingWatchItem[] = []
          for (const item of headPage.items) {
            if (!queryHeadKeys.has(item.taskKey) && attemptedDiscovered.has(item.taskKey)) {
              discoveredBaselineItems.push(item)
            } else {
              normalItems.push(item)
            }
          }
          if (normalItems.length > 0) mergeWithCurrentCtx(normalItems, 'normal', headDelta)
          if (discoveredBaselineItems.length > 0) mergeWithCurrentCtx(discoveredBaselineItems, 'initial-sweep', headDelta)
        } else {
          mergeWithCurrentCtx(headPage.items, 'normal', headDelta)
        }

        madeDiscoveredProgress = adjudicateWatchBatchResults(
          s, headPage, attemptedPriority, attemptedDiscovered, { dateStamp, dayWindow }, Date.now(),
        )

        if (isBaseline && s.hadBaselineFailure) {
          s.hadBaselineFailure = false
          if (s.byTaskKey.size > 0) headDelta.bodyChanged = true
        }

        if (fullDayCovered) {
          const { from: dayFrom } = watchDayBounds(dateStamp, dayWindow)
          const now = Date.now()
          if (trigger === 'sse' || trigger === 'resume' || now - s.lastCrossDayVerifyAt >= CONTINUATION_SWEEP_INTERVAL_MS) {
            s.verifiedCrossDayKeys.clear()
            s.lastCrossDayVerifyAt = now
          }
          for (const item of headPage.items) {
            if (item.startAtMillis < dayFrom && watchItemMatchesDay(item, dateStamp, dayWindow)) {
              s.verifiedCrossDayKeys.add(item.taskKey)
            }
          }
          s.baselineComplete = true
          s.sweepCursor = ''
          s.periodicCycleKeys = null
          s.lastFullCycleAt = now
          const confirmedUnavailable = new Set(headPage.unavailableTaskKeys ?? [])
          for (const key of confirmedUnavailable) {
            if (allReturnedKeys.has(key)) continue
            s.verifiedCrossDayKeys.delete(key)
            confirmWatchRemoval(s, key, headDelta, true)
          }
          const displayedCloud = getDisplayedCloudRefsRef.current?.()
          for (const [key, prev] of [...s.byTaskKey.entries()]) {
            if (allReturnedKeys.has(key) || confirmedUnavailable.has(key)) continue
            if (prev.sessionRef) {
              if (!(prev.startAtMillis < dayFrom && s.verifiedCrossDayKeys.has(key))) {
                fullDaySuspects.set(key, prev.sessionRef)
              }
            } else {
              confirmWatchRemoval(s, key, headDelta, !isBaseline)
            }
          }
          if (displayedCloud) {
            for (const [key, sessionRef] of displayedCloud.entries()) {
              if (allReturnedKeys.has(key) || confirmedUnavailable.has(key) || s.byTaskKey.has(key) || s.removedTaskKeys.has(key) || s.pendingDiscoveredRefs.has(key) || !sessionRef) continue
              if (!s.verifiedCrossDayKeys.has(key)) fullDaySuspects.set(key, sessionRef)
            }
          }
          if (fullDaySuspects.size === 0) {
            reconcileWatchMissingKnownSessions(
              s,
              getKnownSessionKeysRef.current?.(),
              new Set([...s.byTaskKey.values()].map(item => item.sessionKey)),
              headDelta,
            )
          }
        } else {
          const confirmedUnavailable = new Set(headPage.unavailableTaskKeys ?? [])
          const headFloor = queryHeadItems.length > 0
            ? Math.min(...queryHeadItems.map(item => item.startAtMillis))
            : Number.POSITIVE_INFINITY
          for (const key of [...s.prevHeadKeys, ...confirmedUnavailable]) {
            if (allReturnedKeys.has(key)) continue
            const prev = s.byTaskKey.get(key)
            if (confirmedUnavailable.has(key)) {
              confirmWatchRemoval(s, key, headDelta, true)
            } else if (prev !== undefined && prev.startAtMillis > headFloor) {
              if (prev.sessionRef) headSuspects.set(key, prev.sessionRef)
              else confirmWatchRemoval(s, key, headDelta, !isBaseline)
            }
          }
        }

        s.prevHeadKeys = queryHeadKeys
        s.hasBaseline = true
        updateWatchPendingStall(s, Date.now())
        const sseWake = s.pendingWakeAdvance || trigger === 'sse' || trigger === 'resume'
        s.pendingWakeAdvance = false
        const headObservedChange = headDelta.itemsAdded || headDelta.structuralChanged || headDelta.bodyChanged || headDelta.progressChanged
        applySnapshot({
          isBaseline,
          ...headDelta,
          sseWake,
          crossDayWake: sseWake && !headObservedChange,
        })

        let headSuspectsChanged = false
        if (fullDayCovered && fullDaySuspects.size > 0) {
          await verifyMissingSuspects(allReturnedKeys, fullDaySuspects)
          if (disposed || controller.signal.aborted || seq !== requestSeq) return
          publishMissingKnownSessions()
        } else if (!fullDayCovered && headSuspects.size > 0) {
          headSuspectsChanged = await verifyMissingSuspects(allReturnedKeys, headSuspects)
          if (disposed || controller.signal.aborted || seq !== requestSeq) return
        }

        // 2. Multi-page continuation sweep (commits each page atomically upon success).
        if (!fullDayCovered && headPage.nextCursor !== '') {
          const fullCycleDue = Date.now() - s.lastFullCycleAt >= CONTINUATION_SWEEP_INTERVAL_MS
          const shouldBurstSweep = (trigger === 'sse' && !headDelta.structuralChanged && !headDelta.bodyChanged && !headSuspectsChanged) || trigger === 'resume'
          if (fullCycleDue) {
            s.lastFullCycleAt = Date.now()
            if (!s.sweepCursor) s.periodicCycleKeys = new Set(allReturnedKeys)
            else if (s.periodicCycleKeys) { for (const key of allReturnedKeys) s.periodicCycleKeys.add(key) }
            const cursorToUse = s.sweepCursor || headPage.nextCursor
            try {
              const nextPage = await callArkme<RecordingWatchPage>('recordings.watch', {
                dateStamp,
                ...(dayWindow ? { window: dayWindow } : {}),
                cursor: cursorToUse,
              }, controller.signal)
              if (disposed || controller.signal.aborted || seq !== requestSeq) return
              if (s.periodicCycleKeys) { for (const item of nextPage.items) s.periodicCycleKeys.add(item.taskKey) }
              const pageDelta = createWatchDelta()
              mergeWithCurrentCtx(nextPage.items, s.baselineComplete ? 'normal' : 'initial-sweep', pageDelta)
              if (pageDelta.itemsAdded || pageDelta.structuralChanged || pageDelta.bodyChanged || pageDelta.progressChanged) {
                updateWatchPendingStall(s, Date.now())
                applySnapshot({ isBaseline: false, ...pageDelta, sseWake: false })
              }
              s.sweepCursor = nextPage.nextCursor
              if (!s.sweepCursor) {
                s.baselineComplete = true
                const completedCycle = s.periodicCycleKeys
                s.periodicCycleKeys = null
                if (completedCycle) await verifyMissingSuspects(completedCycle)
                publishMissingKnownSessions()
              }
            } catch (sweepErr) {
              if (disposed || controller.signal.aborted || seq !== requestSeq) return
              if (sweepErr instanceof DOMException && sweepErr.name === 'AbortError') return
              s.sweepCursor = ''
              s.periodicCycleKeys = null
            }
          } else if (shouldBurstSweep) {
            const burstSweptKeys = new Set(allReturnedKeys)
            let cursor = headPage.nextCursor
            let pagesRead = 0
            let reachedEnd = false
            while (cursor && pagesRead < MAX_BURST_SWEEP_PAGES) {
              const nextPage = await callArkme<RecordingWatchPage>('recordings.watch', {
                dateStamp,
                ...(dayWindow ? { window: dayWindow } : {}),
                cursor,
              }, controller.signal)
              if (disposed || controller.signal.aborted || seq !== requestSeq) return
              pagesRead += 1
              for (const item of nextPage.items) burstSweptKeys.add(item.taskKey)
              const pageDelta = createWatchDelta()
              mergeWithCurrentCtx(nextPage.items, s.baselineComplete ? 'normal' : 'initial-sweep', pageDelta)
              if (pageDelta.itemsAdded || pageDelta.structuralChanged || pageDelta.bodyChanged || pageDelta.progressChanged) {
                updateWatchPendingStall(s, Date.now())
                applySnapshot({ isBaseline: false, ...pageDelta, sseWake: false })
              }
              cursor = nextPage.nextCursor
              if (!cursor) { reachedEnd = true; break }
            }
            if (reachedEnd) {
              s.baselineComplete = true
              s.sweepCursor = ''
              s.periodicCycleKeys = null
              s.lastFullCycleAt = Date.now()
              await verifyMissingSuspects(burstSweptKeys)
              publishMissingKnownSessions()
            }
          }
        }
      } catch (error) {
        if (disposed || controller.signal.aborted || seq !== requestSeq) return
        if (error instanceof DOMException && error.name === 'AbortError') return
        errorCount += 1
        if (!s.hasBaseline) s.hadBaselineFailure = true
      } finally {
        if (inFlight === controller) inFlight = undefined
        if (!disposed && seq === requestSeq) {
          const pendingDirty = dirty
          dirty = false
          const finishNow = Date.now()
          const hasDueDiscovered = [...s.pendingDiscoveredRefs.values()].some(entry => entry.nextAttemptAt <= finishNow)
          const drainDiscovered = madeDiscoveredProgress && hasDueDiscovered
          if ((pendingDirty || drainDiscovered) && isRecordingForeground()) {
            const nextTrigger = pendingDirty === 'sse' ? 'sse' : pendingDirty === 'resume' ? 'resume' : 'nudge'
            scheduleDebounced(nextTrigger, nextTrigger === 'sse' ? SSE_DEBOUNCE_MS : RESUME_DEBOUNCE_MS)
          } else {
            scheduleNext()
          }
        }
      }
    }

    nudgeRef.current = priorityRef => {
      if (priorityRef?.taskKey && priorityRef.sessionRef) {
        s.priorityRefreshRefs.set(priorityRef.taskKey, priorityRef.sessionRef)
      }
      errorCount = 0
      scheduleDebounced('nudge', RESUME_DEBOUNCE_MS)
    }
    observeDiscoveredRefsRef.current = candidates => {
      if (disposed || candidates.size === 0) return
      if (!enqueueWatchDiscoveredRefs(s, candidates)) return
      errorCount = 0
      if (inFlight) {
        if (!dirty) dirty = 'normal'
      } else if (debounceTimer === undefined) {
        void runProbe('nudge')
      }
    }

    const unsubscribeRealtime = recordingRealtimeSignals.subscribe(accountScope, event => {
      if (disposed) return
      if (event.kind === 'connection') {
        sseConnected = event.connected
        const realtimeActive = currentRealtimeActive()
        setState(prev => (
          prev.scope !== scopeKey || prev.realtimeActive === realtimeActive
            ? prev
            : { ...prev, realtimeActive }
        ))
        if (!inFlight) scheduleNext()
        return
      }
      errorCount = 0
      scheduleDebounced('sse', SSE_DEBOUNCE_MS)
    })

    const unsubscribeForeground = subscribeRecordingForeground({
      onResume: () => {
        if (disposed) return
        errorCount = 0
        scheduleDebounced('resume', RESUME_DEBOUNCE_MS)
      },
      onPause: () => {
        if (disposed) return
        clearTimers()
        abortInFlight()
      },
    })

    const onFocusOrPageShow = () => {
      if (disposed || !isRecordingForeground()) return
      if (Date.now() - s.lastProbeAt < FOCUS_MIN_GAP_MS) return
      scheduleDebounced('resume', RESUME_DEBOUNCE_MS)
    }
    if (typeof window !== 'undefined') {
      window.addEventListener('focus', onFocusOrPageShow)
      window.addEventListener('pageshow', onFocusOrPageShow)
    }

    if (isRecordingForeground()) {
      void runProbe(retained?.hasBaseline ? 'resume' : 'mount')
    } else if (retained?.hasBaseline) {
      // Sync latest connection status immediately if re-activated while offline/hidden.
      const realtimeActive = currentRealtimeActive()
      setState(prev => (prev.scope !== scopeKey || prev.realtimeActive === realtimeActive ? prev : { ...prev, realtimeActive }))
    }

    return () => {
      retainedScopeRef.current = cloneWatchScopeState(s)
      disposed = true
      nudgeRef.current = () => {}
      reconcileBaselineRef.current = () => {}
      observeDiscoveredRefsRef.current = () => {}
      clearTimers()
      abortInFlight()
      unsubscribeRealtime()
      unsubscribeForeground()
      if (typeof window !== 'undefined') {
        window.removeEventListener('focus', onFocusOrPageShow)
        window.removeEventListener('pageshow', onFocusOrPageShow)
      }
    }
  }, [active, accountScope, dateStamp, dayWindow?.dateStamp, dayWindow?.endStamp, scopeKey])

  if (!active || !scopeKey || state.scope !== scopeKey) {
    return {
      items: EMPTY_ITEMS,
      ready: false,
      realtimeActive: false,
      revision: 0,
      bodyRevision: 0,
      sseWakeRevision: 0,
      crossDayWakeRevision: 0,
      changedKeys: EMPTY_KEYS,
      removedTaskKeys: EMPTY_KEYS,
      nudge,
      reconcileBaseline,
      observeDiscoveredRefs,
    }
  }
  return {
    items: state.items,
    ready: state.ready,
    realtimeActive: state.realtimeActive,
    revision: state.revision,
    bodyRevision: state.bodyRevision,
    sseWakeRevision: state.sseWakeRevision,
    crossDayWakeRevision: state.crossDayWakeRevision,
    changedKeys: state.changedKeys,
    removedTaskKeys: state.removedTaskKeys,
    nudge,
    reconcileBaseline,
    observeDiscoveredRefs,
  }
}
