// PARITY_SPEC: docs/feature-parity/local-case-usb-management.md (跨端对齐必读：对标 iOS 吊坠详情页；前端严禁展示或复制吊坠完整 16 位原始序列号)
import { useEffect, useRef, useState } from 'react'
import {
  ArrowsClockwise,
  CaretRight,
  Check,
  Clock,
  CloudArrowUp,
  CloudCheck,
  Copy,
  HardDrives,
  Microphone,
  Pause,
  Plug,
  ShieldCheck,
  Trash,
  Warning,
} from './DeviceIcons.js'
import type { ProjectedPendantView, RemoveNowExpectedStates } from '../../local-device/cloud-contract.js'
import { tr } from '../locale.js'
import { CaseModalDialog } from './CaseModalDialog.js'
import { formatStorageBytes, stableStatesKey } from './device-format.js'

export interface FrozenRemovalRequest {
  accountKey: string
  targetKey: string
  displayName: string
  pendantCount: number
  deviceIds: string[]
  expectedStates: RemoveNowExpectedStates | null
  hasActiveTransfer: boolean
}

function formatUsbSpeed(bps: number | null): string | null {
  if (bps === null || !Number.isFinite(bps) || bps <= 0) return null
  if (bps >= 1_000_000) return `${(bps / 1_000_000).toFixed(1)} MB/s`
  if (bps >= 1_000) return `${Math.round(bps / 1_000)} KB/s`
  return `${Math.round(bps)} B/s`
}

