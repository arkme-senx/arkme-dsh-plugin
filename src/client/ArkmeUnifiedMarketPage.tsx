// PARITY_SPEC: docs/feature-parity/unified-market-desktop.md (跨端对齐必读：桌面端统一市集、4类作品回流与老DSH插件强隔离)
import { Component, Suspense, lazy, useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore, type CSSProperties, type ReactNode } from 'react'
import { ArrowLeft } from '@phosphor-icons/react/dist/icons/ArrowLeft'
import { ArrowsClockwise } from '@phosphor-icons/react/dist/icons/ArrowsClockwise'
import { CaretRight } from '@phosphor-icons/react/dist/icons/CaretRight'
import { CheckCircle } from '@phosphor-icons/react/dist/icons/CheckCircle'
import { GameController } from '@phosphor-icons/react/dist/icons/GameController'
import { MagnifyingGlass } from '@phosphor-icons/react/dist/icons/MagnifyingGlass'
import { MusicNote } from '@phosphor-icons/react/dist/icons/MusicNote'
import { Palette } from '@phosphor-icons/react/dist/icons/Palette'
import { Play } from '@phosphor-icons/react/dist/icons/Play'
import { PuzzlePiece } from '@phosphor-icons/react/dist/icons/PuzzlePiece'
import { SlidersHorizontal } from '@phosphor-icons/react/dist/icons/SlidersHorizontal'
import { Smiley } from '@phosphor-icons/react/dist/icons/Smiley'
import { Sparkle } from '@phosphor-icons/react/dist/icons/Sparkle'
import { SquaresFour } from '@phosphor-icons/react/dist/icons/SquaresFour'
import { X } from '@phosphor-icons/react/dist/icons/X'
import {
  validateAppearanceTheme,
  validateMessageCardLayout,
  type AppearanceTheme,
  type MessageCardLayout,
} from '../appearance-theme.js'
import type { ArkmeMyExtensionItem, ArkmeMyExtensionPage } from '../extensions/owned-types.js'
import {
  mergeFreshCapabilityCompat,
  resolvePendingCapabilityDetails,
  type ArkmeExtensionCatalogItem,
  type ArkmeExtensionCatalogPage,
  type ArkmeExtensionPublishResult,
  type ArkmeExtensionUpdateResolution,
  type MiniAppPendingCapabilityUpgradeSummary,
  type MiniAppPlatformCapability,
} from '../extensions/types.js'
import type { DesktopMiniAppSessionSummary } from '../miniapps/desktop-runtime.js'
import { openMiniAppInWindowOrFallback } from './miniapp-window.js'
import type {
  MusicWorkListPage,
  MusicWorkPublicSort,
  MusicWorkPublishResult,
  MusicWorkSummaryView,
} from '../music-work-contract.js'
import {
  sanitizeWorkshopLaunchPayload,
  type StickerPackAuthorListResponse,
  type StickerPackMarketListResponse,
  type StickerPackSubscriptionMutateResponse,
  type StickerPackSubscriptionsListResponse,
  type StickerPackSummary,
} from '../sticker-pack-contract.js'
import type {
  ArkmeAppearanceThemeMarketItem,
  ArkmeAppearanceThemeMarketPage,
  ArkmeSourceItem,
  ArkmeTeam,
} from '../types.js'
import { createArkmeSdk } from '../sdk/index.js'
import { callArkme } from './api.js'
import { arkmeAppearanceThemeStore, useArkmeAppearanceTheme } from './appearance-theme-store.js'
import { arkmeTheme } from './arkme-theme.js'
import { arkmeAuthStore } from './auth-store.js'
import { arkmeArkoComposerDraftKey, arkmeComposerDraftStore } from './composer-draft-store.js'
import { ArkmeDshEnginePanel } from './ArkmeDshEnginePanel.js'
import { ArkmeExtensionAvatar } from './ArkmeExtensionAvatar.js'
import { useDesktopDshEngine } from './desktop-engine-store.js'
import {
  ArkmeExtensionPublishDialog,
  type ArkmeExtensionPublishFormValue,
} from './ArkmeExtensionPublishDialog.js'
import { ArkmeExternalAgentMiniAppModal } from './ArkmeExternalAgentMiniAppModal.js'
import { isExternalAgentMiniAppGuideEnabled } from './external-agent-miniapp-guide.js'
import { ArkmeExtensionDetailModal } from './ArkmeExtensionDetailModal.js'
import { ArkmeMiniAppPeopleModal, type ArkmeMiniAppPeopleTarget } from './ArkmeMiniAppPeopleModal.js'
import {
  actionableExtensionUpdates,
  buildMiniAppCapabilityUpgradePrompt,
  type MarketplaceAuthorFilter,
} from './extension-market-model.js'
import { ArkmeMiniAppPlayerModal } from './ArkmeMiniAppPlayerModal.js'
import { useMiniAppCompliancePolicy } from './miniapp-compliance-store.js'
import { ArkmeStickerDetailModal } from './ArkmeStickerDetailModal.js'
import { ArkmeSubscribedStickersModal } from './ArkmeSubscribedStickersModal.js'

function createLazyArkmeMarketplace() {
  return lazy(async () => ({
    default: (await import('./ArkmeMarketplace.js')).ArkmeMarketplace,
  }))
}

class LegacyDshMarketErrorBoundary extends Component<
  {
    onBack: () => void
    onRetry: () => void
    children: ReactNode
  },
  { hasError: boolean }
> {
  override state = { hasError: false }

  static getDerivedStateFromError(): { hasError: boolean } {
    return { hasError: true }
  }

  override render(): ReactNode {
    if (!this.state.hasError) return this.props.children
    return (
      <section
        role="alert"
        data-legacy-dsh-load-error="true"
        style={{
          width: '100%',
          height: '100%',
          display: 'flex',
          flexDirection: 'column',
          alignItems: 'center',
          justifyContent: 'center',
          gap: 14,
          padding: 32,
          boxSizing: 'border-box',
          background: arkmeTheme.base,
          color: arkmeTheme.text,
        }}
      >
        <div style={{ fontSize: 15, fontWeight: 600 }}>{tr('桌面插件市集加载失败')}</div>
        <div style={{ fontSize: 13, color: arkmeTheme.secondary, textAlign: 'center', maxWidth: 380 }}>
          {tr('当前网络异常或页面资源已更新，请重试加载或返回统一市集。')}
        </div>
        <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
          <button
            type="button"
            data-legacy-dsh-retry="true"
            style={{
              height: 34,
              padding: '0 14px',
              borderRadius: 8,
              border: 0,
              background: arkmeTheme.primaryAction,
              color: arkmeTheme.onPrimaryAction,
              font: 'inherit',
              fontSize: 13,
              fontWeight: 500,
              cursor: 'pointer',
            }}
            onClick={this.props.onRetry}
          >{tr('重试加载')}</button>
          <button
            type="button"
            data-legacy-dsh-fallback-back="true"
            style={{
              height: 34,
              padding: '0 14px',
              borderRadius: 8,
              border: `1px solid ${arkmeTheme.border}`,
              background: arkmeTheme.layer1,
              color: arkmeTheme.text,
              font: 'inherit',
              fontSize: 13,
              fontWeight: 500,
              cursor: 'pointer',
            }}
            onClick={this.props.onBack}
          >{tr('返回统一市集')}</button>
        </div>
      </section>
    )
  }
}
import { ArkmeThemeShareDialog } from './ArkmeThemePreviewCard.js'
import {
  MyMiniAppCard,
  MyMusicCard,
  MyStickerCard,
  MyThemeCard,
  PublishedMiniAppCard,
  PublishedMusicCard,
  PublishedStickerCard,
  PublishedThemeCard,
  resolveMiniAppInstallerCount,
} from './ArkmeUnifiedMarketCards.js'
import { ArkmeUnifiedMarketMusicBar } from './ArkmeUnifiedMarketMusicBar.js'
import type { ArkmeExtensionShareAction } from './extension-share-deeplink.js'
import type { ExtensionSharePresentation } from './extension-share-presentation.js'
import { tr, useArkmeLocale } from './locale.js'
import type { MarketplaceSort } from './marketplace-sort-preference.js'
import { nextExtensionPublishMutation, type ExtensionPublishMutation } from './my-extension-model.js'
import {
  arkmeStickerPackStore,
  useArkmeStickerPackStore,
} from './sticker-pack-store.js'
import {
  arkmeUi,
  type ArkmeMarketplaceNavigationIntent,
} from './ui-controller.js'
import {
  deleteLocalThemeRecord,
  formatMiniAppRoomBadge,
  isMiniAppCatalogOrOwned,
  isMiniAppGameCatalog,
  isMyExtensionGame,
  isMyExtensionMiniApp,
  loadLocalThemeLibraryEnvelope,
  matchesHighlight,
  mergeMyThemeWorks,
  mergeMyWorksEntriesSafePrefix,
  mergePublishedEntriesSafePrefix,
  syncLocalThemeLibrary,
  upsertLocalThemeSnapshot,
  type LocalThemeWorkRecord,
  type MyThemeWorkItem,
  type UnifiedMarketCategory,
  type UnifiedMarketConcreteCategory,
  type UnifiedMarketHighlightTarget,
  type UnifiedMarketMiniAppKind,
  type UnifiedMarketSection,
} from './unified-market-model.js'

const extensionSdk = createArkmeSdk()

export interface ArkmeUnifiedMarketPageProps {
  currentSessionId?: string | undefined
  currentUserId?: number | undefined
  currentUserAvatarRef?: string | undefined
  shareRef?: string | undefined
  shareAction?: ArkmeExtensionShareAction | undefined
  initialSharePresentation?: { shareRef: string; presentation: ExtensionSharePresentation } | undefined
  initialExtensionId?: string | undefined
  initialAuthorFilter?: MarketplaceAuthorFilter | undefined
  initialMarketplaceIntent?: ArkmeMarketplaceNavigationIntent | undefined
  onShareResolved?: ((extensionId: string) => void) | undefined
  onShareExit?: (() => void) | undefined
  onPrivateChatOpened?: ((source: ArkmeSourceItem) => void) | undefined
}

export interface ResolvedUnifiedMarketIntent {
  legacyDshMode: boolean
  section: UnifiedMarketSection
  category: UnifiedMarketCategory
  upgradeOnly: boolean
  capabilityId?: string | undefined
  highlight?: UnifiedMarketHighlightTarget | undefined
  forceLatestSort: boolean
}

export function resolveUnifiedMarketIntent(input: {
  shareRef?: string | undefined
  initialAuthorFilter?: MarketplaceAuthorFilter | undefined
  intent?: ArkmeMarketplaceNavigationIntent | undefined
}): ResolvedUnifiedMarketIntent {
  const { shareRef, initialAuthorFilter, intent } = input
  const legacyDshMode = Boolean(shareRef)
    || initialAuthorFilter !== undefined
    || intent?.legacyDsh === true
    || intent?.tab === 'installed'
    || intent?.tab === 'updates'
    || intent?.scope === 'desktop'
  const section: UnifiedMarketSection = intent?.section
    ?? (intent?.tab === 'mine' ? 'mine' : 'published')
  const category: UnifiedMarketCategory = intent?.category
    ?? ((intent?.scope === 'miniapp' || intent?.upgradeOnly === true) ? 'miniapp' : 'all')
  const capabilityId = intent?.capabilityId?.trim() || undefined
  return {
    legacyDshMode,
    section,
    category,
    upgradeOnly: intent?.upgradeOnly === true,
    ...(capabilityId ? { capabilityId } : {}),
    ...(intent?.highlight ? { highlight: intent.highlight } : {}),
    forceLatestSort: intent?.forceLatestSort === true,
  }
}

const CATEGORY_TABS: ReadonlyArray<{ id: UnifiedMarketCategory; label: string }> = [
  { id: 'all', label: '全部' },
  { id: 'theme', label: '主题' },
  { id: 'sticker', label: '表情包' },
  { id: 'miniapp', label: '小程序' },
  { id: 'music', label: '音乐' },
]

const MINIAPP_SORTS: ReadonlyArray<{ value: MarketplaceSort; label: string }> = [
  { value: 'published_at', label: '最近上架' },
  { value: 'rating', label: '评分最高' },
  { value: 'opens', label: '最多使用' },
  { value: 'comments', label: '最多评论' },
]

const MUSIC_SORTS: ReadonlyArray<{ value: MusicWorkPublicSort; label: string }> = [
  { value: 'latest', label: '最近上架' },
  { value: 'recommend', label: '推荐' },
  { value: 'hot', label: '最热' },
]

const styles: Record<string, CSSProperties> = {
  root: {
    width: '100%',
    height: '100%',
    minWidth: 0,
    minHeight: 0,
    display: 'flex',
    flexDirection: 'column',
    overflow: 'hidden',
    background: arkmeTheme.base,
    color: arkmeTheme.text,
    fontFamily: 'var(--dsw-font-family, inherit)',
  },
  header: {
    height: 64,
    flex: 'none',
    display: 'flex',
    alignItems: 'center',
    gap: 18,
    padding: '0 28px',
    boxSizing: 'border-box',
    borderBottom: `1px solid ${arkmeTheme.borderSoft}`,
  },
  title: {
    margin: 0,
    fontSize: 18,
    lineHeight: '26px',
    fontWeight: 650,
    color: arkmeTheme.text,
    flex: 'none',
  },
  segmented: {
    display: 'inline-flex',
    alignItems: 'center',
    gap: 3,
    padding: 3,
    borderRadius: 10,
    background: arkmeTheme.subtle,
    border: `1px solid ${arkmeTheme.borderSoft}`,
    flex: 'none',
  },
  segBtn: {
    height: 28,
    padding: '0 14px',
    border: 0,
    borderRadius: 8,
    background: 'transparent',
    color: arkmeTheme.secondary,
    font: 'inherit',
    fontSize: 12.5,
    fontWeight: 500,
    cursor: 'pointer',
    whiteSpace: 'nowrap',
    transition: 'background 120ms ease, color 120ms ease',
  },
  segBtnActive: {
    background: arkmeTheme.layer2,
    color: arkmeTheme.text,
    fontWeight: 650,
    boxShadow: '0 1px 3px rgba(15, 23, 42, .08)',
  },
  headerRight: {
    marginLeft: 'auto',
    display: 'inline-flex',
    alignItems: 'center',
    gap: 8,
    flex: 'none',
    position: 'relative',
  },
  createBtn: {
    height: 32,
    padding: '0 13px',
    border: 0,
    borderRadius: 9,
    background: arkmeTheme.primaryAction,
    color: arkmeTheme.onPrimaryAction,
    font: 'inherit',
    fontSize: 12.5,
    fontWeight: 600,
    cursor: 'pointer',
    display: 'inline-flex',
    alignItems: 'center',
    gap: 5,
    whiteSpace: 'nowrap',
  },
  legacyDshBtn: {
    height: 32,
    padding: '0 11px',
    border: `1px solid ${arkmeTheme.borderSoft}`,
    borderRadius: 9,
    background: arkmeTheme.layer2,
    color: arkmeTheme.text,
    font: 'inherit',
    fontSize: 12,
    fontWeight: 500,
    cursor: 'pointer',
    display: 'inline-flex',
    alignItems: 'center',
    gap: 6,
    whiteSpace: 'nowrap',
  },
  updateBadge: {
    minWidth: 16,
    height: 16,
    padding: '0 4px',
    borderRadius: 999,
    background: arkmeTheme.accent,
    color: '#FFFFFF',
    fontSize: 10,
    fontWeight: 700,
    display: 'inline-flex',
    alignItems: 'center',
    justifyContent: 'center',
    boxSizing: 'border-box',
  },
  createMenu: {
    position: 'absolute',
    top: 38,
    right: 0,
    zIndex: 60,
    width: 224,
    padding: 6,
    borderRadius: 12,
    border: `1px solid ${arkmeTheme.borderSoft}`,
    background: arkmeTheme.menu,
    boxShadow: '0 16px 40px rgba(15, 23, 42, .16)',
    display: 'flex',
    flexDirection: 'column',
    gap: 2,
  },
  createMenuItem: {
    width: '100%',
    padding: '8px 10px',
    border: 0,
    borderRadius: 8,
    background: 'transparent',
    color: arkmeTheme.text,
    font: 'inherit',
    textAlign: 'left',
    cursor: 'pointer',
    display: 'flex',
    alignItems: 'center',
    gap: 9,
  },
  subbar: {
    flex: 'none',
    display: 'flex',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 12,
    flexWrap: 'wrap',
    padding: '10px 28px',
    boxSizing: 'border-box',
    borderBottom: `1px solid ${arkmeTheme.borderSoft}`,
  },
  categoryRow: {
    display: 'inline-flex',
    alignItems: 'center',
    gap: 6,
    flexWrap: 'wrap',
  },
  categoryPill: {
    height: 30,
    padding: '0 13px',
    borderRadius: 999,
    borderWidth: 1,
    borderStyle: 'solid',
    borderColor: arkmeTheme.borderSoft,
    background: arkmeTheme.layer2,
    color: arkmeTheme.secondary,
    font: 'inherit',
    fontSize: 12.5,
    fontWeight: 500,
    cursor: 'pointer',
    whiteSpace: 'nowrap',
    transition: 'background 120ms ease, color 120ms ease, border-color 120ms ease',
  },
  categoryPillActive: {
    borderColor: arkmeTheme.accent,
    background: arkmeTheme.accentSoft,
    color: arkmeTheme.accent,
    fontWeight: 650,
  },
  toolbarRight: {
    display: 'inline-flex',
    alignItems: 'center',
    gap: 8,
    flexWrap: 'wrap',
  },
  searchWrap: {
    height: 32,
    width: 'min(260px, 34vw)',
    minWidth: 160,
    padding: '0 10px',
    borderRadius: 9,
    border: `1px solid ${arkmeTheme.borderSoft}`,
    background: arkmeTheme.layer2,
    display: 'inline-flex',
    alignItems: 'center',
    gap: 6,
    boxSizing: 'border-box',
    color: arkmeTheme.secondary,
  },
  searchInput: {
    flex: 1,
    minWidth: 0,
    border: 0,
    outline: 0,
    background: 'transparent',
    color: arkmeTheme.text,
    font: 'inherit',
    fontSize: 12.5,
  },
  sortGroup: {
    display: 'inline-flex',
    alignItems: 'center',
    gap: 2,
    padding: 2,
    borderRadius: 9,
    border: `1px solid ${arkmeTheme.borderSoft}`,
    background: arkmeTheme.layer2,
  },
  sortBtn: {
    height: 26,
    padding: '0 9px',
    border: 0,
    borderRadius: 7,
    background: 'transparent',
    color: arkmeTheme.secondary,
    font: 'inherit',
    fontSize: 12,
    fontWeight: 500,
    cursor: 'pointer',
    whiteSpace: 'nowrap',
  },
  sortBtnActive: {
    background: arkmeTheme.accentSoft,
    color: arkmeTheme.accent,
    fontWeight: 650,
  },
  subtleBtn: {
    height: 30,
    padding: '0 10px',
    borderRadius: 8,
    border: `1px solid ${arkmeTheme.borderSoft}`,
    background: arkmeTheme.layer2,
    color: arkmeTheme.text,
    font: 'inherit',
    fontSize: 12,
    fontWeight: 500,
    cursor: 'pointer',
    display: 'inline-flex',
    alignItems: 'center',
    gap: 5,
    whiteSpace: 'nowrap',
  },
  body: {
    flex: 1,
    minHeight: 0,
    overflowY: 'auto',
    padding: '18px 28px 28px',
    boxSizing: 'border-box',
    display: 'flex',
    flexDirection: 'column',
    gap: 14,
  },
  banner: {
    display: 'flex',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 10,
    padding: '10px 14px',
    borderRadius: 12,
    fontSize: 12.5,
    lineHeight: '18px',
  },
  highlightBanner: {
    border: '1px solid rgba(22, 163, 74, 0.35)',
    background: 'rgba(22, 163, 74, 0.08)',
    color: '#15803D',
  },
  errorBanner: {
    border: '1px solid rgba(217, 58, 64, 0.32)',
    background: 'rgba(217, 58, 64, 0.07)',
    color: arkmeTheme.danger,
  },
  statusBanner: {
    border: `1px solid ${arkmeTheme.borderSoft}`,
    background: arkmeTheme.accentSoft,
    color: arkmeTheme.text,
  },
  mixedGrid: {
    display: 'grid',
    gridTemplateColumns: 'repeat(auto-fill, minmax(340px, 1fr))',
    gap: 14,
    alignContent: 'start',
    alignItems: 'start',
  },
  themeGrid: {
    display: 'grid',
    gridTemplateColumns: 'repeat(auto-fill, minmax(290px, 1fr))',
    gap: 14,
    alignContent: 'start',
    alignItems: 'start',
  },
  stickerGrid: {
    display: 'grid',
    gridTemplateColumns: 'repeat(auto-fill, minmax(280px, 1fr))',
    gap: 14,
    alignContent: 'start',
    alignItems: 'start',
  },
  listStack: {
    display: 'grid',
    gridTemplateColumns: 'repeat(auto-fill, minmax(360px, 1fr))',
    gap: 12,
    alignContent: 'start',
    alignItems: 'start',
  },
  musicStack: {
    display: 'flex',
    flexDirection: 'column',
    gap: 10,
    maxWidth: 880,
  },
  empty: {
    padding: '56px 20px',
    textAlign: 'center',
    display: 'flex',
    flexDirection: 'column',
    alignItems: 'center',
    gap: 10,
    color: arkmeTheme.secondary,
  },
  emptyTitle: {
    fontSize: 15,
    fontWeight: 650,
    color: arkmeTheme.text,
  },
  emptyDesc: {
    fontSize: 12.5,
    color: arkmeTheme.secondary,
    maxWidth: 420,
    lineHeight: '19px',
  },
  loadMoreWrap: {
    display: 'flex',
    justifyContent: 'center',
    paddingTop: 6,
  },
  loadMoreBtn: {
    height: 34,
    padding: '0 18px',
    borderRadius: 9,
    border: `1px solid ${arkmeTheme.borderSoft}`,
    background: arkmeTheme.layer2,
    color: arkmeTheme.text,
    font: 'inherit',
    fontSize: 12.5,
    fontWeight: 500,
    cursor: 'pointer',
  },
  subscribedStrip: {
    display: 'flex',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 12,
    padding: '10px 14px',
    borderRadius: 12,
    border: `1px solid ${arkmeTheme.borderSoft}`,
    background: arkmeTheme.layer2,
    cursor: 'pointer',
    width: '100%',
    boxSizing: 'border-box',
    font: 'inherit',
    color: arkmeTheme.text,
    textAlign: 'left',
  },
}

