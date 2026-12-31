// @vitest-environment jsdom
import { act, create, type ReactTestRenderer } from 'react-test-renderer'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => ({ call: vi.fn() }))
vi.mock('../src/client/api.js', () => ({ callArkme: mocks.call }))

import { LocalRecorderPanel } from '../src/client/recordings/LocalRecorderEntry.js'
import type { DeviceCenterOverview } from '../src/local-device/cloud-contract.js'
import { projectDeviceCenterOverview } from '../src/local-device/projection.js'
import { parseCaseStatusJson } from '../src/local-case/uart-client.js'

let renderer: ReactTestRenderer | undefined

afterEach(async () => {
  await act(async () => renderer?.unmount())
  vi.useRealTimers()
})

beforeEach(() => {
  vi.useFakeTimers()
  mocks.call.mockReset()
})

function buildSampleOverview(): DeviceCenterOverview {
  const now = 1_750_000_000_000
  const caseId = 'case_e83dc1e3f37c'
  const recId = 'AABBCCDDEEFF1234'
  const parsed = parseCaseStatusJson({
    case_id: caseId,
    environment: 'production',
    boot_id: 'boot_9',
    seq: 12,
    firmware: '1.4.2',
    external_power: true,
    charging: true,
    battery_pct: 78,
    battery_mv: 4135,
    rail: 'usb',
    wifi_connected: true,
    wifi_configured: true,
    wifi_ssid: 'Jotmo-Office',
    sd_mounted: true,
    sd_health: 'ok',
    sd_auto_clean: true,
    sd_total_bytes: 32_000_000_000,
    sd_free_bytes: 28_000_000_000,
    upload_running: true,
    upload_task: {
      phase: 'sending',
      recorder: recId,
      queue_total_known: true,
      item_bytes: 4_500_000,
      item_total_bytes: 10_000_000,
      rate_bps: 350_000,
    },
    recorders: [{ serial: recId, usb_live: true, bay: 1, firmware_version: '2.3.1' }],
  }, [], now - 2_000)

  return projectDeviceCenterOverview({
    accountKey: 'prod:42',
    environment: 'production',
    nowWallMs: now,
    nowMonotonicMs: 20_000,
    desktopUsbSupported: true,
    cloudInventory: {
      accountKey: 'production:42',
      environment: 'production',
      atomic: true,
      snapshotAtMs: now,
      fetchedAtMs: now,
      boundCases: [{ deviceId: caseId, status: 1, boundAt: 1000, uploading: true, canUnbind: false, bindingRevision: '3' }],
      hardware: [
        { deviceId: caseId, deviceType: 'case', status: 1, boundAt: 1000, bindingRevision: '3', caseId: null, accessGeneration: '1', appliedGeneration: '1', firmwareVersion: '1.4.2' },
        { deviceId: recId, deviceType: 'recorder', status: 1, boundAt: 1000, bindingRevision: '4', caseId, accessGeneration: '2', appliedGeneration: '2', firmwareVersion: '2.3.1' },
      ],
      adoptions: [{ recorderId: '1122334455667788', caseId, expiresAt: now + 300_000 }],
    },
    cloudError: null,
    serverTimeMs: now,
    cloudTelemetryByCaseId: new Map([
      [caseId, {
        caseId,
        bindingRevision: '3',
        reportedAtMs: now - 2_000,
        serverAgeAtReceiveS: 2,
        conservativeAgeAtReceiveS: 3,
        requestRttS: 1,
        receivedMonotonicMs: 20_000,
        fetchedAtMonotonicMs: 20_000,
        clockJumpPendingRevalidation: false,
        parsed,
      }],
    ]),
    pendingRemovalIds: new Set(),
    localSnapshot: { supported: true, devices: [], cases: [], casePortsPresent: false },
    localLiveParsedByCaseId: new Map(),
    syncSettings: { autoSummaryEnabled: true, pushEnabled: false, updatedAt: now },
  })
}

const nodeText = (node: unknown): string => {
  if (typeof node === 'string' || typeof node === 'number') return String(node)
  if (Array.isArray(node)) return node.map(nodeText).join('')
  if (node && typeof node === 'object' && 'children' in node) return nodeText((node as { children: unknown }).children)
  return ''
}

