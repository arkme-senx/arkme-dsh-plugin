// PARITY_SPEC: docs/feature-parity/local-case-usb-management.md (跨端对齐必读：受限脱敏态、扫描中态与 Mux 停泊仓吊坠诚实展示；§5 单栏仪表盘与槽位视图)
import {
  ArrowDown,
  ArrowRight,
  ArrowUp,
  ArrowsClockwise,
  Check,
  DeviceMobile,
  DownloadSimple,
  HardDrives,
  Lightning,
  Microphone,
  Plug,
  ShieldCheck,
  Warning,
  WifiHigh,
} from './DeviceIcons.js'
import { useEffect, useRef, useState } from 'react'
import type {
  CaseDockedPendantSnapshot,
  CaseUpgradeConfirmConstraints,
  CaseUpgradeJobSnapshot,
  LocalCaseDevice,
} from '../../local-case/contract.js'
import { tr } from '../locale.js'
import {
  buildFrozenUpgradeConfirmation,
  UpgradeConfirmDialog,
  type FrozenUpgradeConfirmation,
} from './UpgradeConfirmDialog.js'

/** Physical bay count of the Jotmo charging case. */
const CASE_BAY_COUNT = 2

const formatGigabytes = (value: number | null): string => {
  if (value === null || !Number.isFinite(value) || value < 0) return '—'
  if (value >= 1000 * 1000 * 1000) return `${(value / (1000 * 1000 * 1000)).toFixed(1)} GB`
  if (value >= 1000 * 1000) return `${(value / (1000 * 1000)).toFixed(1)} MB`
  return `${Math.round(value / 1000)} KB`
}

type IconName = 'refresh' | 'download' | 'bolt' | 'sd' | 'wifi' | 'check' | 'upgrade' | 'alert' | 'shield' | 'pendant' | 'arrowRight' | 'arrowDown' | 'plug' | 'phone'

function CaseIcon({ name, size = 16, className }: { name: IconName; size?: number | undefined; className?: string | undefined }) {
  const props = { size, className, 'aria-hidden': true as const, weight: 'regular' as const }
  switch (name) {
    case 'refresh': return <ArrowsClockwise {...props} />
    case 'download': return <DownloadSimple {...props} />
    case 'bolt': return <Lightning {...props} />
    case 'sd': return <HardDrives {...props} />
    case 'wifi': return <WifiHigh {...props} />
    case 'check': return <Check {...props} weight="bold" />
    case 'upgrade': return <ArrowUp {...props} weight="bold" />
    case 'alert': return <Warning {...props} />
    case 'shield': return <ShieldCheck {...props} />
    case 'pendant': return <Microphone {...props} />
    case 'arrowRight': return <ArrowRight {...props} />
    case 'arrowDown': return <ArrowDown {...props} />
    case 'plug': return <Plug {...props} />
    case 'phone': return <DeviceMobile {...props} />
  }
}

/** Top-down case illustration; bays light up only for pendants actually reported in the case. */
function CaseHardwareArtwork({ connected, running, occupied }: { connected: boolean; running: boolean; occupied: boolean[] }) {
  return (
    <div className={`arkme-case-artwork ${running ? 'is-running' : connected ? 'is-connected' : 'is-offline'}`} aria-hidden="true">
      <svg width="46" height="46" viewBox="0 0 48 48" fill="none">
        <rect x="5" y="8" width="38" height="32" rx="11" className="arkme-case-artwork-shell" />
        <path d="M6 19.5h36" className="arkme-case-artwork-seam" />
        {[0, 1].map(index => (
          <rect
            key={index}
            x={index === 0 ? 14 : 27}
            y="24"
            width="7"
            height="10"
            rx="3.5"
            className={occupied[index] ? 'arkme-case-artwork-bay is-occupied' : 'arkme-case-artwork-bay'}
          />
        ))}
        <circle cx="24" cy="14" r="2" className="arkme-case-artwork-led" />
      </svg>
    </div>
  )
}

function environmentLabel(env: LocalCaseDevice['environment']): string {
  if (env === 'production') return tr('生产环境')
  if (env === 'test') return tr('测试环境')
  return tr('环境待核对')
}

function isEnvironmentRestrictionCode(code: string | null | undefined): boolean {
  return code === 'case-environment-mismatch' || code === 'case-environment-unknown'
}

function isAuthRestrictionCode(code: string | null | undefined): boolean {
  return (
    code === 'arkme-code-40301' ||
    code === 'arkme-code-40302' ||
    code === 'arkme-code-40303' ||
    code === 'arkme-code-40306' ||
    code === 'arkme-code-40100'
  )
}

type Tone = 'ok' | 'blue' | 'warn' | 'muted'

interface StatusSummary {
  /** null means the device did not report this fact; rendered as a quiet secondary placeholder. */
  value: string | null
  unit: string | null
  sub: string
  ratio: number | null
  tone: Tone
}

/**
 * User-business battery presentation aligned with iOS CasePowerPresentation:
 * - Never exposes raw millivolts/volts in primary UI.
 * - On external power, emphasizes charging / plugged-in state cleanly.
 * - Offline snapshots never replay live charging/supply states.
 */
function powerSummary(power: LocalCaseDevice['power'], offline: boolean): StatusSummary {
  const pctKnown = power.batteryPct !== null
  if (offline) {
    return {
      value: pctKnown ? `${power.batteryPct}%` : null,
      unit: null,
      sub: pctKnown ? tr('电池电量') : tr('当前固件未提供电量信息'),
      ratio: pctKnown ? Math.max(0, Math.min(1, power.batteryPct! / 100)) : null,
      tone: 'muted',
    }
  }
  if (power.externalPower === true) {
    const label = power.charging === true ? tr('充电中') : tr('已接入电源')
    return {
      value: label,
      unit: null,
      sub: tr('已接入电源'),
      ratio: null,
      tone: 'ok',
    }
  }
  const value = pctKnown ? `${power.batteryPct}%` : null
  const lowBattery = pctKnown && power.batteryPct! <= 15
  const sub = lowBattery
    ? tr('电量过低，请及时充电')
    : power.externalPower === false
      ? tr('电池供电')
      : value === null
        ? tr('当前固件未提供电量信息')
        : tr('电池电量')
  const ratio = pctKnown ? Math.max(0, Math.min(1, power.batteryPct! / 100)) : null
  const tone: Tone = lowBattery ? 'warn' : value !== null ? 'ok' : 'muted'
  return { value, unit: null, sub, ratio, tone }
}

