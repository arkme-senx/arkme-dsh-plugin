import { ArkmeCloseButton } from '../ArkmeCloseButton.js'
import { arkmeTheme } from '../arkme-theme.js'
import { tr } from '../locale.js'
import type {
  MiniAppPlayerShellGeometry,
  MiniAppPlayerSizeMode,
  PlayerViewportPreset,
} from '../miniapp-player-layout.js'
import type { DesktopMiniAppSessionSummary } from '../../miniapps/desktop-runtime.js'
import { miniAppPlayerStyles } from './miniapp-player-helpers.js'

export interface ArkmeMiniAppInlineHeaderProps {
  title: string
  scopeBadgeLabel: string
  teamLabel?: string | undefined
  teamScene?: string | undefined
  teamAccentColor?: string | undefined
  version: string
  sourceKind: DesktopMiniAppSessionSummary['sourceKind']
  geometry: MiniAppPlayerShellGeometry
  isSidebar: boolean
  needsConsent: boolean
  backVisible: boolean
  nativeModalBusy: boolean
  hasPendingConfirm: boolean
  settingsOpen: boolean
  devPreviewOpen: boolean
  pullToRefreshAvailable: boolean
  pullRefreshing: boolean
  iframeReady: boolean
  shareUrl?: string | undefined
  copiedNotice: boolean
  onBack: () => void
  onSelectSizeMode: (mode: MiniAppPlayerSizeMode, persist?: boolean) => void
  onToggleDevPreview: () => void
  onToggleSettings: () => void
  onPullRefresh: () => void
  onPopOutToWindow?: (() => void) | undefined
  onReload: () => void
  onCopyShareUrl: () => void
  onClose: () => void
}

