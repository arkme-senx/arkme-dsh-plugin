import { useEffect, useRef, useState, type Dispatch, type MutableRefObject, type SetStateAction } from 'react'
import type { RecordingEntityOccurrence } from '../../recording-entity-contract.js'
import type { ArkmeRecordingDay, ArkmeRecordingWorkbenchItem } from '../../types.js'
import { tr } from '../locale.js'
import { arkmeUi } from '../ui-controller.js'
import type { SpeechSource } from './RecordingSpeechStatistics.js'
import type { RecordingDayView } from './recording-day-cache.js'
import type { RecordingPlaybackController } from './useRecordingPlayback.js'
import type { useRecordingTranscriptSeek } from './useRecordingTranscriptSeek.js'

export interface UseRecordingTranscriptNavigationOptions {
  dayScope: string
  dayScopeRef: MutableRefObject<string>
  selectedDate: Date
  activeTab: RecordingDayView['tab']
  dayRef: MutableRefObject<ArkmeRecordingDay | undefined>
  seekScopeRef: MutableRefObject<string>
  seekWindowRef: MutableRefObject<ReturnType<typeof useRecordingTranscriptSeek> | undefined>
  originSpeakerSyncRef: MutableRefObject<{
    activeOriginKeys: readonly string[] | null
    needsServerOriginFilter: boolean
    originFilterKey: string
    serverFilteredPage?: ArkmeRecordingDay['transcript']
  }>
  originFilterKey: string
  activeOriginKeys: readonly string[] | null
  activeOriginFilterError: string | null
  awaitingServerOriginFilter: boolean
  serverFilteredPage: ArkmeRecordingDay['transcript'] | undefined
  transcriptItems: readonly ArkmeRecordingWorkbenchItem[]
  rawTranscriptItems: readonly ArkmeRecordingWorkbenchItem[]
  visibleTranscriptItems: readonly ArkmeRecordingWorkbenchItem[]
  entitiesScope: string
  entitiesVersion: string | undefined
  transcriptRootRef: MutableRefObject<HTMLDivElement | null>
  playback: RecordingPlaybackController
  pagesThrough: (targetAtMillis?: number) => Promise<ArkmeRecordingDay['transcript'] | undefined>
  filteredPagesThrough: (targetAtMillis?: number) => Promise<ArkmeRecordingDay['transcript'] | undefined>
  activePagesThrough: (targetAtMillis?: number) => Promise<ArkmeRecordingDay['transcript'] | undefined>
  activePagesNext: () => Promise<ArkmeRecordingDay['transcript'] | undefined>
  filterItemsByOrigin: (items: readonly ArkmeRecordingWorkbenchItem[]) => ArkmeRecordingWorkbenchItem[]
  handleResetOrigins: () => void
  clearLocation: () => void
  setSelectedSearchHit: Dispatch<SetStateAction<string | undefined>>
  setActiveTab: (tab: RecordingDayView['tab']) => void
  setSelectionMode: Dispatch<SetStateAction<boolean>>
  setEntityFocus: Dispatch<SetStateAction<{ scope: string; version: string; key: string; occurrence: RecordingEntityOccurrence } | undefined>>
  setExportNotice: Dispatch<SetStateAction<string>>
  setSpeechScope: Dispatch<SetStateAction<string>>
}

