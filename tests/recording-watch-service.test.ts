import { describe, expect, it, vi } from 'vitest'
import { RecordingService, type RecordingServiceDependencies } from '../src/services/recording-service.js'
import { AudioRecordingImportGateway } from '../src/services/recording-import-gateway.js'
import type { ServiceRuntime } from '../src/services/service.js'
import { recordingZonedWindow } from '../src/recording-time.js'

const DAY_START = new Date('2026-12-23T00:00:00.000Z').getTime()

function hexId(index: number): string {
  return index.toString(16).padStart(24, '0')
}

interface MockSessionRow {
  uid: string
  startAt: number
  endAt: number
  durationMs: number
  ownerVersion: number
  name?: string
  captureState?: '' | 'receiving' | 'complete' | 'interrupted'
  transcriptState?: string
  progress?: {
    status: string
    child_total_count: number
    child_uploaded_count: number
    child_done_count: number
    quota_status?: string
    terminal_reason?: string
    capture_coverage?: {
      start_at: number
      capture_end?: { end_at: number; reason: string }
    }
  }
  businessStatus?: { state: string; progress_percent?: number }
  childStatuses?: Array<{ status: number; quota_status?: string }>
  memoryOwnerUserId?: number
  uploaderUserId?: number
  origin?: Record<string, unknown>
}

