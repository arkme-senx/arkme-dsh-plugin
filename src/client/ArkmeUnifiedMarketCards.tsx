// PARITY_SPEC: docs/feature-parity/unified-market-desktop.md (跨端对齐必读：桌面端统一市集、4类作品回流与老DSH插件强隔离)
import { useEffect, useRef, useState, type CSSProperties, type MouseEvent } from 'react'
import { CaretRight } from '@phosphor-icons/react/dist/icons/CaretRight'
import { DotsThree } from '@phosphor-icons/react/dist/icons/DotsThree'
import { GameController } from '@phosphor-icons/react/dist/icons/GameController'
import { MusicNote } from '@phosphor-icons/react/dist/icons/MusicNote'
import { Palette } from '@phosphor-icons/react/dist/icons/Palette'
import { Pause } from '@phosphor-icons/react/dist/icons/Pause'
import { Play } from '@phosphor-icons/react/dist/icons/Play'
import { Smiley } from '@phosphor-icons/react/dist/icons/Smiley'
import { SquaresFour } from '@phosphor-icons/react/dist/icons/SquaresFour'
import { Trash } from '@phosphor-icons/react/dist/icons/Trash'
import { validateAppearanceTheme, validateMessageCardLayout, type AppearanceTheme, type MessageCardLayout } from '../appearance-theme.js'
import type { ArkmeMyExtensionItem } from '../extensions/owned-types.js'
import type { ArkmeExtensionCatalogItem, ArkmeMiniAppTopInstallerPreview, MiniAppPlatformCapability } from '../extensions/types.js'
import { formatMusicDuration, resolveMusicWorkDisplayAuthor, type MusicWorkSummaryView } from '../music-work-contract.js'
import type { StickerPackSummary } from '../sticker-pack-contract.js'
import type { ArkmeAppearanceThemeMarketItem } from '../types.js'
import { ArkmeUserAvatar } from './ArkmeAvatar.js'
import { ArkmeExtensionAvatar } from './ArkmeExtensionAvatar.js'
import { ArkmeStickerMedia } from './ArkmeStickerMedia.js'
import { ArkmeTeamAvatar } from './ArkmeTeamAvatar.js'
import { DesktopThemeMiniPreview } from './ArkmeThemePreviewCard.js'
import { musicCoverGradient } from './ArkmeUnifiedMarketMusicBar.js'
import { WorldTeamBadge } from './WorldTeamBadge.js'
import { arkmeTheme } from './arkme-theme.js'
import { tr, useArkmeLocale } from './locale.js'
import { resolveMyExtensionPublishHealth } from './my-extension-model.js'
import {
  effectiveMiniAppPublishedAtMs,
  effectiveMusicPublishedAtMs,
  effectiveMusicUpdatedAtMs,
  effectiveMyExtensionUpdatedAtMs,
  effectiveStickerPublishedAtMs,
  formatMiniAppRoomBadge,
  formatRelativeMarketTime,
  isMiniAppGameCatalog,
  isMyExtensionGame,
  type MyThemeWorkItem,
  type UnifiedMarketConcreteCategory,
} from './unified-market-model.js'

const CATEGORY_META: Record<UnifiedMarketConcreteCategory, { label: string; color: string; bg: string }> = {
  theme: { label: '主题', color: '#4E63D9', bg: 'rgba(78, 99, 217, 0.12)' },
  sticker: { label: '表情包', color: '#D97706', bg: 'rgba(217, 119, 6, 0.12)' },
  miniapp: { label: '小程序', color: '#16A34A', bg: 'rgba(22, 163, 74, 0.12)' },
  game: { label: '小游戏', color: '#7C3AED', bg: 'rgba(124, 58, 237, 0.14)' },
  music: { label: '音乐', color: '#DB2777', bg: 'rgba(219, 39, 119, 0.12)' },
}

export function UnifiedMarketCategoryBadge({ category }: { category: UnifiedMarketConcreteCategory }) {
  useArkmeLocale()
  const meta = CATEGORY_META[category]
  return <span
    data-unified-market-category-badge={category}
    style={{
      display: 'inline-flex',
      alignItems: 'center',
      gap: 3,
      padding: '2px 7px',
      borderRadius: 999,
      fontSize: 10.5,
      fontWeight: 600,
      lineHeight: '14px',
      whiteSpace: 'nowrap',
      flex: 'none',
      color: meta.color,
      background: meta.bg,
    }}
  >
    {category === 'theme' && <Palette size={10} weight="bold" aria-hidden />}
    {category === 'sticker' && <Smiley size={10} weight="bold" aria-hidden />}
    {category === 'miniapp' && <SquaresFour size={10} weight="bold" aria-hidden />}
    {category === 'game' && <GameController size={10} weight="bold" aria-hidden />}
    {category === 'music' && <MusicNote size={10} weight="bold" aria-hidden />}
    <span>{tr(meta.label)}</span>
  </span>
}

export function JustPublishedBadge() {
  useArkmeLocale()
  return <span
    data-unified-market-just-published="true"
    style={{
      display: 'inline-flex',
      alignItems: 'center',
      padding: '2px 7px',
      borderRadius: 999,
      fontSize: 10.5,
      fontWeight: 700,
      lineHeight: '14px',
      whiteSpace: 'nowrap',
      flex: 'none',
      color: '#FFFFFF',
      background: '#16A34A',
    }}
  >{tr('刚刚上架')}</span>
}

export function UnifiedMarketAuthorInline({
  name,
  avatarRef,
  isTeam = false,
  fontSize = 11.5,
}: {
  name: string
  avatarRef?: string | undefined
  isTeam?: boolean
  fontSize?: number
}) {
  const trimmedName = name.trim()
  if (!trimmedName) return null
  const trimmedAvatar = avatarRef?.trim() ?? ''
  return <span
    data-unified-market-author-inline="true"
    style={{
      display: 'inline-flex',
      alignItems: 'center',
      gap: 5,
      minWidth: 0,
      maxWidth: '100%',
    }}
  >
    <span
      aria-hidden="true"
      data-unified-market-author-avatar="true"
      style={{
        width: 16,
        height: 16,
        borderRadius: '50%',
        overflow: 'hidden',
        flex: 'none',
        display: 'inline-flex',
        alignItems: 'center',
        justifyContent: 'center',
        boxShadow: `0 0 0 0.5px ${arkmeTheme.borderSoft}`,
      }}
    >
      {isTeam
        ? <ArkmeTeamAvatar
            name={trimmedName}
            size={16}
            avatar={trimmedAvatar ? { mode: 'custom', imageRef: trimmedAvatar, key: trimmedAvatar } : undefined}
          />
        : <ArkmeUserAvatar avatarRef={trimmedAvatar || undefined} size={16} label={trimmedName} lazy />}
    </span>
    <span
      style={{
        fontSize,
        fontWeight: 500,
        color: arkmeTheme.secondary,
        whiteSpace: 'nowrap',
        overflow: 'hidden',
        textOverflow: 'ellipsis',
      }}
    >{trimmedName}</span>
    {isTeam && <WorldTeamBadge />}
  </span>
}

