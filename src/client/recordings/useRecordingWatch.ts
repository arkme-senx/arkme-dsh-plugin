// PARITY_SPEC: docs/feature-parity/recording-fast-load-cache.md (跨端对齐必读：产品红线、持久缓存与当天跨端实时自动发现契约)
import { useCallback, useEffect, useRef, useState } from 'react'
import type { RecordingWatchItem, RecordingWatchPage } from '../../recording-watch.js'
import type { ArkmeRecordingWindow } from '../../types.js'
import { callArkme } from '../api.js'
import { recordingRealtimeSignals } from './recording-realtime-signal.js'

export interface RecordingWatchDiscoveredCandidate {
  sessionRef: string
  fingerprint: string
}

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
  changedKeys: ReadonlySet<string>
  removedTaskKeys: ReadonlySet<string>
  nudge(priorityRef?: { taskKey: string; sessionRef: string }): void
  /** Perform one-shot baseline reconciliation once the day's authoritative sessionKey set settles. */
  reconcileBaseline(): void
  /** Authoritatively verify cloud candidates (`taskKey -> { sessionRef, fingerprint }`) discovered
   * by read-only delivery/history scans (e.g. cross-midnight hardware captures or re-entered
   * recordings) via batch-get so valid rows join `watch.items` and clear stale `removedTaskKeys`
   * without ever resurrecting genuinely deleted recordings or dropping candidates on transient errors. */
  observeDiscoveredRefs(candidates: ReadonlyMap<string, RecordingWatchDiscoveredCandidate>): void
}

const SSE_DEBOUNCE_MS = 200
const RESUME_DEBOUNCE_MS = 150
const FOCUS_MIN_GAP_MS = 2_000
const IDLE_REALTIME_SAFETY_MS = 60_000
const IDLE_FALLBACK_HEAD_MS = 10_000
const CONTINUATION_SWEEP_INTERVAL_MS = 60_000
const PENDING_REALTIME_POLL_MS = 5_000
const PENDING_FALLBACK_POLL_MS = 3_000
const PENDING_STALLED_AFTER_MS = 120_000
const PENDING_STALLED_POLL_MS = 15_000
const MAX_BURST_SWEEP_PAGES = 5
const PENDING_BATCH_LIMIT = 20
const ERROR_BACKOFF_BASE_MS = 5_000
const ERROR_BACKOFF_MAX_MS = 30_000

interface PendingDiscoveredEntry {
  sessionRef: string
  fingerprint: string
  attempts: number
  nextAttemptAt: number
}

const EMPTY_ITEMS: readonly RecordingWatchItem[] = []
const EMPTY_KEYS: ReadonlySet<string> = new Set()

function sortWatchItems(items: Iterable<RecordingWatchItem>): RecordingWatchItem[] {
  return [...items].sort((a, b) => a.startAtMillis - b.startAtMillis || a.taskKey.localeCompare(b.taskKey))
}

function watchDayBounds(dateStamp: number, dayWindow?: ArkmeRecordingWindow): { from: number; to: number } {
  if (dayWindow) return { from: dayWindow.dateStamp, to: dayWindow.endStamp }
  const start = new Date(dateStamp)
  start.setHours(0, 0, 0, 0)
  const end = new Date(start)
  end.setDate(end.getDate() + 1)
  return { from: start.getTime(), to: end.getTime() }
}

function watchItemMatchesDay(item: RecordingWatchItem, dateStamp: number, dayWindow?: ArkmeRecordingWindow): boolean {
  const { from, to } = watchDayBounds(dateStamp, dayWindow)
  return item.startAtMillis < to && Math.max(item.endAtMillis, item.startAtMillis + 1) > from
}

function sameWatchCore(a: RecordingWatchItem, b: RecordingWatchItem): boolean {
  return a.taskKey === b.taskKey
    && a.sessionKey === b.sessionKey
    && a.ownership === b.ownership
    && a.fileName === b.fileName
    && a.startAtMillis === b.startAtMillis
    && a.endAtMillis === b.endAtMillis
    && a.durationMillis === b.durationMillis
    && a.ownerVersion === b.ownerVersion
    && a.captureEndToken === b.captureEndToken
    && a.uploadedByViewer === b.uploadedByViewer
    && a.status === b.status
    && a.statusDetail === b.statusDetail
    && a.pending === b.pending
    && a.readable === b.readable
    && a.origin?.originKey === b.origin?.originKey
}

function watchBodyChanged(prev: RecordingWatchItem | undefined, next: RecordingWatchItem): boolean {
  if (!prev) return next.readable || !next.pending
  if (!prev.readable && next.readable) return true
  if (prev.pending && !next.pending) return true
  if (next.readable && (
    prev.ownerVersion !== next.ownerVersion
    || prev.startAtMillis !== next.startAtMillis
    || prev.endAtMillis !== next.endAtMillis
    || prev.ownership !== next.ownership
  )) return true
  return false
}

function isPageVisible(): boolean {
  return typeof document === 'undefined' || document.visibilityState !== 'hidden'
}

