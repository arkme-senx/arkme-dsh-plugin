import { createHash } from 'node:crypto'
import { describe, expect, it } from 'vitest'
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
  Esp32S3RomClient,
  espChecksum,
  slipEncode,
} from '../src/local-case/esp32s3-rom.js'
import type { CaseSerialTransport } from '../src/local-case/serial.js'
import {
  CaseCommitOutcomeUnknownError,
  CaseUartClient,
  buildFwUartFrameCommand,
  fwBleCrc16,
  parseCaseStatusJson,
} from '../src/local-case/uart-client.js'
import { computeUsbPlanPendantKey } from '../src/local-case/state.js'

class MockRomTransport implements CaseSerialTransport {
  readonly path = '/dev/cu.usbserial-mock'
  baudRate = 115200
  closed = false
  readonly flash: Buffer
  readonly securityFlags: number
  readonly chipId: number
  readonly controlOps: Array<{ dtr?: boolean; rts?: boolean }> = []
  readonly flashBeginWordCounts: number[] = []
  private rxQueue: Buffer[] = []
  private writeTargetOffset = 0
  private writeBlockSize = 1024
  private slipBuf: number[] = []
  private inSlip = false
  private slipEsc = false

  constructor(options: { flashSize?: number; securityFlags?: number; chipId?: number } = {}) {
    this.flash = Buffer.alloc(options.flashSize ?? 8 * 1024 * 1024, 0xff)
    this.securityFlags = options.securityFlags ?? 0
    this.chipId = options.chipId ?? ESP32S3_CHIP_ID
  }

  private enqueueResp(op: number, body: Buffer = Buffer.alloc(0), status = 0, err = 0): void {
    const statusTail = Buffer.from([status, err, 0, 0])
    const payload = Buffer.concat([body, statusTail])
    const frame = Buffer.alloc(8 + payload.length)
    frame[0] = 0x01
    frame[1] = op
    frame.writeUInt16LE(payload.length, 2)
    frame.writeUInt32LE(0, 4)
    payload.copy(frame, 8)
    this.rxQueue.push(slipEncode(frame))
  }

  private handleSlipPacket(pkt: Buffer): void {
    const op = pkt[1]!
    const size = pkt.readUInt16LE(2)
    const checksum = pkt.readUInt32LE(4)
    const data = pkt.subarray(8, 8 + size)
    switch (op) {
      case ESP_CMD_SYNC:
        this.enqueueResp(op)
        break
      case ESP_CMD_GET_SECURITY_INFO: {
        const body = Buffer.alloc(20)
        body.writeUInt32LE(this.securityFlags, 0)
        body.writeUInt32LE(this.chipId, 12)
        this.enqueueResp(op, body)
        break
      }
      case ESP_CMD_SPI_ATTACH:
      case ESP_CMD_SPI_SET_PARAMS:
      case ESP_CMD_CHANGE_BAUDRATE:
        this.enqueueResp(op)
        break
      case ESP_CMD_FLASH_END:
        // Real ESP32-S3 native ROM (--no-stub) rejects FLASH_END(1) with status=1, err=0x06.
        this.enqueueResp(op, Buffer.alloc(0), 1, 0x06)
        break
      case ESP_CMD_READ_FLASH_SLOW: {
        const offset = data.readUInt32LE(0)
        const len = data.readUInt32LE(4)
        this.enqueueResp(op, Buffer.from(this.flash.subarray(offset, offset + len)))
        break
      }
      case ESP_CMD_SPI_FLASH_MD5: {
        const offset = data.readUInt32LE(0)
        const len = data.readUInt32LE(4)
        const hex = createHash('md5').update(this.flash.subarray(offset, offset + len)).digest('hex')
        this.enqueueResp(op, Buffer.from(hex, 'ascii'))
        break
      }
      case ESP_CMD_FLASH_BEGIN: {
        this.flashBeginWordCounts.push(data.length / 4)
        const eraseSize = data.readUInt32LE(0)
        this.writeBlockSize = data.readUInt32LE(8)
        this.writeTargetOffset = data.readUInt32LE(12)
        const alignedErase = Math.ceil(eraseSize / 4096) * 4096
        this.flash.fill(0xff, this.writeTargetOffset, this.writeTargetOffset + alignedErase)
        this.enqueueResp(op)
        break
      }
      case ESP_CMD_FLASH_DATA: {
        const dataSize = data.readUInt32LE(0)
        const seq = data.readUInt32LE(4)
        const block = data.subarray(16, 16 + dataSize)
        if (espChecksum(block) !== checksum) {
          this.enqueueResp(op, Buffer.alloc(0), 1, 0x07)
          break
        }
        block.copy(this.flash, this.writeTargetOffset + seq * this.writeBlockSize)
        this.enqueueResp(op)
        break
      }
      default:
        this.enqueueResp(op, Buffer.alloc(0), 1, 0x05)
    }
  }

