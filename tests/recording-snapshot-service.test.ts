import { expect, it, vi } from 'vitest'
import { RecordingService, type RecordingServiceDependencies } from '../src/services/recording-service.js'
import type { ServiceRuntime } from '../src/services/service.js'

function fixture() {
  let userId = 42
  const post = vi.fn(async () => ({ status: 'unknown' }))
  const job = vi.fn(async () => ({ sessionId: 'audio-id' }))
  const runtime = { config: { environment: 'test', interwovenMomentsEnabled: true }, subscribeAccountScope: () => () => {}, requireSession: async () => ({ userId }), authenticatedAudioPost: post, stateStore: { getRecordingImportJob: job, uniqueCode: async () => 'test-unique-code-host-key' } } as unknown as ServiceRuntime
  const service = new RecordingService(runtime, {} as RecordingServiceDependencies)
  const openSession = vi.spyOn(service as any, 'openRecordingImportSessionRef').mockImplementation(async (ref) => {
    if (ref === 'foreign') throw new Error('foreign account ref')
    return { sessionId: 'audio-id' }
  })
  vi.spyOn(service as any, 'openRecordingImportRef').mockResolvedValue({ userId: 42, jobId: 'job' })
  return { service, post, job, openSession, changeAccount: () => { userId = 43 } }
}
it('queries owned opaque session refs without deriving historical metadata', async () => {
  const f = fixture()
  expect(await f.service.recordingSnapshot({ accountKey: 'test:42', sessionRef: 'owned' }, false)).toEqual({ status: 'unknown' })
  expect(f.post).toHaveBeenCalledWith('/api/v1/audio/get-recording-snapshot', { session_id: 'audio-id' }, { userId: 42 }, undefined, { bypassCache: true })
})
it('resolves durable import refs for independent snapshot writes', async () => {
  const f = fixture(), location = { status: 'timeout' as const, coordinate_system: 'wgs84' as const }
  await f.service.recordingSnapshot({ accountKey: 'test:42', importRef: 'local', upload_location: location }, true)
  expect(f.job).toHaveBeenCalledWith(42, 'job')
  expect(f.post).toHaveBeenCalledWith('/api/v1/audio/recording-snapshot', { session_id: 'audio-id', upload_location: location }, { userId: 42 }, undefined, { bypassCache: true })
})
it('rejects foreign account and refs before reaching Audio', async () => {
  const f = fixture()
  await expect(f.service.recordingSnapshot({ accountKey: 'test:9', sessionRef: 'owned' }, true)).rejects.toThrow('账号已切换')
  await expect(f.service.recordingSnapshot({ accountKey: 'test:42', sessionRef: 'foreign' }, false)).rejects.toThrow('foreign')
  expect(f.post).not.toHaveBeenCalled()
})
it('makes absent remote session retryable without touching the upload job', async () => {
  const f = fixture(); f.job.mockResolvedValueOnce({} as any)
  await expect(f.service.recordingSnapshot({ accountKey: 'test:42', importRef: 'local' }, true)).rejects.toMatchObject({ code: 'recording-snapshot-pending', retryable: true })
  expect(f.post).not.toHaveBeenCalled()
})
it('discards a detail response if account changes in flight', async () => {
  const f = fixture(); f.post.mockImplementationOnce(async () => { f.changeAccount(); return { status: 'uploaded' } })
  await expect(f.service.recordingSnapshot({ accountKey: 'test:42', sessionRef: 'owned' }, false)).rejects.toThrow('账号已切换')
})
it('strips internal device_uid from recordingSnapshot response and desktopRecordingDevice output', async () => {
  const f = fixture()
  f.post.mockResolvedValueOnce({
    status: 'uploaded',
    recording_device: {
      platform: 'desktop',
      name: 'Studio Mac',
      model: 'Mac15,6',
      device_uid: 'dsk-secret-uid-12345678',
      upload_channel: 'pc_direct',
    },
  } as any)
  const snapshot = await f.service.recordingSnapshot({ accountKey: 'test:42', sessionRef: 'owned' }, false)
  expect(snapshot.recording_device).toEqual({
    platform: 'desktop',
    name: 'Studio Mac',
    model: 'Mac15,6',
    upload_channel: 'pc_direct',
  })
  expect((snapshot.recording_device as Record<string, unknown>)?.device_uid).toBeUndefined()

  const localDev = await f.service.desktopRecordingDevice()
  expect(localDev.upload_channel).toBe('pc_direct')
  expect(localDev.device_uid).toBeUndefined()
})
it('strips internal device_uid from inbound recording_device before forwarding snapshot save', async () => {
  const f = fixture()
  await f.service.recordingSnapshot({
    accountKey: 'test:42',
    sessionRef: 'owned',
    recording_device: {
      platform: 'desktop',
      name: 'Studio Mac',
      model: 'Mac15,6',
      device_uid: 'dsk-should-not-forward-1234',
      upload_channel: 'pc_direct',
    },
  }, true)
  expect(f.post).toHaveBeenCalledWith(
    '/api/v1/audio/recording-snapshot',
    {
      session_id: 'audio-id',
      recording_device: {
        platform: 'desktop',
        name: 'Studio Mac',
        model: 'Mac15,6',
        upload_channel: 'pc_direct',
      },
    },
    { userId: 42 },
    undefined,
    { bypassCache: true },
  )

  // Malformed IPC null/array recording_device must be ignored safely without throwing TypeError.
  f.post.mockClear()
  const location = { status: 'timeout' as const, coordinate_system: 'wgs84' as const }
  await f.service.recordingSnapshot({
    accountKey: 'test:42',
    sessionRef: 'owned',
    recording_device: null as unknown as any,
    upload_location: location,
  }, true)
  expect(f.post).toHaveBeenCalledWith(
    '/api/v1/audio/recording-snapshot',
    { session_id: 'audio-id', upload_location: location },
    { userId: 42 },
    undefined,
    { bypassCache: true },
  )
})

