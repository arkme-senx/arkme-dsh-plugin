// PARITY_SPEC: docs/feature-parity/local-case-usb-management.md (跨端对齐必读：已绑定吊坠 USB 直连无状态桥接、块级断点保全、硬件直传与受控空间释放)
import { createHash } from 'node:crypto'
import { mkdir, open, readdir, readFile, rm, stat, unlink } from 'node:fs/promises'
import { join } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import type { CaseUsbEnvironment } from '../local-case/contract.js'
import { BLOCK_SIZE, crc32, type RecorderTransport } from './protocol.js'
import { atomicWrite } from './volume.js'
import {
  packageMirroredV4Blocks,
  type BlockCoverageRecord,
  type MirroredBlockInput,
  type PackagedV4Capture,
} from './v4-packager.js'

const HANDOFF_BATCH_SIZE = 16
const RECLAIM_BATCH_MAX = 16
const MAINTAIN_BURST_SIZE = 16
const VERIFY_RECLAIM_CONCURRENCY = 4
const AKRH_TRAILER_BYTES = 48
const JSC1_HEADER_BYTES = 16
const JSC1_OVERHEAD_BYTES = 32
const JSC1_SUCCESS_0X13_PAYLOAD_LEN = 60 // AKRS(28) + SHA256(32)
const JSC1_SUCCESS_0X15_PAYLOAD_LEN = 36 // AKRS(28) + version(4) + more(4)
const JSC1_SUCCESS_0X17_PAYLOAD_LEN = 36 // AKRS(28) + block_sequence(8)
const SESSION_RENEW_MARGIN_MS = 180_000
/** JW_Recoder v2.5.6 closes usb_channel after 60s without a JSC1 frame; renew proactively at 40s. */
const DEVICE_CHANNEL_IDLE_RENEW_MS = 40_000
const SAFE_BLOCK_FILE_RE = /^blk_\d+_\d+\.bin$/

export interface PendantUsbDeviceRpcPort {
  environment(): CaseUsbEnvironment
  postDevice<T>(path: string, body: Record<string, unknown>, signal?: AbortSignal): Promise<T>
  postDeviceBinary<T>(path: string, body: Buffer, headers: Record<string, string>, signal?: AbortSignal): Promise<T>
}

export interface UsbBridgeVerifyReclaimBlockResponse {
  reclaim_ticket: string
  block_sequence: number
  physical_block: number
  digest_hex: string
  capture_ids: string[]
  expires_at_ms: number
}

export interface UsbBridgeBeginResponse {
  environment: 'production' | 'test'
  recorder_id: string
  case_id: string
  access_generation: string
  applied_generation: string
  hello_hex: string
  pending_token: string
}

export interface UsbBridgeFinishResponse {
  recorder_id: string
  finish_hex: string
  expected_ack_hex: string
  session_token: string
  expires_at_ms: number
}

export interface UsbBridgeDecodedReply {
  kind: string
  status: number
  seq: number
  address: number
  completed?: number
  total?: number
  generation?: number
  end_block?: number
  volume_id?: string
  blocks?: Array<{ sequence: number; physical: number }>
  block_sequence?: number
  digest_hex?: string
  reclaimed?: number
}

export interface UsbBridgeSealedFrame {
  kind: string
  address: number
  akrq_seq: number
  frame_b64: string
}

export interface UsbBridgeStepResponse {
  session_token: string
  expires_at_ms: number
  server_time_ms: number
  decoded_replies?: UsbBridgeDecodedReply[]
  next_frames?: UsbBridgeSealedFrame[]
}

export interface MirroredBlockRecord {
  physicalBlock: number
  blockSequence: number
  digestHex: string
  /** Local SHA-256 of the raw 256 KiB file on disk (distinct from firmware JRH1 digestHex) for resume integrity checks. */
  rawSha256Hex?: string
  fileName: string
  bytes: number
}

export interface CloudCaptureReceipt {
  captureId: string
  sessionId: string
  state: 'complete' | 'deleted'
  carrierKind?: string
  startAtMs?: number
  confirmedAtMs: number
}

export interface PendantMirrorManifest {
  version: 1
  recorderId: string
  generation: number
  volumeId: string
  totalBlocks: number
  blocks: MirroredBlockRecord[]
  receipts: Record<string, CloudCaptureReceipt>
  blockCoverage?: BlockCoverageRecord[]
  updatedAtMs: number
}

export interface PendantUsbSyncProgress {
  phase: 'connecting' | 'mirroring' | 'packaging' | 'uploading' | 'completed' | 'reclaiming'
  detail: string
  mirroredBlocks: number
  totalBlocks: number
  mirroredBytes: number
  totalBytes: number
  bytesPerSec: number | null
  capturesTotal: number
  capturesUploaded: number
  capturesSkipped: number
  capturesFailed: number
  reclaimableBlocks: number
  reclaimableBytes: number
}

function bridgeEnvironment(env: CaseUsbEnvironment): 'production' | 'test' {
  return env === 'test' ? 'test' : 'production'
}

/** Reads a single text response line starting with expectedPrefix from CDC0. */
async function readTextLineWithPrefix(
  transport: RecorderTransport,
  prefixes: readonly string[],
  signal: AbortSignal,
  timeoutMs = 5_000,
): Promise<string> {
  const deadline = AbortSignal.any([signal, AbortSignal.timeout(timeoutMs)])
  const bytes: number[] = []
  for (let i = 0; i < 4096; i++) {
    const b = (await transport.readExactly(1, deadline))[0]!
    if (b === 0x0a) {
      const line = Buffer.from(bytes).toString('utf8').trim()
      bytes.length = 0
      if (prefixes.some(p => line.startsWith(p))) return line
      continue
    }
    if (b !== 0x0d) bytes.push(b)
  }
  throw new Error('等待吊坠响应超时或格式异常')
}

/** Reads one exact JSC1 frame by scanning for the 4-byte magic then using its 16-byte plaintext header. */
export async function readExactJsc1Frame(
  transport: RecorderTransport,
  signal: AbortSignal,
  timeoutMs = 20_000,
): Promise<{ frame: Buffer; payloadLen: number; seq: bigint }> {
  const deadline = AbortSignal.any([signal, AbortSignal.timeout(timeoutMs)])
  let magic = Buffer.alloc(0)
  for (let i = 0; ; i++) {
    if (i > 4096) throw new Error('未收到吊坠加密响应帧')
    magic = Buffer.concat([magic.subarray(-3), await transport.readExactly(1, deadline)])
    if (magic.toString('ascii') === 'JSC1') break
  }
  const restHeader = await transport.readExactly(JSC1_HEADER_BYTES - 4, deadline)
  const header = Buffer.concat([magic, restHeader])
  if (header[4] !== 2 || header[5] !== 0) throw new Error('吊坠加密帧角色头无效')
  const payloadLen = header.readUInt16LE(6)
  if (payloadLen === 0 || payloadLen > 1024) throw new Error('吊坠加密帧载荷长度无效')
  const seq = header.readBigUInt64LE(8)
  const cipherAndTag = await transport.readExactly(payloadLen + 16, deadline)
  return { frame: Buffer.concat([header, cipherAndTag]), payloadLen, seq }
}

/** Verifies the 48-byte AKRH trailer appended after 262,144 raw bytes of 0x17 READ_HANDOFF_RAW. */
export function verifyAkrhTrailer(rawBlock: Buffer, trailer: Buffer): { status: number; digestHex: string } {
  if (rawBlock.length !== BLOCK_SIZE || trailer.length !== AKRH_TRAILER_BYTES) {
    throw new Error('原始块或 AKRH 尾帧长度无效')
  }
  if (trailer.toString('ascii', 0, 4) !== 'AKRH') {
    throw new Error('AKRH 尾帧魔数无效')
  }
  const expectedTrailerCrc = trailer.readUInt32LE(44)
  if (crc32(trailer.subarray(0, 44)) !== expectedTrailerCrc) {
    throw new Error('AKRH 尾帧校验失败')
  }
  const status = trailer[4]!
  if (status !== 0) {
    return { status, digestHex: '' }
  }
  const declaredStreamCrc = trailer.readUInt32LE(8)
  if (crc32(rawBlock) !== declaredStreamCrc) {
    throw new Error('原始块数据 CRC32 校验失败')
  }
  const digestHex = trailer.subarray(12, 44).toString('hex')
  return { status: 0, digestHex }
}

export interface PendantUsbReclaimProgress {
  phase: 'preparing' | 'verifying' | 'reclaiming' | 'maintaining'
  detail: string
  verifiedBlocks: number
  acceptedBlocks: number
  reclaimedBlocks: number
  totalBlocks: number
}

interface ActiveBridgeSession {
  sessionToken: string
  expiresAtMs: number
  lastDeviceFrameAtMs: number
  caseId: string
  accessGeneration: string
  appliedGeneration: string
}

function needsChannelRenewal(session: ActiveBridgeSession): boolean {
  const now = Date.now()
  return now + SESSION_RENEW_MARGIN_MS >= session.expiresAtMs ||
    now - session.lastDeviceFrameAtMs >= DEVICE_CHANNEL_IDLE_RENEW_MS
}

