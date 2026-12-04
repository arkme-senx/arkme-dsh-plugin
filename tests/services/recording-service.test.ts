import { readCompleteRecordingTranscript } from '../../src/recording-transcript-page.js'
import { recordingSearchIdentityHash, recordingSearchVersion } from '../../src/recording-search-version.js'
import { recordingOwnerResponse, type OwnerTestRecording, recordingId, childId, recordingRevision, speakerReference } from '../fixtures/recording-owner.js'
import { recordingImportBatchID } from '../../src/recording-workflow-contract.js'
import { recordingZonedWindow } from '../../src/recording-time.js'
import { access, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { beforeEach, afterEach, describe, expect, it, vi } from 'vitest'
import type { ArkmeSessionStore } from '../../src/keychain-store.js'
import { LocalRecordingImportSource } from '../../src/recording-import-probe.js'
import { RecordingService, type RecordingServiceDependencies } from '../../src/services/recording-service.js'
import { ProfileService } from '../../src/services/profile-service.js'
import { ArkmePluginError, ServiceRuntime, type ArkmeServiceConfig, type StateStore } from '../../src/services/service.js'
import { ArkmeLocalDatabase } from '../../src/local-database.js'
import { ArkmeStateStore } from '../../src/state-store.js'
import {
  RecordingImportContractError,
  type RecordingImportJob,
  type RecordingImportOwnerGateway,
  type RecordingImportOwnerProgress,
  type RecordingImportOwnerSession,
  type PublicRecordingImportProgress,
} from '../../src/recording-import-contract.js'
import type { RecordingImportGateway } from '../../src/recording-import-coordinator.js'

const originalAudioPost = ServiceRuntime.prototype.authenticatedAudioPost
beforeEach(() => {
  vi.spyOn(ServiceRuntime.prototype, 'authenticatedAudioPost').mockImplementation(async function(path, body, session, ...rest) {
    if (path.startsWith('/api/v1/audio/transcript-versions/') || path === '/api/v1/audio/transcripts/current/query') throw new ArkmePluginError('arkme-http-error', 'missing route', false, 502, { upstreamStatus: 404 })
    if (path === '/api/v1/audio/import-batches/capabilities') return { supported: false }
    if (path === '/api/v1/audio/processing-preference') return { user_id: session.userId, strategy: 'system-sd-asr/v1' }
    return originalAudioPost.call(this, path, body, session, ...rest)
  })
})
afterEach(() => vi.restoreAllMocks())

const config: ArkmeServiceConfig = {
  environment: 'test', authBaseUrl: 'https://auth.test', subjectBaseUrl: 'https://subject.test',
  recordBaseUrl: 'https://record.test', chatBaseUrl: 'https://chat.test', botBaseUrl: 'https://bot.test',
  imBaseUrl: 'https://im.test', webrtcBaseUrl: 'https://webrtc.test', worldBaseUrl: 'https://world.test',
  relationBaseUrl: 'https://relation.test', intelligentBaseUrl: 'https://intelligent.test',
  routePath: '/arkme-self/api', audioBaseUrl: 'https://audio.test', requestTimeoutMs: 5_000,
  maxTextLength: 20_000, geetestCaptchaId: 'captcha-test-id-1234567890', interwovenMomentsEnabled: true,
}

describe('RecordingService', () => {
  it('batches calendar reads at daylight saving boundaries and combines the long day once', async () => {
    const zone = 'America/Los_Angeles'
    const first = recordingZonedWindow('2026-11-01', zone)
    const last = recordingZonedWindow('2026-11-04', zone)
    const sessions = { read: async () => ({ userId: 42, accessToken: 'access', refreshToken: 'refresh' }), write: async () => {}, delete: async () => {} }
    const calls: unknown[] = []
    const runtime = new ServiceRuntime(config, sessions, {} as StateStore, async (input, init) => {
      expect(new URL(String(input)).pathname).toBe('/api/v1/audio/get-calender-summary')
      const body = JSON.parse(String(init?.body))
      calls.push(body)
      const data = calls.length === 1
        ? { duration_ls: [100, 25], un_click_session_ids_per_day: [['crossing'], ['crossing', 'late']] }
        : { duration_ls: [50, 75], un_click_session_ids_per_day: [[], ['last']] }
      return new Response(JSON.stringify({ code: 200, data }))
    })
    const service = new RecordingService(runtime, dependencies())
    try {
      const result = await service.recordingCalendar(first.dateStamp, last.dateStamp, undefined, zone)
      expect(calls).toEqual([
        { from_stamp: first.dateStamp, to_stamp: first.endStamp },
        { from_stamp: first.endStamp, to_stamp: last.dateStamp },
      ])
      expect(result.days.map(day => [day.dateStamp, day.durationMillis, day.unreviewedCount])).toEqual([
        [first.dateStamp, 125, 2], [first.endStamp, 50, 0], [first.endStamp + 86_400_000, 75, 1],
      ])
      await expect(service.recordingCalendar(first.dateStamp + 1, last.dateStamp, undefined, zone)).rejects.toMatchObject({ code: 'recording-range-invalid' })
      expect(calls).toHaveLength(2)
    } finally { service.dispose() }
  })

  it('locates and reads a Beijing clip before the host midnight using the same day window', async () => {
    const window = recordingZonedWindow('2026-11-17', 'Asia/Shanghai')
    const stamp = new Date(2026, 10, 17).getTime()
    const startAt = window.dateStamp + 12_000, endAt = startAt + 1000
    const sessions = { read: async () => ({ userId: 42, accessToken: 'access', refreshToken: 'refresh' }), write: async () => {}, delete: async () => {} }
    const calls: Record<string, unknown>[] = []
    const runtime = new ServiceRuntime(config, sessions, { uniqueCode: async () => 'zoned-transcript' } as StateStore, async (input, init) => {
      const body = JSON.parse(String(init?.body))
      calls.push(body)
      const data = recordingOwnerResponse(new URL(String(input)).pathname, body, [{
        startAt, duration: 8_000, items: [{ text: '跨时区验收', start: 0, end: 1000, ordinal: 7 }],
      }])
      if (!data) throw new Error('Unexpected read')
      return new Response(JSON.stringify({ code: 200, data }))
    })
    const service = new RecordingService(runtime, dependencies())
    const hash = recordingSearchIdentityHash({ sessionId: recordingId, childId, itemIndex: 7, transcriptSource: 'system' })
    try {
      const located = await service.locateTranscript(stamp, startAt, hash, '', undefined, window)
      expect(located?.items[0]).toMatchObject({ startAtMillis: startAt, text: '跨时区验收' })
      const context = await service.transcriptContext(stamp, startAt - 1, endAt + 1, undefined, window)
      expect(context.items[0]?.itemId).toBe(located?.focusItemId)
      const before = calls.length
      await expect(service.transcriptContext(stamp, window.dateStamp - 1, endAt, undefined, window)).rejects.toMatchObject({ code: 'recording-context-input-invalid' })
      await expect(service.locateTranscript(stamp, startAt, hash, '', undefined, { ...window, endStamp: window.endStamp + 1 })).rejects.toMatchObject({ code: 'recording-window-invalid' })
      expect(calls).toHaveLength(before)
    } finally { service.dispose() }
  })

  it('locates an exact original in a bounded day window and rejects stale versions', async () => {
    const day = new Date(2026, 10, 16).getTime()
    const startAt = day + 2 * 3_600_000
    const startAtMillis = startAt + 1000
    const text = '郭老师'
    const identity = { sessionId: recordingId, childId, itemIndex: 7, transcriptSource: 'system' }
    const hash = recordingSearchIdentityHash(identity)
    const version = recordingSearchVersion({ ...identity, asrItemIndex: 7, startAtMillis, endAtMillis: startAtMillis + 1000, text })
    const sessions = { read: async () => ({ userId: 42, accessToken: 'access', refreshToken: 'refresh' }), write: async () => {}, delete: async () => {} }
    const calls: Array<{ path: string; body: Record<string, unknown> }> = []
    const runtime = new ServiceRuntime(config, sessions, { uniqueCode: async () => 'located-transcript' } as StateStore, async (input, init) => {
      const path = new URL(String(input)).pathname, body = JSON.parse(String(init?.body ?? '{}'))
      calls.push({ path, body })
      const data = recordingOwnerResponse(path, body, [{ startAt, duration: 40_000, items: [
        { text, start: 1000, end: 2000, ordinal: 7 },
        { text, start: 2000, end: 3000, ordinal: 8 },
        { text: '远处的转写', start: 30_000 },
      ] }])
      if (!data) throw new Error(`Unexpected read ${path}`)
      return new Response(JSON.stringify({ code: 200, data }))
    })
    const service = new RecordingService(runtime, dependencies())
    try {
      const located = await service.locateTranscript(day, startAtMillis, hash, version)
      expect(located?.items).toHaveLength(2)
      expect(located?.items.find(item => item.itemId === located.focusItemId)).toMatchObject({ text, searchIdentityHash: hash })
      expect(JSON.stringify(located)).not.toContain(recordingId)
      expect(calls.every(({body}) => Number(body.end_at) - Number(body.start_at) <= 30_000)).toBe(true)
      await expect(service.locateTranscript(day, startAtMillis, hash, 'stale')).resolves.toBeNull()
      await expect(service.locateTranscript(day, startAtMillis + 1000, hash, version)).resolves.toBeNull()
      const before = calls.length
      await expect(service.locateTranscript(day, day - 1, hash, version)).rejects.toMatchObject({ code: 'recording-location-input-invalid' })
      expect(calls).toHaveLength(before)
    } finally { service.dispose() }
  })

  it('locates corrected text while keeping the original search identity', async () => {
    const day = new Date(2026, 10, 16).getTime()
    const startAt = day + 3_600_000
    const text = '周三开会', corrected = '周五培训', privateViewVersion = 'b'.repeat(64)
    const identity = { sessionId: recordingId, childId, itemIndex: 7, transcriptSource: 'system' }
    const hash = recordingSearchIdentityHash(identity)
    const version = recordingSearchVersion({ ...identity, asrItemIndex: 7, startAtMillis: startAt, endAtMillis: startAt + 1000, text })
    const sessions = { read: async () => ({ userId: 42, accessToken: 'access', refreshToken: 'refresh' }), write: async () => {}, delete: async () => {} }
    let stale = false
    const runtime = new ServiceRuntime(config, sessions, { uniqueCode: async () => 'corrected-transcript' } as StateStore, async (input, init) => {
      const path = new URL(String(input)).pathname, body = JSON.parse(String(init?.body ?? '{}'))
      const target = { kind: 'recording', source_uid: recordingId, segment_uid: `${childId}:primary:7` }
      if (path.endsWith('/transcript-views/read')) {
        expect(body.targets).toEqual([target])
        const data = { items: [{ ...target, original_version: stale ? 'c'.repeat(64) : privateViewVersion, complete: true, revision: 1, text: corrected }] }
        return new Response(JSON.stringify({ code: 200, data }))
      }
      const data = recordingOwnerResponse(path, body, [{ startAt, duration: 10_000, items: [{ text, start: 0, end: 1000, ordinal: 7, privateViewVersion }] }])
      if (!data) throw new Error(`Unexpected read ${path}`)
      return new Response(JSON.stringify({ code: 200, data }))
    })
    const service = new RecordingService(runtime, dependencies())
    try {
      const located = await service.locateTranscript(day, startAt, hash, version)
      expect(located?.items[0]).toMatchObject({ text: corrected, searchIdentityHash: hash, itemId: located?.focusItemId })
      expect(JSON.stringify(located)).not.toContain(recordingId)
      stale = true
      await expect(service.locateTranscript(day, startAt, hash, version)).rejects.toMatchObject({ code: 'recording-view-changed' })
    } finally { service.dispose() }
  })

  it('scopes accelerated search to the day, rejects a replaced session, and exposes no Audio IDs', async () => {
    const day = new Date(2026, 10, 16).getTime()
    let userId = 42, replace = false
    const sessions = { read: async () => ({ userId, accessToken: 'access', refreshToken: 'refresh' }), write: async () => {}, delete: async () => {} }
    const read = vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
      expect(new URL(String(input)).pathname).toBe('/api/v1/audio/transcripts/search')
      expect(JSON.parse(String(init?.body))).toEqual({ start_at: day, keyword: '郭老师', transcript_source: 'system', limit: 50 })
      const row = { session_id: recordingId, child_id: childId, item_index: 7, transcript_source: 'system', start_at: day + 10, snippet: '郭老师' }
      if (replace) userId++
      return new Response(JSON.stringify({ code: 200, data: { item_ls: [row, { ...row, start_at: day - 1 }, { ...row, item_index: -1 }] } }))
    })
    const service = new RecordingService(new ServiceRuntime(config, sessions, {} as StateStore, read), dependencies())
    try {
      const items = await service.searchDayTranscript(day, ' 郭老师 ')
      expect(items).toHaveLength(1)
      expect(items[0]).toMatchObject({ startAtMillis: day + 10, snippet: '郭老师' })
      expect(JSON.stringify(items)).not.toContain(recordingId)
      await expect(service.searchDayTranscript(day, '字'.repeat(65))).rejects.toMatchObject({ code: 'recording-day-search-input-invalid' })
      expect(read).toHaveBeenCalledOnce()
      replace = true
      await expect(service.searchDayTranscript(day, '郭老师')).rejects.toThrow('账号')
    } finally { service.dispose() }
  })

  it('reads only the requested context interval, assigns overlaps once and discards a changed account', async () => {
    const day = new Date(2026, 10, 16).getTime(), recording = day + 60_000
    let userId = 42, replace = false
    const sessions = { read: async () => ({ userId, accessToken: 'access', refreshToken: 'refresh' }), write: async () => {}, delete: async () => {} }
    const start = recording + 2000, end = recording + 4000
    const read = vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
      const path = new URL(String(input)).pathname, body = JSON.parse(String(init?.body))
      expect(body).toMatchObject({ start_at: start, end_at: end })
      const data = recordingOwnerResponse(path, body, [{ startAt: recording, duration: 60_000, items: [
        { text: '跨入区间的旧句', start: 1000, end: 2500 },
        { text: '前沿句', start: 2000, end: 3000 },
        { text: '区间内的后句', start: 3000, end: 4000 },
        { text: '下一页首句', start: 4000, end: 5000 },
      ] }])
      if (!data) throw new Error(`Unexpected read ${path}`)
      if (replace) userId++
      return new Response(JSON.stringify({ code: 200, data }))
    })
    const runtime = new ServiceRuntime(config, sessions, { uniqueCode: async () => 'context' } as StateStore, read)
    const service = new RecordingService(runtime, dependencies())
    try {
      for (const [from, to] of [[day - 1, end], [end, start], [start, start + 3_600_001]] as const) {
        await expect(service.transcriptContext(day, from, to)).rejects.toMatchObject({ code: 'recording-context-input-invalid' })
      }
      await expect(service.transcriptContext(day + 1, start, end)).rejects.toMatchObject({ code: 'recording-date-invalid' })
      expect(read).not.toHaveBeenCalled()
      const signal = new AbortController()
      signal.abort()
      await expect(service.transcriptContext(day, start, end, signal.signal)).rejects.toMatchObject({ name: 'AbortError' })
      expect(read).not.toHaveBeenCalled()
      const context = await service.transcriptContext(day, start, end)
      expect(context.items.map(item => item.text)).toEqual(['前沿句', '区间内的后句'])
      expect(context.revisions).toEqual({ [context.items[0]!.sessionKey]: recordingRevision })
      expect(JSON.stringify(context)).not.toContain(recordingId)
      expect(read.mock.calls.length).toBeLessThanOrEqual(3)
      replace = true
      await expect(service.transcriptContext(day, start, end)).rejects.toThrow()
    } finally { service.dispose() }
  })

  it('reads cloud delivery without inspecting or resuming local imports and discards account changes', async () => {
    const root = await mkdtemp(join(tmpdir(), 'arkme-delivery-read-'))
    let userId = 42
    const sessions = { read: async () => ({ userId, accessToken: 'access', refreshToken: 'refresh' }), write: async () => {}, delete: async () => {} }
    const store = new ArkmeStateStore(root), gateway = gatewayNoop()
    const owner = await gateway.loadOwnerSession({ viewerUserId: 42, sessionId: 'session' })
    gateway.listOwnerTasks = vi.fn(async () => ownerPage([owner]))
    const listLocal = vi.spyOn(store, 'listRecordingImportJobs').mockRejectedValue(new Error('must not inspect local jobs'))
    const service = new RecordingService(new ServiceRuntime(config, sessions, store), dependencies(gateway))
    const query = { scope: 'active' as const, toMillis: 1800000000000, limit: 20, offset: 0 }
    try {
      const result = await service.recordingDeliveryPage(query)
      expect(result.items).toHaveLength(1)
      expect(result.items[0]).toMatchObject({ fileName: 'owner.wav', progress: null })
      expect(result.items[0]).not.toHaveProperty('sessionId')
      expect(listLocal).not.toHaveBeenCalled()
      gateway.listOwnerTasks = vi.fn(async () => { userId = 43; return ownerPage([owner]) })
      await expect(service.recordingDeliveryPage(query)).rejects.toThrow('账号已变化')
    } finally { service.dispose(); await rm(root, { recursive: true, force: true }) }
  })

  it('accepts native uploads without the new header using the registered strategy after Host restart', async () => {
    const root = await mkdtemp(join(tmpdir(), 'arkme-native-strategy-host-'))
    const sessions = { read: async () => ({ userId: 42, accessToken: 'access', refreshToken: 'refresh' }), write: async () => {}, delete: async () => {} }
    const makeService = () => new RecordingService(new ServiceRuntime(config, sessions, new ArkmeStateStore(root)), dependencies(gatewayNoop(), {
      recordingImportSource: { inspect: async () => ({ kind: 'wav', durationMillis: 1_000 }), discard: async () => {} },
    }))
    let service = makeService()
    try {
      const tasks = [recordingImportBatchID(), recordingImportBatchID()].map(taskId => ({ taskId, strategy: 'baseline-sd-asr/20261026' }))
      await service.registerRecordingImportStrategies(tasks, 42)
      service.dispose(); service = makeService()
      // The account setting fixture now returns system-sd-asr/v1. These tasks
      // still use the baseline snapshot registered before any file upload.
      const preference = vi.spyOn(service, 'recordingStrategies').mockRejectedValue(new Error('must not reread current preference'))
      for (const [index, task] of tasks.entries()) {
        const metadata = { clientTaskId: task.taskId, fileName: `native-${index}.wav`, mimeType: 'audio/wav', fileSize: 16_044,
          sha256: String(index).repeat(64), startAtMillis: 1_725_000_000_000, belongUserId: 42, recordingKind: 3 as const }
        const accepted = await service.acceptRecordingImport('/private/fixture.upload', metadata, 42)
        expect(await new ArkmeStateStore(root).listRecordingImportJobs(42)).toContainEqual(expect.objectContaining({ clientTaskId: task.taskId, strategy: task.strategy }))
        await expect(service.acceptRecordingImport('/private/retry.upload', metadata, 42)).resolves.toMatchObject({ importRef: accepted.importRef })
      }
      expect(preference).not.toHaveBeenCalled()
      await expect(service.registerRecordingImportStrategies([{ taskId: tasks[0]!.taskId, strategy: 'system-sd-asr/v1' }], 42)).rejects.toMatchObject({ code: 'recording-import-task-conflict' })
      await expect(service.registerRecordingImportStrategies(tasks, 43)).rejects.toMatchObject({ code: 'recording-import-account-mismatch' })
      await vi.waitFor(async () => {
        const jobs = await new ArkmeStateStore(root).listRecordingImportJobs(42)
        expect(jobs).toHaveLength(2)
        expect(jobs.every(job => job.phase === 'accepted')).toBe(true)
      })
    } finally { service.dispose(); await rm(root, { recursive: true, force: true, maxRetries: 3 }) }
  })

  it('leaves new imports parameterless and never reads the retired account preference', async () => {
    const root = await mkdtemp(join(tmpdir(), 'arkme server selected recording '))
    const sessions: ArkmeSessionStore = { async read() { return { userId: 42, accessToken: 'access', refreshToken: 'refresh' } }, async write() {}, async delete() {} }
    const service = new RecordingService(new ServiceRuntime(config, sessions, new ArkmeStateStore(root)), dependencies(gatewayNoop(), {
      recordingImportSource: { inspect: async () => ({ kind: 'wav', durationMillis: 1000 }), discard: async () => {} },
    }))
    try {
      const preference = vi.spyOn(service, 'recordingStrategies').mockRejectedValue(new Error('retired preference must not be queried'))
      await service.acceptRecordingImport('/private/fixture.upload', { clientTaskId: recordingImportBatchID(), fileName: 'server-current.wav', mimeType: 'audio/wav', fileSize: 16044,
        sha256: 'a'.repeat(64), startAtMillis: 1725000000000, belongUserId: 42, recordingKind: 3 }, 42)
      const jobs = await new ArkmeStateStore(root).listRecordingImportJobs(42)
      expect(jobs).toHaveLength(1)
      expect(jobs[0]).not.toHaveProperty('strategy')
      expect(preference).not.toHaveBeenCalled()
    } finally { service.dispose(); await rm(root, { recursive: true, force: true, maxRetries: 3 }) }
  })

  it('replays a parameterless receipt after a legacy client registers the equivalent current recipe', async () => {
    const root = await mkdtemp(join(tmpdir(), 'arkme mixed-version receipt '))
    const sessions: ArkmeSessionStore = { async read() { return { userId: 42, accessToken: 'access', refreshToken: 'refresh' } }, async write() {}, async delete() {} }
    const inspect = vi.fn(async () => ({ kind: 'wav' as const, durationMillis: 1000 }))
    const service = new RecordingService(new ServiceRuntime(config, sessions, new ArkmeStateStore(root)), dependencies(gatewayNoop(), {
      recordingImportSource: { inspect, discard: async () => {} },
    }))
    try {
      const metadata = { clientTaskId: recordingImportBatchID(), fileName: 'mixed-version.wav', mimeType: 'audio/wav', fileSize: 16044,
        sha256: 'a'.repeat(64), startAtMillis: 1725000000000, belongUserId: 42, recordingKind: 3 as const }
      const accepted = await service.acceptRecordingImport('/private/fixture.upload', metadata, 42)
      await service.registerRecordingImportStrategies([{ taskId: metadata.clientTaskId, strategy: 'system-sd-asr/v1' }], 42)
      await expect(service.acceptRecordingImport('/private/retry.upload', metadata, 42)).resolves.toMatchObject({ importRef: accepted.importRef })
      const jobs = await new ArkmeStateStore(root).listRecordingImportJobs(42)
      expect(jobs).toHaveLength(1)
      expect(jobs[0]).not.toHaveProperty('strategy')
      expect(inspect).toHaveBeenCalledOnce()
      await expect(service.registerRecordingImportStrategies([{ taskId: metadata.clientTaskId, strategy: 'baseline-sd-asr/20261026' }], 42)).rejects.toMatchObject({ code: 'recording-import-task-conflict' })
    } finally { service.dispose(); await rm(root, { recursive: true, force: true, maxRetries: 3 }) }
  })

  it('exposes only aggregate capture coverage alongside received transcript work', async () => {
    const root = await mkdtemp(join(tmpdir(), 'arkme capture coverage '))
    try {
      const sessions: ArkmeSessionStore = { async read() { return { userId: 42, accessToken: 'access', refreshToken: 'refresh' } }, async write() {}, async delete() {} }
      const dayStart = new Date(2026, 8, 12).getTime()
      const fetchImpl = vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
        const path = new URL(typeof input === 'string' || input instanceof URL ? input : input.url).pathname
        const data = recordingOwnerResponse(path, JSON.parse(String(init?.body ?? '{}')), [{ startAt: dayStart,
          captureState: 'interrupted', coverage: { processing_count: 1 }, items: [{ text: '已收到的正文' }],
        }]) ?? {}
        return new Response(JSON.stringify({ code: 200, data }), { headers: { 'content-type': 'application/json' } })
      })
      const service = new RecordingService(new ServiceRuntime(config, sessions, new ArkmeStateStore(root), fetchImpl), dependencies())
      const page = await service.recordingTranscriptPage(dayStart)
      expect(page.captureCoverage).toEqual({ receiving: 0, interrupted: 1 })
      expect(page.processingCount).toBe(1)
      expect(page.items[0]?.text).toBe('已收到的正文')
      expect(JSON.stringify(page)).not.toContain('recording_uid')
      expect(JSON.stringify(page)).not.toContain('capture_state')
    } finally { await rm(root, { recursive: true, force: true }) }
  })
  it('seals the owner locator and resolves playback when requested', async () => {
    const root = await mkdtemp(join(tmpdir(), 'arkme semantic media '))
    try {
      const sessions: ArkmeSessionStore = {
        async read() { return { userId: 42, accessToken: 'access', refreshToken: 'refresh' } },
        async write() {}, async delete() {},
      }
      const date = '2026-09-10'
      const dayStart = new Date(`${date}T00:00:00`).getTime()
      const locator = { child_id: childId, source: 'enhanced' as const, ordinal: 0 }
      const fetchImpl = vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
        const path = new URL(typeof input === 'string' || input instanceof URL ? input : input.url).pathname
        const data = recordingOwnerResponse(path, JSON.parse(String(init?.body ?? '{}')), [{ startAt: dayStart, items: [],
          enhanced: [{ text: 'Unknown speaker can play', start: 1000, end: 2000, speaker: { reference: '', kind: 'unknown', user_id: 0, label: '未知说话人' } }],
        }]) ?? {}
        return new Response(JSON.stringify({ code: 200, data }), { headers: { 'content-type': 'application/json' } })
      })
      const media = { issueRecordingPlaybackMediaRef: vi.fn(async () => 'private-clip-ref') }
      const service = new RecordingService(new ServiceRuntime(config, sessions, new ArkmeStateStore(root), fetchImpl), dependencies(gatewayNoop(), { media }))
      const day = await service.recordingComparison(dayStart)
      const item = day.doubao.items[0]!
      expect(JSON.stringify(item)).not.toMatch(/audio_revision|refresh/)
      expect(item.itemRef).not.toContain(locator.child_id)
      expect(item).not.toHaveProperty('playbackRef')
      expect((await service.recordingPlayback(item.itemRef)).playbackRef).toBe('private-clip-ref')
      expect(media.issueRecordingPlaybackMediaRef).toHaveBeenCalledWith(expect.objectContaining({
        viewerUserId: 42, locator,
      }), undefined)
    } finally { await rm(root, { recursive: true, force: true }) }
  })

  it('pages workbench text with sealed cursors and explicitly exhausts unicode fragments for full consumers', async () => {
    const startAt = new Date(2026, 8, 10).getTime()
    const text = `  ${'汉🎙'.repeat(15_000)} 尾部\n`
    const items = [{ text, start: 0, end: 1000 }, ...Array.from({ length: 250 }, (_, i) => ({ text: `句子 ${i}`, start: (i + 1) * 1000, end: (i + 2) * 1000 }))]
    const calls: Array<{ path: string; body: Record<string, unknown> }> = []
    const sessions = { read: async () => ({ userId: 42, accessToken: 'access', refreshToken: 'refresh' }), write: async () => {}, delete: async () => {} }
    const runtime = new ServiceRuntime(config, sessions, { uniqueCode: async () => 'page-fixture' } as StateStore, async (input, init) => {
      const path = new URL(String(input)).pathname, body = JSON.parse(String(init?.body ?? '{}')) as Record<string, unknown>
      calls.push({ path, body })
      const data = recordingOwnerResponse(path, body, [{ startAt, duration: 300_000, items }])
      if (data === undefined) throw new Error('Unexpected non-owner read')
      return new Response(JSON.stringify({ code: 200, data }), { headers: { 'content-type': 'application/json' } })
    })
    const service = new RecordingService(runtime, dependencies())
    const first = await service.recordingTranscriptPage(startAt)
    expect(first.items).toHaveLength(1)
    expect(first.items[0]!.textEndOffset).toBe(20_000)
    expect(first.nextCursor).toMatch(/^arkme-recording-page-v1\./)
    expect(first.viewRef).toMatch(/^[A-Za-z0-9_-]{43}$/)
    expect(JSON.stringify(first)).not.toMatch(/recording_uid|child_id|speaker_reference|audio_revision/)
    expect(calls.filter(call => call.path.endsWith('/transcript/query')).map(call => call.body.limit)).toEqual([1, 100])
    const complete = await readCompleteRecordingTranscript(first, cursor => service.recordingTranscriptPage(startAt, { cursor }))
    expect(complete.items.map(item => item.text)).toEqual(items.map(item => item.text))
    expect(complete.items[0]!.textTotalLength).toBe(Array.from(text).length)
    expect(complete.items[0]!.textEndOffset).toBe(Array.from(text).length)
    expect(complete.nextCursor).toBe('')
    expect(complete.viewRef).toBe(first.viewRef)
    expect(new Set(complete.items.map(item => item.itemId)).size).toBe(items.length)
    runtime.requestCoordinator.dispose()
  })

  it('fences continuations by account, source, date and every owner revision', async () => {
    const startAt = new Date(2026, 8, 10).getTime()
    let userId = 42, revision = recordingRevision
    const sessions = { read: async () => ({ userId, accessToken: 'access', refreshToken: 'refresh' }), write: async () => {}, delete: async () => {} }
    const calls: string[] = []
    const runtime = new ServiceRuntime(config, sessions, { uniqueCode: async () => 'page-fixture' } as StateStore, async (input, init) => {
      const path = new URL(String(input)).pathname; calls.push(path)
      const data = recordingOwnerResponse(path, JSON.parse(String(init?.body ?? '{}')), [{ startAt, revision, duration: 300_000,
        items: Array.from({ length: 250 }, (_, i) => ({ text: `句子 ${i}` })),
      }])
      return new Response(JSON.stringify({ code: 200, data }), { headers: { 'content-type': 'application/json' } })
    })
    const service = new RecordingService(runtime, dependencies())
    const first = await service.recordingTranscriptPage(startAt)
    const count = calls.length
    await expect(service.recordingTranscriptPage(startAt, { source: 'doubao', cursor: first.nextCursor })).rejects.toMatchObject({ code: 'recording-cursor-invalid' })
    await expect(service.recordingTranscriptPage(startAt + 86_400_000, { cursor: first.nextCursor })).rejects.toMatchObject({ code: 'recording-cursor-invalid' })
    await expect(service.recordingTranscriptPage(startAt, { cursor: `${first.nextCursor}tampered` })).rejects.toMatchObject({ code: 'recording-ref-invalid' })
    userId = 43
    await expect(service.recordingTranscriptPage(startAt, { cursor: first.nextCursor })).rejects.toMatchObject({ code: 'recording-ref-account-mismatch' })
    expect(calls).toHaveLength(count)
    userId = 42; revision = 'b'.repeat(64)
    await expect(service.recordingTranscriptPage(startAt, { cursor: first.nextCursor })).rejects.toMatchObject({ code: 'recording-view-changed' })
    runtime.requestCoordinator.dispose()
  })

  it.each(['HooXi', '', undefined])('preserves owner identity and manual names while enriching the self profile: %s', async displayName => {
    const startAt = new Date(2026, 8, 10).getTime()
    const snapshots = [{ startAt, items: [
      { text: '本人', speaker: { label: '我的声纹', user_id: 42 } },
      { text: '同名他人', speaker: { reference: 'speaker:cccccccccccccccc', label: 'HooXi', user_id: 43 } },
      { text: '真实背景声', background: true, event: '工作', speaker: { reference: '', kind: 'unknown', label: '未知说话人', user_id: 0 } },
    ] }]
    const sessions = { read: async () => ({ userId: 42, accessToken: 'access', refreshToken: 'refresh' }), write: async () => {}, delete: async () => {} }
    const runtime = new ServiceRuntime(config, sessions, { uniqueCode: async () => 'identity-fixture' } as StateStore, async (input, init) => {
      const data = recordingOwnerResponse(new URL(String(input)).pathname, JSON.parse(String(init?.body ?? '{}')), snapshots)
      if (data === undefined) throw new Error('The speaker registry is unavailable')
      return new Response(JSON.stringify({ code: 200, data }), { headers: { 'content-type': 'application/json' } })
    })
    const service = new RecordingService(runtime, dependencies(gatewayNoop(), { profile: {
      publicProfileSummariesByUserIds: async () => displayName === undefined ? new Map() : new Map([[42, { displayName, nickname: '', avatarUrl: 'https://example.test/self.png' }], [43, { displayName: '其他人的昵称', nickname: '' }]]) as never,
      sealProfileImageRef: async () => 'opaque-avatar',
    } }))
    const first = await service.recordingTranscriptPage(startAt)
    expect(first.items.map(item => item.speakerLabel)).toEqual([displayName || '我的声纹', 'HooXi', '未知说话人'])
    expect(first.items.map(item => item.isSelf)).toEqual([true,false,false])
    expect(first.items.map(item => item.canBindSpeaker)).toEqual([true,true,false])
    expect(first.items[0]!.speakerKey).not.toBe(first.items[1]!.speakerKey)
    expect(first.items[2]!.isBackground).toBe(true)
    if (displayName !== undefined) expect(first.items[0]!.speakerAvatarRef).toBe('opaque-avatar')
    expect(JSON.stringify(first)).not.toMatch(/speaker_reference|speaker:cccccccccccccccc/)
    runtime.requestCoordinator.dispose()
  })

  it('keeps overlapping owner facts and includes the longest interval in complete generation', async () => {
    const startAt = new Date(2026, 8, 10).getTime(), requests: Array<Record<string, unknown>> = []
    const sessions = { read: async () => ({ userId: 42, accessToken: 'access', refreshToken: 'refresh' }), write: async () => {}, delete: async () => {} }
    const long = '汉🎙'.repeat(15_000)
    const runtime = new ServiceRuntime(config, sessions, { uniqueCode: async () => 'overlap-fixture' } as StateStore, async (input, init) => {
      const path = new URL(String(input)).pathname, body = JSON.parse(String(init?.body ?? '{}')) as Record<string, unknown>
      let data = recordingOwnerResponse(path, body, [{ startAt, duration: 60_000, items: [
        { text: long, start: 0, end: 60_000 }, { text: '最后的重叠句', start: 10_000, end: 20_000 },
      ] }])
      if (path.endsWith('/summary/create')) { requests.push(body); data = { summary_id: 'accepted', flag: 1 } }
      if (path.endsWith('/list-timeline-by-range')) data = { audio_summary_ls: [] }
      return new Response(JSON.stringify({ code: 200, data }), { headers: { 'content-type': 'application/json' } })
    })
    const service = new RecordingService(runtime, dependencies())
    await service.generateRecordingProjection(startAt, 'summary')
    expect(requests[0]!.to_stamp).toBe(startAt + 60_000)
    expect(requests[0]!.transcripts).toContain(long)
    expect(requests[0]!.transcripts).toContain('最后的重叠句')
    runtime.requestCoordinator.dispose()
  })
  it('finishes the foreground day while background slots are occupied, including a queued shared profile read', async () => {
    const f = await speakerCacheFixture()
    const profile = new ProfileService(f.runtime)
    const service = new RecordingService(f.runtime, dependencies(gatewayNoop(), { profile }))
    let release!: () => void
    const gate = new Promise<void>(resolve => { release = resolve })
    const blockers = [1, 2].map(() => f.runtime.requestCoordinator.run({
      scope: 'test:42', lane: 'background-read', service: 'audio', operation: () => gate,
    }))
    f.state.rows = [{ speaker_id: 'speaker', nick_name: '甲', ref_usr_id: 7 }]
    f.state.ownerRecordings = [{startAt: new Date(2026, 9, 12).getTime(), items: [{text: '内容', speaker: {user_id: 7}}]}]
    const session = await f.runtime.requireSession()
    const background = profile.publicProfileSummariesByUserIds([7], session)
    let completed = false
    const day = service.recordingDay(new Date(2026, 9, 12).getTime()).then(value => { completed = true; return value })
    try {
      await vi.waitFor(() => expect(completed).toBe(true))
      expect(f.calls.filter(path => path.endsWith('/get-public-users-by-ids'))).toHaveLength(1)
      expect((await day).transcript.state).not.toBe('error')
      await background
    } finally {
      release(); await Promise.allSettled([...blockers, background, day])
      service.dispose(); await f.close()
    }
  })

  async function speakerCacheFixture(overrides: Partial<RecordingServiceDependencies> = {}) {
    const root = await mkdtemp(join(tmpdir(), 'arkme-speaker-persistence-'))
    const database = new ArkmeLocalDatabase(root, new ArkmeStateStore(root))
    let session = { userId: 42, accessToken: 'access', refreshToken: 'refresh' }
    const sessions: ArkmeSessionStore = { async read() { return session }, async write(value) { session = value }, async delete() {} }
    const state = { rows: [{ speaker_id: 'speaker', reference: speakerReference, nick_name: '甲' }] as Array<{ speaker_id: string; reference?: string; nick_name: string; ref_usr_id?: number }>, failWrite: false,
      members: {} as Record<string, unknown>, presenceMissing: false, recentDayStart: 0, recentTranscript: null as Record<string, unknown> | null,
      ownerRecordings: undefined as OwnerTestRecording[] | undefined,
      transcripts: undefined as Record<number, Record<string, unknown>> | undefined,
      calendar: undefined as Record<string, unknown> | undefined,
      totalsSessions: [] as Record<string, unknown>[],
      presence: { state: 'fresh', version: 'v1', items: [{ speaker_id: 'speaker', day_count: 3, last_seen_at: 1_780_000_000_000 }] } }
    const calls: string[] = []
    const fetchImpl = vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
      const path = new URL(typeof input === 'string' || input instanceof URL ? input : input.url).pathname
      calls.push(path)
      if (state.failWrite && path.endsWith('/recordings/transcript/speaker/assign')) throw new Error('unknown write result')
      if (state.presenceMissing && path.endsWith('/speaker-presence/list')) return new Response('', { status: 404 })
      let data: Record<string, unknown> = {}
      if (path.endsWith('/get-public-users-by-ids')) data = { items: [{ user_id: 7, nick_name: '甲' }] }
      if (path.endsWith('/get-speaker-ls')) data = { spk_ls: state.rows }
      if (path.endsWith('/speaker-presence/list')) data = state.presence
      if (path.endsWith('/speaker-presence/detail')) data = state.members
      if (path.endsWith('/speakers/create-idempotent')) data = { speaker_id: 'created', creation_key: JSON.parse(String(init?.body ?? '{}')).creation_key }
      if (state.presenceMissing && path.endsWith('/get-calender-summary')) data = {
        duration_ls: [0, 0, 0, 0, 0, 0, 1_000], un_click_session_ids_per_day: [[], [], [], [], [], [], []],
      }
      if (state.calendar && path.endsWith('/get-calender-summary')) data = state.calendar
      if (path.endsWith('/get-session-ls')) data = { session_ls: state.totalsSessions }
      if (path.endsWith('/one-day-trans')) data = {
        session_ls: [{ id: 'session', belong_usr: session.userId, start_at: 3600000, spk_ls: [{ num: 1, spk_id: 'speaker' }] }],
        child_ls: [{ id: 'child', session_id: 'session', start_at: 0, asr: [{ s: 1000, e: 2000, n: 1, t: '内容' }] }],
      }
      if (state.presenceMissing && path.endsWith('/one-day-trans')) {
        const request = JSON.parse(String(init?.body ?? '{}')) as Record<string, unknown>
        if (request.start_at === state.recentDayStart && state.recentTranscript !== null) data = state.recentTranscript
      }
      if (path.endsWith('/recordings/transcript/speaker/assign') || path.endsWith('/recordings/speakers/bind')) data = { changed_items: 1, changed_clusters: 0 }
      data = recordingOwnerResponse(path, JSON.parse(String(init?.body ?? '{}')), state.ownerRecordings ?? [{ startAt: 3600000, items: [{ text: '内容', start: 1000, end: 2000 }] }]) ?? data
      return new Response(JSON.stringify({ code: 200, data }), { status: 200, headers: { 'content-type': 'application/json' } })
    }) as typeof fetch
    const runtime = new ServiceRuntime(config, sessions, database, fetchImpl)
    const service = new RecordingService(runtime, dependencies(gatewayNoop(), overrides))
    return { root, database, runtime, service, state, calls, fetchImpl,
      async close() { service.dispose(); database.close(); await rm(root, { recursive: true, force: true }) } }
  }

  it('reads monthly day totals with the same window as day details and checks account/date before upstream work', async () => {
    const fixture = await speakerCacheFixture(), date = new Date(2026, 9, 8).getTime()
    fixture.state.ownerRecordings = [{ startAt: date, items: [{ text: '当天', start: 1000, end: 2000 }] }]
    try {
      const result = await fixture.service.recordingTotalsDay('test:42', date)
      expect(result).toHaveProperty('storage')
      expect(result).toHaveProperty('asrInput')
      expect(fixture.calls.some(path => /get-session-ls|one-day-trans|playback/.test(path))).toBe(false)
      const count = fixture.calls.length
      await expect(fixture.service.recordingTotalsDay('test:7', date)).rejects.toMatchObject({ code: 'account-changed' })
      await expect(fixture.service.recordingTotalsDay('test:42', date + 1)).rejects.toMatchObject({ code: 'recording-date-invalid' })
      expect(fixture.calls).toHaveLength(count)
    } finally { await fixture.close() }
  })

  it('serves a complete compact day overview bound to the same account, date and transcript snapshot', async () => {
    const fixture = await speakerCacheFixture(), date = new Date(2026, 9, 8).getTime()
    fixture.state.ownerRecordings = [{ startAt: date, items: [{ text: '汉🎙'.repeat(15000), start: 1000, end: 2000 }] },
      { id: '345678901234567890123456', startAt: date + 3600000, items: [{ text: '后半天', start: 1000, end: 2000 }] }]
    try {
      const day = await fixture.service.recordingDay(date)
      expect(day.transcript.nextCursor).not.toBe('')
      const value = await fixture.service.recordingDayOverview(date, day.transcript.viewRef, day.transcript.nextCursor)
      expect(value.viewRef).toBe(day.transcript.viewRef)
      expect(value.items).toHaveLength(2)
      expect(value.items.every(item => !('text' in item))).toBe(true)
      expect(value.metrics?.textCount).toBe(30003)
      const review = await fixture.service.recordingDayReview(date, day.transcript.viewRef, day.transcript.nextCursor)
      expect(review.items.map(item => item.text)).toEqual(['汉🎙'.repeat(15000), '后半天'])
      expect(review.items.map(item => item.itemId)).toEqual(value.items.map(item => item.itemId))
      await expect(fixture.service.recordingDayOverview(date + 86400000, day.transcript.viewRef, day.transcript.nextCursor)).rejects.toMatchObject({ code: 'recording-cursor-invalid' })
      await expect(fixture.service.recordingDayOverview(date, 'wrong-view', day.transcript.nextCursor)).rejects.toMatchObject({ code: 'recording-view-changed' })
    } finally { await fixture.close() }
  })

  it('resolves complete entity evidence through the paged owner without speaker or profile requests', async () => {
    const profiles = vi.fn(async () => new Map())
    const fixture = await speakerCacheFixture({ profile: { publicProfileSummariesByUserIds: profiles, sealProfileImageRef: async () => 'unused' } })
    const date = new Date(2026, 7, 12).getTime()
    const text = `  (背景音) 🙂${'汉🎙'.repeat(15_000)}武汉  `
    fixture.state.ownerRecordings = [{ startAt: date, items: [{ text, start: 1000, end: 2000 }], enhanced: [{ text: '豆包原文', start: 1000, end: 2000 }] }]
    try {
      const session = await fixture.runtime.requireSession()
      expect(await fixture.service.entityTranscriptRows(date, 'system', session)).toMatchObject([
        { sessionId: recordingId, childId, asrItemIndex: 0, transcriptSource: 'system', text },
      ])
      expect(await fixture.service.entityTranscriptRows(date, 'doubao', session)).toMatchObject([
        { transcriptSource: 'doubao', text: '豆包原文', asrItemIndex: 0 },
      ])
      expect(fixture.calls.every(path => path.endsWith('/recordings/query') || path.endsWith('/recordings/transcript/query'))).toBe(true)
      expect(fixture.calls.filter(path => path.endsWith('/transcript/query')).length).toBeGreaterThan(4)
      expect(profiles).not.toHaveBeenCalled()
    } finally { await fixture.close() }
  })

  it('opens Explore evidence on the original ASR source and rejects mismatched anchors', async () => {
    const fixture = await speakerCacheFixture()
    const date = new Date(2026, 7, 12).getTime(), start = date + 9 * 3600000
    fixture.state.ownerRecordings = [{startAt: start, items: [{text: '系统原文', start: 1000, end: 2000}], enhanced: [{text:'生日是十月二十八日', start:1000, end:2000}]}]
    const owner = { container_id: recordingId, child_id: childId, item_ordinal: 0, start_at: start + 1000, transcript_source: 'doubao' }
    try {
      const source = await fixture.service.exploreRecordingEvidence(owner, '十月二十八日')
      expect(source.dateStamp).toBe(date)
      expect(source.items).toMatchObject([{ text: '生日是十月二十八日', transcriptSource: 'doubao' }])
      expect(source.segment).toBeUndefined()
      expect(source.playbackTargets?.[0]?.item).toMatchObject({text:'系统原文',transcriptSource:'system'})
      await expect(fixture.service.exploreRecordingEvidence({...owner, transcript_source:'system'}, '十月二十八日')).rejects.toThrow('原转写已更新')
      await expect(fixture.service.exploreRecordingEvidence({...owner, child_id:'wrong'}, '十月二十八日')).rejects.toThrow('原转写已更新')
      await expect(fixture.service.exploreRecordingEvidence({...owner, start_at:start+5000}, '十月二十八日')).rejects.toThrow('原转写已更新')
    } finally { await fixture.close() }
  })

  it('validates original civil windows and retains them for transcript and version reads', async () => {
    const fixture = await speakerCacheFixture()
    const window = { date: '2026-03-08', timeZone: 'America/New_York', dateStamp: Date.parse('2026-03-08T00:00:00-05:00'), endStamp: Date.parse('2026-03-09T00:00:00-04:00') }
    try {
      const browserDate = Date.parse('2026-03-08T00:00:00+09:00')
      const day = await fixture.service.recordingDay(browserDate, undefined, window)
      expect(day.dateStamp).toBe(browserDate)
      const requests = (fixture.fetchImpl as ReturnType<typeof vi.fn>).mock.calls.map(([url, init]) => ({ path: new URL(String(url)).pathname, body: JSON.parse(String(init?.body ?? '{}')) }))
      expect(requests.find(call => call.path.endsWith('/recordings/query'))?.body).toMatchObject({ start_at: window.dateStamp, end_at: window.endStamp })
      expect(requests.filter(call => call.path.endsWith('/list-timeline-by-range')).map(call => call.body)).toEqual([1, 2].map(kind => ({ from_stamp: window.dateStamp, to_stamp: window.endStamp, date_stamp: window.dateStamp, kind })).reverse())
      for (const invalid of [{ ...window, timeZone: 'invalid-zone' }, { ...window, endStamp: window.dateStamp + 86400_000 }]) {
        await expect(fixture.service.recordingDay(window.dateStamp, undefined, invalid)).rejects.toMatchObject({ code: 'recording-window-invalid' })
      }
    } finally { await fixture.close() }
  })

  it('carries the original DST window across sealed continuations and refreshes', async () => {
    const fixture = await speakerCacheFixture()
    const window = { date: '2026-03-08', timeZone: 'America/New_York', dateStamp: Date.parse('2026-03-08T00:00:00-05:00'), endStamp: Date.parse('2026-03-09T00:00:00-04:00') }
    const browserDate = Date.parse('2026-03-08T00:00:00+09:00')
    const items = Array.from({ length: 250 }, (_, i) => ({ start: i * 1000, end: (i + 1) * 1000, text: `通知晚间 ${i}` }))
    fixture.state.ownerRecordings = [{ startAt: window.endStamp - 3600_000, items }]
    try {
      const first = await fixture.service.recordingTranscriptPage(browserDate, { window })
      expect(first.nextCursor).not.toBe('')
      expect(first.window).toEqual(window)
      const complete = await readCompleteRecordingTranscript(first, cursor => fixture.service.recordingTranscriptPage(browserDate, { cursor }))
      expect(complete.items.map(item => item.text)).toEqual(items.map(item => item.text))
      const refreshed = await fixture.service.recordingTranscriptPage(browserDate, { window: complete.window })
      expect(refreshed.viewRef).toBe(first.viewRef)
      const differentWindow = { date: '2026-03-08', timeZone: 'Asia/Tokyo', dateStamp: browserDate, endStamp: browserDate + 86400_000 }
      await expect(fixture.service.recordingTranscriptPage(browserDate, { cursor: first.nextCursor, window: differentWindow })).rejects.toMatchObject({ code: 'recording-cursor-invalid' })
      const reads = (fixture.fetchImpl as ReturnType<typeof vi.fn>).mock.calls.filter(([url]) => String(url).endsWith('/recordings/query')).map(([, init]) => JSON.parse(String(init?.body)))
      expect(reads.length).toBeGreaterThan(1)
      expect(reads.every(body => body.start_at === window.dateStamp && body.end_at === window.endStamp)).toBe(true)
    } finally { await fixture.close() }
  })

  it.each([['item', false], ['speaker', false], ['item', true], ['speaker', true]] as const)('keeps the notification civil day during speaker %s edits (different browser zone=%s)', async (scope, differentBrowserZone) => {
    const fixture = await speakerCacheFixture()
    const window = { date: '2026-03-08', timeZone: 'America/New_York', dateStamp: Date.parse('2026-03-08T00:00:00-05:00'), endStamp: Date.parse('2026-03-09T00:00:00-04:00') }
    const browserDate = differentBrowserZone ? Date.parse('2026-03-08T00:00:00+09:00') : new Date(2026, 2, 8).getTime()
    const start = window.endStamp - 3600_000 // Outside the browser's March 8, inside the original DST day.
    fixture.state.ownerRecordings = [{startAt:start,items:[{start:1000,end:2000,text:'通知日的晚间录音'}]}]
    try {
      const day = await fixture.service.recordingDay(browserDate, undefined, window)
      expect(day.transcript.items).toHaveLength(1)
      const options = await fixture.service.recordingSpeakerOptions()
      const result = await fixture.service.assignRecordingSpeaker({ itemRef: day.transcript.items[0]!.itemRef, speakerRef: options[0]!.speakerRef, scope })
      expect(result).toMatchObject({ scope, changedItems: 1, day: { dateStamp: browserDate, transcript: { items: [expect.objectContaining({ text: '通知日的晚间录音' })] } } })
      const requests = (fixture.fetchImpl as ReturnType<typeof vi.fn>).mock.calls.map(([url, init]) => ({ path: new URL(String(url)).pathname, body: JSON.parse(String(init?.body ?? '{}')) }))
      const reads = requests.filter(call => call.path.endsWith('/recordings/query'))
      expect(reads.length).toBeGreaterThan(0)
      expect(reads.every(call => call.body.start_at === window.dateStamp && call.body.end_at === window.endStamp)).toBe(true)
      expect(requests.some(call => call.path.endsWith(scope === 'item' ? '/recordings/transcript/speaker/assign' : '/recordings/speakers/bind'))).toBe(true)
      // Refreshed items retain the same scope for a subsequent edit too.
      await expect(fixture.service.assignRecordingSpeaker({ itemRef: result.day.transcript.items[0]!.itemRef, speakerRef: options[0]!.speakerRef, scope })).resolves.toMatchObject({ changedItems: 1 })
    } finally { await fixture.close() }
  })

  it('enriches only requested speaker IDs through existing public profiles, with no contact or presence scan', async () => {
    const profiles = vi.fn(async () => new Map([[7, { userId: 7, displayName: '同名', nickname: '同名', avatarUrl: 'https://avatar.test/7' }]]))
    const seal = vi.fn(async (viewer: number, user: number) => `sealed-${viewer}-${user}`)
    const contacts = vi.fn(async () => [])
    const fixture = await speakerCacheFixture({ profile: { publicProfileSummariesByUserIds: profiles, sealProfileImageRef: seal }, userCandidates: { listRecordingSpeakerUsers: contacts } })
    try {
      fixture.state.rows = [
        { speaker_id: 'selected', nick_name: '同名', ref_usr_id: 7 },
        { speaker_id: 'other', nick_name: '同名', ref_usr_id: 8 },
        { speaker_id: 'manual', nick_name: '同名' },
      ]
      expect(await fixture.service.directorySpeakerAvatars(['selected', 'manual', 'unknown'], 42)).toEqual(new Map([['selected', 'sealed-42-7']]))
      expect(profiles).toHaveBeenCalledWith([7], expect.objectContaining({ userId: 42 }), undefined, undefined, 'background-read')
      expect(seal).toHaveBeenCalledWith(42, 7)
      expect(contacts).not.toHaveBeenCalled()
      expect(fixture.calls).toEqual(['/api/v1/audio/get-speaker-ls'])
      await expect(fixture.service.directorySpeakerAvatars(['selected'], 999)).rejects.toMatchObject({ code: 'recording-ref-account-mismatch' })
    } finally { await fixture.close() }
  })

  it('does not cache profile failure as absent avatars and rejects an account switch during enrichment', async () => {
    const profiles = vi.fn().mockRejectedValueOnce(new Error('offline'))
    const fixture = await speakerCacheFixture({ profile: { publicProfileSummariesByUserIds: profiles, sealProfileImageRef: async () => 'sealed' } })
    try {
      fixture.state.rows = [{ speaker_id: 'speaker', nick_name: '甲', ref_usr_id: 7 }]
      await expect(fixture.service.directorySpeakerAvatars(['speaker'], 42)).rejects.toThrow('offline')
      profiles.mockImplementationOnce(async () => {
        await fixture.runtime.writeSession({ userId: 43, accessToken: 'other', refreshToken: 'other' })
        return new Map([[7, { userId: 7, displayName: '甲', nickname: '甲', avatarUrl: 'https://avatar.test/7' }]])
      })
      await expect(fixture.service.directorySpeakerAvatars(['speaker'], 42)).rejects.toMatchObject({ code: 'recording-speaker-context-changed' })
    } finally { await fixture.close() }
  })

  it('restores persisted candidates in a new service without calling Audio or recommendations', async () => {
    const fixture = await speakerCacheFixture()
    try {
      expect(await fixture.service.cachedRecordingSpeakerOptions()).toBeNull()
      const options = await fixture.service.recordingSpeakerOptions()
      const restored = new RecordingService(fixture.runtime, dependencies())
      fixture.calls.length = 0
      expect(await restored.cachedRecordingSpeakerOptions()).toEqual(options)
      expect(fixture.calls).toEqual([])
      restored.dispose()
      await fixture.runtime.writeSession({ userId: 43, accessToken: 'new', refreshToken: 'new' })
      expect(await fixture.service.cachedRecordingSpeakerOptions()).toBeNull()
    } finally { await fixture.close() }
  })

  it('joins presence stats by an opaque speaker option key and rejects incomplete data', async () => {
    const fixture = await speakerCacheFixture()
    try {
      const [speaker] = await fixture.service.recordingSpeakerOptions()
      const result = await fixture.service.recordingSpeakerPresence()
      expect(result.state).toBe('fresh')
      expect(result.scope).toBe('all-history')
      expect(result.items).toEqual([{ optionKey: speaker!.optionKey, dayCount: 3, lastSeenAt: 1_780_000_000_000 }])
      expect(JSON.stringify(result)).not.toContain('speaker_id')
      expect(fixture.calls.some(path => path.endsWith('/speaker-presence/list'))).toBe(true)
      fixture.state.presence.items.push({ speaker_id: '', day_count: 0, last_seen_at: 0 })
      await expect(fixture.service.recordingSpeakerPresence()).rejects.toThrow('响应无效')
    } finally { await fixture.close() }
  })

  it('reports a missing backend instead of scanning seven days', async () => {
    const fixture = await speakerCacheFixture()
    try {
      fixture.state.presenceMissing = true
      await expect(fixture.service.recordingSpeakerPresence()).rejects.toThrow()
      expect(fixture.calls.some(path => path.endsWith('/one-day-trans') || path.endsWith('/get-calender-summary'))).toBe(false)
    } finally { await fixture.close() }
  })

  it('reads full-history members with opaque identities and expected version', async () => {
    const fixture = await speakerCacheFixture()
    try {
      const [speaker] = await fixture.service.recordingSpeakerOptions()
      fixture.state.members = { state: 'fresh', version: 'v1', items: [{ speaker_id: 'speaker', day_count: 2, last_seen_at: 1780000000000 }], members: [{ identity_key: 'inner:private-id', token: '12', day_count: 2, last_seen_at: 1780000000000 }] }
      const result = await fixture.service.recordingSpeakerMembers(speaker!.speakerRef, undefined, 'v1')
      expect(result).toMatchObject({ state: 'fresh', scope: 'all-history', version: 'v1', dayCount: 2, items: [{token:'12',dayCount:2}] })
      expect(result.items[0]?.identityKey).toBeTruthy()
      expect(JSON.stringify(result)).not.toContain('private-id')
      const call = fixture.fetchImpl.mock.calls.find(([url]) => String(url).endsWith('/speaker-presence/detail'))
      expect(JSON.parse(String(call?.[1]?.body))).toEqual({speaker_id:'speaker',expected_version:'v1'})
      expect(fixture.calls.some(path => path.endsWith('/one-day-trans') || path.endsWith('/get-calender-summary'))).toBe(false)
      await fixture.runtime.writeSession({userId:43,accessToken:'other',refreshToken:'other'})
      await expect(fixture.service.recordingSpeakerMembers(speaker!.speakerRef)).rejects.toThrow()
    } finally { await fixture.close() }
  })

  it('rejects malformed detail counts and never interprets invalid members as an empty result', async () => {
    const fixture = await speakerCacheFixture()
    try {
      const [speaker] = await fixture.service.recordingSpeakerOptions()
      for (const invalid of [
        { items: [{ speaker_id: 'speaker', day_count: -1, last_seen_at: 1 }] },
        { items: [], members: {} },
        { items: [], members: [{ identity_key: 'inner:1', token: '1', day_count: 1, last_seen_at: 1 }] },
      ]) {
        fixture.state.members = { state: 'fresh', version: 'v1', ...invalid }
        await expect(fixture.service.recordingSpeakerMembers(speaker!.speakerRef)).rejects.toThrow('响应无效')
      }
    } finally { await fixture.close() }
  })

  it('suppresses partial numbers for all non-fresh states', async () => {
    const fixture = await speakerCacheFixture()
    try {
      for (const state of ['building','stale','failed']) {
        fixture.state.presence.state = state
        expect((await fixture.service.recordingSpeakerPresence()).items).toEqual([])
      }
    } finally { await fixture.close() }
  })

  it('rejects late restoration across an account switch back to the original account', async () => {
    const fixture = await speakerCacheFixture()
    try {
      const options = await fixture.service.recordingSpeakerOptions()
      let finish!: (value: typeof options) => void
      vi.spyOn(fixture.database, 'readRecordingSpeakerCache').mockImplementationOnce(() => new Promise(resolve => { finish = resolve }))
      const pending = fixture.service.cachedRecordingSpeakerOptions()
      await vi.waitFor(() => expect(finish).toBeTypeOf('function'))
      await fixture.runtime.writeSession({ userId: 43, accessToken: 'other', refreshToken: 'other' })
      await fixture.runtime.writeSession({ userId: 42, accessToken: 'access', refreshToken: 'refresh' })
      finish(options)
      await expect(pending).rejects.toMatchObject({ code: 'recording-speaker-context-changed' })
    } finally { await fixture.close() }
  })

  it('keeps one stable candidate for linked identities without merging namesakes', async () => {
    const fixture = await speakerCacheFixture()
    try {
      fixture.state.rows = [
        { speaker_id: 'z', reference: speakerReference, nick_name: '甲' },
        { speaker_id: 'b', reference: 'speaker:cccccccccccccccc', nick_name: '甲' },
        { speaker_id: 'a', reference: speakerReference, nick_name: '甲' },
      ]
      fixture.state.ownerRecordings = [{startAt:3600000, items:[{text:'内容', start:1000, end:2000, edit:{s:1000,e:2000,revision:recordingRevision,source_number:1,assignment_number:1,formal_speaker_uid:'345678901234567890123456'}}]}]
      const first = await fixture.service.recordingSpeakerOptions()
      expect(first).toHaveLength(2)
      expect(first[0]!.optionKey).not.toBe(first[1]!.optionKey)
      fixture.state.rows.reverse()
      const reordered = await fixture.service.recordingSpeakerOptions()
      expect(reordered.map(candidate => candidate.optionKey)).toEqual(first.map(candidate => candidate.optionKey))
      const day = await fixture.service.recordingDay(new Date(1970, 0, 1).getTime())
      expect(day.transcript.items[0]!.assignedSpeakerOptionKey).toBe(first[0]!.optionKey)
      await fixture.service.assignRecordingSpeaker({ itemRef: day.transcript.items[0]!.itemRef, speakerRef: first[0]!.speakerRef, scope: 'item' })
      const write = fixture.fetchImpl.mock.calls.find(([, init]) => String(init?.body).includes('target_speaker_uid'))
      expect(JSON.parse(String(write?.[1]?.body)).target_speaker_uid).toBe('a')
    } finally { await fixture.close() }
  })

  it('replaces persistent candidates with the fresh owner result including an empty directory', async () => {
    const fixture = await speakerCacheFixture()
    try {
      await fixture.service.recordingSpeakerOptions()
      fixture.state.rows = []
      await fixture.service.recordingSpeakerOptions()
      expect(await fixture.service.cachedRecordingSpeakerOptions()).toEqual([])
    } finally { await fixture.close() }
  })

  it('keeps owner reads usable on disk failures and preserves the old cache on remote failure', async () => {
    const fixture = await speakerCacheFixture()
    try {
      const options = await fixture.service.recordingSpeakerOptions()
      const read = vi.spyOn(fixture.database, 'readRecordingSpeakerCache').mockRejectedValueOnce(new Error('disk'))
      expect(await fixture.service.cachedRecordingSpeakerOptions()).toBeNull()
      read.mockRestore()
      vi.spyOn(fixture.database, 'writeRecordingSpeakerCache').mockRejectedValueOnce(new Error('disk'))
      expect(await fixture.service.recordingSpeakerOptions()).toHaveLength(1)
      vi.spyOn(fixture.runtime, 'authenticatedAudioPost').mockRejectedValueOnce(new Error('offline'))
      await expect(fixture.service.recordingSpeakerOptions()).rejects.toThrow('offline')
      expect(await fixture.service.cachedRecordingSpeakerOptions()).toEqual(options)
    } finally { await fixture.close() }
  })

  it('does not overwrite a complete persistent directory when optional user candidates fail', async () => {
    const fixture = await speakerCacheFixture()
    const users = vi.fn().mockResolvedValueOnce([{ userId: 77, label: '乙' }]).mockRejectedValueOnce(new Error('contacts offline'))
    const service = new RecordingService(fixture.runtime, dependencies(gatewayNoop(), { userCandidates: { listRecordingSpeakerUsers: users } }))
    try {
      const complete = await service.recordingSpeakerOptions()
      expect(complete).toHaveLength(2)
      expect(await service.recordingSpeakerOptions()).toHaveLength(1)
      expect(await service.cachedRecordingSpeakerOptions()).toEqual(complete)
    } finally { service.dispose(); await fixture.close() }
  })

  it('rejects a deleted cached speaker before making any assignment write', async () => {
    const fixture = await speakerCacheFixture()
    try {
      const [candidate] = await fixture.service.recordingSpeakerOptions()
      const day = await fixture.service.recordingDay(new Date(1970, 0, 1).getTime())
      fixture.state.rows = []
      await expect(fixture.service.assignRecordingSpeaker({ itemRef: day.transcript.items[0]!.itemRef,
        speakerRef: candidate!.speakerRef, scope: 'item' })).rejects.toMatchObject({ code: 'recording-speaker-target-missing' })
      expect(fixture.calls.some(path => path.endsWith('/recordings/transcript/speaker/assign'))).toBe(false)
      expect(await fixture.service.cachedRecordingSpeakerOptions()).toBeNull()
    } finally { await fixture.close() }
  })

  it('invalidates persistent data even when creation is followed by an unknown assignment result', async () => {
    const fixture = await speakerCacheFixture()
    try {
      await fixture.service.recordingSpeakerOptions()
      const day = await fixture.service.recordingDay(new Date(1970, 0, 1).getTime())
      fixture.state.failWrite = true
      await expect(fixture.service.assignRecordingSpeaker({ itemRef: day.transcript.items[0]!.itemRef,
        newSpeakerName: '新说话人', scope: 'item' })).rejects.toThrow()
      expect(fixture.calls.filter(path => path.endsWith('/speakers/create-idempotent'))).toHaveLength(1)
      expect(fixture.calls.filter(path => path.endsWith('/recordings/transcript/speaker/assign'))).toHaveLength(1)
      expect(await fixture.service.cachedRecordingSpeakerOptions()).toBeNull()
    } finally { await fixture.close() }
  })

  it('does not persist a read started before an intervening mutation', async () => {
    const fixture = await speakerCacheFixture()
    try {
      let finish!: (value: Record<string, unknown>) => void
      vi.spyOn(fixture.runtime, 'authenticatedAudioPost').mockImplementationOnce(() => new Promise(resolve => { finish = resolve }))
      const pending = fixture.service.recordingSpeakerOptions()
      await vi.waitFor(() => expect(finish).toBeTypeOf('function'))
      await expect(fixture.service.assignRecordingSpeaker({ itemRef: 'invalid', newSpeakerName: '甲', scope: 'item' })).rejects.toThrow()
      finish({ spk_ls: fixture.state.rows })
      await expect(pending).rejects.toMatchObject({ code: 'recording-speaker-context-changed' })
      expect(await fixture.service.cachedRecordingSpeakerOptions()).toBeNull()
    } finally { await fixture.close() }

  })

  function oneSecondMonoWav(): Buffer {
    const sampleRate = 8_000
    const dataSize = sampleRate * 2
    const bytes = Buffer.alloc(44 + dataSize)
    bytes.write('RIFF', 0); bytes.writeUInt32LE(36 + dataSize, 4); bytes.write('WAVE', 8)
    bytes.write('fmt ', 12); bytes.writeUInt32LE(16, 16); bytes.writeUInt16LE(1, 20)
    bytes.writeUInt16LE(1, 22); bytes.writeUInt32LE(sampleRate, 24); bytes.writeUInt32LE(sampleRate * 2, 28)
    bytes.writeUInt16LE(2, 32); bytes.writeUInt16LE(16, 34); bytes.write('data', 36)
    bytes.writeUInt32LE(dataSize, 40)
    return bytes
  }

  it.each([false, true])('starts summary generation with the desktop transcript contract (original window=%s)', async (originalWindow) => {
    const sessions: ArkmeSessionStore = {
      async read() { return { userId: 42, accessToken: 'access', refreshToken: 'refresh' } },
      async write() {}, async delete() {},
    }
    const window = originalWindow ? { date: '2026-03-08', timeZone: 'America/New_York', dateStamp: Date.parse('2026-03-08T00:00:00-05:00'), endStamp: Date.parse('2026-03-09T00:00:00-04:00') } : undefined
    const dayStart = window?.dateStamp ?? new Date(2026, 7, 31).getTime()
    const requests: Array<{ path: string; body: Record<string, unknown> }> = []
    const fetchImpl = vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
      const path = new URL(typeof input === 'string' || input instanceof URL ? input : input.url).pathname
      const body = JSON.parse(String(init?.body ?? '{}')) as Record<string, unknown>
      requests.push({ path, body })
      let data: Record<string, unknown> = {}
      data = recordingOwnerResponse(path, body, [{ startAt: dayStart + 14 * 3_600_000, duration: 5_000,
        items: [{ text: '完成方案评审', start: 0, end: 5_000, event: '工作' }],
      }]) ?? data
      if (path.endsWith('/get-speaker-ls')) data = {
        spk_ls: [{ speaker_id: 'speaker-secret', reference: speakerReference, nick_name: '我', ref_usr_id: 42 }],
      }
      if (path.endsWith('/summary/create')) data = { summary_id: 'summary-opaque', flag: 1 }
      if (path.endsWith('/list-timeline-by-range')) data = {
        audio_summary_ls: [{ id: 'summary-opaque', kind: 1, status: 1, create_at: Date.now() }],
      }
      return new Response(JSON.stringify({ code: 200, data }), {
        status: 200, headers: { 'content-type': 'application/json' },
      })
    }) as typeof fetch
    const service = new RecordingService(
      new ServiceRuntime(config, sessions, { async uniqueCode() { return 'device-secret' } } as StateStore, fetchImpl),
      dependencies(),
    )

    await expect(service.generateRecordingProjection(dayStart, 'timeline', 'dashscope/qwen3-max', undefined, window)).resolves.toMatchObject({
      state: 'processing', items: [expect.objectContaining({ id: 'summary-opaque', status: 'processing' })],
    })
    const create = requests.find(request => request.path.endsWith('/summary/create'))
    const timezoneOffset = window ? -5 * 3600_000 : -new Date(dayStart).getTimezoneOffset() * 60_000
    expect(create?.body).toMatchObject({
      date_stamp: dayStart,
      // JSON serialization normalizes UTC's negative zero to positive zero.
      tz_offset: timezoneOffset === 0 ? 0 : timezoneOffset,
      from_stamp: dayStart + 14 * 3_600_000,
      to_stamp: dayStart + 14 * 3_600_000 + 5_000,
      model_type: 1,
      prompt_ver: 1,
      route_key: 'dashscope/qwen3-max',
      kind: 1,
    })
    if (window) {
      expect(create?.body.transcripts).toContain('2026-03-08 15:00:00')
      expect(create?.body).toMatchObject({ time_zone: window.timeZone, day_end_stamp: window.endStamp })
    }
    expect(create?.body.transcripts).toContain('说话人：我')
    expect(create?.body.transcripts).toContain('其中，我是我自己')
    expect(JSON.stringify(create?.body)).not.toContain('session-secret')
    expect(JSON.stringify(create?.body)).not.toContain('child-secret')
    expect(JSON.stringify(create?.body)).not.toContain('speaker-secret')
  })

  it('does not create summary data while the selected day has no completed transcript', async () => {
    const sessions: ArkmeSessionStore = {
      async read() { return { userId: 42, accessToken: 'access', refreshToken: 'refresh' } },
      async write() {}, async delete() {},
    }
    const dayStart = new Date(2026, 7, 31).getTime()
    const paths: string[] = []
    const fetchImpl = vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
      const path = new URL(typeof input === 'string' || input instanceof URL ? input : input.url).pathname
      paths.push(path)
      const body = JSON.parse(String(init?.body ?? '{}')) as Record<string, unknown>
      const data = recordingOwnerResponse(path, {}, []) ?? { spk_ls: [] }
      return new Response(JSON.stringify({ code: 200, data }), {
        status: 200, headers: { 'content-type': 'application/json' },
      })
    }) as typeof fetch
    const service = new RecordingService(
      new ServiceRuntime(config, sessions, { async uniqueCode() { return 'device-secret' } } as StateStore, fetchImpl),
      dependencies(),
    )

    await expect(service.generateRecordingProjection(dayStart, 'summary')).rejects.toMatchObject({
      code: 'recording-generation-transcript-empty', retryable: false,
    })
    expect(paths.some(path => path.endsWith('/summary/create'))).toBe(false)
  })

  it('generates from completed transcript items while another Audio child is still transcribing', async () => {
    const sessions: ArkmeSessionStore = {
      async read() { return { userId: 42, accessToken: 'access', refreshToken: 'refresh' } },
      async write() {}, async delete() {},
    }
    const dayStart = new Date(2026, 7, 31).getTime()
    const paths: string[] = []
    const fetchImpl = vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
      const path = new URL(typeof input === 'string' || input instanceof URL ? input : input.url).pathname
      paths.push(path)
      const body = JSON.parse(String(init?.body ?? '{}')) as Record<string, unknown>
      let data: Record<string, unknown> = {}
      data = recordingOwnerResponse(path, body, [{ startAt: dayStart, duration: 120_000,
        items: [{ text: '已经完成的转写', start: 0, end: 5_000 }], coverage: { processing_count: 1 },
      }]) ?? data
      if (path.endsWith('/get-speaker-ls')) data = {
        spk_ls: [{ speaker_id: 'speaker', reference: speakerReference, nick_name: '我', ref_usr_id: 42 }],
      }
      if (path.endsWith('/summary/create')) data = { summary_id: 'summary-partial', flag: 1 }
      if (path.endsWith('/list-timeline-by-range')) data = {
        audio_summary_ls: [{ id: 'summary-partial', kind: 2, status: 1, create_at: Date.now() }],
      }
      return new Response(JSON.stringify({ code: 200, data }), {
        status: 200, headers: { 'content-type': 'application/json' },
      })
    }) as typeof fetch
    const service = new RecordingService(
      new ServiceRuntime(config, sessions, { async uniqueCode() { return 'device-secret' } } as StateStore, fetchImpl),
      dependencies(),
    )

    await expect(service.generateRecordingProjection(dayStart, 'summary')).resolves.toMatchObject({
      state: 'processing', items: [expect.objectContaining({ id: 'summary-partial' })],
    })
    expect(paths.filter(path => path.endsWith('/summary/create'))).toHaveLength(1)
  })

  it('rejects an invalid Audio summary route before reading or writing owner data', async () => {
    const sessions: ArkmeSessionStore = {
      async read() { return { userId: 42, accessToken: 'access', refreshToken: 'refresh' } },
      async write() {}, async delete() {},
    }
    const fetchImpl = vi.fn(async () => new Response('{}')) as typeof fetch
    const service = new RecordingService(
      new ServiceRuntime(config, sessions, { async uniqueCode() { return 'device-secret' } } as StateStore, fetchImpl),
      dependencies(),
    )

    await expect(service.generateRecordingProjection(new Date(2026, 7, 31).getTime(), 'summary', 'x'.repeat(257)))
      .rejects.toMatchObject({ code: 'recording-summary-model-route-invalid', retryable: false })
    expect(fetchImpl).not.toHaveBeenCalled()
  })

  it('keeps Audio summary model configuration distinct from other product model lists', async () => {
    const sessions: ArkmeSessionStore = {
      async read() { return { userId: 42, accessToken: 'access', refreshToken: 'refresh' } },
      async write() {}, async delete() {},
    }
    const requests: Array<{ path: string; body: Record<string, unknown> }> = []
    const fetchImpl = vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
      const path = new URL(typeof input === 'string' || input instanceof URL ? input : input.url).pathname
      requests.push({ path, body: JSON.parse(String(init?.body ?? '{}')) as Record<string, unknown> })
      const data = path.endsWith('/model-config/list') ? {
        item: {
          default_route_key: 'dashscope/qwen3-max', effective_route_key: 'dashscope/glm-5',
          personal_route_key: 'dashscope/glm-5',
          allowed_route_options: [
            { route_key: 'dashscope/qwen3-max', provider: 'dashscope', model_key: 'qwen3-max', display_name: 'Qwen3 Max' },
            { route_key: 'dashscope/glm-5', provider: 'dashscope', model_key: 'glm-5', display_name: 'GLM-5' },
          ],
        },
      } : {}
      return new Response(JSON.stringify({ code: 200, data }), {
        status: 200, headers: { 'content-type': 'application/json' },
      })
    }) as typeof fetch
    const service = new RecordingService(
      new ServiceRuntime(config, sessions, { async uniqueCode() { return 'device-secret' } } as StateStore, fetchImpl),
      dependencies(),
    )

    await expect(service.recordingSummaryModelConfig()).resolves.toEqual({
      defaultRouteKey: 'dashscope/qwen3-max', effectiveRouteKey: 'dashscope/glm-5',
      personalRouteKey: 'dashscope/glm-5',
      options: [
        { routeKey: 'dashscope/qwen3-max', provider: 'dashscope', modelKey: 'qwen3-max', displayName: 'Qwen3 Max', available:false, unavailableReason:'catalog_unavailable' },
        { routeKey: 'dashscope/glm-5', provider: 'dashscope', modelKey: 'glm-5', displayName: 'GLM-5', available:false, unavailableReason:'catalog_unavailable' },
      ],
    })
    await expect(service.setRecordingSummaryModelRoute(' dashscope/qwen3-max ')).resolves.toEqual({
      effectiveRouteKey: 'dashscope/qwen3-max',
    })
    expect(requests.at(-1)).toEqual({
      path: '/api/v1/audio-summary/model-config/set', body: { route_key: 'dashscope/qwen3-max', kind:2 },
    })
  })

  it('keeps an accepted generation in processing when the immediate owner projection refresh fails', async () => {
    const sessions: ArkmeSessionStore = {
      async read() { return { userId: 42, accessToken: 'access', refreshToken: 'refresh' } },
      async write() {}, async delete() {},
    }
    const dayStart = new Date(2026, 7, 31).getTime()
    const fetchImpl = vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
      const path = new URL(typeof input === 'string' || input instanceof URL ? input : input.url).pathname
      if (path.endsWith('/list-timeline-by-range')) return new Response('upstream unavailable', { status: 503 })
      let data: Record<string, unknown> = {}
      data = recordingOwnerResponse(path, JSON.parse(String(init?.body ?? '{}')), [{ startAt: dayStart, duration: 5_000,
        items: [{ text: '完成评审', start: 0, end: 5_000 }],
      }]) ?? data
      if (path.endsWith('/get-speaker-ls')) data = { spk_ls: [{ speaker_id: 'speaker', reference: speakerReference, nick_name: '我', ref_usr_id: 42 }] }
      if (path.endsWith('/summary/create')) data = { summary_id: 'accepted-summary', flag: 1 }
      return new Response(JSON.stringify({ code: 200, data }), {
        status: 200, headers: { 'content-type': 'application/json' },
      })
    }) as typeof fetch
    const service = new RecordingService(
      new ServiceRuntime(config, sessions, { async uniqueCode() { return 'device-secret' } } as StateStore, fetchImpl),
      dependencies(),
    )

    await expect(service.generateRecordingProjection(dayStart, 'summary')).resolves.toEqual({
      state: 'processing', items: [], message: '内容仍在生成',
    })
  })

  it('projects an Audio owner child awaiting ASR as processing instead of an empty day', async () => {
    const sessions: ArkmeSessionStore = {
      async read() { return { userId: 42, accessToken: 'access', refreshToken: 'refresh' } },
      async write() {}, async delete() {},
    }
    const dayStart = new Date(2026, 7, 31).getTime()
    const fetchImpl = vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
      const path = new URL(typeof input === 'string' || input instanceof URL ? input : input.url).pathname
      const data = recordingOwnerResponse(path, JSON.parse(String(init?.body ?? '{}')), [{ startAt: dayStart, duration: 60_000,
        items: [], coverage: { processing_count: 1 },
      }]) ?? { spk_ls: [] }
      return new Response(JSON.stringify({ code: 200, data }), {
        status: 200, headers: { 'content-type': 'application/json' },
      })
    }) as typeof fetch
    const service = new RecordingService(
      new ServiceRuntime(config, sessions, { async uniqueCode() { return 'device-secret' } } as StateStore, fetchImpl),
      dependencies(),
    )

    await expect(service.recordingTranscript(dayStart)).resolves.toMatchObject({
      state: 'processing',
      items: [],
      message: '音频文字正在导入&转写中',
      identityCoverage: 'complete',
      totalDurationMillis: 60_000,
      processingCount: 1,
    })
  })

  it('projects a fully silent owner recording to browser-safe day coverage before ASR exists', async () => {
    const fixture = await speakerCacheFixture()
    const dayStart = new Date(2026, 8, 18).getTime()
    try {
      vi.mocked(fixture.fetchImpl).mockImplementation(async (input, init) => {
        const path = new URL(typeof input === 'string' || input instanceof URL ? input : input.url).pathname
        const data = recordingOwnerResponse(path, JSON.parse(String(init?.body ?? '{}')), [{startAt: dayStart + 8 * 3600000, duration: 12 * 3600000, items: []}]) ?? {spk_ls: []}
        return new Response(JSON.stringify({code:200,data}),{status:200})
      })
      const day = await fixture.service.recordingDay(dayStart)
      expect(day.transcript).toMatchObject({ state: 'empty', items: [], message: '已有录音，暂无转写内容' })
      expect(day.coverage).toEqual({ state: 'ready', intervals: [{ startAtMillis: dayStart + 8 * 3600000, endAtMillis: dayStart + 20 * 3600000, sourceLabel: '已同步录音', status: 'saved' }] })
      expect(JSON.stringify(day.coverage)).not.toContain('silent-secret')
    } finally { await fixture.close() }
  })

  it('returns owner storage on the bounded day read without old full-day payloads or private IDs',async()=>{
    const fixture=await speakerCacheFixture(), dayStart=new Date(2026,8,30).getTime()
    try {
      vi.mocked(fixture.fetchImpl).mockImplementation(async (input, init)=>{
        const path=new URL(typeof input==='string'||input instanceof URL?input:input.url).pathname
        const data=recordingOwnerResponse(path,JSON.parse(String(init?.body ?? '{}')),[{startAt:dayStart,items:[{text:'你好 🙂'}],
          storage:{bytes:124456,archive_bytes:123456,clip_bytes:1000,confirmed_count:1,pending_count:0,unknown_count:0}, asrInput:{duration_ms:5000,confirmed_count:1,pending_count:0,unknown_count:0,estimated_count:0}}]) ?? {spk_ls:[]}
        return new Response(JSON.stringify({code:200,data}),{status:200})
      })
      const day=await fixture.service.recordingDay(dayStart)
      expect(day.transcript.dailyMetrics).toMatchObject({storage:{bytes:124456,archiveBytes:123456,clipBytes:1000,state:'ready'},archiveBytes:124456,archiveState:'ready',confirmedCount:1,pendingCount:0,unknownCount:0,textCount:3,asrInputEstimatedCount:0,asrInputDurationMillis:5000,asrInputState:'ready',asrInputConfirmedCount:1,asrInputPendingCount:0,asrInputUnknownCount:0})
      expect(JSON.stringify(day.transcript.dailyMetrics)).not.toContain('secret')
      expect(fixture.fetchImpl.mock.calls.some(([input])=>String(input).includes('/one-day-trans'))).toBe(false)
    }finally{await fixture.close()}
  })

  it.each([
    ['2026-03-08T00:00:00-05:00','2026-03-09T00:00:00-04:00',23],
    ['2026-11-01T00:00:00-04:00','2026-11-02T00:00:00-05:00',25],
  ] as const)('requests the complete local day across DST: %s',async(start,end,hours)=>{
    vi.stubEnv('TZ','America/New_York')
    const fixture=await speakerCacheFixture(), dayStart=Date.parse(start), dayEnd=Date.parse(end)
    try {
      let observed=false
      fixture.fetchImpl.mockImplementation(async(input,init)=>{
        const path=new URL(typeof input==='string'||input instanceof URL?input:input.url).pathname
        const body=JSON.parse(String(init?.body ?? '{}'))
        if(path.endsWith('/recordings/query')) {observed=true;expect(body).toMatchObject({start_at:dayStart,end_at:dayEnd});expect(body.end_at-body.start_at).toBe(hours*3600000)}
        const data=recordingOwnerResponse(path,body,[{startAt:dayEnd-60000,duration:60000,items:[],asrInput:{duration_ms:60000,confirmed_count:1,pending_count:0,unknown_count:0,estimated_count:0}}])??{spk_ls:[]}
        return new Response(JSON.stringify({code:200,data}),{status:200})
      })
      expect((await fixture.service.recordingTranscript(dayStart)).dailyMetrics).toMatchObject({asrInputState:'ready',asrInputDurationMillis:60000})
      expect(observed).toBe(true)
    } finally {await fixture.close();vi.unstubAllEnvs()}
  })

  it('keeps system input metrics identical when switching to Doubao text',async()=>{
    const fixture=await speakerCacheFixture(),dayStart=new Date(2026,9,8).getTime()
    try {
      fixture.fetchImpl.mockImplementation(async(input,init)=>{
        const path=new URL(typeof input==='string'||input instanceof URL?input:input.url).pathname
        const data=recordingOwnerResponse(path,JSON.parse(String(init?.body ?? '{}')),[{startAt:dayStart,items:[],enhanced:[{text:'豆包文字'}],storage:{bytes:1234,confirmed_count:1,pending_count:0,unknown_count:0},asrInput:{duration_ms:8000,confirmed_count:1,pending_count:0,unknown_count:0,estimated_count:0}}])??{spk_ls:[]}
        return new Response(JSON.stringify({code:200,data}),{status:200})
      })
      const comparison=await fixture.service.recordingComparison(dayStart)
      expect(comparison.system.items).toEqual([])
      expect(comparison.doubao.items.map(item=>item.text)).toEqual(['豆包文字'])
      expect(comparison.system.dailyMetrics).toMatchObject({asrInputState:'ready',asrInputDurationMillis:8000,asrInputConfirmedCount:1,textCount:0})
      expect(comparison.doubao.dailyMetrics).toEqual({...comparison.system.dailyMetrics,textCount:4})
      expect(fixture.fetchImpl.mock.calls.some(([input])=>String(input).includes('/one-day-trans'))).toBe(false)
    }finally{await fixture.close()}
  })

  it.each([undefined,null,{duration_ms:-1,confirmed_count:1,pending_count:0,unknown_count:0,estimated_count:0}])('does not hide existing text or archive size when input telemetry is unavailable: %j',async asrInput=>{
    const fixture=await speakerCacheFixture(),dayStart=new Date(2026,9,8).getTime()
    try{
      fixture.fetchImpl.mockImplementation(async(input,init)=>{
        const path=new URL(typeof input==='string'||input instanceof URL?input:input.url).pathname
        const data=recordingOwnerResponse(path,JSON.parse(String(init?.body??'{}')),[{startAt:dayStart,items:[{text:'仍可读取'}],storage:{bytes:1234,confirmed_count:1,pending_count:0,unknown_count:0}}])??{spk_ls:[]}
        if(path.endsWith('/recordings/transcript/query'))data.asr_input=asrInput
        return new Response(JSON.stringify({code:200,data}),{status:200})
      })
      const day=await fixture.service.recordingDay(dayStart)
      expect(day.transcript.state).toBe('ready')
      expect(day.transcript.items.map(item=>item.text)).toEqual(['仍可读取'])
      expect(day.transcript.dailyMetrics).toMatchObject({archiveState:'ready',archiveBytes:1234,textCount:4,asrInputState:'unavailable',asrInputConfirmedCount:0})
    }finally{await fixture.close()}
  })

  it.each(['empty','failed'] as const)('distinguishes a confirmed empty day from a failed read: %s',async outcome=>{
    const fixture=await speakerCacheFixture(),dayStart=new Date(2026,9,8).getTime()
    try{
      fixture.fetchImpl.mockImplementation(async(input,init)=>{
        const path=new URL(typeof input==='string'||input instanceof URL?input:input.url).pathname
        if(path.endsWith('/recordings/query')&&outcome==='failed')throw new Error('audio unavailable')
        const data=recordingOwnerResponse(path,JSON.parse(String(init?.body??'{}')),[])??{spk_ls:[]}
        return new Response(JSON.stringify({code:200,data}),{status:200})
      })
      const day=await fixture.service.recordingDay(dayStart)
      if(outcome==='empty')expect(day.transcript.dailyMetrics).toMatchObject({asrInputState:'ready',asrInputDurationMillis:0})
      else{expect(day.transcript.state).toBe('error');expect(day.transcript.dailyMetrics).toBeUndefined()}
    }finally{await fixture.close()}
  })

  it('attributes timeline coverage and speech independently of who uploaded or spoke, retaining transcript access', async () => {
    const fixture = await speakerCacheFixture()
    const dayStart = new Date(2026, 8, 18).getTime(), hour = 3600000
    try {
      vi.mocked(fixture.fetchImpl).mockImplementation(async (input, init) => {
        const path = new URL(typeof input === 'string' || input instanceof URL ? input : input.url).pathname
        const data = recordingOwnerResponse(path, JSON.parse(String(init?.body ?? '{}')), [
          {id:'111111111111111111111111',memoryOwnerUserId:42,startAt:dayStart+8*hour,duration:hour,items:[{text:'own',speaker:{user_id:77}}]},
          {id:'222222222222222222222222',memoryOwnerUserId:99,startAt:dayStart+10*hour,duration:hour,items:[{text:'other',speaker:{user_id:42}}]},
          {id:'333333333333333333333333',memoryOwnerUserId:0,startAt:dayStart+12*hour,duration:hour,items:[{text:'unmarked',speaker:{user_id:42}}]},
        ]) ?? {spk_ls: []}
        return new Response(JSON.stringify({code:200,data}),{status:200})
      })
      const day = await fixture.service.recordingDay(dayStart)
      expect(day.coverage).toMatchObject({ state: 'ready', intervals: [{ startAtMillis: dayStart + 8 * hour, endAtMillis: dayStart + 9 * hour }] })
      expect(day.coverage?.intervals).toHaveLength(1)
      expect(JSON.stringify(day.coverage)).not.toContain('secret')
      expect(day.transcript.items.map(item => ({ own: item.recordingBelongsToViewer, self: item.isSelf }))).toEqual([
        { own: true, self: false }, { own: false, self: true }, { own: false, self: true },
      ])
    } finally { await fixture.close() }
  })

  it('rejects an account mismatch before accepting the Host-local file', async () => {
    const root = await mkdtemp(join(tmpdir(), 'arkme-recording-account-fence-'))
    const path = join(root, 'voice.upload')
    const bytes = oneSecondMonoWav()
    await writeFile(path, bytes)
    const sessions: ArkmeSessionStore = {
      async read() { return { userId: 77, accessToken: 'access', refreshToken: 'refresh' } },
      async write() {}, async delete() {},
    }
    const store = new ArkmeStateStore(root)
    const service = new RecordingService(new ServiceRuntime(config, sessions, store), dependencies())

    await expect(service.acceptRecordingImport(path, {
      fileName: 'voice.wav', mimeType: 'audio/wav', fileSize: bytes.length,
      sha256: 'a'.repeat(64), startAtMillis: 1_725_000_000_000, belongUserId: 42,
    }, 42)).rejects.toMatchObject({ code: 'recording-import-account-mismatch', retryable: true })
    await expect(store.listRecordingImportJobs(77)).resolves.toEqual([])
  })

  it('rechecks the account after local inspection before persisting an import job', async () => {
    const root = await mkdtemp(join(tmpdir(), 'arkme-recording-account-switch-'))
    let currentUserId = 42
    const sessions: ArkmeSessionStore = {
      async read() { return { userId: currentUserId, accessToken: 'access', refreshToken: 'refresh' } },
      async write() {}, async delete() {},
    }
    const store = new ArkmeStateStore(root)
    const service = new RecordingService(
      new ServiceRuntime(config, sessions, store),
      dependencies(gatewayNoop(), {
        recordingImportSource: {
          async inspect() {
            currentUserId = 77
            return { kind: 'wav' as const, durationMillis: 1_000 }
          },
          async discard() {},
        },
      }),
    )

    await expect(service.acceptRecordingImport('/private/voice.upload', {
      fileName: 'voice.wav', mimeType: 'audio/wav', fileSize: 16_044,
      sha256: 'a'.repeat(64), startAtMillis: 1_725_000_000_000, belongUserId: 42,
    }, 42)).rejects.toMatchObject({ code: 'recording-import-account-mismatch', retryable: true })
    await expect(store.listRecordingImportJobs(42)).resolves.toEqual([])
    await expect(store.listRecordingImportJobs(77)).resolves.toEqual([])
  })

  it('reports unresolved local jobs and Audio owner matches as separate duplicate sources during preflight', async () => {
    const root = await mkdtemp(join(tmpdir(), 'arkme-recording-preflight-'))
    const sessions: ArkmeSessionStore = {
      async read() { return { userId: 42, accessToken: 'access', refreshToken: 'refresh' } },
      async write() {}, async delete() {},
    }
    const store = new ArkmeStateStore(root)
    await store.putRecordingImportJob(42, {
      ...failedImportJob(1, Date.now()),
      fileName: 'local-pending.wav',
    })
    const gateway = gatewayNoop()
    gateway.findExistingFileNames = vi.fn(async () => ['audio-owner.wav'])
    const service = new RecordingService(new ServiceRuntime(config, sessions, store), dependencies(gateway))

    await expect(service.recordingImportPreflight([
      'new.wav', 'local-pending.wav', 'audio-owner.wav',
    ])).resolves.toEqual({
      duplicateFileNames: ['local-pending.wav', 'audio-owner.wav'],
    })
    expect(gateway.findExistingFileNames).toHaveBeenCalledWith({
      viewerUserId: 42,
      fileNames: ['new.wav', 'local-pending.wav', 'audio-owner.wav'],
    })
  })

  it('matches unresolved local file names using the desktop case-insensitive identity', async () => {
    const root = await mkdtemp(join(tmpdir(), 'arkme-recording-preflight-case-'))
    const sessions: ArkmeSessionStore = {
      async read() { return { userId: 42, accessToken: 'access', refreshToken: 'refresh' } },
      async write() {}, async delete() {},
    }
    const store = new ArkmeStateStore(root)
    await store.putRecordingImportJob(42, {
      ...failedImportJob(1, Date.now()),
      fileName: 'Meeting.WAV',
    })
    const service = new RecordingService(new ServiceRuntime(config, sessions, store), dependencies())

    await expect(service.recordingImportPreflight(['meeting.wav'])).resolves.toEqual({
      duplicateFileNames: ['meeting.wav'],
    })
  })

  it('delegates large desktop selections to the Audio owner port without rejecting valid files', async () => {
    const root = await mkdtemp(join(tmpdir(), 'arkme-recording-preflight-batches-'))
    const sessions: ArkmeSessionStore = {
      async read() { return { userId: 42, accessToken: 'access', refreshToken: 'refresh' } },
      async write() {}, async delete() {},
    }
    const gateway = gatewayNoop()
    gateway.findExistingFileNames = vi.fn(async () => ['recording-101.wav'])
    const service = new RecordingService(
      new ServiceRuntime(config, sessions, new ArkmeStateStore(root)),
      dependencies(gateway),
    )
    const fileNames = Array.from({ length: 101 }, (_, index) => `recording-${String(index + 1)}.wav`)

    await expect(service.recordingImportPreflight(fileNames)).resolves.toEqual({
      duplicateFileNames: ['recording-101.wav'],
    })
    expect(gateway.findExistingFileNames).toHaveBeenCalledOnce()
    expect(gateway.findExistingFileNames).toHaveBeenCalledWith({ viewerUserId: 42, fileNames })
  })

  it('accepts a Host-local file and exposes only an opaque import snapshot', async () => {
    const root = await mkdtemp(join(tmpdir(), 'arkme-recording-service-'))
    const path = join(root, 'voice.upload')
    const bytes = oneSecondMonoWav()
    await writeFile(path, bytes)
    const sessions: ArkmeSessionStore = {
      async read() { return { userId: 42, accessToken: 'access', refreshToken: 'refresh' } },
      async write() {}, async delete() {},
    }
    const stateStore = new ArkmeStateStore(root)
    let releaseUpload: (() => void) | undefined
    const uploadGate = new Promise<void>(resolve => { releaseUpload = resolve })
    const gateway: RecordingImportGateway = {
      ensureSession: vi.fn(async () => 'session-1'),
      createChild: vi.fn(async () => 'child-1'),
      upload: vi.fn(async (job, progress) => { await uploadGate; await progress(job.fileSize) }),
      finishChild: vi.fn(async () => undefined),
      finishSession: vi.fn(async () => undefined),
      deleteSession: vi.fn(async () => undefined),
    }
    const service = new RecordingService(new ServiceRuntime(config, sessions, stateStore), dependencies(gateway))

    const accepted = await service.acceptRecordingImport(path, {
      fileName: 'voice.wav', mimeType: 'audio/wav', fileSize: bytes.length,
      sha256: 'a'.repeat(64), startAtMillis: 1_725_000_000_000, belongUserId: 42,
    }, 42)
    expect(accepted).toMatchObject({ phase: 'prepared', fileName: 'voice.wav', durationMillis: 1_000 })
    expect(await stateStore.listRecordingImportJobs(42)).toEqual([
      expect.objectContaining({ recordingKind: 0 }),
    ])
    expect(JSON.stringify(accepted)).not.toContain(path)
    expect(accepted.importRef).toMatch(/^arkme-recording-import-v1\./)

    const duplicatePath = join(root, 'voice-duplicate.upload')
    await writeFile(duplicatePath, bytes)
    await expect(service.acceptRecordingImport(duplicatePath, {
      fileName: 'voice.wav', mimeType: 'audio/wav', fileSize: bytes.length,
      sha256: 'a'.repeat(64), startAtMillis: 1_725_000_000_000, belongUserId: 42,
    }, 42)).resolves.toMatchObject({ importRef: accepted.importRef })
    await expect(access(duplicatePath)).rejects.toThrow()

    releaseUpload?.()

    await vi.waitFor(async () => {
      await expect(service.recordingImportStatus(accepted.importRef)).resolves.toMatchObject({ phase: 'accepted' })
    })
    const status = await service.recordingImportStatus(accepted.importRef)
    expect(status).not.toHaveProperty('sessionId')
    expect(status).not.toHaveProperty('childId')
  })

  it.each([-500, 16 * 60 * 60 * 1000])('accepts an import ending in the future with start offset %s ms', async offset => {
    const root = await mkdtemp(join(tmpdir(), 'arkme-recording-future-end-'))
    const path = join(root, 'voice.upload')
    const bytes = oneSecondMonoWav()
    await writeFile(path, bytes)
    const sessions: ArkmeSessionStore = {
      async read() { return { userId: 42, accessToken: 'access', refreshToken: 'refresh' } },
      async write() {}, async delete() {},
    }
    const store = new ArkmeStateStore(root)
    const service = new RecordingService(new ServiceRuntime(config, sessions, store), dependencies())

    const startAtMillis = Date.now() + offset
    await expect(service.acceptRecordingImport(path, {
      fileName: 'voice.wav', mimeType: 'audio/wav', fileSize: bytes.length,
      sha256: 'f'.repeat(64), startAtMillis, belongUserId: 42,
    }, 42)).resolves.toMatchObject({ phase: 'prepared', startAtMillis, endAtMillis: startAtMillis + 1000 })
    expect(await store.listRecordingImportJobs(42)).toHaveLength(1)
  })

  it('accepts the desktop lower-bound recording start time at the Unix epoch', async () => {
    const root = await mkdtemp(join(tmpdir(), 'arkme-recording-epoch-lower-bound-'))
    const path = join(root, 'voice.upload')
    const bytes = oneSecondMonoWav()
    await writeFile(path, bytes)
    const sessions: ArkmeSessionStore = {
      async read() { return { userId: 42, accessToken: 'access', refreshToken: 'refresh' } },
      async write() {}, async delete() {},
    }
    const service = new RecordingService(
      new ServiceRuntime(config, sessions, new ArkmeStateStore(root)), dependencies(),
    )

    await expect(service.acceptRecordingImport(path, {
      fileName: 'voice.wav', mimeType: 'audio/wav', fileSize: bytes.length,
      sha256: 'd'.repeat(64), startAtMillis: 0, belongUserId: 42,
    }, 42)).resolves.toMatchObject({ phase: 'prepared' })
  })

  it('coalesces concurrent accepts before starting any duplicate Audio owner work', async () => {
    const root = await mkdtemp(join(tmpdir(), 'arkme-recording-service-dedupe-'))
    const firstPath = join(root, 'voice-first.upload')
    const secondPath = join(root, 'voice-second.upload')
    const bytes = oneSecondMonoWav()
    await Promise.all([writeFile(firstPath, bytes), writeFile(secondPath, bytes)])
    const sessions: ArkmeSessionStore = {
      async read() { return { userId: 42, accessToken: 'access', refreshToken: 'refresh' } },
      async write() {}, async delete() {},
    }
    const gateway: RecordingImportGateway = {
      ensureSession: vi.fn(async () => 'session-1'),
      createChild: vi.fn(async () => 'child-1'),
      upload: vi.fn(async () => await new Promise<void>(() => undefined)),
      finishChild: vi.fn(async () => undefined),
      finishSession: vi.fn(async () => undefined),
      deleteSession: vi.fn(async () => undefined),
    }
    const service = new RecordingService(
      new ServiceRuntime(config, sessions, new ArkmeStateStore(root)), dependencies(gateway),
    )
    const metadata = {
      fileName: 'voice.wav', mimeType: 'audio/wav', fileSize: bytes.length,
      sha256: 'c'.repeat(64), startAtMillis: 1_725_000_000_000, belongUserId: 42,
    }

    const [first, second] = await Promise.all([
      service.acceptRecordingImport(firstPath, metadata, 42),
      service.acceptRecordingImport(secondPath, metadata, 42),
    ])

    expect(second.importRef).toBe(first.importRef)
    await vi.waitFor(() => { expect(gateway.ensureSession).toHaveBeenCalledTimes(1) })
    const remainingPaths = await Promise.all([
      access(firstPath).then(() => firstPath, () => ''),
      access(secondPath).then(() => secondPath, () => ''),
    ])
    expect(remainingPaths.filter(Boolean)).toHaveLength(1)
  })

  it('does not create concurrent Audio owner sessions for different files with the same owner file name', async () => {
    const root = await mkdtemp(join(tmpdir(), 'arkme-recording-service-filename-race-'))
    const firstPath = join(root, 'voice-first.upload')
    const secondPath = join(root, 'voice-second.upload')
    const bytes = oneSecondMonoWav()
    await Promise.all([writeFile(firstPath, bytes), writeFile(secondPath, bytes)])
    const sessions: ArkmeSessionStore = {
      async read() { return { userId: 42, accessToken: 'access', refreshToken: 'refresh' } },
      async write() {}, async delete() {},
    }
    const gateway = gatewayNoop()
    gateway.ensureSession = vi.fn(async () => 'session-1')
    gateway.upload = vi.fn(async () => await new Promise<void>(() => undefined))
    const service = new RecordingService(
      new ServiceRuntime(config, sessions, new ArkmeStateStore(root)), dependencies(gateway),
    )
    const shared = {
      fileName: 'voice.wav', mimeType: 'audio/wav', fileSize: bytes.length,
      startAtMillis: 1_725_000_000_000, belongUserId: 42,
    }

    const results = await Promise.allSettled([
      service.acceptRecordingImport(firstPath, { ...shared, sha256: 'a'.repeat(64) }, 42),
      service.acceptRecordingImport(secondPath, { ...shared, sha256: 'b'.repeat(64) }, 42),
    ])

    expect(results.map(result => result.status).sort()).toEqual(['fulfilled', 'rejected'])
    expect(results.find(result => result.status === 'rejected')).toMatchObject({
      reason: { code: 'recording-import-duplicate-in-progress', retryable: false },
    })
    await vi.waitFor(() => { expect(gateway.ensureSession).toHaveBeenCalledTimes(1) })
  })

  it('keeps every unresolved import visible so retained source files can always be retried or cancelled', async () => {
    const root = await mkdtemp(join(tmpdir(), 'arkme-recording-actionable-list-'))
    const sessions: ArkmeSessionStore = {
      async read() { return { userId: 42, accessToken: 'access', refreshToken: 'refresh' } },
      async write() {}, async delete() {},
    }
    const store = new ArkmeStateStore(root)
    const now = Date.now()
    for (let index = 0; index < 21; index += 1) {
      await store.putRecordingImportJob(42, failedImportJob(index, now - index))
    }
    const service = new RecordingService(new ServiceRuntime(config, sessions, store), dependencies())

    const jobs = (await service.recordingImportList()).items

    expect(jobs).toHaveLength(21)
    expect(jobs.every(job => job.phase === 'failed' && job.retryable)).toBe(true)
  })

  it('keeps an exact failed local import actionable when the matching Audio owner session exists', async () => {
    const root = await mkdtemp(join(tmpdir(), 'arkme-recording-actionable-owner-match-'))
    const sessions: ArkmeSessionStore = {
      async read() { return { userId: 42, accessToken: 'access', refreshToken: 'refresh' } },
      async write() {}, async delete() {},
    }
    const store = new ArkmeStateStore(root)
    const failed = { ...failedImportJob(1, Date.now()), sessionId: 'session-failed' }
    await store.putRecordingImportJob(42, failed)
    const gateway = gatewayNoop()
    gateway.listOwnerTasks = vi.fn(async () => ownerPage([{
      sessionId: 'session-failed', ownership: 'self', fileName: failed.fileName,
      fileSize: failed.fileSize, parsedSize: 512, durationMillis: failed.durationMillis,
      startAtMillis: failed.startAtMillis, endAtMillis: failed.startAtMillis + failed.durationMillis,
      createdAtMillis: failed.createdAtMillis, updatedAtMillis: failed.updatedAtMillis,
      hasFinishedUpload: false,
    }]))
    const service = new RecordingService(new ServiceRuntime(config, sessions, store), dependencies(gateway))

    const current = (await service.recordingImportList()).items

    expect(current).toEqual([expect.objectContaining({
      kind: 'local', phase: 'failed', importRef: expect.any(String), retryable: true,
    })])
  })

  it('keeps unfinished uploads and the completed fold in separate owner projections with opaque session capabilities', async () => {
    const root = await mkdtemp(join(tmpdir(), 'arkme-recording-owner-projections-'))
    const sessions: ArkmeSessionStore = {
      async read() { return { userId: 42, accessToken: 'access', refreshToken: 'refresh' } },
      async write() {}, async delete() {},
    }
    const store = new ArkmeStateStore(root)
    const startAtMillis = 1_725_000_000_000
    await store.putRecordingImportJob(42, {
      ...failedImportJob(1, startAtMillis),
      jobId: 'accepted-current', revision: 8, phase: 'accepted', failedFromPhase: undefined,
      fileName: 'processing.m4a', mimeType: 'audio/mp4', sessionId: 'session-current',
      startAtMillis, durationMillis: 60_000, fileSize: 1_024, uploadedBytes: 1_024,
      errorCode: undefined, errorMessage: undefined, retryable: undefined, sourceHandle: '', sha256: '',
    })
    const gateway = gatewayNoop()
    gateway.listOwnerTasks = vi.fn(async input => {
      const sessions = [{
        sessionId: input.scope === 'active' ? 'session-current' : 'session-completed',
        ownership: 'self', fileName: input.scope === 'active' ? 'processing.m4a' : 'completed.m4a',
        fileSize: 1_024, parsedSize: 512, durationMillis: 60_000, startAtMillis,
        endAtMillis: startAtMillis + 60_000, createdAtMillis: startAtMillis,
        updatedAtMillis: startAtMillis + 18_000, hasFinishedUpload: input.scope === 'completed',
      }, ...(input.scope === 'active' ? [{
        sessionId: 'session-cross-device', ownership: 'other' as const, fileName: 'desktop-active.wav',
        fileSize: 4_096, parsedSize: 4_096, durationMillis: 30_000,
        startAtMillis: startAtMillis + 120_000, endAtMillis: startAtMillis + 150_000,
        createdAtMillis: startAtMillis + 120_000,
        updatedAtMillis: startAtMillis + 130_000, hasFinishedUpload: false,
      }] : [])]
      const progress = new Map(sessions.map(owner => [owner.sessionId, {
        displayStatus: owner.sessionId === 'session-completed' ? 'completed' as const : 'transcribing' as const,
        importProgress: ownerProgress(
          owner.sessionId === 'session-completed' ? 'completed' : 'processing',
          startAtMillis,
          18_000,
        ),
      }]))
      return ownerPage(
        sessions,
        progress,
        input.scope === 'active' ? 2 : 1,
        input.scope === 'completed' ? new Set(['session-completed']) : new Set(),
      )
    })
    const service = new RecordingService(new ServiceRuntime(config, sessions, store), dependencies(gateway))

    const current = (await service.recordingImportList()).items
    expect(current).toHaveLength(2)
    expect(current).toContainEqual(expect.objectContaining({
      kind: 'owner',
      fileName: 'processing.m4a', status: 'waiting', statusDetail: '接收状态待确认',
      startAtMillis, endAtMillis: startAtMillis + 60_000,
      importProgress: expect.objectContaining({ totalDurationMillis: 18_000 }),
      sessionRef: expect.stringMatching(/^arkme-recording-import-session-v1\./),
    }))
    expect(current.find(item => item.fileName === 'processing.m4a')).not.toHaveProperty('importRef')
    expect(current).toContainEqual(expect.objectContaining({
      kind: 'owner', fileName: 'desktop-active.wav', ownership: 'other',
      sessionRef: expect.stringMatching(/^arkme-recording-import-session-v1\./),
    }))
    expect(JSON.stringify(current)).not.toContain('session-current')
    expect(JSON.stringify(current)).not.toContain('session-cross-device')

    const history = await service.recordingImportHistory({ toMillis: startAtMillis + 100_000, limit: 50, offset: 0 })
    expect(history).toEqual({
      items: [expect.objectContaining({
        taskKey: expect.stringMatching(/^[A-Za-z0-9_-]{43}$/),
        sessionRef: expect.stringMatching(/^arkme-recording-import-session-v1\./),
        fileName: 'completed.m4a', status: 'completed',
        importProgress: expect.objectContaining({ totalDurationMillis: 18_000 }),
      })],
      total: 1, offset: 0, hasMore: false,
    })
    expect(JSON.stringify(history)).not.toContain('session-completed')
  })

  it('exposes explicit active pagination while keeping the default current-task read bounded', async () => {
    const root = await mkdtemp(join(tmpdir(), 'arkme-recording-active-pages-'))
    const sessions: ArkmeSessionStore = {
      async read() { return { userId: 42, accessToken: 'access', refreshToken: 'refresh' } },
      async write() {}, async delete() {},
    }
    const gateway = gatewayNoop()
    const owners = Array.from({ length: 55 }, (_, i) => ({
      sessionId: `active-${i}`, ownership: 'self' as const, fileName: `${i}.wav`,
      fileSize: 1_024, parsedSize: 0, durationMillis: 1_000,
      startAtMillis: 1_725_000_000_000, endAtMillis: 1_725_000_001_000,
      createdAtMillis: 1_725_000_000_000, updatedAtMillis: 1_725_000_001_000,
      hasFinishedUpload: false,
    }))
    gateway.listOwnerTasks = vi.fn(async input => ({
      ...ownerPage(owners.slice(input.offset, input.offset + input.limit)),
      hasMore: input.offset + input.limit < owners.length,
    }))
    const service = new RecordingService(new ServiceRuntime(config, sessions, new ArkmeStateStore(root)), dependencies(gateway))
    expect((await service.recordingImportList()).items).toHaveLength(20)
    const first = await service.recordingImportList(undefined, { toMillis: Date.now(), limit: 50, offset: 0 })
    expect(first.items).toHaveLength(50)
    expect(first.owner).toEqual({ state: 'available', hasMore: true, nextOffset: 50 })
    const last = await service.recordingImportList(undefined, { toMillis: Date.now(), limit: 50, offset: 50 })
    expect(last.items).toHaveLength(5)
    expect(last.owner).toEqual({ state: 'available', hasMore: false, nextOffset: 55 })
    await expect(service.recordingImportList(undefined, { toMillis: Date.now(), limit: 51, offset: 0 })).rejects.toMatchObject({ code: 'recording-import-list-invalid' })
  })

  it('does not downgrade an accepted Audio session into a local processing task when owner reads fail', async () => {
    const root = await mkdtemp(join(tmpdir(), 'arkme-recording-owner-read-failure-'))
    const sessions: ArkmeSessionStore = {
      async read() { return { userId: 42, accessToken: 'access', refreshToken: 'refresh' } },
      async write() {}, async delete() {},
    }
    const store = new ArkmeStateStore(root)
    const startAtMillis = 1_725_000_000_000
    await store.putRecordingImportJob(42, {
      ...failedImportJob(1, startAtMillis),
      jobId: 'accepted-owner-unavailable', revision: 8, phase: 'accepted', failedFromPhase: undefined,
      sessionId: 'session-owner-unavailable', errorCode: undefined, errorMessage: undefined,
      retryable: undefined, sourceHandle: '', sha256: '',
    })
    const gateway = gatewayNoop()
    gateway.listOwnerTasks = vi.fn(async () => { throw new Error('owner unavailable') })
    const service = new RecordingService(new ServiceRuntime(config, sessions, store), dependencies(gateway))

    expect(await service.recordingImportList()).toEqual({
      items: [],
      owner: {
        state: 'unavailable',
        message: 'Audio 上传任务读取失败，请稍后重试',
      },
    })
  })

  it('projects local import timing onto the matching owner task during the handoff', async () => {
    const root = await mkdtemp(join(tmpdir(), 'arkme-recording-owner-timing-handoff-'))
    const sessions: ArkmeSessionStore = {
      async read() { return { userId: 42, accessToken: 'access', refreshToken: 'refresh' } },
      async write() {}, async delete() {},
    }
    const store = new ArkmeStateStore(root)
    const startedAtMillis = 1_725_000_000_000
    const acceptedAtMillis = startedAtMillis + 10_000
    await store.putRecordingImportJob(42, {
      ...failedImportJob(1, startedAtMillis),
      jobId: 'accepted-owner-timing', revision: 8, phase: 'accepted', failedFromPhase: undefined,
      fileName: 'handoff.m4a', mimeType: 'audio/mp4', sessionId: 'session-owner-timing',
      uploadedBytes: 1_024, errorCode: undefined, errorMessage: undefined, retryable: undefined,
      sourceHandle: '', sha256: '', createdAtMillis: startedAtMillis, updatedAtMillis: acceptedAtMillis,
    })
    const gateway = gatewayNoop()
    gateway.listOwnerTasks = vi.fn(async () => ownerPage([{
      sessionId: 'session-owner-timing', ownership: 'self', fileName: 'handoff.m4a',
      fileSize: 1_024, parsedSize: 1_024, durationMillis: 60_000,
      startAtMillis: startedAtMillis, endAtMillis: startedAtMillis + 60_000,
      createdAtMillis: startedAtMillis, updatedAtMillis: acceptedAtMillis,
      hasFinishedUpload: true,
    }]))
    const service = new RecordingService(new ServiceRuntime(config, sessions, store), dependencies(gateway))

    const current = await service.recordingImportList()

    expect(current.items).toEqual([expect.objectContaining({
      kind: 'owner', fileName: 'handoff.m4a', status: 'waiting',
      localImportTiming: { startedAtMillis, acceptedAtMillis },
    })])
    expect(current.items[0]).not.toHaveProperty('importRef')
    expect(JSON.stringify(current)).not.toContain('session-owner-timing')
  })

  it('does not downgrade a cancelled owner read into an empty current-task result', async () => {
    const root = await mkdtemp(join(tmpdir(), 'arkme-recording-owner-read-cancelled-'))
    const sessions: ArkmeSessionStore = {
      async read() { return { userId: 42, accessToken: 'access', refreshToken: 'refresh' } },
      async write() {}, async delete() {},
    }
    const controller = new AbortController()
    const cancelled = new Error('owner read cancelled')
    const gateway = gatewayNoop()
    gateway.listOwnerTasks = vi.fn(async () => {
      controller.abort(cancelled)
      throw cancelled
    })
    const service = new RecordingService(
      new ServiceRuntime(config, sessions, new ArkmeStateStore(root)),
      dependencies(gateway),
    )

    const recordingImportList = service.recordingImportList as unknown as (
      signal?: AbortSignal,
    ) => ReturnType<RecordingService['recordingImportList']>
    await expect(recordingImportList.call(service, controller.signal)).rejects.toBe(cancelled)
  })

  it('does not downgrade an owner account mismatch into a partial old-account snapshot', async () => {
    const root = await mkdtemp(join(tmpdir(), 'arkme-recording-owner-read-account-switch-'))
    const sessions: ArkmeSessionStore = {
      async read() { return { userId: 42, accessToken: 'access', refreshToken: 'refresh' } },
      async write() {}, async delete() {},
    }
    const gateway = gatewayNoop()
    gateway.listOwnerTasks = vi.fn(async () => {
      throw new RecordingImportContractError(
        'recording-import-account-mismatch',
        '登录账号已变化，已停止录音导入',
        true,
      )
    })
    const service = new RecordingService(
      new ServiceRuntime(config, sessions, new ArkmeStateStore(root)),
      dependencies(gateway),
    )

    await expect(service.recordingImportList())
      .rejects.toMatchObject({ code: 'recording-import-account-mismatch', retryable: true })
  })

  it('does not merge a retained local job with a merely similar Audio owner task', async () => {
    const root = await mkdtemp(join(tmpdir(), 'arkme-recording-similar-owner-boundary-'))
    const sessions: ArkmeSessionStore = {
      async read() { return { userId: 42, accessToken: 'access', refreshToken: 'refresh' } },
      async write() {}, async delete() {},
    }
    const store = new ArkmeStateStore(root)
    const startAtMillis = 1_725_000_000_000
    await store.putRecordingImportJob(42, {
      ...failedImportJob(1, startAtMillis),
      jobId: 'legacy-accepted', revision: 8, phase: 'accepted', failedFromPhase: undefined,
      fileName: 'same-name.wav', startAtMillis, belongUserId: 42,
      sessionId: undefined, errorCode: undefined, errorMessage: undefined,
      retryable: undefined, sourceHandle: '', sha256: '',
    })
    const gateway = gatewayNoop()
    gateway.listOwnerTasks = vi.fn(async input => ownerPage(input.scope === 'active' ? [{
      sessionId: 'different-owner-session', ownership: 'self', fileName: 'same-name.wav',
      fileSize: 16_044, parsedSize: 16_044, durationMillis: 1_000,
      startAtMillis, endAtMillis: startAtMillis + 1_000,
      createdAtMillis: startAtMillis, updatedAtMillis: startAtMillis + 2_000,
      hasFinishedUpload: false,
    }] : []))
    const service = new RecordingService(new ServiceRuntime(config, sessions, store), dependencies(gateway))

    const current = (await service.recordingImportList()).items

    expect(current).toEqual([expect.objectContaining({
      kind: 'owner', fileName: 'same-name.wav', taskKey: expect.any(String),
    })])
    expect(current[0]).not.toHaveProperty('importRef')
  })

  it('fails the completed page closed when the Audio owner violates its completed-scope contract', async () => {
    const root = await mkdtemp(join(tmpdir(), 'arkme-recording-completed-owner-contract-'))
    const sessions: ArkmeSessionStore = {
      async read() { return { userId: 42, accessToken: 'access', refreshToken: 'refresh' } },
      async write() {}, async delete() {},
    }
    const gateway = gatewayNoop()
    gateway.listOwnerTasks = vi.fn(async () => ({ tasks: [{ session: {
      sessionId: 'not-completed', ownership: 'self', fileName: 'not-completed.wav',
      fileSize: 16_044, parsedSize: 16_044, durationMillis: 1_000,
      startAtMillis: 1_725_000_000_000, endAtMillis: 1_725_000_001_000,
      createdAtMillis: 1_725_000_000_000, updatedAtMillis: 1_725_000_002_000,
      hasFinishedUpload: false,
    }, processingCompleted: false }], total: 1, hasMore: false }))
    const service = new RecordingService(
      new ServiceRuntime(config, sessions, new ArkmeStateStore(root)),
      dependencies(gateway),
    )

    await expect(service.recordingImportHistory({
      toMillis: 1_725_100_000_000, limit: 50, offset: 0,
    })).rejects.toMatchObject({
      code: 'recording-import-history-owner-invalid', retryable: true,
    })
  })

  it.each([false, true])('preserves settled outcome when optional details are unavailable (failed=%s)', async hasFailedChildren => {
    const root = await mkdtemp(join(tmpdir(), 'arkme-recording-completed-progress-unavailable-'))
    const sessions: ArkmeSessionStore = {
      async read() { return { userId: 42, accessToken: 'access', refreshToken: 'refresh' } },
      async write() {}, async delete() {},
    }
    const gateway = gatewayNoop()
    gateway.listOwnerTasks = vi.fn(async () => ({ tasks: [{ session: {
      sessionId: 'completed-progress-unavailable', ownership: 'self', fileName: 'completed.wav',
      fileSize: 16_044, parsedSize: 16_044, durationMillis: 1_000,
      startAtMillis: 1_725_000_000_000, endAtMillis: 1_725_000_001_000,
      createdAtMillis: 1_725_000_000_000, updatedAtMillis: 1_725_000_002_000,
      hasFinishedUpload: true, hasFailedChildren,
    }, processingCompleted: true, progress: {
      displayStatus: 'unavailable',
    } }], total: 1, hasMore: false }))
    const service = new RecordingService(
      new ServiceRuntime(config, sessions, new ArkmeStateStore(root)),
      dependencies(gateway),
    )

    const history = await service.recordingImportHistory({
      toMillis: 1_725_100_000_000, limit: 50, offset: 0,
    })
    expect(history).toEqual(expect.objectContaining({
      items: [expect.objectContaining({ status: hasFailedChildren ? 'failed' : 'completed' })],
    }))
    expect(history.items[0]).not.toHaveProperty('importProgress')
  })

  it('does not let stale active child detail downgrade the Audio owner completion fact', async () => {
    const root = await mkdtemp(join(tmpdir(), 'arkme-recording-completed-stale-detail-'))
    const sessions: ArkmeSessionStore = {
      async read() { return { userId: 42, accessToken: 'access', refreshToken: 'refresh' } },
      async write() {}, async delete() {},
    }
    const gateway = gatewayNoop()
    gateway.listOwnerTasks = vi.fn(async () => ({ tasks: [{ session: {
      sessionId: 'completed-stale-detail', ownership: 'self', fileName: 'completed.wav',
      fileSize: 16_044, parsedSize: 16_044, durationMillis: 1_000,
      startAtMillis: 1_725_000_000_000, endAtMillis: 1_725_000_001_000,
      createdAtMillis: 1_725_000_000_000, updatedAtMillis: 1_725_000_002_000,
      hasFinishedUpload: true,
    }, processingCompleted: true, progress: {
      displayStatus: 'transcribing',
      importProgress: ownerProgress('processing', 1_725_000_000_000, 0),
    } }], total: 1, hasMore: false }))
    const service = new RecordingService(
      new ServiceRuntime(config, sessions, new ArkmeStateStore(root)),
      dependencies(gateway),
    )

    await expect(service.recordingImportHistory({
      toMillis: 1_725_100_000_000, limit: 50, offset: 0,
    })).resolves.toEqual(expect.objectContaining({
      items: [expect.objectContaining({ status: 'completed', statusDetail: '已完成' })],
    }))
  })

  it('routes owner task edits and deletion through opaque capabilities without rewriting local orchestration metadata', async () => {
    const root = await mkdtemp(join(tmpdir(), 'arkme-recording-owner-mutations-'))
    const sessions: ArkmeSessionStore = {
      async read() { return { userId: 42, accessToken: 'access', refreshToken: 'refresh' } },
      async write() {}, async delete() {},
    }
    const store = new ArkmeStateStore(root)
    const startAtMillis = 1_725_000_000_000
    await store.putRecordingImportJob(42, {
      ...failedImportJob(1, startAtMillis),
      jobId: 'accepted-owner', revision: 8, phase: 'accepted', failedFromPhase: undefined,
      fileName: 'owner.wav', sessionId: 'session-owner', startAtMillis,
      errorCode: undefined, errorMessage: undefined, retryable: undefined, sourceHandle: '', sha256: '',
    })
    const gateway = gatewayNoop()
    gateway.listOwnerTasks = vi.fn(async () => ownerPage([{
      sessionId: 'session-owner', ownership: 'self', fileName: 'owner.wav', fileSize: 16_044,
      parsedSize: 16_044, durationMillis: 1_000, startAtMillis, endAtMillis: startAtMillis + 1_000,
      createdAtMillis: startAtMillis, updatedAtMillis: startAtMillis,
      hasFinishedUpload: false,
    }]))
    gateway.updateOwnerSessionStart = vi.fn(async () => undefined)
    gateway.loadOwnerSession = vi.fn(async () => ({
      sessionId: 'session-owner', ownership: 'self', fileName: 'owner.wav', fileSize: 16_044,
      parsedSize: 16_044, durationMillis: 1_000, startAtMillis, endAtMillis: startAtMillis + 1_000,
      createdAtMillis: startAtMillis, updatedAtMillis: startAtMillis, hasFinishedUpload: true,
    }))
    gateway.updateOwnerSessionOwnership = vi.fn(async () => undefined)
    gateway.deleteOwnerSession = vi.fn()
      .mockRejectedValueOnce(new Error('Audio 删除失败'))
      .mockResolvedValueOnce(undefined)
    const service = new RecordingService(new ServiceRuntime(config, sessions, store), dependencies(gateway))
    const current = (await service.recordingImportList()).items
    const ownerTask = current.find(item => item.fileName === 'owner.wav')
    expect(ownerTask?.sessionRef).toMatch(/^arkme-recording-import-session-v1\./)

    await expect(service.updateRecordingImportSessionStart(
      ownerTask!.sessionRef!,
      -1,
    )).rejects.toMatchObject({ code: 'recording-import-start-invalid', retryable: false })
    expect(gateway.updateOwnerSessionStart).not.toHaveBeenCalled()

    await service.updateRecordingImportSessionStart(ownerTask!.sessionRef!, startAtMillis + 2_000)
    expect(gateway.loadOwnerSession).toHaveBeenCalledWith({
      viewerUserId: 42, sessionId: 'session-owner',
    })
    expect(gateway.updateOwnerSessionStart).toHaveBeenCalledWith({
      viewerUserId: 42, sessionId: 'session-owner', startAtMillis: startAtMillis + 2_000, timeZone: 'UTC',
    })
    expect((await store.getRecordingImportJob(42, 'accepted-owner'))?.startAtMillis).toBe(startAtMillis)

    await service.updateRecordingImportSessionOwnership(ownerTask!.sessionRef!, 'other')
    expect(gateway.updateOwnerSessionOwnership).toHaveBeenCalledWith({
      viewerUserId: 42, sessionId: 'session-owner', belongUserId: 0,
    })
    expect((await store.getRecordingImportJob(42, 'accepted-owner'))?.belongUserId).toBe(42)

    await expect(service.deleteRecordingImportSession(ownerTask!.sessionRef!))
      .rejects.toThrow('Audio 删除失败')
    await expect(store.getRecordingImportJob(42, 'accepted-owner')).resolves.toBeDefined()

    await service.deleteRecordingImportSession(ownerTask!.sessionRef!)
    expect(gateway.deleteOwnerSession).toHaveBeenCalledWith({ viewerUserId: 42, sessionId: 'session-owner' })
    await expect(store.getRecordingImportJob(42, 'accepted-owner')).resolves.toBeUndefined()
  })

  it('allows a start edit whose current Audio owner duration ends in the future', async () => {
    const root = await mkdtemp(join(tmpdir(), 'arkme-recording-owner-current-duration-'))
    const sessions: ArkmeSessionStore = {
      async read() { return { userId: 42, accessToken: 'access', refreshToken: 'refresh' } },
      async write() {}, async delete() {},
    }
    const now = Date.now()
    const gateway = gatewayNoop()
    gateway.listOwnerTasks = vi.fn(async () => ownerPage([{
      sessionId: 'session-current-duration', ownership: 'self', fileName: 'duration.wav',
      fileSize: 16_044, parsedSize: 16_044, durationMillis: 1_000,
      startAtMillis: now - 60_000, endAtMillis: now - 59_000,
      createdAtMillis: now - 60_000, updatedAtMillis: now - 59_000, hasFinishedUpload: true,
    }]))
    gateway.loadOwnerSession = vi.fn(async () => ({
      sessionId: 'session-current-duration', ownership: 'self', fileName: 'duration.wav',
      fileSize: 160_044, parsedSize: 160_044, durationMillis: 60_000,
      startAtMillis: now - 60_000, endAtMillis: now,
      createdAtMillis: now - 60_000, updatedAtMillis: now, hasFinishedUpload: true,
    }))
    gateway.updateOwnerSessionStart = vi.fn(async () => undefined)
    const service = new RecordingService(
      new ServiceRuntime(config, sessions, new ArkmeStateStore(root)),
      dependencies(gateway),
    )
    const owner = (await service.recordingImportList()).items.find(item => item.kind === 'owner')

    await expect(service.updateRecordingImportSessionStart(owner!.sessionRef!, now + 16 * 60 * 60 * 1000))
      .resolves.toBeUndefined()
    expect(gateway.loadOwnerSession).toHaveBeenCalledWith({
      viewerUserId: 42, sessionId: 'session-current-duration',
    })
    expect(gateway.updateOwnerSessionStart).toHaveBeenCalledWith({
      viewerUserId: 42, sessionId: 'session-current-duration', startAtMillis: now + 16 * 60 * 60 * 1000, timeZone: 'UTC',
    })
  })

  it('blocks owner mutations while the exact local orchestration job is still actionable', async () => {
    const root = await mkdtemp(join(tmpdir(), 'arkme-recording-owner-mutation-guard-'))
    const sessions: ArkmeSessionStore = {
      async read() { return { userId: 42, accessToken: 'access', refreshToken: 'refresh' } },
      async write() {}, async delete() {},
    }
    const store = new ArkmeStateStore(root)
    const startAtMillis = 1_725_000_000_000
    const gateway = gatewayNoop()
    gateway.listOwnerTasks = vi.fn(async () => ownerPage([{
      sessionId: 'session-owner', ownership: 'self', fileName: 'owner.wav', fileSize: 16_044,
      parsedSize: 8_000, durationMillis: 1_000, startAtMillis, endAtMillis: startAtMillis + 1_000,
      createdAtMillis: startAtMillis, updatedAtMillis: startAtMillis, hasFinishedUpload: false,
    }]))
    gateway.updateOwnerSessionStart = vi.fn(async () => undefined)
    gateway.updateOwnerSessionOwnership = vi.fn(async () => undefined)
    gateway.deleteOwnerSession = vi.fn(async () => undefined)
    const service = new RecordingService(new ServiceRuntime(config, sessions, store), dependencies(gateway))
    const current = (await service.recordingImportList()).items
    const owner = current.find(item => item.kind === 'owner')
    expect(owner).toMatchObject({ kind: 'owner', fileName: 'owner.wav' })
    await store.putRecordingImportJob(42, {
      ...failedImportJob(1, startAtMillis),
      jobId: 'failed-owner', sessionId: 'session-owner', fileName: 'owner.wav',
    })

    await expect(service.updateRecordingImportSessionStart(owner!.sessionRef!, startAtMillis - 1_000))
      .rejects.toMatchObject({ code: 'recording-import-owner-mutation-active', retryable: false })
    await expect(service.updateRecordingImportSessionOwnership(owner!.sessionRef!, 'other'))
      .rejects.toMatchObject({ code: 'recording-import-owner-mutation-active', retryable: false })
    await expect(service.deleteRecordingImportSession(owner!.sessionRef!))
      .rejects.toMatchObject({ code: 'recording-import-owner-mutation-active', retryable: false })
    expect(gateway.updateOwnerSessionStart).not.toHaveBeenCalled()
    expect(gateway.updateOwnerSessionOwnership).not.toHaveBeenCalled()
    expect(gateway.deleteOwnerSession).not.toHaveBeenCalled()
    await expect(store.getRecordingImportJob(42, 'failed-owner')).resolves.toBeDefined()
  })

  it('does not confuse terminal processing timing with an unfinished upload', async () => {
    const root = await mkdtemp(join(tmpdir(), 'arkme-recording-owner-completion-authority-'))
    const sessions: ArkmeSessionStore = {
      async read() { return { userId: 42, accessToken: 'access', refreshToken: 'refresh' } },
      async write() {}, async delete() {},
    }
    const store = new ArkmeStateStore(root)
    const startAtMillis = 1_725_000_000_000
    const gateway = gatewayNoop()
    gateway.listOwnerTasks = vi.fn(async input => {
      const sessions = input.scope === 'active' ? [{
      sessionId: 'session-not-completed', ownership: 'self', fileName: 'still-processing.wav',
      fileSize: 16_044, parsedSize: 16_044, durationMillis: 1_000,
      startAtMillis, endAtMillis: startAtMillis + 1_000,
      createdAtMillis: startAtMillis,
      updatedAtMillis: startAtMillis + 2_000, hasFinishedUpload: false,
      }] : []
      return ownerPage(sessions, new Map([['session-not-completed', {
      displayStatus: 'completed' as const,
      importProgress: ownerProgress('completed', startAtMillis, 2_000),
      }]]))
    })
    const service = new RecordingService(new ServiceRuntime(config, sessions, store), dependencies(gateway))

    const current = (await service.recordingImportList()).items

    expect(current).toEqual([expect.objectContaining({
      kind: 'owner', fileName: 'still-processing.wav',
      status: 'waiting', statusDetail: '接收状态待确认',
    })])
  })

  it('accepts new files even when twenty failed imports need attention', async () => {
    const root = await mkdtemp(join(tmpdir(), 'arkme-recording-actionable-limit-'))
    const path = join(root, 'voice.upload')
    const bytes = oneSecondMonoWav()
    await writeFile(path, bytes)
    const sessions: ArkmeSessionStore = {
      async read() { return { userId: 42, accessToken: 'access', refreshToken: 'refresh' } },
      async write() {}, async delete() {},
    }
    const store = new ArkmeStateStore(root)
    const now = Date.now()
    for (let index = 0; index < 20; index += 1) {
      await store.putRecordingImportJob(42, failedImportJob(index, now - index))
    }
    const service = new RecordingService(new ServiceRuntime(config, sessions, store), dependencies())

    await expect(service.acceptRecordingImport(path, {
      fileName: 'voice.wav', mimeType: 'audio/wav', fileSize: bytes.length,
      sha256: '9'.repeat(64), startAtMillis: 1_725_000_000_000, belongUserId: 42,
    }, 42)).resolves.toMatchObject({ phase: 'prepared', status: 'waiting' })
    await expect(store.listRecordingImportJobs(42)).resolves.toHaveLength(21)
    service.dispose()
  })

  it('admits both new files when their queued total passes twenty', async () => {
    const root = await mkdtemp(join(tmpdir(), 'arkme-recording-concurrent-limit-'))
    const firstPath = join(root, 'first.upload')
    const secondPath = join(root, 'second.upload')
    const bytes = oneSecondMonoWav()
    await Promise.all([writeFile(firstPath, bytes), writeFile(secondPath, bytes)])
    const sessions: ArkmeSessionStore = {
      async read() { return { userId: 42, accessToken: 'access', refreshToken: 'refresh' } },
      async write() {}, async delete() {},
    }
    const store = new ArkmeStateStore(root)
    const now = Date.now()
    for (let index = 0; index < 19; index += 1) {
      await store.putRecordingImportJob(42, failedImportJob(index, now - index))
    }
    const gateway = gatewayNoop()
    gateway.ensureSession = vi.fn(async () => 'session')
    gateway.upload = vi.fn(async () => await new Promise<void>(() => undefined))
    const service = new RecordingService(new ServiceRuntime(config, sessions, store), dependencies(gateway))

    const results = await Promise.allSettled([
      service.acceptRecordingImport(firstPath, {
        fileName: 'first.wav', mimeType: 'audio/wav', fileSize: bytes.length,
        sha256: 'a'.repeat(64), startAtMillis: 1_725_000_100_000, belongUserId: 42,
      }, 42),
      service.acceptRecordingImport(secondPath, {
        fileName: 'second.wav', mimeType: 'audio/wav', fileSize: bytes.length,
        sha256: 'b'.repeat(64), startAtMillis: 1_725_000_200_000, belongUserId: 42,
      }, 42),
    ])

    expect(results.map(result => result.status)).toEqual(['fulfilled', 'fulfilled'])
    await expect(store.listRecordingImportJobs(42)).resolves.toHaveLength(21)
    await vi.waitFor(() => { expect(gateway.ensureSession).toHaveBeenCalledTimes(2) })
    service.dispose()
  })

  it.each(['account', 'dispose'] as const)('does not recreate heartbeat timers after %s changes during registration', async reason => {
    const root=await mkdtemp(join(tmpdir(),'arkme-recording-scope-')),store=new ArkmeStateStore(root)
    let userId=42,release!:()=>void
    const sessions:ArkmeSessionStore={async read(){return {userId,accessToken:'a',refreshToken:'r'}},async write(){},async delete(){}}
    const runtime=new ServiceRuntime(config,sessions,store)
    const post=vi.fn(async(path:string)=>{if(path.endsWith('/capabilities')){await new Promise<void>(resolve=>{release=resolve});return {import_tasks_supported:true,import_tasks_contract_version:1}}throw new Error('Unexpected task request')})
    runtime.authenticatedAudioPost=post as typeof runtime.authenticatedAudioPost
    vi.useFakeTimers({toFake:['setInterval','clearInterval']})
    const service=new RecordingService(runtime,dependencies(gatewayNoop()))
    try {
      const pending=service.registerRecordingImportTasks([{task_id:recordingImportBatchID(),file_name:'scope.wav',file_size:1,start_at:1,duration_ms:1,belong_user_id:42,item_index:0,item_count:1}],42)
      const rejected=expect(pending).rejects.toBeDefined()
      await vi.waitFor(()=>expect(release).toBeDefined())
      if(reason==='dispose')service.dispose();else{userId=43;await runtime.requireSession()}
      release();await rejected
      await vi.advanceTimersByTimeAsync(30000)
      expect(vi.getTimerCount()).toBe(0);expect(post).toHaveBeenCalledTimes(1)
    }finally{service.dispose();vi.useRealTimers();await rm(root,{recursive:true,force:true})}
  })

  it.each(['uploading', 'finalizing'] as const)('recovers startup %s after bind outage using the heartbeat alone', async phase => {
    const root = await mkdtemp(join(tmpdir(), 'arkme-recording-startup-'))
    const store = new ArkmeStateStore(root)
    const sessions: ArkmeSessionStore = { async read() { return { userId:42, accessToken:'access', refreshToken:'refresh' } }, async write() {}, async delete() {} }
    const runtime = new ServiceRuntime(config, sessions, store), gateway = gatewayNoop()
    vi.spyOn(gateway, 'ensureSession')
    let binds = 0
    runtime.authenticatedAudioPost = vi.fn(async (path, body) => {
      if (path.endsWith('/capabilities')) return {import_tasks_supported:true,import_tasks_contract_version:1}
      if (path.endsWith('/register') || path.endsWith('/sync')) return {items:body.items}
      if (path.endsWith('/bind')) { if (++binds === 1) throw new Error('offline'); return body }
      throw new Error(`Unexpected ${path}`)
    }) as typeof runtime.authenticatedAudioPost
    const job = {...failedImportJob(0,Date.now()),phase,clientTaskId:recordingImportBatchID(),sessionId:'existing-session',childId:'existing-child'}
    await store.putRecordingImportJob(42,job)
    vi.useFakeTimers({toFake:['setInterval','clearInterval']})
    const service = new RecordingService(runtime,dependencies(gateway))
    try {
      await service.resumeRecordingImports()
      expect((await store.getRecordingImportJob(42,job.jobId))?.phase).toBe(phase)
      await vi.advanceTimersByTimeAsync(15000)
      await vi.waitFor(async () => expect((await store.getRecordingImportJob(42,job.jobId))?.phase).toBe('accepted'))
      expect(gateway.ensureSession).not.toHaveBeenCalled()
      expect(binds).toBeGreaterThanOrEqual(2)
    } finally { service.dispose(); vi.useRealTimers(); await new Promise(resolve=>setTimeout(resolve,20)); await rm(root,{recursive:true,force:true}) }
  })

  it('does not freeze task metadata when an older server explicitly lacks task support', async () => {
    const root=await mkdtemp(join(tmpdir(),'arkme-recording-legacy-')), store=new ArkmeStateStore(root)
    const sessions:ArkmeSessionStore={async read(){return {userId:42,accessToken:'a',refreshToken:'r'}},async write(){},async delete(){}}
    const service=new RecordingService(new ServiceRuntime(config,sessions,store),dependencies(gatewayNoop()))
    try {
      const task={task_id:recordingImportBatchID(),file_name:'legacy.wav',file_size:100,start_at:1,duration_ms:1000,belong_user_id:42,item_index:0,item_count:1}
      expect(await service.registerRecordingImportTasks([task],42)).toEqual({supported:false,registered:false})
      expect(await service.registerRecordingImportTasks([{...task,start_at:2,belong_user_id:0}],42)).toEqual({supported:false,registered:false})
      expect(await store.importTasks('test:42')).toEqual({})
      await service.cancelRecordingImportTask(task.task_id,42)
    } finally {service.dispose();await rm(root,{recursive:true,force:true})}
  })

  it('registers the complete fifteen-file manifest before creating only two owner sessions', async () => {
    const root = await mkdtemp(join(tmpdir(), 'arkme-recording-manifest-'))
    const store = new ArkmeStateStore(root)
    const sessions: ArkmeSessionStore = { async read() { return { userId: 42, accessToken: 'access', refreshToken: 'refresh' } }, async write() {}, async delete() {} }
    const runtime = new ServiceRuntime(config, sessions, store)
    const registered: string[] = []
    runtime.authenticatedAudioPost = vi.fn(async (path, body) => {
      if (path.endsWith('/capabilities')) return { import_tasks_supported: true, import_tasks_contract_version: 1 }
      if (path.endsWith('/register')) {
        const items = body.items as Array<{ task_id: string; revision: number }>
        expect(Object.keys(await store.importTasks('test:42'))).toHaveLength(15)
        registered.push(...items.map(item => item.task_id))
        return { items }
      }
      if (path.endsWith('/sync')) return { items: body.items }
      if (path.endsWith('/bind')) return body
      throw new Error(`Unexpected ${path}`)
    }) as typeof runtime.authenticatedAudioPost
    const gateway = gatewayNoop(), started: string[] = []
    gateway.ensureSession = vi.fn(async job => { expect(registered).toHaveLength(15); return `session-${job.fileName}` })
    gateway.upload = vi.fn(async (job, _progress, signal) => {
      started.push(job.fileName)
      await new Promise<void>((_, reject) => { signal!.addEventListener('abort', () => reject(signal!.reason), { once: true }); if (signal!.aborted) reject(signal!.reason) })
    })
    const service = new RecordingService(runtime, dependencies(gateway, {
      recordingImportSource: { inspect: async () => ({ kind: 'wav', durationMillis: 1000 }), discard: async () => {} },
    }))
    try {
      const manifest = Array.from({length:15}, (_, i) => ({task_id:recordingImportBatchID(),file_name:`${i}.wav`,file_size:100,start_at:1_725_000_000_000+i,duration_ms:1000,belong_user_id:42,item_index:i,item_count:15}))
      expect(await service.registerRecordingImportTasks(manifest,42)).toEqual({supported:true,registered:true})
      expect(gateway.ensureSession).not.toHaveBeenCalled()
      for (const task of manifest) await service.acceptRecordingImport('/private/local-only', {
        clientTaskId:task.task_id,fileName:task.file_name,fileSize:100,mimeType:'audio/wav',sha256:'a'.repeat(64),startAtMillis:task.start_at,belongUserId:42,
      },42)
      await vi.waitFor(() => expect(started).toHaveLength(2))
      expect(gateway.ensureSession).toHaveBeenCalledTimes(2)
      const saved = await store.listRecordingImportJobs(42)
      expect(saved.filter(job => job.sessionId === undefined)).toHaveLength(13)
      expect(Object.keys(await new ArkmeStateStore(root).importTasks('test:42'))).toHaveLength(15)
      expect(JSON.stringify(vi.mocked(runtime.authenticatedAudioPost).mock.calls)).not.toContain('/private/local-only')
    } finally { service.dispose(); await new Promise(resolve => setTimeout(resolve,30)); await rm(root,{recursive:true,force:true}) }
  })

  it('persists the backlog, limits uploads to two, cancels queued work and resumes the rest after restart', async () => {
    const root = await mkdtemp(join(tmpdir(), 'arkme-recording-queued-resume-'))
    const sessions: ArkmeSessionStore = {
      async read() { return { userId: 42, accessToken: 'access', refreshToken: 'refresh' } },
      async write() {}, async delete() {},
    }
    const store = new ArkmeStateStore(root)
    const gateway = gatewayNoop()
    const started: string[] = []
    let running = 0
    let peak = 0
    gateway.ensureSession = vi.fn(async job => `session-${job.fileName}`)
    gateway.upload = vi.fn(async (job, _progress, signal) => {
      started.push(job.fileName)
      running++
      peak = Math.max(peak, running)
      try {
        await new Promise<void>((_, reject) => {
          signal!.addEventListener('abort', () => reject(signal!.reason), { once: true })
          if (signal!.aborted) reject(signal!.reason)
        })
      } finally { running-- }
    })
    const service = new RecordingService(new ServiceRuntime(config, sessions, store), dependencies(gateway))
    const refs: string[] = []
    const bytes = oneSecondMonoWav()
    for (let i = 0; i < 6; i++) {
      const path = join(root, `${i}.upload`)
      await writeFile(path, bytes)
      const job = await service.acceptRecordingImport(path, {
        fileName: `${i}.wav`, mimeType: 'audio/wav', fileSize: bytes.length,
        sha256: String(i).repeat(64), startAtMillis: 1_725_000_000_000 + i, belongUserId: 42,
      }, 42)
      refs.push(job.importRef)
    }
    await vi.waitFor(() => expect(started).toEqual(['0.wav', '1.wav']))
    const queued = await service.recordingImportStatus(refs[2]!)
    expect(queued).toMatchObject({ phase: 'prepared', status: 'waiting', statusDetail: '排队中' })
    await expect(service.cancelRecordingImport(refs[2]!, queued.revision)).resolves.toMatchObject({ phase: 'cancelled' })
    expect(started).toHaveLength(2)
    const waiting = refs.map(ref => service.waitRecordingImport(ref))
    service.dispose()
    await Promise.all(waiting)
    expect(peak).toBe(2)
    expect(started).toEqual(['0.wav', '1.wav'])
    const restoredStore = new ArkmeStateStore(root)
    expect((await restoredStore.listRecordingImportJobs(42)).filter(j => j.phase === 'prepared')).toHaveLength(3)
    const resumedGateway = gatewayNoop()
    const resumedNames: string[] = []
    resumedGateway.upload = vi.fn(async job => { resumedNames.push(job.fileName) })
    const restored = new RecordingService(new ServiceRuntime(config, sessions, restoredStore), dependencies(resumedGateway))
    await restored.resumeRecordingImports()
    const finished = await Promise.all(refs.map(ref => restored.waitRecordingImport(ref)))
    expect(finished.filter(job => job.phase === 'accepted')).toHaveLength(5)
    expect(resumedNames.sort()).toEqual(['0.wav', '1.wav', '3.wav', '4.wav', '5.wav'])
    restored.dispose()
    await rm(root, { recursive: true, force: true })
  })

  it('aborts an active import and compensates its incomplete Audio session', async () => {
    const root = await mkdtemp(join(tmpdir(), 'arkme-recording-cancel-'))
    const path = join(root, 'voice.upload')
    const bytes = oneSecondMonoWav()
    await writeFile(path, bytes)
    const sessions: ArkmeSessionStore = {
      async read() { return { userId: 42, accessToken: 'access', refreshToken: 'refresh' } },
      async write() {}, async delete() {},
    }
    let uploadStarted: (() => void) | undefined
    const started = new Promise<void>(resolve => { uploadStarted = resolve })
    const gateway: RecordingImportGateway = {
      ensureSession: vi.fn(async () => 'session-1'),
      createChild: vi.fn(async () => 'child-1'),
      upload: vi.fn(async (_job, _progress, signal) => {
        uploadStarted?.()
        await new Promise<void>((_resolve, reject) => {
          signal?.addEventListener('abort', () => { reject(new Error('aborted')) }, { once: true })
        })
      }),
      finishChild: vi.fn(async () => undefined),
      finishSession: vi.fn(async () => undefined),
      deleteSession: vi.fn(async () => undefined),
    }
    const service = new RecordingService(
      new ServiceRuntime(config, sessions, new ArkmeStateStore(root)), dependencies(gateway),
    )
    const accepted = await service.acceptRecordingImport(path, {
      fileName: 'voice.wav', mimeType: 'audio/wav', fileSize: bytes.length,
      sha256: 'b'.repeat(64), startAtMillis: 1_725_000_000_000, belongUserId: 42,
    }, 42)
    await started

    await expect(service.cancelRecordingImport(accepted.importRef, accepted.revision + 100))
      .rejects.toMatchObject({ code: 'recording-import-revision-conflict' })
    expect(gateway.deleteSession).not.toHaveBeenCalled()

    await expect(service.cancelRecordingImport(accepted.importRef, accepted.revision))
      .resolves.toMatchObject({ phase: 'cancelled' })
    expect(gateway.deleteSession).toHaveBeenCalledWith(expect.objectContaining({ sessionId: 'session-1' }))
    expect(gateway.finishChild).not.toHaveBeenCalled()
    await expect(access(path)).rejects.toThrow()
  })

  it('stops active import runners when the Provider is disposed without cancelling owner data', async () => {
    const root = await mkdtemp(join(tmpdir(), 'arkme-recording-dispose-'))
    const path = join(root, 'voice.upload')
    const bytes = oneSecondMonoWav()
    await writeFile(path, bytes)
    const sessions: ArkmeSessionStore = {
      async read() { return { userId: 42, accessToken: 'access', refreshToken: 'refresh' } },
      async write() {}, async delete() {},
    }
    let activeSignal: AbortSignal | undefined
    let uploadStarted!: () => void
    const started = new Promise<void>(resolve => { uploadStarted = resolve })
    const gateway = gatewayNoop()
    gateway.upload = vi.fn(async (_job, _progress, signal) => {
      activeSignal = signal
      uploadStarted()
      await new Promise<void>((_resolve, reject) => {
        signal?.addEventListener('abort', () => { reject(new Error('aborted')) }, { once: true })
      })
    })
    gateway.deleteSession = vi.fn(async () => undefined)
    const service = new RecordingService(
      new ServiceRuntime(config, sessions, new ArkmeStateStore(root)), dependencies(gateway),
    )
    await service.acceptRecordingImport(path, {
      fileName: 'voice.wav', mimeType: 'audio/wav', fileSize: bytes.length,
      sha256: '1'.repeat(64), startAtMillis: 1_725_000_000_000, belongUserId: 42,
    }, 42)
    await started

    service.dispose()

    expect(activeSignal?.aborted).toBe(true)
    expect(gateway.deleteSession).not.toHaveBeenCalled()
  })

  it('lets only one of a stale cancel and a newer retry command advance the import', async () => {
    const root = await mkdtemp(join(tmpdir(), 'arkme-recording-retry-cancel-race-'))
    const path = join(root, 'retry.upload')
    await writeFile(path, oneSecondMonoWav())
    const sessions: ArkmeSessionStore = {
      async read() { return { userId: 42, accessToken: 'access', refreshToken: 'refresh' } },
      async write() {}, async delete() {},
    }
    const store = new ArkmeStateStore(root)
    const now = Date.now()
    await store.putRecordingImportJob(42, {
      jobId: 'retry-job', userId: 42, revision: 7, phase: 'failed', failedFromPhase: 'uploading',
      fileName: 'retry.wav', mimeType: 'audio/wav', fileSize: 16_044, durationMillis: 1_000,
      sha256: 'e'.repeat(64), startAtMillis: 1_725_000_000_000, belongUserId: 42,
      sourceHandle: path, uploadedBytes: 8_000, sessionId: 'session-retry', childId: 'child-retry',
      retryable: true, errorCode: 'owner-timeout', errorMessage: 'owner timeout',
      createdAtMillis: now, updatedAtMillis: now,
    })
    let uploadStarted!: () => void
    const started = new Promise<void>(resolve => { uploadStarted = resolve })
    const gateway = gatewayNoop()
    gateway.upload = vi.fn(async (_job, _progress, signal) => {
      uploadStarted()
      await new Promise<void>((_resolve, reject) => {
        signal?.addEventListener('abort', () => { reject(new Error('aborted')) }, { once: true })
      })
    })
    gateway.deleteSession = vi.fn(async () => undefined)
    const service = new RecordingService(new ServiceRuntime(config, sessions, store), dependencies(gateway))
    const [failed] = (await service.recordingImportList()).items

    await expect(service.retryRecordingImport(failed!.importRef, 7)).resolves.toMatchObject({
      phase: 'uploading', revision: 8,
    })
    await started
    await expect(service.cancelRecordingImport(failed!.importRef, 7)).rejects.toMatchObject({
      code: 'recording-import-revision-conflict',
    })
    expect(gateway.deleteSession).not.toHaveBeenCalled()
    await expect(service.cancelRecordingImport(failed!.importRef, 8)).resolves.toMatchObject({ phase: 'cancelled' })
  })

  it('seals raw Audio selectors for playback and speaker mutations, then re-reads the owner day', async () => {
    const root = await mkdtemp(join(tmpdir(), 'arkme-recording-workbench-'))
    const sessions: ArkmeSessionStore = {
      async read() { return { userId: 42, accessToken: 'access', refreshToken: 'refresh' } },
      async write() {}, async delete() {},
    }
    const recordingDate = new Date(2024, 0, 1).getTime()
    const calls: Array<{ path: string; body: Record<string, unknown> }> = []
    const fetchImpl = vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
      const url = new URL(typeof input === 'string' || input instanceof URL ? input : input.url)
      const body = JSON.parse(String(init?.body ?? '{}')) as Record<string, unknown>
      calls.push({ path: url.pathname, body })
      let data: Record<string, unknown> = {}
      data = recordingOwnerResponse(url.pathname, body, [{ startAt: recordingDate + 3_600_000,
        items: [
          { edit:{s:1000,e:2000,revision:recordingRevision,source_number:1,assignment_number:1,formal_speaker_uid:'345678901234567890123456'}, text: '项目复盘', start: 1000, end: 2000, speaker: { label: '小林', user_id: 88 } },
          { edit:{s:1000,e:2000,revision:recordingRevision,source_number:1,assignment_number:1,formal_speaker_uid:'345678901234567890123456'}, text: '继续讨论', start: 3000, end: 4000, speaker: { label: '小林', user_id: 88 } },
          { edit:{s:1000,e:2000,revision:recordingRevision,source_number:1,assignment_number:1,formal_speaker_uid:'345678901234567890123456'}, text: '单片段标记', start: 5000, end: 6000, speaker: { label: '小林', user_id: 88 } },
        ],
      }]) ?? data
      if (url.pathname.endsWith('/get-speaker-ls')) data = {
        spk_ls: [{ speaker_id: 'speaker-secret', reference: speakerReference, nick_name: '小林', ref_usr_id: 88 }],
      }
      if (url.pathname.endsWith('/speaker/suggestion')) data = { speaker_uid: 'speaker-secret', speaker_reference: speakerReference }
      if (url.pathname.endsWith('/speaker/assign')) data = { changed_clusters: 0, changed_items: 1 }
      if (url.pathname.endsWith('/speakers/bind')) data = { changed_clusters: 1, changed_items: 1 }
      if (url.pathname.endsWith('/create-speaker')) data = { speaker_id: 'speaker-user' }
      if (url.pathname.endsWith('/list-timeline-by-range')) data = { audio_summary_ls: [] }
      return new Response(JSON.stringify({ code: 200, data }), {
        status: 200, headers: { 'content-type': 'application/json' },
      })
    }) as typeof fetch
    const media = { issueRecordingPlaybackMediaRef: vi.fn(async () => 'playback-opaque') }
    const gateway = gatewayNoop()
    let candidateLabel = '小王'
    const service = new RecordingService(
      new ServiceRuntime(config, sessions, new ArkmeStateStore(root), fetchImpl),
      dependencies(gateway, {
        media,
        userCandidates: {
          listRecordingSpeakerUsers: vi.fn(async () => [{ userId: 77, label: candidateLabel }]),
        },
      }),
    )

    const day = await service.recordingDay(recordingDate)
    const item = day.transcript.items[0]
    expect(item?.itemRef).toMatch(/^arkme-recording-item-v1\./)
    expect(item?.itemRef.split('.')).toHaveLength(4)
    for (const segment of item?.itemRef.split('.').slice(1) ?? []) {
      expect(() => JSON.parse(Buffer.from(segment, 'base64url').toString('utf8'))).toThrow()
    }
    expect(item).not.toHaveProperty('sessionId')
    expect(item).not.toHaveProperty('childId')
    expect(JSON.stringify(day)).not.toContain('session-secret')
    expect(item?.speakerKey).toMatch(/^[A-Za-z0-9_-]{43}$/)
    expect(item?.speakerKey).not.toContain('speaker-secret')
    expect(item?.canBindSpeaker).toBe(true)

    await expect(service.recordingPlayback(item!.itemRef)).resolves.toMatchObject({
      playbackRef: 'playback-opaque', mimeType: 'application/octet-stream', startOffsetMillis: 0, endOffsetMillis: 1_000,
    })
    expect(media.issueRecordingPlaybackMediaRef).toHaveBeenCalledWith({
      viewerUserId: 42, locator: { child_id: childId, source: 'primary', ordinal: 0 },
    }, undefined)
    const options = await service.recordingSpeakerOptions()
    candidateLabel = '小林'
    expect(options[0]!.optionKey).toBe(item!.assignedSpeakerOptionKey)
    expect(options[0]).not.toHaveProperty('currentAssignment')
    expect(options[0]).not.toHaveProperty('recommended')
    expect(calls.some(call => call.path.endsWith('/similar-session-speaker'))).toBe(false)
    await expect(service.recordingSpeakerRecommendation(item!.itemRef)).resolves.toEqual({ optionKey: options[0]!.optionKey, groupItemCount: 3 })
    const renewedOptions = await service.recordingSpeakerOptions()
    expect(renewedOptions.map(option => option.label)).toEqual(['小林', '小林'])
    candidateLabel = '小王'
    expect(options[0]!.optionKey).toMatch(/^[A-Za-z0-9_-]{43}$/)
    expect(renewedOptions.map(option => option.optionKey)).toEqual(options.map(option => option.optionKey))
    expect(renewedOptions[0]!.speakerRef).not.toBe(options[0]!.speakerRef)
    expect(options[0]!.optionKey).not.toBe(options[1]!.optionKey)
    expect(calls).toContainEqual({
      path: '/api/v1/audio/recordings/transcript/speaker/suggestion',
      body: { recording_uid: recordingId, revision: recordingRevision, source: 'primary',
        clip_locator: { child_id: childId, source: 'primary', ordinal: 0 }, speaker_reference: speakerReference },
    })
    expect(options).toEqual([
      {
        optionKey: expect.stringMatching(/^[A-Za-z0-9_-]{43}$/),
        personKey: expect.stringMatching(/^[A-Za-z0-9_-]{43}$/),
        speakerRef: expect.stringMatching(/^arkme-recording-speaker-v1\./), label: '小林', kind: 'speaker',
        isCurrentUser: false,
      },
      {
        optionKey: expect.stringMatching(/^[A-Za-z0-9_-]{43}$/),
        speakerRef: expect.stringMatching(/^arkme-recording-speaker-v1\./), label: '小王', kind: 'arkme-user',
        isCurrentUser: false,
      },
    ])
    // A manually assigned sentence has the same semantic identity; its physical
    // locator remains ordinal 2 rather than an invented negative speaker number.
    const individuallyAssignedItem = day.transcript.items[2]!
    await service.recordingPlayback(individuallyAssignedItem.itemRef)
    expect(media.issueRecordingPlaybackMediaRef).toHaveBeenLastCalledWith({
      viewerUserId: 42, locator: { child_id: childId, source: 'primary', ordinal: 2 },
    }, undefined)
    await service.recordingSpeakerRecommendation(individuallyAssignedItem.itemRef)
    expect(calls).toContainEqual({
      path: '/api/v1/audio/recordings/transcript/speaker/suggestion',
      body: { recording_uid: recordingId, revision: recordingRevision, source: 'primary',
        clip_locator: { child_id: childId, source: 'primary', ordinal: 2 }, speaker_reference: speakerReference },
    })
    await expect(service.assignRecordingSpeaker({
      itemRef: item!.itemRef, speakerRef: options[0]!.speakerRef, scope: 'item',
    })).resolves.toMatchObject({ scope: 'item', changedClusters: 0, changedItems: 1, day: { dateStamp: expect.any(Number) } })
    expect(calls).toContainEqual({
      path: '/api/v1/audio/recordings/transcript/speaker/assign',
      body: { recording_uid: recordingId, revision: recordingRevision, source: 'primary',
        clip_locator: { child_id: childId, source: 'primary', ordinal: 0 }, speaker_reference: speakerReference, target_speaker_uid: 'speaker-secret' },
    })
    candidateLabel = '王新名'
    await expect(service.assignRecordingSpeaker({
      itemRef: item!.itemRef, speakerRef: options[1]!.speakerRef, scope: 'item',
    })).resolves.toMatchObject({ scope: 'item', changedClusters: 0, changedItems: 1 })
    expect(calls).toContainEqual({
      path: '/api/v1/audio/create-speaker',
      body: { nick_name: '王新名', ref_usr_id: 77 },
    })
    expect(calls).toContainEqual({
      path: '/api/v1/audio/recordings/transcript/speaker/assign',
      body: { recording_uid: recordingId, revision: recordingRevision, source: 'primary',
        clip_locator: { child_id: childId, source: 'primary', ordinal: 0 }, speaker_reference: speakerReference, target_speaker_uid: 'speaker-user' },
    })
    await expect(service.assignRecordingSpeaker({
      itemRef: item!.itemRef, speakerRef: options[0]!.speakerRef, scope: 'speaker',
    })).resolves.toMatchObject({ scope: 'speaker', changedClusters: 1, changedItems: 1 })
    expect(calls).toContainEqual({
      path: '/api/v1/audio/recordings/speakers/bind',
      body: { recordings: [{ recording_uid: recordingId, revision: recordingRevision, source: 'primary' }],
        speaker_reference: speakerReference, target_speaker_uid: 'speaker-secret' },
    })
    expect(calls.filter(call => call.path.endsWith('/speakers/bind'))).toHaveLength(1)
    expect(calls.filter(call => call.path.endsWith('/speaker/assign'))).toHaveLength(2)
    expect(calls.some(call => /one-day-trans|batch-change-flag|batch-assign-session|assign-asr-item/.test(call.path))).toBe(false)
    expect(calls.at(-1)?.path).not.toMatch(/speaker\/assign|speakers\/bind/)
  }, 10_000)

  it('checks the owner snapshot before creating a new speaker', async () => {
    const root = await mkdtemp(join(tmpdir(), 'arkme-recording-speaker-conflict-'))
    const sessions: ArkmeSessionStore = {
      async read() { return { userId: 42, accessToken: 'access', refreshToken: 'refresh' } },
      async write() {}, async delete() {},
    }
    let transcriptReads = 0
    const calls: string[] = []
    const fetchImpl = vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
      const path = new URL(typeof input === 'string' || input instanceof URL ? input : input.url).pathname
      calls.push(path)
      let data: Record<string, unknown> = {}
      if (path.endsWith('/transcript/query')) transcriptReads += 1
      data = recordingOwnerResponse(path, JSON.parse(String(init?.body ?? '{}')), [{
        startAt: new Date(2024, 7, 29).setHours(1, 0, 0, 0),
        revision: transcriptReads <= 1 ? recordingRevision : 'b'.repeat(64),
        items: [{ edit:{s:1000,e:2000,revision:recordingRevision,source_number:1,assignment_number:1,formal_speaker_uid:'345678901234567890123456'}, text: '项目复盘', start: 1000, end: 2000 }],
      }]) ?? data
      if (path.endsWith('/get-speaker-ls')) data = { spk_ls: [] }
      if (path.endsWith('/list-timeline-by-range')) data = { audio_summary_ls: [] }
      return new Response(JSON.stringify({ code: 200, data }), {
        status: 200, headers: { 'content-type': 'application/json' },
      })
    }) as typeof fetch
    const service = new RecordingService(
      new ServiceRuntime(config, sessions, new ArkmeStateStore(root), fetchImpl),
      dependencies(),
    )
    const day = await service.recordingDay(new Date(2024, 7, 29).setHours(0, 0, 0, 0))

    await expect(service.assignRecordingSpeaker({
      itemRef: day.transcript.items[0]!.itemRef,
      newSpeakerName: '不应创建',
      scope: 'item',
    })).rejects.toMatchObject({ code: 'recording-view-changed' })
    expect(calls.some(path => path.endsWith('/create-speaker'))).toBe(false)
  })

  it('rejects a duplicate free-form speaker name at the service boundary', async () => {
    const root = await mkdtemp(join(tmpdir(), 'arkme-recording-speaker-name-conflict-'))
    const sessions: ArkmeSessionStore = {
      async read() { return { userId: 42, accessToken: 'access', refreshToken: 'refresh' } },
      async write() {}, async delete() {},
    }
    const calls: string[] = []
    const fetchImpl = vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
      const path = new URL(typeof input === 'string' || input instanceof URL ? input : input.url).pathname
      const body = JSON.parse(String(init?.body ?? '{}')) as Record<string, unknown>
      calls.push(path)
      let data: Record<string, unknown> = {}
      data = recordingOwnerResponse(path, body, [{ startAt: new Date(2024, 7, 29).setHours(1, 0, 0, 0),
        items: [{ edit:{s:1000,e:2000,revision:recordingRevision,source_number:1,assignment_number:1,formal_speaker_uid:'345678901234567890123456'}, text: '项目复盘', start: 1000, end: 2000 }],
      }]) ?? data
      if (path.endsWith('/get-speaker-ls')) data = { spk_ls: [{ id: 'speaker-existing', nick_name: '林老师' }] }
      if (path.endsWith('/create-speaker')) data = { speaker_id: 'speaker-created' }
      if (path.endsWith('/list-timeline-by-range')) data = { audio_summary_ls: [] }
      return new Response(JSON.stringify({ code: 200, data }), {
        status: 200, headers: { 'content-type': 'application/json' },
      })
    }) as typeof fetch
    const service = new RecordingService(
      new ServiceRuntime(config, sessions, new ArkmeStateStore(root), fetchImpl),
      dependencies(),
    )
    const day = await service.recordingDay(new Date(2024, 7, 29).setHours(0, 0, 0, 0))

    await expect(service.assignRecordingSpeaker({
      itemRef: day.transcript.items[0]!.itemRef,
      newSpeakerName: ' 林老师 ',
      scope: 'item',
    })).rejects.toMatchObject({ code: 'recording-speaker-name-conflict' })
    expect(calls.some(path => path.endsWith('/create-speaker'))).toBe(false)
    expect(calls.some(path => path.endsWith('/speaker/assign'))).toBe(false)
  })

  it('creates a distinct speaker only when same-name creation was explicitly confirmed', async () => {
    const root = await mkdtemp(join(tmpdir(), 'arkme-recording-speaker-name-conflict-'))
    const sessions: ArkmeSessionStore = {
      async read() { return { userId: 42, accessToken: 'access', refreshToken: 'refresh' } },
      async write() {}, async delete() {},
    }
    const calls: string[] = []
    const fetchImpl = vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
      const path = new URL(typeof input === 'string' || input instanceof URL ? input : input.url).pathname
      const body = JSON.parse(String(init?.body ?? '{}')) as Record<string, unknown>
      calls.push(path)
      let data: Record<string, unknown> = {}
      data = recordingOwnerResponse(path, body, [{ startAt: new Date(2024, 7, 29).setHours(1, 0, 0, 0),
        items: [{ edit:{s:1000,e:2000,revision:recordingRevision,source_number:1,assignment_number:1,formal_speaker_uid:'345678901234567890123456'}, text: '项目复盘', start: 1000, end: 2000 }],
      }]) ?? data
      if (path.endsWith('/get-speaker-ls')) data = { spk_ls: [{ id: 'speaker-existing', nick_name: '林老师' }] }
      if (path.endsWith('/speakers/create-idempotent')) { expect(body.nick_name).toBe('林老师'); expect(body.creation_key).toMatch(/^[a-f0-9]{64}$/); data = { speaker_id: 'speaker-created', creation_key: body.creation_key } }
      if (path.endsWith('/speaker/assign')) { expect(body.target_speaker_uid).toBe('speaker-created'); data = { changed_clusters:0, changed_items:1 } }
      if (path.endsWith('/list-timeline-by-range')) data = { audio_summary_ls: [] }
      return new Response(JSON.stringify({ code: 200, data }), {
        status: 200, headers: { 'content-type': 'application/json' },
      })
    }) as typeof fetch
    const service = new RecordingService(
      new ServiceRuntime(config, sessions, new ArkmeStateStore(root), fetchImpl),
      dependencies(),
    )
    const day = await service.recordingDay(new Date(2024, 7, 29).setHours(0, 0, 0, 0))

    await expect(service.assignRecordingSpeaker({
      itemRef: day.transcript.items[0]!.itemRef,
      newSpeakerName: ' 林老师 ', explicitNewPerson: true,
      scope: 'item',
    })).resolves.toBeDefined()
    expect(calls.some(path => path.endsWith('/speakers/create-idempotent'))).toBe(true)
    expect(calls.some(path => path.endsWith('/speaker/assign'))).toBe(true)
  })

  it.each(['creation-response','assignment'] as const)('replays creation after %s failure and Host restart', async fault => {
    const root = await mkdtemp(join(tmpdir(), 'arkme-recording-speaker-name-conflict-'))
    const sessions: ArkmeSessionStore = {
      async read() { return { userId: 42, accessToken: 'access', refreshToken: 'refresh' } },
      async write() {}, async delete() {},
    }
    const calls: string[] = []; const createdKeys=new Set<string>(); let failed=false
    const fetchImpl = vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
      const path = new URL(typeof input === 'string' || input instanceof URL ? input : input.url).pathname
      const body = JSON.parse(String(init?.body ?? '{}')) as Record<string, unknown>
      calls.push(path)
      let data: Record<string, unknown> = {}
      data = recordingOwnerResponse(path, body, [{ startAt: new Date(2024, 7, 29).setHours(1, 0, 0, 0),
        items: [{ edit:{s:1000,e:2000,revision:recordingRevision,source_number:1,assignment_number:1,formal_speaker_uid:'345678901234567890123456'}, text: '项目复盘', start: 1000, end: 2000 }],
      }]) ?? data
      if (path.endsWith('/get-speaker-ls')) data = { spk_ls: [{ id: 'speaker-existing', nick_name: '林老师' }] }
      if (path.endsWith('/speakers/create-idempotent')) { createdKeys.add(String(body.creation_key)); if(fault==='creation-response'&&!failed){failed=true;throw new Error('response lost after commit')}  expect(body.nick_name).toBe('林老师'); expect(body.creation_key).toMatch(/^[a-f0-9]{64}$/); data = { speaker_id: 'speaker-created', creation_key: body.creation_key } }
      if (path.endsWith('/speaker/assign')) { if(fault==='assignment'&&!failed){failed=true;throw new Error('assignment unavailable')}  expect(body.target_speaker_uid).toBe('speaker-created'); data = { changed_clusters:0, changed_items:1 } }
      if (path.endsWith('/list-timeline-by-range')) data = { audio_summary_ls: [] }
      return new Response(JSON.stringify({ code: 200, data }), {
        status: 200, headers: { 'content-type': 'application/json' },
      })
    }) as typeof fetch
    let service = new RecordingService(
      new ServiceRuntime(config, sessions, new ArkmeStateStore(root), fetchImpl),
      dependencies(),
    )
    const day = await service.recordingDay(new Date(2024, 7, 29).setHours(0, 0, 0, 0))

    await expect(service.assignRecordingSpeaker({itemRef:day.transcript.items[0]!.itemRef,newSpeakerName:' 林老师 ',explicitNewPerson:true,scope:'item'})).rejects.toThrow();
    service.dispose(); service = new RecordingService(new ServiceRuntime(config,sessions,new ArkmeStateStore(root),fetchImpl),dependencies());
    await expect(service.assignRecordingSpeaker({
      itemRef: day.transcript.items[0]!.itemRef,
      newSpeakerName: ' 林老师 ', explicitNewPerson: true,
      scope: 'item',
    })).resolves.toBeDefined()
    expect(calls.some(path => path.endsWith('/speakers/create-idempotent'))).toBe(true)
    expect(calls.some(path => path.endsWith('/speaker/assign'))).toBe(true); expect(createdKeys.size).toBe(1); expect(calls.filter(path=>path.endsWith('/speakers/create-idempotent'))).toHaveLength(2); service.dispose()
  })

  it('validates batch eligibility before creating a speaker that could not be assigned', async () => {
    const root = await mkdtemp(join(tmpdir(), 'arkme-recording-speaker-batch-empty-'))
    const sessions: ArkmeSessionStore = {
      async read() { return { userId: 42, accessToken: 'access', refreshToken: 'refresh' } },
      async write() {}, async delete() {},
    }
    const calls: string[] = []
    const fetchImpl = vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
      const path = new URL(typeof input === 'string' || input instanceof URL ? input : input.url).pathname
      const body = JSON.parse(String(init?.body ?? '{}')) as Record<string, unknown>
      calls.push(path)
      let data: Record<string, unknown> = {}
      data = recordingOwnerResponse(path, body, [{ startAt: new Date(2024, 7, 29).setHours(1, 0, 0, 0),
        items: [{ text: '未归属片段', start: 1000, end: 2000,
          speaker: { reference: '', kind: 'unknown', label: '未知说话人', user_id: 0 } }],
      }]) ?? data
      if (path.endsWith('/get-speaker-ls')) data = { spk_ls: [] }
      if (path.endsWith('/create-speaker')) data = { speaker_id: 'speaker-orphan' }
      if (path.endsWith('/list-timeline-by-range')) data = { audio_summary_ls: [] }
      return new Response(JSON.stringify({ code: 200, data }), {
        status: 200, headers: { 'content-type': 'application/json' },
      })
    }) as typeof fetch
    const service = new RecordingService(
      new ServiceRuntime(config, sessions, new ArkmeStateStore(root), fetchImpl),
      dependencies(),
    )
    const day = await service.recordingDay(new Date(2024, 7, 29).setHours(0, 0, 0, 0))

    await expect(service.assignRecordingSpeaker({
      itemRef: day.transcript.items[0]!.itemRef,
      newSpeakerName: '不能成为孤儿',
      scope: 'speaker',
    })).rejects.toMatchObject({ code: 'recording-speaker-batch-empty' })
    expect(calls.some(path => path.endsWith('/create-speaker'))).toBe(false)
    expect(calls.some(path => path.endsWith('/speakers/bind'))).toBe(false)
    expect(calls.some(path => path.endsWith('/batch-change-flag-session-spk'))).toBe(false)
  })

  it('rejects a speaker option sealed for a different Arkme account', async () => {
    const root = await mkdtemp(join(tmpdir(), 'arkme-recording-speaker-account-'))
    let userId = 42
    const sessions: ArkmeSessionStore = {
      async read() { return { userId, accessToken: 'access', refreshToken: 'refresh' } },
      async write() {}, async delete() {},
    }
    const calls: string[] = []
    const fetchImpl = vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
      const path = new URL(typeof input === 'string' || input instanceof URL ? input : input.url).pathname
      const body = JSON.parse(String(init?.body ?? '{}')) as Record<string, unknown>
      calls.push(path)
      let data: Record<string, unknown> = {}
      data = recordingOwnerResponse(path, body, [{ startAt: new Date(2024, 7, userId === 42 ? 29 : 30).setHours(1, 0, 0, 0),
        items: [{ edit:{s:1000,e:2000,revision:recordingRevision,source_number:1,assignment_number:1,formal_speaker_uid:'345678901234567890123456'}, text: '项目复盘', start: 1000, end: 2000 }],
      }]) ?? data
      if (path.endsWith('/get-speaker-ls')) data = { spk_ls: [{ speaker_id: 'shared-speaker-id', reference: speakerReference, nick_name: `用户${String(userId)}` }] }

      if (path.endsWith('/similar-session-speaker')) data = {}
      if (path.endsWith('/list-timeline-by-range')) data = { audio_summary_ls: [] }
      return new Response(JSON.stringify({ code: 200, data }), {
        status: 200, headers: { 'content-type': 'application/json' },
      })
    }) as typeof fetch
    const service = new RecordingService(
      new ServiceRuntime(config, sessions, new ArkmeStateStore(root), fetchImpl),
      dependencies(),
    )
    const account42Day = await service.recordingDay(new Date(2024, 7, 29).setHours(0, 0, 0, 0))
    const account42Option = (await service.recordingSpeakerOptions())[0]!
    userId = 43
    const account43Day = await service.recordingDay(new Date(2024, 7, 30).setHours(0, 0, 0, 0))
    await expect(service.recordingSpeakerRecommendation(account42Day.transcript.items[0]!.itemRef)).rejects.toMatchObject({ code: 'recording-ref-account-mismatch' })
    const account43Option = (await service.recordingSpeakerOptions())[0]!
    expect(account43Option.optionKey).not.toBe(account42Option.optionKey)
    const productionService = new RecordingService(
      new ServiceRuntime({ ...config, environment: 'prod' }, sessions, new ArkmeStateStore(root), fetchImpl),
      dependencies(),
    )
    const productionDay = await productionService.recordingDay(new Date(2024, 7, 30).setHours(0, 0, 0, 0))
    const productionOption = (await productionService.recordingSpeakerOptions())[0]!
    expect(productionOption.optionKey).not.toBe(account43Option.optionKey)


    await expect(service.assignRecordingSpeaker({
      itemRef: account43Day.transcript.items[0]!.itemRef,
      speakerRef: account42Option.speakerRef,
      scope: 'item',
    })).rejects.toMatchObject({ code: 'recording-ref-account-mismatch' })
    expect(calls.some(path => path.endsWith('/speaker/assign'))).toBe(false)
  })

  it('keeps the existing read-only recordings contract while the workbench kill switch blocks mutations and playback', async () => {
    const sessions: ArkmeSessionStore = {
      async read() { return { userId: 42, accessToken: 'access', refreshToken: 'refresh' } },
      async write() {}, async delete() {},
    }
    const service = new RecordingService(
      new ServiceRuntime(
        { ...config, recordingWorkbenchEnabled: false },
        sessions,
        { async uniqueCode() { return 'device-secret' } } as StateStore,
      ),
      dependencies(),
    )

    await expect(service.recordingPlayback('opaque-item')).rejects.toMatchObject({
      code: 'recording-workbench-disabled', retryable: false,
    })
  })
})

