// PARITY_SPEC: docs/feature-parity/desktop-dsh-login-path-and-miniapp-ux.md (跨端对齐必读：扩展时间展示与发布审核异常态直出)
// PARITY_SPEC: docs/feature-parity/miniapp-capability-compat.md (跨端对齐必读：我的扩展能力兼容升级汇总、卡片徽标与一键 Arko 升级)
// PARITY_SPEC: docs/feature-parity/unified-market-desktop.md (跨端对齐必读：桌面端统一市集、4类作品回流与老DSH插件强隔离)
import { useEffect, useRef, useState, type CSSProperties, type ReactNode, type RefObject } from 'react'
import { createPortal } from 'react-dom'
import { ArrowUpRight } from '@phosphor-icons/react/dist/icons/ArrowUpRight'
import { CaretRight } from '@phosphor-icons/react/dist/icons/CaretRight'
import type {
  ArkmeExtensionAuditResult,
  ArkmeExtensionCatalogItem,
  ArkmeExtensionCatalogPage,
  ArkmeExtensionCompleteDeleteResult,
  ArkmeExtensionEnabledResult,
  ArkmeExtensionInstallPreview,
  ArkmeExtensionInstallTaskSnapshot,
  ArkmeExtensionUpdateResolution,
  ArkmeInstalledExtensionView,
  ArkmeMiniAppDetailView,
  MiniAppPlatformCapability,
} from '../extensions/types.js'
import {
  ARKME_EXTENSION_RUNTIME_UNAVAILABLE_MESSAGE,
  mergeFreshCapabilityCompat,
  resolvePendingCapabilityDetails,
} from '../extensions/types.js'
import { effectiveExtensionPublisherRole } from '../extensions/publisher-role.js'
import type { DesktopMiniAppSessionSummary } from '../miniapps/desktop-runtime.js'
import type { ArkmeOpenPrivateChatResult, ArkmeSourceItem } from '../types.js'
import { callArkme } from './api.js'
import { ArkmeUserAvatar } from './ArkmeAvatar.js'
import { ArkmeCloseButton } from './ArkmeCloseButton.js'
import { ArkmeExtensionAvatar } from './ArkmeExtensionAvatar.js'
import { ArkmeExtensionPreviewGallery } from './ArkmeExtensionPreviewGallery.js'
import { ArkmeExtensionReviews } from './ArkmeExtensionReviews.js'
import { ArkmeExtensionSourceLink } from './ArkmeExtensionShare.js'
import { ArkmeMiniAppPlayerModal } from './ArkmeMiniAppPlayerModal.js'
import { arkmeTheme } from './arkme-theme.js'
import { arkmeAuthStore } from './auth-store.js'
import { handleMiniAppInstalledOrGranted, handleMiniAppUninstalled } from './common-groups-miniapp-config.js'
import { arkmeArkoComposerDraftKey, arkmeComposerDraftStore } from './composer-draft-store.js'
import { formatArkmeDateTime } from './display-time-zone.js'
import {
  ARKME_EXTENSION_DETAIL_MODAL_MAX_HEIGHT,
  ARKME_EXTENSION_DETAIL_MODAL_MAX_WIDTH,
  PENDING_EXTENSION_RESTART_KEY,
  buildMiniAppCapabilityUpgradePrompt,
  displayExtensionVersion,
  extensionCatalogAction,
  extensionDetailHasPreviews,
  extensionDirectInstallTarget,
  extensionEnableUnavailable,
  extensionEnabledLabel,
  extensionInstallFailureMessage,
  extensionInstallOwnerId,
  extensionNativeInstallWarning,
  extensionRestartPageReady,
  extensionScopeLabel,
  installedExtensionCatalogItem,
  isMiniAppArtifact,
  normalizedInitialMarketplaceExtensionId,
  type MarketplaceAuthorFilter,
  sameExtensionInstallTaskSnapshot,
} from './extension-market-model.js'
import type { ArkmeExtensionShareAction } from './extension-share-deeplink.js'
import { arkmeIntlLocale, tr, useArkmeLocale } from './locale.js'
import { openMiniAppInWindowOrFallback } from './miniapp-window.js'
import { resolveExtensionPublishHealth, type ExtensionPublishTone } from './my-extension-model.js'
import { arkmeUi, type ArkmeWorldTarget } from './ui-controller.js'

export const ARKME_EXTENSION_PRIMARY_ACTION_BG = arkmeTheme.primaryAction
export const ARKME_EXTENSION_PRIMARY_ACTION_FG = arkmeTheme.onPrimaryAction
export const ARKME_EXTENSION_RESTART_SURFACE = arkmeTheme.menu

const colors = {
  text: arkmeTheme.text,
  secondary: arkmeTheme.secondary,
  caption: arkmeTheme.caption,
  border: arkmeTheme.borderSoft,
  accent: arkmeTheme.accent,
  accentSoft: arkmeTheme.accentSoft,
  surface: arkmeTheme.layer2,
  subtle: arkmeTheme.subtle,
  warning: arkmeTheme.warning,
  danger: arkmeTheme.danger,
}

export const extensionDetailStyles: Record<string, CSSProperties> = {
  detailModalBackdrop: {
    position: 'fixed', zIndex: 100, inset: 0, display: 'grid', placeItems: 'center', padding: 16,
    boxSizing: 'border-box', background: 'var(--dsw-alias-bg-mask-1, rgba(17, 24, 39, .42))',
    backdropFilter: 'blur(2px)', WebkitBackdropFilter: 'blur(2px)',
  },
  detailModal: {
    width: `min(${ARKME_EXTENSION_DETAIL_MODAL_MAX_WIDTH}px, calc(100vw - 32px))`,
    height: `min(${ARKME_EXTENSION_DETAIL_MODAL_MAX_HEIGHT}px, calc(100vh - 32px))`,
    minWidth: 0, minHeight: 0, display: 'flex', flexDirection: 'column', overflow: 'hidden',
    boxSizing: 'border-box', border: `1px solid ${colors.border}`, borderRadius: 20,
    background: colors.surface, color: colors.text,
    boxShadow: '0 30px 90px rgba(20,24,31,.28), 0 8px 24px rgba(20,24,31,.12)',
  },
  detailModalHeader: {
    minHeight: 56, flex: 'none', display: 'flex', alignItems: 'center', gap: 10,
    padding: '0 14px 0 20px', boxSizing: 'border-box', borderBottom: `1px solid ${colors.border}`,
  },
  detailModalTitle: {
    minWidth: 0, flex: 1, margin: 0, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap',
    color: colors.text, fontSize: 16, lineHeight: '24px', fontWeight: 650,
  },
  detailModalHeaderAction: {
    position: 'relative', width: 34, height: 34, flex: 'none', display: 'grid', placeItems: 'center',
    padding: 0, border: 0, borderRadius: 9, background: 'transparent', color: colors.text, cursor: 'pointer',
  },
  detailCopyNotice: {
    position: 'absolute', zIndex: 2, top: 43, right: 0, width: 'max-content', maxWidth: 220,
    padding: '7px 10px', borderRadius: 8, background: colors.text,
    color: colors.surface, fontSize: 11, lineHeight: '16px', boxShadow: '0 8px 22px rgba(20,24,31,.18)',
  },
  detailModalBody: {
    minHeight: 0, flex: 1, overflowY: 'auto',
    padding: '22px clamp(18px, 3vw, 26px) 30px', boxSizing: 'border-box',
  },
  detailModalState: {
    minHeight: 260, display: 'grid', placeItems: 'center', padding: 30, boxSizing: 'border-box',
    color: colors.secondary, fontSize: 12, textAlign: 'center',
  },
  detailModalErrorActions: { display: 'flex', justifyContent: 'center', gap: 8, marginTop: 14 },
  communityIdentityRow: {
    minWidth: 0, display: 'flex', alignItems: 'center', gap: 5, marginTop: 6,
    color: colors.secondary, fontSize: 10, lineHeight: '16px',
  },
  communityIdentityName: { minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' },
  communityIdentityAvatar: {
    width: 18, height: 18, flex: 'none', display: 'grid', placeItems: 'center', overflow: 'hidden',
    borderRadius: '50%', background: colors.subtle, color: colors.secondary,
  },
  authorButton: {
    display: 'inline-flex', alignItems: 'center', gap: 8, padding: 0, border: 0,
    background: 'transparent', color: colors.text, font: 'inherit', fontSize: 12, cursor: 'pointer',
  },
  authorPopoverRoot: { position: 'relative', width: 'fit-content', maxWidth: '100%' },
  authorCard: {
    position: 'absolute', zIndex: 25, top: 'calc(100% + 10px)', left: 0,
    width: 'min(320px, calc(100vw - 64px))', padding: 16, boxSizing: 'border-box',
    border: `1px solid ${colors.border}`, borderRadius: 16, background: colors.surface,
    boxShadow: '0 18px 48px rgba(20,24,31,.18), 0 4px 14px rgba(20,24,31,.08)',
  },
  authorCardHeader: { position: 'relative', display: 'flex', alignItems: 'center', gap: 12, paddingRight: 30 },
  authorCardName: {
    minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap',
    color: colors.text, fontSize: 16, lineHeight: '22px', fontWeight: 650,
  },
  authorCardProfileIcon: {
    position: 'absolute', top: -3, right: -3, width: 28, height: 28, display: 'grid', placeItems: 'center',
    padding: 0, border: 0, borderRadius: 8, background: 'transparent', color: colors.caption,
    font: 'inherit', cursor: 'pointer',
  },
  authorCardWorldLink: {
    minHeight: 34, marginTop: 14, display: 'flex', alignItems: 'center', justifyContent: 'flex-end', gap: 4,
    width: '100%', padding: 0, border: 0, background: 'transparent', color: colors.secondary,
    font: 'inherit', fontSize: 12, lineHeight: '18px', cursor: 'pointer',
  },
  authorCardActions: { display: 'flex', gap: 8, marginTop: 12 },
  authorCardMessageButton: {
    flex: 1, minWidth: 0, height: 40, border: 0, borderRadius: 999,
    background: ARKME_EXTENSION_PRIMARY_ACTION_BG, color: ARKME_EXTENSION_PRIMARY_ACTION_FG,
    font: 'inherit', fontSize: 13, fontWeight: 650, cursor: 'pointer',
  },
  authorCardExtensionsButton: {
    flex: 1, minWidth: 0, height: 40, border: `1px solid ${colors.border}`, borderRadius: 999,
    background: colors.surface, color: colors.text,
    font: 'inherit', fontSize: 13, fontWeight: 600, cursor: 'pointer',
  },
  toggle: {
    width: 40, height: 22, flex: 'none', border: 0, borderRadius: 999, padding: 2,
    display: 'flex', alignItems: 'center', justifyContent: 'flex-start', cursor: 'pointer', transition: 'background .15s ease',
  },
  toggleThumb: {
    width: 18, height: 18, borderRadius: 999, background: '#fff', boxShadow: '0 1px 2px rgba(0,0,0,.14)',
    transition: 'transform .15s ease',
  },
  cardBody: { minWidth: 0, flex: 1 },
  stateBadge: {
    display: 'inline-flex', alignItems: 'center', padding: '0 8px', borderRadius: 999,
    background: colors.subtle, color: colors.caption, fontSize: 10, fontWeight: 600, lineHeight: '19px',
    whiteSpace: 'nowrap',
  },
  publishAlert: {
    display: 'block', marginTop: 6, padding: '6px 9px', borderRadius: 8,
    fontSize: 11, lineHeight: '16px', wordBreak: 'break-word',
  },
  publishAlertDanger: { background: arkmeTheme.dangerSoft, color: colors.danger },
  publishAlertWarning: { background: arkmeTheme.warningSoft, color: colors.warning },
  publishAlertInfo: { background: colors.accentSoft, color: colors.accent },
  chips: { display: 'flex', flexWrap: 'wrap', gap: 5, marginTop: 7 },
  chip: { padding: '1px 6px', borderRadius: 999, background: colors.surface, color: colors.secondary, fontSize: 10, lineHeight: '17px' },
  activeChip: { background: colors.accentSoft, color: colors.accent },
  warningChip: { background: arkmeTheme.warningSoft, color: colors.warning },
  error: { gridColumn: '1 / -1', margin: '0 0 10px', padding: '10px 12px', borderRadius: 10, background: arkmeTheme.dangerSoft, color: colors.danger, fontSize: 12 },
  installStatus: { gridColumn: '1 / -1', margin: '0 0 10px', padding: '10px 12px', borderRadius: 10, background: colors.accentSoft, color: colors.secondary, fontSize: 12 },
  restartNotice: { gridColumn: '1 / -1', margin: '0 0 10px', padding: '10px 12px', borderRadius: 10, background: colors.accentSoft, color: colors.secondary, fontSize: 12 },
  skeleton: { height: 76, marginBottom: 8, borderRadius: 12, background: colors.subtle, opacity: .72 },
  detail: { width: '100%', maxWidth: 860, margin: '0 auto', paddingBottom: 20, boxSizing: 'border-box' },
  detailLead: {
    display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(min(100%, 340px), 1fr))', gap: 26,
    alignItems: 'start', padding: '2px 0 24px',
  },
  detailLeadWithoutPreview: { gridTemplateColumns: 'minmax(0, 1fr)' },
  detailIdentity: { minWidth: 0, padding: '8px 0' },
  detailHero: { minWidth: 0, flex: '1 1 320px', display: 'flex', gap: 14, alignItems: 'flex-start' },
  detailTitleRow: { minWidth: 0, display: 'flex', alignItems: 'center', columnGap: 16, rowGap: 8, flexWrap: 'wrap' },
  detailName: { margin: 0, color: colors.text, fontSize: 24, lineHeight: '32px', fontWeight: 680, wordBreak: 'break-word' },
  detailTitleActions: {
    minHeight: 34, display: 'inline-flex', alignItems: 'center', gap: 10, flexWrap: 'wrap',
  },
  detailMetrics: {
    display: 'flex', alignItems: 'center', columnGap: 18, rowGap: 6, flexWrap: 'wrap', marginTop: 9,
    color: colors.caption, fontSize: 11, lineHeight: '16px',
  },
  detailMetric: { display: 'inline-flex', alignItems: 'center', gap: 4, color: colors.caption, fontSize: 11, fontWeight: 400, lineHeight: '16px' },
  detailEnabledControl: {
    minHeight: 30, display: 'inline-flex', alignItems: 'center', gap: 9,
    color: colors.secondary, fontSize: 11, lineHeight: '16px', whiteSpace: 'nowrap',
  },
  detailAuditAction: { marginTop: 10 },
  detailPreview: { minWidth: 0 },
  detailColumns: {
    display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(min(100%, 300px), 1fr))',
    gap: 28, marginTop: 4, padding: '22px 0', borderTop: `1px solid ${colors.border}`,
  },
  detailAbout: { minWidth: 0, boxSizing: 'border-box' },
  detailFacts: { minWidth: 0, boxSizing: 'border-box' },
  detailSectionTitle: { margin: '0 0 10px', color: colors.text, fontSize: 14, lineHeight: '22px', fontWeight: 650 },
  detailSection: { padding: '12px 0', borderTop: `1px solid ${colors.border}` },
  detailLabel: { color: colors.caption, fontSize: 10, lineHeight: '16px' },
  detailValue: { marginTop: 3, color: colors.secondary, fontSize: 12, lineHeight: '18px', wordBreak: 'break-word' },
  auditPanel: {
    margin: '0 0 12px', padding: '10px 11px', border: `1px solid ${colors.border}`, borderRadius: 10,
    background: colors.subtle, color: colors.secondary, fontSize: 11, lineHeight: '17px',
  },
  auditPanelDanger: { background: arkmeTheme.dangerSoft, color: colors.danger },
  auditButton: {
    height: 28, flex: 'none', padding: '0 10px', border: `1px solid ${colors.border}`, borderRadius: 8,
    background: 'transparent', color: colors.caption, font: 'inherit', fontSize: 11, fontWeight: 500, cursor: 'pointer',
  },
  auditTitle: { display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8, color: colors.text, fontSize: 12, fontWeight: 650, lineHeight: '18px' },
  auditMeta: { marginTop: 4, color: colors.caption, fontSize: 10, lineHeight: '15px' },
  auditList: { margin: '7px 0 0', paddingLeft: 17 },
  detailHint: { marginTop: 12, padding: '10px 11px', borderRadius: 10, background: colors.accentSoft, color: colors.secondary, fontSize: 11, lineHeight: '17px' },
  detailDanger: {
    height: 32, marginTop: 14, padding: '0 14px', border: `1px solid ${colors.border}`, borderRadius: 9,
    background: 'transparent', color: colors.danger, font: 'inherit', fontSize: 11, cursor: 'pointer',
  },
  detailConfirm: { marginTop: 14, padding: '10px 11px', borderRadius: 10, background: 'rgba(194,65,59,.08)', color: colors.danger, fontSize: 11, lineHeight: '17px' },
  detailConfirmActions: { display: 'flex', gap: 8, marginTop: 9 },
  detailDangerZone: { marginTop: 14, paddingTop: 12, borderTop: `1px solid ${colors.border}` },
  primaryButton: {
    height: 34, flex: 'none', padding: '0 17px', border: 0, borderRadius: 9, background: ARKME_EXTENSION_PRIMARY_ACTION_BG,
    color: ARKME_EXTENSION_PRIMARY_ACTION_FG, font: 'inherit', fontSize: 12, fontWeight: 600, cursor: 'pointer',
  },
  loadingButton: {
    width: 28, height: 28, flex: 'none', alignSelf: 'center', display: 'grid', placeItems: 'center',
    padding: 0, border: 0, borderRadius: 8, background: colors.accentSoft, color: colors.accent, cursor: 'pointer',
  },
  restartOverlay: {
    position: 'fixed', zIndex: 130, inset: 0, display: 'grid', placeItems: 'center',
    padding: 24, boxSizing: 'border-box', background: 'var(--dsw-alias-bg-mask-1, rgba(17, 24, 39, .18))',
  },
  restartDialog: {
    width: 'min(380px, 100%)', padding: 20, boxSizing: 'border-box', borderRadius: 14,
    border: `1px solid ${colors.border}`, background: ARKME_EXTENSION_RESTART_SURFACE,
    color: colors.text, boxShadow: '0 18px 50px rgba(20,24,31,.20)',
  },
  restartTitle: { margin: 0, color: colors.text, fontSize: 16, lineHeight: '24px', fontWeight: 600 },
  restartDescription: { margin: '8px 0 0', color: colors.secondary, fontSize: 12, lineHeight: '19px' },
  restartActions: { display: 'flex', justifyContent: 'flex-end', gap: 8, marginTop: 18 },
  restartLater: {
    height: 34, padding: '0 15px', border: `1px solid ${colors.border}`, borderRadius: 9,
    background: 'transparent', color: colors.secondary, font: 'inherit', fontSize: 12,
    cursor: 'pointer', appearance: 'none',
  },
  restartPrimary: {
    height: 34, padding: '0 17px', border: 0, borderRadius: 9,
    background: ARKME_EXTENSION_PRIMARY_ACTION_BG, color: ARKME_EXTENSION_PRIMARY_ACTION_FG,
    font: 'inherit', fontSize: 12, fontWeight: 600, cursor: 'pointer', appearance: 'none',
  },
}

