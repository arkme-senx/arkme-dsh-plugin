import { describe, expect, it, vi } from 'vitest'
import { ArkmePluginError } from '../src/services/service.js'
import { CloudDeviceService, type CloudDeviceClock, type CloudDeviceRuntimePort } from '../src/local-device/cloud-device-service.js'
import { projectBoxUploadDisplay, projectDeviceCenterOverview } from '../src/local-device/projection.js'
import { parseCaseStatusJson } from '../src/local-case/uart-client.js'
import type { LocalCaseDevice } from '../src/local-case/contract.js'

function createFakeClock(initialWallMs = 1_750_000_000_000, initialMonoMs = 10_000) {
  let wall = initialWallMs
  let mono = initialMonoMs
  const clock: CloudDeviceClock & {
    advance(ms: number): void
    jumpWall(deltaMs: number): void
  } = {
    nowWallMs: () => wall,
    nowMonotonicMs: () => mono,
    advance(ms: number) {
      wall += ms
      mono += ms
    },
    jumpWall(deltaMs: number) {
      wall += deltaMs
    },
  }
  return clock
}

function makeMockRuntime(handlers: {
  deviceRead?: (path: string, body: Record<string, unknown>, options?: Record<string, unknown>) => Promise<unknown>
  devicePost?: (path: string, body: Record<string, unknown>, options?: Record<string, unknown>) => Promise<unknown>
  audioPost?: (path: string, body: Record<string, unknown>, options?: Record<string, unknown>) => Promise<unknown>
  userId?: () => number
  env?: 'prod' | 'test'
}): CloudDeviceRuntimePort {
  return {
    config: { environment: handlers.env ?? 'prod' },
    requireSession: async () => ({ userId: handlers.userId?.() ?? 42, accessToken: 'tok' }),
    authenticatedDeviceRead: async (path, body, _s, _sig, opts) =>
      (await handlers.deviceRead?.(path, body, opts as Record<string, unknown>)) as never,
    authenticatedDevicePost: async (path, body, _s, _sig, opts) =>
      (await handlers.devicePost?.(path, body, opts as Record<string, unknown>)) as never,
    authenticatedAudioPost: async (path, body, _s, _sig, opts) =>
      (await handlers.audioPost?.(path, body, opts as Record<string, unknown>)) as never,
  }
}

