// @vitest-environment jsdom
import { act, create, type ReactTestInstance, type ReactTestRenderer } from 'react-test-renderer'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
const mocks = vi.hoisted(() => ({ call: vi.fn() }))
vi.mock('../src/client/api.js', () => ({ callArkme: mocks.call }))
import { LocalRecorderPanel } from '../src/client/recordings/LocalRecorderEntry.js'
import type { LocalCaseDevice } from '../src/local-case/contract.js'
import type { LocalRecorderSnapshot } from '../src/local-recorder/contract.js'

let renderer: ReactTestRenderer | undefined
afterEach(async () => {
  await act(async () => renderer?.unmount())
  vi.useRealTimers()
})

const sampleCase = (overrides: Partial<LocalCaseDevice> = {}): LocalCaseDevice => ({
  id: 'case_e83dc1e3f37c',
  shortId: 'F37C',
  name: '充电盒 F37C',
  connected: true,
  portLabel: 'usbserial-1110',
  environment: 'production',
  firmwareVersion: 'engineering',
  displayVersion: null,
  otaState: 'unknown',
  fwUartFrame: false,
  bootId: 'boot_1',
  power: { externalPower: true, batteryPct: 84, batteryMv: 4120, charging: true, rail: 'usb' },
  wifi: { connected: true, configured: true, ssid: 'OfficeWifi' },
  sd: { mounted: true, state: 'ready', health: 'ok', totalBytes: 32_000_000_000, freeBytes: 24_000_000_000 },
  syncRunning: false,
  uploadRunning: false,
  uploadPaused: false,
  ownershipWiping: false,
  dockedPendants: [
    {
      pendantRef: 'ref_cd2a_opaque01',
      shortId: 'CD2A',
      usbLive: true,
      bay: 1,
      firmwareVersion: '2.1.0',
      displayVersion: '2.1.0',
      recoveryMode: false,
      readState: 'ok',
      readReason: null,
      plan: { action: 'blocked_by_case', available: true, targetVersion: '2.3.1', targetDisplayVersion: '2.3.1', reasonCode: null },
    },
    {
      pendantRef: 'ref_fdcc_opaque02',
      shortId: 'FDCC',
      usbLive: true,
      bay: 2,
      firmwareVersion: null,
      displayVersion: null,
      recoveryMode: true,
      readState: null,
      readReason: null,
      plan: { action: 'recovery_required', available: false, targetVersion: null, targetDisplayVersion: null, reasonCode: 'recovery_mode' },
    },
  ],
  firmwarePlan: {
    checkedAtMillis: 1_700_000_000_000,
    environment: 'production',
    caseAction: 'require_rom_probe',
    caseAvailable: true,
    caseCurrentDisplayVersion: null,
    caseTargetVersion: '1.4.2',
    caseTargetDisplayVersion: '1.4.2',
    caseReleaseId: 'rel_142',
    caseReleaseNotes: null,
    caseReasonCode: null,
    hasUpgradeablePendant: true,
    hasRecoveryPendant: true,
    allPendantsUpToDate: false,
    errorMessage: null,
  },
  upgradeJob: null,
  updatedAtMillis: 1_700_000_000_000,
  ...overrides,
})

const caseSnapshot = (overrides: Partial<LocalCaseDevice> = {}): LocalRecorderSnapshot => ({
  supported: true,
  devices: [],
  cases: [sampleCase(overrides)],
})

const findButton = (label: string) =>
  renderer!.root.findAllByType('button').find(node => node.props['aria-label'] === label || node.children.join('') === label)!

beforeEach(() => {
  vi.useFakeTimers()
  mocks.call.mockReset()
})

