import { recordingBatchOffset } from '../../recording-time.js'
import { RecordingUtcOffsetChoice } from './RecordingUtcOffsetChoice.js'
import { RecordingSnapshotDialog } from './RecordingSnapshotDialog.js'
import { FileOriginChip } from './RecordingOriginBadge.js'
import type { RecordingOriginVisual } from './recording-origin-presentation.js'
import type { ArkmeRecordingWindow } from '../../types.js'
import { useArkmeDisplayTimeZone, useArkmeEffectiveTimeZone } from '../display-time-zone.js'
import { recordingDisplayName } from './recording-display-name.js'
import { useRecordingComparisonAvailability } from './useRecordingComparisonAvailability.js'
import { RecordingStrategyComparison } from './RecordingStrategyComparison.js'
import { RecordingFileStorageLabel, recordingMegabytesLabel, useRecordingFileStorage } from './recording-file-storage.js'
import { useEffect, useLayoutEffect, useMemo, useRef, useState, type CSSProperties } from 'react'
import { createPortal } from 'react-dom'
import { DotsThree } from '@phosphor-icons/react/dist/icons/DotsThree'
import { callArkme } from '../api.js'
import { tr, arkmeIntlLocale } from '../locale.js'
import { ArkmeLocalDateTimeInput, parseArkmeLocalDateTime } from '../ArkmeLocalDateTimeInput.js'
import { arkmeTheme as theme } from '../arkme-theme.js'
import { withArkmeReadDeadline } from '../read-deadline.js'
import type { PublicRecordingImportCurrentSnapshot, PublicRecordingImportHistoryPage } from '../../recording-import-shared.js'
import type { RecordingDeliveryPage } from '../../recording-delivery.js'
import type { RecordingWatchItem } from '../../recording-watch.js'
import type { RecordingWatchDiscoveredCandidate } from './useRecordingWatch.js'
import { useRecordingFilesWatchReconcile, watchDeliveryToken } from './useRecordingFilesWatchReconcile.js'
import { recordingImportStartTimeError, recordingImportLocalInputValue } from './ArkmeRecordingImportDialog.js'
import {
  formatRecordingFileTimeRange,
  mergeLiveRecordingFiles,
  recordingFileDisplayEnd,
  recordingFileDurationLabel,
  recordingFileExpectedBytes,
  recordingFileIsSubdued,
  recordingFileUsesTimeRangeTitle,
  mergeRecordingFiles,
  recordingFileDayBounds,
  recordingFileKey,
  recordingFileMatchesDay,
  recordingFileStatusLabel,
  recordingTaskStatusLabel,
  type RecordingFile,
} from './recording-day-files.js'

export interface RecordingFilesCount {
  dateStamp: number
  count: number
  complete: boolean
  loading: boolean
}

interface Props {
  mediaPath?: string
  accountKey: string | undefined
  dateStamp: number
  dayWindow?: ArkmeRecordingWindow | undefined
  refreshRevision: number
  active: boolean
  liveItems?: readonly RecordingWatchItem[] | undefined
  removedTaskKeys?: ReadonlySet<string> | undefined
  watchActive?: boolean | undefined
  sseWakeRevision?: number | undefined
  realtimeActive?: boolean | undefined
  /** When true (e.g. empty day automatically recovered by cross-device watch), initial
   * active cloud reads use pure read-only `recordings.delivery.page` instead of
   * `recordings.import.list`, never triggering local upload resume side effects. */
  readOnlyMount?: boolean | undefined
  playableSessionKeys?: ReadonlySet<string> | undefined
  onPlaySession?(sessionKey: string, startAtMillis: number): void
  selectedOriginKeys?: readonly string[] | null
  originVisualsByKey?: ReadonlyMap<string, RecordingOriginVisual>
  onResetOriginFilter?(): void
  onChanged(edited?: { taskKey: string; sessionRef: string }): void
  onCountChange?(value: RecordingFilesCount): void
  onCloudRefsChange?(refs: ReadonlyMap<string, string>): void
  onDiscoveredCloudRefs?(refs: ReadonlyMap<string, RecordingWatchDiscoveredCandidate>): void
}
type Action = { kind: 'delete' | 'start' | 'ownership'; file: RecordingFile; timeZone: string; offsetMinutes?: number }
interface FileRead {
  version: string
  complete: boolean
  completedAt: number
  controller: AbortController
  toMillis: number
  offset: number
  loading: boolean
  resume: boolean
  currentReading: boolean
  resumeCurrent: boolean
  readOnlyCurrent: boolean
  historyRevision: number
  currentRevision: number
  hasCurrentSnapshot: boolean
  pendingRescan: boolean
  settledHoldKeys: Set<string>
  multiPageHeldKeys: Set<string>
  activeScanHeldKeys: Set<string>
  items: RecordingFile[]
  seen: Set<string>
}
const control: CSSProperties = { minHeight: 32, padding: '5px 10px', border: `1px solid ${theme.border}`, borderRadius: 7, background: theme.base, color: theme.text, font: 'inherit', fontSize: 12 }
const button: CSSProperties = { ...control, cursor: 'pointer' }
const note: CSSProperties = { color: theme.secondary, fontSize: 12, lineHeight: '20px' }
const PAGE_SIZE = 50
const COMPLETED_SCAN_TTL = 60_000

function instant(value: number | null, showDate = true, timeZone?: string, includeSeconds = false) {
  return value !== null && value > 0 ? new Date(value).toLocaleString(arkmeIntlLocale(), { ...(showDate ? { month: '2-digit', day: '2-digit' } as const : {}), hour: '2-digit', minute: '2-digit', ...(includeSeconds ? { second: '2-digit' } as const : {}), hourCycle: 'h23', timeZone }) : '—'
}
function size(value: number | null) { return value === null ? '—' : value === 0 ? '0 B' : recordingMegabytesLabel(value) }

/** Account-key remount isolates file actions and late responses across login changes. */
export function ArkmeRecordingFiles(props: Props) {
  return props.accountKey ? <RecordingFiles key={props.accountKey} {...props} /> : <p style={note}>{tr('登录后查看音频文件')}</p>
}

