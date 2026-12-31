// PARITY_SPEC: docs/feature-parity/local-case-usb-management.md (跨端对齐必读：桌面 USB 直连 V4/LC3 零转码打包器，与 iOS PendantCapturePackager 字节对齐)
import { createHash, randomUUID } from 'node:crypto'
import { mkdir, open, rename, stat, unlink } from 'node:fs/promises'
import { join } from 'node:path'
import { crc32 } from './protocol.js'

export const V4_PAGE_SIZE = 4_096
export const V4_HEADER_SIZE = 64
export const V4_PAGES_PER_BLOCK = 64
export const V4_BLOCK_SIZE = V4_PAGE_SIZE * V4_PAGES_PER_BLOCK
export const V4_SAMPLE_RATE_HZ = 16_000
export const V4_DEFAULT_MULTIPART_PART_BYTES = 8 * 1024 * 1024

const PAGE_MAGIC = 0x41524b4d // "ARKM"
const FORMAT_VERSION = 3
const TYPE_BLOCK_HEADER = 2
const TYPE_SESSION_START = 3
const TYPE_AUDIO_DATA = 4
const TYPE_SESSION_END = 5
const TYPE_TIME_ANCHOR = 7
const TYPE_SESSION_CLOCK = 9
const TYPE_GLOBAL_TIME_ANCHOR = 10
const TYPE_TASK_START = 11
const TYPE_TASK_END = 12
const TYPE_BLOCK_CONTEXT = 14

const CODEC_PCM16 = 2
const CODEC_LC3 = 3
const LC3_PROFILE_32 = 1
const LC3_HEADER_BYTES = 64
const WAV_HEADER_BYTES = 44
const JAB1_HEADER_BYTES = 32
const JAB1_FRAME_SAMPLES = 160
const JAB1_DELAY_SAMPLES = 40
const JAB1_FRAME_BYTES = 40
const JAB1_MAX_VALID_SAMPLES = 15_840
const JAB1_MAX_BLOCK_BYTES = 4_032
const PCM_MAX_VALID_SAMPLES = 2_016

const ZERO_CAPTURE_ID = '0'.repeat(32)
const ZERO_PROOF = '0'.repeat(64)

export interface MirroredBlockInput {
  physicalBlock: number
  blockSequence: number
  digestHex: string
  path: string
}

export interface PackagedV4Segment {
  seq: number
  sessionId: number
  container: 'jlc3' | 'wav'
  fileName: string
  filePath: string
  startAtMs: number
  durationMs: number
  sizeBytes: number
  sampleCount: number
  blockCount: number
  contentMd5?: string
  partMd5?: string[]
  fileMd5Hex: string
}

export interface PackagedV4Capture {
  captureId: string
  sessionId: string
  recorderId: string
  bindingId: string
  bindingGeneration: string
  environment: 'production' | 'test'
  firmwareVersion: string
  recordingProof: string
  startAtMs: number | null
  endAtMs: number | null
  lastSourceSeq: number
  ended: boolean
  interrupted: boolean
  unresolvedClock: boolean
  isLegacy: boolean
  missingPrefix: boolean
  complete: boolean
  errorReason: string | null
  physicalBlocks: number[]
  segments: PackagedV4Segment[]
}

export interface BlockCoverageRecord {
  physicalBlock: number
  blockSequence: number
  digestHex: string
  captureIds: string[]
  hasUnpackagedOrUnknown: boolean
}

export interface V4MirrorPackageResult {
  captures: PackagedV4Capture[]
  blockCoverage: BlockCoverageRecord[]
  corruptPageCount: number
}

interface PageHeader {
  recordType: number
  payloadBytes: number
  recordSeq: number
  blockSeq: number
  sessionId: number
  validSamples: number
  unixTimeMs: bigint
  sampleIndex: bigint
  codecId: number
  channelCount: number
  bitsPerSample: number
  sampleRateHz: number
  codecProfile: number
}

interface BootAnchor {
  recordSeq: number
  fromContext: boolean
  uptimeMs: bigint
  unixTimeMs: bigint
}

interface AudioPageRef {
  blockPath: string
  pageOffset: number
}

interface ParsedSession {
  sessionId: number
  sourceSeq: number
  codecId: number
  startUnixMs: bigint
  bootId: bigint
  uptimeMs: bigint
  hasClock: boolean
  ended: boolean
  endTotalSamples: bigint | null
  audioPages: AudioPageRef[]
}

interface ParsedCapture {
  captureId: string
  recorderId: string
  bindingId: string
  bindingGeneration: bigint
  environment: 'production' | 'test'
  firmwareVersion: string
  recordingProof: string
  taskId: bigint
  bootId: bigint
  startUptimeMs: bigint
  startUnixMs: bigint
  ended: boolean
  interrupted: boolean
  endUptimeMs: bigint
  endUnixMs: bigint
  lastSourceSeq: number
  missingPrefix: boolean
  isLegacy: boolean
  physicalBlocks: Set<number>
  sessionsBySeq: Map<number, ParsedSession>
  seqBySessionId: Map<number, number>
}

function crc32Update(prevCrc: number, data: Uint8Array): number {
  let value = (prevCrc ^ 0xffffffff) >>> 0
  for (let i = 0; i < data.length; i++) {
    value ^= data[i]!
    for (let bit = 0; bit < 8; bit++) {
      value = (value & 1) ? (0xedb88320 ^ (value >>> 1)) >>> 0 : (value >>> 1)
    }
  }
  return (value ^ 0xffffffff) >>> 0
}

