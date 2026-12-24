// PARITY_SPEC: docs/feature-parity/local-case-usb-management.md (跨端对齐必读：充电盒发现/刷新/受限隔离与诊断导出单一 Owner)
import { createHash } from 'node:crypto'
import { mkdir, readdir, readFile, rename, rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { ArkmePluginError } from '../services/service.js'
import type {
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
  recoverInterruptedJob,
  type StoredCase,
  type StoredPendingPendantVerification,
  VALID_CASE_ID,
} from './state.js'
import { CaseUartClient, type CaseProofPayload, type ParsedCaseStatus } from './uart-client.js'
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
  private readonly portLocks = new Map<string, symbol>()
  /** Ephemeral in-memory notices for cross-env / unauthorized cases: NEVER written to disk cache and NEVER include Wi-Fi/SD/pendant telemetry. */
  private readonly blockedCases = new Map<string, { scope: string; portPath: string; device: LocalCaseDevice }>()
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
  ) {}

  hasActiveWork(): boolean {
    return this.jobs.size > 0 || this.portLocks.size > 0
  }

  private acquirePortLock(path: string): symbol {
    if (this.portLocks.has(path)) {
      throw localCaseFail('该充电盒串口正在执行升级或读写任务')
    }
    const token = Symbol(path)
    this.portLocks.set(path, token)
    return token
  }

  private releasePortLock(path: string, token: symbol): void {
    if (this.portLocks.get(path) === token) {
      this.portLocks.delete(path)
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
    }
    this.currentScope = scope
    for (const job of this.jobs.values()) {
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

  private async load(account: Account, caseId: string): Promise<StoredCase> {
    const raw = JSON.parse(await readFile(this.caseFile(account, caseId), 'utf8')) as StoredCase
    if (raw.version !== 1 || raw.device.id !== caseId) {
      throw localCaseFail('本机充电盒状态缓存无效')
    }
    return raw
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
    }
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
        for (const [id, port] of this.ports) {
          if (!listed.some(cur => cur.path === port.path)) this.ports.delete(id)
        }
        for (const [bKey, entry] of this.blockedCases) {
          if (!listed.some(cur => cur.path === entry.portPath)) this.blockedCases.delete(bKey)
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
        let row = JSON.parse(await readFile(filePath, 'utf8')) as StoredCase
        if (row.version !== 1 || !VALID_CASE_ID.test(row.device.id)) continue
        if (blockedIds.has(row.device.id)) continue
        const jobKey = `${account.scope}:${row.device.id}`
        const isActive = this.jobs.has(jobKey)
        if (row.device.upgradeJob?.state === 'running' && !isActive) {
          row = JSON.parse(await readFile(filePath, 'utf8')) as StoredCase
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
    uart: CaseUartClient,
    status: ParsedCaseStatus,
    env: CaseUsbEnvironment,
    expectedCaseId?: string,
    signal?: AbortSignal,
  ): Promise<{ proof: CaseProofPayload; plan: CaseUsbPlanResponse }> {
    assertExpectedCaseId(status.caseId, expectedCaseId)
    assertActiveEnvironment(status, env)
    const proof = await uart.requestCaseProof(env, account.userId, Date.now(), 3000, signal)
    assertExpectedCaseId(proof.device_id, status.caseId)
    if (proof.environment !== env) {
      throw new ArkmePluginError('case-environment-mismatch', '充电盒返回的归属证明环境与当前登录环境不一致，已中止操作', false, 409)
    }
    const plan = await this.service.requestDeviceUsbFirmwarePlan(
      { case_proof: proof, raw_case_json: status.rawJson },
      signal,
    )
    if (plan.environment !== env) {
      throw new ArkmePluginError('case-environment-mismatch', '云端返回的固件计划环境与当前登录环境不一致，已中止操作', false, 409)
    }
    assertExpectedCaseId(plan.case_id, status.caseId)
    return { proof, plan }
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
  ): Promise<LocalCaseDevice> {
    const portToken = this.acquirePortLock(candidate.path)
    let transport: CaseSerialTransport | undefined
    try {
      await this.serial.assertAvailable?.([candidate])
      transport = await this.serial.open(candidate, 115200)
      signal?.throwIfAborted()
      await this.guard(account)
      const uart = new CaseUartClient(transport)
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
            const notice = buildBlockedNoticeDevice(
              identity.deviceId,
              'production',
              env,
              candidate,
              'case-environment-mismatch',
              '当前充电盒运行在生产环境，与当前即我登录环境（测试环境）不一致，已拦截操作以防跨环境误刷',
            )
            this.blockedCases.set(`${account.scope}:${identity.deviceId}`, { scope: account.scope, portPath: candidate.path, device: notice })
            this.bindPortToCase(identity.deviceId, candidate)
            return notice
          }
          this.blockedCases.delete(`${account.scope}:${identity.deviceId}`)
          let existingJob: CaseUpgradeJobSnapshot | null = null
          let pendingVerifications: Record<string, StoredPendingPendantVerification> = {}
          try {
            const stored = await this.load(account, identity.deviceId)
            pendingVerifications = clonePendingVerifications(stored.pendingVerifications)
            existingJob = recoverInterruptedJob(stored.device.upgradeJob, pendingVerifications, false).job
          } catch {
            /* First time seeing this MP case. */
          }
          const row: StoredCase = {
            version: 1,
            device: buildMpIdentitySnapshot(identity, candidate, existingJob),
            ...(Object.keys(pendingVerifications).length > 0 ? { pendingVerifications } : {}),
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
        const notice = buildBlockedNoticeDevice(status.caseId, status.environment, env, candidate, rejectCode, planError!)
        this.blockedCases.set(blockedKey, { scope: account.scope, portPath: candidate.path, device: notice })
        this.bindPortToCase(status.caseId, candidate)
        await rm(join(this.directory, account.scope, this.caseKey(status.caseId)), { recursive: true, force: true }).catch(() => undefined)
        return notice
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
        const normalizedJob = recoverInterruptedJob(existingStored.device.upgradeJob, existingStored.pendingVerifications, false).job
        const preservedRow: StoredCase = {
          version: 1,
          device: {
            ...existingStored.device,
            connected: true,
            upgradeJob: normalizedJob,
            firmwarePlan: existingStored.device.firmwarePlan
              ? { ...existingStored.device.firmwarePlan, errorMessage: planError }
              : null,
            updatedAtMillis: Date.now(),
          },
          ...(existingStored.pendingVerifications && Object.keys(existingStored.pendingVerifications).length > 0
            ? { pendingVerifications: existingStored.pendingVerifications }
            : {}),
        }
        this.bindPortToCase(status.caseId, candidate)
        await this.save(account, preservedRow)
        return projectCaseDevice(preservedRow, { connected: true, isJobActiveInMemory: false })
      }

      this.blockedCases.delete(blockedKey)
      let existingJob: CaseUpgradeJobSnapshot | null = null
      let pendingVerifications: Record<string, StoredPendingPendantVerification> = {}
      try {
        const stored = await this.load(account, status.caseId)
        pendingVerifications = clonePendingVerifications(stored.pendingVerifications)
        existingJob = recoverInterruptedJob(stored.device.upgradeJob, pendingVerifications, false).job
      } catch {
        /* First time seeing this case. */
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
      const row: StoredCase = {
        version: 1,
        device: buildBaseDeviceSnapshot(status, candidate, env, proof.proof_nonce, plan, null, existingJob),
        ...(Object.keys(pendingVerifications).length > 0 ? { pendingVerifications } : {}),
      }
      this.bindPortToCase(row.device.id, candidate)
      await this.save(account, row)
      return projectCaseDevice(row, { connected: true, isJobActiveInMemory: false })
    } finally {
      await transport?.close().catch(() => undefined)
      this.releasePortLock(candidate.path, portToken)
    }
  }

  async discover(signal?: AbortSignal): Promise<{ supported: boolean; cases: LocalCaseDevice[]; discovered: number; unavailableError?: string }> {
    if (!this.supported) return { ...(await this.snapshot()), discovered: 0 }
    if (this.discovering) throw localCaseFail('正在查找设备，请稍候')
    const account = await this.account()
    this.discovering = true
    try {
      const candidates = caseCandidatePorts(await this.serial.list()).slice(0, 8)
      const visible = new Set(candidates.map(p => p.path))
      for (const [id, port] of this.ports) {
        if (!visible.has(port.path) && !this.jobs.has(`${account.scope}:${id}`)) this.ports.delete(id)
      }
      for (const [bKey, entry] of this.blockedCases) {
        if (!visible.has(entry.portPath)) this.blockedCases.delete(bKey)
      }
      let discovered = 0
      let unavailableError: string | undefined
      for (const candidate of candidates) {
        signal?.throwIfAborted()
        await this.guard(account)
        if (this.portLocks.has(candidate.path)) {
          discovered++
          continue
        }
        try {
          await this.probeSinglePort(account, candidate, signal)
          discovered++
        } catch (err) {
          signal?.throwIfAborted()
          if (err instanceof CasePortUnavailableError) {
            unavailableError ??= err.message
          }
        }
      }
      const snap = await this.snapshot()
      return { ...snap, discovered, ...(unavailableError ? { unavailableError } : {}) }
    } finally {
      this.discovering = false
    }
  }

  async refresh(caseId: string, signal?: AbortSignal): Promise<{ supported: boolean; cases: LocalCaseDevice[] }> {
    const account = await this.account()
    if (!VALID_CASE_ID.test(caseId)) throw localCaseFail('充电盒标识无效', 400)
    if (this.jobs.has(`${account.scope}:${caseId}`)) return this.snapshot()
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
      const redetected = await this.discover(signal)
      if (!this.ports.has(caseId)) {
        throw localCaseFail(redetected.unavailableError ?? '未检测到该充电盒，请确认 USB 数据线已连接后重试')
      }
      return { supported: redetected.supported, cases: redetected.cases }
    }
    await this.probeSinglePort(account, candidate, signal, caseId)
    return this.snapshot()
  }

  async startUpgrade(caseId: string): Promise<{ supported: boolean; cases: LocalCaseDevice[] }> {
    if (!VALID_CASE_ID.test(caseId)) throw localCaseFail('充电盒标识无效', 400)
    const account = await this.account()
    const jobKey = `${account.scope}:${caseId}`
    if (this.jobs.has(jobKey)) return this.snapshot()
    if (this.blockedCases.has(jobKey)) {
      throw localCaseFail('该充电盒当前环境或归属未通过校验，请核对环境与账号后点击「刷新状态」')
    }
    const candidate = this.ports.get(caseId)
    if (!this.supported || !candidate) {
      throw localCaseFail('请先通过 USB 连接充电盒并点击「查找设备」')
    }

    const portToken = this.acquirePortLock(candidate.path)
    const controller = new AbortController()
    const jobEntry: ActiveUpgradeJob = { scope: account.scope, controller, promise: Promise.resolve() }
    this.jobs.set(jobKey, jobEntry)

    const releaseOwnership = () => {
      if (this.jobs.get(jobKey) === jobEntry) this.jobs.delete(jobKey)
      this.releasePortLock(candidate.path, portToken)
    }

    let row: StoredCase
    try {
      row = await this.load(account, caseId)
      if (row.device.ownershipWiping) {
        throw localCaseFail('充电盒正在清除归属数据，暂不可执行升级')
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
      guardAccount: () => this.guard(account),
      updateJob,
    })
      .finally(() => saveChain.catch(() => undefined))
      .finally(releaseOwnership)

    return this.snapshot()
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
    for (const job of this.jobs.values()) {
      job.controller.abort()
    }
  }

  async close(): Promise<void> {
    this.closed = true
    this.cancelActive()
    await Promise.allSettled([...this.jobs.values()].map(job => job.promise))
    this.jobs.clear()
    this.ports.clear()
    this.portLocks.clear()
    this.blockedCases.clear()
  }
}
