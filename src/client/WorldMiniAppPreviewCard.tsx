// PARITY_SPEC: docs/feature-parity/chat-world-update-card.md
import { useEffect, useRef, useState, type CSSProperties, type ReactNode } from 'react'
import { CaretRight } from '@phosphor-icons/react/dist/icons/CaretRight'
import { LockSimple } from '@phosphor-icons/react/dist/icons/LockSimple'
import { Play } from '@phosphor-icons/react/dist/icons/Play'
import { PlayCircle } from '@phosphor-icons/react/dist/icons/PlayCircle'
import { Sparkle } from '@phosphor-icons/react/dist/icons/Sparkle'
import type { ArkmeWorldExtensionPublication } from '../types.js'
import { ArkmeExtensionAvatar } from './ArkmeExtensionAvatar.js'
import { arkmeTheme } from './arkme-theme.js'
import { tr, useArkmeLocale } from './locale.js'
import { openMiniAppInWindowOrFallback } from './miniapp-window.js'
import {
  cachedWorldImageDataUrl,
  loadWorldImageDataUrl,
  subscribeWorldImageInvalidation,
} from './world-image-cache.js'

export function isWorldStickerPackPublication(
  publication: ArkmeWorldExtensionPublication | undefined,
): boolean {
  if (publication === undefined) return false
  if (publication.artifactKind === 'arkme-sticker-pack') return true
  return publication.extensionId.startsWith('stk-')
    && (publication.share?.url.includes('/sticker-pack/') ?? false)
}

export function isWorldMiniAppPublication(
  publication: ArkmeWorldExtensionPublication | undefined,
): boolean {
  if (publication === undefined || isWorldStickerPackPublication(publication)) return false
  if (publication.artifactKind === 'arkme-miniapp') return true
  const kind = (publication.artifactKind ?? '').trim()
  return kind === '' && publication.extensionId.startsWith('mp-') && !publication.desktopRequired
}

export function worldMiniAppIsGame(publication: ArkmeWorldExtensionPublication): boolean {
  return publication.previewBundle?.kind === 'game_gameplay'
}

export function worldMiniAppIsRestricted(publication: ArkmeWorldExtensionPublication): boolean {
  return publication.previewBundle?.state === 'restricted'
}

export function worldMiniAppIsSuppressed(publication: ArkmeWorldExtensionPublication): boolean {
  return worldMiniAppIsRestricted(publication) || publication.previewBundle?.moderationState === 'rejected'
}

export function worldMiniAppCategoryLabel(publication: ArkmeWorldExtensionPublication): string {
  return worldMiniAppIsGame(publication) ? tr('小游戏') : tr('即我小程序')
}

export function worldMiniAppEffectiveHook(publication: ArkmeWorldExtensionPublication): string {
  const hook = publication.previewBundle?.hookTagline.trim() ?? ''
  if (hook !== '') return hook
  const desc = publication.description.trim()
  if (desc !== '') return [...desc].slice(0, 28).join('')
  return worldMiniAppIsGame(publication) ? tr('点击即刻开玩') : tr('轻点即刻体验')
}

export function worldMiniAppHasMotionPreview(publication: ArkmeWorldExtensionPublication): boolean {
  if (worldMiniAppIsSuppressed(publication)) return false
  const bundle = publication.previewBundle
  if (!bundle) return false
  return Boolean(bundle.videoRef || bundle.clipRef || bundle.liveEligible)
}

export function worldMiniAppShowsSyntheticBadge(publication: ArkmeWorldExtensionPublication): boolean {
  if (worldMiniAppIsSuppressed(publication)) return false
  const bundle = publication.previewBundle
  if (!bundle) return false
  return bundle.isSyntheticPreview || (bundle.source === 'auto_sandbox' && Boolean(bundle.posterRef))
}

export function worldMiniAppDataSourceSummary(publication: ArkmeWorldExtensionPublication): string | undefined {
  if (worldMiniAppIsRestricted(publication)) return undefined
  const labels = (publication.previewBundle?.dataSources ?? [])
    .map(ds => ds.label.trim())
    .filter(label => label !== '')
  if (labels.length === 0) return undefined
  const head = labels.slice(0, 3).join(' · ')
  return labels.length > 3 ? `${head} ${tr('等{v0}项', { v0: String(labels.length) })}` : head
}

