// PARITY_SPEC: docs/feature-parity/audio-source-traceability.md (跨端对齐必读：录音来源追溯 Host 加密令牌、脱敏与展示契约)
import { useCallback, useEffect, useMemo, useRef, useState, type RefObject } from 'react'
import type { ArkmeRecordingOriginSummary } from '../../recording-origin-shared.js'
import type { ArkmeRecordingDay, ArkmeRecordingWorkbenchItem } from '../../types.js'
import { callArkme } from '../api.js'
import { tr } from '../locale.js'
import {
  buildOriginVisualMap,
  recordingOriginsEqual,
  resolveOriginDisplayMode,
  soloOriginVisibility,
  toggleOriginVisibility,
  type RecordingOriginDisplayMode,
  type RecordingOriginVisual,
} from './recording-origin-presentation.js'
import { RecordingViewUpdating } from '../../recording-transcript-page.js'
import { useRecordingTranscriptPages } from './useRecordingTranscriptPages.js'

export interface UseRecordingOriginFilterParams {
  active: boolean
  activeTab: 'transcript' | 'summary' | 'timeline' | 'files'
  day: ArkmeRecordingDay | undefined
  dayScope: string
  detailSectionRef: RefObject<HTMLElement | null>
  onBeforeOriginChange(): void
  onBeforeFilteredPageCommit(): void
  formatError(error: unknown): string
}

export interface UseRecordingOriginFilterResult {
  dayOrigins: readonly ArkmeRecordingOriginSummary[] | undefined
  originDisplayMode: RecordingOriginDisplayMode
  originVisuals: { list: RecordingOriginVisual[]; byKey: Map<string, RecordingOriginVisual> }
  allOriginKeys: string[]
  originSlotByKey: Map<string, string>
  activeOriginKeys: readonly string[] | null
  originFilterKey: string
  originFilterLoading: boolean
  activeOriginFilterError: string | null
  activeOriginRefreshError: string | null
  awaitingServerOriginFilter: boolean
  needsServerOriginFilter: boolean
  serverFilteredPage: ArkmeRecordingDay['transcript'] | undefined
  filteredPages: ReturnType<typeof useRecordingTranscriptPages>
  handleHoverOriginSlot(slot: string | null): void
  handleToggleOrigin(originKey: string): void
  handleSoloOrigin(originKey: string): void
  handleResetOrigins(): void
  retryOriginFilter(): void
  filterItemsByOrigin(items: readonly ArkmeRecordingWorkbenchItem[]): ArkmeRecordingWorkbenchItem[]
}

/**
 * Cohesive owner for day-level recording origin visuals, hover highlighting,
 * stale-selection pruning, client/server filtering, and pagination.
 * Stabilizes `dayOrigins` structurally so 3s polling refreshes never cascade
 * needless React recomputations when the origin catalog has not changed.
 */
