// @vitest-environment jsdom
import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import { act, create, type ReactTestRenderer } from 'react-test-renderer'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type {
  ArkmeRecordingCachedDaySnapshot,
  ArkmeRecordingCalendarMonth,
  ArkmeRecordingDay,
  ArkmeRecordingSurfaceState,
  ArkmeRecordingTranscriptSeekPage,
  ArkmeRecordingWorkbenchItem,
} from '../src/types.js'

vi.mock('react-dom', async importOriginal => ({
  ...await importOriginal<typeof import('react-dom')>(),
  createPortal: (children: unknown) => children,
}))

const api = vi.hoisted(() => ({ call: vi.fn() }))
vi.mock('../src/client/api.js', async importOriginal => ({
  ...await importOriginal<typeof import('../src/client/api.js')>(),
  callArkme: api.call,
}))
vi.mock('../src/client/recordings/RecordingTotalMetrics.js', () => ({ RecordingTotalMetricsLoader: () => null }))
vi.mock('../src/client/recordings/RecordingDayArrangements.js', () => ({ RecordingDayArrangements: () => null }))
vi.mock('../src/client/recordings/ArkmeRecordingPresence.js', () => ({ ArkmeRecordingPresence: () => null }))

import { ArkmeClientError } from '../src/client/api.js'
import { ArkmeRecordingSurface, ArkmeRecordingTranscriptRow } from '../src/client/ArkmeRecordingSurface.js'
import { ArkmeRecordingTimeline } from '../src/client/recordings/ArkmeRecordingTimeline.js'
import { recordingDayCache } from '../src/client/recordings/recording-day-cache.js'
import { arkmeAuthStore } from '../src/client/auth-store.js'
import { arkmeUi } from '../src/client/ui-controller.js'

const DAY_NOV_3 = new Date(2026, 10, 3).getTime()
const DAY_NOV_2 = new Date(2026, 10, 2).getTime()
const DAY_NOV_1 = new Date(2026, 10, 1).getTime()
const HOUR = 3_600_000

const tick = async () => {
  await Promise.resolve()
  await Promise.resolve()
  await Promise.resolve()
}

function makeItem(dayStart: number, hourOffset: number, id: string, text: string, speaker = '我'): ArkmeRecordingWorkbenchItem {
  const startAtMillis = dayStart + Math.round(hourOffset * HOUR)
  return {
    itemId: id,
    itemRef: `ref-${id}`,
    sessionKey: 'rec-1',
    transcriptSource: 'system',
    startAtMillis,
    endAtMillis: startAtMillis + 30_000,
    speakerNumber: speaker === '我' ? 1 : 2,
    speakerKey: speaker === '我' ? 'spk-self' : 'spk-other',
    speakerColorIndex: speaker === '我' ? 0 : 1,
    speakerLabel: speaker,
    canBindSpeaker: true,
    sameSpeakerItemCount: 1,
    isSelf: speaker === '我',
    isBackground: false,
    playable: true,
    text,
    textStartOffset: 0,
    textEndOffset: text.length,
    textTotalLength: text.length,
  }
}

function makeDay(
  dateStamp: number,
  items: ArkmeRecordingWorkbenchItem[],
  options?: { nextCursor?: string; retainedSnapshot?: true; viewRef?: string },
): ArkmeRecordingDay {
  return {
    dateStamp,
    totalDurationMillis: 600_000,
    transcript: {
      dateStamp,
      transcriptSource: 'system',
      viewRef: options?.viewRef ?? `view-${dateStamp}`,
      ...(options?.retainedSnapshot ? { retainedSnapshot: true } : {}),
      nextCursor: options?.nextCursor ?? '',
      state: 'ready',
      message: '',
      totalDurationMillis: 600_000,
      processingCount: 0,
      items,
      dailyMetrics: {
        archiveBytes: 2048,
        archiveState: 'ready',
        confirmedCount: 1,
        pendingCount: 0,
        unknownCount: 0,
        textCount: items.reduce((sum, item) => sum + item.text.length, 0),
      },
    },
    summary: { state: 'empty', message: '', items: [] },
    timeline: { state: 'empty', message: '', items: [] },
  }
}

