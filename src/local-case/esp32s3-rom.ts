import { setTimeout as delay } from 'node:timers/promises'
import type { CaseSerialTransport } from './serial.js'

const SLIP_END = 0xc0
const SLIP_ESC = 0xdb
const SLIP_ESC_END = 0xdc
const SLIP_ESC_ESC = 0xdd

export const ESP_CMD_FLASH_BEGIN = 0x02
export const ESP_CMD_FLASH_DATA = 0x03
export const ESP_CMD_FLASH_END = 0x04
export const ESP_CMD_SYNC = 0x08
export const ESP_CMD_SPI_SET_PARAMS = 0x0b
export const ESP_CMD_SPI_ATTACH = 0x0d
export const ESP_CMD_READ_FLASH_SLOW = 0x0e
export const ESP_CMD_CHANGE_BAUDRATE = 0x0f
export const ESP_CMD_SPI_FLASH_MD5 = 0x13
export const ESP_CMD_GET_SECURITY_INFO = 0x14

export const ESP32S3_CHIP_ID = 9
const ESP_ROM_FLASH_WRITE_SIZE = 0x400 // 1024 B per ESP_FLASH_DATA packet
const ESP_ROM_FLASH_SECTOR_SIZE = 0x1000 // 4096 B erase granularity
const ESP_ROM_READ_CHUNK_MAX = 0x40 // 64 B per ESP_READ_FLASH_SLOW packet

export interface Esp32S3SecurityInfo {
  chip: 'esp32s3'
  chipId: number
  flags: number
  flashCryptCnt: number
  secureBoot: boolean
  flashEncrypted: boolean
  secureDownloadMode: boolean
  apiVersion: number
}

export function slipEncode(payload: Uint8Array): Buffer {
  const out: number[] = [SLIP_END]
  for (let i = 0; i < payload.length; i++) {
    const b = payload[i]!
    if (b === SLIP_END) {
      out.push(SLIP_ESC, SLIP_ESC_END)
    } else if (b === SLIP_ESC) {
      out.push(SLIP_ESC, SLIP_ESC_ESC)
    } else {
      out.push(b)
    }
  }
  out.push(SLIP_END)
  return Buffer.from(out)
}

export function espChecksum(data: Uint8Array): number {
  let chk = 0xef
  for (let i = 0; i < data.length; i++) {
    chk ^= data[i]!
  }
  return chk >>> 0
}

export function buildEspCommandPacket(op: number, data: Buffer, checksum = 0): Buffer {
  const pkt = Buffer.alloc(8 + data.length)
  pkt[0] = 0x00 // direction: request
  pkt[1] = op & 0xff
  pkt.writeUInt16LE(data.length, 2)
  pkt.writeUInt32LE(checksum >>> 0, 4)
  data.copy(pkt, 8)
  return slipEncode(pkt)
}

function popcount8(value: number): number {
  let v = value & 0xff
  let count = 0
  while (v) {
    count += v & 1
    v >>>= 1
  }
  return count
}

export function parseEspSecurityInfoPayload(body: Buffer): Esp32S3SecurityInfo {
  if (body.length < 20) {
    throw new Error(`GET_SECURITY_INFO 返回长度不足 (${body.length} B)`)
  }
  const flags = body.readUInt32LE(0)
  const flashCryptCnt = body[4]!
  // bytes [5..11] are 7 key_purposes
  const chipId = body.readUInt32LE(12)
  const apiVersion = body.readUInt32LE(16)
  if (chipId !== ESP32S3_CHIP_ID) {
    throw new Error(`目标芯片不是 ESP32-S3 (chip_id=${chipId})`)
  }
  const secureBoot = (flags & 0x01) !== 0
  const secureDownloadMode = (flags & 0x04) !== 0
  const flashEncrypted = (popcount8(flashCryptCnt) & 1) === 1
  return {
    chip: 'esp32s3',
    chipId,
    flags,
    flashCryptCnt,
    secureBoot,
    flashEncrypted,
    secureDownloadMode,
    apiVersion,
  }
}

export class Esp32S3RomClient {
  private slipBuf: number[] = []
  private inFrame = false
  private escaped = false
  private pendingFrames: Buffer[] = []

  constructor(private readonly transport: CaseSerialTransport) {}

  private resetSlipParser(): void {
    this.slipBuf = []
    this.inFrame = false
    this.escaped = false
    this.pendingFrames = []
  }

