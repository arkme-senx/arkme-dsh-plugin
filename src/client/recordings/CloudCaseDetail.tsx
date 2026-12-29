// PARITY_SPEC: docs/feature-parity/local-case-usb-management.md (跨端对齐必读：对标 iOS v3.2 实体亲密性充电盒详情页)
import { useEffect, useState } from 'react'
import {
  ArrowsClockwise,
  CaretRight,
  Check,
  Cloud,
  Copy,
  DownloadSimple,
  HardDrives,
  Lightning,
  Microphone,
  Plug,
  Plus,
  ShieldCheck,
  Trash,
  Warning,
  WifiHigh,
} from './DeviceIcons.js'
import type { CaseUpgradeConfirmConstraints } from '../../local-case/contract.js'
import type {
  ProjectedCaseView,
  ProjectedPendingAdoption,
  RemoveNowExpectedStates,
} from '../../local-device/cloud-contract.js'
import { tr } from '../locale.js'
import { BoxUploadPill } from './BoxUploadPill.js'
import { LocalCaseDetail } from './LocalCaseDetail.js'
import type { FrozenRemovalRequest } from './PendantDetailView.js'
import {
  buildFrozenUpgradeConfirmation,
  UpgradeConfirmDialog,
  type FrozenUpgradeConfirmation,
} from './UpgradeConfirmDialog.js'

function stableStatesKey(states: RemoveNowExpectedStates | null): string {
  if (!states) return ''
  return JSON.stringify(
    Object.keys(states)
      .sort()
      .map(key => [key, states[key]]),
  )
}