export function worldMiniAppActionLabel(publication: ArkmeWorldExtensionPublication, compact: boolean): string {
  if (worldMiniAppIsRestricted(publication)) return compact ? tr('查看') : tr('隐私保护 · 查看详情')
  if (worldMiniAppIsGame(publication)) return compact ? tr('试玩') : tr('立即试玩')
  return compact ? tr('体验') : tr('立即体验')
}

export function worldMiniAppDominantColor(publication: ArkmeWorldExtensionPublication): string {
  const raw = publication.previewBundle?.dominantColor.trim() ?? ''
  if (/^#[0-9a-fA-F]{6}$/.test(raw)) return raw
  const palette = ['#1E3A8A', '#0F766E', '#7C2D12', '#4C1D95', '#065F46', '#1E293B', '#9D174D', '#92400E']
  const bytes = new TextEncoder().encode(`${publication.extensionId.trim()}:${publication.name.trim()}`)
  let hash = 2166136261 >>> 0
  for (const byte of bytes) {
    hash ^= byte
    hash = Math.imul(hash, 16777619) >>> 0
  }
  return palette[hash % palette.length] ?? '#1E293B'
}

function MiniAppLazyPoster({
  imageRef,
  alt,
  style,
}: {
  imageRef: string
  alt: string
  style: CSSProperties
}) {
  const [src, setSrc] = useState(() => cachedWorldImageDataUrl(imageRef) ?? '')
  const [failed, setFailed] = useState(false)
  const [ready, setReady] = useState(() => cachedWorldImageDataUrl(imageRef) !== undefined)
  const sentinelRef = useRef<HTMLSpanElement>(null)
  const revokedRef = useRef(false)

  useEffect(() => {
    revokedRef.current = false
    return subscribeWorldImageInvalidation(imageRef, () => {
      revokedRef.current = true
      setSrc('')
      setFailed(true)
    })
  }, [imageRef])

  useEffect(() => {
    const cached = cachedWorldImageDataUrl(imageRef)
    setSrc(cached ?? '')
    setFailed(false)
    if (cached !== undefined) {
      setReady(true)
      return
    }
    setReady(false)
    const target = sentinelRef.current
    if (target === null || typeof IntersectionObserver === 'undefined') {
      setReady(true)
      return
    }
    const scrollRoot = target.closest('.arkme-conversation-body')
    const observer = new IntersectionObserver(entries => {
      if (!entries.some(entry => entry.isIntersecting)) return
      setReady(true)
      observer.disconnect()
    }, { root: scrollRoot, rootMargin: '240px 0px' })
    observer.observe(target)
    return () => { observer.disconnect() }
  }, [imageRef])

  useEffect(() => {
    if (!ready || src !== '' || failed) return
    let active = true
    void loadWorldImageDataUrl(imageRef)
      .then(dataUrl => { if (active && !revokedRef.current) setSrc(dataUrl) })
      .catch(() => { if (active && !revokedRef.current) setFailed(true) })
    return () => { active = false }
  }, [failed, imageRef, ready, src])

  if (failed || src === '') {
    return <span ref={sentinelRef} style={{ position: 'absolute', inset: 0, pointerEvents: 'none' }} aria-hidden />
  }
  return <img src={src} alt={alt} loading="lazy" draggable={false} style={style} />
}

export function WorldMiniAppPreviewCard({
  publication,
  variant,
  headerSlot,
  footerLeftSlot,
  onOpenDetail,
  accountKey,
}: {
  publication: ArkmeWorldExtensionPublication
  variant: 'chat' | 'world'
  headerSlot?: ReactNode
  footerLeftSlot?: ReactNode
  onOpenDetail?: () => void
  accountKey?: string
}) {
  useArkmeLocale()
  const [opening, setOpening] = useState(false)
  const [openError, setOpenError] = useState<string | undefined>(undefined)
  const [dataSourcesOpen, setDataSourcesOpen] = useState(false)

  const compact = variant === 'chat'
  const isGame = worldMiniAppIsGame(publication)
  const restricted = worldMiniAppIsRestricted(publication)
  const suppressed = worldMiniAppIsSuppressed(publication)
  const categoryLabel = worldMiniAppCategoryLabel(publication)
  const ageRating = (publication.ageRating ?? '').trim()
  const hook = worldMiniAppEffectiveHook(publication)
  const dominant = worldMiniAppDominantColor(publication)
  const posterImageRef = suppressed ? undefined : publication.previewBundle?.posterImageRef
  const showsSynthetic = worldMiniAppShowsSyntheticBadge(publication)
  const hasMotion = worldMiniAppHasMotionPreview(publication)
  const dsSummary = worldMiniAppDataSourceSummary(publication)
  const dataSources = restricted ? [] : (publication.previewBundle?.dataSources ?? [])
  const ctaLabel = opening ? tr('打开中…') : worldMiniAppActionLabel(publication, compact)
  const name = publication.name.trim() || tr('即我小程序')

  useEffect(() => {
    setDataSourcesOpen(false)
  }, [publication.extensionId, restricted])

  const launchMiniApp = async () => {
    if (opening || restricted) return
    setOpening(true)
    setOpenError(undefined)
    try {
      const shareUrl = publication.share?.url.trim()
      const version = publication.version.trim()
      await openMiniAppInWindowOrFallback({
        extensionId: publication.extensionId,
        ...(version !== '' ? { version } : {}),
        ...(shareUrl ? { shareUrl } : {}),
        ...(accountKey ? { accountKey } : {}),
        launchSource: compact ? 'chat_world_card' : 'world',
      })
    } catch (error) {
      setOpenError(error instanceof Error && error.message.trim() !== '' ? error.message.trim() : tr('暂时无法打开，请稍后重试'))
    } finally {
      setOpening(false)
    }
  }

  const handlePrimaryAction = () => {
    if (restricted) {
      onOpenDetail?.()
      return
    }
    void launchMiniApp()
  }

  const handleSurfaceTap = () => {
    if (compact || restricted) {
      onOpenDetail?.()
      return
    }
    void launchMiniApp()
  }

  const showPrimaryCta = !restricted || onOpenDetail !== undefined

  return (
    <div
      data-world-miniapp-preview-card={publication.extensionId}
      data-world-miniapp-variant={variant}
      style={compact ? styles.chatRoot : styles.worldRoot}
    >
      {compact && (
        <div style={styles.chatHeaderRow}>
          <button
            type="button"
            onClick={() => { onOpenDetail?.() }}
            style={styles.chatHeaderHitArea}
          >
            {headerSlot}
          </button>
          <span style={styles.categoryBadge} data-world-miniapp-category-badge="true">
            {worldMiniAppIsRestricted(publication)
              ? tr('隐私保护')
              : ageRating !== '' ? `${categoryLabel} · ${ageRating}` : categoryLabel}
          </span>
        </div>
      )}

      {/* 16:10 visual stage — sibling buttons for detail tap and data-source disclosure */}
      <div style={{
        ...styles.stage,
        height: compact ? 148 : 210,
        background: `linear-gradient(135deg, ${dominant} 0%, ${dominant}cc 55%, #0f172a 100%)`,
      }}>
        <button
          type="button"
          onClick={event => {
            event.stopPropagation()
            handleSurfaceTap()
          }}
          aria-label={compact || restricted ? tr('查看{v0}的世界详情', { v0: name }) : tr('打开{v0}', { v0: name })}
          data-world-miniapp-stage-trigger="true"
          style={styles.stageTrigger}
        >
          <div style={styles.stageCenterIcon} aria-hidden>
            <ArkmeExtensionAvatar extensionId={publication.extensionId} iconRef={publication.iconRef} size={compact ? 46 : 56} />
          </div>
          {posterImageRef !== undefined && (
            <MiniAppLazyPoster
              imageRef={posterImageRef}
              alt={name}
              style={styles.stagePoster}
            />
          )}
          <span style={styles.stageScrim} aria-hidden />
          <div style={styles.stageTopBadges}>
            <div style={styles.stageTopLeft}>
              {showsSynthetic && (
                <span style={styles.syntheticBadge} data-world-miniapp-synthetic-badge="true">
                  {tr('示例效果')}
                </span>
              )}
              {!compact && (
                <span style={styles.darkPill}>
                  {ageRating !== '' ? `${categoryLabel} · ${ageRating}` : categoryLabel}
                </span>
              )}
            </div>
            {hasMotion && (
              <PlayCircle size={18} weight="fill" style={{ color: 'rgba(255,255,255,0.92)' }} aria-hidden />
            )}
          </div>
        </button>

        {dsSummary !== undefined && (
          <button
            type="button"
            onClick={event => {
              event.stopPropagation()
              setDataSourcesOpen(prev => !prev)
            }}
            data-world-miniapp-datasources-trigger="true"
            style={styles.dataSourcePill}
          >
            <LockSimple size={10} weight="bold" aria-hidden />
            <span style={styles.dataSourcePillText}>
              {compact ? tr('读：{v0}', { v0: dsSummary }) : tr('将申请读：{v0}', { v0: dsSummary })}
            </span>
            <CaretRight size={9} weight="bold" aria-hidden />
          </button>
        )}
      </div>

      {!restricted && dataSourcesOpen && dataSources.length > 0 && (
        <div
          data-world-miniapp-datasources-panel="true"
          onClick={event => { event.stopPropagation() }}
          style={styles.dataSourcePanel}
        >
          <div style={styles.dataSourcePanelTitle}>{tr('此小程序声明将申请读取的数据域（预览零读取）')}</div>
          <div style={styles.dataSourceList}>
            {dataSources.map(ds => (
              <div key={ds.scope} style={styles.dataSourceRow}>
                <span style={{ fontWeight: 600, color: arkmeTheme.text }}>{ds.label}</span>
                <span style={{ color: arkmeTheme.tertiary }}>
                  {ds.required ? tr('必需') : tr('可选')}
                </span>
              </div>
            ))}
          </div>
        </div>
      )}

      {/* Identity row */}
      <div style={styles.identityRow}>
        <button
          type="button"
          onClick={event => {
            event.stopPropagation()
            handleSurfaceTap()
          }}
          style={styles.identityHitArea}
        >
          <ArkmeExtensionAvatar extensionId={publication.extensionId} iconRef={publication.iconRef} size={compact ? 36 : 40} />
          <div style={styles.identityMeta}>
            <div style={styles.identityTitle} data-world-miniapp-name="true">{name}</div>
            <div
              style={{
                ...styles.identityHook,
                ...(openError ? { color: arkmeTheme.danger } : {}),
              }}
              data-world-miniapp-hook="true"
            >
              {openError ?? hook}
            </div>
          </div>
        </button>

        {!compact && showPrimaryCta && (
          <button
            type="button"
            disabled={opening}
            data-world-miniapp-play="true"
            onClick={event => {
              event.stopPropagation()
              handlePrimaryAction()
            }}
            style={styles.worldCtaBtn}
          >
            {restricted ? <LockSimple size={12} weight="bold" aria-hidden /> : isGame ? <Play size={12} weight="fill" aria-hidden /> : <Sparkle size={12} weight="fill" aria-hidden />}
            <span>{ctaLabel}</span>
          </button>
        )}
        {!compact && !showPrimaryCta && (
          <span data-world-miniapp-restricted-notice="true" style={styles.restrictedNotice}>
            <LockSimple size={11} weight="bold" aria-hidden />
            <span>{tr('隐私保护')}</span>
          </span>
        )}
      </div>

      {compact && (
        <div style={styles.chatFooter}>
          <div style={styles.chatFooterLeft}>{footerLeftSlot}</div>
          <div style={styles.chatFooterActions}>
            {onOpenDetail !== undefined && (
              <button
                type="button"
                data-world-miniapp-detail="true"
                onClick={event => {
                  event.stopPropagation()
                  onOpenDetail()
                }}
                style={styles.chatDetailBtn}
              >
                <span>{tr('详情')}</span>
                <CaretRight size={11} weight="bold" aria-hidden />
              </button>
            )}
            {showPrimaryCta && (
              <button
                type="button"
                disabled={opening}
                data-world-miniapp-play="true"
                onClick={event => {
                  event.stopPropagation()
                  handlePrimaryAction()
                }}
                style={styles.chatCtaBtn}
              >
                {restricted ? <LockSimple size={11} weight="bold" aria-hidden /> : isGame ? <Play size={11} weight="fill" aria-hidden /> : <Sparkle size={11} weight="fill" aria-hidden />}
                <span>{ctaLabel}</span>
              </button>
            )}
          </div>
        </div>
      )}
    </div>
  )
}

const styles = {
  chatRoot: {
    display: 'flex',
    flexDirection: 'column',
    gap: 8,
    width: '100%',
    minWidth: 0,
  },
  worldRoot: {
    display: 'flex',
    flexDirection: 'column',
    gap: 10,
    width: '100%',
    minWidth: 0,
    padding: 10,
    borderRadius: 12,
    border: `1px solid ${arkmeTheme.borderSoft}`,
    background: arkmeTheme.layer1,
    boxSizing: 'border-box',
  },
  chatHeaderRow: {
    display: 'flex',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 8,
    minWidth: 0,
  },
  chatHeaderHitArea: {
    display: 'flex',
    alignItems: 'center',
    gap: 5,
    flex: '1 1 auto',
    minWidth: 0,
    padding: 0,
    border: 0,
    background: 'transparent',
    cursor: 'pointer',
    textAlign: 'left',
  },
  categoryBadge: {
    flex: 'none',
    fontSize: 10.5,
    fontWeight: 600,
    lineHeight: '16px',
    color: arkmeTheme.accent,
    background: arkmeTheme.accentSoft,
    padding: '2px 7px',
    borderRadius: 999,
    whiteSpace: 'nowrap',
  },
  stage: {
    position: 'relative',
    width: '100%',
    borderRadius: 10,
    overflow: 'hidden',
  },
  stageTrigger: {
    position: 'relative',
    display: 'block',
    width: '100%',
    height: '100%',
    padding: 0,
    border: 0,
    background: 'transparent',
    cursor: 'pointer',
    textAlign: 'left',
  },
  stageCenterIcon: {
    position: 'absolute',
    inset: 0,
    display: 'flex',
    alignItems: 'center',
    justifyContent: 'center',
    pointerEvents: 'none',
  },
  stagePoster: {
    position: 'absolute',
    inset: 0,
    width: '100%',
    height: '100%',
    objectFit: 'cover',
    objectPosition: 'top center',
    display: 'block',
    pointerEvents: 'none',
  },
  stageScrim: {
    position: 'absolute',
    inset: 0,
    background: 'linear-gradient(180deg, rgba(0,0,0,0.28) 0%, rgba(0,0,0,0) 45%, rgba(0,0,0,0.42) 100%)',
    pointerEvents: 'none',
  },
  stageTopBadges: {
    position: 'absolute',
    top: 8,
    left: 8,
    right: 8,
    display: 'flex',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 6,
    pointerEvents: 'none',
  },
  stageTopLeft: {
    display: 'flex',
    alignItems: 'center',
    gap: 5,
    flexWrap: 'wrap',
  },
  syntheticBadge: {
    fontSize: 10.5,
    fontWeight: 600,
    lineHeight: '15px',
    color: '#ffffff',
    background: arkmeTheme.accent,
    padding: '2px 7px',
    borderRadius: 999,
  },
  darkPill: {
    fontSize: 10.5,
    fontWeight: 600,
    lineHeight: '15px',
    color: '#ffffff',
    background: 'rgba(0,0,0,0.48)',
    padding: '2px 7px',
    borderRadius: 999,
  },
  dataSourcePill: {
    position: 'absolute',
    left: 8,
    bottom: 8,
    maxWidth: 'calc(100% - 16px)',
    display: 'inline-flex',
    alignItems: 'center',
    gap: 4,
    padding: '3px 8px',
    borderRadius: 999,
    border: 0,
    background: 'rgba(0,0,0,0.56)',
    color: 'rgba(255,255,255,0.95)',
    fontSize: 10.5,
    fontWeight: 500,
    cursor: 'pointer',
  },
  dataSourcePillText: {
    overflow: 'hidden',
    textOverflow: 'ellipsis',
    whiteSpace: 'nowrap',
  },
  dataSourcePanel: {
    padding: '8px 10px',
    borderRadius: 8,
    border: `1px solid ${arkmeTheme.borderSoft}`,
    background: arkmeTheme.subtle,
    display: 'flex',
    flexDirection: 'column',
    gap: 6,
    fontSize: 11.5,
  },
  dataSourcePanelTitle: {
    color: arkmeTheme.secondary,
    fontWeight: 600,
    fontSize: 11,
  },
  dataSourceList: {
    display: 'flex',
    flexDirection: 'column',
    gap: 4,
  },
  dataSourceRow: {
    display: 'flex',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 8,
  },
  identityRow: {
    display: 'flex',
    alignItems: 'center',
    gap: 9,
    minWidth: 0,
  },
  identityHitArea: {
    display: 'flex',
    alignItems: 'center',
    gap: 9,
    flex: '1 1 auto',
    minWidth: 0,
    padding: 0,
    border: 0,
    background: 'transparent',
    cursor: 'pointer',
    textAlign: 'left',
  },
  identityMeta: {
    display: 'flex',
    flexDirection: 'column',
    gap: 2,
    minWidth: 0,
    flex: '1 1 auto',
  },
  identityTitle: {
    fontSize: 14,
    fontWeight: 600,
    lineHeight: '19px',
    color: arkmeTheme.text,
    overflow: 'hidden',
    textOverflow: 'ellipsis',
    whiteSpace: 'nowrap',
  },
  identityHook: {
    fontSize: 12,
    lineHeight: '17px',
    color: arkmeTheme.secondary,
    display: '-webkit-box',
    WebkitBoxOrient: 'vertical',
    WebkitLineClamp: 2,
    overflow: 'hidden',
  },
  worldCtaBtn: {
    flex: 'none',
    display: 'inline-flex',
    alignItems: 'center',
    gap: 5,
    padding: '7px 14px',
    borderRadius: 999,
    border: 0,
    background: arkmeTheme.accent,
    color: '#ffffff',
    fontSize: 12.5,
    fontWeight: 600,
    cursor: 'pointer',
    whiteSpace: 'nowrap',
  },
  chatFooter: {
    display: 'flex',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 8,
    paddingTop: 2,
  },
  chatFooterLeft: {
    display: 'flex',
    alignItems: 'center',
    minWidth: 0,
  },
  chatFooterActions: {
    display: 'flex',
    alignItems: 'center',
    gap: 6,
    flex: 'none',
  },
  chatDetailBtn: {
    display: 'inline-flex',
    alignItems: 'center',
    gap: 2,
    padding: '4px 6px',
    border: 0,
    borderRadius: 6,
    background: 'transparent',
    color: arkmeTheme.secondary,
    fontSize: 12,
    cursor: 'pointer',
  },
  chatCtaBtn: {
    display: 'inline-flex',
    alignItems: 'center',
    gap: 4,
    padding: '4px 11px',
    borderRadius: 999,
    border: 0,
    background: arkmeTheme.accent,
    color: '#ffffff',
    fontSize: 11.5,
    fontWeight: 600,
    cursor: 'pointer',
    whiteSpace: 'nowrap',
  },
  restrictedNotice: {
    flex: 'none',
    display: 'inline-flex',
    alignItems: 'center',
    gap: 4,
    padding: '5px 10px',
    borderRadius: 999,
    background: arkmeTheme.subtle,
    color: arkmeTheme.secondary,
    fontSize: 11.5,
    fontWeight: 600,
    whiteSpace: 'nowrap',
  },
} satisfies Record<string, CSSProperties>