describe('LocalRecorderPanel charging case & docked pendants workspace', () => {
  it('renders User-11 engineering case + docked pendants with safe version copy, triggers one-click USB upgrade, refresh, and sanitized diagnostics export', async () => {
    const snap = caseSnapshot()
    mocks.call.mockImplementation(async operation => {
      if (operation === 'recorders.local.case.diagnostics') {
        return { exportedAtIso: '2026-12-23T00:00:00Z', caseId: 'case_e83dc1e3f37c' }
      }
      return snap
    })
    await act(async () => {
      renderer = create(<LocalRecorderPanel mediaPath="/arkme-self/api/media" onClose={() => {}} onShowImports={() => {}} />)
    })

    const json = JSON.stringify(renderer!.toJSON())
    expect(json).toContain('充电盒 F37C')
    expect(json).toContain('生产环境')
    expect(json).toContain('早期工程版本')
    expect(json).toContain('CD2A')
    expect(json).toContain('FDCC')
    expect(json).toContain('恢复模式')
    expect(json).not.toContain('CHARGE_V0_2')
    expect(json).not.toContain('CHARGE_V1_3')
    expect(json).not.toContain('v13-dev')
    expect(json).not.toContain('/Users/')

    // Verify internal firmware enums (sd.state / pendant.readReason) are mapped cleanly to Chinese copy
    await act(async () => {
      renderer!.update(
        <LocalRecorderPanel mediaPath="/arkme-self/api/media" onClose={() => {}} onShowImports={() => {}} />,
      )
    })
    mocks.call.mockResolvedValueOnce(
      caseSnapshot({
        sd: { mounted: false, state: 'no_card', health: 'ok', totalBytes: null, freeBytes: null },
        dockedPendants: [
          {
            pendantRef: 'ref_cd2a_opaque01',
            shortId: 'CD2A',
            usbLive: true,
            bay: 1,
            firmwareVersion: null,
            displayVersion: null,
            recoveryMode: false,
            readState: 'retry',
            readReason: 'usb_error',
            plan: null,
          },
        ],
      }),
    )
    await act(async () => {
      await renderer?.unmount()
      renderer = create(<LocalRecorderPanel mediaPath="/arkme-self/api/media" onClose={() => {}} onShowImports={() => {}} />)
    })
    const mappedUi = JSON.stringify(renderer!.toJSON())
    expect(mappedUi).toContain('未检测到存储卡')
    expect(mappedUi).toContain('触点连接不稳定')
    expect(mappedUi).not.toContain('no_card')
    expect(mappedUi).not.toContain('usb_error')

    // Restore original snapshot for action button checks
    mocks.call.mockImplementation(async operation => {
      if (operation === 'recorders.local.case.diagnostics') {
        return { exportedAtIso: '2026-12-23T00:00:00Z', caseId: 'case_e83dc1e3f37c' }
      }
      return snap
    })
    await act(async () => {
      await renderer?.unmount()
      renderer = create(<LocalRecorderPanel mediaPath="/arkme-self/api/media" onClose={() => {}} onShowImports={() => {}} />)
    })

    await act(async () => { findButton('刷新状态').props.onClick() })
    expect(mocks.call).toHaveBeenCalledWith('recorders.local.case.refresh', { caseId: 'case_e83dc1e3f37c' }, expect.any(AbortSignal))

    await act(async () => { findButton('一键升级至最新固件').props.onClick() })
    expect(JSON.stringify(renderer!.toJSON())).toContain('确认开始升级')
    await act(async () => { findButton('确认开始升级').props.onClick() })
    expect(mocks.call).toHaveBeenCalledWith(
      'recorders.local.case.upgrade',
      expect.objectContaining({
        caseId: 'case_e83dc1e3f37c',
        confirmedTargets: expect.objectContaining({
          caseAction: 'require_rom_probe',
          caseTargetVersion: '1.4.2',
        }),
      }),
      expect.any(AbortSignal),
    )

    await act(async () => { findButton('导出诊断').props.onClick() })
    expect(mocks.call).toHaveBeenCalledWith('recorders.local.case.diagnostics', { caseId: 'case_e83dc1e3f37c' }, expect.any(AbortSignal))
  })

  it('shows do-not-unplug warning, distinct blocked/unconfirmed pendant labels, honest up-to-date notice when pendants are blocked, and mobile-OTA notice for MP cases', async () => {
    mocks.call.mockResolvedValue(
      caseSnapshot({
        upgradeJob: {
          state: 'running',
          stage: 'flashing_case',
          doNotUnplug: true,
          progressPct: 45,
          currentStepLabel: '正在写入充电盒固件',
          detail: '正在写入非活动 OTA 槽位，写入完成后自动核验 MD5…',
          targetCaseDisplayVersion: '1.4.2',
          caseDone: false,
          pendantResults: [
            { pendantRef: 'ref_cd2a_opaque01', shortId: 'CD2A', status: 'blocked', detail: '通道暂不可用' },
            { pendantRef: 'ref_fdcc_opaque02', shortId: 'FDCC', status: 'unconfirmed', detail: '重启后暂未重新识别' },
          ],
          startedAtMillis: 1_700_000_000_000,
          updatedAtMillis: 1_700_000_005_000,
          errorCode: null,
        },
      }),
    )
    await act(async () => {
      renderer = create(<LocalRecorderPanel mediaPath="/arkme-self/api/media" onClose={() => {}} onShowImports={() => {}} />)
    })
    const runningText = JSON.stringify(renderer!.toJSON())
    expect(runningText).toContain('升级进行中，请勿拔出 USB 数据线或断开电源')
    expect(runningText).toContain('暂未升级')
    expect(runningText).toContain('待重新核对')
    // Progress is expressed once by the stepper/progress bar; no dead "正在升级…" button competes with it.
    expect(findButton('正在升级…')).toBeUndefined()
    expect(runningText).toContain('正在升级至最新正式版')
    expect(runningText).toContain('升级中，请勿拔线')

    // Case up_to_date with allPendantsUpToDate=false MUST NOT claim "当前已是最新正式版固件" / "均无需更新"!
    await act(async () => renderer?.unmount())
    mocks.call.mockResolvedValue(
      caseSnapshot({
        firmwarePlan: {
          checkedAtMillis: 1_700_000_000_000,
          environment: 'production',
          caseAction: 'up_to_date',
          caseAvailable: false,
          caseCurrentDisplayVersion: '1.4.2',
          caseTargetVersion: null,
          caseTargetDisplayVersion: null,
          caseReleaseId: null,
          caseReleaseNotes: null,
          caseReasonCode: null,
          hasUpgradeablePendant: false,
          hasRecoveryPendant: true,
          allPendantsUpToDate: false,
          errorMessage: null,
        },
      }),
    )
    await act(async () => {
      renderer = create(<LocalRecorderPanel mediaPath="/arkme-self/api/media" onClose={() => {}} onShowImports={() => {}} />)
    })
    const partialText = JSON.stringify(renderer!.toJSON())
    expect(partialText).toContain('充电盒已是最新，部分在仓吊坠暂不可升级或待核对')
    expect(partialText).not.toContain('当前已是最新正式版固件')

    await act(async () => renderer?.unmount())
    mocks.call.mockResolvedValue(
      caseSnapshot({
        firmwarePlan: {
          checkedAtMillis: 1_700_000_000_000,
          environment: 'production',
          caseAction: 'require_mobile_ota_first',
          caseAvailable: false,
          caseCurrentDisplayVersion: '1.3.0',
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
      }),
    )
    await act(async () => {
      renderer = create(<LocalRecorderPanel mediaPath="/arkme-self/api/media" onClose={() => {}} onShowImports={() => {}} />)
    })
    const mpText = JSON.stringify(renderer!.toJSON())
    expect(mpText).toContain('请通过即我手机 App 更新充电盒')
    expect(mpText).not.toContain('再使用电脑端 USB 升级')
    // Not upgradeable over USB: no dead primary button, the copy carries the next step instead.
    expect(findButton('一键升级至最新固件')).toBeUndefined()

    // Post-commit outcome unknown MUST keep do-not-unplug banner AND disable direct retry button!
    await act(async () => renderer?.unmount())
    mocks.call.mockResolvedValue(
      caseSnapshot({
        firmwarePlan: {
          checkedAtMillis: 1_700_000_000_000,
          environment: 'production',
          caseAction: 'up_to_date',
          caseAvailable: false,
          caseCurrentDisplayVersion: '1.4.2',
          caseTargetVersion: null,
          caseTargetDisplayVersion: null,
          caseReleaseId: null,
          caseReleaseNotes: null,
          caseReasonCode: null,
          hasUpgradeablePendant: true,
          hasRecoveryPendant: false,
          allPendantsUpToDate: false,
          errorMessage: null,
        },
        upgradeJob: {
          state: 'blocked',
          stage: 'verifying_pendant',
          doNotUnplug: true,
          progressPct: 80,
          currentStepLabel: '吊坠 CD2A 刷写结果待确认',
          detail: '吊坠提交指令已送达充电盒，但串口连接中断，请保持在仓供电后刷新复核。',
          targetCaseDisplayVersion: '1.4.2',
          caseDone: true,
          pendantResults: [
            { pendantRef: 'ref_cd2a_opaque01', shortId: 'CD2A', status: 'unconfirmed', detail: '刷写结果待确认', errorCode: 'PENDANT_COMMIT_OUTCOME_UNKNOWN' },
          ],
          startedAtMillis: 1_700_000_000_000,
          updatedAtMillis: 1_700_000_005_000,
          errorCode: 'PENDANT_COMMIT_OUTCOME_UNKNOWN',
        },
      }),
    )
    await act(async () => {
      renderer = create(<LocalRecorderPanel mediaPath="/arkme-self/api/media" onClose={() => {}} onShowImports={() => {}} />)
    })
    const unknownText = JSON.stringify(renderer!.toJSON())
    expect(unknownText).toContain('升级进行中，请勿拔出 USB 数据线或断开电源')
    expect(findButton('一键升级在仓吊坠').props.disabled).toBe(true)
  })

  it('does NOT auto-open CP210x serial port when casePortsPresent=true (prevents macOS ESP32-S3 reset); explicit click triggers discover', async () => {
    const disconnectedSnap: LocalRecorderSnapshot = {
      ...caseSnapshot({ connected: false, wifi: { connected: false, configured: true, ssid: null } }),
      casePortsPresent: true,
    }
    const reconnectedSnap: LocalRecorderSnapshot = {
      ...caseSnapshot({ connected: true, wifi: { connected: false, configured: true, ssid: null } }),
      casePortsPresent: true,
    }
    mocks.call.mockImplementation(async operation => {
      if (operation === 'recorders.local.discover') return reconnectedSnap
      return disconnectedSnap
    })
    await act(async () => {
      renderer = create(<LocalRecorderPanel mediaPath="/arkme-self/api/media" onClose={() => {}} onShowImports={() => {}} />)
    })
    expect(mocks.call.mock.calls.map(c => c[0])).toEqual(['recorders.local.snapshot'])
    // User explicitly clicks 查找设备 -> now discover runs cleanly and connects
    await act(async () => {
      findButton('查找设备').props.onClick()
    })
    const ops = mocks.call.mock.calls.map(c => c[0])
    expect(ops).toEqual(['recorders.local.snapshot', 'recorders.local.discover'])
    const uiText = JSON.stringify(renderer!.toJSON())
    expect(uiText).toContain('USB 已连接')
    expect(uiText).toContain('未连接 Wi-Fi')
    expect(uiText).toContain('已保存网络')
    // Never expose raw millivolts/volts in main status UI
    expect(uiText).not.toContain('4.12 V')
    expect(uiText).not.toContain('4120')
  })

  it('renders unified verified completion receipt without stale progress bar or disabled upgrade CTA when fully up to date', async () => {
    mocks.call.mockResolvedValue(
      caseSnapshot({
        displayVersion: '1.3.6',
        firmwareVersion: '1.3.6',
        otaState: 'valid',
        sd: { mounted: true, state: 'mounted', health: 'degraded', totalBytes: 15_670_000_000, freeBytes: 10_840_000_000 },
        dockedPendants: [],
        firmwarePlan: {
          checkedAtMillis: 1_700_000_000_000,
          environment: 'test',
          caseAction: 'up_to_date',
          caseAvailable: false,
          caseCurrentDisplayVersion: '1.3.6',
          caseTargetVersion: null,
          caseTargetDisplayVersion: null,
          caseReleaseId: null,
          caseReleaseNotes: null,
          caseReasonCode: null,
          hasUpgradeablePendant: false,
          hasRecoveryPendant: false,
          allPendantsUpToDate: true,
          errorMessage: null,
        },
        upgradeJob: {
          state: 'completed',
          stage: 'done',
          doNotUnplug: false,
          progressPct: 100,
          currentStepLabel: '已升级至最新正式版',
          detail: '充电盒与在仓吊坠均已升级至最新官方正式版并核验通过。',
          targetCaseDisplayVersion: '1.3.6',
          caseDone: true,
          pendantResults: [],
          startedAtMillis: 1_700_000_000_000,
          updatedAtMillis: 1_700_000_005_000,
          errorCode: null,
        },
      }),
    )
    await act(async () => {
      renderer = create(<LocalRecorderPanel mediaPath="/arkme-self/api/media" onClose={() => {}} onShowImports={() => {}} />)
    })
    const uiText = JSON.stringify(renderer!.toJSON())
    expect(uiText).toContain('当前已是最新正式版固件')
    expect(uiText).toContain('v1.3.6')
    expect(uiText).toContain('充电盒已升级至最新官方正式版并核验通过。')
    expect(uiText).toContain('/ 15.7 GB')
    expect(uiText).toContain('未放入吊坠')
    expect(uiText).not.toContain('progressbar')
    expect(findButton('一键升级至最新固件')).toBeUndefined()
  })

  it('renders honest restricted state for telemetryRedacted cross-env/auth blocked cases without fabricating empty bays or old firmware', async () => {
    mocks.call.mockResolvedValue(
      caseSnapshot({
        id: 'case_90da727096bc',
        shortId: '96BC',
        name: '充电盒 96BC',
        environment: 'test',
        firmwareVersion: null,
        displayVersion: null,
        power: { externalPower: null, batteryPct: null, batteryMv: null, charging: null, rail: null },
        wifi: { connected: null, configured: null, ssid: null },
        sd: { mounted: null, state: null, health: null, totalBytes: null, freeBytes: null },
        telemetryRedacted: true,
        usbScanPending: false,
        dockedPendants: [],
        firmwarePlan: {
          checkedAtMillis: 1_700_000_000_000,
          environment: 'test',
          caseAction: 'unavailable',
          caseAvailable: false,
          caseCurrentDisplayVersion: null,
          caseTargetVersion: null,
          caseTargetDisplayVersion: null,
          caseReleaseId: null,
          caseReleaseNotes: null,
          caseReasonCode: 'case-environment-mismatch',
          hasUpgradeablePendant: false,
          hasRecoveryPendant: false,
          allPendantsUpToDate: false,
          errorMessage: '当前充电盒运行在测试环境，与当前即我登录环境（生产环境）不一致，已拦截操作以防跨环境误刷',
        },
      }),
    )
    await act(async () => {
      renderer = create(<LocalRecorderPanel mediaPath="/arkme-self/api/media" onClose={() => {}} onShowImports={() => {}} />)
    })
    const uiText = JSON.stringify(renderer!.toJSON())
    expect(uiText).toContain('当前运行环境不一致，已拦截操作')
    expect(uiText).toContain('出于隔离保护未读取在仓吊坠')
    expect(uiText).toContain('暂未读取')
    expect(uiText).not.toContain('0 个在仓吊坠')
    expect(uiText).not.toContain('未放入吊坠')
    expect(uiText).not.toContain('当前未检测到在仓吊坠')
    expect(uiText).not.toContain('供电状态正常')
    expect(uiText).not.toContain('较早固件未上报存储卡详情')
    expect(uiText).not.toContain('后台空闲')
    // Restricted state collapses into one explanation: no telemetry strip, firmware CTA or bay placeholders.
    expect(findButton('一键升级至最新固件')).toBeUndefined()
    expect(uiText).not.toContain('电量与供电')
    expect(uiText).not.toContain('槽位')
    expect(findButton('刷新状态').props.disabled).toBe(false)
    expect(findButton('导出诊断').props.disabled).toBe(false)
  })

  it('maps pendants onto physical bays without claiming unproven bay numbers and keeps unknown telemetry quiet and honest', async () => {
    const textOf = (node: ReactTestInstance | string): string =>
      typeof node === 'string' ? node : node.children.map(child => textOf(child)).join('')
    const bayTexts = () =>
      renderer!.root
        .findAll(node => node.type === 'li' && String(node.props.className ?? '').startsWith('arkme-case-bay '))
        .map(node => textOf(node))
    const pendant = (shortId: string, bay: number | null) => ({
      pendantRef: `ref_${shortId}_opaque`,
      shortId,
      usbLive: true,
      bay,
      firmwareVersion: '2.3.1',
      displayVersion: '2.3.1',
      recoveryMode: false,
      readState: 'ok',
      readReason: null,
      plan: { action: 'up_to_date' as const, available: true, targetVersion: null, targetDisplayVersion: null, reasonCode: null },
    })

    mocks.call.mockResolvedValue(
      caseSnapshot({
        power: { externalPower: null, batteryPct: null, batteryMv: null, charging: null, rail: null },
        dockedPendants: [pendant('B222', 2)],
      }),
    )
    await act(async () => {
      renderer = create(<LocalRecorderPanel mediaPath="/arkme-self/api/media" onClose={() => {}} onShowImports={() => {}} />)
    })
    const known = bayTexts()
    expect(known).toHaveLength(2)
    expect(known[0]).toContain('槽位 1')
    expect(known[0]).toContain('未放入吊坠')
    expect(known[1]).toContain('槽位 2')
    expect(known[1]).toContain('B222')
    const uiText = JSON.stringify(renderer!.toJSON())
    expect(uiText).toContain('当前固件未提供电量信息')
    expect(uiText).not.toContain('供电状态正常')

    // Bay positions unknown (hub boards): pendants fill slots in order and no slot claims a bay number.
    await act(async () => renderer?.unmount())
    mocks.call.mockResolvedValue(caseSnapshot({ dockedPendants: [pendant('N0BA', null)] }))
    await act(async () => {
      renderer = create(<LocalRecorderPanel mediaPath="/arkme-self/api/media" onClose={() => {}} onShowImports={() => {}} />)
    })
    const unknown = bayTexts()
    expect(unknown).toHaveLength(2)
    expect(unknown[0]).toContain('N0BA')
    expect(unknown[1]).toContain('空槽位')
    expect(unknown.join('|')).not.toMatch(/槽位 \d/)
  })

  it('never fabricates empty bays or live activity for identity-only, rail-off and offline cached cases', async () => {
    // Production-locked identity snapshot: storage/network/bays are unobserved, the only action is the mobile app.
    mocks.call.mockResolvedValue(
      caseSnapshot({
        power: { externalPower: true, batteryPct: null, batteryMv: null, charging: null, rail: null },
        wifi: { connected: null, configured: null, ssid: null },
        sd: { mounted: null, state: null, health: null, totalBytes: null, freeBytes: null },
        dockedPendants: [],
        firmwarePlan: {
          checkedAtMillis: 1_700_000_000_000,
          environment: 'production',
          caseAction: 'require_mobile_ota_first',
          caseAvailable: false,
          caseCurrentDisplayVersion: '1.3.0',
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
      }),
    )
    await act(async () => {
      renderer = create(<LocalRecorderPanel mediaPath="/arkme-self/api/media" onClose={() => {}} onShowImports={() => {}} />)
    })
    const mpText = JSON.stringify(renderer!.toJSON())
    expect(mpText).toContain('请通过即我手机 App 更新充电盒')
    expect(mpText).toContain('电脑端仅可读取设备身份')
    expect(mpText).not.toContain('未放入吊坠')
    expect(mpText).not.toContain('较早固件未上报存储卡详情')
    expect(mpText).not.toContain('后台空闲')

    // Pendant rail off (including Mux boards where usb_snapshot_valid=false sets usbScanPending=true):
    // bays are "unpowered", never "empty" or "scanning", and up-to-date case does not misreport ineligible pendants.
    await act(async () => renderer?.unmount())
    mocks.call.mockResolvedValue(
      caseSnapshot({
        power: { externalPower: false, batteryPct: 4, batteryMv: 3300, charging: false, rail: 'off' },
        usbScanPending: true,
        dockedPendants: [],
        firmwarePlan: {
          checkedAtMillis: 1_700_000_000_000,
          environment: 'production',
          caseAction: 'up_to_date',
          caseAvailable: false,
          caseCurrentDisplayVersion: '1.4.2',
          caseTargetVersion: null,
          caseTargetDisplayVersion: null,
          caseReleaseId: null,
          caseReleaseNotes: null,
          caseReasonCode: null,
          hasUpgradeablePendant: false,
          hasRecoveryPendant: false,
          allPendantsUpToDate: false,
          errorMessage: null,
        },
      }),
    )
    await act(async () => {
      renderer = create(<LocalRecorderPanel mediaPath="/arkme-self/api/media" onClose={() => {}} onShowImports={() => {}} />)
    })
    const railText = JSON.stringify(renderer!.toJSON())
    expect(railText).toContain('槽位未供电')
    expect(railText).toContain('暂时无法检测在仓吊坠')
    expect(railText).toContain('充电盒已是最新，槽位未供电暂未核对吊坠')
    expect(railText).not.toContain('未放入吊坠')
    expect(railText).not.toContain('当前未检测到在仓吊坠')
    expect(railText).not.toContain('扫描中')
    expect(railText).not.toContain('部分在仓吊坠暂不可升级或待核对')

    // Offline cached snapshot: no replayed live activity and no unclickable upgrade button; reconnect is primary.
    await act(async () => renderer?.unmount())
    mocks.call.mockResolvedValue(
      caseSnapshot({ connected: false, syncRunning: true, uploadRunning: true, otaState: 'pending_verify', ownershipWiping: true }),
    )
    await act(async () => {
      renderer = create(<LocalRecorderPanel mediaPath="/arkme-self/api/media" onClose={() => {}} onShowImports={() => {}} />)
    })
    const offlineText = JSON.stringify(renderer!.toJSON())
    expect(offlineText).toContain('上次连接时的数据')
    expect(offlineText).toContain('重新连接 USB 后即可一键升级')
    expect(offlineText).not.toContain('充电中')
    expect(offlineText).not.toContain('正在同步吊坠')
    expect(offlineText).not.toContain('请保持供电与 USB 连接约 30 秒')
    expect(offlineText).not.toContain('充电盒正在执行解绑清理')
    expect(findButton('一键升级至最新固件')).toBeUndefined()
    expect(String(findButton('重新连接').props.className)).toContain('arkme-rec-primary')
    expect(findButton('重新连接').props['data-arkme-hover']).toBe('none')

    // Offline early firmware that only reported external power: no replayed supply state, no "电池电量" label.
    await act(async () => renderer?.unmount())
    mocks.call.mockResolvedValue(
      caseSnapshot({ connected: false, power: { externalPower: true, batteryPct: null, batteryMv: null, charging: null, rail: 'host' } }),
    )
    await act(async () => {
      renderer = create(<LocalRecorderPanel mediaPath="/arkme-self/api/media" onClose={() => {}} onShowImports={() => {}} />)
    })
    const offlinePowerText = JSON.stringify(renderer!.toJSON())
    expect(offlinePowerText).not.toContain('外接供电')
    expect(offlinePowerText).not.toContain('电池电量')
    expect(offlinePowerText).toContain('当前固件未提供电量信息')
  })

  it('does not replay a persisted completion receipt once the current snapshot has new work again', async () => {
    const completedJob = {
      state: 'completed' as const,
      stage: 'done' as const,
      doNotUnplug: false,
      progressPct: 100,
      currentStepLabel: '已升级至最新正式版',
      detail: '充电盒与在仓吊坠均已升级至最新官方正式版并核验通过。',
      targetCaseDisplayVersion: '1.4.2',
      caseDone: true,
      pendantResults: [],
      startedAtMillis: 1_700_000_000_000,
      updatedAtMillis: 1_700_000_005_000,
      errorCode: null,
    }
    mocks.call.mockResolvedValue(
      caseSnapshot({
        upgradeJob: completedJob,
        firmwarePlan: {
          checkedAtMillis: 1_700_000_000_000,
          environment: 'production',
          caseAction: 'up_to_date',
          caseAvailable: false,
          caseCurrentDisplayVersion: '1.4.2',
          caseTargetVersion: null,
          caseTargetDisplayVersion: null,
          caseReleaseId: null,
          caseReleaseNotes: null,
          caseReasonCode: null,
          hasUpgradeablePendant: true,
          hasRecoveryPendant: false,
          allPendantsUpToDate: false,
          errorMessage: null,
        },
      }),
    )
    await act(async () => {
      renderer = create(<LocalRecorderPanel mediaPath="/arkme-self/api/media" onClose={() => {}} onShowImports={() => {}} />)
    })
    const text = JSON.stringify(renderer!.toJSON())
    expect(text).toContain('在仓吊坠有可用新固件')
    expect(text).not.toContain('已升级至最新正式版')
    expect(text).not.toContain('progressbar')
    expect(findButton('一键升级在仓吊坠').props['data-arkme-hover']).toBe('none')
  })

  it('renders honest scanning state for usbScanPending (live empty, partial 1/2, offline cached) and shows real status for parked Mux pendants (usbLive=false)', async () => {
    // 1. Live scanning with 0 pendants so far
    mocks.call.mockResolvedValue(
      caseSnapshot({
        connected: true,
        usbScanPending: true,
        dockedPendants: [],
        firmwarePlan: {
          checkedAtMillis: 1_700_000_000_000,
          environment: 'test',
          caseAction: 'up_to_date',
          caseAvailable: false,
          caseCurrentDisplayVersion: '1.3.7',
          caseTargetVersion: null,
          caseTargetDisplayVersion: null,
          caseReleaseId: null,
          caseReleaseNotes: null,
          caseReasonCode: null,
          hasUpgradeablePendant: false,
          hasRecoveryPendant: false,
          allPendantsUpToDate: false,
          errorMessage: null,
        },
      }),
    )
    await act(async () => {
      renderer = create(<LocalRecorderPanel mediaPath="/arkme-self/api/media" onClose={() => {}} onShowImports={() => {}} />)
    })
    const liveScanText = JSON.stringify(renderer!.toJSON())
    expect(liveScanText).toContain('充电盒已是最新，正在扫描在仓吊坠')
    expect(liveScanText).toContain('充电盒正在扫描在仓吊坠')
    expect(liveScanText).not.toContain('未放入吊坠')
    expect(liveScanText).not.toContain('部分在仓吊坠暂不可升级或待核对')

    // 2. Partial scan (1/2) with parked Mux pendant (usbLive=false) & blocked_by_case reasonCodes
    await act(async () => renderer?.unmount())
    mocks.call.mockResolvedValue(
      caseSnapshot({
        connected: true,
        usbScanPending: true,
        dockedPendants: [
          {
            pendantRef: 'ref_1699_opaque',
            shortId: '1699',
            usbLive: false,
            bay: 1,
            firmwareVersion: '2.5.3',
            displayVersion: '2.5.3',
            recoveryMode: false,
            readState: 'pending',
            readReason: null,
            plan: { action: 'up_to_date', available: false, targetVersion: null, targetDisplayVersion: null, reasonCode: null },
          },
          {
            pendantRef: 'ref_cd2a_opaque',
            shortId: 'CD2A',
            usbLive: false,
            bay: 2,
            firmwareVersion: '2.5.2',
            displayVersion: '2.5.2',
            recoveryMode: false,
            readState: 'pending',
            readReason: 'usb_error',
            plan: { action: 'blocked_by_case', available: true, targetVersion: '2.5.3', targetDisplayVersion: '2.5.3', reasonCode: 'case_ota_unconfirmed' },
          },
        ],
      }),
    )
    await act(async () => {
      renderer = create(<LocalRecorderPanel mediaPath="/arkme-self/api/media" onClose={() => {}} onShowImports={() => {}} />)
    })
    const parkedText = JSON.stringify(renderer!.toJSON())
    expect(parkedText).toContain('1699')
    expect(parkedText).toContain('已是最新')
    expect(parkedText).toContain('待充电盒完成确认')
    expect(parkedText).toContain('触点连接不稳定，请重新放好后刷新')
    expect(parkedText).toContain('充电盒仍在扫描其余槽位')
    expect(parkedText).not.toContain('未检测到触点')

    // 3. Offline cached scan-incomplete case MUST NOT claim it is actively scanning
    await act(async () => renderer?.unmount())
    mocks.call.mockResolvedValue(
      caseSnapshot({
        connected: false,
        usbScanPending: true,
        dockedPendants: [],
        firmwarePlan: {
          checkedAtMillis: 1_700_000_000_000,
          environment: 'test',
          caseAction: 'up_to_date',
          caseAvailable: false,
          caseCurrentDisplayVersion: '1.3.7',
          caseTargetVersion: null,
          caseTargetDisplayVersion: null,
          caseReleaseId: null,
          caseReleaseNotes: null,
          caseReasonCode: null,
          hasUpgradeablePendant: false,
          hasRecoveryPendant: false,
          allPendantsUpToDate: false,
          errorMessage: null,
        },
      }),
    )
    await act(async () => {
      renderer = create(<LocalRecorderPanel mediaPath="/arkme-self/api/media" onClose={() => {}} onShowImports={() => {}} />)
    })
    const offlineText = JSON.stringify(renderer!.toJSON())
    expect(offlineText).toContain('充电盒已是最新，上次在仓扫描未完成')
    expect(offlineText).toContain('上次连接时在仓吊坠扫描尚未完成')
    expect(offlineText).not.toContain('正在扫描在仓吊坠')
  })

  it('places firmware & diagnostics in bottom maintenance by default with a hero jump cue, and promotes active/failed/blocked jobs above status', async () => {
    const sectionOrder = () =>
      renderer!.root
        .findAll(node => node.type === 'section' && typeof node.props['aria-label'] === 'string' && node.props['aria-label'] !== '本地设备')
        .map(node => String(node.props['aria-label']))

    // 1. Update available (idle): status -> docked pendants -> maintenance at bottom, plus hero jump cue.
    mocks.call.mockResolvedValue(caseSnapshot())
    await act(async () => {
      renderer = create(<LocalRecorderPanel mediaPath="/arkme-self/api/media" onClose={() => {}} onShowImports={() => {}} />)
    })
    expect(sectionOrder()).toEqual(['设备状态', '在仓吊坠', '设备维护'])
    const jump = findButton('跳转到固件更新')
    expect(jump).toBeDefined()
    expect(jump.props['data-arkme-hover']).toBe('none')
    expect(JSON.stringify(renderer!.toJSON())).toContain('可更新 v1.4.2')

    // 2. Running job: firmware section promotes above status, hero jump cue hides, diagnostics stays in maintenance.
    await act(async () => renderer?.unmount())
    mocks.call.mockResolvedValue(
      caseSnapshot({
        upgradeJob: {
          state: 'running',
          stage: 'flashing_case',
          doNotUnplug: true,
          progressPct: 38,
          currentStepLabel: '正在写入充电盒固件',
          detail: '已写入 1.0 MB / 2.6 MB',
          targetCaseDisplayVersion: '1.4.2',
          caseDone: false,
          pendantResults: [],
          startedAtMillis: 1_700_000_000_000,
          updatedAtMillis: 1_700_000_005_000,
          errorCode: null,
        },
      }),
    )
    await act(async () => {
      renderer = create(<LocalRecorderPanel mediaPath="/arkme-self/api/media" onClose={() => {}} onShowImports={() => {}} />)
    })
    expect(sectionOrder()).toEqual(['固件更新', '设备状态', '在仓吊坠', '设备维护'])
    expect(findButton('跳转到固件更新')).toBeUndefined()
    expect(findButton('导出诊断').props.disabled).toBe(false)

    // 3. Failed job: stays promoted above status so error detail and retry CTA remain in first viewport.
    await act(async () => renderer?.unmount())
    mocks.call.mockResolvedValue(
      caseSnapshot({
        upgradeJob: {
          state: 'failed',
          stage: 'error',
          doNotUnplug: false,
          progressPct: 20,
          currentStepLabel: '充电盒固件写入失败',
          detail: '供电不足，请接通稳定 USB 电源后重试。',
          targetCaseDisplayVersion: '1.4.2',
          caseDone: false,
          pendantResults: [],
          startedAtMillis: 1_700_000_000_000,
          updatedAtMillis: 1_700_000_005_000,
          errorCode: 'E8007',
        },
      }),
    )
    await act(async () => {
      renderer = create(<LocalRecorderPanel mediaPath="/arkme-self/api/media" onClose={() => {}} onShowImports={() => {}} />)
    })
    expect(sectionOrder()).toEqual(['固件更新', '设备状态', '在仓吊坠', '设备维护'])
    expect(findButton('一键升级至最新固件').props.disabled).toBe(false)
    expect(findButton('跳转到固件更新')).toBeUndefined()

    // 4. Persisted historical failed job once the case is now fullyUpToDate: cleared from UI & returns to bottom maintenance.
    await act(async () => renderer?.unmount())
    mocks.call.mockResolvedValue(
      caseSnapshot({
        displayVersion: '1.4.2',
        firmwareVersion: '1.4.2',
        dockedPendants: [],
        firmwarePlan: {
          checkedAtMillis: 1_700_000_000_000,
          environment: 'production',
          caseAction: 'up_to_date',
          caseAvailable: false,
          caseCurrentDisplayVersion: '1.4.2',
          caseTargetVersion: null,
          caseTargetDisplayVersion: null,
          caseReleaseId: null,
          caseReleaseNotes: null,
          caseReasonCode: null,
          hasUpgradeablePendant: false,
          hasRecoveryPendant: false,
          allPendantsUpToDate: true,
          errorMessage: null,
        },
        upgradeJob: {
          state: 'failed',
          stage: 'error',
          doNotUnplug: false,
          progressPct: 20,
          currentStepLabel: '充电盒固件写入失败',
          detail: '供电不足，请接通稳定 USB 电源后重试。',
          targetCaseDisplayVersion: '1.4.2',
          caseDone: false,
          pendantResults: [],
          startedAtMillis: 1_700_000_000_000,
          updatedAtMillis: 1_700_000_005_000,
          errorCode: 'E8007',
        },
      }),
    )
    await act(async () => {
      renderer = create(<LocalRecorderPanel mediaPath="/arkme-self/api/media" onClose={() => {}} onShowImports={() => {}} />)
    })
    expect(sectionOrder()).toEqual(['设备状态', '在仓吊坠', '设备维护'])
    const resolvedText = JSON.stringify(renderer!.toJSON())
    expect(resolvedText).toContain('当前已是最新正式版固件')
    expect(resolvedText).not.toContain('充电盒固件写入失败')
    expect(resolvedText).not.toContain('progressbar')
  })
})
