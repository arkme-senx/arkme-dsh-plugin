import { useMemo, useRef } from 'react'
import type { RecordingWatchItem } from '../../recording-watch.js'
import type { ArkmeRecordingDay, ArkmeRecordingWorkbenchItem } from '../../types.js'
import type { RecordingTimelineItem } from './recording-day-overview.js'
import { isAuthoritativeBusinessFailedTranscript } from './recording-day-refresh.js'
import type { RecordingContextDirection } from './useRecordingTranscriptContext.js'

export interface UseRecordingWatchSessionSetsOptions {
  dayScope: string
  watchActive: boolean
  watchReady: boolean
  watchItems: readonly RecordingWatchItem[]
  watchRemovedTaskKeys: ReadonlySet<string>
  located: unknown
  contextBefore: 'idle' | 'loading' | 'done' | 'error' | 'changed'
  contextAfter: 'idle' | 'loading' | 'done' | 'error' | 'changed'
  seeked: { before: 'idle' | 'loading' | 'done' | 'error' | 'changed'; after: 'idle' | 'loading' | 'done' | 'error' | 'changed' } | undefined
  dayTranscript: ArkmeRecordingDay['transcript'] | undefined
  rawTranscriptItems: readonly ArkmeRecordingWorkbenchItem[]
  currentOverviewReady: boolean
  overviewItems: readonly RecordingTimelineItem[] | undefined
}

/** Tracks watch-removed sessions, playback detached-window policy, known sessions, and loaded session bounds. */
export function useRecordingWatchSessionSets(options: UseRecordingWatchSessionSetsOptions) {
  const {
    dayScope,
    watchActive,
    watchReady,
    watchItems,
    watchRemovedTaskKeys,
    located,
    contextBefore,
    contextAfter,
    seeked,
    dayTranscript,
    rawTranscriptItems,
    currentOverviewReady,
    overviewItems,
  } = options

  const watchTaskToSessionRef = useRef<{ scope: string; map: Map<string, string> }>({ scope: '', map: new Map() })
  if (watchTaskToSessionRef.current.scope !== dayScope) {
    watchTaskToSessionRef.current = { scope: dayScope, map: new Map() }
  }

  const removedWatchSessionKeys = useMemo<ReadonlySet<string> | undefined>(() => {
    if (!watchActive || !watchReady) return undefined
    const activeSessionKeys = new Set<string>()
    for (const item of watchItems) {
      if (item.taskKey && item.sessionKey) {
        watchTaskToSessionRef.current.map.set(item.taskKey, item.sessionKey)
      }
      if (item.sessionKey) activeSessionKeys.add(item.sessionKey)
    }
    if (watchRemovedTaskKeys.size === 0) return undefined
    let removed: Set<string> | undefined
    for (const taskKey of watchRemovedTaskKeys) {
      const sessionKey = watchTaskToSessionRef.current.map.get(taskKey)
      if (sessionKey && !activeSessionKeys.has(sessionKey)) {
        if (!removed) removed = new Set()
        removed.add(sessionKey)
      }
    }
    return removed
  }, [watchActive, watchReady, watchItems, watchRemovedTaskKeys, dayScope])

  const playbackDetachedPolicy = useMemo(() => {
    if (located !== undefined) {
      return {
        hasMoreBefore: contextBefore !== 'done',
        hasMoreAfter: contextAfter !== 'done',
        removedSessionKeys: removedWatchSessionKeys,
      }
    }
    if (seeked !== undefined) {
      return {
        hasMoreBefore: seeked.before !== 'done',
        hasMoreAfter: seeked.after !== 'done',
        removedSessionKeys: removedWatchSessionKeys,
      }
    }
    if (removedWatchSessionKeys !== undefined) {
      return {
        hasMoreBefore: false,
        hasMoreAfter: false,
        removedSessionKeys: removedWatchSessionKeys,
      }
    }
    return false
  }, [located, contextBefore, contextAfter, seeked?.before, seeked?.after, removedWatchSessionKeys])

  const knownWatchSessionKeys = useMemo<ReadonlySet<string> | undefined>(() => {
    if (dayTranscript && (
      dayTranscript.state === 'empty'
      || (dayTranscript.state === 'processing' && rawTranscriptItems.length === 0)
      || isAuthoritativeBusinessFailedTranscript(dayTranscript)
    )) {
      return new Set<string>()
    }
    if (currentOverviewReady && overviewItems !== undefined) {
      const keys = new Set<string>()
      for (const item of overviewItems) {
        if (item.sessionKey) keys.add(item.sessionKey)
      }
      for (const item of rawTranscriptItems) {
        if (item.sessionKey) keys.add(item.sessionKey)
      }
      return keys
    }
    if (dayTranscript?.state === 'ready' && dayTranscript.nextCursor === '') {
      const keys = new Set<string>()
      for (const item of rawTranscriptItems) {
        if (item.sessionKey) keys.add(item.sessionKey)
      }
      return keys
    }
    return undefined
  }, [dayTranscript, rawTranscriptItems, currentOverviewReady, overviewItems])

  const loadedSessionBounds = useMemo(() => {
    const bounds = new Map<string, { minStart: number; maxEnd: number; firstItemId: string; sessionStartAtMillis?: number }>()
    const recordItem = (item: { itemId: string; sessionKey?: string; startAtMillis: number; endAtMillis: number; sessionStartAtMillis?: number }) => {
      if (!item.sessionKey) return
      const existing = bounds.get(item.sessionKey)
      if (!existing) {
        bounds.set(item.sessionKey, {
          minStart: item.startAtMillis,
          maxEnd: item.endAtMillis,
          firstItemId: item.itemId,
          ...(item.sessionStartAtMillis !== undefined ? { sessionStartAtMillis: item.sessionStartAtMillis } : {}),
        })
      } else {
        if (item.startAtMillis < existing.minStart) {
          existing.minStart = item.startAtMillis
          existing.firstItemId = item.itemId
        }
        if (item.endAtMillis > existing.maxEnd) existing.maxEnd = item.endAtMillis
        if (existing.sessionStartAtMillis === undefined && item.sessionStartAtMillis !== undefined) {
          existing.sessionStartAtMillis = item.sessionStartAtMillis
        }
      }
    }
    if (currentOverviewReady) {
      for (const item of overviewItems ?? []) recordItem(item)
    }
    for (const item of rawTranscriptItems) recordItem(item)
    return bounds
  }, [currentOverviewReady, overviewItems, rawTranscriptItems])

  return { removedWatchSessionKeys, playbackDetachedPolicy, knownWatchSessionKeys, loadedSessionBounds }
}

export type { RecordingContextDirection }