  private feedBytes(chunk: Buffer): void {
    for (let i = 0; i < chunk.length; i++) {
      const b = chunk[i]!
      if (b === SLIP_END) {
        if (this.inFrame && this.slipBuf.length > 0) {
          this.pendingFrames.push(Buffer.from(this.slipBuf))
          this.slipBuf = []
        }
        this.inFrame = true
        this.escaped = false
        continue
      }
      if (!this.inFrame) continue
      if (this.escaped) {
        this.escaped = false
        if (b === SLIP_ESC_END) this.slipBuf.push(SLIP_END)
        else if (b === SLIP_ESC_ESC) this.slipBuf.push(SLIP_ESC)
        else {
          // Malformed escape sequence: drop frame cleanly.
          this.slipBuf = []
          this.inFrame = false
        }
        continue
      }
      if (b === SLIP_ESC) {
        this.escaped = true
        continue
      }
      if (this.slipBuf.length < 65536) {
        this.slipBuf.push(b)
      }
    }
  }

  private async readSlipFrame(timeoutMs: number, signal?: AbortSignal): Promise<Buffer> {
    const deadline = Date.now() + timeoutMs
    while (true) {
      if (this.pendingFrames.length > 0) {
        return this.pendingFrames.shift()!
      }
      const remaining = deadline - Date.now()
      if (remaining <= 0) {
        throw new Error('ESP32-S3 ROM 响应超时')
      }
      const chunk = await this.transport.readChunk(remaining, signal)
      if (chunk.length > 0) {
        this.feedBytes(chunk)
      }
    }
  }

  private async command(
    op: number,
    data: Buffer,
    options: { checksum?: number; timeoutMs?: number; signal?: AbortSignal | undefined } = {},
  ): Promise<{ value: number; body: Buffer }> {
    options.signal?.throwIfAborted()
    const timeoutMs = options.timeoutMs ?? 3000
    await this.transport.write(buildEspCommandPacket(op, data, options.checksum ?? 0))
    const deadline = Date.now() + timeoutMs
    while (true) {
      const remaining = deadline - Date.now()
      if (remaining <= 0) {
        throw new Error(`ESP32-S3 ROM 命令 0x${op.toString(16)} 超时`)
      }
      const frame = await this.readSlipFrame(remaining, options.signal)
      if (frame.length < 8) continue
      const dir = frame[0]!
      const respOp = frame[1]!
      if (dir !== 0x01 || respOp !== op) continue
      const bodyLen = frame.readUInt16LE(2)
      const value = frame.readUInt32LE(4)
      if (frame.length < 8 + bodyLen) {
        throw new Error(`ESP32-S3 ROM 命令 0x${op.toString(16)} 帧长度截断`)
      }
      const payload = frame.subarray(8, 8 + bodyLen)
      // ESP32-S3 ROM appends 4 status bytes: [status, err, 0, 0] (stub appends 2).
      const statusLen = payload.length >= 4 ? 4 : payload.length >= 2 ? 2 : 0
      if (statusLen === 0) {
        throw new Error(`ESP32-S3 ROM 命令 0x${op.toString(16)} 缺少状态字节`)
      }
      const statusStart = payload.length - statusLen
      const status = payload[statusStart]!
      const errCode = payload[statusStart + 1]!
      if (status !== 0) {
        throw new Error(`ESP32-S3 ROM 命令 0x${op.toString(16)} 失败 (status=${status}, err=0x${errCode.toString(16)})`)
      }
      return { value, body: payload.subarray(0, statusStart) }
    }
  }

