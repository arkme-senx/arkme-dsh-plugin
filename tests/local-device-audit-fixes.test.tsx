// @vitest-environment jsdom
import { createServer } from 'node:http'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createElement } from 'react'
import { createRoot } from 'react-dom/client'
import { act } from 'react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { ArkmePluginError, ServiceRuntime } from '../src/services/service.js'
import { CloudDeviceService, type CloudDeviceRuntimePort } from '../src/local-device/cloud-device-service.js'
import { LocalUsbPortLease } from '../src/local-device/port-lease.js'
import {
  projectBoxUploadDisplay,
  projectDeviceCenterOverview,
  selectEffectiveCaseTelemetry,
} from '../src/local-device/projection.js'
import { LocalCaseOwner } from '../src/local-case/owner.js'
import { parseCaseStatusJson } from '../src/local-case/uart-client.js'
import type { CaseSerialPortInfo, CaseSerialProvider, CaseSerialTransport } from '../src/local-case/serial.js'
import type { LocalCaseDevice } from '../src/local-case/contract.js'
import { CloudCaseDetail } from '../src/client/recordings/CloudCaseDetail.js'
import { CaseModalDialog } from '../src/client/recordings/CaseModalDialog.js'
import { CaseStorageSheet } from '../src/client/recordings/CaseStorageSheet.js'
import { buildFrozenUpgradeConfirmation } from '../src/client/recordings/UpgradeConfirmDialog.js'

(globalThis as Record<string, unknown>).IS_REACT_ACT_ENVIRONMENT = true

const tempDirs: string[] = []
afterEach(async () => {
  document.body.innerHTML = ''
  vi.restoreAllMocks()
  for (const dir of tempDirs.splice(0)) {
    await rm(dir, { recursive: true, force: true })
  }
})