export function CloudCaseDetail({
  accountKey,
  view,
  busyAction,
  desktopUsbSupported,
  onRefreshCloud,
  onConnectOrRefreshUsb,
  onStartUpgrade,
  onExportDiagnostics,
  onSelectPendant,
  onAdoptPendant,
  onRemoveSet,
  onStaleRemovalDismissed,
  onOpenWifi,
  onOpenStorage,
}: {
  accountKey: string
  view: ProjectedCaseView
  busyAction: string
  desktopUsbSupported: boolean
  onRefreshCloud(): void
  onConnectOrRefreshUsb(): void
  onStartUpgrade(constraints?: CaseUpgradeConfirmConstraints): void
  onExportDiagnostics(): void
  onSelectPendant(pendantId: string): void
  onAdoptPendant(adoption: ProjectedPendingAdoption): void
  onRemoveSet(frozen: FrozenRemovalRequest): void
  onStaleRemovalDismissed?: ((reason: string) => void) | undefined
  onOpenWifi?: (() => void) | undefined
  onOpenStorage?: (() => void) | undefined
}) {
  const [copiedSerial, setCopiedSerial] = useState(false)
  const [pendingRemoval, setPendingRemoval] = useState<FrozenRemovalRequest | null>(null)
  const [confirmUpgrade, setConfirmUpgrade] = useState<FrozenUpgradeConfirmation | null>(null)

  const currentRemoveIdsKey = view.removeSetTargetIds.join(',')
  const currentRemoveStatesKey = stableStatesKey(view.removeSetExpectedStates)

  useEffect(() => {
    if (!pendingRemoval) return
    const mismatch =
      pendingRemoval.accountKey !== accountKey ||
      pendingRemoval.targetKey !== view.viewKey ||
      !view.canRemoveSet ||
      pendingRemoval.deviceIds.join(',') !== currentRemoveIdsKey ||
      stableStatesKey(pendingRemoval.expectedStates) !== currentRemoveStatesKey
    if (mismatch) {
      setPendingRemoval(null)
      onStaleRemovalDismissed?.('设备清单或绑定状态已更新，已取消本次移除确认，请核对后重新操作。')
    }
  }, [
    accountKey,
    currentRemoveIdsKey,
    currentRemoveStatesKey,
    onStaleRemovalDismissed,
    pendingRemoval,
    view.canRemoveSet,
    view.viewKey,
  ])

  useEffect(() => {
    if (!confirmUpgrade) return
    const currentPlanTs = view.localCase?.firmwarePlan?.checkedAtMillis ?? null
    if (!view.localCase || confirmUpgrade.caseId !== view.localCase.id || confirmUpgrade.planCheckedAtMillis !== currentPlanTs) {
      setConfirmUpgrade(null)
    }
  }, [confirmUpgrade, view.localCase])

  // Restricted or unbound local-only USB case renders the dedicated safe LocalCaseDetail view.
  if (view.localCase?.telemetryRedacted || (!view.boundInCloud && view.localCase)) {
    return (
      <LocalCaseDetail
        device={view.localCase}
        pending={busyAction}
        onRefresh={onConnectOrRefreshUsb}
        onStartUpgrade={onStartUpgrade}
        onExportDiagnostics={onExportDiagnostics}
      />
    )
  }

  const localCase = view.localCase
  const job = localCase?.upgradeJob ?? null
  const jobPromoted = Boolean(
    job &&
      (job.state === 'running' ||
        job.doNotUnplug ||
        job.state === 'failed' ||
        job.state === 'blocked'),
  )
  const canUpgradeNow = Boolean(
    localCase &&
      view.authorization.canUpgradeUsb &&
      !job?.doNotUnplug &&
      job?.state !== 'running' &&
      localCase.firmwarePlan &&
      !localCase.firmwarePlan.stale &&
      (localCase.firmwarePlan.caseAction === 'upgrade_uart_runtime' ||
        localCase.firmwarePlan.caseAction === 'upgrade_rom_inactive_slot' ||
        localCase.firmwarePlan.caseAction === 'require_rom_probe' ||
        (localCase.firmwarePlan.caseAction === 'up_to_date' && localCase.firmwarePlan.hasUpgradeablePendant)),
  )

  const copySerial = () => {
    if (typeof navigator !== 'undefined' && navigator.clipboard?.writeText) {
      void navigator.clipboard.writeText(view.about.serial).catch(() => undefined)
    }
    setCopiedSerial(true)
    setTimeout(() => setCopiedSerial(false), 1800)
  }

  const handleOpenUpgradeConfirm = () => {
    if (!localCase || !canUpgradeNow) return
    const frozen = buildFrozenUpgradeConfirmation(localCase)
    if (frozen.targets.length === 0) {
      onStartUpgrade(frozen.constraints)
      return
    }
    setConfirmUpgrade(frozen)
  }

  const handleOpenRemoveConfirm = () => {
    if (!view.canRemoveSet || view.removeSetTargetIds.length === 0) return
    setPendingRemoval({
      accountKey,
      targetKey: view.viewKey,
      displayName: view.name,
      pendantCount: view.boundPendants.length,
      deviceIds: [...view.removeSetTargetIds],
      expectedStates: view.removeSetExpectedStates ? structuredClone(view.removeSetExpectedStates) : null,
      hasActiveTransfer: view.removeSetHasActiveTransfer,
    })
  }

  const progressPct = job ? Math.max(0, Math.min(100, Math.round(job.progressPct))) : 0

  return (
    <div className="arkme-case-workspace arkme-cloud-case-workspace">
      {/* 1. Connection & Origin Header Card */}
      <header className="arkme-case-card arkme-cloud-conn-card">
        <div className="arkme-cloud-conn-main">
          <div className={`arkme-cloud-conn-emblem is-${view.connectionCard.tone}`} aria-hidden="true">
            {view.localCase?.connected ? <Plug size={20} /> : <Cloud size={20} />}
          </div>
          <div className="arkme-cloud-conn-copy">
            <div className="arkme-cloud-conn-title-row">
              <h2>{view.name}</h2>
              <span className={`arkme-case-pill is-${view.connectionCard.tone}`}>
                {tr(view.connectionCard.title)}
              </span>
              {view.connectionCard.lastUpdatedLabel && (
                <span className="arkme-case-meta-note">{tr(view.connectionCard.lastUpdatedLabel)}</span>
              )}
            </div>
            <p className="arkme-case-muted">{tr(view.connectionCard.subtitle)}</p>
          </div>
          <div className="arkme-case-actions">
            <button
              type="button"
              className="arkme-rec-button arkme-case-tool-btn"
              aria-label={tr('刷新状态')}
              disabled={Boolean(busyAction) || view.operation.upgrading}
              onClick={view.localCase?.connected ? onConnectOrRefreshUsb : onRefreshCloud}
            >
              <ArrowsClockwise size={14} className={busyAction === 'refresh' || busyAction === 'case-refresh' ? 'arkme-case-spin' : undefined} aria-hidden="true" />
              <span>{tr('刷新状态')}</span>
            </button>
            {desktopUsbSupported && !view.localCase?.connected && (
              <button
                type="button"
                className="arkme-rec-button arkme-rec-primary arkme-case-tool-btn"
                aria-label={tr('连接 USB')}
                disabled={Boolean(busyAction) || view.operation.upgrading}
                onClick={onConnectOrRefreshUsb}
              >
                <Plug size={14} aria-hidden="true" />
                <span>{tr('连接 USB')}</span>
              </button>
            )}
          </div>
        </div>

        {view.connectionCard.usbSafetyWarning && (
          <p className="arkme-case-banner is-warn arkme-cloud-safety-note" role="status">
            <Warning size={15} aria-hidden="true" />
            <span>{tr(view.connectionCard.usbSafetyWarning)}</span>
          </p>
        )}

        {view.operation.ownershipWiping && (
          <p className="arkme-case-banner is-warn arkme-cloud-safety-note" role="status">
            <Warning size={15} aria-hidden="true" />
            <span>{tr('充电盒正在执行解绑数据清理，清理完成前暂不可升级或修改配置。')}</span>
          </p>
        )}

        {view.operation.pendingRemovalReconcile && (
          <p className="arkme-case-banner is-warn arkme-cloud-safety-note" role="status">
            <Warning size={15} aria-hidden="true" />
            <span>{tr('上次移除请求尚未确认结果，请点击「刷新状态」核对最新归属。')}</span>
          </p>
        )}
      </header>

      {/* Promoted active/unsafe/failed upgrade card */}
      {jobPromoted && job && (
        <section className="arkme-case-card arkme-case-firmware is-running" aria-label={tr('固件更新')}>
          {job.doNotUnplug && (
            <p role="alert" className="arkme-case-danger-banner">
              <Plug size={15} aria-hidden="true" />
              <span>{tr('升级进行中，请勿拔出 USB 数据线或断开电源')}</span>
            </p>
          )}
          <div className="arkme-case-job-head" style={{ marginTop: job.doNotUnplug ? 10 : 0 }}>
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
            style={{ marginTop: 8 }}
          >
            <div className="arkme-case-progress-fill" style={{ width: `${progressPct}%` }} />
          </div>
          <p className="arkme-case-job-detail" style={{ marginTop: 8 }}>{job.detail}</p>
        </section>
      )}

      {/* 2. Pendants Entity Card (Sub-devices) */}
      <section className="arkme-case-section" aria-label={tr('吊坠')}>
        <div className="arkme-case-section-head">
          <h3>{tr('吊坠')}</h3>
          <span className="arkme-case-count-pill">
            {view.boundPendants.length > 0 ? `${view.boundPendants.length} ${tr('颗')}` : tr('暂未绑定')}
          </span>
        </div>
        <div className="arkme-case-card arkme-entity-list">
          {view.boundPendants.map(pendant => (
            <div key={pendant.id} className="arkme-entity-row-wrap">
              <button
                type="button"
                className="arkme-entity-row is-clickable"
                onClick={() => onSelectPendant(pendant.id)}
              >
                <span className={`arkme-case-pendant-glyph is-${pendant.statusTone}`} aria-hidden="true">
                  <Microphone size={17} />
                </span>
                <div className="arkme-entity-row-copy">
                  <div className="arkme-entity-row-top">
                    <strong>{pendant.name}</strong>
                    <span className={`arkme-case-pill is-${pendant.statusTone}`}>
                      {tr(pendant.statusLabel)}
                    </span>
                  </div>
                  <p className="arkme-case-muted">{tr(pendant.detailSubtitle)}</p>
                </div>
                <CaretRight size={15} className="arkme-entity-chevron" aria-hidden="true" />
              </button>

              {pendant.inlineSync && (
                <div className={`arkme-pendant-inline-sync is-${pendant.inlineSync.tone}`} role="status">
                  <div className="arkme-pendant-inline-sync-head">
                    <span>{tr(pendant.inlineSync.label)}</span>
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

              {pendant.healthWarning && (
                <p className="arkme-case-pendant-warning arkme-entity-inline-note">{pendant.healthWarning}</p>
              )}
              {pendant.badBlocksNotice && (
                <p className="arkme-case-pendant-warning arkme-entity-inline-note">{tr(pendant.badBlocksNotice)}</p>
              )}
            </div>
          ))}

          {view.pendingAdoptions.map(adoption => (
            <div key={`adopt:${adoption.recorderId}`} className="arkme-entity-row arkme-adoption-row">
              <span className="arkme-case-pendant-glyph is-blue" aria-hidden="true">
                <Plus size={17} weight="bold" />
              </span>
              <div className="arkme-entity-row-copy">
                <div className="arkme-entity-row-top">
                  <strong>{`${tr('发现新吊坠')} ${adoption.shortId}`}</strong>
                  <span className="arkme-case-pill is-blue">{tr('待添加')}</span>
                </div>
                <p className="arkme-case-muted">{tr('添加到当前即我账号后即可自动同步录音')}</p>
              </div>
              <button
                type="button"
                className="arkme-rec-button arkme-rec-primary"
                aria-label={`${tr('添加')} ${adoption.shortId}`}
                disabled={Boolean(busyAction) || view.operation.upgrading}
                onClick={() => onAdoptPendant(adoption)}
              >
                {tr(busyAction === `adopt:${adoption.recorderId}` ? '正在添加…' : '添加')}
              </button>
            </div>
          ))}

          {view.extraDockedPendants.map(extra => {
            const inner = (
              <>
                <span className={`arkme-case-pendant-glyph is-${extra.tone}`} aria-hidden="true">
                  <Microphone size={16} />
                </span>
                <div className="arkme-entity-row-copy">
                  <div className="arkme-entity-row-top">
                    <strong>{`${tr('吊坠')} ${extra.shortId}`}</strong>
                    <span className={`arkme-case-pill is-${extra.tone}`}>{tr(extra.ownershipLabel)}</span>
                  </div>
                  <p className="arkme-case-muted">{tr(extra.subtitle)}</p>
                </div>
                {extra.linkedPendantId && <CaretRight size={15} className="arkme-entity-chevron" aria-hidden="true" />}
              </>
            )
            return extra.linkedPendantId ? (
              <button
                key={extra.key}
                type="button"
                className="arkme-entity-row is-clickable"
                onClick={() => onSelectPendant(extra.linkedPendantId!)}
              >
                {inner}
              </button>
            ) : (
              <div key={extra.key} className="arkme-entity-row">
                {inner}
              </div>
            )
          })}

          {view.boundPendants.length === 0 &&
            view.pendingAdoptions.length === 0 &&
            view.extraDockedPendants.length === 0 && (
              <div className="arkme-entity-empty">
                <p className="arkme-case-muted">
                  {tr('当前充电盒暂未绑定吊坠。将吊坠放入充电盒并联网后将自动识别。')}
                </p>
              </div>
            )}

          {view.pendantSectionNotice && (
            <p className="arkme-entity-footer-note" role="status">{tr(view.pendantSectionNotice)}</p>
          )}
          {view.pendantBadBlockNotice && (
            <p className="arkme-entity-footer-note is-warn" role="status">{tr(view.pendantBadBlockNotice)}</p>
          )}
        </div>
      </section>

      {/* 3. Unified Charging Case Entity Card (Header with 4-state BoxUploadPill + Wi-Fi / Storage / Battery) */}
      <section className="arkme-case-section" aria-label={tr('充电盒')}>
        <div className="arkme-case-section-head">
          <h3>{tr('充电盒')}</h3>
          <BoxUploadPill display={view.boxUpload} />
        </div>
        <div className="arkme-case-card arkme-entity-list">
          {/* ① Wi-Fi */}
          <div className="arkme-entity-row-wrap">
            {view.wifiRow.canConfigureUsb && onOpenWifi ? (
              <button type="button" className="arkme-entity-row is-clickable" onClick={onOpenWifi}>
                <span className={`arkme-entity-row-icon is-${view.wifiRow.tone}`} aria-hidden="true">
                  <WifiHigh size={17} />
                </span>
                <div className="arkme-entity-row-copy">
                  <div className="arkme-entity-row-top">
                    <span className="arkme-entity-row-label">Wi-Fi</span>
                    <strong className={`arkme-entity-row-value is-${view.wifiRow.tone}`}>{tr(view.wifiRow.label)}</strong>
                  </div>
                  <p className="arkme-case-muted">{tr(view.wifiRow.detail)}</p>
                </div>
                <CaretRight size={15} className="arkme-entity-chevron" aria-hidden="true" />
              </button>
            ) : (
              <div className="arkme-entity-row">
                <span className={`arkme-entity-row-icon is-${view.wifiRow.tone}`} aria-hidden="true">
                  <WifiHigh size={17} />
                </span>
                <div className="arkme-entity-row-copy">
                  <div className="arkme-entity-row-top">
                    <span className="arkme-entity-row-label">Wi-Fi</span>
                    <strong className={`arkme-entity-row-value is-${view.wifiRow.tone}`}>{tr(view.wifiRow.label)}</strong>
                  </div>
                  <p className="arkme-case-muted">{tr(view.wifiRow.detail)}</p>
                  {view.wifiRow.hint && <small className="arkme-entity-hint">{tr(view.wifiRow.hint)}</small>}
                </div>
              </div>
            )}
          </div>

          {/* ② Storage */}
          <div className="arkme-entity-row-wrap">
            {view.storageRow.canManageUsb && onOpenStorage ? (
              <button type="button" className="arkme-entity-row is-clickable" onClick={onOpenStorage}>
                <span className={`arkme-entity-row-icon is-${view.storageRow.tone}`} aria-hidden="true">
                  <HardDrives size={17} />
                </span>
                <div className="arkme-entity-row-copy">
                  <div className="arkme-entity-row-top">
                    <span className="arkme-entity-row-label">{tr('存储空间')}</span>
                    <strong className={`arkme-entity-row-value is-${view.storageRow.tone}`}>{tr(view.storageRow.label)}</strong>
                  </div>
                  {view.storageRow.ratio !== null && view.storageRow.tone === 'warn' && (
                    <div className="arkme-case-bar" style={{ margin: '5px 0' }} aria-hidden="true">
                      <div className="arkme-case-bar-fill is-warn" style={{ width: `${Math.max(4, Math.round(view.storageRow.ratio * 100))}%` }} />
                    </div>
                  )}
                  <p className="arkme-case-muted">{tr(view.storageRow.detail)}</p>
                </div>
                <CaretRight size={15} className="arkme-entity-chevron" aria-hidden="true" />
              </button>
            ) : (
              <div className="arkme-entity-row">
                <span className={`arkme-entity-row-icon is-${view.storageRow.tone}`} aria-hidden="true">
                  <HardDrives size={17} />
                </span>
                <div className="arkme-entity-row-copy">
                  <div className="arkme-entity-row-top">
                    <span className="arkme-entity-row-label">{tr('存储空间')}</span>
                    <strong className={`arkme-entity-row-value is-${view.storageRow.tone}`}>{tr(view.storageRow.label)}</strong>
                  </div>
                  {view.storageRow.ratio !== null && view.storageRow.tone === 'warn' && (
                    <div className="arkme-case-bar" style={{ margin: '5px 0' }} aria-hidden="true">
                      <div className="arkme-case-bar-fill is-warn" style={{ width: `${Math.max(4, Math.round(view.storageRow.ratio * 100))}%` }} />
                    </div>
                  )}
                  <p className="arkme-case-muted">{tr(view.storageRow.detail)}</p>
                  {view.storageRow.hint && <small className="arkme-entity-hint">{tr(view.storageRow.hint)}</small>}
                </div>
              </div>
            )}
          </div>

          {/* ③ Battery (iOS CasePowerPresentation: never shows mV, hides % on external power) */}
          <div className="arkme-entity-row-wrap">
            <div className="arkme-entity-row">
              <span className={`arkme-entity-row-icon is-${view.powerRow.tone}`} aria-hidden="true">
                <Lightning size={17} />
              </span>
              <div className="arkme-entity-row-copy">
                <div className="arkme-entity-row-top">
                  <span className="arkme-entity-row-label">{tr('电量')}</span>
                  <strong className={`arkme-entity-row-value is-${view.powerRow.tone}`}>{tr(view.powerRow.label)}</strong>
                </div>
                <p className="arkme-case-muted">{tr(view.powerRow.detail)}</p>
              </div>
            </div>
            {view.powerRow.lowBatteryBanner && (
              <p className="arkme-entity-footer-note is-warn" role="status">{tr(view.powerRow.lowBatteryBanner)}</p>
            )}
          </div>
        </div>
      </section>

      {/* 4. About Card (Serial + Copy, Unified Firmware Row, Calm Sanitized Status Summary) */}
      <section className="arkme-case-section" aria-label={tr('关于')}>
        <div className="arkme-case-section-head">
          <h3>{tr('关于')}</h3>
        </div>
        <div className="arkme-case-card arkme-entity-list">
          <div className="arkme-about-row">
            <span className="arkme-entity-row-label">{tr('序列号')}</span>
            <div className="arkme-about-value">
              <code>{view.about.serial}</code>
              <button type="button" className="arkme-rec-button arkme-case-mini-btn" onClick={copySerial}>
                {copiedSerial ? <Check size={13} aria-hidden="true" /> : <Copy size={13} aria-hidden="true" />}
                <span>{tr(copiedSerial ? '已复制' : '复制')}</span>
              </button>
            </div>
          </div>

          <div className="arkme-about-row">
            <span className="arkme-entity-row-label">{tr('固件版本')}</span>
            <div className="arkme-about-value">
              <strong>{tr(view.about.firmwareVersionLabel)}</strong>
              <span className={`arkme-case-pill is-${view.about.firmwareTone}`}>
                {tr(view.about.firmwareStatusLabel)}
              </span>
              {canUpgradeNow && (
                <button
                  type="button"
                  className="arkme-rec-button arkme-rec-primary arkme-case-mini-btn"
                  aria-label={tr('一键升级至最新固件')}
                  disabled={Boolean(busyAction)}
                  onClick={handleOpenUpgradeConfirm}
                >
                  {tr('一键升级')}
                </button>
              )}
            </div>
          </div>

          <details className="arkme-about-diag-details">
            <summary>{tr('运行状态与排查')}</summary>
            <div className="arkme-about-diag-body">
              {view.about.sanitizedStatusItems.length > 0 && (
                <dl className="arkme-about-diag-grid">
                  {view.about.sanitizedStatusItems.map(item => (
                    <div key={item.label} className="arkme-about-diag-item">
                      <dt>{tr(item.label)}</dt>
                      <dd>{tr(item.value)}</dd>
                    </div>
                  ))}
                </dl>
              )}
              {localCase && (
                <div className="arkme-about-diag-actions">
                  <button
                    type="button"
                    className="arkme-rec-button arkme-case-mini-btn"
                    aria-label={tr('导出诊断')}
                    disabled={Boolean(busyAction)}
                    onClick={onExportDiagnostics}
                  >
                    <DownloadSimple size={13} aria-hidden="true" />
                    <span>{tr(busyAction === 'case-diag' ? '正在导出…' : '导出诊断')}</span>
                  </button>
                </div>
              )}
            </div>
          </details>
        </div>
      </section>

      {/* 5. Danger Zone: Remove Device Set */}
      {view.boundInCloud && (
        <section className="arkme-case-section" aria-label={tr('移除设备')}>
          <div className="arkme-case-card arkme-danger-footer">
            <button
              type="button"
              className="arkme-danger-button"
              aria-label={tr('移除这套设备')}
              disabled={!view.canRemoveSet || Boolean(busyAction)}
              onClick={handleOpenRemoveConfirm}
            >
              <Trash size={15} aria-hidden="true" />
              <span>{tr('移除这套设备')}</span>
            </button>
            {view.removeSetBlockedReason && (
              <p className="arkme-case-muted" style={{ textAlign: 'center', marginTop: 6 }}>
                {tr(view.removeSetBlockedReason)}
              </p>
            )}
          </div>
        </section>
      )}

      {/* Upgrade Confirmation Modal */}
      {confirmUpgrade && localCase && (
        <UpgradeConfirmDialog
          device={localCase}
          targets={confirmUpgrade.targets}
          releaseNotes={localCase.firmwarePlan?.caseReleaseNotes ?? null}
          submitting={busyAction === 'case-upgrade'}
          onCancel={() => setConfirmUpgrade(null)}
          onConfirm={() => {
            const frozenConstraints = confirmUpgrade.constraints
            setConfirmUpgrade(null)
            onStartUpgrade(frozenConstraints)
          }}
        />
      )}

      {/* Remove Device Set Confirmation Modal (frozen snapshot at modal open time) */}
      {pendingRemoval && (
        <div className="arkme-case-modal-backdrop" role="presentation" onClick={() => setPendingRemoval(null)}>
          <div
            className="arkme-case-modal"
            role="dialog"
            aria-modal="true"
            aria-label={tr('确认移除这套设备')}
            onClick={event => event.stopPropagation()}
          >
            <div className="arkme-case-modal-head">
              <div className="arkme-case-modal-title">
                <ShieldCheck size={18} aria-hidden="true" />
                <h3>{`${tr('确认移除这套设备')} · ${pendingRemoval.displayName}`}</h3>
              </div>
            </div>
            <div className="arkme-case-modal-body">
              <p>
                {pendingRemoval.pendantCount > 0
                  ? tr('移除后将从当前即我账号立即解绑充电盒及名下 {v0} 颗吊坠，设备本地尚未上传的录音将在下次联网或重新绑定时被清除，不可恢复。', {
                      v0: String(pendingRemoval.pendantCount),
                    })
                  : tr('移除后将从当前即我账号立即解绑该充电盒，设备本地尚未上传的录音将被清除，不可恢复。')}
              </p>
              {pendingRemoval.hasActiveTransfer && (
                <p className="arkme-case-danger-banner" role="alert">
                  <Warning size={15} aria-hidden="true" />
                  <span>{tr('检测到当前可能仍有录音正在同步或上传，立即移除可能导致这部分录音丢失。')}</span>
                </p>
              )}
            </div>
            <div className="arkme-case-modal-foot">
              <button type="button" className="arkme-rec-button" onClick={() => setPendingRemoval(null)}>
                {tr('取消')}
              </button>
              <button
                type="button"
                className="arkme-rec-button arkme-rec-danger-primary"
                aria-label={tr('确认移除')}
                disabled={Boolean(busyAction)}
                onClick={() => {
                  const frozen = pendingRemoval
                  setPendingRemoval(null)
                  onRemoveSet(frozen)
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
