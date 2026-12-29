// PARITY_SPEC: docs/feature-parity/local-case-usb-management.md (跨端对齐必读：CP210x 复位冷启/Mux 双仓与稳态切仓 STATUS 收敛协议)
import { randomBytes } from 'node:crypto'
import { StringDecoder } from 'node:string_decoder'
import { setTimeout as delay } from 'node:timers/promises'
import type { CaseSerialTransport } from './serial.js'
import type { CaseUsbEnvironment } from './contract.js'

const FW_BLE_MAGIC_0 = 0xf0
const FW_BLE_MAGIC_1 = 0x5a
const FW_BLE_HDR_LEN = 12
const FW_BLE_BLOCK_SIZE = 4096
const FW_BLE_STRIDE_DEFAULT = 200
const MAX_QUEUED_UART_LINES = 512

/**
 * Thrown strictly when FW_BLE_COMMIT for a recorder was dispatched to the charging case
 * and the UART response was lost/timed out/disconnected before FW_BLE_DONE or FW_BLE_ERR.
 * The case may still be autonomously flashing/activating the pendant on io_worker.
 */
export class CaseCommitOutcomeUnknownError extends Error {
  readonly code = 'PENDANT_COMMIT_OUTCOME_UNKNOWN'
  constructor(message = '吊坠提交指令已送达充电盒，但串口连接中断，充电盒可能仍在自主刷写与激活吊坠') {
    super(message)
    this.name = 'CaseCommitOutcomeUnknownError'
  }
}

/**
 * Thrown strictly when FW_BLE_COMMIT for the charging case itself was dispatched
 * and the UART response was lost/timed out/disconnected before FW_BLE_DONE or FW_BLE_ERR.
 * The case may be rebooting into a new image pending its 30s health verification window.
 */
export class CaseSelfCommitOutcomeUnknownError extends Error {
  readonly code = 'CASE_COMMIT_OUTCOME_UNKNOWN'
  constructor(message = '新固件提交指令已送达充电盒，请保持供电且勿拔线，等待充电盒完成启动校验后再核对状态') {
    super(message)
    this.name = 'CaseSelfCommitOutcomeUnknownError'
  }
}

export interface CaseProofPayload {
  environment: CaseUsbEnvironment
  device_id: string
  proof_version: number
  credential_version: number
  proof_ts: number
  proof_nonce: string
  proof_sign: string
}

export interface QueryStatusSettledOptions {
  /** Expected logged-in environment; short-circuits immediately on frame #1 when mismatched or unknown. */
  expectedEnv?: CaseUsbEnvironment | undefined
  /** Maximum total wall-clock budget (ms) for follow-up STATUS settle polls after frame #1. Defaults to 8500ms. */
  settleBudgetMs?: number | undefined
  /** Optional explicit cap on follow-up STATUS retries. */
  maxAttempts?: number | undefined
}

export interface ParsedDeviceIdentity {
  deviceType: string | null
  deviceId: string | null
  firmware: string | null
  bootId: string | null
  protection: string | null
  production: number | null
  mpSeq: number | null
  isMassProduction: boolean
}

export interface ParsedCaseSyncTask {
  state: string | null
  phase: string | null
  serial: string | null
  bytes: number | null
  totalBytes: number | null
  itemBytes: number | null
  itemTotalBytes: number | null
  percent: number | null
  rateBps: number | null
  retryCount: number | null
  retryInS: number | null
  reason: string | null
  rechecking: boolean
  lowSpace: boolean
}

export interface ParsedCaseUploadTask {
  state: string | null
  phase: string | null
  queueTotalKnown: boolean
  queueBytes: number | null
  queueTotalBytes: number | null
  itemBytes: number | null
  itemTotalBytes: number | null
  streamBytes: number | null
  streamMs: number | null
  rateBps: number | null
  pendingCount: number | null
  blockedCount: number | null
  blockedReason: string | null
  retryCount: number | null
  retryInS: number | null
  reason: string | null
  continuing: boolean
}

export interface ParsedCaseStatus {
  rawJson: string
  caseId: string
  environment: CaseUsbEnvironment | null
  firmware: string | null
  firmwareElfSha256: string | null
  fwOtaProto: number
  fwUartFrame: boolean
  otaState: 'valid' | 'pending_verify' | 'unknown'
  otaStateReported: boolean
  uptimeMs: number | null
  seq: number | null
  sampledAtMillis: number
  otaBusy: boolean
  otaPhase: string | null
  otaTransport: string | null
  bindingRev: number | null
  bootId: string | null
  externalPower: boolean | null
  batteryPct: number | null
  batteryMv: number | null
  charging: boolean | null
  rail: string | null
  railReason: string | null
  wifiConnected: boolean | null
  wifiConfigured: boolean | null
  wifiSsid: string | null
  wifiInhibited: boolean | null
  sdMounted: boolean | null
  sdState: string | null
  sdSampleState: string | null
  sdHealth: string | null
  sdWriteBlocked: boolean | null
  sdAutoClean: boolean | null
  sdTotalBytes: number | null
  sdFreeBytes: number | null
  sdUsedBytes: number | null
  syncAuto: boolean | null
  uploadAuto: boolean | null
  pendantBadBlocks: number | null
  syncRunning: boolean
  uploadRunning: boolean
  uploadPaused: boolean
  ownershipWiping: boolean
  syncTask: ParsedCaseSyncTask | null
  uploadTask: ParsedCaseUploadTask | null
  usbSnapshotValid: boolean | null
  usbScanPending: boolean
  hasUnidentifiedFreshRecorder: boolean
  recorders: Array<{
    serial: string
    usbLive: boolean
    observedAgeS: number | null
    fresh: boolean
    bay: number | null
    firmwareVersion: string | null
    recoveryMode: boolean
    readState: string | null
    readReason: string | null
    authState: string | null
    badBlocks: number | null
  }>
}

