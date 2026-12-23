import { useCallback, useEffect, useRef, useState } from 'react'
import type { ArkmeRecordingTranscriptContext, ArkmeRecordingTranscriptLocation, ArkmeRecordingWorkbenchItem, ArkmeRecordingWindow } from '../../types.js'
import { ArkmeClientError, callArkme } from '../api.js'
import { withArkmeReadDeadline } from '../read-deadline.js'

export type RecordingContextDirection = 'before' | 'after'
type EdgeStatus = 'idle' | 'loading' | 'done' | 'error' | 'changed'
type Edge = { boundary: number; span: number; status: EdgeStatus }
type ContextRead = {
  seed: ArkmeRecordingTranscriptLocation
  controller: AbortController
  dateStamp: number
  dayWindow: ArkmeRecordingWindow | undefined
  start: number
  end: number
  items: ArkmeRecordingWorkbenchItem[]
  revisions: Map<string, string>
  before: Edge
  after: Edge
}

const INITIAL_SPAN = 60_000
const MAX_SPAN = 3_600_000
const MAX_ATTEMPTS = 8
const MAX_RECONCILE_REQUESTS_PER_ROUND = 48

export type RecordingContextReconcileOutcome =
  | { status: 'ready'; draft: ContextRead }
  | { status: 'continue' }
  | { status: 'aborted' }
  | { status: 'error' }

interface PendingContextReconcileDraft {
  versionKey: string
  existing: ContextRead | undefined
  draft: ContextRead
  beforeSpan: number
  afterSpan: number
  beforeDenseCeiling: number
  afterDenseCeiling: number
}