const cardStyles: Record<string, CSSProperties> = {
  card: {
    position: 'relative',
    display: 'flex',
    flexDirection: 'column',
    gap: 10,
    padding: 14,
    borderRadius: 14,
    borderWidth: 1,
    borderStyle: 'solid',
    borderColor: arkmeTheme.borderSoft,
    background: arkmeTheme.layer2,
    boxSizing: 'border-box',
    transition: 'background 120ms ease, box-shadow 120ms ease, border-color 120ms ease',
  },
  highlighted: {
    borderColor: 'rgba(22, 163, 74, 0.72)',
    boxShadow: '0 0 0 1px rgba(22, 163, 74, 0.22)',
  },
  titleRow: {
    display: 'flex',
    alignItems: 'center',
    gap: 8,
    minWidth: 0,
  },
  title: {
    fontSize: 14.5,
    fontWeight: 700,
    color: arkmeTheme.text,
    whiteSpace: 'nowrap',
    overflow: 'hidden',
    textOverflow: 'ellipsis',
    flex: 1,
    minWidth: 0,
  },
  topRightBadges: {
    display: 'inline-flex',
    alignItems: 'center',
    gap: 5,
    flex: 'none',
  },
  desc: {
    fontSize: 12.5,
    lineHeight: '18px',
    color: arkmeTheme.secondary,
    display: '-webkit-box',
    WebkitLineClamp: 2,
    WebkitBoxOrient: 'vertical',
    overflow: 'hidden',
    margin: 0,
  },
  metaRow: {
    display: 'flex',
    alignItems: 'center',
    gap: 8,
    minWidth: 0,
    flexWrap: 'nowrap',
  },
  metaText: {
    fontSize: 11.5,
    color: arkmeTheme.tertiary,
    whiteSpace: 'nowrap',
    flex: 'none',
  },
  primaryBtn: {
    height: 28,
    padding: '0 12px',
    borderRadius: 999,
    border: 0,
    background: arkmeTheme.primaryAction,
    color: arkmeTheme.onPrimaryAction,
    fontSize: 12,
    fontWeight: 600,
    cursor: 'pointer',
    whiteSpace: 'nowrap',
    flex: 'none',
  },
  secondaryBtn: {
    height: 28,
    padding: '0 11px',
    borderRadius: 999,
    border: `1px solid ${arkmeTheme.borderSoft}`,
    background: arkmeTheme.subtle,
    color: arkmeTheme.text,
    fontSize: 12,
    fontWeight: 500,
    cursor: 'pointer',
    whiteSpace: 'nowrap',
    flex: 'none',
  },
  dangerBtn: {
    height: 28,
    padding: '0 10px',
    borderRadius: 999,
    border: 0,
    background: 'rgba(217, 58, 64, 0.10)',
    color: arkmeTheme.danger,
    fontSize: 12,
    fontWeight: 600,
    cursor: 'pointer',
    whiteSpace: 'nowrap',
    flex: 'none',
    display: 'inline-flex',
    alignItems: 'center',
    gap: 4,
  },
  statusPill: {
    display: 'inline-flex',
    alignItems: 'center',
    padding: '2px 8px',
    borderRadius: 999,
    fontSize: 11,
    fontWeight: 600,
    lineHeight: '15px',
    whiteSpace: 'nowrap',
    flex: 'none',
  },
  popoverMenu: {
    position: 'absolute',
    right: 10,
    top: 40,
    zIndex: 30,
    minWidth: 156,
    padding: 4,
    borderRadius: 10,
    border: `1px solid ${arkmeTheme.borderSoft}`,
    background: arkmeTheme.menu,
    boxShadow: '0 12px 32px rgba(15, 23, 42, .18)',
    display: 'flex',
    flexDirection: 'column',
    gap: 2,
  },
  popoverMenuItem: {
    width: '100%',
    textAlign: 'left',
    padding: '7px 10px',
    border: 0,
    borderRadius: 7,
    background: 'transparent',
    color: arkmeTheme.text,
    fontSize: 12.5,
    cursor: 'pointer',
  },
}

// MARK: - 1. Published MiniApp Card (Whole-card direct open + `>` + top-right badge + `···` secondary menu)

export function resolveMiniAppInstallerCount(
  item: { active_installer_count?: number | undefined; install_user_count?: number | undefined },
): number {
  const raw = typeof item.active_installer_count === 'number'
    ? item.active_installer_count
    : (typeof item.install_user_count === 'number' ? item.install_user_count : 0)
  return Number.isFinite(raw) && raw > 0 ? Math.trunc(raw) : 0
}