describe('recording fast load, durable SQLite cache hydration, and instant timeline seek UI', () => {
  let renderer: ReactTestRenderer

  beforeEach(() => {
    vi.useFakeTimers({ toFake: ['Date'] })
    vi.setSystemTime(new Date(2026, 10, 3, 14, 0, 0))
    vi.stubGlobal('ResizeObserver', class { observe() {} unobserve() {} disconnect() {} })
    recordingDayCache.clear()
    arkmeUi.showRecordings()
    arkmeAuthStore.setAuth({ status: 'authenticated', environment: 'test', userId: 7001 })
    api.call.mockReset()
  })

  afterEach(async () => {
    await act(async () => { renderer?.unmount(); await tick() })
    recordingDayCache.clear()
    arkmeUi.showConversations()
    arkmeAuthStore.setAuth({ status: 'logged-out', environment: 'test' })
    vi.unstubAllGlobals()
    vi.useRealTimers()
  })

  it('hydrates persisted last date, calendar, day transcript, and overview immediately after client restart while network is pending', async () => {
    const nov2Items = [
      makeItem(DAY_NOV_2, 9, 'n2-morning', '昨天上午讨论排期'),
      makeItem(DAY_NOV_2, 18, 'n2-evening', '昨天傍晚总结会议', '同事A'),
    ]
    const cachedNov2Day = makeDay(DAY_NOV_2, nov2Items, { retainedSnapshot: true, viewRef: 'view-nov2-v1' })
    const cachedOverview = {
      viewRef: 'view-nov2-v1',
      items: nov2Items.map(({ text, ...rest }) => ({ ...rest, textCount: text.length, textPreview: text })),
      metrics: {
        archiveBytes: 2048,
        archiveState: 'ready' as const,
        confirmedCount: 1,
        pendingCount: 0,
        unknownCount: 0,
        textCount: nov2Items.reduce((sum, i) => sum + i.text.length, 0),
        speakerTextCounts: { 'spk-self': nov2Items[0]!.text.length, 'spk-other': nov2Items[1]!.text.length },
      },
    }
    const savedState: ArkmeRecordingSurfaceState = {
      selectedDateStamp: DAY_NOV_2,
      selectedDateCivilKey: '2026-11-02',
      visibleMonthStamp: new Date(2026, 10, 1).getTime(),
      updatedAtMillis: new Date(2026, 10, 3, 10, 0, 0).getTime(),
    }
    const cachedCalendar: ArkmeRecordingCalendarMonth = {
      fromStamp: new Date(2026, 10, 1).getTime(),
      toStamp: new Date(2026, 11, 1).getTime(),
      days: [{ dateStamp: DAY_NOV_2, durationMillis: 3_600_000, unreviewedCount: 0 }],
    }

    const slowDayNetwork = Promise.withResolvers<ArkmeRecordingDay>()
    const slowCalendarNetwork = Promise.withResolvers<ArkmeRecordingCalendarMonth>()
    const updatedOverview = {
      ...cachedOverview,
      items: cachedOverview.items.map((item, idx) => idx === 1 ? { ...item, isBackground: true } : item),
      metrics: { ...cachedOverview.metrics, speakerTextCounts: { 'spk-self': nov2Items[0]!.text.length } },
    }
    const swrOverview = Promise.withResolvers<typeof updatedOverview>()

    api.call.mockImplementation(async (op: string, params: Record<string, unknown>) => {
      if (op === 'recordings.cache.surface-state') return params.state ? params.state : savedState
      if (op === 'recordings.cache.calendar') return cachedCalendar
      if (op === 'recordings.cache.read') {
        if (params.dateStamp === DAY_NOV_2) {
          return {
            day: cachedNov2Day,
            overview: cachedOverview,
            itemsComplete: true,
            totalCachedItems: nov2Items.length,
            cachedAtMillis: Date.now() - 60_000,
          } satisfies ArkmeRecordingCachedDaySnapshot
        }
        return null
      }
      if (op === 'recordings.calendar') return slowCalendarNetwork.promise
      if (op === 'recordings.day.overview') return swrOverview.promise
      if (op === 'recordings.day' && params.part === 'transcript') {
        if (params.dateStamp === DAY_NOV_2) return slowDayNetwork.promise
        return makeDay(Number(params.dateStamp), [])
      }
      if (op === 'recordings.day' && params.part === 'coverage') return { dateStamp: params.dateStamp, coverage: { state: 'ready', intervals: [] } }
      if (op === 'recordings.day' && params.part === 'metrics') return { dateStamp: params.dateStamp }
      if (op === 'recordings.entities') return { entities: [], pollable: false, version: 'v1' }
      if (op === 'recordings.transcript.versions') return { versions: [] }
      if (op === 'transcript.local.read') return {}
      return { options: [] }
    })

    await act(async () => {
      renderer = create(<ArkmeRecordingSurface onOpenRecordingImport={() => {}} recordingRefreshRevision={0} />)
      await tick()
      await tick()
    })

    // Last selected date (11月2日) was restored, calendar duration, transcript & cached overview rendered immediately while network is STILL pending!
    const nov2Button = renderer.root.findByProps({ 'aria-label': '11月2日' })
    expect(nov2Button.props['aria-pressed']).toBe(true)
    const renderedRows = renderer.root.findAllByType(ArkmeRecordingTranscriptRow)
    expect(renderedRows.map(r => r.props.item.text)).toEqual(['昨天上午讨论排期', '昨天傍晚总结会议'])
    expect(renderer.root.findByType(ArkmeRecordingTimeline).props.loading).toBe(false)
    expect(renderer.root.findByType(ArkmeRecordingTimeline).props.items[1].isBackground).toBe(false)
    expect(JSON.stringify(renderer.toJSON())).toContain('1.0h')

    // Background SWR completes: 1 overview verification runs (even with unchanged snapshot_id) and refreshes background metadata while firing 0 transcript.page calls!
    await act(async () => {
      slowCalendarNetwork.resolve(cachedCalendar)
      slowDayNetwork.resolve(makeDay(DAY_NOV_2, [nov2Items[0]!], { retainedSnapshot: true, nextCursor: 'c-page-2', viewRef: 'view-nov2-v1' }))
      swrOverview.resolve(updatedOverview)
      await tick()
      await tick()
    })

    expect(renderer.root.findAllByType(ArkmeRecordingTranscriptRow)).toHaveLength(2)
    expect(renderer.root.findByType(ArkmeRecordingTimeline).props.items[1].isBackground).toBe(true)
    expect(api.call.mock.calls.filter(([op]) => op === 'recordings.day.overview')).toHaveLength(1)
    expect(api.call.mock.calls.filter(([op]) => op === 'recordings.transcript.page')).toHaveLength(0)
  })

  it('jumps directly to an uncached evening timestamp via single recordings.transcript.seek without scanning earlier pages, and supports bidirectional edge loading + return to start', async () => {
    const morningItem = makeItem(DAY_NOV_3, 9, 'morning-1', '早上九点开场')
    const afternoonItem = makeItem(DAY_NOV_3, 14, 'afternoon-1', '下午两点评审')
    const eveningFocus = makeItem(DAY_NOV_3, 18, 'evening-1', '傍晚六点核心结论', '同事B')
    const lateEveningItem = makeItem(DAY_NOV_3, 20, 'evening-2', '晚上八点收尾')

    api.call.mockImplementation(async (op: string, params: Record<string, unknown>) => {
      if (op === 'recordings.cache.surface-state') return null
      if (op === 'recordings.cache.calendar') return null
      if (op === 'recordings.cache.read') return null
      if (op === 'recordings.calendar') return { fromStamp: DAY_NOV_1, toStamp: DAY_NOV_3 + 86400_000, days: [] }
      if (op === 'recordings.day' && params.part === 'transcript') {
        return makeDay(DAY_NOV_3, [morningItem], { retainedSnapshot: true, nextCursor: 'page-2-cursor', viewRef: 'view-nov3' })
      }
      if (op === 'recordings.day' && params.part === 'coverage') return { dateStamp: DAY_NOV_3, coverage: { state: 'ready', intervals: [] } }
      if (op === 'recordings.day' && params.part === 'metrics') return { dateStamp: DAY_NOV_3 }
      if (op === 'recordings.day.overview') {
        expect(params.retainedSnapshot).toBe(true)
        return {
          viewRef: 'view-nov3',
          items: [morningItem, afternoonItem, eveningFocus, lateEveningItem].map(({ text, ...rest }) => ({
            ...rest,
            textCount: text.length,
            textPreview: text,
          })),
          metrics: {
            archiveBytes: 4096,
            archiveState: 'ready',
            confirmedCount: 1,
            pendingCount: 0,
            unknownCount: 0,
            textCount: 28,
            speakerTextCounts: { 'spk-self': 20, 'spk-other': 8 },
          },
        }
      }
      if (op === 'recordings.transcript.seek') {
        if (params.direction === 'around') {
          return {
            dateStamp: DAY_NOV_3,
            transcriptSource: 'system',
            viewRef: 'view-nov3',
            retainedSnapshot: true,
            items: [eveningFocus],
            focusItemId: eveningFocus.itemId,
            prevCursor: 'seek-prev-1',
            nextCursor: 'seek-next-1',
            hasMoreBefore: true,
            hasMoreAfter: true,
            fromCache: false,
          } satisfies ArkmeRecordingTranscriptSeekPage
        }
        if (params.direction === 'before' && params.cursor === 'seek-prev-1') {
          return {
            dateStamp: DAY_NOV_3,
            transcriptSource: 'system',
            viewRef: 'view-nov3',
            retainedSnapshot: true,
            items: [afternoonItem],
            prevCursor: '',
            nextCursor: '',
            hasMoreBefore: false,
            hasMoreAfter: true,
            fromCache: false,
          } satisfies ArkmeRecordingTranscriptSeekPage
        }
        if (params.direction === 'after' && params.cursor === 'seek-next-1') {
          return {
            dateStamp: DAY_NOV_3,
            transcriptSource: 'system',
            viewRef: 'view-nov3',
            retainedSnapshot: true,
            items: [lateEveningItem],
            prevCursor: '',
            nextCursor: '',
            hasMoreBefore: true,
            hasMoreAfter: false,
            fromCache: false,
          } satisfies ArkmeRecordingTranscriptSeekPage
        }
      }
      if (op === 'recordings.entities') return { entities: [], pollable: false, version: 'v1' }
      if (op === 'recordings.transcript.versions') return { versions: [] }
      if (op === 'transcript.local.read') return {}
      return { options: [] }
    })

    await act(async () => {
      renderer = create(<ArkmeRecordingSurface onOpenRecordingImport={() => {}} recordingRefreshRevision={0} />)
      await tick()
      await tick()
    })

    // Retained snapshot used single-shot recordings.day.overview instead of paging recordings.transcript.page!
    expect(api.call.mock.calls.filter(([op]) => op === 'recordings.day.overview')).toHaveLength(1)
    expect(api.call.mock.calls.filter(([op]) => op === 'recordings.transcript.page')).toHaveLength(0)

    const timeline = renderer.root.findByType(ArkmeRecordingTimeline)
    expect(timeline.props.items).toHaveLength(4)

    // Click evening (18:00) on the horizontal timeline -> must trigger EXACTLY ONE recordings.transcript.seek (no duplicate call!) and ZERO recordings.transcript.page calls
    await act(async () => {
      timeline.props.onSelectAtMillis(eveningFocus.startAtMillis)
      await tick()
      await tick()
    })

    const seekCalls = api.call.mock.calls.filter(([op]) => op === 'recordings.transcript.seek')
    expect(seekCalls).toHaveLength(1)
    expect(seekCalls[0]![1]).toMatchObject({ direction: 'around', targetAtMillis: eveningFocus.startAtMillis })
    expect(api.call.mock.calls.filter(([op]) => op === 'recordings.transcript.page')).toHaveLength(0)

    // Seeked window renders evening row directly with a sticky status banner
    expect(renderer.root.findAllByProps({ 'data-recording-seeked-transcript': true })).toHaveLength(1)
    const seekBanner = renderer.root.findByProps({ 'data-recording-seek-banner': true })
    expect(seekBanner.props.style).toMatchObject({ position: 'sticky', top: 0 })
    expect(renderer.root.findAllByType(ArkmeRecordingTranscriptRow).map(r => r.props.item.itemId)).toEqual(['evening-1'])

    // Load earlier context
    const loadEarlierBtn = renderer.root.findAllByType('button').find(b => b.children.join('') === '加载更早的转写')!
    await act(async () => { loadEarlierBtn.props.onClick(); await tick() })
    expect(renderer.root.findAllByType(ArkmeRecordingTranscriptRow).map(r => r.props.item.itemId)).toEqual(['afternoon-1', 'evening-1'])

    // Load later context
    const loadLaterBtn = renderer.root.findAllByType('button').find(b => b.children.join('') === '加载更晚的转写')!
    await act(async () => { loadLaterBtn.props.onClick(); await tick() })
    expect(renderer.root.findAllByType(ArkmeRecordingTranscriptRow).map(r => r.props.item.itemId)).toEqual(['afternoon-1', 'evening-1', 'evening-2'])

    // Return to day start cleanly
    const returnBtn = renderer.root.findAllByType('button').find(b => b.children.join('') === '回到当天开头')!
    await act(async () => { returnBtn.props.onClick(); await tick() })
    expect(renderer.root.findAllByProps({ 'data-recording-seeked-transcript': true })).toHaveLength(0)
    expect(renderer.root.findAllByType(ArkmeRecordingTranscriptRow).map(r => r.props.item.itemId)).toEqual(['morning-1'])
  })

  it('auto-advances to new today when midnight passed since viewing old today, and falls back gracefully on old Host without seek/overview', async () => {
    const savedYesterdayAsToday: ArkmeRecordingSurfaceState = {
      selectedDateStamp: DAY_NOV_2,
      selectedDateCivilKey: '2026-11-02',
      visibleMonthStamp: new Date(2026, 10, 1).getTime(),
      // Saved ON 2026-11-02 while user was looking at 2026-11-02 (then-today)
      updatedAtMillis: new Date(2026, 10, 2, 22, 0, 0).getTime(),
    }
    const morning = makeItem(DAY_NOV_3, 9, 't-1', '今天早上第一页')
    const evening = makeItem(DAY_NOV_3, 18, 't-2', '今天傍晚第二页')

    api.call.mockImplementation(async (op: string, params: Record<string, unknown>) => {
      if (op === 'recordings.cache.surface-state') return params.state ? params.state : savedYesterdayAsToday
      if (op === 'recordings.cache.calendar') return null
      if (op === 'recordings.cache.read') return null
      if (op === 'recordings.calendar') return { fromStamp: DAY_NOV_1, toStamp: DAY_NOV_3 + 86400_000, days: [] }
      if (op === 'recordings.day' && params.part === 'transcript') {
        return makeDay(DAY_NOV_3, [morning], { retainedSnapshot: true, nextCursor: 'old-host-p2', viewRef: 'view-old-host' })
      }
      if (op === 'recordings.day' && params.part === 'coverage') return { dateStamp: DAY_NOV_3, coverage: { state: 'ready', intervals: [] } }
      if (op === 'recordings.day' && params.part === 'metrics') return { dateStamp: DAY_NOV_3 }
      if (op === 'recordings.day.overview') {
        // Real older Host rejects retained-page cursor with recording-ref-invalid.
        throw new ArkmeClientError({ ok: false, code: 'recording-ref-invalid', message: '录音引用无效', retryable: false })
      }
      if (op === 'recordings.transcript.seek') {
        throw new ArkmeClientError({ ok: false, code: 'operation-unknown', message: 'unsupported', retryable: false })
      }
      if (op === 'recordings.transcript.page') {
        return makeDay(DAY_NOV_3, [evening], { retainedSnapshot: true, nextCursor: '', viewRef: 'view-old-host' }).transcript
      }
      if (op === 'recordings.entities') return { entities: [], pollable: false, version: 'v1' }
      if (op === 'recordings.transcript.versions') return { versions: [] }
      if (op === 'transcript.local.read') return {}
      return { options: [] }
    })

    await act(async () => {
      renderer = create(<ArkmeRecordingSurface onOpenRecordingImport={() => {}} recordingRefreshRevision={0} />)
      await tick()
      await tick()
    })

    // Midnight passed since viewing yesterday's "today" -> auto-advanced to Nov 3!
    expect(renderer.root.findByProps({ 'aria-label': '11月3日' }).props['aria-pressed']).toBe(true)
    // Old Host rejected recordings.day.overview -> seamlessly fell back to recordings.transcript.page for overview!
    expect(renderer.root.findByType(ArkmeRecordingTimeline).props.items).toHaveLength(2)

    // Clicking timeline when old Host rejects recordings.transcript.seek -> seamlessly falls back to pages.through!
    await act(async () => {
      renderer.root.findByType(ArkmeRecordingTimeline).props.onNavigateAtMillis(evening.startAtMillis)
      await tick()
      await tick()
    })
    expect(renderer.root.findAllByType(ArkmeRecordingTranscriptRow).map(r => r.props.item.itemId)).toEqual(['t-1', 't-2'])
  })

  it('invalidates stale seek window on import/delete refresh or snapshot change and keeps paginating across duplicate-only overlap slices (R2 F1 & F2)', async () => {
    const morningV1 = makeItem(DAY_NOV_3, 9, 'm-v1', '旧早间首句')
    const morningV2 = makeItem(DAY_NOV_3, 9.1, 'm-v2', '刷新后的新早间首句')
    const earlierItem = makeItem(DAY_NOV_3, 17, 'e-earlier', '下午五点前文')
    const eveningOverlap = makeItem(DAY_NOV_3, 18, 'e-overlap', '傍晚六点跨边界句')
    const laterItem = makeItem(DAY_NOV_3, 19, 'e-later', '晚上七点后续句')
    const eveningV2 = makeItem(DAY_NOV_3, 18, 'e-v2', '导入刷新后的新傍晚句')

    let version: 'v1' | 'v2' = 'v1'
    api.call.mockImplementation(async (op: string, params: Record<string, unknown>) => {
      if (op === 'recordings.cache.surface-state') return null
      if (op === 'recordings.cache.calendar') return null
      if (op === 'recordings.cache.read') return null
      if (op === 'recordings.calendar') return { fromStamp: DAY_NOV_1, toStamp: DAY_NOV_3 + 86400_000, days: [] }
      if (op === 'recordings.day' && params.part === 'transcript') {
        return version === 'v1'
          ? makeDay(DAY_NOV_3, [morningV1], { retainedSnapshot: true, nextCursor: 'c-v1', viewRef: 'view-v1' })
          : makeDay(DAY_NOV_3, [morningV2], { retainedSnapshot: true, nextCursor: 'c-v2', viewRef: 'view-v2' })
      }
      if (op === 'recordings.day' && params.part === 'coverage') return { dateStamp: DAY_NOV_3, coverage: { state: 'ready', intervals: [] } }
      if (op === 'recordings.day' && params.part === 'metrics') return { dateStamp: DAY_NOV_3 }
      if (op === 'recordings.day.overview') {
        const list = version === 'v1' ? [morningV1, earlierItem, eveningOverlap, laterItem] : [morningV2, eveningV2]
        return {
          viewRef: version === 'v1' ? 'view-v1' : 'view-v2',
          items: list.map(({ text, ...rest }) => ({ ...rest, textCount: text.length, textPreview: text })),
        }
      }
      if (op === 'recordings.transcript.seek') {
        if (params.direction === 'around') {
          if (version === 'v2') {
            return {
              dateStamp: DAY_NOV_3, transcriptSource: 'system', viewRef: 'view-v2', retainedSnapshot: true,
              items: [eveningV2], focusItemId: eveningV2.itemId,
              prevCursor: '', nextCursor: '', hasMoreBefore: false, hasMoreAfter: false,
            } satisfies ArkmeRecordingTranscriptSeekPage
          }
          return {
            dateStamp: DAY_NOV_3, transcriptSource: 'system', viewRef: '',
            items: [eveningOverlap], focusItemId: eveningOverlap.itemId,
            prevCursor: 'time-prev-1', nextCursor: 'time-next-1',
            hasMoreBefore: true, hasMoreAfter: true,
          } satisfies ArkmeRecordingTranscriptSeekPage
        }
        // R2-F2: first after/before slice contains ONLY the overlapping boundary item while cursor advances!
        if (params.direction === 'after' && params.cursor === 'time-next-1') {
          return {
            dateStamp: DAY_NOV_3, transcriptSource: 'system', viewRef: '',
            items: [eveningOverlap],
            prevCursor: '', nextCursor: 'time-next-2',
            hasMoreBefore: true, hasMoreAfter: true,
          } satisfies ArkmeRecordingTranscriptSeekPage
        }
        if (params.direction === 'after' && params.cursor === 'time-next-2') {
          return {
            dateStamp: DAY_NOV_3, transcriptSource: 'system', viewRef: '',
            items: [laterItem],
            prevCursor: '', nextCursor: '',
            hasMoreBefore: true, hasMoreAfter: false,
          } satisfies ArkmeRecordingTranscriptSeekPage
        }
        if (params.direction === 'before' && params.cursor === 'time-prev-1') {
          return {
            dateStamp: DAY_NOV_3, transcriptSource: 'system', viewRef: '',
            items: [eveningOverlap],
            prevCursor: 'time-prev-2', nextCursor: '',
            hasMoreBefore: true, hasMoreAfter: true,
          } satisfies ArkmeRecordingTranscriptSeekPage
        }
        if (params.direction === 'before' && params.cursor === 'time-prev-2') {
          return {
            dateStamp: DAY_NOV_3, transcriptSource: 'system', viewRef: '',
            items: [earlierItem],
            prevCursor: '', nextCursor: '',
            hasMoreBefore: false, hasMoreAfter: true,
          } satisfies ArkmeRecordingTranscriptSeekPage
        }
      }
      if (op === 'recordings.entities') return { entities: [], pollable: false, version: 'v1' }
      if (op === 'recordings.transcript.versions') return { versions: [] }
      if (op === 'transcript.local.read') return {}
      return { options: [] }
    })

    await act(async () => {
      renderer = create(<ArkmeRecordingSurface onOpenRecordingImport={() => {}} recordingRefreshRevision={0} />)
      await tick()
      await tick()
    })

    // Seek to evening (18:00)
    await act(async () => {
      renderer.root.findByType(ArkmeRecordingTimeline).props.onSelectAtMillis(eveningOverlap.startAtMillis)
      await tick()
      await tick()
    })
    expect(renderer.root.findAllByType(ArkmeRecordingTranscriptRow).map(r => r.props.item.itemId)).toEqual(['e-overlap'])

    // After-edge returns duplicate-only overlap slice with advancing cursor -> MUST stay 'idle' (button still present), then next click loads laterItem!
    const loadLater1 = renderer.root.findAllByType('button').find(b => b.children.join('') === '加载更晚的转写')!
    await act(async () => { loadLater1.props.onClick(); await tick() })
    const loadLater2 = renderer.root.findAllByType('button').find(b => b.children.join('') === '加载更晚的转写')
    expect(loadLater2).toBeDefined()
    await act(async () => { loadLater2!.props.onClick(); await tick() })
    expect(renderer.root.findAllByType(ArkmeRecordingTranscriptRow).map(r => r.props.item.itemId)).toEqual(['e-overlap', 'e-later'])

    // Before-edge returns duplicate-only overlap slice with advancing cursor -> MUST stay 'idle', then next click loads earlierItem!
    const loadEarlier1 = renderer.root.findAllByType('button').find(b => b.children.join('') === '加载更早的转写')!
    await act(async () => { loadEarlier1.props.onClick(); await tick() })
    const loadEarlier2 = renderer.root.findAllByType('button').find(b => b.children.join('') === '加载更早的转写')
    expect(loadEarlier2).toBeDefined()
    await act(async () => { loadEarlier2!.props.onClick(); await tick() })
    expect(renderer.root.findAllByType(ArkmeRecordingTranscriptRow).map(r => r.props.item.itemId)).toEqual(['e-earlier', 'e-overlap', 'e-later'])

    // R2-F1: Simulate import/delete refresh (recordingRefreshRevision 0 -> 1) -> stale seek window MUST clear immediately!
    version = 'v2'
    await act(async () => {
      renderer.update(<ArkmeRecordingSurface onOpenRecordingImport={() => {}} recordingRefreshRevision={1} />)
      await tick()
      await tick()
    })
    expect(renderer.root.findAllByProps({ 'data-recording-seeked-transcript': true })).toHaveLength(0)
    expect(renderer.root.findAllByType(ArkmeRecordingTranscriptRow).map(r => r.props.item.itemId)).toEqual(['m-v2'])

    // Clicking evening again MUST re-seek fresh v2 data instead of reusing stale v1 seek items!
    await act(async () => {
      renderer.root.findByType(ArkmeRecordingTimeline).props.onSelectAtMillis(eveningV2.startAtMillis)
      await tick()
      await tick()
    })
    expect(renderer.root.findAllByType(ArkmeRecordingTranscriptRow).map(r => r.props.item.itemId)).toEqual(['e-v2'])
  })

  it('keeps aborted edge retryable when a concurrent re-seek fails (R3-F1)', async () => {
    const morningItem = makeItem(DAY_NOV_3, 9, 'r3-m1', '早间第一句')
    const eveningItem = makeItem(DAY_NOV_3, 18, 'r3-e1', '傍晚第一句')
    const laterItem = makeItem(DAY_NOV_3, 20, 'r3-e2', '晚上八点续读句')
    const pendingEdge = Promise.withResolvers<ArkmeRecordingTranscriptSeekPage>()
    let seekAttempt = 0
    let edgeAttempt = 0

    api.call.mockImplementation(async (op: string, params: Record<string, unknown>) => {
      if (op === 'recordings.cache.surface-state') return null
      if (op === 'recordings.cache.calendar') return null
      if (op === 'recordings.cache.read') return null
      if (op === 'recordings.calendar') return { fromStamp: DAY_NOV_1, toStamp: DAY_NOV_3 + 86400_000, days: [] }
      if (op === 'recordings.day' && params.part === 'transcript') {
        return makeDay(DAY_NOV_3, [morningItem], { retainedSnapshot: true, nextCursor: 'c-p2', viewRef: 'view-r3' })
      }
      if (op === 'recordings.day' && params.part === 'coverage') return { dateStamp: DAY_NOV_3, coverage: { state: 'ready', intervals: [] } }
      if (op === 'recordings.day' && params.part === 'metrics') return { dateStamp: DAY_NOV_3 }
      if (op === 'recordings.day.overview') {
        return {
          viewRef: 'view-r3',
          items: [morningItem, eveningItem, laterItem].map(({ text, ...rest }) => ({ ...rest, textCount: text.length, textPreview: text })),
        }
      }
      if (op === 'recordings.transcript.seek') {
        if (params.direction === 'around') {
          seekAttempt += 1
          if (seekAttempt === 1) {
            return {
              dateStamp: DAY_NOV_3, transcriptSource: 'system', viewRef: 'view-r3', retainedSnapshot: true,
              items: [eveningItem], focusItemId: eveningItem.itemId,
              prevCursor: '', nextCursor: 'r3-next-1', hasMoreBefore: false, hasMoreAfter: true,
            } satisfies ArkmeRecordingTranscriptSeekPage
          }
          throw new Error('网络抖动，定位失败')
        }
        if (params.direction === 'after') {
          edgeAttempt += 1
          if (edgeAttempt === 1) return pendingEdge.promise
          return {
            dateStamp: DAY_NOV_3, transcriptSource: 'system', viewRef: 'view-r3', retainedSnapshot: true,
            items: [laterItem], prevCursor: '', nextCursor: '', hasMoreBefore: true, hasMoreAfter: false,
          } satisfies ArkmeRecordingTranscriptSeekPage
        }
      }
      if (op === 'recordings.entities') return { entities: [], pollable: false, version: 'v1' }
      if (op === 'recordings.transcript.versions') return { versions: [] }
      if (op === 'transcript.local.read') return {}
      return { options: [] }
    })

    await act(async () => {
      renderer = create(<ArkmeRecordingSurface onOpenRecordingImport={() => {}} recordingRefreshRevision={0} />)
      await tick()
      await tick()
    })

    // 1. Seek to 18:00 successfully.
    await act(async () => {
      renderer.root.findByType(ArkmeRecordingTimeline).props.onSelectAtMillis(eveningItem.startAtMillis)
      await tick()
      await tick()
    })

    // 2. Start loading later edge (remains pending).
    const loadLater1 = renderer.root.findAllByType('button').find(b => b.children.join('') === '加载更晚的转写')!
    await act(async () => { loadLater1.props.onClick(); await tick() })

    // 3. While after-edge is in-flight, trigger a second seek (e.g. 20:00) that FAILS!
    await act(async () => {
      renderer.root.findByType(ArkmeRecordingTimeline).props.onSelectAtMillis(laterItem.startAtMillis)
      await tick()
      await tick()
    })

    // 4. Even after the aborted first edge resolves, the edge MUST be 'idle' (NOT stuck in 'loading'),
    //    so clicking "加载更晚的转写" immediately loads laterItem!
    await act(async () => {
      pendingEdge.resolve({
        dateStamp: DAY_NOV_3, transcriptSource: 'system', viewRef: 'view-r3', retainedSnapshot: true,
        items: [laterItem], prevCursor: '', nextCursor: '', hasMoreBefore: true, hasMoreAfter: false,
      })
      await tick()
    })
    const loadLaterAfterFail = renderer.root.findAllByType('button').find(b => b.children.join('') === '加载更晚的转写')
    expect(loadLaterAfterFail).toBeDefined()
    await act(async () => { loadLaterAfterFail!.props.onClick(); await tick() })
    expect(renderer.root.findAllByType(ArkmeRecordingTranscriptRow).map(r => r.props.item.itemId)).toEqual(['r3-e1', 'r3-e2'])
  })

  it('restores persisted surface-state date when StrictMode aborts the initial in-flight read on the same instance (F2)', async () => {
    const savedState: ArkmeRecordingSurfaceState = {
      selectedDateStamp: DAY_NOV_2,
      selectedDateCivilKey: '2026-11-02',
      visibleMonthStamp: DAY_NOV_1,
      dayViews: { '2026-11-02': { tab: 'transcript', summaryVersionId: '', timelineVersionId: '' } },
      updatedAtMillis: Date.now() - 60_000,
    }
    const pendingSurfaceReads: Array<{ signal?: AbortSignal; deferred: PromiseWithResolvers<ArkmeRecordingSurfaceState | null> }> = []
    const persistedWrites: ArkmeRecordingSurfaceState[] = []

    api.call.mockImplementation(async (op: string, params: Record<string, unknown>, signal?: AbortSignal) => {
      if (op === 'recordings.cache.surface-state') {
        if (params.state) {
          persistedWrites.push(params.state as ArkmeRecordingSurfaceState)
          return params.state
        }
        const deferred = Promise.withResolvers<ArkmeRecordingSurfaceState | null>()
        pendingSurfaceReads.push({ signal, deferred })
        return deferred.promise
      }
      if (op === 'recordings.cache.calendar') return null
      if (op === 'recordings.cache.read') return null
      if (op === 'recordings.calendar') return { fromStamp: DAY_NOV_1, toStamp: DAY_NOV_3 + 86400_000, days: [] }
      if (op === 'recordings.day' && params.part === 'transcript') return makeDay(Number(params.dateStamp), [])
      if (op === 'recordings.day' && params.part === 'coverage') return { dateStamp: params.dateStamp, coverage: { state: 'ready', intervals: [] } }
      if (op === 'recordings.day' && params.part === 'metrics') return { dateStamp: params.dateStamp }
      if (op === 'recordings.entities') return { entities: [], pollable: false, version: 'v1' }
      if (op === 'recordings.transcript.versions') return { versions: [] }
      if (op === 'transcript.local.read') return {}
      return { options: [] }
    })

    const prevActEnv = (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT
    ;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
    const container = document.createElement('div')
    document.body.appendChild(container)
    const root = createRoot(container)
    try {
      await act(async () => {
        root.render(
          <StrictMode>
            <ArkmeRecordingSurface onOpenRecordingImport={() => {}} recordingRefreshRevision={0} />
          </StrictMode>,
        )
        await tick()
      })

      // React 18 ReactDOM StrictMode replays effects on the SAME component instance (preserving refs):
      // mount #1 launches read #1 -> cleanup aborts read #1 -> mount #2 MUST launch read #2 (not blocked by a latched ref!).
      expect(pendingSurfaceReads.length).toBeGreaterThanOrEqual(2)
      expect(pendingSurfaceReads[0]!.signal?.aborted).toBe(true)
      expect(pendingSurfaceReads.at(-1)!.signal?.aborted).toBe(false)
      expect(persistedWrites).toHaveLength(0)

      await act(async () => {
        for (const entry of pendingSurfaceReads) entry.deferred.resolve(savedState)
        await tick()
        await tick()
      })

      const nov2Button = container.querySelector('button[aria-label="11月2日"]')
      expect(nov2Button?.getAttribute('aria-pressed')).toBe('true')
    } finally {
      await act(async () => { root.unmount() })
      container.remove()
      ;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = prevActEnv
    }
  })

  it('drops pending debounced surface-state save on unmount when parent remounts for a new account key (F1)', async () => {
    const surfaceWrites: Array<{ state: ArkmeRecordingSurfaceState; expectedAccountKey?: string }> = []

    api.call.mockImplementation(async (op: string, params: Record<string, unknown>) => {
      if (op === 'recordings.cache.surface-state') {
        if (params.state) {
          surfaceWrites.push({
            state: params.state as ArkmeRecordingSurfaceState,
            ...(typeof params.expectedAccountKey === 'string' ? { expectedAccountKey: params.expectedAccountKey } : {}),
          })
          return params.state
        }
        return null
      }
      if (op === 'recordings.cache.calendar') return null
      if (op === 'recordings.cache.read') return null
      if (op === 'recordings.calendar') return { fromStamp: DAY_NOV_1, toStamp: DAY_NOV_3 + 86400_000, days: [] }
      if (op === 'recordings.day' && params.part === 'transcript') return makeDay(Number(params.dateStamp), [])
      if (op === 'recordings.day' && params.part === 'coverage') return { dateStamp: params.dateStamp, coverage: { state: 'ready', intervals: [] } }
      if (op === 'recordings.day' && params.part === 'metrics') return { dateStamp: params.dateStamp }
      if (op === 'recordings.entities') return { entities: [], pollable: false, version: 'v1' }
      if (op === 'recordings.transcript.versions') return { versions: [] }
      if (op === 'transcript.local.read') return {}
      return { options: [] }
    })

    await act(async () => {
      renderer = create(<ArkmeRecordingSurface key="test:7001" onOpenRecordingImport={() => {}} recordingRefreshRevision={0} />)
      await tick()
      await tick()
    })

    // User selects 11月1日 under Account A (test:7001), scheduling a 400ms debounced surface-state save.
    const nov1Button = renderer.root.findByProps({ 'aria-label': '11月1日' })
    await act(async () => {
      nov1Button.props.onClick()
      await tick()
    })
    expect(surfaceWrites).toHaveLength(0)

    // Before the 400ms debounce fires, auth switches to Account B (test:8002) and ArkmeSidebar
    // unmounts Account A's surface via key change. Unmount flush MUST drop Account A's stale pending state!
    arkmeAuthStore.setAuth({ status: 'authenticated', environment: 'test', userId: 8002 })
    await act(async () => {
      renderer.update(<ArkmeRecordingSurface key="test:8002" onOpenRecordingImport={() => {}} recordingRefreshRevision={0} />)
      await tick()
      await tick()
    })

    expect(surfaceWrites.filter(w => w.state.selectedDateCivilKey === '2026-11-01')).toHaveLength(0)
    expect(surfaceWrites.filter(w => w.expectedAccountKey === 'test:7001')).toHaveLength(0)
  })

  it('preserves fresh seek window when background SWR advances day viewRef to match, renders origin transition divider, and clears seek on same-day target jump (P1-2/P1-5/P2-2)', async () => {
    const origins = [
      { originKey: 'org-a', originKind: 'pendant' as const, displayName: '吊坠 A1', shortSuffix: 'A1' },
      { originKey: 'org-b', originKind: 'desktop_mic' as const, displayName: '电脑麦克风' },
    ]
    const morningCached = { ...makeItem(DAY_NOV_3, 9, 'swr-m1', '缓存早间句'), originKey: 'org-a' }
    const eveningA = { ...makeItem(DAY_NOV_3, 18, 'swr-e1', '傍晚吊坠句'), originKey: 'org-a' }
    const eveningB = { ...makeItem(DAY_NOV_3, 18.2, 'swr-e2', '傍晚电脑麦克风句'), originKey: 'org-b' }

    const cachedDayV1: ArkmeRecordingDay = {
      ...makeDay(DAY_NOV_3, [morningCached], { retainedSnapshot: true, nextCursor: 'c-v1', viewRef: 'view-v1' }),
      transcript: {
        ...makeDay(DAY_NOV_3, [morningCached], { retainedSnapshot: true, nextCursor: 'c-v1', viewRef: 'view-v1' }).transcript,
        origins,
      },
    }
    const cachedOverviewV1 = {
      viewRef: 'view-v1',
      items: [morningCached, eveningA, eveningB].map(({ text, ...rest }) => ({ ...rest, textCount: text.length, textPreview: text })),
    }
    const slowDayV2 = Promise.withResolvers<ArkmeRecordingDay>()

    api.call.mockImplementation(async (op: string, params: Record<string, unknown>) => {
      if (op === 'recordings.cache.surface-state') return null
      if (op === 'recordings.cache.calendar') return null
      if (op === 'recordings.cache.read') {
        return {
          day: cachedDayV1,
          overview: cachedOverviewV1,
          itemsComplete: false,
          totalCachedItems: 1,
          cachedAtMillis: Date.now() - 30_000,
        } satisfies ArkmeRecordingCachedDaySnapshot
      }
      if (op === 'recordings.calendar') return { fromStamp: DAY_NOV_1, toStamp: DAY_NOV_3 + 86400_000, days: [] }
      if (op === 'recordings.day' && params.part === 'transcript') return slowDayV2.promise
      if (op === 'recordings.day' && params.part === 'coverage') return { dateStamp: DAY_NOV_3, coverage: { state: 'ready', intervals: [] } }
      if (op === 'recordings.day' && params.part === 'metrics') return { dateStamp: DAY_NOV_3 }
      if (op === 'recordings.day.overview') return { ...cachedOverviewV1, viewRef: 'view-v2' }
      if (op === 'recordings.transcript.seek') {
        return {
          dateStamp: DAY_NOV_3,
          transcriptSource: 'system',
          viewRef: 'view-v2',
          retainedSnapshot: true,
          items: [eveningA, eveningB],
          focusItemId: eveningA.itemId,
          prevCursor: '',
          nextCursor: '',
          hasMoreBefore: false,
          hasMoreAfter: false,
        } satisfies ArkmeRecordingTranscriptSeekPage
      }
      if (op === 'recordings.entities') return { entities: [], pollable: false, version: 'v1' }
      if (op === 'recordings.transcript.versions') return { versions: [] }
      if (op === 'transcript.local.read') return {}
      return { options: [] }
    })

    await act(async () => {
      renderer = create(<ArkmeRecordingSurface onOpenRecordingImport={() => {}} recordingRefreshRevision={0} />)
      await tick()
      await tick()
    })

    // User immediately clicks 18:00 while SWR network refresh is still pending; seek returns fresh view-v2!
    await act(async () => {
      renderer.root.findByType(ArkmeRecordingTimeline).props.onSelectAtMillis(eveningA.startAtMillis)
      await tick()
      await tick()
    })
    expect(renderer.root.findAllByProps({ 'data-recording-seeked-transcript': true })).toHaveLength(1)
    expect(renderer.root.findAllByProps({ 'data-recording-origin-divider': true })).toHaveLength(1)

    // Background SWR completes with matching view-v2 -> seeked window MUST remain visible (P1-5)!
    const freshDayV2: ArkmeRecordingDay = {
      ...makeDay(DAY_NOV_3, [morningCached], { retainedSnapshot: true, nextCursor: 'c-v2', viewRef: 'view-v2' }),
      transcript: {
        ...makeDay(DAY_NOV_3, [morningCached], { retainedSnapshot: true, nextCursor: 'c-v2', viewRef: 'view-v2' }).transcript,
        origins,
      },
    }
    await act(async () => {
      slowDayV2.resolve(freshDayV2)
      await tick()
      await tick()
    })
    expect(renderer.root.findAllByProps({ 'data-recording-seeked-transcript': true })).toHaveLength(1)
    expect(renderer.root.findAllByType(ArkmeRecordingTranscriptRow).map(r => r.props.item.itemId)).toEqual(['swr-e1', 'swr-e2'])

    // Same-day external recordingTarget navigation MUST clear active seek window (P1-2)!
    await act(async () => {
      arkmeUi.showRecordingTarget(DAY_NOV_3, morningCached.startAtMillis)
      await tick()
      await tick()
    })
    expect(renderer.root.findAllByProps({ 'data-recording-seeked-transcript': true })).toHaveLength(0)
  })
})
