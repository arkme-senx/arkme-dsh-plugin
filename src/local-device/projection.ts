// PARITY_SPEC: docs/feature-parity/local-case-usb-management.md (跨端对齐必读：单向纯投影引擎、跨盒唯一宿主裁决、4 态上传胶囊与零技术词隔离)
import type { CaseUsbEnvironment, LocalCaseDevice } from '../local-case/contract.js'
import { computeLocalPendantRef, sanitizePublicVersion, shortDeviceSuffix } from '../local-case/state.js'
import type { ParsedCaseStatus, ParsedCaseSyncTask, ParsedCaseUploadTask } from '../local-case/uart-client.js'
import type { LocalRecorderSnapshot, PendantUsbDeviceState } from '../local-recorder/contract.js'
import type {
  CloudBoundCaseEntry,
  CloudCaseTelemetryRecord,
  CloudHardwareEntry,
  CloudInventorySnapshot,
  DeviceAuthorizationFact,
  DeviceCenterOverview,
  DeviceObservationFact,
  DeviceOperationFact,
  DeviceOwnershipFact,
  DeviceSyncSettings,
  ProjectedBoxUploadDisplay,
  ProjectedCaseAbout,
  ProjectedCaseConnectionCard,
  ProjectedCasePowerRow,
  ProjectedCaseStorageRow,
  ProjectedCaseView,
  ProjectedCaseWifiRow,
  ProjectedExtraDockedPendant,
  ProjectedPendantDirectUsb,
  ProjectedPendantInlineSync,
  ProjectedPendantView,
  RemoveNowExpectedStates,
  UiTone,
} from './cloud-contract.js'

/** Control/adjudication freshness limit aligned with iOS CaseTelemetry.freshObservationMaxAgeS. */
export const FRESH_OBSERVATION_MAX_AGE_S = 15
/** Display continuity limit for parked bays & AC-powered cloud snapshots aligned with iOS acLiveFreshnessSeconds. */
export const DISPLAY_OBSERVATION_MAX_AGE_S = 150
/** Maximum number of devices accepted by POST /api/v1/device/hardware/remove-now. */
export const MAX_REMOVE_NOW_DEVICES = 9

export interface LiveLocalCaseObservation {
  parsed: ParsedCaseStatus
  sampledAtMillis: number
}

export interface ProjectDeviceCenterInput {
  accountKey: string
  environment: CaseUsbEnvironment
  nowWallMs: number
  nowMonotonicMs: number
  desktopUsbSupported: boolean
  cloudInventory: CloudInventorySnapshot | null
  cloudError: string | null
  serverTimeMs: number | null
  cloudTelemetryByCaseId: ReadonlyMap<string, CloudCaseTelemetryRecord>
  pendingRemovalIds: ReadonlySet<string>
  localSnapshot: LocalRecorderSnapshot | null
  localLiveParsedByCaseId: ReadonlyMap<string, LiveLocalCaseObservation>
  syncSettings: DeviceSyncSettings | null
}

export interface AdjudicatedPendantHost {
  serial: string
  caseId: string
  bay: number | null
  usbLive: boolean
  source: 'usb_live' | 'cloud'
  effectiveObservedAtMs: number
  freshForControl: boolean
  freshForDisplay: boolean
  firmwareVersion: string | null
  recoveryMode: boolean
  readState: string | null
  readReason: string | null
  authState: string | null
  badBlocks: number | null
}

function formatVersionTag(ver: string | null | undefined): string | null {
  if (!ver) return null
  const clean = sanitizePublicVersion(ver)
  if (clean) return `v${clean}`
  if (ver === 'engineering') return '早期工程版本'
  return null
}

function formatBytesHuman(value: number | null): string {
  if (value === null || !Number.isFinite(value) || value < 0) return '—'
  if (value >= 1_000_000_000) return `${(value / 1_000_000_000).toFixed(1)} GB`
  if (value >= 1_000_000) return `${(value / 1_000_000).toFixed(1)} MB`
  if (value >= 1_000) return `${Math.round(value / 1_000)} KB`
  return `${Math.round(value)} B`
}

function formatSpeedHuman(bps: number | null): string | null {
  if (bps === null || !Number.isFinite(bps) || bps <= 0) return null
  if (bps >= 1_000_000) return `${(bps / 1_000_000).toFixed(1)} MB/s`
  if (bps >= 1_000) return `${Math.round(bps / 1_000)} KB/s`
  return `${Math.round(bps)} B/s`
}

function formatRelativeAge(ageS: number | null): string | null {
  if (ageS === null || !Number.isFinite(ageS) || ageS < 0) return null
  if (ageS < 15) return '刚刚'
  if (ageS < 60) return `${Math.floor(ageS)} 秒前`
  if (ageS < 3600) return `${Math.floor(ageS / 60)} 分钟前`
  if (ageS < 86_400) return `${Math.floor(ageS / 3600)} 小时前`
  return `${Math.floor(ageS / 86_400)} 天前`
}

function isCanonicalNonNegativeInt(val: string | null | undefined): val is string {
  return typeof val === 'string' && /^(?:0|[1-9]\d*)$/.test(val)
}

function computeCloudAges(
  record: CloudCaseTelemetryRecord,
  nowMonotonicMs: number,
): { displayAgeS: number; causalAgeS: number } {
  const elapsedS = Math.max(0, (nowMonotonicMs - record.receivedMonotonicMs) / 1000)
  return {
    displayAgeS: record.serverAgeAtReceiveS + elapsedS,
    causalAgeS: record.conservativeAgeAtReceiveS + elapsedS,
  }
}

interface EffectiveTelemetrySource {
  channel: DeviceObservationFact['channel']
  parsed: ParsedCaseStatus | null
  displayAgeS: number | null
  causalAgeS: number | null
  lastObservedAtMs: number | null
  freshForControl: boolean
  freshForDisplay: boolean
  clockJumpPendingRevalidation: boolean
}

export function selectEffectiveCaseTelemetry(
  localCase: LocalCaseDevice | null,
  localLive: LiveLocalCaseObservation | undefined,
  cloudRecord: CloudCaseTelemetryRecord | undefined,
  nowWallMs: number,
  nowMonotonicMs: number,
): EffectiveTelemetrySource {
  // Restricted USB cases MUST NEVER be backfilled by cloud telemetry.
  if (localCase?.telemetryRedacted) {
    return {
      channel: 'none',
      parsed: null,
      displayAgeS: null,
      causalAgeS: null,
      lastObservedAtMs: null,
      freshForControl: false,
      freshForDisplay: false,
      clockJumpPendingRevalidation: false,
    }
  }

  let usbCandidate: EffectiveTelemetrySource | null = null
  if (localCase?.connected && localLive) {
    const ageS = Math.max(0, (nowWallMs - localLive.sampledAtMillis) / 1000)
    usbCandidate = {
      channel: 'usb_live',
      parsed: localLive.parsed,
      displayAgeS: ageS,
      causalAgeS: ageS,
      lastObservedAtMs: localLive.sampledAtMillis,
      freshForControl: ageS <= FRESH_OBSERVATION_MAX_AGE_S,
      freshForDisplay: ageS <= DISPLAY_OBSERVATION_MAX_AGE_S,
      clockJumpPendingRevalidation: false,
    }
  }

  let cloudCandidate: EffectiveTelemetrySource | null = null
  if (cloudRecord) {
    const { displayAgeS, causalAgeS } = computeCloudAges(cloudRecord, nowMonotonicMs)
    const live = !cloudRecord.clockJumpPendingRevalidation && displayAgeS <= DISPLAY_OBSERVATION_MAX_AGE_S
    cloudCandidate = {
      channel: live ? 'cloud_live' : 'cloud_cached',
      parsed: cloudRecord.parsed,
      displayAgeS,
      causalAgeS,
      lastObservedAtMs: cloudRecord.reportedAtMs,
      freshForControl: !cloudRecord.clockJumpPendingRevalidation && causalAgeS <= FRESH_OBSERVATION_MAX_AGE_S,
      freshForDisplay: live,
      clockJumpPendingRevalidation: cloudRecord.clockJumpPendingRevalidation,
    }
  }

  // Unified recency/freshness arbitration between USB and cloud telemetry:
  // - A stale (>150s) USB sample MUST NEVER suppress a fresh cloud frame (even during long upgrades).
  // - When both are fresh: active local USB upgrade (running/doNotUnplug) holds USB telemetry to avoid cloud flicker;
  //   otherwise same boot_id compares seq strictly and cross-boot compares clock-skew-invariant observation age.
  // - Control permission remains strictly orthogonal (cloud NEVER grants USB control).
  if (usbCandidate && cloudCandidate) {
    if (!usbCandidate.freshForDisplay && cloudCandidate.freshForDisplay) {
      return cloudCandidate
    }
    if (usbCandidate.freshForDisplay && !cloudCandidate.freshForDisplay) {
      return usbCandidate
    }
    if (localCase?.upgradeJob?.state === 'running' || localCase?.upgradeJob?.doNotUnplug) {
      return usbCandidate
    }
    const sameBoot =
      Boolean(usbCandidate.parsed?.bootId) &&
      Boolean(cloudCandidate.parsed?.bootId) &&
      usbCandidate.parsed!.bootId === cloudCandidate.parsed!.bootId
    if (sameBoot && usbCandidate.parsed!.seq !== null && cloudCandidate.parsed!.seq !== null) {
      return cloudCandidate.parsed!.seq > usbCandidate.parsed!.seq ? cloudCandidate : usbCandidate
    }
    // Different boot_id (e.g. post-upgrade reboot): compare clock-skew-invariant observation age rather than raw wall clocks.
    const usbAgeS = usbCandidate.displayAgeS ?? Number.POSITIVE_INFINITY
    const cloudAgeS = cloudCandidate.displayAgeS ?? Number.POSITIVE_INFINITY
    if (cloudAgeS < usbAgeS) {
      return cloudCandidate
    }
    return usbCandidate
  }

  if (usbCandidate) return usbCandidate
  if (cloudCandidate) return cloudCandidate

  if (localCase && !localCase.mpIdentityOnly) {
    const ts = localCase.sampledAtMillis ?? localCase.updatedAtMillis
    const ageS = Math.max(0, (nowWallMs - ts) / 1000)
    return {
      channel: localCase.connected ? 'usb_live' : 'usb_cached',
      parsed: null,
      displayAgeS: ageS,
      causalAgeS: ageS,
      lastObservedAtMs: ts,
      freshForControl: localCase.connected && ageS <= FRESH_OBSERVATION_MAX_AGE_S,
      freshForDisplay: localCase.connected && ageS <= DISPLAY_OBSERVATION_MAX_AGE_S,
      clockJumpPendingRevalidation: false,
    }
  }

  return {
    channel: 'none',
    parsed: null,
    displayAgeS: null,
    causalAgeS: null,
    lastObservedAtMs: null,
    freshForControl: false,
    freshForDisplay: false,
    clockJumpPendingRevalidation: false,
  }
}