export function publishToneBadgeStyle(tone: ExtensionPublishTone): CSSProperties {
  if (tone === 'danger') return { background: arkmeTheme.dangerSoft, color: colors.danger }
  if (tone === 'warning') return { background: arkmeTheme.warningSoft, color: colors.warning }
  if (tone === 'info') return { background: colors.accentSoft, color: colors.accent }
  return {}
}

export function publishAlertStyle(tone: 'danger' | 'warning' | 'info'): CSSProperties {
  if (tone === 'danger') return { ...extensionDetailStyles.publishAlert, ...extensionDetailStyles.publishAlertDanger }
  if (tone === 'warning') return { ...extensionDetailStyles.publishAlert, ...extensionDetailStyles.publishAlertWarning }
  return { ...extensionDetailStyles.publishAlert, ...extensionDetailStyles.publishAlertInfo }
}

export function ArkmeExtensionRestartDialog({ kind, restarting, onLater, onRestart }: {
  kind: 'apply' | 'disable' | 'remove' | 'unavailable'
  restarting: boolean
  onLater(): void
  onRestart(): void
}) {
  const disabledStyle: CSSProperties = restarting ? { opacity: .62, cursor: 'default' } : {}
  return <div style={extensionDetailStyles.restartOverlay}>
    <section style={extensionDetailStyles.restartDialog} role="alertdialog" aria-modal="true" aria-labelledby="arkme-extension-restart-title">
      <h3 id="arkme-extension-restart-title" style={extensionDetailStyles.restartTitle}>{kind === 'unavailable' ? '插件不可用' : '需要重启 DSH'}</h3>
      <p style={extensionDetailStyles.restartDescription}>
        {kind === 'unavailable'
          ? `${ARKME_EXTENSION_RUNTIME_UNAVAILABLE_MESSAGE} 请联系插件作者或安装兼容版本后重试。`
          : kind === 'disable'
            ? '扩展关闭状态已保存，重启后会停止当前进程中仍在运行的界面和能力。'
            : kind === 'remove'
              ? '扩展已卸载，重启后会从当前页面完全移除。'
              : '扩展已安装到插件列表，重启后立即生效。'}
      </p>
      <div style={extensionDetailStyles.restartActions}>
        {kind === 'unavailable'
          ? <button data-arkme-feedback="primary" type="button" style={extensionDetailStyles.restartPrimary} onClick={onLater}>{tr('知道了')}</button>
          : <>
            <button data-arkme-feedback="neutral" type="button" style={{ ...extensionDetailStyles.restartLater, ...disabledStyle }} disabled={restarting} onClick={onLater}>{tr('稍后')}</button>
            <button data-arkme-feedback="primary" type="button" style={{ ...extensionDetailStyles.restartPrimary, ...disabledStyle }} disabled={restarting} onClick={onRestart}>
              {restarting ? '正在重启…' : '立即重启'}
            </button>
          </>}
      </div>
    </section>
  </div>
}

function LinkIcon() {
  return <svg aria-hidden width="17" height="17" viewBox="0 0 24 24" fill="none">
    <path d="M10.2 13.8a4.1 4.1 0 0 0 5.8 0l3-3A4.1 4.1 0 1 0 13.2 5l-1.7 1.7" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round" />
    <path d="M13.8 10.2a4.1 4.1 0 0 0-5.8 0l-3 3A4.1 4.1 0 1 0 10.8 19l1.7-1.7" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round" />
  </svg>
}

export function ArkmeExtensionDetailHeader({ title, copyAvailable, copyNotice = '', onCopy, onClose }: {
  title: string
  copyAvailable: boolean
  copyNotice?: string
  onCopy(): void
  onClose(): void
}) {
  return <header style={extensionDetailStyles.detailModalHeader}>
    <h2 id="arkme-extension-detail-title" style={extensionDetailStyles.detailModalTitle}>{title}</h2>
    {copyAvailable && <button data-arkme-feedback="neutral"
      type="button"
      style={extensionDetailStyles.detailModalHeaderAction}
      aria-label={tr('复制扩展链接')}
      title={tr('复制链接')}
      onClick={onCopy}
    >
      <LinkIcon />
      {copyNotice !== '' && <span role="status" style={extensionDetailStyles.detailCopyNotice}>{copyNotice}</span>}
    </button>}
    <ArkmeCloseButton data-arkme-feedback="neutral"
      type="button"
      style={extensionDetailStyles.detailModalHeaderAction}
      aria-label={tr('关闭扩展详情')}
      title={tr('关闭')}
      onClick={onClose}
    />
  </header>
}

function Chips({ children }: { children: ReactNode }) { return <div style={extensionDetailStyles.chips}>{children}</div> }

function Chip({ children, tone = 'default' }: { children: ReactNode; tone?: 'default' | 'active' | 'warning' }) {
  return <span style={{ ...extensionDetailStyles.chip, ...(tone === 'active' ? extensionDetailStyles.activeChip : tone === 'warning' ? extensionDetailStyles.warningChip : {}) }}>{children}</span>
}

export function ArkmeExtensionManifestDetails({ manifest }: { manifest: unknown }) {
  if (manifest === null || typeof manifest !== 'object' || Array.isArray(manifest)) return null
  const value = manifest as Record<string, unknown>
  const runtime = value.runtime
  const halves = value.halves
  if (runtime === null || typeof runtime !== 'object' || Array.isArray(runtime)
    || halves === null || typeof halves !== 'object' || Array.isArray(halves)
    || typeof (runtime as Record<string, unknown>).dsh !== 'string'
    || typeof (halves as Record<string, unknown>).host !== 'boolean'
    || typeof (halves as Record<string, unknown>).client !== 'boolean') return null
  const safeRuntime = runtime as { dsh: string }
  const safeHalves = halves as { host: boolean; client: boolean }
  const permissions = Array.isArray(value.permissions)
    ? value.permissions.filter((permission): permission is string => typeof permission === 'string')
    : []
  if (!safeHalves.host && !safeHalves.client && safeRuntime.dsh.trim() === '' && permissions.length === 0) return null
  return <section style={extensionDetailStyles.detailSection}>
    <div style={extensionDetailStyles.detailLabel}>{tr('运行能力')}</div>
    <Chips>
      {safeHalves.host && <Chip>Host</Chip>}
      {safeHalves.client && <Chip>Client</Chip>}
      {safeRuntime.dsh.trim() !== '' && <Chip>{safeRuntime.dsh}</Chip>}
      {permissions.map(permission => <Chip key={permission}>{permission}</Chip>)}
    </Chips>
  </section>
}

export function ArkmeMiniAppPlatformCapabilitiesSection({
  capabilities,
  extensionId,
  pendingUpgrades,
  onUpgradeWithArko,
}: {
  capabilities?: readonly MiniAppPlatformCapability[] | undefined
  extensionId?: string | undefined
  pendingUpgrades?: readonly MiniAppPlatformCapability[] | undefined
  onUpgradeWithArko?: (() => void) | undefined
}) {
  if (!capabilities || capabilities.length === 0) return null
  return <section style={extensionDetailStyles.detailSection} data-miniapp-detail-capabilities="true">
    <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8, marginBottom: 8 }}>
      <div style={extensionDetailStyles.detailLabel}>{tr('平台能力支持')}</div>
      {extensionId !== undefined && pendingUpgrades !== undefined && pendingUpgrades.length > 0 && onUpgradeWithArko !== undefined && (
        <button
          data-arkme-feedback="neutral"
          type="button"
          data-miniapp-detail-upgrade-button={extensionId}
          style={{
            ...extensionDetailStyles.restartLater,
            height: 26,
            padding: '0 10px',
            fontSize: 11,
            borderColor: colors.accent,
            color: colors.accent,
            background: colors.accentSoft,
          }}
          onClick={onUpgradeWithArko}
        >{tr('一键让 Arko 升级兼容')}</button>
      )}
    </div>
    <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
      {capabilities.map(cap => {
        const supported = cap.status === 'supported'
        return (
          <div
            key={cap.capability_id}
            data-miniapp-detail-capability={cap.capability_id}
            data-miniapp-detail-capability-status={cap.status}
            style={{
              display: 'flex',
              flexDirection: 'column',
              gap: 2,
              padding: '7px 10px',
              borderRadius: 9,
              border: `1px solid ${colors.border}`,
              background: colors.subtle,
            }}
          >
            <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8 }}>
              <span style={{ fontSize: 12, fontWeight: 600, color: supported ? colors.text : colors.secondary }}>{cap.title}</span>
              <span style={{ fontSize: 11, fontWeight: 500, color: supported ? '#16A34A' : colors.caption }}>
                {supported ? `✓ ${tr('已支持')}` : `○ ${tr('暂未适配')}`}
              </span>
            </div>
            {!supported && cap.user_missing_hint && (
              <div style={{ fontSize: 11, color: colors.caption, lineHeight: '16px' }}>{cap.user_missing_hint}</div>
            )}
          </div>
        )
      })}
    </div>
  </section>
}

function auditVerdictLabel(result: ArkmeExtensionAuditResult): string {
  if (result.verdict === 'pass') return 'AI 审核通过'
  if (result.verdict === 'reject') return 'AI 审核建议拒绝'
  return 'AI 审核建议复核'
}

function auditRiskLabel(result: ArkmeExtensionAuditResult): string {
  const risk = result.risk_level === 'critical' ? '严重'
    : result.risk_level === 'high' ? '高'
      : result.risk_level === 'medium' ? '中'
        : '低'
  return tr('{v0}风险', { v0: risk })
}

function ArkmeExtensionAuditPanel({ result }: { result: ArkmeExtensionAuditResult }) {
  const dangerous = result.verdict === 'reject' || result.risk_level === 'critical' || result.risk_level === 'high'
  const details = result.reasons.length > 0 ? result.reasons : result.recommendations
  return <section style={{ ...extensionDetailStyles.auditPanel, ...(dangerous ? extensionDetailStyles.auditPanelDanger : {}) }} aria-live="polite">
    <div style={extensionDetailStyles.auditTitle}>
      <span>{auditVerdictLabel(result)}</span>
      <span>{auditRiskLabel(result)}</span>
    </div>
    <div style={extensionDetailStyles.auditMeta}>
      {result.source_reviewed ? '已审核已发布源码快照' : '基于公开详情与版本事实审核'}
      {result.model === undefined ? '' : ` · ${result.model.name ?? result.model.model}`}
    </div>
    <div style={{ marginTop: 7 }}>{result.summary}</div>
    {details.length > 0 && <ul style={extensionDetailStyles.auditList}>
      {details.map((item, index) => <li key={`${String(index)}-${item}`}>{item}</li>)}
    </ul>}
  </section>
}

export function ArkmeExtensionAuditAction({ extensionId, busyExtensionId, onRun }: {
  extensionId: string
  busyExtensionId?: string | undefined
  onRun(extensionId: string): void
}) {
  const busy = busyExtensionId === extensionId
  return <button data-arkme-feedback="neutral"
    type="button"
    style={{ ...extensionDetailStyles.auditButton, ...(busy ? { opacity: .62, cursor: 'default' } : {}) }}
    disabled={busy}
    onClick={() => { onRun(extensionId) }}
  >{busy ? '审核中...' : 'AI 审核'}</button>
}

export function ArkmeExtensionAuditFeedback({ error, result }: {
  error: string
  result?: ArkmeExtensionAuditResult | undefined
}) {
  return <>
    {error !== '' && <section style={{ ...extensionDetailStyles.auditPanel, ...extensionDetailStyles.auditPanelDanger }} role="alert">{error}</section>}
    {result !== undefined && <ArkmeExtensionAuditPanel result={result} />}
  </>
}

export function LoadingIcon() {
  return <svg aria-hidden width="15" height="15" viewBox="0 0 20 20" fill="none">
    <circle cx="10" cy="10" r="7" stroke="currentColor" strokeWidth="2" opacity=".22" />
    <path d="M10 3a7 7 0 0 1 7 7" stroke="currentColor" strokeWidth="2" strokeLinecap="round">
      <animateTransform attributeName="transform" type="rotate" from="0 10 10" to="360 10 10" dur=".8s" repeatCount="indefinite" />
    </path>
  </svg>
}

export function InstallLoadingButton({ task, onPause, onResume }: {
  task?: ArkmeExtensionInstallTaskSnapshot | undefined
  onPause?: (() => void) | undefined
  onResume?: (() => void) | undefined
}) {
  const paused = task?.phase === 'paused'
  const pausable = task !== undefined && ['resolving', 'downloading'].includes(task.phase)
  const action = paused ? onResume : pausable ? onPause : undefined
  const label = paused ? '继续安装' : pausable ? '暂停安装' : '正在处理'
  return <button data-arkme-feedback="neutral"
    type="button" style={{ ...extensionDetailStyles.loadingButton, ...(action === undefined ? { cursor: 'default' } : {}) }}
    disabled={action === undefined} aria-label={label} title={label} onClick={action}
  >{paused
    ? <svg aria-hidden width="13" height="13" viewBox="0 0 16 16"><path d="M5 3.5v9l7-4.5-7-4.5Z" fill="currentColor" /></svg>
    : <LoadingIcon />}</button>
}

