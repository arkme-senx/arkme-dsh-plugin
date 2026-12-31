// PARITY_SPEC: docs/feature-parity/hardware-devices-system-miniapp.md (跨端对齐必读：桌面端官方硬件系统小程序薄语义桥接、零自动开串口与安全门禁)
// PARITY_SPEC: docs/feature-parity/local-case-usb-management.md (跨端对齐必读：复用于 LocalCaseOwner / LocalRecorderOwner / CloudDeviceService / LocalUsbPortLease)

import { createHash } from 'node:crypto'
import type { ArkmeService } from '../arkme-service.js'
import type { LocalCaseDevice } from '../local-case/contract.js'
import type { LocalCaseOwner } from '../local-case/owner.js'
import type {
  DeviceCenterOverview,
  ProjectedCaseView,
  ProjectedPendantView,
  RemoveNowExpectedStates,
} from '../local-device/cloud-contract.js'
import type { LocalRecorderDevice, LocalRecorderSnapshot } from '../local-recorder/contract.js'
import type { LocalRecorderOwner } from '../local-recorder/owner.js'
import type { ArkmeEnvironment } from '../types.js'
import { DESKTOP_MINIAPP_BRIDGE_VERSION } from './types.js'

export interface HardwareNativeFlowDirective {
  flow: string
  caseId?: string
  pendantId?: string
  recorderId?: string
}

export interface DesktopSystemHardwareInvokeOutcome {
  data: Record<string, unknown>
  hardwareNativeFlow?: HardwareNativeFlowDirective
}

export interface DesktopMiniAppSystemHardwareBridge {
  getCapabilities(expectedUserId?: number): Promise<Record<string, unknown>>
  getSnapshot(
    input: { refresh?: boolean; probeUsb?: boolean; caseId?: string; expectedUserId?: number },
    signal?: AbortSignal,
  ): Promise<Record<string, unknown>>
  invoke(
    input: { action: string; payload: Record<string, unknown>; opId?: string; expectedUserId?: number },
    signal?: AbortSignal,
  ): Promise<DesktopSystemHardwareInvokeOutcome>
}

export interface CreateDesktopSystemHardwareBridgeParams {
  readonly service: ArkmeService
  readonly environment: ArkmeEnvironment
  readonly getActiveUserId?: () => Promise<number | null | undefined> | number | null | undefined
  readonly getLocalHardwareOwners?: () => {
    localCase?: LocalCaseOwner
    localRecorder?: LocalRecorderOwner
  }
}

const ALLOWED_NATIVE_FLOWS = new Set([
  'legacy_recorder_workspace',
  'case_detail_native',
  'pendant_detail_native',
  'switch_to_legacy_ui',
])

const ALLOWED_ACTIONS = new Set([
  'overview.refresh',
  'usb.probe',
  'sync_settings.set',
  'pendant.adopt',
  'device.remove',
  'case.wifi.scan',
  'case.wifi.list',
  'case.wifi.connect',
  'case.wifi.forget',
  'case.sd.set_auto_clean',
  'case.sd.clean',
  'firmware.check',
  'firmware.start',
  'firmware.cancel',
  'diagnostics.copy',
  'host.open_native_flow',
])

function trimStr(raw: unknown, maxLen = 256): string {
  if (typeof raw !== 'string') return ''
  return raw.trim().slice(0, maxLen)
}

function opaqueAccountScope(env: string, accountKey: string): string {
  return createHash('sha256').update(`${env}:${accountKey}`).digest('hex').slice(0, 20)
}

function mapPendantTone(p: ProjectedPendantView): 'recording' | 'paused' | 'docked' | 'syncing' | 'attention' | 'muted' {
  if (p.inlineSync?.active) return 'syncing'
  if (p.statusTone === 'err' || p.statusTone === 'warn') return 'attention'
  if (p.statusTone === 'ok') return 'docked'
  if (p.statusTone === 'blue') return 'syncing'
  return 'muted'
}

