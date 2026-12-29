import { createHash } from 'node:crypto'
import { mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { ArkmePluginError } from '../src/services/service.js'
import type { CaseUsbEnvironment, CaseUsbPlanResponse } from '../src/local-case/contract.js'
import {
  ESP32S3_CHIP_ID,
  ESP_CMD_CHANGE_BAUDRATE,
  ESP_CMD_FLASH_BEGIN,
  ESP_CMD_FLASH_DATA,
  ESP_CMD_FLASH_END,
  ESP_CMD_GET_SECURITY_INFO,
  ESP_CMD_READ_FLASH_SLOW,
  ESP_CMD_SPI_ATTACH,
  ESP_CMD_SPI_FLASH_MD5,
  ESP_CMD_SPI_SET_PARAMS,
  ESP_CMD_SYNC,
  espChecksum,
  slipEncode,
} from '../src/local-case/esp32s3-rom.js'
import { ESP_PARTITION_TABLE_OFFSET } from '../src/local-case/flash-plan.js'
import {
  LocalCaseOwner,
  computeLocalPendantRef,
  computeUsbPlanPendantKey,
  type LocalCaseServicePort,
} from '../src/local-case/owner.js'
import type { CaseSerialPortInfo, CaseSerialProvider, CaseSerialTransport } from '../src/local-case/serial.js'
import {
  JW_STATION_PARTITIONS,
  buildTestEsp32S3Image,
  buildTestMcubootImage,
  buildTestPartitionTable,
} from './local-case-fixture.js'

const tempDirs: string[] = []
afterEach(async () => {
  for (const dir of tempDirs.splice(0)) {
    await rm(dir, { recursive: true, force: true })
  }
})

class SimulatedChargingCase {
  readonly port: CaseSerialPortInfo = {
    path: '/dev/cu.usbserial-1110',
    vendorId: '10c4',
    productId: 'ea60',
    manufacturer: 'Silicon Labs',
    serialNumber: 'SIM1110',
  }
  readonly flash = Buffer.alloc(8 * 1024 * 1024, 0xff)
  caseId = 'case_e83dc1e3f37c'
  environment: CaseUsbEnvironment = 'production'
  bindingRev = 12
  securityFlags = 0
  inRom = false
  romEntryCount = 0
  hardResetCount = 0
  romWriteCount = 0
  openCount = 0
  reopenDuringPendingVerifyCount = 0
  wroteAfterCloseCount = 0
  wroteAfterSuccessResetCount = 0
  tamperNvsAfterWrite = false
  simulateRollbackOnBoot = false
  simulatePendingVerifyRollback = false
  mpLockedBareUart = false
  dropRomSync = false
  refuseQuiesce = false
  usbScanPendingPolls = 0
  activeOtaTelemetry: Record<string, unknown> | null = null
  statusPreambleLines: string[] = []
  includeEmptyLiveHubRow = false
  pendantCommitError: string | null = null
  dropCommitResponse = false
  verifyOverrideCode: string | null = null
  refuseProofError: string | null = null

  syncAuto = true
  syncRunning = false
  uploadRunning = false
  uploadPaused = false

  runningVersion = '46cfc30-wifi50-adc2-fatmount1'
  runningElfSha = '11'.repeat(32)
  runningOtaState: 'valid' | 'pending_verify' | 'unknown' = 'unknown'
  runningFwUartFrame = false
  targetIsPre137 = false
  forceExplicitUnknownOtaState = false
  simulatedUptimeMs = 5000
  bootId = 'boot_legacy_1'
  statusPollsSinceReboot = 0
  pendants: Array<{ serial: string; version: string | null; hash: string; recovery: boolean }> = [
    { serial: '94FD7F7E57BACD2A', version: '2.1.0', hash: 'aa'.repeat(32), recovery: false },
    { serial: 'A779928BB227FDCC', version: null, hash: '', recovery: true },
  ]
  readonly uartCommands: string[] = []
  private expectedNewVersion = '1.4.2'
  private expectedNewElfSha = '22'.repeat(32)
  private expectedPendantVersion = '2.3.1'
  private expectedPendantHash = 'bb'.repeat(32)

  constructor(options: {
    caseId?: string
    activeProjectName?: string
    activeVersion?: string
    activeElfSha?: string
    newVersion?: string
    newElfSha?: string
    newPendantVersion?: string
    newPendantHash?: string
    modernRuntime?: boolean
    initialOtaState?: 'valid' | 'pending_verify' | 'unknown'
    environment?: CaseUsbEnvironment
  } = {}) {
    this.caseId = options.caseId ?? 'case_e83dc1e3f37c'
    this.environment = options.environment ?? 'production'
    this.runningVersion = options.activeVersion ?? '46cfc30-wifi50-adc2-fatmount1'
    this.runningElfSha = options.activeElfSha ?? '11'.repeat(32)
    this.expectedNewVersion = options.newVersion ?? '1.4.2'
    this.expectedNewElfSha = options.newElfSha ?? '22'.repeat(32)
    this.expectedPendantVersion = options.newPendantVersion ?? '2.3.1'
    this.expectedPendantHash = options.newPendantHash ?? 'bb'.repeat(32)
    if (options.modernRuntime) {
      this.runningOtaState = options.initialOtaState ?? 'valid'
      this.runningFwUartFrame = true
    } else if (options.initialOtaState) {
      this.runningOtaState = options.initialOtaState
    }

    buildTestPartitionTable(JW_STATION_PARTITIONS).copy(this.flash, ESP_PARTITION_TABLE_OFFSET)
    Buffer.from('SENSITIVE_NVS_HMAC_KEY_MUST_NEVER_CHANGE_OR_LEAK').copy(this.flash, 0x9000)
    const activeImg = buildTestEsp32S3Image({
      projectName: options.activeProjectName ?? 'JW_Station',
      version: this.runningVersion,
      elfSha256Hex: this.runningElfSha,
    })
    activeImg.copy(this.flash, 0x10000)
  }

  createProvider(): CaseSerialProvider {
    return {
      list: async () => [this.port],
      open: async () => {
        this.openCount++
        if (this.runningOtaState === 'pending_verify' && this.openCount > 1) {
          this.reopenDuringPendingVerifyCount++
        }
        return this.createTransport()
      },
    }
  }

  private createTransport(): CaseSerialTransport {
    const sim = this
    let baudRate = 115200
    let closed = false
    let didSuccessfulRomResetOnThisHandle = false
    let rxQueue: Buffer[] = []
    let lineBuf = ''
    let slipBuf: number[] = []
    let inSlip = false
    let slipEsc = false
    let writeOffset = 0
    let writeBlockSize = 1024
    let lastDtr = false
    let lastRts = false
    let currentFwTarget: 'case' | 'recorder' = 'case'
    let currentFwSize = 0
    let currentFwRecorder = ''
    const blockMask = new Map<number, number>()

    const pushLine = (line: string) => {
      rxQueue.push(Buffer.from(`${line}\r\n`, 'utf8'))
    }
    const pushSlipResp = (op: number, body: Buffer = Buffer.alloc(0), status = 0, err = 0) => {
      const payload = Buffer.concat([body, Buffer.from([status, err, 0, 0])])
      const frame = Buffer.alloc(8 + payload.length)
      frame[0] = 0x01
      frame[1] = op
      frame.writeUInt16LE(payload.length, 2)
      frame.writeUInt32LE(0, 4)
      payload.copy(frame, 8)
      rxQueue.push(slipEncode(frame))
    }

    const handleRomPkt = (pkt: Buffer) => {
      const op = pkt[1]!
      const size = pkt.readUInt16LE(2)
      const checksum = pkt.readUInt32LE(4)
      const data = pkt.subarray(8, 8 + size)
      switch (op) {
        case ESP_CMD_SYNC:
          if (!sim.dropRomSync) pushSlipResp(op)
          break
        case ESP_CMD_GET_SECURITY_INFO: {
          const body = Buffer.alloc(20)
          body.writeUInt32LE(sim.securityFlags, 0)
          body.writeUInt32LE(ESP32S3_CHIP_ID, 12)
          pushSlipResp(op, body)
          break
        }
        case ESP_CMD_SPI_ATTACH:
        case ESP_CMD_SPI_SET_PARAMS:
        case ESP_CMD_CHANGE_BAUDRATE:
        case ESP_CMD_FLASH_END:
          pushSlipResp(op)
          break
        case ESP_CMD_READ_FLASH_SLOW: {
          const off = data.readUInt32LE(0)
          const len = data.readUInt32LE(4)
          pushSlipResp(op, Buffer.from(sim.flash.subarray(off, off + len)))
          break
        }
        case ESP_CMD_SPI_FLASH_MD5: {
          const off = data.readUInt32LE(0)
          const len = data.readUInt32LE(4)
          const hex = createHash('md5').update(sim.flash.subarray(off, off + len)).digest('hex')
          pushSlipResp(op, Buffer.from(hex, 'ascii'))
          break
        }
        case ESP_CMD_FLASH_BEGIN: {
          sim.romWriteCount++
          const eraseSize = data.readUInt32LE(0)
          writeBlockSize = data.readUInt32LE(8)
          writeOffset = data.readUInt32LE(12)
          sim.flash.fill(0xff, writeOffset, writeOffset + Math.ceil(eraseSize / 4096) * 4096)
          pushSlipResp(op)
          break
        }
        case ESP_CMD_FLASH_DATA: {
          const dataSize = data.readUInt32LE(0)
          const seq = data.readUInt32LE(4)
          const block = data.subarray(16, 16 + dataSize)
          if (espChecksum(block) !== checksum) {
            pushSlipResp(op, Buffer.alloc(0), 1, 0x07)
            break
          }
          block.copy(sim.flash, writeOffset + seq * writeBlockSize)
          if (sim.tamperNvsAfterWrite && writeOffset === 0xd000 && seq === 0) {
            sim.flash[0x9000] ^= 0xff
          }
          pushSlipResp(op)
          break
        }
      }
    }

    const handleUartLine = (cmd: string) => {
      sim.uartCommands.push(cmd)
      if (sim.mpLockedBareUart) {
        if (cmd === 'DEVICE_IDENTITY') {
          pushLine(
            `DEVICE_IDENTITY: ${JSON.stringify({
              schema: 1,
              device_type: 'case',
              device_id: sim.caseId,
              test: 0,
              production: 1,
              production_version: 2,
              boot_id: sim.bootId,
              mp_seq: 0,
              firmware: '1.3.3+mp1.g1234567',
              protection: 'mp_locked',
              sd_ready: true,
              sd_cid: '00',
            })}`,
          )
        }
        return
      }
      if (cmd === 'STATUS') {
        if (sim.runningOtaState === 'pending_verify') {
          sim.statusPollsSinceReboot++
          if (sim.statusPollsSinceReboot >= 2) {
            sim.runningOtaState = 'valid'
            if (sim.simulatePendingVerifyRollback) {
              sim.runningVersion = '1.3.2'
              sim.runningElfSha = '99'.repeat(32)
            }
          }
        } else if (sim.targetIsPre137 && sim.bootId === 'boot_rom_upgraded_2') {
          sim.statusPollsSinceReboot++
          sim.simulatedUptimeMs = sim.statusPollsSinceReboot * 18_000
        }
        const scanPending = sim.usbScanPendingPolls > 0
        if (scanPending) sim.usbScanPendingPolls--
        const recItems: Array<Record<string, unknown>> = sim.pendants.map((p, idx) => ({
          serial: p.serial,
          usb_live: true,
          usb_open: true,
          usb_address: idx + 1,
          observed_age_s: 0,
          bay: idx + 1,
          ...(p.version ? { firmware_version: p.version } : {}),
          recovery_mode: p.recovery,
        }))
        if (sim.includeEmptyLiveHubRow) {
          recItems.push({ serial: '', usb_live: true, usb_open: false, usb_address: 9, observed_age_s: 0 })
        }
        const statusObj: Record<string, unknown> = {
          schema: 1,
          case_id: sim.caseId,
          firmware: sim.runningVersion,
          firmware_elf_sha256: sim.runningElfSha,
          boot_id: sim.bootId,
          uptime_ms: sim.simulatedUptimeMs,
          environment: sim.environment,
          external_power: true,
          battery_pct: 84,
          battery_mv: 4120,
          charging: true,
          wifi_connected: true,
          wifi_configured: true,
          wifi_ssid: 'PrivateOfficeWifi',
          sd_mounted: true,
          sd_state: 'ready',
          sd_health: 'ok',
          sd_total_bytes: 32_000_000_000,
          sd_free_bytes: 28_000_000_000,
          sync_auto: sim.syncAuto,
          sync_running: sim.syncRunning,
          upload_running: sim.uploadRunning,
          upload_paused: sim.uploadPaused,
          usb_snapshot_valid: !scanPending,
          ...(sim.activeOtaTelemetry ? { ota: sim.activeOtaTelemetry } : {}),
          ...(scanPending ? { usb_scan_pending: true, recorders: [], usb_observations: recItems.slice(0, 1) } : { recorders: recItems }),
        }
        if (sim.forceExplicitUnknownOtaState) {
          statusObj.ota_state = 'unknown'
          statusObj.fw_uart_frame = true
        } else if (sim.runningOtaState !== 'unknown') {
          statusObj.ota_state = sim.runningOtaState
          statusObj.fw_uart_frame = sim.runningFwUartFrame
        }
        for (const pre of sim.statusPreambleLines) {
          pushLine(pre)
        }
        if (sim.runningFwUartFrame && sim.bindingRev > 0) {
          pushLine(` BINDREV: ${sim.bindingRev}`)
        }
        pushLine(`CASE: ${JSON.stringify(statusObj)}`)
        return
      }
      if (cmd.startsWith('CASE_PROOF ')) {
        if (sim.refuseProofError) {
          pushLine(`CASE_PROOF_ERROR: ${sim.refuseProofError}`)
          return
        }
        const [, env, , ts] = cmd.split(' ')
        pushLine(
          `CASE_PROOF: ${JSON.stringify({
            environment: env,
            device_id: sim.caseId,
            proof_version: 3,
            proof_ts: Number(ts),
            proof_nonce: '1234567890abcdef',
            credential_version: 2,
            proof_sign: 'cc'.repeat(32),
          })}`,
        )
        return
      }
      if (cmd === 'SYNCAUTO off') {
        if (!sim.refuseQuiesce) sim.syncAuto = false
        pushLine('OK')
        return
      }
      if (cmd === 'SYNCAUTO on') {
        sim.syncAuto = true
        pushLine('OK')
        return
      }
      if (cmd === 'SYNCSTOP') {
        if (!sim.refuseQuiesce) sim.syncRunning = false
        pushLine('OK')
        return
      }
      if (cmd === 'UPLOADPAUSE') {
        if (!sim.refuseQuiesce) sim.uploadPaused = true
        pushLine('OK')
        return
      }
      if (cmd === 'UPLOADRESUME') {
        sim.uploadPaused = false
        pushLine('OK')
        return
      }
      if (cmd === 'UPLOADQSTOP') {
        if (!sim.refuseQuiesce) sim.uploadRunning = false
        pushLine('OK')
        return
      }
      if (cmd.startsWith('FW_BLE_BEGIN ')) {
        const parts = cmd.split(' ')
        currentFwTarget = parts[1] === 'recorder' ? 'recorder' : 'case'
        currentFwSize = Number(parts[3])
        currentFwRecorder = parts[1] === 'recorder' ? (parts[5] ?? '') : ''
        blockMask.clear()
        pushLine(`FW_BLE_OK 0 4096 480`)
        return
      }
      if (cmd.startsWith('FW_UART_FRAME ')) {
        const frame = Buffer.from(cmd.slice('FW_UART_FRAME '.length), 'base64')
        const blockOff = frame.readUInt32LE(2)
        const subIdx = frame[6]!
        const subTotal = frame[7]!
        const curMask = (blockMask.get(blockOff) ?? 0) | (1 << subIdx)
        blockMask.set(blockOff, curMask)
        const fullMask = ((1 << subTotal) - 1) >>> 0
        if (curMask === fullMask) {
          pushLine(`FW_BLE_ACK ${Math.min(currentFwSize, blockOff + 4096)}`)
        }
        return
      }
      if (cmd.startsWith('FW_BLE_COMMIT')) {
        if (currentFwTarget === 'recorder' && sim.dropCommitResponse) {
          closed = true
          return
        }
        if (currentFwTarget === 'recorder' && sim.pendantCommitError) {
          pushLine(`FW_BLE_ERR ${sim.pendantCommitError}`)
          if (sim.pendantCommitError === 'E8012' || sim.pendantCommitError === 'E8013') {
            const target = sim.pendants.find(p => p.serial === currentFwRecorder)
            if (target) {
              target.version = sim.expectedPendantVersion
              target.hash = sim.expectedPendantHash
            }
          }
          return
        }
        pushLine(currentFwTarget === 'case' ? 'FW_BLE_DONE rebooting' : 'FW_BLE_DONE')
        if (currentFwTarget === 'case') {
          sim.bootId = 'boot_new_2'
          sim.runningVersion = sim.expectedNewVersion
          sim.runningElfSha = sim.expectedNewElfSha
          sim.runningOtaState = 'pending_verify'
          sim.runningFwUartFrame = true
          sim.statusPollsSinceReboot = 0
        } else {
          const target = sim.pendants.find(p => p.serial === currentFwRecorder)
          if (target) {
            target.version = sim.expectedPendantVersion
            target.hash = sim.expectedPendantHash
          }
        }
        return
      }
      if (cmd.startsWith('FW_VERIFY ')) {
        const [, recId, expectedHash, nonce] = cmd.split(' ')
        if (sim.verifyOverrideCode) {
          pushLine(`FW_VERIFY ${nonce} ${sim.verifyOverrideCode}`)
          return
        }
        const rec = sim.pendants.find(p => p.serial === recId)
        const ok = rec?.hash.toLowerCase() === expectedHash?.toLowerCase()
        pushLine(`FW_VERIFY ${nonce} ${ok ? 'OK' : 'E8016'}`)
      }
    }

    return {
      path: sim.port.path,
      get baudRate() {
        return baudRate
      },
      async write(data: Uint8Array | string) {
        if (closed) {
          sim.wroteAfterCloseCount++
          throw new Error('WRITE_ON_CLOSED_SERIAL_PORT')
        }
        if (didSuccessfulRomResetOnThisHandle) {
          const text = typeof data === 'string' ? data : Buffer.from(data).toString('utf8')
          if (/SYNCAUTO|UPLOADRESUME|UPLOADPAUSE/i.test(text) || baudRate !== 115200) {
            sim.wroteAfterSuccessResetCount++
            throw new Error('SPURIOUS_MAINTENANCE_OR_WRONG_BAUD_AFTER_ROM_RESET')
          }
        }
        if (sim.inRom) {
          const buf = typeof data === 'string' ? Buffer.from(data, 'utf8') : data
          for (const byte of buf) {
            if (byte === 0xc0) {
              if (inSlip && slipBuf.length > 0) {
                handleRomPkt(Buffer.from(slipBuf))
                slipBuf = []
                inSlip = false
              } else {
                inSlip = true
                slipBuf = []
                slipEsc = false
              }
              continue
            }
            if (!inSlip) continue
            if (slipEsc) {
              slipEsc = false
              slipBuf.push(byte === 0xdc ? 0xc0 : byte === 0xdd ? 0xdb : byte)
            } else if (byte === 0xdb) {
              slipEsc = true
            } else {
              slipBuf.push(byte)
            }
          }
          return
        }
        lineBuf += typeof data === 'string' ? data : Buffer.from(data).toString('utf8')
        let idx: number
        while ((idx = lineBuf.indexOf('\n')) >= 0) {
          const line = lineBuf.slice(0, idx).replace(/\r$/, '')
          lineBuf = lineBuf.slice(idx + 1)
          if (line) handleUartLine(line)
        }
      },
      async readChunk(timeoutMs = 50, signal?: AbortSignal) {
        if (closed) throw new Error('READ_ON_CLOSED_SERIAL_PORT')
        if (rxQueue.length > 0) return rxQueue.shift()!
        await new Promise<void>((resolve, reject) => {
          const t = setTimeout(() => {
            signal?.removeEventListener('abort', onAbort)
            resolve()
          }, Math.min(timeoutMs, 25))
          const onAbort = () => {
            clearTimeout(t)
            reject(signal?.reason ?? new Error('aborted'))
          }
          if (signal?.aborted) {
            onAbort()
          } else {
            signal?.addEventListener('abort', onAbort, { once: true })
          }
        })
        return rxQueue.shift() ?? Buffer.alloc(0)
      },
      async setControlLines(lines) {
        if (closed) {
          sim.wroteAfterCloseCount++
          throw new Error('CONTROL_ON_CLOSED_SERIAL_PORT')
        }
        const prevRts = lastRts
        if (lines.dtr !== undefined) lastDtr = lines.dtr
        if (lines.rts !== undefined) lastRts = lines.rts
        if (prevRts && !lastRts && lastDtr) {
          sim.inRom = true
          sim.romEntryCount++
        }
        if (prevRts && !lastRts && !lastDtr) {
          sim.hardResetCount++
          sim.inRom = false
          if (sim.romWriteCount > 0) {
            didSuccessfulRomResetOnThisHandle = true
            sim.bootId = 'boot_rom_upgraded_2'
            if (!sim.simulateRollbackOnBoot) {
              sim.runningVersion = sim.expectedNewVersion
              sim.runningElfSha = sim.expectedNewElfSha
              if (sim.targetIsPre137) {
                sim.runningOtaState = 'unknown'
                sim.runningFwUartFrame = false
                sim.simulatedUptimeMs = 5_000
              } else {
                sim.runningOtaState = 'pending_verify'
                sim.runningFwUartFrame = true
              }
              sim.statusPollsSinceReboot = 0
            }
          }
        }
      },
      async updateBaudRate(rate) {
        if (closed) throw new Error('BAUD_ON_CLOSED_SERIAL_PORT')
        baudRate = rate
      },
      async flush() {
        if (closed) throw new Error('FLUSH_ON_CLOSED_SERIAL_PORT')
        rxQueue = []
      },
      async close() {
        closed = true
      },
    }
  }
}

async function waitForUpgradeDone(owner: LocalCaseOwner, caseId: string, timeoutMs = 8000) {
  const deadline = Date.now() + timeoutMs
  while (Date.now() < deadline) {
    const snap = await owner.snapshot()
    const item = snap.cases.find(c => c.id === caseId)
    if (item?.upgradeJob && item.upgradeJob.state !== 'running') {
      return item
    }
    await new Promise(r => setTimeout(r, 10))
  }
  throw new Error('timed out waiting for upgrade job')
}

async function listJsonFiles(root: string): Promise<string[]> {
  const out: string[] = []
  const walk = async (dir: string) => {
    let entries
    try {
      entries = await readdir(dir, { withFileTypes: true })
    } catch {
      return
    }
    for (const e of entries) {
      const full = join(dir, e.name)
      if (e.isDirectory()) await walk(full)
      else if (e.name.endsWith('.json')) out.push(full)
    }
  }
  await walk(root)
  return out
}

describe('LocalCaseOwner end-to-end orchestration & Round 2 security guards', () => {
  it('completes full User-11 46cfc30 two-stage upgrade with ZERO post-reset handle writes, binding context on FW_BLE_BEGIN, and ZERO full pendant serial exposure in HTTP/cache/diagnostics', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'local-case-owner-'))
    tempDirs.push(dir)

    const newElfSha = '22'.repeat(32)
    const caseBin = buildTestEsp32S3Image({ projectName: 'JW_Station', version: '1.4.2', elfSha256Hex: newElfSha })
    const caseSha = createHash('sha256').update(caseBin).digest('hex')
    const builtPendant = buildTestMcubootImage({ profile: 'JW_REC_V4', version: [2, 3, 1] })
    const pendantBin = builtPendant.binary
    const pendantSha = createHash('sha256').update(pendantBin).digest('hex')
    const pendantImageHash = builtPendant.imageHash

    const sim = new SimulatedChargingCase({
      newVersion: '1.4.2',
      newElfSha,
      newPendantVersion: '2.3.1',
      newPendantHash: pendantImageHash,
    })

    const service: LocalCaseServicePort = {
      recordingImportUserId: async () => 11,
      deviceEnvironment: () => 'production',
      requestDeviceUsbFirmwarePlan: async body => {
        expect(body.docked_pendants).toBeUndefined()
        const proof = body.case_proof as { proof_nonce: string }
        const rawCase = JSON.parse(String(body.raw_case_json)) as Record<string, unknown>
        const keyCD2A = computeUsbPlanPendantKey(sim.caseId, proof.proof_nonce, '94FD7F7E57BACD2A')
        const keyFDCC = computeUsbPlanPendantKey(sim.caseId, proof.proof_nonce, 'A779928BB227FDCC')
        if (rawCase.fw_uart_frame === true) {
          expect(rawCase.usb_snapshot_valid).toBe(true)
          return {
            environment: 'production',
            case_id: sim.caseId,
            case_ota_proto: 2,
            case: {
              device_id: sim.caseId,
              short_id: 'F37C',
              action: 'up_to_date',
              available: false,
              current_version: '1.4.2',
              current_display_version: '1.4.2',
              image_index: 0,
            },
            pendants: [
              {
                pendant_key: keyCD2A,
                short_id: 'CD2A',
                action: 'upgrade_uart_runtime',
                available: true,
                current_version: '2.1.0',
                current_display_version: '2.1.0',
                target_version: '2.3.1',
                target_display_version: '2.3.1',
                image_index: 0,
                size: pendantBin.length,
                sha256: pendantSha,
                image_hash: pendantImageHash,
                download_token: 'tok-pendant-231',
              },
              {
                pendant_key: keyFDCC,
                short_id: 'FDCC',
                action: 'recovery_required',
                available: false,
                recovery_required: true,
                image_index: 0,
              },
            ],
          } satisfies CaseUsbPlanResponse
        }
        if (!body.rom_probe) {
          return {
            environment: 'production',
            case_id: sim.caseId,
            case_ota_proto: 1,
            case: { device_id: sim.caseId, short_id: 'F37C', action: 'require_rom_probe', available: true, image_index: 0 },
            pendants: [
              { pendant_key: keyCD2A, short_id: 'CD2A', action: 'blocked_by_case', available: true, target_display_version: '2.3.1', image_index: 0 },
              { pendant_key: keyFDCC, short_id: 'FDCC', action: 'recovery_required', available: false, recovery_required: true, image_index: 0 },
            ],
          } satisfies CaseUsbPlanResponse
        }
        sim.usbScanPendingPolls = 2
        return {
          environment: 'production',
          case_id: sim.caseId,
          case_ota_proto: 1,
          case: {
            device_id: sim.caseId,
            short_id: 'F37C',
            action: 'upgrade_rom_inactive_slot',
            available: true,
            target_version: '1.4.2',
            target_display_version: '1.4.2',
            release_id: 'rel_142',
            image_index: 0,
            size: caseBin.length,
            sha256: caseSha,
            image_hash: newElfSha,
            download_token: 'tok-case-142',
          },
          pendants: [],
        } satisfies CaseUsbPlanResponse
      },
      downloadDeviceFirmwareBinary: async token => (token === 'tok-case-142' ? caseBin : pendantBin),
    }

    const owner = new LocalCaseOwner(dir, service, sim.createProvider(), true, 'test-ns', {
      rebootInitialWaitMs: 0,
      rebootPollIntervalMs: 5,
      rebootConfirmTimeoutMs: 3000,
      stage2RosterWaitMs: 2000,
      quiescePollIntervalMs: 5,
    })

    const disc = await owner.discover()
    expect(disc.discovered).toBe(1)
    expect(JSON.stringify(disc)).not.toContain('94FD7F7E57BACD2A')
    expect(JSON.stringify(disc)).not.toContain('A779928BB227FDCC')

    await owner.startUpgrade(sim.caseId)
    const finished = await waitForUpgradeDone(owner, sim.caseId)
    expect(finished.upgradeJob?.state).toBe('completed')
    expect(finished.upgradeJob?.caseDone).toBe(true)
    expect(sim.romEntryCount).toBe(1)
    // Round 2 #1 & 845c real-silicon invariant: ZERO spurious maintenance/wrong-baud writes after ROM reset,
    // and ZERO CP210x port re-opens during the 30s PENDING_VERIFY window (which would trigger hardware rollback)!
    expect(sim.wroteAfterCloseCount).toBe(0)
    expect(sim.wroteAfterSuccessResetCount).toBe(0)
    expect(sim.reopenDuringPendingVerifyCount).toBe(0)
    // Round 2 #3: FW_BLE_BEGIN MUST carry active environment & binding_rev!
    expect(sim.uartCommands.some(c => c.startsWith('FW_BLE_BEGIN recorder ') && c.endsWith(' production 12'))).toBe(true)
    expect(sim.uartCommands).toContain('FW_BLE_COMMIT normal')

    const refCD2A = computeLocalPendantRef(sim.caseId, '94FD7F7E57BACD2A')
    const refFDCC = computeLocalPendantRef(sim.caseId, 'A779928BB227FDCC')
    expect(finished.upgradeJob?.pendantResults).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ pendantRef: refCD2A, shortId: 'CD2A', status: 'succeeded' }),
        expect.objectContaining({ pendantRef: refFDCC, shortId: 'FDCC', status: 'recovery_required' }),
      ]),
    )

    // Round 2 #8: ZERO full 16-hex pendant serials in snapshot, on-disk cache JSON, OR diagnostics!
    const snapJson = JSON.stringify(await owner.snapshot())
    expect(snapJson).not.toContain('94FD7F7E57BACD2A')
    expect(snapJson).not.toContain('A779928BB227FDCC')
    const diskFiles = await listJsonFiles(dir)
    expect(diskFiles.length).toBeGreaterThanOrEqual(1)
    for (const f of diskFiles) {
      const content = await readFile(f, 'utf8')
      expect(content).not.toContain('94FD7F7E57BACD2A')
      expect(content).not.toContain('A779928BB227FDCC')
    }
    const diagJson = JSON.stringify(await owner.exportDiagnostics(sim.caseId))
    expect(diagJson).not.toContain('94FD7F7E57BACD2A')
    expect(diagJson).not.toContain('A779928BB227FDCC')
    expect(diagJson).not.toContain('CHARGE_V0_2')
    expect(diagJson).not.toContain('SENSITIVE_NVS')
    expect(diagJson).not.toContain('/dev/')
    await owner.close()
  })

  it('refuses ROM reset when mobile BLE or Wi-Fi OTA is actively flashing on the charging case (Round 2 #2)', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'local-case-ota-busy-'))
    tempDirs.push(dir)

    const sim = new SimulatedChargingCase()
    const service: LocalCaseServicePort = {
      recordingImportUserId: async () => 11,
      deviceEnvironment: () => 'production',
      requestDeviceUsbFirmwarePlan: async () => ({
        environment: 'production',
        case_id: sim.caseId,
        case_ota_proto: 1,
        case: { device_id: sim.caseId, action: 'require_rom_probe', available: true, image_index: 0 },
        pendants: [],
      }),
      downloadDeviceFirmwareBinary: vi.fn(),
    }

    const owner = new LocalCaseOwner(dir, service, sim.createProvider(), true, 'ota-busy-ns', { quiescePollIntervalMs: 5 })
    await owner.discover()
    // Mobile app starts BLE pendant OTA flashing right before PC upgrade begins!
    sim.activeOtaTelemetry = { target: 'recorder', transport: 'ble', phase: 'flashing', pct: 45 }
    await owner.startUpgrade(sim.caseId)
    const res = await waitForUpgradeDone(owner, sim.caseId)
    expect(res.upgradeJob?.state).toBe('failed')
    expect(res.upgradeJob?.detail).toContain('手机 App 或 Wi-Fi')
    expect(sim.romEntryCount).toBe(0)
    expect(sim.hardResetCount).toBe(0)
    await owner.close()
  })

  it('keeps cross-env case telemetry strictly out of disk cache and UI snapshot (Round 2 #4)', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'local-case-env-isolated-'))
    tempDirs.push(dir)

    const sim = new SimulatedChargingCase({ environment: 'test' })
    const planSpy = vi.fn()
    const owner = new LocalCaseOwner(dir, {
      recordingImportUserId: async () => 11,
      deviceEnvironment: () => 'production',
      requestDeviceUsbFirmwarePlan: planSpy,
      downloadDeviceFirmwareBinary: vi.fn(),
    }, sim.createProvider(), true, 'env-iso-ns')

    const disc = await owner.discover()
    expect(disc.discovered).toBe(1)
    expect(planSpy).not.toHaveBeenCalled()
    expect(sim.uartCommands.some(c => c.startsWith('CASE_PROOF'))).toBe(false)
    // ZERO disk cache file written for foreign-environment case!
    expect(await listJsonFiles(dir)).toHaveLength(0)
    // Minimal sanitized notice only: ZERO Wi-Fi SSID, SD capacity, or docked pendants exposed!
    const snapStr = JSON.stringify(disc)
    expect(snapStr).not.toContain('PrivateOfficeWifi')
    expect(snapStr).not.toContain('94FD7F7E57BACD2A')
    expect(disc.cases[0]!.wifi.ssid).toBeNull()
    expect(disc.cases[0]!.sd.totalBytes).toBeNull()
    expect(disc.cases[0]!.dockedPendants).toEqual([])
    expect(disc.cases[0]!.telemetryRedacted).toBe(true)
    expect(disc.cases[0]!.usbScanPending).toBe(false)
    expect(disc.cases[0]!.firmwarePlan?.errorMessage).toContain('环境')
    const diag = await owner.exportDiagnostics(sim.caseId)
    expect(diag.telemetryRedacted).toBe(true)
    expect(diag.usbScanPending).toBe(false)
    await expect(owner.startUpgrade(sim.caseId)).rejects.toThrow(/环境或归属/)
    await owner.close()
  })

  it('never builds a pendant write queue when Stage 2 USB scan times out incomplete (Round 2 #5)', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'local-case-scan-incomplete-'))
    tempDirs.push(dir)

    const sim = new SimulatedChargingCase({ modernRuntime: true, activeVersion: '1.4.2' })
    const dlSpy = vi.fn()
    let armScanPendingOnPlan = false
    const owner = new LocalCaseOwner(dir, {
      recordingImportUserId: async () => 11,
      deviceEnvironment: () => 'production',
      requestDeviceUsbFirmwarePlan: async body => {
        if (armScanPendingOnPlan) {
          sim.usbScanPendingPolls = 10
          armScanPendingOnPlan = false
        }
        const proof = body.case_proof as { proof_nonce: string }
        return {
          environment: 'production',
          case_id: sim.caseId,
          case_ota_proto: 2,
          case: { device_id: sim.caseId, action: 'up_to_date', available: false, current_version: '1.4.2', image_index: 0 },
          pendants: [
            {
              pendant_key: computeUsbPlanPendantKey(sim.caseId, proof.proof_nonce, '94FD7F7E57BACD2A'),
              short_id: 'CD2A',
              action: 'upgrade_uart_runtime',
              available: true,
              size: 100,
              sha256: 'aa'.repeat(32),
              image_hash: 'bb'.repeat(32),
              download_token: 'tok-should-not-download',
              image_index: 0,
            },
          ],
        }
      },
      downloadDeviceFirmwareBinary: dlSpy,
    }, sim.createProvider(), true, 'scan-inc-ns', {
      rebootPollIntervalMs: 10,
      stage2RosterWaitMs: 50,
    })
    await owner.discover()
    armScanPendingOnPlan = true
    await owner.startUpgrade(sim.caseId)
    const res = await waitForUpgradeDone(owner, sim.caseId)
    expect(res.upgradeJob?.state).toBe('blocked')
    expect(res.upgradeJob?.errorCode).toBe('PENDANT_SCAN_INCOMPLETE')
    expect(dlSpy).not.toHaveBeenCalled()
    expect(sim.uartCommands.some(c => c.startsWith('FW_BLE_BEGIN recorder'))).toBe(false)
    await owner.close()
  })

  it('detects rollback during up_to_date pending_verify wait instead of mistaking rolled-back valid image as confirmed (Round 2 #6)', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'local-case-pv-rollback-'))
    tempDirs.push(dir)

    const sim = new SimulatedChargingCase({
      modernRuntime: true,
      initialOtaState: 'pending_verify',
      activeVersion: '1.4.2',
      activeElfSha: '22'.repeat(32),
    })
    sim.simulatePendingVerifyRollback = true

    const owner = new LocalCaseOwner(dir, {
      recordingImportUserId: async () => 11,
      deviceEnvironment: () => 'production',
      requestDeviceUsbFirmwarePlan: async () => ({
        environment: 'production',
        case_id: sim.caseId,
        case_ota_proto: 2,
        case: { device_id: sim.caseId, action: 'up_to_date', available: false, current_version: '1.4.2', image_index: 0 },
        pendants: [],
      }),
      downloadDeviceFirmwareBinary: vi.fn(),
    }, sim.createProvider(), true, 'pv-rb-ns', {
      rebootPollIntervalMs: 5,
      rebootConfirmTimeoutMs: 2000,
    })

    await owner.discover()
    sim.runningOtaState = 'pending_verify'
    sim.runningElfSha = '22'.repeat(32)
    sim.statusPollsSinceReboot = 0
    await owner.startUpgrade(sim.caseId)
    const res = await waitForUpgradeDone(owner, sim.caseId)
    expect(res.upgradeJob?.state).toBe('failed')
    expect(res.upgradeJob?.detail).toContain('自动安全回滚')
    await owner.close()
  })

  it('accounts honestly for physically docked pendants filtered by server plan without claiming all up-to-date (Round 2 #7)', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'local-case-unplanned-pendant-'))
    tempDirs.push(dir)

    const sim = new SimulatedChargingCase({ modernRuntime: true, activeVersion: '1.4.2' })
    sim.pendants = [
      { serial: '94FD7F7E57BACD2A', version: '2.3.1', hash: 'aa'.repeat(32), recovery: false },
      { serial: '1122334455667788', version: '2.0.0', hash: 'cc'.repeat(32), recovery: false },
    ]
    const owner = new LocalCaseOwner(dir, {
      recordingImportUserId: async () => 11,
      deviceEnvironment: () => 'production',
      requestDeviceUsbFirmwarePlan: async body => {
        const proof = body.case_proof as { proof_nonce: string }
        // Server returns plan ONLY for owned CD2A (up_to_date) and filters out 1122334455667788!
        return {
          environment: 'production',
          case_id: sim.caseId,
          case_ota_proto: 2,
          case: { device_id: sim.caseId, action: 'up_to_date', available: false, current_version: '1.4.2', image_index: 0 },
          pendants: [
            {
              pendant_key: computeUsbPlanPendantKey(sim.caseId, proof.proof_nonce, '94FD7F7E57BACD2A'),
              short_id: 'CD2A',
              action: 'up_to_date',
              available: false,
              current_version: '2.3.1',
              image_index: 0,
            },
          ],
        }
      },
      downloadDeviceFirmwareBinary: vi.fn(),
    }, sim.createProvider(), true, 'unplanned-ns', {
      rebootPollIntervalMs: 5,
      stage2RosterWaitMs: 100,
    })

    const disc = await owner.discover()
    expect(disc.cases[0]!.firmwarePlan?.allPendantsUpToDate).toBe(false)

    await owner.startUpgrade(sim.caseId)
    const res = await waitForUpgradeDone(owner, sim.caseId)
    expect(res.upgradeJob?.state).toBe('blocked')
    expect(res.upgradeJob?.pendantResults).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ shortId: 'CD2A', status: 'skipped' }),
        expect.objectContaining({ shortId: '7788', status: 'blocked', errorCode: 'PENDANT_NOT_ELIGIBLE' }),
      ]),
    )
    await owner.close()
  })

  it('finalizes upgrading/pending pendant states on download failure AND maps E8012/E8015 with iOS-aligned post-activation guidance (Round 2 #9)', async () => {
    const builtPendant = buildTestMcubootImage({ profile: 'JW_REC_V4', version: [2, 3, 1] })
    const pendantSha = createHash('sha256').update(builtPendant.binary).digest('hex')

    // Case A: Download fails AFTER status set to 'upgrading' -> MUST NOT leave 'upgrading' stuck!
    const dirA = await mkdtemp(join(tmpdir(), 'local-case-dl-fail-'))
    tempDirs.push(dirA)
    const simA = new SimulatedChargingCase({ modernRuntime: true, activeVersion: '1.4.2' })
    simA.pendants = [
      { serial: '94FD7F7E57BACD2A', version: '2.1.0', hash: 'aa'.repeat(32), recovery: false },
      { serial: 'A779928BB227FDCC', version: '2.1.0', hash: 'cc'.repeat(32), recovery: false },
    ]
    const ownerA = new LocalCaseOwner(dirA, {
      recordingImportUserId: async () => 11,
      deviceEnvironment: () => 'production',
      requestDeviceUsbFirmwarePlan: async body => {
        const proof = body.case_proof as { proof_nonce: string }
        return {
          environment: 'production',
          case_id: simA.caseId,
          case_ota_proto: 2,
          case: { device_id: simA.caseId, action: 'up_to_date', available: false, current_version: '1.4.2', image_index: 0 },
          pendants: simA.pendants.map(p => ({
            pendant_key: computeUsbPlanPendantKey(simA.caseId, proof.proof_nonce, p.serial),
            short_id: p.serial.slice(-4),
            action: 'upgrade_uart_runtime',
            available: true,
            size: builtPendant.binary.length,
            sha256: pendantSha,
            image_hash: builtPendant.imageHash,
            download_token: `tok-${p.serial.slice(-4)}`,
            image_index: 0,
          })),
        }
      },
      downloadDeviceFirmwareBinary: async () => {
        throw new Error('network stall')
      },
    }, simA.createProvider(), true, 'dl-fail-ns', { rebootPollIntervalMs: 5, stage2RosterWaitMs: 100 })
    await ownerA.discover()
    await ownerA.startUpgrade(simA.caseId)
    const resA = await waitForUpgradeDone(ownerA, simA.caseId)
    expect(resA.upgradeJob?.state).toBe('failed')
    expect(resA.upgradeJob?.pendantResults.some(p => p.status === 'upgrading' || p.status === 'pending')).toBe(false)
    expect(resA.upgradeJob?.pendantResults).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ shortId: 'CD2A', status: 'failed' }),
        expect.objectContaining({ shortId: 'FDCC', status: 'blocked' }),
      ]),
    )
    await ownerA.close()

    // Case B: E8012 (activated, recording health unconfirmed) -> unconfirmed + aligned copy!
    const dirB = await mkdtemp(join(tmpdir(), 'local-case-e8012-'))
    tempDirs.push(dirB)
    const simB = new SimulatedChargingCase({ modernRuntime: true, activeVersion: '1.4.2' })
    simB.pendants = [{ serial: '94FD7F7E57BACD2A', version: '2.1.0', hash: 'aa'.repeat(32), recovery: false }]
    simB.pendantCommitError = 'E8012'
    const ownerB = new LocalCaseOwner(dirB, {
      recordingImportUserId: async () => 11,
      deviceEnvironment: () => 'production',
      requestDeviceUsbFirmwarePlan: async body => {
        const proof = body.case_proof as { proof_nonce: string }
        return {
          environment: 'production',
          case_id: simB.caseId,
          case_ota_proto: 2,
          case: { device_id: simB.caseId, action: 'up_to_date', available: false, current_version: '1.4.2', image_index: 0 },
          pendants: [{
            pendant_key: computeUsbPlanPendantKey(simB.caseId, proof.proof_nonce, '94FD7F7E57BACD2A'),
            short_id: 'CD2A',
            action: 'upgrade_uart_runtime',
            available: true,
            size: builtPendant.binary.length,
            sha256: pendantSha,
            image_hash: builtPendant.imageHash,
            download_token: 'tok-cd2a',
            image_index: 0,
          }],
        }
      },
      downloadDeviceFirmwareBinary: async () => builtPendant.binary,
    }, simB.createProvider(), true, 'e8012-ns', { rebootPollIntervalMs: 5, stage2RosterWaitMs: 100 })
    await ownerB.discover()
    await ownerB.startUpgrade(simB.caseId)
    const resB = await waitForUpgradeDone(ownerB, simB.caseId)
    expect(resB.upgradeJob?.state).toBe('blocked')
    expect(resB.upgradeJob?.errorCode).toBe('E8012')
    expect(resB.upgradeJob?.pendantResults[0]).toMatchObject({ status: 'unconfirmed', errorCode: 'E8012' })
    expect(resB.upgradeJob?.pendantResults[0]!.detail).toContain('已激活')
    await ownerB.close()
  })

  it('discovers bare-UART MP case via DEVICE_IDENTITY, pins caseId across swaps, recovers ROM sync failures/cancellations, and enforces quiesce & sanitization', async () => {
    // 1. Bare-UART MP case
    const dirMp = await mkdtemp(join(tmpdir(), 'local-case-mp-ident-'))
    tempDirs.push(dirMp)
    const simMp = new SimulatedChargingCase()
    simMp.mpLockedBareUart = true
    const ownerMp = new LocalCaseOwner(dirMp, {
      recordingImportUserId: async () => 11,
      deviceEnvironment: () => 'production',
      requestDeviceUsbFirmwarePlan: vi.fn(),
      downloadDeviceFirmwareBinary: vi.fn(),
    }, simMp.createProvider(), true, 'mp-ns', { statusQueryTimeoutMs: 100 })
    const discMp = await ownerMp.discover()
    expect(discMp.cases[0]!.firmwarePlan?.caseAction).toBe('require_mobile_ota_first')
    await ownerMp.startUpgrade(simMp.caseId)
    const resMp = await waitForUpgradeDone(ownerMp, simMp.caseId)
    expect(resMp.upgradeJob?.state).toBe('blocked')
    expect(simMp.romEntryCount).toBe(0)
    await ownerMp.close()

    // 2. ROM sync fail + mid-reset cancel hardReset recovery
    const dirSync = await mkdtemp(join(tmpdir(), 'local-case-rom-sync-'))
    tempDirs.push(dirSync)
    const simSync = new SimulatedChargingCase()
    simSync.dropRomSync = true
    const ownerSync = new LocalCaseOwner(dirSync, {
      recordingImportUserId: async () => 11,
      deviceEnvironment: () => 'production',
      requestDeviceUsbFirmwarePlan: async () => ({
        environment: 'production',
        case_id: simSync.caseId,
        case_ota_proto: 1,
        case: { device_id: simSync.caseId, action: 'require_rom_probe', available: true, image_index: 0 },
        pendants: [],
      }),
      downloadDeviceFirmwareBinary: vi.fn(),
    }, simSync.createProvider(), true, 'sync-ns', { quiescePollIntervalMs: 5, romSyncAttempts: 1 })
    await ownerSync.discover()
    await ownerSync.startUpgrade(simSync.caseId)
    const resSync = await waitForUpgradeDone(ownerSync, simSync.caseId, 5000)
    expect(resSync.upgradeJob?.state).toBe('failed')
    expect(simSync.hardResetCount).toBeGreaterThanOrEqual(1)
    expect(simSync.inRom).toBe(false)
    await ownerSync.close()

    // 3. Quiesce timeout aborts before ROM & restores flags
    const dirQ = await mkdtemp(join(tmpdir(), 'local-case-quiesce-'))
    tempDirs.push(dirQ)
    const simQ = new SimulatedChargingCase()
    simQ.syncRunning = true
    simQ.refuseQuiesce = true
    const ownerQ = new LocalCaseOwner(dirQ, {
      recordingImportUserId: async () => 11,
      deviceEnvironment: () => 'production',
      requestDeviceUsbFirmwarePlan: async () => ({
        environment: 'production',
        case_id: simQ.caseId,
        case_ota_proto: 1,
        case: { device_id: simQ.caseId, action: 'require_rom_probe', available: true, image_index: 0 },
        pendants: [],
      }),
      downloadDeviceFirmwareBinary: vi.fn(),
    }, simQ.createProvider(), true, 'q-ns', { quiesceTimeoutMs: 60, quiescePollIntervalMs: 15 })
    await ownerQ.discover()
    await ownerQ.startUpgrade(simQ.caseId)
    const resQ = await waitForUpgradeDone(ownerQ, simQ.caseId)
    expect(resQ.upgradeJob?.state).toBe('failed')
    expect(simQ.romEntryCount).toBe(0)
    expect(simQ.uartCommands).toContain('SYNCAUTO on')
    expect(simQ.uartCommands).toContain('UPLOADRESUME')
    await ownerQ.close()
  })

  it('enforces Round 1 safety invariants: physical case swap, same-board mismatch, Secure Boot chip, NVS tamper, ROM rollback, and raw error sanitization', async () => {
    const newElfSha = '22'.repeat(32)
    const caseBin = buildTestEsp32S3Image({ projectName: 'JW_Station', version: '1.4.2', elfSha256Hex: newElfSha })
    const caseSha = createHash('sha256').update(caseBin).digest('hex')

    // A. Physical case swap on the same serial port path -> aborts before ROM
    const dirSwap = await mkdtemp(join(tmpdir(), 'local-case-swap-'))
    tempDirs.push(dirSwap)
    const simSwap = new SimulatedChargingCase()
    const ownerSwap = new LocalCaseOwner(dirSwap, {
      recordingImportUserId: async () => 11,
      deviceEnvironment: () => 'production',
      requestDeviceUsbFirmwarePlan: async () => ({
        environment: 'production',
        case_id: simSwap.caseId,
        case_ota_proto: 1,
        case: { device_id: simSwap.caseId, action: 'require_rom_probe', available: true, image_index: 0 },
        pendants: [],
      }),
      downloadDeviceFirmwareBinary: vi.fn(),
    }, simSwap.createProvider(), true, 'swap-ns', { quiescePollIntervalMs: 5 })
    await ownerSwap.discover()
    const origId = simSwap.caseId
    simSwap.caseId = 'case_112233445566'
    await ownerSwap.startUpgrade(origId)
    const resSwap = await waitForUpgradeDone(ownerSwap, origId)
    expect(resSwap.upgradeJob?.state).toBe('failed')
    expect(resSwap.upgradeJob?.detail).toContain('已更换')
    expect(simSwap.romEntryCount).toBe(0)
    await ownerSwap.close()

    // B. Same-board mismatch (V13 active vs V02 image) -> ZERO ROM writes + hardReset recovery
    const dirBoard = await mkdtemp(join(tmpdir(), 'local-case-board-'))
    tempDirs.push(dirBoard)
    const simBoard = new SimulatedChargingCase({ activeProjectName: 'JW_Station_V13' })
    const ownerBoard = new LocalCaseOwner(dirBoard, {
      recordingImportUserId: async () => 11,
      deviceEnvironment: () => 'production',
      requestDeviceUsbFirmwarePlan: async body => ({
        environment: 'production',
        case_id: simBoard.caseId,
        case_ota_proto: 1,
        case: body.rom_probe
          ? {
              device_id: simBoard.caseId,
              action: 'upgrade_rom_inactive_slot',
              available: true,
              target_version: '1.4.2',
              size: caseBin.length,
              sha256: caseSha,
              image_hash: newElfSha,
              download_token: 'tok-wrong-board',
              image_index: 0,
            }
          : { device_id: simBoard.caseId, action: 'require_rom_probe', available: true, image_index: 0 },
        pendants: [],
      }),
      downloadDeviceFirmwareBinary: async () => caseBin,
    }, simBoard.createProvider(), true, 'board-ns', { quiescePollIntervalMs: 5 })
    await ownerBoard.discover()
    await ownerBoard.startUpgrade(simBoard.caseId)
    const resBoard = await waitForUpgradeDone(ownerBoard, simBoard.caseId)
    expect(resBoard.upgradeJob?.state).toBe('failed')
    expect(resBoard.upgradeJob?.detail).toContain('硬件适配标识')
    expect(simBoard.romWriteCount).toBe(0)
    expect(simBoard.hardResetCount).toBeGreaterThanOrEqual(1)
    await ownerBoard.close()

    // C. Secure Boot chip -> ZERO ROM writes
    const dirSec = await mkdtemp(join(tmpdir(), 'local-case-secboot-'))
    tempDirs.push(dirSec)
    const simSec = new SimulatedChargingCase()
    simSec.securityFlags = 0x01
    const ownerSec = new LocalCaseOwner(dirSec, {
      recordingImportUserId: async () => 11,
      deviceEnvironment: () => 'production',
      requestDeviceUsbFirmwarePlan: async () => ({
        environment: 'production',
        case_id: simSec.caseId,
        case_ota_proto: 1,
        case: { device_id: simSec.caseId, action: 'require_rom_probe', available: true, image_index: 0 },
        pendants: [],
      }),
      downloadDeviceFirmwareBinary: vi.fn(),
    }, simSec.createProvider(), true, 'sec-ns', { quiescePollIntervalMs: 5 })
    await ownerSec.discover()
    await ownerSec.startUpgrade(simSec.caseId)
    const resSec = await waitForUpgradeDone(ownerSec, simSec.caseId)
    expect(resSec.upgradeJob?.state).toBe('failed')
    expect(resSec.upgradeJob?.detail).toContain('硬件安全锁定')
    expect(simSec.romWriteCount).toBe(0)
    await ownerSec.close()

    // D. NVS tamper + ROM bootloader rollback + raw OS path sanitization
    const dirNvs = await mkdtemp(join(tmpdir(), 'local-case-nvs-'))
    tempDirs.push(dirNvs)
    const simNvs = new SimulatedChargingCase()
    simNvs.tamperNvsAfterWrite = true
    const ownerNvs = new LocalCaseOwner(dirNvs, {
      recordingImportUserId: async () => 11,
      deviceEnvironment: () => 'production',
      requestDeviceUsbFirmwarePlan: async body => ({
        environment: 'production',
        case_id: simNvs.caseId,
        case_ota_proto: 1,
        case: body.rom_probe
          ? {
              device_id: simNvs.caseId,
              action: 'upgrade_rom_inactive_slot',
              available: true,
              target_version: '1.4.2',
              size: caseBin.length,
              sha256: caseSha,
              image_hash: newElfSha,
              download_token: 'tok-nvs',
              image_index: 0,
            }
          : { device_id: simNvs.caseId, action: 'require_rom_probe', available: true, image_index: 0 },
        pendants: [],
      }),
      downloadDeviceFirmwareBinary: async () => caseBin,
    }, simNvs.createProvider(), true, 'nvs-ns', { quiescePollIntervalMs: 5 })
    await ownerNvs.discover()
    await ownerNvs.startUpgrade(simNvs.caseId)
    const resNvs = await waitForUpgradeDone(ownerNvs, simNvs.caseId)
    expect(resNvs.upgradeJob?.state).toBe('failed')
    expect(resNvs.upgradeJob?.detail).toContain('配置分区完整性')
    await ownerNvs.close()

    const dirRb = await mkdtemp(join(tmpdir(), 'local-case-rb-'))
    tempDirs.push(dirRb)
    const simRb = new SimulatedChargingCase()
    simRb.simulateRollbackOnBoot = true
    const ownerRb = new LocalCaseOwner(dirRb, {
      recordingImportUserId: async () => 11,
      deviceEnvironment: () => 'production',
      requestDeviceUsbFirmwarePlan: async body => ({
        environment: 'production',
        case_id: simRb.caseId,
        case_ota_proto: 1,
        case: body.rom_probe
          ? {
              device_id: simRb.caseId,
              action: 'upgrade_rom_inactive_slot',
              available: true,
              target_version: '1.4.2',
              size: caseBin.length,
              sha256: caseSha,
              image_hash: newElfSha,
              download_token: 'tok-rb',
              image_index: 0,
            }
          : { device_id: simRb.caseId, action: 'require_rom_probe', available: true, image_index: 0 },
        pendants: [],
      }),
      downloadDeviceFirmwareBinary: async () => caseBin,
    }, simRb.createProvider(), true, 'rb-ns', {
      quiescePollIntervalMs: 5,
      rebootInitialWaitMs: 0,
      rebootPollIntervalMs: 5,
      rebootConfirmTimeoutMs: 2000,
    })
    await ownerRb.discover()
    await ownerRb.startUpgrade(simRb.caseId)
    const resRb = await waitForUpgradeDone(ownerRb, simRb.caseId)
    expect(resRb.upgradeJob?.state).toBe('failed')
    expect(resRb.upgradeJob?.detail).toContain('自动安全回滚')
    await ownerRb.close()

    // E. Raw OS serial error MUST be sanitized (zero /dev/ or ENOENT leak)
    const dirSan = await mkdtemp(join(tmpdir(), 'local-case-san-'))
    tempDirs.push(dirSan)
    const simSan = new SimulatedChargingCase()
    const origOpen = simSan.createProvider().open
    let failNextOpen = false
    const ownerSan = new LocalCaseOwner(dirSan, {
      recordingImportUserId: async () => 11,
      deviceEnvironment: () => 'production',
      requestDeviceUsbFirmwarePlan: async () => ({
        environment: 'production',
        case_id: simSan.caseId,
        case_ota_proto: 1,
        case: { device_id: simSan.caseId, action: 'require_rom_probe', available: true, image_index: 0 },
        pendants: [],
      }),
      downloadDeviceFirmwareBinary: vi.fn(),
    }, {
      list: async () => [simSan.port],
      open: async (p, b) => {
        if (failNextOpen) throw new Error('ENOENT: open /dev/cu.usbserial-1110 CHARGE_V0_2 94FD7F7E57BACD2A')
        return origOpen(p, b)
      },
    }, true, 'san-ns', { quiescePollIntervalMs: 5 })
    await ownerSan.discover()
    failNextOpen = true
    await ownerSan.startUpgrade(simSan.caseId)
    const resSan = await waitForUpgradeDone(ownerSan, simSan.caseId)
    expect(resSan.upgradeJob?.state).toBe('failed')
    expect(resSan.upgradeJob?.detail).not.toContain('/dev/')
    expect(resSan.upgradeJob?.detail).not.toContain('ENOENT')
    expect(resSan.upgradeJob?.detail).not.toContain('CHARGE_V0_2')
    expect(resSan.upgradeJob?.detail).not.toContain('94FD7F7E57BACD2A')
    await ownerSan.close()
  })

  it('blocks legacy 46cfc30 ROM entry on preamble OTA/RECOTA busy lines without touching maintenance or reset lines (Round 3 #1)', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'local-case-r3-legacy-busy-'))
    tempDirs.push(dir)

    for (const pre of [
      ' OTA : downloading (wifi)',
      ' OTA : BLE ingest, 8192 bytes left',
      ' OTA : rebooting',
      ' RECOTA: pushing',
    ]) {
      const sim = new SimulatedChargingCase()
      const owner = new LocalCaseOwner(dir, {
        recordingImportUserId: async () => 11,
        deviceEnvironment: () => 'production',
        requestDeviceUsbFirmwarePlan: async () => ({
          environment: 'production',
          case_id: sim.caseId,
          case_ota_proto: 1,
          case: { device_id: sim.caseId, action: 'require_rom_probe', available: true, image_index: 0 },
          pendants: [],
        }),
        downloadDeviceFirmwareBinary: vi.fn(),
      }, sim.createProvider(), true, `r3-legacy-${pre.slice(1, 5)}`, { quiescePollIntervalMs: 5 })
      await owner.discover()
      sim.uartCommands.length = 0
      sim.statusPreambleLines = [pre]
      await owner.startUpgrade(sim.caseId)
      const res = await waitForUpgradeDone(owner, sim.caseId)
      expect(res.upgradeJob?.state).toBe('failed')
      expect(sim.romEntryCount).toBe(0)
      expect(sim.hardResetCount).toBe(0)
      expect(sim.uartCommands).not.toContain('SYNCAUTO off')
      expect(sim.uartCommands).not.toContain('UPLOADPAUSE')
      await owner.close()
    }
  })

  it('pins authorized binding_rev and aborts same-env rebind during download or between pendants instead of adopting new rev (Round 3 #2)', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'local-case-r3-bindrev-'))
    tempDirs.push(dir)

    const builtPendant = buildTestMcubootImage({ profile: 'JW_REC_V4', version: [2, 3, 1] })
    const pendantSha = createHash('sha256').update(builtPendant.binary).digest('hex')
    const sim = new SimulatedChargingCase({ modernRuntime: true, activeVersion: '1.4.2' })
    sim.pendants = [
      { serial: '94FD7F7E57BACD2A', version: '2.1.0', hash: 'aa'.repeat(32), recovery: false },
      { serial: 'A779928BB227FDCC', version: '2.1.0', hash: 'cc'.repeat(32), recovery: false },
    ]
    let dlCount = 0
    const owner = new LocalCaseOwner(dir, {
      recordingImportUserId: async () => 11,
      deviceEnvironment: () => 'production',
      requestDeviceUsbFirmwarePlan: async body => {
        const proof = body.case_proof as { proof_nonce: string }
        return {
          environment: 'production',
          case_id: sim.caseId,
          case_ota_proto: 2,
          case: { device_id: sim.caseId, action: 'up_to_date', available: false, current_version: '1.4.2', image_index: 0 },
          pendants: sim.pendants.map(p => ({
            pendant_key: computeUsbPlanPendantKey(sim.caseId, proof.proof_nonce, p.serial),
            short_id: p.serial.slice(-4),
            action: 'upgrade_uart_runtime',
            available: true,
            size: builtPendant.binary.length,
            sha256: pendantSha,
            image_hash: builtPendant.imageHash,
            download_token: `tok-${p.serial.slice(-4)}`,
            image_index: 0,
          })),
        }
      },
      downloadDeviceFirmwareBinary: async () => {
        dlCount++
        // Rebind happens in same environment right after first pendant downloads!
        if (dlCount === 1) sim.bindingRev = 13
        return builtPendant.binary
      },
    }, sim.createProvider(), true, 'r3-bindrev-ns', { rebootPollIntervalMs: 5, stage2RosterWaitMs: 50 })

    await owner.discover()
    await owner.startUpgrade(sim.caseId)
    const res = await waitForUpgradeDone(owner, sim.caseId)
    expect(res.upgradeJob?.state).toBe('failed')
    expect(res.upgradeJob?.detail).toContain('绑定状态已发生变化')
    // Must NEVER send FW_BLE_BEGIN with the new unauthorized binding_rev=13!
    expect(sim.uartCommands.some(c => c.startsWith('FW_BLE_BEGIN '))).toBe(false)
    await owner.close()
  })

  it('preserves 40302 ownership rejection across subsequent 50001/timeout/CASE_PROOF_ERROR refreshes with zero disk telemetry leakage (Round 3 #3)', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'local-case-r3-auth-persist-'))
    tempDirs.push(dir)

    const sim = new SimulatedChargingCase({ modernRuntime: true, activeVersion: '1.4.2' })
    let mode: '40302' | '50001' | 'proof_err' | 'ok' = '40302'
    const owner = new LocalCaseOwner(dir, {
      recordingImportUserId: async () => 11,
      deviceEnvironment: () => 'production',
      requestDeviceUsbFirmwarePlan: async () => {
        if (mode === '40302') throw new ArkmePluginError('arkme-code-40302', 'bound to other', false, 403)
        if (mode === '50001') throw new ArkmePluginError('arkme-code-50001', 'busy', true, 503)
        return {
          environment: 'production',
          case_id: sim.caseId,
          case_ota_proto: 2,
          case: { device_id: sim.caseId, action: 'up_to_date', available: false, current_version: '1.4.2', image_index: 0 },
          pendants: [],
        }
      },
      downloadDeviceFirmwareBinary: vi.fn(),
    }, sim.createProvider(), true, 'r3-auth-ns')

    const d1 = await owner.discover()
    expect(d1.cases[0]!.wifi.ssid).toBeNull()
    expect(d1.cases[0]!.dockedPendants).toEqual([])
    expect(await listJsonFiles(dir)).toHaveLength(0)

    // Subsequent refresh hits 50001 -> MUST keep blocked notice, ZERO telemetry leak, ZERO case.json!
    mode = '50001'
    const r1 = await owner.refresh(sim.caseId)
    expect(JSON.stringify(r1)).not.toContain('PrivateOfficeWifi')
    expect(r1.cases[0]!.dockedPendants).toEqual([])
    expect(r1.cases[0]!.firmwarePlan?.caseReasonCode).toBe('arkme-code-40302')
    expect(await listJsonFiles(dir)).toHaveLength(0)

    // Subsequent refresh hits CASE_PROOF_ERROR -> STILL blocked, ZERO telemetry leak, ZERO case.json!
    mode = 'proof_err'
    sim.refuseProofError = 'busy'
    const r2 = await owner.refresh(sim.caseId)
    expect(JSON.stringify(r2)).not.toContain('PrivateOfficeWifi')
    expect(r2.cases[0]!.dockedPendants).toEqual([])
    expect(await listJsonFiles(dir)).toHaveLength(0)

    // Only once ownership verification actually SUCCEEDS may full telemetry be published & persisted!
    sim.refuseProofError = null
    mode = 'ok'
    const r3 = await owner.refresh(sim.caseId)
    expect(r3.cases[0]!.wifi.ssid).toBe('PrivateOfficeWifi')
    expect(await listJsonFiles(dir)).toHaveLength(1)
    await owner.close()
  })

  it('runs real FW_VERIFY on refresh after E8012, prevents subsequent upgrades from silently clearing unresolved E8012, and converges on OK (Round 3 #4)', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'local-case-r3-e8012-recheck-'))
    tempDirs.push(dir)

    const builtPendant = buildTestMcubootImage({ profile: 'JW_REC_V4', version: [2, 3, 1] })
    const pendantSha = createHash('sha256').update(builtPendant.binary).digest('hex')
    const sim = new SimulatedChargingCase({
      modernRuntime: true,
      activeVersion: '1.4.2',
      newPendantVersion: '2.3.1',
      newPendantHash: builtPendant.imageHash,
    })
    sim.pendants = [
      { serial: '94FD7F7E57BACD2A', version: '2.1.0', hash: 'aa'.repeat(32), recovery: false },
      { serial: 'A779928BB227FDCC', version: '2.1.0', hash: 'cc'.repeat(32), recovery: false },
    ]
    sim.pendantCommitError = 'E8012'
    sim.verifyOverrideCode = 'E8012'

    const owner = new LocalCaseOwner(dir, {
      recordingImportUserId: async () => 11,
      deviceEnvironment: () => 'production',
      requestDeviceUsbFirmwarePlan: async body => {
        const proof = body.case_proof as { proof_nonce: string }
        return {
          environment: 'production',
          case_id: sim.caseId,
          case_ota_proto: 2,
          case: { device_id: sim.caseId, action: 'up_to_date', available: false, current_version: '1.4.2', image_index: 0 },
          pendants: sim.pendants.map(p => ({
            pendant_key: computeUsbPlanPendantKey(sim.caseId, proof.proof_nonce, p.serial),
            short_id: p.serial.slice(-4),
            action: p.version === '2.3.1' ? 'up_to_date' : 'upgrade_uart_runtime',
            available: p.version !== '2.3.1',
            current_version: p.version ?? undefined,
            size: builtPendant.binary.length,
            sha256: pendantSha,
            image_hash: builtPendant.imageHash,
            download_token: `tok-${p.serial.slice(-4)}`,
            image_index: 0,
          })),
        }
      },
      downloadDeviceFirmwareBinary: async () => builtPendant.binary,
    }, sim.createProvider(), true, 'r3-e8012-ns', { rebootPollIntervalMs: 5, stage2RosterWaitMs: 50 })

    await owner.discover()
    await owner.startUpgrade(sim.caseId)
    const afterE8012 = await waitForUpgradeDone(owner, sim.caseId)
    expect(afterE8012.upgradeJob?.state).toBe('blocked')
    expect(afterE8012.upgradeJob?.errorCode).toBe('E8012')

    // Refresh while FW_VERIFY still returns E8012 -> warning stays active, allPendantsUpToDate=false!
    sim.uartCommands.length = 0
    const ref1 = await owner.refresh(sim.caseId)
    expect(sim.uartCommands.some(c => c.startsWith('FW_VERIFY 94FD7F7E57BACD2A '))).toBe(true)
    expect(ref1.cases[0]!.firmwarePlan?.allPendantsUpToDate).toBe(false)
    expect(ref1.cases[0]!.dockedPendants.find(p => p.shortId === 'CD2A')?.healthWarning?.errorCode).toBe('E8012')

    // Subsequent upgrade for FDCC while CD2A still fails FW_VERIFY (even though cloud says CD2A up_to_date)
    // MUST NOT falsely report completed / all verified!
    sim.pendantCommitError = null
    await owner.startUpgrade(sim.caseId)
    const afterSecond = await waitForUpgradeDone(owner, sim.caseId)
    expect(afterSecond.upgradeJob?.state).toBe('blocked')
    expect(afterSecond.upgradeJob?.pendantResults).toEqual(
      expect.arrayContaining([expect.objectContaining({ shortId: 'CD2A', status: 'unconfirmed', errorCode: 'E8012' })]),
    )

    // Once recording health recovers (FW_VERIFY -> OK), refresh clears warning and converges job to completed!
    sim.verifyOverrideCode = null
    const ref2 = await owner.refresh(sim.caseId)
    expect(ref2.cases[0]!.dockedPendants.find(p => p.shortId === 'CD2A')?.healthWarning).toBeUndefined()
    expect(ref2.cases[0]!.upgradeJob?.state).toBe('completed')
    await owner.close()
  })

  it('treats Hub empty-serial live recorders as incomplete scan and blocks Stage 2 writes (Round 3 #5)', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'local-case-r3-hub-empty-'))
    tempDirs.push(dir)

    const sim = new SimulatedChargingCase({ modernRuntime: true, activeVersion: '1.4.2' })
    sim.pendants = []
    sim.includeEmptyLiveHubRow = true
    const dlSpy = vi.fn()
    const owner = new LocalCaseOwner(dir, {
      recordingImportUserId: async () => 11,
      deviceEnvironment: () => 'production',
      requestDeviceUsbFirmwarePlan: async () => ({
        environment: 'production',
        case_id: sim.caseId,
        case_ota_proto: 2,
        case: { device_id: sim.caseId, action: 'up_to_date', available: false, current_version: '1.4.2', image_index: 0 },
        pendants: [],
      }),
      downloadDeviceFirmwareBinary: dlSpy,
    }, sim.createProvider(), true, 'r3-hub-ns', {
      rebootPollIntervalMs: 5,
      stage2RosterWaitMs: 50,
      powerSettleStepMs: 5,
      statusSettleBudgetMs: 25,
    })

    const disc = await owner.discover()
    expect(disc.cases[0]!.firmwarePlan?.allPendantsUpToDate).toBe(false)
    expect(disc.cases[0]!.usbScanPending).toBe(true)
    const hubDiag = await owner.exportDiagnostics(sim.caseId)
    expect(hubDiag.usbScanPending).toBe(true)
    expect(hubDiag.telemetryRedacted).toBe(false)
    await owner.startUpgrade(sim.caseId)
    const res = await waitForUpgradeDone(owner, sim.caseId)
    expect(res.upgradeJob?.state).toBe('blocked')
    expect(res.upgradeJob?.errorCode).toBe('PENDANT_SCAN_INCOMPLETE')
    expect(dlSpy).not.toHaveBeenCalled()
    await owner.close()
  })

  it('preserves doNotUnplug & blocks direct retry on post-commit disconnect, keeps guard while FWOTA busy, survives restart, and converges via FW_VERIFY (Round 3 #7)', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'local-case-r3-commit-unknown-'))
    tempDirs.push(dir)

    const builtPendant = buildTestMcubootImage({ profile: 'JW_REC_V4', version: [2, 3, 1] })
    const pendantSha = createHash('sha256').update(builtPendant.binary).digest('hex')
    const sim = new SimulatedChargingCase({
      modernRuntime: true,
      activeVersion: '1.4.2',
      newPendantVersion: '2.3.1',
      newPendantHash: builtPendant.imageHash,
    })
    sim.pendants = [{ serial: '94FD7F7E57BACD2A', version: '2.1.0', hash: 'aa'.repeat(32), recovery: false }]
    sim.dropCommitResponse = true

    const makeService = (): LocalCaseServicePort => ({
      recordingImportUserId: async () => 11,
      deviceEnvironment: () => 'production',
      requestDeviceUsbFirmwarePlan: async body => {
        const proof = body.case_proof as { proof_nonce: string }
        return {
          environment: 'production',
          case_id: sim.caseId,
          case_ota_proto: 2,
          case: { device_id: sim.caseId, action: 'up_to_date', available: false, current_version: '1.4.2', image_index: 0 },
          pendants: [{
            pendant_key: computeUsbPlanPendantKey(sim.caseId, proof.proof_nonce, '94FD7F7E57BACD2A'),
            short_id: 'CD2A',
            action: sim.pendants[0]!.version === '2.3.1' ? 'up_to_date' : 'upgrade_uart_runtime',
            available: sim.pendants[0]!.version !== '2.3.1',
            size: builtPendant.binary.length,
            sha256: pendantSha,
            image_hash: builtPendant.imageHash,
            download_token: 'tok-cd2a',
            image_index: 0,
          }],
        }
      },
      downloadDeviceFirmwareBinary: async () => builtPendant.binary,
    })

    const owner = new LocalCaseOwner(dir, makeService(), sim.createProvider(), true, 'r3-cu-ns', {
      rebootPollIntervalMs: 5,
      stage2RosterWaitMs: 50,
      safetyLockCooldownMs: 0,
    })
    await owner.discover()
    await owner.startUpgrade(sim.caseId)
    const afterDrop = await waitForUpgradeDone(owner, sim.caseId)
    expect(afterDrop.upgradeJob?.state).toBe('blocked')
    expect(afterDrop.upgradeJob?.doNotUnplug).toBe(true)
    expect(afterDrop.upgradeJob?.errorCode).toBe('PENDANT_COMMIT_OUTCOME_UNKNOWN')
    await expect(owner.startUpgrade(sim.caseId)).rejects.toThrow(/结果尚未确认/)

    // While case is STILL autonomously flashing (FWOTA: busy), refresh MUST keep doNotUnplug=true and NOT clear!
    sim.statusPreambleLines = [' FWOTA: busy']
    const busyRef = await owner.refresh(sim.caseId)
    expect(busyRef.cases[0]!.upgradeJob?.doNotUnplug).toBe(true)
    expect(busyRef.cases[0]!.upgradeJob?.errorCode).toBe('PENDANT_COMMIT_OUTCOME_UNKNOWN')

    // Simulate process restart while commit_unknown persisted on disk -> new owner keeps guard & converges via FW_VERIFY once idle!
    await owner.close()
    const restarted = new LocalCaseOwner(dir, makeService(), sim.createProvider(), true, 'r3-cu-ns', {
      safetyLockCooldownMs: 0,
    })
    const bootSnap = await restarted.snapshot()
    expect(bootSnap.cases[0]!.upgradeJob?.doNotUnplug).toBe(true)
    expect(bootSnap.cases[0]!.upgradeJob?.errorCode).toBe('PENDANT_COMMIT_OUTCOME_UNKNOWN')

    // Autonomous flash completes on case -> idle + pendant now runs 2.3.1 with matching imageHash
    sim.statusPreambleLines = []
    sim.pendants[0]!.version = '2.3.1'
    sim.pendants[0]!.hash = builtPendant.imageHash
    const converged = await restarted.discover()
    expect(converged.cases[0]!.upgradeJob?.doNotUnplug).toBe(false)
    expect(converged.cases[0]!.upgradeJob?.state).toBe('completed')
    expect(converged.cases[0]!.firmwarePlan?.allPendantsUpToDate).toBe(true)
    await restarted.close()
  })

  it('recovers real mid-commit process crashes (running+flashing_pendant+errorCode=null on disk) cleanly without permanently locking upgrades (Round 4 #1)', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'local-case-r4-real-crash-'))
    tempDirs.push(dir)

    const builtPendant = buildTestMcubootImage({ profile: 'JW_REC_V4', version: [2, 3, 1] })
    const sim = new SimulatedChargingCase({
      modernRuntime: true,
      activeVersion: '1.4.2',
      newPendantVersion: '2.3.1',
      newPendantHash: builtPendant.imageHash,
    })
    sim.pendants = [{ serial: '94FD7F7E57BACD2A', version: '2.3.1', hash: builtPendant.imageHash, recovery: false }]

    const service: LocalCaseServicePort = {
      recordingImportUserId: async () => 11,
      deviceEnvironment: () => 'production',
      requestDeviceUsbFirmwarePlan: async body => {
        const proof = body.case_proof as { proof_nonce: string }
        return {
          environment: 'production',
          case_id: sim.caseId,
          case_ota_proto: 2,
          case: { device_id: sim.caseId, action: 'up_to_date', available: false, current_version: '1.4.2', image_index: 0 },
          pendants: [{
            pendant_key: computeUsbPlanPendantKey(sim.caseId, proof.proof_nonce, '94FD7F7E57BACD2A'),
            short_id: 'CD2A',
            action: 'up_to_date',
            available: false,
            current_version: '2.3.1',
            image_index: 0,
          }],
        }
      },
      downloadDeviceFirmwareBinary: vi.fn(),
    }

    const owner1 = new LocalCaseOwner(dir, service, sim.createProvider(), true, 'r4-crash-ns')
    await owner1.discover()
    await owner1.close()

    // Simulate REAL process crash right after onBeforeCommit wrote checkpoint:
    // on-disk upgradeJob is STILL state='running', stage='flashing_pendant', errorCode=null!
    const [caseJsonPath] = await listJsonFiles(dir)
    const raw = JSON.parse(await readFile(caseJsonPath!, 'utf8')) as Record<string, unknown>
    const refCD2A = computeLocalPendantRef(sim.caseId, '94FD7F7E57BACD2A')
    const dev = raw.device as Record<string, unknown>
    dev.upgradeJob = {
      state: 'running',
      stage: 'flashing_pendant',
      doNotUnplug: true,
      progressPct: 75,
      currentStepLabel: '升级吊坠 CD2A (1/1)',
      detail: '正在写入吊坠…',
      targetCaseDisplayVersion: null,
      caseDone: true,
      pendantResults: [{ pendantRef: refCD2A, shortId: 'CD2A', status: 'upgrading', detail: '正在写入…' }],
      startedAtMillis: 1_700_000_000_000,
      updatedAtMillis: 1_700_000_001_000,
      errorCode: null,
    }
    raw.pendingVerifications = {
      [refCD2A]: {
        pendantRef: refCD2A,
        shortId: 'CD2A',
        expectedImageHash: builtPendant.imageHash,
        reason: 'commit_unknown',
        errorCode: 'PENDANT_COMMIT_OUTCOME_UNKNOWN',
        detail: '待复核',
        recordedAtMillis: 1_700_000_001_000,
      },
    }
    await writeFile(caseJsonPath!, JSON.stringify(raw), 'utf8')

    // New process boots -> snapshot() reports PENDANT_COMMIT_OUTCOME_UNKNOWN + doNotUnplug=true
    const owner2 = new LocalCaseOwner(dir, service, sim.createProvider(), true, 'r4-crash-ns')
    const s1 = await owner2.snapshot()
    expect(s1.cases[0]!.upgradeJob?.state).toBe('blocked')
    expect(s1.cases[0]!.upgradeJob?.doNotUnplug).toBe(true)
    expect(s1.cases[0]!.upgradeJob?.errorCode).toBe('PENDANT_COMMIT_OUTCOME_UNKNOWN')

    // User clicks discover/refresh -> FW_VERIFY returns OK, clears checkpoint AND persists terminal completed job!
    const d2 = await owner2.discover()
    expect(d2.cases[0]!.upgradeJob?.state).toBe('completed')
    expect(d2.cases[0]!.upgradeJob?.doNotUnplug).toBe(false)
    expect(d2.cases[0]!.upgradeJob?.errorCode).toBeNull()

    // Subsequent snapshot MUST remain unlocked (never re-synthesize PENDANT_COMMIT_OUTCOME_UNKNOWN)!
    const s2 = await owner2.snapshot()
    expect(s2.cases[0]!.upgradeJob?.state).toBe('completed')
    expect(s2.cases[0]!.upgradeJob?.doNotUnplug).toBe(false)
    expect(s2.cases[0]!.upgradeJob?.errorCode).toBeNull()

    // Also verify pre-commit crash (stage='flashing_pendant' WITHOUT pendingVerifications) recovers to failed, NOT commit_unknown!
    dev.upgradeJob = { ...(dev.upgradeJob as Record<string, unknown>), state: 'running', stage: 'flashing_pendant', errorCode: null }
    delete raw.pendingVerifications
    await writeFile(caseJsonPath!, JSON.stringify(raw), 'utf8')
    const sPreCommit = await owner2.snapshot()
    expect(sPreCommit.cases[0]!.upgradeJob?.state).toBe('failed')
    expect(sPreCommit.cases[0]!.upgradeJob?.doNotUnplug).toBe(false)
    expect(sPreCommit.cases[0]!.upgradeJob?.errorCode).toBe('UPGRADE_INTERRUPTED')
    await owner2.close()
  })

  it('distinguishes resumable E8017 from recovery-mode E8021 and never reports completed when sole pendant fails/enters recovery (Round 4 #2)', async () => {
    const builtPendant = buildTestMcubootImage({ profile: 'JW_REC_V4', version: [2, 3, 1] })
    const pendantSha = createHash('sha256').update(builtPendant.binary).digest('hex')

    for (const code of ['E8017', 'E8021'] as const) {
      const dir = await mkdtemp(join(tmpdir(), `local-case-r4-${code}-`))
      tempDirs.push(dir)
      const sim = new SimulatedChargingCase({ modernRuntime: true, activeVersion: '1.4.2' })
      sim.pendants = [{ serial: '94FD7F7E57BACD2A', version: '2.1.0', hash: 'aa'.repeat(32), recovery: false }]
      sim.dropCommitResponse = true
      const owner = new LocalCaseOwner(dir, {
        recordingImportUserId: async () => 11,
        deviceEnvironment: () => 'production',
        requestDeviceUsbFirmwarePlan: async body => {
          const proof = body.case_proof as { proof_nonce: string }
          return {
            environment: 'production',
            case_id: sim.caseId,
            case_ota_proto: 2,
            case: { device_id: sim.caseId, action: 'up_to_date', available: false, current_version: '1.4.2', image_index: 0 },
            pendants: [{
              pendant_key: computeUsbPlanPendantKey(sim.caseId, proof.proof_nonce, '94FD7F7E57BACD2A'),
              short_id: 'CD2A',
              action: 'upgrade_uart_runtime',
              available: true,
              size: builtPendant.binary.length,
              sha256: pendantSha,
              image_hash: builtPendant.imageHash,
              download_token: 'tok-cd2a',
              image_index: 0,
            }],
          }
        },
        downloadDeviceFirmwareBinary: async () => builtPendant.binary,
      }, sim.createProvider(), true, `r4-${code}-ns`, { rebootPollIntervalMs: 5, stage2RosterWaitMs: 50, safetyLockCooldownMs: 0 })

      await owner.discover()
      await owner.startUpgrade(sim.caseId)
      await waitForUpgradeDone(owner, sim.caseId)

      sim.verifyOverrideCode = code
      const refreshed = await owner.refresh(sim.caseId)
      const job = refreshed.cases[0]!.upgradeJob!
      expect(job.state).toBe('failed')
      expect(job.doNotUnplug).toBe(false)
      expect(job.errorCode).toBe(code)
      if (code === 'E8017') {
        expect(job.pendantResults[0]!.status).toBe('failed')
        expect(job.pendantResults[0]!.detail).toContain('备用槽位等待激活')
      } else {
        expect(job.pendantResults[0]!.status).toBe('recovery_required')
      }
      await owner.close()
    }
  })

  it('retains verification checkpoint on post-commit E8007 (possible post-activation failure) and converges via FW_VERIFY on refresh (Round 4 #3)', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'local-case-r4-e8007-'))
    tempDirs.push(dir)
    const builtPendant = buildTestMcubootImage({ profile: 'JW_REC_V4', version: [2, 3, 1] })
    const pendantSha = createHash('sha256').update(builtPendant.binary).digest('hex')
    const sim = new SimulatedChargingCase({
      modernRuntime: true,
      activeVersion: '1.4.2',
      newPendantVersion: '2.3.1',
      newPendantHash: builtPendant.imageHash,
    })
    sim.pendants = [{ serial: '94FD7F7E57BACD2A', version: '2.1.0', hash: 'aa'.repeat(32), recovery: false }]
    sim.pendantCommitError = 'E8007'
    const owner = new LocalCaseOwner(dir, {
      recordingImportUserId: async () => 11,
      deviceEnvironment: () => 'production',
      requestDeviceUsbFirmwarePlan: async body => {
        const proof = body.case_proof as { proof_nonce: string }
        return {
          environment: 'production',
          case_id: sim.caseId,
          case_ota_proto: 2,
          case: { device_id: sim.caseId, action: 'up_to_date', available: false, current_version: '1.4.2', image_index: 0 },
          pendants: [{
            pendant_key: computeUsbPlanPendantKey(sim.caseId, proof.proof_nonce, '94FD7F7E57BACD2A'),
            short_id: 'CD2A',
            action: sim.pendants[0]!.version === '2.3.1' ? 'up_to_date' : 'upgrade_uart_runtime',
            available: sim.pendants[0]!.version !== '2.3.1',
            size: builtPendant.binary.length,
            sha256: pendantSha,
            image_hash: builtPendant.imageHash,
            download_token: 'tok-cd2a',
            image_index: 0,
          }],
        }
      },
      downloadDeviceFirmwareBinary: async () => builtPendant.binary,
    }, sim.createProvider(), true, 'r4-e8007-ns', { rebootPollIntervalMs: 5, stage2RosterWaitMs: 50 })

    await owner.discover()
    await owner.startUpgrade(sim.caseId)
    const afterErr = await waitForUpgradeDone(owner, sim.caseId)
    expect(afterErr.upgradeJob?.state).toBe('blocked')
    expect(afterErr.upgradeJob?.errorCode).toBe('E8007')
    expect(afterErr.upgradeJob?.pendantResults[0]!.status).toBe('unconfirmed')

    // Even if version now matches target (new image activated before E8007!), refresh MUST run FW_VERIFY
    // and NOT mark allPendantsUpToDate until FW_VERIFY returns OK!
    sim.pendants[0]!.version = '2.3.1'
    sim.pendants[0]!.hash = builtPendant.imageHash
    sim.verifyOverrideCode = 'E8012'
    const ref1 = await owner.refresh(sim.caseId)
    expect(ref1.cases[0]!.firmwarePlan?.allPendantsUpToDate).toBe(false)
    expect(ref1.cases[0]!.dockedPendants[0]!.healthWarning?.errorCode).toBe('E8012')

    sim.verifyOverrideCode = null
    const ref2 = await owner.refresh(sim.caseId)
    expect(ref2.cases[0]!.firmwarePlan?.allPendantsUpToDate).toBe(true)
    expect(ref2.cases[0]!.upgradeJob?.state).toBe('completed')
    await owner.close()
  })

  it('never claims all pendants completed when final refresh detects an unidentified Hub live recorder (Round 4 #4) and preserves mixed-case legacy case IDs (Round 4 #6)', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'local-case-r4-final-scan-legacy-'))
    tempDirs.push(dir)
    const builtPendant = buildTestMcubootImage({ profile: 'JW_REC_V4', version: [2, 3, 1] })
    const pendantSha = createHash('sha256').update(builtPendant.binary).digest('hex')
    const legacyCaseId = 'JOTMO_Case-01'
    const sim = new SimulatedChargingCase({
      caseId: legacyCaseId,
      modernRuntime: true,
      activeVersion: '1.4.2',
      newPendantVersion: '2.3.1',
      newPendantHash: builtPendant.imageHash,
    })
    sim.pendants = [{ serial: '94FD7F7E57BACD2A', version: '2.1.0', hash: 'aa'.repeat(32), recovery: false }]

    const owner = new LocalCaseOwner(dir, {
      recordingImportUserId: async () => 11,
      deviceEnvironment: () => 'production',
      requestDeviceUsbFirmwarePlan: async body => {
        const proof = body.case_proof as { proof_nonce: string }
        return {
          environment: 'production',
          case_id: legacyCaseId,
          case_ota_proto: 2,
          case: { device_id: legacyCaseId, action: 'up_to_date', available: false, current_version: '1.4.2', image_index: 0 },
          pendants: [{
            pendant_key: computeUsbPlanPendantKey(legacyCaseId, proof.proof_nonce, '94FD7F7E57BACD2A'),
            short_id: 'CD2A',
            action: sim.pendants[0]!.version === '2.3.1' ? 'up_to_date' : 'upgrade_uart_runtime',
            available: sim.pendants[0]!.version !== '2.3.1',
            size: builtPendant.binary.length,
            sha256: pendantSha,
            image_hash: builtPendant.imageHash,
            download_token: 'tok-cd2a',
            image_index: 0,
          }],
        }
      },
      downloadDeviceFirmwareBinary: async () => {
        // Inject an unidentified Hub live recorder right before final refresh!
        sim.includeEmptyLiveHubRow = true
        return builtPendant.binary
      },
    }, sim.createProvider(), true, 'r4-legacy-ns', { rebootPollIntervalMs: 5, stage2RosterWaitMs: 60 })

    // Round 4 #6: Legacy mixed-case caseId MUST be discovered, cached, and refreshed preserving exact case!
    const disc = await owner.discover()
    expect(disc.discovered).toBe(1)
    expect(disc.cases[0]!.id).toBe(legacyCaseId)
    await owner.refresh(legacyCaseId)

    // Inject empty live Hub row only after pre-flash succeeds (on FW_VERIFY):
    sim.includeEmptyLiveHubRow = false
    const origOpen = sim.createProvider().open
    const customOwner = new LocalCaseOwner(dir, {
      recordingImportUserId: async () => 11,
      deviceEnvironment: () => 'production',
      requestDeviceUsbFirmwarePlan: async body => {
        const proof = body.case_proof as { proof_nonce: string }
        return {
          environment: 'production',
          case_id: legacyCaseId,
          case_ota_proto: 2,
          case: { device_id: legacyCaseId, action: 'up_to_date', available: false, current_version: '1.4.2', image_index: 0 },
          pendants: [{
            pendant_key: computeUsbPlanPendantKey(legacyCaseId, proof.proof_nonce, '94FD7F7E57BACD2A'),
            short_id: 'CD2A',
            action: sim.pendants[0]!.version === '2.3.1' ? 'up_to_date' : 'upgrade_uart_runtime',
            available: sim.pendants[0]!.version !== '2.3.1',
            size: builtPendant.binary.length,
            sha256: pendantSha,
            image_hash: builtPendant.imageHash,
            download_token: 'tok-cd2a',
            image_index: 0,
          }],
        }
      },
      downloadDeviceFirmwareBinary: async () => builtPendant.binary,
    }, {
      list: async () => [sim.port],
      open: async (p, b) => {
        const tr = await origOpen(p, b)
        const origWrite = tr.write.bind(tr)
        return {
          ...tr,
          async write(data) {
            const text = typeof data === 'string' ? data : Buffer.from(data).toString('utf8')
            if (text.includes('FW_VERIFY ')) {
              sim.includeEmptyLiveHubRow = true
            }
            return origWrite(data)
          },
        }
      },
    }, true, 'r4-legacy-ns', { rebootPollIntervalMs: 5, stage2RosterWaitMs: 60 })

    await customOwner.discover()
    await customOwner.startUpgrade(legacyCaseId)
    const done = await waitForUpgradeDone(customOwner, legacyCaseId)
    expect(done.id).toBe(legacyCaseId)
    expect(done.upgradeJob?.state).toBe('blocked')
    expect(done.upgradeJob?.errorCode).toBe('PENDANT_SCAN_INCOMPLETE')
    expect(done.upgradeJob?.pendantResults).toEqual(
      expect.arrayContaining([expect.objectContaining({ shortId: 'CD2A', status: 'succeeded' })]),
    )
    await owner.close()
    await customOwner.close()
  })

  it('Round 5: isolates stale health_unconfirmed from new failed jobs, gates final/recovery scan errors, preserves E8008 checkpoint, converges E8007->E8016, and avoids runtime SYNCAUTO/UPLOADPAUSE', async () => {
    const builtPendantV1 = buildTestMcubootImage({ profile: 'JW_REC_V4', version: [2, 3, 1] })
    const pendantV1Sha = createHash('sha256').update(builtPendantV1.binary).digest('hex')
    const builtPendantV2 = buildTestMcubootImage({ profile: 'JW_REC_V4', version: [2, 3, 2] })
    const pendantV2Sha = createHash('sha256').update(builtPendantV2.binary).digest('hex')
    const newCaseElf = '77'.repeat(32)
    const caseBin = buildTestEsp32S3Image({ projectName: 'JW_Station', version: '1.5.0', elfSha256Hex: newCaseElf })
    const caseSha = createHash('sha256').update(caseBin).digest('hex')

    // 1. Stale health_unconfirmed from Job A MUST NOT rewrite Job B's Stage 1 case download failure
    //    or Stage 2 new-pendant download failure into completed when refresh() runs FW_VERIFY -> OK.
    const dir1 = await mkdtemp(join(tmpdir(), 'local-case-r5-stale-'))
    tempDirs.push(dir1)
    const sim1 = new SimulatedChargingCase({
      modernRuntime: true,
      activeVersion: '1.4.2',
      activeElfSha: '66'.repeat(32),
      newVersion: '1.5.0',
      newElfSha: newCaseElf,
      newPendantVersion: '2.3.1',
      newPendantHash: builtPendantV1.imageHash,
    })
    sim1.pendants = [{ serial: '94FD7F7E57BACD2A', version: '2.3.0', hash: 'aa'.repeat(32), recovery: false }]
    sim1.pendantCommitError = 'E8012'
    let failCaseDownload = false
    let failNewPendantDownload = false
    let offerCaseUpgrade = false
    let offerPendantV2 = false
    const owner1 = new LocalCaseOwner(dir1, {
      recordingImportUserId: async () => 11,
      deviceEnvironment: () => 'production',
      requestDeviceUsbFirmwarePlan: async body => {
        const proof = body.case_proof as { proof_nonce: string }
        const targetBin = offerPendantV2 ? builtPendantV2 : builtPendantV1
        const targetSha = offerPendantV2 ? pendantV2Sha : pendantV1Sha
        const targetVer = offerPendantV2 ? '2.3.2' : '2.3.1'
        return {
          environment: 'production',
          case_id: sim1.caseId,
          case_ota_proto: 2,
          case: offerCaseUpgrade && sim1.runningVersion !== '1.5.0'
            ? {
                device_id: sim1.caseId,
                action: 'upgrade_uart_runtime',
                available: true,
                current_version: sim1.runningVersion,
                target_version: '1.5.0',
                size: caseBin.length,
                sha256: caseSha,
                image_hash: newCaseElf,
                download_token: 'tok-case-150',
                image_index: 0,
              }
            : { device_id: sim1.caseId, action: 'up_to_date', available: false, current_version: sim1.runningVersion, image_index: 0 },
          pendants: [{
            pendant_key: computeUsbPlanPendantKey(sim1.caseId, proof.proof_nonce, '94FD7F7E57BACD2A'),
            short_id: 'CD2A',
            action: sim1.pendants[0]!.version === targetVer ? 'up_to_date' : 'upgrade_uart_runtime',
            available: sim1.pendants[0]!.version !== targetVer,
            target_version: targetVer,
            size: targetBin.binary.length,
            sha256: targetSha,
            image_hash: targetBin.imageHash,
            download_token: offerPendantV2 ? 'tok-p2' : 'tok-p1',
            image_index: 0,
          }],
        }
      },
      downloadDeviceFirmwareBinary: async token => {
        if (token === 'tok-case-150') {
          if (failCaseDownload) throw new Error('case download failed')
          return caseBin
        }
        if (token === 'tok-p2') {
          if (failNewPendantDownload) throw new Error('pendant v2 download failed')
          return builtPendantV2.binary
        }
        return builtPendantV1.binary
      },
    }, sim1.createProvider(), true, 'r5-stale-ns', { rebootInitialWaitMs: 5, rebootPollIntervalMs: 5, stage2RosterWaitMs: 60 })

    // Job A hits E8012 -> persists health_unconfirmed for v1
    await owner1.discover()
    await owner1.startUpgrade(sim1.caseId)
    const jobA = await waitForUpgradeDone(owner1, sim1.caseId)
    expect(jobA.upgradeJob?.state).toBe('blocked')
    expect(jobA.dockedPendants[0]?.healthWarning?.errorCode).toBe('E8012')

    // Job B fails in Stage 1 case download (caseDone=false, state=failed)
    offerCaseUpgrade = true
    failCaseDownload = true
    await owner1.startUpgrade(sim1.caseId)
    const jobB = await waitForUpgradeDone(owner1, sim1.caseId)
    expect(jobB.upgradeJob?.state).toBe('failed')
    expect(jobB.upgradeJob?.caseDone).toBe(false)

    // Refresh runs FW_VERIFY for Job A's old v1 checkpoint -> OK clears healthWarning,
    // but MUST NOT turn Job B into completed!
    sim1.pendants[0]!.hash = builtPendantV1.imageHash
    sim1.verifyOverrideCode = null
    const afterRefreshB = await owner1.refresh(sim1.caseId)
    expect(afterRefreshB.cases[0]?.dockedPendants[0]?.healthWarning).toBeUndefined()
    expect(afterRefreshB.cases[0]?.upgradeJob?.state).toBe('failed')
    expect(afterRefreshB.cases[0]?.upgradeJob?.caseDone).toBe(false)

    // Re-seed Job A2 with E8012, then Job C fails during Stage 2 new pendant v2 download
    offerCaseUpgrade = false
    failCaseDownload = false
    sim1.pendants[0]!.version = '2.3.0'
    sim1.pendantCommitError = 'E8012'
    sim1.verifyOverrideCode = 'E8012'
    await owner1.startUpgrade(sim1.caseId)
    const jobA2 = await waitForUpgradeDone(owner1, sim1.caseId)
    expect(jobA2.upgradeJob?.state).toBe('blocked')
    expect(jobA2.dockedPendants[0]?.healthWarning?.errorCode).toBe('E8012')

    offerPendantV2 = true
    failNewPendantDownload = true
    await owner1.startUpgrade(sim1.caseId)
    const jobC = await waitForUpgradeDone(owner1, sim1.caseId)
    expect(jobC.upgradeJob?.state).toBe('failed')
    expect(jobC.dockedPendants[0]?.healthWarning?.errorCode).toBe('E8012')

    sim1.verifyOverrideCode = null
    const afterRefreshC = await owner1.refresh(sim1.caseId)
    expect(afterRefreshC.cases[0]?.dockedPendants[0]?.healthWarning).toBeUndefined()
    expect(afterRefreshC.cases[0]?.upgradeJob?.state).toBe('failed')

    // 5. Runtime UART case upgrade MUST NOT send SYNCAUTO off / UPLOADPAUSE (relies on firmware FW_BLE preemption)
    offerCaseUpgrade = true
    offerPendantV2 = false
    failCaseDownload = false
    failNewPendantDownload = false
    sim1.pendantCommitError = null
    sim1.pendants[0]!.version = '2.3.1'
    sim1.uartCommands.length = 0
    await owner1.startUpgrade(sim1.caseId)
    const runtimeDone = await waitForUpgradeDone(owner1, sim1.caseId)
    expect(runtimeDone.upgradeJob?.state).toBe('completed')
    expect(sim1.uartCommands).not.toContain('SYNCAUTO off')
    expect(sim1.uartCommands).not.toContain('UPLOADPAUSE')
    await owner1.close()

    // 2. Final refresh throwing transiently MUST NOT declare completed (ends blocked/PENDANT_SCAN_INCOMPLETE),
    //    and subsequent refresh with complete scan converges cleanly to completed!
    const dir2 = await mkdtemp(join(tmpdir(), 'local-case-r5-scanerr-'))
    tempDirs.push(dir2)
    const sim2 = new SimulatedChargingCase({
      modernRuntime: true,
      activeVersion: '1.4.2',
      activeElfSha: '66'.repeat(32),
      newPendantVersion: '2.3.1',
      newPendantHash: builtPendantV1.imageHash,
    })
    sim2.pendants = [{ serial: '94FD7F7E57BACD2A', version: '2.3.0', hash: 'aa'.repeat(32), recovery: false }]
    let failPlanOnFinalPoll = false
    const owner2 = new LocalCaseOwner(dir2, {
      recordingImportUserId: async () => 11,
      deviceEnvironment: () => 'production',
      requestDeviceUsbFirmwarePlan: async body => {
        if (failPlanOnFinalPoll && sim2.pendants[0]!.version === '2.3.1') {
          throw new Error('transient cloud timeout during final scan')
        }
        const proof = body.case_proof as { proof_nonce: string }
        return {
          environment: 'production',
          case_id: sim2.caseId,
          case_ota_proto: 2,
          case: { device_id: sim2.caseId, action: 'up_to_date', available: false, current_version: '1.4.2', image_index: 0 },
          pendants: [{
            pendant_key: computeUsbPlanPendantKey(sim2.caseId, proof.proof_nonce, '94FD7F7E57BACD2A'),
            short_id: 'CD2A',
            action: sim2.pendants[0]!.version === '2.3.1' ? 'up_to_date' : 'upgrade_uart_runtime',
            available: sim2.pendants[0]!.version !== '2.3.1',
            target_version: '2.3.1',
            size: builtPendantV1.binary.length,
            sha256: pendantV1Sha,
            image_hash: builtPendantV1.imageHash,
            download_token: 'tok-p1',
            image_index: 0,
          }],
        }
      },
      downloadDeviceFirmwareBinary: async () => {
        failPlanOnFinalPoll = true
        return builtPendantV1.binary
      },
    }, sim2.createProvider(), true, 'r5-scanerr-ns', { rebootPollIntervalMs: 5, stage2RosterWaitMs: 60 })

    await owner2.discover()
    await owner2.startUpgrade(sim2.caseId)
    const blockedFinal = await waitForUpgradeDone(owner2, sim2.caseId)
    expect(blockedFinal.upgradeJob?.state).toBe('blocked')
    expect(blockedFinal.upgradeJob?.errorCode).toBe('PENDANT_SCAN_INCOMPLETE')
    expect(blockedFinal.upgradeJob?.pendantResults).toEqual(
      expect.arrayContaining([expect.objectContaining({ shortId: 'CD2A', status: 'succeeded' })]),
    )
    // Subsequent refresh once cloud/scan is healthy converges PENDANT_SCAN_INCOMPLETE -> completed
    failPlanOnFinalPoll = false
    const converged = await owner2.refresh(sim2.caseId)
    expect(converged.cases[0]?.upgradeJob?.state).toBe('completed')
    await owner2.close()

    // 3 & 4. Post-commit E8008 retains health_unconfirmed checkpoint; post-commit E8007 -> FW_VERIFY E8016
    //        converges cleanly to retryable failed instead of staying stuck in unconfirmed!
    const dir3 = await mkdtemp(join(tmpdir(), 'local-case-r5-e8008-e8016-'))
    tempDirs.push(dir3)
    const sim3 = new SimulatedChargingCase({
      modernRuntime: true,
      activeVersion: '1.4.2',
      activeElfSha: '66'.repeat(32),
      newPendantVersion: '2.3.1',
      newPendantHash: builtPendantV1.imageHash,
    })
    sim3.pendants = [{ serial: '94FD7F7E57BACD2A', version: '2.3.0', hash: 'aa'.repeat(32), recovery: false }]
    sim3.pendantCommitError = 'E8008'
    const owner3 = new LocalCaseOwner(dir3, {
      recordingImportUserId: async () => 11,
      deviceEnvironment: () => 'production',
      requestDeviceUsbFirmwarePlan: async body => {
        const proof = body.case_proof as { proof_nonce: string }
        return {
          environment: 'production',
          case_id: sim3.caseId,
          case_ota_proto: 2,
          case: { device_id: sim3.caseId, action: 'up_to_date', available: false, current_version: '1.4.2', image_index: 0 },
          pendants: [{
            pendant_key: computeUsbPlanPendantKey(sim3.caseId, proof.proof_nonce, '94FD7F7E57BACD2A'),
            short_id: 'CD2A',
            action: sim3.pendants[0]!.version === '2.3.1' ? 'up_to_date' : 'upgrade_uart_runtime',
            available: sim3.pendants[0]!.version !== '2.3.1',
            target_version: '2.3.1',
            size: builtPendantV1.binary.length,
            sha256: pendantV1Sha,
            image_hash: builtPendantV1.imageHash,
            download_token: 'tok-p1',
            image_index: 0,
          }],
        }
      },
      downloadDeviceFirmwareBinary: async () => builtPendantV1.binary,
    }, sim3.createProvider(), true, 'r5-e8008-ns', {
      rebootPollIntervalMs: 5,
      stage2RosterWaitMs: 60,
      powerSettleStepMs: 5,
      statusSettleBudgetMs: 25,
    })

    // Post-commit E8008 -> retains health_unconfirmed checkpoint & converges via FW_VERIFY -> OK
    // (also verify scan-incomplete gate on recovery refresh!)
    await owner3.discover()
    await owner3.startUpgrade(sim3.caseId)
    const afterE8008 = await waitForUpgradeDone(owner3, sim3.caseId)
    expect(afterE8008.upgradeJob?.state).toBe('blocked')
    expect(afterE8008.upgradeJob?.errorCode).toBe('E8008')
    expect(afterE8008.dockedPendants[0]?.healthWarning?.errorCode).toBe('E8008')

    // Refresh while usbScanPending=true persists past settle budget: FW_VERIFY -> OK clears warning, but job stays PENDANT_SCAN_INCOMPLETE!
    sim3.pendants[0]!.hash = builtPendantV1.imageHash
    sim3.verifyOverrideCode = null
    sim3.usbScanPendingPolls = 10
    const afterVerifyWhileScanning = await owner3.refresh(sim3.caseId)
    expect(afterVerifyWhileScanning.cases[0]?.dockedPendants[0]?.healthWarning).toBeUndefined()
    expect(afterVerifyWhileScanning.cases[0]?.upgradeJob?.state).toBe('blocked')
    expect(afterVerifyWhileScanning.cases[0]?.upgradeJob?.errorCode).toBe('PENDANT_SCAN_INCOMPLETE')

    // Once scan finishes -> refresh converges cleanly to completed
    sim3.usbScanPendingPolls = 0
    const afterScanDone = await owner3.refresh(sim3.caseId)
    expect(afterScanDone.cases[0]?.upgradeJob?.state).toBe('completed')

    // Post-commit E8007 -> FW_VERIFY returns E8016 (target never activated) -> converges cleanly to failed (retryable)!
    sim3.pendants[0]!.version = '2.3.0'
    sim3.pendants[0]!.hash = 'aa'.repeat(32)
    sim3.pendantCommitError = 'E8007'
    await owner3.startUpgrade(sim3.caseId)
    const afterE8007 = await waitForUpgradeDone(owner3, sim3.caseId)
    expect(afterE8007.upgradeJob?.state).toBe('blocked')
    expect(afterE8007.upgradeJob?.errorCode).toBe('E8007')
    expect(afterE8007.dockedPendants[0]?.healthWarning?.errorCode).toBe('E8007')

    sim3.verifyOverrideCode = 'E8016'
    const afterE8016 = await owner3.refresh(sim3.caseId)
    expect(afterE8016.cases[0]?.dockedPendants[0]?.healthWarning).toBeUndefined()
    expect(afterE8016.cases[0]?.upgradeJob?.state).toBe('failed')
    expect(afterE8016.cases[0]?.upgradeJob?.errorCode).toBe('E8016')
    expect(afterE8016.cases[0]?.upgradeJob?.pendantResults[0]?.status).toBe('failed')
    await owner3.close()
  })

  it('converges pre-1.3.7 official targets (ota_state omitted, uptime_ms>=35s) to completed while failing closed on explicit ota_state=unknown', async () => {
    // 1. Pre-1.3.7 target (e.g. live 1.3.6): ota_state & fw_uart_frame omitted from STATUS, confirms after uptime_ms >= 35s
    const dir1 = await mkdtemp(join(tmpdir(), 'local-case-pre137-ok-'))
    tempDirs.push(dir1)
    const targetElf = '36'.repeat(32)
    const img136 = buildTestEsp32S3Image({ projectName: 'usb_host_uart_bridge', version: '1.3.6+gf43f40b', elfSha256Hex: targetElf })
    const img136Sha = createHash('sha256').update(img136).digest('hex')
    const sim1 = new SimulatedChargingCase({
      activeProjectName: 'usb_host_uart_bridge',
      activeVersion: '46cfc30-wifi50-adc2-fatmount1',
      activeElfSha: '11'.repeat(32),
      newVersion: '1.3.6+gf43f40b',
      newElfSha: targetElf,
      environment: 'test',
    })
    sim1.pendants = []
    sim1.targetIsPre137 = true
    const owner1 = new LocalCaseOwner(dir1, {
      recordingImportUserId: async () => 1998,
      deviceEnvironment: () => 'test',
      requestDeviceUsbFirmwarePlan: async body => {
        const hasRomProbe = Boolean(body.rom_probe)
        const raw = JSON.parse(String(body.raw_case_json)) as { firmware?: string }
        const isUpToDate = raw.firmware === '1.3.6+gf43f40b'
        return {
          environment: 'test',
          case_id: sim1.caseId,
          case_ota_proto: 1,
          case: isUpToDate
            ? { device_id: sim1.caseId, action: 'up_to_date', available: false, current_version: '1.3.6', current_display_version: '1.3.6', image_index: 0 }
            : hasRomProbe
              ? {
                  device_id: sim1.caseId,
                  action: 'upgrade_rom_inactive_slot',
                  available: true,
                  target_version: '1.3.6',
                  target_display_version: '1.3.6',
                  size: img136.length,
                  sha256: img136Sha,
                  image_hash: targetElf,
                  download_token: 'tok-136',
                  image_index: 0,
                }
              : { device_id: sim1.caseId, action: 'require_rom_probe', available: true, target_version: '1.3.6', target_display_version: '1.3.6', image_index: 0 },
          pendants: [],
        }
      },
      downloadDeviceFirmwareBinary: async () => img136,
    }, sim1.createProvider(), true, 'pre137-ok-ns', {
      rebootInitialWaitMs: 5,
      rebootPollIntervalMs: 5,
      rebootConfirmTimeoutMs: 500,
      legacyConfirmUptimeMs: 35_000,
      stage2RosterWaitMs: 60,
      quiescePollIntervalMs: 5,
    })
    await owner1.discover()
    await owner1.startUpgrade(sim1.caseId)
    const done1 = await waitForUpgradeDone(owner1, sim1.caseId)
    expect(done1.upgradeJob?.state).toBe('completed')
    expect(done1.upgradeJob?.caseDone).toBe(true)
    expect(done1.firmwareVersion).toBe('1.3.6')
    expect(done1.firmwarePlan?.caseAction).toBe('up_to_date')
    expect(sim1.simulatedUptimeMs).toBeGreaterThanOrEqual(35_000)
    await owner1.close()

    // 2. 1.3.7+ target explicitly reporting ota_state="unknown" MUST fail closed even with uptime_ms=90_000
    const dir2 = await mkdtemp(join(tmpdir(), 'local-case-explicit-unknown-'))
    tempDirs.push(dir2)
    const sim2 = new SimulatedChargingCase({
      activeProjectName: 'usb_host_uart_bridge',
      activeVersion: '46cfc30-wifi50-adc2-fatmount1',
      activeElfSha: '11'.repeat(32),
      newVersion: '1.3.7+gf43f40b',
      newElfSha: targetElf,
      environment: 'test',
    })
    sim2.pendants = []
    sim2.forceExplicitUnknownOtaState = true
    sim2.simulatedUptimeMs = 90_000
    const owner2 = new LocalCaseOwner(dir2, {
      recordingImportUserId: async () => 1998,
      deviceEnvironment: () => 'test',
      requestDeviceUsbFirmwarePlan: async body => {
        const hasRomProbe = Boolean(body.rom_probe)
        return {
          environment: 'test',
          case_id: sim2.caseId,
          case_ota_proto: 2,
          case: hasRomProbe
            ? {
                device_id: sim2.caseId,
                action: 'upgrade_rom_inactive_slot',
                available: true,
                target_version: '1.3.7',
                target_display_version: '1.3.7',
                size: img136.length,
                sha256: img136Sha,
                image_hash: targetElf,
                download_token: 'tok-137',
                image_index: 0,
              }
            : { device_id: sim2.caseId, action: 'require_rom_probe', available: true, target_version: '1.3.7', target_display_version: '1.3.7', image_index: 0 },
          pendants: [],
        }
      },
      downloadDeviceFirmwareBinary: async () => img136,
    }, sim2.createProvider(), true, 'explicit-unknown-ns', {
      rebootInitialWaitMs: 5,
      rebootPollIntervalMs: 5,
      rebootConfirmTimeoutMs: 120,
      legacyConfirmUptimeMs: 35_000,
      stage2RosterWaitMs: 60,
      quiescePollIntervalMs: 5,
    })
    await owner2.discover()
    await owner2.startUpgrade(sim2.caseId)
    const done2 = await waitForUpgradeDone(owner2, sim2.caseId)
    // Post-commit stability timeout must fail closed in blocked+doNotUnplug instead of dropping safety guard.
    expect(done2.upgradeJob?.state).toBe('blocked')
    expect(done2.upgradeJob?.doNotUnplug).toBe(true)
    expect(done2.pendingCaseVerification).toBeTruthy()
    expect(done2.upgradeJob?.detail).toContain('尚未完成稳定性确认')
    await owner2.close()
  })

  it('Stage 2 pre-flash survives CHARGE_V1_3 Mux bay switch (>500ms) and upgrades 2nd parked pendant whose observed_age_s exceeded 15s during 1st flash', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'local-case-mux-stage2-'))
    tempDirs.push(dir)

    const builtP1 = buildTestMcubootImage({ profile: 'JW_REC_V4', version: [2, 5, 3] })
    const p1Sha = createHash('sha256').update(builtP1.binary).digest('hex')
    const serial1 = '7795917A60FC1699'
    const serial2 = '94FD7F7E57BACD2A'

    const sim = new SimulatedChargingCase({
      caseId: 'case_90da727096bc',
      environment: 'test',
      modernRuntime: true,
      activeVersion: '1.3.7',
      newPendantVersion: '2.5.3',
      newPendantHash: builtP1.imageHash,
    })
    sim.pendants = [
      { serial: serial1, version: '2.5.2', hash: 'aa'.repeat(32), recovery: false },
      { serial: serial2, version: '2.5.2', hash: 'bb'.repeat(32), recovery: false },
    ]

    let downloadCalls = 0
    let secondPendantParkedStalePolls = 0
    const origOpen = sim.createProvider().open
    const muxProvider: CaseSerialProvider = {
      list: async () => [sim.port],
      open: async (p, b) => {
        const tr = await origOpen(p, b)
        const origRead = tr.readChunk.bind(tr)
        return {
          ...tr,
          async readChunk(timeoutMs, sig) {
            const chunk = await origRead(timeoutMs, sig)
            const text = chunk.toString('utf8')
            if (secondPendantParkedStalePolls > 0 && text.includes('CASE: ')) {
              // Simulate bay 2 still parked (observed_age_s=45 > 15 -> fresh=false) while bay 1 just finished flashing!
              return Buffer.from(
                text.replace(/CASE: (\{[^\r\n]+\})/, (_m, rawJson: string) => {
                  const doc = JSON.parse(rawJson) as { recorders?: Array<Record<string, unknown>> }
                  if (Array.isArray(doc.recorders)) {
                    for (const rec of doc.recorders) {
                      if (rec.serial === serial2) {
                        rec.usb_live = false
                        rec.observed_age_s = 45
                      }
                    }
                  }
                  return `CASE: ${JSON.stringify(doc)}`
                }),
                'utf8',
              )
            }
            return chunk
          },
        }
      },
    }

    const owner = new LocalCaseOwner(dir, {
      recordingImportUserId: async () => 1998,
      deviceEnvironment: () => 'test',
      requestDeviceUsbFirmwarePlan: async body => {
        const proof = body.case_proof as { proof_nonce: string }
        return {
          environment: 'test',
          case_id: sim.caseId,
          case_ota_proto: 2,
          case: { device_id: sim.caseId, action: 'up_to_date', available: false, current_version: '1.3.7', image_index: 0 },
          pendants: sim.pendants.map(p => ({
            pendant_key: computeUsbPlanPendantKey(sim.caseId, proof.proof_nonce, p.serial),
            short_id: p.serial.slice(-4),
            action: p.version === '2.5.3' ? 'up_to_date' : 'upgrade_uart_runtime',
            available: p.version !== '2.5.3',
            target_version: '2.5.3',
            target_display_version: '2.5.3',
            size: builtP1.binary.length,
            sha256: p1Sha,
            image_hash: builtP1.imageHash,
            download_token: `tok-${p.serial.slice(-4)}`,
            image_index: 0,
          })),
        }
      },
      downloadDeviceFirmwareBinary: async () => {
        downloadCalls++
        if (downloadCalls === 1) {
          // Simulate a 4-poll Mux switch (> old 3-poll limit!) right before 1st pendant flash
          sim.usbScanPendingPolls = 4
        } else if (downloadCalls === 2) {
          // Simulate bay 2 still parked with observed_age_s=45 (>15s) right after 1st pendant finished
          secondPendantParkedStalePolls = 1
        }
        return builtP1.binary
      },
    }, muxProvider, true, 'mux-stage2-ns', {
      rebootPollIntervalMs: 5,
      stage2RosterWaitMs: 80,
      powerSettleStepMs: 5,
      statusSettleBudgetMs: 120,
      preFlashScanWaitMs: 120,
      preFlashPollIntervalMs: 5,
    })

    const disc = await owner.discover()
    expect(disc.cases[0]!.dockedPendants).toHaveLength(2)
    expect(disc.cases[0]!.dockedPendants.every(p => p.plan?.action === 'upgrade_uart_runtime')).toBe(true)

    await owner.startUpgrade(sim.caseId)
    // Once 2nd pendant FW_BLE_BEGIN is dispatched, clear stale-parked injection so final refresh sees both fresh
    const checkDone = async () => {
      const done = await waitForUpgradeDone(owner, sim.caseId)
      return done
    }
    const timer = setInterval(() => {
      if (sim.uartCommands.some(c => c.includes(`FW_BLE_BEGIN recorder`) && c.includes(serial2))) {
        secondPendantParkedStalePolls = 0
      }
    }, 5)
    try {
      const done = await checkDone()
      expect(done.upgradeJob?.state).toBe('completed')
      expect(done.upgradeJob?.pendantResults).toEqual(
        expect.arrayContaining([
          expect.objectContaining({ shortId: '1699', status: 'succeeded' }),
          expect.objectContaining({ shortId: 'CD2A', status: 'succeeded' }),
        ]),
      )
    } finally {
      clearInterval(timer)
    }
    await owner.close()
  })
})
