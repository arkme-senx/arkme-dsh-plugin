// PARITY_SPEC: docs/feature-parity/local-case-usb-management.md (跨端对齐必读：受限脱敏态、扫描中态与 Mux 停泊仓吊坠诚实展示)
import type { CaseDockedPendantSnapshot, CaseUpgradeJobSnapshot, LocalCaseDevice } from '../../local-case/contract.js'
import { tr } from '../locale.js'

const formatGigabytes = (value: number | null): string => {
  if (value === null || !Number.isFinite(value) || value < 0) return '—'
  if (value >= 1000 * 1000 * 1000) return `${(value / (1000 * 1000 * 1000)).toFixed(1)} GB`
  if (value >= 1000 * 1000) return `${(value / (1000 * 1000)).toFixed(1)} MB`
  return `${Math.round(value / 1000)} KB`
}

function CaseIcon({
  name,
  size = 16,
  className,
}: {
  name: 'refresh' | 'download' | 'bolt' | 'sd' | 'wifi' | 'check' | 'upgrade' | 'alert' | 'shield' | 'pendant' | 'arrowRight' | 'plug'
  size?: number | undefined
  className?: string | undefined
}) {
  const paths: Record<typeof name, string> = {
    refresh: 'M20 11a8 8 0 1 0 2 5.3M20 4v7h-7',
    download: 'M12 3v12m0 0-4.5-4.5M12 15l4.5-4.5M4 19h16',
    bolt: 'M13 2 4.5 13H12l-1 9 8.5-11H12l1-9Z',
    sd: 'M7 3h8l4 4v14H5V5a2 2 0 0 1 2-2Zm2 4v3m3-3v3m3-2v2',
    wifi: 'M5 12.6a10 10 0 0 1 14 0M8.5 16.1a5 5 0 0 1 7 0M12 19.5h.01',
    check: 'M20 6 9 17l-5-5',
    upgrade: 'M12 19V5m0 0-5 5m5-5 5 5',
    alert: 'M12 9v4m0 4h.01M10.3 3.9 2.6 17.5A2 2 0 0 0 4.3 20.5h15.4a2 2 0 0 0 1.7-3L13.7 3.9a2 2 0 0 0-3.4 0Z',
    shield: 'M12 3 5 6v6c0 4.5 3 7.8 7 9 4-1.2 7-4.5 7-9V6l-7-3Z',
    pendant: 'M9 3h6v3H9V3Zm-1 3h8a3 3 0 0 1 3 3v8a4 4 0 0 1-4 4H9a4 4 0 0 1-4-4V9a3 3 0 0 1 3-3Zm4 5v4',
    arrowRight: 'M5 12h14m0 0-5-5m5 5-5 5',
    plug: 'M9 3v5m6-5v5M7 8h10v3a5 5 0 0 1-10 0V8Zm5 8v5',
  }
  return (
    <svg
      aria-hidden="true"
      className={className}
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.75"
      strokeLinecap="round"
      strokeLinejoin="round"
    >
      <path d={paths[name]} />
    </svg>
  )
}