export function ArkmeMiniAppInlineHeader({
  title,
  scopeBadgeLabel,
  teamLabel,
  teamScene,
  teamAccentColor,
  version,
  sourceKind,
  geometry,
  isSidebar,
  needsConsent,
  backVisible,
  nativeModalBusy,
  hasPendingConfirm,
  settingsOpen,
  devPreviewOpen,
  pullToRefreshAvailable,
  pullRefreshing,
  iframeReady,
  shareUrl,
  copiedNotice,
  onBack,
  onSelectSizeMode,
  onToggleDevPreview,
  onToggleSettings,
  onPullRefresh,
  onPopOutToWindow,
  onReload,
  onCopyShareUrl,
  onClose,
}: ArkmeMiniAppInlineHeaderProps) {
  return (
    <header
      style={{
        ...miniAppPlayerStyles.header,
        ...(geometry.resolvedMode === 'compact'
          ? {
              flexWrap: 'wrap',
              gap: 6,
              height: 'auto',
              minHeight: 52,
              padding: '8px 12px',
            }
          : {}),
      }}
    >
      <div style={{ ...miniAppPlayerStyles.titleGroup, ...(geometry.resolvedMode === 'compact' ? { minWidth: 140 } : {}) }}>
        <div style={miniAppPlayerStyles.titleRow}>
          {backVisible && (
            <button
              type="button"
              aria-label={tr('返回')}
              disabled={nativeModalBusy}
              style={{ ...miniAppPlayerStyles.actionBtn, minWidth: 44, minHeight: 44 }}
              onClick={onBack}
            >
              ‹ {tr('返回')}
            </button>
          )}
          <h3 style={miniAppPlayerStyles.title}>{title}</h3>
          {teamLabel && (
            <span
              data-miniapp-team-badge="true"
              data-miniapp-team-scene={teamScene || undefined}
              style={{
                ...miniAppPlayerStyles.scopePill,
                border: `1px solid ${teamAccentColor ?? arkmeTheme.borderSoft}`,
              }}
            >
              <span
                aria-hidden="true"
                style={{
                  display: 'inline-block',
                  width: 6,
                  height: 6,
                  borderRadius: '50%',
                  background: teamAccentColor ?? arkmeTheme.info,
                  marginRight: 4,
                  verticalAlign: 'middle',
                }}
              />
              {teamLabel}
            </span>
          )}
          <span style={miniAppPlayerStyles.scopePill}>{scopeBadgeLabel}</span>
        </div>
        <div style={miniAppPlayerStyles.subMeta}>
          v{version} · {sourceKind === 'local' ? tr('本地开发预览') : tr('独立源云端体验')}
        </div>
      </div>
      {!needsConsent && !isSidebar && (
        <div
          data-miniapp-size-controls="true"
          style={{
            display: 'inline-flex',
            alignItems: 'center',
            gap: 2,
            padding: 2,
            borderRadius: 8,
            border: `1px solid ${arkmeTheme.borderSoft}`,
            background: arkmeTheme.base,
            flex: 'none',
          }}
        >
          {!geometry.isDeclaredResponsive && !devPreviewOpen && !geometry.isTryingWideOnCompact ? (
            <button
              type="button"
              data-miniapp-size-btn="wide"
              disabled={nativeModalBusy}
              onClick={() => onSelectSizeMode('wide')}
              style={{
                height: 24,
                padding: '0 8px',
                borderRadius: 6,
                border: 0,
                background: 'transparent',
                color: arkmeTheme.text,
                font: 'inherit',
                fontSize: 11,
                fontWeight: 500,
                cursor: 'pointer',
              }}
              title={tr('在宽屏容器中试用此小程序')}
            >
              {tr('尝试宽屏')}
            </button>
          ) : (
            ([
              { key: 'wide', label: tr('桌面'), title: tr('桌面宽屏视图') },
              { key: 'compact', label: tr('手机'), title: tr('手机紧凑视图') },
              { key: 'maximized', label: tr('全屏'), title: tr('全屏视图') },
            ] as const).map((opt) => {
              const active = geometry.hostSizeMode === opt.key
              return (
                <button
                  key={opt.key}
                  type="button"
                  data-miniapp-size-btn={opt.key}
                  aria-pressed={active}
                  disabled={nativeModalBusy}
                  title={opt.title}
                  onClick={() => onSelectSizeMode(opt.key, true)}
                  style={{
                    height: 24,
                    padding: '0 8px',
                    borderRadius: 6,
                    border: 0,
                    background: active ? arkmeTheme.accentSoft : 'transparent',
                    color: active ? arkmeTheme.accent : arkmeTheme.secondary,
                    font: 'inherit',
                    fontSize: 11,
                    fontWeight: active ? 600 : 500,
                    cursor: 'pointer',
                  }}
                >
                  {opt.label}
                </button>
              )
            })
          )}
        </div>
      )}
      {!needsConsent && !isSidebar && (
        <button
          type="button"
          data-miniapp-dev-preview-toggle="true"
          aria-pressed={devPreviewOpen}
          disabled={nativeModalBusy}
          style={{
            ...miniAppPlayerStyles.actionBtn,
            ...(devPreviewOpen ? { borderColor: arkmeTheme.accent, color: arkmeTheme.accent, background: arkmeTheme.accentSoft } : {}),
          }}
          onClick={onToggleDevPreview}
          title={tr('展开或收起 375/390/430 手机模拟、主题切换与体验体检工具')}
        >
          {tr('开发预览')}
        </button>
      )}
      {!needsConsent && (
        <button
          type="button"
          data-miniapp-settings-toggle="true"
          disabled={nativeModalBusy}
          style={{
            ...miniAppPlayerStyles.actionBtn,
            ...(settingsOpen ? { borderColor: arkmeTheme.accent, color: arkmeTheme.accent } : {}),
          }}
          onClick={onToggleSettings}
          title={tr('管理权限与提醒规则')}
        >
          {settingsOpen ? tr('返回') : tr('权限设置')}
        </button>
      )}
      {!needsConsent && pullToRefreshAvailable && (
        <button
          type="button"
          style={miniAppPlayerStyles.actionBtn}
          disabled={nativeModalBusy || pullRefreshing || !iframeReady}
          onClick={onPullRefresh}
        >
          {pullRefreshing ? tr('刷新中…') : tr('模拟下拉刷新')}
        </button>
      )}
      {!needsConsent && isSidebar && onPopOutToWindow && (
        <button
          type="button"
          data-miniapp-sidebar-popout="true"
          style={miniAppPlayerStyles.actionBtn}
          disabled={nativeModalBusy || hasPendingConfirm}
          onClick={onPopOutToWindow}
          title={tr('在独立窗口中打开此小程序')}
        >
          {tr('独立窗口')}
        </button>
      )}
      {!needsConsent && (
        <button
          type="button"
          style={miniAppPlayerStyles.actionBtn}
          disabled={nativeModalBusy || hasPendingConfirm}
          onClick={onReload}
          title={tr('重新加载小程序')}
        >
          {tr('刷新')}
        </button>
      )}
      {shareUrl && (
        <button type="button" style={miniAppPlayerStyles.actionBtn} onClick={onCopyShareUrl}>
          {copiedNotice ? tr('已复制') : tr('复制链接')}
        </button>
      )}
      <ArkmeCloseButton type="button" aria-label={tr('关闭小程序体验')} onClick={onClose} />
    </header>
  )
}

export interface ArkmeMiniAppUnadaptedWideBannerProps {
  strictIsolated: boolean
  onRestoreCompact: () => void
  onUpgradeResponsive: () => void
}