function RecordingFiles({ accountKey, mediaPath, dateStamp, dayWindow, active, refreshRevision, liveItems, removedTaskKeys, watchActive = false, sseWakeRevision = 0, realtimeActive = false, readOnlyMount = false, playableSessionKeys, onPlaySession, selectedOriginKeys = null, originVisualsByKey, onResetOriginFilter, onChanged, onCountChange, onCloudRefsChange, onDiscoveredCloudRefs }: Props) {
  const timeZone = useArkmeDisplayTimeZone()
  const effectiveTimeZone = useArkmeEffectiveTimeZone()
  const [comparison, setComparison] = useState<{sessionRef: string; fileName: string}>()
  const [current, setCurrent] = useState<RecordingFile[]>([])
  const currentRef = useRef<RecordingFile[]>(current)
  currentRef.current = current
  const [history, setHistory] = useState<RecordingFile[]>([])
  const historyRef = useRef<RecordingFile[]>(history)
  historyRef.current = history
  const liveItemsRef = useRef(liveItems)
  liveItemsRef.current = liveItems
  const readOnlyMountRef = useRef(readOnlyMount)
  readOnlyMountRef.current = readOnlyMount
  const localMutatedWatchBaselineRef = useRef(new Map<string, {
    baselineToken: string
    kind: 'start' | 'ownership'
    expectedStartAtMillis?: number
    expectedOwnership?: 'self' | 'other'
  }>())
  const [localMutatedRevision, setLocalMutatedRevision] = useState(0)
  const removedOnDateStampRef = useRef<number | null>(null)
  const [currentWarning, setCurrentWarning] = useState('')
  const [currentReadFailed, setCurrentReadFailed] = useState(false)
  const [historyError, setHistoryError] = useState('')
  const [loading, setLoading] = useState(false)
  const [currentLoading, setCurrentLoading] = useState(true)
  const [hasMore, setHasMore] = useState(true)
  const [revision, setRevision] = useState(0)
  const [action, setAction] = useState<Action>()
  const [busy, setBusy] = useState(false)
  const [mutationError, setMutationError] = useState('')
  const [notice, setNotice] = useState('')
  const [start, setStart] = useState('')
  const [ownership, setOwnership] = useState<'self' | 'other'>('self')
  const snapshotTrigger = useRef<HTMLButtonElement>()
  const [snapshotFile, setSnapshotFile] = useState<RecordingFile>()
  const [menu, setMenu] = useState<{ file: RecordingFile; anchor: HTMLButtonElement; left: number; top: number }>()
  const menuRef = useRef<HTMLDivElement>(null)
  const request = useRef<FileRead>()
  const deleted = useRef(new Set<string>())
  const [deletedRevision, setDeletedRevision] = useState(0)
  const deleting = useRef(false)
  const section = useRef<HTMLElement>(null)
  const restorePosition = useRef<{ scroll: { element: HTMLElement; top: number; left: number }[]; focus: HTMLButtonElement | undefined }>()
  const mutation = useRef<AbortController>()
  const dialog = useRef<HTMLDialogElement>(null)
  // Local explicit deletions remove the item globally; watch-reported removals from today
  // are scoped strictly to today's view (so cross-day moves never poison target dates).
  const withoutDeleted = (items: readonly RecordingFile[]) => items.filter(file => !deleted.current.has(recordingFileKey(file)))

  useLayoutEffect(() => {
    const saved = restorePosition.current
    if (!saved) return
    restorePosition.current = undefined
    if (saved.focus?.isConnected) saved.focus.focus({ preventScroll: true })
    for (const { element, top, left } of saved.scroll) {
      element.scrollTop = top; element.scrollLeft = left
    }
  })

  const scheduleHistoryRescan = (context: FileRead) => {
    context.pendingRescan = true
    context.complete = false
    context.historyRevision += 1
    if (context.loading || deleting.current) {
      context.resume = true
      return
    }
    void loadHistory(context)
  }

  const evictCompletedFromCurrent = (completedKeys: ReadonlySet<string>) => {
    if (completedKeys.size === 0) return
    // Keep local upload jobs (`importRef`) and rows whose latest watch status genuinely
    // belongs in `active` scope (`pending` or `paused`); evict stale receiving/uploading cloud
    // rows for ANY aggregated completed-scope outcome (completed, partial, failed, incomplete).
    const liveActiveScopeKeys = new Set(
      (liveItemsRef.current ?? []).filter(i => i.pending || i.status === 'paused').map(i => i.taskKey),
    )
    const filtered = currentRef.current.filter(file =>
      'importRef' in file || !completedKeys.has(recordingFileKey(file)) || liveActiveScopeKeys.has(recordingFileKey(file)),
    )
    if (filtered.length !== currentRef.current.length) {
      currentRef.current = filtered
      setCurrent(filtered)
    }
  }

  /** Pure read-only active cloud list used when Files tab recovers from an empty day via watch. */
  const loadActiveCloudDelivery = async (context: FileRead, backgroundPoll = false) => {
    if (context.currentReading || context.controller.signal.aborted) return
    if (deleting.current) { context.resumeCurrent = true; return }
    context.currentReading = true
    if (!backgroundPoll) setCurrentLoading(true)
    const items: RecordingFile[] = []
    let offset = 0
    const toMillis = Date.now()
    let settledCloudExited = false
    try {
      while (!context.controller.signal.aborted) {
        const readRevision = context.currentRevision
        const page = await withArkmeReadDeadline(signal => callArkme<RecordingDeliveryPage>('recordings.delivery.page', {
          scope: 'active', toMillis, limit: PAGE_SIZE, offset, includeLongRecordings: true,
        }, signal), context.controller.signal)
        if (context.controller.signal.aborted) return
        if (deleting.current || readRevision !== context.currentRevision) { context.resumeCurrent = true; return }
        items.push(...page.items)
        const previousCloudKeys = new Set(currentRef.current.filter(file => !('importRef' in file)).map(recordingFileKey))
        const completedWatchKeys = new Set((liveItemsRef.current ?? []).filter(i => !i.pending && i.status === 'completed').map(i => i.taskKey))
        const filtered = withoutDeleted(items).filter(file => !completedWatchKeys.has(recordingFileKey(file)))
        const nextCurrent = mergeRecordingFiles(currentRef.current.filter(file => 'importRef' in file), filtered)
        if (!page.hasMore && context.hasCurrentSnapshot) {
          const nextCloudKeys = new Set(filtered.map(recordingFileKey))
          for (const key of previousCloudKeys) {
            if (!nextCloudKeys.has(key) && !deleted.current.has(key)) {
              settledCloudExited = true
              break
            }
          }
        }
        currentRef.current = nextCurrent
        setCurrent(nextCurrent)
        if (!page.hasMore || page.items.length === 0) {
          setCurrentReadFailed(false)
          setCurrentWarning('')
          context.hasCurrentSnapshot = true
          break
        }
        const nextOffset = page.nextOffset ?? offset + page.items.length
        if (nextOffset <= offset) break
        offset = nextOffset
      }
      if (settledCloudExited && !context.controller.signal.aborted && request.current === context) {
        scheduleHistoryRescan(context)
      }
    } catch (error) {
      if (!context.controller.signal.aborted) {
        setCurrentReadFailed(true)
        setCurrentWarning(error instanceof Error ? error.message : tr('未完成文件加载失败，请重试'))
      }
    } finally {
      context.currentReading = false
      if (!context.controller.signal.aborted) {
        setCurrentLoading(false)
        if (context.resumeCurrent && !deleting.current) { context.resumeCurrent = false; void reloadCurrent(context) }
      }
    }
  }

  /** Unified active-list loader honoring read-only empty-day recovery across mount, polling, delete, and retries. */
  const reloadCurrent = (context: FileRead, backgroundPoll = false) => (
    context.readOnlyCurrent ? loadActiveCloudDelivery(context, backgroundPoll) : loadCurrent(context, backgroundPoll)
  )

  const loadHistory = async (context: NonNullable<typeof request.current>) => {
    if (context.loading || context.controller.signal.aborted) return
    if (deleting.current) { context.resume = true; return }
    if (context.pendingRescan) {
      context.pendingRescan = false
      context.toMillis = Date.now()
      context.offset = 0
      context.items = []
      context.seen = new Set()
      context.complete = false
      context.activeScanHeldKeys = new Set(context.settledHoldKeys)
    } else if (context.offset === 0) {
      context.activeScanHeldKeys = new Set(context.settledHoldKeys)
    }
    context.loading = true; setLoading(true); setHistoryError('')
    try {
      while (!context.controller.signal.aborted) {
        const readRevision = context.historyRevision
        const page = await withArkmeReadDeadline(signal => callArkme<PublicRecordingImportHistoryPage>('recordings.import.history', {
          toMillis: context.toMillis, limit: PAGE_SIZE, offset: context.offset, includeLongRecordings: true,
        }, signal), context.controller.signal)
        if (context.controller.signal.aborted) return
        // A deletion or newly settled active task can shift offset pagination while this page is in flight.
        // Discard that page and resume/rescan cleanly from the adjusted cursor.
        if (deleting.current || readRevision !== context.historyRevision || context.pendingRescan) { context.resume = true; return }
        if (page.hasMore && !(page.nextOffset !== undefined && page.nextOffset > context.offset) && !page.items.some(file => !context.seen.has(recordingFileKey(file)))) throw new Error(tr('文件列表未能继续加载，请重试'))
        context.offset = page.nextOffset ?? context.offset + page.items.length
        const pageItems = withoutDeleted(page.items)
        context.items = mergeRecordingFiles(context.items, pageItems)
        for (const file of pageItems) context.seen.add(recordingFileKey(file))
        const snapshotItems = context.items
        // Keep the loaded tail during a background refresh. Replace the whole
        // snapshot only when the server confirms the scan is complete.
        setHistory(previous => {
          const next = withoutDeleted(page.hasMore ? mergeRecordingFiles(previous, pageItems) : snapshotItems)
          historyRef.current = next
          return next
        })
        if (pageItems.length > 0 && watchActive) {
          evictCompletedFromCurrent(new Set(pageItems.map(recordingFileKey)))
        }
        context.complete = !page.hasMore
        if (context.complete) context.completedAt = Date.now()
        setHasMore(page.hasMore)
        if (!page.hasMore) {
          if (context.activeScanHeldKeys.size > 0 && request.current === context) {
            const releasedKeys = context.activeScanHeldKeys
            context.activeScanHeldKeys = new Set()
            // Only drop held rows confirmed present in completed history (or not absent due to
            // a multi-page active offset shift). Unconfirmed multi-page rows stay visible for re-check.
            const dropKeys = new Set<string>()
            for (const key of releasedKeys) {
              if (context.seen.has(key) || !context.multiPageHeldKeys.has(key)) {
                context.settledHoldKeys.delete(key)
                context.multiPageHeldKeys.delete(key)
                dropKeys.add(key)
              }
            }
            if (dropKeys.size > 0) {
              const reconciled = currentRef.current.filter(file => !dropKeys.has(recordingFileKey(file)))
              currentRef.current = reconciled
              setCurrent(reconciled)
            }
          }
          break
        }
      }
    } catch (error) {
      if (!context.controller.signal.aborted) setHistoryError(error instanceof Error ? error.message : tr('音频文件加载失败'))
    } finally {
      context.loading = false
      if (!context.controller.signal.aborted) {
        setLoading(false)
        if (context.resume && !deleting.current) { context.resume = false; void loadHistory(context) }
      }
    }
  }

  const loadCurrent = async (context: FileRead, backgroundPoll = false) => {
    if (context.currentReading || context.controller.signal.aborted) return
    if (deleting.current) { context.resumeCurrent = true; return }
    context.currentReading = true
    if (!backgroundPoll) setCurrentLoading(true)
    const items: RecordingFile[] = []
    let offset = 0
    let spannedMultiplePages = false
    const toMillis = Date.now()
    let newlySettledKeys: string[] = []
    try {
      while (!context.controller.signal.aborted) {
        if (offset > 0) spannedMultiplePages = true
        const readRevision = context.currentRevision
        const snapshot = await withArkmeReadDeadline(signal => callArkme<PublicRecordingImportCurrentSnapshot>('recordings.import.list', {
          toMillis, limit: PAGE_SIZE, offset, includeLongRecordings: true,
        }, signal), context.controller.signal)
        if (context.controller.signal.aborted) return
        if (deleting.current || readRevision !== context.currentRevision) { context.resumeCurrent = true; return }
        items.push(...snapshot.items)
        const previousSnapshot = currentRef.current
        let nextCurrent = withoutDeleted(mergeRecordingFiles(
          snapshot.owner.state === 'unavailable' || snapshot.owner.hasMore ? previousSnapshot : [], items,
        ))
        if (snapshot.owner.state !== 'unavailable' && !snapshot.owner.hasMore) {
          const nextKeys = new Set(nextCurrent.map(recordingFileKey))
          // Any key reappearing in the live active list cancels any stale release eligibility.
          for (const key of nextKeys) {
            context.settledHoldKeys.delete(key)
            context.multiPageHeldKeys.delete(key)
            context.activeScanHeldKeys.delete(key)
          }
          const heldRows: RecordingFile[] = []
          for (const file of previousSnapshot) {
            const key = recordingFileKey(file)
            if (nextKeys.has(key) || deleted.current.has(key)) continue
            if (context.settledHoldKeys.has(key)) {
              if (!spannedMultiplePages && context.multiPageHeldKeys.delete(key)) {
                newlySettledKeys.push(key)
              }
              heldRows.push(file)
            } else if (context.hasCurrentSnapshot) {
              // Account-wide exit detection after any complete snapshot (including delete-resumed reads):
              // reconcile completed history even if the settled task belongs to another date.
              heldRows.push(file)
              newlySettledKeys.push(key)
              if (spannedMultiplePages) context.multiPageHeldKeys.add(key)
            }
          }
          if (newlySettledKeys.length > 0) {
            for (const key of newlySettledKeys) context.settledHoldKeys.add(key)
          }
          if (heldRows.length > 0) {
            nextCurrent = mergeRecordingFiles(heldRows, nextCurrent)
          }
        }
        currentRef.current = nextCurrent
        setCurrent(nextCurrent)
        if (snapshot.owner.state === 'unavailable') throw new Error(tr('部分未完成文件暂未同步，请重试'))
        if (!snapshot.owner.hasMore) {
          // Older plugin hosts do not expose active-task pagination metadata.
          if (snapshot.owner.hasMore === undefined && snapshot.items.length >= 20) {
            throw new Error(tr('未完成文件较多，当前仅显示最近任务'))
          }
          setCurrentReadFailed(false)
          setCurrentWarning('')
          context.hasCurrentSnapshot = true
          break
        }
        const next = snapshot.owner.nextOffset
        if (!Number.isSafeInteger(next) || next! <= offset) throw new Error(tr('文件列表未能继续加载，请重试'))
        offset = next!
      }
      if (newlySettledKeys.length > 0 && !context.controller.signal.aborted && request.current === context) {
        // Reconcile completed history serially without calling onChanged() (never stops playback).
        scheduleHistoryRescan(context)
      }
    } catch (error) {
      if (!context.controller.signal.aborted) {
        setCurrentReadFailed(true)
        setCurrentWarning(error instanceof Error ? error.message : tr('未完成文件加载失败，请重试'))
      }
    } finally {
      context.currentReading = false
      if (!context.controller.signal.aborted) {
        setCurrentLoading(false)
        if (context.resumeCurrent && !deleting.current) { context.resumeCurrent = false; void reloadCurrent(context) }
      }
    }
  }

  useEffect(() => {
    if (!active) return
    const version = `${revision}:${refreshRevision}`
    const cached = request.current
    // Active tasks can move into completed history while this tab is hidden.
    const previous = cached?.version === version && (!cached.complete || (current.length === 0 && Date.now() - cached.completedAt < COMPLETED_SCAN_TTL)) ? cached : undefined
    const context: FileRead = {
      version, complete: previous?.complete ?? false, completedAt: previous?.completedAt ?? 0,
      controller: new AbortController(), toMillis: previous?.toMillis ?? Date.now(),
      offset: previous?.offset ?? 0, items: previous?.items ?? [], seen: new Set(previous?.seen),
      loading: false, resume: false, currentReading: false, resumeCurrent: false,
      readOnlyCurrent: readOnlyMountRef.current,
      historyRevision: previous?.historyRevision ?? 0,
      currentRevision: previous?.currentRevision ?? 0,
      hasCurrentSnapshot: previous?.hasCurrentSnapshot ?? false,
      pendingRescan: previous?.pendingRescan ?? false,
      settledHoldKeys: new Set(previous?.settledHoldKeys),
      multiPageHeldKeys: new Set(previous?.multiPageHeldKeys),
      activeScanHeldKeys: new Set(previous?.activeScanHeldKeys),
    }
    request.current = context
    setCurrentWarning(''); setCurrentReadFailed(false); setCurrentLoading(true); setHasMore(!context.complete)
    void reloadCurrent(context)
    if (!context.complete || context.pendingRescan) void loadHistory(context)
    else setLoading(false)
    return () => {
      context.controller.abort()
    }
  }, [active, revision, refreshRevision])
  useEffect(() => { if (!active) { setMenu(undefined); if (!busy) setAction(undefined) } }, [active, busy])
  useEffect(() => () => {
    mutation.current?.abort()
  }, [])
  useEffect(() => {
    setMenu(undefined)
    if (!busy) { setAction(undefined); setMutationError('') }
    localMutatedWatchBaselineRef.current.clear()
    // If watch saw removals/day-moves on another date, refresh read-only history & active
    // cloud delivery upon switching dates so a moved recording appears on its target day.
    const context = request.current
    if (active && removedOnDateStampRef.current !== null && removedOnDateStampRef.current !== dateStamp && context && !context.controller.signal.aborted && !deleting.current) {
      removedOnDateStampRef.current = null
      if (!currentRef.current.some(file => 'importRef' in file)) {
        context.readOnlyCurrent = true
      }
      scheduleHistoryRescan(context)
      if (!context.currentReading) void loadActiveCloudDelivery(context)
    }
  }, [dateStamp, dayWindow?.dateStamp, dayWindow?.endStamp, active])
  useEffect(() => {
    if (!action) return
    dialog.current?.showModal()
  }, [action])
  useEffect(() => {
    if (!menu) return
    menuRef.current?.querySelector('button')?.focus()
    const close = () => setMenu(undefined)
    const outside = (event: PointerEvent) => {
      if (event.target instanceof Node && !menuRef.current?.contains(event.target) && !menu.anchor.contains(event.target)) close()
    }
    const keydown = (event: KeyboardEvent) => { if (event.key === 'Escape') { close(); menu.anchor.focus() } }
    document.addEventListener('pointerdown', outside)
    document.addEventListener('scroll', close, true)
    document.addEventListener('keydown', keydown)
    window.addEventListener('resize', close)
    return () => {
      document.removeEventListener('pointerdown', outside)
      document.removeEventListener('scroll', close, true)
      document.removeEventListener('keydown', keydown)
      window.removeEventListener('resize', close)
    }
  }, [menu])
  // A refresh scans paginated history, so do not repeat it on a timer.
  // External updates keep existing rows visible. Local deletion only removes
  // its confirmed row and lets the calendar refresh independently.
  const nonDeletedLiveItems = useMemo(
    () => (liveItems && liveItems.length > 0 ? liveItems.filter(item => !deleted.current.has(recordingFileKey(item))) : undefined),
    [liveItems, deletedRevision],
  )
  // Always keep stable sessionKey/playability from non-deleted live items even while a stale
  // pre-edit watch snapshot is suppressed from overwriting freshly edited start_at/ownership.
  const watchSessionKeyByTaskKey = useMemo(() => {
    const map = new Map<string, string>()
    if (nonDeletedLiveItems) {
      for (const item of nonDeletedLiveItems) {
        if (item.sessionKey) map.set(item.taskKey, item.sessionKey)
      }
    }
    return map
  }, [nonDeletedLiveItems])
  const visibleLiveItems = useMemo(() => {
    if (!nonDeletedLiveItems || nonDeletedLiveItems.length === 0) return undefined
    const mutatedBaselines = localMutatedWatchBaselineRef.current
    if (mutatedBaselines.size > 0) {
      const liveByKey = new Map(nonDeletedLiveItems.map(item => [item.taskKey, item]))
      for (const [key, entry] of [...mutatedBaselines.entries()]) {
        const latest = liveByKey.get(key)
        const matchesExpected = latest !== undefined && (
          (entry.kind === 'ownership' && latest.ownership === entry.expectedOwnership)
          || (entry.kind === 'start' && latest.startAtMillis === entry.expectedStartAtMillis)
        )
        if (!latest || watchDeliveryToken(latest) !== entry.baselineToken || matchesExpected) {
          mutatedBaselines.delete(key)
        }
      }
    }
    return nonDeletedLiveItems.filter(item => {
      const key = recordingFileKey(item)
      const entry = mutatedBaselines.get(key)
      // Prevent a stale pre-edit watch snapshot captured BEFORE the edit request from overwriting
      // freshly re-fetched history/current facts (or flashing back a day-moved row).
      if (entry && entry.baselineToken === watchDeliveryToken(item)) return false
      return true
    })
  }, [nonDeletedLiveItems, localMutatedRevision])
  const files = useMemo(() => mergeLiveRecordingFiles(mergeRecordingFiles(history, current), visibleLiveItems)
    .filter(file => {
      const key = recordingFileKey(file)
      if (deleted.current.has(key)) return false
      if (watchActive && removedTaskKeys && removedTaskKeys.size > 0 && !('importRef' in file) && removedTaskKeys.has(key)) {
        return false
      }
      return recordingFileMatchesDay(file, dateStamp, 'recorded', dayWindow)
    })
    .sort((a, b) => a.startAtMillis - b.startAtMillis || recordingFileKey(a).localeCompare(recordingFileKey(b))), [history, current, visibleLiveItems, deletedRevision, watchActive, removedTaskKeys, dateStamp, dayWindow])
  const activeMenuFile = useMemo(
    () => (menu ? files.find(file => recordingFileKey(file) === recordingFileKey(menu.file)) ?? menu.file : undefined),
    [menu, files],
  )
  const comparisonSession = activeMenuFile && 'sessionRef' in activeMenuFile ? activeMenuFile.sessionRef : undefined
  const comparisonAvailability = useRecordingComparisonAvailability(dateStamp, active && !!comparisonSession, refreshRevision, comparisonSession)
  useEffect(() => {
    if (!onCloudRefsChange) return
    const refs = new Map<string, string>()
    for (const file of files) {
      if (!('importRef' in file) && file.sessionRef) {
        refs.set(recordingFileKey(file), file.sessionRef)
      }
    }
    onCloudRefsChange(refs)
  }, [files, onCloudRefsChange])
  const selectedOriginSet = useMemo(() => (
    selectedOriginKeys && selectedOriginKeys.length > 0 ? new Set(selectedOriginKeys) : null
  ), [selectedOriginKeys])
  const displayedFiles = useMemo(() => {
    if (!selectedOriginSet) return files
    return files.filter(file => {
      const originKey = 'origin' in file ? file.origin?.originKey : undefined
      // Exempt newly uploaded/processing files whose origin hasn't appeared in the day's legend yet.
      return originKey === undefined
        || (originVisualsByKey !== undefined && !originVisualsByKey.has(originKey))
        || selectedOriginSet.has(originKey)
    })
  }, [files, selectedOriginSet, originVisualsByKey])
  const hiddenByOriginCount = files.length - displayedFiles.length
  const hasLiveVisibleTasks = useMemo(() => {
    const currentKeys = new Set(current.map(recordingFileKey))
    const heldKeys = request.current?.settledHoldKeys
    const multiPageKeys = request.current?.multiPageHeldKeys
    return displayedFiles.some(file => {
      // When shared watch is active on today, cross-device owner tasks are tracked by watch;
      // only unresolved local upload jobs still need local import polling.
      if (watchActive && !('importRef' in file)) return false
      const key = recordingFileKey(file)
      return currentKeys.has(key)
        && (!heldKeys?.has(key) || multiPageKeys?.has(key) === true)
        && !['completed', 'failed', 'cancelled', 'incomplete', 'paused'].includes(file.status)
    })
  }, [displayedFiles, current, watchActive])
  useEffect(() => {
    if (!active || !hasLiveVisibleTasks) return
    const timer = setInterval(() => {
      const ctx = request.current
      if (ctx && !ctx.controller.signal.aborted && !ctx.currentReading && !deleting.current) {
        void reloadCurrent(ctx, true)
      }
    }, 3_000)
    return () => { clearInterval(timer) }
  }, [active, hasLiveVisibleTasks])
  // Watch-confirmed removals/day-moves from today hide the row strictly on today's view
  // (closing any open menu/action for it) and arm a read-only cross-date rescan if the user
  // switches to another date, so recordings moved to yesterday remain discoverable there.
  useEffect(() => {
    if (!watchActive || !removedTaskKeys || removedTaskKeys.size === 0) return
    removedOnDateStampRef.current = dateStamp
    setMenu(prev => (prev && !('importRef' in prev.file) && removedTaskKeys.has(recordingFileKey(prev.file)) ? undefined : prev))
    if (!busy) {
      setAction(prev => (prev && !('importRef' in prev.file) && removedTaskKeys.has(recordingFileKey(prev.file)) ? undefined : prev))
    }
  }, [watchActive, removedTaskKeys, dateStamp, busy])

  const watchReconcile = useRecordingFilesWatchReconcile({
    active,
    watchActive,
    refreshScopeKey: `${revision}:${refreshRevision}`,
    dateStamp,
    dayWindow,
    sseWakeRevision,
    realtimeActive,
    loading,
    currentLoading,
    current,
    visibleLiveItems,
    requestRef: request,
    currentRef,
    historyRef,
    liveItemsRef,
    deletedRef: deleted,
    deletingRef: deleting,
    setCurrent,
    setHistory,
    withoutDeleted,
    evictCompletedFromCurrent,
    onDiscoveredCloudRefs,
  })
  const openAction = (file: RecordingFile, kind: Action['kind']) => {
    setMenu(undefined)
    setStart(recordingImportLocalInputValue(new Date(file.startAtMillis), effectiveTimeZone))
    setOwnership(file.ownership); setMutationError(''); setNotice(''); setAction({ file, kind, timeZone: effectiveTimeZone, offsetMinutes: recordingBatchOffset(file.startAtMillis, effectiveTimeZone) / 60_000 })
  }
  const mutate = async () => {
    if (!action || busy) return
    const latestFile = files.find(candidate => recordingFileKey(candidate) === recordingFileKey(action.file)) ?? action.file
    const { kind } = action
    const file = latestFile
    const startAtMillis = parseArkmeLocalDateTime(start, action.timeZone, action.offsetMinutes)
    if (kind === 'start') {
      const error = recordingImportStartTimeError(startAtMillis)
      if (error) { setMutationError(tr(error)); return }
    }
    const controller = new AbortController(); mutation.current = controller
    // Capture the pre-edit watch snapshot BEFORE dispatching the mutation RPC so an SSE wake
    // arriving ahead of the HTTP response can never be misclassified as a stale pre-edit snapshot.
    const preEditLive = kind !== 'delete' && !('importRef' in file)
      ? liveItemsRef.current?.find(item => item.taskKey === recordingFileKey(file))
      : undefined
    const preEditWatchToken = preEditLive ? watchDeliveryToken(preEditLive) : undefined
    if (kind === 'delete') {
      deleting.current = true
      if (request.current) {
        request.current.historyRevision += 1
        request.current.currentRevision += 1
        request.current.resume ||= request.current.loading
      }
    }
    setBusy(true); setMutationError('')
    try {
      if ('importRef' in file) {
        if (kind !== 'delete') return
        await callArkme('recordings.import.cancel', { importRef: file.importRef, expectedRevision: file.revision }, controller.signal)
      } else if (kind === 'delete') {
        await callArkme('recordings.import.session.delete', { sessionRef: file.sessionRef }, controller.signal)
      } else if (kind === 'start') {
        await callArkme('recordings.import.session.update-start', { sessionRef: file.sessionRef, startAtMillis, timeZone: action.timeZone }, controller.signal)
      } else {
        await callArkme('recordings.import.session.update-ownership', { sessionRef: file.sessionRef, ownership }, controller.signal)
      }
      if (controller.signal.aborted) return
      if (kind === 'delete') {
        const key = recordingFileKey(file)
        const rows = [...(section.current?.querySelectorAll<HTMLElement>('[data-recording-file-key]') ?? [])]
        const index = rows.findIndex(row => row.dataset.recordingFileKey === key)
        const focus = index < 0 ? undefined : (rows[index + 1] ?? rows[index - 1])?.querySelector<HTMLButtonElement>('button[aria-haspopup="menu"]') ?? undefined
        const scroll: { element: HTMLElement; top: number; left: number }[] = []
        for (let element = section.current?.parentElement; element; element = element.parentElement) {
          if (element.scrollTop || element.scrollLeft) scroll.push({ element, top: element.scrollTop, left: element.scrollLeft })
        }
        restorePosition.current = { scroll, focus }
        deleted.current.add(key)
        watchReconcile.onLocalFileDeleted(key)
        setDeletedRevision(value => value + 1)
        const context = request.current
        if (context) {
          context.historyRevision += 1
          context.currentRevision += 1
          context.settledHoldKeys.delete(key)
          context.multiPageHeldKeys.delete(key)
          context.activeScanHeldKeys.delete(key)
          if (context.seen.delete(key)) context.offset = Math.max(0, context.offset - 1)
          context.items = withoutDeleted(context.items)
        }
        setCurrent(withoutDeleted); setHistory(withoutDeleted)
      } else {
        if (!('importRef' in file) && preEditWatchToken !== undefined) {
          const key = recordingFileKey(file)
          const latestLive = liveItemsRef.current?.find(item => item.taskKey === key)
          const alreadyUpdated = latestLive !== undefined && (
            watchDeliveryToken(latestLive) !== preEditWatchToken
            || (kind === 'ownership' && latestLive.ownership === ownership)
            || (kind === 'start' && latestLive.startAtMillis === startAtMillis)
          )
          if (!alreadyUpdated) {
            localMutatedWatchBaselineRef.current.set(key, {
              baselineToken: preEditWatchToken,
              kind,
              ...(kind === 'start' ? { expectedStartAtMillis: startAtMillis } : { expectedOwnership: ownership }),
            })
            setLocalMutatedRevision(value => value + 1)
          }
        }
        setRevision(value => value + 1)
      }
      setAction(undefined); setNotice(tr(kind === 'delete' ? '文件已删除' : '文件信息已更新'))
      onChanged(kind !== 'delete' && !('importRef' in file) && file.sessionRef
        ? { taskKey: recordingFileKey(file), sessionRef: file.sessionRef }
        : undefined)
    } catch (error) {
      if (!controller.signal.aborted) setMutationError(error instanceof Error ? error.message : tr('文件操作失败，请重试'))
    } finally {
      if (!controller.signal.aborted) {
        setBusy(false)
        if (kind === 'delete') {
          deleting.current = false
          const context = request.current
          if (context?.resume && !context.loading) { context.resume = false; void loadHistory(context) }
          if (context?.resumeCurrent && !context.currentReading) { context.resumeCurrent = false; void reloadCurrent(context) }
        }
      }
    }
  }
  const { from, to } = recordingFileDayBounds(dateStamp, dayWindow)
  const complete = !loading && !currentLoading && !hasMore && !historyError && !currentWarning
  const storage = useRecordingFileStorage(files, active, `${dateStamp}:${revision}:${refreshRevision}`)

  useEffect(() => { onCountChange?.({ dateStamp, count: files.length, complete, loading: active && (loading || currentLoading) }) }, [dateStamp, files.length, complete, active, loading, currentLoading, onCountChange])

  return <section ref={section} aria-label={tr('音频文件')} style={{ minWidth: 0, fontSize: 13 }}>
    {notice && <p role="status" style={note}>{notice}</p>}
    {storage.error && <p role="alert" style={note}>{tr('读取录音存储失败，请重试')}<button type="button" style={{ ...button, marginLeft: 8 }} onClick={storage.retry}>{tr('重试读取存储')}</button></p>}
    {currentWarning && <p role="status" style={note}>{currentWarning}{currentReadFailed && <button type="button" style={{ ...button, marginLeft: 8 }} disabled={loading || currentLoading || busy} onClick={() => setRevision(value => value + 1)}>{tr('重试')}</button>}</p>}
    {hiddenByOriginCount > 0 && <p role="status" style={{ ...note, margin: '4px 0 8px' }}>
      {tr('已按设备来源筛选，隐藏了 {v0} 个文件', { v0: String(hiddenByOriginCount) })}
      {onResetOriginFilter && <button type="button" onClick={onResetOriginFilter} style={{ border: 0, padding: 0, marginLeft: 8, background: 'transparent', color: theme.accent, cursor: 'pointer', font: 'inherit', textDecoration: 'underline' }}>{tr('显示全部来源')}</button>}
    </p>}
    <ul aria-label={tr('音频文件列表')} style={{ margin: 0, padding: 0, listStyle: 'none' }}>
      {displayedFiles.map(file => {
        const displayName = recordingDisplayName(file)
        const crossDay = file.startAtMillis < from || file.endAtMillis >= to
        const displayEnd = recordingFileDisplayEnd(file)
        const timeRange = formatRecordingFileTimeRange(
          instant(file.startAtMillis, crossDay, timeZone),
          instant(displayEnd, crossDay, timeZone),
          crossDay ? undefined : instant(file.startAtMillis, false, timeZone, true),
          crossDay ? undefined : instant(displayEnd, false, timeZone, true),
        )
        const useTimeTitle = recordingFileUsesTimeRangeTitle(file)
        const primaryTitle = useTimeTitle ? timeRange : displayName
        const subdued = recordingFileIsSubdued(file)
        const unconfirmedWatch = 'kind' in file && file.kind === 'watch' && !file.delivery
        const durationLabel = recordingFileDurationLabel(file.durationMillis, 'delivery' in file ? file.delivery : undefined, unconfirmedWatch)
        const fileSessionKey = 'sessionKey' in file ? file.sessionKey : watchSessionKeyByTaskKey.get(recordingFileKey(file))
        const canPlayFile = Boolean(onPlaySession && fileSessionKey && playableSessionKeys?.has(fileSessionKey))
        const attention = ['partial', 'paused', 'cancelled', 'unavailable'].includes(file.status)
        const statusColor = file.status === 'failed' ? theme.danger : attention ? theme.warning : theme.accent
        const statusBackground = file.status === 'failed' ? theme.dangerSoft : attention ? theme.warningSoft : theme.accentSoft
        const fileOrigin = 'origin' in file ? file.origin : undefined
        const fileOriginVisual = fileOrigin ? originVisualsByKey?.get(fileOrigin.originKey) : undefined
        const hideRedundantOriginChip = selectedOriginSet !== null
          && selectedOriginSet.size === 1
          && fileOrigin !== undefined
          && selectedOriginSet.has(fileOrigin.originKey)
        const localSourceTag = !fileOrigin && 'importRef' in file ? file.sourceTag?.trim() || undefined : undefined
        return <li key={recordingFileKey(file)} data-recording-file-key={recordingFileKey(file)} data-recording-file-subdued={subdued ? 'true' : undefined} style={{ display: 'flex', alignItems: 'center', gap: 12, minWidth: 0, padding: '8px 0', borderBottom: `1px solid ${theme.borderSoft}`, opacity: subdued ? 0.65 : 1 }}>
          <div style={{ flex: 1, minWidth: 0, display: 'flex', alignItems: 'center', flexWrap: 'wrap', columnGap: 24, rowGap: 2 }}>
            <div style={{ flex: '1 1 180px', minWidth: 0, maxWidth: '100%', display: 'flex', alignItems: 'center', gap: 8 }}>
              <span title={useTimeTitle && crossDay ? tr('跨日文件，显示完整录音范围') : primaryTitle} style={{ minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap', fontSize: 14, fontWeight: useTimeTitle && !subdued ? 500 : 400, fontVariantNumeric: useTimeTitle ? 'tabular-nums' : undefined, lineHeight: '22px', color: subdued ? theme.secondary : theme.text }}>{primaryTitle}</span>
              {fileOrigin && !hideRedundantOriginChip && <FileOriginChip visual={fileOriginVisual} fallbackOrigin={fileOrigin} />}
              {localSourceTag && <span data-recording-file-source-tag title={tr('已绑定来源备注：{v0}', { v0: localSourceTag })} style={{ flex: 'none', maxWidth: 140, height: 20, padding: '0 6px', borderRadius: 999, border: `1px solid ${theme.border}`, color: theme.secondary, fontSize: 11, lineHeight: '18px', whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}>{localSourceTag}</span>}
            </div>
            <div style={{ ...note, flex: '0 1 auto', minWidth: 0, maxWidth: '100%', display: 'flex', flexWrap: 'wrap', columnGap: 6 }}>
              {!useTimeTitle && <span title={crossDay ? tr('跨日文件，显示完整录音范围') : undefined}>{timeRange}</span>}
              <span>{useTimeTitle ? durationLabel : `· ${durationLabel}`}</span><span>· {size(recordingFileExpectedBytes(file))}</span>{'sessionRef' in file && storage.observations[recordingFileKey(file)] && <span>· <RecordingFileStorageLabel value={storage.observations[recordingFileKey(file)]} /></span>}<span>· {tr(file.ownership === 'self' ? '我的' : '他人')}</span>
            </div>
          </div>
          {canPlayFile && fileSessionKey && <button type="button" style={{ ...button, flex: 'none', alignSelf: 'flex-start', minHeight: 26, padding: '2px 8px', fontSize: 11 }} onClick={() => { onPlaySession?.(fileSessionKey, file.startAtMillis) }}>{tr('播放原音')}</button>}
          {file.status !== 'completed' && <span title={tr(recordingTaskStatusLabel(file))} style={{ flex: 'none', alignSelf: 'flex-start', marginTop: 3, padding: '1px 6px', borderRadius: 5, fontSize: 11, lineHeight: '20px', color: statusColor, background: statusBackground }}>{tr(recordingFileStatusLabel(file))}</span>}
          <button type="button" aria-haspopup="menu" aria-expanded={activeMenuFile !== undefined && recordingFileKey(activeMenuFile) === recordingFileKey(file)} aria-label={tr('管理 {v0}', { v0: displayName })} disabled={busy} style={{ ...button, flex: 'none', alignSelf: 'flex-start', padding: 2, width: 28, minHeight: 28, display: 'grid', placeItems: 'center', border: 0, background: 'transparent', color: theme.secondary }} onClick={event => {
            if (activeMenuFile && recordingFileKey(activeMenuFile) === recordingFileKey(file)) { setMenu(undefined); return }
            const anchor = event.currentTarget, rect = anchor.getBoundingClientRect()
            setMenu({ file, anchor, left: Math.max(8, Math.min(rect.right - 168, window.innerWidth - 176)), top: Math.max(8, Math.min(rect.bottom + 4, window.innerHeight - 128)) })
          }}><DotsThree size={24} /></button>
        </li>
      })}
    </ul>
    {files.length === 0 && !loading && !currentLoading && <p style={{ ...note, padding: '24px 0', textAlign: 'center' }}>{tr(complete ? '当天暂无音频文件' : '暂未找到当天文件，列表尚未查全')}</p>}
    {historyError && <p role="alert" style={{ ...note, color: theme.danger }}>{historyError}</p>}
    {!loading && historyError && <button type="button" style={{ ...button, marginTop: 12 }} disabled={busy} onClick={() => { if (request.current) void loadHistory(request.current) }}>{tr('重试加载')}</button>}
    {menu && activeMenuFile && createPortal(<div ref={menuRef} role="menu" aria-label={tr('音频文件操作')} style={{ position: 'fixed', left: menu.left, top: menu.top, zIndex: 10000, width: 160, padding: 4, border: `1px solid ${theme.border}`, borderRadius: 8, background: theme.menu, color: theme.text, boxShadow: theme.shadow }} onKeyDown={event => {
      if (!['ArrowDown', 'ArrowUp', 'Home', 'End'].includes(event.key)) return
      event.preventDefault()
      const buttons = [...event.currentTarget.querySelectorAll('button')]
      const index = buttons.indexOf(document.activeElement as HTMLButtonElement)
      const next = event.key === 'Home' ? 0 : event.key === 'End' ? buttons.length - 1 : (index + (event.key === 'ArrowDown' ? 1 : -1) + buttons.length) % buttons.length
      buttons[next]?.focus()
    }}>
      <button role="menuitem" type="button" style={{ ...button, display: 'block', width: '100%', textAlign: 'left', border: 0 }} onClick={() => { snapshotTrigger.current = menu.anchor; setSnapshotFile(activeMenuFile); setMenu(undefined) }}>{tr('录音详情')}</button>
      {'sessionRef' in activeMenuFile && activeMenuFile.sessionRef && comparisonAvailability.availability.strategy === 'available' && <button role="menuitem" type="button" style={button} onClick={() => { const file = activeMenuFile; if ('sessionRef' in file && file.sessionRef) setComparison({ sessionRef: file.sessionRef, fileName: recordingDisplayName(file) }); setMenu(undefined) }}>策略对比</button>}
      {comparisonSession && comparisonAvailability.loading && <button role="menuitem" type="button" disabled style={button}>正在检查策略对比…</button>}
      {comparisonSession && !comparisonAvailability.loading && comparisonAvailability.availability.strategy === 'unknown' && <button role="menuitem" type="button" style={button} onClick={comparisonAvailability.retry}>重试检查策略对比</button>}
      {(['start', 'ownership', 'delete'] as const).filter(kind => !('importRef' in activeMenuFile) || kind === 'delete').map(kind => <button key={kind} role="menuitem" type="button" style={{ ...button, display: 'block', width: '100%', textAlign: 'left', border: 0, background: 'transparent', color: kind === 'delete' ? theme.danger : theme.text }} onClick={() => openAction(activeMenuFile, kind)}>{tr(kind === 'start' ? '修改录音时间' : kind === 'ownership' ? '修改数据归属' : '删除文件')}</button>)}
    </div>, document.body)}
    {action && <dialog ref={dialog} aria-label={tr(action.kind === 'delete' ? '确认删除音频文件' : action.kind === 'start' ? '修改录音时间' : '修改数据归属')}
      onCancel={event => { event.preventDefault(); if (!busy) setAction(undefined) }} style={{ width: 'min(440px, calc(100vw - 48px))', boxSizing: 'border-box', padding: 24, border: `1px solid ${theme.border}`, borderRadius: 12, background: theme.base, color: theme.text, boxShadow: theme.shadow }}>
      <h3 style={{ marginTop: 0 }}>{tr(action.kind === 'delete' ? '删除音频文件' : action.kind === 'start' ? '修改录音时间' : '修改数据归属')}</h3>
      <p style={{ overflowWrap: 'anywhere' }}>{recordingDisplayName(action.file)}</p><p style={note}>{instant(action.file.startAtMillis, true, timeZone)} — {instant(recordingFileDisplayEnd(action.file), true, timeZone)}</p>
      {action.kind === 'delete' ? <p style={note}>{tr('将删除整份音频及关联录音数据，跨日部分也会受影响。删除后无法恢复。')}</p>
        : action.kind === 'start' ? <div style={note}>{tr('录音开始时间')} ({action.timeZone}) <ArkmeLocalDateTimeInput label={tr('录音开始时间')} value={start} onValueChange={value => { setStart(value); setAction(current => { if (!current) return current; const { offsetMinutes: _offset, ...rest } = current; return rest }) }} disabled={busy} style={control} /><RecordingUtcOffsetChoice value={start} timeZone={action.timeZone} offsetMinutes={action.offsetMinutes} label={tr('请选择 UTC 偏移')} disabled={busy} onChange={offset => setAction(current => { if (!current) return current; const { offsetMinutes: _offset, ...rest } = current; return { ...rest, ...(offset === undefined ? {} : { offsetMinutes: offset }) } })} /></div>
          : <><select aria-label={tr('文件数据归属')} value={ownership} disabled={busy} onChange={event => setOwnership(event.target.value as 'self' | 'other')} style={control}><option value="self">{tr('我的')}</option><option value="other">{tr('他人')}</option></select><p style={note}>{tr('我的数据写入时间轴，他人仅保存')}</p></>}
      {mutationError && <p role="alert" style={{ ...note, color: theme.danger }}>{mutationError}</p>}
      <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 8, marginTop: 20 }}><button type="button" style={button} disabled={busy} onClick={() => setAction(undefined)}>{tr('取消')}</button><button type="button" style={{ ...button, color: action.kind === 'delete' ? theme.danger : theme.text }} disabled={busy} onClick={() => { void mutate() }}>{tr(busy ? '处理中…' : action.kind === 'delete' ? '确认删除' : '保存')}</button></div>
    </dialog>}
    {active && snapshotFile && accountKey && <RecordingSnapshotDialog file={snapshotFile} accountKey={accountKey} onClose={() => { setSnapshotFile(undefined); snapshotTrigger.current?.focus() }} />}
    {active && comparison && <RecordingStrategyComparison {...comparison} mediaPath={mediaPath ?? '/arkme-self/api/media'} onClose={() => setComparison(undefined)} />}
  </section>
}