describe('Audit P0/P1/P2 fixes (jotmo-reviewer + live test-server E2E)', () => {
  it('#1 (P0): refreshes expired jotmo-device JWT on HTTP 403 + code 40100, never on session_ended / HTTP 200 40100 / business errors', async () => {
    let mode: 'expired_once' | 'session_ended' | 'proof_200_40100' | 'biz_40302' = 'expired_once'
    let attempts = 0
    const server = createServer((req, res) => {
      attempts += 1
      if (mode === 'expired_once') {
        if (attempts === 1) {
          res.writeHead(403, { 'Content-Type': 'application/json' })
          res.end(JSON.stringify({ code: 40100, message: 'invalid token', data: null }))
          return
        }
        res.writeHead(200, { 'Content-Type': 'application/json' })
        res.end(JSON.stringify({ code: 0, message: 'success', data: { ok: true, auth: req.headers.authorization } }))
        return
      }
      if (mode === 'session_ended') {
        res.writeHead(403, {
          'Content-Type': 'application/json',
          'X-Jotmo-Auth-Failure': 'session_ended',
        })
        res.end(JSON.stringify({ code: 40100, message: 'invalid token', data: null }))
        return
      }
      if (mode === 'proof_200_40100') {
        res.writeHead(200, { 'Content-Type': 'application/json' })
        res.end(JSON.stringify({ code: 40100, message: 'invalid device proof', data: null }))
        return
      }
      res.writeHead(200, { 'Content-Type': 'application/json' })
      res.end(JSON.stringify({ code: 40302, message: 'device belongs to another user', data: null }))
    })
    await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve))
    const addr = server.address() as { port: number }
    try {
      const runtime = new ServiceRuntime({
        environment: 'test',
        deviceBaseUrl: `http://127.0.0.1:${addr.port}`,
        requestTimeoutMs: 5_000,
      } as never)
      vi.spyOn(runtime, 'requireSession').mockResolvedValue({
        userId: 1998,
        accessToken: 'old-expired-token',
        refreshToken: 'refresh-tok',
      } as never)
      const refreshSpy = vi.spyOn(runtime, 'refreshAccessToken').mockResolvedValue({
        userId: 1998,
        accessToken: 'fresh-refreshed-token',
        refreshToken: 'refresh-tok-2',
      } as never)

      // 1a. Real jotmo-device expired JWT (HTTP 403 + code 40100): MUST refresh and succeed on retry!
      const ok = await runtime.authenticatedDeviceRead<{ ok: boolean; auth: string }>('/api/v1/device/hardware/inventory', {})
      expect(ok.ok).toBe(true)
      expect(ok.auth).toBe('Bearer fresh-refreshed-token')
      expect(refreshSpy).toHaveBeenCalledTimes(1)
      expect(attempts).toBe(2)

      // 1b. Revoked session (HTTP 403 + X-Jotmo-Auth-Failure: session_ended): MUST fail closed without refresh!
      mode = 'session_ended'
      attempts = 0
      refreshSpy.mockClear()
      await expect(runtime.authenticatedDevicePost('/api/v1/device/hardware/remove-now', {})).rejects.toMatchObject({
        code: 'auth-http-403',
      })
      expect(refreshSpy).not.toHaveBeenCalled()
      expect(attempts).toBe(1)

      // 1c. Device CASE_PROOF error (HTTP 200 + code 40100): MUST NOT falsely refresh user JWT!
      mode = 'proof_200_40100'
      attempts = 0
      refreshSpy.mockClear()
      await expect(runtime.authenticatedDevicePost('/api/v1/device/firmware/usb-plan', {})).rejects.toMatchObject({
        code: 'arkme-code-40100',
      })
      expect(refreshSpy).not.toHaveBeenCalled()
      expect(attempts).toBe(1)

      // 1d. Business rejection (HTTP 200 + code 40302): MUST NOT refresh or replay!
      mode = 'biz_40302'
      attempts = 0
      refreshSpy.mockClear()
      await expect(runtime.authenticatedDevicePost('/api/v1/device/hardware/adopt', {})).rejects.toMatchObject({
        code: 'arkme-code-40302',
      })
      expect(refreshSpy).not.toHaveBeenCalled()
      expect(attempts).toBe(1)
    } finally {
      server.close()
    }
  })

  it('#2 (P1): maps real jotmo-device 40901/42900/50001/40307 business errors to clean Chinese and never leaks raw English', async () => {
    let nextCode = 'arkme-code-40901'
    let nextMessage = 'device binding or assignment changed'
    const runtime: CloudDeviceRuntimePort = {
      config: { environment: 'test' },
      requireSession: async () => ({ userId: 1998, accessToken: 'tok' }),
      authenticatedDeviceRead: async () => {
        throw new ArkmePluginError(nextCode, nextMessage, false, 200)
      },
      authenticatedDevicePost: async () => {
        throw new ArkmePluginError(nextCode, nextMessage, false, 200)
      },
      authenticatedAudioPost: async () => ({ auto_summary_enabled: true, push_enabled: true, updated_at: 1 }),
    }
    const svc = new CloudDeviceService(runtime)

    // Real jotmo-device DeviceBindingChanged = 40901 over HTTP 200
    await expect(
      svc.removeHardwareNow({ deviceIds: ['case_e83dc1e2845c'], expectedStates: { case_e83dc1e2845c: { binding_revision: '4' } } }),
    ).rejects.toMatchObject({ message: '设备状态已变化，请刷新设备列表后重试' })

    // Rate limit 42900
    nextCode = 'arkme-code-42900'
    nextMessage = 'case status query rate limit exceeded'
    const ov429 = await svc.getOverview({ refresh: true })
    expect(ov429.cloudError).toBe('查询过于频繁，请稍后再试')

    // Unmapped raw English error must fall back to Chinese, never leak raw English
    nextCode = 'arkme-code-59999'
    nextMessage = 'internal upstream rpc failed'
    const ovRaw = await svc.getOverview({ refresh: true })
    expect(ovRaw.cloudError).toBe('云端设备列表暂时无法刷新')
  })

  it('#3 (P1): SD_CLEAN monitor keeps single open handle across slow-card read timeout and allowReopen=false never reopens CP210x', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'arkme-sd-clean-audit-'))
    tempDirs.push(dir)
    const caseId = 'case_e83dc1e2845c'
    const portInfo: CaseSerialPortInfo = { path: '/dev/cu.usbserial-sdclean', vendorId: '10c4', productId: 'ea60' }
    let openCount = 0
    let statusPolls = 0
    let activeOpId = ''

    const provider: CaseSerialProvider = {
      async list() {
        return [portInfo]
      },
      async open(): Promise<CaseSerialTransport> {
        openCount += 1
        const queue: Buffer[] = []
        let failNextRead = false
        return {
          async write(data) {
            const cmd = (typeof data === 'string' ? data : data.toString('utf8')).trim()
            if (cmd === 'STATUS') {
              queue.push(
                Buffer.from(
                  `CASE: ${JSON.stringify({
                    case_id: caseId,
                    environment: 'test',
                    firmware: '1.3.7',
                    boot_id: 'boot-sd-1',
                    binding_rev: 4,
                    sd_mounted: true,
                    sd_state: 'ready',
                    sd_total_bytes: 16_000_000_000,
                    sd_free_bytes: 15_500_000_000,
                    recorders: [],
                  })}\r\n`,
                ),
              )
            } else if (cmd.startsWith('CASE_PROOF ')) {
              const parts = cmd.split(' ')
              queue.push(
                Buffer.from(
                  `CASE_PROOF: ${JSON.stringify({
                    environment: 'test',
                    device_id: caseId,
                    proof_version: 3,
                    credential_version: 1,
                    proof_ts: Number(parts[4]) || Date.now(),
                    proof_nonce: parts[3] || 'n1',
                    proof_sign: 'sig',
                  })}\r\n`,
                ),
              )
            } else if (cmd.startsWith('SD_CLEAN STATUS ')) {
              statusPolls += 1
              if (statusPolls === 1) {
                // Simulate a slow fragmented FAT32 read timeout on the first poll!
                failNextRead = true
                return
              }
              queue.push(
                Buffer.from(
                  `SD_CLEAN: ${JSON.stringify({ op: activeOpId, state: 'done', removed: 5, failed: 0, freed_bytes: 102400 })}\r\n`,
                ),
              )
            } else if (cmd.startsWith('SD_CLEAN ')) {
              activeOpId = cmd.slice('SD_CLEAN '.length).trim()
              queue.push(
                Buffer.from(
                  `SD_CLEAN: ${JSON.stringify({ op: activeOpId, state: 'running', removed: 0, failed: 0, freed_bytes: 0 })}\r\n`,
                ),
              )
            }
          },
          async readChunk() {
            if (failNextRead) {
              failNextRead = false
              throw new Error('等待充电盒响应超时')
            }
            return queue.shift() ?? Buffer.alloc(0)
          },
          async setSignals() {},
          async flush() {},
          async close() {},
        }
      },
    }

    const owner = new LocalCaseOwner(
      dir,
      {
        deviceEnvironment: () => 'test',
        recordingImportUserId: async () => 1998,
        requestDeviceUsbFirmwarePlan: async () => ({
          case_id: caseId,
          environment: 'test',
          case_ota_proto: 2,
          case: { device_type: 'case', action: 'up_to_date', available: false, image_index: 0 },
          pendants: [],
        }),
        downloadDeviceFirmwareBinary: async () => Buffer.alloc(0),
      },
      provider,
      true,
      'audit-sd-clean',
      { sdCleanPollIntervalMs: 10, statusSettleBudgetMs: 10 },
      new LocalUsbPortLease(),
    )

    await owner.discover()
    const opensBeforeClean = openCount
    const started = await owner.startSdClean(caseId)
    expect(started.state).toBe('running')
    expect(openCount).toBe(opensBeforeClean + 1)

    // While an active monitor is running, polling for a different opId must NEVER return the active op's result or reopen the serial port!
    const activeMismatch = await owner.sdCleanStatus(caseId, 'nonexistent-op', undefined, { allowReopen: false })
    expect(activeMismatch.state).toBe('unconfirmed')
    expect(openCount).toBe(opensBeforeClean + 1)

    // Wait for single-session monitor to tolerate poll #1 timeout and complete on poll #2 WITHOUT reopening CP210x!
    let finalRes = started
    for (let i = 0; i < 30 && !finalRes.settled; i++) {
      await new Promise(r => setTimeout(r, 20))
      finalRes = await owner.sdCleanStatus(caseId, started.opId, undefined, { allowReopen: false })
    }
    expect(finalRes.state).toBe('done')
    expect(finalRes.removed).toBe(5)
    expect(openCount).toBe(opensBeforeClean + 1)

    // Polling with allowReopen: false for an unknown opId MUST NEVER open the serial port!
    const passiveMiss = await owner.sdCleanStatus(caseId, 'nonexistent-op', undefined, { allowReopen: false })
    expect(passiveMiss.state).toBe('unconfirmed')
    expect(openCount).toBe(opensBeforeClean + 1)
  })

  it('#4 (P1) & #9.3 & #9.4 & UX: ignores monotonic stream_ms for speed, fixes unassigned pendant copy, uses clock-skew-invariant age, and avoids duplicate offline prefix', () => {
    // #4: stream_ms is monotonic uptime (not duration) — never display bogus speed when rateBps is null
    const pillNoRate = projectBoxUploadDisplay({
      freshForDisplay: true,
      uploadRunning: true,
      uploadPaused: false,
      uploadAuto: true,
      uploadTask: {
        state: 'sending',
        phase: 'sending',
        queueTotalKnown: true,
        queueBytes: 500_000,
        queueTotalBytes: 1_000_000,
        itemBytes: 500_000,
        itemTotalBytes: 1_000_000,
        streamBytes: 400_000,
        streamMs: 987_921, // boot uptime ms!
        rateBps: null,
        pendingCount: 1,
        blockedCount: 0,
        blockedReason: null,
        retryCount: 0,
        retryInS: null,
        reason: null,
        continuing: false,
      },
      wifiConnected: true,
      wifiConfigured: true,
      wifiInhibited: false,
      sdMounted: true,
      sdWriteBlocked: false,
      sdHealth: 'ok',
      hasActiveLocalUpgrade: false,
      remoteOtaBusy: false,
      cloudUploadingBadge: false,
    })
    expect(pillNoRate.kind).toBe('activity')
    expect(pillNoRate.speedText).toBeNull()

    // #9.4: Cross-boot USB vs cloud arbitration uses displayAgeS (clock-skew invariant):
    // Local Mac clock lags server clock by 10 minutes, yet USB was sampled 2s ago while cloud was reported 40s ago -> USB must win!
    const nowWallMs = 1_750_000_000_000
    const nowMonoMs = 50_000
    const usbParsed = parseCaseStatusJson(
      { case_id: 'case_skew', environment: 'test', boot_id: 'boot-new', seq: 2, wifi_connected: true, wifi_ssid: 'NewNet' },
      [],
      nowWallMs - 2_000,
    )
    const cloudParsed = parseCaseStatusJson(
      { case_id: 'case_skew', environment: 'test', boot_id: 'boot-old', seq: 99, wifi_connected: true, wifi_ssid: 'OldNet' },
      [],
      nowWallMs + 600_000, // Server wall clock ahead by +10 min!
    )
    const eff = selectEffectiveCaseTelemetry(
      { id: 'case_skew', connected: true, sampledAtMillis: nowWallMs - 2_000, updatedAtMillis: nowWallMs - 2_000 } as LocalCaseDevice,
      { parsed: usbParsed, sampledAtMillis: nowWallMs - 2_000 },
      {
        caseId: 'case_skew',
        bindingRevision: '1',
        reportedAtMs: nowWallMs + 600_000,
        serverAgeAtReceiveS: 40,
        conservativeAgeAtReceiveS: 41,
        requestRttS: 1,
        receivedMonotonicMs: nowMonoMs,
        fetchedAtMonotonicMs: nowMonoMs,
        clockJumpPendingRevalidation: false,
        parsed: cloudParsed,
      },
      nowWallMs,
      nowMonoMs,
    )
    expect(eff.channel).toBe('usb_live')
    expect(eff.parsed?.bootId).toBe('boot-new')

    // #9.3 + offline UX copy: unassigned pendant has accurate copy & offline case header does not duplicate "上次更新"
    const overview = projectDeviceCenterOverview({
      accountKey: 'test:1998',
      environment: 'test',
      desktopUsbSupported: true,
      cloudInventory: {
        accountKey: 'test:1998',
        environment: 'test',
        atomic: true,
        snapshotAtMs: nowWallMs,
        fetchedAtMs: nowWallMs,
        boundCases: [
          { deviceId: 'case_90da727096bc', status: 1, boundAt: nowWallMs - 10_000, uploading: false, canUnbind: true, bindingRevision: '1' },
        ],
        hardware: [
          {
            deviceId: 'case_90da727096bc',
            deviceType: 'case',
            status: 1,
            boundAt: nowWallMs - 10_000,
            bindingRevision: '1',
            caseId: null,
            accessGeneration: '0',
            appliedGeneration: '0',
            firmwareVersion: '1.3.7',
          },
          {
            deviceId: '7795917A60FC1699',
            deviceType: 'recorder',
            status: 1,
            boundAt: nowWallMs - 10_000,
            bindingRevision: '4',
            caseId: null,
            accessGeneration: '15',
            appliedGeneration: '15',
            firmwareVersion: '2.5.4',
          },
        ],
        adoptions: [],
      },
      cloudError: null,
      cloudTelemetryByCaseId: new Map([
        [
          'case_90da727096bc',
          {
            caseId: 'case_90da727096bc',
            bindingRevision: '1',
            reportedAtMs: nowWallMs - 420_000,
            serverAgeAtReceiveS: 420,
            conservativeAgeAtReceiveS: 421,
            requestRttS: 1,
            receivedMonotonicMs: nowMonoMs,
            fetchedAtMonotonicMs: nowMonoMs,
            clockJumpPendingRevalidation: false,
            parsed: parseCaseStatusJson({ case_id: 'case_90da727096bc', environment: 'test', boot_id: 'b1', seq: 1 }, [], nowWallMs - 420_000),
          },
        ],
      ]),
      serverTimeMs: nowWallMs,
      syncSettings: null,
      pendingRemovalIds: new Set(),
      localSnapshot: { supported: true, devices: [], cases: [] },
      localLiveParsedByCaseId: new Map(),
      nowWallMs,
      nowMonotonicMs: nowMonoMs,
    })
    expect(overview.unassignedPendants[0]!.statusLabel).toBe('未归属充电盒')
    expect(overview.unassignedPendants[0]!.detailSubtitle).toContain('暂未归属充电盒')
    expect(overview.cases[0]!.connectionCard.title).toBe('上次更新')
    expect(overview.cases[0]!.connectionCard.lastUpdatedLabel).toBe('7 分钟前')
    expect(overview.cases[0]!.connectionCard.lastUpdatedLabel).not.toContain('上次更新')
  })

  it('#5 (P1) & #7 (P2): CloudCaseDetail renders completed receipt + per-pendant results, hides stale failed job when up_to_date, and CaseModalDialog isolates Escape from parent', () => {
    const nowWallMs = 1_750_000_000_000
    const mkLocalCase = (upgradeJob: LocalCaseDevice['upgradeJob']): LocalCaseDevice => ({
      id: 'case_90da727096bc',
      shortId: '96BC',
      name: '充电盒 96BC',
      environment: 'test',
      connected: true,
      firmwareVersion: '1.3.7',
      displayVersion: '1.3.7',
      otaState: 'valid',
      power: { externalPower: true, batteryPct: 90, charging: false, rail: 'host' },
      wifi: { connected: true, configured: true, ssid: 'Office', inhibited: false },
      sd: { mounted: true, state: 'ready', health: 'ok', writeBlocked: false, autoClean: true, totalBytes: 16e9, freeBytes: 15e9, usedBytes: 1e9 },
      syncRunning: false,
      uploadRunning: false,
      uploadPaused: false,
      ownershipWiping: false,
      usbScanPending: false,
      dockedPendants: [
        {
          pendantRef: 'ref-p1',
          shortId: '1699',
          bay: 1,
          firmwareVersion: '2.5.4',
          displayVersion: '2.5.4',
          recoveryMode: false,
          readState: 'saved',
          readReason: null,
          authState: null,
          plan: {
            action: 'up_to_date',
            available: false,
            targetVersion: null,
            targetDisplayVersion: null,
            releaseId: null,
            releaseNotes: null,
            sizeBytes: null,
            reasonCode: null,
          },
          healthWarning: null,
        },
      ],
      firmwarePlan: {
        checkedAtMillis: nowWallMs,
        environment: 'test',
        caseAction: 'up_to_date',
        caseAvailable: false,
        caseCurrentDisplayVersion: '1.3.7',
        caseTargetVersion: null,
        caseTargetDisplayVersion: null,
        caseReleaseId: null,
        caseReleaseNotes: null,
        caseSizeBytes: null,
        caseReasonCode: null,
        hasUpgradeablePendant: false,
        hasRecoveryPendant: false,
        allPendantsUpToDate: true,
        errorMessage: null,
      },
      upgradeJob,
      updatedAtMillis: nowWallMs,
      sampledAtMillis: nowWallMs,
    })

    const renderWithJob = (upgradeJob: LocalCaseDevice['upgradeJob']) => {
      const localCase = mkLocalCase(upgradeJob)
      const ov = projectDeviceCenterOverview({
        accountKey: 'test:1998',
        environment: 'test',
        desktopUsbSupported: true,
        cloudInventory: {
          accountKey: 'test:1998',
          environment: 'test',
          atomic: true,
          snapshotAtMs: nowWallMs,
          fetchedAtMs: nowWallMs,
          boundCases: [{ deviceId: localCase.id, status: 1, boundAt: nowWallMs, uploading: false, canUnbind: true, bindingRevision: '1' }],
          hardware: [
            { deviceId: localCase.id, deviceType: 'case', status: 1, boundAt: nowWallMs, bindingRevision: '1', caseId: null, accessGeneration: '0', appliedGeneration: '0', firmwareVersion: '1.3.7' },
          ],
          adoptions: [],
        },
        cloudError: null,
        cloudTelemetryByCaseId: new Map(),
        serverTimeMs: nowWallMs,
        syncSettings: null,
        pendingRemovalIds: new Set(),
        localSnapshot: { supported: true, devices: [], cases: [localCase], casePortsPresent: true },
        localLiveParsedByCaseId: new Map(),
        nowWallMs,
        nowMonotonicMs: 1000,
      })
      const container = document.createElement('div')
      document.body.appendChild(container)
      const root = createRoot(container)
      act(() => {
        root.render(
          createElement(CloudCaseDetail, {
            accountKey: 'test:1998',
            view: ov.cases[0]!,
            busyAction: '',
            desktopUsbSupported: true,
            onRefreshCloud: () => {},
            onConnectOrRefreshUsb: () => {},
            onStartUpgrade: () => {},
            onExportDiagnostics: () => {},
            onSelectPendant: () => {},
            onAdoptPendant: () => {},
            onRemoveSet: () => {},
          }),
        )
      })
      return { container, unmount: () => act(() => root.unmount()) }
    }

    // 5a. Completed upgrade receipt + per-pendant results MUST render in CloudCaseDetail!
    const completedView = renderWithJob({
      state: 'completed',
      stage: 'done',
      doNotUnplug: false,
      progressPct: 100,
      currentStepLabel: '升级完成',
      detail: '充电盒与在仓吊坠均已升级至最新官方正式版并核验通过。',
      targetCaseDisplayVersion: '1.3.7',
      caseDone: true,
      pendantResults: [
        { pendantRef: 'ref-p1', shortId: '1699', status: 'succeeded', detail: '已升级至 v2.5.4 并核验通过' },
      ],
      startedAtMillis: nowWallMs - 10_000,
      updatedAtMillis: nowWallMs,
      errorCode: null,
    })
    expect(completedView.container.textContent).toContain('升级完成')
    expect(completedView.container.textContent).toContain('吊坠 1699')
    expect(completedView.container.textContent).toContain('已升级至 v2.5.4 并核验通过')
    expect(completedView.container.querySelector('.arkme-case-verified-receipt.is-standalone')).not.toBeNull()
    completedView.unmount()

    // 5c. Pendant-only upgrade confirmation surfaces pendant releaseNotes (and ignores stale case notes when case is up_to_date)
    const baseCase = mkLocalCase(null)
    const frozenPendantOnly = buildFrozenUpgradeConfirmation({
      ...baseCase,
      dockedPendants: [
        {
          ...baseCase.dockedPendants[0]!,
          pendantRef: 'ref-1699',
          shortId: '1699',
          firmwareVersion: '2.5.3',
          displayVersion: '2.5.3',
          plan: {
            action: 'upgrade_uart_runtime',
            available: true,
            targetVersion: '2.5.4',
            targetDisplayVersion: '2.5.4',
            sizeBytes: 16384,
            releaseNotes: '吊坠 2.5.4：优化低功耗录音与蓝牙稳定性',
            reasonCode: null,
          },
        },
      ],
      firmwarePlan: {
        ...baseCase.firmwarePlan!,
        caseAction: 'up_to_date',
        caseAvailable: false,
        caseReleaseNotes: '旧版充电盒说明不应在仅升级吊坠时显示',
        hasUpgradeablePendant: true,
        allPendantsUpToDate: false,
      },
    })
    expect(frozenPendantOnly.targets).toHaveLength(1)
    expect(frozenPendantOnly.releaseNotes).toBe('吊坠 2.5.4：优化低功耗录音与蓝牙稳定性')

    // 5b. Historical failed job MUST be suppressed once case + pendants are up_to_date!
    const staleFailedView = renderWithJob({
      state: 'failed',
      stage: 'error',
      doNotUnplug: false,
      progressPct: 35,
      currentStepLabel: '历史失败任务',
      detail: '昨天网络中断导致升级失败',
      targetCaseDisplayVersion: '1.3.7',
      caseDone: false,
      pendantResults: [],
      startedAtMillis: nowWallMs - 86_400_000,
      updatedAtMillis: nowWallMs - 86_400_000,
      errorCode: 'NETWORK_ERR',
    })
    expect(staleFailedView.container.textContent).not.toContain('历史失败任务')
    expect(staleFailedView.container.textContent).not.toContain('昨天网络中断')
    staleFailedView.unmount()

    // #7: CaseModalDialog intercepts Escape in capture phase so parent panel never closes!
    const parentClose = vi.fn()
    const childClose = vi.fn()
    const onParentKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') parentClose()
    }
    window.addEventListener('keydown', onParentKey)
    const modalContainer = document.createElement('div')
    document.body.appendChild(modalContainer)
    const modalRoot = createRoot(modalContainer)
    try {
      act(() => {
        modalRoot.render(
          createElement(CaseModalDialog, {
            ariaLabel: '测试弹窗',
            title: '测试弹窗',
            busy: false,
            onClose: childClose,
            children: createElement('p', null, 'body'),
          }),
        )
      })
      act(() => {
        window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }))
      })
      expect(childClose).toHaveBeenCalledTimes(1)
      expect(parentClose).not.toHaveBeenCalled()

      // When busy=true, Escape closes NEITHER child NOR parent!
      childClose.mockClear()
      act(() => {
        modalRoot.render(
          createElement(CaseModalDialog, {
            ariaLabel: '测试弹窗',
            title: '测试弹窗',
            busy: true,
            onClose: childClose,
            children: createElement('p', null, 'body'),
          }),
        )
      })
      act(() => {
        window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }))
      })
      expect(childClose).not.toHaveBeenCalled()
      expect(parentClose).not.toHaveBeenCalled()
    } finally {
      act(() => modalRoot.unmount())
      window.removeEventListener('keydown', onParentKey)
    }

    // 4-persona UX polish invariants:
    // (a) Active USB upgrade locks telemetry to usb_live (no cloud flicker mid-upgrade)
    const upgradingCase = mkLocalCase({
      state: 'running',
      stage: 'flashing_pendant',
      doNotUnplug: true,
      progressPct: 45,
      currentStepLabel: '正在升级吊坠',
      detail: '写入中',
      targetCaseDisplayVersion: '1.3.7',
      caseDone: true,
      pendantResults: [],
      startedAtMillis: nowWallMs - 10_000,
      updatedAtMillis: nowWallMs,
      errorCode: null,
    })
    const usbStatus = parseCaseStatusJson({
      case_id: upgradingCase.id,
      boot_id: 'boot-usb',
      seq: 5,
      firmware: '1.3.7',
      wifi_connected: true,
      wifi_ssid: 'Studio_2G',
      recorders: [],
    })!
    const cloudStatus = parseCaseStatusJson({
      case_id: upgradingCase.id,
      boot_id: 'boot-cloud-other',
      seq: 99,
      firmware: '1.3.7',
      wifi_connected: true,
      wifi_ssid: 'OldAP',
      recorders: [],
    })!
    const lockedEff = selectEffectiveCaseTelemetry(
      upgradingCase,
      { parsed: usbStatus, sampledAtMillis: nowWallMs - 20_000 },
      {
        parsed: cloudStatus,
        reportedAtMs: nowWallMs - 2_000,
        serverAgeAtReceiveS: 2,
        conservativeAgeAtReceiveS: 2,
        receivedMonotonicMs: 1000,
        clockJumpPendingRevalidation: false,
      },
      nowWallMs,
      1000,
    )
    expect(lockedEff.channel).toBe('usb_live')
    expect(lockedEff.parsed?.wifiSsid).toBe('Studio_2G')

    // (a2) Codex P2: Stale (>150s) USB telemetry MUST NOT suppress fresh cloud even during an active upgrade!
    const staleUsbEff = selectEffectiveCaseTelemetry(
      upgradingCase,
      { parsed: usbStatus, sampledAtMillis: nowWallMs - 200_000 },
      {
        parsed: cloudStatus,
        reportedAtMs: nowWallMs - 5_000,
        serverAgeAtReceiveS: 5,
        conservativeAgeAtReceiveS: 5,
        receivedMonotonicMs: 1000,
        clockJumpPendingRevalidation: false,
      },
      nowWallMs,
      1000,
    )
    expect(staleUsbEff.channel).toBe('cloud_live')
    expect(staleUsbEff.parsed?.wifiSsid).toBe('OldAP')

    // (b) CaseStorageSheet uses accessible role="switch" (no native square checkbox) and neutral clean button
    const storageHost = document.createElement('div')
    document.body.appendChild(storageHost)
    const storageRoot = createRoot(storageHost)
    try {
      act(() => {
        storageRoot.render(
          createElement(CaseStorageSheet, {
            caseId: upgradingCase.id,
            caseName: '充电盒 96BC',
            storage: {
              label: '已用 230.0 MB / 15.9 GB',
              detail: '已开启上传后自动清理',
              tone: 'ok',
              ratio: 0.02,
              mounted: true,
              health: 'ok',
              writeBlocked: false,
              autoClean: true,
              usedBytes: 230_000_000,
              totalBytes: 15_900_000_000,
              freeBytes: 15_670_000_000,
              canManageUsb: true,
              canToggleAutoClean: true,
              canCleanUploaded: true,
              hint: null,
            },
            pendingSdCleanOpId: null,
            onChanged: () => {},
            onClose: () => {},
          }),
        )
      })
      expect(storageHost.querySelector('input[type="checkbox"]')).toBeNull()
      const sw = storageHost.querySelector('button[role="switch"]')
      expect(sw?.getAttribute('aria-checked')).toBe('true')
      const cleanBtn = storageHost.querySelector('button[aria-label="清理已上传录音"]')
      expect(cleanBtn?.className).not.toContain('arkme-rec-primary')
    } finally {
      act(() => storageRoot.unmount())
    }
  })
})
