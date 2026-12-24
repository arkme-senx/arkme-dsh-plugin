// @vitest-environment jsdom
import { useEffect } from 'react'
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { RecordingWatchItem, RecordingWatchPage } from '../src/recording-watch.js'

const mocks = vi.hoisted(() => ({ callArkme: vi.fn() }))
vi.mock('../src/client/api.js', async original => ({
  ...await original<typeof import('../src/client/api.js')>(),
  callArkme: mocks.callArkme,
}))

import { useRecordingWatch, type RecordingWatchState } from '../src/client/recordings/useRecordingWatch.js'
import { recordingRealtimeSignals } from '../src/client/recordings/recording-realtime-signal.js'

const DAY_START = new Date(2026, 11, 23, 0, 0, 0).getTime()
const ACCOUNT = 'test:42'

function watchItem(patch: Partial<RecordingWatchItem> & { taskKey: string }): RecordingWatchItem {
  return {
    kind: 'watch',
    sessionRef: `ref-${patch.taskKey}`,
    sessionKey: `sk-${patch.taskKey}`,
    ownership: 'self',
    fileName: `${patch.taskKey}.m4a`,
    fileSize: 0,
    parsedSize: 0,
    durationMillis: 60_000,
    startAtMillis: DAY_START + 60_000,
    endAtMillis: DAY_START + 120_000,
    createdAtMillis: DAY_START + 60_000,
    updatedAtMillis: 0,
    ownerVersion: 1,
    uploadedByViewer: true,
    status: 'completed',
    statusDetail: '已完成',
    progress: null,
    pending: false,
    readable: true,
    ...patch,
  }
}

function Harness({
  active = true,
  dateStamp = DAY_START,
  getKnownSessionKeys,
  getDisplayedCloudRefs,
  isBaselineItemStale,
  onState,
}: {
  active?: boolean
  dateStamp?: number
  getKnownSessionKeys?: () => ReadonlySet<string> | undefined
  getDisplayedCloudRefs?: () => ReadonlyMap<string, string>
  isBaselineItemStale?: (item: RecordingWatchItem) => boolean
  onState(value: RecordingWatchState): void
}) {
  const state = useRecordingWatch({ accountScope: ACCOUNT, dateStamp, active, getKnownSessionKeys, getDisplayedCloudRefs, isBaselineItemStale })
  useEffect(() => { onState(state) }, [onState, state])
  return null
}

