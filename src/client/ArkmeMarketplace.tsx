// PARITY_SPEC: docs/feature-parity/desktop-dsh-login-path-and-miniapp-ux.md (跨端对齐必读：扩展时间展示与发布审核异常态直出)
// PARITY_SPEC: docs/feature-parity/miniapp-capability-compat.md (跨端对齐必读：我的扩展能力兼容升级汇总、卡片徽标与一键 Arko 升级)
// PARITY_SPEC: docs/feature-parity/unified-market-desktop.md (跨端对齐必读：桌面端统一市集、4类作品回流与老DSH插件强隔离)
import { arkmeAuthStore } from './auth-store.js'
import { arkmeArkoComposerDraftKey, arkmeComposerDraftStore } from './composer-draft-store.js'
import { tr, useArkmeLocale } from './locale.js'
import { useEffect, useRef, useState, type CSSProperties } from 'react'
import { createPortal } from 'react-dom'
import { MagnifyingGlass } from '@phosphor-icons/react/dist/icons/MagnifyingGlass'
import type {
  ArkmeExtensionCatalogItem, ArkmeExtensionCatalogPage, ArkmeExtensionClassificationPage,
  ArkmeExtensionClassificationStatus, ArkmeExtensionClassificationTree,
  ArkmeExtensionInstallPreview, ArkmeExtensionInstallTaskSnapshot,
  ArkmeExtensionCompleteDeleteResult, ArkmeExtensionEnabledResult, ArkmeExtensionPublishResult, ArkmeExtensionUpdateResolution,
  ArkmeInstalledExtensionView, ArkmeSharedExtensionDetail, ArkmeExtensionAuditResult,
  MiniAppPendingCapabilityUpgradeSummary, MiniAppPlatformCapability,
} from '../extensions/types.js'
import type { ArkmeDesktopQuarantineStatus } from '../extensions/desktop-quarantine.js'
import {
  mergeFreshCapabilityCompat,
  resolvePendingCapabilityDetails,
} from '../extensions/types.js'
import type { ArkmeOpenPrivateChatResult, ArkmeSourceItem } from '../types.js'
import type { ArkmeMyExtensionItem, ArkmeMyExtensionPage } from '../extensions/owned-types.js'
import { ArkmeCloseButton } from './ArkmeCloseButton.js'
import { ArkmeExtensionIcon } from './ArkmeExtensionIcon.js'
import { ArkmeExtensionAvatar } from './ArkmeExtensionAvatar.js'
import { ArkmeExtensionPublishDialog, type ArkmeExtensionPublishFormValue } from './ArkmeExtensionPublishDialog.js'
import { ArkmeExtensionEditDialog, type ArkmeExtensionEditFormValue } from './ArkmeExtensionEditDialog.js'
import { ArkmeMiniAppPlayerModal } from './ArkmeMiniAppPlayerModal.js'
import { openMiniAppInWindowOrFallback, openPreloadedMiniAppSessionInWindowOrFallback } from './miniapp-window.js'
import { handleMiniAppInstalledOrGranted, handleMiniAppUninstalled } from './common-groups-miniapp-config.js'
import { ArkmeStickerMarketModal } from './ArkmeStickerMarketModal.js'
import { arkmeStickerPackStore } from './sticker-pack-store.js'
import type { DesktopMiniAppSessionSummary } from '../miniapps/desktop-runtime.js'
import {
  applyEditedMyExtension, nextExtensionEditMutation, saveExtensionEdit, type ExtensionEditMutation,
} from './extension-edit-flow.js'
import { extensionRatingLabel } from './ArkmeExtensionReviews.js'
import { ArkmeSharedExtensionDetail as SharedExtensionDetailView } from './ArkmeSharedExtensionDetail.js'
import {
  ARKME_EXTENSION_BRAND_GREEN,
  ARKME_EXTENSION_DETAIL_MODAL_MAX_HEIGHT,
  ARKME_EXTENSION_DETAIL_MODAL_MAX_WIDTH,
  ARKME_EXTENSION_MARKETPLACE_PAGE_SIZE,
  PENDING_EXTENSION_RESTART_KEY,
  actionableExtensionUpdates,
  appendExtensionDiscoverPage,
  buildMiniAppCapabilityUpgradePrompt,
  displayExtensionVersion,
  extensionCatalogAction,
  extensionDetailHasPreviews,
  extensionDirectInstallTarget,
  extensionEnableUnavailable,
  extensionEnabledLabel,
  extensionInstallFailureMessage,
  extensionInstallOwnerId,
  extensionInstallPercent,
  extensionNativeInstallWarning,
  extensionRestartPageReady,
  extensionScopeLabel,
  extensionTabLoadMode,
  extensionTabSelection,
  extensionUpdateCardStatus,
  extensionVersionLabel,
  formatExtensionBytes,
  installedExtensionCatalogItem,
  isMiniAppArtifact,
  mergeExtensionDiscoverItems,
  mergeInstalledExtensionCatalogItem,
  normalizedInitialMarketplaceExtensionId,
  sameExtensionInstallTaskSnapshot,
  type MarketplaceAuthorFilter,
} from './extension-market-model.js'
import {
  ARKME_EXTENSION_PRIMARY_ACTION_BG,
  ARKME_EXTENSION_PRIMARY_ACTION_FG,
  ARKME_EXTENSION_RESTART_SURFACE,
  ArkmeExtensionAuditAction,
  ArkmeExtensionAuditFeedback,
  ArkmeExtensionAuthorIdentity,
  ArkmeExtensionAuthorPopover,
  ArkmeExtensionAuthorTrigger,
  ArkmeExtensionDetailHeader,
  ArkmeExtensionDetailMetrics,
  ArkmeExtensionDetailModal,
  ArkmeExtensionDetailModalView,
  ArkmeExtensionManifestDetails,
  ArkmeExtensionRestartDialog,
  ArkmeExtensionToggle,
  ArkmeMiniAppPlatformCapabilitiesSection,
  InstallLoadingButton,
  LoadingIcon,
  extensionDetailStyles,
  useExtensionDetailController,
  executeExtensionShareAuthorAction,
  extensionAuthorLabel,
  extensionAuthorWorldTarget,
  extensionCommunityAuthor,
  extensionDetailMetricLabels,
  extensionGithubProfileUrl,
  formatCompactCount,
  formatExtensionTimeMeta,
  formatMarketplaceDate,
  formatMarketplaceDateTime,
  publishAlertStyle,
  publishToneBadgeStyle,
} from './ArkmeExtensionDetailModal.js'
import { callArkme } from './api.js'
import { parseArkmeDesktopQuarantineStatus } from './desktop-quarantine-status.js'
import { resolveExtensionSharePresentation, type ExtensionSharePresentation } from './extension-share-presentation.js'
import type { ArkmeExtensionShareAction } from './extension-share-deeplink.js'
import { createArkmeSdk } from '../sdk/index.js'
import { ArkmeExtensionPublishHistory } from './ArkmeExtensionPublishHistory.js'
import {
  myExtensionBadges, myExtensionPrimaryAction, myExtensionWarningText, nextExtensionPublishMutation,
  resolveMyExtensionPublishHealth,
  type ExtensionPublishMutation,
} from './my-extension-model.js'
import { arkmeTheme } from './arkme-theme.js'
import { arkmeUi, type ArkmeMarketplaceNavigationIntent } from './ui-controller.js'
import {
  DEFAULT_MARKETPLACE_SORT, readMarketplaceSortPreference, writeMarketplaceSortPreference,
  type MarketplaceSort,
} from './marketplace-sort-preference.js'

export {
  ARKME_EXTENSION_BRAND_GREEN,
  ARKME_EXTENSION_DETAIL_MODAL_MAX_HEIGHT,
  ARKME_EXTENSION_DETAIL_MODAL_MAX_WIDTH,
  ARKME_EXTENSION_MARKETPLACE_PAGE_SIZE,
  ARKME_EXTENSION_PRIMARY_ACTION_BG,
  ARKME_EXTENSION_PRIMARY_ACTION_FG,
  ARKME_EXTENSION_RESTART_SURFACE,
  ArkmeExtensionAuditAction,
  ArkmeExtensionAuditFeedback,
  ArkmeExtensionAuthorIdentity,
  ArkmeExtensionAuthorPopover,
  ArkmeExtensionAuthorTrigger,
  ArkmeExtensionDetailHeader,
  ArkmeExtensionDetailMetrics,
  ArkmeExtensionDetailModal,
  ArkmeExtensionManifestDetails,
  ArkmeExtensionRestartDialog,
  ArkmeExtensionToggle,
  ArkmeMiniAppPlatformCapabilitiesSection,
  actionableExtensionUpdates,
  buildMiniAppCapabilityUpgradePrompt,
  executeExtensionShareAuthorAction,
  extensionAuthorLabel,
  extensionAuthorWorldTarget,
  extensionCatalogAction,
  extensionCommunityAuthor,
  extensionDetailHasPreviews,
  extensionDetailMetricLabels,
  extensionDirectInstallTarget,
  extensionEnableUnavailable,
  extensionEnabledLabel,
  extensionGithubProfileUrl,
  extensionInstallFailureMessage,
  extensionInstallOwnerId,
  extensionInstallPercent,
  extensionNativeInstallWarning,
  extensionRestartPageReady,
  extensionScopeLabel,
  extensionTabLoadMode,
  extensionUpdateCardStatus,
  extensionVersionLabel,
  formatCompactCount,
  formatExtensionBytes,
  formatExtensionTimeMeta,
  formatMarketplaceDate,
  formatMarketplaceDateTime,
  installedExtensionCatalogItem,
  isMiniAppArtifact,
  mergeInstalledExtensionCatalogItem,
  sameExtensionInstallTaskSnapshot,
  type MarketplaceAuthorFilter,
}

type Tab = 'discover' | 'installed' | 'mine' | 'updates'
const extensionSdk = createArkmeSdk()
const colors = {
  text: arkmeTheme.text,
  secondary: arkmeTheme.secondary,
  caption: arkmeTheme.caption,
  border: arkmeTheme.borderSoft,
  accent: arkmeTheme.accent,
  accentSoft: arkmeTheme.accentSoft,
  surface: arkmeTheme.layer2,
  subtle: arkmeTheme.subtle,
  hover: arkmeTheme.hover,
  warning: arkmeTheme.warning,
  danger: arkmeTheme.danger,
}