function sdUnmountedHint(state: string | null): { value: string; sub: string; warn: boolean } {
  switch ((state ?? '').trim().toLowerCase()) {
    case 'recovering':
    case 'pending':
      return { value: tr('初始化中'), sub: tr('正在读取存储卡，稍后刷新即可'), warn: false }
    case 'no_card':
    case 'absent':
    case 'removed':
      return { value: tr('未检测到'), sub: tr('未检测到存储卡，请确认存储卡已插紧'), warn: true }
    case 'readonly':
    case 'read_only':
      return { value: tr('只读保护'), sub: tr('存储卡当前处于只读保护状态，建议检查或更换'), warn: true }
    case 'format_required':
    case 'unformatted':
      return { value: tr('未格式化'), sub: tr('存储卡尚未格式化，请在手机端检查存储状态'), warn: true }
    default:
      return { value: tr('未挂载'), sub: tr('请检查存储卡是否插紧'), warn: true }
  }
}

function sdSummary(sd: LocalCaseDevice['sd']): StatusSummary {
  if (sd.mounted === false) {
    const hint = sdUnmountedHint(sd.state)
    return { value: hint.value, unit: null, sub: hint.sub, ratio: null, tone: hint.warn ? 'warn' : 'muted' }
  }
  if (sd.mounted === true) {
    const hasCapacity = sd.freeBytes !== null && sd.totalBytes !== null && sd.totalBytes > 0
    const usedRatio = hasCapacity ? Math.max(0, Math.min(1, (sd.totalBytes! - sd.freeBytes!) / sd.totalBytes!)) : null
    const sub =
      sd.health === 'replace'
        ? tr('存储卡健康告警，建议更换')
        : usedRatio !== null
          ? `${tr('可用空间')} · ${tr('已用')} ${Math.round(usedRatio * 100)}%`
          : tr('已挂载')
    return {
      value: sd.freeBytes !== null ? formatGigabytes(sd.freeBytes) : tr('已挂载'),
      unit: hasCapacity ? `/ ${formatGigabytes(sd.totalBytes)}` : null,
      sub,
      ratio: usedRatio,
      // Follow iOS CaseStorageState: degraded stays quiet (zero orange disturbance); only replace or >=90% warns.
      tone: sd.health === 'replace' || (usedRatio !== null && usedRatio >= 0.9) ? 'warn' : 'ok',
    }
  }
  return { value: null, unit: null, sub: tr('较早固件未上报存储卡详情'), ratio: null, tone: 'muted' }
}

function networkSummary(device: LocalCaseDevice): StatusSummary {
  if (!device.connected) {
    // Sync/upload activity and Wi-Fi link are live facts; never replay them from the cached snapshot.
    const lastSsid = device.wifi.connected === true ? device.wifi.ssid ?? tr('Wi-Fi 已连接') : null
    return { value: lastSsid, unit: null, sub: lastSsid ? tr('上次连接的网络') : tr('连接后显示网络与同步状态'), ratio: null, tone: 'muted' }
  }
  const tasks: string[] = []
  if (device.syncRunning) tasks.push(tr('正在同步吊坠'))
  if (device.uploadRunning) tasks.push(tr('正在云端上传'))
  else if (device.uploadPaused) tasks.push(tr('上传已暂停'))
  const taskNote = tasks.length > 0 ? tasks.join(' · ') : tr('后台空闲')
  const activeSync = device.syncRunning || device.uploadRunning

  if (device.wifi.connected === true) {
    return { value: device.wifi.ssid ? device.wifi.ssid : tr('Wi-Fi 已连接'), unit: null, sub: taskNote, ratio: null, tone: activeSync ? 'blue' : 'ok' }
  }
  if (device.wifi.connected === false) {
    return {
      value: device.wifi.configured === false ? tr('未配网') : tr('未连接 Wi-Fi'),
      unit: null,
      sub: device.wifi.configured === true ? `${tr('已保存网络')} · ${taskNote}` : taskNote,
      ratio: null,
      tone: activeSync ? 'blue' : 'muted',
    }
  }
  return { value: null, unit: null, sub: taskNote, ratio: null, tone: activeSync ? 'blue' : 'muted' }
}

function pendantReadReasonHint(reason: string | null): string | null {
  switch ((reason ?? '').trim().toLowerCase()) {
    case '':
      return null
    case 'pendant_busy':
    case 'busy':
      return tr('吊坠正忙，稍后刷新即可')
    case 'usb_error':
    case 'cdc_error':
    case 'not_enumerated':
    case 'timeout':
      return tr('触点连接不稳定，请重新放好后刷新')
    case 'auth_needed':
      return tr('需先在手机端完成访问授权')
    case 'auth_denied':
      return tr('访问授权未通过，请在手机端核对归属')
    case 'sd_error':
    case 'sd_replace':
      return tr('存储卡异常，请先检查充电盒存储卡')
    default:
      return tr('待重新读取')
  }
}

function canTriggerUpgrade(device: LocalCaseDevice): boolean {
  if (!device.connected || device.ownershipWiping || device.telemetryRedacted) return false
  if (device.usbScanPending) return false
  if (device.pendingCaseVerification) return false
  if (device.upgradeJob?.state === 'running' || device.upgradeJob?.doNotUnplug) return false
  if (
    device.upgradeJob?.errorCode === 'PENDANT_COMMIT_OUTCOME_UNKNOWN' ||
    device.upgradeJob?.errorCode === 'CASE_COMMIT_OUTCOME_UNKNOWN'
  ) {
    return false
  }
  if (device.dockedPendants.some(p => p.healthWarning?.errorCode === 'PENDANT_COMMIT_OUTCOME_UNKNOWN')) return false
  const plan = device.firmwarePlan
  if (!plan || plan.stale) return false
  if (
    plan.caseAction === 'upgrade_rom_inactive_slot' ||
    plan.caseAction === 'upgrade_uart_runtime' ||
    plan.caseAction === 'require_rom_probe'
  ) {
    return true
  }
  return plan.caseAction === 'up_to_date' && plan.hasUpgradeablePendant
}

