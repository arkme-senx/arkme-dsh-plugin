import { createHash } from 'node:crypto'
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { crc32 } from '../src/local-recorder/protocol.js'
import {
  makeJlc3Header,
  packageMirroredV4Blocks,
  V4_BLOCK_SIZE,
  V4_HEADER_SIZE,
  V4_PAGE_SIZE,
  type MirroredBlockInput,
} from '../src/local-recorder/v4-packager.js'
import { computeReclaimableBlocks, type PendantMirrorManifest } from '../src/local-recorder/pendant-usb-bridge.js'

const tempDirs: string[] = []
async function makeTmpDir(): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), 'arkme-v4-packager-'))
  tempDirs.push(dir)
  return dir
}

afterEach(async () => {
  while (tempDirs.length) {
    await rm(tempDirs.pop()!, { recursive: true, force: true }).catch(() => undefined)
  }
})

function buildArkmPage(opts: {
  recordType: number
  recordSeq: number
  blockSeq: number
  sessionId: number
  validSamples?: number
  unixTimeMs?: bigint
  sampleIndex?: bigint
  codecId?: number
  channelCount?: number
  bitsPerSample?: number
  sampleRateHz?: number
  codecProfile?: number
  payload?: Buffer
  corruptCrc?: boolean
}): Buffer {
  const payload = opts.payload ?? Buffer.alloc(0)
  const page = Buffer.alloc(V4_PAGE_SIZE, 0xff)
  page.fill(0, 0, V4_HEADER_SIZE)
  page.writeUInt32LE(0x41524b4d, 0) // "ARKM"
  page[4] = 3 // FORMAT_VERSION = 3
  page[5] = opts.recordType
  page.writeUInt16LE(V4_HEADER_SIZE, 6)
  page.writeUInt16LE(payload.length, 8)
  page.writeUInt32LE(opts.recordSeq, 12)
  page.writeUInt32LE(opts.blockSeq, 16)
  page.writeUInt32LE(opts.sessionId, 20)
  page.writeUInt32LE(opts.validSamples ?? 0, 24)
  page.writeBigUInt64LE(opts.unixTimeMs ?? 0n, 28)
  page.writeBigUInt64LE(opts.sampleIndex ?? 0n, 36)
  const payloadCrc = payload.length === 0 ? 0 : crc32(payload)
  page.writeUInt32LE(payloadCrc, 44)
  page.writeUInt32LE(0, 48) // placeholder for header CRC
  page[52] = opts.codecId ?? 0
  page[53] = opts.channelCount ?? 1
  page.writeUInt16LE(opts.bitsPerSample ?? 16, 54)
  page.writeUInt32LE(opts.sampleRateHz ?? 16_000, 56)
  page.writeUInt32LE(opts.codecProfile ?? 0, 60)

  const headerCrc = crc32(page.subarray(0, V4_HEADER_SIZE))
  page.writeUInt32LE(opts.corruptCrc ? (headerCrc ^ 0xdeadbeef) >>> 0 : headerCrc, 48)
  if (payload.length > 0) {
    payload.copy(page, V4_HEADER_SIZE)
  }
  return page
}

function buildTaskStartPayload(opts: {
  taskId?: bigint
  bootId?: bigint
  startUptimeMs?: bigint
  captureIdHex: string
  recorderIdAscii: string
  bindingIdHex: string // 64 hex chars = 32 bytes
  bindingGen: bigint
  envCode?: number
  fwMajor?: number
  fwMinor?: number
  fwPatch?: number
  recordingProofHex: string // 64 hex chars = 32 bytes
}): Buffer {
  const buf = Buffer.alloc(208, 0)
  buf.writeBigUInt64LE(opts.taskId ?? 1n, 4)
  buf.writeBigUInt64LE(opts.bootId ?? 100n, 12)
  buf.writeBigUInt64LE(opts.startUptimeMs ?? 1_000n, 20)
  buf.writeUInt32LE(3, 32) // layout = 3
  Buffer.from(opts.captureIdHex, 'hex').copy(buf, 36)
  buf.writeUInt32LE(2, 52) // ctxVersion = 2
  Buffer.from(opts.recorderIdAscii, 'ascii').copy(buf, 56)
  Buffer.from(opts.bindingIdHex, 'hex').copy(buf, 120)
  buf.writeBigUInt64LE(opts.bindingGen, 152)
  buf.writeUInt32LE(opts.envCode ?? 1, 160) // 1 = production
  const fwCode = (((opts.fwMajor ?? 2) & 0xffff) << 16) | (((opts.fwMinor ?? 5) & 0xff) << 8) | ((opts.fwPatch ?? 6) & 0xff)
  buf.writeUInt32LE(fwCode >>> 0, 172)
  Buffer.from(opts.recordingProofHex, 'hex').copy(buf, 176)
  return buf
}