export function ArkmeExtensionToggle({ item, busy, onChange }: {
  item: ArkmeInstalledExtensionView
  busy: boolean
  onChange(enabled: boolean): void
}) {
  return <button data-arkme-feedback="neutral"
    type="button"
    role="switch"
    aria-label={`${item.enabled ? tr('关闭') : '启用'}扩展 ${item.manifest.name}`}
    aria-checked={item.enabled}
    disabled={busy}
    style={{
      ...extensionDetailStyles.toggle,
      background: item.enabled ? colors.accent : '#eeeeee',
      opacity: busy ? .55 : 1,
    }}
    onClick={() => { onChange(!item.enabled) }}
  >
    <span style={{ ...extensionDetailStyles.toggleThumb, transform: item.enabled ? 'translateX(18px)' : 'translateX(0)' }} />
  </button>
}

function StarIcon() {
  return <svg aria-hidden width="13" height="13" viewBox="0 0 24 24" fill="none"><path d="m12 3 2.8 5.7 6.2.9-4.5 4.4 1.1 6.2-5.6-3-5.6 3 1.1-6.2L3 9.6l6.2-.9L12 3Z" stroke="currentColor" strokeWidth="1.7" strokeLinejoin="round" /></svg>
}

function CommentIcon() {
  return <svg aria-hidden width="14" height="14" viewBox="0 0 24 24" fill="none"><path d="M5 5.5h14a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2h-7l-4.5 3v-3H5a2 2 0 0 1-2-2v-8a2 2 0 0 1 2-2Z" stroke="currentColor" strokeWidth="1.7" strokeLinejoin="round" /></svg>
}

function InstallUsersIcon() {
  return <svg aria-hidden width="14" height="14" viewBox="0 0 24 24" fill="none"><path d="M12 3v11m0 0 4-4m-4 4-4-4M5 16.5v2A2.5 2.5 0 0 0 7.5 21h9a2.5 2.5 0 0 0 2.5-2.5v-2" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round" /></svg>
}

function EyeIcon() {
  return <svg aria-hidden width="14" height="14" viewBox="0 0 24 24" fill="none"><path d="M2.5 12c2.3-4 5.5-6 9.5-6s7.2 2 9.5 6c-2.3 4-5.5 6-9.5 6s-7.2-2-9.5-6Z" stroke="currentColor" strokeWidth="1.7" /><circle cx="12" cy="12" r="2.5" stroke="currentColor" strokeWidth="1.7" /></svg>
}

export function formatCompactCount(value: number): string {
  const safe = Number.isFinite(value) && value > 0 ? value : 0
  if (safe >= 1_000_000) return `${(safe / 1_000_000).toFixed(safe >= 10_000_000 ? 0 : 1).replace(/\.0$/, '')}m`
  if (safe >= 1_000) return `${(safe / 1_000).toFixed(safe >= 100_000 ? 0 : 1).replace(/\.0$/, '')}k`
  return String(Math.trunc(safe))
}

export function extensionDetailMetricLabels(
  item: Pick<ArkmeExtensionCatalogItem, 'rating_summary' | 'install_user_count' | 'active_installer_count' | 'comment_count' | 'open_count' | 'view_count'>,
): string[] {
  const labels: string[] = []
  if (item.rating_summary !== undefined) {
    labels.push(`★ ${item.rating_summary.average.toFixed(1)}`)
  }
  if (item.comment_count !== undefined) labels.push(tr('评论 {v0}', { v0: formatCompactCount(item.comment_count) }))
  const views = item.open_count ?? item.view_count
  if (views !== undefined) labels.push(tr('查看 {v0}', { v0: formatCompactCount(views) }))
  const installerCount = item.active_installer_count ?? item.install_user_count
  if (installerCount !== undefined) {
    labels.push(item.active_installer_count !== undefined
      ? tr('在用 {v0}', { v0: formatCompactCount(installerCount) })
      : tr('安装 {v0}', { v0: formatCompactCount(installerCount) }))
  }
  return labels
}

export function ArkmeExtensionDetailMetrics({ item }: {
  item: Pick<ArkmeExtensionCatalogItem, 'rating_summary' | 'install_user_count' | 'active_installer_count' | 'comment_count' | 'open_count' | 'view_count'>
}) {
  const views = item.open_count ?? item.view_count
  const installerCount = item.active_installer_count ?? item.install_user_count
  if (item.rating_summary === undefined && installerCount === undefined && item.comment_count === undefined && views === undefined) return null
  return <div style={extensionDetailStyles.detailMetrics} aria-label={tr('扩展统计')} data-extension-detail-metrics="compact">
    {item.rating_summary !== undefined && <span style={extensionDetailStyles.detailMetric} aria-label={tr('评分 {v0}', { v0: item.rating_summary.average.toFixed(1) })}>
      <StarIcon />{item.rating_summary.average.toFixed(1)}
    </span>}
    {item.comment_count !== undefined && <span style={extensionDetailStyles.detailMetric} aria-label={tr('{v0} 条评论', { v0: String(item.comment_count) })}>
      <CommentIcon />{formatCompactCount(item.comment_count)}
    </span>}
    {views !== undefined && <span style={extensionDetailStyles.detailMetric} aria-label={tr('查看次数 {v0}', { v0: String(views) })}>
      <EyeIcon />{formatCompactCount(views)}
    </span>}
    {installerCount !== undefined && <span style={extensionDetailStyles.detailMetric} aria-label={item.active_installer_count !== undefined ? tr('{v0} 人在用', { v0: String(installerCount) }) : tr('{v0} 人已安装', { v0: String(installerCount) })}>
      <InstallUsersIcon />{formatCompactCount(installerCount)}
    </span>}
  </div>
}

export function formatMarketplaceDate(value: number): string {
  if (!Number.isFinite(value) || value <= 0) return ''
  const millis = value < 10_000_000_000 ? value * 1000 : value
  const date = new Date(millis)
  if (Number.isNaN(date.getTime())) return ''
  return formatArkmeDateTime(date, arkmeIntlLocale(), { year: 'numeric', month: '2-digit', day: '2-digit' })
}

export function formatMarketplaceDateTime(value: number | undefined): string {
  if (value === undefined || !Number.isFinite(value) || value <= 0) return ''
  const millis = value < 10_000_000_000 ? value * 1000 : value
  const date = new Date(millis)
  if (Number.isNaN(date.getTime())) return ''
  return formatArkmeDateTime(date, arkmeIntlLocale(), {
    year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hour12: false,
  })
}

export function formatExtensionTimeMeta(input: {
  createdAt?: number | undefined
  updatedAt?: number | undefined
  installedAt?: number | undefined
}): { label: string; title: string } {
  const created = formatMarketplaceDateTime(input.createdAt)
  const updated = formatMarketplaceDateTime(input.updatedAt)
  const installed = formatMarketplaceDateTime(input.installedAt)
  const preferUpdated = updated !== '' && (
    created === ''
    || (input.updatedAt !== undefined && input.createdAt !== undefined && input.updatedAt > input.createdAt)
  )
  const label = preferUpdated
    ? tr('更新于 {v0}', { v0: updated })
    : created !== ''
      ? tr('创建于 {v0}', { v0: created })
      : installed !== ''
        ? tr('安装于 {v0}', { v0: installed })
        : ''
  const titleParts: string[] = []
  if (created !== '') titleParts.push(tr('创建时间：{v0}', { v0: created }))
  if (updated !== '') titleParts.push(tr('更新时间：{v0}', { v0: updated }))
  if (titleParts.length === 0 && installed !== '') titleParts.push(tr('安装时间：{v0}', { v0: installed }))
  return { label, title: titleParts.join(' · ') }
}

export function extensionAuthorLabel(
  item: Pick<ArkmeExtensionCatalogItem,
    'owner_user_id' | 'owner_name' | 'owner_arkme_id' | 'source_author' | 'publisher_role' | 'source'
  >,
): string {
  const displayName = item.owner_name?.trim() ?? ''
  const arkmeId = item.owner_arkme_id?.trim().replace(/^@+/, '') ?? ''
  if (displayName !== '' && arkmeId !== '') return `${displayName} · @${arkmeId}`
  if (displayName !== '') return displayName
  if (arkmeId !== '') return `@${arkmeId}`
  if (item.owner_user_id !== undefined) return tr('Arkme 用户 {v0}', { v0: String(item.owner_user_id) })
  const sourceAuthorName = item.source_author?.name?.trim() ?? ''
  if (sourceAuthorName !== '') return sourceAuthorName
  if (effectiveExtensionPublisherRole(item) === 'importer' && item.source?.type === 'github_repository') return 'GitHub'
  return '作者信息暂不可用'
}

export function extensionCommunityAuthor(item: ArkmeExtensionCatalogItem): { name: string; github: boolean } {
  if (effectiveExtensionPublisherRole(item) === 'importer' && item.source?.type === 'github_repository') {
    return { name: 'GitHub', github: true }
  }
  const ownerName = item.owner_name?.trim() ?? ''
  if (ownerName !== '') return { name: ownerName, github: false }
  const sourceAuthorName = item.source_author?.name?.trim() ?? ''
  if (sourceAuthorName !== '') return { name: sourceAuthorName, github: false }
  return { name: extensionAuthorLabel(item), github: false }
}

function safeGithubAvatarUrl(value: unknown): string | undefined {
  const normalized = typeof value === 'string' ? value.trim() : ''
  if (normalized === '') return undefined
  try {
    const url = new URL(normalized)
    return url.protocol === 'https:' && url.hostname === 'avatars.githubusercontent.com' ? url.toString() : undefined
  } catch { return undefined }
}

function safeGithubProfileUrl(value: unknown): string | undefined {
  const normalized = typeof value === 'string' ? value.trim() : ''
  if (normalized === '') return undefined
  try {
    const url = new URL(normalized)
    return url.protocol === 'https:' && url.hostname === 'github.com' ? url.toString() : undefined
  } catch { return undefined }
}

export function extensionGithubProfileUrl(item: ArkmeExtensionCatalogItem): string | undefined {
  const projected = safeGithubProfileUrl(item.source_author?.profile_url)
  if (projected !== undefined) return projected
  if (item.source?.type !== 'github_repository') return undefined
  try {
    const url = new URL(item.source.url)
    if (url.protocol !== 'https:' || url.hostname !== 'github.com') return undefined
    const owner = url.pathname.split('/').filter(Boolean)[0]
    return owner === undefined || !/^[A-Za-z0-9-]{1,39}$/.test(owner) ? undefined : `https://github.com/${owner}`
  } catch { return undefined }
}

function ExtensionAuthorAvatar({ item, size }: { item: ArkmeExtensionCatalogItem; size: number }) {
  if (extensionCommunityAuthor(item).github) {
    const githubAvatar = safeGithubAvatarUrl(item.source_author?.avatar_url)
    if (githubAvatar !== undefined) return <img src={githubAvatar} alt="" style={{ width: size, height: size, flex: 'none', borderRadius: '50%', objectFit: 'cover' }} />
    return <GitHubIdentityAvatar size={size} />
  }
  const hasOwnerIdentity = (item.owner_user_id ?? 0) > 0
    || (item.owner_name?.trim() ?? '') !== ''
    || (item.owner_arkme_id?.trim() ?? '') !== ''
  if (hasOwnerIdentity) return <ArkmeUserAvatar
    {...(item.owner_avatar_ref === undefined ? {} : { avatarRef: item.owner_avatar_ref })}
    {...(item.owner_avatar_fallback === undefined ? {} : { fallback: item.owner_avatar_fallback })}
    size={size}
    label={tr('{v0}的头像', { v0: extensionCommunityAuthor(item).name })}
  />
  const githubAvatar = safeGithubAvatarUrl(item.source_author?.avatar_url)
  if (githubAvatar !== undefined) return <img src={githubAvatar} alt="" style={{ width: size, height: size, flex: 'none', borderRadius: '50%', objectFit: 'cover' }} />
  return <ArkmeUserAvatar
    {...(item.owner_avatar_ref === undefined ? {} : { avatarRef: item.owner_avatar_ref })}
    {...(item.owner_avatar_fallback === undefined ? {} : { fallback: item.owner_avatar_fallback })}
    size={size}
    label={tr('{v0}的头像', { v0: extensionCommunityAuthor(item).name })}
  />
}

function GitHubIdentityAvatar({ size = 18 }: { size?: number }) {
  const iconSize = Math.max(13, Math.round(size * .72))
  return <span
    style={{ ...extensionDetailStyles.communityIdentityAvatar, width: size, height: size }}
    aria-label={tr('GitHub 来源')}
    data-extension-community-identity="github"
  >
    <svg aria-hidden="true" width={iconSize} height={iconSize} viewBox="0 0 24 24" fill="currentColor">
      <path d="M12 2C6.477 2 2 6.484 2 12.021c0 4.428 2.865 8.184 6.839 9.504.5.092.682-.217.682-.483 0-.237-.009-.866-.014-1.7-2.782.605-3.369-1.343-3.369-1.343-.454-1.158-1.11-1.466-1.11-1.466-.908-.621.069-.608.069-.608 1.004.071 1.532 1.034 1.532 1.034.892 1.53 2.341 1.088 2.91.832.091-.647.349-1.088.635-1.338-2.22-.253-4.555-1.113-4.555-4.951 0-1.093.39-1.987 1.029-2.686-.103-.253-.446-1.268.098-2.645 0 0 .84-.269 2.75 1.026A9.555 9.555 0 0112 6.844a9.555 9.555 0 012.504.337c1.909-1.295 2.747-1.026 2.747-1.026.546 1.377.203 2.392.1 2.645.64.699 1.028 1.593 1.028 2.686 0 3.847-2.339 4.695-4.566 4.943.359.31.678.923.678 1.86 0 1.343-.012 2.425-.012 2.755 0 .268.18.58.688.481A10.025 10.025 0 0022 12.021C22 6.484 17.523 2 12 2z" />
    </svg>
  </span>
}

export function ArkmeExtensionAuthorIdentity({ item, size = 18, presentation = 'community' }: {
  item: ArkmeExtensionCatalogItem
  size?: number
  presentation?: 'community' | 'detail'
}) {
  const author = extensionCommunityAuthor(item)
  return <span
    style={presentation === 'community'
      ? extensionDetailStyles.communityIdentityRow
      : { minWidth: 0, display: 'inline-flex', alignItems: 'center', gap: 8 }}
    data-extension-community-identity-row={author.github ? 'github' : 'author'}
  >
    {author.github
      ? <GitHubIdentityAvatar size={size} />
      : <span
          style={{ ...extensionDetailStyles.communityIdentityAvatar, width: size, height: size }}
          data-extension-community-identity="author"
        >
          <ExtensionAuthorAvatar item={item} size={size} />
        </span>}
    <span style={presentation === 'community' ? extensionDetailStyles.communityIdentityName : undefined}>{author.name}</span>
  </span>
}

export function ArkmeExtensionAuthorTrigger({
  item,
  size = 28,
  presentation = 'detail',
  expanded = false,
  style,
  onToggle,
}: {
  item: ArkmeExtensionCatalogItem
  size?: number
  presentation?: 'community' | 'detail'
  expanded?: boolean
  style?: CSSProperties
  onToggle?: (() => void) | undefined
}) {
  const identity = <ArkmeExtensionAuthorIdentity item={item} size={size} presentation={presentation} />
  if (extensionCommunityAuthor(item).github) {
    const href = extensionGithubProfileUrl(item)
    if (href === undefined) return <span
      style={{ ...extensionDetailStyles.authorButton, ...style, cursor: 'default' }}
      data-extension-author-identity="github-static"
    >{identity}</span>
    return <a
      href={href}
      target="_blank"
      rel="noreferrer"
      aria-label={tr('在 GitHub 查看作者')}
      data-extension-author-direct-link="github"
      style={{ ...extensionDetailStyles.authorButton, ...style, textDecoration: 'none' }}
    >{identity}</a>
  }
  return <button
    type="button"
    style={{ ...extensionDetailStyles.authorButton, ...style }}
    aria-expanded={expanded}
    onClick={onToggle}
  >{identity}</button>
}

