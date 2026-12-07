import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { RecordingCacheStore, recordingCalendarCacheKey, recordingDayCacheKey } from '../src/recording-cache-store.js'
import { RecordingService, type RecordingServiceDependencies } from '../src/services/recording-service.js'
import { ArkmePluginError, type ServiceRuntime } from '../src/services/service.js'
import { recordingZonedWindow } from '../src/recording-time.js'
import type { ArkmeRecordingWorkbenchItem } from '../src/types.js'
import { childId, recordingId, recordingOwnerResponse } from './fixtures/recording-owner.js'

const tempDirs: string[] = []
function tempDir(): string {
  const dir = mkdtempSync(join(tmpdir(), 'arkme-rec-cache-'))
  tempDirs.push(dir)
  return dir
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()!
    try { rmSync(dir, { recursive: true, force: true }) } catch { /* ignore */ }
  }
})

function makeItem(index: number, base: number, text = `第 ${index} 句`): ArkmeRecordingWorkbenchItem {
  return {
    itemId: `item-${index}`,
    itemRef: `ref-${index}`,
    sessionKey: 'sess-key',
    transcriptSource: 'system',
    startAtMillis: base + index * 60_000,
    endAtMillis: base + index * 60_000 + 30_000,
    speakerNumber: index % 2,
    speakerKey: `spk-${index % 2}`,
    speakerColorIndex: index % 2,
    speakerLabel: index % 2 === 0 ? '我' : '同事A',
    canBindSpeaker: true,
    isSelf: index % 2 === 0,
    isBackground: false,
    playable: true,
    recordingBelongsToViewer: true,
    text,
    textStartOffset: 0,
    textEndOffset: Array.from(text).length,
    textTotalLength: Array.from(text).length,
  }
}