/** Runs the 2-step zero-key-leak LINK_HELLO / LINK_FINISH handshake via jotmo-device usb-bridge. */
export async function openUsbBridgeChannel(
  transport: RecorderTransport,
  rpc: PendantUsbDeviceRpcPort,
  recorderId: string,
  signal: AbortSignal,
): Promise<ActiveBridgeSession> {
  const env = bridgeEnvironment(rpc.environment())
  const begin = await postDeviceWithRateRetry<UsbBridgeBeginResponse>(
    rpc,
    '/api/v1/device/recorder/usb-bridge/begin',
    { environment: env, recorder_id: recorderId },
    signal,
  )
  await transport.write(Buffer.from(`LINK_HELLO ${begin.hello_hex}\r\n`, 'ascii'))
  const challengeLine = await readTextLineWithPrefix(transport, ['LINK_CHALLENGE:', 'LINK_ERROR:'], signal)
  if (challengeLine.startsWith('LINK_ERROR:')) {
    throw new Error(
      begin.access_generation !== begin.applied_generation
        ? '吊坠与充电盒的授权代次尚未同步，请先放回充电盒完成一次配对同步后再试'
        : '吊坠拒绝建立 USB 安全通道，请确认该吊坠仍绑定在当前账号下',
    )
  }
  const challengeDoc = JSON.parse(challengeLine.slice('LINK_CHALLENGE:'.length).trim()) as { answer?: string }
  if (!challengeDoc.answer) throw new Error('吊坠握手响应缺少 challenge answer')

  const finish = await postDeviceWithRateRetry<UsbBridgeFinishResponse>(
    rpc,
    '/api/v1/device/recorder/usb-bridge/finish',
    { pending_token: begin.pending_token, answer_hex: challengeDoc.answer },
    signal,
  )
  await transport.write(Buffer.from(`LINK_FINISH ${finish.finish_hex}\r\n`, 'ascii'))
  const readyLine = await readTextLineWithPrefix(transport, ['LINK_READY:', 'LINK_ERROR:'], signal)
  if (readyLine.startsWith('LINK_ERROR:')) {
    throw new Error('吊坠未能确认 USB 安全通道握手，请重新拔插后重试')
  }
  const readyDoc = JSON.parse(readyLine.slice('LINK_READY:'.length).trim()) as { ack?: string }
  if (!readyDoc.ack || readyDoc.ack.toLowerCase() !== finish.expected_ack_hex.toLowerCase()) {
    throw new Error('吊坠握手确认校验失败')
  }
  return {
    sessionToken: finish.session_token,
    expiresAtMs: finish.expires_at_ms,
    lastDeviceFrameAtMs: Date.now(),
    caseId: begin.case_id,
    accessGeneration: begin.access_generation,
    appliedGeneration: begin.applied_generation,
  }
}

export async function loadMirrorManifest(mirrorDir: string): Promise<PendantMirrorManifest | null> {
  try {
    const parsed = JSON.parse(await readFile(join(mirrorDir, 'mirror-manifest.json'), 'utf8')) as unknown
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return null
    const raw = parsed as Record<string, unknown>
    if (
      raw.version !== 1 ||
      typeof raw.recorderId !== 'string' || raw.recorderId.trim() === '' ||
      typeof raw.generation !== 'number' || !Number.isFinite(raw.generation) || raw.generation < 0 ||
      typeof raw.volumeId !== 'string' ||
      typeof raw.totalBlocks !== 'number' || !Number.isFinite(raw.totalBlocks) || raw.totalBlocks < 0 ||
      !Array.isArray(raw.blocks) ||
      !raw.receipts || typeof raw.receipts !== 'object' || Array.isArray(raw.receipts)
    ) {
      return null
    }
    const blocks: MirroredBlockRecord[] = []
    for (const item of raw.blocks) {
      if (!item || typeof item !== 'object' || Array.isArray(item)) return null
      const b = item as Record<string, unknown>
      if (
        typeof b.physicalBlock !== 'number' || !Number.isInteger(b.physicalBlock) || b.physicalBlock < 0 ||
        typeof b.blockSequence !== 'number' || !Number.isInteger(b.blockSequence) || b.blockSequence <= 0 ||
        typeof b.digestHex !== 'string' ||
        typeof b.fileName !== 'string' || !SAFE_BLOCK_FILE_RE.test(b.fileName) ||
        typeof b.bytes !== 'number' || !Number.isInteger(b.bytes) || b.bytes <= 0
      ) {
        return null
      }
      blocks.push({
        physicalBlock: b.physicalBlock,
        blockSequence: b.blockSequence,
        digestHex: b.digestHex,
        ...(typeof b.rawSha256Hex === 'string' && b.rawSha256Hex.length === 64 ? { rawSha256Hex: b.rawSha256Hex } : {}),
        fileName: b.fileName,
        bytes: b.bytes,
      })
    }
    const receipts: Record<string, CloudCaptureReceipt> = {}
    for (const [k, v] of Object.entries(raw.receipts as Record<string, unknown>)) {
      if (!v || typeof v !== 'object' || Array.isArray(v)) return null
      const r = v as Record<string, unknown>
      if (
        typeof r.captureId !== 'string' || r.captureId === '' ||
        typeof r.sessionId !== 'string' ||
        (r.state !== 'complete' && r.state !== 'deleted') ||
        typeof r.confirmedAtMs !== 'number' || !Number.isFinite(r.confirmedAtMs)
      ) {
        return null
      }
      receipts[k] = {
        captureId: r.captureId,
        sessionId: r.sessionId,
        state: r.state,
        ...(typeof r.carrierKind === 'string' && r.carrierKind ? { carrierKind: r.carrierKind } : {}),
        ...(typeof r.startAtMs === 'number' && Number.isFinite(r.startAtMs) && r.startAtMs > 0 ? { startAtMs: r.startAtMs } : {}),
        confirmedAtMs: r.confirmedAtMs,
      }
    }
    let blockCoverage: BlockCoverageRecord[] | undefined
    if (raw.blockCoverage !== undefined) {
      if (!Array.isArray(raw.blockCoverage)) return null
      blockCoverage = []
      for (const item of raw.blockCoverage) {
        if (!item || typeof item !== 'object' || Array.isArray(item)) return null
        const c = item as Record<string, unknown>
        if (
          typeof c.physicalBlock !== 'number' || !Number.isInteger(c.physicalBlock) ||
          typeof c.blockSequence !== 'number' || !Number.isInteger(c.blockSequence) ||
          typeof c.digestHex !== 'string' ||
          !Array.isArray(c.captureIds) || !c.captureIds.every(x => typeof x === 'string') ||
          typeof c.hasUnpackagedOrUnknown !== 'boolean'
        ) {
          return null
        }
        blockCoverage.push({
          physicalBlock: c.physicalBlock,
          blockSequence: c.blockSequence,
          digestHex: c.digestHex,
          captureIds: c.captureIds as string[],
          hasUnpackagedOrUnknown: c.hasUnpackagedOrUnknown,
        })
      }
    }
    return {
      version: 1,
      recorderId: raw.recorderId,
      generation: raw.generation,
      volumeId: raw.volumeId,
      totalBlocks: raw.totalBlocks,
      blocks,
      receipts,
      ...(blockCoverage ? { blockCoverage } : {}),
      updatedAtMs: typeof raw.updatedAtMs === 'number' && Number.isFinite(raw.updatedAtMs) ? raw.updatedAtMs : Date.now(),
    }
  } catch {
    return null
  }
}

export async function saveMirrorManifest(mirrorDir: string, manifest: PendantMirrorManifest): Promise<void> {
  await mkdir(mirrorDir, { recursive: true, mode: 0o700 })
  await atomicWrite(join(mirrorDir, 'mirror-manifest.json'), JSON.stringify(manifest))
}

const BUSY_RETRY_DELAYS_MS = [150, 300, 600, 1_200, 2_000, 2_500, 3_000] as const

function rateLimitDelayMs(err: unknown, attempt: number): number | null {
  if (!err || typeof err !== 'object') return null
  const e = err as { status?: unknown; upstreamStatus?: unknown; code?: unknown; retryAfterMillis?: unknown }
  const is429 = e.status === 429 || e.upstreamStatus === 429 || e.code === 429 || e.code === 'rate_limited' || e.code === 'rate-limited'
  if (!is429) return null
  if (typeof e.retryAfterMillis === 'number' && Number.isFinite(e.retryAfterMillis) && e.retryAfterMillis > 0) {
    return Math.min(10_000, Math.max(200, Math.trunc(e.retryAfterMillis)))
  }
  return 1_500 * (attempt + 1)
}

/** Retries ONLY structured HTTP 429 (rate-limit middleware runs BEFORE Redis StepSeq advances). */
async function postDeviceWithRateRetry<T>(
  rpc: PendantUsbDeviceRpcPort,
  path: string,
  body: Record<string, unknown>,
  signal: AbortSignal,
): Promise<T> {
  for (let attempt = 0; ; attempt++) {
    signal.throwIfAborted()
    try {
      return await rpc.postDevice<T>(path, body, signal)
    } catch (err) {
      const waitMs = attempt < 4 ? rateLimitDelayMs(err, attempt) : null
      if (waitMs === null) throw err
      await delay(waitMs, undefined, { signal })
    }
  }
}

/** Retries ONLY structured HTTP 429 for binary endpoints (e.g. /verify-reclaim-block). */
async function postDeviceBinaryWithRateRetry<T>(
  rpc: PendantUsbDeviceRpcPort,
  path: string,
  body: Buffer,
  headers: Record<string, string>,
  signal: AbortSignal,
): Promise<T> {
  for (let attempt = 0; ; attempt++) {
    signal.throwIfAborted()
    try {
      return await rpc.postDeviceBinary<T>(path, body, headers, signal)
    } catch (err) {
      const waitMs = attempt < 4 ? rateLimitDelayMs(err, attempt) : null
      if (waitMs === null) throw err
      await delay(waitMs, undefined, { signal })
    }
  }
}

function packLogicalBlockKey(sequence: number, physical: number): bigint {
  return (BigInt(sequence >>> 0) << 32n) | BigInt(physical >>> 0)
}

/**
 * Prepares the JW_Recoder v2.5.6 export/retention view (0x11 PREPARE_RETENTION -> 0x10 PREPARE_EXPORT)
 * required before 0x14 LIST_BLOCKS, 0x17 READ_HANDOFF_RAW, and 0x13 ACCEPT_HANDOFF.
 */