export function extensionAuthorWorldTarget(
  item: Pick<ArkmeExtensionCatalogItem, 'publisher_role' | 'source' | 'owner_user_id' | 'owner_name' | 'owner_avatar_ref' | 'owner_avatar_fallback'>,
): ArkmeWorldTarget | undefined {
  if (effectiveExtensionPublisherRole(item) !== 'author') return undefined
  const userId = item.owner_user_id
  if (!Number.isSafeInteger(userId) || (userId ?? 0) <= 0) return undefined
  const displayName = item.owner_name?.replace(/\s+/g, ' ').trim() || '这位用户'
  const fallback = item.owner_avatar_fallback?.kind === 'phone_default'
    ? item.owner_avatar_fallback
    : undefined
  return {
    userId: userId!,
    displayName,
    ...(item.owner_avatar_ref === undefined ? {} : { avatarRef: item.owner_avatar_ref }),
    ...(fallback === undefined ? {} : { avatarFallback: fallback }),
  }
}

export async function executeExtensionShareAuthorAction(
  item: ArkmeExtensionCatalogItem,
  action: ArkmeExtensionShareAction,
  handlers: {
    openPrivateChat(target: ArkmeWorldTarget): Promise<void>
    openWorld(target: ArkmeWorldTarget): void
  },
): Promise<void> {
  const target = extensionAuthorWorldTarget(item)
  if (target === undefined) throw new Error('该扩展没有可操作的 Arkme 站内作者')
  if (action === 'author-world') {
    handlers.openWorld(target)
    return
  }
  await handlers.openPrivateChat(target)
}

export function ArkmeExtensionAuthorPopover({
  item,
  open,
  currentUserId,
  actionBusy = false,
  actionError = '',
  onToggle,
  onPrivateChat,
  onOtherExtensions,
  onWorld,
  style,
}: {
  item: ArkmeExtensionCatalogItem
  open: boolean
  currentUserId?: number | undefined
  actionBusy?: boolean
  actionError?: string
  onToggle(): void
  onPrivateChat(): void
  onOtherExtensions(): void
  onWorld(): void
  style?: CSSProperties
}) {
  useArkmeLocale()
  const worldTarget = extensionAuthorWorldTarget(item)
  const canMessage = worldTarget !== undefined && item.owner_user_id !== currentUserId
  const canBrowseOtherExtensions = worldTarget !== undefined
  const navigationPending = useRef(false)
  const openWorld = () => {
    if (navigationPending.current || worldTarget === undefined) return
    navigationPending.current = true
    onWorld()
  }
  return <div style={{ ...extensionDetailStyles.authorPopoverRoot, ...style }}>
    <ArkmeExtensionAuthorTrigger item={item} expanded={open} onToggle={onToggle} />
    {open && !extensionCommunityAuthor(item).github && <aside
      style={extensionDetailStyles.authorCard}
      role="dialog"
      aria-label={tr('{v0}的个人资料', { v0: extensionCommunityAuthor(item).name })}
      data-extension-author-popover="profile"
    >
      <div style={extensionDetailStyles.authorCardHeader}>
        <ExtensionAuthorAvatar item={item} size={52} />
        <div style={{ minWidth: 0, flex: 1 }}>
          <div style={extensionDetailStyles.authorCardName}>{extensionCommunityAuthor(item).name}</div>
        </div>
        {worldTarget !== undefined && <button data-arkme-feedback="neutral"
          type="button"
          style={extensionDetailStyles.authorCardProfileIcon}
          aria-label={tr('进入{v0}的世界', { v0: extensionCommunityAuthor(item).name })}
          data-extension-author-profile-link="icon"
          onClick={openWorld}
        ><ArrowUpRight size={17} aria-hidden /></button>}
      </div>
      {worldTarget !== undefined && <button data-arkme-feedback="neutral"
        type="button"
        style={extensionDetailStyles.authorCardWorldLink}
        data-extension-author-world-link="true"
        onClick={openWorld}
      >{tr('进入 TA 的世界')} <CaretRight size={13} weight="bold" aria-hidden /></button>}
      {actionError !== '' && <div style={{ ...extensionDetailStyles.error, marginTop: 8 }}>{actionError}</div>}
      {(canMessage || canBrowseOtherExtensions) && <div style={extensionDetailStyles.authorCardActions}>
        {canMessage && <button data-arkme-feedback="neutral"
          type="button"
          style={{ ...extensionDetailStyles.authorCardMessageButton, ...(actionBusy ? { opacity: .62, cursor: 'default' } : {}) }}
          disabled={actionBusy}
          onClick={onPrivateChat}
        >{actionBusy ? tr('正在打开…') : tr('发送消息')}</button>}
        {canBrowseOtherExtensions && <button data-arkme-feedback="neutral"
          type="button"
          style={extensionDetailStyles.authorCardExtensionsButton}
          disabled={actionBusy}
          data-extension-author-other-extensions="true"
          onClick={onOtherExtensions}
        >{tr('TA 的全部插件')}</button>}
      </div>}
    </aside>}
  </div>
}

function DetailLoadingSkeleton() {
  return <div aria-label={tr('正在加载扩展')}>
    <div style={extensionDetailStyles.skeleton} />
    <div style={extensionDetailStyles.skeleton} />
    <div style={extensionDetailStyles.skeleton} />
  </div>
}

export interface ArkmeExtensionDetailModalViewProps {
  dialogRef: RefObject<HTMLElement>
  detail: ArkmeExtensionCatalogItem | undefined
  detailRequestedExtensionId: string | undefined
  detailBusy: boolean
  detailError: string
  detailInstalled: ArkmeInstalledExtensionView | undefined
  detailUpdate: ArkmeExtensionUpdateResolution | undefined
  detailTask: ArkmeExtensionInstallTaskSnapshot | undefined
  actionBusyExtensionId: string | undefined
  miniAppOpeningId: string | undefined
  installError: string
  restartNotice: string
  shareNotice: string
  auditBusyExtensionId: string | undefined
  auditResult: ArkmeExtensionAuditResult | undefined
  auditError: string
  authorCardOpen: boolean
  authorActionBusy: boolean
  authorActionError: string
  uninstallConfirmExtensionId: string | undefined
  deleteConfirmExtensionId: string | undefined
  isMineTab: boolean
  canDeleteDetail: boolean
  deleteOwnedBlockedReason?: string | undefined
  canUpgradeWithArko: boolean
  miniAppDetail?: ArkmeMiniAppDetailView | undefined
  miniAppManageBusy?: boolean | undefined
  miniAppManageNotice?: string | undefined
  miniAppManageError?: string | undefined
  onMiniAppSaveMetadata?: ((input: { extensionId: string; name: string; description: string }) => void) | undefined
  onMiniAppRegenerateIcon?: ((extensionId: string) => void) | undefined
  onMiniAppPublishPublic?: ((extensionId: string, options?: { useDraft?: boolean }) => void) | undefined
  onMiniAppUnpublish?: ((extensionId: string) => void) | undefined
  onMiniAppTrash?: ((extensionId: string) => void) | undefined
  onMiniAppRestore?: ((extensionId: string) => void) | undefined
  currentUserId?: number | undefined
  currentUserAvatarRef?: string | undefined
  onClose: () => void
  onCopyShareLink: () => void
  onRetryInspect: (extensionId: string) => void
  onOpenMiniAppExperience: (extensionId: string, shareUrl?: string) => void
  onStartInstall: (target: { extensionId: string; version?: string }) => void
  onPauseInstall: () => void
  onResumeInstall: () => void
  onToggleEnabled: (extensionId: string, enabled: boolean) => void
  onToggleAuthorCard: () => void
  onAuthorPrivateChat: () => void
  onAuthorOtherExtensions: () => void
  onAuthorWorld: () => void
  onRunAudit: (extensionId: string) => void
  onUpgradeWithArko: (
    app: { extensionId: string; name: string; version?: string },
    capabilities: readonly MiniAppPlatformCapability[],
  ) => void
  onRequestUninstall: (extensionId: string | undefined) => void
  onConfirmUninstall: (extensionId: string) => void
  onRequestDelete: (extensionId: string | undefined) => void
  onConfirmDelete: (extensionId: string) => void
}