describe('Stage 1 CloudDeviceService & causal reconciliation', () => {
  it('uses atomic /hardware/inventory by default, falls back ONLY on 404/405 with atomic=false (disabling full-set removal)', async () => {
    const clock = createFakeClock()
    const calls: string[] = []
    const runtime = makeMockRuntime({
      deviceRead: async (path) => {
        calls.push(path)
        if (path === '/api/v1/device/hardware/inventory') {
          throw new ArkmePluginError('arkme-http-error', 'HTTP 404', false, 502, { upstreamStatus: 404 })
        }
        if (path === '/api/v1/device/get-bound-ls') {
          return {
            device_ls: [{ device_id: 'case_aaaa1111bbbb', status: 1, bound_at: 1000, uploading: false, can_unbind: false, binding_revision: '5' }],
          }
        }
        if (path === '/api/v1/device/hardware/list') {
          return {
            devices: [
              { device_id: 'case_aaaa1111bbbb', device_type: 'case', status: 1, bound_at: 1000, binding_revision: '5', access_generation: '1', applied_generation: '1' },
              { device_id: '0011223344556677', device_type: 'recorder', status: 1, bound_at: 1000, binding_revision: '3', case_id: 'case_aaaa1111bbbb', access_generation: '2', applied_generation: '2' },
            ],
            adoptions: [],
          }
        }
        if (path === '/api/v1/device/case/status') {
          return { server_time: clock.nowWallMs(), truncated: false, cases: [] }
        }
        return {}
      },
      audioPost: async () => ({ auto_summary_enabled: true, push_enabled: true, updated_at: 100 }),
    })

    const svc = new CloudDeviceService(runtime, clock)
    const overview = await svc.getOverview({ refresh: true })
    expect(calls).toContain('/api/v1/device/hardware/inventory')
    expect(calls).toContain('/api/v1/device/get-bound-ls')
    expect(calls).toContain('/api/v1/device/hardware/list')
    expect(overview.cloudAtomic).toBe(false)
    expect(overview.cases).toHaveLength(1)
    expect(overview.cases[0]!.canRemoveSet).toBe(false)
    expect(overview.cases[0]!.boundPendants[0]!.canRemove).toBe(false)
  })

  it('automatically chunks /case/status into <=16 batches when >16 bound cases or truncated=true', async () => {
    const clock = createFakeClock()
    const caseIds = Array.from({ length: 20 }, (_, i) => `case_${String(i).padStart(12, '0')}`)
    const statusBatches: number[] = []
    const runtime = makeMockRuntime({
      deviceRead: async (path, body) => {
        if (path === '/api/v1/device/hardware/inventory') {
          return {
            device_ls: caseIds.map(id => ({ device_id: id, status: 1, bound_at: 100, uploading: false, can_unbind: true, binding_revision: '1' })),
            devices: caseIds.map(id => ({ device_id: id, device_type: 'case', status: 1, bound_at: 100, binding_revision: '1', access_generation: '1', applied_generation: '1' })),
            adoptions: [],
            snapshot_at_ms: clock.nowWallMs(),
          }
        }
        if (path === '/api/v1/device/case/status') {
          const ids = (body.case_ids as string[] | undefined) ?? []
          statusBatches.push(ids.length)
          return { server_time: clock.nowWallMs(), truncated: false, cases: [] }
        }
        return {}
      },
      audioPost: async () => ({ auto_summary_enabled: true, push_enabled: true, updated_at: 1 }),
    })

    const svc = new CloudDeviceService(runtime, clock)
    await svc.getOverview({ refresh: true })
    expect(statusBatches).toEqual([16, 4])
  })

  it('enforces same-boot monotonic seq, does NOT compare seq across different boot_id, and detects wall-clock sleep jumps', async () => {
    const clock = createFakeClock(1_750_000_000_000, 10_000)
    let callIdx = 0
    const caseId = 'case_111122223333'
    const runtime = makeMockRuntime({
      deviceRead: async (path) => {
        if (path === '/api/v1/device/hardware/inventory') {
          return {
            device_ls: [{ device_id: caseId, status: 1, bound_at: 100, uploading: false, can_unbind: true, binding_revision: '2' }],
            devices: [{ device_id: caseId, device_type: 'case', status: 1, bound_at: 100, binding_revision: '2', access_generation: '1', applied_generation: '1' }],
            adoptions: [],
            snapshot_at_ms: clock.nowWallMs(),
          }
        }
        if (path === '/api/v1/device/case/status') {
          callIdx++
          if (callIdx === 1) {
            return {
              server_time: clock.nowWallMs(),
              cases: [{
                case_id: caseId,
                binding_revision: '2',
                reported_at: clock.nowWallMs() - 1000,
                telemetry: { case_id: caseId, environment: 'production', boot_id: 'boot_A', seq: 10, battery_pct: 80, external_power: false },
              }],
            }
          }
          if (callIdx === 2) {
            // Stale lower seq within SAME boot_A -> MUST be ignored!
            return {
              server_time: clock.nowWallMs(),
              cases: [{
                case_id: caseId,
                binding_revision: '2',
                reported_at: clock.nowWallMs(),
                telemetry: { case_id: caseId, environment: 'production', boot_id: 'boot_A', seq: 8, battery_pct: 20, external_power: false },
              }],
            }
          }
          // Fresh reboot boot_B with seq=1 (lower seq than 10!) but newer reported_at -> MUST be accepted!
          return {
            server_time: clock.nowWallMs(),
            cases: [{
              case_id: caseId,
              binding_revision: '2',
              reported_at: clock.nowWallMs(),
              telemetry: { case_id: caseId, environment: 'production', boot_id: 'boot_B', seq: 1, battery_pct: 77, external_power: false },
            }],
          }
        }
        return {}
      },
    })

    const svc = new CloudDeviceService(runtime, clock)
    await svc.fetchInventory()
    await svc.fetchCaseStatus([caseId])
    let map = await svc.fetchCaseStatus([caseId])
    expect(map.get(caseId)?.parsed.batteryPct).toBe(80)
    expect(map.get(caseId)?.parsed.seq).toBe(10)

    clock.advance(5_000)
    map = await svc.fetchCaseStatus([caseId])
    expect(map.get(caseId)?.parsed.bootId).toBe('boot_B')
    expect(map.get(caseId)?.parsed.seq).toBe(1)
    expect(map.get(caseId)?.parsed.batteryPct).toBe(77)

    // Simulate OS sleep / wall-clock jump (+60s wall while mono stays) -> marks pending revalidation
    clock.jumpWall(60_000)
    const overview = await svc.getOverview({ refresh: false })
    expect(overview.cases).toHaveLength(1)
    expect(overview.cases[0]!.observation.clockJumpPendingRevalidation).toBe(true)
    expect(overview.cases[0]!.observation.freshForControl).toBe(false)
    expect(map.get(caseId)?.clockJumpPendingRevalidation).toBe(true)
  })

  it('prevents stale post-removal resurrection via removedVersions fence and handles ambiguous timeout honestly', async () => {
    const clock = createFakeClock()
    const caseId = 'case_deadbeef1234'
    let invRev = '5'
    let removeMode: 'ok' | 'timeout' = 'ok'
    const postCalls: Array<{ path: string; body: Record<string, unknown> }> = []
    const readBypassFlags: boolean[] = []

    const runtime = makeMockRuntime({
      deviceRead: async (path, _body, opts) => {
        if (path === '/api/v1/device/hardware/inventory') {
          readBypassFlags.push(Boolean(opts?.bypassInFlight))
          return {
            device_ls: [{ device_id: caseId, status: 1, bound_at: 100, uploading: false, can_unbind: true, binding_revision: invRev }],
            devices: [{ device_id: caseId, device_type: 'case', status: 1, bound_at: 100, binding_revision: invRev, access_generation: '1', applied_generation: '1' }],
            adoptions: [],
            snapshot_at_ms: clock.nowWallMs(),
          }
        }
        return { server_time: clock.nowWallMs(), cases: [] }
      },
      devicePost: async (path, body) => {
        postCalls.push({ path, body })
        if (removeMode === 'timeout') {
          throw new ArkmePluginError('arkme-timeout', 'timeout', true, 504, { writeOutcomeUnknown: true })
        }
        return { device_ids: body.device_ids }
      },
      audioPost: async () => ({ auto_summary_enabled: true, push_enabled: true, updated_at: 1 }),
    })

    const svc = new CloudDeviceService(runtime, clock)
    await svc.getOverview({ refresh: true })

    // Remove succeeds; backend still returns stale rev=5 on next read -> fence MUST block resurrection!
    const res = await svc.removeHardwareNow({
      deviceIds: [caseId],
      expectedStates: { [caseId]: { binding_revision: '5' } },
    })
    expect(res.outcome).toBe('removed')
    expect(postCalls[0]!.path).toBe('/api/v1/device/hardware/remove-now')
    expect(readBypassFlags.at(-1)).toBe(true)
    expect(res.overview?.cases).toHaveLength(0)

    // Genuine rebind with strictly newer rev=6 -> MUST reappear!
    invRev = '6'
    const rebound = await svc.getOverview({ refresh: true })
    expect(rebound.cases).toHaveLength(1)

    // Ambiguous timeout -> MUST enter pending_reconcile without faking success
    removeMode = 'timeout'
    const pendingRes = await svc.removeHardwareNow({
      deviceIds: [caseId],
      expectedStates: { [caseId]: { binding_revision: '6' } },
    })
    expect(pendingRes.outcome).toBe('pending_reconcile')
    expect(pendingRes.overview?.cases[0]!.operation.pendingRemovalReconcile).toBe(true)
    expect(pendingRes.overview?.cases[0]!.canRemoveSet).toBe(false)
  })

  it('keeps adopt strict ({ recorder_id, case_id }) and NEVER sends time_zone on sync-settings get/set', async () => {
    const clock = createFakeClock()
    const audioCalls: Array<{ path: string; body: Record<string, unknown> }> = []
    const devicePosts: Array<{ path: string; body: Record<string, unknown> }> = []
    const runtime = makeMockRuntime({
      deviceRead: async (path) => {
        if (path === '/api/v1/device/hardware/inventory') {
          return { device_ls: [], devices: [], adoptions: [], snapshot_at_ms: clock.nowWallMs() }
        }
        return { server_time: clock.nowWallMs(), cases: [] }
      },
      devicePost: async (path, body) => {
        devicePosts.push({ path, body })
        return { device_id: body.recorder_id, case_id: body.case_id }
      },
      audioPost: async (path, body) => {
        audioCalls.push({ path, body })
        return { auto_summary_enabled: false, push_enabled: true, updated_at: 999 }
      },
    })

    const svc = new CloudDeviceService(runtime, clock)
    await svc.getSyncSettings()
    await svc.setSyncSettings({ autoSummaryEnabled: false })
    expect(audioCalls[0]).toEqual({ path: '/api/v1/audio/device-sync/settings/get', body: {} })
    expect(audioCalls[1]).toEqual({ path: '/api/v1/audio/device-sync/settings/set', body: { auto_summary_enabled: false } })
    expect('time_zone' in audioCalls[0]!.body).toBe(false)
    expect('time_zone' in audioCalls[1]!.body).toBe(false)

    await svc.adoptPendant({ caseId: 'case_aaaa1111bbbb', recorderId: '0011223344556677' })
    expect(devicePosts[0]).toEqual({
      path: '/api/v1/device/hardware/adopt',
      body: { recorder_id: '0011223344556677', case_id: 'case_aaaa1111bbbb' },
    })
  })
})

