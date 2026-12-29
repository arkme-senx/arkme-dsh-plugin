// PARITY_SPEC: docs/feature-parity/local-case-usb-management.md (跨端对齐必读：充电盒发现/刷新/受限隔离与诊断导出单一 Owner)
import { createHash } from 'node:crypto'
import { mkdir, readdir, readFile, rename, rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { ArkmePluginError } from '../services/service.js'
import type {
  CaseUpgradeConfirmConstraints,
  CaseUpgradeJobSnapshot,
  CaseUsbEnvironment,
  CaseUsbPlanResponse,
  LocalCaseDevice,
  LocalCaseDiagnosticExport,
} from './contract.js'
import {
  caseCandidatePorts,
  CasePortUnavailableError,
  caseSerialProvider,
  normalizeCasePort,
  type CaseSerialPortInfo,
  type CaseSerialProvider,
  type CaseSerialTransport,
} from './serial.js'
import {
  LocalUsbPortLease,
  UsbPortLeaseBusyError,
  type UsbPortLeaseHandle,
} from '../local-device/port-lease.js'
import { SingleCaseSerialSession, requestVerifiedCasePlanOnUart } from './session.js'
import {
  wifiDeleteOnUart,
  wifiListOnUart,
  wifiScanOnUart,
  wifiSetOnUart,
  type CaseWifiDeleteResult,
  type CaseWifiSavedNetwork,
  type CaseWifiScanResult,
  type CaseWifiSetResult,
} from './wifi-uart.js'
import {
  generateSdCleanOpId,
  projectSdCleanResult,
  querySdCleanStatusOnUart,
  setSdAutoCleanOnUart,
  startSdCleanOnUart,
  type SdAutoCleanResult,
  type SdCleanResult,
  type StoredPendingSdCleanOp,
} from './sd-clean-uart.js'
import {
  applyVerifyOutcome,
  assertActiveEnvironment,
  assertExpectedCaseId,
  buildBaseDeviceSnapshot,
  buildBlockedNoticeDevice,
  buildMpIdentitySnapshot,
  clonePendingVerifications,
  computeLocalPendantRef,
  computeUsbPlanPendantKey,
  convergeBlockedJobOnRefresh,
  formatPlanError,
  hasUnknownCommitOutcome,
  isAuthOrEnvRejection,
  localCaseFail,
  projectCaseDevice,
  reconcilePendingCaseVerification,
  recoverInterruptedJob,
  type StoredCase,
  type StoredCaseSafetyState,
  type StoredPendingCaseVerification,
  type StoredPendingPendantVerification,
  VALID_CASE_ID,
} from './state.js'
import type { CaseProofPayload, CaseUartClient, ParsedCaseStatus } from './uart-client.js'
import {
  runCaseUpgradeJob,
  type LocalCaseTimingOptions,
  type UpgradeRunnerServicePort,
} from './upgrade-runner.js'

export { computeLocalPendantRef, computeUsbPlanPendantKey }
export type { LocalCaseTimingOptions }

export interface LocalCaseServicePort extends UpgradeRunnerServicePort {
  recordingImportUserId(): Promise<number>
}

interface Account {
  scope: string
  userId: number
}

interface ActiveUpgradeJob {
  scope: string
  controller: AbortController
  promise: Promise<void>
}

interface ActiveSdCleanJob {
  scope: string
  opId: string
  controller: AbortController
  latestResult: SdCleanResult
  promise: Promise<void>
}

const digest = (text: string) => createHash('sha256').update(text).digest('hex')

async function atomicWrite(path: string, data: string): Promise<void> {
  const tmp = `${path}.${process.pid}.${Date.now()}.tmp`
  try {
    await writeFile(tmp, data, { mode: 0o600 })
    await rename(tmp, path)
  } finally {
    await rm(tmp, { force: true }).catch(() => undefined)
  }
}

export class LocalCaseOwner {
  private readonly ports = new Map<string, CaseSerialPortInfo>()
  private readonly jobs = new Map<string, ActiveUpgradeJob>()
  private readonly activeSdCleanJobs = new Map<string, ActiveSdCleanJob>()
  private readonly recentSdCleanResults = new Map<string, { scope: string; result: SdCleanResult; recordedAtMillis: number }>()
  private readonly activeOperations = new Set<AbortController>()
  /** Ephemeral in-memory notices for cross-env / unauthorized cases: NEVER written to disk cache and NEVER include Wi-Fi/SD/pendant telemetry. */
  private readonly blockedCases = new Map<string, { scope: string; portPath: string; device: LocalCaseDevice }>()
  /** Host-internal live parsed UART telemetry keyed by caseId (memory-only, account-scoped, never for redacted cases). */
  private readonly latestLiveParsed = new Map<string, { scope: string; portPath: string; parsed: ParsedCaseStatus; sampledAtMillis: number }>()
  private readonly portLease: LocalUsbPortLease
  private currentScope = ''
  private discovering = false
  private closed = false

  constructor(
    private readonly directory: string,
    private readonly service: LocalCaseServicePort,
    private readonly serial: CaseSerialProvider = caseSerialProvider,
    private readonly supported = ['darwin', 'win32'].includes(process.platform),
    private readonly namespace = 'local-case',
    private readonly timing: LocalCaseTimingOptions = {},
    portLease: LocalUsbPortLease = new LocalUsbPortLease(),
  ) {
    this.portLease = portLease
  }

  /**
   * Host-only live parsed UART snapshots scoped to the active account.
   * Used strictly inside Host projection for full-serial cross-case pendant host adjudication;
   * NEVER serialized directly to renderer responses or persisted unredacted.
   */
  async liveParsedStatusesForHost(): Promise<Map<string, { parsed: ParsedCaseStatus; sampledAtMillis: number }>> {
    const account = await this.account()
    const out = new Map<string, { parsed: ParsedCaseStatus; sampledAtMillis: number }>()
    for (const [caseId, entry] of this.latestLiveParsed) {
      if (entry.scope === account.scope && this.ports.has(caseId)) {
        out.set(caseId, { parsed: entry.parsed, sampledAtMillis: entry.sampledAtMillis })
      }
    }
    return out
  }

  hasActiveWork(): boolean {
    return this.jobs.size > 0 || this.activeSdCleanJobs.size > 0 || this.portLease.hasAnyLease()
  }

  private assertSafePortAdmission(path: string, allowReconcileAfterCooldown: boolean): void {
    try {
      this.portLease.assertSafeToOpenPort(path, { allowReconcileAfterCooldown })
    } catch (err) {
      if (err instanceof UsbPortLeaseBusyError) {
        throw localCaseFail(err.message)
      }
      throw err
    }
  }

  /**
   * Check persisted `pending-verifications.json` BEFORE opening any physical serial port,
   * so a process restart or transient USB re-enumeration inside an active commit danger window
   * CANNOT prematurely open CP210x and hardware-reset an autonomously flashing device.
   */
  private async assertPersistedSafetyWindow(account: Account, caseId?: string): Promise<void> {
    const now = Date.now()
    const caseCooldown = this.timing.safetyLockCooldownMs ?? 40_000
    const pendantCooldown = this.timing.safetyLockCooldownMs ?? 95_000
    const checkSafety = (safety: StoredCaseSafetyState | null) => {
      if (!safety) return
      if (safety.pendingCaseVerification) {
        const remainingMs = safety.pendingCaseVerification.recordedAtMillis + caseCooldown - now
        if (remainingMs > 0) {
          const waitSec = Math.max(1, Math.ceil(remainingMs / 1000))
          throw localCaseFail(
            `充电盒固件切换结果尚未确认，设备可能正在重启与自检，请保持供电等待约 ${waitSec} 秒后再刷新核对`,
          )
        }
      }
      if (safety.pendingVerifications) {
        for (const pending of Object.values(safety.pendingVerifications)) {
          if (pending.reason === 'commit_unknown') {
            const remainingMs = pending.recordedAtMillis + pendantCooldown - now
            if (remainingMs > 0) {
              const waitSec = Math.max(1, Math.ceil(remainingMs / 1000))
              throw localCaseFail(
                `吊坠固件提交结果尚未确认，充电盒可能仍在自主刷写与激活吊坠，请保持供电等待约 ${waitSec} 秒后再刷新核对`,
              )
            }
          }
        }
      }
    }

    if (caseId) {
      checkSafety(await this.loadSafetyState(account, caseId))
      return
    }
    let dirs: string[] = []
    try {
      dirs = await readdir(join(this.directory, account.scope))
    } catch {
      return
    }
    for (const dir of dirs) {
      if (!/^[a-f0-9]{64}$/.test(dir)) continue
      let raw: StoredCaseSafetyState | null = null
      try {
        raw = JSON.parse(
          await readFile(join(this.directory, account.scope, dir, 'pending-verifications.json'), 'utf8'),
        ) as StoredCaseSafetyState
      } catch {
        /* No safety file in this dir. */
      }
      if (raw && raw.version === 1) checkSafety(raw)
    }
  }

  /**
   * Revoke locally cached telemetry & live observations for cases confirmed removed from the account
   * (preserves independent `pending-verifications.json` safety checkpoints).
   */
  async revokeRemovedCases(caseIds: readonly string[]): Promise<void> {
    if (caseIds.length === 0) return
    const account = await this.account()
    for (const rawId of caseIds) {
      const id = rawId.trim()
      if (!VALID_CASE_ID.test(id)) continue
      this.latestLiveParsed.delete(id)
      this.blockedCases.delete(`${account.scope}:${id}`)
      this.ports.delete(id)
      await this.revokeTelemetryCache(account, id)
    }
  }

  private acquirePortLock(path: string, label = 'local-case'): UsbPortLeaseHandle {
    try {
      return this.portLease.acquire([path], {
        label,
        busyMessage: '该充电盒 USB 连接正在执行升级或读写任务',
      })
    } catch (err) {
      if (err instanceof UsbPortLeaseBusyError) {
        throw localCaseFail(err.message)
      }
      throw err
    }
  }

  private linkOperationSignal(external?: AbortSignal): { signal: AbortSignal; cleanup: () => void } {
    const controller = new AbortController()
    this.activeOperations.add(controller)
    const onExternalAbort = () => controller.abort(external?.reason)
    if (external) {
      if (external.aborted) controller.abort(external.reason)
      else external.addEventListener('abort', onExternalAbort, { once: true })
    }
    return {
      signal: controller.signal,
      cleanup: () => {
        this.activeOperations.delete(controller)
        external?.removeEventListener('abort', onExternalAbort)
      },
    }
  }

  private bindPortToCase(caseId: string, candidate: CaseSerialPortInfo): void {
    for (const [oldId, oldPort] of this.ports) {
      if (oldId !== caseId && oldPort.path === candidate.path) {
        this.ports.delete(oldId)
      }
    }
    for (const [bKey, entry] of this.blockedCases) {
      if (entry.portPath === candidate.path && entry.device.id !== caseId) {
        this.blockedCases.delete(bKey)
      }
    }
    this.ports.set(caseId, candidate)
  }

  private async account(): Promise<Account> {
    if (this.closed) throw localCaseFail('设备服务已关闭')
    const userId = await this.service.recordingImportUserId()
    const scope = digest(`${this.namespace}:${this.service.deviceEnvironment()}:${userId}`)
    if (this.currentScope && this.currentScope !== scope) {
      this.cancelActive()
      for (const [k, v] of this.blockedCases) {
        if (v.scope !== scope) this.blockedCases.delete(k)
      }
      for (const [k, v] of this.latestLiveParsed) {
        if (v.scope !== scope) this.latestLiveParsed.delete(k)
      }
      for (const [k, v] of this.recentSdCleanResults) {
        if (v.scope !== scope) this.recentSdCleanResults.delete(k)
      }
    }
    this.currentScope = scope
    for (const job of this.jobs.values()) {
      if (job.scope !== scope) job.controller.abort()
    }
    for (const job of this.activeSdCleanJobs.values()) {
      if (job.scope !== scope) job.controller.abort()
    }
    return { userId, scope }
  }

  private async guard(account: Account): Promise<void> {
    const current = await this.account()
    if (current.scope !== account.scope) {
      throw localCaseFail('账号已切换，充电盒操作已停止')
    }
  }

  private caseKey(caseId: string): string {
    if (!VALID_CASE_ID.test(caseId)) throw localCaseFail('充电盒标识无效', 400)
    return digest(`case-dir:${caseId}`)
  }

  private caseFile(account: Account, caseId: string): string {
    return join(this.directory, account.scope, this.caseKey(caseId), 'case.json')
  }

  private safetyFile(account: Account, caseId: string): string {
    return join(this.directory, account.scope, this.caseKey(caseId), 'pending-verifications.json')
  }

  private async loadSafetyState(account: Account, caseId: string): Promise<StoredCaseSafetyState | null> {
    try {
      const raw = JSON.parse(await readFile(this.safetyFile(account, caseId), 'utf8')) as StoredCaseSafetyState
      if (raw.version === 1 && raw.caseId === caseId) return raw
    } catch {
      /* No separate safety file yet. */
    }
    return null
  }

  private async saveSafetyState(
    account: Account,
    caseId: string,
    pendingVerifications: Record<string, StoredPendingPendantVerification> | undefined,
    pendingCaseVerification: StoredPendingCaseVerification | null | undefined,
    pendingSdCleanOp?: StoredPendingSdCleanOp | null | undefined,
  ): Promise<void> {
    await this.guard(account)
    const dir = join(this.directory, account.scope, this.caseKey(caseId))
    const hasPending = Boolean(
      pendingCaseVerification ||
        pendingSdCleanOp ||
        (pendingVerifications && Object.keys(pendingVerifications).length > 0),
    )
    if (!hasPending) {
      await rm(this.safetyFile(account, caseId), { force: true }).catch(() => undefined)
      return
    }
    await mkdir(dir, { recursive: true, mode: 0o700 })
    const safety: StoredCaseSafetyState = {
      version: 1,
      caseId,
      ...(pendingVerifications && Object.keys(pendingVerifications).length > 0 ? { pendingVerifications } : {}),
      ...(pendingCaseVerification ? { pendingCaseVerification } : {}),
      ...(pendingSdCleanOp ? { pendingSdCleanOp } : {}),
    }
    await atomicWrite(this.safetyFile(account, caseId), JSON.stringify(safety))
  }

  /**
   * Revoke displayable telemetry & plan cache (`case.json`) while strictly preserving
   * `pending-verifications.json` so in-flight flash verification safety checkpoints survive revocation.
   */
  private async revokeTelemetryCache(account: Account, caseId: string): Promise<void> {
    await rm(this.caseFile(account, caseId), { force: true }).catch(() => undefined)
  }

  /**
   * Unified ownership / environment revocation exit used across discovery, control sessions,
   * and firmware upgrade: clears disk telemetry & in-memory live observations while keeping
   * independent safety checkpoints (`pending-verifications.json`) intact.
   */
  private async revokeCaseAccess(
    account: Account,
    caseId: string,
    candidate: CaseSerialPortInfo,
    deviceEnv: CaseUsbEnvironment | null,
    activeEnv: CaseUsbEnvironment,
    rejectCode: string,
    message: string,
  ): Promise<LocalCaseDevice> {
    const notice = buildBlockedNoticeDevice(caseId, deviceEnv, activeEnv, candidate, rejectCode, message)
    this.blockedCases.set(`${account.scope}:${caseId}`, { scope: account.scope, portPath: candidate.path, device: notice })
    this.latestLiveParsed.delete(caseId)
    this.bindPortToCase(caseId, candidate)
    await this.revokeTelemetryCache(account, caseId)
    return notice
  }

  /** Single canonical loader that always merges independent `pending-verifications.json` into `case.json`. */
  private async readMergedRowFromPath(account: Account, filePath: string, expectedCaseId?: string): Promise<StoredCase> {
    const raw = JSON.parse(await readFile(filePath, 'utf8')) as StoredCase
    if (raw.version !== 1 || !VALID_CASE_ID.test(raw.device.id) || (expectedCaseId && raw.device.id !== expectedCaseId)) {
      throw localCaseFail('本机充电盒状态缓存无效')
    }
    const safety = await this.loadSafetyState(account, raw.device.id)
    if (safety) {
      raw.pendingVerifications = {
        ...(raw.pendingVerifications ?? {}),
        ...(safety.pendingVerifications ?? {}),
      }
      if (safety.pendingCaseVerification !== undefined) {
        raw.pendingCaseVerification = safety.pendingCaseVerification
      }
      if (safety.pendingSdCleanOp !== undefined) {
        raw.pendingSdCleanOp = safety.pendingSdCleanOp
      }
    }
    return raw
  }

  private async load(account: Account, caseId: string): Promise<StoredCase> {
    return await this.readMergedRowFromPath(account, this.caseFile(account, caseId), caseId)
  }

  private async save(account: Account, row: StoredCase): Promise<void> {
    await this.guard(account)
    const dir = join(this.directory, account.scope, this.caseKey(row.device.id))
    await mkdir(dir, { recursive: true, mode: 0o700 })
    const cleanRow: StoredCase = {
      version: 1,
      device: row.device,
      ...(row.pendingVerifications && Object.keys(row.pendingVerifications).length > 0
        ? { pendingVerifications: row.pendingVerifications }
        : {}),
      ...(row.pendingCaseVerification ? { pendingCaseVerification: row.pendingCaseVerification } : {}),
      ...(row.pendingSdCleanOp ? { pendingSdCleanOp: row.pendingSdCleanOp } : {}),
    }
    await this.saveSafetyState(
      account,
      row.device.id,
      row.pendingVerifications,
      row.pendingCaseVerification,
      row.pendingSdCleanOp,
    )
    await atomicWrite(join(dir, 'case.json'), JSON.stringify(cleanRow))
  }

  /**
   * Passive read-only snapshot. NEVER opens serial ports (only enumerates them
   * to track whether a previously discovered CP210x port is still physically attached).
   */
  async snapshot(): Promise<{ supported: boolean; cases: LocalCaseDevice[]; casePortsPresent: boolean }> {
    const account = await this.account()
    const cases: LocalCaseDevice[] = []
    let supported = this.supported
    let casePortsPresent = false
    if (this.supported) {
      try {
        const listed = (await this.serial.list()).map(p => normalizeCasePort(p))
        casePortsPresent = caseCandidatePorts(listed).length > 0
        this.portLease.pruneMissingSafetyLocks(listed.map(p => p.path))
        for (const [id, port] of this.ports) {
          if (!listed.some(cur => cur.path === port.path)) {
            this.ports.delete(id)
            this.latestLiveParsed.delete(id)
          }
        }
        for (const [bKey, entry] of this.blockedCases) {
          if (!listed.some(cur => cur.path === entry.portPath)) this.blockedCases.delete(bKey)
        }
        for (const [id, entry] of this.latestLiveParsed) {
          if (!listed.some(cur => cur.path === entry.portPath)) this.latestLiveParsed.delete(id)
        }
      } catch {
        supported = false
      }
    }

    const blockedIds = new Set<string>()
    for (const entry of this.blockedCases.values()) {
      if (entry.scope === account.scope) {
        blockedIds.add(entry.device.id)
        cases.push({ ...entry.device, connected: true })
      }
    }

    let dirs: string[] = []
    try {
      dirs = await readdir(join(this.directory, account.scope))
    } catch {
      /* First use. */
    }
    for (const dir of dirs) {
      if (!/^[a-f0-9]{64}$/.test(dir)) continue
      try {
        const filePath = join(this.directory, account.scope, dir, 'case.json')
        let row = await this.readMergedRowFromPath(account, filePath)
        if (blockedIds.has(row.device.id)) continue
        const jobKey = `${account.scope}:${row.device.id}`
        const isActive = this.jobs.has(jobKey)
        if (row.device.upgradeJob?.state === 'running' && !isActive) {
          row = await this.readMergedRowFromPath(account, filePath, row.device.id)
        }
        cases.push(
          projectCaseDevice(row, {
            connected: this.ports.has(row.device.id) || isActive,
            isJobActiveInMemory: isActive,
          }),
        )
      } catch {
        /* Skip corrupted cache entry without affecting other entries. */
      }
    }
    cases.sort((a, b) => Number(b.connected) - Number(a.connected) || b.updatedAtMillis - a.updatedAtMillis)
    await this.guard(account)
    return { supported, cases, casePortsPresent }
  }

  private async requestVerifiedPlanOnUart(
    account: Account,
    uart: import('./uart-client.js').CaseUartClient,
    status: ParsedCaseStatus,
    env: CaseUsbEnvironment,
    expectedCaseId?: string,
    signal?: AbortSignal,
  ): Promise<{ proof: CaseProofPayload; plan: CaseUsbPlanResponse }> {
    return await requestVerifiedCasePlanOnUart({
      service: this.service,
      uart,
      status,
      env,
      userId: account.userId,
      expectedCaseId,
      signal,
    })
  }

  private async reconcilePendingVerificationsOnUart(
    uart: CaseUartClient,
    status: ParsedCaseStatus,
    proofNonce: string,
    plan: CaseUsbPlanResponse,
    pendingMap: Record<string, StoredPendingPendantVerification>,
    existingJob: CaseUpgradeJobSnapshot | null,
    signal?: AbortSignal,
  ): Promise<CaseUpgradeJobSnapshot | null> {
    const keys = Object.keys(pendingMap)
    const waitingScanConfirmOnly =
      keys.length === 0 &&
      existingJob !== null &&
      existingJob.state === 'blocked' &&
      existingJob.caseDone === true &&
      existingJob.errorCode === 'PENDANT_SCAN_INCOMPLETE'
    if (keys.length === 0 && !waitingScanConfirmOnly) return existingJob

    const job = existingJob ? { ...existingJob, pendantResults: existingJob.pendantResults.map(r => ({ ...r })) } : null
    let touchedCurrentJob = false

    if (keys.length > 0) {
      if (!status.fwUartFrame || status.otaState !== 'valid' || status.ownershipWiping || status.otaBusy || status.syncRunning || status.uploadRunning) {
        if (status.otaBusy && hasUnknownCommitOutcome(pendingMap) && job && job.state === 'blocked' && job.caseDone) {
          job.doNotUnplug = true
          job.detail = '充电盒仍在自主刷写与激活吊坠，请保持吊坠在仓并维持供电，稍后再点击「刷新状态」自动复核结果。'
          job.updatedAtMillis = Date.now()
        }
        return job
      }

      for (const rec of status.recorders) {
        if (!rec.fresh) continue
        const ref = computeLocalPendantRef(status.caseId, rec.serial)
        const pending = pendingMap[ref]
        if (!pending) continue
        try {
          const verifyCode = await uart.inspectPendantInstalled(rec.serial, pending.expectedImageHash, 25_000, signal)
          if (applyVerifyOutcome({ ref, recRecoveryMode: rec.recoveryMode, verifyCode, pendingMap, job })) {
            touchedCurrentJob = true
          }
        } catch {
          /* Keep pending verification intact on transient UART timeout/error. */
        }
      }
    }

    return convergeBlockedJobOnRefresh({
      job,
      status,
      proofNonce,
      plan,
      pendingMap,
      touchedCurrentJob,
    })
  }

  private async probeSinglePort(
    account: Account,
    candidate: CaseSerialPortInfo,
    signal?: AbortSignal,
    expectedCaseId?: string,
    options: { allowReconcileAfterCooldown?: boolean } = {},
  ): Promise<LocalCaseDevice> {
    this.assertSafePortAdmission(candidate.path, Boolean(options.allowReconcileAfterCooldown))
    await this.assertPersistedSafetyWindow(account, expectedCaseId)
    const lease = this.acquirePortLock(candidate.path, 'local-case-probe')
    const session = new SingleCaseSerialSession(this.serial, candidate)
    try {
      await this.serial.assertAvailable?.([candidate])
      const { uart } = await session.openIfNeeded()
      signal?.throwIfAborted()
      await this.guard(account)
      const env = this.service.deviceEnvironment()

      let status: ParsedCaseStatus | null = null
      try {
        status = await uart.queryStatusSettled(
          this.timing.statusQueryTimeoutMs ?? 3000,
          signal,
          this.timing.powerSettleStepMs ?? 600,
          {
            expectedEnv: env,
            settleBudgetMs: this.timing.statusSettleBudgetMs,
          },
        )
      } catch (statusErr) {
        signal?.throwIfAborted()
        const identity = await uart.queryDeviceIdentity(Math.min(this.timing.statusQueryTimeoutMs ?? 2000, 2000), signal)
        if (identity && identity.deviceType === 'case' && identity.deviceId && VALID_CASE_ID.test(identity.deviceId) && identity.isMassProduction) {
          assertExpectedCaseId(identity.deviceId, expectedCaseId)
          if (env !== 'production') {
            return await this.revokeCaseAccess(
              account,
              identity.deviceId,
              candidate,
              'production',
              env,
              'case-environment-mismatch',
              '当前充电盒运行在生产环境，与当前即我登录环境（测试环境）不一致，已拦截操作以防跨环境误刷',
            )
          }
          this.blockedCases.delete(`${account.scope}:${identity.deviceId}`)
          let existingJob: CaseUpgradeJobSnapshot | null = null
          let pendingVerifications: Record<string, StoredPendingPendantVerification> = {}
          let pendingCaseVerification: StoredPendingCaseVerification | null = null
          let pendingSdCleanOp: StoredPendingSdCleanOp | null = null
          try {
            const stored = await this.load(account, identity.deviceId)
            pendingVerifications = clonePendingVerifications(stored.pendingVerifications)
            pendingCaseVerification = stored.pendingCaseVerification ?? null
            pendingSdCleanOp = stored.pendingSdCleanOp ?? null
            existingJob = recoverInterruptedJob(stored.device.upgradeJob, pendingVerifications, false, pendingCaseVerification).job
          } catch {
            const safety = await this.loadSafetyState(account, identity.deviceId)
            if (safety) {
              pendingVerifications = clonePendingVerifications(safety.pendingVerifications)
              pendingCaseVerification = safety.pendingCaseVerification ?? null
              pendingSdCleanOp = safety.pendingSdCleanOp ?? null
            }
          }
          const row: StoredCase = {
            version: 1,
            device: buildMpIdentitySnapshot(identity, candidate, existingJob),
            ...(Object.keys(pendingVerifications).length > 0 ? { pendingVerifications } : {}),
            ...(pendingCaseVerification ? { pendingCaseVerification } : {}),
            ...(pendingSdCleanOp ? { pendingSdCleanOp } : {}),
          }
          this.bindPortToCase(row.device.id, candidate)
          await this.save(account, row)
          return projectCaseDevice(row, { connected: true, isJobActiveInMemory: false })
        }
        throw statusErr
      }

      assertExpectedCaseId(status.caseId, expectedCaseId)
      const blockedKey = `${account.scope}:${status.caseId}`
      let proof: CaseProofPayload | null = null
      let plan: CaseUsbPlanResponse | null = null
      let planError: string | null = null
      let authOrEnvRejected = false
      let rejectCode = 'plan_error'

      try {
        const verified = await this.requestVerifiedPlanOnUart(account, uart, status, env, expectedCaseId, signal)
        proof = verified.proof
        plan = verified.plan
      } catch (err) {
        signal?.throwIfAborted()
        planError = formatPlanError(err)
        authOrEnvRejected = isAuthOrEnvRejection(err)
        if (err instanceof ArkmePluginError) rejectCode = err.code
      }

      if (authOrEnvRejected) {
        return await this.revokeCaseAccess(account, status.caseId, candidate, status.environment, env, rejectCode, planError!)
      }

      if (!plan || !proof) {
        let existingStored: StoredCase | null = null
        try {
          existingStored = await this.load(account, status.caseId)
        } catch {
          /* Not previously owned/cached by this account. */
        }
        if (this.blockedCases.has(blockedKey) || !existingStored) {
          const priorNotice = this.blockedCases.get(blockedKey)?.device
          const reasonCode = priorNotice?.firmwarePlan?.caseReasonCode ?? rejectCode
          const message = priorNotice?.firmwarePlan?.errorMessage ?? planError ?? '暂时无法核验充电盒归属与固件状态，请稍后重试'
          const notice = buildBlockedNoticeDevice(status.caseId, status.environment, env, candidate, reasonCode, message)
          this.blockedCases.set(blockedKey, { scope: account.scope, portPath: candidate.path, device: notice })
          this.bindPortToCase(status.caseId, candidate)
          return notice
        }
        const normalizedJob = recoverInterruptedJob(
          existingStored.device.upgradeJob,
          existingStored.pendingVerifications,
          false,
          existingStored.pendingCaseVerification,
        ).job
        // Preserve existing telemetry timestamp, pending safety checkpoints (including SD_CLEAN op), and mark firmwarePlan stale.
        const preservedRow: StoredCase = {
          version: 1,
          device: {
            ...existingStored.device,
            connected: true,
            portLabel: candidate.path ? existingStored.device.portLabel : null,
            upgradeJob: normalizedJob,
            firmwarePlan: existingStored.device.firmwarePlan
              ? { ...existingStored.device.firmwarePlan, stale: true, errorMessage: planError }
              : null,
          },
          ...(existingStored.pendingVerifications && Object.keys(existingStored.pendingVerifications).length > 0
            ? { pendingVerifications: existingStored.pendingVerifications }
            : {}),
          ...(existingStored.pendingCaseVerification ? { pendingCaseVerification: existingStored.pendingCaseVerification } : {}),
          ...(existingStored.pendingSdCleanOp ? { pendingSdCleanOp: existingStored.pendingSdCleanOp } : {}),
        }
        this.bindPortToCase(status.caseId, candidate)
        await this.save(account, preservedRow)
        return projectCaseDevice(preservedRow, { connected: true, isJobActiveInMemory: false })
      }

      this.blockedCases.delete(blockedKey)
      let existingJob: CaseUpgradeJobSnapshot | null = null
      let pendingVerifications: Record<string, StoredPendingPendantVerification> = {}
      let pendingCaseVerification: StoredPendingCaseVerification | null = null
      let pendingSdCleanOp: StoredPendingSdCleanOp | null = null
      try {
        const stored = await this.load(account, status.caseId)
        pendingVerifications = clonePendingVerifications(stored.pendingVerifications)
        pendingCaseVerification = stored.pendingCaseVerification ?? null
        pendingSdCleanOp = stored.pendingSdCleanOp ?? null
        existingJob = recoverInterruptedJob(stored.device.upgradeJob, pendingVerifications, false, pendingCaseVerification).job
      } catch {
        const safety = await this.loadSafetyState(account, status.caseId)
        if (safety) {
          pendingVerifications = clonePendingVerifications(safety.pendingVerifications)
          pendingCaseVerification = safety.pendingCaseVerification ?? null
          pendingSdCleanOp = safety.pendingSdCleanOp ?? null
        }
      }

      // Reconcile pending case-self firmware verification BEFORE clearing safety lock.
      // On macOS, opening CP210x resets ESP32-S3 (uptime_ms starts at 0). For legacy pre-1.3.7 firmware
      // (ota_state omitted, requiring >=35s uptime) or pending_verify, stay on THIS SAME open handle
      // within a bounded wait instead of closing and resetting again on the next refresh!
      if (pendingCaseVerification) {
        let caseReconcile = reconcilePendingCaseVerification(pendingCaseVerification, status)
        const needsSameHandleStabilize =
          !caseReconcile.clear &&
          caseReconcile.outcome === 'still_pending' &&
          ((!status.otaStateReported && !status.fwUartFrame) || status.otaState === 'pending_verify')
        if (needsSameHandleStabilize) {
          const waitBudgetMs = this.timing.rebootConfirmTimeoutMs ?? 42_000
          const pollStepMs = this.timing.rebootPollIntervalMs ?? 2_000
          const deadline = Date.now() + waitBudgetMs
          while (!caseReconcile.clear && Date.now() < deadline) {
            signal?.throwIfAborted()
            if (pollStepMs > 0) {
              await delay(Math.min(pollStepMs, Math.max(1, deadline - Date.now())), undefined, { signal })
            }
            const nextStatus = await uart
              .queryStatus(this.timing.statusQueryTimeoutMs ?? 3000, signal)
              .catch(() => null)
            if (nextStatus && nextStatus.caseId === status.caseId) {
              status = nextStatus
              caseReconcile = reconcilePendingCaseVerification(pendingCaseVerification, status)
            }
          }
        }
        if (caseReconcile.clear) {
          pendingCaseVerification = null
          this.portLease.clearPhysicalSafetyLock(candidate.path)
          if (existingJob && existingJob.state === 'blocked' && existingJob.errorCode === 'CASE_COMMIT_OUTCOME_UNKNOWN') {
            existingJob = {
              ...existingJob,
              doNotUnplug: false,
              state: caseReconcile.outcome === 'confirmed_new' ? 'completed' : 'failed',
              stage: caseReconcile.outcome === 'confirmed_new' ? 'done' : 'error',
              caseDone: caseReconcile.outcome === 'confirmed_new',
              currentStepLabel:
                caseReconcile.outcome === 'confirmed_new' ? '充电盒新固件已确认生效' : '充电盒已保留原固件',
              detail: caseReconcile.detail ?? existingJob.detail,
              errorCode: caseReconcile.outcome === 'confirmed_new' ? null : 'CASE_ROLLBACK_OR_NOT_COMMITTED',
              updatedAtMillis: Date.now(),
            }
          }
        } else if (existingJob && existingJob.state === 'blocked' && existingJob.errorCode === 'CASE_COMMIT_OUTCOME_UNKNOWN') {
          existingJob = {
            ...existingJob,
            doNotUnplug: true,
            detail: caseReconcile.detail ?? existingJob.detail,
            updatedAtMillis: Date.now(),
          }
        }
      }

      existingJob = await this.reconcilePendingVerificationsOnUart(
        uart,
        status,
        proof.proof_nonce,
        plan,
        pendingVerifications,
        existingJob,
        signal,
      )
      if (!pendingCaseVerification && !hasUnknownCommitOutcome(pendingVerifications)) {
        this.portLease.clearPhysicalSafetyLock(candidate.path)
      }
      const row: StoredCase = {
        version: 1,
        device: buildBaseDeviceSnapshot(status, candidate, env, proof.proof_nonce, plan, null, existingJob),
        ...(Object.keys(pendingVerifications).length > 0 ? { pendingVerifications } : {}),
        ...(pendingCaseVerification ? { pendingCaseVerification } : {}),
        ...(pendingSdCleanOp ? { pendingSdCleanOp } : {}),
      }
      this.bindPortToCase(row.device.id, candidate)
      this.latestLiveParsed.set(row.device.id, {
        scope: account.scope,
        portPath: candidate.path,
        parsed: status,
        sampledAtMillis: status.sampledAtMillis,
      })
      await this.save(account, row)
      return projectCaseDevice(row, { connected: true, isJobActiveInMemory: false })
    } finally {
      await session.close()
      lease.release()
    }
  }

  async discover(signal?: AbortSignal): Promise<{ supported: boolean; cases: LocalCaseDevice[]; discovered: number; unavailableError?: string }> {
    if (!this.supported) return { ...(await this.snapshot()), discovered: 0 }
    if (this.discovering) throw localCaseFail('正在查找设备，请稍候')
    const account = await this.account()
    const op = this.linkOperationSignal(signal)
    this.discovering = true
    try {
      const candidates = caseCandidatePorts(await this.serial.list()).slice(0, 8)
      const visible = new Set(candidates.map(p => p.path))
      this.portLease.pruneMissingSafetyLocks([...visible])
      for (const [id, port] of this.ports) {
        if (!visible.has(port.path) && !this.jobs.has(`${account.scope}:${id}`)) this.ports.delete(id)
      }
      for (const [bKey, entry] of this.blockedCases) {
        if (!visible.has(entry.portPath)) this.blockedCases.delete(bKey)
      }
      // Enforce persisted commit danger window BEFORE opening any candidate port (survives process restart!).
      if (candidates.length > 0) {
        try {
          await this.assertPersistedSafetyWindow(account)
        } catch (err) {
          const snap = await this.snapshot()
          return {
            ...snap,
            discovered: 0,
            unavailableError: err instanceof Error ? err.message : '充电盒可能正在完成固件切换与自检，请稍后再试',
          }
        }
      }
      let discovered = 0
      let unavailableError: string | undefined
      for (const candidate of candidates) {
        op.signal.throwIfAborted()
        await this.guard(account)
        if (this.portLease.isPortHeld(candidate.path)) {
          discovered++
          continue
        }
        try {
          this.portLease.assertSafeToOpenPort(candidate.path, { allowReconcileAfterCooldown: false })
        } catch (err) {
          unavailableError ??= err instanceof Error ? err.message : '充电盒可能正在完成固件切换与自检，请稍后再试'
          continue
        }
        try {
          await this.probeSinglePort(account, candidate, op.signal)
          discovered++
        } catch (err) {
          op.signal.throwIfAborted()
          if (err instanceof CasePortUnavailableError) {
            unavailableError ??= err.message
          }
        }
      }
      const snap = await this.snapshot()
      return { ...snap, discovered, ...(unavailableError ? { unavailableError } : {}) }
    } finally {
      op.cleanup()
      this.discovering = false
    }
  }

  async refresh(caseId: string, signal?: AbortSignal): Promise<{ supported: boolean; cases: LocalCaseDevice[] }> {
    const account = await this.account()
    if (!VALID_CASE_ID.test(caseId)) throw localCaseFail('充电盒标识无效', 400)
    if (this.jobs.has(`${account.scope}:${caseId}`)) return this.snapshot()
    const op = this.linkOperationSignal(signal)
    try {
      const candidate = this.ports.get(caseId)
      if (!candidate) {
        let hasCached = false
        try {
          await this.load(account, caseId)
          hasCached = true
        } catch {
          /* Never probe arbitrary host serial ports for an unknown/uncached caseId. */
        }
        if (!hasCached) {
          throw localCaseFail('充电盒未连接，请插入 USB 后点击「查找设备」')
        }
        // Known cached case after app restart or USB re-plug: re-scan cleanly on explicit user click.
        const redetected = await this.discover(op.signal)
        if (!this.ports.has(caseId)) {
          throw localCaseFail(redetected.unavailableError ?? '未检测到该充电盒，请确认 USB 数据线已连接后重试')
        }
        return { supported: redetected.supported, cases: redetected.cases }
      }
      await this.probeSinglePort(account, candidate, op.signal, caseId, { allowReconcileAfterCooldown: true })
      return this.snapshot()
    } finally {
      op.cleanup()
    }
  }

  async startUpgrade(
    caseId: string,
    confirmedTargets?: CaseUpgradeConfirmConstraints,
  ): Promise<{ supported: boolean; cases: LocalCaseDevice[] }> {
    if (!VALID_CASE_ID.test(caseId)) throw localCaseFail('充电盒标识无效', 400)
    const account = await this.account()
    const jobKey = `${account.scope}:${caseId}`
    if (this.jobs.has(jobKey)) return this.snapshot()
    if (this.activeSdCleanJobs.has(jobKey)) {
      throw localCaseFail('充电盒正在清理已上传录音，请等待清理完成后再升级')
    }
    if (this.blockedCases.has(jobKey)) {
      throw localCaseFail('该充电盒当前环境或归属未通过校验，请核对环境与账号后点击「刷新状态」')
    }
    const candidate = this.ports.get(caseId)
    if (!this.supported || !candidate) {
      throw localCaseFail('请先通过 USB 连接充电盒并点击「查找设备」')
    }
    this.assertSafePortAdmission(candidate.path, false)

    const lease = this.acquirePortLock(candidate.path, 'local-case-upgrade')
    const controller = new AbortController()
    const jobEntry: ActiveUpgradeJob = { scope: account.scope, controller, promise: Promise.resolve() }
    this.jobs.set(jobKey, jobEntry)

    const releaseOwnership = () => {
      if (this.jobs.get(jobKey) === jobEntry) this.jobs.delete(jobKey)
      lease.release()
    }

    let row: StoredCase
    try {
      row = await this.load(account, caseId)
      if (row.device.ownershipWiping) {
        throw localCaseFail('充电盒正在清除归属数据，暂不可执行升级')
      }
      if (row.device.firmwarePlan?.stale) {
        throw localCaseFail('固件状态尚未核对完成，请先点击「刷新状态」后再升级')
      }
      if (row.pendingCaseVerification) {
        throw localCaseFail('充电盒上次固件切换结果尚未确认，请保持供电并先点击「刷新状态」核对结果')
      }
      if (hasUnknownCommitOutcome(row.pendingVerifications)) {
        throw localCaseFail('有吊坠在提交固件后结果尚未确认，充电盒可能仍在自主刷写，请保持吊坠在仓供电并先点击「刷新状态」自动复核结果')
      }
      row.pendingVerifications = clonePendingVerifications(row.pendingVerifications)
      const now = Date.now()
      row.device.upgradeJob = {
        state: 'running',
        stage: 'preparing',
        doNotUnplug: false,
        progressPct: 2,
        currentStepLabel: '准备升级环境',
        detail: '正在向云端核验归属与最新官方固件版本…',
        targetCaseDisplayVersion: row.device.firmwarePlan?.caseTargetDisplayVersion ?? null,
        caseDone: false,
        pendantResults: row.device.dockedPendants.map(p => ({
          pendantRef: p.pendantRef,
          shortId: p.shortId,
          status: p.recoveryMode ? 'recovery_required' : 'pending',
          detail: p.recoveryMode ? '处于恢复模式，已安全跳过' : '等待充电盒就绪',
          targetDisplayVersion: p.plan?.targetDisplayVersion ?? null,
        })),
        startedAtMillis: now,
        updatedAtMillis: now,
        errorCode: null,
      }
      await this.save(account, row)
    } catch (error) {
      releaseOwnership()
      throw error
    }

    let saveChain: Promise<void> = Promise.resolve()
    const updateJob = async (patch: Partial<CaseUpgradeJobSnapshot>) => {
      const next = saveChain.catch(() => undefined).then(async () => {
        await this.guard(account)
        if (!row.device.upgradeJob) return
        row.device.upgradeJob = { ...row.device.upgradeJob, ...patch, updatedAtMillis: Date.now() }
        row.device.updatedAtMillis = Date.now()
        await this.save(account, row)
      })
      saveChain = next
      await next
    }
    const persistSafetyState = async () => {
      const next = saveChain.catch(() => undefined).then(async () => {
        await this.saveSafetyState(
          account,
          caseId,
          row.pendingVerifications,
          row.pendingCaseVerification,
          row.pendingSdCleanOp,
        )
      })
      saveChain = next
      await next
    }

    jobEntry.promise = runCaseUpgradeJob({
      userId: account.userId,
      env: this.service.deviceEnvironment(),
      expectedCaseId: caseId,
      candidate,
      row,
      serial: this.serial,
      service: this.service,
      timing: this.timing,
      signal: controller.signal,
      confirmedTargets,
      guardAccount: () => this.guard(account),
      updateJob,
      persistSafetyState,
      onEnterCommitDangerWindow: reason => {
        this.portLease.markPhysicalSafetyLock(candidate.path, reason, process.platform, this.timing.safetyLockCooldownMs)
      },
      onClearCommitDangerWindow: () => {
        this.portLease.clearPhysicalSafetyLock(candidate.path)
      },
      onLiveStatusUpdated: status => {
        if (!status) {
          this.latestLiveParsed.delete(caseId)
        } else {
          this.latestLiveParsed.set(caseId, {
            scope: account.scope,
            portPath: candidate.path,
            parsed: status,
            sampledAtMillis: status.sampledAtMillis,
          })
        }
      },
      onAuthOrEnvRejected: async (code, message, deviceEnv) => {
        await this.revokeCaseAccess(account, caseId, candidate, deviceEnv, this.service.deviceEnvironment(), code, message)
      },
    })
      .finally(() => saveChain.catch(() => undefined))
      .finally(releaseOwnership)

    return this.snapshot()
  }

  /**
   * Shared verified single-session wrapper for Stage 2 charging-case USB controls (Wi-Fi / SD).
   * Acquires exclusive LocalUsbPortLease + single SingleCaseSerialSession, re-verifies physical
   * caseId, environment, current account ownership (via CASE_PROOF + usb-plan), !ownershipWiping,
   * !otaBusy, and !pendingCaseVerification BEFORE executing any stateful UART command.
   */
  private async withVerifiedControlSession<T>(
    caseId: string,
    label: string,
    signal: AbortSignal | undefined,
    run: (ctx: {
      account: Account
      candidate: CaseSerialPortInfo
      uart: CaseUartClient
      status: ParsedCaseStatus
      proof: CaseProofPayload
      plan: CaseUsbPlanResponse
      stored: StoredCase | null
      env: CaseUsbEnvironment
      signal: AbortSignal
      retainForBackground: () => { session: SingleCaseSerialSession; lease: UsbPortLeaseHandle }
    }) => Promise<T>,
  ): Promise<T> {
    if (!VALID_CASE_ID.test(caseId)) throw localCaseFail('充电盒标识无效', 400)
    const account = await this.account()
    const jobKey = `${account.scope}:${caseId}`
    if (this.jobs.has(jobKey)) {
      throw localCaseFail('充电盒正在执行固件升级，请等待升级完成后再操作')
    }
    if (this.activeSdCleanJobs.has(jobKey)) {
      throw localCaseFail('充电盒正在执行存储清理任务，请等待完成后再操作')
    }
    if (this.blockedCases.has(jobKey)) {
      throw localCaseFail('该充电盒当前环境或归属未通过校验，请核对环境与账号后点击「刷新状态」')
    }
    const candidate = this.ports.get(caseId)
    if (!this.supported || !candidate) {
      throw localCaseFail('请先通过 USB 连接充电盒并点击「查找设备」')
    }
    this.assertSafePortAdmission(candidate.path, false)
    const op = this.linkOperationSignal(signal)
    const lease = this.acquirePortLock(candidate.path, label)
    const session = new SingleCaseSerialSession(this.serial, candidate)
    let retainSessionOpen = false
    try {
      await this.serial.assertAvailable?.([candidate])
      const { uart } = await session.openIfNeeded()
      op.signal.throwIfAborted()
      await this.guard(account)
      const env = this.service.deviceEnvironment()

      let status: ParsedCaseStatus
      try {
        status = await uart.queryStatusSettled(
          this.timing.statusQueryTimeoutMs ?? 3000,
          op.signal,
          this.timing.powerSettleStepMs ?? 600,
          {
            expectedEnv: env,
            settleBudgetMs: this.timing.statusSettleBudgetMs,
          },
        )
      } catch (err) {
        op.signal.throwIfAborted()
        // Check if this is a production-locked MP case exposing DEVICE_IDENTITY only
        const identity = await uart
          .queryDeviceIdentity(Math.min(this.timing.statusQueryTimeoutMs ?? 2000, 2000), op.signal)
          .catch(() => null)
        if (identity?.isMassProduction) {
          throw localCaseFail('此充电盒受硬件安全保护，请在即我手机 App 中管理 Wi-Fi 与存储空间')
        }
        throw localCaseFail(formatPlanError(err, '无法读取充电盒状态，请检查 USB 连接后重试'))
      }

      assertExpectedCaseId(status.caseId, caseId)
      try {
        assertActiveEnvironment(status, env)
      } catch (envErr) {
        const msg = formatPlanError(envErr)
        const rejectCode = envErr instanceof ArkmePluginError ? envErr.code : 'case-environment-mismatch'
        await this.revokeCaseAccess(account, status.caseId, candidate, status.environment, env, rejectCode, msg)
        throw localCaseFail(msg)
      }
      if (status.ownershipWiping) {
        throw localCaseFail('充电盒正在执行解绑数据清理，请等待清理完成后再操作')
      }
      if (status.otaBusy) {
        throw localCaseFail('充电盒正在进行固件更新，请等待更新完成后再操作')
      }

      let proof: CaseProofPayload
      let plan: CaseUsbPlanResponse
      try {
        const verified = await this.requestVerifiedPlanOnUart(account, uart, status, env, caseId, op.signal)
        proof = verified.proof
        plan = verified.plan
      } catch (err) {
        op.signal.throwIfAborted()
        if (isAuthOrEnvRejection(err)) {
          const msg = formatPlanError(err)
          const rejectCode = err instanceof ArkmePluginError ? err.code : 'auth-rejected'
          await this.revokeCaseAccess(account, status.caseId, candidate, status.environment, env, rejectCode, msg)
          throw localCaseFail(msg)
        }
        throw localCaseFail(formatPlanError(err, '未能核验充电盒当前账号权限，请联网后重试'))
      }

      let stored: StoredCase | null = null
      try {
        stored = await this.load(account, caseId)
      } catch {
        const safety = await this.loadSafetyState(account, caseId)
        if (safety) {
          stored = {
            version: 1,
            device: buildBaseDeviceSnapshot(status, candidate, env, proof.proof_nonce, plan, null, null),
            ...(safety.pendingVerifications ? { pendingVerifications: safety.pendingVerifications } : {}),
            ...(safety.pendingCaseVerification ? { pendingCaseVerification: safety.pendingCaseVerification } : {}),
            ...(safety.pendingSdCleanOp ? { pendingSdCleanOp: safety.pendingSdCleanOp } : {}),
          }
        }
      }
      if (stored?.pendingCaseVerification) {
        throw localCaseFail('充电盒上次固件切换结果尚未确认，请先点击「刷新状态」核对结果')
      }
      if (hasUnknownCommitOutcome(stored?.pendingVerifications)) {
        throw localCaseFail('有吊坠在提交固件后结果尚未确认，请保持供电并先点击「刷新状态」自动复核结果')
      }

      return await run({
        account,
        candidate,
        uart,
        status,
        proof,
        plan,
        stored,
        env,
        signal: op.signal,
        retainForBackground: () => {
          retainSessionOpen = true
          return { session, lease }
        },
      })
    } finally {
      if (!retainSessionOpen) {
        await session.close()
        lease.release()
      }
      op.cleanup()
    }
  }

  private async persistUpdatedStatus(
    account: Account,
    candidate: CaseSerialPortInfo,
    env: CaseUsbEnvironment,
    status: ParsedCaseStatus,
    proof: CaseProofPayload,
    plan: CaseUsbPlanResponse,
    stored: StoredCase | null,
    pendingSdCleanOp?: StoredPendingSdCleanOp | null,
  ): Promise<void> {
    const nextPendingSd = pendingSdCleanOp === undefined ? stored?.pendingSdCleanOp ?? null : pendingSdCleanOp
    const row: StoredCase = {
      version: 1,
      device: buildBaseDeviceSnapshot(
        status,
        candidate,
        env,
        proof.proof_nonce,
        plan,
        null,
        stored?.device.upgradeJob ?? null,
      ),
      ...(stored?.pendingVerifications && Object.keys(stored.pendingVerifications).length > 0
        ? { pendingVerifications: stored.pendingVerifications }
        : {}),
      ...(stored?.pendingCaseVerification ? { pendingCaseVerification: stored.pendingCaseVerification } : {}),
      ...(nextPendingSd ? { pendingSdCleanOp: nextPendingSd } : {}),
    }
    this.latestLiveParsed.set(row.device.id, {
      scope: account.scope,
      portPath: candidate.path,
      parsed: status,
      sampledAtMillis: status.sampledAtMillis,
    })
    await this.save(account, row)
  }

  async wifiList(caseId: string, signal?: AbortSignal): Promise<{ savedNetworks: CaseWifiSavedNetwork[]; connectedSsid: string | null; wifiConnected: boolean | null }> {
    return await this.withVerifiedControlSession(caseId, 'local-case-wifi-list', signal, async ctx => {
      const savedNetworks = await wifiListOnUart(ctx.uart, 4_000, ctx.signal)
      return {
        savedNetworks,
        connectedSsid: ctx.status.wifiConnected ? ctx.status.wifiSsid : null,
        wifiConnected: ctx.status.wifiConnected,
      }
    })
  }

  async wifiScan(caseId: string, signal?: AbortSignal): Promise<CaseWifiScanResult> {
    return await this.withVerifiedControlSession(caseId, 'local-case-wifi-scan', signal, async ctx => {
      const scanRes = await wifiScanOnUart(ctx.uart, 15_000, ctx.signal)
      // Piggyback WIFI_LIST on THIS SAME open session so scanning also populates saved APs without an extra CP210x reopen!
      const savedNetworks = await wifiListOnUart(ctx.uart, 4_000, ctx.signal).catch(() => undefined)
      return {
        ...scanRes,
        ...(savedNetworks ? { savedNetworks } : {}),
        connectedSsid: ctx.status.wifiConnected ? ctx.status.wifiSsid : null,
      }
    })
  }

  async wifiSet(caseId: string, ssid: string, password: string, signal?: AbortSignal): Promise<CaseWifiSetResult> {
    return await this.withVerifiedControlSession(caseId, 'local-case-wifi-set', signal, async ctx => {
      const { result, latestStatus } = await wifiSetOnUart(ctx.uart, ssid, password, {
        commandTimeoutMs: 5_000,
        verifyIntervalMs: this.timing.powerSettleStepMs ? Math.max(100, this.timing.powerSettleStepMs) : 1_100,
        maxVerifyPolls: this.timing.wifiVerifyMaxPolls ?? 10,
        statusTimeoutMs: this.timing.statusQueryTimeoutMs ?? 2_500,
        signal: ctx.signal,
      })
      // Query updated saved AP list on THIS SAME open session so UI never needs a second macOS CP210x reopen!
      const savedNetworks = await wifiListOnUart(ctx.uart, 4_000, ctx.signal).catch(() => undefined)
      const nextStatus = latestStatus ?? ctx.status
      await this.persistUpdatedStatus(ctx.account, ctx.candidate, ctx.env, nextStatus, ctx.proof, ctx.plan, ctx.stored)
      return savedNetworks ? { ...result, savedNetworks } : result
    })
  }

  async wifiDelete(
    caseId: string,
    ssid: string,
    rawName?: string,
    signal?: AbortSignal,
  ): Promise<CaseWifiDeleteResult> {
    return await this.withVerifiedControlSession(caseId, 'local-case-wifi-delete', signal, async ctx => {
      const res = await wifiDeleteOnUart(ctx.uart, ssid, {
        rawName,
        timeoutMs: 4_000,
        signal: ctx.signal,
      })
      const latestStatus = await ctx.uart.queryStatus(this.timing.statusQueryTimeoutMs ?? 2_500, ctx.signal).catch(() => ctx.status)
      await this.persistUpdatedStatus(ctx.account, ctx.candidate, ctx.env, latestStatus, ctx.proof, ctx.plan, ctx.stored)
      return res
    })
  }

  async setSdAutoClean(caseId: string, enabled: boolean, signal?: AbortSignal): Promise<SdAutoCleanResult> {
    return await this.withVerifiedControlSession(caseId, 'local-case-sd-auto-clean', signal, async ctx => {
      if (ctx.status.sdMounted === false || ctx.status.sdWriteBlocked === true || ctx.status.sdHealth === 'replace') {
        throw localCaseFail('存储卡当前不可写入或未就绪，暂不可修改自动清理设置')
      }
      const res = await setSdAutoCleanOnUart(ctx.uart, enabled, 4_000, ctx.signal)
      const latestStatus = await ctx.uart.queryStatus(this.timing.statusQueryTimeoutMs ?? 2_500, ctx.signal).catch(() => ({
        ...ctx.status,
        sdAutoClean: res.enabled,
      }))
      await this.persistUpdatedStatus(ctx.account, ctx.candidate, ctx.env, latestStatus, ctx.proof, ctx.plan, ctx.stored)
      return res
    })
  }

  /**
   * Hold a SINGLE open serial session & port lease across the entire running SD_CLEAN lifecycle
   * so polling SD_CLEAN STATUS NEVER closes & reopens CP210x (which would hardware-reset ESP32-S3 on macOS!).
   */
  private attachRunningSdCleanMonitor(params: {
    account: Account
    caseId: string
    candidate: CaseSerialPortInfo
    env: CaseUsbEnvironment
    uart: CaseUartClient
    status: ParsedCaseStatus
    proof: CaseProofPayload
    plan: CaseUsbPlanResponse
    stored: StoredCase | null
    opId: string
    initialResult: SdCleanResult
    session: SingleCaseSerialSession
    lease: UsbPortLeaseHandle
  }): void {
    const jobKey = `${params.account.scope}:${params.caseId}`
    const controller = new AbortController()
    const pollIntervalMs = this.timing.sdCleanPollIntervalMs ?? 1_000
    const maxRunMs = 120_000

    const job: ActiveSdCleanJob = {
      scope: params.account.scope,
      opId: params.opId,
      controller,
      latestResult: params.initialResult,
      promise: Promise.resolve(),
    }
    this.activeSdCleanJobs.set(jobKey, job)

    job.promise = (async () => {
      const deadline = Date.now() + maxRunMs
      try {
        while (!controller.signal.aborted && Date.now() < deadline) {
          if (pollIntervalMs > 0) {
            await delay(pollIntervalMs, undefined, { signal: controller.signal })
          }
          await this.guard(params.account)
          let next: SdCleanResult
          try {
            next = await querySdCleanStatusOnUart(
              params.uart,
              params.opId,
              params.status.sdUsedBytes,
              5_000,
              controller.signal,
            )
          } catch (pollErr) {
            if (controller.signal.aborted || (pollErr instanceof Error && pollErr.name === 'AbortError')) {
              return
            }
            const errMsg = pollErr instanceof Error ? pollErr.message : String(pollErr)
            const isPhysicalDisconnect = /已关闭|已断开|closed|disconnected|EIO|ENXIO|ENOENT|EBADF|EPIPE/i.test(errMsg)
            if (isPhysicalDisconnect) {
              throw pollErr
            }
            // Transient slow-card read timeout on a fragmented FAT32 volume: keep THIS single open handle alive
            // rather than closing and letting UI polling reopen CP210x (which would hard-reset ESP32-S3 mid-clean!).
            continue
          }
          job.latestResult = next
          if (next.settled) {
            const refreshed = await params.uart
              .queryStatus(this.timing.statusQueryTimeoutMs ?? 2_500, controller.signal)
              .catch(() => params.status)
            await this.persistUpdatedStatus(
              params.account,
              params.candidate,
              params.env,
              refreshed,
              params.proof,
              params.plan,
              params.stored,
              null,
            )
            this.recentSdCleanResults.set(jobKey, {
              scope: params.account.scope,
              result: next,
              recordedAtMillis: Date.now(),
            })
            return
          }
        }
        // Timed out without terminal answer: keep pendingSdCleanOp persisted so reconnect/manual check reconciles exact opId.
        job.latestResult = {
          opId: params.opId,
          state: 'unconfirmed',
          removed: job.latestResult.removed,
          failed: job.latestResult.failed,
          freedBytes: job.latestResult.freedBytes,
          reason: 'timeout',
          message: '清理任务耗时较长，暂未确认最终结果，请稍后查看当前存储空间。',
          settled: true,
        }
        this.recentSdCleanResults.set(jobKey, {
          scope: params.account.scope,
          result: job.latestResult,
          recordedAtMillis: Date.now(),
        })
      } catch (err) {
        // USB disconnected or unexpected monitor error: keep pendingSdCleanOp persisted AND cache a settled
        // unconfirmed result so automated UI polling stops cleanly instead of reopening CP210x.
        const isAbortOrAccount =
          controller.signal.aborted ||
          (err instanceof Error && err.name === 'AbortError') ||
          (err instanceof ArkmePluginError && (err.code === 'account-changed' || err.code === 'device-account-changed'))
        if (!isAbortOrAccount) {
          job.latestResult = {
            opId: params.opId,
            state: 'unconfirmed',
            removed: job.latestResult.removed,
            failed: job.latestResult.failed,
            freedBytes: job.latestResult.freedBytes,
            reason: 'disconnected',
            message: '设备连接已中断，暂未确认清理结果，重新连接后可点击「核对清理结果」确认。',
            settled: true,
          }
          this.recentSdCleanResults.set(jobKey, {
            scope: params.account.scope,
            result: job.latestResult,
            recordedAtMillis: Date.now(),
          })
        }
      } finally {
        if (this.activeSdCleanJobs.get(jobKey) === job) {
          this.activeSdCleanJobs.delete(jobKey)
        }
        await params.session.close()
        params.lease.release()
      }
    })()
  }

  async startSdClean(caseId: string, signal?: AbortSignal): Promise<SdCleanResult> {
    if (!VALID_CASE_ID.test(caseId)) throw localCaseFail('充电盒标识无效', 400)
    const account = await this.account()
    const jobKey = `${account.scope}:${caseId}`
    const existingActive = this.activeSdCleanJobs.get(jobKey)
    if (existingActive) {
      return existingActive.latestResult
    }
    this.recentSdCleanResults.delete(jobKey)

    return await this.withVerifiedControlSession(caseId, 'local-case-sd-clean', signal, async ctx => {
      // If a previous op was still persisted on the SAME bootId + localBindRev, query ONLY that original op_id
      // (never auto-resubmit a duplicate SD_CLEAN op!).
      const existingOp = ctx.stored?.pendingSdCleanOp ?? null
      if (existingOp) {
        const sameBoot =
          existingOp.bootId !== null && ctx.status.bootId !== null && existingOp.bootId === ctx.status.bootId
        const sameBind =
          existingOp.localBindRev !== null &&
          ctx.status.bindingRev !== null &&
          existingOp.localBindRev === ctx.status.bindingRev
        if (sameBoot && sameBind) {
          const reconciled = await querySdCleanStatusOnUart(ctx.uart, existingOp.opId, ctx.status.sdUsedBytes, 5_000, ctx.signal)
          if (reconciled.state === 'running') {
            const { session, lease } = ctx.retainForBackground()
            this.attachRunningSdCleanMonitor({
              account: ctx.account,
              caseId,
              candidate: ctx.candidate,
              env: ctx.env,
              uart: ctx.uart,
              status: ctx.status,
              proof: ctx.proof,
              plan: ctx.plan,
              stored: ctx.stored,
              opId: existingOp.opId,
              initialResult: reconciled,
              session,
              lease,
            })
            return reconciled
          }
          const refreshed = await ctx.uart.queryStatus(this.timing.statusQueryTimeoutMs ?? 2_500, ctx.signal).catch(() => ctx.status)
          await this.persistUpdatedStatus(ctx.account, ctx.candidate, ctx.env, refreshed, ctx.proof, ctx.plan, ctx.stored, null)
          return reconciled
        }
        // Device rebooted or binding changed while previous op was pending: honestly report unconfirmed & clear stale op.
        await this.persistUpdatedStatus(ctx.account, ctx.candidate, ctx.env, ctx.status, ctx.proof, ctx.plan, ctx.stored, null)
        return projectSdCleanResult({
          expectedOpId: existingOp.opId,
          payload: { op: existingOp.opId, state: 'idle', removed: 0, failed: 0, freedBytes: 0, reason: null },
          sdUsedBytes: ctx.status.sdUsedBytes,
          bootOrBindingChanged: true,
        })
      }

      const opId = generateSdCleanOpId()
      const pendingOp: StoredPendingSdCleanOp = {
        opId,
        bootId: ctx.status.bootId,
        localBindRev: ctx.status.bindingRev,
        startedAtMillis: Date.now(),
      }
      // Persist op identity BEFORE sending SD_CLEAN so a mid-op disconnect can safely reconcile the exact op_id!
      await this.persistUpdatedStatus(ctx.account, ctx.candidate, ctx.env, ctx.status, ctx.proof, ctx.plan, ctx.stored, pendingOp)

      const result = await startSdCleanOnUart(ctx.uart, opId, ctx.status.sdUsedBytes, 5_000, ctx.signal)
      if (result.settled) {
        const refreshed = await ctx.uart.queryStatus(this.timing.statusQueryTimeoutMs ?? 2_500, ctx.signal).catch(() => ctx.status)
        await this.persistUpdatedStatus(ctx.account, ctx.candidate, ctx.env, refreshed, ctx.proof, ctx.plan, ctx.stored, null)
        return result
      }

      // Keep the SAME open serial session & lease alive while SD_CLEAN runs (zero reopen/reset on macOS!).
      const { session, lease } = ctx.retainForBackground()
      this.attachRunningSdCleanMonitor({
        account: ctx.account,
        caseId,
        candidate: ctx.candidate,
        env: ctx.env,
        uart: ctx.uart,
        status: ctx.status,
        proof: ctx.proof,
        plan: ctx.plan,
        stored: ctx.stored,
        opId,
        initialResult: result,
        session,
        lease,
      })
      return result
    })
  }

  async sdCleanStatus(
    caseId: string,
    requestedOpId?: string,
    signal?: AbortSignal,
    options: { allowReopen?: boolean | undefined } = {},
  ): Promise<SdCleanResult> {
    if (!VALID_CASE_ID.test(caseId)) throw localCaseFail('充电盒标识无效', 400)
    const account = await this.account()
    const jobKey = `${account.scope}:${caseId}`

    const normalizedRequestedOpId = requestedOpId?.trim() || ''

    // 1. Active single-session monitor running in Host: return live status directly without reopening CP210x!
    const active = this.activeSdCleanJobs.get(jobKey)
    if (active) {
      if (!normalizedRequestedOpId || normalizedRequestedOpId === active.opId) {
        return active.latestResult
      }
      return {
        opId: normalizedRequestedOpId,
        state: 'unconfirmed',
        removed: 0,
        failed: 0,
        freedBytes: 0,
        reason: 'op_mismatch',
        message: '当前已有新的清理任务正在进行，该次清理结果暂未确认，可点击「查看当前空间」刷新。',
        settled: true,
      }
    }

    // 2. Just-settled result cached from the same-session monitor: return exact terminal result without reopening!
    const recent = this.recentSdCleanResults.get(jobKey)
    if (
      recent &&
      recent.scope === account.scope &&
      Date.now() - recent.recordedAtMillis <= 60_000 &&
      (!normalizedRequestedOpId || normalizedRequestedOpId === recent.result.opId)
    ) {
      return recent.result
    }

    // Never allow background UI polling (`allowReopen: false`) to open a fresh CP210x handle (which resets ESP32-S3 on macOS!).
    if (options.allowReopen === false) {
      return {
        opId: normalizedRequestedOpId,
        state: 'unconfirmed',
        removed: 0,
        failed: 0,
        freedBytes: 0,
        reason: 'session_closed',
        message: '暂未获取到最新清理进度，可点击「查看当前空间」刷新确认。',
        settled: true,
      }
    }

    // 3. No active in-memory session (e.g. post-crash/disconnect persisted op): open verified session and reconcile exact opId.
    return await this.withVerifiedControlSession(caseId, 'local-case-sd-clean-status', signal, async ctx => {
      const persisted = ctx.stored?.pendingSdCleanOp ?? null
      const opId = persisted?.opId ?? (requestedOpId?.trim() || '')
      if (!opId) {
        return {
          opId: '',
          state: 'idle',
          removed: 0,
          failed: 0,
          freedBytes: 0,
          reason: null,
          message: '当前没有正在进行的清理任务。',
          settled: true,
        }
      }

      if (persisted) {
        const bootChanged =
          persisted.bootId !== null && ctx.status.bootId !== null && persisted.bootId !== ctx.status.bootId
        const bindChanged =
          persisted.localBindRev !== null &&
          ctx.status.bindingRev !== null &&
          persisted.localBindRev !== ctx.status.bindingRev
        if (bootChanged || bindChanged) {
          await this.persistUpdatedStatus(ctx.account, ctx.candidate, ctx.env, ctx.status, ctx.proof, ctx.plan, ctx.stored, null)
          return projectSdCleanResult({
            expectedOpId: opId,
            payload: { op: opId, state: 'idle', removed: 0, failed: 0, freedBytes: 0, reason: null },
            sdUsedBytes: ctx.status.sdUsedBytes,
            bootOrBindingChanged: true,
          })
        }
      }

      const result = await querySdCleanStatusOnUart(ctx.uart, opId, ctx.status.sdUsedBytes, 5_000, ctx.signal)
      if (result.settled) {
        const refreshed = await ctx.uart.queryStatus(this.timing.statusQueryTimeoutMs ?? 2_500, ctx.signal).catch(() => ctx.status)
        await this.persistUpdatedStatus(ctx.account, ctx.candidate, ctx.env, refreshed, ctx.proof, ctx.plan, ctx.stored, null)
        return result
      }

      // Still running after reconnect: keep THIS open handle alive to finish polling without another reopen!
      const { session, lease } = ctx.retainForBackground()
      this.attachRunningSdCleanMonitor({
        account: ctx.account,
        caseId,
        candidate: ctx.candidate,
        env: ctx.env,
        uart: ctx.uart,
        status: ctx.status,
        proof: ctx.proof,
        plan: ctx.plan,
        stored: ctx.stored,
        opId,
        initialResult: result,
        session,
        lease,
      })
      return result
    })
  }

  async exportDiagnostics(caseId: string): Promise<LocalCaseDiagnosticExport> {
    const account = await this.account()
    if (!VALID_CASE_ID.test(caseId)) throw localCaseFail('充电盒标识无效', 400)
    const blocked = this.blockedCases.get(`${account.scope}:${caseId}`)
    let dev: LocalCaseDevice
    if (blocked) {
      dev = blocked.device
    } else {
      const row = await this.load(account, caseId)
      const isActive = this.jobs.has(`${account.scope}:${caseId}`)
      dev = projectCaseDevice(row, { connected: this.ports.has(caseId) || isActive, isJobActiveInMemory: isActive })
    }
    const firmwarePlan = dev.firmwarePlan
      ? (() => {
          const { caseReleaseNotes: _notes, ...rest } = dev.firmwarePlan
          return rest
        })()
      : null
    return {
      exportedAtIso: new Date().toISOString(),
      caseId: dev.id,
      environment: dev.environment,
      connected: dev.connected,
      portLabel: dev.portLabel,
      firmwareVersion: dev.displayVersion ?? dev.firmwareVersion,
      otaState: dev.otaState,
      fwUartFrame: dev.fwUartFrame,
      bootId: dev.bootId,
      power: dev.power,
      wifi: {
        connected: dev.wifi.connected,
        configured: dev.wifi.configured,
      },
      sd: dev.sd,
      syncRunning: dev.syncRunning,
      uploadRunning: dev.uploadRunning,
      uploadPaused: dev.uploadPaused,
      ownershipWiping: dev.ownershipWiping,
      telemetryRedacted: Boolean(dev.telemetryRedacted),
      usbScanPending: Boolean(dev.usbScanPending),
      dockedPendants: dev.dockedPendants.map(p => ({
        shortId: p.shortId,
        usbLive: p.usbLive,
        bay: p.bay,
        firmwareVersion: p.displayVersion ?? p.firmwareVersion,
        recoveryMode: p.recoveryMode,
        readState: p.readState,
        readReason: p.readReason,
        planAction: p.plan?.action ?? null,
      })),
      firmwarePlan,
      upgradeJob: dev.upgradeJob
        ? {
            state: dev.upgradeJob.state,
            stage: dev.upgradeJob.stage,
            progressPct: dev.upgradeJob.progressPct,
            currentStepLabel: dev.upgradeJob.currentStepLabel,
            detail: dev.upgradeJob.detail,
            targetCaseDisplayVersion: dev.upgradeJob.targetCaseDisplayVersion,
            caseDone: dev.upgradeJob.caseDone,
            pendantResults: dev.upgradeJob.pendantResults.map(r => ({
              shortId: r.shortId,
              status: r.status,
              detail: r.detail,
              targetDisplayVersion: r.targetDisplayVersion ?? null,
              errorCode: r.errorCode ?? null,
            })),
            startedAtMillis: dev.upgradeJob.startedAtMillis,
            updatedAtMillis: dev.upgradeJob.updatedAtMillis,
            errorCode: dev.upgradeJob.errorCode,
          }
        : null,
    }
  }

  cancelActive(): void {
    for (const op of this.activeOperations) {
      op.abort()
    }
    this.activeOperations.clear()
    for (const job of this.jobs.values()) {
      job.controller.abort()
    }
    for (const job of this.activeSdCleanJobs.values()) {
      job.controller.abort()
    }
  }

  async close(): Promise<void> {
    this.closed = true
    this.cancelActive()
    await Promise.allSettled([
      ...[...this.jobs.values()].map(job => job.promise),
      ...[...this.activeSdCleanJobs.values()].map(job => job.promise),
    ])
    this.jobs.clear()
    this.activeSdCleanJobs.clear()
    this.recentSdCleanResults.clear()
    this.ports.clear()
    this.blockedCases.clear()
  }
}
