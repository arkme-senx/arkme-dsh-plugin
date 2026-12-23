import { expect, it, vi } from 'vitest'
import { RecordingService, type RecordingServiceDependencies } from '../src/services/recording-service.js'
import type { ServiceRuntime } from '../src/services/service.js'

function fixture() {
  let userId = 42
  const post = vi.fn(async () => ({ status: 'unknown' }))
  const job = vi.fn(async () => ({ sessionId: 'audio-id' }))
  const runtime = { config: { environment: 'test', interwovenMomentsEnabled: true }, subscribeAccountScope: () => () => {}, requireSession: async () => ({ userId }), authenticatedAudioPost: post, stateStore: { getRecordingImportJob: job } } as unknown as ServiceRuntime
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
  // 1. Inbound whitelist strips unknown keys, non-string fields, serial_number, source_tag, and non-client upload_channel.
  f.post.mockResolvedValueOnce({
    status: 'uploaded',
    recording_device: {
      platform: 'desktop',
      name: 'Studio Mac',
      upload_channel: 'pc_direct',
      serial_number: '2658DB36AE426580',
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
  // Outbound whitelist preserves serial_number while stripping device_uid and unknown internal keys.
  expect(res.recording_device).toEqual({
    platform: 'desktop',
    name: 'Studio Mac',
    upload_channel: 'pc_direct',
    serial_number: '2658DB36AE426580',
  })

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

it('projects whitelisted audio_bytes, capture_telemetry, and mobile_ble origin while stripping raw/unknown fields', async () => {
  const f = fixture()
  vi.spyOn(f.service as any, 'recordingOriginRefKey').mockResolvedValue(Buffer.alloc(32, 7))
  f.post.mockResolvedValueOnce({
    status: 'uploaded',
    start_at: 1_791_936_000_000,
    end_at: 1_791_937_800_000,
    duration: 1_800_000,
    audio_bytes: 7_340_032,
    recorder_id: 'RAW_SECRET_SHOULD_DROP',
    capture_snapshot: { start_battery_mv: 4120, boot_id: '1122334455667788' },
    unexpected_internal: 'must-not-pass',
    origin: {
      origin_key: 'pendant:4B7578E2542101B4',
      origin_kind: 'pendant',
      display_name: '吊坠 01B4',
      recorder_serial: '4B7578E2542101B4',
      upload_channel: 'case_wifi',
      provenance: 'verified_hardware',
    },
    capture_telemetry: {
      start_battery_pct: 94,
      end_battery_pct: 86,
      remaining_storage_bytes: 0,
      end_status: 'storage_full',
      start_battery_mv: 4120,
      boot_id: '1122334455667788',
      continuous_recording: {
        start_at: 1_791_934_200_000,
        end_at: 1_791_937_800_000,
        total_duration_ms: 3_600_000,
        start_battery_pct: 98,
        end_battery_pct: 86,
        is_final: true,
        segment_index: 2,
      },
    },
  } as any)

  const snapshot = await f.service.recordingSnapshot({ accountKey: 'test:42', sessionRef: 'owned' }, false)
  expect(snapshot.audio_bytes).toBe(7_340_032)
  expect(snapshot.origin?.uploadChannel).toBe('case_wifi')
  expect(snapshot.capture_telemetry).toEqual({
    start_battery_pct: 94,
    end_battery_pct: 86,
    remaining_storage_bytes: 0,
    end_status: 'storage_full',
    continuous_recording: {
      start_at: 1_791_934_200_000,
      end_at: 1_791_937_800_000,
      total_duration_ms: 3_600_000,
      start_battery_pct: 98,
      end_battery_pct: 86,
      is_final: true,
    },
  })

  // Out-of-Date-range continuous_recording timestamps (> 8.64e15 ms) drop only the continuous summary
  f.post.mockResolvedValueOnce({
    status: 'uploaded',
    capture_telemetry: {
      start_battery_pct: 80,
      end_battery_pct: 75,
      end_status: 'docked',
      continuous_recording: {
        start_at: 1_791_934_200_000,
        end_at: 8_700_000_000_000_000,
        total_duration_ms: 3_600_000,
        is_final: true,
      },
    },
  } as any)
  const outOfRange = await f.service.recordingSnapshot({ accountKey: 'test:42', sessionRef: 'owned-oor' }, false)
  expect(outOfRange.capture_telemetry).toEqual({
    start_battery_pct: 80,
    end_battery_pct: 75,
    end_status: 'docked',
  })
  const serialized = JSON.stringify(snapshot)
  expect(serialized).not.toContain('RAW_SECRET_SHOULD_DROP')
  expect(serialized).not.toContain('must-not-pass')
  expect(serialized).not.toContain('start_battery_mv')
  expect(serialized).not.toContain('boot_id')
  expect(serialized).not.toContain('segment_index')

  // mobile_ble pendant clip MUST strip battery/storage even if full telemetry arrives
  f.post.mockResolvedValueOnce({
    status: 'uploaded',
    audio_bytes: 2_097_152,
    origin: {
      origin_key: 'pendant:4B7578E2542101B4',
      origin_kind: 'pendant',
      display_name: '吊坠 01B4',
      recorder_serial: '4B7578E2542101B4',
      upload_channel: 'mobile_ble',
      provenance: 'verified_hardware',
    },
    capture_telemetry: {
      start_battery_pct: 94,
      end_battery_pct: 86,
      remaining_storage_bytes: 4096,
      end_status: 'docked',
    },
  } as any)
  const bleSnapshot = await f.service.recordingSnapshot({ accountKey: 'test:42', sessionRef: 'owned-ble' }, false)
  expect(bleSnapshot.origin?.uploadChannel).toBe('mobile_ble')
  expect(bleSnapshot.capture_telemetry).toEqual({ is_window_slice: true })

  // Unconditional mobile_ble isolation even when origin metadata is incomplete or legacy_hardware
  f.post.mockResolvedValueOnce({
    status: 'uploaded',
    audio_bytes: 1_048_576,
    origin: {
      origin_kind: 'legacy_hardware',
      upload_channel: 'mobile_ble',
    },
    capture_telemetry: {
      start_battery_pct: 88,
      end_battery_pct: 75,
      remaining_storage_bytes: 8192,
      end_status: 'docked',
    },
  } as any)
  const incompleteBleSnapshot = await f.service.recordingSnapshot({ accountKey: 'test:42', sessionRef: 'owned-ble-legacy' }, false)
  expect(incompleteBleSnapshot.capture_telemetry).toEqual({ is_window_slice: true })

  // Window slice strips battery/storage and non-whitelisted end_status is dropped
  f.post.mockResolvedValueOnce({
    status: 'uploaded',
    capture_telemetry: {
      is_window_slice: true,
      start_battery_pct: 90,
      remaining_storage_bytes: 4096,
      end_status: 'docked',
    },
  } as any)
  const sliceSnap = await f.service.recordingSnapshot({ accountKey: 'test:42', sessionRef: 'owned' }, false)
  expect(sliceSnap.capture_telemetry).toEqual({ is_window_slice: true })

  f.post.mockResolvedValueOnce({
    status: 'uploaded',
    capture_telemetry: {
      start_battery_pct: 80,
      end_status: 'segment_rotate',
    },
  } as any)
  const rotatedSnap = await f.service.recordingSnapshot({ accountKey: 'test:42', sessionRef: 'owned' }, false)
  expect(rotatedSnap.capture_telemetry).toEqual({ start_battery_pct: 80 })
})

it('aligns upload_location projection with jotmo-audio contract (wgs84, 1024B UTF-8 address, non-available stripping)', async () => {
  const f = fixture()
  const ascii600 = 'A'.repeat(600)
  const utf8Over1024 = '中'.repeat(342) // 342 * 3 = 1026 UTF-8 bytes (> 1024)
  const utf8Exact1024 = `${'中'.repeat(341)}a` // 341 * 3 + 1 = 1024 UTF-8 bytes

  // 1. 600B ASCII address on valid WGS84 available location is preserved.
  f.post.mockResolvedValueOnce({
    status: 'uploaded',
    upload_location: {
      status: 'available',
      coordinate_system: 'wgs84',
      latitude: 30.2741,
      longitude: 120.1551,
      captured_at: 1_791_936_000_000,
      accuracy_meters: 12.5,
      address: ascii600,
    },
  } as any)
  const snap600 = await f.service.recordingSnapshot({ accountKey: 'test:42', sessionRef: 'owned' }, false)
  expect(snap600.upload_location).toEqual({
    status: 'available',
    coordinate_system: 'wgs84',
    latitude: 30.2741,
    longitude: 120.1551,
    captured_at: 1_791_936_000_000,
    accuracy_meters: 12.5,
    address: ascii600,
  })

  // 2. Exact 1024B UTF-8 address is preserved; >1024B multi-byte UTF-8 address is dropped without dropping valid coordinates.
  f.post.mockResolvedValueOnce({
    status: 'uploaded',
    upload_location: {
      status: 'available',
      coordinate_system: 'wgs84',
      latitude: 30.2741,
      longitude: 120.1551,
      captured_at: 1_791_936_000_000,
      address: utf8Exact1024,
    },
  } as any)
  const snap1024 = await f.service.recordingSnapshot({ accountKey: 'test:42', sessionRef: 'owned' }, false)
  expect(snap1024.upload_location?.address).toBe(utf8Exact1024)

  f.post.mockResolvedValueOnce({
    status: 'uploaded',
    upload_location: {
      status: 'available',
      coordinate_system: 'wgs84',
      latitude: 30.2741,
      longitude: 120.1551,
      captured_at: 1_791_936_000_000,
      address: utf8Over1024,
    },
  } as any)
  const snapOver = await f.service.recordingSnapshot({ accountKey: 'test:42', sessionRef: 'owned' }, false)
  expect(snapOver.upload_location).toEqual({
    status: 'available',
    coordinate_system: 'wgs84',
    latitude: 30.2741,
    longitude: 120.1551,
    captured_at: 1_791_936_000_000,
  })

  // 3. Unknown or missing coordinate_system is rejected (never coerced into wgs84).
  for (const badCoord of ['gcj02', 'bd09', '', undefined]) {
    f.post.mockResolvedValueOnce({
      status: 'uploaded',
      upload_location: {
        status: 'available',
        ...(badCoord === undefined ? {} : { coordinate_system: badCoord }),
        latitude: 30.2741,
        longitude: 120.1551,
        captured_at: 1_791_936_000_000,
        address: 'Hangzhou',
      },
    } as any)
    const snapBadCoord = await f.service.recordingSnapshot({ accountKey: 'test:42', sessionRef: 'owned' }, false)
    expect(snapBadCoord.upload_location).toBeUndefined()
  }

  // 4. Non-available status strips latitude, longitude, accuracy_meters, and address while preserving status/coordinate_system/captured_at.
  f.post.mockResolvedValueOnce({
    status: 'uploaded',
    upload_location: {
      status: 'denied',
      coordinate_system: 'wgs84',
      captured_at: 1_791_936_000_000,
      latitude: 30.2741,
      longitude: 120.1551,
      accuracy_meters: 5,
      address: 'Should Be Stripped',
    },
  } as any)
  const snapDenied = await f.service.recordingSnapshot({ accountKey: 'test:42', sessionRef: 'owned' }, false)
  expect(snapDenied.upload_location).toEqual({
    status: 'denied',
    coordinate_system: 'wgs84',
    captured_at: 1_791_936_000_000,
  })
})