function ownerProgress(
  status: PublicRecordingImportProgress['status'],
  startedAtMillis: number,
  totalDurationMillis: number,
): PublicRecordingImportProgress {
  return {
    status,
    totalDurationMillis,
    serverNowMillis: startedAtMillis + totalDurationMillis,
    observedAtMillis: startedAtMillis + totalDurationMillis,
    rows: [{
      code: 'upload',
      status,
      startedAtMillis,
      endedAtMillis: status === 'processing' ? 0 : startedAtMillis + totalDurationMillis,
      durationMillis: totalDurationMillis,
      provider: '',
      model: '',
      modelVersion: '',
      modelDurationMillis: 0,
      nextRelation: '',
      relationDurationMillis: 0,
    }],
  }
}

function ownerPage(
  sessions: RecordingImportOwnerSession[],
  progress = new Map<string, RecordingImportOwnerProgress>(),
  total?: number,
  processingCompletedSessionIds: ReadonlySet<string> = new Set(),
) {
  return {
    tasks: sessions.map(session => ({
      session,
      processingCompleted: processingCompletedSessionIds.has(session.sessionId),
      ...(progress.has(session.sessionId) ? { progress: progress.get(session.sessionId) } : {}),
    })),
    ...(total === undefined ? {} : { total }),
    hasMore: false,
  }
}