/** Each side owns a non-overlapping continuation and at most one active load. */
export function useRecordingTranscriptContext(seed: ArkmeRecordingTranscriptLocation | undefined, dateStamp: number,
  beforePublish: () => void, dayWindow?: ArkmeRecordingWindow) {
  const current = useRef<ContextRead>()
  const pendingDraftRef = useRef<PendingContextReconcileDraft | undefined>(undefined)
  const live = useRef({ seed, beforePublish })
  live.current = { seed, beforePublish }
  const [snapshot, setSnapshot] = useState<{ seed: ArkmeRecordingTranscriptLocation; items: ArkmeRecordingWorkbenchItem[];
    before: EdgeStatus; after: EdgeStatus }>()

  const load = useCallback(async (direction: RecordingContextDirection, retry = false) => {
    const read = current.current
    if (!read || live.current.seed !== read.seed) return
    const edge = read[direction]
    if (edge.status === 'loading' || edge.status === 'done' || edge.status === 'changed' || edge.status === 'error' && !retry) return
    const earlier = direction === 'before'
    const atEnd = () => earlier ? edge.boundary <= read.start : edge.boundary >= read.end
    const publish = () => {
      if (read.controller.signal.aborted || live.current.seed !== read.seed) return
      setSnapshot({ seed: read.seed, items: read.items, before: read.before.status, after: read.after.status })
    }
    edge.status = 'loading'
    publish()
    try {
      await withArkmeReadDeadline(async signal => {
        for (let attempt = 0; attempt < MAX_ATTEMPTS && !atEnd(); attempt++) {
          const startAtMillis = earlier ? Math.max(read.start, edge.boundary - edge.span) : edge.boundary
          const endAtMillis = earlier ? edge.boundary : Math.min(read.end, edge.boundary + edge.span)
          let page: ArkmeRecordingTranscriptContext
          try {
            page = await callArkme<ArkmeRecordingTranscriptContext>('recordings.transcript.context', {
              dateStamp: read.dateStamp, startAtMillis, endAtMillis, ...(read.dayWindow ? { window: read.dayWindow } : {}),
            }, signal)
          } catch (error) {
            if (error instanceof ArkmeClientError && error.body.code === 'recording-location-range-too-dense' && endAtMillis - startAtMillis > 1) {
              edge.span = Math.max(1, Math.floor((endAtMillis - startAtMillis) / 3)); continue
            }
            throw error
          }
          signal.throwIfAborted()
          if (live.current.seed !== read.seed) return
          if (!Array.isArray(page.items) || page.items.length > 200 || page.items.some((item, index) =>
            !Number.isSafeInteger(item.startAtMillis) || item.startAtMillis < startAtMillis || item.startAtMillis >= endAtMillis
            || index > 0 && item.startAtMillis < page.items[index - 1]!.startAtMillis)) throw new Error('无效的转写上下文')
          const revisions = Object.entries(page.revisions ?? {})
          if (revisions.some(([key, version]) => read.revisions.has(key) && read.revisions.get(key) !== version)) {
            edge.status = 'changed'; return
          }
          edge.boundary = earlier ? startAtMillis : endAtMillis
          if (page.items.length === 0) {
            // Skip quiet intervals without reading the full day or requesting a
            // separate page for every minute of silence.
            edge.span = Math.min(MAX_SPAN, edge.span * 4); continue
          }
          const byId = new Map(read.items.map(item => [item.itemId, item]))
          const incoming = new Set(page.items.map(item => item.itemId))
          const newRows = page.items.some(item => !byId.has(item.itemId))
          for (const [key, version] of revisions) read.revisions.set(key, version)
          if (!newRows) continue
          const remaining = read.items.filter(item => !incoming.has(item.itemId))
          const ordered = page.items.map(item => byId.get(item.itemId) ?? item)
          live.current.beforePublish()
          read.items = (earlier ? [...ordered, ...remaining] : [...remaining, ...ordered]).sort((a, b) => a.startAtMillis - b.startAtMillis)
          edge.span = INITIAL_SPAN
          return
        }
      }, read.controller.signal)
      if (edge.status === 'loading') edge.status = atEnd() ? 'done' : 'idle'
    } catch (error) {
      edge.status = error instanceof ArkmeClientError && error.body.code === 'recording-view-changed' ? 'changed' : 'error'
    }
    publish()
    return read.items
  }, [])

  /**
   * Rebuilds the already-loaded before/after context span around a refreshed seed in the
   * background without altering the currently displayed window or disrupting scroll/playback.
   * Reuses proven adaptive spans and resumes in-progress drafts across slices on dense backfills,
   * and converges BOTH sides symmetrically before returning ready so concurrent edge loads are
   * never overwritten on commit.
   */
  const reconcileSeed = useCallback(async (
    nextSeed: ArkmeRecordingTranscriptLocation,
    signal?: AbortSignal,
    preserveTimestamps: readonly number[] = [],
    versionKey = '',
  ): Promise<RecordingContextReconcileOutcome> => {
    const existing = current.current
    if (!nextSeed.items.length || signal?.aborted) return { status: 'aborted' }
    const effectiveDateStamp = existing?.dateStamp ?? dateStamp
    const effectiveDayWindow = existing?.dayWindow ?? dayWindow
    const end = new Date(effectiveDateStamp)
    end.setDate(end.getDate() + 1)
    const start = Math.max(0, effectiveDayWindow?.dateStamp ?? effectiveDateStamp)
    const stop = effectiveDayWindow?.endStamp ?? end.getTime()
    const seedBefore = Math.min(stop, nextSeed.items[0]!.startAtMillis + 1)
    const seedAfter = Math.max(start, nextSeed.items.at(-1)!.startAtMillis)

    const saved = pendingDraftRef.current
    const canResume = saved !== undefined
      && versionKey !== ''
      && saved.versionKey === versionKey
      && saved.existing === existing
      && saved.draft.seed.focusItemId === nextSeed.focusItemId
      && saved.draft.dateStamp === effectiveDateStamp
      && saved.draft.dayWindow === effectiveDayWindow
      && Object.entries(nextSeed.revisions ?? {}).every(([k, v]) => !saved.draft.revisions.has(k) || saved.draft.revisions.get(k) === v)

    const initialTargetBefore = Math.max(
      start,
      Math.min(existing ? Math.min(seedBefore, existing.before.boundary) : seedBefore, ...preserveTimestamps),
    )
    const initialTargetAfter = Math.min(
      stop,
      Math.max(existing ? Math.max(seedAfter, existing.after.boundary) : seedAfter, ...preserveTimestamps.map(ts => ts + 1)),
    )
    const state: PendingContextReconcileDraft = canResume
      ? saved
      : {
          versionKey,
          existing,
          draft: {
            seed: nextSeed,
            controller: new AbortController(),
            dateStamp: effectiveDateStamp,
            dayWindow: effectiveDayWindow,
            start,
            end: stop,
            items: [...nextSeed.items],
            revisions: new Map(Object.entries(nextSeed.revisions ?? {})),
            before: { boundary: seedBefore, span: INITIAL_SPAN, status: seedBefore > start ? 'idle' : 'done' },
            after: { boundary: seedAfter, span: INITIAL_SPAN, status: seedAfter < stop ? 'idle' : 'done' },
          },
          beforeSpan: Math.min(MAX_SPAN, Math.max(INITIAL_SPAN, Math.abs(seedBefore - initialTargetBefore))),
          afterSpan: Math.min(MAX_SPAN, Math.max(INITIAL_SPAN, Math.abs(initialTargetAfter - seedAfter))),
          beforeDenseCeiling: MAX_SPAN,
          afterDenseCeiling: MAX_SPAN,
        }
    if (canResume) {
      saved.draft.seed = nextSeed
    } else {
      pendingDraftRef.current = undefined
    }
    const { draft } = state

    const getTargetBefore = () => Math.max(
      start,
      Math.min(existing ? Math.min(seedBefore, existing.before.boundary) : seedBefore, ...preserveTimestamps),
    )
    const getTargetAfter = () => Math.min(
      stop,
      Math.max(existing ? Math.max(seedAfter, existing.after.boundary) : seedAfter, ...preserveTimestamps.map(ts => ts + 1)),
    )

    let requestsThisRound = 0
    let advancedThisRound = false

    const stepSide = async (direction: RecordingContextDirection): Promise<'reached' | 'budget' | 'aborted'> => {
      const earlier = direction === 'before'
      const edge = draft[direction]
      const targetBoundary = () => earlier ? getTargetBefore() : getTargetAfter()
      const reached = () => earlier ? edge.boundary <= targetBoundary() : edge.boundary >= targetBoundary()
      let span = earlier ? state.beforeSpan : state.afterSpan
      let denseCeiling = earlier ? state.beforeDenseCeiling : state.afterDenseCeiling
      const saveSpan = () => {
        if (earlier) {
          state.beforeSpan = span
          state.beforeDenseCeiling = denseCeiling
        } else {
          state.afterSpan = span
          state.afterDenseCeiling = denseCeiling
        }
      }
      while (!reached()) {
        if (requestsThisRound >= MAX_RECONCILE_REQUESTS_PER_ROUND) {
          saveSpan()
          return 'budget'
        }
        if (signal?.aborted || current.current !== existing) return 'aborted'
        const target = targetBoundary()
        const remaining = Math.abs(target - edge.boundary)
        const querySpan = Math.max(1, Math.min(remaining, span, denseCeiling))
        const startAtMillis = earlier ? Math.max(target, edge.boundary - querySpan) : edge.boundary
        const endAtMillis = earlier ? edge.boundary : Math.min(target, edge.boundary + querySpan)
        if (endAtMillis <= startAtMillis) break
        requestsThisRound += 1
        let page: ArkmeRecordingTranscriptContext
        try {
          page = await withArkmeReadDeadline(readSignal => callArkme<ArkmeRecordingTranscriptContext>('recordings.transcript.context', {
            dateStamp: draft.dateStamp, startAtMillis, endAtMillis, ...(draft.dayWindow ? { window: draft.dayWindow } : {}),
          }, readSignal), signal)
        } catch (error) {
          if (error instanceof ArkmeClientError && error.body.code === 'recording-location-range-too-dense' && endAtMillis - startAtMillis > 1) {
            const rejectedSpan = endAtMillis - startAtMillis
            span = Math.max(1, Math.floor(rejectedSpan / 3))
            denseCeiling = Math.min(denseCeiling, Math.max(span, Math.floor(rejectedSpan * 0.75)))
            saveSpan()
            continue
          }
          throw error
        }
        if (signal?.aborted || current.current !== existing) return 'aborted'
        if (!Array.isArray(page.items) || page.items.length > 200 || page.items.some((item, index) =>
          !Number.isSafeInteger(item.startAtMillis) || item.startAtMillis < startAtMillis || item.startAtMillis >= endAtMillis
          || index > 0 && item.startAtMillis < page.items[index - 1]!.startAtMillis)) {
          throw new Error('无效的转写上下文')
        }
        const revisions = Object.entries(page.revisions ?? {})
        if (revisions.some(([key, version]) => draft.revisions.has(key) && draft.revisions.get(key) !== version)) {
          pendingDraftRef.current = undefined
          throw new Error('recording-context-revision-changed')
        }
        for (const [key, version] of revisions) draft.revisions.set(key, version)
        edge.boundary = earlier ? startAtMillis : endAtMillis
        advancedThisRound = true
        if (page.items.length === 0) {
          denseCeiling = MAX_SPAN
          span = Math.min(MAX_SPAN, Math.max(INITIAL_SPAN, querySpan * 4))
          saveSpan()
          continue
        }
        const byId = new Map(draft.items.map(item => [item.itemId, item]))
        for (const item of page.items) byId.set(item.itemId, item)
        draft.items = [...byId.values()].sort((a, b) => a.startAtMillis - b.startAtMillis)
        // Preserve proven dense working span; only gently grow on sparse pages (never jump back to 1h).
        if (page.items.length < 40) {
          span = Math.min(denseCeiling, MAX_SPAN, Math.max(INITIAL_SPAN, Math.floor(querySpan * 1.5)))
        } else {
          span = Math.min(denseCeiling, Math.max(1, querySpan))
        }
        saveSpan()
      }
      edge.status = earlier ? (edge.boundary <= draft.start ? 'done' : 'idle') : (edge.boundary >= draft.end ? 'done' : 'idle')
      saveSpan()
      return 'reached'
    }

    try {
      // Converge BOTH sides symmetrically until neither side has an uncovered gap (catches concurrent
      // user `load('before')` extending the before boundary while `after` was awaiting network!).
      while (getTargetBefore() < draft.before.boundary || getTargetAfter() > draft.after.boundary) {
        if (getTargetBefore() < draft.before.boundary) {
          const outcome = await stepSide('before')
          if (outcome === 'aborted') return { status: 'aborted' }
          if (outcome === 'budget') {
            if (!advancedThisRound) {
              pendingDraftRef.current = undefined
              return { status: 'error' }
            }
            if (versionKey !== '') pendingDraftRef.current = state
            return { status: 'continue' }
          }
        }
        if (getTargetAfter() > draft.after.boundary) {
          const outcome = await stepSide('after')
          if (outcome === 'aborted') return { status: 'aborted' }
          if (outcome === 'budget') {
            if (!advancedThisRound) {
              pendingDraftRef.current = undefined
              return { status: 'error' }
            }
            if (versionKey !== '') pendingDraftRef.current = state
            return { status: 'continue' }
          }
        }
      }
      if (signal?.aborted || current.current !== existing) return { status: 'aborted' }
      pendingDraftRef.current = undefined
      return { status: 'ready', draft }
    } catch {
      if (signal?.aborted || current.current !== existing) return { status: 'aborted' }
      return { status: 'error' }
    }
  }, [dateStamp, dayWindow])

  const commitReconciled = useCallback((draft: ContextRead) => {
    const previous = current.current
    pendingDraftRef.current = undefined
    current.current = draft
    previous?.controller.abort()
    setSnapshot({ seed: draft.seed, items: draft.items, before: draft.before.status, after: draft.after.status })
  }, [])

  useEffect(() => {
    if (!seed?.items.length || typeof window === 'undefined') return
    if (current.current?.seed === seed && current.current.dateStamp === dateStamp && current.current.dayWindow === dayWindow) {
      const adopted = current.current
      return () => {
        adopted.controller.abort()
        if (current.current === adopted) current.current = undefined
      }
    }
    pendingDraftRef.current = undefined
    const end = new Date(dateStamp)
    end.setDate(end.getDate() + 1)
    const start = Math.max(0, dayWindow?.dateStamp ?? dateStamp), stop = dayWindow?.endStamp ?? end.getTime()
    const controller = new AbortController()
    // Include all rows sharing the seed edge's millisecond on the first read.
    const before = Math.min(stop, seed.items[0]!.startAtMillis + 1)
    const after = Math.max(start, seed.items.at(-1)!.startAtMillis)
    const owned: ContextRead = { seed, controller, dateStamp, dayWindow, start, end: stop, items: seed.items, revisions: new Map(Object.entries(seed.revisions ?? {})),
      before: { boundary: before, span: INITIAL_SPAN, status: before > start ? 'idle' : 'done' },
      after: { boundary: after, span: INITIAL_SPAN, status: after < stop ? 'idle' : 'done' } }
    current.current = owned
    void load('before')
    void load('after')
    return () => {
      owned.controller.abort()
      if (current.current === owned) current.current = undefined
    }
  }, [seed, dateStamp, load, dayWindow])

  const value = snapshot?.seed === seed ? snapshot : undefined
  return { items: value?.items ?? seed?.items, before: value?.before ?? 'idle', after: value?.after ?? 'idle', load, reconcileSeed, commitReconciled }
}