async function prepareUsbBridgeExportView(params: {
  transport: RecorderTransport
  rpc: PendantUsbDeviceRpcPort
  recorderId: string
  session: ActiveBridgeSession
  signal: AbortSignal
  requireRetention: boolean
  checkGuard?: (() => Promise<void>) | undefined
  onStatus?: ((detail: string) => void) | undefined
}): Promise<{ session: ActiveBridgeSession; volumeId: string; generation: number }> {
  const { transport, rpc, recorderId, signal, requireRetention, checkGuard, onStatus } = params
  let session = params.session
  let volumeId = ''
  let generation = 0

  const renewIfNeeded = async () => {
    if (needsChannelRenewal(session)) {
      session = await openUsbBridgeChannel(transport, rpc, recorderId, signal)
    }
  }

  // Step 1: 0x11 PREPARE_RETENTION
  onStatus?.('正在准备吊坠存储视图…')
  {
    await renewIfNeeded()
    const step = await postDeviceWithRateRetry<UsbBridgeStepResponse>(
      rpc,
      '/api/v1/device/recorder/usb-bridge/read-step',
      { session_token: session.sessionToken, op: 'prepare_retention' },
      signal,
    )
    session.sessionToken = step.session_token
    session.expiresAtMs = step.expires_at_ms
    let frame = step.next_frames?.[0]
    if (!frame) throw new Error('桥接未返回 prepare_retention 指令帧')

    let retentionDone = false
    for (let attempt = 0; attempt < 64; attempt++) {
      signal.throwIfAborted()
      await checkGuard?.()
      await transport.write(Buffer.from(frame.frame_b64, 'base64'))
      const reply = await readExactJsc1Frame(transport, signal)
      session.lastDeviceFrameAtMs = Date.now()
      const willRenew = needsChannelRenewal(session)
      const nextStep = await postDeviceWithRateRetry<UsbBridgeStepResponse>(
        rpc,
        '/api/v1/device/recorder/usb-bridge/read-step',
        {
          session_token: session.sessionToken,
          op: willRenew ? 'unseal_only' : 'prepare_retention_continue',
          previous_replies: [{ kind: frame.kind, frames: [reply.frame.toString('base64')] }],
        },
        signal,
      )
      session.sessionToken = nextStep.session_token
      session.expiresAtMs = nextStep.expires_at_ms
      const decoded = nextStep.decoded_replies?.[0]
      if (!decoded) throw new Error('桥接未返回 prepare_retention 解密结果')
      if (decoded.status === 0) {
        if (decoded.volume_id) volumeId = decoded.volume_id
        if (decoded.generation) generation = decoded.generation
        retentionDone = true
        break
      }
      if (decoded.status === 4) {
        if (requireRetention) {
          throw new Error('吊坠保留区元数据异常，暂不支持释放空间（请放回充电盒或通过蓝牙格式化处理）')
        }
        // Read-only mirror path proceeds cleanly even if retention metadata is damaged (matches JW_Station).
        retentionDone = true
        break
      }
      if (decoded.status === 5) {
        await delay(20, undefined, { signal })
        if (willRenew) {
          session = await openUsbBridgeChannel(transport, rpc, recorderId, signal)
          const restarted = await postDeviceWithRateRetry<UsbBridgeStepResponse>(
            rpc,
            '/api/v1/device/recorder/usb-bridge/read-step',
            { session_token: session.sessionToken, op: 'prepare_retention' },
            signal,
          )
          session.sessionToken = restarted.session_token
          session.expiresAtMs = restarted.expires_at_ms
          frame = restarted.next_frames?.[0]
        } else {
          frame = nextStep.next_frames?.[0]
        }
        if (!frame) throw new Error('桥接未返回 prepare_retention 续步指令帧')
        continue
      }
      throw new Error(`准备吊坠存储视图失败（状态 ${decoded.status}）`)
    }
    if (!retentionDone) {
      throw new Error('吊坠存储视图长时间未就绪，请稍后重试')
    }
  }

  // Step 2: 0x10 PREPARE_EXPORT (bounded single-trip continuation loop up to 600 steps for full 512 MB flash)
  onStatus?.('正在准备吊坠录音索引…')
  {
    await renewIfNeeded()
    const step = await postDeviceWithRateRetry<UsbBridgeStepResponse>(
      rpc,
      '/api/v1/device/recorder/usb-bridge/read-step',
      { session_token: session.sessionToken, op: 'prepare_export' },
      signal,
    )
    session.sessionToken = step.session_token
    session.expiresAtMs = step.expires_at_ms
    let frame = step.next_frames?.[0]
    if (!frame) throw new Error('桥接未返回 prepare_export 指令帧')

    let exportPrepared = false
    let prevCompleted = 0
    for (let attempt = 0; attempt < 600; attempt++) {
      signal.throwIfAborted()
      await checkGuard?.()
      await transport.write(Buffer.from(frame.frame_b64, 'base64'))
      const reply = await readExactJsc1Frame(transport, signal)
      session.lastDeviceFrameAtMs = Date.now()
      const willRenew = needsChannelRenewal(session)
      const nextStep = await postDeviceWithRateRetry<UsbBridgeStepResponse>(
        rpc,
        '/api/v1/device/recorder/usb-bridge/read-step',
        {
          session_token: session.sessionToken,
          op: willRenew ? 'unseal_only' : 'prepare_export_continue',
          previous_replies: [{ kind: frame.kind, frames: [reply.frame.toString('base64')] }],
        },
        signal,
      )
      session.sessionToken = nextStep.session_token
      session.expiresAtMs = nextStep.expires_at_ms
      const decoded = nextStep.decoded_replies?.[0]
      if (!decoded) throw new Error('桥接未返回 prepare_export 解密结果')
      if (decoded.status === 0) {
        exportPrepared = true
        break
      }
      if (decoded.status === 5) {
        const completed = decoded.completed ?? 0
        const total = decoded.total ?? 0
        if (total > 0) {
          const pct = Math.min(99, Math.round((completed / total) * 100))
          onStatus?.(`正在准备吊坠录音索引 (${pct}%)…`)
        }
        const advanced = completed > prevCompleted
        if (advanced) prevCompleted = completed
        else await delay(20, undefined, { signal })
        if (willRenew) {
          session = await openUsbBridgeChannel(transport, rpc, recorderId, signal)
          const restarted = await postDeviceWithRateRetry<UsbBridgeStepResponse>(
            rpc,
            '/api/v1/device/recorder/usb-bridge/read-step',
            { session_token: session.sessionToken, op: 'prepare_export' },
            signal,
          )
          session.sessionToken = restarted.session_token
          session.expiresAtMs = restarted.expires_at_ms
          frame = restarted.next_frames?.[0]
        } else {
          frame = nextStep.next_frames?.[0]
        }
        if (!frame) throw new Error('桥接未返回 prepare_export 续步指令帧')
        continue
      }
      throw new Error(`准备录音索引失败（状态 ${decoded.status}）`)
    }
    if (!exportPrepared) {
      throw new Error('吊坠录音索引长时间未就绪，请稍后重试')
    }
  }

  return { session, volumeId, generation }
}

/**
 * Mirrors all recording blocks from a bound V4/LC3 pendant via usb-bridge
 * (0x11 PREPARE_RETENTION -> 0x10 PREPARE_EXPORT -> 0x14 LIST_BLOCKS -> batched 0x17 READ_HANDOFF_RAW)
 * into an account-isolated local directory with per-block JRH1/CRC32 verification and resume support.
 */
