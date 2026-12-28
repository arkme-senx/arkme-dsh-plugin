import { useCallback, useEffect, useRef, useState, type Dispatch, type MutableRefObject, type SetStateAction } from 'react'
import { readCompleteRecordingTranscript } from '../../recording-transcript-page.js'
import type { ArkmeRecordingDay, ArkmeRecordingWindow, ArkmeRecordingWorkbenchItem } from '../../types.js'
import { callArkme } from '../api.js'
import { tr } from '../locale.js'
import type { RecordingSpeakerPopoverAnchor, RecordingSpeakerUpdateFeedback } from './ArkmeRecordingSpeakerEditor.js'
import type { RecordingTimelineItem } from './recording-day-overview.js'
import { captureRecordingScrollAnchor } from './recording-scroll-anchor.js'
import { errorMessage } from './recording-surface-helpers.js'
import type { useRecordingTranscriptSeek } from './useRecordingTranscriptSeek.js'

export interface UseRecordingSpeakerActionsOptions {
  dayScope: string
  dayScopeRef: MutableRefObject<string>
  dayViewRef: string | undefined
  dayRef: MutableRefObject<ArkmeRecordingDay | undefined>
  notificationWindow: ArkmeRecordingWindow | undefined
  selectedDateRef: MutableRefObject<number>
  projectionReadsRef: MutableRefObject<{ summary: number; timeline: number }>
  speakerMutationRevisionRef: MutableRefObject<number>
  pendingStaleOverviewSyncRef: MutableRefObject<{ scope: string; token: number }>
  transcriptRootRef: MutableRefObject<HTMLDivElement | null>
  speakerScrollAnchorRef: MutableRefObject<ReturnType<typeof captureRecordingScrollAnchor> | undefined>
  pendingSpeakerRemovalRef: MutableRefObject<{
    itemId: string
    scope: 'item' | 'speaker'
    count: number
    dayScope: string
    originFilterKey: string
    previousPage?: ArkmeRecordingDay['transcript']
  } | undefined>
  adoptSeekObservedViewRef: MutableRefObject<((snapshot: { scope: string; seekScope: string; viewRef: string; presentationRef: string }) => void) | undefined>
  seekScopeRef: MutableRefObject<string>
  seekWindowRef: MutableRefObject<ReturnType<typeof useRecordingTranscriptSeek> | undefined>
  originSpeakerSyncRef: MutableRefObject<{
    needsServerOriginFilter: boolean
    originFilterKey: string
    activeOriginKeys: readonly string[] | null
    serverFilteredPage?: ArkmeRecordingDay['transcript']
    retryOriginFilter(): void
  }>
  editingSpeaker: { item: ArkmeRecordingWorkbenchItem; anchor: RecordingSpeakerPopoverAnchor; initialBatchUpdate: boolean; initialReview?: boolean } | undefined
  setEditingSpeaker: Dispatch<SetStateAction<{ item: ArkmeRecordingWorkbenchItem; anchor: RecordingSpeakerPopoverAnchor; initialBatchUpdate: boolean; initialReview?: boolean } | undefined>>
  setSpeakerFeedback: Dispatch<SetStateAction<{ itemId: string; message: string; visible: boolean } | undefined>>
  setSpeechRevision: Dispatch<SetStateAction<number>>
  setExportNotice: Dispatch<SetStateAction<string>>
  setDay: (update: ArkmeRecordingDay | undefined | ((current: ArkmeRecordingDay | undefined) => ArkmeRecordingDay | undefined)) => void
  refreshTranscriptPages: (
    transcript: ArkmeRecordingDay['transcript'],
    signal?: AbortSignal,
    forceRefreshPlayback?: boolean,
  ) => Promise<ArkmeRecordingDay['transcript'] | undefined>
  overviewRetryAfterSync: () => void
  overviewAbortStaleSync: () => void
  finishTour: (completed: boolean) => void
}