function UnifiedMarketMiniAppSocialProof({
  extensionId,
  count,
  users,
  onShowPeople,
}: {
  extensionId: string
  count: number
  users?: readonly ArkmeMiniAppTopInstallerPreview[] | undefined
  onShowPeople?: (() => void) | undefined
}) {
  if (count <= 0) return null
  const preview = (users ?? []).slice(0, 3)
  const content = (
    <>
      {preview.length > 0 && (
        <span style={{ display: 'inline-flex', alignItems: 'center', marginRight: 4 }} aria-hidden>
          {preview.map((u, idx) => (
            <span
              key={u.user_id}
              style={{
                display: 'inline-flex',
                marginLeft: idx === 0 ? 0 : -5,
                borderRadius: '50%',
                boxShadow: `0 0 0 1.5px ${arkmeTheme.layer1}`,
              }}
            >
              <ArkmeUserAvatar
                avatarRef={u.head_img?.trim() || undefined}
                size={16}
                label={(u.nick_name ?? u.jotmo_id ?? '').trim() || tr('即我用户')}
                lazy
              />
            </span>
          ))}
        </span>
      )}
      <span>{tr('{v0} 人在用', { v0: String(count) })}</span>
      {onShowPeople && <CaretRight size={11} weight="bold" style={{ marginLeft: 1, opacity: 0.75 }} aria-hidden />}
    </>
  )
  if (!onShowPeople) {
    return (
      <span
        data-unified-market-miniapp-people={extensionId}
        style={{
          display: 'inline-flex',
          alignItems: 'center',
          fontSize: 11.5,
          color: arkmeTheme.tertiary,
        }}
      >
        {content}
      </span>
    )
  }
  return (
    <button
      type="button"
      data-unified-market-miniapp-people={extensionId}
      aria-label={tr('查看正在使用的人（{v0} 人在用）', { v0: String(count) })}
      onClick={e => {
        e.stopPropagation()
        onShowPeople()
      }}
      onKeyDown={e => {
        if (e.key === 'Enter' || e.key === ' ') {
          e.stopPropagation()
        }
      }}
      style={{
        display: 'inline-flex',
        alignItems: 'center',
        gap: 2,
        padding: '2px 7px',
        borderRadius: 999,
        border: `1px solid ${arkmeTheme.border}`,
        background: arkmeTheme.subtle,
        color: arkmeTheme.secondary,
        font: 'inherit',
        fontSize: 11,
        fontWeight: 500,
        cursor: 'pointer',
        lineHeight: 1.3,
      }}
    >
      {content}
    </button>
  )
}

export function PublishedMiniAppCard({
  item,
  showCategoryBadge,
  highlighted,
  opening,
  onDirectOpen,
  onOpenDetail,
  onCopyShare,
  onShowPeople,
}: {
  item: ArkmeExtensionCatalogItem
  showCategoryBadge: boolean
  highlighted: boolean
  opening: boolean
  onDirectOpen(item: ArkmeExtensionCatalogItem): void
  onOpenDetail(item: ArkmeExtensionCatalogItem): void
  onCopyShare?(item: ArkmeExtensionCatalogItem): void
  onShowPeople?(item: ArkmeExtensionCatalogItem): void
}) {
  useArkmeLocale()
  const [menuOpen, setMenuOpen] = useState(false)
  const menuRef = useRef<HTMLDivElement>(null)
  const moreBtnRef = useRef<HTMLButtonElement>(null)
  const isGame = isMiniAppGameCatalog(item)
  const roomBadge = formatMiniAppRoomBadge(item.room_summary, { isGame })
  const hasTopRightBadges = showCategoryBadge || highlighted || isGame
  const isTeam = item.publisher_type === 'team' && (item.publisher_team_id ?? 0) > 0
  const authorName = (item.owner_name ?? item.author_nick_name ?? '').trim()
  const authorAvatar = (item.owner_avatar_ref ?? item.author_head_img ?? '').trim()
  const installerCount = resolveMiniAppInstallerCount(item)
  const rel = formatRelativeMarketTime(effectiveMiniAppPublishedAtMs(item))

  useEffect(() => {
    if (!menuOpen) return
    const onDocDown = (e: globalThis.MouseEvent) => {
      const target = e.target as Node
      if (moreBtnRef.current?.contains(target)) return
      if (menuRef.current && !menuRef.current.contains(target)) setMenuOpen(false)
    }
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setMenuOpen(false)
    }
    document.addEventListener('mousedown', onDocDown)
    document.addEventListener('keydown', onKeyDown)
    return () => {
      document.removeEventListener('mousedown', onDocDown)
      document.removeEventListener('keydown', onKeyDown)
    }
  }, [menuOpen])

  const openMenu = (e: MouseEvent) => {
    e.preventDefault()
    e.stopPropagation()
    setMenuOpen(v => !v)
  }

  return <article
    data-unified-market-card="miniapp"
    data-extension-id={item.extension_id}
    style={{
      ...cardStyles.card,
      ...(highlighted ? cardStyles.highlighted : {}),
      padding: 0,
    }}
    onContextMenu={openMenu}
  >
    <div
      role="button"
      tabIndex={0}
      aria-disabled={opening}
      aria-label={tr('打开小程序：{v0}', { v0: item.name })}
      data-unified-market-miniapp-open={item.extension_id}
      onClick={() => { if (!opening) onDirectOpen(item) }}
      onKeyDown={e => {
        if ((e.key === 'Enter' || e.key === ' ') && !opening) {
          e.preventDefault()
          onDirectOpen(item)
        }
      }}
      style={{
        display: 'flex',
        alignItems: hasTopRightBadges ? 'flex-start' : 'center',
        gap: 12,
        padding: 14,
        cursor: opening ? 'wait' : 'pointer',
        borderRadius: 14,
      }}
    >
      <ArkmeExtensionAvatar extensionId={item.extension_id} iconRef={item.icon_ref} size={46} />
      <div style={{ flex: 1, minWidth: 0, display: 'flex', flexDirection: 'column', gap: 5 }}>
        <div style={cardStyles.titleRow}>
          <span style={cardStyles.title} title={item.name}>{item.name}</span>
          {hasTopRightBadges && <span style={cardStyles.topRightBadges}>
            {highlighted && <JustPublishedBadge />}
            {(showCategoryBadge || isGame) && <UnifiedMarketCategoryBadge category={isGame ? 'game' : 'miniapp'} />}
          </span>}
        </div>
        <div style={{ display: 'flex', alignItems: 'center', gap: 8, minWidth: 0 }}>
          <div style={{ flex: 1, minWidth: 0, display: 'flex', flexDirection: 'column', gap: 5 }}>
            {item.description.trim() !== '' && <p style={cardStyles.desc}>{item.description}</p>}
            <div style={cardStyles.metaRow}>
              {roomBadge !== '' && (
                <span
                  data-miniapp-play-mode-pill="true"
                  style={{
                    fontSize: 10.5,
                    fontWeight: 600,
                    padding: '1px 6px',
                    borderRadius: 999,
                    color: '#7C3AED',
                    background: 'rgba(124, 58, 237, 0.10)',
                  }}
                >
                  {tr(roomBadge)}
                </span>
              )}
              {authorName !== '' && <UnifiedMarketAuthorInline name={authorName} avatarRef={authorAvatar} isTeam={isTeam} />}
              {installerCount > 0 && (
                <UnifiedMarketMiniAppSocialProof
                  extensionId={item.extension_id}
                  count={installerCount}
                  users={item.top_installers}
                  onShowPeople={onShowPeople ? () => onShowPeople(item) : undefined}
                />
              )}
              {rel !== '' && <span style={cardStyles.metaText}>{rel}</span>}
            </div>
          </div>
          <div style={{ display: 'inline-flex', alignItems: 'center', gap: 4, flex: 'none' }}>
            <button
              ref={moreBtnRef}
              type="button"
              aria-label={tr('更多操作')}
              data-unified-market-miniapp-more={item.extension_id}
              onClick={openMenu}
              style={{
                width: 24,
                height: 24,
                borderRadius: 6,
                border: 0,
                background: 'transparent',
                color: arkmeTheme.tertiary,
                display: 'grid',
                placeItems: 'center',
                cursor: 'pointer',
                padding: 0,
              }}
            >
              <DotsThree size={16} weight="bold" />
            </button>
            {opening
              ? <span style={{ fontSize: 11, color: arkmeTheme.accent, whiteSpace: 'nowrap' }}>{tr('打开中…')}</span>
              : <span data-unified-market-miniapp-chevron="true" style={{ display: 'inline-flex', alignItems: 'center' }} aria-hidden>
                  <CaretRight size={15} weight="bold" style={{ color: arkmeTheme.tertiary }} />
                </span>}
          </div>
        </div>
      </div>
    </div>

    {menuOpen && <div ref={menuRef} role="menu" style={cardStyles.popoverMenu} onClick={e => e.stopPropagation()}>
      <button type="button" role="menuitem" style={cardStyles.popoverMenuItem} onClick={() => { setMenuOpen(false); onDirectOpen(item) }}>
        {tr('打开小程序')}
      </button>
      <button type="button" role="menuitem" style={cardStyles.popoverMenuItem} onClick={() => { setMenuOpen(false); onOpenDetail(item) }}>
        {tr('查看详情与改一改')}
      </button>
      {onCopyShare && item.share?.url && (
        <button type="button" role="menuitem" style={cardStyles.popoverMenuItem} onClick={() => { setMenuOpen(false); onCopyShare(item) }}>
          {tr('复制分享链接')}
        </button>
      )}
    </div>}
  </article>
}

