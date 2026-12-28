// PARITY_SPEC: docs/feature-parity/miniapp-unified-cache.md (跨端对齐必读：桌面端单小程序缓存卡与全局设置小程序缓存明细)
import { useCallback, useEffect, useRef, useState } from 'react'
import { arkmeTheme } from './arkme-theme.js'
import { callArkme } from './api.js'
import { tr } from './locale.js'
import type { DesktopMiniAppStorageSummary } from '../miniapps/desktop-runtime.js'
import { miniAppPlayerStyles } from './miniapp-player/miniapp-player-helpers.js'

export function formatMiniAppBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return '0 B'
  if (bytes < 1024) return `${Math.round(bytes)} B`
  const units = ['KB', 'MB', 'GB']
  let val = bytes / 1024
  let idx = 0
  while (val >= 1024 && idx < units.length - 1) {
    val /= 1024
    idx += 1
  }
  return `${val.toFixed(1)} ${units[idx]}`
}

export function ArkmeMiniAppSingleCacheCard({
  extensionId,
  isPublishedMiniApp,
  strictIsolated,
  onCacheCleared,
}: {
  extensionId: string
  isPublishedMiniApp: boolean
  strictIsolated: boolean
  onCacheCleared?: () => void
}) {
  const [summary, setSummary] = useState<DesktopMiniAppStorageSummary>()
  const [loading, setLoading] = useState(false)
  const [clearing, setClearing] = useState(false)
  const [notice, setNotice] = useState('')
  const mounted = useRef(true)

  const load = useCallback(async () => {
    if (!isPublishedMiniApp || !extensionId) return
    setLoading(true)
    try {
      const res = await callArkme<DesktopMiniAppStorageSummary>('miniapps.desktop.storage-summary', { extensionId })
      if (mounted.current) setSummary(res)
    } catch {
      // ignore transient error
    } finally {
      if (mounted.current) setLoading(false)
    }
  }, [extensionId, isPublishedMiniApp])

  useEffect(() => {
    mounted.current = true
    void load()
    return () => { mounted.current = false }
  }, [load])

  const item = Array.isArray(summary?.items) ? summary.items.find((i) => i.extensionId === extensionId) : undefined
  const cleanableBytes = item?.cleanableCacheBytes ?? 0
  const localSaveBytes = item?.localSaveBytes ?? 0
  const bundleBytes = item?.activeBundleBytes ?? 0

  const handleClear = async () => {
    if (clearing || !isPublishedMiniApp) return
    setClearing(true)
    setNotice('')
    try {
      const res = await callArkme<{ clearedBytes: number; preservedSaveBytes: number }>('miniapps.desktop.clear-cache', { extensionId })
      if (!mounted.current) return
      setNotice(
        res.clearedBytes > 0
          ? tr('已清理 {v0} 临时缓存（本机存档与授权已保留）', { v0: formatMiniAppBytes(res.clearedBytes) })
          : tr('暂无可清理临时缓存（本机存档与授权已保留）'),
      )
      await load()
      onCacheCleared?.()
    } catch {
      if (mounted.current) setNotice(tr('清理临时缓存失败，请稍后重试'))
    } finally {
      if (mounted.current) setClearing(false)
    }
  }

  return (
    <div style={{ ...miniAppPlayerStyles.consentCard, gap: 8 }} data-miniapp-cache-card="true">
      <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8 }}>
        <span style={{ fontSize: 13, fontWeight: 650, color: arkmeTheme.text }}>{tr('缓存与存储')}</span>
        {isPublishedMiniApp && (
          <span style={{ fontSize: 11, color: arkmeTheme.secondary }}>
            {loading && !summary ? tr('统计中…') : formatMiniAppBytes(item?.totalBytes ?? 0)}
          </span>
        )}
      </div>
      {!isPublishedMiniApp ? (
        <div style={{ fontSize: 12, color: arkmeTheme.caption }}>
          {tr('本地未上架预览模式的数据仅保存在当前窗口会话内存，关闭窗口即自动释放。')}
        </div>
      ) : strictIsolated ? (
        <div style={{ fontSize: 12, color: arkmeTheme.caption }}>
          {tr('严格隐私隔离小程序不落盘持久化业务缓存，关闭窗口即自动销毁内存态。')}
        </div>
      ) : (
        <>
          <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8 }}>
            <div style={{ display: 'flex', flexDirection: 'column', gap: 2 }}>
              <span style={{ fontSize: 12.5, fontWeight: 550, color: arkmeTheme.text }}>
                {tr('可清理临时缓存')} · {formatMiniAppBytes(cleanableBytes)}
              </span>
              <span style={{ fontSize: 11, color: arkmeTheme.caption }}>
                {tr('含首屏秒开快照与历史旧包，清理不丢数据、不影响授权')}
              </span>
            </div>
            <button
              type="button"
              data-miniapp-clear-cache-btn="true"
              disabled={clearing || loading}
              style={miniAppPlayerStyles.actionBtn}
              onClick={() => { void handleClear() }}
            >
              {clearing ? tr('清理中…') : tr('清理缓存')}
            </button>
          </div>
          <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8, fontSize: 11.5, color: arkmeTheme.secondary, borderTop: `1px solid ${arkmeTheme.borderSoft}`, paddingTop: 6 }}>
            <span>{tr('本机离线存档（已保护）')}：{formatMiniAppBytes(localSaveBytes)}</span>
            <span>{tr('安装包')}：{formatMiniAppBytes(bundleBytes)}</span>
          </div>
          {notice !== '' && (
            <div role="status" style={{ fontSize: 11.5, color: arkmeTheme.accent }}>{notice}</div>
          )}
        </>
      )}
    </div>
  )
}