function dedupeByKey<T>(existing: readonly T[], incoming: readonly T[], keyOf: (item: T) => string): T[] {
  const seen = new Set(existing.map(keyOf))
  const next = [...existing]
  for (const item of incoming) {
    const key = keyOf(item)
    if (!seen.has(key)) {
      seen.add(key)
      next.push(item)
    }
  }
  return next
}

export function ArkmeUnifiedMarketPage(props: ArkmeUnifiedMarketPageProps) {
  useArkmeLocale()
  const {
    currentSessionId,
    currentUserId,
    currentUserAvatarRef,
    shareRef,
    shareAction,
    initialSharePresentation,
    initialExtensionId,
    initialAuthorFilter,
    initialMarketplaceIntent,
    onShareResolved,
    onShareExit,
    onPrivateChatOpened,
  } = props

  const authSnapshot = useSyncExternalStore(
    arkmeAuthStore.subscribe,
    arkmeAuthStore.getSnapshot,
    arkmeAuthStore.getSnapshot,
  )
  const effectiveUserId = currentUserId
    ?? (authSnapshot.auth?.status === 'authenticated' ? authSnapshot.auth.userId : undefined)
  const accountKey = authSnapshot.auth?.status === 'authenticated'
    ? `${authSnapshot.auth.environment}:${String(authSnapshot.auth.userId)}`
    : effectiveUserId !== undefined
      ? `user:${String(effectiveUserId)}`
      : 'guest'

  const themeStoreSnap = useArkmeAppearanceTheme(accountKey)
  const stickerStoreSnap = useArkmeStickerPackStore()
  const desktopEngine = useDesktopDshEngine()
  const dshRuntimeReady = desktopEngine.runtimeMode !== 'web' && (!desktopEngine.upright || desktopEngine.status === 'ready')
  const prevDshRuntimeReadyRef = useRef(dshRuntimeReady)
  const previewMode: 'light' | 'dark' = typeof document !== 'undefined'
    && Boolean(document.body?.hasAttribute('data-ds-dark-theme'))
    ? 'dark'
    : 'light'

  const initialResolved = useMemo(
    () => resolveUnifiedMarketIntent({ shareRef, initialAuthorFilter, intent: initialMarketplaceIntent }),
    // Compute initial values once on mount; subsequent updates are applied by the revision effect.
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [],
  )

  const [legacyDshMode, setLegacyDshMode] = useState(initialResolved.legacyDshMode)
  const [legacyDshAttempt, setLegacyDshAttempt] = useState(0)
  const LazyArkmeMarketplace = useMemo(() => createLazyArkmeMarketplace(), [legacyDshAttempt])
  const [legacyDshUpdateCount, setLegacyDshUpdateCount] = useState(0)
  const [section, setSection] = useState<UnifiedMarketSection>(initialResolved.section)
  const [category, setCategory] = useState<UnifiedMarketCategory>(initialResolved.category)
  const complianceState = useMiniAppCompliancePolicy()
  const marketMiniAppEntryEnabled = complianceState.policy.marketMiniAppEntryEnabled
  const miniAppGameEntryEnabled = complianceState.policy.gameEntryEnabled && marketMiniAppEntryEnabled
  const externalAgentMiniAppGuideEnabled = isExternalAgentMiniAppGuideEnabled(complianceState.policy, { kind: 'market', isGame: false }, complianceState.enabled)
  const [highlightTarget, setHighlightTarget] = useState<UnifiedMarketHighlightTarget | undefined>(initialResolved.highlight)
  const [upgradeOnly, setUpgradeOnly] = useState(initialResolved.upgradeOnly)
  const [upgradeCapabilityFilter, setUpgradeCapabilityFilter] = useState<string | undefined>(initialResolved.capabilityId)

  const [createMenuOpen, setCreateMenuOpen] = useState(false)
  const createMenuRef = useRef<HTMLDivElement>(null)
  const mainScrollRef = useRef<HTMLElement>(null)

  // Status / error banners
  const [notice, setNotice] = useState('')
  const [actionError, setActionError] = useState('')

  // 1) Independent unfiltered Published snapshots (used by 已上架 → 全部, plus 主题/表情包)
  const [allThemes, setAllThemes] = useState<ArkmeAppearanceThemeMarketItem[]>([])
  const [allThemesCursor, setAllThemesCursor] = useState<{ beforeAt?: number; afterUid?: string; hasMore: boolean }>({ hasMore: false })
  const [allStickers, setAllStickers] = useState<StickerPackSummary[]>([])
  const [allStickersCursor, setAllStickersCursor] = useState<{ cursor?: string; hasMore: boolean }>({ hasMore: false })
  const [allMiniApps, setAllMiniApps] = useState<ArkmeExtensionCatalogItem[]>([])
  const [allMiniAppsCursor, setAllMiniAppsCursor] = useState<{ cursor?: string; hasMore: boolean }>({ hasMore: false })
  const [allMusic, setAllMusic] = useState<MusicWorkSummaryView[]>([])
  const [allMusicCursor, setAllMusicCursor] = useState<{ cursor?: string; hasMore: boolean }>({ hasMore: false })
  const [publishedGamesStrip, setPublishedGamesStrip] = useState<ArkmeExtensionCatalogItem[]>([])
  const [publishedAllLoading, setPublishedAllLoading] = useState(false)
  const [publishedAllLoadingMore, setPublishedAllLoadingMore] = useState(false)
  const [publishedAllError, setPublishedAllError] = useState('')
  const [publishedAllLoaded, setPublishedAllLoaded] = useState(false)

  // 2) Filtered/sorted MiniApps tab (已上架 → 小程序)
  const [miniAppQuery, setMiniAppQuery] = useState('')
  const [miniAppSort, setMiniAppSort] = useState<MarketplaceSort>('published_at')
  const [miniAppKind, setMiniAppKind] = useState<UnifiedMarketMiniAppKind>('all')
  useEffect(() => {
    if (!marketMiniAppEntryEnabled && category === 'miniapp') {
      setCategory('all')
    }
    if (!miniAppGameEntryEnabled && miniAppKind === 'game') {
      setMiniAppKind('all')
    }
  }, [marketMiniAppEntryEnabled, miniAppGameEntryEnabled, category, miniAppKind])
  const [miniAppsItems, setMiniAppsItems] = useState<ArkmeExtensionCatalogItem[]>([])
  const [miniAppsCursor, setMiniAppsCursor] = useState<{ cursor?: string; hasMore: boolean }>({ hasMore: false })
  const [miniAppsLoading, setMiniAppsLoading] = useState(false)
  const [miniAppsError, setMiniAppsError] = useState('')
  const [miniAppsLoaded, setMiniAppsLoaded] = useState(false)

  // 3) Sorted Music tab (已上架 → 音乐)
  const [musicSort, setMusicSort] = useState<MusicWorkPublicSort>('latest')
  const [musicItems, setMusicItems] = useState<MusicWorkSummaryView[]>([])
  const [musicCursor, setMusicCursor] = useState<{ cursor?: string; hasMore: boolean }>({ hasMore: false })
  const [musicLoading, setMusicLoading] = useState(false)
  const [musicError, setMusicError] = useState('')
  const [musicLoaded, setMusicLoaded] = useState(false)

  // 4) Subscribed sticker packs count (for compact strip in 已上架 → 表情包)
  const [subscribedStickerCount, setSubscribedStickerCount] = useState<number>(0)
  const [subscribedStickerIds, setSubscribedStickerIds] = useState<ReadonlySet<string>>(() => new Set())
  const [stickerSubModalOpen, setStickerSubModalOpen] = useState(false)

  // 5) My Works (我的作品)
  const [localThemeRecords, setLocalThemeRecords] = useState<LocalThemeWorkRecord[]>([])
  const [myRemoteThemes, setMyRemoteThemes] = useState<ArkmeAppearanceThemeMarketItem[]>([])
  const [myStickers, setMyStickers] = useState<StickerPackSummary[]>([])
  const [myStickersCursor, setMyStickersCursor] = useState<{ cursor?: string; hasMore: boolean }>({ hasMore: false })
  const [myMiniApps, setMyMiniApps] = useState<ArkmeMyExtensionItem[]>([])
  const [myMiniAppsUpgradeSummary, setMyMiniAppsUpgradeSummary] = useState<MiniAppPendingCapabilityUpgradeSummary>()
  const [myMusic, setMyMusic] = useState<MusicWorkSummaryView[]>([])
  const [myMusicCursor, setMyMusicCursor] = useState<{ cursor?: string; hasMore: boolean }>({ hasMore: false })
  const [mineLoading, setMineLoading] = useState(false)
  const [mineError, setMineError] = useState('')
  const [mineLoaded, setMineLoaded] = useState(false)

  // 6) Active modals & busy IDs
  const [miniAppPlayer, setMiniAppPlayer] = useState<{ session: DesktopMiniAppSessionSummary; shareUrl?: string }>()
  const [miniAppOpeningId, setMiniAppOpeningId] = useState<string>()
  const [detailTarget, setDetailTarget] = useState<{ extensionId: string; isOwned?: boolean } | undefined>(
    () => initialExtensionId?.trim() ? { extensionId: initialExtensionId.trim() } : undefined,
  )
  const [peopleTarget, setPeopleTarget] = useState<ArkmeMiniAppPeopleTarget>()
  const [mineLoadingMore, setMineLoadingMore] = useState(false)
  const [stickerDetailTarget, setStickerDetailTarget] = useState<{ packId: string; packVersion?: string }>()
  const [themeShareTarget, setThemeShareTarget] = useState<{ theme: AppearanceTheme; cardLayout?: MessageCardLayout }>()
  const [publishMiniAppItem, setPublishMiniAppItem] = useState<ArkmeMyExtensionItem>()
  const [publishMiniAppMeta, setPublishMiniAppMeta] = useState<{
    initialTeamRef?: string
    initialAgeRating?: '4+' | '9+' | '12+'
  }>({})
  const [publishMiniAppBusy, setPublishMiniAppBusy] = useState(false)
  const [publishMiniAppError, setPublishMiniAppError] = useState('')
  const [myTeamsForPublish, setMyTeamsForPublish] = useState<ArkmeTeam[]>([])
  const publishDetailSeqRef = useRef(0)

  const openPublishMiniAppDialog = useCallback((target: ArkmeMyExtensionItem) => {
    publishMutationRef.current = undefined
    setPublishMiniAppError('')
    setActionError('')
    const extId = target.published?.artifactKind === 'arkme-miniapp' ? target.published.extensionId : undefined
    if (!extId) {
      setPublishMiniAppMeta({})
      setPublishMiniAppItem(target)
      return
    }
    const seq = ++publishDetailSeqRef.current
    setBusyMiniAppId(extId)
    void callArkme<{
      age_rating?: string
      team_ref?: string
      can_publish_public?: boolean
      can_publish_team?: boolean
      ownership_type?: string
      publisher_type?: string
      is_owner?: boolean
    }>('miniapps.detail', { extensionId: extId })
      .then(det => {
        if (!mountedRef.current || seq !== publishDetailSeqRef.current) return
        const isTeamOwned = det?.ownership_type === 'team' || det?.publisher_type === 'team'
        const canGovern = det?.can_publish_public === true || det?.can_publish_team === true || (!isTeamOwned && det?.is_owner === true)
        if (!canGovern) {
          setActionError(tr('当前账号无该小程序的上架或范围切换权限'))
          return
        }
        const rawRating = det?.age_rating?.trim()
        const initialAgeRating = rawRating === '4+' || rawRating === '9+' || rawRating === '12+' ? rawRating : undefined
        const initialTeamRef = typeof det?.team_ref === 'string' && det.team_ref.trim() !== '' ? det.team_ref.trim() : undefined
        setPublishMiniAppMeta({
          ...(initialTeamRef !== undefined ? { initialTeamRef } : {}),
          ...(initialAgeRating !== undefined ? { initialAgeRating } : {}),
        })
        setPublishMiniAppItem(target)
      })
      .catch(caught => {
        if (!mountedRef.current || seq !== publishDetailSeqRef.current) return
        setActionError(caught instanceof Error ? caught.message : tr('校验小程序发布权限失败，请重试'))
      })
      .finally(() => {
        if (mountedRef.current && seq === publishDetailSeqRef.current) {
          setBusyMiniAppId(curr => (curr === extId ? undefined : curr))
        }
      })
  }, [])
  const [myTeamsLoadError, setMyTeamsLoadError] = useState('')
  const [myTeamsRetryTick, setMyTeamsRetryTick] = useState(0)
  const [externalAgentModal, setExternalAgentModal] = useState<{ isGame: boolean }>()
  const publishMutationRef = useRef<ExtensionPublishMutation>()

  const [busyStickerIds, setBusyStickerIds] = useState<ReadonlySet<string>>(() => new Set())
  const [busyThemeId, setBusyThemeId] = useState<string>()
  const [busyMiniAppId, setBusyMiniAppId] = useState<string>()
  const [busyMusicId, setBusyMusicId] = useState<string>()

  // 7) Floating Music Player state
  const [activeMusicWork, setActiveMusicWork] = useState<MusicWorkSummaryView>()
  const [musicQueue, setMusicQueue] = useState<MusicWorkSummaryView[]>([])
  const [musicPlaying, setMusicPlaying] = useState(false)

  // Concurrency guards
  const mountedRef = useRef(true)
  const pubAllSeqRef = useRef(0)
  const pubAllAbortRef = useRef<AbortController>()
  const miniAppsSeqRef = useRef(0)
  const miniAppsAbortRef = useRef<AbortController>()
  const musicSeqRef = useRef(0)
  const musicAbortRef = useRef<AbortController>()
  const mineSeqRef = useRef(0)
  const mineAbortRef = useRef<AbortController>()
  const lastIntentRevisionRef = useRef<number | undefined>(initialMarketplaceIntent?.revision)
  const prevAccountKeyRef = useRef(accountKey)

  useEffect(() => {
    mountedRef.current = true
    return () => {
      mountedRef.current = false
      pubAllAbortRef.current?.abort()
      miniAppsAbortRef.current?.abort()
      musicAbortRef.current?.abort()
      mineAbortRef.current?.abort()
    }
  }, [])

  // Close Create dropdown on outside click or Escape
  useEffect(() => {
    if (!createMenuOpen) return
    const onDocDown = (event: MouseEvent) => {
      if (createMenuRef.current && !createMenuRef.current.contains(event.target as Node)) {
        setCreateMenuOpen(false)
      }
    }
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') setCreateMenuOpen(false)
    }
    document.addEventListener('mousedown', onDocDown)
    document.addEventListener('keydown', onKeyDown)
    return () => {
      document.removeEventListener('mousedown', onDocDown)
      document.removeEventListener('keydown', onKeyDown)
    }
  }, [createMenuOpen])

  // Sync local theme library snapshot whenever theme store updates
  const syncAndReadLocalThemes = useCallback(() => {
    const snap = arkmeAppearanceThemeStore.getSnapshot()
    const env = syncLocalThemeLibrary({
      accountKey,
      arkoPreviews: Object.values(snap.previews),
      activeTheme: snap.theme,
      activeCardLayout: snap.cardLayout,
    })
    setLocalThemeRecords(env.items)
  }, [accountKey])

  // Load legacy DSH update count silently (only when DSH engine is ready, never block/noise without DSH)
  const refreshLegacyUpdateCount = useCallback(async () => {
    if (!dshRuntimeReady) {
      if (mountedRef.current) setLegacyDshUpdateCount(0)
      return
    }
    try {
      const updates = await callArkme<ArkmeExtensionUpdateResolution[]>('extensions.updates')
      if (!mountedRef.current) return
      setLegacyDshUpdateCount(Array.isArray(updates) ? actionableExtensionUpdates(updates).length : 0)
    } catch {
      if (mountedRef.current) setLegacyDshUpdateCount(0)
    }
  }, [dshRuntimeReady])

  useEffect(() => {
    void refreshLegacyUpdateCount()
  }, [refreshLegacyUpdateCount, accountKey])

  // Auto-start an already-installed idle DSH engine ONLY when the user explicitly enters the isolated Legacy DSH view.
  // Strictly respects the not-installed hard rule: never triggers silent download.
  useEffect(() => {
    if (!legacyDshMode) return
    if (desktopEngine.upright && desktopEngine.status === 'idle' && desktopEngine.runtimeMode !== 'web') {
      void desktopEngine.start()
    }
  }, [legacyDshMode, desktopEngine.upright, desktopEngine.status, desktopEngine.runtimeMode, desktopEngine])

  // Load subscribed sticker pack IDs/count
  const refreshSubscribedStickers = useCallback(async () => {
    try {
      const res = await callArkme<StickerPackSubscriptionsListResponse>('sticker-packs.subscriptions.list')
      if (!mountedRef.current) return
      const items = Array.isArray(res?.items) ? res.items : []
      setSubscribedStickerCount(items.length)
      setSubscribedStickerIds(new Set(items.map(item => item.pack_id)))
    } catch {
      // Non-blocking
    }
  }, [])

  useEffect(() => {
    void refreshSubscribedStickers()
  }, [refreshSubscribedStickers, stickerStoreSnap.subscriptionsRevision, accountKey])

  // Fetch unfiltered Published All snapshots (4 streams in parallel)
  const loadPublishedAll = useCallback(async (options?: { silent?: boolean }) => {
    pubAllAbortRef.current?.abort()
    const controller = new AbortController()
    pubAllAbortRef.current = controller
    const seq = ++pubAllSeqRef.current
    if (!options?.silent) {
      setPublishedAllLoading(true)
      setPublishedGamesStrip([])
    }
    setPublishedAllError('')

    const results = await Promise.allSettled([
      callArkme<ArkmeAppearanceThemeMarketPage>('appearance.theme.market.query', { limit: 20 }, controller.signal),
      callArkme<StickerPackMarketListResponse>('sticker-packs.market.list', { sort: 'latest', limit: 20 }, controller.signal),
      callArkme<ArkmeExtensionCatalogPage>('extensions.catalog.list', { sort: 'published_at', limit: 30 }, controller.signal),
      callArkme<MusicWorkListPage>('music-works.public.list', { sort: 'latest', limit: 20 }, controller.signal),
    ])

    if (controller.signal.aborted || !mountedRef.current || seq !== pubAllSeqRef.current) return

    let okCount = 0
    const [themesRes, stickersRes, miniAppsRes, musicRes] = results

    if (themesRes.status === 'fulfilled') {
      okCount += 1
      const page = themesRes.value
      const items = Array.isArray(page?.items) ? page.items : []
      setAllThemes(items)
      setAllThemesCursor({
        hasMore: page?.hasMore === true,
        ...(page?.beforeAt ? { beforeAt: page.beforeAt } : {}),
        ...(page?.afterUid ? { afterUid: page.afterUid } : {}),
      })
    }
    if (stickersRes.status === 'fulfilled') {
      okCount += 1
      const page = stickersRes.value
      const items = Array.isArray(page?.items) ? page.items : []
      setAllStickers(items)
      setAllStickersCursor({
        hasMore: page?.has_more === true && Boolean(page?.next_cursor),
        ...(page?.next_cursor ? { cursor: page.next_cursor } : {}),
      })
    }
    if (miniAppsRes.status === 'fulfilled') {
      okCount += 1
      const page = miniAppsRes.value
      const rawItems = Array.isArray(page?.items) ? page.items : []
      const miniAppItems = rawItems.filter(item => isMiniAppCatalogOrOwned(item))
      setAllMiniApps(miniAppItems)
      setPublishedGamesStrip(miniAppItems.filter(item => isMiniAppGameCatalog(item)).slice(0, 8))
      const nextCursor = page?.next_cursor?.trim() || undefined
      setAllMiniAppsCursor({
        hasMore: nextCursor !== undefined,
        ...(nextCursor ? { cursor: nextCursor } : {}),
      })
      if (nextCursor !== undefined) {
        void callArkme<ArkmeExtensionCatalogPage>('extensions.catalog.list', {
          artifactKind: 'arkme-miniapp',
          miniAppKind: 'game',
          sort: 'opens',
          limit: 8,
        }, controller.signal).then(gamesPage => {
          if (controller.signal.aborted || !mountedRef.current || seq !== pubAllSeqRef.current) return
          const gItems = (Array.isArray(gamesPage?.items) ? gamesPage.items : []).filter(
            item => isMiniAppCatalogOrOwned(item) && isMiniAppGameCatalog(item),
          )
          if (gItems.length > 0) setPublishedGamesStrip(gItems)
        }).catch(() => undefined)
      }
    } else if (!options?.silent) {
      setPublishedGamesStrip([])
    }
    if (musicRes.status === 'fulfilled') {
      okCount += 1
      const page = musicRes.value
      const items = Array.isArray(page?.items) ? page.items : []
      setAllMusic(items)
      const nextCursor = page?.next_cursor?.trim() || undefined
      setAllMusicCursor({
        hasMore: page?.has_more === true && nextCursor !== undefined,
        ...(nextCursor ? { cursor: nextCursor } : {}),
      })
    }

    if (okCount === 0) {
      setPublishedAllError(tr('市集内容加载失败，请稍后重试'))
    }
    setPublishedAllLoading(false)
    setPublishedAllLoaded(true)
  }, [])

  // Fetch filtered/sorted Published MiniApps
  const loadPublishedMiniApps = useCallback(async (
    queryText: string,
    sortVal: MarketplaceSort,
    kindVal: UnifiedMarketMiniAppKind,
    options?: { cursor?: string; append?: boolean },
  ) => {
    miniAppsAbortRef.current?.abort()
    const controller = new AbortController()
    miniAppsAbortRef.current = controller
    const seq = ++miniAppsSeqRef.current
    if (!options?.append) setMiniAppsLoading(true)
    setMiniAppsError('')
    try {
      const effectiveKind: UnifiedMarketMiniAppKind = !miniAppGameEntryEnabled && (kindVal === 'all' || kindVal === 'game')
        ? 'app'
        : kindVal
      const page = await callArkme<ArkmeExtensionCatalogPage>('extensions.catalog.list', {
        sort: sortVal,
        limit: 40,
        ...(effectiveKind !== 'all' ? { artifactKind: 'arkme-miniapp', miniAppKind: effectiveKind } : {}),
        ...(queryText.trim() !== '' ? { query: queryText.trim() } : {}),
        ...(options?.cursor ? { cursor: options.cursor } : {}),
      }, controller.signal)
      if (controller.signal.aborted || !mountedRef.current || seq !== miniAppsSeqRef.current) return
      const incoming = (Array.isArray(page?.items) ? page.items : []).filter(item => {
        if (!isMiniAppCatalogOrOwned(item)) return false
        if (!miniAppGameEntryEnabled && isMiniAppGameCatalog(item)) return false
        if (effectiveKind === 'game') return isMiniAppGameCatalog(item)
        if (effectiveKind === 'app') return !isMiniAppGameCatalog(item)
        return true
      })
      setMiniAppsItems(curr => options?.append ? dedupeByKey(curr, incoming, i => i.extension_id) : incoming)
      const nextCursor = page?.next_cursor?.trim() || undefined
      setMiniAppsCursor({
        hasMore: nextCursor !== undefined && nextCursor !== options?.cursor,
        ...(nextCursor ? { cursor: nextCursor } : {}),
      })
      setMiniAppsLoaded(true)
    } catch (caught) {
      if (controller.signal.aborted || !mountedRef.current || seq !== miniAppsSeqRef.current) return
      setMiniAppsError(caught instanceof Error ? caught.message : tr('小程序列表加载失败'))
    } finally {
      if (!controller.signal.aborted && mountedRef.current && seq === miniAppsSeqRef.current) {
        setMiniAppsLoading(false)
      }
    }
  }, [miniAppGameEntryEnabled])

  // Fetch sorted Published Music
  const loadPublishedMusic = useCallback(async (
    sortVal: MusicWorkPublicSort,
    options?: { cursor?: string; append?: boolean },
  ) => {
    musicAbortRef.current?.abort()
    const controller = new AbortController()
    musicAbortRef.current = controller
    const seq = ++musicSeqRef.current
    if (!options?.append) setMusicLoading(true)
    setMusicError('')
    try {
      const page = await callArkme<MusicWorkListPage>('music-works.public.list', {
        sort: sortVal,
        limit: 20,
        ...(options?.cursor ? { cursor: options.cursor } : {}),
      }, controller.signal)
      if (controller.signal.aborted || !mountedRef.current || seq !== musicSeqRef.current) return
      const incoming = Array.isArray(page?.items) ? page.items : []
      setMusicItems(curr => options?.append ? dedupeByKey(curr, incoming, i => i.work_id) : incoming)
      const nextCursor = page?.next_cursor?.trim() || undefined
      setMusicCursor({
        hasMore: page?.has_more === true && nextCursor !== undefined && nextCursor !== options?.cursor,
        ...(nextCursor ? { cursor: nextCursor } : {}),
      })
      setMusicLoaded(true)
    } catch (caught) {
      if (controller.signal.aborted || !mountedRef.current || seq !== musicSeqRef.current) return
      setMusicError(caught instanceof Error ? caught.message : tr('音乐列表加载失败'))
    } finally {
      if (!controller.signal.aborted && mountedRef.current && seq === musicSeqRef.current) {
        setMusicLoading(false)
      }
    }
  }, [])

  // Fetch My Works (4 streams)
  const loadMine = useCallback(async (options?: { silent?: boolean }) => {
    mineAbortRef.current?.abort()
    const controller = new AbortController()
    mineAbortRef.current = controller
    const seq = ++mineSeqRef.current
    if (!options?.silent) setMineLoading(true)
    setMineError('')

    const [themesRes, stickersRes, miniAppsRes, musicRes] = await Promise.allSettled([
      callArkme<ArkmeAppearanceThemeMarketPage>('appearance.theme.market.query', { limit: 40 }, controller.signal),
      callArkme<StickerPackAuthorListResponse>('sticker-packs.author.list', { limit: 30 }, controller.signal),
      callArkme<ArkmeMyExtensionPage>('extensions.mine.list', {
        ...(currentSessionId && currentSessionId.trim() !== '' ? { currentSessionId: currentSessionId.trim() } : {}),
      }, controller.signal),
      callArkme<MusicWorkListPage>('music-works.mine.list', { visibility: 'all', limit: 30 }, controller.signal),
    ])

    if (controller.signal.aborted || !mountedRef.current || seq !== mineSeqRef.current) return

    let okCount = 0
    if (themesRes.status === 'fulfilled') {
      okCount += 1
      const allItems = Array.isArray(themesRes.value?.items) ? themesRes.value.items : []
      const ownedThemes = effectiveUserId !== undefined
        ? allItems.filter(item => item.author?.userId === effectiveUserId)
        : []
      setMyRemoteThemes(ownedThemes)
      syncAndReadLocalThemes()
    } else {
      syncAndReadLocalThemes()
    }
    if (stickersRes.status === 'fulfilled') {
      okCount += 1
      const page = stickersRes.value
      setMyStickers(Array.isArray(page?.items) ? page.items : [])
      setMyStickersCursor({
        hasMore: page?.has_more === true && Boolean(page?.next_cursor),
        ...(page?.next_cursor ? { cursor: page.next_cursor } : {}),
      })
    }
    if (miniAppsRes.status === 'fulfilled') {
      okCount += 1
      const page = miniAppsRes.value
      const owned = Array.isArray(page?.items) ? page.items.filter(item => isMyExtensionMiniApp(item)) : []
      setMyMiniApps(owned)
      const rawSummary = page?.pendingCapabilityUpgradeSummary
        ?? (page as ArkmeMyExtensionPage & { pending_capability_upgrade_summary?: MiniAppPendingCapabilityUpgradeSummary })?.pending_capability_upgrade_summary
      setMyMiniAppsUpgradeSummary(rawSummary)
    }
    if (musicRes.status === 'fulfilled') {
      okCount += 1
      const page = musicRes.value
      setMyMusic(Array.isArray(page?.items) ? page.items : [])
      const nextCursor = page?.next_cursor?.trim() || undefined
      setMyMusicCursor({
        hasMore: page?.has_more === true && nextCursor !== undefined,
        ...(nextCursor ? { cursor: nextCursor } : {}),
      })
    }

    if (okCount === 0) {
      setMineError(tr('我的作品加载失败，请稍后重试'))
    }
    setMineLoading(false)
    setMineLoaded(true)
  }, [currentSessionId, effectiveUserId, syncAndReadLocalThemes])

  // Load more for 已上架 → 全部 (advances streams that still have more data)
  const loadMorePublishedAll = async () => {
    if (publishedAllLoadingMore) return
    setPublishedAllLoadingMore(true)
    const seq = pubAllSeqRef.current
    try {
      const jobs: Promise<void>[] = []
      if (allThemesCursor.hasMore && allThemesCursor.beforeAt) {
        jobs.push(
          callArkme<ArkmeAppearanceThemeMarketPage>('appearance.theme.market.query', {
            limit: 20,
            beforeAt: allThemesCursor.beforeAt,
            ...(allThemesCursor.afterUid ? { afterUid: allThemesCursor.afterUid } : {}),
          }).then(page => {
            if (!mountedRef.current || seq !== pubAllSeqRef.current) return
            const incoming = Array.isArray(page?.items) ? page.items : []
            setAllThemes(curr => dedupeByKey(curr, incoming, i => i.recordUid || i.shareSid))
            setAllThemesCursor({
              hasMore: page?.hasMore === true,
              ...(page?.beforeAt ? { beforeAt: page.beforeAt } : {}),
              ...(page?.afterUid ? { afterUid: page.afterUid } : {}),
            })
          }).catch(() => undefined),
        )
      }
      if (allStickersCursor.hasMore && allStickersCursor.cursor) {
        const cur = allStickersCursor.cursor
        jobs.push(
          callArkme<StickerPackMarketListResponse>('sticker-packs.market.list', {
            sort: 'latest',
            cursor: cur,
            limit: 20,
          }).then(page => {
            if (!mountedRef.current || seq !== pubAllSeqRef.current) return
            const incoming = Array.isArray(page?.items) ? page.items : []
            setAllStickers(curr => dedupeByKey(curr, incoming, i => i.pack_id))
            setAllStickersCursor({
              hasMore: page?.has_more === true && Boolean(page?.next_cursor) && page?.next_cursor !== cur,
              ...(page?.next_cursor ? { cursor: page.next_cursor } : {}),
            })
          }).catch(() => undefined),
        )
      }
      if (allMiniAppsCursor.hasMore && allMiniAppsCursor.cursor) {
        const cur = allMiniAppsCursor.cursor
        jobs.push(
          callArkme<ArkmeExtensionCatalogPage>('extensions.catalog.list', {
            sort: 'published_at',
            cursor: cur,
            limit: 30,
          }).then(page => {
            if (!mountedRef.current || seq !== pubAllSeqRef.current) return
            const incoming = (Array.isArray(page?.items) ? page.items : []).filter(item => isMiniAppCatalogOrOwned(item))
            setAllMiniApps(curr => dedupeByKey(curr, incoming, i => i.extension_id))
            const nextCursor = page?.next_cursor?.trim() || undefined
            setAllMiniAppsCursor({
              hasMore: nextCursor !== undefined && nextCursor !== cur,
              ...(nextCursor ? { cursor: nextCursor } : {}),
            })
          }).catch(() => undefined),
        )
      }
      if (allMusicCursor.hasMore && allMusicCursor.cursor) {
        const cur = allMusicCursor.cursor
        jobs.push(
          callArkme<MusicWorkListPage>('music-works.public.list', {
            sort: 'latest',
            cursor: cur,
            limit: 20,
          }).then(page => {
            if (!mountedRef.current || seq !== pubAllSeqRef.current) return
            const incoming = Array.isArray(page?.items) ? page.items : []
            setAllMusic(curr => dedupeByKey(curr, incoming, i => i.work_id))
            const nextCursor = page?.next_cursor?.trim() || undefined
            setAllMusicCursor({
              hasMore: page?.has_more === true && nextCursor !== undefined && nextCursor !== cur,
              ...(nextCursor ? { cursor: nextCursor } : {}),
            })
          }).catch(() => undefined),
        )
      }
      await Promise.allSettled(jobs)
    } finally {
      if (mountedRef.current) setPublishedAllLoadingMore(false)
    }
  }

  const loadMoreMine = async (scope: 'all' | 'sticker' | 'music') => {
    if (mineLoadingMore) return
    setMineLoadingMore(true)
    const seq = mineSeqRef.current
    try {
      const jobs: Promise<void>[] = []
      if ((scope === 'all' || scope === 'sticker') && myStickersCursor.hasMore && myStickersCursor.cursor) {
        const cur = myStickersCursor.cursor
        jobs.push(
          callArkme<StickerPackAuthorListResponse>('sticker-packs.author.list', {
            cursor: cur,
            limit: 30,
          }).then(page => {
            if (!mountedRef.current || seq !== mineSeqRef.current) return
            const incoming = Array.isArray(page?.items) ? page.items : []
            setMyStickers(curr => dedupeByKey(curr, incoming, i => i.pack_id))
            setMyStickersCursor({
              hasMore: page?.has_more === true && Boolean(page?.next_cursor) && page?.next_cursor !== cur,
              ...(page?.next_cursor ? { cursor: page.next_cursor } : {}),
            })
          }).catch(() => undefined),
        )
      }
      if ((scope === 'all' || scope === 'music') && myMusicCursor.hasMore && myMusicCursor.cursor) {
        const cur = myMusicCursor.cursor
        jobs.push(
          callArkme<MusicWorkListPage>('music-works.mine.list', {
            visibility: 'all',
            cursor: cur,
            limit: 30,
          }).then(page => {
            if (!mountedRef.current || seq !== mineSeqRef.current) return
            const incoming = Array.isArray(page?.items) ? page.items : []
            setMyMusic(curr => dedupeByKey(curr, incoming, i => i.work_id))
            const nextCursor = page?.next_cursor?.trim() || undefined
            setMyMusicCursor({
              hasMore: page?.has_more === true && nextCursor !== undefined && nextCursor !== cur,
              ...(nextCursor ? { cursor: nextCursor } : {}),
            })
          }).catch(() => undefined),
        )
      }
      await Promise.allSettled(jobs)
    } finally {
      if (mountedRef.current) setMineLoadingMore(false)
    }
  }

  // Account switch reset
  useEffect(() => {
    if (prevAccountKeyRef.current === accountKey) return
    prevAccountKeyRef.current = accountKey
    pubAllAbortRef.current?.abort()
    miniAppsAbortRef.current?.abort()
    musicAbortRef.current?.abort()
    mineAbortRef.current?.abort()
    setAllThemes([])
    setAllStickers([])
    setAllMiniApps([])
    setAllMusic([])
    setPublishedAllLoaded(false)
    setMiniAppsItems([])
    setMiniAppsLoaded(false)
    setMusicItems([])
    setMusicLoaded(false)
    setMyRemoteThemes([])
    setMyStickers([])
    setMyMiniApps([])
    setMyMusic([])
    setMineLoaded(false)
    setHighlightTarget(undefined)
    setActiveMusicWork(undefined)
    setMusicPlaying(false)
    setMusicQueue([])
    setNotice('')
    setActionError('')
  }, [accountKey])

  // Apply external navigation intent revisions
  useEffect(() => {
    if (initialMarketplaceIntent === undefined) return
    if (lastIntentRevisionRef.current === initialMarketplaceIntent.revision) return
    lastIntentRevisionRef.current = initialMarketplaceIntent.revision
    const resolved = resolveUnifiedMarketIntent({
      shareRef,
      initialAuthorFilter,
      intent: initialMarketplaceIntent,
    })
    setLegacyDshMode(resolved.legacyDshMode)
    if (!resolved.legacyDshMode) {
      setSection(resolved.section)
      setCategory(resolved.category)
      setUpgradeOnly(resolved.upgradeOnly)
      setUpgradeCapabilityFilter(resolved.capabilityId)
      setHighlightTarget(resolved.highlight)
      if (resolved.forceLatestSort) {
        setMiniAppQuery('')
        setMiniAppSort('published_at')
        setMusicSort('latest')
      }
      if (resolved.section === 'published') {
        void loadPublishedAll({ silent: publishedAllLoaded })
      } else {
        void loadMine({ silent: mineLoaded })
      }
      mainScrollRef.current?.scrollTo?.({ top: 0 })
    }
  }, [
    initialMarketplaceIntent?.revision,
    initialMarketplaceIntent,
    shareRef,
    initialAuthorFilter,
    loadPublishedAll,
    loadMine,
    publishedAllLoaded,
    mineLoaded,
  ])

  // React to shareRef / initialAuthorFilter / initialExtensionId updates
  useEffect(() => {
    if (shareRef || initialAuthorFilter) {
      setLegacyDshMode(true)
    }
  }, [shareRef, initialAuthorFilter])

  useEffect(() => {
    const trimmed = initialExtensionId?.trim()
    if (trimmed) setDetailTarget({ extensionId: trimmed })
  }, [initialExtensionId])

  // Trigger initial fetches based on active section/category
  useEffect(() => {
    if (legacyDshMode) return
    if (section === 'published') {
      if ((category === 'all' || category === 'theme' || category === 'sticker') && !publishedAllLoaded && !publishedAllLoading) {
        void loadPublishedAll()
      }
    } else if (!mineLoaded && !mineLoading) {
      void loadMine()
    }
  }, [legacyDshMode, section, category, publishedAllLoaded, publishedAllLoading, mineLoaded, mineLoading, loadPublishedAll, loadMine])

  // Debounced load for 已上架 → 小程序
  useEffect(() => {
    if (legacyDshMode || section !== 'published' || category !== 'miniapp') return
    const timer = window.setTimeout(() => {
      void loadPublishedMiniApps(miniAppQuery, miniAppSort, miniAppKind)
    }, miniAppQuery.trim() === '' ? 0 : 220)
    return () => { window.clearTimeout(timer) }
  }, [legacyDshMode, section, category, miniAppQuery, miniAppSort, miniAppKind, loadPublishedMiniApps])

  // Load for 已上架 → 音乐
  useEffect(() => {
    if (legacyDshMode || section !== 'published' || category !== 'music') return
    void loadPublishedMusic(musicSort)
  }, [legacyDshMode, section, category, musicSort, loadPublishedMusic])

  // Refresh author stickers when sticker workshop completes or author packs change
  useEffect(() => {
    if (legacyDshMode || !mineLoaded) return
    if (stickerStoreSnap.authorPacksRevision === 0) return
    void loadMine({ silent: true })
  }, [legacyDshMode, mineLoaded, stickerStoreSnap.authorPacksRevision, loadMine])

  // Keep local theme records synced when active theme changes
  useEffect(() => {
    if (!mineLoaded) return
    syncAndReadLocalThemes()
  }, [mineLoaded, themeStoreSnap.theme, themeStoreSnap.cardLayout, myRemoteThemes, syncAndReadLocalThemes])

  // 4-type post-publish auto-jump handler
  const jumpToJustPublished = useCallback((target: UnifiedMarketHighlightTarget) => {
    setSection('published')
    setCategory('all')
    setHighlightTarget(target)
    setMiniAppQuery('')
    setMiniAppSort('published_at')
    setMusicSort('latest')
    setActionError('')
    setNotice('')
    mainScrollRef.current?.scrollTo?.({ top: 0 })
    void loadPublishedAll({ silent: publishedAllLoaded })
    if (mineLoaded) void loadMine({ silent: true })
  }, [loadPublishedAll, loadMine, publishedAllLoaded, mineLoaded])

  // Action handlers
  const openMiniAppExperience = async (extensionId: string, shareUrl?: string) => {
    setActionError('')
    if (desktopEngine.runtimeMode === 'web') {
      setNotice(tr('桌面小程序需在即我桌面端中打开体验'))
      return
    }
    setMiniAppOpeningId(extensionId)
    try {
      const result = await openMiniAppInWindowOrFallback({
        extensionId,
        ...(shareUrl === undefined ? {} : { shareUrl }),
      })
      if (result.mode === 'modal' && mountedRef.current) {
        setMiniAppPlayer({ session: result.session, ...(shareUrl ? { shareUrl } : {}) })
      }
    } catch (caught) {
      if (mountedRef.current) {
        setActionError(caught instanceof Error ? caught.message : tr('打开小程序失败，请重试'))
      }
    } finally {
      if (mountedRef.current) setMiniAppOpeningId(undefined)
    }
  }

  const copyMiniAppShare = async (item: ArkmeExtensionCatalogItem) => {
    if (!item.share?.url) return
    try {
      await navigator.clipboard?.writeText(item.share.url)
      setNotice(tr('已复制「{v0}」分享链接', { v0: item.name }))
    } catch {
      setActionError(tr('复制分享链接失败，请重试'))
    }
  }

  const applyPublishedTheme = (parsedTheme: AppearanceTheme, parsedLayout?: MessageCardLayout) => {
    arkmeAppearanceThemeStore.applyTheme(parsedTheme, parsedLayout ? { cardLayout: parsedLayout } : undefined)
    setNotice(tr('已应用主题「{v0}」', { v0: parsedTheme.name }))
  }

  const customizeTheme = (theme: AppearanceTheme, cardLayout?: MessageCardLayout) => {
    arkmeAppearanceThemeStore.stageCustomizeTheme(theme)
    if (cardLayout) {
      arkmeAppearanceThemeStore.applyTheme(theme, { cardLayout })
    }
    arkmeUi.openDshSettings('arkme-appearance')
  }

  const unlistPublishedTheme = async (item: ArkmeAppearanceThemeMarketItem) => {
    if (!item.recordUid) return
    setBusyThemeId(item.recordUid)
    setActionError('')
    try {
      // Preserve local copy in "我的作品 -> 主题" before unpublishing from market.
      const parsedTheme = validateAppearanceTheme(item.theme).theme
      const parsedLayout = item.cardLayout ? validateMessageCardLayout(item.cardLayout) : undefined
      const env = upsertLocalThemeSnapshot({
        accountKey,
        theme: parsedTheme,
        ...(parsedLayout ? { cardLayout: parsedLayout } : {}),
        source: 'unlisted',
      })
      setLocalThemeRecords(env.items)

      await callArkme('appearance.theme.market.unpublish', { recordUid: item.recordUid })
      setAllThemes(curr => curr.filter(row => row.recordUid !== item.recordUid))
      setMyRemoteThemes(curr => curr.filter(row => row.recordUid !== item.recordUid))
      setNotice(tr('已下架主题「{v0}」，本地副本已保留在我的作品中', { v0: item.name }))
    } catch (caught) {
      setActionError(caught instanceof Error ? caught.message : tr('下架主题失败'))
    } finally {
      if (mountedRef.current) setBusyThemeId(undefined)
    }
  }

  const deleteLocalTheme = (item: MyThemeWorkItem) => {
    const env = deleteLocalThemeRecord(accountKey, item.signature)
    setLocalThemeRecords(env.items)
    setNotice(tr('已从我的作品移除本地主题「{v0}」', { v0: item.theme.name }))
  }

  const toggleStickerSubscribe = async (pack: StickerPackSummary) => {
    const packId = pack.pack_id
    if (busyStickerIds.has(packId)) return
    setBusyStickerIds(curr => new Set(curr).add(packId))
    setActionError('')
    const isSub = pack.is_subscribed === true || subscribedStickerIds.has(packId)
    try {
      await callArkme<StickerPackSubscriptionMutateResponse>('sticker-packs.subscriptions.mutate', {
        action: isSub ? 'remove' : 'add',
        pack_id: packId,
      })
      arkmeStickerPackStore.notifySubscriptionsChanged()
      setAllStickers(curr => curr.map(row => row.pack_id === packId ? { ...row, is_subscribed: !isSub } : row))
      setSubscribedStickerIds(curr => {
        const next = new Set(curr)
        if (isSub) next.delete(packId)
        else next.add(packId)
        return next
      })
      setSubscribedStickerCount(curr => Math.max(0, curr + (isSub ? -1 : 1)))
      setNotice(isSub ? tr('已移除表情包「{v0}」', { v0: pack.name }) : tr('已添加表情包「{v0}」到聊天栏', { v0: pack.name }))
    } catch (caught) {
      setActionError(caught instanceof Error ? caught.message : tr('操作表情包失败，请重试'))
    } finally {
      if (mountedRef.current) {
        setBusyStickerIds(curr => {
          const next = new Set(curr)
          next.delete(packId)
          return next
        })
      }
    }
  }

  useEffect(() => {
    if (!accountKey) {
      setMyTeamsForPublish([])
      setMyTeamsLoadError('')
      return
    }
    if (publishMiniAppItem === undefined) return
    let cancelled = false
    setMyTeamsForPublish([])
    setMyTeamsLoadError('')
    void callArkme<ArkmeTeam[]>('team.app.teams', { expectedAccountKey: accountKey })
      .then(teams => {
        if (!cancelled) {
          setMyTeamsForPublish(Array.isArray(teams) ? teams : [])
          setMyTeamsLoadError('')
        }
      })
      .catch(caught => {
        if (!cancelled) {
          setMyTeamsForPublish([])
          setMyTeamsLoadError(caught instanceof Error ? caught.message : tr('加载团队列表失败'))
        }
      })
    return () => { cancelled = true }
  }, [accountKey, publishMiniAppItem, myTeamsRetryTick])

  const unpublishMyMiniApp = async (item: ArkmeMyExtensionItem) => {
    const extensionId = item.published?.extensionId
    if (!extensionId) return
    setBusyMiniAppId(extensionId)
    setActionError('')
    try {
      const isMiniAppArtifact = item.published?.artifactKind === 'arkme-miniapp'
      let nextVisibility: 'private' | 'public' | 'unlisted' | 'team' = 'private'
      if (isMiniAppArtifact) {
        const res = await callArkme<{ visibility?: 'private' | 'public' | 'unlisted' | 'team' }>('miniapps.visibility.unpublish', {
          extensionId,
        })
        nextVisibility = res?.visibility ?? 'private'
      } else {
        const updated = await callArkme<ArkmeExtensionCatalogItem>('extensions.metadata.update', {
          extensionId,
          name: item.name,
          description: item.description,
          visibility: 'private',
          clientMutationId: crypto.randomUUID(),
        })
        nextVisibility = updated.visibility ?? 'private'
      }
      setMyMiniApps(curr => curr.map(row => row.ownedRef === item.ownedRef && row.published
        ? { ...row, published: { ...row.published, visibility: nextVisibility } }
        : row))
      setAllMiniApps(curr => curr.filter(row => row.extension_id !== extensionId))
      setPublishedGamesStrip(curr => curr.filter(row => row.extension_id !== extensionId))
      setMiniAppsItems(curr => curr.filter(row => row.extension_id !== extensionId))
      setNotice(tr('已下架小程序「{v0}」', { v0: item.name }))
    } catch (caught) {
      setActionError(caught instanceof Error ? caught.message : tr('下架小程序失败'))
    } finally {
      if (mountedRef.current) setBusyMiniAppId(undefined)
    }
  }

  const submitPublishMiniApp = async (item: ArkmeMyExtensionItem, value: ArkmeExtensionPublishFormValue) => {
    setPublishMiniAppBusy(true)
    setPublishMiniAppError('')
    const wasPublic = item.published?.visibility === 'public'
    try {
      // Team-internal publish (`POST /api/v1/miniapps/visibility/publish-team`) — strictly isolated from public market (F8: zero fallback).
      if (value.publishAudience === 'team_internal') {
        const targetExtId = item.published?.extensionId
        if (!targetExtId) {
          throw new Error(tr('请先将小程序推送为私有版本，再发布到团队内部'))
        }
        if (!value.teamRef) {
          throw new Error(tr('请选择目标团队'))
        }
        const res = await callArkme<{ published?: boolean; visibility?: 'team' | 'private' | 'public' }>('miniapps.team.publish', {
          extensionId: targetExtId,
          teamRef: value.teamRef,
          name: value.name || item.name,
          description: value.description || item.description,
          ...(value.ageRating ? { ageRating: value.ageRating } : {}),
        })
        if (!res?.published) {
          throw new Error(tr('发布到团队内部尚未完成，请刷新确认后重试'))
        }
        let iconUploadFailed = false
        if (value.iconFile !== undefined) {
          try {
            await extensionSdk.setExtensionIcon(targetExtId, value.iconFile)
          } catch {
            iconUploadFailed = true
          }
        }
        setMyMiniApps(curr => curr.map(row => row.ownedRef === item.ownedRef && row.published
          ? { ...row, name: value.name || row.name, description: value.description || row.description, published: { ...row.published, visibility: 'team' } }
          : row))
        setPublishMiniAppItem(undefined)
        void loadMine({ silent: true })
        setNotice(iconUploadFailed
          ? tr('已将「{v0}」发布到团队内部，但图标上传失败，请稍后重试更换图标', { v0: value.name || item.name })
          : tr('已将「{v0}」发布到团队内部（仅团队成员可见，不上架公开市集）', { v0: value.name || item.name }))
        return
      }
      // If already published privately/team-internally and user wants to promote to public without new build:
      // MiniApps MUST use `miniapps.visibility.publish` (never `extensions.metadata.update`); generic extensions keep `extensions.metadata.update`.
      if (!item.publish.allowed && item.published?.extensionId && value.visibility === 'public') {
        const isMiniAppArtifact = item.published.artifactKind === 'arkme-miniapp'
        let nextVisibility: 'private' | 'public' | 'unlisted' | 'team' = 'public'
        let nextName = value.name || item.name
        if (isMiniAppArtifact) {
          // For an already team-owned MiniApp, omit publisherType/teamRef unless an authoritative
          // teamRef was explicitly supplied so the server preserves its real publisher_team_id
          // instead of accidentally substituting availableTeams[0].
          const pubRes = await callArkme<{ published?: boolean; visibility?: 'private' | 'public' | 'unlisted' | 'team'; audit_status?: string; audit_reason?: string }>('miniapps.visibility.publish', {
            extensionId: item.published.extensionId,
            ...(item.published.version ? { version: item.published.version } : {}),
            name: nextName,
            description: value.description || item.description,
            ...(value.ageRating ? { ageRating: value.ageRating } : {}),
            ...(value.teamRef ? { publisherType: 'team', teamRef: value.teamRef } : {}),
          })
          if (pubRes?.audit_status === 'rejected') {
            throw new Error(pubRes.audit_reason || tr('公开上架安全审核未通过，请修改后重试'))
          }
          nextVisibility = pubRes?.visibility ?? (pubRes?.published ? 'public' : item.published.visibility)
        } else {
          const updated = await callArkme<ArkmeExtensionCatalogItem>('extensions.metadata.update', {
            extensionId: item.published.extensionId,
            name: nextName,
            description: value.description || item.description,
            visibility: 'public',
            clientMutationId: crypto.randomUUID(),
          })
          nextVisibility = updated.visibility ?? 'public'
          nextName = updated.name || nextName
        }
        if (value.iconFile !== undefined) {
          try {
            await extensionSdk.setExtensionIcon(item.published.extensionId, value.iconFile)
          } catch {
            // Non-fatal icon upload failure
          }
        }
        setPublishMiniAppItem(undefined)
        if (!wasPublic && nextVisibility === 'public') {
          jumpToJustPublished({ category: 'miniapp', id: item.published.extensionId, title: nextName })
        } else {
          void loadMine({ silent: true })
          setNotice(tr('小程序「{v0}」已更新', { v0: nextName }))
        }
        return
      }
      const mutation = nextExtensionPublishMutation(
        publishMutationRef.current,
        item.ownedRef,
        value.version,
        () => crypto.randomUUID(),
      )
      publishMutationRef.current = mutation
      const {
        iconFile,
        publishAudience: _publishAudience,
        teamRef: _teamRef,
        ageRating: _ageRating,
        ...publishValue
      } = value
      const result = await callArkme<ArkmeExtensionPublishResult>('extensions.mine.publish', {
        ownedRef: item.ownedRef,
        ...publishValue,
        clientMutationId: mutation.id,
      })
      if (result.status !== 'published') {
        throw new Error(result.error_message || result.validation_error_message || tr('发布尚未完成，请稍后重试'))
      }
      publishMutationRef.current = undefined
      if (iconFile !== undefined) {
        try {
          await extensionSdk.setExtensionIcon(result.extension_id, iconFile)
        } catch {
          // Non-fatal icon upload failure
        }
      }
      setPublishMiniAppItem(undefined)
      if (!wasPublic && value.visibility === 'public') {
        jumpToJustPublished({ category: 'miniapp', id: result.extension_id, title: value.name || item.name })
      } else {
        void loadMine({ silent: true })
        setNotice(tr('小程序「{v0}」已发布', { v0: value.name || item.name }))
      }
    } catch (caught) {
      setPublishMiniAppError(caught instanceof Error ? caught.message : String(caught))
    } finally {
      if (mountedRef.current) setPublishMiniAppBusy(false)
    }
  }

  const handlePublishMusic = async (work: MusicWorkSummaryView) => {
    setBusyMusicId(work.work_id)
    setActionError('')
    try {
      const res = await callArkme<MusicWorkPublishResult>('music-works.publish', {
        workId: work.work_id,
      })
      if (res.published || res.audit_status === 'approved') {
        setMyMusic(curr => curr.map(row => row.work_id === work.work_id ? { ...row, ...(res.work ?? {}), visibility: 'public', status: 'active' } : row))
        jumpToJustPublished({ category: 'music', id: work.work_id, title: res.work?.title || work.title })
      } else if (res.audit_status === 'pending' || res.audit_status === 'pending_review') {
        setMyMusic(curr => curr.map(row => row.work_id === work.work_id ? { ...row, status: 'pending_review' } : row))
        setNotice(tr('音乐「{v0}」已提交审核，通过后将在市集公开展示', { v0: work.title }))
      } else {
        setActionError(res.audit_reason || tr('音乐未通过上架审核，请修改后重试'))
      }
    } catch (caught) {
      setActionError(caught instanceof Error ? caught.message : tr('上架音乐失败'))
    } finally {
      if (mountedRef.current) setBusyMusicId(undefined)
    }
  }

  const handleUnpublishMusic = async (work: MusicWorkSummaryView) => {
    setBusyMusicId(work.work_id)
    setActionError('')
    try {
      await callArkme('music-works.unpublish', { workId: work.work_id })
      setMyMusic(curr => curr.map(row => row.work_id === work.work_id ? { ...row, visibility: 'private' } : row))
      setAllMusic(curr => curr.filter(row => row.work_id !== work.work_id))
      setMusicItems(curr => curr.filter(row => row.work_id !== work.work_id))
      setNotice(tr('已下架音乐「{v0}」', { v0: work.title }))
    } catch (caught) {
      setActionError(caught instanceof Error ? caught.message : tr('下架音乐失败'))
    } finally {
      if (mountedRef.current) setBusyMusicId(undefined)
    }
  }

  const togglePlayMusic = (work: MusicWorkSummaryView, queueSource: readonly MusicWorkSummaryView[]) => {
    if (activeMusicWork?.work_id === work.work_id) {
      setMusicPlaying(curr => !curr)
      return
    }
    setMusicQueue(queueSource.length > 0 ? [...queueSource] : [work])
    setActiveMusicWork(work)
    setMusicPlaying(true)
  }

  const launchArkoUpgrade = (
    item: ArkmeMyExtensionItem,
    capabilities: readonly MiniAppPlatformCapability[],
  ) => {
    const extensionId = item.published?.extensionId
    if (!extensionId) return
    const prompt = buildMiniAppCapabilityUpgradePrompt(
      {
        extensionId,
        name: item.name,
        ...(item.published?.version ? { version: item.published.version } : {}),
      },
      capabilities,
      upgradeCapabilityFilter,
    )
    const draftKey = arkmeArkoComposerDraftKey(effectiveUserId)
    if (draftKey !== undefined) {
      arkmeComposerDraftStore.setRichText(draftKey, prompt, [])
    }
    arkmeUi.showArkoWithPrefill(prompt)
  }

  const triggerCreate = (target: UnifiedMarketConcreteCategory) => {
    setCreateMenuOpen(false)
    if (target === 'sticker') {
      arkmeStickerPackStore.openWorkshop(sanitizeWorkshopLaunchPayload(undefined))
      return
    }
    const prompts: Record<Exclude<UnifiedMarketConcreteCategory, 'sticker'>, string> = {
      theme: '帮我设计一套适合桌面端的聊天主题：',
      miniapp: '帮我做一个实用的小程序：',
      game: '帮我创作一款好玩的小游戏（可支持单人或私聊/群聊好友对战）：',
      music: '帮我创作一首原创音乐：',
    }
    const prompt = prompts[target]
    const draftKey = arkmeArkoComposerDraftKey(effectiveUserId)
    if (draftKey !== undefined) {
      arkmeComposerDraftStore.setRichText(draftKey, prompt, [])
    }
    arkmeUi.showArkoWithPrefill(prompt)
  }

  // Computed merged lists
  const visiblePublishedAllMiniApps = useMemo(() => {
    if (!marketMiniAppEntryEnabled) return []
    if (miniAppGameEntryEnabled) return allMiniApps
    return allMiniApps.filter(item => !isMiniAppGameCatalog(item))
  }, [allMiniApps, marketMiniAppEntryEnabled, miniAppGameEntryEnabled])

  const visiblePublishedMiniAppsTabItems = useMemo(() => {
    if (!marketMiniAppEntryEnabled) return []
    if (miniAppGameEntryEnabled) return miniAppsItems
    return miniAppsItems.filter(item => !isMiniAppGameCatalog(item))
  }, [miniAppsItems, marketMiniAppEntryEnabled, miniAppGameEntryEnabled])

  const mergedPublishedAll = useMemo(
    () => mergePublishedEntriesSafePrefix({
      themes: allThemes,
      themesHasMore: allThemesCursor.hasMore,
      stickers: allStickers,
      stickersHasMore: allStickersCursor.hasMore,
      miniApps: visiblePublishedAllMiniApps,
      miniAppsHasMore: marketMiniAppEntryEnabled && allMiniAppsCursor.hasMore,
      music: allMusic,
      musicHasMore: allMusicCursor.hasMore,
      ...(highlightTarget === undefined ? {} : { highlight: highlightTarget }),
    }),
    [
      allThemes,
      allThemesCursor.hasMore,
      allStickers,
      allStickersCursor.hasMore,
      visiblePublishedAllMiniApps,
      marketMiniAppEntryEnabled,
      miniAppGameEntryEnabled,
      allMiniAppsCursor.hasMore,
      allMusic,
      allMusicCursor.hasMore,
      highlightTarget,
    ],
  )

  const mergedMyThemes = useMemo(() => {
    const effectiveRecords = localThemeRecords.length > 0
      ? localThemeRecords
      : loadLocalThemeLibraryEnvelope(accountKey).items
    return mergeMyThemeWorks(effectiveRecords, myRemoteThemes)
  }, [myRemoteThemes, localThemeRecords, accountKey])

  const mergedMyWorksAll = useMemo(
    () => mergeMyWorksEntriesSafePrefix({
      themes: mergedMyThemes,
      stickers: myStickers,
      stickersHasMore: myStickersCursor.hasMore,
      miniApps: myMiniApps,
      music: myMusic,
      musicHasMore: myMusicCursor.hasMore,
    }),
    [mergedMyThemes, myStickers, myStickersCursor.hasMore, myMiniApps, myMusic, myMusicCursor.hasMore],
  )

  const pendingUpgradesForMyMiniApp = useCallback((item: ArkmeMyExtensionItem): MiniAppPlatformCapability[] => {
    const compat = mergeFreshCapabilityCompat({
      platform_capabilities: item.published?.platformCapabilities,
      pending_capability_upgrades: item.published?.pendingCapabilityUpgrades,
    })
    return resolvePendingCapabilityDetails(compat.pending_capability_upgrades, compat.platform_capabilities)
  }, [])

  const pendingUpgradeMiniApps = useMemo(
    () => myMiniApps.filter(item => pendingUpgradesForMyMiniApp(item).length > 0),
    [myMiniApps, pendingUpgradesForMyMiniApp],
  )

  const pendingUpgradeCount = pendingUpgradeMiniApps.length > 0
    ? pendingUpgradeMiniApps.length
    : (myMiniAppsUpgradeSummary?.pending_app_count ?? 0)

  const visibleMyMiniApps = useMemo(() => {
    const base = !upgradeOnly
      ? myMiniApps
      : !upgradeCapabilityFilter
        ? pendingUpgradeMiniApps
        : pendingUpgradeMiniApps.filter(item => pendingUpgradesForMyMiniApp(item).some(
          cap => cap.capability_id === upgradeCapabilityFilter,
        ))
    if (miniAppKind === 'game') return base.filter(item => isMyExtensionGame(item))
    if (miniAppKind === 'app') return base.filter(item => !isMyExtensionGame(item))
    return base
  }, [upgradeOnly, upgradeCapabilityFilter, myMiniApps, pendingUpgradeMiniApps, pendingUpgradesForMyMiniApp, miniAppKind])

  const pendingUpgradeSummaryHint = myMiniAppsUpgradeSummary?.capabilities
    ?.map(cap => cap.author_upgrade_hint?.trim() || cap.title)
    .filter(Boolean)
    .slice(0, 2)
    .join(' · ') || ''

  // When DSH engine finishes starting in background, seamlessly refresh My Works so local unpublished drafts appear
  useEffect(() => {
    const prev = prevDshRuntimeReadyRef.current
    prevDshRuntimeReadyRef.current = dshRuntimeReady
    if (!prev && dshRuntimeReady && mineLoaded) {
      void loadMine({ silent: true })
    }
  }, [dshRuntimeReady, mineLoaded, loadMine])

  // Isolated Legacy DSH Plugin Mode
  if (legacyDshMode) {
    if (!dshRuntimeReady) {
      return <section
        role="region"
        aria-label={tr('桌面插件')}
        data-unified-market-legacy-dsh-gate="true"
        style={styles.root}
      >
        <header
          data-arkme-window-drag-region="marketplace"
          style={styles.header}
        >
          <div style={{ display: 'flex', alignItems: 'center', gap: 10, minWidth: 0 }}>
            <button
              type="button"
              data-legacy-dsh-back="true"
              style={styles.subtleBtn}
              onClick={() => {
                setLegacyDshMode(false)
                onShareExit?.()
              }}
            >
              <ArrowLeft size={14} aria-hidden />
              <span>{tr('返回市集')}</span>
            </button>
            <h2 style={styles.title}>{tr('桌面插件')}</h2>
            <span style={{
              fontSize: 11,
              fontWeight: 600,
              color: arkmeTheme.secondary,
              padding: '2px 8px',
              borderRadius: 999,
              border: `1px solid ${arkmeTheme.border}`,
              background: arkmeTheme.input,
            }}>{tr('旧版 DSH')}</span>
          </div>
        </header>
        <div style={{ flex: 1, minHeight: 0, overflow: 'auto', display: 'flex', flexDirection: 'column' }}>
          <ArkmeDshEnginePanel
            context="extensions"
            engine={desktopEngine}
            onStart={desktopEngine.start}
            onInstallAndStart={desktopEngine.installAndStart}
            onCancelInstall={desktopEngine.cancelInstall}
            onRestart={desktopEngine.restart}
            onRepairSafeMode={desktopEngine.repairSafeMode}
            onReturnHome={() => {
              setLegacyDshMode(false)
              onShareExit?.()
            }}
          />
        </div>
      </section>
    }
    const backFromLegacy = () => {
      setLegacyDshMode(false)
      void refreshLegacyUpdateCount()
    }
    return <LegacyDshMarketErrorBoundary
      key={legacyDshAttempt}
      onBack={() => {
        setLegacyDshAttempt(current => current + 1)
        backFromLegacy()
      }}
      onRetry={() => { setLegacyDshAttempt(current => current + 1) }}
    >
      <Suspense fallback={
        <section
          role="status"
          data-legacy-dsh-loading="true"
          style={{
            width: '100%',
            height: '100%',
            display: 'flex',
            flexDirection: 'column',
            alignItems: 'center',
            justifyContent: 'center',
            gap: 12,
            padding: 32,
            boxSizing: 'border-box',
            background: arkmeTheme.base,
            color: arkmeTheme.secondary,
            fontSize: 13,
          }}
        >
          <div>{tr('正在加载桌面插件市集…')}</div>
          <button
            type="button"
            data-legacy-dsh-fallback-back="true"
            style={{
              height: 32,
              padding: '0 12px',
              borderRadius: 8,
              border: `1px solid ${arkmeTheme.border}`,
              background: arkmeTheme.layer1,
              color: arkmeTheme.text,
              font: 'inherit',
              fontSize: 12,
              cursor: 'pointer',
            }}
            onClick={backFromLegacy}
          >{tr('返回统一市集')}</button>
        </section>
      }>
        <LazyArkmeMarketplace
          displayMode="page"
          legacyDshIsolated
          onBackToUnifiedMarket={backFromLegacy}
          {...(currentSessionId === undefined ? {} : { currentSessionId })}
          {...(currentUserId === undefined ? {} : { currentUserId })}
          {...(currentUserAvatarRef === undefined ? {} : { currentUserAvatarRef })}
          {...(shareRef === undefined ? {} : { shareRef })}
          {...(shareAction === undefined ? {} : { shareAction })}
          {...(initialSharePresentation === undefined ? {} : { initialSharePresentation })}
          {...(initialExtensionId === undefined ? {} : { initialExtensionId })}
          {...(initialAuthorFilter === undefined ? {} : { initialAuthorFilter })}
          {...(initialMarketplaceIntent === undefined ? {} : { initialMarketplaceIntent })}
          {...(onShareResolved === undefined ? {} : { onShareResolved })}
          {...(onShareExit === undefined ? {} : { onShareExit })}
          {...(onPrivateChatOpened === undefined ? {} : { onPrivateChatOpened })}
        />
      </Suspense>
    </LegacyDshMarketErrorBoundary>
  }

  const refreshActiveView = () => {
    setActionError('')
    if (section === 'mine') {
      void loadMine()
      return
    }
    if (category === 'miniapp') {
      void loadPublishedMiniApps(miniAppQuery, miniAppSort, miniAppKind)
      return
    }
    if (category === 'music') {
      void loadPublishedMusic(musicSort)
      return
    }
    void loadPublishedAll()
  }

  const isCurrentViewLoading = section === 'mine'
    ? mineLoading
    : category === 'miniapp'
      ? miniAppsLoading
      : category === 'music'
        ? musicLoading
        : publishedAllLoading

  const activeError = section === 'mine'
    ? mineError
    : category === 'miniapp'
      ? miniAppsError
      : category === 'music'
        ? musicError
        : publishedAllError

  return <section
    role="region"
    aria-label={tr('Arkme 市集')}
    aria-labelledby="arkme-marketplace-title"
    data-unified-market-page="true"
    style={styles.root}
  >
    {/* Primary Header */}
    <header
      data-arkme-window-drag-region="marketplace"
      data-market-header-layer="primary"
      style={styles.header}
    >
      <h2 id="arkme-marketplace-title" style={styles.title}>{tr('市集')}</h2>
      <div
        role="tablist"
        aria-label={tr('市集板块')}
        data-arkme-window-drag-region="marketplace"
        style={styles.segmented}
      >
        <button
          type="button"
          role="tab"
          aria-selected={section === 'published'}
          data-unified-market-section="published"
          style={{ ...styles.segBtn, ...(section === 'published' ? styles.segBtnActive : {}) }}
          onClick={() => { setSection('published') }}
        >{tr('已上架')}</button>
        <button
          type="button"
          role="tab"
          aria-selected={section === 'mine'}
          data-unified-market-section="mine"
          style={{ ...styles.segBtn, ...(section === 'mine' ? styles.segBtnActive : {}) }}
          onClick={() => {
            setSection('mine')
            setHighlightTarget(undefined)
          }}
        >{tr('我的作品')}</button>
      </div>

      <div style={styles.headerRight} ref={createMenuRef}>
        <button
          type="button"
          data-arkme-feedback="primary"
          data-unified-market-create-trigger="true"
          aria-haspopup="menu"
          aria-expanded={createMenuOpen}
          style={styles.createBtn}
          onClick={() => { setCreateMenuOpen(curr => !curr) }}
        >
          <Sparkle size={14} weight="fill" aria-hidden />
          <span>{tr('创作')}</span>
        </button>

        <button
          type="button"
          data-arkme-feedback="neutral"
          data-unified-market-legacy-dsh-entry="true"
          style={styles.legacyDshBtn}
          title={tr('管理桌面端 DSH 插件（已与 Arko 统一市集隔离）')}
          onClick={() => {
            setCreateMenuOpen(false)
            setLegacyDshMode(true)
          }}
        >
          <PuzzlePiece size={14} aria-hidden />
          <span>{tr('桌面插件')}</span>
          {legacyDshUpdateCount > 0 && (
            <span data-unified-market-legacy-dsh-badge="true" style={styles.updateBadge}>
              {legacyDshUpdateCount}
            </span>
          )}
        </button>

        {createMenuOpen && (
          <div role="menu" aria-label={tr('创作作品类型')} data-unified-market-create-menu="true" style={styles.createMenu}>
            {([
              { id: 'theme' as const, label: '创作主题', desc: '让 Arko 定制专属桌面与聊天外观', Icon: Palette, color: '#4E63D9' },
              { id: 'sticker' as const, label: '创作表情包', desc: '打开表情包工坊，批量生成聊天贴纸', Icon: Smiley, color: '#D97706' },
              ...(marketMiniAppEntryEnabled
                ? [{ id: 'miniapp' as const, label: '创作小程序', desc: '让 Arko 写一个实用工具或效率看板', Icon: SquaresFour, color: '#16A34A' }]
                : []),
              ...(miniAppGameEntryEnabled
                ? [{ id: 'game' as const, label: '创作小游戏', desc: '让 Arko 制作单人或私聊/群聊联机小游戏', Icon: GameController, color: '#7C3AED' }]
                : []),
              { id: 'music' as const, label: '创作音乐', desc: '让 Arko 谱写一首原创旋律或歌曲', Icon: MusicNote, color: '#DB2777' },
            ]).map(({ id, label, desc, Icon, color }) => (
              <button
                key={id}
                type="button"
                role="menuitem"
                data-unified-market-create-item={id}
                style={styles.createMenuItem}
                onClick={() => triggerCreate(id)}
              >
                <span style={{
                  width: 28,
                  height: 28,
                  borderRadius: 8,
                  background: `${color}18`,
                  color,
                  display: 'grid',
                  placeItems: 'center',
                  flex: 'none',
                }}>
                  <Icon size={15} weight="bold" aria-hidden />
                </span>
                <span style={{ display: 'flex', flexDirection: 'column', gap: 1, minWidth: 0 }}>
                  <span style={{ fontSize: 12.5, fontWeight: 600 }}>{tr(label)}</span>
                  <span style={{ fontSize: 11, color: arkmeTheme.secondary }}>{tr(desc)}</span>
                </span>
              </button>
            ))}
            {externalAgentMiniAppGuideEnabled && (
              <>
                <div style={{ height: 1, background: arkmeTheme.borderSoft, margin: '4px 6px' }} />
                <button
                  type="button"
                  role="menuitem"
                  data-unified-market-create-item="external-miniapp"
                  style={styles.createMenuItem}
                  onClick={() => {
                    setCreateMenuOpen(false)
                    setExternalAgentModal({ isGame: miniAppKind === 'game' && miniAppGameEntryEnabled })
                  }}
                >
                  <span style={{
                    width: 28,
                    height: 28,
                    borderRadius: 8,
                    background: arkmeTheme.accentSoft,
                    color: arkmeTheme.accent,
                    display: 'grid',
                    placeItems: 'center',
                    flex: 'none',
                  }}>
                    <PuzzlePiece size={15} weight="bold" aria-hidden />
                  </span>
                  <span style={{ display: 'flex', flexDirection: 'column', gap: 1, minWidth: 0 }}>
                    <span style={{ fontSize: 12.5, fontWeight: 600, color: arkmeTheme.accent }}>{tr('用外部 Agent 开发小程序')}</span>
                    <span style={{ fontSize: 11, color: arkmeTheme.secondary }}>{tr('Claude / Cursor / Codex / Antigravity · CLI & MCP')}</span>
                  </span>
                </button>
              </>
            )}
          </div>
        )}
      </div>
    </header>

    {/* Secondary Bar: 5 Category Pills + Contextual Controls */}
    <div data-market-header-layer="secondary" style={styles.subbar}>
      <div role="tablist" aria-label={tr('作品分类')} style={styles.categoryRow}>
        {CATEGORY_TABS.filter((tab) => tab.id !== 'miniapp' || marketMiniAppEntryEnabled).map(tab => (
          <button
            key={tab.id}
            type="button"
            role="tab"
            aria-selected={category === tab.id}
            data-unified-market-category={tab.id}
            style={{ ...styles.categoryPill, ...(category === tab.id ? styles.categoryPillActive : {}) }}
            onClick={() => {
              setCategory(tab.id)
              if (tab.id !== 'all' && highlightTarget !== undefined && tab.id !== highlightTarget.category) {
                setHighlightTarget(undefined)
              }
            }}
          >{tr(tab.label)}</button>
        ))}
      </div>

      <div style={styles.toolbarRight}>
        {category === 'miniapp' && (
          <div role="group" aria-label={tr('小程序细分品类')} data-unified-market-miniapp-kind-bar="true" style={styles.sortGroup}>
            {([
              { id: 'all' as const, label: '全部' },
              { id: 'app' as const, label: '实用工具' },
              ...(miniAppGameEntryEnabled ? [{ id: 'game' as const, label: '小游戏' }] : []),
            ]).map(opt => (
              <button
                key={opt.id}
                type="button"
                data-unified-market-miniapp-kind={opt.id}
                aria-pressed={miniAppKind === opt.id}
                style={{
                  ...styles.sortBtn,
                  ...(miniAppKind === opt.id
                    ? {
                        ...styles.sortBtnActive,
                        ...(opt.id === 'game' ? { color: '#7C3AED', background: 'rgba(124, 58, 237, 0.14)' } : {}),
                      }
                    : {}),
                }}
                onClick={() => setMiniAppKind(opt.id)}
              >{tr(opt.label)}</button>
            ))}
          </div>
        )}
        {section === 'published' && category === 'miniapp' && (
          <>
            <label style={styles.searchWrap}>
              <MagnifyingGlass size={14} aria-hidden />
              <input
                type="search"
                data-unified-market-miniapp-search="true"
                aria-label={tr('搜索小程序')}
                placeholder={tr('搜索小程序、功能或作者…')}
                value={miniAppQuery}
                onChange={event => setMiniAppQuery(event.target.value)}
                style={styles.searchInput}
              />
            </label>
            <div role="group" aria-label={tr('小程序排序')} style={styles.sortGroup}>
              {MINIAPP_SORTS.map(opt => (
                <button
                  key={opt.value}
                  type="button"
                  data-unified-market-miniapp-sort={opt.value}
                  aria-pressed={miniAppSort === opt.value}
                  style={{ ...styles.sortBtn, ...(miniAppSort === opt.value ? styles.sortBtnActive : {}) }}
                  onClick={() => setMiniAppSort(opt.value)}
                >{tr(opt.label)}</button>
              ))}
            </div>
          </>
        )}

        {section === 'published' && category === 'music' && (
          <>
            <div role="group" aria-label={tr('音乐排序')} style={styles.sortGroup}>
              {MUSIC_SORTS.map(opt => (
                <button
                  key={opt.value}
                  type="button"
                  data-unified-market-music-sort={opt.value}
                  aria-pressed={musicSort === opt.value}
                  style={{ ...styles.sortBtn, ...(musicSort === opt.value ? styles.sortBtnActive : {}) }}
                  onClick={() => setMusicSort(opt.value)}
                >{tr(opt.label)}</button>
              ))}
            </div>
            {musicItems.length > 0 && (
              <button
                type="button"
                data-unified-market-music-play-all="true"
                style={styles.subtleBtn}
                onClick={() => {
                  const first = musicItems[0]
                  if (first) {
                    setMusicQueue(musicItems)
                    setActiveMusicWork(first)
                    setMusicPlaying(true)
                  }
                }}
              >
                <Play size={13} weight="fill" aria-hidden />
                <span>{tr('全部播放')}</span>
              </button>
            )}
          </>
        )}

        {section === 'published' && category === 'theme' && (
          <button
            type="button"
            data-unified-market-open-theme-editor="true"
            style={styles.subtleBtn}
            onClick={() => arkmeUi.openDshSettings('arkme-appearance')}
          >
            <SlidersHorizontal size={13} aria-hidden />
            <span>{tr('外观编辑器')}</span>
          </button>
        )}

        {section === 'published' && category === 'all' && (
          <span style={{ fontSize: 12, color: arkmeTheme.tertiary }}>{tr('按最近上架排序')}</span>
        )}

        <button
          type="button"
          aria-label={tr('刷新')}
          disabled={isCurrentViewLoading}
          style={styles.subtleBtn}
          onClick={refreshActiveView}
        >
          <ArrowsClockwise size={13} aria-hidden />
          <span>{isCurrentViewLoading ? tr('加载中…') : tr('刷新')}</span>
        </button>
      </div>
    </div>

    {/* Main Content Scroll Viewport */}
    <main ref={mainScrollRef} style={styles.body} data-unified-market-scroll="true">
      {highlightTarget !== undefined && section === 'published' && (
        <div role="status" data-unified-market-highlight-banner="true" style={{ ...styles.banner, ...styles.highlightBanner }}>
          <span style={{ display: 'inline-flex', alignItems: 'center', gap: 7, fontWeight: 600 }}>
            <CheckCircle size={16} weight="fill" aria-hidden />
            <span>{tr('「{v0}」已上架，已为你置顶展示', { v0: highlightTarget.title || highlightTarget.id })}</span>
          </span>
          <button
            type="button"
            aria-label={tr('关闭提示')}
            style={{ border: 0, background: 'transparent', color: 'inherit', cursor: 'pointer', padding: 2 }}
            onClick={() => setHighlightTarget(undefined)}
          >
            <X size={14} aria-hidden />
          </button>
        </div>
      )}

      {notice !== '' && (highlightTarget === undefined || section !== 'published') && (
        <div role="status" data-unified-market-notice="true" style={{ ...styles.banner, ...styles.statusBanner }}>
          <span>{notice}</span>
          <button
            type="button"
            aria-label={tr('关闭提示')}
            style={{ border: 0, background: 'transparent', color: 'inherit', cursor: 'pointer', padding: 2 }}
            onClick={() => setNotice('')}
          >
            <X size={14} aria-hidden />
          </button>
        </div>
      )}

      {actionError !== '' && (
        <div role="alert" style={{ ...styles.banner, ...styles.errorBanner }}>
          <span>{actionError}</span>
          <button
            type="button"
            aria-label={tr('关闭错误')}
            style={{ border: 0, background: 'transparent', color: 'inherit', cursor: 'pointer', padding: 2 }}
            onClick={() => setActionError('')}
          >
            <X size={14} aria-hidden />
          </button>
        </div>
      )}

      {activeError !== '' && (
        <div role="alert" style={{ ...styles.banner, ...styles.errorBanner }}>
          <span>{activeError}</span>
          <button type="button" style={styles.subtleBtn} onClick={refreshActiveView}>{tr('重试')}</button>
        </div>
      )}

      {isCurrentViewLoading && (
        <div role="status" style={{ padding: '44px 0', textAlign: 'center', fontSize: 13, color: arkmeTheme.secondary }}>
          {tr('正在加载市集内容…')}
        </div>
      )}

      {/* ===================== PUBLISHED SECTION ===================== */}
      {!isCurrentViewLoading && section === 'published' && category === 'all' && (
        <>
          {miniAppGameEntryEnabled && publishedGamesStrip.length > 0 && (
            <section
              data-unified-market-games-spotlight="true"
              style={{
                display: 'flex',
                flexDirection: 'column',
                gap: 10,
                padding: '12px 14px',
                borderRadius: 14,
                border: `1px solid ${arkmeTheme.borderSoft}`,
                background: arkmeTheme.layer1,
              }}
            >
              <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 10 }}>
                <div style={{ display: 'inline-flex', alignItems: 'center', gap: 7, fontSize: 13.5, fontWeight: 700, color: arkmeTheme.text }}>
                  <GameController size={16} weight="fill" color="#7C3AED" aria-hidden />
                  <span>{tr('小游戏专区')}</span>
                  <span style={{ fontSize: 11.5, fontWeight: 500, color: arkmeTheme.secondary }}>{tr('休闲单人 · 好友对战')}</span>
                </div>
                <button
                  type="button"
                  data-unified-market-games-view-all="true"
                  style={{ ...styles.subtleBtn, height: 26, fontSize: 12, color: '#7C3AED' }}
                  onClick={() => {
                    setMiniAppKind('game')
                    setCategory('miniapp')
                  }}
                >
                  <span>{tr('全部小游戏')}</span>
                  <CaretRight size={12} weight="bold" aria-hidden />
                </button>
              </div>
              <div style={{ display: 'flex', gap: 10, overflowX: 'auto', paddingBottom: 2 }}>
                {publishedGamesStrip.map(game => {
                  const badge = formatMiniAppRoomBadge(game.room_summary, { isGame: true })
                  return (
                    <button
                      key={game.extension_id}
                      type="button"
                      data-unified-market-game-spotlight-card={game.extension_id}
                      onClick={() => { void openMiniAppExperience(game.extension_id, game.share?.url) }}
                      style={{
                        flex: '0 0 184px',
                        display: 'flex',
                        alignItems: 'center',
                        gap: 10,
                        padding: 10,
                        borderRadius: 12,
                        border: `1px solid ${arkmeTheme.borderSoft}`,
                        background: arkmeTheme.base,
                        textAlign: 'left',
                        cursor: 'pointer',
                        color: arkmeTheme.text,
                      }}
                    >
                      <ArkmeExtensionAvatar extensionId={game.extension_id} iconRef={game.icon_ref} size={36} />
                      <div style={{ flex: 1, minWidth: 0, display: 'flex', flexDirection: 'column', gap: 3 }}>
                        <span style={{ fontSize: 12.5, fontWeight: 650, whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}>
                          {game.name}
                        </span>
                        <span style={{ fontSize: 11, fontWeight: 600, color: '#7C3AED', whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}>
                          {tr(badge || '小游戏')}
                        </span>
                      </div>
                    </button>
                  )
                })}
              </div>
            </section>
          )}
          {mergedPublishedAll.entries.length === 0 ? (
            <div style={styles.empty} data-unified-market-empty="published-all">
              <Sparkle size={26} color={arkmeTheme.tertiary} aria-hidden />
              <div style={styles.emptyTitle}>{tr('市集暂时空空的')}</div>
              <div style={styles.emptyDesc}>{tr('用 Arko 创作你的第一套主题、表情包、小程序或音乐，并一键上架分享给大家。')}</div>
              <button type="button" style={styles.createBtn} onClick={() => setCreateMenuOpen(true)}>
                <Sparkle size={14} weight="fill" aria-hidden />
                <span>{tr('去创作')}</span>
              </button>
            </div>
          ) : (
            <div style={styles.mixedGrid} data-unified-market-feed="published-all">
              {mergedPublishedAll.entries.map(entry => {
                const isHl = matchesHighlight(entry, highlightTarget)
                if (entry.kind === 'miniapp') {
                  return <PublishedMiniAppCard
                    key={entry.key}
                    item={entry.item}
                    showCategoryBadge
                    highlighted={isHl}
                    opening={miniAppOpeningId === entry.item.extension_id}
                    onDirectOpen={item => { void openMiniAppExperience(item.extension_id, item.share?.url) }}
                    onOpenDetail={item => { setDetailTarget({ extensionId: item.extension_id }) }}
                    onCopyShare={item => { void copyMiniAppShare(item) }}
                    onShowPeople={item => {
                      setPeopleTarget({
                        extensionId: item.extension_id,
                        name: item.name,
                        initialCount: resolveMiniAppInstallerCount(item) ?? 0,
                      })
                    }}
                  />
                }
                if (entry.kind === 'theme') {
                  const parsed = validateAppearanceTheme(entry.item.theme).theme
                  const parsedLayout = entry.item.cardLayout ? validateMessageCardLayout(entry.item.cardLayout) : undefined
                  const isOwner = effectiveUserId !== undefined && entry.item.author?.userId === effectiveUserId
                  return <PublishedThemeCard
                    key={entry.key}
                    item={entry.item}
                    previewMode={previewMode}
                    showCategoryBadge
                    highlighted={isHl}
                    applied={arkmeAppearanceThemeStore.isThemeApplied(parsed)}
                    isOwner={isOwner}
                    unlisting={busyThemeId === entry.item.recordUid}
                    onApply={applyPublishedTheme}
                    onCustomize={() => customizeTheme(parsed, parsedLayout)}
                    onUnlist={item => { void unlistPublishedTheme(item) }}
                  />
                }
                if (entry.kind === 'sticker') {
                  const isSub = entry.item.is_subscribed === true || subscribedStickerIds.has(entry.item.pack_id)
                  return <PublishedStickerCard
                    key={entry.key}
                    pack={{ ...entry.item, is_subscribed: isSub }}
                    showCategoryBadge
                    highlighted={isHl}
                    busy={busyStickerIds.has(entry.item.pack_id)}
                    onOpenDetail={pack => setStickerDetailTarget({ packId: pack.pack_id, ...(pack.version ? { packVersion: pack.version } : {}) })}
                    onToggleSubscribe={pack => { void toggleStickerSubscribe(pack) }}
                  />
                }
                return <PublishedMusicCard
                  key={entry.key}
                  work={entry.item}
                  showCategoryBadge
                  highlighted={isHl}
                  isCurrent={activeMusicWork?.work_id === entry.item.work_id}
                  isPlaying={musicPlaying && activeMusicWork?.work_id === entry.item.work_id}
                  onPlayToggle={work => togglePlayMusic(work, allMusic)}
                />
              })}
            </div>
          )}

          {mergedPublishedAll.hasMore && (
            <div style={styles.loadMoreWrap}>
              <button
                type="button"
                disabled={publishedAllLoadingMore}
                style={styles.loadMoreBtn}
                onClick={() => { void loadMorePublishedAll() }}
              >{publishedAllLoadingMore ? tr('加载中…') : tr('加载更多')}</button>
            </div>
          )}
        </>
      )}

      {!isCurrentViewLoading && section === 'published' && category === 'theme' && (
        <>
          {allThemes.length === 0 ? (
            <div style={styles.empty} data-unified-market-empty="published-theme">
              <Palette size={26} color={arkmeTheme.tertiary} aria-hidden />
              <div style={styles.emptyTitle}>{tr('暂无已上架主题')}</div>
              <div style={styles.emptyDesc}>{tr('让 Arko 帮你设计一套专属主题，或者在外观编辑器中微调后一键上架。')}</div>
              <button type="button" style={styles.createBtn} onClick={() => triggerCreate('theme')}>
                <span>{tr('让 Arko 创作主题')}</span>
              </button>
            </div>
          ) : (
            <div style={styles.themeGrid} data-unified-market-feed="published-theme">
              {allThemes.map(item => {
                const parsed = validateAppearanceTheme(item.theme).theme
                const parsedLayout = item.cardLayout ? validateMessageCardLayout(item.cardLayout) : undefined
                const isOwner = effectiveUserId !== undefined && item.author?.userId === effectiveUserId
                const isHl = highlightTarget?.category === 'theme'
                  && (item.recordUid === highlightTarget.id || item.shareSid === highlightTarget.id)
                return <PublishedThemeCard
                  key={item.recordUid || item.shareSid}
                  item={item}
                  previewMode={previewMode}
                  showCategoryBadge={false}
                  highlighted={isHl}
                  applied={arkmeAppearanceThemeStore.isThemeApplied(parsed)}
                  isOwner={isOwner}
                  unlisting={busyThemeId === item.recordUid}
                  onApply={applyPublishedTheme}
                  onCustomize={() => customizeTheme(parsed, parsedLayout)}
                  onUnlist={target => { void unlistPublishedTheme(target) }}
                />
              })}
            </div>
          )}
          {allThemesCursor.hasMore && (
            <div style={styles.loadMoreWrap}>
              <button type="button" disabled={publishedAllLoadingMore} style={styles.loadMoreBtn} onClick={() => { void loadMorePublishedAll() }}>
                {publishedAllLoadingMore ? tr('加载中…') : tr('加载更多主题')}
              </button>
            </div>
          )}
        </>
      )}

      {!isCurrentViewLoading && section === 'published' && category === 'sticker' && (
        <>
          <button
            type="button"
            data-unified-market-manage-subscribed-stickers="true"
            style={styles.subscribedStrip}
            onClick={() => setStickerSubModalOpen(true)}
          >
            <span style={{ display: 'inline-flex', alignItems: 'center', gap: 8, fontSize: 13, fontWeight: 600 }}>
              <Smiley size={16} color="#D97706" aria-hidden />
              <span>{tr('已添加的表情包（{v0}）', { v0: String(subscribedStickerCount) })}</span>
            </span>
            <span style={{ display: 'inline-flex', alignItems: 'center', gap: 4, fontSize: 12, color: arkmeTheme.secondary }}>
              <span>{tr('排序与管理')}</span>
              <CaretRight size={13} aria-hidden />
            </span>
          </button>

          {allStickers.length === 0 ? (
            <div style={styles.empty} data-unified-market-empty="published-sticker">
              <Smiley size={26} color={arkmeTheme.tertiary} aria-hidden />
              <div style={styles.emptyTitle}>{tr('暂无已上架表情包')}</div>
              <div style={styles.emptyDesc}>{tr('打开表情包工坊，让 Arko 帮你生成一套专属静态或动态聊天贴纸。')}</div>
              <button type="button" style={styles.createBtn} onClick={() => triggerCreate('sticker')}>
                <span>{tr('去创作表情包')}</span>
              </button>
            </div>
          ) : (
            <div style={styles.stickerGrid} data-unified-market-feed="published-sticker">
              {allStickers.map(pack => {
                const isSub = pack.is_subscribed === true || subscribedStickerIds.has(pack.pack_id)
                const isHl = highlightTarget?.category === 'sticker' && pack.pack_id === highlightTarget.id
                return <PublishedStickerCard
                  key={pack.pack_id}
                  pack={{ ...pack, is_subscribed: isSub }}
                  showCategoryBadge={false}
                  highlighted={isHl}
                  busy={busyStickerIds.has(pack.pack_id)}
                  onOpenDetail={target => setStickerDetailTarget({ packId: target.pack_id, ...(target.version ? { packVersion: target.version } : {}) })}
                  onToggleSubscribe={target => { void toggleStickerSubscribe(target) }}
                />
              })}
            </div>
          )}
          {allStickersCursor.hasMore && (
            <div style={styles.loadMoreWrap}>
              <button type="button" disabled={publishedAllLoadingMore} style={styles.loadMoreBtn} onClick={() => { void loadMorePublishedAll() }}>
                {publishedAllLoadingMore ? tr('加载中…') : tr('加载更多表情包')}
              </button>
            </div>
          )}
        </>
      )}

      {!isCurrentViewLoading && section === 'published' && category === 'miniapp' && (
        <>
          {visiblePublishedMiniAppsTabItems.length === 0 && miniAppsLoaded ? (
            <div style={styles.empty} data-unified-market-empty="published-miniapp">
              <SquaresFour size={26} color={arkmeTheme.tertiary} aria-hidden />
              <div style={styles.emptyTitle}>{miniAppQuery.trim() ? tr('没有找到匹配的小程序') : tr('暂无已上架小程序')}</div>
              <div style={styles.emptyDesc}>{miniAppQuery.trim() ? tr('换个关键词试试，或让 Arko 现做一个。') : tr('让 Arko 帮你生成一个小工具或小游戏，上架后直接点击即可打开体验。')}</div>
              <button type="button" style={styles.createBtn} onClick={() => triggerCreate('miniapp')}>
                <span>{tr('让 Arko 创作小程序')}</span>
              </button>
            </div>
          ) : (
            <div style={styles.listStack} data-unified-market-feed="published-miniapp">
              {visiblePublishedMiniAppsTabItems.map(item => {
                const isHl = highlightTarget?.category === 'miniapp' && item.extension_id === highlightTarget.id
                return <PublishedMiniAppCard
                  key={item.extension_id}
                  item={item}
                  showCategoryBadge={false}
                  highlighted={isHl}
                  opening={miniAppOpeningId === item.extension_id}
                  onDirectOpen={target => { void openMiniAppExperience(target.extension_id, target.share?.url) }}
                  onOpenDetail={target => { setDetailTarget({ extensionId: target.extension_id }) }}
                  onCopyShare={target => { void copyMiniAppShare(target) }}
                  onShowPeople={target => {
                    setPeopleTarget({
                      extensionId: target.extension_id,
                      name: target.name,
                      initialCount: resolveMiniAppInstallerCount(target) ?? 0,
                    })
                  }}
                />
              })}
            </div>
          )}
          {miniAppsCursor.hasMore && miniAppsCursor.cursor && (
            <div style={styles.loadMoreWrap}>
              <button
                type="button"
                style={styles.loadMoreBtn}
                onClick={() => {
                  const cursor = miniAppsCursor.cursor
                  if (cursor) void loadPublishedMiniApps(miniAppQuery, miniAppSort, miniAppKind, { cursor, append: true })
                }}
              >{tr('加载更多小程序')}</button>
            </div>
          )}
        </>
      )}

      {!isCurrentViewLoading && section === 'published' && category === 'music' && (
        <>
          {musicItems.length === 0 && musicLoaded ? (
            <div style={styles.empty} data-unified-market-empty="published-music">
              <MusicNote size={26} color={arkmeTheme.tertiary} aria-hidden />
              <div style={styles.emptyTitle}>{tr('暂无已上架音乐')}</div>
              <div style={styles.emptyDesc}>{tr('让 Arko 帮你创作一首原创 AI 音乐，上架后即可在市集播放分享。')}</div>
              <button type="button" style={styles.createBtn} onClick={() => triggerCreate('music')}>
                <span>{tr('让 Arko 创作音乐')}</span>
              </button>
            </div>
          ) : (
            <div style={styles.musicStack} data-unified-market-feed="published-music">
              {musicItems.map(work => {
                const isHl = highlightTarget?.category === 'music' && work.work_id === highlightTarget.id
                return <PublishedMusicCard
                  key={work.work_id}
                  work={work}
                  showCategoryBadge={false}
                  highlighted={isHl}
                  isCurrent={activeMusicWork?.work_id === work.work_id}
                  isPlaying={musicPlaying && activeMusicWork?.work_id === work.work_id}
                  onPlayToggle={target => togglePlayMusic(target, musicItems)}
                />
              })}
            </div>
          )}
          {musicCursor.hasMore && musicCursor.cursor && (
            <div style={styles.loadMoreWrap}>
              <button
                type="button"
                style={styles.loadMoreBtn}
                onClick={() => {
                  const cursor = musicCursor.cursor
                  if (cursor) void loadPublishedMusic(musicSort, { cursor, append: true })
                }}
              >{tr('加载更多音乐')}</button>
            </div>
          )}
        </>
      )}

      {/* ===================== MY WORKS SECTION ===================== */}
      {!isCurrentViewLoading && section === 'mine' && category === 'all' && (
        mergedMyWorksAll.entries.length === 0 ? (
          <div style={styles.empty} data-unified-market-empty="mine-all">
            <Sparkle size={26} color={arkmeTheme.tertiary} aria-hidden />
            <div style={styles.emptyTitle}>{tr('还没有创作作品')}</div>
            <div style={styles.emptyDesc}>{tr('你用 Arko 生成的主题、表情包、小程序与音乐都会统一汇集在这里，随时管理或一键上架。')}</div>
            <button type="button" style={styles.createBtn} onClick={() => setCreateMenuOpen(true)}>
              <Sparkle size={14} weight="fill" aria-hidden />
              <span>{tr('开始创作')}</span>
            </button>
          </div>
        ) : (
          <>
          <div style={styles.mixedGrid} data-unified-market-feed="mine-all">
            {mergedMyWorksAll.entries.map(entry => {
              if (entry.kind === 'theme') {
                return <MyThemeCard
                  key={entry.key}
                  item={entry.item}
                  previewMode={previewMode}
                  showCategoryBadge
                  applied={arkmeAppearanceThemeStore.isThemeApplied(entry.item.theme)}
                  busy={entry.item.publishedItem?.recordUid !== undefined && busyThemeId === entry.item.publishedItem.recordUid}
                  onApply={item => {
                    arkmeAppearanceThemeStore.applyTheme(item.theme, item.cardLayout ? { cardLayout: item.cardLayout } : undefined)
                    setNotice(tr('已应用主题「{v0}」', { v0: item.theme.name }))
                  }}
                  onCustomize={item => customizeTheme(item.theme, item.cardLayout)}
                  onPublish={item => setThemeShareTarget({ theme: item.theme, ...(item.cardLayout ? { cardLayout: item.cardLayout } : {}) })}
                  onUnlist={item => { if (item.publishedItem) void unlistPublishedTheme(item.publishedItem) }}
                  onDeleteLocal={deleteLocalTheme}
                />
              }
              if (entry.kind === 'sticker') {
                return <MyStickerCard
                  key={entry.key}
                  pack={entry.item}
                  showCategoryBadge
                  onOpenDetail={pack => setStickerDetailTarget({ packId: pack.pack_id, ...(pack.version ? { packVersion: pack.version } : {}) })}
                />
              }
              if (entry.kind === 'miniapp') {
                const pending = pendingUpgradesForMyMiniApp(entry.item)
                const extId = entry.item.published?.extensionId
                return <MyMiniAppCard
                  key={entry.key}
                  item={entry.item}
                  showCategoryBadge
                  pendingUpgrades={pending}
                  opening={extId !== undefined && miniAppOpeningId === extId}
                  unpublishing={extId !== undefined && busyMiniAppId === extId}
                  onOpen={item => {
                    if (item.published?.extensionId) void openMiniAppExperience(item.published.extensionId, item.published.share?.url)
                  }}
                  onPublish={item => { openPublishMiniAppDialog(item) }}
                  onUnpublish={item => { void unpublishMyMiniApp(item) }}
                  onOpenDetail={item => {
                    if (item.published?.extensionId) setDetailTarget({ extensionId: item.published.extensionId, isOwned: true })
                  }}
                  onUpgrade={item => launchArkoUpgrade(item, pending)}
                  onShowPeople={item => {
                    if (item.published?.extensionId) {
                      setPeopleTarget({
                        extensionId: item.published.extensionId,
                        name: item.name,
                        initialCount: resolveMiniAppInstallerCount({ active_installer_count: item.published.activeInstallerCount }) ?? 0,
                      })
                    }
                  }}
                />
              }
              return <MyMusicCard
                key={entry.key}
                work={entry.item}
                showCategoryBadge
                isCurrent={activeMusicWork?.work_id === entry.item.work_id}
                isPlaying={musicPlaying && activeMusicWork?.work_id === entry.item.work_id}
                busy={busyMusicId === entry.item.work_id}
                onPlayToggle={work => togglePlayMusic(work, myMusic)}
                onPublish={work => { void handlePublishMusic(work) }}
                onUnpublish={work => { void handleUnpublishMusic(work) }}
              />
            })}
          </div>
          {mergedMyWorksAll.hasMore && (
            <div style={styles.loadMoreWrap}>
              <button
                type="button"
                disabled={mineLoadingMore}
                style={styles.loadMoreBtn}
                onClick={() => { void loadMoreMine('all') }}
              >{mineLoadingMore ? tr('加载中…') : tr('加载更多')}</button>
            </div>
          )}
          </>
        )
      )}

      {!isCurrentViewLoading && section === 'mine' && category === 'theme' && (
        mergedMyThemes.length === 0 ? (
          <div style={styles.empty} data-unified-market-empty="mine-theme">
            <Palette size={26} color={arkmeTheme.tertiary} aria-hidden />
            <div style={styles.emptyTitle}>{tr('还没有我的主题')}</div>
            <div style={styles.emptyDesc}>{tr('让 Arko 设计主题，或在外观设置中微调当前主题，都会自动归档到这里。')}</div>
            <button type="button" style={styles.createBtn} onClick={() => triggerCreate('theme')}>
              <span>{tr('让 Arko 创作主题')}</span>
            </button>
          </div>
        ) : (
          <div style={styles.themeGrid} data-unified-market-feed="mine-theme">
            {mergedMyThemes.map(item => (
              <MyThemeCard
                key={item.id}
                item={item}
                previewMode={previewMode}
                showCategoryBadge={false}
                applied={arkmeAppearanceThemeStore.isThemeApplied(item.theme)}
                busy={item.publishedItem?.recordUid !== undefined && busyThemeId === item.publishedItem.recordUid}
                onApply={target => {
                  arkmeAppearanceThemeStore.applyTheme(target.theme, target.cardLayout ? { cardLayout: target.cardLayout } : undefined)
                  setNotice(tr('已应用主题「{v0}」', { v0: target.theme.name }))
                }}
                onCustomize={target => customizeTheme(target.theme, target.cardLayout)}
                onPublish={target => setThemeShareTarget({ theme: target.theme, ...(target.cardLayout ? { cardLayout: target.cardLayout } : {}) })}
                onUnlist={target => { if (target.publishedItem) void unlistPublishedTheme(target.publishedItem) }}
                onDeleteLocal={deleteLocalTheme}
              />
            ))}
          </div>
        )
      )}

      {!isCurrentViewLoading && section === 'mine' && category === 'sticker' && (
        myStickers.length === 0 ? (
          <div style={styles.empty} data-unified-market-empty="mine-sticker">
            <Smiley size={26} color={arkmeTheme.tertiary} aria-hidden />
            <div style={styles.emptyTitle}>{tr('还没有我的表情包')}</div>
            <div style={styles.emptyDesc}>{tr('打开表情包工坊，让 Arko 生成专属贴纸套包并一键上架市集。')}</div>
            <button type="button" style={styles.createBtn} onClick={() => triggerCreate('sticker')}>
              <span>{tr('去创作表情包')}</span>
            </button>
          </div>
        ) : (
          <>
          <div style={styles.stickerGrid} data-unified-market-feed="mine-sticker">
            {myStickers.map(pack => (
              <MyStickerCard
                key={pack.pack_id}
                pack={pack}
                showCategoryBadge={false}
                onOpenDetail={target => setStickerDetailTarget({ packId: target.pack_id, ...(target.version ? { packVersion: target.version } : {}) })}
              />
            ))}
          </div>
          {myStickersCursor.hasMore && (
            <div style={styles.loadMoreWrap}>
              <button
                type="button"
                disabled={mineLoadingMore}
                style={styles.loadMoreBtn}
                onClick={() => { void loadMoreMine('sticker') }}
              >{mineLoadingMore ? tr('加载中…') : tr('加载更多表情包')}</button>
            </div>
          )}
        </>
        )
      )}

      {!isCurrentViewLoading && section === 'mine' && category === 'miniapp' && (
        <>
          {!dshRuntimeReady && desktopEngine.runtimeMode !== 'web' && (
            <div
              data-unified-market-mine-dsh-hint="true"
              style={{ ...styles.banner, ...styles.statusBanner }}
            >
              <span style={{ fontSize: 12.5, color: arkmeTheme.secondary, flex: 1, minWidth: 0 }}>
                {desktopEngine.status === 'downloading'
                  ? tr('正在下载本机 Harness 引擎（{v0}%），完成后将自动同步本地未发布草稿。', {
                    v0: String(Math.max(0, Math.min(100, Math.round(desktopEngine.installPercent ?? 0)))),
                  })
                  : desktopEngine.status === 'installing' || desktopEngine.status === 'starting'
                    ? tr('本机 Harness 引擎准备中，完成后将自动同步本地未发布草稿。')
                    : tr('当前展示云端小程序；如需扫描本地未发布草稿或使用本机 Agent 改写升级，可按需启动 Harness 引擎。')}
              </span>
              {(desktopEngine.status === 'not-installed' || desktopEngine.status === 'idle' || desktopEngine.status === 'failed') && (
                <button
                  type="button"
                  data-unified-market-mine-dsh-action="true"
                  style={styles.subtleBtn}
                  onClick={() => {
                    if (desktopEngine.status === 'not-installed'
                      || (desktopEngine.status === 'failed' && desktopEngine.failureStage === 'install')) {
                      void desktopEngine.installAndStart()
                    } else {
                      void desktopEngine.start()
                    }
                  }}
                >
                  {desktopEngine.status === 'not-installed'
                    ? tr('下载并启动引擎')
                    : desktopEngine.status === 'failed'
                      ? tr('重试启动引擎')
                      : tr('立即启动引擎')}
                </button>
              )}
            </div>
          )}

          {externalAgentMiniAppGuideEnabled && (
            <div
              data-unified-market-external-agent-banner="true"
              style={{ ...styles.banner, ...styles.statusBanner }}
            >
              <div style={{ minWidth: 0, flex: 1 }}>
                <div style={{ fontSize: 13, fontWeight: 650, color: arkmeTheme.text }}>
                  {tr('支持用外部 AI Agent 快捷开发即我小程序')}
                </div>
                <div style={{ fontSize: 12, color: arkmeTheme.secondary, marginTop: 2 }}>
                  {tr('复制开发提示词或一键安装 Agent Skill（Claude Code / Cursor / Codex / Antigravity），本地校验并私有发布后在此上架')}
                </div>
              </div>
              <button
                type="button"
                data-unified-market-open-external-guide="true"
                style={styles.subtleBtn}
                onClick={() => setExternalAgentModal({ isGame: miniAppKind === 'game' && miniAppGameEntryEnabled })}
              >{tr('外部 Agent 指南')}</button>
            </div>
          )}

          {pendingUpgradeCount > 0 && (
            <div
              data-miniapp-upgrade-summary="true"
              style={{ ...styles.banner, ...styles.statusBanner }}
            >
              <div style={{ minWidth: 0, flex: 1 }}>
                <div style={{ fontSize: 13, fontWeight: 650, color: arkmeTheme.text }}>
                  {tr('平台新增能力：{v0} 个小程序可一键升级兼容', { v0: String(pendingUpgradeCount) })}
                </div>
                {pendingUpgradeSummaryHint !== '' && (
                  <div style={{ fontSize: 12, color: arkmeTheme.secondary, marginTop: 2 }}>
                    {pendingUpgradeSummaryHint}
                  </div>
                )}
              </div>
              <button
                type="button"
                data-miniapp-upgrade-filter-toggle="true"
                aria-pressed={upgradeOnly}
                style={styles.subtleBtn}
                onClick={() => {
                  setUpgradeOnly(curr => {
                    const next = !curr
                    if (!next) setUpgradeCapabilityFilter(undefined)
                    return next
                  })
                }}
              >{upgradeOnly ? tr('查看全部') : tr('仅看可升级')}</button>
            </div>
          )}

          {visibleMyMiniApps.length === 0 ? (
            <div style={styles.empty} data-unified-market-empty="mine-miniapp">
              <SquaresFour size={26} color={arkmeTheme.tertiary} aria-hidden />
              <div style={styles.emptyTitle}>
                {upgradeOnly && myMiniApps.length > 0 ? tr('当前没有需要升级兼容的小程序') : tr('还没有我的小程序')}
              </div>
              <div style={styles.emptyDesc}>
                {upgradeOnly && myMiniApps.length > 0
                  ? tr('你的小程序均已适配当前平台推荐能力。')
                  : tr('用 Arko 创作实用小工具或小游戏，随时在桌面体验或一键上架市集。')}
              </div>
              {upgradeOnly && myMiniApps.length > 0 ? (
                <button
                  type="button"
                  style={styles.subtleBtn}
                  onClick={() => { setUpgradeOnly(false); setUpgradeCapabilityFilter(undefined) }}
                >{tr('查看全部')}</button>
              ) : (
                <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', justifyContent: 'center' }}>
                  <button type="button" style={styles.createBtn} onClick={() => triggerCreate('miniapp')}>
                    <span>{tr('让 Arko 创作小程序')}</span>
                  </button>
                  {externalAgentMiniAppGuideEnabled && (
                    <button
                      type="button"
                      data-unified-market-empty-external-guide="true"
                      style={styles.subtleBtn}
                      onClick={() => setExternalAgentModal({ isGame: false })}
                    >
                      <span>{tr('用外部 Agent 开发')}</span>
                    </button>
                  )}
                </div>
              )}
            </div>
          ) : (
            <div style={styles.listStack} data-unified-market-feed="mine-miniapp">
              {visibleMyMiniApps.map(item => {
                const pending = pendingUpgradesForMyMiniApp(item)
                const extId = item.published?.extensionId
                return <MyMiniAppCard
                  key={item.ownedRef}
                  item={item}
                  showCategoryBadge={false}
                  pendingUpgrades={pending}
                  opening={extId !== undefined && miniAppOpeningId === extId}
                  unpublishing={extId !== undefined && busyMiniAppId === extId}
                  onOpen={target => {
                    if (target.published?.extensionId) void openMiniAppExperience(target.published.extensionId, target.published.share?.url)
                  }}
                  onPublish={target => { openPublishMiniAppDialog(target) }}
                  onUnpublish={target => { void unpublishMyMiniApp(target) }}
                  onOpenDetail={target => {
                    if (target.published?.extensionId) setDetailTarget({ extensionId: target.published.extensionId, isOwned: true })
                  }}
                  onUpgrade={target => launchArkoUpgrade(target, pending)}
                  onShowPeople={target => {
                    if (target.published?.extensionId) {
                      setPeopleTarget({
                        extensionId: target.published.extensionId,
                        name: target.name,
                        initialCount: resolveMiniAppInstallerCount({ active_installer_count: target.published.activeInstallerCount }) ?? 0,
                      })
                    }
                  }}
                />
              })}
            </div>
          )}
        </>
      )}

      {!isCurrentViewLoading && section === 'mine' && category === 'music' && (
        myMusic.length === 0 ? (
          <div style={styles.empty} data-unified-market-empty="mine-music">
            <MusicNote size={26} color={arkmeTheme.tertiary} aria-hidden />
            <div style={styles.emptyTitle}>{tr('还没有我的音乐')}</div>
            <div style={styles.emptyDesc}>{tr('让 Arko 为你谱写原创旋律或歌曲，生成后在这里试听并一键上架市集。')}</div>
            <button type="button" style={styles.createBtn} onClick={() => triggerCreate('music')}>
              <span>{tr('让 Arko 创作音乐')}</span>
            </button>
          </div>
        ) : (
          <>
          <div style={styles.musicStack} data-unified-market-feed="mine-music">
            {myMusic.map(work => (
              <MyMusicCard
                key={work.work_id}
                work={work}
                showCategoryBadge={false}
                isCurrent={activeMusicWork?.work_id === work.work_id}
                isPlaying={musicPlaying && activeMusicWork?.work_id === work.work_id}
                busy={busyMusicId === work.work_id}
                onPlayToggle={target => togglePlayMusic(target, myMusic)}
                onPublish={target => { void handlePublishMusic(target) }}
                onUnpublish={target => { void handleUnpublishMusic(target) }}
              />
            ))}
          </div>
          {myMusicCursor.hasMore && (
            <div style={styles.loadMoreWrap}>
              <button
                type="button"
                disabled={mineLoadingMore}
                style={styles.loadMoreBtn}
                onClick={() => { void loadMoreMine('music') }}
              >{mineLoadingMore ? tr('加载中…') : tr('加载更多音乐')}</button>
            </div>
          )}
        </>
        )
      )}
    </main>

    {/* Floating Bottom Music Player Bar */}
    {activeMusicWork !== undefined && (
      <ArkmeUnifiedMarketMusicBar
        work={activeMusicWork}
        queue={musicQueue}
        playing={musicPlaying}
        onPlayingChange={setMusicPlaying}
        onSelectWork={next => {
          setActiveMusicWork(next)
          setMusicPlaying(true)
        }}
        onClose={() => {
          setMusicPlaying(false)
          setActiveMusicWork(undefined)
        }}
      />
    )}

    {/* Modals */}
    {miniAppPlayer !== undefined && (
      <ArkmeMiniAppPlayerModal
        session={miniAppPlayer.session}
        {...(miniAppPlayer.shareUrl ? { shareUrl: miniAppPlayer.shareUrl } : {})}
        onClose={() => setMiniAppPlayer(undefined)}
      />
    )}

    {peopleTarget !== undefined && (
      <ArkmeMiniAppPeopleModal
        target={peopleTarget}
        onClose={() => setPeopleTarget(undefined)}
      />
    )}

    {detailTarget !== undefined && (
      <ArkmeExtensionDetailModal
        extensionId={detailTarget.extensionId}
        isOwned={detailTarget.isOwned === true}
        {...(detailTarget.isOwned ? (
          dshRuntimeReady
            ? { allowDeleteOwnedDetail: true }
            : { deleteOwnedBlockedReason: tr('请先启动桌面插件引擎后再完全删除') }
        ) : {})}
        closeOnDetailClose
        {...(currentSessionId === undefined ? {} : { currentSessionId })}
        {...(currentUserId === undefined ? {} : { currentUserId })}
        {...(currentUserAvatarRef === undefined ? {} : { currentUserAvatarRef })}
        {...(onPrivateChatOpened === undefined ? {} : { onPrivateChatOpened })}
        onExtensionDeleted={(extensionId, deleteResult) => {
          pubAllSeqRef.current += 1
          pubAllAbortRef.current?.abort()
          miniAppsSeqRef.current += 1
          miniAppsAbortRef.current?.abort()
          mineSeqRef.current += 1
          mineAbortRef.current?.abort()
          setPublishedAllLoading(false)
          setPublishedAllLoadingMore(false)
          setMiniAppsLoading(false)
          setMyMiniApps(curr => curr.filter(item => item.published?.extensionId !== extensionId))
          setMiniAppsItems(curr => curr.filter(item => item.extension_id !== extensionId))
          setAllMiniApps(curr => curr.filter(item => item.extension_id !== extensionId))
          setPublishedGamesStrip(curr => curr.filter(item => item.extension_id !== extensionId))
          if (deleteResult.restartRequired) {
            setNotice(tr('已删除小程序；请手动重启 DSH，使当前进程卸载残留的 Client/原生能力。'))
          }
          void loadMine({ silent: true })
        }}
        onClose={() => setDetailTarget(undefined)}
      />
    )}

    {stickerDetailTarget !== undefined && (
      <ArkmeStickerDetailModal
        packId={stickerDetailTarget.packId}
        {...(stickerDetailTarget.packVersion ? { packVersion: stickerDetailTarget.packVersion } : {})}
        onClose={() => setStickerDetailTarget(undefined)}
        onLaunchWorkshop={context => {
          setStickerDetailTarget(undefined)
          arkmeStickerPackStore.openWorkshop(context)
        }}
        onSubscriptionChanged={() => { void refreshSubscribedStickers() }}
        onPublishedToMarket={target => {
          setStickerDetailTarget(undefined)
          jumpToJustPublished({ category: 'sticker', id: target.packId, title: target.title })
        }}
      />
    )}

    {stickerSubModalOpen && (
      <ArkmeSubscribedStickersModal
        {...(effectiveUserId === undefined ? {} : { currentUserId: effectiveUserId })}
        onClose={() => setStickerSubModalOpen(false)}
        onGoToDiscover={() => {
          setStickerSubModalOpen(false)
          setSection('published')
          setCategory('sticker')
        }}
        onLaunchWorkshop={context => {
          setStickerSubModalOpen(false)
          arkmeStickerPackStore.openWorkshop(context)
        }}
        onSubscriptionChanged={() => { void refreshSubscribedStickers() }}
      />
    )}

    {themeShareTarget !== undefined && (
      <ArkmeThemeShareDialog
        theme={themeShareTarget.theme}
        {...(themeShareTarget.cardLayout ? { cardLayout: themeShareTarget.cardLayout } : {})}
        onClose={() => setThemeShareTarget(undefined)}
        onPublishedToMarket={target => {
          setThemeShareTarget(undefined)
          jumpToJustPublished({
            category: 'theme',
            id: target.recordUid || target.shareSid,
            title: target.name,
          })
        }}
      />
    )}

    {publishMiniAppItem !== undefined && (
      <ArkmeExtensionPublishDialog
        item={publishMiniAppItem}
        busy={publishMiniAppBusy}
        error={publishMiniAppError}
        teams={myTeamsForPublish}
        {...(publishMiniAppMeta.initialTeamRef !== undefined ? { initialTeamRef: publishMiniAppMeta.initialTeamRef } : {})}
        {...(publishMiniAppMeta.initialAgeRating !== undefined ? { initialAgeRating: publishMiniAppMeta.initialAgeRating } : {})}
        {...(myTeamsLoadError !== '' ? { teamsLoadError: myTeamsLoadError, onRetryTeams: () => setMyTeamsRetryTick(t => t + 1) } : {})}
        onCancel={() => {
          if (!publishMiniAppBusy) {
            publishMutationRef.current = undefined
            setPublishMiniAppMeta({})
            setPublishMiniAppItem(undefined)
          }
        }}
        onSubmit={value => { void submitPublishMiniApp(publishMiniAppItem, value) }}
      />
    )}

    {externalAgentModal !== undefined && (
      <ArkmeExternalAgentMiniAppModal
        scenario={{ kind: 'market', isGame: externalAgentModal.isGame }}
        initialMode="external"
        onClose={() => setExternalAgentModal(undefined)}
      />
    )}
  </section>
}
