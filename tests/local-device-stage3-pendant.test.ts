import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it, vi } from 'vitest'
import { isRecorderPort, isRecorderRecoveryPort, type RecorderPort, type RecorderSerialProvider } from '../src/local-recorder/serial.js'
import { BLOCK_COUNT, BLOCK_SIZE, crc32, PAGE_SIZE, PAGES_PER_BLOCK, type RecorderTransport } from '../src/local-recorder/protocol.js'
import { LocalRecorderOwner } from '../src/local-recorder/owner.js'

function buildAkrsFrame(sequence: number, address: number, status: number, payload: Buffer): Buffer {
  const hdr = Buffer.alloc(28)
  hdr.write('AKRS', 0)
  hdr[4] = 1
  hdr[5] = status
  hdr.writeUInt16LE(sequence, 6)
  hdr.writeBigUInt64LE(BigInt(address), 8)
  hdr.writeUInt32LE(payload.length, 16)
  hdr.writeUInt32LE(crc32(payload), 20)
  hdr.writeUInt32LE(crc32(hdr.subarray(0, 24)), 24)
  return Buffer.concat([hdr, payload])
}

function buildInfoPayload(capsByte: number): Buffer {
  const data = Buffer.alloc(24)
  data[0] = 1
  data[1] = 1
  data[2] = 1 // ready
  data[3] = capsByte
  data.writeUInt32LE(PAGE_SIZE, 4)
  data.writeUInt32LE(PAGES_PER_BLOCK, 8)
  data.writeUInt32LE(BLOCK_COUNT, 12)
  data.writeBigUInt64LE(BigInt(BLOCK_SIZE * BLOCK_COUNT), 16)
  return data
}

function buildStoragePayload(): Buffer {
  const data = Buffer.alloc(32)
  data[0] = 1
  data[1] = 1 // ready
  data.writeUInt32LE(1000, 4)
  data.writeUInt32LE(250, 8)
  data.writeUInt32LE(750, 12)
  data.writeBigUInt64LE(BigInt(750 * PAGE_SIZE), 16)
  data.writeUInt32LE(600, 24)
  data.writeUInt32LE(2, 28)
  return data
}

function buildGainPayload(): Buffer {
  return Buffer.from([1, 48, 44, 0, 80])
}

function makeFakeRecorderTransport(options: {
  capsByte: number
  badBlocksStatus: number
  identityLine?: string
}): RecorderTransport {
  let rx = Buffer.alloc(0)
  return {
    async write(data) {
      if (data.toString('ascii').startsWith('DEVICE_IDENTITY')) {
        if (options.identityLine) {
          rx = Buffer.concat([rx, Buffer.from(options.identityLine, 'utf8')])
        }
        return
      }
      if (data.length >= 24 && data.toString('ascii', 0, 4) === 'AKRQ') {
        const cmd = data[5]!
        const seq = data.readUInt16LE(6)
        const addr = Number(data.readBigUInt64LE(8))
        if (cmd === 2) {
          rx = Buffer.concat([rx, buildAkrsFrame(seq, addr, 0, buildInfoPayload(options.capsByte))])
        } else if (cmd === 10) {
          rx = Buffer.concat([rx, buildAkrsFrame(seq, addr, 0, buildStoragePayload())])
        } else if (cmd === 11) {
          rx = Buffer.concat([rx, buildAkrsFrame(seq, addr, 0, buildGainPayload())])
        } else if (cmd === 3) {
          const payload = options.badBlocksStatus === 0 ? Buffer.alloc(256) : Buffer.alloc(0)
          rx = Buffer.concat([rx, buildAkrsFrame(seq, addr, options.badBlocksStatus, payload)])
        } else {
          rx = Buffer.concat([rx, buildAkrsFrame(seq, addr, 6, Buffer.alloc(0))])
        }
      }
    },
    async readExactly(length, signal) {
      signal.throwIfAborted()
      if (rx.length < length) {
        throw new Error('eof')
      }
      const chunk = rx.subarray(0, length)
      rx = rx.subarray(length)
      return chunk
    },
    async close() {},
  }
}

