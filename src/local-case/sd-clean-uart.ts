// PARITY_SPEC: docs/feature-parity/local-case-usb-management.md (跨端对齐必读：充电盒 SD 存储管理、单操作对账与零清理说明)
import { randomBytes } from 'node:crypto'
import type { CaseUartClient } from './uart-client.js'

export interface StoredPendingSdCleanOp {
  opId: string
  bootId: string | null
  localBindRev: number | null
  startedAtMillis: number
}

export interface SdAutoCleanResult {
  enabled: boolean
  message: string
}

export type SdCleanState = 'running' | 'done' | 'partial' | 'blocked' | 'idle' | 'unconfirmed'

export interface SdCleanResult {
  opId: string
  state: SdCleanState
  removed: number
  failed: number
  freedBytes: number
  reason: string | null
  message: string
  /** True when the tracked op has reached a terminal or unconfirmable state and can be cleared. */
  settled: boolean
}

const SD_CLEAN_OP_MAX_LEN = 32

/** Generate a <=32 char ASCII-safe operation ID matching JW_Station valid_op_id(). */
export function generateSdCleanOpId(nowMs = Date.now()): string {
  const ts = Math.max(0, Math.floor(nowMs / 1000)).toString(36)
  const rand = randomBytes(6).toString('hex')
  return `pc_${ts}_${rand}`.slice(0, SD_CLEAN_OP_MAX_LEN)
}

export function mapSdCleanBlockedReason(reason: string | null | undefined): string {
  switch ((reason ?? '').trim().toLowerCase()) {
    case 'ownership_wiping':
      return '充电盒正在执行解绑清理，请等待完成后再试'
    case 'auth_required':
    case 'binding_changed':
      return '充电盒绑定状态已变化，请刷新设备后重试'
    case 'other_op_running':
      return '充电盒正在执行另一项存储清理任务，请稍候'
    case 'busy_ota':
      return '充电盒正在进行固件更新，请等待更新完成后再试'
    case 'sd_unavailable':
      return '存储卡当前不可用，请检查存储卡是否插紧'
    case 'sd_replace':
      return '存储卡当前处于保护状态（已暂停写入），暂不可执行清理'
    case 'busy_sync':
      return '充电盒正在同步在仓吊坠的录音，请等待同步完成后再清理'
    case 'busy_upload':
      return '充电盒正在上传录音，请等待上传完成后再清理'
    case 'invalid_arg':
      return '清理任务参数无效，请重新发起清理'
    default:
      return '当前暂不可清理充电盒存储，请稍后刷新重试'
  }
}

function formatFreedHuman(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return '0 B'
  if (bytes >= 1_000_000_000) return `${(bytes / 1_000_000_000).toFixed(2)} GB`
  if (bytes >= 1_000_000) return `${(bytes / 1_000_000).toFixed(1)} MB`
  if (bytes >= 1_000) return `${Math.round(bytes / 1_000)} KB`
  return `${Math.round(bytes)} B`
}

interface RawSdCleanPayload {
  op: string
  state: 'running' | 'done' | 'partial' | 'blocked' | 'idle'
  removed: number
  failed: number
  freedBytes: number
  reason: string | null
}

export function parseSdCleanLine(rawLine: string): RawSdCleanPayload | null {
  const trimmed = rawLine.trim()
  if (!trimmed.startsWith('SD_CLEAN:')) return null
  const jsonPart = trimmed.slice('SD_CLEAN:'.length).trim()
  try {
    const obj = JSON.parse(jsonPart) as Record<string, unknown>
    const rawState = typeof obj.state === 'string' ? obj.state.trim().toLowerCase() : ''
    if (!['running', 'done', 'partial', 'blocked', 'idle'].includes(rawState)) return null
    return {
      op: typeof obj.op === 'string' ? obj.op.trim() : '',
      state: rawState as RawSdCleanPayload['state'],
      removed: typeof obj.removed === 'number' && Number.isFinite(obj.removed) && obj.removed >= 0 ? Math.floor(obj.removed) : 0,
      failed: typeof obj.failed === 'number' && Number.isFinite(obj.failed) && obj.failed >= 0 ? Math.floor(obj.failed) : 0,
      freedBytes:
        typeof obj.freed_bytes === 'number' && Number.isFinite(obj.freed_bytes) && obj.freed_bytes >= 0
          ? Math.floor(obj.freed_bytes)
          : 0,
      reason: typeof obj.reason === 'string' && obj.reason.trim() !== '' ? obj.reason.trim() : null,
    }
  } catch {
    return null
  }
}