export function fwBleCrc16(hdr10: Uint8Array, payload: Uint8Array): number {
  let crc = 0xffff
  const feed = (buf: Uint8Array) => {
    for (let i = 0; i < buf.length; i++) {
      crc ^= (buf[i]! << 8) & 0xffff
      for (let b = 0; b < 8; b++) {
        crc = (crc & 0x8000) ? (((crc << 1) ^ 0x1021) & 0xffff) : ((crc << 1) & 0xffff)
      }
    }
  }
  feed(hdr10)
  feed(payload)
  return crc
}

export function buildFwUartFrameCommand(
  blockOffset: number,
  subIdx: number,
  subTotal: number,
  payload: Uint8Array,
): string {
  const frame = Buffer.alloc(FW_BLE_HDR_LEN + payload.length)
  frame[0] = FW_BLE_MAGIC_0
  frame[1] = FW_BLE_MAGIC_1
  frame.writeUInt32LE(blockOffset >>> 0, 2)
  frame[6] = subIdx & 0xff
  frame[7] = subTotal & 0xff
  frame.writeUInt16LE(payload.length, 8)
  const crc = fwBleCrc16(frame.subarray(0, 10), payload)
  frame.writeUInt16LE(crc, 10)
  Buffer.from(payload.buffer, payload.byteOffset, payload.byteLength).copy(frame, FW_BLE_HDR_LEN)
  return `FW_UART_FRAME ${frame.toString('base64')}`
}

function asBoolOrNull(v: unknown): boolean | null {
  return typeof v === 'boolean' ? v : null
}

function asNumberOrNull(v: unknown): number | null {
  return typeof v === 'number' && Number.isFinite(v) ? v : null
}

function asStringOrNull(v: unknown): string | null {
  return typeof v === 'string' && v.trim() !== '' ? v.trim() : null
}

/** Preserve exact non-empty SSID strings including legal trailing spaces. */
function asPreservedStringOrNull(v: unknown): string | null {
  return typeof v === 'string' && v.length > 0 ? v : null
}

function asNonNegativeIntOrNull(v: unknown): number | null {
  return typeof v === 'number' && Number.isFinite(v) && v >= 0 ? Math.floor(v) : null
}

function parseSyncTask(raw: unknown): ParsedCaseSyncTask | null {
  if (!raw || typeof raw !== 'object') return null
  const obj = raw as Record<string, unknown>
  const state = asStringOrNull(obj.state)?.toLowerCase() ?? null
  const phase = asStringOrNull(obj.phase)?.toLowerCase() ?? null
  const serialRaw = asStringOrNull(obj.recorder ?? obj.serial)?.toUpperCase() ?? null
  const serial = serialRaw && /^[0-9A-F]{16}$/.test(serialRaw) ? serialRaw : null
  const itemBytes = asNonNegativeIntOrNull(obj.item_bytes)
  const itemTotalBytes = asNonNegativeIntOrNull(obj.item_total_bytes)
  const bytes = asNonNegativeIntOrNull(obj.bytes ?? obj.sent_bytes ?? obj.done_bytes ?? obj.item_bytes)
  const totalBytes = asNonNegativeIntOrNull(obj.total_bytes ?? obj.expected_bytes ?? obj.item_total_bytes)
  const percent = asNumberOrNull(obj.percent ?? obj.progress_pct)
  const rateBps = asNonNegativeIntOrNull(obj.rate_bps ?? obj.last_rate_bps)
  const retryCount = asNonNegativeIntOrNull(obj.retry_count)
  const retryInS = asNonNegativeIntOrNull(obj.retry_in_s)
  const reason = asStringOrNull(obj.reason)
  const rechecking = obj.rechecking === true
  const lowSpace = obj.low_space === true
  if (
    !state &&
    !phase &&
    !serial &&
    bytes === null &&
    totalBytes === null &&
    itemBytes === null &&
    itemTotalBytes === null &&
    reason === null &&
    !lowSpace
  ) {
    return null
  }
  return {
    state,
    phase,
    serial,
    bytes,
    totalBytes,
    itemBytes,
    itemTotalBytes,
    percent,
    rateBps,
    retryCount,
    retryInS,
    reason,
    rechecking,
    lowSpace,
  }
}

function parseUploadTask(raw: unknown): ParsedCaseUploadTask | null {
  if (!raw || typeof raw !== 'object') return null
  const obj = raw as Record<string, unknown>
  const state = asStringOrNull(obj.state)?.toLowerCase() ?? null
  const phase = asStringOrNull(obj.phase)?.toLowerCase() ?? null
  const queueTotalKnown = obj.queue_total_known === true
  const itemBytes = asNonNegativeIntOrNull(obj.item_bytes ?? obj.file_sent_bytes)
  const itemTotalBytes = asNonNegativeIntOrNull(obj.item_total_bytes ?? obj.file_total_bytes)
  const queueBytes = asNonNegativeIntOrNull(
    obj.queue_bytes ?? obj.queue_sent_bytes ?? (queueTotalKnown ? obj.item_bytes : null) ?? obj.sent_bytes,
  )
  const queueTotalBytes = asNonNegativeIntOrNull(
    obj.queue_total_bytes ?? (queueTotalKnown ? obj.item_total_bytes : null) ?? obj.total_bytes,
  )
  const streamBytes = asNonNegativeIntOrNull(obj.stream_bytes)
  const streamMs = asNonNegativeIntOrNull(obj.stream_ms)
  const rateBps = asNonNegativeIntOrNull(obj.rate_bps ?? obj.last_rate_bps)
  const pendingCount = asNonNegativeIntOrNull(obj.pending_count ?? obj.remaining_count)
  const blockedCount = asNonNegativeIntOrNull(obj.blocked_count)
  const blockedReason = asStringOrNull(obj.blocked_reason)
  const retryCount = asNonNegativeIntOrNull(obj.retry_count)
  const retryInS = asNonNegativeIntOrNull(obj.retry_in_s)
  const reason = asStringOrNull(obj.reason)
  const continuing = obj.continuing === true
  if (
    !state &&
    !phase &&
    !queueTotalKnown &&
    itemBytes === null &&
    itemTotalBytes === null &&
    pendingCount === null &&
    blockedCount === null &&
    blockedReason === null &&
    reason === null
  ) {
    return null
  }
  return {
    state,
    phase,
    queueTotalKnown,
    queueBytes,
    queueTotalBytes,
    itemBytes,
    itemTotalBytes,
    streamBytes,
    streamMs,
    rateBps,
    pendingCount,
    blockedCount,
    blockedReason,
    retryCount,
    retryInS,
    reason,
    continuing,
  }
}

