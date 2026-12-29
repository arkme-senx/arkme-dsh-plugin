// PARITY_SPEC: docs/feature-parity/local-case-usb-management.md (跨端对齐必读：pendant_key 跨仓哈希契约、受限脱敏快照与状态机单一权威投影)
import { createHash } from 'node:crypto'
import { ArkmePluginError } from '../services/service.js'
import type {
  CaseDockedPendantSnapshot,
  CaseFirmwarePlanSummary,
  CaseUpgradeJobSnapshot,
  CaseUpgradePendantResult,
  CaseUsbEnvironment,
  CaseUsbPlanResponse,
  CaseUsbTargetPlan,
  LocalCaseDevice,
} from './contract.js'
import { CasePortUnavailableError, redactCasePortLabel, type CaseSerialPortInfo } from './serial.js'
import type { ParsedCaseStatus, ParsedDeviceIdentity } from './uart-client.js'

import type { StoredPendingSdCleanOp } from './sd-clean-uart.js'

export interface StoredPendingPendantVerification {
  pendantRef: string
  shortId: string
  expectedImageHash: string
  reason: 'health_unconfirmed' | 'commit_unknown'
  errorCode: string
  detail: string
  recordedAtMillis: number
  jobStartedAtMillis?: number | undefined
}

export interface StoredPendingCaseVerification {
  expectedImageHash: string
  expectedDisplayVersion: string | null
  prevBootId: string | null
  prevImageHash: string | null
  mode: 'uart_commit' | 'rom_otadata'
  recordedAtMillis: number
  jobStartedAtMillis?: number | undefined
}

/**
 * Minimal account-scoped safety checkpoint stored separately from revocable
 * telemetry cache (`case.json`), so auth/environment revocation can immediately
 * wipe displayable telemetry without erasing in-flight flash verification state.
 */
export interface StoredCaseSafetyState {
  version: 1
  caseId: string
  pendingVerifications?: Record<string, StoredPendingPendantVerification>
  pendingCaseVerification?: StoredPendingCaseVerification | null
  pendingSdCleanOp?: StoredPendingSdCleanOp | null
}

export interface StoredCase {
  version: 1
  /** Base sanitized case telemetry, plan, and authoritative upgradeJob; derived fields are projected by projectCaseDevice(). */
  device: LocalCaseDevice
  pendingVerifications?: Record<string, StoredPendingPendantVerification>
  pendingCaseVerification?: StoredPendingCaseVerification | null
  pendingSdCleanOp?: StoredPendingSdCleanOp | null
}

/** Matches jotmo-device devicesign.ValidDeviceID & JW_Station bind_mgmt.c (preserves legacy case IDs & exact case). */
export const VALID_CASE_ID = /^[A-Za-z0-9_-]{6,64}$/
const PUBLIC_SEMVER_RE = /^v?(\d+\.\d+\.\d+)(?:\+[0-9A-Za-z._-]+)?$/
const UNSAFE_ERROR_TOKEN_RE =
  /\/dev\/|\/Users\/|\/home\/|\/var\/|\/tmp\/|[A-Za-z]:\\|\bCOM\d+\b|CHARGE_V|usb_host_uart_bridge|jw-charge|v13-dev|v02-dev|\b[0-9A-F]{16}\b|ENOENT|EACCES|EBUSY|EPERM|EIO/i
const AUTH_OR_ENV_REJECTION_CODES = new Set([
  'case-environment-mismatch',
  'case-environment-unknown',
  'auth-http-403',
  'arkme-code-40301',
  'arkme-code-40302',
  'arkme-code-40303',
  'arkme-code-40306',
  'arkme-code-40100',
])

/**
 * JW_Station rec_ota.c error codes guaranteed to fail STRICTLY BEFORE target image activation.
 * E8006/E8007/E8008/E8012/E8013 can occur AFTER the target image is already confirmed in slot 0
 * (including fw_upgrade.c returning E8008 if binding revision changed during push) and MUST retain
 * the pending verification checkpoint until FW_VERIFY proves the real state.
 */
export const PRE_ACTIVATION_CERTAIN_CODES = new Set([
  'E8002',
  'E8003',
  'E8004',
  'E8005',
  'E8009',
  'E8010',
  'E8011',
  'E8014',
  'E8015',
  'E8018',
  'E8019',
  'E8020',
  'E7002',
  'E7008',
])

export const localCaseFail = (message: string, status = 409) =>
  new ArkmePluginError('local-case-unavailable', message, true, status)

export function shortDeviceSuffix(id: string): string {
  const clean = id.replace(/^case_/i, '').trim()
  return clean.slice(-4).toUpperCase() || id
}

export function md5Hex(buf: Buffer): string {
  return createHash('md5').update(buf).digest('hex')
}

/** Stable opaque local UI reference (never reversible to raw 16-hex hardware serial). */
export function computeLocalPendantRef(caseId: string, serial: string): string {
  return createHash('sha256')
    .update(`jotmo-local-pendant-ref-v1\n${caseId.trim()}\n${serial.toUpperCase()}`)
    .digest('hex')
    .slice(0, 16)
}

/** Matches jotmo-device computeUSBPendantKey(caseID, proofNonce, recorderID). */
export function computeUsbPlanPendantKey(caseId: string, proofNonce: string, serial: string): string {
  return createHash('sha256')
    .update(`jotmo-usb-pendant-ref-v1\n${caseId.trim()}\n${proofNonce.trim()}\n${serial.trim().toUpperCase()}`)
    .digest('hex')
    .slice(0, 32)
}

export function sanitizePublicVersion(raw: string | null | undefined): string | null {
  if (!raw) return null
  const m = PUBLIC_SEMVER_RE.exec(raw.trim())
  return m ? m[1]! : null
}

export function sanitizeStoredFirmwareVersion(raw: string | null | undefined): string | null {
  if (!raw || raw.trim() === '') return null
  const semver = sanitizePublicVersion(raw)
  return semver ?? 'engineering'
}