// MARK: - 2. Published Theme Card

export function PublishedThemeCard({
  item,
  previewMode,
  showCategoryBadge,
  highlighted,
  applied,
  isOwner,
  unlisting,
  onApply,
  onCustomize,
  onUnlist,
}: {
  item: ArkmeAppearanceThemeMarketItem
  previewMode: 'light' | 'dark'
  showCategoryBadge: boolean
  highlighted: boolean
  applied: boolean
  isOwner: boolean
  unlisting: boolean
  onApply(theme: AppearanceTheme, layout?: MessageCardLayout): void
  onCustomize(theme: AppearanceTheme, layout?: MessageCardLayout): void
  onUnlist?(item: ArkmeAppearanceThemeMarketItem): void
}) {
  useArkmeLocale()
  const parsedTheme = validateAppearanceTheme(item.theme).theme
  const parsedLayout = item.cardLayout ? validateMessageCardLayout(item.cardLayout) : undefined
  const rel = formatRelativeMarketTime(item.publishedAtMillis)
  const hasTopRightBadges = showCategoryBadge || highlighted

  return <article
    data-unified-market-card="theme"
    data-theme-record-uid={item.recordUid}
    style={{ ...cardStyles.card, ...(highlighted ? cardStyles.highlighted : {}) }}
  >
    <div style={cardStyles.titleRow}>
      <span style={cardStyles.title} title={item.name}>{item.name}</span>
      {hasTopRightBadges
        ? <span style={cardStyles.topRightBadges}>
            {highlighted && <JustPublishedBadge />}
            {showCategoryBadge && <UnifiedMarketCategoryBadge category="theme" />}
          </span>
        : (rel !== '' && <span style={cardStyles.metaText}>{rel}</span>)}
    </div>

    <div style={{ cursor: 'pointer' }} onClick={() => onApply(parsedTheme, parsedLayout)}>
      <DesktopThemeMiniPreview
        theme={parsedTheme}
        {...(parsedLayout ? { cardLayout: parsedLayout } : {})}
        mode={previewMode}
        compact
      />
    </div>

    {item.caption && <p style={cardStyles.desc}>{item.caption}</p>}

    <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8 }}>
      <div style={{ ...cardStyles.metaRow, flex: 1 }}>
        <UnifiedMarketAuthorInline name={item.author.name} avatarRef={item.author.avatar} />
        {hasTopRightBadges && rel !== '' && <span style={cardStyles.metaText}>{rel}</span>}
      </div>
      <div style={{ display: 'inline-flex', alignItems: 'center', gap: 6, flex: 'none' }}>
        {isOwner && onUnlist && item.recordUid && (
          <button type="button" disabled={unlisting} style={cardStyles.dangerBtn} onClick={() => onUnlist(item)}>
            {unlisting ? tr('下架中…') : tr('下架')}
          </button>
        )}
        <button type="button" style={cardStyles.secondaryBtn} onClick={() => onCustomize(parsedTheme, parsedLayout)}>
          {tr('微调')}
        </button>
        <button
          type="button"
          style={applied ? cardStyles.secondaryBtn : cardStyles.primaryBtn}
          onClick={() => onApply(parsedTheme, parsedLayout)}
        >
          {applied ? tr('使用中') : tr('一键应用')}
        </button>
      </div>
    </div>
  </article>
}

// MARK: - 3. Published Sticker Pack Card