export function parseCaseStatusJson(
  rawInput: string | Record<string, unknown>,
  preambleLines: readonly string[] = [],
  sampledAtMillis: number = Date.now(),
): ParsedCaseStatus {
  const rawJson = typeof rawInput === 'string' ? rawInput.trim().replace(/^CASE:\s*/, '') : JSON.stringify(rawInput)
  const doc = (typeof rawInput === 'string' ? JSON.parse(rawJson) : rawInput) as Record<string, unknown>
  const caseId = asStringOrNull(doc.case_id)
  if (!caseId) {
    throw new Error('充电盒 STATUS 缺少 case_id')
  }
  const envRaw = asStringOrNull(doc.environment)
  const environment: CaseUsbEnvironment | null =
    envRaw === 'production' || envRaw === 'test' ? envRaw : null
  const otaStateRaw = asStringOrNull(doc.ota_state)
  const otaStateReported = otaStateRaw !== null
  const otaState: 'valid' | 'pending_verify' | 'unknown' =
    otaStateRaw === 'valid' || otaStateRaw === 'pending_verify' ? otaStateRaw : 'unknown'
  const uptimeMs = asNumberOrNull(doc.uptime_ms)

  const rail = asStringOrNull(doc.rail)
  const usbSnapshotValid = asBoolOrNull(doc.usb_snapshot_valid)
  const hasRecordersArray = Array.isArray(doc.recorders)
  const hasObservationsArray = Array.isArray(doc.usb_observations)

  const rawRecs =
    hasRecordersArray && (doc.recorders as unknown[]).length > 0
      ? (doc.recorders as unknown[])
      : hasObservationsArray
        ? (doc.usb_observations as unknown[])
        : []

  const recorders: ParsedCaseStatus['recorders'] = []
  let hasUnidentifiedFreshRecorder = false
  for (const item of rawRecs) {
    if (!item || typeof item !== 'object') continue
    const rec = item as Record<string, unknown>
    const usbLive = rec.usb_live !== false
    const observedAgeS = asNumberOrNull(rec.observed_age_s)
    const fresh = rail !== 'off' && (usbLive || (observedAgeS !== null && observedAgeS >= 0 && observedAgeS <= 15))
    const serial = asStringOrNull(rec.serial)?.toUpperCase()
    if (!serial || !/^[0-9A-F]{16}$/.test(serial)) {
      if (fresh) {
        // Hub models can emit live online rows with an empty/unresolved serial descriptor
        // while usb_snapshot_valid stays true. Never fabricate identity; mark scan incomplete.
        hasUnidentifiedFreshRecorder = true
      }
      continue
    }
    recorders.push({
      serial,
      usbLive,
      observedAgeS,
      fresh,
      bay: asNumberOrNull(rec.bay),
      firmwareVersion: asStringOrNull(rec.firmware_version),
      recoveryMode: rec.recovery_mode === true,
      readState: asStringOrNull(rec.read_state),
      readReason: asStringOrNull(rec.read_reason),
      authState: asStringOrNull(rec.auth_state),
      badBlocks: asNonNegativeIntOrNull(rec.bad_blocks),
    })
  }

  const usbScanPending =
    doc.usb_scan_pending === true ||
    usbSnapshotValid === false ||
    hasUnidentifiedFreshRecorder ||
    (hasRecordersArray && (doc.recorders as unknown[]).length === 0 && hasObservationsArray && (doc.usb_observations as unknown[]).length > 0)

  // Parse legacy 46cfc30 & UART STATUS preamble lines (emitted BEFORE CASE: JSON by JW_Station command.c):
  //   OTA : rebooting | downloading (wifi) | BLE ingest, N bytes left
  //   RECOTA: pushing | downloading (uart|ble|http) | diagnostic running
  //   FWOTA: busy
  //   BINDREV: <uint64>
  // Note: "RECOTA: staged ...", "RECOTA: no image staged", and "RECOTA: storage busy" are NOT active OTA.
  let legacyOtaBusy = false
  let legacyOtaPhase: string | null = null
  let legacyOtaTransport: string | null = null
  let preambleBindingRev: number | null = null
  for (const rawPre of preambleLines) {
    const line = rawPre.trim()
    const otaMatch = /^OTA\s*:\s*(.+)$/i.exec(line)
    if (otaMatch) {
      const val = otaMatch[1]!.trim()
      if (/^rebooting\b/i.test(val)) {
        legacyOtaBusy = true
        legacyOtaPhase = 'rebooting'
      } else if (/^downloading\b/i.test(val)) {
        legacyOtaBusy = true
        legacyOtaPhase = 'downloading'
        if (/wifi/i.test(val)) legacyOtaTransport = 'wifi'
      } else if (/^ble\s+ingest\b/i.test(val)) {
        legacyOtaBusy = true
        legacyOtaPhase = 'receiving'
        legacyOtaTransport = 'ble'
      }
      continue
    }
    const recOtaMatch = /^RECOTA\s*:\s*(.+)$/i.exec(line)
    if (recOtaMatch) {
      const val = recOtaMatch[1]!.trim()
      if (/^pushing\b/i.test(val)) {
        legacyOtaBusy = true
        legacyOtaPhase = 'flashing'
      } else if (/^downloading\b/i.test(val)) {
        legacyOtaBusy = true
        legacyOtaPhase = 'downloading'
        if (/\(ble\)/i.test(val)) legacyOtaTransport = 'ble'
        else if (/\(http\)/i.test(val)) legacyOtaTransport = 'wifi'
        else if (/\(uart\)/i.test(val)) legacyOtaTransport = 'uart'
      } else if (/^diagnostic\s+running\b/i.test(val)) {
        legacyOtaBusy = true
        legacyOtaPhase = 'verifying'
      }
      continue
    }
    if (/^FWOTA\s*:\s*busy\b/i.test(line)) {
      legacyOtaBusy = true
      legacyOtaPhase ??= 'flashing'
      continue
    }
    const bindRevMatch = /^BINDREV\s*:\s*(\d+)$/i.exec(line)
    if (bindRevMatch) {
      const parsedRev = Number(bindRevMatch[1])
      if (Number.isSafeInteger(parsedRev) && parsedRev > 0) {
        preambleBindingRev = parsedRev
      }
    }
  }

  const otaObj = doc.ota && typeof doc.ota === 'object' ? (doc.ota as Record<string, unknown>) : null
  const jsonOtaPhase = otaObj ? asStringOrNull(otaObj.phase)?.toLowerCase() ?? null : null
  const jsonOtaTransport = otaObj ? asStringOrNull(otaObj.transport)?.toLowerCase() ?? null : null
  const jsonOtaBusy = jsonOtaPhase !== null && !['done', 'error', 'idle'].includes(jsonOtaPhase)
  const otaBusy = jsonOtaBusy || legacyOtaBusy
  const otaPhase = jsonOtaPhase ?? legacyOtaPhase
  const otaTransport = jsonOtaTransport ?? legacyOtaTransport

  const bindingRevRaw = asNumberOrNull(doc.binding_rev)
  const docBindingRev = bindingRevRaw !== null && Number.isSafeInteger(bindingRevRaw) && bindingRevRaw > 0 ? bindingRevRaw : null
  const bindingRev = docBindingRev ?? preambleBindingRev

  const sdTotalBytes = asNumberOrNull(doc.sd_total_bytes)
  const sdFreeBytes = asNumberOrNull(doc.sd_free_bytes)
  const sdUsedBytes =
    sdTotalBytes !== null && sdFreeBytes !== null && sdTotalBytes >= 0 && sdFreeBytes >= 0
      ? Math.max(0, sdTotalBytes - sdFreeBytes)
      : null
  const seqRaw = asNumberOrNull(doc.seq)
  const seq = seqRaw !== null && Number.isSafeInteger(seqRaw) && seqRaw >= 0 ? seqRaw : null

  return {
    rawJson,
    caseId,
    environment,
    firmware: asStringOrNull(doc.firmware),
    firmwareElfSha256: asStringOrNull(doc.firmware_elf_sha256)?.toLowerCase() ?? null,
    fwOtaProto: asNumberOrNull(doc.fw_ota_proto) ?? 0,
    fwUartFrame: doc.fw_uart_frame === true,
    otaState,
    otaStateReported,
    uptimeMs,
    seq,
    sampledAtMillis,
    otaBusy,
    otaPhase,
    otaTransport,
    bindingRev,
    bootId: asStringOrNull(doc.boot_id),
    externalPower: asBoolOrNull(doc.external_power),
    batteryPct: asNumberOrNull(doc.battery_pct),
    batteryMv: asNumberOrNull(doc.battery_mv),
    charging: asBoolOrNull(doc.charging),
    rail,
    railReason: asStringOrNull(doc.rail_reason),
    wifiConnected: asBoolOrNull(doc.wifi_connected),
    wifiConfigured: asBoolOrNull(doc.wifi_configured),
    wifiSsid: asPreservedStringOrNull(doc.wifi_ssid),
    wifiInhibited: asBoolOrNull(doc.wifi_inhibited),
    sdMounted: asBoolOrNull(doc.sd_mounted),
    sdState: asStringOrNull(doc.sd_state),
    sdSampleState: asStringOrNull(doc.sd_sample_state),
    sdHealth: asStringOrNull(doc.sd_health),
    sdWriteBlocked: asBoolOrNull(doc.sd_write_blocked),
    sdAutoClean: asBoolOrNull(doc.sd_auto_clean),
    sdTotalBytes,
    sdFreeBytes,
    sdUsedBytes,
    syncAuto: asBoolOrNull(doc.sync_auto),
    uploadAuto: asBoolOrNull(doc.upload_auto),
    pendantBadBlocks: asNonNegativeIntOrNull(doc.pendant_bad_blocks),
    syncRunning: doc.sync_running === true,
    uploadRunning: doc.upload_running === true,
    uploadPaused: doc.upload_paused === true,
    ownershipWiping: doc.ownership_wiping === true,
    syncTask: parseSyncTask(doc.sync_task),
    uploadTask: parseUploadTask(doc.upload_task),
    usbSnapshotValid,
    usbScanPending,
    hasUnidentifiedFreshRecorder,
    recorders,
  }
}