export async function mirrorBoundPendantViaUsbBridge(params: {
  transport: RecorderTransport
  rpc: PendantUsbDeviceRpcPort
  recorderId: string
  mirrorDir: string
  signal: AbortSignal
  onProgress?: (p: PendantUsbSyncProgress) => void
  checkGuard?: () => Promise<void>
}): Promise<PendantMirrorManifest> {
  const { transport, rpc, recorderId, mirrorDir, signal, onProgress, checkGuard } = params
  const blocksDir = join(mirrorDir, 'blocks')
  await mkdir(blocksDir, { recursive: true, mode: 0o700 })

  const report = (partial: Partial<PendantUsbSyncProgress> & Pick<PendantUsbSyncProgress, 'phase' | 'detail'>) => {
    onProgress?.({
      mirroredBlocks: 0,
      totalBlocks: 0,
      mirroredBytes: 0,
      totalBytes: 0,
      bytesPerSec: null,
      capturesTotal: 0,
      capturesUploaded: 0,
      capturesSkipped: 0,
      capturesFailed: 0,
      reclaimableBlocks: 0,
      reclaimableBytes: 0,
      ...partial,
    })
  }

  report({ phase: 'connecting', detail: '正在建立吊坠安全通道…' })
  let session = await openUsbBridgeChannel(transport, rpc, recorderId, signal)

  const renewIfNeeded = async () => {
    if (needsChannelRenewal(session)) {
      session = await openUsbBridgeChannel(transport, rpc, recorderId, signal)
    }
  }

  // Step 1 & 2: 0x11 PREPARE_RETENTION -> 0x10 PREPARE_EXPORT (matches JW_Station)
  const prepared = await prepareUsbBridgeExportView({
    transport,
    rpc,
    recorderId,
    session,
    signal,
    requireRetention: false,
    checkGuard,
    onStatus: detail => report({ phase: 'connecting', detail }),
  })
  session = prepared.session

  // Step 3: Paginate 0x14 LIST_BLOCKS using 64-bit composite key ((sequence << 32) | physical)
  // via single-trip list_blocks_continue (8 blocks per firmware page, up to 2048 blocks = 256 pages).
  let generation = prepared.generation
  let volumeId = prepared.volumeId
  const inventoryByPhysical = new Map<number, { sequence: number; physical: number }>()
  let lastKey = 0n
  let lastSequence = 0
  let lastPhysical = 0
  let hitPageLimit = true
  {
    await renewIfNeeded()
    let step = await postDeviceWithRateRetry<UsbBridgeStepResponse>(
      rpc,
      '/api/v1/device/recorder/usb-bridge/read-step',
      { session_token: session.sessionToken, op: 'list_blocks', after_sequence: 0, after_physical: 0 },
      signal,
    )
    session.sessionToken = step.session_token
    session.expiresAtMs = step.expires_at_ms
    let frame = step.next_frames?.[0]
    if (!frame) throw new Error('桥接未返回 list_blocks 指令帧')

    for (let page = 0; page < 512; page++) {
      signal.throwIfAborted()
      await checkGuard?.()
      await transport.write(Buffer.from(frame.frame_b64, 'base64'))
      const reply = await readExactJsc1Frame(transport, signal)
      session.lastDeviceFrameAtMs = Date.now()
      const needsRenew = needsChannelRenewal(session)
      const nextStep = await postDeviceWithRateRetry<UsbBridgeStepResponse>(
        rpc,
        '/api/v1/device/recorder/usb-bridge/read-step',
        {
          session_token: session.sessionToken,
          op: needsRenew ? 'unseal_only' : 'list_blocks_continue',
          previous_replies: [{ kind: frame.kind, frames: [reply.frame.toString('base64')] }],
        },
        signal,
      )
      session.sessionToken = nextStep.session_token
      session.expiresAtMs = nextStep.expires_at_ms
      const list = nextStep.decoded_replies?.[0]
      if (!list) throw new Error('桥接未返回 list_blocks 解密结果')
      if (list.status !== 0) throw new Error(`读取录音块列表失败（状态 ${list.status}）`)
      if (!generation && list.generation) generation = list.generation
      if (!volumeId && list.volume_id) volumeId = list.volume_id
      const batch = list.blocks ?? []
      if (batch.length === 0) {
        hitPageLimit = false
        break
      }
      let nextKey = lastKey
      let nextSequence = lastSequence
      let nextPhysical = lastPhysical
      for (const item of batch) {
        if (!Number.isInteger(item.sequence) || item.sequence <= 0 || item.sequence > 0xffffffff || !Number.isInteger(item.physical) || item.physical < 4 || item.physical >= 2048) {
          throw new Error(`吊坠块列表条目无效 (seq=${item.sequence}, blk=${item.physical})`)
        }
        const key = packLogicalBlockKey(item.sequence, item.physical)
        if (key <= nextKey) {
          throw new Error('吊坠块列表分页游标未递增，已中止读取以防死循环')
        }
        inventoryByPhysical.set(item.physical, item)
        nextKey = key
        nextSequence = item.sequence
        nextPhysical = item.physical
      }
      lastKey = nextKey
      lastSequence = nextSequence
      lastPhysical = nextPhysical
      report({ phase: 'connecting', detail: `正在读取吊坠录音列表（已发现 ${inventoryByPhysical.size} 块）…` })

      if (needsRenew) {
        session = await openUsbBridgeChannel(transport, rpc, recorderId, signal)
        const restarted = await postDeviceWithRateRetry<UsbBridgeStepResponse>(
          rpc,
          '/api/v1/device/recorder/usb-bridge/read-step',
          {
            session_token: session.sessionToken,
            op: 'list_blocks',
            after_sequence: lastSequence,
            after_physical: lastPhysical,
          },
          signal,
        )
        session.sessionToken = restarted.session_token
        session.expiresAtMs = restarted.expires_at_ms
        frame = restarted.next_frames?.[0]
      } else {
        frame = nextStep.next_frames?.[0]
      }
      if (!frame) throw new Error('桥接未返回下一页 list_blocks 指令帧')
    }
  }
  if (hitPageLimit) {
    throw new Error('吊坠块列表分页超过上限，已中止读取')
  }
  const inventory = [...inventoryByPhysical.values()].sort((a, b) => a.sequence - b.sequence || a.physical - b.physical)

  const existing = await loadMirrorManifest(mirrorDir)
  const manifest: PendantMirrorManifest = existing && existing.recorderId === recorderId
    && existing.generation === generation && existing.volumeId === volumeId
    ? { ...existing, totalBlocks: inventory.length, updatedAtMs: Date.now() }
    : {
        version: 1,
        recorderId,
        generation,
        volumeId,
        totalBlocks: inventory.length,
        blocks: [],
        receipts: existing && existing.recorderId === recorderId ? existing.receipts : {},
        updatedAtMs: Date.now(),
      }

  // Reconcile cached blocks strictly against current authoritative LIST_BLOCKS inventory,
  // require valid fileName + rawSha256Hex integrity check, and prune corrupt/orphan block files.
  const inventorySeqByPhysical = new Map<number, number>()
  for (const item of inventory) inventorySeqByPhysical.set(item.physical, item.sequence)

  const mirroredMap = new Map<number, MirroredBlockRecord>()
  const activeFileNames = new Set<string>()
  for (const b of manifest.blocks) {
    if (!SAFE_BLOCK_FILE_RE.test(b.fileName)) continue
    if (inventorySeqByPhysical.get(b.physicalBlock) !== b.blockSequence) continue
    const filePath = join(blocksDir, b.fileName)
    if (!b.rawSha256Hex) {
      await unlink(filePath).catch(() => undefined)
      continue
    }
    try {
      const st = await stat(filePath)
      if (st.size !== BLOCK_SIZE) {
        await unlink(filePath).catch(() => undefined)
        continue
      }
      const actual = createHash('sha256').update(await readFile(filePath)).digest('hex')
      if (actual !== b.rawSha256Hex) {
        await unlink(filePath).catch(() => undefined)
        continue
      }
      mirroredMap.set(b.physicalBlock, b)
      activeFileNames.add(b.fileName)
    } catch { /* missing or unreadable file will be re-read */ }
  }
  const dirEntries = await readdir(blocksDir).catch(() => [] as string[])
  for (const entry of dirEntries) {
    if (SAFE_BLOCK_FILE_RE.test(entry) && !activeFileNames.has(entry)) {
      await unlink(join(blocksDir, entry)).catch(() => undefined)
    }
  }

  const pending = inventory.filter(item => {
    const cached = mirroredMap.get(item.physical)
    return !cached || cached.blockSequence !== item.sequence
  })
  const totalBytes = inventory.length * BLOCK_SIZE
  const transferStartMs = Date.now()
  let sessionBytes = 0

  if (pending.length === 0) {
    manifest.blocks = [...mirroredMap.values()].sort((a, b) => a.blockSequence - b.blockSequence)
    manifest.totalBlocks = inventory.length
    await saveMirrorManifest(mirrorDir, manifest)
    report({
      phase: 'mirroring',
      detail: inventory.length === 0 ? '吊坠当前没有待读取的录音块' : '本机镜像已是最新',
      mirroredBlocks: inventory.length,
      totalBlocks: inventory.length,
      mirroredBytes: totalBytes,
      totalBytes,
    })
    return manifest
  }

  // Step 4: Batched 0x17 READ_HANDOFF_RAW with pipelined reply verification,
  // unified AKRS/AKRH status handling, exponential BUSY retry, BAD_BLOCK/UNAUTHORIZED skip,
  // and proactive session renewal.
  let cursor = 0
  let pendingReplies: Array<{ kind: string; frames: string[] }> = []
  const skippedBlocks = new Map<number, number>() // physicalBlock -> permanent skip status (7=BAD_BLOCK, 8=UNAUTHORIZED)

  const persistMirroredBlock = async (
    item: { sequence: number; physical: number },
    rawBlock: Buffer,
    digestHex: string,
  ) => {
    const fileName = `blk_${item.physical}_${item.sequence}.bin`
    const rawSha256Hex = createHash('sha256').update(rawBlock).digest('hex')
    await atomicWrite(join(blocksDir, fileName), rawBlock)
    mirroredMap.set(item.physical, {
      physicalBlock: item.physical,
      blockSequence: item.sequence,
      digestHex,
      rawSha256Hex,
      fileName,
      bytes: BLOCK_SIZE,
    })
    sessionBytes += BLOCK_SIZE
  }

  const persistManifestCheckpoint = async () => {
    manifest.blocks = [...mirroredMap.values()].sort((a, b) => a.blockSequence - b.blockSequence)
    manifest.updatedAtMs = Date.now()
    await saveMirrorManifest(mirrorDir, manifest)
  }

  const reportMirrorProgress = () => {
    const mirroredBytes = mirroredMap.size * BLOCK_SIZE
    const elapsedSec = Math.max(0.1, (Date.now() - transferStartMs) / 1000)
    const speed = Math.round(sessionBytes / elapsedSec)
    const pct = Math.min(99, Math.round(((mirroredMap.size + skippedBlocks.size) / Math.max(1, inventory.length)) * 100))
    const skipNote = skippedBlocks.size > 0 ? ` · 已跳过 ${skippedBlocks.size} 块不可读/非当前归属` : ''
    report({
      phase: 'mirroring',
      detail: `正在读取录音到电脑 (${pct}%)${skipNote}`,
      mirroredBlocks: mirroredMap.size,
      totalBlocks: inventory.length,
      mirroredBytes,
      totalBytes,
      bytesPerSec: speed,
    })
  }

  const readSingleBlockWithRetry = async (item: { sequence: number; physical: number }): Promise<boolean> => {
    for (let retry = 0; retry < BUSY_RETRY_DELAYS_MS.length; retry++) {
      signal.throwIfAborted()
      await checkGuard?.()
      await renewIfNeeded()
      const step = await postDeviceWithRateRetry<UsbBridgeStepResponse>(
        rpc,
        '/api/v1/device/recorder/usb-bridge/read-step',
        { session_token: session.sessionToken, op: 'read_handoff_batch', blocks: [item.physical] },
        signal,
      )
      session.sessionToken = step.session_token
      session.expiresAtMs = step.expires_at_ms
      const sealed = step.next_frames?.[0]
      if (!sealed) throw new Error('桥接未返回单块重试指令帧')
      await transport.write(Buffer.from(sealed.frame_b64, 'base64'))
      const jsc1 = await readExactJsc1Frame(transport, signal)
      session.lastDeviceFrameAtMs = Date.now()
      let rawBlock: Buffer | null = null
      let verified: { status: number; digestHex: string } | null = null
      if (jsc1.payloadLen === JSC1_SUCCESS_0X17_PAYLOAD_LEN) {
        rawBlock = await transport.readExactly(BLOCK_SIZE, AbortSignal.any([signal, AbortSignal.timeout(60_000)]))
        const trailer = await transport.readExactly(AKRH_TRAILER_BYTES, AbortSignal.any([signal, AbortSignal.timeout(10_000)]))
        verified = verifyAkrhTrailer(rawBlock, trailer)
      }
      const unsealed = await postDeviceWithRateRetry<UsbBridgeStepResponse>(
        rpc,
        '/api/v1/device/recorder/usb-bridge/read-step',
        {
          session_token: session.sessionToken,
          op: 'unseal_only',
          previous_replies: [{ kind: 'read_handoff_raw', frames: [jsc1.frame.toString('base64')] }],
        },
        signal,
      )
      session.sessionToken = unsealed.session_token
      session.expiresAtMs = unsealed.expires_at_ms
      const decoded = unsealed.decoded_replies?.[0]
      if (!decoded) throw new Error(`桥接未返回块 ${item.physical} 解密结果`)
      const effectiveStatus = decoded.status !== 0 ? decoded.status : (verified ? verified.status : 0)
      if (effectiveStatus === 0) {
        if (!rawBlock || !verified) {
          throw new Error(`块 ${item.physical} 返回成功状态但未收到原始数据流（payloadLen=${jsc1.payloadLen}）`)
        }
        await persistMirroredBlock(item, rawBlock, verified.digestHex)
        reportMirrorProgress()
        return true
      }
      if (effectiveStatus === 5) {
        await delay(BUSY_RETRY_DELAYS_MS[retry]!, undefined, { signal })
        continue
      }
      if (effectiveStatus === 7 || effectiveStatus === 8) {
        skippedBlocks.set(item.physical, effectiveStatus)
        reportMirrorProgress()
        return false
      }
      throw new Error(`读取块 ${item.physical} 失败（设备状态 ${effectiveStatus}）`)
    }
    // Persistent BUSY after ~9.75s exponential backoff: persist progress so resume keeps all
    // already-mirrored blocks, then surface a retryable error instead of silently dropping tail audio.
    await persistManifestCheckpoint()
    throw new Error(`吊坠区块 #${item.physical} 持续忙碌（状态 5），已保留本机已保全的 ${mirroredMap.size} 块，请稍后点击继续同步`)
  }

  while (cursor < pending.length) {
    signal.throwIfAborted()
    await checkGuard?.()

    if (needsChannelRenewal(session)) {
      if (pendingReplies.length > 0) {
        const flush = await postDeviceWithRateRetry<UsbBridgeStepResponse>(
          rpc,
          '/api/v1/device/recorder/usb-bridge/read-step',
          { session_token: session.sessionToken, op: 'unseal_only', previous_replies: pendingReplies },
          signal,
        )
        session.sessionToken = flush.session_token
        session.expiresAtMs = flush.expires_at_ms
        verifyDecodedHandoffReplies(flush.decoded_replies ?? [])
        pendingReplies = []
      }
      session = await openUsbBridgeChannel(transport, rpc, recorderId, signal)
    }

    const batch = pending.slice(cursor, cursor + HANDOFF_BATCH_SIZE)
    const step = await postDeviceWithRateRetry<UsbBridgeStepResponse>(
      rpc,
      '/api/v1/device/recorder/usb-bridge/read-step',
      {
        session_token: session.sessionToken,
        op: 'read_handoff_batch',
        blocks: batch.map(b => b.physical),
        ...(pendingReplies.length > 0 ? { previous_replies: pendingReplies } : {}),
      },
      signal,
    )
    session.sessionToken = step.session_token
    session.expiresAtMs = step.expires_at_ms
    verifyDecodedHandoffReplies(step.decoded_replies ?? [])
    pendingReplies = []

    const frames = step.next_frames ?? []
    if (frames.length !== batch.length) throw new Error('桥接返回的块读取指令数不匹配')

    const batchOutcomes: Array<{
      item: { sequence: number; physical: number }
      payloadLen: number
      hasRawStream: boolean
      trailerStatus: number
    }> = []
    let needsImmediateFlush = false

    for (let i = 0; i < batch.length; i++) {
      signal.throwIfAborted()
      const item = batch[i]!
      const sealed = frames[i]!
      await transport.write(Buffer.from(sealed.frame_b64, 'base64'))
      const jsc1 = await readExactJsc1Frame(transport, signal)
      session.lastDeviceFrameAtMs = Date.now()
      pendingReplies.push({ kind: 'read_handoff_raw', frames: [jsc1.frame.toString('base64')] })

      if (jsc1.payloadLen !== JSC1_SUCCESS_0X17_PAYLOAD_LEN) {
        // Error AKRS reply (no raw stream follows on wire). Keep consuming all batch frames so
        // server PendingCmds / TxSeq / RxSeq stay 100% aligned, then inspect exact statuses below.
        batchOutcomes.push({ item, payloadLen: jsc1.payloadLen, hasRawStream: false, trailerStatus: 0 })
        needsImmediateFlush = true
        continue
      }

      const rawBlock = await transport.readExactly(BLOCK_SIZE, AbortSignal.any([signal, AbortSignal.timeout(60_000)]))
      const trailer = await transport.readExactly(AKRH_TRAILER_BYTES, AbortSignal.any([signal, AbortSignal.timeout(10_000)]))
      const verified = verifyAkrhTrailer(rawBlock, trailer)
      batchOutcomes.push({ item, payloadLen: jsc1.payloadLen, hasRawStream: true, trailerStatus: verified.status })
      if (verified.status !== 0) {
        needsImmediateFlush = true
        continue
      }
      await persistMirroredBlock(item, rawBlock, verified.digestHex)
      reportMirrorProgress()
    }

    if (needsImmediateFlush) {
      const flushResp = await postDeviceWithRateRetry<UsbBridgeStepResponse>(
        rpc,
        '/api/v1/device/recorder/usb-bridge/read-step',
        { session_token: session.sessionToken, op: 'unseal_only', previous_replies: pendingReplies },
        signal,
      )
      session.sessionToken = flushResp.session_token
      session.expiresAtMs = flushResp.expires_at_ms
      const replies = flushResp.decoded_replies ?? []
      pendingReplies = []
      if (replies.length !== batchOutcomes.length) {
        throw new Error('服务端返回的块核验数量与本批请求不匹配')
      }

      const busyRetries: Array<{ sequence: number; physical: number }> = []
      for (let i = 0; i < batchOutcomes.length; i++) {
        const outcome = batchOutcomes[i]!
        const decoded = replies[i]!
        const effectiveStatus = decoded.status !== 0 ? decoded.status : outcome.trailerStatus
        if (effectiveStatus === 0) {
          if (!outcome.hasRawStream) {
            throw new Error(`块 ${outcome.item.physical} 返回成功状态但未收到原始数据流（payloadLen=${outcome.payloadLen}）`)
          }
          continue
        }
        if (effectiveStatus === 5) {
          busyRetries.push(outcome.item)
        } else if (effectiveStatus === 7 || effectiveStatus === 8) {
          // Hardware bad block (7) or mixed/prior-owner block (8): ensure strictly disjoint from mirroredMap/disk (never reclaimable).
          const existingRec = mirroredMap.get(outcome.item.physical)
          if (existingRec) {
            mirroredMap.delete(outcome.item.physical)
            await unlink(join(blocksDir, existingRec.fileName)).catch(() => undefined)
          }
          skippedBlocks.set(outcome.item.physical, effectiveStatus)
        } else {
          await persistManifestCheckpoint()
          throw new Error(`读取块 ${outcome.item.physical} 失败（设备状态 ${effectiveStatus}）`)
        }
      }
      await persistManifestCheckpoint()
      for (const retryItem of busyRetries) {
        await readSingleBlockWithRetry(retryItem)
      }
    }

    await persistManifestCheckpoint()
    cursor += batch.length
  }

  // Final verification flush for last batch's JSC1 AKRS replies
  if (pendingReplies.length > 0) {
    const finalResp = await postDeviceWithRateRetry<UsbBridgeStepResponse>(
      rpc,
      '/api/v1/device/recorder/usb-bridge/read-step',
      { session_token: session.sessionToken, op: 'unseal_only', previous_replies: pendingReplies },
      signal,
    )
    session.sessionToken = finalResp.session_token
    session.expiresAtMs = finalResp.expires_at_ms
    verifyDecodedHandoffReplies(finalResp.decoded_replies ?? [])
  }

  if (inventory.length > 0 && mirroredMap.size === 0 && skippedBlocks.size > 0) {
    const firstStatus = [...skippedBlocks.values()][0]
    throw new Error(`未能从吊坠读取到有效录音块（共跳过 ${skippedBlocks.size} 块，状态 ${firstStatus}）`)
  }

  return manifest
}