/**
 * Cross-case single-host pendant adjudication keyed by normalized full 16-hex serial
 * (strictly host-internal; never uses opaque per-case pendantRef).
 *
 * Rules aligned with iOS hardware-devices-dual-ble-and-sync-ux.md v3.2:
 * - rail === 'off' clears docked host observations WITHOUT marking the pendant as undocked.
 * - Control/placement validity requires bayAge + snapshotCausalAge <= 15s.
 * - Display continuity allows parked bays up to 150s when usb_scan_pending is false and observed_age_s is known.
 * - usbLive === false && observedAgeS === null fails closed (discarded).
 * - Each pendant gets AT MOST ONE winning physical host case (fresher effectiveObservedAtMs wins; live USB breaks ties).
 */
export function adjudicatePendantHosts(params: {
  caseIds: readonly string[]
  effectiveByCaseId: ReadonlyMap<string, EffectiveTelemetrySource>
  nowWallMs: number
}): Map<string, AdjudicatedPendantHost> {
  const winners = new Map<string, AdjudicatedPendantHost>()

  for (const caseId of params.caseIds) {
    const eff = params.effectiveByCaseId.get(caseId)
    if (!eff || !eff.parsed) continue
    const status = eff.parsed
    // rail === 'off' isolates bay unpowered state: never assert docked presence (and never emit undocked).
    if (status.rail === 'off') continue

    const snapshotCausalAgeS = eff.causalAgeS ?? Number.POSITIVE_INFINITY
    const snapshotDisplayAgeS = eff.displayAgeS ?? Number.POSITIVE_INFINITY
    const baseSampledAtMs = eff.lastObservedAtMs ?? params.nowWallMs

    for (const rec of status.recorders) {
      const serial = rec.serial.trim().toUpperCase()
      if (!/^[0-9A-F]{16}$/.test(serial)) continue

      // Fail-closed: parked bay without observed_age_s cannot prove freshness.
      if (!rec.usbLive && rec.observedAgeS === null) continue
      const bayAgeS = rec.usbLive ? 0 : Math.max(0, rec.observedAgeS ?? 0)
      const totalCausalAgeS = bayAgeS + snapshotCausalAgeS
      const totalDisplayAgeS = bayAgeS + snapshotDisplayAgeS

      const freshForControl =
        !eff.clockJumpPendingRevalidation && totalCausalAgeS <= FRESH_OBSERVATION_MAX_AGE_S
      // When usbScanPending is true, strictly limit display continuity to 15s.
      const maxDisplayAgeS = status.usbScanPending ? FRESH_OBSERVATION_MAX_AGE_S : DISPLAY_OBSERVATION_MAX_AGE_S
      const freshForDisplay =
        !eff.clockJumpPendingRevalidation && totalDisplayAgeS <= maxDisplayAgeS

      if (!freshForDisplay) continue

      const effectiveObservedAtMs = Math.round(baseSampledAtMs - bayAgeS * 1000)
      const source: 'usb_live' | 'cloud' = eff.channel === 'usb_live' ? 'usb_live' : 'cloud'
      const candidate: AdjudicatedPendantHost = {
        serial,
        caseId,
        bay: rec.bay,
        usbLive: rec.usbLive,
        source,
        effectiveObservedAtMs,
        freshForControl,
        freshForDisplay,
        firmwareVersion: rec.firmwareVersion,
        recoveryMode: rec.recoveryMode,
        readState: rec.readState,
        readReason: rec.readReason,
        authState: rec.authState,
        badBlocks: rec.badBlocks,
      }

      const existing = winners.get(serial)
      if (!existing) {
        winners.set(serial, candidate)
        continue
      }
      const preferCandidate =
        candidate.freshForControl !== existing.freshForControl
          ? candidate.freshForControl
          : candidate.effectiveObservedAtMs !== existing.effectiveObservedAtMs
            ? candidate.effectiveObservedAtMs > existing.effectiveObservedAtMs
            : candidate.source === 'usb_live' && existing.source !== 'usb_live'
      if (preferCandidate) {
        winners.set(serial, candidate)
      }
    }
  }

  return winners
}

/**
 * 4-state BoxUploadDisplay aligned with iOS CaseTelemetry.swift (v3.2):
 * - Percentage is ONLY computed when uploadTask.queueTotalKnown === true and 0 <= itemBytes <= itemTotalBytes.
 * - Final verifying/confirming (or itemBytes >= itemTotalBytes while active) caps at 99% with "保存中…".
 * - Engineering maintenance states (uploadPaused / uploadAuto===false) stay hidden on the main card.
 * - Transient retryCount < 3 absorbs into calm neutral copy ("等待网络恢复…").
 */
export function projectBoxUploadDisplay(params: {
  freshForDisplay: boolean
  uploadRunning: boolean
  uploadPaused: boolean
  uploadAuto: boolean | null
  uploadTask: ParsedCaseUploadTask | null
  wifiConnected: boolean | null
  wifiConfigured: boolean | null
  wifiInhibited: boolean | null
  sdMounted: boolean | null
  sdWriteBlocked: boolean | null
  sdHealth: string | null
  hasActiveLocalUpgrade: boolean
  remoteOtaBusy: boolean
  cloudUploadingBadge: boolean
}): ProjectedBoxUploadDisplay {
  const hidden: ProjectedBoxUploadDisplay = {
    kind: 'hidden',
    label: '',
    detail: null,
    tone: 'muted',
    percent: null,
    volumeText: null,
    speedText: null,
  }

  if (params.hasActiveLocalUpgrade) return hidden

  if (!params.freshForDisplay) {
    if (params.cloudUploadingBadge) {
      return {
        kind: 'activity',
        label: '上传中…',
        detail: null,
        tone: 'blue',
        percent: null,
        volumeText: null,
        speedText: null,
      }
    }
    return hidden
  }

  if (params.remoteOtaBusy) {
    return {
      kind: 'attention',
      label: '固件更新中',
      detail: '充电盒正在更新固件，完成后将自动继续上传',
      tone: 'blue',
      percent: null,
      volumeText: null,
      speedText: null,
    }
  }

  // Engineering pause / auto-upload off stay calm and hidden on the primary card.
  if (params.uploadPaused || params.uploadAuto === false) {
    return hidden
  }

  // Storage unmounted blocks upload; storage row already explains it.
  if (params.sdMounted === false) {
    return hidden
  }

  const task = params.uploadTask
  const phase = task?.phase ?? task?.state ?? null

  if (
    params.uploadRunning ||
    (phase !== null && ['preparing', 'sending', 'confirming', 'verifying', 'reading'].includes(phase))
  ) {
    const queueKnown = Boolean(
      task?.queueTotalKnown &&
        task.itemTotalBytes !== null &&
        task.itemTotalBytes > 0 &&
        task.itemBytes !== null &&
        task.itemBytes >= 0 &&
        task.itemBytes <= task.itemTotalBytes,
    )
    const isFinalizing =
      phase === 'confirming' ||
      phase === 'verifying' ||
      (queueKnown && task!.itemBytes! >= task!.itemTotalBytes!)
    let percent: number | null = null
    if (queueKnown) {
      const rawPct = Math.floor((task!.itemBytes! / task!.itemTotalBytes!) * 100)
      percent = isFinalizing ? Math.min(99, Math.max(1, rawPct)) : Math.min(99, Math.max(0, rawPct))
    }
    const volumeText =
      queueKnown ? `${formatBytesHuman(task!.itemBytes)} / ${formatBytesHuman(task!.itemTotalBytes)}` : null
    // Only render throughput when firmware explicitly reports rate_bps (stream_ms is monotonic uptime, not duration).
    const speedText = phase === 'sending' ? formatSpeedHuman(task?.rateBps ?? null) : null

    return {
      kind: 'activity',
      label: isFinalizing ? '保存中…' : percent !== null ? `上传中 ${percent}%` : '上传中…',
      detail: null,
      tone: 'blue',
      percent,
      volumeText,
      speedText,
    }
  }

  if (task && (phase === 'waiting' || phase === 'failed' || (task.blockedCount ?? 0) > 0)) {
    if (params.wifiInhibited === true) {
      return {
        kind: 'attention',
        label: '待充电后上传',
        detail: '充电盒电量较低，接通电源后将自动上传',
        tone: 'muted',
        percent: null,
        volumeText: null,
        speedText: null,
      }
    }
    if (params.wifiConfigured === false) {
      return {
        kind: 'attention',
        label: '需配置 Wi-Fi',
        detail: null,
        tone: 'warn',
        percent: null,
        volumeText: null,
        speedText: null,
      }
    }
    if (params.wifiConnected === false) {
      return {
        kind: 'attention',
        label: '等待连接 Wi-Fi',
        detail: '连接已保存的 Wi-Fi 后将自动上传',
        tone: 'muted',
        percent: null,
        volumeText: null,
        speedText: null,
      }
    }
    if (params.sdWriteBlocked === true || params.sdHealth === 'replace') {
      return {
        kind: 'attention',
        label: '待处理',
        detail: null,
        tone: 'warn',
        percent: null,
        volumeText: null,
        speedText: null,
      }
    }
    const retries = task.retryCount ?? 0
    if (phase === 'failed' || retries >= 3 || (task.blockedCount ?? 0) > 0) {
      return {
        kind: 'attention',
        label: '上传受阻',
        detail: '请检查充电盒网络连接，或稍后刷新重试',
        tone: 'warn',
        percent: null,
        volumeText: null,
        speedText: null,
      }
    }
    // Absorb transient retries (< 3) calmly without alarming retry copy.
    return {
      kind: 'attention',
      label: '等待网络恢复…',
      detail: null,
      tone: 'muted',
      percent: null,
      volumeText: null,
      speedText: null,
    }
  }

  // Quiet receipt when idle with completed state.
  if (task && phase === 'idle' && (task.itemBytes ?? 0) > 0) {
    return {
      kind: 'receipt',
      label: '已上传',
      detail: null,
      tone: 'ok',
      percent: null,
      volumeText: null,
      speedText: null,
    }
  }

  return hidden
}

