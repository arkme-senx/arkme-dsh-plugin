import { useCallback, useEffect, useMemo, useRef, useState, type Dispatch, type MutableRefObject, type SetStateAction } from 'react'
import type { PublicRecordingImportHistoryPage } from '../../recording-import-shared.js'
import type { RecordingDeliveryPage } from '../../recording-delivery.js'
import type { RecordingWatchItem } from '../../recording-watch.js'
import type { ArkmeRecordingWindow } from '../../types.js'
import { callArkme } from '../api.js'
import { withArkmeReadDeadline } from '../read-deadline.js'
import {
  advanceScopeDiscoveryWatermark,
  collectCrossDayDiscoveredCandidates,
  createScopeDiscoveryWatermark,
  CROSS_DAY_DISCOVERY_FALLBACK_MS,
  CROSS_DAY_DISCOVERY_REALTIME_SAFETY_MS,
  evaluateScopeDiscoveryMode,
  hasPendingScopeDiscoveryWork,
  isScopeDiscoveryDeepOverdue,
  isScopeDiscoveryHeadReady,
  nextScopeDiscoveryWakeAt,
  recordScopeDiscoveryFailure,
  type CrossDayDiscoveryWake,
  type ScopeDiscoveryWatermark,
} from './recording-cross-day-discovery.js'
import { mergeRecordingFiles, recordingFileKey, recordingFileMatchesDay, type RecordingFile } from './recording-day-files.js'
import {
  computeBoundedBackoffMs,
  isRecordingForeground,
  subscribeRecordingForeground,
  type BoundedBackoffOptions,
} from './recording-foreground-lifecycle.js'
import type { RecordingWatchDiscoveredCandidate } from './useRecordingWatch.js'

const PAGE_SIZE = 50
const MAX_TARGETED_COMPLETED_PAGES = 4
const MAX_TARGETED_ACTIVE_PAGES = 3
const DEEP_RECONCILE_STEP_DELAY_MS = 400
const UNSEALED_FALLBACK_REFRESH_MS = 15_000
const FILES_RECONCILE_BACKOFF: BoundedBackoffOptions = {
  baseMs: 2_000,
  maxFastRetries: 4,
  fastCapMs: 16_000,
  recoveryMs: 60_000,
}

export interface FilesWatchReadContext {
  controller: AbortController
  complete: boolean
  loading: boolean
  currentReading: boolean
  items: RecordingFile[]
  seen: Set<string>
}

interface WatchReconcileBackoffEntry {
  token: string
  attempts: number
  nextAt: number
  nextOffset: number
  scanToMillis: number
  activeChecked?: boolean
}

interface DeliveryWakeWatermark {
  sseWakeRevision: number
  fallbackAt: number
}

interface WatchReconcileTarget {
  token: string
  baseToken: string
  item: RecordingWatchItem
  deliveryWake?: DeliveryWakeWatermark | undefined
}

export function watchDeliveryToken(item: RecordingWatchItem): string {
  return `${item.status}:${String(item.pending)}:${String(item.ownerVersion)}:${String(item.startAtMillis)}:${String(item.endAtMillis)}:${item.ownership}:${item.captureEndToken ?? ''}`
}

function selectTargetBatch(
  targets: ReadonlyMap<string, WatchReconcileTarget>,
  backoffMap: ReadonlyMap<string, WatchReconcileBackoffEntry>,
  wm: ScopeDiscoveryWatermark,
  options: {
    discoveryOnly: boolean
    allowDeepStepDiscovery: boolean
    discoveryWake?: CrossDayDiscoveryWake | undefined
    forceFresh?: boolean
  },
): {
  freshTargets: Map<string, WatchReconcileTarget>
  batchTargets: Map<string, WatchReconcileTarget>
  startOffset: number
  scanToMillis: number
  runDiscoveryPageOnly: boolean
} {
  const freshTargets = new Map<string, WatchReconcileTarget>()
  let minDeepOffset = Number.POSITIVE_INFINITY
  for (const [key, target] of targets) {
    const entry = backoffMap.get(key)
    if (options.forceFresh || !entry || entry.token !== target.token || entry.nextOffset <= 0) {
      freshTargets.set(key, target)
    } else if (entry.nextOffset < minDeepOffset) {
      minDeepOffset = entry.nextOffset
    }
  }
  const batchTargets = new Map<string, WatchReconcileTarget>()
  let startOffset = 0
  let scanToMillis = Date.now()
  let runDiscoveryPageOnly = options.discoveryOnly
  if (options.allowDeepStepDiscovery && options.discoveryWake?.mode === 'deep-step' && wm.cursorOffset > 0) {
    startOffset = wm.cursorOffset
    if (wm.scanToMillis > 0) scanToMillis = wm.scanToMillis
    runDiscoveryPageOnly = true
  } else if (options.discoveryOnly) {
    startOffset = 0
  } else if (freshTargets.size > 0) {
    for (const [key, target] of freshTargets) batchTargets.set(key, target)
  } else if (options.allowDeepStepDiscovery && options.discoveryWake) {
    startOffset = 0
    runDiscoveryPageOnly = true
  } else {
    startOffset = minDeepOffset
    for (const [key, target] of targets) {
      const entry = backoffMap.get(key)
      if (entry && entry.token === target.token && entry.nextOffset === minDeepOffset) {
        batchTargets.set(key, target)
        if (entry.scanToMillis > 0) scanToMillis = entry.scanToMillis
      }
    }
  }
  return { freshTargets, batchTargets, startOffset, scanToMillis, runDiscoveryPageOnly }
}