function gatewayNoop(): RecordingImportGateway & RecordingImportOwnerGateway {
  return {
    async findDirectoryImportSessions() { return [] },
    async findExistingFileNames() { return [] },
    async ensureSession() { return 'session' },
    async createChild() { return 'child' }, async upload() {},
    async finishChild() {}, async finishSession() {}, async deleteSession() {},
    async listOwnerTasks() { return ownerPage([]) },
    async loadOwnerSession({ sessionId }) {
      return {
        sessionId, ownership: 'self', fileName: 'owner.wav', fileSize: 16_044, parsedSize: 16_044,
        durationMillis: 1_000, startAtMillis: 1_725_000_000_000, endAtMillis: 1_725_000_001_000,
        createdAtMillis: 1_725_000_000_000, updatedAtMillis: 1_725_000_001_000, hasFinishedUpload: true,
      }
    },
    async updateOwnerSessionStart() {}, async updateOwnerSessionOwnership() {}, async deleteOwnerSession() {},
  }
}

function dependencies(
  recordingImportGateway: RecordingImportGateway & RecordingImportOwnerGateway = gatewayNoop(),
  overrides: Partial<RecordingServiceDependencies> = {},
): RecordingServiceDependencies {
  return {
    recordingImportGateway,
    recordingImportOwnerGateway: recordingImportGateway,
    forwardGateway: {
      supportsRecordTargets: async () => false,
      forward: async () => { throw new Error('Unexpected forward in recording read/import test') },
    },
    recordingImportSource: new LocalRecordingImportSource(),
    ...overrides,
  }
}

