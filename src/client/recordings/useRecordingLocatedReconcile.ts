import { useEffect, useRef, type MutableRefObject } from 'react'
import type { ArkmeRecordingDay, ArkmeRecordingTranscriptLocation } from '../../types.js'
import { isAuthoritativeBusinessFailedTranscript } from './recording-day-refresh.js'
import {
  computeBoundedBackoffMs,
  isRecordingForeground,
  subscribeRecordingForeground,
  type BoundedBackoffOptions,
} from './recording-foreground-lifecycle.js'
import { captureRecordingScrollAnchor, type RecordingScrollAnchor } from './recording-scroll-anchor.js'
import { recordingItemPlaybackRef } from './useRecordingPlayback.js'
import type { useRecordingTranscriptContext } from './useRecordingTranscriptContext.js'
import type { useRecordingTranscriptLocation } from './useRecordingTranscriptLookup.js'

const LOCATED_RECONCILE_BACKOFF: BoundedBackoffOptions = {
  baseMs: 2_000,
  maxFastRetries: 4,
  fastCapMs: 16_000,
  recoveryMs: 60_000,
}

type LocatedSeed = ArkmeRecordingTranscriptLocation | undefined
type LocatedVersionBaseline =
  | { scope: string; seed?: LocatedSeed | undefined; status: 'unknown' }
  | { scope: string; seed?: LocatedSeed | undefined; status: 'known'; viewRef: string; presentationRef: string }

export interface UseRecordingLocatedReconcileOptions {
  dayScope: string
  currentDayScopeRef: MutableRefObject<string>
  transcript?: ArkmeRecordingDay['transcript'] | undefined
  location: ReturnType<typeof useRecordingTranscriptLocation>
  context: ReturnType<typeof useRecordingTranscriptContext>
  contextAnchorRef: MutableRefObject<{ focusItemId: string; anchor: RecordingScrollAnchor } | undefined>
  transcriptRootRef: MutableRefObject<HTMLDivElement | null>
  playbackRef: MutableRefObject<{ activeItemRef?: string } | undefined>
}

/**
 * Dedicated located-sentence + context reconciliation owner:
 * - Preserves explicit `{ status: 'unknown' }` when cold-start `locate()` begins before any day
 *   snapshot is loaded, so whichever order day & locate arrive in, an authoritative verification
 *   runs against the first available day snapshot before establishing a known baseline.
 * - Rebuilds the full loaded before/after context span around the refreshed seed (resuming across
 *   slices on dense backfills and converging both sides symmetrically) before atomic publish.
 * - Consumes a transcript version strictly after probe + context rebuild succeed (or confirm missing),
 *   with bounded visibility/online-gated backoff on transient failures.
 */
