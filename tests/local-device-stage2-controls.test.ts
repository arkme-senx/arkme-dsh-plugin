import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { CaseUartClient } from '../src/local-case/uart-client.js'
import {
  validateWifiCredentials,
  wifiDeleteOnUart,
  wifiListOnUart,
  wifiScanOnUart,
  wifiSetOnUart,
} from '../src/local-case/wifi-uart.js'
import {
  projectSdCleanResult,
  querySdCleanStatusOnUart,
  setSdAutoCleanOnUart,
  startSdCleanOnUart,
} from '../src/local-case/sd-clean-uart.js'
import { LocalCaseOwner } from '../src/local-case/owner.js'
import type { CaseSerialPortInfo, CaseSerialProvider, CaseSerialTransport } from '../src/local-case/serial.js'

function makeChunkedTransport(responder: (cmd: string) => Buffer[], splitByteByByte = false): {
  transport: CaseSerialTransport
  sent: string[]
} {
  const sent: string[] = []
  const queue: Buffer[] = []
  const transport: CaseSerialTransport = {
    async write(data) {
      const text = typeof data === 'string' ? data : data.toString('utf8')
      sent.push(text)
      const replies = responder(text)
      for (const buf of replies) {
        if (splitByteByByte) {
          for (let i = 0; i < buf.length; i += 1) queue.push(buf.subarray(i, i + 1))
        } else {
          queue.push(buf)
        }
      }
    },
    async readChunk() {
      if (queue.length > 0) return queue.shift()!
      return Buffer.alloc(0)
    },
    async setSignals() {},
    async flush() {},
    async close() {},
  }
  return { transport, sent }
}

