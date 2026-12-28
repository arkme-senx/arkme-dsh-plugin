// PARITY_SPEC: docs/feature-parity/miniapp-desktop-window.md
import { useEffect, useRef, type CSSProperties } from 'react'
import { arkmeTheme } from './arkme-theme.js'
import { tr } from './locale.js'
import type { MiniAppPlayerShellGeometry } from './miniapp-player-layout.js'
import {
  clampMiniAppHeaderHeightPx,
  WINDOW_NATIVE_HEADER_HEIGHT_PX,
  WINDOW_UNIFIED_HEADER_HEIGHT_PX,
  type MiniAppWindowResolvedChrome,
} from './miniapp-window.js'

const WINDOW_CHROME_STYLE_ID = 'arkme-miniapp-window-chrome-style'
const NARROW_WINDOW_BREAKPOINT_PX = 520
const DEFAULT_MAC_TRAFFIC_LIGHT_INSET_PX = 76

const WINDOW_CHROME_CSS = `
.arkme-miniapp-win-header {
  box-sizing: border-box;
  user-select: none;
  -webkit-user-select: none;
}
.arkme-miniapp-win-header[data-drag-active="true"] {
  -webkit-app-region: drag;
}
.arkme-miniapp-win-header[data-drag-active="false"] {
  -webkit-app-region: no-drag;
}
.arkme-miniapp-win-no-drag,
.arkme-miniapp-win-no-drag * {
  -webkit-app-region: no-drag !important;
}
.arkme-miniapp-win-btn {
  -webkit-app-region: no-drag !important;
  transition: background-color 120ms ease, color 120ms ease, border-color 120ms ease;
}
.arkme-miniapp-win-btn:not(:disabled):hover {
  background: var(--dsw-alias-interactive-bg-hover, rgba(38, 49, 72, 0.07)) !important;
}
.arkme-miniapp-win-btn:not(:disabled):active {
  background: var(--dsw-alias-interactive-bg-active, rgba(38, 49, 72, 0.12)) !important;
}
.arkme-miniapp-win-btn:focus-visible,
.arkme-miniapp-win-menu-item:focus-visible {
  outline: 2px solid var(--dsw-alias-state-business-primary, #3964fe);
  outline-offset: 1px;
}
.arkme-miniapp-win-btn:disabled,
.arkme-miniapp-win-menu-item:disabled {
  opacity: 0.45;
  cursor: not-allowed !important;
}
.arkme-miniapp-win-menu-item {
  -webkit-app-region: no-drag !important;
  transition: background-color 100ms ease, color 100ms ease;
}
.arkme-miniapp-win-menu-item:not(:disabled):hover {
  background: var(--dsw-alias-interactive-bg-hover, rgba(38, 49, 72, 0.06)) !important;
}
`

function ensureWindowChromeStyles(): void {
  if (typeof document === 'undefined') return
  if (document.getElementById(WINDOW_CHROME_STYLE_ID)) return
  const style = document.createElement('style')
  style.id = WINDOW_CHROME_STYLE_ID
  style.textContent = WINDOW_CHROME_CSS
  document.head.appendChild(style)
}

function isMacLikePlatform(): boolean {
  if (typeof navigator === 'undefined') return true
  return /mac|iphone|ipad|ipod/i.test(navigator.platform || navigator.userAgent || '')
}

function BackIcon() {
  return (
    <svg width="14" height="14" viewBox="0 0 16 16" fill="none" aria-hidden="true">
      <path d="M10 3.5L5.5 8L10 12.5" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" />
    </svg>
  )
}

function DesktopIcon() {
  return (
    <svg width="13" height="13" viewBox="0 0 16 16" fill="none" aria-hidden="true">
      <rect x="1.75" y="2.5" width="12.5" height="8.5" rx="1.5" stroke="currentColor" strokeWidth="1.35" />
      <path d="M5.5 13.5H10.5M8 11V13.5" stroke="currentColor" strokeWidth="1.35" strokeLinecap="round" />
    </svg>
  )
}

function MobileIcon() {
  return (
    <svg width="13" height="13" viewBox="0 0 16 16" fill="none" aria-hidden="true">
      <rect x="4.25" y="1.75" width="7.5" height="12.5" rx="1.75" stroke="currentColor" strokeWidth="1.35" />
      <circle cx="8" cy="11.75" r="0.7" fill="currentColor" />
    </svg>
  )
}