export function PublishedStickerCard({
  pack,
  showCategoryBadge,
  highlighted,
  busy,
  onOpenDetail,
  onToggleSubscribe,
}: {
  pack: StickerPackSummary
  showCategoryBadge: boolean
  highlighted: boolean
  busy: boolean
  onOpenDetail(pack: StickerPackSummary): void
  onToggleSubscribe(pack: StickerPackSummary): void
}) {
  useArkmeLocale()
  const thumbs = pack.preview_thumbs.slice(0, 4)
  const rel = formatRelativeMarketTime(effectiveStickerPublishedAtMs(pack))
  const hasTopRightBadges = showCategoryBadge || highlighted
  const isTeam = pack.publisher_type === 'team' && (pack.publisher_team_id ?? 0) > 0
  const authorName = (isTeam && pack.publisher_team_name?.trim())
    ? pack.publisher_team_name.trim()
    : (pack.author?.nickname ?? '').trim()

  return <article
    data-unified-market-card="sticker"
    data-sticker-pack-id={pack.pack_id}
    style={{ ...cardStyles.card, ...(highlighted ? cardStyles.highlighted : {}) }}
  >
    <div style={{ cursor: 'pointer', display: 'flex', flexDirection: 'column', gap: 10 }} onClick={() => onOpenDetail(pack)}>
      <div style={cardStyles.titleRow}>
        <span style={cardStyles.title} title={pack.name}>{pack.name}</span>
        {pack.pack_mode === 'animated' && (
          <span style={{ ...cardStyles.statusPill, background: 'rgba(217, 119, 6, 0.12)', color: '#D97706', fontSize: 10 }}>
            {tr('动图')}
          </span>
        )}
        {hasTopRightBadges
          ? <span style={cardStyles.topRightBadges}>
              {highlighted && <JustPublishedBadge />}
              {showCategoryBadge && <UnifiedMarketCategoryBadge category="sticker" />}
            </span>
          : (rel !== '' && <span style={cardStyles.metaText}>{rel}</span>)}
      </div>

      {thumbs.length > 0 && <div style={{ display: 'grid', gridTemplateColumns: 'repeat(4, minmax(0, 1fr))', gap: 8 }}>
        {thumbs.map((thumb, idx) => (
            <div
              key={thumb.sticker_id || idx}
              style={{
                aspectRatio: '1',
                minWidth: 0,
                boxSizing: 'border-box',
                borderRadius: 10,
                background: arkmeTheme.subtle,
                display: 'grid',
                placeItems: 'center',
                padding: 5,
                overflow: 'hidden',
              }}
            >
              <ArkmeStickerMedia
                isAnimated={thumb.is_animated === true}
                previewUrl={thumb.preview_url}
                thumbUrl={thumb.thumb_url}
                alt={thumb.caption || pack.name}
                playAnimation={false}
                style={{ width: '100%', height: '100%', minWidth: 0, minHeight: 0 }}
                imgStyle={{ width: '100%', height: '100%', objectFit: 'contain', display: 'block' }}
              />
            </div>
        ))}
      </div>}
    </div>

    <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8 }}>
      <div style={{ ...cardStyles.metaRow, flex: 1, cursor: 'pointer' }} onClick={() => onOpenDetail(pack)}>
        {authorName !== '' && <UnifiedMarketAuthorInline name={authorName} avatarRef={pack.author?.avatar_url} isTeam={isTeam} />}
        <span style={cardStyles.metaText}>{tr('{v0} 张', { v0: String(pack.sticker_count) })}</span>
        {pack.subscriber_count > 0 && (
          <span style={cardStyles.metaText}>{tr('{v0} 人已添加', { v0: String(pack.subscriber_count) })}</span>
        )}
        {hasTopRightBadges && rel !== '' && <span style={cardStyles.metaText}>{rel}</span>}
      </div>
      <button
        type="button"
        disabled={busy}
        style={pack.is_subscribed ? cardStyles.secondaryBtn : cardStyles.primaryBtn}
        onClick={() => onToggleSubscribe(pack)}
      >
        {busy ? '…' : (pack.is_subscribed ? tr('已添加') : tr('+ 添加'))}
      </button>
    </div>
  </article>
}

// MARK: - 4. Published Music Work Card (Sibling Play/Pause Button, Never Nested!)

export function PublishedMusicCard({
  work,
  showCategoryBadge,
  highlighted,
  isCurrent,
  isPlaying,
  onPlayToggle,
}: {
  work: MusicWorkSummaryView
  showCategoryBadge: boolean
  highlighted: boolean
  isCurrent: boolean
  isPlaying: boolean
  onPlayToggle(work: MusicWorkSummaryView): void
}) {
  useArkmeLocale()
  const author = resolveMusicWorkDisplayAuthor(work)
  const duration = formatMusicDuration(work.duration_ms)
  const rel = formatRelativeMarketTime(effectiveMusicPublishedAtMs(work))
  const hasTopRightBadges = showCategoryBadge || highlighted
  const subcopy = work.lyric_preview?.trim()
    ? `“${work.lyric_preview.trim()}”`
    : (work.description?.trim() ?? '')

  return <article
    data-unified-market-card="music"
    data-music-work-id={work.work_id}
    style={{ ...cardStyles.card, ...(highlighted ? cardStyles.highlighted : {}) }}
  >
    <div style={{ display: 'flex', alignItems: 'flex-start', gap: 12 }}>
      <div
        role="button"
        tabIndex={0}
        onClick={() => onPlayToggle(work)}
        onKeyDown={e => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); onPlayToggle(work) } }}
        style={{
          width: 52,
          height: 52,
          borderRadius: 12,
          flex: 'none',
          overflow: 'hidden',
          background: musicCoverGradient(work.cover_style, work.work_id),
          display: 'grid',
          placeItems: 'center',
          color: '#fff',
          cursor: 'pointer',
        }}
      >
        {work.cover_url
          ? <img src={work.cover_url} alt="" style={{ width: '100%', height: '100%', objectFit: 'cover' }} />
          : <MusicNote size={22} weight="bold" aria-hidden />}
      </div>

      <div style={{ flex: 1, minWidth: 0, display: 'flex', flexDirection: 'column', gap: 5 }}>
        <div style={cardStyles.titleRow}>
          <span
            style={{ ...cardStyles.title, color: isCurrent ? arkmeTheme.accent : arkmeTheme.text, cursor: 'pointer' }}
            title={work.title}
            onClick={() => onPlayToggle(work)}
          >{work.title}</span>
          {hasTopRightBadges && <span style={cardStyles.topRightBadges}>
            {highlighted && <JustPublishedBadge />}
            {showCategoryBadge && <UnifiedMarketCategoryBadge category="music" />}
          </span>}
        </div>

        <div style={{ display: 'flex', alignItems: 'center', gap: 10, minWidth: 0 }}>
          <div style={{ flex: 1, minWidth: 0, display: 'flex', flexDirection: 'column', gap: 5, cursor: 'pointer' }} onClick={() => onPlayToggle(work)}>
            {subcopy !== '' && <p style={{ ...cardStyles.desc, WebkitLineClamp: 1 }}>{subcopy}</p>}
            <div style={cardStyles.metaRow}>
              <UnifiedMarketAuthorInline name={author.name} avatarRef={author.avatarRef} isTeam={author.isTeam} />
              {duration !== '' && <span style={cardStyles.metaText}>{duration}</span>}
              {rel !== '' && <span style={cardStyles.metaText}>{rel}</span>}
            </div>
          </div>

          <button
            type="button"
            aria-label={isCurrent && isPlaying ? tr('暂停音乐') : tr('播放音乐')}
            data-unified-market-music-play={work.work_id}
            onClick={() => onPlayToggle(work)}
            style={{
              width: 34,
              height: 34,
              borderRadius: '50%',
              border: 0,
              background: arkmeTheme.primaryAction,
              color: arkmeTheme.onPrimaryAction,
              display: 'grid',
              placeItems: 'center',
              cursor: 'pointer',
              flex: 'none',
            }}
          >
            {isCurrent && isPlaying ? <Pause size={15} weight="fill" /> : <Play size={15} weight="fill" />}
          </button>
        </div>
      </div>
    </div>
  </article>
}