it('enforces strict plain-object field whitelist on inbound/outbound recording_device and blocks host-owned browser device writes even without upload_location', async () => {
  const f = fixture()
  // 1. Inbound whitelist strips unknown keys, non-string fields, serial_number, firmware_version, source_tag, and non-client upload_channel.
  f.post.mockResolvedValueOnce({
    status: 'uploaded',
    recording_device: {
      platform: 'desktop',
      name: 'Studio Mac',
      upload_channel: 'pc_direct',
      serial_number: '2658DB36AE426580',
      firmware_version: '2.5.1',
      device_uid: 'secret-uid',
      hardware_uid: 'internal-leaked-hw',
      case_serial: 'secret-case',
    },
  } as any)
  const res = await f.service.recordingSnapshot({
    accountKey: 'test:42',
    sessionRef: 'owned',
    recording_device: {
      platform: 'desktop',
      name: 'Studio Mac',
      upload_channel: 'case_wifi' as any,
      serial_number: 'SPOOFED123456789',
      firmware_version: '9.9.9-spoofed',
      source_tag: 'spoofed-tag',
      extra_internal: 'drop-me',
    } as any,
  }, true)
  expect(f.post).toHaveBeenCalledWith(
    '/api/v1/audio/recording-snapshot',
    {
      session_id: 'audio-id',
      recording_device: { platform: 'desktop', name: 'Studio Mac' },
    },
    { userId: 42 },
    undefined,
    { bypassCache: true },
  )
  // Outbound whitelist preserves verified serial_number while stripping firmware_version, device_uid, and unknown internal keys.
  expect(res.recording_device).toEqual({
    platform: 'desktop',
    name: 'Studio Mac',
    upload_channel: 'pc_direct',
    serial_number: '2658DB36AE426580',
  })
  expect((res.recording_device as Record<string, unknown>)?.firmware_version).toBeUndefined()

  // 2. Host-owned job (recordingKind=1 or 3) unconditionally suppresses inbound browser recording_device
  // even when upload_location is omitted, falling back to read-only get-recording-snapshot.
  f.post.mockClear()
  f.job.mockResolvedValueOnce({ sessionId: 'audio-id', recordingKind: 1 } as any)
  await f.service.recordingSnapshot({
    accountKey: 'test:42',
    importRef: 'local',
    recording_device: { platform: 'desktop', name: 'Stale Browser Name', upload_channel: 'pc_direct' },
  }, true)
  expect(f.post).toHaveBeenCalledWith(
    '/api/v1/audio/get-recording-snapshot',
    { session_id: 'audio-id' },
    { userId: 42 },
    undefined,
    { bypassCache: true },
  )
})
it('projects device wear sessions across Host boundary with opaque cycle_id, collision-safe suffix, and zero raw SN/session_ids/firmware leak', async () => {
  const f = fixture()
  f.post.mockResolvedValueOnce({
    days: 14,
    truncated: true,
    sessions: [
      {
        recorder_id: '2658DB36AE426580',
        firmware_version: '2.5.1',
        start_at: 1_765_321_416_000,
        end_at: 1_765_358_952_000,
        duration_ms: 37_536_000,
        segment_count: 21,
        audio_bytes: 48_000_000,
        start_battery_pct: 94,
        end_battery_pct: 20,
        remaining_storage_bytes: 207_826_944,
        end_status: 'docked',
        session_ids: ['507f1f77bcf86cd799439011', '507f1f77bcf86cd799439012'],
      },
      {
        // Second cycle for the SAME pendant must not false-collide into a wider suffix.
        recorder_id: '2658DB36AE426580',
        firmware_version: '2.5.1',
        start_at: 1_765_200_000_000,
        end_at: 1_765_203_600_000,
        duration_ms: 3_600_000,
        segment_count: 2,
        audio_bytes: 6_000_000,
        end_status: 'docked',
        session_ids: ['507f1f77bcf86cd799439013'],
      },
    ],
  } as any)
  const result = await f.service.deviceWearSessions({ accountKey: 'test:42', days: 99, limit: 100 })
  expect(f.post).toHaveBeenCalledWith(
    '/api/v1/audio/device-wear-sessions',
    { days: 30, limit: 50 },
    { userId: 42 },
    undefined,
    { bypassCache: true },
  )
  expect(result.sessions).toHaveLength(2)
  expect(result.sessions[0]?.cycle_id).toMatch(/^wear-cycle-v1\.[A-Za-z0-9_-]{24}$/)
  expect(result.sessions[0]?.cycle_id).not.toBe(result.sessions[1]?.cycle_id)
  expect(result.sessions[0]?.recorder_suffix).toBe('6580')
  expect(result.sessions[1]?.recorder_suffix).toBe('6580')
  expect(result.sessions[0]?.end_status).toBe('docked')
  expect(result.truncated).toBe(true)
  const serialized = JSON.stringify(result)
  expect(serialized).not.toContain('2658DB36AE426580')
  expect(serialized).not.toContain('507f1f77bcf86cd799439011')
  expect(serialized).not.toContain('recorder_id')
  expect(serialized).not.toContain('session_ids')
  expect(serialized).not.toContain('firmware_version')
  expect(serialized).not.toContain('2.5.1')

  // Cycle ID is deterministic and independent of segment list mutations; colliding last-4 suffixes
  // across distinct pendants expand to 6 chars (never full 16-hex).
  f.post.mockResolvedValueOnce({
    days: 14,
    sessions: [
      null,
      { recorder_id: 'BAD_MISSING_BOUNDS' },
      {
        recorder_id: '2658DB36AE426580',
        start_at: 1_765_321_416_000,
        end_at: 1_765_358_952_000,
        duration_ms: 37_536_000,
        segment_count: 21,
        audio_bytes: 48_000_000,
        start_battery_pct: 999,
        end_status: 'unknown_future_enum',
        session_ids: ['different-segment-id'],
      },
      {
        recorder_id: '9999AABBCCDD6580',
        start_at: 1_765_300_000_000,
        end_at: 1_765_303_600_000,
        duration_ms: 3_600_000,
        segment_count: 1,
        audio_bytes: 1_024,
        session_ids: ['other-pendant-session'],
      },
    ],
  } as any)
  const colliding = await f.service.deviceWearSessions({ accountKey: 'test:42' })
  expect(colliding.sessions).toHaveLength(2)
  expect(colliding.sessions[0]?.cycle_id).toBe(result.sessions[0]?.cycle_id)
  expect(colliding.sessions[0]?.start_battery_pct).toBeUndefined()
  expect(colliding.sessions[0]?.end_status).toBeUndefined()
  expect(colliding.sessions[0]?.recorder_suffix).toBe('426580')
  expect(colliding.sessions[1]?.recorder_suffix).toBe('DD6580')
  const collidingSerialized = JSON.stringify(colliding)
  expect(collidingSerialized).not.toContain('2658DB36AE426580')
  expect(collidingSerialized).not.toContain('9999AABBCCDD6580')
  expect(collidingSerialized).not.toContain('different-segment-id')
  expect(collidingSerialized).not.toContain('other-pendant-session')

  await expect(f.service.deviceWearSessions({ accountKey: 'test:99' })).rejects.toThrow('账号已切换')
  f.post.mockImplementationOnce(async () => { f.changeAccount(); return { days: 14, sessions: [] } as any })
  await expect(f.service.deviceWearSessions({ accountKey: 'test:42' })).rejects.toThrow('账号已切换')
})