function pendantStatusBadge(pendant: CaseDockedPendantSnapshot): { label: string; tone: Tone } {
  if (pendant.recoveryMode || pendant.plan?.action === 'recovery_required') {
    return { label: tr('恢复模式'), tone: 'warn' }
  }
  if (pendant.healthWarning) {
    return { label: tr('待重新核对'), tone: 'warn' }
  }
  if (pendant.plan?.action === 'upgrade_uart_runtime') {
    const target = pendant.plan.targetDisplayVersion ?? pendant.plan.targetVersion
    return { label: target ? `${tr('可升级至')} ${target}` : tr('有新固件'), tone: 'blue' }
  }
  if (pendant.plan?.action === 'blocked_by_case') {
    if (pendant.plan.reasonCode === 'case_usb_scan_pending') {
      return { label: tr('等待扫描完成'), tone: 'muted' }
    }
    if (pendant.plan.reasonCode === 'case_pending_verify' || pendant.plan.reasonCode === 'case_ota_unconfirmed') {
      return { label: tr('待充电盒完成确认'), tone: 'warn' }
    }
    return { label: tr('待充电盒升级后升级'), tone: 'blue' }
  }
  if (pendant.plan?.action === 'up_to_date') {
    return { label: tr('已是最新'), tone: 'ok' }
  }
  if (pendant.plan?.action === 'unavailable' || pendant.plan?.action === 'blocked_incompatible') {
    return { label: tr('暂不可升级'), tone: 'muted' }
  }
  return { label: tr('在仓在线'), tone: 'ok' }
}

function pendantJobStatusLabel(status: CaseUpgradeJobSnapshot['pendantResults'][number]['status']): string {
  switch (status) {
    case 'pending': return tr('等待升级')
    case 'upgrading': return tr('正在升级')
    case 'succeeded': return tr('已升级')
    case 'skipped': return tr('已是最新')
    case 'blocked': return tr('暂未升级')
    case 'unconfirmed': return tr('待重新核对')
    case 'recovery_required': return tr('恢复模式已跳过')
    case 'failed': return tr('升级失败')
  }
}

function pendantJobStatusTone(status: CaseUpgradeJobSnapshot['pendantResults'][number]['status']): 'ok' | 'blue' | 'warn' | 'err' {
  if (status === 'succeeded' || status === 'skipped') return 'ok'
  if (status === 'failed') return 'err'
  if (status === 'recovery_required' || status === 'blocked' || status === 'unconfirmed') return 'warn'
  return 'blue'
}

function formatVersionTag(ver: string): string {
  const trimmed = ver.trim()
  return /^v?\d+\.\d+\.\d+/.test(trimmed) ? (trimmed.startsWith('v') ? trimmed : `v${trimmed}`) : trimmed
}

function formatVisibleVersion(displayVersion: string | null, firmwareVersion: string | null, emptyLabel: string): string {
  if (displayVersion) return formatVersionTag(displayVersion)
  if (firmwareVersion === 'engineering') return tr('早期工程版本')
  if (firmwareVersion) return formatVersionTag(firmwareVersion)
  return tr(emptyLabel)
}

function upgradeStageIndex(stage: CaseUpgradeJobSnapshot['stage']): number {
  switch (stage) {
    case 'idle':
    case 'preparing':
    case 'probing_rom':
    case 'downloading_case':
      return 0
    case 'flashing_case':
      return 1
    case 'rebooting_case':
    case 'waiting_case_confirm':
      return 2
    case 'planning_pendants':
    case 'downloading_pendant':
    case 'flashing_pendant':
    case 'verifying_pendant':
    case 'done':
      return 3
    case 'error':
      return 1
  }
}

function formatCompletionDetail(job: CaseUpgradeJobSnapshot, pendantCount: number): string {
  if (
    job.state === 'completed' &&
    job.pendantResults.length === 0 &&
    pendantCount === 0 &&
    job.detail === '充电盒与在仓吊坠均已升级至最新官方正式版并核验通过。'
  ) {
    return tr('充电盒已升级至最新官方正式版并核验通过。')
  }
  return job.detail
}

interface BaySlot {
  key: string
  /** Physical bay number shown to the user; null when the firmware did not report bay positions. */
  bayLabel: number | null
  pendant: CaseDockedPendantSnapshot | null
}

/**
 * Maps docked pendants onto the physical bays. Pendants with a reported bay keep their position;
 * pendants without one fill free slots in order, and then no slot claims a bay number it cannot prove.
 */
function layoutBays(pendants: CaseDockedPendantSnapshot[]): BaySlot[] {
  const slots: Array<CaseDockedPendantSnapshot | null> = Array.from({ length: CASE_BAY_COUNT }, () => null)
  const unplaced: CaseDockedPendantSnapshot[] = []
  for (const pendant of pendants) {
    const index = pendant.bay !== null && pendant.bay >= 1 && pendant.bay <= CASE_BAY_COUNT ? pendant.bay - 1 : -1
    if (index >= 0 && slots[index] === null) slots[index] = pendant
    else unplaced.push(pendant)
  }
  const overflow: CaseDockedPendantSnapshot[] = []
  for (const pendant of unplaced) {
    const free = slots.indexOf(null)
    if (free >= 0) slots[free] = pendant
    else overflow.push(pendant)
  }
  const positionsKnown = unplaced.length === 0
  return [
    ...slots.map((pendant, index) => ({
      key: pendant?.pendantRef ?? `bay-${index + 1}`,
      bayLabel: pendant ? (pendant.bay !== null && pendant.bay >= 1 && pendant.bay <= CASE_BAY_COUNT && slots[pendant.bay - 1] === pendant ? pendant.bay : null) : positionsKnown ? index + 1 : null,
      pendant,
    })),
    ...overflow.map(pendant => ({ key: pendant.pendantRef, bayLabel: null, pendant })),
  ]
}