  /**
   * Classic ESP32-S3 auto-reset circuit (CP210x DTR/RTS cross-coupled to EN/GPIO0)
   * followed by ROM SYNC handshake.
   * Calls `onResetLineTouched` immediately BEFORE toggling EN/GPIO0 so the caller
   * always takes hardReset recovery responsibility even if sync fails or is aborted.
   */
  async enterBootloaderAndSync(
    signal?: AbortSignal,
    attempts = 6,
    onResetLineTouched?: () => void,
  ): Promise<void> {
    const syncPayload = Buffer.alloc(36, 0x55)
    syncPayload[0] = 0x07
    syncPayload[1] = 0x07
    syncPayload[2] = 0x12
    syncPayload[3] = 0x20

    let lastError: unknown
    for (let attempt = 0; attempt < attempts; attempt++) {
      signal?.throwIfAborted()
      try {
        // Classic Espressif DTR/RTS sequence: pull EN low, then release EN while holding GPIO0 low.
        onResetLineTouched?.()
        await this.transport.setControlLines({ dtr: false, rts: true })
        await delay(100, undefined, { signal })
        await this.transport.setControlLines({ dtr: true, rts: false })
        await delay(50, undefined, { signal })
        await this.transport.setControlLines({ dtr: false, rts: false })
        await delay(50, undefined, { signal })
        await this.transport.flush()
        this.resetSlipParser()

        for (let syncTry = 0; syncTry < 5; syncTry++) {
          signal?.throwIfAborted()
          try {
            await this.command(ESP_CMD_SYNC, syncPayload, { timeoutMs: 400, signal })
            // Drain up to 7 trailing SYNC responses emitted by ESP ROM.
            for (let drain = 0; drain < 7; drain++) {
              try {
                await this.readSlipFrame(60, signal)
              } catch {
                break
              }
            }
            this.resetSlipParser()
            return
          } catch (err) {
            if (signal?.aborted) throw err
            lastError = err
          }
        }
      } catch (err) {
        if (signal?.aborted) throw err
        lastError = err
      }
    }
    throw new Error(
      `未能进入充电盒引导下载模式，请确认使用支持数据传输的 USB 线直连电脑 (${lastError instanceof Error ? lastError.message : 'sync failed'})`,
    )
  }

  async getSecurityInfo(signal?: AbortSignal): Promise<Esp32S3SecurityInfo> {
    const { body } = await this.command(ESP_CMD_GET_SECURITY_INFO, Buffer.alloc(0), { timeoutMs: 2000, signal })
    return parseEspSecurityInfoPayload(body)
  }

  async spiAttach(signal?: AbortSignal): Promise<void> {
    // ESP32-S3 ROM expects 8 zero bytes (hspi_arg=0 + 4 legacy/reserved zero bytes).
    await this.command(ESP_CMD_SPI_ATTACH, Buffer.alloc(8, 0), { timeoutMs: 3000, signal })
  }

  async spiSetParams(totalSizeBytes: number, signal?: AbortSignal): Promise<void> {
    const params = Buffer.alloc(24)
    params.writeUInt32LE(0, 0) // flash id = 0
    params.writeUInt32LE(totalSizeBytes >>> 0, 4)
    params.writeUInt32LE(64 * 1024, 8) // block size = 64 KiB
    params.writeUInt32LE(ESP_ROM_FLASH_SECTOR_SIZE, 12) // sector size = 4 KiB
    params.writeUInt32LE(256, 16) // page size = 256 B
    params.writeUInt32LE(0xffff, 20) // status mask
    await this.command(ESP_CMD_SPI_SET_PARAMS, params, { timeoutMs: 3000, signal })
  }

  async changeBaudRate(newBaudRate: number, signal?: AbortSignal): Promise<void> {
    const params = Buffer.alloc(8)
    params.writeUInt32LE(newBaudRate >>> 0, 0)
    params.writeUInt32LE(0, 4) // 0 for ROM loader
    await this.command(ESP_CMD_CHANGE_BAUDRATE, params, { timeoutMs: 2000, signal })
    await this.transport.updateBaudRate(newBaudRate)
    await delay(50, undefined, { signal })
    await this.transport.flush()
    this.resetSlipParser()
  }

  async readFlash(offset: number, length: number, signal?: AbortSignal): Promise<Buffer> {
    const out = Buffer.alloc(length)
    let pos = 0
    while (pos < length) {
      signal?.throwIfAborted()
      const chunkLen = Math.min(ESP_ROM_READ_CHUNK_MAX, length - pos)
      const params = Buffer.alloc(8)
      params.writeUInt32LE((offset + pos) >>> 0, 0)
      params.writeUInt32LE(chunkLen >>> 0, 4)
      const { body } = await this.command(ESP_CMD_READ_FLASH_SLOW, params, { timeoutMs: 3000, signal })
      if (body.length < chunkLen) {
        throw new Error(`读取 Flash 长度不足 (offset=0x${(offset + pos).toString(16)}, got=${body.length}, want=${chunkLen})`)
      }
      body.copy(out, pos, 0, chunkLen)
      pos += chunkLen
    }
    return out
  }