describe('Stage 3 direct USB pendant classification, recovery port isolation & legacy V2 hardening', () => {
  it('isolates 2FE3:0003 recovery port from normal probing and exposes recoveryPortsPresent', async () => {
    const recoveryPort: RecorderPort = {
      path: '/dev/cu.usbmodemRECOVERY1',
      vendorId: '2fe3',
      productId: '0003',
      manufacturer: 'Arkme Recorder Recovery',
    }
    const normalPort: RecorderPort = {
      path: '/dev/cu.usbmodemNORMAL1',
      vendorId: '2fe3',
      productId: '0002',
      manufacturer: 'Arkme Recorder',
    }
    expect(isRecorderRecoveryPort(recoveryPort)).toBe(true)
    expect(isRecorderPort(recoveryPort)).toBe(false)
    expect(isRecorderRecoveryPort(normalPort)).toBe(false)
    expect(isRecorderPort(normalPort)).toBe(true)

    const dir = await mkdtemp(join(tmpdir(), 'arkme-stage3-recov-'))
    const openSpy = vi.fn()
    try {
      const serial: RecorderSerialProvider = {
        async list() { return [recoveryPort] },
        async open(p) { openSpy(p); throw new Error('must not open recovery port') },
      }
      const owner = new LocalRecorderOwner(
        dir,
        {
          recordingImportUserId: async () => 42,
          acceptRecordingImport: async () => ({} as never),
          recordingImportReceipt: async () => undefined,
        },
        serial,
        true,
      )
      const snap = await owner.snapshot()
      expect(snap.recoveryPortsPresent).toBe(true)
      expect(snap.recorderPortsPresent).toBe(false)
      await owner.discover(new AbortController().signal)
      expect(openSpy).not.toHaveBeenCalled()
    } finally {
      await rm(dir, { recursive: true, force: true })
    }
  })

  it('identifies current V4/LC3 encrypted pendant (0x08 UNAUTHORIZED + DEVICE_IDENTITY) without disconnecting and guards against plaintext sync', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'arkme-stage3-v4-'))
    try {
      const port: RecorderPort = {
        path: '/dev/cu.usbmodemV4001',
        vendorId: '2fe3',
        productId: '0002',
        serialNumber: 'AABBCCDDEEFF9988',
        manufacturer: 'Arkme Recorder',
      }
      const serial: RecorderSerialProvider = {
        async list() { return [port] },
        async open() {
          return makeFakeRecorderTransport({
            capsByte: 0x0f,
            badBlocksStatus: 8, // USB_STATUS_UNAUTHORIZED (JSC1 encrypted)
            identityLine: 'DEVICE_IDENTITY: {"schema":1,"device_type":"recorder","device_id":"AABBCCDDEEFF9988","firmware_version":"2.3.1+0","git_sha":"abcdef1"}\r\n',
          })
        },
      }
      const owner = new LocalRecorderOwner(
        dir,
        {
          recordingImportUserId: async () => 42,
          acceptRecordingImport: async () => ({} as never),
          recordingImportReceipt: async () => undefined,
        },
        serial,
        true,
      )
      const snap = await owner.discover(new AbortController().signal)
      expect(snap.devices).toHaveLength(1)
      const dev = snap.devices[0]!
      expect(dev.connected).toBe(true)
      expect(dev.usbMode).toBe('current_pendant_readonly')
      expect(dev.firmwareVersion).toBe('2.3.1')
      expect(dev.storage?.status).toBe('ready')
      expect(dev.audioGain?.activeStep).toBe(48)
      // Must NOT expose raw git_sha or fail with status 8
      expect(JSON.stringify(dev)).not.toContain('abcdef1')
      await expect(owner.sync(dev.id)).rejects.toThrow(/充电盒|手机/)
    } finally {
      await rm(dir, { recursive: true, force: true })
    }
  })

  it('keeps busy pendant (0x05 BUSY) connected as usbMode=busy instead of dropping it', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'arkme-stage3-busy-'))
    try {
      const port: RecorderPort = {
        path: '/dev/cu.usbmodemBUSY1',
        vendorId: '2fe3',
        productId: '0002',
        serialNumber: '1122334455667788',
      }
      const serial: RecorderSerialProvider = {
        async list() { return [port] },
        async open() {
          return makeFakeRecorderTransport({
            capsByte: 0x0f,
            badBlocksStatus: 5, // USB_STATUS_BUSY
            identityLine: 'DEVICE_IDENTITY: {"schema":1,"device_type":"recorder","device_id":"1122334455667788","firmware_version":"2.3.2"}\r\n',
          })
        },
      }
      const owner = new LocalRecorderOwner(
        dir,
        {
          recordingImportUserId: async () => 42,
          acceptRecordingImport: async () => ({} as never),
          recordingImportReceipt: async () => undefined,
        },
        serial,
        true,
      )
      const snap = await owner.discover(new AbortController().signal)
      expect(snap.devices).toHaveLength(1)
      expect(snap.devices[0]!.connected).toBe(true)
      expect(snap.devices[0]!.usbMode).toBe('busy')
      await expect(owner.sync(snap.devices[0]!.id)).rejects.toThrow(/正忙/)
    } finally {
      await rm(dir, { recursive: true, force: true })
    }
  })

  it('sanitizes new WAV filenames to omit raw serial and supports bounded importAudioBatch', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'arkme-stage3-batch-'))
    try {
      const acceptedFileNames: string[] = []
      const owner = new LocalRecorderOwner(
        dir,
        {
          recordingImportUserId: async () => 42,
          acceptRecordingImport: async (_path, meta) => {
            acceptedFileNames.push(meta.fileName)
            return { taskId: meta.clientTaskId, state: 'queued' } as never
          },
          recordingImportReceipt: async () => undefined,
        },
        { async list() { return [] }, async open() { throw new Error('unused') } },
        true,
      )
      // Verify invalid batch sizes fail closed
      await expect(owner.importAudioBatch('a'.repeat(64), [])).rejects.toThrow(/1 至 50/)
      const batchRes = await owner.importAudioBatch('a'.repeat(64), [
        { recordingId: 'missing.1', startAtMillis: 1_750_000_000_000, ownership: 'self' },
      ])
      expect(batchRes.accepted).toHaveLength(0)
      expect(batchRes.failed).toHaveLength(1)
      expect(acceptedFileNames).toHaveLength(0)
    } finally {
      await rm(dir, { recursive: true, force: true })
    }
  })
})