export function ArkmeMiniAppUnadaptedWideBanner({
  strictIsolated,
  onRestoreCompact,
  onUpgradeResponsive,
}: ArkmeMiniAppUnadaptedWideBannerProps) {
  return (
    <div
      data-miniapp-unadapted-wide-banner="true"
      role="status"
      style={{
        flex: 'none',
        display: 'flex',
        alignItems: 'center',
        justifyContent: 'space-between',
        gap: 10,
        flexWrap: 'wrap',
        padding: '6px 14px',
        borderBottom: `1px solid ${arkmeTheme.borderSoft}`,
        background: arkmeTheme.accentSoft,
        color: arkmeTheme.text,
        fontSize: 11.5,
      }}
    >
      <span>{tr('当前版本未声明宽屏适配，大屏下排版可能偏宽。')}</span>
      <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
        <button
          type="button"
          data-miniapp-restore-compact="true"
          style={{ ...miniAppPlayerStyles.actionBtn, height: 22, fontSize: 11, padding: '0 8px', background: arkmeTheme.base }}
          onClick={onRestoreCompact}
        >
          {tr('恢复紧凑视图')}
        </button>
        {!strictIsolated && (
          <button
            type="button"
            data-miniapp-upgrade-responsive="true"
            style={{
              ...miniAppPlayerStyles.actionBtn,
              height: 22,
              fontSize: 11,
              padding: '0 8px',
              borderColor: arkmeTheme.accent,
              color: arkmeTheme.accent,
              background: arkmeTheme.base,
              fontWeight: 600,
            }}
            onClick={onUpgradeResponsive}
          >
            {tr('让 Arko 升级宽屏')}
          </button>
        )}
      </div>
    </div>
  )
}

export interface ArkmeMiniAppDevPreviewToolbarProps {
  geometry: MiniAppPlayerShellGeometry
  viewportPreset: PlayerViewportPreset
  effectiveAuditViewport: { width: number; height: number }
  previewTheme: 'light' | 'dark'
  onSelectViewport: (preset: PlayerViewportPreset) => void
  onSelectTheme: (theme: 'light' | 'dark') => void
}

export function ArkmeMiniAppDevPreviewToolbar({
  geometry,
  viewportPreset,
  effectiveAuditViewport,
  previewTheme,
  onSelectViewport,
  onSelectTheme,
}: ArkmeMiniAppDevPreviewToolbarProps) {
  return (
    <div
      data-miniapp-preview-toolbar="true"
      style={{
        flex: 'none',
        display: 'flex',
        alignItems: 'center',
        justifyContent: 'space-between',
        gap: 6,
        padding: '5px 12px',
        borderBottom: `1px solid ${arkmeTheme.borderSoft}`,
        background: arkmeTheme.base,
        fontSize: 11,
      }}
    >
      <div style={{ display: 'flex', alignItems: 'center', gap: 4, flexWrap: 'wrap' }}>
        {(['375', '390', '430'] as const).map((preset) => {
          const active = geometry.resolvedMode === 'compact' && viewportPreset === preset
          const label = preset === '375' ? '375 SE' : preset === '390' ? '390 标准' : '430 Max'
          return (
            <button
              key={preset}
              type="button"
              data-miniapp-viewport-btn={preset}
              onClick={() => onSelectViewport(preset)}
              style={{
                height: 22,
                padding: '0 7px',
                borderRadius: 6,
                border: `1px solid ${active ? arkmeTheme.accent : arkmeTheme.borderSoft}`,
                background: active ? arkmeTheme.accentSoft : 'transparent',
                color: active ? arkmeTheme.accent : arkmeTheme.secondary,
                font: 'inherit',
                fontSize: 10,
                fontWeight: active ? 600 : 500,
                cursor: 'pointer',
              }}
            >
              {label}
            </button>
          )
        })}
        <span
          data-miniapp-measured-viewport="true"
          style={{ fontSize: 10, color: arkmeTheme.caption, marginLeft: 4 }}
        >
          {effectiveAuditViewport.width}×{effectiveAuditViewport.height}px
        </span>
      </div>
      <div style={{ display: 'flex', alignItems: 'center', gap: 4 }}>
        <button
          type="button"
          data-miniapp-theme-btn="light"
          onClick={() => onSelectTheme('light')}
          style={{
            height: 22,
            padding: '0 7px',
            borderRadius: 6,
            border: `1px solid ${previewTheme === 'light' ? arkmeTheme.accent : arkmeTheme.borderSoft}`,
            background: previewTheme === 'light' ? arkmeTheme.accentSoft : 'transparent',
            color: previewTheme === 'light' ? arkmeTheme.accent : arkmeTheme.secondary,
            font: 'inherit',
            fontSize: 10,
            cursor: 'pointer',
          }}
        >
          ☀ {tr('浅')}
        </button>
        <button
          type="button"
          data-miniapp-theme-btn="dark"
          onClick={() => onSelectTheme('dark')}
          style={{
            height: 22,
            padding: '0 7px',
            borderRadius: 6,
            border: `1px solid ${previewTheme === 'dark' ? arkmeTheme.accent : arkmeTheme.borderSoft}`,
            background: previewTheme === 'dark' ? arkmeTheme.accentSoft : 'transparent',
            color: previewTheme === 'dark' ? arkmeTheme.accent : arkmeTheme.secondary,
            font: 'inherit',
            fontSize: 10,
            cursor: 'pointer',
          }}
        >
          ☾ {tr('深')}
        </button>
      </div>
    </div>
  )
}