function failedImportJob(index: number, createdAtMillis: number): RecordingImportJob {
  return {
    jobId: `failed-${String(index)}`,
    userId: 42,
    revision: 2,
    phase: 'failed',
    failedFromPhase: 'uploading',
    fileName: `failed-${String(index)}.wav`,
    mimeType: 'audio/wav',
    fileSize: 16_044,
    durationMillis: 1_000,
    sha256: String(index % 10).repeat(64),
    startAtMillis: 1_725_000_000_000 + index,
    belongUserId: 42,
    sourceHandle: `/tmp/failed-${String(index)}.upload`,
    uploadedBytes: 0,
    createdAtMillis,
    updatedAtMillis: createdAtMillis,
    retryable: true,
    errorCode: 'owner-timeout',
    errorMessage: 'owner timeout',
  }
}

describe('recording import command mutual exclusion', () => {
  async function fixture(phase: RecordingImportJob['phase'] = 'failed') {
    const root = await mkdtemp(join(tmpdir(), 'arkme-import-command-'))
    const store = new ArkmeStateStore(root)
    const jobs = [0, 1].map(index => ({
      ...failedImportJob(index, Date.now()), phase: index === 0 ? phase : 'failed' as const,
      sourceHandle: join(root, `${index}.upload`), sessionId: `session-${index}`, childId: `child-${index}`,
    }))
    for (const job of jobs) {
      await writeFile(job.sourceHandle, Buffer.alloc(job.fileSize))
      await store.putRecordingImportJob(42, job)
    }
    const sessions: ArkmeSessionStore = {
      async read() { return { userId: 42, accessToken: 'access', refreshToken: 'refresh' } },
      async write() {}, async delete() {},
    }
    const gateway = gatewayNoop()
    gateway.upload = vi.fn(async () => undefined)
    gateway.deleteSession = vi.fn(async () => undefined)
    const service = new RecordingService(new ServiceRuntime(config, sessions, store), dependencies(gateway))
    const { sealRecordingImportRef } = await import('../../src/recording-import-ref.js')
    const key = await store.uniqueCode()
    const refs = jobs.map(job => sealRecordingImportRef({ jobId: job.jobId, userId: 42 }, key))
    return { store, jobs, refs, gateway, service,
      dispose: async () => { service.dispose(); await rm(root, { recursive: true, force: true }) },
    }
  }

  it('rejects retry and duplicate cancellation while deletion is pending without blocking another job', async () => {
    const f = await fixture()
    let release!: () => void
    let started!: () => void
    const deleting = new Promise<void>(resolve => { started = resolve })
    const released = new Promise<void>(resolve => { release = resolve })
    vi.mocked(f.gateway.deleteSession).mockImplementationOnce(async () => { started(); await released })
    const cancelled = f.service.cancelRecordingImport(f.refs[0]!, 2)
    try {
      await deleting
      await expect(f.service.retryRecordingImport(f.refs[0]!, 2)).rejects.toMatchObject({
        code: 'recording-import-command-in-progress', retryable: true, httpStatus: 409,
      })
      await expect(f.service.cancelRecordingImport(f.refs[0]!, 2)).rejects.toMatchObject({
        code: 'recording-import-command-in-progress', retryable: true,
      })
      await f.service.retryRecordingImport(f.refs[1]!, 2)
      await expect(f.service.waitRecordingImport(f.refs[1]!)).resolves.toMatchObject({ phase: 'accepted' })
      expect(vi.mocked(f.gateway.upload).mock.calls.every(([job]) => job.jobId === f.jobs[1]!.jobId)).toBe(true)
      expect(f.gateway.deleteSession).toHaveBeenCalledTimes(1)
      release()
      await expect(cancelled).resolves.toMatchObject({ phase: 'cancelled' })
      await expect(f.store.getRecordingImportJob(42, f.jobs[0]!.jobId)).resolves.toMatchObject({ phase: 'cancelled' })
      await expect(access(f.jobs[0]!.sourceHandle)).rejects.toThrow()
    } finally { release(); await cancelled.catch(() => undefined); await f.dispose() }
  })

  it('does not restart a persisted runner through resume, list, or wait while its cancellation is deleting', async () => {
    const f = await fixture('uploading')
    let release!: () => void
    let started!: () => void
    const deleting = new Promise<void>(resolve => { started = resolve })
    const released = new Promise<void>(resolve => { release = resolve })
    vi.mocked(f.gateway.deleteSession).mockImplementationOnce(async () => { started(); await released })
    const cancelled = f.service.cancelRecordingImport(f.refs[0]!, 2)
    try {
      await deleting
      await f.service.resumeRecordingImports()
      await f.service.recordingImportList()
      await f.service.waitRecordingImport(f.refs[0]!)
      expect(f.gateway.upload).not.toHaveBeenCalled()
      release()
      await expect(cancelled).resolves.toMatchObject({ phase: 'cancelled' })
    } finally { release(); await cancelled.catch(() => undefined); await f.dispose() }
  })

  it('rejects cancellation while retry commits its revision, then permits a normal later cancellation', async () => {
    const f = await fixture()
    let release!: () => void
    let started!: () => void
    const committing = new Promise<void>(resolve => { started = resolve })
    const released = new Promise<void>(resolve => { release = resolve })
    const replace = f.store.replaceRecordingImportJob.bind(f.store)
    vi.spyOn(f.store, 'replaceRecordingImportJob').mockImplementationOnce(async (...args) => {
      started(); await released; return await replace(...args)
    })
    vi.mocked(f.gateway.upload).mockImplementation(async (_job, _progress, signal) => {
      await new Promise<void>((_resolve, reject) => {
        const abort = () => { reject(new Error('aborted')) }
        signal?.addEventListener('abort', abort, { once: true })
        if (signal?.aborted) abort()
      })
    })
    const retry = f.service.retryRecordingImport(f.refs[0]!, 2)
    try {
      await committing
      await expect(f.service.cancelRecordingImport(f.refs[0]!, 2)).rejects.toMatchObject({
        code: 'recording-import-command-in-progress', retryable: true,
      })
      expect(f.gateway.deleteSession).not.toHaveBeenCalled()
      release()
      const resumed = await retry
      await expect(f.service.cancelRecordingImport(f.refs[0]!, resumed.revision)).resolves.toMatchObject({ phase: 'cancelled' })
    } finally { release(); await retry.catch(() => undefined); await f.dispose() }
  })

  it('releases the command guard after failed owner deletion so the original task remains retryable', async () => {
    const f = await fixture()
    vi.mocked(f.gateway.deleteSession).mockRejectedValueOnce(new Error('owner unavailable'))
    try {
      await expect(f.service.cancelRecordingImport(f.refs[0]!, 2)).rejects.toThrow('owner unavailable')
      await expect(f.service.retryRecordingImport(f.refs[0]!, 2)).resolves.toMatchObject({ phase: 'uploading' })
      await expect(f.service.waitRecordingImport(f.refs[0]!)).resolves.toMatchObject({ phase: 'accepted' })
    } finally { await f.dispose() }
  })
})

