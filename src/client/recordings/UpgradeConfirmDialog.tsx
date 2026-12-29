// PARITY_SPEC: docs/feature-parity/local-case-usb-management.md (跨端对齐必读：升级前冻结目标清单、真实包体积与防拔线确认弹窗)
import { useEffect } from 'react'
import { ArrowRight, Plug, ShieldCheck, X } from './DeviceIcons.js'
import type { CaseUpgradeConfirmConstraints, LocalCaseDevice } from '../../local-case/contract.js'
import { tr } from '../locale.js'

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
  constraints: CaseUpgradeConfirmConstraints
}

function formatVersion(ver: string | null | undefined): string {
  if (!ver) return tr('当前版本')
  if (ver === 'engineering') return tr('早期工程版本')
  const trimmed = ver.trim()
  return /^v?\d+\.\d+\.\d+/.test(trimmed) ? (trimmed.startsWith('v') ? trimmed : `v${trimmed}`) : trimmed
}

function formatPackageBytes(sizeBytes: number | null): string | null {
  if (sizeBytes === null || !Number.isFinite(sizeBytes) || sizeBytes <= 0) return null
  if (sizeBytes >= 1_000_000) return `${(sizeBytes / 1_000_000).toFixed(2)} MB`
  return `${Math.max(1, Math.round(sizeBytes / 1000))} KB`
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
  for (const pendant of device.dockedPendants) {
    if (
      pendant.plan &&
      pendant.plan.available &&
      (pendant.plan.action === 'upgrade_uart_runtime' || pendant.plan.action === 'blocked_by_case')
    ) {
      pendants.push({
        pendantRef: pendant.pendantRef,
        targetVersion: pendant.plan.targetDisplayVersion ?? pendant.plan.targetVersion ?? null,
      })
    }
  }
  return {
    caseId: device.id,
    planCheckedAtMillis: plan?.checkedAtMillis ?? null,
    targets,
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
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape' && !submitting) {
        event.stopPropagation()
        onCancel()
      }
    }
    window.addEventListener('keydown', onKey, true)
    return () => window.removeEventListener('keydown', onKey, true)
  }, [onCancel, submitting])

  return (
    <div className="arkme-case-modal-backdrop" role="presentation" onClick={() => { if (!submitting) onCancel() }}>
      <div
        className="arkme-case-modal"
        role="dialog"
        aria-modal="true"
        aria-label={tr('确认开始升级')}
        onClick={event => event.stopPropagation()}
      >
        <div className="arkme-case-modal-head">
          <div className="arkme-case-modal-title">
            <ShieldCheck size={18} aria-hidden="true" />
            <h3>{tr('确认开始升级')}</h3>
          </div>
          <button
            type="button"
            className="arkme-rec-icon-button"
            aria-label={tr('取消')}
            disabled={submitting}
            onClick={onCancel}
          >
            <X size={16} aria-hidden="true" />
          </button>
        </div>

        <div className="arkme-case-modal-body">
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
            <span>{tr('升级开始后请勿拔出 USB 数据线或取出在仓吊坠，直至界面提示核验完成。')}</span>
          </p>
          {device.dockedPendants.some(p => p.recoveryMode) && (
            <p className="arkme-case-muted">
              {tr('处于恢复模式的吊坠将在本次升级中跳过，请在手机即我 App 中按指引处理。')}
            </p>
          )}
        </div>

        <div className="arkme-case-modal-foot">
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
        </div>
      </div>
    </div>
  )
}
