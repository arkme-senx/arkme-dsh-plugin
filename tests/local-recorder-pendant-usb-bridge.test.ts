import { createHash } from 'node:crypto'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { BLOCK_COUNT, BLOCK_SIZE, crc32, PAGE_SIZE, PAGES_PER_BLOCK, type RecorderTransport } from '../src/local-recorder/protocol.js'
import {
  loadMirrorManifest,
  mirrorBoundPendantViaUsbBridge,
  openUsbBridgeChannel,
  packageAndUploadMirroredPendant,
  reclaimConfirmedBlocksViaUsbBridge,
  syncBoundPendantClockViaUsbBridge,
  verifyAkrhTrailer,
  type PendantUsbDeviceRpcPort,
} from '../src/local-recorder/pendant-usb-bridge.js'
import { LocalRecorderOwner } from '../src/local-recorder/owner.js'
import { LocalUsbPortLease } from '../src/local-device/port-lease.js'
import { digest } from '../src/local-recorder/volume.js'
import type { RecorderPort, RecorderSerialProvider } from '../src/local-recorder/serial.js'
import { V4_HEADER_SIZE, V4_PAGE_SIZE } from '../src/local-recorder/v4-packager.js'

const tempDirs: string[] = []
async function makeTmpDir(): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), 'arkme-usb-bridge-'))
  tempDirs.push(dir)
  return dir
}

afterEach(async () => {
  while (tempDirs.length) {
    await rm(tempDirs.pop()!, { recursive: true, force: true }).catch(() => undefined)
  }
})

function buildMockJsc1Reply(payloadLen: number, seq = 1n): Buffer {
  const header = Buffer.alloc(16, 0)
  header.write('JSC1', 0, 'ascii')
  header[4] = 2 // role = device reply
  header[5] = 0
  header.writeUInt16LE(payloadLen, 6)
  header.writeBigUInt64LE(seq, 8)
  const bodyAndTag = Buffer.alloc(payloadLen + 16, 0x33)
  return Buffer.concat([header, bodyAndTag])
}

function buildAkrhTrailer(rawBlock: Buffer, status = 0): Buffer {
  const trailer = Buffer.alloc(48, 0)
  trailer.write('AKRH', 0, 'ascii')
  trailer[4] = status
  trailer.writeUInt32LE(crc32(rawBlock), 8)
  const digest = createHash('sha256').update(rawBlock).digest()
  digest.copy(trailer, 12)
  trailer.writeUInt32LE(crc32(trailer.subarray(0, 44)), 44)
  return trailer
}

/** Matches protocol.ts AKRS v1 header layout (28B header + data). */
function buildAkrsFrame(seq: number, status: number, addr = 0n, payload: Buffer = Buffer.alloc(0)): Buffer {
  const header = Buffer.alloc(28, 0)
  header.write('AKRS', 0, 'ascii')
  header[4] = 1
  header[5] = status
  header.writeUInt16LE(seq, 6)
  header.writeBigUInt64LE(addr, 8)
  header.writeUInt32LE(payload.length, 16)
  header.writeUInt32LE(crc32(payload), 20)
  header.writeUInt32LE(crc32(header.subarray(0, 24)), 24)
  return Buffer.concat([header, payload])
}

function buildValidV4RawBlock(recorderIdAscii: string, captureIdHex: string, startAtMs: bigint): Buffer {
  const bindingIdHex = '112233445566778899aabbccddeeff00112233445566778899aabbccddeeff00'
  const proofHex = 'cd'.repeat(32)
  const makePage = (
    recordType: number,
    recordSeq: number,
    sessionId: number,
    unixTimeMs: bigint,
    payload: Buffer,
    extra?: { validSamples?: number; codecId?: number; sampleIndex?: bigint },
  ) => {
    const page = Buffer.alloc(V4_PAGE_SIZE, 0xff)
    page.fill(0, 0, V4_HEADER_SIZE)
    page.writeUInt32LE(0x41524b4d, 0)
    page[4] = 3
    page[5] = recordType
    page.writeUInt16LE(V4_HEADER_SIZE, 6)
    page.writeUInt16LE(payload.length, 8)
    page.writeUInt32LE(recordSeq, 12)
    page.writeUInt32LE(1, 16)
    page.writeUInt32LE(sessionId, 20)
    page.writeUInt32LE(extra?.validSamples ?? 0, 24)
    page.writeBigUInt64LE(unixTimeMs, 28)
    page.writeBigUInt64LE(extra?.sampleIndex ?? 0n, 36)
    page.writeUInt32LE(payload.length === 0 ? 0 : crc32(payload), 44)
    page.writeUInt32LE(0, 48)
    page[52] = extra?.codecId ?? 0
    page[53] = 1
    page.writeUInt16LE(16, 54)
    page.writeUInt32LE(16_000, 56)
    page.writeUInt32LE(0, 60)
    page.writeUInt32LE(crc32(page.subarray(0, V4_HEADER_SIZE)), 48)
    if (payload.length > 0) payload.copy(page, V4_HEADER_SIZE)
    return page
  }

  const taskStart = Buffer.alloc(208, 0)
  taskStart.writeBigUInt64LE(1n, 4)
  taskStart.writeBigUInt64LE(10n, 12)
  taskStart.writeBigUInt64LE(1_000n, 20)
  taskStart.writeUInt32LE(3, 32)
  Buffer.from(captureIdHex, 'hex').copy(taskStart, 36)
  taskStart.writeUInt32LE(2, 52)
  Buffer.from(recorderIdAscii, 'ascii').copy(taskStart, 56)
  Buffer.from(bindingIdHex, 'hex').copy(taskStart, 120)
  taskStart.writeBigUInt64LE(2n, 152)
  taskStart.writeUInt32LE(1, 160)
  taskStart.writeUInt32LE(((2 << 16) | (5 << 8) | 6) >>> 0, 172)
  Buffer.from(proofHex, 'hex').copy(taskStart, 176)

  const sessStart = Buffer.alloc(32, 0)
  sessStart.writeUInt32LE(16_000, 8)
  sessStart.writeUInt32LE(2, 12) // PCM16
  sessStart.writeUInt32LE(1, 16)
  sessStart.writeUInt32LE(16, 20)
  sessStart.writeUInt32LE(1, 28)

  const pcm = Buffer.alloc(640, 0x22)

  const sessEnd = Buffer.alloc(32, 0)
  sessEnd.writeBigUInt64LE(320n, 8)

  const taskEnd = Buffer.alloc(40, 0)
  taskEnd.writeUInt32LE(1 << 8, 0)
  taskEnd.writeBigUInt64LE(1n, 4)
  taskEnd.writeBigUInt64LE(10n, 12)
  taskEnd.writeBigUInt64LE(2_000n, 20)
  taskEnd.writeUInt32LE(1, 32)
  taskEnd.writeUInt32LE(1, 36)

  const block = Buffer.alloc(BLOCK_SIZE, 0xff)
  makePage(11, 1, 0, startAtMs, taskStart).copy(block, 0)
  makePage(3, 2, 9, startAtMs, sessStart, { codecId: 2, sampleIndex: 0n }).copy(block, V4_PAGE_SIZE)
  makePage(4, 3, 9, startAtMs, pcm, { validSamples: 320, codecId: 2, sampleIndex: 0n }).copy(block, 2 * V4_PAGE_SIZE)
  makePage(5, 4, 9, startAtMs + 20n, sessEnd, { codecId: 2, sampleIndex: 320n }).copy(block, 3 * V4_PAGE_SIZE)
  makePage(12, 5, 0, startAtMs + 20n, taskEnd).copy(block, 4 * V4_PAGE_SIZE)
  return block
}

function createScriptedTransport(onWrite: (data: Buffer, pushResponse: (chunk: Buffer) => void) => void): RecorderTransport {
  let rx = Buffer.alloc(0)
  const push = (chunk: Buffer) => { rx = Buffer.concat([rx, chunk]) }
  return {
    async write(data) {
      onWrite(data, push)
    },
    async readExactly(length, signal) {
      signal.throwIfAborted()
      if (rx.length < length) {
        throw new Error(`mock transport underflow: wanted ${length}, have ${rx.length}`)
      }
      const out = rx.subarray(0, length)
      rx = rx.subarray(length)
      return out
    },
    async close() {},
  }
}