// MARK: - My Works Cards (Theme / Sticker / MiniApp / Music)

export function MyThemeCard({
  item,
  previewMode,
  showCategoryBadge,
  applied,
  busy,
  onApply,
  onCustomize,
  onPublish,
  onUnlist,
  onDeleteLocal,
}: {
  item: MyThemeWorkItem
  previewMode: 'light' | 'dark'
  showCategoryBadge: boolean
  applied: boolean
  busy: boolean
  onApply(item: MyThemeWorkItem): void
  onCustomize(item: MyThemeWorkItem): void
  onPublish(item: MyThemeWorkItem): void
  onUnlist(item: MyThemeWorkItem): void
  onDeleteLocal(item: MyThemeWorkItem): void
}) {
  useArkmeLocale()
  const rel = formatRelativeMarketTime(item.updatedAtMillis)
  return <article data-unified-market-my-card="theme" style={cardStyles.card}>
    <div style={cardStyles.titleRow}>
      <span style={cardStyles.title} title={item.displayName}>{item.displayName}</span>
      <span style={cardStyles.topRightBadges}>
        <span style={{
          ...cardStyles.statusPill,
          background: item.isPublished ? 'rgba(22, 163, 74, 0.12)' : arkmeTheme.accentSoft,
          color: item.isPublished ? '#16A34A' : arkmeTheme.accent,
        }}>
          {item.isPublished ? tr('已上架') : tr('私有 · 可上架')}
        </span>
        {showCategoryBadge && <UnifiedMarketCategoryBadge category="theme" />}
      </span>
    </div>

    <DesktopThemeMiniPreview
      theme={item.theme}
      {...(item.cardLayout ? { cardLayout: item.cardLayout } : {})}
      mode={previewMode}
      compact
    />

    <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8 }}>
      <span style={cardStyles.metaText}>{rel || tr('本地主题')}</span>
      <div style={{ display: 'inline-flex', alignItems: 'center', gap: 6, flex: 'none' }}>
        <button type="button" style={cardStyles.secondaryBtn} onClick={() => onCustomize(item)}>{tr('微调')}</button>
        <button type="button" style={applied ? cardStyles.secondaryBtn : cardStyles.primaryBtn} onClick={() => onApply(item)}>
          {applied ? tr('使用中') : tr('应用')}
        </button>
        {item.isPublished
          ? <button type="button" disabled={busy} style={cardStyles.dangerBtn} onClick={() => onUnlist(item)}>
              {busy ? tr('下架中…') : tr('下架')}
            </button>
          : <>
              <button type="button" style={cardStyles.primaryBtn} onClick={() => onPublish(item)}>{tr('上架')}</button>
              <button type="button" aria-label={tr('删除本地主题')} style={cardStyles.dangerBtn} onClick={() => onDeleteLocal(item)}>
                <Trash size={13} />
              </button>
            </>}
      </div>
    </div>
  </article>
}

export function MyStickerCard({
  pack,
  showCategoryBadge,
  onOpenDetail,
}: {
  pack: StickerPackSummary
  showCategoryBadge: boolean
  onOpenDetail(pack: StickerPackSummary): void
}) {
  useArkmeLocale()
  const thumbs = pack.preview_thumbs.slice(0, 4)
  const rel = formatRelativeMarketTime(effectiveStickerPublishedAtMs(pack))
  const statusInfo = (() => {
    if (pack.visibility === 'public' && pack.status === 'active') return { text: '已上架', color: '#16A34A', bg: 'rgba(22, 163, 74, 0.12)' }
    if (pack.status === 'pending_review' || pack.draft_review_status === 'pending' || pack.draft_review_status === 'pending_review') {
      return { text: '审核中', color: '#D97706', bg: 'rgba(217, 119, 6, 0.12)' }
    }
    if (pack.status === 'rejected' || pack.draft_review_status === 'rejected') {
      return { text: '未通过', color: arkmeTheme.danger, bg: 'rgba(217, 58, 64, 0.10)' }
    }
    return { text: '私有 · 可上架', color: arkmeTheme.accent, bg: arkmeTheme.accentSoft }
  })()

  return <article data-unified-market-my-card="sticker" style={cardStyles.card}>
    <div style={cardStyles.titleRow}>
      <span style={cardStyles.title} title={pack.name}>{pack.name}</span>
      <span style={cardStyles.topRightBadges}>
        <span style={{ ...cardStyles.statusPill, color: statusInfo.color, background: statusInfo.bg }}>{tr(statusInfo.text)}</span>
        {showCategoryBadge && <UnifiedMarketCategoryBadge category="sticker" />}
      </span>
    </div>
    {thumbs.length > 0 && <div style={{ display: 'grid', gridTemplateColumns: 'repeat(4, minmax(0, 1fr))', gap: 8, cursor: 'pointer' }} onClick={() => onOpenDetail(pack)}>
      {thumbs.map((thumb, idx) => (
        <div
          key={thumb.sticker_id || idx}
          style={{
            aspectRatio: '1',
            minWidth: 0,
            boxSizing: 'border-box',
            borderRadius: 10,
            background: arkmeTheme.subtle,
            display: 'grid',
            placeItems: 'center',
            padding: 5,
            overflow: 'hidden',
          }}
        >
          <ArkmeStickerMedia
            isAnimated={thumb.is_animated === true}
            previewUrl={thumb.preview_url}
            thumbUrl={thumb.thumb_url}
            alt={thumb.caption || pack.name}
            playAnimation={false}
            style={{ width: '100%', height: '100%', minWidth: 0, minHeight: 0 }}
            imgStyle={{ width: '100%', height: '100%', objectFit: 'contain', display: 'block' }}
          />
        </div>
      ))}
    </div>}
    <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8 }}>
      <span style={cardStyles.metaText}>{tr('{v0} 张', { v0: String(pack.sticker_count) })}{rel ? ` · ${rel}` : ''}</span>
      <button type="button" style={cardStyles.primaryBtn} onClick={() => onOpenDetail(pack)}>
        {pack.visibility === 'public' ? tr('管理 / 下架') : tr('查看 / 上架')}
      </button>
    </div>
  </article>
}

