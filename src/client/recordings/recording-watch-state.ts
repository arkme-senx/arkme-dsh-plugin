import type { RecordingWatchItem, RecordingWatchPage } from '../../recording-watch.js'
import type { ArkmeRecordingWindow } from '../../types.js'

export interface RecordingWatchDiscoveredCandidate {
  sessionRef: string
  fingerprint: string
}

export interface PendingDiscoveredEntry {
  sessionRef: string
  fingerprint: string
  attempts: number
  nextAttemptAt: number
}

export interface WatchDelta {
  itemsAdded: boolean
  structuralChanged: boolean
  bodyChanged: boolean
  progressChanged: boolean
}

export interface WatchScopeState {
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
}

export const SSE_DEBOUNCE_MS = 200
export const RESUME_DEBOUNCE_MS = 150
export const FOCUS_MIN_GAP_MS = 2_000
export const IDLE_REALTIME_SAFETY_MS = 60_000
export const IDLE_FALLBACK_HEAD_MS = 10_000
export const CONTINUATION_SWEEP_INTERVAL_MS = 60_000
export const PENDING_REALTIME_POLL_MS = 5_000
export const PENDING_FALLBACK_POLL_MS = 3_000
export const PENDING_STALLED_AFTER_MS = 120_000
export const PENDING_STALLED_POLL_MS = 15_000
export const MAX_BURST_SWEEP_PAGES = 5
export const PENDING_BATCH_LIMIT = 20
export const ERROR_BACKOFF_BASE_MS = 5_000
export const ERROR_BACKOFF_MAX_MS = 30_000

export function createWatchDelta(): WatchDelta {
  return { itemsAdded: false, structuralChanged: false, bodyChanged: false, progressChanged: false }
}

export function createWatchScopeState(scopeKey: string, now = Date.now()): WatchScopeState {
  return {
    scopeKey,
    hasBaseline: false,
    baselineComplete: false,
    hadBaselineFailure: false,
    pendingWakeAdvance: false,
    serverSupportsRealtime: false,
    sweepCursor: '',
    periodicCycleKeys: null,
    lastFullCycleAt: now,
    lastCrossDayVerifyAt: now,
    lastProbeAt: 0,
    pendingRotationOffset: 0,
    pendingStableSince: 0,
    lastPendingFingerprint: '',
    byTaskKey: new Map(),
    prevHeadKeys: new Set(),
    changedKeys: new Set(),
    removedTaskKeys: new Set(),
    pendingBaselineKeys: new Set(),
    notifiedMissingKnownSessions: new Set(),
    verifiedCrossDayKeys: new Set(),
    pendingDiscoveredRefs: new Map(),
    settledStaleDiscoveries: new Map(),
    priorityRefreshRefs: new Map(),
  }
}

export function cloneWatchScopeState(source: WatchScopeState): WatchScopeState {
  return {
    ...source,
    periodicCycleKeys: source.periodicCycleKeys ? new Set(source.periodicCycleKeys) : null,
    byTaskKey: new Map(source.byTaskKey),
    prevHeadKeys: new Set(source.prevHeadKeys),
    changedKeys: new Set(source.changedKeys),
    removedTaskKeys: new Set(source.removedTaskKeys),
    pendingBaselineKeys: new Set(source.pendingBaselineKeys),
    notifiedMissingKnownSessions: new Set(source.notifiedMissingKnownSessions),
    verifiedCrossDayKeys: new Set(source.verifiedCrossDayKeys),
    pendingDiscoveredRefs: new Map([...source.pendingDiscoveredRefs.entries()].map(([k, v]) => [k, { ...v }])),
    settledStaleDiscoveries: new Map(source.settledStaleDiscoveries),
    priorityRefreshRefs: new Map(source.priorityRefreshRefs),
  }
}

export function sortWatchItems(items: Iterable<RecordingWatchItem>): RecordingWatchItem[] {
  return [...items].sort((a, b) => a.startAtMillis - b.startAtMillis || a.taskKey.localeCompare(b.taskKey))
}

export function watchDayBounds(dateStamp: number, dayWindow?: ArkmeRecordingWindow): { from: number; to: number } {
  if (dayWindow) return { from: dayWindow.dateStamp, to: dayWindow.endStamp }
  const start = new Date(dateStamp)
  start.setHours(0, 0, 0, 0)
  const end = new Date(start)
  end.setDate(end.getDate() + 1)
  return { from: start.getTime(), to: end.getTime() }
}