export function projectCasePower(params: {
  externalPower: boolean | null
  charging: boolean | null
  batteryPct: number | null
  rail: string | null
  freshForDisplay: boolean
}): ProjectedCasePowerRow {
  const pctKnown = params.batteryPct !== null && Number.isFinite(params.batteryPct)
  const clampedPct = pctKnown ? Math.max(0, Math.min(100, Math.round(params.batteryPct!))) : null

  if (!params.freshForDisplay) {
    return {
      label: clampedPct !== null ? `${clampedPct}%` : '暂未读取',
      detail: clampedPct !== null ? '上次记录电量' : '连接后更新电量状态',
      tone: 'muted',
      ratio: clampedPct !== null ? clampedPct / 100 : null,
      lowBatteryBanner: null,
    }
  }

  // Aligned with iOS CasePowerPresentation: hide percentage when externally powered; stay quiet when healthy.
  if (params.externalPower === true) {
    return {
      label: params.charging === true ? '充电中' : '已接入电源',
      detail: params.charging === true ? '外接电源供电' : null,
      tone: 'ok',
      ratio: null,
      lowBatteryBanner: null,
    }
  }

  if (params.rail === 'off') {
    const label = clampedPct !== null ? `${clampedPct}% · 请充电` : '电量过低 · 请充电'
    return {
      label,
      detail: '电量过低，已暂停为盒内吊坠供电',
      tone: 'warn',
      ratio: clampedPct !== null ? clampedPct / 100 : 0,
      lowBatteryBanner: '充电盒电量过低，接通电源后即可恢复盒内同步与上传。',
    }
  }

  const lowBattery = clampedPct !== null && clampedPct <= 15
  return {
    label: clampedPct !== null ? `${clampedPct}%` : '暂未读取',
    detail: lowBattery ? '电量较低，请及时充电' : clampedPct !== null ? null : '当前固件未提供电量信息',
    tone: lowBattery ? 'warn' : clampedPct !== null ? 'ok' : 'muted',
    ratio: clampedPct !== null ? clampedPct / 100 : null,
    lowBatteryBanner: lowBattery ? '充电盒电量较低，建议尽快接通电源以保障自动上传。' : null,
  }
}

export function projectCaseStorage(params: {
  mounted: boolean | null
  state: string | null
  health: string | null
  writeBlocked: boolean | null
  autoClean: boolean | null
  totalBytes: number | null
  freeBytes: number | null
  usedBytes: number | null
  canControlUsb: boolean
  mpIdentityOnly: boolean
  freshForDisplay: boolean
}): ProjectedCaseStorageRow {
  const writeBlocked = params.writeBlocked === true || params.health === 'replace'
  const usedBytes =
    params.usedBytes !== null
      ? params.usedBytes
      : params.totalBytes !== null && params.freeBytes !== null
        ? Math.max(0, params.totalBytes - params.freeBytes)
        : null
  const hasCapacity = params.totalBytes !== null && params.totalBytes > 0 && usedBytes !== null
  const ratio = hasCapacity ? Math.max(0, Math.min(1, usedBytes! / params.totalBytes!)) : null
  const canManageUsb = params.canControlUsb && !params.mpIdentityOnly && params.mounted === true
  const canToggleAutoClean = canManageUsb && params.autoClean !== null && !writeBlocked
  const canCleanUploaded = canManageUsb && !writeBlocked

  if (params.mpIdentityOnly) {
    return {
      label: '请在手机端查看',
      detail: '此充电盒受安全保护，请在即我手机 App 中查看存储空间',
      tone: 'muted',
      ratio: null,
      mounted: null,
      health: null,
      writeBlocked: false,
      autoClean: null,
      usedBytes: null,
      totalBytes: null,
      freeBytes: null,
      canManageUsb: false,
      canToggleAutoClean: false,
      canCleanUploaded: false,
      hint: null,
    }
  }

  if (params.mounted === false) {
    const st = (params.state ?? '').trim().toLowerCase()
    const label =
      st === 'recovering' || st === 'pending'
        ? '存储恢复中'
        : st === 'no_card' || st === 'absent' || st === 'removed'
          ? '未检测到存储卡'
          : st === 'readonly' || st === 'read_only'
            ? '只读保护'
            : '存储不可用'
    const detail =
      st === 'recovering' || st === 'pending'
        ? '正在准备存储空间，稍后刷新即可'
        : st === 'no_card' || st === 'absent' || st === 'removed'
          ? '请确认充电盒内存储卡已插紧'
          : st === 'readonly' || st === 'read_only'
            ? '存储卡处于只读保护状态，建议检查或更换'
            : '请检查存储卡状态或在手机端确认'
    return {
      label,
      detail,
      tone: st === 'recovering' || st === 'pending' ? 'muted' : 'warn',
      ratio: null,
      mounted: false,
      health: params.health,
      writeBlocked: true,
      autoClean: params.autoClean,
      usedBytes: null,
      totalBytes: null,
      freeBytes: null,
      canManageUsb: false,
      canToggleAutoClean: false,
      canCleanUploaded: false,
      hint: null,
    }
  }

  if (params.mounted === true) {
    const label = hasCapacity
      ? `已用 ${formatBytesHuman(usedBytes)} / ${formatBytesHuman(params.totalBytes)}`
      : params.freeBytes !== null
        ? `可用 ${formatBytesHuman(params.freeBytes)}`
        : '已就绪'
    // Aligned with iOS CaseStorageState: degraded stays quiet (zero orange disturbance); only replace or >=90% warns.
    const isReplace = params.health === 'replace'
    const lowSpace = ratio !== null && ratio >= 0.9
    const detail = isReplace
      ? '已暂停写入，仍会尽力上传已有录音；建议尽快更换存储卡'
      : params.writeBlocked === true
        ? '已暂停写入，请检查存储卡状态'
        : lowSpace
          ? `剩余空间不足（可用 ${formatBytesHuman(params.freeBytes)}），建议清理已上传录音`
          : params.autoClean === true
            ? '已开启上传后自动清理'
            : null
    return {
      label: isReplace ? '已暂停写入' : label,
      detail,
      tone: isReplace || params.writeBlocked === true || lowSpace ? 'warn' : params.freshForDisplay ? 'ok' : 'muted',
      ratio,
      mounted: true,
      health: params.health,
      writeBlocked,
      autoClean: params.autoClean,
      usedBytes,
      totalBytes: params.totalBytes,
      freeBytes: params.freeBytes,
      canManageUsb,
      canToggleAutoClean,
      canCleanUploaded,
      hint: null,
    }
  }

  return {
    label: '暂未读取',
    detail: '连接充电盒后显示存储空间',
    tone: 'muted',
    ratio: null,
    mounted: null,
    health: null,
    writeBlocked: false,
    autoClean: null,
    usedBytes: null,
    totalBytes: null,
    freeBytes: null,
    canManageUsb: false,
    canToggleAutoClean: false,
    canCleanUploaded: false,
    hint: null,
  }
}

function projectCaseWifi(params: {
  connected: boolean | null
  configured: boolean | null
  ssid: string | null
  inhibited: boolean | null
  freshForDisplay: boolean
  canControlUsb: boolean
  mpIdentityOnly: boolean
}): ProjectedCaseWifiRow {
  if (params.mpIdentityOnly) {
    return {
      label: '请在手机端配置',
      detail: '此充电盒受安全保护，请在即我手机 App 中配置 Wi-Fi',
      tone: 'muted',
      configured: null,
      connected: null,
      ssid: null,
      canConfigureUsb: false,
      hint: null,
    }
  }

  const canConfigureUsb = params.canControlUsb
  if (!params.freshForDisplay) {
    const label = params.connected === true && params.ssid ? params.ssid : params.configured === false ? '未配网' : '暂未连接'
    return {
      label,
      detail: params.connected === true && params.ssid ? '上次连接的网络' : null,
      tone: 'muted',
      configured: params.configured,
      connected: params.connected,
      ssid: params.ssid,
      canConfigureUsb,
      hint: null,
    }
  }

  if (params.connected === true) {
    return {
      label: params.ssid ?? 'Wi-Fi 已连接',
      detail: null,
      tone: 'ok',
      configured: true,
      connected: true,
      ssid: params.ssid,
      canConfigureUsb,
      hint: null,
    }
  }
  if (params.inhibited === true) {
    return {
      label: '省电休眠',
      detail: '电量较低，接通电源后恢复连网',
      tone: 'muted',
      configured: params.configured,
      connected: false,
      ssid: params.ssid,
      canConfigureUsb,
      hint: null,
    }
  }
  if (params.configured === false) {
    return {
      label: '未配置 Wi-Fi',
      detail: '配置 2.4GHz Wi-Fi 后可自动上传录音',
      tone: 'warn',
      configured: false,
      connected: false,
      ssid: null,
      canConfigureUsb,
      hint: null,
    }
  }
  return {
    label: '未连接 Wi-Fi',
    detail: params.configured === true ? '已保存网络，当前未连接' : null,
    tone: 'muted',
    configured: params.configured,
    connected: false,
    ssid: params.ssid,
    canConfigureUsb,
    hint: null,
  }
}