/** Owns entity location, speech-source jumps, timeline click/seek coordination, and transcript scroll navigation. */
export function useRecordingTranscriptNavigation(options: UseRecordingTranscriptNavigationOptions) {
  const {
    dayScope,
    dayScopeRef,
    selectedDate,
    activeTab,
    dayRef,
    seekScopeRef,
    seekWindowRef,
    originSpeakerSyncRef,
    originFilterKey,
    activeOriginKeys,
    activeOriginFilterError,
    awaitingServerOriginFilter,
    serverFilteredPage,
    transcriptItems,
    rawTranscriptItems,
    visibleTranscriptItems,
    entitiesScope,
    entitiesVersion,
    transcriptRootRef,
    playback,
    pagesThrough,
    filteredPagesThrough,
    activePagesThrough,
    activePagesNext,
    filterItemsByOrigin,
    handleResetOrigins,
    clearLocation,
    setSelectedSearchHit,
    setActiveTab,
    setSelectionMode,
    setEntityFocus,
    setExportNotice,
    setSpeechScope,
  } = options

  const entityLocationScope = useRef({ scope: entitiesScope, version: entitiesVersion })
  entityLocationScope.current = { scope: entitiesScope, version: entitiesVersion }

  const pendingTimelineActionRef = useRef<{
    time: number
    kind: 'navigate' | 'select' | 'toggle'
    select: boolean
    target?: { sessionKey: string; itemId?: string }
    dayScope: string
    originFilterKey: string
  }>()

  const [transcriptNavigation, setTranscriptNavigation] = useState<{ dateStamp: number; itemId: string; sequence: number }>()
  useEffect(() => {
    setTranscriptNavigation(undefined)
    pendingTimelineActionRef.current = undefined
    setExportNotice('')
  }, [dayScope])

  const locateEntity = async (occurrence: RecordingEntityOccurrence, key: string): Promise<boolean> => {
    const target = occurrence.target
    const requested = entityLocationScope.current
    if (!target || !requested.version) return false
    const requestedDay = dayScopeRef.current
    const page = await pagesThrough(occurrence.startAtMillis)
    if (dayScopeRef.current !== requestedDay || entityLocationScope.current.scope !== requested.scope
      || entityLocationScope.current.version !== requested.version) return false
    const item = page?.items.find(item => item.searchIdentityHash === target.identityHash && item.searchVersion === target.transcriptVersion && item.transcriptSource === target.transcriptSource && Array.from(item.text).slice(target.start, target.start + target.length).join('') === occurrence.observedText)
    if (!item) return false
    const latestOrigin = originSpeakerSyncRef.current
    if (latestOrigin.activeOriginKeys !== null && item.originKey !== undefined && !latestOrigin.activeOriginKeys.includes(item.originKey)) {
      handleResetOrigins()
      setExportNotice(tr('已自动恢复全部设备来源以定位原文'))
    } else if (latestOrigin.activeOriginKeys !== null && latestOrigin.needsServerOriginFilter) {
      if (latestOrigin.serverFilteredPage) {
        const filtered = await filteredPagesThrough(occurrence.startAtMillis).catch(() => undefined)
        if (dayScopeRef.current !== requestedDay || entityLocationScope.current.scope !== requested.scope
          || entityLocationScope.current.version !== requested.version) return false
        const afterFiltered = originSpeakerSyncRef.current
        if (afterFiltered.activeOriginKeys !== null) {
          const excludedByOrigin = item.originKey !== undefined && !afterFiltered.activeOriginKeys.includes(item.originKey)
          const missingFromServerPage = afterFiltered.needsServerOriginFilter
            && !filtered?.items.some(candidate => candidate.itemId === item.itemId)
          if (excludedByOrigin || missingFromServerPage) {
            handleResetOrigins()
            setExportNotice(tr('已自动恢复全部设备来源以定位原文'))
          }
        }
      } else {
        handleResetOrigins()
        setExportNotice(tr('已自动恢复全部设备来源以定位原文'))
      }
    }
    setEntityFocus({ scope: requested.scope, version: requested.version, key, occurrence })
    setActiveTab('transcript')
    setSelectionMode(false)
    seekWindowRef.current?.clear()
    setTranscriptNavigation(previous => ({ dateStamp: selectedDate.getTime(), itemId: item.itemId, sequence: (previous?.sequence ?? 0) + 1 }))
    return true
  }

  const openSpeechSource = (source: SpeechSource, action: 'play' | 'locate') => {
    const item = source.items.find(value => value.itemId === source.focusItemId)
    if (!item || !item.isSelf) throw new Error(tr('人物标记已变化，请更新统计'))
    if (action === 'play') {
      const target = source.playbackTargets?.find(value => value.itemId === item.itemId)?.item ?? (item.transcriptSource === 'system' ? item : undefined)
      if (!target) throw new Error(tr('这段原文暂无可播放的音频'))
      void playback.playItem(target, item.startAtMillis)
    } else {
      if (source.segment) {
        seekWindowRef.current?.clear()
        arkmeUi.showRecordingTarget(source.dateStamp, item.startAtMillis, source.segment)
      } else if (transcriptItems.some(value => value.itemId === item.itemId)) {
        seekWindowRef.current?.clear()
        setActiveTab('transcript')
        setTranscriptNavigation(previous => ({ dateStamp: source.dateStamp, itemId: item.itemId, sequence: (previous?.sequence ?? 0) + 1 }))
      } else if (activeOriginKeys !== null && rawTranscriptItems.some(value => value.itemId === item.itemId)) {
        seekWindowRef.current?.clear()
        handleResetOrigins()
        setExportNotice(tr('已自动恢复全部设备来源以定位原文'))
        setActiveTab('transcript')
        setTranscriptNavigation(previous => ({ dateStamp: source.dateStamp, itemId: item.itemId, sequence: (previous?.sequence ?? 0) + 1 }))
      } else throw new Error(tr('当前转写中找不到精确位置，请切换到对应转写版本'))
      setSpeechScope('')
    }
  }

  const selectTranscriptTime = async (time: number, toggle = false) => {
    try {
      if (toggle && (playback.isPlaying || playback.isLoading)) { playback.pause(); return }
      if (activeOriginFilterError !== null) return
      if (awaitingServerOriginFilter) {
        pendingTimelineActionRef.current = { time, kind: toggle ? 'toggle' : 'select', select: false, dayScope, originFilterKey }
        if (activeTab !== 'transcript') setActiveTab('transcript')
        return
      }
      const scope = dayScopeRef.current
      const startOriginFilterKey = originSpeakerSyncRef.current.originFilterKey
      let items: ArkmeRecordingWorkbenchItem[]
      if (originSpeakerSyncRef.current.activeOriginKeys === null) {
        const currentSeekScope = seekScopeRef.current
        const activeSeek = seekWindowRef.current?.state
        if (activeSeek && activeSeek.scope === currentSeekScope && activeSeek.items.length > 0
          && time >= activeSeek.items[0]!.startAtMillis && time < activeSeek.items.at(-1)!.endAtMillis) {
          items = activeSeek.items
        } else {
          const currentDay = dayRef.current?.transcript
          if (currentDay?.state === 'ready' && (currentDay.nextCursor === '' || (currentDay.items.at(-1)?.endAtMillis ?? 0) > time)) {
            items = currentDay.items
          } else {
            const outcome = await seekWindowRef.current?.seek(time)
            if (dayScopeRef.current !== scope || seekScopeRef.current !== currentSeekScope || originSpeakerSyncRef.current.originFilterKey !== startOriginFilterKey) return
            if (outcome?.status === 'ready') items = outcome.page.items
            else if (!outcome || outcome.status === 'unsupported') items = (await pagesThrough(time))?.items ?? []
            else return
          }
        }
      } else {
        const complete = await activePagesThrough(time)
        if (dayScopeRef.current !== scope || originSpeakerSyncRef.current.originFilterKey !== startOriginFilterKey) return
        items = filterItemsByOrigin(complete?.items ?? [])
      }
      if (dayScopeRef.current !== scope || originSpeakerSyncRef.current.originFilterKey !== startOriginFilterKey) return
      if (toggle) await playback.toggleAt(items, time)
      else await playback.selectAt(items, time)
    } catch { /* The page owner presents the error and preserves the loaded prefix. */ }
  }

  const navigateTranscript = async (value: number, select = false, target?: { sessionKey: string; itemId?: string }) => {
    if (activeOriginFilterError !== null) return
    if (awaitingServerOriginFilter) {
      pendingTimelineActionRef.current = { time: value, kind: 'navigate', select, ...(target ? { target } : {}), dayScope, originFilterKey }
      if (activeTab !== 'transcript') setActiveTab('transcript')
      return
    }
    const currentScope = dayScopeRef.current
    const startOriginFilterKey = originSpeakerSyncRef.current.originFilterKey
    const matchTarget = (items: readonly ArkmeRecordingWorkbenchItem[]): ArkmeRecordingWorkbenchItem | undefined => {
      if (!target) return items.find(candidate => candidate.endAtMillis > value) ?? items.at(-1)
      if (target.itemId) {
        const exact = items.find(candidate => candidate.itemId === target.itemId)
        if (exact) return exact
      }
      return items.find(candidate => candidate.sessionKey === target.sessionKey && candidate.endAtMillis > value)
        ?? items.find(candidate => candidate.sessionKey === target.sessionKey)
    }
    clearLocation()
    setSelectedSearchHit(undefined)
    setActiveTab('transcript')
    if (originSpeakerSyncRef.current.activeOriginKeys === null) {
      const currentTranscript = dayRef.current?.transcript
      const matchedInPrefix = currentTranscript?.state === 'ready' ? matchTarget(currentTranscript.items) : undefined
      const dayAlreadyCovers = currentTranscript?.state === 'ready' && (
        target
          ? (matchedInPrefix !== undefined || currentTranscript.nextCursor === '')
          : (currentTranscript.nextCursor === '' || (currentTranscript.items.at(-1)?.endAtMillis ?? 0) > value)
      )
      if (dayAlreadyCovers) {
        if (seekWindowRef.current?.state) seekWindowRef.current.clear()
        const items = currentTranscript.items
        if (select) await playback.selectAt(items, value)
        if (dayScopeRef.current !== currentScope || originSpeakerSyncRef.current.originFilterKey !== startOriginFilterKey) return
        if (matchedInPrefix) setTranscriptNavigation(previous => ({ dateStamp: selectedDate.getTime(), itemId: matchedInPrefix.itemId, sequence: (previous?.sequence ?? 0) + 1 }))
        return
      }
      const currentSeekScope = seekScopeRef.current
      const activeSeek = seekWindowRef.current?.state
      const matchedInActiveSeek = activeSeek && activeSeek.scope === currentSeekScope && !activeSeek.loading && activeSeek.items.length > 0
        ? matchTarget(activeSeek.items)
        : undefined
      if (activeSeek && activeSeek.scope === currentSeekScope && !activeSeek.loading && activeSeek.items.length > 0
        && (target ? matchedInActiveSeek !== undefined : value >= activeSeek.items[0]!.startAtMillis && value < activeSeek.items.at(-1)!.endAtMillis)) {
        if (select) await playback.selectAt(activeSeek.items, value)
        if (dayScopeRef.current !== currentScope || seekScopeRef.current !== currentSeekScope || originSpeakerSyncRef.current.originFilterKey !== startOriginFilterKey) return
        if (matchedInActiveSeek) setTranscriptNavigation(previous => ({ dateStamp: selectedDate.getTime(), itemId: matchedInActiveSeek.itemId, sequence: (previous?.sequence ?? 0) + 1 }))
        return
      }
      const outcome = await seekWindowRef.current?.seek(
        value,
        currentTranscript?.viewRef ? { expectedViewRef: currentTranscript.viewRef } : undefined,
      )
      if (dayScopeRef.current !== currentScope || seekScopeRef.current !== currentSeekScope || originSpeakerSyncRef.current.originFilterKey !== startOriginFilterKey) return
      if (outcome?.status === 'ready') {
        const items = outcome.page.items
        const matchedInSeek = target ? matchTarget(items) : undefined
        if (!target || matchedInSeek !== undefined) {
          if (select) await playback.selectAt(items, value)
          if (dayScopeRef.current !== currentScope || originSpeakerSyncRef.current.originFilterKey !== startOriginFilterKey) return
          const focusId = target
            ? matchedInSeek?.itemId
            : (outcome.page.focusItemId ?? (items.find(candidate => candidate.endAtMillis > value) ?? items.at(-1))?.itemId)
          if (focusId) setTranscriptNavigation(previous => ({ dateStamp: selectedDate.getTime(), itemId: focusId, sequence: (previous?.sequence ?? 0) + 1 }))
          return
        }
        seekWindowRef.current?.clear()
      } else if (outcome && (outcome.status === 'aborted' || outcome.status === 'error')) {
        return
      }
    }
    let page: ArkmeRecordingDay['transcript'] | undefined
    try { page = await activePagesThrough(value) } catch { return }
    if (dayScopeRef.current !== currentScope || originSpeakerSyncRef.current.originFilterKey !== startOriginFilterKey) return
    let items = filterItemsByOrigin(page?.items ?? [])
    let item = matchTarget(items)
    if (target && !item && page?.nextCursor) {
      let extraPages = 0
      while (!item && page?.nextCursor && extraPages < 5) {
        extraPages += 1
        try { page = await activePagesNext() } catch { return }
        if (dayScopeRef.current !== currentScope || originSpeakerSyncRef.current.originFilterKey !== startOriginFilterKey) return
        items = filterItemsByOrigin(page?.items ?? [])
        item = matchTarget(items)
      }
    }
    if (!item) return
    if (select) await playback.selectAt(items, item.startAtMillis)
    if (dayScopeRef.current !== currentScope || originSpeakerSyncRef.current.originFilterKey !== startOriginFilterKey) return
    setTranscriptNavigation(previous => ({ dateStamp: selectedDate.getTime(), itemId: item.itemId, sequence: (previous?.sequence ?? 0) + 1 }))
  }

  useEffect(() => {
    const pending = pendingTimelineActionRef.current
    if (!pending) return
    if (pending.dayScope !== dayScope || pending.originFilterKey !== originFilterKey || activeOriginFilterError !== null) {
      pendingTimelineActionRef.current = undefined
      return
    }
    if (awaitingServerOriginFilter) return
    pendingTimelineActionRef.current = undefined
    if (pending.kind === 'navigate') void navigateTranscript(pending.time, pending.select, pending.target)
    else void selectTranscriptTime(pending.time, pending.kind === 'toggle')
  }, [awaitingServerOriginFilter, serverFilteredPage, activeOriginFilterError, dayScope, originFilterKey])

  useEffect(() => {
    if (!transcriptNavigation || transcriptNavigation.dateStamp !== selectedDate.getTime() || activeTab !== 'transcript') return
    const row = [...(transcriptRootRef.current?.querySelectorAll<HTMLElement>('[data-recording-transcript-item]') ?? [])].find(row => row.dataset.recordingTranscriptItem === transcriptNavigation.itemId)
    if (row) {
      row.scrollIntoView({ block: 'start' })
      setTranscriptNavigation(undefined)
    }
  }, [transcriptNavigation, activeTab, selectedDate, visibleTranscriptItems])

  const resetNavigation = () => {
    setTranscriptNavigation(undefined)
    pendingTimelineActionRef.current = undefined
  }

  return { locateEntity, openSpeechSource, selectTranscriptTime, navigateTranscript, resetNavigation }
}
