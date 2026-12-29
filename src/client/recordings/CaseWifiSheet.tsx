// PARITY_SPEC: docs/feature-parity/local-case-usb-management.md (跨端对齐必读：充电盒 USB Wi-Fi 配网弹窗、2.4GHz 引导、4-AP 淘汰提示与零密码泄露)
import { useState } from 'react'
import { ArrowsClockwise, Eye, EyeSlash, Lock, Trash, Warning, WifiHigh } from './DeviceIcons.js'
import { callArkme } from '../api.js'
import { tr } from '../locale.js'
import { CaseModalDialog } from './CaseModalDialog.js'
import type {
  CaseWifiDeleteResult,
  CaseWifiSavedNetwork,
  CaseWifiScannedNetwork,
  CaseWifiScanResult,
  CaseWifiSetResult,
} from '../../local-case/wifi-uart.js'

const MAX_SAVED_APS = 4

function signalLabel(rssi: number): string {
  if (rssi >= -55) return tr('信号强')
  if (rssi >= -70) return tr('信号良好')
  if (rssi >= -82) return tr('信号一般')
  return tr('信号较弱')
}

export function CaseWifiSheet({
  caseId,
  caseName,
  initialConnectedSsid,
  onChanged,
  onClose,
}: {
  caseId: string
  caseName: string
  initialConnectedSsid: string | null
  onChanged(): void
  onClose(): void
}) {
  const [saved, setSaved] = useState<CaseWifiSavedNetwork[]>([])
  const [savedLoaded, setSavedLoaded] = useState(false)
  const [connectedSsid, setConnectedSsid] = useState<string | null>(initialConnectedSsid)
  const [scanned, setScanned] = useState<CaseWifiScannedNetwork[]>([])
  const [ssid, setSsid] = useState('')
  const [password, setPassword] = useState('')
  const [showPassword, setShowPassword] = useState(false)
  const [loadingList, setLoadingList] = useState(false)
  const [scanning, setScanning] = useState(false)
  const [saving, setSaving] = useState(false)
  const [deletingKey, setDeletingKey] = useState('')
  const [error, setError] = useState('')
  const [notice, setNotice] = useState('')

  // Keep modal mount passive (zero auto serial open): user explicitly loads saved APs, scans, or saves.
  const loadSavedList = async () => {
    if (loadingList || saving || scanning) return
    setLoadingList(true)
    setError('')
    try {
      const res = await callArkme<{
        savedNetworks: CaseWifiSavedNetwork[]
        connectedSsid: string | null
      }>('recorders.local.case.wifi.list', { caseId })
      setSaved(res.savedNetworks)
      setSavedLoaded(true)
      setConnectedSsid(res.connectedSsid)
    } catch (err) {
      setError(err instanceof Error ? err.message : '读取已保存 Wi-Fi 列表失败')
    } finally {
      setLoadingList(false)
    }
  }

  const scan = async () => {
    if (scanning || saving) return
    setScanning(true)
    setError('')
    setNotice('')
    try {
      const res = await callArkme<CaseWifiScanResult>('recorders.local.case.wifi.scan', { caseId })
      if (res.savedNetworks) {
        setSaved(res.savedNetworks)
        setSavedLoaded(true)
      }
      if (res.connectedSsid !== undefined) {
        setConnectedSsid(res.connectedSsid)
      }
      if (res.deferredLowBattery) {
        setNotice('充电盒当前电量较低，接通电源后再扫描附近网络。')
        setScanned([])
      } else {
        setScanned(res.networks)
        if (res.networks.length === 0) setNotice('未扫描到附近的 2.4GHz Wi-Fi 网络，也可直接手动输入名称。')
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : '扫描附近 Wi-Fi 失败')
    } finally {
      setScanning(false)
    }
  }

  const save = async () => {
    if (saving || !ssid) return
    setSaving(true)
    setError('')
    setNotice('')
    try {
      const res = await callArkme<CaseWifiSetResult>('recorders.local.case.wifi.set', {
        caseId,
        ssid,
        password,
      })
      setPassword('')
      setNotice(res.message)
      if (res.connectedSsid !== null) setConnectedSsid(res.connectedSsid)
      // Use savedNetworks returned on the SAME open UART session (zero second CP210x reopen/reset!).
      if (res.savedNetworks) {
        setSaved(res.savedNetworks)
        setSavedLoaded(true)
      }
      onChanged()
    } catch (err) {
      setError(err instanceof Error ? err.message : '保存 Wi-Fi 失败，请检查名称与密码后重试')
    } finally {
      setSaving(false)
    }
  }

  const removeSaved = async (entry: CaseWifiSavedNetwork) => {
    if (deletingKey || saving) return
    setDeletingKey(entry.rawName)
    setError('')
    setNotice('')
    try {
      const res = await callArkme<CaseWifiDeleteResult>('recorders.local.case.wifi.delete', {
        caseId,
        ssid: entry.ssid,
        rawName: entry.rawName,
      })
      setSaved(res.savedNetworks)
      if (connectedSsid === entry.ssid) setConnectedSsid(null)
      setNotice(res.deleted ? `已删除 Wi-Fi「${entry.ssid}」。` : '未找到对应已保存网络，已刷新列表。')
      onChanged()
    } catch (err) {
      setError(err instanceof Error ? err.message : '删除已保存 Wi-Fi 失败')
    } finally {
      setDeletingKey('')
    }
  }

  const willEvictOldest =
    saved.length >= MAX_SAVED_APS && ssid.length > 0 && !saved.some(item => item.ssid === ssid)

  return (
    <CaseModalDialog
      ariaLabel={tr('配置 Wi-Fi')}
      title={`${tr('配置 Wi-Fi')} · ${caseName}`}
      icon={<WifiHigh size={18} aria-hidden="true" />}
      wide
      busy={saving || Boolean(deletingKey)}
      onClose={onClose}
      footer={
        <>
          <button type="button" className="arkme-rec-button" disabled={saving} onClick={onClose}>
            {tr('完成')}
          </button>
          <button
            type="button"
            className="arkme-rec-button arkme-rec-primary"
            aria-label={tr('保存并连接')}
            disabled={saving || ssid.length === 0}
            onClick={() => void save()}
          >
            {tr(saving ? '正在保存并连接…' : '保存并连接')}
          </button>
        </>
      }
    >
          <p className="arkme-case-muted">
            {tr('充电盒仅支持 2.4GHz Wi-Fi 网络（不支持 5GHz），最多记住 4 个常用网络。')}
          </p>

          {error && <p role="alert" className="arkme-case-danger-banner"><Warning size={14} aria-hidden="true" /><span>{error}</span></p>}
          {notice && <p role="status" className="arkme-case-banner is-info"><span>{notice}</span></p>}

          {/* Saved Networks */}
          <div className="arkme-wifi-section arkme-wifi-card">
            <div className="arkme-wifi-section-head">
              <strong>{tr('已保存的网络')}</strong>
              <div style={{ display: 'inline-flex', alignItems: 'center', gap: 8 }}>
                {savedLoaded && <small className="arkme-case-muted">{`${saved.length} / ${MAX_SAVED_APS}`}</small>}
                <button
                  type="button"
                  className="arkme-rec-button arkme-case-mini-btn"
                  aria-label={tr(savedLoaded ? '刷新已保存网络' : '读取已保存网络')}
                  disabled={loadingList || saving || scanning}
                  onClick={() => void loadSavedList()}
                >
                  <ArrowsClockwise size={12} className={loadingList ? 'arkme-case-spin' : undefined} aria-hidden="true" />
                  <span>{tr(loadingList ? '正在读取…' : savedLoaded ? '刷新列表' : '读取已保存网络')}</span>
                </button>
              </div>
            </div>
            {!savedLoaded ? (
              <p className="arkme-case-muted">
                {connectedSsid
                  ? `${tr('当前已连接')}「${connectedSsid}」；${tr('点击右侧「读取已保存网络」可查看或删除已保存的 Wi-Fi。')}`
                  : tr('点击右侧「读取已保存网络」可查看已保存的 Wi-Fi，或直接扫描附近网络。')}
              </p>
            ) : saved.length === 0 ? (
              <p className="arkme-case-muted">{tr('尚未保存 Wi-Fi 网络')}</p>
            ) : (
              <ul className="arkme-wifi-list">
                {saved.map((item, index) => (
                  <li key={`${item.rawName}#${index}`} className="arkme-wifi-item">
                    <div className="arkme-wifi-item-main">
                      <strong>{item.ssid}</strong>
                      {connectedSsid === item.ssid && <span className="arkme-case-pill is-ok">{tr('当前已连接')}</span>}
                      {item.isOpen && <span className="arkme-case-pill is-muted">{tr('开放网络')}</span>}
                    </div>
                    <button
                      type="button"
                      className="arkme-rec-button arkme-case-mini-btn"
                      aria-label={`${tr('删除')} ${item.ssid}`}
                      disabled={Boolean(deletingKey) || saving}
                      onClick={() => void removeSaved(item)}
                    >
                      <Trash size={12} aria-hidden="true" />
                      <span>{tr(deletingKey === item.rawName ? '删除中…' : '删除')}</span>
                    </button>
                  </li>
                ))}
              </ul>
            )}
          </div>

          {/* Scan Nearby */}
          <div className="arkme-wifi-section arkme-wifi-card">
            <div className="arkme-wifi-section-head">
              <strong>{tr('附近的 2.4GHz 网络')}</strong>
              <button
                type="button"
                className="arkme-rec-button arkme-case-mini-btn"
                aria-label={tr('扫描附近网络')}
                disabled={scanning || saving}
                onClick={() => void scan()}
              >
                <ArrowsClockwise size={12} className={scanning ? 'arkme-case-spin' : undefined} aria-hidden="true" />
                <span>{tr(scanning ? '正在扫描…' : '扫描附近网络')}</span>
              </button>
            </div>
            {scanned.length > 0 && (
              <ul className="arkme-wifi-list">
                {scanned.map(net => (
                  <li key={net.ssid}>
                    <button
                      type="button"
                      className={`arkme-wifi-pick-btn ${ssid === net.ssid ? 'is-selected' : ''}`}
                      onClick={() => setSsid(net.ssid)}
                    >
                      <span className="arkme-wifi-item-main">
                        <strong>{net.ssid}</strong>
                        {!net.isOpen && <Lock size={12} aria-hidden="true" />}
                      </span>
                      <small className="arkme-case-muted">{signalLabel(net.rssi)}</small>
                    </button>
                  </li>
                ))}
              </ul>
            )}
          </div>

          {/* Add / Update Credentials Form */}
          <div className="arkme-wifi-form arkme-wifi-card">
            <label className="arkme-wifi-field">
              <span>{tr('Wi-Fi 名称')}</span>
              <input
                type="text"
                value={ssid}
                placeholder={tr('输入 2.4GHz Wi-Fi 名称')}
                disabled={saving}
                onChange={event => setSsid(event.target.value)}
              />
            </label>
            <div className="arkme-wifi-field">
              <span>{tr('Wi-Fi 密码（开放网络可留空）')}</span>
              <div className="arkme-wifi-password-wrap">
                <input
                  type={showPassword ? 'text' : 'password'}
                  value={password}
                  aria-label={tr('Wi-Fi 密码（开放网络可留空）')}
                  placeholder={tr('输入 Wi-Fi 密码')}
                  disabled={saving}
                  onChange={event => setPassword(event.target.value)}
                />
                <button
                  type="button"
                  className="arkme-rec-icon-button arkme-wifi-eye-btn"
                  aria-label={tr(showPassword ? '隐藏密码' : '显示密码')}
                  disabled={saving}
                  onClick={() => setShowPassword(prev => !prev)}
                >
                  {showPassword ? <EyeSlash size={15} aria-hidden="true" /> : <Eye size={15} aria-hidden="true" />}
                </button>
              </div>
            </div>
            {willEvictOldest && (
              <p className="arkme-case-banner is-warn" role="status">
                <Warning size={14} aria-hidden="true" />
                <span>{tr('已保存满 4 个网络，继续保存将自动替换最早保存的网络。')}</span>
              </p>
            )}
          </div>
    </CaseModalDialog>
  )
}