export function useRecordingOriginFilter({
  active,
  activeTab,
  day,
  dayScope,
  detailSectionRef,
  onBeforeOriginChange,
  onBeforeFilteredPageCommit,
  formatError,
}: UseRecordingOriginFilterParams): UseRecordingOriginFilterResult {
  const onBeforeOriginChangeRef = useRef(onBeforeOriginChange)
  onBeforeOriginChangeRef.current = onBeforeOriginChange
  const onBeforeFilteredPageCommitRef = useRef(onBeforeFilteredPageCommit)
  onBeforeFilteredPageCommitRef.current = onBeforeFilteredPageCommit
  const formatErrorRef = useRef(formatError)
  formatErrorRef.current = formatError

  // Structurally stabilize dayOrigins so identical catalogs returned by 3s polling
  // preserve reference equality across originVisuals, originSlotByKey, and activeOriginKeys.
  const rawDayOrigins = day?.transcript.origins
  const stableOriginsRef = useRef<readonly ArkmeRecordingOriginSummary[] | undefined>(rawDayOrigins)
  if (!recordingOriginsEqual(stableOriginsRef.current, rawDayOrigins)) {
    stableOriginsRef.current = rawDayOrigins
  }
  const dayOrigins = stableOriginsRef.current

  const handleHoverOriginSlot = useCallback((slot: string | null) => {
    const element = detailSectionRef.current
    if (!element) return
    if (slot) element.setAttribute('data-hovered-origin', slot)
    else element.removeAttribute('data-hovered-origin')
  }, [detailSectionRef])

  const originDisplayMode = resolveOriginDisplayMode(dayOrigins)
  const originVisuals = useMemo(() => buildOriginVisualMap(dayOrigins), [dayOrigins])
  const allOriginKeys = useMemo(() => originVisuals.list.map(item => item.origin.originKey), [originVisuals])
  const originSlotByKey = useMemo(
    () => new Map(originVisuals.list.map(item => [item.origin.originKey, item.slot])),
    [originVisuals],
  )

  const [selectedOriginState, setSelectedOriginState] = useState<{ scope: string; keys: readonly string[] | null }>({
    scope: '',
    keys: null,
  })
  const rawSelectedOriginKeys = selectedOriginState.scope === dayScope ? selectedOriginState.keys : null
  const activeOriginKeys = useMemo(() => {
    if (rawSelectedOriginKeys === null || allOriginKeys.length <= 1) return null
    const valid = rawSelectedOriginKeys.filter(key => allOriginKeys.includes(key))
    if (valid.length === 0 || valid.length >= allOriginKeys.length) return null
    return valid
  }, [rawSelectedOriginKeys, allOriginKeys])
  const originFilterKey = activeOriginKeys ? activeOriginKeys.join('\0') : ''
  const originCatalogKey = allOriginKeys.join('\0')

  // Reset scope on day switch (so Day 1 -> Day 2 -> Day 1 never resurrects a stale filter)
  // and prune/clear vanished origin keys whenever live deletions shrink origins.
  useEffect(() => {
    setSelectedOriginState(current => {
      if (current.scope !== dayScope) {
        return { scope: dayScope, keys: null }
      }
      if (day?.transcript.state !== 'ready' && day?.transcript.state !== 'empty') return current
      if (current.keys === null) return current
      if (allOriginKeys.length <= 1) return { scope: dayScope, keys: null }
      const valid = current.keys.filter(key => allOriginKeys.includes(key))
      if (valid.length === 0 || valid.length >= allOriginKeys.length) return { scope: dayScope, keys: null }
      return valid.length === current.keys.length ? current : { scope: dayScope, keys: valid }
    })
  }, [day?.transcript.state, dayScope, allOriginKeys])

  const setActiveOriginKeys = useCallback((next: readonly string[] | null) => {
    onBeforeOriginChangeRef.current()
    setSelectedOriginState({ scope: dayScope, keys: next })
  }, [dayScope])

  const handleToggleOrigin = useCallback((originKey: string) => {
    setActiveOriginKeys(toggleOriginVisibility(activeOriginKeys, allOriginKeys, originKey))
  }, [activeOriginKeys, allOriginKeys, setActiveOriginKeys])

  const handleSoloOrigin = useCallback((originKey: string) => {
    setActiveOriginKeys(soloOriginVisibility(activeOriginKeys, allOriginKeys, originKey))
  }, [activeOriginKeys, allOriginKeys, setActiveOriginKeys])

  const handleResetOrigins = useCallback(() => {
    setActiveOriginKeys(null)
  }, [setActiveOriginKeys])

  useEffect(() => {
    handleHoverOriginSlot(null)
    return () => { handleHoverOriginSlot(null) }
  }, [dayScope, originFilterKey, originCatalogKey, activeTab, handleHoverOriginSlot])

  const filterItemsByOrigin = useCallback((items: readonly ArkmeRecordingWorkbenchItem[]) => {
    if (activeOriginKeys === null) return [...items]
    const allowed = new Set(activeOriginKeys)
    // Match timeline/files exemption consistently: rows whose origin is missing (legacy/in-flight) stay visible.
    return items.filter(item => item.originKey === undefined || allowed.has(item.originKey))
  }, [activeOriginKeys])

  const [filteredTranscript, setFilteredTranscript] = useState<{
    scope: string
    filterKey: string
    baseViewRef?: string
    basePresentationRef?: string
    page: ArkmeRecordingDay['transcript']
  }>()
  const filteredTranscriptRef = useRef(filteredTranscript)
  filteredTranscriptRef.current = filteredTranscript
  const activeOriginKeysRef = useRef(activeOriginKeys)
  activeOriginKeysRef.current = activeOriginKeys
  const [originFilterLoading, setOriginFilterLoading] = useState(false)
  const [originFilterError, setOriginFilterError] = useState<{ scope: string; filterKey: string; message: string }>()
  const [originFilterRetryToken, setOriginFilterRetryToken] = useState(0)
  const lastOriginRetryTokenRef = useRef(0)

  const needsServerOriginFilter = activeOriginKeys !== null
    && day?.transcript.nextCursor !== ''
    && day?.transcript.state === 'ready'
  const serverFilteredPage = needsServerOriginFilter
    && filteredTranscript?.scope === dayScope
    && filteredTranscript.filterKey === originFilterKey
    ? filteredTranscript.page
    : undefined
  const activeOriginFilterError = needsServerOriginFilter
    && !serverFilteredPage
    && originFilterError?.scope === dayScope
    && originFilterError.filterKey === originFilterKey
    ? originFilterError.message
    : null
  const activeOriginRefreshError = needsServerOriginFilter
    && serverFilteredPage !== undefined
    && originFilterError?.scope === dayScope
    && originFilterError.filterKey === originFilterKey
    ? originFilterError.message
    : null
  const awaitingServerOriginFilter = needsServerOriginFilter && !serverFilteredPage && activeOriginFilterError === null

  const dayDateStamp = day?.transcript.dateStamp
  const daySource = day?.transcript.transcriptSource
  const dayViewRef = day?.transcript.viewRef
  const dayPresentationRef = day?.transcript.presentationRef
  const dayWindow = day?.transcript.window
  const dayVersionRef = day?.transcript.versionRef
  const daySnapshotRef = useRef({ viewRef: dayViewRef, presentationRef: dayPresentationRef })
  daySnapshotRef.current = { viewRef: dayViewRef, presentationRef: dayPresentationRef }

  // Bind filteredPages to dayScope (not pageScope/activeTab) so switching tabs never aborts an
  // in-flight prefix restore or swallows a refresh error behind an unchanged canQueryServerOrigin.
  const filteredPages = useRecordingTranscriptPages(
    serverFilteredPage,
    `${dayScope}:origin:${originFilterKey}`,
    transcript => {
      onBeforeFilteredPageCommitRef.current()
      setOriginFilterError(undefined)
      setFilteredTranscript(current => ({
        scope: dayScope,
        filterKey: originFilterKey,
        ...(current?.scope === dayScope && current.filterKey === originFilterKey
          ? {
            ...(current.baseViewRef !== undefined ? { baseViewRef: current.baseViewRef } : {}),
            ...(current.basePresentationRef !== undefined ? { basePresentationRef: current.basePresentationRef } : {}),
          }
          : {
            ...(daySnapshotRef.current.viewRef !== undefined ? { baseViewRef: daySnapshotRef.current.viewRef } : {}),
            ...(daySnapshotRef.current.presentationRef !== undefined ? { basePresentationRef: daySnapshotRef.current.presentationRef } : {}),
          }),
        page: transcript,
      }))
    },
    activeOriginKeys,
  )

  const retryOriginFilter = useCallback(() => {
    setOriginFilterError(undefined)
    setOriginFilterRetryToken(value => value + 1)
  }, [])

  // Only query server-filtered transcript pages while the transcript tab is active
  // (ArkmeRecordingFiles filters client-side; cross-tab timeline jumps switch to transcript first).
  const canQueryServerOrigin = active && activeTab === 'transcript' && needsServerOriginFilter

  useEffect(() => {
    const requestedOriginKeys = activeOriginKeysRef.current
    if (!needsServerOriginFilter || !requestedOriginKeys || dayDateStamp === undefined || daySource === undefined) {
      setFilteredTranscript(undefined)
      setOriginFilterError(undefined)
      setOriginFilterLoading(false)
      return
    }
    if (!canQueryServerOrigin) {
      setOriginFilterLoading(false)
      return
    }
    const existingForFilter = filteredTranscriptRef.current?.scope === dayScope
      && filteredTranscriptRef.current.filterKey === originFilterKey
    const isExplicitRetry = originFilterRetryToken !== lastOriginRetryTokenRef.current
    if (existingForFilter && !isExplicitRetry
      && filteredTranscriptRef.current?.baseViewRef === dayViewRef
      && filteredTranscriptRef.current?.basePresentationRef === dayPresentationRef) {
      setOriginFilterLoading(false)
      return
    }
    const controller = new AbortController()
    setOriginFilterError(undefined)
    setOriginFilterLoading(true)
    const timer = setTimeout(() => {
      void callArkme<ArkmeRecordingDay['transcript']>('recordings.transcript.page', {
        dateStamp: dayDateStamp,
        source: daySource,
        originKeys: requestedOriginKeys,
        ...(dayWindow ? { window: dayWindow } : {}),
        ...(dayVersionRef ? { versionRef: dayVersionRef } : {}),
      }, controller.signal).then(async page => {
        if (controller.signal.aborted) return
        if (existingForFilter && filteredTranscriptRef.current?.page.items.length) {
          await filteredPages.refresh(page, controller.signal, isExplicitRetry && page.retainedSnapshot === true)
          if (controller.signal.aborted) return
          setFilteredTranscript(current => current && current.scope === dayScope && current.filterKey === originFilterKey
            ? {
              ...current,
              ...(dayViewRef !== undefined ? { baseViewRef: dayViewRef } : {}),
              ...(dayPresentationRef !== undefined ? { basePresentationRef: dayPresentationRef } : {}),
            }
            : current)
        } else {
          onBeforeFilteredPageCommitRef.current()
          setFilteredTranscript({
            scope: dayScope,
            filterKey: originFilterKey,
            ...(dayViewRef !== undefined ? { baseViewRef: dayViewRef } : {}),
            ...(dayPresentationRef !== undefined ? { basePresentationRef: dayPresentationRef } : {}),
            page,
          })
        }
        // Only consume the explicit retry token after completion so switching away mid-retry
        // cleanly resumes the refresh upon returning to the transcript tab.
        lastOriginRetryTokenRef.current = originFilterRetryToken
        setOriginFilterError(undefined)
        setOriginFilterLoading(false)
      }).catch(error => {
        if (controller.signal.aborted) return
        setOriginFilterLoading(false)
        if (!(error instanceof RecordingViewUpdating)) {
          setOriginFilterError({
            scope: dayScope,
            filterKey: originFilterKey,
            message: formatErrorRef.current(error) || tr('按设备来源筛选失败，请稍后重试'),
          })
        }
      })
    }, existingForFilter || isExplicitRetry ? 0 : 180)
    return () => {
      clearTimeout(timer)
      controller.abort()
    }
  }, [
    canQueryServerOrigin,
    needsServerOriginFilter,
    dayScope,
    originFilterKey,
    originFilterRetryToken,
    dayDateStamp,
    daySource,
    dayViewRef,
    dayPresentationRef,
    dayWindow,
    dayVersionRef,
    filteredPages.refresh,
  ])

  return {
    dayOrigins,
    originDisplayMode,
    originVisuals,
    allOriginKeys,
    originSlotByKey,
    activeOriginKeys,
    originFilterKey,
    originFilterLoading,
    activeOriginFilterError,
    activeOriginRefreshError,
    awaitingServerOriginFilter,
    needsServerOriginFilter,
    serverFilteredPage,
    filteredPages,
    handleHoverOriginSlot,
    handleToggleOrigin,
    handleSoloOrigin,
    handleResetOrigins,
    retryOriginFilter,
    filterItemsByOrigin,
  }
}
