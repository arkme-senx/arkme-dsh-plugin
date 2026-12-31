// PARITY_SPEC: docs/feature-parity/hardware-devices-system-miniapp.md (跨端对齐必读：桌面端我的设备系统小程序并行宿主、常驻勿拔线提示与原生回退)
import { useCallback, useEffect, useState, type CSSProperties } from 'react'
import type { LocalRecorderSnapshot } from '../../local-recorder/contract.js'
import { callArkme } from '../api.js'
import { arkmeHardwareDevicesMiniAppPref } from '../hardware-devices-miniapp-pref.js'
import { tr, useArkmeLocale } from '../locale.js'
import { useScopedMiniAppWorkspace } from '../use-scoped-miniapp-workspace.js'
import recorderCss from './local-recorder.css?inline'

export interface HardwareDevicesMiniAppPanelProps {
  accountKey: string
  onClose(): void
  onSwitchToLegacy(initialTarget?: string): void
  onSnapshotChange?: ((snapshot: LocalRecorderSnapshot) => void) | undefined
}

const SUPPORTED_HARDWARE_HOST_ACTIONS = [] as const

export function HardwareDevicesMiniAppPanel({
  accountKey,
  onClose,
  onSwitchToLegacy,
  onSnapshotChange,
}: HardwareDevicesMiniAppPanelProps) {
  useArkmeLocale()
  const [passiveSnap, setPassiveSnap] = useState<LocalRecorderSnapshot>()

  const activeUpgradingCase = (passiveSnap?.cases ?? []).find(
    (c) => c.upgradeJob?.state === 'running' || c.upgradeJob?.doNotUnplug,
  )

  const handleHardwareNativeFlow = useCallback((directive: {
    flow: string
    caseId?: string
    pendantId?: string
    recorderId?: string
  }) => {
    // Enforce doNotUnplug switch guard across BOTH button and bridge flow paths (R1 F7)
    if (activeUpgradingCase?.upgradeJob?.doNotUnplug) {
      return
    }
    if (directive.flow === 'switch_to_legacy_ui') {
      arkmeHardwareDevicesMiniAppPref.setEnabled(accountKey, false)
      onSwitchToLegacy('')
      return
    }
    if (directive.flow === 'legacy_recorder_workspace') {
      const target = directive.recorderId ? `recorder:${directive.recorderId}` : ''
      onSwitchToLegacy(target)
      return
    }
    if (directive.flow === 'case_detail_native') {
      onSwitchToLegacy(directive.caseId ? `case:${directive.caseId}` : '')
      return
    }
    if (directive.flow === 'pendant_detail_native') {
      onSwitchToLegacy(directive.pendantId ? `pendant:${directive.pendantId}` : '')
    }
  }, [accountKey, activeUpgradingCase?.upgradeJob?.doNotUnplug, onSwitchToLegacy])

  const workspace = useScopedMiniAppWorkspace({
    systemSlug: 'hardware-devices',
    accountKey,
    supportedActions: SUPPORTED_HARDWARE_HOST_ACTIONS,
    loadFailedMessage: tr('「我的设备」新版小程序暂未加载成功，可一键切回原版'),
    onHardwareNativeFlow: handleHardwareNativeFlow,
    onHostAction: async () => ({ status: 'unsupported' }),
  })

  const { session, loading, error, toast, retry, iframeRef, iframeReadyRef, postReply } = workspace

  // Passive zero-port-open observer: keeps collapsed/header doNotUnplug safety banner truthful
  // and pushes throttled `hardware.changed` ticks to the mounted MiniApp during active jobs.
  useEffect(() => {
    const controller = new AbortController()
    let timer: ReturnType<typeof setTimeout> | undefined
    let pushGen = 0
    const poll = async () => {
      try {
        const snap = await callArkme<LocalRecorderSnapshot>('recorders.local.snapshot', {}, controller.signal)
        if (controller.signal.aborted) return
        setPassiveSnap(snap)
        onSnapshotChange?.(snap)
        const hasActiveJob = Boolean(
          (snap.cases ?? []).some((c) => c.upgradeJob?.state === 'running' || c.upgradeJob?.doNotUnplug) ||
            (snap.devices ?? []).some((d) => d.job?.state === 'syncing'),
        )
        if (hasActiveJob && session?.sessionId && iframeReadyRef.current) {
          pushGen += 1
          postReply(session.sessionId, {
            v: 1,
            type: 'event',
            source: 'host',
            target: 'web',
            event: 'hardware.changed',
            payload: { reason: 'passive_job_tick', tick: pushGen },
          })
        }
        timer = setTimeout(() => { void poll() }, hasActiveJob ? 2500 : 8000)
      } catch {
        // Silent passive retry
        if (!controller.signal.aborted) {
          timer = setTimeout(() => { void poll() }, 10000)
        }
      }
    }
    void poll()
    return () => {
      controller.abort()
      clearTimeout(timer)
    }
  }, [session?.sessionId, iframeReadyRef, postReply, onSnapshotChange])

  const disableSwitch = Boolean(activeUpgradingCase?.upgradeJob?.doNotUnplug)

  return (
    <div role="presentation" className="arkme-rec-overlay">
      <style>{recorderCss}</style>
      <section
        role="dialog"
        aria-modal="true"
        aria-label={tr('本地设备')}
        className="arkme-rec-panel"
        style={{ '--rec-sidebar': '0px' } as CSSProperties}
      >
        <header className="arkme-rec-header">
          <strong className="arkme-rec-title">{tr('本地设备')}</strong>
          <span
            style={{
              padding: '2px 7px',
              borderRadius: 999,
              background: 'rgba(14,159,110,0.14)',
              color: '#0e9f6e',
              fontSize: 11,
              fontWeight: 600,
            }}
          >
            {tr('新版小程序 · 并行验证')}
          </span>
          {session?.version ? (
            <span style={{ fontSize: 12, opacity: 0.7 }}>v{session.version}</span>
          ) : null}
          <span
            className={`arkme-rec-header-status ${activeUpgradingCase?.upgradeJob?.doNotUnplug ? 'is-critical' : ''}`}
            role="status"
          >
            {activeUpgradingCase?.upgradeJob
              ? `${activeUpgradingCase.name} · ${
                  activeUpgradingCase.upgradeJob.doNotUnplug
                    ? tr('升级中，请勿拔线')
                    : activeUpgradingCase.upgradeJob.currentStepLabel
                } ${Math.round(activeUpgradingCase.upgradeJob.progressPct ?? 0)}%`
              : ''}
          </span>
          <button
            type="button"
            className="arkme-rec-button arkme-rec-ghost"
            disabled={disableSwitch}
            title={disableSwitch ? tr('升级关键阶段暂不可切换页面') : tr('切回原版页面')}
            onClick={() => {
              arkmeHardwareDevicesMiniAppPref.setEnabled(accountKey, false)
              onSwitchToLegacy('')
            }}
          >
            {tr('切回原版')}
          </button>
          <span className="arkme-rec-header-divider" aria-hidden="true" />
          <button
            type="button"
            className="arkme-rec-icon-button"
            aria-label={tr('关闭本地设备')}
            title={tr(activeUpgradingCase ? '收起面板' : '关闭')}
            onClick={onClose}
          >
            <span aria-hidden="true" style={{ fontSize: 16, lineHeight: 1 }}>✕</span>
          </button>
        </header>

        <div style={{ position: 'relative', flex: 1, minHeight: 0, minWidth: 0, background: 'var(--arkme-page, #f5f6f8)' }}>
          {loading && (
            <div style={{ display: 'grid', placeItems: 'center', height: '100%', color: 'var(--arkme-secondary-text, #6b7280)', fontSize: 13 }}>
              {tr('正在加载新版「我的设备」小程序…')}
            </div>
          )}
          {!loading && error && (
            <div style={{ display: 'flex', flexDirection: 'column', alignItems: 'center', justifyContent: 'center', height: '100%', gap: 10, padding: 24, textAlign: 'center' }}>
              <div style={{ color: 'var(--arkme-primary-text, #181a1f)', fontSize: 15, fontWeight: 600 }}>
                {tr('新版「我的设备」小程序暂不可用')}
              </div>
              <div style={{ color: 'var(--arkme-secondary-text, #6b7280)', fontSize: 12, maxWidth: 420 }}>
                {error}
              </div>
              <div style={{ display: 'flex', gap: 8 }}>
                <button
                  type="button"
                  className="arkme-rec-button"
                  onClick={retry}
                >
                  {tr('重试')}
                </button>
                <button
                  type="button"
                  className="arkme-rec-button arkme-rec-primary"
                  onClick={() => {
                    arkmeHardwareDevicesMiniAppPref.setEnabled(accountKey, false)
                    onSwitchToLegacy('')
                  }}
                >
                  {tr('立即切回原版')}
                </button>
              </div>
            </div>
          )}
          {!loading && !error && session && (
            <iframe
              ref={iframeRef}
              title={tr('我的设备小程序')}
              src={session.previewUrl}
              sandbox="allow-scripts allow-forms allow-modals"
              style={{ display: 'block', width: '100%', height: '100%', border: 'none', background: 'transparent' }}
            />
          )}
          {toast && (
            <div
              role="status"
              style={{
                position: 'absolute',
                left: '50%',
                bottom: 18,
                transform: 'translateX(-50%)',
                background: 'rgba(17,24,39,0.9)',
                color: '#fff',
                fontSize: 12,
                padding: '7px 14px',
                borderRadius: 999,
                pointerEvents: 'none',
                zIndex: 10,
              }}
            >
              {toast}
            </div>
          )}
        </div>
      </section>
    </div>
  )
}