function buildSessionStartPayload(opts: { codecId: number; sourceSeq: number }): Buffer {
  const buf = Buffer.alloc(32, 0)
  buf.writeUInt32LE(16_000, 8)
  buf.writeUInt32LE(opts.codecId, 12)
  buf.writeUInt32LE(1, 16)
  buf.writeUInt32LE(16, 20)
  buf.writeUInt32LE(opts.sourceSeq, 28)
  return buf
}

function buildSessionEndPayload(totalSamples: bigint): Buffer {
  const buf = Buffer.alloc(32, 0)
  buf.writeBigUInt64LE(totalSamples, 8)
  return buf
}

function buildTaskEndPayload(opts: {
  taskId?: bigint
  bootId?: bigint
  endUptimeMs?: bigint
  reason?: number
  lastSourceSeq?: number
}): Buffer {
  const buf = Buffer.alloc(40, 0)
  buf.writeUInt32LE((opts.reason ?? 1) << 8, 0) // reason = 1 (normal stop)
  buf.writeBigUInt64LE(opts.taskId ?? 1n, 4)
  buf.writeBigUInt64LE(opts.bootId ?? 100n, 12)
  buf.writeBigUInt64LE(opts.endUptimeMs ?? 2_000n, 20)
  buf.writeUInt32LE(1, 32) // layout = 1
  buf.writeUInt32LE(opts.lastSourceSeq ?? 1, 36)
  return buf
}

function buildGlobalTimeAnchorPayload(opts: { bootId: bigint; uptimeMs: bigint }): Buffer {
  const buf = Buffer.alloc(24, 0)
  buf[0] = 1
  buf.writeBigUInt64LE(opts.bootId, 4)
  buf.writeBigUInt64LE(opts.uptimeMs, 12)
  return buf
}

function buildJab1AudioPayload(opts: { validSamples: number; startSample?: bigint }): Buffer {
  const expectedFrames = Math.floor((opts.validSamples + 40 + 160 - 1) / 160)
  const payload = Buffer.alloc(expectedFrames * 40, 0x5a)
  const header = Buffer.alloc(32, 0)
  header.write('JAB1', 0, 'ascii')
  header.writeUInt16LE(32, 4) // hdrBytes
  header.writeUInt16LE(1, 6) // version
  header.writeBigUInt64LE(opts.startSample ?? 0n, 8)
  header.writeUInt32LE(opts.validSamples, 16)
  header.writeUInt16LE(expectedFrames, 20)
  header.writeUInt16LE(40, 22) // delay
  header.writeUInt32LE(payload.length, 24)
  const crc = crc32(Buffer.concat([header.subarray(0, 28), payload]))
  header.writeUInt32LE(crc, 28)
  return Buffer.concat([header, payload])
}

async function writeBlockFile(dir: string, name: string, pages: Buffer[]): Promise<string> {
  const block = Buffer.alloc(V4_BLOCK_SIZE, 0xff)
  pages.forEach((p, idx) => p.copy(block, idx * V4_PAGE_SIZE))
  const filePath = join(dir, name)
  await writeFile(filePath, block)
  return filePath
}

