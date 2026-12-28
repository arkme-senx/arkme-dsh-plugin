import { useCallback, useEffect, useMemo, useRef, useState, type Dispatch, type MutableRefObject, type SetStateAction } from 'react'
import type {
  ArkmeRecordingDay,
  ArkmeRecordingDaySearchCandidate,
  ArkmeRecordingTranscriptLocation,
  ArkmeRecordingWindow,
  ArkmeRecordingWorkbenchItem,
} from '../../types.js'
import { recordingCalendarDate } from '../display-time-zone.js'
import { tr } from '../locale.js'
import { resolveRecordingSearchTarget } from './recording-search-target.js'
import { dateKey } from './recording-surface-helpers.js'
import { findRecordingTranscriptMatches, recordingTranscriptSearchHits, type RecordingTranscriptSearchHit } from './recording-transcript-search.js'

export interface UseRecordingTranscriptSearchOptions {
  recordingTarget: any
  searchTarget: any
  fastTarget: any
  fastTargetDayStamp: number | undefined
  retainedCurrent: boolean
  locationKind: string | undefined
  located: ArkmeRecordingTranscriptLocation | undefined
  locating: boolean
  day: ArkmeRecordingDay | undefined
  dayLoading: boolean
  selectedDate: Date
  dayWindow: ArkmeRecordingWindow | undefined
  timeZone: string | undefined
  activeTab: string
  pagesLoading: boolean
  pagesThrough: () => Promise<unknown>
  transcriptItems: readonly ArkmeRecordingWorkbenchItem[]
  rawTranscriptItems: readonly ArkmeRecordingWorkbenchItem[]
  visibleTranscriptItems: readonly ArkmeRecordingWorkbenchItem[]
  presentedTranscriptItems: readonly ArkmeRecordingWorkbenchItem[]
  activeOriginKeys: readonly string[] | null
  activeTranscriptSection: ArkmeRecordingDay['transcript'] | undefined
  awaitingServerOriginFilter: boolean
  activeOriginFilterError: string | null
  transcriptInteractionReady: boolean
  candidates: readonly ArkmeRecordingDaySearchCandidate[]
  transcriptSearch: string
  setTranscriptSearch: Dispatch<SetStateAction<string>>
  selectedSearchHit: string | undefined
  setSelectedSearchHit: Dispatch<SetStateAction<string | undefined>>
  searchScrollIntent: number
  setSearchScrollIntent: Dispatch<SetStateAction<number>>
  consumedSearchScrollIntentRef: MutableRefObject<number>
  searchActiveNoMatchRef: MutableRefObject<boolean>
  transcriptRootRef: MutableRefObject<HTMLDivElement | null>
  authUserId: number | undefined
  authEnvironment: string | undefined
  handleResetOrigins: () => void
  clearLocation: () => void
  locateCandidate: (input: { dateStamp: number; startAtMillis: number; identityHash: string; query: string; window?: ArkmeRecordingWindow }) => Promise<void>
  setExportNotice: Dispatch<SetStateAction<string>>
  resetTransientPanels: () => void
}