export class CaseUartClient {
  private readonly utf8Decoder = new StringDecoder('utf8')
  private lineRemainder = ''
  private queuedLines: string[] = []

  constructor(private readonly transport: CaseSerialTransport) {}

  private ingest(chunk: Buffer): void {
    const text = this.lineRemainder + this.utf8Decoder.write(chunk)
    const parts = text.split(/\r?\n/)
    this.lineRemainder = parts.pop() ?? ''
    for (const raw of parts) {
      // Preserve raw leading/trailing spaces (needed for WIFI_SCAN double-space rows & trailing-space SSIDs).
      const line = raw.endsWith('\r') ? raw.slice(0, -1) : raw
      if (line.length === 0) continue
      this.queuedLines.push(line)
      if (this.queuedLines.length > MAX_QUEUED_UART_LINES) {
        this.queuedLines.shift()
      }
    }
    if (this.lineRemainder.length > 8192) {
      this.lineRemainder = this.lineRemainder.slice(-4096)
    }
  }

  /** Read next raw line preserving whitespace; callers trim only when matching tokens. */
  async nextRawLine(timeoutMs: number, signal?: AbortSignal): Promise<string> {
    const deadline = Date.now() + timeoutMs
    while (true) {
      if (this.queuedLines.length > 0) {
        return this.queuedLines.shift()!
      }
      const remaining = deadline - Date.now()
      if (remaining <= 0) {
        throw new Error('等待充电盒串口回复超时')
      }
      const chunk = await this.transport.readChunk(remaining, signal)
      if (chunk.length > 0) {
        this.ingest(chunk)
      }
    }
  }

