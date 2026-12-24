// @vitest-environment jsdom
import { act, useRef } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { ArkmeRecordingDay, ArkmeRecordingDayPartial, ArkmeRecordingWorkbenchItem } from '../src/types.js'
import type { RecordingWatchItem, RecordingWatchPage } from '../src/recording-watch.js'
import type { PublicRecordingImportHistoryItem } from '../src/recording-import-shared.js'

const mocks = vi.hoisted(() => ({ call: vi.fn() }))
vi.mock('../src/client/api.js', async original => ({
  ...await original<typeof import('../src/client/api.js')>(),
  callArkme: mocks.call,
}))
vi.mock('../src/client/recordings/RecordingTotalMetrics.js', () => ({ RecordingTotalMetricsLoader: () => null }))
vi.mock('../src/client/recordings/RecordingDayArrangements.js', () => ({ RecordingDayArrangements: () => null }))
vi.mock('../src/client/recordings/ArkmeRecordingPresence.js', () => ({ ArkmeRecordingPresence: () => null }))
vi.mock('../src/client/recordings/ArkmeDirectRecording.js', () => ({
  ArkmeDirectRecordingButton: () => null,
  ArkmeDirectRecordingStatus: () => null,
}))
vi.mock('../src/client/recordings/LocalRecorderEntry.js', () => ({ LocalRecorderEntry: () => null }))
vi.mock('../src/client/recordings/RecordingVoiceTriggers.js', () => ({ RecordingVoiceTriggerEntry: () => null }))
vi.mock('../src/client/recordings/RecognizedSpeakerEntry.js', () => ({ RecognizedSpeakerEntry: () => null }))

import { ArkmeClientError } from '../src/client/api.js'
import { setArkmeDisplayTimeZone } from '../src/client/display-time-zone.js'
import { recordingZonedWindow } from '../src/recording-time.js'
import { recordingSearchTargetHash } from '../src/client/recordings/recording-search-target.js'
import { ArkmeRecordingSurface } from '../src/client/ArkmeRecordingSurface.js'
import { arkmeUi } from '../src/client/ui-controller.js'
import { arkmeAuthStore } from '../src/client/auth-store.js'
import { recordingRealtimeSignals } from '../src/client/recordings/recording-realtime-signal.js'
import { recordingDayCache } from '../src/client/recordings/recording-day-cache.js'
import { useRecordingDayWatchSync } from '../src/client/recordings/useRecordingDayWatchSync.js'

const TODAY_DATE = new Date(2026, 11, 23, 14, 0, 0)
const DAY_STAMP = new Date(2026, 11, 23, 0, 0, 0).getTime()
const ACCOUNT = 'test:42'

function makeTranscriptItem(id: string, sessionKey: string, text: string, startOffsetMs = 60_000, originKey?: string): ArkmeRecordingWorkbenchItem {
  return {
    itemId: id,
    itemRef: `ref-${id}`,
    transcriptSource: 'system',
    sessionKey,
    ...(originKey ? { originKey } : {}),
    startAtMillis: DAY_STAMP + startOffsetMs,
    endAtMillis: DAY_STAMP + startOffsetMs + 10_000,
    speakerNumber: 1,
    speakerKey: 'spk-1',
    speakerColorIndex: 0,
    speakerLabel: '我',
    canBindSpeaker: true,
    isSelf: true,
    isBackground: false,
    playable: true,
    recordingBelongsToViewer: true,
    text,
    textStartOffset: 0,
    textEndOffset: Array.from(text).length,
    textTotalLength: Array.from(text).length,
  }
}

function makeWatchItem(patch: Partial<RecordingWatchItem> & { taskKey: string }): RecordingWatchItem {
  return {
    kind: 'watch',
    sessionRef: `sref-${patch.taskKey}`,
    sessionKey: `sk-${patch.taskKey}`,
    ownership: 'self',
    fileName: `${patch.taskKey}.m4a`,
    fileSize: 0,
    parsedSize: 0,
    durationMillis: 45_000,
    startAtMillis: DAY_STAMP + 120_000,
    endAtMillis: DAY_STAMP + 165_000,
    createdAtMillis: DAY_STAMP + 120_000,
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

function makeDayResponse(items: ArkmeRecordingWorkbenchItem[], viewRef: string, opts?: {
  processingCount?: number
  origins?: ArkmeRecordingDay['transcript']['origins']
  nextCursor?: string
}): ArkmeRecordingDay {
  return {
    dateStamp: DAY_STAMP,
    totalDurationMillis: items.length * 10_000,
    coverage: { state: 'ready', intervals: items.map(it => ({ startAtMillis: it.startAtMillis, endAtMillis: it.endAtMillis, sourceLabel: '设备', status: 'saved' })) },
    transcript: {
      dateStamp: DAY_STAMP,
      transcriptSource: 'system',
      nextCursor: opts?.nextCursor ?? '',
      viewRef,
      state: items.length > 0 ? 'ready' : 'empty',
      message: '',
      totalDurationMillis: items.length * 10_000,
      processingCount: opts?.processingCount ?? 0,
      items,
      ...(opts?.origins ? { origins: opts.origins } : {}),
    },
    summary: { state: 'empty', message: '', items: [] },
    timeline: { state: 'empty', message: '', items: [] },
  }
}

describe('ArkmeRecordingSurface live discovery, in-place refresh, Files tab & performance', () => {
  let host: HTMLDivElement
  let root: Root

  beforeEach(() => {
    vi.useFakeTimers()
    vi.setSystemTime(TODAY_DATE)
    Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true })
    recordingDayCache.clear()
    recordingRealtimeSignals.reset()
    mocks.call.mockReset()
    arkmeAuthStore.setAuth({ status: 'authenticated', environment: 'test', userId: 42 })
    arkmeUi.showRecordings()
    host = document.createElement('div')
    document.body.append(host)
    root = createRoot(host)
    if (typeof ResizeObserver === 'undefined') {
      vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} })
    }
    if (typeof IntersectionObserver === 'undefined') {
      vi.stubGlobal('IntersectionObserver', class { observe() {} disconnect() {} })
    }
    if (!Element.prototype.scrollIntoView) {
      Element.prototype.scrollIntoView = () => {}
    }
    if (typeof CSS === 'undefined') {
      vi.stubGlobal('CSS', { escape: (value: string) => value })
    }
  })

  afterEach(async () => {
    await act(async () => { root.unmount() })
    host.remove()
    recordingDayCache.clear()
    recordingRealtimeSignals.reset()
    arkmeUi.showConversations()
    arkmeAuthStore.setAuth({ status: 'logged-out', environment: 'test' })
    vi.useRealTimers()
    vi.unstubAllGlobals()
  })

  it('exits empty day immediately on cross-device upload via SSE, displays progress, and renders transcript in-place on completion', async () => {
    let watchItems: RecordingWatchItem[] = []
    let transcriptItems: ArkmeRecordingWorkbenchItem[] = []
    let viewRef = 'view-0'
    recordingRealtimeSignals.setConnected(ACCOUNT, true)

    mocks.call.mockImplementation(async (op: string, params: Record<string, unknown>) => {
      if (op === 'recordings.calendar') return { days: [] }
      if (op === 'recordings.cache.read' || op === 'recordings.cache.calendar' || op === 'recordings.cache.surface-state') return null
      if (op === 'recordings.summary-model-config') return { options: [] }
      if (op === 'recordings.watch') {
        return { items: [...watchItems], nextCursor: '', realtimeInvalidation: true } satisfies RecordingWatchPage
      }
      if (op === 'recordings.day') {
        const day = makeDayResponse(transcriptItems, viewRef)
        return day
      }
      if (op === 'recordings.import.list') return { items: [], owner: { state: 'available', hasMore: false } }
      if (op === 'recordings.import.history') return { items: [], hasMore: false, offset: 0 }
      return {}
    })

    await act(async () => {
      root.render(<ArkmeRecordingSurface onOpenRecordingImport={() => {}} recordingRefreshRevision={0} />)
      await vi.advanceTimersByTimeAsync(100)
    })
    expect(host.textContent).toContain('当天暂无录音')

    // 1. Phone/pendant starts uploading -> SSE wake -> immediately exits empty placeholder and shows live status!
    watchItems = [makeWatchItem({
      taskKey: 'new-1',
      sessionKey: 'sk-new-1',
      fileName: '手机新录音.m4a',
      status: 'processing',
      statusDetail: '处理中',
      progress: 0.45,
      pending: true,
      readable: false,
    })]
    await act(async () => {
      recordingRealtimeSignals.wake(ACCOUNT, 'recording_day_changed')
      await vi.advanceTimersByTimeAsync(300)
    })
    expect(host.textContent).not.toContain('当天暂无录音')
    expect(host.textContent).toContain('手机新录音.m4a')
    expect(host.textContent).toContain('处理中 · 45%')

    // 2. Transcription completes -> SSE wake -> transcript text appears in-place and notice clears automatically!
    watchItems = [makeWatchItem({
      taskKey: 'new-1',
      sessionKey: 'sk-new-1',
      fileName: '手机新录音.m4a',
      status: 'completed',
      statusDetail: '已完成',
      progress: null,
      pending: false,
      readable: true,
      ownerVersion: 2,
    })]
    transcriptItems = [makeTranscriptItem('utt-1', 'sk-new-1', '跨端自动刷新的第一句转写')]
    viewRef = 'view-1'

    await act(async () => {
      recordingRealtimeSignals.wake(ACCOUNT, 'recording_day_changed')
      await vi.advanceTimersByTimeAsync(300)
    })
    expect(host.textContent).toContain('跨端自动刷新的第一句转写')
    expect(host.querySelector('[data-recording-watch-notices]')).toBeNull()
  })

  it('does not pollute transcript notices with historical non-readable/failed items, but shows dismissible neutral notice for newly arrived completed recording without transcript', async () => {
    let watchItems: RecordingWatchItem[] = [
      makeWatchItem({ taskKey: 'old-ok', sessionKey: 'sk-old-ok', fileName: '早会.m4a', readable: true, pending: false }),
      makeWatchItem({ taskKey: 'old-empty', sessionKey: 'sk-old-empty', fileName: '历史无转写.m4a', readable: false, pending: false }),
      makeWatchItem({ taskKey: 'old-failed', sessionKey: 'sk-old-failed', fileName: '历史失败.m4a', status: 'failed', statusDetail: '处理失败', readable: false, pending: false }),
    ]
    const transcriptItems = [makeTranscriptItem('utt-old', 'sk-old-ok', '早会记录')]
    recordingRealtimeSignals.setConnected(ACCOUNT, true)

    mocks.call.mockImplementation(async (op: string, params: Record<string, unknown>) => {
      if (op === 'recordings.calendar') return { days: [] }
      if (op === 'recordings.cache.read' || op === 'recordings.cache.calendar' || op === 'recordings.cache.surface-state') return null
      if (op === 'recordings.summary-model-config') return { options: [] }
      if (op === 'recordings.watch') return { items: [...watchItems], headCount: watchItems.length, nextCursor: '', realtimeInvalidation: true }
      if (op === 'recordings.day') {
        const day = makeDayResponse(transcriptItems, 'v-hist')
        const part = params.part as keyof ArkmeRecordingDay | undefined
        return part ? { dateStamp: day.dateStamp, totalDurationMillis: day.totalDurationMillis, [part]: day[part] } : day
      }
      if (op === 'recordings.import.list') return { items: [], owner: { state: 'available', hasMore: false } }
      if (op === 'recordings.import.history') return { items: [], hasMore: false, offset: 0 }
      return {}
    })

    await act(async () => {
      root.render(<ArkmeRecordingSurface onOpenRecordingImport={() => {}} recordingRefreshRevision={0} />)
      await vi.advanceTimersByTimeAsync(100)
    })
    // Historical non-readable & failed items must NOT appear in top watch notices.
    expect(host.querySelector('[data-recording-watch-notices]')).toBeNull()

    // Newly arrived completed recording without transcript -> shows neutral notice with dismiss button (never false silence claim).
    watchItems = [
      ...watchItems,
      makeWatchItem({ taskKey: 'new-empty', sessionKey: 'sk-new-empty', fileName: '新录音无转写.m4a', startAtMillis: DAY_STAMP + 300_000, readable: false, pending: false }),
    ]
    await act(async () => {
      recordingRealtimeSignals.wake(ACCOUNT, 'recording_day_changed')
      await vi.advanceTimersByTimeAsync(300)
    })
    const strip = host.querySelector('[data-recording-watch-notices]')
    expect(strip?.textContent).toContain('新录音无转写.m4a')
    expect(strip?.textContent).toContain('已完成 · 暂无可展示转写')
    expect(strip?.textContent).not.toContain('未检测到人声')
    expect(strip?.textContent).not.toContain('历史无转写.m4a')
    expect(strip?.textContent).not.toContain('历史失败.m4a')

    const dismiss = strip?.querySelector<HTMLButtonElement>('button[aria-label="关闭提示"]')
    expect(dismiss).not.toBeNull()
    await act(async () => { dismiss?.click() })
    expect(host.querySelector('[data-recording-watch-notices]')).toBeNull()
  })

  it('reconciles Files tab via read-only delivery/history without calling recordings.import.list on watch updates and respects AC-RD-008 duration', async () => {
    let watchItems: RecordingWatchItem[] = [
      makeWatchItem({ taskKey: 'existing-1', sessionKey: 'sk-existing-1', fileName: '已有.m4a', startAtMillis: DAY_STAMP + 60_000 }),
    ]
    let historyItems: PublicRecordingImportHistoryItem[] = [
      {
        taskKey: 'existing-1', sessionRef: 'sref-existing-1', ownership: 'self', fileName: '已有.m4a',
        fileSize: 1024 * 1024, parsedSize: 1024 * 1024, durationMillis: 60_000,
        startAtMillis: DAY_STAMP + 60_000, endAtMillis: DAY_STAMP + 120_000,
        progress: null, status: 'completed', statusDetail: '已完成', createdAtMillis: DAY_STAMP + 60_000, updatedAtMillis: DAY_STAMP + 120_000,
      },
    ]
    recordingRealtimeSignals.setConnected(ACCOUNT, true)

    mocks.call.mockImplementation(async (op: string, params: Record<string, unknown>) => {
      if (op === 'recordings.calendar') return { days: [] }
      if (op === 'recordings.cache.read' || op === 'recordings.cache.calendar' || op === 'recordings.cache.surface-state') return null
      if (op === 'recordings.summary-model-config') return { options: [] }
      if (op === 'recordings.watch') return { items: [...watchItems], nextCursor: '', realtimeInvalidation: true }
      if (op === 'recordings.day') {
        const day = makeDayResponse([makeTranscriptItem('u1', 'sk-existing-1', '已有文本')], 'v-f1')
        const part = params.part as keyof ArkmeRecordingDay | undefined
        return part ? { dateStamp: day.dateStamp, totalDurationMillis: day.totalDurationMillis, [part]: day[part] } : day
      }
      if (op === 'recordings.import.list') return { items: [], owner: { state: 'available', hasMore: false } }
      if (op === 'recordings.import.history') return { items: [...historyItems], hasMore: false, offset: 0 }
      if (op === 'recordings.delivery.page') return { items: [], offset: 0, hasMore: false }
      if (op === 'recordings.files.storage') return { items: [] }
      return {}
    })

    await act(async () => {
      root.render(<ArkmeRecordingSurface onOpenRecordingImport={() => {}} recordingRefreshRevision={0} />)
      await vi.advanceTimersByTimeAsync(100)
    })
    const filesTab = [...host.querySelectorAll('button')].find(btn => btn.textContent?.includes('音频文件'))!
    await act(async () => { filesTab.click(); await vi.advanceTimersByTimeAsync(100) })

    const importListCallsAfterMount = mocks.call.mock.calls.filter(([op]) => op === 'recordings.import.list').length

    // New pending cross-device file arrives -> shown immediately with '—' duration (never leaks capture span!) and triggers read-only delivery.page (NOT import.list!).
    watchItems = [
      ...watchItems,
      makeWatchItem({
        taskKey: 'cross-1', sessionKey: 'sk-cross-1', fileName: '吊坠录音.m4a',
        startAtMillis: DAY_STAMP + 300_000, endAtMillis: DAY_STAMP + 600_000, durationMillis: 300_000,
        status: 'processing', statusDetail: '处理中', progress: 0.3, pending: true, readable: false,
      }),
    ]
    await act(async () => {
      recordingRealtimeSignals.wake(ACCOUNT, 'recording_day_changed')
      await vi.advanceTimersByTimeAsync(300)
    })
    const row = host.querySelector('[data-recording-file-key="cross-1"]')
    expect(row?.textContent).toContain('吊坠录音.m4a')
    expect(row?.textContent).toContain('处理中 · 30%')
    expect(row?.textContent).not.toContain('5分钟') // unconfirmed watch duration stays '—'
    expect(mocks.call.mock.calls.filter(([op]) => op === 'recordings.import.list').length).toBe(importListCallsAfterMount)
    expect(mocks.call.mock.calls.some(([op]) => op === 'recordings.delivery.page')).toBe(true)

    // Cross-device file completes -> read-only history rescan fills authoritative delivery duration & bytes; still 0 extra recordings.import.list calls!
    historyItems = [
      ...historyItems,
      {
        taskKey: 'cross-1', sessionRef: 'sref-cross-1', ownership: 'self', fileName: '吊坠录音.m4a',
        fileSize: 2 * 1024 * 1024, parsedSize: 2 * 1024 * 1024, durationMillis: 125_000,
        startAtMillis: DAY_STAMP + 300_000, endAtMillis: DAY_STAMP + 425_000,
        progress: null, status: 'completed', statusDetail: '已完成', createdAtMillis: DAY_STAMP + 300_000, updatedAtMillis: DAY_STAMP + 425_000,
        delivery: {
          registeredSources: 1, receivedSources: 1, receivedBytes: 2 * 1024 * 1024,
          expectedSources: 1, expectedBytes: 2 * 1024 * 1024, endReceived: true, intakeClosed: true,
          coverage: 'complete', captureStartAt: DAY_STAMP + 300_000, captureEndAt: DAY_STAMP + 425_000,
          displayEndAt: DAY_STAMP + 425_000, audioDurationMs: 125_000, durationFinal: true,
        },
      },
    ]
    watchItems = [
      watchItems[0]!,
      makeWatchItem({
        taskKey: 'cross-1', sessionKey: 'sk-cross-1', fileName: '吊坠录音.m4a',
        startAtMillis: DAY_STAMP + 300_000, endAtMillis: DAY_STAMP + 425_000, durationMillis: 125_000,
        status: 'completed', statusDetail: '已完成', progress: null, pending: false, readable: true, ownerVersion: 2,
      }),
    ]
    await act(async () => {
      recordingRealtimeSignals.wake(ACCOUNT, 'recording_day_changed')
      await vi.advanceTimersByTimeAsync(300)
    })
    const completedRow = host.querySelector('[data-recording-file-key="cross-1"]')
    expect(completedRow?.textContent).toContain('2分5秒')
    expect(completedRow?.textContent).toContain('2.00 MB')
    expect(mocks.call.mock.calls.filter(([op]) => op === 'recordings.import.list').length).toBe(importListCallsAfterMount)
  })

  it('recovers automatically from an offline cold-start dayError even on an empty 0-recording day', async () => {
    let dayAvailable = false
    mocks.call.mockImplementation(async (op: string, params: Record<string, unknown>) => {
      if (op === 'recordings.calendar') return { days: [] }
      if (op === 'recordings.cache.read' || op === 'recordings.cache.calendar' || op === 'recordings.cache.surface-state') return null
      if (op === 'recordings.summary-model-config') return { options: [] }
      if (op === 'recordings.watch') {
        if (!dayAvailable) throw new Error('网络离线')
        return { items: [], nextCursor: '', realtimeInvalidation: true }
      }
      if (op === 'recordings.day') {
        if (!dayAvailable) throw new Error('网络离线')
        const day = makeDayResponse([], 'v-empty-recovered')
        const part = params.part as keyof ArkmeRecordingDay | undefined
        return part ? { dateStamp: day.dateStamp, totalDurationMillis: day.totalDurationMillis, [part]: day[part] } : day
      }
      return {}
    })

    await act(async () => {
      root.render(<ArkmeRecordingSurface onOpenRecordingImport={() => {}} recordingRefreshRevision={0} />)
      await vi.advanceTimersByTimeAsync(100)
    })
    expect(host.textContent).toContain('网络离线')

    dayAvailable = true
    await act(async () => {
      window.dispatchEvent(new Event('online'))
      await vi.advanceTimersByTimeAsync(300)
    })
    expect(host.textContent).not.toContain('网络离线')
    expect(host.textContent).toContain('暂无转写内容')
  })

  it('performance benchmark: 1-minute request budget for 30-recording idle day (SSE vs legacy) and busy pending day', async () => {
    const thirtyItems: RecordingWatchItem[] = Array.from({ length: 30 }, (_, idx) =>
      makeWatchItem({
        taskKey: `rec-${idx}`,
        sessionKey: `sk-${idx}`,
        sessionRef: `ref-${idx}`,
        startAtMillis: DAY_STAMP + (idx + 1) * 60_000,
        endAtMillis: DAY_STAMP + (idx + 1) * 60_000 + 45_000,
      }),
    )
    const thirtyDesc = [...thirtyItems].reverse()
    const thirtyTranscripts = thirtyItems.slice(0, 10).map((item, idx) => ({
      ...makeTranscriptItem(`u-${idx}`, item.sessionKey, `第 ${idx} 段转写`, (idx + 1) * 60_000),
      sessionStartAtMillis: item.startAtMillis,
    }))
    const thirtyHistoryRows = thirtyDesc.map(it => ({
      taskKey: it.taskKey,
      sessionRef: it.sessionRef,
      ownership: 'self' as const,
      fileName: it.fileName,
      fileSizeBytes: 1024,
      startAtMillis: it.startAtMillis,
      endAtMillis: it.endAtMillis,
      progress: null,
      status: 'completed' as const,
      statusDetail: '已完成',
      createdAtMillis: it.startAtMillis,
      updatedAtMillis: it.endAtMillis,
    }))

    const measure60s = async (realtimeInvalidation: boolean, sseConnected: boolean) => {
      mocks.call.mockReset()
      recordingDayCache.clear()
      recordingRealtimeSignals.reset()
      if (sseConnected) recordingRealtimeSignals.setConnected(ACCOUNT, true)

      mocks.call.mockImplementation(async (op: string, params: Record<string, unknown>) => {
        if (op === 'recordings.calendar') return { days: [] }
        if (op === 'recordings.cache.read' || op === 'recordings.cache.calendar' || op === 'recordings.cache.surface-state') return null
        if (op === 'recordings.summary-model-config') return { options: [] }
        if (op === 'recordings.watch') {
          const cursor = String(params.cursor ?? '')
          const pendingRefs = (params.pendingSessionRefs as string[] | undefined) ?? []
          const pageItems = cursor === 'page-2'
            ? thirtyDesc.slice(5, 25)
            : cursor === 'page-3'
              ? thirtyDesc.slice(25, 30)
              : thirtyDesc.slice(0, 5)
          const pageKeys = new Set(pageItems.map(i => i.taskKey))
          const extras = pendingRefs.length > 0
            ? thirtyItems.filter(i => pendingRefs.includes(i.sessionRef) && !pageKeys.has(i.taskKey))
            : []
          return {
            items: [...pageItems, ...extras],
            headCount: pageItems.length,
            nextCursor: cursor === '' ? 'page-2' : cursor === 'page-2' ? 'page-3' : '',
            realtimeInvalidation,
          } satisfies RecordingWatchPage
        }
        if (op === 'recordings.delivery.page') return { items: [], hasMore: false, nextOffset: 0 }
        if (op === 'recordings.import.history') {
          return { items: thirtyHistoryRows, hasMore: false, nextOffset: thirtyHistoryRows.length }
        }
        if (op === 'recordings.day') {
          const day = makeDayResponse(thirtyTranscripts, 'v-30')
          day.transcript.nextCursor = 'cursor-page-2'
          day.transcript.retainedSnapshot = true
          const part = params.part as keyof ArkmeRecordingDay | undefined
          return part ? { dateStamp: day.dateStamp, totalDurationMillis: day.totalDurationMillis, [part]: day[part] } : day
        }
        if (op === 'recordings.day.overview') {
          return {
            viewRef: 'v-30',
            items: thirtyItems.map((it, idx) => ({
              itemId: `ov-${idx}`,
              sessionKey: it.sessionKey,
              sessionStartAtMillis: it.startAtMillis,
              startAtMillis: it.startAtMillis + 5_000,
              endAtMillis: it.endAtMillis,
              speakerNumber: 1,
              speakerKey: 'spk-1',
              speakerColorIndex: 0,
              speakerLabel: '我',
              isSelf: true,
              isBackground: false,
              playable: true,
            })),
          }
        }
        if (op === 'recordings.transcript.versions') return { versions: [] }
        if (op === 'recordings.entities') return { entities: [], pollable: false, version: 'v1' }
        return {}
      })

      await act(async () => {
        root.render(<ArkmeRecordingSurface onOpenRecordingImport={() => {}} recordingRefreshRevision={0} />)
        await vi.advanceTimersByTimeAsync(100)
      })
      const mountBaselineCalls = mocks.call.mock.calls.length
      await act(async () => {
        await vi.advanceTimersByTimeAsync(60_500)
      })
      const windowCalls = mocks.call.mock.calls.slice(mountBaselineCalls)
      const watchCalls = windowCalls.filter(([op]) => op === 'recordings.watch').length
      const dayCalls = windowCalls.filter(([op]) => op === 'recordings.day').length
      const importListCalls = windowCalls.filter(([op]) => op === 'recordings.import.list').length
      const falseCompletedNotice = host.textContent?.includes('新录音已转写完成') ?? false
      await act(async () => { root.unmount() })
      root = createRoot(host)
      return { watchCalls, dayCalls, importListCalls, falseCompletedNotice }
    }

    const sseIdle = await measure60s(true, true)
    // Realistic 5 -> 20 -> 5 multi-page day with 30 history items: 60s safety tick reads head + 1 continuation page,
    // 0 day/import calls, and 0 false "新录音已转写完成" toasts!
    expect(sseIdle.watchCalls).toBeLessThanOrEqual(2)
    expect(sseIdle.dayCalls).toBe(0)
    expect(sseIdle.importListCalls).toBe(0)
    expect(sseIdle.falseCompletedNotice).toBe(false)

    const legacyIdle = await measure60s(false, false)
    // Legacy 10s polling + 1-2 batch-get drains from 60s history safety probe: bounded watch calls,
    // 0 redundant recordings.day calls, 0 import.list calls, and 0 false "新录音已转写完成" toasts!
    expect(legacyIdle.watchCalls).toBeGreaterThanOrEqual(6)
    expect(legacyIdle.watchCalls).toBeLessThanOrEqual(11)
    expect(legacyIdle.dayCalls).toBe(0)
    expect(legacyIdle.importListCalls).toBe(0)
    expect(legacyIdle.falseCompletedNotice).toBe(false)
  })

  it('bounds cold-start dayError recovery when watch succeeds while recordings.day keeps failing (no infinite retry loop)', async () => {
    recordingRealtimeSignals.setConnected(ACCOUNT, true)
    mocks.call.mockImplementation(async (op: string) => {
      if (op === 'recordings.calendar') return { days: [] }
      if (op === 'recordings.cache.read' || op === 'recordings.cache.calendar' || op === 'recordings.cache.surface-state') return null
      if (op === 'recordings.summary-model-config') return { options: [] }
      if (op === 'recordings.watch') return { items: [], headCount: 0, nextCursor: '', realtimeInvalidation: true }
      if (op === 'recordings.day') throw new Error('转写服务暂时不可用')
      return {}
    })

    await act(async () => {
      root.render(<ArkmeRecordingSurface onOpenRecordingImport={() => {}} recordingRefreshRevision={0} />)
      await vi.advanceTimersByTimeAsync(1_000)
    })
    // Trigger 5 SSE wakes while recordings.day stays down -> total recordings.day attempts must be strictly bounded (<= 4: initial + max 3).
    for (let i = 0; i < 5; i += 1) {
      await act(async () => {
        recordingRealtimeSignals.wake(ACCOUNT, 'recording_day_changed')
        await vi.advanceTimersByTimeAsync(300)
      })
    }
    const transcriptDayCalls = mocks.call.mock.calls.filter(([op, params]) =>
      op === 'recordings.day' && ((params as Record<string, unknown> | undefined)?.part === 'transcript' || (params as Record<string, unknown> | undefined)?.part === undefined),
    ).length
    expect(transcriptDayCalls).toBeLessThanOrEqual(4)
  })

  it('retries failed watch-driven transcript sync automatically until it succeeds without dropping the completion event', async () => {
    let watchItems: RecordingWatchItem[] = [
      makeWatchItem({ taskKey: 'r1', sessionKey: 'sk-r1', fileName: '重试测试.m4a', status: 'processing', pending: true, readable: false }),
    ]
    let transcriptFailCount = 0
    let transcriptItems: ArkmeRecordingWorkbenchItem[] = []
    let viewRef = 'v-0'
    recordingRealtimeSignals.setConnected(ACCOUNT, true)

    mocks.call.mockImplementation(async (op: string, params: Record<string, unknown>) => {
      if (op === 'recordings.calendar') return { days: [] }
      if (op === 'recordings.cache.read' || op === 'recordings.cache.calendar' || op === 'recordings.cache.surface-state') return null
      if (op === 'recordings.summary-model-config') return { options: [] }
      if (op === 'recordings.watch') return { items: [...watchItems], headCount: watchItems.length, nextCursor: '', realtimeInvalidation: true }
      if (op === 'recordings.day') {
        if (params.part === 'transcript' && transcriptFailCount > 0) {
          transcriptFailCount -= 1
          throw new Error('短暂超时')
        }
        const day = makeDayResponse(transcriptItems, viewRef)
        const part = params.part as keyof ArkmeRecordingDay | undefined
        return part ? { dateStamp: day.dateStamp, totalDurationMillis: day.totalDurationMillis, [part]: day[part] } : day
      }
      return {}
    })

    await act(async () => {
      root.render(<ArkmeRecordingSurface onOpenRecordingImport={() => {}} recordingRefreshRevision={0} />)
      await vi.advanceTimersByTimeAsync(100)
    })

    // Recording completes -> first watch-driven transcript sync fails transiently -> automatic retry succeeds and renders text!
    transcriptFailCount = 1
    watchItems = [
      makeWatchItem({ taskKey: 'r1', sessionKey: 'sk-r1', fileName: '重试测试.m4a', status: 'completed', pending: false, readable: true, ownerVersion: 2 }),
    ]
    transcriptItems = [makeTranscriptItem('utt-retry', 'sk-r1', '重试后成功展示的转写内容')]
    viewRef = 'v-retry-ok'

    await act(async () => {
      recordingRealtimeSignals.wake(ACCOUNT, 'recording_day_changed')
      await vi.advanceTimersByTimeAsync(300)
    })
    expect(host.textContent).not.toContain('重试后成功展示的转写内容')

    await act(async () => { await vi.advanceTimersByTimeAsync(2_000) })
    expect(host.textContent).toContain('重试后成功展示的转写内容')
  })

  it('evicts cross-device deleted files immediately (including last recording on today), guards against stale active delivery, and obeys AC-RD-008 in RecordingSnapshotDialog', async () => {
    let watchItems: RecordingWatchItem[] = [
      makeWatchItem({
        taskKey: 'cloud-1', sessionKey: 'sk-cloud-1', fileName: '云端吊坠.m4a',
        startAtMillis: DAY_STAMP + 300_000, endAtMillis: DAY_STAMP + 600_000, durationMillis: 300_000,
        status: 'uploading', statusDetail: '同步中', progress: 0.4, pending: true, readable: false,
      }),
    ]
    let historyItems: PublicRecordingImportHistoryItem[] = []
    let resolveLateDelivery!: (value: unknown) => void
    let deliveryCalls = 0
    recordingRealtimeSignals.setConnected(ACCOUNT, true)

    mocks.call.mockImplementation(async (op: string, params: Record<string, unknown>) => {
      if (op === 'recordings.calendar') return { days: [] }
      if (op === 'recordings.cache.read' || op === 'recordings.cache.calendar' || op === 'recordings.cache.surface-state') return null
      if (op === 'recordings.summary-model-config') return { options: [] }
      if (op === 'recordings.watch') {
        const pendingRefs = (params.pendingSessionRefs as string[] | undefined) ?? []
        const byRef = new Map(watchItems.map(i => [i.sessionRef, i]))
        const unavailableTaskKeys = pendingRefs.filter(ref => !byRef.has(ref)).map(ref => ref.replace(/^s?ref-/, ''))
        return {
          items: [...watchItems], headCount: watchItems.length, nextCursor: '', realtimeInvalidation: true,
          ...(unavailableTaskKeys.length > 0 ? { unavailableTaskKeys } : {}),
        }
      }
      if (op === 'recordings.day') {
        const day = makeDayResponse([], 'v-files')
        const part = params.part as keyof ArkmeRecordingDay | undefined
        return part ? { dateStamp: day.dateStamp, totalDurationMillis: day.totalDurationMillis, [part]: day[part] } : day
      }
      if (op === 'recordings.import.list') return { items: [], owner: { state: 'available', hasMore: false } }
      if (op === 'recordings.import.history') return { items: [...historyItems], hasMore: false, offset: 0 }
      if (op === 'recordings.delivery.page') {
        deliveryCalls += 1
        return await new Promise(resolve => { resolveLateDelivery = resolve })
      }
      if (op === 'recordings.snapshot.get') {
        return {
          start_at: DAY_STAMP + 300_000,
          end_at: DAY_STAMP + 600_000,
          duration: 45_000, // Positive unconfirmed hint MUST NOT bypass AC-RD-008!
          status: 'uploading',
        }
      }
      if (op === 'recordings.files.storage') return { items: [] }
      return {}
    })

    // Polyfill showModal/close on HTMLDialogElement in jsdom
    if (!HTMLDialogElement.prototype.showModal) {
      HTMLDialogElement.prototype.showModal = function showModal() { this.setAttribute('open', '') }
      HTMLDialogElement.prototype.close = function close() { this.removeAttribute('open') }
    }

    await act(async () => {
      root.render(<ArkmeRecordingSurface onOpenRecordingImport={() => {}} recordingRefreshRevision={0} />)
      await vi.advanceTimersByTimeAsync(100)
    })
    const filesTab = [...host.querySelectorAll('button')].find(btn => btn.textContent?.includes('音频文件'))!
    await act(async () => { filesTab.click(); await vi.advanceTimersByTimeAsync(100) })

    expect(deliveryCalls).toBe(1)
    expect(host.querySelector('[data-recording-file-key="cloud-1"]')).not.toBeNull()

    // Open RecordingSnapshotDialog while unconfirmed watch row has no delivery -> MUST open and show '未记录' even if snapshot returns positive hint duration!
    const moreBtn = host.querySelector<HTMLButtonElement>('[data-recording-file-key="cloud-1"] button[aria-haspopup="menu"]')
    expect(moreBtn).not.toBeNull()
    await act(async () => { moreBtn!.click(); await vi.advanceTimersByTimeAsync(50) })
    const detailBtn = [...document.body.querySelectorAll('button[role="menuitem"]')].find(b => b.textContent?.includes('录音详情'))
    expect(detailBtn).not.toBeUndefined()
    await act(async () => { detailBtn!.click(); await vi.advanceTimersByTimeAsync(100) })
    const dialogEl = document.body.querySelector('dialog[aria-label="录音详情"]')
    expect(dialogEl).not.toBeNull()
    expect(dialogEl!.textContent).toContain('未记录')
    expect(dialogEl!.textContent).not.toContain('5分钟')
    expect(dialogEl!.textContent).not.toContain('45秒')
    const closeBtn = dialogEl!.querySelector<HTMLButtonElement>('button[aria-label="关闭录音详情"]')
    expect(closeBtn).not.toBeNull()
    await act(async () => { closeBtn!.click(); await vi.advanceTimersByTimeAsync(50) })

    // Complete cloud-1 -> bounded history lookup populates final delivery (2分5秒, 2.00 MB).
    historyItems = [{
      taskKey: 'cloud-1', sessionRef: 'sref-cloud-1', ownership: 'self', fileName: '云端吊坠.m4a',
      fileSize: 2 * 1024 * 1024, parsedSize: 2 * 1024 * 1024, durationMillis: 125_000,
      startAtMillis: DAY_STAMP + 300_000, endAtMillis: DAY_STAMP + 425_000,
      progress: null, status: 'completed', statusDetail: '已完成', createdAtMillis: DAY_STAMP + 300_000, updatedAtMillis: DAY_STAMP + 425_000,
      delivery: {
        registeredSources: 1, receivedSources: 1, receivedBytes: 2 * 1024 * 1024,
        expectedSources: 1, expectedBytes: 2 * 1024 * 1024, endReceived: true, intakeClosed: true,
        coverage: 'complete', captureStartAt: DAY_STAMP + 300_000, captureEndAt: DAY_STAMP + 425_000,
        displayEndAt: DAY_STAMP + 425_000, audioDurationMs: 125_000, durationFinal: true,
      },
    }]
    watchItems = [
      makeWatchItem({
        taskKey: 'cloud-1', sessionKey: 'sk-cloud-1', fileName: '云端吊坠.m4a',
        startAtMillis: DAY_STAMP + 300_000, endAtMillis: DAY_STAMP + 425_000, durationMillis: 125_000,
        status: 'completed', statusDetail: '已完成', progress: null, pending: false, readable: true, ownerVersion: 2,
      }),
    ]
    await act(async () => {
      recordingRealtimeSignals.wake(ACCOUNT, 'recording_day_changed')
      await vi.advanceTimersByTimeAsync(300)
    })

    // Late out-of-order recordings.delivery.page resolves AFTER completion with stale non-final delivery -> MUST NOT overwrite final delivery!
    await act(async () => {
      resolveLateDelivery({
        items: [{
          taskKey: 'cloud-1', sessionRef: 'sref-cloud-1', ownership: 'self', fileName: '云端吊坠.m4a',
          fileSize: 0, parsedSize: 0, durationMillis: 0,
          startAtMillis: DAY_STAMP + 300_000, endAtMillis: DAY_STAMP + 600_000,
          progress: 0.4, status: 'uploading', statusDetail: '同步中', createdAtMillis: DAY_STAMP + 300_000, updatedAtMillis: DAY_STAMP + 305_000,
          delivery: {
            registeredSources: 1, receivedSources: 0, receivedBytes: 512,
            expectedSources: null, expectedBytes: null, endReceived: false, intakeClosed: false,
            coverage: 'unknown', captureStartAt: DAY_STAMP + 300_000, captureEndAt: DAY_STAMP + 600_000,
            displayEndAt: null, audioDurationMs: null, durationFinal: false,
          },
        }],
        offset: 0,
        hasMore: false,
      })
      await vi.advanceTimersByTimeAsync(100)
    })
    const finalRow = host.querySelector('[data-recording-file-key="cloud-1"]')
    expect(finalRow?.textContent).toContain('2分5秒')
    expect(finalRow?.textContent).toContain('2.00 MB')

    // Cross-device deletion removes the last recording on today -> row immediately evicted from Files tab!
    watchItems = []
    historyItems = []
    await act(async () => {
      recordingRealtimeSignals.wake(ACCOUNT, 'recording_day_changed')
      await vi.advanceTimersByTimeAsync(300)
    })
    expect(host.querySelector('[data-recording-file-key="cloud-1"]')).toBeNull()
  })

  it('keeps an active timeline seek window in-place via re-seek when a new cross-device recording arrives instead of jumping back to page 1', async () => {
    const morning = makeTranscriptItem('utt-am', 'sk-am', '上午第一页转写', 9 * 3_600_000)
    const afternoon = makeTranscriptItem('utt-pm', 'sk-pm', '下午定位段转写', 9 * 3_600_000 + 20 * 60_000)
    let viewRef = 'v-seek-1'
    let watchItems: RecordingWatchItem[] = [
      makeWatchItem({ taskKey: 'am', sessionKey: 'sk-am', startAtMillis: DAY_STAMP + 9 * 3_600_000 }),
      makeWatchItem({ taskKey: 'pm', sessionKey: 'sk-pm', startAtMillis: DAY_STAMP + 9 * 3_600_000 + 20 * 60_000 }),
    ]
    let seekCalls = 0
    recordingRealtimeSignals.setConnected(ACCOUNT, true)

    mocks.call.mockImplementation(async (op: string, params: Record<string, unknown>) => {
      if (op === 'recordings.calendar') return { days: [] }
      if (op === 'recordings.cache.read' || op === 'recordings.cache.calendar' || op === 'recordings.cache.surface-state') return null
      if (op === 'recordings.summary-model-config') return { options: [] }
      if (op === 'recordings.watch') return { items: [...watchItems], headCount: watchItems.length, nextCursor: '', realtimeInvalidation: true }
      if (op === 'recordings.day') {
        const day = makeDayResponse([morning], viewRef)
        day.transcript.nextCursor = 'cursor-page-2'
        day.transcript.retainedSnapshot = true
        const part = params.part as keyof ArkmeRecordingDay | undefined
        return part ? { dateStamp: day.dateStamp, totalDurationMillis: day.totalDurationMillis, [part]: day[part] } : day
      }
      if (op === 'recordings.day.overview') {
        return {
          viewRef,
          items: [
            { itemId: morning.itemId, sessionKey: morning.sessionKey, startAtMillis: morning.startAtMillis, endAtMillis: morning.endAtMillis, speakerNumber: 1, speakerKey: 'spk-1', speakerColorIndex: 0, speakerLabel: '我', isSelf: true, isBackground: false, playable: true },
            { itemId: afternoon.itemId, sessionKey: afternoon.sessionKey, startAtMillis: afternoon.startAtMillis, endAtMillis: afternoon.endAtMillis, speakerNumber: 1, speakerKey: 'spk-1', speakerColorIndex: 0, speakerLabel: '我', isSelf: true, isBackground: false, playable: true },
          ],
        }
      }
      if (op === 'recordings.transcript.page') {
        return {
          dateStamp: DAY_STAMP,
          transcriptSource: 'system',
          viewRef,
          retainedSnapshot: true,
          nextCursor: '',
          state: 'ready',
          message: '',
          totalDurationMillis: 20_000,
          processingCount: 0,
          items: [afternoon],
        }
      }
      if (op === 'recordings.transcript.seek') {
        seekCalls += 1
        return {
          dateStamp: DAY_STAMP,
          transcriptSource: 'system',
          viewRef,
          retainedSnapshot: true,
          focusItemId: afternoon.itemId,
          items: [afternoon],
          prevCursor: 'prev-1',
          nextCursor: '',
          hasMoreBefore: true,
          hasMoreAfter: false,
          fromCache: false,
        }
      }
      if (op === 'recordings.transcript.versions') return { versions: [] }
      if (op === 'recordings.entities') return { entities: [], pollable: false, version: 'v1' }
      return {}
    })

    await act(async () => {
      root.render(<ArkmeRecordingSurface onOpenRecordingImport={() => {}} recordingRefreshRevision={0} />)
      await vi.advanceTimersByTimeAsync(150)
    })

    // Focus the 24h overview scrollbar to open the detail timeline rail, then click the afternoon segment button to enter seekWindow!
    const overviewBar = host.querySelector<HTMLElement>('[role="scrollbar"]')
    expect(overviewBar).not.toBeNull()
    await act(async () => {
      overviewBar!.focus()
      await vi.advanceTimersByTimeAsync(50)
    })
    const afternoonSegment = host.querySelector<HTMLButtonElement>('button[data-recording-segment-index="1"]')
    expect(afternoonSegment).not.toBeNull()
    await act(async () => {
      afternoonSegment!.click()
      await vi.advanceTimersByTimeAsync(150)
    })
    expect(seekCalls).toBeGreaterThanOrEqual(1)
    expect(host.querySelector('[data-recording-seeked-transcript]')).not.toBeNull()
    expect(host.textContent).toContain('下午定位段转写')

    // New evening recording arrives via SSE -> changes day viewRef -> seekWindow re-seeks IN-PLACE instead of clearing back to page 1!
    const seekCallsBeforeArrival = seekCalls
    viewRef = 'v-seek-2'
    watchItems = [
      ...watchItems,
      makeWatchItem({ taskKey: 'eve', sessionKey: 'sk-eve', startAtMillis: DAY_STAMP + 10 * 3_600_000, readable: true, pending: false }),
    ]
    await act(async () => {
      recordingRealtimeSignals.wake(ACCOUNT, 'recording_day_changed')
      await vi.advanceTimersByTimeAsync(350)
    })
    expect(seekCalls).toBe(seekCallsBeforeArrival + 1)
    expect(host.querySelector('[data-recording-seeked-transcript]')).not.toBeNull()
    expect(host.textContent).toContain('下午定位段转写')
  })

  it('re-anchors seek window on the actual visible continuation row after loading later edges instead of snapping back to original targetAtMillis', async () => {
    const morning = makeTranscriptItem('utt-am', 'sk-am', '上午第一页转写', 9 * 3_600_000)
    const afternoon = makeTranscriptItem('utt-pm', 'sk-pm', '下午定位段转写', 9 * 3_600_000 + 20 * 60_000)
    const lateRead = makeTranscriptItem('utt-late', 'sk-late', '用户向后翻页正在阅读的段落', 11 * 3_600_000)
    let viewRef = 'v-scroll-1'
    let watchItems: RecordingWatchItem[] = [
      makeWatchItem({ taskKey: 'am', sessionKey: 'sk-am', startAtMillis: DAY_STAMP + 9 * 3_600_000 }),
      makeWatchItem({ taskKey: 'pm', sessionKey: 'sk-pm', startAtMillis: DAY_STAMP + 9 * 3_600_000 + 20 * 60_000 }),
      makeWatchItem({ taskKey: 'late', sessionKey: 'sk-late', startAtMillis: DAY_STAMP + 11 * 3_600_000 }),
    ]
    const aroundTargets: number[] = []
    recordingRealtimeSignals.setConnected(ACCOUNT, true)

    mocks.call.mockImplementation(async (op: string, params: Record<string, unknown>) => {
      if (op === 'recordings.calendar') return { days: [] }
      if (op === 'recordings.cache.read' || op === 'recordings.cache.calendar' || op === 'recordings.cache.surface-state') return null
      if (op === 'recordings.summary-model-config') return { options: [] }
      if (op === 'recordings.watch') return { items: [...watchItems], headCount: watchItems.length, nextCursor: '', realtimeInvalidation: true }
      if (op === 'recordings.day') {
        const day = makeDayResponse([morning], viewRef)
        day.transcript.nextCursor = 'cursor-page-2'
        day.transcript.retainedSnapshot = true
        const part = params.part as keyof ArkmeRecordingDay | undefined
        return part ? { dateStamp: day.dateStamp, totalDurationMillis: day.totalDurationMillis, [part]: day[part] } : day
      }
      if (op === 'recordings.transcript.page') {
        return {
          dateStamp: DAY_STAMP, transcriptSource: 'system', viewRef, retainedSnapshot: true,
          nextCursor: '', state: 'ready', message: '', totalDurationMillis: 30_000, processingCount: 0, items: [afternoon, lateRead],
        }
      }
      if (op === 'recordings.day.overview') {
        return {
          viewRef,
          items: [morning, afternoon, lateRead].map(it => ({
            itemId: it.itemId, sessionKey: it.sessionKey, startAtMillis: it.startAtMillis, endAtMillis: it.endAtMillis,
            speakerNumber: 1, speakerKey: 'spk-1', speakerColorIndex: 0, speakerLabel: '我', isSelf: true, isBackground: false, playable: true,
          })),
        }
      }
      if (op === 'recordings.transcript.seek') {
        if (params.direction === 'around') {
          aroundTargets.push(Number(params.targetAtMillis))
          const nearLate = Number(params.targetAtMillis) >= lateRead.startAtMillis
          return {
            dateStamp: DAY_STAMP, transcriptSource: 'system', viewRef, retainedSnapshot: true,
            focusItemId: nearLate ? lateRead.itemId : afternoon.itemId,
            items: nearLate ? [lateRead] : [afternoon],
            prevCursor: 'prev-1', nextCursor: nearLate ? '' : 'after-1',
            hasMoreBefore: true, hasMoreAfter: !nearLate, fromCache: false,
          }
        }
        return {
          dateStamp: DAY_STAMP, transcriptSource: 'system', viewRef, retainedSnapshot: true,
          items: [lateRead], prevCursor: '', nextCursor: '', hasMoreBefore: true, hasMoreAfter: false, fromCache: false,
        }
      }
      if (op === 'recordings.transcript.versions') return { versions: [] }
      if (op === 'recordings.entities') return { entities: [], pollable: false, version: 'v1' }
      return {}
    })

    await act(async () => {
      root.render(<ArkmeRecordingSurface onOpenRecordingImport={() => {}} recordingRefreshRevision={0} />)
      await vi.advanceTimersByTimeAsync(150)
    })
    const overviewBar = host.querySelector<HTMLElement>('[role="scrollbar"]')!
    await act(async () => { overviewBar.focus(); await vi.advanceTimersByTimeAsync(50) })
    const seg1 = host.querySelector<HTMLButtonElement>('button[data-recording-segment-index="1"]')!
    await act(async () => { seg1.click(); await vi.advanceTimersByTimeAsync(150) })

    // Load later continuation page ('after') containing lateRead (11:00).
    const loadAfterBtn = [...host.querySelectorAll('button')].find(b => b.textContent?.includes('加载更晚'))!
    await act(async () => { loadAfterBtn.click(); await vi.advanceTimersByTimeAsync(100) })
    expect(host.textContent).toContain('用户向后翻页正在阅读的段落')

    // Simulate viewport scrolled down so afternoon is above viewport (top=-200, bottom=-150) and lateRead is visible (top=50, bottom=100)!
    const pane = host.querySelector<HTMLElement>('[data-recording-day-pane]')!
    vi.spyOn(pane, 'getBoundingClientRect').mockReturnValue({ top: 0, bottom: 400, left: 0, right: 600, width: 600, height: 400, x: 0, y: 0, toJSON: () => ({}) })
    const pmRow = host.querySelector<HTMLElement>('[data-recording-transcript-item="utt-pm"]')!
    const lateRow = host.querySelector<HTMLElement>('[data-recording-transcript-item="utt-late"]')!
    vi.spyOn(pmRow, 'getBoundingClientRect').mockReturnValue({ top: -200, bottom: -150, left: 0, right: 600, width: 600, height: 50, x: 0, y: -200, toJSON: () => ({}) })
    vi.spyOn(lateRow, 'getBoundingClientRect').mockReturnValue({ top: 50, bottom: 100, left: 0, right: 600, width: 600, height: 50, x: 0, y: 50, toJSON: () => ({}) })

    // New evening recording arrives via SSE -> re-seek MUST target lateRead.startAtMillis (11:00), NOT original 09:20!
    viewRef = 'v-scroll-2'
    watchItems = [...watchItems, makeWatchItem({ taskKey: 'eve', sessionKey: 'sk-eve', startAtMillis: DAY_STAMP + 18 * 3_600_000 })]
    await act(async () => {
      recordingRealtimeSignals.wake(ACCOUNT, 'recording_day_changed')
      await vi.advanceTimersByTimeAsync(350)
    })
    expect(aroundTargets.at(-1)).toBe(lateRead.startAtMillis)
    expect(host.textContent).toContain('用户向后翻页正在阅读的段落')
  })

  it('refreshes stale completed delivery when cross-device start time changes (retrying lagging history with backoff) and avoids recordings.import.list when recovering cleanEmptyDay on files tab', async () => {
    // Part A: cleanEmptyDay with activeTab='files' (inherited via L1 day view cache) -> watch discovers
    // first cross-device recording -> recovers files view via read-only path with ZERO recordings.import.list calls!
    const dayScopeKey = `${ACCOUNT}:${DAY_STAMP}:null`
    recordingDayCache.setDay(dayScopeKey, ACCOUNT, makeDayResponse([], 'v-empty-files'))
    recordingDayCache.setView(dayScopeKey, ACCOUNT, { tab: 'files', summaryVersionId: '', timelineVersionId: '' })
    let watchItems: RecordingWatchItem[] = []
    let historyItems: PublicRecordingImportHistoryItem[] = []
    let historyReadCount = 0
    recordingRealtimeSignals.setConnected(ACCOUNT, true)

    mocks.call.mockImplementation(async (op: string) => {
      if (op === 'recordings.calendar') return { days: [] }
      if (op === 'recordings.cache.read' || op === 'recordings.cache.calendar' || op === 'recordings.cache.surface-state') return null
      if (op === 'recordings.summary-model-config') return { options: [] }
      if (op === 'recordings.watch') return { items: [...watchItems], headCount: watchItems.length, nextCursor: '', realtimeInvalidation: true }
      if (op === 'recordings.day') {
        // Return complete empty day (including summary & timeline) so cleanEmptyDay becomes true.
        return makeDayResponse([], 'v-empty-files')
      }
      if (op === 'recordings.import.list') return { items: [], owner: { state: 'available', hasMore: false } }
      if (op === 'recordings.import.history') {
        historyReadCount += 1
        return { items: [...historyItems], hasMore: false, offset: 0 }
      }
      if (op === 'recordings.delivery.page') return { items: [], offset: 0, hasMore: false }
      if (op === 'recordings.files.storage') return { items: [] }
      return {}
    })

    await act(async () => {
      root.render(<ArkmeRecordingSurface onOpenRecordingImport={() => {}} recordingRefreshRevision={0} />)
      await vi.advanceTimersByTimeAsync(150)
    })
    expect(host.textContent).toContain('当天暂无录音')
    const importCallsBeforeRecovery = mocks.call.mock.calls.filter(([op]) => op === 'recordings.import.list').length

    // First cross-device recording arrives -> exits cleanEmptyDay on files tab -> MUST NOT call recordings.import.list!
    const start1 = DAY_STAMP + 9 * 3_600_000
    historyItems = [{
      taskKey: 'mod-1', sessionRef: 'sref-mod-1', ownership: 'self', fileName: '改时间测试.m4a',
      fileSize: 1024 * 1024, parsedSize: 1024 * 1024, durationMillis: 300_000,
      startAtMillis: start1, endAtMillis: start1 + 300_000,
      progress: null, status: 'completed', statusDetail: '已完成', createdAtMillis: start1, updatedAtMillis: start1 + 300_000,
      delivery: {
        registeredSources: 1, receivedSources: 1, receivedBytes: 1024 * 1024,
        expectedSources: 1, expectedBytes: 1024 * 1024, endReceived: true, intakeClosed: true,
        coverage: 'complete', captureStartAt: start1, captureEndAt: start1 + 300_000,
        displayEndAt: start1 + 300_000, audioDurationMs: 300_000, durationFinal: true,
      },
    }]
    watchItems = [makeWatchItem({
      taskKey: 'mod-1', sessionKey: 'sk-mod-1', fileName: '改时间测试.m4a',
      startAtMillis: start1, endAtMillis: start1 + 300_000, durationMillis: 300_000, ownerVersion: 1,
    })]
    await act(async () => {
      recordingRealtimeSignals.wake(ACCOUNT, 'recording_day_changed')
      await vi.advanceTimersByTimeAsync(300)
    })
    expect(host.querySelector('[data-recording-file-key="mod-1"]')).not.toBeNull()
    expect(mocks.call.mock.calls.filter(([op]) => op === 'recordings.import.list').length).toBe(importCallsBeforeRecovery)

    // Part B: Cross-device modify-session-start changes startAt to 10:00 (ownerVersion 1 -> 2),
    // while first history response lags with old 09:00 -> backoff retry fetches fresh 10:00..10:06 delivery!
    const start2 = DAY_STAMP + 10 * 3_600_000
    watchItems = [makeWatchItem({
      taskKey: 'mod-1', sessionKey: 'sk-mod-1', fileName: '改时间测试.m4a',
      startAtMillis: start2, endAtMillis: start2 + 300_000, durationMillis: 300_000, ownerVersion: 2,
    })]
    const readsBeforeEdit = historyReadCount
    await act(async () => {
      recordingRealtimeSignals.wake(ACCOUNT, 'recording_day_changed')
      await vi.advanceTimersByTimeAsync(300)
    })
    // Lagging history returned old start1 -> triggered reconcile attempt without stamping confirmed!
    expect(historyReadCount).toBeGreaterThan(readsBeforeEdit)

    // Now history catches up with start2 and updated 3 MB / 6-minute final delivery -> backoff retry confirms it!
    historyItems = [{
      ...historyItems[0]!,
      fileSize: 3 * 1024 * 1024, parsedSize: 3 * 1024 * 1024, durationMillis: 360_000,
      startAtMillis: start2, endAtMillis: start2 + 360_000,
      delivery: {
        ...historyItems[0]!.delivery!,
        receivedBytes: 3 * 1024 * 1024, expectedBytes: 3 * 1024 * 1024,
        displayEndAt: start2 + 360_000, audioDurationMs: 360_000, durationFinal: true,
      },
    }]
    await act(async () => { await vi.advanceTimersByTimeAsync(2_200) })
    const updatedRow = host.querySelector('[data-recording-file-key="mod-1"]')
    expect(updatedRow?.textContent).toContain('6分钟')
    expect(updatedRow?.textContent).toContain('3.00 MB')
  })

  it('refreshes unsealed hardware capture delivery on SSE wake even when watchDeliveryToken is unchanged and resolves quota_paused from active scope', async () => {
    const startAt = DAY_STAMP + 8 * 3_600_000
    let activeDeliveryItems = [{
      taskKey: 'cap-1', sessionRef: 'sref-cap-1', ownership: 'self' as const, fileName: '充电盒录音.m4a',
      fileSize: 0, parsedSize: 0, durationMillis: 0,
      startAtMillis: startAt, endAtMillis: startAt + 60_000,
      progress: null, status: 'uploading' as const, statusDetail: '同步中', createdAtMillis: startAt, updatedAtMillis: startAt,
      delivery: {
        registeredSources: 1, receivedSources: 1, receivedBytes: 512 * 1024,
        expectedSources: null as number | null, expectedBytes: null as number | null, endReceived: false, intakeClosed: false,
        coverage: 'receiving' as const, captureStartAt: startAt, captureEndAt: null as number | null,
        displayEndAt: null as number | null, audioDurationMs: null as number | null, durationFinal: false,
      },
    }]
    let watchItems: RecordingWatchItem[] = [
      makeWatchItem({
        taskKey: 'cap-1', sessionKey: 'sk-cap-1', fileName: '充电盒录音.m4a',
        startAtMillis: startAt, endAtMillis: startAt + 60_000, durationMillis: 60_000,
        status: 'uploading', statusDetail: '同步中', pending: true, readable: false, ownerVersion: 1,
      }),
    ]
    recordingRealtimeSignals.setConnected(ACCOUNT, true)

    mocks.call.mockImplementation(async (op: string, params: Record<string, unknown>) => {
      if (op === 'recordings.calendar') return { days: [] }
      if (op === 'recordings.cache.read' || op === 'recordings.cache.calendar' || op === 'recordings.cache.surface-state') return null
      if (op === 'recordings.summary-model-config') return { options: [] }
      if (op === 'recordings.watch') return { items: [...watchItems], headCount: watchItems.length, nextCursor: '', realtimeInvalidation: true }
      if (op === 'recordings.day') {
        const day = makeDayResponse([], 'v-cap')
        const part = params.part as keyof ArkmeRecordingDay | undefined
        return part ? { dateStamp: day.dateStamp, totalDurationMillis: day.totalDurationMillis, [part]: day[part] } : day
      }
      if (op === 'recordings.import.list') return { items: [...activeDeliveryItems], owner: { state: 'available', hasMore: false } }
      if (op === 'recordings.import.history') return { items: [], hasMore: false, offset: 0 }
      if (op === 'recordings.delivery.page') return { items: [...activeDeliveryItems], offset: 0, hasMore: false }
      if (op === 'recordings.files.storage') return { items: [] }
      return {}
    })

    await act(async () => {
      root.render(<ArkmeRecordingSurface onOpenRecordingImport={() => {}} recordingRefreshRevision={0} />)
      await vi.advanceTimersByTimeAsync(100)
    })
    const filesTab = [...host.querySelectorAll('button')].find(btn => btn.textContent?.includes('音频文件'))!
    await act(async () => { filesTab.click(); await vi.advanceTimersByTimeAsync(100) })

    // Hardware seals capture (expectedSources=2, expectedBytes=4MB, displayEndAt set) WITHOUT changing watch's ownerVersion/endAt!
    activeDeliveryItems = [{
      ...activeDeliveryItems[0]!,
      delivery: {
        ...activeDeliveryItems[0]!.delivery,
        expectedSources: 2, expectedBytes: 4 * 1024 * 1024, endReceived: true,
        captureEndAt: startAt + 180_000, displayEndAt: startAt + 180_000,
      },
    }]
    await act(async () => {
      recordingRealtimeSignals.wake(ACCOUNT, 'recording_day_changed')
      await vi.advanceTimersByTimeAsync(300)
    })
    expect(host.querySelector('[data-recording-file-key="cap-1"]')?.textContent).toContain('4.00 MB')

    // Capture finishes upload & hits quota_paused (pending=false, status='paused', STILL in active scope HasDoneChild!=true!):
    activeDeliveryItems = [{
      ...activeDeliveryItems[0]!,
      status: 'paused' as never, statusDetail: '额度不足已暂停', durationMillis: 180_000,
      delivery: {
        ...activeDeliveryItems[0]!.delivery,
        registeredSources: 2, receivedSources: 2, receivedBytes: 4 * 1024 * 1024,
        intakeClosed: true, coverage: 'complete' as never,
        audioDurationMs: 180_000, durationFinal: true,
      },
    }]
    watchItems = [
      makeWatchItem({
        taskKey: 'cap-1', sessionKey: 'sk-cap-1', fileName: '充电盒录音.m4a',
        startAtMillis: startAt, endAtMillis: startAt + 180_000, durationMillis: 180_000,
        status: 'paused', statusDetail: '额度不足已暂停', pending: false, readable: false, ownerVersion: 2,
      }),
    ]
    await act(async () => {
      recordingRealtimeSignals.wake(ACCOUNT, 'recording_day_changed')
      await vi.advanceTimersByTimeAsync(300)
    })
    const pausedRow = host.querySelector('[data-recording-file-key="cap-1"]')
    expect(pausedRow?.textContent).toContain('3分钟')
    expect(pausedRow?.textContent).toContain('4.00 MB')
  })

  it('does not abort an in-flight user timeline seek when a background watch viewRef update arrives, and preserves readOnly loader across concurrent delete', async () => {
    const morning = makeTranscriptItem('utt-am', 'sk-am', '上午首句', 9 * 3_600_000)
    const afternoon = makeTranscriptItem('utt-pm', 'sk-pm', '下午定位句', 9 * 3_600_000 + 20 * 60_000)
    let viewRef = 'v-inflight-1'
    let watchItems: RecordingWatchItem[] = [
      makeWatchItem({ taskKey: 'am', sessionKey: 'sk-am', startAtMillis: DAY_STAMP + 9 * 3_600_000 }),
      makeWatchItem({ taskKey: 'pm', sessionKey: 'sk-pm', startAtMillis: DAY_STAMP + 9 * 3_600_000 + 20 * 60_000 }),
    ]
    let resolveUserSeek!: (val: unknown) => void
    let userSeekAborted = false
    recordingRealtimeSignals.setConnected(ACCOUNT, true)

    mocks.call.mockImplementation(async (op: string, params: Record<string, unknown>, signal?: AbortSignal) => {
      if (op === 'recordings.calendar') return { days: [] }
      if (op === 'recordings.cache.read' || op === 'recordings.cache.calendar' || op === 'recordings.cache.surface-state') return null
      if (op === 'recordings.summary-model-config') return { options: [] }
      if (op === 'recordings.watch') return { items: [...watchItems], headCount: watchItems.length, nextCursor: '', realtimeInvalidation: true }
      if (op === 'recordings.day') {
        const day = makeDayResponse([morning], viewRef)
        day.transcript.nextCursor = 'p2'
        day.transcript.retainedSnapshot = true
        const part = params.part as keyof ArkmeRecordingDay | undefined
        return part ? { dateStamp: day.dateStamp, totalDurationMillis: day.totalDurationMillis, [part]: day[part] } : day
      }
      if (op === 'recordings.transcript.page') {
        return {
          dateStamp: DAY_STAMP, transcriptSource: 'system', viewRef, retainedSnapshot: true,
          nextCursor: '', state: 'ready', message: '', totalDurationMillis: 20_000, processingCount: 0, items: [afternoon],
        }
      }
      if (op === 'recordings.day.overview') {
        return {
          viewRef,
          items: [morning, afternoon].map(it => ({
            itemId: it.itemId, sessionKey: it.sessionKey, startAtMillis: it.startAtMillis, endAtMillis: it.endAtMillis,
            speakerNumber: 1, speakerKey: 'spk-1', speakerColorIndex: 0, speakerLabel: '我', isSelf: true, isBackground: false, playable: true,
          })),
        }
      }
      if (op === 'recordings.transcript.seek') {
        signal?.addEventListener('abort', () => { userSeekAborted = true })
        return await new Promise(resolve => { resolveUserSeek = resolve })
      }
      if (op === 'recordings.transcript.versions') return { versions: [] }
      if (op === 'recordings.entities') return { entities: [], pollable: false, version: 'v1' }
      return {}
    })

    await act(async () => {
      root.render(<ArkmeRecordingSurface onOpenRecordingImport={() => {}} recordingRefreshRevision={0} />)
      await vi.advanceTimersByTimeAsync(150)
    })
    const overviewBar = host.querySelector<HTMLElement>('[role="scrollbar"]')!
    await act(async () => { overviewBar.focus(); await vi.advanceTimersByTimeAsync(50) })
    const seg1 = host.querySelector<HTMLButtonElement>('button[data-recording-segment-index="1"]')!

    // User clicks segment -> seek is in flight (loading=true).
    await act(async () => { seg1.click(); await vi.advanceTimersByTimeAsync(20) })

    // Background SSE updates viewRef WHILE user seek is in flight -> MUST NOT abort user seek!
    viewRef = 'v-inflight-2'
    watchItems = [...watchItems, makeWatchItem({ taskKey: 'eve', sessionKey: 'sk-eve', startAtMillis: DAY_STAMP + 15 * 3_600_000 })]
    await act(async () => {
      recordingRealtimeSignals.wake(ACCOUNT, 'recording_day_changed')
      await vi.advanceTimersByTimeAsync(350)
    })
    expect(userSeekAborted).toBe(false)

    // User seek resolves with latest viewRef -> renders afternoon smoothly!
    await act(async () => {
      resolveUserSeek({
        dateStamp: DAY_STAMP, transcriptSource: 'system', viewRef: 'v-inflight-2', retainedSnapshot: true,
        focusItemId: afternoon.itemId, items: [afternoon], prevCursor: 'prev-1', nextCursor: '',
        hasMoreBefore: true, hasMoreAfter: false, fromCache: false,
      })
      await vi.advanceTimersByTimeAsync(100)
    })
    expect(host.querySelector('[data-recording-seeked-transcript]')).not.toBeNull()
    expect(host.textContent).toContain('下午定位句')
  })

  it('keeps cross-day moved recording discoverable on yesterday via read-only rescan without calling recordings.import.list', async () => {
    const yesterdayStamp = new Date(2026, 11, 22, 0, 0, 0).getTime()
    const startToday = DAY_STAMP + 9 * 3_600_000
    const startYesterday = yesterdayStamp + 9 * 3_600_000
    let watchItems: RecordingWatchItem[] = [
      makeWatchItem({ taskKey: 'stay-1', sessionKey: 'sk-stay', fileName: '留今天.m4a', startAtMillis: startToday }),
      makeWatchItem({ taskKey: 'move-1', sessionKey: 'sk-move', fileName: '改到昨天.m4a', startAtMillis: startToday + 600_000 }),
    ]
    let historyItems: PublicRecordingImportHistoryItem[] = [
      {
        taskKey: 'stay-1', sessionRef: 'sref-stay-1', ownership: 'self', fileName: '留今天.m4a',
        fileSize: 1024 * 1024, parsedSize: 1024 * 1024, durationMillis: 60_000,
        startAtMillis: startToday, endAtMillis: startToday + 60_000, progress: null, status: 'completed', statusDetail: '已完成',
        createdAtMillis: startToday, updatedAtMillis: startToday + 60_000,
      },
      {
        taskKey: 'move-1', sessionRef: 'sref-move-1', ownership: 'self', fileName: '改到昨天.m4a',
        fileSize: 1024 * 1024, parsedSize: 1024 * 1024, durationMillis: 60_000,
        startAtMillis: startToday + 600_000, endAtMillis: startToday + 660_000, progress: null, status: 'completed', statusDetail: '已完成',
        createdAtMillis: startToday + 600_000, updatedAtMillis: startToday + 660_000,
      },
    ]
    recordingRealtimeSignals.setConnected(ACCOUNT, true)

    mocks.call.mockImplementation(async (op: string, params: Record<string, unknown>) => {
      if (op === 'recordings.calendar') return { days: [{ dateStamp: yesterdayStamp, totalDurationMillis: 60_000 }] }
      if (op === 'recordings.cache.read' || op === 'recordings.cache.calendar' || op === 'recordings.cache.surface-state') return null
      if (op === 'recordings.summary-model-config') return { options: [] }
      if (op === 'recordings.watch') {
        const pendingRefs = (params.pendingSessionRefs as string[] | undefined) ?? []
        const byRef = new Map(watchItems.map(i => [i.sessionRef, i]))
        const extra = pendingRefs.includes('sref-move-1') && !byRef.has('sref-move-1')
          ? [makeWatchItem({ taskKey: 'move-1', sessionKey: 'sk-move', sessionRef: 'sref-move-1', fileName: '改到昨天.m4a', startAtMillis: startYesterday, endAtMillis: startYesterday + 60_000 })]
          : []
        return { items: [...watchItems, ...extra], headCount: watchItems.length, nextCursor: '', realtimeInvalidation: true }
      }
      if (op === 'recordings.day') {
        const stamp = Number(params.dateStamp)
        const day = makeDayResponse([makeTranscriptItem(`u-${stamp}`, 'sk-stay', '文本')], `v-${stamp}`)
        day.dateStamp = stamp
        day.transcript.dateStamp = stamp
        const part = params.part as keyof ArkmeRecordingDay | undefined
        return part ? { dateStamp: day.dateStamp, totalDurationMillis: day.totalDurationMillis, [part]: day[part] } : day
      }
      if (op === 'recordings.import.list') return { items: [], owner: { state: 'available', hasMore: false } }
      if (op === 'recordings.import.history') return { items: [...historyItems], hasMore: false, offset: 0 }
      if (op === 'recordings.delivery.page') return { items: [], offset: 0, hasMore: false }
      if (op === 'recordings.files.storage') return { items: [] }
      return {}
    })

    await act(async () => {
      root.render(<ArkmeRecordingSurface onOpenRecordingImport={() => {}} recordingRefreshRevision={0} />)
      await vi.advanceTimersByTimeAsync(100)
    })
    const filesTab = [...host.querySelectorAll('button')].find(btn => btn.textContent?.includes('音频文件'))!
    await act(async () => { filesTab.click(); await vi.advanceTimersByTimeAsync(100) })
    expect(host.querySelector('[data-recording-file-key="move-1"]')).not.toBeNull()

    // Phone moves move-1 from today to yesterday -> disappears from today immediately!
    watchItems = [watchItems[0]!]
    historyItems = [
      historyItems[0]!,
      { ...historyItems[1]!, startAtMillis: startYesterday, endAtMillis: startYesterday + 60_000 },
    ]
    await act(async () => {
      recordingRealtimeSignals.wake(ACCOUNT, 'recording_day_changed')
      await vi.advanceTimersByTimeAsync(300)
    })
    expect(host.querySelector('[data-recording-file-key="move-1"]')).toBeNull()

    const importCallsBeforeDateSwitch = mocks.call.mock.calls.filter(([op]) => op === 'recordings.import.list').length

    // Switch calendar to yesterday (22日) while keeping Files tab open -> move-1 MUST appear on yesterday with 0 extra recordings.import.list calls!
    const day22Btn = [...host.querySelectorAll<HTMLButtonElement>('button')].find(btn => btn.textContent?.startsWith('22'))!
    expect(day22Btn).not.toBeNull()
    await act(async () => { day22Btn.click(); await vi.advanceTimersByTimeAsync(200) })
    expect(host.querySelector('[data-recording-file-key="move-1"]')).not.toBeNull()
    expect(mocks.call.mock.calls.filter(([op]) => op === 'recordings.import.list').length).toBe(importCallsBeforeDateSwitch)
  })

  it('keeps read-only active loader when deleting a watch item concurrently with cleanEmptyDay recovery (zero recordings.import.list calls)', async () => {
    const dayScopeKey = `${ACCOUNT}:${DAY_STAMP}:null`
    recordingDayCache.setDay(dayScopeKey, ACCOUNT, makeDayResponse([], 'v-empty-del'))
    recordingDayCache.setView(dayScopeKey, ACCOUNT, { tab: 'files', summaryVersionId: '', timelineVersionId: '' })
    let watchItems: RecordingWatchItem[] = []
    let resolveDelayedDelivery: ((value: unknown) => void) | undefined
    recordingRealtimeSignals.setConnected(ACCOUNT, true)

    if (!HTMLDialogElement.prototype.showModal) {
      HTMLDialogElement.prototype.showModal = function showModal() { this.setAttribute('open', '') }
      HTMLDialogElement.prototype.close = function close() { this.removeAttribute('open') }
    }

    mocks.call.mockImplementation(async (op: string) => {
      if (op === 'recordings.calendar') return { days: [] }
      if (op === 'recordings.cache.read' || op === 'recordings.cache.calendar' || op === 'recordings.cache.surface-state') return null
      if (op === 'recordings.summary-model-config') return { options: [] }
      if (op === 'recordings.watch') return { items: [...watchItems], headCount: watchItems.length, nextCursor: '', realtimeInvalidation: true }
      if (op === 'recordings.day') return makeDayResponse([], 'v-empty-del')
      if (op === 'recordings.import.list') return { items: [], owner: { state: 'available', hasMore: false } }
      if (op === 'recordings.import.history') return { items: [], hasMore: false, offset: 0 }
      if (op === 'recordings.delivery.page') {
        if (!resolveDelayedDelivery) {
          return await new Promise(resolve => { resolveDelayedDelivery = resolve })
        }
        return { items: [], offset: 0, hasMore: false }
      }
      if (op === 'recordings.import.session.delete') return {}
      if (op === 'recordings.files.storage') return { items: [] }
      return {}
    })

    await act(async () => {
      root.render(<ArkmeRecordingSurface onOpenRecordingImport={() => {}} recordingRefreshRevision={0} />)
      await vi.advanceTimersByTimeAsync(150)
    })
    expect(host.textContent).toContain('当天暂无录音')
    const importCallsBefore = mocks.call.mock.calls.filter(([op]) => op === 'recordings.import.list').length

    // Watch discovers a cross-device recording -> readOnlyMount starts delayed recordings.delivery.page (0 import.list calls).
    watchItems = [makeWatchItem({ taskKey: 'del-ro-1', sessionKey: 'sk-del-ro-1', fileName: '待删跨端.m4a', startAtMillis: DAY_STAMP + 9 * 3_600_000 })]
    await act(async () => {
      recordingRealtimeSignals.wake(ACCOUNT, 'recording_day_changed')
      await vi.advanceTimersByTimeAsync(300)
    })
    expect(resolveDelayedDelivery).toBeDefined()

    // Open menu -> click 删除文件 -> confirm deletion while delayed read-only delivery page resolves mid-delete!
    const menuBtn = host.querySelector<HTMLButtonElement>('[data-recording-file-key="del-ro-1"] button[aria-haspopup="menu"]')!
    await act(async () => { menuBtn.click(); await vi.advanceTimersByTimeAsync(50) })
    const deleteMenuBtn = [...document.body.querySelectorAll('button')].find(b => b.textContent?.includes('删除文件'))!
    await act(async () => { deleteMenuBtn.click(); await vi.advanceTimersByTimeAsync(50) })
    const confirmDeleteBtn = [...document.body.querySelectorAll('dialog button')].find(b => b.textContent?.includes('删除'))!
    await act(async () => {
      confirmDeleteBtn.click()
      resolveDelayedDelivery?.({ items: [], offset: 0, hasMore: false })
      await vi.advanceTimersByTimeAsync(200)
    })
    expect(mocks.call.mock.calls.filter(([op]) => op === 'recordings.import.list').length).toBe(importCallsBefore)
  })

  it('keeps cross-day moved processing recording on read-only delivery polling past 3s without calling recordings.import.list', async () => {
    const dayScopeKey = `${ACCOUNT}:${DAY_STAMP}:null`
    recordingDayCache.setDay(dayScopeKey, ACCOUNT, makeDayResponse([], 'v-ro-poll'))
    recordingDayCache.setView(dayScopeKey, ACCOUNT, { tab: 'files', summaryVersionId: '', timelineVersionId: '' })
    const yesterdayStamp = new Date(2026, 11, 22, 0, 0, 0).getTime()
    const startToday = DAY_STAMP + 9 * 3_600_000
    const startYesterday = yesterdayStamp + 9 * 3_600_000
    let watchItems: RecordingWatchItem[] = []
    let activeCloudItems: PublicRecordingImportHistoryItem[] = []
    let deliveryCalls = 0
    recordingRealtimeSignals.setConnected(ACCOUNT, true)

    mocks.call.mockImplementation(async (op: string, params: Record<string, unknown>) => {
      if (op === 'recordings.calendar') return { days: [{ dateStamp: yesterdayStamp, totalDurationMillis: 60_000 }] }
      if (op === 'recordings.cache.read' || op === 'recordings.cache.calendar' || op === 'recordings.cache.surface-state') return null
      if (op === 'recordings.summary-model-config') return { options: [] }
      if (op === 'recordings.watch') {
        const pendingRefs = (params.pendingSessionRefs as string[] | undefined) ?? []
        const byRef = new Map(watchItems.map(i => [i.sessionRef, i]))
        const extra = pendingRefs.includes('sref-move-1') && !byRef.has('sref-move-1')
          ? [makeWatchItem({ taskKey: 'move-1', sessionKey: 'sk-move', sessionRef: 'sref-move-1', fileName: '改到昨天.m4a', startAtMillis: startYesterday, endAtMillis: startYesterday + 60_000 })]
          : []
        return { items: [...watchItems, ...extra], headCount: watchItems.length, nextCursor: '', realtimeInvalidation: true }
      }
      if (op === 'recordings.day') {
        const stamp = Number(params.dateStamp)
        const day = stamp === yesterdayStamp
          ? makeDayResponse([makeTranscriptItem('u-yest', 'sk-yest', '昨天已有正文', startYesterday - 60_000)], `v-${stamp}`)
          : makeDayResponse([], `v-${stamp}`)
        day.dateStamp = stamp
        day.transcript.dateStamp = stamp
        return day
      }
      if (op === 'recordings.import.list') return { items: [], owner: { state: 'available', hasMore: false } }
      if (op === 'recordings.import.history') return { items: [], hasMore: false, offset: 0 }
      if (op === 'recordings.delivery.page') {
        deliveryCalls += 1
        return { items: [...activeCloudItems], offset: 0, hasMore: false }
      }
      if (op === 'recordings.files.storage') return { items: [] }
      return {}
    })

    // Empty day mounts readOnlyMount via watch discovery (two recordings on today).
    await act(async () => {
      root.render(<ArkmeRecordingSurface onOpenRecordingImport={() => {}} recordingRefreshRevision={0} />)
      await vi.advanceTimersByTimeAsync(150)
    })
    expect(host.textContent).toContain('当天暂无录音')
    const importCallsBeforeWatch = mocks.call.mock.calls.filter(([op]) => op === 'recordings.import.list').length
    watchItems = [
      makeWatchItem({ taskKey: 'stay-today', sessionKey: 'sk-stay-today', fileName: '留今天.m4a', startAtMillis: startToday - 60_000 }),
      makeWatchItem({ taskKey: 'proc-move', sessionKey: 'sk-proc-move', fileName: '处理中跨日.m4a', startAtMillis: startToday, status: 'processing', statusDetail: '处理中', pending: true, readable: false }),
    ]
    activeCloudItems = [{
      taskKey: 'proc-move', sessionRef: 'sref-proc-move', ownership: 'self', fileName: '处理中跨日.m4a',
      fileSize: 0, parsedSize: 0, durationMillis: 0, startAtMillis: startToday, endAtMillis: startToday + 60_000,
      progress: 0.3, status: 'processing', statusDetail: '处理中', createdAtMillis: startToday, updatedAtMillis: startToday,
    }]
    await act(async () => {
      recordingRealtimeSignals.wake(ACCOUNT, 'recording_day_changed')
      await vi.advanceTimersByTimeAsync(300)
    })

    // Move the still-processing recording to yesterday (today keeps stay-today so Files stays mounted in readOnlyCurrent),
    // then switch to yesterday and wait >3.5s (past 3s polling timer)!
    watchItems = [watchItems[0]!]
    activeCloudItems = [{ ...activeCloudItems[0]!, startAtMillis: startYesterday, endAtMillis: startYesterday + 60_000 }]
    await act(async () => {
      recordingRealtimeSignals.wake(ACCOUNT, 'recording_day_changed')
      await vi.advanceTimersByTimeAsync(300)
    })
    const day22Btn = [...host.querySelectorAll<HTMLButtonElement>('button')].find(btn => btn.textContent?.startsWith('22'))!
    await act(async () => {
      day22Btn.click()
      await vi.advanceTimersByTimeAsync(200)
    })
    expect(host.querySelector('[data-recording-file-key="proc-move"]')).not.toBeNull()
    const deliveryBeforePoll = deliveryCalls
    await act(async () => { await vi.advanceTimersByTimeAsync(3_500) })

    // 3s timer MUST use read-only recordings.delivery.page and NEVER call recordings.import.list!
    expect(deliveryCalls).toBeGreaterThan(deliveryBeforePoll)
    expect(mocks.call.mock.calls.filter(([op]) => op === 'recordings.import.list')).toHaveLength(importCallsBeforeWatch)
  })

  it('shows honest business status (never "新录音已转写完成") for readable quota_paused and partial recordings in both visible prefix and outside prefix', async () => {
    const start1 = DAY_STAMP + 9 * 3_600_000
    const start2 = DAY_STAMP + 18 * 3_600_000
    const item1 = makeTranscriptItem('u-vis', 'sk-vis', '可见第一段正文', start1)
    let watchItems: RecordingWatchItem[] = [
      makeWatchItem({ taskKey: 'vis-1', sessionKey: 'sk-vis', fileName: '部分暂停.m4a', startAtMillis: start1, status: 'processing', statusDetail: '处理中', pending: true, readable: true, ownerVersion: 1 }),
    ]
    recordingRealtimeSignals.setConnected(ACCOUNT, true)

    mocks.call.mockImplementation(async (op: string, params: Record<string, unknown>) => {
      if (op === 'recordings.calendar') return { days: [] }
      if (op === 'recordings.cache.read' || op === 'recordings.cache.calendar' || op === 'recordings.cache.surface-state') return null
      if (op === 'recordings.summary-model-config') return { options: [] }
      if (op === 'recordings.watch') return { items: [...watchItems], headCount: watchItems.length, nextCursor: '', realtimeInvalidation: true }
      if (op === 'recordings.day') {
        const day = makeDayResponse([item1], 'v-partial', { nextCursor: 'more-pages' })
        const part = params.part as keyof ArkmeRecordingDay | undefined
        return part ? { dateStamp: day.dateStamp, totalDurationMillis: day.totalDurationMillis, [part]: day[part] } : day
      }
      if (op === 'recordings.day.overview') {
        return { viewRef: 'v-partial', items: [{ ...item1, textCount: item1.text.length, textPreview: item1.text }] }
      }
      return {}
    })

    await act(async () => {
      root.render(<ArkmeRecordingSurface onOpenRecordingImport={() => {}} recordingRefreshRevision={0} />)
      await vi.advanceTimersByTimeAsync(150)
    })

    // 1) Visible recording becomes quota_paused (while still readable=true); 2) Outside-prefix recording becomes partial (readable=true).
    watchItems = [
      makeWatchItem({ taskKey: 'vis-1', sessionKey: 'sk-vis', fileName: '部分暂停.m4a', startAtMillis: start1, status: 'paused', statusDetail: '额度不足已暂停', pending: false, readable: true, ownerVersion: 2 }),
      makeWatchItem({ taskKey: 'far-2', sessionKey: 'sk-far', fileName: '傍晚部分失败.m4a', startAtMillis: start2, status: 'partial', statusDetail: '部分完成', pending: false, readable: true, ownerVersion: 2 }),
    ]
    await act(async () => {
      recordingRealtimeSignals.wake(ACCOUNT, 'recording_day_changed')
      await vi.advanceTimersByTimeAsync(300)
    })

    const pausedNotice = host.querySelector('[data-recording-watch-notice="vis-1"]')
    const partialNotice = host.querySelector('[data-recording-watch-notice="far-2"]')
    expect(pausedNotice?.getAttribute('data-recording-watch-notice-kind')).toBe('terminal-attention')
    expect(pausedNotice?.textContent).toContain('额度不足已暂停')
    expect(pausedNotice?.textContent).toContain('查看文件')
    expect(pausedNotice?.textContent).not.toContain('新录音已转写完成')

    expect(partialNotice?.getAttribute('data-recording-watch-notice-kind')).toBe('terminal-attention')
    expect(partialNotice?.textContent).toContain('部分完成')
    expect(partialNotice?.textContent).toContain('查看文件')
    expect(partialNotice?.textContent).toContain('跳至该段')
    expect(partialNotice?.textContent).not.toContain('新录音已转写完成')
  })

  it('refreshes hardware seal delivery facts after returning from hidden tab even when SSE wake arrived while hidden', async () => {
    const startAt = DAY_STAMP + 10 * 3_600_000
    const sealedEnd = startAt + 12 * 60_000
    let visibility: DocumentVisibilityState = 'visible'
    Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => visibility })

    let watchItems: RecordingWatchItem[] = [
      makeWatchItem({
        taskKey: 'seal-hidden-1',
        sessionKey: 'sk-seal-hidden-1',
        fileName: '隐藏期封口.m4a',
        startAtMillis: startAt,
        endAtMillis: startAt + 60_000,
        status: 'uploading',
        statusDetail: '同步中',
        pending: true,
        readable: false,
        ownerVersion: 1,
      }),
    ]
    let sealedDelivery = false
    recordingRealtimeSignals.setConnected(ACCOUNT, true)

    mocks.call.mockImplementation(async (op: string, params: Record<string, unknown>) => {
      if (op === 'recordings.calendar') return { days: [] }
      if (op === 'recordings.cache.read' || op === 'recordings.cache.calendar' || op === 'recordings.cache.surface-state') return null
      if (op === 'recordings.summary-model-config') return { options: [] }
      if (op === 'recordings.watch') return { items: [...watchItems], headCount: watchItems.length, nextCursor: '', realtimeInvalidation: true }
      if (op === 'recordings.day') {
        const day = makeDayResponse([], 'v-seal-hidden')
        const part = params.part as keyof ArkmeRecordingDay | undefined
        return part ? { dateStamp: day.dateStamp, totalDurationMillis: day.totalDurationMillis, [part]: day[part] } : day
      }
      if (op === 'recordings.import.list') return { items: [], owner: { state: 'available', hasMore: false } }
      if (op === 'recordings.import.history') return { items: [], hasMore: false, offset: 0 }
      if (op === 'recordings.delivery.page') {
        return {
          items: [{
            taskKey: 'seal-hidden-1', sessionRef: 'sref-seal-hidden-1', ownership: 'self', fileName: '隐藏期封口.m4a',
            fileSize: 0, parsedSize: 0, durationMillis: 0, startAtMillis: startAt, endAtMillis: sealedDelivery ? sealedEnd : startAt + 60_000,
            progress: null, status: 'uploading', statusDetail: '同步中', createdAtMillis: startAt, updatedAtMillis: startAt,
            delivery: {
              registeredSources: 1, receivedSources: 1, receivedBytes: 1024 * 1024,
              expectedSources: sealedDelivery ? 3 : null, expectedBytes: null,
              endReceived: sealedDelivery, intakeClosed: false, coverage: 'receiving',
              captureStartAt: startAt, captureEndAt: sealedDelivery ? sealedEnd : null,
              displayEndAt: sealedDelivery ? sealedEnd : null, audioDurationMs: 60_000, durationFinal: false,
            },
          }],
          offset: 0,
          hasMore: false,
        }
      }
      if (op === 'recordings.files.storage') return { items: [] }
      return {}
    })

    await act(async () => {
      root.render(<ArkmeRecordingSurface onOpenRecordingImport={() => {}} recordingRefreshRevision={0} />)
      await vi.advanceTimersByTimeAsync(150)
    })
    const filesTab = [...host.querySelectorAll('button')].find(btn => btn.textContent?.includes('音频文件'))!
    await act(async () => { filesTab.click(); await vi.advanceTimersByTimeAsync(150) })
    const initialRowText = host.querySelector('[data-recording-file-key="seal-hidden-1"]')?.textContent ?? ''
    expect(initialRowText).not.toContain('10:12')

    // Hide tab; hardware seal arrives while hidden (SSE wake missed, ownerVersion stays 1, captureEndToken appears!).
    visibility = 'hidden'
    await act(async () => { document.dispatchEvent(new Event('visibilitychange')) })
    sealedDelivery = true
    watchItems = [{
      ...watchItems[0]!,
      endAtMillis: sealedEnd,
      captureEndToken: `${sealedEnd}:stopped`,
    }]
    await act(async () => { recordingRealtimeSignals.wake(ACCOUNT, 'recording_day_changed') })

    // Return visible -> resume probe updates captureEndToken & delivery wake -> refreshes active delivery to show sealed 10:12 end time!
    visibility = 'visible'
    await act(async () => {
      document.dispatchEvent(new Event('visibilitychange'))
      await vi.advanceTimersByTimeAsync(350)
    })
    const updatedRowText = host.querySelector('[data-recording-file-key="seal-hidden-1"]')?.textContent ?? ''
    expect(updatedRowText).toContain('10:12')
  })

  it('advances completed history reconciliation cursor beyond offset 200 to hydrate the 201st+ delayed recording', async () => {
    const startAt = DAY_STAMP + 11 * 3_600_000
    let watchItems: RecordingWatchItem[] = [
      makeWatchItem({
        taskKey: 'deep-201',
        sessionKey: 'sk-deep-201',
        fileName: '老创建延迟完成.m4a',
        startAtMillis: startAt,
        endAtMillis: startAt + 185_000,
        durationMillis: 185_000,
        status: 'processing',
        statusDetail: '处理中',
        pending: true,
        readable: false,
        ownerVersion: 1,
      }),
    ]
    const newerHistory: PublicRecordingImportHistoryItem[] = Array.from({ length: 205 }, (_, idx) => ({
      taskKey: `other-day-${idx}`,
      sessionRef: `sref-other-${idx}`,
      ownership: 'self' as const,
      fileName: `旧日-${idx}.m4a`,
      fileSize: 1024,
      parsedSize: 1024,
      durationMillis: 10_000,
      startAtMillis: DAY_STAMP - 5 * 86_400_000 + idx * 1000,
      endAtMillis: DAY_STAMP - 5 * 86_400_000 + idx * 1000 + 10_000,
      progress: null,
      status: 'completed' as const,
      statusDetail: '已完成',
      createdAtMillis: DAY_STAMP + 1_000_000 - idx,
      updatedAtMillis: DAY_STAMP + 1_000_000 - idx,
    }))
    let includeDeep201 = false
    const historyOffsets: number[] = []
    recordingRealtimeSignals.setConnected(ACCOUNT, true)

    mocks.call.mockImplementation(async (op: string, params: Record<string, unknown>) => {
      if (op === 'recordings.calendar') return { days: [] }
      if (op === 'recordings.cache.read' || op === 'recordings.cache.calendar' || op === 'recordings.cache.surface-state') return null
      if (op === 'recordings.summary-model-config') return { options: [] }
      if (op === 'recordings.watch') return { items: [...watchItems], headCount: watchItems.length, nextCursor: '', realtimeInvalidation: true }
      if (op === 'recordings.day') {
        const day = makeDayResponse([], 'v-deep-201')
        const part = params.part as keyof ArkmeRecordingDay | undefined
        return part ? { dateStamp: day.dateStamp, totalDurationMillis: day.totalDurationMillis, [part]: day[part] } : day
      }
      if (op === 'recordings.import.list') return { items: [], owner: { state: 'available', hasMore: false } }
      if (op === 'recordings.delivery.page') return { items: [], offset: 0, hasMore: false }
      if (op === 'recordings.import.history') {
        const offset = Number(params.offset ?? 0)
        const limit = Number(params.limit ?? 50)
        historyOffsets.push(offset)
        const all = includeDeep201
          ? [
              ...newerHistory,
              {
                taskKey: 'deep-201',
                sessionRef: 'sref-deep-201',
                ownership: 'self' as const,
                fileName: '老创建延迟完成.m4a',
                fileSize: 3 * 1024 * 1024,
                parsedSize: 3 * 1024 * 1024,
                durationMillis: 185_000,
                startAtMillis: startAt,
                endAtMillis: startAt + 185_000,
                progress: null,
                status: 'completed' as const,
                statusDetail: '已完成',
                createdAtMillis: startAt,
                updatedAtMillis: startAt + 185_000,
                delivery: {
                  registeredSources: 1, receivedSources: 1, receivedBytes: 3 * 1024 * 1024,
                  expectedSources: 1, expectedBytes: 3 * 1024 * 1024, endReceived: true, intakeClosed: true,
                  coverage: 'complete' as const, captureStartAt: startAt, captureEndAt: startAt + 185_000,
                  displayEndAt: startAt + 185_000, audioDurationMs: 185_000, durationFinal: true,
                },
              },
            ]
          : newerHistory
        const slice = all.slice(offset, offset + limit)
        return { items: slice, offset, nextOffset: offset + slice.length, hasMore: offset + slice.length < all.length }
      }
      if (op === 'recordings.files.storage') return { items: [] }
      return {}
    })

    await act(async () => {
      root.render(<ArkmeRecordingSurface onOpenRecordingImport={() => {}} recordingRefreshRevision={0} />)
      await vi.advanceTimersByTimeAsync(150)
    })
    const filesTab = [...host.querySelectorAll('button')].find(btn => btn.textContent?.includes('音频文件'))!
    await act(async () => { filesTab.click(); await vi.advanceTimersByTimeAsync(300) })

    // Now deep-201 finishes and sits at index 205 (past offset 200)!
    historyOffsets.length = 0
    includeDeep201 = true
    watchItems = [
      makeWatchItem({
        taskKey: 'deep-201',
        sessionKey: 'sk-deep-201',
        fileName: '老创建延迟完成.m4a',
        startAtMillis: startAt,
        endAtMillis: startAt + 185_000,
        durationMillis: 185_000,
        status: 'completed',
        statusDetail: '已完成',
        pending: false,
        readable: true,
        ownerVersion: 2,
      }),
    ]
    await act(async () => {
      recordingRealtimeSignals.wake(ACCOUNT, 'recording_day_changed')
      await vi.advanceTimersByTimeAsync(350)
    })
    // Advance past the 400ms deep-reconcile step so chunk 2 starts at offset=200 and finds deep-201!
    await act(async () => { await vi.advanceTimersByTimeAsync(600) })
    expect(historyOffsets).toContain(200)
    const deepRow = host.querySelector('[data-recording-file-key="deep-201"]')
    expect(deepRow?.textContent).toContain('3分5秒')
    expect(deepRow?.textContent).toContain('3.00 MB')
  })

  it('discovers a brand-new cross-midnight hardware capture on an already-open Files tab via read-only delivery wake even when today query omits it', async () => {
    const yesterdayStart = DAY_STAMP - 10 * 60_000
    const todaySealEnd = DAY_STAMP + 15 * 60_000
    let activeCloudItems: PublicRecordingImportHistoryItem[] = []
    const todayWatchItem = makeWatchItem({ taskKey: 'today-existing', sessionKey: 'sk-today-existing', fileName: '今天已有.m4a', startAtMillis: DAY_STAMP + 9 * 3_600_000 })
    recordingRealtimeSignals.setConnected(ACCOUNT, true)

    mocks.call.mockImplementation(async (op: string, params: Record<string, unknown>) => {
      if (op === 'recordings.calendar') return { days: [] }
      if (op === 'recordings.cache.read' || op === 'recordings.cache.calendar' || op === 'recordings.cache.surface-state') return null
      if (op === 'recordings.summary-model-config') return { options: [] }
      if (op === 'recordings.watch') {
        // Simulate Audio `/recordings/query`: omits cross-midnight capture whose confirmed media ended yesterday.
        return { items: [todayWatchItem], headCount: 1, nextCursor: '', realtimeInvalidation: true }
      }
      if (op === 'recordings.day') {
        const day = makeDayResponse([makeTranscriptItem('u-t', 'sk-today-existing', '今天句')], 'v-cross-disc')
        const part = params.part as keyof ArkmeRecordingDay | undefined
        return part ? { dateStamp: day.dateStamp, totalDurationMillis: day.totalDurationMillis, [part]: day[part] } : day
      }
      if (op === 'recordings.import.list') return { items: [], owner: { state: 'available', hasMore: false } }
      if (op === 'recordings.import.history') return { items: [], hasMore: false, offset: 0 }
      if (op === 'recordings.delivery.page') return { items: [...activeCloudItems], offset: 0, hasMore: false }
      if (op === 'recordings.files.storage') return { items: [] }
      return {}
    })

    await act(async () => {
      root.render(<ArkmeRecordingSurface onOpenRecordingImport={() => {}} recordingRefreshRevision={0} />)
      await vi.advanceTimersByTimeAsync(150)
    })
    const filesTab = [...host.querySelectorAll('button')].find(btn => btn.textContent?.includes('音频文件'))!
    await act(async () => { filesTab.click(); await vi.advanceTimersByTimeAsync(150) })
    expect(host.querySelector('[data-recording-file-key="cross-new-1"]')).toBeNull()
    const importListBefore = mocks.call.mock.calls.filter(([op]) => op === 'recordings.import.list').length

    // Brand-new cross-midnight hardware capture uploaded & sealed after Files tab is already open!
    activeCloudItems = [{
      taskKey: 'cross-new-1', sessionRef: 'sref-cross-new-1', ownership: 'self', fileName: '跨午夜补传.m4a',
      fileSize: 1024 * 1024, parsedSize: 1024 * 1024, durationMillis: 0,
      startAtMillis: yesterdayStart, endAtMillis: yesterdayStart + 5 * 60_000,
      progress: null, status: 'uploading', statusDetail: '同步中', createdAtMillis: yesterdayStart, updatedAtMillis: todaySealEnd,
      delivery: {
        registeredSources: 1, receivedSources: 1, receivedBytes: 1024 * 1024,
        expectedSources: 2, expectedBytes: null, endReceived: true, intakeClosed: false, coverage: 'receiving',
        captureStartAt: yesterdayStart, captureEndAt: todaySealEnd, displayEndAt: todaySealEnd,
        audioDurationMs: 300_000, durationFinal: false,
      },
    }]
    await act(async () => {
      recordingRealtimeSignals.wake(ACCOUNT, 'recording_day_changed')
      await vi.advanceTimersByTimeAsync(350)
    })
    expect(host.querySelector('[data-recording-file-key="cross-new-1"]')).not.toBeNull()
    expect(mocks.call.mock.calls.filter(([op]) => op === 'recordings.import.list')).toHaveLength(importListBefore)
  })

  it('evicts stale receiving current row when recording aggregates directly to partial or failed in completed history, showing final duration & size', async () => {
    const startAt = DAY_STAMP + 10 * 3_600_000
    let watchItems: RecordingWatchItem[] = [
      makeWatchItem({
        taskKey: 'agg-partial-1', sessionKey: 'sk-agg-partial-1', fileName: '部分完成聚合.m4a',
        startAtMillis: startAt, endAtMillis: startAt + 30_000, durationMillis: 0,
        status: 'uploading', statusDetail: '同步中', pending: true, readable: false, ownerVersion: 1,
      }),
    ]
    let historyItems: PublicRecordingImportHistoryItem[] = []
    recordingRealtimeSignals.setConnected(ACCOUNT, true)

    mocks.call.mockImplementation(async (op: string, params: Record<string, unknown>) => {
      if (op === 'recordings.calendar') return { days: [] }
      if (op === 'recordings.cache.read' || op === 'recordings.cache.calendar' || op === 'recordings.cache.surface-state') return null
      if (op === 'recordings.summary-model-config') return { options: [] }
      if (op === 'recordings.watch') return { items: [...watchItems], headCount: watchItems.length, nextCursor: '', realtimeInvalidation: true }
      if (op === 'recordings.day') {
        const day = makeDayResponse([], 'v-agg-partial')
        const part = params.part as keyof ArkmeRecordingDay | undefined
        return part ? { dateStamp: day.dateStamp, totalDurationMillis: day.totalDurationMillis, [part]: day[part] } : day
      }
      if (op === 'recordings.import.list') return { items: [], owner: { state: 'available', hasMore: false } }
      if (op === 'recordings.delivery.page') {
        return {
          items: [{
            taskKey: 'agg-partial-1', sessionRef: 'sref-agg-partial-1', ownership: 'self', fileName: '部分完成聚合.m4a',
            fileSize: 0, parsedSize: 0, durationMillis: 0, startAtMillis: startAt, endAtMillis: startAt + 30_000,
            progress: null, status: 'uploading', statusDetail: '同步中', createdAtMillis: startAt, updatedAtMillis: startAt,
            delivery: {
              registeredSources: 1, receivedSources: 1, receivedBytes: 512 * 1024,
              expectedSources: null, expectedBytes: null, endReceived: false, intakeClosed: false, coverage: 'receiving',
              captureStartAt: startAt, captureEndAt: null, displayEndAt: null, audioDurationMs: null, durationFinal: false,
            },
          }],
          offset: 0,
          hasMore: false,
        }
      }
      if (op === 'recordings.import.history') return { items: [...historyItems], offset: 0, hasMore: false }
      if (op === 'recordings.files.storage') return { items: [] }
      return {}
    })

    await act(async () => {
      root.render(<ArkmeRecordingSurface onOpenRecordingImport={() => {}} recordingRefreshRevision={0} />)
      await vi.advanceTimersByTimeAsync(150)
    })
    const filesTab = [...host.querySelectorAll('button')].find(btn => btn.textContent?.includes('音频文件'))!
    await act(async () => { filesTab.click(); await vi.advanceTimersByTimeAsync(150) })
    expect(host.querySelector('[data-recording-file-key="agg-partial-1"]')?.textContent).toContain('—')

    // Transitions directly from receiving -> aggregated partial in completed history with final delivery!
    historyItems = [{
      taskKey: 'agg-partial-1', sessionRef: 'sref-agg-partial-1', ownership: 'self', fileName: '部分完成聚合.m4a',
      fileSize: 2 * 1024 * 1024, parsedSize: 2 * 1024 * 1024, durationMillis: 90_000,
      startAtMillis: startAt, endAtMillis: startAt + 90_000, progress: null, status: 'partial', statusDetail: '部分完成',
      createdAtMillis: startAt, updatedAtMillis: startAt + 90_000,
      delivery: {
        registeredSources: 2, receivedSources: 2, receivedBytes: 2 * 1024 * 1024,
        expectedSources: 2, expectedBytes: 2 * 1024 * 1024, endReceived: true, intakeClosed: true, coverage: 'complete',
        captureStartAt: startAt, captureEndAt: startAt + 90_000, displayEndAt: startAt + 90_000,
        audioDurationMs: 90_000, durationFinal: true,
      },
    }]
    watchItems = [
      makeWatchItem({
        taskKey: 'agg-partial-1', sessionKey: 'sk-agg-partial-1', fileName: '部分完成聚合.m4a',
        startAtMillis: startAt, endAtMillis: startAt + 90_000, durationMillis: 90_000,
        status: 'partial', statusDetail: '部分完成', pending: false, readable: true, ownerVersion: 2,
      }),
    ]
    await act(async () => {
      recordingRealtimeSignals.wake(ACCOUNT, 'recording_day_changed')
      await vi.advanceTimersByTimeAsync(350)
    })
    const rowText = host.querySelector('[data-recording-file-key="agg-partial-1"]')?.textContent ?? ''
    expect(rowText).toContain('1分30秒')
    expect(rowText).toContain('2.00 MB')
  })

  it('self-heals transcript display after >30s recordings.day outage exhausts fast retries without any new SSE or visibility change', async () => {
    const startAt = DAY_STAMP + 11 * 3_600_000
    let watchItems: RecordingWatchItem[] = [
      makeWatchItem({ taskKey: 'rec-outage', sessionKey: 'sk-outage', fileName: '故障恢复.m4a', startAtMillis: startAt, status: 'processing', pending: true, readable: false, ownerVersion: 1 }),
    ]
    let failTranscriptReads = 0
    let transcriptReadAttempts = 0
    let transcriptReady = false
    recordingRealtimeSignals.setConnected(ACCOUNT, true)

    mocks.call.mockImplementation(async (op: string, params: Record<string, unknown>) => {
      if (op === 'recordings.calendar') return { days: [] }
      if (op === 'recordings.cache.read' || op === 'recordings.cache.calendar' || op === 'recordings.cache.surface-state') return null
      if (op === 'recordings.summary-model-config') return { options: [] }
      if (op === 'recordings.watch') return { items: [...watchItems], headCount: watchItems.length, nextCursor: '', realtimeInvalidation: true }
      if (op === 'recordings.day') {
        if (params.part === 'transcript' && transcriptReady) {
          transcriptReadAttempts += 1
          if (failTranscriptReads > 0) {
            failTranscriptReads -= 1
            throw new Error('503 backend unavailable')
          }
        }
        const day = transcriptReady
          ? makeDayResponse([makeTranscriptItem('u-outage', 'sk-outage', '故障恢复后的最终正文', 11 * 3_600_000)], 'v-outage-2')
          : makeDayResponse([], 'v-outage-1')
        const part = params.part as keyof ArkmeRecordingDay | undefined
        return part ? { dateStamp: day.dateStamp, totalDurationMillis: day.totalDurationMillis, [part]: day[part] } : day
      }
      if (op === 'recordings.day.overview') return { viewRef: transcriptReady ? 'v-outage-2' : 'v-outage-1', items: [] }
      return {}
    })

    await act(async () => {
      root.render(<ArkmeRecordingSurface onOpenRecordingImport={() => {}} recordingRefreshRevision={0} />)
      await vi.advanceTimersByTimeAsync(150)
    })

    // Recording completes, but recordings.day fails 5 times in a row (exhausting all 4 fast retries ~22.5s)!
    transcriptReady = true
    failTranscriptReads = 5
    watchItems = [
      makeWatchItem({ taskKey: 'rec-outage', sessionKey: 'sk-outage', fileName: '故障恢复.m4a', startAtMillis: startAt, status: 'completed', pending: false, readable: true, ownerVersion: 2 }),
    ]
    // Wake watch first so React flushes bodyRevision=1 and kicks off syncTranscript attempt #1.
    await act(async () => {
      recordingRealtimeSignals.wake(ACCOUNT, 'recording_day_changed')
      await vi.advanceTimersByTimeAsync(300)
    })
    // Advance 25s to exhaust all 4 fast retries (1.5s + 3s + 6s + 12s = 22.5s -> 5 total failed attempts).
    await act(async () => {
      await vi.advanceTimersByTimeAsync(25_000)
    })
    expect(transcriptReadAttempts).toBe(5)
    expect(host.textContent).not.toContain('故障恢复后的最终正文')

    // Page stays visible & online with ZERO new SSE events -> 60s low-frequency recovery timer self-heals!
    await act(async () => { await vi.advanceTimersByTimeAsync(65_000) })
    expect(transcriptReadAttempts).toBe(6)
    expect(host.textContent).toContain('故障恢复后的最终正文')
  })

  it('reaches both a 201st+ aggregated failed recording (after active miss) and a 2001st+ delayed completed recording via unbounded deep cursor', async () => {
    const startFail = DAY_STAMP + 12 * 3_600_000
    const startDeep = DAY_STAMP + 13 * 3_600_000
    let watchItems: RecordingWatchItem[] = [
      makeWatchItem({ taskKey: 'fail-205', sessionKey: 'sk-fail-205', fileName: '第205条失败.m4a', startAtMillis: startFail, status: 'processing', pending: true, readable: false, ownerVersion: 1 }),
      makeWatchItem({ taskKey: 'done-2005', sessionKey: 'sk-done-2005', fileName: '第2005条完成.m4a', startAtMillis: startDeep, status: 'processing', pending: true, readable: false, ownerVersion: 1 }),
    ]
    const totalFillers = 2_010
    let settledInHistory = false
    const makeFiller = (idx: number): PublicRecordingImportHistoryItem => ({
      taskKey: `filler-${idx}`, sessionRef: `sref-filler-${idx}`, ownership: 'self', fileName: `f-${idx}.m4a`,
      fileSize: 1024, parsedSize: 1024, durationMillis: 10_000,
      startAtMillis: DAY_STAMP - 10 * 86_400_000 + idx * 1000,
      endAtMillis: DAY_STAMP - 10 * 86_400_000 + idx * 1000 + 10_000,
      progress: null, status: 'completed', statusDetail: '已完成',
      createdAtMillis: DAY_STAMP + 5_000_000 - idx, updatedAtMillis: DAY_STAMP + 5_000_000 - idx,
    })
    const fail205Item: PublicRecordingImportHistoryItem = {
      taskKey: 'fail-205', sessionRef: 'sref-fail-205', ownership: 'self', fileName: '第205条失败.m4a',
      fileSize: 1024 * 1024, parsedSize: 1024 * 1024, durationMillis: 75_000,
      startAtMillis: startFail, endAtMillis: startFail + 75_000, progress: null, status: 'failed', statusDetail: '处理失败',
      createdAtMillis: startFail, updatedAtMillis: startFail + 75_000,
      delivery: {
        registeredSources: 1, receivedSources: 1, receivedBytes: 1024 * 1024,
        expectedSources: 1, expectedBytes: 1024 * 1024, endReceived: true, intakeClosed: true, coverage: 'complete',
        captureStartAt: startFail, captureEndAt: startFail + 75_000, displayEndAt: startFail + 75_000,
        audioDurationMs: 75_000, durationFinal: true,
      },
    }
    const done2005Item: PublicRecordingImportHistoryItem = {
      taskKey: 'done-2005', sessionRef: 'sref-done-2005', ownership: 'self', fileName: '第2005条完成.m4a',
      fileSize: 4 * 1024 * 1024, parsedSize: 4 * 1024 * 1024, durationMillis: 245_000,
      startAtMillis: startDeep, endAtMillis: startDeep + 245_000, progress: null, status: 'completed', statusDetail: '已完成',
      createdAtMillis: startDeep, updatedAtMillis: startDeep + 245_000,
      delivery: {
        registeredSources: 1, receivedSources: 1, receivedBytes: 4 * 1024 * 1024,
        expectedSources: 1, expectedBytes: 4 * 1024 * 1024, endReceived: true, intakeClosed: true, coverage: 'complete',
        captureStartAt: startDeep, captureEndAt: startDeep + 245_000, displayEndAt: startDeep + 245_000,
        audioDurationMs: 245_000, durationFinal: true,
      },
    }
    recordingRealtimeSignals.setConnected(ACCOUNT, true)

    mocks.call.mockImplementation(async (op: string, params: Record<string, unknown>) => {
      if (op === 'recordings.calendar') return { days: [] }
      if (op === 'recordings.cache.read' || op === 'recordings.cache.calendar' || op === 'recordings.cache.surface-state') return null
      if (op === 'recordings.summary-model-config') return { options: [] }
      if (op === 'recordings.watch') return { items: [...watchItems], headCount: watchItems.length, nextCursor: '', realtimeInvalidation: true }
      if (op === 'recordings.day') {
        const day = makeDayResponse([], 'v-deep-2005')
        const part = params.part as keyof ArkmeRecordingDay | undefined
        return part ? { dateStamp: day.dateStamp, totalDurationMillis: day.totalDurationMillis, [part]: day[part] } : day
      }
      if (op === 'recordings.import.list') return { items: [], owner: { state: 'available', hasMore: false } }
      if (op === 'recordings.delivery.page') return { items: [], offset: 0, hasMore: false }
      if (op === 'recordings.import.history') {
        const offset = Number(params.offset ?? 0)
        const limit = Number(params.limit ?? 50)
        if (!settledInHistory) {
          // Initial load completes cleanly with empty history so watch reconciliation drives deep scan.
          return { items: [], offset: 0, hasMore: false }
        }
        const items: PublicRecordingImportHistoryItem[] = []
        for (let idx = offset; idx < Math.min(offset + limit, totalFillers); idx += 1) {
          if (idx === 205) items.push(fail205Item)
          else if (idx === 2005) items.push(done2005Item)
          else items.push(makeFiller(idx))
        }
        return { items, offset, nextOffset: offset + items.length, hasMore: offset + items.length < totalFillers }
      }
      if (op === 'recordings.files.storage') return { items: [] }
      return {}
    })

    await act(async () => {
      root.render(<ArkmeRecordingSurface onOpenRecordingImport={() => {}} recordingRefreshRevision={0} />)
      await vi.advanceTimersByTimeAsync(150)
    })
    const filesTab = [...host.querySelectorAll('button')].find(btn => btn.textContent?.includes('音频文件'))!
    await act(async () => { filesTab.click(); await vi.advanceTimersByTimeAsync(150) })

    // Both settle into deep completed history (index 205 failed, index 2005 completed); active returns empty!
    settledInHistory = true
    watchItems = [
      makeWatchItem({ taskKey: 'fail-205', sessionKey: 'sk-fail-205', fileName: '第205条失败.m4a', startAtMillis: startFail, status: 'failed', statusDetail: '处理失败', pending: false, readable: false, ownerVersion: 2 }),
      makeWatchItem({ taskKey: 'done-2005', sessionKey: 'sk-done-2005', fileName: '第2005条完成.m4a', startAtMillis: startDeep, status: 'completed', statusDetail: '已完成', pending: false, readable: true, ownerVersion: 2 }),
    ]
    await act(async () => {
      recordingRealtimeSignals.wake(ACCOUNT, 'recording_day_changed')
      await vi.advanceTimersByTimeAsync(300)
    })
    // Advance bounded 400ms deep-cursor chunks past offset 200 (hits fail-205) and past offset 2000 (hits done-2005)!
    for (let step = 0; step < 12; step += 1) {
      await act(async () => { await vi.advanceTimersByTimeAsync(500) })
    }
    expect(host.querySelector('[data-recording-file-key="fail-205"]')?.textContent).toContain('1分15秒')
    expect(host.querySelector('[data-recording-file-key="done-2005"]')?.textContent).toContain('4分5秒')
    expect(host.querySelector('[data-recording-file-key="done-2005"]')?.textContent).toContain('4.00 MB')
  })

  it('publishes authoritative all-failed transcript (state=error with viewRef) instead of retaining deleted or processing transcript', async () => {
    const startA = DAY_STAMP + 9 * 3_600_000
    const startB = DAY_STAMP + 10 * 3_600_000
    let watchItems: RecordingWatchItem[] = [
      makeWatchItem({ taskKey: 'rec-a', sessionKey: 'sk-a', fileName: '录音A.m4a', startAtMillis: startA, status: 'completed', pending: false, readable: true, ownerVersion: 1 }),
      makeWatchItem({ taskKey: 'rec-b', sessionKey: 'sk-b', fileName: '录音B.m4a', startAtMillis: startB, status: 'failed', statusDetail: '处理失败', pending: false, readable: false, ownerVersion: 1 }),
    ]
    let allFailedNow = false
    recordingRealtimeSignals.setConnected(ACCOUNT, true)

    mocks.call.mockImplementation(async (op: string, params: Record<string, unknown>) => {
      if (op === 'recordings.calendar') return { days: [] }
      if (op === 'recordings.cache.read' || op === 'recordings.cache.calendar' || op === 'recordings.cache.surface-state') return null
      if (op === 'recordings.summary-model-config') return { options: [] }
      if (op === 'recordings.watch') return { items: [...watchItems], headCount: watchItems.length, nextCursor: '', realtimeInvalidation: true }
      if (op === 'recordings.day') {
        const day = allFailedNow
          ? {
              ...makeDayResponse([], 'v-all-failed'),
              transcript: {
                ...makeDayResponse([], 'v-all-failed').transcript,
                state: 'error' as const,
                identityCoverage: 'complete' as const,
                message: '转写失败，请稍后重试',
              },
            }
          : makeDayResponse([makeTranscriptItem('u-a', 'sk-a', '录音A原有正文', 9 * 3_600_000)], 'v-has-a')
        const part = params.part as keyof ArkmeRecordingDay | undefined
        return part ? { dateStamp: day.dateStamp, totalDurationMillis: day.totalDurationMillis, [part]: day[part] } : day
      }
      if (op === 'recordings.day.overview') return { viewRef: allFailedNow ? 'v-all-failed' : 'v-has-a', items: [] }
      return {}
    })

    await act(async () => {
      root.render(<ArkmeRecordingSurface onOpenRecordingImport={() => {}} recordingRefreshRevision={0} />)
      await vi.advanceTimersByTimeAsync(150)
    })
    expect(host.textContent).toContain('录音A原有正文')

    // Phone deletes A -> only failed B remains -> backend returns authoritative state='error' with non-empty viewRef!
    allFailedNow = true
    watchItems = [watchItems[1]!]
    await act(async () => {
      recordingRealtimeSignals.wake(ACCOUNT, 'recording_day_changed')
      await vi.advanceTimersByTimeAsync(350)
    })
    expect(host.textContent).not.toContain('录音A原有正文')
    expect(host.textContent).toContain('转写失败，请稍后重试')
  })

  it('recovers uncached cold-start dayError via 60s low-frequency timer after 3 rapid SSE retries are exhausted', async () => {
    let dayAvailable = false
    recordingRealtimeSignals.setConnected(ACCOUNT, true)

    mocks.call.mockImplementation(async (op: string, params: Record<string, unknown>) => {
      if (op === 'recordings.calendar') return { days: [] }
      if (op === 'recordings.cache.read' || op === 'recordings.cache.calendar' || op === 'recordings.cache.surface-state') return null
      if (op === 'recordings.summary-model-config') return { options: [] }
      if (op === 'recordings.watch') return { items: [], headCount: 0, nextCursor: '', realtimeInvalidation: true }
      if (op === 'recordings.day') {
        if (!dayAvailable) throw new Error('转写服务暂时不可用')
        const day = makeDayResponse([makeTranscriptItem('u-cold', 'sk-cold', '冷启动恢复正文', 8 * 3_600_000)], 'v-cold-ok')
        const part = params.part as keyof ArkmeRecordingDay | undefined
        return part ? { dateStamp: day.dateStamp, totalDurationMillis: day.totalDurationMillis, [part]: day[part] } : day
      }
      if (op === 'recordings.day.overview') return { viewRef: 'v-cold-ok', items: [] }
      return {}
    })

    await act(async () => {
      root.render(<ArkmeRecordingSurface onOpenRecordingImport={() => {}} recordingRefreshRevision={0} />)
      await vi.advanceTimersByTimeAsync(200)
    })
    // Exhaust all 3 rapid SSE recovery retries while service is down.
    for (let i = 0; i < 4; i += 1) {
      await act(async () => {
        recordingRealtimeSignals.wake(ACCOUNT, 'recording_day_changed')
        await vi.advanceTimersByTimeAsync(300)
      })
    }
    expect(host.textContent).not.toContain('冷启动恢复正文')

    // Service recovers while page remains online & visible with 0 new SSE events -> 60s recovery loads transcript!
    dayAvailable = true
    await act(async () => { await vi.advanceTimersByTimeAsync(62_000) })
    expect(host.textContent).toContain('冷启动恢复正文')
  })

  it('exits cleanEmptyDay immediately when the very first recording touching today is a cross-midnight hardware capture (zero import.list calls)', async () => {
    const dayScopeKey = `${ACCOUNT}:${DAY_STAMP}:null`
    recordingDayCache.setDay(dayScopeKey, ACCOUNT, makeDayResponse([], 'v-empty-cross'))
    recordingDayCache.setView(dayScopeKey, ACCOUNT, { tab: 'files', summaryVersionId: '', timelineVersionId: '' })
    const yesterdayStart = DAY_STAMP - 10 * 60_000
    const todaySealEnd = DAY_STAMP + 15 * 60_000
    let activeCloudItems: PublicRecordingImportHistoryItem[] = []
    recordingRealtimeSignals.setConnected(ACCOUNT, true)

    mocks.call.mockImplementation(async (op: string, params: Record<string, unknown>) => {
      if (op === 'recordings.calendar') return { days: [] }
      if (op === 'recordings.cache.read' || op === 'recordings.cache.calendar' || op === 'recordings.cache.surface-state') return null
      if (op === 'recordings.summary-model-config') return { options: [] }
      if (op === 'recordings.watch') {
        const pendingRefs = (params.pendingSessionRefs as string[] | undefined) ?? []
        const extra = pendingRefs.includes('sref-first-cross-1') && activeCloudItems.length > 0
          ? [makeWatchItem({
              taskKey: 'first-cross-1', sessionKey: 'sk-first-cross-1', sessionRef: 'sref-first-cross-1',
              fileName: '首条跨午夜.m4a', startAtMillis: yesterdayStart, endAtMillis: todaySealEnd,
              status: 'uploading', statusDetail: '同步中', pending: true, readable: false,
            })]
          : []
        return { items: extra, headCount: 0, nextCursor: '', realtimeInvalidation: true }
      }
      if (op === 'recordings.day') return makeDayResponse([], 'v-empty-cross')
      if (op === 'recordings.import.list') return { items: [], owner: { state: 'available', hasMore: false } }
      if (op === 'recordings.import.history') return { items: [], offset: 0, hasMore: false }
      if (op === 'recordings.delivery.page') return { items: [...activeCloudItems], offset: 0, hasMore: false }
      if (op === 'recordings.files.storage') return { items: [] }
      return {}
    })

    await act(async () => {
      root.render(<ArkmeRecordingSurface onOpenRecordingImport={() => {}} recordingRefreshRevision={0} />)
      await vi.advanceTimersByTimeAsync(150)
    })
    expect(host.textContent).toContain('当天暂无录音')
    const importListBefore = mocks.call.mock.calls.filter(([op]) => op === 'recordings.import.list').length

    // First-ever cross-midnight capture arrives: `/recordings/query` still returns [], delivery has displayEndAt=00:15 today!
    activeCloudItems = [{
      taskKey: 'first-cross-1', sessionRef: 'sref-first-cross-1', ownership: 'self', fileName: '首条跨午夜.m4a',
      fileSize: 1024 * 1024, parsedSize: 1024 * 1024, durationMillis: 0,
      startAtMillis: yesterdayStart, endAtMillis: yesterdayStart + 5 * 60_000,
      progress: null, status: 'uploading', statusDetail: '同步中', createdAtMillis: yesterdayStart, updatedAtMillis: todaySealEnd,
      delivery: {
        registeredSources: 1, receivedSources: 1, receivedBytes: 1024 * 1024,
        expectedSources: 2, expectedBytes: null, endReceived: true, intakeClosed: false, coverage: 'receiving',
        captureStartAt: yesterdayStart, captureEndAt: todaySealEnd, displayEndAt: todaySealEnd,
        audioDurationMs: 300_000, durationFinal: false,
      },
    }]
    await act(async () => {
      recordingRealtimeSignals.wake(ACCOUNT, 'recording_day_changed')
      await vi.advanceTimersByTimeAsync(350)
    })
    expect(host.textContent).not.toContain('当天暂无录音')
    expect(host.querySelector('[data-recording-file-key="first-cross-1"]')).not.toBeNull()
    expect(mocks.call.mock.calls.filter(([op]) => op === 'recordings.import.list')).toHaveLength(importListBefore)
  })

  it('recovers cross-midnight discovery across in-flight re-entry and transient failure, and self-heals terminal delivery after 60s outage', async () => {
    const yesterdayStart = DAY_STAMP - 10 * 60_000
    const todaySealEnd = DAY_STAMP + 15 * 60_000
    const startTerm = DAY_STAMP + 11 * 3_600_000
    let watchItems: RecordingWatchItem[] = [
      makeWatchItem({ taskKey: 'term-outage', sessionKey: 'sk-term-outage', fileName: '交付恢复.m4a', startAtMillis: startTerm, status: 'processing', pending: true, readable: false, ownerVersion: 1 }),
    ]
    let failHistoryCount = 0
    let failDeliveryDiscoveryOnce = false
    let resolveInFlightDelivery: ((value: unknown) => void) | undefined
    let activeCloudItems: PublicRecordingImportHistoryItem[] = []
    let historyItems: PublicRecordingImportHistoryItem[] = []
    recordingRealtimeSignals.setConnected(ACCOUNT, true)

    mocks.call.mockImplementation(async (op: string, params: Record<string, unknown>) => {
      if (op === 'recordings.calendar') return { days: [] }
      if (op === 'recordings.cache.read' || op === 'recordings.cache.calendar' || op === 'recordings.cache.surface-state') return null
      if (op === 'recordings.summary-model-config') return { options: [] }
      if (op === 'recordings.watch') return { items: [...watchItems], headCount: watchItems.length, nextCursor: '', realtimeInvalidation: true }
      if (op === 'recordings.day') {
        const day = makeDayResponse([], 'v-deliv-heal')
        const part = params.part as keyof ArkmeRecordingDay | undefined
        return part ? { dateStamp: day.dateStamp, totalDurationMillis: day.totalDurationMillis, [part]: day[part] } : day
      }
      if (op === 'recordings.import.list') return { items: [], owner: { state: 'available', hasMore: false } }
      if (op === 'recordings.delivery.page') {
        if (resolveInFlightDelivery === undefined && activeCloudItems.length === 0 && watchItems[0]?.status === 'completed') {
          return await new Promise(resolve => { resolveInFlightDelivery = resolve })
        }
        if (failDeliveryDiscoveryOnce) {
          failDeliveryDiscoveryOnce = false
          throw new Error('503 active delivery transient error')
        }
        return { items: [...activeCloudItems], offset: 0, hasMore: false }
      }
      if (op === 'recordings.import.history') {
        if (failHistoryCount > 0) {
          failHistoryCount -= 1
          throw new Error('503 history unavailable')
        }
        return { items: [...historyItems], offset: 0, hasMore: false }
      }
      if (op === 'recordings.files.storage') return { items: [] }
      return {}
    })

    await act(async () => {
      root.render(<ArkmeRecordingSurface onOpenRecordingImport={() => {}} recordingRefreshRevision={0} />)
      await vi.advanceTimersByTimeAsync(150)
    })
    const filesTab = [...host.querySelectorAll('button')].find(btn => btn.textContent?.includes('音频文件'))!
    await act(async () => { filesTab.click(); await vi.advanceTimersByTimeAsync(150) })

    // 1) term-outage completes while history fails 5 times (exhausting all 4 fast retries: 2s+4s+8s+16s = 30s).
    //    Simultaneously, wake #1 holds delivery discovery in flight while wake #2 arrives with a new cross-midnight seal!
    failHistoryCount = 5
    historyItems = [{
      taskKey: 'term-outage', sessionRef: 'sref-term-outage', ownership: 'self', fileName: '交付恢复.m4a',
      fileSize: Math.round(3.5 * 1024 * 1024), parsedSize: Math.round(3.5 * 1024 * 1024), durationMillis: 135_000,
      startAtMillis: startTerm, endAtMillis: startTerm + 135_000, progress: null, status: 'completed', statusDetail: '已完成',
      createdAtMillis: startTerm, updatedAtMillis: startTerm + 135_000,
      delivery: {
        registeredSources: 1, receivedSources: 1, receivedBytes: Math.round(3.5 * 1024 * 1024),
        expectedSources: 1, expectedBytes: Math.round(3.5 * 1024 * 1024), endReceived: true, intakeClosed: true, coverage: 'complete',
        captureStartAt: startTerm, captureEndAt: startTerm + 135_000, displayEndAt: startTerm + 135_000,
        audioDurationMs: 135_000, durationFinal: true,
      },
    }]
    watchItems = [
      makeWatchItem({ taskKey: 'term-outage', sessionKey: 'sk-term-outage', fileName: '交付恢复.m4a', startAtMillis: startTerm, status: 'completed', pending: false, readable: true, ownerVersion: 2 }),
    ]
    await act(async () => {
      recordingRealtimeSignals.wake(ACCOUNT, 'recording_day_changed')
      await vi.advanceTimersByTimeAsync(300)
    })
    expect(resolveInFlightDelivery).toBeDefined()

    // While wake #1 active discovery is still in flight, cross-midnight seal arrives and triggers wake #2 (whose first attempt fails once!).
    activeCloudItems = [{
      taskKey: 'cross-reenter-1', sessionRef: 'sref-cross-reenter-1', ownership: 'self', fileName: '重入跨午夜.m4a',
      fileSize: 1024 * 1024, parsedSize: 1024 * 1024, durationMillis: 0,
      startAtMillis: yesterdayStart, endAtMillis: yesterdayStart + 5 * 60_000,
      progress: null, status: 'uploading', statusDetail: '同步中', createdAtMillis: yesterdayStart, updatedAtMillis: todaySealEnd,
      delivery: {
        registeredSources: 1, receivedSources: 1, receivedBytes: 1024 * 1024,
        expectedSources: 2, expectedBytes: null, endReceived: true, intakeClosed: false, coverage: 'receiving',
        captureStartAt: yesterdayStart, captureEndAt: todaySealEnd, displayEndAt: todaySealEnd,
        audioDurationMs: 300_000, durationFinal: false,
      },
    }]
    failDeliveryDiscoveryOnce = true
    await act(async () => {
      recordingRealtimeSignals.wake(ACCOUNT, 'recording_day_changed')
      await vi.advanceTimersByTimeAsync(300)
    })
    // Wake #1 resolves with pre-seal empty items -> wake #2 MUST re-run, hit transient 503, survive via 2s backoff, and discover cross-reenter-1!
    await act(async () => {
      resolveInFlightDelivery?.({ items: [], offset: 0, hasMore: false })
      await vi.advanceTimersByTimeAsync(50)
    })
    await act(async () => { await vi.advanceTimersByTimeAsync(2_500) })
    expect(host.querySelector('[data-recording-file-key="cross-reenter-1"]')).not.toBeNull()

    // 2) Exhaust all 4 fast history retries (2s+4s+8s+16s = 30s), then verify 60s low-frequency delivery recovery hydrates term-outage!
    for (const stepMs of [2_500, 4_500, 8_500, 16_500]) {
      await act(async () => { await vi.advanceTimersByTimeAsync(stepMs) })
    }
    expect(failHistoryCount).toBe(0)
    await act(async () => { await vi.advanceTimersByTimeAsync(62_000) })
    const termRow = host.querySelector('[data-recording-file-key="term-outage"]')
    expect(termRow?.textContent).toContain('2分15秒')
    expect(termRow?.textContent).toContain('3.50 MB')
  })

  it('never starts 3s recordings.import.list polling for cloud-only tasks while initial watch is failing/not-ready on today', async () => {
    const startAt = DAY_STAMP + 10 * 3_600_000
    const cloudUploading: PublicRecordingImportHistoryItem = {
      taskKey: 'cloud-only-1', sessionRef: 'sref-cloud-only-1', ownership: 'self', fileName: '手机上传中.m4a',
      fileSize: 1024 * 1024, parsedSize: 512 * 1024, durationMillis: 0,
      startAtMillis: startAt, endAtMillis: startAt + 60_000, progress: 50,
      status: 'uploading', statusDetail: '同步中', createdAtMillis: startAt, updatedAtMillis: startAt,
    }
    mocks.call.mockImplementation(async (op: string) => {
      if (op === 'recordings.calendar') return { days: [] }
      if (op === 'recordings.cache.read' || op === 'recordings.cache.calendar' || op === 'recordings.cache.surface-state') return null
      if (op === 'recordings.summary-model-config') return { options: [] }
      if (op === 'recordings.watch') throw new Error('503 watch unavailable')
      if (op === 'recordings.day') return makeDayResponse([makeTranscriptItem('u-c1', 'sk-c1', '早间正文')], 'v-cloud-ro')
      if (op === 'recordings.day.overview') return { viewRef: 'v-cloud-ro', items: [] }
      if (op === 'recordings.import.list') return { items: [cloudUploading], owner: { state: 'available', hasMore: false } }
      if (op === 'recordings.import.history') return { items: [], offset: 0, hasMore: false }
      if (op === 'recordings.delivery.page') return { items: [cloudUploading], offset: 0, hasMore: false }
      if (op === 'recordings.files.storage') return { items: [] }
      return {}
    })

    await act(async () => {
      root.render(<ArkmeRecordingSurface onOpenRecordingImport={() => {}} recordingRefreshRevision={0} />)
      await vi.advanceTimersByTimeAsync(150)
    })
    const filesTab = [...host.querySelectorAll('button')].find(btn => btn.textContent?.includes('音频文件'))!
    await act(async () => { filesTab.click(); await vi.advanceTimersByTimeAsync(150) })
    expect(host.querySelector('[data-recording-file-key="cloud-only-1"]')).not.toBeNull()
    const importCallsAfterMount = mocks.call.mock.calls.filter(([op]) => op === 'recordings.import.list').length

    // Wait 4.5s (past the 3s local import timer) while watch is STILL failing (5s backoff): 0 extra import.list calls!
    await act(async () => { await vi.advanceTimersByTimeAsync(4_500) })
    expect(mocks.call.mock.calls.filter(([op]) => op === 'recordings.import.list').length).toBe(importCallsAfterMount)
  })

  it('clears timeline seek window immediately when deleting the last readable recording leaves an authoritative all-failed day', async () => {
    const morning = makeTranscriptItem('utt-del-am', 'sk-del-am', '早间将被删句', 9 * 3_600_000)
    const evening = makeTranscriptItem('utt-del-pm', 'sk-del-pm', '晚间将被删定位句', 9 * 3_600_000 + 20 * 60_000)
    let allFailedNow = false
    let watchItems: RecordingWatchItem[] = [
      makeWatchItem({ taskKey: 'rec-a', sessionKey: 'sk-del-am', startAtMillis: DAY_STAMP + 9 * 3_600_000 }),
      makeWatchItem({ taskKey: 'rec-b', sessionKey: 'sk-del-pm', startAtMillis: DAY_STAMP + 9 * 3_600_000 + 20 * 60_000 }),
    ]
    recordingRealtimeSignals.setConnected(ACCOUNT, true)

    mocks.call.mockImplementation(async (op: string, params: Record<string, unknown>) => {
      if (op === 'recordings.calendar') return { days: [] }
      if (op === 'recordings.cache.read' || op === 'recordings.cache.calendar' || op === 'recordings.cache.surface-state') return null
      if (op === 'recordings.summary-model-config') return { options: [] }
      if (op === 'recordings.watch') return { items: [...watchItems], headCount: watchItems.length, nextCursor: '', realtimeInvalidation: true }
      if (op === 'recordings.day') {
        const day = allFailedNow
          ? {
              ...makeDayResponse([], 'v-all-failed-after-del'),
              transcript: {
                ...makeDayResponse([], 'v-all-failed-after-del').transcript,
                state: 'error' as const,
                identityCoverage: 'complete' as const,
                message: '转写失败，请稍后重试',
              },
            }
          : {
              ...makeDayResponse([morning], 'v-before-del'),
              transcript: {
                ...makeDayResponse([morning], 'v-before-del').transcript,
                nextCursor: 'p2',
                retainedSnapshot: true,
              },
            }
        const part = params.part as keyof ArkmeRecordingDay | undefined
        return part ? { dateStamp: day.dateStamp, totalDurationMillis: day.totalDurationMillis, [part]: day[part] } : day
      }
      if (op === 'recordings.day.overview') {
        return {
          viewRef: allFailedNow ? 'v-all-failed-after-del' : 'v-before-del',
          items: allFailedNow ? [] : [morning, evening].map(it => ({
            itemId: it.itemId, sessionKey: it.sessionKey, startAtMillis: it.startAtMillis, endAtMillis: it.endAtMillis,
            speakerNumber: 1, speakerKey: 'spk-1', speakerColorIndex: 0, speakerLabel: '我', isSelf: true, isBackground: false, playable: true,
          })),
        }
      }
      if (op === 'recordings.transcript.seek') {
        // Even if seek returned a stale cached page, Surface MUST clear seekWindow on all-failed day without showing deleted text!
        return {
          dateStamp: DAY_STAMP, transcriptSource: 'system', viewRef: 'v-before-del', retainedSnapshot: true,
          focusItemId: evening.itemId, items: [evening], prevCursor: 'prev-1', nextCursor: '',
          hasMoreBefore: true, hasMoreAfter: false, fromCache: true,
        }
      }
      if (op === 'recordings.transcript.versions') return { versions: [] }
      if (op === 'recordings.entities') return { entities: [], pollable: false, version: 'v1' }
      return {}
    })

    await act(async () => {
      root.render(<ArkmeRecordingSurface onOpenRecordingImport={() => {}} recordingRefreshRevision={0} />)
      await vi.advanceTimersByTimeAsync(150)
    })
    const overviewBar = host.querySelector<HTMLElement>('[role="scrollbar"]')!
    await act(async () => { overviewBar.focus(); await vi.advanceTimersByTimeAsync(50) })
    const seg1 = host.querySelector<HTMLButtonElement>('button[data-recording-segment-index="1"]')!
    await act(async () => { seg1.click(); await vi.advanceTimersByTimeAsync(150) })
    expect(host.querySelector('[data-recording-seeked-transcript]')).not.toBeNull()
    expect(host.textContent).toContain('晚间将被删定位句')

    // Readable recordings deleted -> only failed recording remains (authoritative all-failed snapshot)!
    allFailedNow = true
    watchItems = [
      makeWatchItem({ taskKey: 'rec-fail', sessionKey: 'sk-fail', startAtMillis: DAY_STAMP + 17 * 3_600_000, status: 'failed', pending: false, readable: false }),
    ]
    await act(async () => {
      recordingRealtimeSignals.wake(ACCOUNT, 'recording_day_changed')
      await vi.advanceTimersByTimeAsync(400)
    })
    expect(host.querySelector('[data-recording-seeked-transcript]')).toBeNull()
    expect(host.textContent).not.toContain('晚间将被删定位句')
    expect(host.textContent).toContain('转写失败，请稍后重试')
  })

  it('refreshes transcript on legacy server when initial watch fails over an all-failed day and a new recording completes before retry', async () => {
    let failFirstWatch = true
    let hasNewCompleted = false
    mocks.call.mockImplementation(async (op: string, params: Record<string, unknown>) => {
      if (op === 'recordings.calendar') return { days: [] }
      if (op === 'recordings.cache.read' || op === 'recordings.cache.calendar' || op === 'recordings.cache.surface-state') return null
      if (op === 'recordings.summary-model-config') return { options: [] }
      if (op === 'recordings.watch') {
        if (failFirstWatch) {
          failFirstWatch = false
          throw new Error('503 legacy watch first failure')
        }
        return {
          items: hasNewCompleted
            ? [
                makeWatchItem({ taskKey: 'old-fail', sessionKey: 'sk-old-fail', startAtMillis: DAY_STAMP + 8 * 3_600_000, status: 'failed', pending: false, readable: false }),
                makeWatchItem({ taskKey: 'new-ok', sessionKey: 'sk-new-ok', startAtMillis: DAY_STAMP + 10 * 3_600_000, status: 'completed', pending: false, readable: true }),
              ]
            : [],
          headCount: hasNewCompleted ? 2 : 0,
          nextCursor: '',
          realtimeInvalidation: false,
        }
      }
      if (op === 'recordings.day') {
        const day = hasNewCompleted
          ? makeDayResponse([makeTranscriptItem('u-new-ok', 'sk-new-ok', '旧服重试补传完成正文', 10 * 3_600_000)], 'v-legacy-ok')
          : {
              ...makeDayResponse([], 'v-legacy-all-failed'),
              transcript: {
                ...makeDayResponse([], 'v-legacy-all-failed').transcript,
                state: 'error' as const,
                identityCoverage: 'complete' as const,
                message: '转写失败，请稍后重试',
              },
            }
        const part = params.part as keyof ArkmeRecordingDay | undefined
        return part ? { dateStamp: day.dateStamp, totalDurationMillis: day.totalDurationMillis, [part]: day[part] } : day
      }
      if (op === 'recordings.day.overview') return { viewRef: hasNewCompleted ? 'v-legacy-ok' : 'v-legacy-all-failed', items: [] }
      if (op === 'recordings.transcript.versions') return { versions: [] }
      if (op === 'recordings.entities') return { entities: [], pollable: false, version: 'v1' }
      return {}
    })

    await act(async () => {
      root.render(<ArkmeRecordingSurface onOpenRecordingImport={() => {}} recordingRefreshRevision={0} />)
      await vi.advanceTimersByTimeAsync(150)
    })
    expect(host.textContent).toContain('转写失败，请稍后重试')

    // Before the 5s watch retry fires, phone uploads & finishes a new recording on a legacy server (no SSE)!
    hasNewCompleted = true
    await act(async () => { await vi.advanceTimersByTimeAsync(5_500) })
    expect(host.textContent).toContain('旧服重试补传完成正文')
  })

  it('does not drop a second cross-midnight SSE wake arriving while cleanEmptyDay probe #1 is still in flight', async () => {
    const yesterdayStart = DAY_STAMP - 10 * 60_000
    const todaySealEnd = DAY_STAMP + 15 * 60_000
    let activeCloudItems: PublicRecordingImportHistoryItem[] = []
    let resolveProbe1: ((value: unknown) => void) | undefined
    let probe1Aborted = false
    recordingRealtimeSignals.setConnected(ACCOUNT, true)

    mocks.call.mockImplementation(async (op: string, params: Record<string, unknown>, signal?: AbortSignal) => {
      if (op === 'recordings.calendar') return { days: [] }
      if (op === 'recordings.cache.read' || op === 'recordings.cache.calendar' || op === 'recordings.cache.surface-state') return null
      if (op === 'recordings.summary-model-config') return { options: [] }
      if (op === 'recordings.watch') {
        const pendingRefs = (params.pendingSessionRefs as string[] | undefined) ?? []
        const extra = pendingRefs.includes('sref-cross-coalesce-1') && activeCloudItems.length > 0
          ? [makeWatchItem({
              taskKey: 'cross-coalesce-1', sessionKey: 'sk-cross-coalesce-1', sessionRef: 'sref-cross-coalesce-1',
              fileName: '合并唤醒跨午夜.m4a', startAtMillis: yesterdayStart, endAtMillis: todaySealEnd,
              status: 'uploading', statusDetail: '同步中', pending: true, readable: false,
            })]
          : []
        return { items: extra, headCount: 0, nextCursor: '', realtimeInvalidation: true }
      }
      if (op === 'recordings.day') return makeDayResponse([], 'v-empty-coalesce')
      if (op === 'recordings.import.history') return { items: [], offset: 0, hasMore: false }
      if (op === 'recordings.delivery.page') {
        if (!resolveProbe1 && activeCloudItems.length === 0) {
          signal?.addEventListener('abort', () => { probe1Aborted = true })
          return await new Promise(resolve => { resolveProbe1 = resolve })
        }
        return { items: [...activeCloudItems], offset: 0, hasMore: false }
      }
      if (op === 'recordings.files.storage') return { items: [] }
      return {}
    })

    await act(async () => {
      root.render(<ArkmeRecordingSurface onOpenRecordingImport={() => {}} recordingRefreshRevision={0} />)
      await vi.advanceTimersByTimeAsync(150)
    })
    expect(host.textContent).toContain('当天暂无录音')

    // Wake #1 starts probe #1 (hangs in flight).
    await act(async () => {
      recordingRealtimeSignals.wake(ACCOUNT, 'recording_day_changed')
      await vi.advanceTimersByTimeAsync(350)
    })
    expect(resolveProbe1).toBeDefined()

    // While probe #1 is still in flight, cross-midnight seal arrives and fires Wake #2!
    activeCloudItems = [{
      taskKey: 'cross-coalesce-1', sessionRef: 'sref-cross-coalesce-1', ownership: 'self', fileName: '合并唤醒跨午夜.m4a',
      fileSize: 1024 * 1024, parsedSize: 1024 * 1024, durationMillis: 0,
      startAtMillis: yesterdayStart, endAtMillis: yesterdayStart + 5 * 60_000,
      progress: null, status: 'uploading', statusDetail: '同步中', createdAtMillis: yesterdayStart, updatedAtMillis: todaySealEnd,
      delivery: {
        registeredSources: 1, receivedSources: 1, receivedBytes: 1024 * 1024,
        expectedSources: 2, expectedBytes: null, endReceived: true, intakeClosed: false, coverage: 'receiving',
        captureStartAt: yesterdayStart, captureEndAt: todaySealEnd, displayEndAt: todaySealEnd,
        audioDurationMs: 300_000, durationFinal: false,
      },
    }]
    await act(async () => {
      recordingRealtimeSignals.wake(ACCOUNT, 'recording_day_changed')
      await vi.advanceTimersByTimeAsync(350)
    })
    // Probe #1 MUST NOT have been aborted by Wake #2; once it settles empty, Wake #2 immediately re-probes and exits cleanEmptyDay!
    expect(probe1Aborted).toBe(false)
    await act(async () => {
      resolveProbe1?.({ items: [], offset: 0, hasMore: false })
      await vi.advanceTimersByTimeAsync(150)
    })
    expect(host.textContent).not.toContain('当天暂无录音')
  })

  it('reaches a 151st+ active/paused recording via unbounded active deep-cursor pagination and hydrates its sealed delivery facts', async () => {
    const startAt = DAY_STAMP + 11 * 3_600_000
    const deepOffsets: number[] = []
    let watchItems: RecordingWatchItem[] = [
      makeWatchItem({
        taskKey: 'deep-active-151', sessionKey: 'sk-deep-active-151', fileName: '深页活跃封口.m4a',
        startAtMillis: startAt, endAtMillis: startAt + 60_000, durationMillis: 0,
        status: 'paused', statusDetail: '额度不足已暂停', pending: false, readable: false, ownerVersion: 1,
      }),
    ]
    recordingRealtimeSignals.setConnected(ACCOUNT, true)

    mocks.call.mockImplementation(async (op: string, params: Record<string, unknown>) => {
      if (op === 'recordings.calendar') return { days: [] }
      if (op === 'recordings.cache.read' || op === 'recordings.cache.calendar' || op === 'recordings.cache.surface-state') return null
      if (op === 'recordings.summary-model-config') return { options: [] }
      if (op === 'recordings.watch') return { items: [...watchItems], headCount: watchItems.length, nextCursor: '', realtimeInvalidation: true }
      if (op === 'recordings.day') {
        const day = makeDayResponse([], 'v-deep-active')
        const part = params.part as keyof ArkmeRecordingDay | undefined
        return part ? { dateStamp: day.dateStamp, totalDurationMillis: day.totalDurationMillis, [part]: day[part] } : day
      }
      if (op === 'recordings.import.list') return { items: [], owner: { state: 'available', hasMore: false } }
      if (op === 'recordings.import.history') return { items: [], offset: 0, hasMore: false }
      if (op === 'recordings.delivery.page') {
        const offset = Number(params.offset ?? 0)
        deepOffsets.push(offset)
        if (offset < 150) {
          const filler = Array.from({ length: 50 }, (_, idx) => ({
            taskKey: `filler-active-${offset + idx}`, sessionRef: `sref-filler-${offset + idx}`, ownership: 'self' as const,
            fileName: `其他天活跃-${offset + idx}.m4a`, fileSize: 1024, parsedSize: 1024, durationMillis: 10_000,
            startAtMillis: DAY_STAMP - 2 * 86_400_000 - (offset + idx) * 1000,
            endAtMillis: DAY_STAMP - 2 * 86_400_000 - (offset + idx) * 1000 + 10_000,
            progress: null, status: 'uploading' as const, statusDetail: '同步中',
            createdAtMillis: DAY_STAMP - 2 * 86_400_000, updatedAtMillis: DAY_STAMP - 2 * 86_400_000,
          }))
          return { items: filler, offset, nextOffset: offset + 50, hasMore: true }
        }
        return {
          items: [{
            taskKey: 'deep-active-151', sessionRef: 'sref-deep-active-151', ownership: 'self', fileName: '深页活跃封口.m4a',
            fileSize: Math.round(5.25 * 1024 * 1024), parsedSize: Math.round(5.25 * 1024 * 1024), durationMillis: 245_000,
            startAtMillis: startAt, endAtMillis: startAt + 245_000, progress: null, status: 'paused', statusDetail: '额度不足已暂停',
            createdAtMillis: startAt, updatedAtMillis: startAt + 245_000,
            delivery: {
              registeredSources: 2, receivedSources: 2, receivedBytes: Math.round(5.25 * 1024 * 1024),
              expectedSources: 2, expectedBytes: Math.round(5.25 * 1024 * 1024), endReceived: true, intakeClosed: true, coverage: 'complete',
              captureStartAt: startAt, captureEndAt: startAt + 245_000, displayEndAt: startAt + 245_000,
              audioDurationMs: 245_000, durationFinal: true,
            },
          }],
          offset,
          hasMore: false,
        }
      }
      if (op === 'recordings.files.storage') return { items: [] }
      return {}
    })

    await act(async () => {
      root.render(<ArkmeRecordingSurface onOpenRecordingImport={() => {}} recordingRefreshRevision={0} />)
      await vi.advanceTimersByTimeAsync(150)
    })
    const filesTab = [...host.querySelectorAll('button')].find(btn => btn.textContent?.includes('音频文件'))!
    await act(async () => { filesTab.click(); await vi.advanceTimersByTimeAsync(150) })
    // Chunk 1 reads offsets 0, 50, 100; advance past 400ms deep-reconcile step so chunk 2 reads offset 150!
    await act(async () => { await vi.advanceTimersByTimeAsync(600) })
    expect(deepOffsets).toContain(150)
    const row = host.querySelector('[data-recording-file-key="deep-active-151"]')
    expect(row?.textContent).toContain('4分5秒')
    expect(row?.textContent).toContain('5.25 MB')
  })

  it('consumes preciseTarget one-shot navigation once located so subsequent live refresh neither resets user origin filter nor steals scroll', async () => {
    const phoneOrigin = { originKey: 'orig-phone', originKind: 'mobile_mic' as const, displayName: '手机', uploadChannel: 'app_upload' as const, provenance: 'client_declared' as const }
    const boxOrigin = { originKey: 'orig-box', originKind: 'pendant' as const, displayName: '充电盒', uploadChannel: 'case_wifi' as const, provenance: 'client_declared' as const }
    const targetSegment = {
      sessionId: '66f14ef9881d759b5ede87d3',
      childId: '444cd09f1ec360e5580f4be5',
      itemIndex: 0,
      transcriptSource: 'system' as const,
      transcriptVersion: 'sv-1',
    }
    const targetIdentityHash = await recordingSearchTargetHash(targetSegment)
    const itemPhone: ArkmeRecordingWorkbenchItem = {
      ...makeTranscriptItem('u-prec-1', 'sk-prec-1', '手机定位原句', 9 * 3_600_000),
      searchIdentityHash: targetIdentityHash,
      searchVersion: 'sv-1',
      originKey: 'orig-phone',
      originDisplayName: '手机',
    }
    const itemBox: ArkmeRecordingWorkbenchItem = {
      ...makeTranscriptItem('u-prec-2', 'sk-prec-2', '充电盒第二句', 10 * 3_600_000),
      originKey: 'orig-box',
      originDisplayName: '充电盒',
    }
    const itemNew: ArkmeRecordingWorkbenchItem = {
      ...makeTranscriptItem('u-prec-3', 'sk-prec-3', '新增第三句', 11 * 3_600_000),
      originKey: 'orig-box',
      originDisplayName: '充电盒',
    }
    let hasNew = false
    let watchItems: RecordingWatchItem[] = [
      makeWatchItem({ taskKey: 't-p1', sessionKey: 'sk-prec-1', startAtMillis: DAY_STAMP + 9 * 3_600_000 }),
      makeWatchItem({ taskKey: 't-p2', sessionKey: 'sk-prec-2', startAtMillis: DAY_STAMP + 10 * 3_600_000 }),
    ]
    recordingRealtimeSignals.setConnected(ACCOUNT, true)
    const scrollIntoViewSpy = vi.fn()
    const origScrollIntoView = Element.prototype.scrollIntoView
    Element.prototype.scrollIntoView = scrollIntoViewSpy

    try {
      mocks.call.mockImplementation(async (op: string, params: Record<string, unknown>) => {
        if (op === 'recordings.calendar') return { days: [] }
        if (op === 'recordings.cache.read' || op === 'recordings.cache.calendar' || op === 'recordings.cache.surface-state') return null
        if (op === 'recordings.summary-model-config') return { options: [] }
        if (op === 'recordings.watch') return { items: [...watchItems], headCount: watchItems.length, nextCursor: '', realtimeInvalidation: true }
        if (op === 'recordings.day') {
          const items = hasNew ? [itemPhone, itemBox, itemNew] : [itemPhone, itemBox]
          const day = makeDayResponse(items, hasNew ? 'v-prec-2' : 'v-prec-1', { origins: [phoneOrigin, boxOrigin] })
          const part = params.part as keyof ArkmeRecordingDay | undefined
          return part ? { dateStamp: day.dateStamp, totalDurationMillis: day.totalDurationMillis, [part]: day[part] } : day
        }
        if (op === 'recordings.day.overview') return { viewRef: hasNew ? 'v-prec-2' : 'v-prec-1', items: [] }
        if (op === 'recordings.transcript.versions') return { versions: [] }
        if (op === 'recordings.entities') return { entities: [], pollable: false, version: 'v1' }
        return {}
      })

      arkmeUi.showRecordingTarget(DAY_STAMP, itemPhone.startAtMillis, targetSegment)

      await act(async () => {
        root.render(<ArkmeRecordingSurface onOpenRecordingImport={() => {}} recordingRefreshRevision={0} />)
        await vi.advanceTimersByTimeAsync(200)
      })
      expect(scrollIntoViewSpy).toHaveBeenCalledTimes(1)

      // User toggles off 手机 origin pill so only 充电盒 stays visible (hiding the previously located 手机 quote).
      const phonePill = host.querySelector<HTMLButtonElement>('[data-recording-origin-pill="o0"]')!
      expect(phonePill).not.toBeNull()
      await act(async () => { phonePill.click(); await vi.advanceTimersByTimeAsync(150) })
      expect(host.textContent).toContain('充电盒第二句')
      expect(host.textContent).not.toContain('手机定位原句')

      // New cross-device recording arrives via SSE -> MUST NOT reset user's 充电盒 filter or steal scroll back to 手机!
      hasNew = true
      watchItems = [...watchItems, makeWatchItem({ taskKey: 't-p3', sessionKey: 'sk-prec-3', startAtMillis: DAY_STAMP + 11 * 3_600_000 })]
      await act(async () => {
        recordingRealtimeSignals.wake(ACCOUNT, 'recording_day_changed')
        await vi.advanceTimersByTimeAsync(400)
      })
      expect(host.textContent).toContain('新增第三句')
      expect(host.textContent).not.toContain('手机定位原句')
      expect(scrollIntoViewSpy).toHaveBeenCalledTimes(1)
    } finally {
      Element.prototype.scrollIntoView = origScrollIntoView
      arkmeUi.showRecordings()
    }
  })

  it('discovers a 51st+ (offset=50) late-sealed cross-midnight capture on both cleanEmptyDay and open Files tab via resumable deep discovery', async () => {
    const yesterdayStart = DAY_STAMP - 10 * 60_000
    const todaySealEnd = DAY_STAMP + 15 * 60_000
    const makeFiller = (idx: number): PublicRecordingImportHistoryItem => ({
      taskKey: `old-active-${idx}`, sessionRef: `sref-old-${idx}`, ownership: 'self', fileName: `旧设备-${idx}.m4a`,
      fileSize: 1024, parsedSize: 1024, durationMillis: 10_000,
      startAtMillis: DAY_STAMP - 3 * 86_400_000 - idx * 1000,
      endAtMillis: DAY_STAMP - 3 * 86_400_000 - idx * 1000 + 10_000,
      progress: null, status: 'uploading', statusDetail: '同步中',
      createdAtMillis: DAY_STAMP - 3 * 86_400_000, updatedAtMillis: DAY_STAMP - 3 * 86_400_000,
    })
    let hasItem51 = false
    const seenOffsets: number[] = []
    recordingRealtimeSignals.setConnected(ACCOUNT, true)

    mocks.call.mockImplementation(async (op: string, params: Record<string, unknown>) => {
      if (op === 'recordings.calendar') return { days: [] }
      if (op === 'recordings.cache.read' || op === 'recordings.cache.calendar' || op === 'recordings.cache.surface-state') return null
      if (op === 'recordings.summary-model-config') return { options: [] }
      if (op === 'recordings.watch') {
        const pendingRefs = (params.pendingSessionRefs as string[] | undefined) ?? []
        const extra = pendingRefs.includes('sref-deep-cross-51') && hasItem51
          ? [makeWatchItem({
              taskKey: 'deep-cross-51', sessionKey: 'sk-deep-cross-51', sessionRef: 'sref-deep-cross-51',
              fileName: '第51条跨午夜.m4a', startAtMillis: yesterdayStart, endAtMillis: todaySealEnd,
              status: 'uploading', statusDetail: '同步中', pending: true, readable: false,
            })]
          : []
        return { items: extra, headCount: 0, nextCursor: '', realtimeInvalidation: true }
      }
      if (op === 'recordings.day') return makeDayResponse([], 'v-deep-cross-51')
      if (op === 'recordings.import.history') return { items: [], offset: 0, hasMore: false }
      if (op === 'recordings.delivery.page') {
        const offset = Number(params.offset ?? 0)
        seenOffsets.push(offset)
        if (offset === 0) {
          return { items: Array.from({ length: 50 }, (_, i) => makeFiller(i)), offset: 0, nextOffset: 50, hasMore: hasItem51 }
        }
        return {
          items: hasItem51
            ? [{
                taskKey: 'deep-cross-51', sessionRef: 'sref-deep-cross-51', ownership: 'self', fileName: '第51条跨午夜.m4a',
                fileSize: 2 * 1024 * 1024, parsedSize: 2 * 1024 * 1024, durationMillis: 0,
                startAtMillis: yesterdayStart, endAtMillis: yesterdayStart + 5 * 60_000,
                progress: null, status: 'uploading', statusDetail: '同步中', createdAtMillis: yesterdayStart, updatedAtMillis: todaySealEnd,
                delivery: {
                  registeredSources: 1, receivedSources: 1, receivedBytes: 2 * 1024 * 1024,
                  expectedSources: 2, expectedBytes: null, endReceived: true, intakeClosed: false, coverage: 'receiving',
                  captureStartAt: yesterdayStart, captureEndAt: todaySealEnd, displayEndAt: todaySealEnd,
                  audioDurationMs: 300_000, durationFinal: false,
                },
              }]
            : [],
          offset,
          hasMore: false,
        }
      }
      if (op === 'recordings.files.storage') return { items: [] }
      return {}
    })

    await act(async () => {
      root.render(<ArkmeRecordingSurface onOpenRecordingImport={() => {}} recordingRefreshRevision={0} />)
      await vi.advanceTimersByTimeAsync(150)
    })
    expect(host.textContent).toContain('当天暂无录音')

    // Late seal arrives on the 51st active recording (offset=50): single SSE wake scans page 0, then 2s step scans page 1 -> exits cleanEmptyDay!
    hasItem51 = true
    await act(async () => {
      recordingRealtimeSignals.wake(ACCOUNT, 'recording_day_changed')
      await vi.advanceTimersByTimeAsync(350)
    })
    await act(async () => { await vi.advanceTimersByTimeAsync(2_200) })
    expect(seenOffsets).toContain(50)
    expect(host.textContent).not.toContain('当天暂无录音')

    // Now verify an independently fresh open Files tab where item #51 is sealed AFTER Files tab opens!
    root.unmount()
    recordingDayCache.clear()
    root = createRoot(host)
    hasItem51 = false
    const todayItem = makeWatchItem({ taskKey: 'today-keep', sessionKey: 'sk-today-keep', fileName: '今天基准.m4a', startAtMillis: DAY_STAMP + 9 * 3_600_000 })
    const origMock = mocks.call.getMockImplementation()!
    mocks.call.mockImplementation(async (op: string, params: Record<string, unknown>) => {
      if (op === 'recordings.watch') return { items: [todayItem], headCount: 1, nextCursor: '', realtimeInvalidation: true }
      if (op === 'recordings.day') return makeDayResponse([makeTranscriptItem('u-k', 'sk-today-keep', '今天正文')], 'v-files-51')
      if (op === 'recordings.import.list') return { items: [], owner: { state: 'available', hasMore: false } }
      return origMock(op, params)
    })
    await act(async () => {
      root.render(<ArkmeRecordingSurface onOpenRecordingImport={() => {}} recordingRefreshRevision={0} />)
      await vi.advanceTimersByTimeAsync(150)
    })
    const filesTab = [...host.querySelectorAll('button')].find(btn => btn.textContent?.includes('音频文件'))!
    await act(async () => { filesTab.click(); await vi.advanceTimersByTimeAsync(150) })
    expect(host.querySelector('[data-recording-file-key="deep-cross-51"]')).toBeNull()

    seenOffsets.length = 0
    hasItem51 = true
    await act(async () => {
      recordingRealtimeSignals.wake(ACCOUNT, 'recording_day_changed')
      await vi.advanceTimersByTimeAsync(350)
    })
    await act(async () => { await vi.advanceTimersByTimeAsync(2_200) })
    await act(async () => { await vi.advanceTimersByTimeAsync(200) })
    expect(seenOffsets).toContain(50)
    expect(host.querySelector('[data-recording-file-key="deep-cross-51"]')).not.toBeNull()
  })

  it('clears failed transcript into cleanEmptyDay on legacy server when the last failed recording is deleted cross-device', async () => {
    let deletedOnPhone = false
    const failedWatchItem = makeWatchItem({
      taskKey: 'only-failed-1', sessionKey: 'sk-only-failed-1', sessionRef: 'ref-only-failed-1',
      startAtMillis: DAY_STAMP + 9 * 3_600_000, status: 'failed', pending: false, readable: false,
    })

    mocks.call.mockImplementation(async (op: string, params: Record<string, unknown>) => {
      if (op === 'recordings.calendar') return { days: [] }
      if (op === 'recordings.cache.read' || op === 'recordings.cache.calendar' || op === 'recordings.cache.surface-state') return null
      if (op === 'recordings.summary-model-config') return { options: [] }
      if (op === 'recordings.watch') {
        if (!deletedOnPhone) {
          return { items: [failedWatchItem], headCount: 1, nextCursor: '', realtimeInvalidation: false }
        }
        const pendingRefs = params.pendingSessionRefs as string[] | undefined
        return {
          items: [], headCount: 0, nextCursor: '', realtimeInvalidation: false,
          ...(pendingRefs?.includes('ref-only-failed-1') ? { unavailableTaskKeys: ['only-failed-1'] } : {}),
        }
      }
      if (op === 'recordings.day') {
        return deletedOnPhone
          ? makeDayResponse([], 'v-empty-after-failed-del')
          : {
              ...makeDayResponse([], 'v-only-failed'),
              transcript: {
                ...makeDayResponse([], 'v-only-failed').transcript,
                state: 'error' as const,
                identityCoverage: 'complete' as const,
                message: '转写失败，请稍后重试',
              },
            }
      }
      if (op === 'recordings.day.overview') return { viewRef: deletedOnPhone ? 'v-empty-after-failed-del' : 'v-only-failed', items: [] }
      if (op === 'recordings.transcript.versions') return { versions: [] }
      if (op === 'recordings.entities') return { entities: [], pollable: false, version: 'v1' }
      return {}
    })

    await act(async () => {
      root.render(<ArkmeRecordingSurface onOpenRecordingImport={() => {}} recordingRefreshRevision={0} />)
      await vi.advanceTimersByTimeAsync(150)
    })
    expect(host.textContent).toContain('转写失败，请稍后重试')

    // Phone deletes the last failed recording on a legacy server (no SSE) -> 10s poll confirms removal ->
    // bumps bodyRevision -> transcript refreshes into cleanEmptyDay!
    deletedOnPhone = true
    await act(async () => { await vi.advanceTimersByTimeAsync(10_500) })
    expect(host.textContent).not.toContain('转写失败，请稍后重试')
    expect(host.textContent).toContain('当天暂无录音')
  })

  it('immediately removes a locally deleted non-head file without stale watch liveItems re-inserting it even if subsequent watch nudge fails', async () => {
    const startAt = DAY_STAMP + 9 * 3_600_000
    const keepItem = makeWatchItem({ taskKey: 'keep-head', sessionKey: 'sk-keep-head', fileName: '保留头页.m4a', startAtMillis: startAt + 600_000 })
    const deleteItem = makeWatchItem({ taskKey: 'del-local-row', sessionKey: 'sk-del-local-row', sessionRef: 'sref-del-local-row', fileName: '本地待删.m4a', startAtMillis: startAt })
    let failWatch = false
    recordingRealtimeSignals.setConnected(ACCOUNT, true)

    mocks.call.mockImplementation(async (op: string) => {
      if (op === 'recordings.calendar') return { days: [] }
      if (op === 'recordings.cache.read' || op === 'recordings.cache.calendar' || op === 'recordings.cache.surface-state') return null
      if (op === 'recordings.summary-model-config') return { options: [] }
      if (op === 'recordings.watch') {
        if (failWatch) throw new Error('503 watch unavailable after delete')
        return { items: [keepItem, deleteItem], headCount: 2, nextCursor: '', realtimeInvalidation: true }
      }
      if (op === 'recordings.day') return makeDayResponse([makeTranscriptItem('u-keep', 'sk-keep-head', '保留句')], 'v-local-del')
      if (op === 'recordings.day.overview') return { viewRef: 'v-local-del', items: [] }
      if (op === 'recordings.import.list') return { items: [], owner: { state: 'available', hasMore: false } }
      if (op === 'recordings.import.history') {
        return {
          items: [{
            taskKey: 'del-local-row', sessionRef: 'sref-del-local-row', ownership: 'self', fileName: '本地待删.m4a',
            fileSize: 1024 * 1024, parsedSize: 1024 * 1024, durationMillis: 60_000,
            startAtMillis: startAt, endAtMillis: startAt + 60_000, progress: null, status: 'completed', statusDetail: '已完成',
            createdAtMillis: startAt, updatedAtMillis: startAt + 60_000,
          }],
          offset: 0, hasMore: false,
        }
      }
      if (op === 'recordings.delivery.page') return { items: [], offset: 0, hasMore: false }
      if (op === 'recordings.import.session.delete') return {}
      if (op === 'recordings.files.storage') return { items: [] }
      return {}
    })

    await act(async () => {
      root.render(<ArkmeRecordingSurface onOpenRecordingImport={() => {}} recordingRefreshRevision={0} />)
      await vi.advanceTimersByTimeAsync(150)
    })
    const filesTab = [...host.querySelectorAll('button')].find(btn => btn.textContent?.includes('音频文件'))!
    await act(async () => { filesTab.click(); await vi.advanceTimersByTimeAsync(150) })
    expect(host.querySelector('[data-recording-file-key="del-local-row"]')).not.toBeNull()

    // Make subsequent watch.nudge() fail so watch.items stays unchanged with `del-local-row` still cached!
    failWatch = true
    const menuBtn = host.querySelector<HTMLButtonElement>('[data-recording-file-key="del-local-row"] button[aria-haspopup="menu"]')!
    await act(async () => { menuBtn.click(); await vi.advanceTimersByTimeAsync(50) })
    const deleteMenuBtn = [...document.body.querySelectorAll('button')].find(b => b.textContent?.includes('删除文件'))!
    await act(async () => { deleteMenuBtn.click(); await vi.advanceTimersByTimeAsync(50) })
    const confirmDeleteBtn = [...document.body.querySelectorAll('dialog button')].find(b => b.textContent?.includes('删除'))!
    await act(async () => { confirmDeleteBtn.click(); await vi.advanceTimersByTimeAsync(200) })

    // Deleted row MUST stay gone immediately (never re-inserted by stale watch.items)!
    expect(host.querySelector('[data-recording-file-key="del-local-row"]')).toBeNull()
    expect(host.querySelector('[data-recording-file-key="keep-head"]')).not.toBeNull()
  })

  it('discovers cross-midnight capture on default Transcript tab with strict partial recordings.day responses, shows live progress, and clears cleanly on deletion', async () => {
    const yesterdayStart = DAY_STAMP - 10 * 60_000
    const todaySealEnd = DAY_STAMP + 15 * 60_000
    let phase: 'empty' | 'uploading' | 'processing' | 'deleted' = 'empty'
    recordingRealtimeSignals.setConnected(ACCOUNT, true)

    mocks.call.mockImplementation(async (op: string, params: Record<string, unknown>) => {
      if (op === 'recordings.calendar') return { days: [] }
      if (op === 'recordings.cache.read' || op === 'recordings.cache.calendar' || op === 'recordings.cache.surface-state') return null
      if (op === 'recordings.summary-model-config') return { options: [] }
      if (op === 'recordings.day') {
        // Strict real-Host partial response: part='transcript' returns ONLY transcript (never summary/timeline)!
        const day = makeDayResponse([], 'v-default-tx-cross')
        const part = params.part as keyof ArkmeRecordingDay | undefined
        return part ? { dateStamp: day.dateStamp, totalDurationMillis: day.totalDurationMillis, [part]: day[part] } : day
      }
      if (op === 'recordings.watch') {
        const pendingRefs = (params.pendingSessionRefs as string[] | undefined) ?? []
        if (pendingRefs.includes('sref-tx-cross-1')) {
          if (phase === 'uploading' || phase === 'processing') {
            return {
              items: [makeWatchItem({
                taskKey: 'tx-cross-1', sessionKey: 'sk-tx-cross-1', sessionRef: 'sref-tx-cross-1',
                fileName: '转写页跨午夜.m4a', startAtMillis: yesterdayStart, endAtMillis: todaySealEnd,
                status: phase, statusDetail: phase === 'uploading' ? '同步中' : '转写中',
                pending: true, readable: false, ownerVersion: phase === 'uploading' ? 1 : 2,
              })],
              headCount: 0, nextCursor: '', realtimeInvalidation: true,
            }
          }
          return { items: [], headCount: 0, nextCursor: '', unavailableTaskKeys: ['tx-cross-1'], realtimeInvalidation: true }
        }
        return { items: [], headCount: 0, nextCursor: '', realtimeInvalidation: true }
      }
      if (op === 'recordings.import.history') return { items: [], offset: 0, hasMore: false }
      if (op === 'recordings.delivery.page') {
        if (phase === 'uploading' || phase === 'processing') {
          return {
            items: [{
              taskKey: 'tx-cross-1', sessionRef: 'sref-tx-cross-1', ownership: 'self', fileName: '转写页跨午夜.m4a',
              fileSize: 2 * 1024 * 1024, parsedSize: 1024 * 1024, durationMillis: 0,
              startAtMillis: yesterdayStart, endAtMillis: yesterdayStart + 5 * 60_000,
              progress: null, status: phase, statusDetail: phase === 'uploading' ? '同步中' : '转写中',
              createdAtMillis: yesterdayStart, updatedAtMillis: todaySealEnd,
              delivery: {
                registeredSources: 1, receivedSources: 1, receivedBytes: 1024 * 1024,
                expectedSources: 2, expectedBytes: null, endReceived: true, intakeClosed: false, coverage: 'receiving',
                captureStartAt: yesterdayStart, captureEndAt: todaySealEnd, displayEndAt: todaySealEnd,
                audioDurationMs: 300_000, durationFinal: false,
              },
            }],
            offset: 0, hasMore: false,
          }
        }
        return { items: [], offset: 0, hasMore: false }
      }
      if (op === 'recordings.files.storage') return { items: [] }
      return {}
    })

    await act(async () => {
      root.render(<ArkmeRecordingSurface onOpenRecordingImport={() => {}} recordingRefreshRevision={0} />)
      await vi.advanceTimersByTimeAsync(150)
    })
    // Strict partial response stays on default Transcript tab (`暂无转写内容`), NOT cleanEmptyDay!
    expect(host.textContent).toContain('暂无转写内容')

    // 1) Cross-midnight capture seals into today -> Transcript tab discovers via read-only probe + batch-get -> shows 同步中 notice!
    phase = 'uploading'
    await act(async () => {
      recordingRealtimeSignals.wake(ACCOUNT, 'recording_day_changed')
      await vi.advanceTimersByTimeAsync(450)
    })
    expect(host.querySelector('[data-recording-watch-notice="tx-cross-1"]')?.textContent).toContain('同步中')

    // 2) Capture progresses to processing -> notice updates via watch pending batch!
    phase = 'processing'
    await act(async () => {
      recordingRealtimeSignals.wake(ACCOUNT, 'recording_day_changed')
      await vi.advanceTimersByTimeAsync(450)
    })
    expect(host.querySelector('[data-recording-watch-notice="tx-cross-1"]')?.textContent).toContain('处理中')

    // 3) Capture is deleted on phone -> watch batch-get receives unavailableTaskKeys -> notice clears & returns to empty!
    phase = 'deleted'
    await act(async () => {
      recordingRealtimeSignals.wake(ACCOUNT, 'recording_day_changed')
      await vi.advanceTimersByTimeAsync(450)
    })
    expect(host.querySelector('[data-recording-watch-notice="tx-cross-1"]')).toBeNull()
    expect(host.textContent).toContain('暂无转写内容')
  })

  it('detects partial-overlap same-day start_at shift (+5 min) on 6th recording during first legacy multi-page sweep and refreshes transcript & coverage', async () => {
    const makeRow = (n: number, startOffsetMs: number, durMs: number) => makeWatchItem({
      taskKey: `ov-${n}`, sessionKey: `sk-ov-${n}`, sessionRef: `sref-ov-${n}`,
      startAtMillis: DAY_STAMP + startOffsetMs, endAtMillis: DAY_STAMP + startOffsetMs + durMs,
      durationMillis: durMs,
    })
    // 6 recordings: #6 (`ov-1`) originally 08:00–08:30 with loaded utterance 08:01–08:29.
    // Before first 60s sweep, phone shifts #6 forward 5 min to 08:05–08:35 (still overlapping [08:01, 08:29]!).
    const page1 = [
      makeRow(6, 13 * 3_600_000, 30 * 60_000),
      makeRow(5, 12 * 3_600_000, 30 * 60_000),
      makeRow(4, 11 * 3_600_000, 30 * 60_000),
      makeRow(3, 10 * 3_600_000, 30 * 60_000),
      makeRow(2, 9 * 3_600_000, 30 * 60_000),
    ]
    const shiftedRow1 = makeRow(1, 8 * 3_600_000 + 5 * 60_000, 30 * 60_000) // 08:05–08:35
    let coverageReadCount = 0
    let transcriptReadCount = 0
    let transcriptRefreshed = false

    mocks.call.mockImplementation(async (op: string, params: Record<string, unknown>) => {
      if (op === 'recordings.calendar') return { days: [] }
      if (op === 'recordings.cache.read' || op === 'recordings.cache.calendar' || op === 'recordings.cache.surface-state') return null
      if (op === 'recordings.summary-model-config') return { options: [] }
      if (op === 'recordings.watch') {
        if (params.cursor === 'p2') {
          return { items: [shiftedRow1], headCount: 1, nextCursor: '', realtimeInvalidation: false }
        }
        return { items: page1, headCount: 5, nextCursor: 'p2', realtimeInvalidation: false }
      }
      if (op === 'recordings.day') {
        if (params.part === 'coverage') coverageReadCount += 1
        if (params.part === 'transcript') {
          transcriptReadCount += 1
          if (transcriptReadCount >= 2) transcriptRefreshed = true
        }
        const u1Offset = transcriptRefreshed ? 8 * 3_600_000 + 6 * 60_000 : 8 * 3_600_000 + 60_000 // 08:01 -> 08:06
        const items = [
          {
            ...makeTranscriptItem('u-ov-1', 'sk-ov-1', transcriptRefreshed ? '改时后0806原句' : '改时前0801原句', u1Offset),
            endAtMillis: DAY_STAMP + u1Offset + 28 * 60_000,
          },
          ...page1.map((row, i) => makeTranscriptItem(`u-ov-${i + 2}`, row.sessionKey, `头页句${i}`, row.startAtMillis - DAY_STAMP + 60_000)),
        ]
        const day = makeDayResponse(items, transcriptRefreshed ? 'v-ov-shifted' : 'v-ov-initial')
        const part = params.part as keyof ArkmeRecordingDay | undefined
        return part ? { dateStamp: day.dateStamp, totalDurationMillis: day.totalDurationMillis, [part]: day[part] } : day
      }
      if (op === 'recordings.day.overview') return { viewRef: 'v-ov-initial', items: [] }
      if (op === 'recordings.transcript.versions') return { versions: [] }
      if (op === 'recordings.entities') return { entities: [], pollable: false, version: 'v1' }
      return {}
    })

    await act(async () => {
      root.render(<ArkmeRecordingSurface onOpenRecordingImport={() => {}} recordingRefreshRevision={0} />)
      await vi.advanceTimersByTimeAsync(150)
    })
    expect(host.textContent).toContain('改时前0801原句')
    const coverageBefore = coverageReadCount

    // Advance past 60s so first legacy periodic sweep reads page 2 -> detects 08:01 < 08:05 partial overlap -> refreshes transcript & coverage!
    await act(async () => { await vi.advanceTimersByTimeAsync(61_500) })
    expect(coverageReadCount).toBeGreaterThan(coverageBefore)
    expect(host.textContent).toContain('改时后0806原句')
    expect(host.querySelector('[data-recording-watch-notice="ov-1"]')).toBeNull()
  })

  it('recovers a recording that moved out to yesterday and later re-entered today via cross-midnight physical seal, while never resurrecting a deleted recording from stale delivery', async () => {
    const yesterday22 = DAY_STAMP - 2 * 3_600_000
    const yesterday2350 = DAY_STAMP - 10 * 60_000
    const today0015 = DAY_STAMP + 15 * 60_000
    const todayStart = DAY_STAMP + 9 * 3_600_000
    const stayItem = makeWatchItem({ taskKey: 'stay-r9', sessionKey: 'sk-stay-r9', sessionRef: 'sref-stay-r9', fileName: '留今日.m4a', startAtMillis: todayStart })
    let hwPhase: 'today' | 'yesterday22' | 'reentered' = 'today'
    let deletedPhase: 'present' | 'deleted' = 'present'
    recordingRealtimeSignals.setConnected(ACCOUNT, true)

    mocks.call.mockImplementation(async (op: string, params: Record<string, unknown>) => {
      if (op === 'recordings.calendar') return { days: [] }
      if (op === 'recordings.cache.read' || op === 'recordings.cache.calendar' || op === 'recordings.cache.surface-state') return null
      if (op === 'recordings.summary-model-config') return { options: [] }
      if (op === 'recordings.watch') {
        const pendingRefs = (params.pendingSessionRefs as string[] | undefined) ?? []
        const head: RecordingWatchItem[] = [stayItem]
        if (hwPhase === 'today') {
          head.push(makeWatchItem({ taskKey: 'hw-reenter', sessionKey: 'sk-hw-reenter', sessionRef: 'sref-hw-reenter', fileName: '复入跨午夜.m4a', startAtMillis: todayStart + 600_000 }))
        }
        if (deletedPhase === 'present') {
          head.push(makeWatchItem({ taskKey: 'stale-del', sessionKey: 'sk-stale-del', sessionRef: 'sref-stale-del', fileName: '已删勿复活.m4a', startAtMillis: todayStart + 1_200_000 }))
        }
        const extra: RecordingWatchItem[] = []
        const unavailableTaskKeys: string[] = []
        if (pendingRefs.includes('sref-hw-reenter')) {
          if (hwPhase === 'yesterday22') {
            extra.push(makeWatchItem({ taskKey: 'hw-reenter', sessionKey: 'sk-hw-reenter', sessionRef: 'sref-hw-reenter', fileName: '复入跨午夜.m4a', startAtMillis: yesterday22, endAtMillis: yesterday22 + 25 * 60_000 }))
          } else if (hwPhase === 'reentered') {
            extra.push(makeWatchItem({ taskKey: 'hw-reenter', sessionKey: 'sk-hw-reenter', sessionRef: 'sref-hw-reenter', fileName: '复入跨午夜.m4a', startAtMillis: yesterday2350, endAtMillis: today0015, captureEndToken: `${today0015}:stopped` }))
          }
        }
        if (pendingRefs.includes('sref-stale-del') && deletedPhase === 'deleted') {
          unavailableTaskKeys.push('stale-del')
        }
        return {
          items: [...head, ...extra], headCount: head.length, nextCursor: '', realtimeInvalidation: true,
          ...(unavailableTaskKeys.length > 0 ? { unavailableTaskKeys } : {}),
        }
      }
      if (op === 'recordings.day') return makeDayResponse([makeTranscriptItem('u-s', 'sk-stay-r9', '留今日句')], 'v-reenter')
      if (op === 'recordings.day.overview') return { viewRef: 'v-reenter', items: [] }
      if (op === 'recordings.import.list') return { items: [], owner: { state: 'available', hasMore: false } }
      if (op === 'recordings.delivery.page') return { items: [], offset: 0, hasMore: false }
      if (op === 'recordings.import.history') {
        const items: PublicRecordingImportHistoryItem[] = []
        if (hwPhase === 'reentered') {
          items.push({
            taskKey: 'hw-reenter', sessionRef: 'sref-hw-reenter', ownership: 'self', fileName: '复入跨午夜.m4a',
            fileSize: 3 * 1024 * 1024, parsedSize: 3 * 1024 * 1024, durationMillis: 300_000,
            startAtMillis: yesterday2350, endAtMillis: yesterday2350 + 5 * 60_000,
            progress: null, status: 'completed', statusDetail: '已完成', createdAtMillis: yesterday2350, updatedAtMillis: today0015,
            delivery: {
              registeredSources: 1, receivedSources: 1, receivedBytes: 3 * 1024 * 1024,
              expectedSources: 1, expectedBytes: 3 * 1024 * 1024, endReceived: true, intakeClosed: true, coverage: 'complete',
              captureStartAt: yesterday2350, captureEndAt: today0015, displayEndAt: today0015,
              audioDurationMs: 300_000, durationFinal: true,
            },
          })
        }
        // Stale history still lists `stale-del` even after deletion!
        items.push({
          taskKey: 'stale-del', sessionRef: 'sref-stale-del', ownership: 'self', fileName: '已删勿复活.m4a',
          fileSize: 1024 * 1024, parsedSize: 1024 * 1024, durationMillis: 60_000,
          startAtMillis: todayStart + 1_200_000, endAtMillis: todayStart + 1_260_000,
          progress: null, status: 'completed', statusDetail: '已完成', createdAtMillis: todayStart + 1_200_000, updatedAtMillis: todayStart + 1_260_000,
        })
        return { items, offset: 0, hasMore: false }
      }
      if (op === 'recordings.files.storage') return { items: [] }
      return {}
    })

    await act(async () => {
      root.render(<ArkmeRecordingSurface onOpenRecordingImport={() => {}} recordingRefreshRevision={0} />)
      await vi.advanceTimersByTimeAsync(150)
    })
    const filesTab = [...host.querySelectorAll('button')].find(btn => btn.textContent?.includes('音频文件'))!
    await act(async () => { filesTab.click(); await vi.advanceTimersByTimeAsync(150) })
    expect(host.querySelector('[data-recording-file-key="hw-reenter"]')).not.toBeNull()
    expect(host.querySelector('[data-recording-file-key="stale-del"]')).not.toBeNull()

    // 1) Move hw-reenter to yesterday 22:00 AND delete stale-del -> both confirmed removed!
    hwPhase = 'yesterday22'
    deletedPhase = 'deleted'
    await act(async () => {
      recordingRealtimeSignals.wake(ACCOUNT, 'recording_day_changed')
      await vi.advanceTimersByTimeAsync(450)
    })
    expect(host.querySelector('[data-recording-file-key="hw-reenter"]')).toBeNull()
    expect(host.querySelector('[data-recording-file-key="stale-del"]')).toBeNull()

    // 2) Move hw-reenter to yesterday 23:50 with physical seal spanning into today 00:15 ->
    //    history discovery + batch-get verification unblocks hw-reenter while stale-del stays permanently hidden!
    hwPhase = 'reentered'
    await act(async () => {
      recordingRealtimeSignals.wake(ACCOUNT, 'recording_day_changed')
      await vi.advanceTimersByTimeAsync(500)
    })
    expect(host.querySelector('[data-recording-file-key="hw-reenter"]')).not.toBeNull()
    expect(host.querySelector('[data-recording-file-key="stale-del"]')).toBeNull()
  })

  it('does not abort an in-flight slow transcript refresh on continuous SSE wakes and coalesces pending wakes into one follow-up read', async () => {
    let dayVersion = 1
    let transcriptReads = 0
    let transcriptAborts = 0
    const pendingReads: Array<() => void> = []
    recordingRealtimeSignals.setConnected(ACCOUNT, true)

    mocks.call.mockImplementation(async (op: string, params: Record<string, unknown>, signal?: AbortSignal) => {
      if (op === 'recordings.calendar') return { days: [] }
      if (op === 'recordings.cache.read' || op === 'recordings.cache.calendar' || op === 'recordings.cache.surface-state') return null
      if (op === 'recordings.summary-model-config') return { options: [] }
      if (op === 'recordings.watch') {
        return {
          items: [makeWatchItem({ taskKey: 'slow-tx', sessionKey: 'sk-slow-tx', startAtMillis: DAY_STAMP + 9 * 3_600_000, ownerVersion: dayVersion })],
          headCount: 1, nextCursor: '', realtimeInvalidation: true,
        }
      }
      if (op === 'recordings.day') {
        const part = params.part as keyof ArkmeRecordingDay | undefined
        if (part === 'transcript' && dayVersion >= 2) {
          transcriptReads += 1
          const snapVer = dayVersion
          signal?.addEventListener('abort', () => { transcriptAborts += 1 })
          await new Promise<void>(resolve => { pendingReads.push(resolve) })
          const day = makeDayResponse([makeTranscriptItem(`u-slow-${snapVer}`, 'sk-slow-tx', `慢网版本${snapVer}正文`, 9 * 3_600_000)], `v-slow-${snapVer}`)
          return { dateStamp: day.dateStamp, totalDurationMillis: day.totalDurationMillis, transcript: day.transcript }
        }
        const day = makeDayResponse([makeTranscriptItem('u-slow-1', 'sk-slow-tx', '初始版本1正文', 9 * 3_600_000)], 'v-slow-1')
        return part ? { dateStamp: day.dateStamp, totalDurationMillis: day.totalDurationMillis, [part]: day[part] } : day
      }
      if (op === 'recordings.day.overview') return { viewRef: `v-slow-${dayVersion}`, items: [] }
      if (op === 'recordings.transcript.versions') return { versions: [] }
      if (op === 'recordings.entities') return { entities: [], pollable: false, version: 'v1' }
      return {}
    })

    await act(async () => {
      root.render(<ArkmeRecordingSurface onOpenRecordingImport={() => {}} recordingRefreshRevision={0} />)
      await vi.advanceTimersByTimeAsync(150)
    })
    expect(host.textContent).toContain('初始版本1正文')

    // Wake #1 starts slow transcript read #1 (version 2).
    dayVersion = 2
    await act(async () => {
      recordingRealtimeSignals.wake(ACCOUNT, 'recording_day_changed')
      await vi.advanceTimersByTimeAsync(300)
    })
    expect(transcriptReads).toBe(1)

    // Continuous SSE wakes #2 (version 3) and #3 (version 4) arrive while read #1 is still in flight ->
    // MUST NOT abort read #1!
    dayVersion = 3
    await act(async () => {
      recordingRealtimeSignals.wake(ACCOUNT, 'recording_day_changed')
      await vi.advanceTimersByTimeAsync(300)
    })
    dayVersion = 4
    await act(async () => {
      recordingRealtimeSignals.wake(ACCOUNT, 'recording_day_changed')
      await vi.advanceTimersByTimeAsync(300)
    })
    expect(transcriptAborts).toBe(0)
    expect(transcriptReads).toBe(1)

    // Read #1 resolves -> publishes version 2 AND coalesces wakes #2+#3 into ONE single follow-up read #2 (version 4)!
    await act(async () => {
      pendingReads.shift()?.()
      await vi.advanceTimersByTimeAsync(50)
    })
    expect(host.textContent).toContain('慢网版本2正文')
    expect(transcriptReads).toBe(2)

    await act(async () => {
      pendingReads.shift()?.()
      await vi.advanceTimersByTimeAsync(50)
    })
    expect(host.textContent).toContain('慢网版本4正文')
    expect(transcriptReads).toBe(2)
    expect(transcriptAborts).toBe(0)
  })

  it('reads fresh page 0 on every legacy 60s safety tick mid-deep-scan so newly sealed cross-midnight captures are never starved on large histories (Transcript & Files)', async () => {
    const oldHistoryRows = Array.from({ length: 150 }, (_, idx) => ({
      taskKey: `old-hist-${idx}`,
      sessionRef: `ref-old-${idx}`,
      ownership: 'self' as const,
      fileName: `旧历史-${idx}.m4a`,
      fileSizeBytes: 1024,
      startAtMillis: DAY_STAMP - (idx + 2) * 86_400_000,
      endAtMillis: DAY_STAMP - (idx + 2) * 86_400_000 + 60_000,
      progress: null,
      status: 'completed' as const,
      statusDetail: '已完成',
      createdAtMillis: DAY_STAMP - (idx + 2) * 86_400_000,
      updatedAtMillis: DAY_STAMP - (idx + 2) * 86_400_000 + 60_000,
    }))
    let brandNewAdded = false
    const brandNewCrossMidnight = {
      taskKey: 'brand-new-cross',
      sessionRef: 'ref-brand-new-cross',
      ownership: 'self' as const,
      fileName: '刚完成的跨午夜录音.m4a',
      fileSizeBytes: 4096,
      startAtMillis: DAY_STAMP - 10 * 60_000,
      endAtMillis: DAY_STAMP + 15 * 60_000,
      progress: null,
      status: 'completed' as const,
      statusDetail: '已完成',
      createdAtMillis: DAY_STAMP + 16 * 60_000,
      updatedAtMillis: DAY_STAMP + 16 * 60_000,
      delivery: {
        endReceived: true,
        coverage: 'complete' as const,
        captureStartAt: DAY_STAMP - 10 * 60_000,
        captureEndAt: DAY_STAMP + 15 * 60_000,
        displayEndAt: DAY_STAMP + 15 * 60_000,
        expectedBytes: 4096,
      },
    }
    const brandNewWatch = makeWatchItem({
      taskKey: 'brand-new-cross',
      sessionKey: 'sk-brand-new-cross',
      sessionRef: 'ref-brand-new-cross',
      fileName: '刚完成的跨午夜录音.m4a',
      startAtMillis: DAY_STAMP - 10 * 60_000,
      endAtMillis: DAY_STAMP + 15 * 60_000,
      status: 'completed',
      pending: false,
      readable: true,
    })
    const historyOffsets: number[] = []
    mocks.call.mockImplementation(async (op: string, params: Record<string, unknown>) => {
      if (op === 'recordings.calendar') return { days: [] }
      if (op === 'recordings.cache.read' || op === 'recordings.cache.calendar' || op === 'recordings.cache.surface-state') return null
      if (op === 'recordings.summary-model-config') return { options: [] }
      if (op === 'recordings.watch') {
        const refs = (params.pendingSessionRefs as string[] | undefined) ?? []
        if (brandNewAdded && refs.includes('ref-brand-new-cross')) {
          return { items: [brandNewWatch], headCount: 0, nextCursor: '', realtimeInvalidation: false }
        }
        return { items: [], headCount: 0, nextCursor: '', realtimeInvalidation: false }
      }
      if (op === 'recordings.delivery.page') return { items: [], hasMore: false, nextOffset: 0 }
      if (op === 'recordings.import.history') {
        const offset = Number(params.offset ?? 0)
        const limit = Number(params.limit ?? 50)
        historyOffsets.push(offset)
        const list = brandNewAdded ? [brandNewCrossMidnight, ...oldHistoryRows] : oldHistoryRows
        const slice = list.slice(offset, offset + limit)
        return { items: slice, hasMore: offset + slice.length < list.length, nextOffset: offset + slice.length }
      }
      if (op === 'recordings.day') {
        const items = brandNewAdded
          ? [makeTranscriptItem('u-brand-new', 'sk-brand-new-cross', '跨午夜最新转写已送达', 5 * 60_000)]
          : []
        const day = makeDayResponse(items, brandNewAdded ? 'v-new-cross' : 'v-empty', { state: brandNewAdded ? 'ready' : 'empty' })
        const part = params.part as keyof ArkmeRecordingDay | undefined
        return part ? { dateStamp: day.dateStamp, totalDurationMillis: day.totalDurationMillis, [part]: day[part] } : day
      }
      if (op === 'recordings.day.overview') return { viewRef: brandNewAdded ? 'v-new-cross' : 'v-empty', items: [] }
      if (op === 'recordings.transcript.versions') return { versions: [] }
      if (op === 'recordings.entities') return { entities: [], pollable: false, version: 'v1' }
      return {}
    })

    await act(async () => {
      root.render(<ArkmeRecordingSurface onOpenRecordingImport={() => {}} recordingRefreshRevision={0} />)
      await vi.advanceTimersByTimeAsync(150)
    })

    // First 60s legacy safety tick reads page 0 (offset=0) + 1 bounded deep step (offset=50), leaving cursor at offset=100!
    await act(async () => { await vi.advanceTimersByTimeAsync(62_500) })
    expect(historyOffsets).toContain(0)
    expect(historyOffsets).toContain(50)

    // Mid-deep-scan (cursor at 100 of 150), a brand-new cross-midnight capture finishes on page 0 ->
    // the VERY NEXT 60s safety tick MUST read fresh page 0 (offset=0) AND discover it immediately!
    brandNewAdded = true
    const offsetCountBefore = historyOffsets.length
    await act(async () => { await vi.advanceTimersByTimeAsync(62_500) })
    const secondTickOffsets = historyOffsets.slice(offsetCountBefore)
    expect(secondTickOffsets[0]).toBe(0)
    expect(host.textContent).toContain('跨午夜最新转写已送达')
  })

  it('detects a +1 min same-day start_at shift whose utterances remain inside the new interval via sessionStartAtMillis on first legacy sweep', async () => {
    const start6Before = DAY_STAMP + 8 * 3_600_000
    const start6After = start6Before + 60_000 // +1 min shift: 08:00-08:30 -> 08:01-08:31
    const end6Before = start6Before + 30 * 60_000
    const end6After = start6After + 30 * 60_000
    let transcriptRefreshed = false

    const makeRow = (n: number, start: number, end: number) => makeWatchItem({
      taskKey: `small-shift-${n}`,
      sessionKey: `sk-ss-${n}`,
      sessionRef: `ref-ss-${n}`,
      startAtMillis: start,
      endAtMillis: end,
    })
    const head5 = [
      makeRow(1, DAY_STAMP + 14 * 3_600_000, DAY_STAMP + 14 * 3_600_000 + 60_000),
      makeRow(2, DAY_STAMP + 13 * 3_600_000, DAY_STAMP + 13 * 3_600_000 + 60_000),
      makeRow(3, DAY_STAMP + 12 * 3_600_000, DAY_STAMP + 12 * 3_600_000 + 60_000),
      makeRow(4, DAY_STAMP + 11 * 3_600_000, DAY_STAMP + 11 * 3_600_000 + 60_000),
      makeRow(5, DAY_STAMP + 10 * 3_600_000, DAY_STAMP + 10 * 3_600_000 + 60_000),
    ]
    const shifted6 = makeRow(6, start6After, end6After)
    // Utterances at 08:05-08:25 stay STRICTLY INSIDE BOTH [08:00, 08:30] and [08:01, 08:31]!
    const utt6Old = {
      ...makeTranscriptItem('u-ss-6', 'sk-ss-6', '第六段旧时间转写', 8 * 3_600_000 + 5 * 60_000),
      endAtMillis: DAY_STAMP + 8 * 3_600_000 + 25 * 60_000,
      sessionStartAtMillis: start6Before,
    }
    const utt6New = {
      ...makeTranscriptItem('u-ss-6-new', 'sk-ss-6', '第六段微小平移后最新正文', 8 * 3_600_000 + 6 * 60_000),
      endAtMillis: DAY_STAMP + 8 * 3_600_000 + 26 * 60_000,
      sessionStartAtMillis: start6After,
    }
    let transcriptCalls = 0
    mocks.call.mockImplementation(async (op: string, params: Record<string, unknown>) => {
      if (op === 'recordings.calendar') return { days: [] }
      if (op === 'recordings.cache.read' || op === 'recordings.cache.calendar' || op === 'recordings.cache.surface-state') return null
      if (op === 'recordings.summary-model-config') return { options: [] }
      if (op === 'recordings.delivery.page') return { items: [], hasMore: false, nextOffset: 0 }
      if (op === 'recordings.import.history') return { items: [], hasMore: false, nextOffset: 0 }
      if (op === 'recordings.watch') {
        if (params.cursor === 'p2') {
          return { items: [shifted6], headCount: 1, nextCursor: '', realtimeInvalidation: false }
        }
        return { items: head5, headCount: 5, nextCursor: 'p2', realtimeInvalidation: false }
      }
      if (op === 'recordings.day') {
        const part = params.part as keyof ArkmeRecordingDay | undefined
        if (part === 'transcript' || !part) {
          transcriptCalls += 1
          if (transcriptCalls >= 2) transcriptRefreshed = true
        }
        const rows = [transcriptRefreshed ? utt6New : utt6Old]
        const day = makeDayResponse(rows, transcriptRefreshed ? 'v-ss-2' : 'v-ss-1')
        day.transcript.nextCursor = 'more-pages'
        day.transcript.retainedSnapshot = true
        return part ? { dateStamp: day.dateStamp, totalDurationMillis: day.totalDurationMillis, [part]: day[part] } : day
      }
      if (op === 'recordings.day.overview') {
        return {
          viewRef: transcriptRefreshed ? 'v-ss-2' : 'v-ss-1',
          items: [
            ...head5.map((r, i) => ({
              itemId: `ov-h-${i}`, sessionKey: r.sessionKey, sessionStartAtMillis: r.startAtMillis,
              startAtMillis: r.startAtMillis + 1_000, endAtMillis: r.endAtMillis,
              speakerNumber: 1, speakerKey: 'spk-1', speakerColorIndex: 0, speakerLabel: '我', isSelf: true, isBackground: false, playable: true,
            })),
            {
              itemId: 'ov-6', sessionKey: 'sk-ss-6', sessionStartAtMillis: transcriptRefreshed ? start6After : start6Before,
              startAtMillis: (transcriptRefreshed ? utt6New : utt6Old).startAtMillis,
              endAtMillis: (transcriptRefreshed ? utt6New : utt6Old).endAtMillis,
              speakerNumber: 1, speakerKey: 'spk-1', speakerColorIndex: 0, speakerLabel: '我', isSelf: true, isBackground: false, playable: true,
            },
          ],
        }
      }
      if (op === 'recordings.transcript.versions') return { versions: [] }
      if (op === 'recordings.entities') return { entities: [], pollable: false, version: 'v1' }
      return {}
    })

    await act(async () => {
      root.render(<ArkmeRecordingSurface onOpenRecordingImport={() => {}} recordingRefreshRevision={0} />)
      await vi.advanceTimersByTimeAsync(150)
    })
    expect(host.textContent).toContain('第六段旧时间转写')

    // First 60s legacy continuation sweep sees shifted6 (startAtMillis = 08:01 != loaded sessionStartAtMillis 08:00) ->
    // refreshes transcript quietly with zero false "新录音已转写完成" notice!
    await act(async () => { await vi.advanceTimersByTimeAsync(61_000) })
    expect(host.textContent).toContain('第六段微小平移后最新正文')
    expect(host.textContent).not.toContain('新录音已转写完成')
  })

  it('jumps to the target session first utterance anchor (not overlapping earlier session start) and omits jump when another session occupies start_at without target utterances', async () => {
    const startA = DAY_STAMP + 8 * 3_600_000 // 08:00 (prefix recording, utterances 08:00-08:03)
    const startB = DAY_STAMP + 8 * 3_600_000 + 60_000 // 08:01 (overlapping new recording, first utterance at 08:05!)
    const uttBAnchor = DAY_STAMP + 8 * 3_600_000 + 5 * 60_000
    const startC = DAY_STAMP + 8 * 3_600_000 + 90_000 // 08:01:30 (overlaps A, no utterance in overview)

    const itemA = {
      ...makeTranscriptItem('u-ov-a', 'sk-ov-a', '前一段重叠录音正文', 8 * 3_600_000),
      endAtMillis: DAY_STAMP + 8 * 3_600_000 + 3 * 60_000,
      sessionStartAtMillis: startA,
    }
    const itemA2 = {
      ...makeTranscriptItem('u-ov-a2', 'sk-ov-a', '前一段续页正文', 8 * 3_600_000 + 4 * 60_000),
      endAtMillis: DAY_STAMP + 8 * 3_600_000 + 4 * 60_000 + 10_000,
      sessionStartAtMillis: startA,
    }
    const itemB = {
      ...makeTranscriptItem('u-ov-b', 'sk-ov-b', '目标新录音真实首句', 8 * 3_600_000 + 5 * 60_000),
      endAtMillis: DAY_STAMP + 8 * 3_600_000 + 6 * 60_000,
      sessionStartAtMillis: startB,
    }
    let watchItems: RecordingWatchItem[] = [
      makeWatchItem({ taskKey: 'ov-a', sessionKey: 'sk-ov-a', startAtMillis: startA, endAtMillis: startA + 3 * 60_000 }),
    ]
    let updatedOverview = false
    const seekTargets: number[] = []
    recordingRealtimeSignals.setConnected(ACCOUNT, true)

    mocks.call.mockImplementation(async (op: string, params: Record<string, unknown>) => {
      if (op === 'recordings.calendar') return { days: [] }
      if (op === 'recordings.cache.read' || op === 'recordings.cache.calendar' || op === 'recordings.cache.surface-state') return null
      if (op === 'recordings.summary-model-config') return { options: [] }
      if (op === 'recordings.delivery.page') return { items: [], hasMore: false, nextOffset: 0 }
      if (op === 'recordings.import.history') return { items: [], hasMore: false, nextOffset: 0 }
      if (op === 'recordings.watch') {
        return { items: [...watchItems], headCount: watchItems.length, nextCursor: '', realtimeInvalidation: true }
      }
      if (op === 'recordings.day') {
        const day = makeDayResponse([itemA], updatedOverview ? 'v-ov-2' : 'v-ov-1')
        day.transcript.nextCursor = 'more-pages'
        day.transcript.retainedSnapshot = true
        const part = params.part as keyof ArkmeRecordingDay | undefined
        return part ? { dateStamp: day.dateStamp, totalDurationMillis: day.totalDurationMillis, [part]: day[part] } : day
      }
      if (op === 'recordings.transcript.page') {
        const day = makeDayResponse([itemA2], updatedOverview ? 'v-ov-2' : 'v-ov-1')
        day.transcript.nextCursor = 'page-3'
        day.transcript.retainedSnapshot = true
        return day.transcript
      }
      if (op === 'recordings.day.overview') {
        const rows = updatedOverview
          ? [
              { ...itemA, textCount: itemA.text.length, textPreview: itemA.text },
              { ...itemA2, textCount: itemA2.text.length, textPreview: itemA2.text },
              { ...itemB, textCount: itemB.text.length, textPreview: itemB.text },
            ]
          : [{ ...itemA, textCount: itemA.text.length, textPreview: itemA.text }]
        return { viewRef: updatedOverview ? 'v-ov-2' : 'v-ov-1', items: rows }
      }
      if (op === 'recordings.transcript.seek') {
        seekTargets.push(Number(params.targetAtMillis))
        return { viewRef: 'v-ov-2', items: [itemB], prevCursor: '', nextCursor: '', focusItemId: itemB.itemId }
      }
      if (op === 'recordings.transcript.versions') return { versions: [] }
      if (op === 'recordings.entities') return { entities: [], pollable: false, version: 'v1' }
      return {}
    })

    await act(async () => {
      root.render(<ArkmeRecordingSurface onOpenRecordingImport={() => {}} recordingRefreshRevision={0} />)
      await vi.advanceTimersByTimeAsync(150)
    })

    // Arrive: ov-b (has utterance at 08:05) + ov-c (no utterance in overview, overlaps A at 08:01:30).
    updatedOverview = true
    watchItems = [
      watchItems[0]!,
      makeWatchItem({ taskKey: 'ov-b', sessionKey: 'sk-ov-b', fileName: '重叠新录音B.m4a', startAtMillis: startB, endAtMillis: startB + 10 * 60_000, readable: true }),
      makeWatchItem({ taskKey: 'ov-c', sessionKey: 'sk-ov-c', fileName: '重叠无句录音C.m4a', startAtMillis: startC, endAtMillis: startC + 10 * 60_000, readable: true }),
    ]
    await act(async () => {
      recordingRealtimeSignals.wake(ACCOUNT, 'recording_day_changed')
      await vi.advanceTimersByTimeAsync(350)
    })

    const noticeB = host.querySelector('[data-recording-watch-notice="ov-b"]')
    const noticeC = host.querySelector('[data-recording-watch-notice="ov-c"]')
    expect(noticeB?.textContent).toContain('跳至该段')
    expect(noticeC?.textContent).not.toContain('跳至该段')

    const jumpBtnB = [...(noticeB?.querySelectorAll('button') ?? [])].find(b => b.textContent === '跳至该段')!
    await act(async () => {
      jumpBtnB.click()
      await vi.advanceTimersByTimeAsync(150)
    })
    expect(seekTargets).toContain(uttBAnchor)
    expect(seekTargets).not.toContain(startB)
  })

  it('continues history deep-page cross-midnight discovery independently when active delivery endpoint persistently fails', async () => {
    const filler50 = Array.from({ length: 50 }, (_, idx) => ({
      taskKey: `hist-fill-${idx}`,
      sessionRef: `ref-hist-fill-${idx}`,
      ownership: 'self' as const,
      fileName: `旧历史-${idx}.m4a`,
      fileSizeBytes: 1024,
      startAtMillis: DAY_STAMP - (idx + 2) * 86_400_000,
      endAtMillis: DAY_STAMP - (idx + 2) * 86_400_000 + 60_000,
      progress: null,
      status: 'completed' as const,
      statusDetail: '已完成',
      createdAtMillis: DAY_STAMP - (idx + 2) * 86_400_000,
      updatedAtMillis: DAY_STAMP - (idx + 2) * 86_400_000 + 60_000,
    }))
    const page2CrossMidnight = {
      taskKey: 'hist-p2-cross',
      sessionRef: 'ref-hist-p2-cross',
      ownership: 'self' as const,
      fileName: '第二页跨午夜成品.m4a',
      fileSizeBytes: 4096,
      startAtMillis: DAY_STAMP - 10 * 60_000,
      endAtMillis: DAY_STAMP + 12 * 60_000,
      progress: null,
      status: 'completed' as const,
      statusDetail: '已完成',
      createdAtMillis: DAY_STAMP - 10 * 60_000,
      updatedAtMillis: DAY_STAMP + 12 * 60_000,
      delivery: {
        endReceived: true,
        coverage: 'complete' as const,
        captureStartAt: DAY_STAMP - 10 * 60_000,
        captureEndAt: DAY_STAMP + 12 * 60_000,
        displayEndAt: DAY_STAMP + 12 * 60_000,
        expectedBytes: 4096,
      },
    }
    const page2Watch = makeWatchItem({
      taskKey: 'hist-p2-cross',
      sessionKey: 'sk-hist-p2-cross',
      sessionRef: 'ref-hist-p2-cross',
      fileName: '第二页跨午夜成品.m4a',
      startAtMillis: DAY_STAMP - 10 * 60_000,
      endAtMillis: DAY_STAMP + 12 * 60_000,
      status: 'completed',
      pending: false,
      readable: true,
    })
    let discovered = false
    recordingRealtimeSignals.setConnected(ACCOUNT, true)

    mocks.call.mockImplementation(async (op: string, params: Record<string, unknown>) => {
      if (op === 'recordings.calendar') return { days: [] }
      if (op === 'recordings.cache.read' || op === 'recordings.cache.calendar' || op === 'recordings.cache.surface-state') return null
      if (op === 'recordings.summary-model-config') return { options: [] }
      if (op === 'recordings.delivery.page') {
        throw new Error('active delivery 503')
      }
      if (op === 'recordings.import.history') {
        const offset = Number(params.offset ?? 0)
        if (offset === 0) return { items: filler50, hasMore: true, nextOffset: 50 }
        return { items: [page2CrossMidnight], hasMore: false, nextOffset: 51 }
      }
      if (op === 'recordings.watch') {
        const refs = (params.pendingSessionRefs as string[] | undefined) ?? []
        if (refs.includes('ref-hist-p2-cross')) {
          discovered = true
          return { items: [page2Watch], headCount: 0, nextCursor: '', realtimeInvalidation: true }
        }
        return { items: [], headCount: 0, nextCursor: '', realtimeInvalidation: true }
      }
      if (op === 'recordings.day') {
        const items = discovered
          ? [makeTranscriptItem('u-p2-cross', 'sk-hist-p2-cross', '历史第二页跨午夜正文已恢复', 5 * 60_000)]
          : []
        const day = makeDayResponse(items, discovered ? 'v-p2-cross' : 'v-empty', { state: discovered ? 'ready' : 'empty' })
        const part = params.part as keyof ArkmeRecordingDay | undefined
        return part ? { dateStamp: day.dateStamp, totalDurationMillis: day.totalDurationMillis, [part]: day[part] } : day
      }
      if (op === 'recordings.day.overview') return { viewRef: discovered ? 'v-p2-cross' : 'v-empty', items: [] }
      if (op === 'recordings.transcript.versions') return { versions: [] }
      if (op === 'recordings.entities') return { entities: [], pollable: false, version: 'v1' }
      return {}
    })

    await act(async () => {
      root.render(<ArkmeRecordingSurface onOpenRecordingImport={() => {}} recordingRefreshRevision={0} />)
      await vi.advanceTimersByTimeAsync(150)
    })

    // Fire SSE wake while recordings.delivery.page keeps throwing 503 -> history scope MUST still
    // advance to offset=50 at +2s and discover page2CrossMidnight!
    await act(async () => {
      recordingRealtimeSignals.wake(ACCOUNT, 'recording_day_changed')
      await vi.advanceTimersByTimeAsync(300)
    })
    await act(async () => {
      await vi.advanceTimersByTimeAsync(2_400)
    })
    expect(discovered).toBe(true)
    expect(host.textContent).toContain('历史第二页跨午夜正文已恢复')
  })

  it('auto-recovers initial multi-page overview 503 and reconciles early-morning backfill discovered during initial-sweep without silently absorbing it', async () => {
    const head5 = Array.from({ length: 5 }, (_, idx) => makeWatchItem({
      taskKey: `ov503-h-${idx}`,
      sessionKey: `sk-ov503-h-${idx}`,
      sessionRef: `ref-ov503-h-${idx}`,
      startAtMillis: DAY_STAMP + (14 - idx) * 3_600_000,
      endAtMillis: DAY_STAMP + (14 - idx) * 3_600_000 + 60_000,
    }))
    const earlyBackfill = makeWatchItem({
      taskKey: 'ov503-early',
      sessionKey: 'sk-ov503-early',
      sessionRef: 'ref-ov503-early',
      fileName: '早间补传成品.m4a',
      startAtMillis: DAY_STAMP + 7 * 3_600_000,
      endAtMillis: DAY_STAMP + 7 * 3_600_000 + 60_000,
      readable: true,
      pending: false,
    })
    const prefixItem = {
      ...makeTranscriptItem('u-ov503-0', 'sk-ov503-h-0', '原有首页转写', 14 * 3_600_000),
      sessionStartAtMillis: head5[0]!.startAtMillis,
    }
    const earlyItem = {
      ...makeTranscriptItem('u-ov503-early', 'sk-ov503-early', '早间补传转写正文', 7 * 3_600_000),
      sessionStartAtMillis: earlyBackfill.startAtMillis,
    }
    let overviewDown = true
    let transcriptVersion = 1
    let transcriptCalls = 0

    mocks.call.mockImplementation(async (op: string, params: Record<string, unknown>) => {
      if (op === 'recordings.calendar') return { days: [] }
      if (op === 'recordings.cache.read' || op === 'recordings.cache.calendar' || op === 'recordings.cache.surface-state') return null
      if (op === 'recordings.summary-model-config') return { options: [] }
      if (op === 'recordings.delivery.page') return { items: [], hasMore: false, nextOffset: 0 }
      if (op === 'recordings.import.history') return { items: [], hasMore: false, nextOffset: 0 }
      if (op === 'recordings.watch') {
        if (params.cursor === 'p2') {
          return { items: [earlyBackfill], headCount: 1, nextCursor: '', realtimeInvalidation: false }
        }
        return { items: head5, headCount: 5, nextCursor: 'p2', realtimeInvalidation: false }
      }
      if (op === 'recordings.day') {
        const part = params.part as keyof ArkmeRecordingDay | undefined
        if (part === 'transcript' || !part) {
          transcriptCalls += 1
          if (transcriptCalls >= 2) transcriptVersion = 2
        }
        const rows = transcriptVersion >= 2 ? [earlyItem, prefixItem] : [prefixItem]
        const day = makeDayResponse(rows, `v-ov503-${transcriptVersion}`)
        day.transcript.nextCursor = 'more-pages'
        day.transcript.retainedSnapshot = true
        return part ? { dateStamp: day.dateStamp, totalDurationMillis: day.totalDurationMillis, [part]: day[part] } : day
      }
      if (op === 'recordings.transcript.page') {
        const tail = makeTranscriptItem('u-ov503-tail', 'sk-ov503-h-1', '第二页旧句', 15 * 3_600_000)
        const day = makeDayResponse([tail], `v-ov503-${transcriptVersion}`)
        day.transcript.nextCursor = ''
        day.transcript.retainedSnapshot = true
        return day.transcript
      }
      if (op === 'recordings.day.overview') {
        if (overviewDown) throw new Error('overview 503')
        const baseItems = head5.map((r, idx) => ({
          itemId: `ov503-i-${idx}`, sessionKey: r.sessionKey, sessionStartAtMillis: r.startAtMillis,
          startAtMillis: r.startAtMillis + 1_000, endAtMillis: r.endAtMillis,
          speakerNumber: 1, speakerKey: 'spk-1', speakerColorIndex: 0, speakerLabel: '我', isSelf: true, isBackground: false, playable: true,
        }))
        return {
          viewRef: `v-ov503-${transcriptVersion}`,
          items: transcriptVersion >= 2
            ? [{ ...earlyItem, textCount: earlyItem.text.length, textPreview: earlyItem.text }, ...baseItems]
            : baseItems,
        }
      }
      if (op === 'recordings.transcript.versions') return { versions: [] }
      if (op === 'recordings.entities') return { entities: [], pollable: false, version: 'v1' }
      return {}
    })

    await act(async () => {
      root.render(<ArkmeRecordingSurface onOpenRecordingImport={() => {}} recordingRefreshRevision={0} />)
      await vi.advanceTimersByTimeAsync(150)
    })
    expect(host.textContent).toContain('原有首页转写')

    // First legacy sweep runs at 60s WHILE overview is still returning 503 -> earlyBackfill is held in
    // pendingBaselineKeys instead of being permanently absorbed!
    await act(async () => { await vi.advanceTimersByTimeAsync(61_000) })

    // Overview recovers from 503 -> auto-recovery timer retries overview -> reconcileBaseline detects
    // missing earlyBackfill -> refreshes transcript and shows earlyItem!
    overviewDown = false
    await act(async () => { await vi.advanceTimersByTimeAsync(65_000) })
    expect(host.textContent).toContain('早间补传转写正文')
  })

  it('navigates across page boundary to an overlapping target session even when the prefix tail endAtMillis already exceeds target first utterance startAtMillis', async () => {
    const startA = DAY_STAMP + 8 * 3_600_000 // 08:00-08:03 (prefix tail itemA)
    const startB = DAY_STAMP + 8 * 3_600_000 + 60_000 // 08:01-08:02 (overlapping target on page 2!)
    const itemA = {
      ...makeTranscriptItem('u-lap-a', 'sk-lap-a', '前缀重叠尾句A', 8 * 3_600_000),
      endAtMillis: DAY_STAMP + 8 * 3_600_000 + 3 * 60_000,
      sessionStartAtMillis: startA,
    }
    const itemB = {
      ...makeTranscriptItem('u-lap-b', 'sk-lap-b', '跨页重叠目标首句B', 8 * 3_600_000 + 60_000),
      endAtMillis: DAY_STAMP + 8 * 3_600_000 + 2 * 60_000,
      sessionStartAtMillis: startB,
    }
    const itemA2 = {
      ...makeTranscriptItem('u-lap-a2', 'sk-lap-a', '续页更晚句A2', 8 * 3_600_000 + 4 * 60_000),
      endAtMillis: DAY_STAMP + 8 * 3_600_000 + 5 * 60_000,
      sessionStartAtMillis: startA,
    }
    let watchItems: RecordingWatchItem[] = [
      makeWatchItem({ taskKey: 'lap-a', sessionKey: 'sk-lap-a', startAtMillis: startA, endAtMillis: startA + 5 * 60_000 }),
    ]
    let arrived = false
    const seekCalls: number[] = []
    recordingRealtimeSignals.setConnected(ACCOUNT, true)

    mocks.call.mockImplementation(async (op: string, params: Record<string, unknown>) => {
      if (op === 'recordings.calendar') return { days: [] }
      if (op === 'recordings.cache.read' || op === 'recordings.cache.calendar' || op === 'recordings.cache.surface-state') return null
      if (op === 'recordings.summary-model-config') return { options: [] }
      if (op === 'recordings.delivery.page') return { items: [], hasMore: false, nextOffset: 0 }
      if (op === 'recordings.import.history') return { items: [], hasMore: false, nextOffset: 0 }
      if (op === 'recordings.watch') {
        return { items: [...watchItems], headCount: watchItems.length, nextCursor: '', realtimeInvalidation: true }
      }
      if (op === 'recordings.day') {
        const day = makeDayResponse([itemA], arrived ? 'v-lap-2' : 'v-lap-1')
        day.transcript.nextCursor = 'more-pages'
        day.transcript.retainedSnapshot = true
        const part = params.part as keyof ArkmeRecordingDay | undefined
        return part ? { dateStamp: day.dateStamp, totalDurationMillis: day.totalDurationMillis, [part]: day[part] } : day
      }
      if (op === 'recordings.transcript.page') {
        // Notice prefix restore loads itemA2 (at 08:04 > 08:00), leaving itemB outside prefix if on page 3;
        // for this test, page 2 only returns itemA2 on v-lap-2 restore while seek returns [itemA, itemB]!
        const day = makeDayResponse([itemA2], arrived ? 'v-lap-2' : 'v-lap-1')
        day.transcript.nextCursor = 'page-3'
        day.transcript.retainedSnapshot = true
        return day.transcript
      }
      if (op === 'recordings.day.overview') {
        const rows = arrived
          ? [
              { ...itemA, textCount: itemA.text.length, textPreview: itemA.text },
              { ...itemB, textCount: itemB.text.length, textPreview: itemB.text },
              { ...itemA2, textCount: itemA2.text.length, textPreview: itemA2.text },
            ]
          : [{ ...itemA, textCount: itemA.text.length, textPreview: itemA.text }]
        return { viewRef: arrived ? 'v-lap-2' : 'v-lap-1', items: rows }
      }
      if (op === 'recordings.transcript.seek') {
        seekCalls.push(Number(params.targetAtMillis))
        // Even if server focusItemId points to overlapping itemA, client MUST focus itemB (matching sessionKey/itemId)!
        return { viewRef: 'v-lap-2', items: [itemA, itemB], prevCursor: '', nextCursor: '', focusItemId: itemA.itemId }
      }
      if (op === 'recordings.transcript.versions') return { versions: [] }
      if (op === 'recordings.entities') return { entities: [], pollable: false, version: 'v1' }
      return {}
    })

    await act(async () => {
      root.render(<ArkmeRecordingSurface onOpenRecordingImport={() => {}} recordingRefreshRevision={0} />)
      await vi.advanceTimersByTimeAsync(150)
    })

    arrived = true
    watchItems = [
      watchItems[0]!,
      makeWatchItem({ taskKey: 'lap-b', sessionKey: 'sk-lap-b', fileName: '重叠目标录音B.m4a', startAtMillis: startB, endAtMillis: startB + 60_000, readable: true }),
    ]
    await act(async () => {
      recordingRealtimeSignals.wake(ACCOUNT, 'recording_day_changed')
      await vi.advanceTimersByTimeAsync(350)
    })

    const noticeB = host.querySelector('[data-recording-watch-notice="lap-b"]')
    expect(noticeB?.textContent).toContain('跳至该段')
    const jumpBtnB = [...(noticeB?.querySelectorAll('button') ?? [])].find(b => b.textContent === '跳至该段')!
    await act(async () => {
      jumpBtnB.click()
      await vi.advanceTimersByTimeAsync(150)
    })
    // MUST have issued seek (NOT falsely treated prefix [itemA 08:00-08:03, itemA2 08:04] as covering itemB 08:01)
    // and rendered/focused itemB!
    expect(seekCalls).toEqual([startB])
    expect(host.textContent).toContain('跨页重叠目标首句B')
  })

  it('does not starve offset=50 cross-midnight deep discovery under continuous 1/sec SSE wakes on both Transcript and Files tabs', async () => {
    const filler50 = Array.from({ length: 50 }, (_, idx) => ({
      taskKey: `cont-fill-${idx}`,
      sessionRef: `ref-cont-fill-${idx}`,
      ownership: 'self' as const,
      fileName: `填充历史-${idx}.m4a`,
      fileSizeBytes: 1024,
      startAtMillis: DAY_STAMP - (idx + 2) * 86_400_000,
      endAtMillis: DAY_STAMP - (idx + 2) * 86_400_000 + 60_000,
      progress: null,
      status: 'completed' as const,
      statusDetail: '已完成',
      createdAtMillis: DAY_STAMP - (idx + 2) * 86_400_000,
      updatedAtMillis: DAY_STAMP - (idx + 2) * 86_400_000 + 60_000,
    }))
    const targetCross = {
      taskKey: 'cont-p2-cross',
      sessionRef: 'ref-cont-p2-cross',
      ownership: 'self' as const,
      fileName: '持续唤醒下的第二页跨午夜.m4a',
      fileSizeBytes: 4096,
      startAtMillis: DAY_STAMP - 10 * 60_000,
      endAtMillis: DAY_STAMP + 15 * 60_000,
      progress: null,
      status: 'completed' as const,
      statusDetail: '已完成',
      createdAtMillis: DAY_STAMP - 10 * 60_000,
      updatedAtMillis: DAY_STAMP + 15 * 60_000,
      delivery: {
        endReceived: true,
        coverage: 'complete' as const,
        captureStartAt: DAY_STAMP - 10 * 60_000,
        captureEndAt: DAY_STAMP + 15 * 60_000,
        displayEndAt: DAY_STAMP + 15 * 60_000,
        expectedBytes: 4096,
      },
    }
    const targetWatch = makeWatchItem({
      taskKey: 'cont-p2-cross',
      sessionKey: 'sk-cont-p2-cross',
      sessionRef: 'ref-cont-p2-cross',
      fileName: '持续唤醒下的第二页跨午夜.m4a',
      startAtMillis: DAY_STAMP - 10 * 60_000,
      endAtMillis: DAY_STAMP + 15 * 60_000,
      status: 'completed',
      pending: false,
      readable: true,
    })

    const runScenario = async (openFilesTab: boolean) => {
      mocks.call.mockReset()
      recordingDayCache.clear()
      recordingRealtimeSignals.reset()
      recordingRealtimeSignals.setConnected(ACCOUNT, true)
      let found = false
      let historyDeepRead = false
      mocks.call.mockImplementation(async (op: string, params: Record<string, unknown>) => {
        if (op === 'recordings.calendar') return { days: [] }
        if (op === 'recordings.cache.read' || op === 'recordings.cache.calendar' || op === 'recordings.cache.surface-state') return null
        if (op === 'recordings.summary-model-config') return { options: [] }
        if (op === 'recordings.import.list') return { items: [] }
        if (op === 'recordings.delivery.page') return { items: [], hasMore: false, nextOffset: 0 }
        if (op === 'recordings.import.history') {
          const offset = Number(params.offset ?? 0)
          if (offset === 0) return { items: filler50, hasMore: true, nextOffset: 50 }
          historyDeepRead = true
          return { items: [targetCross], hasMore: false, nextOffset: 51 }
        }
        if (op === 'recordings.watch') {
          const refs = (params.pendingSessionRefs as string[] | undefined) ?? []
          if (refs.includes('ref-cont-p2-cross')) {
            found = true
            return { items: [targetWatch], headCount: 0, nextCursor: '', realtimeInvalidation: true }
          }
          return { items: [], headCount: 0, nextCursor: '', realtimeInvalidation: true }
        }
        if (op === 'recordings.day') {
          const items = found
            ? [makeTranscriptItem('u-cont-cross', 'sk-cont-p2-cross', '持续唤醒仍能发现第二页', 5 * 60_000)]
            : []
          const day = makeDayResponse(items, found ? 'v-cont-2' : 'v-cont-1')
          const part = params.part as keyof ArkmeRecordingDay | undefined
          return part ? { dateStamp: day.dateStamp, totalDurationMillis: day.totalDurationMillis, [part]: day[part] } : day
        }
        if (op === 'recordings.day.overview') return { viewRef: found ? 'v-cont-2' : 'v-cont-1', items: [] }
        if (op === 'recordings.transcript.versions') return { versions: [] }
        if (op === 'recordings.entities') return { entities: [], pollable: false, version: 'v1' }
        return {}
      })

      await act(async () => {
        root.render(<ArkmeRecordingSurface onOpenRecordingImport={() => {}} recordingRefreshRevision={0} />)
        await vi.advanceTimersByTimeAsync(150)
      })
      if (openFilesTab) {
        // Ensure a non-empty day isn't hiding files tab trigger; click Files tab if present.
        const filesBtn = [...host.querySelectorAll('button')].find(btn => btn.textContent?.includes('音频文件'))
        if (filesBtn) {
          await act(async () => { filesBtn.click(); await vi.advanceTimersByTimeAsync(150) })
        }
      }
      // Fire continuous SSE wakes EVERY 900ms for 5 seconds!
      for (let i = 0; i < 6; i += 1) {
        await act(async () => {
          recordingRealtimeSignals.wake(ACCOUNT, 'recording_day_changed')
          await vi.advanceTimersByTimeAsync(900)
        })
      }
      expect(historyDeepRead).toBe(true)
      expect(found).toBe(true)
      await act(async () => { root.unmount() })
      root = createRoot(host)
    }

    await runScenario(false)
    await runScenario(true)
  })

  it('auto-recovers V2 multi-page overview after 503 even when V1 overview remains displayed, with zero new SSE wakes', async () => {
    const start1 = DAY_STAMP + 9 * 3_600_000
    const start2 = DAY_STAMP + 15 * 3_600_000
    const item1 = {
      ...makeTranscriptItem('u-v12-1', 'sk-v12-1', '第一版已有正文', 9 * 3_600_000),
      sessionStartAtMillis: start1,
    }
    const item1b = {
      ...makeTranscriptItem('u-v12-1b', 'sk-v12-1', '第一版续页正文', 9 * 3_600_000 + 60_000),
      sessionStartAtMillis: start1,
    }
    const item2 = {
      ...makeTranscriptItem('u-v12-2', 'sk-v12-2', '第二版新增远端录音', 15 * 3_600_000),
      sessionStartAtMillis: start2,
    }
    let version = 1
    let v2OverviewFails = true
    let watchItems: RecordingWatchItem[] = [
      makeWatchItem({ taskKey: 'v12-1', sessionKey: 'sk-v12-1', startAtMillis: start1, endAtMillis: start1 + 120_000 }),
    ]
    recordingRealtimeSignals.setConnected(ACCOUNT, true)

    mocks.call.mockImplementation(async (op: string, params: Record<string, unknown>) => {
      if (op === 'recordings.calendar') return { days: [] }
      if (op === 'recordings.cache.read' || op === 'recordings.cache.calendar' || op === 'recordings.cache.surface-state') return null
      if (op === 'recordings.summary-model-config') return { options: [] }
      if (op === 'recordings.delivery.page') return { items: [], hasMore: false, nextOffset: 0 }
      if (op === 'recordings.import.history') return { items: [], hasMore: false, nextOffset: 0 }
      if (op === 'recordings.watch') return { items: [...watchItems], headCount: watchItems.length, nextCursor: '', realtimeInvalidation: true }
      if (op === 'recordings.day') {
        const day = makeDayResponse([item1], `v-v12-${version}`, { nextCursor: 'more-pages' })
        day.transcript.retainedSnapshot = true
        const part = params.part as keyof ArkmeRecordingDay | undefined
        return part ? { dateStamp: day.dateStamp, totalDurationMillis: day.totalDurationMillis, [part]: day[part] } : day
      }
      if (op === 'recordings.transcript.page') {
        const day = makeDayResponse([item1b], `v-v12-${version}`, { nextCursor: 'page-3' })
        day.transcript.retainedSnapshot = true
        return day.transcript
      }
      if (op === 'recordings.day.overview') {
        if (params.viewRef === 'v-v12-2' && v2OverviewFails) {
          throw new Error('v2 overview 503')
        }
        const rows = params.viewRef === 'v-v12-2'
          ? [
              { ...item1, textCount: item1.text.length, textPreview: item1.text },
              { ...item1b, textCount: item1b.text.length, textPreview: item1b.text },
              { ...item2, textCount: item2.text.length, textPreview: item2.text },
            ]
          : [{ ...item1, textCount: item1.text.length, textPreview: item1.text }]
        return { viewRef: String(params.viewRef), items: rows }
      }
      if (op === 'recordings.transcript.versions') return { versions: [] }
      if (op === 'recordings.entities') return { entities: [], pollable: false, version: 'v1' }
      return {}
    })

    await act(async () => {
      root.render(<ArkmeRecordingSurface onOpenRecordingImport={() => {}} recordingRefreshRevision={0} />)
      await vi.advanceTimersByTimeAsync(150)
    })

    // V2 arrives while V2 overview fails 503 -> V1 overview remains visually displayed, so "播放原音" for sk-v12-2 is not ready yet.
    version = 2
    watchItems = [
      watchItems[0]!,
      makeWatchItem({ taskKey: 'v12-2', sessionKey: 'sk-v12-2', fileName: '新录音V2.m4a', startAtMillis: start2, endAtMillis: start2 + 60_000, readable: true }),
    ]
    await act(async () => {
      recordingRealtimeSignals.wake(ACCOUNT, 'recording_day_changed')
      await vi.advanceTimersByTimeAsync(400)
    })
    const noticeBefore = host.querySelector('[data-recording-watch-notice="v12-2"]')
    expect(noticeBefore?.textContent).not.toContain('播放原音')

    // V2 overview recovers with ZERO new SSE wakes -> 5s recovery retry fetches V2 overview and lights up "播放原音"!
    v2OverviewFails = false
    await act(async () => { await vi.advanceTimersByTimeAsync(5_500) })
    const noticeAfter = host.querySelector('[data-recording-watch-notice="v12-2"]')
    expect(noticeAfter?.textContent).toContain('播放原音')
  })

  it('does not overwrite freshly edited non-head file ownership or start time with stale watch snapshot on legacy server', async () => {
    let sixthOwnership: 'self' | 'other' = 'self'
    let sixthStart = DAY_STAMP + 8 * 3_600_000
    const head5 = Array.from({ length: 5 }, (_, idx) => makeWatchItem({
      taskKey: `ed-h-${idx}`,
      sessionKey: `sk-ed-h-${idx}`,
      sessionRef: `ref-ed-h-${idx}`,
      fileName: `前五录音-${idx}.m4a`,
      startAtMillis: DAY_STAMP + (14 - idx) * 3_600_000,
      endAtMillis: DAY_STAMP + (14 - idx) * 3_600_000 + 60_000,
    }))
    const buildSixthWatch = () => makeWatchItem({
      taskKey: 'ed-6',
      sessionKey: 'sk-ed-6',
      sessionRef: 'ref-ed-6',
      fileName: '第六条成品.m4a',
      ownership: sixthOwnership,
      startAtMillis: sixthStart,
      endAtMillis: sixthStart + 60_000,
      ownerVersion: sixthOwnership === 'other' ? 2 : 1,
    })
    const buildHistory = () => [
      ...head5.map(i => ({
        taskKey: i.taskKey, sessionRef: i.sessionRef, ownership: i.ownership, fileName: i.fileName,
        fileSizeBytes: 2048, startAtMillis: i.startAtMillis, endAtMillis: i.endAtMillis,
        progress: null, status: 'completed' as const, statusDetail: '已完成',
        createdAtMillis: i.startAtMillis, updatedAtMillis: i.endAtMillis,
      })),
      {
        taskKey: 'ed-6', sessionRef: 'ref-ed-6', ownership: sixthOwnership, fileName: '第六条成品.m4a',
        fileSizeBytes: 4096, startAtMillis: sixthStart, endAtMillis: sixthStart + 60_000,
        progress: null, status: 'completed' as const, statusDetail: '已完成',
        createdAtMillis: sixthStart, updatedAtMillis: sixthStart + 60_000,
      },
    ]
    let watchRefreshedSixth = false
    mocks.call.mockImplementation(async (op: string, params: Record<string, unknown>) => {
      if (op === 'recordings.calendar') return { days: [] }
      if (op === 'recordings.cache.read' || op === 'recordings.cache.calendar' || op === 'recordings.cache.surface-state') return null
      if (op === 'recordings.summary-model-config') return { options: [] }
      if (op === 'recordings.import.list') return { items: [] }
      if (op === 'recordings.delivery.page') return { items: [], hasMore: false, nextOffset: 0 }
      if (op === 'recordings.import.history') {
        const rows = buildHistory()
        return { items: rows, hasMore: false, nextOffset: rows.length }
      }
      if (op === 'recordings.watch') {
        if (params.cursor === 'p2') {
          return { items: [buildSixthWatch()], headCount: 1, nextCursor: '', realtimeInvalidation: false }
        }
        const refs = (params.pendingSessionRefs as string[] | undefined) ?? []
        if (refs.includes('ref-ed-6')) {
          watchRefreshedSixth = true
          return { items: [...head5, buildSixthWatch()], headCount: 5, nextCursor: 'p2', realtimeInvalidation: false }
        }
        return { items: head5, headCount: 5, nextCursor: 'p2', realtimeInvalidation: false }
      }
      if (op === 'recordings.import.session.update-ownership') {
        sixthOwnership = params.ownership as 'self' | 'other'
        return { ok: true }
      }
      if (op === 'recordings.day') {
        const day = makeDayResponse([makeTranscriptItem('u-ed', 'sk-ed-h-0', '正文', 14 * 3_600_000)], 'v-ed')
        const part = params.part as keyof ArkmeRecordingDay | undefined
        return part ? { dateStamp: day.dateStamp, totalDurationMillis: day.totalDurationMillis, [part]: day[part] } : day
      }
      if (op === 'recordings.day.overview') return { viewRef: 'v-ed', items: [] }
      if (op === 'recordings.transcript.versions') return { versions: [] }
      if (op === 'recordings.entities') return { entities: [], pollable: false, version: 'v1' }
      return {}
    })

    await act(async () => {
      root.render(<ArkmeRecordingSurface onOpenRecordingImport={() => {}} recordingRefreshRevision={0} />)
      await vi.advanceTimersByTimeAsync(150)
    })
    // Advance 61s so legacy sweep absorbs ed-6 into watch.items!
    await act(async () => { await vi.advanceTimersByTimeAsync(61_000) })

    const filesTab = [...host.querySelectorAll('button')].find(btn => btn.textContent?.includes('音频文件'))!
    await act(async () => { filesTab.click(); await vi.advanceTimersByTimeAsync(150) })
    const row6 = host.querySelector('[data-recording-file-key="ed-6"]')
    expect(row6?.textContent).toContain('我的')

    // Open management menu for ed-6 and change ownership to 'other' ("他人").
    const menuBtn = row6!.querySelector<HTMLButtonElement>('button[aria-haspopup="menu"]')!
    await act(async () => { menuBtn.click(); await vi.advanceTimersByTimeAsync(50) })
    const editOwnerBtn = [...document.querySelectorAll<HTMLButtonElement>('button[role="menuitem"]')].find(b => b.textContent?.includes('修改数据归属'))!
    await act(async () => { editOwnerBtn.click(); await vi.advanceTimersByTimeAsync(50) })
    const select = document.querySelector<HTMLSelectElement>('select[aria-label="文件数据归属"]')!
    expect(select).not.toBeNull()
    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, 'value')!.set!.call(select, 'other')
      select.dispatchEvent(new Event('change', { bubbles: true }))
      await vi.advanceTimersByTimeAsync(20)
    })
    const saveBtn = [...document.querySelectorAll<HTMLButtonElement>('dialog button')].find(b => b.textContent === '保存')!
    await act(async () => { saveBtn.click(); await vi.advanceTimersByTimeAsync(300) })

    // Updated row MUST show "他人" (NOT overwritten by stale watch!) and watch MUST have done targeted refresh!
    expect(host.querySelector('[data-recording-file-key="ed-6"]')?.textContent).toContain('他人')
    expect(watchRefreshedSixth).toBe(true)
  })

  it('displays live cross-device watch notices and jump action while viewing a timeline seek window', async () => {
    const startEarly = DAY_STAMP + 9 * 3_600_000
    const startSeek = DAY_STAMP + 9 * 3_600_000 + 20 * 60_000
    const startNew = DAY_STAMP + 12 * 3_600_000
    const itemEarly = { ...makeTranscriptItem('u-sk-e', 'sk-sk-e', '上午正文', 9 * 3_600_000), sessionStartAtMillis: startEarly }
    const itemSeek = { ...makeTranscriptItem('u-sk-s', 'sk-sk-s', '傍晚定位窗口正文', 9 * 3_600_000 + 20 * 60_000), sessionStartAtMillis: startSeek }
    const itemNew = { ...makeTranscriptItem('u-sk-n', 'sk-sk-n', '午间跨端新录音正文', 12 * 3_600_000), sessionStartAtMillis: startNew }

    let watchItems: RecordingWatchItem[] = [
      makeWatchItem({ taskKey: 'sk-e', sessionKey: 'sk-sk-e', startAtMillis: startEarly, endAtMillis: startEarly + 60_000 }),
      makeWatchItem({ taskKey: 'sk-s', sessionKey: 'sk-sk-s', startAtMillis: startSeek, endAtMillis: startSeek + 60_000 }),
    ]
    let newCompleted = false
    const seekCalls: number[] = []
    recordingRealtimeSignals.setConnected(ACCOUNT, true)

    mocks.call.mockImplementation(async (op: string, params: Record<string, unknown>) => {
      if (op === 'recordings.calendar') return { days: [] }
      if (op === 'recordings.cache.read' || op === 'recordings.cache.calendar' || op === 'recordings.cache.surface-state') return null
      if (op === 'recordings.summary-model-config') return { options: [] }
      if (op === 'recordings.delivery.page') return { items: [], hasMore: false, nextOffset: 0 }
      if (op === 'recordings.import.history') return { items: [], hasMore: false, nextOffset: 0 }
      if (op === 'recordings.watch') return { items: [...watchItems], headCount: watchItems.length, nextCursor: '', realtimeInvalidation: true }
      if (op === 'recordings.day') {
        const day = makeDayResponse([itemEarly], newCompleted ? 'v-sk-2' : 'v-sk-1', { nextCursor: 'more-pages' })
        day.transcript.retainedSnapshot = true
        const part = params.part as keyof ArkmeRecordingDay | undefined
        return part ? { dateStamp: day.dateStamp, totalDurationMillis: day.totalDurationMillis, [part]: day[part] } : day
      }
      if (op === 'recordings.transcript.page') {
        const extra = makeTranscriptItem('u-sk-e2', 'sk-sk-e', '上午续页', 9 * 3_600_000 + 30_000)
        const day = makeDayResponse([extra], newCompleted ? 'v-sk-2' : 'v-sk-1', { nextCursor: 'page-3' })
        day.transcript.retainedSnapshot = true
        return day.transcript
      }
      if (op === 'recordings.day.overview') {
        const base = [
          { ...itemEarly, textCount: itemEarly.text.length, textPreview: itemEarly.text },
          { ...itemSeek, textCount: itemSeek.text.length, textPreview: itemSeek.text },
        ]
        if (newCompleted) base.push({ ...itemNew, textCount: itemNew.text.length, textPreview: itemNew.text })
        return { viewRef: newCompleted ? 'v-sk-2' : 'v-sk-1', items: base }
      }
      if (op === 'recordings.transcript.seek') {
        const targetAt = Number(params.targetAtMillis)
        seekCalls.push(targetAt)
        const targetItem = Math.abs(targetAt - startNew) < 60_000 ? itemNew : itemSeek
        return { viewRef: newCompleted ? 'v-sk-2' : 'v-sk-1', items: [targetItem], prevCursor: 'prev', nextCursor: '', focusItemId: targetItem.itemId }
      }
      if (op === 'recordings.transcript.versions') return { versions: [] }
      if (op === 'recordings.entities') return { entities: [], pollable: false, version: 'v1' }
      return {}
    })

    await act(async () => {
      root.render(<ArkmeRecordingSurface onOpenRecordingImport={() => {}} recordingRefreshRevision={0} />)
      await vi.advanceTimersByTimeAsync(150)
    })

    // Enter timeline seek window via overview scrollbar detail rail -> segment 1!
    const overviewBar = host.querySelector<HTMLElement>('[role="scrollbar"]')
    expect(overviewBar).not.toBeNull()
    await act(async () => {
      overviewBar!.focus()
      await vi.advanceTimersByTimeAsync(50)
    })
    const secondSegment = host.querySelector<HTMLButtonElement>('button[data-recording-segment-index="1"]')
    expect(secondSegment).not.toBeNull()
    await act(async () => { secondSegment!.click(); await vi.advanceTimersByTimeAsync(150) })
    expect(host.querySelector('[data-recording-seeked-transcript]')).not.toBeNull()
    expect(host.textContent).toContain('傍晚定位窗口正文')

    // 1) Cross-device pending upload arrives while user stays in seek window -> progress notice MUST be visible!
    watchItems = [
      ...watchItems,
      makeWatchItem({ taskKey: 'sk-new', sessionKey: 'sk-sk-n', fileName: '午间手机录音.m4a', startAtMillis: startNew, endAtMillis: startNew + 60_000, status: 'processing', statusDetail: '处理中 · 45%', progress: 0.45, pending: true, readable: false, ownerVersion: 1 }),
    ]
    await act(async () => {
      recordingRealtimeSignals.wake(ACCOUNT, 'recording_day_changed')
      await vi.advanceTimersByTimeAsync(350)
    })
    expect(host.querySelector('[data-recording-seeked-transcript]')).not.toBeNull()
    expect(host.querySelector('[data-recording-watch-notice="sk-new"]')?.textContent).toContain('处理中 · 45%')

    // 2) Cross-device upload finishes -> completion notice & "跳至该段" visible inside seek window; clicking jumps to itemNew!
    newCompleted = true
    watchItems = [
      watchItems[0]!,
      watchItems[1]!,
      makeWatchItem({ taskKey: 'sk-new', sessionKey: 'sk-sk-n', fileName: '午间手机录音.m4a', startAtMillis: startNew, endAtMillis: startNew + 60_000, status: 'completed', statusDetail: '已完成', pending: false, readable: true, ownerVersion: 2 }),
    ]
    await act(async () => {
      recordingRealtimeSignals.wake(ACCOUNT, 'recording_day_changed')
      await vi.advanceTimersByTimeAsync(350)
    })
    const completedNotice = host.querySelector('[data-recording-watch-notice="sk-new"]')
    expect(completedNotice?.textContent).toContain('新录音已转写完成')
    const jumpBtn = [...(completedNotice?.querySelectorAll('button') ?? [])].find(b => b.textContent === '跳至该段')!
    await act(async () => { jumpBtn.click(); await vi.advanceTimersByTimeAsync(150) })
    expect(host.textContent).toContain('午间跨端新录音正文')
  })

  it('reaches offset=50 active cross-midnight capture on Files tab under continuous SSE wakes even when page 0 has an unsealed pending upload', async () => {
    const unsealedP0 = {
      taskKey: 'unsealed-p0',
      sessionRef: 'ref-unsealed-p0',
      ownership: 'self' as const,
      fileName: '首页未封口上传.m4a',
      fileSizeBytes: 2048,
      startAtMillis: DAY_STAMP + 10 * 3_600_000,
      endAtMillis: DAY_STAMP + 10 * 3_600_000 + 60_000,
      progress: 0.2,
      status: 'processing' as const,
      statusDetail: '处理中 · 20%',
      createdAtMillis: DAY_STAMP + 10 * 3_600_000,
      updatedAtMillis: DAY_STAMP + 10 * 3_600_000 + 10_000,
      delivery: {
        endReceived: false,
        coverage: 'partial' as const,
        captureStartAt: DAY_STAMP + 10 * 3_600_000,
        captureEndAt: null,
        displayEndAt: DAY_STAMP + 10 * 3_600_000 + 60_000,
        expectedBytes: 2048,
      },
    }
    const filler49 = Array.from({ length: 49 }, (_, idx) => ({
      taskKey: `act-fill-${idx}`,
      sessionRef: `ref-act-fill-${idx}`,
      ownership: 'self' as const,
      fileName: `活动占位-${idx}.m4a`,
      fileSizeBytes: 1024,
      startAtMillis: DAY_STAMP - (idx + 2) * 86_400_000,
      endAtMillis: DAY_STAMP - (idx + 2) * 86_400_000 + 60_000,
      progress: 0.1,
      status: 'processing' as const,
      statusDetail: '处理中',
      createdAtMillis: DAY_STAMP - (idx + 2) * 86_400_000,
      updatedAtMillis: DAY_STAMP - (idx + 2) * 86_400_000 + 1_000,
    }))
    const page2ActiveCross = {
      taskKey: 'act-p2-cross',
      sessionRef: 'ref-act-p2-cross',
      ownership: 'self' as const,
      fileName: '第二页活动跨午夜.m4a',
      fileSizeBytes: 4096,
      startAtMillis: DAY_STAMP - 10 * 60_000,
      endAtMillis: DAY_STAMP + 12 * 60_000,
      progress: 0.5,
      status: 'processing' as const,
      statusDetail: '处理中 · 50%',
      createdAtMillis: DAY_STAMP - 10 * 60_000,
      updatedAtMillis: DAY_STAMP + 12 * 60_000,
      delivery: {
        endReceived: true,
        coverage: 'complete' as const,
        captureStartAt: DAY_STAMP - 10 * 60_000,
        captureEndAt: DAY_STAMP + 12 * 60_000,
        displayEndAt: DAY_STAMP + 12 * 60_000,
        expectedBytes: 4096,
      },
    }
    const watchUnsealed = makeWatchItem({
      taskKey: 'unsealed-p0',
      sessionKey: 'sk-unsealed-p0',
      sessionRef: 'ref-unsealed-p0',
      fileName: '首页未封口上传.m4a',
      startAtMillis: DAY_STAMP + 10 * 3_600_000,
      endAtMillis: DAY_STAMP + 10 * 3_600_000 + 60_000,
      status: 'processing',
      statusDetail: '处理中 · 20%',
      progress: 0.2,
      pending: true,
      readable: false,
    })
    const watchPage2Cross = makeWatchItem({
      taskKey: 'act-p2-cross',
      sessionKey: 'sk-act-p2-cross',
      sessionRef: 'ref-act-p2-cross',
      fileName: '第二页活动跨午夜.m4a',
      startAtMillis: DAY_STAMP - 10 * 60_000,
      endAtMillis: DAY_STAMP + 12 * 60_000,
      status: 'processing',
      statusDetail: '处理中 · 50%',
      progress: 0.5,
      pending: true,
      readable: false,
    })
    let foundPage2 = false
    const activeOffsets: number[] = []
    recordingRealtimeSignals.setConnected(ACCOUNT, true)

    mocks.call.mockImplementation(async (op: string, params: Record<string, unknown>) => {
      if (op === 'recordings.calendar') return { days: [] }
      if (op === 'recordings.cache.read' || op === 'recordings.cache.calendar' || op === 'recordings.cache.surface-state') return null
      if (op === 'recordings.summary-model-config') return { options: [] }
      if (op === 'recordings.import.list') return { items: [unsealedP0] }
      if (op === 'recordings.import.history') return { items: [], hasMore: false, nextOffset: 0 }
      if (op === 'recordings.delivery.page') {
        const offset = Number(params.offset ?? 0)
        activeOffsets.push(offset)
        if (offset === 0) return { items: [unsealedP0, ...filler49], hasMore: true, nextOffset: 50 }
        return { items: [page2ActiveCross], hasMore: false, nextOffset: 51 }
      }
      if (op === 'recordings.watch') {
        const refs = (params.pendingSessionRefs as string[] | undefined) ?? []
        if (refs.includes('ref-act-p2-cross')) {
          foundPage2 = true
          return { items: [watchUnsealed, watchPage2Cross], headCount: 1, nextCursor: '', realtimeInvalidation: true }
        }
        return { items: [watchUnsealed], headCount: 1, nextCursor: '', realtimeInvalidation: true }
      }
      if (op === 'recordings.day') {
        const day = makeDayResponse([makeTranscriptItem('u-u0', 'sk-unsealed-p0', '正文', 10 * 3_600_000)], 'v-u0')
        const part = params.part as keyof ArkmeRecordingDay | undefined
        return part ? { dateStamp: day.dateStamp, totalDurationMillis: day.totalDurationMillis, [part]: day[part] } : day
      }
      if (op === 'recordings.day.overview') return { viewRef: 'v-u0', items: [] }
      if (op === 'recordings.transcript.versions') return { versions: [] }
      if (op === 'recordings.entities') return { entities: [], pollable: false, version: 'v1' }
      return {}
    })

    await act(async () => {
      root.render(<ArkmeRecordingSurface onOpenRecordingImport={() => {}} recordingRefreshRevision={0} />)
      await vi.advanceTimersByTimeAsync(150)
    })
    const filesTab = [...host.querySelectorAll('button')].find(btn => btn.textContent?.includes('音频文件'))!
    await act(async () => { filesTab.click(); await vi.advanceTimersByTimeAsync(150) })

    // Continuous 900ms SSE wakes while page 0 has unsealed-p0 generating fresh targeted wakes every tick:
    // overdue deep-step MUST still query offset=50 and discover act-p2-cross!
    for (let i = 0; i < 6; i += 1) {
      await act(async () => {
        recordingRealtimeSignals.wake(ACCOUNT, 'recording_day_changed')
        await vi.advanceTimersByTimeAsync(900)
      })
    }
    expect(activeOffsets).toContain(50)
    expect(foundPage2).toBe(true)
    expect(host.querySelector('[data-recording-file-key="act-p2-cross"]')).not.toBeNull()
  })

  it('does not mask updated watch snapshot or hide play button when SSE wake arrives before update-ownership HTTP response resolves', async () => {
    let ownership: 'self' | 'other' = 'self'
    let ownerVersion = 1
    let resolveMutation: (() => void) | undefined
    const startAt = DAY_STAMP + 9 * 3_600_000
    const buildWatch = () => makeWatchItem({
      taskKey: 'race-edit-1',
      sessionKey: 'sk-race-edit-1',
      sessionRef: 'ref-race-edit-1',
      fileName: '竞态编辑音频.m4a',
      ownership,
      startAtMillis: startAt,
      endAtMillis: startAt + 60_000,
      ownerVersion,
      readable: true,
    })
    recordingRealtimeSignals.setConnected(ACCOUNT, true)

    mocks.call.mockImplementation(async (op: string, params: Record<string, unknown>) => {
      if (op === 'recordings.calendar') return { days: [] }
      if (op === 'recordings.cache.read' || op === 'recordings.cache.calendar' || op === 'recordings.cache.surface-state') return null
      if (op === 'recordings.summary-model-config') return { options: [] }
      if (op === 'recordings.import.list') return { items: [] }
      if (op === 'recordings.delivery.page') return { items: [], hasMore: false, nextOffset: 0 }
      if (op === 'recordings.import.history') {
        return {
          items: [{
            taskKey: 'race-edit-1', sessionRef: 'ref-race-edit-1', ownership, fileName: '竞态编辑音频.m4a',
            fileSizeBytes: 2048, startAtMillis: startAt, endAtMillis: startAt + 60_000,
            progress: null, status: 'completed', statusDetail: '已完成',
            createdAtMillis: startAt, updatedAtMillis: startAt + 60_000,
          }],
          hasMore: false,
          nextOffset: 1,
        }
      }
      if (op === 'recordings.watch') return { items: [buildWatch()], headCount: 1, nextCursor: '', realtimeInvalidation: true }
      if (op === 'recordings.import.session.update-ownership') {
        ownership = params.ownership as 'self' | 'other'
        ownerVersion = 2
        // Backend notifies SSE BEFORE returning HTTP 200!
        recordingRealtimeSignals.wake(ACCOUNT, 'recording_day_changed')
        await new Promise<void>(resolve => { resolveMutation = resolve })
        return { ok: true }
      }
      if (op === 'recordings.day') {
        const day = makeDayResponse([makeTranscriptItem('u-re-1', 'sk-race-edit-1', '可播放转写正文', 9 * 3_600_000)], 'v-re-1')
        const part = params.part as keyof ArkmeRecordingDay | undefined
        return part ? { dateStamp: day.dateStamp, totalDurationMillis: day.totalDurationMillis, [part]: day[part] } : day
      }
      if (op === 'recordings.day.overview') return { viewRef: 'v-re-1', items: [] }
      if (op === 'recordings.transcript.versions') return { versions: [] }
      if (op === 'recordings.entities') return { entities: [], pollable: false, version: 'v1' }
      return {}
    })

    await act(async () => {
      root.render(<ArkmeRecordingSurface onOpenRecordingImport={() => {}} recordingRefreshRevision={0} />)
      await vi.advanceTimersByTimeAsync(150)
    })
    const filesTab = [...host.querySelectorAll('button')].find(btn => btn.textContent?.includes('音频文件'))!
    await act(async () => { filesTab.click(); await vi.advanceTimersByTimeAsync(150) })

    const row = host.querySelector('[data-recording-file-key="race-edit-1"]')!
    expect(row.textContent).toContain('播放原音')
    const menuBtn = row.querySelector<HTMLButtonElement>('button[aria-haspopup="menu"]')!
    await act(async () => { menuBtn.click(); await vi.advanceTimersByTimeAsync(50) })
    const editOwnerBtn = [...document.querySelectorAll<HTMLButtonElement>('button[role="menuitem"]')].find(b => b.textContent?.includes('修改数据归属'))!
    await act(async () => { editOwnerBtn.click(); await vi.advanceTimersByTimeAsync(50) })
    const select = document.querySelector<HTMLSelectElement>('select[aria-label="文件数据归属"]')!
    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, 'value')!.set!.call(select, 'other')
      select.dispatchEvent(new Event('change', { bubbles: true }))
      await vi.advanceTimersByTimeAsync(20)
    })
    const saveBtn = [...document.querySelectorAll<HTMLButtonElement>('dialog button')].find(b => b.textContent === '保存')!
    // Click save -> SSE wake delivers ownerVersion=2 & ownership='other' BEFORE HTTP 200 resolves!
    await act(async () => {
      saveBtn.click()
      await vi.advanceTimersByTimeAsync(350)
    })
    await act(async () => {
      resolveMutation?.()
      await vi.advanceTimersByTimeAsync(350)
    })

    const updatedRow = host.querySelector('[data-recording-file-key="race-edit-1"]')!
    expect(updatedRow.textContent).toContain('他人')
    expect(updatedRow.textContent).toContain('播放原音')
  })

  it('reconciles located sentence window in-place on session updates/deletion, preserves deep-page playback during unrelated completion, and renders notices outside scroll pane', async () => {
    const startPrefix = DAY_STAMP + 8 * 3_600_000
    const startDeep = DAY_STAMP + 16 * 3_600_000
    const startOther = DAY_STAMP + 12 * 3_600_000
    const locTarget = { sessionId: 'sess-loc-d', childId: 'c1', itemIndex: 0, transcriptSource: 'system' as const, transcriptVersion: 'v-loc-init' }
    const locHash = await recordingSearchTargetHash(locTarget)
    const prefixItem = { ...makeTranscriptItem('u-loc-p', 'sk-loc-p', '上午首页正文', 8 * 3_600_000), sessionStartAtMillis: startPrefix }
    const deepItem1 = { ...makeTranscriptItem('u-loc-d1', 'sk-loc-d', '深页目标关键词原句', 16 * 3_600_000), sessionStartAtMillis: startDeep, searchIdentityHash: locHash }
    const deepItem2 = { ...makeTranscriptItem('u-loc-d2', 'sk-loc-d', '同会话新追加的完成正文', 16 * 3_600_000 + 20_000), sessionStartAtMillis: startDeep }

    let locatePhase: 'initial' | 'appended' | 'deleted' = 'initial'
    let dayVer = 1
    let watchItems: RecordingWatchItem[] = [
      makeWatchItem({ taskKey: 'loc-p', sessionKey: 'sk-loc-p', startAtMillis: startPrefix, endAtMillis: startPrefix + 60_000 }),
      makeWatchItem({ taskKey: 'loc-d', sessionKey: 'sk-loc-d', startAtMillis: startDeep, endAtMillis: startDeep + 60_000, status: 'partial', pending: false, readable: true, ownerVersion: 1 }),
    ]
    recordingRealtimeSignals.setConnected(ACCOUNT, true)

    // Stub HTMLAudioElement playback so we can verify playback stays active (not stopped!) across unrelated live refresh.
    let audioPlayCount = 0
    let audioPauseCount = 0
    const origAudio = globalThis.Audio
    class FakeAudio {
      currentTime = 0
      paused = true
      readyState = 4
      private readonly listeners = new Map<string, Set<() => void>>()
      constructor(readonly src: string) {}
      play = vi.fn(async () => {
        audioPlayCount += 1
        this.paused = false
        for (const fn of this.listeners.get('play') ?? []) fn()
      })
      pause = vi.fn(() => {
        audioPauseCount += 1
        this.paused = true
        for (const fn of this.listeners.get('pause') ?? []) fn()
      })
      load = vi.fn()
      addEventListener(type: string, fn: () => void) {
        const set = this.listeners.get(type) ?? new Set<() => void>()
        set.add(fn)
        this.listeners.set(type, set)
      }
      removeEventListener(type: string, fn: () => void) {
        this.listeners.get(type)?.delete(fn)
      }
    }
    // @ts-expect-error test audio stub
    globalThis.Audio = FakeAudio

    try {
      mocks.call.mockImplementation(async (op: string, params: Record<string, unknown>) => {
        if (op === 'recordings.calendar') return { days: [] }
        if (op === 'recordings.cache.read' || op === 'recordings.cache.calendar' || op === 'recordings.cache.surface-state') return null
        if (op === 'recordings.summary-model-config') return { options: [] }
        if (op === 'recordings.delivery.page') return { items: [], hasMore: false, nextOffset: 0 }
        if (op === 'recordings.import.history') return { items: [], hasMore: false, nextOffset: 0 }
        if (op === 'recordings.watch') return { items: [...watchItems], headCount: watchItems.length, nextCursor: '', realtimeInvalidation: true }
        if (op === 'recordings.day') {
          const day = makeDayResponse([prefixItem], `v-loc-${dayVer}`, { nextCursor: 'more-pages' })
          const part = params.part as keyof ArkmeRecordingDay | undefined
          return part ? { dateStamp: day.dateStamp, totalDurationMillis: day.totalDurationMillis, [part]: day[part] } : day
        }
        if (op === 'recordings.transcript.page') {
          const cursor = String(params.cursor ?? '')
          const pageIndex = cursor === 'more-pages' ? 2 : cursor.startsWith('page-') ? Number(cursor.slice(5)) : 2
          const extra = makeTranscriptItem(`u-loc-p${pageIndex}`, 'sk-loc-p', `上午第${pageIndex}页`, 8 * 3_600_000 + pageIndex * 30_000)
          const day = makeDayResponse([extra], `v-loc-${dayVer}`, { nextCursor: pageIndex < 6 ? `page-${pageIndex + 1}` : '' })
          return day.transcript
        }
        if (op === 'recordings.day.overview') {
          return { viewRef: `v-loc-${dayVer}`, items: [{ ...prefixItem, textCount: prefixItem.text.length, textPreview: prefixItem.text }] }
        }
        if (op === 'recordings.transcript.locate') {
          if (locatePhase === 'deleted') return null
          const items = locatePhase === 'appended' ? [deepItem1, deepItem2] : [deepItem1]
          return { focusItemId: deepItem1.itemId, items, revisions: { 'sk-loc-d': String(dayVer) } }
        }
        if (op === 'recordings.transcript.context') return { items: [], revisions: {} }
        if (op === 'recordings.playback.open') {
          return { playbackRef: 'pb-deep-1', mimeType: 'audio/mpeg', startOffsetMillis: 0, endOffsetMillis: 10_000 }
        }
        if (op === 'recordings.transcript.versions') return { versions: [] }
        if (op === 'recordings.entities') return { entities: [], pollable: false, version: 'v1' }
        return {}
      })

      arkmeUi.showRecordingTarget(DAY_STAMP, startDeep, locTarget, undefined, '关键词')
      await act(async () => {
        root.render(<ArkmeRecordingSurface onOpenRecordingImport={() => {}} recordingRefreshRevision={0} />)
        await vi.advanceTimersByTimeAsync(200)
      })
      expect(host.querySelector('[data-recording-located-transcript]')).not.toBeNull()
      expect(host.textContent).toContain('深页目标关键词原句')

      // Start playing the deep-page located utterance via double-click (ArkmeRecordingTranscriptRow onSelect).
      const locatedRow = host.querySelector<HTMLElement>('[data-recording-transcript-item="u-loc-d1"]')!
      await act(async () => {
        locatedRow.dispatchEvent(new MouseEvent('dblclick', { bubbles: true }))
        await vi.advanceTimersByTimeAsync(150)
      })
      expect(audioPlayCount).toBe(1)
      const pausesBeforeUnrelated = audioPauseCount

      // 1) Unrelated recording arrives & finishes -> playback MUST NOT stop, and watchNoticeStrip MUST sit
      //    OUTSIDE `[data-recording-day-pane]` so scroll pane items experience 0px layout shift!
      dayVer = 2
      watchItems = [
        ...watchItems,
        makeWatchItem({ taskKey: 'loc-other', sessionKey: 'sk-loc-other', fileName: '无关新录音.m4a', startAtMillis: startOther, endAtMillis: startOther + 60_000, readable: true, pending: false }),
      ]
      await act(async () => {
        recordingRealtimeSignals.wake(ACCOUNT, 'recording_day_changed')
        await vi.advanceTimersByTimeAsync(350)
      })
      expect(audioPauseCount).toBe(pausesBeforeUnrelated)
      const noticeStrip = host.querySelector('[data-recording-watch-notices]')
      const dayPane = host.querySelector('[data-recording-day-pane]')
      expect(noticeStrip).not.toBeNull()
      expect(dayPane?.contains(noticeStrip)).toBe(false)

      // 2) Located recording appends new utterance -> located window refreshes in-place with deepItem2!
      locatePhase = 'appended'
      dayVer = 3
      watchItems = [
        watchItems[0]!,
        makeWatchItem({ taskKey: 'loc-d', sessionKey: 'sk-loc-d', startAtMillis: startDeep, endAtMillis: startDeep + 60_000, status: 'completed', pending: false, readable: true, ownerVersion: 2 }),
        watchItems[2]!,
      ]
      await act(async () => {
        recordingRealtimeSignals.wake(ACCOUNT, 'recording_day_changed')
        await vi.advanceTimersByTimeAsync(350)
      })
      expect(host.textContent).toContain('同会话新追加的完成正文')
      expect(audioPauseCount).toBe(pausesBeforeUnrelated)

      // 3) Located recording is deleted cross-device -> stale located view clears cleanly to actionable missing notice!
      locatePhase = 'deleted'
      dayVer = 4
      watchItems = [watchItems[0]!, watchItems[2]!]
      await act(async () => {
        recordingRealtimeSignals.wake(ACCOUNT, 'recording_day_changed')
        await vi.advanceTimersByTimeAsync(350)
      })
      expect(host.querySelector('[data-recording-located-transcript]')).toBeNull()
      expect(host.textContent).toContain('该转写条目已更新或不可用，请重新搜索')
      expect(audioPauseCount).toBeGreaterThan(pausesBeforeUnrelated)
    } finally {
      arkmeUi.showRecordings()
      globalThis.Audio = origAudio
    }
  })

  it('enforces deep-page failure backoff on Transcript cross-midnight probe even under continuous 1/sec SSE wakes when page 0 keeps succeeding', async () => {
    const filler50 = Array.from({ length: 50 }, (_, idx) => ({
      taskKey: `bo-fill-${idx}`,
      sessionRef: `ref-bo-fill-${idx}`,
      ownership: 'self' as const,
      fileName: `退避填充-${idx}.m4a`,
      fileSizeBytes: 1024,
      startAtMillis: DAY_STAMP - (idx + 2) * 86_400_000,
      endAtMillis: DAY_STAMP - (idx + 2) * 86_400_000 + 60_000,
      progress: null,
      status: 'completed' as const,
      statusDetail: '已完成',
      createdAtMillis: DAY_STAMP - (idx + 2) * 86_400_000,
      updatedAtMillis: DAY_STAMP - (idx + 2) * 86_400_000 + 60_000,
    }))
    let deepAttempts = 0
    recordingRealtimeSignals.setConnected(ACCOUNT, true)

    mocks.call.mockImplementation(async (op: string, params: Record<string, unknown>) => {
      if (op === 'recordings.calendar') return { days: [] }
      if (op === 'recordings.cache.read' || op === 'recordings.cache.calendar' || op === 'recordings.cache.surface-state') return null
      if (op === 'recordings.summary-model-config') return { options: [] }
      if (op === 'recordings.delivery.page') return { items: [], hasMore: false, nextOffset: 0 }
      if (op === 'recordings.import.history') {
        const offset = Number(params.offset ?? 0)
        if (offset === 0) return { items: filler50, hasMore: true, nextOffset: 50 }
        deepAttempts += 1
        throw new Error('deep page 503')
      }
      if (op === 'recordings.watch') return { items: [], headCount: 0, nextCursor: '', realtimeInvalidation: true }
      if (op === 'recordings.day') {
        const day = makeDayResponse([], 'v-bo-empty')
        const part = params.part as keyof ArkmeRecordingDay | undefined
        return part ? { dateStamp: day.dateStamp, totalDurationMillis: day.totalDurationMillis, [part]: day[part] } : day
      }
      if (op === 'recordings.day.overview') return { viewRef: 'v-bo-empty', items: [] }
      if (op === 'recordings.transcript.versions') return { versions: [] }
      if (op === 'recordings.entities') return { entities: [], pollable: false, version: 'v1' }
      return {}
    })

    await act(async () => {
      root.render(<ArkmeRecordingSurface onOpenRecordingImport={() => {}} recordingRefreshRevision={0} />)
      await vi.advanceTimersByTimeAsync(150)
    })

    // Fire 10 consecutive 1/sec SSE wakes (10s total): page 0 succeeds every time, page 2 fails with 503 ->
    // MUST hit offset=50 AT MOST ONCE (15s backoff NEVER reset by page 0 success!).
    for (let i = 0; i < 10; i += 1) {
      await act(async () => {
        recordingRealtimeSignals.wake(ACCOUNT, 'recording_day_changed')
        await vi.advanceTimersByTimeAsync(1_000)
      })
    }
    expect(deepAttempts).toBe(1)
  })

  it('keeps healthy page-0 cross-midnight discovery working on Files tab when deep offset=50 persistently fails 503 (R14-F1)', async () => {
    const anchorFile = {
      taskKey: 'f1-anchor',
      sessionRef: 'ref-f1-anchor',
      ownership: 'self' as const,
      fileName: '今日已有录音.m4a',
      fileSizeBytes: 2048,
      startAtMillis: DAY_STAMP + 8 * 3_600_000,
      endAtMillis: DAY_STAMP + 8 * 3_600_000 + 60_000,
      progress: null,
      status: 'completed' as const,
      statusDetail: '已完成',
      createdAtMillis: DAY_STAMP + 8 * 3_600_000,
      updatedAtMillis: DAY_STAMP + 8 * 3_600_000 + 60_000,
    }
    const filler50 = [
      anchorFile,
      ...Array.from({ length: 49 }, (_, idx) => ({
        taskKey: `f1-fill-${idx}`,
        sessionRef: `ref-f1-fill-${idx}`,
        ownership: 'self' as const,
        fileName: `历史填充-${idx}.m4a`,
        fileSizeBytes: 1024,
        startAtMillis: DAY_STAMP - (idx + 3) * 86_400_000,
        endAtMillis: DAY_STAMP - (idx + 3) * 86_400_000 + 60_000,
        progress: null,
        status: 'completed' as const,
        statusDetail: '已完成',
        createdAtMillis: DAY_STAMP - (idx + 3) * 86_400_000,
        updatedAtMillis: DAY_STAMP - (idx + 3) * 86_400_000 + 60_000,
      })),
    ]
    const headCrossMidnight = {
      taskKey: 'f1-cross-head',
      sessionRef: 'ref-f1-cross-head',
      ownership: 'self' as const,
      fileName: '新跨日封口录音.m4a',
      fileSizeBytes: 4096,
      startAtMillis: DAY_STAMP - 600_000,
      endAtMillis: DAY_STAMP + 1_200_000,
      progress: null,
      status: 'completed' as const,
      statusDetail: '已完成',
      createdAtMillis: DAY_STAMP + 1_200_000,
      updatedAtMillis: DAY_STAMP + 1_200_000,
    }
    let headHasNewCrossDay = false
    let headReadsAfterFailure = 0
    let deepAttempts = 0
    recordingRealtimeSignals.setConnected(ACCOUNT, true)

    mocks.call.mockImplementation(async (op: string, params: Record<string, unknown>) => {
      if (op === 'recordings.calendar') return { days: [] }
      if (op === 'recordings.cache.read' || op === 'recordings.cache.calendar' || op === 'recordings.cache.surface-state') return null
      if (op === 'recordings.summary-model-config') return { options: [] }
      if (op === 'recordings.delivery.page') return { items: [], hasMore: false, nextOffset: 0 }
      if (op === 'recordings.import.list') return { items: [], hasMore: false }
      if (op === 'recordings.import.history') {
        const offset = Number(params.offset ?? 0)
        if (offset === 0) {
          if (deepAttempts > 0) headReadsAfterFailure += 1
          return {
            items: headHasNewCrossDay ? [headCrossMidnight, ...filler50.slice(0, 49)] : filler50,
            hasMore: true,
            nextOffset: 50,
          }
        }
        deepAttempts += 1
        throw new Error('history deep page 503')
      }
      if (op === 'recordings.watch') {
        const refs = Array.isArray(params.refs) ? params.refs as string[] : []
        const base = makeWatchItem({ taskKey: 'f1-anchor', sessionKey: 'sk-f1-anchor', fileName: '今日已有录音.m4a', startAtMillis: DAY_STAMP + 8 * 3_600_000, endAtMillis: DAY_STAMP + 8 * 3_600_000 + 60_000 })
        if (refs.includes('ref-f1-cross-head')) {
          return {
            items: [
              base,
              makeWatchItem({
                taskKey: 'f1-cross-head',
                sessionRef: 'ref-f1-cross-head',
                sessionKey: 'sk-f1-cross-head',
                fileName: '新跨日封口录音.m4a',
                startAtMillis: headCrossMidnight.startAtMillis,
                endAtMillis: headCrossMidnight.endAtMillis,
              }),
            ],
            headCount: 1,
            nextCursor: '',
            realtimeInvalidation: true,
          }
        }
        return { items: [base], headCount: 1, nextCursor: '', realtimeInvalidation: true }
      }
      if (op === 'recordings.day') {
        const item = makeTranscriptItem('u-f1-anchor', 'sk-f1-anchor', '上午原有内容', 8 * 3_600_000)
        const day = makeDayResponse([item], 'v-f1-1')
        const part = params.part as keyof ArkmeRecordingDay | undefined
        return part ? { dateStamp: day.dateStamp, totalDurationMillis: day.totalDurationMillis, [part]: day[part] } : day
      }
      if (op === 'recordings.day.overview') return { viewRef: 'v-f1-1', items: [] }
      if (op === 'recordings.transcript.versions') return { versions: [] }
      if (op === 'recordings.entities') return { entities: [], pollable: false, version: 'v1' }
      return {}
    })

    await act(async () => {
      root.render(<ArkmeRecordingSurface onOpenRecordingImport={() => {}} recordingRefreshRevision={0} />)
      await vi.advanceTimersByTimeAsync(150)
    })
    const filesTabBtn = [...host.querySelectorAll<HTMLButtonElement>('button')].find(b => b.textContent?.includes('音频文件'))!
    await act(async () => {
      filesTabBtn.click()
      await vi.advanceTimersByTimeAsync(150)
    })

    // First SSE wake reads page 0 (hasMore -> schedules deep-step at +2s), then deep offset=50 fails with 503.
    await act(async () => {
      recordingRealtimeSignals.wake(ACCOUNT, 'recording_day_changed')
      await vi.advanceTimersByTimeAsync(350)
    })
    await act(async () => {
      await vi.advanceTimersByTimeAsync(2_200)
    })
    expect(deepAttempts).toBeGreaterThanOrEqual(1)

    // While offset=50 is backed off after failing 503, a brand-new cross-midnight capture seals on page 0.
    // The next SSE wake MUST immediately read healthy page 0 and discover the new recording!
    headHasNewCrossDay = true
    const deepBeforeHeadWake = deepAttempts
    await act(async () => {
      recordingRealtimeSignals.wake(ACCOUNT, 'recording_day_changed')
      await vi.advanceTimersByTimeAsync(350)
    })
    expect(headReadsAfterFailure).toBeGreaterThanOrEqual(1)
    expect(deepAttempts).toBe(deepBeforeHeadWake)
    expect(host.textContent).toContain('新跨日封口录音.m4a')
  })

  it('reconciles deep-page seek window in-place and preserves playback when normal poll observes new snapshot before watch (R14-F2)', async () => {
    const startMorning = DAY_STAMP + 9 * 3_600_000
    const startEvening = DAY_STAMP + 9 * 3_600_000 + 20 * 60_000
    const morningProvisional = { ...makeTranscriptItem('u-f2-m1', 'sk-f2-m', '上午待识别原句', 9 * 3_600_000), speakerProvisional: true }
    const morningFormal = makeTranscriptItem('u-f2-m1', 'sk-f2-m', '上午正式原句', 9 * 3_600_000)
    const eveningV1 = makeTranscriptItem('u-f2-e1', 'sk-f2-e', '傍晚深页正在播放原句', 9 * 3_600_000 + 20 * 60_000)
    const eveningV2 = { ...eveningV1, text: '傍晚深页正在播放原句' }
    const eveningExtraV2 = makeTranscriptItem('u-f2-e2', 'sk-f2-e', '傍晚同页新到的跨端正文', 9 * 3_600_000 + 20 * 60_000 + 20_000)

    let serverVersion: 'v1' | 'v2' = 'v1'
    let watchPollCount = 0
    let seekCallCount = 0
    let audioPlayCount = 0
    let audioPauseCount = 0
    const origAudio = globalThis.Audio
    class FakeAudio {
      currentTime = 0
      paused = true
      readyState = 4
      private readonly listeners = new Map<string, Set<() => void>>()
      constructor(readonly src: string) {}
      play = vi.fn(async () => {
        audioPlayCount += 1
        this.paused = false
        for (const fn of this.listeners.get('play') ?? []) fn()
      })
      pause = vi.fn(() => {
        audioPauseCount += 1
        this.paused = true
        for (const fn of this.listeners.get('pause') ?? []) fn()
      })
      load = vi.fn()
      addEventListener(type: string, fn: () => void) {
        const set = this.listeners.get(type) ?? new Set<() => void>()
        set.add(fn)
        this.listeners.set(type, set)
      }
      removeEventListener(type: string, fn: () => void) {
        this.listeners.get(type)?.delete(fn)
      }
    }
    // @ts-expect-error test audio stub
    globalThis.Audio = FakeAudio

    try {
      // SSE disconnected + legacy server: watch polls every 10s, whereas normal provisional-speaker poll runs at 1.5s!
      recordingRealtimeSignals.setConnected(ACCOUNT, false)
      mocks.call.mockImplementation(async (op: string, params: Record<string, unknown>) => {
        if (op === 'recordings.calendar') return { days: [] }
        if (op === 'recordings.cache.read' || op === 'recordings.cache.calendar' || op === 'recordings.cache.surface-state') return null
        if (op === 'recordings.summary-model-config') return { options: [] }
        if (op === 'recordings.delivery.page') return { items: [], hasMore: false, nextOffset: 0 }
        if (op === 'recordings.import.history') return { items: [], hasMore: false, nextOffset: 0 }
        if (op === 'recordings.watch') {
          watchPollCount += 1
          return {
            items: [
              makeWatchItem({ taskKey: 'f2-m', sessionKey: 'sk-f2-m', startAtMillis: startMorning, endAtMillis: startMorning + 60_000 }),
              makeWatchItem({ taskKey: 'f2-e', sessionKey: 'sk-f2-e', startAtMillis: startEvening, endAtMillis: startEvening + 60_000 }),
            ],
            headCount: 2,
            nextCursor: '',
            realtimeInvalidation: false,
          }
        }
        if (op === 'recordings.day') {
          const item = serverVersion === 'v1' ? morningProvisional : morningFormal
          const day = makeDayResponse([item], `v-f2-${serverVersion}`, { nextCursor: 'more-pages' })
          day.transcript.retainedSnapshot = true
          const part = params.part as keyof ArkmeRecordingDay | undefined
          return part ? { dateStamp: day.dateStamp, totalDurationMillis: day.totalDurationMillis, [part]: day[part] } : day
        }
        if (op === 'recordings.transcript.page') {
          const extra = makeTranscriptItem('u-f2-m2', 'sk-f2-m', '上午第二页', 9 * 3_600_000 + 30_000)
          const page = makeDayResponse([extra], `v-f2-${serverVersion}`, { nextCursor: '' }).transcript
          page.retainedSnapshot = true
          return page
        }
        if (op === 'recordings.day.overview') {
          const items = [serverVersion === 'v1' ? morningProvisional : morningFormal, eveningV1]
          return {
            viewRef: `v-f2-${serverVersion}`,
            items: items.map(it => ({ ...it, textCount: it.text.length, textPreview: it.text })),
          }
        }
        if (op === 'recordings.transcript.seek') {
          seekCallCount += 1
          return {
            dateStamp: DAY_STAMP,
            transcriptSource: 'system',
            viewRef: `v-f2-${serverVersion}`,
            retainedSnapshot: true,
            items: serverVersion === 'v1' ? [eveningV1] : [eveningV2, eveningExtraV2],
            focusItemId: eveningV1.itemId,
            prevCursor: '',
            nextCursor: '',
            hasMoreBefore: false,
            hasMoreAfter: false,
          }
        }
        if (op === 'recordings.playback.open') {
          return { playbackRef: 'pb-f2-e1', mimeType: 'audio/mpeg', startOffsetMillis: 0, endOffsetMillis: 10_000 }
        }
        if (op === 'recordings.transcript.versions') return { versions: [] }
        if (op === 'recordings.entities') return { entities: [], pollable: false, version: 'v1' }
        return {}
      })

      await act(async () => {
        root.render(<ArkmeRecordingSurface onOpenRecordingImport={() => {}} recordingRefreshRevision={0} />)
        await vi.advanceTimersByTimeAsync(200)
      })
      expect(watchPollCount).toBe(1)

      // Enter evening seek window via timeline segment button and start playing u-f2-e1.
      const timelineTrack = host.querySelector<HTMLElement>('[role="scrollbar"]')!
      await act(async () => { timelineTrack.focus(); await vi.advanceTimersByTimeAsync(50) })
      const eveningBtn = host.querySelector<HTMLButtonElement>('button[data-recording-segment-index="1"]')!
      await act(async () => { eveningBtn.click(); await vi.advanceTimersByTimeAsync(150) })
      expect(host.querySelector('[data-recording-seeked-transcript]')).not.toBeNull()
      const seekRow = host.querySelector<HTMLElement>('[data-recording-transcript-item="u-f2-e1"]')!
      await act(async () => {
        seekRow.dispatchEvent(new MouseEvent('dblclick', { bubbles: true }))
        await vi.advanceTimersByTimeAsync(150)
      })
      expect(audioPlayCount).toBe(1)
      const pausesBeforePoll = audioPauseCount
      const seeksBeforePoll = seekCallCount

      // Server advances to v2 BEFORE watch's 10s poll; normal provisional-speaker poll runs at 1.5s!
      serverVersion = 'v2'
      await act(async () => {
        await vi.advanceTimersByTimeAsync(1_800)
      })

      // Watch has NOT polled again yet, normal poll observed v2 -> MUST keep seek window mounted,
      // re-seek in-place to v2, render new utterance, and NEVER stop deep-page playback!
      expect(watchPollCount).toBe(1)
      expect(seekCallCount).toBeGreaterThan(seeksBeforePoll)
      expect(host.querySelector('[data-recording-seeked-transcript]')).not.toBeNull()
      expect(host.textContent).toContain('傍晚同页新到的跨端正文')
      expect(audioPauseCount).toBe(pausesBeforePoll)
    } finally {
      globalThis.Audio = origAudio
    }
  })

  it('preserves multi-page scrolled context and playback in located window across unrelated completion (R14-F3)', async () => {
    const startPrefix = DAY_STAMP + 8 * 3_600_000
    const startFocus = DAY_STAMP + 16 * 3_600_000
    const locTarget = { sessionId: 'sess-f3-d', childId: 'c1', itemIndex: 0, transcriptSource: 'system' as const, transcriptVersion: 'v-f3-init' }
    const locHash = await recordingSearchTargetHash(locTarget)
    const prefixItem = makeTranscriptItem('u-f3-p', 'sk-f3-p', '上午首页正文', 8 * 3_600_000)
    const focusItem = { ...makeTranscriptItem('u-f3-0', 'sk-f3-d', '搜索定位关键词原句', 16 * 3_600_000), searchIdentityHash: locHash }
    const ctxPage1 = makeTranscriptItem('u-f3-1', 'sk-f3-d', '滚离原句第一续页内容', 16 * 3_600_000 + 30_000)
    const ctxPage2 = makeTranscriptItem('u-f3-2', 'sk-f3-d', '滚离原句第二续页内容', 16 * 3_600_000 + 90_000)
    const ctxPage3 = makeTranscriptItem('u-f3-3', 'sk-f3-d', '滚离原句第三续页正在播放', 16 * 3_600_000 + 150_000)
    const allContextRows = [ctxPage1, ctxPage2, ctxPage3]

    let dayVer = 1
    let watchItems: RecordingWatchItem[] = [
      makeWatchItem({ taskKey: 'f3-p', sessionKey: 'sk-f3-p', startAtMillis: startPrefix, endAtMillis: startPrefix + 60_000 }),
      makeWatchItem({ taskKey: 'f3-d', sessionKey: 'sk-f3-d', startAtMillis: startFocus, endAtMillis: startFocus + 240_000 }),
    ]
    recordingRealtimeSignals.setConnected(ACCOUNT, true)

    let audioPlayCount = 0
    let audioPauseCount = 0
    const origAudio = globalThis.Audio
    class FakeAudio {
      currentTime = 0
      paused = true
      readyState = 4
      private readonly listeners = new Map<string, Set<() => void>>()
      constructor(readonly src: string) {}
      play = vi.fn(async () => {
        audioPlayCount += 1
        this.paused = false
        for (const fn of this.listeners.get('play') ?? []) fn()
      })
      pause = vi.fn(() => {
        audioPauseCount += 1
        this.paused = true
        for (const fn of this.listeners.get('pause') ?? []) fn()
      })
      load = vi.fn()
      addEventListener(type: string, fn: () => void) {
        const set = this.listeners.get(type) ?? new Set<() => void>()
        set.add(fn)
        this.listeners.set(type, set)
      }
      removeEventListener(type: string, fn: () => void) {
        this.listeners.get(type)?.delete(fn)
      }
    }
    // @ts-expect-error test audio stub
    globalThis.Audio = FakeAudio

    try {
      mocks.call.mockImplementation(async (op: string, params: Record<string, unknown>) => {
        if (op === 'recordings.calendar') return { days: [] }
        if (op === 'recordings.cache.read' || op === 'recordings.cache.calendar' || op === 'recordings.cache.surface-state') return null
        if (op === 'recordings.summary-model-config') return { options: [] }
        if (op === 'recordings.delivery.page') return { items: [], hasMore: false, nextOffset: 0 }
        if (op === 'recordings.import.history') return { items: [], hasMore: false, nextOffset: 0 }
        if (op === 'recordings.watch') return { items: [...watchItems], headCount: watchItems.length, nextCursor: '', realtimeInvalidation: true }
        if (op === 'recordings.day') {
          const day = makeDayResponse([prefixItem], `v-f3-${dayVer}`, { nextCursor: 'more-pages' })
          const part = params.part as keyof ArkmeRecordingDay | undefined
          return part ? { dateStamp: day.dateStamp, totalDurationMillis: day.totalDurationMillis, [part]: day[part] } : day
        }
        if (op === 'recordings.transcript.page') {
          const cursor = String(params.cursor ?? '')
          const pageIdx = cursor === 'more-pages' ? 2 : Number(cursor.replace('p-', '')) || 2
          return makeDayResponse([makeTranscriptItem(`u-f3-p${pageIdx}`, 'sk-f3-p', `首页续页${pageIdx}`, 8 * 3_600_000 + pageIdx * 30_000)], `v-f3-${dayVer}`, { nextCursor: pageIdx < 5 ? `p-${pageIdx + 1}` : '' }).transcript
        }
        if (op === 'recordings.day.overview') return { viewRef: `v-f3-${dayVer}`, items: [] }
        if (op === 'recordings.transcript.locate') {
          // Real server only returns +/-15s seed around focusItem!
          return { focusItemId: focusItem.itemId, items: [focusItem], revisions: { 'sk-f3-d': String(dayVer) } }
        }
        if (op === 'recordings.transcript.context') {
          const startAt = Number(params.startAtMillis)
          const endAt = Number(params.endAtMillis)
          const items = allContextRows.filter(it => it.startAtMillis >= startAt && it.startAtMillis < endAt)
          return { items, revisions: { 'sk-f3-d': String(dayVer) } }
        }
        if (op === 'recordings.playback.open') {
          return { playbackRef: 'pb-f3-3', mimeType: 'audio/mpeg', startOffsetMillis: 0, endOffsetMillis: 10_000 }
        }
        if (op === 'recordings.transcript.versions') return { versions: [] }
        if (op === 'recordings.entities') return { entities: [], pollable: false, version: 'v1' }
        return {}
      })

      arkmeUi.showRecordingTarget(DAY_STAMP, startFocus, locTarget, undefined, '关键词')
      await act(async () => {
        root.render(<ArkmeRecordingSurface onOpenRecordingImport={() => {}} recordingRefreshRevision={0} />)
        await vi.advanceTimersByTimeAsync(200)
      })
      // Initial auto-load already loaded ctxPage1 (within +60s). Click "加载更晚的转写" twice to load ctxPage2 and ctxPage3!
      expect(host.textContent).toContain('滚离原句第一续页内容')
      for (let step = 0; step < 2; step += 1) {
        const loadMoreBtn = [...host.querySelectorAll<HTMLButtonElement>('button')].find(b => b.textContent?.includes('加载更晚的转写'))!
        await act(async () => {
          loadMoreBtn.click()
          await vi.advanceTimersByTimeAsync(150)
        })
      }
      expect(host.textContent).toContain('滚离原句第二续页内容')
      expect(host.textContent).toContain('滚离原句第三续页正在播放')

      // Start playing ctxPage3 (two pages past the focus seed!).
      const page3Row = host.querySelector<HTMLElement>('[data-recording-transcript-item="u-f3-3"]')!
      await act(async () => {
        page3Row.dispatchEvent(new MouseEvent('dblclick', { bubbles: true }))
        await vi.advanceTimersByTimeAsync(150)
      })
      expect(audioPlayCount).toBe(1)
      const pausesBeforeRefresh = audioPauseCount

      // Unrelated cross-device recording finishes -> day snapshot advances v1 -> v2!
      dayVer = 2
      watchItems = [
        ...watchItems,
        makeWatchItem({ taskKey: 'f3-other', sessionKey: 'sk-f3-other', fileName: '无关新录音.m4a', startAtMillis: DAY_STAMP + 12 * 3_600_000, endAtMillis: DAY_STAMP + 12 * 3_600_000 + 60_000 }),
      ]
      await act(async () => {
        recordingRealtimeSignals.wake(ACCOUNT, 'recording_day_changed')
        await vi.advanceTimersByTimeAsync(400)
      })

      // Context span MUST NOT collapse back to the 16:00 seed, AND playback on u-f3-3 MUST NOT stop!
      expect(host.textContent).toContain('滚离原句第一续页内容')
      expect(host.textContent).toContain('滚离原句第二续页内容')
      expect(host.textContent).toContain('滚离原句第三续页正在播放')
      expect(audioPauseCount).toBe(pausesBeforeRefresh)
    } finally {
      arkmeUi.showRecordings()
      globalThis.Audio = origAudio
    }
  })

  it('reconciles located window when V2 arrives mid-initial-locate and retries transient locate 503 without dropping V3 deletion (R14-F4)', async () => {
    const startPrefix = DAY_STAMP + 8 * 3_600_000
    const startDeep = DAY_STAMP + 16 * 3_600_000
    const locTarget = { sessionId: 'sess-f4-d', childId: 'c1', itemIndex: 0, transcriptSource: 'system' as const, transcriptVersion: 'v-f4-init' }
    const locHash = await recordingSearchTargetHash(locTarget)
    const prefixItem = makeTranscriptItem('u-f4-p', 'sk-f4-p', '上午保留正文', 8 * 3_600_000)
    const deepV1 = { ...makeTranscriptItem('u-f4-d1', 'sk-f4-d', '旧版定位关键词', 16 * 3_600_000), searchIdentityHash: locHash }
    const deepV2Append = makeTranscriptItem('u-f4-d2', 'sk-f4-d', '首次定位期间新到达的正文', 16 * 3_600_000 + 15_000)

    const initialLocateDeferred = Promise.withResolvers<unknown>()
    let locateCalls = 0
    let dayVer = 1
    let failNextLocateOnce = false
    let deletedSession = false
    let watchItems: RecordingWatchItem[] = [
      makeWatchItem({ taskKey: 'f4-p', sessionKey: 'sk-f4-p', startAtMillis: startPrefix, endAtMillis: startPrefix + 60_000 }),
      makeWatchItem({ taskKey: 'f4-d', sessionKey: 'sk-f4-d', startAtMillis: startDeep, endAtMillis: startDeep + 60_000, status: 'partial', pending: false, readable: true, ownerVersion: 1 }),
    ]
    recordingRealtimeSignals.setConnected(ACCOUNT, true)

    try {
      mocks.call.mockImplementation(async (op: string, params: Record<string, unknown>) => {
        if (op === 'recordings.calendar') return { days: [] }
        if (op === 'recordings.cache.read' || op === 'recordings.cache.calendar' || op === 'recordings.cache.surface-state') return null
        if (op === 'recordings.summary-model-config') return { options: [] }
        if (op === 'recordings.delivery.page') return { items: [], hasMore: false, nextOffset: 0 }
        if (op === 'recordings.import.history') return { items: [], hasMore: false, nextOffset: 0 }
        if (op === 'recordings.watch') return { items: [...watchItems], headCount: watchItems.length, nextCursor: '', realtimeInvalidation: true }
        if (op === 'recordings.day') {
          const day = makeDayResponse([prefixItem], `v-f4-${dayVer}`, { nextCursor: 'more-pages' })
          const part = params.part as keyof ArkmeRecordingDay | undefined
          return part ? { dateStamp: day.dateStamp, totalDurationMillis: day.totalDurationMillis, [part]: day[part] } : day
        }
        if (op === 'recordings.transcript.page') {
          const cursor = String(params.cursor ?? '')
          const pageIdx = cursor === 'more-pages' ? 2 : Number(cursor.replace('p-', '')) || 2
          return makeDayResponse([makeTranscriptItem(`u-f4-p${pageIdx}`, 'sk-f4-p', `首页续页${pageIdx}`, 8 * 3_600_000 + pageIdx * 30_000)], `v-f4-${dayVer}`, { nextCursor: pageIdx < 6 ? `p-${pageIdx + 1}` : '' }).transcript
        }
        if (op === 'recordings.day.overview') return { viewRef: `v-f4-${dayVer}`, items: [] }
        if (op === 'recordings.transcript.locate') {
          locateCalls += 1
          if (locateCalls === 1) return await initialLocateDeferred.promise
          if (failNextLocateOnce) {
            failNextLocateOnce = false
            throw new Error('locate transient 503')
          }
          if (deletedSession) return null
          return { focusItemId: deepV1.itemId, items: [deepV1, deepV2Append], revisions: { 'sk-f4-d': String(dayVer) } }
        }
        if (op === 'recordings.transcript.context') return { items: [], revisions: {} }
        if (op === 'recordings.transcript.versions') return { versions: [] }
        if (op === 'recordings.entities') return { entities: [], pollable: false, version: 'v1' }
        return {}
      })

      arkmeUi.showRecordingTarget(DAY_STAMP, startDeep, locTarget, undefined, '关键词')
      await act(async () => {
        root.render(<ArkmeRecordingSurface onOpenRecordingImport={() => {}} recordingRefreshRevision={0} />)
        await vi.advanceTimersByTimeAsync(200)
      })
      // Initial locate is still in-flight (loading) while day has loaded V1.
      expect(locateCalls).toBe(1)

      // V2 arrives BEFORE initial locate resolves!
      dayVer = 2
      watchItems = [
        watchItems[0]!,
        makeWatchItem({ taskKey: 'f4-d', sessionKey: 'sk-f4-d', startAtMillis: startDeep, endAtMillis: startDeep + 60_000, status: 'completed', pending: false, readable: true, ownerVersion: 2 }),
      ]
      await act(async () => {
        recordingRealtimeSignals.wake(ACCOUNT, 'recording_day_changed')
        await vi.advanceTimersByTimeAsync(350)
      })

      // Now initial locate resolves with stale V1 seed -> MUST detect V1 !== V2 and re-locate V2 immediately!
      await act(async () => {
        initialLocateDeferred.resolve({ focusItemId: deepV1.itemId, items: [deepV1], revisions: { 'sk-f4-d': '1' } })
        await vi.advanceTimersByTimeAsync(250)
      })
      expect(locateCalls).toBe(2)
      expect(host.textContent).toContain('首次定位期间新到达的正文')

      // Now located session is deleted cross-device (V3) while prefix recording stays readable;
      // the first background locate fails with transient 503 -> MUST NOT consume V3, MUST retry and clear to missing!
      deletedSession = true
      failNextLocateOnce = true
      dayVer = 3
      watchItems = [watchItems[0]!]
      await act(async () => {
        recordingRealtimeSignals.wake(ACCOUNT, 'recording_day_changed')
        await vi.advanceTimersByTimeAsync(350)
      })
      expect(locateCalls).toBe(3)
      // Still showing previous excerpt while waiting for retry (not prematurely dropped, not permanently stuck).
      expect(host.querySelector('[data-recording-located-transcript]')).not.toBeNull()

      // Bounded 2s backoff retry runs with ZERO new SSE wakes and resolves null -> missing notice!
      await act(async () => {
        await vi.advanceTimersByTimeAsync(2_200)
      })
      expect(locateCalls).toBe(4)
      expect(host.querySelector('[data-recording-located-transcript]')).toBeNull()
      expect(host.textContent).toContain('该转写条目已更新或不可用，请重新搜索')
    } finally {
      arkmeUi.showRecordings()
    }
  })

  it('auto-recovers failed coverage and metrics refreshes after empty day receives a completed cross-device recording without new watch revisions (R14-F6)', async () => {
    const startAt = DAY_STAMP + 9 * 3_600_000
    const completedItem = makeTranscriptItem('u-f6-1', 'sk-f6-1', '空日直接到达已完成录音', 9 * 3_600_000)
    let arrived = false
    let coverageFailRemaining = 0
    let metricsFailRemaining = 0
    let coverageCallsAfterArrival = 0
    let metricsCallsAfterArrival = 0
    recordingRealtimeSignals.setConnected(ACCOUNT, true)

    mocks.call.mockImplementation(async (op: string, params: Record<string, unknown>) => {
      if (op === 'recordings.calendar') return { days: [] }
      if (op === 'recordings.cache.read' || op === 'recordings.cache.calendar' || op === 'recordings.cache.surface-state') return null
      if (op === 'recordings.summary-model-config') return { options: [] }
      if (op === 'recordings.delivery.page') return { items: [], hasMore: false, nextOffset: 0 }
      if (op === 'recordings.import.history') return { items: [], hasMore: false, nextOffset: 0 }
      if (op === 'recordings.watch') {
        return {
          items: arrived
            ? [makeWatchItem({ taskKey: 'f6-1', sessionKey: 'sk-f6-1', startAtMillis: startAt, endAtMillis: startAt + 600_000 })]
            : [],
          headCount: arrived ? 1 : 0,
          nextCursor: '',
          realtimeInvalidation: true,
        }
      }
      if (op === 'recordings.day') {
        const part = params.part as keyof ArkmeRecordingDay | undefined
        if (part === 'coverage') {
          if (arrived) {
            coverageCallsAfterArrival += 1
            if (coverageFailRemaining > 0) {
              coverageFailRemaining -= 1
              throw new Error('coverage 503')
            }
          }
          return {
            dateStamp: DAY_STAMP,
            totalDurationMillis: arrived ? 600_000 : 0,
            coverage: {
              state: 'ready',
              intervals: arrived ? [{ startAtMillis: startAt, endAtMillis: startAt + 600_000, sourceLabel: '手机', status: 'saved' as const }] : [],
            },
          }
        }
        if (part === 'metrics') {
          if (arrived) {
            metricsCallsAfterArrival += 1
            if (metricsFailRemaining > 0) {
              metricsFailRemaining -= 1
              throw new Error('metrics 503')
            }
          }
          return {
            dateStamp: DAY_STAMP,
            metrics: arrived
              ? {
                  textCount: completedItem.text.length,
                  storage: {
                    bytes: 4 * 1024 * 1024,
                    archiveBytes: 4 * 1024 * 1024,
                    clipBytes: 0,
                    state: 'ready' as const,
                    confirmedCount: 1,
                    pendingCount: 0,
                    unknownCount: 0,
                  },
                  archiveBytes: 4 * 1024 * 1024,
                  archiveState: 'ready' as const,
                  confirmedCount: 1,
                  pendingCount: 0,
                  unknownCount: 0,
                  asrInputState: 'ready' as const,
                  asrInputDurationMillis: 600_000,
                  asrInputEstimatedCount: 0,
                  asrInputConfirmedCount: 1,
                  asrInputPendingCount: 0,
                  asrInputUnknownCount: 0,
                }
              : {
                  textCount: 0,
                  archiveBytes: 0,
                  archiveState: 'ready' as const,
                  confirmedCount: 0,
                  pendingCount: 0,
                  unknownCount: 0,
                  asrInputState: 'ready' as const,
                  asrInputDurationMillis: 0,
                  asrInputEstimatedCount: 0,
                  asrInputConfirmedCount: 0,
                  asrInputPendingCount: 0,
                  asrInputUnknownCount: 0,
                },
          }
        }
        const day = makeDayResponse(arrived ? [completedItem] : [], arrived ? 'v-f6-ready' : 'v-f6-empty')
        return day
      }
      if (op === 'recordings.day.overview') return { viewRef: arrived ? 'v-f6-ready' : 'v-f6-empty', items: [] }
      if (op === 'recordings.transcript.versions') return { versions: [] }
      if (op === 'recordings.entities') return { entities: [], pollable: false, version: 'v1' }
      return {}
    })

    await act(async () => {
      root.render(<ArkmeRecordingSurface onOpenRecordingImport={() => {}} recordingRefreshRevision={0} />)
      await vi.advanceTimersByTimeAsync(200)
    })
    expect(host.textContent).toContain('当天暂无录音')

    // Empty day directly receives a completed cross-device recording; BOTH coverage and metrics fail once with 503!
    arrived = true
    coverageFailRemaining = 1
    metricsFailRemaining = 1
    await act(async () => {
      recordingRealtimeSignals.wake(ACCOUNT, 'recording_day_changed')
      await vi.advanceTimersByTimeAsync(350)
    })
    expect(host.textContent).toContain('空日直接到达已完成录音')
    expect(coverageCallsAfterArrival).toBe(1)
    expect(metricsCallsAfterArrival).toBe(1)
    // Old metrics (0 B) still displayed while retrying.
    expect(host.textContent).not.toContain('4 MiB')

    // With ZERO further SSE wakes or watch revisions, bounded 2s backoff automatically retries & converges BOTH!
    await act(async () => {
      await vi.advanceTimersByTimeAsync(2_300)
    })
    expect(coverageCallsAfterArrival).toBe(2)
    expect(metricsCallsAfterArrival).toBe(2)
    expect(host.textContent).toContain('4 MiB')
    expect(host.textContent).toContain('10分0秒')
  })

  it('enforces bounded backoff on delayed background seek reconcile 503 and settles once on legacy empty-viewRef seek (R15-F1)', async () => {
    const startEarly = DAY_STAMP + 9 * 3_600_000
    const startSeek = DAY_STAMP + 9 * 3_600_000 + 20 * 60_000
    const itemEarly = makeTranscriptItem('u-r15f1-e', 'sk-r15f1-e', '上午正文', 9 * 3_600_000)
    const itemSeekV1 = makeTranscriptItem('u-r15f1-s1', 'sk-r15f1-s', '旧版直跳内容', 9 * 3_600_000 + 20 * 60_000)
    const itemSeekV2 = makeTranscriptItem('u-r15f1-s2', 'sk-r15f1-s', '旧后端空viewRef刷新内容', 9 * 3_600_000 + 20 * 60_000)

    let dayVer = 1
    let reconcileSeekCalls = 0
    let failRemaining = 1
    let watchItems: RecordingWatchItem[] = [
      makeWatchItem({ taskKey: 'r15f1-e', sessionKey: 'sk-r15f1-e', startAtMillis: startEarly, endAtMillis: startEarly + 60_000 }),
      makeWatchItem({ taskKey: 'r15f1-s', sessionKey: 'sk-r15f1-s', startAtMillis: startSeek, endAtMillis: startSeek + 60_000 }),
    ]
    recordingRealtimeSignals.setConnected(ACCOUNT, true)

    mocks.call.mockImplementation(async (op: string, params: Record<string, unknown>) => {
      if (op === 'recordings.calendar') return { days: [] }
      if (op === 'recordings.cache.read' || op === 'recordings.cache.calendar' || op === 'recordings.cache.surface-state') return null
      if (op === 'recordings.summary-model-config') return { options: [] }
      if (op === 'recordings.delivery.page') return { items: [], hasMore: false, nextOffset: 0 }
      if (op === 'recordings.import.history') return { items: [], hasMore: false, nextOffset: 0 }
      if (op === 'recordings.watch') return { items: [...watchItems], headCount: watchItems.length, nextCursor: '', realtimeInvalidation: true }
      if (op === 'recordings.day') {
        const day = makeDayResponse([itemEarly], `v-r15f1-${dayVer}`, { nextCursor: 'more-pages' })
        day.transcript.retainedSnapshot = true
        const part = params.part as keyof ArkmeRecordingDay | undefined
        return part ? { dateStamp: day.dateStamp, totalDurationMillis: day.totalDurationMillis, [part]: day[part] } : day
      }
      if (op === 'recordings.transcript.page') {
        const page = makeDayResponse([makeTranscriptItem('u-r15f1-e2', 'sk-r15f1-e', '上午第二页', 9 * 3_600_000 + 30_000)], `v-r15f1-${dayVer}`, { nextCursor: '' }).transcript
        page.retainedSnapshot = true
        return page
      }
      if (op === 'recordings.day.overview') {
        return {
          viewRef: `v-r15f1-${dayVer}`,
          items: [
            { ...itemEarly, textCount: itemEarly.text.length, textPreview: itemEarly.text },
            { ...itemSeekV1, textCount: itemSeekV1.text.length, textPreview: itemSeekV1.text },
          ],
        }
      }
      if (op === 'recordings.transcript.seek') {
        if (dayVer === 1) {
          return { dateStamp: DAY_STAMP, transcriptSource: 'system', viewRef: 'v-r15f1-1', items: [itemSeekV1], focusItemId: itemSeekV1.itemId, prevCursor: '', nextCursor: '', hasMoreBefore: false, hasMoreAfter: false }
        }
        reconcileSeekCalls += 1
        // Delayed async response across React render ticks!
        await new Promise(resolve => setTimeout(resolve, 100))
        if (failRemaining > 0) {
          failRemaining -= 1
          throw new Error('seek 503')
        }
        // Legacy time-slice fallback returns empty viewRef ''!
        return { dateStamp: DAY_STAMP, transcriptSource: 'system', viewRef: '', items: [itemSeekV2], focusItemId: itemSeekV2.itemId, prevCursor: '', nextCursor: '', hasMoreBefore: false, hasMoreAfter: false }
      }
      if (op === 'recordings.transcript.versions') return { versions: [] }
      if (op === 'recordings.entities') return { entities: [], pollable: false, version: 'v1' }
      return {}
    })

    await act(async () => {
      root.render(<ArkmeRecordingSurface onOpenRecordingImport={() => {}} recordingRefreshRevision={0} />)
      await vi.advanceTimersByTimeAsync(200)
    })
    const overviewBar = host.querySelector<HTMLElement>('[role="scrollbar"]')!
    await act(async () => { overviewBar.focus(); await vi.advanceTimersByTimeAsync(50) })
    const secondSeg = host.querySelector<HTMLButtonElement>('button[data-recording-segment-index="1"]')!
    await act(async () => { secondSeg.click(); await vi.advanceTimersByTimeAsync(150) })
    expect(host.textContent).toContain('旧版直跳内容')

    // Trigger V2 update -> first delayed reconcile fails 503!
    dayVer = 2
    watchItems = [
      ...watchItems,
      makeWatchItem({ taskKey: 'r15f1-new', sessionKey: 'sk-r15f1-new', startAtMillis: DAY_STAMP + 12 * 3_600_000, endAtMillis: DAY_STAMP + 12 * 3_600_000 + 60_000 }),
    ]
    await act(async () => {
      recordingRealtimeSignals.wake(ACCOUNT, 'recording_day_changed')
      await vi.advanceTimersByTimeAsync(500)
    })
    // Wait 1.2s (< 2s backoff): MUST NOT have retried yet (proves backoff wasn't bypassed by loading flip)!
    await act(async () => { await vi.advanceTimersByTimeAsync(1_200) })
    expect(reconcileSeekCalls).toBe(1)

    // Advance past 2s backoff -> retry succeeds with legacy empty viewRef '' and MUST NOT loop!
    await act(async () => { await vi.advanceTimersByTimeAsync(1_200) })
    expect(reconcileSeekCalls).toBe(2)
    expect(host.textContent).toContain('旧后端空viewRef刷新内容')

    await act(async () => { await vi.advanceTimersByTimeAsync(5_000) })
    expect(reconcileSeekCalls).toBe(2)
  })

  it('re-anchors slow background seek reconcile when user scrolls to a later continuation page mid-request (R15-F3)', async () => {
    const startEarly = DAY_STAMP + 9 * 3_600_000
    const startSeek = DAY_STAMP + 9 * 3_600_000 + 20 * 60_000
    const startLater = DAY_STAMP + 9 * 3_600_000 + 30 * 60_000
    const itemEarly = makeTranscriptItem('u-r15f3-e', 'sk-r15f3-e', '上午首页', 9 * 3_600_000)
    const itemSeek = makeTranscriptItem('u-r15f3-s', 'sk-r15f3-s', '09:20起始直跳页', 9 * 3_600_000 + 20 * 60_000)
    const itemLater = makeTranscriptItem('u-r15f3-later', 'sk-r15f3-s', '09:30用户新滚到的续页', 9 * 3_600_000 + 30 * 60_000)
    const itemLaterV2 = makeTranscriptItem('u-r15f3-later', 'sk-r15f3-s', '09:30续页刷新后新版', 9 * 3_600_000 + 30 * 60_000)

    let dayVer = 1
    const slowFirstReconcile = Promise.withResolvers<unknown>()
    const reconcileTargets: number[] = []
    let watchItems: RecordingWatchItem[] = [
      makeWatchItem({ taskKey: 'r15f3-e', sessionKey: 'sk-r15f3-e', startAtMillis: startEarly, endAtMillis: startEarly + 60_000 }),
      makeWatchItem({ taskKey: 'r15f3-s', sessionKey: 'sk-r15f3-s', startAtMillis: startSeek, endAtMillis: startLater + 60_000 }),
    ]
    recordingRealtimeSignals.setConnected(ACCOUNT, true)

    mocks.call.mockImplementation(async (op: string, params: Record<string, unknown>) => {
      if (op === 'recordings.calendar') return { days: [] }
      if (op === 'recordings.cache.read' || op === 'recordings.cache.calendar' || op === 'recordings.cache.surface-state') return null
      if (op === 'recordings.summary-model-config') return { options: [] }
      if (op === 'recordings.delivery.page') return { items: [], hasMore: false, nextOffset: 0 }
      if (op === 'recordings.import.history') return { items: [], hasMore: false, nextOffset: 0 }
      if (op === 'recordings.watch') return { items: [...watchItems], headCount: watchItems.length, nextCursor: '', realtimeInvalidation: true }
      if (op === 'recordings.day') {
        const day = makeDayResponse([itemEarly], `v-r15f3-${dayVer}`, { nextCursor: 'more-pages' })
        day.transcript.retainedSnapshot = true
        const part = params.part as keyof ArkmeRecordingDay | undefined
        return part ? { dateStamp: day.dateStamp, totalDurationMillis: day.totalDurationMillis, [part]: day[part] } : day
      }
      if (op === 'recordings.transcript.page') {
        const page = makeDayResponse([makeTranscriptItem('u-r15f3-e2', 'sk-r15f3-e', '上午第二页', 9 * 3_600_000 + 30_000)], `v-r15f3-${dayVer}`, { nextCursor: '' }).transcript
        page.retainedSnapshot = true
        return page
      }
      if (op === 'recordings.day.overview') {
        return {
          viewRef: `v-r15f3-${dayVer}`,
          items: [
            { ...itemEarly, textCount: itemEarly.text.length, textPreview: itemEarly.text },
            { ...itemSeek, textCount: itemSeek.text.length, textPreview: itemSeek.text },
          ],
        }
      }
      if (op === 'recordings.transcript.seek') {
        if (params.direction === 'after' && params.cursor === 'c-after-1') {
          return { dateStamp: DAY_STAMP, transcriptSource: 'system', viewRef: 'v-r15f3-1', items: [itemLater], prevCursor: '', nextCursor: '', hasMoreBefore: false, hasMoreAfter: false }
        }
        if (dayVer === 1) {
          return { dateStamp: DAY_STAMP, transcriptSource: 'system', viewRef: 'v-r15f3-1', items: [itemSeek], focusItemId: itemSeek.itemId, prevCursor: '', nextCursor: 'c-after-1', hasMoreBefore: false, hasMoreAfter: true }
        }
        const targetAt = Number(params.targetAtMillis)
        reconcileTargets.push(targetAt)
        if (reconcileTargets.length === 1) {
          return await slowFirstReconcile.promise
        }
        return { dateStamp: DAY_STAMP, transcriptSource: 'system', viewRef: 'v-r15f3-2', items: [itemLaterV2], focusItemId: itemLaterV2.itemId, prevCursor: 'c-prev-2', nextCursor: '', hasMoreBefore: true, hasMoreAfter: false }
      }
      if (op === 'recordings.transcript.versions') return { versions: [] }
      if (op === 'recordings.entities') return { entities: [], pollable: false, version: 'v1' }
      return {}
    })

    await act(async () => {
      root.render(<ArkmeRecordingSurface onOpenRecordingImport={() => {}} recordingRefreshRevision={0} />)
      await vi.advanceTimersByTimeAsync(200)
    })
    const overviewBar = host.querySelector<HTMLElement>('[role="scrollbar"]')!
    await act(async () => { overviewBar.focus(); await vi.advanceTimersByTimeAsync(50) })
    const secondSeg = host.querySelector<HTMLButtonElement>('button[data-recording-segment-index="1"]')!
    await act(async () => { secondSeg.click(); await vi.advanceTimersByTimeAsync(150) })
    expect(host.textContent).toContain('09:20起始直跳页')

    // Start slow background reconcile for V2 while user is still at 09:20.
    dayVer = 2
    watchItems = [
      ...watchItems,
      makeWatchItem({ taskKey: 'r15f3-new', sessionKey: 'sk-r15f3-new', startAtMillis: DAY_STAMP + 14 * 3_600_000, endAtMillis: DAY_STAMP + 14 * 3_600_000 + 60_000 }),
    ]
    await act(async () => {
      recordingRealtimeSignals.wake(ACCOUNT, 'recording_day_changed')
      await vi.advanceTimersByTimeAsync(350)
    })
    expect(reconcileTargets).toEqual([startSeek])

    // While slowFirstReconcile is STILL in-flight, user loads the next continuation page (09:30) and scrolls to it!
    const loadAfterBtn = [...host.querySelectorAll<HTMLButtonElement>('button')].find(b => b.textContent?.includes('加载更晚'))!
    await act(async () => { loadAfterBtn.click(); await vi.advanceTimersByTimeAsync(100) })
    expect(host.textContent).toContain('09:30用户新滚到的续页')

    // Simulate viewport positioned on 09:30 row (09:20 scrolled above viewport).
    const pane = host.querySelector<HTMLElement>('[data-recording-day-pane]')!
    pane.getBoundingClientRect = () => ({ top: 100, bottom: 500, left: 0, right: 600, width: 600, height: 400, x: 0, y: 100, toJSON() {} })
    const rowOld = host.querySelector<HTMLElement>('[data-recording-transcript-item="u-r15f3-s"]')!
    const rowNew = host.querySelector<HTMLElement>('[data-recording-transcript-item="u-r15f3-later"]')!
    rowOld.getBoundingClientRect = () => ({ top: -200, bottom: -150, left: 0, right: 600, width: 600, height: 50, x: 0, y: -200, toJSON() {} })
    rowNew.getBoundingClientRect = () => ({ top: 150, bottom: 200, left: 0, right: 600, width: 600, height: 50, x: 0, y: 150, toJSON() {} })

    // Resolve slowFirstReconcile with ONLY 09:20 (does NOT cover 09:30!) -> MUST re-fetch centered on 09:30!
    await act(async () => {
      slowFirstReconcile.resolve({
        dateStamp: DAY_STAMP, transcriptSource: 'system', viewRef: 'v-r15f3-2',
        items: [itemSeek], focusItemId: itemSeek.itemId, prevCursor: '', nextCursor: 'c-after-2', hasMoreBefore: false, hasMoreAfter: true,
      })
      await vi.advanceTimersByTimeAsync(150)
    })
    expect(reconcileTargets).toEqual([startSeek, startLater])
    expect(host.textContent).toContain('09:30续页刷新后新版')
  })

  it('converges symmetrically when user loads before-context while reconcileSeed is awaiting after-context (R15-F4)', async () => {
    const startPrefix = DAY_STAMP + 8 * 3_600_000
    const startFocus = DAY_STAMP + 16 * 3_600_000
    const locTarget = { sessionId: 'sess-r15f4', childId: 'c1', itemIndex: 0, transcriptSource: 'system' as const, transcriptVersion: 'v1' }
    const locHash = await recordingSearchTargetHash(locTarget)
    const prefixItem = makeTranscriptItem('u-r15f4-p', 'sk-r15f4-p', '上午首页', 8 * 3_600_000)
    const focusItem = { ...makeTranscriptItem('u-r15f4-0', 'sk-r15f4-d', '搜索原句', 16 * 3_600_000), searchIdentityHash: locHash }
    const afterItem = makeTranscriptItem('u-r15f4-a1', 'sk-r15f4-d', '原句后文', 16 * 3_600_000 + 30_000)
    const earlierItem = makeTranscriptItem('u-r15f4-b1', 'sk-r15f4-d', '重建期间用户加载的前侧续页', 16 * 3_600_000 - 90_000)

    let dayVer = 1
    let pauseReconcileAfter = false
    const deferredReconcileAfter = Promise.withResolvers<unknown>()
    let watchItems: RecordingWatchItem[] = [
      makeWatchItem({ taskKey: 'r15f4-p', sessionKey: 'sk-r15f4-p', startAtMillis: startPrefix, endAtMillis: startPrefix + 60_000 }),
      makeWatchItem({ taskKey: 'r15f4-d', sessionKey: 'sk-r15f4-d', startAtMillis: startFocus - 120_000, endAtMillis: startFocus + 120_000 }),
    ]
    recordingRealtimeSignals.setConnected(ACCOUNT, true)

    try {
      mocks.call.mockImplementation(async (op: string, params: Record<string, unknown>) => {
        if (op === 'recordings.calendar') return { days: [] }
        if (op === 'recordings.cache.read' || op === 'recordings.cache.calendar' || op === 'recordings.cache.surface-state') return null
        if (op === 'recordings.summary-model-config') return { options: [] }
        if (op === 'recordings.delivery.page') return { items: [], hasMore: false, nextOffset: 0 }
        if (op === 'recordings.import.history') return { items: [], hasMore: false, nextOffset: 0 }
        if (op === 'recordings.watch') return { items: [...watchItems], headCount: watchItems.length, nextCursor: '', realtimeInvalidation: true }
        if (op === 'recordings.day') {
          const day = makeDayResponse([prefixItem], `v-r15f4-${dayVer}`, { nextCursor: 'more-pages' })
          const part = params.part as keyof ArkmeRecordingDay | undefined
          return part ? { dateStamp: day.dateStamp, totalDurationMillis: day.totalDurationMillis, [part]: day[part] } : day
        }
        if (op === 'recordings.transcript.page') {
          return makeDayResponse([makeTranscriptItem('u-r15f4-p2', 'sk-r15f4-p', '首页续页', 8 * 3_600_000 + 30_000)], `v-r15f4-${dayVer}`, { nextCursor: '' }).transcript
        }
        if (op === 'recordings.day.overview') return { viewRef: `v-r15f4-${dayVer}`, items: [] }
        if (op === 'recordings.transcript.locate') {
          return { focusItemId: focusItem.itemId, items: [focusItem], revisions: { 'sk-r15f4-d': String(dayVer) } }
        }
        if (op === 'recordings.transcript.context') {
          const s = Number(params.startAtMillis)
          const e = Number(params.endAtMillis)
          if (pauseReconcileAfter && s >= startFocus && dayVer === 2) {
            pauseReconcileAfter = false
            return await deferredReconcileAfter.promise
          }
          const rows = [earlierItem, afterItem].filter(it => it.startAtMillis >= s && it.startAtMillis < e)
          return { items: rows, revisions: { 'sk-r15f4-d': String(dayVer) } }
        }
        if (op === 'recordings.transcript.versions') return { versions: [] }
        if (op === 'recordings.entities') return { entities: [], pollable: false, version: 'v1' }
        return {}
      })

      arkmeUi.showRecordingTarget(DAY_STAMP, startFocus, locTarget, undefined, '原句')
      await act(async () => {
        root.render(<ArkmeRecordingSurface onOpenRecordingImport={() => {}} recordingRefreshRevision={0} />)
        await vi.advanceTimersByTimeAsync(200)
      })
      expect(host.textContent).toContain('原句后文')
      // Trigger V2 reconcile and pause its `after` rebuild mid-flight.
      dayVer = 2
      pauseReconcileAfter = true
      watchItems = [
        ...watchItems,
        makeWatchItem({ taskKey: 'r15f4-other', sessionKey: 'sk-r15f4-other', startAtMillis: DAY_STAMP + 12 * 3_600_000, endAtMillis: DAY_STAMP + 12 * 3_600_000 + 60_000 }),
      ]
      await act(async () => {
        recordingRealtimeSignals.wake(ACCOUNT, 'recording_day_changed')
        await vi.advanceTimersByTimeAsync(350)
      })

      // While reconcile's `after` fetch is still pending, user clicks "加载更早的转写" -> loads earlierItem!
      const loadBeforeBtn = [...host.querySelectorAll<HTMLButtonElement>('button')].find(b => b.textContent?.includes('加载更早的转写'))!
      await act(async () => { loadBeforeBtn.click(); await vi.advanceTimersByTimeAsync(100) })
      expect(host.textContent).toContain('重建期间用户加载的前侧续页')

      // Now finish reconcile's `after` fetch -> symmetric convergence MUST re-check `before`, fetch earlierItem, and NEVER wipe it!
      await act(async () => {
        deferredReconcileAfter.resolve({ items: [afterItem], revisions: { 'sk-r15f4-d': '2' } })
        await vi.advanceTimersByTimeAsync(200)
      })
      expect(host.textContent).toContain('重建期间用户加载的前侧续页')
      expect(host.textContent).toContain('原句后文')
    } finally {
      arkmeUi.showRecordings()
    }
  })

  it('converges across a 3-hour dense backfill in located context without resetting adaptive span or discarding progress (R15-F5)', async () => {
    const startPrefix = DAY_STAMP + 8 * 3_600_000
    const startFocus = DAY_STAMP + 15 * 3_600_000
    const endHorizon = startFocus + 3 * 3_600_000 // +3h later
    const locTarget = { sessionId: 'sess-r15f5', childId: 'c1', itemIndex: 0, transcriptSource: 'system' as const, transcriptVersion: 'v1' }
    const locHash = await recordingSearchTargetHash(locTarget)
    const prefixItem = makeTranscriptItem('u-r15f5-p', 'sk-r15f5-p', '上午首页', 8 * 3_600_000)
    const focusItem = { ...makeTranscriptItem('u-r15f5-0', 'sk-r15f5-d', '长静默起点原句', 15 * 3_600_000), searchIdentityHash: locHash }
    const tailAnchor = makeTranscriptItem('u-r15f5-tail', 'sk-r15f5-d', '三小时后的远端续页', 18 * 3_600_000 - 30_000)

    let dayVer = 1
    let denseBackfilled = false
    let denseRejectCount = 0
    let contextCallsDuringBackfill = 0
    let watchItems: RecordingWatchItem[] = [
      makeWatchItem({ taskKey: 'r15f5-p', sessionKey: 'sk-r15f5-p', startAtMillis: startPrefix, endAtMillis: startPrefix + 60_000 }),
      makeWatchItem({ taskKey: 'r15f5-d', sessionKey: 'sk-r15f5-d', startAtMillis: startFocus, endAtMillis: endHorizon }),
    ]
    recordingRealtimeSignals.setConnected(ACCOUNT, true)

    try {
      mocks.call.mockImplementation(async (op: string, params: Record<string, unknown>) => {
        if (op === 'recordings.calendar') return { days: [] }
        if (op === 'recordings.cache.read' || op === 'recordings.cache.calendar' || op === 'recordings.cache.surface-state') return null
        if (op === 'recordings.summary-model-config') return { options: [] }
        if (op === 'recordings.delivery.page') return { items: [], hasMore: false, nextOffset: 0 }
        if (op === 'recordings.import.history') return { items: [], hasMore: false, nextOffset: 0 }
        if (op === 'recordings.watch') return { items: [...watchItems], headCount: watchItems.length, nextCursor: '', realtimeInvalidation: true }
        if (op === 'recordings.day') {
          const day = makeDayResponse([prefixItem], `v-r15f5-${dayVer}`, { nextCursor: 'more-pages' })
          const part = params.part as keyof ArkmeRecordingDay | undefined
          return part ? { dateStamp: day.dateStamp, totalDurationMillis: day.totalDurationMillis, [part]: day[part] } : day
        }
        if (op === 'recordings.transcript.page') {
          return makeDayResponse([makeTranscriptItem('u-r15f5-p2', 'sk-r15f5-p', '首页续页', 8 * 3_600_000 + 30_000)], `v-r15f5-${dayVer}`, { nextCursor: '' }).transcript
        }
        if (op === 'recordings.day.overview') return { viewRef: `v-r15f5-${dayVer}`, items: [] }
        if (op === 'recordings.transcript.locate') {
          return { focusItemId: focusItem.itemId, items: [focusItem], revisions: { 'sk-r15f5-d': String(dayVer) } }
        }
        if (op === 'recordings.transcript.context') {
          const s = Number(params.startAtMillis)
          const e = Number(params.endAtMillis)
          if (!denseBackfilled) {
            // Initially quiet from 15:00 -> 17:59:30, then tailAnchor at 17:59:30!
            const rows = tailAnchor.startAtMillis >= s && tailAnchor.startAtMillis < e ? [tailAnchor] : []
            return { items: rows, revisions: { 'sk-r15f5-d': String(dayVer) } }
          }
          contextCallsDuringBackfill += 1
          // Backfilled dense zone: any span > 200_000ms (200s) is rejected as too dense!
          if (e > startFocus && s < endHorizon && e - s > 200_000) {
            denseRejectCount += 1
            throw new ArkmeClientError({ code: 'recording-location-range-too-dense', message: 'range too dense', retryable: true })
          }
          if (e <= startFocus) return { items: [], revisions: { 'sk-r15f5-d': String(dayVer) } }
          const items: ArkmeRecordingWorkbenchItem[] = []
          const mid = Math.min(e - 1_000, s + 10_000)
          items.push(makeTranscriptItem(`u-dense-${s}`, 'sk-r15f5-d', `密集回填句-${s}`, mid - DAY_STAMP))
          if (tailAnchor.startAtMillis >= s && tailAnchor.startAtMillis < e) items.push(tailAnchor)
          items.sort((a, b) => a.startAtMillis - b.startAtMillis)
          return { items, revisions: { 'sk-r15f5-d': String(dayVer) } }
        }
        if (op === 'recordings.transcript.versions') return { versions: [] }
        if (op === 'recordings.entities') return { entities: [], pollable: false, version: 'v1' }
        return {}
      })

      arkmeUi.showRecordingTarget(DAY_STAMP, startFocus, locTarget, undefined, '原句')
      await act(async () => {
        root.render(<ArkmeRecordingSurface onOpenRecordingImport={() => {}} recordingRefreshRevision={0} />)
        await vi.advanceTimersByTimeAsync(250)
      })
      // Load forward through the 3-hour quiet zone to reach tailAnchor at 18:00!
      expect(host.textContent).toContain('三小时后的远端续页')

      // Now 3 hours of dense recording backfills into the previously quiet zone (V1 -> V2)!
      // 3h / 200s = 54 slices (> 48 per-round budget), requiring adaptive span memory + multi-slice draft resume!
      denseBackfilled = true
      dayVer = 2
      watchItems = [
        ...watchItems,
        makeWatchItem({ taskKey: 'r15f5-bf', sessionKey: 'sk-r15f5-bf', startAtMillis: startFocus + 60_000, endAtMillis: endHorizon - 60_000 }),
      ]
      await act(async () => {
        recordingRealtimeSignals.wake(ACCOUNT, 'recording_day_changed')
        await vi.advanceTimersByTimeAsync(400)
      })
      // Advance continuation slice timers (50ms each) so multi-round dense backfill converges completely!
      for (let slice = 0; slice < 6; slice += 1) {
        await act(async () => {
          await vi.advanceTimersByTimeAsync(100)
        })
      }
      expect(contextCallsDuringBackfill).toBeGreaterThanOrEqual(50)
      // Dense rejections stay tiny (adaptive ceiling converges quickly and never repeatedly hits dense boundary)!
      expect(denseRejectCount).toBeGreaterThanOrEqual(1)
      expect(denseRejectCount).toBeLessThanOrEqual(8)
      expect(host.textContent).toContain('密集回填句-')
      expect(host.textContent).toContain('三小时后的远端续页')
    } finally {
      arkmeUi.showRecordings()
    }
  })

  it('auto-recovers overview after 503 when presentationRef changes under the same viewRef (provisional -> formal speaker, R15-F6)', async () => {
    const startMorning = DAY_STAMP + 9 * 3_600_000
    const startEvening = DAY_STAMP + 18 * 3_600_000
    const morningProv = { ...makeTranscriptItem('u-r15f6-m', 'sk-r15f6-m', '上午待识别', 9 * 3_600_000), speakerProvisional: true, speakerLabel: '说话人 1' }
    const morningFormal = { ...makeTranscriptItem('u-r15f6-m', 'sk-r15f6-m', '上午待识别', 9 * 3_600_000), speakerLabel: '王总监' }
    const eveningProv = { ...makeTranscriptItem('u-r15f6-e', 'sk-r15f6-e', '傍晚待识别', 18 * 3_600_000), speakerProvisional: true, speakerLabel: '说话人 1' }
    const eveningFormal = { ...makeTranscriptItem('u-r15f6-e', 'sk-r15f6-e', '傍晚待识别', 18 * 3_600_000), speakerLabel: '王总监' }

    let formal = false
    let overviewP2Attempts = 0
    recordingRealtimeSignals.setConnected(ACCOUNT, true)

    mocks.call.mockImplementation(async (op: string, params: Record<string, unknown>) => {
      if (op === 'recordings.calendar') return { days: [] }
      if (op === 'recordings.cache.read' || op === 'recordings.cache.calendar' || op === 'recordings.cache.surface-state') return null
      if (op === 'recordings.summary-model-config') return { options: [] }
      if (op === 'recordings.delivery.page') return { items: [], hasMore: false, nextOffset: 0 }
      if (op === 'recordings.import.history') return { items: [], hasMore: false, nextOffset: 0 }
      if (op === 'recordings.watch') {
        return {
          items: [
            makeWatchItem({ taskKey: 'r15f6-m', sessionKey: 'sk-r15f6-m', startAtMillis: startMorning, endAtMillis: startMorning + 60_000 }),
            makeWatchItem({ taskKey: 'r15f6-e', sessionKey: 'sk-r15f6-e', startAtMillis: startEvening, endAtMillis: startEvening + 60_000 }),
          ],
          headCount: 2,
          nextCursor: '',
          realtimeInvalidation: true,
        }
      }
      if (op === 'recordings.day') {
        const day = makeDayResponse([formal ? morningFormal : morningProv], 'v-r15f6-same', { nextCursor: 'more-pages' })
        day.transcript.retainedSnapshot = true
        day.transcript.presentationRef = formal ? 'pres-formal-p2' : 'pres-prov-p1'
        const part = params.part as keyof ArkmeRecordingDay | undefined
        return part ? { dateStamp: day.dateStamp, totalDurationMillis: day.totalDurationMillis, [part]: day[part] } : day
      }
      if (op === 'recordings.transcript.page') {
        const page = makeDayResponse([formal ? eveningFormal : eveningProv], 'v-r15f6-same', { nextCursor: '' }).transcript
        page.retainedSnapshot = true
        page.presentationRef = formal ? 'pres-formal-p2' : 'pres-prov-p1'
        return page
      }
      if (op === 'recordings.day.overview') {
        if (!formal) {
          return {
            viewRef: 'v-r15f6-same',
            items: [
              { ...morningProv, textCount: morningProv.text.length, textPreview: morningProv.text },
              { ...eveningProv, textCount: eveningProv.text.length, textPreview: eveningProv.text },
            ],
          }
        }
        overviewP2Attempts += 1
        if (overviewP2Attempts === 1) throw new Error('overview p2 503')
        return {
          viewRef: 'v-r15f6-same',
          items: [
            { ...morningFormal, textCount: morningFormal.text.length, textPreview: morningFormal.text },
            { ...eveningFormal, textCount: eveningFormal.text.length, textPreview: eveningFormal.text },
          ],
        }
      }
      if (op === 'recordings.transcript.versions') return { versions: [] }
      if (op === 'recordings.entities') return { entities: [], pollable: false, version: 'v1' }
      return {}
    })

    await act(async () => {
      root.render(<ArkmeRecordingSurface onOpenRecordingImport={() => {}} recordingRefreshRevision={0} />)
      await vi.advanceTimersByTimeAsync(200)
    })
    expect(host.textContent).toContain('待识别')

    // Identity resolves (same viewRef 'v-r15f6-same', new presentationRef 'pres-formal-p2') via poll/wake;
    // first overview request for p2 fails with 503 while retaining p1 overview visually!
    formal = true
    await act(async () => {
      recordingRealtimeSignals.wake(ACCOUNT, 'recording_day_changed')
      await vi.advanceTimersByTimeAsync(400)
    })
    expect(overviewP2Attempts).toBe(1)

    // With ZERO new wakes, bounded 5s overview recovery MUST see `overview.isCurrent === false` and recover p2!
    await act(async () => {
      await vi.advanceTimersByTimeAsync(5_500)
    })
    expect(overviewP2Attempts).toBe(2)
    expect(host.textContent).toContain('王总监')
  })

  it.each(['day-first', 'locate-first'] as const)('verifies cold-start unknown-baseline locate against first arriving V2 day snapshot (%s, R15-F7)', async order => {
    const startPrefix = DAY_STAMP + 8 * 3_600_000
    const startDeep = DAY_STAMP + 16 * 3_600_000
    const locTarget = { sessionId: `sess-r15f7-${order}`, childId: 'c1', itemIndex: 0, transcriptSource: 'system' as const, transcriptVersion: 'v1' }
    const locHash = await recordingSearchTargetHash(locTarget)
    const prefixItem = makeTranscriptItem(`u-r15f7-p-${order}`, 'sk-r15f7-p', '上午正文', 8 * 3_600_000)
    const deepV1 = { ...makeTranscriptItem(`u-r15f7-d1-${order}`, 'sk-r15f7-d', '冷启动旧版原句', 16 * 3_600_000), searchIdentityHash: locHash }
    const deepV2Extra = makeTranscriptItem(`u-r15f7-d2-${order}`, 'sk-r15f7-d', '冷启动核对后的V2新句', 16 * 3_600_000 + 20_000)

    const dayDeferred = Promise.withResolvers<ArkmeRecordingDayPartial>()
    const locateDeferred = Promise.withResolvers<unknown>()
    let locateCalls = 0
    recordingRealtimeSignals.setConnected(ACCOUNT, true)

    try {
      mocks.call.mockImplementation(async (op: string, params: Record<string, unknown>) => {
        if (op === 'recordings.calendar') return { days: [] }
        if (op === 'recordings.cache.read' || op === 'recordings.cache.calendar' || op === 'recordings.cache.surface-state') return null
        if (op === 'recordings.summary-model-config') return { options: [] }
        if (op === 'recordings.delivery.page') return { items: [], hasMore: false, nextOffset: 0 }
        if (op === 'recordings.import.history') return { items: [], hasMore: false, nextOffset: 0 }
        if (op === 'recordings.watch') return { items: [], headCount: 0, nextCursor: '', realtimeInvalidation: true }
        if (op === 'recordings.day') {
          if (params.part === 'transcript') return await dayDeferred.promise
          const day = makeDayResponse([prefixItem], 'v-r15f7-2', { nextCursor: 'more-pages' })
          const part = params.part as keyof ArkmeRecordingDay | undefined
          return part ? { dateStamp: day.dateStamp, totalDurationMillis: day.totalDurationMillis, [part]: day[part] } : day
        }
        if (op === 'recordings.day.overview') return { viewRef: 'v-r15f7-2', items: [] }
        if (op === 'recordings.transcript.locate') {
          locateCalls += 1
          if (locateCalls === 1) return await locateDeferred.promise
          return { focusItemId: deepV1.itemId, items: [deepV1, deepV2Extra], revisions: { 'sk-r15f7-d': '2' } }
        }
        if (op === 'recordings.transcript.context') return { items: [], revisions: {} }
        if (op === 'recordings.transcript.versions') return { versions: [] }
        if (op === 'recordings.entities') return { entities: [], pollable: false, version: 'v1' }
        return {}
      })

      arkmeUi.showRecordingTarget(DAY_STAMP, startDeep, locTarget, undefined, '原句')
      await act(async () => {
        root.render(<ArkmeRecordingSurface onOpenRecordingImport={() => {}} recordingRefreshRevision={0} />)
        await vi.advanceTimersByTimeAsync(100)
      })
      expect(locateCalls).toBe(1)

      const firstDayV2 = makeDayResponse([prefixItem], 'v-r15f7-2', { nextCursor: 'more-pages' })
      const staleLocateV1 = { focusItemId: deepV1.itemId, items: [deepV1], revisions: { 'sk-r15f7-d': '1' } }

      if (order === 'day-first') {
        await act(async () => {
          dayDeferred.resolve({ dateStamp: DAY_STAMP, totalDurationMillis: firstDayV2.totalDurationMillis, transcript: firstDayV2.transcript })
          await vi.advanceTimersByTimeAsync(100)
        })
        await act(async () => {
          locateDeferred.resolve(staleLocateV1)
          await vi.advanceTimersByTimeAsync(200)
        })
      } else {
        await act(async () => {
          locateDeferred.resolve(staleLocateV1)
          await vi.advanceTimersByTimeAsync(100)
        })
        expect(host.textContent).toContain('冷启动旧版原句')
        await act(async () => {
          dayDeferred.resolve({ dateStamp: DAY_STAMP, totalDurationMillis: firstDayV2.totalDurationMillis, transcript: firstDayV2.transcript })
          await vi.advanceTimersByTimeAsync(200)
        })
      }

      // In BOTH cold-start orderings, unknown baseline MUST trigger one authoritative verification and render V2!
      expect(locateCalls).toBe(2)
      expect(host.textContent).toContain('冷启动核对后的V2新句')
    } finally {
      arkmeUi.showRecordings()
    }
  })

  it('does not steal scroll when background backfill prepends an earlier match while in-day search is active (R15-F8)', async () => {
    const startEarly = DAY_STAMP + 8 * 3_600_000
    const startMid = DAY_STAMP + 10 * 3_600_000
    const midItem = makeTranscriptItem('u-r15f8-mid', 'sk-r15f8-mid', '上午十点项目汇报内容', 10 * 3_600_000)
    const earlierBackfill = makeTranscriptItem('u-r15f8-early', 'sk-r15f8-early', '早上八点补传项目汇报', 8 * 3_600_000)

    let hasBackfill = false
    let watchItems: RecordingWatchItem[] = [
      makeWatchItem({ taskKey: 'r15f8-mid', sessionKey: 'sk-r15f8-mid', startAtMillis: startMid, endAtMillis: startMid + 60_000 }),
    ]
    recordingRealtimeSignals.setConnected(ACCOUNT, true)

    const scrollIntoViewSpy = vi.fn()
    const origScrollIntoView = Element.prototype.scrollIntoView
    Element.prototype.scrollIntoView = scrollIntoViewSpy

    try {
      mocks.call.mockImplementation(async (op: string, params: Record<string, unknown>) => {
        if (op === 'recordings.calendar') return { days: [] }
        if (op === 'recordings.cache.read' || op === 'recordings.cache.calendar' || op === 'recordings.cache.surface-state') return null
        if (op === 'recordings.summary-model-config') return { options: [] }
        if (op === 'recordings.delivery.page') return { items: [], hasMore: false, nextOffset: 0 }
        if (op === 'recordings.import.history') return { items: [], hasMore: false, nextOffset: 0 }
        if (op === 'recordings.watch') return { items: [...watchItems], headCount: watchItems.length, nextCursor: '', realtimeInvalidation: true }
        if (op === 'recordings.day') {
          const items = hasBackfill ? [earlierBackfill, midItem] : [midItem]
          const day = makeDayResponse(items, hasBackfill ? 'v-r15f8-2' : 'v-r15f8-1')
          const part = params.part as keyof ArkmeRecordingDay | undefined
          return part ? { dateStamp: day.dateStamp, totalDurationMillis: day.totalDurationMillis, [part]: day[part] } : day
        }
        if (op === 'recordings.day.overview') return { viewRef: hasBackfill ? 'v-r15f8-2' : 'v-r15f8-1', items: [] }
        if (op === 'recordings.transcript.versions') return { versions: [] }
        if (op === 'recordings.entities') return { entities: [], pollable: false, version: 'v1' }
        return {}
      })

      await act(async () => {
        root.render(<ArkmeRecordingSurface onOpenRecordingImport={() => {}} recordingRefreshRevision={0} />)
        await vi.advanceTimersByTimeAsync(150)
      })
      // User opens in-day search and types "项目汇报" -> scrolls once to hit 1/1.
      const openSearchBtn = host.querySelector<HTMLButtonElement>('button[aria-label="搜索"]')!
      await act(async () => { openSearchBtn.click(); await vi.advanceTimersByTimeAsync(50) })
      const searchInput = host.querySelector<HTMLInputElement>('input[aria-label="搜索当天转写"]')!
      await act(async () => {
        Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(searchInput, '项目汇报')
        searchInput.dispatchEvent(new Event('input', { bubbles: true }))
        await vi.advanceTimersByTimeAsync(100)
      })
      expect(scrollIntoViewSpy).toHaveBeenCalledTimes(1)
      expect(host.textContent).toContain('1/1')

      // Background cross-device backfill inserts an EARLIER recording with the same keyword,
      // shifting matchIndex from 0 -> 1 and changing hits[0]!
      hasBackfill = true
      watchItems = [
        makeWatchItem({ taskKey: 'r15f8-early', sessionKey: 'sk-r15f8-early', startAtMillis: startEarly, endAtMillis: startEarly + 60_000 }),
        ...watchItems,
      ]
      await act(async () => {
        recordingRealtimeSignals.wake(ACCOUNT, 'recording_day_changed')
        await vi.advanceTimersByTimeAsync(400)
      })
      expect(host.textContent).toContain('早上八点补传项目汇报')
      expect(host.textContent).toContain('1/2')
      // Background refresh MUST NOT re-invoke scrollIntoView and steal user's reading scroll!
      expect(scrollIntoViewSpy).toHaveBeenCalledTimes(1)
    } finally {
      Element.prototype.scrollIntoView = origScrollIntoView
    }
  })

  it('auto-recovers failed multi-page server origin filter refresh after cross-device completion without new watch revisions (R15-F9)', async () => {
    const origins = [
      { originKey: 'org-pendant', originKind: 'pendant' as const, displayName: '吊坠 A1', shortSuffix: 'A1' },
      { originKey: 'org-phone', originKind: 'desktop_mic' as const, displayName: '电脑麦克风' },
    ]
    const pendantV1 = { ...makeTranscriptItem('u-r15f9-p1', 'sk-r15f9-p1', '吊坠原句', 9 * 3_600_000), originKey: 'org-pendant' }
    const phoneV1 = { ...makeTranscriptItem('u-r15f9-ph1', 'sk-r15f9-ph1', '手机原句', 10 * 3_600_000), originKey: 'org-phone' }
    const pendantV2New = { ...makeTranscriptItem('u-r15f9-p2', 'sk-r15f9-p2', '吊坠新完成的跨端正文', 11 * 3_600_000), originKey: 'org-pendant' }

    let completedV2 = false
    let filteredV2Attempts = 0
    let watchItems: RecordingWatchItem[] = [
      makeWatchItem({ taskKey: 'r15f9-p1', sessionKey: 'sk-r15f9-p1', startAtMillis: DAY_STAMP + 9 * 3_600_000, endAtMillis: DAY_STAMP + 9 * 3_600_000 + 60_000 }),
      makeWatchItem({ taskKey: 'r15f9-ph1', sessionKey: 'sk-r15f9-ph1', startAtMillis: DAY_STAMP + 10 * 3_600_000, endAtMillis: DAY_STAMP + 10 * 3_600_000 + 60_000 }),
    ]
    recordingRealtimeSignals.setConnected(ACCOUNT, true)

    mocks.call.mockImplementation(async (op: string, params: Record<string, unknown>) => {
      if (op === 'recordings.calendar') return { days: [] }
      if (op === 'recordings.cache.read' || op === 'recordings.cache.calendar' || op === 'recordings.cache.surface-state') return null
      if (op === 'recordings.summary-model-config') return { options: [] }
      if (op === 'recordings.delivery.page') return { items: [], hasMore: false, nextOffset: 0 }
      if (op === 'recordings.import.history') return { items: [], hasMore: false, nextOffset: 0 }
      if (op === 'recordings.watch') return { items: [...watchItems], headCount: watchItems.length, nextCursor: '', realtimeInvalidation: true }
      if (op === 'recordings.day') {
        const day = makeDayResponse([pendantV1, phoneV1], completedV2 ? 'v-r15f9-2' : 'v-r15f9-1', { nextCursor: 'more-pages', origins })
        day.transcript.retainedSnapshot = true
        const part = params.part as keyof ArkmeRecordingDay | undefined
        return part ? { dateStamp: day.dateStamp, totalDurationMillis: day.totalDurationMillis, [part]: day[part] } : day
      }
      if (op === 'recordings.transcript.page') {
        const requestedOrigins = params.originKeys as string[] | undefined
        if (requestedOrigins && requestedOrigins.includes('org-pendant')) {
          if (!completedV2) {
            return makeDayResponse([pendantV1], 'v-r15f9-1', { origins }).transcript
          }
          filteredV2Attempts += 1
          if (filteredV2Attempts === 1) throw new Error('origin filter 503')
          return makeDayResponse([pendantV1, pendantV2New], 'v-r15f9-2', { origins }).transcript
        }
        return makeDayResponse([makeTranscriptItem('u-r15f9-extra', 'sk-r15f9-ph1', '未筛选续页', 10 * 3_600_000 + 30_000)], completedV2 ? 'v-r15f9-2' : 'v-r15f9-1', { nextCursor: 'page-3', origins }).transcript
      }
      if (op === 'recordings.day.overview') {
        return { viewRef: completedV2 ? 'v-r15f9-2' : 'v-r15f9-1', items: [{ ...pendantV1, textCount: pendantV1.text.length, textPreview: pendantV1.text }] }
      }
      if (op === 'recordings.transcript.versions') return { versions: [] }
      if (op === 'recordings.entities') return { entities: [], pollable: false, version: 'v1' }
      return {}
    })

    await act(async () => {
      root.render(<ArkmeRecordingSurface onOpenRecordingImport={() => {}} recordingRefreshRevision={0} />)
      await vi.advanceTimersByTimeAsync(200)
    })
    // Solo-filter to 吊坠 A1 (triggers server-filtered page because day has nextCursor).
    const soloBtn = [...host.querySelectorAll<HTMLButtonElement>('button')].find(b => b.getAttribute('aria-label')?.includes('仅看 吊坠 A1'))!
    await act(async () => { soloBtn.click() })
    await act(async () => { await vi.advanceTimersByTimeAsync(250) })
    expect(host.textContent).toContain('吊坠原句')
    expect(host.textContent).not.toContain('手机原句')

    // Cross-device pendant recording finishes -> watch advances day to v2 -> first filtered page request throws 503!
    completedV2 = true
    watchItems = [
      ...watchItems,
      makeWatchItem({ taskKey: 'r15f9-p2', sessionKey: 'sk-r15f9-p2', startAtMillis: DAY_STAMP + 11 * 3_600_000, endAtMillis: DAY_STAMP + 11 * 3_600_000 + 60_000 }),
    ]
    await act(async () => {
      recordingRealtimeSignals.wake(ACCOUNT, 'recording_day_changed')
      await vi.advanceTimersByTimeAsync(400)
    })
    await act(async () => { await vi.advanceTimersByTimeAsync(100) })
    expect(filteredV2Attempts).toBe(1)
    expect(host.textContent).toContain('吊坠原句')
    expect(host.querySelector('[data-recording-origin-refresh-error]')).not.toBeNull()

    // With ZERO new watch revisions or SSE wakes, bounded 3s recovery automatically retries, loads new pendant text, and clears error!
    await act(async () => {
      await vi.advanceTimersByTimeAsync(3_300)
    })
    expect(filteredV2Attempts).toBe(2)
    expect(host.textContent).toContain('吊坠新完成的跨端正文')
    expect(host.querySelector('[data-recording-origin-refresh-error]')).toBeNull()
  })

  it('accepts authoritative seek replacement immediately without 3x retry loop when the visible seeked recording is deleted or moved to yesterday (R16-F2)', async () => {
    const startAm = 9 * 3_600_000
    const startPm = 9 * 3_600_000 + 20 * 60_000
    const itemAm = makeTranscriptItem('u-r16f2-am', 'sk-r16f2-am', '上午保留录音正文', startAm)
    const itemPm = makeTranscriptItem('u-r16f2-pm', 'sk-r16f2-pm', '下午将被删除录音正文', startPm)
    let afternoonDeleted = false
    let v2SeekCalls = 0

    let watchItems: RecordingWatchItem[] = [
      makeWatchItem({ taskKey: 'r16f2-am', sessionKey: 'sk-r16f2-am', startAtMillis: DAY_STAMP + startAm, endAtMillis: DAY_STAMP + startAm + 60_000 }),
      makeWatchItem({ taskKey: 'r16f2-pm', sessionKey: 'sk-r16f2-pm', startAtMillis: DAY_STAMP + startPm, endAtMillis: DAY_STAMP + startPm + 60_000 }),
    ]
    recordingRealtimeSignals.setConnected(ACCOUNT, true)

    mocks.call.mockImplementation(async (op: string, params: Record<string, unknown>) => {
      if (op === 'recordings.calendar') return { days: [] }
      if (op === 'recordings.cache.read' || op === 'recordings.cache.calendar' || op === 'recordings.cache.surface-state') return null
      if (op === 'recordings.summary-model-config') return { options: [] }
      if (op === 'recordings.delivery.page') return { items: [], hasMore: false, nextOffset: 0 }
      if (op === 'recordings.import.history') return { items: [], hasMore: false, nextOffset: 0 }
      if (op === 'recordings.watch') {
        return { items: [...watchItems], headCount: watchItems.length, nextCursor: '', realtimeInvalidation: true } satisfies RecordingWatchPage
      }
      if (op === 'recordings.day') {
        const day = makeDayResponse([itemAm], afternoonDeleted ? 'view-r16f2-v2' : 'view-r16f2-v1', { nextCursor: 'page-2' })
        day.transcript.retainedSnapshot = true
        const part = params.part as keyof ArkmeRecordingDay | undefined
        return part ? { dateStamp: day.dateStamp, totalDurationMillis: day.totalDurationMillis, [part]: day[part] } : day
      }
      if (op === 'recordings.transcript.page') {
        const extra = makeTranscriptItem('u-r16f2-am2', 'sk-r16f2-am', '上午保留续页', startAm + 30_000)
        const page = makeDayResponse([extra], afternoonDeleted ? 'view-r16f2-v2' : 'view-r16f2-v1', { nextCursor: 'page-3' }).transcript
        page.retainedSnapshot = true
        return page
      }
      if (op === 'recordings.day.overview') {
        return {
          viewRef: afternoonDeleted ? 'view-r16f2-v2' : 'view-r16f2-v1',
          items: afternoonDeleted
            ? [{ ...itemAm, textPreview: itemAm.text, textCount: itemAm.text.length }]
            : [
                { ...itemAm, textPreview: itemAm.text, textCount: itemAm.text.length },
                { ...itemPm, textPreview: itemPm.text, textCount: itemPm.text.length },
              ],
        }
      }
      if (op === 'recordings.transcript.seek') {
        if (afternoonDeleted) {
          v2SeekCalls += 1
          return {
            dateStamp: DAY_STAMP,
            transcriptSource: 'system',
            viewRef: 'view-r16f2-v2',
            items: [itemAm],
            focusItemId: itemAm.itemId,
            prevCursor: '',
            nextCursor: '',
            hasMoreBefore: false,
            hasMoreAfter: false,
          }
        }
        return {
          dateStamp: DAY_STAMP,
          transcriptSource: 'system',
          viewRef: 'view-r16f2-v1',
          items: [itemPm],
          focusItemId: itemPm.itemId,
          prevCursor: 'prev-c1',
          nextCursor: '',
          hasMoreBefore: true,
          hasMoreAfter: false,
        }
      }
      if (op === 'recordings.transcript.versions') return { versions: [] }
      if (op === 'recordings.entities') return { entities: [], pollable: false, version: 'v1' }
      return {}
    })

    await act(async () => {
      root.render(<ArkmeRecordingSurface onOpenRecordingImport={() => {}} recordingRefreshRevision={0} />)
      await vi.advanceTimersByTimeAsync(200)
    })

    // Click the second segment on the overview timeline bar to enter seek window showing itemPm.
    const overviewBar = host.querySelector<HTMLElement>('[role="scrollbar"]')!
    await act(async () => { overviewBar.focus(); await vi.advanceTimersByTimeAsync(50) })
    const secondSeg = host.querySelector<HTMLButtonElement>('button[data-recording-segment-index="1"]')!
    await act(async () => { secondSeg.click(); await vi.advanceTimersByTimeAsync(150) })
    expect(host.textContent).toContain('下午将被删除录音正文')

    // Now afternoon recording is deleted/moved to yesterday while morning recording stays.
    afternoonDeleted = true
    watchItems = [watchItems[0]!]
    await act(async () => {
      recordingRealtimeSignals.wake(ACCOUNT, 'recording_day_changed')
      await vi.advanceTimersByTimeAsync(400)
    })

    // Must settle on the VERY FIRST reconcile seek (NOT loop 3x and fail with stuck deleted text)!
    expect(v2SeekCalls).toBe(1)
    expect(host.textContent).toContain('上午保留录音正文')
    expect(host.textContent).not.toContain('下午将被删除录音正文')

    // Even after advancing timers past any retry interval, no extra seek calls fire.
    await act(async () => { await vi.advanceTimersByTimeAsync(5_000) })
    expect(v2SeekCalls).toBe(1)
  })

  it('preserves playback, visible items, boundary restore, and 503 auto-recovery when a locally-filtered complete day grows to multi-page (R16-F3)', async () => {
    const origins = [
      { originKey: 'orig-pendant', originKind: 'pendant' as const, displayName: '吊坠 A1', recordingCount: 2 },
      { originKey: 'orig-phone', originKind: 'mobile_mic' as const, displayName: '手机录音', recordingCount: 1 },
    ]
    const pendantRow1 = makeTranscriptItem('u-r16f3-p1', 'sk-r16f3-p1', '吊坠首段正文', 9 * 3_600_000, 'orig-pendant')
    const pendantDeep = makeTranscriptItem('u-r16f3-p2', 'sk-r16f3-p2', '吊坠深处正在播放正文', 11 * 3_600_000, 'orig-pendant')
    const pendantNew = makeTranscriptItem('u-r16f3-p3', 'sk-r16f3-p3', '吊坠跨端新增正文', 13 * 3_600_000, 'orig-pendant')
    const phoneRow = makeTranscriptItem('u-r16f3-m1', 'sk-r16f3-m1', '手机干扰正文', 10 * 3_600_000, 'orig-phone')
    let grewToMultiPage = false
    let serverOriginAttempts = 0

    let watchItems: RecordingWatchItem[] = [
      makeWatchItem({ taskKey: 'r16f3-p1', sessionKey: 'sk-r16f3-p1', startAtMillis: DAY_STAMP + 9 * 3_600_000, endAtMillis: DAY_STAMP + 9 * 3_600_000 + 60_000 }),
      makeWatchItem({ taskKey: 'r16f3-m1', sessionKey: 'sk-r16f3-m1', startAtMillis: DAY_STAMP + 10 * 3_600_000, endAtMillis: DAY_STAMP + 10 * 3_600_000 + 60_000 }),
      makeWatchItem({ taskKey: 'r16f3-p2', sessionKey: 'sk-r16f3-p2', startAtMillis: DAY_STAMP + 11 * 3_600_000, endAtMillis: DAY_STAMP + 11 * 3_600_000 + 60_000 }),
    ]
    recordingRealtimeSignals.setConnected(ACCOUNT, true)

    const originalAudio = globalThis.Audio
    let audioPlayCount = 0
    let audioPauseCount = 0
    class StubAudio extends EventTarget {
      src = ''
      currentTime = 0
      duration = 10
      paused = true
      playbackRate = 1
      play = () => { this.paused = false; audioPlayCount += 1; return Promise.resolve() }
      pause = () => { this.paused = true; audioPauseCount += 1 }
      load = () => {}
    }
    vi.stubGlobal('Audio', StubAudio)

    try {
      mocks.call.mockImplementation(async (op: string, params: Record<string, unknown>) => {
        if (op === 'recordings.calendar') return { days: [] }
        if (op === 'recordings.cache.read' || op === 'recordings.cache.calendar' || op === 'recordings.cache.surface-state') return null
        if (op === 'recordings.summary-model-config') return { options: [] }
        if (op === 'recordings.delivery.page') return { items: [], hasMore: false, nextOffset: 0 }
        if (op === 'recordings.import.history') return { items: [], hasMore: false, nextOffset: 0 }
        if (op === 'recordings.watch') {
          const pendingRefs = (params.pendingSessionRefs as string[] | undefined) ?? []
          const unavailableTaskKeys = pendingRefs
            .filter(ref => !watchItems.some(it => it.sessionRef === ref))
            .map(ref => ref.replace(/^s?ref-/, ''))
          return {
            items: [...watchItems],
            headCount: watchItems.length,
            nextCursor: '',
            realtimeInvalidation: true,
            ...(unavailableTaskKeys.length > 0 ? { unavailableTaskKeys } : {}),
          } satisfies RecordingWatchPage
        }
        if (op === 'recordings.day') {
          const day = makeDayResponse(
            grewToMultiPage ? [pendantRow1, phoneRow] : [pendantRow1, phoneRow, pendantDeep],
            grewToMultiPage ? 'view-r16f3-v2' : 'view-r16f3-v1',
            { nextCursor: grewToMultiPage ? 'unfiltered-p2' : '', origins },
          )
          day.transcript.retainedSnapshot = true
          const part = params.part as keyof ArkmeRecordingDay | undefined
          return part ? { dateStamp: day.dateStamp, totalDurationMillis: day.totalDurationMillis, [part]: day[part] } : day
        }
        if (op === 'recordings.transcript.page') {
          const requestedOrigins = params.originKeys as string[] | undefined
          if (requestedOrigins && requestedOrigins.includes('orig-pendant')) {
            if (!params.cursor) {
              serverOriginAttempts += 1
              if (serverOriginAttempts === 1) {
                throw new ArkmeClientError(503, { code: 'recording-origin-503', message: '服务暂不可用', retryable: true })
              }
              return makeDayResponse([pendantRow1], 'view-r16f3-v2', { nextCursor: 'filtered-p2', origins }).transcript
            }
            if (params.cursor === 'filtered-p2') {
              return makeDayResponse([pendantDeep, pendantNew], 'view-r16f3-v2', { nextCursor: '', origins }).transcript
            }
          }
          return makeDayResponse([pendantDeep, pendantNew], 'view-r16f3-v2', { nextCursor: 'unfiltered-p3', origins }).transcript
        }
        if (op === 'recordings.day.overview') {
          return {
            viewRef: 'view-r16f3-v2',
            items: [pendantRow1, phoneRow, pendantDeep, pendantNew].map(it => ({ ...it, textPreview: it.text, textCount: it.text.length })),
          }
        }
        if (op === 'recordings.playback.open') {
          return { playbackRef: 'pb-r16f3-deep', mimeType: 'audio/mpeg', startOffsetMillis: 0, endOffsetMillis: 10_000 }
        }
        if (op === 'recordings.transcript.versions') return { versions: [] }
        if (op === 'recordings.entities') return { entities: [], pollable: false, version: 'v1' }
        return {}
      })

      await act(async () => {
        root.render(<ArkmeRecordingSurface onOpenRecordingImport={() => {}} recordingRefreshRevision={0} />)
        await vi.advanceTimersByTimeAsync(200)
      })

      // Solo-filter to 吊坠 A1 while day is complete (single-page local filter).
      const soloBtn = [...host.querySelectorAll<HTMLButtonElement>('button')].find(b => b.getAttribute('aria-label')?.includes('仅看 吊坠 A1'))!
      await act(async () => { soloBtn.click(); await vi.advanceTimersByTimeAsync(50) })
      expect(host.textContent).toContain('吊坠深处正在播放正文')
      expect(host.textContent).not.toContain('手机干扰正文')

      // Start playback on the deep pendant row (which sits on page 2 after day grows!).
      const deepRow = host.querySelector<HTMLElement>('[data-recording-transcript-item="u-r16f3-p2"]')!
      await act(async () => {
        deepRow.dispatchEvent(new MouseEvent('dblclick', { bubbles: true }))
        await vi.advanceTimersByTimeAsync(150)
      })
      expect(audioPlayCount).toBe(1)
      const pausesBeforeGrowth = audioPauseCount

      // Cross-device uploads push day over page-1 (nextCursor !== ''); first server origin filter fails 503!
      grewToMultiPage = true
      watchItems = [
        ...watchItems,
        makeWatchItem({ taskKey: 'r16f3-p3', sessionKey: 'sk-r16f3-p3', startAtMillis: DAY_STAMP + 13 * 3_600_000, endAtMillis: DAY_STAMP + 13 * 3_600_000 + 60_000 }),
      ]
      await act(async () => {
        recordingRealtimeSignals.wake(ACCOUNT, 'recording_day_changed')
        await vi.advanceTimersByTimeAsync(400)
      })
      await act(async () => { await vi.advanceTimersByTimeAsync(100) })

      // Must NOT flash loading skeleton, must keep deep row & active playback alive, and show non-blocking error!
      expect(serverOriginAttempts).toBe(1)
      expect(host.textContent).toContain('吊坠深处正在播放正文')
      expect(audioPauseCount).toBe(pausesBeforeGrowth)
      expect(host.querySelector('[data-recording-origin-refresh-error]')).not.toBeNull()

      // R17-F3: Clicking "导出" while seeded local filter refresh failed with 503 MUST block export
      // rather than silently downloading stale/incomplete pre-growth text!
      const exportedTexts: string[] = []
      const OrigBlob = globalThis.Blob
      class CapturingBlob extends OrigBlob {
        constructor(parts: BlobPart[] = [], opts?: BlobPropertyBag) {
          super(parts, opts)
          exportedTexts.push(parts.map(String).join(''))
        }
      }
      const origCreateObjectURL = URL.createObjectURL
      const origRevokeObjectURL = URL.revokeObjectURL
      const createUrlSpy = vi.fn(() => 'blob:r17f3-export')
      const revokeUrlSpy = vi.fn()
      const origAnchorClick = HTMLAnchorElement.prototype.click
      vi.stubGlobal('Blob', CapturingBlob)
      HTMLAnchorElement.prototype.click = vi.fn()
      URL.createObjectURL = createUrlSpy as typeof URL.createObjectURL
      URL.revokeObjectURL = revokeUrlSpy
      try {
        const exportBtn = host.querySelector<HTMLButtonElement>('button[aria-label="导出"]')!
        await act(async () => { exportBtn.click(); await vi.advanceTimersByTimeAsync(50) })
        expect(createUrlSpy).not.toHaveBeenCalled()
        expect(host.textContent).toContain('按设备来源筛选失败，请重试或恢复全部来源后再导出')

        // After bounded 3s recovery, server origin filter succeeds, restores page 2 past deep row atomically, keeps playback, and renders new row!
        await act(async () => {
          await vi.advanceTimersByTimeAsync(3_300)
        })
        expect(serverOriginAttempts).toBe(2)
        expect(host.textContent).toContain('吊坠深处正在播放正文')
        expect(host.textContent).toContain('吊坠跨端新增正文')
        expect(audioPauseCount).toBe(pausesBeforeGrowth)
        expect(host.querySelector('[data-recording-origin-refresh-error]')).toBeNull()

        // Once synced with the latest multi-page server filter, clicking "导出" downloads the complete filtered transcript!
        await act(async () => { exportBtn.click(); await vi.advanceTimersByTimeAsync(50) })
        expect(createUrlSpy).toHaveBeenCalledTimes(1)
        const exportedText = exportedTexts[0]!
        expect(exportedText).toContain('吊坠首段正文')
        expect(exportedText).toContain('吊坠深处正在播放正文')
        expect(exportedText).toContain('吊坠跨端新增正文')
        expect(exportedText).not.toContain('手机干扰正文')
      } finally {
        vi.stubGlobal('Blob', OrigBlob)
        URL.createObjectURL = origCreateObjectURL
        URL.revokeObjectURL = origRevokeObjectURL
        HTMLAnchorElement.prototype.click = origAnchorClick
      }
    } finally {
      vi.stubGlobal('Audio', originalAudio)
    }
  })

  it('does not abort a slow multi-page origin-filter refresh on continuous SSE wakes under an explicit display timezone (R16-F4)', async () => {
    setArkmeDisplayTimeZone('Asia/Shanghai')
    try {
      const shanghaiWindow = () => recordingZonedWindow('2026-12-23', 'Asia/Shanghai')
      const baseStart = shanghaiWindow().dateStamp
      const origins = [
        { originKey: 'orig-pendant', originKind: 'pendant' as const, displayName: '吊坠 A1', recordingCount: 2 },
        { originKey: 'orig-phone', originKind: 'mobile_mic' as const, displayName: '手机录音', recordingCount: 1 },
      ]
      const makeZonedItem = (id: string, sk: string, text: string, offsetMs: number, originKey: string): ArkmeRecordingWorkbenchItem => ({
        ...makeTranscriptItem(id, sk, text, 0, originKey),
        startAtMillis: baseStart + offsetMs,
        endAtMillis: baseStart + offsetMs + 10_000,
      })
      const itemP1 = makeZonedItem('u-r16f4-p1', 'sk-r16f4-p1', '上海吊坠旧句', 9 * 3_600_000, 'orig-pendant')
      const itemP2 = makeZonedItem('u-r16f4-p2', 'sk-r16f4-p2', '上海吊坠新句', 11 * 3_600_000, 'orig-pendant')
      const itemM1 = makeZonedItem('u-r16f4-m1', 'sk-r16f4-m1', '上海手机旧句', 10 * 3_600_000, 'orig-phone')

      let phase: 'v1' | 'v2' = 'v1'
      let v2OriginFetchCount = 0
      let v2OriginAborted = false
      let releaseSlowV2Origin: (() => void) | undefined

      let watchItems: RecordingWatchItem[] = [
        makeWatchItem({ taskKey: 'r16f4-p1', sessionKey: 'sk-r16f4-p1', startAtMillis: baseStart + 9 * 3_600_000, endAtMillis: baseStart + 9 * 3_600_000 + 60_000 }),
        makeWatchItem({ taskKey: 'r16f4-m1', sessionKey: 'sk-r16f4-m1', startAtMillis: baseStart + 10 * 3_600_000, endAtMillis: baseStart + 10 * 3_600_000 + 60_000 }),
      ]
      recordingRealtimeSignals.setConnected(ACCOUNT, true)

      mocks.call.mockImplementation(async (op: string, params: Record<string, unknown>, signal?: AbortSignal) => {
        if (op === 'recordings.calendar') return { days: [] }
        if (op === 'recordings.cache.read' || op === 'recordings.cache.calendar' || op === 'recordings.cache.surface-state') return null
        if (op === 'recordings.summary-model-config') return { options: [] }
        if (op === 'recordings.delivery.page') return { items: [], hasMore: false, nextOffset: 0 }
        if (op === 'recordings.import.history') return { items: [], hasMore: false, nextOffset: 0 }
        if (op === 'recordings.watch') {
          const pendingRefs = (params.pendingSessionRefs as string[] | undefined) ?? []
          const unavailableTaskKeys = pendingRefs
            .filter(ref => !watchItems.some(it => it.sessionRef === ref))
            .map(ref => ref.replace(/^s?ref-/, ''))
          return {
            items: [...watchItems],
            headCount: watchItems.length,
            nextCursor: '',
            realtimeInvalidation: true,
            ...(unavailableTaskKeys.length > 0 ? { unavailableTaskKeys } : {}),
          } satisfies RecordingWatchPage
        }
        if (op === 'recordings.day') {
          const day = makeDayResponse([itemP1, itemM1], phase === 'v2' ? 'view-r16f4-v2' : 'view-r16f4-v1', { nextCursor: 'unfiltered-p2', origins })
          // Return a fresh window object identity on EVERY response (just like recording-service.ts)!
          day.transcript.window = shanghaiWindow()
          day.transcript.retainedSnapshot = true
          const part = params.part as keyof ArkmeRecordingDay | undefined
          return part ? { dateStamp: day.dateStamp, totalDurationMillis: day.totalDurationMillis, [part]: day[part] } : day
        }
        if (op === 'recordings.transcript.page') {
          const requestedOrigins = params.originKeys as string[] | undefined
          if (requestedOrigins && requestedOrigins.includes('orig-pendant')) {
            if (phase === 'v1') {
              const page = makeDayResponse([itemP1], 'view-r16f4-v1', { nextCursor: '', origins }).transcript
              page.window = shanghaiWindow()
              return page
            }
            v2OriginFetchCount += 1
            return await new Promise((resolve, reject) => {
              const onAbort = () => {
                v2OriginAborted = true
                reject(new DOMException('aborted', 'AbortError'))
              }
              if (signal?.aborted) { onAbort(); return }
              signal?.addEventListener('abort', onAbort, { once: true })
              releaseSlowV2Origin = () => {
                signal?.removeEventListener('abort', onAbort)
                const page = makeDayResponse([itemP1, itemP2], 'view-r16f4-v2', { nextCursor: '', origins }).transcript
                page.window = shanghaiWindow()
                resolve(page)
              }
            })
          }
          const extra = makeZonedItem('u-r16f4-extra', 'sk-r16f4-m1', '上海未筛选续页', 10 * 3_600_000 + 30_000, 'orig-phone')
          const page = makeDayResponse([extra], phase === 'v2' ? 'view-r16f4-v2' : 'view-r16f4-v1', { nextCursor: 'unfiltered-p3', origins }).transcript
          page.window = shanghaiWindow()
          return page
        }
        if (op === 'recordings.day.overview') {
          return {
            viewRef: phase === 'v2' ? 'view-r16f4-v2' : 'view-r16f4-v1',
            items: (phase === 'v2' ? [itemP1, itemM1, itemP2] : [itemP1, itemM1]).map(it => ({ ...it, textPreview: it.text, textCount: it.text.length })),
          }
        }
        if (op === 'recordings.transcript.versions') return { versions: [] }
        if (op === 'recordings.entities') return { entities: [], pollable: false, version: 'v1' }
        return {}
      })

      await act(async () => {
        root.render(<ArkmeRecordingSurface onOpenRecordingImport={() => {}} recordingRefreshRevision={0} />)
        await vi.advanceTimersByTimeAsync(200)
      })

      const soloBtn = [...host.querySelectorAll<HTMLButtonElement>('button')].find(b => b.getAttribute('aria-label')?.includes('仅看 吊坠 A1'))!
      await act(async () => { soloBtn.click() })
      await act(async () => { await vi.advanceTimersByTimeAsync(250) })
      expect(host.textContent).toContain('上海吊坠旧句')

      // Advance to v2 so slow origin-filter refresh starts.
      phase = 'v2'
      watchItems = [
        ...watchItems,
        makeWatchItem({ taskKey: 'r16f4-p2', sessionKey: 'sk-r16f4-p2', startAtMillis: baseStart + 11 * 3_600_000, endAtMillis: baseStart + 11 * 3_600_000 + 60_000 }),
      ]
      await act(async () => {
        recordingRealtimeSignals.wake(ACCOUNT, 'recording_day_changed')
        await vi.advanceTimersByTimeAsync(350)
      })
      await act(async () => { await vi.advanceTimersByTimeAsync(100) })
      expect(v2OriginFetchCount).toBe(1)

      // Fire repeated SSE wakes + same-version day transcript refreshes returning fresh window objects while origin filter is in flight!
      for (let i = 0; i < 4; i += 1) {
        watchItems = [
          ...watchItems.slice(0, 2),
          makeWatchItem({
            taskKey: 'r16f4-p2',
            sessionKey: 'sk-r16f4-p2',
            startAtMillis: baseStart + 11 * 3_600_000,
            endAtMillis: baseStart + 11 * 3_600_000 + 60_000,
            ownerVersion: i + 2,
          }),
        ]
        await act(async () => {
          recordingRealtimeSignals.wake(ACCOUNT, 'recording_day_changed')
          await vi.advanceTimersByTimeAsync(200)
        })
      }

      // The in-flight V2 origin-filter request MUST NOT have been aborted or duplicated!
      expect(v2OriginAborted).toBe(false)
      expect(v2OriginFetchCount).toBe(1)

      await act(async () => {
        releaseSlowV2Origin?.()
        await vi.advanceTimersByTimeAsync(100)
      })
      expect(host.textContent).toContain('上海吊坠新句')
      expect(v2OriginAborted).toBe(false)
    } finally {
      setArkmeDisplayTimeZone('system')
    }
  })

  it('retires search auto-scroll intent after a completed 0-match search so later cross-device backfill never hijacks scroll (R16-F5)', async () => {
    const item1 = makeTranscriptItem('u-r16f5-1', 'sk-r16f5-1', '早晨常规会议纪要', 9 * 3_600_000)
    const item2 = makeTranscriptItem('u-r16f5-2', 'sk-r16f5-2', '跨端补录含神奇密语的新段落', 11 * 3_600_000)
    let hasBackfill = false

    let watchItems: RecordingWatchItem[] = [
      makeWatchItem({ taskKey: 'r16f5-1', sessionKey: 'sk-r16f5-1', startAtMillis: DAY_STAMP + 9 * 3_600_000, endAtMillis: DAY_STAMP + 9 * 3_600_000 + 60_000 }),
    ]
    recordingRealtimeSignals.setConnected(ACCOUNT, true)

    mocks.call.mockImplementation(async (op: string, params: Record<string, unknown>) => {
      if (op === 'recordings.calendar') return { days: [] }
      if (op === 'recordings.cache.read' || op === 'recordings.cache.calendar' || op === 'recordings.cache.surface-state') return null
      if (op === 'recordings.summary-model-config') return { options: [] }
      if (op === 'recordings.delivery.page') return { items: [], hasMore: false, nextOffset: 0 }
      if (op === 'recordings.import.history') return { items: [], hasMore: false, nextOffset: 0 }
      if (op === 'recordings.watch') {
        return { items: [...watchItems], headCount: watchItems.length, nextCursor: '', realtimeInvalidation: true } satisfies RecordingWatchPage
      }
      if (op === 'recordings.day') {
        const day = makeDayResponse(hasBackfill ? [item1, item2] : [item1], hasBackfill ? 'view-r16f5-v2' : 'view-r16f5-v1')
        const part = params.part as keyof ArkmeRecordingDay | undefined
        return part ? { dateStamp: day.dateStamp, totalDurationMillis: day.totalDurationMillis, [part]: day[part] } : day
      }
      if (op === 'recordings.day.overview') return { viewRef: hasBackfill ? 'view-r16f5-v2' : 'view-r16f5-v1', items: [] }
      if (op === 'recordings.transcript.versions') return { versions: [] }
      if (op === 'recordings.entities') return { entities: [], pollable: false, version: 'v1' }
      return {}
    })

    const scrollIntoViewMock = vi.fn()
    const origScrollIntoView = Element.prototype.scrollIntoView
    Element.prototype.scrollIntoView = scrollIntoViewMock

    try {
      await act(async () => {
        root.render(<ArkmeRecordingSurface onOpenRecordingImport={() => {}} recordingRefreshRevision={0} />)
        await vi.advanceTimersByTimeAsync(200)
      })
      expect(host.textContent).toContain('早晨常规会议纪要')

      // Open in-day search and type a query that has 0 matches on the already-complete day.
      const openSearchBtn = host.querySelector<HTMLButtonElement>('button[aria-label="搜索"]')!
      await act(async () => { openSearchBtn.click(); await vi.advanceTimersByTimeAsync(50) })
      const searchInput = host.querySelector<HTMLInputElement>('input[aria-label="搜索当天转写"]')!
      const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!
      await act(async () => {
        setter.call(searchInput, '神奇密语')
        searchInput.dispatchEvent(new Event('input', { bubbles: true }))
        await vi.advanceTimersByTimeAsync(150)
      })
      expect(host.querySelector('[data-recording-match="0"]')).toBeNull()
      scrollIntoViewMock.mockClear()

      // User scrolls to read elsewhere.
      const pane = host.querySelector<HTMLDivElement>('[data-recording-day-pane]')!
      pane.scrollTop = 180
      await act(async () => { pane.dispatchEvent(new Event('scroll')) })

      // Cross-device backfill later introduces the first matching utterance.
      hasBackfill = true
      watchItems = [
        ...watchItems,
        makeWatchItem({ taskKey: 'r16f5-2', sessionKey: 'sk-r16f5-2', startAtMillis: DAY_STAMP + 11 * 3_600_000, endAtMillis: DAY_STAMP + 11 * 3_600_000 + 60_000 }),
      ]
      await act(async () => {
        recordingRealtimeSignals.wake(ACCOUNT, 'recording_day_changed')
        await vi.advanceTimersByTimeAsync(400)
      })

      // Match highlight renders & count updates, with ZERO scrollIntoView hijack!
      expect(host.querySelector('[data-recording-match="0"]')).not.toBeNull()
      expect(host.textContent).toContain('1/1')
      expect(scrollIntoViewMock).not.toHaveBeenCalled()
    } finally {
      Element.prototype.scrollIntoView = origScrollIntoView
    }
  })

  it('keeps cross-device watch active when opening today via notification window and releases stale foreign notification target on 回到今日 (R16-F6)', async () => {
    const todayLocalEnd = new Date(2026, 11, 24, 0, 0, 0).getTime()
    const todayLocalWindow = {
      date: '2026-12-23',
      timeZone: Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC',
      dateStamp: DAY_STAMP,
      endStamp: todayLocalEnd,
    }
    const item1 = makeTranscriptItem('u-r16f6-1', 'sk-r16f6-1', '通知跳转今日原句', 9 * 3_600_000)
    const item2 = makeTranscriptItem('u-r16f6-2', 'sk-r16f6-2', '通知页跨端自动发现新句', 11 * 3_600_000)
    let uploaded = false
    let watchCalls = 0

    let watchItems: RecordingWatchItem[] = [
      makeWatchItem({ taskKey: 'r16f6-1', sessionKey: 'sk-r16f6-1', startAtMillis: DAY_STAMP + 9 * 3_600_000, endAtMillis: DAY_STAMP + 9 * 3_600_000 + 60_000 }),
    ]
    recordingRealtimeSignals.setConnected(ACCOUNT, true)

    mocks.call.mockImplementation(async (op: string, params: Record<string, unknown>) => {
      if (op === 'recordings.calendar') return { days: [] }
      if (op === 'recordings.cache.read' || op === 'recordings.cache.calendar' || op === 'recordings.cache.surface-state') return null
      if (op === 'recordings.summary-model-config') return { options: [] }
      if (op === 'recordings.delivery.page') return { items: [], hasMore: false, nextOffset: 0 }
      if (op === 'recordings.import.history') return { items: [], hasMore: false, nextOffset: 0 }
      if (op === 'recordings.watch') {
        watchCalls += 1
        return { items: [...watchItems], headCount: watchItems.length, nextCursor: '', realtimeInvalidation: true } satisfies RecordingWatchPage
      }
      if (op === 'recordings.day') {
        const day = makeDayResponse(uploaded ? [item1, item2] : [item1], uploaded ? 'view-r16f6-v2' : 'view-r16f6-v1')
        const part = params.part as keyof ArkmeRecordingDay | undefined
        return part ? { dateStamp: day.dateStamp, totalDurationMillis: day.totalDurationMillis, [part]: day[part] } : day
      }
      if (op === 'recordings.day.overview') return { viewRef: uploaded ? 'view-r16f6-v2' : 'view-r16f6-v1', items: [] }
      if (op === 'recordings.transcript.versions') return { versions: [] }
      if (op === 'recordings.entities') return { entities: [], pollable: false, version: 'v1' }
      return {}
    })

    // Part A: Enter today via ArkmeRecordingNotificationDetail ("查看录音") carrying today's matching window.
    await act(async () => {
      arkmeUi.showRecordingTarget(DAY_STAMP, DAY_STAMP, undefined, todayLocalWindow)
      root.render(<ArkmeRecordingSurface onOpenRecordingImport={() => {}} recordingRefreshRevision={0} />)
      await vi.advanceTimersByTimeAsync(250)
    })
    expect(watchCalls).toBeGreaterThan(0)
    expect(host.textContent).toContain('通知跳转今日原句')

    // Cross-device upload auto-discovers while viewing today opened from notification!
    uploaded = true
    watchItems = [
      ...watchItems,
      makeWatchItem({ taskKey: 'r16f6-2', sessionKey: 'sk-r16f6-2', startAtMillis: DAY_STAMP + 11 * 3_600_000, endAtMillis: DAY_STAMP + 11 * 3_600_000 + 60_000 }),
    ]
    await act(async () => {
      recordingRealtimeSignals.wake(ACCOUNT, 'recording_day_changed')
      await vi.advanceTimersByTimeAsync(400)
    })
    expect(host.textContent).toContain('通知页跨端自动发现新句')

    // Part B: Open a foreign-timezone notification window on today's civil date (America/Los_Angeles vs UTC).
    const foreignWindow = recordingZonedWindow('2026-12-23', 'America/Los_Angeles')
    watchCalls = 0
    await act(async () => {
      arkmeUi.showRecordingTarget(foreignWindow.dateStamp, foreignWindow.dateStamp, undefined, foreignWindow)
      await vi.advanceTimersByTimeAsync(250)
    })
    // Foreign-timezone frozen window stays isolated from live watch.
    expect(watchCalls).toBe(0)

    // Click yesterday (22) then click "回到今日" -> clears stale ui.recordingTarget and re-enables watch!
    const day22Btn = [...host.querySelectorAll<HTMLButtonElement>('button')].find(b => b.querySelector('strong')?.textContent === '22')!
    await act(async () => { day22Btn.click(); await vi.advanceTimersByTimeAsync(100) })
    const backTodayBtn = [...host.querySelectorAll<HTMLButtonElement>('button')].find(b => b.textContent?.includes('回到今日'))!
    await act(async () => { backTodayBtn.click(); await vi.advanceTimersByTimeAsync(250) })
    expect(arkmeUi.getSnapshot().recordingTarget).toBeUndefined()
    expect(watchCalls).toBeGreaterThan(0)
  })

  it.each(['playing', 'paused'] as const)('stops and releases %s seek-window playback when the end-of-day recording is deleted cross-device (R17-F4)', async mode => {
    const startAm = 9 * 3_600_000
    const startPm = 9 * 3_600_000 + 20 * 60_000
    const itemAm = makeTranscriptItem('u-r17f4-am', 'sk-r17f4-am', '上午留存录音句', startAm)
    const itemPm = makeTranscriptItem('u-r17f4-pm', 'sk-r17f4-pm', '将被删除的末段录音句', startPm)
    let pmDeleted = false
    let watchItems: RecordingWatchItem[] = [
      makeWatchItem({ taskKey: 'r17f4-am', sessionKey: 'sk-r17f4-am', startAtMillis: DAY_STAMP + startAm, endAtMillis: DAY_STAMP + startAm + 60_000 }),
      makeWatchItem({ taskKey: 'r17f4-pm', sessionKey: 'sk-r17f4-pm', startAtMillis: DAY_STAMP + startPm, endAtMillis: DAY_STAMP + startPm + 60_000 }),
    ]
    recordingRealtimeSignals.setConnected(ACCOUNT, true)

    const originalAudio = globalThis.Audio
    const createdAudios: Array<{ src: string; paused: boolean; playCalls: number; pauseCalls: number }> = []
    class StubAudio extends EventTarget {
      src = ''
      currentTime = 0
      duration = 10
      paused = true
      playbackRate = 1
      playCalls = 0
      pauseCalls = 0
      constructor(src = '') {
        super()
        this.src = src
        createdAudios.push(this)
      }
      play = () => { this.paused = false; this.playCalls += 1; return Promise.resolve() }
      pause = () => { this.paused = true; this.pauseCalls += 1 }
      load = () => {}
    }
    vi.stubGlobal('Audio', StubAudio)

    try {
      mocks.call.mockImplementation(async (op: string, params: Record<string, unknown>) => {
        if (op === 'recordings.calendar') return { days: [] }
        if (op === 'recordings.cache.read' || op === 'recordings.cache.calendar' || op === 'recordings.cache.surface-state') return null
        if (op === 'recordings.summary-model-config') return { options: [] }
        if (op === 'recordings.delivery.page') return { items: [], hasMore: false, nextOffset: 0 }
        if (op === 'recordings.import.history') return { items: [], hasMore: false, nextOffset: 0 }
        if (op === 'recordings.watch') {
          const pendingRefs = (params.pendingSessionRefs as string[] | undefined) ?? []
          const unavailableTaskKeys = pendingRefs
            .filter(ref => !watchItems.some(it => it.sessionRef === ref))
            .map(ref => ref.replace(/^s?ref-/, ''))
          return {
            items: [...watchItems],
            headCount: watchItems.length,
            nextCursor: '',
            realtimeInvalidation: true,
            ...(unavailableTaskKeys.length > 0 ? { unavailableTaskKeys } : {}),
          } satisfies RecordingWatchPage
        }
        if (op === 'recordings.day') {
          const day = makeDayResponse([itemAm], pmDeleted ? 'view-r17f4-v2' : 'view-r17f4-v1', { nextCursor: 'page-2' })
          day.transcript.retainedSnapshot = true
          const part = params.part as keyof ArkmeRecordingDay | undefined
          return part ? { dateStamp: day.dateStamp, totalDurationMillis: day.totalDurationMillis, [part]: day[part] } : day
        }
        if (op === 'recordings.transcript.page') {
          const extra = makeTranscriptItem('u-r17f4-am2', 'sk-r17f4-am', '上午续页句', startAm + 30_000)
          const page = makeDayResponse([extra], pmDeleted ? 'view-r17f4-v2' : 'view-r17f4-v1', { nextCursor: 'page-3' }).transcript
          page.retainedSnapshot = true
          return page
        }
        if (op === 'recordings.day.overview') {
          return {
            viewRef: pmDeleted ? 'view-r17f4-v2' : 'view-r17f4-v1',
            items: pmDeleted
              ? [{ ...itemAm, textPreview: itemAm.text, textCount: itemAm.text.length }]
              : [
                  { ...itemAm, textPreview: itemAm.text, textCount: itemAm.text.length },
                  { ...itemPm, textPreview: itemPm.text, textCount: itemPm.text.length },
                ],
          }
        }
        if (op === 'recordings.transcript.seek') {
          if (pmDeleted) {
            return {
              dateStamp: DAY_STAMP,
              transcriptSource: 'system',
              viewRef: 'view-r17f4-v2',
              items: [itemAm],
              focusItemId: itemAm.itemId,
              prevCursor: '',
              nextCursor: '',
              hasMoreBefore: false,
              hasMoreAfter: false,
            }
          }
          return {
            dateStamp: DAY_STAMP,
            transcriptSource: 'system',
            viewRef: 'view-r17f4-v1',
            items: [itemPm],
            focusItemId: itemPm.itemId,
            prevCursor: 'prev-c1',
            nextCursor: '',
            hasMoreBefore: true,
            hasMoreAfter: false,
          }
        }
        if (op === 'recordings.playback.open') {
          const ref = String(params.itemRef ?? '')
          return { playbackRef: `pb-${ref}`, mimeType: 'audio/mpeg', startOffsetMillis: 0, endOffsetMillis: 10_000 }
        }
        if (op === 'recordings.transcript.versions') return { versions: [] }
        if (op === 'recordings.entities') return { entities: [], pollable: false, version: 'v1' }
        return {}
      })

      await act(async () => {
        root.render(<ArkmeRecordingSurface onOpenRecordingImport={() => {}} recordingRefreshRevision={0} />)
        await vi.advanceTimersByTimeAsync(200)
      })

      // Jump to second timeline segment -> opens seek window on itemPm.
      const overviewBar = host.querySelector<HTMLElement>('[role="scrollbar"]')!
      await act(async () => { overviewBar.focus(); await vi.advanceTimersByTimeAsync(50) })
      const secondSeg = host.querySelector<HTMLButtonElement>('button[data-recording-segment-index="1"]')!
      await act(async () => { secondSeg.click(); await vi.advanceTimersByTimeAsync(150) })
      expect(host.textContent).toContain('将被删除的末段录音句')

      // Start playback on itemPm via double-click.
      const pmRow = host.querySelector<HTMLElement>('[data-recording-transcript-item="u-r17f4-pm"]')!
      await act(async () => {
        pmRow.dispatchEvent(new MouseEvent('dblclick', { bubbles: true }))
        await vi.advanceTimersByTimeAsync(150)
      })
      expect(createdAudios).toHaveLength(1)
      const pmAudio = createdAudios[0]!
      expect(pmAudio.playCalls).toBe(1)
      expect(pmAudio.paused).toBe(false)

      if (mode === 'paused') {
        const pauseBtn = host.querySelector<HTMLButtonElement>('[data-recording-day-overview] button[data-recording-playback-control]')!
        await act(async () => { pauseBtn.click(); await vi.advanceTimersByTimeAsync(50) })
        expect(pmAudio.paused).toBe(true)
      }
      const pmPlayCallsBeforeDelete = pmAudio.playCalls
      const pmPauseCallsBeforeDelete = pmAudio.pauseCalls

      // Cross-device deletion removes itemPm while itemAm stays.
      pmDeleted = true
      watchItems = [watchItems[0]!]
      await act(async () => {
        recordingRealtimeSignals.wake(ACCOUNT, 'recording_day_changed')
        await vi.advanceTimersByTimeAsync(400)
      })

      expect(host.textContent).toContain('上午留存录音句')
      expect(host.textContent).not.toContain('将被删除的末段录音句')
      expect(pmAudio.paused).toBe(true)
      expect(pmAudio.pauseCalls).toBeGreaterThan(pmPauseCallsBeforeDelete)
      // Active playback & playhead for the deleted recording are completely cleared so it cannot be resumed!
      expect(host.querySelector('[data-recording-day-overview] button[data-recording-playback-control]')).toBeNull()

      // Selecting the remaining morning row starts fresh playback on itemAm without touching deleted pmAudio.
      const amRow = host.querySelector<HTMLElement>('[data-recording-transcript-item="u-r17f4-am"]')!
      await act(async () => {
        amRow.dispatchEvent(new MouseEvent('dblclick', { bubbles: true }))
        await vi.advanceTimersByTimeAsync(150)
      })
      expect(pmAudio.playCalls).toBe(pmPlayCallsBeforeDelete)
      expect(createdAudios.length).toBe(2)
      expect(createdAudios[1]!.src).toContain('pb-ref-u-r17f4-am')
    } finally {
      vi.stubGlobal('Audio', originalAudio)
    }
  })

  it('stops full-day playback even when transcript refresh fails 503 leaving the stale row visible, once watch confirms removal (R18-F1)', async () => {
    const startAt = 9 * 3_600_000
    const row = makeTranscriptItem('u-r18f1-1', 'sk-r18f1-1', '普通全天正在播放的录音', startAt)
    let removed = false
    let failDayRefresh = false
    let watchItems: RecordingWatchItem[] = [
      makeWatchItem({ taskKey: 'r18f1-1', sessionKey: 'sk-r18f1-1', startAtMillis: DAY_STAMP + startAt, endAtMillis: DAY_STAMP + startAt + 60_000 }),
    ]
    recordingRealtimeSignals.setConnected(ACCOUNT, true)

    const originalAudio = globalThis.Audio
    const createdAudios: Array<{ src: string; paused: boolean; playCalls: number; pauseCalls: number }> = []
    class StubAudio extends EventTarget {
      src = ''
      currentTime = 0
      duration = 10
      paused = true
      playbackRate = 1
      playCalls = 0
      pauseCalls = 0
      constructor(src = '') {
        super()
        this.src = src
        createdAudios.push(this)
      }
      play = () => { this.paused = false; this.playCalls += 1; return Promise.resolve() }
      pause = () => { this.paused = true; this.pauseCalls += 1 }
      load = () => {}
    }
    vi.stubGlobal('Audio', StubAudio)

    try {
      mocks.call.mockImplementation(async (op: string, params: Record<string, unknown>) => {
        if (op === 'recordings.calendar') return { days: [] }
        if (op === 'recordings.cache.read' || op === 'recordings.cache.calendar' || op === 'recordings.cache.surface-state') return null
        if (op === 'recordings.summary-model-config') return { options: [] }
        if (op === 'recordings.delivery.page') return { items: [], hasMore: false, nextOffset: 0 }
        if (op === 'recordings.import.history') return { items: [], hasMore: false, nextOffset: 0 }
        if (op === 'recordings.watch') {
          const pendingRefs = (params.pendingSessionRefs as string[] | undefined) ?? []
          const unavailableTaskKeys = pendingRefs
            .filter(ref => !watchItems.some(it => it.sessionRef === ref))
            .map(ref => ref.replace(/^s?ref-/, ''))
          return {
            items: [...watchItems],
            headCount: watchItems.length,
            nextCursor: '',
            realtimeInvalidation: true,
            ...(unavailableTaskKeys.length > 0 ? { unavailableTaskKeys } : {}),
          } satisfies RecordingWatchPage
        }
        if (op === 'recordings.day') {
          if (failDayRefresh && params.part === 'transcript') {
            throw new Error('transient transcript 503')
          }
          const day = makeDayResponse([row], 'view-r18f1-v1')
          const part = params.part as keyof ArkmeRecordingDay | undefined
          return part ? { dateStamp: day.dateStamp, totalDurationMillis: day.totalDurationMillis, [part]: day[part] } : day
        }
        if (op === 'recordings.day.overview') return { viewRef: 'view-r18f1-v1', items: [{ ...row, textPreview: row.text, textCount: row.text.length }] }
        if (op === 'recordings.playback.open') return { playbackRef: 'pb-r18f1-1', mimeType: 'audio/mpeg', startOffsetMillis: 0, endOffsetMillis: 10_000 }
        if (op === 'recordings.transcript.versions') return { versions: [] }
        if (op === 'recordings.entities') return { entities: [], pollable: false, version: 'v1' }
        return {}
      })

      await act(async () => {
        root.render(<ArkmeRecordingSurface onOpenRecordingImport={() => {}} recordingRefreshRevision={0} />)
        await vi.advanceTimersByTimeAsync(200)
      })
      expect(host.textContent).toContain('普通全天正在播放的录音')

      // Start playback in normal full-day transcript view (neither seeked nor located).
      const domRow = host.querySelector<HTMLElement>('[data-recording-transcript-item="u-r18f1-1"]')!
      await act(async () => {
        domRow.dispatchEvent(new MouseEvent('dblclick', { bubbles: true }))
        await vi.advanceTimersByTimeAsync(150)
      })
      expect(createdAudios).toHaveLength(1)
      const audio = createdAudios[0]!
      expect(audio.paused).toBe(false)
      const pauseBefore = audio.pauseCalls

      // Session is deleted cross-device: watch confirms removal, while transcript refresh fails 503
      // so the stale row remains displayed in the DOM!
      removed = true
      failDayRefresh = true
      watchItems = []
      await act(async () => {
        recordingRealtimeSignals.wake(ACCOUNT, 'recording_day_changed')
        await vi.advanceTimersByTimeAsync(400)
      })
      expect(removed).toBe(true)
      // Stale row is still visible due to transcript 503, yet playback MUST have stopped & released media!
      expect(host.textContent).toContain('普通全天正在播放的录音')
      expect(audio.paused).toBe(true)
      expect(audio.pauseCalls).toBeGreaterThan(pauseBefore)
      expect(host.querySelector('[data-recording-day-overview] button[data-recording-playback-control]')).toBeNull()
    } finally {
      vi.stubGlobal('Audio', originalAudio)
    }
  })

  it('retries unsealed active recording delivery after transient 503 under SSE online without dropping the wake, and avoids redundant double-fetch after success', async () => {
    let sealed = false
    let receivedBytes = 512 * 1024
    let failNextDelivery = false
    let deliveryCalls = 0
    let watchProgress = 0.2

    const buildActiveRow = () => ({
      taskKey: 'unsealed-503',
      sessionRef: 'sref-unsealed-503',
      ownership: 'self' as const,
      fileName: '未封口恢复测试.m4a',
      fileSize: sealed ? 2 * 1024 * 1024 : 0,
      parsedSize: receivedBytes,
      durationMillis: sealed ? 125_000 : 0,
      startAtMillis: DAY_STAMP + 9 * 3_600_000,
      endAtMillis: DAY_STAMP + 9 * 3_600_000 + 300_000,
      progress: watchProgress,
      status: 'uploading' as const,
      statusDetail: '同步中',
      createdAtMillis: DAY_STAMP + 9 * 3_600_000,
      updatedAtMillis: DAY_STAMP + 9 * 3_600_000 + 10_000,
      delivery: {
        registeredSources: 1,
        receivedSources: sealed ? 1 : 0,
        receivedBytes,
        expectedSources: sealed ? 1 : null,
        expectedBytes: sealed ? 2 * 1024 * 1024 : null,
        endReceived: sealed,
        intakeClosed: sealed,
        coverage: sealed ? 'complete' as const : 'partial' as const,
        captureStartAt: DAY_STAMP + 9 * 3_600_000,
        captureEndAt: sealed ? DAY_STAMP + 9 * 3_600_000 + 125_000 : null,
        displayEndAt: sealed ? DAY_STAMP + 9 * 3_600_000 + 125_000 : null,
        audioDurationMs: sealed ? 125_000 : null,
        durationFinal: sealed,
      },
    })

    const buildWatchRow = () => makeWatchItem({
      taskKey: 'unsealed-503',
      sessionKey: 'sk-unsealed-503',
      sessionRef: 'sref-unsealed-503',
      fileName: '未封口恢复测试.m4a',
      startAtMillis: DAY_STAMP + 9 * 3_600_000,
      endAtMillis: DAY_STAMP + 9 * 3_600_000 + 300_000,
      durationMillis: 300_000,
      status: 'uploading',
      statusDetail: '同步中',
      progress: watchProgress,
      pending: true,
      readable: false,
    })

    recordingRealtimeSignals.setConnected(ACCOUNT, true)
    mocks.call.mockImplementation(async (op: string, params: Record<string, unknown>) => {
      if (op === 'recordings.calendar') return { days: [] }
      if (op === 'recordings.cache.read' || op === 'recordings.cache.calendar' || op === 'recordings.cache.surface-state') return null
      if (op === 'recordings.summary-model-config') return { options: [] }
      if (op === 'recordings.import.list') return { items: [buildActiveRow()], owner: { state: 'available', hasMore: false } }
      if (op === 'recordings.import.history') return { items: [], hasMore: false, offset: 0 }
      if (op === 'recordings.files.storage') return { items: [] }
      if (op === 'recordings.delivery.page') {
        deliveryCalls += 1
        if (failNextDelivery) {
          failNextDelivery = false
          throw new Error('503 temporary delivery outage')
        }
        return { items: [buildActiveRow()], offset: 0, hasMore: false }
      }
      if (op === 'recordings.watch') {
        return { items: [buildWatchRow()], headCount: 1, nextCursor: '', realtimeInvalidation: true } satisfies RecordingWatchPage
      }
      if (op === 'recordings.day') {
        const day = makeDayResponse([], 'v-unsealed-503')
        const part = params.part as keyof ArkmeRecordingDay | undefined
        return part ? { dateStamp: day.dateStamp, totalDurationMillis: day.totalDurationMillis, [part]: day[part] } : day
      }
      if (op === 'recordings.day.overview') return { viewRef: 'v-unsealed-503', items: [] }
      if (op === 'recordings.transcript.versions') return { versions: [] }
      if (op === 'recordings.entities') return { entities: [], pollable: false, version: 'v1' }
      return {}
    })

    await act(async () => {
      root.render(<ArkmeRecordingSurface onOpenRecordingImport={() => {}} recordingRefreshRevision={0} />)
      await vi.advanceTimersByTimeAsync(150)
    })
    const filesTab = [...host.querySelectorAll('button')].find(btn => btn.textContent?.includes('音频文件'))!
    await act(async () => { filesTab.click(); await vi.advanceTimersByTimeAsync(150) })

    const rowBefore = host.querySelector('[data-recording-file-key="unsealed-503"]')
    expect(rowBefore).not.toBeNull()
    expect(rowBefore?.textContent).not.toContain('2分5秒')

    // 1. First SSE wake while still unsealed: must issue strictly 1 delivery.page read (NO redundant double-fetch
    //    even after subsequent progress-only watch tick re-runs the effect under the same baseToken).
    const callsBeforeWake1 = deliveryCalls
    receivedBytes = 1024 * 1024
    await act(async () => {
      recordingRealtimeSignals.wake(ACCOUNT, 'recording_day_changed')
      await vi.advanceTimersByTimeAsync(400)
    })
    expect(deliveryCalls).toBe(callsBeforeWake1 + 1)

    watchProgress = 0.55
    await act(async () => { await vi.advanceTimersByTimeAsync(5_500) })
    expect(deliveryCalls).toBe(callsBeforeWake1 + 1)

    // 2. Recording seals on server while baseToken stays identical; SSE wake hits transient 503 on delivery.page.
    //    Wake watermark must NOT be prematurely consumed -> 2s backoff retry recovers automatically under SSE online!
    sealed = true
    receivedBytes = 2 * 1024 * 1024
    failNextDelivery = true
    const callsBeforeWake2 = deliveryCalls
    await act(async () => {
      recordingRealtimeSignals.wake(ACCOUNT, 'recording_day_changed')
      await vi.advanceTimersByTimeAsync(400)
    })
    expect(deliveryCalls).toBe(callsBeforeWake2 + 1)
    expect(host.querySelector('[data-recording-file-key="unsealed-503"]')?.textContent).not.toContain('2分5秒')

    // No additional SSE wake: 2s backoff timer retries delivery.page, succeeds, updates duration, and stops cleanly!
    await act(async () => { await vi.advanceTimersByTimeAsync(2_200) })
    expect(deliveryCalls).toBe(callsBeforeWake2 + 2)
    expect(host.querySelector('[data-recording-file-key="unsealed-503"]')?.textContent).toContain('2分5秒')

    await act(async () => { await vi.advanceTimersByTimeAsync(5_500) })
    expect(deliveryCalls).toBe(callsBeforeWake2 + 2)
  })

  it('does not drop unsealed active recording seal refresh when SSE wake coincides with an overdue deep-step cross-midnight discovery', async () => {
    let sealed = false
    const buildUnsealedP0 = () => ({
      taskKey: 'unsealed-deep-p0',
      sessionRef: 'sref-unsealed-deep-p0',
      ownership: 'self' as const,
      fileName: '并发深页未封口.m4a',
      fileSize: sealed ? 3 * 1024 * 1024 : 0,
      parsedSize: sealed ? 3 * 1024 * 1024 : 512 * 1024,
      durationMillis: sealed ? 185_000 : 0,
      startAtMillis: DAY_STAMP + 10 * 3_600_000,
      endAtMillis: DAY_STAMP + 10 * 3_600_000 + 300_000,
      progress: 0.4,
      status: 'processing' as const,
      statusDetail: '处理中 · 40%',
      createdAtMillis: DAY_STAMP + 10 * 3_600_000,
      updatedAtMillis: DAY_STAMP + 10 * 3_600_000 + 10_000,
      delivery: {
        registeredSources: 1,
        receivedSources: sealed ? 1 : 0,
        receivedBytes: sealed ? 3 * 1024 * 1024 : 512 * 1024,
        expectedSources: sealed ? 1 : null,
        expectedBytes: sealed ? 3 * 1024 * 1024 : null,
        endReceived: sealed,
        intakeClosed: sealed,
        coverage: sealed ? 'complete' as const : 'partial' as const,
        captureStartAt: DAY_STAMP + 10 * 3_600_000,
        captureEndAt: sealed ? DAY_STAMP + 10 * 3_600_000 + 185_000 : null,
        displayEndAt: sealed ? DAY_STAMP + 10 * 3_600_000 + 185_000 : null,
        audioDurationMs: sealed ? 185_000 : null,
        durationFinal: sealed,
      },
    })
    const filler49 = Array.from({ length: 49 }, (_, idx) => ({
      taskKey: `deep-fill-${idx}`,
      sessionRef: `sref-deep-fill-${idx}`,
      ownership: 'self' as const,
      fileName: `占位-${idx}.m4a`,
      fileSize: 1024,
      parsedSize: 1024,
      durationMillis: 60_000,
      startAtMillis: DAY_STAMP - (idx + 2) * 86_400_000,
      endAtMillis: DAY_STAMP - (idx + 2) * 86_400_000 + 60_000,
      progress: 0.1,
      status: 'processing' as const,
      statusDetail: '处理中',
      createdAtMillis: DAY_STAMP - (idx + 2) * 86_400_000,
      updatedAtMillis: DAY_STAMP - (idx + 2) * 86_400_000 + 1_000,
    }))
    const page2Cross = {
      taskKey: 'deep-p2-cross',
      sessionRef: 'sref-deep-p2-cross',
      ownership: 'self' as const,
      fileName: '深页跨午夜录音.m4a',
      fileSize: 4096,
      parsedSize: 4096,
      durationMillis: 60_000,
      startAtMillis: DAY_STAMP - 10 * 60_000,
      endAtMillis: DAY_STAMP + 12 * 60_000,
      progress: 0.5,
      status: 'processing' as const,
      statusDetail: '处理中 · 50%',
      createdAtMillis: DAY_STAMP - 10 * 60_000,
      updatedAtMillis: DAY_STAMP + 12 * 60_000,
      delivery: {
        registeredSources: 1,
        receivedSources: 1,
        receivedBytes: 4096,
        expectedSources: 1,
        expectedBytes: 4096,
        endReceived: true,
        intakeClosed: true,
        coverage: 'complete' as const,
        captureStartAt: DAY_STAMP - 10 * 60_000,
        captureEndAt: DAY_STAMP + 12 * 60_000,
        displayEndAt: DAY_STAMP + 12 * 60_000,
        audioDurationMs: 60_000,
        durationFinal: true,
      },
    }
    const watchUnsealed = makeWatchItem({
      taskKey: 'unsealed-deep-p0',
      sessionKey: 'sk-unsealed-deep-p0',
      sessionRef: 'sref-unsealed-deep-p0',
      fileName: '并发深页未封口.m4a',
      startAtMillis: DAY_STAMP + 10 * 3_600_000,
      endAtMillis: DAY_STAMP + 10 * 3_600_000 + 300_000,
      durationMillis: 300_000,
      status: 'processing',
      statusDetail: '处理中 · 40%',
      progress: 0.4,
      pending: true,
      readable: false,
    })
    const deliveryOffsets: number[] = []
    let releaseDeepStep!: () => void
    let pauseOnOffset50 = false

    recordingRealtimeSignals.setConnected(ACCOUNT, true)
    mocks.call.mockImplementation(async (op: string, params: Record<string, unknown>) => {
      if (op === 'recordings.calendar') return { days: [] }
      if (op === 'recordings.cache.read' || op === 'recordings.cache.calendar' || op === 'recordings.cache.surface-state') return null
      if (op === 'recordings.summary-model-config') return { options: [] }
      if (op === 'recordings.import.list') return { items: [buildUnsealedP0()], owner: { state: 'available', hasMore: false } }
      if (op === 'recordings.import.history') return { items: [], hasMore: false, offset: 0 }
      if (op === 'recordings.files.storage') return { items: [] }
      if (op === 'recordings.delivery.page') {
        const offset = Number(params.offset ?? 0)
        deliveryOffsets.push(offset)
        if (offset === 0) return { items: [buildUnsealedP0(), ...filler49], offset: 0, hasMore: true, nextOffset: 50 }
        if (pauseOnOffset50) {
          pauseOnOffset50 = false
          await new Promise<void>(resolve => { releaseDeepStep = resolve })
        }
        return { items: [page2Cross], offset: 50, hasMore: false, nextOffset: 51 }
      }
      if (op === 'recordings.watch') {
        return { items: [watchUnsealed], headCount: 1, nextCursor: '', realtimeInvalidation: true } satisfies RecordingWatchPage
      }
      if (op === 'recordings.day') {
        const day = makeDayResponse([], 'v-deep-p0')
        const part = params.part as keyof ArkmeRecordingDay | undefined
        return part ? { dateStamp: day.dateStamp, totalDurationMillis: day.totalDurationMillis, [part]: day[part] } : day
      }
      if (op === 'recordings.day.overview') return { viewRef: 'v-deep-p0', items: [] }
      if (op === 'recordings.transcript.versions') return { versions: [] }
      if (op === 'recordings.entities') return { entities: [], pollable: false, version: 'v1' }
      return {}
    })

    await act(async () => {
      root.render(<ArkmeRecordingSurface onOpenRecordingImport={() => {}} recordingRefreshRevision={0} />)
      await vi.advanceTimersByTimeAsync(150)
    })
    const filesTab = [...host.querySelectorAll('button')].find(btn => btn.textContent?.includes('音频文件'))!
    await act(async () => { filesTab.click(); await vi.advanceTimersByTimeAsync(150) })
    deliveryOffsets.length = 0

    // Wake 1 scans page 0 (unsealed-deep-p0 still unsealed) and schedules deep-step at offset=50 in +2000ms.
    await act(async () => {
      recordingRealtimeSignals.wake(ACCOUNT, 'recording_day_changed')
      await vi.advanceTimersByTimeAsync(300)
    })
    expect(deliveryOffsets).toEqual([0])

    // Advance wall clock past deepDueAt so activeDiscoveryMode === 'deep-step' coincides with Wake 2
    // in the exact same effect run (deliverySyncInFlight === false, zero errors):
    // offset=50 deep-step runs first (runDiscoveryPageOnly=true), then page-0 target MUST still run next tick!
    sealed = true
    pauseOnOffset50 = true
    vi.setSystemTime(Date.now() + 2_100)
    await act(async () => {
      recordingRealtimeSignals.wake(ACCOUNT, 'recording_day_changed')
      await vi.advanceTimersByTimeAsync(250)
    })
    expect(deliveryOffsets).toEqual([0, 50])

    // Finish offset=50 deep-step (zero errors): pending page-0 target MUST still execute immediately and show sealed 3分5秒!
    await act(async () => {
      releaseDeepStep()
      await vi.advanceTimersByTimeAsync(100)
    })
    expect(deliveryOffsets).toEqual([0, 50, 0])
    expect(host.querySelector('[data-recording-file-key="unsealed-deep-p0"]')?.textContent).toContain('3分5秒')
  })

  it('resets unsealed delivery wake watermark across midnight day rollover so the new day first SSE wake refreshes delivery immediately', async () => {
    const DAY1_START = new Date(2026, 11, 23, 0, 0, 0).getTime()
    const DAY2_START = new Date(2026, 11, 24, 0, 0, 0).getTime()
    vi.setSystemTime(new Date(2026, 11, 23, 23, 59, 50))

    let day1Sealed = false
    let day2Sealed = false
    let deliveryCalls = 0
    const buildCrossRow = () => ({
      taskKey: 'cross-midnight-rec',
      sessionRef: 'sref-cross-midnight-rec',
      ownership: 'self' as const,
      fileName: '跨零点未封口.m4a',
      fileSize: day1Sealed ? 2 * 1024 * 1024 : 0,
      parsedSize: day1Sealed ? 2 * 1024 * 1024 : 512 * 1024,
      durationMillis: day1Sealed ? 395_000 : 0,
      startAtMillis: DAY1_START + 23 * 3_600_000 + 55 * 60_000,
      endAtMillis: DAY2_START + 5 * 60_000,
      progress: 0.3,
      status: 'uploading' as const,
      statusDetail: '同步中',
      createdAtMillis: DAY1_START + 23 * 3_600_000 + 55 * 60_000,
      updatedAtMillis: DAY1_START + 23 * 3_600_000 + 59 * 60_000,
      delivery: {
        registeredSources: 1,
        receivedSources: day1Sealed ? 1 : 0,
        receivedBytes: day1Sealed ? 2 * 1024 * 1024 : 512 * 1024,
        expectedSources: day1Sealed ? 1 : null,
        expectedBytes: day1Sealed ? 2 * 1024 * 1024 : null,
        endReceived: day1Sealed,
        intakeClosed: day1Sealed,
        coverage: day1Sealed ? 'complete' as const : 'partial' as const,
        captureStartAt: DAY1_START + 23 * 3_600_000 + 55 * 60_000,
        captureEndAt: day1Sealed ? DAY2_START + 95_000 : null,
        displayEndAt: day1Sealed ? DAY2_START + 95_000 : null,
        audioDurationMs: day1Sealed ? 395_000 : null,
        durationFinal: day1Sealed,
      },
    })
    const buildDay2Row = () => ({
      taskKey: 'day2-fresh-rec',
      sessionRef: 'sref-day2-fresh-rec',
      ownership: 'self' as const,
      fileName: '次日首条录音.m4a',
      fileSize: day2Sealed ? 3 * 1024 * 1024 : 0,
      parsedSize: day2Sealed ? 3 * 1024 * 1024 : 512 * 1024,
      durationMillis: day2Sealed ? 135_000 : 0,
      startAtMillis: DAY2_START + 1_000,
      endAtMillis: DAY2_START + 300_000,
      progress: 0.4,
      status: 'uploading' as const,
      statusDetail: '同步中',
      createdAtMillis: DAY2_START + 1_000,
      updatedAtMillis: DAY2_START + 2_000,
      delivery: {
        registeredSources: 1,
        receivedSources: day2Sealed ? 1 : 0,
        receivedBytes: day2Sealed ? 3 * 1024 * 1024 : 512 * 1024,
        expectedSources: day2Sealed ? 1 : null,
        expectedBytes: day2Sealed ? 3 * 1024 * 1024 : null,
        endReceived: day2Sealed,
        intakeClosed: day2Sealed,
        coverage: day2Sealed ? 'complete' as const : 'partial' as const,
        captureStartAt: DAY2_START + 1_000,
        captureEndAt: day2Sealed ? DAY2_START + 136_000 : null,
        displayEndAt: day2Sealed ? DAY2_START + 136_000 : null,
        audioDurationMs: day2Sealed ? 135_000 : null,
        durationFinal: day2Sealed,
      },
    })
    const watchCross = makeWatchItem({
      taskKey: 'cross-midnight-rec',
      sessionKey: 'sk-cross-midnight-rec',
      sessionRef: 'sref-cross-midnight-rec',
      fileName: '跨零点未封口.m4a',
      startAtMillis: DAY1_START + 23 * 3_600_000 + 55 * 60_000,
      endAtMillis: DAY2_START + 5 * 60_000,
      durationMillis: 600_000,
      status: 'uploading',
      statusDetail: '同步中',
      progress: 0.3,
      pending: true,
      readable: false,
    })
    const watchDay2 = makeWatchItem({
      taskKey: 'day2-fresh-rec',
      sessionKey: 'sk-day2-fresh-rec',
      sessionRef: 'sref-day2-fresh-rec',
      fileName: '次日首条录音.m4a',
      startAtMillis: DAY2_START + 1_000,
      endAtMillis: DAY2_START + 300_000,
      durationMillis: 299_000,
      status: 'uploading',
      statusDetail: '同步中',
      progress: 0.4,
      pending: true,
      readable: false,
    })

    let isDay2 = false
    recordingRealtimeSignals.setConnected(ACCOUNT, true)
    mocks.call.mockImplementation(async (op: string, params: Record<string, unknown>) => {
      if (op === 'recordings.calendar') return { days: [] }
      if (op === 'recordings.cache.read' || op === 'recordings.cache.calendar' || op === 'recordings.cache.surface-state') return null
      if (op === 'recordings.summary-model-config') return { options: [] }
      if (op === 'recordings.import.list') {
        return { items: isDay2 ? [buildCrossRow(), buildDay2Row()] : [buildCrossRow()], owner: { state: 'available', hasMore: false } }
      }
      if (op === 'recordings.import.history') return { items: [], hasMore: false, offset: 0 }
      if (op === 'recordings.files.storage') return { items: [] }
      if (op === 'recordings.delivery.page') {
        deliveryCalls += 1
        return { items: isDay2 ? [buildCrossRow(), buildDay2Row()] : [buildCrossRow()], offset: 0, hasMore: false }
      }
      if (op === 'recordings.watch') {
        const reqDateStamp = Number(params.dateStamp ?? DAY1_START)
        const items = reqDateStamp >= DAY2_START ? [watchCross, watchDay2] : [watchCross]
        return { items, headCount: items.length, nextCursor: '', realtimeInvalidation: true } satisfies RecordingWatchPage
      }
      if (op === 'recordings.day') {
        const reqDateStamp = Number(params.dateStamp ?? DAY1_START)
        const day = { ...makeDayResponse([], reqDateStamp >= DAY2_START ? 'v-day2' : 'v-day1'), dateStamp: reqDateStamp }
        day.transcript.dateStamp = reqDateStamp
        const part = params.part as keyof ArkmeRecordingDay | undefined
        return part ? { dateStamp: day.dateStamp, totalDurationMillis: day.totalDurationMillis, [part]: day[part] } : day
      }
      if (op === 'recordings.day.overview') return { viewRef: isDay2 ? 'v-day2' : 'v-day1', items: [] }
      if (op === 'recordings.transcript.versions') return { versions: [] }
      if (op === 'recordings.entities') return { entities: [], pollable: false, version: 'v1' }
      return {}
    })

    await act(async () => {
      root.render(<ArkmeRecordingSurface onOpenRecordingImport={() => {}} recordingRefreshRevision={0} />)
      await vi.advanceTimersByTimeAsync(150)
    })
    const filesTab = [...host.querySelectorAll('button')].find(btn => btn.textContent?.includes('音频文件'))!
    await act(async () => { filesTab.click(); await vi.advanceTimersByTimeAsync(150) })

    // Drive 3 SSE wakes on Day 1 so Day 1 watermark reaches 3.
    for (let i = 0; i < 3; i += 1) {
      await act(async () => {
        recordingRealtimeSignals.wake(ACCOUNT, 'recording_day_changed')
        await vi.advanceTimersByTimeAsync(350)
      })
    }

    // Cross midnight into Day 2: ArkmeRecordingSurface advances dateStamp and watch.sseWakeRevision resets to 0!
    isDay2 = true
    await act(async () => {
      await vi.advanceTimersByTimeAsync(12_000)
    })
    expect(host.querySelector('[data-recording-file-key="cross-midnight-rec"]')).not.toBeNull()
    expect(host.querySelector('[data-recording-file-key="day2-fresh-rec"]')).not.toBeNull()

    // Seal both recordings on Day 2 and send Day 2's VERY FIRST SSE wake (sseWakeRevision = 1 < Day 1's 3):
    // BOTH must refresh immediately and display their final sealed durations!
    day1Sealed = true
    day2Sealed = true
    const callsBeforeDay2Wake1 = deliveryCalls
    await act(async () => {
      recordingRealtimeSignals.wake(ACCOUNT, 'recording_day_changed')
      await vi.advanceTimersByTimeAsync(350)
    })
    expect(deliveryCalls).toBe(callsBeforeDay2Wake1 + 1)
    expect(host.querySelector('[data-recording-file-key="cross-midnight-rec"]')?.textContent).toContain('6分35秒')
    expect(host.querySelector('[data-recording-file-key="day2-fresh-rec"]')?.textContent).toContain('2分15秒')
  })

  it('keeps legacy 15s unsealed delivery fallback active when switching from today notification window back to local window on the same date', async () => {
    const todayLocalEnd = new Date(2026, 11, 24, 0, 0, 0).getTime()
    const todayLocalWindow = {
      date: '2026-12-23',
      timeZone: Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC',
      dateStamp: DAY_STAMP,
      endStamp: todayLocalEnd,
    }
    let sealed = false
    const buildRow = () => ({
      taskKey: 'notif-legacy-rec',
      sessionRef: 'sref-notif-legacy-rec',
      ownership: 'self' as const,
      fileName: '通知切回老后端未封口.m4a',
      fileSize: sealed ? 2 * 1024 * 1024 : 0,
      parsedSize: sealed ? 2 * 1024 * 1024 : 512 * 1024,
      durationMillis: sealed ? 145_000 : 0,
      startAtMillis: DAY_STAMP + 9 * 3_600_000,
      endAtMillis: DAY_STAMP + 9 * 3_600_000 + 300_000,
      progress: 0.35,
      status: 'uploading' as const,
      statusDetail: '同步中',
      createdAtMillis: DAY_STAMP + 9 * 3_600_000,
      updatedAtMillis: DAY_STAMP + 9 * 3_600_000 + 10_000,
      delivery: {
        registeredSources: 1,
        receivedSources: sealed ? 1 : 0,
        receivedBytes: sealed ? 2 * 1024 * 1024 : 512 * 1024,
        expectedSources: sealed ? 1 : null,
        expectedBytes: sealed ? 2 * 1024 * 1024 : null,
        endReceived: sealed,
        intakeClosed: sealed,
        coverage: sealed ? 'complete' as const : 'partial' as const,
        captureStartAt: DAY_STAMP + 9 * 3_600_000,
        captureEndAt: sealed ? DAY_STAMP + 9 * 3_600_000 + 145_000 : null,
        displayEndAt: sealed ? DAY_STAMP + 9 * 3_600_000 + 145_000 : null,
        audioDurationMs: sealed ? 145_000 : null,
        durationFinal: sealed,
      },
    })
    const watchRow = makeWatchItem({
      taskKey: 'notif-legacy-rec',
      sessionKey: 'sk-notif-legacy-rec',
      sessionRef: 'sref-notif-legacy-rec',
      fileName: '通知切回老后端未封口.m4a',
      startAtMillis: DAY_STAMP + 9 * 3_600_000,
      endAtMillis: DAY_STAMP + 9 * 3_600_000 + 300_000,
      durationMillis: 300_000,
      status: 'uploading',
      statusDetail: '同步中',
      progress: 0.35,
      pending: true,
      readable: false,
    })

    // Legacy backend: realtimeInvalidation === false, SSE disconnected.
    mocks.call.mockImplementation(async (op: string, params: Record<string, unknown>) => {
      if (op === 'recordings.calendar') return { days: [] }
      if (op === 'recordings.cache.read' || op === 'recordings.cache.calendar' || op === 'recordings.cache.surface-state') return null
      if (op === 'recordings.summary-model-config') return { options: [] }
      if (op === 'recordings.import.list') return { items: [buildRow()], owner: { state: 'available', hasMore: false } }
      if (op === 'recordings.import.history') return { items: [], hasMore: false, offset: 0 }
      if (op === 'recordings.files.storage') return { items: [] }
      if (op === 'recordings.delivery.page') return { items: [buildRow()], offset: 0, hasMore: false }
      if (op === 'recordings.watch') {
        return { items: [watchRow], headCount: 1, nextCursor: '', realtimeInvalidation: false } satisfies RecordingWatchPage
      }
      if (op === 'recordings.day') {
        const day = makeDayResponse([], 'v-notif-legacy')
        const part = params.part as keyof ArkmeRecordingDay | undefined
        return part ? { dateStamp: day.dateStamp, totalDurationMillis: day.totalDurationMillis, [part]: day[part] } : day
      }
      if (op === 'recordings.day.overview') return { viewRef: 'v-notif-legacy', items: [] }
      if (op === 'recordings.transcript.versions') return { versions: [] }
      if (op === 'recordings.entities') return { entities: [], pollable: false, version: 'v1' }
      return {}
    })

    await act(async () => {
      arkmeUi.showRecordingTarget(DAY_STAMP, DAY_STAMP, undefined, todayLocalWindow)
      root.render(<ArkmeRecordingSurface onOpenRecordingImport={() => {}} recordingRefreshRevision={0} />)
      await vi.advanceTimersByTimeAsync(200)
    })
    const filesTab = [...host.querySelectorAll('button')].find(btn => btn.textContent?.includes('音频文件'))!
    await act(async () => { filesTab.click(); await vi.advanceTimersByTimeAsync(200) })
    expect(host.querySelector('[data-recording-file-key="notif-legacy-rec"]')).not.toBeNull()
    expect(host.querySelector('[data-recording-file-key="notif-legacy-rec"]')?.textContent).not.toContain('2分25秒')

    // Click today's calendar cell (23): clears ui.recordingTarget so dayWindow changes from
    // todayLocalWindow -> undefined while dateStamp === DAY_STAMP and active === true stay unchanged!
    const day23Btn = [...host.querySelectorAll<HTMLButtonElement>('button')].find(b => b.querySelector('strong')?.textContent === '23')!
    await act(async () => { day23Btn.click(); await vi.advanceTimersByTimeAsync(200) })
    expect(arkmeUi.getSnapshot().recordingTarget).toBeUndefined()

    // Seal recording on legacy server (same baseToken) and advance past 15s fallback interval:
    // reconciledWatchVersionsRef reset symmetrically with dayWindow -> 15s fallback MUST fire and render 2分25秒!
    sealed = true
    await act(async () => { await vi.advanceTimersByTimeAsync(16_000) })
    expect(host.querySelector('[data-recording-file-key="notif-legacy-rec"]')?.textContent).toContain('2分25秒')
  })

  it('resets cross-day discovery SSE wake watermark when switching from today notification window back to local window so the first SSE wake discovers cross-midnight captures', async () => {
    const todayLocalEnd = new Date(2026, 11, 24, 0, 0, 0).getTime()
    const todayLocalWindow = {
      date: '2026-12-23',
      timeZone: Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC',
      dateStamp: DAY_STAMP,
      endStamp: todayLocalEnd,
    }
    const baseWatch = makeWatchItem({
      taskKey: 'notif-sse-base',
      sessionKey: 'sk-notif-sse-base',
      sessionRef: 'sref-notif-sse-base',
      fileName: '今日基线.m4a',
      startAtMillis: DAY_STAMP + 8 * 3_600_000,
      endAtMillis: DAY_STAMP + 8 * 3_600_000 + 60_000,
    })
    const crossMidnightActive = {
      taskKey: 'cross-after-window-switch',
      sessionRef: 'sref-cross-after-window-switch',
      ownership: 'self' as const,
      fileName: '切窗后跨午夜捕获.m4a',
      fileSize: 2048,
      parsedSize: 2048,
      durationMillis: 90_000,
      startAtMillis: DAY_STAMP - 600_000,
      endAtMillis: DAY_STAMP + 900_000,
      progress: 0.6,
      status: 'processing' as const,
      statusDetail: '处理中 · 60%',
      createdAtMillis: DAY_STAMP - 600_000,
      updatedAtMillis: DAY_STAMP + 900_000,
      delivery: {
        registeredSources: 1,
        receivedSources: 1,
        receivedBytes: 2048,
        expectedSources: 1,
        expectedBytes: 2048,
        endReceived: true,
        intakeClosed: true,
        coverage: 'complete' as const,
        captureStartAt: DAY_STAMP - 600_000,
        captureEndAt: DAY_STAMP + 900_000,
        displayEndAt: DAY_STAMP + 900_000,
        audioDurationMs: 90_000,
        durationFinal: true,
      },
    }
    let showCrossAfterSwitch = false
    let deliveryCalls = 0
    let historyCalls = 0

    recordingRealtimeSignals.setConnected(ACCOUNT, true)
    mocks.call.mockImplementation(async (op: string, params: Record<string, unknown>) => {
      if (op === 'recordings.calendar') return { days: [] }
      if (op === 'recordings.cache.read' || op === 'recordings.cache.calendar' || op === 'recordings.cache.surface-state') return null
      if (op === 'recordings.summary-model-config') return { options: [] }
      if (op === 'recordings.import.list') return { items: [], owner: { state: 'available', hasMore: false } }
      if (op === 'recordings.import.history') {
        historyCalls += 1
        return { items: [], hasMore: false, offset: 0 }
      }
      if (op === 'recordings.files.storage') return { items: [] }
      if (op === 'recordings.delivery.page') {
        deliveryCalls += 1
        return { items: showCrossAfterSwitch ? [crossMidnightActive] : [], offset: 0, hasMore: false }
      }
      if (op === 'recordings.watch') {
        const refs = (params.pendingSessionRefs as string[] | undefined) ?? []
        if (showCrossAfterSwitch && refs.includes('sref-cross-after-window-switch')) {
          return {
            items: [
              baseWatch,
              makeWatchItem({
                taskKey: 'cross-after-window-switch',
                sessionKey: 'sk-cross-after-window-switch',
                sessionRef: 'sref-cross-after-window-switch',
                fileName: '切窗后跨午夜捕获.m4a',
                startAtMillis: crossMidnightActive.startAtMillis,
                endAtMillis: crossMidnightActive.endAtMillis,
                status: 'processing',
                pending: true,
                readable: false,
              }),
            ],
            headCount: 1,
            nextCursor: '',
            realtimeInvalidation: true,
          } satisfies RecordingWatchPage
        }
        return { items: [baseWatch], headCount: 1, nextCursor: '', realtimeInvalidation: true } satisfies RecordingWatchPage
      }
      if (op === 'recordings.day') {
        const day = makeDayResponse([makeTranscriptItem('u-notif-base', 'sk-notif-sse-base', '今日基线文本', 8 * 3_600_000)], 'v-notif-sse')
        const part = params.part as keyof ArkmeRecordingDay | undefined
        return part ? { dateStamp: day.dateStamp, totalDurationMillis: day.totalDurationMillis, [part]: day[part] } : day
      }
      if (op === 'recordings.day.overview') return { viewRef: 'v-notif-sse', items: [] }
      if (op === 'recordings.transcript.versions') return { versions: [] }
      if (op === 'recordings.entities') return { entities: [], pollable: false, version: 'v1' }
      return {}
    })

    await act(async () => {
      arkmeUi.showRecordingTarget(DAY_STAMP, DAY_STAMP, undefined, todayLocalWindow)
      root.render(<ArkmeRecordingSurface onOpenRecordingImport={() => {}} recordingRefreshRevision={0} />)
      await vi.advanceTimersByTimeAsync(200)
    })
    const filesTab = [...host.querySelectorAll('button')].find(btn => btn.textContent?.includes('音频文件'))!
    await act(async () => { filesTab.click(); await vi.advanceTimersByTimeAsync(200) })

    // Drive 3 SSE wakes on the notification window so lastActiveDiscoveryRef & lastCompletedDiscoveryRef reach sseWakeRevision = 3.
    for (let i = 0; i < 3; i += 1) {
      await act(async () => {
        recordingRealtimeSignals.wake(ACCOUNT, 'recording_day_changed')
        await vi.advanceTimersByTimeAsync(350)
      })
    }

    // Clear notification window back to local window (dayWindow: todayLocalWindow -> undefined, same dateStamp & active=true).
    const day23Btn = [...host.querySelectorAll<HTMLButtonElement>('button')].find(b => b.querySelector('strong')?.textContent === '23')!
    await act(async () => { day23Btn.click(); await vi.advanceTimersByTimeAsync(200) })

    // First SSE wake under local window (watch.sseWakeRevision = 1 < 3) MUST trigger both active & history cross-day discovery!
    showCrossAfterSwitch = true
    const deliveryBeforeWake = deliveryCalls
    const historyBeforeWake = historyCalls
    await act(async () => {
      recordingRealtimeSignals.wake(ACCOUNT, 'recording_day_changed')
      await vi.advanceTimersByTimeAsync(400)
    })
    expect(deliveryCalls).toBeGreaterThan(deliveryBeforeWake)
    expect(historyCalls).toBeGreaterThan(historyBeforeWake)
    expect(host.querySelector('[data-recording-file-key="cross-after-window-switch"]')).not.toBeNull()
  })

  it('does not leak Day 1 cloud candidates into Day 2 watch when an in-flight delivery or history reconciliation resolves after midnight rollover', async () => {
    const DAY1_START = new Date(2026, 11, 23, 0, 0, 0).getTime()
    const DAY2_START = new Date(2026, 11, 24, 0, 0, 0).getTime()
    vi.setSystemTime(new Date(2026, 11, 23, 23, 59, 55))

    const day1OnlyActive = {
      taskKey: 'day1-only-active',
      sessionRef: 'sref-day1-only-active',
      ownership: 'self' as const,
      fileName: '前一日活动录音.m4a',
      fileSize: 2048,
      parsedSize: 2048,
      durationMillis: 60_000,
      startAtMillis: DAY1_START + 10 * 3_600_000,
      endAtMillis: DAY1_START + 10 * 3_600_000 + 60_000,
      progress: 0.5,
      status: 'processing' as const,
      statusDetail: '处理中 · 50%',
      createdAtMillis: DAY1_START + 10 * 3_600_000,
      updatedAtMillis: DAY1_START + 10 * 3_600_000 + 10_000,
    }
    const day1OnlyHistory = {
      taskKey: 'day1-only-hist',
      sessionRef: 'sref-day1-only-hist',
      ownership: 'self' as const,
      fileName: '前一日历史录音.m4a',
      fileSize: 4096,
      parsedSize: 4096,
      durationMillis: 60_000,
      startAtMillis: DAY1_START + 11 * 3_600_000,
      endAtMillis: DAY1_START + 11 * 3_600_000 + 60_000,
      progress: null,
      status: 'completed' as const,
      statusDetail: '已完成',
      createdAtMillis: DAY1_START + 11 * 3_600_000,
      updatedAtMillis: DAY1_START + 11 * 3_600_000 + 60_000,
    }
    const day2WatchRow = makeWatchItem({
      taskKey: 'day2-normal',
      sessionKey: 'sk-day2-normal',
      sessionRef: 'sref-day2-normal',
      fileName: '次日正常录音.m4a',
      startAtMillis: DAY2_START + 1_000,
      endAtMillis: DAY2_START + 61_000,
    })

    let pauseDay1Wake = false
    let releaseDay1Delivery: (() => void) | undefined
    let releaseDay1History: (() => void) | undefined
    const day2WatchPendingRefs: string[][] = []
    let day2DayCalls = 0

    recordingRealtimeSignals.setConnected(ACCOUNT, true)
    mocks.call.mockImplementation(async (op: string, params: Record<string, unknown>) => {
      if (op === 'recordings.calendar') return { days: [] }
      if (op === 'recordings.cache.read' || op === 'recordings.cache.calendar' || op === 'recordings.cache.surface-state') return null
      if (op === 'recordings.summary-model-config') return { options: [] }
      if (op === 'recordings.import.list') return { items: [], owner: { state: 'available', hasMore: false } }
      if (op === 'recordings.files.storage') return { items: [] }
      if (op === 'recordings.delivery.page') {
        if (pauseDay1Wake && !releaseDay1Delivery) {
          await new Promise<void>(resolve => { releaseDay1Delivery = resolve })
          return { items: [day1OnlyActive], offset: 0, hasMore: false }
        }
        return { items: [], offset: 0, hasMore: false }
      }
      if (op === 'recordings.import.history') {
        if (pauseDay1Wake && !releaseDay1History) {
          await new Promise<void>(resolve => { releaseDay1History = resolve })
          return { items: [day1OnlyHistory], offset: 0, hasMore: false }
        }
        return { items: [], offset: 0, hasMore: false }
      }
      if (op === 'recordings.watch') {
        const reqDateStamp = Number(params.dateStamp ?? DAY1_START)
        const pendingRefs = (params.pendingSessionRefs as string[] | undefined) ?? []
        if (reqDateStamp >= DAY2_START) {
          if (pendingRefs.length > 0) day2WatchPendingRefs.push([...pendingRefs])
          const unavailableTaskKeys = pendingRefs
            .filter(ref => ref !== day2WatchRow.sessionRef)
            .map(ref => ref.replace(/^sref-/, ''))
          return {
            items: [day2WatchRow],
            headCount: 1,
            nextCursor: '',
            realtimeInvalidation: true,
            ...(unavailableTaskKeys.length > 0 ? { unavailableTaskKeys } : {}),
          } satisfies RecordingWatchPage
        }
        return { items: [], headCount: 0, nextCursor: '', realtimeInvalidation: true } satisfies RecordingWatchPage
      }
      if (op === 'recordings.day') {
        const reqDateStamp = Number(params.dateStamp ?? DAY1_START)
        if (reqDateStamp >= DAY2_START) day2DayCalls += 1
        const day = { ...makeDayResponse([], reqDateStamp >= DAY2_START ? 'v-leak-d2' : 'v-leak-d1'), dateStamp: reqDateStamp }
        day.transcript.dateStamp = reqDateStamp
        const part = params.part as keyof ArkmeRecordingDay | undefined
        return part ? { dateStamp: day.dateStamp, totalDurationMillis: day.totalDurationMillis, [part]: day[part] } : day
      }
      if (op === 'recordings.day.overview') return { viewRef: 'v-leak', items: [] }
      if (op === 'recordings.transcript.versions') return { versions: [] }
      if (op === 'recordings.entities') return { entities: [], pollable: false, version: 'v1' }
      return {}
    })

    await act(async () => {
      root.render(<ArkmeRecordingSurface onOpenRecordingImport={() => {}} recordingRefreshRevision={0} />)
      await vi.advanceTimersByTimeAsync(150)
    })
    const filesTab = [...host.querySelectorAll('button')].find(btn => btn.textContent?.includes('音频文件'))!
    await act(async () => { filesTab.click(); await vi.advanceTimersByTimeAsync(150) })

    // Trigger a Day 1 SSE wake so BOTH delivery.page and import.history are in flight under Day 1's closure.
    pauseDay1Wake = true
    await act(async () => {
      recordingRealtimeSignals.wake(ACCOUNT, 'recording_day_changed')
      await vi.advanceTimersByTimeAsync(350)
    })
    expect(releaseDay1Delivery).toBeDefined()
    expect(releaseDay1History).toBeDefined()

    // Cross midnight into Day 2 while Day 1's delivery & history requests remain in flight.
    pauseDay1Wake = false
    await act(async () => { await vi.advanceTimersByTimeAsync(10_000) })
    const day2CallsBeforeResolve = day2DayCalls
    day2WatchPendingRefs.length = 0

    // Resolve Day 1's stale in-flight delivery & history responses containing Day-1-only recordings:
    // MUST NOT report Day 1 candidates into Day 2's watch or trigger spurious Day 2 reloads!
    await act(async () => {
      releaseDay1Delivery?.()
      releaseDay1History?.()
      await vi.advanceTimersByTimeAsync(400)
    })
    expect(day2WatchPendingRefs.flat()).not.toContain('sref-day1-only-active')
    expect(day2WatchPendingRefs.flat()).not.toContain('sref-day1-only-hist')
    expect(day2DayCalls).toBe(day2CallsBeforeResolve)
  })

  it('does not storm delivery.page or import.history during explained daytime recording SSE bursts on Transcript tab, while still catching simultaneous cross-midnight seals on coalesced trailing check', async () => {
    const yesterdayStart = DAY_STAMP - 10 * 60_000
    const todaySealEnd = DAY_STAMP + 15 * 60_000
    let watchItems: RecordingWatchItem[] = []
    let transcriptItems: ArkmeRecordingWorkbenchItem[] = []
    let viewRef = 'v-burst-0'
    let deliveryCalls = 0
    let historyCalls = 0
    let simultaneousCrossMidnight: PublicRecordingImportHistoryItem | undefined
    recordingRealtimeSignals.setConnected(ACCOUNT, true)

    mocks.call.mockImplementation(async (op: string, params: Record<string, unknown>) => {
      if (op === 'recordings.calendar') return { days: [] }
      if (op === 'recordings.cache.read' || op === 'recordings.cache.calendar' || op === 'recordings.cache.surface-state') return null
      if (op === 'recordings.summary-model-config') return { options: [] }
      if (op === 'recordings.delivery.page') {
        deliveryCalls += 1
        return { items: simultaneousCrossMidnight ? [simultaneousCrossMidnight] : [], hasMore: false, nextOffset: 0 }
      }
      if (op === 'recordings.import.history') {
        historyCalls += 1
        return { items: [], hasMore: false, nextOffset: 0 }
      }
      if (op === 'recordings.watch') {
        const pendingRefs = (params.pendingSessionRefs as string[] | undefined) ?? []
        const extra = pendingRefs.includes('sref-sim-cross') && simultaneousCrossMidnight
          ? [makeWatchItem({
              taskKey: 'sim-cross', sessionKey: 'sk-sim-cross', sessionRef: 'sref-sim-cross',
              fileName: '并发跨午夜.m4a', startAtMillis: yesterdayStart, endAtMillis: todaySealEnd,
              status: 'uploading', statusDetail: '同步中', pending: true, readable: false,
            })]
          : []
        return { items: [...watchItems, ...extra], headCount: watchItems.length, nextCursor: '', realtimeInvalidation: true }
      }
      if (op === 'recordings.day') {
        const day = makeDayResponse(transcriptItems, viewRef)
        const part = params.part as keyof ArkmeRecordingDay | undefined
        return part ? { dateStamp: day.dateStamp, totalDurationMillis: day.totalDurationMillis, [part]: day[part] } : day
      }
      if (op === 'recordings.day.overview') return { viewRef, items: [] }
      if (op === 'recordings.transcript.versions') return { versions: [] }
      if (op === 'recordings.entities') return { entities: [], pollable: false, version: 'v1' }
      return {}
    })

    await act(async () => {
      root.render(<ArkmeRecordingSurface onOpenRecordingImport={() => {}} recordingRefreshRevision={0} />)
      await vi.advanceTimersByTimeAsync(150)
    })
    expect(deliveryCalls).toBe(0)
    expect(historyCalls).toBe(0)

    // Simulate a 4-stage daytime upload -> progress -> completion burst over 4 seconds, where EVERY
    // SSE wake is already explained by today's recordings.watch head changing (and a simultaneous
    // yesterday cross-midnight capture also seals during the burst).
    const stages: Array<() => void> = [
      () => {
        watchItems = [makeWatchItem({ taskKey: 'day-1', sessionKey: 'sk-day-1', fileName: '白天短录.m4a', status: 'uploading', statusDetail: '同步中', progress: 0.1, pending: true, readable: false, ownerVersion: 1 })]
      },
      () => {
        watchItems = [makeWatchItem({ taskKey: 'day-1', sessionKey: 'sk-day-1', fileName: '白天短录.m4a', status: 'processing', statusDetail: '处理中', progress: 0.5, pending: true, readable: false, ownerVersion: 2 })]
        simultaneousCrossMidnight = {
          taskKey: 'sim-cross', sessionRef: 'sref-sim-cross', ownership: 'self', fileName: '并发跨午夜.m4a',
          fileSize: 1024, parsedSize: 1024, durationMillis: 0, startAtMillis: yesterdayStart, endAtMillis: yesterdayStart + 60_000,
          progress: null, status: 'uploading', statusDetail: '同步中', createdAtMillis: yesterdayStart, updatedAtMillis: todaySealEnd,
          delivery: { registeredSources: 1, receivedSources: 1, receivedBytes: 1024, expectedSources: 2, expectedBytes: null, endReceived: true, intakeClosed: false, coverage: 'receiving', captureStartAt: yesterdayStart, captureEndAt: todaySealEnd, displayEndAt: todaySealEnd, audioDurationMs: 60_000, durationFinal: false },
        }
      },
      () => {
        watchItems = [makeWatchItem({ taskKey: 'day-1', sessionKey: 'sk-day-1', fileName: '白天短录.m4a', status: 'processing', statusDetail: '处理中', progress: 0.9, pending: true, readable: false, ownerVersion: 3 })]
      },
      () => {
        watchItems = [makeWatchItem({ taskKey: 'day-1', sessionKey: 'sk-day-1', fileName: '白天短录.m4a', status: 'completed', statusDetail: '已完成', progress: null, pending: false, readable: true, ownerVersion: 4 })]
        transcriptItems = [makeTranscriptItem('utt-day-1', 'sk-day-1', '白天正常录音转写完成')]
        viewRef = 'v-burst-4'
      },
    ]
    for (const advance of stages) {
      advance()
      await act(async () => {
        recordingRealtimeSignals.wake(ACCOUNT, 'recording_day_changed')
        await vi.advanceTimersByTimeAsync(1_000)
      })
    }
    expect(host.textContent).toContain('白天正常录音转写完成')
    // Zero wasted delivery.page / import.history scans during the 4-wake explained daytime burst!
    expect(deliveryCalls).toBe(0)
    expect(historyCalls).toBe(0)

    // Once 10s quiet trailing window elapses, ONE coalesced trailing check runs and discovers the simultaneous cross-midnight capture.
    await act(async () => {
      await vi.advanceTimersByTimeAsync(10_500)
    })
    expect(deliveryCalls).toBe(1)
    expect(historyCalls).toBe(1)
    expect(host.textContent).toContain('并发跨午夜.m4a')
  })

  it('never starves the bounded 10s cross-midnight trailing check during continuous daytime SSE activity, and survives realtimeActive churn and pause/resume', async () => {
    const yesterdayStart = DAY_STAMP - 10 * 60_000
    const todaySealEnd = DAY_STAMP + 15 * 60_000
    let version = 1
    let watchItems: RecordingWatchItem[] = [
      makeWatchItem({ taskKey: 'cont-day', sessionKey: 'sk-cont-day', fileName: '持续白天录.m4a', status: 'uploading', statusDetail: '同步中', progress: 0.1, pending: true, readable: false, ownerVersion: version }),
    ]
    let deliveryCalls = 0
    let historyCalls = 0
    let crossMidnightSealed = false
    let secondCrossMidnightSealed = false
    recordingRealtimeSignals.setConnected(ACCOUNT, true)

    mocks.call.mockImplementation(async (op: string, params: Record<string, unknown>) => {
      if (op === 'recordings.calendar') return { days: [] }
      if (op === 'recordings.cache.read' || op === 'recordings.cache.calendar' || op === 'recordings.cache.surface-state') return null
      if (op === 'recordings.summary-model-config') return { options: [] }
      if (op === 'recordings.delivery.page') {
        deliveryCalls += 1
        const items: PublicRecordingImportHistoryItem[] = []
        if (crossMidnightSealed) {
          items.push({
            taskKey: 'cont-cross-1', sessionRef: 'sref-cont-cross-1', ownership: 'self', fileName: '持续期跨午夜1.m4a',
            fileSize: 1024, parsedSize: 1024, durationMillis: 0, startAtMillis: yesterdayStart, endAtMillis: yesterdayStart + 60_000,
            progress: null, status: 'uploading', statusDetail: '同步中', createdAtMillis: yesterdayStart, updatedAtMillis: todaySealEnd,
            delivery: { registeredSources: 1, receivedSources: 1, receivedBytes: 1024, expectedSources: 2, expectedBytes: null, endReceived: true, intakeClosed: false, coverage: 'receiving', captureStartAt: yesterdayStart, captureEndAt: todaySealEnd, displayEndAt: todaySealEnd, audioDurationMs: 60_000, durationFinal: false },
          })
        }
        if (secondCrossMidnightSealed) {
          items.push({
            taskKey: 'cont-cross-2', sessionRef: 'sref-cont-cross-2', ownership: 'self', fileName: '恢复后跨午夜2.m4a',
            fileSize: 1024, parsedSize: 1024, durationMillis: 0, startAtMillis: yesterdayStart + 60_000, endAtMillis: yesterdayStart + 120_000,
            progress: null, status: 'uploading', statusDetail: '同步中', createdAtMillis: yesterdayStart + 60_000, updatedAtMillis: todaySealEnd + 60_000,
            delivery: { registeredSources: 1, receivedSources: 1, receivedBytes: 1024, expectedSources: 2, expectedBytes: null, endReceived: true, intakeClosed: false, coverage: 'receiving', captureStartAt: yesterdayStart + 60_000, captureEndAt: todaySealEnd + 60_000, displayEndAt: todaySealEnd + 60_000, audioDurationMs: 60_000, durationFinal: false },
          })
        }
        return { items, hasMore: false, nextOffset: 0 }
      }
      if (op === 'recordings.import.history') {
        historyCalls += 1
        return { items: [], hasMore: false, nextOffset: 0 }
      }
      if (op === 'recordings.watch') {
        const pendingRefs = (params.pendingSessionRefs as string[] | undefined) ?? []
        const extra: RecordingWatchItem[] = []
        if (pendingRefs.includes('sref-cont-cross-1')) {
          extra.push(makeWatchItem({ taskKey: 'cont-cross-1', sessionKey: 'sk-cont-cross-1', sessionRef: 'sref-cont-cross-1', fileName: '持续期跨午夜1.m4a', startAtMillis: yesterdayStart, endAtMillis: todaySealEnd, status: 'uploading', statusDetail: '同步中', pending: true, readable: false }))
        }
        if (pendingRefs.includes('sref-cont-cross-2')) {
          extra.push(makeWatchItem({ taskKey: 'cont-cross-2', sessionKey: 'sk-cont-cross-2', sessionRef: 'sref-cont-cross-2', fileName: '恢复后跨午夜2.m4a', startAtMillis: yesterdayStart + 60_000, endAtMillis: todaySealEnd + 60_000, status: 'uploading', statusDetail: '同步中', pending: true, readable: false }))
        }
        return { items: [...watchItems, ...extra], headCount: watchItems.length, nextCursor: '', realtimeInvalidation: true }
      }
      if (op === 'recordings.day') {
        const day = makeDayResponse([], 'v-cont-0')
        const part = params.part as keyof ArkmeRecordingDay | undefined
        return part ? { dateStamp: day.dateStamp, totalDurationMillis: day.totalDurationMillis, [part]: day[part] } : day
      }
      if (op === 'recordings.day.overview') return { viewRef: 'v-cont-0', items: [] }
      if (op === 'recordings.transcript.versions') return { versions: [] }
      if (op === 'recordings.entities') return { entities: [], pollable: false, version: 'v1' }
      return {}
    })

    await act(async () => {
      root.render(<ArkmeRecordingSurface onOpenRecordingImport={() => {}} recordingRefreshRevision={0} />)
      await vi.advanceTimersByTimeAsync(150)
    })
    expect(deliveryCalls).toBe(0)

    // 1) Continuous explained daytime wakes every 3s for 12s (never quiet for 10s!):
    // leading-arm/trailing-fire MUST fire ONCE around t=10.45s instead of being starved indefinitely.
    crossMidnightSealed = true
    for (let step = 1; step <= 4; step += 1) {
      version += 1
      watchItems = [makeWatchItem({ taskKey: 'cont-day', sessionKey: 'sk-cont-day', fileName: '持续白天录.m4a', status: 'uploading', statusDetail: '同步中', progress: Math.min(0.95, step * 0.2), pending: true, readable: false, ownerVersion: version })]
      await act(async () => {
        recordingRealtimeSignals.wake(ACCOUNT, 'recording_day_changed')
        await vi.advanceTimersByTimeAsync(300)
      })
      await act(async () => {
        await vi.advanceTimersByTimeAsync(2_700)
      })
      if (step <= 3) {
        expect(deliveryCalls).toBe(0)
      }
    }
    expect(deliveryCalls).toBe(1)
    expect(historyCalls).toBe(1)
    expect(host.textContent).toContain('持续期跨午夜1.m4a')

    // 2) Trigger another explained wake, then disrupt the 10s wait with realtimeActive churn AND hidden->visible pause/resume.
    // Because appliedSseWake is NOT consumed until offset-0 succeeds, trailing check MUST still recover and discover item #2.
    secondCrossMidnightSealed = true
    version += 1
    watchItems = [makeWatchItem({ taskKey: 'cont-day', sessionKey: 'sk-cont-day', fileName: '持续白天录.m4a', status: 'processing', statusDetail: '处理中', progress: 0.99, pending: true, readable: false, ownerVersion: version })]
    await act(async () => {
      recordingRealtimeSignals.wake(ACCOUNT, 'recording_day_changed')
      await vi.advanceTimersByTimeAsync(2_000)
    })
    // Simulate SSE disconnect/reconnect churn + tab hidden/visible cycle mid-wait
    await act(async () => {
      recordingRealtimeSignals.setConnected(ACCOUNT, false)
      await vi.advanceTimersByTimeAsync(500)
      recordingRealtimeSignals.setConnected(ACCOUNT, true)
      await vi.advanceTimersByTimeAsync(500)
    })
    Object.defineProperty(document, 'visibilityState', { configurable: true, value: 'hidden' })
    await act(async () => {
      document.dispatchEvent(new Event('visibilitychange'))
      await vi.advanceTimersByTimeAsync(2_000)
    })
    Object.defineProperty(document, 'visibilityState', { configurable: true, value: 'visible' })
    await act(async () => {
      document.dispatchEvent(new Event('visibilitychange'))
      await vi.advanceTimersByTimeAsync(11_000)
    })
    expect(deliveryCalls).toBeGreaterThanOrEqual(2)
    expect(host.textContent).toContain('恢复后跨午夜2.m4a')
  })

  it('does not drop a trailing safety-head probe when deep-step is in flight on Transcript tab', async () => {
    const yesterdayStart = DAY_STAMP - 10 * 60_000
    const todaySealEnd = DAY_STAMP + 15 * 60_000
    let version = 1
    let watchItems: RecordingWatchItem[] = []
    let releaseDeepStep: (() => void) | undefined
    let newlySealedAvailable = false
    const deliveryOffsets: number[] = []
    recordingRealtimeSignals.setConnected(ACCOUNT, true)

    mocks.call.mockImplementation(async (op: string, params: Record<string, unknown>) => {
      if (op === 'recordings.calendar') return { days: [] }
      if (op === 'recordings.cache.read' || op === 'recordings.cache.calendar' || op === 'recordings.cache.surface-state') return null
      if (op === 'recordings.summary-model-config') return { options: [] }
      if (op === 'recordings.delivery.page') {
        const offset = Number(params.offset ?? 0)
        deliveryOffsets.push(offset)
        if (offset === 0) {
          const otherDayFiller: PublicRecordingImportHistoryItem = {
            taskKey: 'other-day-filler', sessionRef: 'sref-other-day-filler', ownership: 'self', fileName: '前天录音.m4a',
            fileSize: 512, parsedSize: 512, durationMillis: 60_000, startAtMillis: DAY_STAMP - 48 * 3_600_000, endAtMillis: DAY_STAMP - 48 * 3_600_000 + 60_000,
            progress: null, status: 'uploading', statusDetail: '同步中', createdAtMillis: DAY_STAMP - 48 * 3_600_000, updatedAtMillis: DAY_STAMP - 48 * 3_600_000,
          }
          const items: PublicRecordingImportHistoryItem[] = newlySealedAvailable
            ? [{
                taskKey: 'deep-race-cross', sessionRef: 'sref-deep-race-cross', ownership: 'self', fileName: '深翻页并发跨午夜.m4a',
                fileSize: 1024, parsedSize: 1024, durationMillis: 0, startAtMillis: yesterdayStart, endAtMillis: yesterdayStart + 60_000,
                progress: null, status: 'uploading', statusDetail: '同步中', createdAtMillis: yesterdayStart, updatedAtMillis: todaySealEnd,
                delivery: { registeredSources: 1, receivedSources: 1, receivedBytes: 1024, expectedSources: 2, expectedBytes: null, endReceived: true, intakeClosed: false, coverage: 'receiving', captureStartAt: yesterdayStart, captureEndAt: todaySealEnd, displayEndAt: todaySealEnd, audioDurationMs: 60_000, durationFinal: false },
              }]
            : [otherDayFiller]
          return { items, hasMore: !newlySealedAvailable, nextOffset: newlySealedAvailable ? 0 : 50 }
        }
        // Hold deep-step (offset=50) in flight so the 10s trailing safety-head fires while deep-step is active.
        return await new Promise(resolve => {
          releaseDeepStep = () => resolve({ items: [], hasMore: false, nextOffset: 50 })
        })
      }
      if (op === 'recordings.import.history') return { items: [], hasMore: false, nextOffset: 0 }
      if (op === 'recordings.watch') {
        const pendingRefs = (params.pendingSessionRefs as string[] | undefined) ?? []
        const extra = pendingRefs.includes('sref-deep-race-cross')
          ? [makeWatchItem({ taskKey: 'deep-race-cross', sessionKey: 'sk-deep-race-cross', sessionRef: 'sref-deep-race-cross', fileName: '深翻页并发跨午夜.m4a', startAtMillis: yesterdayStart, endAtMillis: todaySealEnd, status: 'uploading', statusDetail: '同步中', pending: true, readable: false })]
          : []
        return { items: [...watchItems, ...extra], headCount: watchItems.length, nextCursor: '', realtimeInvalidation: true }
      }
      if (op === 'recordings.day') {
        const day = makeDayResponse([], 'v-deep-race')
        const part = params.part as keyof ArkmeRecordingDay | undefined
        return part ? { dateStamp: day.dateStamp, totalDurationMillis: day.totalDurationMillis, [part]: day[part] } : day
      }
      if (op === 'recordings.day.overview') return { viewRef: 'v-deep-race', items: [] }
      if (op === 'recordings.transcript.versions') return { versions: [] }
      if (op === 'recordings.entities') return { entities: [], pollable: false, version: 'v1' }
      return {}
    })

    await act(async () => {
      root.render(<ArkmeRecordingSurface onOpenRecordingImport={() => {}} recordingRefreshRevision={0} />)
      await vi.advanceTimersByTimeAsync(150)
    })

    // 1) Unexplained wake kicks off fresh-wake (offset=0, hasMore=true) -> schedules deep-step (offset=50) after 2s.
    await act(async () => {
      recordingRealtimeSignals.wake(ACCOUNT, 'recording_day_changed')
      await vi.advanceTimersByTimeAsync(300)
    })
    await act(async () => {
      await vi.advanceTimersByTimeAsync(2_200)
    })
    expect(deliveryOffsets).toEqual([0, 50])
    expect(releaseDeepStep).toBeDefined()

    // 2) While deep-step (offset=50) is STILL in flight, a daytime explained wake arrives AND a cross-midnight recording seals at offset=0;
    // advance 10.5s so the trailing safety-head fires during deep-step in-flight!
    newlySealedAvailable = true
    version += 1
    watchItems = [makeWatchItem({ taskKey: 'day-during-deep', sessionKey: 'sk-day-during-deep', fileName: '白天并发.m4a', status: 'uploading', statusDetail: '同步中', pending: true, readable: false, ownerVersion: version })]
    await act(async () => {
      recordingRealtimeSignals.wake(ACCOUNT, 'recording_day_changed')
      await vi.advanceTimersByTimeAsync(300)
    })
    await act(async () => {
      await vi.advanceTimersByTimeAsync(10_500)
    })

    // 3) Resolve deep-step -> pendingSafetyHead MUST immediately run offset=0 and discover the cross-midnight capture!
    await act(async () => {
      releaseDeepStep?.()
      await vi.advanceTimersByTimeAsync(500)
    })
    expect(deliveryOffsets).toEqual([0, 50, 0])
    expect(host.textContent).toContain('深翻页并发跨午夜.m4a')
  })

  it('bounds consecutive 1.5s contention retries in useRecordingDayWatchSync to 60s recovery backoff after 4 fast attempts', async () => {
    let dayFetchCount = 0
    const mutationRef = { current: 0 }
    mocks.call.mockImplementation(async (op: string) => {
      if (op === 'recordings.day') {
        dayFetchCount += 1
        // Simulate concurrent speaker mutation colliding with every transcript sync attempt.
        mutationRef.current += 1
        return { dateStamp: DAY_STAMP, totalDurationMillis: 0, transcript: makeDayResponse([], `v-race-${dayFetchCount}`).transcript }
      }
      return {}
    })

    function SyncHarness() {
      const currentDayScopeRef = useRef('test:42:scope')
      const watchItemsRef = useRef<readonly RecordingWatchItem[]>([])
      const watchChangedKeysRef = useRef<ReadonlySet<string>>(new Set())
      const dayRef = useRef<ArkmeRecordingDay | undefined>(makeDayResponse([], 'v-base'))
      const dayReadRevisionRef = useRef(0)
      const pendingStaleOverviewSyncRef = useRef({ scope: '', token: 0 })
      const originSpeakerSyncRef = useRef({ needsServerOriginFilter: false, retryOriginFilter: () => {} })
      const refreshTranscriptPages = useRef(async (next: ArkmeRecordingDay['transcript']) => next).current
      useRecordingDayWatchSync({
        active: true,
        watchActive: true,
        dayScope: 'test:42:scope',
        currentDayScopeRef,
        dateStamp: DAY_STAMP,
        dayLoaded: true,
        dayLoading: false,
        dayError: '',
        dayRetryRevision: 0,
        dayTranscriptHasPending: false,
        watchReady: true,
        watchRevision: 1,
        watchBodyRevision: 1,
        watchSseWakeRevision: 1,
        watchItemsRef,
        watchChangedKeysRef,
        dayRef,
        dayReadRevisionRef,
        speakerMutationRevisionRef: mutationRef,
        pendingStaleOverviewSyncRef,
        originFilterLoading: false,
        originSpeakerSyncRef,
        refreshTranscriptPages,
        setDay: () => {},
        setDayRefreshError: () => {},
        setWatchMetaRevision: () => {},
        setDayRetryRevision: () => {},
        errorMessage: String,
      })
      return null
    }

    await act(async () => {
      root.render(<SyncHarness />)
      await vi.advanceTimersByTimeAsync(10)
    })
    // Initial attempt (1) + 4 fast 1.5s retries = 5 fetches by t=6.1s.
    expect(dayFetchCount).toBe(1)
    await act(async () => { await vi.advanceTimersByTimeAsync(6_200) })
    expect(dayFetchCount).toBe(5)

    // 5th failure MUST degrade to 60s recovery backoff — zero extra fetches for the next 50s!
    await act(async () => { await vi.advanceTimersByTimeAsync(50_000) })
    expect(dayFetchCount).toBe(5)

    // Once 60s elapses, the recovery retry fires once.
    await act(async () => { await vi.advanceTimersByTimeAsync(11_000) })
    expect(dayFetchCount).toBe(6)
  })

  it('does not swallow the first trailing cross-midnight check when mounted hidden and resumed into a day with existing daytime recordings', async () => {
    const yesterdayStart = DAY_STAMP - 10 * 60_000
    const todaySealEnd = DAY_STAMP + 15 * 60_000
    let deliveryCalls = 0
    recordingRealtimeSignals.setConnected(ACCOUNT, true)
    Object.defineProperty(document, 'visibilityState', { configurable: true, value: 'hidden' })

    mocks.call.mockImplementation(async (op: string, params: Record<string, unknown>) => {
      if (op === 'recordings.calendar') return { days: [] }
      if (op === 'recordings.cache.read' || op === 'recordings.cache.calendar' || op === 'recordings.cache.surface-state') return null
      if (op === 'recordings.summary-model-config') return { options: [] }
      if (op === 'recordings.delivery.page') {
        deliveryCalls += 1
        return {
          items: [{
            taskKey: 'bg-resume-cross', sessionRef: 'sref-bg-resume-cross', ownership: 'self', fileName: '后台恢复跨午夜.m4a',
            fileSize: 1024, parsedSize: 1024, durationMillis: 0, startAtMillis: yesterdayStart, endAtMillis: yesterdayStart + 60_000,
            progress: null, status: 'uploading', statusDetail: '同步中', createdAtMillis: yesterdayStart, updatedAtMillis: todaySealEnd,
            delivery: { registeredSources: 1, receivedSources: 1, receivedBytes: 1024, expectedSources: 2, expectedBytes: null, endReceived: true, intakeClosed: false, coverage: 'receiving', captureStartAt: yesterdayStart, captureEndAt: todaySealEnd, displayEndAt: todaySealEnd, audioDurationMs: 60_000, durationFinal: false },
          }],
          hasMore: false,
          nextOffset: 0,
        }
      }
      if (op === 'recordings.import.history') return { items: [], hasMore: false, nextOffset: 0 }
      if (op === 'recordings.watch') {
        const pendingRefs = (params.pendingSessionRefs as string[] | undefined) ?? []
        const head = [makeWatchItem({ taskKey: 'bg-day-1', sessionKey: 'sk-bg-day-1', fileName: '白天已有.m4a', status: 'completed', pending: false, readable: true })]
        const extra = pendingRefs.includes('sref-bg-resume-cross')
          ? [makeWatchItem({ taskKey: 'bg-resume-cross', sessionKey: 'sk-bg-resume-cross', sessionRef: 'sref-bg-resume-cross', fileName: '后台恢复跨午夜.m4a', startAtMillis: yesterdayStart, endAtMillis: todaySealEnd, status: 'uploading', statusDetail: '同步中', pending: true, readable: false })]
          : []
        return { items: [...head, ...extra], headCount: head.length, nextCursor: '', realtimeInvalidation: true }
      }
      if (op === 'recordings.day') {
        const day = makeDayResponse([makeTranscriptItem('u-bg-1', 'sk-bg-day-1', '白天历史句')], 'v-bg-0')
        const part = params.part as keyof ArkmeRecordingDay | undefined
        return part ? { dateStamp: day.dateStamp, totalDurationMillis: day.totalDurationMillis, [part]: day[part] } : day
      }
      if (op === 'recordings.day.overview') return { viewRef: 'v-bg-0', items: [] }
      if (op === 'recordings.transcript.versions') return { versions: [] }
      if (op === 'recordings.entities') return { entities: [], pollable: false, version: 'v1' }
      return {}
    })

    await act(async () => {
      root.render(<ArkmeRecordingSurface onOpenRecordingImport={() => {}} recordingRefreshRevision={0} />)
      await vi.advanceTimersByTimeAsync(150)
    })
    expect(deliveryCalls).toBe(0)

    // Bring tab to foreground: watch establishes baseline via `resume` with existing daytime head (`sseWakeRevision: 1, crossDayWakeRevision: 0`).
    Object.defineProperty(document, 'visibilityState', { configurable: true, value: 'visible' })
    await act(async () => {
      document.dispatchEvent(new Event('visibilitychange'))
      await vi.advanceTimersByTimeAsync(300)
    })
    await act(async () => {
      await vi.advanceTimersByTimeAsync(10_500)
    })
    expect(deliveryCalls).toBe(1)
    expect(host.textContent).toContain('后台恢复跨午夜.m4a')
  })
})