/**
 * Reconcile a firmware SD_CLEAN reply against the tracked operation and current SD usage.
 * - NEVER infers success from `idle` or async space diff; reboot/card-swap/idle on a tracked op
 *   reports honest `unconfirmed` so user can inspect current space.
 * - Exact iOS zero-clean explanation when `removed === 0 && sdUsedBytes > 0`.
 */
export function projectSdCleanResult(params: {
  expectedOpId: string
  payload: RawSdCleanPayload
  sdUsedBytes: number | null
  bootOrBindingChanged?: boolean
}): SdCleanResult {
  const { expectedOpId, payload, sdUsedBytes, bootOrBindingChanged } = params
  if (bootOrBindingChanged) {
    return {
      opId: expectedOpId,
      state: 'unconfirmed',
      removed: 0,
      failed: 0,
      freedBytes: 0,
      reason: 'device_restarted_or_rebound',
      message: '本次清理结果无法确认（设备已重启或状态变更），请查看当前存储空间。',
      settled: true,
    }
  }

  if (payload.state === 'idle') {
    return {
      opId: expectedOpId,
      state: 'unconfirmed',
      removed: 0,
      failed: 0,
      freedBytes: 0,
      reason: 'op_not_found',
      message: '本次清理结果无法确认，请查看当前存储空间。',
      settled: true,
    }
  }

  // Strictly match payload.op against expectedOpId; never settle our op using another op's result!
  if (payload.op !== '' && payload.op !== expectedOpId) {
    if (payload.state === 'blocked' && (payload.reason ?? '').trim().toLowerCase() === 'other_op_running') {
      return {
        opId: expectedOpId,
        state: 'blocked',
        removed: 0,
        failed: 0,
        freedBytes: 0,
        reason: 'other_op_running',
        message: mapSdCleanBlockedReason('other_op_running'),
        settled: true,
      }
    }
    return {
      opId: expectedOpId,
      state: 'unconfirmed',
      removed: 0,
      failed: 0,
      freedBytes: 0,
      reason: 'op_mismatch',
      message: '本次清理结果无法确认，请查看当前存储空间。',
      settled: true,
    }
  }

  if (payload.state === 'running') {
    return {
      opId: payload.op || expectedOpId,
      state: 'running',
      removed: payload.removed,
      failed: payload.failed,
      freedBytes: payload.freedBytes,
      reason: null,
      message:
        payload.removed > 0
          ? `正在清理已上传录音（已清理 ${payload.removed} 个文件，释放 ${formatFreedHuman(payload.freedBytes)}）…`
          : '正在清理已上传录音，请保持 USB 连接…',
      settled: false,
    }
  }

  if (payload.state === 'blocked') {
    return {
      opId: payload.op || expectedOpId,
      state: 'blocked',
      removed: payload.removed,
      failed: payload.failed,
      freedBytes: payload.freedBytes,
      reason: payload.reason,
      message: mapSdCleanBlockedReason(payload.reason),
      settled: true,
    }
  }

  if (payload.state === 'partial') {
    return {
      opId: payload.op || expectedOpId,
      state: 'partial',
      removed: payload.removed,
      failed: payload.failed,
      freedBytes: payload.freedBytes,
      reason: payload.reason,
      message:
        payload.removed > 0
          ? `已清理 ${payload.removed} 个已上传录音（释放 ${formatFreedHuman(payload.freedBytes)}），另有 ${payload.failed} 个暂未清理，可稍后重试。`
          : '部分已上传录音暂未清理，请稍后刷新查看当前空间。',
      settled: true,
    }
  }

  // state === 'done'
  if (payload.removed === 0) {
    const usedNonZero = sdUsedBytes !== null && sdUsedBytes > 0
    return {
      opId: payload.op || expectedOpId,
      state: 'done',
      removed: 0,
      failed: 0,
      freedBytes: 0,
      reason: null,
      message: usedNonZero
        ? '暂无可清理的已上传录音；系统数据和未上传的录音也会计入已用空间。'
        : '暂无可清理的已上传录音。',
      settled: true,
    }
  }

  return {
    opId: payload.op || expectedOpId,
    state: 'done',
    removed: payload.removed,
    failed: 0,
    freedBytes: payload.freedBytes,
    reason: null,
    message: `已清理 ${payload.removed} 个已上传录音，释放 ${formatFreedHuman(payload.freedBytes)} 空间。`,
    settled: true,
  }
}