/** Matches jotmo-device/pkg/capturecontract/identity.go:SessionID(recorderID, 1, captureID). */
export function computeCaptureSessionId(recorderId: string, captureId: string): string {
  return createHash('sha256')
    .update(`jotmo-recording-capture-id\0${recorderId}\0${captureId}`, 'utf8')
    .digest()
    .subarray(0, 12)
    .toString('hex')
}

/** Matches ra_file_write() in JW_Recoder/components/recorder_audio/src/recorder_audio_format.c byte-for-byte. */
export function makeJlc3Header(samples: bigint, blocks: bigint): Buffer {
  const h = Buffer.alloc(LC3_HEADER_BYTES)
  h.write('JLC3', 0, 'ascii')
  h.writeUInt16LE(1, 4)        // version
  h.writeUInt16LE(64, 6)       // header_bytes
  h.writeUInt32LE(16_000, 8)   // sample_rate_hz
  h.writeUInt16LE(1, 12)       // channel_count
  h.writeUInt16LE(16, 14)      // bits_per_sample
  h.writeUInt32LE(10_000, 16)  // frame_us
  h.writeUInt16LE(40, 20)      // frame_bytes
  h.writeUInt16LE(1, 22)       // profile = RA_PROFILE_LC3_32
  h.writeBigUInt64LE(samples, 24)
  h.writeBigUInt64LE(blocks, 32)
  h.writeUInt32LE(crc32(h.subarray(0, 60)), 60)
  return h
}

/** Matches PCM16LE 16kHz mono 16-bit WAV header byte-for-byte. */
export function makeWavHeader(samples: bigint): Buffer {
  const maxSamples = BigInt(Math.floor((0xffffffff - 36) / 2))
  if (samples > maxSamples) throw new Error('WAV 长度超出 32-bit RIFF 上限')
  const dataBytes = Number(samples * 2n)
  const h = Buffer.alloc(WAV_HEADER_BYTES)
  h.write('RIFF', 0, 'ascii')
  h.writeUInt32LE(36 + dataBytes, 4)
  h.write('WAVE', 8, 'ascii')
  h.write('fmt ', 12, 'ascii')
  h.writeUInt32LE(16, 16)
  h.writeUInt16LE(1, 20)
  h.writeUInt16LE(1, 22)
  h.writeUInt32LE(16_000, 24)
  h.writeUInt32LE(32_000, 28)
  h.writeUInt16LE(2, 32)
  h.writeUInt16LE(16, 34)
  h.write('data', 36, 'ascii')
  h.writeUInt32LE(dataBytes, 40)
  return h
}

function isAllFF(buf: Buffer): boolean {
  for (let i = 0; i < buf.length; i++) {
    if (buf[i] !== 0xff) return false
  }
  return true
}

function validateRecordBytes(bytes: Buffer, exactPageSized: boolean): PageHeader {
  if (bytes.length < V4_HEADER_SIZE) throw new Error('页头字节不足')
  if (bytes.readUInt32LE(0) !== PAGE_MAGIC || bytes[4] !== FORMAT_VERSION || bytes.readUInt16LE(6) !== V4_HEADER_SIZE) {
    throw new Error('页头魔数或版本不受支持')
  }
  const recordType = bytes[5]!
  const payloadBytes = bytes.readUInt16LE(8)
  if (payloadBytes > V4_PAGE_SIZE - V4_HEADER_SIZE) throw new Error('载荷长度越界')
  if (exactPageSized ? bytes.length !== V4_PAGE_SIZE : bytes.length !== V4_HEADER_SIZE + payloadBytes) {
    throw new Error('记录长度不一致')
  }
  const recordSeq = bytes.readUInt32LE(12)
  if (recordSeq === 0) throw new Error('记录序号为 0')
  const blockSeq = bytes.readUInt32LE(16)
  const sessionId = bytes.readUInt32LE(20)
  const validSamples = bytes.readUInt32LE(24)
  const unixTimeMs = bytes.readBigUInt64LE(28)
  const sampleIndex = bytes.readBigUInt64LE(36)
  const payloadCrc = bytes.readUInt32LE(44)
  const headerCrc = bytes.readUInt32LE(48)
  const codecId = bytes[52]!
  const channelCount = bytes[53]!
  const bitsPerSample = bytes.readUInt16LE(54)
  const sampleRateHz = bytes.readUInt32LE(56)
  const codecProfile = bytes.readUInt32LE(60)

  if (recordType < 1 || recordType > 14) throw new Error(`未知记录类型 ${recordType}`)
  if (recordType === TYPE_SESSION_START || recordType === TYPE_AUDIO_DATA || recordType === TYPE_SESSION_END) {
    if (codecId !== CODEC_PCM16 && codecId !== CODEC_LC3) throw new Error(`不支持的音频编码 ${codecId}`)
    if (channelCount !== 1 || bitsPerSample !== 16 || sampleRateHz !== V4_SAMPLE_RATE_HZ
      || codecProfile !== (codecId === CODEC_LC3 ? LC3_PROFILE_32 : 0)) {
      throw new Error('音频参数不受支持')
    }
  }
  if (recordType !== TYPE_AUDIO_DATA && validSamples !== 0) {
    throw new Error('非音频页包含非零采样数')
  }

  const hdrCopy = Buffer.from(bytes.subarray(0, V4_HEADER_SIZE))
  hdrCopy.fill(0, 48, 52)
  if (crc32(hdrCopy) !== headerCrc) throw new Error('页头 CRC32 校验失败')
  const payload = bytes.subarray(V4_HEADER_SIZE, V4_HEADER_SIZE + payloadBytes)
  const actualPayloadCrc = payload.length === 0 ? 0 : crc32(payload)
  if (actualPayloadCrc !== payloadCrc) throw new Error('载荷 CRC32 校验失败')

  return {
    recordType,
    payloadBytes,
    recordSeq,
    blockSeq,
    sessionId,
    validSamples,
    unixTimeMs,
    sampleIndex,
    codecId,
    channelCount,
    bitsPerSample,
    sampleRateHz,
    codecProfile,
  }
}