const findButton = (label: string) =>
  renderer!.root.findAllByType('button').find(node => node.props['aria-label'] === label || nodeText(node) === label)!

describe('Stage 1 Cloud Device Center & iOS v3.2 Entity-Proximity UI', () => {
  it('immediately displays cloud-bound charging cases, nested pendants, liquid upload pill, and pre-connect safety notice with zero USB attached', async () => {
    const sample = buildSampleOverview()
    mocks.call.mockImplementation(async (operation: string) => {
      if (operation === 'devices.hardware.overview') return sample
      if (operation === 'devices.hardware.adopt') {
        return { deviceId: '1122334455667788', caseId: 'case_e83dc1e3f37c', caseOnline: true, message: '已添加到当前账号', overview: sample }
      }
      if (operation === 'devices.hardware.remove-now') {
        return { outcome: 'removed', deviceIds: ['case_e83dc1e3f37c', 'AABBCCDDEEFF1234'], message: '已移除这套设备', overview: sample }
      }
      if (operation === 'devices.sync-settings.set') {
        return { autoSummaryEnabled: false, pushEnabled: false, updatedAt: Date.now() }
      }
      return sample
    })

    await act(async () => {
      renderer = create(
        <LocalRecorderPanel
          accountKey="prod:42"
          mediaPath="/arkme-self/api/media"
          onClose={() => {}}
          onShowImports={() => {}}
        />,
      )
    })

    const ui = JSON.stringify(renderer!.toJSON())
    // No blank empty modal! Cloud-bound case & pendant show up immediately without USB.
    expect(ui).toContain('充电盒 F37C')
    expect(ui).toContain('吊坠 1234')
    expect(ui).toContain('正在通过 Wi-Fi 上传')
    expect(ui).toContain('上传中 45%')
    expect(ui).toContain('Jotmo-Office')
    expect(ui).toContain('充电中')
    expect(ui).toContain('发现新吊坠 7788')
    // Pre-connect USB safety warning because charging case is actively uploading via Wi-Fi
    expect(ui).toContain('可能会中断本次上传')
    // Strictly ZERO leaked technical details
    expect(ui).not.toContain('4135')
    expect(ui).not.toContain('boot_9')
    expect(ui).not.toContain('CHARGE_V')

    // Adopt pending pendant
    await act(async () => { findButton('添加 7788').props.onClick() })
    expect(mocks.call).toHaveBeenCalledWith(
      'devices.hardware.adopt',
      expect.objectContaining({ caseId: 'case_e83dc1e3f37c', recorderId: '1122334455667788' }),
      expect.any(AbortSignal),
    )

    // Remove device set requires explicit confirmation modal & passes frozen expectedStates
    await act(async () => { findButton('移除这套设备').props.onClick() })
    expect(JSON.stringify(renderer!.toJSON())).toContain('确认移除这套设备')
    await act(async () => { findButton('确认移除').props.onClick() })
    expect(mocks.call).toHaveBeenCalledWith(
      'devices.hardware.remove-now',
      expect.objectContaining({
        deviceIds: ['case_e83dc1e3f37c', 'AABBCCDDEEFF1234'],
        expectedStates: {
          case_e83dc1e3f37c: { binding_revision: '3' },
          AABBCCDDEEFF1234: { binding_revision: '4', case_id: 'case_e83dc1e3f37c', access_generation: '2' },
        },
      }),
      expect.any(AbortSignal),
    )

    // Navigate to Pendant Detail View & verify about section (ZERO raw 16-hex serial exposure!)
    const pendantBtn = renderer!.root.findAllByType('button').find(b => nodeText(b).includes('吊坠 1234') && b.props.className?.includes('arkme-rail-subitem'))!
    await act(async () => { pendantBtn.props.onClick() })
    const pendantUi = JSON.stringify(renderer!.toJSON())
    expect(pendantUi).toContain('吊坠 1234')
    expect(pendantUi).toContain('移除这颗吊坠')
    expect(pendantUi).not.toContain('AABBCCDDEEFF1234')

    // Navigate to Sync Settings & toggle auto-summary (zero time_zone sent)
    const settingsBtn = renderer!.root.findAllByType('button').find(b => nodeText(b).includes('自动整理与同步提醒'))!
    await act(async () => { settingsBtn.props.onClick() })
    const toggleSwitch = renderer!.root.findAllByType('button').find(b => b.props.role === 'switch')!
    await act(async () => { toggleSwitch.props.onClick() })
    expect(mocks.call).toHaveBeenCalledWith(
      'devices.sync-settings.set',
      { autoSummaryEnabled: false },
      expect.any(AbortSignal),
    )
  })

  it('opens Stage 2 Wi-Fi & Storage sheets on USB-connected case with 4-AP warning and zero-clean iOS copy', async () => {
    const sample = buildSampleOverview()
    // Attach connected USB localCase so Wi-Fi & Storage USB controls are enabled
    sample.cases[0]!.wifiRow.canConfigureUsb = true
    sample.cases[0]!.storageRow.canManageUsb = true
    sample.cases[0]!.storageRow.canToggleAutoClean = true
    sample.cases[0]!.storageRow.canCleanUploaded = true
    sample.cases[0]!.storageRow.autoClean = true

    mocks.call.mockImplementation(async (operation: string) => {
      if (operation === 'devices.hardware.overview') return sample
      if (operation === 'recorders.local.case.wifi.list') {
        return {
          savedNetworks: [
            { ssid: 'AP1', rawName: 'AP1', isOpen: false, openSuffixAmbiguous: false },
            { ssid: 'AP2', rawName: 'AP2', isOpen: false, openSuffixAmbiguous: false },
            { ssid: 'AP3', rawName: 'AP3', isOpen: false, openSuffixAmbiguous: false },
            { ssid: 'AP4', rawName: 'AP4', isOpen: true, openSuffixAmbiguous: true },
          ],
          connectedSsid: 'AP1',
        }
      }
      if (operation === 'recorders.local.case.wifi.scan') {
        return { networks: [{ ssid: 'New24G', rssi: -50, auth: 'WPA2', isOpen: false }], deferredLowBattery: false }
      }
      if (operation === 'recorders.local.case.sd.clean') {
        return {
          opId: 'pc_test_1',
          state: 'done',
          removed: 0,
          failed: 0,
          freedBytes: 0,
          reason: null,
          message: '暂无可清理的已上传录音；系统数据和未上传的录音也会计入已用空间。',
          settled: true,
        }
      }
      return sample
    })

    await act(async () => {
      renderer = create(
        <LocalRecorderPanel
          accountKey="prod:42"
          mediaPath="/arkme-self/api/media"
          onClose={() => {}}
          onShowImports={() => {}}
        />,
      )
    })

    // Click Wi-Fi row -> opens CaseWifiSheet passively (ZERO auto wifi.list on mount!), then explicit load shows 4/4 & eviction warning
    const wifiRowBtn = renderer!.root.findAllByType('button').find(b => nodeText(b).includes('Wi-Fi') && b.props.className?.includes('arkme-entity-row'))!
    await act(async () => { wifiRowBtn.props.onClick() })
    expect(mocks.call.mock.calls.filter(([op]) => op === 'recorders.local.case.wifi.list')).toHaveLength(0)
    expect(JSON.stringify(renderer!.toJSON())).toContain('2.4GHz')
    await act(async () => { findButton('读取已保存网络').props.onClick() })
    await act(async () => { findButton('扫描附近网络').props.onClick() })
    const pickNet = renderer!.root.findAllByType('button').find(b => nodeText(b).includes('New24G'))!
    await act(async () => { pickNet.props.onClick() })
    expect(JSON.stringify(renderer!.toJSON())).toContain('替换最早保存的网络')
    await act(async () => { findButton('完成').props.onClick() })

    // Click Storage row -> opens CaseStorageSheet, triggers SD_CLEAN and shows exact iOS zero-clean copy
    const storageRowBtn = renderer!.root.findAllByType('button').find(b => nodeText(b).includes('存储空间') && b.props.className?.includes('arkme-entity-row'))!
    await act(async () => { storageRowBtn.props.onClick() })
    const sheetJson = JSON.stringify(renderer!.toJSON())
    expect(sheetJson).not.toContain('格式化')
    await act(async () => { findButton('清理已上传录音').props.onClick() })
    expect(JSON.stringify(renderer!.toJSON())).toContain('暂无可清理的已上传录音；系统数据和未上传的录音也会计入已用空间。')
  })

  it('P0 (#1): auto-closes removal confirmation modal if 5s poll replaces target case or changes bound pendants', async () => {
    const now = 1_750_000_000_000
    const caseA = 'case_aaaaaaaa1111'
    const caseB = 'case_bbbbbbbb2222'
    const buildTwoCaseOverview = (includeA: boolean, extraPendantOnA = false): DeviceCenterOverview =>
      projectDeviceCenterOverview({
        accountKey: 'prod:42',
        environment: 'production',
        nowWallMs: now,
        nowMonotonicMs: 20_000,
        desktopUsbSupported: true,
        cloudInventory: {
          accountKey: 'production:42',
          environment: 'production',
          atomic: true,
          snapshotAtMs: now,
          fetchedAtMs: now,
          boundCases: [
            ...(includeA ? [{ deviceId: caseA, status: 1, boundAt: 1, uploading: false, canUnbind: true, bindingRevision: '1' }] : []),
            { deviceId: caseB, status: 1, boundAt: 2, uploading: false, canUnbind: true, bindingRevision: '2' },
          ],
          hardware: [
            ...(includeA ? [{ deviceId: caseA, deviceType: 'case' as const, status: 1, boundAt: 1, bindingRevision: '1', caseId: null, accessGeneration: '1', appliedGeneration: '1', firmwareVersion: '1.4.2' }] : []),
            ...(includeA && extraPendantOnA ? [{ deviceId: 'AABBCCDDEEFF9999', deviceType: 'recorder' as const, status: 1, boundAt: 3, bindingRevision: '5', caseId: caseA, accessGeneration: '1', appliedGeneration: '1', firmwareVersion: '2.3.1' }] : []),
            { deviceId: caseB, deviceType: 'case' as const, status: 1, boundAt: 2, bindingRevision: '2', caseId: null, accessGeneration: '1', appliedGeneration: '1', firmwareVersion: '1.4.2' },
          ],
          adoptions: [],
        },
        cloudError: null,
        serverTimeMs: now,
        cloudTelemetryByCaseId: new Map(),
        pendingRemovalIds: new Set(),
        localSnapshot: { supported: true, devices: [], cases: [], casePortsPresent: false },
        localLiveParsedByCaseId: new Map(),
        syncSettings: null,
      })

    let pollCount = 0
    mocks.call.mockImplementation(async (operation: string) => {
      if (operation === 'devices.hardware.overview') {
        pollCount += 1
        if (pollCount === 1) return buildTwoCaseOverview(true, false)
        if (pollCount === 2) return buildTwoCaseOverview(true, true) // New pendant added to Case A!
        return buildTwoCaseOverview(false, false) // Case A removed remotely -> view falls back to Case B!
      }
      return {}
    })

    await act(async () => {
      renderer = create(
        <LocalRecorderPanel accountKey="prod:42" mediaPath="/arkme-self/api/media" onClose={() => {}} onShowImports={() => {}} />,
      )
    })

    // Open remove confirm for Case A
    await act(async () => { findButton('移除这套设备').props.onClick() })
    expect(JSON.stringify(renderer!.toJSON())).toContain('确认移除这套设备 · 充电盒 1111')

    // Advance 5s poll: new pendant added to Case A -> modal MUST auto-close!
    await act(async () => { await vi.advanceTimersByTimeAsync(5100) })
    expect(JSON.stringify(renderer!.toJSON())).not.toContain('确认移除这套设备 · 充电盒 1111')

    // Open remove confirm for Case A again, then Case A disappears on next 5s poll (falling back to Case B)
    await act(async () => { findButton('移除这套设备').props.onClick() })
    expect(JSON.stringify(renderer!.toJSON())).toContain('确认移除这套设备 · 充电盒 1111')
    await act(async () => { await vi.advanceTimersByTimeAsync(5100) })
    // CloudCaseDetail remounted with key=cloud:caseB -> modal MUST be closed & remove-now NEVER called for Case B!
    expect(JSON.stringify(renderer!.toJSON())).not.toContain('确认移除这套设备')
    expect(mocks.call.mock.calls.filter(([op]) => op === 'devices.hardware.remove-now')).toHaveLength(0)
  })

  it('#6: logged-in Device Center exposes full V2 recorder workspace (recording selection, sync/stop, pagination, batch import)', async () => {
    const now = 1_750_000_000_000
    const recDevId = 'a'.repeat(64)
    const makeRec = (id: string, ts: number) => ({
      id,
      sessionId: 1,
      startAtMillis: ts,
      durationMillis: 60_000,
      complete: true,
      endReason: 'normal',
      info: {
        audioBytes: 1_920_000,
        cachedDurationMillis: 60_000,
        endAtMillis: ts + 60_000,
        firmwareVersion: '1.0.0',
        gainStartDb: 0,
        gainChanges: 0,
        crcVerified: true,
      },
    })
    const initialDevice = {
      id: recDevId,
      name: '即我录音器 V2',
      connected: true,
      usbMode: 'legacy_v2_sync' as const,
      updatedAtMillis: 12345,
      recordingCount: 3,
      recordings: [makeRec('rec-1', now - 120_000), makeRec('rec-2', now - 60_000)],
      storage: { status: 'ready' as const, totalBytes: 10_000_000, usedBytes: 2_000_000, remainingBytes: 8_000_000 },
    }
    const overviewWithV2 = projectDeviceCenterOverview({
      accountKey: 'prod:42',
      environment: 'production',
      nowWallMs: now,
      nowMonotonicMs: 20_000,
      desktopUsbSupported: true,
      cloudInventory: {
        accountKey: 'production:42',
        environment: 'production',
        atomic: true,
        snapshotAtMs: now,
        fetchedAtMs: now,
        boundCases: [],
        hardware: [],
        adoptions: [],
      },
      cloudError: null,
      serverTimeMs: now,
      cloudTelemetryByCaseId: new Map(),
      pendingRemovalIds: new Set(),
      localSnapshot: { supported: true, devices: [initialDevice], cases: [], recorderPortsPresent: true },
      localLiveParsedByCaseId: new Map(),
      syncSettings: null,
    })

    const onImportsAccepted = vi.fn()
    mocks.call.mockImplementation(async (operation: string) => {
      if (operation === 'devices.hardware.overview') return overviewWithV2
      if (operation === 'recorders.local.recordings') {
        return { revision: 12345, items: [makeRec('rec-3', now - 10_000)] }
      }
      if (operation === 'recorders.local.sync') {
        return {
          supported: true,
          devices: [{ ...initialDevice, job: { state: 'syncing', blocks: 1, detail: '正在读取录音 (50%)' } }],
        }
      }
      if (operation === 'recorders.local.import-batch') {
        return {
          accepted: [
            { recordingId: 'rec-1', startAtMillis: now - 120_000, job: { id: 'j1' } },
            { recordingId: 'rec-2', startAtMillis: now - 60_000, job: { id: 'j2' } },
          ],
          failed: [],
        }
      }
      return overviewWithV2
    })

    await act(async () => {
      renderer = create(
        <LocalRecorderPanel
          accountKey="prod:42"
          mediaPath="/arkme-self/api/media"
          onClose={() => {}}
          onShowImports={() => {}}
          onImportsAccepted={onImportsAccepted}
        />,
      )
    })

    // Both recordings, sync button, batch import, and Load More MUST be reachable in logged-in mode!
    const rec2Btn = renderer!.root.findAllByType('button').find(b => b.props['data-recording-id'] === 'rec-2')
    expect(rec2Btn).toBeDefined()
    await act(async () => { rec2Btn!.props.onClick() })

    // Load more pagination appends rec-3 and shows it in the reachable list!
    await act(async () => { findButton('加载更多录音').props.onClick() })
    expect(renderer!.root.findAllByType('button').some(b => b.props['data-recording-id'] === 'rec-3')).toBe(true)

    // Select 2 recordings and trigger batch import!
    const checkboxes = renderer!.root.findAllByType('input').filter(i => i.props.type === 'checkbox')
    expect(checkboxes.length).toBeGreaterThanOrEqual(2)
    await act(async () => { checkboxes[0]!.props.onChange({ target: { checked: true } }) })
    await act(async () => { checkboxes[1]!.props.onChange({ target: { checked: true } }) })
    const batchBtn = renderer!.root.findAllByType('button').find(b => nodeText(b).includes('批量导入 (2)'))!
    await act(async () => { batchBtn.props.onClick() })
    expect(mocks.call).toHaveBeenCalledWith(
      'recorders.local.import-batch',
      expect.objectContaining({ deviceId: recDevId }),
      expect.any(AbortSignal),
    )
    expect(onImportsAccepted).toHaveBeenCalledWith([now - 120_000, now - 60_000])

    // Sync button is reachable and triggers recorders.local.sync
    await act(async () => { findButton('同步新增录音').props.onClick() })
    expect(mocks.call).toHaveBeenCalledWith('recorders.local.sync', { deviceId: recDevId }, expect.any(AbortSignal))
    expect(JSON.stringify(renderer!.toJSON())).toContain('停止同步')

    // Codex P1: Re-discovering the SAME connected V2 recorder MUST preserve batch selection & active recording!
    const cbsAfter = renderer!.root.findAllByType('input').filter(i => i.props.type === 'checkbox')
    await act(async () => { cbsAfter[0]!.props.onChange({ target: { checked: true } }) })
    expect(renderer!.root.findAllByType('button').some(b => nodeText(b).includes('批量导入 (1)'))).toBe(true)
    mocks.call.mockImplementation(async (operation: string) => {
      if (operation === 'recorders.local.discover') {
        return {
          supported: true,
          devices: overviewWithV2.directRecorders,
          cases: [],
          recorderPortsPresent: true,
        }
      }
      return overviewWithV2
    })
    await act(async () => { findButton('查找设备').props.onClick() })
    expect(renderer!.root.findAllByType('button').some(b => nodeText(b).includes('批量导入 (1)'))).toBe(true)
  })

  it('Codex P1: manual switch during async discover wins and connected restricted case is not misreported as unplugged', async () => {
    const now = 1_750_000_000_000
    const caseA = 'case_aaaaaaaa1111'
    const caseB = 'case_bbbbbbbb2222'
    const restrictedLocalCase = {
      id: caseA,
      shortId: '1111',
      name: '充电盒 1111',
      connected: true,
      portLabel: '/dev/cu.usbserial-1',
      environment: 'test' as const,
      firmwareVersion: null,
      displayVersion: null,
      otaState: 'unknown' as const,
      fwUartFrame: false,
      bootId: null,
      telemetryRedacted: true,
      power: { externalPower: null, batteryPct: null, batteryMv: null, charging: null, rail: null },
      wifi: { connected: null, configured: null, ssid: null },
      sd: { mounted: null, state: null, health: null, totalBytes: null, freeBytes: null },
      dockedPendants: [],
      firmwarePlan: {
        checkedAtMillis: now,
        environment: 'test' as const,
        caseAction: 'unavailable' as const,
        caseAvailable: false,
        caseCurrentDisplayVersion: null,
        caseTargetVersion: null,
        caseTargetDisplayVersion: null,
        caseReleaseId: null,
        caseReleaseNotes: null,
        caseReasonCode: 'env_mismatch',
        hasUpgradeablePendant: false,
        hasRecoveryPendant: false,
        allPendantsUpToDate: false,
        errorMessage: '环境不匹配，请切换对应环境后重试',
      },
      upgradeJob: null,
      updatedAtMillis: now,
    }
    const buildOverview = (withRestricted: boolean): DeviceCenterOverview =>
      projectDeviceCenterOverview({
        accountKey: 'prod:42',
        environment: 'production',
        nowWallMs: now,
        nowMonotonicMs: 20_000,
        desktopUsbSupported: true,
        cloudInventory: {
          accountKey: 'production:42',
          environment: 'production',
          atomic: true,
          snapshotAtMs: now,
          fetchedAtMs: now,
          boundCases: [
            { deviceId: caseA, status: 1, boundAt: 1, uploading: false, canUnbind: true, bindingRevision: '1' },
            { deviceId: caseB, status: 1, boundAt: 2, uploading: false, canUnbind: true, bindingRevision: '2' },
          ],
          hardware: [
            { deviceId: caseA, deviceType: 'case', status: 1, boundAt: 1, bindingRevision: '1', caseId: null, accessGeneration: '1', appliedGeneration: '1', firmwareVersion: '1.3.7' },
            { deviceId: caseB, deviceType: 'case', status: 1, boundAt: 2, bindingRevision: '2', caseId: null, accessGeneration: '1', appliedGeneration: '1', firmwareVersion: '1.3.7' },
          ],
          adoptions: [],
        },
        cloudError: null,
        serverTimeMs: now,
        cloudTelemetryByCaseId: new Map(),
        pendingRemovalIds: new Set(),
        localSnapshot: { supported: true, devices: [], cases: withRestricted ? [restrictedLocalCase] : [], casePortsPresent: withRestricted },
        localLiveParsedByCaseId: new Map(),
        syncSettings: null,
      })

    let resolveDiscover!: (value: unknown) => void
    let restrictedDiscovered = false
    mocks.call.mockImplementation(async (operation: string) => {
      if (operation === 'recorders.local.discover') {
        return await new Promise(resolve => {
          resolveDiscover = (v: unknown) => {
            restrictedDiscovered = true
            resolve(v)
          }
        })
      }
      return buildOverview(restrictedDiscovered)
    })

    await act(async () => {
      renderer = create(
        <LocalRecorderPanel
          accountKey="prod:42"
          mediaPath="/arkme-self/api/media"
          onClose={() => {}}
          onShowImports={() => {}}
        />,
      )
    })

    // 1) Click Connect USB on caseA, then user manually switches to caseB BEFORE discover finishes -> caseB MUST NOT be overwritten!
    await act(async () => { findButton('连接 USB').props.onClick() })
    const caseBBtn = renderer!.root.findAllByType('button').find(b => nodeText(b).includes('充电盒 2222') && b.props.className?.includes('arkme-rail-item'))!
    await act(async () => { caseBBtn.props.onClick() })
    await act(async () => {
      resolveDiscover({ supported: true, devices: [], cases: [restrictedLocalCase], casePortsPresent: true })
    })
    const uiAfterManual = JSON.stringify(renderer!.toJSON())
    expect(uiAfterManual).toContain('case_bbbbbbbb2222')
    expect(uiAfterManual).not.toContain('请确认 USB 数据线已插牢')

    // 2) Click Connect USB on caseA without manual switch -> routes to restricted card instead of falsely claiming cable unplugged!
    const caseABtn = renderer!.root.findAllByType('button').find(b => nodeText(b).includes('充电盒 1111') && b.props.className?.includes('arkme-rail-item') && !b.props.className?.includes('is-selected'))!
    await act(async () => { caseABtn.props.onClick() })
    await act(async () => { findButton('连接 USB').props.onClick() })
    await act(async () => {
      resolveDiscover({ supported: true, devices: [], cases: [restrictedLocalCase], casePortsPresent: true })
    })
    const uiAfterRestricted = JSON.stringify(renderer!.toJSON())
    expect(uiAfterRestricted).not.toContain('请确认 USB 数据线已插牢')
    expect(uiAfterRestricted).toContain('环境不匹配')
  })

  it('displays fused USB 直连 bound pendant and supports sync, time sync, and double-confirmed space reclamation', async () => {
    const now = 1_767_139_200_000
    const caseId = 'case_112233445566'
    const recId = '94FD7F7E57BACD2A'
    const directOverview = projectDeviceCenterOverview({
      accountKey: 'prod:11',
      environment: 'production',
      nowWallMs: now,
      nowMonotonicMs: 20_000,
      desktopUsbSupported: true,
      cloudInventory: {
        accountKey: 'production:11',
        environment: 'production',
        atomic: true,
        snapshotAtMs: now,
        fetchedAtMs: now,
        boundCases: [{ deviceId: caseId, status: 1, boundAt: 1000, uploading: false, canUnbind: true, bindingRevision: '1' }],
        hardware: [
          { deviceId: caseId, deviceType: 'case', status: 1, boundAt: 1000, bindingRevision: '1', caseId: null, accessGeneration: '1', appliedGeneration: '1', firmwareVersion: '1.4.2' },
          { deviceId: recId, deviceType: 'recorder', status: 1, boundAt: 1000, bindingRevision: '2', caseId, accessGeneration: '2', appliedGeneration: '2', firmwareVersion: '2.5.6' },
        ],
        adoptions: [],
      },
      cloudError: null,
      serverTimeMs: now,
      cloudTelemetryByCaseId: new Map(),
      pendingRemovalIds: new Set(),
      localSnapshot: {
        supported: true,
        recorderPortsPresent: true,
        presentRecorderSerials: [recId],
        pendantUsbBySerial: {
          [recId]: {
            recorderId: recId,
            portPresent: true,
            firmwareVersion: '2.5.6',
            storage: {
              status: 'ready',
              totalBytes: 517_808_128,
              usedBytes: 480_080_000,
              remainingBytes: 37_728_128,
              remainingSeconds: 1800,
              generation: 2,
            },
            sync: {
              recorderId: recId,
              state: 'completed',
              detail: '全部 3 段已入云转写，可按需释放吊坠空间',
              mirroredBlocks: 10,
              totalBlocks: 10,
              mirroredBytes: 10 * 262144,
              totalBytes: 10 * 262144,
              bytesPerSec: null,
              capturesTotal: 3,
              capturesUploaded: 3,
              capturesSkipped: 0,
              capturesFailed: 0,
              reclaimableBlocks: 10,
              reclaimableBytes: 10 * 262144,
              updatedAtMs: now,
            },
            updatedAtMs: now,
          },
        },
        devices: [],
        cases: [],
      },
      localLiveParsedByCaseId: new Map(),
      syncSettings: null,
    })

    const invokedOps: Array<{ op: string; params: Record<string, unknown> }> = []
    mocks.call.mockImplementation(async (operation: string, params: Record<string, unknown>) => {
      invokedOps.push({ op: operation, params })
      if (operation === 'devices.hardware.overview') return directOverview
      if (operation === 'recorders.local.pendant.sync') {
        return { supported: true, devices: [], cases: [], presentRecorderSerials: [recId] }
      }
      if (operation === 'recorders.local.pendant.sync-time') {
        return { serverTimeMs: now, snapshot: { supported: true, devices: [], cases: [], presentRecorderSerials: [recId] } }
      }
      if (operation === 'recorders.local.pendant.reclaim') {
        return { acceptedBlocks: 10, reclaimedBlocks: 10, snapshot: { supported: true, devices: [], cases: [], presentRecorderSerials: [recId] } }
      }
      return directOverview
    })

    await act(async () => {
      renderer = create(
        <LocalRecorderPanel
          accountKey="prod:11"
          mediaPath="/arkme-self/api/media"
          onClose={() => {}}
          onShowImports={() => {}}
        />,
      )
    })

    // Rail shows fused pendant with USB 直连
    const pendantRailBtn = renderer!.root.findAllByType('button').find(b => nodeText(b).includes('吊坠 CD2A') && nodeText(b).includes('USB 直连'))!
    expect(pendantRailBtn).toBeTruthy()
    await act(async () => { pendantRailBtn.props.onClick() })

    const detailJson = JSON.stringify(renderer!.toJSON())
    expect(detailJson).toContain('电脑 USB 直连同步')
    expect(detailJson).toContain('吊坠存储空间')
    // Must NEVER leak full 16-hex serial in UI copy/about
    expect(detailJson).not.toContain(recId)

    // 1. Trigger sync & upload
    await act(async () => { findButton('一键同步并上传云端').props.onClick() })
    expect(invokedOps.some(e => e.op === 'recorders.local.pendant.sync' && e.params.recorderId === recId)).toBe(true)

    // 2. Trigger time sync
    await act(async () => { findButton('校准设备时间').props.onClick() })
    expect(invokedOps.some(e => e.op === 'recorders.local.pendant.sync-time' && e.params.recorderId === recId)).toBe(true)

    // 3. Reclaim requires double-confirmation modal (clicking button alone does NOT fire reclaim RPC!)
    await act(async () => { findButton('释放吊坠空间').props.onClick() })
    expect(invokedOps.some(e => e.op === 'recorders.local.pendant.reclaim')).toBe(false)
    await act(async () => { findButton('确认释放空间').props.onClick() })
    expect(invokedOps.some(e => e.op === 'recorders.local.pendant.reclaim' && e.params.recorderId === recId)).toBe(true)
  })
})
