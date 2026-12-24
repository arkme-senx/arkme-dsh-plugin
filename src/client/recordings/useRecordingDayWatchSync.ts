import { useEffect, useRef, type Dispatch, type MutableRefObject, type SetStateAction } from 'react'
import { RecordingViewUpdating } from '../../recording-transcript-page.js'
import type { RecordingWatchItem } from '../../recording-watch.js'
import type { ArkmeRecordingDay, ArkmeRecordingDayPartial, ArkmeRecordingWindow } from '../../types.js'
import { callArkme } from '../api.js'
import { mergeRecordingDayParts } from './recording-day-parts.js'
import { reconcileRecordingDayRefresh } from './recording-day-refresh.js'
import {
  computeBoundedBackoffMs,
  isRecordingForeground,
  subscribeRecordingForeground,
  type BoundedBackoffOptions,
} from './recording-foreground-lifecycle.js'

const DAY_PART_RETRY_BACKOFF: BoundedBackoffOptions = {
  baseMs: 2_000,
  maxFastRetries: 4,
  fastCapMs: 16_000,
  recoveryMs: 60_000,
}
const OVERVIEW_RECOVERY_BACKOFF: BoundedBackoffOptions = {
  baseMs: 5_000,
  maxFastRetries: 4,
  fastCapMs: 60_000,
  recoveryMs: 60_000,
}
const TRANSCRIPT_SYNC_BACKOFF: BoundedBackoffOptions = {
  baseMs: 1_500,
  maxFastRetries: 4,
  fastCapMs: 12_000,
  recoveryMs: 60_000,
}
const COLD_START_RECOVERY_MS = 60_000

/**
 * Bounded foreground/online-gated retry loader for secondary day parts (`coverage` or `metrics`).
 * Replaces separate copy-pasted retry effects for each part.
 */
export function useRecordingDayPartRetry(options: {
  part: 'coverage' | 'metrics'
  dayScope: string
  currentDayScopeRef: MutableRefObject<string>
  dateStamp: number
  dayWindow?: ArkmeRecordingWindow | undefined
  revisionDepsKey: string
  dayRef: MutableRefObject<ArkmeRecordingDay | undefined>
  publishDayPart: (value: ArkmeRecordingDayPartial) => void
}): void {
  const { part, dayScope, currentDayScopeRef, dateStamp, dayWindow, revisionDepsKey, dayRef, publishDayPart } = options
  const publishRef = useRef(publishDayPart)
  publishRef.current = publishDayPart

  useEffect(() => {
    const controller = new AbortController()
    let timer: ReturnType<typeof setTimeout> | undefined
    let attempts = 0
    let applied = false
    let inFlight = false
    const clearTimer = () => {
      if (timer !== undefined) { clearTimeout(timer); timer = undefined }
    }
    const canRunNow = () => (
      !controller.signal.aborted
      && currentDayScopeRef.current === dayScope
      && isRecordingForeground()
    )
    const scheduleRetry = () => {
      if (applied || !canRunNow() || timer !== undefined) return
      attempts += 1
      timer = setTimeout(() => { timer = undefined; void run() }, computeBoundedBackoffMs(attempts, DAY_PART_RETRY_BACKOFF))
    }
    const run = async () => {
      if (applied || inFlight || controller.signal.aborted || currentDayScopeRef.current !== dayScope) return
      inFlight = true
      try {
        const value = await callArkme<ArkmeRecordingDayPartial>('recordings.day', {
          dateStamp, part, ...(dayWindow ? { window: dayWindow } : {}),
        }, controller.signal)
        if (controller.signal.aborted || currentDayScopeRef.current !== dayScope) return
        applied = true
        if (part === 'coverage' && value.coverage) {
          publishRef.current({ dateStamp: value.dateStamp, coverage: value.coverage })
        } else if (part === 'metrics' && value.metrics) {
          publishRef.current({ dateStamp: value.dateStamp, metrics: value.metrics })
        }
      } catch {
        if (controller.signal.aborted || currentDayScopeRef.current !== dayScope) return
        if (part === 'coverage' && !dayRef.current?.coverage) {
          publishRef.current({ dateStamp, coverage: { state: 'error', intervals: [] } })
        }
        scheduleRetry()
      } finally {
        inFlight = false
      }
    }
    const unsubscribe = subscribeRecordingForeground({
      onResume: () => {
        if (!applied && !inFlight && canRunNow()) {
          clearTimer()
          attempts = 0
          void run()
        }
      },
      onPause: clearTimer,
    })
    void run()
    return () => {
      controller.abort()
      clearTimer()
      unsubscribe()
    }
  }, [part, dayScope, dateStamp, dayWindow?.dateStamp, dayWindow?.endStamp, revisionDepsKey, currentDayScopeRef, dayRef])
}

