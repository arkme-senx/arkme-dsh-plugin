import { describe, expect, it, vi } from 'vitest'
import { RecordingService, type RecordingServiceDependencies } from '../src/services/recording-service.js'
import { ArkmePluginError, type ServiceRuntime } from '../src/services/service.js'
import { recordingOwnerResponse, recordingId, childId, recordingRevision, speakerReference, emptyCoverage } from './fixtures/recording-owner.js'
import { recordingZonedWindow } from '../src/recording-time.js'
import { createArkmeSdk } from '../src/sdk/index.js'
import { dispatchArkmeHostOperation } from '../src/host-api.js'
import { recordingTranscriptVersionsTool } from '../src/tools/business/recordings/transcript-versions.js'
import { readRecordingDayOverview } from '../src/client/recordings/recording-day-overview.js'
import type { ArkmeService } from '../src/arkme-service.js'
import type { RetainedTranscriptItem, RetainedTranscriptOverviewItem } from '../src/services/recording-transcript-versions.js'

const date = new Date(2026, 10, 18).getTime()
const window = recordingZonedWindow('2026-11-18', 'Asia/Shanghai')
const startAt = window.dateStamp + 3000
const lostId = '134567890123456789012345'
const sourceChild = '123456789012345678901237'
const snapshotId = 'snapshot:owner:0820'
const privateViewVersion = 'd'.repeat(64)
const historicalId = 'snapshot:owner:0715'
const currentPath = '/api/v1/audio/transcripts/current/query'
const queryPath = '/api/v1/audio/transcript-versions/query'
const listPath = '/api/v1/audio/transcript-versions/list'

function row(id: string, text: string, extra: Partial<RetainedTranscriptItem> = {}): RetainedTranscriptItem {
  const value: RetainedTranscriptItem = {
    id, text, session_id: lostId, child_id: sourceChild, asr_item_index: 4, transcript_source: 'primary',
    start_at: startAt, end_at: startAt + 1000, speaker: { number: 1, name: '留存说话人' }, playable: false, active_ranges_complete: true, ...extra,
  }
  return { ...value, active_ranges: [{ start_at: value.start_at, end_at: value.end_at }] }
}
function setup() {
  let viewer = 42
  let renamed = '最新说话人'
  let nextSnapshotId = snapshotId
  let nextHistoryId = historicalId
  let routeFailure: ArkmePluginError | undefined
  let matches = true
  const live = row('live-retained-id', '新转写', { session_id: recordingId, child_id: childId, asr_item_index: 7, playable: true })
  const missing = row('deleted-retained-id', '音频删除后保留', { start_at: startAt + 2000, end_at: startAt + 3000 })
  const historical = row('old-retained-id', '覆盖前转写')
  const issueRecordingPlaybackMediaRef = vi.fn(async () => 'opaque-media-ref')
  const post = vi.fn(async (path: string, body: Record<string, unknown>) => {
    if (path === listPath) return { versions: [{ id: historicalId, created_at: startAt + 6000 }], next_cursor: '' }
    if (path === queryPath || path === currentPath) {
      if (routeFailure) throw routeFailure
      if (body.version_id) return { snapshot_id: nextHistoryId, items: [historical], next_cursor: '' }
      return body.cursor ? { snapshot_id: nextSnapshotId, items: [missing], next_cursor: '' }
        : { snapshot_id: snapshotId, items: [live], next_cursor: 'private-owner-next' }
    }
    if (path === '/api/v1/summary/create') return { flag: 1, summary_id: 'created' }
    if (path === '/api/v1/summary/list-timeline-by-range') return { audio_summary_ls: [] }
    const owner = recordingOwnerResponse(path, body, [{
      startAt, duration: 30_000,
      items: [{ text: matches ? live.text : '已覆盖旧转写不应重新出现', start: 0, end: 1000, ordinal: 7, privateViewVersion, speaker: { label: renamed } }],
    }])
    if (owner) return owner
    throw new Error(`unexpected test route ${path}`)
  })
  const service = new RecordingService({
    subscribeAccountScope: () => () => {}, config: { environment: 'test', maxTextLength: 20_000 },
    requireSession: async () => ({ userId: viewer, accessToken: 'secret-access', refreshToken: 'secret-refresh' }),
    authenticatedAudioPost: post, stateStore: { uniqueCode: async () => 'ref-test-key' },
  } as unknown as ServiceRuntime, { media: { issueRecordingPlaybackMediaRef } } as RecordingServiceDependencies)
  return { service, post, live, historical, issueRecordingPlaybackMediaRef, changeAccount: () => { viewer = 43 },
    changeSnapshot: () => { nextSnapshotId = 'snapshot:unexpected' }, changeHistory: () => { nextHistoryId = snapshotId }, rename: () => { renamed = '更正后的说话人' },
    fail: (error: ArkmePluginError) => { routeFailure = error }, replaceLive: () => { matches = false } }
}