function shouldDrainScopeAfterRun(options: {
  wm: ScopeDiscoveryWatermark
  sseWakeRevision: number
  failed: boolean
  pending: boolean
  runDiscoveryPageOnly: boolean
  discoveryWake?: CrossDayDiscoveryWake | undefined
  scopeChanged: boolean
  now: number
}): boolean {
  const headReady = isScopeDiscoveryHeadReady(options.wm, options.now)
  const deepOverdue = isScopeDiscoveryDeepOverdue(options.wm, options.now)
  const wakePending = headReady && options.sseWakeRevision > options.wm.sseWakeRevision
  return (!options.failed && (options.pending || deepOverdue || wakePending))
    || (options.failed && options.runDiscoveryPageOnly && options.pending)
    || (options.failed && options.discoveryWake?.mode === 'deep-step' && wakePending)
    || (options.scopeChanged && options.pending)
}

export interface UseRecordingFilesWatchReconcileOptions<TContext extends FilesWatchReadContext> {
  active: boolean
  watchActive: boolean
  refreshScopeKey: string
  dateStamp: number
  dayWindow?: ArkmeRecordingWindow | undefined
  sseWakeRevision: number
  realtimeActive: boolean
  loading: boolean
  currentLoading: boolean
  current: readonly RecordingFile[]
  visibleLiveItems?: readonly RecordingWatchItem[] | undefined
  requestRef: MutableRefObject<TContext | undefined>
  currentRef: MutableRefObject<RecordingFile[]>
  historyRef: MutableRefObject<RecordingFile[]>
  liveItemsRef: MutableRefObject<readonly RecordingWatchItem[] | undefined>
  deletedRef: MutableRefObject<Set<string>>
  deletingRef: MutableRefObject<boolean>
  setCurrent: Dispatch<SetStateAction<RecordingFile[]>>
  setHistory: Dispatch<SetStateAction<RecordingFile[]>>
  withoutDeleted: (items: readonly RecordingFile[]) => RecordingFile[]
  evictCompletedFromCurrent: (completedKeys: ReadonlySet<string>) => void
  onDiscoveredCloudRefs?: ((refs: ReadonlyMap<string, RecordingWatchDiscoveredCandidate>) => void) | undefined
}

export interface RecordingFilesWatchReconcileController {
  onLocalFileDeleted: (taskKey: string) => void
}

/**
 * Owns read-only watch -> Files delivery/history reconciliation and Files-tab cross-midnight
 * discovery, keeping all mutable watermarks, backoff maps, and in-flight scopes isolated from
 * the Files UI component. Never invokes `recordings.import.list`.
 */
