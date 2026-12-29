// PARITY_SPEC: docs/feature-parity/local-case-usb-management.md (跨端对齐必读：两阶段 USB 固件升级、Stage 2 Mux 切仓前检与安全回滚保护)
import { setTimeout as delay } from 'node:timers/promises'
import { ArkmePluginError } from '../services/service.js'
import type {
  CaseUpgradeConfirmConstraints,
  CaseUpgradeJobSnapshot,
  CaseUpgradePendantResult,
  CaseUsbEnvironment,
  CaseUsbPlanResponse,
  CaseUsbTargetPlan,
} from './contract.js'
import { Esp32S3RomClient } from './esp32s3-rom.js'
import {
  buildEspOtaDataSector,
  ESP_OTA_DATA_SECTOR_SIZE,
  ESP_OTA_DATA_SIZE,
  ESP_OTA_IMG_NEW,
  ESP_PARTITION_TABLE_OFFSET,
  ESP_PARTITION_TABLE_SIZE,
  parseEsp32S3AppImage,
  parseEspAppDesc,
  parseEspPartitionTable,
  requiredSpiFlashSizeBytes,
  selectInactiveOtaSlot,
  verifyMcubootPendantImage,
} from './flash-plan.js'
import type { CaseSerialPortInfo, CaseSerialProvider } from './serial.js'
import { SingleCaseSerialSession, requestVerifiedCasePlanOnUart } from './session.js'
import {
  assertActiveEnvironment,
  assertBindingRevUnchanged,
  assertExpectedCaseId,
  buildBaseDeviceSnapshot,
  buildMpIdentitySnapshot,
  classifyPendantFailure,
  computeLocalPendantRef,
  finalizeNonTerminalPendantResults,
  findUnaccountedDockedPendants,
  formatPlanError,
  isAuthOrEnvRejection,
  isLiveScanComplete,
  matchPendantPlansByRef,
  md5Hex,
  PRE_ACTIVATION_CERTAIN_CODES,
  sanitizePublicVersion,
  shortDeviceSuffix,
  type StoredCase,
  type StoredPendingCaseVerification,
  VALID_CASE_ID,
} from './state.js'
import {
  CaseCommitOutcomeUnknownError,
  CaseSelfCommitOutcomeUnknownError,
  type CaseProofPayload,
  type ParsedCaseStatus,
  type ParsedDeviceIdentity,
} from './uart-client.js'

export interface UpgradeRunnerServicePort {
  deviceEnvironment(): CaseUsbEnvironment
  requestDeviceUsbFirmwarePlan(body: Record<string, unknown>, signal?: AbortSignal): Promise<CaseUsbPlanResponse>
  downloadDeviceFirmwareBinary(downloadToken: string, expectedSize: number, expectedSha256: string, signal?: AbortSignal): Promise<Buffer>
}

export interface LocalCaseTimingOptions {
  rebootInitialWaitMs?: number
  rebootPollIntervalMs?: number
  rebootConfirmTimeoutMs?: number
  legacyConfirmUptimeMs?: number
  powerSettleStepMs?: number
  statusSettleBudgetMs?: number
  stage2RosterWaitMs?: number
  preFlashScanWaitMs?: number
  preFlashPollIntervalMs?: number
  quiesceTimeoutMs?: number
  quiescePollIntervalMs?: number
  statusQueryTimeoutMs?: number
  romSyncAttempts?: number
  romBaudRate?: number
  safetyLockCooldownMs?: number
  sdCleanPollIntervalMs?: number
  wifiVerifyMaxPolls?: number
}

export interface UpgradeRunnerContext {
  userId: number
  env: CaseUsbEnvironment
  expectedCaseId: string
  candidate: CaseSerialPortInfo
  row: StoredCase
  serial: CaseSerialProvider
  service: UpgradeRunnerServicePort
  timing: LocalCaseTimingOptions
  signal: AbortSignal
  confirmedTargets?: CaseUpgradeConfirmConstraints | undefined
  guardAccount: () => Promise<void>
  updateJob: (patch: Partial<CaseUpgradeJobSnapshot>) => Promise<void>
  persistSafetyState?: () => Promise<void>
  onEnterCommitDangerWindow?: (reason: 'case_commit_pending' | 'pendant_commit_pending' | 'rom_otadata_pending') => void
  onClearCommitDangerWindow?: () => void
  onLiveStatusUpdated?: (status: ParsedCaseStatus | null) => void
  onAuthOrEnvRejected?: (code: string, message: string, deviceEnv: CaseUsbEnvironment | null) => Promise<void> | void
}

async function readLiveStatusAndPlanOnSession(
  ctx: UpgradeRunnerContext,
  session: SingleCaseSerialSession,
): Promise<
  | { mpLocked: true; identity: ParsedDeviceIdentity }
  | { mpLocked: false; status: ParsedCaseStatus; proof: CaseProofPayload; plan: CaseUsbPlanResponse }
> {
  const { uart } = await session.openIfNeeded()
  let status: ParsedCaseStatus
  try {
    status = await uart.queryStatusSettled(
      ctx.timing.statusQueryTimeoutMs ?? 3000,
      ctx.signal,
      ctx.timing.powerSettleStepMs ?? 600,
      {
        expectedEnv: ctx.env,
        settleBudgetMs: ctx.timing.statusSettleBudgetMs,
      },
    )
  } catch (statusErr) {
    ctx.signal.throwIfAborted()
    const identity = await uart.queryDeviceIdentity(Math.min(ctx.timing.statusQueryTimeoutMs ?? 2000, 2000), ctx.signal)
    if (identity && identity.deviceType === 'case' && identity.deviceId && VALID_CASE_ID.test(identity.deviceId) && identity.isMassProduction) {
      assertExpectedCaseId(identity.deviceId, ctx.expectedCaseId)
      return { mpLocked: true, identity }
    }
    throw statusErr
  }
  const { proof, plan } = await requestVerifiedCasePlanOnUart({
    service: ctx.service,
    uart,
    status,
    env: ctx.env,
    userId: ctx.userId,
    expectedCaseId: ctx.expectedCaseId,
    signal: ctx.signal,
  })
  return { mpLocked: false, status, proof, plan }
}

async function waitForCaseRebootAndConfirm(
  ctx: UpgradeRunnerContext,
  session: SingleCaseSerialSession,
  oldBootId: string | null,
  oldElfSha: string | null,
  expectedElfSha: string,
): Promise<ParsedCaseStatus> {
  const initialWait = ctx.timing.rebootInitialWaitMs ?? 2500
  const pollInterval = ctx.timing.rebootPollIntervalMs ?? 2000
  const confirmTimeout = ctx.timing.rebootConfirmTimeoutMs ?? 110_000
  const legacyConfirmUptimeMs = ctx.timing.legacyConfirmUptimeMs ?? 35_000

  await ctx.updateJob({
    stage: 'rebooting_case',
    doNotUnplug: true,
    progressPct: 48,
    currentStepLabel: '等待充电盒重启',
    detail: '充电盒正在重启到新固件，请保持 USB 连接不要拔线…',
  })
  if (initialWait > 0) {
    await delay(initialWait, undefined, { signal: ctx.signal })
  }
  await session.flushAfterReboot()

  const deadline = Date.now() + confirmTimeout
  let sawNewImage = false
  while (Date.now() < deadline) {
    ctx.signal.throwIfAborted()
    await ctx.guardAccount()
    try {
      const { uart } = await session.openIfNeeded()
      const status = await uart.queryStatus(3000, ctx.signal)
      assertExpectedCaseId(status.caseId, ctx.expectedCaseId)
      assertActiveEnvironment(status, ctx.env)

      const stillPreReboot = oldBootId !== null && status.bootId !== null && status.bootId === oldBootId
      const bootIdChanged = oldBootId !== null && status.bootId !== null && status.bootId !== oldBootId
      const runningNew =
        status.firmwareElfSha256 !== null &&
        status.firmwareElfSha256.toLowerCase() === expectedElfSha.toLowerCase()

      // Never treat the pre-reboot session (during fw_launch_reboot()'s ~2-3s reply-drain delay)
      // as having rebooted or confirmed the new slot!
      if (!stillPreReboot) {
        if (
          !runningNew &&
          (bootIdChanged || sawNewImage) &&
          status.firmwareElfSha256 !== null &&
          ((oldElfSha && status.firmwareElfSha256.toLowerCase() === oldElfSha.toLowerCase()) || status.otaState === 'valid')
        ) {
          ctx.row.pendingCaseVerification = null
          await ctx.persistSafetyState?.().catch(() => undefined)
          ctx.onClearCommitDangerWindow?.()
          throw new Error('新固件启动自检未通过，充电盒已自动安全回滚至原固件，绑定与数据均保持完好')
        }

        if (runningNew) {
          sawNewImage = true
          // 1.3.7+ explicitly reports ota_state ("pending_verify" -> "valid"; fail-closed on "unknown").
          // Pre-1.3.7 official releases (e.g. 1.3.6) omit ota_state from STATUS and still cancel rollback
          // after OTA_CONFIRM_UPTIME_US (30s); hold the same handle until uptime_ms >= 35s with matching ELF SHA.
          const legacyConfirmed =
            !status.otaStateReported &&
            !status.fwUartFrame &&
            (bootIdChanged || oldBootId === null) &&
            status.uptimeMs !== null &&
            status.uptimeMs >= legacyConfirmUptimeMs
          if (status.otaState === 'valid' || legacyConfirmed) {
            ctx.row.pendingCaseVerification = null
            await ctx.persistSafetyState?.().catch(() => undefined)
            ctx.onClearCommitDangerWindow?.()
            const safeVer = sanitizePublicVersion(status.firmware)
            await ctx.updateJob({
              caseDone: true,
              progressPct: 58,
              currentStepLabel: '充电盒固件已确认生效',
              detail: `充电盒已运行 ${safeVer ?? '新固件'} 并完成启动确认。`,
            })
            return status
          }
          await ctx.updateJob({
            stage: 'waiting_case_confirm',
            doNotUnplug: true,
            progressPct: 52,
            currentStepLabel: '等待充电盒完成启动确认',
            detail: '新固件已启动，正在等待约 30 秒稳定性确认（确认完成前请勿拔线或断电）…',
          })
        }
      }
    } catch (err) {
      if (ctx.signal.aborted) throw err
      if (
        (err instanceof Error && err.message.includes('自动安全回滚')) ||
        (err instanceof ArkmePluginError && ['local-case-unavailable', 'case-environment-mismatch', 'case-environment-unknown'].includes(err.code))
      ) {
        throw err
      }
      // Re-open ONLY if the existing transport actually broke/closed; never reopen on healthy STATUS timeout.
      if (err instanceof Error && /已关闭|closed|disconnected/i.test(err.message)) {
        await session.close()
      }
    }
    if (pollInterval > 0) {
      await delay(pollInterval, undefined, { signal: ctx.signal })
    }
  }

  throw new CaseSelfCommitOutcomeUnknownError(
    sawNewImage
      ? '充电盒已启动新固件，但超过预期时间尚未完成稳定性确认。请保持供电不要拔线，稍后点击「刷新状态」核对。'
      : '充电盒新固件已提交但尚未确认重启上线。请保持供电不要拔线，等待约 30 秒后点击「刷新状态」核对。',
  )
}

