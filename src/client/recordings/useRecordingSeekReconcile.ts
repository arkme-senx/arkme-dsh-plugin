import { useEffect, useRef, type MutableRefObject } from 'react'
import type { ArkmeRecordingDay } from '../../types.js'
import { isAuthoritativeBusinessFailedTranscript } from './recording-day-refresh.js'
import {
  computeBoundedBackoffMs,
  isRecordingForeground,
  subscribeRecordingForeground,
  type BoundedBackoffOptions,
} from './recording-foreground-lifecycle.js'
import { captureRecordingScrollAnchor } from './recording-scroll-anchor.js'
import { recordingItemPlaybackRef } from './useRecordingPlayback.js'
import type { useRecordingTranscriptSeek } from './useRecordingTranscriptSeek.js'

const SEEK_RECONCILE_BACKOFF: BoundedBackoffOptions = {
  baseMs: 2_000,
  maxFastRetries: 4,
  fastCapMs: 16_000,
  recoveryMs: 60_000,
}

export interface UseRecordingSeekReconcileOptions {
  dayScope: string
  currentDayScopeRef: MutableRefObject<string>
  seekScope: string
  seekScopeRef: MutableRefObject<string>
  transcript?: ArkmeRecordingDay['transcript'] | undefined
  seekWindow: ReturnType<typeof useRecordingTranscriptSeek>
  seekWindowRef: MutableRefObject<ReturnType<typeof useRecordingTranscriptSeek> | undefined>
  transcriptRootRef: MutableRefObject<HTMLDivElement | null>
  playbackRef: MutableRefObject<{ activeItemRef?: string } | undefined>
}

/**
 * Dedicated seek-window reconciliation owner:
 * - Single per-(dayScope, seekScope) lifecycle decoupled from `seekWindow.state.loading`,
 *   so background in-place reconciliation NEVER cancels its own completion/backoff handler.
 * - Consumes target `(viewRef, presentationRef)` strictly after reconcile settles (including
 *   legacy time-slice responses whose `page.viewRef` is empty), preventing infinite retry loops.
 * - Samples the LIVE visible/playing anchor both before request and before atomic publish
 *   inside `seekWindow.reconcile` so slow refreshes never snap back a user who kept scrolling.
 */
export interface RecordingSeekReconcileController {
  adoptObservedView: (snapshot: { scope: string; seekScope: string; viewRef: string; presentationRef: string }) => void
}