/** Owns speaker mutation reconciliation and full-day speaker review item loading. */
export function useRecordingSpeakerActions(options: UseRecordingSpeakerActionsOptions) {
  const {
    dayScope,
    dayScopeRef,
    dayViewRef,
    dayRef,
    notificationWindow,
    selectedDateRef,
    projectionReadsRef,
    speakerMutationRevisionRef,
    pendingStaleOverviewSyncRef,
    transcriptRootRef,
    speakerScrollAnchorRef,
    pendingSpeakerRemovalRef,
    adoptSeekObservedViewRef,
    seekScopeRef,
    seekWindowRef,
    originSpeakerSyncRef,
    editingSpeaker,
    setEditingSpeaker,
    setSpeakerFeedback,
    setSpeechRevision,
    setExportNotice,
    setDay,
    refreshTranscriptPages,
    overviewRetryAfterSync,
    overviewAbortStaleSync,
    finishTour,
  } = options

  const [overviewSpeakerLoading, setOverviewSpeakerLoading] = useState(false)
  const reviewBodies = useRef<{ scope: string; viewRef: string; items: ArkmeRecordingWorkbenchItem[] }>()
  const overviewSpeakerController = useRef<AbortController>()
  const overviewSpeakerRequest = useRef(0)

  const applySpeakerUpdate = (next: ArkmeRecordingDay, removal?: RecordingSpeakerUpdateFeedback) => {
    if (next.dateStamp !== (notificationWindow?.dateStamp ?? selectedDateRef.current)) return
    projectionReadsRef.current.summary++
    projectionReadsRef.current.timeline++
    const mutation = ++speakerMutationRevisionRef.current
    const scope = dayScopeRef.current
    const tookOverStaleSync = pendingStaleOverviewSyncRef.current.scope === scope && pendingStaleOverviewSyncRef.current.token !== 0
    if (tookOverStaleSync) {
      pendingStaleOverviewSyncRef.current = { scope, token: 0 }
    }
    const prevOverviewViewRef = dayRef.current?.transcript.viewRef
    const prevOverviewPresentationRef = dayRef.current?.transcript.presentationRef
    setSpeechRevision(value => value + 1)
    setSpeakerFeedback(undefined)
    pendingSpeakerRemovalRef.current = undefined
    const anchor = captureRecordingScrollAnchor(transcriptRootRef.current, removal?.itemId ?? editingSpeaker?.item.itemId)
    void refreshTranscriptPages(next.transcript, undefined, next.transcript.retainedSnapshot === true).then(transcript => {
      if (!transcript || dayScopeRef.current !== scope || speakerMutationRevisionRef.current !== mutation) {
        if (tookOverStaleSync && dayScopeRef.current === scope) overviewAbortStaleSync()
        return
      }
      speakerScrollAnchorRef.current = anchor
      if (transcript.viewRef !== '') {
        adoptSeekObservedViewRef.current?.({ scope, seekScope: seekScopeRef.current, viewRef: transcript.viewRef, presentationRef: transcript.presentationRef ?? '' })
      }
      setDay({ ...next, transcript })
      if (tookOverStaleSync && transcript.viewRef === prevOverviewViewRef && transcript.presentationRef === prevOverviewPresentationRef) {
        overviewRetryAfterSync()
      }
      const activeSeek = seekWindowRef.current?.state
      if (activeSeek && activeSeek.scope === seekScopeRef.current && activeSeek.items.length > 0) {
        void seekWindowRef.current?.seek(activeSeek.targetAtMillis, { bypassCache: true })
      }
      const originSync = originSpeakerSyncRef.current
      if (originSync.needsServerOriginFilter) {
        originSync.retryOriginFilter()
      }
      if (removal && !removal.warning) {
        const item = transcript.items.find(candidate => candidate.itemId === removal.itemId)
        if (item) {
          if (!item.assignedSpeakerOptionKey) {
            setSpeakerFeedback({
              itemId: item.itemId,
              visible: true,
              message: removal.scope === 'speaker' ? tr('已取消 {v0} 处标记', { v0: removal.count })
                : tr('已取消标记，恢复为「{v0}」', { v0: item.speakerLabel }),
            })
          }
        } else if (originSync.needsServerOriginFilter) {
          pendingSpeakerRemovalRef.current = {
            itemId: removal.itemId,
            scope: removal.scope,
            count: removal.count,
            dayScope: scope,
            originFilterKey: originSync.originFilterKey,
            ...(originSync.serverFilteredPage ? { previousPage: originSync.serverFilteredPage } : {}),
          }
        }
      }
    }).catch(() => {
      if (tookOverStaleSync && dayScopeRef.current === scope) overviewAbortStaleSync()
    })
  }

  const loadSpeakerReviewItems = useCallback(async (signal: AbortSignal) => {
    const first = dayRef.current?.transcript
    const scope = dayScopeRef.current
    if (!first) throw new Error('当天转写尚未就绪')
    signal.throwIfAborted()
    if (reviewBodies.current?.scope === scope && reviewBodies.current.viewRef === first.viewRef) return reviewBodies.current.items
    const page = first.nextCursor && !first.retainedSnapshot
      ? await callArkme<{ viewRef: string; items: ArkmeRecordingWorkbenchItem[] }>('recordings.day.review', { dateStamp: first.dateStamp, viewRef: first.viewRef, cursor: first.nextCursor }, signal)
      : await readCompleteRecordingTranscript(first, cursor => callArkme<ArkmeRecordingDay['transcript']>('recordings.transcript.page', {
          dateStamp: first.dateStamp, source: first.transcriptSource, cursor, ...(first.window ? { window: first.window } : {}),
        }, signal), signal)
    if (scope !== dayScopeRef.current || page.viewRef !== first.viewRef || first.viewRef !== dayRef.current?.transcript.viewRef) {
      throw new DOMException('录音内容已变化，请重新打开核对', 'AbortError')
    }
    signal.throwIfAborted()
    const editableItems = page.items.filter(item => !item.speakerProvisional)
    reviewBodies.current = { scope, viewRef: page.viewRef, items: editableItems }
    return editableItems
  }, [dayScope])

  useEffect(() => {
    overviewSpeakerRequest.current++
    overviewSpeakerController.current?.abort()
    reviewBodies.current = undefined
    setOverviewSpeakerLoading(false)
  }, [dayScope, dayViewRef])
  useEffect(() => {
    if (!editingSpeaker && !overviewSpeakerLoading) reviewBodies.current = undefined
  }, [editingSpeaker, overviewSpeakerLoading])
  useEffect(() => () => { overviewSpeakerController.current?.abort() }, [])

  const openOverviewSpeaker = async (target: RecordingTimelineItem, anchor: RecordingSpeakerPopoverAnchor, review: boolean) => {
    if (target.speakerProvisional === true || (!target.itemRef && target.playable === false)) return
    finishTour(false)
    const request = ++overviewSpeakerRequest.current
    const scope = dayScopeRef.current
    const view = dayRef.current?.transcript.viewRef
    overviewSpeakerController.current?.abort()
    const controller = new AbortController()
    overviewSpeakerController.current = controller
    setOverviewSpeakerLoading(true)
    try {
      const loaded = dayRef.current?.transcript.items.find(item => item.itemId === target.itemId && item.itemRef !== '' && !item.speakerProvisional)
        ?? seekWindowRef.current?.state?.items.find(item => item.itemId === target.itemId && item.itemRef !== '' && !item.speakerProvisional)
      const items = loaded ? [loaded] : await loadSpeakerReviewItems(controller.signal)
      if (controller.signal.aborted || scope !== dayScopeRef.current || request !== overviewSpeakerRequest.current || dayRef.current?.transcript.viewRef !== view) return
      const item = items.find(item => item.itemId === target.itemId && item.itemRef !== '' && !item.speakerProvisional)
      if (item) setEditingSpeaker({ item, anchor, initialBatchUpdate: true, initialReview: review })
      else setExportNotice(tr('片段已更新，请等待全天概览更新后重试'))
    } catch (error) {
      if (!controller.signal.aborted) setExportNotice(errorMessage(error))
    } finally {
      if (request === overviewSpeakerRequest.current) setOverviewSpeakerLoading(false)
    }
  }

  return { overviewSpeakerLoading, applySpeakerUpdate, loadSpeakerReviewItems, openOverviewSpeaker }
}