describe('recording import admission boundary', () => {
  it('keeps local retry identity separate from Audio same-name evidence in a directory snapshot', async () => {
    const root = await mkdtemp(join(tmpdir(), 'arkme-directory-snapshot-'))
    const store = new ArkmeStateStore(root)
    const job = failedImportJob(1, 1_700_000_000_000)
    await store.putRecordingImportJob(42, job)
    const gateway = gatewayNoop()
    gateway.findExistingFileNames = vi.fn(async () => ['remote.wav'])
    gateway.findDirectoryImportSessions = vi.fn(async () => [])
    const sessions = { read: async () => ({ userId: 42, accessToken: 'access', refreshToken: 'refresh' }), write: async () => {}, delete: async () => {} }
    const service = new RecordingService(new ServiceRuntime(config, sessions, store), dependencies(gateway))
    const controller = new AbortController()
    const snapshot = await service.recordingDirectorySnapshot([
      { fileName: job.fileName, startAtMillis: job.startAtMillis },
      { fileName: 'remote.wav', startAtMillis: 1_700_000_000_000 },
      { fileName: 'new.wav', startAtMillis: 1_600_000_000_000 },
    ], 42, controller.signal)
    expect(snapshot).toMatchObject({ local: [{ identity: { userId: job.userId, fileName: job.fileName, fileSize: job.fileSize, sha256: job.sha256, startAtMillis: job.startAtMillis, belongUserId: job.belongUserId }, task: { importRef: expect.any(String), revision: job.revision, phase: job.phase } }], existingFileNames: ['remote.wav'], owner: [] })
    expect(Object.keys(snapshot.local[0]!).sort()).toEqual(['identity', 'task'])
    for (const key of ['sourceHandle', 'sessionId', 'childId', 'uploadCheckpoint', 'failedFromPhase']) {
      expect(snapshot.local[0]!.identity).not.toHaveProperty(key)
      expect(snapshot.local[0]!.task).not.toHaveProperty(key)
    }
    expect(gateway.findDirectoryImportSessions).toHaveBeenCalledWith({
      viewerUserId: 42, fileNames: ['remote.wav'], fromMillis: 1_700_000_000_000, toMillis: 1_700_000_000_001, signal: controller.signal,
    })
  })

  it('does not load Audio history when no candidate has an owner filename match', async () => {
    const store = new ArkmeStateStore(await mkdtemp(join(tmpdir(), 'arkme-directory-new-')))
    const gateway = gatewayNoop()
    gateway.findDirectoryImportSessions = vi.fn(async () => [])
    const sessions = { read: async () => ({ userId: 42, accessToken: 'access', refreshToken: 'refresh' }), write: async () => {}, delete: async () => {} }
    const service = new RecordingService(new ServiceRuntime(config, sessions, store), dependencies(gateway))
    expect(await service.recordingDirectorySnapshot([{ fileName: 'new.wav', startAtMillis: 1_700_000_000_000 }], 42)).toEqual({ local: [], existingFileNames: [], owner: [] })
    expect(gateway.findDirectoryImportSessions).not.toHaveBeenCalled()
  })

  it('rejects a directory snapshot if its account changes during owner lookup', async () => {
    const store = new ArkmeStateStore(await mkdtemp(join(tmpdir(), 'arkme-directory-account-')))
    let userId = 42
    const sessions = { read: async () => ({ userId, accessToken: 'access', refreshToken: 'refresh' }), write: async () => {}, delete: async () => {} }
    const gateway = gatewayNoop()
    gateway.findExistingFileNames = vi.fn(async () => { userId = 43; return [] })
    const service = new RecordingService(new ServiceRuntime(config, sessions, store), dependencies(gateway))
    await expect(service.recordingDirectorySnapshot([{ fileName: 'new.wav', startAtMillis: 1_700_000_000_000 }], 42))
      .rejects.toMatchObject({ code: 'recording-import-account-mismatch' })
  })

  it('cancels only the directory wait while an admitted upload continues to acceptance', async () => {
    const store = new ArkmeStateStore(await mkdtemp(join(tmpdir(), 'arkme-directory-wait-')))
    const sessions = { read: async () => ({ userId: 42, accessToken: 'access', refreshToken: 'refresh' }), write: async () => {}, delete: async () => {} }
    const gateway = gatewayNoop()
    let release!: () => void
    let started!: () => void
    let uploadSignal: AbortSignal | undefined
    const uploadStarted = new Promise<void>(resolve => { started = resolve })
    const uploadReleased = new Promise<void>(resolve => { release = resolve })
    gateway.upload = vi.fn(async (_job, _progress, signal) => { uploadSignal = signal; started(); await uploadReleased })
    const service = new RecordingService(new ServiceRuntime(config, sessions, store), dependencies(gateway, {
      recordingImportSource: { inspect: async () => ({ kind: 'wav', durationMillis: 1000 }), discard: vi.fn() },
    }))
    try {
      const job = await service.acceptRecordingImport('/private/test.upload', {
        fileName: 'voice.wav', mimeType: 'audio/wav', fileSize: 100, sha256: 'a'.repeat(64), startAtMillis: 1_700_000_000_000, belongUserId: 42,
      }, 42)
      await uploadStarted
      const controller = new AbortController()
      const waiting = service.waitRecordingImport(job.importRef, controller.signal)
      controller.abort()
      await expect(waiting).rejects.toThrow()
      expect(uploadSignal?.aborted).toBe(false)
      release()
      await expect(service.waitRecordingImport(job.importRef)).resolves.toMatchObject({ phase: 'accepted' })
      expect(gateway.upload).toHaveBeenCalledTimes(1)
    } finally { release(); service.dispose() }
  })

  it('does not resume a retry cancelled while opening its task reference', async () => {
    const { sealRecordingImportRef } = await import('../../src/recording-import-ref.js')
    const root = await mkdtemp(join(tmpdir(), 'arkme-retry-cancel-'))
    const store = new ArkmeStateStore(root)
    const failed = failedImportJob(1, 1_700_000_000_000)
    await store.putRecordingImportJob(42, failed)
    const ref = sealRecordingImportRef({ jobId: failed.jobId, userId: 42 }, await store.uniqueCode())
    const controller = new AbortController()
    const readCode = store.uniqueCode.bind(store)
    vi.spyOn(store, 'uniqueCode').mockImplementationOnce(async () => { const code = await readCode(); controller.abort(); return code })
    const gateway = gatewayNoop()
    gateway.upload = vi.fn()
    const sessions = { read: async () => ({ userId: 42, accessToken: 'access', refreshToken: 'refresh' }), write: async () => {}, delete: async () => {} }
    const service = new RecordingService(new ServiceRuntime(config, sessions, store), dependencies(gateway))
    try {
      await expect(service.retryRecordingImport(ref, failed.revision, controller.signal)).rejects.toThrow()
      expect(await store.getRecordingImportJob(42, failed.jobId)).toMatchObject({ phase: 'failed', revision: failed.revision })
      expect(gateway.upload).not.toHaveBeenCalled()
    } finally { service.dispose() }
  })

  it('does not admit or upload after cancellation while the audio is being inspected', async () => {
    const root = await mkdtemp(join(tmpdir(), 'arkme-import-cancel-probe-'))
    const store = new ArkmeStateStore(root)
    const controller = new AbortController()
    const gateway = gatewayNoop()
    gateway.ensureSession = vi.fn(async () => 'session')
    const sessions = { read: async () => ({ userId: 42, accessToken: 'access', refreshToken: 'refresh' }), write: async () => {}, delete: async () => {} }
    const service = new RecordingService(new ServiceRuntime(config, sessions, store), dependencies(gateway, {
      recordingImportSource: { inspect: async () => { controller.abort(); return { kind: 'wav', durationMillis: 1000 } }, discard: vi.fn() },
    }))
    try {
      await expect(service.acceptRecordingImport('/private/cancelled.upload', {
        fileName: 'voice.wav', mimeType: 'audio/wav', fileSize: 100, sha256: 'a'.repeat(64), startAtMillis: 1_700_000_000_000, belongUserId: 42,
      }, 42, controller.signal)).rejects.toThrow()
      expect(await store.listRecordingImportJobs(42)).toEqual([])
      expect(gateway.ensureSession).not.toHaveBeenCalled()
    } finally { service.dispose() }
  })

  it('obtains the response reference before persisting a new task', async () => {
    const root = await mkdtemp(join(tmpdir(), 'arkme-import-ref-failure-'))
    const store = new ArkmeStateStore(root)
    const sessions = { read: async () => ({ userId: 42, accessToken: 'access', refreshToken: 'refresh' }), write: async () => {}, delete: async () => {} }
    const service = new RecordingService(new ServiceRuntime(config, sessions, store), dependencies(gatewayNoop(), {
      recordingImportSource: { inspect: async () => ({ kind: 'wav', durationMillis: 1000 }), discard: vi.fn() },
    }))
    vi.spyOn(store, 'uniqueCode').mockRejectedValueOnce(new Error('ref unavailable'))
    try {
      await expect(service.acceptRecordingImport('/private/new.upload', {
        fileName: 'voice.wav', mimeType: 'audio/wav', fileSize: 100, sha256: 'a'.repeat(64), startAtMillis: 1_700_000_000_000, belongUserId: 42,
      }, 42)).rejects.toThrow('ref unavailable')
      expect(await store.listRecordingImportJobs(42)).toEqual([])
    } finally { service.dispose() }
  })
})

