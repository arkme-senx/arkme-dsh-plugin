import { useEffect, type Dispatch, type MutableRefObject, type SetStateAction } from 'react'
import { RecordingViewUpdating, recordingDayNeedsRefresh } from '../../recording-transcript-page.js'
import type {
  ArkmeRecordingDay,
  ArkmeRecordingDayPart,
  ArkmeRecordingDayPartial,
  ArkmeRecordingWindow,
} from '../../types.js'
import { callArkme } from '../api.js'
import { isRecordingForeground, subscribeRecordingForeground } from './recording-foreground-lifecycle.js'
import { mergeRecordingDayParts } from './recording-day-parts.js'
import { reconcileRecordingDayRefresh } from './recording-day-refresh.js'
import { errorMessage, reconcileRecordingVersionId } from './recording-surface-helpers.js'

export interface UseRecordingDayPollingOptions {
  active: boolean
  dayLoaded: boolean
  dayScope: string
  currentDayScopeRef: MutableRefObject<string>
  dateStamp: number
  dayWindow: ArkmeRecordingWindow | undefined
  awaitingCoverageSync: boolean
  awaitingAsrInputMetrics: boolean
  dayNeedsRefresh: boolean
  coverageProcessing: boolean
  watchOwnsTranscriptDiscovery: boolean
  pagesUpdating: boolean
  filteredPagesUpdating: boolean
  hasProvisionalSpeakers: boolean
  originFilterLoading: boolean
  notificationWindow: ArkmeRecordingWindow | undefined
  targetSummaryVersionId: string | undefined
  targetTimelineVersionId: string | undefined
  dayRef: MutableRefObject<ArkmeRecordingDay | undefined>
  readPartsRef: MutableRefObject<{ scope: string; value: ArkmeRecordingDayPartial } | undefined>
  dayReadRevisionRef: MutableRefObject<number>
  speakerMutationRevisionRef: MutableRefObject<number>
  pendingStaleOverviewSyncRef: MutableRefObject<{ scope: string; token: number }>
  overviewProvisionalRef: MutableRefObject<boolean>
  originSpeakerSyncRef: MutableRefObject<{ serverFilteredPage?: { items: ReadonlyArray<{ speakerProvisional?: boolean }> } | undefined }>
  refreshTranscriptPages: (
    transcript: ArkmeRecordingDay['transcript'],
    signal: AbortSignal,
    forceRefreshPlayback: boolean,
    isCurrent: () => boolean,
  ) => Promise<ArkmeRecordingDay['transcript'] | undefined>
  retryOriginFilter: () => void
  publishDayPart: (value: ArkmeRecordingDayPartial) => void
  setDay: Dispatch<SetStateAction<ArkmeRecordingDay | undefined>> | ((update: ArkmeRecordingDay | undefined | ((current: ArkmeRecordingDay | undefined) => ArkmeRecordingDay | undefined)) => void)
  setDayRefreshError: (message: string) => void
  setSummaryVersionId: (value: string | ((current: string) => string)) => void
  setTimelineVersionId: (value: string | ((current: string) => string)) => void
  recordingRefreshRevision: number
  fileRefreshRevision: number
  dayRetryRevision: number
  dayViewRef: string | undefined
}

/**
 * Coordinates fallback day-part polling when live watch does not own discovery
 * or while summary/timeline/coverage/metrics/provisional speakers are settling.
 * Applies bounded backoff even when a stale overview sync holds transcript ownership.
 */
