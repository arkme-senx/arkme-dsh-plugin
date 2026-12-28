import { useEffect, useRef, type Dispatch, type MutableRefObject, type SetStateAction } from 'react'
import { isRecordingLocalDateOnOrAfterMinimum } from '../../recording-time.js'
import { RecordingViewUpdating } from '../../recording-transcript-page.js'
import type {
  ArkmeRecordingCachedDaySnapshot,
  ArkmeRecordingCalendarMonth,
  ArkmeRecordingDay,
  ArkmeRecordingDayPartial,
  ArkmeRecordingProjectionKind,
  ArkmeRecordingSection,
  ArkmeRecordingVersion,
  ArkmeRecordingWindow,
} from '../../types.js'
import { callArkme } from '../api.js'
import { recordingCalendarDate, recordingDisplayWindow } from '../display-time-zone.js'
import { recordingDayOverviewKey } from './recording-day-overview.js'
import { mergeRecordingDayParts } from './recording-day-parts.js'
import { reconcileRecordingDayRefresh } from './recording-day-refresh.js'
import type { RecordingDayCache, RecordingDayView } from './recording-day-cache.js'
import { errorMessage, monthStart, reconcileRecordingVersionId, startOfLocalDay } from './recording-surface-helpers.js'
import { useRecordingDayPartRetry } from './useRecordingDayWatchSync.js'
import { cacheRecordingDayTotals } from './use-recording-month-totals.js'

export interface UseRecordingCalendarAndDayLoadOptions {
  recordingTarget: {
    dateStamp: number
    startAtMillis: number
    window?: ArkmeRecordingWindow | undefined
    segment?: unknown
    identityHash?: string | undefined
    summary?: { versionId?: string | undefined } | undefined
    timeline?: { versionId?: string | undefined } | undefined
  } | undefined
  entityAccount: string
  cacheAccount: string
  dayCache: RecordingDayCache
  timeZone: string | undefined
  tourSample: boolean
  selectedDate: Date
  visibleMonth: Date
  calendarScope: string
  dayScope: string
  dayWindow: ArkmeRecordingWindow | undefined
  notificationWindow: ArkmeRecordingWindow | undefined
  activeTab: RecordingDayView['tab']
  generatingKinds: Record<ArkmeRecordingProjectionKind, boolean>
  projectionReadsRef: MutableRefObject<{ summary: number; timeline: number }>
  recordingRefreshRevision: number
  fileRefreshRevision: number
  watchMetaRevision: number
  dayRetryRevision: number
  transcriptSyncRevision: number
  overviewRefreshVersion: string
  currentDayScopeRef: MutableRefObject<string>
  dayRef: MutableRefObject<ArkmeRecordingDay | undefined>
  readPartsRef: MutableRefObject<{ scope: string; value: ArkmeRecordingDayPartial } | undefined>
  dayReadRevisionRef: MutableRefObject<number>
  speakerMutationRevisionRef: MutableRefObject<number>
  pendingStaleOverviewSyncRef: MutableRefObject<{ scope: string; token: number }>
  appliedFileBodyRefreshRef: MutableRefObject<number>
  appliedTranscriptSyncRevisionRef: MutableRefObject<number>
  refreshTranscriptPages: (
    transcript: ArkmeRecordingDay['transcript'],
    signal: AbortSignal,
    forceRefreshPlayback: boolean,
    isCurrent: () => boolean,
  ) => Promise<ArkmeRecordingDay['transcript'] | undefined>
  clearSeekWindow: () => void
  overviewRetryAfterSync: () => void
  overviewAbortStaleSync: () => void
  publishDayPart: (value: ArkmeRecordingDayPartial) => void
  setSelectedDate: Dispatch<SetStateAction<Date>>
  setVisibleMonth: Dispatch<SetStateAction<Date>>
  setViewSelection: Dispatch<SetStateAction<RecordingDayView & { scope: string }>>
  setSelectionMode: Dispatch<SetStateAction<boolean>>
  setEditingSpeaker: Dispatch<SetStateAction<any>>
  setCalendar: Dispatch<SetStateAction<{ scope: string; value: ArkmeRecordingCalendarMonth } | undefined>>
  setCalendarLoading: Dispatch<SetStateAction<boolean>>
  setCalendarError: Dispatch<SetStateAction<string>>
  setDay: (update: ArkmeRecordingDay | undefined | ((current: ArkmeRecordingDay | undefined) => ArkmeRecordingDay | undefined)) => void
  setDayLoading: Dispatch<SetStateAction<boolean>>
  setDayError: (message: string) => void
  setDayRefreshError: (message: string) => void
  setSummaryVersionId: (value: string | ((current: string) => string)) => void
  setTimelineVersionId: (value: string | ((current: string) => string)) => void
}