function projectPendantInlineSync(
  syncTask: ParsedCaseSyncTask | null,
  serial: string,
  freshForDisplay: boolean,
  host: AdjudicatedPendantHost | undefined,
): ProjectedPendantInlineSync | null {
  if (!freshForDisplay || !host) return null
  if (syncTask && syncTask.serial === serial) {
    const phase = syncTask.phase ?? syncTask.state ?? null
    if (phase && ['checking', 'reading', 'verifying', 'preparing'].includes(phase)) {
      const hasKnown =
        syncTask.itemTotalBytes !== null &&
        syncTask.itemTotalBytes > 0 &&
        syncTask.itemBytes !== null &&
        syncTask.itemBytes >= 0 &&
        syncTask.itemBytes <= syncTask.itemTotalBytes
      const pct = hasKnown
        ? Math.min(99, Math.max(0, Math.floor((syncTask.itemBytes! / syncTask.itemTotalBytes!) * 100)))
        : syncTask.percent !== null && Number.isFinite(syncTask.percent)
          ? Math.min(99, Math.max(0, Math.floor(syncTask.percent)))
          : null
      const label =
        phase === 'verifying'
          ? '保存中…'
          : phase === 'checking' || phase === 'preparing'
            ? '准备同步…'
            : pct !== null
              ? `同步中 ${pct}%`
              : '同步中…'
      return {
        active: true,
        label,
        detail: hasKnown ? `${formatBytesHuman(syncTask.itemBytes)} / ${formatBytesHuman(syncTask.itemTotalBytes)}` : null,
        percent: pct,
        tone: 'blue',
      }
    }
    if (phase === 'waiting' && syncTask.lowSpace) {
      return {
        active: false,
        label: '存储空间不足',
        detail: '充电盒存储空间紧张，请联网上传或清理已上传录音',
        percent: null,
        tone: 'warn',
      }
    }
    if ((syncTask.retryCount ?? 0) >= 3) {
      return {
        active: false,
        label: '请放稳吊坠',
        detail: '触点接触不稳定，请重新放好吊坠',
        percent: null,
        tone: 'warn',
      }
    }
    if (phase === 'waiting' && (syncTask.retryCount ?? 0) > 0) {
      return {
        active: false,
        label: '准备同步…',
        detail: null,
        percent: null,
        tone: 'muted',
      }
    }
  }
  const readReason = (host.readReason ?? '').trim().toLowerCase()
  if (readReason === 'usb_error' || readReason === 'cdc_error' || readReason === 'timeout' || readReason === 'not_enumerated') {
    return {
      active: false,
      label: '请放稳吊坠',
      detail: '触点接触不稳定，请重新放好后刷新',
      percent: null,
      tone: 'warn',
    }
  }
  return null
}

function buildExpectedStatesForDevices(
  hardwareById: ReadonlyMap<string, CloudHardwareEntry>,
  boundCaseById: ReadonlyMap<string, CloudBoundCaseEntry>,
  deviceIds: readonly string[],
): RemoveNowExpectedStates | null {
  const out: RemoveNowExpectedStates = {}
  for (const id of deviceIds) {
    const hw = hardwareById.get(id)
    const bound = boundCaseById.get(id)
    const entry: RemoveNowExpectedStates[string] = {}
    const rev = hw?.bindingRevision ?? bound?.bindingRevision ?? null
    if (isCanonicalNonNegativeInt(rev)) {
      entry.binding_revision = rev
    }
    if (hw?.deviceType === 'recorder') {
      entry.case_id = hw.caseId ?? ''
      if (isCanonicalNonNegativeInt(hw.accessGeneration)) {
        entry.access_generation = hw.accessGeneration
      }
    }
    if (Object.keys(entry).length === 0) return null
    out[id] = entry
  }
  return out
}

function projectBoundPendant(params: {
  hw: CloudHardwareEntry
  assignedCaseShortId: string | null
  assignedCaseEffective: EffectiveTelemetrySource | undefined
  host: AdjudicatedPendantHost | undefined
  hostEffective: EffectiveTelemetrySource | undefined
  hostLocalCase: LocalCaseDevice | null
  directUsbState: PendantUsbDeviceState | null
  assignedCaseActiveTransfer: boolean
  hostCaseActiveTransfer: boolean
  cloudAtomic: boolean
  pendingRemoval: boolean
  anyUpgradeBlockingRemoval: boolean
}): ProjectedPendantView {
  const { hw, assignedCaseEffective, host, hostEffective, hostLocalCase, directUsbState } = params
  const shortId = shortDeviceSuffix(hw.deviceId)
  const disabled = hw.status === 2
  const borrowedInOtherCase = Boolean(host && host.caseId !== hw.caseId)
  const hostCaseShortId = host ? shortDeviceSuffix(host.caseId) : null
  const recoveryMode = Boolean(host?.recoveryMode)
  const directUsbPresent = Boolean(directUsbState?.portPresent)
  const directUsbSync = directUsbState?.sync ?? null
  const directUsbActive = Boolean(
    directUsbSync && (directUsbSync.state === 'mirroring' || directUsbSync.state === 'uploading' || directUsbSync.state === 'reclaiming'),
  )
  const directUsb: ProjectedPendantDirectUsb | null = directUsbState
    ? {
        portPresent: directUsbState.portPresent,
        firmwareVersion: directUsbState.firmwareVersion,
        storage: directUsbState.storage,
        sync: directUsbState.sync,
        updatedAtMs: directUsbState.updatedAtMs,
      }
    : null

  const ownership: DeviceOwnershipFact = {
    status: disabled ? 'disabled' : 'active',
    boundInCloud: true,
    assignedCaseId: hw.caseId,
    boundAt: hw.boundAt,
    cloudBindingRevision: hw.bindingRevision,
    accessGeneration: hw.accessGeneration,
    appliedGeneration: hw.appliedGeneration,
    canUnbind: null,
  }

  const observation: DeviceObservationFact = host
    ? {
        channel: host.source === 'usb_live' ? 'usb_live' : 'cloud_live',
        lastObservedAtMs: host.effectiveObservedAtMs,
        displayAgeS: hostEffective?.displayAgeS ?? null,
        causalAgeS: hostEffective?.causalAgeS ?? null,
        freshForControl: host.freshForControl,
        freshForDisplay: host.freshForDisplay,
        clockJumpPendingRevalidation: hostEffective?.clockJumpPendingRevalidation ?? false,
      }
    : directUsbPresent
      ? {
          channel: 'usb_live',
          lastObservedAtMs: directUsbState!.updatedAtMs || null,
          displayAgeS: 0,
          causalAgeS: 0,
          freshForControl: true,
          freshForDisplay: true,
          clockJumpPendingRevalidation: false,
        }
      : {
          channel: 'none',
          lastObservedAtMs: null,
          displayAgeS: null,
          causalAgeS: null,
          freshForControl: false,
          freshForDisplay: false,
          clockJumpPendingRevalidation: false,
        }

  let inlineSync = projectPendantInlineSync(
    hostEffective?.parsed?.syncTask ?? null,
    hw.deviceId.toUpperCase(),
    Boolean(host?.freshForDisplay),
    host,
  )
  if (!inlineSync && !host && directUsbSync && directUsbActive) {
    const pct =
      directUsbSync.state === 'mirroring' && directUsbSync.totalBlocks > 0
        ? Math.min(99, Math.max(1, Math.round((directUsbSync.mirroredBlocks / directUsbSync.totalBlocks) * 100)))
        : directUsbSync.state === 'uploading' && directUsbSync.capturesTotal > 0
          ? Math.min(99, Math.max(1, Math.round(((directUsbSync.capturesUploaded + directUsbSync.capturesSkipped) / directUsbSync.capturesTotal) * 100)))
          : null
    const label =
      directUsbSync.state === 'reclaiming'
        ? '正在释放空间…'
        : directUsbSync.state === 'uploading'
          ? (pct !== null ? `云端上传 ${pct}%` : '云端上传中…')
          : pct !== null
            ? `USB 同步 ${pct}%`
            : 'USB 同步中…'
    const speed = formatSpeedHuman(directUsbSync.bytesPerSec)
    const detail =
      directUsbSync.state === 'mirroring' && directUsbSync.totalBytes > 0
        ? `${formatBytesHuman(directUsbSync.mirroredBytes)} / ${formatBytesHuman(directUsbSync.totalBytes)}${speed ? ` · ${speed}` : ''}`
        : directUsbSync.detail
    inlineSync = {
      active: true,
      label,
      detail,
      percent: pct,
      tone: 'blue',
    }
  }

  // Match health warning strictly via canonical full-serial pendantRef (never ambiguous 4-char shortId).
  const expectedPendantRef = host ? computeLocalPendantRef(host.caseId, hw.deviceId) : null
  const localDocked =
    expectedPendantRef && hostLocalCase
      ? (hostLocalCase.dockedPendants.find(p => p.pendantRef === expectedPendantRef) ?? null)
      : null
  const healthWarning = localDocked?.healthWarning?.detail ?? null
  const badBlocksNotice =
    host?.badBlocks && host.badBlocks > 0
      ? '检测到吊坠存储可能存在异常，建议完成录音同步后关注设备状态或联系技术支持。'
      : null

  const removeExpectedStates = params.cloudAtomic
    ? buildExpectedStatesForDevices(new Map([[hw.deviceId, hw]]), new Map(), [hw.deviceId])
    : null
  let removeBlockedReason: string | null = null
  if (!params.cloudAtomic) {
    removeBlockedReason = '当前设备列表快照未完整同步，请刷新后再试'
  } else if (params.pendingRemoval) {
    removeBlockedReason = '移除结果待核对，请刷新列表确认'
  } else if (params.anyUpgradeBlockingRemoval) {
    removeBlockedReason = '固件升级进行中，请等待升级完成后再移除'
  } else if (directUsbActive) {
    removeBlockedReason = '正在执行电脑 USB 直连同步，请先停止或等待完成后再移除'
  } else if (!removeExpectedStates) {
    removeBlockedReason = '设备状态待刷新，请刷新后再试'
  }

  const authorization: DeviceAuthorizationFact = {
    canReadTelemetry: !disabled,
    // Control & upgrade authorization strictly require 15s freshForControl (never 150s display continuity).
    canControlUsb: Boolean(
      (host &&
        host.source === 'usb_live' &&
        host.freshForControl &&
        hostLocalCase?.connected &&
        !hostLocalCase.mpIdentityOnly) ||
        (!disabled && directUsbPresent),
    ),
    canUpgradeUsb: Boolean(
      host &&
        host.source === 'usb_live' &&
        host.freshForControl &&
        hostLocalCase?.connected &&
        !hostLocalCase.mpIdentityOnly &&
        !borrowedInOtherCase,
    ),
    canAdopt: false,
    canRemove: removeBlockedReason === null,
    restrictionKind: !params.cloudAtomic ? 'non_atomic_inventory' : 'none',
    restrictionMessage: removeBlockedReason,
  }

  const operation: DeviceOperationFact = {
    upgrading: Boolean(hostLocalCase?.upgradeJob?.state === 'running'),
    doNotUnplug: Boolean(hostLocalCase?.upgradeJob?.doNotUnplug),
    syncing: Boolean(inlineSync?.active || directUsbSync?.state === 'mirroring' || directUsbSync?.state === 'reclaiming'),
    uploading: params.hostCaseActiveTransfer || params.assignedCaseActiveTransfer || directUsbSync?.state === 'uploading',
    uploadPaused: false,
    ownershipWiping: Boolean(hostEffective?.parsed?.ownershipWiping),
    pendingCaseVerification: Boolean(hostLocalCase?.pendingCaseVerification),
    pendingRemovalReconcile: params.pendingRemoval,
    usbScanPending: Boolean(hostEffective?.parsed?.usbScanPending),
    otaBusyRemote: Boolean(hostEffective?.parsed?.otaBusy),
    preConnectSafetyNotice: null,
  }

  let statusLabel = '未在盒中'
  let statusTone: UiTone = 'muted'
  let detailSubtitle: string | null = '放回充电盒后将自动同步录音'
  if (disabled) {
    statusLabel = '已停用'
    statusTone = 'warn'
    detailSubtitle = '该吊坠已被停用，请联系售后处理'
  } else if (recoveryMode) {
    statusLabel = '恢复模式'
    statusTone = 'warn'
    detailSubtitle = '吊坠处于恢复模式，请打开手机即我 App 按指引修复'
  } else if (host) {
    if (inlineSync?.active) {
      statusLabel = inlineSync.label
      statusTone = 'blue'
      detailSubtitle = borrowedInOtherCase ? `在充电盒 ${hostCaseShortId} 中` : null
    } else if (inlineSync?.tone === 'warn') {
      statusLabel = inlineSync.label
      statusTone = 'warn'
      detailSubtitle = inlineSync.detail ?? '请检查吊坠放置状态'
    } else if (borrowedInOtherCase) {
      statusLabel = `在充电盒 ${hostCaseShortId} 中`
      statusTone = 'ok'
      detailSubtitle = `原属充电盒 ${params.assignedCaseShortId ?? '—'}`
    } else {
      statusLabel = '在盒中'
      statusTone = 'ok'
      detailSubtitle = null
    }
  } else if (directUsbPresent) {
    if (directUsbSync?.state === 'mirroring') {
      statusLabel = 'USB 同步中'
      statusTone = 'blue'
      detailSubtitle = directUsbSync.detail
    } else if (directUsbSync?.state === 'uploading') {
      statusLabel = 'USB 上传中'
      statusTone = 'blue'
      detailSubtitle = directUsbSync.detail
    } else if (directUsbSync?.state === 'reclaiming') {
      statusLabel = '释放空间中'
      statusTone = 'blue'
      detailSubtitle = directUsbSync.detail
    } else {
      statusLabel = 'USB 直连'
      statusTone = 'ok'
      detailSubtitle =
        directUsbSync?.reclaimableBlocks && directUsbSync.reclaimableBlocks > 0
          ? `USB 充电中 · 云端已确认，可释放 ${formatBytesHuman(directUsbSync.reclaimableBytes)}`
          : directUsbState?.storage?.status === 'ready'
            ? `USB 充电中 · 已用 ${formatBytesHuman(directUsbState.storage.usedBytes)} / ${formatBytesHuman(directUsbState.storage.physicalBytes ?? directUsbState.storage.totalBytes)}`
            : '通过电脑 USB 直接连接并充电，点击查看详情并高速同步录音'
    }
  } else if (directUsbSync?.state === 'uploading') {
    statusLabel = '云端上传中'
    statusTone = 'blue'
    detailSubtitle = directUsbSync.detail
  } else if (hw.appliedGeneration === '0' && hw.accessGeneration && hw.accessGeneration !== '0') {
    statusLabel = '待放回启用'
    statusTone = 'blue'
    detailSubtitle = params.assignedCaseShortId
      ? `请放回充电盒 ${params.assignedCaseShortId} 以完成启用`
      : '请放回充电盒以完成启用'
  } else if (!hw.caseId) {
    statusLabel = '未归属充电盒'
    statusTone = 'muted'
    detailSubtitle = '暂未归属充电盒，放入任意已绑定充电盒后将自动同步录音'
  } else if (assignedCaseEffective?.freshForDisplay && assignedCaseEffective.parsed?.rail === 'off') {
    // Isolate bay unpowered state from physical undocking: never claim the pendant is out of the case when bay rail is off.
    statusLabel = '仓位已断电'
    statusTone = 'warn'
    detailSubtitle = '所属充电盒电量过低已暂停仓位供电，接通电源后可检测是否在盒中'
  } else if (assignedCaseEffective?.freshForDisplay && assignedCaseEffective.parsed?.usbScanPending) {
    statusLabel = '检测中'
    statusTone = 'muted'
    detailSubtitle = '所属充电盒正在扫描盒内吊坠，请稍后刷新'
  } else if (!assignedCaseEffective?.freshForDisplay || !assignedCaseEffective.parsed) {
    statusLabel = '状态待刷新'
    statusTone = 'muted'
    detailSubtitle = '所属充电盒当前离线或尚未同步状态，连接充电盒后可查看是否在盒中'
  }

  const firmwareVersionLabel =
    recoveryMode
      ? '恢复模式'
      : formatVersionTag(host?.firmwareVersion ?? directUsbState?.firmwareVersion ?? localDocked?.displayVersion ?? hw.firmwareVersion) ?? '暂未读取'

  return {
    id: hw.deviceId,
    shortId,
    name: `吊坠 ${shortId}`,
    assignedCaseId: hw.caseId,
    assignedCaseShortId: params.assignedCaseShortId,
    hostCaseId: host?.caseId ?? null,
    hostCaseShortId,
    borrowedInOtherCase,
    bay: host?.bay ?? null,
    directUsb,
    ownership,
    observation,
    authorization,
    operation,
    statusLabel,
    statusTone,
    detailSubtitle,
    firmwareVersionLabel,
    recoveryMode,
    inlineSync,
    badBlocksNotice,
    healthWarning,
    canRemove: removeBlockedReason === null,
    removeBlockedReason,
    removeExpectedStates,
    removeHasActiveTransfer: params.assignedCaseActiveTransfer || params.hostCaseActiveTransfer || directUsbActive,
  }
}