export function useRecordingSeekReconcile({
  dayScope,
  currentDayScopeRef,
  seekScope,
  seekScopeRef,
  transcript,
  seekWindow,
  seekWindowRef,
  transcriptRootRef,
  playbackRef,
}: UseRecordingSeekReconcileOptions): RecordingSeekReconcileController {
  const seekReconcileRef = useRef(seekWindow.reconcile)
  seekReconcileRef.current = seekWindow.reconcile
  const seekClearRef = useRef(seekWindow.clear)
  seekClearRef.current = seekWindow.clear

  const observedTranscriptViewRef = useRef<{ scope: string; seekScope: string; viewRef: string; presentationRef: string }>()
  const latestSeekTranscriptRef = useRef({
    scope: dayScope,
    seekScope,
    state: transcript?.state,
    viewRef: transcript?.viewRef ?? '',
    presentationRef: transcript?.presentationRef ?? '',
    noReadableText: transcript !== undefined && (
      transcript.state === 'empty' || isAuthoritativeBusinessFailedTranscript(transcript)
    ),
  })
  latestSeekTranscriptRef.current = {
    scope: dayScope,
    seekScope,
    state: transcript?.state,
    viewRef: transcript?.viewRef ?? '',
    presentationRef: transcript?.presentationRef ?? '',
    noReadableText: transcript !== undefined && (
      transcript.state === 'empty' || isAuthoritativeBusinessFailedTranscript(transcript)
    ),
  }
  const triggerSeekReconcileRef = useRef<(() => void) | undefined>(undefined)

  useEffect(() => {
    const controller = new AbortController()
    let inFlight = false
    let retryTimer: ReturnType<typeof setTimeout> | undefined
    let failureRetries = 0
    let failedVersionKey = ''
    const clearRetry = () => {
      if (retryTimer !== undefined) { clearTimeout(retryTimer); retryTimer = undefined }
    }
    const canRunNow = () => (
      !controller.signal.aborted
      && currentDayScopeRef.current === dayScope
      && seekScopeRef.current === seekScope
      && isRecordingForeground()
    )
    const evaluateNeed = (): {
      kind: 'none' | 'clear' | 'reconcile'
      targetViewRef: string
      targetPresentationRef: string
      provisionalChanged: boolean
    } => {
      const latest = latestSeekTranscriptRef.current
      const activeSeek = seekWindowRef.current?.state
      const activeForScope = activeSeek?.scope === seekScope ? activeSeek : undefined
      if (latest.scope !== dayScope || latest.seekScope !== seekScope || latest.viewRef === '') {
        if (observedTranscriptViewRef.current?.scope !== dayScope) observedTranscriptViewRef.current = undefined
        return { kind: 'none', targetViewRef: '', targetPresentationRef: '', provisionalChanged: false }
      }
      const prev = observedTranscriptViewRef.current
      if (latest.noReadableText) {
        observedTranscriptViewRef.current = { scope: dayScope, seekScope, viewRef: latest.viewRef, presentationRef: latest.presentationRef }
        return { kind: activeForScope !== undefined ? 'clear' : 'none', targetViewRef: latest.viewRef, targetPresentationRef: latest.presentationRef, provisionalChanged: false }
      }
      if (activeForScope?.loading) {
        return { kind: 'none', targetViewRef: latest.viewRef, targetPresentationRef: latest.presentationRef, provisionalChanged: false }
      }
      if (!activeForScope || activeForScope.items.length === 0) {
        observedTranscriptViewRef.current = { scope: dayScope, seekScope, viewRef: latest.viewRef, presentationRef: latest.presentationRef }
        return { kind: 'none', targetViewRef: latest.viewRef, targetPresentationRef: latest.presentationRef, provisionalChanged: false }
      }
      const prevMatchesScope = prev?.scope === dayScope && prev.seekScope === seekScope
      if (!prevMatchesScope || prev.viewRef === '') {
        const initialMismatch = activeForScope.viewRef !== '' && activeForScope.viewRef !== latest.viewRef
        if (!initialMismatch) {
          observedTranscriptViewRef.current = { scope: dayScope, seekScope, viewRef: latest.viewRef, presentationRef: latest.presentationRef }
          return { kind: 'none', targetViewRef: latest.viewRef, targetPresentationRef: latest.presentationRef, provisionalChanged: false }
        }
        return {
          kind: latest.state === 'ready' ? 'reconcile' : 'clear',
          targetViewRef: latest.viewRef,
          targetPresentationRef: latest.presentationRef,
          provisionalChanged: false,
        }
      }
      const snapshotChanged = prev.viewRef !== latest.viewRef
      const presentationChanged = !snapshotChanged
        && prev.presentationRef !== ''
        && latest.presentationRef !== ''
        && prev.presentationRef !== latest.presentationRef
      const provisionalChanged = presentationChanged
        && activeForScope.items.some(item => item.speakerProvisional === true)
      if (!snapshotChanged && !provisionalChanged) {
        observedTranscriptViewRef.current = { scope: dayScope, seekScope, viewRef: latest.viewRef, presentationRef: latest.presentationRef }
        return { kind: 'none', targetViewRef: latest.viewRef, targetPresentationRef: latest.presentationRef, provisionalChanged: false }
      }
      const seekMatchesNext = activeForScope.viewRef !== '' && activeForScope.viewRef === latest.viewRef
      if (snapshotChanged && seekMatchesNext && !provisionalChanged) {
        observedTranscriptViewRef.current = { scope: dayScope, seekScope, viewRef: latest.viewRef, presentationRef: latest.presentationRef }
        return { kind: 'none', targetViewRef: latest.viewRef, targetPresentationRef: latest.presentationRef, provisionalChanged: false }
      }
      return {
        kind: latest.state === 'ready' ? 'reconcile' : 'clear',
        targetViewRef: latest.viewRef,
        targetPresentationRef: latest.presentationRef,
        provisionalChanged,
      }
    }
    const scheduleRetry = () => {
      if (!canRunNow() || retryTimer !== undefined) return
      failureRetries += 1
      const delayMs = computeBoundedBackoffMs(failureRetries, SEEK_RECONCILE_BACKOFF)
      retryTimer = setTimeout(() => {
        retryTimer = undefined
        void run()
      }, delayMs)
    }
    const getLiveSeekAnchor = () => {
      const currentSeek = seekWindowRef.current?.state
      if (!currentSeek || currentSeek.scope !== seekScope || currentSeek.items.length === 0) return undefined
      const visibleAnchor = captureRecordingScrollAnchor(transcriptRootRef.current)
      const visibleItem = visibleAnchor
        ? currentSeek.items.find(item => item.itemId === visibleAnchor.item)
        : undefined
      const activePlaybackRef = playbackRef.current?.activeItemRef ?? ''
      const playingItem = activePlaybackRef
        ? currentSeek.items.find(item => recordingItemPlaybackRef(item) === activePlaybackRef)
        : undefined
      const targetAtMillis = visibleItem?.startAtMillis ?? playingItem?.startAtMillis ?? currentSeek.targetAtMillis
      return {
        targetAtMillis,
        ...(visibleItem ? { visibleItemId: visibleItem.itemId, visibleTime: visibleItem.startAtMillis }
          : visibleAnchor && Number.isFinite(visibleAnchor.time) ? { visibleTime: visibleAnchor.time } : {}),
        ...(playingItem ? { playingItemId: playingItem.itemId, playingTime: playingItem.startAtMillis } : {}),
      }
    }
    const run = async () => {
      if (inFlight || !canRunNow()) return
      const plan = evaluateNeed()
      if (plan.kind === 'none') {
        failureRetries = 0
        clearRetry()
        return
      }
      if (plan.kind === 'clear') {
        observedTranscriptViewRef.current = { scope: dayScope, seekScope, viewRef: plan.targetViewRef, presentationRef: plan.targetPresentationRef }
        failureRetries = 0
        seekClearRef.current()
        return
      }
      clearRetry()
      inFlight = true
      let settled = false
      try {
        const outcome = await seekReconcileRef.current(getLiveSeekAnchor, {
          expectedViewRef: plan.targetViewRef,
          ...(plan.provisionalChanged ? { bypassCache: true } : {}),
          signal: controller.signal,
        })
        if (controller.signal.aborted || currentDayScopeRef.current !== dayScope || seekScopeRef.current !== seekScope) return
        if (outcome.status === 'ready' || outcome.status === 'empty' || outcome.status === 'unsupported') {
          observedTranscriptViewRef.current = { scope: dayScope, seekScope, viewRef: plan.targetViewRef, presentationRef: plan.targetPresentationRef }
          failureRetries = 0
          failedVersionKey = ''
          settled = true
          return
        }
        if (outcome.status === 'error') {
          failedVersionKey = `${plan.targetViewRef}:${plan.targetPresentationRef}`
          scheduleRetry()
        }
      } finally {
        inFlight = false
        if (settled && !controller.signal.aborted && retryTimer === undefined && canRunNow() && evaluateNeed().kind !== 'none') {
          void run()
        }
      }
    }
    triggerSeekReconcileRef.current = () => {
      if (inFlight || !canRunNow()) return
      const latest = latestSeekTranscriptRef.current
      const latestKey = `${latest.viewRef}:${latest.presentationRef}`
      if (retryTimer !== undefined && latestKey === failedVersionKey) return
      void run()
    }
    const unsubscribe = subscribeRecordingForeground({
      onResume: () => {
        if (canRunNow() && !inFlight && evaluateNeed().kind !== 'none') {
          clearRetry()
          failureRetries = 0
          void run()
        }
      },
      onPause: clearRetry,
    })
    void run()
    return () => {
      triggerSeekReconcileRef.current = undefined
      controller.abort()
      clearRetry()
      unsubscribe()
    }
  }, [dayScope, seekScope, currentDayScopeRef, seekScopeRef, seekWindowRef, transcriptRootRef, playbackRef])

  useEffect(() => {
    triggerSeekReconcileRef.current?.()
  }, [dayScope, seekScope, transcript?.state, transcript?.identityCoverage, transcript?.viewRef, transcript?.presentationRef, seekWindow.state?.loading])

  return {
    adoptObservedView: snapshot => { observedTranscriptViewRef.current = snapshot },
  }
}
