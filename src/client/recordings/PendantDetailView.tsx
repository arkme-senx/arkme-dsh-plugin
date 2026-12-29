// PARITY_SPEC: docs/feature-parity/local-case-usb-management.md (跨端对齐必读：对标 iOS 吊坠详情页)
import { useState } from 'react'
import {
  CaretRight,
  Check,
  Copy,
  Microphone,
  ShieldCheck,
  Trash,
  Warning,
} from './DeviceIcons.js'
import type { ProjectedPendantView } from '../../local-device/cloud-contract.js'
import { tr } from '../locale.js'

export function PendantDetailView({
  pendant,
  busyAction,
  onSelectCase,
  onRemovePendant,
}: {
  pendant: ProjectedPendantView
  busyAction: string
  onSelectCase(caseId: string): void
  onRemovePendant(): void
}) {
  const [copied, setCopied] = useState(false)
  const [confirmRemoveOpen, setConfirmRemoveOpen] = useState(false)

  const copySerial = () => {
    if (typeof navigator !== 'undefined' && navigator.clipboard?.writeText) {
      void navigator.clipboard.writeText(pendant.id).catch(() => undefined)
    }
    setCopied(true)
    setTimeout(() => setCopied(false), 1800)
  }

  return (
    <div className="arkme-case-workspace arkme-pendant-workspace">
      {/* 1. Top Status Card */}
      <section className="arkme-case-card arkme-cloud-conn-card" aria-label={tr('吊坠状态')}>
        <div className="arkme-cloud-conn-main">
          <div className={`arkme-cloud-conn-emblem is-${pendant.statusTone}`} aria-hidden="true">
            <Microphone size={20} />
          </div>
          <div className="arkme-cloud-conn-copy">
            <div className="arkme-cloud-conn-title-row">
              <h2>{pendant.name}</h2>
              <span className={`arkme-case-pill is-${pendant.statusTone}`}>
                {tr(pendant.statusLabel)}
              </span>
            </div>
            <p className="arkme-case-muted">{tr(pendant.detailSubtitle)}</p>
          </div>
        </div>

        {pendant.inlineSync && (
          <div className={`arkme-pendant-inline-sync is-${pendant.inlineSync.tone}`} role="status">
            <div className="arkme-pendant-inline-sync-head">
              <strong>{tr(pendant.inlineSync.label)}</strong>
              {pendant.inlineSync.detail && <small>{pendant.inlineSync.detail}</small>}
            </div>
            {pendant.inlineSync.active && pendant.inlineSync.percent !== null && (
              <div className="arkme-case-bar" aria-hidden="true">
                <div
                  className="arkme-case-bar-fill is-blue"
                  style={{ width: `${Math.max(4, pendant.inlineSync.percent)}%` }}
                />
              </div>
            )}
          </div>
        )}

        {pendant.badBlocksNotice && (
          <p className="arkme-case-banner is-warn arkme-cloud-safety-note" role="status">
            <Warning size={15} aria-hidden="true" />
            <span>{tr(pendant.badBlocksNotice)}</span>
          </p>
        )}

        {pendant.healthWarning && (
          <p className="arkme-case-banner is-warn arkme-cloud-safety-note" role="status">
            <Warning size={15} aria-hidden="true" />
            <span>{pendant.healthWarning}</span>
          </p>
        )}
      </section>

      {/* 2. About Card */}
      <section className="arkme-case-section" aria-label={tr('关于')}>
        <div className="arkme-case-section-head">
          <h3>{tr('关于')}</h3>
        </div>
        <div className="arkme-case-card arkme-entity-list">
          <div className="arkme-about-row">
            <span className="arkme-entity-row-label">{tr('序列号')}</span>
            <div className="arkme-about-value">
              <code>{pendant.id}</code>
              <button type="button" className="arkme-rec-button arkme-case-mini-btn" onClick={copySerial}>
                {copied ? <Check size={13} aria-hidden="true" /> : <Copy size={13} aria-hidden="true" />}
                <span>{tr(copied ? '已复制' : '复制')}</span>
              </button>
            </div>
          </div>

          <div className="arkme-about-row">
            <span className="arkme-entity-row-label">{tr('所属充电盒')}</span>
            <div className="arkme-about-value">
              {pendant.assignedCaseId && pendant.assignedCaseShortId ? (
                <button
                  type="button"
                  className="arkme-rec-link arkme-inline-link-btn"
                  onClick={() => onSelectCase(pendant.assignedCaseId!)}
                >
                  <span>{`${tr('充电盒')} ${pendant.assignedCaseShortId}`}</span>
                  <CaretRight size={13} aria-hidden="true" />
                </button>
              ) : (
                <span className="arkme-case-muted">{tr('未关联充电盒')}</span>
              )}
            </div>
          </div>

          {pendant.borrowedInOtherCase && pendant.hostCaseId && pendant.hostCaseShortId && (
            <div className="arkme-about-row">
              <span className="arkme-entity-row-label">{tr('当前位置')}</span>
              <div className="arkme-about-value">
                <button
                  type="button"
                  className="arkme-rec-link arkme-inline-link-btn"
                  onClick={() => onSelectCase(pendant.hostCaseId!)}
                >
                  <span>{`${tr('充电盒')} ${pendant.hostCaseShortId}`}</span>
                  <CaretRight size={13} aria-hidden="true" />
                </button>
              </div>
            </div>
          )}

          <div className="arkme-about-row">
            <span className="arkme-entity-row-label">{tr('固件版本')}</span>
            <div className="arkme-about-value">
              <strong>{tr(pendant.firmwareVersionLabel)}</strong>
            </div>
          </div>

          <div className="arkme-about-row">
            <span className="arkme-entity-row-label">{tr('固件更新与设置')}</span>
            <div className="arkme-about-value">
              <span className="arkme-case-muted">
                {pendant.recoveryMode
                  ? tr('请在手机即我 App 中按指引修复')
                  : pendant.borrowedInOtherCase
                    ? tr('请放回所属充电盒后通过电脑 USB 或手机即我 App 更新')
                    : tr('放回充电盒后可通过电脑 USB 或手机即我 App 检查更新')}
              </span>
            </div>
          </div>
        </div>
      </section>

      {/* 3. Danger Zone: Remove Pendant */}
      <section className="arkme-case-section" aria-label={tr('移除设备')}>
        <div className="arkme-case-card arkme-danger-footer">
          <button
            type="button"
            className="arkme-danger-button"
            aria-label={tr('移除这颗吊坠')}
            disabled={!pendant.canRemove || Boolean(busyAction)}
            onClick={() => setConfirmRemoveOpen(true)}
          >
            <Trash size={15} aria-hidden="true" />
            <span>{tr('移除这颗吊坠')}</span>
          </button>
          {pendant.removeBlockedReason && (
            <p className="arkme-case-muted" style={{ textAlign: 'center', marginTop: 6 }}>
              {tr(pendant.removeBlockedReason)}
            </p>
          )}
        </div>
      </section>

      {confirmRemoveOpen && (
        <div className="arkme-case-modal-backdrop" role="presentation" onClick={() => setConfirmRemoveOpen(false)}>
          <div
            className="arkme-case-modal"
            role="dialog"
            aria-modal="true"
            aria-label={tr('确认移除这颗吊坠')}
            onClick={event => event.stopPropagation()}
          >
            <div className="arkme-case-modal-head">
              <div className="arkme-case-modal-title">
                <ShieldCheck size={18} aria-hidden="true" />
                <h3>{tr('确认移除这颗吊坠')}</h3>
              </div>
            </div>
            <div className="arkme-case-modal-body">
              <p>
                {tr('移除后将从当前即我账号立即解绑该吊坠，吊坠内尚未上传的录音将在重新绑定或清理时丢失，不可恢复。')}
              </p>
              {pendant.removeHasActiveTransfer && (
                <p className="arkme-case-danger-banner" role="alert">
                  <Warning size={15} aria-hidden="true" />
                  <span>{tr('检测到所属或所在充电盒可能正在同步或上传录音，立即移除可能导致这部分录音丢失。')}</span>
                </p>
              )}
            </div>
            <div className="arkme-case-modal-foot">
              <button type="button" className="arkme-rec-button" onClick={() => setConfirmRemoveOpen(false)}>
                {tr('取消')}
              </button>
              <button
                type="button"
                className="arkme-rec-button arkme-rec-danger-primary"
                aria-label={tr('确认移除')}
                disabled={Boolean(busyAction)}
                onClick={() => {
                  setConfirmRemoveOpen(false)
                  onRemovePendant()
                }}
              >
                {tr('确认移除')}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  )
}
