import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { RecordingCacheStore, recordingCalendarCacheKey, recordingDayCacheKey } from '../src/recording-cache-store.js'
import { RecordingService, type RecordingServiceDependencies } from '../src/services/recording-service.js'
import { ArkmePluginError, ArkmeUpstreamResponseError, type ServiceRuntime } from '../src/services/service.js'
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

  it('resets pre-origin derived day cache when PRAGMA user_version < 2 while preserving surface state, and retains origins in writeDayItemsWindow (P1-1)', () => {
    const dir = tempDir()
    const dayDate = new Date(2026, 10, 20).getTime()
    const window = recordingZonedWindow('2026-11-20', 'Asia/Shanghai')
    const dayKey = recordingDayCacheKey(dayDate, window)

    // Bootstrap v2 DB, write day + surface state, then simulate a pre-origin v0 DB.
    const store0 = new RecordingCacheStore(dir)
    store0.writeDayPart('prod', 1001, dayKey, dayDate, {
      dateStamp: dayDate,
      transcript: {
        dateStamp: dayDate, transcriptSource: 'system', viewRef: 'view-legacy-v0', retainedSnapshot: true,
        nextCursor: '', state: 'ready', message: '', totalDurationMillis: 30_000, processingCount: 0,
        items: [makeItem(0, window.dateStamp, '旧缓存无来源')],
      },
    })
    store0.writeSurfaceState('prod', 1001, {
      selectedDateStamp: dayDate,
      selectedDateCivilKey: '2026-11-20',
      visibleMonthStamp: new Date(2026, 10, 1).getTime(),
      updatedAtMillis: 999_999,
    })
    store0.dispose()

    const rawDb = new DatabaseSync(join(dir, 'recordings', 'recording-cache-v1.sqlite3'))
    rawDb.exec('PRAGMA user_version = 0;')
    rawDb.close()

    // Reopening upgrades user_version -> 2, purges stale pre-origin day/item cache, preserves surface state.
    const store1 = new RecordingCacheStore(dir)
    try {
      expect(store1.readDay('prod', 1001, dayKey)).toBeNull()
      expect(store1.readSurfaceState('prod', 1001)?.selectedDateCivilKey).toBe('2026-11-20')

      // writeDayItemsWindow retains projected origins on new/changed viewRef.
      const origins = [{ originKey: 'sealed-pendant-a', originKind: 'pendant' as const, displayName: '吊坠 A1', shortSuffix: 'A1' }]
      store1.writeDayItemsWindow('prod', 1001, dayKey, dayDate, 'view-v2-origin', [
        { ...makeItem(0, window.dateStamp, '带来源的新片段'), originKey: 'sealed-pendant-a' },
      ], { complete: true, retainedSnapshot: true, origins })
    } finally {
      store1.dispose()
    }

    // Reopening a v2 DB preserves day/item cache & origins.
    const store2 = new RecordingCacheStore(dir)
    try {
      const hydrated = store2.readDay('prod', 1001, dayKey)
      expect(hydrated?.day?.transcript.origins).toEqual([{ originKey: 'sealed-pendant-a', originKind: 'pendant', displayName: '吊坠 A1', shortSuffix: 'A1' }])
      expect(hydrated?.day?.transcript.items[0]?.originKey).toBe('sealed-pendant-a')

      // NOTE-1: writeDayOverview (bare day_json) followed by writeDayItemsWindow(complete: true, retainedSnapshot: true, origins)
      // synthesizes the transcript shell and retains origins on the same viewRef.
      const day2Date = new Date(2026, 10, 21).getTime()
      const day2Key = recordingDayCacheKey(day2Date, recordingZonedWindow('2026-11-21', 'Asia/Shanghai'))
      const day2Origins = [{ originKey: 'sealed-mic-b', originKind: 'desktop_mic' as const, displayName: '电脑麦克风' }]
      store2.writeDayOverview('prod', 1001, day2Key, day2Date, 'view-ov-first', { viewRef: 'view-ov-first', items: [] }, 'raw-ov-first')
      store2.writeDayItemsWindow('prod', 1001, day2Key, day2Date, 'view-ov-first', [
        { ...makeItem(0, day2Date, '概览后回填完整片段'), originKey: 'sealed-mic-b' },
      ], { complete: true, retainedSnapshot: true, origins: day2Origins })
      const hydratedDay2 = store2.readDay('prod', 1001, day2Key)
      expect(hydratedDay2?.day?.transcript.origins).toEqual(day2Origins)
      expect(hydratedDay2?.day?.transcript.items).toHaveLength(1)

      // FLAG-2: partial non-prefix seek (complete: false) on a brand-new or viewRefChanged day
      // MUST NOT fabricate an empty transcript shell in readDay(), while seekDayItems still marks retainedSnapshot.
      const day3Date = new Date(2026, 10, 22).getTime()
      const day3Key = recordingDayCacheKey(day3Date, recordingZonedWindow('2026-11-22', 'Asia/Shanghai'))
      const midItem = { ...makeItem(50, day3Date, '中段直跳片段'), originKey: 'sealed-mic-b' }
      store2.writeDayItemsWindow('prod', 1001, day3Key, day3Date, 'view-v2', [midItem], {
        range: [midItem.startAtMillis, midItem.endAtMillis],
        complete: false,
        retainedSnapshot: true,
        origins: day2Origins,
      })
      expect(store2.readDay('prod', 1001, day3Key)).toBeNull()
      const seekHit = store2.seekDayItems('prod', 1001, day3Key, midItem.startAtMillis + 500, 10, 2)
      expect(seekHit?.retainedSnapshot).toBe(true)
      expect(seekHit?.items.map(i => i.itemId)).toEqual([midItem.itemId])
    } finally {
      store2.dispose()
    }
  })
})