function verifyDecodedHandoffReplies(replies: readonly UsbBridgeDecodedReply[]): void {
  for (const r of replies) {
    if (r.status !== 0) {
      throw new Error(`服务端核验块 ${r.address} 响应失败（状态 ${r.status}）`)
    }
  }
}

interface UploadProtocolResponse {
  protocol_version: number
  multipart_part_bytes: number
  supported_carriers?: string[]
}

interface UploadStatusResponse {
  captures: Array<{
    capture_id: string
    session_id: string
    state: string
    carrier_kind?: string
    intake_closed?: boolean
  }>
}

interface PrepareSegmentOutcome {
  seq: number
  state: number
  action?: string
  delete_local?: boolean
  upload_mode?: string
  put_url?: string
  put_method?: string
  put_headers?: Record<string, string>
}

interface UploadPrepareResponse {
  capture_id: string
  binding_id: string
  session_id: string
  segment_ls: PrepareSegmentOutcome[]
}

interface UploadPartsResponse {
  parts: Array<{
    number: number
    size: number
    method: string
    url: string
    headers?: Record<string, string>
  }>
}

interface UploadSealResponse {
  complete: boolean
  deleted: boolean
  intake_closed: boolean
}

async function putFileRangeToPresignedUrl(
  filePath: string,
  offset: number,
  length: number,
  url: string,
  method: string,
  headers: Record<string, string> | undefined,
  signal: AbortSignal,
  fetchImpl: typeof fetch = fetch,
): Promise<void> {
  if (!Number.isInteger(offset) || offset < 0 || !Number.isInteger(length) || length <= 0) {
    throw new Error('分片上传偏移或长度无效')
  }
  const fileStat = await stat(filePath)
  if (offset + length > fileStat.size) {
    throw new Error('分片上传范围超出本地文件大小')
  }
  const handle = await open(filePath, 'r')
  try {
    const buf = Buffer.alloc(length)
    let pos = 0
    while (pos < length) {
      const { bytesRead } = await handle.read(buf, pos, length - pos, offset + pos)
      if (!bytesRead) throw new Error('读取上传分段文件不完整')
      pos += bytesRead
    }
    const resp = await fetchImpl(url, {
      method: method || 'PUT',
      headers: headers ?? {},
      body: buf,
      signal,
    })
    if (!resp.ok) {
      throw new Error(`对象存储上传失败 (HTTP ${resp.status})`)
    }
  } finally {
    await handle.close()
  }
}

/**
 * Packages mirrored V4/LC3 blocks offline and uploads every eligible capture to jotmo-device
 * using carrier_kind="desktop_usb" (deduplicated against charging-case uploads via SessionID).
 */