export function sanitizeUserText(raw: string | null | undefined, fallback: string): string {
  const trimmed = (raw ?? '').trim()
  if (!trimmed || UNSAFE_ERROR_TOKEN_RE.test(trimmed)) {
    return fallback
  }
  // Reject bare low-level error tokens / stack traces / raw JSON dumps / UART protocol prefixes, while preserving valid localized messages.
  if (
    /^[\[{]/.test(trimmed) ||
    /\b(?:E[78]0\d{2}|FW_BLE_|CASE_PROOF_ERROR|SD_CLEAN:|WIFI_(?:LIST|SCAN|SET|DEL)|GATT|UART0|SD_DIAG|JSC1|BINDREV)\b/i.test(
      trimmed,
    )
  ) {
    return fallback
  }
  return trimmed
}

export function isAuthOrEnvRejection(error: unknown): boolean {
  if (!(error instanceof ArkmePluginError)) return false
  if (AUTH_OR_ENV_REJECTION_CODES.has(error.code)) return true
  if (error.code === 'arkme-http-error' && (error.upstreamStatus === 403 || error.httpStatus === 403)) {
    return true
  }
  return false
}

export function formatPlanError(error: unknown, fallback = '设备通信或固件服务异常，请检查 USB 连接后重试'): string {
  if (error instanceof CasePortUnavailableError) {
    return error.message
  }
  if (error instanceof ArkmePluginError) {
    if (error.code === 'auth-http-403') return '当前账号无权访问该充电盒或登录态已失效，请核对账号与设备归属后重试'
    if (error.code === 'arkme-code-40301') return '该充电盒尚未绑定到当前即我账号，请先在手机端完成绑定'
    if (error.code === 'arkme-code-40302') return '该充电盒已绑定在其他即我账号下，当前账号无权操作'
    if (error.code === 'arkme-code-40303') return '该充电盒已被停用，请联系售后处理'
    if (error.code === 'arkme-code-40306') return '该充电盒当前正在解除绑定或无权升级，请稍后重试'
    if (error.code === 'arkme-code-40100') return '设备归属证明校验未通过（可能环境不一致或系统时间偏差较大），请核对环境与本机时间后重试'
    if (error.code === 'arkme-code-50001') return '设备或服务端正在忙，请稍后点击「刷新状态」重试'
    if (error.code === 'firmware-download-timeout') return '固件包下载超时，请检查网络连接后重试'
    if (error.code === 'firmware-download-corrupted') return '固件完整性校验未通过，请重试'
    if (error.code === 'firmware-download-failed' || error.code === 'firmware-download-invalid') {
      return '固件包下载失败，请检查网络连接后重试'
    }
    return sanitizeUserText(error.message, fallback)
  }
  if (error instanceof Error) {
    if (error.name === 'AbortError') return '操作已取消'
    return sanitizeUserText(error.message, fallback)
  }
  return fallback
}

/**
 * Map JW_Station E8xxx recorder OTA error codes consistently with iOS DeviceFirmwareModels.swift,
 * preserving post-activation health/storage distinctions (E8012/E8013) vs pre-write blocks (E8014/E8015/E8018-E8020).
 */
export function classifyPendantFailure(error: unknown): {
  status: CaseUpgradePendantResult['status']
  detail: string
  errorCode: string
  jobState: 'failed' | 'blocked'
} {
  const rawMsg = error instanceof Error ? error.message : ''
  const codeMatch = /\b(E80\d{2})\b/.exec(rawMsg)
  const fwCode = codeMatch?.[1] ?? null
  switch (fwCode) {
    case 'E8012':
      return {
        status: 'unconfirmed',
        detail: '吊坠新固件已激活，但尚未确认录音功能正常。请将吊坠留在盒内，稍后刷新重新检查录音状态。',
        errorCode: 'E8012',
        jobState: 'blocked',
      }
    case 'E8013':
      return {
        status: 'unconfirmed',
        detail: '吊坠新固件已激活，但吊坠暂无可录空间。请先同步录音，再重新检查。如仍无法录音，请联系售后。',
        errorCode: 'E8013',
        jobState: 'blocked',
      }
    case 'E8014':
      return {
        status: 'blocked',
        detail: '该吊坠当前运行版本高于或不支持本次目标固件，已阻止降级写入。',
        errorCode: 'E8014',
        jobState: 'blocked',
      }
    case 'E8015':
      return {
        status: 'blocked',
        detail: '吊坠暂无可录空间（未写入固件）。请先同步录音，再重新点击升级。',
        errorCode: 'E8015',
        jobState: 'blocked',
      }
    case 'E8017':
      return {
        status: 'failed',
        detail: '吊坠原固件仍在运行，新固件已在备用槽位等待激活（尚未生效）。请将吊坠留在盒内重新点击升级继续激活。',
        errorCode: 'E8017',
        jobState: 'failed',
      }
    case 'E8021':
      return {
        status: 'recovery_required',
        detail: '检测到吊坠处于恢复模式，已安全停止正常升级。请将吊坠留在盒内并使用恢复流程处理。',
        errorCode: 'E8021',
        jobState: 'failed',
      }
    case 'E8018':
    case 'E8019':
    case 'E8020':
      return {
        status: 'blocked',
        detail: '吊坠内部录音卷暂不可用或处于保护状态（未写入固件）。请重新放回吊坠并同步后重试。',
        errorCode: fwCode,
        jobState: 'blocked',
      }
    case 'E8007':
      return {
        status: 'failed',
        detail: '充电盒供电不足，请保持稳定 USB 供电后再升级吊坠。',
        errorCode: 'E8007',
        jobState: 'failed',
      }
    case 'E8009':
      return {
        status: 'blocked',
        detail: '该吊坠引导布局不兼容当前自动升级，已保留原固件未写入，请联系售后处理。',
        errorCode: 'E8009',
        jobState: 'blocked',
      }
    default:
      return {
        status: 'failed',
        detail: formatPlanError(error, '吊坠固件升级失败，请确认触点接触良好后重试'),
        errorCode: fwCode ?? (error instanceof ArkmePluginError ? error.code : 'PENDANT_UPGRADE_FAILED'),
        jobState: 'failed',
      }
  }
}

export function finalizeNonTerminalPendantResults(
  items: CaseUpgradePendantResult[],
  interruptedDetail: string,
): CaseUpgradePendantResult[] {
  return items.map(item => {
    if (item.status === 'upgrading') {
      return {
        ...item,
        status: 'failed',
        detail: interruptedDetail,
        errorCode: item.errorCode ?? 'UPGRADE_INTERRUPTED',
      }
    }
    if (item.status === 'pending') {
      return {
        ...item,
        status: 'blocked',
        detail: '前置步骤未完成，未执行升级',
        errorCode: item.errorCode ?? 'PRECONDITION_FAILED',
      }
    }
    return item
  })
}

export function assertExpectedCaseId(actualCaseId: string, expectedCaseId?: string): void {
  if (expectedCaseId && actualCaseId !== expectedCaseId) {
    throw new Error('检测到串口连接的充电盒已更换，为防止误刷已立即中止操作')
  }
}

export function assertBindingRevUnchanged(currentRev: number | null, authorizedRev: number | null): void {
  if (authorizedRev !== null && currentRev !== authorizedRev) {
    throw new Error('检测到充电盒绑定状态已发生变化，已立即中止升级，请点击「刷新状态」重新核验归属')
  }
}

export function assertActiveEnvironment(status: ParsedCaseStatus, expectedEnv: CaseUsbEnvironment): void {
  if (status.environment === null) {
    throw new ArkmePluginError('case-environment-unknown', '充电盒未上报当前运行环境，已停止请求固件计划', false, 409)
  }
  if (status.environment !== expectedEnv) {
    const devLabel = status.environment === 'production' ? '生产环境' : '测试环境'
    const appLabel = expectedEnv === 'production' ? '生产环境' : '测试环境'
    throw new ArkmePluginError(
      'case-environment-mismatch',
      `当前充电盒运行在${devLabel}，与当前即我登录环境（${appLabel}）不一致，已拦截操作以防跨环境误刷`,
      false,
      409,
    )
  }
}

export function clonePendingVerifications(
  pending?: Record<string, StoredPendingPendantVerification>,
): Record<string, StoredPendingPendantVerification> {
  if (!pending) return {}
  const out: Record<string, StoredPendingPendantVerification> = {}
  for (const [k, v] of Object.entries(pending)) {
    out[k] = { ...v }
  }
  return out
}

export function hasUnknownCommitOutcome(
  pending?: Record<string, StoredPendingPendantVerification>,
  pendingCase?: StoredPendingCaseVerification | null,
): boolean {
  if (pendingCase) return true
  if (!pending) return false
  return Object.values(pending).some(v => v.reason === 'commit_unknown')
}

export function reconcilePendingCaseVerification(
  pendingCase: StoredPendingCaseVerification | null | undefined,
  status: ParsedCaseStatus,
): {
  outcome: 'none' | 'confirmed_new' | 'confirmed_rollback' | 'still_pending'
  clear: boolean
  detail: string | null
} {
  if (!pendingCase) return { outcome: 'none', clear: false, detail: null }
  const currentHash = status.firmwareElfSha256?.toLowerCase() ?? null
  const expectedHash = pendingCase.expectedImageHash.toLowerCase()
  const prevHash = pendingCase.prevImageHash?.toLowerCase() ?? null
  const bootChanged = pendingCase.prevBootId !== null && status.bootId !== null && status.bootId !== pendingCase.prevBootId

  const legacyConfirmed =
    !status.otaStateReported &&
    !status.fwUartFrame &&
    (bootChanged || pendingCase.prevBootId === null) &&
    status.uptimeMs !== null &&
    status.uptimeMs >= 35_000

  if (currentHash && currentHash === expectedHash) {
    if (status.otaState === 'valid' || legacyConfirmed) {
      const safeVer = sanitizePublicVersion(status.firmware) ?? pendingCase.expectedDisplayVersion
      return {
        outcome: 'confirmed_new',
        clear: true,
        detail: `充电盒已确认运行 ${safeVer ?? '新固件'} 并完成稳定性校验。`,
      }
    }
    return {
      outcome: 'still_pending',
      clear: false,
      detail: '充电盒已启动新固件，仍在等待启动稳定性确认，请保持供电不要拔线，稍后再刷新核对。',
    }
  }

  const legacyRollbackStable =
    !status.otaStateReported &&
    !status.fwUartFrame &&
    status.uptimeMs !== null &&
    status.uptimeMs >= 35_000
  const rollbackStateConfirmed = status.otaState === 'valid' || legacyRollbackStable

  if (currentHash && prevHash && currentHash === prevHash && rollbackStateConfirmed) {
    if (bootChanged) {
      return {
        outcome: 'confirmed_rollback',
        clear: true,
        detail: '充电盒已安全保留或回滚至原固件，当前可重新尝试升级。',
      }
    }
    // Same bootId and old image still valid: commit did not trigger reboot (e.g. disconnected before activation)
    if (!status.otaBusy) {
      return {
        outcome: 'confirmed_rollback',
        clear: true,
        detail: '已核对充电盒仍运行原固件（未切换至新版本），当前可安全重新升级。',
      }
    }
  }

  if (rollbackStateConfirmed && bootChanged && currentHash && currentHash !== expectedHash) {
    return {
      outcome: 'confirmed_rollback',
      clear: true,
      detail: '充电盒已完成重启并运行原稳定固件，请检查状态后决定是否重新升级。',
    }
  }

  return {
    outcome: 'still_pending',
    clear: false,
    detail: '尚未确认充电盒新固件生效状态，请保持供电不要拔线，稍后再点击「刷新状态」核对。',
  }
}

export function isLiveScanComplete(status: ParsedCaseStatus): boolean {
  return !status.usbScanPending && !status.hasUnidentifiedFreshRecorder && status.usbSnapshotValid !== false
}

export function matchPendantPlansByRef(
  caseId: string,
  proofNonce: string | null,
  recorders: ParsedCaseStatus['recorders'],
  plans: CaseUsbTargetPlan[],
): Map<string, CaseUsbTargetPlan> {
  const result = new Map<string, CaseUsbTargetPlan>()
  if (!proofNonce) return result
  const byKey = new Map<string, CaseUsbTargetPlan>()
  for (const p of plans) {
    if (p.pendant_key) byKey.set(p.pendant_key.toLowerCase(), p)
  }
  for (const rec of recorders) {
    const key = computeUsbPlanPendantKey(caseId, proofNonce, rec.serial)
    const matched = byKey.get(key)
    if (matched) {
      result.set(computeLocalPendantRef(caseId, rec.serial), matched)
    }
  }
  return result
}

export function findUnaccountedDockedPendants(
  caseId: string,
  proofNonce: string,
  status: ParsedCaseStatus,
  plan: CaseUsbPlanResponse,
  existingResults: CaseUpgradePendantResult[],
): CaseUpgradePendantResult[] {
  const knownRefs = new Set(existingResults.map(r => r.pendantRef))
  const fresh = status.recorders.filter(r => r.fresh)
  const planByRef = matchPendantPlansByRef(caseId, proofNonce, fresh, plan.pendants)
  const additions: CaseUpgradePendantResult[] = []
  for (const rec of fresh) {
    const ref = computeLocalPendantRef(caseId, rec.serial)
    if (knownRefs.has(ref)) continue
    const p = planByRef.get(ref)
    if (!p || p.action !== 'up_to_date') {
      additions.push({
        pendantRef: ref,
        shortId: shortDeviceSuffix(rec.serial),
        status: p?.action === 'recovery_required' ? 'recovery_required' : 'unconfirmed',
        detail:
          p?.action === 'recovery_required'
            ? '吊坠处于恢复模式，已安全跳过，请使用恢复流程单独处理'
            : '充电盒完成扫描后新检测到待处理在仓吊坠，请点击「刷新状态」核对或再次升级',
        targetDisplayVersion: sanitizePublicVersion(p?.target_display_version ?? p?.target_version),
        errorCode: p?.action === 'recovery_required' ? 'RECOVERY_REQUIRED' : 'PENDANT_LATE_DETECTED',
      })
    }
  }
  return additions
}

/**
 * Single authoritative recovery for an on-disk `running` job whose owner process exited/crashed.
 * Uses persisted `pendingVerifications` (commit_unknown) rather than guessing from stage alone,
 * and is shared identically by snapshot() and probeSinglePort().
 */
export function recoverInterruptedJob(
  job: CaseUpgradeJobSnapshot | null,
  pendingVerifications: Record<string, StoredPendingPendantVerification> | undefined,
  isJobActiveInMemory: boolean,
  pendingCaseVerification?: StoredPendingCaseVerification | null,
): { job: CaseUpgradeJobSnapshot | null; recovered: boolean } {
  if (!job || job.state !== 'running' || isJobActiveInMemory) {
    return { job, recovered: false }
  }
  if (pendingCaseVerification) {
    const caseUnknownDetail =
      '上次升级在充电盒切换新固件阶段中断，充电盒可能正在完成重启与启动校验。请保持供电不要拔线，等待约 30 秒后再点击「刷新状态」核对。'
    return {
      recovered: true,
      job: {
        ...job,
        state: 'blocked',
        stage: 'waiting_case_confirm',
        doNotUnplug: true,
        currentStepLabel: '等待确认充电盒新固件生效',
        detail: caseUnknownDetail,
        errorCode: 'CASE_COMMIT_OUTCOME_UNKNOWN',
        pendantResults: finalizeNonTerminalPendantResults(job.pendantResults, '充电盒升级结果待确认，未继续执行吊坠升级'),
        updatedAtMillis: Date.now(),
      },
    }
  }
  if (hasUnknownCommitOutcome(pendingVerifications)) {
    const unknownDetail =
      '上次升级进程在吊坠提交阶段中断，充电盒可能仍在自主刷写或激活吊坠。请保持吊坠在仓并维持供电，稍后点击「刷新状态」自动复核结果。'
    return {
      recovered: true,
      job: {
        ...job,
        state: 'blocked',
        stage: 'verifying_pendant',
        doNotUnplug: true,
        currentStepLabel: '等待确认吊坠刷写结果',
        detail: unknownDetail,
        errorCode: 'PENDANT_COMMIT_OUTCOME_UNKNOWN',
        pendantResults: job.pendantResults.map(item =>
          item.status === 'upgrading'
            ? { ...item, status: 'unconfirmed', detail: unknownDetail, errorCode: 'PENDANT_COMMIT_OUTCOME_UNKNOWN' }
            : item.status === 'pending'
              ? { ...item, status: 'blocked', detail: '前置吊坠刷写结果未确认，未执行升级', errorCode: 'PRECONDITION_FAILED' }
              : item,
        ),
        updatedAtMillis: Date.now(),
      },
    }
  }
  const interruptedDetail = '上次升级进程已中断，请点击「查找设备」或「刷新状态」重新核对当前固件状态'
  return {
    recovered: true,
    job: {
      ...job,
      state: 'failed',
      stage: 'error',
      doNotUnplug: false,
      currentStepLabel: '上次升级已中断',
      detail: interruptedDetail,
      errorCode: job.errorCode ?? 'UPGRADE_INTERRUPTED',
      pendantResults: finalizeNonTerminalPendantResults(job.pendantResults, interruptedDetail),
      updatedAtMillis: Date.now(),
    },
  }
}

export function buildBlockedNoticeDevice(
  caseId: string,
  environment: CaseUsbEnvironment | null,
  fallbackEnvironment: CaseUsbEnvironment,
  port: CaseSerialPortInfo,
  reasonCode: string,
  errorMessage: string,
): LocalCaseDevice {
  const shortId = shortDeviceSuffix(caseId)
  return {
    id: caseId,
    shortId,
    name: `充电盒 ${shortId}`,
    connected: true,
    portLabel: redactCasePortLabel(port.path),
    environment,
    firmwareVersion: null,
    displayVersion: null,
    otaState: 'unknown',
    fwUartFrame: false,
    bootId: null,
    power: { externalPower: null, batteryPct: null, batteryMv: null, charging: null, rail: null },
    wifi: { connected: null, configured: null, ssid: null },
    sd: { mounted: null, state: null, health: null, totalBytes: null, freeBytes: null },
    syncRunning: false,
    uploadRunning: false,
    uploadPaused: false,
    ownershipWiping: false,
    telemetryRedacted: true,
    usbScanPending: false,
    dockedPendants: [],
    firmwarePlan: {
      checkedAtMillis: Date.now(),
      environment: environment ?? fallbackEnvironment,
      caseAction: 'unavailable',
      caseAvailable: false,
      caseCurrentDisplayVersion: null,
      caseTargetVersion: null,
      caseTargetDisplayVersion: null,
      caseReleaseId: null,
      caseReleaseNotes: null,
      caseReasonCode: reasonCode,
      hasUpgradeablePendant: false,
      hasRecoveryPendant: false,
      allPendantsUpToDate: false,
      errorMessage,
    },
    upgradeJob: null,
    updatedAtMillis: Date.now(),
  }
}

export function buildMpIdentitySnapshot(
  identity: ParsedDeviceIdentity,
  port: CaseSerialPortInfo,
  existingJob: CaseUpgradeJobSnapshot | null,
): LocalCaseDevice {
  const caseId = identity.deviceId!
  const shortId = shortDeviceSuffix(caseId)
  const displayVersion = sanitizePublicVersion(identity.firmware)
  const storedVersion = sanitizeStoredFirmwareVersion(identity.firmware)
  return {
    id: caseId,
    shortId,
    name: `充电盒 ${shortId}`,
    connected: true,
    portLabel: redactCasePortLabel(port.path),
    environment: 'production',
    firmwareVersion: storedVersion,
    displayVersion,
    otaState: 'unknown',
    fwUartFrame: false,
    bootId: identity.bootId,
    power: { externalPower: null, batteryPct: null, batteryMv: null, charging: null, rail: null },
    wifi: { connected: null, configured: null, ssid: null },
    sd: { mounted: null, state: null, health: null, totalBytes: null, freeBytes: null },
    syncRunning: false,
    uploadRunning: false,
    uploadPaused: false,
    ownershipWiping: false,
    telemetryRedacted: false,
    mpIdentityOnly: true,
    usbScanPending: false,
    dockedPendants: [],
    firmwarePlan: {
      checkedAtMillis: Date.now(),
      environment: 'production',
      caseAction: 'require_mobile_ota_first',
      caseAvailable: false,
      caseCurrentDisplayVersion: displayVersion,
      caseTargetVersion: null,
      caseTargetDisplayVersion: null,
      caseReleaseId: null,
      caseReleaseNotes: null,
      caseReasonCode: 'mp_mobile_ota_required',
      hasUpgradeablePendant: false,
      hasRecoveryPendant: false,
      allPendantsUpToDate: false,
      errorMessage: null,
    },
    upgradeJob: existingJob,
    updatedAtMillis: Date.now(),
  }
}

export function buildBaseDeviceSnapshot(
  status: ParsedCaseStatus,
  port: CaseSerialPortInfo,
  fallbackEnvironment: CaseUsbEnvironment,
  proofNonce: string | null,
  plan: CaseUsbPlanResponse | null,
  planError: string | null,
  existingJob: CaseUpgradeJobSnapshot | null,
): LocalCaseDevice {
  const shortId = shortDeviceSuffix(status.caseId)
  const freshRecorders = status.recorders.filter(rec => rec.fresh)
  const planByRef = plan
    ? matchPendantPlansByRef(status.caseId, proofNonce, freshRecorders, plan.pendants)
    : new Map<string, CaseUsbTargetPlan>()

  const dockedPendants: CaseDockedPendantSnapshot[] = freshRecorders.map(rec => {
    const pendantRef = computeLocalPendantRef(status.caseId, rec.serial)
    const pPlan = planByRef.get(pendantRef)
    const safeVer = sanitizePublicVersion(pPlan?.current_display_version ?? rec.firmwareVersion ?? pPlan?.current_version)
    return {
      pendantRef,
      shortId: shortDeviceSuffix(rec.serial),
      usbLive: rec.usbLive,
      observedAgeS: rec.observedAgeS,
      bay: rec.bay,
      firmwareVersion: sanitizeStoredFirmwareVersion(rec.firmwareVersion ?? pPlan?.current_version),
      displayVersion: safeVer,
      recoveryMode: rec.recoveryMode || Boolean(pPlan?.recovery_required),
      readState: rec.readState,
      readReason: rec.readReason,
      authState: rec.authState,
      badBlocks: rec.badBlocks,
      plan: pPlan
        ? {
            action: pPlan.action,
            available: pPlan.available,
            targetVersion: sanitizePublicVersion(pPlan.target_version),
            targetDisplayVersion: sanitizePublicVersion(pPlan.target_display_version ?? pPlan.target_version),
            sizeBytes: typeof pPlan.size === 'number' && pPlan.size > 0 ? pPlan.size : null,
            releaseNotes: pPlan.release_notes ?? null,
            reasonCode: pPlan.reason_code ?? null,
          }
        : null,
    }
  })

  const safeCaseDisplayVer = sanitizePublicVersion(plan?.case.current_display_version ?? status.firmware)
  const safeCaseStoredVer = sanitizeStoredFirmwareVersion(status.firmware)
  const baseAllPendantsUpToDate =
    Boolean(plan) && isLiveScanComplete(status) && dockedPendants.every(p => p.plan?.action === 'up_to_date')

  const firmwarePlan: CaseFirmwarePlanSummary | null = plan
    ? {
        checkedAtMillis: Date.now(),
        environment: plan.environment,
        caseAction: plan.case.action,
        caseAvailable: plan.case.available,
        caseCurrentDisplayVersion: safeCaseDisplayVer,
        caseTargetVersion: sanitizePublicVersion(plan.case.target_version),
        caseTargetDisplayVersion: sanitizePublicVersion(plan.case.target_display_version ?? plan.case.target_version),
        caseReleaseId: plan.case.release_id ?? null,
        caseReleaseNotes: plan.case.release_notes ?? null,
        caseSizeBytes: typeof plan.case.size === 'number' && plan.case.size > 0 ? plan.case.size : null,
        caseReasonCode: plan.case.reason_code ?? null,
        hasUpgradeablePendant: plan.pendants.some(
          p => p.available && (p.action === 'upgrade_uart_runtime' || p.action === 'blocked_by_case'),
        ),
        hasRecoveryPendant: plan.pendants.some(p => p.action === 'recovery_required' || p.recovery_required),
        allPendantsUpToDate: baseAllPendantsUpToDate,
        stale: false,
        errorMessage: null,
      }
    : planError
      ? {
          checkedAtMillis: Date.now(),
          environment: status.environment ?? fallbackEnvironment,
          caseAction: 'unavailable',
          caseAvailable: false,
          caseCurrentDisplayVersion: safeCaseDisplayVer,
          caseTargetVersion: null,
          caseTargetDisplayVersion: null,
          caseReleaseId: null,
          caseReleaseNotes: null,
          caseSizeBytes: null,
          caseReasonCode: 'plan_error',
          hasUpgradeablePendant: false,
          hasRecoveryPendant: freshRecorders.some(r => r.recoveryMode),
          allPendantsUpToDate: false,
          stale: true,
          errorMessage: sanitizeUserText(planError, '获取固件升级计划失败，请稍后重试'),
        }
      : null

  const syncTask = status.syncTask
    ? {
        state: status.syncTask.state,
        phase: status.syncTask.phase,
        pendantRef: status.syncTask.serial ? computeLocalPendantRef(status.caseId, status.syncTask.serial) : null,
        shortId: status.syncTask.serial ? shortDeviceSuffix(status.syncTask.serial) : null,
        bytes: status.syncTask.bytes,
        totalBytes: status.syncTask.totalBytes,
        itemBytes: status.syncTask.itemBytes,
        itemTotalBytes: status.syncTask.itemTotalBytes,
        percent: status.syncTask.percent,
        rateBps: status.syncTask.rateBps,
        retryCount: status.syncTask.retryCount,
        retryInS: status.syncTask.retryInS,
        reason: status.syncTask.reason,
        rechecking: status.syncTask.rechecking,
        lowSpace: status.syncTask.lowSpace,
      }
    : null

  return {
    id: status.caseId,
    shortId,
    name: `充电盒 ${shortId}`,
    connected: true,
    portLabel: redactCasePortLabel(port.path),
    environment: status.environment,
    firmwareVersion: safeCaseStoredVer,
    displayVersion: safeCaseDisplayVer,
    otaState: status.otaState,
    fwUartFrame: status.fwUartFrame,
    bootId: status.bootId,
    seq: status.seq,
    localBindRev: status.bindingRev,
    sampledAtMillis: status.sampledAtMillis,
    power: {
      externalPower: status.externalPower,
      batteryPct: status.batteryPct,
      batteryMv: status.batteryMv,
      charging: status.charging,
      rail: status.rail,
      railReason: status.railReason,
    },
    wifi: {
      connected: status.wifiConnected,
      configured: status.wifiConfigured,
      ssid: status.wifiSsid,
      inhibited: status.wifiInhibited,
    },
    sd: {
      mounted: status.sdMounted,
      state: status.sdState,
      sampleState: status.sdSampleState,
      health: status.sdHealth,
      writeBlocked: status.sdWriteBlocked,
      autoClean: status.sdAutoClean,
      totalBytes: status.sdTotalBytes,
      freeBytes: status.sdFreeBytes,
      usedBytes: status.sdUsedBytes,
    },
    syncAuto: status.syncAuto,
    uploadAuto: status.uploadAuto,
    pendantBadBlocks: status.pendantBadBlocks,
    syncRunning: status.syncRunning,
    uploadRunning: status.uploadRunning,
    uploadPaused: status.uploadPaused,
    ownershipWiping: status.ownershipWiping,
    syncTask,
    uploadTask: status.uploadTask,
    telemetryRedacted: false,
    mpIdentityOnly: false,
    usbScanPending: !isLiveScanComplete(status),
    dockedPendants,
    firmwarePlan,
    upgradeJob: existingJob,
    updatedAtMillis: Date.now(),
  }
}

/**
 * Single authoritative UI projection from persisted StoredCase facts.
 * Derives `connected`, crashed-job recovery, per-pendant `healthWarning`, and
 * `firmwarePlan.allPendantsUpToDate` purely from `pendingVerifications` so derived
 * UI fields NEVER drift out of sync or need ad-hoc imperative back-writes.
 */
export function projectCaseDevice(
  row: StoredCase,
  options: { connected: boolean; isJobActiveInMemory: boolean },
): LocalCaseDevice {
  const pending = row.pendingVerifications
  const pendingCase = row.pendingCaseVerification ?? null
  const hasAnyPending = Boolean(pendingCase || (pending && Object.keys(pending).length > 0))
  const upgradeJob = recoverInterruptedJob(
    row.device.upgradeJob,
    pending,
    options.isJobActiveInMemory,
    pendingCase,
  ).job

  const dockedPendants: CaseDockedPendantSnapshot[] = row.device.dockedPendants.map(pendant => {
    const warn = pending?.[pendant.pendantRef]
    const { healthWarning: _staleWarn, ...base } = pendant
    return warn ? { ...base, healthWarning: { errorCode: warn.errorCode, detail: warn.detail } } : base
  })

  const firmwarePlan: CaseFirmwarePlanSummary | null = row.device.firmwarePlan
    ? {
        ...row.device.firmwarePlan,
        allPendantsUpToDate:
          row.device.firmwarePlan.allPendantsUpToDate &&
          !row.device.firmwarePlan.stale &&
          !hasAnyPending &&
          dockedPendants.every(p => !p.healthWarning),
      }
    : null

  return {
    ...row.device,
    connected: options.connected,
    telemetryRedacted: Boolean(row.device.telemetryRedacted),
    mpIdentityOnly: Boolean(row.device.mpIdentityOnly || row.device.firmwarePlan?.caseReasonCode === 'mp_mobile_ota_required'),
    usbScanPending: Boolean(row.device.usbScanPending),
    pendingCaseVerification: pendingCase
      ? {
          mode: pendingCase.mode,
          expectedDisplayVersion: pendingCase.expectedDisplayVersion,
          recordedAtMillis: pendingCase.recordedAtMillis,
        }
      : null,
    pendingSdCleanOpId: row.pendingSdCleanOp?.opId ?? null,
    dockedPendants,
    firmwarePlan,
    upgradeJob,
  }
}

function pendingBelongsToJob(
  job: CaseUpgradeJobSnapshot | null,
  pending: StoredPendingPendantVerification,
  ref: string,
): boolean {
  if (!job || !job.caseDone || job.state !== 'blocked') return false
  if (pending.jobStartedAtMillis !== undefined) {
    return pending.jobStartedAtMillis === job.startedAtMillis
  }
  return job.pendantResults.some(r => r.pendantRef === ref && r.status === 'unconfirmed')
}

function upsertJobPendantResult(
  job: CaseUpgradeJobSnapshot,
  pendantRef: string,
  shortId: string,
  patch: Partial<CaseUpgradePendantResult> & Pick<CaseUpgradePendantResult, 'status' | 'detail'>,
): void {
  const idx = job.pendantResults.findIndex(r => r.pendantRef === pendantRef)
  if (idx >= 0) {
    job.pendantResults[idx] = { ...job.pendantResults[idx]!, ...patch }
  } else {
    job.pendantResults.push({ pendantRef, shortId, ...patch })
  }
}

/**
 * Pure state transition applying one FW_VERIFY outcome to `pendingMap` and (only when owned by
 * the current blocked job) to `job.pendantResults`. Returns true if the current job was touched.
 */
export function applyVerifyOutcome(params: {
  ref: string
  recRecoveryMode: boolean
  verifyCode: string
  pendingMap: Record<string, StoredPendingPendantVerification>
  job: CaseUpgradeJobSnapshot | null
}): boolean {
  const { ref, recRecoveryMode, verifyCode, pendingMap, job } = params
  const pending = pendingMap[ref]
  if (!pending) return false
  const isForJob = pendingBelongsToJob(job, pending, ref)

  if (verifyCode === 'OK') {
    delete pendingMap[ref]
    if (isForJob && job) {
      upsertJobPendantResult(job, ref, pending.shortId, {
        status: 'succeeded',
        detail: '已通过固件与录音健康复核',
        errorCode: null,
      })
    }
  } else if (verifyCode === 'E8012' || verifyCode === 'E8013') {
    const classified = classifyPendantFailure(new Error(verifyCode))
    pendingMap[ref] = {
      ...pending,
      reason: 'health_unconfirmed',
      errorCode: verifyCode,
      detail: classified.detail,
      recordedAtMillis: Date.now(),
    }
    if (isForJob && job) {
      upsertJobPendantResult(job, ref, pending.shortId, {
        status: 'unconfirmed',
        detail: classified.detail,
        errorCode: verifyCode,
      })
    }
  } else if (verifyCode === 'E8017') {
    delete pendingMap[ref]
    if (isForJob && job) {
      upsertJobPendantResult(job, ref, pending.shortId, {
        status: 'failed',
        detail: '复核确认吊坠原固件仍在运行，新固件已在备用槽位等待激活（尚未生效）。请重新点击升级继续完成激活。',
        errorCode: 'E8017',
      })
    }
  } else if (verifyCode === 'E8021') {
    // Only clear pending verification on explicit read-only FW_VERIFY layout verification (E8021),
    // never from a transient recRecoveryMode status flag alone.
    delete pendingMap[ref]
    if (isForJob && job) {
      upsertJobPendantResult(job, ref, pending.shortId, {
        status: 'recovery_required',
        detail: '检测到该吊坠进入恢复模式，请将吊坠留在盒内并使用手机即我 App 查看处理指引。',
        errorCode: 'E8021',
      })
    }
  } else if (recRecoveryMode && isForJob && job) {
    upsertJobPendantResult(job, ref, pending.shortId, {
      status: 'unconfirmed',
      detail: '检测到吊坠暂处于恢复状态，仍在等待充电盒完成校验，请保持供电并稍后刷新核对。',
      errorCode: pending.errorCode,
    })
  } else if (verifyCode === 'E8016' || verifyCode === 'MISMATCH') {
    delete pendingMap[ref]
    if (isForJob && job) {
      upsertJobPendantResult(job, ref, pending.shortId, {
        status: 'failed',
        detail: '复核确认吊坠仍运行原固件（新固件未生效），当前可安全重新升级。',
        errorCode: verifyCode,
      })
    }
  }
  return isForJob
}

const RECONCILE_WAITING_CODES = new Set([
  'PENDANT_COMMIT_OUTCOME_UNKNOWN',
  'PENDANT_SCAN_INCOMPLETE',
  'PENDANT_UNCONFIRMED',
  'E8006',
  'E8007',
  'E8008',
  'E8012',
  'E8013',
])

/**
 * Single unified terminal convergence rule for a blocked post-case job during refresh().
 * Enforces scan completeness, late-pendant accounting, and remaining pending verifications.
 */
export function convergeBlockedJobOnRefresh(params: {
  job: CaseUpgradeJobSnapshot | null
  status: ParsedCaseStatus
  proofNonce: string
  plan: CaseUsbPlanResponse
  pendingMap: Record<string, StoredPendingPendantVerification>
  touchedCurrentJob: boolean
}): CaseUpgradeJobSnapshot | null {
  const { job, status, proofNonce, plan, pendingMap, touchedCurrentJob } = params
  if (!job || !job.caseDone || job.state !== 'blocked') return job
  if (hasUnknownCommitOutcome(pendingMap)) return job

  const waitingOnReconcile = job.errorCode !== null && RECONCILE_WAITING_CODES.has(job.errorCode)
  if (!touchedCurrentJob && !waitingOnReconcile) return job

  const currentJobPendingCount = Object.entries(pendingMap).filter(([ref, p]) => pendingBelongsToJob(job, p, ref)).length
  job.doNotUnplug = false
  job.updatedAtMillis = Date.now()

  const failed = job.pendantResults.find(r => r.status === 'failed')
  if (failed) {
    job.state = 'failed'
    job.stage = 'error'
    job.currentStepLabel = failed.errorCode === 'E8017' ? '吊坠新固件待继续激活' : '吊坠复核未通过'
    job.detail = failed.detail
    job.errorCode = failed.errorCode ?? 'PENDANT_VERIFY_FAILED'
    return job
  }

  // If this job was specifically waiting for an incomplete scan to finish, re-evaluate those
  // placeholder PENDANT_SCAN_INCOMPLETE rows against the now-complete live scan & plan so the
  // job can converge cleanly instead of staying permanently blocked.
  if (isLiveScanComplete(status) && job.pendantResults.some(r => r.errorCode === 'PENDANT_SCAN_INCOMPLETE')) {
    const fresh = status.recorders.filter(r => r.fresh)
    const planByRef = matchPendantPlansByRef(status.caseId, proofNonce, fresh, plan.pendants)
    for (let i = 0; i < job.pendantResults.length; i++) {
      const r = job.pendantResults[i]!
      if (r.errorCode !== 'PENDANT_SCAN_INCOMPLETE') continue
      const pPlan = planByRef.get(r.pendantRef)
      if (pPlan?.action === 'up_to_date') {
        job.pendantResults[i] = {
          ...r,
          status: 'succeeded',
          detail: '已完成仓位扫描并确认已是最新固件',
          errorCode: null,
        }
      } else if (pPlan?.action === 'recovery_required') {
        job.pendantResults[i] = {
          ...r,
          status: 'recovery_required',
          detail: '吊坠处于恢复模式，已安全跳过',
          errorCode: 'RECOVERY_REQUIRED',
        }
      } else if (pPlan && pPlan.available) {
        job.pendantResults[i] = {
          ...r,
          status: 'pending',
          detail: '已完成仓位扫描，可重新点击升级继续更新这颗吊坠',
          targetDisplayVersion: sanitizePublicVersion(pPlan.target_display_version ?? pPlan.target_version),
          errorCode: null,
        }
      }
    }
  }

  const unconf = job.pendantResults.find(r => r.status === 'unconfirmed' || r.status === 'blocked')
  if (currentJobPendingCount > 0 || unconf) {
    job.state = 'blocked'
    job.stage = 'done'
    job.currentStepLabel = '部分吊坠待继续核对'
    job.detail = unconf?.detail ?? '仍有吊坠待完成录音健康复核，请将吊坠留在盒内并稍后点击「刷新状态」核对。'
    job.errorCode = unconf?.errorCode ?? 'PENDANT_UNCONFIRMED'
    return job
  }

  const resumable = job.pendantResults.find(r => r.status === 'pending')
  if (resumable) {
    job.state = 'failed'
    job.stage = 'error'
    job.currentStepLabel = '扫描已完成，可继续升级在仓吊坠'
    job.detail = resumable.detail
    job.errorCode = 'PENDANT_READY_TO_CONTINUE'
    return job
  }

  if (!isLiveScanComplete(status)) {
    job.state = 'blocked'
    job.stage = 'done'
    job.progressPct = 100
    job.currentStepLabel = '已完成已识别吊坠复核，在仓扫描待完成'
    job.detail = '已识别吊坠复核通过，但充电盒当前仍有在仓吊坠尚未完成扫描或身份识别，请保持接触良好后点击「刷新状态」核对。'
    job.errorCode = 'PENDANT_SCAN_INCOMPLETE'
    return job
  }

  const lateAdditions = findUnaccountedDockedPendants(status.caseId, proofNonce, status, plan, job.pendantResults)
  if (lateAdditions.length > 0) {
    job.pendantResults.push(...lateAdditions)
  }
  const hasUnresolvedLate = lateAdditions.some(item => item.status !== 'recovery_required')
  if (hasUnresolvedLate || Object.keys(pendingMap).length > 0) {
    job.state = 'blocked'
    job.stage = 'done'
    job.progressPct = 100
    job.currentStepLabel = '部分在仓吊坠待核对或升级'
    job.detail = hasUnresolvedLate
      ? '充电盒完成扫描后检测到仍有待升级或待核对的在仓吊坠，请核对后继续。'
      : '仍有其他在仓吊坠待完成录音健康复核，请保持在仓并稍后点击「刷新状态」核对。'
    job.errorCode = 'PENDANT_UNCONFIRMED'
    return job
  }

  const recov = job.pendantResults.find(r => r.status === 'recovery_required')
  const hasSucceededOrSkipped = job.pendantResults.some(r => r.status === 'succeeded' || r.status === 'skipped')
  if (recov && !hasSucceededOrSkipped) {
    job.state = 'failed'
    job.stage = 'error'
    job.currentStepLabel = '吊坠进入恢复模式'
    job.detail = recov.detail
    job.errorCode = recov.errorCode ?? 'RECOVERY_REQUIRED'
    return job
  }

  job.state = 'completed'
  job.stage = 'done'
  job.progressPct = 100
  job.currentStepLabel = recov ? '升级完成（含恢复模式提示）' : '已升级至最新正式版'
  job.detail = recov
    ? '已通过复核确认正常在仓吊坠固件生效；处于恢复模式的吊坠请单独处理。'
    : '已通过充电盒复核确认在仓吊坠固件生效且录音功能正常。'
  job.errorCode = null
  return job
}