function mapFirmwareSummaryForCase(c: ProjectedCaseView): Record<string, unknown> {
  if (!c.authorization.canReadTelemetry) {
    return {
      display_version: null,
      source: 'unknown',
      is_historical: false,
      update_status: 'blocked',
      can_start_update: false,
      blocked_reason: c.authorization.restrictionMessage ?? '当前设备受限',
    }
  }
  const lc = c.localCase
  const plan = lc?.firmwarePlan
  const job = lc?.upgradeJob
  const isLiveUsb = Boolean(lc?.connected && c.observation.channel === 'usb_live')
  const rawVer = lc?.firmwareVersion ?? (c.about.firmwareVersionLabel !== '—' ? c.about.firmwareVersionLabel.replace(/^v/i, '') : null)

  let updateStatus: string = 'unknown'
  let targetVersion: string | null = null
  let packageBytes: number | null = null
  let releaseNotes: string | null = null
  let guidanceText: string | null = null
  let canStartUpdate = false
  let blockedReason: string | null = null

  if (job && (job.state === 'running' || job.doNotUnplug)) {
    updateStatus = job.state === 'running' ? 'updating' : 'pending_verify'
  } else if (plan) {
    const caseCanUpgrade =
      plan.caseAction === 'upgrade_uart_runtime' ||
      plan.caseAction === 'upgrade_rom_inactive_slot' ||
      plan.caseAction === 'require_rom_probe'
    if (plan.caseReasonCode === 'mp_mobile_ota_required' || plan.caseAction === 'require_mobile_ota_first') {
      updateStatus = 'blocked'
      blockedReason = '请在手机端即我 App 内更新'
      guidanceText = plan.errorMessage ?? blockedReason
    } else if (caseCanUpgrade || plan.hasUpgradeablePendant) {
      updateStatus = 'update_available'
      targetVersion = plan.caseTargetDisplayVersion ?? plan.caseTargetVersion ?? null
      packageBytes = typeof plan.caseSizeBytes === 'number' && plan.caseSizeBytes > 0 ? plan.caseSizeBytes : null
      releaseNotes = plan.caseReleaseNotes ?? null
      canStartUpdate = Boolean(lc?.connected && c.authorization.canUpgradeUsb && !plan.stale && !c.operation.ownershipWiping)
    } else if (plan.caseAction === 'up_to_date' && !plan.stale && isLiveUsb) {
      updateStatus = 'up_to_date'
    } else if (
      plan.caseAction === 'blocked_by_case' ||
      plan.caseAction === 'blocked_incompatible' ||
      plan.caseAction === 'unavailable' ||
      plan.caseAction === 'recovery_required' ||
      plan.caseReasonCode
    ) {
      updateStatus = 'blocked'
      blockedReason = plan.errorMessage ?? '暂不可更新'
    }
  } else if (c.about.firmwareStatusLabel) {
    guidanceText = c.about.firmwareStatusLabel
  }

  return {
    display_version: rawVer,
    source: isLiveUsb ? 'live_usb' : c.observation.channel === 'cloud_live' ? 'cloud_observed' : 'unknown',
    is_historical: !isLiveUsb && Boolean(rawVer),
    update_status: updateStatus,
    target_version: targetVersion,
    package_bytes: packageBytes,
    release_notes: releaseNotes,
    guidance_text: guidanceText,
    can_start_update: canStartUpdate,
    blocked_reason: blockedReason,
  }
}

function mapProjectedPendant(p: ProjectedPendantView, caseId: string | null): Record<string, unknown> {
  const isLive = p.observation.channel === 'usb_live'
  const rawVer = p.firmwareVersionLabel && p.firmwareVersionLabel !== '—'
    ? p.firmwareVersionLabel.replace(/^v/i, '')
    : null
  return {
    id: p.id,
    short_code: p.shortId,
    name: p.name,
    case_id: caseId ?? p.assignedCaseId,
    bay: p.bay,
    status_label: p.statusLabel,
    status_detail: p.detailSubtitle ?? p.healthWarning ?? p.badBlocksNotice,
    status_tone: mapPendantTone(p),
    is_recording: false,
    is_paused: false,
    is_docked: p.hostCaseId !== null,
    sync_percent: p.inlineSync?.active ? p.inlineSync.percent : null,
    borrowed_in_case_label: p.borrowedInOtherCase && p.hostCaseShortId ? `在充电盒 ${p.hostCaseShortId} 中` : null,
    is_other_account: p.ownership.status === 'other_owner',
    is_pending_adopt: p.ownership.status === 'pending_adoption',
    storage_remaining_bytes: p.directUsb?.storage?.remainingBytes ?? null,
    storage_total_bytes: p.directUsb?.storage?.totalBytes ?? null,
    ble_connected: false,
    can_live_control: false,
    can_ble_sync: false,
    firmware: {
      display_version: rawVer,
      source: isLive ? 'live_usb' : p.observation.channel === 'cloud_live' ? 'cloud_observed' : 'unknown',
      is_historical: !isLive && Boolean(rawVer),
      update_status: 'unknown',
      can_start_update: false,
    },
    binding_revision: p.ownership.cloudBindingRevision,
    access_generation: p.ownership.accessGeneration,
  }
}