async function waitForCaseValidState(
  ctx: UpgradeRunnerContext,
  session: SingleCaseSerialSession,
  expectedElfSha: string | null,
): Promise<ParsedCaseStatus> {
  const pollInterval = ctx.timing.rebootPollIntervalMs ?? 2000
  const confirmTimeout = ctx.timing.rebootConfirmTimeoutMs ?? 110_000
  const deadline = Date.now() + confirmTimeout
  await ctx.updateJob({
    stage: 'waiting_case_confirm',
    doNotUnplug: true,
    progressPct: 52,
    currentStepLabel: '等待充电盒完成启动确认',
    detail: '充电盒新固件正在进行稳定性确认，请保持供电与 USB 连接…',
  })
  while (Date.now() < deadline) {
    ctx.signal.throwIfAborted()
    await ctx.guardAccount()
    try {
      const { uart } = await session.openIfNeeded()
      const status = await uart.queryStatus(3000, ctx.signal)
      assertExpectedCaseId(status.caseId, ctx.expectedCaseId)
      assertActiveEnvironment(status, ctx.env)
      if (
        expectedElfSha &&
        status.firmwareElfSha256 &&
        status.firmwareElfSha256.toLowerCase() !== expectedElfSha.toLowerCase()
      ) {
        throw new Error('新固件启动自检未通过，充电盒已自动安全回滚至原固件，请刷新状态后重新升级')
      }
      if (status.otaState === 'valid') {
        if (expectedElfSha && !status.firmwareElfSha256) {
          throw new Error('充电盒状态缺少固件指纹，无法确认当前运行版本')
        }
        return status
      }
    } catch (err) {
      if (ctx.signal.aborted) throw err
      if (
        (err instanceof Error && (err.message.includes('自动安全回滚') || err.message.includes('缺少固件指纹'))) ||
        (err instanceof ArkmePluginError && ['local-case-unavailable', 'case-environment-mismatch', 'case-environment-unknown'].includes(err.code))
      ) {
        throw err
      }
      if (err instanceof Error && /已关闭|closed|disconnected/i.test(err.message)) {
        await session.close()
      }
    }
    if (pollInterval > 0) {
      await delay(pollInterval, undefined, { signal: ctx.signal })
    }
  }
  throw new Error('等待充电盒完成启动确认超时，请稍后点击「刷新状态」重试')
}

async function waitForStage2ReadyPlan(
  ctx: UpgradeRunnerContext,
  session: SingleCaseSerialSession,
  preUpgradeFreshByRef: ReadonlyMap<string, { shortId: string }>,
  caseJustUpgraded: boolean,
): Promise<{
  status: ParsedCaseStatus
  proof: CaseProofPayload | null
  plan: CaseUsbPlanResponse | null
  scanIncomplete: boolean
}> {
  const rosterWaitMs = ctx.timing.stage2RosterWaitMs ?? 12_000
  const pollInterval = Math.min(ctx.timing.rebootPollIntervalMs ?? 1000, 1000)
  const legacyConfirmUptimeMs = ctx.timing.legacyConfirmUptimeMs ?? 35_000
  const deadline = Date.now() + rosterWaitMs
  let stableCompleteCount = 0
  let lastFreshKey = ''
  let lastStatus: ParsedCaseStatus | null = null

  while (true) {
    ctx.signal.throwIfAborted()
    await ctx.guardAccount()
    try {
      const { uart } = await session.openIfNeeded()
      const status = await uart.queryStatus(3000, ctx.signal)
      assertExpectedCaseId(status.caseId, ctx.expectedCaseId)
      assertActiveEnvironment(status, ctx.env)
      lastStatus = status

      // 1.3.7+ explicitly reports ota_state and must reach "valid".
      // Pre-1.3.7 released firmware (e.g. 1.3.6) omits ota_state & fw_uart_frame: once confirmed
      // past OTA_CONFIRM_UPTIME_US (or not freshly upgraded), still fetch the fresh usb-plan so
      // case-only completion converges to "completed" and any docked pendants get server-side guidance.
      const caseConfirmed =
        status.otaState === 'valid' ||
        (!status.otaStateReported &&
          !status.fwUartFrame &&
          (!caseJustUpgraded || (status.uptimeMs !== null && status.uptimeMs >= legacyConfirmUptimeMs)))
      const scanComplete = isLiveScanComplete(status)
      const freshRefs = status.recorders
        .filter(r => r.fresh)
        .map(r => computeLocalPendantRef(ctx.expectedCaseId, r.serial))
        .sort()
      const freshSet = new Set(freshRefs)
      const allPrevPresent = [...preUpgradeFreshByRef.keys()].every(ref => freshSet.has(ref))

      if (caseConfirmed && scanComplete) {
        const key = freshRefs.join(',')
        if (key === lastFreshKey) {
          stableCompleteCount++
        } else {
          lastFreshKey = key
          stableCompleteCount = 1
        }
        if (preUpgradeFreshByRef.size === 0 || allPrevPresent || stableCompleteCount >= 2 || Date.now() >= deadline) {
          const { proof, plan } = await requestVerifiedCasePlanOnUart({
            service: ctx.service,
            uart,
            status,
            env: ctx.env,
            userId: ctx.userId,
            expectedCaseId: ctx.expectedCaseId,
            signal: ctx.signal,
          })
          return { status, proof, plan, scanIncomplete: false }
        }
      } else if (Date.now() >= deadline) {
        if (!caseConfirmed) {
          throw new Error('充电盒尚未处于已确认就绪状态，暂无法进入吊坠升级阶段')
        }
        return { status, proof: null, plan: null, scanIncomplete: true }
      }
    } catch (err) {
      if (ctx.signal.aborted) throw err
      if (isAuthOrEnvRejection(err) || (err instanceof ArkmePluginError && err.code === 'local-case-unavailable')) {
        throw err
      }
      if (err instanceof Error && /已关闭|closed|disconnected/i.test(err.message)) {
        await session.close()
      }
      if (Date.now() >= deadline) {
        if (lastStatus && !isLiveScanComplete(lastStatus)) {
          throw new Error('等待充电盒完成在仓吊坠扫描超时，请点击「刷新状态」核对后重试')
        }
        throw err
      }
    }

    await ctx.updateJob({
      stage: 'planning_pendants',
      detail: '充电盒正在重新扫描在仓吊坠，请稍候…',
    }).catch(() => undefined)
    if (pollInterval > 0) {
      await delay(pollInterval, undefined, { signal: ctx.signal })
    }
  }
}