/** Coordinates recordingTarget navigation, calendar L1/L2/live loading, day hydration, and projection fetches. */
export function useRecordingCalendarAndDayLoad(options: UseRecordingCalendarAndDayLoadOptions): void {
  const {
    recordingTarget,
    entityAccount,
    cacheAccount,
    dayCache,
    timeZone,
    tourSample,
    selectedDate,
    visibleMonth,
    calendarScope,
    dayScope,
    dayWindow,
    notificationWindow,
    activeTab,
    generatingKinds,
    projectionReadsRef,
    recordingRefreshRevision,
    fileRefreshRevision,
    watchMetaRevision,
    dayRetryRevision,
    transcriptSyncRevision,
    overviewRefreshVersion,
    currentDayScopeRef,
    dayRef,
    readPartsRef,
    dayReadRevisionRef,
    speakerMutationRevisionRef,
    pendingStaleOverviewSyncRef,
    appliedFileBodyRefreshRef,
    appliedTranscriptSyncRevisionRef,
    refreshTranscriptPages,
    clearSeekWindow,
    overviewRetryAfterSync,
    overviewAbortStaleSync,
    publishDayPart,
    setSelectedDate,
    setVisibleMonth,
    setViewSelection,
    setSelectionMode,
    setEditingSpeaker,
    setCalendar,
    setCalendarLoading,
    setCalendarError,
    setDay,
    setDayLoading,
    setDayError,
    setDayRefreshError,
    setSummaryVersionId,
    setTimelineVersionId,
  } = options

  useEffect(() => {
    const target = recordingTarget
    if (target === undefined || !isRecordingLocalDateOnOrAfterMinimum(target.dateStamp)) return
    const targetDate = target.window ? startOfLocalDay(new Date(`${target.window.date}T12:00:00`))
      : timeZone && (target.segment || target.identityHash) ? recordingCalendarDate(target.startAtMillis, timeZone) : startOfLocalDay(new Date(target.dateStamp))
    const targetScope = `${entityAccount}:${targetDate.getTime()}:${JSON.stringify(target.window ?? recordingDisplayWindow(targetDate, timeZone) ?? null)}`
    const restored = dayCache.get(targetScope, cacheAccount)?.view
    currentDayScopeRef.current = targetScope
    setSelectedDate(current => current.getTime() === targetDate.getTime() ? current : targetDate)
    setVisibleMonth(current => current.getTime() === monthStart(targetDate).getTime() ? current : monthStart(targetDate))
    setViewSelection(current => ({
      summaryVersionId: '',
      timelineVersionId: '',
      ...(current.scope === targetScope ? current : restored),
      scope: targetScope,
      tab: target.summary ? 'summary' : target.timeline ? 'timeline' : 'transcript',
    }))
    setSelectionMode(false)
    setEditingSpeaker(undefined)
    clearSeekWindow()
  }, [recordingTarget, timeZone, clearSeekWindow])

  const calendarMutationRef = useRef(`${recordingRefreshRevision}:${fileRefreshRevision}`)
  const calendarWatchRef = useRef(watchMetaRevision)
  useEffect(() => {
    const controller = new AbortController()
    const from = monthStart(visibleMonth)
    const to = new Date(from.getFullYear(), from.getMonth() + 1, 1)
    const mutationVersion = `${recordingRefreshRevision}:${fileRefreshRevision}`
    const mutationRefresh = calendarMutationRef.current !== mutationVersion
    const watchRefresh = !mutationRefresh && calendarWatchRef.current !== watchMetaRevision
    calendarMutationRef.current = mutationVersion
    calendarWatchRef.current = watchMetaRevision
    const l1 = mutationRefresh ? undefined : dayCache.getCalendar(calendarScope, cacheAccount)
    let hasValue = l1 !== undefined
    let networkSettled = false
    if (l1) {
      setCalendar({ scope: calendarScope, value: l1 })
      setCalendarLoading(false)
    } else if (!watchRefresh) {
      setCalendar(undefined)
      setCalendarLoading(true)
    }
    if (!watchRefresh) setCalendarError('')
    const fromStamp = recordingDisplayWindow(from, timeZone)?.dateStamp ?? from.getTime()
    const toStamp = recordingDisplayWindow(to, timeZone)?.dateStamp ?? to.getTime()
    if (!l1 && !mutationRefresh && !watchRefresh && entityAccount !== '') {
      void callArkme<ArkmeRecordingCalendarMonth | null>('recordings.cache.calendar', { fromStamp, toStamp, ...(timeZone ? { timeZone } : {}) }, controller.signal)
        .then(cached => {
          if (controller.signal.aborted || networkSettled || !cached || !Array.isArray(cached.days)) return
          hasValue = true
          dayCache.setCalendar(calendarScope, cacheAccount, cached)
          setCalendar({ scope: calendarScope, value: cached })
          setCalendarLoading(false)
        })
        .catch(() => undefined)
    }
    void callArkme<ArkmeRecordingCalendarMonth>('recordings.calendar', { fromStamp, toStamp, ...(timeZone ? { timeZone } : {}) }, controller.signal)
      .then(value => {
        networkSettled = true
        if (!controller.signal.aborted) {
          dayCache.setCalendar(calendarScope, cacheAccount, value)
          setCalendar({ scope: calendarScope, value })
        }
      })
      .catch(error => {
        networkSettled = true
        if (!controller.signal.aborted && !watchRefresh) {
          if (!hasValue || mutationRefresh) setCalendar(undefined)
          setCalendarError(errorMessage(error))
        }
      })
      .finally(() => { if (!controller.signal.aborted) setCalendarLoading(false) })
    return () => { controller.abort() }
  }, [visibleMonth, recordingRefreshRevision, fileRefreshRevision, watchMetaRevision, calendarScope, timeZone, dayCache, cacheAccount, entityAccount])

  // Dispatch local SQLite day cache hydration + primary transcript BEFORE slower secondary reads.
  useEffect(() => {
    const controller = new AbortController()
    const readRevision = ++dayReadRevisionRef.current
    const initialRead = dayRef.current === undefined
    const claimedStaleToken = pendingStaleOverviewSyncRef.current.scope === dayScope ? pendingStaleOverviewSyncRef.current.token : 0
    const isStaleOwner = () => claimedStaleToken !== 0
      && pendingStaleOverviewSyncRef.current.scope === dayScope
      && pendingStaleOverviewSyncRef.current.token === claimedStaleToken
    const releaseStale = () => {
      if (isStaleOwner()) pendingStaleOverviewSyncRef.current = { scope: dayScope, token: 0 }
    }
    let networkSettled = false
    setDayLoading(initialRead)
    if (initialRead) {
      setDay(undefined)
      setDayLoading(true)
      setSummaryVersionId('')
      setTimelineVersionId('')
    }
    setDayError('')
    setDayRefreshError('')
    const mutationRevision = speakerMutationRevisionRef.current
    if (initialRead && entityAccount !== '') {
      void callArkme<ArkmeRecordingCachedDaySnapshot | null>('recordings.cache.read', {
        dateStamp: selectedDate.getTime(),
        ...(dayWindow ? { window: dayWindow } : {}),
      }, controller.signal)
        .then(cached => {
          if (controller.signal.aborted || networkSettled || currentDayScopeRef.current !== dayScope || readRevision !== dayReadRevisionRef.current || mutationRevision !== speakerMutationRevisionRef.current) return
          if (!cached || typeof cached !== 'object' || !cached.day?.transcript || cached.day.dateStamp !== selectedDate.getTime()) return
          const hydrated = cached.day
          dayCache.setDay(dayScope, cacheAccount, hydrated)
          if (cached.overview && cached.overview.viewRef === hydrated.transcript.viewRef && Array.isArray(cached.overview.items)) {
            const ovKey = recordingDayOverviewKey(hydrated.transcript, dayScope, overviewRefreshVersion)
            dayCache.setOverview(dayScope, cacheAccount, ovKey, cached.overview.viewRef, cached.overview, { verified: false })
          }
          setDay(current => current ?? hydrated)
          setDayLoading(false)
          if (hydrated.summary?.items.length) {
            setSummaryVersionId(current => current || reconcileRecordingVersionId(current, hydrated.summary.items))
          }
          if (hydrated.timeline?.items.length) {
            setTimelineVersionId(current => current || reconcileRecordingVersionId(current, hydrated.timeline.items))
          }
        })
        .catch(() => undefined)
    }
    void callArkme<ArkmeRecordingDayPartial>('recordings.day', { dateStamp: selectedDate.getTime(), part: 'transcript', ...(dayWindow ? { window: dayWindow } : {}) }, controller.signal)
      .then(async result => {
        networkSettled = true
        if (controller.signal.aborted || currentDayScopeRef.current !== dayScope || readRevision !== dayReadRevisionRef.current || mutationRevision !== speakerMutationRevisionRef.current) {
          releaseStale()
          return
        }
        const merged = mergeRecordingDayParts(dayRef.current, { ...(readPartsRef.current?.scope === dayScope ? readPartsRef.current.value : {}), ...result })
        if (!merged || !result.transcript) throw new Error('录音正文读取不完整')
        const acceptedMetrics = (readPartsRef.current?.scope === dayScope ? readPartsRef.current.value.metrics : undefined)
          ?? result.metrics ?? dayRef.current?.metrics ?? result.transcript.dailyMetrics
        if (!tourSample && !notificationWindow && acceptedMetrics) cacheRecordingDayTotals(entityAccount, result.dateStamp, acceptedMetrics, timeZone)
        const { day: value, error } = reconcileRecordingDayRefresh(dayRef.current, merged)
        const isStaleOverviewSync = isStaleOwner() || transcriptSyncRevision !== appliedTranscriptSyncRevisionRef.current
        const hydratedHasProvisional = dayRef.current?.transcript.retainedSnapshot === true
          && dayRef.current.transcript.items.some(item => item.speakerProvisional === true)
        const refreshPlayback = (value.transcript.retainedSnapshot === true && appliedFileBodyRefreshRef.current !== fileRefreshRevision)
          || isStaleOverviewSync
          || hydratedHasProvisional
        const transcript = await refreshTranscriptPages(value.transcript, controller.signal, refreshPlayback, () => (
          !controller.signal.aborted && currentDayScopeRef.current === dayScope && readRevision === dayReadRevisionRef.current && mutationRevision === speakerMutationRevisionRef.current
        ))
        if (controller.signal.aborted || currentDayScopeRef.current !== dayScope || readRevision !== dayReadRevisionRef.current || mutationRevision !== speakerMutationRevisionRef.current) {
          releaseStale()
          return
        }
        appliedFileBodyRefreshRef.current = fileRefreshRevision
        const prevOverviewViewRef = dayRef.current?.transcript.viewRef
        const prevOverviewPresentationRef = dayRef.current?.transcript.presentationRef
        const nextTranscript = transcript ?? value.transcript
        appliedTranscriptSyncRevisionRef.current = transcriptSyncRevision
        const wasStaleOwner = isStaleOwner()
        releaseStale()
        setDay(current => mergeRecordingDayParts(current ?? value, {
          ...(current ? {} : readPartsRef.current?.scope === dayScope ? readPartsRef.current.value : {}),
          dateStamp: value.dateStamp,
          totalDurationMillis: value.totalDurationMillis,
          transcript: nextTranscript,
        }))
        if (wasStaleOwner && nextTranscript.viewRef === prevOverviewViewRef && nextTranscript.presentationRef === prevOverviewPresentationRef) {
          overviewRetryAfterSync()
        }
        if (result.summary || result.timeline) {
          publishDayPart({
            dateStamp: result.dateStamp,
            ...(result.summary ? { summary: value.summary } : {}),
            ...(result.timeline ? { timeline: value.timeline } : {}),
          })
        }
        setDayRefreshError(error)
        if (result.summary || initialRead && notificationWindow && recordingTarget?.summary?.versionId) {
          setSummaryVersionId(current => initialRead && notificationWindow && recordingTarget?.summary?.versionId ? recordingTarget.summary.versionId : notificationWindow && current === recordingTarget?.summary?.versionId ? current : reconcileRecordingVersionId(current, value.summary.items))
        }
        if (result.timeline || initialRead && notificationWindow && recordingTarget?.timeline?.versionId) {
          setTimelineVersionId(current => initialRead && notificationWindow && recordingTarget?.timeline?.versionId ? recordingTarget.timeline.versionId : notificationWindow && current === recordingTarget?.timeline?.versionId ? current : reconcileRecordingVersionId(current, value.timeline.items))
        }
      })
      .catch(error => {
        networkSettled = true
        const ownedStale = isStaleOwner()
        releaseStale()
        if (controller.signal.aborted || currentDayScopeRef.current !== dayScope || readRevision !== dayReadRevisionRef.current) return
        if (ownedStale) overviewAbortStaleSync()
        if (error instanceof RecordingViewUpdating) return
        if (dayRef.current) setDayRefreshError(errorMessage(error))
        else setDayError(errorMessage(error))
      })
      .finally(() => { if (!controller.signal.aborted) setDayLoading(false) })
    return () => { controller.abort(); releaseStale() }
  }, [dayScope, recordingRefreshRevision, fileRefreshRevision, dayRetryRevision, transcriptSyncRevision, refreshTranscriptPages])

  const secondaryPartRevisionKey = `${recordingRefreshRevision}:${fileRefreshRevision}:${watchMetaRevision}:${dayRetryRevision}`
  useRecordingDayPartRetry({
    part: 'coverage',
    dayScope,
    currentDayScopeRef,
    dateStamp: selectedDate.getTime(),
    dayWindow,
    revisionDepsKey: secondaryPartRevisionKey,
    dayRef,
    publishDayPart,
  })
  useRecordingDayPartRetry({
    part: 'metrics',
    dayScope,
    currentDayScopeRef,
    dateStamp: selectedDate.getTime(),
    dayWindow,
    revisionDepsKey: secondaryPartRevisionKey,
    dayRef,
    publishDayPart,
  })

  const projectionKind = activeTab === 'summary' || activeTab === 'timeline' ? activeTab : undefined
  const projectionGenerating = projectionKind ? generatingKinds[projectionKind] : false
  useEffect(() => {
    if (!projectionKind || projectionGenerating) return
    const controller = new AbortController()
    const kind = projectionKind
    const request = ++projectionReadsRef.current[kind]
    const update = (incoming: ArkmeRecordingSection<ArkmeRecordingVersion>) => {
      const previous = dayRef.current?.[kind]
      const value = incoming.state === 'error' && previous && previous.state !== 'error' ? previous : incoming
      if (incoming !== value) setDayRefreshError(incoming.message || '更新失败')
      publishDayPart({ dateStamp: selectedDate.getTime(), [kind]: value })
      const select = kind === 'summary' ? setSummaryVersionId : setTimelineVersionId
      select(current => notificationWindow && current === recordingTarget?.[kind]?.versionId ? current : reconcileRecordingVersionId(current, value.items))
    }
    void callArkme<ArkmeRecordingDayPartial>('recordings.day', {
      dateStamp: selectedDate.getTime(), part: kind, ...(dayWindow ? { window: dayWindow } : {}),
    }, controller.signal).then(value => {
      if (controller.signal.aborted || currentDayScopeRef.current !== dayScope || projectionReadsRef.current[kind] !== request) return
      if (!value[kind]) throw new Error('录音结果读取不完整')
      update(value[kind])
    }).catch(error => {
      if (controller.signal.aborted || currentDayScopeRef.current !== dayScope || projectionReadsRef.current[kind] !== request) return
      const previous = dayRef.current?.[kind]
      update(previous?.items.length ? { ...previous, message: errorMessage(error) } : { state: 'error', message: errorMessage(error), items: [] })
    })
    return () => controller.abort()
  }, [dayScope, projectionKind, recordingRefreshRevision, fileRefreshRevision, dayRetryRevision])
}
