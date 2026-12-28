import { useCallback, useMemo, type MutableRefObject } from 'react'
import type { RecordingWatchItem } from '../../recording-watch.js'
import type {
  ArkmeRecordingDay,
  ArkmeRecordingTranscriptSeekPage,
  ArkmeRecordingWindow,
  ArkmeRecordingWorkbenchItem,
} from '../../types.js'
import { callArkme } from '../api.js'
import type { RecordingTimelineItem } from './recording-day-overview.js'
import type { RecordingWatchNoticeEntry } from './RecordingWatchNoticeStrip.js'
import { recordingItemPlaybackRef, type RecordingPlaybackController } from './useRecordingPlayback.js'

export interface UseRecordingWatchPlaybackOptions {
  watchActive: boolean
  watchItems: readonly RecordingWatchItem[]
  watchChangedKeys: ReadonlySet<string>
  dismissedWatchNotices: { scope: string; tokens: Record<string, string> }
  dayScope: string
  locatedItems: readonly ArkmeRecordingWorkbenchItem[] | undefined
  seeked: boolean
  visibleTranscriptItems: readonly ArkmeRecordingWorkbenchItem[]
  rawTranscriptItems: readonly ArkmeRecordingWorkbenchItem[]
  overviewItems: readonly RecordingTimelineItem[] | undefined
  activeOriginKeys: readonly string[] | null
  dayTranscriptState: ArkmeRecordingDay['transcript']['state'] | undefined
  dayRef: MutableRefObject<ArkmeRecordingDay | undefined>
  playback: RecordingPlaybackController
  selectedDate: Date
  dayWindow: ArkmeRecordingWindow | undefined
}