async function executeCaseRuntimeUartUpgrade(
  ctx: UpgradeRunnerContext,
  session: SingleCaseSerialSession,
  initialStatus: ParsedCaseStatus,
  casePlan: CaseUsbTargetPlan,
): Promise<void> {
  if (!casePlan.download_token || !casePlan.size || !casePlan.sha256 || !casePlan.image_hash) {
    throw new Error('云端返回的充电盒固件元数据不完整')
  }
  const targetVer = sanitizePublicVersion(casePlan.target_display_version ?? casePlan.target_version)
  await ctx.updateJob({
    stage: 'downloading_case',
    doNotUnplug: false,
    progressPct: 10,
    targetCaseDisplayVersion: targetVer,
    currentStepLabel: '下载充电盒固件',
    detail: `正在下载并校验充电盒 ${targetVer ?? '最新正式版'} 固件…`,
  })

  const binary = await ctx.service.downloadDeviceFirmwareBinary(
    casePlan.download_token,
    casePlan.size,
    casePlan.sha256,
    ctx.signal,
  )
  const appDesc = parseEsp32S3AppImage(binary)
  if (appDesc.appElfSha256.toLowerCase() !== casePlan.image_hash.toLowerCase()) {
    throw new Error('下载的充电盒固件完整性校验未通过')
  }

  await ctx.updateJob({
    stage: 'flashing_case',
    doNotUnplug: true,
    progressPct: 15,
    currentStepLabel: '写入充电盒固件',
    detail: '正在核验设备身份并准备写入充电盒固件，升级中请勿拔出 USB…',
  })

  // Runtime FW_BLE_* upgrades rely on JW_Station's built-in upgrade ownership & sync/upload preemption
  // (fw_upgrade_busy() / fw_preempt_after_submit()) rather than toggling global SYNCAUTO/UPLOADPAUSE
  // switches, so a desktop process crash can never leave background sync/upload disabled.
  const authorizedBindingRev = initialStatus.bindingRev
  const { uart } = await session.openIfNeeded()
  const liveStatus = await uart.queryStatus(3000, ctx.signal)
  assertExpectedCaseId(liveStatus.caseId, ctx.expectedCaseId)
  assertActiveEnvironment(liveStatus, ctx.env)
  assertBindingRevUnchanged(liveStatus.bindingRev, authorizedBindingRev)
  if (liveStatus.ownershipWiping) {
    throw new Error('充电盒正在清除归属数据，已停止升级')
  }
  if (liveStatus.otaBusy) {
    throw new Error('充电盒正在通过手机 App 或 Wi-Fi 执行固件升级，请等待当前升级完成后再试')
  }

  let lastPct = 15
  let caseCommitDispatched = false
  const pendingCaseCheckpoint: StoredPendingCaseVerification = {
    expectedImageHash: casePlan.image_hash,
    expectedDisplayVersion: targetVer,
    prevBootId: liveStatus.bootId,
    prevImageHash: liveStatus.firmwareElfSha256,
    mode: 'uart_commit',
    recordedAtMillis: Date.now(),
    jobStartedAtMillis: ctx.row.device.upgradeJob?.startedAtMillis,
  }
  try {
    await uart.streamFirmwareViaUartFrame({
      target: 'case',
      environment: ctx.env,
      bindingRev: authorizedBindingRev,
      binary,
      sha256: casePlan.sha256,
      signal: ctx.signal,
      onBeforeCommit: async () => {
        ctx.row.pendingCaseVerification = pendingCaseCheckpoint
        await ctx.persistSafetyState?.()
        ctx.onLiveStatusUpdated?.(null)
        await ctx.updateJob({
          stage: 'rebooting_case',
          doNotUnplug: true,
          progressPct: 46,
          currentStepLabel: '提交并重启充电盒固件',
          detail: '固件已写入充电盒，正在提交切换并重启，请保持供电不要拔线…',
        })
        ctx.onEnterCommitDangerWindow?.('case_commit_pending')
        caseCommitDispatched = true
      },
      onProgress: (sent, total) => {
        const pct = 15 + Math.floor(30 * (total ? sent / total : 1))
        if (pct > lastPct) {
          lastPct = pct
          void ctx
            .updateJob({
              progressPct: pct,
              detail: `正在写入充电盒固件 (${Math.round((sent * 100) / total)}%)，请勿拔出 USB…`,
            })
            .catch(() => undefined)
        }
      },
    })
  } catch (err) {
    if (!caseCommitDispatched) {
      ctx.row.pendingCaseVerification = null
      await ctx.persistSafetyState?.().catch(() => undefined)
      ctx.onClearCommitDangerWindow?.()
    } else if (err instanceof Error && err.message.startsWith('固件提交失败')) {
      // Explicit FW_BLE_ERR proves the case rejected activation before rebooting.
      ctx.row.pendingCaseVerification = null
      await ctx.persistSafetyState?.().catch(() => undefined)
      ctx.onClearCommitDangerWindow?.()
    }
    throw err
  }

  await waitForCaseRebootAndConfirm(
    ctx,
    session,
    liveStatus.bootId,
    liveStatus.firmwareElfSha256,
    casePlan.image_hash,
  )
}

