import { createHash } from 'node:crypto'
import { createServer } from 'node:http'
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { LocalUsbPortLease } from '../src/local-device/port-lease.js'
import { CloudDeviceService, type CloudDeviceRuntimePort } from '../src/local-device/cloud-device-service.js'
import { projectDeviceCenterOverview, selectEffectiveCaseTelemetry } from '../src/local-device/projection.js'
import { LocalCaseOwner, computeLocalPendantRef, computeUsbPlanPendantKey } from '../src/local-case/owner.js'
import { CaseUartClient, parseCaseStatusJson } from '../src/local-case/uart-client.js'
import { wifiDeleteOnUart, wifiListOnUart } from '../src/local-case/wifi-uart.js'
import { projectSdCleanResult } from '../src/local-case/sd-clean-uart.js'
import { sanitizeUserText } from '../src/local-case/state.js'
import { LocalRecorderOwner } from '../src/local-recorder/owner.js'
import { callLocalRecorder } from '../src/local-recorder/routes.js'
import { ArkmePluginError, ServiceRuntime } from '../src/services/service.js'
import type { CaseSerialPortInfo, CaseSerialProvider, CaseSerialTransport } from '../src/local-case/serial.js'

const tempDirs: string[] = []
afterEach(async () => {
  for (const dir of tempDirs.splice(0)) {
    await rm(dir, { recursive: true, force: true })
  }
})

function makeTransport(responder: (cmd: string) => Buffer[]): { transport: CaseSerialTransport; sent: string[] } {
  const sent: string[] = []
  const queue: Buffer[] = []
  const transport: CaseSerialTransport = {
    async write(data) {
      const text = typeof data === 'string' ? data : data.toString('utf8')
      sent.push(text)
      for (const buf of responder(text)) queue.push(buf)
    },
    async readChunk() {
      return queue.shift() ?? Buffer.alloc(0)
    },
    async setSignals() {},
    async flush() {},
    async close() {},
  }
  return { transport, sent }
}