describe('RecordingCacheStore SQLite durability, isolation and time-indexed seek', () => {
  it('persists calendar, day snapshot, overview, items and surface state across restarts with strict account/timezone isolation', () => {
    const dir = tempDir()
    const dayDate = new Date(2026, 10, 18).getTime()
    const shanghai = recordingZonedWindow('2026-11-18', 'Asia/Shanghai')
    const utc = recordingZonedWindow('2026-11-18', 'UTC')
    const dayKey = recordingDayCacheKey(dayDate, shanghai)
    const utcKey = recordingDayCacheKey(dayDate, utc)
    const monthKey = recordingCalendarCacheKey(dayDate, dayDate + 30 * 86_400_000, 'Asia/Shanghai')
    const items = Array.from({ length: 40 }, (_, i) => makeItem(i, shanghai.dateStamp))

    const store1 = new RecordingCacheStore(dir)
    store1.writeCalendar('prod', 1001, monthKey, {
      fromStamp: dayDate, toStamp: dayDate + 30 * 86_400_000,
      days: [{ dateStamp: shanghai.dateStamp, durationMillis: 7_200_000, hasRecording: true, unreviewedCount: 2 }],
    })
    store1.writeDayPart('prod', 1001, dayKey, dayDate, {
      dateStamp: dayDate,
      totalDurationMillis: 7_200_000,
      coverage: { state: 'ready', intervals: [{ startAtMillis: shanghai.dateStamp, endAtMillis: shanghai.dateStamp + 7_200_000, sourceLabel: '设备', status: 'saved' }] },
      transcript: {
        dateStamp: dayDate, transcriptSource: 'system', viewRef: 'view-v1', retainedSnapshot: true,
        nextCursor: '', state: 'ready', message: '', totalDurationMillis: 7_200_000, processingCount: 0,
        items,
      },
    })
    store1.writeDayOverview('prod', 1001, dayKey, dayDate, 'view-v1', {
      viewRef: 'view-v1',
      items: items.map(it => ({
        itemId: it.itemId, itemRef: it.itemRef, startAtMillis: it.startAtMillis, endAtMillis: it.endAtMillis,
        speakerKey: it.speakerKey, speakerLabel: it.speakerLabel, speakerColorIndex: it.speakerColorIndex,
        isBackground: false, recordingBelongsToViewer: true, playable: true, textCount: 4, textPreview: it.text,
      })),
    }, 'current:raw-fp-1')
    store1.writeSurfaceState('prod', 1001, {
      selectedDateStamp: dayDate,
      selectedDateCivilKey: '2026-11-18',
      visibleMonthStamp: new Date(2026, 10, 1).getTime(),
      timeZone: 'Asia/Shanghai',
      updatedAtMillis: 123456789,
    })
    store1.dispose()

    // Reopen fresh instance simulating desktop client restart.
    const store2 = new RecordingCacheStore(dir)
    try {
      expect(store2.readCalendar('prod', 1001, monthKey)?.days[0]?.durationMillis).toBe(7_200_000)
      expect(store2.readCalendar('prod', 2002, monthKey)).toBeNull()
      expect(store2.readCalendar('test', 1001, monthKey)).toBeNull()

      const hydrated = store2.readDay('prod', 1001, dayKey, 15)
      expect(hydrated?.itemsComplete).toBe(true)
      expect(hydrated?.totalCachedItems).toBe(40)
      expect(hydrated?.day?.transcript.items).toHaveLength(40)
      expect(hydrated?.day?.transcript.nextCursor).toBe('')
      expect(hydrated?.overview?.items).toHaveLength(40)
      expect(store2.readDay('prod', 1001, utcKey)).toBeNull()
      expect(store2.readDay('prod', 2002, dayKey)).toBeNull()

      const fp = store2.readOverviewFingerprint('prod', 1001, dayKey)
      expect(fp?.rawSnapshotId).toBe('current:raw-fp-1')

      // Seek directly to item #28 in SQLite.
      const seek = store2.seekDayItems('prod', 1001, dayKey, items[28]!.startAtMillis + 500, 5, 12)
      expect(seek?.focusItemId).toBe('item-28')
      expect(seek?.items).toHaveLength(12)
      expect(seek?.items[0]?.itemId).toBe('item-23')
      expect(seek?.hasMoreBefore).toBe(true)
      expect(seek?.hasMoreAfter).toBe(true)

      const state = store2.readSurfaceState('prod', 1001)
      expect(state?.selectedDateCivilKey).toBe('2026-11-18')

      // ViewRef change purges stale items/overview cleanly.
      store2.writeDayPart('prod', 1001, dayKey, dayDate, {
        dateStamp: dayDate,
        transcript: {
          dateStamp: dayDate, transcriptSource: 'system', viewRef: 'view-v2', retainedSnapshot: true,
          nextCursor: '', state: 'ready', message: '', totalDurationMillis: 1000, processingCount: 0,
          items: [makeItem(0, shanghai.dateStamp, '刷新后的首句')],
        },
      })
      const after = store2.readDay('prod', 1001, dayKey, 100)
      expect(after?.totalCachedItems).toBe(1)
      expect(after?.day?.transcript.items[0]?.text).toBe('刷新后的首句')
      expect(after?.overview).toBeUndefined()
    } finally {
      store2.dispose()
    }
  })

  it('evicts oldest days when maxDaysPerAccount is exceeded and respects uncached gaps during seek', () => {
    const dir = tempDir()
    const store = new RecordingCacheStore(dir, {
      maxDaysPerAccount: 2,
      maxBytesPerAccount: 10 * 1024 * 1024,
      maxDayBytes: 2 * 1024 * 1024,
      maxCalendarMonthsPerAccount: 6,
    })
    try {
      for (const offset of [0, 1, 2]) {
        const d = new Date(2026, 10, 1 + offset).getTime()
        const key = recordingDayCacheKey(d)
        store.writeDayItemsWindow('test', 7, key, d, `v-${offset}`, [makeItem(0, d)], {
          range: [d, d + 60_000],
          complete: false,
        })
      }
      // First day evicted, last 2 retained.
      expect(store.readDay('test', 7, recordingDayCacheKey(new Date(2026, 10, 1).getTime()))).toBeNull()
      const thirdDate = new Date(2026, 10, 3).getTime()
      const thirdKey = recordingDayCacheKey(thirdDate)
      // Inside cached range -> hit; outside cached range on incomplete day -> null.
      expect(store.seekDayItems('test', 7, thirdKey, thirdDate + 10_000)?.focusItemId).toBe('item-0')
      expect(store.seekDayItems('test', 7, thirdKey, thirdDate + 3_600_000)).toBeNull()

      // Incomplete day with both a 09:00 prefix and an 18:00 seek window must NEVER stitch across the uncached gap.
      const gapDate = new Date(2026, 10, 4).getTime()
      const gapKey = recordingDayCacheKey(gapDate)
      const morning = [makeItem(0, gapDate + 9 * 3_600_000, '早上09:00'), makeItem(1, gapDate + 9 * 3_600_000, '早上09:01')]
      const evening = [makeItem(100, gapDate + 18 * 3_600_000, '傍晚18:00'), makeItem(101, gapDate + 18 * 3_600_000, '傍晚18:01')]
      store.writeDayPart('test', 7, gapKey, gapDate, {
        dateStamp: gapDate,
        transcript: {
          dateStamp: gapDate, transcriptSource: 'system', viewRef: 'v-gap', retainedSnapshot: true,
          nextCursor: 'cursor-page-2', state: 'ready', message: '', totalDurationMillis: 120_000, processingCount: 0,
          items: morning,
        },
      })
      store.writeDayItemsWindow('test', 7, gapKey, gapDate, 'v-gap', evening, {
        range: [evening[0]!.startAtMillis, evening[1]!.endAtMillis],
        complete: false,
        retainedSnapshot: true,
      })
      const hydratedGap = store.readDay('test', 7, gapKey, 120)
      expect(hydratedGap?.itemsComplete).toBe(false)
      expect(hydratedGap?.day?.transcript.items.map(i => i.itemId)).toEqual(['item-0', 'item-1'])
      expect(hydratedGap?.day?.transcript.nextCursor).toBe('cursor-page-2')
      const eveningSeek = store.seekDayItems('test', 7, gapKey, evening[0]!.startAtMillis, 10, 20)
      expect(eveningSeek?.items.map(i => i.itemId)).toEqual(['item-100', 'item-101'])
      expect(eveningSeek?.hasMoreBefore).toBe(true)
      expect(eveningSeek?.hasMoreAfter).toBe(true)
    } finally {
      store.dispose()
    }
  })

  it('merges multi-page split utterances across restart and never truncates them on page-1 SWR refresh (F3)', () => {
    const dir = tempDir()
    const dayDate = new Date(2026, 10, 19).getTime()
    const window = recordingZonedWindow('2026-11-19', 'Asia/Shanghai')
    const dayKey = recordingDayCacheKey(dayDate, window)
    const base = window.dateStamp + 9 * 3_600_000
    const slice = (text: string, startOffset: number, endOffset: number): ArkmeRecordingWorkbenchItem => ({
      ...makeItem(0, base, text),
      itemId: 'split-utterance-1',
      text,
      textStartOffset: startOffset,
      textEndOffset: endOffset,
      textTotalLength: 6,
    })

    const store1 = new RecordingCacheStore(dir)
    // Page 1: prefix slice [0..2) with continuation cursor.
    store1.writeDayPart('prod', 1001, dayKey, dayDate, {
      dateStamp: dayDate,
      transcript: {
        dateStamp: dayDate, transcriptSource: 'system', viewRef: 'view-split-1', retainedSnapshot: true,
        nextCursor: 'cursor-p2', state: 'ready', message: '', totalDurationMillis: 30_000, processingCount: 0,
        items: [slice('a汉', 0, 2)],
      },
    })
    // Page 2: middle slice [2..4).
    store1.writeDayItemsWindow('prod', 1001, dayKey, dayDate, 'view-split-1', [slice('🙂尾', 2, 4)], {
      extendPrefix: { fromCursor: 'cursor-p2', nextCursor: 'cursor-p3' },
      retainedSnapshot: true,
    })
    const midRead = store1.readDay('prod', 1001, dayKey, 120)
    expect(midRead?.itemsComplete).toBe(false)
    expect(midRead?.day?.transcript.nextCursor).toBe('cursor-p3')
    expect(midRead?.day?.transcript.items).toHaveLength(1)
    expect(midRead?.day?.transcript.items[0]?.text).toBe('a汉🙂尾')
    expect(midRead?.day?.transcript.items[0]?.textEndOffset).toBe(4)

    // Page 3: final slice [4..6) finishes the utterance and the day.
    store1.writeDayItemsWindow('prod', 1001, dayKey, dayDate, 'view-split-1', [slice('bc', 4, 6)], {
      extendPrefix: { fromCursor: 'cursor-p3', nextCursor: '' },
      retainedSnapshot: true,
    })
    store1.dispose()

    // Simulate desktop client restart.
    const store2 = new RecordingCacheStore(dir)
    try {
      const restarted = store2.readDay('prod', 1001, dayKey, 120)
      expect(restarted?.itemsComplete).toBe(true)
      expect(restarted?.day?.transcript.nextCursor).toBe('')
      expect(restarted?.day?.transcript.items).toHaveLength(1)
      expect(restarted?.day?.transcript.items[0]).toMatchObject({
        itemId: 'split-utterance-1',
        text: 'a汉🙂尾bc',
        textStartOffset: 0,
        textEndOffset: 6,
        textTotalLength: 6,
      })

      // Page-1 SWR refresh under the same viewRef must NOT truncate the merged text or reset itemsComplete,
      // while refreshing updated canonical metadata (speakerLabel / speakerKey / isBackground / itemRef).
      store2.writeDayPart('prod', 1001, dayKey, dayDate, {
        dateStamp: dayDate,
        transcript: {
          dateStamp: dayDate, transcriptSource: 'system', viewRef: 'view-split-1', retainedSnapshot: true,
          nextCursor: 'cursor-p2', state: 'ready', message: '', totalDurationMillis: 30_000, processingCount: 0,
          items: [{
            ...slice('a汉', 0, 2),
            itemRef: 'arkme-recording-item-v1.updated',
            speakerKey: 'spk-renamed',
            speakerLabel: '改名后的同事',
            isBackground: true,
          }],
        },
      })
      const afterSwr = store2.readDay('prod', 1001, dayKey, 120)
      expect(afterSwr?.itemsComplete).toBe(true)
      expect(afterSwr?.day?.transcript.nextCursor).toBe('')
      expect(afterSwr?.day?.transcript.items[0]).toMatchObject({
        itemId: 'split-utterance-1',
        itemRef: 'arkme-recording-item-v1.updated',
        speakerKey: 'spk-renamed',
        speakerLabel: '改名后的同事',
        isBackground: true,
        text: 'a汉🙂尾bc',
        textStartOffset: 0,
        textEndOffset: 6,
        textTotalLength: 6,
      })

      // Same viewRef + same full text canonical metadata refresh (R2-F3) updates SQLite across restart,
      // whereas an un-enriched playable fallback (itemRef: '') preserves canonical metadata.
      store2.writeDayPart('prod', 1001, dayKey, dayDate, {
        dateStamp: dayDate,
        transcript: {
          dateStamp: dayDate, transcriptSource: 'system', viewRef: 'view-split-1', retainedSnapshot: true,
          nextCursor: '', state: 'ready', message: '', totalDurationMillis: 30_000, processingCount: 0,
          items: [{
            ...slice('a汉🙂尾bc', 0, 6),
            itemRef: 'arkme-recording-item-v1.canonical-v2',
            speakerKey: 'spk-v2',
            speakerLabel: '最终说话人',
            isBackground: false,
            canBindSpeaker: true,
          }],
        },
      })
      store2.writeDayItemsWindow('prod', 1001, dayKey, dayDate, 'view-split-1', [{
        ...slice('a汉🙂尾bc', 0, 6),
        itemRef: '',
        playable: true,
        speakerKey: 'spk-fallback',
        speakerLabel: '说话人 0',
        isBackground: true,
        canBindSpeaker: false,
      }], { complete: true, retainedSnapshot: true })
    } finally {
      store2.dispose()
    }

    const store3 = new RecordingCacheStore(dir)
    try {
      const persisted = store3.readDay('prod', 1001, dayKey, 120)
      expect(persisted?.day?.transcript.items[0]).toMatchObject({
        itemRef: 'arkme-recording-item-v1.canonical-v2',
        speakerKey: 'spk-v2',
        speakerLabel: '最终说话人',
        isBackground: false,
        canBindSpeaker: true,
        text: 'a汉🙂尾bc',
      })
      const seeked = store3.seekDayItems('prod', 1001, dayKey, base + 500, 5, 10)
      expect(seeked?.items[0]).toMatchObject({
        itemRef: 'arkme-recording-item-v1.canonical-v2',
        speakerLabel: '最终说话人',
        isBackground: false,
      })
    } finally {
      store3.dispose()
    }
  })
})

