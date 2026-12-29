// PARITY_SPEC: docs/feature-parity/local-case-usb-management.md (跨端对齐必读：升级前冻结目标清单、真实包体积与防拔线确认弹窗)
import { ArrowRight, Plug, ShieldCheck } from './DeviceIcons.js'
import type { CaseUpgradeConfirmConstraints, LocalCaseDevice } from '../../local-case/contract.js'
import { tr } from '../locale.js'
import { CaseModalDialog } from './CaseModalDialog.js'
import { formatPackageBytes, formatVisibleVersion } from './device-format.js'

export interface FrozenUpgradeTargetItem {
  key: string
  name: string
  currentVersion: string
  targetVersion: string
  sizeBytes: number | null
}

export interface FrozenUpgradeConfirmation {
  caseId: string
  planCheckedAtMillis: number | null
  targets: FrozenUpgradeTargetItem[]
  releaseNotes: string | null
  constraints: CaseUpgradeConfirmConstraints
}

function formatVersion(ver: string | null | undefined): string {
  return formatVisibleVersion(ver === 'engineering' ? null : ver, ver, '当前版本')
}

export function collectFrozenUpgradeTargets(device: LocalCaseDevice): FrozenUpgradeTargetItem[] {
  const targets: FrozenUpgradeTargetItem[] = []
  const plan = device.firmwarePlan
  if (!plan) return targets

  if (
    plan.caseAction === 'upgrade_uart_runtime' ||
    plan.caseAction === 'upgrade_rom_inactive_slot' ||
    plan.caseAction === 'require_rom_probe'
  ) {
    targets.push({
      key: `case:${device.id}`,
      name: device.name,
      currentVersion: formatVersion(device.displayVersion ?? device.firmwareVersion),
      targetVersion: formatVersion(plan.caseTargetDisplayVersion ?? plan.caseTargetVersion ?? '最新正式版'),
      sizeBytes: plan.caseSizeBytes ?? null,
    })
  }

  for (const pendant of device.dockedPendants) {
    if (
      pendant.plan &&
      pendant.plan.available &&
      (pendant.plan.action === 'upgrade_uart_runtime' || pendant.plan.action === 'blocked_by_case')
    ) {
      targets.push({
        key: `pendant:${pendant.pendantRef}`,
        name: `${tr('吊坠')} ${pendant.shortId}`,
        currentVersion: formatVersion(pendant.displayVersion ?? pendant.firmwareVersion),
        targetVersion: formatVersion(pendant.plan.targetDisplayVersion ?? pendant.plan.targetVersion ?? '最新正式版'),
        sizeBytes: pendant.plan.sizeBytes ?? null,
      })
    }
  }
  return targets
}

/** Freeze both display targets and Host execution constraints at confirmation open time. */
export function buildFrozenUpgradeConfirmation(device: LocalCaseDevice): FrozenUpgradeConfirmation {
  const plan = device.firmwarePlan
  const targets = collectFrozenUpgradeTargets(device)
  const pendants: CaseUpgradeConfirmConstraints['pendants'] = []
  const notes: string[] = []
  const caseUpgrading =
    plan?.caseAction === 'upgrade_uart_runtime' ||
    plan?.caseAction === 'upgrade_rom_inactive_slot' ||
    plan?.caseAction === 'require_rom_probe'
  const caseNotes = caseUpgrading ? plan?.caseReleaseNotes?.trim() : undefined
  if (caseNotes) notes.push(caseNotes)
  for (const pendant of device.dockedPendants) {
    if (
      pendant.plan &&
      pendant.plan.available &&
      (pendant.plan.action === 'upgrade_uart_runtime' || pendant.plan.action === 'blocked_by_case')
    ) {
      pendants.push({
        pendantRef: pendant.pendantRef,
        shortId: pendant.shortId,
        targetVersion: pendant.plan.targetDisplayVersion ?? pendant.plan.targetVersion ?? null,
      })
      const pNotes = pendant.plan.releaseNotes?.trim()
      if (pNotes && !notes.includes(pNotes)) notes.push(pNotes)
    }
  }
  return {
    caseId: device.id,
    planCheckedAtMillis: plan?.checkedAtMillis ?? null,
    targets,
    releaseNotes: notes.length > 0 ? notes.join('\n') : null,
    constraints: {
      caseAction: plan?.caseAction ?? null,
      caseTargetVersion: plan?.caseTargetDisplayVersion ?? plan?.caseTargetVersion ?? null,
      pendants,
    },
  }
}

export function UpgradeConfirmDialog({
  device,
  targets,
  releaseNotes,
  submitting,
  onConfirm,
  onCancel,
}: {
  device: LocalCaseDevice
  targets: readonly FrozenUpgradeTargetItem[]
  releaseNotes: string | null
  submitting: boolean
  onConfirm(): void
  onCancel(): void
}) {
  return (
    <CaseModalDialog
      ariaLabel={tr('确认开始升级')}
      title={tr('确认开始升级')}
      icon={<ShieldCheck size={18} aria-hidden="true" />}
      busy={submitting}
      onClose={onCancel}
      footer={
        <>
          <button type="button" className="arkme-rec-button" disabled={submitting} onClick={onCancel}>
            {tr('取消')}
          </button>
          <button
            type="button"
            className="arkme-rec-button arkme-rec-primary"
            aria-label={tr('确认开始升级')}
            disabled={submitting}
            onClick={onConfirm}
          >
            {tr(submitting ? '正在启动升级…' : '确认开始升级')}
          </button>
        </>
      }
    >
      <p className="arkme-case-muted">
        {tr('即将通过 USB 为以下设备下载并写入官方正式版固件：')}
      </p>

      <ul className="arkme-case-confirm-targets">
        {targets.map(item => {
          const sizeText = formatPackageBytes(item.sizeBytes)
          return (
            <li key={item.key}>
              <div className="arkme-case-confirm-target-main">
                <strong>{item.name}</strong>
                <span className="arkme-case-version-flow">
                  <span>{item.currentVersion}</span>
                  <ArrowRight size={11} aria-hidden="true" />
                  <strong>{item.targetVersion}</strong>
                </span>
              </div>
              {sizeText && <small className="arkme-case-muted">{tr('固件包大小')} {sizeText}</small>}
            </li>
          )
        })}
      </ul>

      {releaseNotes && (
        <div className="arkme-case-release-notes">
          <span>{tr('版本说明')}</span>
          {releaseNotes}
        </div>
      )}

      <p className="arkme-case-danger-banner" role="alert">
        <Plug size={15} aria-hidden="true" />
        <span>{tr('升级开始后请勿拔出 USB 数据线或取出盒内吊坠，直至界面提示核验完成。')}</span>
      </p>
      {device.dockedPendants.some(p => p.recoveryMode) && (
        <p className="arkme-case-muted">
          {tr('处于恢复模式的吊坠将在本次升级中跳过，请在手机即我 App 中按指引处理。')}
        </p>
      )}
    </CaseModalDialog>
  )
}