export async function setSdAutoCleanOnUart(
  uart: CaseUartClient,
  enabled: boolean,
  timeoutMs = 4_000,
  signal?: AbortSignal,
): Promise<SdAutoCleanResult> {
  await uart.drainQueuedLines()
  await uart.writeRaw(`SET sd_auto_clean ${enabled ? 'on' : 'off'}\r\n`)
  const deadline = Date.now() + timeoutMs
  while (Date.now() < deadline) {
    const remaining = Math.max(100, deadline - Date.now())
    const rawLine = await uart.nextRawLine(remaining, signal)
    const trimmed = rawLine.trim()
    if (trimmed.startsWith('SD_AUTO_CLEAN:')) {
      const jsonPart = trimmed.slice('SD_AUTO_CLEAN:'.length).trim()
      try {
        const obj = JSON.parse(jsonPart) as { ok?: unknown; enabled?: unknown; error?: unknown }
        if (obj.ok === true) {
          const finalEnabled = obj.enabled === true
          return {
            enabled: finalEnabled,
            message: finalEnabled
              ? '已开启上传后自动清理。'
              : '已关闭上传后自动清理；当存储空间极低时，充电盒仍会自动清理已上传的旧录音以保障继续同步。',
          }
        }
        throw new Error('保存自动清理设置失败，请稍后重试')
      } catch (err) {
        if (err instanceof Error && err.message.includes('保存自动清理')) throw err
        throw new Error('充电盒返回了无效的自动清理响应')
      }
    }
    if (/^unknown key\b/i.test(trimmed)) {
      throw new Error('当前充电盒固件暂不支持修改上传后自动清理，请先升级固件')
    }
  }
  throw new Error('等待充电盒保存自动清理设置超时')
}

export async function startSdCleanOnUart(
  uart: CaseUartClient,
  opId: string,
  sdUsedBytes: number | null,
  timeoutMs = 5_000,
  signal?: AbortSignal,
): Promise<SdCleanResult> {
  if (!opId || opId.length > SD_CLEAN_OP_MAX_LEN || !/^[A-Za-z0-9_-]+$/.test(opId)) {
    throw new Error('清理任务标识无效')
  }
  await uart.drainQueuedLines()
  await uart.writeRaw(`SD_CLEAN ${opId}\r\n`)
  const deadline = Date.now() + timeoutMs
  while (Date.now() < deadline) {
    const remaining = Math.max(100, deadline - Date.now())
    const rawLine = await uart.nextRawLine(remaining, signal)
    const parsed = parseSdCleanLine(rawLine)
    if (parsed) {
      return projectSdCleanResult({ expectedOpId: opId, payload: parsed, sdUsedBytes })
    }
    if (/^unknown command/i.test(rawLine.trim())) {
      throw new Error('当前充电盒固件暂不支持手动清理存储，请先升级固件')
    }
  }
  throw new Error('等待充电盒启动存储清理响应超时')
}

export async function querySdCleanStatusOnUart(
  uart: CaseUartClient,
  opId: string,
  sdUsedBytes: number | null,
  timeoutMs = 5_000,
  signal?: AbortSignal,
): Promise<SdCleanResult> {
  if (!opId || opId.length > SD_CLEAN_OP_MAX_LEN || !/^[A-Za-z0-9_-]+$/.test(opId)) {
    throw new Error('清理任务标识无效')
  }
  await uart.drainQueuedLines()
  await uart.writeRaw(`SD_CLEAN STATUS ${opId}\r\n`)
  const deadline = Date.now() + timeoutMs
  while (Date.now() < deadline) {
    const remaining = Math.max(100, deadline - Date.now())
    const rawLine = await uart.nextRawLine(remaining, signal)
    const parsed = parseSdCleanLine(rawLine)
    if (parsed) {
      return projectSdCleanResult({ expectedOpId: opId, payload: parsed, sdUsedBytes })
    }
  }
  throw new Error('查询充电盒存储清理进度超时')
}