  async write(data: Uint8Array | string): Promise<void> {
    const buf = typeof data === 'string' ? Buffer.from(data, 'utf8') : data
    for (const byte of buf) {
      if (byte === 0xc0) {
        if (this.inSlip && this.slipBuf.length > 0) {
          this.handleSlipPacket(Buffer.from(this.slipBuf))
          this.slipBuf = []
          this.inSlip = false
        } else {
          this.inSlip = true
          this.slipBuf = []
          this.slipEsc = false
        }
        continue
      }
      if (!this.inSlip) continue
      if (this.slipEsc) {
        this.slipEsc = false
        this.slipBuf.push(byte === 0xdc ? 0xc0 : byte === 0xdd ? 0xdb : byte)
      } else if (byte === 0xdb) {
        this.slipEsc = true
      } else {
        this.slipBuf.push(byte)
      }
    }
  }

  async readChunk(): Promise<Buffer> {
    return this.rxQueue.shift() ?? Buffer.alloc(0)
  }

  async setControlLines(lines: { dtr?: boolean; rts?: boolean }): Promise<void> {
    this.controlOps.push(lines)
  }

  async updateBaudRate(baudRate: number): Promise<void> {
    this.baudRate = baudRate
  }

  async flush(): Promise<void> {
    this.rxQueue = []
  }

  async close(): Promise<void> {
    this.closed = true
  }
}

class MockUartTransport implements CaseSerialTransport {
  readonly path = '/dev/cu.usbserial-uart'
  baudRate = 115200
  closed = false
  readonly sentCommands: string[] = []
  private rxQueue: Buffer[] = []
  private lineBuf = ''

  constructor(private readonly onCommand: (cmd: string, push: (line: string) => void) => void) {}

  async write(data: Uint8Array | string): Promise<void> {
    this.lineBuf += typeof data === 'string' ? data : Buffer.from(data).toString('utf8')
    let idx: number
    while ((idx = this.lineBuf.indexOf('\n')) >= 0) {
      const line = this.lineBuf.slice(0, idx).replace(/\r$/, '')
      this.lineBuf = this.lineBuf.slice(idx + 1)
      if (!line) continue
      this.sentCommands.push(line)
      this.onCommand(line, resp => {
        this.rxQueue.push(Buffer.from(`${resp}\r\n`, 'utf8'))
      })
    }
  }

  async readChunk(): Promise<Buffer> {
    return this.rxQueue.shift() ?? Buffer.alloc(0)
  }

  async setControlLines(): Promise<void> {}
  async updateBaudRate(baudRate: number): Promise<void> {
    this.baudRate = baudRate
  }
  async flush(): Promise<void> {}
  async close(): Promise<void> {
    this.closed = true
  }
}

