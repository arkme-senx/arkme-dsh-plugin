// PARITY_SPEC: docs/feature-parity/on-demand-harness-install.md
import { ArrowClockwise } from '@phosphor-icons/react/dist/icons/ArrowClockwise'
import { DownloadSimple } from '@phosphor-icons/react/dist/icons/DownloadSimple'
import { FolderOpen } from '@phosphor-icons/react/dist/icons/FolderOpen'
import { Laptop } from '@phosphor-icons/react/dist/icons/Laptop'
import { Play } from '@phosphor-icons/react/dist/icons/Play'
import { PuzzlePiece } from '@phosphor-icons/react/dist/icons/PuzzlePiece'
import { ShieldCheck } from '@phosphor-icons/react/dist/icons/ShieldCheck'
import { Sparkle } from '@phosphor-icons/react/dist/icons/Sparkle'
import { WarningCircle } from '@phosphor-icons/react/dist/icons/WarningCircle'
import { X } from '@phosphor-icons/react/dist/icons/X'
import { useState, type CSSProperties } from 'react'
import { arkmeTheme } from './arkme-theme.js'
import {
  cancelDesktopDshEngineInstall,
  formatDshDownloadSize,
  installAndStartDesktopDshEngine,
  isDesktopDshEngineInstalled,
  type DesktopDshEngineState,
} from './desktop-engine-store.js'
import { tr, useArkmeLocale } from './locale.js'