export function validateJab1Block(block: Buffer, expectedStartSample: bigint, expectedValidSamples: number): void {
  if (block.length < JAB1_HEADER_BYTES || block.length > JAB1_MAX_BLOCK_BYTES || block.toString('ascii', 0, 4) !== 'JAB1') {
    throw new Error('JAB1 块头魔数无效')
  }
  const hdrBytes = block.readUInt16LE(4)
  const version = block.readUInt16LE(6)
  const startSample = block.readBigUInt64LE(8)
  const validSamples = block.readUInt32LE(16)
  const frames = block.readUInt16LE(20)
  const delay = block.readUInt16LE(22)
  const payloadBytes = block.readUInt32LE(24)
  const expectedCrc = block.readUInt32LE(28)
  if (hdrBytes !== JAB1_HEADER_BYTES || version !== 1 || startSample !== expectedStartSample
    || validSamples !== expectedValidSamples || validSamples === 0 || validSamples > JAB1_MAX_VALID_SAMPLES
    || delay !== JAB1_DELAY_SAMPLES) {
    throw new Error('JAB1 块头参数无效')
  }
  const expectedFrames = Math.floor((validSamples + JAB1_DELAY_SAMPLES + JAB1_FRAME_SAMPLES - 1) / JAB1_FRAME_SAMPLES)
  if (frames !== expectedFrames || payloadBytes !== expectedFrames * JAB1_FRAME_BYTES
    || payloadBytes !== block.length - JAB1_HEADER_BYTES) {
    throw new Error('JAB1 帧数或长度不匹配')
  }
  let computed = crc32(block.subarray(0, 28))
  if (block.length > JAB1_HEADER_BYTES) {
    computed = crc32Update(computed, block.subarray(JAB1_HEADER_BYTES))
  }
  if (computed !== expectedCrc) throw new Error('JAB1 CRC32 校验失败')
}

function validateAudioPayload(hdr: PageHeader, payload: Buffer): void {
  if (hdr.validSamples <= 0) throw new Error('音频页有效采样数为 0')
  if (hdr.codecId === CODEC_PCM16) {
    if (hdr.validSamples > PCM_MAX_VALID_SAMPLES || payload.length !== hdr.validSamples * 2) {
      throw new Error('PCM16 载荷字节数不匹配')
    }
    return
  }
  if (hdr.codecId !== CODEC_LC3) throw new Error(`不支持的编码 ${hdr.codecId}`)
  validateJab1Block(payload, hdr.sampleIndex, hdr.validSamples)
}

interface EmbeddedRecord {
  header: PageHeader
  payload: Buffer
}

function decodeBlockContext(payload: Buffer, parentRecordSeq: number, parentBlockSeq: number): Map<number, EmbeddedRecord> {
  if (payload.length < 8 || payload.length > 8 + 7 * 272 || payload.toString('ascii', 0, 4) !== 'JBC1'
    || payload[4]! > 7 || payload[5] !== 0 || payload.readUInt16LE(6) !== payload.length) {
    throw new Error('JBC1 块上下文头无效')
  }
  const slotTypes = [11, 3, 9, 13, 8, 7, 10]
  const out = new Map<number, EmbeddedRecord>()
  let offset = 8
  let prevSlot = -1
  for (let i = 0; i < payload[4]!; i++) {
    if (offset + V4_HEADER_SIZE > payload.length) throw new Error('JBC1 内嵌头越界')
    const slot = slotTypes.indexOf(payload[offset + 5]!)
    if (slot < 0 || slot <= prevSlot) throw new Error('JBC1 槽位乱序或未知')
    const embLen = payload.readUInt16LE(offset + 8)
    if (embLen > 208 || offset + V4_HEADER_SIZE + embLen > payload.length) throw new Error('JBC1 内嵌载荷越界')
    const slice = payload.subarray(offset, offset + V4_HEADER_SIZE + embLen)
    const hdr = validateRecordBytes(slice, false)
    if (hdr.recordSeq >= parentRecordSeq || hdr.blockSeq > parentBlockSeq) throw new Error('JBC1 内嵌序号越界')
    if (slot >= 1 && slot <= 5) {
      if (hdr.sessionId === 0) throw new Error('JBC1 会话记录缺少 sessionId')
    } else if (hdr.sessionId !== 0) {
      throw new Error('JBC1 非会话记录包含 sessionId')
    }
    out.set(slot, { header: hdr, payload: slice.subarray(V4_HEADER_SIZE) })
    offset += V4_HEADER_SIZE + embLen
    prevSlot = slot
  }
  if (offset !== payload.length) throw new Error('JBC1 尾部存在冗余字节')
  return out
}