const styles: Record<string, CSSProperties> = {
  ...extensionDetailStyles,
  backdrop: {
    position: 'fixed', zIndex: 90, inset: 0, display: 'grid', placeItems: 'center', padding: 32,
    boxSizing: 'border-box', background: 'var(--dsw-alias-bg-mask-1, rgba(17, 24, 39, .20))',
    backdropFilter: 'blur(3px)', WebkitBackdropFilter: 'blur(3px)',
  },
  dialog: {
    position: 'relative',
    width: 'min(860px, calc(100vw - 64px))', height: 'min(680px, calc(100vh - 64px))',
    minWidth: 0, minHeight: 0, overflow: 'hidden', boxSizing: 'border-box',
    border: `1px solid ${colors.border}`, borderRadius: 18, background: colors.surface,
    boxShadow: '0 28px 80px rgba(20, 24, 31, .22), 0 4px 18px rgba(20, 24, 31, .08)',
  },
  pageBackdrop: { width: '100%', height: '100%', minWidth: 0, minHeight: 0, overflow: 'hidden' },
  pageDialog: {
    width: '100%', height: '100%', minWidth: 0, minHeight: 0, overflow: 'hidden', boxSizing: 'border-box',
    background: arkmeTheme.base,
  },
  shell: {
    width: '100%', height: '100%', minHeight: 0, display: 'flex', flexDirection: 'column',
    background: colors.surface, color: colors.text, fontFamily: 'var(--dsw-font-family, inherit)',
  },
  pageShell: { background: arkmeTheme.base },
  header: {
    height: 58, flex: 'none', display: 'flex', alignItems: 'center', gap: 8,
    padding: '0 20px', boxSizing: 'border-box',
  },
  iconButton: {
    width: 30, height: 30, flex: 'none', display: 'grid', placeItems: 'center', padding: 0,
    border: 0, borderRadius: 8, background: 'transparent', color: colors.text, cursor: 'pointer',
  },
  title: { flex: 1, minWidth: 0, margin: 0, fontSize: 17, lineHeight: '24px', fontWeight: 600 },
  tabs: {
    height: 40, flex: 'none', display: 'flex', alignItems: 'stretch', padding: '0 22px',
    boxSizing: 'border-box',
  },
  tab: {
    minWidth: 0, flex: 1, position: 'relative', display: 'inline-flex', alignItems: 'center',
    justifyContent: 'center', gap: 4, padding: '0 2px', border: 0, outline: 0,
    background: 'transparent', color: colors.secondary, font: 'inherit', fontSize: 12,
    whiteSpace: 'nowrap', cursor: 'pointer',
  },
  activeTab: { color: colors.accent, fontWeight: 600 },
  tabLabel: {
    height: '100%', display: 'inline-flex', alignItems: 'center', gap: 4, padding: '0 4px',
    boxSizing: 'border-box',
  },
  activeTabLabel: { borderBottom: `2px solid ${colors.accent}` },
  count: {
    minWidth: 16, height: 16, display: 'inline-flex', alignItems: 'center', justifyContent: 'center',
    padding: '0 4px', boxSizing: 'border-box', borderRadius: 999, background: colors.accentSoft,
    color: colors.accent, fontSize: 9, fontWeight: 650,
  },
  list: { minHeight: 0, flex: 1, overflowY: 'auto', padding: '8px 22px 22px', boxSizing: 'border-box' },
  marketPageHeader: {
    height: 64, flex: 'none', display: 'flex', alignItems: 'center', gap: 34, padding: '0 64px 0 32px',
    boxSizing: 'border-box', borderBottom: `1px solid ${colors.border}`,
  },
  marketPageTitle: { margin: 0, flex: 'none', color: colors.text, fontSize: 18, lineHeight: '26px', fontWeight: 650 },
  marketPageTabs: {
    height: '100%', minWidth: 0, display: 'flex', alignItems: 'center', gap: 8,
  },
  marketPageTab: {
    minWidth: 0, height: 30, flex: 'none', display: 'inline-flex', alignItems: 'center',
    justifyContent: 'center', padding: '0 12px', border: 0, borderRadius: 8, outline: 0,
    background: 'transparent', color: colors.secondary, font: 'inherit', fontSize: 12,
    whiteSpace: 'nowrap', cursor: 'pointer', transition: 'background-color .15s ease, color .15s ease',
  },
  marketPageActiveNav: { background: colors.subtle, color: colors.text, fontWeight: 600 },
  marketPageNavLabel: { display: 'inline-flex', alignItems: 'center', gap: 6 },
  marketPageNavCount: { background: colors.hover, color: colors.caption },
  marketplaceToolbar: {
    flex: 'none', display: 'flex', alignItems: 'center', gap: 12, flexWrap: 'wrap',
    padding: '14px 32px', boxSizing: 'border-box', borderBottom: `1px solid ${colors.border}`,
  },
  searchBox: {
    height: 40, flex: '1 1 360px', minWidth: 220, maxWidth: 680, boxSizing: 'border-box', padding: '0 14px',
    border: `1px solid ${colors.border}`, borderRadius: 10, outline: 0,
    background: colors.subtle, color: colors.text, font: 'inherit', fontSize: 13,
  },
  discoverControls: { display: 'flex', alignItems: 'center', justifyContent: 'flex-end', gap: 8, minWidth: 0, marginLeft: 'auto' },
  marketplaceAuthorFilter: {
    height: 28, maxWidth: '100%', display: 'inline-flex', alignItems: 'center', gap: 6,
    padding: '0 9px', border: `1px solid ${colors.border}`, borderRadius: 999,
    background: colors.subtle, color: colors.text, fontSize: 12, lineHeight: '18px',
  },
  marketplaceAuthorFilterLabel: { overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' },
  marketplaceAuthorFilterClear: {
    width: 18, height: 18, display: 'grid', placeItems: 'center', padding: 0, border: 0,
    borderRadius: 999, background: 'transparent', color: colors.secondary, font: 'inherit', cursor: 'pointer',
  },
  marketplaceMenuRoot: { position: 'relative', flex: 'none' },
  marketplaceMenuButton: {
    height: 40, display: 'inline-flex', alignItems: 'center', justifyContent: 'space-between', gap: 8,
    minWidth: 118, padding: '0 12px', border: `1px solid ${colors.border}`, borderRadius: 10,
    background: colors.surface, color: colors.text, font: 'inherit', fontSize: 12, cursor: 'pointer',
  },
  marketplaceMenu: {
    position: 'absolute', zIndex: 20, top: 46, right: 0, width: 190, maxHeight: 320,
    display: 'flex', flexDirection: 'column', overflow: 'hidden',
    boxSizing: 'border-box', border: `1px solid ${colors.border}`, borderRadius: 12,
    background: colors.surface, boxShadow: '0 12px 32px rgba(20, 24, 31, .16)',
  },
  marketplaceMenuSearchWrap: { flex: 'none', padding: 6, borderBottom: `1px solid ${colors.border}` },
  marketplaceMenuSearch: {
    width: '100%', height: 34, boxSizing: 'border-box', padding: '0 10px',
    border: `1px solid ${colors.border}`, borderRadius: 8, outline: 0,
    background: colors.subtle, color: colors.text, font: 'inherit', fontSize: 12,
  },
  marketplaceMenuList: {
    minHeight: 0, overflowY: 'auto', overscrollBehavior: 'contain', padding: 6,
  },
  marketplaceMenuOption: {
    width: '100%', minHeight: 36, display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 10,
    padding: '0 10px', border: 0, borderRadius: 8, background: 'transparent',
    color: colors.text, textAlign: 'left', font: 'inherit', fontSize: 12, cursor: 'pointer',
  },
  marketplaceMenuHint: {
    margin: '4px 4px 2px', padding: '8px 7px 4px', borderTop: `1px solid ${colors.border}`,
    color: colors.caption, fontSize: 10, lineHeight: '16px',
  },
  marketplaceMenuEmpty: {
    minHeight: 72, display: 'grid', placeItems: 'center', padding: '10px 12px', boxSizing: 'border-box',
    color: colors.caption, fontSize: 11, lineHeight: '17px', textAlign: 'center',
  },
  communityGrid: {
    display: 'grid', gridTemplateColumns: 'repeat(auto-fill, minmax(min(100%, 220px), 1fr))',
    gap: 10,
    width: '100%', maxWidth: 1440, margin: '0 auto', boxSizing: 'border-box',
  },
  marketplaceLoadingMore: {
    minHeight: 44, display: 'flex', alignItems: 'center', justifyContent: 'center', gap: 7,
    color: colors.caption, fontSize: 11,
  },
  marketplaceLoadMoreRetry: {
    minHeight: 44, display: 'flex', alignItems: 'center', justifyContent: 'center', gap: 8,
    color: colors.caption, fontSize: 11,
  },
  marketplaceRetryButton: {
    height: 28, padding: '0 11px', border: `1px solid ${colors.border}`, borderRadius: 8,
    background: colors.surface, color: colors.text, font: 'inherit', fontSize: 11, cursor: 'pointer',
  },
  communityCard: {
    position: 'relative', minWidth: 0, minHeight: 72, boxSizing: 'border-box',
    padding: 0, border: `1px solid ${colors.border}`, borderRadius: 10, background: colors.surface,
    color: colors.text, textAlign: 'left', transition: 'background-color .15s ease, border-color .15s ease, box-shadow .15s ease',
  },
  communityPrimary: {
    width: '100%', minWidth: 0, minHeight: 72, display: 'flex', alignItems: 'center', gap: 10,
    padding: '10px 12px', boxSizing: 'border-box',
    border: 0, background: 'transparent', color: 'inherit', textAlign: 'left', font: 'inherit', cursor: 'pointer',
  },
  communityTitleRow: { minWidth: 0, flex: 1, display: 'flex', flexDirection: 'column', justifyContent: 'center' },
  communityTitle: {
    display: 'block', minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap',
    fontSize: 13, lineHeight: '20px', fontWeight: 600,
  },
  lifecycleList: {
    width: '100%', maxWidth: 1440, margin: '0 auto', borderTop: `1px solid ${colors.border}`,
  },
  lifecycleRow: {
    width: '100%', minWidth: 0, minHeight: 78, display: 'flex', alignItems: 'center', gap: 14,
    padding: '14px 8px', boxSizing: 'border-box', borderBottom: `1px solid ${colors.border}`,
    background: 'transparent', color: colors.text,
  },
  lifecyclePrimary: {
    minWidth: 0, flex: 1, display: 'flex', alignItems: 'center', gap: 12, padding: 0,
    border: 0, background: 'transparent', color: 'inherit', textAlign: 'left', font: 'inherit', cursor: 'pointer',
  },
  lifecycleCopy: { minWidth: 0, flex: 1, display: 'flex', flexDirection: 'column', justifyContent: 'center' },
  lifecycleTitle: {
    minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap',
    color: colors.text, fontSize: 14, lineHeight: '21px', fontWeight: 650,
  },
  lifecycleAuthor: {
    minWidth: 0, display: 'flex', alignItems: 'center', marginTop: 7,
    color: colors.secondary, fontSize: 11, lineHeight: '17px',
  },
  lifecycleQuarantine: { marginTop: 4, color: '#b54708', fontSize: 11, lineHeight: '17px' },
  lifecycleActions: { flex: 'none', display: 'flex', alignItems: 'center', gap: 10 },
  card: {
    width: '100%', minWidth: 0, display: 'flex', gap: 10, boxSizing: 'border-box',
    margin: 0, padding: '11px 8px', border: 0, borderBottom: `1px solid ${colors.border}`, borderRadius: 0,
    background: 'transparent', color: colors.text, textAlign: 'left',
  },
  cardPrimary: {
    minWidth: 0, flex: 1, display: 'flex', gap: 10, alignItems: 'flex-start', padding: 0,
    border: 0, background: 'transparent', color: 'inherit', textAlign: 'left', font: 'inherit', cursor: 'pointer',
  },
  installSmall: {
    height: 28, flex: 'none', alignSelf: 'center', padding: '0 12px', border: 0, borderRadius: 8,
    background: ARKME_EXTENSION_PRIMARY_ACTION_BG, color: ARKME_EXTENSION_PRIMARY_ACTION_FG,
    font: 'inherit', fontSize: 11, fontWeight: 600, cursor: 'pointer',
  },
  actionGroup: { flex: 'none', alignSelf: 'center', display: 'flex', alignItems: 'center', gap: 8 },
  titleRow: { minWidth: 0, display: 'flex', alignItems: 'center', gap: 6 },
  stateBadges: { flex: 'none', display: 'inline-flex', alignItems: 'center', gap: 4 },
  name: { overflow: 'hidden', color: colors.text, fontSize: 13, fontWeight: 600, lineHeight: '19px', textOverflow: 'ellipsis', whiteSpace: 'nowrap' },
  meta: { display: 'block', marginTop: 2, color: colors.secondary, fontSize: 11, lineHeight: '16px', wordBreak: 'break-word' },
  communityMetaRow: {
    display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8, minWidth: 0, flexWrap: 'wrap',
  },
  communityTime: {
    color: colors.caption, fontSize: 11, lineHeight: '16px', whiteSpace: 'nowrap', flex: 'none',
  },
  description: {
    display: '-webkit-box', overflow: 'hidden', marginTop: 4, color: colors.secondary,
    fontSize: 12, lineHeight: '17px', WebkitBoxOrient: 'vertical', WebkitLineClamp: 3,
  },
  empty: { gridColumn: '1 / -1', display: 'grid', justifyItems: 'center', padding: '46px 18px 24px', textAlign: 'center' },
  emptyIcon: { width: 38, height: 38, display: 'grid', placeItems: 'center', color: colors.caption },
  emptyTitle: { marginTop: 13, color: colors.text, fontSize: 13, fontWeight: 600, lineHeight: '20px' },
  emptyDesc: { maxWidth: 230, marginTop: 4, color: colors.secondary, fontSize: 11, lineHeight: '17px' },
}

const TAB_LABELS: Record<Tab, string> = { discover: '发现', installed: '已安装', mine: '我的扩展', updates: '更新' }
type MarketplaceCategory = string
const MARKET_SORTS: ReadonlyArray<{ value: MarketplaceSort; label: string }> = [
  { value: 'rating', label: '评分最高' },
  { value: 'comments', label: '评论最多' },
  { value: 'opens', label: '打开最多' },
  { value: 'created_at', label: '最新创建' },
]

function MarketplaceChevron({ open }: { open: boolean }) {
  return <svg aria-hidden width="14" height="14" viewBox="0 0 24 24" fill="none" style={{ transform: open ? 'rotate(180deg)' : 'none', transition: 'transform .15s ease' }}>
    <path d="m7 10 5 5 5-5" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round" />
  </svg>
}

export function filterMarketplaceMenuOptions<T extends string>(
  options: ReadonlyArray<{ value: T; label: string }>,
  query: string,
): ReadonlyArray<{ value: T; label: string }> {
  const normalizedQuery = query.trim().toLocaleLowerCase()
  if (normalizedQuery === '') return options
  return options.filter(option => option.label.toLocaleLowerCase().includes(normalizedQuery))
}

function MarketplaceMenu<T extends string>({
  ariaLabel, triggerLabel, value, options, available = true, hint, unavailableHint,
  searchable = false, searchPlaceholder = '搜索选项', emptySearchLabel = '未找到相关选项', onChange,
}: {
  ariaLabel: string
  triggerLabel: string
  value: T
  options: ReadonlyArray<{ value: T; label: string }>
  available?: boolean
  hint?: string
  unavailableHint?: string
  searchable?: boolean
  searchPlaceholder?: string
  emptySearchLabel?: string
  onChange: (value: T) => void
}) {
  useArkmeLocale()
  const [open, setOpen] = useState(false)
  const [menuSearchQuery, setMenuSearchQuery] = useState('')
  const rootRef = useRef<HTMLDivElement>(null)
  const visibleOptions = searchable ? filterMarketplaceMenuOptions(options, menuSearchQuery) : options

  const closeMenu = () => {
    setOpen(false)
    setMenuSearchQuery('')
  }

  useEffect(() => {
    if (!open || typeof document === 'undefined') return
    const closeOutside = (event: PointerEvent) => {
      if (event.target instanceof Node && !rootRef.current?.contains(event.target)) closeMenu()
    }
    const closeOnEscape = (event: KeyboardEvent) => {
      if (event.key === 'Escape') closeMenu()
    }
    document.addEventListener('pointerdown', closeOutside, true)
    document.addEventListener('keydown', closeOnEscape)
    return () => {
      document.removeEventListener('pointerdown', closeOutside, true)
      document.removeEventListener('keydown', closeOnEscape)
    }
  }, [open])

  return <div ref={rootRef} style={styles.marketplaceMenuRoot}>
    <button data-arkme-feedback="neutral"
      type="button"
      style={styles.marketplaceMenuButton}
      aria-label={ariaLabel}
      aria-haspopup="listbox"
      aria-expanded={open}
      onClick={() => {
        if (open) closeMenu()
        else setOpen(true)
      }}
    >
      <span>{triggerLabel}</span>
      <MarketplaceChevron open={open} />
    </button>
    {open && <div style={styles.marketplaceMenu}>
      {searchable && <div style={styles.marketplaceMenuSearchWrap}>
        <input
          type="search"
          autoFocus
          aria-label={searchPlaceholder}
          placeholder={searchPlaceholder}
          value={menuSearchQuery}
          style={styles.marketplaceMenuSearch}
          onChange={event => { setMenuSearchQuery(event.currentTarget.value) }}
        />
      </div>}
      <div role="listbox" aria-label={tr("{v0}选项", { v0: ariaLabel })} style={styles.marketplaceMenuList}>
        {visibleOptions.map(option => {
          const selected = option.value === value
          const disabled = !available && !selected
          return <button data-arkme-feedback="neutral"
            key={option.value}
            type="button"
            role="option"
            aria-selected={selected}
            disabled={disabled}
            style={{
              ...styles.marketplaceMenuOption,
              ...(selected ? { background: colors.subtle, color: colors.text, fontWeight: 600 } : {}),
              ...(disabled ? { opacity: .45, cursor: 'not-allowed' } : {}),
            }}
            onClick={() => { onChange(option.value); closeMenu() }}
          >
            <span>{option.label}</span>
            {selected && <span aria-hidden>✓</span>}
          </button>
        })}
      </div>
      {menuSearchQuery.trim() !== '' && visibleOptions.length === 0
        && <div role="status" style={styles.marketplaceMenuEmpty}>{emptySearchLabel}</div>}
      {hint !== undefined && <div role="note" style={styles.marketplaceMenuHint}>{hint}</div>}
      {!available && unavailableHint !== undefined && <div role="note" style={styles.marketplaceMenuHint}>{unavailableHint}</div>}
    </div>}
  </div>
}

export function marketplaceListParams(
  searchQuery: string,
  sort: MarketplaceSort,
  sortingEnabled: boolean,
  cursor?: string,
  authorFilter?: Pick<MarketplaceAuthorFilter, 'ownerUserId'>,
): {
  limit: number
  query?: string
  sort?: MarketplaceSort
  cursor?: string
  ownerUserId?: number
} {
  const query = searchQuery.trim()
  const normalizedCursor = cursor?.trim() ?? ''
  return {
    limit: ARKME_EXTENSION_MARKETPLACE_PAGE_SIZE,
    ...(query === '' ? {} : { query }),
    ...(sortingEnabled ? { sort } : {}),
    ...(normalizedCursor === '' ? {} : { cursor: normalizedCursor }),
    ...(authorFilter === undefined ? {} : {
      ownerUserId: authorFilter.ownerUserId,
    }),
  }
}

export function shouldLoadMoreDiscoverPage(
  target: Pick<HTMLElement, 'scrollHeight' | 'scrollTop' | 'clientHeight'>,
  threshold = 240,
): boolean {
  return target.scrollHeight - target.scrollTop - target.clientHeight <= threshold
}

export function classificationStatusHint(status: ArkmeExtensionClassificationStatus, message?: string): string | undefined {
  if (message !== undefined && message.trim() !== '') return message
  if (status === 'building') return 'AI 正在更新分类，已有分类仍可继续浏览。'
  if (status === 'failed') return 'AI 分类更新失败，全部扩展仍可继续浏览。'
  if (status === 'empty') return 'AI 分类暂无数据，全部扩展仍可继续浏览。'
  if (status === 'unavailable') return 'AI 分类暂不可用，全部扩展仍可继续浏览。'
  return undefined
}

export function marketplaceCategoryOptions(
  tree: Pick<ArkmeExtensionClassificationTree, 'categories' | 'total_extensions'>,
  catalogTotal = tree.total_extensions,
): ReadonlyArray<{ value: MarketplaceCategory; label: string }> {
  return [
    { value: 'all', label: tr("全部 · {v0}", { v0: String(catalogTotal) }) },
    ...tree.categories.map(item => ({
      value: item.category_id,
      label: `${item.name} · ${String(item.extension_count)}`,
    })),
  ]
}

const EMPTY_COPY: Record<Tab, { title: string; description: string }> = {
  discover: { title: '还没有可发现的扩展', description: '和 DSH 对话生成并发布扩展后，它会出现在这里。' },
  installed: { title: '还没有安装扩展', description: '从发现页选择扩展，或在 DSH 对话中指定 extension_id。' },
  mine: { title: '还没有我的扩展', description: '和 DSH 生成 Cordis 扩展，或把自建 Bundle 加入当前 Profile。' },
  updates: { title: '所有扩展均为最新版本', description: '有新版本或安全撤销时，会在这里提醒你。' },
}

function CloseIcon() {
  return <svg aria-hidden width="15" height="15" viewBox="0 0 24 24" fill="none"><path d="M6 6l12 12M18 6 6 18" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" /></svg>
}

function LinkIcon() {
  return <svg aria-hidden width="17" height="17" viewBox="0 0 24 24" fill="none">
    <path d="M10.2 13.8a4.1 4.1 0 0 0 5.8 0l3-3A4.1 4.1 0 1 0 13.2 5l-1.7 1.7" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round" />
    <path d="M13.8 10.2a4.1 4.1 0 0 0-5.8 0l-3 3A4.1 4.1 0 1 0 10.8 19l1.7-1.7" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round" />
  </svg>
}

export function ExtensionCard({ item, installed, actionLabel, status, statusColor, installTask, actionBusy, onClick, onAction, onToggle, onPause, onResume, presentation = 'list' }: {
  item: ArkmeExtensionCatalogItem
  installed?: ArkmeInstalledExtensionView | undefined
  actionLabel?: string | undefined
  status?: string | undefined
  statusColor?: string | undefined
  installTask?: ArkmeExtensionInstallTaskSnapshot | undefined
  actionBusy?: boolean
  grid?: boolean
  onClick(): void
  onAction?: (() => void) | undefined
  onToggle?: ((enabled: boolean) => void) | undefined
  onPause?: (() => void) | undefined
  onResume?: (() => void) | undefined
  presentation?: 'list' | 'community'
}) {
  const metadata = extensionCardMetadata(item)
  const timeMeta = formatExtensionTimeMeta({ createdAt: item.created_at, updatedAt: item.updated_at })
  const miniApp = isMiniAppArtifact(item)
  if (presentation === 'community') {
    return <article
      style={styles.communityCard}
      data-extension-community-card="true"
      data-extension-scope={miniApp ? 'miniapp' : 'desktop'}
      onMouseEnter={event => {
        event.currentTarget.style.background = colors.hover
        event.currentTarget.style.boxShadow = '0 6px 18px rgba(20, 24, 31, .07)'
      }}
      onMouseLeave={event => {
        event.currentTarget.style.background = colors.surface
        event.currentTarget.style.boxShadow = 'none'
      }}
    >
      <button type="button" style={styles.communityPrimary} title={timeMeta.title ? `${item.name} · ${timeMeta.title}` : item.name} aria-label={tr("查看扩展：{v0}", { v0: item.name })} onClick={onClick}>
        <ArkmeExtensionAvatar extensionId={item.extension_id} iconRef={item.icon_ref} size={34} />
        <span style={styles.communityTitleRow} data-extension-title-row="true">
          <span style={{ display: 'inline-flex', alignItems: 'center', gap: 6, minWidth: 0 }}>
            <span style={styles.communityTitle}>{item.name}</span>
            {miniApp && <span style={{ ...styles.stateBadge, background: colors.accentSoft, color: colors.accent, flex: 'none' }}>{tr("移动端小程序")}</span>}
          </span>
          <span style={styles.communityMetaRow}>
            <ArkmeExtensionAuthorIdentity item={item} />
            {timeMeta.label !== '' && <span style={styles.communityTime} data-extension-time="true" title={timeMeta.title}>{timeMeta.label}</span>}
          </span>
        </span>
      </button>
    </article>
  }
  return <div
    style={styles.card}
    data-extension-scope={miniApp ? 'miniapp' : 'desktop'}
    onMouseEnter={event => { event.currentTarget.style.background = colors.hover }}
    onMouseLeave={event => { event.currentTarget.style.background = 'transparent' }}
  >
    <button type="button" style={styles.cardPrimary} onClick={onClick}>
      <ArkmeExtensionAvatar extensionId={item.extension_id} iconRef={item.icon_ref} />
      <span style={styles.cardBody}>
        <span style={styles.titleRow}>
          <span style={styles.name}>{item.name}</span>
          {miniApp && <span style={{ ...styles.stateBadge, background: colors.accentSoft, color: colors.accent }}>{tr("移动端小程序")}</span>}
        </span>
        <span style={styles.description}>{item.description || '这个扩展还没有填写说明。'}</span>
        {metadata !== '' && <span style={styles.meta} data-extension-time={timeMeta.label !== '' ? 'true' : undefined} title={timeMeta.title || undefined}>{metadata}</span>}
        {item.rating_summary !== undefined && <span style={styles.meta}>★ {extensionRatingLabel(item.rating_summary)}</span>}
        {status !== undefined && <span style={{ ...styles.meta, color: statusColor ?? colors.secondary }}>{status}</span>}
      </span>
    </button>
    {(installTask !== undefined && !installTask.done) || (actionBusy === true && actionLabel !== undefined) ? <InstallLoadingButton
      task={installTask} onPause={onPause} onResume={onResume}
    /> : <span style={styles.actionGroup}>
      {actionLabel !== undefined && <button data-arkme-feedback="neutral"
        type="button"
        style={{ ...styles.installSmall, ...(onAction === undefined ? { opacity: .45, cursor: 'not-allowed' } : {}) }}
        disabled={onAction === undefined || actionBusy === true}
        onClick={onAction}
      >{actionLabel}</button>}
      {installed !== undefined && onToggle !== undefined && <ArkmeExtensionToggle
        item={installed} busy={actionBusy === true} onChange={onToggle}
      />}
    </span>}
  </div>
}

function extensionHasAuthorIdentity(item: ArkmeExtensionCatalogItem): boolean {
  return item.source?.type === 'github_repository'
    || item.owner_user_id !== undefined
    || (item.owner_name?.trim() ?? '') !== ''
    || (item.owner_arkme_id?.trim() ?? '') !== ''
}

export function ArkmeExtensionLifecycleRow({
  item,
  installed,
  kind,
  actionBusy = false,
  installTask,
  onOpen,
  onUpdate,
  onToggle,
  onPause,
  onResume,
  quarantineReason,
}: {
  item: ArkmeExtensionCatalogItem
  installed: ArkmeInstalledExtensionView
  kind: 'installed' | 'update'
  actionBusy?: boolean | undefined
  installTask?: ArkmeExtensionInstallTaskSnapshot | undefined
  onOpen(): void
  onUpdate?: (() => void) | undefined
  onToggle?: ((enabled: boolean) => void) | undefined
  onPause?: (() => void) | undefined
  onResume?: (() => void) | undefined
  quarantineReason?: string | undefined
}) {
  const processing = (installTask !== undefined && !installTask.done) || actionBusy
  const timeMeta = formatExtensionTimeMeta({
    createdAt: item.created_at,
    updatedAt: item.updated_at,
    installedAt: installed.installedAtMillis,
  })
  return <article style={styles.lifecycleRow} data-extension-lifecycle-row={kind}>
    <button type="button" style={styles.lifecyclePrimary} onClick={onOpen} aria-label={tr("查看扩展：{v0}", { v0: item.name })}>
      <ArkmeExtensionAvatar extensionId={item.extension_id} iconRef={item.icon_ref} size={38} />
      <span style={styles.lifecycleCopy}>
        <span style={styles.lifecycleTitle}>{item.name}</span>
        {quarantineReason !== undefined && <span style={styles.lifecycleQuarantine} title={quarantineReason}>{tr("已自动停用")}</span>}
        {extensionHasAuthorIdentity(item) && <span style={styles.lifecycleAuthor}>
          <ArkmeExtensionAuthorIdentity item={item} size={20} />
        </span>}
        {timeMeta.label !== '' && <span style={styles.meta} data-extension-time="true" title={timeMeta.title}>{timeMeta.label}</span>}
      </span>
    </button>
    {kind === 'installed' && onToggle !== undefined && <span style={styles.lifecycleActions}>
      <ArkmeExtensionToggle
        item={installed}
        busy={actionBusy}
        onChange={onToggle}
      />
    </span>}
    {kind === 'update' && <span style={styles.lifecycleActions}>
      {processing ? <InstallLoadingButton task={installTask} onPause={onPause} onResume={onResume} /> : <button data-arkme-feedback="neutral"
        type="button"
        style={{ ...styles.installSmall, height: 32, padding: '0 16px', background: '#17191c', color: '#fff' }}
        disabled={onUpdate === undefined}
        onClick={onUpdate}
      >{tr("更新")}</button>}
    </span>}
  </article>
}

export function MyExtensionCard({
  item, installed, toggleBusy = false, experienceBusy = false, deleteBusy = false,
  pendingCapabilityUpgrades, onUpgradeWithArko,
  onPublish, onEdit, onOpen, onExperience, onRefresh, onDelete, onToggle,
}: {
  item: ArkmeMyExtensionItem
  installed?: ArkmeInstalledExtensionView | undefined
  toggleBusy?: boolean | undefined
  experienceBusy?: boolean | undefined
  deleteBusy?: boolean | undefined
  pendingCapabilityUpgrades?: readonly MiniAppPlatformCapability[] | undefined
  onUpgradeWithArko?(): void
  onPublish?(): void
  onEdit?(): void
  onOpen?(): void
  onExperience?(): void
  onRefresh?(): void
  onDelete?(): void
  onToggle?(enabled: boolean): void
}) {
  const [confirmDelete, setConfirmDelete] = useState(false)
  const action = myExtensionPrimaryAction(item)
  const health = resolveMyExtensionPublishHealth(item)
  const version = displayExtensionVersion(item.published?.version ?? item.persisted?.version)
  const timeMeta = formatExtensionTimeMeta({
    createdAt: item.published?.createdAt,
    updatedAt: item.published?.updatedAt ?? item.published?.latestPublish?.updated_at,
  })
  const metaText = [version, timeMeta.label].filter(Boolean).join(' · ')
  const miniApp = isMiniAppArtifact({
    ...(item.published?.artifactKind === undefined ? {} : { artifact_kind: item.published.artifactKind }),
    ...(item.published?.extensionId === undefined ? {} : { extension_id: item.published.extensionId }),
  })
  const effectivePendingUpgrades = pendingCapabilityUpgrades ?? (() => {
    if (item.published === undefined) return []
    const merged = mergeFreshCapabilityCompat({
      platform_capabilities: item.published.platformCapabilities,
      pending_capability_upgrades: item.published.pendingCapabilityUpgrades,
    })
    return resolvePendingCapabilityDetails(merged.pending_capability_upgrades, merged.platform_capabilities)
  })()
  const upgradeableExtensionId = miniApp && effectivePendingUpgrades.length > 0 ? item.published?.extensionId : undefined
  const upgradeHintText = upgradeableExtensionId !== undefined
    ? (effectivePendingUpgrades[0]?.author_upgrade_hint?.trim()
      || tr('可接入能力：{v0}', { v0: effectivePendingUpgrades.map(cap => cap.title).join('、') }))
    : ''
  const badges: Array<{ label: string; style?: CSSProperties }> = []
  for (const state of item.states) {
    if (state === 'published' && health.statusBadge !== undefined) {
      badges.push({
        label: tr(health.statusBadge.label),
        style: publishToneBadgeStyle(health.statusBadge.tone),
      })
    } else {
      badges.push({ label: myExtensionBadges([state])[0] ?? state })
    }
  }
  const showEditAction = action?.kind === 'edit' && !health.isBlocked
  const showPublishAction = action?.kind === 'publish'
  return <div
    style={styles.card}
    data-extension-scope={miniApp ? 'miniapp' : 'desktop'}
    data-extension-publish-blocked={health.isBlocked ? 'true' : undefined}
    onMouseEnter={event => { event.currentTarget.style.background = colors.hover }}
    onMouseLeave={event => { event.currentTarget.style.background = 'transparent' }}
  >
    <ArkmeExtensionAvatar extensionId={item.published?.extensionId ?? item.ownedRef} iconRef={item.published?.iconRef} />
    <span style={styles.cardBody}>
      <span style={styles.titleRow}>
        <span style={styles.name}>{item.name}</span>
        <span style={styles.stateBadges}>
          <span style={{
            ...styles.stateBadge,
            ...(miniApp ? { background: colors.accentSoft, color: colors.accent } : {}),
          }}>{miniApp ? tr("移动端小程序") : tr("桌面端插件")}</span>
          {upgradeableExtensionId !== undefined && (
            <span
              data-miniapp-upgrade-badge={upgradeableExtensionId}
              style={{ ...styles.stateBadge, background: colors.accentSoft, color: colors.accent }}
            >{tr('可升级兼容')}</span>
          )}
          {badges.map(badge => <span key={badge.label} style={{ ...styles.stateBadge, ...badge.style }}>{badge.label}</span>)}
          {item.persisted?.artifactContractVersion === 3 && <span style={styles.stateBadge}>{tr("V3 原生")}</span>}
        </span>
      </span>
      <span style={styles.description}>{item.description || '这个扩展还没有填写说明。'}</span>
      {metaText !== '' && <span style={styles.meta} data-extension-time={timeMeta.label !== '' ? 'true' : undefined} title={timeMeta.title || undefined}>{metaText}</span>}
      {upgradeHintText !== '' && (
        <span style={{ ...styles.meta, color: colors.accent }} data-miniapp-upgrade-hint={upgradeableExtensionId}>
          {upgradeHintText}
        </span>
      )}
      {health.alert !== undefined && (
        <span
          role={health.alert.tone === 'danger' ? 'alert' : 'status'}
          data-extension-publish-alert={health.alert.tone}
          style={publishAlertStyle(health.alert.tone)}
        >{health.alert.text}</span>
      )}
    </span>
    <span style={styles.actionGroup}>
      {upgradeableExtensionId !== undefined && onUpgradeWithArko !== undefined && (
        <button
          data-arkme-feedback="neutral"
          type="button"
          data-miniapp-upgrade-button={upgradeableExtensionId}
          style={{
            ...styles.installSmall,
            borderColor: colors.accent,
            color: colors.accent,
            background: colors.accentSoft,
          }}
          onClick={onUpgradeWithArko}
        >{tr('一键让 Arko 升级兼容')}</button>
      )}
      {miniApp && item.published !== undefined && onExperience !== undefined && health.canExperience && (
        <button data-arkme-feedback="primary" type="button" style={{ ...styles.installSmall, background: ARKME_EXTENSION_PRIMARY_ACTION_BG, color: ARKME_EXTENSION_PRIMARY_ACTION_FG }} disabled={experienceBusy} onClick={onExperience}>{experienceBusy ? tr("启动中…") : tr("体验")}</button>
      )}
      {health.isPending && onRefresh !== undefined && (
        <button data-arkme-feedback="neutral" type="button" style={styles.restartLater} onClick={onRefresh}>{tr("刷新状态")}</button>
      )}
      {item.published !== undefined && <button data-arkme-feedback="neutral" type="button" style={styles.restartLater} onClick={onOpen}>{tr("详情")}</button>}
      {(showPublishAction || showEditAction) && action !== undefined && <button data-arkme-feedback="neutral"
        type="button"
        style={{ ...styles.installSmall, ...((action.kind === 'publish' ? onPublish : onEdit) === undefined ? { opacity: .45, cursor: 'not-allowed' } : {}) }}
        disabled={(action.kind === 'publish' ? onPublish : onEdit) === undefined}
        onClick={action.kind === 'publish' ? onPublish : onEdit}
      >{action.label}</button>}
      {health.isBlocked && item.published !== undefined && onDelete !== undefined && (confirmDelete
        ? <>
            <button data-arkme-feedback="neutral" type="button" style={styles.restartLater} disabled={deleteBusy} onClick={() => setConfirmDelete(false)}>{tr("取消")}</button>
            <button data-arkme-feedback="danger" type="button" style={{ ...styles.installSmall, background: colors.danger, color: '#fff' }} disabled={deleteBusy} onClick={() => { setConfirmDelete(false); onDelete() }}>{deleteBusy ? tr("删除中…") : tr("确认删除")}</button>
          </>
        : <button data-arkme-feedback="danger" type="button" style={{ ...styles.restartLater, color: colors.danger, borderColor: arkmeTheme.dangerSoft }} disabled={deleteBusy} onClick={() => setConfirmDelete(true)}>{tr("删除")}</button>)}
      {installed !== undefined && onToggle !== undefined && <ArkmeExtensionToggle
        item={installed} busy={toggleBusy} onChange={onToggle}
      />}
    </span>
  </div>
}

function EmptyState({ tab }: { tab: Tab }) {
  const copy = EMPTY_COPY[tab]
  return <div style={styles.empty}>
    <span style={styles.emptyIcon}><ArkmeExtensionIcon size={22} /></span>
    <span style={styles.emptyTitle}>{copy.title}</span>
    <span style={styles.emptyDesc}>{copy.description}</span>
  </div>
}

function LoadingState() {
  return <div aria-label={tr("正在加载扩展")}><div style={styles.skeleton} /><div style={styles.skeleton} /><div style={styles.skeleton} /></div>
}

export function extensionCardMetadata(
  item: Pick<ArkmeExtensionCatalogItem, 'latest_stable_version' | 'version' | 'manifest' | 'created_at' | 'updated_at'>,
): string {
  const version = extensionVersionLabel(item)
  const timeMeta = formatExtensionTimeMeta({ createdAt: item.created_at, updatedAt: item.updated_at })
  return [version, timeMeta.label].filter(Boolean).join(' · ')
}

export interface ArkmeMarketplaceProps {
  currentSessionId?: string | undefined
  currentUserId?: number | undefined
  currentUserAvatarRef?: string | undefined
  shareRef?: string | undefined
  shareAction?: ArkmeExtensionShareAction | undefined
  initialSharePresentation?: { shareRef: string; presentation: ExtensionSharePresentation } | undefined
  initialExtensionId?: string | undefined
  initialAuthorFilter?: MarketplaceAuthorFilter | undefined
  initialMarketplaceIntent?: ArkmeMarketplaceNavigationIntent | undefined
  onShareResolved?(extensionId: string): void
  onShareExit?(): void
  onClose?: (() => void) | undefined
  displayMode?: 'dialog' | 'page'
  onPrivateChatOpened?: ((source: ArkmeSourceItem) => void) | undefined
  sortingEnabled?: boolean
  closeOnDetailClose?: boolean
  legacyDshIsolated?: boolean
  onBackToUnifiedMarket?: (() => void) | undefined
  detailOnly?: boolean
  allowDeleteOwnedDetail?: boolean | undefined
  deleteOwnedBlockedReason?: string | undefined
  onExtensionDeleted?: ((extensionId: string, result: { restartRequired: boolean }) => void) | undefined
}

export function ArkmeMarketplace(props: ArkmeMarketplaceProps) {
  if (props.detailOnly && props.shareRef === undefined && props.initialExtensionId !== undefined) {
    return <ArkmeExtensionDetailModal
      extensionId={props.initialExtensionId}
      isOwned={props.initialMarketplaceIntent?.tab === 'mine'}
      allowDeleteOwnedDetail={props.allowDeleteOwnedDetail}
      deleteOwnedBlockedReason={props.deleteOwnedBlockedReason}
      closeOnDetailClose={props.closeOnDetailClose ?? false}
      currentSessionId={props.currentSessionId}
      currentUserId={props.currentUserId}
      currentUserAvatarRef={props.currentUserAvatarRef}
      onPrivateChatOpened={props.onPrivateChatOpened}
      onExtensionDeleted={props.onExtensionDeleted}
      onClose={props.onClose}
    />
  }
  return <ArkmeMarketplaceFull {...props} />
}

function ArkmeMarketplaceFull({
  currentSessionId, currentUserId, currentUserAvatarRef, shareRef, shareAction, initialSharePresentation, initialExtensionId, initialAuthorFilter,
  initialMarketplaceIntent,
  onShareResolved, onShareExit, onClose,
  displayMode = 'dialog', onPrivateChatOpened, sortingEnabled = true, closeOnDetailClose = false,
  legacyDshIsolated = false, onBackToUnifiedMarket, detailOnly = false,
  allowDeleteOwnedDetail = false, deleteOwnedBlockedReason, onExtensionDeleted,
}: ArkmeMarketplaceProps) {
  useArkmeLocale()
  const initialTab: Tab = legacyDshIsolated
    ? (initialMarketplaceIntent?.legacyTab ?? initialMarketplaceIntent?.tab ?? 'discover')
    : (initialMarketplaceIntent?.tab ?? 'discover')
  const [tab, setTab] = useState<Tab>(initialTab)
  const [discoverItems, setDiscoverItems] = useState<ArkmeExtensionCatalogItem[]>([])
  const [publishedItems, setPublishedItems] = useState<ArkmeExtensionCatalogItem[]>([])
  const [discoverOwnerWarning, setDiscoverOwnerWarning] = useState('')
  const [myExtensions, setMyExtensions] = useState<ArkmeMyExtensionItem[]>([])
  const [myExtensionWarnings, setMyExtensionWarnings] = useState<ArkmeMyExtensionPage['warnings']>([])
  const [pendingUpgradeSummary, setPendingUpgradeSummary] = useState<MiniAppPendingCapabilityUpgradeSummary>()
  const [upgradeOnly, setUpgradeOnly] = useState<boolean>(initialMarketplaceIntent?.upgradeOnly === true)
  const [upgradeCapabilityFilter, setUpgradeCapabilityFilter] = useState<string | undefined>(
    () => initialMarketplaceIntent?.capabilityId?.trim() || undefined,
  )
  const [desktopQuarantine, setDesktopQuarantine] = useState<ArkmeDesktopQuarantineStatus>()
  const [lifecycleCatalogItems, setLifecycleCatalogItems] = useState<Record<string, ArkmeExtensionCatalogItem>>({})
  const [loadingTab, setLoadingTab] = useState<Tab | undefined>(shareRef === undefined ? initialTab : undefined)
  const [query, setQuery] = useState('')
  const [publishItem, setPublishItem] = useState<ArkmeMyExtensionItem>()
  const [publishBusy, setPublishBusy] = useState(false)
  const [publishError, setPublishError] = useState('')
  const [editItem, setEditItem] = useState<ArkmeMyExtensionItem>()
  const [editBusy, setEditBusy] = useState(false)
  const [editError, setEditError] = useState('')
  const [sharedDetail, setSharedDetail] = useState<ArkmeSharedExtensionDetail>()
  const [sharedDetailBusy, setSharedDetailBusy] = useState(false)
  const [loadedTabs, setLoadedTabs] = useState<ReadonlySet<Tab>>(new Set())
  const [error, setError] = useState('')
  const [refreshError, setRefreshError] = useState('')
  const [searchQuery, setSearchQuery] = useState('')
  const [category, setCategory] = useState<MarketplaceCategory>('all')
  const [classificationTree, setClassificationTree] = useState<ArkmeExtensionClassificationTree>({
    status: 'unavailable', categories: [], total_extensions: 0, total_categories: 0,
  })
  const [sort, setSort] = useState<MarketplaceSort>(() => readMarketplaceSortPreference(currentUserId))
  const [catalogTotal, setCatalogTotal] = useState<number>()
  const [discoverNextCursor, setDiscoverNextCursor] = useState<string>()
  const [loadingMoreDiscover, setLoadingMoreDiscover] = useState(false)
  const [loadMoreDiscoverError, setLoadMoreDiscoverError] = useState('')
  const [authorFilter, setAuthorFilter] = useState<MarketplaceAuthorFilter | undefined>(() => initialAuthorFilter)
  const [scopeFilter, setScopeFilter] = useState<'all' | 'desktop' | 'miniapp'>(
    () => initialMarketplaceIntent?.scope ?? 'all',
  )
  const [stickerMarketOpen, setStickerMarketOpen] = useState(false)
  const [latestMiniAppSession, setLatestMiniAppSession] = useState<DesktopMiniAppSessionSummary>()
  const detailCtrl = useExtensionDetailController({
    extensionId: shareRef === undefined ? initialExtensionId : undefined,
    isOwned: tab === 'mine',
    isDiscoverTab: tab === 'discover',
    allowDeleteOwnedDetail,
    deleteOwnedBlockedReason,
    isExtensionOwned: id => myExtensions.some(item => item.published?.extensionId === id),
    upgradeCapabilityFilter,
    closeOnDetailClose,
    closeDialogOnUpgrade: displayMode === 'dialog',
    manageEscapeKey: false,
    currentSessionId,
    currentUserId,
    currentUserAvatarRef,
    shareRef,
    hasSharedDetail: sharedDetail !== undefined,
    getListedItem: id => [...publishedItems, ...discoverItems].find(item => item.extension_id === id),
    getOwnedListedItem: id => publishedItems.find(item => item.extension_id === id),
    onPublishedListLoaded: items => { setPublishedItems(items) },
    onInstalledChanged: () => {
      setLoadedTabs(current => {
        const updated = new Set(current).add('installed')
        updated.delete('updates')
        return updated
      })
    },
    onAuthorFilterSelected: filter => {
      setAuthorFilter(filter)
      setCategory('all')
      setTab('discover')
    },
    onMiniAppSessionOpened: session => {
      setLatestMiniAppSession(session)
    },
    onShareDismissed: onShareExit,
    onPrivateChatOpened,
    onExtensionDeleted: (extensionId, result) => {
      setDiscoverItems(current => current.filter(item => item.extension_id !== extensionId))
      setPublishedItems(current => current.filter(item => item.extension_id !== extensionId))
      setMyExtensions(current => current.filter(item => item.published?.extensionId !== extensionId))
      setLifecycleCatalogItems(current => Object.fromEntries(
        Object.entries(current).filter(([candidateId]) => candidateId !== extensionId),
      ))
      setLoadedTabs(current => new Set(current).add('installed').add('mine').add('updates'))
      onExtensionDeleted?.(extensionId, result)
    },
    onClose,
  })
  const {
    detail, setDetail, detailRequestedExtensionId, setDetailRequestedExtensionId,
    setDetailBusy, setDetailError, detailModalOpen,
    installed, setInstalled, updates, setUpdates,
    installTask, actionBusyExtensionId, setActionBusyExtensionId,
    installError, setInstallError, restartNotice, setRestartNotice,
    restartPrompt, setRestartPrompt, restarting,
    authorCardOpen, setAuthorCardOpen, shareNotice, setShareNotice,
    miniAppPlayer, setMiniAppPlayer, miniAppOpeningId, setMiniAppOpeningId,
    acceptInstalled, closeDetail, resetDetailSelection, openDetailDirectly,
    inspect, startInstall, controlInstall, deletePublishedExtension,
    toggleEnabled, copyShareLink, openMiniAppExperience, launchArkoMiniAppUpgrade,
    restartNow,
  } = detailCtrl
  const tabRef = useRef<Tab>(initialTab)
  tabRef.current = tab
  const lastAppliedIntentRevisionRef = useRef<number | undefined>(initialMarketplaceIntent?.revision)
  const initialNonDiscoverLoadedRef = useRef(false)
  const prevUserIdRef = useRef(currentUserId)
  const requestSequence = useRef(0)
  const requestController = useRef<AbortController>()
  const discoverCompanionControllers = useRef(new Set<AbortController>())
  const discoverInstalledReady = useRef(false)
  const discoverOwnedReady = useRef(false)
  const discoverCompanionsPending = useRef(false)
  const pendingUpgradeSummaryEpoch = useRef(0)
  const loadMoreController = useRef<AbortController>()
  const loadMoreSequence = useRef(0)
  const loadingMoreDiscoverRef = useRef(false)
  const discoverListRef = useRef<HTMLElement>(null)
  const classificationController = useRef<AbortController>()
  const publishMutation = useRef<ExtensionPublishMutation>()
  const editMutation = useRef<ExtensionEditMutation>()
  const preserveResolvedShareDetail = useRef(false)

  const categoryOptions = marketplaceCategoryOptions(
    classificationTree,
    catalogTotal ?? classificationTree.total_extensions,
  )
  const selectedCategoryName = category === 'all'
    ? '全部'
    : classificationTree.categories.find(item => item.category_id === category)?.name ?? '全部'
  const classificationHint = classificationStatusHint(classificationTree.status, classificationTree.message)

  const ensureDiscoverCompanions = (): void => {
    if ((discoverInstalledReady.current && discoverOwnedReady.current) || discoverCompanionsPending.current) return
    discoverCompanionsPending.current = true
    const controller = new AbortController()
    discoverCompanionControllers.current.add(controller)
    const reads: Promise<unknown>[] = []
    if (!discoverInstalledReady.current) {
      reads.push(callArkme<ArkmeInstalledExtensionView[]>('extensions.installed-list', undefined, controller.signal)
        .then(local => {
          if (controller.signal.aborted) return
          acceptInstalled(local)
          discoverInstalledReady.current = true
        }))
    }
    if (!discoverOwnedReady.current) {
      const summaryEpoch = ++pendingUpgradeSummaryEpoch.current
      reads.push(callArkme<ArkmeExtensionCatalogPage>('extensions.my-list', undefined, controller.signal)
        .then(owned => {
          if (controller.signal.aborted) return
          if (summaryEpoch === pendingUpgradeSummaryEpoch.current) {
            setPublishedItems(owned.items)
            setPendingUpgradeSummary(owned.pending_capability_upgrade_summary)
          }
          setDiscoverOwnerWarning('')
          discoverOwnedReady.current = true
        }).catch(caught => {
          if ((caught as Error).name !== 'AbortError' && !controller.signal.aborted) {
            setDiscoverOwnerWarning('你的私有扩展暂未加载，请稍后刷新。')
          }
          throw caught
        }))
    }
    void Promise.allSettled(reads).finally(() => {
      discoverCompanionControllers.current.delete(controller)
      discoverCompanionsPending.current = false
    })
  }

  useEffect(() => () => {
    for (const controller of discoverCompanionControllers.current) controller.abort()
    discoverCompanionControllers.current.clear()
  }, [])

  useEffect(() => {
    for (const controller of discoverCompanionControllers.current) controller.abort()
    discoverCompanionControllers.current.clear()
    discoverInstalledReady.current = false
    discoverOwnedReady.current = false
    discoverCompanionsPending.current = false
    pendingUpgradeSummaryEpoch.current += 1
    setPendingUpgradeSummary(undefined)
    setInstalled([])
    setPublishedItems([])
    setPendingUpgradeSummary(undefined)
    setLoadedTabs(new Set())
  }, [currentUserId])

  const loadLifecycleCatalogItems = async (
    extensionIds: readonly string[],
    owned: readonly ArkmeExtensionCatalogItem[],
    signal: AbortSignal,
  ): Promise<Record<string, ArkmeExtensionCatalogItem>> => {
    const uniqueIds = [...new Set(extensionIds)]
    const resolved = await Promise.all(uniqueIds.map(async extensionId => {
      try {
        return await callArkme<ArkmeExtensionCatalogItem>('extensions.catalog.detail', { extensionId }, signal)
      } catch (caught) {
        if ((caught as Error).name === 'AbortError') throw caught
        return owned.find(item => item.extension_id === extensionId)
      }
    }))
    return Object.fromEntries(resolved.flatMap(item => item === undefined ? [] : [[item.extension_id, item]]))
  }


  useEffect(() => {
    setSort(readMarketplaceSortPreference(currentUserId))
  }, [currentUserId])

  useEffect(() => {
    if (detailOnly) return
    const controller = new AbortController()
    void callArkme<ArkmeDesktopQuarantineStatus>(
      'extensions.quarantine.status',
      undefined,
      controller.signal,
    ).then(value => { setDesktopQuarantine(parseArkmeDesktopQuarantineStatus(value)) }).catch(() => undefined)
    return () => { controller.abort() }
  }, [detailOnly])

  useEffect(() => {
    if (detailOnly) return
    classificationController.current?.abort()
    const controller = new AbortController()
    classificationController.current = controller
    void callArkme<ArkmeExtensionClassificationTree>(
      'extensions.classification.tree',
      { limit: 50 },
      controller.signal,
    ).then(tree => {
      setClassificationTree(tree)
      setCategory(current => current === 'all' || tree.categories.some(item => item.category_id === current) ? current : 'all')
    }).catch(caught => {
      if ((caught as Error).name !== 'AbortError') {
        setClassificationTree({
          status: 'unavailable', categories: [], total_extensions: 0, total_categories: 0,
          message: caught instanceof Error ? caught.message : 'AI 分类暂不可用。',
        })
        setCategory('all')
      }
    })
    return () => { controller.abort() }
  }, [detailOnly])

  const load = async (
    target: Tab,
    mode: 'initial' | 'refresh' = extensionTabLoadMode(loadedTabs, target),
    preserveDetail = false,
  ) => {
    const sequence = ++requestSequence.current
    requestController.current?.abort()
    loadMoreController.current?.abort()
    loadMoreSequence.current += 1
    loadingMoreDiscoverRef.current = false
    setLoadingMoreDiscover(false)
    setLoadMoreDiscoverError('')
    if (target === 'discover') setDiscoverNextCursor(undefined)
    const controller = new AbortController()
    requestController.current = controller
    if (mode === 'initial') setLoadingTab(target)
    setError(''); setRefreshError(''); setInstallError('')
    if (!preserveDetail) resetDetailSelection(false)
    try {
      if (target === 'discover') {
        ensureDiscoverCompanions()
        const page = await (category === 'all'
          ? callArkme<ArkmeExtensionCatalogPage>(
              'extensions.catalog.list',
              marketplaceListParams(searchQuery, sort, sortingEnabled, undefined, authorFilter),
              controller.signal,
            )
          : callArkme<ArkmeExtensionClassificationPage>(
              'extensions.classification.items',
              { categoryId: category, ...marketplaceListParams(searchQuery, sort, sortingEnabled) },
              controller.signal,
            ))
        if (sequence === requestSequence.current) {
          setDiscoverItems(page.items)
          setDiscoverNextCursor(page.next_cursor?.trim() || undefined)
          if (category === 'all') setCatalogTotal(page.total)
        }
      } else if (target === 'mine') {
        const summaryEpoch = ++pendingUpgradeSummaryEpoch.current
        const [page, local] = await Promise.all([
          callArkme<ArkmeMyExtensionPage>('extensions.mine.list', {
            ...(currentSessionId === undefined || currentSessionId.trim() === '' ? {} : { currentSessionId: currentSessionId.trim() }),
          }, controller.signal),
          callArkme<ArkmeInstalledExtensionView[]>('extensions.installed-list', undefined, controller.signal),
        ])
        if (sequence === requestSequence.current) {
          setMyExtensions(page.items)
          setMyExtensionWarnings(page.warnings)
          if (summaryEpoch === pendingUpgradeSummaryEpoch.current) {
            const rawSummary = page.pendingCapabilityUpgradeSummary
              ?? (page as ArkmeMyExtensionPage & { pending_capability_upgrade_summary?: MiniAppPendingCapabilityUpgradeSummary }).pending_capability_upgrade_summary
            setPendingUpgradeSummary(rawSummary)
          }
          acceptInstalled(local)
        }
      } else if (target === 'installed') {
        const summaryEpoch = ++pendingUpgradeSummaryEpoch.current
        let ownedFailed = false
        const [local, owned] = await Promise.all([
          callArkme<ArkmeInstalledExtensionView[]>('extensions.installed-list', undefined, controller.signal),
          callArkme<ArkmeExtensionCatalogPage>('extensions.my-list', undefined, controller.signal)
            .catch((): ArkmeExtensionCatalogPage => {
              ownedFailed = true
              return { items: [], total: 0 }
            }),
        ])
        const catalogItems = await loadLifecycleCatalogItems(local.map(item => item.extensionId), owned.items, controller.signal)
        if (sequence === requestSequence.current) {
          acceptInstalled(local); setLifecycleCatalogItems(catalogItems)
          if (!ownedFailed && summaryEpoch === pendingUpgradeSummaryEpoch.current) {
            setPublishedItems(owned.items)
            setPendingUpgradeSummary(owned.pending_capability_upgrade_summary)
          }
        }
      } else {
        const summaryEpoch = ++pendingUpgradeSummaryEpoch.current
        let ownedFailed = false
        const [local, available, owned] = await Promise.all([
          callArkme<ArkmeInstalledExtensionView[]>('extensions.installed-list', undefined, controller.signal),
          callArkme<ArkmeExtensionUpdateResolution[]>('extensions.updates', undefined, controller.signal),
          callArkme<ArkmeExtensionCatalogPage>('extensions.my-list', undefined, controller.signal)
            .catch((): ArkmeExtensionCatalogPage => {
              ownedFailed = true
              return { items: [], total: 0 }
            }),
        ])
        const actionable = actionableExtensionUpdates(available)
        const catalogItems = await loadLifecycleCatalogItems(
          actionable.map(item => item.extension_id), owned.items, controller.signal,
        )
        if (sequence === requestSequence.current) {
          acceptInstalled(local); setUpdates(available); setLifecycleCatalogItems(catalogItems)
          if (!ownedFailed && summaryEpoch === pendingUpgradeSummaryEpoch.current) {
            setPublishedItems(owned.items)
            setPendingUpgradeSummary(owned.pending_capability_upgrade_summary)
          }
        }
      }
      if (sequence === requestSequence.current) setLoadedTabs(current => new Set(current).add(target))
    } catch (caught) {
      if ((caught as Error).name !== 'AbortError' && sequence === requestSequence.current) {
        const message = caught instanceof Error ? caught.message : String(caught)
        if (mode === 'initial') setError(message)
        else setRefreshError(tr("刷新失败，仍显示上次结果：{v0}", { v0: message }))
      }
    } finally {
      if (sequence === requestSequence.current) {
        setLoadingTab(current => current === target ? undefined : current)
      }
    }
  }

  const loadMoreDiscoverPage = async () => {
    const cursor = discoverNextCursor?.trim() ?? ''
    if (tab !== 'discover' || cursor === '' || loadingMoreDiscoverRef.current || loadingTab === 'discover') return
    loadingMoreDiscoverRef.current = true
    const paginationSequence = ++loadMoreSequence.current
    const requestAtStart = requestSequence.current
    loadMoreController.current?.abort()
    const controller = new AbortController()
    loadMoreController.current = controller
    setLoadingMoreDiscover(true)
    setLoadMoreDiscoverError('')
    try {
      const page = category === 'all'
        ? await callArkme<ArkmeExtensionCatalogPage>(
            'extensions.catalog.list',
            marketplaceListParams(searchQuery, sort, sortingEnabled, cursor, authorFilter),
            controller.signal,
          )
        : await callArkme<ArkmeExtensionClassificationPage>(
            'extensions.classification.items',
            { categoryId: category, ...marketplaceListParams(searchQuery, sort, sortingEnabled, cursor) },
            controller.signal,
          )
      if (paginationSequence !== loadMoreSequence.current || requestAtStart !== requestSequence.current) return
      setDiscoverItems(current => appendExtensionDiscoverPage(current, page.items))
      const nextCursor = page.next_cursor?.trim() ?? ''
      setDiscoverNextCursor(nextCursor === '' || nextCursor === cursor ? undefined : nextCursor)
    } catch (caught) {
      if ((caught as Error).name !== 'AbortError'
        && paginationSequence === loadMoreSequence.current
        && requestAtStart === requestSequence.current) {
        setLoadMoreDiscoverError(caught instanceof Error ? caught.message : '加载更多失败')
      }
    } finally {
      if (paginationSequence === loadMoreSequence.current) {
        loadingMoreDiscoverRef.current = false
        setLoadingMoreDiscover(false)
      }
    }
  }

  useEffect(() => {
    if (displayMode !== 'page' || tab !== 'discover' || discoverNextCursor === undefined
      || loadingMoreDiscover || loadingTab === 'discover' || loadMoreDiscoverError !== '') return
    const frame = window.requestAnimationFrame(() => {
      const target = discoverListRef.current
      if (target !== null && shouldLoadMoreDiscoverPage(target)) void loadMoreDiscoverPage()
    })
    return () => { window.cancelAnimationFrame(frame) }
  }, [displayMode, tab, discoverNextCursor, discoverItems.length, loadingMoreDiscover, loadingTab, loadMoreDiscoverError])

  useEffect(() => {
    if (detailOnly) return
    if (shareRef !== undefined) return
    if (tabRef.current !== 'discover') return
    if (preserveResolvedShareDetail.current) {
      preserveResolvedShareDetail.current = false
      return
    }
    const timer = window.setTimeout(() => {
      if (tabRef.current !== 'discover') return
      void load('discover', extensionTabLoadMode(loadedTabs, 'discover'), normalizedInitialMarketplaceExtensionId(initialExtensionId) !== undefined)
    }, searchQuery.trim() === '' ? 0 : 250)
    return () => {
      window.clearTimeout(timer)
      requestController.current?.abort()
      loadMoreController.current?.abort()
    }
  }, [detailOnly, shareRef, searchQuery, sort, category, sortingEnabled, authorFilter?.ownerUserId, currentUserId, initialExtensionId])

  useEffect(() => {
    if (detailOnly) return
    if (shareRef !== undefined) return
    if (initialNonDiscoverLoadedRef.current) return
    if (initialTab !== 'discover') {
      initialNonDiscoverLoadedRef.current = true
      void load(initialTab, 'initial')
    }
  }, [])

  useEffect(() => {
    if (detailOnly) return
    if (prevUserIdRef.current === currentUserId) return
    prevUserIdRef.current = currentUserId
    if (shareRef === undefined && tabRef.current !== 'discover') {
      void load(tabRef.current, 'initial')
    }
  }, [detailOnly, currentUserId, shareRef])

  useEffect(() => {
    if (detailOnly) return
    if (initialMarketplaceIntent === undefined) return
    if (lastAppliedIntentRevisionRef.current === initialMarketplaceIntent.revision) return
    lastAppliedIntentRevisionRef.current = initialMarketplaceIntent.revision
    const nextTab: Tab = legacyDshIsolated
      ? (initialMarketplaceIntent.legacyTab ?? initialMarketplaceIntent.tab ?? tabRef.current)
      : (initialMarketplaceIntent.tab ?? tabRef.current)
    tabRef.current = nextTab
    setTab(nextTab)
    if (initialMarketplaceIntent.scope !== undefined) setScopeFilter(initialMarketplaceIntent.scope)
    if (initialMarketplaceIntent.upgradeOnly !== undefined) setUpgradeOnly(initialMarketplaceIntent.upgradeOnly)
    setUpgradeCapabilityFilter(initialMarketplaceIntent.capabilityId?.trim() || undefined)
    setError(''); setDetail(undefined); setDetailRequestedExtensionId(undefined); setDetailError('')
    setSharedDetail(undefined)
    void load(nextTab, extensionTabLoadMode(loadedTabs, nextTab))
  }, [detailOnly, legacyDshIsolated, initialMarketplaceIntent?.revision])

  useEffect(() => {
    if (shareRef === undefined) return
    const controller = new AbortController()
    setSharedDetail(undefined); setSharedDetailBusy(false); setDetail(undefined); setError('')
    setDetailRequestedExtensionId(`share:${shareRef}`); setDetailBusy(true); setDetailError('')
    setTab('discover')
    void load('discover', 'initial', true)
    const preloaded = shareAction === undefined && initialSharePresentation?.shareRef === shareRef
      ? initialSharePresentation.presentation
      : undefined
    const resolvePromise = preloaded !== undefined
      ? Promise.resolve(preloaded)
      : resolveExtensionSharePresentation(shareRef, controller.signal)
    void resolvePromise
      .then(async presentation => {
        if (controller.signal.aborted) return
        if (presentation.kind === 'catalog') {
          if (shareAction !== undefined) {
            await executeExtensionShareAuthorAction(presentation.detail, shareAction, {
              openWorld: target => {
                onShareExit?.()
                arkmeUi.showUserWorld(target)
              },
              openPrivateChat: async target => {
                const result = await callArkme<ArkmeOpenPrivateChatResult>('chat.private.open', {
                  peerUserId: target.userId,
                  displayName: target.displayName,
                }, controller.signal)
                if (controller.signal.aborted) return
                onShareExit?.()
                onPrivateChatOpened?.(result.source)
              },
            })
            return
          }
          preserveResolvedShareDetail.current = true
          if (onShareResolved !== undefined) {
            onShareResolved(presentation.detail.extension_id)
          } else {
            setDetailRequestedExtensionId(presentation.detail.extension_id); setDetail(presentation.detail); setDetailBusy(false)
            onShareExit?.()
          }
        } else {
          if (shareAction !== undefined) throw new Error('当前分享链接无法解析 Arkme 作者')
          setDetailRequestedExtensionId(undefined); setDetail(undefined); setDetailBusy(false); setSharedDetail(presentation.detail)
        }
      })
      .catch(caught => {
        if ((caught as Error).name !== 'AbortError' && !controller.signal.aborted) {
          setDetailBusy(false)
          setDetailError(caught instanceof Error ? caught.message : String(caught))
        }
      })
    return () => { controller.abort() }
  }, [shareRef, shareAction, initialSharePresentation])

  const switchTab = (target: Tab) => {
    if (shareRef !== undefined) { setSharedDetail(undefined); onShareExit?.() }
    const selection = extensionTabSelection(tab, target, loadedTabs)
    tabRef.current = target
    if (selection.changed) {
      setTab(target); setError(''); resetDetailSelection(true)
    }
    void load(target, selection.mode)
  }

  useEffect(() => {
    if (initialAuthorFilter === undefined) return
    setTab('discover')
    setCategory('all')
    setAuthorFilter(current => current?.ownerUserId === initialAuthorFilter.ownerUserId
      && current.ownerName === initialAuthorFilter.ownerName
      ? current
      : initialAuthorFilter)
  }, [initialAuthorFilter?.ownerUserId, initialAuthorFilter?.ownerName])

  const reenableQuarantinedExtension = async (extensionId: string, packageName: string) => {
    setActionBusyExtensionId(extensionId); setInstallError(''); setRestartNotice('')
    try {
      await callArkme('extensions.quarantine.reenable', { packageName })
      setRestartNotice('正在重新启用扩展并重启 DSH；如果扩展仍然加载失败，将继续保持停用。')
    } catch (caught) {
      setActionBusyExtensionId(undefined)
      setInstallError(caught instanceof Error ? caught.message : String(caught))
    }
  }

  const publishMyExtension = async (item: ArkmeMyExtensionItem, value: ArkmeExtensionPublishFormValue) => {
    setPublishBusy(true); setPublishError('')
    try {
      const mutation = nextExtensionPublishMutation(publishMutation.current, item.ownedRef, value.version, () => crypto.randomUUID())
      publishMutation.current = mutation
      const { iconFile, ...publishValue } = value
      const result = await callArkme<ArkmeExtensionPublishResult>('extensions.mine.publish', {
        ownedRef: item.ownedRef,
        ...publishValue,
        clientMutationId: mutation.id,
      })
      if (result.status !== 'published') throw new Error(result.error_message || result.validation_error_message || `发布尚未完成，请打开“发布记录”查询。发布编号：${result.publish_session_id ?? '见发布记录'}`)
      publishMutation.current = undefined
      setPublishItem(undefined)
      await load('mine', 'refresh')
      if (iconFile !== undefined) {
        try {
          await extensionSdk.setExtensionIcon(result.extension_id, iconFile)
          await load('mine', 'refresh')
          setRestartNotice('扩展已发布，头像已同步。')
        } catch (iconError) {
          setInstallError(`扩展已发布，但头像上传失败：${iconError instanceof Error ? iconError.message : String(iconError)}`)
        }
      }
    } catch (caught) {
      setPublishError(caught instanceof Error ? caught.message : String(caught))
    } finally {
      setPublishBusy(false)
    }
  }

  const saveMyExtensionEdit = async (item: ArkmeMyExtensionItem, value: ArkmeExtensionEditFormValue) => {
    const published = item.published
    if (published === undefined) return
    const extensionId = published.extensionId
    const mutation = nextExtensionEditMutation(editMutation.current, extensionId, value, () => crypto.randomUUID())
    editMutation.current = mutation
    setEditBusy(true); setEditError(''); setRestartNotice('')
    try {
      const baseline = publishedItems.find(candidate => candidate.extension_id === extensionId) ?? {
        extension_id: extensionId,
        name: item.name,
        description: item.description,
        visibility: published.visibility,
        ...(published.version === undefined ? {} : { version: published.version }),
        ...(published.iconRef === undefined ? {} : { icon_ref: published.iconRef }),
        ...(published.previewImages === undefined ? {} : { preview_images: published.previewImages }),
        ...(published.previewRevision === undefined ? {} : { preview_revision: published.previewRevision }),
      }
      const result = await saveExtensionEdit({ extension: baseline, value, clientMutationId: mutation.id }, {
        updateMetadata: async (targetExtensionId, input) => await extensionSdk.updateExtensionMetadata(targetExtensionId, input),
        setIcon: async (targetExtensionId, file) => await extensionSdk.setExtensionIcon(targetExtensionId, file),
      })
      const nextItem = applyEditedMyExtension(item, result.extension)
      setMyExtensions(current => current.map(candidate => candidate.ownedRef === item.ownedRef
        ? applyEditedMyExtension(candidate, result.extension)
        : candidate))
      setDiscoverItems(current => current.map(candidate => candidate.extension_id === extensionId
        ? { ...candidate, ...result.extension, ...mergeFreshCapabilityCompat(result.extension, candidate) }
        : candidate))
      setPublishedItems(current => current.some(candidate => candidate.extension_id === extensionId)
        ? current.map(candidate => candidate.extension_id === extensionId
          ? { ...candidate, ...result.extension, ...mergeFreshCapabilityCompat(result.extension, candidate) }
          : candidate)
        : [result.extension, ...current])
      setDetail(current => current?.extension_id === extensionId
        ? { ...current, ...result.extension, ...mergeFreshCapabilityCompat(result.extension, current) }
        : current)
      setEditItem(nextItem)
      await load('mine', 'refresh')
      if (result.kind === 'metadata-saved-icon-failed') {
        setEditError(`资料已保存，但头像更新失败：${result.error}`)
        return
      }
      editMutation.current = undefined
      setEditItem(undefined)
      setRestartNotice('扩展信息已更新。')
    } catch (caught) {
      await load('mine', 'refresh')
      setEditError(caught instanceof Error ? caught.message : String(caught))
    } finally {
      setEditBusy(false)
    }
  }

  const updateCount = actionableExtensionUpdates(updates).length
  const normalizedQuery = query.trim().toLocaleLowerCase()
  const matchesQuery = (name: string, description: string) => normalizedQuery === ''
    || name.toLocaleLowerCase().includes(normalizedQuery)
    || description.toLocaleLowerCase().includes(normalizedQuery)
  const visibleItems = (authorFilter === undefined
    ? mergeExtensionDiscoverItems(discoverItems, publishedItems)
    : discoverItems)
    .filter(item => matchesQuery(item.name, item.description))
    .filter(item => {
      if (legacyDshIsolated) return !isMiniAppArtifact(item)
      if (scopeFilter === 'all') return true
      const miniApp = isMiniAppArtifact(item)
      return scopeFilter === 'miniapp' ? miniApp : !miniApp
    })
  const openLatestMiniAppSession = async (session: DesktopMiniAppSessionSummary) => {
    if (miniAppOpeningId === session.extensionId) return
    setInstallError('')
    setMiniAppOpeningId(session.extensionId)
    try {
      const result = await openPreloadedMiniAppSessionInWindowOrFallback(session)
      if (result.mode === 'modal') {
        setMiniAppPlayer({ session: result.session })
      }
    } catch (err) {
      setInstallError(err instanceof Error ? err.message : '打开移动端小程序桌面体验失败')
    } finally {
      setMiniAppOpeningId(undefined)
    }
  }
  const publishedItemsById = new Map(publishedItems.map(item => [item.extension_id, item]))
  const capabilityCompatForMyItem = (item: ArkmeMyExtensionItem) => {
    const extensionId = item.published?.extensionId
    const cached = extensionId !== undefined ? publishedItemsById.get(extensionId) : undefined
    return mergeFreshCapabilityCompat(
      {
        platform_capabilities: item.published?.platformCapabilities,
        pending_capability_upgrades: item.published?.pendingCapabilityUpgrades,
      },
      cached,
    )
  }
  const pendingUpgradesForMyItem = (item: ArkmeMyExtensionItem): MiniAppPlatformCapability[] => {
    const extensionId = item.published?.extensionId
    const miniApp = isMiniAppArtifact({
      ...(item.published?.artifactKind === undefined ? {} : { artifact_kind: item.published.artifactKind }),
      ...(extensionId === undefined ? {} : { extension_id: extensionId }),
    })
    if (!miniApp) return []
    const merged = capabilityCompatForMyItem(item)
    return resolvePendingCapabilityDetails(merged.pending_capability_upgrades, merged.platform_capabilities)
  }
  const pendingUpgradeItems = myExtensions.filter(item => pendingUpgradesForMyItem(item).length > 0)
  const pendingUpgradeCount = pendingUpgradeItems.length > 0
    ? pendingUpgradeItems.length
    : (pendingUpgradeSummary?.pending_app_count ?? 0)
  const matchingCapabilityUpgradeItems = upgradeCapabilityFilter
    ? pendingUpgradeItems.filter(item => pendingUpgradesForMyItem(item).some(cap => cap.capability_id === upgradeCapabilityFilter))
    : pendingUpgradeItems
  const scopedMyExtensions = legacyDshIsolated
    ? myExtensions.filter(item => !isMiniAppArtifact({
      ...(item.published?.artifactKind === undefined ? {} : { artifact_kind: item.published.artifactKind }),
      ...(item.published?.extensionId === undefined ? {} : { extension_id: item.published.extensionId }),
    }))
    : myExtensions
  const visibleMyExtensions = upgradeOnly
    ? matchingCapabilityUpgradeItems
    : scopedMyExtensions
  const pendingUpgradeSummaryHint = pendingUpgradeSummary?.capabilities
    ?.map(cap => cap.author_upgrade_hint?.trim() || cap.title)
    .filter(Boolean)
    .slice(0, 2)
    .join(' · ') || ''
  useEffect(() => {
    if (detailOnly || legacyDshIsolated) return
    let active = true
    void callArkme<DesktopMiniAppSessionSummary | null>('miniapps.desktop.latest')
      .then((session) => { if (active && session) setLatestMiniAppSession(session) })
      .catch(() => undefined)
    return () => { active = false }
  }, [tab, detailOnly, legacyDshIsolated])
  const visibleInstalled = installed.filter(item => matchesQuery(item.manifest.name, item.manifest.description))
  const visibleUpdates = actionableExtensionUpdates(updates).filter(item => {
    const local = installed.find(installedItem => installedItem.extensionId === item.extension_id)
    return matchesQuery(local?.manifest.name ?? item.extension_id, local?.manifest.description ?? '')
  })
  const iconRefFor = (extensionId: string): string | undefined => discoverItems.find(item => item.extension_id === extensionId)?.icon_ref
    ?? publishedItems.find(item => item.extension_id === extensionId)?.icon_ref
    ?? myExtensions.find(item => item.published?.extensionId === extensionId)?.published?.iconRef
  const busy = loadingTab === tab || sharedDetailBusy
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== 'Escape') return
      if (editItem !== undefined && !editBusy) { editMutation.current = undefined; setEditItem(undefined) }
      else if (publishItem !== undefined && !publishBusy) { publishMutation.current = undefined; setPublishItem(undefined) }
      else if (restartPrompt !== undefined && !restarting) setRestartPrompt(undefined)
      else if (authorCardOpen) setAuthorCardOpen(false)
      else if (detailModalOpen) closeDetail()
      else if (restartPrompt === undefined && displayMode === 'dialog') onClose?.()
    }
    document.addEventListener('keydown', onKeyDown)
    return () => { document.removeEventListener('keydown', onKeyDown) }
  }, [authorCardOpen, closeOnDetailClose, detailModalOpen, displayMode, editBusy, editItem, onClose, publishBusy, publishItem, restartPrompt, restarting])

  const renderTabNavigation = (inline: boolean) => <nav
    style={inline ? styles.marketPageTabs : styles.tabs}
    role="tablist"
    aria-label={tr("市集页面导航")}
    {...(inline ? { 'data-market-page-tabs': 'inline', 'data-arkme-window-drag-region': 'marketplace' } : {})}
  >
    {(Object.keys(TAB_LABELS) as Tab[]).map(value => <button data-arkme-feedback="neutral"
      key={value} type="button" role="tab" aria-selected={tab === value}
      style={{
        ...(inline ? styles.marketPageTab : styles.tab),
        ...(tab === value ? (inline ? styles.marketPageActiveNav : styles.activeTab) : {}),
      }}
      {...(inline ? { 'data-market-page-nav-state': tab === value ? 'selected' : 'idle' } : {})}
      onClick={() => { switchTab(value) }}
    >
      <span style={inline
        ? styles.marketPageNavLabel
        : { ...styles.tabLabel, ...(tab === value ? styles.activeTabLabel : {}) }}>
        {TAB_LABELS[value]}
        {value === 'updates' && updateCount > 0 && <span style={{
          ...styles.count,
          ...(inline ? styles.marketPageNavCount : {}),
        }}>{updateCount}</span>}
      </span>
    </button>)}
  </nav>

  const detailOverlayNode = detailModalOpen ? <ArkmeExtensionDetailModalView {...detailCtrl.modalViewProps} /> : null

  if (detailOnly) {
    const detailOnlyView = <>
      {detailOverlayNode}
      {restartPrompt !== undefined && <ArkmeExtensionRestartDialog
        kind={restartPrompt.kind}
        restarting={restarting}
        onLater={() => { setRestartPrompt(undefined) }}
        onRestart={() => { void restartNow() }}
      />}
      {miniAppPlayer !== undefined && <ArkmeMiniAppPlayerModal
        session={miniAppPlayer.session}
        {...(miniAppPlayer.shareUrl === undefined ? {} : { shareUrl: miniAppPlayer.shareUrl })}
        onClose={() => { setMiniAppPlayer(undefined) }}
      />}
    </>
    return typeof document === 'undefined' ? detailOnlyView : createPortal(detailOnlyView, document.body)
  }

  const dialog = <div style={displayMode === 'page' ? styles.pageBackdrop : styles.backdrop} onMouseDown={event => {
    if (displayMode === 'dialog' && event.target === event.currentTarget) onClose?.()
  }}>
  <section
    style={displayMode === 'page' ? styles.pageDialog : styles.dialog}
    {...(displayMode === 'dialog' ? { role: 'dialog', 'aria-modal': true } : { role: 'region' })}
    aria-labelledby="arkme-marketplace-title"
  >
  <div style={{ ...styles.shell, ...(displayMode === 'page' ? styles.pageShell : {}) }} aria-label={tr("Arkme 市集")}>
    {displayMode === 'dialog' && <header style={styles.header}>
      <h2 id="arkme-marketplace-title" style={styles.title}>{tr("市集")}</h2>
      {detail?.share !== undefined && <button data-arkme-feedback="neutral"
        type="button"
        style={{ ...styles.iconButton, position: 'relative' }}
        aria-label={tr("复制扩展链接")}
        title={tr("复制链接")}
        onClick={() => { setShareNotice(''); void copyShareLink() }}
      ><LinkIcon />{shareNotice !== '' && <span role="status" style={styles.detailCopyNotice}>{shareNotice}</span>}</button>}
      <ArkmeCloseButton data-arkme-feedback="neutral"
        type="button" style={styles.iconButton} aria-label={tr("关闭市集")} title={tr("关闭")}
        onClick={onClose}
       />
    </header>}
    {displayMode === 'page' && <header
      data-arkme-window-drag-region="marketplace"
      style={{ ...styles.marketPageHeader, ...(legacyDshIsolated ? { gap: 18 } : {}) }}
      data-market-header-layer="primary"
      {...(legacyDshIsolated ? { 'data-legacy-dsh-market-header': 'true' } : {})}
    >
      {legacyDshIsolated && onBackToUnifiedMarket !== undefined && <button
        type="button"
        data-arkme-feedback="neutral"
        data-legacy-dsh-back-to-unified="true"
        style={{
          height: 30,
          padding: '0 10px',
          borderRadius: 8,
          border: `1px solid ${colors.border}`,
          background: colors.surface,
          color: colors.text,
          font: 'inherit',
          fontSize: 12,
          fontWeight: 500,
          cursor: 'pointer',
          flex: 'none',
          display: 'inline-flex',
          alignItems: 'center',
          gap: 4,
        }}
        onClick={onBackToUnifiedMarket}
      >{tr('← 返回市集')}</button>}
      <h2 id="arkme-marketplace-title" style={styles.marketPageTitle}>
        {legacyDshIsolated ? tr('桌面插件') : tr('市集')}
      </h2>
      {legacyDshIsolated && <span
        style={{
          padding: '2px 7px',
          borderRadius: 999,
          fontSize: 10.5,
          fontWeight: 600,
          color: colors.secondary,
          background: colors.subtle,
          flex: 'none',
        }}
      >{tr('旧版 DSH')}</span>}
      {renderTabNavigation(true)}
      {!legacyDshIsolated && <button
        type="button"
        data-arkme-feedback="neutral"
        data-arkme-marketplace-sticker-entry="true"
        style={{
          marginLeft: 'auto',
          height: 30,
          padding: '0 12px',
          borderRadius: 8,
          border: `1px solid ${colors.border}`,
          background: colors.surface,
          color: colors.text,
          fontSize: 12.5,
          fontWeight: 500,
          cursor: 'pointer',
          flex: 'none',
        }}
        onClick={() => { setStickerMarketOpen(true) }}
      >{tr('表情包市场')}</button>}
    </header>}
    {displayMode === 'dialog' && renderTabNavigation(false)}
    {displayMode === 'page' && tab === 'discover' && <div style={styles.marketplaceToolbar} data-market-header-layer="secondary">
      <input
        value={searchQuery}
        onChange={event => { setSearchQuery(event.target.value) }}
        style={styles.searchBox}
        type="search"
        aria-label={tr("搜索扩展、功能或作者")}
        placeholder={tr("搜索扩展、功能或作者…")}
      />
      {authorFilter !== undefined && <span style={styles.marketplaceAuthorFilter} data-marketplace-author-filter="true">
        <span style={styles.marketplaceAuthorFilterLabel}>{authorFilter.ownerName === '我' ? '我的全部插件' : tr("{v0} 的全部插件", { v0: authorFilter.ownerName })}</span>
        <button data-arkme-feedback="neutral"
          type="button"
          style={styles.marketplaceAuthorFilterClear}
          aria-label={tr("清除作者 {v0} 筛选", { v0: authorFilter.ownerName })}
          title={tr("清除作者筛选")}
          onClick={() => { setAuthorFilter(undefined) }}
        >×</button>
      </span>}
      <div style={styles.discoverControls}>
        {!legacyDshIsolated && <div role="group" aria-label={tr("使用范围筛选")} style={{ display: 'inline-flex', alignItems: 'center', gap: 4, padding: 2, borderRadius: 9, border: `1px solid ${colors.border}`, background: colors.surface }}>
          {([
            ['all', tr('全部')],
            ['desktop', tr('桌面端')],
            ['miniapp', tr('移动端小程序')],
          ] as const).map(([value, label]) => (
            <button
              key={value}
              type="button"
              data-marketplace-scope-filter={value}
              aria-pressed={scopeFilter === value}
              onClick={() => setScopeFilter(value)}
              style={{
                height: 28,
                padding: '0 10px',
                border: 0,
                borderRadius: 7,
                cursor: 'pointer',
                font: 'inherit',
                fontSize: 12,
                fontWeight: scopeFilter === value ? 600 : 500,
                background: scopeFilter === value ? colors.accentSoft : 'transparent',
                color: scopeFilter === value ? colors.accent : colors.secondary,
              }}
            >{label}</button>
          ))}
        </div>}
        <MarketplaceMenu
          ariaLabel={tr("扩展分类")}
          triggerLabel={tr("分类：{v0}", { v0: selectedCategoryName })}
          value={category}
          options={categoryOptions}
          searchable
          searchPlaceholder={tr("搜索扩展分类")}
          emptySearchLabel={tr("未找到相关分类")}
          {...(classificationHint === undefined ? {} : { hint: classificationHint })}
          onChange={value => {
            setCategory(value)
            if (value !== 'all') setAuthorFilter(undefined)
          }}
        />
        <MarketplaceMenu
          ariaLabel={tr("扩展排序")}
          triggerLabel={tr("排序：{v0}", { v0: MARKET_SORTS.find(option => option.value === sort)?.label
            ?? MARKET_SORTS.find(option => option.value === DEFAULT_MARKETPLACE_SORT)?.label
            ?? '评分最高' })}
          value={sort}
          options={MARKET_SORTS}
          available={sortingEnabled}
          unavailableHint={tr("排序接口暂未同步，当前保持最新创建。")}
          onChange={value => {
            setSort(value)
            writeMarketplaceSortPreference(currentUserId, value)
          }}
        />
      </div>
    </div>}
    <main
      ref={displayMode === 'page' ? discoverListRef : undefined}
      style={{ ...styles.list, ...(displayMode === 'page' ? { padding: '22px 32px 32px' } : {}) }}
      onScroll={event => {
        if (displayMode !== 'page' || tab !== 'discover') return
        const target = event.currentTarget
        if (shouldLoadMoreDiscoverPage(target)) void loadMoreDiscoverPage()
      }}
    >
      {error !== '' && <div style={styles.error}>{error}</div>}
      {refreshError !== '' && <div style={styles.error} role="alert">{refreshError}</div>}
      {installError !== '' && <div style={styles.error}>{installError}</div>}
      {installTask !== undefined && !installTask.done && <div style={styles.installStatus} role="status">
        {installTask.message}
        {installTask.phase === 'downloading' && installTask.downloadedBytes !== undefined
          ? ` · ${formatExtensionBytes(installTask.downloadedBytes)}${installTask.totalBytes === undefined ? '' : ` / ${formatExtensionBytes(installTask.totalBytes)}`}`
          : ''}
      </div>}
      {restartNotice !== '' && <div style={styles.restartNotice} role="status">{restartNotice}</div>}
      {tab === 'discover' && discoverOwnerWarning !== ''
        && <div style={styles.restartNotice} role="status">{discoverOwnerWarning}</div>}
      {tab === 'mine' && myExtensionWarningText(myExtensionWarnings) !== ''
        && <div style={styles.restartNotice} role="status">{myExtensionWarningText(myExtensionWarnings)}</div>}
      {busy && <LoadingState />}
      {!busy && error === '' && sharedDetail !== undefined && shareRef !== undefined && <SharedExtensionDetailView
        shareRef={shareRef}
        extension={sharedDetail}
        onBack={() => { setSharedDetail(undefined); onShareExit?.() }}
      />}
      {!busy && error === '' && sharedDetail === undefined && (displayMode === 'page' || detail === undefined) && tab === 'discover' && <>
        <div style={displayMode === 'page' ? styles.communityGrid : undefined} data-extension-grid={displayMode === 'page' ? 'compact-auto-fill-directory' : undefined}>
        {visibleItems.map(item => {
          const miniApp = isMiniAppArtifact(item)
          const local = miniApp ? undefined : installed.find(installedItem => installedItem.extensionId === item.extension_id)
          const action = miniApp
            ? { label: miniAppOpeningId === item.extension_id ? '启动中…' : '体验', disabled: miniAppOpeningId === item.extension_id }
            : extensionCatalogAction(item, local?.installedVersion)
          return <ExtensionCard
            key={item.extension_id}
            item={item}
            presentation={displayMode === 'page' ? 'community' : 'list'}
            {...(local === undefined || action.label === '更新' ? { actionLabel: action.label } : {})}
            {...(local === undefined ? {} : { installed: local })}
            installTask={miniApp ? undefined : (installTask?.extensionId === item.extension_id ? installTask : undefined)}
            actionBusy={miniApp ? miniAppOpeningId === item.extension_id : actionBusyExtensionId === item.extension_id}
            onClick={() => { void inspect(item.extension_id) }}
            {...(miniApp
              ? { onAction: () => { void openMiniAppExperience(item.extension_id, item.share?.url) } }
              : (action.disabled || (installTask !== undefined && !installTask.done)
                ? {}
                : { onAction: () => { void startInstall(extensionDirectInstallTarget(item)) } }))}
            {...(local === undefined ? {} : { onToggle: (enabled: boolean) => { void toggleEnabled(item.extension_id, enabled) } })}
            onPause={() => { void controlInstall('extensions.install.pause') }}
            onResume={() => { void controlInstall('extensions.install.resume') }}
          />
        })}
        </div>
        {loadingMoreDiscover && <div role="status" style={styles.marketplaceLoadingMore}>
          <LoadingIcon />{tr("正在加载更多…")}</div>}
        {!loadingMoreDiscover && loadMoreDiscoverError !== '' && <div role="alert" style={styles.marketplaceLoadMoreRetry}>
          <span>{tr("加载更多失败")}</span>
          <button data-arkme-feedback="neutral" type="button" style={styles.marketplaceRetryButton} onClick={() => { void loadMoreDiscoverPage() }}>{tr("重试")}</button>
        </div>}
        {visibleItems.length === 0 && (authorFilter === undefined
          ? <EmptyState tab={tab} />
          : <div style={styles.empty} data-marketplace-author-empty="true">
              <span style={styles.emptyIcon}><ArkmeExtensionIcon size={22} /></span>
              <span style={styles.emptyTitle}>{tr("暂无插件")}</span>
              <span style={styles.emptyDesc}>{tr("该作者暂未发布公开插件")}</span>
            </div>)}
      </>}
      {sharedDetail === undefined && (displayMode === 'page' || detail === undefined) && tab === 'mine' && latestMiniAppSession !== undefined && (
          <div
            data-latest-miniapp-banner="true"
            style={{
              display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 12,
              marginBottom: 12, padding: '12px 14px', borderRadius: 12,
              border: `1px solid ${colors.border}`, background: colors.accentSoft,
            }}
          >
            <div style={{ minWidth: 0, flex: 1 }}>
              <div style={{ fontSize: 13, fontWeight: 650, color: colors.text }}>
                {tr('刚生成的移动端小程序「{v0}」已就绪', { v0: latestMiniAppSession.name })}
              </div>
              <div style={{ fontSize: 12, color: colors.secondary, marginTop: 2 }}>
                v{latestMiniAppSession.version} · {tr('可直接在桌面端体验并实时查看 window.mp 接口诊断')}
              </div>
            </div>
            <button
              type="button"
              data-arkme-feedback="primary"
              style={{ ...styles.installSmall, background: ARKME_EXTENSION_PRIMARY_ACTION_BG, color: ARKME_EXTENSION_PRIMARY_ACTION_FG }}
              onClick={() => { void openLatestMiniAppSession(latestMiniAppSession) }}
            >{tr('立即体验')}</button>
          </div>
        )}
      {!busy && error === '' && sharedDetail === undefined && (displayMode === 'page' || detail === undefined) && tab === 'mine' && <>
        <ArkmeExtensionPublishHistory sdk={extensionSdk} onPublished={() => { setRestartNotice('扩展已发布。'); void load('mine', 'refresh') }} />
        {pendingUpgradeCount > 0 && (
          <div
            data-miniapp-upgrade-summary="true"
            style={{
              display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 12,
              marginBottom: 12, padding: '10px 14px', borderRadius: 12,
              border: `1px solid ${colors.border}`, background: colors.accentSoft,
            }}
          >
            <div style={{ minWidth: 0, flex: 1 }}>
              <div style={{ fontSize: 13, fontWeight: 650, color: colors.text }}>
                {tr('平台新增能力：{v0} 个小程序可一键升级兼容', { v0: String(pendingUpgradeCount) })}
              </div>
              {pendingUpgradeSummaryHint !== '' && (
                <div style={{ fontSize: 12, color: colors.secondary, marginTop: 2 }}>
                  {pendingUpgradeSummaryHint}
                </div>
              )}
            </div>
            <button
              type="button"
              data-arkme-feedback="neutral"
              data-miniapp-upgrade-filter-toggle="true"
              aria-pressed={upgradeOnly}
              style={styles.restartLater}
              onClick={() => {
                setUpgradeOnly(current => {
                  const next = !current
                  if (!next) setUpgradeCapabilityFilter(undefined)
                  return next
                })
              }}
            >{upgradeOnly ? tr('查看全部') : tr('仅看可升级')}</button>
          </div>
        )}
        {upgradeOnly && visibleMyExtensions.length === 0 && myExtensions.length > 0 && (
          <div
            data-miniapp-upgrade-empty="true"
            style={{
              padding: '16px 14px',
              borderRadius: 12,
              border: `1px solid ${colors.border}`,
              background: colors.surface,
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'space-between',
              gap: 12,
              marginBottom: 10,
            }}
          >
            <div style={{ fontSize: 13, color: colors.secondary }}>
              {upgradeCapabilityFilter
                ? tr('当前作品均已完成该项平台能力适配。')
                : tr('当前没有需要升级兼容的小程序。')}
            </div>
            <button
              type="button"
              data-arkme-feedback="neutral"
              style={styles.restartLater}
              onClick={() => {
                setUpgradeOnly(false)
                setUpgradeCapabilityFilter(undefined)
              }}
            >{tr('查看全部')}</button>
          </div>
        )}
        {visibleMyExtensions.map(item => {
          const extensionId = item.published?.extensionId
          const miniApp = isMiniAppArtifact({
            ...(item.published?.artifactKind === undefined ? {} : { artifact_kind: item.published.artifactKind }),
            ...(extensionId === undefined ? {} : { extension_id: extensionId }),
          })
          const local = !miniApp && extensionId !== undefined ? installed.find(candidate => candidate.extensionId === extensionId) : undefined
          const itemCompat = capabilityCompatForMyItem(item)
          const itemPendingUpgrades = pendingUpgradesForMyItem(item)
          return <MyExtensionCard
            key={item.ownedRef}
            item={item}
            experienceBusy={extensionId !== undefined && miniAppOpeningId === extensionId}
            deleteBusy={extensionId !== undefined && actionBusyExtensionId === extensionId}
            {...(itemPendingUpgrades.length > 0 && extensionId !== undefined ? {
              pendingCapabilityUpgrades: itemPendingUpgrades,
              onUpgradeWithArko: () => {
                launchArkoMiniAppUpgrade(
                  {
                    extensionId,
                    name: item.name,
                    ...(item.published?.version === undefined ? {} : { version: item.published.version }),
                  },
                  itemPendingUpgrades,
                )
              },
            } : {})}
            {...(local === undefined ? {} : {
              installed: local,
              toggleBusy: actionBusyExtensionId === extensionId,
              onToggle: (enabled: boolean) => { void toggleEnabled(extensionId!, enabled) },
            })}
            {...(miniApp && extensionId !== undefined ? {
              onExperience: () => { void openMiniAppExperience(extensionId, item.published?.share?.url) },
            } : {})}
            onRefresh={() => { void load('mine', 'refresh') }}
            {...(extensionId !== undefined ? {
              onDelete: () => { void deletePublishedExtension(extensionId) },
            } : {})}
            onPublish={() => { publishMutation.current = undefined; setPublishError(''); setPublishItem(item) }}
            onEdit={() => {
              editMutation.current = undefined; setEditError('')
              setEditItem(item)
            }}
			onOpen={() => {
				const published = item.published
				if (published === undefined) return
				openDetailDirectly(published.extensionId, {
					extension_id: published.extensionId,
					name: item.name,
					description: item.description,
					visibility: published.visibility,
					...(published.status === undefined ? {} : { status: published.status }),
					...(published.revocationReason === undefined ? {} : { revocation_reason: published.revocationReason }),
					...(published.createdAt === undefined ? {} : { created_at: published.createdAt }),
					...(published.updatedAt === undefined ? {} : { updated_at: published.updatedAt }),
					...(published.latestPublish === undefined ? {} : { latest_publish: published.latestPublish }),
					...(published.artifactKind === undefined ? {} : { artifact_kind: published.artifactKind }),
					...(published.version === undefined ? {} : { version: published.version, latest_stable_version: published.version }),
					...(published.iconRef === undefined ? {} : { icon_ref: published.iconRef }),
					...(published.previewImages === undefined ? {} : { preview_images: published.previewImages }),
					...(published.previewRevision === undefined ? {} : { preview_revision: published.previewRevision }),
					...(itemCompat.platform_capabilities === undefined ? {} : { platform_capabilities: itemCompat.platform_capabilities }),
					...(itemCompat.pending_capability_upgrades === undefined ? {} : { pending_capability_upgrades: itemCompat.pending_capability_upgrades }),
					...(published.source === undefined ? {} : { source: published.source }),
					...(published.share === undefined ? {} : { share: published.share }),
				})
			}}
          />
        })}
        {upgradeOnly && myExtensions.length > 0 && visibleMyExtensions.length === 0 && (
          <div style={styles.empty} data-miniapp-upgrade-empty="true">
            <span style={styles.emptyIcon}><ArkmeExtensionIcon size={22} /></span>
            <span style={styles.emptyTitle}>{tr('暂无待升级兼容的小程序')}</span>
            <span style={styles.emptyDesc}>{tr('你的小程序均已适配当前平台推荐能力。')}</span>
            <button
              type="button"
              data-arkme-feedback="neutral"
              style={{ ...styles.restartLater, marginTop: 10 }}
              onClick={() => { setUpgradeOnly(false); setUpgradeCapabilityFilter(undefined) }}
            >{tr('查看全部')}</button>
          </div>
        )}
        {myExtensions.length === 0 && <EmptyState tab="mine" />}
      </>}
      {!busy && error === '' && sharedDetail === undefined && detail === undefined && tab === 'installed' && <>
        <div style={styles.lifecycleList} data-extension-lifecycle-list="installed">
          {visibleInstalled.map(item => {
            const quarantineEntry = desktopQuarantine?.active === true
              ? desktopQuarantine.entries.find(entry => entry.extensionId === item.extensionId && !entry.resolved)
              : undefined
            return <ArkmeExtensionLifecycleRow
              key={item.extensionId}
              item={mergeInstalledExtensionCatalogItem(
                item, lifecycleCatalogItems[item.extensionId], iconRefFor(item.extensionId),
              )}
              installed={item}
              kind="installed"
              actionBusy={actionBusyExtensionId === item.extensionId}
              {...(quarantineEntry === undefined ? {} : {
                quarantineReason: desktopQuarantine?.failureSummary ?? '扩展启动时加载失败，已自动停用',
              })}
              onOpen={() => { void inspect(item.extensionId) }}
              onToggle={enabled => {
                if (enabled && quarantineEntry !== undefined) {
                  void reenableQuarantinedExtension(item.extensionId, quarantineEntry.packageName)
                } else {
                  void toggleEnabled(item.extensionId, enabled)
                }
              }}
            />
          })}
        </div>
        {visibleInstalled.length === 0 && <EmptyState tab="installed" />}
      </>}
      {!busy && error === '' && sharedDetail === undefined && detail === undefined && tab === 'updates' && <>
        <div style={styles.lifecycleList} data-extension-lifecycle-list="updates">
        {visibleUpdates.map(item => {
          const local = installed.find(installedItem => installedItem.extensionId === item.extension_id)
          if (local === undefined) return null
          const catalogItem = mergeInstalledExtensionCatalogItem(
            local, lifecycleCatalogItems[item.extension_id], iconRefFor(item.extension_id),
          )
          const canAct = installTask === undefined || installTask.done
          return <ArkmeExtensionLifecycleRow
            key={item.extension_id}
            item={catalogItem}
            installed={local}
            kind="update"
            actionBusy={actionBusyExtensionId === item.extension_id}
            installTask={installTask?.extensionId === item.extension_id ? installTask : undefined}
            onOpen={() => { void inspect(item.extension_id) }}
            {...(!canAct || !item.update_available || item.revoked ? {} : { onUpdate: () => {
              void startInstall({
                extensionId: item.extension_id,
                ...(item.latest_version === undefined ? {} : { version: item.latest_version }),
              })
            } })}
            onPause={() => { void controlInstall('extensions.install.pause') }}
            onResume={() => { void controlInstall('extensions.install.resume') }}
          />
        })}
        </div>
        {visibleUpdates.length === 0 && <EmptyState tab="updates" />}
      </>}
    </main>
    {detailOverlayNode}
    {restartPrompt !== undefined && <ArkmeExtensionRestartDialog
      kind={restartPrompt.kind}
      restarting={restarting}
      onLater={() => { setRestartPrompt(undefined) }}
      onRestart={() => { void restartNow() }}
    />}
    {publishItem !== undefined && <ArkmeExtensionPublishDialog
      item={publishItem}
      busy={publishBusy}
      error={publishError}
      onCancel={() => { if (!publishBusy) { publishMutation.current = undefined; setPublishItem(undefined) } }}
      onSubmit={value => { void publishMyExtension(publishItem, value) }}
    />}
    {editItem !== undefined && <ArkmeExtensionEditDialog
      item={editItem}
      busy={editBusy}
      error={editError}
      onCancel={() => { if (!editBusy) { editMutation.current = undefined; setEditItem(undefined) } }}
      onSubmit={value => { void saveMyExtensionEdit(editItem, value) }}
    />}
    {miniAppPlayer !== undefined && <ArkmeMiniAppPlayerModal
      session={miniAppPlayer.session}
      {...(miniAppPlayer.shareUrl === undefined ? {} : { shareUrl: miniAppPlayer.shareUrl })}
      onClose={() => { setMiniAppPlayer(undefined) }}
    />}
    {stickerMarketOpen && <ArkmeStickerMarketModal
      onClose={() => { setStickerMarketOpen(false) }}
      onLaunchWorkshop={context => {
        setStickerMarketOpen(false)
        arkmeStickerPackStore.openWorkshop(context)
      }}
    />}
  </div>
  </section>
  </div>

  if (displayMode === 'page' || typeof document === 'undefined') return dialog
  return createPortal(dialog, document.body)
}

export { ArkmeExtensionPreviewGallery, arkmeExtensionPreviewUrl, extensionPreviewSelection } from './ArkmeExtensionPreviewGallery.js'