function buildSanitizedStatusItems(
  eff: EffectiveTelemetrySource,
  localCase: LocalCaseDevice | null,
  environment: CaseUsbEnvironment,
): Array<{ label: string; value: string }> {
  const items: Array<{ label: string; value: string }> = []
  const sourceLabel =
    eff.channel === 'usb_live'
      ? '电脑 USB 实时读取'
      : eff.channel === 'usb_cached'
        ? '电脑上次连接记录'
        : eff.channel === 'cloud_live'
          ? '云端自动同步'
          : eff.channel === 'cloud_cached'
            ? '云端历史记录'
            : '尚未读取'
  items.push({ label: '连接方式', value: sourceLabel })
  const rel = formatRelativeAge(eff.displayAgeS)
  if (rel) items.push({ label: '最近更新', value: rel })

  const parsed = eff.parsed
  if (parsed) {
    if (parsed.rail) {
      items.push({ label: '仓内供电', value: parsed.rail === 'off' ? '已暂停供电' : '正常' })
    }
    if (parsed.sdMounted !== null) {
      items.push({
        label: '剩余空间',
        value:
          parsed.sdMounted === false
            ? '存储未就绪'
            : parsed.sdHealth === 'replace'
              ? '已暂停写入（建议更换）'
              : parsed.sdFreeBytes !== null && parsed.sdTotalBytes !== null
                ? `${formatBytesHuman(parsed.sdFreeBytes)} / ${formatBytesHuman(parsed.sdTotalBytes)}`
                : '正常',
      })
    }
    if (parsed.uploadPaused) {
      items.push({ label: '上传状态', value: '已暂停' })
    }
  } else if (localCase?.mpIdentityOnly) {
    items.push({ label: '管理方式', value: '请在即我手机 App 查看详情与更新' })
  }
  if (environment === 'test' && localCase) {
    items.push({ label: '连接环境', value: '测试环境' })
  }
  return items
}

