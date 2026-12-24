import { useEffect, useRef, type MutableRefObject } from 'react'
import type { PublicRecordingImportHistoryPage } from '../../recording-import-shared.js'
import type { RecordingDeliveryPage } from '../../recording-delivery.js'
import type { RecordingWatchItem } from '../../recording-watch.js'
import type { ArkmeRecordingWindow } from '../../types.js'
import { callArkme } from '../api.js'
import { recordingFileKey, recordingFileMatchesDay, type RecordingFile } from './recording-day-files.js'
import {
  computeBoundedBackoffMs,
  isRecordingForeground,
  subscribeRecordingForeground,
  type BoundedBackoffOptions,
} from './recording-foreground-lifecycle.js'
import type { RecordingWatchDiscoveredCandidate } from './useRecordingWatch.js'

export type CrossDayDiscoveryMode = 'fresh-wake' | 'safety-head' | 'deep-step'

export interface CrossDayDiscoveryWake {
  sseWakeRevision: number
  fallbackAt: number
  mode: CrossDayDiscoveryMode
}

export interface ScopeDiscoveryWatermark {
  sseWakeRevision: number
  fallbackAt: number
  headRetryAt: number
  headAttempts: number
  deepDueAt: number
  deepRetryAt: number
  deepAttempts: number
  cursorOffset: number
  scanToMillis: number
  burstStepsRemaining: number
}

export const CROSS_DAY_DISCOVERY_FALLBACK_MS = 60_000
export const CROSS_DAY_DISCOVERY_REALTIME_SAFETY_MS = 300_000
export const CROSS_DAY_DISCOVERY_BURST_PAGES = 3
export const CROSS_DAY_DEEP_STEP_MS = 2_000
const EXPLAINED_WAKE_TRAILING_PROBE_MS = 10_000
const NON_FILES_DISCOVERY_BACKOFF: BoundedBackoffOptions = {
  baseMs: 15_000,
  maxFastRetries: 3,
  fastCapMs: 60_000,
  recoveryMs: 60_000,
}

export function createScopeDiscoveryWatermark(now = Date.now()): ScopeDiscoveryWatermark {
  return {
    sseWakeRevision: 0,
    fallbackAt: now,
    headRetryAt: 0,
    headAttempts: 0,
    deepDueAt: 0,
    deepRetryAt: 0,
    deepAttempts: 0,
    cursorOffset: 0,
    scanToMillis: 0,
    burstStepsRemaining: 0,
  }
}

export function isScopeDiscoveryDeepOverdue(wm: ScopeDiscoveryWatermark, now: number): boolean {
  return wm.cursorOffset > 0
    && wm.burstStepsRemaining > 0
    && wm.deepDueAt > 0
    && now >= wm.deepDueAt
    && now >= wm.deepRetryAt
}

export function isScopeDiscoveryHeadReady(wm: ScopeDiscoveryWatermark, now: number): boolean {
  return wm.headAttempts === 0 || now >= wm.headRetryAt
}

export function hasPendingScopeDiscoveryWork(wm: ScopeDiscoveryWatermark): boolean {
  return wm.headRetryAt > 0 || wm.deepRetryAt > 0 || wm.deepDueAt > 0
}

export function nextScopeDiscoveryWakeAt(wm: ScopeDiscoveryWatermark, now: number): number {
  let soonest = Number.POSITIVE_INFINITY
  if (wm.headRetryAt > now && wm.headRetryAt < soonest) soonest = wm.headRetryAt
  if (wm.cursorOffset > 0 && wm.burstStepsRemaining > 0) {
    const nextDeepAt = Math.max(wm.deepDueAt, wm.deepRetryAt)
    if (nextDeepAt > now && nextDeepAt < soonest) soonest = nextDeepAt
  }
  return soonest
}

/**
 * Fair alternation with independent head vs deep backoff: an overdue healthy deep step runs
 * ahead of another fresh-wake, while a backed-off deep page never blocks healthy page-0 discovery.
 */
