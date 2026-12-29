// PARITY_SPEC: docs/feature-parity/local-case-usb-management.md (跨端对齐必读：升级任务收敛投影、4 步进度条、完成回执与逐颗吊坠结果)
import { Check, Plug } from './DeviceIcons.js'
import type { CaseUpgradeJobSnapshot, LocalCaseDevice } from '../../local-case/contract.js'
import { tr } from '../locale.js'

const UPGRADE_MILESTONES = ['核验下载', '写入充电盒', '重启确认', '完成核验'] as const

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

export function formatUpgradeJobDetail(job: CaseUpgradeJobSnapshot, pendantCount: number): string {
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

/**
 * Single authoritative convergence rule projecting persisted `case.json` upgradeJob against the latest case snapshot:
 * - Active / doNotUnplug jobs are always promoted.
 * - Completed receipts stay visible only while the current snapshot still reflects an up-to-date state.
 * - Historical failed/blocked jobs disappear once the case & all docked pendants have converged to up_to_date.
 */
export function resolveVisibleCaseUpgradeJob(device: LocalCaseDevice | null | undefined): CaseUpgradeJobSnapshot | null {
  if (!device || device.telemetryRedacted) return null
  const job = device.upgradeJob
  if (!job) return null
  if (job.state === 'running' || job.doNotUnplug) return job

  const plan = device.firmwarePlan
  const identityOnly = plan?.caseReasonCode === 'mp_mobile_ota_required'
  const railOff = !identityOnly && device.power.rail === 'off' && device.dockedPendants.length === 0
  const scanPending = !railOff && Boolean(device.usbScanPending)
  const hasUpgradeAvailable = Boolean(
    plan &&
      (plan.caseAction === 'require_rom_probe' ||
        plan.caseAction === 'upgrade_rom_inactive_slot' ||
        plan.caseAction === 'upgrade_uart_runtime' ||
        (plan.caseAction === 'up_to_date' && plan.hasUpgradeablePendant)),
  )
  const fullyUpToDate = !railOff && plan?.caseAction === 'up_to_date' && plan.allPendantsUpToDate

  if (job.state === 'completed') {
    const receiptCurrent =
      !hasUpgradeAvailable &&
      !scanPending &&
      !railOff &&
      !plan?.errorMessage &&
      plan?.caseAction === 'up_to_date' &&
      device.dockedPendants.every(
        p => !p.healthWarning && (p.plan?.action === 'up_to_date' || p.recoveryMode || p.plan?.action === 'recovery_required'),
      )
    return receiptCurrent ? job : null
  }

  const unresolvedDockedPendant = device.dockedPendants.some(
    p =>
      Boolean(p.healthWarning) ||
      job.pendantResults.some(
        r => r.pendantRef === p.pendantRef && (r.status === 'failed' || r.status === 'blocked' || r.status === 'unconfirmed'),
      ),
  )
  const convergedUpToDate =
    fullyUpToDate ||
    (!hasUpgradeAvailable &&
      device.connected &&
      !scanPending &&
      !railOff &&
      plan?.caseAction === 'up_to_date' &&
      !unresolvedDockedPendant)
  return convergedUpToDate ? null : job
}

export function JobPendantList({ job }: { job: CaseUpgradeJobSnapshot }) {
  if (job.pendantResults.length === 0) return null
  return (
    <ul className="arkme-case-job-pendants">
      {job.pendantResults.map(item => (
        <li key={item.pendantRef}>
          <span className="arkme-case-job-pendant-name">{`${tr('吊坠')} ${item.shortId}`}</span>
          <span className={`arkme-case-pill is-${pendantJobStatusTone(item.status)}`}>{pendantJobStatusLabel(item.status)}</span>
          <small>{item.detail}</small>
        </li>
      ))}
    </ul>
  )
}

export function CaseUpgradeJobCard({
  job,
  dockedPendantCount,
  standaloneCard = false,
}: {
  job: CaseUpgradeJobSnapshot
  dockedPendantCount: number
  standaloneCard?: boolean
}) {
  const progressPct = Math.max(0, Math.min(100, Math.round(job.progressPct)))
  const activeStepIdx = upgradeStageIndex(job.stage)

  if (job.state === 'completed') {
    const receipt = (
      <div className={`arkme-case-verified-receipt${standaloneCard ? ' is-standalone' : ''}`} role="status">
        <div className="arkme-case-verified-receipt-line">
          <span className="arkme-case-receipt-icon" aria-hidden="true">
            <Check size={12} weight="bold" />
          </span>
          <strong>{job.currentStepLabel}</strong>
          <span>{formatUpgradeJobDetail(job, dockedPendantCount)}</span>
        </div>
        <JobPendantList job={job} />
      </div>
    )
    return standaloneCard ? (
      <section className="arkme-case-card arkme-case-firmware is-ok" aria-label={tr('固件更新')}>
        {receipt}
      </section>
    ) : (
      receipt
    )
  }

  const body = (
    <div className={`arkme-case-job is-${job.state}${standaloneCard ? ' is-standalone' : ''}`} role="status">
      {job.doNotUnplug && (
        <p role="alert" className="arkme-case-danger-banner">
          <Plug size={15} aria-hidden="true" />
          <span>{tr('升级进行中，请勿拔出 USB 数据线或断开电源')}</span>
        </p>
      )}
      {job.state === 'running' && (
        <ol className="arkme-case-stepper" aria-hidden="true">
          {UPGRADE_MILESTONES.map((label, idx) => (
            <li key={label} className={idx < activeStepIdx ? 'is-done' : idx === activeStepIdx ? 'is-active' : 'is-todo'}>
              <span className="arkme-case-step-node">
                {idx < activeStepIdx ? <Check size={10} weight="bold" /> : idx + 1}
              </span>
              <span>{tr(label)}</span>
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
      <p className="arkme-case-job-detail">{formatUpgradeJobDetail(job, dockedPendantCount)}</p>
      <JobPendantList job={job} />
    </div>
  )

  return standaloneCard ? (
    <section
      className={`arkme-case-card arkme-case-firmware is-${job.state === 'failed' ? 'err' : job.state === 'blocked' ? 'warn' : 'running'}`}
      aria-label={tr('固件更新')}
    >
      {body}
    </section>
  ) : (
    body
  )
}