function ReloadIcon() {
  return (
    <svg width="13" height="13" viewBox="0 0 16 16" fill="none" aria-hidden="true">
      <path d="M13.25 8A5.25 5.25 0 1 1 11.7 4.28L13.5 6" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" strokeLinejoin="round" />
      <path d="M13.5 2.75V6H10.25" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" strokeLinejoin="round" />
    </svg>
  )
}

function MoreIcon() {
  return (
    <svg width="14" height="14" viewBox="0 0 16 16" fill="none" aria-hidden="true">
      <circle cx="3.5" cy="8" r="1.25" fill="currentColor" />
      <circle cx="8" cy="8" r="1.25" fill="currentColor" />
      <circle cx="12.5" cy="8" r="1.25" fill="currentColor" />
    </svg>
  )
}

export interface ArkmeMiniAppWindowHeaderProps {
  chrome?: MiniAppWindowResolvedChrome | undefined
  isFullScreen?: boolean | undefined
  containerWidthPx: number
  title: string
  scopeBadgeLabel: string
  teamLabel?: string | undefined
  teamScene?: string | undefined
  teamAccentColor?: string | undefined
  version: string
  sourceKind: 'local' | 'cloud'
  geometry: MiniAppPlayerShellGeometry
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
  menuOpen: boolean
  onMenuOpenChange: (open: boolean) => void
  onBack: () => void
  onSelectSizeMode: (mode: 'compact' | 'wide' | 'maximized', persist?: boolean) => void
  onReload: () => void
  onPullRefresh: () => void
  onToggleSettings: () => void
  onToggleDevPreview: () => void
  onCopyShareUrl: () => void
  onClearCache?: (() => void) | undefined
}