  private async nextLine(timeoutMs: number, signal?: AbortSignal): Promise<string> {
    const raw = await this.nextRawLine(timeoutMs, signal)
    return raw.trim()
  }

  /** Drain already-buffered lines before issuing a new stateful command without touching the decoder. */
  drainQueuedLines(): void {
    this.queuedLines = []
  }

  private async waitMatchingLine(
    predicate: (line: string) => boolean,
    timeoutMs: number,
    signal?: AbortSignal,
  ): Promise<string> {
    const deadline = Date.now() + timeoutMs
    while (true) {
      const remaining = deadline - Date.now()
      if (remaining <= 0) {
        throw new Error('等待充电盒响应超时')
      }
      const line = await this.nextLine(remaining, signal)
      if (predicate(line)) return line
    }
  }

  async sendCommand(cmd: string): Promise<void> {
    await this.transport.write(`${cmd}\r\n`)
  }

  async writeRaw(text: string): Promise<void> {
    await this.transport.write(text)
  }

  async queryStatus(timeoutMs = 3000, signal?: AbortSignal): Promise<ParsedCaseStatus> {
    this.queuedLines = []
    const preambleLines: string[] = []
    const deadline = Date.now() + timeoutMs
    const retryIntervalMs = Math.min(700, Math.max(250, Math.floor(timeoutMs / 3)))
    await this.sendCommand('STATUS')
    let lastProbeAt = Date.now()
    while (true) {
      const remaining = deadline - Date.now()
      if (remaining <= 0) {
        throw new Error('等待充电盒响应超时')
      }
      const waitSlice = Math.min(remaining, Math.max(50, lastProbeAt + retryIntervalMs - Date.now()))
      let line: string
      try {
        line = await this.nextLine(waitSlice, signal)
      } catch (err) {
        if (signal?.aborted) throw err
        if (Date.now() >= deadline) {
          throw new Error('等待充电盒响应超时')
        }
        // Re-issue STATUS once the ESP32-S3 UART command task finishes booting after port open.
        if (Date.now() - lastProbeAt >= retryIntervalMs) {
          preambleLines.length = 0
          await this.sendCommand('STATUS')
          lastProbeAt = Date.now()
        }
        continue
      }
      if (line.startsWith('CASE_ERROR:')) {
        throw new Error(`充电盒状态快照暂不可用 (${line})`)
      }
      if (line.startsWith('CASE: ')) {
        return parseCaseStatusJson(line, preambleLines)
      }
      // Keep only structured STATUS preamble lines so ESP-IDF boot log spam never crowds out FWOTA/BINDREV.
      if (/^(?:OTA\s*:|RECOTA\s*:|FWOTA\s*:|BINDREV\s*:)/i.test(line) && preambleLines.length < 32) {
        preambleLines.push(line)
      }
      if (Date.now() - lastProbeAt >= retryIntervalMs) {
        preambleLines.length = 0
        await this.sendCommand('STATUS')
        lastProbeAt = Date.now()
      }
    }
  }

  /**
   * Fresh serial-port opens on macOS CP210x auto-reset ESP32-S3; during cold boot,
   * app_main() finishes charge_mgmt ADC sampling (~1.1s), Wi-Fi NVS load (~0.9s),
   * SD FAT32 mount & capacity scan (~1.5–5.5s), and USB Host pendant scan asynchronously
   * (~1.3–2.5s on Hub boards; ~4.2–7.5s across 2 bays on Mux boards).
   * In addition, steady-state Mux bay rotation briefly reports usb_snapshot_valid=false (~0.5–3.5s).
   *
   * - Short-circuits immediately on frame #1 when `expectedEnv` does not match (or environment is missing).
   * - Gates power/SD/Wi-Fi settling strictly to cold boot so already-booted missing-SD / legacy cases incur 0 wait.
   * - Keeps polling USB scan settling across both cold boot and steady-state Mux switching within a bounded budget.
   */
  async queryStatusSettled(
    timeoutMs = 3000,
    signal?: AbortSignal,
    settleStepMs = 600,
    options: QueryStatusSettledOptions = {},
  ): Promise<ParsedCaseStatus> {
    let status = await this.queryStatus(timeoutMs, signal)
    if (options.expectedEnv !== undefined && status.environment !== options.expectedEnv) {
      return status
    }
    const startedAlreadyBooted = status.uptimeMs !== null && status.uptimeMs >= 3500
    const budgetMs = Math.max(0, options.settleBudgetMs ?? (startedAlreadyBooted ? 4000 : 8500))
    const maxAttempts =
      options.maxAttempts ??
      (settleStepMs > 0 ? Math.min(20, Math.max(4, Math.ceil(budgetMs / settleStepMs))) : 4)
    const deadline = Date.now() + budgetMs
    for (let attempt = 0; attempt < maxAttempts; attempt++) {
      const earlyBoot = status.uptimeMs !== null && status.uptimeMs < 3500
      const sdState = (status.sdState ?? '').trim().toLowerCase()
      const powerUnsettled =
        earlyBoot && status.externalPower === false && status.batteryMv === null && status.uptimeMs! < 2500
      const sdUnsettled =
        (earlyBoot &&
          status.sdMounted === false &&
          (sdState === '' || sdState === 'unmounted' || sdState === 'recovering' || sdState === 'pending')) ||
        (status.uptimeMs !== null && status.uptimeMs < 6000 && status.sdMounted === true && status.sdTotalBytes === null)
      const wifiUnsettled =
        earlyBoot && status.wifiConfigured === false && status.wifiConnected === false && status.uptimeMs! < 1500
      const usbUnsettled =
        status.rail !== 'off' &&
        (status.usbScanPending || status.usbSnapshotValid === false || status.hasUnidentifiedFreshRecorder)
      // Hub boards (CHARGE_V0_2) report usb_snapshot_valid=true before CH334 + downstream pendants enumerate (~1.3-2.5s).
      const hubColdBootUnsettled =
        status.rail !== 'off' &&
        status.uptimeMs !== null &&
        status.uptimeMs < 2500 &&
        status.recorders.length === 0 &&
        status.usbSnapshotValid !== false
      if (!powerUnsettled && !sdUnsettled && !wifiUnsettled && !usbUnsettled && !hubColdBootUnsettled) break
      const remaining = deadline - Date.now()
      if (remaining <= 0) break
      if (settleStepMs > 0) {
        await delay(Math.min(settleStepMs, remaining), undefined, { signal })
      }
      try {
        const queryTimeoutMs = Math.min(timeoutMs, Math.max(500, deadline - Date.now()))
        status = await this.queryStatus(queryTimeoutMs, signal)
      } catch (err) {
        if (signal?.aborted) throw err
        if (err instanceof Error && /已关闭|已断开|closed|disconnected|EIO|ENXIO|ENOENT|input\/output error/i.test(err.message)) throw err
        break
      }
      if (options.expectedEnv !== undefined && status.environment !== options.expectedEnv) {
        return status
      }
    }
    return status
  }