export function evaluateScopeDiscoveryMode(
  wm: ScopeDiscoveryWatermark,
  options: { wakeRevision: number; fallbackMs: number; now: number },
): CrossDayDiscoveryMode | undefined {
  if (isScopeDiscoveryDeepOverdue(wm, options.now)) return 'deep-step'
  if (!isScopeDiscoveryHeadReady(wm, options.now)) return undefined
  if (options.wakeRevision > wm.sseWakeRevision) return 'fresh-wake'
  if (options.now - wm.fallbackAt >= options.fallbackMs) return 'safety-head'
  return undefined
}

export function recordScopeDiscoveryFailure(
  wm: ScopeDiscoveryWatermark,
  mode: CrossDayDiscoveryMode,
  now: number,
  backoff: BoundedBackoffOptions,
): number {
  if (mode === 'deep-step') {
    wm.deepAttempts += 1
    const delayMs = computeBoundedBackoffMs(wm.deepAttempts, backoff)
    wm.deepRetryAt = now + delayMs
    wm.deepDueAt = Math.max(wm.deepDueAt, wm.deepRetryAt)
    return delayMs
  }
  wm.headAttempts += 1
  const delayMs = computeBoundedBackoffMs(wm.headAttempts, backoff)
  wm.headRetryAt = now + delayMs
  return delayMs
}

export function advanceScopeDiscoveryWatermark(
  wm: ScopeDiscoveryWatermark,
  options: {
    mode: CrossDayDiscoveryMode
    wakeRevision: number
    fallbackAt: number
    usedStartOffset: number
    usedScanToMillis: number
    reachedEnd: boolean
    nextOffset: number
    now: number
    burstPages?: number
    deepStepMs?: number
  },
): boolean {
  const burstPages = options.burstPages ?? CROSS_DAY_DISCOVERY_BURST_PAGES
  const deepStepMs = options.deepStepMs ?? CROSS_DAY_DEEP_STEP_MS
  if (options.usedStartOffset === 0) {
    wm.sseWakeRevision = Math.max(wm.sseWakeRevision, options.wakeRevision)
    wm.fallbackAt = Math.max(wm.fallbackAt, options.fallbackAt)
  }
  if (options.mode === 'fresh-wake' || options.mode === 'safety-head') {
    wm.headAttempts = 0
    wm.headRetryAt = 0
    const stepQuota = options.mode === 'fresh-wake' ? burstPages : 1
    if (wm.cursorOffset > 0) {
      // Preserve existing absolute `deepDueAt` and `deepRetryAt` so healthy page-0 wakes
      // never clear deep-page failure backoff or indefinitely postpone an active deep scan.
      wm.burstStepsRemaining = Math.max(wm.burstStepsRemaining, stepQuota)
      if (wm.deepDueAt === 0) wm.deepDueAt = Math.max(options.now + deepStepMs, wm.deepRetryAt)
      return true
    }
    if (!options.reachedEnd && options.nextOffset > options.usedStartOffset) {
      wm.cursorOffset = options.nextOffset
      wm.scanToMillis = options.usedScanToMillis
      wm.burstStepsRemaining = Math.max(wm.burstStepsRemaining, stepQuota)
      wm.deepDueAt = options.now + deepStepMs
      wm.deepAttempts = 0
      wm.deepRetryAt = 0
      return true
    }
    wm.cursorOffset = 0
    wm.scanToMillis = 0
    wm.burstStepsRemaining = 0
    wm.deepDueAt = 0
    wm.deepAttempts = 0
    wm.deepRetryAt = 0
    return false
  }
  wm.deepAttempts = 0
  wm.deepRetryAt = 0
  if (!options.reachedEnd && options.nextOffset > options.usedStartOffset) {
    wm.cursorOffset = options.nextOffset
    wm.scanToMillis = options.usedScanToMillis
    wm.burstStepsRemaining = Math.max(0, wm.burstStepsRemaining - 1)
    wm.deepDueAt = wm.burstStepsRemaining > 0 ? options.now + deepStepMs : 0
    return wm.deepDueAt > 0
  }
  wm.cursorOffset = 0
  wm.scanToMillis = 0
  wm.burstStepsRemaining = 0
  wm.deepDueAt = 0
  return false
}