function mapProjectedCaseToSet(c: ProjectedCaseView): Record<string, unknown> {
  const redacted = !c.authorization.canReadTelemetry
  const isLiveUsb = Boolean(c.localCase?.connected && c.observation.channel === 'usb_live')
  const connectionMode = isLiveUsb ? 'usb' : c.observation.channel === 'cloud_live' || c.observation.channel === 'cloud_cached' ? 'cloud' : 'offline'

  const uploadPill = c.boxUpload.kind === 'hidden' || redacted
    ? null
    : {
        phase: c.boxUpload.kind === 'attention'
          ? 'attention'
          : c.boxUpload.kind === 'receipt'
            ? 'done'
            : c.boxUpload.label.includes('保存')
              ? 'saving'
              : 'uploading',
        label: c.boxUpload.label,
        percent: c.boxUpload.percent,
        queue_total_known: c.boxUpload.percent !== null,
        detail_text: c.boxUpload.detail,
      }

  const pendants: Record<string, unknown>[] = redacted
    ? []
    : [
        ...c.boundPendants.map((p) => mapProjectedPendant(p, c.id)),
        ...c.pendingAdoptions.map((pa) => ({
          id: pa.recorderId,
          short_code: pa.shortId,
          name: `待添加吊坠 ${pa.shortId}`,
          case_id: c.id,
          status_label: '待添加到账号',
          status_tone: 'docked',
          is_docked: true,
          is_pending_adopt: true,
          adopt_expires_at_ms: pa.expiresAt,
          firmware: {
            display_version: null,
            source: 'unknown',
            is_historical: false,
            update_status: 'unknown',
            can_start_update: false,
          },
        })),
        ...c.extraDockedPendants
          .filter((ep) => !c.boundPendants.some((bp) => bp.id === ep.linkedPendantId))
          .map((ep) => ({
            id: ep.linkedPendantId ?? ep.key,
            short_code: ep.shortId,
            name: `吊坠 ${ep.shortId}`,
            case_id: c.id,
            bay: ep.bay,
            status_label: ep.ownershipLabel,
            status_detail: ep.subtitle,
            status_tone: ep.tone === 'warn' || ep.tone === 'err' ? 'attention' : 'docked',
            is_docked: true,
            is_other_account: ep.ownershipLabel.includes('其他') || ep.ownershipLabel.includes('仅充电'),
            firmware: {
              display_version: null,
              source: 'unknown',
              is_historical: false,
              update_status: 'unknown',
              can_start_update: false,
            },
          })),
      ]

  const sdHealthRaw = (c.storageRow.health ?? '').toLowerCase()
  const sdHealth = sdHealthRaw === 'ok' || sdHealthRaw === 'degraded' || sdHealthRaw === 'replace' || sdHealthRaw === 'unavailable'
    ? sdHealthRaw
    : 'unknown'

  return {
    id: c.id,
    short_code: c.shortId,
    name: c.name,
    connection_mode: connectionMode,
    connection_label: c.connectionCard.title || c.headerSummary,
    is_live_connected: isLiveUsb,
    telemetry_redacted: redacted,
    redacted_reason: redacted ? (c.authorization.restrictionMessage ?? '当前设备与账号或环境不匹配') : null,
    usb_scan_pending: c.operation.usbScanPending,
    pre_connect_warning: c.operation.preConnectSafetyNotice ?? c.connectionCard.usbSafetyWarning,
    last_synced_at_ms: c.observation.lastObservedAtMs,
    power: redacted
      ? null
      : {
          external_power: c.powerRow.label.includes('外接') || c.powerRow.label.includes('电源'),
          battery_percent: c.powerRow.ratio !== null ? Math.round(c.powerRow.ratio * 100) : null,
          rail_state: c.powerRow.lowBatteryBanner ? 'low_battery' : c.powerRow.label.includes('未供电') ? 'off' : 'on',
          status_text: c.powerRow.detail ? `${c.powerRow.label} · ${c.powerRow.detail}` : c.powerRow.label,
        },
    wifi: redacted
      ? null
      : {
          connected: c.wifiRow.connected === true,
          ssid: c.wifiRow.ssid,
          time_synced: null,
          error_text: c.wifiRow.tone === 'warn' || c.wifiRow.tone === 'err' ? c.wifiRow.detail : null,
          saved_ssids: [],
          can_configure: c.wifiRow.canConfigureUsb,
        },
    storage: redacted
      ? null
      : {
          used_bytes: c.storageRow.usedBytes,
          total_bytes: c.storageRow.totalBytes,
          free_bytes: c.storageRow.freeBytes,
          sd_health: sdHealth,
          auto_clean_enabled: c.storageRow.autoClean,
          status_text: c.storageRow.detail ?? c.storageRow.hint ?? c.storageRow.label,
          can_manage: c.storageRow.canManageUsb,
        },
    upload_pill: uploadPill,
    firmware: mapFirmwareSummaryForCase(c),
    pendants,
    can_connect_ble: false,
    can_disconnect_ble: false,
    can_refresh_usb: c.connectionCard.canUsbConnect,
    can_remove_set: c.canRemoveSet,
    binding_revision: c.ownership.cloudBindingRevision,
    access_generation: c.ownership.accessGeneration,
    active_job_id: c.localCase?.upgradeJob ? `usb-ota:${c.id}` : null,
  }
}