describe('Stage 2 Wi-Fi UART protocol hardening', () => {
  it('validates SSID rules (preserves legal trailing spaces, rejects comma/leading whitespace/control chars/length)', () => {
    expect(validateWifiCredentials('MyCafe ', '12345678')).toEqual({ ok: true })
    expect(validateWifiCredentials('办公室WiFi', '')).toEqual({ ok: true })
    expect(validateWifiCredentials(' LeadingSpace', '12345678').ok).toBe(false)
    expect(validateWifiCredentials('Has,Comma', '12345678').ok).toBe(false)
    expect(validateWifiCredentials('OkName', '1234567').ok).toBe(false) // < 8 bytes
    expect(validateWifiCredentials('a'.repeat(33), '12345678').ok).toBe(false)
    expect(validateWifiCredentials('Line\nBreak', '12345678').ok).toBe(false)
  })

  it('parses byte-fragmented Chinese & trailing-space SSIDs in WIFI_SCAN / WIFI_LIST with interleaved logs, and disambiguates " (open)" on WIFI_DEL', async () => {
    const savedList = ['办公室 ', 'GuestNet (open)', 'Literal (open)']
    let literalOpenPresent = true
    const { transport, sent } = makeChunkedTransport((cmd) => {
      const trimmed = cmd.trim()
      if (trimmed === 'WIFI_SCAN') {
        return [
          Buffer.from('I (1234) wifi: scan started\r\n', 'utf8'),
          Buffer.from('  办公室  (rssi=-52, WPA2)\r\n', 'utf8'),
          Buffer.from('  GuestNet (rssi=-65, OPEN)\r\n', 'utf8'),
          Buffer.from('[wifi] scan done, 2 AP(s)\r\n', 'utf8'),
        ]
      }
      if (trimmed === 'WIFI_LIST') {
        const lines = [
          'W (2000) task: noisy log\r\n',
          '  办公室 \r\n',
          ...(literalOpenPresent ? ['  Literal (open)\r\n'] : []),
          `[wifi] ${literalOpenPresent ? 2 : 1} saved AP(s)\r\n`,
        ]
        return lines.map(l => Buffer.from(l, 'utf8'))
      }
      if (trimmed.startsWith('WIFI_DEL ')) {
        const target = cmd.slice(9).replace(/\r?\n$/, '')
        if (target === 'Literal (open)') {
          literalOpenPresent = false
        }
        return [Buffer.from(`[wifi] deleted ${target}\r\n`, 'utf8')]
      }
      return []
    }, true)

    const uart = new CaseUartClient(transport)
    const scan = await wifiScanOnUart(uart, 3000)
    expect(scan.deferredLowBattery).toBe(false)
    expect(scan.networks).toHaveLength(2)
    expect(scan.networks[0]!.ssid).toBe('办公室 ') // Trailing space preserved!
    expect(scan.networks[1]!.isOpen).toBe(true)

    const listed = await wifiListOnUart(uart, 3000)
    expect(listed[0]!.ssid).toBe('办公室 ')
    expect(listed[1]!.ssid).toBe('Literal')
    expect(listed[1]!.rawName).toBe('Literal (open)')
    expect(listed[1]!.openSuffixAmbiguous).toBe(true)

    // Deleting ambiguous literal SSID ending in " (open)" retries rawName when stripped delete didn't remove it!
    const delRes = await wifiDeleteOnUart(uart, 'Literal', { rawName: 'Literal (open)', timeoutMs: 3000 })
    expect(delRes.deleted).toBe(true)
    expect(delRes.savedNetworks).toHaveLength(1)
    expect(sent.some(s => s === 'WIFI_DEL Literal\r\n')).toBe(true)
    expect(sent.some(s => s === 'WIFI_DEL Literal (open)\r\n')).toBe(true)
    expect(savedList.length).toBe(3)
  })

  it('distinguishes deferred_low_battery, connected_target (2 checks), and connected_other on WIFI_SET', async () => {
    // 1. Deferred low battery
    const deferred = makeChunkedTransport((cmd) => {
      if (cmd.startsWith('WIFI_SET ')) {
        return [Buffer.from('[wifi] credentials saved (ssid=Home), deferred (low battery)\r\n')]
      }
      if (cmd.trim() === 'STATUS') {
        return [Buffer.from('CASE: {"case_id":"case_111122223333","wifi_connected":false,"wifi_inhibited":true}\r\n')]
      }
      return []
    })
    const resDeferred = await wifiSetOnUart(new CaseUartClient(deferred.transport), 'Home', 'pass1234', {
      verifyIntervalMs: 10,
    })
    expect(resDeferred.result.outcome).toBe('deferred_low_battery')

    // 2. Connected to wrong/other AP
    const wrongAp = makeChunkedTransport((cmd) => {
      if (cmd.startsWith('WIFI_SET ')) {
        return [Buffer.from('[wifi] credentials saved (ssid=TargetAP), reconnecting...\r\n')]
      }
      if (cmd.trim() === 'STATUS') {
        return [Buffer.from('CASE: {"case_id":"case_111122223333","wifi_connected":true,"wifi_ssid":"OldOffice"}\r\n')]
      }
      return []
    })
    const resOther = await wifiSetOnUart(new CaseUartClient(wrongAp.transport), 'TargetAP', 'pass1234', {
      verifyIntervalMs: 10,
      maxVerifyPolls: 2,
    })
    expect(resOther.result.outcome).toBe('connected_other')
    expect(resOther.result.connectedSsid).toBe('OldOffice')

    // 3. Connected to target AP confirmed on 2 consecutive checks
    const okAp = makeChunkedTransport((cmd) => {
      if (cmd.startsWith('WIFI_SET ')) {
        return [Buffer.from('[wifi] credentials saved (ssid=TargetAP), reconnecting...\r\n')]
      }
      if (cmd.trim() === 'STATUS') {
        return [Buffer.from('CASE: {"case_id":"case_111122223333","wifi_connected":true,"wifi_ssid":"TargetAP"}\r\n')]
      }
      return []
    })
    const resOk = await wifiSetOnUart(new CaseUartClient(okAp.transport), 'TargetAP', 'pass1234', {
      verifyIntervalMs: 10,
      maxVerifyPolls: 3,
    })
    expect(resOk.result.outcome).toBe('connected_target')
  })
})