export function ArkmeExtensionDetailModalView(props: ArkmeExtensionDetailModalViewProps) {
  useArkmeLocale()
  const {
    dialogRef, detail, detailRequestedExtensionId, detailBusy, detailError,
    detailInstalled, detailUpdate, detailTask, actionBusyExtensionId, miniAppOpeningId,
    installError, restartNotice, shareNotice, auditBusyExtensionId, auditResult, auditError,
    authorCardOpen, authorActionBusy, authorActionError,
    uninstallConfirmExtensionId, deleteConfirmExtensionId,
    isMineTab, canDeleteDetail, deleteOwnedBlockedReason, canUpgradeWithArko,
    miniAppDetail, miniAppManageBusy, miniAppManageNotice, miniAppManageError,
    currentUserId, currentUserAvatarRef,
  } = props
  const [miniAppEditOpen, setMiniAppEditOpen] = useState(false)
  const [miniAppEditName, setMiniAppEditName] = useState('')
  const [miniAppEditDesc, setMiniAppEditDesc] = useState('')
  const [miniAppConfirmKind, setMiniAppConfirmKind] = useState<'unpublish' | 'trash' | undefined>(undefined)

  useEffect(() => {
    setMiniAppEditOpen(false)
    setMiniAppConfirmKind(undefined)
  }, [detail?.extension_id])

  const detailInstallAction = detail === undefined
    ? { label: '安装' as const, disabled: true }
    : detailUpdate?.update_available === true && !detailUpdate.revoked
      ? { label: '更新' as const, disabled: false }
      : extensionCatalogAction(detail, detailInstalled?.installedVersion, isMineTab)
  const detailAction = detailInstallAction.label
  const detailUpdateAvailable = detailUpdate?.update_available === true
    && !detailUpdate.revoked && detailUpdate.latest_version !== undefined
  const detailPrimaryActionVisible = detailInstalled === undefined
    ? !detailInstallAction.disabled
    : detailUpdateAvailable
  const detailPrimaryActionLabel = detailUpdateAvailable && detailUpdate?.latest_version !== undefined
    ? '更新'
    : detailAction
  const detailHasPreviews = extensionDetailHasPreviews(detail?.preview_images)

  return <div
    style={extensionDetailStyles.detailModalBackdrop}
    data-extension-detail-backdrop="true"
    onMouseDown={event => {
      if (event.target === event.currentTarget && actionBusyExtensionId === undefined && !detailBusy) props.onClose()
    }}
  >
    <section
      ref={dialogRef}
      role="dialog"
      aria-modal="true"
      aria-labelledby="arkme-extension-detail-title"
      tabIndex={-1}
      style={extensionDetailStyles.detailModal}
      data-extension-detail-modal="true"
      onKeyDown={event => {
        if (event.key !== 'Tab') return
        const focusable = [...event.currentTarget.querySelectorAll<HTMLElement>('button:not([disabled]), a[href], input:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])')]
          .filter(element => element.offsetParent !== null)
        const first = focusable[0]
        const last = focusable.at(-1)
        if (first === undefined || last === undefined) { event.preventDefault(); return }
        if (event.shiftKey && document.activeElement === first) { event.preventDefault(); last.focus() }
        else if (!event.shiftKey && document.activeElement === last) { event.preventDefault(); first.focus() }
      }}
    >
      <ArkmeExtensionDetailHeader
        title={detail?.name ?? tr('扩展详情')}
        copyAvailable={detail?.share !== undefined}
        copyNotice={shareNotice}
        onCopy={props.onCopyShareLink}
        onClose={props.onClose}
      />
      <div style={extensionDetailStyles.detailModalBody}>
        {detailBusy && <div style={extensionDetailStyles.detailModalState} aria-label={tr('正在加载扩展详情')}><DetailLoadingSkeleton /></div>}
        {!detailBusy && detailError !== '' && <div style={extensionDetailStyles.detailModalState} role="alert">
          <div>
            <div>{detailError}</div>
            <div style={extensionDetailStyles.detailModalErrorActions}>
              <button data-arkme-feedback="neutral" type="button" style={extensionDetailStyles.restartLater} onClick={props.onClose}>{tr('关闭')}</button>
              {detailRequestedExtensionId !== undefined && <button data-arkme-feedback="primary"
                type="button" style={extensionDetailStyles.primaryButton}
                onClick={() => { props.onRetryInspect(detailRequestedExtensionId) }}
              >{tr('重新加载')}</button>}
            </div>
          </div>
        </div>}
        {!detailBusy && detailError === '' && detail !== undefined && (() => {
          const detailHealth = resolveExtensionPublishHealth({
            version: detailUpdate?.latest_version ?? detail.version ?? detail.latest_stable_version,
            status: detail.status,
            revocationReason: detail.revocation_reason,
            latestPublish: detail.latest_publish,
            hasCloudRecord: true,
          })
          return <div style={extensionDetailStyles.detail}>
            {installError !== '' && <div style={extensionDetailStyles.error} role="alert">{installError}</div>}
            {restartNotice !== '' && <div style={extensionDetailStyles.restartNotice} role="status">{restartNotice}</div>}
            {detailTask !== undefined && !detailTask.done && <div style={extensionDetailStyles.installStatus} role="status">{detailTask.message}</div>}
            {detailHealth.alert !== undefined && (
              <div
                role={detailHealth.alert.tone === 'danger' ? 'alert' : 'status'}
                data-extension-detail-publish-alert={detailHealth.alert.tone}
                style={{ ...publishAlertStyle(detailHealth.alert.tone), marginTop: 0, marginBottom: 12, padding: '10px 12px', fontSize: 12 }}
              >{detailHealth.alert.text}</div>
            )}

            <div style={{ ...extensionDetailStyles.detailLead, ...(detailHasPreviews ? {} : extensionDetailStyles.detailLeadWithoutPreview) }} data-detail-has-preview={detailHasPreviews ? 'true' : 'false'}>
              <div style={extensionDetailStyles.detailIdentity}>
                <div style={extensionDetailStyles.detailHero}>
                  <ArkmeExtensionAvatar extensionId={detail.extension_id} iconRef={detail.icon_ref} size={58} />
                  <div style={extensionDetailStyles.cardBody}>
                    <div style={extensionDetailStyles.detailTitleRow}>
                      <h3 style={extensionDetailStyles.detailName}>{detail.name}</h3>
                      <span style={{
                        ...extensionDetailStyles.stateBadge,
                        ...(isMiniAppArtifact(detail) ? { background: colors.accentSoft, color: colors.accent } : {}),
                      }}>{tr(extensionScopeLabel(detail))}</span>
                      {detailHealth.statusBadge !== undefined && (
                        <span style={{ ...extensionDetailStyles.stateBadge, ...publishToneBadgeStyle(detailHealth.statusBadge.tone) }}>
                          {tr(detailHealth.statusBadge.label)}
                        </span>
                      )}
                      {isMiniAppArtifact(detail) ? (
                        detailHealth.canExperience ? <div style={extensionDetailStyles.detailTitleActions} data-extension-lifecycle-actions="title">
                          <button
                            data-arkme-feedback="primary"
                            type="button"
                            style={extensionDetailStyles.primaryButton}
                            disabled={miniAppOpeningId === detail.extension_id}
                            onClick={() => { props.onOpenMiniAppExperience(detail.extension_id, detail.share?.url) }}
                          >{miniAppOpeningId === detail.extension_id ? tr('启动中…') : tr('立即体验')}</button>
                        </div> : null
                      ) : ((detailInstalled !== undefined || detailPrimaryActionVisible) && <div
                        style={extensionDetailStyles.detailTitleActions}
                        data-extension-lifecycle-actions="title"
                      >
                        {detailPrimaryActionVisible && ((detailTask !== undefined && !detailTask.done)
                          || actionBusyExtensionId === detail.extension_id
                          ? <InstallLoadingButton
                              task={detailTask}
                              onPause={props.onPauseInstall}
                              onResume={props.onResumeInstall}
                            />
                          : <button data-arkme-feedback="primary"
                              type="button" style={extensionDetailStyles.primaryButton} disabled={actionBusyExtensionId === detail.extension_id}
                              onClick={() => {
                                if (detailUpdateAvailable && detailUpdate?.latest_version !== undefined) {
                                  props.onStartInstall({ extensionId: detail.extension_id, version: detailUpdate.latest_version })
                                } else props.onStartInstall(extensionDirectInstallTarget(detail))
                              }}
                            >{detailPrimaryActionLabel}</button>)}
                        {detailInstalled !== undefined && <div style={extensionDetailStyles.detailEnabledControl}>
                          <span>{extensionEnabledLabel(detailInstalled)}</span>
                          <ArkmeExtensionToggle
                            item={detailInstalled}
                            busy={actionBusyExtensionId === detail.extension_id}
                            onChange={enabled => { props.onToggleEnabled(detail.extension_id, enabled) }}
                          />
                        </div>}
                      </div>)}
                    </div>
                    <ArkmeExtensionDetailMetrics item={detail} />
                    <ArkmeExtensionAuthorPopover
                      item={detail}
                      open={authorCardOpen}
                      currentUserId={currentUserId}
                      actionBusy={authorActionBusy}
                      actionError={authorActionError}
                      style={{ marginTop: 10 }}
                      onToggle={props.onToggleAuthorCard}
                      onPrivateChat={props.onAuthorPrivateChat}
                      onOtherExtensions={props.onAuthorOtherExtensions}
                      onWorld={props.onAuthorWorld}
                    />
                    {!isMiniAppArtifact(detail) && detailPrimaryActionVisible && <div style={extensionDetailStyles.detailAuditAction}>
                      <ArkmeExtensionAuditAction
                        extensionId={detail.extension_id}
                        busyExtensionId={auditBusyExtensionId}
                        onRun={props.onRunAudit}
                      />
                    </div>}
                  </div>
                </div>
                {!isMiniAppArtifact(detail) && detailInstallAction.disabled && detailInstalled === undefined && <div style={extensionDetailStyles.detailHint}>{tr('该扩展的制品上传或发布尚未完成，目前没有可安装版本。')}</div>}
              </div>
              {detailHasPreviews && <div style={extensionDetailStyles.detailPreview}>
                <ArkmeExtensionPreviewGallery
                  key={detail.extension_id}
                  extensionId={detail.extension_id}
                  extensionName={detail.name}
                  previews={detail.preview_images ?? []}
                />
              </div>}
            </div>

            <ArkmeExtensionAuditFeedback error={auditError} result={auditResult} />

            <div style={extensionDetailStyles.detailColumns}>
              <div style={extensionDetailStyles.detailAbout}>
                <h3 style={extensionDetailStyles.detailSectionTitle}>{tr('关于')}</h3>
                <div style={{ ...extensionDetailStyles.detailValue, marginTop: 0, whiteSpace: 'pre-wrap' }}>{detail.description || '这个扩展还没有填写说明。'}</div>
                <ArkmeExtensionManifestDetails manifest={detail.manifest} />
                {isMiniAppArtifact(detail) && (() => {
                  const detailCompat = mergeFreshCapabilityCompat(detail)
                  const detailPendingUpgrades = resolvePendingCapabilityDetails(
                    detailCompat.pending_capability_upgrades,
                    detailCompat.platform_capabilities,
                  )
                  return (
                    <ArkmeMiniAppPlatformCapabilitiesSection
                      capabilities={detailCompat.platform_capabilities}
                      extensionId={detail.extension_id}
                      pendingUpgrades={detailPendingUpgrades}
                      {...(detailPendingUpgrades.length > 0 && canUpgradeWithArko ? {
                        onUpgradeWithArko: () => {
                          props.onUpgradeWithArko(
                            {
                              extensionId: detail.extension_id,
                              name: detail.name,
                              ...(detail.version ?? detail.latest_stable_version
                                ? { version: (detail.version ?? detail.latest_stable_version)! }
                                : {}),
                            },
                            detailPendingUpgrades,
                          )
                        },
                      } : {})}
                    />
                  )
                })()}
              </div>
              <aside style={extensionDetailStyles.detailFacts} aria-label={tr('扩展详细信息')}>
                <h3 style={extensionDetailStyles.detailSectionTitle}>{tr('详情')}</h3>
                <section style={extensionDetailStyles.detailSection}>
                  <div style={extensionDetailStyles.detailLabel}>{tr('使用范围')}</div>
                  <div style={extensionDetailStyles.detailValue}>{isMiniAppArtifact(detail) ? tr('移动端小程序（支持桌面端实时体验）') : tr('桌面端插件')}</div>
                </section>
                {detailInstalled !== undefined && <section style={extensionDetailStyles.detailSection}><div style={extensionDetailStyles.detailLabel}>{tr('已安装版本')}</div><div style={extensionDetailStyles.detailValue}>{displayExtensionVersion(detailInstalled.installedVersion)}</div></section>}
                {(detailUpdate?.latest_version ?? detail.version ?? detail.latest_stable_version) !== undefined && <section style={extensionDetailStyles.detailSection}><div style={extensionDetailStyles.detailLabel}>{tr('市场最新版本')}</div><div style={extensionDetailStyles.detailValue}>{displayExtensionVersion(detailUpdate?.latest_version ?? detail.version ?? detail.latest_stable_version)}</div></section>}
                {detail.created_at !== undefined && formatMarketplaceDateTime(detail.created_at) !== '' && <section style={extensionDetailStyles.detailSection}><div style={extensionDetailStyles.detailLabel}>{tr('创建时间')}</div><div style={extensionDetailStyles.detailValue}>{formatMarketplaceDateTime(detail.created_at)}</div></section>}
                {detail.updated_at !== undefined && formatMarketplaceDateTime(detail.updated_at) !== '' && <section style={extensionDetailStyles.detailSection}><div style={extensionDetailStyles.detailLabel}>{tr('更新时间')}</div><div style={extensionDetailStyles.detailValue}>{formatMarketplaceDateTime(detail.updated_at)}</div></section>}
                {detail.source !== undefined && <section style={extensionDetailStyles.detailSection}>
                  <div style={extensionDetailStyles.detailLabel}>{tr('来源')}</div>
                  <div style={extensionDetailStyles.detailValue}><ArkmeExtensionSourceLink source={detail.source} /></div>
                </section>}
                {(() => {
                  const activeMiniAppDetail = isMiniAppArtifact(detail)
                    && miniAppDetail !== undefined
                    && miniAppDetail.extension_id === detail.extension_id
                    ? miniAppDetail
                    : undefined
                  if (activeMiniAppDetail === undefined) return null
                  if (!(
                    activeMiniAppDetail.can_edit_metadata
                    || activeMiniAppDetail.can_manage_media
                    || activeMiniAppDetail.can_publish_public
                    || activeMiniAppDetail.can_unpublish
                    || activeMiniAppDetail.can_trash
                    || activeMiniAppDetail.can_restore
                  )) return null
                  const hasDraft = Boolean(
                    activeMiniAppDetail.latest_draft_version
                    && activeMiniAppDetail.latest_draft_version !== activeMiniAppDetail.latest_version,
                  )
                  return (
                  <section
                    style={{ ...extensionDetailStyles.detailSection, paddingTop: 10, borderTop: `1px solid ${colors.border}` }}
                    data-miniapp-admin-actions="true"
                  >
                    <div style={extensionDetailStyles.detailLabel}>
                      {activeMiniAppDetail.ownership_type === 'team' ? tr('团队小程序管理') : tr('小程序管理')}
                    </div>
                    {miniAppManageError && <div role="alert" style={{ fontSize: 12, color: colors.danger, marginTop: 4 }}>{miniAppManageError}</div>}
                    {miniAppManageNotice && <div role="status" style={{ fontSize: 12, color: colors.accent, marginTop: 4 }}>{miniAppManageNotice}</div>}
                    {miniAppEditOpen && (
                      <div style={{ display: 'grid', gap: 6, marginTop: 8 }}>
                        <input
                          value={miniAppEditName}
                          maxLength={120}
                          disabled={miniAppManageBusy}
                          placeholder={tr('小程序名称')}
                          onChange={e => setMiniAppEditName(e.target.value)}
                          style={{ height: 30, padding: '0 8px', borderRadius: 7, border: `1px solid ${colors.border}`, background: 'transparent', color: 'inherit', font: 'inherit', fontSize: 12 }}
                        />
                        <textarea
                          value={miniAppEditDesc}
                          maxLength={2000}
                          disabled={miniAppManageBusy}
                          placeholder={tr('小程序简介')}
                          onChange={e => setMiniAppEditDesc(e.target.value)}
                          style={{ minHeight: 54, padding: '6px 8px', borderRadius: 7, border: `1px solid ${colors.border}`, background: 'transparent', color: 'inherit', font: 'inherit', fontSize: 12, resize: 'vertical' }}
                        />
                        <div style={{ display: 'flex', gap: 6 }}>
                          <button type="button" style={extensionDetailStyles.restartLater} disabled={miniAppManageBusy} onClick={() => setMiniAppEditOpen(false)}>{tr('取消')}</button>
                          <button
                            type="button"
                            style={extensionDetailStyles.primaryButton}
                            disabled={miniAppManageBusy || miniAppEditName.trim() === ''}
                            onClick={() => {
                              props.onMiniAppSaveMetadata?.({
                                extensionId: detail.extension_id,
                                name: miniAppEditName.trim(),
                                description: miniAppEditDesc.trim(),
                              })
                              setMiniAppEditOpen(false)
                            }}
                          >{miniAppManageBusy ? tr('保存中…') : tr('保存')}</button>
                        </div>
                      </div>
                    )}
                    {miniAppConfirmKind !== undefined && (
                      <div style={{ ...extensionDetailStyles.detailConfirm, marginTop: 8 }} role="alert">
                        {miniAppConfirmKind === 'unpublish'
                          ? (activeMiniAppDetail.ownership_type === 'team'
                            ? tr('确认下架该团队小程序？下架后仍归属团队，仅团队创建者与管理员可见并可重新上架。')
                            : tr('确认下架该小程序？下架后仅你自己可见。'))
                          : tr('确认将该小程序移入回收站？30 天内可恢复。')}
                        <div style={extensionDetailStyles.detailConfirmActions}>
                          <button type="button" style={extensionDetailStyles.restartLater} disabled={miniAppManageBusy} onClick={() => setMiniAppConfirmKind(undefined)}>{tr('取消')}</button>
                          <button
                            type="button"
                            style={{ ...extensionDetailStyles.detailDanger, marginTop: 0 }}
                            disabled={miniAppManageBusy}
                            onClick={() => {
                              const kind = miniAppConfirmKind
                              setMiniAppConfirmKind(undefined)
                              if (kind === 'unpublish') props.onMiniAppUnpublish?.(detail.extension_id)
                              else props.onMiniAppTrash?.(detail.extension_id)
                            }}
                          >{tr('确认')}</button>
                        </div>
                      </div>
                    )}
                    <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6, marginTop: 8 }}>
                      {activeMiniAppDetail.can_edit_metadata && (
                        <button
                          type="button"
                          style={extensionDetailStyles.restartLater}
                          disabled={miniAppManageBusy}
                          onClick={() => {
                            setMiniAppEditName(detail.name)
                            setMiniAppEditDesc(detail.description || '')
                            setMiniAppEditOpen(v => !v)
                          }}
                        >{tr('编辑信息')}</button>
                      )}
                      {activeMiniAppDetail.can_manage_media && (
                        <button
                          type="button"
                          style={extensionDetailStyles.restartLater}
                          disabled={miniAppManageBusy}
                          onClick={() => { props.onMiniAppRegenerateIcon?.(detail.extension_id) }}
                        >{tr('AI 换图标')}</button>
                      )}
                      {activeMiniAppDetail.can_publish_public && activeMiniAppDetail.visibility !== 'public' && (
                        <button
                          type="button"
                          style={extensionDetailStyles.primaryButton}
                          disabled={miniAppManageBusy}
                          onClick={() => { props.onMiniAppPublishPublic?.(detail.extension_id, { useDraft: false }) }}
                        >{tr('公开上架')}</button>
                      )}
                      {activeMiniAppDetail.can_publish_public && hasDraft && (
                        <button
                          type="button"
                          style={extensionDetailStyles.primaryButton}
                          disabled={miniAppManageBusy}
                          onClick={() => { props.onMiniAppPublishPublic?.(detail.extension_id, { useDraft: true }) }}
                        >{tr('公开草稿 v{v0}', { v0: activeMiniAppDetail.latest_draft_version! })}</button>
                      )}
                      {activeMiniAppDetail.can_unpublish && (
                        <button
                          type="button"
                          style={extensionDetailStyles.restartLater}
                          disabled={miniAppManageBusy}
                          onClick={() => setMiniAppConfirmKind('unpublish')}
                        >{tr('下架')}</button>
                      )}
                      {activeMiniAppDetail.can_trash && (
                        <button
                          type="button"
                          style={{ ...extensionDetailStyles.detailDanger, marginTop: 0 }}
                          disabled={miniAppManageBusy}
                          onClick={() => setMiniAppConfirmKind('trash')}
                        >{tr('移入回收站')}</button>
                      )}
                      {activeMiniAppDetail.can_restore && (
                        <button
                          type="button"
                          style={extensionDetailStyles.primaryButton}
                          disabled={miniAppManageBusy}
                          onClick={() => { props.onMiniAppRestore?.(detail.extension_id) }}
                        >{tr('从回收站恢复')}</button>
                      )}
                    </div>
                  </section>
                  )
                })()}
                {(detailInstalled !== undefined || canDeleteDetail || (isMineTab && Boolean(deleteOwnedBlockedReason))) && <div style={extensionDetailStyles.detailDangerZone} aria-label={tr('扩展危险操作')}>
                  {detailInstalled !== undefined && (uninstallConfirmExtensionId === detail.extension_id
                    ? <div style={extensionDetailStyles.detailConfirm} role="alert">{tr('卸载只删除当前设备中的扩展制品和 Profile 依赖；如果只是暂时不使用，请关闭上方开关。')}<div style={extensionDetailStyles.detailConfirmActions}>
                        <button data-arkme-feedback="neutral" type="button" style={extensionDetailStyles.restartLater} onClick={() => { props.onRequestUninstall(undefined) }}>{tr('取消')}</button>
                        <button data-arkme-feedback="danger" type="button" style={{ ...extensionDetailStyles.detailDanger, marginTop: 0 }} disabled={actionBusyExtensionId === detail.extension_id} onClick={() => { props.onConfirmUninstall(detail.extension_id) }}>{tr('确认卸载')}</button>
                      </div>
                    </div>
                    : <button data-arkme-feedback="danger"
                      type="button" style={extensionDetailStyles.detailDanger} disabled={actionBusyExtensionId === detail.extension_id}
                      onClick={() => { props.onRequestDelete(undefined); props.onRequestUninstall(detail.extension_id) }}
                    >{tr('卸载本地扩展')}</button>)}
                  {canDeleteDetail ? (deleteConfirmExtensionId === detail.extension_id
                    ? <div style={extensionDetailStyles.detailConfirm} role="alert">{tr('完整删除会同时卸载当前设备中的本地安装、清除关联引用，并从市集中移除该扩展。')}<div style={extensionDetailStyles.detailConfirmActions}>
                        <button data-arkme-feedback="neutral" type="button" style={extensionDetailStyles.restartLater} onClick={() => { props.onRequestDelete(undefined) }}>{tr('取消')}</button>
                        <button data-arkme-feedback="danger" type="button" style={{ ...extensionDetailStyles.detailDanger, marginTop: 0 }} disabled={actionBusyExtensionId === detail.extension_id} onClick={() => { props.onConfirmDelete(detail.extension_id) }}>{tr('确认删除')}</button>
                      </div>
                    </div>
                    : <button data-arkme-feedback="danger"
                      type="button" style={extensionDetailStyles.detailDanger} disabled={actionBusyExtensionId === detail.extension_id}
                      onClick={() => { props.onRequestUninstall(undefined); props.onRequestDelete(detail.extension_id) }}
                    >{tr('删除市集扩展')}</button>) : (isMineTab && deleteOwnedBlockedReason ? <div style={extensionDetailStyles.detailValue} data-arkme-delete-blocked-hint="true">{deleteOwnedBlockedReason}</div> : null)}
                </div>}
              </aside>
            </div>

            {detail.visibility === 'public' && <ArkmeExtensionReviews
              extensionId={detail.extension_id}
              {...(currentUserAvatarRef === undefined ? {} : { currentUserAvatarRef })}
              canCreateTopLevelReview={detail.owner_user_id === undefined || detail.owner_user_id !== currentUserId}
              {...(detail.rating_summary === undefined ? {} : { initialRatingSummary: detail.rating_summary })}
            />}
          </div>
        })()}
      </div>
    </section>
  </div>
}