export async function packageAndUploadMirroredPendant(params: {
  rpc: PendantUsbDeviceRpcPort
  manifest: PendantMirrorManifest
  mirrorDir: string
  tzOffsetMs: number
  signal: AbortSignal
  onProgress?: (p: PendantUsbSyncProgress) => void
  checkGuard?: () => Promise<void>
  fetchImpl?: typeof fetch
}): Promise<{ manifest: PendantMirrorManifest; captures: PackagedV4Capture[]; reclaimableBlocks: number; reclaimableBytes: number }> {
  const { rpc, manifest, mirrorDir, tzOffsetMs, signal, onProgress, checkGuard, fetchImpl = fetch } = params
  const blocksDir = join(mirrorDir, 'blocks')
  const stagingDir = join(mirrorDir, 'packaged')

  // 1. Query server upload capabilities & verify desktop_usb carrier support.
  const proto = await rpc.postDevice<UploadProtocolResponse>(
    '/api/v1/device/recorder/upload/protocol',
    { supported_versions: [1] },
    signal,
  )
  const partSizeBytes = proto.multipart_part_bytes > 0 ? proto.multipart_part_bytes : 8 * 1024 * 1024
  if (Array.isArray(proto.supported_carriers) && !proto.supported_carriers.includes('desktop_usb')) {
    throw new Error('当前服务端尚未开启 desktop_usb 承运支持，请先部署后端更新')
  }

  onProgress?.({
    phase: 'packaging',
    detail: '正在本地解析并零转码打包录音…',
    mirroredBlocks: manifest.blocks.length,
    totalBlocks: manifest.totalBlocks,
    mirroredBytes: manifest.blocks.length * BLOCK_SIZE,
    totalBytes: manifest.totalBlocks * BLOCK_SIZE,
    bytesPerSec: null,
    capturesTotal: 0,
    capturesUploaded: 0,
    capturesSkipped: 0,
    capturesFailed: 0,
    reclaimableBlocks: 0,
    reclaimableBytes: 0,
  })

  // Clean stale temporary packaged files before fresh offline packaging (raw blocks remain intact).
  await rm(stagingDir, { recursive: true, force: true }).catch(() => undefined)

  const blockInputs: MirroredBlockInput[] = manifest.blocks
    .filter(b => SAFE_BLOCK_FILE_RE.test(b.fileName))
    .map(b => ({
      physicalBlock: b.physicalBlock,
      blockSequence: b.blockSequence,
      digestHex: b.digestHex,
      path: join(blocksDir, b.fileName),
    }))
  const packaged = await packageMirroredV4Blocks(blockInputs, stagingDir, { partSizeBytes, signal })
  manifest.blockCoverage = packaged.blockCoverage

  const eligible = packaged.captures.filter(c => c.complete && c.startAtMs !== null && c.endAtMs !== null)
  const failedPackageCount = packaged.captures.filter(c => !c.complete && !c.isLegacy).length
  const totalTracked = eligible.length + failedPackageCount
  let uploaded = 0
  let skipped = 0
  let failed = failedPackageCount

  const cleanupPackagedSegments = async (cap: PackagedV4Capture) => {
    for (const seg of cap.segments) {
      await unlink(seg.filePath).catch(() => undefined)
    }
  }

  const emitUpload = (detail: string) => {
    const rec = computeReclaimableBlocks(manifest)
    onProgress?.({
      phase: 'uploading',
      detail,
      mirroredBlocks: manifest.blocks.length,
      totalBlocks: manifest.totalBlocks,
      mirroredBytes: manifest.blocks.length * BLOCK_SIZE,
      totalBytes: manifest.totalBlocks * BLOCK_SIZE,
      bytesPerSec: null,
      capturesTotal: totalTracked,
      capturesUploaded: uploaded,
      capturesSkipped: skipped,
      capturesFailed: failed,
      reclaimableBlocks: rec.length,
      reclaimableBytes: rec.length * BLOCK_SIZE,
    })
  }

  // 2. Batch check cloud status first so already-uploaded captures skip instantly.
  const statusMap = new Map<string, { state: string; sessionId: string; carrierKind?: string; intakeClosed: boolean }>()
  for (let i = 0; i < eligible.length; i += 50) {
    signal.throwIfAborted()
    await checkGuard?.()
    const slice = eligible.slice(i, i + 50)
    const resp = await postDeviceWithRateRetry<UploadStatusResponse>(
      rpc,
      '/api/v1/device/recorder/upload/status',
      { recorder_id: manifest.recorderId, capture_ids: slice.map(c => c.captureId) },
      signal,
    )
    for (const item of resp.captures ?? []) {
      statusMap.set(item.capture_id, {
        state: item.state,
        sessionId: item.session_id,
        ...(item.carrier_kind ? { carrierKind: item.carrier_kind } : {}),
        intakeClosed: Boolean(item.intake_closed),
      })
    }
  }

  for (const cap of eligible) {
    signal.throwIfAborted()
    await checkGuard?.()
    const st = statusMap.get(cap.captureId)
    if (st && st.intakeClosed && (st.state === 'complete' || st.state === 'deleted')) {
      manifest.receipts[cap.captureId] = {
        captureId: cap.captureId,
        sessionId: st.sessionId || cap.sessionId,
        state: st.state === 'deleted' ? 'deleted' : 'complete',
        ...(st.carrierKind ? { carrierKind: st.carrierKind } : {}),
        ...(cap.startAtMs !== null ? { startAtMs: cap.startAtMs } : {}),
        confirmedAtMs: Date.now(),
      }
      skipped++
      await cleanupPackagedSegments(cap)
      emitUpload(`已上传 ${uploaded} 段 · 充电盒已同步跳过 ${skipped} 段`)
      continue
    }

    const captureDesc = {
      capture_id: cap.captureId,
      recorder_id: cap.recorderId,
      binding_id: cap.bindingId,
      binding_generation: cap.bindingGeneration,
      recording_proof: cap.recordingProof,
      recorder_firmware_version: cap.firmwareVersion,
      start_at: cap.startAtMs!,
    }

    try {
      // Upload all segments (if non-empty capture)
      if (cap.segments.length > 0) {
        for (let off = 0; off < cap.segments.length; off += 50) {
          const segBatch = cap.segments.slice(off, off + 50)
          const prep = await postDeviceWithRateRetry<UploadPrepareResponse>(
            rpc,
            '/api/v1/device/recorder/upload/prepare',
            {
              protocol_version: 1,
              carrier_kind: 'desktop_usb',
              tz_offset: tzOffsetMs,
              capture: captureDesc,
              segment_ls: segBatch.map(s => ({
                seq: s.seq,
                container: s.container,
                start_at: s.startAtMs,
                size: s.sizeBytes,
                ...(s.contentMd5 ? { content_md5: s.contentMd5 } : {}),
                ...(s.partMd5 ? { part_md5: s.partMd5 } : {}),
              })),
            },
            signal,
          )
          const toCommit: number[] = []
          const handledSeqs = new Set<number>()
          for (const outcome of prep.segment_ls ?? []) {
            const seg = segBatch.find(s => s.seq === outcome.seq)
            if (!seg) continue
            if (outcome.delete_local || outcome.action === 'delete_local') {
              handledSeqs.add(seg.seq)
              continue
            }
            if (outcome.upload_mode === 'multipart') {
              if (!seg.partMd5 || seg.partMd5.length === 0) {
                throw new Error(`分段 ${seg.seq} 缺少分片校验摘要，无法执行分片上传`)
              }
              const partNumbers = seg.partMd5.map((_, idx) => idx + 1)
              const partsResp = await postDeviceWithRateRetry<UploadPartsResponse>(
                rpc,
                '/api/v1/device/recorder/upload/parts',
                {
                  protocol_version: 1,
                  recorder_id: cap.recorderId,
                  capture_id: cap.captureId,
                  binding_id: cap.bindingId,
                  seq: seg.seq,
                  part_numbers: partNumbers,
                },
                signal,
              )
              const grantedParts = [...(partsResp.parts ?? [])].sort((a, b) => a.number - b.number)
              if (grantedParts.length !== partNumbers.length) {
                throw new Error(`分段 ${seg.seq} 分片授权数量不完整`)
              }
              let totalPartBytes = 0
              for (let idx = 0; idx < grantedParts.length; idx++) {
                const part = grantedParts[idx]!
                if (part.number !== idx + 1 || !Number.isInteger(part.size) || part.size <= 0) {
                  throw new Error(`分段 ${seg.seq} 分片编号或大小无效`)
                }
                totalPartBytes += part.size
              }
              if (totalPartBytes !== seg.sizeBytes) {
                throw new Error(`分段 ${seg.seq} 分片总字节数与本地分段大小不匹配`)
              }
              let partOffset = 0
              for (const part of grantedParts) {
                await putFileRangeToPresignedUrl(seg.filePath, partOffset, part.size, part.url, part.method, part.headers, signal, fetchImpl)
                partOffset += part.size
              }
              toCommit.push(seg.seq)
              handledSeqs.add(seg.seq)
            } else if (outcome.put_url) {
              await putFileRangeToPresignedUrl(seg.filePath, 0, seg.sizeBytes, outcome.put_url, outcome.put_method ?? 'PUT', outcome.put_headers, signal, fetchImpl)
              toCommit.push(seg.seq)
              handledSeqs.add(seg.seq)
            } else {
              throw new Error(`分段 ${seg.seq} 未返回有效的上传授权或去重状态`)
            }
          }
          for (const seg of segBatch) {
            if (!handledSeqs.has(seg.seq)) {
              throw new Error(`服务端遗漏分段 ${seg.seq} 的上传响应，已取消封口以保护原录音`)
            }
          }
          if (toCommit.length > 0) {
            await postDeviceWithRateRetry(
              rpc,
              '/api/v1/device/recorder/upload/commit',
              {
                protocol_version: 1,
                recorder_id: cap.recorderId,
                capture_id: cap.captureId,
                binding_id: cap.bindingId,
                seq_ls: toCommit,
              },
              signal,
            )
          }
        }
      }

      const seal = await postDeviceWithRateRetry<UploadSealResponse>(
        rpc,
        '/api/v1/device/recorder/upload/seal-capture',
        {
          protocol_version: 1,
          carrier_kind: 'desktop_usb',
          tz_offset: tzOffsetMs,
          capture: captureDesc,
          last_source_seq: cap.lastSourceSeq,
          capture_end: {
            end_at: cap.endAtMs!,
            reason: cap.interrupted ? 'interrupted' : 'stopped',
          },
        },
        signal,
      )
      // Strictly require seal.complete === true for 'complete' receipt; intake_closed without
      // complete (e.g. missing-range seal) MUST fail and keep local files intact to prevent data loss.
      if (seal.complete) {
        manifest.receipts[cap.captureId] = {
          captureId: cap.captureId,
          sessionId: cap.sessionId,
          state: 'complete',
          carrierKind: 'desktop_usb',
          ...(cap.startAtMs !== null ? { startAtMs: cap.startAtMs } : {}),
          confirmedAtMs: Date.now(),
        }
        uploaded++
      } else if (seal.deleted) {
        manifest.receipts[cap.captureId] = {
          captureId: cap.captureId,
          sessionId: cap.sessionId,
          state: 'deleted',
          carrierKind: 'desktop_usb',
          ...(cap.startAtMs !== null ? { startAtMs: cap.startAtMs } : {}),
          confirmedAtMs: Date.now(),
        }
        uploaded++
      } else {
        failed++
        emitUpload(`已上传 ${uploaded} 段，${failed} 段封口未完整确认（本地镜像已保留）`)
      }
      await saveMirrorManifest(mirrorDir, manifest)
      if (seal.complete || seal.deleted) {
        emitUpload(`已上传 ${uploaded} / ${totalTracked} 段，云端正在自动转写`)
      }
    } catch (err) {
      if (signal.aborted) throw err
      failed++
      const reason = err instanceof Error && err.message ? err.message : '网络或服务端异常'
      emitUpload(`已上传 ${uploaded} 段，${failed} 段待重试（${reason}，本地镜像已保留）`)
    } finally {
      // Clean temporary packaged artifacts once confirmed complete or deleted; keep raw blocks intact for audit/reclaim.
      const stAfter = manifest.receipts[cap.captureId]?.state
      if (stAfter === 'complete' || stAfter === 'deleted') {
        await cleanupPackagedSegments(cap)
      }
    }
  }

  manifest.updatedAtMs = Date.now()
  await saveMirrorManifest(mirrorDir, manifest)
  const reclaimable = computeReclaimableBlocks(manifest)
  return {
    manifest,
    captures: packaged.captures,
    reclaimableBlocks: reclaimable.length,
    reclaimableBytes: reclaimable.length * BLOCK_SIZE,
  }
}