  async queryDeviceIdentity(timeoutMs = 2000, signal?: AbortSignal): Promise<ParsedDeviceIdentity | null> {
    try {
      this.queuedLines = []
      const deadline = Date.now() + timeoutMs
      const retryIntervalMs = Math.min(700, Math.max(250, Math.floor(timeoutMs / 2)))
      await this.sendCommand('DEVICE_IDENTITY')
      let lastProbeAt = Date.now()
      let line = ''
      while (true) {
        const remaining = deadline - Date.now()
        if (remaining <= 0) return null
        const waitSlice = Math.min(remaining, Math.max(50, lastProbeAt + retryIntervalMs - Date.now()))
        try {
          line = await this.nextLine(waitSlice, signal)
        } catch (err) {
          if (signal?.aborted) throw err
          if (Date.now() >= deadline) return null
          if (Date.now() - lastProbeAt >= retryIntervalMs) {
            await this.sendCommand('DEVICE_IDENTITY')
            lastProbeAt = Date.now()
          }
          continue
        }
        if (
          line.startsWith('DEVICE_IDENTITY: ') ||
          line.startsWith('DEVICE_ERROR:') ||
          line.startsWith('ERR') ||
          line.includes('Unknown command')
        ) {
          break
        }
        if (Date.now() - lastProbeAt >= retryIntervalMs) {
          await this.sendCommand('DEVICE_IDENTITY')
          lastProbeAt = Date.now()
        }
      }
      if (!line.startsWith('DEVICE_IDENTITY: ')) return null
      const doc = JSON.parse(line.slice('DEVICE_IDENTITY: '.length)) as Record<string, unknown>
      const protection = asStringOrNull(doc.protection)
      const mpSeq = asNumberOrNull(doc.mp_seq)
      return {
        deviceType: asStringOrNull(doc.device_type),
        deviceId: asStringOrNull(doc.device_id),
        firmware: asStringOrNull(doc.firmware),
        bootId: asStringOrNull(doc.boot_id),
        protection,
        production: asNumberOrNull(doc.production),
        mpSeq,
        isMassProduction: protection !== null || mpSeq !== null,
      }
    } catch {
      return null
    }
  }

  async requestCaseProof(
    environment: CaseUsbEnvironment,
    userId: number,
    timestampMs: number,
    timeoutMs = 3000,
    signal?: AbortSignal,
  ): Promise<CaseProofPayload> {
    await this.sendCommand(`CASE_PROOF ${environment} ${userId} ${timestampMs}`)
    const line = await this.waitMatchingLine(
      text => text.startsWith('CASE_PROOF: ') || text.startsWith('CASE_PROOF_ERROR:'),
      timeoutMs,
      signal,
    )
    if (line.startsWith('CASE_PROOF_ERROR:')) {
      const reason = line.slice('CASE_PROOF_ERROR:'.length).trim().toLowerCase()
      if (/env|environment/.test(reason)) {
        throw new Error('充电盒运行环境与当前即我登录环境不一致，请核对环境后重试')
      }
      if (/time|clock|ts|timestamp/.test(reason)) {
        throw new Error('设备身份核验未通过，请检查电脑系统时间是否准确后重试')
      }
      if (/wip|unbind|reset/.test(reason)) {
        throw new Error('充电盒正在清理绑定数据，请等待完成后再试')
      }
      throw new Error('充电盒暂未通过身份核验，请重新连接 USB 后重试')
    }
    const parsed = JSON.parse(line.slice('CASE_PROOF: '.length)) as CaseProofPayload
    if (!parsed.device_id || !parsed.proof_sign || !parsed.proof_nonce) {
      throw new Error('充电盒返回的归属证明格式不完整')
    }
    return parsed
  }