export function MyMiniAppCard({
  item,
  showCategoryBadge,
  pendingUpgrades,
  opening,
  unpublishing,
  canSwitchVisibility = false,
  canUnpublish,
  onOpen,
  onPublish,
  onUnpublish,
  onOpenDetail,
  onUpgrade,
  onShowPeople,
}: {
  item: ArkmeMyExtensionItem
  showCategoryBadge: boolean
  pendingUpgrades: readonly MiniAppPlatformCapability[]
  opening: boolean
  unpublishing: boolean
  canSwitchVisibility?: boolean
  canUnpublish?: boolean
  onOpen(item: ArkmeMyExtensionItem): void
  onPublish(item: ArkmeMyExtensionItem): void
  onUnpublish(item: ArkmeMyExtensionItem): void
  onOpenDetail(item: ArkmeMyExtensionItem): void
  onUpgrade(item: ArkmeMyExtensionItem, caps: readonly MiniAppPlatformCapability[]): void
  onShowPeople?(item: ArkmeMyExtensionItem): void
}) {
  useArkmeLocale()
  const health = resolveMyExtensionPublishHealth(item)
  const extId = item.published?.extensionId ?? item.ownedRef
  const installerCount = typeof item.published?.activeInstallerCount === 'number' && item.published.activeInstallerCount > 0
    ? Math.trunc(item.published.activeInstallerCount)
    : 0
  const isGame = isMyExtensionGame(item)
  const roomBadge = formatMiniAppRoomBadge(item.published?.roomSummary, { isGame })
  const isPublic = item.published?.visibility === 'public' && health.canExperience
  // F6: Team-internal visibility must stay distinguishable & unpublishable even if health/compliance degrades.
  const isTeamInternal = item.published?.visibility === 'team'
  const rel = formatRelativeMarketTime(effectiveMyExtensionUpdatedAtMs(item))
  const badgeTone = health.statusBadge?.tone
  const badgeLabel = isPublic
    ? '已上架'
    : isTeamInternal
      ? (health.canExperience ? '团队内部' : `团队内部 · ${health.statusBadge?.label ?? '异常'}`)
      : (health.statusBadge?.label ?? (item.published ? '私有 · 可发布' : '本地草稿'))
  const statusColor = badgeTone === 'danger'
    ? arkmeTheme.danger
    : badgeTone === 'warning'
      ? '#D97706'
      : isPublic
        ? '#16A34A'
        : arkmeTheme.accent
  const statusBg = badgeTone === 'danger'
    ? 'rgba(217, 58, 64, 0.10)'
    : badgeTone === 'warning'
      ? 'rgba(217, 119, 6, 0.12)'
      : isPublic
        ? 'rgba(22, 163, 74, 0.12)'
        : arkmeTheme.accentSoft

  return <article data-unified-market-my-card="miniapp" data-extension-id={extId} style={cardStyles.card}>
    <div style={{ display: 'flex', alignItems: 'flex-start', gap: 11 }}>
      <ArkmeExtensionAvatar extensionId={extId} iconRef={item.published?.iconRef} size={44} />
      <div style={{ flex: 1, minWidth: 0, display: 'flex', flexDirection: 'column', gap: 5 }}>
        <div style={cardStyles.titleRow}>
          <span style={cardStyles.title} title={item.name}>{item.name}</span>
          <span style={cardStyles.topRightBadges}>
            <span style={{ ...cardStyles.statusPill, color: statusColor, background: statusBg }}>
              {tr(badgeLabel)}
            </span>
            {(showCategoryBadge || isGame) && <UnifiedMarketCategoryBadge category={isGame ? 'game' : 'miniapp'} />}
          </span>
        </div>
        {item.description.trim() !== '' && <p style={{ ...cardStyles.desc, WebkitLineClamp: 1 }}>{item.description}</p>}
        {roomBadge !== '' && (
          <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
            <span
              data-miniapp-play-mode-pill="true"
              style={{
                fontSize: 10.5,
                fontWeight: 600,
                padding: '1px 6px',
                borderRadius: 999,
                color: '#7C3AED',
                background: 'rgba(124, 58, 237, 0.10)',
              }}
            >
              {tr(roomBadge)}
            </span>
          </div>
        )}
      </div>
    </div>

    {health.alert?.text && (
      <div style={{ fontSize: 11.5, color: statusColor, background: statusBg, padding: '6px 10px', borderRadius: 8 }}>
        {health.alert.text}
      </div>
    )}

    {pendingUpgrades.length > 0 && (
      <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8, padding: '6px 10px', borderRadius: 8, background: arkmeTheme.accentSoft }}>
        <span data-miniapp-upgrade-badge={extId} style={{ fontSize: 11.5, color: arkmeTheme.accent, fontWeight: 600 }}>
          {tr('有 {v0} 项平台新能力可升级', { v0: String(pendingUpgrades.length) })}
        </span>
        <button
          type="button"
          data-miniapp-upgrade-button={extId}
          style={cardStyles.primaryBtn}
          onClick={() => onUpgrade(item, pendingUpgrades)}
        >
          {tr('一键让 Arko 升级兼容')}
        </button>
      </div>
    )}

    <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8, flexWrap: 'wrap' }}>
      <div style={{ display: 'inline-flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
        <span style={cardStyles.metaText}>
          {item.published?.version ? `v${item.published.version}` : tr('本地草稿')}
          {rel ? ` · ${rel}` : ''}
        </span>
        {item.published && installerCount > 0 && (
          <UnifiedMarketMiniAppSocialProof
            extensionId={item.published.extensionId}
            count={installerCount}
            users={item.published.topInstallers}
            onShowPeople={onShowPeople ? () => onShowPeople(item) : undefined}
          />
        )}
      </div>
      <div style={{ display: 'inline-flex', alignItems: 'center', gap: 6, flex: 'none' }}>
        {item.published && (
          <button type="button" style={cardStyles.secondaryBtn} onClick={() => onOpenDetail(item)}>{tr('详情')}</button>
        )}
        {health.canExperience && (
          <button type="button" disabled={opening} style={cardStyles.secondaryBtn} onClick={() => onOpen(item)}>
            {opening ? tr('打开中…') : tr('打开')}
          </button>
        )}
        {(isPublic || isTeamInternal)
          ? <>
              {canSwitchVisibility && health.canExperience && (
                <button
                  type="button"
                  data-my-miniapp-switch-visibility={extId}
                  disabled={unpublishing}
                  style={cardStyles.secondaryBtn}
                  onClick={() => onPublish(item)}
                >
                  {tr('切换范围')}
                </button>
              )}
              {(canUnpublish === true || (canUnpublish === undefined && !isTeamInternal)) && (
                <button
                  type="button"
                  data-my-miniapp-unpublish={extId}
                  disabled={unpublishing}
                  style={cardStyles.dangerBtn}
                  onClick={() => onUnpublish(item)}
                >
                  {unpublishing ? tr('下架中…') : tr('下架')}
                </button>
              )}
            </>
          : <button
              type="button"
              data-my-miniapp-publish={extId}
              style={cardStyles.primaryBtn}
              onClick={() => onPublish(item)}
            >
              {tr('发布')}
            </button>}
      </div>
    </div>
  </article>
}

export function MyMusicCard({
  work,
  showCategoryBadge,
  isCurrent,
  isPlaying,
  busy,
  onPlayToggle,
  onPublish,
  onUnpublish,
}: {
  work: MusicWorkSummaryView
  showCategoryBadge: boolean
  isCurrent: boolean
  isPlaying: boolean
  busy: boolean
  onPlayToggle(work: MusicWorkSummaryView): void
  onPublish(work: MusicWorkSummaryView): void
  onUnpublish(work: MusicWorkSummaryView): void
}) {
  useArkmeLocale()
  const isPublic = work.visibility === 'public' && work.status === 'active'
  const duration = formatMusicDuration(work.duration_ms)
  const rel = formatRelativeMarketTime(effectiveMusicUpdatedAtMs(work))
  const statusInfo = isPublic
    ? { text: '已上架', color: '#16A34A', bg: 'rgba(22, 163, 74, 0.12)' }
    : work.status === 'pending_review'
      ? { text: '审核中', color: '#D97706', bg: 'rgba(217, 119, 6, 0.12)' }
      : work.status === 'rejected'
        ? { text: '未通过', color: arkmeTheme.danger, bg: 'rgba(217, 58, 64, 0.10)' }
        : { text: '私有 · 可上架', color: arkmeTheme.accent, bg: arkmeTheme.accentSoft }

  return <article data-unified-market-my-card="music" data-music-work-id={work.work_id} style={cardStyles.card}>
    <div style={{ display: 'flex', alignItems: 'center', gap: 11 }}>
      <div
        role="button"
        tabIndex={0}
        onClick={() => onPlayToggle(work)}
        onKeyDown={e => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); onPlayToggle(work) } }}
        style={{
          width: 48,
          height: 48,
          borderRadius: 11,
          flex: 'none',
          overflow: 'hidden',
          background: musicCoverGradient(work.cover_style, work.work_id),
          display: 'grid',
          placeItems: 'center',
          color: '#fff',
          cursor: 'pointer',
        }}
      >
        {work.cover_url
          ? <img src={work.cover_url} alt="" style={{ width: '100%', height: '100%', objectFit: 'cover' }} />
          : <MusicNote size={20} weight="bold" aria-hidden />}
      </div>
      <div style={{ flex: 1, minWidth: 0, display: 'flex', flexDirection: 'column', gap: 5 }}>
        <div style={cardStyles.titleRow}>
          <span style={{ ...cardStyles.title, color: isCurrent ? arkmeTheme.accent : arkmeTheme.text }}>{work.title}</span>
          <span style={cardStyles.topRightBadges}>
            <span style={{ ...cardStyles.statusPill, color: statusInfo.color, background: statusInfo.bg }}>{tr(statusInfo.text)}</span>
            {showCategoryBadge && <UnifiedMarketCategoryBadge category="music" />}
          </span>
        </div>
        <div style={cardStyles.metaRow}>
          {duration !== '' && <span style={cardStyles.metaText}>{duration}</span>}
          {rel !== '' && <span style={cardStyles.metaText}>{rel}</span>}
        </div>
      </div>
      <button
        type="button"
        aria-label={isCurrent && isPlaying ? tr('暂停音乐') : tr('播放音乐')}
        onClick={() => onPlayToggle(work)}
        style={{
          width: 32,
          height: 32,
          borderRadius: '50%',
          border: 0,
          background: arkmeTheme.subtle,
          color: arkmeTheme.accent,
          display: 'grid',
          placeItems: 'center',
          cursor: 'pointer',
          flex: 'none',
        }}
      >
        {isCurrent && isPlaying ? <Pause size={14} weight="fill" /> : <Play size={14} weight="fill" />}
      </button>
    </div>

    <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8 }}>
      <span style={cardStyles.metaText}>
        {work.play_count > 0 ? tr('{v0} 次播放', { v0: String(work.play_count) }) : tr('AI 音乐作品')}
      </span>
      {isPublic
        ? <button type="button" data-my-music-unpublish={work.work_id} disabled={busy} style={cardStyles.dangerBtn} onClick={() => onUnpublish(work)}>
            {busy ? tr('下架中…') : tr('下架')}
          </button>
        : <button type="button" data-my-music-publish={work.work_id} disabled={busy} style={cardStyles.primaryBtn} onClick={() => onPublish(work)}>
            {busy ? tr('上架中…') : tr('上架')}
          </button>}
    </div>
  </article>
}