async function executeCaseRomInactiveSlotUpgrade(
  ctx: UpgradeRunnerContext,
  session: SingleCaseSerialSession,
  initialStatus: ParsedCaseStatus,
): Promise<void> {
  if (!initialStatus.firmwareElfSha256) {
    throw new Error('当前充电盒状态缺少运行固件指纹，无法安全核对固件版本')
  }

  await ctx.updateJob({
    stage: 'probing_rom',
    doNotUnplug: true,
    progressPct: 8,
    currentStepLabel: '安全核验硬件与空闲分区',
    detail: '正在暂停后台任务并执行只读硬件校验（保留全部绑定与 Wi-Fi 配置），请勿拔出 USB…',
  })

  const { transport, uart } = await session.openIfNeeded()
  const rom = new Esp32S3RomClient(transport)
  let maintenanceFlags: { restoreSyncAuto: boolean; restoreUploadResume: boolean } | null = null
  let enteredRomSequence = false
  let romResetRequired = false
  let baudElevated = false
  let liveStatus = initialStatus
  let targetImageHash = ''
  const authorizedBindingRev = initialStatus.bindingRev

  try {
    const preQuiesce = await uart.queryStatus(3000, ctx.signal)
    assertExpectedCaseId(preQuiesce.caseId, ctx.expectedCaseId)
    assertActiveEnvironment(preQuiesce, ctx.env)
    assertBindingRevUnchanged(preQuiesce.bindingRev, authorizedBindingRev)
    if (preQuiesce.ownershipWiping) {
      throw new Error('充电盒正在清除归属数据，已停止升级')
    }
    if (preQuiesce.otaBusy) {
      throw new Error('充电盒正在通过手机 App 或 Wi-Fi 执行固件升级，请等待当前升级完成后再试')
    }

    const quiesced = await uart.quiesceForMaintenance(
      preQuiesce,
      ctx.signal,
      ctx.timing.quiesceTimeoutMs ?? 8000,
      ctx.timing.quiescePollIntervalMs ?? 400,
    )
    maintenanceFlags = {
      restoreSyncAuto: quiesced.restoreSyncAuto,
      restoreUploadResume: quiesced.restoreUploadResume,
    }
    liveStatus = quiesced.confirmedStatus
    assertExpectedCaseId(liveStatus.caseId, ctx.expectedCaseId)
    assertActiveEnvironment(liveStatus, ctx.env)
    assertBindingRevUnchanged(liveStatus.bindingRev, authorizedBindingRev)
    if (liveStatus.otaBusy) {
      throw new Error('充电盒正在通过手机 App 或 Wi-Fi 执行固件升级，请等待当前升级完成后再试')
    }
    if (!liveStatus.firmwareElfSha256) {
      throw new Error('充电盒实时状态缺少固件指纹')
    }

    const freshProof = await uart.requestCaseProof(ctx.env, ctx.userId, Date.now(), 3000, ctx.signal)
    assertExpectedCaseId(freshProof.device_id, ctx.expectedCaseId)
    if (freshProof.environment !== ctx.env) {
      throw new ArkmePluginError('case-environment-mismatch', '充电盒返回的归属证明环境与当前登录环境不一致', false, 409)
    }

    // Enter ROM bootloader on the SAME open handle; once reset lines are touched,
    // runtime maintenance restoration is invalid and hardReset owns recovery.
    await rom.enterBootloaderAndSync(ctx.signal, ctx.timing.romSyncAttempts ?? 6, () => {
      enteredRomSequence = true
      romResetRequired = true
      maintenanceFlags = null
    })

    const secInfo = await rom.getSecurityInfo(ctx.signal)
    if (secInfo.secureBoot || secInfo.flashEncrypted || secInfo.secureDownloadMode) {
      throw new Error('检测到硬件安全锁定或加密配置，已拒绝低层刷写，请改用手机 App 完成更新')
    }
    await rom.spiAttach(ctx.signal)

    const partTableBuf = await rom.readFlash(ESP_PARTITION_TABLE_OFFSET, ESP_PARTITION_TABLE_SIZE, ctx.signal)
    const partTable = parseEspPartitionTable(partTableBuf)
    await rom.spiSetParams(requiredSpiFlashSizeBytes(partTable.maxEndOffset), ctx.signal)

    const otaDataBuf = await rom.readFlash(partTable.otadata.offset, ESP_OTA_DATA_SIZE, ctx.signal)
    const slotPlan = selectInactiveOtaSlot(partTable, otaDataBuf)

    const activeHeader = await rom.readFlash(slotPlan.activePartition.offset, 512, ctx.signal)
    const activeAppDesc = parseEspAppDesc(activeHeader.subarray(32, 288))
    if (activeAppDesc.appElfSha256.toLowerCase() !== liveStatus.firmwareElfSha256.toLowerCase()) {
      throw new Error('只读核验发现运行固件指纹不一致，已中止升级以防跨设备误刷')
    }

    const nvsMd5Before = await rom.spiFlashMd5(partTable.nvs.offset, partTable.nvs.size, ctx.signal)

    const romPlan = await ctx.service.requestDeviceUsbFirmwarePlan(
      {
        case_proof: freshProof,
        raw_case_json: liveStatus.rawJson,
        rom_probe: {
          chip: secInfo.chip,
          secure_boot: secInfo.secureBoot,
          flash_encrypted: secInfo.flashEncrypted,
          partition_table_offset: ESP_PARTITION_TABLE_OFFSET,
          active_slot: slotPlan.activeSlot,
          project_name: activeAppDesc.projectName,
          active_elf_sha256: activeAppDesc.appElfSha256,
        },
      },
      ctx.signal,
    )
    if (romPlan.environment !== ctx.env) {
      throw new ArkmePluginError('case-environment-mismatch', '云端返回的固件计划环境与当前登录环境不一致，已中止写入', false, 409)
    }
    assertExpectedCaseId(romPlan.case_id, ctx.expectedCaseId)

    const target = romPlan.case
    if (target.action !== 'upgrade_rom_inactive_slot' || !target.download_token || !target.size || !target.sha256 || !target.image_hash) {
      throw new Error('云端未授权当前设备的有线升级计划，已安全中止并恢复原固件运行')
    }
    targetImageHash = target.image_hash

    const targetVer = sanitizePublicVersion(target.target_display_version ?? target.target_version)
    if (ctx.confirmedTargets) {
      const confirmedCaseVer = sanitizePublicVersion(ctx.confirmedTargets.caseTargetVersion)
      if (confirmedCaseVer !== null && (!targetVer || targetVer !== confirmedCaseVer)) {
        throw new ArkmePluginError(
          'CONFIRMATION_STALE',
          '检测到充电盒目标固件版本与确认清单不一致，已安全中止并恢复原固件，请刷新后重新确认升级',
          false,
          409,
        )
      }
    }
    await ctx.updateJob({
      stage: 'downloading_case',
      doNotUnplug: true,
      progressPct: 16,
      targetCaseDisplayVersion: targetVer,
      currentStepLabel: '下载官方正式版固件',
      detail: `正在下载并校验充电盒 ${targetVer ?? '最新正式版'} 官方固件…`,
    })

    const binary = await ctx.service.downloadDeviceFirmwareBinary(target.download_token, target.size, target.sha256, ctx.signal)
    const targetDesc = parseEsp32S3AppImage(binary)
    if (targetDesc.appElfSha256.toLowerCase() !== target.image_hash.toLowerCase()) {
      throw new Error('下载的固件完整性校验未通过，已中止写入')
    }
    if (targetDesc.projectName !== activeAppDesc.projectName) {
      throw new Error('下载固件的硬件适配标识与当前设备不匹配，已中止写入')
    }
    if (binary.length > slotPlan.targetPartition.size) {
      throw new Error('下载的固件体积超出设备可用更新空间，已中止写入')
    }

    const romBaud = ctx.timing.romBaudRate ?? 460800
    if (romBaud !== 115200) {
      try {
        await rom.changeBaudRate(romBaud, ctx.signal)
        baudElevated = true
      } catch {
        // Stay at 115200 if bridge rejects higher baud.
      }
    }

    await ctx.updateJob({
      stage: 'flashing_case',
      doNotUnplug: true,
      progressPct: 20,
      currentStepLabel: '写入充电盒固件',
      detail: '正在写入新固件（原固件与绑定数据保持完好），请勿拔出 USB…',
    })

    let lastPct = 20
    await rom.flashRegion(slotPlan.targetPartition.offset, binary, {
      signal: ctx.signal,
      onProgress: (written, total) => {
        const pct = 20 + Math.floor(24 * (total ? written / total : 1))
        if (pct > lastPct) {
          lastPct = pct
          void ctx
            .updateJob({
              progressPct: pct,
              detail: `正在写入充电盒固件 (${Math.round((written * 100) / total)}%)，请勿拔出 USB…`,
            })
            .catch(() => undefined)
        }
      },
    })

    const writtenSlotMd5 = await rom.spiFlashMd5(slotPlan.targetPartition.offset, binary.length, ctx.signal)
    if (writtenSlotMd5 !== md5Hex(binary)) {
      throw new Error('固件写入后校验不一致，未切换版本，原固件保持完好')
    }

    const otaSector = buildEspOtaDataSector(slotPlan.nextSeq, ESP_OTA_IMG_NEW)
    ctx.row.pendingCaseVerification = {
      expectedImageHash: targetImageHash,
      expectedDisplayVersion: targetVer,
      prevBootId: liveStatus.bootId,
      prevImageHash: liveStatus.firmwareElfSha256,
      mode: 'rom_otadata',
      recordedAtMillis: Date.now(),
      jobStartedAtMillis: ctx.row.device.upgradeJob?.startedAtMillis,
    }
    await ctx.persistSafetyState?.()
    ctx.onLiveStatusUpdated?.(null)
    ctx.onEnterCommitDangerWindow?.('rom_otadata_pending')
    let otaDataWriteStarted = false
    try {
      otaDataWriteStarted = true
      await rom.flashRegion(slotPlan.targetOtaDataOffset, otaSector, { signal: ctx.signal })
      const writtenOtaMd5 = await rom.spiFlashMd5(slotPlan.targetOtaDataOffset, ESP_OTA_DATA_SECTOR_SIZE, ctx.signal)
      if (writtenOtaMd5 !== md5Hex(otaSector)) {
        throw new Error('系统启动配置写入校验失败')
      }
    } catch (otaErr) {
      if (!otaDataWriteStarted) {
        ctx.row.pendingCaseVerification = null
        await ctx.persistSafetyState?.().catch(() => undefined)
        ctx.onClearCommitDangerWindow?.()
      }
      throw otaErr
    }

    const nvsMd5After = await rom.spiFlashMd5(partTable.nvs.offset, partTable.nvs.size, ctx.signal)
    if (nvsMd5After !== nvsMd5Before) {
      // Explicit NVS integrity anomaly is a fatal hardware tamper/corruption error, NOT a transient unknown commit.
      ctx.row.pendingCaseVerification = null
      await ctx.persistSafetyState?.().catch(() => undefined)
      ctx.onClearCommitDangerWindow?.()
      throw new Error('设备配置完整性校验异常，请勿重复升级并联系技术支持')
    }

    await ctx.updateJob({
      stage: 'rebooting_case',
      doNotUnplug: true,
      progressPct: 47,
      currentStepLabel: '重启并校验新固件',
      detail: '新固件写入与校验完成，正在重启充电盒…',
    })
    // Restore 115200 baud BEFORE hardReset so the SAME open handle reads runtime STATUS
    // cleanly without closing & re-opening CP210x (which would reset ESP32-S3 during PENDING_VERIFY!).
    if (baudElevated) {
      await transport.updateBaudRate(115200)
      baudElevated = false
    }
    await rom.hardReset(AbortSignal.timeout(3000))
    romResetRequired = false
  } catch (err) {
    if (romResetRequired) {
      if (baudElevated) {
        await transport.updateBaudRate(115200).catch(() => undefined)
      }
      await rom.hardReset(AbortSignal.timeout(3000)).catch(() => undefined)
    } else if (!enteredRomSequence && maintenanceFlags) {
      await uart.restoreAfterMaintenance(maintenanceFlags).catch(() => undefined)
    }
    throw err
  }

  await waitForCaseRebootAndConfirm(
    ctx,
    session,
    liveStatus.bootId,
    liveStatus.firmwareElfSha256,
    targetImageHash,
  )
}