export function useRecordingFilesWatchReconcile<TContext extends FilesWatchReadContext>({
  active,
  watchActive,
  refreshScopeKey,
  dateStamp,
  dayWindow,
  sseWakeRevision,
  realtimeActive,
  loading,
  currentLoading,
  current,
  visibleLiveItems,
  requestRef,
  currentRef,
  historyRef,
  liveItemsRef,
  deletedRef,
  deletingRef,
  setCurrent,
  setHistory,
  withoutDeleted,
  evictCompletedFromCurrent,
  onDiscoveredCloudRefs,
}: UseRecordingFilesWatchReconcileOptions<TContext>): RecordingFilesWatchReconcileController {
  const sseWakeRevisionRef = useRef(sseWakeRevision)
  sseWakeRevisionRef.current = sseWakeRevision
  const onDiscoveredCloudRefsRef = useRef(onDiscoveredCloudRefs)
  onDiscoveredCloudRefsRef.current = onDiscoveredCloudRefs
  const withoutDeletedRef = useRef(withoutDeleted)
  withoutDeletedRef.current = withoutDeleted
  const evictCompletedFromCurrentRef = useRef(evictCompletedFromCurrent)
  evictCompletedFromCurrentRef.current = evictCompletedFromCurrent

  const stateRef = useRef({
    wakeScope: 0,
    reconciledWatchVersions: new Map<string, string>(),
    reconcileBackoff: new Map<string, WatchReconcileBackoffEntry>(),
    reconciledDeliveryWake: new Map<string, DeliveryWakeWatermark>(),
    activeDiscovery: createScopeDiscoveryWatermark(),
    completedDiscovery: createScopeDiscoveryWatermark(),
    activeInFlight: false,
    completedInFlight: false,
    pendingActive: false,
    pendingCompleted: false,
    retryTimer: undefined as ReturnType<typeof setTimeout> | undefined,
  })
  const [reconcileRetryTick, setReconcileRetryTick] = useState(0)

  const clearRetryTimer = useCallback(() => {
    const s = stateRef.current
    if (s.retryTimer !== undefined) {
      clearTimeout(s.retryTimer)
      s.retryTimer = undefined
    }
  }, [])

  const onLocalFileDeleted = useCallback((taskKey: string) => {
    stateRef.current.reconciledWatchVersions.delete(taskKey)
    stateRef.current.reconciledDeliveryWake.delete(taskKey)
    stateRef.current.reconcileBackoff.delete(taskKey)
  }, [])

  const reportDiscoveredCloudCandidates = (candidates: readonly RecordingFile[]) => {
    const notify = onDiscoveredCloudRefsRef.current
    if (!watchActive || !notify || candidates.length === 0) return
    const trackedKeys = new Set((liveItemsRef.current ?? []).map(item => item.taskKey))
    const toVerify = collectCrossDayDiscoveredCandidates(candidates, {
      dateStamp,
      dayWindow,
      trackedKeys,
      deletedKeys: deletedRef.current,
    })
    if (toVerify.size > 0) notify(toVerify)
  }

  const scheduleNextReconcileTimer = (context: TContext) => {
    const s = stateRef.current
    if (context.controller.signal.aborted || requestRef.current !== context || !isRecordingForeground()) return
    const now = Date.now()
    let soonestNextAt = Number.POSITIVE_INFINITY
    for (const entry of s.reconcileBackoff.values()) {
      if (Number.isFinite(entry.nextAt) && entry.nextAt > now && entry.nextAt < soonestNextAt) {
        soonestNextAt = entry.nextAt
      }
    }
    for (const wm of [s.activeDiscovery, s.completedDiscovery]) {
      const candidateAt = nextScopeDiscoveryWakeAt(wm, now)
      if (candidateAt < soonestNextAt) soonestNextAt = candidateAt
    }
    if (!Number.isFinite(soonestNextAt)) return
    clearRetryTimer()
    s.retryTimer = setTimeout(() => {
      s.retryTimer = undefined
      if (!context.controller.signal.aborted && requestRef.current === context) {
        setReconcileRetryTick(v => v + 1)
      }
    }, Math.max(0, soonestNextAt - now))
  }

  const scheduleReconcileBackoff = (
    context: TContext,
    unresolved: ReadonlyMap<string, WatchReconcileTarget>,
    options?: { resumeOffset?: number; scanToMillis?: number; activeChecked?: boolean },
  ) => {
    if (unresolved.size === 0 || context.controller.signal.aborted || requestRef.current !== context) return
    const now = Date.now()
    const backoffMap = stateRef.current.reconcileBackoff
    for (const [key, { token }] of unresolved) {
      const prev = backoffMap.get(key)
      const attempts = prev && prev.token === token ? prev.attempts + 1 : 1
      const activeChecked = options?.activeChecked ?? (prev && prev.token === token ? prev.activeChecked : undefined)
      const delayMs = computeBoundedBackoffMs(attempts, FILES_RECONCILE_BACKOFF)
      backoffMap.set(key, {
        token,
        attempts,
        nextAt: now + delayMs,
        nextOffset: options?.resumeOffset ?? 0,
        scanToMillis: options?.scanToMillis ?? 0,
        ...(activeChecked ? { activeChecked: true } : {}),
      })
    }
    scheduleNextReconcileTimer(context)
  }

  const scheduleDeepStepEntries = (
    context: TContext,
    unresolved: ReadonlyMap<string, WatchReconcileTarget>,
    nextOffset: number,
    scanToMillis: number,
    activeCheckedOverride?: boolean,
  ) => {
    const now = Date.now()
    const backoffMap = stateRef.current.reconcileBackoff
    for (const [key, { token }] of unresolved) {
      const prev = backoffMap.get(key)
      const attempts = prev && prev.token === token ? prev.attempts : 0
      const activeChecked = activeCheckedOverride ?? (prev && prev.token === token ? prev.activeChecked : undefined)
      backoffMap.set(key, {
        token,
        attempts,
        nextAt: now + DEEP_RECONCILE_STEP_DELAY_MS,
        nextOffset,
        scanToMillis,
        ...(activeChecked ? { activeChecked: true } : {}),
      })
    }
    scheduleNextReconcileTimer(context)
  }

  const reconcileCompletedWatchFiles = async (
    context: TContext,
    targets: ReadonlyMap<string, WatchReconcileTarget>,
    options?: { discoveryOnly?: boolean; discoveryWake?: CrossDayDiscoveryWake | undefined },
  ) => {
    const s = stateRef.current
    const discoveryOnly = options?.discoveryOnly === true
    const discoveryWake = options?.discoveryWake
    if (s.completedInFlight || context.controller.signal.aborted || deletingRef.current) return
    if (!discoveryOnly && targets.size === 0) return
    const wakeScope = s.wakeScope
    const { freshTargets, batchTargets, startOffset, scanToMillis, runDiscoveryPageOnly } = selectTargetBatch(
      targets,
      s.reconcileBackoff,
      s.completedDiscovery,
      { discoveryOnly, allowDeepStepDiscovery: true, discoveryWake },
    )
    const remaining = new Map(batchTargets)
    const allPending = new Map(targets)
    if (!runDiscoveryPageOnly && remaining.size === 0) return
    s.completedInFlight = true
    const maxPages = runDiscoveryPageOnly ? 1 : MAX_TARGETED_COMPLETED_PAGES
    let offset = startOffset
    let reachedEnd = false
    let failed = false
    let discoveryPageSucceeded = false
    try {
      for (let pageIndex = 0; pageIndex < maxPages && (runDiscoveryPageOnly || remaining.size > 0); pageIndex += 1) {
        if (context.controller.signal.aborted || deletingRef.current || requestRef.current !== context || s.wakeScope !== wakeScope) return
        const page = await withArkmeReadDeadline(signal => callArkme<PublicRecordingImportHistoryPage>('recordings.import.history', {
          toMillis: scanToMillis, limit: PAGE_SIZE, offset, includeLongRecordings: true,
        }, signal), context.controller.signal)
        if (context.controller.signal.aborted || deletingRef.current || requestRef.current !== context || s.wakeScope !== wakeScope) return
        if (pageIndex === 0 && (runDiscoveryPageOnly || startOffset === 0)) discoveryPageSucceeded = true
        const pageItems = withoutDeletedRef.current(page.items)
        if (pageItems.length > 0) {
          const completedKeys = new Set<string>()
          for (const file of pageItems) {
            const key = recordingFileKey(file)
            completedKeys.add(key)
            const target = allPending.get(key)
            if (target && file.startAtMillis === target.item.startAtMillis && (file.status === target.item.status || target.item.status === 'completed')) {
              remaining.delete(key)
              allPending.delete(key)
              s.reconciledWatchVersions.set(key, target.baseToken)
              s.reconcileBackoff.delete(key)
            }
          }
          context.items = mergeRecordingFiles(context.items, pageItems)
          for (const file of pageItems) context.seen.add(recordingFileKey(file))
          setHistory(previous => {
            const next = withoutDeletedRef.current(mergeRecordingFiles(previous, pageItems))
            historyRef.current = next
            return next
          })
          evictCompletedFromCurrentRef.current(completedKeys)
          reportDiscoveredCloudCandidates(pageItems)
        }
        if (!page.hasMore || page.items.length === 0) { reachedEnd = true; break }
        const nextOffset = page.nextOffset ?? offset + page.items.length
        if (nextOffset <= offset) { reachedEnd = true; break }
        offset = nextOffset
      }
      const wm = s.completedDiscovery
      const discoveryOffsetMatchesMode = discoveryWake !== undefined && (
        discoveryWake.mode === 'deep-step'
          ? startOffset > 0 && startOffset === wm.cursorOffset
          : startOffset === 0
      )
      if (discoveryWake && discoveryPageSucceeded && discoveryOffsetMatchesMode) {
        if (advanceScopeDiscoveryWatermark(wm, {
          mode: discoveryWake.mode,
          wakeRevision: discoveryWake.sseWakeRevision,
          fallbackAt: discoveryWake.fallbackAt,
          usedStartOffset: startOffset,
          usedScanToMillis: scanToMillis,
          reachedEnd,
          nextOffset: offset,
          now: Date.now(),
        })) {
          scheduleNextReconcileTimer(context)
        }
      }
      if (runDiscoveryPageOnly) {
        if (!discoveryOnly && allPending.size > 0) s.pendingCompleted = true
        return
      }
      const activeFallback = new Map<string, WatchReconcileTarget>()
      if (startOffset === 0) {
        for (const [key, target] of remaining) {
          const prev = s.reconcileBackoff.get(key)
          const alreadyCheckedActive = prev?.token === target.token && prev.activeChecked === true
          if (!alreadyCheckedActive && (target.item.status === 'failed' || target.item.status === 'incomplete')) {
            activeFallback.set(key, target)
            remaining.delete(key)
          }
        }
      }
      const resumeCompleted = !reachedEnd && offset > startOffset ? { nextOffset: offset, scanToMillis } : undefined
      if (activeFallback.size > 0) {
        if (s.activeInFlight) {
          s.pendingActive = true
          if (resumeCompleted) scheduleDeepStepEntries(context, activeFallback, 0, 0)
          else scheduleReconcileBackoff(context, activeFallback)
        } else {
          void reconcileActiveWatchFiles(context, activeFallback, { resumeCompleted })
        }
      }
      if (remaining.size > 0) {
        if (!reachedEnd && offset > startOffset) {
          scheduleDeepStepEntries(context, remaining, offset, scanToMillis)
        } else {
          scheduleReconcileBackoff(context, remaining)
        }
      } else if (freshTargets.size > 0 && allPending.size > 0) {
        s.pendingCompleted = true
      }
    } catch {
      failed = true
      if (s.wakeScope === wakeScope) {
        if (discoveryWake && !discoveryPageSucceeded) {
          recordScopeDiscoveryFailure(s.completedDiscovery, discoveryWake.mode, Date.now(), FILES_RECONCILE_BACKOFF)
          scheduleNextReconcileTimer(context)
        }
        if (runDiscoveryPageOnly) {
          if (!discoveryOnly && allPending.size > 0) s.pendingCompleted = true
        } else if (!discoveryOnly) {
          scheduleReconcileBackoff(
            context,
            remaining,
            offset > startOffset ? { resumeOffset: offset, scanToMillis } : undefined,
          )
        }
      }
    } finally {
      s.completedInFlight = false
      if (!context.controller.signal.aborted && requestRef.current === context && shouldDrainScopeAfterRun({
        wm: s.completedDiscovery,
        sseWakeRevision: sseWakeRevisionRef.current,
        failed,
        pending: s.pendingCompleted,
        runDiscoveryPageOnly,
        discoveryWake,
        scopeChanged: s.wakeScope !== wakeScope,
        now: Date.now(),
      })) {
        s.pendingCompleted = false
        setReconcileRetryTick(v => v + 1)
      }
    }
  }

  const reconcileActiveWatchFiles = async (
    context: TContext,
    targets: ReadonlyMap<string, WatchReconcileTarget>,
    options?: {
      discoverCrossDay?: boolean
      discoveryOnly?: boolean
      discoveryWake?: CrossDayDiscoveryWake | undefined
      resumeCompleted?: { nextOffset: number; scanToMillis: number } | undefined
    },
  ) => {
    const s = stateRef.current
    const discoveryOnly = options?.discoveryOnly === true
    const discoverCrossDay = discoveryOnly || options?.discoverCrossDay === true
    const discoveryWake = options?.discoveryWake
    if (s.activeInFlight || context.controller.signal.aborted || deletingRef.current) return
    if (!discoveryOnly && targets.size === 0) return
    const wakeScope = s.wakeScope
    const { freshTargets, batchTargets, startOffset, scanToMillis, runDiscoveryPageOnly } = selectTargetBatch(
      targets,
      s.reconcileBackoff,
      s.activeDiscovery,
      {
        discoveryOnly,
        allowDeepStepDiscovery: discoverCrossDay,
        discoveryWake,
        forceFresh: Boolean(options?.resumeCompleted),
      },
    )
    const remaining = new Map(batchTargets)
    const allPending = new Map(targets)
    if (!runDiscoveryPageOnly && remaining.size === 0) return
    s.activeInFlight = true
    const maxPages = runDiscoveryPageOnly ? 1 : MAX_TARGETED_ACTIVE_PAGES
    let offset = startOffset
    let reachedEnd = false
    let failed = false
    let discoveryPageSucceeded = false
    try {
      for (let pageIndex = 0; pageIndex < maxPages && (runDiscoveryPageOnly || remaining.size > 0); pageIndex += 1) {
        if (context.controller.signal.aborted || deletingRef.current || requestRef.current !== context || s.wakeScope !== wakeScope) return
        const page = await withArkmeReadDeadline(signal => callArkme<RecordingDeliveryPage>('recordings.delivery.page', {
          scope: 'active', toMillis: scanToMillis, limit: PAGE_SIZE, offset, includeLongRecordings: true,
        }, signal), context.controller.signal)
        if (context.controller.signal.aborted || deletingRef.current || requestRef.current !== context || s.wakeScope !== wakeScope) return
        if (pageIndex === 0 && (runDiscoveryPageOnly || startOffset === 0)) discoveryPageSucceeded = true
        const latestLocalOwnerKeys = new Set(
          currentRef.current.flatMap(file => ('importRef' in file && file.ownerTaskKey ? [file.ownerTaskKey] : [])),
        )
        const liveActiveScopeKeys = new Set(
          (liveItemsRef.current ?? []).filter(i => i.pending || i.status === 'paused').map(i => i.taskKey),
        )
        const completedWatchKeys = new Set(
          (liveItemsRef.current ?? []).filter(i => !i.pending && i.status === 'completed').map(i => i.taskKey),
        )
        const completedHistoryKeys = new Set(historyRef.current.map(recordingFileKey))
        const matchedItems: RecordingFile[] = []
        for (const item of withoutDeletedRef.current(page.items)) {
          const key = recordingFileKey(item)
          const target = allPending.get(key)
          if (latestLocalOwnerKeys.has(key) || completedWatchKeys.has(key) || (completedHistoryKeys.has(key) && !liveActiveScopeKeys.has(key))) {
            remaining.delete(key)
            allPending.delete(key)
            continue
          }
          if (target) {
            matchedItems.push(item)
            if (item.startAtMillis === target.item.startAtMillis) {
              remaining.delete(key)
              allPending.delete(key)
              s.reconciledWatchVersions.set(key, target.baseToken)
              s.reconcileBackoff.delete(key)
              if (target.deliveryWake) {
                const prevWake = s.reconciledDeliveryWake.get(key)
                s.reconciledDeliveryWake.set(key, {
                  sseWakeRevision: Math.max(prevWake?.sseWakeRevision ?? 0, target.deliveryWake.sseWakeRevision),
                  fallbackAt: Math.max(prevWake?.fallbackAt ?? 0, target.deliveryWake.fallbackAt),
                })
              }
            }
          } else if (discoverCrossDay && recordingFileMatchesDay(item, dateStamp, 'recorded', dayWindow)) {
            matchedItems.push(item)
          }
        }
        if (matchedItems.length > 0) {
          setCurrent(previous => {
            const merged = withoutDeletedRef.current(mergeRecordingFiles(previous, matchedItems))
            currentRef.current = merged
            return merged
          })
          reportDiscoveredCloudCandidates(matchedItems)
        }
        if (!page.hasMore || page.items.length === 0) { reachedEnd = true; break }
        const nextOffset = page.nextOffset ?? offset + page.items.length
        if (nextOffset <= offset) { reachedEnd = true; break }
        offset = nextOffset
      }
      const wm = s.activeDiscovery
      const discoveryOffsetMatchesMode = discoveryWake !== undefined && (
        discoveryWake.mode === 'deep-step'
          ? startOffset > 0 && startOffset === wm.cursorOffset
          : startOffset === 0
      )
      if (discoveryWake && discoveryPageSucceeded && discoveryOffsetMatchesMode) {
        if (advanceScopeDiscoveryWatermark(wm, {
          mode: discoveryWake.mode,
          wakeRevision: discoveryWake.sseWakeRevision,
          fallbackAt: discoveryWake.fallbackAt,
          usedStartOffset: startOffset,
          usedScanToMillis: scanToMillis,
          reachedEnd,
          nextOffset: offset,
          now: Date.now(),
        })) {
          scheduleNextReconcileTimer(context)
        }
      }
      if (runDiscoveryPageOnly) {
        if (!discoveryOnly && allPending.size > 0) s.pendingActive = true
        return
      }
      if (remaining.size > 0) {
        if (options?.resumeCompleted && options.resumeCompleted.nextOffset > 0) {
          scheduleDeepStepEntries(context, remaining, options.resumeCompleted.nextOffset, options.resumeCompleted.scanToMillis, true)
        } else if (!reachedEnd && offset > startOffset) {
          scheduleDeepStepEntries(context, remaining, offset, scanToMillis)
        } else {
          scheduleReconcileBackoff(context, remaining, options?.resumeCompleted ? { activeChecked: true } : undefined)
        }
      } else if (freshTargets.size > 0 && allPending.size > 0) {
        s.pendingActive = true
      }
    } catch {
      failed = true
      if (s.wakeScope === wakeScope) {
        if (discoveryWake && !discoveryPageSucceeded) {
          recordScopeDiscoveryFailure(s.activeDiscovery, discoveryWake.mode, Date.now(), FILES_RECONCILE_BACKOFF)
          scheduleNextReconcileTimer(context)
        }
        if (runDiscoveryPageOnly) {
          if (!discoveryOnly && allPending.size > 0) s.pendingActive = true
        } else {
          scheduleReconcileBackoff(
            context,
            remaining,
            offset > startOffset ? { resumeOffset: offset, scanToMillis } : undefined,
          )
        }
      }
    } finally {
      s.activeInFlight = false
      if (!context.controller.signal.aborted && requestRef.current === context && shouldDrainScopeAfterRun({
        wm: s.activeDiscovery,
        sseWakeRevision: sseWakeRevisionRef.current,
        failed,
        pending: s.pendingActive,
        runDiscoveryPageOnly,
        discoveryWake,
        scopeChanged: s.wakeScope !== wakeScope,
        now: Date.now(),
      })) {
        s.pendingActive = false
        setReconcileRetryTick(v => v + 1)
      }
    }
  }

  useEffect(() => () => { clearRetryTimer() }, [active, refreshScopeKey, clearRetryTimer])

  // Unified scope reset whenever date, window bounds, or tab visibility change.
  useEffect(() => {
    const s = stateRef.current
    s.wakeScope += 1
    s.reconciledDeliveryWake.clear()
    s.reconciledWatchVersions.clear()
    s.reconcileBackoff.clear()
    s.pendingCompleted = false
    s.pendingActive = false
    const now = Date.now()
    s.activeDiscovery = createScopeDiscoveryWatermark(now)
    s.completedDiscovery = createScopeDiscoveryWatermark(now)
    clearRetryTimer()
  }, [dateStamp, dayWindow?.dateStamp, dayWindow?.endStamp, active, clearRetryTimer])

  // Low-frequency fallback timer on legacy servers (without SSE) to refresh delivery facts
  // (e.g. hardware seal displayEndAt/expectedSources) for unsealed/incomplete active captures.
  const hasUnsealedActiveWatch = useMemo(() => {
    if (!active || !watchActive || realtimeActive || !visibleLiveItems) return false
    const currentByKey = new Map(current.map(file => [recordingFileKey(file), file]))
    return visibleLiveItems.some(item => {
      if (!item.pending || !recordingFileMatchesDay(item, dateStamp, 'recorded', dayWindow)) return false
      const row = currentByKey.get(item.taskKey)
      return !(row && 'delivery' in row && row.delivery?.endReceived === true && row.delivery?.coverage === 'complete')
    })
  }, [active, watchActive, realtimeActive, visibleLiveItems, current, dateStamp, dayWindow])

  useEffect(() => {
    if (!hasUnsealedActiveWatch) return
    const timer = setInterval(() => {
      if (isRecordingForeground()) setReconcileRetryTick(v => v + 1)
    }, UNSEALED_FALLBACK_REFRESH_MS)
    return () => { clearInterval(timer) }
  }, [hasUnsealedActiveWatch])

  useEffect(() => {
    if (!active || !watchActive) return
    const intervalMs = realtimeActive ? CROSS_DAY_DISCOVERY_REALTIME_SAFETY_MS : CROSS_DAY_DISCOVERY_FALLBACK_MS
    const timer = setInterval(() => {
      if (isRecordingForeground()) setReconcileRetryTick(v => v + 1)
    }, intervalMs)
    return () => { clearInterval(timer) }
  }, [active, watchActive, realtimeActive])

  useEffect(() => {
    if (!active || !watchActive) return
    return subscribeRecordingForeground({
      onResume: () => {
        const s = stateRef.current
        if (s.reconcileBackoff.size > 0
          || hasPendingScopeDiscoveryWork(s.activeDiscovery)
          || hasPendingScopeDiscoveryWork(s.completedDiscovery)
          || hasUnsealedActiveWatch) {
          setReconcileRetryTick(v => v + 1)
        }
      },
      onPause: clearRetryTimer,
    })
  }, [active, watchActive, hasUnsealedActiveWatch, clearRetryTimer])

  // Pure read-only delivery/history reconciliation when watch discovers new, updated, or newly
  // finished cross-device recordings, plus per-scope wake/fallback cross-midnight discovery on
  // today's Files tab.
  useEffect(() => {
    if (!active || !watchActive || !isRecordingForeground()) return
    const context = requestRef.current
    if (!context || context.controller.signal.aborted || deletingRef.current) return
    const s = stateRef.current
    const currentByKey = new Map(currentRef.current.map(file => [recordingFileKey(file), file]))
    const localOwnerKeys = new Set(
      currentRef.current.flatMap(file => ('importRef' in file && file.ownerTaskKey ? [file.ownerTaskKey] : [])),
    )
    const historyByKey = new Map(historyRef.current.map(file => [recordingFileKey(file), file]))
    const now = Date.now()
    const crossDayFallbackMs = realtimeActive ? CROSS_DAY_DISCOVERY_REALTIME_SAFETY_MS : CROSS_DAY_DISCOVERY_FALLBACK_MS
    const activeDiscoveryMode = evaluateScopeDiscoveryMode(s.activeDiscovery, {
      wakeRevision: sseWakeRevision, fallbackMs: crossDayFallbackMs, now,
    })
    const completedDiscoveryMode = evaluateScopeDiscoveryMode(s.completedDiscovery, {
      wakeRevision: sseWakeRevision, fallbackMs: crossDayFallbackMs, now,
    })

    const liveTaskKeys = new Set((visibleLiveItems ?? []).map(item => item.taskKey))
    for (const key of s.reconcileBackoff.keys()) { if (!liveTaskKeys.has(key)) s.reconcileBackoff.delete(key) }
    for (const key of s.reconciledWatchVersions.keys()) { if (!liveTaskKeys.has(key)) s.reconciledWatchVersions.delete(key) }
    for (const key of s.reconciledDeliveryWake.keys()) { if (!liveTaskKeys.has(key)) s.reconciledDeliveryWake.delete(key) }

    const missingCompletedTargets = new Map<string, WatchReconcileTarget>()
    const missingActiveTargets = new Map<string, WatchReconcileTarget>()
    for (const item of visibleLiveItems ?? []) {
      if (!recordingFileMatchesDay(item, dateStamp, 'recorded', dayWindow)) continue
      if (localOwnerKeys.has(item.taskKey)) continue
      const inHistory = historyByKey.get(item.taskKey)
      const inCurrent = currentByKey.get(item.taskKey)
      const baseToken = watchDeliveryToken(item)
      const activeScopeItem = item.pending || item.status === 'paused'
      const isUnsealedOrIncompleteActive = item.pending
        && !(inCurrent && 'delivery' in inCurrent && inCurrent.delivery?.endReceived === true && inCurrent.delivery?.coverage === 'complete')
      const itemWake = s.reconciledDeliveryWake.get(item.taskKey)
      const itemSseWakeAdvanced = isUnsealedOrIncompleteActive && sseWakeRevision > (itemWake?.sseWakeRevision ?? 0)
      const itemFallbackDue = isUnsealedOrIncompleteActive
        && !realtimeActive
        && itemWake !== undefined
        && now - itemWake.fallbackAt >= UNSEALED_FALLBACK_REFRESH_MS
      const forceUnsealedRefresh = itemSseWakeAdvanced || itemFallbackDue
      const versionToken = forceUnsealedRefresh
        ? `${baseToken}:wake=${String(sseWakeRevision)}:${itemFallbackDue ? String(itemWake?.fallbackAt ?? 0) : ''}`
        : baseToken
      const reconciledToken = s.reconciledWatchVersions.get(item.taskKey)
      if (!forceUnsealedRefresh && reconciledToken === baseToken) continue
      const backoff = s.reconcileBackoff.get(item.taskKey)
      if (backoff && backoff.token === versionToken && now < backoff.nextAt) continue
      if (!activeScopeItem) {
        const initialHistoryMatches = reconciledToken === undefined
          && Boolean(inHistory && 'delivery' in inHistory && inHistory.delivery !== undefined
            && inHistory.status === item.status
            && inHistory.startAtMillis === item.startAtMillis)
        if (initialHistoryMatches) {
          s.reconciledWatchVersions.set(item.taskKey, baseToken)
          s.reconcileBackoff.delete(item.taskKey)
          continue
        }
        if (context.loading && !context.complete) continue
        missingCompletedTargets.set(item.taskKey, { token: versionToken, baseToken, item })
      } else {
        const initialCurrentMatches = !forceUnsealedRefresh
          && reconciledToken === undefined
          && Boolean(inCurrent && 'delivery' in inCurrent && inCurrent.delivery !== undefined
            && inCurrent.status === item.status
            && inCurrent.startAtMillis === item.startAtMillis)
        if (initialCurrentMatches) {
          s.reconciledWatchVersions.set(item.taskKey, baseToken)
          s.reconcileBackoff.delete(item.taskKey)
          if (isUnsealedOrIncompleteActive && itemWake === undefined) {
            s.reconciledDeliveryWake.set(item.taskKey, { sseWakeRevision, fallbackAt: now })
          }
          continue
        }
        missingActiveTargets.set(item.taskKey, {
          token: versionToken,
          baseToken,
          item,
          ...(isUnsealedOrIncompleteActive ? { deliveryWake: { sseWakeRevision, fallbackAt: now } } : {}),
        })
      }
    }

    const completedWake = completedDiscoveryMode ? { sseWakeRevision, fallbackAt: now, mode: completedDiscoveryMode } : undefined
    if (missingCompletedTargets.size > 0) {
      if (s.completedInFlight) s.pendingCompleted = true
      else {
        s.pendingCompleted = false
        void reconcileCompletedWatchFiles(context, missingCompletedTargets, { discoveryWake: completedWake })
      }
    } else if (completedDiscoveryMode !== undefined && (!context.loading || context.complete)) {
      if (s.completedInFlight) s.pendingCompleted = true
      else {
        s.pendingCompleted = false
        void reconcileCompletedWatchFiles(context, missingCompletedTargets, { discoveryOnly: true, discoveryWake: completedWake })
      }
    }

    const activeWake = activeDiscoveryMode ? { sseWakeRevision, fallbackAt: now, mode: activeDiscoveryMode } : undefined
    if (missingActiveTargets.size > 0) {
      if (s.activeInFlight) s.pendingActive = true
      else {
        s.pendingActive = false
        void reconcileActiveWatchFiles(context, missingActiveTargets, {
          discoverCrossDay: activeDiscoveryMode !== undefined,
          discoveryWake: activeWake,
        })
      }
    } else if (activeDiscoveryMode !== undefined && !context.currentReading) {
      if (s.activeInFlight) s.pendingActive = true
      else {
        s.pendingActive = false
        void reconcileActiveWatchFiles(context, missingActiveTargets, {
          discoveryOnly: true,
          discoveryWake: activeWake,
        })
      }
    }
    scheduleNextReconcileTimer(context)
  }, [active, watchActive, visibleLiveItems, sseWakeRevision, realtimeActive, loading, currentLoading, reconcileRetryTick, dateStamp, dayWindow?.dateStamp, dayWindow?.endStamp])

  return { onLocalFileDeleted }
}