export function ArkmeMiniAppGlobalCachePanel({ scope }: { scope: string }) {
  const [summary, setSummary] = useState<DesktopMiniAppStorageSummary>()
  const [loading, setLoading] = useState(true)
  const [busyKey, setBusyKey] = useState('')
  const [notice, setNotice] = useState('')
  const [error, setError] = useState('')
  const mounted = useRef(true)

  const load = useCallback(async () => {
    setLoading(true)
    setError('')
    try {
      const res = await callArkme<DesktopMiniAppStorageSummary>('miniapps.desktop.storage-summary', {})
      if (mounted.current) setSummary(res)
    } catch {
      if (mounted.current) setError(tr('小程序缓存信息暂时无法读取，请稍后重试。'))
    } finally {
      if (mounted.current) setLoading(false)
    }
  }, [])

  useEffect(() => {
    mounted.current = true
    setNotice('')
    void load()
    return () => { mounted.current = false }
  }, [scope, load])

  const handleClearAll = async () => {
    if (busyKey !== '') return
    setBusyKey('all')
    setNotice('')
    setError('')
    try {
      const res = await callArkme<{ clearedBytes: number; preservedSaveBytes: number; clearedApps: number }>('miniapps.desktop.clear-cache', {})
      if (!mounted.current) return
      setNotice(tr('已清理 {v0} 临时缓存，所有本机离线存档与权限授权均已完整保留。', { v0: formatMiniAppBytes(res.clearedBytes) }))
      await load()
    } catch {
      if (mounted.current) setError(tr('清理全部小程序临时缓存失败，请重试。'))
    } finally {
      if (mounted.current) setBusyKey('')
    }
  }

  const handleClearOneCache = async (extensionId: string, name: string) => {
    if (busyKey !== '') return
    setBusyKey(`cache:${extensionId}`)
    setNotice('')
    setError('')
    try {
      const res = await callArkme<{ clearedBytes: number }>('miniapps.desktop.clear-cache', { extensionId })
      if (!mounted.current) return
      setNotice(tr('已清理「{v0}」{v1} 临时缓存（本机存档已保留）。', { v0: name, v1: formatMiniAppBytes(res.clearedBytes) }))
      await load()
    } catch {
      if (mounted.current) setError(tr('清理失败，请稍后重试。'))
    } finally {
      if (mounted.current) setBusyKey('')
    }
  }

  const handleClearOneBundle = async (extensionId: string, name: string) => {
    if (busyKey !== '') return
    setBusyKey(`bundle:${extensionId}`)
    setNotice('')
    setError('')
    try {
      const res = await callArkme<{ clearedBytes: number; skippedActive: boolean }>('miniapps.desktop.clear-bundle', { extensionId })
      if (!mounted.current) return
      setNotice(
        res.skippedActive
          ? tr('「{v0}」正在解压或运行中，暂未清理包体。', { v0: name })
          : tr('已释放「{v0}」安装包 {v1}（保留授权，下次打开自动重新下载）。', { v0: name, v1: formatMiniAppBytes(res.clearedBytes) }),
      )
      await load()
    } catch {
      if (mounted.current) setError(tr('清理安装包失败，请稍后重试。'))
    } finally {
      if (mounted.current) setBusyKey('')
    }
  }

  return (
    <div className="arkme-data-panel" data-arkme-miniapp-global-cache="true" style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
      <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 10, flexWrap: 'wrap' }}>
        <div>
          <h3 style={{ margin: 0 }}>{tr('小程序本地缓存管理')}</h3>
          <p className="arkme-data-hint" style={{ margin: '4px 0 0' }}>
            {tr('临时缓存（首屏秒开快照与历史旧包）可放心清理；本机离线存档与云端数据默认受保护不会被误删。')}
          </p>
        </div>
        <div style={{ display: 'flex', gap: 8 }}>
          <button
            type="button"
            className="arkme-settings-link"
            disabled={loading || busyKey !== ''}
            onClick={() => { void load() }}
          >
            {loading ? tr('统计中…') : tr('刷新')}
          </button>
          <button
            type="button"
            data-miniapp-global-clear-all="true"
            disabled={loading || busyKey !== '' || (summary?.cleanableCacheBytes ?? 0) <= 0}
            onClick={() => { void handleClearAll() }}
          >
            {busyKey === 'all'
              ? tr('清理中…')
              : tr('一键清理全部临时缓存（{v0}）', { v0: formatMiniAppBytes(summary?.cleanableCacheBytes ?? 0) })}
          </button>
        </div>
      </div>

      {summary && (
        <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(150px, 1fr))', gap: 8 }}>
          <div style={{ padding: '10px 12px', borderRadius: 10, border: `1px solid ${arkmeTheme.borderSoft}`, background: arkmeTheme.layer1 }}>
            <div style={{ fontSize: 11.5, color: arkmeTheme.secondary }}>{tr('可安全清理缓存')}</div>
            <div style={{ fontSize: 16, fontWeight: 650, color: arkmeTheme.text }}>{formatMiniAppBytes(summary.cleanableCacheBytes)}</div>
          </div>
          <div style={{ padding: '10px 12px', borderRadius: 10, border: `1px solid ${arkmeTheme.borderSoft}`, background: arkmeTheme.layer1 }}>
            <div style={{ fontSize: 11.5, color: arkmeTheme.secondary }}>{tr('已装小程序包体')}</div>
            <div style={{ fontSize: 16, fontWeight: 650, color: arkmeTheme.text }}>{formatMiniAppBytes(summary.activeBundleBytes)}</div>
          </div>
          <div style={{ padding: '10px 12px', borderRadius: 10, border: `1px solid ${arkmeTheme.borderSoft}`, background: arkmeTheme.layer1 }}>
            <div style={{ fontSize: 11.5, color: arkmeTheme.secondary }}>{tr('受保护本机存档')}</div>
            <div style={{ fontSize: 16, fontWeight: 650, color: arkmeTheme.text }}>{formatMiniAppBytes(summary.protectedLocalSaveBytes)}</div>
          </div>
        </div>
      )}

      {error !== '' && <p role="alert" className="arkme-data-error">{error}</p>}
      {notice !== '' && <p role="status" style={{ margin: 0, fontSize: 12.5, color: arkmeTheme.accent }}>{notice}</p>}

      {loading && !summary ? (
        <p className="arkme-data-hint">{tr('正在统计各小程序占用…')}</p>
      ) : !summary || !Array.isArray(summary.items) || summary.items.length === 0 ? (
        <p className="arkme-data-hint">{tr('暂无本地缓存的小程序记录。')}</p>
      ) : (
        <ul style={{ listStyle: 'none', margin: 0, padding: 0, display: 'flex', flexDirection: 'column', gap: 8 }}>
          {summary.items.map((item) => (
            <li
              key={item.extensionId}
              data-miniapp-cache-item={item.extensionId}
              style={{
                padding: '10px 12px',
                borderRadius: 10,
                border: `1px solid ${arkmeTheme.borderSoft}`,
                background: arkmeTheme.layer1,
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'space-between',
                gap: 10,
                flexWrap: 'wrap',
              }}
            >
              <div style={{ minWidth: 0, flex: '1 1 220px' }}>
                <div style={{ fontSize: 13.5, fontWeight: 600, color: arkmeTheme.text }}>{item.name}</div>
                <div style={{ fontSize: 11.5, color: arkmeTheme.secondary, marginTop: 2 }}>
                  {tr('临时缓存')} {formatMiniAppBytes(item.cleanableCacheBytes)}
                  {' · '}
                  {tr('安装包')} {formatMiniAppBytes(item.activeBundleBytes)}
                  {' · '}
                  {tr('本机存档（保留）')} {formatMiniAppBytes(item.localSaveBytes)}
                </div>
              </div>
              <div style={{ display: 'flex', gap: 6, flexShrink: 0 }}>
                <button
                  type="button"
                  disabled={busyKey !== '' || item.cleanableCacheBytes <= 0}
                  onClick={() => { void handleClearOneCache(item.extensionId, item.name) }}
                >
                  {busyKey === `cache:${item.extensionId}` ? tr('清理中…') : tr('清缓存')}
                </button>
                <button
                  type="button"
                  disabled={busyKey !== '' || item.bundleBytes <= 0}
                  onClick={() => { void handleClearOneBundle(item.extensionId, item.name) }}
                >
                  {busyKey === `bundle:${item.extensionId}` ? tr('清理中…') : tr('清包体')}
                </button>
              </div>
            </li>
          ))}
        </ul>
      )}
    </div>
  )
}
