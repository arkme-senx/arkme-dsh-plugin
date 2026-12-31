import { describe, expect, it, vi } from 'vitest'
import { createDesktopSystemHardwareBridge } from '../../src/miniapps/system-hardware-host-bridge.js'
import { DESKTOP_MINIAPP_BRIDGE_VERSION, isMiniAppAllOnlyGrantScope } from '../../src/miniapps/types.js'
import { verifyMiniAppSDKTypesUpToDate } from '../../src/miniapps/openapi-sync.js'
import { validateMiniAppManifest } from '../../src/miniapps/validator.js'
import { arkmeHardwareDevicesMiniAppPref } from '../../src/client/hardware-devices-miniapp-pref.js'
import type { ArkmeService } from '../../src/arkme-service.js'
import type { LocalCaseOwner } from '../../src/local-case/owner.js'
import type { LocalRecorderOwner } from '../../src/local-recorder/owner.js'
import type { DeviceCenterOverview } from '../../src/local-device/cloud-contract.js'

function makeOverview(redacted = false): DeviceCenterOverview {
  return {
    accountKey: 'prod:11',
    environment: 'production',
    desktopUsbSupported: true,
    cloudLoaded: true,
    cloudAtomic: true,
    cloudError: null,
    fetchedAtMs: 1735600000000,
    serverTimeMs: 1735600000000,
    summaryBadge: { tone: 'ok', label: '1 套设备' },
    cases: [
      {
        viewKey: 'cloud:case_aabbccddeeff',
        id: 'case_aabbccddeeff',
        shortId: 'EEFF',
        name: '充电盒 EEFF',
        boundInCloud: true,
        ownership: {
          status: 'active',
          boundInCloud: true,
          assignedCaseId: null,
          boundAt: 1735500000000,
          cloudBindingRevision: 'rev-1',
          accessGeneration: '1',
          appliedGeneration: '1',
          canUnbind: true,
        },
        observation: {
          channel: 'usb_live',
          lastObservedAtMs: 1735600000000,
          displayAgeS: 1,
          causalAgeS: 1,
          freshForControl: true,
          freshForDisplay: true,
          clockJumpPendingRevalidation: false,
        },
        authorization: {
          canReadTelemetry: !redacted,
          canControlUsb: !redacted,
          canUpgradeUsb: !redacted,
          canAdopt: !redacted,
          canRemove: true,
          restrictionKind: redacted ? 'environment_mismatch' : 'none',
          restrictionMessage: redacted ? '充电盒环境与登录账号不符' : null,
        },
        operation: {
          upgrading: false,
          doNotUnplug: false,
          syncing: false,
          uploading: false,
          uploadPaused: false,
          ownershipWiping: false,
          pendingCaseVerification: false,
          pendingRemovalReconcile: false,
          usbScanPending: false,
          otaBusyRemote: false,
          preConnectSafetyNotice: null,
        },
        headerSummary: 'USB 已连接',
        headerTone: 'ok',
        connectionCard: {
          tone: 'ok',
          title: 'USB 已连接',
          subtitle: null,
          lastUpdatedLabel: '刚刚',
          canUsbConnect: true,
          usbSafetyWarning: null,
        },
        boxUpload: {
          kind: 'hidden',
          label: '',
          detail: null,
          tone: 'muted',
          percent: null,
          volumeText: null,
          speedText: null,
        },
        wifiRow: {
          label: 'Studio-2.4G',
          detail: null,
          tone: 'ok',
          configured: true,
          connected: true,
          ssid: 'Studio-2.4G',
          canConfigureUsb: true,
          hint: null,
        },
        storageRow: {
          label: '128 MB / 4 GB',
          detail: null,
          tone: 'ok',
          ratio: 0.03,
          mounted: true,
          health: 'ok',
          writeBlocked: false,
          autoClean: true,
          usedBytes: 128 * 1024 * 1024,
          totalBytes: 4 * 1024 * 1024 * 1024,
          freeBytes: 3968 * 1024 * 1024,
          canManageUsb: true,
          canToggleAutoClean: true,
          canCleanUploaded: true,
          hint: null,
        },
        powerRow: {
          label: '外接电源供电',
          detail: null,
          tone: 'ok',
          ratio: null,
          lowBatteryBanner: null,
        },
        boundPendants: [],
        pendingAdoptions: [],
        extraDockedPendants: [],
        pendantSectionNotice: null,
        pendantBadBlockNotice: null,
        about: {
          serial: 'case_aabbccddeeff',
          firmwareVersionLabel: 'v1.3.9',
          firmwareStatusLabel: null,
          firmwareTone: 'ok',
          environmentLabel: '生产环境',
          sanitizedStatusItems: [],
        },
        canRemoveSet: true,
        removeSetTargetIds: ['case_aabbccddeeff'],
        removeSetExpectedStates: { case_aabbccddeeff: { binding_revision: 'rev-1' } },
        removeSetBlockedReason: null,
        removeSetHasActiveTransfer: false,
        localCase: null,
      },
    ],
    unassignedPendants: [],
    directRecorders: [],
    casePortsPresent: true,
    recorderPortsPresent: false,
    recoveryPortsPresent: false,
    syncSettings: { autoSummaryEnabled: true, pushEnabled: false, updatedAt: 1735600000000 },
  }
}