export function collectCrossDayDiscoveredCandidates(
  candidates: readonly RecordingFile[],
  options: {
    dateStamp: number
    dayWindow?: ArkmeRecordingWindow | undefined
    trackedKeys: ReadonlySet<string>
    deletedKeys?: ReadonlySet<string> | undefined
  },
): Map<string, RecordingWatchDiscoveredCandidate> {
  const discovered = new Map<string, RecordingWatchDiscoveredCandidate>()
  for (const file of candidates) {
    if ('importRef' in file || !file.sessionRef) continue
    const key = recordingFileKey(file)
    if (options.deletedKeys?.has(key) || options.trackedKeys.has(key)) continue
    if (!recordingFileMatchesDay(file, options.dateStamp, 'recorded', options.dayWindow)) continue
    const deliveryTail = 'delivery' in file
      ? `${String(file.delivery?.displayEndAt ?? '')}:${String(file.delivery?.coverage ?? '')}`
      : ''
    const fingerprint = `${file.status}:${String(file.startAtMillis)}:${String(file.endAtMillis)}:${String(file.updatedAtMillis)}:${deliveryTail}`
    discovered.set(key, { sessionRef: file.sessionRef, fingerprint })
  }
  return discovered
}

export interface UseRecordingCrossDayProbeOptions {
  active: boolean
  dayScope: string
  currentDayScopeRef: MutableRefObject<string>
  dateStamp: number
  dayWindow?: ArkmeRecordingWindow | undefined
  realtimeActive: boolean
  /** Increments immediately when an SSE/resume wake was NOT explained by today's `/recordings/query` head. */
  crossDayWakeRevision: number
  /** Increments on every SSE/resume wake (including normal daytime changes already seen by watch). */
  sseWakeRevision: number
  watchItemsRef: MutableRefObject<readonly RecordingWatchItem[]>
  observeDiscoveredRefs: (candidates: ReadonlyMap<string, RecordingWatchDiscoveredCandidate>) => void
}

interface ProbeScopeState {
  wm: ScopeDiscoveryWatermark
  /** Highest `sseWakeRevision` confirmed scanned at offset 0 (advanced ONLY after success). */
  appliedSseWake: number
}

function createProbeScopeState(now = Date.now()): ProbeScopeState {
  return { wm: createScopeDiscoveryWatermark(now), appliedSseWake: 0 }
}

/**
 * Shared read-only cross-midnight discovery prober for non-Files tabs (Transcript/Summary/Timeline
 * and cleanEmptyDay). Uses the same ScopeDiscoveryWatermark state machine as Files tab, fires
 * immediately on unexplained SSE wakes (`crossDayWakeRevision`), and coalesces explained daytime
 * wakes into a bounded leading-arm/trailing-fire check (10s window, never starved by continuous
 * daytime activity and never consumed until an offset-0 scan actually succeeds).
 */