  /**
   * Pause sync/upload only if currently active/enabled so we never issue spurious
   * UPLOADRESUME kicks when restoring state on a case that already had upload paused.
   * Strictly verifies sync_running=false, upload_running=false, ownership_wiping=false,
   * sync_auto=false, and upload_paused=true before returning; throws and restores if unconfirmed.
   */
  async quiesceForMaintenance(
    status: ParsedCaseStatus,
    signal?: AbortSignal,
    timeoutMs = 8000,
    pollIntervalMs = 400,
  ): Promise<{ restoreSyncAuto: boolean; restoreUploadResume: boolean; confirmedStatus: ParsedCaseStatus }> {
    let restoreSyncAuto = false
    let restoreUploadResume = false
    const flags = () => ({ restoreSyncAuto, restoreUploadResume })
    if (status.otaBusy) {
      throw new Error('充电盒正在通过手机 App 或 Wi-Fi 执行固件升级，请等待当前升级完成后再试')
    }
    const sendWithAck = async (cmd: string, ackMatch: (line: string) => boolean): Promise<void> => {
      await this.sendCommand(cmd)
      const ackWaitMs = Math.min(2000, Math.max(40, pollIntervalMs * 4))
      try {
        await this.waitMatchingLine(ackMatch, ackWaitMs, signal)
      } catch (err) {
        if (signal?.aborted) throw err
        // Older/mock transports may not emit a distinct ack line or may be finishing boot SD scan;
        // the STATUS confirmation loop below re-issues the command idempotently until confirmed.
      }
    }
    try {
      if (status.syncAuto !== false) {
        restoreSyncAuto = true
        await sendWithAck('SYNCAUTO off', l => l.includes('sync auto-trigger OFF'))
      }
      if (status.syncRunning) {
        await this.sendCommand('SYNCSTOP')
      }
      if (!status.uploadPaused) {
        restoreUploadResume = true
        await sendWithAck('UPLOADPAUSE', l => l.includes('[upload] paused'))
      }
      if (status.uploadRunning) {
        await this.sendCommand('UPLOADQSTOP')
      }

      const deadline = Date.now() + timeoutMs
      while (true) {
        signal?.throwIfAborted()
        try {
          const cur = await this.queryStatus(2500, signal)
          if (cur.caseId !== status.caseId) {
            throw new Error('检测到串口连接的充电盒已更换，为防止误刷已立即中止升级')
          }
          if (cur.ownershipWiping) {
            throw new Error('充电盒正在清除归属数据，已停止升级')
          }
          if (cur.otaBusy) {
            throw new Error('充电盒正在通过手机 App 或 Wi-Fi 执行固件升级，请等待当前升级完成后再试')
          }
          const syncAutoStopped = cur.syncAuto === false || (!restoreSyncAuto && cur.syncAuto === null)
          const uploadPauseConfirmed = cur.uploadPaused === true
          if (!cur.syncRunning && !cur.uploadRunning && syncAutoStopped && uploadPauseConfirmed) {
            return { restoreSyncAuto, restoreUploadResume, confirmedStatus: cur }
          }
          // Re-issue idempotently if an earlier command collided with boot-time SD mount / STATUS burst.
          if (!syncAutoStopped) {
            restoreSyncAuto = true
            await sendWithAck('SYNCAUTO off', l => l.includes('sync auto-trigger OFF'))
          }
          if (cur.syncRunning) {
            await this.sendCommand('SYNCSTOP')
          }
          if (!uploadPauseConfirmed) {
            restoreUploadResume = true
            await sendWithAck('UPLOADPAUSE', l => l.includes('[upload] paused'))
          }
          if (cur.uploadRunning) {
            await this.sendCommand('UPLOADQSTOP')
          }
        } catch (err) {
          if (signal?.aborted) throw err
          if (err instanceof Error && (err.message.includes('已更换') || err.message.includes('清除归属数据') || err.message.includes('手机 App 或 Wi-Fi'))) {
            throw err
          }
        }
        if (Date.now() >= deadline) {
          throw new Error('充电盒后台同步或上传任务未能及时停止，为保护存储卡与录音数据已中止升级，请稍后重试')
        }
        await delay(pollIntervalMs, undefined, { signal })
      }
    } catch (err) {
      await this.restoreAfterMaintenance(flags()).catch(() => undefined)
      throw err
    }
  }

  async restoreAfterMaintenance(flags: { restoreSyncAuto: boolean; restoreUploadResume: boolean }): Promise<void> {
    if (flags.restoreSyncAuto) {
      await this.sendCommand('SYNCAUTO on').catch(() => undefined)
      await this.waitMatchingLine(l => l.includes('sync auto-trigger ON'), 800).catch(() => undefined)
    }
    if (flags.restoreUploadResume) {
      await this.sendCommand('UPLOADRESUME').catch(() => undefined)
      await this.waitMatchingLine(l => l.includes('[upload] resumed'), 800).catch(() => undefined)
    }
  }