describe('Desktop Hardware Devices System MiniApp (system:hardware.devices)', () => {
  it('advertises bridge 2.17.0, keeps sdk-types in sync, and gates system:hardware.devices', () => {
    expect(DESKTOP_MINIAPP_BRIDGE_VERSION).toBe('2.17.0')
    expect(isMiniAppAllOnlyGrantScope('system:hardware.devices')).toBe(true)
    expect(verifyMiniAppSDKTypesUpToDate().ok).toBe(true)

    const manifest = {
      format: 'arkme-miniapp',
      format_version: 2,
      name: '我的设备',
      version: '1.0.0',
      min_bridge_version: '2.17.0',
      description: '官方我的设备系统小程序',
      entry: 'index.html',
      icon: 'icon.png',
      age_rating: '4+',
      allowed_external_urls: [],
      display: {
        theme: 'auto',
        layout: 'responsive',
        ui_kit: 'arkme-v1',
        boot_cache: 'swr',
        navigation_title: '我的设备',
      },
      permissions: [
        { scope: 'system:hardware.devices', required: true, default_range: 'all', reason: '管理个人录音硬件' },
      ],
    }

    const communityCheck = validateMiniAppManifest(manifest)
    expect(communityCheck.errors.length).toBeGreaterThan(0)

    const systemCheck = validateMiniAppManifest(manifest, { allowSystemScopes: true })
    expect(systemCheck.errors).toEqual([])
  })

  it('enforces zero-auto-open CP210x, telemetryRedacted isolation, and op_id single-flight', async () => {
    const discoverCase = vi.fn().mockResolvedValue({ supported: true, cases: [], discovered: 0 })
    const discoverRecorder = vi.fn().mockResolvedValue({ supported: true, devices: [], cases: [] })
    const snapshotRecorder = vi.fn().mockResolvedValue({ supported: true, devices: [], cases: [] })
    const setSyncSettings = vi.fn().mockResolvedValue({ autoSummaryEnabled: false, pushEnabled: false, updatedAt: 1 })
    let redactedFlag = false
    const getOverview = vi.fn().mockImplementation(async () => makeOverview(redactedFlag))

    const mockService = {
      cloudDevices: {
        getOverview,
        setSyncSettings,
      },
    } as unknown as ArkmeService

    const bridge = createDesktopSystemHardwareBridge({
      service: mockService,
      environment: 'prod',
      getLocalHardwareOwners: () => ({
        localCase: { discover: discoverCase } as unknown as LocalCaseOwner,
        localRecorder: { discover: discoverRecorder, snapshot: snapshotRecorder } as unknown as LocalRecorderOwner,
      }),
    })

    // Passive snapshot MUST NOT open serial port
    const snap1 = await bridge.getSnapshot({ refresh: true, probeUsb: false })
    expect(discoverCase).not.toHaveBeenCalled()
    expect(discoverRecorder).not.toHaveBeenCalled()
    expect(snap1.generation).toBe(1)

    // Explicit usb.probe opens serial port via LocalCaseOwner
    const ac = new AbortController()
    await bridge.invoke({ action: 'usb.probe', payload: {}, opId: 'probe-1' }, ac.signal)
    expect(discoverCase).toHaveBeenCalledTimes(1)

    // Redacted device MUST hide Wi-Fi SSID, SD capacity, and firmware version
    redactedFlag = true
    const snapRedacted = await bridge.getSnapshot({ refresh: true, probeUsb: false })
    const sets = snapRedacted.sets as Array<Record<string, unknown>>
    expect(sets[0].telemetry_redacted).toBe(true)
    expect(sets[0].wifi).toBeNull()
    expect(sets[0].storage).toBeNull()
    expect((sets[0].firmware as Record<string, unknown>).display_version).toBeNull()

    // Closed action allowlist rejects arbitrary commands
    await expect(
      bridge.invoke({ action: 'raw.serial.write', payload: {} }),
    ).rejects.toThrow(/暂不支持/)

    // Native flow directive returns structured handoff
    const flowRes = await bridge.invoke({
      action: 'host.open_native_flow',
      payload: { flow: 'legacy_recorder_workspace', recorder_id: 'rec-1' },
    })
    expect(flowRes.hardwareNativeFlow).toEqual({
      flow: 'legacy_recorder_workspace',
      recorderId: 'rec-1',
    })
  })

  it('prevents unhandledRejection on failing op_id, isolates op_id per account, preserves pending_reconcile, and enforces doNotUnplug/user guards (R1 F1-F9)', async () => {
    const unhandled: unknown[] = []
    const onUnhandled = (reason: unknown) => { unhandled.push(reason) }
    process.on('unhandledRejection', onUnhandled)
    try {
      let activeUid: number | null = 11
      const discoverCase = vi.fn().mockResolvedValue({ supported: true, cases: [], discovered: 0 })
      const discoverRecorder = vi.fn().mockResolvedValue({ supported: true, devices: [], cases: [] })
      const snapshotRecorder = vi.fn().mockResolvedValue({ supported: true, devices: [], cases: [] })
      const removeHardwareNow = vi.fn().mockResolvedValue({
        outcome: 'pending_reconcile',
        message: '请求已发出但未收到云端回执，请刷新核对',
        deviceIds: ['case_aabbccddeeff'],
      })
      let hasDoNotUnplug = false
      let jobState: 'none' | 'running_cancellable' | 'do_not_unplug' = 'none'
      const cancelActive = vi.fn()
      const exportDiagnostics = vi.fn().mockResolvedValue({
        exportedAtIso: '2026-12-31T10:00:00.000Z',
        caseId: 'case_aabbccddeeff',
        sanitized: true,
      })
      const caseSnapshot = vi.fn().mockImplementation(async () => ({
        cases:
          hasDoNotUnplug || jobState === 'do_not_unplug'
            ? [{ id: 'case_aabbccddeeff', upgradeJob: { state: 'running', doNotUnplug: true } }]
            : jobState === 'running_cancellable'
              ? [{ id: 'case_aabbccddeeff', upgradeJob: { state: 'running', doNotUnplug: false } }]
              : [],
      }))

      const mockService = {
        cloudDevices: {
          getOverview: vi.fn().mockImplementation(async () => ({
            ...makeOverview(false),
            accountKey: `prod:${activeUid}`,
          })),
          removeHardwareNow,
        },
      } as unknown as ArkmeService

      // 1. Failing op_id call when localCase is missing MUST NOT emit unhandledRejection (R1 F1)
      const bridgeNoUsb = createDesktopSystemHardwareBridge({
        service: mockService,
        environment: 'prod',
        getActiveUserId: () => activeUid,
        getLocalHardwareOwners: () => ({}),
      })
      await expect(
        bridgeNoUsb.invoke({ action: 'case.wifi.scan', payload: { case_id: 'case_1' }, opId: 'scan-fail-1', expectedUserId: 11 }),
      ).rejects.toThrow(/暂不可用/)
      await new Promise((r) => setTimeout(r, 20))
      expect(unhandled).toEqual([])

      // 2. Full bridge checks: probe_usb without AbortSignal still probes localRecorder (R1 F5),
      //    device.remove preserves pending_reconcile (R1 F2), empty case_id rejected on firmware.start (R1 F9),
      //    doNotUnplug blocks switch_to_legacy_ui (R1 F7), and account mismatch throws account_changed (R1 F6)
      const bridge = createDesktopSystemHardwareBridge({
        service: mockService,
        environment: 'prod',
        getActiveUserId: () => activeUid,
        getLocalHardwareOwners: () => ({
          localCase: { discover: discoverCase, snapshot: caseSnapshot, cancelActive, exportDiagnostics } as unknown as LocalCaseOwner,
          localRecorder: { discover: discoverRecorder, snapshot: snapshotRecorder } as unknown as LocalRecorderOwner,
        }),
      })

      await bridge.getSnapshot({ refresh: true, probeUsb: true, expectedUserId: 11 })
      expect(discoverCase).toHaveBeenCalledTimes(1)
      expect(discoverRecorder).toHaveBeenCalledTimes(1)

      const removeOut = await bridge.invoke({
        action: 'device.remove',
        payload: { device_ids: ['case_aabbccddeeff'] },
        opId: 'rm-1',
        expectedUserId: 11,
      })
      expect(removeOut.data.ok).toBe(false)
      expect(removeOut.data.outcome).toBe('pending_reconcile')
      expect(removeOut.data.unconfirmed).toBe(true)
      expect(removeOut.data.pending_reconcile).toBe(true)

      await expect(
        bridge.invoke({ action: 'firmware.start', payload: {}, expectedUserId: 11 }),
      ).rejects.toThrow(/缺少充电盒标识/)

      // Unimplemented sheet aliases removed from desktop ALLOWED_NATIVE_FLOWS (R1 F4)
      await expect(
        bridge.invoke({ action: 'host.open_native_flow', payload: { flow: 'case_wifi_sheet', case_id: 'case_1' }, expectedUserId: 11 }),
      ).rejects.toThrow(/不支持的原生子流程/)

      hasDoNotUnplug = true
      await expect(
        bridge.invoke({ action: 'host.open_native_flow', payload: { flow: 'switch_to_legacy_ui' }, expectedUserId: 11 }),
      ).rejects.toThrow(/请勿拔线/)
      // firmware.cancel during doNotUnplug MUST NOT abort flashing (R2 F1/F5)
      const cancelBlocked = await bridge.invoke({
        action: 'firmware.cancel',
        payload: { job_id: 'usb-ota:case_aabbccddeeff' },
        expectedUserId: 11,
      })
      expect(cancelBlocked.data.ok).toBe(false)
      expect(cancelActive).not.toHaveBeenCalled()
      hasDoNotUnplug = false

      // firmware.cancel with no active job returns ok: false without calling cancelActive
      jobState = 'none'
      const cancelIdle = await bridge.invoke({
        action: 'firmware.cancel',
        payload: { job_id: 'usb-ota:case_aabbccddeeff' },
        expectedUserId: 11,
      })
      expect(cancelIdle.data.ok).toBe(false)
      expect(cancelActive).not.toHaveBeenCalled()

      // diagnostics.copy returns sanitized JSON text (R2 F4/F5)
      const diagRes = await bridge.invoke({
        action: 'diagnostics.copy',
        payload: { target_id: 'case_aabbccddeeff' },
        expectedUserId: 11,
      })
      expect(diagRes.data.ok).toBe(true)
      expect(String(diagRes.data.diagnostics_text)).toContain('case_aabbccddeeff')

      // Logout (activeUid === null) MUST fail-closed with account_changed (R2 F3)
      activeUid = null
      await expect(
        bridge.getSnapshot({ refresh: false, probeUsb: false, expectedUserId: 11 }),
      ).rejects.toMatchObject({ code: 'account_changed' })

      // Account switch must fail closed with account_changed (R1 F6)
      activeUid = 22
      await expect(
        bridge.getSnapshot({ refresh: false, probeUsb: false, expectedUserId: 11 }),
      ).rejects.toMatchObject({ code: 'account_changed' })
    } finally {
      process.off('unhandledRejection', onUnhandled)
    }
  })

  it('defaults Phase 1 parallel toggle to false and switches reversibly per account', () => {
    arkmeHardwareDevicesMiniAppPref.resetForTest()
    expect(arkmeHardwareDevicesMiniAppPref.isEnabled('prod:11')).toBe(false)
    arkmeHardwareDevicesMiniAppPref.setEnabled('prod:11', true)
    expect(arkmeHardwareDevicesMiniAppPref.isEnabled('prod:11')).toBe(true)
    expect(arkmeHardwareDevicesMiniAppPref.isEnabled('prod:22')).toBe(false)
    arkmeHardwareDevicesMiniAppPref.setEnabled('prod:11', false)
    expect(arkmeHardwareDevicesMiniAppPref.isEnabled('prod:11')).toBe(false)
  })
})