function observeAnchor(hdr: PageHeader, payload: Buffer, fromContext: boolean, anchors: Map<bigint, BootAnchor>): void {
  if (payload.length < 24 || payload[0] !== 1 || hdr.unixTimeMs === 0n) return
  const bootId = payload.readBigUInt64LE(4)
  const uptimeMs = payload.readBigUInt64LE(12)
  if (bootId === 0n) return
  const candidate: BootAnchor = { recordSeq: hdr.recordSeq, fromContext, uptimeMs, unixTimeMs: hdr.unixTimeMs }
  const existing = anchors.get(bootId)
  if (!existing || candidate.recordSeq < existing.recordSeq
    || (candidate.recordSeq === existing.recordSeq && !candidate.fromContext && existing.fromContext)) {
    anchors.set(bootId, candidate)
  }
}

function parseTaskStart(hdr: PageHeader, payload: Buffer): ParsedCapture | null {
  if (payload.length !== 32 && payload.length !== 176 && payload.length !== 208) {
    throw new Error('TASK_START 载荷长度无效')
  }
  if (payload.length !== 208 || payload.readUInt32LE(32) !== 3) return null
  const taskId = payload.readBigUInt64LE(4)
  const bootId = payload.readBigUInt64LE(12)
  const startUptimeMs = payload.readBigUInt64LE(20)
  const ctxVersion = payload.readUInt32LE(52)
  const bindingGeneration = payload.readBigUInt64LE(152)
  const envCode = payload.readUInt32LE(160)
  const fwCode = payload.readUInt32LE(172)
  if (taskId === 0n || bootId === 0n || ctxVersion !== 2 || bindingGeneration === 0n) return null
  const environment = envCode === 1 ? 'production' : envCode === 2 ? 'test' : null
  if (!environment) return null
  const captureId = payload.subarray(36, 52).toString('hex')
  const bindingId = payload.subarray(120, 152).toString('hex')
  const recordingProof = payload.subarray(176, 208).toString('hex')
  if (captureId === ZERO_CAPTURE_ID || bindingId === ZERO_PROOF || recordingProof === ZERO_PROOF) return null
  const ownerSlice = payload.subarray(56, 120)
  const nulIdx = ownerSlice.indexOf(0)
  const recorderId = ownerSlice.subarray(0, nulIdx >= 0 ? nulIdx : ownerSlice.length).toString('ascii')
  if (!recorderId || !/^[A-Za-z0-9_-]{6,64}$/.test(recorderId)) return null
  const firmwareVersion = `${(fwCode >>> 16) & 0xffff}.${(fwCode >>> 8) & 0xff}.${fwCode & 0xff}`
  return {
    captureId,
    recorderId,
    bindingId,
    bindingGeneration,
    environment,
    firmwareVersion,
    recordingProof,
    taskId,
    bootId,
    startUptimeMs,
    startUnixMs: hdr.unixTimeMs,
    ended: false,
    interrupted: false,
    endUptimeMs: 0n,
    endUnixMs: 0n,
    lastSourceSeq: 0,
    missingPrefix: false,
    isLegacy: false,
    physicalBlocks: new Set<number>(),
    sessionsBySeq: new Map<number, ParsedSession>(),
    seqBySessionId: new Map<number, number>(),
  }
}

function resolveTimestamp(explicitUnixMs: bigint, bootId: bigint, uptimeMs: bigint, anchors: Map<bigint, BootAnchor>): number | null {
  if (explicitUnixMs > 0n) return Number(explicitUnixMs)
  if (bootId === 0n) return null
  const anchor = anchors.get(bootId)
  if (!anchor || anchor.unixTimeMs === 0n) return null
  let resolved: bigint
  if (uptimeMs >= anchor.uptimeMs) {
    resolved = anchor.unixTimeMs + (uptimeMs - anchor.uptimeMs)
  } else {
    const delta = anchor.uptimeMs - uptimeMs
    if (delta >= anchor.unixTimeMs) return null
    resolved = anchor.unixTimeMs - delta
  }
  return resolved > 0n ? Number(resolved) : null
}

async function computeFileMd5s(filePath: string, sizeBytes: number, partSizeBytes: number): Promise<{ fileMd5Hex: string; contentMd5?: string; partMd5?: string[] }> {
  const handle = await open(filePath, 'r')
  try {
    const multipart = sizeBytes > partSizeBytes
    const fullHash = createHash('md5')
    let partHash = createHash('md5')
    let partBytes = 0
    const partMd5: string[] = []
    let pos = 0
    const buf = Buffer.allocUnsafe(64 * 1024)
    while (pos < sizeBytes) {
      const toRead = multipart
        ? Math.min(buf.length, sizeBytes - pos, partSizeBytes - partBytes)
        : Math.min(buf.length, sizeBytes - pos)
      const { bytesRead } = await handle.read(buf, 0, toRead, pos)
      if (!bytesRead) throw new Error('计算分段 MD5 时文件读取不完整')
      const chunk = buf.subarray(0, bytesRead)
      fullHash.update(chunk)
      pos += bytesRead
      if (multipart) {
        partHash.update(chunk)
        partBytes += bytesRead
        if (partBytes === partSizeBytes || pos === sizeBytes) {
          partMd5.push(partHash.digest('base64'))
          partHash = createHash('md5')
          partBytes = 0
        }
      }
    }
    const fullDigest = fullHash.digest()
    const fileMd5Hex = fullDigest.toString('hex')
    return multipart ? { fileMd5Hex, partMd5 } : { fileMd5Hex, contentMd5: fullDigest.toString('base64') }
  } finally {
    await handle.close()
  }
}