describe('RecordingService fast overview, unchanged check and instant seek', () => {
  it('uses single-shot /transcripts/current/overview, skips payload on unchanged, and serves around_at + local SQLite hits without leaking raw ids', async () => {
    const dir = tempDir()
    const window = recordingZonedWindow('2026-11-18', 'Asia/Shanghai')
    const date = new Date(2026, 10, 18).getTime()
    const startAt = window.dateStamp + 3600_000
    const rawSnapshot = 'current:secret-snapshot-123'
    const rawOverviewHash = 'overview:secret-meta-hash-456'
    const rawItems = Array.from({ length: 30 }, (_, idx) => ({
      id: `body:42:hash-${idx}`,
      session_id: recordingId,
      child_id: childId,
      asr_item_index: idx,
      transcript_source: 'primary' as const,
      start_at: startAt + idx * 60_000,
      end_at: startAt + idx * 60_000 + 20_000,
      text: `测试转写句子 ${idx}`,
      speaker: { number: idx % 2, name: idx % 2 === 0 ? '我' : '同事' },
      speaker_reference: idx % 2 === 0 ? 'speaker:1111111111111111' : 'speaker:2222222222222222',
      speaker_user_id: idx % 2 === 0 ? 42 : 0,
      recording_belongs_to_viewer: true,
      playable: true,
      is_background: false,
      active_ranges: [{ start_at: startAt + idx * 60_000, end_at: startAt + idx * 60_000 + 20_000 }],
      active_ranges_complete: true,
      text_count: 7,
      text_preview: `测试转写句子 ${idx}`,
    }))

    const post = vi.fn(async (path: string, body: Record<string, unknown>) => {
      if (path === '/api/v1/audio/transcripts/current/overview') {
        if (body.known_snapshot_id === rawSnapshot && body.known_overview_hash === rawOverviewHash) {
          return { snapshot_id: rawSnapshot, overview_hash: rawOverviewHash, unchanged: true, total_items: rawItems.length, text_count: 0, items: [] }
        }
        return { snapshot_id: rawSnapshot, overview_hash: rawOverviewHash, total_items: rawItems.length, text_count: rawItems.length * 7, items: rawItems }
      }
      if (path === '/api/v1/audio/transcripts/current/query') {
        if (typeof body.around_at === 'number') {
          const focusIdx = rawItems.findIndex(it => it.end_at > Number(body.around_at))
          const idx = focusIdx >= 0 ? focusIdx : rawItems.length - 1
          const start = Math.max(0, idx - 3)
          const end = Math.min(rawItems.length, start + Number(body.limit ?? 10))
          return {
            snapshot_id: rawSnapshot,
            items: rawItems.slice(start, end),
            focus_id: rawItems[idx]!.id,
            prev_cursor: start > 0 ? `raw-prev-${start}` : '',
            next_cursor: end < rawItems.length ? `raw-next-${end}` : '',
            total_items: rawItems.length,
          }
        }
        return { snapshot_id: rawSnapshot, items: rawItems.slice(0, 5), next_cursor: 'raw-next-5', total_items: rawItems.length }
      }
      const owner = recordingOwnerResponse(path, body, [{
        startAt, duration: 40 * 60_000,
        items: rawItems.map((it, i) => ({
          text: it.text, start: i * 60_000, end: i * 60_000 + 20_000, ordinal: i,
          speaker: { reference: it.speaker_reference, label: it.speaker.name, ...(it.speaker_user_id ? { user_id: it.speaker_user_id } : {}) },
        })),
      }])
      if (owner) return owner
      throw new Error(`unexpected path ${path}`)
    })

    const service = new RecordingService({
      subscribeAccountScope: () => () => {},
      config: { environment: 'test', maxTextLength: 20_000, fileStateDirectory: dir },
      requireSession: async () => ({ userId: 42, accessToken: 'secret-tok', refreshToken: 'secret-ref' }),
      authenticatedAudioPost: post,
      stateStore: { uniqueCode: async () => 'ref-test-key' },
    } as unknown as ServiceRuntime, {} as RecordingServiceDependencies)

    try {
      const firstPage = await service.recordingTranscriptPage(date, { window })
      expect(firstPage.retainedSnapshot).toBe(true)

      const overview = await service.recordingDayOverview(date, firstPage.viewRef, firstPage.nextCursor, undefined, {
        window, source: 'system', retainedSnapshot: true,
      })
      expect(overview.items).toHaveLength(30)
      expect(overview.metrics?.textCount).toBe(210)
      // At least the speaker anchor items got real itemRefs for consistency/review.
      expect(overview.items.some(it => it.itemRef.startsWith('arkme-recording-item-v1.'))).toBe(true)
      expect(JSON.stringify(overview)).not.toMatch(/secret-snapshot-123|secret-tok|123456789012345678901234/)

      // Second overview check sends known_snapshot_id and reuses cached overview on unchanged:true.
      const overview2 = await service.recordingDayOverview(date, firstPage.viewRef, firstPage.nextCursor, undefined, {
        window, source: 'system', retainedSnapshot: true,
      })
      expect(overview2.items).toHaveLength(30)
      expect(post.mock.calls.filter(([p]) => p === '/api/v1/audio/transcripts/current/overview')[1]?.[1]).toMatchObject({
        known_snapshot_id: rawSnapshot,
      })

      // Seek directly around utterance #20 via backend around_at.
      const targetAt = rawItems[20]!.start_at + 500
      const seeked = await service.recordingTranscriptSeek({
        dateStamp: date, targetAtMillis: targetAt, window, beforeCount: 3, limit: 10,
      })
      expect(seeked.fromCache).toBeUndefined()
      expect(seeked.items).toHaveLength(10)
      expect(seeked.items.some(it => it.itemId === seeked.focusItemId && it.text === '测试转写句子 20')).toBe(true)
      expect(seeked.hasMoreBefore).toBe(true)
      expect(seeked.hasMoreAfter).toBe(true)
      expect(JSON.stringify(seeked)).not.toMatch(/raw-prev-|raw-next-|secret-snapshot-123/)

      // Seeking within the now-cached range around utterance #21 hits local SQLite with ZERO extra network calls!
      const callsBefore = post.mock.calls.length
      const cachedSeek = await service.recordingTranscriptSeek({
        dateStamp: date, targetAtMillis: rawItems[21]!.start_at + 500, window, beforeCount: 3, limit: 10,
      })
      expect(cachedSeek.fromCache).toBe(true)
      expect(cachedSeek.items.some(it => it.itemId === cachedSeek.focusItemId && it.text === '测试转写句子 21')).toBe(true)
      expect(post.mock.calls.length).toBe(callsBefore)
    } finally {
      service.dispose()
    }
  })

  it('gracefully falls back to time-slice owner window when older backend rejects around_at with HTTP 400', async () => {
    const dir = tempDir()
    const window = recordingZonedWindow('2026-11-18', 'Asia/Shanghai')
    const date = new Date(2026, 10, 18).getTime()
    const startAt = window.dateStamp + 10 * 3600_000
    const post = vi.fn(async (path: string, body: Record<string, unknown>) => {
      if (path === '/api/v1/audio/transcripts/current/query' && body.around_at !== undefined) {
        throw new ArkmePluginError('arkme-http-error', 'invalid param', false, 400, { upstreamStatus: 400 })
      }
      const owner = recordingOwnerResponse(path, body, [{
        startAt, duration: 20 * 60_000,
        items: [
          { text: '十点零分', start: 0, end: 10_000, ordinal: 0 },
          { text: '十点十分目标句', start: 10 * 60_000, end: 10 * 60_000 + 10_000, ordinal: 1 },
        ],
      }])
      if (owner) return owner
      throw new Error(`unexpected path ${path}`)
    })
    const service = new RecordingService({
      subscribeAccountScope: () => () => {},
      config: { environment: 'test', maxTextLength: 20_000, fileStateDirectory: dir },
      requireSession: async () => ({ userId: 42, accessToken: 'tok', refreshToken: 'ref' }),
      authenticatedAudioPost: post,
      stateStore: { uniqueCode: async () => 'ref-test-key' },
    } as unknown as ServiceRuntime, {} as RecordingServiceDependencies)
    try {
      const seeked = await service.recordingTranscriptSeek({
        dateStamp: date, targetAtMillis: startAt + 10 * 60_000 + 1000, window,
      })
      expect(seeked.items.some(it => it.text === '十点十分目标句')).toBe(true)
      expect(seeked.focusItemId).toBeDefined()
    } finally {
      service.dispose()
    }
  })

  it('deduplicates playable items and preserves page-1 canonical itemRef across legacy overview fallback and restart (F4)', async () => {
    const dir = tempDir()
    const window = recordingZonedWindow('2026-11-18', 'Asia/Shanghai')
    const date = new Date(2026, 10, 18).getTime()
    const startAt = window.dateStamp + 9 * 3600_000
    const rawSnapshot = 'current:legacy-overview-snap-1'
    const rawItems = Array.from({ length: 6 }, (_, idx) => ({
      id: `body:42:legacy-${idx}`,
      session_id: recordingId,
      child_id: childId,
      asr_item_index: idx,
      transcript_source: 'primary' as const,
      start_at: startAt + idx * 60_000,
      end_at: startAt + idx * 60_000 + 20_000,
      text: `旧后端转写 ${idx}`,
      speaker: { number: idx % 2, name: idx % 2 === 0 ? '我' : '同事B' },
      speaker_reference: idx % 2 === 0 ? 'speaker:1111111111111111' : 'speaker:2222222222222222',
      speaker_user_id: idx % 2 === 0 ? 42 : 0,
      recording_belongs_to_viewer: true,
      playable: true,
      is_background: false,
      active_ranges: [{ start_at: startAt + idx * 60_000, end_at: startAt + idx * 60_000 + 20_000 }],
      active_ranges_complete: true,
    }))

    const post = vi.fn(async (path: string, body: Record<string, unknown>) => {
      if (path === '/api/v1/audio/transcripts/current/overview') {
        throw new ArkmePluginError('arkme-http-error', 'not found', false, 404, { upstreamStatus: 404 })
      }
      if (path === '/api/v1/audio/transcripts/current/query') {
        if (body.cursor === 'page-2') {
          return { snapshot_id: rawSnapshot, items: rawItems.slice(3), next_cursor: '', total_items: rawItems.length }
        }
        return { snapshot_id: rawSnapshot, items: rawItems.slice(0, 3), next_cursor: 'page-2', total_items: rawItems.length }
      }
      const owner = recordingOwnerResponse(path, body, [{
        startAt, duration: 10 * 60_000,
        items: rawItems.map((it, i) => ({
          text: it.text, start: i * 60_000, end: i * 60_000 + 20_000, ordinal: i,
          speaker: { reference: it.speaker_reference, label: it.speaker.name, ...(it.speaker_user_id ? { user_id: it.speaker_user_id } : {}) },
        })),
      }])
      if (owner) return owner
      throw new Error(`unexpected path ${path}`)
    })

    const createService = () => new RecordingService({
      subscribeAccountScope: () => () => {},
      config: { environment: 'test', maxTextLength: 20_000, fileStateDirectory: dir },
      requireSession: async () => ({ userId: 42, accessToken: 'tok', refreshToken: 'ref' }),
      authenticatedAudioPost: post,
      stateStore: { uniqueCode: async () => 'ref-test-key' },
    } as unknown as ServiceRuntime, {} as RecordingServiceDependencies)

    const service1 = createService()
    let enrichedFirstItemRef = ''
    try {
      const page1 = await service1.recordingTranscriptPage(date, { window })
      expect(page1.items).toHaveLength(3)
      expect(page1.items[0]?.itemRef.startsWith('arkme-recording-item-v1.')).toBe(true)
      enrichedFirstItemRef = page1.items[0]!.itemRef

      const overview = await service1.recordingDayOverview(date, page1.viewRef, page1.nextCursor, undefined, {
        window, source: 'system', retainedSnapshot: true,
      })
      expect(overview.items).toHaveLength(6)
    } finally {
      service1.dispose()
    }

    // Reopen fresh service (simulating restart) and verify SQLite hydration & seek have zero duplicates and keep enriched itemRef.
    const service2 = createService()
    try {
      const cached = await service2.readCachedRecordingDay(date, window, 120)
      expect(cached?.itemsComplete).toBe(true)
      expect(cached?.totalCachedItems).toBe(6)
      expect(cached?.day?.transcript.items).toHaveLength(6)
      expect(new Set(cached?.day?.transcript.items.map(i => i.itemId)).size).toBe(6)
      expect(cached?.day?.transcript.items[0]?.itemRef).toBe(enrichedFirstItemRef)
      expect(cached?.day?.transcript.items[0]?.canBindSpeaker).toBe(true)

      const callsBefore = post.mock.calls.length
      const seeked = await service2.recordingTranscriptSeek({
        dateStamp: date, targetAtMillis: rawItems[4]!.start_at + 500, window, beforeCount: 5, limit: 10,
      })
      expect(seeked.fromCache).toBe(true)
      expect(seeked.items).toHaveLength(6)
      expect(seeked.items[0]?.itemRef).toBe(enrichedFirstItemRef)
      expect(post.mock.calls.length).toBe(callsBefore)
    } finally {
      service2.dispose()
    }
  })

  it('tracks exact consumed bounds on silence exhaustion and rejects retryably on dense-range exhaustion in time-slice fallback (F5)', async () => {
    const dir = tempDir()
    const window = recordingZonedWindow('2026-11-18', 'Asia/Shanghai')
    const date = new Date(2026, 10, 18).getTime()
    const target0800 = window.dateStamp + 8 * 3600_000
    // Initial attempt: [07:55, 08:10] (15m)
    // Attempt 2 expands by min(1h, 45m)=45m -> [07:10, 08:55] (105m)
    // Attempt 3 expands by min(1h, 315m)=1h -> [06:10, 09:55] (maxAttempts reached)
    // Place recording at 10:05 (within the first continuation slice [09:55, 10:10] — would be skipped if attempt 3 over-advanced consumedEnd to 10:55!).
    const afterBoundaryStart = window.dateStamp + 10 * 3600_000 + 5 * 60_000

    const silencePost = vi.fn(async (path: string, body: Record<string, unknown>) => {
      if (path === '/api/v1/audio/transcripts/current/query' && body.around_at !== undefined) {
        throw new ArkmePluginError('arkme-http-error', 'invalid param', false, 400, { upstreamStatus: 400 })
      }
      const owner = recordingOwnerResponse(path, body, [{
        startAt: afterBoundaryStart, duration: 5 * 60_000,
        items: [{ text: '十点零五边界句', start: 0, end: 15_000, ordinal: 0 }],
      }])
      if (owner) return owner
      throw new Error(`unexpected path ${path}`)
    })

    const silenceService = new RecordingService({
      subscribeAccountScope: () => () => {},
      config: { environment: 'test', maxTextLength: 20_000, fileStateDirectory: dir },
      requireSession: async () => ({ userId: 42, accessToken: 'tok', refreshToken: 'ref' }),
      authenticatedAudioPost: silencePost,
      stateStore: { uniqueCode: async () => 'ref-test-key' },
    } as unknown as ServiceRuntime, {} as RecordingServiceDependencies)

    try {
      const emptySlice = await silenceService.recordingTranscriptSeek({
        dateStamp: date, targetAtMillis: target0800, window,
      })
      expect(emptySlice.items).toEqual([])
      expect(emptySlice.hasMoreAfter).toBe(true)
      expect(emptySlice.nextCursor).not.toBe('')
      expect(emptySlice.viewRef).toBe('')

      const nextSlice = await silenceService.recordingTranscriptSeek({
        dateStamp: date, cursor: emptySlice.nextCursor, direction: 'after', window,
      })
      expect(nextSlice.items.some(it => it.text === '十点零五边界句')).toBe(true)
    } finally {
      silenceService.dispose()
    }

    // Dense-range exhaustion: >3 pages (350 utterances packed inside 10s at 10:00:00..10:00:10) causes all 3 shrunk attempts to hit recording-location-range-too-dense.
    const denseStart = window.dateStamp + 10 * 3600_000
    const denseItems = Array.from({ length: 350 }, (_, i) => ({
      text: `密集片段 ${i}`, start: i * 20, end: i * 20 + 15, ordinal: i,
    }))
    const densePost = vi.fn(async (path: string, body: Record<string, unknown>) => {
      if (path === '/api/v1/audio/transcripts/current/query' && body.around_at !== undefined) {
        throw new ArkmePluginError('arkme-http-error', 'invalid param', false, 400, { upstreamStatus: 400 })
      }
      const owner = recordingOwnerResponse(path, body, [{
        startAt: denseStart, duration: 15_000, items: denseItems,
      }])
      if (owner) return owner
      throw new Error(`unexpected path ${path}`)
    })

    const denseService = new RecordingService({
      subscribeAccountScope: () => () => {},
      config: { environment: 'test', maxTextLength: 20_000, fileStateDirectory: dir },
      requireSession: async () => ({ userId: 42, accessToken: 'tok', refreshToken: 'ref' }),
      authenticatedAudioPost: densePost,
      stateStore: { uniqueCode: async () => 'ref-test-key' },
    } as unknown as ServiceRuntime, {} as RecordingServiceDependencies)

    try {
      await expect(denseService.recordingTranscriptSeek({
        dateStamp: date, targetAtMillis: denseStart + 2_000, window,
      })).rejects.toMatchObject({
        code: 'recording-location-range-too-dense',
        retryable: true,
      })
    } finally {
      denseService.dispose()
    }
  })

  it('drains all cached overlapping items in a partial range before transitioning to a startAt-anchored time cursor (R3-F2)', async () => {
    const dir = tempDir()
    const window = recordingZonedWindow('2026-11-18', 'Asia/Shanghai')
    const date = new Date(2026, 10, 18).getTime()
    const dayKey = recordingDayCacheKey(date, window)
    const base = window.dateStamp + 10 * 3600_000
    const commonEnd = base + 120_000

    // Pre-populate an incomplete cached range containing 100 overlapping items all ending at commonEnd.
    const cachedItems = Array.from({ length: 100 }, (_, idx) => ({
      ...makeItem(idx, base, `重叠句 ${idx}`),
      startAtMillis: base + idx * 1_000,
      endAtMillis: commonEnd,
    }))
    const seedStore = new RecordingCacheStore(dir)
    seedStore.writeDayItemsWindow('test', 42, dayKey, date, 'view-partial-overlap', cachedItems, {
      range: [base, commonEnd],
      complete: false,
      retainedSnapshot: true,
    })
    seedStore.dispose()

    // Backend has one more overlapping item #100 that starts at base+99_500 and ends at base+110_000 (< commonEnd!).
    const post = vi.fn(async (path: string, body: Record<string, unknown>) => {
      if (path === '/api/v1/audio/transcripts/current/query' && body.around_at !== undefined) {
        throw new ArkmePluginError('arkme-http-error', 'invalid param', false, 400, { upstreamStatus: 400 })
      }
      const owner = recordingOwnerResponse(path, body, [{
        startAt: base, duration: 150_000,
        items: [{ text: '重叠边界后的第101句', start: 99_500, end: 110_000, ordinal: 100 }],
      }])
      if (owner) return owner
      throw new Error(`unexpected path ${path}`)
    })

    const service = new RecordingService({
      subscribeAccountScope: () => () => {},
      config: { environment: 'test', maxTextLength: 20_000, fileStateDirectory: dir },
      requireSession: async () => ({ userId: 42, accessToken: 'tok', refreshToken: 'ref' }),
      authenticatedAudioPost: post,
      stateStore: { uniqueCode: async () => 'ref-test-key' },
    } as unknown as ServiceRuntime, {} as RecordingServiceDependencies)

    try {
      // 1. Initial seek hits SQLite and returns items 0..79 (80 of 100 cached).
      const first = await service.recordingTranscriptSeek({
        dateStamp: date, targetAtMillis: base + 500, window, beforeCount: 0, limit: 80,
      })
      expect(first.fromCache).toBe(true)
      expect(first.items).toHaveLength(80)
      expect(first.hasMoreAfter).toBe(true)
      expect(post.mock.calls).toHaveLength(0)

      // 2. Following nextCursor drains remaining 20 cached overlapping items (80..99) from SQLite with 0 network calls!
      const second = await service.recordingTranscriptSeek({
        dateStamp: date, cursor: first.nextCursor, direction: 'after', window, limit: 60,
      })
      expect(second.fromCache).toBe(true)
      expect(second.items).toHaveLength(20)
      expect(second.items[0]?.itemId).toBe('item-80')
      expect(second.items.at(-1)?.itemId).toBe('item-99')
      expect(second.hasMoreAfter).toBe(true)
      expect(post.mock.calls).toHaveLength(0)

      // 3. After draining cached range, nextCursor switches to startAt-anchored time slice and still finds item #100 ending before commonEnd!
      const third = await service.recordingTranscriptSeek({
        dateStamp: date, cursor: second.nextCursor, direction: 'after', window, limit: 60,
      })
      expect(third.fromCache).toBeUndefined()
      expect(third.items.some(it => it.text === '重叠边界后的第101句')).toBe(true)
    } finally {
      service.dispose()
    }
  })
})