describe('Stage 2 SD storage management & single-op reconciliation', () => {
  it('handles SET sd_auto_clean, exact iOS zero-clean copy, partial, blocked, and NEVER infers success from idle/reboot', async () => {
    const { transport } = makeChunkedTransport((cmd) => {
      if (cmd.trim() === 'SET sd_auto_clean off') {
        return [Buffer.from('SD_AUTO_CLEAN: {"ok":true,"enabled":false}\r\n')]
      }
      if (cmd.trim().startsWith('SD_CLEAN STATUS ')) {
        const op = cmd.trim().slice('SD_CLEAN STATUS '.length)
        return [Buffer.from(`SD_CLEAN: {"op":"${op}","state":"done","removed":0,"failed":0,"freed_bytes":0}\r\n`)]
      }
      if (cmd.trim().startsWith('SD_CLEAN ')) {
        const op = cmd.trim().slice('SD_CLEAN '.length)
        return [Buffer.from(`SD_CLEAN: {"op":"${op}","state":"running","removed":0,"failed":0,"freed_bytes":0}\r\n`)]
      }
      return []
    })
    const uart = new CaseUartClient(transport)
    const autoRes = await setSdAutoCleanOnUart(uart, false, 2000)
    expect(autoRes.enabled).toBe(false)
    expect(autoRes.message).toContain('空间极低')

    const startRes = await startSdCleanOnUart(uart, 'pc_op_1', 500_000_000, 2000)
    expect(startRes.state).toBe('running')
    expect(startRes.settled).toBe(false)

    // Zero removed while usedBytes > 0 -> exact iOS explanation!
    const doneZero = await querySdCleanStatusOnUart(uart, 'pc_op_1', 500_000_000, 2000)
    expect(doneZero.state).toBe('done')
    expect(doneZero.message).toBe('暂无可清理的已上传录音；系统数据和未上传的录音也会计入已用空间。')

    // Tracked op returning idle (e.g. card swap / memory lost) -> MUST report unconfirmed, NEVER fake done!
    const idleUnconfirmed = projectSdCleanResult({
      expectedOpId: 'pc_op_1',
      payload: { op: 'pc_op_1', state: 'idle', removed: 0, failed: 0, freedBytes: 0, reason: null },
      sdUsedBytes: 100_000,
    })
    expect(idleUnconfirmed.state).toBe('unconfirmed')
    expect(idleUnconfirmed.message).toContain('无法确认')

    // Reboot / binding change -> MUST report unconfirmed!
    const rebootUnconfirmed = projectSdCleanResult({
      expectedOpId: 'pc_op_1',
      payload: { op: 'pc_op_1', state: 'idle', removed: 0, failed: 0, freedBytes: 0, reason: null },
      sdUsedBytes: 100_000,
      bootOrBindingChanged: true,
    })
    expect(rebootUnconfirmed.state).toBe('unconfirmed')
  })

  it('holds one open serial session during running SD_CLEAN, preserves op_id across rediscovery, and reconciles ONLY original op_id on reboot', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'arkme-stage2-sd-'))
    try {
      const caseId = 'case_aabbccddeeff'
      let currentBoot = 'boot_1'
      let openCount = 0
      let statusPollCount = 0
      let settleOnSecondPoll = true
      const receivedSdCleanCommands: string[] = []
      const port: CaseSerialPortInfo = { path: '/dev/cu.usbserial-stage2', vendorId: '10c4', productId: 'ea60' }

      const serial: CaseSerialProvider = {
        async list() { return [port] },
        async open() {
          openCount += 1
          const { transport } = makeChunkedTransport((cmd) => {
            const trimmed = cmd.trim()
            if (trimmed === 'STATUS') {
              return [
                Buffer.from('BINDREV: 7\r\n'),
                Buffer.from(`CASE: {"case_id":"${caseId}","environment":"production","boot_id":"${currentBoot}","firmware":"1.4.2","ota_state":"valid","fw_uart_frame":true,"sd_mounted":true,"sd_health":"ok","sd_total_bytes":32000000000,"sd_free_bytes":30000000000,"sd_auto_clean":true,"recorders":[]}\r\n`),
              ]
            }
            if (trimmed.startsWith('CASE_PROOF ')) {
              return [Buffer.from(`CASE_PROOF: {"environment":"production","device_id":"${caseId}","proof_version":3,"credential_version":1,"proof_ts":1750000000000,"proof_nonce":"nonce123","proof_sign":"sig123"}\r\n`)]
            }
            if (trimmed.startsWith('SD_CLEAN ')) {
              receivedSdCleanCommands.push(trimmed)
              if (trimmed.startsWith('SD_CLEAN STATUS ')) {
                const op = trimmed.slice('SD_CLEAN STATUS '.length)
                statusPollCount += 1
                if (settleOnSecondPoll && statusPollCount >= 2) {
                  return [Buffer.from(`SD_CLEAN: {"op":"${op}","state":"done","removed":3,"failed":0,"freed_bytes":8192}\r\n`)]
                }
                return [Buffer.from(`SD_CLEAN: {"op":"${op}","state":"running","removed":1,"failed":0,"freed_bytes":2048}\r\n`)]
              }
              const op = trimmed.slice('SD_CLEAN '.length)
              return [Buffer.from(`SD_CLEAN: {"op":"${op}","state":"running","removed":0,"failed":0,"freed_bytes":0}\r\n`)]
            }
            return []
          })
          return transport
        },
      }

      const makeOwner = () =>
        new LocalCaseOwner(
          dir,
          {
            deviceEnvironment: () => 'production',
            recordingImportUserId: async () => 42,
            requestDeviceUsbFirmwarePlan: async () => ({
              environment: 'production',
              case_id: caseId,
              case_ota_proto: 2,
              case: { action: 'up_to_date', available: false, image_index: 0 },
              pendants: [],
            }),
            downloadDeviceFirmwareBinary: async () => Buffer.alloc(0),
          },
          serial,
          true,
          'stage2-test',
          { statusQueryTimeoutMs: 500, powerSettleStepMs: 10, sdCleanPollIntervalMs: 15 },
        )

      // Part 1: Normal running SD_CLEAN polls on the SAME open serial handle (zero CP210x reopen!) until done.
      const owner1 = makeOwner()
      await owner1.discover()
      const opensBeforeClean = openCount
      const first = await owner1.startSdClean(caseId)
      expect(first.state).toBe('running')
      const originalOpId = first.opId
      expect(openCount).toBe(opensBeforeClean + 1)

      // Repeated startSdClean or sdCleanStatus while active returns in-memory status with ZERO new serial open!
      const during = await owner1.sdCleanStatus(caseId, originalOpId)
      expect(during.opId).toBe(originalOpId)
      expect(openCount).toBe(opensBeforeClean + 1)

      // Wait briefly for the same-session monitor to observe terminal done
      await new Promise(resolve => setTimeout(resolve, 120))
      const settled = await owner1.sdCleanStatus(caseId, originalOpId)
      expect(settled.state).toBe('done')
      expect(settled.removed).toBe(3)
      expect(openCount).toBe(opensBeforeClean + 1) // Still ZERO extra port opens!
      await owner1.close()

      // Part 2: Interrupted SD_CLEAN survives real discover() & restart, reconciles original opId, and reports unconfirmed on reboot.
      settleOnSecondPoll = false
      receivedSdCleanCommands.length = 0
      const owner2 = makeOwner()
      await owner2.discover()
      const started2 = await owner2.startSdClean(caseId)
      expect(started2.state).toBe('running')
      const persistedOpId = started2.opId
      await owner2.close() // Simulate abrupt restart/disconnect while running

      const restarted = makeOwner()
      // Real discover() MUST preserve pendingSdCleanOp instead of deleting pending-verifications.json!
      const discovered = await restarted.discover()
      expect(discovered.cases[0]!.pendingSdCleanOpId).toBe(persistedOpId)

      // Calling startSdClean after restart on same bootId MUST query ONLY original opId, never auto-submit a new op!
      const reconciled = await restarted.startSdClean(caseId)
      expect(reconciled.opId).toBe(persistedOpId)
      expect(receivedSdCleanCommands.filter(c => !c.startsWith('SD_CLEAN STATUS '))).toEqual([`SD_CLEAN ${persistedOpId}`])
      await restarted.close()

      // Reboot (boot_id changes to boot_2): querying status MUST return unconfirmed & clear persisted op!
      currentBoot = 'boot_2'
      const afterRebootOwner = makeOwner()
      await afterRebootOwner.discover()
      const afterReboot = await afterRebootOwner.sdCleanStatus(caseId)
      expect(afterReboot.state).toBe('unconfirmed')
      expect(afterReboot.settled).toBe(true)
      await afterRebootOwner.close()
    } finally {
      await rm(dir, { recursive: true, force: true })
    }
  })
})