describe('Bound pendant USB bridge end-to-end flow', () => {
  const recorderId = '94FD7F7E57BACD2A'
  const captureId = '1234567890abcdef1234567890abcdef'

  it('verifies AKRH trailer integrity and rejects corrupted CRC or block stream', () => {
    const raw = Buffer.alloc(BLOCK_SIZE, 0x41)
    const trailer = buildAkrhTrailer(raw)
    const ok = verifyAkrhTrailer(raw, trailer)
    expect(ok.status).toBe(0)
    expect(ok.digestHex).toHaveLength(64)

    const badBlock = Buffer.from(raw)
    badBlock[100] ^= 0xff
    expect(() => verifyAkrhTrailer(badBlock, trailer)).toThrow(/CRC32/)

    const badTrailer = Buffer.from(trailer)
    badTrailer[44] ^= 0x01
    expect(() => verifyAkrhTrailer(raw, badTrailer)).toThrow(/AKRH 尾帧校验失败/)
  })

  it('completes zero-key-leak handshake, mirrors with resume, uploads via desktop_usb, syncs clock, and reclaims confirmed blocks', async () => {
    const dir = await makeTmpDir()
    const rawBlock = buildValidV4RawBlock(recorderId, captureId, 1_767_139_200_000n)
    const trailer = buildAkrhTrailer(rawBlock)

    let retCalls = 0
    let prepCalls = 0
    let listCalls = 0
    let handoffReads = 0
    let maintainCalls = 0
    const uploadedCarrierKinds: string[] = []
    const presignedPuts: Buffer[] = []
    const verifyBlockCalls: Array<{ path: string; size: number; headers: Record<string, string> }> = []

    const makeTransport = () =>
      createScriptedTransport((data, push) => {
        const text = data.toString('ascii')
        if (text.startsWith('LINK_HELLO ')) {
          push(Buffer.from('LINK_CHALLENGE:{"answer":"deadbeef"}\r\n', 'ascii'))
          return
        }
        if (text.startsWith('LINK_FINISH ')) {
          push(Buffer.from('LINK_READY:{"ack":"aabbccdd"}\r\n', 'ascii'))
          return
        }
        const tag = data.toString('ascii', 0, 4)
        if (tag === 'HND0') {
          handoffReads++
          push(buildMockJsc1Reply(36)) // success 0x17 AKRS len = 36
          push(rawBlock)
          push(trailer)
        } else if (tag === 'RECL') {
          push(buildMockJsc1Reply(60)) // success 0x13 AKRS len = 60 (28B + 32B SHA256)
        } else if (tag === 'MAIN') {
          push(buildMockJsc1Reply(36)) // success 0x15 AKRS len = 36 (28B + ver + more)
        } else {
          push(buildMockJsc1Reply(28))
        }
      })

    const rpc: PendantUsbDeviceRpcPort = {
      environment: () => 'production',
      async postDeviceBinary<T>(path: string, body: Buffer, headers: Record<string, string>): Promise<T> {
        verifyBlockCalls.push({ path, size: body.length, headers })
        expect(path).toBe('/api/v1/device/recorder/usb-bridge/verify-reclaim-block')
        expect(body.length).toBe(BLOCK_SIZE)
        expect(headers['X-USB-Bridge-Recorder-ID']).toBe(recorderId)
        expect(headers['X-USB-Bridge-Physical-Block']).toBe('7')
        expect(headers['X-USB-Bridge-Block-Sequence']).toBe('1')
        return {
          reclaim_ticket: 'ticket-blk-7',
          block_sequence: 1,
          physical_block: 7,
          digest_hex: createHash('sha256').update(body).digest('hex'),
          capture_ids: [captureId],
          expires_at_ms: Date.now() + 600_000,
        } as T
      },
      async postDevice<T>(path: string, body: Record<string, unknown>): Promise<T> {
        if (path === '/api/v1/device/recorder/usb-bridge/begin') {
          expect(body.recorder_id).toBe(recorderId)
          return {
            environment: 'production',
            recorder_id: recorderId,
            case_id: 'case_1234567890ab',
            access_generation: '2',
            applied_generation: '2',
            hello_hex: '010203',
            pending_token: 'pend-1',
          } as T
        }
        if (path === '/api/v1/device/recorder/usb-bridge/finish') {
          return {
            recorder_id: recorderId,
            finish_hex: '040506',
            expected_ack_hex: 'aabbccdd',
            session_token: 'sess-1',
            expires_at_ms: Date.now() + 900_000,
          } as T
        }
        if (path === '/api/v1/device/recorder/usb-bridge/read-step') {
          const op = body.op as string
          if (op === 'prepare_retention') {
            retCalls++
            return {
              session_token: 'sess-1',
              expires_at_ms: Date.now() + 900_000,
              server_time_ms: Date.now(),
              next_frames: [{ kind: 'prepare_retention', address: 0, akrq_seq: 1, frame_b64: Buffer.from('RETN').toString('base64') }],
            } as T
          }
          if (op === 'prepare_retention_continue') {
            const busy = retCalls === 1
            retCalls++
            return {
              session_token: 'sess-1',
              expires_at_ms: Date.now() + 900_000,
              server_time_ms: Date.now(),
              decoded_replies: [{ kind: 'prepare_retention', status: busy ? 5 : 0, seq: 1, address: 0, generation: 2, volume_id: 'vol-abc' }],
              ...(busy ? { next_frames: [{ kind: 'prepare_retention', address: 0, akrq_seq: 2, frame_b64: Buffer.from('RETN').toString('base64') }] } : {}),
            } as T
          }
          if (op === 'prepare_export') {
            prepCalls++
            return {
              session_token: 'sess-1',
              expires_at_ms: Date.now() + 900_000,
              server_time_ms: Date.now(),
              next_frames: [{ kind: 'prepare_export', address: 0, akrq_seq: 3, frame_b64: Buffer.from('PREP').toString('base64') }],
            } as T
          }
          if (op === 'prepare_export_continue') {
            const busy = prepCalls === 1
            prepCalls++
            return {
              session_token: 'sess-1',
              expires_at_ms: Date.now() + 900_000,
              server_time_ms: Date.now(),
              decoded_replies: [{ kind: 'prepare_export', status: busy ? 5 : 0, seq: 3, address: 0, completed: busy ? 256 : 512, total: 512 }],
              ...(busy ? { next_frames: [{ kind: 'prepare_export', address: 0, akrq_seq: 4, frame_b64: Buffer.from('PREP').toString('base64') }] } : {}),
            } as T
          }
          if (op === 'list_blocks') {
            expect(body.after_sequence).toBe(0)
            expect(body.after_physical).toBe(0)
            listCalls = 0
            return {
              session_token: 'sess-1',
              expires_at_ms: Date.now() + 900_000,
              server_time_ms: Date.now(),
              next_frames: [{ kind: 'list_blocks', address: 0, akrq_seq: 5, frame_b64: Buffer.from('LIST').toString('base64') }],
            } as T
          }
          if (op === 'list_blocks_continue') {
            listCalls++
            const isFirstPage = listCalls === 1
            return {
              session_token: 'sess-1',
              expires_at_ms: Date.now() + 900_000,
              server_time_ms: Date.now(),
              decoded_replies: [{
                kind: 'list_blocks',
                status: 0,
                seq: 5,
                address: 0,
                generation: 2,
                volume_id: 'vol-abc',
                blocks: isFirstPage ? [{ sequence: 1, physical: 7 }] : [],
              }],
              ...(isFirstPage ? {
                next_frames: [{ kind: 'list_blocks', address: Number((1n << 32n) | 7n), akrq_seq: 6, frame_b64: Buffer.from('LIST').toString('base64') }],
              } : {}),
            } as T
          }
          if (op === 'read_handoff_batch') {
            const blocks = (body.blocks as number[]) ?? []
            return {
              session_token: 'sess-1',
              expires_at_ms: Date.now() + 900_000,
              server_time_ms: Date.now(),
              decoded_replies: Array.isArray(body.previous_replies)
                ? (body.previous_replies as unknown[]).map((_, i) => ({ kind: 'read_handoff_raw', status: 0, seq: i + 1, address: 0 }))
                : [],
              next_frames: blocks.map((addr, i) => ({
                kind: 'read_handoff_raw',
                address: addr,
                akrq_seq: 10 + i,
                frame_b64: Buffer.from('HND0').toString('base64'),
              })),
            } as T
          }
          if (op === 'unseal_only') {
            const prev = (body.previous_replies as Array<{ kind: string }>) ?? []
            const decoded = prev.map(p => ({ kind: p.kind, status: 0, seq: 10, address: 7 }))
            return {
              session_token: 'sess-1',
              expires_at_ms: Date.now() + 900_000,
              server_time_ms: Date.now(),
              decoded_replies: decoded,
            } as T
          }
        }
        if (path === '/api/v1/device/recorder/usb-bridge/control-step') {
          const op = body.op as string
          if (op === 'sync_time') {
            return {
              session_token: 'sess-1',
              expires_at_ms: Date.now() + 900_000,
              server_time_ms: 1_767_140_000_000,
              next_frames: [{ kind: 'sync_time', address: 0, akrq_seq: 1, frame_b64: Buffer.from('TIME').toString('base64') }],
            } as T
          }
          if (op === 'reclaim_handoff') {
            expect(body.reclaim_tickets).toEqual(['ticket-blk-7'])
            expect(body.capture_ids).toBeUndefined()
            expect(body.entries).toBeUndefined()
            return {
              session_token: 'sess-1',
              expires_at_ms: Date.now() + 900_000,
              server_time_ms: Date.now(),
              next_frames: [{ kind: 'reclaim_handoff', address: 0, akrq_seq: 2, frame_b64: Buffer.from('RECL').toString('base64') }],
            } as T
          }
          if (op === 'maintain' || op === 'maintain_batch') {
            const count = op === 'maintain_batch' ? Number(body.maintain_count ?? 1) : 1
            maintainCalls++
            return {
              session_token: 'sess-1',
              expires_at_ms: Date.now() + 900_000,
              server_time_ms: Date.now(),
              next_frames: Array.from({ length: count }, (_, idx) => ({
                kind: 'maintain',
                address: 0,
                akrq_seq: 3 + idx,
                frame_b64: Buffer.from('MAIN').toString('base64'),
              })),
            } as T
          }
          if (op === 'maintain_batch_continue') {
            const prev = (body.previous_replies as Array<{ kind: string }>) ?? []
            return {
              session_token: 'sess-1',
              expires_at_ms: Date.now() + 900_000,
              server_time_ms: Date.now(),
              decoded_replies: prev.map((p, idx) => ({
                kind: p.kind,
                status: 0,
                seq: 3 + idx,
                address: 0,
                reclaimed: idx + 1 < prev.length ? 1 : 0,
              })),
            } as T
          }
          if (op === 'unseal_only') {
            const prev = (body.previous_replies as Array<{ kind: string }>) ?? []
            return {
              session_token: 'sess-1',
              expires_at_ms: Date.now() + 900_000,
              server_time_ms: 1_767_140_000_000,
              decoded_replies: prev.map(p => ({
                kind: p.kind,
                status: 0,
                seq: 1,
                address: 0,
                ...(p.kind === 'maintain' ? { reclaimed: 0 } : {}),
              })),
            } as T
          }
        }
        if (path === '/api/v1/device/recorder/upload/protocol') {
          return { protocol_version: 1, multipart_part_bytes: 8 * 1024 * 1024, supported_carriers: ['mobile_ble', 'desktop_usb'] } as T
        }
        if (path === '/api/v1/device/recorder/upload/status') {
          return { captures: [] } as T
        }
        if (path === '/api/v1/device/recorder/upload/prepare') {
          uploadedCarrierKinds.push(String(body.carrier_kind))
          return {
            capture_id: captureId,
            binding_id: '112233445566778899aabbccddeeff00112233445566778899aabbccddeeff00',
            session_id: 'sess-cloud-1',
            segment_ls: [{ seq: 1, state: 0, upload_mode: 'single', put_url: 'https://oss.example/seg1', put_method: 'PUT' }],
          } as T
        }
        if (path === '/api/v1/device/recorder/upload/commit') {
          return { ok: true } as T
        }
        if (path === '/api/v1/device/recorder/upload/seal-capture') {
          uploadedCarrierKinds.push(String(body.carrier_kind))
          return { complete: true, deleted: false, intake_closed: true } as T
        }
        throw new Error(`unexpected RPC path: ${path}`)
      },
    }

    const controller = new AbortController()
    // 1. Handshake
    const session = await openUsbBridgeChannel(makeTransport(), rpc, recorderId, controller.signal)
    expect(session.sessionToken).toBe('sess-1')

    // 2. Mirror (retries BUSY once, mirrors 1 block)
    const mirrorDir = join(dir, 'mirror')
    const manifest1 = await mirrorBoundPendantViaUsbBridge({
      transport: makeTransport(),
      rpc,
      recorderId,
      mirrorDir,
      signal: controller.signal,
    })
    expect(retCalls).toBe(3)
    expect(prepCalls).toBe(3)
    expect(handoffReads).toBe(1)
    expect(manifest1.blocks).toHaveLength(1)

    // 3. Resume mirror -> skips already-mirrored block with ZERO extra 0x17 reads!
    const manifest2 = await mirrorBoundPendantViaUsbBridge({
      transport: makeTransport(),
      rpc,
      recorderId,
      mirrorDir,
      signal: controller.signal,
    })
    expect(handoffReads).toBe(1)
    expect(manifest2.blocks).toHaveLength(1)

    // 3b. Corrupt cached block on disk MUST be detected via rawSha256Hex and re-read from pendant!
    const cachedFile = join(mirrorDir, 'blocks', manifest2.blocks[0]!.fileName)
    const tampered = Buffer.from(rawBlock)
    tampered[0] ^= 0xff
    await writeFile(cachedFile, tampered)
    const manifest3 = await mirrorBoundPendantViaUsbBridge({
      transport: makeTransport(),
      rpc,
      recorderId,
      mirrorDir,
      signal: controller.signal,
    })
    expect(handoffReads).toBe(2)
    expect(manifest3.blocks).toHaveLength(1)

    // 4. Package & upload via desktop_usb
    const fakeFetch = vi.fn(async (_url: unknown, init?: { body?: unknown }) => {
      presignedPuts.push(Buffer.from(init?.body as Uint8Array))
      return { ok: true, status: 200 } as Response
    }) as unknown as typeof fetch

    const uploaded = await packageAndUploadMirroredPendant({
      rpc,
      manifest: manifest3,
      mirrorDir,
      tzOffsetMs: 8 * 3600 * 1000,
      signal: controller.signal,
      fetchImpl: fakeFetch,
    })
    expect(uploadedCarrierKinds).toEqual(['desktop_usb', 'desktop_usb'])
    expect(presignedPuts).toHaveLength(1)
    expect(uploaded.reclaimableBlocks).toBe(1)
    expect(uploaded.manifest.receipts[captureId]?.state).toBe('complete')
    expect(uploaded.manifest.receipts[captureId]?.startAtMs).toBe(1_767_139_200_000)

    // 5. Clock sync
    const clockRes = await syncBoundPendantClockViaUsbBridge({
      transport: makeTransport(),
      rpc,
      recorderId,
      signal: controller.signal,
    })
    expect(clockRes.serverTimeMs).toBe(1_767_140_000_000)

    // 6. Reclaim confirmed blocks via 0x11+0x10 -> /verify-reclaim-block -> 0x13 -> batched 0x15
    const reclaimRes = await reclaimConfirmedBlocksViaUsbBridge({
      transport: makeTransport(),
      rpc,
      manifest: uploaded.manifest,
      mirrorDir,
      signal: controller.signal,
    })
    expect(verifyBlockCalls).toHaveLength(1)
    expect(reclaimRes.acceptedBlocks).toBe(1)
    expect(reclaimRes.reclaimedBlocks).toBe(1)
    expect(reclaimRes.drained).toBe(true)
    expect(reclaimRes.acceptedBlockSequences).toEqual([1])

    const persisted = await loadMirrorManifest(mirrorDir)
    expect(persisted?.receipts[captureId]?.carrierKind).toBe('desktop_usb')
  })

  it('releases USB port lease cleanly when bound pendant open is aborted', async () => {
    const dir = await makeTmpDir()
    const port: RecorderPort = {
      path: '/dev/cu.usbmodem1301',
      serialNumber: recorderId,
      vendorId: '2fe3',
      productId: '0002',
      manufacturer: 'Arkme Recorder V2.1',
    }
    const controller = new AbortController()
    const serial: RecorderSerialProvider = {
      list: async () => [port],
      open: async () => {
        controller.abort(new Error('user cancelled'))
        throw new Error('aborted during open')
      },
    }
    const owner = new LocalRecorderOwner(
      dir,
      {
        recordingImportUserId: async () => 11,
        acceptRecordingImport: async () => ({}) as never,
        recordingImportReceipt: async () => undefined,
      },
      serial,
      true,
      'test',
    )
    await expect(owner.probeBoundPendant(recorderId, controller.signal)).rejects.toThrow()
    // Lease MUST NOT be leaked after abort during open!
    expect(owner.hasActiveWork()).toBe(false)
  })

  it('fails closed when server omits a segment from upload/prepare instead of silently sealing', async () => {
    const dir = await makeTmpDir()
    const mirrorDir = join(dir, 'mirror')
    const rawBlock = buildValidV4RawBlock(recorderId, captureId, 1_767_139_200_000n)
    const blockFile = 'blk_7_1.bin'
    const { mkdir } = await import('node:fs/promises')
    await mkdir(join(mirrorDir, 'blocks'), { recursive: true })
    await writeFile(join(mirrorDir, 'blocks', blockFile), rawBlock)

    let sealCalled = false
    const rpc: PendantUsbDeviceRpcPort = {
      environment: () => 'production',
      async postDeviceBinary<T>(): Promise<T> { throw new Error('unused') },
      async postDevice<T>(path: string): Promise<T> {
        if (path === '/api/v1/device/recorder/upload/protocol') {
          return { protocol_version: 1, multipart_part_bytes: 8 * 1024 * 1024, supported_carriers: ['mobile_ble', 'desktop_usb'] } as T
        }
        if (path === '/api/v1/device/recorder/upload/status') return { captures: [] } as T
        if (path === '/api/v1/device/recorder/upload/prepare') {
          return { capture_id: captureId, binding_id: 'b', session_id: 's', segment_ls: [] } as T
        }
        if (path === '/api/v1/device/recorder/upload/seal-capture') {
          sealCalled = true
          return { complete: true, deleted: false, intake_closed: true } as T
        }
        throw new Error(`unexpected path: ${path}`)
      },
    }

    const res = await packageAndUploadMirroredPendant({
      rpc,
      manifest: {
        version: 1,
        recorderId,
        generation: 2,
        volumeId: 'abcdef0123456789abcdef0123456789',
        totalBlocks: 1,
        blocks: [{ physicalBlock: 7, blockSequence: 1, digestHex: 'aa'.repeat(32), fileName: blockFile, bytes: BLOCK_SIZE }],
        receipts: {},
        updatedAtMs: Date.now(),
      },
      mirrorDir,
      tzOffsetMs: 0,
      signal: new AbortController().signal,
    })
    expect(sealCalled).toBe(false)
    expect(res.manifest.receipts[captureId]).toBeUndefined()
    expect(res.reclaimableBlocks).toBe(0)
  })

  it('does NOT mark capture complete or reclaimable when seal-capture returns intake_closed=true with complete=false', async () => {
    const dir = await makeTmpDir()
    const mirrorDir = join(dir, 'mirror')
    const rawBlock = buildValidV4RawBlock(recorderId, captureId, 1_767_139_200_000n)
    const blockFile = 'blk_7_1.bin'
    const { mkdir } = await import('node:fs/promises')
    await mkdir(join(mirrorDir, 'blocks'), { recursive: true })
    await writeFile(join(mirrorDir, 'blocks', blockFile), rawBlock)

    const rpc: PendantUsbDeviceRpcPort = {
      environment: () => 'production',
      async postDeviceBinary<T>(): Promise<T> { throw new Error('unused') },
      async postDevice<T>(path: string): Promise<T> {
        if (path === '/api/v1/device/recorder/upload/protocol') {
          return { protocol_version: 1, multipart_part_bytes: 8 * 1024 * 1024, supported_carriers: ['mobile_ble', 'desktop_usb'] } as T
        }
        if (path === '/api/v1/device/recorder/upload/status') return { captures: [] } as T
        if (path === '/api/v1/device/recorder/upload/prepare') {
          return {
            capture_id: captureId,
            binding_id: 'b',
            session_id: 's',
            segment_ls: [{ seq: 1, state: 0, action: 'delete_local', delete_local: true }],
          } as T
        }
        if (path === '/api/v1/device/recorder/upload/seal-capture') {
          // Missing-range seal: intake_closed=true but complete=false!
          return { complete: false, deleted: false, intake_closed: true } as T
        }
        throw new Error(`unexpected path: ${path}`)
      },
    }

    const res = await packageAndUploadMirroredPendant({
      rpc,
      manifest: {
        version: 1,
        recorderId,
        generation: 2,
        volumeId: 'abcdef0123456789abcdef0123456789',
        totalBlocks: 1,
        blocks: [{ physicalBlock: 7, blockSequence: 1, digestHex: 'aa'.repeat(32), fileName: blockFile, bytes: BLOCK_SIZE }],
        receipts: {},
        updatedAtMs: Date.now(),
      },
      mirrorDir,
      tzOffsetMs: 0,
      signal: new AbortController().signal,
    })
    expect(res.manifest.receipts[captureId]).toBeUndefined()
    expect(res.reclaimableBlocks).toBe(0)
  })

  it('rejects malformed or path-traversal mirror-manifest.json cleanly without crashing snapshot()', async () => {
    const dir = await makeTmpDir()
    await writeFile(join(dir, 'mirror-manifest.json'), JSON.stringify({ version: 1, recorderId, blocks: [] }))
    expect(await loadMirrorManifest(dir)).toBeNull()

    await writeFile(join(dir, 'mirror-manifest.json'), JSON.stringify({
      version: 1,
      recorderId,
      generation: 1,
      volumeId: 'aa',
      totalBlocks: 1,
      receipts: {},
      blocks: [{ physicalBlock: 7, blockSequence: 1, digestHex: 'aa', fileName: '../../evil.bin', bytes: BLOCK_SIZE }],
    }))
    expect(await loadMirrorManifest(dir)).toBeNull()
  })

  it('LocalRecorderOwner.snapshot() exposes presentRecorderSerials with zero serial opens and probes bound pendant', async () => {
    const dir = await makeTmpDir()
    const port: RecorderPort = {
      path: '/dev/cu.usbmodem1301',
      serialNumber: recorderId,
      vendorId: '2fe3',
      productId: '0002',
      manufacturer: 'Arkme Recorder V2.1',
    }
    const openSpy = vi.fn(async () =>
      createScriptedTransport((data, push) => {
        if (data.toString('ascii', 0, 4) === 'AKRQ') {
          const cmd = data[5]!
          const seq = data.readUInt16LE(6)
          if (cmd === 2) {
            // 0x02 INFO (24 bytes)
            const payload = Buffer.alloc(24, 0)
            payload[2] = 1 // ready
            payload[3] = 0x3f // capabilities
            payload.writeUInt32LE(PAGE_SIZE, 4)
            payload.writeUInt32LE(PAGES_PER_BLOCK, 8)
            payload.writeUInt32LE(BLOCK_COUNT, 12)
            payload.writeBigUInt64LE(BigInt(BLOCK_SIZE * BLOCK_COUNT), 16)
            push(buildAkrsFrame(seq, 0, 0n, payload))
            return
          }
          if (cmd === 10) {
            // 0x0A STORAGE (32 bytes)
            const payload = Buffer.alloc(32, 0)
            payload[0] = 1
            payload[1] = 1 // READY
            payload.writeUInt32LE(126_418, 4) // total pages
            payload.writeUInt32LE(117_207, 8) // used pages
            payload.writeUInt32LE(9_211, 12) // remaining pages
            payload.writeBigUInt64LE(BigInt(9_211 * PAGE_SIZE), 16)
            payload.writeUInt32LE(1800, 24)
            payload.writeUInt32LE(2, 28) // generation
            push(buildAkrsFrame(seq, 0, 0n, payload))
            return
          }
          if (cmd === 11) {
            // 0x0B AUDIO_GAIN (5 bytes)
            push(buildAkrsFrame(seq, 0, 0n, Buffer.from([1, 2, 2, 0, 4])))
            return
          }
        }
        if (data.toString('ascii').includes('DEVICE_IDENTITY')) {
          push(Buffer.from(`DEVICE_IDENTITY:{"device_id":"${recorderId}","firmware_version":"2.5.6"}\r\n`, 'ascii'))
        }
      }),
    )

    const serial: RecorderSerialProvider = {
      list: async () => [port],
      open: openSpy,
    }
    const owner = new LocalRecorderOwner(
      dir,
      {
        recordingImportUserId: async () => 11,
        acceptRecordingImport: async () => ({}) as never,
        recordingImportReceipt: async () => undefined,
      },
      serial,
      true,
      'test',
    )

    // Passive snapshot MUST NOT open serial port, yet exposes presentRecorderSerials & pendantUsbBySerial!
    const snap1 = await owner.snapshot()
    expect(openSpy).not.toHaveBeenCalled()
    expect(snap1.presentRecorderSerials).toEqual([recorderId])
    expect(snap1.pendantUsbBySerial?.[recorderId]?.portPresent).toBe(true)
    expect(snap1.pendantUsbBySerial?.[recorderId]?.storage).toBeNull()

    // Explicit probe reads 0x02, 0x0A, 0x0B, DEVICE_IDENTITY
    const snap2 = await owner.probeBoundPendant(recorderId, new AbortController().signal)
    expect(openSpy).toHaveBeenCalledTimes(1)
    expect(snap2.pendantUsbBySerial?.[recorderId]?.firmwareVersion).toBe('2.5.6')
    expect(snap2.pendantUsbBySerial?.[recorderId]?.storage?.status).toBe('ready')
    expect(snap2.pendantUsbBySerial?.[recorderId]?.storage?.usedBytes).toBe(117_207 * PAGE_SIZE)
  })

  it('paginates multi-page LIST_BLOCKS across >16 blocks, handles AKRS & AKRH status 5/7/8, renews expiring sessions with 64-bit cursor, and retries HTTP 429', async () => {
    const dir = await makeTmpDir()
    const rawBlock = buildValidV4RawBlock(recorderId, captureId, 1_767_139_200_000n)
    const trailerOk = buildAkrhTrailer(rawBlock, 0)
    const trailerBusy = buildAkrhTrailer(rawBlock, 5)
    const trailerBad = buildAkrhTrailer(rawBlock, 7)
    // 20 blocks across 3 LIST_BLOCKS pages (8 + 8 + 4) and 2 read_handoff_batch rounds (16 + 4).
    const allBlocks = Array.from({ length: 20 }, (_, idx) => ({ sequence: idx + 1, physical: idx + 4 }))
    // Batch 1 (phys 4..19):
    //  - phys 5: 28B error AKRS BUSY(5) once -> succeeds on single-block retry
    //  - phys 6: 28B error AKRS BAD_BLOCK(7) -> skipped
    //  - phys 7: 28B error AKRS UNAUTHORIZED(8) -> skipped
    //  - phys 8: 36B AKRS + AKRH trailer BUSY(5) once -> retry hits 36B AKRS + AKRH BAD_BLOCK(7) -> skipped cleanly!
    // Batch 2 (phys 20..23):
    //  - phys 21: 36B AKRS + AKRH trailer BUSY(5) once -> succeeds on retry
    let phys5BusyOnce = true
    let phys8Stage = 0
    let phys21BusyOnce = true
    let listPage = 0
    let listRenewTriggered = false
    let restartedListCursor: { seq: number; phys: number } | null = null
    let batchRateLimitOnce = true
    let pendingBatchBlocks: number[] = []
    let batchFrameStatuses: number[] = []
    let prevRepliesOnBatch2 = 0
    let handshakes = 0

    const transport = createScriptedTransport((data, push) => {
      const text = data.toString('ascii')
      if (text.startsWith('LINK_HELLO ')) {
        handshakes++
        push(Buffer.from('LINK_CHALLENGE:{"answer":"deadbeef"}\r\n', 'ascii'))
        return
      }
      if (text.startsWith('LINK_FINISH ')) {
        push(Buffer.from('LINK_READY:{"ack":"aabbccdd"}\r\n', 'ascii'))
        return
      }
      if (text.startsWith('HND:')) {
        const phys = Number(text.slice(4))
        if (phys === 5 && phys5BusyOnce) {
          phys5BusyOnce = false
          batchFrameStatuses.push(5)
          push(buildMockJsc1Reply(28))
          return
        }
        if (phys === 6) {
          batchFrameStatuses.push(7)
          push(buildMockJsc1Reply(28))
          return
        }
        if (phys === 7) {
          batchFrameStatuses.push(8)
          push(buildMockJsc1Reply(28))
          return
        }
        if (phys === 8) {
          batchFrameStatuses.push(0)
          push(buildMockJsc1Reply(36))
          push(rawBlock)
          push(phys8Stage++ === 0 ? trailerBusy : trailerBad)
          return
        }
        if (phys === 21 && phys21BusyOnce) {
          phys21BusyOnce = false
          batchFrameStatuses.push(0)
          push(buildMockJsc1Reply(36))
          push(rawBlock)
          push(trailerBusy)
          return
        }
        batchFrameStatuses.push(0)
        push(buildMockJsc1Reply(36))
        push(rawBlock)
        push(trailerOk)
        return
      }
      push(buildMockJsc1Reply(28))
    })

    const rpc: PendantUsbDeviceRpcPort = {
      environment: () => 'production',
      async postDeviceBinary<T>(): Promise<T> { throw new Error('unused') },
      async postDevice<T>(path: string, body: Record<string, unknown>): Promise<T> {
        if (path === '/api/v1/device/recorder/usb-bridge/begin') {
          return {
            environment: 'production',
            recorder_id: recorderId,
            case_id: 'case_1234567890ab',
            access_generation: '2',
            applied_generation: '2',
            hello_hex: '010203',
            pending_token: 'pend-multi',
          } as T
        }
        if (path === '/api/v1/device/recorder/usb-bridge/finish') {
          return {
            recorder_id: recorderId,
            finish_hex: '040506',
            expected_ack_hex: 'aabbccdd',
            session_token: `sess-multi-${handshakes}`,
            expires_at_ms: Date.now() + 900_000,
          } as T
        }
        if (path === '/api/v1/device/recorder/usb-bridge/read-step') {
          const op = body.op as string
          if (op === 'prepare_retention') {
            return {
              session_token: String(body.session_token),
              expires_at_ms: Date.now() + 900_000,
              server_time_ms: Date.now(),
              next_frames: [{ kind: 'prepare_retention', address: 0, akrq_seq: 1, frame_b64: Buffer.from('RETN').toString('base64') }],
            } as T
          }
          if (op === 'prepare_retention_continue') {
            return {
              session_token: String(body.session_token),
              expires_at_ms: Date.now() + 900_000,
              server_time_ms: Date.now(),
              decoded_replies: [{ kind: 'prepare_retention', status: 0, seq: 1, address: 0, generation: 3, volume_id: 'vol-multi' }],
            } as T
          }
          if (op === 'prepare_export') {
            return {
              session_token: String(body.session_token),
              expires_at_ms: Date.now() + 900_000,
              server_time_ms: Date.now(),
              next_frames: [{ kind: 'prepare_export', address: 0, akrq_seq: 2, frame_b64: Buffer.from('PREP').toString('base64') }],
            } as T
          }
          if (op === 'prepare_export_continue') {
            return {
              session_token: String(body.session_token),
              expires_at_ms: Date.now() + 900_000,
              server_time_ms: Date.now(),
              decoded_replies: [{ kind: 'prepare_export', status: 0, seq: 2, address: 0, completed: 640, total: 640 }],
            } as T
          }
          if (op === 'list_blocks') {
            const seq = Number(body.after_sequence ?? 0)
            const phys = Number(body.after_physical ?? 0)
            if (seq > 0 || phys > 0) {
              restartedListCursor = { seq, phys }
            }
            return {
              session_token: String(body.session_token),
              // Force needsRenew right after page 1 returns to prove unseal_only + session renew + 64-bit cursor restart!
              expires_at_ms: !listRenewTriggered ? Date.now() + 60_000 : Date.now() + 900_000,
              server_time_ms: Date.now(),
              next_frames: [{ kind: 'list_blocks', address: 0, akrq_seq: 3, frame_b64: Buffer.from('LIST').toString('base64') }],
            } as T
          }
          if (op === 'list_blocks_continue') {
            const pageBlocks = allBlocks.slice(listPage * 8, (listPage + 1) * 8)
            listPage++
            const last = pageBlocks[pageBlocks.length - 1]
            return {
              session_token: String(body.session_token),
              expires_at_ms: Date.now() + 900_000,
              server_time_ms: Date.now(),
              decoded_replies: [{
                kind: 'list_blocks',
                status: 0,
                seq: 3,
                address: 0,
                generation: 3,
                volume_id: 'vol-multi',
                blocks: pageBlocks,
              }],
              ...(last ? {
                next_frames: [{
                  kind: 'list_blocks',
                  address: Number((BigInt(last.sequence) << 32n) | BigInt(last.physical)),
                  akrq_seq: 3 + listPage,
                  frame_b64: Buffer.from('LIST').toString('base64'),
                }],
              } : {}),
            } as T
          }
          if (op === 'read_handoff_batch') {
            if (batchRateLimitOnce) {
              batchRateLimitOnce = false
              throw Object.assign(new Error('usb bridge rate limit exceeded'), { upstreamStatus: 429, retryAfterMillis: 200 })
            }
            const blocks = (body.blocks as number[]) ?? []
            if (blocks[0] === 20 && Array.isArray(body.previous_replies)) {
              prevRepliesOnBatch2 = (body.previous_replies as unknown[]).length
            }
            pendingBatchBlocks = [...blocks]
            batchFrameStatuses = []
            return {
              session_token: String(body.session_token),
              expires_at_ms: Date.now() + 900_000,
              server_time_ms: Date.now(),
              decoded_replies: Array.isArray(body.previous_replies)
                ? (body.previous_replies as unknown[]).map((_, idx) => ({ kind: 'read_handoff_raw', status: 0, seq: 20 + idx, address: 0 }))
                : [],
              next_frames: blocks.map((phys, idx) => ({
                kind: 'read_handoff_raw',
                address: phys,
                akrq_seq: 20 + idx,
                frame_b64: Buffer.from(`HND:${phys}`).toString('base64'),
              })),
            } as T
          }
          if (op === 'unseal_only') {
            const prev = (body.previous_replies as Array<{ kind: string }>) ?? []
            if (prev[0]?.kind === 'list_blocks') {
              listRenewTriggered = true
              const pageBlocks = allBlocks.slice(listPage * 8, (listPage + 1) * 8)
              listPage++
              return {
                session_token: String(body.session_token),
                expires_at_ms: Date.now() + 60_000,
                server_time_ms: Date.now(),
                decoded_replies: [{
                  kind: 'list_blocks',
                  status: 0,
                  seq: 3,
                  address: 0,
                  generation: 3,
                  volume_id: 'vol-multi',
                  blocks: pageBlocks,
                }],
              } as T
            }
            const replies = batchFrameStatuses.map((status, idx) => ({
              kind: 'read_handoff_raw',
              status,
              seq: 20 + idx,
              address: pendingBatchBlocks[idx] ?? 0,
            }))
            return {
              session_token: String(body.session_token),
              expires_at_ms: Date.now() + 900_000,
              server_time_ms: Date.now(),
              decoded_replies: replies,
            } as T
          }
        }
        throw new Error(`unexpected RPC path: ${path}`)
      },
    }

    const manifest = await mirrorBoundPendantViaUsbBridge({
      transport,
      rpc,
      recorderId,
      mirrorDir: join(dir, 'mirror-multi'),
      signal: new AbortController().signal,
    })
    // Session renewed after page 1 and restarted LIST_BLOCKS with exact (sequence=8, physical=11)!
    expect(handshakes).toBe(2)
    expect(restartedListCursor).toEqual({ seq: 8, phys: 11 })
    // Batch 1 flushed immediately due to errors (so batch 2 starts cleanly with 0 stale previous_replies).
    expect(prevRepliesOnBatch2).toBe(0)
    // 20 listed blocks - 3 permanently skipped (6=BAD_BLOCK, 7=UNAUTHORIZED, 8=AKRH BAD_BLOCK after BUSY retry) = 17 mirrored blocks (5 and 21 recovered via retry!).
    expect(manifest.totalBlocks).toBe(20)
    expect(manifest.blocks).toHaveLength(17)
    expect(manifest.blocks.map(b => b.physicalBlock)).not.toContain(6)
    expect(manifest.blocks.map(b => b.physicalBlock)).not.toContain(7)
    expect(manifest.blocks.map(b => b.physicalBlock)).not.toContain(8)
    expect(manifest.blocks.map(b => b.physicalBlock)).toContain(5)
    expect(manifest.blocks.map(b => b.physicalBlock)).toContain(21)
  })

  it('reclaim prepares 0x11+0x10, retries cold-cache 0x13 BUSY(5) via reclaim_handoff_continue with session renewal, drains via maintain_batch_continue, retries 429, and checkpoints per batch', async () => {
    const dir = await makeTmpDir()
    const mirrorDir = join(dir, 'mirror-reclaim')
    const blocksDir = join(mirrorDir, 'blocks')
    const { mkdir } = await import('node:fs/promises')
    await mkdir(blocksDir, { recursive: true })

    const rawBlock = buildValidV4RawBlock(recorderId, captureId, 1_767_139_200_000n)
    const rawSha256Hex = createHash('sha256').update(rawBlock).digest('hex')
    // 18 blocks -> 2 batches (16 + 2)
    const blocks = Array.from({ length: 18 }, (_, idx) => {
      const physicalBlock = idx + 4
      const blockSequence = idx + 1
      return {
        physicalBlock,
        blockSequence,
        digestHex: 'aa'.repeat(32),
        rawSha256Hex,
        fileName: `blk_${physicalBlock}_${blockSequence}.bin`,
        bytes: BLOCK_SIZE,
      }
    })
    for (const b of blocks) {
      await writeFile(join(blocksDir, b.fileName), rawBlock)
    }

    const opLog: string[] = []
    let verifyRateLimitOnce = true
    let handoffBatchIndex = 0
    let handoffSliceInBatch = 0
    let handoffRenewTriggered = false
    let maintainBurstInBatch = 0
    let handshakes = 0
    const checkpointedBatches: number[] = []
    const progressPhases = new Set<string>()

    const transport = createScriptedTransport((data, push) => {
      const text = data.toString('ascii')
      if (text.startsWith('LINK_HELLO ')) {
        handshakes++
        push(Buffer.from('LINK_CHALLENGE:{"answer":"deadbeef"}\r\n', 'ascii'))
        return
      }
      if (text.startsWith('LINK_FINISH ')) {
        push(Buffer.from('LINK_READY:{"ack":"aabbccdd"}\r\n', 'ascii'))
        return
      }
      if (text.startsWith('RECL:')) {
        // Batch 1: 3 BUSY slices (28B) -> slice 4 returns OK (60B)
        // Batch 2: 1 BUSY slice (28B) -> slice 2 returns OK (60B)
        handoffSliceInBatch++
        const slicesNeeded = handoffBatchIndex === 0 ? 4 : 2
        push(buildMockJsc1Reply(handoffSliceInBatch < slicesNeeded ? 28 : 60))
        return
      }
      if (text.startsWith('MAIN:')) {
        // Simulate 1st frame of burst 1 returning BUSY (28B), rest returning OK (36B)
        const idx = Number(text.slice(5))
        push(buildMockJsc1Reply(maintainBurstInBatch === 0 && idx === 0 ? 28 : 36))
        return
      }
      push(buildMockJsc1Reply(28))
    })

    const rpc: PendantUsbDeviceRpcPort = {
      environment: () => 'production',
      async postDeviceBinary<T>(path: string, _body: Buffer, headers: Record<string, string>): Promise<T> {
        expect(path).toBe('/api/v1/device/recorder/usb-bridge/verify-reclaim-block')
        if (verifyRateLimitOnce) {
          verifyRateLimitOnce = false
          throw Object.assign(new Error('rate limited'), { upstreamStatus: 429, retryAfterMillis: 200 })
        }
        const seq = Number(headers['X-USB-Bridge-Block-Sequence'])
        const phys = Number(headers['X-USB-Bridge-Physical-Block'])
        return {
          reclaim_ticket: `ticket-${seq}-${phys}`,
          block_sequence: seq,
          physical_block: phys,
          digest_hex: 'aa'.repeat(32),
          capture_ids: [captureId],
          expires_at_ms: Date.now() + 600_000,
        } as T
      },
      async postDevice<T>(path: string, body: Record<string, unknown>): Promise<T> {
        if (path === '/api/v1/device/recorder/usb-bridge/begin') {
          return {
            environment: 'production',
            recorder_id: recorderId,
            case_id: 'case_1234567890ab',
            access_generation: '2',
            applied_generation: '2',
            hello_hex: '010203',
            pending_token: 'pend-reclaim',
          } as T
        }
        if (path === '/api/v1/device/recorder/usb-bridge/finish') {
          return {
            recorder_id: recorderId,
            finish_hex: '040506',
            expected_ack_hex: 'aabbccdd',
            session_token: `sess-reclaim-${handshakes}`,
            expires_at_ms: Date.now() + 900_000,
          } as T
        }
        if (path === '/api/v1/device/recorder/usb-bridge/read-step') {
          const op = String(body.op)
          opLog.push(`read:${op}`)
          if (op === 'prepare_retention') {
            return {
              session_token: String(body.session_token),
              expires_at_ms: Date.now() + 900_000,
              server_time_ms: Date.now(),
              next_frames: [{ kind: 'prepare_retention', address: 0, akrq_seq: 1, frame_b64: Buffer.from('RETN').toString('base64') }],
            } as T
          }
          if (op === 'prepare_retention_continue') {
            return {
              session_token: String(body.session_token),
              expires_at_ms: Date.now() + 900_000,
              server_time_ms: Date.now(),
              decoded_replies: [{ kind: 'prepare_retention', status: 0, seq: 1, address: 0, generation: 2, volume_id: 'abcdef0123456789abcdef0123456789' }],
            } as T
          }
          if (op === 'prepare_export') {
            return {
              session_token: String(body.session_token),
              expires_at_ms: Date.now() + 900_000,
              server_time_ms: Date.now(),
              next_frames: [{ kind: 'prepare_export', address: 0, akrq_seq: 2, frame_b64: Buffer.from('PREP').toString('base64') }],
            } as T
          }
          if (op === 'prepare_export_continue') {
            return {
              session_token: String(body.session_token),
              expires_at_ms: Date.now() + 900_000,
              server_time_ms: Date.now(),
              decoded_replies: [{ kind: 'prepare_export', status: 0, seq: 2, address: 0, completed: 18, total: 18 }],
            } as T
          }
        }
        if (path === '/api/v1/device/recorder/usb-bridge/control-step') {
          const op = String(body.op)
          opLog.push(`ctrl:${op}`)
          if (op === 'reclaim_handoff') {
            if (!handoffRenewTriggered && handoffBatchIndex === 0 && handoffSliceInBatch === 0) {
              // On slice 1 of batch 1, keep valid; force renewal on slice 2 via reclaim_handoff_continue
            }
            return {
              session_token: String(body.session_token),
              expires_at_ms: Date.now() + 900_000,
              server_time_ms: Date.now(),
              next_frames: [{ kind: 'reclaim_handoff', address: 0, akrq_seq: 10, frame_b64: Buffer.from(`RECL:${handoffBatchIndex}`).toString('base64') }],
            } as T
          }
          if (op === 'reclaim_handoff_continue') {
            const slicesNeeded = handoffBatchIndex === 0 ? 4 : 2
            const done = handoffSliceInBatch >= slicesNeeded
            // Force a session renewal right after slice 2 of batch 1!
            const triggerRenew = handoffBatchIndex === 0 && handoffSliceInBatch === 1 && !handoffRenewTriggered
            if (triggerRenew) handoffRenewTriggered = true
            return {
              session_token: String(body.session_token),
              expires_at_ms: triggerRenew ? Date.now() + 60_000 : Date.now() + 900_000,
              server_time_ms: Date.now(),
              decoded_replies: [{ kind: 'reclaim_handoff', status: done ? 0 : 5, seq: 10, address: 0 }],
              ...(!done ? {
                next_frames: [{ kind: 'reclaim_handoff', address: 0, akrq_seq: 11, frame_b64: Buffer.from(`RECL:${handoffBatchIndex}`).toString('base64') }],
              } : {}),
            } as T
          }
          if (op === 'maintain_batch') {
            const count = Number(body.maintain_count ?? 16)
            maintainBurstInBatch = 0
            return {
              session_token: String(body.session_token),
              expires_at_ms: Date.now() + 900_000,
              server_time_ms: Date.now(),
              next_frames: Array.from({ length: count }, (_, idx) => ({
                kind: 'maintain',
                address: 0,
                akrq_seq: 20 + idx,
                frame_b64: Buffer.from(`MAIN:${idx}`).toString('base64'),
              })),
            } as T
          }
          if (op === 'maintain_batch_continue') {
            const prev = (body.previous_replies as Array<{ kind: string }>) ?? []
            const count = Number(body.maintain_count ?? 16)
            maintainBurstInBatch++
            // Burst 1: frame 0 BUSY(5), rest more=1 -> continue to burst 2; Burst 2: last frame more=0 -> drained!
            const drained = maintainBurstInBatch >= 2
            return {
              session_token: String(body.session_token),
              expires_at_ms: Date.now() + 900_000,
              server_time_ms: Date.now(),
              decoded_replies: prev.map((p, idx) => ({
                kind: p.kind,
                status: !drained && idx === 0 ? 5 : 0,
                seq: 20 + idx,
                address: 0,
                reclaimed: drained && idx === prev.length - 1 ? 0 : 1,
              })),
              ...(!drained ? {
                next_frames: Array.from({ length: count }, (_, idx) => ({
                  kind: 'maintain',
                  address: 0,
                  akrq_seq: 40 + idx,
                  frame_b64: Buffer.from(`MAIN:${idx}`).toString('base64'),
                })),
              } : {}),
            } as T
          }
          if (op === 'unseal_only') {
            const prev = (body.previous_replies as Array<{ kind: string }>) ?? []
            const kind = prev[0]?.kind
            if (kind === 'reclaim_handoff') {
              const slicesNeeded = handoffBatchIndex === 0 ? 4 : 2
              const done = handoffSliceInBatch >= slicesNeeded
              if (done) {
                handoffBatchIndex++
                handoffSliceInBatch = 0
              }
              return {
                session_token: String(body.session_token),
                expires_at_ms: Date.now() + 900_000,
                server_time_ms: Date.now(),
                decoded_replies: [{ kind: 'reclaim_handoff', status: done ? 0 : 5, seq: 10, address: 0 }],
              } as T
            }
          }
        }
        throw new Error(`unexpected RPC path: ${path} op=${String(body.op)}`)
      },
    }

    const res = await reclaimConfirmedBlocksViaUsbBridge({
      transport,
      rpc,
      manifest: {
        version: 1,
        recorderId,
        generation: 2,
        volumeId: 'abcdef0123456789abcdef0123456789',
        totalBlocks: 18,
        blocks,
        receipts: {
          [captureId]: { captureId, sessionId: 'sess-1', state: 'complete', startAtMs: 1_767_139_200_000, confirmedAtMs: Date.now() },
        },
        blockCoverage: blocks.map(b => ({
          physicalBlock: b.physicalBlock,
          blockSequence: b.blockSequence,
          digestHex: b.digestHex,
          captureIds: [captureId],
          hasUnpackagedOrUnknown: false,
        })),
        updatedAtMs: Date.now(),
      },
      mirrorDir,
      signal: new AbortController().signal,
      onProgress: p => { progressPhases.add(p.phase) },
      onBatchAccepted: async batch => { checkpointedBatches.push(batch.length) },
    })

    // Pre-flight 0x11 + 0x10 MUST happen BEFORE first 0x13!
    expect(opLog.indexOf('read:prepare_retention')).toBeGreaterThanOrEqual(0)
    expect(opLog.indexOf('read:prepare_export')).toBeGreaterThan(opLog.indexOf('read:prepare_retention'))
    expect(opLog.indexOf('ctrl:reclaim_handoff')).toBeGreaterThan(opLog.indexOf('read:prepare_export'))
    expect(opLog).toContain('ctrl:reclaim_handoff_continue')
    expect(opLog).toContain('ctrl:maintain_batch')
    expect(opLog).toContain('ctrl:maintain_batch_continue')
    // Session renewed cleanly mid-0x13 batch!
    expect(handshakes).toBe(2)
    expect(checkpointedBatches).toEqual([16, 2])
    expect([...progressPhases]).toEqual(expect.arrayContaining(['preparing', 'verifying', 'reclaiming', 'maintaining']))
    expect(res.acceptedBlocks).toBe(18)
    expect(res.reclaimedBlocks).toBe(18)
    expect(res.drained).toBe(true)
    expect(res.acceptedBlockSequences).toHaveLength(18)
  })

  it('reclaim fails closed on volumeId mismatch (formatted pendant) or damaged retention metadata (0x11 status=4) before sending any 0x13', async () => {
    const dir = await makeTmpDir()
    const mirrorDir = join(dir, 'mirror-guard')
    const blocksDir = join(mirrorDir, 'blocks')
    const { mkdir } = await import('node:fs/promises')
    await mkdir(blocksDir, { recursive: true })
    const rawBlock = buildValidV4RawBlock(recorderId, captureId, 1_767_139_200_000n)
    await writeFile(join(blocksDir, 'blk_7_1.bin'), rawBlock)

    const makeManifest = () => ({
      version: 1 as const,
      recorderId,
      generation: 2,
      volumeId: 'abcdef0123456789abcdef0123456789',
      totalBlocks: 1,
      blocks: [{ physicalBlock: 7, blockSequence: 1, digestHex: 'aa'.repeat(32), fileName: 'blk_7_1.bin', bytes: BLOCK_SIZE }],
      receipts: { [captureId]: { captureId, sessionId: 's', state: 'complete' as const, confirmedAtMs: Date.now() } },
      blockCoverage: [{ physicalBlock: 7, blockSequence: 1, digestHex: 'aa'.repeat(32), captureIds: [captureId], hasUnpackagedOrUnknown: false }],
      updatedAtMs: Date.now(),
    })

    const runWithRetentionReply = async (retReply: Record<string, unknown>) => {
      let sentControl = false
      const transport = createScriptedTransport((data, push) => {
        const text = data.toString('ascii')
        if (text.startsWith('LINK_HELLO ')) push(Buffer.from('LINK_CHALLENGE:{"answer":"deadbeef"}\r\n', 'ascii'))
        else if (text.startsWith('LINK_FINISH ')) push(Buffer.from('LINK_READY:{"ack":"aabbccdd"}\r\n', 'ascii'))
        else push(buildMockJsc1Reply(28))
      })
      const rpc: PendantUsbDeviceRpcPort = {
        environment: () => 'production',
        async postDeviceBinary<T>(): Promise<T> { sentControl = true; throw new Error('must not verify') },
        async postDevice<T>(path: string, body: Record<string, unknown>): Promise<T> {
          if (path.endsWith('/begin')) {
            return { environment: 'production', recorder_id: recorderId, case_id: 'case_1', access_generation: '2', applied_generation: '2', hello_hex: '01', pending_token: 'p' } as T
          }
          if (path.endsWith('/finish')) {
            return { recorder_id: recorderId, finish_hex: '02', expected_ack_hex: 'aabbccdd', session_token: 's', expires_at_ms: Date.now() + 900_000 } as T
          }
          if (path.endsWith('/read-step')) {
            const op = String(body.op)
            if (op === 'prepare_retention') {
              return { session_token: 's', expires_at_ms: Date.now() + 900_000, server_time_ms: Date.now(), next_frames: [{ kind: 'prepare_retention', address: 0, akrq_seq: 1, frame_b64: Buffer.from('RETN').toString('base64') }] } as T
            }
            if (op === 'prepare_retention_continue') {
              return { session_token: 's', expires_at_ms: Date.now() + 900_000, server_time_ms: Date.now(), decoded_replies: [retReply] } as T
            }
            if (op === 'prepare_export') {
              return { session_token: 's', expires_at_ms: Date.now() + 900_000, server_time_ms: Date.now(), next_frames: [{ kind: 'prepare_export', address: 0, akrq_seq: 2, frame_b64: Buffer.from('PREP').toString('base64') }] } as T
            }
            if (op === 'prepare_export_continue') {
              return { session_token: 's', expires_at_ms: Date.now() + 900_000, server_time_ms: Date.now(), decoded_replies: [{ kind: 'prepare_export', status: 0, seq: 2, address: 0, completed: 1, total: 1 }] } as T
            }
          }
          sentControl = true
          throw new Error(`unexpected call ${path}`)
        },
      }
      try {
        await reclaimConfirmedBlocksViaUsbBridge({
          transport,
          rpc,
          manifest: makeManifest(),
          mirrorDir,
          signal: new AbortController().signal,
        })
      } finally {
        expect(sentControl).toBe(false)
      }
    }

    await expect(runWithRetentionReply({ kind: 'prepare_retention', status: 4, seq: 1, address: 0 }))
      .rejects.toThrow(/保留区元数据异常/)
    await expect(runWithRetentionReply({ kind: 'prepare_retention', status: 0, seq: 1, address: 0, generation: 3, volume_id: '99999999999999999999999999999999' }))
      .rejects.toThrow(/卷标识已变更/)
  })

  it('LocalRecorderOwner.reclaimBoundPendantSpace cleans up job state on open failure and persists partial batch checkpoints on mid-reclaim failure', async () => {
    const dir = await makeTmpDir()
    const port: RecorderPort = {
      path: '/dev/cu.usbmodem1301',
      serialNumber: recorderId,
      vendorId: '2fe3',
      productId: '0002',
      manufacturer: 'Arkme Recorder V2.1',
    }
    const { mkdir, readdir } = await import('node:fs/promises')
    const mirrorDir = join(dir, digest('test:11'), 'pendant-usb', recorderId, 'v4-mirror')
    const blocksDir = join(mirrorDir, 'blocks')
    await mkdir(blocksDir, { recursive: true })
    const rawBlock = buildValidV4RawBlock(recorderId, captureId, 1_767_139_200_000n)
    const rawSha256Hex = createHash('sha256').update(rawBlock).digest('hex')
    // 17 blocks -> batch 1 (16 blocks) succeeds & checkpoints, batch 2 (1 block) fails!
    const blocks = Array.from({ length: 17 }, (_, idx) => {
      const physicalBlock = idx + 4
      const blockSequence = idx + 1
      return {
        physicalBlock,
        blockSequence,
        digestHex: 'aa'.repeat(32),
        rawSha256Hex,
        fileName: `blk_${physicalBlock}_${blockSequence}.bin`,
        bytes: BLOCK_SIZE,
      }
    })
    for (const b of blocks) {
      await writeFile(join(blocksDir, b.fileName), rawBlock)
    }
    await writeFile(join(mirrorDir, 'mirror-manifest.json'), JSON.stringify({
      version: 1,
      recorderId,
      generation: 2,
      volumeId: 'abcdef0123456789abcdef0123456789',
      totalBlocks: 17,
      blocks,
      receipts: { [captureId]: { captureId, sessionId: 's1', state: 'complete', startAtMs: 1_767_139_200_000, confirmedAtMs: Date.now() } },
      blockCoverage: blocks.map(b => ({
        physicalBlock: b.physicalBlock,
        blockSequence: b.blockSequence,
        digestHex: b.digestHex,
        captureIds: [captureId],
        hasUnpackagedOrUnknown: false,
      })),
      updatedAtMs: Date.now(),
    }))

    let failOpen = true
    let batchNum = 0
    const serial: RecorderSerialProvider = {
      list: async () => [port],
      open: async () => {
        if (failOpen) throw new Error('USB port busy')
        return createScriptedTransport((data, push) => {
          const text = data.toString('ascii')
          if (text.startsWith('AKRQ')) {
            const cmd = data[5]!
            const seq = data.readUInt16LE(6)
            if (cmd === 2) {
              const payload = Buffer.alloc(24, 0)
              payload[2] = 1
              payload[3] = 0x3f
              payload.writeUInt32LE(PAGE_SIZE, 4)
              payload.writeUInt32LE(PAGES_PER_BLOCK, 8)
              payload.writeUInt32LE(BLOCK_COUNT, 12)
              payload.writeBigUInt64LE(BigInt(BLOCK_SIZE * BLOCK_COUNT), 16)
              push(buildAkrsFrame(seq, 0, 0n, payload))
              return
            }
            if (cmd === 10) {
              const payload = Buffer.alloc(32, 0)
              payload[0] = 1
              payload[1] = 1
              payload.writeUInt32LE(126_418, 4)
              payload.writeUInt32LE(64, 8)
              payload.writeUInt32LE(126_354, 12)
              payload.writeBigUInt64LE(BigInt(126_354 * PAGE_SIZE), 16)
              payload.writeUInt32LE(2, 28)
              push(buildAkrsFrame(seq, 0, 0n, payload))
              return
            }
          }
          if (text.startsWith('LINK_HELLO ')) push(Buffer.from('LINK_CHALLENGE:{"answer":"deadbeef"}\r\n', 'ascii'))
          else if (text.startsWith('LINK_FINISH ')) push(Buffer.from('LINK_READY:{"ack":"aabbccdd"}\r\n', 'ascii'))
          else if (text.startsWith('RECL')) push(buildMockJsc1Reply(60))
          else if (text.startsWith('MAIN')) push(buildMockJsc1Reply(36))
          else push(buildMockJsc1Reply(28))
        })
      },
    }
    const rpc: PendantUsbDeviceRpcPort = {
      environment: () => 'test',
      async postDeviceBinary<T>(_path: string, _body: Buffer, headers: Record<string, string>): Promise<T> {
        const seq = Number(headers['X-USB-Bridge-Block-Sequence'])
        return {
          reclaim_ticket: `t-${seq}`,
          block_sequence: seq,
          physical_block: Number(headers['X-USB-Bridge-Physical-Block']),
          digest_hex: 'aa'.repeat(32),
          capture_ids: [captureId],
          expires_at_ms: Date.now() + 600_000,
        } as T
      },
      async postDevice<T>(path: string, body: Record<string, unknown>): Promise<T> {
        if (path.endsWith('/begin')) {
          return { environment: 'test', recorder_id: recorderId, case_id: 'case_1', access_generation: '2', applied_generation: '2', hello_hex: '01', pending_token: 'p' } as T
        }
        if (path.endsWith('/finish')) {
          return { recorder_id: recorderId, finish_hex: '02', expected_ack_hex: 'aabbccdd', session_token: 's', expires_at_ms: Date.now() + 900_000 } as T
        }
        if (path.endsWith('/read-step')) {
          const op = String(body.op)
          if (op === 'prepare_retention') return { session_token: 's', expires_at_ms: Date.now() + 900_000, server_time_ms: Date.now(), next_frames: [{ kind: 'prepare_retention', address: 0, akrq_seq: 1, frame_b64: Buffer.from('RETN').toString('base64') }] } as T
          if (op === 'prepare_retention_continue') return { session_token: 's', expires_at_ms: Date.now() + 900_000, server_time_ms: Date.now(), decoded_replies: [{ kind: 'prepare_retention', status: 0, seq: 1, address: 0, generation: 2, volume_id: 'abcdef0123456789abcdef0123456789' }] } as T
          if (op === 'prepare_export') return { session_token: 's', expires_at_ms: Date.now() + 900_000, server_time_ms: Date.now(), next_frames: [{ kind: 'prepare_export', address: 0, akrq_seq: 2, frame_b64: Buffer.from('PREP').toString('base64') }] } as T
          if (op === 'prepare_export_continue') return { session_token: 's', expires_at_ms: Date.now() + 900_000, server_time_ms: Date.now(), decoded_replies: [{ kind: 'prepare_export', status: 0, seq: 2, address: 0, completed: 17, total: 17 }] } as T
        }
        if (path.endsWith('/control-step')) {
          const op = String(body.op)
          if (op === 'reclaim_handoff') {
            batchNum++
            return { session_token: 's', expires_at_ms: Date.now() + 900_000, server_time_ms: Date.now(), next_frames: [{ kind: 'reclaim_handoff', address: 0, akrq_seq: 3, frame_b64: Buffer.from('RECL').toString('base64') }] } as T
          }
          if (op === 'maintain_batch') {
            const count = Number(body.maintain_count ?? 4)
            return { session_token: 's', expires_at_ms: Date.now() + 900_000, server_time_ms: Date.now(), next_frames: Array.from({ length: count }, (_, idx) => ({ kind: 'maintain', address: 0, akrq_seq: 10 + idx, frame_b64: Buffer.from('MAIN').toString('base64') })) } as T
          }
          if (op === 'maintain_batch_continue') {
            const prev = (body.previous_replies as Array<{ kind: string }>) ?? []
            return { session_token: 's', expires_at_ms: Date.now() + 900_000, server_time_ms: Date.now(), decoded_replies: prev.map((p, idx) => ({ kind: p.kind, status: 0, seq: 10 + idx, address: 0, reclaimed: 0 })) } as T
          }
          if (op === 'unseal_only') {
            const prev = (body.previous_replies as Array<{ kind: string }>) ?? []
            // Batch 1 succeeds (status=0), Batch 2 fails with hardware error (status=4)!
            return { session_token: 's', expires_at_ms: Date.now() + 900_000, server_time_ms: Date.now(), decoded_replies: prev.map(p => ({ kind: p.kind, status: batchNum === 2 ? 4 : 0, seq: 3, address: 0 })) } as T
          }
        }
        throw new Error(`unexpected ${path}`)
      },
    }

    const owner = new LocalRecorderOwner(
      dir,
      {
        recordingImportUserId: async () => 11,
        acceptRecordingImport: async () => ({}) as never,
        recordingImportReceipt: async () => undefined,
      },
      serial,
      true,
      'test',
      new LocalUsbPortLease(),
      rpc,
    )

    // 1. Open failure MUST clean up pendantJobs and transition live cache to 'failed' (never stuck in 'reclaiming'!).
    const started1 = await owner.reclaimBoundPendantSpace(recorderId, {}, new AbortController().signal)
    expect(started1.started).toBe(true)
    for (let i = 0; i < 40 && owner.hasActiveWork(); i++) {
      await new Promise(r => setTimeout(r, 15))
    }
    expect(owner.hasActiveWork()).toBe(false)
    const snapAfterOpenErr = await owner.snapshot()
    expect(snapAfterOpenErr.pendantUsbBySerial?.[recorderId]?.sync?.state).toBe('failed')

    // 2. Partial reclaim: batch 1 (16 blocks) succeeds & checkpoints; batch 2 fails -> only block #17 remains on disk & manifest!
    failOpen = false
    const started2 = await owner.reclaimBoundPendantSpace(recorderId, {}, new AbortController().signal)
    expect(started2.started).toBe(true)
    for (let i = 0; i < 80 && owner.hasActiveWork(); i++) {
      await new Promise(r => setTimeout(r, 15))
    }
    expect(owner.hasActiveWork()).toBe(false)
    const snapPartial = await owner.snapshot()
    expect(snapPartial.pendantUsbBySerial?.[recorderId]?.sync?.state).toBe('failed')
    expect(snapPartial.pendantUsbBySerial?.[recorderId]?.sync?.detail).toContain('已安全释放 16 个区块')
    expect(snapPartial.pendantUsbBySerial?.[recorderId]?.sync?.reclaimableBlocks).toBe(1)

    const savedManifest = await loadMirrorManifest(mirrorDir)
    expect(savedManifest?.blocks).toHaveLength(1)
    expect(savedManifest?.blocks[0]?.blockSequence).toBe(17)
    expect(await readdir(blocksDir)).toEqual(['blk_20_17.bin'])

    // 3. Pausing mid-reclaim via stopBoundPendantSync transitions cleanly to 'stopped' without losing remaining block!
    let releasePauseVerify: (() => void) | null = null
    const origPostBinary = rpc.postDeviceBinary
    rpc.postDeviceBinary = async <T>(): Promise<T> => {
      await new Promise<void>(resolve => { releasePauseVerify = resolve })
      throw new Error('aborted')
    }
    const started3 = await owner.reclaimBoundPendantSpace(recorderId, {}, new AbortController().signal)
    expect(started3.started).toBe(true)
    for (let i = 0; i < 40 && !releasePauseVerify; i++) {
      await new Promise(r => setTimeout(r, 10))
    }
    await owner.stopBoundPendantSync(recorderId)
    releasePauseVerify?.()
    for (let i = 0; i < 40 && owner.hasActiveWork(); i++) {
      await new Promise(r => setTimeout(r, 15))
    }
    rpc.postDeviceBinary = origPostBinary
    expect(owner.hasActiveWork()).toBe(false)
    const snapStopped = await owner.snapshot()
    expect(snapStopped.pendantUsbBySerial?.[recorderId]?.sync?.state).toBe('stopped')
    expect((await loadMirrorManifest(mirrorDir))?.blocks).toHaveLength(1)
  })
})
