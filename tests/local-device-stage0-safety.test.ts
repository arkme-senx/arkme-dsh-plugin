import { mkdtemp, readFile, rm, stat } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { LocalUsbPortLease, UsbPortLeaseBusyError, normalizeUsbPortLeaseKey } from '../src/local-device/port-lease.js'
import { CaseUartClient, parseCaseStatusJson } from '../src/local-case/uart-client.js'
import {
  applyVerifyOutcome,
  buildMpIdentitySnapshot,
  reconcilePendingCaseVerification,
  recoverInterruptedJob,
  type StoredPendingCaseVerification,
  type StoredPendingPendantVerification,
} from '../src/local-case/state.js'
import { LocalCaseOwner } from '../src/local-case/owner.js'
import { ArkmePluginError } from '../src/services/service.js'
import type { CaseSerialPortInfo, CaseSerialProvider, CaseSerialTransport } from '../src/local-case/serial.js'

const tempDirs: string[] = []
afterEach(async () => {
  while (tempDirs.length > 0) {
    await rm(tempDirs.pop()!, { recursive: true, force: true }).catch(() => undefined)
  }
})

describe('Stage 0 safety foundations (Codex P0/P1 regressions)', () => {
  it('enforces Host-level LocalUsbPortLease across tty/cu aliases, Windows COM case, and cross-account physical safety locks', () => {
    const lease = new LocalUsbPortLease()
    expect(normalizeUsbPortLeaseKey('/dev/tty.usbserial-110', 'darwin')).toBe('/dev/cu.usbserial-110')
    expect(normalizeUsbPortLeaseKey('com4', 'win32')).toBe('COM4')

    const h1 = lease.acquire(['/dev/tty.usbserial-110'], { platform: 'darwin', label: 'case' })
    expect(lease.isPortHeld('/dev/cu.usbserial-110', 'darwin')).toBe(true)
    expect(() => lease.acquire(['/dev/cu.usbserial-110'], { platform: 'darwin', label: 'recorder' })).toThrow(UsbPortLeaseBusyError)
    h1.release()
    expect(lease.isPortHeld('/dev/cu.usbserial-110', 'darwin')).toBe(false)

    // Non-PII physical safety lock persists across transient disappearance while cooldown is active,
    // and prunes once missing AFTER cooldown expires.
    lease.markPhysicalSafetyLock('/dev/tty.usbserial-110', 'case_commit_pending', 'darwin', 30_000)
    expect(lease.getPhysicalSafetyLock('/dev/cu.usbserial-110', 'darwin')?.reason).toBe('case_commit_pending')
    lease.pruneMissingSafetyLocks(['/dev/cu.usbserial-999'], 'darwin', Date.now() + 5_000)
    expect(lease.getPhysicalSafetyLock('/dev/cu.usbserial-110', 'darwin')).not.toBeNull()
    lease.pruneMissingSafetyLocks(['/dev/cu.usbserial-999'], 'darwin', Date.now() + 45_000)
    expect(lease.getPhysicalSafetyLock('/dev/cu.usbserial-110', 'darwin')).toBeNull()
  })

  it('decodes split multibyte UTF-8 SSIDs without corruption and preserves WIFI_SCAN leading/trailing whitespace', async () => {
    const rawUtf8 = Buffer.from('  办公室WiFi \t-52\r\nCASE: {"case_id":"case_aabbccddeeff","environment":"production","wifi_ssid":"会议室 "}\r\n', 'utf8')
    // Split directly inside a 3-byte Chinese UTF-8 character ("办" = E5 8A 9E)
    const chunks = [rawUtf8.subarray(0, 3), rawUtf8.subarray(3, 4), rawUtf8.subarray(4, 9), rawUtf8.subarray(9)]
    let idx = 0
    const transport: CaseSerialTransport = {
      write: async () => {},
      readChunk: async () => chunks[idx++] ?? Buffer.alloc(0),
      setControlLines: async () => {},
      updateBaudRate: async () => {},
      flush: async () => {},
      close: async () => {},
    }
    const uart = new CaseUartClient(transport)
    const line1 = await uart.nextRawLine(500)
    expect(line1).toBe('  办公室WiFi \t-52')
    const line2 = await uart.nextRawLine(500)
    const parsed = parseCaseStatusJson(line2)
    expect(parsed.wifiSsid).toBe('会议室 ')
  })

  it('parses full CASE: telemetry fields (seq, sync_task, upload_task, sd_auto_clean, sd_write_blocked, wifi_inhibited, rail_reason)', () => {
    const line =
      'CASE: ' +
      JSON.stringify({
        case_id: 'case_1234567890ab',
        environment: 'production',
        seq: 42,
        rail: 'off',
        rail_reason: 'low_battery',
        wifi_connected: true,
        wifi_configured: true,
        wifi_ssid: 'Studio ',
        wifi_inhibited: true,
        sd_mounted: true,
        sd_state: 'ready',
        sd_sample_state: 'fresh',
        sd_health: 'ok',
        sd_write_blocked: true,
        sd_auto_clean: true,
        sd_total_bytes: 32_000_000_000,
        sd_free_bytes: 20_000_000_000,
        sync_auto: true,
        sync_running: true,
        upload_running: true,
        sync_task: { state: 'running', phase: 'reading', serial: '0123456789ABCDEF', bytes: 500, total_bytes: 1000, percent: 50 },
        upload_task: { state: 'running', phase: 'sending', queue_total_known: true, queue_bytes: 1024, queue_total_bytes: 4096, item_bytes: 512, item_total_bytes: 1024, stream_bytes: 2048, stream_ms: 100, pending_count: 3, blocked_count: 1 },
        recorders: [
          { serial: '0123456789ABCDEF', usb_live: false, observed_age_s: 8, bay: 1, auth_state: 'authorized', bad_blocks: 2 },
        ],
      })
    const parsed = parseCaseStatusJson(line, ['BINDREV: 7'], 1_700_000_123_000)
    expect(parsed.seq).toBe(42)
    expect(parsed.bindingRev).toBe(7)
    expect(parsed.sampledAtMillis).toBe(1_700_000_123_000)
    expect(parsed.railReason).toBe('low_battery')
    expect(parsed.wifiSsid).toBe('Studio ')
    expect(parsed.wifiInhibited).toBe(true)
    expect(parsed.sdSampleState).toBe('fresh')
    expect(parsed.sdWriteBlocked).toBe(true)
    expect(parsed.sdAutoClean).toBe(true)
    expect(parsed.sdUsedBytes).toBe(12_000_000_000)
    expect(parsed.syncTask?.serial).toBe('0123456789ABCDEF')
    expect(parsed.uploadTask?.queueTotalKnown).toBe(true)
    expect(parsed.uploadTask?.pendingCount).toBe(3)
    expect(parsed.recorders[0]?.authState).toBe('authorized')
    expect(parsed.recorders[0]?.badBlocks).toBe(2)
  })

  it('never fabricates externalPower=true for MP DEVICE_IDENTITY snapshots and keeps E8021 separate from bare recRecoveryMode', () => {
    const mp = buildMpIdentitySnapshot(
      {
        deviceType: 'case',
        deviceId: 'case_mp0011223344',
        firmware: '1.4.0',
        bootId: 'boot_mp1',
        protection: 'mp',
        production: 1,
        mpSeq: 1,
        isMassProduction: true,
      },
      { path: '/dev/cu.usbserial-110' },
      null,
    )
    expect(mp.power.externalPower).toBeNull()
    expect(mp.mpIdentityOnly).toBe(true)

    const pendingMap: Record<string, StoredPendingPendantVerification> = {
      ref1: {
        pendantRef: 'ref1',
        shortId: 'ABCD',
        expectedImageHash: 'a'.repeat(64),
        reason: 'commit_unknown',
        errorCode: 'PENDANT_COMMIT_OUTCOME_UNKNOWN',
        detail: 'waiting',
        recordedAtMillis: Date.now(),
      },
    }
    // Transient recRecoveryMode with non-E8021 verifyCode MUST NOT erase pending verification!
    applyVerifyOutcome({ ref: 'ref1', recRecoveryMode: true, verifyCode: 'ERR', pendingMap, job: null })
    expect(pendingMap.ref1).toBeDefined()
    // Explicit FW_VERIFY E8021 clears pending verification cleanly.
    applyVerifyOutcome({ ref: 'ref1', recRecoveryMode: true, verifyCode: 'E8021', pendingMap, job: null })
    expect(pendingMap.ref1).toBeUndefined()
  })

  it('recovers interrupted case-self commit jobs to blocked+doNotUnplug and reconciles only upon confirmed valid/rollback status', () => {
    const pendingCase: StoredPendingCaseVerification = {
      expectedImageHash: 'b'.repeat(64),
      expectedDisplayVersion: '1.5.0',
      prevBootId: 'boot_old',
      prevImageHash: 'a'.repeat(64),
      mode: 'uart_commit',
      recordedAtMillis: 1000,
    }
    const recovered = recoverInterruptedJob(
      {
        state: 'running',
        stage: 'rebooting_case',
        doNotUnplug: true,
        progressPct: 48,
        currentStepLabel: '等待充电盒重启',
        detail: '...',
        targetCaseDisplayVersion: '1.5.0',
        caseDone: false,
        pendantResults: [],
        startedAtMillis: 900,
        updatedAtMillis: 1000,
        errorCode: null,
      },
      undefined,
      false,
      pendingCase,
    )
    expect(recovered.recovered).toBe(true)
    expect(recovered.job?.state).toBe('blocked')
    expect(recovered.job?.doNotUnplug).toBe(true)
    expect(recovered.job?.errorCode).toBe('CASE_COMMIT_OUTCOME_UNKNOWN')

    const pendingStatus = parseCaseStatusJson(
      `CASE: ${JSON.stringify({ case_id: 'case_1234567890ab', environment: 'production', boot_id: 'boot_new', firmware: '1.5.0', firmware_elf_sha256: 'b'.repeat(64), ota_state: 'pending_verify' })}`,
    )
    expect(reconcilePendingCaseVerification(pendingCase, pendingStatus).clear).toBe(false)

    const validStatus = parseCaseStatusJson(
      `CASE: ${JSON.stringify({ case_id: 'case_1234567890ab', environment: 'production', boot_id: 'boot_new', firmware: '1.5.0', firmware_elf_sha256: 'b'.repeat(64), ota_state: 'valid' })}`,
    )
    const confirmed = reconcilePendingCaseVerification(pendingCase, validStatus)
    expect(confirmed.clear).toBe(true)
    expect(confirmed.outcome).toBe('confirmed_new')
  })

  it('separates revocable case.json from pending-verifications.json on auth rejection and marks stale usb-plan on network failure', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'local-case-stage0-'))
    tempDirs.push(dir)
    const port: CaseSerialPortInfo = { path: '/dev/cu.usbserial-110', vendorId: '10c4', productId: 'ea60' }
    const statusJson = JSON.stringify({
      case_id: 'case_stage0test11',
      environment: 'production',
      firmware: '1.4.0',
      firmware_elf_sha256: 'a'.repeat(64),
      ota_state: 'valid',
      fw_ota_proto: 2,
      fw_uart_frame: true,
      uptime_ms: 10_000,
      boot_id: 'boot_s0',
      external_power: true,
      sd_mounted: true,
      usb_snapshot_valid: true,
      recorders: [],
    })
    let planMode: 'ok' | 'network_fail' | 'auth_reject' = 'ok'
    const serial: CaseSerialProvider = {
      list: async () => [port],
      open: async () => {
        const out: Buffer[] = []
        return {
          write: async data => {
            const cmd = String(data).trim()
            if (cmd === 'STATUS') out.push(Buffer.from(`CASE: ${statusJson}\r\n`))
            else if (cmd.startsWith('CASE_PROOF ')) {
              out.push(Buffer.from(`CASE_PROOF: ${JSON.stringify({ environment: 'production', device_id: 'case_stage0test11', proof_version: 2, credential_version: 1, proof_ts: Date.now(), proof_nonce: 'nonce123', proof_sign: 'sig' })}\r\n`))
            }
          },
          readChunk: async () => out.shift() ?? Buffer.alloc(0),
          setControlLines: async () => {},
          updateBaudRate: async () => {},
          flush: async () => {},
          close: async () => {},
        }
      },
    }
    const owner = new LocalCaseOwner(
      dir,
      {
        recordingImportUserId: async () => 11,
        deviceEnvironment: () => 'production',
        requestDeviceUsbFirmwarePlan: async () => {
          if (planMode === 'network_fail') throw new ArkmePluginError('arkme-network-error', '网络不可用', true, 502)
          if (planMode === 'auth_reject') throw new ArkmePluginError('arkme-code-40302', '已绑定其他账号', false, 403)
          return {
            environment: 'production',
            case_id: 'case_stage0test11',
            case_ota_proto: 2,
            case: { action: 'upgrade_uart_runtime', available: true, target_version: '1.5.0', target_display_version: '1.5.0', image_index: 0 },
            pendants: [],
          }
        },
        downloadDeviceFirmwareBinary: async () => Buffer.alloc(0),
      },
      serial,
      true,
      'stage0-ns',
      { statusSettleBudgetMs: 0 },
    )

    const initial = await owner.discover()
    const firstStamp = initial.cases[0]!.updatedAtMillis

    // Network failure on refresh marks firmwarePlan stale without bumping updatedAtMillis and blocks startUpgrade!
    planMode = 'network_fail'
    await new Promise(r => setTimeout(r, 10))
    const staleSnap = await owner.refresh('case_stage0test11')
    expect(staleSnap.cases[0]!.firmwarePlan?.stale).toBe(true)
    expect(staleSnap.cases[0]!.updatedAtMillis).toBe(firstStamp)
    await expect(owner.startUpgrade('case_stage0test11')).rejects.toThrow('固件状态尚未核对完成')

    // Seed pending-verifications.json via internal safety path by testing revocation preserves it while deleting case.json
    const scopeDirEntries = await import('node:fs/promises').then(fs => fs.readdir(dir))
    const scopeDir = join(dir, scopeDirEntries[0]!)
    const caseDirEntries = await import('node:fs/promises').then(fs => fs.readdir(scopeDir))
    const caseDir = join(scopeDir, caseDirEntries[0]!)
    const { writeFile } = await import('node:fs/promises')
    await writeFile(
      join(caseDir, 'pending-verifications.json'),
      JSON.stringify({
        version: 1,
        caseId: 'case_stage0test11',
        pendingCaseVerification: {
          expectedImageHash: 'b'.repeat(64),
          expectedDisplayVersion: '1.5.0',
          prevBootId: 'boot_old',
          prevImageHash: 'a'.repeat(64),
          mode: 'uart_commit',
          recordedAtMillis: Date.now() - 60_000,
        },
      }),
    )

    planMode = 'auth_reject'
    const rejected = await owner.refresh('case_stage0test11')
    expect(rejected.cases[0]!.telemetryRedacted).toBe(true)
    // case.json MUST be removed, while pending-verifications.json MUST remain intact!
    await expect(stat(join(caseDir, 'case.json'))).rejects.toThrow()
    const preservedSafety = JSON.parse(await readFile(join(caseDir, 'pending-verifications.json'), 'utf8'))
    expect(preservedSafety.pendingCaseVerification.expectedDisplayVersion).toBe('1.5.0')

    await owner.close()
  })
})