describe('ESP32-S3 ROM SLIP client & JW_Station UART client', () => {
  it('completes full ESP32-S3 ROM handshake, notifies before first control-line toggle, 5-word FLASH_BEGIN, and 32B ASCII MD5 verify', async () => {
    const transport = new MockRomTransport()
    const payload = Buffer.alloc(4096 + 137)
    for (let i = 0; i < payload.length; i++) payload[i] = (i * 31) & 0xff
    const rom = new Esp32S3RomClient(transport)

    let touchedBeforeAnyControlOp = false
    await rom.enterBootloaderAndSync(undefined, 6, () => {
      if (transport.controlOps.length === 0) touchedBeforeAnyControlOp = true
    })
    expect(touchedBeforeAnyControlOp).toBe(true)

    const sec = await rom.getSecurityInfo()
    expect(sec.chipId).toBe(ESP32S3_CHIP_ID)
    expect(sec.secureBoot).toBe(false)
    expect(sec.flashEncrypted).toBe(false)
    expect(sec.secureDownloadMode).toBe(false)

    await rom.spiAttach()
    await rom.spiSetParams(8 * 1024 * 1024)
    await rom.changeBaudRate(460800)
    expect(transport.baudRate).toBe(460800)

    await rom.flashRegion(0x210000, payload)
    // ESP32-S3 ROM FLASH_BEGIN requires 5 32-bit words (20 bytes)
    expect(transport.flashBeginWordCounts).toEqual([5])

    const readBack = await rom.readFlash(0x210000, payload.length)
    expect(readBack.equals(payload)).toBe(true)

    const chipMd5 = await rom.spiFlashMd5(0x210000, payload.length)
    const wantMd5 = createHash('md5').update(payload).digest('hex')
    expect(chipMd5).toBe(wantMd5)

    await rom.hardReset()
    expect(transport.controlOps.length).toBeGreaterThanOrEqual(4)

    // Round 4 #7: Aborted signal MUST reject synchronously BEFORE sending ESP_CMD_FLASH_BEGIN (zero flash erase!)
    const preAborted = new AbortController()
    preAborted.abort(new DOMException('cancelled', 'AbortError'))
    const beginCountBefore = transport.flashBeginWordCounts.length
    await expect(rom.flashRegion(0x210000, payload, { signal: preAborted.signal })).rejects.toThrow()
    expect(transport.flashBeginWordCounts.length).toBe(beginCountBefore)
  })

  it('parses legacy 46cfc30, modern scan-pending usb_observations, stale observed_age_s, and MP DEVICE_IDENTITY', async () => {
    const status = parseCaseStatusJson(
      'CASE: {"schema":1,"case_id":"case_e83dc1e3f37c","environment":"production","firmware":"46cfc30-wifi50-adc2-fatmount1","firmware_elf_sha256":"' +
        'ab'.repeat(32) +
        '","boot_id":"boot_1","usb_snapshot_valid":true,"recorders":[{"serial":"94FD7F7E57BACD2A","usb_live":true,"firmware_version":"2.1.0","recovery_mode":false},{"serial":"A779928BB227FDCC","usb_live":true,"recovery_mode":true},{"serial":"1122334455667788","usb_live":false,"observed_age_s":60}]}',
    )
    expect(status.caseId).toBe('case_e83dc1e3f37c')
    expect(status.otaState).toBe('unknown')
    expect(status.fwUartFrame).toBe(false)
    expect(status.usbSnapshotValid).toBe(true)
    expect(status.usbScanPending).toBe(false)
    expect(status.recorders).toHaveLength(3)
    expect(status.recorders[0]!.fresh).toBe(true)
    expect(status.recorders[1]!.recoveryMode).toBe(true)
    expect(status.recorders[2]!.fresh).toBe(false)

    // Partial USB scan: recorders=[] while usb_observations has partial entries
    const pendingScan = parseCaseStatusJson(
      'CASE: {"schema":1,"case_id":"case_e83dc1e3f37c","environment":"production","usb_snapshot_valid":false,"usb_scan_pending":true,"recorders":[],"usb_observations":[{"serial":"94FD7F7E57BACD2A","usb_live":true,"observed_age_s":0}]}',
    )
    expect(pendingScan.usbSnapshotValid).toBe(false)
    expect(pendingScan.usbScanPending).toBe(true)
    expect(pendingScan.recorders).toHaveLength(1)

    const uartTransport = new MockUartTransport((cmd, push) => {
      if (cmd === 'STATUS') {
        push('I (1234) main: noisy log line')
        push(
          'CASE: {"schema":1,"case_id":"case_e83dc1e3f37c","environment":"production","firmware":"1.4.2","firmware_elf_sha256":"' +
            'cd'.repeat(32) +
            '","ota_state":"valid","fw_uart_frame":true,"boot_id":"boot_2","recorders":[]}',
        )
      } else if (cmd.startsWith('CASE_PROOF ')) {
        push('I (1235) auth: computing proof')
        push(
          'CASE_PROOF: {"environment":"production","device_id":"case_e83dc1e3f37c","proof_version":3,"proof_ts":1700000000000,"proof_nonce":"abcd1234","credential_version":2,"proof_sign":"' +
            'ef'.repeat(32) +
            '"}',
        )
      } else if (cmd === 'DEVICE_IDENTITY') {
        push(
          'DEVICE_IDENTITY: {"schema":1,"device_type":"case","device_id":"case_e83dc1e3f37c","test":0,"production":1,"production_version":2,"boot_id":"mp_boot_1","mp_seq":0,"firmware":"1.3.3+mp1.g1234567","protection":"mp_locked","sd_ready":true,"sd_cid":"00"}',
        )
      }
    })
    const client = new CaseUartClient(uartTransport)
    const parsed = await client.queryStatus()
    expect(parsed.otaState).toBe('valid')
    expect(parsed.fwUartFrame).toBe(true)
    expect(parsed.otaBusy).toBe(false)
    expect(parsed.bindingRev).toBeNull()

    const busyOta = parseCaseStatusJson(
      'CASE: {"schema":1,"case_id":"case_e83dc1e3f37c","environment":"production","binding_rev":19,"ota":{"target":"recorder","transport":"ble","phase":"flashing","pct":50},"recorders":[]}',
    )
    expect(busyOta.otaBusy).toBe(true)
    expect(busyOta.otaPhase).toBe('flashing')
    expect(busyOta.otaTransport).toBe('ble')
    expect(busyOta.bindingRev).toBe(19)

    const idleOta = parseCaseStatusJson(
      'CASE: {"schema":1,"case_id":"case_e83dc1e3f37c","environment":"production","binding_rev":0,"ota":{"phase":"done"},"recorders":[]}',
    )
    expect(idleOta.otaBusy).toBe(false)
    expect(idleOta.bindingRev).toBeNull()

    // Round 3 #1 & #5: legacy 46cfc30 STATUS preamble OTA/RECOTA lines, BINDREV, FWOTA, and Hub empty-serial live recorder
    const legacyBusyLines = [
      ['OTA : downloading (wifi)'],
      ['OTA : BLE ingest, 4096 bytes left'],
      ['OTA : rebooting'],
      ['RECOTA: pushing'],
      ['RECOTA: downloading (ble)'],
      ['RECOTA: diagnostic running'],
      ['FWOTA: busy'],
    ]
    for (const pre of legacyBusyLines) {
      const st = parseCaseStatusJson(
        'CASE: {"schema":1,"case_id":"case_e83dc1e3f37c","environment":"production","recorders":[]}',
        pre,
      )
      expect(st.otaBusy).toBe(true)
    }
    const stagedNotBusy = parseCaseStatusJson(
      'CASE: {"schema":1,"case_id":"case_e83dc1e3f37c","environment":"production","recorders":[]}',
      ['RECOTA: staged 65536 bytes, crc=12345678', 'BINDREV: 42'],
    )
    expect(stagedNotBusy.otaBusy).toBe(false)
    expect(stagedNotBusy.bindingRev).toBe(42)

    const hubEmptyLive = parseCaseStatusJson(
      'CASE: {"schema":1,"case_id":"case_e83dc1e3f37c","environment":"production","usb_snapshot_valid":true,"recorders":[{"serial":"","usb_live":true,"observed_age_s":0}]}',
    )
    expect(hubEmptyLive.hasUnidentifiedFreshRecorder).toBe(true)
    expect(hubEmptyLive.usbScanPending).toBe(true)
    expect(hubEmptyLive.recorders).toHaveLength(0)

    // Real queryStatus collects preamble lines emitted before CASE: JSON
    const legacyPreambleTransport = new MockUartTransport((cmd, push) => {
      if (cmd === 'STATUS') {
        push(' OTA : downloading (wifi)')
        push(' RECOTA: no image staged')
        push(' BINDREV: 27')
        push('CASE: {"schema":1,"case_id":"case_e83dc1e3f37c","environment":"production","recorders":[]}')
      }
    })
    const legacyClient = new CaseUartClient(legacyPreambleTransport)
    const legacyParsed = await legacyClient.queryStatus()
    expect(legacyParsed.otaBusy).toBe(true)
    expect(legacyParsed.otaTransport).toBe('wifi')
    expect(legacyParsed.bindingRev).toBe(27)

    const proof = await client.requestCaseProof('production', 11, 1700000000000)
    expect(proof.device_id).toBe('case_e83dc1e3f37c')
    expect(proof.proof_version).toBe(3)
    expect(proof.credential_version).toBe(2)

    const identity = await client.queryDeviceIdentity()
    expect(identity?.isMassProduction).toBe(true)
    expect(identity?.deviceId).toBe('case_e83dc1e3f37c')
    expect(identity?.protection).toBe('mp_locked')
  })

  it('strictly verifies quiesceForMaintenance and restores sync/upload flags on timeout instead of silently proceeding', async () => {
    const stubbornTransport = new MockUartTransport((cmd, push) => {
      if (cmd === 'STATUS') {
        push(
          'CASE: {"schema":1,"case_id":"case_e83dc1e3f37c","environment":"production","sync_auto":false,"sync_running":true,"upload_running":false,"upload_paused":true,"recorders":[]}',
        )
      } else {
        push('OK')
      }
    })
    const client = new CaseUartClient(stubbornTransport)
    const initial = parseCaseStatusJson(
      'CASE: {"schema":1,"case_id":"case_e83dc1e3f37c","environment":"production","sync_auto":true,"sync_running":true,"upload_running":false,"upload_paused":false,"recorders":[]}',
    )
    await expect(client.quiesceForMaintenance(initial, undefined, 80, 20)).rejects.toThrow(/未能及时停止/)
    expect(stubbornTransport.sentCommands).toContain('SYNCAUTO off')
    expect(stubbornTransport.sentCommands).toContain('UPLOADPAUSE')
    // Must restore modified settings on failure!
    expect(stubbornTransport.sentCommands).toContain('SYNCAUTO on')
    expect(stubbornTransport.sentCommands).toContain('UPLOADRESUME')

    // Must immediately refuse without mutating sync/upload flags when active BLE/Wi-Fi OTA is in progress!
    const busyTransport = new MockUartTransport((_cmd, push) => push('OK'))
    const busyClient = new CaseUartClient(busyTransport)
    const busyInitial = parseCaseStatusJson(
      'CASE: {"schema":1,"case_id":"case_e83dc1e3f37c","environment":"production","ota":{"transport":"wifi","phase":"downloading"},"recorders":[]}',
    )
    await expect(busyClient.quiesceForMaintenance(busyInitial)).rejects.toThrow(/手机 App 或 Wi-Fi/)
    expect(busyTransport.sentCommands).toHaveLength(0)
  })

  it('streams firmware via FW_UART_FRAME with CRC-16, recovers from FW_BLE_NAK selective retransmit, and commits with explicit normal mode', async () => {
    const firmware = Buffer.alloc(6000)
    for (let i = 0; i < firmware.length; i++) firmware[i] = (i * 17 + 3) & 0xff
    const sha256 = createHash('sha256').update(firmware).digest('hex')

    const cmdLine = buildFwUartFrameCommand(0, 0, 1, firmware.subarray(0, 16))
    expect(cmdLine.startsWith('FW_UART_FRAME ')).toBe(true)
    const rawFrame = Buffer.from(cmdLine.slice('FW_UART_FRAME '.length), 'base64')
    expect(rawFrame[0]).toBe(0xf0)
    expect(rawFrame[1]).toBe(0x5a)
    expect(rawFrame.readUInt16LE(10)).toBe(fwBleCrc16(rawFrame.subarray(0, 10), rawFrame.subarray(12)))

    const assembled = Buffer.alloc(firmware.length, 0)
    const blockMask = new Map<number, number>()
    let injectedNak = false
    const stride = 480

    const transport = new MockUartTransport((cmd, push) => {
      if (cmd.startsWith('FW_BLE_BEGIN ')) {
        push(`FW_BLE_OK 0 4096 ${stride}`)
        return
      }
      if (cmd.startsWith('FW_UART_FRAME ')) {
        const frame = Buffer.from(cmd.slice('FW_UART_FRAME '.length), 'base64')
        const blockOff = frame.readUInt32LE(2)
        const subIdx = frame[6]!
        const subTotal = frame[7]!
        const len = frame.readUInt16LE(8)
        const crc = frame.readUInt16LE(10)
        expect(crc).toBe(fwBleCrc16(frame.subarray(0, 10), frame.subarray(12)))
        const payload = frame.subarray(12, 12 + len)
        payload.copy(assembled, blockOff + subIdx * stride)

        const curMask = (blockMask.get(blockOff) ?? 0) | (1 << subIdx)
        blockMask.set(blockOff, curMask)
        const fullMask = ((1 << subTotal) - 1) >>> 0
        if (curMask === fullMask) {
          if (blockOff === 0 && !injectedNak) {
            // Drop sub-packet #2 and force selective NAK retransmit
            injectedNak = true
            blockMask.set(blockOff, curMask & ~(1 << 2))
            push(`FW_BLE_NAK 0 ${(1 << 2).toString(16).padStart(8, '0')}`)
          } else {
            const nextOff = Math.min(firmware.length, blockOff + 4096)
            push(`FW_BLE_ACK ${nextOff}`)
          }
        }
        return
      }
      if (cmd === 'FW_BLE_COMMIT normal') {
        push('FW_BLE_DONE')
        return
      }
      if (cmd.startsWith('FW_VERIFY ')) {
        const parts = cmd.split(' ')
        push(`FW_VERIFY ${parts[3]} OK`)
      }
    })

    const client = new CaseUartClient(transport)
    await client.streamFirmwareViaUartFrame({
      target: 'recorder',
      serial: '94FD7F7E57BACD2A',
      environment: 'production',
      bindingRev: 42,
      binary: firmware,
      sha256,
      commitMode: 'normal',
    })

    expect(injectedNak).toBe(true)
    expect(transport.sentCommands.some(c => c === `FW_BLE_BEGIN recorder 0 ${firmware.length} ${sha256} 94FD7F7E57BACD2A 200 production 42`)).toBe(true)
    expect(transport.sentCommands).toContain('FW_BLE_COMMIT normal')
    expect(assembled.equals(firmware)).toBe(true)

    await expect(client.verifyPendantInstalled('94FD7F7E57BACD2A', '99'.repeat(32))).resolves.toBeUndefined()

    // Round 3 #7: Losing UART response AFTER FW_BLE_COMMIT dispatch MUST throw CaseCommitOutcomeUnknownError!
    let beforeCommitCalled = false
    const dropCommitTransport = new MockUartTransport((cmd, push) => {
      if (cmd.startsWith('FW_BLE_BEGIN ')) push('FW_BLE_OK 0 4096 480')
      else if (cmd.startsWith('FW_UART_FRAME ')) {
        const frame = Buffer.from(cmd.slice('FW_UART_FRAME '.length), 'base64')
        if (frame[6] === frame[7]! - 1) push(`FW_BLE_ACK ${Math.min(firmware.length, frame.readUInt32LE(2) + 4096)}`)
      }
      // Deliberately drop response after FW_BLE_COMMIT by closing/failing readChunk
    })
    const origRead = dropCommitTransport.readChunk.bind(dropCommitTransport)
    dropCommitTransport.readChunk = async () => {
      if (dropCommitTransport.sentCommands.some(c => c.startsWith('FW_BLE_COMMIT'))) {
        throw new Error('USB_DISCONNECTED_AFTER_COMMIT')
      }
      return origRead()
    }
    const dropClient = new CaseUartClient(dropCommitTransport)
    await expect(
      dropClient.streamFirmwareViaUartFrame({
        target: 'recorder',
        serial: '94FD7F7E57BACD2A',
        environment: 'production',
        bindingRev: 42,
        binary: firmware,
        sha256,
        commitMode: 'normal',
        onBeforeCommit: () => {
          beforeCommitCalled = true
        },
      }),
    ).rejects.toBeInstanceOf(CaseCommitOutcomeUnknownError)
    expect(beforeCommitCalled).toBe(true)

    // Round 4 #7: Abort triggered DURING onBeforeCommit async disk write MUST stop synchronously
    // BEFORE writing FW_BLE_COMMIT and throw AbortError (NOT CaseCommitOutcomeUnknownError)!
    const abortCtrl = new AbortController()
    const abortCommitTransport = new MockUartTransport((cmd, push) => {
      if (cmd.startsWith('FW_BLE_BEGIN ')) push('FW_BLE_OK 0 4096 480')
      else if (cmd.startsWith('FW_UART_FRAME ')) {
        const frame = Buffer.from(cmd.slice('FW_UART_FRAME '.length), 'base64')
        if (frame[6] === frame[7]! - 1) push(`FW_BLE_ACK ${Math.min(firmware.length, frame.readUInt32LE(2) + 4096)}`)
      }
    })
    const abortClient = new CaseUartClient(abortCommitTransport)
    let caughtErr: unknown
    try {
      await abortClient.streamFirmwareViaUartFrame({
        target: 'recorder',
        serial: '94FD7F7E57BACD2A',
        environment: 'production',
        bindingRev: 42,
        binary: firmware,
        sha256,
        commitMode: 'normal',
        signal: abortCtrl.signal,
        onBeforeCommit: async () => {
          await new Promise(r => setTimeout(r, 5))
          abortCtrl.abort(new DOMException('account switched', 'AbortError'))
        },
      })
    } catch (e) {
      caughtErr = e
    }
    expect(caughtErr).not.toBeInstanceOf(CaseCommitOutcomeUnknownError)
    expect((caughtErr as Error)?.name).toBe('AbortError')
    expect(abortCommitTransport.sentCommands.some(c => c.startsWith('FW_BLE_COMMIT'))).toBe(false)
  })

  it('queryStatusSettled waits only for transient post-boot power sample and quiesceForMaintenance re-issues dropped commands', async () => {
    // 1. Transient early boot (uptime_ms=344 -> SD recovering -> SD mounted with capacity & wifi_configured=true) settles cleanly
    let poll = 0
    const bootTransport = new MockUartTransport((cmd, push) => {
      if (cmd !== 'STATUS') return
      poll++
      const sdReady = poll >= 3
      push(
        `CASE: ${JSON.stringify({
          case_id: 'case_e83dc1e2845c',
          environment: 'test',
          firmware: '46cfc30-wifi50-adc2-fatmount1',
          firmware_elf_sha256: '11'.repeat(32),
          boot_id: 'aaaa1111bbbb2222',
          uptime_ms: poll === 1 ? 344 : poll === 2 ? 1200 : 2800,
          external_power: poll >= 2,
          battery_mv: null,
          rail: poll >= 2 ? 'host' : 'off',
          wifi_configured: poll >= 2,
          wifi_connected: false,
          sd_mounted: sdReady,
          sd_state: sdReady ? 'ready' : poll === 2 ? 'recovering' : 'unmounted',
          sd_total_bytes: sdReady ? 15_670_000_000 : null,
          sd_free_bytes: sdReady ? 10_840_000_000 : null,
          usb_snapshot_valid: true,
          sync_auto: true,
          sync_running: false,
          upload_running: false,
          upload_paused: false,
          ownership_wiping: false,
          recorders: [],
        })}`,
      )
    })
    const bootClient = new CaseUartClient(bootTransport)
    const settled = await bootClient.queryStatusSettled(1000, undefined, 5)
    expect(poll).toBe(3)
    expect(settled.externalPower).toBe(true)
    expect(settled.sdMounted).toBe(true)
    expect(settled.sdTotalBytes).toBe(15_670_000_000)
    expect(settled.wifiConfigured).toBe(true)
    expect(settled.uptimeMs).toBe(2800)
    expect(settled.otaStateReported).toBe(false)

    // Real low-battery (rail=off) + truly missing SD (sd_state=no_card, battery_mv=3500) must NOT wait when wifi is configured
    let lowBattPolls = 0
    const lowBattTransport = new MockUartTransport((cmd, push) => {
      if (cmd !== 'STATUS') return
      lowBattPolls++
      push(
        `CASE: ${JSON.stringify({
          case_id: 'case_e83dc1e2845c',
          environment: 'test',
          firmware: '1.3.6+gf43f40b',
          firmware_elf_sha256: '22'.repeat(32),
          boot_id: 'cccc3333dddd4444',
          uptime_ms: 400,
          external_power: false,
          battery_mv: 3500,
          rail: 'off',
          wifi_configured: true,
          wifi_connected: false,
          sd_mounted: false,
          sd_state: 'no_card',
          usb_snapshot_valid: true,
          recorders: [],
        })}`,
      )
    })
    const lowBattStatus = await new CaseUartClient(lowBattTransport).queryStatusSettled(1000, undefined, 5)
    expect(lowBattPolls).toBe(1)
    expect(lowBattStatus.externalPower).toBe(false)
    expect(lowBattStatus.batteryMv).toBe(3500)
    expect(lowBattStatus.sdState).toBe('no_card')

    // 2. quiesceForMaintenance re-issues SYNCAUTO off & UPLOADPAUSE if first burst collided with boot SD mount
    let syncOffCount = 0
    let uploadPauseCount = 0
    let syncAuto = true
    let uploadPaused = false
    const quiesceTransport = new MockUartTransport((cmd, push) => {
      if (cmd === 'SYNCAUTO off') {
        syncOffCount++
        if (syncOffCount >= 2) {
          syncAuto = false
          push('sync auto-trigger OFF')
        }
      } else if (cmd === 'UPLOADPAUSE') {
        uploadPauseCount++
        if (uploadPauseCount >= 2) {
          uploadPaused = true
          push('[upload] paused')
        }
      } else if (cmd === 'STATUS') {
        push(
          `CASE: ${JSON.stringify({
            case_id: 'case_e83dc1e2845c',
            environment: 'test',
            firmware: '46cfc30-wifi50-adc2-fatmount1',
            firmware_elf_sha256: '11'.repeat(32),
            boot_id: 'aaaa1111bbbb2222',
            uptime_ms: 2600,
            external_power: true,
            sync_auto: syncAuto,
            sync_running: false,
            upload_running: false,
            upload_paused: uploadPaused,
            ownership_wiping: false,
            recorders: [],
          })}`,
        )
      }
    })
    const quiesceClient = new CaseUartClient(quiesceTransport)
    const initial = await quiesceClient.queryStatus(1000)
    const res = await quiesceClient.quiesceForMaintenance(initial, undefined, 1500, 15)
    expect(syncOffCount).toBeGreaterThanOrEqual(2)
    expect(uploadPauseCount).toBeGreaterThanOrEqual(2)
    expect(res.restoreSyncAuto).toBe(true)
    expect(res.restoreUploadResume).toBe(true)
    expect(res.confirmedStatus.syncAuto).toBe(false)
    expect(res.confirmedStatus.uploadPaused).toBe(true)
  })

  it('matches jotmo-device computeUSBPendantKey cross-repo golden vector (32-char hex with -ref domain)', () => {
    // Hardcoded cross-repo golden vector computed from jotmo-device/gin/compound/firmware_usb.go:
    // sha256("jotmo-usb-pendant-ref-v1\ncase_90da727096bc\na1b2c3d4e5f600112233445566778899\n7795917A60FC1699")[:16]
    const expected = 'e36dc57368e1391a75be646c6f7731d0'
    expect(computeUsbPlanPendantKey('case_90da727096bc', 'a1b2c3d4e5f600112233445566778899', '7795917A60FC1699')).toBe(expected)
    expect(computeUsbPlanPendantKey(' case_90da727096bc ', ' a1b2c3d4e5f600112233445566778899 ', ' 7795917a60fc1699 ')).toBe(expected)
    expect(expected).toHaveLength(32)
  })

  it('queryStatusSettled settles Mux cold boot past 3500ms, steady-state Mux switch, Hub cold boot, short-circuits cross-env, and skips wait on booted missing-SD', async () => {
    // 1. CHARGE_V1_3 Mux cold boot: usb_snapshot_valid stays false at uptime_ms=3541 and resolves at 4621ms with parked bay 1 pendant
    let muxColdPolls = 0
    const muxColdUptimes = [514, 1551, 2451, 3541, 4621]
    const muxColdTransport = new MockUartTransport((cmd, push) => {
      if (cmd !== 'STATUS') return
      const idx = Math.min(muxColdPolls++, muxColdUptimes.length - 1)
      const done = idx >= 4
      push(
        `CASE: ${JSON.stringify({
          case_id: 'case_90da727096bc',
          environment: 'test',
          firmware: '1.3.0+gcc60556',
          uptime_ms: muxColdUptimes[idx],
          external_power: true,
          battery_pct: 92,
          battery_mv: 4098,
          rail: 'host',
          wifi_configured: true,
          wifi_connected: false,
          sd_mounted: idx >= 1,
          sd_state: idx >= 1 ? 'ready' : 'recovering',
          sd_total_bytes: idx >= 3 ? 15_929_966_592 : null,
          sd_free_bytes: idx >= 3 ? 13_026_099_200 : null,
          usb_snapshot_valid: done,
          recorders: done
            ? [{ serial: '7795917A60FC1699', usb_live: false, observed_age_s: 2, bay: 1, firmware_version: '2.5.3' }]
            : [],
        })}`,
      )
    })
    const muxCold = await new CaseUartClient(muxColdTransport).queryStatusSettled(1000, undefined, 5, { expectedEnv: 'test' })
    expect(muxColdPolls).toBe(5)
    expect(muxCold.usbSnapshotValid).toBe(true)
    expect(muxCold.recorders).toHaveLength(1)
    expect(muxCold.recorders[0]!.serial).toBe('7795917A60FC1699')
    expect(muxCold.recorders[0]!.fresh).toBe(true)

    // 2. CHARGE_V1_3 steady-state Mux switch (uptime_ms=8936 >= 3500): retries transient usb_snapshot_valid=false
    let muxSwitchPolls = 0
    const muxSwitchTransport = new MockUartTransport((cmd, push) => {
      if (cmd !== 'STATUS') return
      muxSwitchPolls++
      const done = muxSwitchPolls >= 3
      push(
        `CASE: ${JSON.stringify({
          case_id: 'case_90da727096bc',
          environment: 'test',
          firmware: '1.3.0+gcc60556',
          uptime_ms: 8936 + muxSwitchPolls * 400,
          external_power: true,
          rail: 'host',
          wifi_configured: true,
          wifi_connected: false,
          sd_mounted: true,
          sd_state: 'ready',
          sd_total_bytes: 15_929_966_592,
          usb_snapshot_valid: done,
          recorders: done
            ? [{ serial: '7795917A60FC1699', usb_live: true, observed_age_s: 0, bay: 1, firmware_version: '2.5.3' }]
            : [],
        })}`,
      )
    })
    const muxSwitch = await new CaseUartClient(muxSwitchTransport).queryStatusSettled(1000, undefined, 5, { expectedEnv: 'test' })
    expect(muxSwitchPolls).toBe(3)
    expect(muxSwitch.usbSnapshotValid).toBe(true)
    expect(muxSwitch.recorders[0]?.serial).toBe('7795917A60FC1699')

    // 3. CHARGE_V0_2 Hub cold boot: reports usb_snapshot_valid=true at uptime_ms=477 before CH334 + pendant enumerate
    let hubColdPolls = 0
    const hubColdUptimes = [477, 1350, 2100]
    const hubColdTransport = new MockUartTransport((cmd, push) => {
      if (cmd !== 'STATUS') return
      const idx = Math.min(hubColdPolls++, hubColdUptimes.length - 1)
      push(
        `CASE: ${JSON.stringify({
          case_id: 'case_e83dc1e2845c',
          environment: 'test',
          firmware: '1.3.0+g152c591',
          uptime_ms: hubColdUptimes[idx],
          external_power: true,
          rail: 'host',
          wifi_configured: true,
          wifi_connected: false,
          sd_mounted: true,
          sd_state: 'ready',
          sd_total_bytes: 15_672_311_808,
          usb_snapshot_valid: true,
          recorders: idx >= 2
            ? [{ serial: '94FD7F7E57BACD2A', usb_live: true, observed_age_s: 0, firmware_version: '2.5.3' }]
            : [],
        })}`,
      )
    })
    const hubCold = await new CaseUartClient(hubColdTransport).queryStatusSettled(1000, undefined, 5, { expectedEnv: 'test' })
    expect(hubColdPolls).toBe(3)
    expect(hubCold.recorders[0]?.serial).toBe('94FD7F7E57BACD2A')

    // 4. Already-booted case with missing SD (sd_state=unmounted) MUST NOT waste settle budget
    let missingSdPolls = 0
    const missingSdTransport = new MockUartTransport((cmd, push) => {
      if (cmd !== 'STATUS') return
      missingSdPolls++
      push(
        `CASE: ${JSON.stringify({
          case_id: 'case_e83dc1e2845c',
          environment: 'test',
          firmware: '1.3.6',
          uptime_ms: 12_000,
          external_power: true,
          rail: 'host',
          wifi_configured: true,
          wifi_connected: true,
          sd_mounted: false,
          sd_state: 'unmounted',
          usb_snapshot_valid: true,
          recorders: [],
        })}`,
      )
    })
    const missingSd = await new CaseUartClient(missingSdTransport).queryStatusSettled(1000, undefined, 5, { expectedEnv: 'test' })
    expect(missingSdPolls).toBe(1)
    expect(missingSd.sdMounted).toBe(false)

    // 5. Cross-environment or null-environment short-circuits on frame #1 even while usb_snapshot_valid=false
    for (const badEnv of ['test', null] as const) {
      let envPolls = 0
      const envTransport = new MockUartTransport((cmd, push) => {
        if (cmd !== 'STATUS') return
        envPolls++
        push(
          `CASE: ${JSON.stringify({
            case_id: 'case_90da727096bc',
            environment: badEnv,
            firmware: '1.3.0+gcc60556',
            uptime_ms: 514,
            external_power: true,
            rail: 'host',
            sd_mounted: false,
            sd_state: 'recovering',
            usb_snapshot_valid: false,
            recorders: [],
          })}`,
        )
      })
      const resEnv = await new CaseUartClient(envTransport).queryStatusSettled(1000, undefined, 5, { expectedEnv: 'production' })
      expect(envPolls).toBe(1)
      expect(resEnv.environment).toBe(badEnv)
    }

    // 6. Follow-up transient STATUS read timeout falls back to last valid status instead of throwing
    let timeoutPolls = 0
    const timeoutTransport = new MockUartTransport((cmd, push) => {
      if (cmd !== 'STATUS') return
      timeoutPolls++
      if (timeoutPolls === 1) {
        push(
          `CASE: ${JSON.stringify({
            case_id: 'case_90da727096bc',
            environment: 'test',
            firmware: '1.3.0+gcc60556',
            uptime_ms: 5000,
            external_power: true,
            rail: 'host',
            usb_snapshot_valid: false,
            recorders: [],
          })}`,
        )
      }
      // Subsequent STATUS commands drop silently -> read timeout
    })
    const fallbackStatus = await new CaseUartClient(timeoutTransport).queryStatusSettled(120, undefined, 5, {
      expectedEnv: 'test',
      settleBudgetMs: 300,
    })
    expect(fallbackStatus.caseId).toBe('case_90da727096bc')
    expect(fallbackStatus.usbSnapshotValid).toBe(false)
  })
})