export function useRecordingDayPolling(options: UseRecordingDayPollingOptions): void {
  const {
    active,
    dayLoaded,
    dayScope,
    currentDayScopeRef,
    dateStamp,
    dayWindow,
    awaitingCoverageSync,
    awaitingAsrInputMetrics,
    dayNeedsRefresh,
    coverageProcessing,
    watchOwnsTranscriptDiscovery,
    pagesUpdating,
    filteredPagesUpdating,
    hasProvisionalSpeakers,
    originFilterLoading,
    notificationWindow,
    targetSummaryVersionId,
    targetTimelineVersionId,
    dayRef,
    readPartsRef,
    dayReadRevisionRef,
    speakerMutationRevisionRef,
    pendingStaleOverviewSyncRef,
    overviewProvisionalRef,
    originSpeakerSyncRef,
    refreshTranscriptPages,
    retryOriginFilter,
    publishDayPart,
    setDay,
    setDayRefreshError,
    setSummaryVersionId,
    setTimelineVersionId,
    recordingRefreshRevision,
    fileRefreshRevision,
    dayRetryRevision,
    dayViewRef,
  } = options

  useEffect(() => {
    if (!active || !dayLoaded || (!awaitingCoverageSync && !awaitingAsrInputMetrics && !dayNeedsRefresh && !coverageProcessing)) return
    const controller = new AbortController()
    let timer: ReturnType<typeof setTimeout> | undefined
    let attempts = 0
    const schedule = (delayMs: number) => {
      if (controller.signal.aborted || !isRecordingForeground()) return
      if (timer !== undefined) clearTimeout(timer)
      timer = setTimeout(() => { timer = undefined; void poll() }, delayMs)
    }
    const poll = async () => {
      if (controller.signal.aborted || !isRecordingForeground()) return
      attempts += 1
      const mutationRevision = speakerMutationRevisionRef.current
      let readRevision: number | undefined
      try {
        let latest = dayRef.current
        if (!latest) return
        const prevViewRef = latest.transcript.viewRef
        const prevPresentationRef = latest.transcript.presentationRef
        const staleSyncOwnsTranscript = pendingStaleOverviewSyncRef.current.scope === dayScope && pendingStaleOverviewSyncRef.current.token !== 0
        const requested = new Set<ArkmeRecordingDayPart>()
        if (!staleSyncOwnsTranscript && (
          pagesUpdating
          || filteredPagesUpdating
          || hasProvisionalSpeakers
          || (!watchOwnsTranscriptDiscovery && (
            awaitingCoverageSync
            || awaitingAsrInputMetrics
            || latest.transcript.processingCount > 0
            || (latest.transcript.captureCoverage?.receiving ?? 0) > 0
          ))
        )) requested.add('transcript')
        if (latest.summary.state === 'processing') requested.add('summary')
        if (latest.timeline.state === 'processing') requested.add('timeline')
        if (coverageProcessing || awaitingCoverageSync) requested.add('coverage')
        if (awaitingAsrInputMetrics) requested.add('metrics')
        if (!requested.size) {
          if (staleSyncOwnsTranscript) {
            schedule(attempts < 10 ? 1500 : attempts < 90 ? 3000 : 15000)
          }
          return
        }
        // Only advance dayReadRevision when this poll actually reads transcript, so
        // summary/timeline/coverage/metrics polling never cancels an in-flight targeted transcript sync.
        if (requested.has('transcript')) {
          readRevision = ++dayReadRevisionRef.current
        }
        let failure = ''
        await Promise.all([...requested].map(async part => {
          try {
            const result = await callArkme<ArkmeRecordingDayPartial>('recordings.day', {
              dateStamp, part, ...(dayWindow ? { window: dayWindow } : {}),
            }, controller.signal)
            if (controller.signal.aborted || currentDayScopeRef.current !== dayScope || (part === 'transcript' && readRevision !== dayReadRevisionRef.current) || mutationRevision !== speakerMutationRevisionRef.current) return
            const merged = mergeRecordingDayParts(latest, result)
            if (!merged) return
            const reconciled = reconcileRecordingDayRefresh(latest, merged)
            failure ||= reconciled.error
            if (part === 'transcript' && result.transcript) {
              const transcript = await refreshTranscriptPages(reconciled.day.transcript, controller.signal, false, () => (
                !controller.signal.aborted && currentDayScopeRef.current === dayScope && readRevision === dayReadRevisionRef.current && mutationRevision === speakerMutationRevisionRef.current
              ))
              if (controller.signal.aborted || currentDayScopeRef.current !== dayScope || readRevision !== dayReadRevisionRef.current || mutationRevision !== speakerMutationRevisionRef.current) return
              latest = { ...(latest ?? reconciled.day), totalDurationMillis: reconciled.day.totalDurationMillis, transcript: transcript ?? reconciled.day.transcript }
              setDay(current => current ? { ...current, transcript: latest!.transcript, totalDurationMillis: latest!.totalDurationMillis } : latest)
              const filteredHasProvisional = originSpeakerSyncRef.current.serverFilteredPage?.items.some(item => item.speakerProvisional === true) === true
              if (!originFilterLoading && (filteredPagesUpdating || filteredHasProvisional) && latest.transcript.viewRef === prevViewRef && latest.transcript.presentationRef === prevPresentationRef) {
                retryOriginFilter()
              }
            } else {
              latest = reconciled.day
              publishDayPart({
                dateStamp: result.dateStamp,
                ...(result.coverage ? { coverage: result.coverage } : {}),
                ...(result.metrics ? { metrics: result.metrics } : {}),
                ...(result.summary ? { summary: reconciled.day.summary } : {}),
                ...(result.timeline ? { timeline: reconciled.day.timeline } : {}),
              })
            }
            setSummaryVersionId(current => notificationWindow && current === targetSummaryVersionId ? current : reconcileRecordingVersionId(current, latest!.summary.items))
            setTimelineVersionId(current => notificationWindow && current === targetTimelineVersionId ? current : reconcileRecordingVersionId(current, latest!.timeline.items))
          } catch (error) {
            if (!controller.signal.aborted && !(error instanceof RecordingViewUpdating)) failure ||= errorMessage(error)
          }
        }))
        if (controller.signal.aborted || currentDayScopeRef.current !== dayScope) return
        setDayRefreshError(failure)
        if ((readRevision !== undefined && readRevision !== dayReadRevisionRef.current) || mutationRevision !== speakerMutationRevisionRef.current) {
          schedule(attempts < 10 ? 1500 : attempts < 90 ? 3000 : 15000)
          return
        }
        const latestMetrics = (readPartsRef.current?.scope === dayScope ? readPartsRef.current.value.metrics : undefined)
          ?? latest?.metrics ?? latest?.transcript.dailyMetrics
        const stillNeedsPoll = Boolean(latest && (
          pagesUpdating
          || filteredPagesUpdating
          || failure
          || awaitingCoverageSync
          || (latestMetrics?.asrInputPendingCount ?? 0) > 0
          || latest.transcript.items.some(item => item.speakerProvisional === true)
          || overviewProvisionalRef.current
          || latest.summary.state === 'processing'
          || latest.timeline.state === 'processing'
          || (!watchOwnsTranscriptDiscovery && recordingDayNeedsRefresh(latest))
          || latest.coverage?.intervals.some(range => range.status === 'processing')
        ))
        if (stillNeedsPoll) {
          schedule(attempts < 90 ? failure ? 5000 : 3000 : 15000)
        }
      } catch (error) {
        if (!controller.signal.aborted && currentDayScopeRef.current === dayScope && (readRevision === undefined || readRevision === dayReadRevisionRef.current)) setDayRefreshError(errorMessage(error))
        if (!controller.signal.aborted) schedule(attempts < 90 ? 5_000 : 15_000)
      }
    }
    const unsubscribeForeground = subscribeRecordingForeground({
      onResume: () => {
        if (!controller.signal.aborted && isRecordingForeground() && timer === undefined) schedule(500)
      },
      onPause: () => {
        if (timer !== undefined) { clearTimeout(timer); timer = undefined }
      },
    })
    schedule(1_500)
    return () => {
      controller.abort()
      if (timer !== undefined) clearTimeout(timer)
      unsubscribeForeground()
    }
  }, [
    active,
    dayScope,
    dayLoaded,
    awaitingCoverageSync,
    awaitingAsrInputMetrics,
    dayNeedsRefresh,
    coverageProcessing,
    watchOwnsTranscriptDiscovery,
    pagesUpdating,
    filteredPagesUpdating,
    hasProvisionalSpeakers,
    originFilterLoading,
    recordingRefreshRevision,
    fileRefreshRevision,
    dayRetryRevision,
    dayViewRef,
  ])
}