function StatusCell({ icon, label, summary }: { icon: IconName; label: string; summary: StatusSummary }) {
  return (
    <div className={`arkme-case-status-cell is-${summary.tone}`}>
      <div className="arkme-case-status-label">
        <CaseIcon name={icon} size={14} />
        <span>{label}</span>
      </div>
      <div className="arkme-case-status-value">
        {summary.value === null ? (
          <span className="arkme-case-status-unknown">{tr('未上报')}</span>
        ) : (
          <>
            <strong>{summary.value}</strong>
            {summary.unit && <span className="arkme-case-status-unit">{summary.unit}</span>}
          </>
        )}
      </div>
      {summary.ratio !== null && (
        <div className="arkme-case-bar" aria-hidden="true">
          <div className={`arkme-case-bar-fill is-${summary.tone}`} style={{ width: `${Math.max(3, Math.round(summary.ratio * 100))}%` }} />
        </div>
      )}
      <small className={`arkme-case-status-sub ${summary.tone === 'warn' ? 'is-warn' : ''}`}>{summary.sub}</small>
    </div>
  )
}

function JobPendantList({ job }: { job: CaseUpgradeJobSnapshot }) {
  if (job.pendantResults.length === 0) return null
  return (
    <ul className="arkme-case-job-pendants">
      {job.pendantResults.map(item => (
        <li key={item.pendantRef}>
          <span className="arkme-case-job-pendant-name">{tr('吊坠')} {item.shortId}</span>
          <span className={`arkme-case-pill is-${pendantJobStatusTone(item.status)}`}>{pendantJobStatusLabel(item.status)}</span>
          <small>{item.detail}</small>
        </li>
      ))}
    </ul>
  )
}