export function PendantDetailView({
  accountKey,
  pendant,
  busyAction,
  desktopUsbSupported = false,
  onSelectCase,
  onRemovePendant,
  onProbeDirectUsb,
  onStartDirectUsbSync,
  onStopDirectUsbSync,
  onSyncDirectUsbTime,
  onReclaimDirectUsbSpace,
  onStaleRemovalDismissed,
}: {
  accountKey: string
  pendant: ProjectedPendantView
  busyAction: string
  desktopUsbSupported?: boolean | undefined
  onSelectCase(caseId: string): void
  onRemovePendant(frozen: FrozenRemovalRequest): void
  onProbeDirectUsb?: (() => void) | undefined
  onStartDirectUsbSync?: (() => void) | undefined
  onStopDirectUsbSync?: (() => void) | undefined
  onSyncDirectUsbTime?: (() => void) | undefined
  onReclaimDirectUsbSpace?: (() => void) | undefined
  onStaleRemovalDismissed?: ((reason: string) => void) | undefined
}) {
  const [copied, setCopied] = useState(false)
  const [pendingRemoval, setPendingRemoval] = useState<FrozenRemovalRequest | null>(null)
  const [confirmReclaim, setConfirmReclaim] = useState(false)
  const autoProbedRef = useRef<string>('')

  const currentStatesKey = stableStatesKey(pendant.removeExpectedStates)
  const directUsb = !pendant.hostCaseId ? pendant.directUsb : null
  const directSync = directUsb?.sync ?? null
  const directUsbActive = Boolean(
    directSync && (directSync.state === 'mirroring' || directSync.state === 'uploading' || directSync.state === 'reclaiming'),
  )

  // Read-only probe once when user explicitly opens a USB-connected pendant whose storage hasn't been loaded yet.
  useEffect(() => {
    if (
      !desktopUsbSupported ||
      !directUsb?.portPresent ||
      directUsb.storage !== null ||
      directUsbActive ||
      Boolean(busyAction) ||
      !onProbeDirectUsb
    ) {
      return
    }
    const probeKey = `${accountKey}:${pendant.id}`
    if (autoProbedRef.current === probeKey) return
    autoProbedRef.current = probeKey
    onProbeDirectUsb()
  }, [accountKey, busyAction, desktopUsbSupported, directUsb?.portPresent, directUsb?.storage, directUsbActive, onProbeDirectUsb, pendant.id])

  useEffect(() => {
    if (!pendingRemoval) return
    const targetKey = `pendant:${pendant.id}`
    const mismatch =
      pendingRemoval.accountKey !== accountKey ||
      pendingRemoval.targetKey !== targetKey ||
      !pendant.canRemove ||
      pendingRemoval.deviceIds.length !== 1 ||
      pendingRemoval.deviceIds[0] !== pendant.id ||
      stableStatesKey(pendingRemoval.expectedStates) !== currentStatesKey
    if (mismatch) {
      setPendingRemoval(null)
      onStaleRemovalDismissed?.('吊坠归属或状态已更新，已取消本次移除确认，请核对后重新操作。')
    }
  }, [accountKey, currentStatesKey, onStaleRemovalDismissed, pendant.canRemove, pendant.id, pendingRemoval])

  useEffect(() => {
    if (!confirmReclaim) return
    if (!directUsb?.portPresent || directUsbActive || !(directSync && directSync.reclaimableBlocks > 0)) {
      setConfirmReclaim(false)
    }
  }, [confirmReclaim, directSync, directUsb?.portPresent, directUsbActive])

  // Strictly display and copy ONLY the safe short identifier (NEVER expose raw 16-hex pendant serial in UI/DOM/clipboard).
  const copyShortId = () => {
    if (typeof navigator !== 'undefined' && navigator.clipboard?.writeText) {
      void navigator.clipboard.writeText(pendant.shortId).catch(() => undefined)
    }
    setCopied(true)
    setTimeout(() => setCopied(false), 1800)
  }

  const openConfirmRemove = () => {
    if (!pendant.canRemove) return
    setPendingRemoval({
      accountKey,
      targetKey: `pendant:${pendant.id}`,
      displayName: pendant.name,
      pendantCount: 1,
      deviceIds: [pendant.id],
      expectedStates: pendant.removeExpectedStates ? structuredClone(pendant.removeExpectedStates) : null,
      hasActiveTransfer: pendant.removeHasActiveTransfer,
    })
  }

  const storageTotal = directUsb?.storage?.physicalBytes ?? directUsb?.storage?.totalBytes ?? 0
  const storageUsed = directUsb?.storage?.usedBytes ?? 0
  const storageRatio = storageTotal > 0 ? Math.max(0, Math.min(1, storageUsed / storageTotal)) : null
  const mirrorRatio = directSync && directSync.totalBlocks > 0
    ? Math.max(0, Math.min(1, directSync.mirroredBlocks / directSync.totalBlocks))
    : null
  const uploadDoneCount = (directSync?.capturesUploaded ?? 0) + (directSync?.capturesSkipped ?? 0)
  const uploadRatio = directSync && directSync.capturesTotal > 0
    ? Math.max(0, Math.min(1, uploadDoneCount / directSync.capturesTotal))
    : null
  const speedText = formatUsbSpeed(directSync?.bytesPerSec ?? null)
  const showDirectUsbCard = Boolean(
    desktopUsbSupported &&
      pendant.ownership.status !== 'disabled' &&
      !pendant.recoveryMode &&
      directUsb &&
      (directUsb.portPresent || directSync),
  )

  return (
    <div className="arkme-case-workspace arkme-pendant-workspace">
      {/* 1. Top Status Card */}
      <section className="arkme-case-card arkme-cloud-conn-card" aria-label={tr('吊坠状态')}>
        <div className="arkme-cloud-conn-main">
          <div className={`arkme-cloud-conn-emblem is-${pendant.statusTone}`} aria-hidden="true">
            {directUsb?.portPresent ? <Plug size={20} /> : <Microphone size={20} />}
          </div>
          <div className="arkme-cloud-conn-copy">
            <div className="arkme-cloud-conn-title-row">
              <h2>{pendant.name}</h2>
              <span className={`arkme-case-pill is-${pendant.statusTone}`}>
                {tr(pendant.statusLabel)}
              </span>
              {directUsb?.portPresent && (
                <span className="arkme-case-meta-note">{tr('USB 充电中 · 已暂停录音')}</span>
              )}
            </div>
            {pendant.detailSubtitle && (
              <p className="arkme-case-muted">{tr(pendant.detailSubtitle)}</p>
            )}
          </div>
          {directUsb?.portPresent && onProbeDirectUsb && (
            <div className="arkme-case-actions">
              <button
                type="button"
                className="arkme-rec-button arkme-case-tool-btn"
                aria-label={tr('刷新吊坠状态')}
                disabled={Boolean(busyAction) || directUsbActive}
                onClick={onProbeDirectUsb}
              >
                <ArrowsClockwise size={14} className={busyAction === 'pendant-probe' ? 'arkme-case-spin' : undefined} aria-hidden="true" />
                <span>{tr('刷新状态')}</span>
              </button>
            </div>
          )}
        </div>

        {pendant.inlineSync && !showDirectUsbCard && (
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

      {/* 1.5 Direct USB Sync & Cloud Upload Pipeline (Bound Pendant Only) */}
      {showDirectUsbCard && directUsb && (
        <section className="arkme-case-section" aria-label={tr('电脑 USB 直连同步')}>
          <div className="arkme-case-section-head">
            <h3>{tr('电脑 USB 直连同步')}</h3>
            <span className={`arkme-case-pill is-${directUsbActive ? 'blue' : directUsb.portPresent ? 'ok' : 'muted'}`}>
              {tr(
                directSync?.state === 'mirroring'
                  ? '本机保全中'
                  : directSync?.state === 'uploading'
                    ? '云端上传中'
                    : directSync?.state === 'reclaiming'
                      ? '释放空间中'
                      : directUsb.portPresent
                        ? '已连接电脑'
                        : '本机镜像已保留',
              )}
            </span>
          </div>

          <div className="arkme-case-card arkme-pendant-usb-card">
            {directUsb.storage?.status === 'ready' && storageRatio !== null && (
              <div className="arkme-storage-summary-box">
                <div className="arkme-entity-row-top">
                  <strong className="arkme-pendant-usb-storage-label">
                    <HardDrives size={15} aria-hidden="true" />
                    <span>{tr('吊坠存储空间')}</span>
                  </strong>
                  <span className="arkme-case-muted">
                    {`${tr('已用')} ${formatStorageBytes(storageUsed)} / ${formatStorageBytes(storageTotal)} (${Math.round(storageRatio * 100)}%)`}
                  </span>
                </div>
                <div className="arkme-case-bar" style={{ margin: '8px 0 4px' }} aria-hidden="true">
                  <div
                    className={`arkme-case-bar-fill ${storageRatio >= 0.85 ? 'is-warn' : 'is-blue'}`}
                    style={{ width: `${Math.max(4, Math.round(storageRatio * 100))}%` }}
                  />
                </div>
                <small className="arkme-case-muted">
                  {`${tr('剩余可用')} ${formatStorageBytes(directUsb.storage.audioRemainingBytes ?? directUsb.storage.remainingBytes)} · ${tr('同步过程只读备份，不会自动擦除吊坠原录音')}`}
                </small>
              </div>
            )}

            <div className="arkme-pendant-usb-steps">
              <div className={`arkme-pendant-usb-step ${directSync?.state === 'mirroring' ? 'is-active' : directSync && directSync.totalBlocks > 0 && directSync.mirroredBlocks >= directSync.totalBlocks ? 'is-done' : ''}`}>
                <div className="arkme-pendant-usb-step-head">
                  <span className="arkme-pendant-usb-step-title">
                    <ShieldCheck size={15} aria-hidden="true" />
                    <strong>{tr('1. 读取并保全到本地')}</strong>
                  </span>
                  <span className="arkme-case-muted">
                    {directSync && directSync.totalBlocks > 0
                      ? `${formatStorageBytes(directSync.mirroredBytes)} / ${formatStorageBytes(directSync.totalBytes)}${speedText ? ` · ${speedText}` : ''}`
                      : tr('等待开始')}
                  </span>
                </div>
                {mirrorRatio !== null && (
                  <div className="arkme-case-bar" aria-hidden="true">
                    <div
                      className={`arkme-case-bar-fill ${directSync?.state === 'mirroring' ? 'is-blue' : 'is-ok'}`}
                      style={{ width: `${Math.max(4, Math.round(mirrorRatio * 100))}%` }}
                    />
                  </div>
                )}
              </div>

              <div className={`arkme-pendant-usb-step ${directSync?.state === 'uploading' ? 'is-active' : directSync && directSync.capturesTotal > 0 && uploadDoneCount >= directSync.capturesTotal && directSync.capturesFailed === 0 ? 'is-done' : ''}`}>
                <div className="arkme-pendant-usb-step-head">
                  <span className="arkme-pendant-usb-step-title">
                    <CloudArrowUp size={15} aria-hidden="true" />
                    <strong>{tr('2. 零转码上传并云端转写')}</strong>
                  </span>
                  <span className="arkme-case-muted">
                    {directSync && directSync.capturesTotal > 0
                      ? `${tr('已入云')} ${uploadDoneCount} / ${directSync.capturesTotal} ${tr('段')}${directSync.capturesSkipped > 0 ? ` (${tr('跳过重复')} ${directSync.capturesSkipped})` : ''}`
                      : tr('保全完成后自动上传')}
                  </span>
                </div>
                {uploadRatio !== null && (
                  <div className="arkme-case-bar" aria-hidden="true">
                    <div
                      className={`arkme-case-bar-fill ${directSync?.state === 'uploading' ? 'is-blue' : directSync?.capturesFailed ? 'is-warn' : 'is-ok'}`}
                      style={{ width: `${Math.max(4, Math.round(uploadRatio * 100))}%` }}
                    />
                  </div>
                )}
              </div>

              <div className={`arkme-pendant-usb-step ${directSync?.state === 'reclaiming' ? 'is-active' : ''}`}>
                <div className="arkme-pendant-usb-step-head">
                  <span className="arkme-pendant-usb-step-title">
                    <CloudCheck size={15} aria-hidden="true" />
                    <strong>{tr('3. 释放已入云空间（可选）')}</strong>
                  </span>
                  <span className="arkme-case-muted">
                    {directSync && directSync.reclaimableBlocks > 0
                      ? `${tr('可安全释放')} ${formatStorageBytes(directSync.reclaimableBytes)} (${directSync.reclaimableBlocks} ${tr('块')})`
                      : tr('上传并核对完成后解锁')}
                  </span>
                </div>
              </div>
            </div>

            {directSync?.detail && (
              <p
                className={`arkme-case-banner ${directSync.state === 'failed' ? 'is-warn' : 'is-info'} arkme-cloud-safety-note`}
                role="status"
              >
                {directSync.state === 'failed' ? <Warning size={15} aria-hidden="true" /> : <CloudArrowUp size={15} aria-hidden="true" />}
                <span>{tr(directSync.detail)}</span>
              </p>
            )}

            <div className="arkme-pendant-usb-actions">
              {directUsbActive ? (
                <button
                  type="button"
                  className="arkme-rec-button arkme-case-tool-btn"
                  disabled={Boolean(busyAction) || !onStopDirectUsbSync}
                  onClick={onStopDirectUsbSync}
                >
                  <Pause size={14} aria-hidden="true" />
                  <span>{tr(directSync?.state === 'reclaiming' ? '暂停释放' : '暂停同步')}</span>
                </button>
              ) : (
                <button
                  type="button"
                  className="arkme-rec-button arkme-rec-primary arkme-case-tool-btn"
                  disabled={Boolean(busyAction) || !directUsb.portPresent || !onStartDirectUsbSync}
                  onClick={onStartDirectUsbSync}
                >
                  <CloudArrowUp size={14} aria-hidden="true" />
                  <span>
                    {tr(
                      directSync && (directSync.state === 'stopped' || directSync.state === 'failed' || (directSync.mirroredBlocks > 0 && directSync.mirroredBlocks < directSync.totalBlocks))
                        ? '继续同步并上传'
                        : '一键同步并上传云端',
                    )}
                  </span>
                </button>
              )}

              {directUsb.portPresent && onSyncDirectUsbTime && (
                <button
                  type="button"
                  className="arkme-rec-button arkme-case-tool-btn"
                  disabled={Boolean(busyAction) || directUsbActive}
                  onClick={onSyncDirectUsbTime}
                >
                  <Clock size={14} aria-hidden="true" />
                  <span>{tr(busyAction === 'pendant-time' ? '正在校准…' : '校准设备时间')}</span>
                </button>
              )}

              {directUsb.portPresent && onReclaimDirectUsbSpace && directSync && directSync.reclaimableBlocks > 0 && (
                <button
                  type="button"
                  className="arkme-rec-button arkme-case-tool-btn"
                  disabled={Boolean(busyAction) || directUsbActive}
                  onClick={() => setConfirmReclaim(true)}
                >
                  <Trash size={14} aria-hidden="true" />
                  <span>{tr('释放吊坠空间')}</span>
                </button>
              )}
            </div>
          </div>
        </section>
      )}

      {/* 2. About Card */}
      <section className="arkme-case-section" aria-label={tr('关于')}>
        <div className="arkme-case-section-head">
          <h3>{tr('关于')}</h3>
        </div>
        <div className="arkme-case-card arkme-entity-list">
          <div className="arkme-about-row">
            <span className="arkme-entity-row-label">{tr('设备尾号')}</span>
            <div className="arkme-about-value">
              <code>{pendant.shortId}</code>
              <button type="button" className="arkme-rec-button arkme-case-mini-btn" onClick={copyShortId}>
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
                  : directUsb?.portPresent
                    ? tr('可通过当前电脑 USB 高速同步录音；固件更新请放回充电盒或使用手机即我 App')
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
            onClick={openConfirmRemove}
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

      {confirmReclaim && directSync && (
        <CaseModalDialog
          ariaLabel={tr('确认释放吊坠存储空间')}
          title={`${tr('确认释放空间')} · ${pendant.name}`}
          icon={<Warning size={18} className="arkme-modal-icon-danger" aria-hidden="true" />}
          busy={Boolean(busyAction)}
          onClose={() => setConfirmReclaim(false)}
          footer={
            <>
              <button type="button" className="arkme-rec-button" disabled={Boolean(busyAction)} onClick={() => setConfirmReclaim(false)}>
                {tr('取消')}
              </button>
              <button
                type="button"
                className="arkme-rec-button arkme-rec-danger-primary"
                aria-label={tr('确认释放空间')}
                disabled={Boolean(busyAction)}
                onClick={() => {
                  setConfirmReclaim(false)
                  onReclaimDirectUsbSpace?.()
                }}
              >
                {tr('确认释放空间')}
              </button>
            </>
          }
        >
          <p>
            {`${tr('本次仅会向吊坠签收并回收已完成云端完整入库确认的')} ${directSync.reclaimableBlocks} ${tr('个录音区块')}（${tr('约')} ${formatStorageBytes(directSync.reclaimableBytes)}）。`}
          </p>
          <p className="arkme-case-muted">
            {tr('尚未上传或未通过云端最终校验的录音将继续安全保留在吊坠内，不会被清理。释放期间请勿拔掉 USB 数据线。')}
          </p>
        </CaseModalDialog>
      )}

      {pendingRemoval && (
        <CaseModalDialog
          ariaLabel={tr('确认移除这颗吊坠')}
          title={`${tr('确认移除')} · ${pendingRemoval.displayName}`}
          icon={<Warning size={18} className="arkme-modal-icon-danger" aria-hidden="true" />}
          busy={Boolean(busyAction)}
          onClose={() => setPendingRemoval(null)}
          footer={
            <>
              <button type="button" className="arkme-rec-button" disabled={Boolean(busyAction)} onClick={() => setPendingRemoval(null)}>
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
                  onRemovePendant(frozen)
                }}
              >
                {tr('确认移除')}
              </button>
            </>
          }
        >
          <p>
            {tr('移除后将从当前即我账号立即解绑该吊坠，吊坠内尚未上传的录音将在重新绑定或清理时丢失，不可恢复。')}
          </p>
          {pendingRemoval.hasActiveTransfer && (
            <p className="arkme-case-danger-banner" role="alert">
              <Warning size={15} aria-hidden="true" />
              <span>{tr('检测到所属或所在充电盒可能正在同步或上传录音，立即移除可能导致这部分录音丢失。')}</span>
            </p>
          )}
        </CaseModalDialog>
      )}
    </div>
  )
}