export function watchItemMatchesDay(item: RecordingWatchItem, dateStamp: number, dayWindow?: ArkmeRecordingWindow): boolean {
  const { from, to } = watchDayBounds(dateStamp, dayWindow)
  return item.startAtMillis < to && Math.max(item.endAtMillis, item.startAtMillis + 1) > from
}

export function sameWatchCore(a: RecordingWatchItem, b: RecordingWatchItem): boolean {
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

export function watchBodyChanged(prev: RecordingWatchItem | undefined, next: RecordingWatchItem): boolean {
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

export function updateWatchPendingStall(state: WatchScopeState, now: number): boolean {
  const pendingItems = [...state.byTaskKey.values()]
    .filter(item => item.pending)
    .sort((a, b) => a.taskKey.localeCompare(b.taskKey))
  if (pendingItems.length === 0) {
    state.pendingStableSince = 0
    state.lastPendingFingerprint = ''
    return false
  }
  const fp = pendingItems.map(item => `${item.taskKey}:${item.status}:${item.progress ?? ''}:${item.ownerVersion}`).join('|')
  if (fp !== state.lastPendingFingerprint) {
    state.lastPendingFingerprint = fp
    state.pendingStableSince = now
  } else if (state.pendingStableSince === 0) {
    state.pendingStableSince = now
  }
  return true
}

export function computeWatchNextDelayMs(
  state: WatchScopeState,
  realtimeActive: boolean,
  errorCount: number,
  now: number,
): number {
  if (errorCount > 0) {
    return Math.min(ERROR_BACKOFF_MAX_MS, ERROR_BACKOFF_BASE_MS * (2 ** Math.min(errorCount - 1, 3)))
  }
  const hasPending = updateWatchPendingStall(state, now)
  let baseDelayMs: number
  if (hasPending) {
    if (state.pendingStableSince > 0 && now - state.pendingStableSince >= PENDING_STALLED_AFTER_MS) {
      baseDelayMs = PENDING_STALLED_POLL_MS
    } else {
      baseDelayMs = realtimeActive ? PENDING_REALTIME_POLL_MS : PENDING_FALLBACK_POLL_MS
    }
  } else {
    baseDelayMs = realtimeActive ? IDLE_REALTIME_SAFETY_MS : IDLE_FALLBACK_HEAD_MS
  }
  if (state.pendingDiscoveredRefs.size > 0) {
    let soonestWaitMs = Number.POSITIVE_INFINITY
    for (const entry of state.pendingDiscoveredRefs.values()) {
      const waitMs = entry.nextAttemptAt <= now ? RESUME_DEBOUNCE_MS : entry.nextAttemptAt - now
      if (waitMs < soonestWaitMs) soonestWaitMs = waitMs
    }
    if (Number.isFinite(soonestWaitMs)) {
      return Math.min(baseDelayMs, Math.max(RESUME_DEBOUNCE_MS, soonestWaitMs))
    }
  }
  return baseDelayMs
}

function selectPendingBatch(state: WatchScopeState, limit: number): string[] {
  if (limit <= 0) return []
  const allPending = [...state.byTaskKey.values()]
    .filter(item => item.pending)
    .sort((a, b) => a.startAtMillis - b.startAtMillis || a.taskKey.localeCompare(b.taskKey))
  if (allPending.length === 0) {
    state.pendingRotationOffset = 0
    return []
  }
  if (allPending.length <= limit) {
    state.pendingRotationOffset = 0
    return allPending.map(item => item.sessionRef)
  }
  const start = state.pendingRotationOffset % allPending.length
  const selected: string[] = []
  for (let i = 0; i < limit; i += 1) {
    selected.push(allPending[(start + i) % allPending.length]!.sessionRef)
  }
  state.pendingRotationOffset = (start + limit) % allPending.length
  return selected
}

/**
 * Fairly splits the 20-ref batch-get cap across explicit post-edit priority refreshes,
 * rotating pending status polls, and due discovered cross-midnight candidates.
 */
export function buildWatchPendingBatch(
  state: WatchScopeState,
  now: number,
): {
  pendingSessionRefs: string[]
  attemptedPriority: Map<string, string>
  attemptedDiscovered: Map<string, PendingDiscoveredEntry>
} {
  const dueDiscoveredEntries: Array<[string, PendingDiscoveredEntry]> = []
  for (const [key, entry] of [...state.pendingDiscoveredRefs.entries()]) {
    if (!entry.sessionRef || state.byTaskKey.has(key)) {
      state.pendingDiscoveredRefs.delete(key)
      if (state.byTaskKey.has(key)) state.settledStaleDiscoveries.delete(key)
      continue
    }
    if (entry.nextAttemptAt <= now) {
      dueDiscoveredEntries.push([key, entry])
    }
  }
  const attemptedPriority = new Map<string, string>()
  const prioritySessionRefs: string[] = []
  const seenPriorityRefs = new Set<string>()
  for (const [key, ref] of state.priorityRefreshRefs.entries()) {
    if (prioritySessionRefs.length >= PENDING_BATCH_LIMIT) break
    if (!ref) {
      state.priorityRefreshRefs.delete(key)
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
  for (const item of state.byTaskKey.values()) {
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
  for (const ref of selectPendingBatch(state, remainingBudget - discoveredLimit)) {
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
  return { pendingSessionRefs, attemptedPriority, attemptedDiscovered }
}

export function confirmWatchRemoval(
  state: WatchScopeState,
  key: string,
  delta: { structuralChanged: boolean; bodyChanged: boolean },
  allowBaselineDiff = true,
): void {
  const existed = state.byTaskKey.delete(key)
  state.changedKeys.delete(key)
  state.pendingBaselineKeys.delete(key)
  if (existed) state.settledStaleDiscoveries.delete(key)
  const newlyRemoved = !state.removedTaskKeys.has(key)
  state.removedTaskKeys.add(key)
  if (allowBaselineDiff && (existed || newlyRemoved)) {
    delta.structuralChanged = true
    delta.bodyChanged = true
  }
}

export function mergeWatchItems(
  state: WatchScopeState,
  incoming: readonly RecordingWatchItem[],
  ctx: {
    mode: 'normal' | 'initial-baseline' | 'initial-sweep'
    dateStamp: number
    dayWindow?: ArkmeRecordingWindow | undefined
    realtimeActive: boolean
    known?: ReadonlySet<string> | undefined
    displayedCloudRefs?: ReadonlyMap<string, string> | undefined
    isBaselineItemStale?: ((
      item: RecordingWatchItem,
      context: { mode: 'initial-baseline' | 'initial-sweep'; realtimeActive: boolean },
    ) => boolean) | undefined
  },
  delta: WatchDelta,
): void {
  for (const item of incoming) {
    if (!watchItemMatchesDay(item, ctx.dateStamp, ctx.dayWindow)) {
      if (state.byTaskKey.has(item.taskKey) || ctx.displayedCloudRefs?.has(item.taskKey)) {
        confirmWatchRemoval(state, item.taskKey, delta, true)
      }
      continue
    }
    state.removedTaskKeys.delete(item.taskKey)
    const prev = state.byTaskKey.get(item.taskKey)
    if (!prev) {
      state.byTaskKey.set(item.taskKey, item)
      delta.itemsAdded = true
      if (ctx.mode === 'initial-baseline' || ctx.mode === 'initial-sweep') {
        if (ctx.known === undefined) {
          state.pendingBaselineKeys.add(item.taskKey)
          if (ctx.mode === 'initial-sweep' && item.pending) {
            delta.structuralChanged = true
            state.changedKeys.add(item.taskKey)
          }
          continue
        }
        state.pendingBaselineKeys.delete(item.taskKey)
        if (item.readable && !ctx.known.has(item.sessionKey)) {
          delta.structuralChanged = true
          delta.bodyChanged = true
          state.changedKeys.add(item.taskKey)
        } else if (item.readable && ctx.isBaselineItemStale?.(item, { mode: ctx.mode, realtimeActive: ctx.realtimeActive })) {
          delta.structuralChanged = true
          delta.bodyChanged = true
        } else if (ctx.mode === 'initial-sweep' && item.pending) {
          delta.structuralChanged = true
          state.changedKeys.add(item.taskKey)
        }
        continue
      }
      delta.structuralChanged = true
      if (watchBodyChanged(undefined, item)) delta.bodyChanged = true
      state.changedKeys.add(item.taskKey)
    } else if (!sameWatchCore(prev, item)) {
      state.byTaskKey.set(item.taskKey, item)
      delta.structuralChanged = true
      if (watchBodyChanged(prev, item)) delta.bodyChanged = true
      state.changedKeys.add(item.taskKey)
    } else if (prev.progress !== item.progress || prev.sessionRef !== item.sessionRef) {
      state.byTaskKey.set(item.taskKey, item)
      if (prev.progress !== item.progress) delta.progressChanged = true
    }
  }
}

export function adjudicateWatchBatchResults(
  state: WatchScopeState,
  headPage: RecordingWatchPage,
  attemptedPriority: ReadonlyMap<string, string>,
  attemptedDiscovered: ReadonlyMap<string, PendingDiscoveredEntry>,
  dayCtx: { dateStamp: number; dayWindow?: ArkmeRecordingWindow | undefined },
  now: number,
): boolean {
  const confirmedUnavailableHead = new Set(headPage.unavailableTaskKeys ?? [])
  const returnedByKeyHead = new Map(headPage.items.map(item => [item.taskKey, item]))
  if (attemptedPriority.size > 0) {
    for (const [key, ref] of attemptedPriority) {
      if (state.priorityRefreshRefs.get(key) !== ref) continue
      if (returnedByKeyHead.has(key) || confirmedUnavailableHead.has(key)) {
        state.priorityRefreshRefs.delete(key)
      }
    }
  }
  let madeDiscoveredProgress = false
  if (attemptedDiscovered.size > 0) {
    const { from: dayFrom } = watchDayBounds(dayCtx.dateStamp, dayCtx.dayWindow)
    for (const [key, entry] of attemptedDiscovered) {
      const currentEntry = state.pendingDiscoveredRefs.get(key)
      const unchanged = currentEntry !== undefined && currentEntry.fingerprint === entry.fingerprint
      const returned = returnedByKeyHead.get(key)
      if (returned !== undefined && watchItemMatchesDay(returned, dayCtx.dateStamp, dayCtx.dayWindow)) {
        if (unchanged) state.pendingDiscoveredRefs.delete(key)
        state.settledStaleDiscoveries.delete(key)
        if (returned.startAtMillis < dayFrom) state.verifiedCrossDayKeys.add(key)
        madeDiscoveredProgress = true
      } else if (confirmedUnavailableHead.has(key) || (returned !== undefined && !watchItemMatchesDay(returned, dayCtx.dateStamp, dayCtx.dayWindow))) {
        if (unchanged) state.pendingDiscoveredRefs.delete(key)
        state.settledStaleDiscoveries.set(key, entry.fingerprint)
        state.verifiedCrossDayKeys.delete(key)
        madeDiscoveredProgress = true
      } else if (unchanged) {
        const nextAttempts = entry.attempts + 1
        const backoffMs = Math.min(IDLE_REALTIME_SAFETY_MS, ERROR_BACKOFF_BASE_MS * (2 ** Math.min(nextAttempts - 1, 4)))
        state.pendingDiscoveredRefs.delete(key)
        state.pendingDiscoveredRefs.set(key, {
          sessionRef: currentEntry.sessionRef,
          fingerprint: entry.fingerprint,
          attempts: nextAttempts,
          nextAttemptAt: now + backoffMs,
        })
      }
    }
  }
  return madeDiscoveredProgress
}

export function reconcileWatchMissingKnownSessions(
  state: WatchScopeState,
  known: ReadonlySet<string> | undefined,
  coveredSessionKeys: ReadonlySet<string>,
  delta: { structuralChanged: boolean; bodyChanged: boolean },
): void {
  if (known === undefined || known.size === 0) {
    state.notifiedMissingKnownSessions.clear()
    return
  }
  for (const sk of [...state.notifiedMissingKnownSessions]) {
    if (!known.has(sk) || coveredSessionKeys.has(sk)) {
      state.notifiedMissingKnownSessions.delete(sk)
    }
  }
  for (const sk of known) {
    if (!coveredSessionKeys.has(sk) && !state.notifiedMissingKnownSessions.has(sk)) {
      state.notifiedMissingKnownSessions.add(sk)
      delta.structuralChanged = true
      delta.bodyChanged = true
    }
  }
}

export function enqueueWatchDiscoveredRefs(
  state: WatchScopeState,
  candidates: ReadonlyMap<string, RecordingWatchDiscoveredCandidate>,
): boolean {
  let queued = false
  for (const [key, candidate] of candidates) {
    if (!key || !candidate.sessionRef || state.byTaskKey.has(key)) continue
    if (state.settledStaleDiscoveries.get(key) === candidate.fingerprint) continue
    const existing = state.pendingDiscoveredRefs.get(key)
    if (!existing || existing.fingerprint !== candidate.fingerprint) {
      state.pendingDiscoveredRefs.set(key, {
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
  return queued
}