async function writeSegmentFile(
  session: ParsedSession,
  segmentStartAtMs: number,
  outputDir: string,
  partSizeBytes: number,
  signal?: AbortSignal,
): Promise<PackagedV4Segment> {
  const isLc3 = session.codecId === CODEC_LC3
  const container: 'jlc3' | 'wav' = isLc3 ? 'jlc3' : 'wav'
  const headerLen = isLc3 ? LC3_HEADER_BYTES : WAV_HEADER_BYTES
  const fileName = `seg_${session.sourceSeq}.${container}`
  const filePath = join(outputDir, fileName)
  const tempPath = join(outputDir, `.tmp-${randomUUID()}-${fileName}`)

  await mkdir(outputDir, { recursive: true, mode: 0o700 })
  const writer = await open(tempPath, 'w+', 0o600)
  let writtenSamples = 0n
  let writtenBlocks = 0n
  const lc3BlocksByStart = new Map<bigint, { offset: number; length: number }>()
  let writeCursor = headerLen
  const openReaders = new Map<string, Awaited<ReturnType<typeof open>>>()

  try {
    await writer.write(Buffer.alloc(headerLen), 0, headerLen, 0)
    const pageBuf = Buffer.allocUnsafe(V4_PAGE_SIZE)

    for (const ref of session.audioPages) {
      signal?.throwIfAborted()
      let reader = openReaders.get(ref.blockPath)
      if (!reader) {
        reader = await open(ref.blockPath, 'r')
        openReaders.set(ref.blockPath, reader)
      }
      const { bytesRead } = await reader.read(pageBuf, 0, V4_PAGE_SIZE, ref.pageOffset)
      if (bytesRead !== V4_PAGE_SIZE) throw new Error('镜像块读取不完整')
      const hdr = validateRecordBytes(pageBuf, true)
      const payload = Buffer.from(pageBuf.subarray(V4_HEADER_SIZE, V4_HEADER_SIZE + hdr.payloadBytes))

      if (isLc3) {
        if (hdr.sampleIndex < writtenSamples) {
          const prev = lc3BlocksByStart.get(hdr.sampleIndex)
          if (!prev || prev.length !== payload.length) throw new Error('LC3 重放块边界不匹配')
          const existing = Buffer.allocUnsafe(prev.length)
          await writer.read(existing, 0, prev.length, prev.offset)
          if (!existing.equals(payload)) throw new Error('LC3 重放块内容不一致')
          continue
        }
        if (hdr.sampleIndex !== writtenSamples) throw new Error(`第 ${session.sourceSeq} 段存在采样缺口`)
        lc3BlocksByStart.set(hdr.sampleIndex, { offset: writeCursor, length: payload.length })
        await writer.write(payload, 0, payload.length, writeCursor)
        writeCursor += payload.length
        writtenSamples += BigInt(hdr.validSamples)
        writtenBlocks += 1n
      } else {
        if (hdr.sampleIndex > writtenSamples) throw new Error(`第 ${session.sourceSeq} 段存在 PCM 采样缺口`)
        const pageEnd = hdr.sampleIndex + BigInt(hdr.validSamples)
        if (hdr.sampleIndex < writtenSamples) {
          const overlapSamples = Number(writtenSamples - hdr.sampleIndex < BigInt(hdr.validSamples) ? writtenSamples - hdr.sampleIndex : BigInt(hdr.validSamples))
          const overlapBytes = overlapSamples * 2
          const existingOffset = WAV_HEADER_BYTES + Number(hdr.sampleIndex * 2n)
          const existing = Buffer.allocUnsafe(overlapBytes)
          await writer.read(existing, 0, overlapBytes, existingOffset)
          if (!existing.equals(payload.subarray(0, overlapBytes))) throw new Error('PCM 重叠采样内容不一致')
        }
        if (pageEnd <= writtenSamples) continue
        const skipSamples = Number(writtenSamples - hdr.sampleIndex)
        const slice = skipSamples === 0 ? payload : payload.subarray(skipSamples * 2)
        await writer.write(slice, 0, slice.length, writeCursor)
        writeCursor += slice.length
        writtenSamples = pageEnd
      }
    }

    if (session.endTotalSamples === null || writtenSamples !== session.endTotalSamples || writtenSamples === 0n) {
      throw new Error(`第 ${session.sourceSeq} 段总采样数与结束记录不一致`)
    }
    const finalHeader = isLc3 ? makeJlc3Header(writtenSamples, writtenBlocks) : makeWavHeader(writtenSamples)
    await writer.write(finalHeader, 0, finalHeader.length, 0)
    await writer.sync()
    await writer.close()
    await rename(tempPath, filePath)
  } catch (err) {
    await writer.close().catch(() => undefined)
    await unlink(tempPath).catch(() => undefined)
    throw err
  } finally {
    for (const r of openReaders.values()) await r.close().catch(() => undefined)
  }

  const info = await stat(filePath)
  const { fileMd5Hex, contentMd5, partMd5 } = await computeFileMd5s(filePath, info.size, partSizeBytes)
  const durationMs = Number((writtenSamples * 1000n) / BigInt(V4_SAMPLE_RATE_HZ))

  return {
    seq: session.sourceSeq,
    sessionId: session.sessionId,
    container,
    fileName,
    filePath,
    startAtMs: segmentStartAtMs,
    durationMs,
    sizeBytes: info.size,
    sampleCount: Number(writtenSamples),
    blockCount: Number(writtenBlocks),
    ...(contentMd5 ? { contentMd5 } : {}),
    ...(partMd5 ? { partMd5 } : {}),
    fileMd5Hex,
  }
}