export function useRecordingLocatedReconcile({
  dayScope,
  currentDayScopeRef,
  transcript,
  location,
  context,
  contextAnchorRef,
  transcriptRootRef,
  playbackRef,
}: UseRecordingLocatedReconcileOptions): void {
  const located = location.state?.kind === 'ready' ? location.state.value : undefined
  const locating = location.state?.kind === 'loading'
  const locatedRef = useRef(located)
  locatedRef.current = located
  const contextItemsRef = useRef(context.items)
  contextItemsRef.current = context.items
  const locationProbeRef = useRef(location.probeCurrent)
  locationProbeRef.current = location.probeCurrent
  const locationCommitRef = useRef(location.commitRefresh)
  locationCommitRef.current = location.commitRefresh
  const locationClearRef = useRef(location.clear)
  locationClearRef.current = location.clear
  const contextReconcileRef = useRef(context.reconcileSeed)
  contextReconcileRef.current = context.reconcileSeed
  const contextCommitRef = useRef(context.commitReconciled)
  contextCommitRef.current = context.commitReconciled

  const locateStartedVersionRef = useRef<LocatedVersionBaseline>({ scope: '', status: 'unknown' })
  const locatedBaselineRef = useRef<LocatedVersionBaseline>({ scope: '', status: 'unknown' })
  const latestLocatedTranscriptRef = useRef({
    scope: dayScope,
    viewRef: transcript?.viewRef ?? '',
    presentationRef: transcript?.presentationRef ?? '',
    noReadableText: transcript !== undefined && (
      transcript.state === 'empty' || isAuthoritativeBusinessFailedTranscript(transcript)
    ),
  })
  latestLocatedTranscriptRef.current = {
    scope: dayScope,
    viewRef: transcript?.viewRef ?? '',
    presentationRef: transcript?.presentationRef ?? '',
    noReadableText: transcript !== undefined && (
      transcript.state === 'empty' || isAuthoritativeBusinessFailedTranscript(transcript)
    ),
  }

  const prevLocatingRef = useRef(false)
  if (locating && !prevLocatingRef.current) {
    const startViewRef = transcript?.viewRef ?? ''
    locateStartedVersionRef.current = startViewRef !== ''
      ? { scope: dayScope, status: 'known', viewRef: startViewRef, presentationRef: transcript?.presentationRef ?? '' }
      : { scope: dayScope, status: 'unknown' }
  }
  prevLocatingRef.current = locating

  if (located !== undefined && (locatedBaselineRef.current.scope !== dayScope || locatedBaselineRef.current.seed !== located)) {
    const started = locateStartedVersionRef.current
    if (started.scope === dayScope && started.status === 'known') {
      locatedBaselineRef.current = {
        scope: dayScope,
        seed: located,
        status: 'known',
        viewRef: started.viewRef,
        presentationRef: started.presentationRef,
      }
    } else {
      locatedBaselineRef.current = { scope: dayScope, seed: located, status: 'unknown' }
    }
  } else if (located === undefined && !locating && locatedBaselineRef.current.seed !== undefined) {
    locatedBaselineRef.current = { scope: dayScope, status: 'unknown' }
  }

  const triggerLocatedReconcileRef = useRef<(() => void) | undefined>(undefined)
  const locatedFocusId = located?.focusItemId ?? ''

  useEffect(() => {
    if (locatedFocusId === '') {
      triggerLocatedReconcileRef.current = undefined
      return
    }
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
      && locatedRef.current !== undefined
      && isRecordingForeground()
    )
    const needsReconcile = () => {
      const activeLocated = locatedRef.current
      const latest = latestLocatedTranscriptRef.current
      if (!activeLocated || latest.scope !== dayScope) return false
      if (latest.noReadableText) return true
      if (latest.viewRef === '') return false
      const base = locatedBaselineRef.current
      if (base.scope !== dayScope) return false
      if (base.status === 'unknown') return true
      if (base.viewRef !== latest.viewRef) return true
      const presentationChanged = base.presentationRef !== ''
        && latest.presentationRef !== ''
        && base.presentationRef !== latest.presentationRef
      if (!presentationChanged) return false
      const currentItems = contextItemsRef.current ?? activeLocated.items
      return currentItems.some(item => item.speakerProvisional === true)
    }
    const scheduleTimer = (delayMs: number) => {
      if (!canRunNow() || retryTimer !== undefined) return
      retryTimer = setTimeout(() => {
        retryTimer = undefined
        void run()
      }, delayMs)
    }
    const scheduleRetry = () => {
      if (!canRunNow() || retryTimer !== undefined) return
      failureRetries += 1
      scheduleTimer(computeBoundedBackoffMs(failureRetries, LOCATED_RECONCILE_BACKOFF))
    }
    const run = async () => {
      if (inFlight || !canRunNow() || !needsReconcile()) return
      clearRetry()
      const target = { ...latestLocatedTranscriptRef.current }
      const activeLocated = locatedRef.current
      if (!activeLocated) return
      if (target.noReadableText) {
        locatedBaselineRef.current = { scope: dayScope, status: 'known', viewRef: target.viewRef, presentationRef: target.presentationRef }
        locationClearRef.current()
        return
      }
      inFlight = true
      let succeeded = false
      let continueSlice = false
      try {
        const probe = await locationProbeRef.current(controller.signal)
        if (controller.signal.aborted || currentDayScopeRef.current !== dayScope || probe.status === 'aborted') return
        if (probe.status === 'error') {
          failedVersionKey = `${target.viewRef}:${target.presentationRef}`
          scheduleRetry()
          return
        }
        if (probe.status === 'missing') {
          locatedBaselineRef.current = { scope: dayScope, status: 'known', viewRef: target.viewRef, presentationRef: target.presentationRef }
          locationCommitRef.current(probe.token, { kind: 'missing' })
          failureRetries = 0
          failedVersionKey = ''
          succeeded = true
          return
        }
        const visibleAnchor = captureRecordingScrollAnchor(transcriptRootRef.current, activeLocated.focusItemId)
        const activePlaybackRef = playbackRef.current?.activeItemRef ?? ''
        const playingItem = activePlaybackRef
          ? (contextItemsRef.current ?? activeLocated.items).find(item => recordingItemPlaybackRef(item) === activePlaybackRef)
          : undefined
        const preserveTimestamps = [
          ...(visibleAnchor && Number.isFinite(visibleAnchor.time) ? [visibleAnchor.time] : []),
          ...(playingItem ? [playingItem.startAtMillis] : []),
        ]
        const versionKey = `${target.viewRef}:${target.presentationRef}`
        const rebuilt = await contextReconcileRef.current(probe.value, controller.signal, preserveTimestamps, versionKey)
        if (controller.signal.aborted || currentDayScopeRef.current !== dayScope || rebuilt.status === 'aborted') return
        if (rebuilt.status === 'continue') {
          failureRetries = 0
          failedVersionKey = ''
          continueSlice = true
          return
        }
        if (rebuilt.status === 'error') {
          failedVersionKey = versionKey
          scheduleRetry()
          return
        }
        const committed = locationCommitRef.current(probe.token, { kind: 'ready', value: probe.value }, () => {
          const anchor = captureRecordingScrollAnchor(transcriptRootRef.current, activeLocated.focusItemId)
          if (anchor) contextAnchorRef.current = { focusItemId: probe.value.focusItemId, anchor }
        })
        if (committed) {
          locatedBaselineRef.current = {
            scope: dayScope,
            seed: probe.value,
            status: 'known',
            viewRef: target.viewRef,
            presentationRef: target.presentationRef,
          }
          contextCommitRef.current(rebuilt.draft)
        }
        failureRetries = 0
        failedVersionKey = ''
        succeeded = true
      } finally {
        inFlight = false
        if (continueSlice && !controller.signal.aborted && retryTimer === undefined && canRunNow()) {
          scheduleTimer(50)
        } else if (succeeded && !controller.signal.aborted && retryTimer === undefined && needsReconcile() && canRunNow()) {
          void run()
        }
      }
    }
    triggerLocatedReconcileRef.current = () => {
      if (inFlight || !needsReconcile() || !canRunNow()) return
      const latest = latestLocatedTranscriptRef.current
      const latestKey = `${latest.viewRef}:${latest.presentationRef}`
      if (retryTimer !== undefined && latestKey === failedVersionKey) return
      void run()
    }
    const unsubscribe = subscribeRecordingForeground({
      onResume: () => {
        if (canRunNow() && needsReconcile() && !inFlight) {
          clearRetry()
          failureRetries = 0
          void run()
        }
      },
      onPause: clearRetry,
    })
    if (needsReconcile()) void run()
    return () => {
      triggerLocatedReconcileRef.current = undefined
      controller.abort()
      clearRetry()
      unsubscribe()
    }
  }, [dayScope, locatedFocusId, currentDayScopeRef, contextAnchorRef, transcriptRootRef, playbackRef])

  useEffect(() => {
    if (locatedFocusId !== '') triggerLocatedReconcileRef.current?.()
  }, [dayScope, locatedFocusId, transcript?.state, transcript?.identityCoverage, transcript?.viewRef, transcript?.presentationRef])
}