export function LocalCaseDetail({
  device,
  pending,
  onRefresh,
  onStartUpgrade,
  onExportDiagnostics,
}: {
  device: LocalCaseDevice
  pending: string
  onRefresh(): void
  onStartUpgrade(constraints?: CaseUpgradeConfirmConstraints): void
  onExportDiagnostics(): void
}) {
  const maintenanceRef = useRef<HTMLElement>(null)
  const [confirmUpgrade, setConfirmUpgrade] = useState<FrozenUpgradeConfirmation | null>(null)

  useEffect(() => {
    if (!confirmUpgrade) return
    const currentPlanTs = device.firmwarePlan?.checkedAtMillis ?? null
    if (confirmUpgrade.caseId !== device.id || confirmUpgrade.planCheckedAtMillis !== currentPlanTs) {
      setConfirmUpgrade(null)
    }
  }, [confirmUpgrade, device.firmwarePlan?.checkedAtMillis, device.id])
  const redacted = Boolean(device.telemetryRedacted)
  const plan = device.firmwarePlan
  const job = device.upgradeJob
  const jobRunning = job?.state === 'running'
  const offline = !device.connected
  // Production-locked cases expose identity only; storage, network and bays are unobserved, not empty.
  const identityOnly = !redacted && plan?.caseReasonCode === 'mp_mobile_ota_required'
  // With the pendant rail off the case cannot scan its bays (Mux boards also report usb_snapshot_valid=false / usbScanPending=true),
  // so railOff takes physical precedence over scanPending.
  const railOff = !redacted && !identityOnly && device.power.rail === 'off' && device.dockedPendants.length === 0
  const scanPendingLive = !redacted && !railOff && Boolean(device.usbScanPending) && device.connected
  const scanPendingOffline = !redacted && !railOff && Boolean(device.usbScanPending) && !device.connected
  const scanPending = scanPendingLive || scanPendingOffline
  const upgradeEnabled = canTriggerUpgrade(device) && !pending
  const fullyUpToDate = !redacted && !jobRunning && !railOff && plan?.caseAction === 'up_to_date' && plan.allPendantsUpToDate
  const hasUpgradeAvailable =
    !redacted &&
    !jobRunning &&
    Boolean(
      plan &&
        (plan.caseAction === 'require_rom_probe' ||
          plan.caseAction === 'upgrade_rom_inactive_slot' ||
          plan.caseAction === 'upgrade_uart_runtime' ||
          (plan.caseAction === 'up_to_date' && plan.hasUpgradeablePendant)),
    )
  // A completed/failed/blocked job stays persisted in case.json; project it once against the current snapshot
  // so stale historical failures or receipts cannot contradict an up-to-date case or trap it promoted at the top.
  const receiptCurrent =
    !hasUpgradeAvailable &&
    !scanPending &&
    !railOff &&
    !plan?.errorMessage &&
    plan?.caseAction === 'up_to_date' &&
    device.dockedPendants.every(
      p => !p.healthWarning && (p.plan?.action === 'up_to_date' || p.recoveryMode || p.plan?.action === 'recovery_required'),
    )
  const unresolvedDockedPendant = (candidate: CaseUpgradeJobSnapshot) =>
    device.dockedPendants.some(
      p =>
        Boolean(p.healthWarning) ||
        candidate.pendantResults.some(
          r => r.pendantRef === p.pendantRef && (r.status === 'failed' || r.status === 'blocked' || r.status === 'unconfirmed'),
        ),
    )
  const visibleJob: CaseUpgradeJobSnapshot | null =
    !job || redacted
      ? null
      : job.state === 'running' || job.doNotUnplug
        ? job
        : job.state === 'completed'
          ? receiptCurrent
            ? job
            : null
          : fullyUpToDate ||
              (!hasUpgradeAvailable &&
                device.connected &&
                !scanPending &&
                !railOff &&
                plan?.caseAction === 'up_to_date' &&
                !unresolvedDockedPendant(job))
            ? null
            : job
  const currentVersionLabel = redacted
    ? tr('暂未读取')
    : formatVisibleVersion(device.displayVersion, device.firmwareVersion, '未知')
  const rawTargetVersion = plan?.caseTargetDisplayVersion ?? plan?.caseTargetVersion ?? null
  const targetVersionLabel = rawTargetVersion ? formatVersionTag(rawTargetVersion) : null
  const caseUpgradeAvailable = (hasUpgradeAvailable || jobRunning) && plan?.caseAction !== 'up_to_date'
  const runningTargetLabel = job?.targetCaseDisplayVersion ? formatVersionTag(job.targetCaseDisplayVersion) : targetVersionLabel
  const bays = redacted || identityOnly ? [] : layoutBays(device.dockedPendants)
  // Light a bay in the artwork only when the firmware proved which bay holds the pendant.
  const occupied = Array.from({ length: CASE_BAY_COUNT }, (_, index) => Boolean(bays[index]?.pendant && bays[index]?.bayLabel !== null))

  const refreshButtonLabel = tr(
    pending === 'case-refresh'
      ? device.connected ? '正在刷新…' : '正在连接…'
      : device.connected ? '刷新状态' : '重新连接',
  )
  const diagButtonLabel = tr(pending === 'case-diag' ? '正在导出…' : '导出诊断')
  const upgradeButtonLabel =
    jobRunning
      ? tr('正在升级…')
      : plan?.caseAction === 'up_to_date' && plan.hasUpgradeablePendant
        ? tr('一键升级在仓吊坠')
        : tr('一键升级至最新固件')

  const firmwareTone = jobRunning
    ? 'is-running'
    : visibleJob?.state === 'failed'
      ? 'is-err'
      : fullyUpToDate
        ? 'is-ok'
        : hasUpgradeAvailable
          ? 'is-upgrade'
          : plan?.caseAction === 'require_mobile_ota_first' || visibleJob?.state === 'blocked'
            ? 'is-warn'
            : 'is-muted'
  const firmwareIcon: IconName =
    visibleJob?.state === 'failed'
      ? 'alert'
      : fullyUpToDate || (plan?.caseAction === 'up_to_date' && !hasUpgradeAvailable)
        ? 'check'
        : plan?.caseAction === 'require_mobile_ota_first'
          ? 'phone'
          : hasUpgradeAvailable || jobRunning
            ? 'upgrade'
            : 'refresh'

  const firmwareTitle = jobRunning
    ? tr(plan?.caseAction === 'up_to_date' ? '正在升级在仓吊坠' : '正在升级至最新正式版')
    : fullyUpToDate
    ? tr('当前已是最新正式版固件')
    : plan?.caseAction === 'require_mobile_ota_first'
      ? tr('请通过即我手机 App 更新充电盒')
      : targetVersionLabel && caseUpgradeAvailable
        ? tr('可升级至最新正式版')
        : plan?.caseAction === 'require_rom_probe'
          ? tr('支持电脑 USB 一键升级至最新正式版')
          : plan?.caseAction === 'up_to_date' && plan.hasUpgradeablePendant
            ? tr('在仓吊坠有可用新固件')
            : plan?.caseAction === 'up_to_date' && railOff
              ? tr('充电盒已是最新，槽位未供电暂未核对吊坠')
              : plan?.caseAction === 'up_to_date' && scanPendingLive
                ? tr('充电盒已是最新，正在扫描在仓吊坠')
                : plan?.caseAction === 'up_to_date' && scanPendingOffline
                  ? tr('充电盒已是最新，上次在仓扫描未完成')
                  : plan?.caseAction === 'up_to_date'
                    ? tr('充电盒已是最新，部分在仓吊坠暂不可升级或待核对')
                    : tr('暂未获取到可升级固件')
  const firmwareDescription = jobRunning
    ? tr('正在自动完成固件升级与核验，完成前请保持 USB 连接与供电。')
    : plan?.stale
      ? tr('当前网络暂未核对最新固件版本，请联网后点击“刷新状态”')
    : plan?.errorMessage
    ? plan.errorMessage
    : offline && hasUpgradeAvailable
      ? tr('充电盒未连接，重新连接 USB 后即可一键升级。')
    : plan?.caseAction === 'require_mobile_ota_first'
      ? tr('当前充电盒启用了硬件安全保护，请打开即我手机 App 通过蓝牙完成固件更新。')
      : plan?.caseAction === 'require_rom_probe'
        ? tr('当前为早期版本充电盒，点击一键升级后将自动核对硬件兼容性并获取最新已发布固件，先升级充电盒并完成启动确认，再逐台升级在仓吊坠，绑定与历史数据保持完好。')
        : plan?.caseAction === 'upgrade_rom_inactive_slot' || plan?.caseAction === 'upgrade_uart_runtime'
          ? tr('升级将分两阶段自动完成：先升级充电盒并等待约 30 秒启动确认，再逐台升级在仓吊坠。')
          : plan?.caseAction === 'up_to_date' && plan.hasUpgradeablePendant
            ? tr('充电盒已是最新版本，点击即可通过 USB 逐台升级在仓吊坠。')
            : fullyUpToDate
              ? tr(device.dockedPendants.length > 0 ? '充电盒与在仓吊坠均无需更新。' : '充电盒已是最新正式版，无需更新。')
              : plan?.caseAction === 'up_to_date' && railOff
                ? tr('充电盒已是最新正式版。当前槽位未供电，接通电源后点击「刷新状态」即可核对在仓吊坠。')
                : plan?.caseAction === 'up_to_date' && scanPendingLive
                  ? tr('充电盒正在完成槽位扫描，请保持吊坠在仓并稍后点击「刷新状态」获取完整吊坠状态。')
                  : plan?.caseAction === 'up_to_date' && scanPendingOffline
                    ? tr('上次连接时充电盒尚未完成在仓吊坠扫描，请重新连接 USB 后点击「刷新状态」。')
                    : plan?.caseAction === 'up_to_date'
                      ? tr('充电盒已是最新版本，但部分在仓吊坠暂未满足升级条件或处于恢复模式，请查看在仓吊坠列表。')
                      : tr('点击「刷新状态」重新检查云端最新正式版固件。')

  const restrictedReasonCode = plan?.caseReasonCode
  const restrictedTitle = isEnvironmentRestrictionCode(restrictedReasonCode)
    ? tr('当前运行环境不一致，已拦截操作')
    : isAuthRestrictionCode(restrictedReasonCode)
      ? tr('当前账号暂不可管理该充电盒')
      : tr('暂未完成设备核验')
  const restrictedPendantNotice = isEnvironmentRestrictionCode(restrictedReasonCode)
    ? tr('当前充电盒与登录环境不一致，出于隔离保护未读取在仓吊坠。请切换至对应环境后点击「刷新状态」。')
    : isAuthRestrictionCode(restrictedReasonCode)
      ? tr('当前充电盒未通过账号归属校验，出于隐私保护未读取在仓吊坠。请核对登录账号或绑定状态后点击「刷新状态」。')
      : tr('暂未完成设备核验，尚未读取在仓吊坠状态。请核对网络与连接后点击「刷新状态」。')
  const pendantCount = device.dockedPendants.length
  const pendantCountBadge = railOff
    ? tr('未检测')
    : pendantCount > CASE_BAY_COUNT
      ? String(pendantCount)
      : scanPendingLive
    ? device.dockedPendants.length > 0
      ? `${device.dockedPendants.length} / ${CASE_BAY_COUNT} · ${tr('扫描中')}`
      : tr('扫描中')
    : scanPendingOffline
      ? device.dockedPendants.length > 0
        ? `${device.dockedPendants.length} / ${CASE_BAY_COUNT} · ${tr('待复核')}`
        : tr('扫描未完成')
      : `${pendantCount} / ${CASE_BAY_COUNT}`

  const progressPct = visibleJob ? Math.max(0, Math.min(100, Math.round(visibleJob.progressPct))) : 0
  const activeStepIdx = visibleJob ? upgradeStageIndex(visibleJob.stage) : 0
  const milestones = [tr('核验下载'), tr('写入充电盒'), tr('重启确认'), tr('完成核验')]
  // Only offer the primary action when it can run now or is merely waiting on a short-lived lock.
  const showUpgradeAction = hasUpgradeAvailable && !offline
  // Routine firmware maintenance sits at the bottom so everyday status & bays stay on top;
  // active/unsafe/failed jobs promote directly under the hero so progress & do-not-unplug never scroll out of view.
  const firmwarePromoted =
    jobRunning || Boolean(visibleJob?.doNotUnplug) || visibleJob?.state === 'failed' || visibleJob?.state === 'blocked'
  const showHeroUpdateJump = !redacted && !firmwarePromoted && hasUpgradeAvailable && !offline
  const heroUpdateJumpLabel =
    caseUpgradeAvailable && targetVersionLabel
      ? `${tr('可更新')} ${targetVersionLabel}`
      : plan?.caseAction === 'up_to_date' && plan.hasUpgradeablePendant
        ? tr('吊坠可更新')
        : tr('有新固件')
  const compactFirmware = !firmwarePromoted && !hasUpgradeAvailable

  const firmwareContent = (
    <>
      <div className={`arkme-case-upgrade-head ${compactFirmware ? 'is-compact' : ''}`}>
        <div className={`arkme-case-fw-emblem ${firmwareTone} ${compactFirmware ? 'is-compact' : ''}`} aria-hidden="true">
          {jobRunning ? <span className="arkme-case-live-dot" /> : <CaseIcon name={firmwareIcon} size={compactFirmware ? 16 : 18} />}
        </div>
        <div className="arkme-case-upgrade-copy">
          <div className="arkme-case-upgrade-title-row">
            <strong>{firmwareTitle}</strong>
            {(jobRunning ? runningTargetLabel : targetVersionLabel) && caseUpgradeAvailable && (
              <span className="arkme-case-version-flow">
                <span>{currentVersionLabel}</span>
                <CaseIcon name="arrowRight" size={12} />
                <strong>{jobRunning ? runningTargetLabel : targetVersionLabel}</strong>
              </span>
            )}
          </div>
          <p className="arkme-case-muted">{firmwareDescription}</p>
          {plan?.caseReleaseNotes && caseUpgradeAvailable && !jobRunning && (
            <p className="arkme-case-release-notes">
              <span>{tr('版本说明')}</span>
              {plan.caseReleaseNotes}
            </p>
          )}
        </div>
        {fullyUpToDate && device.displayVersion && (
          <span className="arkme-case-pill is-ok arkme-case-maint-status">{formatVersionTag(device.displayVersion)}</span>
        )}
        {showUpgradeAction && (
          <button
            type="button"
            aria-label={upgradeButtonLabel}
            data-arkme-hover="none"
            className="arkme-rec-button arkme-rec-primary arkme-case-upgrade-cta"
            disabled={!upgradeEnabled}
            onClick={() => {
              const frozen = buildFrozenUpgradeConfirmation(device)
              if (frozen.targets.length === 0) onStartUpgrade(frozen.constraints)
              else setConfirmUpgrade(frozen)
            }}
          >
            <CaseIcon name="upgrade" size={14} />
            <span>{upgradeButtonLabel}</span>
          </button>
        )}
      </div>

      {visibleJob && visibleJob.state === 'completed' && (
        <div className="arkme-case-verified-receipt" role="status">
          <div className="arkme-case-verified-receipt-line">
            <span className="arkme-case-receipt-icon" aria-hidden="true">
              <CaseIcon name="check" size={12} />
            </span>
            <strong>{visibleJob.currentStepLabel}</strong>
            <span>{formatCompletionDetail(visibleJob, device.dockedPendants.length)}</span>
          </div>
          <JobPendantList job={visibleJob} />
        </div>
      )}

      {visibleJob && visibleJob.state !== 'completed' && (
        <div className={`arkme-case-job is-${visibleJob.state}`} role="status">
          {visibleJob.doNotUnplug && (
            <p role="alert" className="arkme-case-danger-banner">
              <CaseIcon name="plug" size={15} />
              <span>{tr('升级进行中，请勿拔出 USB 数据线或断开电源')}</span>
            </p>
          )}
          {visibleJob.state === 'running' && (
            <ol className="arkme-case-stepper" aria-hidden="true">
              {milestones.map((label, idx) => (
                <li key={label} className={idx < activeStepIdx ? 'is-done' : idx === activeStepIdx ? 'is-active' : 'is-todo'}>
                  <span className="arkme-case-step-node">
                    {idx < activeStepIdx ? <CaseIcon name="check" size={10} /> : idx + 1}
                  </span>
                  <span>{label}</span>
                </li>
              ))}
            </ol>
          )}
          <div className="arkme-case-job-head">
            <strong>{visibleJob.currentStepLabel}</strong>
            <span className="arkme-case-job-pct">{progressPct}%</span>
          </div>
          <div
            className={`arkme-case-progress-track is-${visibleJob.state}`}
            role="progressbar"
            aria-label={tr('固件升级进度')}
            aria-valuemin={0}
            aria-valuemax={100}
            aria-valuenow={progressPct}
          >
            <div className="arkme-case-progress-fill" style={{ width: `${progressPct}%` }} />
          </div>
          <p className="arkme-case-job-detail">{formatCompletionDetail(visibleJob, device.dockedPendants.length)}</p>
          <JobPendantList job={visibleJob} />
        </div>
      )}
    </>
  )

  return (
    <div className="arkme-case-workspace">
      <header className="arkme-case-hero">
        <CaseHardwareArtwork connected={device.connected} running={jobRunning} occupied={occupied} />
        <div className="arkme-case-hero-identity">
          <h2>{device.name}</h2>
          <div className="arkme-case-hero-meta">
            <span className={`arkme-case-conn-status ${device.connected ? 'is-online' : 'is-offline'}`}>
              <span className="arkme-case-conn-dot" aria-hidden="true" />
              {tr(device.connected ? 'USB 已连接' : '未连接')}
            </span>
            {!device.connected && <span className="arkme-case-meta-note">{tr('上次连接时的数据')}</span>}
            <span className="arkme-case-meta-sep" aria-hidden="true" />
            <span className="arkme-case-version-meta">
              {tr('固件')}
              <span className={`arkme-case-version-value ${redacted ? 'is-unknown' : ''}`}>{currentVersionLabel}</span>
              {showHeroUpdateJump && (
                <button
                  type="button"
                  data-arkme-hover="none"
                  aria-label={tr('跳转到固件更新')}
                  className="arkme-case-update-jump"
                  onClick={() => maintenanceRef.current?.scrollIntoView?.({ behavior: 'smooth', block: 'nearest' })}
                >
                  <span>{heroUpdateJumpLabel}</span>
                  <CaseIcon name="arrowDown" size={11} />
                </button>
              )}
            </span>
            <span className="arkme-case-meta-sep" aria-hidden="true" />
            {device.environment === 'production' ? (
              <span>{environmentLabel(device.environment)}</span>
            ) : (
              <span className="arkme-case-pill is-warn">{environmentLabel(device.environment)}</span>
            )}
          </div>
        </div>
        <div className="arkme-case-actions">
          <button
            type="button"
            aria-label={refreshButtonLabel}
            data-arkme-hover={offline ? 'none' : undefined}
            className={`arkme-rec-button arkme-case-tool-btn ${offline ? 'arkme-rec-primary' : ''}`}
            disabled={Boolean(pending) || jobRunning}
            onClick={onRefresh}
          >
            <CaseIcon name="refresh" size={14} className={pending === 'case-refresh' ? 'arkme-case-spin' : undefined} />
            <span>{refreshButtonLabel}</span>
          </button>
        </div>
      </header>

      {!offline && (device.ownershipWiping || device.otaState === 'pending_verify') && (
        <div className="arkme-case-alerts" role="status">
          {device.ownershipWiping && (
            <p className="arkme-case-banner is-warn">
              <CaseIcon name="alert" size={15} />
              <span>{tr('充电盒正在执行解绑清理，清理完成前已暂停固件升级。')}</span>
            </p>
          )}
          {device.otaState === 'pending_verify' && (
            <p className="arkme-case-banner is-warn">
              <CaseIcon name="shield" size={15} />
              <span>{tr('充电盒新固件正在进行启动稳定性确认，请保持供电与 USB 连接约 30 秒。')}</span>
            </p>
          )}
        </div>
      )}

      {redacted ? (
        <section className="arkme-case-card arkme-case-restricted" role="status" aria-label={restrictedTitle}>
          <span className="arkme-case-restricted-emblem" aria-hidden="true">
            <CaseIcon name="shield" size={22} />
          </span>
          <h3>{restrictedTitle}</h3>
          {plan?.errorMessage && <p>{plan.errorMessage}</p>}
          <p className="arkme-case-muted">{restrictedPendantNotice}</p>
          <button
            type="button"
            aria-label={diagButtonLabel}
            className="arkme-rec-button arkme-rec-ghost arkme-case-restricted-diag"
            disabled={Boolean(pending)}
            onClick={onExportDiagnostics}
          >
            <CaseIcon name="download" size={14} />
            <span>{diagButtonLabel}</span>
          </button>
        </section>
      ) : (
        <>
          {firmwarePromoted && (
            <section className="arkme-case-section" aria-label={tr('固件更新')}>
              <div className="arkme-case-section-head">
                <h3>{tr('固件更新')}</h3>
              </div>
              <div className={`arkme-case-card arkme-case-firmware ${firmwareTone}`}>
                {firmwareContent}
              </div>
            </section>
          )}

          {!identityOnly && (
            <section className={`arkme-case-card arkme-case-status ${offline ? 'is-stale' : ''}`} aria-label={tr('设备状态')}>
              <StatusCell icon="bolt" label={tr('电量与供电')} summary={powerSummary(device.power, offline)} />
              <StatusCell icon="sd" label={tr('存储卡')} summary={sdSummary(device.sd)} />
              <StatusCell icon="wifi" label={tr('网络与同步')} summary={networkSummary(device)} />
            </section>
          )}

          {identityOnly ? (
            <p className="arkme-case-identity-note" role="status">
              <CaseIcon name="shield" size={15} />
              <span>{tr('硬件安全保护下，电脑端仅可读取设备身份；存储卡、网络与在仓吊坠请在即我手机 App 中查看。')}</span>
            </p>
          ) : (
            <section className="arkme-case-section" aria-label={tr('在仓吊坠')}>
              <div className="arkme-case-section-head">
                <h3>{tr('在仓吊坠')}</h3>
                <span className="arkme-case-count-pill">{pendantCountBadge}</span>
              </div>
              <ul className="arkme-case-bays">
                {bays.map(slot => {
                  if (!slot.pendant) {
                    return (
                      <li key={slot.key} className={`arkme-case-bay ${scanPending ? 'is-scanning' : railOff ? 'is-unpowered' : 'is-empty'}`}>
                        <span className="arkme-case-bay-label">{slot.bayLabel !== null ? `${tr('槽位')} ${slot.bayLabel}` : tr('空槽位')}</span>
                        <div className="arkme-case-bay-placeholder">
                          <CaseIcon name="pendant" size={18} />
                          <span>{scanPendingLive ? tr('扫描中…') : scanPendingOffline ? tr('待复核') : railOff ? tr('槽位未供电') : tr('未放入吊坠')}</span>
                        </div>
                      </li>
                    )
                  }
                  const pendant = slot.pendant
                  const badge = pendantStatusBadge(pendant)
                  const reasonHint = pendantReadReasonHint(pendant.readReason)
                  return (
                    <li key={slot.key} className={`arkme-case-bay is-occupied is-${badge.tone}`}>
                      <div className="arkme-case-bay-top">
                        <span className="arkme-case-bay-label">{slot.bayLabel !== null ? `${tr('槽位')} ${slot.bayLabel}` : tr('在仓')}</span>
                        <span className={`arkme-case-pill is-${badge.tone}`}>{badge.label}</span>
                      </div>
                      <div className="arkme-case-bay-body">
                        <span className={`arkme-case-pendant-glyph is-${badge.tone}`} aria-hidden="true">
                          <CaseIcon name="pendant" size={17} />
                        </span>
                        <div className="arkme-case-pendant-id">
                          <strong>{tr('吊坠')} {pendant.shortId}</strong>
                          <p className="arkme-case-muted">
                            {tr('固件')} {formatVisibleVersion(pendant.displayVersion, pendant.firmwareVersion, '暂未读取')}
                          </p>
                        </div>
                      </div>
                      {reasonHint && <p className="arkme-case-pendant-note">{reasonHint}</p>}
                      {pendant.healthWarning && <p className="arkme-case-pendant-warning">{pendant.healthWarning.detail}</p>}
                    </li>
                  )
                })}
              </ul>
              {(scanPending || device.dockedPendants.length === 0) && (
                <p className="arkme-case-bays-hint" role="status">
                  {scanPendingLive
                    ? device.dockedPendants.length > 0
                      ? tr('充电盒仍在扫描其余槽位，请稍后点击「刷新状态」查看完整在仓吊坠。')
                      : tr('充电盒正在扫描在仓吊坠，请保持吊坠放好并稍后点击「刷新状态」。')
                    : scanPendingOffline
                      ? device.dockedPendants.length > 0
                        ? tr('上次连接时其余槽位尚未完成扫描，请重新连接 USB 后点击「刷新状态」。')
                        : tr('上次连接时在仓吊坠扫描尚未完成，请重新连接 USB 后点击「刷新状态」。')
                      : railOff
                        ? tr('充电盒当前未给槽位供电（如电量过低），暂时无法检测在仓吊坠，接通电源后点击「刷新状态」。')
                        : tr('当前未检测到在仓吊坠。将吊坠放回充电盒并确保触点接触良好后，点击「刷新状态」。')}
                </p>
              )}
            </section>
          )}

          <section ref={maintenanceRef} className="arkme-case-section" aria-label={tr('设备维护')}>
            <div className="arkme-case-section-head">
              <h3>{tr('设备维护')}</h3>
            </div>
            <div className="arkme-case-card arkme-case-maintenance">
              {!firmwarePromoted && (
                <div className={`arkme-case-maint-row arkme-case-firmware-row ${firmwareTone} ${compactFirmware ? 'is-compact' : ''}`}>
                  {firmwareContent}
                </div>
              )}
              <div className="arkme-case-maint-row arkme-case-diag-row">
                <div className="arkme-case-upgrade-head is-compact">
                  <div className="arkme-case-fw-emblem is-compact" aria-hidden="true">
                    <CaseIcon name="download" size={16} />
                  </div>
                  <div className="arkme-case-upgrade-copy">
                    <div className="arkme-case-upgrade-title-row">
                      <strong>{tr('设备诊断')}</strong>
                    </div>
                    <p className="arkme-case-muted">{tr('导出脱敏运行状态与日志，用于问题排查')}</p>
                  </div>
                  <button
                    type="button"
                    aria-label={diagButtonLabel}
                    className="arkme-rec-button arkme-case-maint-btn"
                    disabled={Boolean(pending)}
                    onClick={onExportDiagnostics}
                  >
                    {diagButtonLabel}
                  </button>
                </div>
              </div>
            </div>
          </section>
        </>
      )}
      {confirmUpgrade && (
        <UpgradeConfirmDialog
          device={device}
          targets={confirmUpgrade.targets}
          releaseNotes={plan?.caseReleaseNotes ?? null}
          submitting={pending === 'case-upgrade'}
          onCancel={() => setConfirmUpgrade(null)}
          onConfirm={() => {
            const frozenConstraints = confirmUpgrade.constraints
            setConfirmUpgrade(null)
            onStartUpgrade(frozenConstraints)
          }}
        />
      )}
    </div>
  )
}