function mapLocalRecorder(r: LocalRecorderDevice): Record<string, unknown> {
  const mode = r.usbMode === 'current_pendant_readonly'
    ? 'current_pendant_readonly'
    : r.usbMode === 'busy'
      ? 'busy'
      : 'legacy_v2_sync'
  const usedPct = r.storage && r.storage.totalBytes > 0
    ? Math.round((r.storage.usedBytes / r.storage.totalBytes) * 100)
    : null
  return {
    id: r.id,
    name: r.name,
    mode,
    connected: r.connected,
    firmware_version: r.firmwareVersion ?? null,
    storage_text: usedPct !== null ? `${usedPct}% 已用` : null,
    status_text: r.connected ? 'USB 已连接' : '上次连接缓存',
    guidance_text: mode === 'current_pendant_readonly'
      ? '新款加密录音吊坠请放回充电盒同步，或通过手机蓝牙同步。'
      : mode === 'busy'
        ? '吊坠正在录音中，请暂停或等待结束后再读取。'
        : '支持从本机 USB 读取并批量导入至即我录音库。',
    recording_count: Array.isArray(r.recordings) ? r.recordings.length : null,
    can_open_workspace: mode === 'legacy_v2_sync',
  }
}

function collectActiveJobs(
  overview: DeviceCenterOverview,
  localSnap: LocalRecorderSnapshot | null,
): Record<string, unknown>[] {
  const jobs: Record<string, unknown>[] = []
  const seen = new Set<string>()
  const pushCaseJob = (lc: LocalCaseDevice) => {
    const j = lc.upgradeJob
    if (!j) return
    const id = `usb-ota:${lc.id}`
    if (seen.has(id)) return
    seen.add(id)
    const status = j.state === 'running'
      ? 'running'
      : j.state === 'completed'
        ? 'completed'
        : j.state === 'failed'
          ? 'failed'
          : j.doNotUnplug
            ? 'pending_verify'
            : 'blocked'
    jobs.push({
      job_id: id,
      kind: 'firmware_ota',
      target_id: lc.id,
      target_name: lc.name,
      status,
      progress_pct: Math.max(0, Math.min(100, Math.round(j.progressPct ?? 0))),
      step_label: j.currentStepLabel || '固件更新',
      detail_text: j.detail || null,
      do_not_unplug: Boolean(j.doNotUnplug),
      cancellable: j.state === 'running' && !j.doNotUnplug,
      updated_at_ms: Date.now(),
    })
  }
  for (const c of overview.cases) {
    if (c.localCase) pushCaseJob(c.localCase)
  }
  for (const lc of localSnap?.cases ?? []) {
    pushCaseJob(lc)
  }
  for (const r of localSnap?.devices ?? []) {
    if (r.job && r.job.state === 'syncing') {
      const t = r.job.transfer
      const pct = t?.totalBlocks ? Math.floor(Math.max(0, Math.min(1, t.scannedBlocks / t.totalBlocks)) * 100) : 0
      jobs.push({
        job_id: `usb-sync:${r.id}`,
        kind: 'usb_import',
        target_id: r.id,
        target_name: r.name,
        status: 'running',
        progress_pct: pct,
        step_label: '后台读取本地录音',
        do_not_unplug: false,
        cancellable: true,
        updated_at_ms: Date.now(),
      })
    }
  }
  return jobs
}