/** Coordinates precise target resolution, day transcript search matching, hit stepping, and scroll intents. */
export function useRecordingTranscriptSearch(options: UseRecordingTranscriptSearchOptions) {
  const {
    recordingTarget,
    searchTarget,
    fastTarget,
    fastTargetDayStamp,
    retainedCurrent,
    locationKind,
    located,
    locating,
    day,
    dayLoading,
    selectedDate,
    dayWindow,
    timeZone,
    activeTab,
    pagesLoading,
    pagesThrough,
    transcriptItems,
    rawTranscriptItems,
    visibleTranscriptItems,
    presentedTranscriptItems,
    activeOriginKeys,
    activeTranscriptSection,
    awaitingServerOriginFilter,
    activeOriginFilterError,
    transcriptInteractionReady,
    candidates,
    transcriptSearch,
    setTranscriptSearch,
    selectedSearchHit,
    setSelectedSearchHit,
    searchScrollIntent,
    setSearchScrollIntent,
    consumedSearchScrollIntentRef,
    searchActiveNoMatchRef,
    transcriptRootRef,
    authUserId,
    authEnvironment,
    handleResetOrigins,
    clearLocation,
    locateCandidate,
    setExportNotice,
    resetTransientPanels,
  } = options

  const dailyQuery = transcriptSearch.trim()
  const preciseTarget = !searchTarget || retainedCurrent || fastTarget && locationKind === 'unsupported' ? recordingTarget?.segment : undefined
  const preciseTargetDay = recordingTarget !== undefined && (recordingTarget.window ? dateKey(new Date(`${recordingTarget.window.date}T12:00:00`)) : dateKey(timeZone && (recordingTarget.segment || recordingTarget.identityHash) ? recordingCalendarDate(recordingTarget.startAtMillis, timeZone) : new Date(recordingTarget.dateStamp))) === dateKey(selectedDate)
  const consumedPreciseNavTargetRef = useRef<unknown>(undefined)
  const [preciseResolution, setPreciseResolution] = useState<{ target: typeof preciseTarget; items: typeof transcriptItems; item?: ArkmeRecordingWorkbenchItem }>()

  useEffect(() => {
    let cancelled = false
    if (!preciseTarget || !preciseTargetDay) { setPreciseResolution(undefined); return }
    const navPending = consumedPreciseNavTargetRef.current !== recordingTarget
    void resolveRecordingSearchTarget(transcriptItems as ArkmeRecordingWorkbenchItem[], preciseTarget).then(async item => {
      if (cancelled) return
      if (!item && navPending && activeOriginKeys !== null && rawTranscriptItems.length > 0) {
        const hiddenMatch = await resolveRecordingSearchTarget(rawTranscriptItems as ArkmeRecordingWorkbenchItem[], preciseTarget).catch(() => undefined)
        if (!cancelled && hiddenMatch) {
          handleResetOrigins()
          setExportNotice(tr('已自动恢复全部设备来源以定位原文'))
          return
        }
      }
      if (!cancelled) setPreciseResolution({ target: preciseTarget, items: transcriptItems, ...(item ? { item } : {}) })
    }).catch(() => { if (!cancelled) setPreciseResolution({ target: preciseTarget, items: transcriptItems }) })
    return () => { cancelled = true }
  }, [preciseTarget, preciseTargetDay, recordingTarget, transcriptItems, activeOriginKeys, rawTranscriptItems, handleResetOrigins])

  useEffect(() => {
    if (!preciseTarget || !preciseTargetDay || !day?.transcript.viewRef) return
    if (consumedPreciseNavTargetRef.current === recordingTarget) return
    void pagesThrough().catch(() => undefined)
  }, [preciseTarget, preciseTargetDay, recordingTarget, day?.transcript.viewRef, pagesThrough])

  const preciseResolved = preciseResolution?.target === preciseTarget && preciseResolution?.items === transcriptItems
  const preciseItem = preciseTargetDay && preciseResolved ? preciseResolution?.item : undefined
  const preciseUnavailable = consumedPreciseNavTargetRef.current !== recordingTarget && !day?.transcript.nextCursor && !pagesLoading && !awaitingServerOriginFilter && preciseTarget !== undefined && preciseTargetDay && preciseResolved && !dayLoading && day !== undefined && day.dateStamp === selectedDate.getTime() && day.transcript.state !== 'processing' && preciseItem === undefined

  useEffect(() => {
    if (preciseItem === undefined || activeTab !== 'transcript') return
    if (consumedPreciseNavTargetRef.current === recordingTarget) return
    const row = [...(transcriptRootRef.current?.querySelectorAll<HTMLElement>('[data-recording-transcript-item]') ?? [])].find(element => element.dataset.recordingTranscriptItem === preciseItem.itemId)
    if (transcriptRootRef.current && !row) return
    row?.scrollIntoView({ block: 'center' })
    consumedPreciseNavTargetRef.current = recordingTarget
  }, [preciseItem, activeTab, recordingTarget])

  const activeSearchQuery = transcriptSearch.trim()
  const presentedTextDigest = activeSearchQuery === '' ? '' : presentedTranscriptItems.map(item => item.text).join('\0')
  const transcriptMatches = useMemo(
    () => activeSearchQuery === '' ? [] : findRecordingTranscriptMatches(presentedTranscriptItems as ArkmeRecordingWorkbenchItem[], transcriptSearch),
    [activeSearchQuery, transcriptSearch, visibleTranscriptItems, presentedTextDigest],
  )
  const hiddenOriginMatchCount = useMemo(() => {
    if (!dailyQuery || activeOriginKeys === null) return 0
    const allowed = new Set(activeOriginKeys)
    const hiddenItems = rawTranscriptItems.filter(item => item.originKey !== undefined && !allowed.has(item.originKey))
    if (hiddenItems.length === 0) return 0
    return findRecordingTranscriptMatches(hiddenItems, dailyQuery).length
  }, [dailyQuery, activeOriginKeys, rawTranscriptItems])
  const matchesByItem = useMemo(() => {
    const grouped = new Map<string, Array<(typeof transcriptMatches)[number] & { index: number }>>()
    transcriptMatches.forEach((match, index) => { const items = grouped.get(match.itemId) ?? []; items.push({ ...match, index }); grouped.set(match.itemId, items) })
    return grouped
  }, [transcriptMatches])
  const daySearchComplete = activeTranscriptSection?.nextCursor === '' && !awaitingServerOriginFilter && activeOriginFilterError === null && transcriptInteractionReady
  const hits = useMemo(() => recordingTranscriptSearchHits(transcriptItems as ArkmeRecordingWorkbenchItem[], transcriptMatches,
    daySearchComplete ? [] : candidates as ArkmeRecordingDaySearchCandidate[], dailyQuery), [transcriptItems, transcriptMatches, daySearchComplete, candidates, dailyQuery])
  const focusedLocationItem = located?.items.find(item => item.itemId === located.focusItemId)
  const activeSearchHit = hits.find(hit => hit.key === selectedSearchHit)
    ?? (focusedLocationItem?.searchIdentityHash ? hits.find(hit => hit.identityHash === focusedLocationItem.searchIdentityHash) : undefined)
    ?? hits[0]
  const activeMatchIndex = activeSearchHit?.matchIndex ?? -1
  searchActiveNoMatchRef.current = dailyQuery !== '' && activeMatchIndex < 0
  const searchPosition = activeSearchHit ? hits.indexOf(activeSearchHit) + 1 : 0

  const moveSearch = useCallback((hit: RecordingTranscriptSearchHit | undefined) => {
    if (!hit) return
    setSelectedSearchHit(hit.key)
    if (hit.matchIndex !== undefined) {
      clearLocation()
      setSearchScrollIntent(v => v + 1)
      return
    }
    if (hit.identityHash) void locateCandidate({ dateStamp: selectedDate.getTime(), startAtMillis: hit.startAtMillis, identityHash: hit.identityHash, query: dailyQuery, ...(dayWindow ? { window: dayWindow } : {}) })
  }, [clearLocation, locateCandidate, selectedDate, dailyQuery, dayWindow])

  useEffect(() => {
    if (!fastTarget && !located && !locating && !selectedSearchHit && activeSearchHit && activeSearchHit.matchIndex === undefined) {
      moveSearch(activeSearchHit)
    }
  }, [fastTarget, located, locating, selectedSearchHit, activeSearchHit, moveSearch])

  useEffect(() => {
    setTranscriptSearch(activeTab === 'transcript' && fastTargetDayStamp === selectedDate.getTime() ? fastTarget?.transcriptSearchQuery ?? '' : '')
    setSelectedSearchHit(undefined)
    resetTransientPanels()
  }, [selectedDate, activeTab, authUserId, authEnvironment, fastTarget])

  useEffect(() => {
    if (searchScrollIntent <= consumedSearchScrollIntentRef.current) return
    if (dailyQuery === '') {
      consumedSearchScrollIntentRef.current = searchScrollIntent
      return
    }
    if (located || locating || (fastTarget && !selectedSearchHit)) return
    if (activeMatchIndex < 0) {
      if (daySearchComplete) {
        consumedSearchScrollIntentRef.current = searchScrollIntent
      }
      return
    }
    consumedSearchScrollIntentRef.current = searchScrollIntent
    transcriptRootRef.current?.querySelector(`[data-recording-match="${String(activeMatchIndex)}"]`)?.scrollIntoView({ block: 'center' })
  }, [searchScrollIntent, dailyQuery, activeMatchIndex, activeSearchHit?.key, daySearchComplete, located, locating, fastTarget, selectedSearchHit])

  return {
    preciseItem,
    preciseUnavailable,
    hiddenOriginMatchCount,
    matchesByItem,
    daySearchComplete,
    hits,
    focusedLocationItem,
    activeSearchHit,
    activeMatchIndex,
    searchPosition,
    moveSearch,
  }
}