/**
 * Parses mirrored 256 KiB V4 NAND blocks in block-sequence order, validates every ARKM v3 page,
 * builds exact block-to-capture coverage (for safe custody reclamation), and packages every
 * complete, time-resolved signed capture into zero-transcode .jlc3/.wav segments.
 */
export async function packageMirroredV4Blocks(
  blocks: readonly MirroredBlockInput[],
  outputRoot: string,
  options?: { partSizeBytes?: number; signal?: AbortSignal },
): Promise<V4MirrorPackageResult> {
  const partSizeBytes = options?.partSizeBytes ?? V4_DEFAULT_MULTIPART_PART_BYTES
  const signal = options?.signal
  const sortedBlocks = [...blocks].sort((a, b) => a.blockSequence - b.blockSequence || a.physicalBlock - b.physicalBlock)

  const anchorsByBoot = new Map<bigint, BootAnchor>()
  const capturesById = new Map<string, ParsedCapture>()
  const captureOrder: string[] = []
  const seenRecordSeq = new Map<number, string>()
  const blockCoverage: BlockCoverageRecord[] = []

  let activeCaptureId: string | null = null
  let activeOwnedTaskStart = false
  let corruptPageCount = 0

  const pageBuf = Buffer.allocUnsafe(V4_PAGE_SIZE)

  for (const blk of sortedBlocks) {
    signal?.throwIfAborted()
    const blockCaptureSet = new Set<string>()
    let hasUnpackagedOrUnknown = false
    const handle = await open(blk.path, 'r')
    try {
      const st = await handle.stat()
      const totalPages = Math.min(V4_PAGES_PER_BLOCK, Math.floor(st.size / V4_PAGE_SIZE))
      for (let pageIdx = 0; pageIdx < totalPages; pageIdx++) {
        const offset = pageIdx * V4_PAGE_SIZE
        const { bytesRead } = await handle.read(pageBuf, 0, V4_PAGE_SIZE, offset)
        if (bytesRead !== V4_PAGE_SIZE) {
          corruptPageCount++
          hasUnpackagedOrUnknown = true
          break
        }
        if (isAllFF(pageBuf.subarray(0, V4_HEADER_SIZE))) break
        let hdr: PageHeader
        try {
          hdr = validateRecordBytes(pageBuf, true)
        } catch {
          corruptPageCount++
          hasUnpackagedOrUnknown = true
          continue
        }
        if (hdr.recordType === TYPE_BLOCK_HEADER) continue

        const pageDigest = createHash('sha256').update(pageBuf).digest('hex')
        const priorDigest = seenRecordSeq.get(hdr.recordSeq)
        if (priorDigest) {
          if (priorDigest !== pageDigest) {
            corruptPageCount++
            hasUnpackagedOrUnknown = true
          }
          continue
        }
        seenRecordSeq.set(hdr.recordSeq, pageDigest)
        const payload = Buffer.from(pageBuf.subarray(V4_HEADER_SIZE, V4_HEADER_SIZE + hdr.payloadBytes))

        if (hdr.recordType === TYPE_BLOCK_CONTEXT) {
          try {
            const facts = decodeBlockContext(payload, hdr.recordSeq, hdr.blockSeq)
            const anchorFact = facts.get(6)
            if (anchorFact) observeAnchor(anchorFact.header, anchorFact.payload, true, anchorsByBoot)
            const taskFact = facts.get(0)
            const parsedTask = taskFact ? parseTaskStart(taskFact.header, taskFact.payload) : null
            if (parsedTask) {
              if (activeCaptureId !== parsedTask.captureId) {
                if (!capturesById.has(parsedTask.captureId)) {
                  parsedTask.missingPrefix = true
                  capturesById.set(parsedTask.captureId, parsedTask)
                  captureOrder.push(parsedTask.captureId)
                }
                activeCaptureId = parsedTask.captureId
                activeOwnedTaskStart = true
              }
              const cap = capturesById.get(activeCaptureId!)!
              cap.physicalBlocks.add(blk.physicalBlock)
              blockCaptureSet.add(cap.captureId)
              const sessFact = facts.get(1)
              if (sessFact) observeSessionStart(sessFact.header, sessFact.payload, true, cap)
              const clockFact = facts.get(2)
              if (clockFact) observeSessionClock(clockFact.header, clockFact.payload, cap)
            } else {
              activeCaptureId = null
              activeOwnedTaskStart = false
              if (taskFact) hasUnpackagedOrUnknown = true
            }
          } catch {
            corruptPageCount++
            hasUnpackagedOrUnknown = true
            activeCaptureId = null
            activeOwnedTaskStart = false
          }
          continue
        }

        if (hdr.recordType === TYPE_GLOBAL_TIME_ANCHOR) {
          observeAnchor(hdr, payload, false, anchorsByBoot)
          continue
        }

        if (hdr.recordType === TYPE_TASK_START) {
          try {
            const parsed = parseTaskStart(hdr, payload)
            if (parsed) {
              if (!capturesById.has(parsed.captureId)) {
                capturesById.set(parsed.captureId, parsed)
                captureOrder.push(parsed.captureId)
              }
              const cap = capturesById.get(parsed.captureId)!
              cap.physicalBlocks.add(blk.physicalBlock)
              blockCaptureSet.add(cap.captureId)
              activeCaptureId = parsed.captureId
              activeOwnedTaskStart = true
            } else {
              hasUnpackagedOrUnknown = true
              activeCaptureId = null
              activeOwnedTaskStart = false
            }
          } catch {
            corruptPageCount++
            hasUnpackagedOrUnknown = true
            activeCaptureId = null
            activeOwnedTaskStart = false
          }
          continue
        }

        if (!activeCaptureId || !activeOwnedTaskStart) {
          if (hdr.recordType === TYPE_AUDIO_DATA || hdr.recordType === TYPE_SESSION_START) {
            hasUnpackagedOrUnknown = true
          }
          continue
        }
        const cap = capturesById.get(activeCaptureId)!
        cap.physicalBlocks.add(blk.physicalBlock)
        blockCaptureSet.add(cap.captureId)

        try {
          switch (hdr.recordType) {
            case TYPE_TASK_END:
              observeTaskEnd(hdr, payload, cap)
              if (cap.ended) {
                activeCaptureId = null
                activeOwnedTaskStart = false
              }
              break
            case TYPE_SESSION_START:
              observeSessionStart(hdr, payload, false, cap)
              break
            case TYPE_SESSION_CLOCK:
              observeSessionClock(hdr, payload, cap)
              break
            case TYPE_AUDIO_DATA:
              validateAudioPayload(hdr, payload)
              observeAudioPage(hdr, blk.path, offset, cap)
              break
            case TYPE_SESSION_END:
              observeSessionEnd(hdr, payload, cap)
              break
            case TYPE_TIME_ANCHOR:
              break
            default:
              break
          }
        } catch {
          corruptPageCount++
          hasUnpackagedOrUnknown = true
        }
      }
    } finally {
      await handle.close()
    }

    blockCoverage.push({
      physicalBlock: blk.physicalBlock,
      blockSequence: blk.blockSequence,
      digestHex: blk.digestHex,
      captureIds: [...blockCaptureSet].sort(),
      hasUnpackagedOrUnknown,
    })
  }

  const packagedCaptures: PackagedV4Capture[] = []
  for (const cid of captureOrder) {
    signal?.throwIfAborted()
    const cap = capturesById.get(cid)!
    const sessionId = computeCaptureSessionId(cap.recorderId, cap.captureId)
    const startAtMs = resolveTimestamp(cap.startUnixMs, cap.bootId, cap.startUptimeMs, anchorsByBoot)
    const endAtMs = cap.ended ? resolveTimestamp(cap.endUnixMs, cap.bootId, cap.endUptimeMs, anchorsByBoot) : null
    const base: PackagedV4Capture = {
      captureId: cap.captureId,
      sessionId,
      recorderId: cap.recorderId,
      bindingId: cap.bindingId,
      bindingGeneration: cap.bindingGeneration.toString(),
      environment: cap.environment,
      firmwareVersion: cap.firmwareVersion,
      recordingProof: cap.recordingProof,
      startAtMs,
      endAtMs,
      lastSourceSeq: cap.lastSourceSeq,
      ended: cap.ended,
      interrupted: cap.interrupted,
      unresolvedClock: startAtMs === null || (cap.ended && endAtMs === null),
      isLegacy: cap.isLegacy,
      missingPrefix: cap.missingPrefix,
      complete: false,
      errorReason: null,
      physicalBlocks: [...cap.physicalBlocks].sort((a, b) => a - b),
      segments: [],
    }

    if (cap.isLegacy) {
      base.errorReason = '旧版未签名录音，暂不进入加密上传链路'
      packagedCaptures.push(base)
      continue
    }
    if (cap.missingPrefix) {
      base.errorReason = '缺少任务起始记录'
      packagedCaptures.push(base)
      continue
    }
    if (!cap.ended) {
      base.errorReason = '录音尚未完整结束'
      packagedCaptures.push(base)
      continue
    }
    if (base.unresolvedClock || startAtMs === null || endAtMs === null || endAtMs < startAtMs) {
      base.unresolvedClock = true
      base.errorReason = '缺少有效时间锚点，请先校准吊坠时间后再同步'
      packagedCaptures.push(base)
      continue
    }
    if (cap.lastSourceSeq === 0) {
      // Valid empty capture (zero voice segments, ended cleanly).
      base.complete = true
      packagedCaptures.push(base)
      continue
    }

    const captureDir = join(outputRoot, cap.captureId)
    try {
      const segments: PackagedV4Segment[] = []
      for (let seq = 1; seq <= cap.lastSourceSeq; seq++) {
        const sess = cap.sessionsBySeq.get(seq)
        if (!sess || !sess.ended) throw new Error(`缺少第 ${seq} 段或未完整结束`)
        const segStart = resolveTimestamp(
          sess.startUnixMs,
          sess.hasClock ? sess.bootId : cap.bootId,
          sess.hasClock ? sess.uptimeMs : cap.startUptimeMs,
          anchorsByBoot,
        )
        if (segStart === null) throw new Error(`第 ${seq} 段缺少时间锚点`)
        segments.push(await writeSegmentFile(sess, segStart, captureDir, partSizeBytes, signal))
      }
      base.segments = segments
      base.complete = true
    } catch (err) {
      base.errorReason = err instanceof Error ? err.message : '录音打包失败'
    }
    packagedCaptures.push(base)
  }

  // Defense-in-depth: any block touched by an incomplete, unresolved-clock, or failed capture
  // MUST be marked hasUnpackagedOrUnknown so it can NEVER become eligible for space reclamation.
  const incompleteCaptureIds = new Set(packagedCaptures.filter(c => !c.complete).map(c => c.captureId))
  if (incompleteCaptureIds.size > 0) {
    for (const blk of blockCoverage) {
      if (blk.captureIds.some(cid => incompleteCaptureIds.has(cid))) {
        blk.hasUnpackagedOrUnknown = true
      }
    }
  }

  return { captures: packagedCaptures, blockCoverage, corruptPageCount }
}