function isBrowserOnline(): boolean {
  return typeof navigator === 'undefined' || navigator.onLine !== false
}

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
  // keeping the recording surface mounted with `active=false`), clearing strictly when
  // `scopeKey` changes so same-day time edits or partial->complete transcript updates
  // occurring while paused are always detected against the prior version baseline.
  const retainedScopeRef = useRef<{
    scopeKey: string
    hasBaseline: boolean
    baselineComplete: boolean
    hadBaselineFailure: boolean
    pendingWakeAdvance: boolean
    serverSupportsRealtime: boolean
    sweepCursor: string
    periodicCycleKeys: Set<string> | null
    lastFullCycleAt: number
    lastCrossDayVerifyAt: number
    lastProbeAt: number
    pendingRotationOffset: number
    pendingStableSince: number
    lastPendingFingerprint: string
    byTaskKey: Map<string, RecordingWatchItem>
    prevHeadKeys: Set<string>
    changedKeys: Set<string>
    removedTaskKeys: Set<string>
    pendingBaselineKeys: Set<string>
    notifiedMissingKnownSessions: Set<string>
    verifiedCrossDayKeys: Set<string>
    pendingDiscoveredRefs: Map<string, PendingDiscoveredEntry>
    settledStaleDiscoveries: Map<string, string>
    priorityRefreshRefs: Map<string, string>
  }>()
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
    let disposed = false
    let timer: ReturnType<typeof setTimeout> | undefined
    let debounceTimer: ReturnType<typeof setTimeout> | undefined
    let inFlight: AbortController | undefined
    let requestSeq = 0
    let hasBaseline = retained?.hasBaseline ?? false
    let baselineComplete = retained?.baselineComplete ?? false
    let hadBaselineFailure = retained?.hadBaselineFailure ?? false
    let pendingWakeAdvance = retained?.pendingWakeAdvance ?? false
    let serverSupportsRealtime = retained?.serverSupportsRealtime ?? false
    let sseConnected = recordingRealtimeSignals.isConnected(accountScope)
    let dirty: false | 'normal' | 'sse' | 'resume' = false
    let errorCount = 0
    let sweepCursor = retained?.sweepCursor ?? ''
    let periodicCycleKeys: Set<string> | null = retained?.periodicCycleKeys ? new Set(retained.periodicCycleKeys) : null
    let lastFullCycleAt = retained?.lastFullCycleAt ?? Date.now()
    let lastCrossDayVerifyAt = retained?.lastCrossDayVerifyAt ?? Date.now()
    let lastProbeAt = retained?.lastProbeAt ?? 0
    let pendingRotationOffset = retained?.pendingRotationOffset ?? 0
    let pendingStableSince = retained?.pendingStableSince ?? 0
    let lastPendingFingerprint = retained?.lastPendingFingerprint ?? ''
    const byTaskKey = retained ? new Map(retained.byTaskKey) : new Map<string, RecordingWatchItem>()
    let prevHeadKeys = retained ? new Set(retained.prevHeadKeys) : new Set<string>()
    const changedKeys = retained ? new Set(retained.changedKeys) : new Set<string>()
    const removedTaskKeys = retained ? new Set(retained.removedTaskKeys) : new Set<string>()
    const pendingBaselineKeys = retained ? new Set(retained.pendingBaselineKeys) : new Set<string>()
    const notifiedMissingKnownSessions = retained ? new Set(retained.notifiedMissingKnownSessions) : new Set<string>()
    const verifiedCrossDayKeys = retained ? new Set(retained.verifiedCrossDayKeys) : new Set<string>()
    const pendingDiscoveredRefs = retained
      ? new Map([...retained.pendingDiscoveredRefs.entries()].map(([k, v]) => [k, { ...v }]))
      : new Map<string, PendingDiscoveredEntry>()
    const settledStaleDiscoveries = retained
      ? new Map(retained.settledStaleDiscoveries)
      : new Map<string, string>()
    const priorityRefreshRefs = retained
      ? new Map(retained.priorityRefreshRefs)
      : new Map<string, string>()

    const clearTimers = () => {
      if (timer !== undefined) { clearTimeout(timer); timer = undefined }
      if (debounceTimer !== undefined) { clearTimeout(debounceTimer); debounceTimer = undefined }
    }

    const abortInFlight = () => {
      if (inFlight) {
        inFlight.abort()
        inFlight = undefined
      }
    }

    const currentRealtimeActive = () => serverSupportsRealtime && sseConnected

    const updatePendingStallTracker = () => {
      const pendingItems = [...byTaskKey.values()]
        .filter(item => item.pending)
        .sort((a, b) => a.taskKey.localeCompare(b.taskKey))
      if (pendingItems.length === 0) {
        pendingStableSince = 0
        lastPendingFingerprint = ''
        return false
      }
      const fp = pendingItems.map(item => `${item.taskKey}:${item.status}:${item.progress ?? ''}:${item.ownerVersion}`).join('|')
      if (fp !== lastPendingFingerprint) {
        lastPendingFingerprint = fp
        pendingStableSince = Date.now()
      } else if (pendingStableSince === 0) {
        pendingStableSince = Date.now()
      }
      return true
    }

    const computeNextDelayMs = () => {
      if (errorCount > 0) {
        return Math.min(ERROR_BACKOFF_MAX_MS, ERROR_BACKOFF_BASE_MS * (2 ** Math.min(errorCount - 1, 3)))
      }
      const hasPending = updatePendingStallTracker()
      let baseDelayMs: number
      if (hasPending) {
        if (pendingStableSince > 0 && Date.now() - pendingStableSince >= PENDING_STALLED_AFTER_MS) {
          baseDelayMs = PENDING_STALLED_POLL_MS
        } else {
          baseDelayMs = currentRealtimeActive() ? PENDING_REALTIME_POLL_MS : PENDING_FALLBACK_POLL_MS
        }
      } else {
        baseDelayMs = currentRealtimeActive() ? IDLE_REALTIME_SAFETY_MS : IDLE_FALLBACK_HEAD_MS
      }
      if (pendingDiscoveredRefs.size > 0) {
        const now = Date.now()
        let soonestWaitMs = Number.POSITIVE_INFINITY
        for (const entry of pendingDiscoveredRefs.values()) {
          const waitMs = entry.nextAttemptAt <= now ? RESUME_DEBOUNCE_MS : entry.nextAttemptAt - now
          if (waitMs < soonestWaitMs) soonestWaitMs = waitMs
        }
        if (Number.isFinite(soonestWaitMs)) {
          return Math.min(baseDelayMs, Math.max(RESUME_DEBOUNCE_MS, soonestWaitMs))
        }
      }
      return baseDelayMs
    }

    const scheduleNext = () => {
      if (disposed || !isPageVisible() || !isBrowserOnline()) return
      if (timer !== undefined) clearTimeout(timer)
      timer = setTimeout(() => {
        timer = undefined
        void runProbe('timer')
      }, computeNextDelayMs())
    }

    const scheduleDebounced = (reason: 'sse' | 'resume' | 'nudge', delayMs: number) => {
      if (disposed || !isPageVisible() || !isBrowserOnline()) return
      if (inFlight) {
        if (dirty !== 'sse') dirty = reason === 'sse' ? 'sse' : reason === 'resume' ? 'resume' : 'normal'
        return
      }
      if (debounceTimer !== undefined) {
        if (reason === 'sse' || reason === 'resume') {
          clearTimeout(debounceTimer)
        } else {
          return
        }
      }
      debounceTimer = setTimeout(() => {
        debounceTimer = undefined
        void runProbe(reason)
      }, delayMs)
    }

    const selectPendingBatch = (limit: number): string[] => {
      if (limit <= 0) return []
      const allPending = [...byTaskKey.values()]
        .filter(item => item.pending)
        .sort((a, b) => a.startAtMillis - b.startAtMillis || a.taskKey.localeCompare(b.taskKey))
      if (allPending.length === 0) {
        pendingRotationOffset = 0
        return []
      }
      if (allPending.length <= limit) {
        pendingRotationOffset = 0
        return allPending.map(item => item.sessionRef)
      }
      const start = pendingRotationOffset % allPending.length
      const selected: string[] = []
      for (let i = 0; i < limit; i += 1) {
        selected.push(allPending[(start + i) % allPending.length]!.sessionRef)
      }
      pendingRotationOffset = (start + limit) % allPending.length
      return selected
    }

    const applySnapshot = (
      opts: {
        isBaseline: boolean
        itemsAdded?: boolean
        structuralChanged: boolean
        bodyChanged: boolean
        progressChanged: boolean
        sseWake: boolean
      },
    ) => {
      const realtimeActive = currentRealtimeActive()
      if (!opts.isBaseline && !opts.itemsAdded && !opts.structuralChanged && !opts.bodyChanged && !opts.progressChanged && !opts.sseWake) {
        setState(prev => (
          prev.scope === scopeKey && prev.ready && prev.realtimeActive === realtimeActive
            ? prev
            : prev.scope === scopeKey
              ? { ...prev, ready: true, realtimeActive }
              : {
                  scope: scopeKey,
                  items: sortWatchItems(byTaskKey.values()),
                  ready: true,
                  realtimeActive,
                  revision: 0,
                  bodyRevision: 0,
                  sseWakeRevision: 0,
                  changedKeys: new Set(changedKeys),
                  removedTaskKeys: new Set(removedTaskKeys),
                }
        ))
        return
      }
      const ordered = sortWatchItems(byTaskKey.values())
      const changedSnapshot = new Set(changedKeys)
      const removedSnapshot = new Set(removedTaskKeys)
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
          changedKeys: changedSnapshot,
          removedTaskKeys: removedSnapshot,
        }
      })
    }

    const runBaselineReconciliation = () => {
      if (disposed || !hasBaseline || pendingBaselineKeys.size === 0) return
      const known = getKnownSessionKeysRef.current?.()
      if (known === undefined) return
      const mode: 'initial-baseline' | 'initial-sweep' = baselineComplete ? 'initial-sweep' : 'initial-baseline'
      const realtimeActive = currentRealtimeActive()
      let needBodySync = false
      for (const key of [...pendingBaselineKeys]) {
        pendingBaselineKeys.delete(key)
        const item = byTaskKey.get(key)
        if (!item || !item.readable) continue
        if (!known.has(item.sessionKey)) {
          changedKeys.add(item.taskKey)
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

    const runProbe = async (trigger: 'mount' | 'timer' | 'sse' | 'resume' | 'nudge') => {
      if (disposed || !isPageVisible() || !isBrowserOnline()) return
      if (inFlight) {
        if (dirty !== 'sse') dirty = trigger === 'sse' ? 'sse' : trigger === 'resume' ? 'resume' : 'normal'
        return
      }
      if (trigger === 'sse' || trigger === 'resume') {
        pendingWakeAdvance = true
      }
      if (trigger === 'resume') {
        for (const entry of pendingDiscoveredRefs.values()) {
          entry.nextAttemptAt = 0
        }
      }
      if (timer !== undefined) { clearTimeout(timer); timer = undefined }
      const controller = new AbortController()
      inFlight = controller
      const seq = ++requestSeq
      const probeNow = Date.now()
      lastProbeAt = probeNow
      let madeDiscoveredProgress = false
      try {
        const isBaseline = !hasBaseline
        // Prune discovered entries already tracked in `byTaskKey` before reserving slots,
        // and select strictly entries whose per-item backoff timer has matured (`nextAttemptAt <= now`).
        const dueDiscoveredEntries: Array<[string, PendingDiscoveredEntry]> = []
        for (const [key, entry] of [...pendingDiscoveredRefs.entries()]) {
          if (!entry.sessionRef || byTaskKey.has(key)) {
            pendingDiscoveredRefs.delete(key)
            if (byTaskKey.has(key)) settledStaleDiscoveries.delete(key)
            continue
          }
          if (entry.nextAttemptAt <= probeNow) {
            dueDiscoveredEntries.push([key, entry])
          }
        }
        // Fairly split the 20-ref batch-get cap across explicit post-edit priority refreshes,
        // pending status polls, and due discovered candidates so neither >=20 pending recordings
        // nor non-head local edits can starve targeted reconciliation.
        const attemptedPriority = new Map<string, string>()
        const prioritySessionRefs: string[] = []
        const seenPriorityRefs = new Set<string>()
        for (const [key, ref] of priorityRefreshRefs.entries()) {
          if (prioritySessionRefs.length >= PENDING_BATCH_LIMIT) break
          if (!ref) {
            priorityRefreshRefs.delete(key)
            continue
          }
          attemptedPriority.set(key, ref)
          if (!seenPriorityRefs.has(ref)) {
            seenPriorityRefs.add(ref)
            prioritySessionRefs.push(ref)
          }
        }
        const remainingBudget = Math.max(0, PENDING_BATCH_LIMIT - prioritySessionRefs.length)
        let pendingCount = 0
        for (const item of byTaskKey.values()) {
          if (item.pending) pendingCount += 1
        }
        const discoveredLimit = dueDiscoveredEntries.length === 0 || remainingBudget === 0
          ? 0
          : Math.min(
            dueDiscoveredEntries.length,
            Math.max(Math.floor(remainingBudget / 2), remainingBudget - pendingCount),
          )
        const pendingSessionRefs = [...prioritySessionRefs]
        const existingRefs = new Set(pendingSessionRefs)
        for (const ref of selectPendingBatch(remainingBudget - discoveredLimit)) {
          if (!existingRefs.has(ref)) {
            existingRefs.add(ref)
            pendingSessionRefs.push(ref)
          }
        }
        const attemptedDiscovered = new Map<string, PendingDiscoveredEntry>()
        if (discoveredLimit > 0) {
          for (const [key, entry] of dueDiscoveredEntries) {
            if (attemptedDiscovered.size >= discoveredLimit) break
            attemptedDiscovered.set(key, entry)
            if (!existingRefs.has(entry.sessionRef)) {
              existingRefs.add(entry.sessionRef)
              pendingSessionRefs.push(entry.sessionRef)
            }
          }
        }

        const headPage = await callArkme<RecordingWatchPage>('recordings.watch', {
          dateStamp,
          ...(dayWindow ? { window: dayWindow } : {}),
          ...(pendingSessionRefs.length > 0 ? { pendingSessionRefs } : {}),
        }, controller.signal)
        if (disposed || controller.signal.aborted || seq !== requestSeq) return
        if (!headPage || !Array.isArray(headPage.items)) {
          errorCount += 1
          if (!hasBaseline) hadBaselineFailure = true
          return
        }

        serverSupportsRealtime = headPage.realtimeInvalidation === true
        errorCount = 0

        const confirmRemoval = (
          key: string,
          prev: RecordingWatchItem | undefined,
          delta: { structuralChanged: boolean; bodyChanged: boolean },
          allowBaselineDiff = true,
        ) => {
          const existed = byTaskKey.delete(key)
          changedKeys.delete(key)
          pendingBaselineKeys.delete(key)
          if (existed) settledStaleDiscoveries.delete(key)
          const newlyRemoved = !removedTaskKeys.has(key)
          removedTaskKeys.add(key)
          if (allowBaselineDiff && (existed || newlyRemoved)) {
            delta.structuralChanged = true
            delta.bodyChanged = true
          }
        }

        const mergeItemsIntoBaseline = (
          incoming: readonly RecordingWatchItem[],
          mode: 'normal' | 'initial-baseline' | 'initial-sweep',
          delta: { itemsAdded: boolean; structuralChanged: boolean; bodyChanged: boolean; progressChanged: boolean },
        ) => {
          const known = getKnownSessionKeysRef.current?.()
          for (const item of incoming) {
            // A batch-get item whose start_at moved out of today's window is a confirmed day-move removal.
            if (!watchItemMatchesDay(item, dateStamp, dayWindow)) {
              const prev = byTaskKey.get(item.taskKey)
              if (prev || getDisplayedCloudRefsRef.current?.().has(item.taskKey)) {
                confirmRemoval(item.taskKey, prev, delta, true)
              }
              continue
            }
            removedTaskKeys.delete(item.taskKey)
            const prev = byTaskKey.get(item.taskKey)
            if (!prev) {
              byTaskKey.set(item.taskKey, item)
              delta.itemsAdded = true
              if (mode === 'initial-baseline' || mode === 'initial-sweep') {
                // If the day's authoritative sessionKey set is not ready yet (e.g., watch returned
                // ahead of transcript/overview or initial overview 503 is recovering), retain this
                // taskKey in `pendingBaselineKeys` so `reconcileBaseline()` adjudicates both
                // missing-session backfills and same-session start_at edits once context arrives.
                if (known === undefined) {
                  pendingBaselineKeys.add(item.taskKey)
                  if (mode === 'initial-sweep' && item.pending) {
                    delta.structuralChanged = true
                    changedKeys.add(item.taskKey)
                  }
                  continue
                }
                pendingBaselineKeys.delete(item.taskKey)
                // Compare against the authoritative full-day loaded sessionKeys:
                // historical rows are baselined silently into `items`, while a genuinely missing
                // readable recording (e.g. finished while offline/failed or early-morning backfill) refreshes body.
                if (item.readable && !known.has(item.sessionKey)) {
                  delta.structuralChanged = true
                  delta.bodyChanged = true
                  changedKeys.add(item.taskKey)
                } else if (item.readable && isBaselineItemStaleRef.current?.(item, { mode, realtimeActive: currentRealtimeActive() })) {
                  // Known sessionKey whose loaded transcript is provably stale (e.g. day snapshot
                  // still processing/receiving or same-day start_at changed):
                  // sync transcript and coverage quietly without adding historical rows to `changedKeys`.
                  delta.structuralChanged = true
                  delta.bodyChanged = true
                } else if (mode === 'initial-sweep' && item.pending) {
                  delta.structuralChanged = true
                  changedKeys.add(item.taskKey)
                }
                continue
              }
              delta.structuralChanged = true
              if (watchBodyChanged(undefined, item)) delta.bodyChanged = true
              changedKeys.add(item.taskKey)
            } else if (!sameWatchCore(prev, item)) {
              byTaskKey.set(item.taskKey, item)
              delta.structuralChanged = true
              if (watchBodyChanged(prev, item)) delta.bodyChanged = true
              changedKeys.add(item.taskKey)
            } else if (prev.progress !== item.progress || prev.sessionRef !== item.sessionRef) {
              byTaskKey.set(item.taskKey, item)
              if (prev.progress !== item.progress) delta.progressChanged = true
            }
          }
        }

        // Bidirectional check on full-day coverage: if the loaded Transcript/Overview displays a
        // sessionKey that is completely absent from today's authoritative full-day watch coverage
        // (e.g., 6th recording deleted on another device before page 2 was ever swept), trigger a
        // single body refresh so the deleted recording disappears from Transcript too.
        const reconcileMissingKnownSessions = (
          coveredSessionKeys: ReadonlySet<string>,
          delta: { structuralChanged: boolean; bodyChanged: boolean },
        ) => {
          const known = getKnownSessionKeysRef.current?.()
          if (known === undefined || known.size === 0) {
            notifiedMissingKnownSessions.clear()
            return
          }
          for (const sk of [...notifiedMissingKnownSessions]) {
            if (!known.has(sk) || coveredSessionKeys.has(sk)) {
              notifiedMissingKnownSessions.delete(sk)
            }
          }
          for (const sk of known) {
            if (!coveredSessionKeys.has(sk) && !notifiedMissingKnownSessions.has(sk)) {
              notifiedMissingKnownSessions.add(sk)
              delta.structuralChanged = true
              delta.bodyChanged = true
            }
          }
        }

        // Verify suspect missing keys (from multi-page full-day sweeps or cross-midnight /
        // Files-only items absent from transcript-range `/recordings/query`) authoritatively via
        // batch-get before confirming deletion/day-move. Preserves cross-midnight hardware captures
        // whose `capture_coverage` crosses into today while removing truly deleted or moved items.
        const verifyMissingSuspects = async (
          coveredKeys: ReadonlySet<string>,
          explicitSuspects?: ReadonlyMap<string, string>,
        ): Promise<boolean> => {
          const suspects = explicitSuspects ? new Map(explicitSuspects) : new Map<string, string>()
          if (!explicitSuspects) {
            const displayedCloud = getDisplayedCloudRefsRef.current?.()
            for (const [key, item] of byTaskKey.entries()) {
              if (!coveredKeys.has(key) && item.sessionRef) suspects.set(key, item.sessionRef)
            }
            if (displayedCloud) {
              for (const [key, sessionRef] of displayedCloud.entries()) {
                if (!coveredKeys.has(key) && !removedTaskKeys.has(key) && !pendingDiscoveredRefs.has(key) && sessionRef && !suspects.has(key)) {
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

            const verifyDelta = { itemsAdded: false, structuralChanged: false, bodyChanged: false, progressChanged: false }
            const unavailable = new Set(verifyPage.unavailableTaskKeys ?? [])
            const returnedByKey = new Map(verifyPage.items.map(item => [item.taskKey, item]))
            for (const [key, sessionRef] of chunk) {
              const returned = returnedByKey.get(key)
              if (unavailable.has(key) || (returned !== undefined && !watchItemMatchesDay(returned, dateStamp, dayWindow))) {
                verifiedCrossDayKeys.delete(key)
                confirmRemoval(key, byTaskKey.get(key), verifyDelta, true)
              } else if (returned !== undefined) {
                if (returned.startAtMillis < dayFrom) verifiedCrossDayKeys.add(key)
                mergeItemsIntoBaseline([returned], 'normal', verifyDelta)
              } else if (!byTaskKey.has(key) && sessionRef && !pendingDiscoveredRefs.has(key)) {
                // Unadjudicated displayed-only suspect (e.g. batch-get 503): transfer ownership
                // to `pendingDiscoveredRefs` with exponential backoff instead of repeating every tick.
                pendingDiscoveredRefs.set(key, {
                  sessionRef,
                  fingerprint: '',
                  attempts: 1,
                  nextAttemptAt: Date.now() + ERROR_BACKOFF_BASE_MS,
                })
              }
            }
            if (verifyDelta.itemsAdded || verifyDelta.structuralChanged || verifyDelta.bodyChanged || verifyDelta.progressChanged) {
              anyChanged = true
              updatePendingStallTracker()
              applySnapshot({
                isBaseline: false,
                itemsAdded: verifyDelta.itemsAdded,
                structuralChanged: verifyDelta.structuralChanged,
                bodyChanged: verifyDelta.bodyChanged,
                progressChanged: verifyDelta.progressChanged,
                sseWake: false,
              })
            }
          }
          return anyChanged
        }

        // 1. Apply and immediately publish the head page atomically BEFORE any continuation requests.
        //    This guarantees a failed or aborted continuation page can never leave byTaskKey ahead of React state.
        const headDelta = { itemsAdded: false, structuralChanged: false, bodyChanged: false, progressChanged: false }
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
          mergeItemsIntoBaseline(headPage.items, 'initial-baseline', headDelta)
        } else if (!baselineComplete && attemptedDiscovered.size > 0) {
          // On multi-page days before the first full sweep finishes, historical recordings
          // discovered by read-only delivery/history scans must use initial-sweep baseline
          // semantics so already-loaded sessions do not falsely toast as "newly finished".
          const normalItems: RecordingWatchItem[] = []
          const discoveredBaselineItems: RecordingWatchItem[] = []
          for (const item of headPage.items) {
            if (!queryHeadKeys.has(item.taskKey) && attemptedDiscovered.has(item.taskKey)) {
              discoveredBaselineItems.push(item)
            } else {
              normalItems.push(item)
            }
          }
          if (normalItems.length > 0) mergeItemsIntoBaseline(normalItems, 'normal', headDelta)
          if (discoveredBaselineItems.length > 0) mergeItemsIntoBaseline(discoveredBaselineItems, 'initial-sweep', headDelta)
        } else {
          mergeItemsIntoBaseline(headPage.items, 'normal', headDelta)
        }
        // Authoritatively adjudicate explicit post-edit priority refreshes and discovered
        // candidates strictly AFTER recordings.watch succeeds. Identity and staleness are keyed
        // strictly by (taskKey, business fingerprint) because sealed sessionRef rotates its random IV
        // on every projection.
        const confirmedUnavailableHead = new Set(headPage.unavailableTaskKeys ?? [])
        const returnedByKeyHead = new Map(headPage.items.map(item => [item.taskKey, item]))
        if (attemptedPriority.size > 0) {
          for (const [key, ref] of attemptedPriority) {
            if (priorityRefreshRefs.get(key) !== ref) continue
            if (returnedByKeyHead.has(key) || confirmedUnavailableHead.has(key)) {
              priorityRefreshRefs.delete(key)
            }
          }
        }
        if (attemptedDiscovered.size > 0) {
          const { from: dayFrom } = watchDayBounds(dateStamp, dayWindow)
          const adjudicateNow = Date.now()
          for (const [key, entry] of attemptedDiscovered) {
            const currentEntry = pendingDiscoveredRefs.get(key)
            const unchanged = currentEntry !== undefined && currentEntry.fingerprint === entry.fingerprint
            const returned = returnedByKeyHead.get(key)
            if (returned !== undefined && watchItemMatchesDay(returned, dateStamp, dayWindow)) {
              if (unchanged) pendingDiscoveredRefs.delete(key)
              settledStaleDiscoveries.delete(key)
              if (returned.startAtMillis < dayFrom) verifiedCrossDayKeys.add(key)
              madeDiscoveredProgress = true
            } else if (confirmedUnavailableHead.has(key) || (returned !== undefined && !watchItemMatchesDay(returned, dateStamp, dayWindow))) {
              if (unchanged) pendingDiscoveredRefs.delete(key)
              settledStaleDiscoveries.set(key, entry.fingerprint)
              verifiedCrossDayKeys.delete(key)
              madeDiscoveredProgress = true
            } else if (unchanged) {
              const nextAttempts = entry.attempts + 1
              const backoffMs = Math.min(IDLE_REALTIME_SAFETY_MS, ERROR_BACKOFF_BASE_MS * (2 ** Math.min(nextAttempts - 1, 4)))
              pendingDiscoveredRefs.delete(key)
              pendingDiscoveredRefs.set(key, {
                sessionRef: currentEntry.sessionRef,
                fingerprint: entry.fingerprint,
                attempts: nextAttempts,
                nextAttemptAt: adjudicateNow + backoffMs,
              })
            }
          }
        }
        if (isBaseline && hadBaselineFailure) {
          hadBaselineFailure = false
          // Initial watch previously failed: once baseline finally succeeds, trigger a single
          // quiet transcript sync when recordings exist so any same-session completion during
          // the startup outage cannot be absorbed silently without refreshing transcript text.
          if (byTaskKey.size > 0) headDelta.bodyChanged = true
        }

        if (fullDayCovered) {
          // Track cross-midnight re-verification independently from `lastFullCycleAt` so
          // legacy 10s single-page polling still reaches the 60s re-verification cadence.
          const { from: dayFrom } = watchDayBounds(dateStamp, dayWindow)
          const crossDayVerifyDue = trigger === 'sse'
            || trigger === 'resume'
            || Date.now() - lastCrossDayVerifyAt >= CONTINUATION_SWEEP_INTERVAL_MS
          if (crossDayVerifyDue) {
            verifiedCrossDayKeys.clear()
            lastCrossDayVerifyAt = Date.now()
          }
          // Any cross-midnight recording returned in THIS authoritative response is freshly verified.
          for (const item of headPage.items) {
            if (item.startAtMillis < dayFrom && watchItemMatchesDay(item, dateStamp, dayWindow)) {
              verifiedCrossDayKeys.add(item.taskKey)
            }
          }
          baselineComplete = true
          sweepCursor = ''
          periodicCycleKeys = null
          lastFullCycleAt = Date.now()
          const confirmedUnavailable = new Set(headPage.unavailableTaskKeys ?? [])
          for (const key of confirmedUnavailable) {
            if (allReturnedKeys.has(key)) continue
            verifiedCrossDayKeys.delete(key)
            confirmRemoval(key, byTaskKey.get(key), headDelta, true)
          }
          const displayedCloud = getDisplayedCloudRefsRef.current?.()
          for (const [key, prev] of [...byTaskKey.entries()]) {
            if (allReturnedKeys.has(key) || confirmedUnavailable.has(key)) continue
            if (prev.sessionRef) {
              // Do not assume deletion on single-page absence: a recording whose start_at was
              // edited to yesterday may still span into today via capture_coverage (displayEndAt),
              // even though `/recordings/query` (confirmed media end) omits it. Verify via batch-get.
              if (!(prev.startAtMillis < dayFrom && verifiedCrossDayKeys.has(key))) {
                fullDaySuspects.set(key, prev.sessionRef)
              }
            } else {
              confirmRemoval(key, prev, headDelta, !isBaseline)
            }
          }
          if (displayedCloud) {
            for (const [key, sessionRef] of displayedCloud.entries()) {
              if (allReturnedKeys.has(key) || confirmedUnavailable.has(key) || byTaskKey.has(key) || removedTaskKeys.has(key) || pendingDiscoveredRefs.has(key) || !sessionRef) continue
              if (!verifiedCrossDayKeys.has(key)) fullDaySuspects.set(key, sessionRef)
            }
          }
          if (fullDaySuspects.size === 0) {
            const coveredSessionKeys = new Set([...byTaskKey.values()].map(item => item.sessionKey))
            reconcileMissingKnownSessions(coveredSessionKeys, headDelta)
          }
        } else {
          const confirmedUnavailable = new Set(headPage.unavailableTaskKeys ?? [])
          // Compute floor strictly from real `/recordings/query` head items (never appended batch-get items).
          const headFloor = queryHeadItems.length > 0
            ? Math.min(...queryHeadItems.map(item => item.startAtMillis))
            : Number.POSITIVE_INFINITY
          for (const key of [...prevHeadKeys, ...confirmedUnavailable]) {
            if (allReturnedKeys.has(key)) continue
            const prev = byTaskKey.get(key)
            if (confirmedUnavailable.has(key)) {
              confirmRemoval(key, prev, headDelta, true)
            } else if (prev !== undefined && prev.startAtMillis > headFloor) {
              // Do not assume deletion when a head item disappears on a multi-page day:
              // moving start_at earlier on the same day shifts it below headFloor.
              // Verify authoritatively via batch-get before removing or updating start_at.
              if (prev.sessionRef) {
                headSuspects.set(key, prev.sessionRef)
              } else {
                confirmRemoval(key, prev, headDelta, !isBaseline)
              }
            }
          }
        }
        prevHeadKeys = queryHeadKeys
        hasBaseline = true
        updatePendingStallTracker()
        const sseWake = pendingWakeAdvance || trigger === 'sse' || trigger === 'resume'
        pendingWakeAdvance = false
        applySnapshot({
          isBaseline,
          itemsAdded: headDelta.itemsAdded,
          structuralChanged: headDelta.structuralChanged,
          bodyChanged: headDelta.bodyChanged,
          progressChanged: headDelta.progressChanged,
          sseWake,
        })
        let headSuspectsChanged = false
        if (fullDayCovered && fullDaySuspects.size > 0) {
          await verifyMissingSuspects(allReturnedKeys, fullDaySuspects)
          if (disposed || controller.signal.aborted || seq !== requestSeq) return
          const missingDelta = { structuralChanged: false, bodyChanged: false }
          reconcileMissingKnownSessions(new Set([...byTaskKey.values()].map(item => item.sessionKey)), missingDelta)
          if (missingDelta.structuralChanged || missingDelta.bodyChanged) {
            applySnapshot({
              isBaseline: false,
              structuralChanged: missingDelta.structuralChanged,
              bodyChanged: missingDelta.bodyChanged,
              progressChanged: false,
              sseWake: false,
            })
          }
        } else if (!fullDayCovered && headSuspects.size > 0) {
          headSuspectsChanged = await verifyMissingSuspects(allReturnedKeys, headSuspects)
          if (disposed || controller.signal.aborted || seq !== requestSeq) return
        }

        // 2. Multi-page continuation sweep (commits each page atomically upon success):
        //    - Independent periodic full-cycle sweep: advances 1 page along `sweepCursor` on ANY probe
        //      once CONTINUATION_SWEEP_INTERVAL_MS elapses, so continuous SSE traffic can never starve
        //      tail discovery or deletion verification on >105-recording days.
        //    - Bounded burst sweep (up to 5 pages) on SSE wake (when head unchanged) or resume: never
        //      resets `lastFullCycleAt` or `sweepCursor` unless it actually reaches the end of the day.
        if (!fullDayCovered && headPage.nextCursor !== '') {
          const fullCycleDue = Date.now() - lastFullCycleAt >= CONTINUATION_SWEEP_INTERVAL_MS
          const shouldBurstSweep = (trigger === 'sse' && !headDelta.structuralChanged && !headDelta.bodyChanged && !headSuspectsChanged) || trigger === 'resume'
          if (fullCycleDue) {
            lastFullCycleAt = Date.now()
            if (!sweepCursor) {
              periodicCycleKeys = new Set(allReturnedKeys)
            } else if (periodicCycleKeys) {
              for (const key of allReturnedKeys) periodicCycleKeys.add(key)
            }
            const cursorToUse = sweepCursor || headPage.nextCursor
            try {
              const nextPage = await callArkme<RecordingWatchPage>('recordings.watch', {
                dateStamp,
                ...(dayWindow ? { window: dayWindow } : {}),
                cursor: cursorToUse,
              }, controller.signal)
              if (disposed || controller.signal.aborted || seq !== requestSeq) return
              if (periodicCycleKeys) {
                for (const item of nextPage.items) periodicCycleKeys.add(item.taskKey)
              }
              const pageDelta = { itemsAdded: false, structuralChanged: false, bodyChanged: false, progressChanged: false }
              mergeItemsIntoBaseline(nextPage.items, baselineComplete ? 'normal' : 'initial-sweep', pageDelta)
              if (pageDelta.itemsAdded || pageDelta.structuralChanged || pageDelta.bodyChanged || pageDelta.progressChanged) {
                updatePendingStallTracker()
                applySnapshot({
                  isBaseline: false,
                  itemsAdded: pageDelta.itemsAdded,
                  structuralChanged: pageDelta.structuralChanged,
                  bodyChanged: pageDelta.bodyChanged,
                  progressChanged: pageDelta.progressChanged,
                  sseWake: false,
                })
              }
              sweepCursor = nextPage.nextCursor
              if (!sweepCursor) {
                baselineComplete = true
                const completedCycle = periodicCycleKeys
                periodicCycleKeys = null
                if (completedCycle) {
                  await verifyMissingSuspects(completedCycle)
                }
                const missingDelta = { structuralChanged: false, bodyChanged: false }
                reconcileMissingKnownSessions(new Set([...byTaskKey.values()].map(item => item.sessionKey)), missingDelta)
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
            } catch (sweepErr) {
              if (disposed || controller.signal.aborted || seq !== requestSeq) return
              if (sweepErr instanceof DOMException && sweepErr.name === 'AbortError') return
              sweepCursor = ''
              periodicCycleKeys = null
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
              const pageDelta = { itemsAdded: false, structuralChanged: false, bodyChanged: false, progressChanged: false }
              mergeItemsIntoBaseline(nextPage.items, baselineComplete ? 'normal' : 'initial-sweep', pageDelta)
              if (pageDelta.itemsAdded || pageDelta.structuralChanged || pageDelta.bodyChanged || pageDelta.progressChanged) {
                updatePendingStallTracker()
                applySnapshot({
                  isBaseline: false,
                  itemsAdded: pageDelta.itemsAdded,
                  structuralChanged: pageDelta.structuralChanged,
                  bodyChanged: pageDelta.bodyChanged,
                  progressChanged: pageDelta.progressChanged,
                  sseWake: false,
                })
              }
              cursor = nextPage.nextCursor
              if (!cursor) {
                reachedEnd = true
                break
              }
            }
            if (reachedEnd) {
              baselineComplete = true
              sweepCursor = ''
              periodicCycleKeys = null
              lastFullCycleAt = Date.now()
              await verifyMissingSuspects(burstSweptKeys)
              const missingDelta = { structuralChanged: false, bodyChanged: false }
              reconcileMissingKnownSessions(new Set([...byTaskKey.values()].map(item => item.sessionKey)), missingDelta)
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
          }
        }
      } catch (error) {
        if (disposed || controller.signal.aborted || seq !== requestSeq) return
        if (error instanceof DOMException && error.name === 'AbortError') return
        errorCount += 1
        if (!hasBaseline) hadBaselineFailure = true
      } finally {
        if (inFlight === controller) inFlight = undefined
        if (!disposed && seq === requestSeq) {
          const pendingDirty = dirty
          dirty = false
          const finishNow = Date.now()
          const hasDueDiscovered = [...pendingDiscoveredRefs.values()].some(entry => entry.nextAttemptAt <= finishNow)
          const drainDiscovered = madeDiscoveredProgress && hasDueDiscovered
          if ((pendingDirty || drainDiscovered) && isPageVisible() && isBrowserOnline()) {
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
        priorityRefreshRefs.set(priorityRef.taskKey, priorityRef.sessionRef)
      }
      errorCount = 0
      scheduleDebounced('nudge', RESUME_DEBOUNCE_MS)
    }
    observeDiscoveredRefsRef.current = candidates => {
      if (disposed || candidates.size === 0) return
      let queued = false
      for (const [key, candidate] of candidates) {
        if (!key || !candidate.sessionRef || byTaskKey.has(key)) continue
        if (settledStaleDiscoveries.get(key) === candidate.fingerprint) continue
        const existing = pendingDiscoveredRefs.get(key)
        if (!existing || existing.fingerprint !== candidate.fingerprint) {
          pendingDiscoveredRefs.set(key, {
            sessionRef: candidate.sessionRef,
            fingerprint: candidate.fingerprint,
            attempts: 0,
            nextAttemptAt: 0,
          })
          queued = true
        } else if (existing.sessionRef !== candidate.sessionRef) {
          // Sealed sessionRef uses a fresh random IV on every projection: refresh the usable
          // token in place without resetting exponential backoff or triggering an immediate probe.
          existing.sessionRef = candidate.sessionRef
        }
      }
      if (!queued) return
      errorCount = 0
      if (inFlight) {
        if (!dirty) dirty = 'normal'
      } else if (debounceTimer === undefined) {
        void runProbe('nudge')
      }
    }

    const unsubscribe = recordingRealtimeSignals.subscribe(accountScope, event => {
      if (disposed) return
      if (event.kind === 'connection') {
        sseConnected = event.connected
        const realtimeActive = currentRealtimeActive()
        // Never stamp another day/account's retained React state with the new scopeKey before
        // the new scope's own baseline arrives (e.g., cross-midnight date rollover during reconnect).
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

    const onVisibility = () => {
      if (disposed) return
      if (!isPageVisible()) {
        clearTimers()
        abortInFlight()
        return
      }
      errorCount = 0
      scheduleDebounced('resume', RESUME_DEBOUNCE_MS)
    }

    const onOnline = () => {
      if (disposed || !isBrowserOnline()) return
      errorCount = 0
      scheduleDebounced('resume', RESUME_DEBOUNCE_MS)
    }

    const onOffline = () => {
      if (disposed) return
      clearTimers()
      abortInFlight()
    }

    const onFocusOrPageShow = () => {
      if (disposed || !isPageVisible() || !isBrowserOnline()) return
      if (Date.now() - lastProbeAt < FOCUS_MIN_GAP_MS) return
      scheduleDebounced('resume', RESUME_DEBOUNCE_MS)
    }

    if (typeof document !== 'undefined') document.addEventListener('visibilitychange', onVisibility)
    if (typeof window !== 'undefined') {
      window.addEventListener('online', onOnline)
      window.addEventListener('offline', onOffline)
      window.addEventListener('focus', onFocusOrPageShow)
      window.addEventListener('pageshow', onFocusOrPageShow)
    }

    if (isPageVisible() && isBrowserOnline()) {
      void runProbe(retained?.hasBaseline ? 'resume' : 'mount')
    }

    return () => {
      retainedScopeRef.current = {
        scopeKey,
        hasBaseline,
        baselineComplete,
        hadBaselineFailure,
        pendingWakeAdvance,
        serverSupportsRealtime,
        sweepCursor,
        periodicCycleKeys: periodicCycleKeys ? new Set(periodicCycleKeys) : null,
        lastFullCycleAt,
        lastCrossDayVerifyAt,
        lastProbeAt,
        pendingRotationOffset,
        pendingStableSince,
        lastPendingFingerprint,
        byTaskKey: new Map(byTaskKey),
        prevHeadKeys: new Set(prevHeadKeys),
        changedKeys: new Set(changedKeys),
        removedTaskKeys: new Set(removedTaskKeys),
        pendingBaselineKeys: new Set(pendingBaselineKeys),
        notifiedMissingKnownSessions: new Set(notifiedMissingKnownSessions),
        verifiedCrossDayKeys: new Set(verifiedCrossDayKeys),
        pendingDiscoveredRefs: new Map([...pendingDiscoveredRefs.entries()].map(([k, v]) => [k, { ...v }])),
        settledStaleDiscoveries: new Map(settledStaleDiscoveries),
        priorityRefreshRefs: new Map(priorityRefreshRefs),
      }
      disposed = true
      nudgeRef.current = () => {}
      reconcileBaselineRef.current = () => {}
      observeDiscoveredRefsRef.current = () => {}
      clearTimers()
      abortInFlight()
      unsubscribe()
      if (typeof document !== 'undefined') document.removeEventListener('visibilitychange', onVisibility)
      if (typeof window !== 'undefined') {
        window.removeEventListener('online', onOnline)
        window.removeEventListener('offline', onOffline)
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
    changedKeys: state.changedKeys,
    removedTaskKeys: state.removedTaskKeys,
    nudge,
    reconcileBaseline,
    observeDiscoveredRefs,
  }
}
