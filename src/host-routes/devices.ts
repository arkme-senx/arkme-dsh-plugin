// PARITY_SPEC: docs/feature-parity/local-case-usb-management.md (跨端对齐必读：云端设备中心与同步设置 Host 路由)
import { ArkmePluginError } from '../arkme-service.js'
import type { RemoveNowExpectedStates } from '../local-device/cloud-contract.js'
import { stringListParam, stringParam, type HostRouteTable } from './types.js'

function optionalAccountKey(params: Record<string, unknown>): string | undefined {
  const value = stringParam(params, 'expectedAccountKey').trim()
  return value === '' ? undefined : value
}

function optionalExpectedStates(params: Record<string, unknown>): RemoveNowExpectedStates | undefined {
  const raw = params.expectedStates
  if (raw === undefined || raw === null) return undefined
  if (typeof raw !== 'object' || Array.isArray(raw)) {
    throw new ArkmePluginError('invalid-params', '设备状态校验参数格式无效', false, 400)
  }
  const out: RemoveNowExpectedStates = {}
  for (const [id, item] of Object.entries(raw as Record<string, unknown>)) {
    if (!item || typeof item !== 'object' || Array.isArray(item)) {
      throw new ArkmePluginError('invalid-params', '设备状态校验项无效', false, 400)
    }
    const obj = item as Record<string, unknown>
    const entry: RemoveNowExpectedStates[string] = {}
    if (obj.binding_revision !== undefined) {
      if (typeof obj.binding_revision !== 'string') {
        throw new ArkmePluginError('invalid-params', '设备绑定版本必须为字符串', false, 400)
      }
      entry.binding_revision = obj.binding_revision
    }
    if (obj.case_id !== undefined) {
      if (typeof obj.case_id !== 'string') {
        throw new ArkmePluginError('invalid-params', '所属充电盒参数无效', false, 400)
      }
      entry.case_id = obj.case_id
    }
    if (obj.access_generation !== undefined) {
      if (typeof obj.access_generation !== 'string') {
        throw new ArkmePluginError('invalid-params', '设备访问代次必须为字符串', false, 400)
      }
      entry.access_generation = obj.access_generation
    }
    out[id] = entry
  }
  return out
}

export const devicesHostRoutes: HostRouteTable = {
  'devices.hardware.overview': async (ctx) => {
    const { service, params, requestSignal, localRecorder, localCase } = ctx
    return await service.cloudDevices.getOverview({
      refresh: params.refresh !== false,
      bypassInFlight: params.bypassInFlight === true,
      background: params.background === true,
      expectedAccountKey: optionalAccountKey(params),
      localRecorder,
      localCase,
      signal: requestSignal,
    })
  },
  'devices.hardware.adopt': async (ctx) => {
    const { service, params, requestSignal, localRecorder, localCase } = ctx
    const caseId = stringParam(params, 'caseId').trim()
    const recorderId = stringParam(params, 'recorderId').trim()
    const expectedExpiresAt =
      typeof params.expectedExpiresAt === 'number' && Number.isFinite(params.expectedExpiresAt)
        ? params.expectedExpiresAt
        : undefined
    return await service.cloudDevices.adoptPendant(
      { caseId, recorderId, expectedExpiresAt },
      {
        expectedAccountKey: optionalAccountKey(params),
        localRecorder,
        localCase,
        signal: requestSignal,
      },
    )
  },
  'devices.hardware.remove-now': async (ctx) => {
    const { service, params, requestSignal, localRecorder, localCase } = ctx
    const deviceIds = stringListParam(params, 'deviceIds')
    const expectedStates = optionalExpectedStates(params)
    return await service.cloudDevices.removeHardwareNow(
      { deviceIds, expectedStates },
      {
        expectedAccountKey: optionalAccountKey(params),
        localRecorder,
        localCase,
        signal: requestSignal,
      },
    )
  },
  'devices.sync-settings.get': async (ctx) => {
    const { service, params, requestSignal } = ctx
    return await service.cloudDevices.getSyncSettings({
      background: params.background === true,
      expectedAccountKey: optionalAccountKey(params),
      signal: requestSignal,
    })
  },
  'devices.sync-settings.set': async (ctx) => {
    const { service, params, requestSignal } = ctx
    const autoSummaryEnabled =
      typeof params.autoSummaryEnabled === 'boolean' ? params.autoSummaryEnabled : undefined
    const pushEnabled =
      typeof params.pushEnabled === 'boolean' ? params.pushEnabled : undefined
    return await service.cloudDevices.setSyncSettings(
      {
        ...(autoSummaryEnabled !== undefined ? { autoSummaryEnabled } : {}),
        ...(pushEnabled !== undefined ? { pushEnabled } : {}),
      },
      {
        expectedAccountKey: optionalAccountKey(params),
        signal: requestSignal,
      },
    )
  },
}
