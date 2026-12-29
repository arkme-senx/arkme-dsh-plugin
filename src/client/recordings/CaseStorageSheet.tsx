// PARITY_SPEC: docs/feature-parity/local-case-usb-management.md (跨端对齐必读：充电盒存储管理弹窗、上传后自动清理与已上传清理对账)
import { useEffect, useState } from 'react'
import { ArrowsClockwise, HardDrives, Trash, Warning } from './DeviceIcons.js'
import { callArkme } from '../api.js'
import { tr } from '../locale.js'
import type { ProjectedCaseStorageRow } from '../../local-device/cloud-contract.js'
import type { SdAutoCleanResult, SdCleanResult } from '../../local-case/sd-clean-uart.js'
import { CaseModalDialog } from './CaseModalDialog.js'

export function CaseStorageSheet({
  caseId,
  caseName,
  storage,
  pendingSdCleanOpId,
  onChanged,
  onClose,
}: {
  caseId: string
  caseName: string
  storage: ProjectedCaseStorageRow
  pendingSdCleanOpId: string | null
  onChanged(): void
  onClose(): void
}) {
  const [autoClean, setAutoClean] = useState<boolean | null>(storage.autoClean)
  const [togglingAuto, setTogglingAuto] = useState(false)
  const [cleanResult, setCleanResult] = useState<SdCleanResult | null>(null)
  const [cleaning, setCleaning] = useState(false)
  const [error, setError] = useState('')
  const [notice, setNotice] = useState('')

  useEffect(() => {
    setAutoClean(storage.autoClean)
  }, [storage.autoClean])

  // Keep modal mount strictly passive (never auto-open CP210x on mount): explicit user click reconciles pending opId.
  const handleReconcilePending = async () => {
    if (!pendingSdCleanOpId || cleaning || togglingAuto) return
    setCleaning(true)
    setError('')
    setNotice('')
    try {
      const res = await callArkme<SdCleanResult>('recorders.local.case.sd.clean-status', {
        caseId,
        opId: pendingSdCleanOpId,
        allowReopen: true,
      })
      setCleanResult(res)
      if (res.settled) {
        setCleaning(false)
        onChanged()
      }
    } catch (err) {
      setCleaning(false)
      setError(err instanceof Error ? err.message : '核对上次清理结果失败')
    }
  }

  // Poll SD_CLEAN STATUS while running
  useEffect(() => {
    if (!cleanResult || cleanResult.state !== 'running') return
    const controller = new AbortController()
    const timer = setTimeout(() => {
      void (async () => {
        try {
          const next = await callArkme<SdCleanResult>(
            'recorders.local.case.sd.clean-status',
            { caseId, opId: cleanResult.opId, allowReopen: false },
            controller.signal,
          )
          if (!controller.signal.aborted) {
            setCleanResult(next)
            if (next.settled) {
              setCleaning(false)
              onChanged()
            }
          }
        } catch (err) {
          if (!controller.signal.aborted) {
            setCleaning(false)
            setError(err instanceof Error ? err.message : '查询清理进度失败，可稍后重新查看当前空间')
          }
        }
      })()
    }, 1200)
    return () => {
      clearTimeout(timer)
      controller.abort()
    }
  }, [caseId, cleanResult])

  const handleToggleAutoClean = async (nextValue: boolean) => {
    if (togglingAuto || cleaning) return
    setTogglingAuto(true)
    setError('')
    setNotice('')
    try {
      const res = await callArkme<SdAutoCleanResult>('recorders.local.case.sd.auto-clean', {
        caseId,
        enabled: nextValue,
      })
      setAutoClean(res.enabled)
      setNotice(res.message)
      onChanged()
    } catch (err) {
      setError(err instanceof Error ? err.message : '修改自动清理设置失败')
    } finally {
      setTogglingAuto(false)
    }
  }

  const handleStartClean = async () => {
    if (cleaning || togglingAuto) return
    setCleaning(true)
    setError('')
    setNotice('')
    try {
      const res = await callArkme<SdCleanResult>('recorders.local.case.sd.clean', { caseId })
      setCleanResult(res)
      if (res.settled) {
        setCleaning(false)
        onChanged()
      }
    } catch (err) {
      setCleaning(false)
      setError(err instanceof Error ? err.message : '启动存储清理失败，请稍后重试')
    }
  }

  return (
    <CaseModalDialog
      ariaLabel={tr('管理存储')}
      title={`${tr('存储空间')} · ${caseName}`}
      icon={<HardDrives size={18} aria-hidden="true" />}
      busy={cleaning || togglingAuto}
      onClose={onClose}
      footer={
        <button type="button" className="arkme-rec-button" disabled={cleaning || togglingAuto} onClick={onClose}>
          {tr('完成')}
        </button>
      }
    >
          <div className="arkme-storage-summary-box">
            <strong>{tr(storage.label)}</strong>
            {storage.ratio !== null && (
              <div className="arkme-case-bar" style={{ margin: '8px 0' }} aria-hidden="true">
                <div
                  className={`arkme-case-bar-fill is-${storage.tone === 'warn' ? 'warn' : 'ok'}`}
                  style={{ width: `${Math.max(4, Math.round(storage.ratio * 100))}%` }}
                />
              </div>
            )}
            {storage.detail && <p className="arkme-case-muted">{tr(storage.detail)}</p>}
          </div>

          {error && <p role="alert" className="arkme-case-danger-banner"><Warning size={14} aria-hidden="true" /><span>{error}</span></p>}
          {notice && <p role="status" className="arkme-case-banner is-info"><span>{notice}</span></p>}

          {pendingSdCleanOpId && (!cleanResult || (cleanResult.settled && cleanResult.opId !== pendingSdCleanOpId)) && (
            <div className="arkme-case-banner is-warn" role="status">
              <Warning size={14} aria-hidden="true" />
              <span>{tr('上次存储清理尚未确认最终结果，可点击右侧按钮核对。')}</span>
              <button
                type="button"
                className="arkme-rec-button arkme-case-mini-btn"
                aria-label={tr('核对清理结果')}
                disabled={cleaning || togglingAuto}
                onClick={() => void handleReconcilePending()}
              >
                {tr(cleaning ? '正在核对…' : '核对清理结果')}
              </button>
            </div>
          )}

          {storage.canToggleAutoClean && autoClean !== null && (
            <div className="arkme-settings-toggle-row arkme-storage-toggle-card">
              <div className="arkme-entity-row-copy">
                <div className="arkme-settings-toggle-title-row">
                  <strong>{tr('上传后自动清理')}</strong>
                  {togglingAuto && (
                    <span className="arkme-inline-saving" role="status">
                      <ArrowsClockwise size={12} className="arkme-case-spin" aria-hidden="true" />
                      <span>{tr('正在保存…')}</span>
                    </span>
                  )}
                </div>
                <p className="arkme-case-muted">
                  {tr('录音确认上传至即我后自动释放空间；关闭后若空间极低仍会自动清理已上传的旧录音。')}
                </p>
              </div>
              <button
                type="button"
                role="switch"
                className="arkme-device-switch"
                aria-label={tr('上传后自动清理')}
                aria-checked={autoClean}
                aria-busy={togglingAuto || undefined}
                disabled={togglingAuto || cleaning}
                onClick={() => void handleToggleAutoClean(!autoClean)}
              >
                <span aria-hidden="true" />
              </button>
            </div>
          )}

          {storage.canCleanUploaded && (
            <div className="arkme-storage-clean-card">
              <div className="arkme-entity-row-copy">
                <strong>{tr('手动释放空间')}</strong>
                <p className="arkme-case-muted">
                  {tr('仅清理已确认安全上传至云端的录音副本，不会删除尚未上传的录音。')}
                </p>
              </div>
              <button
                type="button"
                className="arkme-rec-button arkme-storage-clean-btn"
                aria-label={tr('清理已上传录音')}
                disabled={cleaning || togglingAuto}
                onClick={() => void handleStartClean()}
              >
                {cleaning ? <ArrowsClockwise size={14} className="arkme-case-spin" aria-hidden="true" /> : <Trash size={14} aria-hidden="true" />}
                <span>{tr(cleaning ? '正在清理…' : '清理已上传录音')}</span>
              </button>
            </div>
          )}

          {cleanResult && (
            <div className={`arkme-case-banner ${cleanResult.state === 'blocked' || cleanResult.state === 'unconfirmed' ? 'is-warn' : 'is-info'}`} role="status">
              <span>{cleanResult.message}</span>
              {cleanResult.state === 'unconfirmed' && (
                <button type="button" className="arkme-rec-link" onClick={onChanged}>
                  {tr('查看当前空间')}
                </button>
              )}
            </div>
          )}
    </CaseModalDialog>
  )
}