describe('retained transcript Host projection', () => {
  it('uses a civil window, pins pagination, preserves deleted text and live editing, and seals all owner ids', async () => {
    const fixture = setup()
    const a = await fixture.service.recordingTranscriptPage(date, { window })
    expect(a.items[0]).toMatchObject({ text: '新转写', speakerLabel: '最新说话人', privateViewVersion, itemRef: expect.stringMatching(/^arkme-recording-item-v1\./), playable: true })
    const b = await fixture.service.recordingTranscriptPage(date, { window, cursor: a.nextCursor })
    expect(b.viewRef).toBe(a.viewRef)
    expect(b.items[0]).toMatchObject({ text: '音频删除后保留', itemRef: '', playable: false })
    expect(b.items[0]?.retainedPlaybackRef).toBeUndefined()
    expect(b.dailyMetrics).toMatchObject({ textCount: 7, archiveState: 'unavailable' })
    expect(JSON.stringify([a, b])).not.toMatch(/private-owner-next|snapshot:owner|123456789012345678901237|secret-access|secret-refresh/)
    expect(fixture.post.mock.calls.filter(([path]) => path === currentPath).map(([, body]) => body)).toEqual([
      { start_at: window.dateStamp, end_at: window.endStamp, tz_offset: 28_800_000, transcript_source: 'primary', limit: 100 },
      { start_at: window.dateStamp, end_at: window.endStamp, tz_offset: 28_800_000, transcript_source: 'primary', limit: 100, cursor: 'private-owner-next' },
    ])
    fixture.rename()
    const renamed = await fixture.service.recordingTranscriptPage(date, { window })
    expect(renamed.items[0]?.speakerLabel).toBe('更正后的说话人')
    expect(renamed.viewRef).toBe(a.viewRef)
    expect(renamed.presentationRef).not.toBe(a.presentationRef)
    fixture.changeSnapshot()
    await expect(fixture.service.recordingTranscriptPage(date, { window, cursor: a.nextCursor })).rejects.toMatchObject({ code: 'recording-view-changed' })
    fixture.changeAccount()
    await expect(fixture.service.recordingTranscriptPage(date, { window, cursor: a.nextCursor })).rejects.toMatchObject({ httpStatus: 403 })
  })

  it('only accepts issued version references for their original account and day and returns read-only historical rows', async () => {
    const { service, post, changeHistory } = setup()
    const versions = await service.recordingTranscriptVersions(date, { window })
    expect(versions.supported).toBe(true)
    expect(post.mock.calls[0]?.[1]).toMatchObject({ start_at: window.dateStamp, end_at: window.endStamp, tz_offset: 28_800_000, transcript_source: 'primary' })
    const versionRef = versions.versions[0]!.versionRef
    expect(versionRef).not.toContain(historicalId)
    const history = await service.recordingTranscriptPage(date, { window, versionRef })
    expect(history.items[0]).toMatchObject({ text: '覆盖前转写', itemRef: '', canBindSpeaker: false, playable: false })
    expect(history.versionRef).toBe(versionRef)
    expect(history.items[0]?.privateViewVersion).toBeUndefined()
    expect(post.mock.calls.map(([path]) => path)).toEqual([listPath, queryPath])
    changeHistory()
    await expect(service.recordingTranscriptPage(date, { window, versionRef })).rejects.toMatchObject({ code: 'recording-view-changed' })
    await expect(service.recordingTranscriptPage(date, { versionRef, window: recordingZonedWindow('2026-11-19', 'Asia/Shanghai') })).rejects.toMatchObject({ code: 'recording-cursor-invalid' })
  })

  it('represents a partially overwritten body once and disables whole-clip playback and editing', async () => {
    const fixture = setup()
    fixture.live.active_ranges = [
      { start_at: startAt, end_at: startAt + 250 },
      { start_at: startAt + 750, end_at: startAt + 1000 },
    ]
    const current = await fixture.service.recordingTranscriptPage(date, { window })
    expect(current.items).toHaveLength(1)
    expect(current.items[0]).toMatchObject({
      text: fixture.live.text, playable: false, itemRef: '', canBindSpeaker: false,
      activeRanges: [
        { startAtMillis: startAt, endAtMillis: startAt + 250 },
        { startAtMillis: startAt + 750, endAtMillis: startAt + 1000 },
      ],
    })
    expect(current.items[0]?.retainedPlaybackRef).toBeUndefined()
    expect(fixture.post.mock.calls.map(([path]) => path)).toEqual([currentPath])
    fixture.live.active_ranges_complete = false
    expect((await fixture.service.recordingTranscriptPage(date, { window })).items[0]).toMatchObject({ activeRangesComplete: false, playable: false })
    fixture.live.active_ranges[1]!.start_at = startAt + 100
    await expect(fixture.service.recordingTranscriptPage(date, { window })).rejects.toMatchObject({ code: 'recording-transcript-history-invalid' })
  })

  it('checks a long historical clip through all owner text pages before issuing playback', async () => {
    const fixture = setup()
    const text = '长句🙂'.repeat(9_000)
    fixture.live.text = text
    Object.assign(fixture.historical, { ...fixture.live, id: fixture.historical.id })
    const versionRef = (await fixture.service.recordingTranscriptVersions(date, { window })).versions[0]!.versionRef
    const history = await fixture.service.recordingTranscriptPage(date, { window, versionRef })
    const ref = history.items[0]!.retainedPlaybackRef!
    expect(ref).toMatch(/^arkme-recording-retained-playback-v1\./)
    await expect(fixture.service.recordingPlayback(ref)).resolves.toMatchObject({ playbackRef: 'opaque-media-ref', endOffsetMillis: 1000 })
    expect(fixture.post.mock.calls.some(([path, body]) => path.endsWith('/recordings/transcript/query') && typeof body.page_cursor === 'string')).toBe(true)
    fixture.replaceLive()
    await expect(fixture.service.recordingPlayback(ref)).rejects.toMatchObject({ code: 'recording-playback-unavailable' })
    expect(fixture.issueRecordingPlaybackMediaRef).toHaveBeenCalledOnce()
  })

  it('does not return overwritten legacy rows and generates both projections from all current retained pages', async () => {
    const fixture = setup()
    fixture.replaceLive()
    for (const kind of ['summary', 'timeline'] as const) {
      await fixture.service.generateRecordingProjection(date, kind, '', undefined, window)
    }
    const generated = fixture.post.mock.calls.filter(([path]) => path === '/api/v1/summary/create').map(([, body]) => String(body.transcripts))
    expect(generated).toHaveLength(2)
    for (const text of generated) {
      expect(text).toContain('新转写')
      expect(text).toContain('音频删除后保留')
      expect(text).toContain('无法验证是否为我本人发言')
      expect(text).not.toContain('其中，没有发现我自己说的话')
      expect(text).not.toMatch(/已覆盖旧转写|覆盖前转写/)
    }
  })

  it('keeps current pages and summary/timeline available when history storage is unavailable', async () => {
    const fixture = setup()
    const original = fixture.post.getMockImplementation()!
    const historyError = new ArkmePluginError('history-unavailable', '历史暂不可用', true, 503)
    fixture.post.mockImplementation(async (path, body) => {
      if (path === listPath || path === queryPath) throw historyError
      return original(path, body)
    })
    await expect(fixture.service.recordingTranscriptVersions(date, { window })).rejects.toBe(historyError)
    fixture.post.mockClear()
    const current = await fixture.service.recordingTranscriptPage(date, { window })
    expect(current.items[0]?.text).toBe('新转写')
    for (const kind of ['summary', 'timeline'] as const) {
      await fixture.service.generateRecordingProjection(date, kind, '', undefined, window)
    }
    expect(fixture.post.mock.calls.filter(([path]) => path === currentPath)).toHaveLength(5)
    expect(fixture.post.mock.calls.some(([path]) => path === queryPath || path === listPath)).toBe(false)
  })

  it('falls back only for a missing endpoint and surfaces errors from an available owner', async () => {
    const fixture = setup()
    fixture.fail(new ArkmePluginError('arkme-http-error', 'missing route', false, 502, { upstreamStatus: 404 }))
    expect((await fixture.service.recordingTranscriptPage(date, { window })).retainedSnapshot).toBeUndefined()
    for (const error of [
      new ArkmePluginError('arkme-code-404', 'account source missing', false, 404, { upstreamStatus: 404 }),
      new ArkmePluginError('auth-http-403', 'permission', false, 403),
      new ArkmePluginError('arkme-network-error', 'network', true, 502),
    ]) {
      fixture.fail(error)
      await expect(fixture.service.recordingTranscriptPage(date, { window })).rejects.toBe(error)
    }
  })

  it('preserves server is_background and memory_owner_user_id on deleted/fallback rows, updates presentationRef, tags generation projection, supports legacy servers, and rejects malformed fields', async () => {
    const bgDeleted = row('bg-deleted', '背景播客', { playable: false, is_background: true, memory_owner_user_id: 42 })
    const nonSelf = row('other-owner', '他人导入录音', {
      start_at: startAt + 2000, end_at: startAt + 3000, playable: false, is_background: false, memory_owner_user_id: 0,
    })
    let currentRows: RetainedTranscriptItem[] = [bgDeleted, nonSelf]
    const post = vi.fn(async (path: string) => {
      if (path === currentPath) return { snapshot_id: snapshotId, items: currentRows, next_cursor: '' }
      if (path === '/api/v1/summary/create') return { flag: 1, summary_id: 'created' }
      if (path === '/api/v1/summary/list-timeline-by-range') return { audio_summary_ls: [] }
      throw new Error(`unexpected route ${path}`)
    })
    const service = new RecordingService({
      subscribeAccountScope: () => () => {}, config: { environment: 'test', maxTextLength: 20_000 },
      requireSession: async () => ({ userId: 42, accessToken: 'secret-access', refreshToken: 'secret-refresh' }),
      authenticatedAudioPost: post, stateStore: { uniqueCode: async () => 'ref-test-key' },
    } as unknown as ServiceRuntime, { media: { issueRecordingPlaybackMediaRef: vi.fn(async () => 'opaque-media-ref') } } as RecordingServiceDependencies)

    const page = await service.recordingTranscriptPage(date, { window })
    expect(page.items).toHaveLength(2)
    expect(page.items[0]).toMatchObject({ text: '背景播客', isBackground: true, recordingBelongsToViewer: true, playable: false })
    expect(page.items[1]).toMatchObject({ text: '他人导入录音', isBackground: false, recordingBelongsToViewer: false, playable: false })

    // Changing is_background or memory_owner_user_id must invalidate presentationRef even when snapshot_id stays unchanged.
    currentRows = [
      row('bg-deleted', '背景播客', { playable: false, is_background: false, memory_owner_user_id: 42 }),
      nonSelf,
    ]
    const flippedBg = await service.recordingTranscriptPage(date, { window })
    expect(flippedBg.viewRef).toBe(page.viewRef)
    expect(flippedBg.presentationRef).not.toBe(page.presentationRef)

    currentRows = [
      bgDeleted,
      row('other-owner', '他人导入录音', {
        start_at: startAt + 2000, end_at: startAt + 3000, playable: false, is_background: false, memory_owner_user_id: 42,
      }),
    ]
    const flippedOwner = await service.recordingTranscriptPage(date, { window })
    expect(flippedOwner.viewRef).toBe(page.viewRef)
    expect(flippedOwner.presentationRef).not.toBe(page.presentationRef)

    // Fallback background items must carry the (背景音) prefix in summary/timeline generation projection.
    currentRows = [bgDeleted, nonSelf]
    await service.generateRecordingProjection(date, 'summary', '', undefined, window)
    const summaryCall = post.mock.calls.find(([path]) => path === '/api/v1/summary/create')
    expect(String(summaryCall?.[1]?.transcripts)).toContain('(背景音)背景播客')
    expect(String(summaryCall?.[1]?.transcripts)).not.toContain('(背景音)他人导入录音')

    // Legacy servers omitting is_background and memory_owner_user_id remain compatible with recordingBelongsToViewer=undefined.
    currentRows = [row('legacy-row', '旧服务端留存')]
    const legacyPage = await service.recordingTranscriptPage(date, { window })
    expect(legacyPage.items[0]?.isBackground).toBe(false)
    expect(legacyPage.items[0]?.recordingBelongsToViewer).toBeUndefined()

    currentRows = [row('bad-bg', '坏字段', { is_background: 'yes' as never })]
    await expect(service.recordingTranscriptPage(date, { window })).rejects.toMatchObject({ code: 'recording-transcript-history-invalid' })
    currentRows = [row('bad-owner', '坏归属', { memory_owner_user_id: -1 })]
    await expect(service.recordingTranscriptPage(date, { window })).rejects.toMatchObject({ code: 'recording-transcript-history-invalid' })
  })

  it('follows owner dayPage continuation across pages, stitches cross-page fragments, and caps pagination at maxPages', async () => {
    // 1) Dense >100-item window: row #104 on page 2 still enriches cleanly.
    const total = 105
    const ownerItems = Array.from({ length: total }, (_, i) => ({
      text: `第 ${i} 句`, start: i * 1_000, end: i * 1_000 + 500, ordinal: i,
      background: i === 104,
      speaker: { label: `说话人 ${i % 2}` },
    }))
    const currentRows = [ownerItems[0]!, ...ownerItems.slice(100)].map((it) => row(`live-${it.ordinal}`, it.text, {
      session_id: recordingId, child_id: childId, asr_item_index: it.ordinal,
      start_at: startAt + it.start, end_at: startAt + it.end, playable: true,
    }))
    const makeService = (post: ReturnType<typeof vi.fn>) => new RecordingService({
      subscribeAccountScope: () => () => {}, config: { environment: 'test', maxTextLength: 20_000 },
      requireSession: async () => ({ userId: 42, accessToken: 'secret-access', refreshToken: 'secret-refresh' }),
      authenticatedAudioPost: post, stateStore: { uniqueCode: async () => 'ref-test-key' },
    } as unknown as ServiceRuntime, { media: { issueRecordingPlaybackMediaRef: vi.fn(async () => 'opaque-media-ref') } } as RecordingServiceDependencies)

    const postDense = vi.fn(async (path: string, body: Record<string, unknown>) => {
      if (path === currentPath) return { snapshot_id: snapshotId, items: currentRows, next_cursor: '' }
      const owner = recordingOwnerResponse(path, body, [{ startAt, duration: 200_000, items: ownerItems }])
      if (owner) return owner
      throw new Error(`unexpected route ${path}`)
    })
    const densePage = await makeService(postDense).recordingTranscriptPage(date, { window })
    expect(densePage.items).toHaveLength(6)
    expect(postDense.mock.calls.filter(([path]) => path === '/api/v1/audio/recordings/transcript/query').length).toBeGreaterThanOrEqual(2)
    expect(densePage.items[5]).toMatchObject({
      text: '第 104 句',
      isBackground: true,
      recordingBelongsToViewer: true,
      itemRef: expect.stringMatching(/^arkme-recording-item-v1\./),
    })

    // 2) Cross-page fragmented utterance: item 0 consumes 16,000 chars and item 1 (6,000 chars) splits across page 1 (4,000) & page 2 (2,000).
    const firstLong = '甲'.repeat(16_000)
    const splitLong = '乙'.repeat(6_000)
    const splitOwnerItems = [
      { text: firstLong, start: 0, end: 1_000, ordinal: 0, background: false, speaker: { label: '我' } },
      { text: splitLong, start: 2_000, end: 3_000, ordinal: 1, background: true, speaker: { label: '旁白' } },
    ]
    const splitCurrent = [
      row('split-0', firstLong, { session_id: recordingId, child_id: childId, asr_item_index: 0, start_at: startAt, end_at: startAt + 1_000, playable: true }),
      row('split-1', splitLong, { session_id: recordingId, child_id: childId, asr_item_index: 1, start_at: startAt + 2_000, end_at: startAt + 3_000, playable: true }),
    ]
    const postSplit = vi.fn(async (path: string, body: Record<string, unknown>) => {
      if (path === currentPath) return { snapshot_id: snapshotId, items: splitCurrent, next_cursor: '' }
      const owner = recordingOwnerResponse(path, body, [{ startAt, duration: 20_000, items: splitOwnerItems }])
      if (owner) return owner
      throw new Error(`unexpected route ${path}`)
    })
    const splitService = makeService(postSplit)
    const splitDayPageSpy = vi.spyOn((splitService as unknown as { readOwner: { dayPage: (...args: unknown[]) => unknown } }).readOwner, 'dayPage')
    const splitPage = await splitService.recordingTranscriptPage(date, { window })
    expect(splitDayPageSpy).toHaveBeenCalledTimes(2)
    expect(splitPage.items[1]).toMatchObject({
      text: splitLong,
      isBackground: true,
      recordingBelongsToViewer: true,
      itemRef: expect.stringMatching(/^arkme-recording-item-v1\./),
    })

    // 3) Bounded maxPages=8 exit: when tail item sits on page 9, stop after 8 dayPage calls and degrade gracefully using server fields.
    const hugeOwnerItems = Array.from({ length: 900 }, (_, i) => ({
      text: `长窗第 ${i} 句`, start: i * 1_000, end: i * 1_000 + 500, ordinal: i, background: false, speaker: { label: '我' },
    }))
    const hugeCurrent = [
      row('huge-0', hugeOwnerItems[0]!.text, { session_id: recordingId, child_id: childId, asr_item_index: 0, start_at: startAt, end_at: startAt + 500, playable: true, memory_owner_user_id: 42 }),
      row('huge-850', hugeOwnerItems[850]!.text, { session_id: recordingId, child_id: childId, asr_item_index: 850, start_at: startAt + 850_000, end_at: startAt + 850_500, playable: true, is_background: true, memory_owner_user_id: 42 }),
    ]
    const postCapped = vi.fn(async (path: string, body: Record<string, unknown>) => {
      if (path === currentPath) return { snapshot_id: snapshotId, items: hugeCurrent, next_cursor: '' }
      const owner = recordingOwnerResponse(path, body, [{ startAt, duration: 1_000_000, items: hugeOwnerItems }])
      if (owner) return owner
      throw new Error(`unexpected route ${path}`)
    })
    const cappedService = makeService(postCapped)
    const cappedDayPageSpy = vi.spyOn((cappedService as unknown as { readOwner: { dayPage: (...args: unknown[]) => unknown } }).readOwner, 'dayPage')
    const cappedPage = await cappedService.recordingTranscriptPage(date, { window })
    expect(cappedDayPageSpy).toHaveBeenCalledTimes(8)
    expect(cappedPage.items[0]?.itemRef).toMatch(/^arkme-recording-item-v1\./)
    expect(cappedPage.items[1]).toMatchObject({
      text: hugeOwnerItems[850]!.text,
      itemRef: '',
      isBackground: true,
      recordingBelongsToViewer: true,
      playable: true,
    })
  })

  it('serves retained recordingDayOverview via current/overview + metadata with bit-for-bit parity and falls back on 404', async () => {
    const overviewPath = '/api/v1/audio/transcripts/current/overview'
    const metadataPath = '/api/v1/audio/recordings/transcript/metadata'
    const otherRecordingId = '345678901234567890123456'
    const otherChildId = '456789012345678901234567'
    const formalSpeakerUid = '567890123456789012345678'
    const editRev = 'e'.repeat(64)
    const liveSelfEdit = { s: 0, e: 1000, revision: editRev, source_number: 0, assignment_number: 0, formal_speaker_uid: formalSpeakerUid }
    const liveBgEdit = { s: 2000, e: 3000, revision: 'f'.repeat(64), source_number: 1, assignment_number: 1 }
    const otherEdit = { s: 0, e: 1000, revision: 'c'.repeat(64), source_number: 0, assignment_number: 0 }

    const currentItems: RetainedTranscriptItem[] = [
      row('live-self', '本人正常发言内容', {
        session_id: recordingId, child_id: childId, asr_item_index: 0,
        start_at: startAt, end_at: startAt + 1000, playable: true, is_background: false, memory_owner_user_id: 42,
      }),
      row('live-bg', '背景媒体播客', {
        session_id: recordingId, child_id: childId, asr_item_index: 1,
        start_at: startAt + 2000, end_at: startAt + 3000, playable: true, is_background: true, memory_owner_user_id: 42,
      }),
      row('live-other-owner', '他人导入音频', {
        session_id: otherRecordingId, child_id: otherChildId, asr_item_index: 0,
        start_at: startAt + 4000, end_at: startAt + 5000, playable: true, is_background: false, memory_owner_user_id: 0,
      }),
      row('deleted-owned', '删除后留存正文', {
        start_at: startAt + 6000, end_at: startAt + 7000, playable: false, is_background: false, memory_owner_user_id: 42,
      }),
      {
        ...row('partial-owned', '被部分覆盖的正文', {
          start_at: startAt + 8000, end_at: startAt + 9000, playable: false, is_background: false, memory_owner_user_id: 42,
        }),
        active_ranges: [{ start_at: startAt + 8000, end_at: startAt + 8300 }, { start_at: startAt + 8700, end_at: startAt + 9000 }],
      },
    ]

    const overviewItems: RetainedTranscriptOverviewItem[] = [
      {
        ...currentItems[0]!, text_count: 8, text_total_length: 8, text_preview: '本人正常发言内容',
        speaker_identity: { reference: speakerReference, kind: 'named', label: '我', user_id: 42 },
        speaker_edit: liveSelfEdit,
      },
      {
        ...currentItems[1]!, text_count: 6, text_total_length: 6, text_preview: '背景媒体播客',
        speaker_identity: { reference: 'speaker:1111111111111111', kind: 'anonymous', label: '说话人 1' },
        speaker_edit: liveBgEdit,
      },
      {
        ...currentItems[2]!, text_count: 6, text_total_length: 6, text_preview: '他人导入音频',
        speaker_identity: { reference: 'speaker:2222222222222222', kind: 'anonymous', label: '说话人 0' },
        speaker_edit: otherEdit,
      },
      { ...currentItems[3]!, text_count: 7, text_total_length: 7, text_preview: '删除后留存正文' },
      { ...currentItems[4]!, text_count: 8, text_total_length: 8, text_preview: '被部分覆盖的正文' },
    ]
    for (const item of overviewItems) delete (item as unknown as Record<string, unknown>).text

    const ownerRecordings = [
      {
        id: recordingId, startAt, duration: 10_000, memoryOwnerUserId: 42,
        storage: { bytes: 1024, confirmed_count: 1, pending_count: 0, unknown_count: 0 },
        items: [
          { text: '本人正常发言内容', start: 0, end: 1000, ordinal: 0, background: false, edit: liveSelfEdit, speaker: { reference: speakerReference, kind: 'named', label: '我', user_id: 42 } },
          { text: '背景媒体播客', start: 2000, end: 3000, ordinal: 1, background: true, edit: liveBgEdit, speaker: { reference: 'speaker:1111111111111111', kind: 'anonymous', label: '说话人 1', user_id: 0 } },
        ],
      },
      {
        id: otherRecordingId, startAt: startAt + 4000, duration: 10_000, memoryOwnerUserId: 0,
        storage: { bytes: 512, confirmed_count: 1, pending_count: 0, unknown_count: 0 },
        items: [
          { text: '他人导入音频', start: 0, end: 1000, ordinal: 0, childId: otherChildId, background: false, edit: otherEdit, speaker: { reference: 'speaker:2222222222222222', kind: 'anonymous', label: '说话人 0', user_id: 0 } },
        ],
      },
    ]

    let overviewMode: 'paged' | 'missing' | 'missing-501' | 'code-404' | 'page2-409' | 'stale' | 'bad' = 'paged'
    const post = vi.fn(async (path: string, body: Record<string, unknown>) => {
      if (path === currentPath) {
        return body.cursor === 'p2'
          ? { snapshot_id: snapshotId, items: currentItems.slice(2), next_cursor: '' }
          : { snapshot_id: snapshotId, items: currentItems.slice(0, 2), next_cursor: 'p2' }
      }
      if (path === overviewPath) {
        if (overviewMode === 'missing') throw new ArkmePluginError('arkme-http-error', 'not found', false, 502, { upstreamStatus: 404 })
        if (overviewMode === 'missing-501') throw new ArkmePluginError('arkme-http-error', 'not implemented', false, 502, { upstreamStatus: 501 })
        if (overviewMode === 'code-404') throw new ArkmePluginError('arkme-code-404', 'account source missing', false, 404, { upstreamStatus: 404 })
        if (overviewMode === 'stale') return { snapshot_id: 'snapshot:changed', items: [], next_cursor: '' }
        if (overviewMode === 'bad') return { snapshot_id: snapshotId, items: [{ ...overviewItems[0]!, text_preview: '超'.repeat(81) }], next_cursor: '' }
        if (body.cursor === 'ov-p2') {
          if (overviewMode === 'page2-409') throw new ArkmePluginError('arkme-code-409', '转写已更新，请重新读取。（服务错误码 409）', false, 409, { upstreamStatus: 409 })
          return { snapshot_id: snapshotId, items: overviewItems.slice(3), next_cursor: '' }
        }
        return { snapshot_id: snapshotId, items: overviewItems.slice(0, 3), next_cursor: 'ov-p2' }
      }
      if (path === metadataPath) {
        const uids = body.recording_uids as string[]
        return {
          items: uids.map(uid => {
            const rec = ownerRecordings.find(r => r.id === uid)!
            return {
              status: 'available', recording_uid: uid, start_at: rec.startAt, revision: recordingRevision,
              storage: rec.storage, coverage: { ...emptyCoverage, ready_count: 1 },
              speakers: [], utterances: [], has_more: false,
            }
          }),
        }
      }
      const owner = recordingOwnerResponse(path, body, ownerRecordings)
      if (owner) return owner
      throw new Error(`unexpected route ${path}`)
    })
    const service = new RecordingService({
      subscribeAccountScope: () => () => {}, config: { environment: 'test', maxTextLength: 20_000 },
      requireSession: async () => ({ userId: 42, accessToken: 'secret-access', refreshToken: 'secret-refresh' }),
      authenticatedAudioPost: post, stateStore: { uniqueCode: async () => 'ref-test-key' },
    } as unknown as ServiceRuntime, { media: { issueRecordingPlaybackMediaRef: vi.fn(async () => 'opaque-media-ref') } } as RecordingServiceDependencies)

    // Load page 1 (which carries sealed nextCursor) and compute legacy paged overview as reference.
    const page1 = await service.recordingTranscriptPage(date, { window })
    expect(page1.nextCursor).not.toBe('')
    const legacyOverview = await readRecordingDayOverview(page1, cursor => service.recordingTranscriptPage(date, { window, cursor }), new AbortController().signal)

    // Now invoke fast Host recordingDayOverview and assert bit-for-bit field parity + zero /recordings/transcript/query calls.
    post.mockClear()
    const fastOverview = await service.recordingDayOverview(date, page1.viewRef, page1.nextCursor)
    expect(post.mock.calls.filter(([path]) => path === overviewPath)).toHaveLength(2)
    expect(post.mock.calls.filter(([path]) => path === metadataPath)).toHaveLength(1)
    expect(post.mock.calls.filter(([path]) => path === '/api/v1/audio/recordings/transcript/query')).toHaveLength(0)

    const normalize = (items: typeof fastOverview.items) => items.map(({ itemRef, ...rest }) => ({ ...rest, hasItemRef: itemRef !== '' }))
    expect(fastOverview.viewRef).toBe(page1.viewRef)
    expect(normalize(fastOverview.items)).toEqual(normalize(legacyOverview.items))
    expect(fastOverview.metrics?.textCount).toBe(legacyOverview.metrics?.textCount)
    expect(fastOverview.metrics?.speakerTextCounts).toEqual(legacyOverview.metrics?.speakerTextCounts)
    expect(fastOverview.metrics?.archiveBytes).toBe(1536)

    // Verify fastOverview's sealed itemRef passes real openRecordingItemRef / recordingPlayback end-to-end.
    await expect(service.recordingPlayback(fastOverview.items[0]!.itemRef)).resolves.toMatchObject({
      startOffsetMillis: 0, endOffsetMillis: 1000,
    })

    // 404 & 501 fallback on legacy server without /transcripts/current/overview return identical items & metrics,
    // while business JSON 404 (arkme-code-404) surfaces directly without silent fallback.
    overviewMode = 'missing'
    post.mockClear()
    const fallbackOverview = await service.recordingDayOverview(date, page1.viewRef, page1.nextCursor)
    expect(normalize(fallbackOverview.items)).toEqual(normalize(legacyOverview.items))
    expect(fallbackOverview.metrics?.textCount).toBe(legacyOverview.metrics?.textCount)
    expect(fallbackOverview.metrics?.speakerTextCounts).toEqual(legacyOverview.metrics?.speakerTextCounts)

    overviewMode = 'missing-501'
    const fallback501 = await service.recordingDayOverview(date, page1.viewRef, page1.nextCursor)
    expect(normalize(fallback501.items)).toEqual(normalize(legacyOverview.items))

    overviewMode = 'code-404'
    await expect(service.recordingDayOverview(date, page1.viewRef, page1.nextCursor)).rejects.toMatchObject({ code: 'arkme-code-404', httpStatus: 404 })

    // Page-2 HTTP 409 (arkme-code-409) normalizes cleanly to retryable recording-view-changed.
    overviewMode = 'page2-409'
    await expect(service.recordingDayOverview(date, page1.viewRef, page1.nextCursor)).rejects.toMatchObject({ code: 'recording-view-changed', httpStatus: 409, retryable: true })

    // Snapshot mismatch, viewRef mismatch, wrong date, and malformed preview are rejected.
    overviewMode = 'stale'
    await expect(service.recordingDayOverview(date, page1.viewRef, page1.nextCursor)).rejects.toMatchObject({ code: 'recording-view-changed', httpStatus: 409 })
    overviewMode = 'bad'
    await expect(service.recordingDayOverview(date, page1.viewRef, page1.nextCursor)).rejects.toMatchObject({ code: 'recording-transcript-history-invalid', httpStatus: 502 })
    overviewMode = 'paged'
    await expect(service.recordingDayOverview(date, 'wrong-view-ref', page1.nextCursor)).rejects.toMatchObject({ code: 'recording-view-changed', httpStatus: 409 })
    await expect(service.recordingDayOverview(date + 86_400_000, page1.viewRef, page1.nextCursor)).rejects.toMatchObject({ code: 'recording-cursor-invalid', httpStatus: 409 })
  })

  it('batches >20 recordings metadata, falls back on metadata 404/unavailable/503, and supports doubao without explicit window', async () => {
    const overviewPath = '/api/v1/audio/transcripts/current/overview'
    const metadataPath = '/api/v1/audio/recordings/transcript/metadata'
    const transcriptQueryPath = '/api/v1/audio/recordings/transcript/query'
    const editRev = 'e'.repeat(64)
    const ids = Array.from({ length: 25 }, (_, i) => `${String(i + 1).padStart(24, 'a')}`)
    const cids = Array.from({ length: 25 }, (_, i) => `${String(i + 1).padStart(24, 'b')}`)
    const localStart = new Date(date).setHours(0, 0, 0, 0) + 5_000
    const makeCurrent = (i: number): RetainedTranscriptItem => row(`r-${i}`, `录音${i}`, {
      session_id: ids[i]!, child_id: cids[i]!, asr_item_index: 0, transcript_source: 'enhanced',
      start_at: localStart + i * 2_000, end_at: localStart + i * 2_000 + 1_000, playable: true, memory_owner_user_id: 42,
    })
    const makeOverview = (i: number): RetainedTranscriptOverviewItem => ({
      id: `r-${i}`, session_id: ids[i]!, child_id: cids[i]!, asr_item_index: 0, transcript_source: 'enhanced',
      start_at: localStart + i * 2_000, end_at: localStart + i * 2_000 + 1_000,
      speaker: { number: 0, name: '我' },
      speaker_identity: { reference: speakerReference, kind: 'named', label: '我', user_id: 42 },
      speaker_edit: { s: 0, e: 1000, revision: editRev, source_number: 0, assignment_number: 0 },
      playable: true, is_background: false, memory_owner_user_id: 42,
      active_ranges: [{ start_at: localStart + i * 2_000, end_at: localStart + i * 2_000 + 1_000 }],
      active_ranges_complete: true, text_count: 3, text_total_length: 3, text_preview: `录音${i}`,
    })
    const ovItems = ids.map((_, i) => makeOverview(i))

    let metaMode: 'batch' | '404' | 'unavailable-first' | '503' | '401' = 'batch'
    const post = vi.fn(async (path: string, body: Record<string, unknown>) => {
      if (path === currentPath) return { snapshot_id: snapshotId, items: [makeCurrent(0)], next_cursor: 'p2' }
      if (path === overviewPath) return { snapshot_id: snapshotId, items: ovItems, next_cursor: '' }
      if (path === metadataPath) {
        if (metaMode === '404') throw new ArkmePluginError('arkme-http-error', 'missing', false, 502, { upstreamStatus: 404 })
        if (metaMode === '503') throw new ArkmePluginError('arkme-http-error', 'unavailable', true, 503)
        if (metaMode === '401') throw new ArkmePluginError('auth-expired', 'expired', false, 401)
        const uids = body.recording_uids as string[]
        return {
          items: uids.map(uid => (metaMode === 'unavailable-first' && uid === ids[0]
            ? { status: 'unavailable' }
            : {
              status: 'available', recording_uid: uid, start_at: localStart, revision: recordingRevision,
              storage: { bytes: 100, confirmed_count: 1, pending_count: 0, unknown_count: 0 },
              coverage: { ...emptyCoverage, ready_count: 1 }, speakers: [], utterances: [], has_more: false,
            })),
        }
      }
      if (path === transcriptQueryPath) {
        return {
          status: 'available', recording_uid: String(body.recording_uid), start_at: localStart, revision: recordingRevision,
          storage: { bytes: 100, confirmed_count: 1, pending_count: 0, unknown_count: 0 },
          coverage: { ...emptyCoverage, ready_count: 1 }, speakers: [], utterances: [], has_more: false,
        }
      }
      if (path.endsWith('/recordings/query')) return { items: [], has_more: false }
      throw new Error(`unexpected route ${path}`)
    })
    const service = new RecordingService({
      subscribeAccountScope: () => () => {}, config: { environment: 'test', maxTextLength: 20_000 },
      requireSession: async () => ({ userId: 42, accessToken: 'secret-access', refreshToken: 'secret-refresh' }),
      authenticatedAudioPost: post, stateStore: { uniqueCode: async () => 'ref-test-key' },
    } as unknown as ServiceRuntime, { media: { issueRecordingPlaybackMediaRef: vi.fn(async () => 'opaque-media-ref') } } as RecordingServiceDependencies)

    const page1 = await service.recordingTranscriptPage(date, { source: 'doubao' })
    expect(page1.nextCursor).not.toBe('')

    // 1) 25 recordings split into 2 metadata batches (20 + 5) and all 25 receive valid itemRef.
    post.mockClear()
    const batched = await service.recordingDayOverview(date, page1.viewRef, page1.nextCursor)
    const batchCalls = post.mock.calls.filter(([path]) => path === metadataPath)
    expect(batchCalls).toHaveLength(2)
    expect((batchCalls[0]![1] as { recording_uids: string[] }).recording_uids).toHaveLength(20)
    expect((batchCalls[1]![1] as { recording_uids: string[] }).recording_uids).toHaveLength(5)
    expect(batched.items).toHaveLength(25)
    expect(batched.items.every(it => it.itemRef.startsWith('arkme-recording-item-v1.'))).toBe(true)

    // 2) Metadata 404 falls back to 2-lane /recordings/transcript/query (limit: 1).
    metaMode = '404'
    post.mockClear()
    const legacyMeta = await service.recordingDayOverview(date, page1.viewRef, page1.nextCursor)
    expect(post.mock.calls.filter(([path]) => path === transcriptQueryPath)).toHaveLength(25)
    expect(legacyMeta.items.every(it => it.itemRef.startsWith('arkme-recording-item-v1.'))).toBe(true)

    // 3) One recording returning status: 'unavailable' degrades only that recording's itemRef,
    // marks storage metrics partial (unknownCount === 1, never false 'ready'), and preserves unified speakerKey across recordings.
    metaMode = 'unavailable-first'
    const partialAvail = await service.recordingDayOverview(date, page1.viewRef, page1.nextCursor)
    expect(partialAvail.items[0]?.itemRef).toBe('')
    expect(partialAvail.items[1]?.itemRef).toMatch(/^arkme-recording-item-v1\./)
    expect(partialAvail.items[0]?.speakerKey).toBe(partialAvail.items[1]?.speakerKey)
    expect(partialAvail.items[0]?.speakerColorIndex).toBe(partialAvail.items[1]?.speakerColorIndex)
    expect(Object.keys(partialAvail.metrics?.speakerTextCounts ?? {})).toHaveLength(1)
    expect(partialAvail.metrics?.unknownCount).toBe(1)
    expect(partialAvail.metrics?.archiveState).toBe('partial')

    // 4) Transient 503 on metadata degrades overview to read-only items without fragmenting speakerKey by session_id,
    // and reports unavailable metrics with exact missing unknownCount; 401 still surfaces auth failure.
    metaMode = '503'
    const degraded = await service.recordingDayOverview(date, page1.viewRef, page1.nextCursor)
    expect(degraded.items).toHaveLength(25)
    expect(degraded.items[0]?.itemRef).toBe('')
    expect(degraded.items[0]?.recordingBelongsToViewer).toBe(true)
    expect(new Set(degraded.items.map(it => it.speakerKey)).size).toBe(1)
    expect(degraded.items[0]?.speakerKey).toBe(batched.items[0]?.speakerKey)
    expect(degraded.metrics?.unknownCount).toBe(25)
    expect(degraded.metrics?.archiveState).toBe('unavailable')

    metaMode = '401'
    await expect(service.recordingDayOverview(date, page1.viewRef, page1.nextCursor)).rejects.toMatchObject({ httpStatus: 401 })
  })
})