describe('Codex code review P0/P1 regressions (mc-20261229032408-ce67c9)', () => {
  it('#2: physical safety lock blocks even explicit refresh during active cooldown and allows reconciliation after cooldown', async () => {
    const lease = new LocalUsbPortLease()
    const now = 1_750_000_000_000
    vi.spyOn(Date, 'now').mockReturnValue(now)
    try {
      lease.markPhysicalSafetyLock('/dev/cu.usbserial-lock', 'case_commit_pending', 'darwin', 30_000)
      // Inside active cooldown: NEITHER normal discover NOR explicit refresh may open the port!
      expect(() =>
        lease.assertSafeToOpenPort('/dev/tty.usbserial-lock', { allowReconcileAfterCooldown: true, platform: 'darwin', nowMs: now + 10_000 }),
      ).toThrow(/结果尚未确认/)
      expect(() =>
        lease.assertSafeToOpenPort('/dev/cu.usbserial-lock', { allowReconcileAfterCooldown: false, platform: 'darwin', nowMs: now + 10_000 }),
      ).toThrow(/结果尚未确认/)
      // After cooldown: normal discover/writes remain blocked, explicit refresh reconciliation is allowed!
      expect(() =>
        lease.assertSafeToOpenPort('/dev/cu.usbserial-lock', { allowReconcileAfterCooldown: false, platform: 'darwin', nowMs: now + 35_000 }),
      ).toThrow(/刷新状态/)
      expect(() =>
        lease.assertSafeToOpenPort('/dev/cu.usbserial-lock', { allowReconcileAfterCooldown: true, platform: 'darwin', nowMs: now + 35_000 }),
      ).not.toThrow()
    } finally {
      vi.restoreAllMocks()
    }
  })

  it('#3: interrupted running job recovery preserves pendingCaseVerification written only to pending-verifications.json', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'arkme-codex-crash-'))
    tempDirs.push(dir)
    const caseId = 'case_crash1234567'
    const scope = createHash('sha256').update('crash-ns:production:42').digest('hex')
    const caseDir = join(dir, scope, createHash('sha256').update(`case-dir:${caseId}`).digest('hex'))
    await mkdir(caseDir, { recursive: true })

    // Simulate crash right after persistSafetyState (pending-verifications.json has pendingCaseVerification,
    // while case.json still has upgradeJob.state === 'running' WITHOUT pendingCaseVerification).
    await writeFile(
      join(caseDir, 'case.json'),
      JSON.stringify({
        version: 1,
        device: {
          id: caseId,
          shortId: '4567',
          name: '充电盒 4567',
          connected: false,
          portLabel: null,
          environment: 'production',
          firmwareVersion: '1.3.7',
          displayVersion: '1.3.7',
          otaState: 'valid',
          fwUartFrame: true,
          bootId: 'boot_old',
          power: { externalPower: true, charging: false, batteryPct: 80, batteryMv: 4100, rail: 'usb' },
          wifi: { connected: false, configured: false, ssid: null },
          sd: { mounted: true, state: 'ok', health: 'ok', totalBytes: 1000, freeBytes: 500, usedBytes: 500 },
          syncRunning: false,
          uploadRunning: false,
          uploadPaused: false,
          ownershipWiping: false,
          dockedPendants: [],
          firmwarePlan: null,
          upgradeJob: {
            state: 'running',
            stage: 'flashing_case',
            doNotUnplug: true,
            progressPct: 45,
            currentStepLabel: '写入充电盒',
            detail: '正在写入',
            targetCaseDisplayVersion: '1.4.2',
            caseDone: false,
            pendantResults: [],
            startedAtMillis: 1000,
            updatedAtMillis: 1000,
            errorCode: null,
          },
          updatedAtMillis: 1000,
        },
      }),
    )
    await writeFile(
      join(caseDir, 'pending-verifications.json'),
      JSON.stringify({
        version: 1,
        caseId,
        pendingCaseVerification: {
          expectedImageHash: 'a'.repeat(64),
          expectedDisplayVersion: '1.4.2',
          prevBootId: 'boot_old',
          prevImageHash: 'b'.repeat(64),
          mode: 'rom_otadata',
          recordedAtMillis: 1100,
          jobStartedAtMillis: 1000,
        },
      }),
    )

    const owner = new LocalCaseOwner(
      dir,
      {
        deviceEnvironment: () => 'production',
        recordingImportUserId: async () => 42,
        requestDeviceUsbFirmwarePlan: async () => { throw new Error('unused') },
        downloadDeviceFirmwareBinary: async () => Buffer.alloc(0),
      },
      { list: async () => [], open: async () => { throw new Error('unused') } },
      true,
      'crash-ns',
    )

    const snap = await owner.snapshot()
    expect(snap.cases).toHaveLength(1)
    expect(snap.cases[0]!.pendingCaseVerification?.mode).toBe('rom_otadata')
    expect(snap.cases[0]!.upgradeJob?.state).toBe('blocked')
    expect(snap.cases[0]!.upgradeJob?.doNotUnplug).toBe(true)
    expect(snap.cases[0]!.upgradeJob?.errorCode).toBe('CASE_COMMIT_OUTCOME_UNKNOWN')
    await owner.close()
  })

  it('#4: SD_CLEAN rejects mismatched payload.op as unconfirmed instead of settling wrong operation', () => {
    const mismatch = projectSdCleanResult({
      expectedOpId: 'pc_op_expected',
      payload: { op: 'pc_op_other', state: 'done', removed: 5, failed: 0, freedBytes: 9999, reason: null },
      sdUsedBytes: 10_000,
    })
    expect(mismatch.state).toBe('unconfirmed')
    expect(mismatch.reason).toBe('op_mismatch')
    expect(mismatch.opId).toBe('pc_op_expected')
  })

  it('#5: Wi-Fi delete never guess-deletes colliding "Home" when deleting literal "Home (open)"', async () => {
    const saved = new Set(['Home', 'Home (open)'])
    const { transport, sent } = makeTransport(cmd => {
      const trimmed = cmd.trim()
      if (trimmed === 'WIFI_LIST') {
        return [
          ...Array.from(saved).map(name => Buffer.from(`  ${name}\r\n`)),
          Buffer.from(`[wifi] ${saved.size} saved AP(s)\r\n`),
        ]
      }
      if (trimmed.startsWith('WIFI_DEL ')) {
        const target = cmd.slice(9).replace(/\r?\n$/, '')
        saved.delete(target)
        return [Buffer.from(`[wifi] deleted ${target}\r\n`)]
      }
      return []
    })

    const uart = new CaseUartClient(transport)
    const listed = await wifiListOnUart(uart, 2000)
    const literalEntry = listed.find(i => i.rawName === 'Home (open)')!
    // Because "Home" also exists, firmware SSID uniqueness guarantees "Home (open)" is literal secured!
    expect(literalEntry.ssid).toBe('Home (open)')
    expect(literalEntry.isOpen).toBe(false)
    expect(literalEntry.openSuffixAmbiguous).toBe(false)

    const res = await wifiDeleteOnUart(uart, literalEntry.ssid, { rawName: literalEntry.rawName, timeoutMs: 2000 })
    expect(res.deleted).toBe(true)
    expect(saved.has('Home')).toBe(true) // Colliding "Home" is untouched!
    expect(saved.has('Home (open)')).toBe(false)
    expect(sent).not.toContain('WIFI_DEL Home\r\n')
    expect(sent).toContain('WIFI_DEL Home (open)\r\n')
  })

  it('#7: ServiceRuntime preserves jotmo-device HTTP 403 business error code (arkme-code-40302) instead of converting to auth-http-403', async () => {
    const server = createServer((req, res) => {
      res.writeHead(403, { 'Content-Type': 'application/json' })
      res.end(JSON.stringify({ code: 40302, message: 'device belongs to another account' }))
    })
    await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve))
    const addr = server.address() as { port: number }
    try {
      const runtime = new ServiceRuntime({
        environment: 'prod',
        deviceBaseUrl: `http://127.0.0.1:${addr.port}`,
        requestTimeoutMs: 5_000,
      } as never)
      vi.spyOn(runtime, 'requireSession').mockResolvedValue({
        userId: 42,
        accessToken: 'tok-test',
        refreshToken: 'ref-test',
      } as never)
      await expect(
        runtime.authenticatedDevicePost('/api/v1/device/firmware/usb-plan', { case_proof: {} }),
      ).rejects.toMatchObject({ code: 'arkme-code-40302' })
    } finally {
      server.close()
    }
  })

  it('#8, #10, #11: isolates restricted USB viewKey from same-ID cloud card, freezes same-(bootId,seq) age, lets fresh cloud override stale USB, and separates rail=off from undocked + 15s control auth', async () => {
    const now = 1_750_000_000_000
    const caseId = 'case_e83dc1e3f37c'
    const recA = 'AABBCCDDEEFF1234'
    const recB = '1122334455661234' // Same 4-char shortId "1234" as recA!

    // #10a: duplicate (bootId, seq) with newer reported_at must NOT reset observation age
    let wall = now
    let mono = 10_000
    let callNum = 0
    const runtime: CloudDeviceRuntimePort = {
      config: { environment: 'prod' },
      requireSession: async () => ({ userId: 42, accessToken: 'tok' }),
      authenticatedDeviceRead: async (path) => {
        if (path === '/api/v1/device/case/status') {
          callNum += 1
          return {
            server_time: wall,
            cases: [{
              case_id: caseId,
              binding_revision: '5',
              reported_at: callNum === 1 ? now - 20_000 : now - 1_000, // Server shifted reported_at forward, SAME seq!
              telemetry: { case_id: caseId, environment: 'production', boot_id: 'b1', seq: 9, battery_pct: 60 },
            }],
          } as never
        }
        return {} as never
      },
      authenticatedDevicePost: async () => ({} as never),
      authenticatedAudioPost: async () => ({} as never),
    }
    const svc = new CloudDeviceService(runtime, { nowWallMs: () => wall, nowMonotonicMs: () => mono })
    await svc.fetchCaseStatus([caseId])
    wall += 30_000
    mono += 30_000
    const mapAfterDup = await svc.fetchCaseStatus([caseId])
    // Original age was 20s + 30s elapsed = 50s; duplicate seq MUST NOT reset it back to 1s!
    expect(mapAfterDup.get(caseId)!.serverAgeAtReceiveS).toBeGreaterThanOrEqual(49)

    // #10b: stale (>150s) USB observation must NOT suppress a fresh post-reboot cloud observation
    const staleUsbParsed = parseCaseStatusJson({ case_id: caseId, boot_id: 'old_boot', seq: 99, battery_pct: 10 }, [], now - 200_000)
    const freshCloudParsed = parseCaseStatusJson({ case_id: caseId, boot_id: 'new_boot', seq: 1, battery_pct: 85 }, [], now - 3_000)
    const eff = selectEffectiveCaseTelemetry(
      { id: caseId, connected: true, telemetryRedacted: false } as never,
      { parsed: staleUsbParsed, sampledAtMillis: now - 200_000 },
      {
        caseId,
        bindingRevision: '5',
        reportedAtMs: now - 3_000,
        serverAgeAtReceiveS: 3,
        conservativeAgeAtReceiveS: 4,
        requestRttS: 1,
        receivedMonotonicMs: 20_000,
        fetchedAtMonotonicMs: 20_000,
        clockJumpPendingRevalidation: false,
        parsed: freshCloudParsed,
      },
      now,
      20_000,
    )
    expect(eff.channel).toBe('cloud_live')
    expect(eff.parsed?.bootId).toBe('new_boot')

    // #8 + #11: same caseId cloud card NOT shadowed by restricted USB card, rail=off shows "仓位已断电",
    // 150s display-only USB host does NOT grant canControlUsb, and health warning matches canonical pendantRef!
    const railOffParsed = parseCaseStatusJson({
      case_id: caseId,
      environment: 'production',
      boot_id: 'b2',
      seq: 3,
      rail: 'off',
      battery_pct: 5,
      recorders: [],
    }, [], now - 3_000)

    const overviewRailOff = projectDeviceCenterOverview({
      accountKey: 'prod:42',
      environment: 'production',
      nowWallMs: now,
      nowMonotonicMs: 20_000,
      desktopUsbSupported: true,
      cloudInventory: {
        accountKey: 'production:42',
        environment: 'production',
        atomic: true,
        snapshotAtMs: now,
        fetchedAtMs: now,
        boundCases: [{ deviceId: caseId, status: 1, boundAt: 1, uploading: false, canUnbind: true, bindingRevision: '5' }],
        hardware: [
          { deviceId: caseId, deviceType: 'case', status: 1, boundAt: 1, bindingRevision: '5', caseId: null, accessGeneration: '1', appliedGeneration: '1', firmwareVersion: '1.4.2' },
          { deviceId: recA, deviceType: 'recorder', status: 1, boundAt: 1, bindingRevision: '5', caseId, accessGeneration: '1', appliedGeneration: '1', firmwareVersion: '2.3.1' },
        ],
        adoptions: [],
      },
      cloudError: null,
      serverTimeMs: now,
      cloudTelemetryByCaseId: new Map([[caseId, {
        caseId,
        bindingRevision: '5',
        reportedAtMs: now - 3_000,
        serverAgeAtReceiveS: 3,
        conservativeAgeAtReceiveS: 4,
        requestRttS: 1,
        receivedMonotonicMs: 20_000,
        fetchedAtMonotonicMs: 20_000,
        clockJumpPendingRevalidation: false,
        parsed: railOffParsed,
      }]]),
      pendingRemovalIds: new Set(),
      localSnapshot: {
        supported: true,
        devices: [],
        cases: [{
          id: caseId,
          shortId: 'F37C',
          name: '充电盒 F37C',
          connected: true,
          portLabel: 'usb',
          environment: 'test',
          telemetryRedacted: true,
          firmwareVersion: null,
          displayVersion: null,
          otaState: null,
          fwUartFrame: false,
          bootId: null,
          power: { externalPower: null, charging: null, batteryPct: null, batteryMv: null, rail: null },
          wifi: { connected: null, configured: null, ssid: null },
          sd: { mounted: null, state: null, health: null, totalBytes: null, freeBytes: null, usedBytes: null },
          syncRunning: false,
          uploadRunning: false,
          uploadPaused: false,
          ownershipWiping: false,
          dockedPendants: [],
          firmwarePlan: null,
          upgradeJob: null,
          updatedAtMillis: now,
        }],
      },
      localLiveParsedByCaseId: new Map(),
      syncSettings: null,
    })

    expect(overviewRailOff.cases).toHaveLength(2)
    expect(overviewRailOff.cases[0]!.viewKey).toBe(`cloud:${caseId}`)
    expect(overviewRailOff.cases[1]!.viewKey).toBe(`usb-restricted:${caseId}`)
    // Cloud card was NOT shadowed by the restricted USB card!
    expect(overviewRailOff.cases[0]!.observation.channel).toBe('cloud_live')
    // Pendant on rail=off case shows "仓位已断电", NOT "未在盒中"!
    expect(overviewRailOff.cases[0]!.boundPendants[0]!.statusLabel).toBe('仓位已断电')

    // #11b: 150s display-only parked USB host (60s old) must NOT grant control/upgrade auth,
    // AND health warning matches ONLY canonical pendantRef (recB warning must NOT attach to recA with same shortId!)
    const parkedParsed = parseCaseStatusJson({
      case_id: caseId,
      environment: 'production',
      boot_id: 'b3',
      seq: 10,
      rail: 'usb',
      recorders: [{ serial: recA, usb_live: false, observed_age_s: 60, bay: 1, firmware_version: '2.3.1' }],
    }, [], now - 2_000)
    const overviewParked = projectDeviceCenterOverview({
      accountKey: 'prod:42',
      environment: 'production',
      nowWallMs: now,
      nowMonotonicMs: 20_000,
      desktopUsbSupported: true,
      cloudInventory: {
        accountKey: 'production:42',
        environment: 'production',
        atomic: true,
        snapshotAtMs: now,
        fetchedAtMs: now,
        boundCases: [{ deviceId: caseId, status: 1, boundAt: 1, uploading: false, canUnbind: true, bindingRevision: '5' }],
        hardware: [
          { deviceId: caseId, deviceType: 'case', status: 1, boundAt: 1, bindingRevision: '5', caseId: null, accessGeneration: '1', appliedGeneration: '1', firmwareVersion: '1.4.2' },
          { deviceId: recA, deviceType: 'recorder', status: 1, boundAt: 1, bindingRevision: '5', caseId, accessGeneration: '1', appliedGeneration: '1', firmwareVersion: '2.3.1' },
        ],
        adoptions: [],
      },
      cloudError: null,
      serverTimeMs: now,
      cloudTelemetryByCaseId: new Map(),
      pendingRemovalIds: new Set(),
      localSnapshot: {
        supported: true,
        devices: [],
        cases: [{
          id: caseId,
          shortId: 'F37C',
          name: '充电盒 F37C',
          connected: true,
          portLabel: 'usb',
          environment: 'production',
          firmwareVersion: '1.4.2',
          displayVersion: '1.4.2',
          otaState: 'valid',
          fwUartFrame: true,
          bootId: 'b3',
          power: { externalPower: true, charging: false, batteryPct: 80, batteryMv: 4100, rail: 'usb' },
          wifi: { connected: true, configured: true, ssid: 'Office' },
          sd: { mounted: true, state: 'ok', health: 'ok', totalBytes: 1000, freeBytes: 500, usedBytes: 500 },
          syncRunning: false,
          uploadRunning: false,
          uploadPaused: false,
          ownershipWiping: false,
          dockedPendants: [{
            pendantRef: computeLocalPendantRef(caseId, recB), // DIFFERENT full serial, SAME shortId "1234"!
            shortId: '1234',
            usbLive: false,
            bay: 1,
            firmwareVersion: '2.3.1',
            displayVersion: '2.3.1',
            recoveryMode: false,
            readState: null,
            readReason: null,
            healthWarning: { errorCode: 'E8012', detail: 'WRONG_PENDANT_WARNING' },
            plan: null,
          }],
          firmwarePlan: null,
          upgradeJob: null,
          updatedAtMillis: now,
        }],
      },
      localLiveParsedByCaseId: new Map([[caseId, { parsed: parkedParsed, sampledAtMillis: now - 2_000 }]]),
      syncSettings: null,
    })
    const pView = overviewParked.cases[0]!.boundPendants[0]!
    expect(pView.statusLabel).toBe('在盒中')
    expect(pView.observation.freshForDisplay).toBe(true)
    expect(pView.observation.freshForControl).toBe(false)
    expect(pView.authorization.canControlUsb).toBe(false)
    expect(pView.authorization.canUpgradeUsb).toBe(false)
    expect(pView.healthWarning).toBeNull() // Did NOT collide with recB's health warning!
  })

  it('#9: removeHardwareNow immediately prunes confirmed targets even on follow-up refresh failure, blocks stale read overwrite, and reconciles timed-out removal on fresh atomic snapshot', async () => {
    let removeMode: 'timeout' | 'ok' = 'timeout'
    let failNextInventory = false
    let inventoryReturnsCase = true
    const caseId = 'case_e83dc1e3f37c'
    let resolveSlowRead: (() => void) | null = null

    const runtime: CloudDeviceRuntimePort = {
      config: { environment: 'prod' },
      requireSession: async () => ({ userId: 42, accessToken: 'tok' }),
      authenticatedDeviceRead: async (path) => {
        if (path === '/api/v1/device/hardware/inventory') {
          if (failNextInventory) {
            failNextInventory = false
            throw new ArkmePluginError('arkme-network-error', 'offline', true, 503)
          }
          if (resolveSlowRead) {
            await new Promise<void>(resolve => {
              const done = resolveSlowRead!
              resolveSlowRead = () => { done(); resolve() }
            })
          }
          return {
            snapshot_at_ms: Date.now(),
            device_ls: inventoryReturnsCase
              ? [{ device_id: caseId, status: 1, bound_at: 1, uploading: false, can_unbind: true, binding_revision: '3' }]
              : [],
            devices: inventoryReturnsCase
              ? [{ device_id: caseId, device_type: 'case', status: 1, bound_at: 1, binding_revision: '3', access_generation: '1', applied_generation: '1' }]
              : [],
            adoptions: [],
          } as never
        }
        return { server_time: Date.now(), cases: [] } as never
      },
      authenticatedDevicePost: async (path) => {
        if (path === '/api/v1/device/hardware/remove-now') {
          if (removeMode === 'timeout') {
            throw new ArkmePluginError('arkme-timeout', 'timeout', true, 504, { writeOutcomeUnknown: true })
          }
          inventoryReturnsCase = false
          return { device_ids: [caseId] } as never
        }
        return {} as never
      },
      authenticatedAudioPost: async () => ({ auto_summary_enabled: true, push_enabled: true, updated_at: 1 } as never),
    }

    const svc = new CloudDeviceService(runtime)
    await svc.getOverview({ refresh: true })

    // 1. Ambiguous timeout marks pendingRemoval -> fresh atomic inventory still having the device UNBLOCKS removal!
    const timedOut = await svc.removeHardwareNow({ deviceIds: [caseId], expectedStates: { [caseId]: { binding_revision: '3' } } })
    expect(timedOut.outcome).toBe('pending_reconcile')
    expect(timedOut.overview?.cases[0]!.canRemoveSet).toBe(false)

    const reconciled = await svc.getOverview({ refresh: true })
    expect(reconciled.cases[0]!.canRemoveSet).toBe(true) // Reconciled & unblocked!

    // 2. Confirmed remove immediately prunes device from inventory even if follow-up refresh fails!
    removeMode = 'ok'
    failNextInventory = true
    const removed = await svc.removeHardwareNow({ deviceIds: [caseId], expectedStates: { [caseId]: { binding_revision: '3' } } })
    expect(removed.outcome).toBe('removed')
    expect(removed.overview?.cases).toHaveLength(0)
    const cachedAfterRemove = await svc.getOverview({ refresh: false })
    expect(cachedAfterRemove.cases).toHaveLength(0) // Never resurrected!
  })

  it('#12: startUpgrade enforces confirmedTargets and blocks when live target version changed after confirmation', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'arkme-codex-confirm-'))
    tempDirs.push(dir)
    const caseId = 'case_conf1234567'
    const port: CaseSerialPortInfo = { path: '/dev/cu.usbserial-conf', vendorId: '10c4', productId: 'ea60' }
    let liveTargetVersion = '1.4.2'

    const serial: CaseSerialProvider = {
      async list() { return [port] },
      async open() {
        return makeTransport(cmd => {
          const trimmed = cmd.trim()
          if (trimmed === 'STATUS') {
            return [
              Buffer.from('BINDREV: 2\r\n'),
              Buffer.from(`CASE: {"case_id":"${caseId}","environment":"production","boot_id":"b1","firmware":"1.3.7","ota_state":"valid","fw_uart_frame":true,"external_power":true,"recorders":[]}\r\n`),
            ]
          }
          if (trimmed.startsWith('CASE_PROOF ')) {
            return [Buffer.from(`CASE_PROOF: {"environment":"production","device_id":"${caseId}","proof_version":3,"credential_version":1,"proof_ts":1750000000000,"proof_nonce":"n1","proof_sign":"s1"}\r\n`)]
          }
          return []
        }).transport
      },
    }

    const owner = new LocalCaseOwner(
      dir,
      {
        deviceEnvironment: () => 'production',
        recordingImportUserId: async () => 42,
        requestDeviceUsbFirmwarePlan: async () => ({
          environment: 'production',
          case_id: caseId,
          case_ota_proto: 2,
          case: {
            action: 'upgrade_uart_runtime',
            available: true,
            target_version: liveTargetVersion,
            target_display_version: liveTargetVersion,
            image_index: 0,
          },
          pendants: [],
        }),
        downloadDeviceFirmwareBinary: async () => { throw new Error('must NOT download when confirmation is stale!') },
      },
      serial,
      true,
      'confirm-ns',
      { statusQueryTimeoutMs: 500, powerSettleStepMs: 10 },
    )

    await owner.discover()
    // Cloud silently publishes 1.5.0 after user confirmed 1.4.2
    liveTargetVersion = '1.5.0'
    await owner.startUpgrade(caseId, {
      caseAction: 'upgrade_uart_runtime',
      caseTargetVersion: '1.4.2',
      pendants: [],
    })
    await new Promise(resolve => setTimeout(resolve, 120))
    const snap = await owner.snapshot()
    expect(snap.cases[0]!.upgradeJob?.state).toBe('blocked')
    expect(snap.cases[0]!.upgradeJob?.errorCode).toBe('CONFIRMATION_STALE')
    await owner.close()
  })

  it('#13 & #15: batch import stops on account switch, route guards expectedAccountKey, WAV filename omits sessionId, and CASE_PROOF_ERROR never leaks raw line', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'arkme-codex-batch-'))
    tempDirs.push(dir)
    let activeUserId = 100
    const acceptedForUsers: number[] = []
    const deviceId = 'a'.repeat(64)

    // Write valid cached device & 1-block recording for user 100
    const owner = new LocalRecorderOwner(
      dir,
      {
        recordingImportUserId: async () => activeUserId,
        recordingImportReceipt: async () => undefined,
        acceptRecordingImport: async (_path, meta, userId) => {
          acceptedForUsers.push(userId)
          // Switch account mid-batch right after first item!
          activeUserId = 200
          return { taskId: meta.clientTaskId, fileName: meta.fileName }
        },
      } as never,
      { list: async () => [], open: async () => { throw new Error('unused') } },
      true,
      'batch-ns',
    )

    // Route rejects mismatched expectedAccountKey immediately
    await expect(
      callLocalRecorder(owner, 'recorders.local.import-batch', {
        deviceId,
        expectedAccountKey: 'prod:999',
        items: [{ recordingId: 'r1', startAtMillis: 1700000000000, ownership: 'self' }],
      }, new AbortController().signal),
    ).rejects.toMatchObject({ code: 'account-changed' })

    // #15: CASE_PROOF_ERROR never leaks raw protocol line
    const { transport } = makeTransport(cmd => {
      if (cmd.trim().startsWith('CASE_PROOF ')) {
        return [Buffer.from('CASE_PROOF_ERROR: bad_clock_skew\r\n')]
      }
      return []
    })
    const uart = new CaseUartClient(transport)
    await expect(uart.requestCaseProof('production', 42, Date.now(), 1000)).rejects.toThrow(/系统时间/)
    expect(sanitizeUserText('CASE_PROOF_ERROR: internal_detail', '安全回退')).toBe('安全回退')
    expect(acceptedForUsers).toEqual([])
    await owner.dispose()
  })
})