export function createDesktopSystemHardwareBridge(
  params: CreateDesktopSystemHardwareBridgeParams,
): DesktopMiniAppSystemHardwareBridge {
  const { service, environment, getActiveUserId, getLocalHardwareOwners } = params
  let generation = 0
  let lastObservedUserId: number | null | undefined
  const inFlightOps = new Map<string, Promise<DesktopSystemHardwareInvokeOutcome>>()

  const getOwners = () => getLocalHardwareOwners?.() ?? {}

  const assertExpectedUser = async (expectedUserId?: number, observedAccountKey?: string) => {
    if (expectedUserId === undefined) return
    if (getActiveUserId) {
      const currentUid = await getActiveUserId()
      // Fail-closed: both logout (null/undefined) and account switch throw account_changed (R2 F3)
      if (currentUid === null || currentUid === undefined || currentUid !== expectedUserId) {
        const err = new Error('当前登录账号已切换或已退出，请重新打开我的设备') as Error & { code?: string }
        err.code = 'account_changed'
        throw err
      }
    }
    if (observedAccountKey) {
      const parts = observedAccountKey.split(':')
      const observedUid = Number(parts[parts.length - 1])
      if (Number.isFinite(observedUid) && observedUid > 0 && observedUid !== expectedUserId) {
        const err = new Error('当前登录账号已切换，请重新打开我的设备') as Error & { code?: string }
        err.code = 'account_changed'
        throw err
      }
    }
  }

  const syncAccountScope = async (expectedUserId?: number) => {
    await assertExpectedUser(expectedUserId)
    if (expectedUserId !== undefined && lastObservedUserId !== undefined && lastObservedUserId !== expectedUserId) {
      inFlightOps.clear()
      generation = 0
    }
    if (expectedUserId !== undefined) {
      lastObservedUserId = expectedUserId
    }
  }

  const buildSnapshot = async (
    refresh: boolean,
    probeUsb: boolean,
    expectedUserId?: number,
    signal?: AbortSignal,
  ): Promise<Record<string, unknown>> => {
    await syncAccountScope(expectedUserId)
    const { localCase, localRecorder } = getOwners()

    // Strict zero-auto-open CP210x invariant: ONLY open serial ports on explicit user probeUsb=true
    if (probeUsb) {
      const probeSignal = signal ?? AbortSignal.timeout(15_000)
      if (localCase) {
        await localCase.discover(probeSignal).catch(() => undefined)
      }
      if (localRecorder) {
        await localRecorder.discover(probeSignal).catch(() => undefined)
      }
    }

    const overview = await service.cloudDevices.getOverview({
      refresh,
      bypassInFlight: false,
      ...(localRecorder ? { localRecorder } : {}),
      ...(localCase ? { localCase } : {}),
      ...(signal ? { signal } : {}),
    })
    await assertExpectedUser(expectedUserId, overview.accountKey)
    const localSnap = localRecorder ? await localRecorder.snapshot().catch(() => null) : null
    await assertExpectedUser(expectedUserId, overview.accountKey)
    generation += 1

    const sets: Record<string, unknown>[] = []
    const localUsbCases: Record<string, unknown>[] = []
    for (const c of overview.cases) {
      if (!c.boundInCloud && c.localCase) {
        localUsbCases.push({
          id: c.id,
          name: c.name,
          connected: c.localCase.connected,
          telemetry_redacted: !c.authorization.canReadTelemetry || Boolean(c.localCase.telemetryRedacted),
          redacted_reason: c.authorization.restrictionMessage ?? null,
          environment_label: c.about.environmentLabel || null,
          firmware_version: c.authorization.canReadTelemetry ? (c.localCase.firmwareVersion ?? null) : null,
          can_export_diag: true,
        })
      } else {
        sets.push(mapProjectedCaseToSet(c))
      }
    }

    return {
      contract_version: 1,
      generation,
      sampled_at_ms: Date.now(),
      account_scope: opaqueAccountScope(environment, overview.accountKey),
      platform: 'desktop',
      environment: overview.environment === 'test' ? 'test' : 'prod',
      is_cached_boot: false,
      connection_banner: {
        usb_supported: overview.desktopUsbSupported,
        usb_case_ports_present: overview.casePortsPresent ? 1 : 0,
        usb_recorder_ports_present: overview.recorderPortsPresent ? 1 : 0,
        usb_recovery_ports_present: overview.recoveryPortsPresent ? 1 : 0,
        cloud_reachable: overview.cloudLoaded && !overview.cloudError,
        last_error: overview.cloudError,
      },
      sync_settings: overview.syncSettings
        ? {
            auto_summary_enabled: overview.syncSettings.autoSummaryEnabled,
            push_enabled: overview.syncSettings.pushEnabled,
            loaded: true,
          }
        : {
            auto_summary_enabled: false,
            push_enabled: false,
            loaded: false,
          },
      sets,
      unassigned_pendants: overview.unassignedPendants.map((p) => mapProjectedPendant(p, null)),
      local_usb_cases: localUsbCases,
      local_usb_recorders: overview.directRecorders.map(mapLocalRecorder),
      active_jobs: collectActiveJobs(overview, localSnap),
      community: null,
    }
  }

  return {
    async getCapabilities(expectedUserId?: number): Promise<Record<string, unknown>> {
      await syncAccountScope(expectedUserId)
      const usbSupported = process.platform === 'darwin' || process.platform === 'win32'
      return {
        contract_version: 1,
        platform: 'desktop',
        bridge_version: DESKTOP_MINIAPP_BRIDGE_VERSION,
        transports: {
          ble: false,
          usb_serial: usbSupported,
          cloud: true,
        },
        features: {
          qr_bind: false,
          nearby_ble_scan: false,
          case_wifi_provision: usbSupported,
          case_sd_manage: usbSupported,
          case_firmware_ota: usbSupported,
          pendant_live_control: false,
          pendant_ble_sync: false,
          legacy_usb_recorder: usbSupported,
          community_group: false,
          diagnostics_copy: true,
          diagnostics_submit: false,
          always_on_safety_banner: true,
          legacy_ui_switch: true,
        },
        native_flows: [...ALLOWED_NATIVE_FLOWS],
      }
    },

    async getSnapshot(input, signal): Promise<Record<string, unknown>> {
      return await buildSnapshot(input.refresh !== false, input.probeUsb === true, input.expectedUserId, signal)
    },

    async invoke(input, signal): Promise<DesktopSystemHardwareInvokeOutcome> {
      await syncAccountScope(input.expectedUserId)
      const action = trimStr(input.action, 64)
      if (!ALLOWED_ACTIONS.has(action)) {
        throw new Error(`桌面宿主暂不支持硬件操作：${action || '(empty)'}`)
      }
      const payload = input.payload ?? {}
      const userPrefix = input.expectedUserId !== undefined ? `u${input.expectedUserId}` : 'u0'
      const opKey = input.opId?.trim() ? `${userPrefix}:${action}:${input.opId.trim()}` : ''
      if (opKey && inFlightOps.has(opKey)) {
        return await inFlightOps.get(opKey)!
      }

      const run = async (): Promise<DesktopSystemHardwareInvokeOutcome> => {
        await assertExpectedUser(input.expectedUserId)
        const { localCase, localRecorder } = getOwners()
        switch (action) {
          case 'overview.refresh': {
            const snapshot = await buildSnapshot(true, false, input.expectedUserId, signal)
            return { data: { ok: true, snapshot } }
          }
          case 'usb.probe': {
            const snapshot = await buildSnapshot(true, true, input.expectedUserId, signal)
            return { data: { ok: true, snapshot } }
          }
          case 'sync_settings.set': {
            const patch: { autoSummaryEnabled?: boolean; pushEnabled?: boolean } = {}
            if (typeof payload.auto_summary_enabled === 'boolean') {
              patch.autoSummaryEnabled = payload.auto_summary_enabled
            }
            if (typeof payload.push_enabled === 'boolean') {
              patch.pushEnabled = payload.push_enabled
            }
            await service.cloudDevices.setSyncSettings(patch, { ...(signal ? { signal } : {}) })
            await assertExpectedUser(input.expectedUserId)
            const snapshot = await buildSnapshot(false, false, input.expectedUserId, signal)
            return { data: { ok: true, snapshot } }
          }
          case 'pendant.adopt': {
            const caseId = trimStr(payload.case_id, 64)
            const recorderId = trimStr(payload.recorder_id, 64)
            const expectedExpiresAt = typeof payload.expected_expires_at === 'number' && Number.isFinite(payload.expected_expires_at)
              ? payload.expected_expires_at
              : undefined
            const res = await service.cloudDevices.adoptPendant(
              { caseId, recorderId, ...(expectedExpiresAt !== undefined ? { expectedExpiresAt } : {}) },
              {
                ...(localRecorder ? { localRecorder } : {}),
                ...(localCase ? { localCase } : {}),
                ...(signal ? { signal } : {}),
              },
            )
            await assertExpectedUser(input.expectedUserId)
            const snapshot = await buildSnapshot(true, false, input.expectedUserId, signal)
            return { data: { ok: true, message: res.message, snapshot } }
          }
          case 'device.remove': {
            const deviceIds = Array.isArray(payload.device_ids)
              ? payload.device_ids.map((id) => trimStr(id, 64)).filter(Boolean)
              : []
            if (deviceIds.length === 0) {
              throw new Error('缺少待移除设备标识')
            }
            const rawStates = payload.expected_states
            const expectedStates: RemoveNowExpectedStates | undefined =
              rawStates && typeof rawStates === 'object' && !Array.isArray(rawStates)
                ? (rawStates as RemoveNowExpectedStates)
                : undefined
            const res = await service.cloudDevices.removeHardwareNow(
              { deviceIds, ...(expectedStates ? { expectedStates } : {}) },
              {
                ...(localRecorder ? { localRecorder } : {}),
                ...(localCase ? { localCase } : {}),
                ...(signal ? { signal } : {}),
              },
            )
            await assertExpectedUser(input.expectedUserId)
            const snapshot = await buildSnapshot(true, false, input.expectedUserId, signal)
            const isPendingReconcile = res.outcome === 'pending_reconcile'
            return {
              data: {
                ok: res.outcome === 'removed',
                outcome: res.outcome,
                device_ids: deviceIds,
                unconfirmed: isPendingReconcile,
                pending_reconcile: isPendingReconcile,
                message: res.message,
                snapshot,
              },
            }
          }
          case 'case.wifi.scan': {
            if (!localCase) throw new Error('本地 USB 服务暂不可用')
            const caseId = trimStr(payload.case_id, 64)
            const scan = await localCase.wifiScan(caseId, signal)
            await assertExpectedUser(input.expectedUserId)
            return {
              data: {
                ok: true,
                ssids: (scan.networks ?? []).map((n) => ({
                  ssid: n.ssid,
                  security: n.isOpen ? 'OPEN' : (n.auth || 'WPA2'),
                  rssi: n.rssi,
                  saved: false,
                })),
              },
            }
          }
          case 'case.wifi.list': {
            if (!localCase) throw new Error('本地 USB 服务暂不可用')
            const caseId = trimStr(payload.case_id, 64)
            const list = await localCase.wifiList(caseId, signal)
            await assertExpectedUser(input.expectedUserId)
            return {
              data: {
                ok: true,
                ssids: (list.savedNetworks ?? []).map((n) => ({
                  ssid: n.ssid,
                  saved: true,
                })),
              },
            }
          }
          case 'case.wifi.connect': {
            if (!localCase) throw new Error('本地 USB 服务暂不可用')
            const caseId = trimStr(payload.case_id, 64)
            // Preserve valid trailing spaces in SSID per local-case-usb-management.md §6
            const ssid = typeof payload.ssid === 'string' ? payload.ssid : ''
            const password = typeof payload.password === 'string' ? payload.password : ''
            const res = await localCase.wifiSet(caseId, ssid, password, signal)
            await assertExpectedUser(input.expectedUserId)
            const snapshot = await buildSnapshot(false, false, input.expectedUserId, signal)
            const isConnected = res.outcome === 'connected_target' || res.outcome === 'connected_other'
            return {
              data: {
                ok: true,
                message: res.message || (isConnected ? '充电盒 Wi-Fi 已连接' : '已写入 Wi-Fi 配置，等待设备联网'),
                snapshot,
              },
            }
          }
          case 'case.wifi.forget': {
            if (!localCase) throw new Error('本地 USB 服务暂不可用')
            const caseId = trimStr(payload.case_id, 64)
            const ssid = typeof payload.ssid === 'string' ? payload.ssid : ''
            await localCase.wifiDelete(caseId, ssid, undefined, signal)
            await assertExpectedUser(input.expectedUserId)
            const snapshot = await buildSnapshot(false, false, input.expectedUserId, signal)
            return { data: { ok: true, message: '已删除保存的 Wi-Fi', snapshot } }
          }
          case 'case.sd.set_auto_clean': {
            if (!localCase) throw new Error('本地 USB 服务暂不可用')
            const caseId = trimStr(payload.case_id, 64)
            const enabled = payload.enabled === true
            await localCase.setSdAutoClean(caseId, enabled, signal)
            await assertExpectedUser(input.expectedUserId)
            const snapshot = await buildSnapshot(false, false, input.expectedUserId, signal)
            return { data: { ok: true, message: enabled ? '已开启自动清理' : '已关闭自动清理', snapshot } }
          }
          case 'case.sd.clean': {
            if (!localCase) throw new Error('本地 USB 服务暂不可用')
            const caseId = trimStr(payload.case_id, 64)
            const res = await localCase.startSdClean(caseId, signal)
            await assertExpectedUser(input.expectedUserId)
            const snapshot = await buildSnapshot(false, false, input.expectedUserId, signal)
            const unconfirmed = !res.settled || res.state === 'unconfirmed'
            return {
              data: {
                ok: !unconfirmed,
                unconfirmed,
                message: res.message || (unconfirmed ? '连接中断，暂无法确认清理结果' : '已清理上传完成的录音缓存'),
                snapshot,
              },
            }
          }
          case 'firmware.check': {
            if (!localCase) throw new Error('本地 USB 服务暂不可用')
            const caseId = trimStr(payload.case_id, 64)
            if (caseId) {
              await localCase.refresh(caseId, signal)
            }
            await assertExpectedUser(input.expectedUserId)
            const snapshot = await buildSnapshot(true, false, input.expectedUserId, signal)
            return { data: { ok: true, message: '已刷新固件状态', snapshot } }
          }
          case 'firmware.start': {
            if (!localCase) throw new Error('本地 USB 服务暂不可用')
            const caseId = trimStr(payload.case_id, 64)
            if (!caseId) {
              throw new Error('缺少充电盒标识')
            }
            await assertExpectedUser(input.expectedUserId)
            await localCase.startUpgrade(caseId)
            await assertExpectedUser(input.expectedUserId)
            const snapshot = await buildSnapshot(false, false, input.expectedUserId, signal)
            return {
              data: {
                ok: true,
                job_id: `usb-ota:${caseId}`,
                message: '已启动固件更新，升级期间请勿拔线或断电',
                snapshot,
              },
            }
          }
          case 'firmware.cancel': {
            await assertExpectedUser(input.expectedUserId)
            if (!localCase) {
              const snapshot = await buildSnapshot(false, false, input.expectedUserId, signal)
              return { data: { ok: false, message: '当前没有可取消的固件升级任务', snapshot } }
            }
            const snap = await localCase.snapshot?.().catch(() => null)
            const snapCases = snap?.cases ?? []
            // Safety invariant (R2 F1): NEVER abort an upgrade in doNotUnplug flashing phase!
            if (snapCases.some((c) => Boolean(c.upgradeJob?.doNotUnplug))) {
              const snapshot = await buildSnapshot(false, false, input.expectedUserId, signal)
              return {
                data: {
                  ok: false,
                  message: '固件正在关键写入阶段，禁止中断，请勿拔线或断电',
                  snapshot,
                },
              }
            }
            const runningJobs = snapCases.filter((c) => c.upgradeJob?.state === 'running')
            if (runningJobs.length > 1) {
              const snapshot = await buildSnapshot(false, false, input.expectedUserId, signal)
              return {
                data: {
                  ok: false,
                  message: '当前存在多个并行升级任务，请等待任一任务完成后再操作',
                  snapshot,
                },
              }
            }
            const targetJobId = trimStr(payload.job_id, 128)
            const targetCaseId = targetJobId.startsWith('usb-ota:') ? targetJobId.slice('usb-ota:'.length) : ''
            const hasCancellable = runningJobs.some(
              (c) =>
                !c.upgradeJob?.doNotUnplug &&
                (!targetCaseId || c.id === targetCaseId),
            )
            if (!hasCancellable) {
              const snapshot = await buildSnapshot(false, false, input.expectedUserId, signal)
              return {
                data: {
                  ok: false,
                  message: '当前没有处于可取消阶段的升级任务',
                  snapshot,
                },
              }
            }
            localCase.cancelActive()
            await assertExpectedUser(input.expectedUserId)
            const snapshot = await buildSnapshot(false, false, input.expectedUserId, signal)
            return { data: { ok: true, message: '已取消可中断升级准备阶段', snapshot } }
          }
          case 'diagnostics.copy': {
            await assertExpectedUser(input.expectedUserId)
            if (!localCase) throw new Error('本地 USB 服务暂不可用')
            const caseId = trimStr(payload.target_id, 64)
            if (!caseId) throw new Error('缺少充电盒标识')
            const exported = await localCase.exportDiagnostics(caseId)
            await assertExpectedUser(input.expectedUserId)
            const diagnosticsText = JSON.stringify(exported, null, 2)
            return {
              data: {
                ok: true,
                diagnostics_text: diagnosticsText,
                message: `已生成脱敏诊断快照（${exported.exportedAtIso}）`,
              },
            }
          }
          case 'host.open_native_flow': {
            const flow = trimStr(payload.flow, 64)
            if (!ALLOWED_NATIVE_FLOWS.has(flow)) {
              throw new Error(`不支持的原生子流程：${flow}`)
            }
            // Enforce doNotUnplug switch guard at bridge layer as well (R1 F7)
            const snapCases = localCase ? (await localCase.snapshot?.().catch(() => null))?.cases ?? [] : []
            if (snapCases.some((c) => Boolean(c.upgradeJob?.doNotUnplug))) {
              throw new Error('固件升级关键阶段暂不可切换页面，请勿拔线或断电')
            }
            const caseId = trimStr(payload.case_id, 64)
            const pendantId = trimStr(payload.pendant_id, 64)
            const recorderId = trimStr(payload.recorder_id, 64)
            return {
              data: { ok: true },
              hardwareNativeFlow: {
                flow,
                ...(caseId ? { caseId } : {}),
                ...(pendantId ? { pendantId } : {}),
                ...(recorderId ? { recorderId } : {}),
              },
            }
          }
          default:
            throw new Error(`未处理的硬件操作：${action}`)
        }
      }

      const promise = run()
      if (opKey) {
        inFlightOps.set(opKey, promise)
        const cleanup = () => {
          if (inFlightOps.get(opKey) === promise) {
            inFlightOps.delete(opKey)
          }
        }
        // Handle both fulfillment and rejection so rejected op_id calls never emit unhandledRejection (R1 F1)
        void promise.then(cleanup, cleanup)
      }
      return await promise
    },
  }
}