/**
 * Bounded, foreground/online-gated recovery for multi-page day overview failures (both initial
 * uncached 503 and V1->V2 refresh 503 where V1 overview remains displayed visually) so full-day
 * timeline, playable map, knownSessionKeys, and pending baseline reconciliation always converge.
 */
export function useRecordingOverviewRecovery(options: {
  active: boolean
  dayScope: string
  targetKey: string
  ready: boolean
  loading: boolean
  staleUpdating: boolean
  error: string
  retry: () => void
}): void {
  const { active, dayScope, targetKey, ready, loading, staleUpdating, error, retry } = options
  const retryRef = useRef(retry)
  retryRef.current = retry
  const recoveryRef = useRef<{ scope: string; targetKey: string; attempts: number }>({
    scope: '',
    targetKey: '',
    attempts: 0,
  })

  useEffect(() => {
    if (recoveryRef.current.scope !== dayScope || recoveryRef.current.targetKey !== targetKey || ready) {
      recoveryRef.current = { scope: dayScope, targetKey, attempts: 0 }
    }
    if (!active || ready || loading || staleUpdating || error === '') return
    let timer: ReturnType<typeof setTimeout> | undefined
    const clearTimer = () => {
      if (timer !== undefined) { clearTimeout(timer); timer = undefined }
    }
    const schedule = () => {
      clearTimer()
      if (!isRecordingForeground()) return
      const nextAttempt = recoveryRef.current.attempts + 1
      const delayMs = computeBoundedBackoffMs(nextAttempt, OVERVIEW_RECOVERY_BACKOFF)
      timer = setTimeout(() => {
        timer = undefined
        if (!isRecordingForeground()) return
        recoveryRef.current = { scope: dayScope, targetKey, attempts: nextAttempt }
        retryRef.current()
      }, delayMs)
    }
    const unsubscribe = subscribeRecordingForeground({
      onResume: () => {
        clearTimer()
        recoveryRef.current = { scope: dayScope, targetKey, attempts: recoveryRef.current.attempts + 1 }
        retryRef.current()
      },
      onPause: clearTimer,
    })
    schedule()
    return () => {
      clearTimer()
      unsubscribe()
    }
  }, [active, dayScope, targetKey, ready, loading, staleUpdating, error])
}

export interface UseRecordingDayWatchSyncOptions {
  active: boolean
  watchActive: boolean
  dayScope: string
  currentDayScopeRef: MutableRefObject<string>
  dateStamp: number
  dayWindow?: ArkmeRecordingWindow | undefined
  dayLoaded: boolean
  dayLoading: boolean
  dayError: string
  dayRetryRevision: number
  dayTranscriptHasPending: boolean
  watchReady: boolean
  watchRevision: number
  watchBodyRevision: number
  watchSseWakeRevision: number
  watchItemsRef: MutableRefObject<readonly RecordingWatchItem[]>
  watchChangedKeysRef: MutableRefObject<ReadonlySet<string>>
  dayRef: MutableRefObject<ArkmeRecordingDay | undefined>
  dayReadRevisionRef: MutableRefObject<number>
  speakerMutationRevisionRef: MutableRefObject<number>
  pendingStaleOverviewSyncRef: MutableRefObject<{ scope: string; token: number }>
  originFilterLoading: boolean
  originSpeakerSyncRef: MutableRefObject<{ needsServerOriginFilter: boolean; retryOriginFilter: () => void }>
  refreshTranscriptPages: (
    next: ArkmeRecordingDay['transcript'],
    signal: AbortSignal,
    force?: boolean,
    beforePublish?: () => boolean,
  ) => Promise<ArkmeRecordingDay['transcript'] | undefined>
  setDay: Dispatch<SetStateAction<ArkmeRecordingDay | undefined>>
  setDayRefreshError: (message: string) => void
  setWatchMetaRevision: Dispatch<SetStateAction<number>>
  setDayRetryRevision: Dispatch<SetStateAction<number>>
  errorMessage: (error: unknown) => string
}

/**
 * Synchronizes shared watch observations into:
 * 1) metadata (`coverage`/`metrics`/calendar) invalidation,
 * 2) bounded cold-start error self-healing (watch burst + 60s foreground timer + online resume),
 * 3) single per-day coalescing in-place transcript sync lifecycle (never aborts in-flight refresh
 *    on back-to-back SSE wakes; consumes captured revisions strictly after publish).
 */