export type ArkmeDshEnginePanelContext = 'arko-local' | 'harness' | 'extensions' | 'miniapp'
export type ArkmeDshEnginePanelVariant = 'page' | 'inline'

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
  rootInline: {
    width: '100%',
    display: 'flex',
    justifyContent: 'center',
    boxSizing: 'border-box',
    color: arkmeTheme.text,
  },
  card: {
    width: 'min(520px, 100%)',
    padding: '24px 26px',
    borderRadius: 18,
    border: `1px solid ${arkmeTheme.border}`,
    background: arkmeTheme.elevated,
    boxShadow: '0 10px 30px rgba(23, 25, 28, .08)',
    display: 'flex',
    flexDirection: 'column',
    gap: 14,
  },
  cardInline: {
    width: '100%',
    padding: '20px 22px',
    borderRadius: 16,
    border: `1px solid ${arkmeTheme.border}`,
    background: arkmeTheme.elevated,
    boxShadow: '0 6px 22px rgba(23, 25, 28, .06)',
    display: 'flex',
    flexDirection: 'column',
    gap: 13,
    boxSizing: 'border-box',
  },
  header: {
    display: 'flex',
    alignItems: 'flex-start',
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
  titleRow: {
    display: 'flex',
    alignItems: 'center',
    gap: 8,
    flexWrap: 'wrap',
  },
  title: {
    margin: 0,
    fontSize: 16,
    fontWeight: 650,
    lineHeight: '22px',
  },
  badge: {
    display: 'inline-flex',
    alignItems: 'center',
    height: 20,
    padding: '0 7px',
    borderRadius: 999,
    fontSize: 11,
    fontWeight: 600,
    background: 'color-mix(in srgb, #5686fe 12%, transparent)',
    color: '#4a75e8',
  },
  subtitle: {
    margin: '4px 0 0',
    fontSize: 12.5,
    color: arkmeTheme.secondary,
    lineHeight: '18px',
  },
  featureGrid: {
    display: 'grid',
    gridTemplateColumns: 'repeat(auto-fit, minmax(150px, 1fr))',
    gap: 8,
  },
  featureItem: {
    display: 'flex',
    alignItems: 'flex-start',
    gap: 8,
    padding: '10px 11px',
    borderRadius: 11,
    background: arkmeTheme.input,
    border: `1px solid ${arkmeTheme.borderSoft}`,
  },
  featureIcon: {
    color: '#5686fe',
    marginTop: 1,
    flex: 'none',
  },
  featureTitle: {
    fontSize: 12.5,
    fontWeight: 600,
    color: arkmeTheme.text,
    lineHeight: '17px',
  },
  featureDesc: {
    marginTop: 2,
    fontSize: 11.5,
    color: arkmeTheme.secondary,
    lineHeight: '16px',
  },
  progressWrap: {
    display: 'flex',
    flexDirection: 'column',
    gap: 8,
    padding: '12px 13px',
    borderRadius: 12,
    background: arkmeTheme.input,
    border: `1px solid ${arkmeTheme.borderSoft}`,
  },
  progressMeta: {
    display: 'flex',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 8,
    fontSize: 12,
    color: arkmeTheme.secondary,
  },
  progressTrack: {
    width: '100%',
    height: 6,
    borderRadius: 999,
    background: arkmeTheme.borderSoft,
    overflow: 'hidden',
  },
  progressFill: {
    height: '100%',
    borderRadius: 999,
    background: arkmeTheme.primaryAction,
    transition: 'width 180ms ease',
  },
  stageRow: {
    display: 'flex',
    alignItems: 'center',
    gap: 10,
    flexWrap: 'wrap',
    fontSize: 11.5,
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
    alignItems: 'center',
    gap: 8,
    marginTop: 2,
  },
  primaryBtn: {
    display: 'inline-flex',
    alignItems: 'center',
    gap: 6,
    height: 35,
    padding: '0 15px',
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
    height: 35,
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

function introCopy(context: ArkmeDshEnginePanelContext): { title: string; subtitle: string } {
  if (context === 'arko-local') {
    return {
      title: tr('开启 DeepSeek Harness 本机引擎'),
      subtitle: tr('首次使用本机能力需按需下载 DeepSeek Harness 运行时，启动后即可在 Arko 中直接操作这台电脑。'),
    }
  }
  if (context === 'extensions') {
    return {
      title: tr('下载并启动 Harness 引擎以使用扩展市集'),
      subtitle: tr('扩展市集、桌面小程序与 Cordis 创造模式运行在 DeepSeek Harness 本机引擎中；首次点击即可按需下载并启动。'),
    }
  }
  if (context === 'miniapp') {
    return {
      title: tr('下载并启动 Harness 引擎以打开小程序'),
      subtitle: tr('桌面小程序依赖 DeepSeek Harness 本机引擎运行；下载并启动后即可立即使用。'),
    }
  }
  return {
    title: tr('开启 DeepSeek Harness 本机工作台'),
    subtitle: tr('首次安装仅加载即我核心组件以实现秒开体验；点击下方按钮即可按需下载并启动本机引擎。'),
  }
}

export function ArkmeDshEnginePanel({
  engine,
  variant = 'page',
  context = 'harness',
  onStart,
  onInstallAndStart = installAndStartDesktopDshEngine,
  onCancelInstall = cancelDesktopDshEngineInstall,
  onRestart,
  onRepairSafeMode,
  onReturnHome,
  pendingHint,
}: {
  engine: DesktopDshEngineState
  variant?: ArkmeDshEnginePanelVariant
  context?: ArkmeDshEnginePanelContext
  onStart(): Promise<void>
  onInstallAndStart?(): Promise<void>
  onCancelInstall?(): Promise<void>
  onRestart(): Promise<void>
  onRepairSafeMode(): Promise<void>
  onReturnHome(): void
  pendingHint?: { message: string; dismissLabel?: string; onDismiss?: () => void }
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
  const isNotInstalled = !isWebMode && engine.status === 'not-installed'
  const isDownloading = !isWebMode && engine.status === 'downloading'
  const isInstalling = !isWebMode && engine.status === 'installing'
  const isProvisioning = isDownloading || isInstalling
  const isFailed = !isWebMode && engine.status === 'failed'
  const isInstallFailure = isFailed && (engine.failureStage === 'install' || !isDesktopDshEngineInstalled(engine))
  const isStarting = !isWebMode && engine.status === 'starting'
  const isWarmupScheduled = !isWebMode && engine.status === 'idle' && engine.warmupScheduled === true
  const quarantinedPackages = engine.quarantinedPackages ?? []
  const downloadSizeLabel = formatDshDownloadSize(engine.downloadSizeBytes)
  const installPercent = Math.max(0, Math.min(100, Math.round(engine.installPercent ?? (isInstalling ? 100 : 0))))
  const intro = introCopy(context)

  const phaseLabel = isDownloading
    ? tr('正在下载 DeepSeek Harness 运行时… {v0}%', { v0: String(installPercent) })
    : engine.installPhase === 'verify'
    ? tr('正在校验运行时文件完整性…')
    : tr('正在安装 DeepSeek Harness 运行环境…')

  const stageColor = (state: 'done' | 'active' | 'pending'): string => (
    state === 'done' ? '#189c52' : state === 'active' ? '#4a75e8' : arkmeTheme.tertiary
  )

  const returnLabel = variant === 'inline' ? tr('先用云端 Arko') : tr('返回 Arko 首页')

  return <div
    style={variant === 'inline' ? styles.rootInline : styles.root}
    data-arkme-owned="dsh-engine-panel"
    data-arkme-dsh-engine-variant={variant}
    data-arkme-dsh-engine-context={context}
    data-arkme-dsh-engine-status={isWebMode ? 'web' : engine.status}
  >
    <section style={variant === 'inline' ? styles.cardInline : styles.card}>
      <div style={styles.header}>
        <span style={{ ...styles.iconWrap, color: isFailed ? '#f57c00' : '#5686fe' }} aria-hidden>
          {isFailed ? <WarningCircle size={22} weight="fill" />
            : isNotInstalled || isProvisioning ? <DownloadSimple size={21} weight="bold" />
            : <Laptop size={22} />}
        </span>
        <div style={{ minWidth: 0, flex: 1 }}>
          <div style={styles.titleRow}>
            <h3 style={styles.title}>
              {isWebMode
                ? tr('下载即我桌面端以开启本机电脑（DSH）')
                : isNotInstalled
                ? intro.title
                : isDownloading
                ? tr('正在下载 DeepSeek Harness 引擎…')
                : isInstalling
                ? tr('正在安装并准备本机引擎…')
                : isInstallFailure
                ? tr('本机电脑引擎（DSH）下载或安装失败')
                : isFailed
                ? tr('本机电脑引擎（DSH）启动异常')
                : isStarting
                ? tr('正在后台启动本机电脑引擎（DSH）…')
                : isWarmupScheduled
                ? tr('即将后台预热本机电脑引擎（DSH）')
                : tr('按需启动本机电脑引擎（DSH）')}
            </h3>
            {isNotInstalled && downloadSizeLabel && <span style={styles.badge}>
              {tr('约 {v0}', { v0: downloadSizeLabel })}
            </span>}
          </div>
          <p style={styles.subtitle}>
            {isWebMode
              ? tr('当前为 Web 浏览器模式：云端 Arko、全部聊天、主题自定义与远程电脑控制均可直接使用；操作本机文件、终端与本地 Cordis 开发请安装桌面端。')
              : isNotInstalled
              ? intro.subtitle
              : isProvisioning
              ? tr('首次按需安装完成后将自动启动本机引擎，并在就绪后自动切入工作台。')
              : isInstallFailure
              ? tr('DeepSeek Harness 运行时下载或完整性校验未完成，已保留即我主程序正常运行，请检查网络后重试。')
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

      {pendingHint && <div
        style={{
          ...styles.reassurance,
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'space-between',
          gap: 10,
          border: '1px solid color-mix(in srgb, #5686fe 28%, transparent)',
          background: 'color-mix(in srgb, #5686fe 8%, transparent)',
          color: arkmeTheme.text,
        }}
        data-arkme-dsh-engine-pending-hint="true"
      >
        <span>{pendingHint.message}</span>
        {pendingHint.onDismiss && <button
          type="button"
          style={{ ...styles.secondaryBtn, height: 26, padding: '0 9px', fontSize: 11.5, flex: 'none' }}
          onClick={pendingHint.onDismiss}
        >
          {pendingHint.dismissLabel ?? tr('取消')}
        </button>}
      </div>}

      {isNotInstalled && <div style={styles.featureGrid} data-arkme-dsh-engine-intro="true">
        <div style={styles.featureItem}>
          <FolderOpen size={16} style={styles.featureIcon} aria-hidden />
          <div>
            <div style={styles.featureTitle}>{tr('本机文件与终端')}</div>
            <div style={styles.featureDesc}>{tr('读写本地项目目录，执行命令行与自动化脚本')}</div>
          </div>
        </div>
        <div style={styles.featureItem}>
          <PuzzlePiece size={16} style={styles.featureIcon} aria-hidden />
          <div>
            <div style={styles.featureTitle}>{tr('扩展市集与小程序')}</div>
            <div style={styles.featureDesc}>{tr('安装运行桌面小程序与 Cordis 创造模式扩展')}</div>
          </div>
        </div>
        <div style={styles.featureItem}>
          <Sparkle size={16} style={styles.featureIcon} aria-hidden />
          <div>
            <div style={styles.featureTitle}>{tr('安装后自动预热')}</div>
            <div style={styles.featureDesc}>{tr('仅首次按需下载，装好后每次启动自动后台预热')}</div>
          </div>
        </div>
      </div>}

      {isProvisioning && <div style={styles.progressWrap} data-arkme-dsh-engine-progress="true">
        <div style={styles.progressMeta}>
          <span>{phaseLabel}</span>
          <span>
            {isDownloading ? `${installPercent}%` : tr('即将完成')}
            {downloadSizeLabel ? ` · ${downloadSizeLabel}` : ''}
          </span>
        </div>
        <div style={styles.progressTrack} role="progressbar" aria-valuemin={0} aria-valuemax={100} aria-valuenow={installPercent}>
          <div style={{ ...styles.progressFill, width: `${Math.max(isDownloading ? 4 : 92, installPercent)}%` }} />
        </div>
        <div style={styles.stageRow}>
          <span style={{ color: stageColor(isDownloading ? 'active' : 'done'), fontWeight: isDownloading ? 600 : 500 }}>
            {tr('1. 下载运行时')}
          </span>
          <span style={{ color: arkmeTheme.tertiary }} aria-hidden>→</span>
          <span style={{
            color: stageColor(isDownloading ? 'pending' : engine.installPhase === 'verify' ? 'active' : 'done'),
            fontWeight: isInstalling && engine.installPhase === 'verify' ? 600 : 500,
          }}>
            {tr('2. 完整性校验')}
          </span>
          <span style={{ color: arkmeTheme.tertiary }} aria-hidden>→</span>
          <span style={{
            color: stageColor(isInstalling && engine.installPhase !== 'verify' ? 'active' : 'pending'),
            fontWeight: isInstalling && engine.installPhase !== 'verify' ? 600 : 500,
          }}>
            {tr('3. 安装并启动')}
          </span>
        </div>
      </div>}

      {isFailed && engine.error && <div style={styles.errorBox} data-arkme-dsh-engine-error="true">
        {engine.error}
      </div>}

      {!isWebMode && quarantinedPackages.length > 0 && <div style={styles.reassurance} data-arkme-dsh-quarantined="true">
        {tr('已安全隔离异常扩展：{v0}', { v0: quarantinedPackages.join('、') })}
      </div>}

      <div style={styles.reassurance}>
        {isWebMode
          ? tr('同源一套界面：桌面端秒开即我主壳，且仅在需要本地开发与创造模式时激活 DSH。')
          : isProvisioning
          ? tr('可随时切回云端 Arko 或聊天，下载与安装会在后台继续，完成后自动就绪。')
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
        {isNotInstalled && <button
          type="button"
          data-arkme-dsh-engine-install="true"
          disabled={busy}
          style={{ ...styles.primaryBtn, opacity: busy ? 0.6 : 1 }}
          onClick={() => { void runAction(onInstallAndStart) }}
        >
          <DownloadSimple size={15} weight="bold" aria-hidden />
          <span>{tr('下载并启动 Harness 引擎')}</span>
        </button>}
        {isDownloading && <button
          type="button"
          data-arkme-dsh-engine-cancel-install="true"
          style={styles.secondaryBtn}
          onClick={() => { void onCancelInstall() }}
        >
          <X size={14} aria-hidden />
          <span>{tr('取消下载')}</span>
        </button>}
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
        {isInstallFailure && <button
          type="button"
          data-arkme-dsh-engine-install="true"
          disabled={busy}
          style={{ ...styles.primaryBtn, opacity: busy ? 0.6 : 1 }}
          onClick={() => { void runAction(onInstallAndStart) }}
        >
          <ArrowClockwise size={14} weight="bold" aria-hidden />
          <span>{tr('重新下载并启动')}</span>
        </button>}
        {isFailed && !isInstallFailure && <>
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
          {returnLabel}
        </button>
      </div>
    </section>
  </div>
}
