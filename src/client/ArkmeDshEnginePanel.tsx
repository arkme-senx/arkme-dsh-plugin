import { ArrowClockwise } from '@phosphor-icons/react/dist/icons/ArrowClockwise'
import { Laptop } from '@phosphor-icons/react/dist/icons/Laptop'
import { Play } from '@phosphor-icons/react/dist/icons/Play'
import { ShieldCheck } from '@phosphor-icons/react/dist/icons/ShieldCheck'
import { WarningCircle } from '@phosphor-icons/react/dist/icons/WarningCircle'
import { useState, type CSSProperties } from 'react'
import { arkmeTheme } from './arkme-theme.js'
import type { DesktopDshEngineState } from './desktop-engine-store.js'
import { tr, useArkmeLocale } from './locale.js'

const styles: Record<string, CSSProperties> = {
  root: {
    width: '100%',
    height: '100%',
    display: 'grid',
    placeItems: 'center',
    padding: 24,
    boxSizing: 'border-box',
    background: arkmeTheme.base,
    color: arkmeTheme.text,
  },
  card: {
    width: 'min(480px, 100%)',
    padding: '24px 26px',
    borderRadius: 18,
    border: `1px solid ${arkmeTheme.border}`,
    background: arkmeTheme.elevated,
    boxShadow: '0 10px 30px rgba(23, 25, 28, .08)',
    display: 'flex',
    flexDirection: 'column',
    gap: 14,
  },
  header: {
    display: 'flex',
    alignItems: 'center',
    gap: 12,
  },
  iconWrap: {
    width: 40,
    height: 40,
    borderRadius: 12,
    display: 'grid',
    placeItems: 'center',
    background: arkmeTheme.input,
    border: `1px solid ${arkmeTheme.borderSoft}`,
    flex: 'none',
  },
  title: {
    margin: 0,
    fontSize: 16,
    fontWeight: 650,
    lineHeight: '22px',
  },
  subtitle: {
    margin: '3px 0 0',
    fontSize: 12.5,
    color: arkmeTheme.secondary,
    lineHeight: '18px',
  },
  errorBox: {
    padding: '10px 12px',
    borderRadius: 10,
    background: 'color-mix(in srgb, #e5484d 8%, transparent)',
    border: '1px solid color-mix(in srgb, #e5484d 24%, transparent)',
    color: arkmeTheme.secondary,
    fontSize: 12,
    lineHeight: '18px',
    maxHeight: 132,
    overflowY: 'auto',
    whiteSpace: 'pre-wrap',
    wordBreak: 'break-word',
    fontFamily: 'ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace',
  },
  reassurance: {
    padding: '9px 12px',
    borderRadius: 10,
    background: arkmeTheme.input,
    color: arkmeTheme.secondary,
    fontSize: 12,
    lineHeight: '18px',
  },
  actions: {
    display: 'flex',
    flexWrap: 'wrap',
    gap: 8,
    marginTop: 2,
  },
  primaryBtn: {
    display: 'inline-flex',
    alignItems: 'center',
    gap: 6,
    height: 34,
    padding: '0 14px',
    border: 0,
    borderRadius: 9,
    background: arkmeTheme.primaryAction,
    color: arkmeTheme.onPrimaryAction,
    font: 'inherit',
    fontSize: 12.5,
    fontWeight: 600,
    cursor: 'pointer',
  },
  secondaryBtn: {
    display: 'inline-flex',
    alignItems: 'center',
    gap: 6,
    height: 34,
    padding: '0 13px',
    border: `1px solid ${arkmeTheme.border}`,
    borderRadius: 9,
    background: arkmeTheme.input,
    color: arkmeTheme.text,
    font: 'inherit',
    fontSize: 12.5,
    fontWeight: 500,
    cursor: 'pointer',
  },
}