describe('useRecordingWatch & recordingRealtimeSignals', () => {
  let host: HTMLDivElement
  let root: Root
  let latest: RecordingWatchState
  let online = true
  let visibility: DocumentVisibilityState = 'visible'

  beforeEach(() => {
    vi.useFakeTimers()
    Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true })
    online = true
    visibility = 'visible'
    Object.defineProperty(navigator, 'onLine', { configurable: true, get: () => online })
    Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => visibility })
    recordingRealtimeSignals.reset()
    mocks.callArkme.mockReset()
    host = document.createElement('div')
    document.body.append(host)
    root = createRoot(host)
  })

  afterEach(async () => {
    await act(async () => { root.unmount() })
    host.remove()
    recordingRealtimeSignals.reset()
    vi.useRealTimers()
  })

  it('wakes within 200ms on SSE recording_day_changed, coalesces bursts, uses 60s safety net when SSE connected, and falls back to 10s on SSE disconnect', async () => {
    const items: RecordingWatchItem[] = [watchItem({ taskKey: 'r1' })]
    mocks.callArkme.mockImplementation(async (): Promise<RecordingWatchPage> => ({
      items: [...items],
      nextCursor: '',
      realtimeInvalidation: true,
    }))
    const source = Symbol('shell')
    recordingRealtimeSignals.setConnected(ACCOUNT, true, source)

    await act(async () => { root.render(<Harness onState={s => { latest = s }} />) })
    expect(latest.ready).toBe(true)
    expect(latest.realtimeActive).toBe(true)
    expect(mocks.callArkme).toHaveBeenCalledTimes(1)

    // 55s idle: 0 extra polls while SSE is connected.
    await act(async () => { await vi.advanceTimersByTimeAsync(55_000) })
    expect(mocks.callArkme).toHaveBeenCalledTimes(1)

    // Safety net fires at 60s.
    await act(async () => { await vi.advanceTimersByTimeAsync(6_000) })
    expect(mocks.callArkme).toHaveBeenCalledTimes(2)

    // Burst of 4 SSE wakes coalesces into 1 probe within 200ms.
    items.push(watchItem({ taskKey: 'r2', startAtMillis: DAY_START + 300_000, status: 'uploading', statusDetail: '同步中', pending: true, readable: false }))
    await act(async () => {
      recordingRealtimeSignals.wake(ACCOUNT, 'recording_day_changed')
      recordingRealtimeSignals.wake(ACCOUNT, 'recording_day_changed')
      recordingRealtimeSignals.wake(ACCOUNT, 'recording_day_changed')
      await vi.advanceTimersByTimeAsync(250)
    })
    expect(mocks.callArkme).toHaveBeenCalledTimes(3)
    expect(latest.items.map(i => i.taskKey)).toEqual(['r1', 'r2'])
    expect(latest.changedKeys.has('r2')).toBe(true)
    expect(latest.changedKeys.has('r1')).toBe(false)

    // Finish r2, then disconnect SSE -> idle cadence drops from 60s to 10s fallback.
    items[1] = watchItem({ taskKey: 'r2', startAtMillis: DAY_START + 300_000, status: 'completed', pending: false, readable: true })
    await act(async () => {
      recordingRealtimeSignals.wake(ACCOUNT, 'recording_day_changed')
      await vi.advanceTimersByTimeAsync(250)
    })
    expect(latest.bodyRevision).toBeGreaterThan(0)
    const countBeforeDisconnect = mocks.callArkme.mock.calls.length

    await act(async () => {
      recordingRealtimeSignals.setConnected(ACCOUNT, false, source)
      await vi.advanceTimersByTimeAsync(10_500)
    })
    expect(latest.realtimeActive).toBe(false)
    expect(mocks.callArkme.mock.calls.length).toBe(countBeforeDisconnect + 1)
  })

  it('discovers early-morning backfill on page 2 via SSE continuation sweep and does not falsely delete equal-timestamp head ties', async () => {
    const tieTime = DAY_START + 600_000
    let page1: RecordingWatchItem[] = [
      watchItem({ taskKey: 'h1', startAtMillis: tieTime + 50_000 }),
      watchItem({ taskKey: 'h2', startAtMillis: tieTime + 40_000 }),
      watchItem({ taskKey: 'h3', startAtMillis: tieTime + 30_000 }),
      watchItem({ taskKey: 'h4', startAtMillis: tieTime + 20_000 }),
      watchItem({ taskKey: 'tie-a', startAtMillis: tieTime }),
    ]
    let page2: RecordingWatchItem[] = [
      watchItem({ taskKey: 'tie-b', startAtMillis: tieTime }),
      watchItem({ taskKey: 'morning-1', startAtMillis: DAY_START + 10_000 }),
    ]
    mocks.callArkme.mockImplementation(async (_op: string, params: { cursor?: string }): Promise<RecordingWatchPage> => {
      if (!params.cursor) return { items: page1, nextCursor: 'cursor-p2', realtimeInvalidation: true }
      return { items: page2, nextCursor: '', realtimeInvalidation: true }
    })
    recordingRealtimeSignals.setConnected(ACCOUNT, true)

    await act(async () => { root.render(<Harness onState={s => { latest = s }} />) })
    expect(latest.items.map(i => i.taskKey)).toHaveLength(5)

    // Early-morning backfill arrives on page 2 while head (page 1) is unchanged!
    page2 = [
      ...page2,
      watchItem({ taskKey: 'morning-backfill', startAtMillis: DAY_START + 5_000, status: 'uploading', pending: true, readable: false }),
    ]
    await act(async () => {
      recordingRealtimeSignals.wake(ACCOUNT, 'recording_day_changed')
      await vi.advanceTimersByTimeAsync(250)
    })
    expect(latest.items.some(i => i.taskKey === 'morning-backfill')).toBe(true)

    // New recording pushes tie-a off page 1 while headFloor === tieTime: tie-a MUST NOT be falsely deleted!
    page1 = [
      watchItem({ taskKey: 'h0-newest', startAtMillis: tieTime + 60_000 }),
      watchItem({ taskKey: 'h1', startAtMillis: tieTime + 50_000 }),
      watchItem({ taskKey: 'h2', startAtMillis: tieTime + 40_000 }),
      watchItem({ taskKey: 'h3', startAtMillis: tieTime + 30_000 }),
      watchItem({ taskKey: 'tie-b', startAtMillis: tieTime }),
    ]
    await act(async () => {
      recordingRealtimeSignals.wake(ACCOUNT, 'recording_day_changed')
      await vi.advanceTimersByTimeAsync(250)
    })
    expect(latest.items.some(i => i.taskKey === 'tie-a')).toBe(true)
    expect(latest.items.some(i => i.taskKey === 'h0-newest')).toBe(true)
  })

  it('accepts progress-only ticks without bumping revision, accepts quota_paused (same ownerVersion) and failed->processing retry, and pauses while hidden/offline', async () => {
    let current = watchItem({ taskKey: 'p1', status: 'processing', statusDetail: '处理中', progress: 0.25, pending: true, readable: false, ownerVersion: 2 })
    mocks.callArkme.mockImplementation(async (): Promise<RecordingWatchPage> => ({
      items: [current],
      nextCursor: '',
      realtimeInvalidation: false,
    }))

    await act(async () => { root.render(<Harness onState={s => { latest = s }} />) })
    const baseRevision = latest.revision
    const baseBody = latest.bodyRevision

    // Progress-only update: updates progress without bumping revision or bodyRevision.
    current = { ...current, progress: 0.65 }
    await act(async () => { await vi.advanceTimersByTimeAsync(3_100) })
    expect(latest.items[0]?.progress).toBe(0.65)
    expect(latest.revision).toBe(baseRevision)
    expect(latest.bodyRevision).toBe(baseBody)

    // Quota pause without ownerVersion bump is accepted immediately.
    current = { ...current, status: 'paused', statusDetail: '额度不足已暂停', progress: null, pending: false, ownerVersion: 2 }
    await act(async () => { await vi.advanceTimersByTimeAsync(3_100) })
    expect(latest.items[0]?.status).toBe('paused')
    expect(latest.revision).toBe(baseRevision + 1)

    // Manual retry: paused/failed -> processing with same/higher version is accepted.
    current = { ...current, status: 'processing', statusDetail: '处理中', progress: 0.1, pending: true, ownerVersion: 2 }
    await act(async () => { await vi.advanceTimersByTimeAsync(10_100) })
    expect(latest.items[0]?.status).toBe('processing')
    expect(latest.items[0]?.pending).toBe(true)

    // Hidden pauses polling completely.
    const callsBeforeHide = mocks.callArkme.mock.calls.length
    visibility = 'hidden'
    await act(async () => {
      document.dispatchEvent(new Event('visibilitychange'))
      await vi.advanceTimersByTimeAsync(30_000)
    })
    expect(mocks.callArkme.mock.calls.length).toBe(callsBeforeHide)

    // Becoming visible resumes with a single coalesced probe.
    visibility = 'visible'
    await act(async () => {
      document.dispatchEvent(new Event('visibilitychange'))
      window.dispatchEvent(new Event('focus'))
      await vi.advanceTimersByTimeAsync(200)
    })
    expect(mocks.callArkme.mock.calls.length).toBe(callsBeforeHide + 1)
  })

  it('tracks multi-source SSE connection state so unmounting an optional surface does not clear primary connection', () => {
    const primary = Symbol('shell')
    const dropdown = Symbol('dropdown')
    recordingRealtimeSignals.setConnected(ACCOUNT, true, primary)
    recordingRealtimeSignals.setConnected(ACCOUNT, true, dropdown)
    expect(recordingRealtimeSignals.isConnected(ACCOUNT)).toBe(true)

    recordingRealtimeSignals.setConnected(ACCOUNT, false, dropdown)
    expect(recordingRealtimeSignals.isConnected(ACCOUNT)).toBe(true)

    recordingRealtimeSignals.setConnected(ACCOUNT, false, primary)
    expect(recordingRealtimeSignals.isConnected(ACCOUNT)).toBe(false)
  })

  it('distinguishes genuine missing readable backfill from historical page-2 rows via getKnownSessionKeys on initial sweep', async () => {
    const page1 = Array.from({ length: 5 }, (_, i) => watchItem({ taskKey: `h${i}`, sessionKey: `sk-h${i}`, startAtMillis: DAY_START + (10 - i) * 60_000 }))
    const page2 = [
      watchItem({ taskKey: 'old-morning', sessionKey: 'sk-old-morning', startAtMillis: DAY_START + 60_000, readable: true }),
      watchItem({ taskKey: 'missed-backfill', sessionKey: 'sk-missed-backfill', startAtMillis: DAY_START + 30_000, readable: true }),
    ]
    const known = new Set(['sk-h0', 'sk-h1', 'sk-h2', 'sk-h3', 'sk-h4', 'sk-old-morning'])
    mocks.callArkme.mockImplementation(async (_op: string, params: { cursor?: string }): Promise<RecordingWatchPage> => (
      !params.cursor
        ? { items: page1, headCount: page1.length, nextCursor: 'p2', realtimeInvalidation: false }
        : { items: page2, headCount: page2.length, nextCursor: '', realtimeInvalidation: false }
    ))

    await act(async () => {
      root.render(<Harness getKnownSessionKeys={() => known} onState={s => { latest = s }} />)
    })
    expect(latest.bodyRevision).toBe(0)

    // Advance 60s to trigger the first-ever continuation sweep on legacy server.
    await act(async () => { await vi.advanceTimersByTimeAsync(60_500) })
    expect(latest.bodyRevision).toBe(1)
    expect(latest.changedKeys.has('missed-backfill')).toBe(true)
    expect(latest.changedKeys.has('old-morning')).toBe(false)
  })

  it('runs burst sweep on visibility resume to catch hidden-period backfills, uses headCount strictly for headFloor, and reports removedTaskKeys', async () => {
    const t = DAY_START + 600_000
    let page1 = [
      watchItem({ taskKey: 'h1', startAtMillis: t + 50_000 }),
      watchItem({ taskKey: 'h2', startAtMillis: t + 40_000 }),
      watchItem({ taskKey: 'h3', startAtMillis: t + 30_000 }),
      watchItem({ taskKey: 'h4', startAtMillis: t + 20_000 }),
      watchItem({ taskKey: 'h5', startAtMillis: t + 10_000 }),
    ]
    let page2 = [
      watchItem({ taskKey: 'old-pending', startAtMillis: DAY_START + 5_000, status: 'processing', pending: true, readable: false }),
    ]
    mocks.callArkme.mockImplementation(async (_op: string, params: { cursor?: string; pendingSessionRefs?: string[] }): Promise<RecordingWatchPage> => {
      if (!params.cursor) {
        const allItems = [...page1, ...page2]
        const byRef = new Map(allItems.map(item => [item.sessionRef, item]))
        const headKeys = new Set(page1.map(item => item.taskKey))
        const extra: RecordingWatchItem[] = []
        const unavailableTaskKeys: string[] = []
        for (const ref of params.pendingSessionRefs ?? []) {
          const found = byRef.get(ref)
          if (found) {
            if (!headKeys.has(found.taskKey)) extra.push(found)
          } else {
            unavailableTaskKeys.push(ref.replace(/^ref-/, ''))
          }
        }
        return {
          items: [...page1, ...extra],
          headCount: page1.length,
          nextCursor: 'p2',
          ...(unavailableTaskKeys.length > 0 ? { unavailableTaskKeys } : {}),
          realtimeInvalidation: true,
        }
      }
      return { items: page2, headCount: page2.length, nextCursor: '', realtimeInvalidation: true }
    })
    recordingRealtimeSignals.setConnected(ACCOUNT, true)

    await act(async () => { root.render(<Harness onState={s => { latest = s }} />) })
    // Hide tab; while hidden, an early-morning backfill arrives on page 2 and h2 is deleted from page 1.
    visibility = 'hidden'
    await act(async () => { document.dispatchEvent(new Event('visibilitychange')) })

    page1 = [
      watchItem({ taskKey: 'h1', startAtMillis: t + 50_000 }),
      watchItem({ taskKey: 'h3', startAtMillis: t + 30_000 }),
      watchItem({ taskKey: 'h4', startAtMillis: t + 20_000 }),
      watchItem({ taskKey: 'h5', startAtMillis: t + 10_000 }),
      watchItem({ taskKey: 'h6', startAtMillis: t + 5_000 }),
    ]
    page2 = [
      page2[0]!,
      watchItem({ taskKey: 'hidden-backfill', startAtMillis: DAY_START + 15_000, status: 'completed', pending: false, readable: true }),
    ]

    visibility = 'visible'
    await act(async () => {
      document.dispatchEvent(new Event('visibilitychange'))
      await vi.advanceTimersByTimeAsync(200)
    })
    expect(latest.items.some(i => i.taskKey === 'hidden-backfill')).toBe(true)
    expect(latest.items.some(i => i.taskKey === 'h2')).toBe(false)
    expect(latest.removedTaskKeys.has('h2')).toBe(true)

    // Subsequent head probe appends old-pending via batch-get (timestamp way earlier than headFloor):
    // headCount=5 ensures h6 (pushed off page 1 by new h0) is NOT falsely deleted because headFloor stays t+10_000!
    page1 = [
      watchItem({ taskKey: 'h0', startAtMillis: t + 60_000 }),
      watchItem({ taskKey: 'h1', startAtMillis: t + 50_000 }),
      watchItem({ taskKey: 'h3', startAtMillis: t + 30_000 }),
      watchItem({ taskKey: 'h4', startAtMillis: t + 20_000 }),
      watchItem({ taskKey: 'h5', startAtMillis: t + 10_000 }),
    ]
    await act(async () => { await vi.advanceTimersByTimeAsync(5_200) })
    expect(latest.items.some(i => i.taskKey === 'h6')).toBe(true)
    expect(latest.removedTaskKeys.has('h6')).toBe(false)
  })

  it('rotates >20 pendingSessionRefs across probes and still runs periodic 60s continuation sweep while pending exists', async () => {
    const allPending = Array.from({ length: 25 }, (_, i) =>
      watchItem({ taskKey: `p-${String(i).padStart(2, '0')}`, startAtMillis: DAY_START + (i + 1) * 10_000, status: 'processing', pending: true, readable: false }),
    )
    const sentBatches: string[][] = []
    let page2Reads = 0
    mocks.callArkme.mockImplementation(async (_op: string, params: { cursor?: string; pendingSessionRefs?: string[] }): Promise<RecordingWatchPage> => {
      if (params.pendingSessionRefs) sentBatches.push(params.pendingSessionRefs)
      if (!params.cursor) {
        return { items: allPending.slice(0, 5), headCount: 5, nextCursor: 'p2', realtimeInvalidation: true }
      }
      page2Reads += 1
      return { items: allPending.slice(5), headCount: 20, nextCursor: '', realtimeInvalidation: true }
    })
    recordingRealtimeSignals.setConnected(ACCOUNT, true)

    await act(async () => { root.render(<Harness onState={s => { latest = s }} />) })
    // Trigger burst sweep via SSE wake so all 25 pending items enter byTaskKey.
    await act(async () => {
      recordingRealtimeSignals.wake(ACCOUNT, 'recording_day_changed')
      await vi.advanceTimersByTimeAsync(250)
    })
    expect(latest.items).toHaveLength(25)

    // Advance 61s: multiple 5s pending probes rotate batches across all 25 pending items AND periodic 60s sweep fires!
    const readsBefore = page2Reads
    await act(async () => { await vi.advanceTimersByTimeAsync(61_000) })
    const uniqueProbed = new Set(sentBatches.flat())
    expect(uniqueProbed.size).toBe(25)
    expect(sentBatches.every(batch => batch.length <= 20)).toBe(true)
    expect(page2Reads).toBeGreaterThan(readsBefore)
  })

  it('reconciles first successful head baseline against already-loaded empty day after initial watch failure (no missed completed recording)', async () => {
    let failFirst = true
    const finished = watchItem({ taskKey: 'done-while-offline', sessionKey: 'sk-done-while-offline', readable: true, pending: false })
    mocks.callArkme.mockImplementation(async (): Promise<RecordingWatchPage> => {
      if (failFirst) {
        failFirst = false
        throw new Error('temporary network error')
      }
      return { items: [finished], headCount: 1, nextCursor: '', realtimeInvalidation: true }
    })

    // Loaded day already settled as empty (`known = Set {}`), while first watch probe failed.
    await act(async () => {
      root.render(<Harness getKnownSessionKeys={() => new Set()} onState={s => { latest = s }} />)
      await vi.advanceTimersByTimeAsync(100)
    })
    expect(latest.ready).toBe(false)

    // Backoff timer retries watch -> first successful probe sees finished recording missing from empty day -> bumps bodyRevision without any SSE!
    await act(async () => { await vi.advanceTimersByTimeAsync(5_500) })
    expect(latest.ready).toBe(true)
    expect(latest.bodyRevision).toBe(1)
    expect(latest.changedKeys.has('done-while-offline')).toBe(true)
  })

  it('publishes head page changes atomically even when continuation page 2 fails on resume burst sweep', async () => {
    let head = [
      watchItem({ taskKey: 'h1', status: 'processing', pending: true, readable: false }),
      watchItem({ taskKey: 'h2' }),
      watchItem({ taskKey: 'h3' }),
      watchItem({ taskKey: 'h4' }),
      watchItem({ taskKey: 'h5' }),
    ]
    let failPage2 = false
    mocks.callArkme.mockImplementation(async (_op: string, params: { cursor?: string }): Promise<RecordingWatchPage> => {
      if (!params.cursor) return { items: head, headCount: 5, nextCursor: 'p2', realtimeInvalidation: true }
      if (failPage2) throw new Error('page 2 timeout')
      return { items: [watchItem({ taskKey: 'old-1', startAtMillis: DAY_START + 1_000 })], headCount: 1, nextCursor: '', realtimeInvalidation: true }
    })
    recordingRealtimeSignals.setConnected(ACCOUNT, true)

    await act(async () => { root.render(<Harness onState={s => { latest = s }} />) })
    expect(latest.bodyRevision).toBe(0)

    // Hide tab -> h1 finishes -> resume triggers head + burst page 2 where page 2 fails!
    visibility = 'hidden'
    await act(async () => { document.dispatchEvent(new Event('visibilitychange')) })

    head = [
      watchItem({ taskKey: 'h1', status: 'completed', pending: false, readable: true, ownerVersion: 2 }),
      ...head.slice(1),
    ]
    failPage2 = true
    visibility = 'visible'
    await act(async () => {
      document.dispatchEvent(new Event('visibilitychange'))
      await vi.advanceTimersByTimeAsync(250)
    })
    // Head completion MUST already be published to React state even though page 2 threw!
    expect(latest.bodyRevision).toBe(1)
    expect(latest.items.find(i => i.taskKey === 'h1')?.readable).toBe(true)
  })

  it('detects non-head cross-device deletion of a Files-tab historical row during multi-tick periodic sweep via batch-get verification', async () => {
    const page1 = Array.from({ length: 5 }, (_, i) => watchItem({ taskKey: `h${i}`, startAtMillis: DAY_START + (20 - i) * 60_000 }))
    const page2 = [watchItem({ taskKey: 'p2-kept', startAtMillis: DAY_START + 60_000 })]
    // Files tab already loaded 'p2-deleted' (6th file) BEFORE watch ever scanned page 2!
    const displayedCloud = new Map<string, string>([
      ...page1.map(i => [i.taskKey, i.sessionRef] as const),
      ['p2-kept', 'ref-p2-kept'],
      ['p2-deleted', 'ref-p2-deleted'],
    ])
    mocks.callArkme.mockImplementation(async (_op: string, params: { cursor?: string; pendingSessionRefs?: string[] }): Promise<RecordingWatchPage> => {
      if (params.pendingSessionRefs?.includes('ref-p2-deleted')) {
        return { items: page1, headCount: 5, nextCursor: 'p2', unavailableTaskKeys: ['p2-deleted'], realtimeInvalidation: true }
      }
      if (!params.cursor) return { items: page1, headCount: 5, nextCursor: 'p2', realtimeInvalidation: true }
      return { items: page2, headCount: 1, nextCursor: '', realtimeInvalidation: true }
    })
    recordingRealtimeSignals.setConnected(ACCOUNT, true)

    await act(async () => {
      root.render(<Harness getDisplayedCloudRefs={() => displayedCloud} onState={s => { latest = s }} />)
    })
    expect(latest.removedTaskKeys.has('p2-deleted')).toBe(false)

    // 60s periodic continuation sweep finishes page 2 -> sees p2-deleted missing from full cycle -> verifies via batch-get -> confirms removal!
    await act(async () => { await vi.advanceTimersByTimeAsync(60_500) })
    expect(latest.removedTaskKeys.has('p2-deleted')).toBe(true)
    expect(latest.removedTaskKeys.has('p2-kept')).toBe(false)
  })

  it('publishes newly discovered non-readable/failed terminal file on initial continuation sweep without false bodyRevision', async () => {
    const page1 = Array.from({ length: 5 }, (_, i) => watchItem({ taskKey: `h${i}`, sessionKey: `sk-h${i}`, startAtMillis: DAY_START + (10 - i) * 60_000 }))
    const page2 = [
      watchItem({ taskKey: 'old-ok', sessionKey: 'sk-old-ok', startAtMillis: DAY_START + 60_000 }),
      watchItem({ taskKey: 'failed-backfill', sessionKey: 'sk-failed-backfill', startAtMillis: DAY_START + 10_000, status: 'failed', statusDetail: '处理失败', pending: false, readable: false }),
    ]
    const known = new Set(['sk-h0', 'sk-h1', 'sk-h2', 'sk-h3', 'sk-h4', 'sk-old-ok'])
    mocks.callArkme.mockImplementation(async (_op: string, params: { cursor?: string }): Promise<RecordingWatchPage> => (
      !params.cursor
        ? { items: page1, headCount: 5, nextCursor: 'p2', realtimeInvalidation: false }
        : { items: page2, headCount: 2, nextCursor: '', realtimeInvalidation: false }
    ))

    await act(async () => { root.render(<Harness getKnownSessionKeys={() => known} onState={s => { latest = s }} />) })
    expect(latest.items.some(i => i.taskKey === 'failed-backfill')).toBe(false)

    // First continuation sweep discovers failed-backfill: MUST publish into latest.items even though bodyRevision stays 0!
    await act(async () => { await vi.advanceTimersByTimeAsync(60_500) })
    expect(latest.items.some(i => i.taskKey === 'failed-backfill')).toBe(true)
    expect(latest.bodyRevision).toBe(0)
  })

  it('detects non-head Transcript-only deletion via bidirectional knownSessionKeys check when day shrinks to 1 page', async () => {
    const head5 = Array.from({ length: 5 }, (_, i) => watchItem({ taskKey: `h${i}`, sessionKey: `sk-h${i}`, startAtMillis: DAY_START + (10 - i) * 60_000 }))
    let hasSixth = true
    // Transcript already loaded all 6 sessions, including sk-6 on page 2.
    const known = new Set(['sk-h0', 'sk-h1', 'sk-h2', 'sk-h3', 'sk-h4', 'sk-6'])
    mocks.callArkme.mockImplementation(async (): Promise<RecordingWatchPage> => (
      hasSixth
        ? { items: head5, headCount: 5, nextCursor: 'p2', realtimeInvalidation: false }
        : { items: head5, headCount: 5, nextCursor: '', realtimeInvalidation: false }
    ))

    await act(async () => { root.render(<Harness getKnownSessionKeys={() => known} onState={s => { latest = s }} />) })
    expect(latest.bodyRevision).toBe(0)

    // Phone deletes 6th recording before page 2 was ever swept -> next head probe returns all 5 with nextCursor=''!
    hasSixth = false
    await act(async () => { await vi.advanceTimersByTimeAsync(10_500) })
    expect(latest.bodyRevision).toBe(1)
  })

  it('advances full-cycle periodic cursor past 105 items (>5 burst pages) even under continuous SSE wakes every 20s', async () => {
    const pages: RecordingWatchItem[][] = Array.from({ length: 7 }, (_, p) => {
      const size = p === 0 ? 5 : 20
      return Array.from({ length: size }, (_, idx) => watchItem({
        taskKey: `p${p}-r${idx}`,
        sessionKey: `sk-p${p}-r${idx}`,
        startAtMillis: DAY_START + (7 - p) * 3_600_000 - idx * 10_000,
      }))
    })
    const visitedCursors = new Set<string>()
    mocks.callArkme.mockImplementation(async (_op: string, params: { cursor?: string }): Promise<RecordingWatchPage> => {
      const pageIndex = params.cursor ? Number(params.cursor.replace('p', '')) : 0
      if (params.cursor) visitedCursors.add(params.cursor)
      const items = pages[pageIndex] ?? []
      return {
        items,
        headCount: items.length,
        nextCursor: pageIndex < pages.length - 1 ? `p${pageIndex + 1}` : '',
        realtimeInvalidation: true,
      }
    })
    recordingRealtimeSignals.setConnected(ACCOUNT, true)

    await act(async () => { root.render(<Harness onState={s => { latest = s }} />) })
    // Send SSE wakes every 20s for 7 minutes (far faster than 60s safety net) -> full-cycle cursor MUST still reach p6 (tail >105)!
    for (let tickIdx = 0; tickIdx < 21; tickIdx += 1) {
      await act(async () => {
        await vi.advanceTimersByTimeAsync(20_000)
        recordingRealtimeSignals.wake(ACCOUNT, 'recording_day_changed')
        await vi.advanceTimersByTimeAsync(250)
      })
    }
    expect(visitedCursors.has('p6')).toBe(true)
    expect(latest.items.some(i => i.taskKey === 'p6-r19')).toBe(true)
  })

  it('retains version baseline across active=false->true pauses on the same day so same-day time edits and partial->complete updates refresh transcript', async () => {
    let current = watchItem({
      taskKey: 'r-same-day',
      sessionKey: 'sk-same-day',
      startAtMillis: DAY_START + 9 * 3_600_000,
      endAtMillis: DAY_START + 9 * 3_600_000 + 60_000,
      ownerVersion: 1,
      status: 'processing',
      pending: true,
      readable: true,
    })
    const known = new Set(['sk-same-day'])
    mocks.callArkme.mockImplementation(async (): Promise<RecordingWatchPage> => ({
      items: [current],
      headCount: 1,
      nextCursor: '',
      realtimeInvalidation: true,
    }))
    recordingRealtimeSignals.setConnected(ACCOUNT, true)

    await act(async () => {
      root.render(<Harness active={true} getKnownSessionKeys={() => known} onState={s => { latest = s }} />)
    })
    expect(latest.bodyRevision).toBe(0)

    // Calendar overlay pauses recording surface (`active: false`) on the same day.
    await act(async () => {
      root.render(<Harness active={false} getKnownSessionKeys={() => known} onState={s => { latest = s }} />)
    })

    // While paused, recording's startAtMillis is edited on the same day and partial transcript finishes!
    current = {
      ...current,
      startAtMillis: DAY_START + 10 * 3_600_000,
      endAtMillis: DAY_START + 10 * 3_600_000 + 60_000,
      ownerVersion: 2,
      status: 'completed',
      pending: false,
      readable: true,
    }

    // Returning from Calendar (`active: true`, same dateStamp) MUST detect the change against retained baseline!
    await act(async () => {
      root.render(<Harness active={true} getKnownSessionKeys={() => known} onState={s => { latest = s }} />)
      await vi.advanceTimersByTimeAsync(200)
    })
    expect(latest.bodyRevision).toBe(1)
    expect(latest.changedKeys.has('r-same-day')).toBe(true)
    expect(latest.sseWakeRevision).toBeGreaterThanOrEqual(1)
  })

  it('verifies cross-midnight and Files-only rows via batch-get on 1-page fullDayCovered instead of falsely deleting them', async () => {
    const yesterdayStart = DAY_START - 10 * 60_000
    const todaySealEnd = DAY_START + 15 * 60_000
    const crossMidnight = watchItem({
      taskKey: 'cross-1',
      sessionKey: 'sk-cross-1',
      startAtMillis: yesterdayStart,
      endAtMillis: todaySealEnd,
      status: 'uploading',
      pending: true,
      readable: false,
      captureEndToken: `${todaySealEnd}:stopped`,
    })
    const todayItem = watchItem({ taskKey: 'today-1', sessionKey: 'sk-today-1', startAtMillis: DAY_START + 60_000 })
    const displayedCloud = new Map<string, string>([
      ['today-1', 'ref-today-1'],
      ['cross-1', 'ref-cross-1'],
      ['deleted-files-only', 'ref-deleted-files-only'],
    ])
    mocks.callArkme.mockImplementation(async (_op: string, params: { pendingSessionRefs?: string[] }): Promise<RecordingWatchPage> => {
      if (params.pendingSessionRefs && params.pendingSessionRefs.length > 0) {
        const returned = params.pendingSessionRefs.includes('ref-cross-1') ? [crossMidnight] : []
        const unavailable = params.pendingSessionRefs.includes('ref-deleted-files-only') ? ['deleted-files-only'] : undefined
        return {
          items: [todayItem, ...returned],
          headCount: 1,
          nextCursor: '',
          realtimeInvalidation: true,
          ...(unavailable ? { unavailableTaskKeys: unavailable } : {}),
        }
      }
      // Today's `/recordings/query` only returns today-1 (cross-1 started yesterday with unarrived today media).
      return { items: [todayItem], headCount: 1, nextCursor: '', realtimeInvalidation: true }
    })
    recordingRealtimeSignals.setConnected(ACCOUNT, true)

    await act(async () => {
      root.render(<Harness getDisplayedCloudRefs={() => displayedCloud} onState={s => { latest = s }} />)
      await vi.advanceTimersByTimeAsync(100)
    })
    // cross-1 MUST be preserved via batch-get, while deleted-files-only MUST be confirmed removed!
    expect(latest.removedTaskKeys.has('cross-1')).toBe(false)
    expect(latest.items.some(i => i.taskKey === 'cross-1')).toBe(true)
    expect(latest.removedTaskKeys.has('deleted-files-only')).toBe(true)
  })

  it('re-verifies terminal cross-midnight recordings after 60s on legacy 10s single-page polling and removes them when deleted/moved', async () => {
    const yesterdayStart = DAY_START - 10 * 60_000
    const todaySealEnd = DAY_START + 15 * 60_000
    const crossTerminal = watchItem({
      taskKey: 'cross-term-1',
      sessionKey: 'sk-cross-term-1',
      startAtMillis: yesterdayStart,
      endAtMillis: todaySealEnd,
      status: 'completed',
      pending: false,
      readable: false,
      captureEndToken: `${todaySealEnd}:stopped`,
    })
    const todayItem = watchItem({ taskKey: 'today-only', sessionKey: 'sk-today-only', startAtMillis: DAY_START + 60_000 })
    const displayedCloud = new Map<string, string>([
      ['today-only', 'ref-today-only'],
      ['cross-term-1', 'ref-cross-term-1'],
    ])
    let deletedOnPhone = false
    let batchVerifyCalls = 0
    mocks.callArkme.mockImplementation(async (_op: string, params: { pendingSessionRefs?: string[] }): Promise<RecordingWatchPage> => {
      if (params.pendingSessionRefs?.includes('ref-cross-term-1')) {
        batchVerifyCalls += 1
        return deletedOnPhone
          ? { items: [todayItem], headCount: 1, nextCursor: '', unavailableTaskKeys: ['cross-term-1'], realtimeInvalidation: false }
          : { items: [todayItem, crossTerminal], headCount: 1, nextCursor: '', realtimeInvalidation: false }
      }
      return { items: [todayItem], headCount: 1, nextCursor: '', realtimeInvalidation: false }
    })

    await act(async () => {
      root.render(<Harness getDisplayedCloudRefs={() => displayedCloud} onState={s => { latest = s }} />)
      await vi.advanceTimersByTimeAsync(100)
    })
    expect(batchVerifyCalls).toBe(1)
    expect(latest.items.some(i => i.taskKey === 'cross-term-1')).toBe(true)
    expect(latest.removedTaskKeys.has('cross-term-1')).toBe(false)

    // Delete on phone and advance 50s (five 10s legacy polls): verifiedCrossDayKeys avoids redundant batch-get before 60s.
    deletedOnPhone = true
    await act(async () => { await vi.advanceTimersByTimeAsync(50_000) })
    expect(batchVerifyCalls).toBe(1)

    // Advance past 60s: independent lastCrossDayVerifyAt expires -> re-verifies via batch-get -> confirms deletion!
    await act(async () => { await vi.advanceTimersByTimeAsync(12_000) })
    expect(batchVerifyCalls).toBe(2)
    expect(latest.removedTaskKeys.has('cross-term-1')).toBe(true)
    expect(latest.items.some(i => i.taskKey === 'cross-term-1')).toBe(false)
  })

  it('preserves pending SSE wake across transient head-page failure so retry advances sseWakeRevision', async () => {
    let failNextHead = false
    mocks.callArkme.mockImplementation(async (): Promise<RecordingWatchPage> => {
      if (failNextHead) {
        failNextHead = false
        throw new Error('503 transient watch error')
      }
      return { items: [], headCount: 0, nextCursor: '', realtimeInvalidation: true }
    })
    recordingRealtimeSignals.setConnected(ACCOUNT, true)

    await act(async () => {
      root.render(<Harness onState={s => { latest = s }} />)
      await vi.advanceTimersByTimeAsync(100)
    })
    expect(latest.sseWakeRevision).toBe(0)

    // Single SSE wake arrives, head probe fails transiently -> 5s backoff timer retry succeeds -> sseWakeRevision MUST advance!
    failNextHead = true
    await act(async () => {
      recordingRealtimeSignals.wake(ACCOUNT, 'recording_day_changed')
      await vi.advanceTimersByTimeAsync(350)
    })
    expect(latest.sseWakeRevision).toBe(0)
    await act(async () => { await vi.advanceTimersByTimeAsync(5_500) })
    expect(latest.sseWakeRevision).toBe(1)
  })

  it('verifies a head item that shifts below headFloor on same-day start_at edit instead of falsely deleting it', async () => {
    // 6 recordings: R6 (18:00) .. R1 (13:00). Head page returns top 5 (R6..R2), page 2 has R1.
    const makeRow = (n: number, hour: number) => watchItem({
      taskKey: `r${n}`,
      sessionKey: `sk-r${n}`,
      sessionRef: `ref-r${n}`,
      startAtMillis: DAY_START + hour * 3_600_000,
      endAtMillis: DAY_START + hour * 3_600_000 + 60_000,
    })
    let r6Moved = false
    const verifyRefs: string[][] = []
    mocks.callArkme.mockImplementation(async (_op: string, params: { cursor?: string; pendingSessionRefs?: string[] }): Promise<RecordingWatchPage> => {
      const r6 = makeRow(6, r6Moved ? 8 : 18) // Moved from 18:00 to 08:00 on the SAME day!
      const others = [makeRow(5, 17), makeRow(4, 16), makeRow(3, 15), makeRow(2, 14), makeRow(1, 13)]
      const sorted = [r6, ...others].sort((a, b) => b.startAtMillis - a.startAtMillis)
      if (params.pendingSessionRefs?.length) {
        verifyRefs.push([...params.pendingSessionRefs])
        const byRef = new Map(sorted.map(item => [item.sessionRef, item]))
        const extra = params.pendingSessionRefs.map(ref => byRef.get(ref)).filter((x): x is RecordingWatchItem => Boolean(x))
        const head = sorted.slice(0, 5)
        const headKeys = new Set(head.map(i => i.taskKey))
        return {
          items: [...head, ...extra.filter(i => !headKeys.has(i.taskKey))],
          headCount: head.length,
          nextCursor: 'p2',
          realtimeInvalidation: true,
        }
      }
      if (params.cursor === 'p2') {
        return { items: sorted.slice(5), headCount: 1, nextCursor: '', realtimeInvalidation: true }
      }
      return { items: sorted.slice(0, 5), headCount: 5, nextCursor: 'p2', realtimeInvalidation: true }
    })
    recordingRealtimeSignals.setConnected(ACCOUNT, true)

    await act(async () => {
      root.render(<Harness onState={s => { latest = s }} />)
      await vi.advanceTimersByTimeAsync(100)
    })
    expect(latest.items.some(i => i.taskKey === 'r6')).toBe(true)

    // Move R6 from 18:00 to 08:00 (same day, now 6th item below headFloor=13:00!) and trigger SSE wake.
    r6Moved = true
    await act(async () => {
      recordingRealtimeSignals.wake(ACCOUNT, 'recording_day_changed')
      await vi.advanceTimersByTimeAsync(400)
    })
    expect(verifyRefs.some(refs => refs.includes('ref-r6'))).toBe(true)
    expect(latest.removedTaskKeys.has('r6')).toBe(false)
    expect(latest.items.find(i => i.taskKey === 'r6')?.startAtMillis).toBe(DAY_START + 8 * 3_600_000)
  })

  it('triggers quiet bodyRevision sync on first multi-page sweep when a known tail session is provably stale (e.g. same-day start_at edit or pending completion), with zero bump on unchanged idle days', async () => {
    const makeRow = (n: number, hour: number) => watchItem({
      taskKey: `mp-${n}`,
      sessionKey: `sk-mp-${n}`,
      sessionRef: `ref-mp-${n}`,
      startAtMillis: DAY_START + hour * 3_600_000,
      endAtMillis: DAY_START + hour * 3_600_000 + 60_000,
    })
    const page1 = [makeRow(6, 15), makeRow(5, 14), makeRow(4, 13), makeRow(3, 12), makeRow(2, 11)]
    const page2 = [makeRow(1, 8)] // Moved earlier on the same day from 10:00 to 08:00 (still known sessionKey!)
    const known = new Set(['sk-mp-6', 'sk-mp-5', 'sk-mp-4', 'sk-mp-3', 'sk-mp-2', 'sk-mp-1'])
    const loadedBounds = new Map<string, { minStart: number; maxEnd: number }>([
      ['sk-mp-1', { minStart: DAY_START + 10 * 3_600_000, maxEnd: DAY_START + 10 * 3_600_000 + 60_000 }],
    ])
    const isStale = (item: RecordingWatchItem) => {
      const b = loadedBounds.get(item.sessionKey)
      return b !== undefined && (b.maxEnd <= item.startAtMillis || b.minStart >= item.endAtMillis)
    }
    mocks.callArkme.mockImplementation(async (_op: string, params: { cursor?: string }): Promise<RecordingWatchPage> => {
      if (params.cursor === 'p2') {
        return { items: page2, headCount: 1, nextCursor: '', realtimeInvalidation: false }
      }
      return { items: page1, headCount: 5, nextCursor: 'p2', realtimeInvalidation: false }
    })

    await act(async () => {
      root.render(<Harness getKnownSessionKeys={() => known} isBaselineItemStale={isStale} onState={s => { latest = s }} />)
      await vi.advanceTimersByTimeAsync(100)
    })
    expect(latest.bodyRevision).toBe(0)

    // Advance 61s so first periodic full-cycle sweep discovers stale tail item mp-1 ->
    // quiet bodyRevision bump (0 -> 1) with empty changedKeys!
    await act(async () => { await vi.advanceTimersByTimeAsync(61_000) })
    expect(latest.bodyRevision).toBe(1)
    expect(latest.changedKeys.size).toBe(0)

    // Subsequent periodic sweeps after baselineComplete do NOT bump bodyRevision when unchanged.
    await act(async () => { await vi.advanceTimersByTimeAsync(65_000) })
    expect(latest.bodyRevision).toBe(1)
  })

  it('verifies a single-page item via batch-get when moved to yesterday with physical capture still spanning into today instead of falsely removing it', async () => {
    const yesterdayStart = DAY_START - 10 * 60_000
    const todaySealEnd = DAY_START + 15 * 60_000
    let movedToYesterday = false
    const todayRow = watchItem({
      taskKey: 'hw-move',
      sessionKey: 'sk-hw-move',
      sessionRef: 'ref-hw-move',
      startAtMillis: DAY_START + 10 * 60_000,
      endAtMillis: DAY_START + 35 * 60_000,
    })
    const crossMidnightRow = watchItem({
      taskKey: 'hw-move',
      sessionKey: 'sk-hw-move',
      sessionRef: 'ref-hw-move',
      startAtMillis: yesterdayStart,
      endAtMillis: todaySealEnd,
      captureEndToken: `${todaySealEnd}:stopped`,
    })
    mocks.callArkme.mockImplementation(async (_op: string, params: { pendingSessionRefs?: string[] }): Promise<RecordingWatchPage> => {
      if (!movedToYesterday) {
        return { items: [todayRow], headCount: 1, nextCursor: '', realtimeInvalidation: true }
      }
      if (params.pendingSessionRefs?.includes('ref-hw-move')) {
        return { items: [crossMidnightRow], headCount: 0, nextCursor: '', realtimeInvalidation: true }
      }
      // Confirmed media ended yesterday 23:55 -> today's `/recordings/query` returns empty!
      return { items: [], headCount: 0, nextCursor: '', realtimeInvalidation: true }
    })
    recordingRealtimeSignals.setConnected(ACCOUNT, true)

    await act(async () => {
      root.render(<Harness onState={s => { latest = s }} />)
      await vi.advanceTimersByTimeAsync(100)
    })
    expect(latest.items.some(i => i.taskKey === 'hw-move')).toBe(true)

    movedToYesterday = true
    await act(async () => {
      recordingRealtimeSignals.wake(ACCOUNT, 'recording_day_changed')
      await vi.advanceTimersByTimeAsync(400)
    })
    expect(latest.removedTaskKeys.has('hw-move')).toBe(false)
    expect(latest.items.find(i => i.taskKey === 'hw-move')?.startAtMillis).toBe(yesterdayStart)
    expect(latest.items.find(i => i.taskKey === 'hw-move')?.endAtMillis).toBe(todaySealEnd)
  })

  it('fairly shares the 20-ref batch-get budget between >=20 pending recordings and discovered cross-midnight candidates without spinning every 150ms', async () => {
    const pending25 = Array.from({ length: 25 }, (_, idx) => watchItem({
      taskKey: `pend-${idx}`,
      sessionKey: `sk-pend-${idx}`,
      sessionRef: `ref-pend-${idx}`,
      startAtMillis: DAY_START + (idx + 1) * 60_000,
      endAtMillis: DAY_START + (idx + 1) * 60_000 + 30_000,
      status: 'processing',
      statusDetail: '处理中 · 20%',
      progress: 20,
      pending: true,
      readable: false,
    }))
    const crossA = watchItem({
      taskKey: 'cross-a',
      sessionKey: 'sk-cross-a',
      sessionRef: 'ref-cross-a',
      startAtMillis: DAY_START - 10 * 60_000,
      endAtMillis: DAY_START + 5 * 60_000,
      status: 'completed',
      pending: false,
      readable: true,
    })
    const crossB = watchItem({
      taskKey: 'cross-b',
      sessionKey: 'sk-cross-b',
      sessionRef: 'ref-cross-b',
      startAtMillis: DAY_START - 8 * 60_000,
      endAtMillis: DAY_START + 6 * 60_000,
      status: 'completed',
      pending: false,
      readable: true,
    })
    const batchRefCounts: number[] = []
    mocks.callArkme.mockImplementation(async (_op: string, params: { pendingSessionRefs?: string[] }): Promise<RecordingWatchPage> => {
      const refs = params.pendingSessionRefs ?? []
      if (refs.length > 0) batchRefCounts.push(refs.length)
      const extras = [crossA, crossB].filter(item => refs.includes(item.sessionRef))
      return {
        items: [...pending25, ...extras],
        headCount: pending25.length,
        nextCursor: '',
        realtimeInvalidation: true,
      }
    })
    recordingRealtimeSignals.setConnected(ACCOUNT, true)

    await act(async () => {
      root.render(<Harness onState={s => { latest = s }} />)
      await vi.advanceTimersByTimeAsync(100)
    })
    expect(latest.items).toHaveLength(25)

    const callsBefore = mocks.callArkme.mock.calls.length
    await act(async () => {
      latest.observeDiscoveredRefs(new Map([
        ['cross-a', { sessionRef: 'ref-cross-a', fingerprint: 'fp-a' }],
        ['cross-b', { sessionRef: 'ref-cross-b', fingerprint: 'fp-b' }],
      ]))
      await vi.advanceTimersByTimeAsync(1_000)
    })

    // Both discovered candidates MUST be verified in ONE probe (18 pending + 2 discovered = 20), no 150ms storm!
    expect(latest.items.some(i => i.taskKey === 'cross-a')).toBe(true)
    expect(latest.items.some(i => i.taskKey === 'cross-b')).toBe(true)
    expect(mocks.callArkme.mock.calls.length - callsBefore).toBe(1)
    expect(batchRefCounts.every(count => count <= 20)).toBe(true)
  })

  it('retains unadjudicated/failed/aborted discovered candidates for retry without spinning, and deduplicates confirmed stale fingerprints until changed', async () => {
    let phase: 'error' | 'omit' | 'admit' = 'error'
    let visibility: DocumentVisibilityState = 'visible'
    Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => visibility })

    const crossValid = watchItem({
      taskKey: 'cross-retry',
      sessionKey: 'sk-cross-retry',
      sessionRef: 'ref-cross-retry',
      startAtMillis: DAY_START - 5 * 60_000,
      endAtMillis: DAY_START + 10 * 60_000,
    })
    mocks.callArkme.mockImplementation(async (_op: string, params: { pendingSessionRefs?: string[] }): Promise<RecordingWatchPage> => {
      const refs = params.pendingSessionRefs ?? []
      if (refs.includes('ref-cross-retry')) {
        if (phase === 'error') throw new Error('temporary network error')
        if (phase === 'omit') {
          // Backend omitted ref-cross-retry without marking unavailable -> unadjudicated!
          return { items: [], headCount: 0, nextCursor: '', unavailableTaskKeys: refs.includes('ref-stale') ? ['stale-del'] : [], realtimeInvalidation: true }
        }
        return {
          items: [crossValid],
          headCount: 0,
          nextCursor: '',
          unavailableTaskKeys: refs.includes('ref-stale') ? ['stale-del'] : [],
          realtimeInvalidation: true,
        }
      }
      return {
        items: [],
        headCount: 0,
        nextCursor: '',
        unavailableTaskKeys: refs.includes('ref-stale') ? ['stale-del'] : [],
        realtimeInvalidation: true,
      }
    })
    recordingRealtimeSignals.setConnected(ACCOUNT, true)

    await act(async () => {
      root.render(<Harness onState={s => { latest = s }} />)
      await vi.advanceTimersByTimeAsync(100)
    })

    // 1) Transient error during discovery MUST NOT drop cross-retry.
    await act(async () => {
      latest.observeDiscoveredRefs(new Map([
        ['cross-retry', { sessionRef: 'ref-cross-retry', fingerprint: 'fp-1' }],
        ['stale-del', { sessionRef: 'ref-stale', fingerprint: 'fp-stale-1' }],
      ]))
      await vi.advanceTimersByTimeAsync(200)
    })
    expect(latest.items.some(i => i.taskKey === 'cross-retry')).toBe(false)

    // 2) Next retry (5s error backoff) hits partial omission: stale-del is adjudicated unavailable,
    //    cross-retry stays queued and backs off (NO 150ms spin over next 2s!).
    phase = 'omit'
    await act(async () => { await vi.advanceTimersByTimeAsync(5_200) })
    const callsAfterOmit = mocks.callArkme.mock.calls.length
    await act(async () => { await vi.advanceTimersByTimeAsync(2_000) })
    expect(mocks.callArkme.mock.calls.length - callsAfterOmit).toBeLessThanOrEqual(1)

    // 3) Hide & resume tab while cross-retry is still queued -> recovers and admits on resume!
    phase = 'admit'
    await act(async () => {
      visibility = 'hidden'
      document.dispatchEvent(new Event('visibilitychange'))
      visibility = 'visible'
      document.dispatchEvent(new Event('visibilitychange'))
      await vi.advanceTimersByTimeAsync(300)
    })
    expect(latest.items.some(i => i.taskKey === 'cross-retry')).toBe(true)

    // 4) Re-observing stale-del with the SAME fingerprint MUST be a no-op (0 calls);
    //    re-observing with a NEW fingerprint triggers authoritative re-verification!
    const callsBeforeSameFp = mocks.callArkme.mock.calls.length
    await act(async () => {
      latest.observeDiscoveredRefs(new Map([
        ['stale-del', { sessionRef: 'ref-stale', fingerprint: 'fp-stale-1' }],
      ]))
      await vi.advanceTimersByTimeAsync(300)
    })
    expect(mocks.callArkme.mock.calls.length).toBe(callsBeforeSameFp)

    await act(async () => {
      latest.observeDiscoveredRefs(new Map([
        ['stale-del', { sessionRef: 'ref-stale', fingerprint: 'fp-stale-2' }],
      ]))
      await vi.advanceTimersByTimeAsync(300)
    })
    expect(mocks.callArkme.mock.calls.length).toBe(callsBeforeSameFp + 1)

    Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => 'visible' })
  })

  it('merges pre-sweep discovered historical recordings with initial-sweep baseline semantics so known rows do not bump bodyRevision or changedKeys', async () => {
    const head5 = Array.from({ length: 5 }, (_, idx) => watchItem({
      taskKey: `h-${idx}`,
      sessionKey: `sk-h-${idx}`,
      sessionRef: `ref-h-${idx}`,
      startAtMillis: DAY_START + (20 + idx) * 60_000,
      endAtMillis: DAY_START + (20 + idx) * 60_000 + 30_000,
    }))
    const historicalTail = watchItem({
      taskKey: 'tail-known',
      sessionKey: 'sk-tail-known',
      sessionRef: 'ref-tail-known',
      startAtMillis: DAY_START + 5 * 60_000,
      endAtMillis: DAY_START + 5 * 60_000 + 30_000,
    })
    const missingNew = watchItem({
      taskKey: 'tail-new',
      sessionKey: 'sk-tail-new',
      sessionRef: 'ref-tail-new',
      startAtMillis: DAY_START - 5 * 60_000,
      endAtMillis: DAY_START + 5 * 60_000,
    })
    const known = new Set([...head5.map(i => i.sessionKey), historicalTail.sessionKey])
    mocks.callArkme.mockImplementation(async (_op: string, params: { pendingSessionRefs?: string[] }): Promise<RecordingWatchPage> => {
      const refs = params.pendingSessionRefs ?? []
      const extras = [historicalTail, missingNew].filter(item => refs.includes(item.sessionRef))
      return {
        items: [...head5, ...extras],
        headCount: head5.length,
        nextCursor: 'page-2',
        realtimeInvalidation: true,
      }
    })
    recordingRealtimeSignals.setConnected(ACCOUNT, true)

    await act(async () => {
      root.render(<Harness getKnownSessionKeys={() => known} onState={s => { latest = s }} />)
      await vi.advanceTimersByTimeAsync(100)
    })
    expect(latest.bodyRevision).toBe(0)

    // Discovering already-known historical tail item before first sweep finishes MUST NOT toast or refresh body!
    await act(async () => {
      latest.observeDiscoveredRefs(new Map([
        ['tail-known', { sessionRef: 'ref-tail-known', fingerprint: 'fp-known' }],
      ]))
      await vi.advanceTimersByTimeAsync(300)
    })
    expect(latest.items.some(i => i.taskKey === 'tail-known')).toBe(true)
    expect(latest.bodyRevision).toBe(0)
    expect(latest.changedKeys.has('tail-known')).toBe(false)

    // Discovering a genuinely missing readable cross-midnight item MUST still refresh body & mark changed!
    await act(async () => {
      latest.observeDiscoveredRefs(new Map([
        ['tail-new', { sessionRef: 'ref-tail-new', fingerprint: 'fp-new' }],
      ]))
      await vi.advanceTimersByTimeAsync(300)
    })
    expect(latest.items.some(i => i.taskKey === 'tail-new')).toBe(true)
    expect(latest.bodyRevision).toBe(1)
    expect(latest.changedKeys.has('tail-new')).toBe(true)
  })

  it('reconciles same-session start_at staleness when watch baseline resolves before transcript context arrives', async () => {
    const startBefore = DAY_START + 9 * 3_600_000
    const startAfter = startBefore + 60_000
    const watchRow = watchItem({
      taskKey: 'race-1',
      sessionKey: 'sk-race-1',
      sessionRef: 'ref-race-1',
      startAtMillis: startAfter,
      endAtMillis: startAfter + 30 * 60_000,
    })
    let known: ReadonlySet<string> | undefined
    const loadedStarts = new Map<string, number>()

    mocks.callArkme.mockImplementation(async (): Promise<RecordingWatchPage> => ({
      items: [watchRow],
      headCount: 1,
      nextCursor: '',
      realtimeInvalidation: false,
    }))

    // 1) Watch resolves while transcript has NOT loaded yet (known === undefined, loadedStarts empty).
    await act(async () => {
      root.render(
        <Harness
          getKnownSessionKeys={() => known}
          isBaselineItemStale={item => {
            const loaded = loadedStarts.get(item.sessionKey)
            return loaded !== undefined && loaded !== item.startAtMillis
          }}
          onState={s => { latest = s }}
        />,
      )
      await vi.advanceTimersByTimeAsync(100)
    })
    expect(latest.items).toHaveLength(1)
    expect(latest.bodyRevision).toBe(0)

    // 2) Older transcript snapshot finally arrives with startBefore -> reconcileBaseline detects staleness quietly!
    known = new Set(['sk-race-1'])
    loadedStarts.set('sk-race-1', startBefore)
    await act(async () => {
      latest.reconcileBaseline()
    })
    expect(latest.bodyRevision).toBe(1)
    expect(latest.changedKeys.size).toBe(0)

    // Subsequent identical watch polls do not re-trigger bodyRevision.
    await act(async () => { await vi.advanceTimersByTimeAsync(10_500) })
    expect(latest.bodyRevision).toBe(1)
  })

  it('enforces per-candidate exponential backoff across 3s pending polls and excludes queued candidates from fullDaySuspects duplicate probes', async () => {
    const pendingItem = watchItem({
      taskKey: 'pend-active',
      sessionKey: 'sk-pend-active',
      sessionRef: 'ref-pend-active',
      startAtMillis: DAY_START + 10 * 3_600_000,
      endAtMillis: DAY_START + 10 * 3_600_000 + 60_000,
      status: 'processing',
      statusDetail: '处理中 · 10%',
      progress: 10,
      pending: true,
      readable: false,
    })
    const displayedCloud = new Map<string, string>([['cross-503', 'ref-cross-503']])
    const crossProbeTimes: number[] = []
    const t0 = Date.now()

    mocks.callArkme.mockImplementation(async (_op: string, params: { pendingSessionRefs?: string[] }): Promise<RecordingWatchPage> => {
      const refs = params.pendingSessionRefs ?? []
      if (refs.includes('ref-cross-503')) {
        crossProbeTimes.push(Date.now() - t0)
      }
      // Simulate batch-get 503 omission for ref-cross-503 while head succeeds.
      return {
        items: [pendingItem],
        headCount: 1,
        nextCursor: '',
        realtimeInvalidation: false,
      }
    })

    await act(async () => {
      root.render(
        <Harness
          getDisplayedCloudRefs={() => displayedCloud}
          onState={s => { latest = s }}
        />,
      )
      await vi.advanceTimersByTimeAsync(100)
    })
    // Mount probe sees cross-503 in displayedCloud -> verifies once via verifyMissingSuspects ->
    // omitted (503) -> transfers to pendingDiscoveredRefs with 5s backoff (NO duplicate!).
    expect(crossProbeTimes).toHaveLength(1)

    // Observe the same candidate explicitly (as ArkmeRecordingFiles does) with same fingerprint ->
    // attempts #1 immediately, omitted -> 5s backoff; NO duplicate fullDaySuspects in same tick!
    await act(async () => {
      latest.observeDiscoveredRefs(new Map([
        ['cross-503', { sessionRef: 'ref-cross-503', fingerprint: 'fp-503' }],
      ]))
      await vi.advanceTimersByTimeAsync(50)
    })
    const countAtObserve = crossProbeTimes.length
    expect(countAtObserve).toBe(2)

    // Advance 3.5s: routine 3s pending poll fires for pend-active, MUST NOT bypass 5s backoff of cross-503!
    await act(async () => { await vi.advanceTimersByTimeAsync(3_500) })
    expect(crossProbeTimes.length).toBe(countAtObserve)

    // Advance another 2s (total 5.5s): 5s backoff matures -> exactly 1 retry -> now backed off to 10s!
    await act(async () => { await vi.advanceTimersByTimeAsync(2_000) })
    expect(crossProbeTimes.length).toBe(countAtObserve + 1)

    // Advance 8s (multiple 3s pending polls inside 10s backoff window): MUST STILL be 0 retries!
    await act(async () => { await vi.advanceTimersByTimeAsync(8_000) })
    expect(crossProbeTimes.length).toBe(countAtObserve + 1)
  })

  it('preserves exponential backoff when sealed sessionRef rotates random IV with unchanged business fingerprint under persistent 503', async () => {
    const seenRefs: string[] = []
    mocks.callArkme.mockImplementation(async (_op: string, params: { pendingSessionRefs?: string[] }): Promise<RecordingWatchPage> => {
      for (const ref of params.pendingSessionRefs ?? []) seenRefs.push(ref)
      // Persistent batch-get 503 omission: head succeeds, candidate omitted.
      return { items: [], headCount: 0, nextCursor: '', realtimeInvalidation: true }
    })
    recordingRealtimeSignals.setConnected(ACCOUNT, true)

    await act(async () => {
      root.render(<Harness onState={s => { latest = s }} />)
      await vi.advanceTimersByTimeAsync(100)
    })

    // First discovery with ref-iv-1 -> attempts once -> omitted -> backed off 5s.
    await act(async () => {
      latest.observeDiscoveredRefs(new Map([
        ['cross-iv', { sessionRef: 'ref-iv-1', fingerprint: 'same-fp' }],
      ]))
      await vi.advanceTimersByTimeAsync(100)
    })
    expect(seenRefs).toEqual(['ref-iv-1'])

    // Continuous SSE wakes + re-observations with freshly rotated random-IV refs inside 5s window:
    // MUST NOT reset backoff or re-probe immediately!
    for (let i = 2; i <= 4; i += 1) {
      await act(async () => {
        recordingRealtimeSignals.wake(ACCOUNT, 'recording_day_changed')
        await vi.advanceTimersByTimeAsync(250)
        latest.observeDiscoveredRefs(new Map([
          ['cross-iv', { sessionRef: `ref-iv-${i}`, fingerprint: 'same-fp' }],
        ]))
        await vi.advanceTimersByTimeAsync(750)
      })
    }
    expect(seenRefs).toEqual(['ref-iv-1'])

    // Once the 5s backoff matures, the retry uses the freshest rotated ref (`ref-iv-4`)!
    await act(async () => { await vi.advanceTimersByTimeAsync(2_200) })
    expect(seenRefs).toEqual(['ref-iv-1', 'ref-iv-4'])
  })

  it('does not leak yesterday watch items into today when SSE connection toggles after midnight date rollover before today baseline succeeds', async () => {
    const NEXT_DAY = DAY_START + 86_400_000
    const yestPending = watchItem({
      taskKey: 'yest-pend',
      sessionKey: 'sk-yest-pend',
      sessionRef: 'ref-yest-pend',
      startAtMillis: DAY_START + 23 * 3_600_000,
      endAtMillis: DAY_START + 23 * 3_600_000 + 60_000,
      status: 'processing',
      pending: true,
      readable: false,
    })
    let day2Failed = true
    mocks.callArkme.mockImplementation(async (_op: string, params: { dateStamp?: number }): Promise<RecordingWatchPage> => {
      if (params.dateStamp === NEXT_DAY) {
        if (day2Failed) throw new Error('day2 network temporarily down')
        return { items: [], headCount: 0, nextCursor: '', realtimeInvalidation: true }
      }
      return { items: [yestPending], headCount: 1, nextCursor: '', realtimeInvalidation: true }
    })
    recordingRealtimeSignals.setConnected(ACCOUNT, true)

    await act(async () => {
      root.render(<Harness dateStamp={DAY_START} onState={s => { latest = s }} />)
      await vi.advanceTimersByTimeAsync(100)
    })
    expect(latest.ready).toBe(true)
    expect(latest.items.map(i => i.taskKey)).toEqual(['yest-pend'])

    // Roll over to NEXT_DAY while NEXT_DAY's initial watch fails, then toggle SSE connection off & on!
    await act(async () => {
      root.render(<Harness dateStamp={NEXT_DAY} onState={s => { latest = s }} />)
      await vi.advanceTimersByTimeAsync(100)
    })
    await act(async () => {
      recordingRealtimeSignals.setConnected(ACCOUNT, false)
      recordingRealtimeSignals.setConnected(ACCOUNT, true)
      await vi.advanceTimersByTimeAsync(100)
    })
    // MUST stay empty & ready=false (NEVER re-tag yesterday's pending item as today!)
    expect(latest.ready).toBe(false)
    expect(latest.items).toEqual([])

    // Once NEXT_DAY baseline succeeds, it cleanly publishes empty today with ready=true.
    day2Failed = false
    await act(async () => { await vi.advanceTimersByTimeAsync(5_200) })
    expect(latest.ready).toBe(true)
    expect(latest.items).toEqual([])
  })
})