describe('V4/LC3 desktop USB zero-transcode packager', () => {
  const recorderId = '94FD7F7E57BACD2A'
  const bindingId = '112233445566778899aabbccddeeff00112233445566778899aabbccddeeff00'
  const captureIdA = 'aaaa0000111122223333444455556666'
  const captureIdB = 'bbbb0000111122223333444455556666'
  const proofA = 'ab'.repeat(32)

  it('packages LC3 JAB1 audio into byte-accurate 64B JLC3 container and resolves startAt from earliest type=10 anchor', async () => {
    const dir = await makeTmpDir()
    const anchorMs = 1_767_139_200_000n // 2026-12-31T00:00:00Z
    const jab1 = buildJab1AudioPayload({ validSamples: 1_600, startSample: 0n })

    const pages = [
      buildArkmPage({
        recordType: 11, // TASK_START (unanchored clock -> unixTimeMs=0, resolved via type=10 anchor!)
        recordSeq: 1,
        blockSeq: 1,
        sessionId: 0,
        unixTimeMs: 0n,
        payload: buildTaskStartPayload({
          taskId: 1n,
          bootId: 42n,
          startUptimeMs: 1_000n,
          captureIdHex: captureIdA,
          recorderIdAscii: recorderId,
          bindingIdHex: bindingId,
          bindingGen: 2n,
          recordingProofHex: proofA,
        }),
      }),
      buildArkmPage({
        recordType: 3, // SESSION_START (LC3)
        recordSeq: 2,
        blockSeq: 1,
        sessionId: 7,
        unixTimeMs: 0n,
        sampleIndex: 0n,
        codecId: 3,
        codecProfile: 1,
        payload: buildSessionStartPayload({ codecId: 3, sourceSeq: 1 }),
      }),
      buildArkmPage({
        recordType: 4, // AUDIO_DATA (LC3)
        recordSeq: 3,
        blockSeq: 1,
        sessionId: 7,
        validSamples: 1_600,
        unixTimeMs: 0n,
        sampleIndex: 0n,
        codecId: 3,
        codecProfile: 1,
        payload: jab1,
      }),
      buildArkmPage({
        recordType: 5, // SESSION_END
        recordSeq: 4,
        blockSeq: 1,
        sessionId: 7,
        unixTimeMs: 0n,
        sampleIndex: 1_600n,
        codecId: 3,
        codecProfile: 1,
        payload: buildSessionEndPayload(1_600n),
      }),
      buildArkmPage({
        recordType: 10, // GLOBAL_TIME_ANCHOR (bootId=42, uptimeMs=5000 -> unixTimeMs=anchorMs)
        recordSeq: 5,
        blockSeq: 1,
        sessionId: 0,
        unixTimeMs: anchorMs,
        payload: buildGlobalTimeAnchorPayload({ bootId: 42n, uptimeMs: 5_000n }),
      }),
      buildArkmPage({
        recordType: 12, // TASK_END (uptimeMs=2000 -> resolved to anchorMs - 3000)
        recordSeq: 6,
        blockSeq: 1,
        sessionId: 0,
        unixTimeMs: 0n,
        payload: buildTaskEndPayload({
          taskId: 1n,
          bootId: 42n,
          endUptimeMs: 2_000n,
          lastSourceSeq: 1,
        }),
      }),
    ]

    const blockPath = await writeBlockFile(dir, 'blk_0_1.bin', pages)
    const inputs: MirroredBlockInput[] = [{
      physicalBlock: 0,
      blockSequence: 1,
      digestHex: '11'.repeat(32),
      path: blockPath,
    }]

    const res = await packageMirroredV4Blocks(inputs, join(dir, 'out'))
    expect(res.corruptPageCount).toBe(0)
    expect(res.captures).toHaveLength(1)

    const cap = res.captures[0]!
    expect(cap.complete).toBe(true)
    expect(cap.unresolvedClock).toBe(false)
    expect(cap.captureId).toBe(captureIdA)
    expect(cap.recorderId).toBe(recorderId)
    expect(cap.bindingId).toBe(bindingId)
    expect(cap.bindingGeneration).toBe('2')
    expect(cap.firmwareVersion).toBe('2.5.6')
    expect(cap.recordingProof).toBe(proofA)
    // uptime 1000 vs anchor uptime 5000 -> anchorMs - 4000; endUptime 2000 -> anchorMs - 3000
    expect(cap.startAtMs).toBe(Number(anchorMs) - 4_000)
    expect(cap.endAtMs).toBe(Number(anchorMs) - 3_000)
    expect(cap.segments).toHaveLength(1)

    const seg = cap.segments[0]!
    expect(seg.container).toBe('jlc3')
    expect(seg.sampleCount).toBe(1_600)
    expect(seg.blockCount).toBe(1)
    expect(seg.sizeBytes).toBe(64 + jab1.length)
    expect(seg.contentMd5).toBeTruthy()
    expect(seg.partMd5).toBeUndefined()

    const fileBytes = await readFile(seg.filePath)
    expect(fileBytes.length).toBe(64 + jab1.length)
    // Verify 64-byte JLC3 header byte-for-byte against ra_file_write / iOS PendantCapturePackager
    expect(fileBytes.subarray(0, 64).equals(makeJlc3Header(1_600n, 1n))).toBe(true)
    expect(fileBytes.subarray(0, 4).toString('ascii')).toBe('JLC3')
    expect(fileBytes.readUInt16LE(4)).toBe(1) // version
    expect(fileBytes.readUInt16LE(6)).toBe(64) // header_bytes
    expect(fileBytes.readUInt32LE(8)).toBe(16_000) // sample_rate_hz
    expect(fileBytes.readUInt16LE(12)).toBe(1) // channel_count
    expect(fileBytes.readUInt16LE(14)).toBe(16) // bits_per_sample
    expect(fileBytes.readUInt32LE(16)).toBe(10_000) // frame_us
    expect(fileBytes.readUInt16LE(20)).toBe(40) // frame_bytes
    expect(fileBytes.readUInt16LE(22)).toBe(1) // profile
    expect(fileBytes.readBigUInt64LE(24)).toBe(1_600n) // samples
    expect(fileBytes.readBigUInt64LE(32)).toBe(1n) // blocks
    expect(fileBytes.readUInt32LE(60)).toBe(crc32(fileBytes.subarray(0, 60)))
    expect(fileBytes.subarray(64).equals(jab1)).toBe(true)
    expect(createHash('md5').update(fileBytes).digest('base64')).toBe(seg.contentMd5)

    // Block coverage marks clean and becomes reclaimable once cloud receipt is complete
    expect(res.blockCoverage).toEqual([
      {
        physicalBlock: 0,
        blockSequence: 1,
        digestHex: '11'.repeat(32),
        captureIds: [captureIdA],
        hasUnpackagedOrUnknown: false,
      },
    ])
  })

  it('packages PCM16 audio into 44-byte RIFF WAV container', async () => {
    const dir = await makeTmpDir()
    const startMs = 1_767_139_200_000n
    const pcm = Buffer.alloc(640, 0x12) // 320 samples (20ms at 16kHz 16-bit mono)

    const pages = [
      buildArkmPage({
        recordType: 11,
        recordSeq: 1,
        blockSeq: 1,
        sessionId: 0,
        unixTimeMs: startMs,
        payload: buildTaskStartPayload({
          captureIdHex: captureIdA,
          recorderIdAscii: recorderId,
          bindingIdHex: bindingId,
          bindingGen: 2n,
          recordingProofHex: proofA,
        }),
      }),
      buildArkmPage({
        recordType: 3,
        recordSeq: 2,
        blockSeq: 1,
        sessionId: 3,
        unixTimeMs: startMs,
        sampleIndex: 0n,
        codecId: 2,
        codecProfile: 0,
        payload: buildSessionStartPayload({ codecId: 2, sourceSeq: 1 }),
      }),
      buildArkmPage({
        recordType: 4,
        recordSeq: 3,
        blockSeq: 1,
        sessionId: 3,
        validSamples: 320,
        unixTimeMs: startMs,
        sampleIndex: 0n,
        codecId: 2,
        codecProfile: 0,
        payload: pcm,
      }),
      buildArkmPage({
        recordType: 5,
        recordSeq: 4,
        blockSeq: 1,
        sessionId: 3,
        unixTimeMs: startMs + 20n,
        sampleIndex: 320n,
        codecId: 2,
        codecProfile: 0,
        payload: buildSessionEndPayload(320n),
      }),
      buildArkmPage({
        recordType: 12,
        recordSeq: 5,
        blockSeq: 1,
        sessionId: 0,
        unixTimeMs: startMs + 20n,
        payload: buildTaskEndPayload({ lastSourceSeq: 1 }),
      }),
    ]

    const blockPath = await writeBlockFile(dir, 'blk_pcm.bin', pages)
    const res = await packageMirroredV4Blocks(
      [{ physicalBlock: 2, blockSequence: 1, digestHex: '22'.repeat(32), path: blockPath }],
      join(dir, 'out'),
    )
    expect(res.corruptPageCount).toBe(0)
    expect(res.captures).toHaveLength(1)
    expect(res.captures[0]!.complete).toBe(true)
    const seg = res.captures[0]!.segments[0]!
    expect(seg.container).toBe('wav')
    expect(seg.sizeBytes).toBe(44 + pcm.length)
    const wav = await readFile(seg.filePath)
    expect(wav.subarray(0, 4).toString('ascii')).toBe('RIFF')
    expect(wav.readUInt32LE(4)).toBe(36 + pcm.length)
    expect(wav.subarray(8, 12).toString('ascii')).toBe('WAVE')
    expect(wav.readUInt32LE(40)).toBe(pcm.length)
    expect(wav.subarray(44).equals(pcm)).toBe(true)
  })

  it('never fabricates host wall clock on unresolved timestamps and blocks reclamation on corrupt or incomplete blocks', async () => {
    const dir = await makeTmpDir()
    const startMs = 1_767_139_200_000n
    const jab1 = buildJab1AudioPayload({ validSamples: 640 })

    // Block 1: unresolved clock (unixTimeMs=0, no type=10 anchor) -> MUST NOT fabricate wall clock and MUST block reclaim
    const blk1Path = await writeBlockFile(dir, 'blk_unresolved.bin', [
      buildArkmPage({
        recordType: 11,
        recordSeq: 1,
        blockSeq: 1,
        sessionId: 0,
        unixTimeMs: 0n,
        payload: buildTaskStartPayload({
          taskId: 1n,
          bootId: 99n,
          captureIdHex: captureIdA,
          recorderIdAscii: recorderId,
          bindingIdHex: bindingId,
          bindingGen: 2n,
          recordingProofHex: proofA,
        }),
      }),
      buildArkmPage({
        recordType: 3,
        recordSeq: 2,
        blockSeq: 1,
        sessionId: 1,
        unixTimeMs: 0n,
        codecId: 3,
        codecProfile: 1,
        payload: buildSessionStartPayload({ codecId: 3, sourceSeq: 1 }),
      }),
      buildArkmPage({
        recordType: 4,
        recordSeq: 3,
        blockSeq: 1,
        sessionId: 1,
        validSamples: 640,
        unixTimeMs: 0n,
        codecId: 3,
        codecProfile: 1,
        payload: jab1,
      }),
      buildArkmPage({
        recordType: 5,
        recordSeq: 4,
        blockSeq: 1,
        sessionId: 1,
        unixTimeMs: 0n,
        sampleIndex: 640n,
        codecId: 3,
        codecProfile: 1,
        payload: buildSessionEndPayload(640n),
      }),
      buildArkmPage({
        recordType: 12,
        recordSeq: 5,
        blockSeq: 1,
        sessionId: 0,
        unixTimeMs: 0n,
        payload: buildTaskEndPayload({ taskId: 1n, bootId: 99n, lastSourceSeq: 1 }),
      }),
    ])

    // Block 2: has 1 corrupt CRC audio page -> MUST increment corruptPageCount by 1 and forbid reclaim
    const blk2Path = await writeBlockFile(dir, 'blk_corrupt.bin', [
      buildArkmPage({
        recordType: 11,
        recordSeq: 10,
        blockSeq: 2,
        sessionId: 0,
        unixTimeMs: startMs,
        payload: buildTaskStartPayload({
          taskId: 2n,
          bootId: 100n,
          captureIdHex: captureIdB,
          recorderIdAscii: recorderId,
          bindingIdHex: bindingId,
          bindingGen: 2n,
          recordingProofHex: proofA,
        }),
      }),
      buildArkmPage({
        recordType: 3,
        recordSeq: 11,
        blockSeq: 2,
        sessionId: 2,
        unixTimeMs: startMs,
        codecId: 3,
        codecProfile: 1,
        payload: buildSessionStartPayload({ codecId: 3, sourceSeq: 1 }),
      }),
      buildArkmPage({
        recordType: 4,
        recordSeq: 12,
        blockSeq: 2,
        sessionId: 2,
        validSamples: 640,
        unixTimeMs: startMs,
        codecId: 3,
        codecProfile: 1,
        payload: jab1,
        corruptCrc: true,
      }),
      buildArkmPage({
        recordType: 5,
        recordSeq: 13,
        blockSeq: 2,
        sessionId: 2,
        unixTimeMs: startMs + 40n,
        sampleIndex: 640n,
        codecId: 3,
        codecProfile: 1,
        payload: buildSessionEndPayload(640n),
      }),
      buildArkmPage({
        recordType: 12,
        recordSeq: 14,
        blockSeq: 2,
        sessionId: 0,
        unixTimeMs: startMs + 40n,
        payload: buildTaskEndPayload({ taskId: 2n, bootId: 100n, lastSourceSeq: 1 }),
      }),
    ])

    const res = await packageMirroredV4Blocks(
      [
        { physicalBlock: 1, blockSequence: 1, digestHex: 'aa'.repeat(32), path: blk1Path },
        { physicalBlock: 2, blockSequence: 2, digestHex: 'bb'.repeat(32), path: blk2Path },
      ],
      join(dir, 'out'),
    )

    expect(res.corruptPageCount).toBe(1)
    const capA = res.captures.find(c => c.captureId === captureIdA)!
    expect(capA.unresolvedClock).toBe(true)
    expect(capA.startAtMs).toBeNull()
    expect(capA.complete).toBe(false)

    // Defense-in-depth: even if receipts were injected for both, BOTH blocks stay UNRECLAIMABLE!
    const manifest: PendantMirrorManifest = {
      version: 1,
      recorderId,
      generation: 2,
      volumeId: 'vol-1',
      totalBlocks: 2,
      blocks: [],
      receipts: {
        [captureIdA]: { captureId: captureIdA, sessionId: 's1', state: 'complete', confirmedAtMs: 1 },
        [captureIdB]: { captureId: captureIdB, sessionId: 's2', state: 'complete', confirmedAtMs: 1 },
      },
      blockCoverage: res.blockCoverage,
      updatedAtMs: 1,
    }
    expect(computeReclaimableBlocks(manifest)).toEqual([])
  })

  it('requires EVERY capture in a mixed block to have a durable complete receipt before allowing reclamation', () => {
    const manifest: PendantMirrorManifest = {
      version: 1,
      recorderId,
      generation: 2,
      volumeId: 'vol-1',
      totalBlocks: 1,
      blocks: [],
      receipts: {
        [captureIdA]: { captureId: captureIdA, sessionId: 's1', state: 'complete', carrierKind: 'desktop_usb', confirmedAtMs: 1 },
      },
      blockCoverage: [
        {
          physicalBlock: 5,
          blockSequence: 10,
          digestHex: 'cc'.repeat(32),
          captureIds: [captureIdA, captureIdB],
          hasUnpackagedOrUnknown: false,
        },
      ],
      updatedAtMs: 1,
    }
    // captureIdB not confirmed yet -> NOT reclaimable
    expect(computeReclaimableBlocks(manifest)).toEqual([])

    // captureIdB deleted -> NOT reclaimable unless allowDeleted=true
    manifest.receipts[captureIdB] = { captureId: captureIdB, sessionId: 's2', state: 'deleted', confirmedAtMs: 2 }
    expect(computeReclaimableBlocks(manifest)).toEqual([])
    expect(computeReclaimableBlocks(manifest, { allowDeleted: true })).toHaveLength(1)

    // captureIdB complete -> reclaimable by default
    manifest.receipts[captureIdB] = { captureId: captureIdB, sessionId: 's2', state: 'complete', confirmedAtMs: 3 }
    expect(computeReclaimableBlocks(manifest)).toHaveLength(1)
  })
})