describe('Stage 1 pure projection invariants', () => {
  it('adjudicates cross-case borrowed pendant to ONE host by full serial, isolates rail_off, and isolates restricted USB cards', () => {
    const nowWall = 1_750_000_000_000
    const nowMono = 50_000
    const caseA = 'case_aaaa1111aaaa'
    const caseB = 'case_bbbb2222bbbb'
    const recSerial = 'AABBCCDDEEFF0011'

    // Case A has older parked observation (40s old); Case B has fresher live observation (2s old)
    const parsedA = parseCaseStatusJson({
      case_id: caseA,
      environment: 'production',
      boot_id: 'bA',
      seq: 5,
      rail: 'usb',
      recorders: [{ serial: recSerial, usb_live: false, observed_age_s: 40, bay: 1, firmware_version: '2.2.0' }],
    }, [], nowWall - 5_000)

    const parsedB = parseCaseStatusJson({
      case_id: caseB,
      environment: 'production',
      boot_id: 'bB',
      seq: 9,
      rail: 'usb',
      upload_running: true,
      wifi_connected: true,
      wifi_ssid: 'Studio',
      external_power: true,
      charging: true,
      battery_pct: 64,
      battery_mv: 4120,
      recorders: [{ serial: recSerial, usb_live: true, bay: 2, firmware_version: '2.2.0' }],
    }, [], nowWall - 2_000)

    const redactedLocalCase: LocalCaseDevice = {
      id: caseA,
      shortId: 'AAAA',
      name: '充电盒 AAAA',
      connected: true,
      portLabel: 'usbserial',
      environment: 'test',
      firmwareVersion: null,
      displayVersion: null,
      otaState: 'unknown',
      fwUartFrame: false,
      bootId: null,
      power: { externalPower: null, batteryPct: null, batteryMv: null, charging: null, rail: null },
      wifi: { connected: null, configured: null, ssid: null },
      sd: { mounted: null, state: null, health: null, totalBytes: null, freeBytes: null },
      syncRunning: false,
      uploadRunning: false,
      uploadPaused: false,
      ownershipWiping: false,
      telemetryRedacted: true,
      dockedPendants: [],
      firmwarePlan: {
        checkedAtMillis: nowWall,
        environment: 'test',
        caseAction: 'unavailable',
        caseAvailable: false,
        caseCurrentDisplayVersion: null,
        caseTargetVersion: null,
        caseTargetDisplayVersion: null,
        caseReleaseId: null,
        caseReleaseNotes: null,
        caseReasonCode: 'case-environment-mismatch',
        hasUpgradeablePendant: false,
        hasRecoveryPendant: false,
        allPendantsUpToDate: false,
        errorMessage: '环境不一致，已拦截',
      },
      upgradeJob: null,
      updatedAtMillis: nowWall,
    }

    const overview = projectDeviceCenterOverview({
      accountKey: 'prod:42',
      environment: 'production',
      nowWallMs: nowWall,
      nowMonotonicMs: nowMono,
      desktopUsbSupported: true,
      cloudInventory: {
        accountKey: 'production:42',
        environment: 'production',
        atomic: true,
        snapshotAtMs: nowWall,
        fetchedAtMs: nowWall,
        boundCases: [
          { deviceId: caseA, status: 1, boundAt: 10, uploading: false, canUnbind: false, bindingRevision: '1' },
          { deviceId: caseB, status: 1, boundAt: 20, uploading: true, canUnbind: true, bindingRevision: '1' },
        ],
        hardware: [
          { deviceId: caseA, deviceType: 'case', status: 1, boundAt: 10, bindingRevision: '1', caseId: null, accessGeneration: '1', appliedGeneration: '1', firmwareVersion: '1.4.2' },
          { deviceId: caseB, deviceType: 'case', status: 1, boundAt: 20, bindingRevision: '1', caseId: null, accessGeneration: '1', appliedGeneration: '1', firmwareVersion: '1.4.2' },
          { deviceId: recSerial, deviceType: 'recorder', status: 1, boundAt: 10, bindingRevision: '2', caseId: caseA, accessGeneration: '3', appliedGeneration: '3', firmwareVersion: '2.2.0' },
        ],
        adoptions: [],
      },
      cloudError: null,
      serverTimeMs: nowWall,
      cloudTelemetryByCaseId: new Map([
        [caseA, { caseId: caseA, bindingRevision: '1', reportedAtMs: nowWall - 5_000, serverAgeAtReceiveS: 5, conservativeAgeAtReceiveS: 6, requestRttS: 1, receivedMonotonicMs: nowMono, fetchedAtMonotonicMs: nowMono, clockJumpPendingRevalidation: false, parsed: parsedA }],
        [caseB, { caseId: caseB, bindingRevision: '1', reportedAtMs: nowWall - 2_000, serverAgeAtReceiveS: 2, conservativeAgeAtReceiveS: 3, requestRttS: 1, receivedMonotonicMs: nowMono, fetchedAtMonotonicMs: nowMono, clockJumpPendingRevalidation: false, parsed: parsedB }],
      ]),
      pendingRemovalIds: new Set(),
      localSnapshot: { supported: true, devices: [], cases: [redactedLocalCase] },
      localLiveParsedByCaseId: new Map(),
      syncSettings: null,
    })

    // Bound cases preserve exact server order (A then B), plus isolated restricted USB card as 3rd entry!
    expect(overview.cases).toHaveLength(3)
    const viewA = overview.cases[0]!
    const viewB = overview.cases[1]!
    const viewRedacted = overview.cases[2]!
    expect(viewA.id).toBe(caseA)
    expect(viewA.localCase).toBeNull() // Restricted USB card MUST NOT merge into cloud Case A!
    expect(viewRedacted.localCase?.telemetryRedacted).toBe(true)
    expect(viewRedacted.authorization.canReadTelemetry).toBe(false)

    // Pendant stays in Case A's boundPendants (never moves home) and shows Case B as single adjudicated host!
    expect(viewA.boundPendants).toHaveLength(1)
    expect(viewA.boundPendants[0]!.borrowedInOtherCase).toBe(true)
    expect(viewA.boundPendants[0]!.hostCaseId).toBe(caseB)
    expect(viewA.boundPendants[0]!.statusLabel).toBe('在充电盒 BBBB 中')
    // Case B lists it in extraDockedPendants pointing back to original Case A
    expect(viewB.extraDockedPendants).toHaveLength(1)
    expect(viewB.extraDockedPendants[0]!.ownershipLabel).toBe('原属充电盒 AAAA')
    // Case B is actively uploading via Wi-Fi -> pre-connect USB safety notice warns user!
    expect(viewB.connectionCard.usbSafetyWarning).toContain('上传录音')
    // External power hides battery percentage and NEVER exposes mV!
    expect(viewB.powerRow.label).toBe('充电中')
    expect(JSON.stringify(overview)).not.toContain('4120')
    expect(JSON.stringify(overview)).not.toContain('CHARGE_V')
  })

  it('enforces BoxUploadDisplay strict queue_total_known guard and 99% cap on finalizing', () => {
    const unknownTotal = projectBoxUploadDisplay({
      freshForDisplay: true,
      uploadRunning: true,
      uploadPaused: false,
      uploadAuto: true,
      uploadTask: {
        state: null,
        phase: 'sending',
        queueTotalKnown: false,
        queueBytes: null,
        queueTotalBytes: null,
        itemBytes: 500_000,
        itemTotalBytes: 1_000_000,
        streamBytes: 200_000,
        streamMs: 1_000,
        rateBps: 200_000,
        pendingCount: 2,
        blockedCount: 0,
        blockedReason: null,
        retryCount: 0,
        retryInS: null,
        reason: null,
        continuing: false,
      },
      wifiConnected: true,
      wifiConfigured: true,
      wifiInhibited: false,
      sdMounted: true,
      sdWriteBlocked: false,
      sdHealth: 'ok',
      hasActiveLocalUpgrade: false,
      remoteOtaBusy: false,
      cloudUploadingBadge: false,
    })
    expect(unknownTotal.kind).toBe('activity')
    expect(unknownTotal.percent).toBeNull()
    expect(unknownTotal.label).toBe('上传中…')

    const finalizing = projectBoxUploadDisplay({
      freshForDisplay: true,
      uploadRunning: true,
      uploadPaused: false,
      uploadAuto: true,
      uploadTask: {
        state: null,
        phase: 'confirming',
        queueTotalKnown: true,
        queueBytes: 1_000_000,
        queueTotalBytes: 1_000_000,
        itemBytes: 1_000_000,
        itemTotalBytes: 1_000_000,
        streamBytes: null,
        streamMs: null,
        rateBps: null,
        pendingCount: 0,
        blockedCount: 0,
        blockedReason: null,
        retryCount: 0,
        retryInS: null,
        reason: null,
        continuing: false,
      },
      wifiConnected: true,
      wifiConfigured: true,
      wifiInhibited: false,
      sdMounted: true,
      sdWriteBlocked: false,
      sdHealth: 'ok',
      hasActiveLocalUpgrade: false,
      remoteOtaBusy: false,
      cloudUploadingBadge: false,
    })
    expect(finalizing.kind).toBe('activity')
    expect(finalizing.percent).toBe(99)
    expect(finalizing.label).toBe('保存中…')
  })

  it('fuses USB-connected bound pendant as USB 直连 without duplicating in directRecorders, while keeping foreign USB pendants isolated', () => {
    const now = 1_767_139_200_000
    const caseId = 'case_112233445566'
    const boundSerial = '94FD7F7E57BACD2A'
    const foreignSerial = 'DEADBEEFCAFEBABE'

    const overview = projectDeviceCenterOverview({
      accountKey: 'prod:11',
      environment: 'production',
      nowWallMs: now,
      nowMonotonicMs: 10_000,
      desktopUsbSupported: true,
      cloudInventory: {
        accountKey: 'production:11',
        environment: 'production',
        atomic: true,
        snapshotAtMs: now,
        fetchedAtMs: now,
        boundCases: [{ deviceId: caseId, status: 1, boundAt: 1000, uploading: false, canUnbind: true, bindingRevision: '1' }],
        hardware: [
          { deviceId: caseId, deviceType: 'case', status: 1, boundAt: 1000, bindingRevision: '1', caseId: null, accessGeneration: '1', appliedGeneration: '1', firmwareVersion: '1.4.2' },
          { deviceId: boundSerial, deviceType: 'recorder', status: 1, boundAt: 1000, bindingRevision: '2', caseId, accessGeneration: '2', appliedGeneration: '2', firmwareVersion: '2.5.6' },
        ],
        adoptions: [],
      },
      cloudError: null,
      serverTimeMs: now,
      cloudTelemetryByCaseId: new Map(),
      pendingRemovalIds: new Set(),
      localSnapshot: {
        supported: true,
        recorderPortsPresent: true,
        presentRecorderSerials: [boundSerial, foreignSerial],
        pendantUsbBySerial: {
          [boundSerial]: {
            recorderId: boundSerial,
            portPresent: true,
            firmwareVersion: '2.5.6',
            storage: {
              status: 'ready',
              totalBytes: 517_808_128,
              usedBytes: 480_080_000,
              remainingBytes: 37_728_128,
              remainingSeconds: 1800,
              generation: 2,
            },
            sync: null,
            updatedAtMs: now,
          },
        },
        devices: [
          {
            id: 'a'.repeat(64),
            name: '吊坠 CD2A',
            serialNumber: boundSerial,
            connected: true,
            usbMode: 'current_pendant_readonly',
            firmwareVersion: '2.5.6',
            storage: null,
            recordings: [],
            recordingCount: 0,
            updatedAtMillis: now,
            job: null,
          },
          {
            id: 'b'.repeat(64),
            name: '吊坠 BABE',
            serialNumber: foreignSerial,
            connected: true,
            usbMode: 'current_pendant_readonly',
            firmwareVersion: '2.5.6',
            storage: null,
            recordings: [],
            recordingCount: 0,
            updatedAtMillis: now,
            job: null,
          },
        ],
        cases: [],
      },
      localLiveParsedByCaseId: new Map(),
      syncSettings: null,
    })

    // Bound pendant fuses under its case as USB 直连 (NEVER 未在盒中!)
    const boundPendant = overview.cases[0]!.boundPendants[0]!
    expect(boundPendant.id).toBe(boundSerial)
    expect(boundPendant.statusLabel).toBe('USB 直连')
    expect(boundPendant.statusTone).toBe('ok')
    expect(boundPendant.observation.channel).toBe('usb_live')
    expect(boundPendant.authorization.canControlUsb).toBe(true)
    expect(boundPendant.directUsb?.portPresent).toBe(true)
    expect(boundPendant.directUsb?.storage?.usedBytes).toBe(480_080_000)

    // Summary badge reflects direct USB bound pendant
    expect(overview.summaryBadge.label).toContain('USB')

    // Zero duplication: bound pendant removed from directRecorders, while foreign pendant stays isolated!
    expect(overview.directRecorders.map(d => d.serialNumber)).toEqual([foreignSerial])
  })
})