function observeTaskEnd(hdr: PageHeader, payload: Buffer, cap: ParsedCapture): void {
  if (payload.length !== 32 && payload.length !== 40) throw new Error('TASK_END 载荷长度无效')
  if (payload.length !== 40 || payload.readUInt32LE(32) !== 1) return
  const taskId = payload.readBigUInt64LE(4)
  const bootId = payload.readBigUInt64LE(12)
  const endUptimeMs = payload.readBigUInt64LE(20)
  const flags = payload.readUInt32LE(0)
  const lastSeq = payload.readUInt32LE(36)
  if (taskId !== cap.taskId || bootId !== cap.bootId) {
    throw new Error('TASK_END 与当前活动任务不匹配')
  }
  const reason = flags >>> 8
  if (reason < 1 || reason > 9 || endUptimeMs < cap.startUptimeMs) throw new Error('TASK_END 停止原因或时间无效')
  const interrupted = reason === 2 || reason === 3 || reason === 4
  cap.ended = true
  cap.interrupted = interrupted
  cap.endUptimeMs = endUptimeMs
  if (hdr.unixTimeMs > 0n) cap.endUnixMs = hdr.unixTimeMs
  cap.lastSourceSeq = lastSeq
}

function observeSessionStart(hdr: PageHeader, payload: Buffer, fromContext: boolean, cap: ParsedCapture): void {
  if (payload.length < 32 || hdr.sampleIndex !== 0n
    || payload.readUInt32LE(8) !== V4_SAMPLE_RATE_HZ
    || payload.readUInt32LE(12) !== hdr.codecId
    || payload.readUInt32LE(16) !== 1
    || payload.readUInt32LE(20) !== 16) {
    throw new Error('SESSION_START 参数无效')
  }
  const sourceSeq = payload.readUInt32LE(28)
  if (sourceSeq === 0) throw new Error('SESSION_START 缺少 sourceSeq')
  const existingSeq = cap.seqBySessionId.get(hdr.sessionId)
  if (existingSeq !== undefined) {
    if (existingSeq !== sourceSeq) throw new Error('SESSION_START 序号冲突')
    if (fromContext) return
  }
  if (cap.sessionsBySeq.has(sourceSeq)) {
    if (existingSeq === undefined) {
      throw new Error('SESSION_START sourceSeq 冲突（未知会话归属）')
    }
    return
  }
  cap.sessionsBySeq.set(sourceSeq, {
    sessionId: hdr.sessionId,
    sourceSeq,
    codecId: hdr.codecId,
    startUnixMs: hdr.unixTimeMs,
    bootId: 0n,
    uptimeMs: 0n,
    hasClock: false,
    ended: false,
    endTotalSamples: null,
    audioPages: [],
  })
  cap.seqBySessionId.set(hdr.sessionId, sourceSeq)
}