export function useRecordingCrossDayProbe({
  active,
  dayScope,
  currentDayScopeRef,
  dateStamp,
  dayWindow,
  realtimeActive,
  crossDayWakeRevision,
  sseWakeRevision,
  watchItemsRef,
  observeDiscoveredRefs,
}: UseRecordingCrossDayProbeOptions): void {
  const scopeWatermarksRef = useRef<{
    scope: string
    active: ProbeScopeState
    history: ProbeScopeState
  }>({
    scope: '',
    active: createProbeScopeState(),
    history: createProbeScopeState(),
  })
  const latestWakeRef = useRef({ crossDay: crossDayWakeRevision, sse: sseWakeRevision })
  latestWakeRef.current = { crossDay: crossDayWakeRevision, sse: sseWakeRevision }
  const triggerFreshRef = useRef<(() => void) | undefined>(undefined)
  const triggerTrailingRef = useRef<(() => void) | undefined>(undefined)

  useEffect(() => {
    if (!active) {
      triggerFreshRef.current = undefined
      triggerTrailingRef.current = undefined
      return
    }
    if (scopeWatermarksRef.current.scope !== dayScope) {
      const now = Date.now()
      scopeWatermarksRef.current = {
        scope: dayScope,
        active: createProbeScopeState(now),
        history: createProbeScopeState(now),
      }
    }
    const controller = new AbortController()
    let fallbackTimer: ReturnType<typeof setInterval> | undefined
    let trailingTimer: ReturnType<typeof setTimeout> | undefined
    const canProbeNow = () => (
      !controller.signal.aborted
      && currentDayScopeRef.current === dayScope
      && isRecordingForeground()
    )
    const clearTrailing = () => {
      if (trailingTimer !== undefined) { clearTimeout(trailingTimer); trailingTimer = undefined }
    }
    let scheduleTrailingIfNeeded = () => {}

    const createScopeProber = (kind: 'active' | 'history') => {
      let inFlight = false
      let inFlightMode: CrossDayDiscoveryMode | undefined
      let inFlightTargetWake = -1
      let inFlightCapturedSseWake = -1
      let pendingFreshWake = false
      let pendingSafetyHead = false
      let headRetryTimer: ReturnType<typeof setTimeout> | undefined
      let stepTimer: ReturnType<typeof setTimeout> | undefined
      const getEntry = () => (kind === 'active'
        ? scopeWatermarksRef.current.active
        : scopeWatermarksRef.current.history)

      const clearHeadRetry = () => {
        if (headRetryTimer !== undefined) { clearTimeout(headRetryTimer); headRetryTimer = undefined }
      }
      const clearStepTimer = () => {
        if (stepTimer !== undefined) { clearTimeout(stepTimer); stepTimer = undefined }
      }
      const scheduleHeadRetry = (delayMs: number, fallbackMode: 'fresh-wake' | 'safety-head') => {
        if (!canProbeNow() || headRetryTimer !== undefined) return
        headRetryTimer = setTimeout(() => {
          headRetryTimer = undefined
          const nextMode = latestWakeRef.current.crossDay > getEntry().wm.sseWakeRevision ? 'fresh-wake' : fallbackMode
          void run(latestWakeRef.current.crossDay, nextMode)
        }, Math.max(0, delayMs))
      }
      const scheduleDeepStep = () => {
        if (!canProbeNow() || stepTimer !== undefined) return
        const { wm } = getEntry()
        if (wm.cursorOffset <= 0 || wm.burstStepsRemaining <= 0) return
        const dueAt = Math.max(wm.deepDueAt, wm.deepRetryAt)
        if (dueAt <= 0) return
        stepTimer = setTimeout(() => {
          stepTimer = undefined
          void run(latestWakeRef.current.crossDay, 'deep-step')
        }, Math.max(0, dueAt - Date.now()))
      }

      const run = async (targetWake: number, mode: CrossDayDiscoveryMode) => {
        if (!canProbeNow()) return
        if (inFlight) {
          if (mode === 'fresh-wake' && targetWake > inFlightTargetWake) {
            pendingFreshWake = true
          } else if (mode === 'safety-head' && (inFlightMode === 'deep-step' || latestWakeRef.current.sse > inFlightCapturedSseWake)) {
            pendingSafetyHead = true
          }
          return
        }
        const entry = getEntry()
        const { wm } = entry
        const startNow = Date.now()
        if (mode === 'deep-step' && (wm.cursorOffset <= 0 || wm.burstStepsRemaining <= 0 || startNow < wm.deepRetryAt)) return
        if (mode === 'safety-head' && !isScopeDiscoveryHeadReady(wm, startNow)) {
          scheduleHeadRetry(wm.headRetryAt - startNow, 'safety-head')
          return
        }
        clearStepTimer()
        const usedOffset = mode === 'deep-step' ? wm.cursorOffset : 0
        const capturedSseWake = latestWakeRef.current.sse
        inFlight = true
        inFlightMode = mode
        inFlightTargetWake = mode === 'fresh-wake' ? targetWake : -1
        inFlightCapturedSseWake = usedOffset === 0 ? capturedSseWake : -1
        const usedToMillis = usedOffset > 0 && wm.scanToMillis > 0 ? wm.scanToMillis : startNow
        let succeeded = false
        try {
          const page = kind === 'active'
            ? await callArkme<RecordingDeliveryPage>('recordings.delivery.page', {
              scope: 'active', toMillis: usedToMillis, limit: 50, offset: usedOffset, includeLongRecordings: true,
            }, controller.signal)
            : await callArkme<PublicRecordingImportHistoryPage>('recordings.import.history', {
              toMillis: usedToMillis, limit: 50, offset: usedOffset, includeLongRecordings: true,
            }, controller.signal)
          if (controller.signal.aborted || currentDayScopeRef.current !== dayScope) return
          const items = Array.isArray(page?.items) ? page.items : []
          const trackedKeys = new Set(watchItemsRef.current.map(item => item.taskKey))
          const newlyDiscovered = collectCrossDayDiscoveredCandidates(items, {
            dateStamp,
            dayWindow,
            trackedKeys,
          })
          if (newlyDiscovered.size > 0) {
            observeDiscoveredRefs(newlyDiscovered)
          }
          const nextOffset = page?.nextOffset ?? usedOffset + items.length
          const reachedEnd = !page?.hasMore || items.length === 0 || nextOffset <= usedOffset
          const doneNow = Date.now()
          if (usedOffset === 0) {
            clearHeadRetry()
            entry.appliedSseWake = Math.max(entry.appliedSseWake, capturedSseWake)
          }
          advanceScopeDiscoveryWatermark(wm, {
            mode,
            wakeRevision: mode === 'fresh-wake' ? targetWake : wm.sseWakeRevision,
            fallbackAt: doneNow,
            usedStartOffset: usedOffset,
            usedScanToMillis: usedToMillis,
            reachedEnd,
            nextOffset,
            now: doneNow,
          })
          succeeded = true
        } catch {
          if (controller.signal.aborted || currentDayScopeRef.current !== dayScope) return
          const delayMs = recordScopeDiscoveryFailure(wm, mode, Date.now(), NON_FILES_DISCOVERY_BACKOFF)
          if (mode === 'deep-step') {
            scheduleDeepStep()
          } else {
            scheduleHeadRetry(delayMs, mode)
          }
        } finally {
          inFlight = false
          inFlightMode = undefined
          inFlightTargetWake = -1
          inFlightCapturedSseWake = -1
          if (!controller.signal.aborted && currentDayScopeRef.current === dayScope) {
            const afterNow = Date.now()
            if (succeeded && isScopeDiscoveryDeepOverdue(wm, afterNow)) {
              void run(latestWakeRef.current.crossDay, 'deep-step')
            } else if (pendingFreshWake || (succeeded && latestWakeRef.current.crossDay > wm.sseWakeRevision)) {
              pendingFreshWake = false
              pendingSafetyHead = false
              void run(latestWakeRef.current.crossDay, 'fresh-wake')
            } else if (pendingSafetyHead) {
              pendingSafetyHead = false
              void run(latestWakeRef.current.crossDay, 'safety-head')
            } else if (succeeded) {
              if (latestWakeRef.current.sse > entry.appliedSseWake) {
                scheduleTrailingIfNeeded()
              }
              scheduleDeepStep()
            }
          }
        }
      }

      return {
        getEntry,
        hasHeadRetry: () => headRetryTimer !== undefined,
        run,
        resume: () => {
          if (!canProbeNow()) return
          const { wm } = getEntry()
          if (latestWakeRef.current.crossDay > wm.sseWakeRevision) {
            void run(latestWakeRef.current.crossDay, 'fresh-wake')
          } else {
            scheduleDeepStep()
          }
        },
        pause: () => {
          clearHeadRetry()
          clearStepTimer()
        },
        dispose: () => {
          clearHeadRetry()
          clearStepTimer()
        },
      }
    }

    const activeProber = createScopeProber('active')
    const historyProber = createScopeProber('history')
    const scopeNeedsTrailing = (prober: ReturnType<typeof createScopeProber>) => {
      const entry = prober.getEntry()
      return latestWakeRef.current.sse > entry.appliedSseWake
        && latestWakeRef.current.crossDay <= entry.wm.sseWakeRevision
        && !prober.hasHeadRetry()
    }
    const ensureTrailingScheduled = () => {
      if (!canProbeNow() || trailingTimer !== undefined) return
      const activeNeeds = scopeNeedsTrailing(activeProber)
      const historyNeeds = scopeNeedsTrailing(historyProber)
      if (!activeNeeds && !historyNeeds) return
      const now = Date.now()
      let delayMs = EXPLAINED_WAKE_TRAILING_PROBE_MS
      if (activeNeeds) delayMs = Math.max(delayMs, activeProber.getEntry().wm.headRetryAt - now)
      if (historyNeeds) delayMs = Math.max(delayMs, historyProber.getEntry().wm.headRetryAt - now)
      trailingTimer = setTimeout(() => {
        trailingTimer = undefined
        if (!canProbeNow()) return
        if (scopeNeedsTrailing(activeProber)) void activeProber.run(latestWakeRef.current.crossDay, 'safety-head')
        if (scopeNeedsTrailing(historyProber)) void historyProber.run(latestWakeRef.current.crossDay, 'safety-head')
      }, delayMs)
    }
    scheduleTrailingIfNeeded = ensureTrailingScheduled

    const triggerFreshBoth = () => {
      const wake = latestWakeRef.current.crossDay
      const activeNeedsFresh = wake > scopeWatermarksRef.current.active.wm.sseWakeRevision
      const historyNeedsFresh = wake > scopeWatermarksRef.current.history.wm.sseWakeRevision
      if (activeNeedsFresh && historyNeedsFresh) clearTrailing()
      if (activeNeedsFresh) void activeProber.run(wake, 'fresh-wake')
      if (historyNeedsFresh) void historyProber.run(wake, 'fresh-wake')
      if (!activeNeedsFresh || !historyNeedsFresh) ensureTrailingScheduled()
    }

    triggerFreshRef.current = triggerFreshBoth
    triggerTrailingRef.current = ensureTrailingScheduled
    triggerFreshBoth()

    const safetyIntervalMs = realtimeActive ? CROSS_DAY_DISCOVERY_REALTIME_SAFETY_MS : CROSS_DAY_DISCOVERY_FALLBACK_MS
    fallbackTimer = setInterval(() => {
      if (!canProbeNow()) return
      clearTrailing()
      void activeProber.run(latestWakeRef.current.crossDay, 'safety-head')
      void historyProber.run(latestWakeRef.current.crossDay, 'safety-head')
    }, safetyIntervalMs)

    const unsubscribeForeground = subscribeRecordingForeground({
      onResume: () => {
        activeProber.resume()
        historyProber.resume()
        ensureTrailingScheduled()
      },
      onPause: () => {
        clearTrailing()
        activeProber.pause()
        historyProber.pause()
      },
    })

    return () => {
      triggerFreshRef.current = undefined
      triggerTrailingRef.current = undefined
      controller.abort()
      clearTrailing()
      activeProber.dispose()
      historyProber.dispose()
      if (fallbackTimer !== undefined) clearInterval(fallbackTimer)
      unsubscribeForeground()
    }
  }, [active, realtimeActive, observeDiscoveredRefs, dayScope, dateStamp, dayWindow?.dateStamp, dayWindow?.endStamp, currentDayScopeRef, watchItemsRef])

  useEffect(() => {
    if (!active) return
    const state = scopeWatermarksRef.current
    if (crossDayWakeRevision > state.active.wm.sseWakeRevision || crossDayWakeRevision > state.history.wm.sseWakeRevision) {
      triggerFreshRef.current?.()
      return
    }
    if (sseWakeRevision > state.active.appliedSseWake || sseWakeRevision > state.history.appliedSseWake) {
      triggerTrailingRef.current?.()
    }
  }, [active, crossDayWakeRevision, sseWakeRevision])
}