export interface UseExtensionDetailControllerOptions {
  extensionId?: string | undefined
  isOwned?: boolean | undefined
  isDiscoverTab?: boolean | undefined
  allowDeleteOwnedDetail?: boolean | undefined
  deleteOwnedBlockedReason?: string | undefined
  isExtensionOwned?: ((extensionId: string) => boolean) | undefined
  upgradeCapabilityFilter?: string | undefined
  closeOnDetailClose?: boolean | undefined
  closeDialogOnUpgrade?: boolean | undefined
  manageEscapeKey?: boolean | undefined
  currentSessionId?: string | undefined
  currentUserId?: number | undefined
  currentUserAvatarRef?: string | undefined
  shareRef?: string | undefined
  hasSharedDetail?: boolean | undefined
  getListedItem?: ((extensionId: string) => ArkmeExtensionCatalogItem | undefined) | undefined
  getOwnedListedItem?: ((extensionId: string) => ArkmeExtensionCatalogItem | undefined) | undefined
  onPublishedListLoaded?: ((items: ArkmeExtensionCatalogItem[]) => void) | undefined
  onInstalledChanged?: (() => void) | undefined
  onAuthorFilterSelected?: ((filter: MarketplaceAuthorFilter) => void) | undefined
  onMiniAppSessionOpened?: ((session: DesktopMiniAppSessionSummary) => void) | undefined
  onShareDismissed?: (() => void) | undefined
  onPrivateChatOpened?: ((source: ArkmeSourceItem) => void) | undefined
  onExtensionDeleted?: ((extensionId: string, result: { restartRequired: boolean }) => void) | undefined
  onClose?: (() => void) | undefined
}