  /**
   * Unified 4 KiB block OTA over UART using FW_BLE_BEGIN + FW_UART_FRAME + FW_BLE_COMMIT.
   * Reuses JW_Station's exact BLE 4 KiB bitmap protocol with selective NAK retransmit and SYNC recovery.
   */
  async streamFirmwareViaUartFrame(params: {
    target: 'case' | 'recorder'
    binary: Buffer
    sha256: string
    serial?: string | undefined
    environment?: CaseUsbEnvironment | undefined
    bindingRev?: number | null | undefined
    commitMode?: 'default' | 'normal' | 'recovery' | undefined
    onBeforeCommit?: () => Promise<void> | void
    onProgress?: (sentBytes: number, totalBytes: number) => void
    signal?: AbortSignal | undefined
  }): Promise<{ reply: string }> {
    const { target, binary, sha256, serial, environment, bindingRev, commitMode, onBeforeCommit, onProgress, signal } = params
    const total = binary.length
    const serialArg = target === 'recorder' ? serial : '-'
    if (target === 'recorder' && !serialArg) {
      throw new Error('升级吊坠必须指定序列号')
    }

    const bindCtxSuffix = environment
      ? bindingRev && Number.isInteger(bindingRev) && bindingRev > 0
        ? ` ${environment} ${bindingRev}`
        : ` ${environment}`
      : ''
    await this.sendCommand(`FW_BLE_BEGIN ${target} 0 ${total} ${sha256} ${serialArg} ${FW_BLE_STRIDE_DEFAULT}${bindCtxSuffix}`)
    const beginLine = await this.waitMatchingLine(
      line => line.startsWith('FW_BLE_OK ') || line.startsWith('FW_BLE_ERR '),
      15_000,
      signal,
    )
    if (beginLine.startsWith('FW_BLE_ERR ')) {
      throw new Error(`充电盒拒绝开始固件传输 (${beginLine.slice('FW_BLE_ERR '.length).trim()})`)
    }
    const okParts = beginLine.trim().split(/\s+/)
    let nextOffset = Number(okParts[1] ?? 0)
    const blockSize = Number(okParts[2] ?? FW_BLE_BLOCK_SIZE)
    const stride = Number(okParts[3] ?? FW_BLE_STRIDE_DEFAULT)
    if (!Number.isInteger(nextOffset) || nextOffset < 0 || nextOffset > total || blockSize !== FW_BLE_BLOCK_SIZE) {
      throw new Error(`充电盒返回非法的传输协商参数: ${beginLine}`)
    }

    onProgress?.(nextOffset, total)

    while (nextOffset < total) {
      signal?.throwIfAborted()
      const blockLen = Math.min(blockSize, total - nextOffset)
      const subTotal = Math.ceil(blockLen / stride)
      let missingMask = subTotal >= 32 ? 0xffffffff : ((1 << subTotal) - 1) >>> 0
      let retries = 0

      while (true) {
        signal?.throwIfAborted()
        for (let idx = 0; idx < subTotal; idx++) {
          if (((missingMask >>> idx) & 1) === 0) continue
          const subOff = idx * stride
          const subEnd = Math.min(blockLen, subOff + stride)
          const cmd = buildFwUartFrameCommand(
            nextOffset,
            idx,
            subTotal,
            binary.subarray(nextOffset + subOff, nextOffset + subEnd),
          )
          await this.sendCommand(cmd)
        }

        let respLine: string
        try {
          respLine = await this.waitMatchingLine(
            line =>
              line.startsWith('FW_BLE_ACK ') ||
              line.startsWith('FW_BLE_NAK ') ||
              line.startsWith('FW_BLE_ERR '),
            12_000,
            signal,
          )
        } catch {
          // Tail sub-packet may have dropped: issue lightweight FW_BLE_SYNC once per retry.
          if (++retries > 5) throw new Error('固件传输多次超时，请检查 USB 线连接')
          await this.sendCommand('FW_BLE_SYNC')
          respLine = await this.waitMatchingLine(
            line =>
              line.startsWith('FW_BLE_ACK ') ||
              line.startsWith('FW_BLE_NAK ') ||
              line.startsWith('FW_BLE_ERR '),
            8_000,
            signal,
          )
        }

        if (respLine.startsWith('FW_BLE_ERR ')) {
          throw new Error(`固件写入失败 (${respLine.slice('FW_BLE_ERR '.length).trim()})`)
        }
        if (respLine.startsWith('FW_BLE_ACK ')) {
          const acked = Number(respLine.trim().split(/\s+/)[1])
          if (Number.isInteger(acked) && acked > nextOffset) {
            nextOffset = acked
            onProgress?.(nextOffset, total)
            break
          }
          if (++retries > 5) throw new Error('固件块确认进度停滞')
          continue
        }
        if (respLine.startsWith('FW_BLE_NAK ')) {
          const parts = respLine.trim().split(/\s+/)
          const nakOff = Number(parts[1])
          const nakMask = parseInt(parts[2] ?? '0', 16) >>> 0
          if (nakOff > nextOffset) {
            nextOffset = nakOff
            onProgress?.(nextOffset, total)
            break
          }
          if (++retries > 6) throw new Error('固件传输重传次数过多，请检查连接后重试')
          missingMask = nakMask || missingMask
        }
      }
    }

    const commitCmd =
      target === 'recorder' && commitMode && commitMode !== 'default'
        ? `FW_BLE_COMMIT ${commitMode}`
        : 'FW_BLE_COMMIT'
    signal?.throwIfAborted()
    if (onBeforeCommit) {
      await onBeforeCommit()
    }
    // Synchronously re-check cancellation right after async checkpoint persistence and strictly
    // BEFORE writing FW_BLE_COMMIT so account switch / shutdown NEVER dispatches a late commit!
    signal?.throwIfAborted()
    // Recorder SMP push over USB MI_02 takes ~30-90s; case OTA commit takes ~2-5s.
    const commitTimeoutMs = target === 'recorder' ? 180_000 : 25_000
    let doneLine: string
    try {
      await this.sendCommand(commitCmd)
      doneLine = await this.waitMatchingLine(
        line => line.startsWith('FW_BLE_DONE') || line.startsWith('FW_BLE_ERR '),
        commitTimeoutMs,
        signal,
      )
    } catch {
      if (target === 'recorder') {
        // FW_BLE_COMMIT write was initiated to the charging case; the case may still be
        // autonomously pushing/activating the pendant on io_worker. Do NOT collapse into a
        // generic failure or clear safety banners!
        throw new CaseCommitOutcomeUnknownError()
      }
      throw new CaseSelfCommitOutcomeUnknownError()
    }
    if (doneLine.startsWith('FW_BLE_ERR ')) {
      throw new Error(`固件提交失败 (${doneLine.slice('FW_BLE_ERR '.length).trim()})`)
    }
    return { reply: doneLine }
  }

  async inspectPendantInstalled(
    serial: string,
    expectedImageHash: string,
    timeoutMs = 25_000,
    signal?: AbortSignal,
  ): Promise<string> {
    const nonce = randomBytes(8).toString('hex').toUpperCase()
    await this.sendCommand(`FW_VERIFY ${serial.toUpperCase()} ${expectedImageHash.toLowerCase()} ${nonce}`)
    const line = await this.waitMatchingLine(
      text => text.startsWith(`FW_VERIFY ${nonce} `) || text.startsWith('FW_VERIFY - '),
      timeoutMs,
      signal,
    )
    return line.trim().split(/\s+/)[2] ?? 'ERR'
  }

  async verifyPendantInstalled(
    serial: string,
    expectedImageHash: string,
    timeoutMs = 25_000,
    signal?: AbortSignal,
  ): Promise<void> {
    const status = await this.inspectPendantInstalled(serial, expectedImageHash, timeoutMs, signal)
    if (status !== 'OK') {
      throw new Error(`吊坠升级后固件核验未通过 (${status})`)
    }
  }
}