  async spiFlashMd5(offset: number, size: number, signal?: AbortSignal): Promise<string> {
    const params = Buffer.alloc(16)
    params.writeUInt32LE(offset >>> 0, 0)
    params.writeUInt32LE(size >>> 0, 4)
    params.writeUInt32LE(0, 8)
    params.writeUInt32LE(0, 12)
    // Large flash regions (e.g. 1.7 MiB) take a couple seconds to hash in ROM.
    const timeoutMs = Math.max(5000, Math.ceil(size / (256 * 1024)) * 2500)
    const { body } = await this.command(ESP_CMD_SPI_FLASH_MD5, params, { timeoutMs, signal })
    if (body.length === 32) {
      const hex = body.toString('ascii').toLowerCase()
      if (!/^[0-9a-f]{32}$/.test(hex)) {
        throw new Error('SPI_FLASH_MD5 返回非合法十六进制摘要')
      }
      return hex
    }
    if (body.length === 16) {
      return body.toString('hex')
    }
    throw new Error(`SPI_FLASH_MD5 返回长度异常 (${body.length} B)`)
  }

  async flashRegion(
    offset: number,
    data: Buffer,
    options: { signal?: AbortSignal; onProgress?: (written: number, total: number) => void } = {},
  ): Promise<void> {
    options.signal?.throwIfAborted()
    if ((offset % ESP_ROM_FLASH_SECTOR_SIZE) !== 0) {
      throw new Error(`Flash 写入地址未按 4 KiB 对齐: 0x${offset.toString(16)}`)
    }
    const eraseSize = Math.ceil(data.length / ESP_ROM_FLASH_SECTOR_SIZE) * ESP_ROM_FLASH_SECTOR_SIZE
    const numBlocks = Math.ceil(data.length / ESP_ROM_FLASH_WRITE_SIZE)

    // ESP32-S3 ROM (SUPPORTS_ENCRYPTED_FLASH) expects 5 uint32 words; 5th word = 0 (unencrypted).
    const beginParams = Buffer.alloc(20)
    beginParams.writeUInt32LE(eraseSize >>> 0, 0)
    beginParams.writeUInt32LE(numBlocks >>> 0, 4)
    beginParams.writeUInt32LE(ESP_ROM_FLASH_WRITE_SIZE, 8)
    beginParams.writeUInt32LE(offset >>> 0, 12)
    beginParams.writeUInt32LE(0, 16)

    // Erase time scales with region size (~15-30s worst-case for 2 MiB on slower SPI flash).
    const eraseTimeoutMs = Math.max(10_000, Math.ceil(eraseSize / (64 * 1024)) * 1200)
    await this.command(ESP_CMD_FLASH_BEGIN, beginParams, { timeoutMs: eraseTimeoutMs, signal: options.signal })

    for (let seq = 0; seq < numBlocks; seq++) {
      options.signal?.throwIfAborted()
      const start = seq * ESP_ROM_FLASH_WRITE_SIZE
      const end = Math.min(data.length, start + ESP_ROM_FLASH_WRITE_SIZE)
      const block = Buffer.alloc(ESP_ROM_FLASH_WRITE_SIZE, 0xff)
      data.copy(block, 0, start, end)

      const pktData = Buffer.alloc(16 + ESP_ROM_FLASH_WRITE_SIZE)
      pktData.writeUInt32LE(ESP_ROM_FLASH_WRITE_SIZE, 0)
      pktData.writeUInt32LE(seq >>> 0, 4)
      pktData.writeUInt32LE(0, 8)
      pktData.writeUInt32LE(0, 12)
      block.copy(pktData, 16)

      await this.command(ESP_CMD_FLASH_DATA, pktData, {
        checksum: espChecksum(block),
        timeoutMs: 5000,
        signal: options.signal,
      })
      options.onProgress?.(end, data.length)
    }

    // Do NOT send ESP_CMD_FLASH_END to the native ESP32-S3 ROM loader (matching esptool --no-stub):
    // ROM writes every FLASH_DATA block synchronously before ACKing, rejects FLASH_END(1) with err=0x06,
    // and stays cleanly in ROM so the caller can run SPI_FLASH_MD5, write otadata, verify NVS, and hardReset.
  }

  async hardReset(signal?: AbortSignal): Promise<void> {
    await this.transport.setControlLines({ dtr: false, rts: true })
    try {
      await delay(100, undefined, signal ? { signal } : undefined)
    } finally {
      await this.transport.setControlLines({ dtr: false, rts: false }).catch(() => undefined)
    }
  }
}