it('requires the published model binding before recording generation reads material or writes', async()=>{
 const post=vi.fn()
 const runtime={subscribeAccountScope:()=>()=>{},config:{...config,recordingWorkbenchEnabled:true},requireSession:async()=>({userId:11,accessToken:'synthetic',refreshToken:'synthetic'}),authenticatedAudioPost:post}
 const service=new RecordingService(runtime as never,dependencies())
 await expect(service.recordingAnalysis({action:'generate',kind:'summary',accountScope:'test:11',routeKey:'dashscope/chosen',dateStamp:0} as never)).rejects.toMatchObject({code:'recording-analysis-invalid'})
 expect(post).not.toHaveBeenCalled()
})

it.each([{provider:'user-api',available:true,allowed:true},{provider:'user-api',available:false,allowed:false},{provider:'dashscope',available:true,allowed:false}])('accepts an unbound account route only when its scene owner confirms user-api execution ($provider/$available)', async ({provider,available,allowed}) => {
 const routeKey='user-api/019a4c10-0000-7000-8000-000000000001'
 const post=vi.fn(async()=>({allowed_route_options:[{route_key:routeKey,provider,available}]}))
 const runtime={subscribeAccountScope:()=>()=>{},config:{...config,recordingWorkbenchEnabled:true},requireSession:async()=>({userId:11,accessToken:'synthetic',refreshToken:'synthetic'}),authenticatedAudioPost:post}
 const service=new RecordingService(runtime as never,dependencies())
 const generate=vi.spyOn(service,'generateRecordingProjection').mockResolvedValue({state:'processing',items:[]})
 try {
  const request=service.recordingAnalysis({action:'generate',kind:'timeline',accountScope:'test:11',routeKey,dateStamp:0} as never)
  if(allowed) {
   await expect(request).resolves.toMatchObject({accountScope:'test:11',section:{state:'processing'}})
   expect(generate).toHaveBeenCalledExactlyOnceWith(0,'timeline',routeKey,undefined,undefined,undefined,'test:11')
  } else {
   await expect(request).rejects.toMatchObject({code:'recording-analysis-invalid'})
   expect(generate).not.toHaveBeenCalled()
  }
 } finally {service.dispose()}
})