/**
 * Computes the strict set of physical blocks eligible for safe custody reclamation:
 * - Zero unpackaged/corrupt/unknown pages in the block
 * - Every capture covered by the block has a durable cloud `complete` receipt (never unconfirmed or deleted by default)
 */
export function computeReclaimableBlocks(
  manifest: PendantMirrorManifest,
  options?: { allowDeleted?: boolean | undefined },
): Array<{ blockSequence: number; physicalBlock: number; digestHex: string; captureIds: string[] }> {
  const coverage = manifest.blockCoverage ?? []
  const out: Array<{ blockSequence: number; physicalBlock: number; digestHex: string; captureIds: string[] }> = []
  for (const blk of coverage) {
    if (blk.hasUnpackagedOrUnknown) continue
    if (blk.captureIds.length === 0) continue
    const allConfirmed = blk.captureIds.every(cid => {
      const r = manifest.receipts[cid]
      if (!r) return false
      return r.state === 'complete' || (options?.allowDeleted === true && r.state === 'deleted')
    })
    if (allConfirmed) {
      out.push({
        blockSequence: blk.blockSequence,
        physicalBlock: blk.physicalBlock,
        digestHex: blk.digestHex,
        captureIds: blk.captureIds,
      })
    }
  }
  return out.sort((a, b) => a.blockSequence - b.blockSequence || a.physicalBlock - b.physicalBlock)
}

/** Syncs server trusted clock to the bound pendant via usb-bridge 0x0E CAPTURE_CONTEXT. */
export async function syncBoundPendantClockViaUsbBridge(params: {
  transport: RecorderTransport
  rpc: PendantUsbDeviceRpcPort
  recorderId: string
  signal: AbortSignal
}): Promise<{ serverTimeMs: number }> {
  const { transport, rpc, recorderId, signal } = params
  const session = await openUsbBridgeChannel(transport, rpc, recorderId, signal)
  const step1 = await postDeviceWithRateRetry<UsbBridgeStepResponse>(
    rpc,
    '/api/v1/device/recorder/usb-bridge/control-step',
    { session_token: session.sessionToken, op: 'sync_time' },
    signal,
  )
  const frame = step1.next_frames?.[0]
  if (!frame) throw new Error('桥接未返回校时指令帧')
  await transport.write(Buffer.from(frame.frame_b64, 'base64'))
  const reply = await readExactJsc1Frame(transport, signal)
  const step2 = await postDeviceWithRateRetry<UsbBridgeStepResponse>(
    rpc,
    '/api/v1/device/recorder/usb-bridge/control-step',
    {
      session_token: step1.session_token,
      op: 'unseal_only',
      previous_replies: [{ kind: 'sync_time', frames: [reply.frame.toString('base64')] }],
    },
    signal,
  )
  const decoded = step2.decoded_replies?.[0]
  if (!decoded || decoded.status !== 0) {
    throw new Error(`吊坠校时失败（设备状态 ${decoded?.status ?? '未知'}）`)
  }
  return { serverTimeMs: step2.server_time_ms }
}

/**
 * Reclaims ONLY blocks whose raw 256 KiB NAND content has been independently parsed and
 * verified against jotmo-audio by jotmo-device (/verify-reclaim-block -> reclaim_tickets),
 * following JW_Recoder v2.5.6's exact protocol:
 * 1) 0x11 PREPARE_RETENTION + 0x10 PREPARE_EXPORT (required so export_view.scan.ready is true)
 * 2) Batched 0x13 ACCEPT_HANDOFF with single-trip reclaim_handoff_continue for cold-cache
 *    16-page cooperative hashing slices & retention journal commits (up to 512 BUSY retries/batch)
 * 3) Per-batch checkpoint + batched 0x15 MAINTAIN drain (more=1/BUSY continues, more=0 stops)
 */