function CaseHardwareArtwork({ connected, running }: { connected: boolean; running: boolean }) {
  return (
    <div className={`arkme-case-artwork ${running ? 'is-running' : connected ? 'is-connected' : 'is-offline'}`} aria-hidden="true">
      <svg width="34" height="34" viewBox="0 0 36 36" fill="none">
        <rect x="4" y="6" width="28" height="24" rx="8" stroke="currentColor" strokeWidth="1.7" opacity="0.92" />
        <path d="M5 15h26" stroke="currentColor" strokeWidth="1.35" opacity="0.34" />
        <rect x="10.5" y="19" width="5" height="6.5" rx="2.2" stroke="currentColor" strokeWidth="1.2" opacity="0.45" />
        <rect x="20.5" y="19" width="5" height="6.5" rx="2.2" stroke="currentColor" strokeWidth="1.2" opacity="0.45" />
        <circle cx="18" cy="10.8" r="1.8" className="arkme-case-artwork-led" />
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

function powerSummary(power: LocalCaseDevice['power'], redacted: boolean): {
  value: string
  unit: string | null
  sub: string
  ratio: number | null
  tone: 'ok' | 'warn' | 'muted'
} {
  if (redacted) {
    return { value: tr('暂未读取'), unit: null, sub: tr('校验通过后显示供电状态'), ratio: null, tone: 'muted' }
  }
  const parts: string[] = []
  if (power.externalPower === true) parts.push(tr('外接 USB 供电'))
  if (power.charging === true) parts.push(tr('充电中'))
  else if (power.externalPower === false) parts.push(tr('电池供电'))
  if (power.batteryMv !== null) parts.push(`${(power.batteryMv / 1000).toFixed(2)} V`)

  const value =
    power.batteryPct !== null
      ? `${power.batteryPct}%`
      : power.batteryMv !== null
        ? `${(power.batteryMv / 1000).toFixed(2)} V`
        : power.externalPower === true
          ? tr('外接供电')
          : tr('未上报')
  const unit = power.batteryPct !== null && power.batteryMv !== null ? `${(power.batteryMv / 1000).toFixed(2)} V` : null
  const sub =
    power.batteryPct === null && power.batteryMv === null && power.externalPower === true && power.charging !== true
      ? tr('USB 供电正常')
      : parts.length > 0
        ? parts.join(' · ')
        : tr('供电状态正常')
  const ratio = power.batteryPct !== null ? Math.max(0, Math.min(1, power.batteryPct / 100)) : null
  const tone =
    power.batteryPct !== null && power.batteryPct <= 15 && power.externalPower !== true
      ? 'warn'
      : power.externalPower === true || power.batteryPct !== null
        ? 'ok'
        : 'muted'
  return { value, unit, sub, ratio, tone }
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

function sdSummary(sd: LocalCaseDevice['sd'], redacted: boolean): {
  value: string
  unit: string | null
  sub: string
  usedRatio: number | null
  tone: 'ok' | 'warn' | 'muted'
} {
  if (redacted) {
    return { value: tr('暂未读取'), unit: null, sub: tr('校验通过后显示存储卡状态'), usedRatio: null, tone: 'muted' }
  }
  const healthWarn = sd.health === 'degraded' || sd.health === 'replace'
  if (sd.mounted === false) {
    const hint = sdUnmountedHint(sd.state)
    return { value: hint.value, unit: null, sub: hint.sub, usedRatio: null, tone: hint.warn ? 'warn' : 'muted' }
  }
  if (sd.mounted === true) {
    const hasCapacity = sd.freeBytes !== null && sd.totalBytes !== null && sd.totalBytes > 0
    const usedRatio = hasCapacity ? Math.max(0, Math.min(1, (sd.totalBytes! - sd.freeBytes!) / sd.totalBytes!)) : null
    const unit = hasCapacity ? `/ ${formatGigabytes(sd.totalBytes)}` : null
    const healthNote =
      sd.health === 'replace'
        ? tr('存储卡健康告警，建议更换')
        : sd.health === 'degraded'
          ? tr('存储卡性能降级')
          : hasCapacity
            ? tr('可用空间正常')
            : tr('已挂载')
    return {
      value: sd.freeBytes !== null ? formatGigabytes(sd.freeBytes) : tr('已挂载'),
      unit,
      sub: healthNote,
      usedRatio,
      tone: healthWarn || (usedRatio !== null && usedRatio >= 0.9) ? 'warn' : 'ok',
    }
  }
  return { value: tr('未上报'), unit: null, sub: tr('较早固件未上报存储卡详情'), usedRatio: null, tone: 'muted' }
}

function networkSummary(device: LocalCaseDevice, redacted: boolean): { value: string; sub: string; tone: 'ok' | 'blue' | 'muted' } {
  if (redacted) {
    return { value: tr('暂未读取'), sub: tr('校验通过后显示网络与同步状态'), tone: 'muted' }
  }
  const tasks: string[] = []
  if (device.syncRunning) tasks.push(tr('正在同步吊坠'))
  if (device.uploadRunning) tasks.push(tr('正在云端上传'))
  else if (device.uploadPaused) tasks.push(tr('上传已暂停'))
  const taskNote = tasks.length > 0 ? tasks.join(' · ') : tr('后台空闲')
  const activeSync = device.syncRunning || device.uploadRunning

  if (device.wifi.connected === true) {
    return {
      value: device.wifi.ssid ? device.wifi.ssid : tr('Wi-Fi 已连接'),
      sub: taskNote,
      tone: activeSync ? 'blue' : 'ok',
    }
  }
  if (device.wifi.connected === false) {
    return {
      value: device.wifi.configured === false ? tr('未配网') : tr('未连接 Wi-Fi'),
      sub: device.wifi.configured === true ? `${tr('已保存网络')} · ${taskNote}` : taskNote,
      tone: activeSync ? 'blue' : 'muted',
    }
  }
  return { value: tr('未上报'), sub: taskNote, tone: 'muted' }
}

function canTriggerUpgrade(device: LocalCaseDevice): boolean {
  if (!device.connected || device.ownershipWiping || device.telemetryRedacted) return false
  if (device.upgradeJob?.state === 'running') return false
  if (device.upgradeJob?.errorCode === 'PENDANT_COMMIT_OUTCOME_UNKNOWN') return false
  if (device.dockedPendants.some(p => p.healthWarning?.errorCode === 'PENDANT_COMMIT_OUTCOME_UNKNOWN')) return false
  const plan = device.firmwarePlan
  if (!plan) return false
  if (
    plan.caseAction === 'upgrade_rom_inactive_slot' ||
    plan.caseAction === 'upgrade_uart_runtime' ||
    plan.caseAction === 'require_rom_probe'
  ) {
    return true
  }
  return plan.caseAction === 'up_to_date' && plan.hasUpgradeablePendant
}

function pendantStatusBadge(pendant: CaseDockedPendantSnapshot): { label: string; tone: 'ok' | 'blue' | 'warn' | 'muted' } {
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

function formatVisibleVersion(displayVersion: string | null, firmwareVersion: string | null, emptyLabel: string): string {
  if (displayVersion) return displayVersion
  if (firmwareVersion === 'engineering') return tr('早期工程版本')
  if (firmwareVersion) return firmwareVersion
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
  onStartUpgrade(): void
  onExportDiagnostics(): void
}) {
  const redacted = Boolean(device.telemetryRedacted)
  const scanPendingLive = !redacted && Boolean(device.usbScanPending) && device.connected
  const scanPendingOffline = !redacted && Boolean(device.usbScanPending) && !device.connected
  const power = powerSummary(device.power, redacted)
  const sd = sdSummary(device.sd, redacted)
  const network = networkSummary(device, redacted)
  const plan = device.firmwarePlan
  const job = device.upgradeJob
  const jobRunning = job?.state === 'running'
  const upgradeEnabled = canTriggerUpgrade(device) && !pending
  const fullyUpToDate = !redacted && !jobRunning && plan?.caseAction === 'up_to_date' && plan.allPendantsUpToDate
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
  const currentVersionLabel = redacted
    ? tr('暂未读取')
    : formatVisibleVersion(device.displayVersion, device.firmwareVersion, '未知')
  const targetVersionLabel = plan?.caseTargetDisplayVersion ?? plan?.caseTargetVersion ?? null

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
    : job?.state === 'failed'
      ? 'is-err'
      : fullyUpToDate
        ? 'is-ok'
        : hasUpgradeAvailable
          ? 'is-upgrade'
          : redacted || plan?.caseAction === 'require_mobile_ota_first' || job?.state === 'blocked'
            ? 'is-warn'
            : 'is-muted'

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
  const pendantCountBadge = redacted
    ? tr('暂未读取')
    : scanPendingLive
      ? device.dockedPendants.length > 0
        ? `${device.dockedPendants.length} / 2 · ${tr('扫描中')}`
        : tr('扫描中')
      : scanPendingOffline
        ? device.dockedPendants.length > 0
          ? `${device.dockedPendants.length} / 2 · ${tr('待复核')}`
          : tr('扫描未完成')
        : `${device.dockedPendants.length} / 2`

  const progressPct = job ? Math.max(0, Math.min(100, Math.round(job.progressPct))) : 0
  const activeStepIdx = job ? upgradeStageIndex(job.stage) : 0
  const milestones = [tr('核验下载'), tr('写入充电盒'), tr('重启确认'), tr('完成核验')]

  return (
    <div className="arkme-case-workspace">
      <header className="arkme-case-hero">
        <div className="arkme-case-hero-main">
          <CaseHardwareArtwork connected={device.connected} running={jobRunning} />
          <div className="arkme-case-hero-identity">
            <div className="arkme-case-title-line">
              <h2>{device.name}</h2>
              <span className={`arkme-case-pill ${device.environment === 'test' ? 'is-warn' : 'is-blue'}`}>
                {environmentLabel(device.environment)}
              </span>
              {device.otaState === 'pending_verify' && (
                <span className="arkme-case-pill is-warn">{tr('启动确认中')}</span>
              )}
            </div>
            <div className="arkme-case-hero-meta">
              <span className={`arkme-case-conn-status ${device.connected ? 'is-online' : 'is-offline'}`}>
                <span className="arkme-case-conn-dot" aria-hidden="true" />
                {tr(device.connected ? 'USB 已连接' : '未连接')}
              </span>
              <span className="arkme-case-meta-sep" aria-hidden="true">·</span>
              <span className="arkme-case-version-meta">
                {tr('当前版本')}
                <span className={`arkme-case-version-chip ${device.firmwareVersion === 'engineering' ? 'is-eng' : ''}`}>
                  {currentVersionLabel}
                </span>
              </span>
            </div>
          </div>
        </div>
        <div className="arkme-case-actions">
          <button
            type="button"
            aria-label={refreshButtonLabel}
            className="arkme-rec-button arkme-case-tool-btn"
            disabled={Boolean(pending) || jobRunning}
            onClick={onRefresh}
          >
            <CaseIcon name="refresh" size={14} className={pending === 'case-refresh' ? 'arkme-case-spin' : undefined} />
            <span>{refreshButtonLabel}</span>
          </button>
          <button
            type="button"
            aria-label={diagButtonLabel}
            className="arkme-rec-button arkme-case-tool-btn"
            disabled={Boolean(pending)}
            onClick={onExportDiagnostics}
          >
            <CaseIcon name="download" size={14} />
            <span>{diagButtonLabel}</span>
          </button>
        </div>
      </header>

      {(device.ownershipWiping || device.sd.health === 'replace' || device.otaState === 'pending_verify') && (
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
          {device.sd.health === 'replace' && (
            <p className="arkme-case-banner is-warn">
              <CaseIcon name="alert" size={15} />
              <span>{tr('存储卡健康告警，建议更换')}</span>
            </p>
          )}
        </div>
      )}

      <div className="arkme-case-telemetry">
        <div className="arkme-case-stat">
          <div className="arkme-case-stat-head">
            <span className={`arkme-case-stat-icon is-${power.tone}`}>
              <CaseIcon name="bolt" size={14} />
            </span>
            <span className="arkme-case-stat-label">{tr('电量与供电')}</span>
            <span className={`arkme-case-stat-dot is-${power.tone}`} aria-hidden="true" />
          </div>
          <div className="arkme-case-stat-val-row">
            <strong>{power.value}</strong>
            {power.unit && <span className="arkme-case-stat-unit">{power.unit}</span>}
          </div>
          {power.ratio !== null && (
            <div className="arkme-case-bar" aria-hidden="true">
              <div className={`arkme-case-bar-fill is-${power.tone}`} style={{ width: `${Math.round(power.ratio * 100)}%` }} />
            </div>
          )}
          <small className="arkme-case-metric-sub">{power.sub}</small>
        </div>

        <div className="arkme-case-stat">
          <div className="arkme-case-stat-head">
            <span className={`arkme-case-stat-icon is-${sd.tone}`}>
              <CaseIcon name="sd" size={14} />
            </span>
            <span className="arkme-case-stat-label">{tr('存储卡')}</span>
            <span className={`arkme-case-stat-dot is-${sd.tone}`} aria-hidden="true" />
          </div>
          <div className="arkme-case-stat-val-row">
            <strong>{sd.value}</strong>
            {sd.unit && <span className="arkme-case-stat-unit">{sd.unit}</span>}
          </div>
          {sd.usedRatio !== null && (
            <div className="arkme-case-bar" aria-hidden="true">
              <div className={`arkme-case-bar-fill is-${sd.tone}`} style={{ width: `${Math.max(4, Math.round(sd.usedRatio * 100))}%` }} />
            </div>
          )}
          <small className={`arkme-case-metric-sub ${sd.tone === 'warn' ? 'is-warn' : ''}`}>{sd.sub}</small>
        </div>

        <div className="arkme-case-stat">
          <div className="arkme-case-stat-head">
            <span className={`arkme-case-stat-icon is-${network.tone}`}>
              <CaseIcon name="wifi" size={14} />
            </span>
            <span className="arkme-case-stat-label">{tr('网络与同步')}</span>
            <span className={`arkme-case-stat-dot is-${network.tone}`} aria-hidden="true" />
          </div>
          <div className="arkme-case-stat-val-row">
            <strong>{network.value}</strong>
          </div>
          <small className="arkme-case-metric-sub">{network.sub}</small>
        </div>
      </div>

      <section className="arkme-case-section" aria-label={tr('USB 固件升级')}>
        <div className="arkme-case-section-head">
          <h3>{tr('USB 固件升级')}</h3>
          {targetVersionLabel && hasUpgradeAvailable && (
            <span className="arkme-case-version-flow">
              <span>{currentVersionLabel}</span>
              <CaseIcon name="arrowRight" size={12} />
              <strong>{targetVersionLabel}</strong>
            </span>
          )}
        </div>
        <div className={`arkme-case-card arkme-case-firmware ${firmwareTone}`}>
          <div className="arkme-case-upgrade-head">
            <div className={`arkme-case-fw-emblem ${firmwareTone}`} aria-hidden="true">
              <CaseIcon
                name={
                  fullyUpToDate
                    ? 'check'
                    : job?.state === 'failed'
                      ? 'alert'
                      : redacted || plan?.caseAction === 'require_mobile_ota_first'
                        ? 'shield'
                        : 'upgrade'
                }
                size={18}
              />
            </div>
            <div className="arkme-case-upgrade-copy">
              <div className="arkme-case-upgrade-title-row">
                <strong>
                  {redacted
                    ? restrictedTitle
                    : fullyUpToDate
                      ? tr('当前已是最新正式版固件')
                      : plan?.caseAction === 'require_mobile_ota_first'
                        ? tr('请通过即我手机 App 更新充电盒')
                        : targetVersionLabel
                          ? `${tr('可升级至最新正式版')} ${targetVersionLabel}`
                          : plan?.caseAction === 'require_rom_probe'
                            ? tr('支持电脑 USB 一键升级至最新正式版')
                            : plan?.caseAction === 'up_to_date' && plan.hasUpgradeablePendant
                              ? tr('在仓吊坠有可用新固件')
                              : plan?.caseAction === 'up_to_date' && scanPendingLive
                                ? tr('充电盒已是最新，正在扫描在仓吊坠')
                                : plan?.caseAction === 'up_to_date' && scanPendingOffline
                                  ? tr('充电盒已是最新，上次在仓扫描未完成')
                                  : plan?.caseAction === 'up_to_date'
                                    ? tr('充电盒已是最新，部分在仓吊坠暂不可升级或待核对')
                                    : tr('暂未获取到可升级固件')}
                </strong>
                {fullyUpToDate && device.displayVersion && (
                  <span className="arkme-case-pill is-ok">{`v${device.displayVersion}`}</span>
                )}
              </div>
              <p className="arkme-case-muted">
                {plan?.errorMessage
                  ? plan.errorMessage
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
                            : plan?.caseAction === 'up_to_date' && scanPendingLive
                              ? tr('充电盒正在完成槽位扫描，请保持吊坠在仓并稍后点击「刷新状态」获取完整吊坠状态。')
                              : plan?.caseAction === 'up_to_date' && scanPendingOffline
                                ? tr('上次连接时充电盒尚未完成在仓吊坠扫描，请重新连接 USB 后点击「刷新状态」。')
                                : plan?.caseAction === 'up_to_date'
                                  ? tr('充电盒已是最新版本，但部分在仓吊坠暂未满足升级条件或处于恢复模式，请查看下方吊坠列表。')
                                  : tr('点击「刷新状态」重新检查云端最新正式版固件。')}
              </p>
              {plan?.caseReleaseNotes && (
                <p className="arkme-case-release-notes">{tr('版本说明')}：{plan.caseReleaseNotes}</p>
              )}
            </div>
            {fullyUpToDate ? (
              <span className="arkme-case-verified-pill">
                <CaseIcon name="check" size={14} />
                <span>{tr('已是最新')}</span>
              </span>
            ) : (
              <button
                type="button"
                aria-label={upgradeButtonLabel}
                className={`arkme-rec-button ${upgradeEnabled ? 'arkme-rec-primary arkme-case-upgrade-cta' : 'arkme-case-upgrade-muted'}`}
                disabled={!upgradeEnabled}
                onClick={onStartUpgrade}
              >
                {jobRunning ? (
                  <span className="arkme-case-live-dot" aria-hidden="true" />
                ) : upgradeEnabled ? (
                  <CaseIcon name="upgrade" size={14} />
                ) : null}
                <span>{upgradeButtonLabel}</span>
              </button>
            )}
          </div>

          {job && job.state === 'completed' && fullyUpToDate && (
            <div className="arkme-case-verified-receipt" role="status">
              <div className="arkme-case-verified-receipt-line">
                <span className="arkme-case-receipt-icon" aria-hidden="true">
                  <CaseIcon name="check" size={13} />
                </span>
                <strong>{job.currentStepLabel}</strong>
                <span className="arkme-case-meta-sep" aria-hidden="true">·</span>
                <span>{formatCompletionDetail(job, device.dockedPendants.length)}</span>
              </div>
              {job.pendantResults.length > 0 && (
                <ul className="arkme-case-job-pendants">
                  {job.pendantResults.map(item => (
                    <li key={item.pendantRef}>
                      <span>{tr('吊坠')} {item.shortId}</span>
                      <span className={`arkme-case-pill is-${item.status === 'succeeded' || item.status === 'skipped' ? 'ok' : item.status === 'failed' ? 'err' : item.status === 'recovery_required' || item.status === 'blocked' || item.status === 'unconfirmed' ? 'warn' : 'blue'}`}>
                        {pendantJobStatusLabel(item.status)}
                      </span>
                      <small>{item.detail}</small>
                    </li>
                  ))}
                </ul>
              )}
            </div>
          )}

          {job && !(job.state === 'completed' && fullyUpToDate) && (
            <div className={`arkme-case-job is-${job.state}`} role="status">
              {job.doNotUnplug && (
                <p role="alert" className="arkme-case-danger-banner">
                  <CaseIcon name="plug" size={15} />
                  <span>{tr('升级进行中，请勿拔出 USB 数据线或断开电源')}</span>
                </p>
              )}
              {job.state === 'running' && (
                <ol className="arkme-case-stepper" aria-hidden="true">
                  {milestones.map((label, idx) => (
                    <li
                      key={label}
                      className={idx < activeStepIdx ? 'is-done' : idx === activeStepIdx ? 'is-active' : 'is-todo'}
                    >
                      <span className="arkme-case-step-node">
                        {idx < activeStepIdx ? <CaseIcon name="check" size={10} /> : idx + 1}
                      </span>
                      <span>{label}</span>
                    </li>
                  ))}
                </ol>
              )}
              <div className="arkme-case-job-head">
                <strong>{job.currentStepLabel}</strong>
                <span className="arkme-case-job-pct">{progressPct}%</span>
              </div>
              <div
                className={`arkme-case-progress-track is-${job.state}`}
                role="progressbar"
                aria-label={tr('固件升级进度')}
                aria-valuemin={0}
                aria-valuemax={100}
                aria-valuenow={progressPct}
              >
                <div className="arkme-case-progress-fill" style={{ width: `${progressPct}%` }} />
              </div>
              <p className="arkme-case-job-detail">{formatCompletionDetail(job, device.dockedPendants.length)}</p>
              {job.pendantResults.length > 0 && (
                <ul className="arkme-case-job-pendants">
                  {job.pendantResults.map(item => (
                    <li key={item.pendantRef}>
                      <span>{tr('吊坠')} {item.shortId}</span>
                      <span className={`arkme-case-pill is-${item.status === 'succeeded' || item.status === 'skipped' ? 'ok' : item.status === 'failed' ? 'err' : item.status === 'recovery_required' || item.status === 'blocked' || item.status === 'unconfirmed' ? 'warn' : 'blue'}`}>
                        {pendantJobStatusLabel(item.status)}
                      </span>
                      <small>{item.detail}</small>
                    </li>
                  ))}
                </ul>
              )}
            </div>
          )}
        </div>
      </section>

      <section className="arkme-case-section" aria-label={tr('在仓吊坠')}>
        <div className="arkme-case-section-head">
          <h3>{tr('在仓吊坠')}</h3>
          <span className="arkme-case-count-pill">{pendantCountBadge}</span>
        </div>
        {redacted ? (
          <div className="arkme-case-card arkme-case-bays-empty-wrap" role="status">
            <p className="arkme-case-muted arkme-case-bays-hint">{restrictedPendantNotice}</p>
          </div>
        ) : device.dockedPendants.length === 0 ? (
          scanPendingLive || scanPendingOffline ? (
            <div className="arkme-case-card arkme-case-bays-empty-wrap" role="status">
              <p className="arkme-case-muted arkme-case-bays-hint">
                {scanPendingLive
                  ? tr('充电盒正在扫描在仓吊坠，请保持吊坠放好并稍后点击「刷新状态」。')
                  : tr('上次连接时在仓吊坠扫描尚未完成，请重新连接 USB 后点击「刷新状态」。')}
              </p>
            </div>
          ) : (
            <div className="arkme-case-card arkme-case-bays-empty-wrap">
              <div className="arkme-case-bays-grid" aria-hidden="true">
                {[1, 2].map(slot => (
                  <div key={slot} className="arkme-case-bay-empty">
                    <span className="arkme-case-bay-icon">
                      <CaseIcon name="pendant" size={16} />
                    </span>
                    <div>
                      <strong>{tr('槽位')} {slot}</strong>
                      <span>{tr('未放入吊坠')}</span>
                    </div>
                  </div>
                ))}
              </div>
              <p className="arkme-case-muted arkme-case-bays-hint">
                {tr('当前未检测到在仓吊坠。将吊坠放回充电盒并确保触点接触良好后，点击「刷新状态」。')}
              </p>
            </div>
          )
        ) : (
          <>
            <ul className="arkme-case-pendant-grid">
              {device.dockedPendants.map(pendant => {
                const badge = pendantStatusBadge(pendant)
                const reasonHint = pendantReadReasonHint(pendant.readReason)
                return (
                  <li key={pendant.pendantRef} className="arkme-case-pendant-card">
                    <div className="arkme-case-pendant-top">
                      <span className={`arkme-case-pendant-glyph is-${badge.tone}`} aria-hidden="true">
                        <CaseIcon name="pendant" size={16} />
                      </span>
                      <div className="arkme-case-pendant-id">
                        <strong>
                          {tr('吊坠')} {pendant.shortId}
                          {pendant.bay !== null ? ` · ${tr('槽位')} ${pendant.bay}` : ''}
                        </strong>
                        <p className="arkme-case-muted">
                          {tr('固件版本')}：{formatVisibleVersion(pendant.displayVersion, pendant.firmwareVersion, '暂未读取')}
                          {reasonHint ? ` · ${reasonHint}` : ''}
                        </p>
                      </div>
                      <span className={`arkme-case-pill is-${badge.tone}`}>{badge.label}</span>
                    </div>
                    {pendant.healthWarning && (
                      <p className="arkme-case-pendant-warning">{pendant.healthWarning.detail}</p>
                    )}
                  </li>
                )
              })}
            </ul>
            {(scanPendingLive || scanPendingOffline) && (
              <p className="arkme-case-muted arkme-case-bays-hint" role="status">
                {scanPendingLive
                  ? tr('充电盒仍在扫描其余槽位，请稍后点击「刷新状态」查看完整在仓吊坠。')
                  : tr('上次连接时其余槽位尚未完成扫描，请重新连接 USB 后点击「刷新状态」。')}
              </p>
            )}
          </>
        )}
      </section>
    </div>
  )
}