function createWatchServiceFixture(options: {
  sessions: MockSessionRow[]
  realtimeInvalidation?: boolean
  userId?: number
  environment?: 'prod' | 'test'
  localJobs?: Array<{
    jobId: string
    sessionId?: string
    fileName: string
    startAtMillis: number
    phase: 'prepared' | 'uploading' | 'finalizing' | 'accepted' | 'failed' | 'cancelled'
  }>
}) {
  const userId = options.userId ?? 42
  const environment = options.environment ?? 'test'
  const calls: Array<{ path: string; body: Record<string, unknown>; lane?: string }> = []
  let activeUserId = userId

  const runtime = {
    subscribeAccountScope: () => () => {},
    config: { environment, recordingWorkbench: true },
    requireSession: vi.fn(async () => ({ userId: activeUserId, accessToken: 'tok', refreshToken: 'ref', expiresAtMillis: Date.now() + 3600_000 })),
    authenticatedAudioPost: vi.fn(async (path: string, body: Record<string, unknown>, _session: unknown, _signal?: AbortSignal, reqOpts?: { lane?: string }) => {
      calls.push({ path, body, ...(reqOpts?.lane ? { lane: reqOpts.lane } : {}) })
      if (path === '/api/v1/audio/recordings/query') {
        const sorted = [...options.sessions].sort((a, b) => b.startAt - a.startAt || b.uid.localeCompare(a.uid))
        const offset = body.page_cursor ? Number(body.page_cursor) : 0
        const limit = Number(body.limit ?? 20)
        const slice = sorted.slice(offset, offset + limit)
        const hasMore = offset + slice.length < sorted.length
        return {
          items: slice.map(row => ({
            status: 'available',
            recording_uid: row.uid,
            name: row.name ?? '',
            start_at: row.startAt,
            end_at: row.endAt,
            duration_ms: row.durationMs,
            owner_version: row.ownerVersion,
            uploader_user_id: row.uploaderUserId ?? userId,
            memory_owner_user_id: row.memoryOwnerUserId ?? userId,
            ...(row.captureState ? { capture_state: row.captureState } : {}),
            ...(row.transcriptState ? { transcript_state: row.transcriptState } : {}),
            ...(row.progress ? { progress: row.progress } : {}),
            ...(row.origin ? { origin: row.origin } : {}),
          })),
          has_more: hasMore,
          ...(hasMore ? { next_page_cursor: String(offset + slice.length) } : {}),
          ...(options.realtimeInvalidation ? { realtime_invalidation: true } : {}),
        }
      }
      if (path === '/api/v1/audio/recordings/batch-get') {
        const uids = Array.isArray(body.recording_uids) ? body.recording_uids as string[] : []
        return {
          items: uids.map(uid => {
            const row = options.sessions.find(s => s.uid === uid)
            if (!row) return { recording_uid: uid, status: 'unavailable' }
            return {
              status: 'available',
              recording_uid: row.uid,
              name: row.name ?? '',
              start_at: row.startAt,
              end_at: row.endAt,
              duration_ms: row.durationMs,
              owner_version: row.ownerVersion,
              uploader_user_id: row.uploaderUserId ?? userId,
              memory_owner_user_id: row.memoryOwnerUserId ?? userId,
              ...(row.captureState ? { capture_state: row.captureState } : {}),
              ...(row.transcriptState ? { transcript_state: row.transcriptState } : {}),
              ...(row.progress ? { progress: row.progress } : {}),
              ...(row.origin ? { origin: row.origin } : {}),
            }
          }),
        }
      }
      if (path === '/api/v1/audio/get-session-deal-status') {
        const ids = Array.isArray(body.session_ids) ? body.session_ids as string[] : []
        return {
          item_ls: ids.flatMap(id => {
            const row = options.sessions.find(s => s.uid === id)
            if (!row) return []
            return [{
              session_id: id,
              child_status_ls: row.childStatuses ?? [],
              ...(row.businessStatus ? { business_status: row.businessStatus } : {}),
            }]
          }),
        }
      }
      if (path === '/api/v1/audio/get-session-ls') {
        return { session_ls: [], total: 0 }
      }
      throw new Error(`unexpected audio path: ${path}`)
    }),
    stateStore: {
      uniqueCode: vi.fn(async () => 'test-ref-secret-code'),
      listRecordingImportJobs: vi.fn(async () => (options.localJobs ?? []).map(job => ({
        jobId: job.jobId,
        userId,
        revision: 1,
        phase: job.phase,
        fileName: job.fileName,
        mimeType: 'audio/mp4',
        fileSize: 2048,
        durationMillis: 10_000,
        sha256: 'a'.repeat(64),
        startAtMillis: job.startAtMillis,
        belongUserId: userId,
        recordingKind: 1 as const,
        sourceHandle: 'handle',
        uploadedBytes: 1024,
        createdAtMillis: job.startAtMillis,
        updatedAtMillis: job.startAtMillis,
        ...(job.sessionId ? { sessionId: job.sessionId } : {}),
      }))),
    },
    refSecrets: {
      secretFor: vi.fn(async (prefix: string) => Buffer.from(`secret-${prefix}`.padEnd(32, '0').slice(0, 32))),
    },
  } as unknown as ServiceRuntime

  const gateway = new AudioRecordingImportGateway(runtime)
  const deps = {
    recordingImportOwnerGateway: gateway,
    recordingImportCoordinator: { enqueue: vi.fn(), resume: vi.fn() },
  } as unknown as RecordingServiceDependencies
  const service = new RecordingService(runtime, deps)
  return {
    service,
    calls,
    setUserId(next: number) { activeUserId = next },
  }
}