it('rejects account-model generation when the account changes during the catalog read',async()=>{
 let userId=11
 const runtime={subscribeAccountScope:()=>()=>{},config:{...config,recordingWorkbenchEnabled:true},requireSession:async()=>({userId,accessToken:'synthetic',refreshToken:'synthetic'}),authenticatedAudioPost:async()=>{
  userId=22
  return {allowed_route_options:[{route_key:'user-api/owned',provider:'user-api'}]}
 }}
 const service=new RecordingService(runtime as never,dependencies())
 const generate=vi.spyOn(service,'generateRecordingProjection')
 try {
  await expect(service.recordingAnalysis({action:'generate',kind:'summary',accountScope:'test:11',routeKey:'user-api/owned',dateStamp:0})).rejects.toMatchObject({code:'recording-analysis-account-changed'})
  expect(generate).not.toHaveBeenCalled()
 } finally {service.dispose()}
})

it.each(['select','generate'] as const)('recording %s never writes to an account that changed between owner and adapter',async action=>{
 let reads=0
 const post=vi.fn()
 const runtime={subscribeAccountScope:()=>()=>{},config:{...config,recordingWorkbenchEnabled:true},requireSession:async()=>({userId:++reads===1?11:22,accessToken:'synthetic',refreshToken:'synthetic'}),authenticatedAudioPost:post}
 const service=new RecordingService(runtime as never,dependencies())
 await expect(service.recordingAnalysis({action,kind:'summary',accountScope:'test:11',routeKey:'dashscope/chosen',binding:{catalogReleaseId:'11',offeringRevisionId:'22',publicModelCode:'chosen'},dateStamp:new Date(2026,10,4).getTime()})).rejects.toMatchObject({code:'recording-analysis-account-changed'})
 expect(post).not.toHaveBeenCalled()
})