export function ArkmeMiniAppWindowHeader({
  chrome,
  isFullScreen,
  containerWidthPx,
  title,
  scopeBadgeLabel,
  teamLabel,
  teamScene,
  teamAccentColor,
  version,
  sourceKind,
  geometry,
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
  menuOpen,
  onMenuOpenChange,
  onBack,
  onSelectSizeMode,
  onReload,
  onPullRefresh,
  onToggleSettings,
  onToggleDevPreview,
  onCopyShareUrl,
  onClearCache,
}: ArkmeMiniAppWindowHeaderProps) {
  const triggerRef = useRef<HTMLButtonElement | null>(null)
  const menuRef = useRef<HTMLDivElement | null>(null)
  const wasMenuOpenRef = useRef(false)
  const closedByBlurOrOutsideRef = useRef(false)

  useEffect(() => {
    ensureWindowChromeStyles()
  }, [])

  // Restore focus to trigger button only when menu closes via keyboard/selection (never steal focus from iframe/outside clicks).
  useEffect(() => {
    if (wasMenuOpenRef.current && !menuOpen) {
      if (!closedByBlurOrOutsideRef.current && (typeof document === 'undefined' || document.hasFocus?.() !== false)) {
        triggerRef.current?.focus()
      }
      closedByBlurOrOutsideRef.current = false
    }
    wasMenuOpenRef.current = menuOpen
  }, [menuOpen])

  // Close overflow menu when clicking outside OR when focus moves into the cross-origin sandboxed iframe / another window.
  useEffect(() => {
    if (!menuOpen || typeof document === 'undefined') return
    const onPointerDown = (event: MouseEvent) => {
      const target = event.target as Node | null
      if (!target) return
      if (menuRef.current?.contains(target) || triggerRef.current?.contains(target)) return
      closedByBlurOrOutsideRef.current = true
      onMenuOpenChange(false)
    }
    const onWindowBlur = () => {
      closedByBlurOrOutsideRef.current = true
      onMenuOpenChange(false)
    }
    document.addEventListener('mousedown', onPointerDown)
    window.addEventListener('blur', onWindowBlur)
    return () => {
      document.removeEventListener('mousedown', onPointerDown)
      window.removeEventListener('blur', onWindowBlur)
    }
  }, [menuOpen, onMenuOpenChange])

  const mode = chrome?.mode ?? 'native'
  const isUnified = mode === 'unified-mac' || mode === 'unified-win'
  const headerHeightPx = clampMiniAppHeaderHeightPx(
    chrome?.heightPx,
    isUnified ? WINDOW_UNIFIED_HEADER_HEIGHT_PX : WINDOW_NATIVE_HEADER_HEIGHT_PX,
  )
  const effectiveFullScreen = isFullScreen ?? chrome?.isFullScreen ?? false
  const isNarrow = containerWidthPx > 0
    ? containerWidthPx < NARROW_WINDOW_BREAKPOINT_PX
    : geometry.resolvedMode === 'compact'
  const dragActive = isUnified && !menuOpen && !settingsOpen && !hasPendingConfirm && !nativeModalBusy
  const sourceLabel = sourceKind === 'local' ? tr('本地开发预览') : tr('独立源云端体验')
  const fullMetaTooltip = `${title} · ${scopeBadgeLabel} · v${version} · ${sourceLabel}`
  const isLegacyCompactPrompt = !geometry.isDeclaredResponsive && !devPreviewOpen && !geometry.isTryingWideOnCompact
  const reloadDisabled = nativeModalBusy || hasPendingConfirm
  const sizeControlDisabled = nativeModalBusy || hasPendingConfirm
  const macShortcut = mode === 'unified-mac' || (mode !== 'unified-win' && isMacLikePlatform())
  const reloadHint = macShortcut ? '⌘R' : 'Ctrl+R'
  const settingsHint = macShortcut ? '⌘,' : 'Ctrl+,'
  const devPreviewHint = macShortcut ? '⌥⌘I' : 'Ctrl+Shift+I'
  const toggleSizeHint = macShortcut ? '⌘⇧M' : 'Ctrl+Shift+M'

  const paddingLeft = mode === 'unified-mac'
    ? (effectiveFullScreen ? 10 : Math.max(68, chrome?.trafficLightInsetPx ?? DEFAULT_MAC_TRAFFIC_LIGHT_INSET_PX))
    : 10
  const paddingRight: CSSProperties['paddingRight'] = mode === 'unified-win'
    ? 'calc(100vw - env(titlebar-area-width, calc(100vw - 138px)) - env(titlebar-area-x, 0px) + 8px)'
    : 8

  const headerStyle: CSSProperties = {
    position: 'relative',
    flex: 'none',
    height: headerHeightPx,
    minHeight: headerHeightPx,
    maxHeight: headerHeightPx,
    display: 'flex',
    alignItems: 'center',
    flexWrap: 'nowrap',
    gap: 6,
    paddingTop: 0,
    paddingBottom: 0,
    paddingLeft,
    paddingRight,
    borderBottom: `1px solid ${arkmeTheme.borderSoft}`,
    background: arkmeTheme.layer1,
    color: arkmeTheme.text,
    zIndex: 30,
  }

  const iconBtnStyle: CSSProperties = {
    flex: 'none',
    width: 26,
    height: 24,
    padding: 0,
    display: 'inline-flex',
    alignItems: 'center',
    justifyContent: 'center',
    borderRadius: 6,
    border: '1px solid transparent',
    background: 'transparent',
    color: arkmeTheme.secondary,
    font: 'inherit',
    cursor: 'pointer',
  }

  const menuItemStyle: CSSProperties = {
    width: '100%',
    minHeight: 30,
    padding: '5px 10px',
    display: 'flex',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 10,
    border: 0,
    borderRadius: 7,
    background: 'transparent',
    color: arkmeTheme.text,
    font: 'inherit',
    fontSize: 12,
    textAlign: 'left',
    cursor: 'pointer',
  }

  const renderDevPreviewMenuItem = () => (
    <button
      key="dev-preview"
      type="button"
      role="menuitemcheckbox"
      aria-checked={devPreviewOpen}
      data-miniapp-dev-preview-toggle="true"
      className="arkme-miniapp-win-menu-item"
      disabled={nativeModalBusy}
      style={menuItemStyle}
      onClick={() => {
        onToggleDevPreview()
        onMenuOpenChange(false)
      }}
    >
      <span style={{ display: 'inline-flex', alignItems: 'center', gap: 6 }}>
        <span>{tr('开发预览与体验体检')}</span>
        <span
          style={{
            fontSize: 10,
            padding: '1px 5px',
            borderRadius: 999,
            background: devPreviewOpen ? arkmeTheme.accentSoft : arkmeTheme.layer2,
            color: devPreviewOpen ? arkmeTheme.accent : arkmeTheme.caption,
            fontWeight: 600,
          }}
        >
          {devPreviewOpen ? tr('已开启') : tr('已关闭')}
        </span>
      </span>
      <span style={{ fontSize: 10.5, color: arkmeTheme.caption }}>{devPreviewHint}</span>
    </button>
  )

  return (
    <header
      className="arkme-miniapp-win-header"
      data-miniapp-window-header="true"
      data-miniapp-chrome-mode={mode}
      data-miniapp-header-density={isNarrow ? 'narrow' : 'wide'}
      data-drag-active={dragActive ? 'true' : 'false'}
      {...(dragActive ? { 'data-arkme-window-drag-region': 'miniapp' } : {})}
      style={headerStyle}
    >
      {/* Left zone: explicit settings return OR compact nav.back + single-line title + DEV pill */}
      {settingsOpen ? (
        <div
          className="arkme-miniapp-win-no-drag"
          style={{
            flex: '0 1 auto',
            minWidth: 0,
            display: 'flex',
            alignItems: 'center',
            gap: 6,
          }}
        >
          <button
            type="button"
            className="arkme-miniapp-win-btn"
            data-miniapp-settings-toggle="true"
            disabled={nativeModalBusy}
            onClick={onToggleSettings}
            style={{
              height: 24,
              padding: '0 8px 0 4px',
              display: 'inline-flex',
              alignItems: 'center',
              gap: 2,
              borderRadius: 6,
              border: `1px solid ${arkmeTheme.borderSoft}`,
              background: arkmeTheme.base,
              color: arkmeTheme.text,
              font: 'inherit',
              fontSize: 11.5,
              fontWeight: 550,
              cursor: 'pointer',
              flex: 'none',
            }}
            title={tr('返回小程序内容')}
          >
            <BackIcon />
            <span>{tr('返回小程序')}</span>
          </button>
          <span
            style={{
              fontSize: 12,
              fontWeight: 600,
              color: arkmeTheme.secondary,
              overflow: 'hidden',
              textOverflow: 'ellipsis',
              whiteSpace: 'nowrap',
            }}
          >
            {tr('权限与通知设置')}
          </span>
        </div>
      ) : (
        <div
          style={{
            flex: '0 1 auto',
            minWidth: 0,
            display: 'flex',
            alignItems: 'center',
            gap: 5,
          }}
        >
          {backVisible && !needsConsent && (
            <button
              type="button"
              className="arkme-miniapp-win-btn"
              data-miniapp-nav-back="true"
              aria-label={tr('返回')}
              title={tr('返回上一页')}
              disabled={nativeModalBusy}
              onClick={onBack}
              style={{
                ...iconBtnStyle,
                color: arkmeTheme.text,
              }}
            >
              <BackIcon />
            </button>
          )}
          <h3
            data-miniapp-window-title="true"
            title={fullMetaTooltip}
            style={{
              margin: 0,
              minWidth: 36,
              fontSize: 12.5,
              lineHeight: '18px',
              fontWeight: 600,
              color: arkmeTheme.text,
              overflow: 'hidden',
              textOverflow: 'ellipsis',
              whiteSpace: 'nowrap',
            }}
          >
            {title}
          </h3>
          {teamLabel && (
            <span
              data-miniapp-team-badge="true"
              data-miniapp-team-scene={teamScene || undefined}
              title={teamLabel}
              style={{
                flex: 'none',
                display: 'inline-flex',
                alignItems: 'center',
                gap: 4,
                maxWidth: 112,
                height: 18,
                padding: '0 6px',
                borderRadius: 999,
                background: arkmeTheme.layer2,
                border: `1px solid ${teamAccentColor ?? arkmeTheme.borderSoft}`,
                color: arkmeTheme.text,
                fontSize: 10.5,
                fontWeight: 600,
                overflow: 'hidden',
                textOverflow: 'ellipsis',
                whiteSpace: 'nowrap',
              }}
            >
              <span
                aria-hidden="true"
                style={{
                  width: 6,
                  height: 6,
                  borderRadius: '50%',
                  flex: 'none',
                  background: teamAccentColor ?? '#2563EB',
                }}
              />
              <span style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{teamLabel}</span>
            </span>
          )}
          {sourceKind === 'local' && (
            <span
              data-miniapp-dev-badge="true"
              title={tr('本地开发预览')}
              style={{
                flex: 'none',
                display: 'inline-flex',
                alignItems: 'center',
                height: 16,
                padding: '0 5px',
                borderRadius: 4,
                background: arkmeTheme.accentSoft,
                color: arkmeTheme.accent,
                fontSize: 9.5,
                lineHeight: '16px',
                fontWeight: 700,
                letterSpacing: '0.02em',
              }}
            >
              DEV
            </span>
          )}
        </div>
      )}

      {/* Guaranteed continuous drag handle spacer so even long titles in 360px windows remain draggable */}
      <div
        aria-hidden="true"
        data-miniapp-drag-spacer="true"
        style={{
          flex: isUnified ? '1 0 48px' : '1 1 8px',
          minWidth: isUnified ? 32 : 8,
          height: '100%',
        }}
      />

      {/* Right zone: high-frequency size toggle + optional reload + overflow menu */}
      <div
        className="arkme-miniapp-win-no-drag"
        style={{
          flex: 'none',
          display: 'flex',
          alignItems: 'center',
          gap: 4,
        }}
      >
        {!needsConsent && !settingsOpen && (
          <div
            data-miniapp-size-controls="true"
            style={{
              display: 'inline-flex',
              alignItems: 'center',
              gap: 1,
              padding: 1,
              borderRadius: 7,
              border: `1px solid ${arkmeTheme.borderSoft}`,
              background: arkmeTheme.base,
              flex: 'none',
            }}
          >
            {isLegacyCompactPrompt ? (
              <button
                type="button"
                className="arkme-miniapp-win-btn"
                data-miniapp-size-btn="wide"
                disabled={sizeControlDisabled}
                onClick={() => onSelectSizeMode('wide')}
                style={{
                  height: 22,
                  padding: isNarrow ? '0 6px' : '0 7px',
                  display: 'inline-flex',
                  alignItems: 'center',
                  gap: 4,
                  borderRadius: 5,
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
                <DesktopIcon />
                <span>{isNarrow ? tr('宽屏') : tr('尝试宽屏')}</span>
              </button>
            ) : isNarrow ? (
              <button
                type="button"
                className="arkme-miniapp-win-btn"
                data-miniapp-size-btn={geometry.hostSizeMode === 'compact' ? 'wide' : 'compact'}
                disabled={sizeControlDisabled}
                onClick={() => onSelectSizeMode(geometry.hostSizeMode === 'compact' ? 'wide' : 'compact', true)}
                aria-label={geometry.hostSizeMode === 'compact' ? tr('切换为桌面宽屏视图') : tr('切换为手机紧凑视图')}
                title={geometry.hostSizeMode === 'compact' ? `${tr('切换为桌面宽屏视图')} (${toggleSizeHint})` : `${tr('切换为手机紧凑视图')} (${toggleSizeHint})`}
                style={{
                  width: 26,
                  height: 22,
                  padding: 0,
                  display: 'inline-flex',
                  alignItems: 'center',
                  justifyContent: 'center',
                  borderRadius: 5,
                  border: 0,
                  background: 'transparent',
                  color: arkmeTheme.text,
                  cursor: 'pointer',
                }}
              >
                {geometry.hostSizeMode === 'compact' ? <DesktopIcon /> : <MobileIcon />}
              </button>
            ) : (
              ([
                { key: 'wide', label: tr('桌面'), title: tr('桌面宽屏视图'), icon: <DesktopIcon /> },
                { key: 'compact', label: tr('手机'), title: tr('手机紧凑视图'), icon: <MobileIcon /> },
              ] as const).map((opt) => {
                const active = geometry.hostSizeMode === opt.key
                return (
                  <button
                    key={opt.key}
                    type="button"
                    className="arkme-miniapp-win-btn"
                    data-miniapp-size-btn={opt.key}
                    aria-pressed={active}
                    disabled={sizeControlDisabled}
                    title={opt.title}
                    onClick={() => onSelectSizeMode(opt.key, true)}
                    style={{
                      height: 22,
                      padding: '0 7px',
                      display: 'inline-flex',
                      alignItems: 'center',
                      gap: 4,
                      borderRadius: 5,
                      border: 0,
                      background: active ? arkmeTheme.accentSoft : 'transparent',
                      color: active ? arkmeTheme.accent : arkmeTheme.secondary,
                      font: 'inherit',
                      fontSize: 11,
                      fontWeight: active ? 600 : 500,
                      cursor: 'pointer',
                    }}
                  >
                    {opt.icon}
                    <span>{opt.label}</span>
                  </button>
                )
              })
            )}
          </div>
        )}

        {!needsConsent && !settingsOpen && !isNarrow && (
          <button
            type="button"
            className="arkme-miniapp-win-btn"
            data-miniapp-refresh-btn="true"
            disabled={reloadDisabled}
            aria-label={tr('重新加载小程序')}
            title={`${tr('重新加载小程序')} (${reloadHint})`}
            onClick={onReload}
            style={iconBtnStyle}
          >
            <ReloadIcon />
          </button>
        )}

        <button
          ref={triggerRef}
          type="button"
          className="arkme-miniapp-win-btn"
          data-miniapp-more-menu-trigger="true"
          aria-haspopup="menu"
          aria-expanded={menuOpen}
          aria-label={tr('更多操作')}
          title={tr('更多操作与小程序信息')}
          onClick={() => onMenuOpenChange(!menuOpen)}
          style={{
            ...iconBtnStyle,
            ...(menuOpen ? { background: arkmeTheme.accentSoft, color: arkmeTheme.accent } : {}),
          }}
        >
          <MoreIcon />
        </button>
      </div>

      {/* Anchored overflow popover menu containing full metadata + all actions with zero loss */}
      {menuOpen && (
        <div
          ref={menuRef}
          role="menu"
          aria-label={tr('小程序菜单')}
          data-miniapp-more-menu="true"
          className="arkme-miniapp-win-no-drag"
          style={{
            position: 'absolute',
            top: 'calc(100% + 4px)',
            right: 8,
            zIndex: 60,
            width: 248,
            maxWidth: 'calc(100vw - 16px)',
            maxHeight: 'calc(100vh - 56px)',
            overflowY: 'auto',
            padding: 6,
            borderRadius: 12,
            border: `1px solid ${arkmeTheme.border}`,
            background: arkmeTheme.menu,
            color: arkmeTheme.text,
            boxShadow: arkmeTheme.shadow,
            display: 'flex',
            flexDirection: 'column',
            gap: 2,
          }}
        >
          {/* Complete miniapp identity card (title + scope badge + version + source) */}
          <div
            data-miniapp-menu-info="true"
            style={{
              padding: '6px 10px 8px',
              borderBottom: `1px solid ${arkmeTheme.borderSoft}`,
              marginBottom: 4,
              display: 'flex',
              flexDirection: 'column',
              gap: 4,
            }}
          >
            <div
              style={{
                fontSize: 12.5,
                lineHeight: '17px',
                fontWeight: 650,
                color: arkmeTheme.text,
                wordBreak: 'break-word',
              }}
            >
              {title}
            </div>
            <div style={{ display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap' }}>
              <span
                style={{
                  display: 'inline-flex',
                  alignItems: 'center',
                  padding: '1px 6px',
                  borderRadius: 999,
                  background: arkmeTheme.accentSoft,
                  color: arkmeTheme.accent,
                  fontSize: 10,
                  lineHeight: '15px',
                  fontWeight: 600,
                }}
              >
                {scopeBadgeLabel}
              </span>
              <span style={{ fontSize: 11, color: arkmeTheme.caption }}>
                v{version} · {sourceLabel}
              </span>
            </div>
          </div>

          {/* View mode switcher inside menu (includes Maximize) */}
          {!needsConsent && (
            <div
              style={{
                padding: '4px 6px 6px',
                borderBottom: `1px solid ${arkmeTheme.borderSoft}`,
                marginBottom: 4,
              }}
            >
              <div style={{ fontSize: 10.5, color: arkmeTheme.caption, padding: '0 4px 5px', fontWeight: 550 }}>
                {tr('窗口视图')}
              </div>
              {isLegacyCompactPrompt ? (
                <button
                  type="button"
                  role="menuitem"
                  className="arkme-miniapp-win-menu-item"
                  data-miniapp-menu-size-btn="wide"
                  disabled={sizeControlDisabled}
                  style={menuItemStyle}
                  onClick={() => {
                    onSelectSizeMode('wide')
                    onMenuOpenChange(false)
                  }}
                >
                  <span>{tr('尝试宽屏视图')}</span>
                  <span style={{ fontSize: 10.5, color: arkmeTheme.caption }}>{toggleSizeHint}</span>
                </button>
              ) : (
                <div
                  style={{
                    display: 'grid',
                    gridTemplateColumns: 'repeat(3, minmax(0, 1fr))',
                    gap: 3,
                    padding: 2,
                    borderRadius: 8,
                    background: arkmeTheme.layer2,
                  }}
                >
                  {([
                    { key: 'wide', label: tr('桌面') },
                    { key: 'compact', label: tr('手机') },
                    { key: 'maximized', label: tr('最大化') },
                  ] as const).map((opt) => {
                    const active = geometry.hostSizeMode === opt.key
                    return (
                      <button
                        key={opt.key}
                        type="button"
                        role="menuitemradio"
                        aria-checked={active}
                        data-miniapp-menu-size-btn={opt.key}
                        className="arkme-miniapp-win-btn"
                        disabled={sizeControlDisabled}
                        onClick={() => {
                          onSelectSizeMode(opt.key, true)
                          onMenuOpenChange(false)
                        }}
                        style={{
                          height: 26,
                          padding: '0 6px',
                          borderRadius: 6,
                          border: 0,
                          background: active ? arkmeTheme.base : 'transparent',
                          color: active ? arkmeTheme.accent : arkmeTheme.secondary,
                          boxShadow: active ? '0 1px 2px rgba(15, 23, 42, 0.08)' : 'none',
                          font: 'inherit',
                          fontSize: 11.5,
                          fontWeight: active ? 600 : 500,
                          cursor: 'pointer',
                        }}
                      >
                        {opt.label}
                      </button>
                    )
                  })}
                </div>
              )}
            </div>
          )}

          {/* Local dev preview puts Dev Preview toggle prominently near top */}
          {!needsConsent && sourceKind === 'local' && renderDevPreviewMenuItem()}

          {!needsConsent && (
            <button
              type="button"
              role="menuitem"
              className="arkme-miniapp-win-menu-item"
              data-miniapp-menu-reload="true"
              disabled={reloadDisabled}
              style={menuItemStyle}
              onClick={() => {
                onReload()
                onMenuOpenChange(false)
              }}
            >
              <span>{tr('重新加载页面')}</span>
              <span style={{ fontSize: 10.5, color: arkmeTheme.caption }}>{reloadHint}</span>
            </button>
          )}

          {!needsConsent && pullToRefreshAvailable && (
            <button
              type="button"
              role="menuitem"
              className="arkme-miniapp-win-menu-item"
              data-miniapp-menu-pull-refresh="true"
              disabled={nativeModalBusy || pullRefreshing || !iframeReady}
              style={menuItemStyle}
              onClick={() => {
                onPullRefresh()
                onMenuOpenChange(false)
              }}
            >
              <span>{pullRefreshing ? tr('下拉刷新中…') : tr('模拟下拉刷新')}</span>
            </button>
          )}

          {!needsConsent && (
            <button
              type="button"
              role="menuitem"
              className="arkme-miniapp-win-menu-item"
              data-miniapp-settings-toggle="true"
              disabled={nativeModalBusy}
              style={{
                ...menuItemStyle,
                ...(settingsOpen ? { color: arkmeTheme.accent, fontWeight: 600 } : {}),
              }}
              onClick={() => {
                onToggleSettings()
                onMenuOpenChange(false)
              }}
            >
              <span>{settingsOpen ? tr('返回小程序') : tr('权限与通知设置')}</span>
              <span style={{ fontSize: 10.5, color: arkmeTheme.caption }}>{settingsHint}</span>
            </button>
          )}

          {!needsConsent && onClearCache && (
            <button
              type="button"
              role="menuitem"
              className="arkme-miniapp-win-menu-item"
              data-miniapp-menu-clear-cache="true"
              disabled={nativeModalBusy}
              style={menuItemStyle}
              onClick={() => {
                onClearCache()
                onMenuOpenChange(false)
              }}
            >
              <span>{tr('清理临时缓存')}</span>
            </button>
          )}

          {shareUrl && (
            <button
              type="button"
              role="menuitem"
              className="arkme-miniapp-win-menu-item"
              data-miniapp-menu-copy-link="true"
              style={menuItemStyle}
              onClick={() => {
                onCopyShareUrl()
                onMenuOpenChange(false)
              }}
            >
              <span>{copiedNotice ? tr('已复制链接') : tr('复制分享链接')}</span>
            </button>
          )}

          {/* Cloud published miniapps tuck Dev Preview into the bottom developer section */}
          {!needsConsent && sourceKind !== 'local' && (
            <div style={{ borderTop: `1px solid ${arkmeTheme.borderSoft}`, marginTop: 4, paddingTop: 4 }}>
              {renderDevPreviewMenuItem()}
            </div>
          )}
        </div>
      )}
    </header>
  )
}