export function ArkmeDshEnginePanel({
  engine,
  onStart,
  onRestart,
  onRepairSafeMode,
  onReturnHome,
}: {
  engine: DesktopDshEngineState
  onStart(): Promise<void>
  onRestart(): Promise<void>
  onRepairSafeMode(): Promise<void>
  onReturnHome(): void
}) {
  useArkmeLocale()
  const [busy, setBusy] = useState(false)

  const runAction = async (action: () => Promise<void>) => {
    if (busy) return
    setBusy(true)
    try {
      await action()
    } finally {
      setBusy(false)
    }
  }

  const isWebMode = engine.runtimeMode === 'web'
  const isFailed = !isWebMode && engine.status === 'failed'
  const isStarting = !isWebMode && engine.status === 'starting'
  const isWarmupScheduled = !isWebMode && engine.status === 'idle' && engine.warmupScheduled === true
  const quarantinedPackages = engine.quarantinedPackages ?? []

  return <div style={styles.root} data-arkme-owned="dsh-engine-panel" data-arkme-dsh-engine-status={isWebMode ? 'web' : engine.status}>
    <section style={styles.card}>
      <div style={styles.header}>
        <span style={{ ...styles.iconWrap, color: isFailed ? '#f57c00' : '#5686fe' }} aria-hidden>
          {isFailed ? <WarningCircle size={22} weight="fill" /> : <Laptop size={22} />}
        </span>
        <div>
          <h3 style={styles.title}>
            {isWebMode
              ? tr('下载即我桌面端以开启本机电脑（DSH）')
              : isFailed
              ? tr('本机电脑引擎（DSH）启动异常')
              : isStarting
              ? tr('正在后台启动本机电脑引擎（DSH）…')
              : isWarmupScheduled
              ? tr('即将后台预热本机电脑引擎（DSH）')
              : tr('按需启动本机电脑引擎（DSH）')}
          </h3>
          <p style={styles.subtitle}>
            {isWebMode
              ? tr('当前为 Web 浏览器模式：云端 Arko、全部聊天、主题自定义与远程电脑控制均可直接使用；操作本机文件、终端与本地 Cordis 开发请安装桌面端。')
              : isFailed
              ? tr('DSH 引擎或第三方 Cordis 插件遇到兼容/加载问题，已自动与即我主程序隔离。')
              : isStarting
              ? tr('本机文件操作、终端与创造模式需要 DSH 引擎，就绪后将自动切入工作台。')
              : isWarmupScheduled
              ? tr('即我主壳已优先秒开，本机引擎将在首屏稳定后自动预热；你也可以立刻手动启动。')
              : tr('即我主壳已独立秒开；点击下方按钮即可按需激活本机 DSH 与 Cordis 创造模式。')}
          </p>
        </div>
      </div>

      {isFailed && engine.error && <div style={styles.errorBox} data-arkme-dsh-engine-error="true">
        {engine.error}
      </div>}

      {!isWebMode && quarantinedPackages.length > 0 && <div style={styles.reassurance} data-arkme-dsh-quarantined="true">
        {tr('已安全隔离异常扩展：{v0}', { v0: quarantinedPackages.join('、') })}
      </div>}

      <div style={styles.reassurance}>
        {isWebMode
          ? tr('同源一套界面：桌面端秒开即我主壳，且仅在需要本地开发与创造模式时激活 DSH。')
          : tr('不影响日常使用：Arko 云端主对话、分支对话、所有群私聊、发给自己、录音与日程均可正常使用。')}
      </div>

      <div style={styles.actions}>
        {isWebMode && <a
          href="https://jiwo.cc/download"
          target="_blank"
          rel="noopener noreferrer"
          data-arkme-dsh-download-desktop="true"
          style={{ ...styles.primaryBtn, textDecoration: 'none' }}
        >
          <Laptop size={14} weight="bold" aria-hidden />
          <span>{tr('下载即我桌面端')}</span>
        </a>}
        {!isWebMode && engine.status === 'idle' && <button
          type="button"
          data-arkme-dsh-engine-start="true"
          disabled={busy}
          style={{ ...styles.primaryBtn, opacity: busy ? 0.6 : 1 }}
          onClick={() => { void runAction(onStart) }}
        >
          <Play size={14} weight="fill" aria-hidden />
          <span>{tr('立即启动本机引擎')}</span>
        </button>}
        {isFailed && <>
          <button
            type="button"
            data-arkme-dsh-engine-repair="true"
            disabled={busy}
            style={{ ...styles.primaryBtn, opacity: busy ? 0.6 : 1 }}
            onClick={() => { void runAction(onRepairSafeMode) }}
          >
            <ShieldCheck size={15} weight="bold" aria-hidden />
            <span>{tr('安全模式启动（隔离故障插件）')}</span>
          </button>
          <button
            type="button"
            data-arkme-dsh-engine-retry="true"
            disabled={busy}
            style={{ ...styles.secondaryBtn, opacity: busy ? 0.6 : 1 }}
            onClick={() => { void runAction(onRestart) }}
          >
            <ArrowClockwise size={14} aria-hidden />
            <span>{tr('重试启动')}</span>
          </button>
        </>}
        <button type="button" style={styles.secondaryBtn} onClick={onReturnHome}>
          {tr('返回 Arko 首页')}
        </button>
      </div>
    </section>
  </div>
}