it('routes public SDK and the read-only DSH tool to the same Host owner', async () => {
  const { service } = setup()
  const capabilities = { contractVersion: 1, features: { recordingTranscriptPages: true, recordingTranscriptVersions: true } }
  const host = {
    providerCapabilities: () => capabilities,
    recordingTranscriptVersions: service.recordingTranscriptVersions.bind(service),
    recordingTranscriptPage: service.recordingTranscriptPage.bind(service),
  }
  const sdk = createArkmeSdk({
    fetchImpl: async (_url, init) => {
      const { operation, params } = JSON.parse(String(init?.body))
      return Response.json({ ok: true, value: await dispatchArkmeHostOperation(host as unknown as ArkmeService, operation, params, undefined,
        undefined, undefined, undefined, init?.signal ?? undefined) })
    },
  })
  const versions = await sdk.recordingTranscriptVersions(date)
  const versionRef = versions.versions[0]!.versionRef
  const fromSDK = await sdk.recordingTranscriptPage(date, { versionRef })
  const tool = recordingTranscriptVersionsTool.create({} as never, host as never)
  const result = await tool.execute({ action: 'read', date_stamp: date, version_ref: versionRef } as never, {} as never)
  expect(fromSDK.items[0]?.text).toBe('覆盖前转写')
  expect(JSON.stringify(result)).toContain('覆盖前转写')
  expect(JSON.stringify(result)).not.toMatch(/snapshot:owner|123456789012345678901237|secret-access/)
  expect(recordingTranscriptVersionsTool.meta.effect).toBe('read')
  await expect(tool.execute({ action: 'restore', date_stamp: date } as never, {} as never)).rejects.toThrow()
})