describe('RecordingService fast overview, unchanged check and instant seek', () => {
  it('uses canonical e5acc9a paginated /transcripts/current/overview + batch metadata, skips payload on unchanged, and serves around_at + local SQLite hits without leaking raw ids', async () => {
    const dir = tempDir()
    const window = recordingZonedWindow('2026-11-18', 'Asia/Shanghai')
    const date = new Date(2026, 10, 18).getTime()
    const startAt = window.dateStamp + 3600_000
    const rawSnapshot = 'current:secret-snapshot-123'
    const rawOverviewHash = 'overview:secret-meta-hash-456'
    const editRev = 'b'.repeat(64)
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
      speaker_identity: {
        reference: idx % 2 === 0 ? 'speaker:1111111111111111' : 'speaker:2222222222222222',
        kind: idx % 2 === 0 ? 'user' as const : 'named' as const,
        label: idx % 2 === 0 ? '我' : '同事',
        ...(idx % 2 === 0 ? { user_id: 42 } : {}),
      },
      speaker_edit: {
        s: idx * 60_000,
        e: idx * 60_000 + 20_000,
        revision: editRev,
        source_number: idx % 2,
        assignment_number: idx % 2,
      },
      memory_owner_user_id: 42,
      playable: true,
      is_background: false,
      active_ranges: [{ start_at: startAt + idx * 60_000, end_at: startAt + idx * 60_000 + 20_000 }],
      active_ranges_complete: true,
      text_count: 7,
      text_total_length: Array.from(`测试转写句子 ${idx}`).length,
      text_preview: `测试转写句子 ${idx}`,
    }))

    const post = vi.fn(async (path: string, body: Record<string, unknown>) => {
      if (path === '/api/v1/audio/transcripts/current/overview') {
        if (body.known_snapshot_id === rawSnapshot && body.known_overview_hash === rawOverviewHash) {
          return { snapshot_id: rawSnapshot, overview_hash: rawOverviewHash, unchanged: true, total_items: rawItems.length, items: [], next_cursor: '' }
        }
        if (body.cursor === 'ov-page-2') {
          return { snapshot_id: rawSnapshot, overview_hash: rawOverviewHash, total_items: rawItems.length, items: rawItems.slice(20), next_cursor: '' }
        }
        return { snapshot_id: rawSnapshot, overview_hash: rawOverviewHash, total_items: rawItems.length, items: rawItems.slice(0, 20), next_cursor: 'ov-page-2' }
      }
      if (path === '/api/v1/audio/recordings/transcript/metadata') {
        const uids = (body.recording_uids as string[]) ?? []
        return {
          items: uids.map(uid => ({
            status: 'available',
            recording_uid: uid,
            start_at: startAt,
            revision: 'a'.repeat(64),
            storage: { bytes: 4096, confirmed_count: 1, pending_count: 0, unknown_count: 0 },
            asr_input: { duration_ms: 40 * 60_000, confirmed_count: 1, pending_count: 0, unknown_count: 0, estimated_count: 0 },
            coverage: { ready_count: 1, processing_count: 0, failed_count: 0, silent_count: 0, candidate_count: 0 },
            speakers: [],
            utterances: [],
            has_more: false,
          })),
        }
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
          speaker: { reference: it.speaker_identity.reference, label: it.speaker.name, ...(it.speaker_identity.user_id ? { user_id: it.speaker_identity.user_id } : {}) },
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
      expect(overview.metrics?.archiveBytes).toBe(4096)
      // Every playable item receives a real sealed itemRef via speaker_edit + batch metadata!
      expect(overview.items.every(it => it.itemRef.startsWith('arkme-recording-item-v1.'))).toBe(true)
      expect(JSON.stringify(overview)).not.toMatch(/secret-snapshot-123|secret-tok|123456789012345678901234/)

      // Second overview check sends known_snapshot_id + known_overview_hash and reuses cached overview with 0 extra metadata calls!
      const metadataCallsBefore = post.mock.calls.filter(([p]) => p === '/api/v1/audio/recordings/transcript/metadata').length
      const overview2 = await service.recordingDayOverview(date, firstPage.viewRef, firstPage.nextCursor, undefined, {
        window, source: 'system', retainedSnapshot: true,
      })
      expect(overview2.items).toHaveLength(30)
      expect(post.mock.calls.filter(([p]) => p === '/api/v1/audio/recordings/transcript/metadata').length).toBe(metadataCallsBefore)
      const overviewCalls = post.mock.calls.filter(([p]) => p === '/api/v1/audio/transcripts/current/overview')
      expect(overviewCalls.at(-1)?.[1]).toMatchObject({
        known_snapshot_id: rawSnapshot,
        known_overview_hash: rawOverviewHash,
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

  it('works cleanly with plain e5acc9a overview responses (no overview_hash) and keeps doubao overview isolated from system SQLite cache', async () => {
    const dir = tempDir()
    const window = recordingZonedWindow('2026-11-18', 'Asia/Shanghai')
    const date = new Date(2026, 10, 18).getTime()
    const startAt = window.dateStamp + 9 * 3600_000
    const sysSnap = 'current:e5acc9a-sys-snap'
    const enhSnap = 'current:e5acc9a-enh-snap'
    const editRev = 'c'.repeat(64)

    const makeOvItem = (source: 'primary' | 'enhanced', label: string) => ({
      id: `body:42:${source}:0`,
      session_id: recordingId,
      child_id: childId,
      asr_item_index: 0,
      transcript_source: source,
      start_at: startAt,
      end_at: startAt + 15_000,
      speaker: { number: 0, name: label },
      speaker_identity: { reference: 'speaker:1111111111111111', kind: 'named' as const, label },
      speaker_edit: { s: 0, e: 15_000, revision: editRev, source_number: 0, assignment_number: 0 },
      memory_owner_user_id: 42,
      playable: true,
      is_background: false,
      active_ranges: [{ start_at: startAt, end_at: startAt + 15_000 }],
      active_ranges_complete: true,
      text_count: 4,
      text_total_length: 4,
      text_preview: source === 'primary' ? '系统转写' : '增强转写',
    })

    const post = vi.fn(async (path: string, body: Record<string, unknown>) => {
      if (path === '/api/v1/audio/transcripts/current/overview') {
        const isEnh = body.transcript_source === 'enhanced'
        return {
          snapshot_id: isEnh ? enhSnap : sysSnap,
          next_cursor: '',
          items: [makeOvItem(isEnh ? 'enhanced' : 'primary', isEnh ? '增强说话人' : '系统说话人')],
        }
      }
      if (path === '/api/v1/audio/recordings/transcript/metadata') {
        return {
          items: [{
            status: 'available',
            recording_uid: recordingId,
            start_at: startAt,
            revision: 'a'.repeat(64),
            storage: { bytes: 2048, confirmed_count: 1, pending_count: 0, unknown_count: 0 },
            asr_input: { duration_ms: 15_000, confirmed_count: 1, pending_count: 0, unknown_count: 0, estimated_count: 0 },
            coverage: { ready_count: 1, processing_count: 0, failed_count: 0, silent_count: 0, candidate_count: 0 },
            speakers: [],
            utterances: [],
            has_more: false,
          }],
        }
      }
      if (path === '/api/v1/audio/transcripts/current/query') {
        const isEnh = body.transcript_source === 'enhanced'
        return {
          snapshot_id: isEnh ? enhSnap : sysSnap,
          next_cursor: 'raw-next',
          items: [{
            id: `body:42:${isEnh ? 'enhanced' : 'primary'}:0`,
            session_id: recordingId,
            child_id: childId,
            asr_item_index: 0,
            transcript_source: isEnh ? 'enhanced' : 'primary',
            start_at: startAt,
            end_at: startAt + 15_000,
            text: isEnh ? '增强转写' : '系统转写',
            speaker: { number: 0, name: isEnh ? '增强说话人' : '系统说话人' },
            playable: true,
            memory_owner_user_id: 42,
            active_ranges: [{ start_at: startAt, end_at: startAt + 15_000 }],
            active_ranges_complete: true,
          }],
        }
      }
      const owner = recordingOwnerResponse(path, body, [{
        startAt, duration: 20_000,
        items: [{ text: '系统转写', start: 0, end: 15_000, ordinal: 0 }],
        enhanced: [{ text: '增强转写', start: 0, end: 15_000, ordinal: 0 }],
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
      const sysPage = await service.recordingTranscriptPage(date, { window, source: 'system' })
      // Call recordingDayOverview with cursor only (matching legacy caller signature without options).
      const sysOverview = await service.recordingDayOverview(date, sysPage.viewRef, sysPage.nextCursor)
      expect(sysOverview.items[0]?.textPreview).toBe('系统转写')
      expect(sysOverview.items[0]?.itemRef.startsWith('arkme-recording-item-v1.')).toBe(true)

      // Reading doubao overview must NOT overwrite the cached system overview in SQLite!
      const enhPage = await service.recordingTranscriptPage(date, { window, source: 'doubao' })
      const enhOverview = await service.recordingDayOverview(date, enhPage.viewRef, enhPage.nextCursor)
      expect(enhOverview.items[0]?.textPreview).toBe('增强转写')

      const cached = await service.readCachedRecordingDay(date, window, 120)
      expect(cached?.overview?.items[0]?.textPreview).toBe('系统转写')
    } finally {
      service.dispose()
    }
  })

  it('recovers itemRefs after transient metadata failure without unchanged poisoning, keeps subset metrics partial, and unifies speakerKey across playable and non-playable clipped items (R1 F1-F3)', async () => {
    const dir = tempDir()
    const window = recordingZonedWindow('2026-11-18', 'Asia/Shanghai')
    const date = new Date(2026, 10, 18).getTime()
    const startAt = window.dateStamp + 9 * 3600_000
    const rawSnap = 'current:recovery-snap-1'
    const rawHash = 'overview:recovery-hash-1'
    const editRev = 'd'.repeat(64)
    const clippedSessionId = '123456789012345678901239'
    let failMetadata = true

    const overviewItems = [
      {
        id: 'body:42:playable:0',
        session_id: recordingId,
        child_id: childId,
        asr_item_index: 0,
        transcript_source: 'primary' as const,
        start_at: startAt,
        end_at: startAt + 10_000,
        speaker: { number: 0, name: '旧名' },
        speaker_identity: { reference: 'speaker:1111111111111111', kind: 'named' as const, label: '张三' },
        speaker_edit: { s: 0, e: 10_000, revision: editRev, source_number: 0, assignment_number: 0 },
        memory_owner_user_id: 42,
        playable: true,
        is_background: false,
        active_ranges: [{ start_at: startAt, end_at: startAt + 10_000 }],
        active_ranges_complete: true,
        text_count: 5,
        text_total_length: 5,
        text_preview: '可播正常句',
      },
      {
        id: 'body:42:clipped:1',
        session_id: clippedSessionId,
        child_id: childId,
        asr_item_index: 1,
        transcript_source: 'primary' as const,
        start_at: startAt + 20_000,
        end_at: startAt + 30_000,
        speaker: { number: 3, name: '旧名' },
        speaker_identity: { reference: 'speaker:1111111111111111', kind: 'named' as const, label: '张三' },
        // Cross-midnight clipped utterance preserves speaker_identity and omits speaker_edit.
        memory_owner_user_id: 42,
        playable: false,
        is_background: false,
        active_ranges: [{ start_at: startAt + 20_000, end_at: startAt + 25_000 }],
        active_ranges_complete: true,
        text_count: 6,
        text_total_length: 6,
        text_preview: '跨日裁剪句',
      },
    ]

    const post = vi.fn(async (path: string, body: Record<string, unknown>) => {
      if (path === '/api/v1/audio/transcripts/current/overview') {
        if (body.known_snapshot_id === rawSnap && body.known_overview_hash === rawHash) {
          return { snapshot_id: rawSnap, overview_hash: rawHash, unchanged: true, total_items: 2, items: [], next_cursor: '' }
        }
        return { snapshot_id: rawSnap, overview_hash: rawHash, total_items: 2, items: overviewItems, next_cursor: '' }
      }
      if (path === '/api/v1/audio/recordings/transcript/metadata') {
        if (failMetadata) {
          throw new ArkmePluginError('arkme-http-error', 'gateway timeout', true, 502, { upstreamStatus: 502 })
        }
        return {
          items: [{
            status: 'available',
            recording_uid: recordingId,
            start_at: startAt,
            revision: editRev,
            storage: { bytes: 8192, confirmed_count: 1, pending_count: 0, unknown_count: 0 },
            asr_input: { duration_ms: 10_000, confirmed_count: 1, pending_count: 0, unknown_count: 0, estimated_count: 0 },
            coverage: { ready_count: 1, processing_count: 0, failed_count: 0, silent_count: 0, candidate_count: 0 },
            speakers: [],
            utterances: [],
            has_more: false,
          }],
        }
      }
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
      // 1. Metadata fails transiently -> overview degrades gracefully without itemRef, and does NOT store unchanged fingerprint.
      const degraded = await service.recordingDayOverview(date, '', '', undefined, { window, source: 'system', retainedSnapshot: true })
      expect(degraded.items).toHaveLength(2)
      expect(degraded.items[0]?.itemRef).toBe('')
      expect(degraded.items[1]?.playable).toBe(false)
      // F3: Both playable and non-playable clipped items share the exact canonical speakerKey, label, colorIndex, and single speakerTextCounts bucket!
      expect(degraded.items[0]?.speakerKey).toBe(degraded.items[1]?.speakerKey)
      expect(degraded.items[0]?.speakerLabel).toBe('张三')
      expect(degraded.items[1]?.speakerLabel).toBe('张三')
      expect(degraded.items[0]?.speakerColorIndex).toBe(degraded.items[1]?.speakerColorIndex)
      expect(Object.values(degraded.metrics?.speakerTextCounts ?? {})).toEqual([11])

      // 2. Metadata recovers -> next SWR check MUST NOT send known_overview_hash, so it self-heals itemRef!
      failMetadata = false
      const recovered = await service.recordingDayOverview(date, '', '', undefined, { window, source: 'system', retainedSnapshot: true })
      const secondOverviewCall = post.mock.calls.filter(([p]) => p === '/api/v1/audio/transcripts/current/overview')[1]?.[1]
      expect(secondOverviewCall?.known_overview_hash).toBeUndefined()
      expect(recovered.items[0]?.itemRef).toMatch(/^arkme-recording-item-v1\./)
      expect(recovered.items[0]?.speakerKey).toBe(recovered.items[1]?.speakerKey)
      // F2: Subset overview metrics must stay 'partial' (never falsely claiming whole-day 'ready').
      expect(recovered.metrics?.archiveBytes).toBe(8192)
      expect(recovered.metrics?.archiveState).toBe('partial')

      // 3. Third call now sends known_snapshot_id + known_overview_hash and hits zero-payload unchanged:true!
      const metadataCallsBefore = post.mock.calls.filter(([p]) => p === '/api/v1/audio/recordings/transcript/metadata').length
      const cachedHit = await service.recordingDayOverview(date, '', '', undefined, { window, source: 'system', retainedSnapshot: true })
      expect(cachedHit.items[0]?.itemRef).toMatch(/^arkme-recording-item-v1\./)
      expect(post.mock.calls.filter(([p]) => p === '/api/v1/audio/recordings/transcript/metadata').length).toBe(metadataCallsBefore)
    } finally {
      service.dispose()
    }
  })

  it('unifies speakerKey for partitioned playable and clipped items (R2 F1) and prevents degraded overwrites from poisoning SQLite fingerprints (R2 F2)', async () => {
    const dir = tempDir()
    const window = recordingZonedWindow('2026-11-18', 'Asia/Shanghai')
    const date = new Date(2026, 10, 18).getTime()
    const startAt = window.dateStamp + 9 * 3600_000
    const dayKey = recordingDayCacheKey(date, window)
    const editRev = 'e'.repeat(64)
    const clippedSessionId = '123456789012345678901239'
    const partRef = 'speaker:aaaa1111bbbb2222'

    // R2 F2 direct store verification: degraded write must not downgrade existing verified same-viewRef cache,
    // and degraded write on a new viewRef must clear old fingerprints instead of preserving them.
    const store = new RecordingCacheStore(dir)
    try {
      const completeOv = {
        viewRef: 'view-a',
        items: [{
          itemId: 'i1', itemRef: 'arkme-recording-item-v1.complete', startAtMillis: startAt, endAtMillis: startAt + 1000,
          speakerKey: 'sk1', speakerLabel: '说话人', speakerColorIndex: 1, isBackground: false, playable: true, textCount: 2, textPreview: '完整',
        }],
      }
      const degradedSameView = {
        viewRef: 'view-a',
        items: [{ ...completeOv.items[0]!, itemRef: '' }],
      }
      const degradedNewView = {
        viewRef: 'view-b',
        items: [{ ...completeOv.items[0]!, itemRef: '' }],
      }
      store.writeDayOverview('test', 42, dayKey, date, 'view-a', completeOv, 'current:snap-a', 'overview:hash-a')
      // Late concurrent degraded write for same viewRef must preserve the verified overview and itemRef.
      store.writeDayOverview('test', 42, dayKey, date, 'view-a', degradedSameView, '', '', { degraded: true })
      const kept = store.readOverviewFingerprint('test', 42, dayKey)
      expect(kept?.rawSnapshotId).toBe('current:snap-a')
      expect(kept?.overviewHash).toBe('overview:hash-a')
      expect(kept?.overview.items[0]?.itemRef).toBe('arkme-recording-item-v1.complete')

      // Degraded write on a NEW viewRef must clear fingerprints atomically so unchanged cannot trigger.
      store.writeDayOverview('test', 42, dayKey, date, 'view-b', degradedNewView, '', '', { degraded: true })
      const cleared = store.readOverviewFingerprint('test', 42, dayKey)
      expect(cleared).toBeNull()
      const hydratedNew = store.readDay('test', 42, dayKey, 10)
      expect(hydratedNew?.overview?.viewRef).toBe('view-b')
      expect(hydratedNew?.overview?.items[0]?.itemRef).toBe('')
    } finally {
      store.dispose()
    }

    // R2 F1: Partition speaker has partition_id on playable utterance and omits speaker_edit on clipped utterance,
    // while both carry the same canonical speaker_identity.reference -> must share speakerKey, color, and bucket!
    const partDir = tempDir()
    let metadataCallIndex = 0
    let releaseFirstMetadata!: () => void
    const firstMetadataBlocked = new Promise<void>(resolve => { releaseFirstMetadata = resolve })
    const rawSnap = 'current:part-snap-1'
    const rawHash = 'overview:part-hash-1'
    const overviewItems = [
      {
        id: 'body:42:part-playable',
        session_id: recordingId,
        child_id: childId,
        asr_item_index: 0,
        transcript_source: 'primary' as const,
        start_at: startAt,
        end_at: startAt + 10_000,
        speaker: { number: 0, name: '说话人未确认' },
        speaker_identity: { reference: partRef, kind: 'anonymous' as const, label: '说话人未确认' },
        speaker_edit: { s: 0, e: 10_000, revision: editRev, source_number: 0, assignment_number: 0, partition_id: 'p-detach-1' },
        memory_owner_user_id: 42,
        playable: true,
        is_background: false,
        active_ranges: [{ start_at: startAt, end_at: startAt + 10_000 }],
        active_ranges_complete: true,
        text_count: 5,
        text_total_length: 5,
        text_preview: '分区可播句',
      },
      {
        id: 'body:42:part-clipped',
        session_id: clippedSessionId,
        child_id: childId,
        asr_item_index: 1,
        transcript_source: 'primary' as const,
        start_at: startAt + 12_000,
        end_at: startAt + 20_000,
        speaker: { number: 2, name: '说话人未确认' },
        speaker_identity: { reference: partRef, kind: 'anonymous' as const, label: '说话人未确认' },
        memory_owner_user_id: 42,
        playable: false,
        is_background: false,
        active_ranges: [{ start_at: startAt + 12_000, end_at: startAt + 16_000 }],
        active_ranges_complete: true,
        text_count: 4,
        text_total_length: 4,
        text_preview: '分区裁剪句',
      },
    ]

    const post = vi.fn(async (path: string, body: Record<string, unknown>) => {
      if (path === '/api/v1/audio/transcripts/current/overview') {
        if (body.known_snapshot_id === rawSnap && body.known_overview_hash === rawHash) {
          return { snapshot_id: rawSnap, overview_hash: rawHash, unchanged: true, total_items: 2, items: [], next_cursor: '' }
        }
        return { snapshot_id: rawSnap, overview_hash: rawHash, total_items: 2, items: overviewItems, next_cursor: '' }
      }
      if (path === '/api/v1/audio/recordings/transcript/metadata') {
        const call = metadataCallIndex++
        if (call === 0) {
          await firstMetadataBlocked
          throw new ArkmePluginError('arkme-http-error', 'late failure', true, 502, { upstreamStatus: 502 })
        }
        return {
          items: [{
            status: 'available',
            recording_uid: recordingId,
            start_at: startAt,
            revision: editRev,
            storage: { bytes: 1024, confirmed_count: 1, pending_count: 0, unknown_count: 0 },
            asr_input: { duration_ms: 10_000, confirmed_count: 1, pending_count: 0, unknown_count: 0, estimated_count: 0 },
            coverage: { ready_count: 1, processing_count: 0, failed_count: 0, silent_count: 0, candidate_count: 0 },
            speakers: [],
            utterances: [],
            has_more: false,
          }],
        }
      }
      throw new Error(`unexpected path ${path}`)
    })

    const service = new RecordingService({
      subscribeAccountScope: () => () => {},
      config: { environment: 'test', maxTextLength: 20_000, fileStateDirectory: partDir },
      requireSession: async () => ({ userId: 42, accessToken: 'tok', refreshToken: 'ref' }),
      authenticatedAudioPost: post,
      stateStore: { uniqueCode: async () => 'ref-test-key' },
    } as unknown as ServiceRuntime, {} as RecordingServiceDependencies)

    try {
      // Launch concurrent request #1 (slow, will fail metadata) and request #2 (fast, succeeds with full itemRef).
      const slowFail = service.recordingDayOverview(date, '', '', undefined, { window, source: 'system', retainedSnapshot: true })
      const fastOk = await service.recordingDayOverview(date, '', '', undefined, { window, source: 'system', retainedSnapshot: true })
      expect(fastOk.items[0]?.itemRef).toMatch(/^arkme-recording-item-v1\./)
      expect(fastOk.items[0]?.speakerKey).toBe(fastOk.items[1]?.speakerKey)
      expect(fastOk.items[0]?.speakerColorIndex).toBe(fastOk.items[1]?.speakerColorIndex)
      expect(Object.values(fastOk.metrics?.speakerTextCounts ?? {})).toEqual([9])

      // Release slow failing request after fastOk already persisted verified cache.
      releaseFirstMetadata()
      await slowFail

      // Subsequent unchanged:true hit MUST still return the complete itemRef from fastOk (not overwritten by slowFail)!
      const afterRace = await service.recordingDayOverview(date, '', '', undefined, { window, source: 'system', retainedSnapshot: true })
      expect(afterRace.items[0]?.itemRef).toBe(fastOk.items[0]?.itemRef)
    } finally {
      service.dispose()
    }
  })

  it('falls back cleanly when older backend DisallowUnknownFields rejects around_at or known_overview_hash with arkme-code-1001', async () => {
    const dir = tempDir()
    const window = recordingZonedWindow('2026-11-18', 'Asia/Shanghai')
    const date = new Date(2026, 10, 18).getTime()
    const startAt = window.dateStamp + 10 * 3600_000
    const editRev = 'f'.repeat(64)
    let aroundAtCalls = 0
    let overviewCalls = 0

    // Seed SQLite with an overview fingerprint as if a previous pod had MR #239,
    // then hit a pod running plain e5acc9a (DisallowUnknownFields -> arkme-code-1001).
    const dayKey = recordingDayCacheKey(date, window)
    const seed = new RecordingCacheStore(dir)
    seed.writeDayOverview('test', 42, dayKey, date, 'stale-view', { viewRef: 'stale-view', items: [] }, 'current:old', 'overview:old')
    seed.dispose()

    const post = vi.fn(async (path: string, body: Record<string, unknown>) => {
      if (path === '/api/v1/audio/transcripts/current/overview') {
        overviewCalls++
        if (body.known_snapshot_id !== undefined || body.known_overview_hash !== undefined) {
          throw new ArkmePluginError('arkme-code-1001', '参数错误', true, 502)
        }
        return {
          snapshot_id: 'current:e5acc9a-pod',
          next_cursor: '',
          items: [{
            id: 'body:42:0', session_id: recordingId, child_id: childId, asr_item_index: 0,
            transcript_source: 'primary', start_at: startAt, end_at: startAt + 10_000,
            speaker: { number: 0, name: '我' },
            speaker_identity: { reference: 'speaker:1111111111111111', kind: 'named', label: '我' },
            speaker_edit: { s: 0, e: 10_000, revision: editRev, source_number: 0, assignment_number: 0 },
            memory_owner_user_id: 42, playable: true, is_background: false,
            active_ranges: [{ start_at: startAt, end_at: startAt + 10_000 }], active_ranges_complete: true,
            text_count: 4, text_total_length: 4, text_preview: '十点目标',
          }],
        }
      }
      if (path === '/api/v1/audio/recordings/transcript/metadata') {
        return {
          items: [{
            status: 'available', recording_uid: recordingId, start_at: startAt, revision: editRev,
            storage: { bytes: 512, confirmed_count: 1, pending_count: 0, unknown_count: 0 },
            asr_input: { duration_ms: 10_000, confirmed_count: 1, pending_count: 0, unknown_count: 0, estimated_count: 0 },
            coverage: { ready_count: 1, processing_count: 0, failed_count: 0, silent_count: 0, candidate_count: 0 },
            speakers: [], utterances: [], has_more: false,
          }],
        }
      }
      if (path === '/api/v1/audio/transcripts/current/query' && body.around_at !== undefined) {
        aroundAtCalls++
        throw new ArkmePluginError('arkme-code-1001', '参数错误', true, 502)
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
      // 1. Overview rejects known_overview_hash with arkme-code-1001 -> retries cleanly without known_* and succeeds!
      const ov = await service.recordingDayOverview(date, '', '', undefined, { window, source: 'system', retainedSnapshot: true })
      expect(overviewCalls).toBe(2)
      expect(ov.items).toHaveLength(1)
      expect(ov.items[0]?.itemRef).toMatch(/^arkme-recording-item-v1\./)

      // 2. Seek rejects around_at with arkme-code-1001 -> falls back to time-slice owner window cleanly!
      const seek1 = await service.recordingTranscriptSeek({
        dateStamp: date, targetAtMillis: startAt + 10 * 60_000 + 1000, window,
      })
      expect(aroundAtCalls).toBe(1)
      expect(seek1.items.some(it => it.text === '十点十分目标句')).toBe(true)

      // 3. Second uncached seek skips redundant around_at probe during negative-capability cooldown!
      const seek2 = await service.recordingTranscriptSeek({
        dateStamp: date, targetAtMillis: startAt + 1_000, window,
      })
      expect(aroundAtCalls).toBe(1)
      expect(seek2.items.some(it => it.text === '十点零分')).toBe(true)
    } finally {
      service.dispose()
    }
  })

  it('rejects stale-account surface-state writes when expectedAccountKey does not match active session (F1)', async () => {
    const dir = tempDir()
    let activeUserId = 7001
    const service = new RecordingService({
      subscribeAccountScope: () => () => {},
      config: { environment: 'test', maxTextLength: 20_000, fileStateDirectory: dir },
      requireSession: async () => ({ userId: activeUserId, accessToken: 'tok', refreshToken: 'ref' }),
      authenticatedAudioPost: vi.fn(),
      stateStore: { uniqueCode: async () => 'ref-test-key' },
    } as unknown as ServiceRuntime, {} as RecordingServiceDependencies)
    try {
      const stateA = {
        selectedDateStamp: new Date(2026, 10, 1).getTime(),
        selectedDateCivilKey: '2026-11-01',
        visibleMonthStamp: new Date(2026, 10, 1).getTime(),
        updatedAtMillis: Date.now(),
      }
      const stateB = {
        selectedDateStamp: new Date(2026, 10, 2).getTime(),
        selectedDateCivilKey: '2026-11-02',
        visibleMonthStamp: new Date(2026, 10, 1).getTime(),
        updatedAtMillis: Date.now(),
      }
      expect(await service.accessRecordingSurfaceState(stateA, undefined, 'test:7001')).toEqual(stateA)
      activeUserId = 8002
      expect(await service.accessRecordingSurfaceState(stateB, undefined, 'test:8002')).toEqual(stateB)

      // Late unmount flush from Account A (test:7001) after switching to Account B (test:8002) MUST be ignored!
      expect(await service.accessRecordingSurfaceState(stateA, undefined, 'test:7001')).toBeNull()
      expect((await service.accessRecordingSurfaceState(undefined, undefined, 'test:8002'))?.selectedDateCivilKey).toBe('2026-11-02')
    } finally {
      service.dispose()
    }
  })

  it('interoperates with real jotmo-audio@e5acc9a overview/query contracts (strict JSON, paginated overview, nested speaker_identity, 1001 around_at fallback) and isolates origin-filtered pages from SQLite cache (P0-1/P0-2/P0-3)', async () => {
    const dir = tempDir()
    const window = recordingZonedWindow('2026-11-18', 'Asia/Shanghai')
    const date = new Date(2026, 10, 18).getTime()
    const startAt = window.dateStamp + 9 * 3600_000
    const sessionA = '123456789012345678901234'
    const sessionB = '123456789012345678901235'
    const rawSnapshotAll = 'current:real-e5acc9a-all'
    const rawSnapshotFiltered = 'current:real-e5acc9a-only-a'
    const rawOrigins = [
      { origin_key: 'pendant:111122223333AAA1', origin_kind: 'pendant', display_name: '吊坠 AAA1', upload_channel: 'case_wifi', provenance: 'verified_hardware', recorder_serial: '111122223333AAA1', session_count: 1 },
      { origin_key: 'manual_import:pc', origin_kind: 'manual_import', display_name: 'PC 手动上传', upload_channel: 'pc_import', provenance: 'client_declared', file_names: ['notes.mp3'], session_count: 1 },
    ]
    const page1OverviewItem = {
      id: 'body:42:ov-0',
      session_id: sessionA,
      child_id: childId,
      asr_item_index: 0,
      transcript_source: 'primary' as const,
      start_at: startAt,
      end_at: startAt + 20_000,
      speaker: { number: 0, name: '旧名' },
      speaker_identity: { reference: 'speaker:1111111111111111', user_id: 42, label: '我自己', kind: 'user' },
      speaker_edit: { s: startAt, e: startAt + 20_000, revision: 'a'.repeat(64), source_number: 0, assignment_number: 0, partition_id: 'part-self-1' },
      memory_owner_user_id: 42,
      playable: true,
      is_background: false,
      active_ranges: [{ start_at: startAt, end_at: startAt + 20_000 }],
      active_ranges_complete: true,
      text_count: 6,
      text_total_length: 6,
      text_preview: '上午吊坠开场',
    }
    const page2OverviewItem = {
      id: 'body:42:ov-1',
      session_id: sessionB,
      child_id: childId,
      asr_item_index: 1,
      transcript_source: 'primary' as const,
      start_at: startAt + 3_600_000,
      end_at: startAt + 3_600_000 + 20_000,
      speaker: { number: 1, name: '旧客名' },
      speaker_identity: { reference: 'speaker:2222222222222222', user_id: 0, label: '访客小王', kind: 'named' },
      memory_owner_user_id: 99,
      playable: true,
      is_background: false,
      active_ranges: [{ start_at: startAt + 3_600_000, end_at: startAt + 3_600_000 + 20_000 }],
      active_ranges_complete: true,
      text_count: 8,
      text_total_length: 8,
      text_preview: '导入音频核心纪要',
    }

    const post = vi.fn(async (path: string, body: Record<string, unknown>) => {
      // Simulate real jotmo-audio DisallowUnknownFields() returning business code 1001.
      if (path === '/api/v1/audio/transcripts/current/overview') {
        if ('known_snapshot_id' in body || 'known_overview_hash' in body) {
          throw new ArkmeUpstreamResponseError('arkme-code-1001', 'invalid param', true, 502)
        }
        if (body.cursor === 'ov-page-2') {
          return {
            snapshot_id: rawSnapshotAll,
            items: [page2OverviewItem],
            next_cursor: '',
            origins: rawOrigins,
            session_origins: { [sessionB]: 'manual_import:pc' },
            session_file_names: { [sessionB]: 'notes.mp3' },
          }
        }
        return {
          snapshot_id: rawSnapshotAll,
          items: [page1OverviewItem],
          next_cursor: 'ov-page-2',
          origins: rawOrigins,
          session_origins: { [sessionA]: 'pendant:111122223333AAA1' },
        }
      }
      if (path === '/api/v1/audio/transcripts/current/query') {
        if ('around_at' in body || 'before_count' in body) {
          throw new ArkmeUpstreamResponseError('arkme-code-1001', 'invalid param', true, 502)
        }
        if (Array.isArray(body.origin_keys) && body.origin_keys.length > 0) {
          return {
            snapshot_id: rawSnapshotFiltered,
            items: [{
              id: page1OverviewItem.id, session_id: sessionA, child_id: childId, asr_item_index: 0,
              transcript_source: 'primary' as const, start_at: page1OverviewItem.start_at, end_at: page1OverviewItem.end_at,
              text: '上午吊坠开场', speaker: { number: 0, name: '我自己' }, playable: true,
              active_ranges: page1OverviewItem.active_ranges, active_ranges_complete: true,
            }],
            next_cursor: '',
            origins: rawOrigins,
            session_origins: { [sessionA]: 'pendant:111122223333AAA1' },
          }
        }
        return {
          snapshot_id: rawSnapshotAll,
          items: [{
            id: page1OverviewItem.id, session_id: sessionA, child_id: childId, asr_item_index: 0,
            transcript_source: 'primary' as const, start_at: page1OverviewItem.start_at, end_at: page1OverviewItem.end_at,
            text: '上午吊坠开场', speaker: { number: 0, name: '我自己' }, playable: true,
            active_ranges: page1OverviewItem.active_ranges, active_ranges_complete: true,
          }],
          next_cursor: 'unfiltered-page-2',
          origins: rawOrigins,
          session_origins: { [sessionA]: 'pendant:111122223333AAA1' },
        }
      }
      const owner = recordingOwnerResponse(path, body, [{
        startAt, duration: 2 * 3600_000,
        items: [
          { text: '上午吊坠开场', start: 0, end: 20_000, ordinal: 0, speaker: { reference: 'speaker:1111111111111111', label: '我自己', user_id: 42 } },
          { text: '导入音频核心纪要', start: 3_600_000, end: 3_600_000 + 20_000, ordinal: 1, speaker: { reference: 'speaker:2222222222222222', label: '访客小王' } },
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
      // 1. Unfiltered page 1 populates SQLite with nextCursor='unfiltered-page-2' (itemsComplete=false) and 2 origins.
      const page1 = await service.recordingTranscriptPage(date, { window })
      expect(page1.origins).toHaveLength(2)
      expect(page1.nextCursor).not.toBe('')

      // 2. Paginated real e5acc9a overview works across 2 pages, projects nested speaker_identity/speaker_edit/memory_owner_user_id and sealed originKey!
      const overview = await service.recordingDayOverview(date, page1.viewRef, page1.nextCursor, undefined, {
        window, source: 'system', retainedSnapshot: true,
      })
      expect(overview.items).toHaveLength(2)
      expect(overview.items[0]).toMatchObject({ speakerLabel: '我自己', recordingBelongsToViewer: true, textCount: 6 })
      expect(overview.items[1]).toMatchObject({ speakerLabel: '访客小王', recordingBelongsToViewer: false, textCount: 8 })
      expect(overview.items[0]?.originKey).toBe(page1.origins![0]!.originKey)
      expect(overview.items[1]?.originKey).toBe(page1.origins![1]!.originKey)
      expect(overview.metrics?.textCount).toBe(14)
      expect(Object.values(overview.metrics?.speakerTextCounts ?? {})).toEqual([6])

      // Second overview call must NOT send known_snapshot_id / known_overview_hash when backend emitted no overview_hash.
      const overview2 = await service.recordingDayOverview(date, page1.viewRef, page1.nextCursor, undefined, {
        window, source: 'system', retainedSnapshot: true,
      })
      expect(overview2.items).toHaveLength(2)

      // 3. P0-3: Origin-filtered recordingTranscriptPage MUST NOT overwrite or mark complete the unfiltered SQLite day cache!
      const filteredPage = await service.recordingTranscriptPage(date, {
        window,
        originKeys: [page1.origins![0]!.originKey],
      })
      expect(filteredPage.items).toHaveLength(1)
      expect(filteredPage.nextCursor).toBe('')
      const cachedDay = await service.readCachedRecordingDay(date, window, 120)
      expect(cachedDay?.day?.transcript.viewRef).toBe(page1.viewRef)
      expect(cachedDay?.itemsComplete).toBe(false)
      expect(cachedDay?.day?.transcript.nextCursor).toBe(page1.nextCursor)
      expect(cachedDay?.overview?.items).toHaveLength(2)

      // 4. P0-2: around_at rejected with arkme-code-1001 falls back cleanly to time-slice owner window!
      const seeked = await service.recordingTranscriptSeek({
        dateStamp: date,
        targetAtMillis: page2OverviewItem.start_at + 1000,
        window,
      })
      expect(seeked.items.some(it => it.text === '导入音频核心纪要')).toBe(true)
      expect(seeked.focusItemId).toBeDefined()
    } finally {
      service.dispose()
    }
  })

  it('evicts stale SQLite transcript items on authoritative all-failed snapshot while preserving cache on transport failure', async () => {
    const dir = tempDir()
    const window = recordingZonedWindow('2026-12-23', 'UTC')
    const date = window.dateStamp
    const startAt = date + 9 * 3600_000
    let mode: 'readable' | 'transport_error' | 'all_failed' = 'readable'

    const post = vi.fn(async (path: string, body: Record<string, unknown>) => {
      if (path === '/api/v1/audio/transcripts/current/query') {
        throw new ArkmePluginError('arkme-http-error', 'not found', false, 404, { upstreamStatus: 404 })
      }
      if (mode === 'transport_error') {
        throw new Error('503 backend temporarily unavailable')
      }
      if (mode === 'all_failed') {
        if (path === '/api/v1/audio/recordings/query') {
          return {
            items: [{
              status: 'available',
              recording_uid: 'bbbbbbbbbbbbbbbbbbbbbbbb',
              start_at: startAt + 600_000,
              end_at: startAt + 660_000,
              duration_ms: 60_000,
              owner_version: 2,
              uploader_user_id: 42,
              memory_owner_user_id: 42,
              transcript_state: 'failed',
              progress: { status: 'failed', child_total_count: 1, child_uploaded_count: 1, child_done_count: 0 },
            }],
            has_more: false,
            next_page_cursor: '',
          }
        }
        if (path === '/api/v1/audio/recordings/transcript/query') {
          return {
            status: 'available',
            recording_uid: 'bbbbbbbbbbbbbbbbbbbbbbbb',
            start_at: startAt + 600_000,
            revision: 'c'.repeat(64),
            coverage: { ready_count: 0, processing_count: 0, failed_count: 1, silent_count: 0, candidate_count: 0 },
            speakers: [],
            utterances: [],
            has_more: false,
            next_page_cursor: '',
          }
        }
      }
      const owner = recordingOwnerResponse(path, body, [{
        startAt,
        duration: 60_000,
        items: [{ text: '已被手机删除的旧正文', start: 0, end: 20_000, ordinal: 0 }],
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
      // 1) Initial readable day populates SQLite and timeline seek hits local cache.
      const readablePage = await service.recordingTranscriptPage(date, { window })
      expect(readablePage.state).toBe('ready')
      expect(readablePage.items).toHaveLength(1)
      const cachedSeek = await service.recordingTranscriptSeek({
        dateStamp: date,
        targetAtMillis: startAt + 5_000,
        window,
      })
      expect(cachedSeek.fromCache).toBe(true)
      expect(cachedSeek.items[0]?.text).toBe('已被手机删除的旧正文')

      // 2) Genuine transport failure must NOT clobber cached readable items.
      mode = 'transport_error'
      await expect(service.recordingTranscriptPage(date, { window })).rejects.toThrow(/503/)
      const stillCached = await service.readCachedRecordingDay(date, window, 120)
      expect(stillCached?.day?.transcript.state).toBe('ready')
      expect(stillCached?.day?.transcript.items).toHaveLength(1)

      // 3) Authoritative all-failed snapshot (recording A deleted, only failed B remains) MUST evict
      //    stale SQLite items so timeline seek cannot resurrect deleted text!
      mode = 'all_failed'
      const failedPage = await service.recordingTranscriptPage(date, { window })
      expect(failedPage.state).toBe('error')
      expect(failedPage.viewRef).not.toBe('')
      expect(failedPage.viewRef).not.toBe(readablePage.viewRef)
      const afterEvict = await service.readCachedRecordingDay(date, window, 120)
      expect(afterEvict?.day?.transcript.state).toBe('error')
      expect(afterEvict?.day?.transcript.viewRef).toBe(failedPage.viewRef)
      expect(afterEvict?.day?.transcript.items).toEqual([])
      const seekAfterDelete = await service.recordingTranscriptSeek({
        dateStamp: date,
        targetAtMillis: startAt + 5_000,
        window,
      })
      expect(seekAfterDelete.items).toEqual([])
    } finally {
      service.dispose()
    }
  })

  it('invalidates cached deep-page provisional speaker seek rows when presentationRef/identity_hash changes under the same snapshot_id (R14-F5)', async () => {
    const dir = tempDir()
    const window = recordingZonedWindow('2026-11-18', 'Asia/Shanghai')
    const date = new Date(2026, 10, 18).getTime()
    const morningStart = window.dateStamp + 9 * 3600_000
    const eveningStart = window.dateStamp + 18 * 3600_000
    const sameSnapshotId = 'current:same-snap-r14-f5'
    let identityPhase: 'provisional' | 'formal' = 'provisional'

    const makeRetainedRow = (id: string, at: number, text: string, provisional: boolean) => ({
      id,
      session_id: recordingId,
      child_id: childId,
      asr_item_index: at === morningStart ? 0 : 1,
      transcript_source: 'primary' as const,
      start_at: at,
      end_at: at + 15_000,
      speaker: {
        number: 1,
        name: provisional ? '说话人 1' : '张经理',
        ...(provisional ? { provisional: true } : {}),
      },
      speaker_identity: {
        reference: provisional ? '' : 'speaker:1111111111111111',
        kind: provisional ? 'anonymous' as const : 'named' as const,
        label: provisional ? '说话人 1' : '张经理',
        ...(provisional ? { provisional: true } : {}),
      },
      memory_owner_user_id: 42,
      playable: true,
      is_background: false,
      active_ranges: [{ start_at: at, end_at: at + 15_000 }],
      active_ranges_complete: true,
      text,
    })

    const post = vi.fn(async (path: string, body: Record<string, unknown>) => {
      if (path === '/api/v1/audio/transcripts/current/query') {
        const provisional = identityPhase === 'provisional'
        const identityHash = provisional ? 'id-hash-provisional-v1' : 'id-hash-formal-v2'
        if (body.around_at !== undefined) {
          return {
            snapshot_id: sameSnapshotId,
            identity_hash: identityHash,
            items: [makeRetainedRow('row-evening', eveningStart, '傍晚深页需要更新说话人', provisional)],
            focus_id: 'row-evening',
            prev_cursor: 'prev-c1',
            next_cursor: '',
            total_items: 2,
          }
        }
        return {
          snapshot_id: sameSnapshotId,
          identity_hash: identityHash,
          items: [makeRetainedRow('row-morning', morningStart, '上午首页正文', provisional)],
          prev_cursor: '',
          next_cursor: 'page-2-c1',
          total_items: 2,
        }
      }
      if (path === '/api/v1/audio/recordings/transcript/metadata') {
        return { recordings: [] }
      }
      if (path === '/api/v1/audio/recordings/query') {
        return { recordings: [], next_cursor: '' }
      }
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
      // 1) Initial page 0 and deep 18:00 seek cache provisional speaker under sameSnapshotId.
      const page1 = await service.recordingTranscriptPage(date, { window })
      expect(page1.viewRef).not.toBe('')
      expect(page1.presentationRef).not.toBe('')
      const firstSeek = await service.recordingTranscriptSeek({
        dateStamp: date, targetAtMillis: eveningStart + 1_000, window,
      })
      expect(firstSeek.fromCache).toBeUndefined()
      expect(firstSeek.items[0]?.speakerProvisional).toBe(true)

      // Confirm second seek hits SQLite cache while identity_hash is unchanged.
      const cachedSeek = await service.recordingTranscriptSeek({
        dateStamp: date, targetAtMillis: eveningStart + 1_000, window,
      })
      expect(cachedSeek.fromCache).toBe(true)
      expect(cachedSeek.items[0]?.speakerProvisional).toBe(true)

      // 2) Speaker identity resolves (provisional -> formal) with IDENTICAL snapshot_id / viewRef,
      //    only identity_hash (presentationRef) changes!
      identityPhase = 'formal'
      const page2 = await service.recordingTranscriptPage(date, { window })
      expect(page2.viewRef).toBe(page1.viewRef)
      expect(page2.presentationRef).not.toBe(page1.presentationRef)

      // 3) Deep seek MUST NOT hit stale provisional SQLite rows; fetches formal speaker and updates cache!
      const refreshedSeek = await service.recordingTranscriptSeek({
        dateStamp: date, targetAtMillis: eveningStart + 1_000, window,
      })
      expect(refreshedSeek.fromCache).toBeUndefined()
      expect(refreshedSeek.items[0]?.speakerProvisional).toBeFalsy()
      expect(refreshedSeek.items[0]?.speakerLabel).toBe('张经理')

      // 4) Subsequent seek hits updated SQLite cache with formal speaker, while bypassCache skips cache.
      const postRefreshCached = await service.recordingTranscriptSeek({
        dateStamp: date, targetAtMillis: eveningStart + 1_000, window,
      })
      expect(postRefreshCached.fromCache).toBe(true)
      expect(postRefreshCached.items[0]?.speakerProvisional).toBeFalsy()
      expect(postRefreshCached.items[0]?.speakerLabel).toBe('张经理')

      const bypassed = await service.recordingTranscriptSeek({
        dateStamp: date, targetAtMillis: eveningStart + 1_000, window, bypassCache: true,
      })
      expect(bypassed.fromCache).toBeUndefined()
      expect(bypassed.items[0]?.speakerLabel).toBe('张经理')
    } finally {
      service.dispose()
    }
  })

  it('prevents a late V1 seek window write from overwriting a newer V2 day snapshot in SQLite (R15-F2)', async () => {
    const dir = tempDir()
    const window = recordingZonedWindow('2026-11-18', 'Asia/Shanghai')
    const date = new Date(2026, 10, 18).getTime()
    const morningStart = window.dateStamp + 9 * 3600_000
    const eveningStart = window.dateStamp + 18 * 3600_000
    const v1EnrichmentEntered = Promise.withResolvers<void>()
    const slowV1Enrichment = Promise.withResolvers<unknown>()
    let snapshotPhase: 'v1' | 'v2' = 'v1'
    let holdNextV1Enrichment = false

    const makeRow = (id: string, at: number, text: string, ordinal: number) => ({
      id,
      session_id: recordingId,
      child_id: childId,
      asr_item_index: ordinal,
      transcript_source: 'primary' as const,
      start_at: at,
      end_at: at + 15_000,
      speaker: { number: 1, name: '我' },
      speaker_identity: { reference: 'speaker:1111111111111111', kind: 'named' as const, label: '我' },
      memory_owner_user_id: 42,
      playable: true,
      is_background: false,
      active_ranges: [{ start_at: at, end_at: at + 15_000 }],
      active_ranges_complete: true,
      text,
    })

    const post = vi.fn(async (path: string, body: Record<string, unknown>) => {
      if (path === '/api/v1/audio/transcripts/current/query') {
        if (body.around_at !== undefined) {
          return {
            snapshot_id: `current:snap-${snapshotPhase}`,
            identity_hash: `id-${snapshotPhase}`,
            items: [makeRow(`row-e-${snapshotPhase}`, eveningStart, snapshotPhase === 'v1' ? '旧V1傍晚正文' : '新V2傍晚正文', 1)],
            focus_id: `row-e-${snapshotPhase}`,
            prev_cursor: 'prev-c1',
            next_cursor: '',
            total_items: 2,
          }
        }
        return {
          snapshot_id: `current:snap-${snapshotPhase}`,
          identity_hash: `id-${snapshotPhase}`,
          items: [makeRow(`row-m-${snapshotPhase}`, morningStart, snapshotPhase === 'v1' ? '旧V1上午正文' : '新V2上午正文', 0)],
          prev_cursor: '',
          next_cursor: 'page-2',
          total_items: 2,
        }
      }
      if (path === '/api/v1/audio/recordings/query') {
        // Hold V1 seek enrichment open while V2 day snapshot commits to SQLite!
        if (snapshotPhase === 'v1' && holdNextV1Enrichment) {
          holdNextV1Enrichment = false
          v1EnrichmentEntered.resolve()
          return await slowV1Enrichment.promise
        }
        return { recordings: [], next_cursor: '' }
      }
      if (path === '/api/v1/audio/recordings/transcript/metadata') return { recordings: [] }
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
      // 1) Initial V1 day page writes V1 to SQLite.
      const dayV1 = await service.recordingTranscriptPage(date, { window })
      // 2) Start V1 evening seek; wait until its V1 query finished and it is paused inside enrichment.
      holdNextV1Enrichment = true
      const lateV1SeekPromise = service.recordingTranscriptSeek({
        dateStamp: date, targetAtMillis: eveningStart + 1_000, window,
      })
      await v1EnrichmentEntered.promise

      // 3) Meanwhile watch advances day to V2 and writes V2 into SQLite!
      snapshotPhase = 'v2'
      const dayV2 = await service.recordingTranscriptPage(date, { window })
      expect(dayV2.viewRef).not.toBe(dayV1.viewRef)

      // 4) Now let the late V1 seek finish! Its stale writeDayItemsWindow MUST NOT roll SQLite back to V1!
      slowV1Enrichment.resolve({ recordings: [], next_cursor: '' })
      const lateV1Seek = await lateV1SeekPromise
      expect(lateV1Seek.viewRef).toBe(dayV1.viewRef)

      const cachedAfter = await service.readCachedRecordingDay(date, window, 120)
      expect(cachedAfter?.day?.transcript.viewRef).toBe(dayV2.viewRef)
      expect(cachedAfter?.day?.transcript.items[0]?.text).toBe('新V2上午正文')

      // 5) Subsequent evening seek MUST NOT hit rolled-back V1 in SQLite; fetches authoritative V2!
      const freshV2Seek = await service.recordingTranscriptSeek({
        dateStamp: date, targetAtMillis: eveningStart + 1_000, window,
      })
      expect(freshV2Seek.fromCache).toBeUndefined()
      expect(freshV2Seek.viewRef).toBe(dayV2.viewRef)
      expect(freshV2Seek.items[0]?.text).toBe('新V2傍晚正文')
    } finally {
      service.dispose()
    }
  })

  it('prevents a slow initial page-0 V1 read from rolling back a newer watch page-0 V2 snapshot in SQLite (R16-F1)', async () => {
    const dir = tempDir()
    const window = recordingZonedWindow('2026-11-18', 'Asia/Shanghai')
    const date = new Date(2026, 10, 18).getTime()
    const morningStart = window.dateStamp + 9 * 3600_000
    const v1PageEntered = Promise.withResolvers<void>()
    const releaseSlowV1Page = Promise.withResolvers<unknown>()
    let snapshotPhase: 'v1' | 'v2' = 'v1'
    let holdNextV1Enrichment = true

    const makeRow = (id: string, at: number, text: string, ordinal: number) => ({
      id,
      session_id: recordingId,
      child_id: childId,
      asr_item_index: ordinal,
      transcript_source: 'primary' as const,
      start_at: at,
      end_at: at + 15_000,
      speaker: { number: 1, name: '我' },
      speaker_identity: { reference: 'speaker:1111111111111111', kind: 'named' as const, label: '我' },
      memory_owner_user_id: 42,
      playable: true,
      is_background: false,
      active_ranges: [{ start_at: at, end_at: at + 15_000 }],
      active_ranges_complete: true,
      text,
    })

    const post = vi.fn(async (path: string) => {
      if (path === '/api/v1/audio/transcripts/current/query') {
        return {
          snapshot_id: `current:page0-${snapshotPhase}`,
          identity_hash: `id-${snapshotPhase}`,
          items: [makeRow(`row-${snapshotPhase}`, morningStart, snapshotPhase === 'v1' ? '旧V1首页正文' : '新V2首页正文', 0)],
          prev_cursor: '',
          next_cursor: '',
          total_items: 1,
        }
      }
      if (path === '/api/v1/audio/recordings/query') {
        if (snapshotPhase === 'v1' && holdNextV1Enrichment) {
          holdNextV1Enrichment = false
          v1PageEntered.resolve()
          return await releaseSlowV1Page.promise
        }
        return { recordings: [], next_cursor: '' }
      }
      if (path === '/api/v1/audio/recordings/transcript/metadata') return { recordings: [] }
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
      // 1) Slow initial page-0 read starts first and pauses in enrichment with V1.
      const slowV1Promise = service.recordingTranscriptPage(date, { window })
      await v1PageEntered.promise

      // 2) Concurrent watch page-0 read starts later and finishes first with V2.
      snapshotPhase = 'v2'
      const fastV2 = await service.recordingTranscriptPage(date, { window })
      expect(fastV2.items[0]?.text).toBe('新V2首页正文')

      // 3) Late slow V1 page-0 finishes: its writeDayPart MUST NOT roll SQLite back to V1!
      releaseSlowV1Page.resolve({ recordings: [], next_cursor: '' })
      const lateV1 = await slowV1Promise
      expect(lateV1.viewRef).not.toBe(fastV2.viewRef)

      const cachedAfter = await service.readCachedRecordingDay(date, window, 120)
      expect(cachedAfter?.day?.transcript.viewRef).toBe(fastV2.viewRef)
      expect(cachedAfter?.day?.transcript.items[0]?.text).toBe('新V2首页正文')

      // 4) Subsequent timeline seek reads directly from SQLite and gets V2, never stale V1!
      const cachedSeek = await service.recordingTranscriptSeek({
        dateStamp: date, targetAtMillis: morningStart + 1_000, window,
      })
      expect(cachedSeek.fromCache).toBe(true)
      expect(cachedSeek.viewRef).toBe(fastV2.viewRef)
      expect(cachedSeek.items[0]?.text).toBe('新V2首页正文')
    } finally {
      service.dispose()
    }
  })

  it('allows a later-started V2 full-day read to replace an earlier-started V1 seek that committed first over cached V0 (R18-F2)', async () => {
    const dir = tempDir()
    const window = recordingZonedWindow('2026-11-18', 'Asia/Shanghai')
    const date = new Date(2026, 10, 18).getTime()
    const morningStart = window.dateStamp + 9 * 3600_000
    const eveningStart = window.dateStamp + 18 * 3600_000
    const v1SeekEntered = Promise.withResolvers<void>()
    const releaseV1Seek = Promise.withResolvers<unknown>()
    const v2DayEntered = Promise.withResolvers<void>()
    const releaseV2Day = Promise.withResolvers<unknown>()
    let snapshotPhase: 'v0' | 'v1' | 'v2' = 'v0'
    let holdV1Seek = false
    let holdV2Day = false

    const makeRow = (id: string, at: number, text: string, ordinal: number) => ({
      id,
      session_id: recordingId,
      child_id: childId,
      asr_item_index: ordinal,
      transcript_source: 'primary' as const,
      start_at: at,
      end_at: at + 15_000,
      speaker: { number: 1, name: '我' },
      speaker_identity: { reference: 'speaker:1111111111111111', kind: 'named' as const, label: '我' },
      memory_owner_user_id: 42,
      playable: true,
      is_background: false,
      active_ranges: [{ start_at: at, end_at: at + 15_000 }],
      active_ranges_complete: true,
      text,
    })

    const post = vi.fn(async (path: string, body: Record<string, unknown>) => {
      if (path === '/api/v1/audio/transcripts/current/query') {
        const phase = snapshotPhase
        if (body.around_at !== undefined) {
          // V1 seek covers the whole day (prev_cursor='' & next_cursor='') -> would mark items_complete=1!
          return {
            snapshot_id: `current:r18f2-${phase}`,
            identity_hash: `id-${phase}`,
            items: [
              makeRow(`row-m-${phase}`, morningStart, `${phase.toUpperCase()}上午正文`, 0),
              makeRow(`row-e-${phase}`, eveningStart, `${phase.toUpperCase()}傍晚正文`, 1),
            ],
            focus_id: `row-e-${phase}`,
            prev_cursor: '',
            next_cursor: '',
            total_items: 2,
          }
        }
        return {
          snapshot_id: `current:r18f2-${phase}`,
          identity_hash: `id-${phase}`,
          items: [makeRow(`row-m-${phase}`, morningStart, `${phase.toUpperCase()}上午正文`, 0)],
          prev_cursor: '',
          next_cursor: phase === 'v0' ? 'v0-p2' : '',
          total_items: phase === 'v0' ? 2 : 1,
        }
      }
      if (path === '/api/v1/audio/recordings/query') {
        if (holdV1Seek) {
          holdV1Seek = false
          v1SeekEntered.resolve()
          return await releaseV1Seek.promise
        }
        if (holdV2Day) {
          holdV2Day = false
          v2DayEntered.resolve()
          return await releaseV2Day.promise
        }
        return { recordings: [], next_cursor: '' }
      }
      if (path === '/api/v1/audio/recordings/transcript/metadata') return { recordings: [] }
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
      // 1) Cache V0 (morning prefix only; evening is uncached).
      const dayV0 = await service.recordingTranscriptPage(date, { window })
      expect(dayV0.items[0]?.text).toBe('V0上午正文')

      // 2) Uncached evening seek starts FIRST (allocated seq=2), fetches V1, pauses in enrichment.
      snapshotPhase = 'v1'
      holdV1Seek = true
      const v1SeekPromise = service.recordingTranscriptSeek({
        dateStamp: date, targetAtMillis: eveningStart + 1_000, window,
      })
      await v1SeekEntered.promise

      // 3) Authoritative V2 full-day read starts SECOND (allocated seq=3), fetches V2, pauses in enrichment.
      snapshotPhase = 'v2'
      holdV2Day = true
      const v2DayPromise = service.recordingTranscriptPage(date, { window })
      await v2DayEntered.promise

      // 4) Earlier-started V1 seek finishes and commits FIRST (replacing V0 with V1, items_complete=1).
      releaseV1Seek.resolve({ recordings: [], next_cursor: '' })
      const v1Seek = await v1SeekPromise
      expect(v1Seek.items[0]?.text).toBe('V1上午正文')

      // 5) Later-started V2 full-day read finishes SECOND -> MUST NOT be rejected by V1 seek's commit!
      releaseV2Day.resolve({ recordings: [], next_cursor: '' })
      const v2Day = await v2DayPromise
      expect(v2Day.items[0]?.text).toBe('V2上午正文')

      const cachedFinal = await service.readCachedRecordingDay(date, window, 120)
      expect(cachedFinal?.day?.transcript.viewRef).toBe(v2Day.viewRef)
      expect(cachedFinal?.day?.transcript.items[0]?.text).toBe('V2上午正文')

      // 6) Subsequent seek uses V2 (never resurrects stale V1!).
      const postSeek = await service.recordingTranscriptSeek({
        dateStamp: date, targetAtMillis: morningStart + 1_000, window,
      })
      expect(postSeek.viewRef).toBe(v2Day.viewRef)
      expect(postSeek.items[0]?.text).toBe('V2上午正文')
    } finally {
      service.dispose()
    }
  })

  it('blocks post-restart/cold-cache stale writeDayOverview and page-2 writeDayItemsWindow after invalidateAccount or invalidateDay (R19-F1)', async () => {
    const dir = tempDir()
    const window = recordingZonedWindow('2026-11-18', 'Asia/Shanghai')
    const date = new Date(2026, 10, 18).getTime()
    const dayKey = recordingDayCacheKey(date, window)
    const morningStart = window.dateStamp + 9 * 3600_000
    const afternoonStart = window.dateStamp + 14 * 3600_000

    // 1) Simulate persisted disk cache before app restart.
    const preRestartStore = new RecordingCacheStore(dir)
    const sampleItem = {
      itemId: 'item-p1',
      itemRef: 'ref-p1',
      transcriptSource: 'system' as const,
      sessionKey: 'sk-1',
      startAtMillis: morningStart,
      endAtMillis: morningStart + 10_000,
      speakerNumber: 1,
      speakerKey: 'spk-1',
      speakerColorIndex: 0,
      speakerLabel: '我',
      canBindSpeaker: true,
      isSelf: true,
      isBackground: false,
      playable: true,
      text: '已删除前第一页',
      textStartOffset: 0,
      textEndOffset: 7,
      textTotalLength: 7,
    }
    const page2Item = {
      ...sampleItem,
      itemId: 'item-p2',
      itemRef: 'ref-p2',
      startAtMillis: afternoonStart,
      endAtMillis: afternoonStart + 10_000,
      text: '已删除前第二页',
    }
    preRestartStore.writeDayPart('test', 42, dayKey, date, {
      dateStamp: date,
      totalDurationMillis: 20_000,
      transcript: {
        dateStamp: date,
        transcriptSource: 'system',
        viewRef: 'view-v1',
        nextCursor: 'cursor-p2',
        state: 'ready',
        items: [sampleItem],
        message: '',
        totalDurationMillis: 20_000,
        processingCount: 0,
        window,
      },
    })
    preRestartStore.dispose()

    // 2) App restarts -> brand-new RecordingCacheStore with empty in-memory generation maps!
    const restartedStore = new RecordingCacheStore(dir)
    try {
      const hydrated = restartedStore.readDay('test', 42, dayKey, 120)
      expect(hydrated?.day?.transcript.viewRef).toBe('view-v1')

      // In-flight overview & page-2 continuation both capture expectedGeneration=0 before invalidation.
      const capturedGen = restartedStore.getDayGeneration('test', 42, dayKey)
      expect(capturedGen).toBe(0)

      // User deletes recording -> invalidateAccount runs on empty dayGenerations map!
      restartedStore.invalidateAccount('test', 42)
      expect(restartedStore.getDayGeneration('test', 42, dayKey)).toBeGreaterThan(capturedGen)

      // Late stale overview and page-2 continuation return -> MUST NOT resurrect deleted rows in SQLite!
      restartedStore.writeDayOverview('test', 42, dayKey, date, 'view-v1', {
        viewRef: 'view-v1',
        items: [{ ...sampleItem, textPreview: sampleItem.text, textCount: sampleItem.text.length }],
      }, 'raw-snap-1', 'hash-1', { expectedGeneration: capturedGen })
      restartedStore.writeDayItemsWindow('test', 42, dayKey, date, 'view-v1', [page2Item], {
        extendPrefix: { fromCursor: 'cursor-p2', nextCursor: '' },
        expectedGeneration: capturedGen,
      })
      expect(restartedStore.readDay('test', 42, dayKey, 120)).toBeNull()

      // Also verify cold-cache invalidateDay blocks an in-flight overview read for an unseen dayKey!
      const coldWindow = recordingZonedWindow('2026-11-19', 'Asia/Shanghai')
      const coldDate = new Date(2026, 10, 19).getTime()
      const coldDayKey = recordingDayCacheKey(coldDate, coldWindow)
      const coldGen = restartedStore.getDayGeneration('test', 42, coldDayKey)
      restartedStore.invalidateDay('test', 42, coldDate)
      expect(restartedStore.getDayGeneration('test', 42, coldDayKey)).toBeGreaterThan(coldGen)
      restartedStore.writeDayOverview('test', 42, coldDayKey, coldDate, 'view-cold-v1', {
        viewRef: 'view-cold-v1',
        items: [{ ...sampleItem, textPreview: sampleItem.text, textCount: sampleItem.text.length }],
      }, 'raw-cold', 'hash-cold', { expectedGeneration: coldGen })
      expect(restartedStore.readDay('test', 42, coldDayKey, 120)).toBeNull()
    } finally {
      restartedStore.dispose()
    }
  })

  it('prevents an earlier page-0 read with the same viewRef from rolling back formal speakers or completed status written by a later request (R19-F2)', async () => {
    const dir = tempDir()
    const window = recordingZonedWindow('2026-11-18', 'Asia/Shanghai')
    const date = new Date(2026, 10, 18).getTime()
    const morningStart = window.dateStamp + 9 * 3600_000
    const p1Entered = Promise.withResolvers<void>()
    const releaseP1 = Promise.withResolvers<unknown>()
    let formalResolved = false
    let holdP1 = true

    const post = vi.fn(async (path: string, body: Record<string, unknown>) => {
      if (path === '/api/v1/audio/transcripts/current/query') {
        const isFormal = formalResolved
        return {
          // Same snapshot_id (same viewRef!) while speaker resolves provisional -> formal!
          snapshot_id: 'current:r19f2-same-snap',
          identity_hash: isFormal ? 'id-formal' : 'id-provisional',
          items: [{
            id: 'row-r19f2-0',
            session_id: recordingId,
            child_id: childId,
            asr_item_index: 0,
            transcript_source: 'primary' as const,
            start_at: morningStart,
            end_at: morningStart + 15_000,
            speaker: { number: 1, name: isFormal ? '张三' : '说话人 1' },
            speaker_identity: isFormal
              ? { reference: 'speaker:1111111111111111', kind: 'named' as const, label: '张三' }
              : { reference: '', kind: 'unknown' as const, label: '说话人 1', provisional: true },
            memory_owner_user_id: 42,
            playable: true,
            is_background: false,
            active_ranges: [{ start_at: morningStart, end_at: morningStart + 15_000 }],
            active_ranges_complete: true,
            text: '同一快照文本',
          }],
          ...(body.around_at !== undefined ? { focus_id: 'row-r19f2-0' } : {}),
          prev_cursor: '',
          next_cursor: '',
          total_items: 1,
        }
      }
      if (path === '/api/v1/audio/recordings/query') {
        if (holdP1) {
          holdP1 = false
          p1Entered.resolve()
          return await releaseP1.promise
        }
        return { recordings: [], next_cursor: '' }
      }
      if (path === '/api/v1/audio/recordings/transcript/metadata') return { recordings: [] }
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
      // 1) Cold cache: P1 (seq=1) reads V1 with provisional speaker and pauses in enrichment.
      const p1Promise = service.recordingTranscriptPage(date, { window })
      await p1Entered.promise

      // 2) Speaker resolves to formal "张三" under the SAME viewRef; S2 (seq=2) seeks and commits first!
      formalResolved = true
      const s2 = await service.recordingTranscriptSeek({
        dateStamp: date, targetAtMillis: morningStart + 1_000, window,
      })
      expect(s2.items[0]?.speakerLabel).toBe('张三')
      expect(s2.items[0]?.speakerProvisional).toBeFalsy()

      // 3) Late P1 (seq=1) finishes -> MUST NOT bypass requestSeq < committedSeq via sameExistingSnapshot!
      releaseP1.resolve({ recordings: [], next_cursor: '' })
      await p1Promise

      const seekAfter = await service.recordingTranscriptSeek({
        dateStamp: date, targetAtMillis: morningStart + 1_000, window,
      })
      expect(seekAfter.fromCache).toBe(true)
      expect(seekAfter.items[0]?.speakerLabel).toBe('张三')
      expect(seekAfter.items[0]?.speakerProvisional).toBeFalsy()

      // 4) Also verify same-viewRef + same-presentationRef processingCount progression cannot roll back!
      const store = new RecordingCacheStore(tempDir())
      try {
        const dk = recordingDayCacheKey(date, window)
        const req1 = store.beginDayPartRead('test', 42, dk)
        const req2 = store.beginDayPartRead('test', 42, dk)
        store.writeDayPart('test', 42, dk, date, {
          dateStamp: date,
          totalDurationMillis: 15_000,
          transcript: {
            dateStamp: date, transcriptSource: 'system', viewRef: 'same-v', presentationRef: 'same-p',
            nextCursor: '', state: 'ready', items: [], message: '', totalDurationMillis: 15_000, processingCount: 0, window,
          },
        }, { requestSeq: req2 })
        store.writeDayPart('test', 42, dk, date, {
          dateStamp: date,
          totalDurationMillis: 15_000,
          transcript: {
            dateStamp: date, transcriptSource: 'system', viewRef: 'same-v', presentationRef: 'same-p',
            nextCursor: '', state: 'processing', items: [], message: '', totalDurationMillis: 15_000, processingCount: 1, window,
          },
        }, { requestSeq: req1 })
        const finalDay = store.readDay('test', 42, dk, 120)
        expect(finalDay?.day?.transcript.processingCount).toBe(0)
        expect(finalDay?.day?.transcript.state).toBe('ready')
      } finally {
        store.dispose()
      }
    } finally {
      service.dispose()
    }
  })

  it('evicts oldest snapshots globally across accounts/environments and slices seek/page in SQL without parsing unrelated rows (B12)', () => {
    const dir = tempDir()
    const base = new Date(2026, 10, 18).getTime()
    const store = new RecordingCacheStore(dir, {
      maxDaysPerAccount: 60,
      maxBytesPerAccount: 50 * 1024,
      maxDayBytes: 30 * 1024,
      maxCalendarMonthsPerAccount: 24,
      maxTotalBytes: 8 * 1024,
    })
    try {
      const makeDay = (label: string, size: number) => ({
        dateStamp: base,
        totalDurationMillis: 60_000,
        transcript: {
          dateStamp: base, transcriptSource: 'system' as const, viewRef: `v-${label}`, nextCursor: '',
          state: 'ready' as const, message: '', totalDurationMillis: 60_000, processingCount: 0,
          items: [makeItem(0, base, `${label}:${'x'.repeat(size)}`)],
        },
      })
      // Account 1 writes ~3.5KB, Account 2 (test) writes ~3.5KB, Account 3 (prod) writes ~3.5KB -> total > 8KB global budget.
      store.writeDayPart('prod', 1, 'local:1', base, makeDay('a1', 3_000))
      store.writeDayPart('test', 2, 'local:2', base, makeDay('a2', 3_000))
      store.writeDayPart('prod', 3, 'local:3', base, makeDay('a3', 3_000))
      expect(store.readDay('prod', 1, 'local:1', 10)).toBeNull()
      expect(store.readDay('prod', 3, 'local:3', 10)).not.toBeNull()
    } finally {
      store.dispose()
    }

    // Verify seekDayItems and pageDayItems only JSON.parse the returned SQL LIMIT/OFFSET window.
    const seekDir = tempDir()
    const seekStore = new RecordingCacheStore(seekDir)
    try {
      const items = Array.from({ length: 50 }, (_, i) => makeItem(i, base, `句-${i}`))
      seekStore.writeDayPart('prod', 7, 'local:7', base, {
        dateStamp: base,
        totalDurationMillis: 3_000_000,
        transcript: {
          dateStamp: base, transcriptSource: 'system', viewRef: 'v-sql', nextCursor: '',
          state: 'ready', message: '', totalDurationMillis: 3_000_000, processingCount: 0, items,
        },
      }, { itemsComplete: true })
      const rawDb = new DatabaseSync(join(seekDir, 'recordings', 'recording-cache-v1.sqlite3'))
      // Corrupt item-0 JSON outside the sought window [22..27] to prove SQL LIMIT/OFFSET never parses it!
      rawDb.prepare("UPDATE recording_day_items SET item_json='{not-json' WHERE item_id='item-0'").run()
      rawDb.close()
      const seekRes = seekStore.seekDayItems('prod', 7, 'local:7', items[25]!.startAtMillis + 100, 3, 6)
      expect(seekRes?.focusItemId).toBe('item-25')
      expect(seekRes?.items.map(i => i.itemId)).toEqual(['item-22', 'item-23', 'item-24', 'item-25', 'item-26', 'item-27'])
      const pageRes = seekStore.pageDayItems('prod', 7, 'local:7', 'v-sql', 22, 4, false)
      expect(pageRes?.items.map(i => i.itemId)).toEqual(['item-22', 'item-23', 'item-24', 'item-25'])
    } finally {
      seekStore.dispose()
    }

    // Verify overlapping non-monotonic endAtMillis items locate the exact focus item (R1-002).
    const overlapDir = tempDir()
    const overlapStore = new RecordingCacheStore(overlapDir)
    try {
      const overlapItems: ArkmeRecordingWorkbenchItem[] = [
        { ...makeItem(0, base, 'long-0'), startAtMillis: base + 0, endAtMillis: base + 50_000 },
        { ...makeItem(1, base, 'short-1'), startAtMillis: base + 10_000, endAtMillis: base + 15_000 },
        { ...makeItem(2, base, 'mid-2'), startAtMillis: base + 20_000, endAtMillis: base + 25_000 },
        { ...makeItem(3, base, 'tail-3'), startAtMillis: base + 30_000, endAtMillis: base + 35_000 },
      ]
      overlapStore.writeDayPart('prod', 9, 'local:9', base, {
        dateStamp: base,
        totalDurationMillis: 60_000,
        transcript: {
          dateStamp: base, transcriptSource: 'system', viewRef: 'v-ov', nextCursor: '',
          state: 'ready', message: '', totalDurationMillis: 60_000, processingCount: 0, items: overlapItems,
        },
      }, { itemsComplete: true })
      // At base + 16_000, item-0 still has endAtMillis (50_000) > 16_000 even though item-1 already ended at 15_000!
      const ov = overlapStore.seekDayItems('prod', 9, 'local:9', base + 16_000, 0, 2)
      expect(ov?.focusItemId).toBe('item-0')
      expect(ov?.startOffset).toBe(0)
      expect(ov?.items.map(i => i.itemId)).toEqual(['item-0', 'item-1'])
      // Past all ends falls back to the last item.
      const tail = overlapStore.seekDayItems('prod', 9, 'local:9', base + 99_000, 1, 2)
      expect(tail?.focusItemId).toBe('item-3')
    } finally {
      overlapStore.dispose()
    }

    // Verify readDay does not truncate a contiguous prefix over 2000 items (R1-003).
    const bigDir = tempDir()
    const bigStore = new RecordingCacheStore(bigDir)
    try {
      const many = Array.from({ length: 2050 }, (_, i) => makeItem(i, base, `s${i}`))
      bigStore.writeDayPart('prod', 10, 'local:10', base, {
        dateStamp: base,
        totalDurationMillis: 200_000_000,
        transcript: {
          dateStamp: base, transcriptSource: 'system', viewRef: 'v-big', nextCursor: 'next-p',
          state: 'ready', message: '', totalDurationMillis: 200_000_000, processingCount: 0, items: many,
        },
      })
      const hydrated = bigStore.readDay('prod', 10, 'local:10', 120)
      expect(hydrated?.day?.transcript.items).toHaveLength(2050)
      expect(hydrated?.day?.transcript.nextCursor).toBe('next-p')
    } finally {
      bigStore.dispose()
    }

    // Verify opening a legacy database already at max_page_count does not disable cache when creating optional index (R1-008/R1-015).
    const fullDir = tempDir()
    const initStore = new RecordingCacheStore(fullDir, {
      maxDaysPerAccount: 60, maxBytesPerAccount: 50_000, maxDayBytes: 30_000, maxCalendarMonthsPerAccount: 24, maxTotalBytes: 4_000,
    })
    initStore.writeDayPart('prod', 1, 'local:old-1', base, {
      dateStamp: base, totalDurationMillis: 60_000,
      transcript: {
        dateStamp: base, transcriptSource: 'system', viewRef: 'v1', nextCursor: '',
        state: 'ready', message: '', totalDurationMillis: 60_000, processingCount: 0,
        items: [makeItem(0, base, 'old-1-' + 'z'.repeat(2_000))],
      },
    })
    initStore.dispose()
    const legacyDb = new DatabaseSync(join(fullDir, 'recordings', 'recording-cache-v1.sqlite3'))
    legacyDb.exec('DROP INDEX IF EXISTS idx_rec_day_snap_global_lru;')
    const pages = (legacyDb.prepare('PRAGMA page_count').get() as { page_count: number }).page_count
    legacyDb.exec(`PRAGMA max_page_count = ${String(pages)};`)
    legacyDb.close()
    const reopened = new RecordingCacheStore(fullDir, {
      maxDaysPerAccount: 60, maxBytesPerAccount: 50_000, maxDayBytes: 30_000, maxCalendarMonthsPerAccount: 24, maxTotalBytes: 4_000,
    })
    try {
      expect(reopened.readDay('prod', 1, 'local:old-1', 10)?.day?.transcript.items[0]?.itemId).toBe('item-0')
    } finally {
      reopened.dispose()
    }
  })
})