function observeSessionClock(hdr: PageHeader, payload: Buffer, cap: ParsedCapture): void {
  if (payload.length < 24 || payload[0] !== 1) return
  const seq = cap.seqBySessionId.get(hdr.sessionId)
  if (seq === undefined) return
  const sess = cap.sessionsBySeq.get(seq)
  if (!sess || sess.hasClock) return
  sess.bootId = payload.readBigUInt64LE(4)
  sess.uptimeMs = payload.readBigUInt64LE(12)
  sess.hasClock = true
}

function observeAudioPage(hdr: PageHeader, blockPath: string, pageOffset: number, cap: ParsedCapture): void {
  const seq = cap.seqBySessionId.get(hdr.sessionId)
  if (seq === undefined) throw new Error('音频页缺少对应 SESSION_START')
  const sess = cap.sessionsBySeq.get(seq)!
  if (sess.codecId !== hdr.codecId) throw new Error('音频页编码与会话不一致')
  sess.audioPages.push({ blockPath, pageOffset })
}

function observeSessionEnd(hdr: PageHeader, payload: Buffer, cap: ParsedCapture): void {
  if (payload.length < 32) throw new Error('SESSION_END 长度不足')
  const totalSamples = payload.readBigUInt64LE(8)
  if (totalSamples !== hdr.sampleIndex) throw new Error('SESSION_END 采样数不匹配')
  const seq = cap.seqBySessionId.get(hdr.sessionId)
  if (seq === undefined) throw new Error('SESSION_END 缺少对应会话')
  const sess = cap.sessionsBySeq.get(seq)!
  if (sess.codecId !== hdr.codecId) throw new Error('SESSION_END 编码不一致')
  sess.ended = true
  sess.endTotalSamples = totalSamples
}