export async function reclaimConfirmedBlocksViaUsbBridge(params: {
  transport: RecorderTransport
  rpc: PendantUsbDeviceRpcPort
  manifest: PendantMirrorManifest
  mirrorDir: string
  signal: AbortSignal
  allowDeleted?: boolean | undefined
  checkGuard?: () => Promise<void>
  onProgress?: (p: PendantUsbReclaimProgress) => void
  onBatchAccepted?: (batch: Array<{ blockSequence: number; physicalBlock: number }>) => Promise<void>
}): Promise<{ acceptedBlocks: number; reclaimedBlocks: number; acceptedBlockSequences: number[]; drained: boolean }> {
  const { transport, rpc, manifest, mirrorDir, signal, allowDeleted, checkGuard, onProgress, onBatchAccepted } = params
  const eligible = computeReclaimableBlocks(manifest, { allowDeleted })
  if (eligible.length === 0) {
    throw new Error('当前没有已完成云端确认对账的可释放区块')
  }
  const blockRecordByKey = new Map<string, MirroredBlockRecord>()
  for (const b of manifest.blocks) {
    if (SAFE_BLOCK_FILE_RE.test(b.fileName)) {
      blockRecordByKey.set(`${b.blockSequence}:${b.physicalBlock}`, b)
    }
  }
  const blocksDir = join(mirrorDir, 'blocks')

  let verifiedBlocks = 0
  let acceptedBlocks = 0
  let reclaimedBlocks = 0
  const acceptedBlockSequences: number[] = []
  const emitProgress = (phase: PendantUsbReclaimProgress['phase'], detail: string) => {
    onProgress?.({
      phase,
      detail,
      verifiedBlocks,
      acceptedBlocks,
      reclaimedBlocks,
      totalBlocks: eligible.length,
    })
  }

  await checkGuard?.()
  emitProgress('preparing', '正在建立吊坠安全通道…')
  let session = await openUsbBridgeChannel(transport, rpc, manifest.recorderId, signal)

  // Step 0: JW_Recoder v2.5.6 accept_handoff_batch_locked() returns -EBUSY (status 5)
  // unless 0x11 PREPARE_RETENTION + 0x10 PREPARE_EXPORT have initialized export_view.scan.ready.
  const prepared = await prepareUsbBridgeExportView({
    transport,
    rpc,
    recorderId: manifest.recorderId,
    session,
    signal,
    requireRetention: true,
    checkGuard,
    onStatus: detail => emitProgress('preparing', detail),
  })
  session = prepared.session
  if (!manifest.volumeId || !prepared.volumeId || prepared.volumeId.toLowerCase() !== manifest.volumeId.toLowerCase()) {
    throw new Error('吊坠卷标识已变更或不可验证（可能已格式化），已取消释放以保护数据')
  }
  if (manifest.generation > 0 && prepared.generation > 0 && prepared.generation !== manifest.generation) {
    throw new Error('吊坠卷代次已变更（可能已格式化），已取消释放以保护数据')
  }

  const renewIfNeeded = async () => {
    if (needsChannelRenewal(session)) {
      session = await openUsbBridgeChannel(transport, rpc, manifest.recorderId, signal)
    }
  }

  const drainMaintain = async (burstSize: number, maxBursts: number): Promise<boolean> => {
    const count = Math.min(MAINTAIN_BURST_SIZE, Math.max(1, burstSize))
    await renewIfNeeded()
    const first = await postDeviceWithRateRetry<UsbBridgeStepResponse>(
      rpc,
      '/api/v1/device/recorder/usb-bridge/control-step',
      { session_token: session.sessionToken, op: 'maintain_batch', maintain_count: count },
      signal,
    )
    session.sessionToken = first.session_token
    session.expiresAtMs = first.expires_at_ms
    let frames = first.next_frames ?? []
    if (frames.length === 0) return false

    let consecutiveAllBusy = 0
    for (let burst = 0; burst < maxBursts; burst++) {
      signal.throwIfAborted()
      await checkGuard?.()
      const replyGroups: Array<{ kind: string; frames: string[] }> = []
      for (const sealed of frames) {
        signal.throwIfAborted()
        await transport.write(Buffer.from(sealed.frame_b64, 'base64'))
        const reply = await readExactJsc1Frame(transport, signal)
        session.lastDeviceFrameAtMs = Date.now()
        replyGroups.push({ kind: 'maintain', frames: [reply.frame.toString('base64')] })
        if (reply.payloadLen !== JSC1_SUCCESS_0X15_PAYLOAD_LEN) {
          // status=5 BUSY (28B): settle 10ms like JW_Station before next maintain step.
          await delay(10, undefined, { signal })
        }
      }

      const isLastBurst = burst + 1 >= maxBursts
      const willRenew = needsChannelRenewal(session)
      const op = willRenew || isLastBurst ? 'unseal_only' : 'maintain_batch_continue'
      const nextStep = await postDeviceWithRateRetry<UsbBridgeStepResponse>(
        rpc,
        '/api/v1/device/recorder/usb-bridge/control-step',
        {
          session_token: session.sessionToken,
          op,
          previous_replies: replyGroups,
          ...(op === 'maintain_batch_continue' ? { maintain_count: count } : {}),
        },
        signal,
      )
      session.sessionToken = nextStep.session_token
      session.expiresAtMs = nextStep.expires_at_ms
      const decodedReplies = nextStep.decoded_replies ?? []
      if (decodedReplies.length !== replyGroups.length) return false

      let sawDrained = false
      let sawError = false
      let allBusy = true
      for (const r of decodedReplies) {
        if (r.status === 0) {
          allBusy = false
          if ((r.reclaimed ?? 0) === 0) {
            sawDrained = true
            break
          }
          continue
        }
        if (r.status === 5) continue
        allBusy = false
        sawError = true
        break
      }
      if (sawDrained) return true
      if (sawError || isLastBurst) return false
      if (allBusy) {
        consecutiveAllBusy++
        if (consecutiveAllBusy >= 8) return false
        await delay(50, undefined, { signal })
      } else {
        consecutiveAllBusy = 0
      }

      if (willRenew) {
        session = await openUsbBridgeChannel(transport, rpc, manifest.recorderId, signal)
        const restarted = await postDeviceWithRateRetry<UsbBridgeStepResponse>(
          rpc,
          '/api/v1/device/recorder/usb-bridge/control-step',
          { session_token: session.sessionToken, op: 'maintain_batch', maintain_count: count },
          signal,
        )
        session.sessionToken = restarted.session_token
        session.expiresAtMs = restarted.expires_at_ms
        frames = restarted.next_frames ?? []
      } else {
        frames = nextStep.next_frames ?? []
      }
      if (frames.length === 0) return false
    }
    return false
  }

  for (let i = 0; i < eligible.length; i += RECLAIM_BATCH_MAX) {
    signal.throwIfAborted()
    await checkGuard?.()
    const batch = eligible.slice(i, i + RECLAIM_BATCH_MAX)

    // Phase A: Server-authoritative block verification with bounded concurrency (4)
    const reclaimTickets = new Array<string>(batch.length)
    const batchAbort = new AbortController()
    const onParentAbort = () => batchAbort.abort(signal.reason)
    if (signal.aborted) batchAbort.abort(signal.reason)
    else signal.addEventListener('abort', onParentAbort, { once: true })
    try {
      let nextIdx = 0
      const workerCount = Math.min(VERIFY_RECLAIM_CONCURRENCY, batch.length)
      const workers = Array.from({ length: workerCount }, async () => {
        while (true) {
          const idx = nextIdx++
          if (idx >= batch.length) return
          batchAbort.signal.throwIfAborted()
          const blk = batch[idx]!
          const rec = blockRecordByKey.get(`${blk.blockSequence}:${blk.physicalBlock}`)
          if (!rec) {
            throw new Error(`本机镜像缺少区块 #${blk.physicalBlock} 文件，已取消释放以保护原录音`)
          }
          const rawBlock = await readFile(join(blocksDir, rec.fileName))
          if (rawBlock.length !== BLOCK_SIZE) {
            throw new Error(`本机镜像区块 #${blk.physicalBlock} 大小异常，已取消释放`)
          }
          const startMap: Record<string, number> = {}
          for (const cid of blk.captureIds) {
            const startAt = manifest.receipts[cid]?.startAtMs
            if (typeof startAt === 'number' && Number.isFinite(startAt) && startAt > 0) {
              startMap[cid] = Math.trunc(startAt)
            }
          }
          const verifyHeaders: Record<string, string> = {
            'X-USB-Bridge-Recorder-ID': manifest.recorderId,
            'X-USB-Bridge-Volume-ID': manifest.volumeId,
            'X-USB-Bridge-Block-Sequence': String(blk.blockSequence),
            'X-USB-Bridge-Physical-Block': String(blk.physicalBlock),
            ...(allowDeleted ? { 'X-USB-Bridge-Allow-Deleted': 'true' } : {}),
            ...(Object.keys(startMap).length > 0 ? { 'X-USB-Bridge-Capture-Start-Map': JSON.stringify(startMap) } : {}),
          }
          const verified = await postDeviceBinaryWithRateRetry<UsbBridgeVerifyReclaimBlockResponse>(
            rpc,
            '/api/v1/device/recorder/usb-bridge/verify-reclaim-block',
            rawBlock,
            verifyHeaders,
            batchAbort.signal,
          )
          if (!verified?.reclaim_ticket) {
            throw new Error(`服务端未签发区块 #${blk.physicalBlock} 的释放凭据`)
          }
          if (batchAbort.signal.aborted) return
          reclaimTickets[idx] = verified.reclaim_ticket
          verifiedBlocks++
          emitProgress('verifying', `正在向云端核验待释放区块 (${verifiedBlocks}/${eligible.length} 块)…`)
        }
      })
      await Promise.all(
        workers.map(p =>
          p.catch(err => {
            if (!batchAbort.signal.aborted) batchAbort.abort(err)
            throw err
          }),
        ),
      )
    } finally {
      signal.removeEventListener('abort', onParentAbort)
    }

    // Phase B: Renew USB channel if TTL margin or firmware 60s idle deadline approaches
    await renewIfNeeded()

    // Phase C: 0x13 ACCEPT_HANDOFF with cooperative BUSY(5) continuation (up to 512 attempts/batch)
    emitProgress('reclaiming', `正在向吊坠签收释放 (${acceptedBlocks}/${eligible.length} 块，已回收 ${reclaimedBlocks} 块)…`)
    const initStep = await postDeviceWithRateRetry<UsbBridgeStepResponse>(
      rpc,
      '/api/v1/device/recorder/usb-bridge/control-step',
      {
        session_token: session.sessionToken,
        op: 'reclaim_handoff',
        volume_id: manifest.volumeId,
        reclaim_tickets: reclaimTickets,
      },
      signal,
    )
    session.sessionToken = initStep.session_token
    session.expiresAtMs = initStep.expires_at_ms
    let frame = initStep.next_frames?.[0]
    if (!frame) throw new Error('桥接未返回签收释放指令帧')

    let batchAccepted = false
    for (let attempt = 0; attempt < 512; attempt++) {
      signal.throwIfAborted()
      await checkGuard?.()
      const stepStarted = Date.now()
      await transport.write(Buffer.from(frame.frame_b64, 'base64'))
      const reply = await readExactJsc1Frame(transport, signal)
      session.lastDeviceFrameAtMs = Date.now()

      const isLastAttempt = attempt + 1 >= 512
      const willRenew = needsChannelRenewal(session)
      const likelyOk = reply.payloadLen === JSC1_SUCCESS_0X13_PAYLOAD_LEN
      const op = willRenew || likelyOk || isLastAttempt ? 'unseal_only' : 'reclaim_handoff_continue'
      const nextStep = await postDeviceWithRateRetry<UsbBridgeStepResponse>(
        rpc,
        '/api/v1/device/recorder/usb-bridge/control-step',
        {
          session_token: session.sessionToken,
          op,
          previous_replies: [{ kind: 'reclaim_handoff', frames: [reply.frame.toString('base64')] }],
          ...(op === 'reclaim_handoff_continue'
            ? { volume_id: manifest.volumeId, reclaim_tickets: reclaimTickets }
            : {}),
        },
        signal,
      )
      session.sessionToken = nextStep.session_token
      session.expiresAtMs = nextStep.expires_at_ms
      const decoded = nextStep.decoded_replies?.[0]
      if (!decoded) {
        throw new Error('桥接未返回签收释放解密结果')
      }
      if (decoded.status === 0) {
        batchAccepted = true
        break
      }
      if (decoded.status === 5) {
        if (isLastAttempt) break
        if (Date.now() - stepStarted < 10) {
          await delay(10, undefined, { signal })
        }
        if (op === 'reclaim_handoff_continue') {
          frame = nextStep.next_frames?.[0]
        } else {
          if (willRenew) {
            session = await openUsbBridgeChannel(transport, rpc, manifest.recorderId, signal)
          }
          const restarted = await postDeviceWithRateRetry<UsbBridgeStepResponse>(
            rpc,
            '/api/v1/device/recorder/usb-bridge/control-step',
            {
              session_token: session.sessionToken,
              op: 'reclaim_handoff',
              volume_id: manifest.volumeId,
              reclaim_tickets: reclaimTickets,
            },
            signal,
          )
          session.sessionToken = restarted.session_token
          session.expiresAtMs = restarted.expires_at_ms
          frame = restarted.next_frames?.[0]
        }
        if (!frame) throw new Error('桥接未返回签收释放续步指令帧')
        continue
      }
      throw new Error(`吊坠签收释放失败（设备状态 ${decoded.status}）`)
    }
    if (!batchAccepted) {
      throw new Error('吊坠签收释放超时（设备持续忙碌），已完成的释放进度已保留，请重试')
    }

    // Phase D: Checkpoint accepted batch immediately before NAND erase drain
    acceptedBlocks += batch.length
    for (const item of batch) acceptedBlockSequences.push(item.blockSequence)
    await onBatchAccepted?.(batch.map(b => ({ blockSequence: b.blockSequence, physicalBlock: b.physicalBlock })))

    // Phase E: Drain erased & blank-verified space for this batch via batched 0x15 MAINTAIN
    emitProgress('maintaining', `正在擦除并回收吊坠空间 (${acceptedBlocks}/${eligible.length} 块，已回收 ${reclaimedBlocks} 块)…`)
    const pendingToDrain = Math.max(1, acceptedBlocks - reclaimedBlocks)
    const burstSize = Math.min(MAINTAIN_BURST_SIZE, Math.max(4, pendingToDrain * 6))
    const batchDrained = await drainMaintain(burstSize, 32)
    if (batchDrained) {
      reclaimedBlocks = acceptedBlocks
    }
    emitProgress('maintaining', `已签收释放 ${acceptedBlocks}/${eligible.length} 块（吊坠已回收 ${reclaimedBlocks} 块）`)
  }

  // Final drain pass if any earlier batch stopped early
  if (reclaimedBlocks < acceptedBlocks) {
    emitProgress('maintaining', `正在完成吊坠剩余空间回收 (${acceptedBlocks}/${eligible.length} 块)…`)
    if (await drainMaintain(MAINTAIN_BURST_SIZE, 64)) {
      reclaimedBlocks = acceptedBlocks
    }
  }

  return {
    acceptedBlocks,
    reclaimedBlocks,
    acceptedBlockSequences,
    drained: reclaimedBlocks >= acceptedBlocks,
  }
}