export function useExtensionDetailController({
  extensionId,
  isOwned = false,
  isDiscoverTab = false,
  allowDeleteOwnedDetail = false,
  deleteOwnedBlockedReason,
  isExtensionOwned,
  upgradeCapabilityFilter,
  closeOnDetailClose = true,
  closeDialogOnUpgrade = false,
  manageEscapeKey = true,
  currentSessionId,
  currentUserId,
  currentUserAvatarRef,
  shareRef,
  hasSharedDetail = false,
  getListedItem,
  getOwnedListedItem,
  onPublishedListLoaded,
  onInstalledChanged,
  onAuthorFilterSelected,
  onMiniAppSessionOpened,
  onShareDismissed,
  onPrivateChatOpened,
  onExtensionDeleted,
  onClose,
}: UseExtensionDetailControllerOptions) {
  const initialDetailId = normalizedInitialMarketplaceExtensionId(extensionId)
  const [detail, setDetail] = useState<ArkmeExtensionCatalogItem>()
  const [detailRequestedExtensionId, setDetailRequestedExtensionId] = useState<string | undefined>(initialDetailId)
  const [detailBusy, setDetailBusy] = useState(initialDetailId !== undefined)
  const [detailError, setDetailError] = useState('')
  const [installed, setInstalled] = useState<ArkmeInstalledExtensionView[]>([])
  const [updates, setUpdates] = useState<ArkmeExtensionUpdateResolution[]>([])
  const [installTask, setInstallTask] = useState<ArkmeExtensionInstallTaskSnapshot>()
  const [actionBusyExtensionId, setActionBusyExtensionId] = useState<string>()
  const [installError, setInstallError] = useState('')
  const [restartNotice, setRestartNotice] = useState('')
  const [restartPrompt, setRestartPrompt] = useState<{
    extensionId: string
    kind: 'apply' | 'disable' | 'remove' | 'unavailable'
  }>()
  const [restarting, setRestarting] = useState(false)
  const [uninstallConfirmExtensionId, setUninstallConfirmExtensionId] = useState<string>()
  const [deleteConfirmExtensionId, setDeleteConfirmExtensionId] = useState<string>()
  const [shareNotice, setShareNotice] = useState('')
  const [auditBusyExtensionId, setAuditBusyExtensionId] = useState<string>()
  const [auditResult, setAuditResult] = useState<ArkmeExtensionAuditResult>()
  const [auditError, setAuditError] = useState('')
  const [authorCardOpen, setAuthorCardOpen] = useState(false)
  const [authorActionBusy, setAuthorActionBusy] = useState(false)
  const [authorActionError, setAuthorActionError] = useState('')
  const [miniAppPlayer, setMiniAppPlayer] = useState<{ session: DesktopMiniAppSessionSummary; shareUrl?: string }>()
  const [miniAppOpeningId, setMiniAppOpeningId] = useState<string>()
  const [miniAppDetail, setMiniAppDetail] = useState<ArkmeMiniAppDetailView>()
  const [miniAppManageBusy, setMiniAppManageBusy] = useState(false)
  const [miniAppManageNotice, setMiniAppManageNotice] = useState('')
  const [miniAppManageError, setMiniAppManageError] = useState('')
  const miniAppDetailSeqRef = useRef(0)
  const miniAppManageOpSeqRef = useRef(0)
  const detailExtensionIdRef = useRef<string | undefined>(undefined)
  detailExtensionIdRef.current = detail?.extension_id
  const mountedRef = useRef(true)
  useEffect(() => {
    mountedRef.current = true
    return () => { mountedRef.current = false }
  }, [])
  const dialogRef = useRef<HTMLElement>(null)
  const detailReturnFocus = useRef<HTMLElement>()
  const openedInitialIdRef = useRef<string>()
  const promptedRestartExtensions = useRef(new Set<string>())

  const closeDetail = (restoreFocus = true) => {
    const dismissPendingShare = shareRef !== undefined && !hasSharedDetail
    setDetailRequestedExtensionId(undefined)
    setDetail(undefined)
    setDetailBusy(false)
    setDetailError('')
    setInstallTask(undefined)
    setInstallError('')
    setUninstallConfirmExtensionId(undefined)
    setDeleteConfirmExtensionId(undefined)
    setShareNotice('')
    setAuthorCardOpen(false)
    miniAppDetailSeqRef.current += 1
    miniAppManageOpSeqRef.current += 1
    setMiniAppDetail(undefined)
    setMiniAppManageBusy(false)
    setMiniAppManageNotice('')
    setMiniAppManageError('')
    setAuthorActionError('')
    const target = detailReturnFocus.current
    detailReturnFocus.current = undefined
    if (restoreFocus && target !== undefined && typeof window !== 'undefined') window.setTimeout(() => { target.focus() }, 0)
    if (dismissPendingShare) onShareDismissed?.()
    if (restoreFocus && closeOnDetailClose) onClose?.()
  }

  const resetDetailSelection = (clearInstallState = false) => {
    setDetail(undefined)
    setDetailRequestedExtensionId(undefined)
    setDetailBusy(false)
    setDetailError('')
    setAuditResult(undefined)
    setAuditError('')
    miniAppDetailSeqRef.current += 1
    miniAppManageOpSeqRef.current += 1
    setMiniAppDetail(undefined)
    setMiniAppManageBusy(false)
    setMiniAppManageNotice('')
    setMiniAppManageError('')
    if (clearInstallState) {
      setInstallError('')
      setInstallTask(undefined)
      setUninstallConfirmExtensionId(undefined)
      setDeleteConfirmExtensionId(undefined)
    }
  }

  const openDetailDirectly = (requestedId: string, item: ArkmeExtensionCatalogItem) => {
    if (typeof document !== 'undefined' && document.activeElement instanceof HTMLElement) {
      detailReturnFocus.current = document.activeElement
    }
    miniAppDetailSeqRef.current += 1
    miniAppManageOpSeqRef.current += 1
    setMiniAppDetail(undefined)
    setMiniAppManageBusy(false)
    setMiniAppManageNotice('')
    setMiniAppManageError('')
    setDetailBusy(false)
    setDetailRequestedExtensionId(requestedId)
    setDetailError('')
    setShareNotice('')
    setDetail(item)
  }

  const hostInstance = async (): Promise<string | undefined> => {
    try { return (await callArkme<{ instanceId: string }>('provider.instance')).instanceId }
    catch { return undefined }
  }

  const acceptInstalled = (local: ArkmeInstalledExtensionView[]): void => {
    setInstalled(local)
    const repairPending = local.find(item => item.restartRequired === true && item.unavailable === undefined)
    if (repairPending !== undefined && !promptedRestartExtensions.current.has(repairPending.extensionId)) {
      promptedRestartExtensions.current.add(repairPending.extensionId)
      setRestartNotice(repairPending.enabled
        ? '扩展启用状态等待重启后生效。'
        : '已修复扩展关闭状态；重启后会完全停用当前仍在运行的界面和能力。')
      setRestartPrompt({
        extensionId: repairPending.extensionId,
        kind: repairPending.enabled ? 'apply' : 'disable',
      })
    }
    if (typeof window === 'undefined') return
    let pendingExtensionId: string | null = null
    try { pendingExtensionId = window.sessionStorage.getItem(PENDING_EXTENSION_RESTART_KEY) } catch { return }
    if (pendingExtensionId === null || pendingExtensionId === '') return
    const pending = local.find(item => item.extensionId === pendingExtensionId)
    if (pending?.unavailable !== undefined) {
      setRestartPrompt({ extensionId: pendingExtensionId, kind: 'unavailable' })
      try { window.sessionStorage.removeItem(PENDING_EXTENSION_RESTART_KEY) } catch { /* Best-effort UI marker cleanup. */ }
    } else if (pending?.active === true) {
      try { window.sessionStorage.removeItem(PENDING_EXTENSION_RESTART_KEY) } catch { /* Best-effort UI marker cleanup. */ }
    }
  }

  const inspect = async (targetExtensionId: string) => {
    if (detailRequestedExtensionId === undefined && typeof document !== 'undefined' && document.activeElement instanceof HTMLElement) {
      detailReturnFocus.current = document.activeElement
    }
    setDetailRequestedExtensionId(targetExtensionId)
    setDetail(undefined)
    setDetailBusy(true)
    setDetailError('')
    setInstallError('')
    setInstallTask(undefined)
    setAuthorCardOpen(false)
    setAuthorActionError('')
    setUninstallConfirmExtensionId(undefined)
    setDeleteConfirmExtensionId(undefined)
    setShareNotice('')
    setAuditResult(undefined)
    setAuditError('')
    const detailSeq = ++miniAppDetailSeqRef.current
    miniAppManageOpSeqRef.current += 1
    setMiniAppDetail(undefined)
    setMiniAppManageBusy(false)
    setMiniAppManageNotice('')
    setMiniAppManageError('')
    if (targetExtensionId.startsWith('mp-')) {
      void callArkme<ArkmeMiniAppDetailView>('miniapps.detail', { extensionId: targetExtensionId })
        .then(res => {
          if (mountedRef.current && miniAppDetailSeqRef.current === detailSeq && res?.extension_id === targetExtensionId) {
            setMiniAppDetail(res)
          }
        })
        .catch(() => { /* Best-effort Stage 3 capability lookup for mp-* apps. */ })
    }
    const isInspectActive = () => mountedRef.current && miniAppDetailSeqRef.current === detailSeq
    try {
      let listed = getListedItem?.(targetExtensionId)
      const ownedListed = getOwnedListedItem?.(targetExtensionId)
      const local = installed.find(item => item.extensionId === targetExtensionId)
      if (isDiscoverTab && ownedListed?.visibility === 'private') {
        const preview = await callArkme<ArkmeExtensionInstallPreview>('extensions.install.preview', { extensionId: targetExtensionId })
        if (!isInspectActive()) return
        setDetail({
          ...ownedListed,
          version: preview.version,
          manifest: preview.manifest,
          ...mergeFreshCapabilityCompat(preview, ownedListed),
        })
        return
      }
      if (isOwned && listed !== undefined && listed.latest_stable_version === undefined && listed.version === undefined) {
        if (!isInspectActive()) return
        setDetail(listed)
        return
      }
      if (isOwned) {
        try {
          const preloadedBase = listed ?? ownedListed
          const [preview, ownedPage] = await Promise.all([
            callArkme<ArkmeExtensionInstallPreview>('extensions.install.preview', { extensionId: targetExtensionId }),
            preloadedBase === undefined
              ? callArkme<ArkmeExtensionCatalogPage>('extensions.my-list').catch(() => undefined)
              : Promise.resolve(undefined),
          ])
          if (!isInspectActive()) return
          const base = preloadedBase ?? ownedPage?.items.find(item => item.extension_id === targetExtensionId)
          setDetail({
            ...(base ?? {}),
            extension_id: targetExtensionId,
            name: base?.name ?? preview.manifest.name,
            description: base?.description ?? preview.manifest.description,
            ...mergeFreshCapabilityCompat(preview, base),
            visibility: base?.visibility ?? 'private',
            version: preview.version,
            manifest: preview.manifest,
          })
        } catch (previewError) {
          if (!isInspectActive()) return
          // Without DSH Harness running, extensions.install.preview is unavailable; fall back to cloud catalog detail / my-list
          try {
            const remote = await callArkme<ArkmeExtensionCatalogItem>('extensions.catalog.detail', { extensionId: targetExtensionId })
            if (!isInspectActive()) return
            setDetail({ ...remote, ...mergeFreshCapabilityCompat(remote, listed) })
          } catch {
            if (!isInspectActive()) return
            const owned = await callArkme<ArkmeExtensionCatalogPage>('extensions.my-list').catch(() => undefined)
            if (!isInspectActive()) return
            const matchedOwned = owned?.items.find(item => item.extension_id === targetExtensionId)
            if (matchedOwned !== undefined) {
              setDetail({ ...matchedOwned, ...mergeFreshCapabilityCompat(matchedOwned, listed) })
            } else if (listed !== undefined) {
              setDetail(listed)
            } else {
              throw previewError
            }
          }
        }
      } else {
        try {
          const remote = await callArkme<ArkmeExtensionCatalogItem>('extensions.catalog.detail', { extensionId: targetExtensionId })
          if (!isInspectActive()) return
          const enrichedRemote: ArkmeExtensionCatalogItem = {
            ...remote,
            ...mergeFreshCapabilityCompat(remote, listed),
          }
          setDetail(local === undefined ? enrichedRemote : {
            ...installedExtensionCatalogItem(local),
            ...enrichedRemote,
            manifest: enrichedRemote.manifest ?? local.manifest,
          })
        } catch (caught) {
          if (!isInspectActive()) return
          if (local === undefined) throw caught
          if (listed === undefined) {
            const owned = await callArkme<ArkmeExtensionCatalogPage>('extensions.my-list').catch(() => undefined)
            if (!isInspectActive()) return
            if (owned !== undefined) {
              onPublishedListLoaded?.(owned.items)
              listed = owned.items.find(item => item.extension_id === targetExtensionId)
            }
          }
          setDetail({ ...installedExtensionCatalogItem(local), ...(listed ?? {}), manifest: local.manifest })
        }
      }
    } catch (caught) {
      if (!isInspectActive()) return
      setDetailError(caught instanceof Error ? caught.message : String(caught))
    } finally {
      if (isInspectActive()) setDetailBusy(false)
    }
  }

  useEffect(() => {
    const normalized = normalizedInitialMarketplaceExtensionId(extensionId)
    if (normalized === undefined || openedInitialIdRef.current === normalized) return
    openedInitialIdRef.current = normalized
    void inspect(normalized)
  }, [extensionId])

  useEffect(() => {
    if (shareNotice === '') return
    const timer = window.setTimeout(() => { setShareNotice('') }, 1800)
    return () => { window.clearTimeout(timer) }
  }, [shareNotice])

  const detailModalOpen = detailRequestedExtensionId !== undefined || detail !== undefined

  useEffect(() => {
    if (!manageEscapeKey) return
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== 'Escape') return
      if (restartPrompt !== undefined && !restarting) setRestartPrompt(undefined)
      else if (authorCardOpen) setAuthorCardOpen(false)
      else if (detailModalOpen) closeDetail()
    }
    document.addEventListener('keydown', onKeyDown)
    return () => { document.removeEventListener('keydown', onKeyDown) }
  }, [manageEscapeKey, authorCardOpen, detailModalOpen, restartPrompt, restarting, closeOnDetailClose, onClose])

  useEffect(() => {
    if (!detailModalOpen || typeof document === 'undefined') return
    const previousOverflow = document.body.style.overflow
    document.body.style.overflow = 'hidden'
    const timer = window.setTimeout(() => { dialogRef.current?.focus() }, 0)
    return () => {
      window.clearTimeout(timer)
      document.body.style.overflow = previousOverflow
    }
  }, [detailModalOpen])

  useEffect(() => {
    if (installTask === undefined || installTask.done) return
    const controller = new AbortController()
    let timer: ReturnType<typeof setTimeout> | undefined
    const poll = async () => {
      try {
        const next = await callArkme<ArkmeExtensionInstallTaskSnapshot>('extensions.install.status', {
          taskId: installTask.taskId,
          sessionId: installTask.sessionId,
        }, controller.signal)
        setInstallTask(current => sameExtensionInstallTaskSnapshot(current, next) ? current : next)
        if (next.done) {
          const failureMessage = extensionInstallFailureMessage(next)
          if (failureMessage !== undefined) setInstallError(failureMessage)
          if (next.result?.restartRequired === true) {
            setRestartNotice('扩展已写入 DSH 插件列表，请手动重启 DSH 后生效。')
            setRestartPrompt({ extensionId: next.extensionId, kind: 'apply' })
          }
          if (next.phase !== 'failed' || next.result?.installed === true) {
            const auth = arkmeAuthStore.getSnapshot().auth
            const acctKey = auth?.status === 'authenticated' && auth.userId !== undefined ? `${auth.environment}:${auth.userId}` : undefined
            handleMiniAppInstalledOrGranted(next.extensionId, acctKey)
            const local = await callArkme<ArkmeInstalledExtensionView[]>('extensions.installed-list', undefined, controller.signal)
            acceptInstalled(local)
            if (local.find(item => item.extensionId === next.extensionId)?.unavailable !== undefined) {
              setRestartNotice('')
              setRestartPrompt({ extensionId: next.extensionId, kind: 'unavailable' })
            }
            onInstalledChanged?.()
          }
          return
        }
        timer = setTimeout(() => { void poll() }, 300)
      } catch (caught) {
        if ((caught as Error).name !== 'AbortError') {
          setInstallError(caught instanceof Error ? caught.message : String(caught))
        }
      }
    }
    timer = setTimeout(() => { void poll() }, 200)
    return () => { controller.abort(); if (timer !== undefined) clearTimeout(timer) }
  }, [installTask?.taskId])

  const runAudit = async (targetExtensionId: string) => {
    setAuditBusyExtensionId(targetExtensionId); setAuditError(''); setAuditResult(undefined)
    try {
      setAuditResult(await callArkme<ArkmeExtensionAuditResult>('extensions.audit.check', { extensionId: targetExtensionId }))
    } catch (caught) {
      setAuditError(caught instanceof Error ? caught.message : String(caught))
    } finally {
      setAuditBusyExtensionId(current => current === targetExtensionId ? undefined : current)
    }
  }

  const startInstall = async (target: { extensionId: string; version?: string }) => {
    if (arkmeAuthStore.getSnapshot().config?.hostPolicy?.capabilities.executableExtensionInstall === false) {
      setInstallError(tr('该功能仅在官网版本中可用。'))
      return
    }
    setActionBusyExtensionId(target.extensionId); setInstallError(''); setRestartNotice('')
    try {
      const preview = await callArkme<ArkmeExtensionInstallPreview>('extensions.install.preview', {
        extensionId: target.extensionId,
        ...(target.version === undefined ? {} : { version: target.version }),
      })
      const nativeWarning = extensionNativeInstallWarning(preview)
      if (nativeWarning !== undefined && !window.confirm(nativeWarning)) return
      const ownerId = extensionInstallOwnerId(currentSessionId, await hostInstance())
      if (ownerId === undefined) throw new Error('无法确认当前 DSH 实例，请刷新后重试。')
      setInstallTask(await callArkme<ArkmeExtensionInstallTaskSnapshot>('extensions.install.start', {
        extensionId: target.extensionId,
        ...(target.version === undefined ? {} : { version: target.version }),
        sessionId: ownerId,
      }))
    } catch (caught) {
      setInstallError(caught instanceof Error ? caught.message : String(caught))
    } finally {
      setActionBusyExtensionId(undefined)
    }
  }

  const controlInstall = async (operation: 'extensions.install.pause' | 'extensions.install.resume') => {
    if (installTask === undefined) return
    try {
      setInstallError('')
      setInstallTask(await callArkme<ArkmeExtensionInstallTaskSnapshot>(operation, {
        taskId: installTask.taskId,
        sessionId: installTask.sessionId,
      }))
    } catch (caught) {
      setInstallError(caught instanceof Error ? caught.message : String(caught))
    }
  }

  const uninstall = async (targetExtensionId: string) => {
    setActionBusyExtensionId(targetExtensionId); setInstallError(''); setRestartNotice('')
    try {
      const ownerId = extensionInstallOwnerId(currentSessionId, await hostInstance())
      if (ownerId === undefined) throw new Error('无法确认当前 DSH 实例，请刷新后重试。')
      const result = await callArkme<{ restart_required?: boolean }>('extensions.uninstall', {
        extensionId: targetExtensionId,
        sessionId: ownerId,
      })
      const auth = arkmeAuthStore.getSnapshot().auth
      const acctKey = auth?.status === 'authenticated' && auth.userId !== undefined ? `${auth.environment}:${auth.userId}` : undefined
      handleMiniAppUninstalled(targetExtensionId, acctKey)
      setInstalled(current => current.filter(item => item.extensionId !== targetExtensionId))
      setUninstallConfirmExtensionId(undefined)
      setUpdates(current => current.filter(item => item.extension_id !== targetExtensionId))
      setInstallTask(current => current?.extensionId === targetExtensionId ? undefined : current)
      onInstalledChanged?.()
      if (result.restart_required === true) {
        setRestartNotice('扩展已从 DSH 插件列表移除，请手动重启 DSH 完成卸载。')
        setRestartPrompt({ extensionId: targetExtensionId, kind: 'remove' })
      }
    } catch (caught) {
      setInstallError(caught instanceof Error ? caught.message : String(caught))
    } finally {
      setActionBusyExtensionId(undefined)
    }
  }

  const deletePublishedExtension = async (targetExtensionId: string) => {
    setActionBusyExtensionId(targetExtensionId); setInstallError(''); setRestartNotice('')
    try {
      const result = await callArkme<ArkmeExtensionCompleteDeleteResult>('extensions.delete', { extensionId: targetExtensionId })
      const auth = arkmeAuthStore.getSnapshot().auth
      const acctKey = auth?.status === 'authenticated' && auth.userId !== undefined ? `${auth.environment}:${auth.userId}` : undefined
      handleMiniAppUninstalled(targetExtensionId, acctKey)
      setInstalled(current => current.filter(item => item.extensionId !== targetExtensionId))
      setUpdates(current => current.filter(item => item.extension_id !== targetExtensionId))
      setInstallTask(current => current?.extensionId === targetExtensionId ? undefined : current)
      setUninstallConfirmExtensionId(undefined)
      setDeleteConfirmExtensionId(undefined)
      onExtensionDeleted?.(targetExtensionId, { restartRequired: result.restart_required === true })
      closeDetail()
      setRestartNotice(result.restart_required
        ? '扩展已完全删除；请手动重启 DSH，使当前进程卸载残留的 Client/原生能力。'
        : '扩展已完全删除；市集、本地安装、运行态和引用中均不再保留。')
    } catch (caught) {
      setInstallError(caught instanceof Error ? caught.message : String(caught))
    } finally {
      setActionBusyExtensionId(undefined)
    }
  }

  const toggleEnabled = async (targetExtensionId: string, enabled: boolean) => {
    setActionBusyExtensionId(targetExtensionId); setInstallError(''); setRestartNotice('')
    if (extensionEnableUnavailable(installed.find(item => item.extensionId === targetExtensionId), enabled)) {
      setRestartPrompt({ extensionId: targetExtensionId, kind: 'unavailable' })
      setActionBusyExtensionId(undefined)
      return
    }
    try {
      const result = await callArkme<ArkmeExtensionEnabledResult>('extensions.enabled.set', { extensionId: targetExtensionId, enabled })
      setInstalled(current => current.map(item => {
        if (item.extensionId !== targetExtensionId) return item
        const { unavailable: _unavailable, restartRequired: _restartRequired, ...retained } = item
        return {
          ...retained,
          enabled: result.enabled,
          active: result.active,
          ...(result.restart_required ? { restartRequired: true } : {}),
          ...(result.unavailable === undefined ? {} : { unavailable: result.unavailable }),
        }
      }))
      if (result.unavailable !== undefined) {
        setRestartNotice('')
        setRestartPrompt({ extensionId: targetExtensionId, kind: 'unavailable' })
      } else {
        setRestartNotice(result.message)
        if (result.restart_required) {
          promptedRestartExtensions.current.add(targetExtensionId)
          setRestartPrompt({ extensionId: targetExtensionId, kind: result.enabled ? 'apply' : 'disable' })
        }
      }
    } catch (caught) {
      setInstallError(caught instanceof Error ? caught.message : String(caught))
    } finally {
      setActionBusyExtensionId(undefined)
    }
  }

  const copyShareLink = async () => {
    if (detail?.share === undefined) return
    try {
      await navigator.clipboard.writeText(detail.share.url)
      setShareNotice('链接已复制')
    } catch {
      setShareNotice('复制失败，请重试')
    }
  }

  const openAuthorPrivateChat = async () => {
    if (detail?.owner_user_id === undefined || authorActionBusy) return
    setAuthorActionBusy(true); setAuthorActionError('')
    try {
      const result = await callArkme<ArkmeOpenPrivateChatResult>('chat.private.open', {
        peerUserId: detail.owner_user_id,
        displayName: extensionCommunityAuthor(detail).name,
      })
      onPrivateChatOpened?.(result.source)
      setAuthorCardOpen(false)
    } catch (caught) {
      setAuthorActionError(caught instanceof Error ? caught.message : String(caught))
    } finally {
      setAuthorActionBusy(false)
    }
  }

  const openAuthorWorld = () => {
    if (detail === undefined) return
    const target = extensionAuthorWorldTarget(detail)
    if (target === undefined) return
    setAuthorCardOpen(false)
    closeDetail(false)
    arkmeUi.showUserWorld(target)
  }

  const openAuthorExtensions = () => {
    if (detail?.owner_user_id === undefined || !Number.isSafeInteger(detail.owner_user_id) || detail.owner_user_id <= 0) return
    const authorName = extensionCommunityAuthor(detail).name
    if (onAuthorFilterSelected !== undefined) {
      onAuthorFilterSelected({ ownerUserId: detail.owner_user_id, ownerName: authorName })
      setAuthorCardOpen(false)
      closeDetail(false)
      return
    }
    setAuthorCardOpen(false)
    closeDetail(false)
    onClose?.()
    arkmeUi.showAuthorExtensions(detail.owner_user_id, authorName)
  }

  const openMiniAppExperience = async (targetExtensionId: string, shareUrl?: string) => {
    setInstallError('')
    setMiniAppOpeningId(targetExtensionId)
    try {
      const result = await openMiniAppInWindowOrFallback({
        extensionId: targetExtensionId,
        ...(shareUrl === undefined ? {} : { shareUrl }),
      })
      const auth = arkmeAuthStore.getSnapshot().auth
      const acctKey = auth?.status === 'authenticated' && auth.userId !== undefined ? `${auth.environment}:${auth.userId}` : undefined
      handleMiniAppInstalledOrGranted(targetExtensionId, acctKey)
      if (!result.reused) onMiniAppSessionOpened?.(result.session)
      if (result.mode === 'modal') {
        setMiniAppPlayer({ session: result.session, ...(shareUrl === undefined ? {} : { shareUrl }) })
      }
    } catch (err) {
      setInstallError(err instanceof Error ? err.message : '打开移动端小程序桌面体验失败')
    } finally {
      setMiniAppOpeningId(undefined)
    }
  }

  const launchArkoMiniAppUpgrade = (
    app: { extensionId: string; name: string; version?: string },
    capabilities: readonly MiniAppPlatformCapability[],
  ) => {
    const prompt = buildMiniAppCapabilityUpgradePrompt(app, capabilities, upgradeCapabilityFilter)
    const auth = arkmeAuthStore.getSnapshot().auth
    const userId = currentUserId ?? (auth?.status === 'authenticated' ? auth.userId : undefined)
    const draftKey = arkmeArkoComposerDraftKey(userId)
    if (draftKey !== undefined) {
      arkmeComposerDraftStore.setRichText(draftKey, prompt, [])
    }
    if (detailModalOpen) closeDetail(false)
    if (closeDialogOnUpgrade || !onAuthorFilterSelected) onClose?.()
    arkmeUi.showArkoWithPrefill(prompt)
  }

  const reloadAfterRestart = async (previous: string | undefined): Promise<void> => {
    if (previous === undefined || typeof window === 'undefined') return
    const deadline = Date.now() + 60_000
    while (Date.now() < deadline) {
      await new Promise(resolve => window.setTimeout(resolve, 300))
      const next = await hostInstance()
      if (next !== undefined && next !== previous && await extensionRestartPageReady(window.location.href)) {
        window.location.reload()
        return
      }
    }
    setRestarting(false)
    setInstallError('DSH 重启超时，请手动重启后刷新页面。')
  }

  const restartNow = async () => {
    if (restartPrompt === undefined || restartPrompt.kind === 'unavailable' || restarting) return
    setRestarting(true); setInstallError('')
    const previous = await hostInstance()
    if (restartPrompt.kind === 'apply' && typeof window !== 'undefined') {
      try { window.sessionStorage.setItem(PENDING_EXTENSION_RESTART_KEY, restartPrompt.extensionId) } catch { /* Reload fallback remains manual. */ }
    }
    try {
      await callArkme('extensions.restart', { extensionId: restartPrompt.extensionId })
      setRestartNotice('DSH 正在重启，完成后页面会自动刷新。')
      await reloadAfterRestart(previous)
    } catch (caught) {
      if (restartPrompt.kind === 'apply' && typeof window !== 'undefined') {
        try { window.sessionStorage.removeItem(PENDING_EXTENSION_RESTART_KEY) } catch { /* Best-effort UI marker cleanup. */ }
      }
      setRestarting(false)
      setInstallError(caught instanceof Error ? caught.message : String(caught))
    }
  }

  const matchedMiniAppDetail = detail !== undefined && miniAppDetail?.extension_id === detail.extension_id
    ? miniAppDetail
    : undefined

  const isMiniAppManageScopeActive = (detailSeq: number, targetExtensionId: string): boolean => (
    mountedRef.current
    && miniAppDetailSeqRef.current === detailSeq
    && detailExtensionIdRef.current === targetExtensionId
  )

  const saveMiniAppMetadata = async (input: { extensionId: string; name: string; description: string }) => {
    if (miniAppManageBusy) return
    const detailSeq = miniAppDetailSeqRef.current
    const opSeq = ++miniAppManageOpSeqRef.current
    setMiniAppManageBusy(true)
    setMiniAppManageError('')
    setMiniAppManageNotice('')
    try {
      const currentVis = (miniAppDetail?.extension_id === input.extensionId ? miniAppDetail.visibility : undefined)
        ?? (detail?.extension_id === input.extensionId ? detail.visibility : undefined)
      await callArkme('miniapps.metadata.update', {
        extensionId: input.extensionId,
        name: input.name,
        description: input.description,
        ...(currentVis === 'private' || currentVis === 'team' || currentVis === 'public' ? { visibility: currentVis } : {}),
        clientMutationId: crypto.randomUUID(),
      })
      if (!isMiniAppManageScopeActive(detailSeq, input.extensionId)) return
      setDetail(prev => prev && prev.extension_id === input.extensionId
        ? { ...prev, name: input.name, description: input.description }
        : prev)
      setMiniAppDetail(prev => prev && prev.extension_id === input.extensionId
        ? { ...prev, name: input.name, description: input.description }
        : prev)
      setMiniAppManageNotice(tr('已保存修改'))
    } catch (err) {
      if (!isMiniAppManageScopeActive(detailSeq, input.extensionId)) return
      setMiniAppManageError(err instanceof Error ? err.message : tr('保存失败'))
    } finally {
      if (mountedRef.current && miniAppManageOpSeqRef.current === opSeq) {
        setMiniAppManageBusy(false)
      }
    }
  }

  const regenerateMiniAppIcon = async (targetExtensionId: string) => {
    if (miniAppManageBusy) return
    const detailSeq = miniAppDetailSeqRef.current
    const opSeq = ++miniAppManageOpSeqRef.current
    setMiniAppManageBusy(true)
    setMiniAppManageError('')
    setMiniAppManageNotice('')
    try {
      await callArkme('miniapps.icon.regenerate', { extensionId: targetExtensionId })
      if (!isMiniAppManageScopeActive(detailSeq, targetExtensionId)) return
      setMiniAppManageNotice(tr('已提交 AI 重新生成图标，稍后将自动更新'))
    } catch (err) {
      if (!isMiniAppManageScopeActive(detailSeq, targetExtensionId)) return
      setMiniAppManageError(err instanceof Error ? err.message : tr('重新生成图标失败'))
    } finally {
      if (mountedRef.current && miniAppManageOpSeqRef.current === opSeq) {
        setMiniAppManageBusy(false)
      }
    }
  }

  const publishMiniAppPublicFromDetail = async (targetExtensionId: string, options?: { useDraft?: boolean }) => {
    if (miniAppManageBusy) return
    const detailSeq = miniAppDetailSeqRef.current
    const opSeq = ++miniAppManageOpSeqRef.current
    const scopedMiniApp = miniAppDetail?.extension_id === targetExtensionId ? miniAppDetail : undefined
    const scopedDetail = detail?.extension_id === targetExtensionId ? detail : undefined
    setMiniAppManageBusy(true)
    setMiniAppManageError('')
    setMiniAppManageNotice('')
    try {
      const targetVersion = (
        options?.useDraft
          ? (scopedMiniApp?.latest_draft_version || scopedMiniApp?.latest_version || scopedDetail?.version || scopedDetail?.latest_stable_version || '')
          : (scopedMiniApp?.latest_version || scopedDetail?.version || scopedDetail?.latest_stable_version || scopedMiniApp?.latest_draft_version || '')
      ).trim()
      const res = await callArkme<{ published?: boolean; audit_status?: string; audit_reason?: string }>('miniapps.visibility.publish', {
        extensionId: targetExtensionId,
        ...(targetVersion !== '' ? { version: targetVersion } : {}),
      })
      if (!isMiniAppManageScopeActive(detailSeq, targetExtensionId)) return
      if (res?.audit_status === 'rejected') {
        setMiniAppManageError(res.audit_reason || tr('安全审核未通过'))
        return
      }
      setMiniAppManageNotice(res?.published ? tr('已公开上架') : tr('已提交公开审核'))
      const refreshed = await callArkme<ArkmeMiniAppDetailView>('miniapps.detail', { extensionId: targetExtensionId }).catch(() => undefined)
      if (refreshed && refreshed.extension_id === targetExtensionId && isMiniAppManageScopeActive(detailSeq, targetExtensionId)) {
        setMiniAppDetail(refreshed)
        setDetail(prev => prev && prev.extension_id === targetExtensionId
          ? {
            ...prev,
            ...(refreshed.visibility !== 'system' ? { visibility: refreshed.visibility } : {}),
            ...(refreshed.status ? { status: refreshed.status as NonNullable<ArkmeExtensionCatalogItem['status']> } : {}),
          }
          : prev)
      }
    } catch (err) {
      if (!isMiniAppManageScopeActive(detailSeq, targetExtensionId)) return
      setMiniAppManageError(err instanceof Error ? err.message : tr('公开上架失败'))
    } finally {
      if (mountedRef.current && miniAppManageOpSeqRef.current === opSeq) {
        setMiniAppManageBusy(false)
      }
    }
  }

  const unpublishMiniAppFromDetail = async (targetExtensionId: string) => {
    if (miniAppManageBusy) return
    const detailSeq = miniAppDetailSeqRef.current
    const opSeq = ++miniAppManageOpSeqRef.current
    const scopedMiniApp = miniAppDetail?.extension_id === targetExtensionId ? miniAppDetail : undefined
    setMiniAppManageBusy(true)
    setMiniAppManageError('')
    setMiniAppManageNotice('')
    try {
      await callArkme('miniapps.visibility.unpublish', { extensionId: targetExtensionId })
      if (!isMiniAppManageScopeActive(detailSeq, targetExtensionId)) return
      setMiniAppManageNotice(scopedMiniApp?.ownership_type === 'team' ? tr('已下架并保留团队归属') : tr('已下架为仅自己可见'))
      const refreshed = await callArkme<ArkmeMiniAppDetailView>('miniapps.detail', { extensionId: targetExtensionId }).catch(() => undefined)
      if (refreshed && refreshed.extension_id === targetExtensionId && isMiniAppManageScopeActive(detailSeq, targetExtensionId)) {
        setMiniAppDetail(refreshed)
        setDetail(prev => prev && prev.extension_id === targetExtensionId
          ? {
            ...prev,
            ...(refreshed.visibility !== 'system' ? { visibility: refreshed.visibility } : {}),
            ...(refreshed.status ? { status: refreshed.status as NonNullable<ArkmeExtensionCatalogItem['status']> } : {}),
          }
          : prev)
      }
    } catch (err) {
      if (!isMiniAppManageScopeActive(detailSeq, targetExtensionId)) return
      setMiniAppManageError(err instanceof Error ? err.message : tr('下架失败'))
    } finally {
      if (mountedRef.current && miniAppManageOpSeqRef.current === opSeq) {
        setMiniAppManageBusy(false)
      }
    }
  }

  const trashMiniAppFromDetail = async (targetExtensionId: string) => {
    if (miniAppManageBusy) return
    const detailSeq = miniAppDetailSeqRef.current
    const opSeq = ++miniAppManageOpSeqRef.current
    setMiniAppManageBusy(true)
    setMiniAppManageError('')
    setMiniAppManageNotice('')
    try {
      await callArkme('miniapps.trash', { extensionId: targetExtensionId })
      if (!isMiniAppManageScopeActive(detailSeq, targetExtensionId)) return
      setMiniAppManageNotice(tr('已移入回收站（30 天内可恢复）'))
      const refreshed = await callArkme<ArkmeMiniAppDetailView>('miniapps.detail', { extensionId: targetExtensionId }).catch(() => undefined)
      if (refreshed && refreshed.extension_id === targetExtensionId && isMiniAppManageScopeActive(detailSeq, targetExtensionId)) {
        setMiniAppDetail(refreshed)
      }
    } catch (err) {
      if (!isMiniAppManageScopeActive(detailSeq, targetExtensionId)) return
      setMiniAppManageError(err instanceof Error ? err.message : tr('移入回收站失败'))
    } finally {
      if (mountedRef.current && miniAppManageOpSeqRef.current === opSeq) {
        setMiniAppManageBusy(false)
      }
    }
  }

  const restoreMiniAppFromDetail = async (targetExtensionId: string) => {
    if (miniAppManageBusy) return
    const detailSeq = miniAppDetailSeqRef.current
    const opSeq = ++miniAppManageOpSeqRef.current
    setMiniAppManageBusy(true)
    setMiniAppManageError('')
    setMiniAppManageNotice('')
    try {
      await callArkme('miniapps.trash.restore', { extensionId: targetExtensionId })
      if (!isMiniAppManageScopeActive(detailSeq, targetExtensionId)) return
      setMiniAppManageNotice(tr('已从回收站恢复'))
      const refreshed = await callArkme<ArkmeMiniAppDetailView>('miniapps.detail', { extensionId: targetExtensionId }).catch(() => undefined)
      if (refreshed && refreshed.extension_id === targetExtensionId && isMiniAppManageScopeActive(detailSeq, targetExtensionId)) {
        setMiniAppDetail(refreshed)
      }
    } catch (err) {
      if (!isMiniAppManageScopeActive(detailSeq, targetExtensionId)) return
      setMiniAppManageError(err instanceof Error ? err.message : tr('恢复失败'))
    } finally {
      if (mountedRef.current && miniAppManageOpSeqRef.current === opSeq) {
        setMiniAppManageBusy(false)
      }
    }
  }

  const detailInstalled = detail === undefined ? undefined : installed.find(item => item.extensionId === detail.extension_id)
  const detailUpdate = detail === undefined ? undefined : updates.find(item => item.extension_id === detail.extension_id)
  const detailTask = installTask?.extensionId === detail?.extension_id ? installTask : undefined
  const matchesCallerOwnedDetail = allowDeleteOwnedDetail === true
    && detail !== undefined
    && detail.extension_id === normalizedInitialMarketplaceExtensionId(extensionId)
    && (detail.owner_user_id === undefined || currentUserId === undefined || detail.owner_user_id === currentUserId)
  const ownedByList = detail !== undefined && isExtensionOwned?.(detail.extension_id) === true
  const canDeleteDetail = detail !== undefined && isOwned && (ownedByList || matchesCallerOwnedDetail)
  const isTeamOwnedMiniApp = detail !== undefined && isMiniAppArtifact(detail) && (
    matchedMiniAppDetail?.ownership_type === 'team'
    || matchedMiniAppDetail?.publisher_type === 'team'
    || detail.publisher_type === 'team'
  )
  const canUpgradeWithArko = detail !== undefined && (
    isMiniAppArtifact(detail)
      ? (isTeamOwnedMiniApp
        ? Boolean(matchedMiniAppDetail && (matchedMiniAppDetail.can_push_draft || matchedMiniAppDetail.can_customize || matchedMiniAppDetail.can_manage_team))
        : (matchedMiniAppDetail !== undefined
          ? Boolean(matchedMiniAppDetail.can_push_draft || matchedMiniAppDetail.can_customize || matchedMiniAppDetail.is_owner)
          : (isOwned || ownedByList || (currentUserId !== undefined && detail.owner_user_id === currentUserId))))
      : (isOwned || ownedByList || (currentUserId !== undefined && detail.owner_user_id === currentUserId))
  )

  const modalViewProps: ArkmeExtensionDetailModalViewProps = {
    dialogRef,
    detail,
    detailRequestedExtensionId,
    detailBusy,
    detailError,
    miniAppDetail: matchedMiniAppDetail,
    miniAppManageBusy,
    miniAppManageNotice,
    miniAppManageError,
    onMiniAppSaveMetadata: input => { void saveMiniAppMetadata(input) },
    onMiniAppRegenerateIcon: targetId => { void regenerateMiniAppIcon(targetId) },
    onMiniAppPublishPublic: (targetId, options) => { void publishMiniAppPublicFromDetail(targetId, options) },
    onMiniAppUnpublish: targetId => { void unpublishMiniAppFromDetail(targetId) },
    onMiniAppTrash: targetId => { void trashMiniAppFromDetail(targetId) },
    onMiniAppRestore: targetId => { void restoreMiniAppFromDetail(targetId) },
    detailInstalled,
    detailUpdate,
    detailTask,
    actionBusyExtensionId,
    miniAppOpeningId,
    installError,
    restartNotice,
    shareNotice,
    auditBusyExtensionId,
    auditResult,
    auditError,
    authorCardOpen,
    authorActionBusy,
    authorActionError,
    uninstallConfirmExtensionId,
    deleteConfirmExtensionId,
    isMineTab: isOwned,
    canDeleteDetail,
    deleteOwnedBlockedReason,
    canUpgradeWithArko,
    currentUserId,
    currentUserAvatarRef,
    onClose: () => { closeDetail() },
    onCopyShareLink: () => { setShareNotice(''); void copyShareLink() },
    onRetryInspect: targetId => { void inspect(targetId) },
    onOpenMiniAppExperience: (targetId, shareUrl) => { void openMiniAppExperience(targetId, shareUrl) },
    onStartInstall: target => { void startInstall(target) },
    onPauseInstall: () => { void controlInstall('extensions.install.pause') },
    onResumeInstall: () => { void controlInstall('extensions.install.resume') },
    onToggleEnabled: (targetId, enabled) => { void toggleEnabled(targetId, enabled) },
    onToggleAuthorCard: () => { setAuthorCardOpen(value => !value); setAuthorActionError('') },
    onAuthorPrivateChat: () => { void openAuthorPrivateChat() },
    onAuthorOtherExtensions: openAuthorExtensions,
    onAuthorWorld: openAuthorWorld,
    onRunAudit: targetId => { void runAudit(targetId) },
    onUpgradeWithArko: launchArkoMiniAppUpgrade,
    onRequestUninstall: setUninstallConfirmExtensionId,
    onConfirmUninstall: targetId => { void uninstall(targetId) },
    onRequestDelete: setDeleteConfirmExtensionId,
    onConfirmDelete: targetId => { void deletePublishedExtension(targetId) },
  }

  return {
    detail, setDetail, detailRequestedExtensionId, setDetailRequestedExtensionId,
    detailBusy, setDetailBusy, detailError, setDetailError, detailModalOpen,
    installed, setInstalled, updates, setUpdates,
    installTask, setInstallTask, actionBusyExtensionId, setActionBusyExtensionId,
    installError, setInstallError, restartNotice, setRestartNotice,
    restartPrompt, setRestartPrompt, restarting,
    authorCardOpen, setAuthorCardOpen, shareNotice, setShareNotice,
    miniAppPlayer, setMiniAppPlayer, miniAppOpeningId, setMiniAppOpeningId,
    acceptInstalled, closeDetail, resetDetailSelection, openDetailDirectly,
    inspect, startInstall, controlInstall, uninstall, deletePublishedExtension,
    toggleEnabled, copyShareLink, openMiniAppExperience, launchArkoMiniAppUpgrade,
    restartNow, modalViewProps,
  }
}