export function projectDeviceCenterOverview(input: ProjectDeviceCenterInput): DeviceCenterOverview {
  const cloud = input.cloudInventory
  const localCases = input.localSnapshot?.cases ?? []
  const directRecorders = input.localSnapshot?.devices ?? []

  const boundCaseById = new Map<string, CloudBoundCaseEntry>()
  const hardwareById = new Map<string, CloudHardwareEntry>()
  const orderedBoundCaseIds: string[] = []

  if (cloud) {
    for (const item of cloud.boundCases) {
      boundCaseById.set(item.deviceId, item)
      orderedBoundCaseIds.push(item.deviceId)
    }
    const extraCases: CloudHardwareEntry[] = []
    for (const hw of cloud.hardware) {
      hardwareById.set(hw.deviceId, hw)
      if (hw.deviceType === 'case' && !boundCaseById.has(hw.deviceId)) {
        extraCases.push(hw)
      }
    }
    extraCases.sort((a, b) => a.deviceId.localeCompare(b.deviceId))
    for (const hw of extraCases) {
      orderedBoundCaseIds.push(hw.deviceId)
    }
  }

  // Strictly isolate restricted/redacted local USB cases from cloud cards and non-redacted local-only cards!
  const nonRedactedLocalById = new Map<string, LocalCaseDevice>()
  const localOnlyById = new Map<string, LocalCaseDevice>()
  const localOnlyCases: LocalCaseDevice[] = []
  const redactedLocalCases: LocalCaseDevice[] = []
  for (const lc of localCases) {
    if (lc.telemetryRedacted) {
      redactedLocalCases.push(lc)
    } else if (boundCaseById.has(lc.id) || hardwareById.has(lc.id)) {
      nonRedactedLocalById.set(lc.id, lc)
    } else {
      localOnlyCases.push(lc)
      localOnlyById.set(lc.id, lc)
    }
  }

  const allCaseIds = [
    ...orderedBoundCaseIds,
    ...localOnlyCases.map(c => c.id),
  ]

  // Compute effective telemetry per non-redacted case (NEVER look up redacted local cases here!)
  const effectiveByCaseId = new Map<string, EffectiveTelemetrySource>()
  for (const caseId of allCaseIds) {
    const lc = nonRedactedLocalById.get(caseId) ?? localOnlyById.get(caseId) ?? null
    const live = input.localLiveParsedByCaseId.get(caseId)
    const cloudRec = input.cloudTelemetryByCaseId.get(caseId)
    effectiveByCaseId.set(
      caseId,
      selectEffectiveCaseTelemetry(lc, live, cloudRec, input.nowWallMs, input.nowMonotonicMs),
    )
  }

  // Host-internal cross-case single-host adjudication by full 16-hex serial
  const hostBySerial = adjudicatePendantHosts({
    caseIds: allCaseIds,
    effectiveByCaseId,
    nowWallMs: input.nowWallMs,
  })

  const caseActiveTransfer = (caseId: string): boolean => {
    const bound = boundCaseById.get(caseId)
    const eff = effectiveByCaseId.get(caseId)
    if (bound?.uploading) return true
    if (eff?.freshForDisplay && eff.parsed && (eff.parsed.syncRunning || eff.parsed.uploadRunning)) return true
    return false
  }

  const anyUpgradeBlockingRemoval = localCases.some(
    c => c.upgradeJob?.state === 'running' || c.upgradeJob?.doNotUnplug || Boolean(c.pendingCaseVerification),
  )

  const boundRecorders = cloud
    ? cloud.hardware.filter(hw => hw.deviceType === 'recorder')
    : []
  const boundRecorderSerials = new Set(boundRecorders.map(hw => hw.deviceId.trim().toUpperCase()))
  const presentSerialSet = new Set(
    (input.localSnapshot?.presentRecorderSerials ?? []).map(s => s.trim().toUpperCase()).filter(Boolean),
  )
  const pendantUsbMap = input.localSnapshot?.pendantUsbBySerial ?? {}

  const resolveDirectUsbForBound = (serialUpper: string): PendantUsbDeviceState | null => {
    const entry = pendantUsbMap[serialUpper]
    if (entry) return entry
    if (presentSerialSet.has(serialUpper)) {
      return {
        recorderId: serialUpper,
        portPresent: true,
        firmwareVersion: null,
        storage: null,
        audioGain: null,
        sync: null,
        updatedAtMs: input.nowWallMs,
      }
    }
    return null
  }

  const boundCaseIdSet = new Set(orderedBoundCaseIds)
  const boundPendantsByCaseId = new Map<string, ProjectedPendantView[]>()
  const unassignedPendants: ProjectedPendantView[] = []

  for (const rec of boundRecorders) {
    const serialUpper = rec.deviceId.trim().toUpperCase()
    const assignedCaseId = rec.caseId && boundCaseIdSet.has(rec.caseId) ? rec.caseId : null
    const host = hostBySerial.get(serialUpper)
    const projected = projectBoundPendant({
      hw: rec,
      assignedCaseShortId: rec.caseId ? shortDeviceSuffix(rec.caseId) : null,
      assignedCaseEffective: assignedCaseId ? effectiveByCaseId.get(assignedCaseId) : undefined,
      host,
      hostEffective: host ? effectiveByCaseId.get(host.caseId) : undefined,
      hostLocalCase: host ? (nonRedactedLocalById.get(host.caseId) ?? null) : null,
      directUsbState: resolveDirectUsbForBound(serialUpper),
      assignedCaseActiveTransfer: rec.caseId ? caseActiveTransfer(rec.caseId) : false,
      hostCaseActiveTransfer: host ? caseActiveTransfer(host.caseId) : false,
      cloudAtomic: Boolean(cloud?.atomic),
      pendingRemoval: input.pendingRemovalIds.has(rec.deviceId),
      anyUpgradeBlockingRemoval,
    })
    if (assignedCaseId) {
      const list = boundPendantsByCaseId.get(assignedCaseId) ?? []
      list.push(projected)
      boundPendantsByCaseId.set(assignedCaseId, list)
    } else {
      unassignedPendants.push(projected)
    }
  }
  for (const list of boundPendantsByCaseId.values()) {
    list.sort((a, b) => a.shortId.localeCompare(b.shortId))
  }
  unassignedPendants.sort((a, b) => a.shortId.localeCompare(b.shortId))

  // Deduplicate: bound cloud pendants fused onto their charging-case/unassigned cards NEVER duplicate in directRecorders!
  // Unbound, foreign, or legacy V2 recorders remain strictly isolated in directRecorders.
  const filteredDirectRecorders = directRecorders.filter(rec => {
    const serialUpper = rec.serialNumber?.trim().toUpperCase() ?? ''
    if (serialUpper && boundRecorderSerials.has(serialUpper)) return false
    return true
  })

  const projectedCases: ProjectedCaseView[] = []
  const nowMs = input.nowWallMs

  const buildCaseView = (
    caseId: string,
    boundInCloud: boolean,
    localCase: LocalCaseDevice | null,
  ): ProjectedCaseView => {
    const bound = boundInCloud ? boundCaseById.get(caseId) : undefined
    const hw = boundInCloud ? hardwareById.get(caseId) : undefined
    const shortId = shortDeviceSuffix(caseId)
    const disabled = (bound?.status ?? hw?.status) === 2
    const redacted = Boolean(localCase?.telemetryRedacted)
    const mpIdentityOnly = !redacted && Boolean(localCase?.mpIdentityOnly)
    const eff = redacted
      ? {
          channel: 'none' as const,
          parsed: null,
          displayAgeS: null,
          causalAgeS: null,
          lastObservedAtMs: null,
          freshForControl: false,
          freshForDisplay: false,
          clockJumpPendingRevalidation: false,
        }
      : (effectiveByCaseId.get(caseId) ?? {
          channel: 'none' as const,
          parsed: null,
          displayAgeS: null,
          causalAgeS: null,
          lastObservedAtMs: null,
          freshForControl: false,
          freshForDisplay: false,
          clockJumpPendingRevalidation: false,
        })
    const parsed = eff.parsed
    const usbConnected = Boolean(localCase?.connected && !redacted)
    const canControlUsb = usbConnected && !mpIdentityOnly
    const upgrading = Boolean(localCase?.upgradeJob?.state === 'running')
    const doNotUnplug = Boolean(localCase?.upgradeJob?.doNotUnplug)
    const pendingCaseVerification = Boolean(localCase?.pendingCaseVerification)
    const pendingRemoval = input.pendingRemovalIds.has(caseId)
    const remoteOtaBusy = Boolean(!usbConnected && eff.freshForDisplay && parsed?.otaBusy)
    const remoteUploading = Boolean(
      !usbConnected && ((eff.freshForDisplay && parsed?.uploadRunning) || bound?.uploading),
    )
    const ownershipWiping = Boolean(parsed?.ownershipWiping ?? localCase?.ownershipWiping)

    // Pre-connect USB safety warning (prevents macOS CP210x hardware reset during active remote work!)
    let preConnectSafetyNotice: string | null = null
    if (!usbConnected && !redacted && input.desktopUsbSupported) {
      if (remoteOtaBusy) {
        preConnectSafetyNotice = '充电盒当前正在进行固件更新，此时连接电脑 USB 可能会中断升级，请等待更新完成后再连接。'
      } else if (ownershipWiping) {
        preConnectSafetyNotice = '充电盒正在执行解绑数据清理，请等待清理完成后再连接电脑。'
      } else if (remoteUploading) {
        preConnectSafetyNotice = '充电盒正在通过 Wi-Fi 上传录音，此时连接电脑 USB 可能会中断本次上传，建议等待上传完成后再连接。'
      }
    }

    const boundPendants = boundInCloud ? (boundPendantsByCaseId.get(caseId) ?? []) : []
    const activeAdoptions = boundInCloud && cloud
      ? cloud.adoptions
          .filter(a => a.caseId === caseId && a.expiresAt > nowMs)
          .map(a => ({
            recorderId: a.recorderId,
            shortId: shortDeviceSuffix(a.recorderId),
            caseId: a.caseId,
            expiresAt: a.expiresAt,
          }))
      : []

    // Extra docked pendants observed physically in this case (unowned / other owner / borrowed from another case / unidentified)
    const extraDockedPendants: ProjectedExtraDockedPendant[] = []
    if (!redacted && !mpIdentityOnly && parsed && eff.freshForDisplay && parsed.rail !== 'off') {
      const boundInThisCaseSerials = new Set(boundPendants.map(p => p.id.toUpperCase()))
      const adoptionSerials = new Set(activeAdoptions.map(a => a.recorderId.toUpperCase()))
      for (const rec of parsed.recorders) {
        const serial = rec.serial.toUpperCase()
        if (boundInThisCaseSerials.has(serial) || adoptionSerials.has(serial)) continue
        const winningHost = hostBySerial.get(serial)
        if (!winningHost || winningHost.caseId !== caseId) continue
        const recShort = shortDeviceSuffix(serial)
        const ownHw = hardwareById.get(rec.serial) ?? [...hardwareById.values()].find(h => h.deviceId.toUpperCase() === serial)
        if (ownHw && ownHw.deviceType === 'recorder') {
          const origCase = ownHw.caseId ? shortDeviceSuffix(ownHw.caseId) : null
          extraDockedPendants.push({
            key: `borrowed:${ownHw.deviceId}`,
            shortId: recShort,
            ownershipLabel: origCase ? `原属充电盒 ${origCase}` : '未关联充电盒',
            subtitle: rec.recoveryMode ? '恢复模式 · 请在手机即我 App 修复' : '同账号吊坠 · 可自动同步录音',
            tone: rec.recoveryMode ? 'warn' : 'ok',
            bay: rec.bay,
            recoveryMode: rec.recoveryMode,
            linkedPendantId: ownHw.deviceId,
          })
        } else {
          const auth = (rec.authState ?? '').toLowerCase()
          const isOtherOwner = auth === 'owner_denied' || auth === 'auth_denied'
          extraDockedPendants.push({
            key: `extra:${caseId}:${recShort}:${rec.bay ?? 0}`,
            shortId: recShort,
            ownershipLabel: isOtherOwner ? '仅充电' : auth === 'adoption_pending' ? '待添加到当前账号' : '未绑定吊坠',
            subtitle: isOtherOwner
              ? '该吊坠归属其他账号，需由原主人在即我 App 中移除后才可添加'
              : auth === 'adoption_pending'
                ? '刷新列表后可点击「添加」加入当前账号'
                : '充电盒联网后将自动识别该吊坠',
            tone: isOtherOwner ? 'muted' : 'blue',
            bay: rec.bay,
            recoveryMode: rec.recoveryMode,
            linkedPendantId: null,
          })
        }
      }
      if (parsed.hasUnidentifiedFreshRecorder) {
        extraDockedPendants.push({
          key: `unidentified:${caseId}`,
          shortId: '…',
          ownershipLabel: '正在识别',
          subtitle: '正在读取在仓吊坠信息，请稍后刷新',
          tone: 'muted',
          bay: null,
          recoveryMode: false,
          linkedPendantId: null,
        })
      }
    }

    // Strict whitelist section residual (never duplicate per-row notices!)
    let pendantSectionNotice: string | null = null
    if (!redacted && !mpIdentityOnly && parsed && eff.freshForDisplay) {
      if (parsed.rail === 'off') {
        pendantSectionNotice = '充电盒电量过低，当前已暂停为盒内吊坠供电，接通电源后即可恢复检测与同步。'
      } else if (parsed.usbScanPending) {
        pendantSectionNotice = '充电盒正在扫描在仓吊坠，请保持吊坠放稳并稍后刷新。'
      } else if (parsed.syncTask && !parsed.syncTask.serial) {
        const ph = parsed.syncTask.phase ?? parsed.syncTask.state
        if (ph && ['checking', 'reading', 'verifying', 'preparing'].includes(ph)) {
          pendantSectionNotice = '正在同步盒内录音，请保持吊坠在仓。'
        }
      }
    }

    const pendantBadBlockNotice =
      !redacted && parsed && (parsed.pendantBadBlocks ?? 0) > 0 && !boundPendants.some(p => p.badBlocksNotice)
        ? '检测到在仓吊坠存储可能存在异常，建议完成录音同步后关注设备状态。'
        : null

    const boxUpload = projectBoxUploadDisplay({
      freshForDisplay: eff.freshForDisplay,
      uploadRunning: parsed?.uploadRunning ?? localCase?.uploadRunning ?? false,
      uploadPaused: parsed?.uploadPaused ?? localCase?.uploadPaused ?? false,
      uploadAuto: parsed?.uploadAuto ?? localCase?.uploadAuto ?? null,
      uploadTask: parsed?.uploadTask ?? null,
      wifiConnected: parsed?.wifiConnected ?? localCase?.wifi.connected ?? null,
      wifiConfigured: parsed?.wifiConfigured ?? localCase?.wifi.configured ?? null,
      wifiInhibited: parsed?.wifiInhibited ?? localCase?.wifi.inhibited ?? null,
      sdMounted: parsed?.sdMounted ?? localCase?.sd.mounted ?? null,
      sdWriteBlocked: parsed?.sdWriteBlocked ?? localCase?.sd.writeBlocked ?? null,
      sdHealth: parsed?.sdHealth ?? localCase?.sd.health ?? null,
      hasActiveLocalUpgrade: upgrading || doNotUnplug,
      remoteOtaBusy,
      cloudUploadingBadge: Boolean(bound?.uploading),
    })

    const wifiRow = projectCaseWifi({
      connected: parsed?.wifiConnected ?? localCase?.wifi.connected ?? null,
      configured: parsed?.wifiConfigured ?? localCase?.wifi.configured ?? null,
      ssid: parsed?.wifiSsid ?? localCase?.wifi.ssid ?? null,
      inhibited: parsed?.wifiInhibited ?? localCase?.wifi.inhibited ?? null,
      freshForDisplay: eff.freshForDisplay,
      canControlUsb,
      mpIdentityOnly,
    })

    const storageRow = projectCaseStorage({
      mounted: parsed?.sdMounted ?? localCase?.sd.mounted ?? null,
      state: parsed?.sdState ?? localCase?.sd.state ?? null,
      health: parsed?.sdHealth ?? localCase?.sd.health ?? null,
      writeBlocked: parsed?.sdWriteBlocked ?? localCase?.sd.writeBlocked ?? null,
      autoClean: parsed?.sdAutoClean ?? localCase?.sd.autoClean ?? null,
      totalBytes: parsed?.sdTotalBytes ?? localCase?.sd.totalBytes ?? null,
      freeBytes: parsed?.sdFreeBytes ?? localCase?.sd.freeBytes ?? null,
      usedBytes: parsed?.sdUsedBytes ?? localCase?.sd.usedBytes ?? null,
      canControlUsb,
      mpIdentityOnly,
      freshForDisplay: eff.freshForDisplay,
    })

    const powerRow = projectCasePower({
      externalPower: parsed?.externalPower ?? localCase?.power.externalPower ?? null,
      charging: parsed?.charging ?? localCase?.power.charging ?? null,
      batteryPct: parsed?.batteryPct ?? localCase?.power.batteryPct ?? null,
      rail: parsed?.rail ?? localCase?.power.rail ?? null,
      freshForDisplay: eff.freshForDisplay,
    })

    // Connection card projection
    const lastUpdatedRel = formatRelativeAge(eff.displayAgeS)
    let connectionCard: ProjectedCaseConnectionCard
    if (redacted) {
      connectionCard = {
        tone: 'warn',
        title: '访问受限',
        subtitle: localCase?.firmwarePlan?.errorMessage ?? '该充电盒暂不可在当前账号或环境下管理',
        lastUpdatedLabel: null,
        canUsbConnect: false,
        usbSafetyWarning: null,
      }
    } else if (usbConnected) {
      connectionCard = {
        tone: upgrading || doNotUnplug ? 'blue' : 'ok',
        title: upgrading ? 'USB 升级中' : 'USB 已连接',
        subtitle: mpIdentityOnly ? '存储与配网请在手机即我 App 管理' : null,
        lastUpdatedLabel: lastUpdatedRel ? `更新于 ${lastUpdatedRel}` : null,
        canUsbConnect: true,
        usbSafetyWarning: null,
      }
    } else if (eff.channel === 'cloud_live') {
      const uploadingNow = boxUpload.kind === 'activity' || Boolean(bound?.uploading)
      connectionCard = {
        tone: uploadingNow ? 'blue' : 'ok',
        title: uploadingNow ? '正在通过 Wi-Fi 上传' : '云端在线',
        subtitle: uploadingNow
          ? '正在通过 Wi-Fi 自动上传录音'
          : input.desktopUsbSupported
            ? '连接电脑 USB 可配置 Wi-Fi、管理存储或更新固件'
            : null,
        lastUpdatedLabel: lastUpdatedRel ? `更新于 ${lastUpdatedRel}` : null,
        canUsbConnect: input.desktopUsbSupported,
        usbSafetyWarning: preConnectSafetyNotice,
      }
    } else if (eff.channel === 'cloud_cached' || eff.channel === 'usb_cached') {
      const lowPowerOffline = parsed?.rail === 'off'
      connectionCard = {
        tone: lowPowerOffline ? 'warn' : 'muted',
        title: lowPowerOffline ? '电量过低 · 待机' : '上次更新',
        subtitle: lowPowerOffline
          ? '电量过低已休眠，接通电源后恢复在线'
          : input.desktopUsbSupported
            ? '当前处于待机或离线，连接电脑 USB 可立即管理'
            : '当前处于待机或离线状态',
        lastUpdatedLabel: lastUpdatedRel
          ? (lowPowerOffline ? `上次更新 · ${lastUpdatedRel}` : lastUpdatedRel)
          : null,
        canUsbConnect: input.desktopUsbSupported,
        usbSafetyWarning: preConnectSafetyNotice,
      }
    } else {
      connectionCard = {
        tone: bound?.uploading ? 'blue' : 'muted',
        title: bound?.uploading ? '正在上传录音' : '未连接',
        subtitle: input.desktopUsbSupported
          ? '尚未同步状态，连接电脑 USB 可立即查看与管理'
          : '尚未同步设备状态',
        lastUpdatedLabel: null,
        canUsbConnect: input.desktopUsbSupported,
        usbSafetyWarning: preConnectSafetyNotice,
      }
    }

    // Remove-set preconditions (atomic inventory required, 1..9 device limit, frozen expected_states)
    const removeSetTargetIds = boundInCloud ? [caseId, ...boundPendants.map(p => p.id)] : []
    let removeSetBlockedReason: string | null = null
    let removeSetExpectedStates: RemoveNowExpectedStates | null = null
    if (!boundInCloud) {
      removeSetBlockedReason = '该充电盒尚未绑定到当前账号'
    } else if (!cloud?.atomic) {
      removeSetBlockedReason = '当前设备清单未完整同步，请刷新后再移除整套设备'
    } else if (pendingRemoval) {
      removeSetBlockedReason = '移除结果待核对，请刷新列表确认'
    } else if (anyUpgradeBlockingRemoval) {
      removeSetBlockedReason = '固件升级进行中，请等待升级完成后再移除'
    } else if (removeSetTargetIds.length > MAX_REMOVE_NOW_DEVICES) {
      removeSetBlockedReason = `单次最多同时移除 ${MAX_REMOVE_NOW_DEVICES} 台设备，请先逐颗移除多余吊坠`
    } else {
      removeSetExpectedStates = buildExpectedStatesForDevices(hardwareById, boundCaseById, removeSetTargetIds)
      if (!removeSetExpectedStates) {
        removeSetBlockedReason = '设备状态尚未同步完成，请刷新后再试'
      }
    }

    const firmwareVer =
      formatVersionTag(localCase?.displayVersion ?? localCase?.firmwareVersion ?? parsed?.firmware ?? hw?.firmwareVersion) ??
      '暂未读取'
    let firmwareStatusLabel: string | null = null
    let firmwareTone: UiTone = 'muted'
    if (upgrading || doNotUnplug) {
      firmwareStatusLabel = '正在升级固件'
      firmwareTone = 'blue'
    } else if (disabled) {
      firmwareStatusLabel = '设备已停用'
      firmwareTone = 'warn'
    } else if (localCase?.firmwarePlan) {
      const plan = localCase.firmwarePlan
      if (plan.stale) {
        firmwareStatusLabel = '联网后刷新核对'
        firmwareTone = 'muted'
      } else if (plan.caseAction === 'require_mobile_ota_first') {
        firmwareStatusLabel = '请在手机即我 App 更新'
        firmwareTone = 'muted'
      } else if (
        plan.caseAction === 'upgrade_uart_runtime' ||
        plan.caseAction === 'upgrade_rom_inactive_slot' ||
        plan.caseAction === 'require_rom_probe'
      ) {
        const target = formatVersionTag(plan.caseTargetDisplayVersion ?? plan.caseTargetVersion)
        firmwareStatusLabel = target ? `可更新至 ${target}` : '发现新版本'
        firmwareTone = 'blue'
      } else if (plan.caseAction === 'up_to_date' && plan.hasUpgradeablePendant) {
        firmwareStatusLabel = '在仓吊坠可更新'
        firmwareTone = 'blue'
      } else if (plan.caseAction === 'up_to_date' && plan.allPendantsUpToDate) {
        firmwareStatusLabel = '已是最新'
        firmwareTone = 'ok'
      } else if (plan.caseAction === 'up_to_date') {
        firmwareStatusLabel = '充电盒已是最新'
        firmwareTone = 'ok'
      }
    } else if (!input.desktopUsbSupported) {
      firmwareStatusLabel = '请在手机即我 App 或桌面端更新'
      firmwareTone = 'muted'
    }

    const about: ProjectedCaseAbout = {
      serial: caseId,
      firmwareVersionLabel: redacted ? '暂未读取' : firmwareVer,
      firmwareStatusLabel: redacted ? '访问受限' : firmwareStatusLabel,
      firmwareTone: redacted ? 'warn' : firmwareTone,
      environmentLabel: input.environment === 'production' ? '生产环境' : '测试环境',
      sanitizedStatusItems: redacted ? [] : buildSanitizedStatusItems(eff, localCase, input.environment),
    }

    // Header summary for list card (aligned with iOS caseSummary priority)
    let headerSummary = '未连接'
    let headerTone: UiTone = 'muted'
    if (redacted) {
      headerSummary = '访问受限'
      headerTone = 'warn'
    } else if (disabled) {
      headerSummary = '已停用'
      headerTone = 'warn'
    } else if (upgrading || doNotUnplug) {
      headerSummary = doNotUnplug ? '升级中 · 请勿拔线' : '固件升级中'
      headerTone = 'blue'
    } else if (boundPendants.some(p => p.recoveryMode)) {
      headerSummary = '在盒中 · 需修复'
      headerTone = 'warn'
    } else if (activeAdoptions.length > 0) {
      headerSummary = `发现 ${activeAdoptions.length} 颗新吊坠`
      headerTone = 'blue'
    } else if (usbConnected) {
      headerSummary = boxUpload.kind === 'activity' ? `USB 已连接 · ${boxUpload.label}` : 'USB 已连接'
      headerTone = boxUpload.kind === 'activity' ? 'blue' : 'ok'
    } else if (boxUpload.kind === 'activity') {
      headerSummary = boxUpload.label
      headerTone = 'blue'
    } else if (eff.channel === 'cloud_live') {
      headerSummary = '云端在线'
      headerTone = 'ok'
    } else if (lastUpdatedRel) {
      headerSummary = `上次更新 · ${lastUpdatedRel}`
      headerTone = 'muted'
    } else if (boundPendants.length === 0) {
      headerSummary = '暂未绑定吊坠 · 未连接'
      headerTone = 'muted'
    }

    const ownership: DeviceOwnershipFact = {
      status: disabled ? 'disabled' : boundInCloud ? 'active' : redacted ? 'other_owner' : 'unowned',
      boundInCloud,
      assignedCaseId: null,
      boundAt: bound?.boundAt ?? hw?.boundAt ?? null,
      cloudBindingRevision: bound?.bindingRevision ?? hw?.bindingRevision ?? null,
      accessGeneration: hw?.accessGeneration ?? null,
      appliedGeneration: hw?.appliedGeneration ?? null,
      canUnbind: bound?.canUnbind ?? null,
    }

    const observation: DeviceObservationFact = {
      channel: eff.channel,
      lastObservedAtMs: eff.lastObservedAtMs,
      displayAgeS: eff.displayAgeS,
      causalAgeS: eff.causalAgeS,
      freshForControl: eff.freshForControl,
      freshForDisplay: eff.freshForDisplay,
      clockJumpPendingRevalidation: eff.clockJumpPendingRevalidation,
    }

    const restrictionKind: DeviceAuthorizationFact['restrictionKind'] = redacted
      ? localCase?.firmwarePlan?.caseReasonCode?.startsWith('case-environment-')
        ? 'environment_mismatch'
        : localCase?.firmwarePlan?.caseReasonCode?.startsWith('arkme-code-403')
          ? 'account_denied'
          : 'verification_pending'
      : mpIdentityOnly
        ? 'mp_identity_only'
        : boundInCloud && !cloud?.atomic
          ? 'non_atomic_inventory'
          : 'none'

    const commitOutcomeUnknown =
      localCase?.upgradeJob?.errorCode === 'CASE_COMMIT_OUTCOME_UNKNOWN' ||
      localCase?.upgradeJob?.errorCode === 'PENDANT_COMMIT_OUTCOME_UNKNOWN' ||
      Boolean(localCase?.dockedPendants.some(p => p.healthWarning?.errorCode === 'PENDANT_COMMIT_OUTCOME_UNKNOWN'))

    const authorization: DeviceAuthorizationFact = {
      canReadTelemetry: !redacted,
      canControlUsb,
      canUpgradeUsb:
        usbConnected &&
        !ownershipWiping &&
        !pendingCaseVerification &&
        !localCase?.usbScanPending &&
        !commitOutcomeUnknown &&
        !localCase?.firmwarePlan?.stale,
      canAdopt: boundInCloud && !disabled && activeAdoptions.length > 0 && !upgrading,
      canRemove: removeSetBlockedReason === null,
      restrictionKind,
      restrictionMessage: redacted ? (localCase?.firmwarePlan?.errorMessage ?? '访问受限') : removeSetBlockedReason,
    }

    const operation: DeviceOperationFact = {
      upgrading,
      doNotUnplug,
      syncing: Boolean(parsed?.syncRunning ?? localCase?.syncRunning),
      uploading: boxUpload.kind === 'activity' || Boolean(bound?.uploading),
      uploadPaused: Boolean(parsed?.uploadPaused ?? localCase?.uploadPaused),
      ownershipWiping,
      pendingCaseVerification,
      pendingRemovalReconcile: pendingRemoval,
      usbScanPending: Boolean(parsed?.usbScanPending ?? localCase?.usbScanPending),
      otaBusyRemote: remoteOtaBusy,
      preConnectSafetyNotice,
    }

    const viewKey = redacted ? `usb-restricted:${caseId}` : boundInCloud ? `cloud:${caseId}` : `usb:${caseId}`

    return {
      viewKey,
      id: caseId,
      shortId,
      name: `充电盒 ${shortId}`,
      boundInCloud,
      ownership,
      observation,
      authorization,
      operation,
      headerSummary,
      headerTone,
      connectionCard,
      boxUpload,
      wifiRow,
      storageRow,
      powerRow,
      boundPendants,
      pendingAdoptions: activeAdoptions,
      extraDockedPendants,
      pendantSectionNotice,
      pendantBadBlockNotice,
      about,
      canRemoveSet: removeSetBlockedReason === null,
      removeSetTargetIds,
      removeSetExpectedStates,
      removeSetBlockedReason,
      removeSetHasActiveTransfer: caseActiveTransfer(caseId),
      localCase,
    }
  }

  for (const caseId of orderedBoundCaseIds) {
    projectedCases.push(buildCaseView(caseId, true, nonRedactedLocalById.get(caseId) ?? null))
  }
  for (const localOnly of localOnlyCases) {
    projectedCases.push(buildCaseView(localOnly.id, false, localOnly))
  }
  for (const redactedCase of redactedLocalCases) {
    projectedCases.push(buildCaseView(redactedCase.id, false, redactedCase))
  }

  // Single concise header summary badge aligned with iOS RecorderDevicesNavigationHeading
  const summaryBadge = (() => {
    const upgradingCase = projectedCases.find(c => c.operation.upgrading || c.operation.doNotUnplug)
    if (upgradingCase) {
      return {
        tone: upgradingCase.operation.doNotUnplug ? ('err' as const) : ('blue' as const),
        label: upgradingCase.operation.doNotUnplug
          ? `${upgradingCase.name} · 升级中请勿拔线`
          : `${upgradingCase.name} · 正在升级固件`,
      }
    }
    const usbCases = projectedCases.filter(c => c.localCase?.connected && !c.localCase.telemetryRedacted)
    const allProjectedPendants = [...projectedCases.flatMap(c => c.boundPendants), ...unassignedPendants]
    const activeUsbSyncPendant = allProjectedPendants.find(
      p => p.directUsb?.sync && ['mirroring', 'uploading', 'reclaiming'].includes(p.directUsb.sync.state),
    )
    if (activeUsbSyncPendant) {
      return {
        tone: 'blue' as const,
        label: `${activeUsbSyncPendant.name} · ${activeUsbSyncPendant.statusLabel}`,
      }
    }
    const directUsbPendants = allProjectedPendants.filter(p => !p.hostCaseId && p.directUsb?.portPresent)
    const connectedRecCount = filteredDirectRecorders.filter(r => r.connected).length
    const totalUsbCount = usbCases.length + directUsbPendants.length + connectedRecCount
    if (totalUsbCount > 1) {
      return { tone: 'ok' as const, label: `USB 已连接 · ${totalUsbCount} 台设备` }
    }
    if (usbCases.length === 1) {
      return { tone: 'ok' as const, label: `USB 已连接 · ${usbCases[0]!.name}` }
    }
    if (directUsbPendants.length === 1) {
      return { tone: 'ok' as const, label: `USB 直连 · ${directUsbPendants[0]!.name}` }
    }
    const uploadingCase = projectedCases.find(c => c.operation.uploading)
    if (uploadingCase) {
      return { tone: 'blue' as const, label: `${uploadingCase.shortId} · 正在通过 Wi-Fi 上传` }
    }
    const cloudOnline = projectedCases.filter(c => c.observation.channel === 'cloud_live')
    if (cloudOnline.length > 0) {
      return {
        tone: 'ok' as const,
        label: cloudOnline.length > 1 ? `云端在线 · ${cloudOnline.length} 台充电盒` : `云端在线 · ${cloudOnline[0]!.name}`,
      }
    }
    const connectedRec = filteredDirectRecorders.find(r => r.connected)
    if (connectedRec) {
      return { tone: 'ok' as const, label: `USB 已连接 · ${connectedRec.name}` }
    }
    if (projectedCases.length > 0 || unassignedPendants.length > 0) {
      return { tone: 'muted' as const, label: '未连接' }
    }
    return { tone: 'muted' as const, label: '暂未绑定设备' }
  })()

  return {
    accountKey: input.accountKey,
    environment: input.environment,
    desktopUsbSupported: input.desktopUsbSupported,
    cloudLoaded: cloud !== null,
    cloudAtomic: Boolean(cloud?.atomic),
    cloudError: input.cloudError,
    fetchedAtMs: input.nowWallMs,
    serverTimeMs: input.serverTimeMs,
    summaryBadge,
    cases: projectedCases,
    unassignedPendants,
    directRecorders: filteredDirectRecorders,
    casePortsPresent: Boolean(input.localSnapshot?.casePortsPresent),
    recorderPortsPresent: Boolean(input.localSnapshot?.recorderPortsPresent),
    recoveryPortsPresent: Boolean(input.localSnapshot?.recoveryPortsPresent),
    syncSettings: input.syncSettings,
  }
}