export function useRecordingDayWatchSync({
  active,
  watchActive,
  dayScope,
  currentDayScopeRef,
  dateStamp,
  dayWindow,
  dayLoaded,
  dayLoading,
  dayError,
  dayRetryRevision,
  dayTranscriptHasPending,
  watchReady,
  watchRevision,
  watchBodyRevision,
  watchSseWakeRevision,
  watchItemsRef,
  watchChangedKeysRef,
  dayRef,
  dayReadRevisionRef,
  speakerMutationRevisionRef,
  pendingStaleOverviewSyncRef,
  originFilterLoading,
  originSpeakerSyncRef,
  refreshTranscriptPages,
  setDay,
  setDayRefreshError,
  setWatchMetaRevision,
  setDayRetryRevision,
  errorMessage,
}: UseRecordingDayWatchSyncOptions): void {
  const watchSyncRef = useRef({
    scope: '',
    revision: 0,
    appliedBodyRevision: 0,
    appliedSseWakeRevision: 0,
    consumedErrorToken: '',
    errorRetries: 0,
    lastErrorRetryAt: 0,
    lastErrorBodyRevision: 0,
  })
  const originFilterLoadingRef = useRef(originFilterLoading)
  originFilterLoadingRef.current = originFilterLoading
  const errorMessageRef = useRef(errorMessage)
  errorMessageRef.current = errorMessage
  const setDayRef = useRef(setDay)
  setDayRef.current = setDay
  const setDayRefreshErrorRef = useRef(setDayRefreshError)
  setDayRefreshErrorRef.current = setDayRefreshError
  const syncedPendingBaselineScopeRef = useRef('')

  useEffect(() => {
    if (!watchActive) return
    if (watchSyncRef.current.scope !== dayScope) {
      watchSyncRef.current = {
        scope: dayScope,
        revision: 0,
        appliedBodyRevision: 0,
        appliedSseWakeRevision: 0,
        consumedErrorToken: '',
        errorRetries: 0,
        lastErrorRetryAt: 0,
        lastErrorBodyRevision: 0,
      }
    }
    if (watchRevision > watchSyncRef.current.revision) {
      watchSyncRef.current.revision = watchRevision
      setWatchMetaRevision(v => v + 1)
    }
    if (dayLoaded) {
      watchSyncRef.current.consumedErrorToken = ''
      watchSyncRef.current.errorRetries = 0
      watchSyncRef.current.lastErrorRetryAt = 0
      watchSyncRef.current.lastErrorBodyRevision = watchBodyRevision
      return
    }
    if (dayError !== '' && isRecordingForeground() && (watchReady || watchRevision > 0 || watchSseWakeRevision > 0)) {
      const recoveryToken = `${String(watchReady)}:${String(watchRevision)}:${String(watchSseWakeRevision)}`
      const newBodySinceLastRetry = watchBodyRevision > watchSyncRef.current.lastErrorBodyRevision
      const bodyRetryUnthrottled = newBodySinceLastRetry && Date.now() - watchSyncRef.current.lastErrorRetryAt >= 15_000
      if (watchSyncRef.current.consumedErrorToken !== recoveryToken && (watchSyncRef.current.errorRetries < 3 || bodyRetryUnthrottled)) {
        watchSyncRef.current.consumedErrorToken = recoveryToken
        watchSyncRef.current.errorRetries += 1
        watchSyncRef.current.lastErrorRetryAt = Date.now()
        watchSyncRef.current.lastErrorBodyRevision = watchBodyRevision
        setDayRetryRevision(v => v + 1)
      }
    }
  }, [watchActive, dayScope, dayLoaded, watchReady, watchRevision, watchBodyRevision, watchSseWakeRevision, dayError, setWatchMetaRevision, setDayRetryRevision])

  // Low-frequency cold-start self-healing timer + online/visibility recovery when initial day load failed.
  useEffect(() => {
    if (!active || dayError === '') return
    let timer: ReturnType<typeof setTimeout> | undefined
    const clearTimer = () => {
      if (timer !== undefined) { clearTimeout(timer); timer = undefined }
    }
    const triggerColdStartRetry = (resetBurstCount = false) => {
      clearTimer()
      watchSyncRef.current.consumedErrorToken = ''
      if (resetBurstCount) watchSyncRef.current.errorRetries = 0
      watchSyncRef.current.lastErrorRetryAt = Date.now()
      setDayRetryRevision(v => v + 1)
    }
    const schedule = () => {
      clearTimer()
      if (dayLoaded || dayLoading || !isRecordingForeground()) return
      timer = setTimeout(() => {
        timer = undefined
        if (!dayLoaded && !dayLoading && isRecordingForeground()) triggerColdStartRetry(false)
      }, COLD_START_RECOVERY_MS)
    }
    const unsubscribe = subscribeRecordingForeground({
      onResume: source => {
        if (dayLoaded || dayLoading) return
        triggerColdStartRetry(source === 'online')
      },
      onPause: clearTimer,
    })
    schedule()
    return () => {
      clearTimer()
      unsubscribe()
    }
  }, [active, dayLoaded, dayLoading, dayError, dayScope, dayRetryRevision, setDayRetryRevision])

  const watchSyncTargetsRef = useRef({
    bodyRevision: 0,
    sseWakeRevision: 0,
    pendingBaselineSync: false,
  })
  watchSyncTargetsRef.current = {
    bodyRevision: watchBodyRevision,
    sseWakeRevision: watchSseWakeRevision,
    pendingBaselineSync: watchReady && dayTranscriptHasPending,
  }
  const triggerWatchSyncRef = useRef<(() => void) | undefined>(undefined)

  useEffect(() => {
    if (!watchActive || !dayLoaded) {
      triggerWatchSyncRef.current = undefined
      return
    }
    if (watchSyncRef.current.scope !== dayScope) {
      watchSyncRef.current = {
        scope: dayScope,
        revision: watchRevision,
        appliedBodyRevision: 0,
        appliedSseWakeRevision: 0,
        consumedErrorToken: '',
        errorRetries: 0,
        lastErrorRetryAt: 0,
        lastErrorBodyRevision: 0,
      }
    }
    const controller = new AbortController()
    let inFlight = false
    let retryTimer: ReturnType<typeof setTimeout> | undefined
    let confirmRetries = 0
    let failureRetries = 0
    const clearRetry = () => {
      if (retryTimer !== undefined) { clearTimeout(retryTimer); retryTimer = undefined }
    }
    const needsSync = () => {
      const target = watchSyncTargetsRef.current
      return target.bodyRevision > watchSyncRef.current.appliedBodyRevision
        || target.sseWakeRevision > watchSyncRef.current.appliedSseWakeRevision
        || (target.pendingBaselineSync && syncedPendingBaselineScopeRef.current !== dayScope)
    }
    const canSyncNow = () => (
      !controller.signal.aborted
      && currentDayScopeRef.current === dayScope
      && isRecordingForeground()
    )
    const scheduleRetry = (delayMs: number) => {
      if (!canSyncNow()) return
      clearRetry()
      retryTimer = setTimeout(() => { retryTimer = undefined; void syncTranscript() }, delayMs)
    }
    const scheduleFailureRetry = (fastDelayMs?: number) => {
      failureRetries += 1
      const delayMs = failureRetries > TRANSCRIPT_SYNC_BACKOFF.maxFastRetries
        ? TRANSCRIPT_SYNC_BACKOFF.recoveryMs
        : (fastDelayMs ?? computeBoundedBackoffMs(failureRetries, TRANSCRIPT_SYNC_BACKOFF))
      scheduleRetry(delayMs)
    }

    const syncTranscript = async () => {
      if (inFlight || !canSyncNow() || !needsSync()) return
      const staleSyncOwnsTranscript = pendingStaleOverviewSyncRef.current.scope === dayScope && pendingStaleOverviewSyncRef.current.token !== 0
      if (staleSyncOwnsTranscript) {
        scheduleFailureRetry(1_500)
        return
      }
      clearRetry()
      inFlight = true
      const capturedBodyRevision = watchSyncTargetsRef.current.bodyRevision
      const capturedSseWakeRevision = watchSyncTargetsRef.current.sseWakeRevision
      const capturedPendingBaseline = watchSyncTargetsRef.current.pendingBaselineSync && syncedPendingBaselineScopeRef.current !== dayScope
      const mutationRevision = speakerMutationRevisionRef.current
      const readRevision = ++dayReadRevisionRef.current
      const syncBody = capturedBodyRevision > watchSyncRef.current.appliedBodyRevision
      try {
        const result = await callArkme<ArkmeRecordingDayPartial>('recordings.day', {
          dateStamp, part: 'transcript', ...(dayWindow ? { window: dayWindow } : {}),
        }, controller.signal)
        if (controller.signal.aborted || currentDayScopeRef.current !== dayScope) return
        if (readRevision !== dayReadRevisionRef.current || mutationRevision !== speakerMutationRevisionRef.current) {
          scheduleFailureRetry(1_500)
          return
        }
        const latest = dayRef.current
        const merged = mergeRecordingDayParts(latest, result)
        if (!merged || !result.transcript) {
          scheduleFailureRetry()
          return
        }
        const reconciled = reconcileRecordingDayRefresh(latest, merged)
        let published = true
        const transcript = await refreshTranscriptPages(reconciled.day.transcript, controller.signal, false, () => {
          const allowed = !controller.signal.aborted
            && currentDayScopeRef.current === dayScope
            && readRevision === dayReadRevisionRef.current
            && mutationRevision === speakerMutationRevisionRef.current
          if (!allowed) {
            published = false
            return false
          }
          return true
        })
        if (controller.signal.aborted || currentDayScopeRef.current !== dayScope) return
        if (!published || readRevision !== dayReadRevisionRef.current || mutationRevision !== speakerMutationRevisionRef.current) {
          scheduleFailureRetry(1_500)
          return
        }
        const nextTranscript = transcript ?? reconciled.day.transcript
        setDayRef.current(current => current
          ? { ...current, transcript: nextTranscript, totalDurationMillis: reconciled.day.totalDurationMillis }
          : { ...reconciled.day, transcript: nextTranscript })
        setDayRefreshErrorRef.current(reconciled.error)
        watchSyncRef.current.appliedBodyRevision = Math.max(watchSyncRef.current.appliedBodyRevision, capturedBodyRevision)
        watchSyncRef.current.appliedSseWakeRevision = Math.max(watchSyncRef.current.appliedSseWakeRevision, capturedSseWakeRevision)
        if (capturedPendingBaseline) syncedPendingBaselineScopeRef.current = dayScope
        failureRetries = 0
        const originSync = originSpeakerSyncRef.current
        if (originSync.needsServerOriginFilter && !originFilterLoadingRef.current) {
          originSync.retryOriginFilter()
        }
        if (syncBody && nextTranscript.nextCursor === '' && confirmRetries < 2) {
          const loadedSessionKeys = new Set(nextTranscript.items.map(item => item.sessionKey).filter(Boolean))
          const missingCompleted = watchItemsRef.current.some(item =>
            !item.pending && (item.readable || item.status === 'completed')
            && watchChangedKeysRef.current.has(item.taskKey)
            && !loadedSessionKeys.has(item.sessionKey),
          )
          if (missingCompleted) {
            confirmRetries += 1
            watchSyncRef.current.appliedBodyRevision = Math.min(watchSyncRef.current.appliedBodyRevision, capturedBodyRevision - 1)
            scheduleRetry(confirmRetries * 1_500)
          }
        }
      } catch (error) {
        if (controller.signal.aborted) return
        if (!(error instanceof RecordingViewUpdating)) {
          setDayRefreshErrorRef.current(errorMessageRef.current(error))
        }
        scheduleFailureRetry()
      } finally {
        inFlight = false
        if (!controller.signal.aborted && currentDayScopeRef.current === dayScope && retryTimer === undefined && needsSync() && canSyncNow()) {
          void syncTranscript()
        }
      }
    }

    triggerWatchSyncRef.current = () => {
      confirmRetries = 0
      if (!inFlight && needsSync() && canSyncNow()) void syncTranscript()
    }
    const unsubscribe = subscribeRecordingForeground({
      onResume: () => {
        if (canSyncNow() && needsSync() && !inFlight && retryTimer === undefined) {
          failureRetries = 0
          scheduleRetry(300)
        }
      },
      onPause: clearRetry,
    })
    if (needsSync()) void syncTranscript()
    return () => {
      triggerWatchSyncRef.current = undefined
      controller.abort()
      clearRetry()
      unsubscribe()
    }
  }, [
    watchActive, dayLoaded, dayScope, dateStamp, dayWindow?.dateStamp, dayWindow?.endStamp,
    refreshTranscriptPages, currentDayScopeRef, dayRef, dayReadRevisionRef,
    speakerMutationRevisionRef, pendingStaleOverviewSyncRef, originSpeakerSyncRef,
    watchItemsRef, watchChangedKeysRef,
  ])

  useEffect(() => {
    if (watchActive && dayLoaded) triggerWatchSyncRef.current?.()
  }, [watchActive, watchReady, dayLoaded, dayTranscriptHasPending, dayScope, watchBodyRevision, watchSseWakeRevision])
}