export interface ArkmeExtensionDetailModalProps {
  extensionId: string
  isOwned?: boolean | undefined
  allowDeleteOwnedDetail?: boolean | undefined
  deleteOwnedBlockedReason?: string | undefined
  closeOnDetailClose?: boolean | undefined
  currentSessionId?: string | undefined
  currentUserId?: number | undefined
  currentUserAvatarRef?: string | undefined
  onPrivateChatOpened?: ((source: ArkmeSourceItem) => void) | undefined
  onExtensionDeleted?: ((extensionId: string, result: { restartRequired: boolean }) => void) | undefined
  onClose?: (() => void) | undefined
}

/**
 * Lightweight standalone extension/mini-app detail modal used by the Unified Market
 * without importing the legacy ArkmeMarketplace module.
 */
export function ArkmeExtensionDetailModal(props: ArkmeExtensionDetailModalProps) {
  useArkmeLocale()
  const ctrl = useExtensionDetailController(props)
  const content = <>
    {ctrl.detailModalOpen && <ArkmeExtensionDetailModalView {...ctrl.modalViewProps} />}
    {ctrl.restartPrompt !== undefined && <ArkmeExtensionRestartDialog
      kind={ctrl.restartPrompt.kind}
      restarting={ctrl.restarting}
      onLater={() => { ctrl.setRestartPrompt(undefined) }}
      onRestart={() => { void ctrl.restartNow() }}
    />}
    {ctrl.miniAppPlayer !== undefined && <ArkmeMiniAppPlayerModal
      session={ctrl.miniAppPlayer.session}
      {...(ctrl.miniAppPlayer.shareUrl === undefined ? {} : { shareUrl: ctrl.miniAppPlayer.shareUrl })}
      onClose={() => { ctrl.setMiniAppPlayer(undefined) }}
    />}
  </>
  return typeof document === 'undefined' ? content : createPortal(content, document.body)
}