export async function runCaseUpgradeJob(ctx: UpgradeRunnerContext): Promise<void> {
  const session = new SingleCaseSerialSession(ctx.serial, ctx.candidate)
  try {
    await ctx.serial.assertAvailable?.([ctx.candidate])
    const initial = await readLiveStatusAndPlanOnSession(ctx, session)
    if (initial.mpLocked) {
      ctx.row.device = buildMpIdentitySnapshot(initial.identity, ctx.candidate, ctx.row.device.upgradeJob)
      await ctx.updateJob({
        state: 'blocked',
        stage: 'idle',
        doNotUnplug: false,
        progressPct: 0,
        currentStepLabel: '请通过手机端更新',
        detail: '当前充电盒启用了硬件安全保护，请打开即我手机 App 通过蓝牙完成固件更新。',
        pendantResults: [],
        errorCode: 'MP_MOBILE_OTA_REQUIRED',
      })
      return
    }

    ctx.row.device = buildBaseDeviceSnapshot(
      initial.status,
      ctx.candidate,
      ctx.env,
      initial.proof.proof_nonce,
      initial.plan,
      null,
      ctx.row.device.upgradeJob,
    )

    if (initial.status.ownershipWiping) {
      throw new Error('充电盒正在清除归属数据，已停止升级')
    }
    if (initial.status.otaBusy) {
      throw new Error('充电盒正在通过手机 App 或 Wi-Fi 执行固件升级，请等待当前升级完成后再试')
    }
    if (initial.status.externalPower === false && (initial.status.batteryMv ?? 0) < 3700) {
      throw new Error('充电盒供电不足，请使用稳定 USB 供电直连电脑后再升级')
    }

    const preUpgradeFreshByRef = new Map<string, { shortId: string }>()
    for (const rec of initial.status.recorders) {
      if (!rec.fresh) continue
      preUpgradeFreshByRef.set(computeLocalPendantRef(ctx.expectedCaseId, rec.serial), {
        shortId: shortDeviceSuffix(rec.serial),
      })
    }

    const casePlan = initial.plan.case
    if (casePlan.action === 'require_mobile_ota_first') {
      await ctx.updateJob({
        state: 'blocked',
        stage: 'idle',
        doNotUnplug: false,
        progressPct: 0,
        currentStepLabel: '请通过手机端更新',
        detail: '当前充电盒启用了硬件安全保护，请打开即我手机 App 通过蓝牙完成固件更新。',
        pendantResults: finalizeNonTerminalPendantResults(ctx.row.device.upgradeJob?.pendantResults ?? [], '充电盒需通过手机 App 更新'),
        errorCode: 'MP_MOBILE_OTA_REQUIRED',
      })
      return
    }

    if (casePlan.action === 'unavailable' || casePlan.action === 'blocked_incompatible') {
      await ctx.updateJob({
        state: 'blocked',
        stage: 'idle',
        doNotUnplug: false,
        progressPct: 0,
        currentStepLabel: '当前暂无可用固件',
        detail: '云端当前通道暂无可下发的官方固件或已暂停发布，请稍后重试。',
        pendantResults: finalizeNonTerminalPendantResults(ctx.row.device.upgradeJob?.pendantResults ?? [], '当前暂无可用固件'),
        errorCode: casePlan.reason_code ?? 'UNAVAILABLE',
      })
      return
    }

    // Enforce user-confirmed case upgrade target constraints (prevent silently flashing a different version or unconfirmed case).
    const caseNeedsUpgrade =
      casePlan.action === 'upgrade_uart_runtime' ||
      casePlan.action === 'require_rom_probe' ||
      casePlan.action === 'upgrade_rom_inactive_slot'
    if (ctx.confirmedTargets && caseNeedsUpgrade) {
      const confirmedCaseAction = ctx.confirmedTargets.caseAction ?? null
      const confirmedCaseUpgrade =
        confirmedCaseAction === 'upgrade_uart_runtime' ||
        confirmedCaseAction === 'require_rom_probe' ||
        confirmedCaseAction === 'upgrade_rom_inactive_slot'
      const liveCaseTargetVer = sanitizePublicVersion(casePlan.target_display_version ?? casePlan.target_version)
      const confirmedCaseTargetVer = sanitizePublicVersion(ctx.confirmedTargets.caseTargetVersion)
      const versionChanged =
        confirmedCaseTargetVer !== null &&
        (!liveCaseTargetVer || confirmedCaseTargetVer !== liveCaseTargetVer)
      if (!confirmedCaseUpgrade || versionChanged) {
        await ctx.updateJob({
          state: 'blocked',
          stage: 'idle',
          doNotUnplug: false,
          progressPct: 0,
          currentStepLabel: '升级清单已变化，请重新确认',
          detail: '检测到充电盒目标固件版本或升级内容与确认清单不一致，已暂停执行，请刷新后重新确认升级。',
          pendantResults: finalizeNonTerminalPendantResults(ctx.row.device.upgradeJob?.pendantResults ?? [], '升级清单已变化，未执行升级'),
          errorCode: 'CONFIRMATION_STALE',
        })
        return
      }
    }

    // === Stage 1: Charging Case ===
    let caseJustUpgraded = false
    if (casePlan.action === 'upgrade_uart_runtime') {
      await executeCaseRuntimeUartUpgrade(ctx, session, initial.status, casePlan)
      caseJustUpgraded = true
    } else if (casePlan.action === 'require_rom_probe' || casePlan.action === 'upgrade_rom_inactive_slot') {
      await executeCaseRomInactiveSlotUpgrade(ctx, session, initial.status)
      caseJustUpgraded = true
    } else if (casePlan.action === 'up_to_date') {
      if (initial.status.fwUartFrame && initial.status.otaState !== 'valid') {
        await waitForCaseValidState(ctx, session, initial.status.firmwareElfSha256)
      }
      await ctx.updateJob({
        caseDone: true,
        progressPct: 55,
        currentStepLabel: '充电盒已是最新固件',
        detail: '充电盒无需更新，正在检查在仓吊坠固件…',
      })
    }

    // === Stage 2: Docked Pendants ===
    await ctx.updateJob({
      stage: 'planning_pendants',
      doNotUnplug: false,
      progressPct: 60,
      currentStepLabel: '核验在仓吊坠固件',
      detail: '正在等待充电盒完成在仓吊坠扫描并重新获取升级计划…',
    })
    const postCase = await waitForStage2ReadyPlan(ctx, session, preUpgradeFreshByRef, caseJustUpgraded)
    if (postCase.scanIncomplete || !postCase.plan || !postCase.proof) {
      await ctx.updateJob({
        state: 'blocked',
        stage: 'done',
        doNotUnplug: false,
        progressPct: 100,
        caseDone: true,
        currentStepLabel: '充电盒已就绪，在仓吊坠扫描待完成',
        detail: '充电盒已完成升级与启动确认，但当前在仓吊坠扫描尚未完成，暂未写入吊坠固件。请保持吊坠接触良好后点击「刷新状态」再继续升级。',
        pendantResults: [...preUpgradeFreshByRef.entries()].map(([ref, info]) => ({
          pendantRef: ref,
          shortId: info.shortId,
          status: 'unconfirmed' as const,
          detail: '在仓扫描未完成，请刷新状态后继续升级',
          targetDisplayVersion: null,
          errorCode: 'PENDANT_SCAN_INCOMPLETE',
        })),
        errorCode: 'PENDANT_SCAN_INCOMPLETE',
      })
      return
    }

    ctx.row.pendingVerifications ??= {}
    ctx.row.device = buildBaseDeviceSnapshot(
      postCase.status,
      ctx.candidate,
      ctx.env,
      postCase.proof.proof_nonce,
      postCase.plan,
      null,
      ctx.row.device.upgradeJob,
    )
    const stage2AuthorizedBindingRev = postCase.status.bindingRev
    const freshStage2Recorders = postCase.status.recorders.filter(r => r.fresh)
    const planByRef = matchPendantPlansByRef(
      ctx.expectedCaseId,
      postCase.proof.proof_nonce,
      freshStage2Recorders,
      postCase.plan.pendants,
    )

    type PendantWorkItem =
      | { mode: 'upgrade'; pendantRef: string; rawSerial: string; shortId: string; plan: CaseUsbTargetPlan }
      | { mode: 'verify_only'; pendantRef: string; rawSerial: string; shortId: string; expectedImageHash: string; plan: CaseUsbTargetPlan }

    const pendantResults: CaseUpgradePendantResult[] = []
    const upgradeQueue: PendantWorkItem[] = []
    const seenStage2Refs = new Set<string>()

    for (const rec of freshStage2Recorders) {
      const pendantRef = computeLocalPendantRef(ctx.expectedCaseId, rec.serial)
      const shortId = shortDeviceSuffix(rec.serial)
      seenStage2Refs.add(pendantRef)
      const p = planByRef.get(pendantRef)

      if (!p) {
        pendantResults.push({
          pendantRef,
          shortId,
          status: 'blocked',
          detail: '该在仓吊坠暂不可在当前账号下升级，未执行升级',
          targetDisplayVersion: null,
          errorCode: 'PENDANT_NOT_ELIGIBLE',
        })
        continue
      }

      const targetVer = sanitizePublicVersion(p.target_display_version ?? p.target_version)
      const pendingWarn = ctx.row.pendingVerifications[pendantRef]
      if (p.action === 'recovery_required' || p.recovery_required) {
        pendantResults.push({
          pendantRef,
          shortId,
          status: 'recovery_required',
          detail: '吊坠处于恢复模式，已安全跳过，请使用恢复流程单独处理',
          targetDisplayVersion: targetVer,
          errorCode: p.reason_code ?? 'RECOVERY_REQUIRED',
        })
      } else if (p.action === 'up_to_date') {
        if (pendingWarn) {
          pendantResults.push({
            pendantRef,
            shortId,
            status: 'pending',
            detail: '等待复核录音健康与固件状态',
            targetDisplayVersion: targetVer,
            errorCode: pendingWarn.errorCode,
          })
          upgradeQueue.push({
            mode: 'verify_only',
            pendantRef,
            rawSerial: rec.serial,
            shortId,
            expectedImageHash: pendingWarn.expectedImageHash,
            plan: p,
          })
        } else {
          pendantResults.push({
            pendantRef,
            shortId,
            status: 'skipped',
            detail: '已是最新正式版',
            targetDisplayVersion: targetVer,
          })
        }
      } else if (p.action === 'upgrade_uart_runtime' && p.available) {
        if (ctx.confirmedTargets) {
          const confirmedPendant = ctx.confirmedTargets.pendants.find(item => item.pendantRef === pendantRef)
          const confirmedVer = sanitizePublicVersion(confirmedPendant?.targetVersion)
          const liveVer = sanitizePublicVersion(p.target_display_version ?? p.target_version)
          const mismatch =
            !confirmedPendant ||
            (confirmedVer !== null && (!liveVer || confirmedVer !== liveVer))
          if (mismatch) {
            pendantResults.push({
              pendantRef,
              shortId,
              status: 'blocked',
              detail: '在仓吊坠或目标固件版本与确认清单不一致，未执行升级，请刷新并重新确认',
              targetDisplayVersion: targetVer,
              errorCode: 'CONFIRMATION_STALE',
            })
            continue
          }
        }
        pendantResults.push({
          pendantRef,
          shortId,
          status: 'pending',
          detail: '等待升级',
          targetDisplayVersion: targetVer,
        })
        upgradeQueue.push({ mode: 'upgrade', pendantRef, rawSerial: rec.serial, shortId, plan: p })
      } else {
        const blockedDetail =
          p.reason_code === 'case_pending_verify' || p.reason_code === 'case_ota_unconfirmed'
            ? '充电盒尚未完成启动确认，暂未升级该吊坠'
            : p.reason_code === 'case_upgrade_required_first'
              ? '当前充电盒版本暂不支持经 USB 升级吊坠，请等待后续充电盒版本或通过手机 App 更新'
              : p.reason_code === 'channel_unavailable' || p.reason_code === 'artifact_unavailable'
                ? '当前固件通道暂不可用，未执行升级'
                : '暂不满足升级条件，未执行升级'
        pendantResults.push({
          pendantRef,
          shortId,
          status: 'blocked',
          detail: blockedDetail,
          targetDisplayVersion: targetVer,
          errorCode: p.reason_code ?? p.action.toUpperCase(),
        })
      }
    }

    for (const [prevRef, prevInfo] of preUpgradeFreshByRef) {
      if (!seenStage2Refs.has(prevRef)) {
        pendantResults.push({
          pendantRef: prevRef,
          shortId: prevInfo.shortId,
          status: 'unconfirmed',
          detail: '充电盒重启后暂未重新识别到该吊坠，请检查触点接触后点击「刷新状态」核对',
          targetDisplayVersion: null,
          errorCode: 'PENDANT_UNCONFIRMED',
        })
      }
    }
    if (ctx.confirmedTargets) {
      for (const confirmed of ctx.confirmedTargets.pendants) {
        if (!seenStage2Refs.has(confirmed.pendantRef) && !pendantResults.some(r => r.pendantRef === confirmed.pendantRef)) {
          const resolvedShortId =
            confirmed.shortId?.trim() ||
            preUpgradeFreshByRef.get(confirmed.pendantRef)?.shortId ||
            ctx.row.device.dockedPendants.find(p => p.pendantRef === confirmed.pendantRef)?.shortId ||
            '待核对'
          pendantResults.push({
            pendantRef: confirmed.pendantRef,
            shortId: resolvedShortId,
            status: 'blocked',
            detail: '确认升级的盒内吊坠当前未检测到，未执行升级，请放好吊坠后刷新并重新确认',
            targetDisplayVersion: sanitizePublicVersion(confirmed.targetVersion),
            errorCode: 'CONFIRMATION_STALE',
          })
        }
      }
    }
    await ctx.updateJob({ caseDone: true, pendantResults: [...pendantResults] })

    const currentJobStartedAt = ctx.row.device.upgradeJob?.startedAtMillis

    for (let i = 0; i < upgradeQueue.length; i++) {
      ctx.signal.throwIfAborted()
      const entry = upgradeQueue[i]!
      const resultSlot = pendantResults.find(r => r.pendantRef === entry.pendantRef)!
      const basePct = 62 + Math.floor((i / Math.max(1, upgradeQueue.length)) * 34)
      const spanPct = Math.floor(34 / Math.max(1, upgradeQueue.length))

      let commitDispatched = false
      let commitCompleted = false
      const previousPending = ctx.row.pendingVerifications[entry.pendantRef]
        ? { ...ctx.row.pendingVerifications[entry.pendantRef]! }
        : undefined
      const restorePreviousPending = () => {
        if (previousPending) ctx.row.pendingVerifications![entry.pendantRef] = previousPending
        else delete ctx.row.pendingVerifications![entry.pendantRef]
      }

      try {
        if (entry.mode === 'verify_only') {
          resultSlot.status = 'upgrading'
          resultSlot.detail = '正在复核吊坠固件与录音健康状态…'
          await ctx.updateJob({
            stage: 'verifying_pendant',
            doNotUnplug: false,
            progressPct: basePct,
            currentStepLabel: `复核吊坠 ${entry.shortId} 状态 (${i + 1}/${upgradeQueue.length})`,
            detail: '正在复核吊坠运行固件与录音功能健康状态…',
            pendantResults: [...pendantResults],
          })
          const { uart } = await session.openIfNeeded()
          const st = await uart.queryStatus(3000, ctx.signal)
          assertExpectedCaseId(st.caseId, ctx.expectedCaseId)
          assertActiveEnvironment(st, ctx.env)
          assertBindingRevUnchanged(st.bindingRev, stage2AuthorizedBindingRev)
          if (st.ownershipWiping) throw new Error('充电盒正在清除归属数据，已停止操作')
          if (st.otaBusy) throw new Error('充电盒正在执行固件升级，请稍后再试')
          if (!st.fwUartFrame || st.otaState !== 'valid') throw new Error('充电盒尚未处于已确认就绪状态')
          const verifyCode = await uart.inspectPendantInstalled(entry.rawSerial, entry.expectedImageHash, 30_000, ctx.signal)
          if (verifyCode === 'OK') {
            delete ctx.row.pendingVerifications[entry.pendantRef]
            resultSlot.status = 'succeeded'
            resultSlot.detail = '已通过固件与录音健康复核'
            resultSlot.errorCode = null
          } else if (verifyCode === 'E8012' || verifyCode === 'E8013') {
            const classified = classifyPendantFailure(new Error(verifyCode))
            ctx.row.pendingVerifications[entry.pendantRef] = {
              pendantRef: entry.pendantRef,
              shortId: entry.shortId,
              expectedImageHash: entry.expectedImageHash,
              reason: 'health_unconfirmed',
              errorCode: verifyCode,
              detail: classified.detail,
              recordedAtMillis: Date.now(),
              jobStartedAtMillis: currentJobStartedAt,
            }
            resultSlot.status = 'unconfirmed'
            resultSlot.detail = classified.detail
            resultSlot.errorCode = verifyCode
          } else {
            resultSlot.status = 'unconfirmed'
            resultSlot.detail = '吊坠录音健康复核尚未通过，请将吊坠留在盒内稍后刷新重试。'
            resultSlot.errorCode = verifyCode
          }
          await ctx.updateJob({ progressPct: basePct + spanPct, pendantResults: [...pendantResults] })
          continue
        }

        const target = entry.plan
        if (!target.download_token || !target.size || !target.sha256 || !target.image_hash) {
          throw new Error(`吊坠 ${entry.shortId} 缺少完整固件校验信息`)
        }

        resultSlot.status = 'upgrading'
        resultSlot.detail = '正在下载并校验吊坠固件…'
        await ctx.updateJob({
          stage: 'downloading_pendant',
          doNotUnplug: false,
          progressPct: basePct,
          currentStepLabel: `下载吊坠 ${entry.shortId} 固件 (${i + 1}/${upgradeQueue.length})`,
          detail: `正在下载并校验吊坠 ${entry.shortId} 最新固件…`,
          pendantResults: [...pendantResults],
        })

        const binary = await ctx.service.downloadDeviceFirmwareBinary(
          target.download_token,
          target.size,
          target.sha256,
          ctx.signal,
        )
        const mcuboot = verifyMcubootPendantImage(binary)
        if (mcuboot.imageHash.toLowerCase() !== target.image_hash.toLowerCase()) {
          throw new Error(`吊坠 ${entry.shortId} 固件镜像摘要校验不一致`)
        }

        resultSlot.detail = '正在写入吊坠并重启校验，请勿拔出 USB 或取出吊坠…'
        await ctx.updateJob({
          stage: 'flashing_pendant',
          doNotUnplug: true,
          progressPct: basePct + Math.floor(spanPct * 0.2),
          currentStepLabel: `升级吊坠 ${entry.shortId} (${i + 1}/${upgradeQueue.length})`,
          detail: '正在传输并刷写吊坠固件，请勿拔出 USB 或取出吊坠…',
          pendantResults: [...pendantResults],
        })

        const { uart } = await session.openIfNeeded()
        const preFlashWaitMs = Math.max(0, ctx.timing.preFlashScanWaitMs ?? 6_000)
        const preFlashStepMs = Math.max(0, ctx.timing.preFlashPollIntervalMs ?? 400)
        const preFlashMaxAttempts =
          preFlashStepMs > 0 ? Math.min(20, Math.max(3, Math.ceil(preFlashWaitMs / preFlashStepMs) + 1)) : 3
        const preFlashDeadline = Date.now() + preFlashWaitMs
        let preFlashStatus: ParsedCaseStatus | null = null
        let lastCompleteStatus: ParsedCaseStatus | null = null
        for (let attempt = 0; attempt < preFlashMaxAttempts; attempt++) {
          const remaining = preFlashDeadline - Date.now()
          const queryBudget = attempt === 0 ? 3000 : Math.min(3000, Math.max(500, remaining))
          const st = await uart.queryStatus(queryBudget, ctx.signal)
          assertExpectedCaseId(st.caseId, ctx.expectedCaseId)
          assertActiveEnvironment(st, ctx.env)
          assertBindingRevUnchanged(st.bindingRev, stage2AuthorizedBindingRev)
          if (st.ownershipWiping) throw new Error('充电盒正在清除归属数据，已停止升级')
          if (st.otaBusy) throw new Error('充电盒正在通过手机 App 或 Wi-Fi 执行固件升级，请等待当前升级完成后再试')
          if (!st.fwUartFrame || st.otaState !== 'valid') throw new Error('充电盒尚未处于已确认就绪状态，已中止吊坠升级')
          if (isLiveScanComplete(st)) {
            lastCompleteStatus = st
            const isFresh = st.recorders.some(r => r.fresh && r.serial === entry.rawSerial)
            const isParkedPresent = st.rail !== 'off' && st.recorders.some(r => r.serial === entry.rawSerial)
            if (isFresh || !isParkedPresent) {
              preFlashStatus = st
              break
            }
            if (attempt + 1 >= preFlashMaxAttempts || Date.now() >= preFlashDeadline) {
              preFlashStatus = st
              break
            }
          }
          const left = preFlashDeadline - Date.now()
          if (attempt + 1 >= preFlashMaxAttempts || left <= 0) break
          if (preFlashStepMs > 0) {
            await delay(Math.min(preFlashStepMs, left), undefined, { signal: ctx.signal })
          }
        }
        preFlashStatus ??= lastCompleteStatus
        if (!preFlashStatus) {
          throw new Error('充电盒在仓扫描尚未完成，已中止吊坠写入，请稍后重试')
        }
        const targetPresent =
          preFlashStatus.recorders.some(r => r.fresh && r.serial === entry.rawSerial) ||
          (preFlashStatus.rail !== 'off' && preFlashStatus.recorders.some(r => r.serial === entry.rawSerial))
        if (!targetPresent) {
          throw new Error(`未检测到吊坠 ${entry.shortId} 稳定在仓，已中止写入`)
        }

        let lastPct = -1
        await uart.streamFirmwareViaUartFrame({
          target: 'recorder',
          serial: entry.rawSerial,
          environment: ctx.env,
          bindingRev: stage2AuthorizedBindingRev,
          binary,
          sha256: target.sha256,
          commitMode: 'normal',
          signal: ctx.signal,
          onBeforeCommit: async () => {
            ctx.signal.throwIfAborted()
            ctx.row.pendingVerifications![entry.pendantRef] = {
              pendantRef: entry.pendantRef,
              shortId: entry.shortId,
              expectedImageHash: target.image_hash!,
              reason: 'commit_unknown',
              errorCode: 'PENDANT_COMMIT_OUTCOME_UNKNOWN',
              detail: '吊坠提交指令已送达充电盒，待复核结果',
              recordedAtMillis: Date.now(),
              jobStartedAtMillis: currentJobStartedAt,
            }
            await ctx.persistSafetyState?.()
            ctx.onEnterCommitDangerWindow?.('pendant_commit_pending')
            await ctx.updateJob({})
            ctx.signal.throwIfAborted()
            commitDispatched = true
          },
          onProgress: (sent, total) => {
            const pct = basePct + Math.floor(spanPct * (0.2 + 0.65 * (total ? sent / total : 1)))
            if (pct > lastPct) {
              lastPct = pct
              void ctx
                .updateJob({
                  progressPct: pct,
                  detail: `正在向充电盒传输吊坠 ${entry.shortId} 固件 (${Math.round((sent * 100) / total)}%)…`,
                })
                .catch(() => undefined)
            }
          },
        })
        commitCompleted = true

        await ctx.updateJob({
          stage: 'verifying_pendant',
          doNotUnplug: true,
          progressPct: basePct + Math.floor(spanPct * 0.9),
          currentStepLabel: `核验吊坠 ${entry.shortId} 固件`,
          detail: '正在核验吊坠运行版本与录音存储健康状态…',
        })
        await uart.verifyPendantInstalled(entry.rawSerial, target.image_hash, 30_000, ctx.signal)

        delete ctx.row.pendingVerifications[entry.pendantRef]
        await ctx.persistSafetyState?.().catch(() => undefined)
        ctx.onClearCommitDangerWindow?.()
        const targetVer = sanitizePublicVersion(target.target_display_version ?? target.target_version)
        resultSlot.status = 'succeeded'
        resultSlot.detail = `已升级至 ${targetVer ?? '最新正式版'} 并核验通过`
        resultSlot.errorCode = null
        await ctx.updateJob({ progressPct: basePct + spanPct, pendantResults: [...pendantResults] })
      } catch (err) {
        if (err instanceof CaseCommitOutcomeUnknownError) {
          const unknownDetail =
            '吊坠更新指令已送达充电盒，但 USB 连接中断，充电盒可能仍在继续更新并激活吊坠。请保持吊坠在盒内并维持供电，稍后点击「刷新状态」自动复核结果。'
          if (entry.mode === 'upgrade' && entry.plan.image_hash) {
            ctx.row.pendingVerifications[entry.pendantRef] = {
              pendantRef: entry.pendantRef,
              shortId: entry.shortId,
              expectedImageHash: entry.plan.image_hash,
              reason: 'commit_unknown',
              errorCode: 'PENDANT_COMMIT_OUTCOME_UNKNOWN',
              detail: unknownDetail,
              recordedAtMillis: Date.now(),
              jobStartedAtMillis: currentJobStartedAt,
            }
          }
          await ctx.persistSafetyState?.().catch(() => undefined)
          ctx.onEnterCommitDangerWindow?.('pendant_commit_pending')
          resultSlot.status = 'unconfirmed'
          resultSlot.detail = unknownDetail
          resultSlot.errorCode = 'PENDANT_COMMIT_OUTCOME_UNKNOWN'
          const finalized = finalizeNonTerminalPendantResults(pendantResults, '前置吊坠更新结果未确认，暂未继续')
          await ctx.updateJob({
            state: 'blocked',
            stage: 'verifying_pendant',
            doNotUnplug: true,
            currentStepLabel: `吊坠 ${entry.shortId} 更新结果待确认`,
            detail: unknownDetail,
            pendantResults: finalized,
            errorCode: 'PENDANT_COMMIT_OUTCOME_UNKNOWN',
          })
          return
        }

        const classified = classifyPendantFailure(err)

        if (!commitDispatched) {
          restorePreviousPending()
          ctx.onClearCommitDangerWindow?.()
          resultSlot.status = classified.status
          resultSlot.detail = classified.detail
          resultSlot.errorCode = classified.errorCode
          const finalized = finalizeNonTerminalPendantResults(pendantResults, '前置吊坠升级中断，未执行升级')
          await ctx.updateJob({
            state: classified.jobState,
            stage: 'error',
            doNotUnplug: false,
            currentStepLabel: `吊坠 ${entry.shortId} 升级中断`,
            detail: classified.detail,
            pendantResults: finalized,
            errorCode: classified.errorCode,
          })
          return
        }

        if (err instanceof Error && err.name === 'AbortError') {
          // Commit was ALREADY dispatched before abort: keep pending verification + doNotUnplug safety lock!
          const unknownDetail =
            '吊坠更新指令已送达充电盒后任务被中断，充电盒可能仍在继续更新并激活吊坠。请保持吊坠在盒内供电，稍后点击「刷新状态」自动复核结果。'
          ctx.onEnterCommitDangerWindow?.('pendant_commit_pending')
          resultSlot.status = 'unconfirmed'
          resultSlot.detail = unknownDetail
          resultSlot.errorCode = 'PENDANT_COMMIT_OUTCOME_UNKNOWN'
          const finalized = finalizeNonTerminalPendantResults(pendantResults, '前置吊坠更新结果未确认，暂未继续')
          await ctx.updateJob({
            state: 'blocked',
            stage: 'verifying_pendant',
            doNotUnplug: true,
            currentStepLabel: `吊坠 ${entry.shortId} 更新结果待确认`,
            detail: unknownDetail,
            pendantResults: finalized,
            errorCode: 'PENDANT_COMMIT_OUTCOME_UNKNOWN',
          })
          return
        }

        const certainPreActivation =
          !commitCompleted &&
          (PRE_ACTIVATION_CERTAIN_CODES.has(classified.errorCode) ||
            classified.errorCode === 'E8017' ||
            classified.errorCode === 'E8021')

        if (!certainPreActivation && entry.mode === 'upgrade' && entry.plan.image_hash) {
          // Firmware explicitly replied over UART (no longer autonomously flashing), so clear the
          // physical port cooldown lock while preserving the logical health_unconfirmed checkpoint.
          ctx.onClearCommitDangerWindow?.()
          const isExplicitHealthCode = classified.errorCode === 'E8012' || classified.errorCode === 'E8013'
          const warnCode = isExplicitHealthCode
            ? classified.errorCode
            : classified.errorCode === 'E8006' || classified.errorCode === 'E8007' || classified.errorCode === 'E8008'
              ? classified.errorCode
              : 'E8012'
          const warnDetail = isExplicitHealthCode
            ? classified.detail
            : classified.errorCode === 'E8008'
              ? '吊坠提交阶段因设备归属或会话状态变更中断，新固件可能已激活但尚未完成复核。请核对账号与设备归属后点击「刷新状态」自动复核状态。'
              : '吊坠提交阶段返回中断错误，新固件可能已激活但尚未完成录音健康复核。请将吊坠留在盒内，稍后点击「刷新状态」自动复核状态。'
          ctx.row.pendingVerifications[entry.pendantRef] = {
            pendantRef: entry.pendantRef,
            shortId: entry.shortId,
            expectedImageHash: entry.plan.image_hash,
            reason: 'health_unconfirmed',
            errorCode: warnCode,
            detail: warnDetail,
            recordedAtMillis: Date.now(),
            jobStartedAtMillis: currentJobStartedAt,
          }
          resultSlot.status = 'unconfirmed'
          resultSlot.detail = warnDetail
          resultSlot.errorCode = warnCode
          const finalized = finalizeNonTerminalPendantResults(pendantResults, '前置吊坠待确认录音健康，未继续升级')
          await ctx.updateJob({
            state: 'blocked',
            stage: 'done',
            doNotUnplug: false,
            currentStepLabel: `吊坠 ${entry.shortId} 待重新核对`,
            detail: warnDetail,
            pendantResults: finalized,
            errorCode: warnCode,
          })
          return
        }

        if (classified.errorCode === 'E8017' || classified.errorCode === 'E8021') {
          delete ctx.row.pendingVerifications[entry.pendantRef]
        } else {
          restorePreviousPending()
        }
        await ctx.persistSafetyState?.().catch(() => undefined)
        ctx.onClearCommitDangerWindow?.()
        resultSlot.status = classified.status
        resultSlot.detail = classified.detail
        resultSlot.errorCode = classified.errorCode
        const finalized = finalizeNonTerminalPendantResults(pendantResults, '前置吊坠升级中断，未执行升级')
        await ctx.updateJob({
          state: classified.jobState,
          stage: 'error',
          doNotUnplug: false,
          currentStepLabel: `吊坠 ${entry.shortId} 升级中断`,
          detail: classified.detail,
          pendantResults: finalized,
          errorCode: classified.errorCode,
        })
        return
      }
    }

    // Final refresh on the SAME open handle: default unconfirmed so any failed poll or incomplete Hub/Mux scan
    // NEVER declares whole-case completion. Poll STATUS locally until settled, then request usb-plan once.
    let finalScanComplete = false
    try {
      const { uart } = await session.openIfNeeded()
      const finalDeadline = Date.now() + Math.min(ctx.timing.stage2RosterWaitMs ?? 12_000, 5_000)
      const finalPollInterval = Math.min(ctx.timing.rebootPollIntervalMs ?? 500, 500)
      let finalStatus: ParsedCaseStatus | null = null
      let scanSettled = false
      while (true) {
        ctx.signal.throwIfAborted()
        finalStatus = await uart.queryStatus(ctx.timing.statusQueryTimeoutMs ?? 3000, ctx.signal)
        if (isLiveScanComplete(finalStatus)) {
          scanSettled = true
          break
        }
        if (Date.now() >= finalDeadline) break
        if (finalPollInterval > 0) {
          await delay(finalPollInterval, undefined, { signal: ctx.signal })
        }
      }
      if (finalStatus) {
        const { proof, plan } = await requestVerifiedCasePlanOnUart({
          service: ctx.service,
          uart,
          status: finalStatus,
          env: ctx.env,
          userId: ctx.userId,
          expectedCaseId: ctx.expectedCaseId,
          signal: ctx.signal,
        })
        finalScanComplete = scanSettled
        ctx.onLiveStatusUpdated?.(finalStatus)
        ctx.row.device = buildBaseDeviceSnapshot(
          finalStatus,
          ctx.candidate,
          ctx.env,
          proof.proof_nonce,
          plan,
          null,
          ctx.row.device.upgradeJob,
        )
        const lateAdditions = findUnaccountedDockedPendants(
          ctx.expectedCaseId,
          proof.proof_nonce,
          finalStatus,
          plan,
          pendantResults,
        )
        if (lateAdditions.length > 0) {
          pendantResults.push(...lateAdditions)
        }
      }
    } catch (err) {
      if (ctx.signal.aborted || isAuthOrEnvRejection(err)) throw err
      /* Leave finalScanComplete=false so transient error yields refreshable blocked state. */
    }
    const finalScanIncomplete = !finalScanComplete

    const hasBlocked = pendantResults.some(r => r.status === 'blocked')
    const hasUnconfirmed = pendantResults.some(r => r.status === 'unconfirmed')
    const hasRecovery = pendantResults.some(r => r.status === 'recovery_required')
    const hasPendingWarnings = Object.keys(ctx.row.pendingVerifications ?? {}).length > 0

    if (hasBlocked || hasUnconfirmed || finalScanIncomplete || hasPendingWarnings) {
      await ctx.updateJob({
        state: 'blocked',
        stage: 'done',
        doNotUnplug: false,
        progressPct: 100,
        caseDone: true,
        currentStepLabel: finalScanIncomplete
          ? '已完成已识别吊坠升级，在仓扫描待完成'
          : '充电盒已就绪，部分吊坠未完成升级',
        detail: finalScanIncomplete
          ? '已识别吊坠已完成升级与核验，但充电盒当前仍有在仓吊坠尚未完成扫描或身份识别，请保持接触良好后点击「刷新状态」核对。'
          : hasUnconfirmed || hasPendingWarnings
            ? '充电盒已升级并核验通过，但部分在仓吊坠尚未完成扫描、重启后未重新识别或待复核录音健康，请检查触点后点击「刷新状态」核对。'
            : '充电盒已升级并核验通过，但部分在仓吊坠暂不可升级或通道暂不可用，未执行升级。',
        pendantResults: [...pendantResults],
        errorCode: finalScanIncomplete
          ? 'PENDANT_SCAN_INCOMPLETE'
          : hasUnconfirmed || hasPendingWarnings
            ? 'PENDANT_UNCONFIRMED'
            : 'PENDANT_BLOCKED',
      })
      return
    }

    await ctx.updateJob({
      state: 'completed',
      stage: 'done',
      doNotUnplug: false,
      progressPct: 100,
      caseDone: true,
      currentStepLabel: hasRecovery ? '升级完成（含恢复模式提示）' : '已升级至最新正式版',
      detail: hasRecovery
        ? '充电盒与正常在仓吊坠已升级并核验通过；处于恢复模式的吊坠已安全跳过。'
        : pendantResults.length > 0
          ? '充电盒与在仓吊坠均已升级至最新官方正式版并核验通过。'
          : '充电盒已升级至最新官方正式版并核验通过。',
      pendantResults: [...pendantResults],
      errorCode: null,
    })
  } catch (error) {
    if (error instanceof CaseSelfCommitOutcomeUnknownError || ctx.row.pendingCaseVerification) {
      const unknownDetail =
        error instanceof CaseSelfCommitOutcomeUnknownError
          ? error.message
          : '充电盒新固件已提交但结果尚未确认，充电盒可能正在重启与自检。请保持供电不要拔线，等待约 30 秒后再点击「刷新状态」核对。'
      ctx.onEnterCommitDangerWindow?.('case_commit_pending')
      try {
        await ctx.updateJob({
          state: 'blocked',
          stage: 'waiting_case_confirm',
          doNotUnplug: true,
          currentStepLabel: '等待确认充电盒新固件生效',
          detail: unknownDetail,
          pendantResults: finalizeNonTerminalPendantResults(ctx.row.device.upgradeJob?.pendantResults ?? [], '充电盒升级结果待确认，未继续执行吊坠升级'),
          errorCode: 'CASE_COMMIT_OUTCOME_UNKNOWN',
        })
      } catch {
        /* Account switched mid-flight; safety lock & pendingCaseVerification remain persisted. */
      }
      return
    }
    if (isAuthOrEnvRejection(error)) {
      const code = error instanceof ArkmePluginError ? error.code : 'auth-rejected'
      const msg = formatPlanError(error)
      await Promise.resolve(ctx.onAuthOrEnvRejected?.(code, msg, ctx.row.device.environment)).catch(() => undefined)
      return
    }
    if (error instanceof ArkmePluginError && error.code === 'CONFIRMATION_STALE') {
      const msg = formatPlanError(error, '目标固件版本与确认清单不一致，请刷新后重新确认升级')
      try {
        await ctx.updateJob({
          state: 'blocked',
          stage: 'idle',
          doNotUnplug: false,
          progressPct: 0,
          currentStepLabel: '升级清单已变化，请重新确认',
          detail: msg,
          pendantResults: finalizeNonTerminalPendantResults(ctx.row.device.upgradeJob?.pendantResults ?? [], msg),
          errorCode: 'CONFIRMATION_STALE',
        })
      } catch {
        /* Account switched mid-flight. */
      }
      return
    }
    const message = formatPlanError(error, '升级未完成，请检查 USB 连接后重试')
    try {
      await ctx.updateJob({
        state: 'failed',
        stage: 'error',
        doNotUnplug: false,
        currentStepLabel: '升级未完成',
        detail: message,
        pendantResults: finalizeNonTerminalPendantResults(ctx.row.device.upgradeJob?.pendantResults ?? [], message),
        errorCode: error instanceof ArkmePluginError ? error.code : 'UPGRADE_FAILED',
      })
    } catch {
      /* Account switched mid-flight. */
    }
  } finally {
    await session.close()
  }
}