/** Computes watch-visible playable session lookups, clip playback, and filtered watch notice entries. */
export function useRecordingWatchPlayback(options: UseRecordingWatchPlaybackOptions) {
  const {
    watchActive,
    watchItems,
    watchChangedKeys,
    dismissedWatchNotices,
    dayScope,
    locatedItems,
    seeked,
    visibleTranscriptItems,
    rawTranscriptItems,
    overviewItems,
    activeOriginKeys,
    dayTranscriptState,
    dayRef,
    playback,
    selectedDate,
    dayWindow,
  } = options

  const playableBySessionKey = useMemo(() => {
    const map = new Map<string, {
      itemId: string
      itemRef: string
      retainedPlaybackRef?: string
      sessionKey: string
      startAtMillis: number
      endAtMillis: number
      workbench?: ArkmeRecordingWorkbenchItem
    }>()
    for (const item of rawTranscriptItems) {
      if (!item.sessionKey || map.has(item.sessionKey) || !recordingItemPlaybackRef(item)) continue
      map.set(item.sessionKey, {
        itemId: item.itemId,
        itemRef: item.itemRef,
        ...(item.retainedPlaybackRef ? { retainedPlaybackRef: item.retainedPlaybackRef } : {}),
        sessionKey: item.sessionKey,
        startAtMillis: item.startAtMillis,
        endAtMillis: item.endAtMillis,
        workbench: item,
      })
    }
    for (const item of overviewItems ?? []) {
      if (!item.sessionKey || map.has(item.sessionKey) || item.playable === false) continue
      map.set(item.sessionKey, {
        itemId: item.itemId,
        itemRef: item.itemRef,
        ...(item.retainedPlaybackRef ? { retainedPlaybackRef: item.retainedPlaybackRef } : {}),
        sessionKey: item.sessionKey,
        startAtMillis: item.startAtMillis,
        endAtMillis: item.endAtMillis,
      })
    }
    return map
  }, [rawTranscriptItems, overviewItems])

  const playableSessionKeys = useMemo(() => new Set(playableBySessionKey.keys()), [playableBySessionKey])

  const playWatchClip = useCallback((sessionKey: string, _fallbackStartAtMillis?: number) => {
    const candidate = playableBySessionKey.get(sessionKey)
    if (!candidate) return
    if (candidate.workbench && recordingItemPlaybackRef(candidate.workbench)) {
      void playback.playClip(candidate.workbench)
      return
    }
    const stub: ArkmeRecordingWorkbenchItem = {
      itemId: candidate.itemId,
      itemRef: candidate.itemRef,
      ...(candidate.retainedPlaybackRef ? { retainedPlaybackRef: candidate.retainedPlaybackRef } : {}),
      transcriptSource: dayRef.current?.transcript.transcriptSource ?? 'system',
      sessionKey: candidate.sessionKey,
      startAtMillis: candidate.startAtMillis,
      endAtMillis: candidate.endAtMillis,
      speakerNumber: 0,
      speakerKey: '',
      speakerColorIndex: 0,
      speakerLabel: '',
      canBindSpeaker: false,
      isSelf: false,
      isBackground: false,
      text: '',
      textStartOffset: 0,
      textEndOffset: 0,
      textTotalLength: 0,
      playable: true,
    }
    void playback.playClip(stub, async signal => {
      const seekPage = await callArkme<ArkmeRecordingTranscriptSeekPage>('recordings.transcript.seek', {
        dateStamp: selectedDate.getTime(),
        source: dayRef.current?.transcript.transcriptSource ?? 'system',
        direction: 'around',
        targetAtMillis: candidate.startAtMillis,
        beforeCount: 5,
        limit: 20,
        ...(dayWindow ? { window: dayWindow } : {}),
      }, signal)
      return seekPage.items.find(item =>
        item.itemId === candidate.itemId
        && item.sessionKey === candidate.sessionKey
        && item.startAtMillis === candidate.startAtMillis
        && item.endAtMillis === candidate.endAtMillis
        && recordingItemPlaybackRef(item) !== '',
      )
    })
  }, [playableBySessionKey, playback, selectedDate, dayWindow])

  const watchNotices = useMemo<RecordingWatchNoticeEntry[]>(() => {
    if (!watchActive || watchItems.length === 0) return []
    const dismissed = dismissedWatchNotices.scope === dayScope ? dismissedWatchNotices.tokens : {}
    const renderedItems = locatedItems ?? visibleTranscriptItems
    const visibleSessions = new Set(renderedItems.map(item => item.sessionKey).filter(Boolean))
    const rawSessions = new Set(rawTranscriptItems.map(item => item.sessionKey).filter(Boolean))
    const inAlternateWindow = Boolean(locatedItems || seeked)
    const activeOriginSet = activeOriginKeys && activeOriginKeys.length > 0 ? new Set(activeOriginKeys) : null
    const transcriptEmpty = dayTranscriptState === 'empty'
    const result: RecordingWatchNoticeEntry[] = []
    for (const item of watchItems) {
      const token = `${item.status}:${String(item.ownerVersion)}`
      if (dismissed[item.taskKey] === token) continue
      if (item.pending) {
        result.push({ item, kind: 'pending', token })
        continue
      }
      const changedInSession = watchChangedKeys.has(item.taskKey)
      const hiddenByOrigin = activeOriginSet !== null
        && item.origin?.originKey !== undefined
        && !activeOriginSet.has(item.origin.originKey)
      if (item.status !== 'completed') {
        if (changedInSession || transcriptEmpty) {
          const outsidePrefix = item.readable && !visibleSessions.has(item.sessionKey) && !hiddenByOrigin && (inAlternateWindow || !rawSessions.has(item.sessionKey))
          result.push({ item, kind: 'terminal-attention', token, hiddenByOrigin: item.readable && hiddenByOrigin, outsidePrefix })
        }
        continue
      }
      if (item.readable) {
        if (!changedInSession) continue
        if (visibleSessions.has(item.sessionKey)) continue
        if (hiddenByOrigin) {
          result.push({ item, kind: 'completed-hidden-origin', token })
        } else if (inAlternateWindow || !rawSessions.has(item.sessionKey)) {
          result.push({ item, kind: 'completed-outside-prefix', token })
        }
        continue
      }
      if (changedInSession || transcriptEmpty) {
        result.push({ item, kind: 'terminal-non-readable', token })
      }
    }
    return result.slice(-4)
  }, [watchActive, watchItems, watchChangedKeys, dismissedWatchNotices, dayScope, locatedItems, seeked, visibleTranscriptItems, rawTranscriptItems, activeOriginKeys, dayTranscriptState])

  return { playableBySessionKey, playableSessionKeys, playWatchClip, watchNotices }
}
