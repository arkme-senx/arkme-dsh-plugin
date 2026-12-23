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
  originFilterSynced: boolean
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

  // Preserve the currently displayed locally-filtered transcript whenever a complete single-page
  // day transitions to multi-page (nextCursor !== '') under the same active origin filter.
  // Seeding serverFilteredPage from this snapshot avoids a loading-skeleton flash, keeps active
  // playback & scroll anchor alive, restores past the old local boundary before commit, and
  // opts transient server-filter failures directly into bounded backoff recovery.
  const lastDisplayedLocalFilterRef = useRef<{
    scope: string
    filterKey: string
    page: ArkmeRecordingDay['transcript']
  }>()
  const localFilteredSnapshot = useMemo(() => {
    if (activeOriginKeys === null || day?.transcript.state !== 'ready' || day.transcript.nextCursor !== '') {
      return undefined
    }
    return {
      scope: dayScope,
      filterKey: originFilterKey,
      page: {
        ...day.transcript,
        items: filterItemsByOrigin(day.transcript.items),
      },
    }
  }, [activeOriginKeys, day?.transcript, dayScope, originFilterKey, filterItemsByOrigin])
  if (localFilteredSnapshot) {
    lastDisplayedLocalFilterRef.current = localFilteredSnapshot
  } else if (
    activeOriginKeys === null
    || lastDisplayedLocalFilterRef.current?.scope !== dayScope
    || lastDisplayedLocalFilterRef.current?.filterKey !== originFilterKey
  ) {
    lastDisplayedLocalFilterRef.current = undefined
  }

  const needsServerOriginFilter = activeOriginKeys !== null
    && day?.transcript.nextCursor !== ''
    && day?.transcript.state === 'ready'
  const hasServerFiltered = needsServerOriginFilter
    && filteredTranscript?.scope === dayScope
    && filteredTranscript.filterKey === originFilterKey
  const seededLocalFilter = needsServerOriginFilter
    && !hasServerFiltered
    && lastDisplayedLocalFilterRef.current?.scope === dayScope
    && lastDisplayedLocalFilterRef.current?.filterKey === originFilterKey
    ? lastDisplayedLocalFilterRef.current.page
    : undefined
  const serverFilteredPage = hasServerFiltered
    ? filteredTranscript.page
    : seededLocalFilter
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
  const originFilterSynced = !needsServerOriginFilter || (
    hasServerFiltered
    && filteredTranscript.baseViewRef === dayViewRef
    && filteredTranscript.basePresentationRef === dayPresentationRef
    && activeOriginFilterError === null
    && activeOriginRefreshError === null
    && !originFilterLoading
  )
  const dayWindow = day?.transcript.window
  const dayWindowKey = dayWindow
    ? `${String(dayWindow.dateStamp)}:${String(dayWindow.endStamp)}:${dayWindow.timeZone}:${dayWindow.date}`
    : ''
  const dayVersionRef = day?.transcript.versionRef
  const daySnapshotRef = useRef({ viewRef: dayViewRef, presentationRef: dayPresentationRef })
  daySnapshotRef.current = { viewRef: dayViewRef, presentationRef: dayPresentationRef }
  const latestRefreshInputRef = useRef({
    dayViewRef,
    dayPresentationRef,
    originFilterRetryToken,
    dayWindow,
  })
  latestRefreshInputRef.current = {
    dayViewRef,
    dayPresentationRef,
    originFilterRetryToken,
    dayWindow,
  }
  const triggerOriginRefreshRef = useRef<(() => void) | undefined>(undefined)

  // Bind filteredPages to dayScope (not pageScope/activeTab) so switching tabs never aborts an
  // in-flight prefix restore or swallows a refresh error behind an unchanged canQueryServerOrigin.
  const filteredPages = useRecordingTranscriptPages(
    serverFilteredPage,
    `${dayScope}:origin:${originFilterKey}`,
    transcript => {
      onBeforeFilteredPageCommitRef.current()
      setOriginFilterError(undefined)
      lastDisplayedLocalFilterRef.current = undefined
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

  // Single per-(scope, originFilter, windowKey, versionRef) owner for server-filtered transcript
  // reads: stabilized on primitive dayWindowKey and coalesced across viewRef/presentationRef/retry
  // updates so continuous SSE wakes or fresh dayWindow object identities never abort an in-flight
  // origin-filter refresh.
  useEffect(() => {
    const requestedOriginKeys = activeOriginKeysRef.current
    if (!needsServerOriginFilter || !requestedOriginKeys || dayDateStamp === undefined || daySource === undefined) {
      triggerOriginRefreshRef.current = undefined
      setFilteredTranscript(undefined)
      setOriginFilterError(undefined)
      setOriginFilterLoading(false)
      return
    }
    if (!canQueryServerOrigin) {
      triggerOriginRefreshRef.current = undefined
      setOriginFilterLoading(false)
      return
    }
    const controller = new AbortController()
    let debounceTimer: ReturnType<typeof setTimeout> | undefined
    let retryTimer: ReturnType<typeof setTimeout> | undefined
    let inFlight = false
    let attempts = 0
    let failedKey = ''
    const hasExistingCommitted = () => (
      filteredTranscriptRef.current?.scope === dayScope
      && filteredTranscriptRef.current.filterKey === originFilterKey
    )
    let syncedBase: { viewRef: string | undefined; presentationRef: string | undefined } | undefined = hasExistingCommitted()
      ? {
        viewRef: filteredTranscriptRef.current?.baseViewRef,
        presentationRef: filteredTranscriptRef.current?.basePresentationRef,
      }
      : undefined
    const hasSeededLocal = () => (
      !hasExistingCommitted()
      && lastDisplayedLocalFilterRef.current?.scope === dayScope
      && lastDisplayedLocalFilterRef.current.filterKey === originFilterKey
    )
    const hasExistingVisible = () => hasExistingCommitted() || hasSeededLocal()
    const canRunNow = () => (
      !controller.signal.aborted
      && (typeof document === 'undefined' || document.visibilityState !== 'hidden')
      && (typeof navigator === 'undefined' || navigator.onLine !== false)
    )
    const needsRun = () => {
      const latest = latestRefreshInputRef.current
      const isExplicitRetry = latest.originFilterRetryToken !== lastOriginRetryTokenRef.current
      if (syncedBase !== undefined && !isExplicitRetry
        && syncedBase.viewRef === latest.dayViewRef
        && syncedBase.presentationRef === latest.dayPresentationRef) {
        return false
      }
      return true
    }
    const scheduleRecovery = () => {
      // Bounded visibility/online-gated recovery when a background refresh of an already-visible
      // multi-page origin filter (either committed or transitioned from a complete local filter)
      // fails transiently, so newly completed recordings converge without losing filter/anchor/playback.
      if (!hasExistingVisible() || !canRunNow() || retryTimer !== undefined) return
      attempts += 1
      const delayMs = attempts <= 4 ? Math.min(24_000, 3_000 * (2 ** (attempts - 1))) : 60_000
      retryTimer = setTimeout(() => {
        retryTimer = undefined
        void run()
      }, delayMs)
    }
    const run = async () => {
      if (inFlight || controller.signal.aborted) return
      if (!needsRun()) {
        setOriginFilterLoading(false)
        return
      }
      const snap = { ...latestRefreshInputRef.current }
      const existing = hasExistingCommitted()
      const seeded = hasSeededLocal()
      const isExplicitRetry = snap.originFilterRetryToken !== lastOriginRetryTokenRef.current
      const existingItemCount = existing
        ? (filteredTranscriptRef.current?.page.items.length ?? 0)
        : seeded
          ? (lastDisplayedLocalFilterRef.current?.page.items.length ?? 0)
          : 0
      inFlight = true
      setOriginFilterError(undefined)
      setOriginFilterLoading(true)
      try {
        const page = await callArkme<ArkmeRecordingDay['transcript']>('recordings.transcript.page', {
          dateStamp: dayDateStamp,
          source: daySource,
          originKeys: requestedOriginKeys,
          ...(snap.dayWindow ? { window: snap.dayWindow } : {}),
          ...(dayVersionRef ? { versionRef: dayVersionRef } : {}),
        }, controller.signal)
        if (controller.signal.aborted) return
        if ((existing || seeded) && existingItemCount > 0) {
          await filteredPages.refresh(
            page,
            controller.signal,
            seeded || (isExplicitRetry && page.retainedSnapshot === true),
          )
          if (controller.signal.aborted) return
          lastDisplayedLocalFilterRef.current = undefined
          setFilteredTranscript(current => current && current.scope === dayScope && current.filterKey === originFilterKey
            ? {
              ...current,
              ...(snap.dayViewRef !== undefined ? { baseViewRef: snap.dayViewRef } : {}),
              ...(snap.dayPresentationRef !== undefined ? { basePresentationRef: snap.dayPresentationRef } : {}),
            }
            : current)
        } else {
          onBeforeFilteredPageCommitRef.current()
          lastDisplayedLocalFilterRef.current = undefined
          setFilteredTranscript({
            scope: dayScope,
            filterKey: originFilterKey,
            ...(snap.dayViewRef !== undefined ? { baseViewRef: snap.dayViewRef } : {}),
            ...(snap.dayPresentationRef !== undefined ? { basePresentationRef: snap.dayPresentationRef } : {}),
            page,
          })
        }
        // Only consume the explicit retry token after completion so switching away mid-retry
        // cleanly resumes the refresh upon returning to the transcript tab.
        syncedBase = { viewRef: snap.dayViewRef, presentationRef: snap.dayPresentationRef }
        attempts = 0
        failedKey = ''
        lastOriginRetryTokenRef.current = snap.originFilterRetryToken
        setOriginFilterError(undefined)
        setOriginFilterLoading(false)
      } catch (error) {
        if (controller.signal.aborted) return
        setOriginFilterLoading(false)
        failedKey = `${snap.dayViewRef ?? ''}:${snap.dayPresentationRef ?? ''}:${String(snap.originFilterRetryToken)}`
        if (!(error instanceof RecordingViewUpdating)) {
          setOriginFilterError({
            scope: dayScope,
            filterKey: originFilterKey,
            message: formatErrorRef.current(error) || tr('按设备来源筛选失败，请稍后重试'),
          })
        }
        scheduleRecovery()
      } finally {
        inFlight = false
      }
    }
    triggerOriginRefreshRef.current = () => {
      if (inFlight || controller.signal.aborted) return
      const latest = latestRefreshInputRef.current
      const isExplicitRetry = latest.originFilterRetryToken !== lastOriginRetryTokenRef.current
      if (debounceTimer !== undefined && !isExplicitRetry) return
      const latestKey = `${latest.dayViewRef ?? ''}:${latest.dayPresentationRef ?? ''}:${String(latest.originFilterRetryToken)}`
      if (!isExplicitRetry && retryTimer !== undefined && latestKey === failedKey) return
      if (!needsRun()) return
      if (debounceTimer !== undefined) { clearTimeout(debounceTimer); debounceTimer = undefined }
      if (retryTimer !== undefined) { clearTimeout(retryTimer); retryTimer = undefined }
      attempts = 0
      void run()
    }
    const onResume = () => {
      if (!inFlight && hasExistingVisible() && attempts > 0 && canRunNow() && needsRun()) {
        if (retryTimer !== undefined) { clearTimeout(retryTimer); retryTimer = undefined }
        attempts = 0
        void run()
      }
    }
    const onVisibility = () => {
      if (canRunNow()) onResume()
      else if (retryTimer !== undefined) { clearTimeout(retryTimer); retryTimer = undefined }
    }
    if (typeof document !== 'undefined') document.addEventListener('visibilitychange', onVisibility)
    if (typeof window !== 'undefined') window.addEventListener('online', onResume)
    if (needsRun()) {
      const initialExisting = hasExistingVisible()
      const initialRetry = latestRefreshInputRef.current.originFilterRetryToken !== lastOriginRetryTokenRef.current
      setOriginFilterError(undefined)
      setOriginFilterLoading(true)
      debounceTimer = setTimeout(() => { debounceTimer = undefined; void run() }, initialExisting || initialRetry ? 0 : 180)
    } else {
      setOriginFilterLoading(false)
    }
    return () => {
      triggerOriginRefreshRef.current = undefined
      if (debounceTimer !== undefined) clearTimeout(debounceTimer)
      if (retryTimer !== undefined) clearTimeout(retryTimer)
      if (typeof document !== 'undefined') document.removeEventListener('visibilitychange', onVisibility)
      if (typeof window !== 'undefined') window.removeEventListener('online', onResume)
      controller.abort()
    }
  }, [
    canQueryServerOrigin,
    needsServerOriginFilter,
    dayScope,
    originFilterKey,
    dayDateStamp,
    daySource,
    dayWindowKey,
    dayVersionRef,
    filteredPages.refresh,
  ])

  useEffect(() => {
    triggerOriginRefreshRef.current?.()
  }, [dayViewRef, dayPresentationRef, originFilterRetryToken, filteredTranscript])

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
    originFilterSynced,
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