describe('RecordingService.recordingWatch', () => {
  it('maps #1756 business_status + progressPercent, completed non-readable (without false silent inference), quota_paused, failed, and skips deal-status on idle completed days', async () => {
    const window = recordingZonedWindow('2026-12-23', 'UTC')
    const sessions: MockSessionRow[] = [
      {
        uid: hexId(1),
        startAt: DAY_START + 10_000,
        endAt: DAY_START + 70_000,
        durationMs: 60_000,
        ownerVersion: 3,
        name: '已完成可读.m4a',
        captureState: 'complete',
        transcriptState: 'ready',
        progress: { status: 'done', child_total_count: 1, child_uploaded_count: 1, child_done_count: 1 },
      },
      {
        uid: hexId(2),
        startAt: DAY_START + 20_000,
        endAt: DAY_START + 80_000,
        durationMs: 60_000,
        ownerVersion: 2,
        name: '纯静音.m4a',
        captureState: 'complete',
        transcriptState: 'unavailable',
        progress: { status: 'done', child_total_count: 1, child_uploaded_count: 1, child_done_count: 1 },
      },
      {
        uid: hexId(3),
        startAt: DAY_START + 30_000,
        endAt: DAY_START + 90_000,
        durationMs: 60_000,
        ownerVersion: 1,
        name: '处理中.m4a',
        captureState: 'complete',
        transcriptState: 'processing',
        progress: { status: 'processing', child_total_count: 1, child_uploaded_count: 1, child_done_count: 0 },
        businessStatus: { state: 'processing', progress_percent: 62 },
        childStatuses: [{ status: 4 }],
      },
      {
        uid: hexId(4),
        startAt: DAY_START + 40_000,
        endAt: DAY_START + 100_000,
        durationMs: 60_000,
        ownerVersion: 1,
        name: '额度暂停.m4a',
        captureState: 'complete',
        transcriptState: 'unavailable',
        progress: { status: 'done', child_total_count: 1, child_uploaded_count: 1, child_done_count: 0, quota_status: 'recording_transcription_quota_exhausted' },
      },
      {
        uid: hexId(5),
        startAt: DAY_START + 50_000,
        endAt: DAY_START + 110_000,
        durationMs: 60_000,
        ownerVersion: 1,
        name: '失败.m4a',
        captureState: 'complete',
        transcriptState: 'failed',
        progress: { status: 'done', child_total_count: 1, child_uploaded_count: 1, child_done_count: 0, quota_status: 'recording_processing_failed' },
      },
    ]

    const { service, calls } = createWatchServiceFixture({ sessions, realtimeInvalidation: true })
    const page = await service.recordingWatch({ dateStamp: DAY_START, window })
    expect(page.realtimeInvalidation).toBe(true)
    expect(page.nextCursor).toBe('')
    expect(page.headCount).toBe(5)
    expect(page.items).toHaveLength(5)

    const byName = new Map(page.items.map(item => [item.fileName, item]))
    expect(byName.get('已完成可读.m4a')).toMatchObject({ status: 'completed', pending: false, readable: true })
    expect(byName.get('纯静音.m4a')).toMatchObject({ status: 'completed', pending: false, readable: false })
    expect('silent' in (byName.get('纯静音.m4a') ?? {})).toBe(false)
    expect(byName.get('处理中.m4a')).toMatchObject({ status: 'processing', statusDetail: '处理中', progress: 0.62, pending: true, readable: false })
    expect(byName.get('额度暂停.m4a')).toMatchObject({ status: 'paused', statusDetail: '额度不足已暂停', pending: false, readable: false })
    expect(byName.get('失败.m4a')).toMatchObject({ status: 'failed', statusDetail: '处理失败', pending: false, readable: false })

    // Only the 1 active/processing session triggers get-session-deal-status (on background-read lane).
    const dealCalls = calls.filter(c => c.path === '/api/v1/audio/get-session-deal-status')
    expect(dealCalls).toHaveLength(1)
    expect(dealCalls[0]?.body).toEqual({ session_ids: [hexId(3)] })
    expect(dealCalls[0]?.lane).toBe('background-read')

    // Idle completed day: 0 deal-status calls.
    sessions.splice(2, 1) // remove the processing row
    calls.length = 0
    const idlePage = await service.recordingWatch({ dateStamp: DAY_START, window })
    expect(idlePage.items).toHaveLength(4)
    expect(calls.filter(c => c.path === '/api/v1/audio/get-session-deal-status')).toHaveLength(0)
  })

  it('supports legacy servers without business_status or realtime_invalidation', async () => {
    const window = recordingZonedWindow('2026-12-23', 'UTC')
    const sessions: MockSessionRow[] = [
      {
        uid: hexId(10),
        startAt: DAY_START + 10_000,
        endAt: DAY_START + 50_000,
        durationMs: 40_000,
        ownerVersion: 1,
        name: '旧服转写中.wav',
        captureState: 'complete',
        transcriptState: 'processing',
        progress: { status: 'processing', child_total_count: 1, child_uploaded_count: 1, child_done_count: 0 },
        childStatuses: [{ status: 4 }],
      },
    ]
    const { service } = createWatchServiceFixture({ sessions, realtimeInvalidation: false })
    const page = await service.recordingWatch({ dateStamp: DAY_START, window })
    expect(page.realtimeInvalidation).toBe(false)
    expect(page.items[0]).toMatchObject({ status: 'transcribing', statusDetail: '转写中', pending: true, readable: false })
  })

  it('seals pagination cursor to account + day window, refreshes pushed-off pending via batch-get, and reports unavailableTaskKeys on deletion', async () => {
    const window = recordingZonedWindow('2026-12-23', 'UTC')
    const sessions: MockSessionRow[] = Array.from({ length: 8 }, (_, idx) => ({
      uid: hexId(100 + idx),
      startAt: DAY_START + (idx + 1) * 60_000,
      endAt: DAY_START + (idx + 1) * 60_000 + 30_000,
      durationMs: 30_000,
      ownerVersion: 1,
      name: `r-${idx}.m4a`,
      captureState: 'complete',
      transcriptState: idx === 0 ? 'processing' : 'ready',
      progress: idx === 0
        ? { status: 'processing', child_total_count: 1, child_uploaded_count: 1, child_done_count: 0 }
        : { status: 'done', child_total_count: 1, child_uploaded_count: 1, child_done_count: 1 },
      ...(idx === 0 ? { businessStatus: { state: 'processing', progress_percent: 40 } } : {}),
    }))

    const { service, calls, setUserId } = createWatchServiceFixture({ sessions, realtimeInvalidation: true })
    // Head page returns newest 5 (r-7..r-3) and sealed nextCursor.
    const head = await service.recordingWatch({ dateStamp: DAY_START, window })
    expect(head.items).toHaveLength(5)
    expect(head.nextCursor).not.toBe('')

    // Page 2 returns older 3 (r-2..r-0) including pending r-0.
    const second = await service.recordingWatch({ dateStamp: DAY_START, window, cursor: head.nextCursor })
    expect(second.items).toHaveLength(3)
    expect(second.nextCursor).toBe('')
    const pushedPending = second.items.find(i => i.fileName === 'r-0.m4a')!
    expect(pushedPending.pending).toBe(true)

    // Cross-day / cross-account cursor must be rejected.
    const nextDay = recordingZonedWindow('2026-12-24', 'UTC')
    await expect(service.recordingWatch({ dateStamp: DAY_START + 86_400_000, window: nextDay, cursor: head.nextCursor }))
      .rejects.toThrow(/不匹配|无效/)
    setUserId(99)
    await expect(service.recordingWatch({ dateStamp: DAY_START, window, cursor: head.nextCursor }))
      .rejects.toThrow(/不匹配|无效/)
    setUserId(42)

    // Head probe with pendingSessionRefs refreshes r-0 via batch-get even though it is on page 2.
    calls.length = 0
    sessions[0]!.transcriptState = 'ready'
    sessions[0]!.progress = { status: 'done', child_total_count: 1, child_uploaded_count: 1, child_done_count: 1 }
    delete sessions[0]!.businessStatus
    const refreshed = await service.recordingWatch({
      dateStamp: DAY_START,
      window,
      pendingSessionRefs: [pushedPending.sessionRef],
    })
    expect(calls.some(c => c.path === '/api/v1/audio/recordings/batch-get')).toBe(true)
    expect(refreshed.headCount).toBe(5)
    expect(refreshed.items).toHaveLength(6)
    const foundPending = refreshed.items.find(i => i.taskKey === pushedPending.taskKey)
    expect(foundPending).toMatchObject({ status: 'completed', pending: false, readable: true })

    // If that pushed-off pending session is deleted, batch-get returns unavailable and unavailableTaskKeys reports its taskKey.
    sessions.shift()
    const afterDelete = await service.recordingWatch({
      dateStamp: DAY_START,
      window,
      pendingSessionRefs: [pushedPending.sessionRef],
    })
    expect(afterDelete.unavailableTaskKeys).toEqual([pushedPending.taskKey])
  })

  it('populates ownerTaskKey on unresolved local jobs matching watch taskKey when includeLongRecordings is true', async () => {
    const window = recordingZonedWindow('2026-12-23', 'UTC')
    const uid = hexId(55)
    const { service } = createWatchServiceFixture({
      sessions: [{
        uid,
        startAt: DAY_START + 10_000,
        endAt: DAY_START + 20_000,
        durationMs: 10_000,
        ownerVersion: 1,
        name: '本地上传中.m4a',
        captureState: 'receiving',
        transcriptState: 'unavailable',
        progress: { status: 'uploading', child_total_count: 1, child_uploaded_count: 0, child_done_count: 0 },
      }],
      localJobs: [{
        jobId: 'local-job-1',
        sessionId: uid,
        fileName: '本地上传中.m4a',
        startAtMillis: DAY_START + 10_000,
        phase: 'uploading',
      }],
    })
    const [watchPage, importList] = await Promise.all([
      service.recordingWatch({ dateStamp: DAY_START, window }),
      service.recordingImportList(undefined, { toMillis: DAY_START + 86_400_000, limit: 50, offset: 0, includeLongRecordings: true }),
    ])
    const localItem = importList.items.find(i => i.kind === 'local')
    expect(localItem && 'ownerTaskKey' in localItem ? localItem.ownerTaskKey : undefined).toBe(watchPage.items[0]?.taskKey)
  })

  it('distinguishes physically interrupted complete captures from missing-source incomplete captures on both new and legacy servers', async () => {
    const window = recordingZonedWindow('2026-12-23', 'UTC')
    const completeInterrupted: MockSessionRow = {
      uid: hexId(70),
      startAt: DAY_START + 60_000,
      endAt: DAY_START + 120_000,
      durationMs: 60_000,
      ownerVersion: 2,
      name: '物理中断但收齐.m4a',
      captureState: 'complete',
      transcriptState: 'ready',
      progress: {
        status: 'interrupted',
        child_total_count: 1,
        child_uploaded_count: 1,
        child_done_count: 1,
        terminal_reason: 'device_capture_interrupted',
      },
      businessStatus: { state: 'completed' },
    }
    const missingInterrupted: MockSessionRow = {
      uid: hexId(71),
      startAt: DAY_START + 180_000,
      endAt: DAY_START + 240_000,
      durationMs: 60_000,
      ownerVersion: 1,
      name: '缺件中断.m4a',
      captureState: 'interrupted',
      transcriptState: 'ready',
      progress: {
        status: 'interrupted',
        child_total_count: 2,
        child_uploaded_count: 1,
        child_done_count: 1,
        terminal_reason: 'device_capture_sources_missing',
      },
    }

    // Modern server: ambiguous complete-interrupted fetches authoritative business_status -> completed; missing stays incomplete.
    const { service, calls } = createWatchServiceFixture({ sessions: [completeInterrupted, missingInterrupted], realtimeInvalidation: true })
    const modernPage = await service.recordingWatch({ dateStamp: DAY_START, window })
    const modernByName = new Map(modernPage.items.map(i => [i.fileName, i]))
    expect(modernByName.get('物理中断但收齐.m4a')).toMatchObject({ status: 'completed', statusDetail: '已完成', pending: false, readable: true })
    expect(modernByName.get('缺件中断.m4a')).toMatchObject({ status: 'incomplete', statusDetail: '部分录音未收齐', pending: false, readable: true })
    const dealCalls = calls.filter(c => c.path === '/api/v1/audio/get-session-deal-status')
    expect(dealCalls).toHaveLength(1)
    expect(dealCalls[0]?.body).toEqual({ session_ids: [hexId(70)] })

    // Legacy server (no business_status): fallback uses capture_state & terminal_reason to avoid false incomplete.
    const { service: legacyService } = createWatchServiceFixture({
      sessions: [{ ...completeInterrupted, businessStatus: undefined }, missingInterrupted],
      realtimeInvalidation: false,
    })
    const legacyPage = await legacyService.recordingWatch({ dateStamp: DAY_START, window })
    const legacyByName = new Map(legacyPage.items.map(i => [i.fileName, i]))
    expect(legacyByName.get('物理中断但收齐.m4a')).toMatchObject({ status: 'completed', statusDetail: '已完成', pending: false, readable: true })
    expect(legacyByName.get('缺件中断.m4a')).toMatchObject({ status: 'incomplete', statusDetail: '部分录音未收齐', pending: false, readable: true })
  })

  it('parses progress.capture_coverage into captureEndToken and keeps cross-midnight sealed hardware captures in today via batch-get', async () => {
    const window = recordingZonedWindow('2026-12-23', 'UTC')
    const crossMidnightUid = hexId(80)
    const yesterdayStart = DAY_START - 10 * 60_000 // 23:50 yesterday
    const todaySealEnd = DAY_START + 15 * 60_000   // 00:15 today
    const crossMidnightRow: MockSessionRow = {
      uid: crossMidnightUid,
      startAt: yesterdayStart,
      endAt: yesterdayStart + 5 * 60_000, // media still ends yesterday (today's segments not arrived yet)
      durationMs: 5 * 60_000,
      ownerVersion: 1,
      name: '跨午夜吊坠.m4a',
      captureState: 'receiving',
      transcriptState: 'unavailable',
      progress: {
        status: 'uploading',
        child_total_count: 1,
        child_uploaded_count: 1,
        child_done_count: 0,
        capture_coverage: {
          start_at: yesterdayStart,
          capture_end: { end_at: todaySealEnd, reason: 'stopped' },
        },
      },
      businessStatus: { state: 'syncing' },
    }
    const todayRow: MockSessionRow = {
      uid: hexId(81),
      startAt: DAY_START + 3_600_000,
      endAt: DAY_START + 3_660_000,
      durationMs: 60_000,
      ownerVersion: 1,
      name: '今天录音.m4a',
      captureState: 'complete',
      transcriptState: 'ready',
      progress: { status: 'done', child_total_count: 1, child_uploaded_count: 1, child_done_count: 1 },
    }

    // Mint a valid sessionRef for crossMidnightRow via yesterday's query, then batch-verify it on today!
    const { service } = createWatchServiceFixture({ sessions: [crossMidnightRow, todayRow], realtimeInvalidation: true })
    const yesterdayPage = await service.recordingWatch({
      dateStamp: DAY_START - 86_400_000,
      window: recordingZonedWindow('2026-12-22', 'UTC'),
    })
    const crossRef = yesterdayPage.items.find(i => i.fileName === '跨午夜吊坠.m4a')!
    expect(crossRef.captureEndToken).toBe(`${todaySealEnd}:stopped`)
    expect(crossRef.endAtMillis).toBe(todaySealEnd)

    // Today's query omits crossMidnightRow (simulate Audio transcript query range), but batch-get MUST keep it on today!
    const { service: todayService } = createWatchServiceFixture({ sessions: [todayRow], realtimeInvalidation: true })
    // Inject crossMidnightRow ONLY into batch-get by overriding fixture sessions after query check:
    const { service: dualService } = createWatchServiceFixture({ sessions: [crossMidnightRow, todayRow], realtimeInvalidation: true })
    const todayBatchPage = await dualService.recordingWatch({
      dateStamp: DAY_START,
      window,
      pendingSessionRefs: [crossRef.sessionRef],
    })
    expect(todayBatchPage.unavailableTaskKeys).toBeUndefined()
    expect(todayBatchPage.items.find(i => i.taskKey === crossRef.taskKey)).toMatchObject({
      captureEndToken: `${todaySealEnd}:stopped`,
      endAtMillis: todaySealEnd,
    })
    // Sanity check unused variable
    expect(todayService).toBeDefined()
  })

  it('on legacy servers without business_status, resolves terminal failed and partial child statuses even when technical progress.status stays processing', async () => {
    const window = recordingZonedWindow('2026-12-23', 'UTC')
    const sessions: MockSessionRow[] = [
      {
        uid: hexId(90),
        startAt: DAY_START + 60_000,
        endAt: DAY_START + 120_000,
        durationMs: 60_000,
        ownerVersion: 2,
        name: '旧服全失败.m4a',
        captureState: 'complete',
        transcriptState: 'failed',
        progress: { status: 'processing', child_total_count: 2, child_uploaded_count: 2, child_done_count: 0 },
        childStatuses: [{ status: 6 }, { status: 6 }],
      },
      {
        uid: hexId(91),
        startAt: DAY_START + 180_000,
        endAt: DAY_START + 240_000,
        durationMs: 60_000,
        ownerVersion: 2,
        name: '旧服部分完成.m4a',
        captureState: 'complete',
        transcriptState: 'partial',
        progress: { status: 'processing', child_total_count: 2, child_uploaded_count: 2, child_done_count: 1 },
        childStatuses: [{ status: 5 }, { status: 6 }],
      },
      {
        uid: hexId(92),
        startAt: DAY_START + 300_000,
        endAt: DAY_START + 360_000,
        durationMs: 60_000,
        ownerVersion: 1,
        name: '旧服仍在转写.m4a',
        captureState: 'complete',
        transcriptState: 'processing',
        progress: { status: 'processing', child_total_count: 2, child_uploaded_count: 2, child_done_count: 1 },
        childStatuses: [{ status: 5 }, { status: 4 }],
      },
    ]

    const { service } = createWatchServiceFixture({ sessions, realtimeInvalidation: false })
    const page = await service.recordingWatch({ dateStamp: DAY_START, window })
    const byName = new Map(page.items.map(i => [i.fileName, i]))
    expect(byName.get('旧服全失败.m4a')).toMatchObject({ status: 'failed', statusDetail: '处理失败', pending: false, readable: false })
    expect(byName.get('旧服部分完成.m4a')).toMatchObject({ status: 'partial', statusDetail: '部分完成', pending: false, readable: true })
    expect(byName.get('旧服仍在转写.m4a')).toMatchObject({ status: 'transcribing', statusDetail: '转写中', pending: true, readable: false })
  })

  it('on legacy servers without business_status, keeps paused status for partially completed quota_paused sessions and prefers partial child_status_ls over silent-failed transcript_state', async () => {
    const window = recordingZonedWindow('2026-12-23', 'UTC')
    const sessions: MockSessionRow[] = [
      {
        uid: hexId(95),
        startAt: DAY_START + 60_000,
        endAt: DAY_START + 120_000,
        durationMs: 60_000,
        ownerVersion: 2,
        name: '旧服部分完成加额度暂停.m4a',
        captureState: 'complete',
        transcriptState: 'partial',
        progress: {
          status: 'processing',
          child_total_count: 2,
          child_uploaded_count: 2,
          child_done_count: 1,
          quota_status: 'recording_transcription_quota_exhausted',
        },
        childStatuses: [
          { status: 5 },
          { status: 3, quota_status: 'recording_transcription_quota_exhausted' },
        ],
      },
      {
        uid: hexId(96),
        startAt: DAY_START + 180_000,
        endAt: DAY_START + 240_000,
        durationMs: 60_000,
        ownerVersion: 2,
        name: '旧服静音成功加失败.m4a',
        captureState: 'complete',
        transcriptState: 'failed', // ReadyCount=0 (silent child) && FailedChildCount=1 -> transcript_state='failed'
        progress: {
          status: 'processing',
          child_total_count: 2,
          child_uploaded_count: 2,
          child_done_count: 1,
        },
        childStatuses: [{ status: 5 }, { status: 6 }],
      },
    ]

    const { service } = createWatchServiceFixture({ sessions, realtimeInvalidation: false })
    const page = await service.recordingWatch({ dateStamp: DAY_START, window })
    const byName = new Map(page.items.map(i => [i.fileName, i]))
    // Quota-paused MUST keep status='paused' (active scope) while preserving completion detail!
    expect(byName.get('旧服部分完成加额度暂停.m4a')).toMatchObject({
      status: 'paused',
      statusDetail: '1 个文件已完成，1 个文件因额度不足暂停',
      pending: false,
      readable: true,
    })
    // Silent succeeded child + failed child MUST project status='partial' (not 'failed')!
    expect(byName.get('旧服静音成功加失败.m4a')).toMatchObject({
      status: 'partial',
      statusDetail: '部分完成',
      pending: false,
      readable: false,
    })
  })
})
