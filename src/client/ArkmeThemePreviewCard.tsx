// PARITY_SPEC: docs/feature-parity/unified-market-desktop.md (跨端对齐必读：桌面端统一市集、4类作品回流与老DSH插件强隔离)
import { ArrowCounterClockwise } from '@phosphor-icons/react/dist/icons/ArrowCounterClockwise'
import { Check } from '@phosphor-icons/react/dist/icons/Check'
import { Copy } from '@phosphor-icons/react/dist/icons/Copy'
import { Globe } from '@phosphor-icons/react/dist/icons/Globe'
import { Moon } from '@phosphor-icons/react/dist/icons/Moon'
import { ShareNetwork } from '@phosphor-icons/react/dist/icons/ShareNetwork'
import { SlidersHorizontal } from '@phosphor-icons/react/dist/icons/SlidersHorizontal'
import { Sparkle } from '@phosphor-icons/react/dist/icons/Sparkle'
import { Sun } from '@phosphor-icons/react/dist/icons/Sun'
import { X } from '@phosphor-icons/react/dist/icons/X'
import { useEffect, useMemo, useState, useSyncExternalStore, type CSSProperties } from 'react'
import {
  APPEARANCE_THEME_CLIENT_ACTION_KIND,
  appearanceThemeFeatureTags,
  deriveAppearanceSurfaces,
  detectMessageCardShape,
  evaluateAppearanceThemePolicy,
  formatAppearanceThemeShareMessage,
  gradientToCss,
  mixHex,
  parseAppearanceThemeImportInput,
  validateAppearanceTheme,
  validateMessageCardLayout,
  wallpaperSvgDataUri,
  type AppearanceTheme,
  type MessageCardLayout,
} from '../appearance-theme.js'
import type {
  ArkmeAppearanceThemeShareDetail,
  ArkmeAppearanceThemeShareLink,
} from '../types.js'
import { callArkme } from './api.js'
import {
  arkmeAppearanceThemeStore,
  useArkmeAppearanceTheme,
  type StoredArkoThemePreview,
} from './appearance-theme-store.js'
import { arkmeAuthStore } from './auth-store.js'
import { arkmeTheme } from './arkme-theme.js'
import { arkmeChatDirectory } from './chat-directory-store.js'
import { tr, useArkmeLocale } from './locale.js'
import { arkmeUi } from './ui-controller.js'

const inflightActionUids = new Set<string>()

/**
 * Automatically handles Arko's deferred `client.appearance.theme_preview.v1` action:
 * validates the proposed theme locally, caches the preview card for the assistant message,
 * and reports the structured summary + contrast adjustments back to `/api/v1/agent/runs/client-action/result`.
 */
export async function handleArkoAppearanceClientAction(input: {
  sessionId: number
  assistantMsgId: number
  runUid: string
  clientAction: Record<string, unknown>
}): Promise<boolean> {
  const kind = typeof input.clientAction.kind === 'string' ? input.clientAction.kind : ''
  if (kind !== APPEARANCE_THEME_CLIENT_ACTION_KIND) return false
  const actionUid = typeof input.clientAction.action_uid === 'string' ? input.clientAction.action_uid.trim() : ''
  const toolCallId = typeof input.clientAction.tool_call_id === 'string' ? input.clientAction.tool_call_id.trim() : ''
  const toolName = typeof input.clientAction.tool_name === 'string' ? input.clientAction.tool_name.trim() : 'propose_appearance_theme'
  if (!actionUid || !toolCallId) return false
  if (arkmeAppearanceThemeStore.hasReportedAction(actionUid) || inflightActionUids.has(actionUid)) return true

  inflightActionUids.add(actionUid)
  try {
    const policy = input.clientAction.policy && typeof input.clientAction.policy === 'object'
      ? (input.clientAction.policy as Record<string, unknown>)
      : {}
    const evaluated = evaluateAppearanceThemePolicy(policy)
    if (evaluated.ok) {
      arkmeAppearanceThemeStore.saveArkoPreview({
        sessionId: input.sessionId,
        assistantMsgId: input.assistantMsgId,
        actionUid,
        theme: evaluated.theme,
        ...(evaluated.cardLayout ? { cardLayout: evaluated.cardLayout } : {}),
        ...(evaluated.note ? { note: evaluated.note } : {}),
        ...(evaluated.chatUid ? { chatUid: evaluated.chatUid } : {}),
        ...(evaluated.chatName ? { chatName: evaluated.chatName } : {}),
        adjustments: evaluated.adjustments,
        createdAtMillis: Date.now(),
      })
    }

    const resultUid = crypto.randomUUID()
    const delays = [0, 1500, 3500]
    let reported = false
    for (const delayMs of delays) {
      if (delayMs > 0) await new Promise(resolve => setTimeout(resolve, delayMs))
      try {
        await callArkme('arko.client-action.submit', {
          sessionId: input.sessionId,
          assistantMsgId: input.assistantMsgId,
          runUid: input.runUid,
          actionUid,
          resultUid,
          toolCallId,
          toolName,
          clientActionKind: kind,
          clientResult: evaluated.clientResult,
        })
        reported = true
        break
      } catch {
        // Retry with bounded backoff.
      }
    }
    if (reported) arkmeAppearanceThemeStore.markActionReported(actionUid)
    return reported
  } finally {
    inflightActionUids.delete(actionUid)
  }
}

function currentDocumentIsDark(): boolean {
  if (typeof document === 'undefined') return false
  return document.body?.getAttribute('data-ds-dark-theme') === 'dark'
}

export function DesktopThemeMiniPreview({
  theme,
  cardLayout,
  mode,
  compact = false,
}: {
  theme: AppearanceTheme
  cardLayout?: MessageCardLayout
  mode: 'light' | 'dark'
  compact?: boolean
}) {
  const surfaces = useMemo(() => deriveAppearanceSurfaces(theme), [theme])
  const accent = theme.accent[mode]
  const pageBg = theme.page_gradient
    ? gradientToCss(theme.page_gradient, mode)
    : (theme.page?.[mode] ?? (mode === 'light' ? '#ffffff' : '#15171b'))
  const sidebarBg = theme.sidebar_gradient
    ? gradientToCss(theme.sidebar_gradient, mode)
    : (theme.sidebar?.[mode] ?? (mode === 'light' ? '#f6f7f9' : '#191c22'))
  const wpPattern = theme.wallpaper?.pattern ?? 'none'
  const wpBase = theme.wallpaper?.gradient
    ? gradientToCss(theme.wallpaper.gradient, mode)
    : theme.wallpaper?.base_end
    ? `linear-gradient(180deg, ${theme.wallpaper.base[mode]} 0%, ${theme.wallpaper.base_end[mode]} 100%)`
    : theme.wallpaper?.base?.[mode]
  const wpSvg = theme.wallpaper && wpPattern !== 'none'
    ? wallpaperSvgDataUri(wpPattern, theme.wallpaper.ink?.[mode] ?? mixHex(theme.wallpaper.base[mode], accent, 0.25))
    : undefined
  const canvasBg = wpSvg && wpBase ? `${wpSvg}, ${wpBase}` : wpSvg ? `${wpSvg}, ${pageBg}` : (wpBase ?? pageBg)
  const outgoingBg = theme.bubble.outgoing.fill_gradient
    ? gradientToCss(theme.bubble.outgoing.fill_gradient, mode)
    : theme.bubble.outgoing.fill[mode]
  const incomingBg = theme.bubble.incoming.fill_gradient
    ? gradientToCss(theme.bubble.incoming.fill_gradient, mode)
    : theme.bubble.incoming.fill[mode]
  const outgoingText = theme.bubble.outgoing.text?.[mode] ?? (mode === 'light' ? '#2B2B2B' : '#FFFFFF')
  const incomingText = theme.bubble.incoming.text?.[mode] ?? (mode === 'light' ? '#2B2B2B' : '#D2D2D2')
  const radius = Math.min(18, Math.max(4, theme.bubble.corner.radius))
  const shape = cardLayout ? detectMessageCardShape(cardLayout) : 'round'
  const borderRule = theme.bubble.border && theme.bubble.border.width > 0
    ? `${String(theme.bubble.border.width)}px ${theme.bubble.border.style ?? 'solid'} ${theme.bubble.border.color[mode]}`
    : 'none'
  const shadowRule = theme.bubble.shadow && theme.bubble.shadow.opacity > 0
    ? `0 ${String(theme.bubble.shadow.y)}px ${String(theme.bubble.shadow.radius * 1.5)}px rgba(0, 0, 0, ${String(theme.bubble.shadow.opacity)})`
    : 'none'
  const composerBg = theme.composer?.fill_gradient
    ? gradientToCss(theme.composer.fill_gradient, mode)
    : (theme.composer?.fill?.[mode] ?? surfaces.surface[mode])
  const composerSend = theme.composer?.send_gradient
    ? gradientToCss(theme.composer.send_gradient, mode)
    : (theme.composer?.send?.[mode] ?? accent)
  const avatarRadius = theme.list?.avatar === 'rounded' ? 5 : 999
  const isCardRows = theme.list?.rows === 'cards'
  const badgeOnAvatar = theme.list?.badge === 'avatar'
  const height = compact ? 132 : 168

  return <div
    data-arkme-theme-mini-preview={mode}
    style={{
      width: '100%',
      height,
      borderRadius: 12,
      overflow: 'hidden',
      border: `1px solid ${surfaces.border[mode]}`,
      display: 'grid',
      gridTemplateColumns: compact ? '74px minmax(0, 1fr)' : '96px minmax(0, 1fr)',
      background: pageBg,
      color: surfaces.primaryText[mode],
      boxSizing: 'border-box',
      userSelect: 'none',
    }}
  >
    {/* Mini Sidebar */}
    <div style={{
      background: sidebarBg,
      borderRight: `1px solid ${surfaces.border[mode]}`,
      padding: compact ? 6 : 8,
      display: 'flex',
      flexDirection: 'column',
      gap: theme.list?.density === 'compact' ? 4 : 6,
      overflow: 'hidden',
    }}>
      {[
        { title: 'Arko', active: true, unread: false },
        { title: '产品讨论', active: false, unread: true },
        { title: '发给自己', active: false, unread: false },
      ].map((row, idx) => (
        <div
          key={idx}
          style={{
            display: 'flex',
            alignItems: 'center',
            gap: 5,
            padding: compact ? '3px 4px' : '4px 6px',
            borderRadius: isCardRows ? 7 : 5,
            background: row.active
              ? mixHex(surfaces.page[mode], accent, mode === 'light' ? 0.14 : 0.24)
              : isCardRows ? surfaces.surface[mode] : 'transparent',
            border: isCardRows ? `1px solid ${surfaces.border[mode]}` : 'none',
            position: 'relative',
          }}
        >
          <span style={{
            width: compact ? 14 : 16,
            height: compact ? 14 : 16,
            borderRadius: avatarRadius,
            background: row.active ? accent : surfaces.chip[mode],
            flex: 'none',
            position: 'relative',
          }}>
            {row.unread && badgeOnAvatar && <span style={{
              position: 'absolute',
              top: -2,
              right: -2,
              width: 6,
              height: 6,
              borderRadius: 999,
              background: '#ff4d4f',
            }} />}
          </span>
          <span style={{
            fontSize: compact ? 9.5 : 10.5,
            fontWeight: row.active ? 600 : 500,
            color: row.active ? accent : surfaces.primaryText[mode],
            overflow: 'hidden',
            textOverflow: 'ellipsis',
            whiteSpace: 'nowrap',
            flex: 1,
          }}>
            {row.title}
          </span>
          {row.unread && !badgeOnAvatar && <span style={{
            width: 6,
            height: 6,
            borderRadius: 999,
            background: '#ff4d4f',
            flex: 'none',
          }} />}
        </div>
      ))}
    </div>

    {/* Mini Chat Workspace */}
    <div style={{
      background: canvasBg,
      padding: compact ? '8px 9px' : '10px 12px',
      display: 'flex',
      flexDirection: 'column',
      justifyContent: 'space-between',
      minWidth: 0,
    }}>
      <div style={{ display: 'flex', flexDirection: 'column', gap: compact ? 5 : 7 }}>
        <div style={{
          alignSelf: 'flex-start',
          maxWidth: '76%',
          padding: compact ? '4px 8px' : '6px 10px',
          background: incomingBg,
          color: incomingText,
          borderRadius: radius,
          border: borderRule,
          boxShadow: shadowRule,
          fontSize: compact ? 10 : 11,
          lineHeight: 1.35,
          opacity: cardLayout?.fill.opacity ?? 1,
          ...(shape === 'cut' ? { clipPath: 'polygon(6px 0, 100% 0, 100% calc(100% - 6px), calc(100% - 6px) 100%, 0 100%, 0 6px)' } : {}),
          ...(shape === 'ticket' ? { borderTop: `1px dashed ${surfaces.border[mode]}`, borderBottom: `1px dashed ${surfaces.border[mode]}` } : {}),
        }}>
          {tr('这套桌面配色柔和清爽吗？')}
        </div>
        <div style={{
          alignSelf: 'flex-end',
          maxWidth: '76%',
          padding: compact ? '4px 8px' : '6px 10px',
          background: outgoingBg,
          color: outgoingText,
          borderRadius: radius,
          border: borderRule,
          boxShadow: shadowRule,
          fontSize: compact ? 10 : 11,
          lineHeight: 1.35,
          opacity: cardLayout?.fill.opacity ?? 1,
          ...(shape === 'cut' ? { clipPath: 'polygon(6px 0, 100% 0, 100% calc(100% - 6px), calc(100% - 6px) 100%, 0 100%, 0 6px)' } : {}),
          ...(shape === 'ticket' ? { borderTop: `1px dashed ${surfaces.border[mode]}`, borderBottom: `1px dashed ${surfaces.border[mode]}` } : {}),
        }}>
          {tr('很好看，帮我再加点微光质感 ✨')}
        </div>
      </div>

      {/* Mini Composer */}
      <div style={{
        height: compact ? 22 : 26,
        borderRadius: theme.composer?.radius ? Math.min(14, Math.max(4, theme.composer.radius)) : 9,
        background: composerBg,
        border: theme.composer?.border ? borderRule : `1px solid ${surfaces.border[mode]}`,
        padding: '0 4px 0 8px',
        display: 'flex',
        alignItems: 'center',
        justifyContent: 'space-between',
        gap: 6,
      }}>
        <span style={{ fontSize: 9.5, color: surfaces.tertiaryText[mode] }}>{tr('问问 Arko…')}</span>
        <span style={{
          width: compact ? 14 : 18,
          height: compact ? 14 : 18,
          borderRadius: 999,
          background: composerSend,
          display: 'grid',
          placeItems: 'center',
          color: '#fff',
          fontSize: 9,
          fontWeight: 700,
        }}>↑</span>
      </div>
    </div>
  </div>
}

const cardStyles: Record<string, CSSProperties> = {
  card: {
    marginTop: 8,
    padding: '12px 14px',
    borderRadius: 14,
    border: `1px solid ${arkmeTheme.border}`,
    background: arkmeTheme.elevated,
    display: 'flex',
    flexDirection: 'column',
    gap: 10,
    maxWidth: 460,
    boxShadow: '0 4px 16px rgba(23, 25, 28, .06)',
  },
  header: {
    display: 'flex',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 8,
  },
  titleRow: {
    display: 'flex',
    alignItems: 'center',
    gap: 6,
    minWidth: 0,
    flexWrap: 'wrap',
  },
  title: {
    fontSize: 13.5,
    fontWeight: 650,
    color: arkmeTheme.text,
  },
  pill: {
    fontSize: 10.5,
    fontWeight: 600,
    padding: '1px 6px',
    borderRadius: 999,
    background: 'color-mix(in srgb, #20c66a 14%, transparent)',
    color: '#189c52',
  },
  scopePill: {
    fontSize: 10.5,
    fontWeight: 600,
    padding: '1px 6px',
    borderRadius: 999,
    background: 'color-mix(in srgb, #5686fe 14%, transparent)',
    color: '#4a75e8',
  },
  modeSwitch: {
    display: 'inline-flex',
    alignItems: 'center',
    padding: 2,
    borderRadius: 8,
    background: arkmeTheme.input,
    border: `1px solid ${arkmeTheme.borderSoft}`,
    gap: 2,
    flex: 'none',
  },
  modeBtn: {
    display: 'inline-flex',
    alignItems: 'center',
    gap: 3,
    height: 22,
    padding: '0 7px',
    border: 0,
    borderRadius: 6,
    background: 'transparent',
    color: arkmeTheme.secondary,
    fontFamily: 'inherit',
    fontSize: 11,
    cursor: 'pointer',
  },
  modeBtnActive: {
    background: arkmeTheme.elevated,
    color: arkmeTheme.text,
    fontWeight: 600,
    boxShadow: '0 1px 3px rgba(0,0,0,.08)',
  },
  metaRow: {
    display: 'flex',
    alignItems: 'center',
    flexWrap: 'wrap',
    gap: 6,
    fontSize: 11.5,
    color: arkmeTheme.secondary,
  },
  tag: {
    padding: '2px 7px',
    borderRadius: 6,
    background: arkmeTheme.input,
    fontSize: 11,
    color: arkmeTheme.secondary,
  },
  actions: {
    display: 'flex',
    alignItems: 'center',
    flexWrap: 'wrap',
    gap: 6,
  },
  primaryBtn: {
    display: 'inline-flex',
    alignItems: 'center',
    gap: 5,
    height: 30,
    padding: '0 12px',
    border: 0,
    borderRadius: 8,
    background: arkmeTheme.primaryAction,
    color: arkmeTheme.onPrimaryAction,
    fontFamily: 'inherit',
    fontSize: 12,
    fontWeight: 600,
    cursor: 'pointer',
  },
  secondaryBtn: {
    display: 'inline-flex',
    alignItems: 'center',
    gap: 5,
    height: 30,
    padding: '0 10px',
    border: `1px solid ${arkmeTheme.border}`,
    borderRadius: 8,
    background: arkmeTheme.input,
    color: arkmeTheme.text,
    fontFamily: 'inherit',
    fontSize: 12,
    cursor: 'pointer',
  },
}

export function ArkmeArkoThemePreviewCard({
  preview,
  onRetune,
  onOpenSettingsEditor,
  onShare,
}: {
  preview: StoredArkoThemePreview
  onRetune?(prompt: string): void
  onOpenSettingsEditor?(theme: AppearanceTheme): void
  onShare?(theme: AppearanceTheme, cardLayout?: MessageCardLayout): void
}) {
  useArkmeLocale()
  const storeSnap = useArkmeAppearanceTheme()
  const [previewMode, setPreviewMode] = useState<'light' | 'dark'>(() => (currentDocumentIsDark() ? 'dark' : 'light'))
  const applied = arkmeAppearanceThemeStore.isThemeApplied(preview.theme, preview.chatUid)
  const tags = useMemo(() => appearanceThemeFeatureTags(preview.theme, preview.cardLayout), [preview.theme, preview.cardLayout])
  void storeSnap

  return <section
    data-arkme-owned="arko-theme-preview-card"
    data-arkme-theme-name={preview.theme.name}
    style={cardStyles.card}
  >
    <div style={cardStyles.header}>
      <div style={cardStyles.titleRow}>
        <Sparkle size={14} weight="fill" color="#5686fe" aria-hidden />
        <span style={cardStyles.title}>{preview.theme.name}</span>
        {preview.chatUid && <span style={cardStyles.scopePill}>{tr('仅「{v0}」', { v0: preview.chatName || preview.chatUid })}</span>}
        {applied && <span style={cardStyles.pill}>{tr('使用中')}</span>}
      </div>
      <div style={cardStyles.modeSwitch} role="group" aria-label={tr('主题预览模式')}>
        <button
          type="button"
          style={{ ...cardStyles.modeBtn, ...(previewMode === 'light' ? cardStyles.modeBtnActive : {}) }}
          onClick={() => { setPreviewMode('light') }}
        >
          <Sun size={12} aria-hidden />
          <span>{tr('浅色')}</span>
        </button>
        <button
          type="button"
          style={{ ...cardStyles.modeBtn, ...(previewMode === 'dark' ? cardStyles.modeBtnActive : {}) }}
          onClick={() => { setPreviewMode('dark') }}
        >
          <Moon size={12} aria-hidden />
          <span>{tr('深色')}</span>
        </button>
      </div>
    </div>

    <DesktopThemeMiniPreview
      theme={preview.theme}
      {...(preview.cardLayout ? { cardLayout: preview.cardLayout } : {})}
      mode={previewMode}
    />

    {preview.note && <div style={{ fontSize: 12, color: arkmeTheme.secondary, lineHeight: '18px' }}>{preview.note}</div>}

    <div style={cardStyles.metaRow}>
      {tags.map(tag => <span key={tag} style={cardStyles.tag}>{tr(tag)}</span>)}
      {preview.adjustments.length > 0 && (
        <span style={{ fontSize: 11, color: '#d97706' }}>
          {tr('已自动调整 {v0} 处颜色，保证看得清', { v0: String(preview.adjustments.length) })}
        </span>
      )}
    </div>

    <div style={cardStyles.actions}>
      {!applied ? <button
        type="button"
        data-arkme-theme-apply="true"
        style={cardStyles.primaryBtn}
        onClick={() => {
          if (preview.chatUid) {
            arkmeAppearanceThemeStore.applyChatTheme(preview.chatUid, preview.theme, preview.chatName)
          } else {
            arkmeAppearanceThemeStore.applyTheme(preview.theme, preview.cardLayout ? { cardLayout: preview.cardLayout } : undefined)
          }
        }}
      >
        <Check size={13} weight="bold" aria-hidden />
        <span>{preview.chatUid ? tr('应用到「{v0}」', { v0: preview.chatName || tr('此对话') }) : tr('应用主题')}</span>
      </button> : storeSnap.undoSlot && <button
        type="button"
        data-arkme-theme-undo="true"
        style={cardStyles.secondaryBtn}
        onClick={() => { arkmeAppearanceThemeStore.undo() }}
      >
        <ArrowCounterClockwise size={13} aria-hidden />
        <span>{tr('撤销更改')}</span>
      </button>}

      {preview.chatUid && <button
        type="button"
        style={cardStyles.secondaryBtn}
        onClick={() => {
          arkmeAppearanceThemeStore.applyTheme(preview.theme, { clearChatOverride: preview.chatUid! })
        }}
      >
        <span>{tr('改为应用到全部对话')}</span>
      </button>}

      {onRetune && <button
        type="button"
        data-arkme-theme-retune="true"
        style={cardStyles.secondaryBtn}
        onClick={() => { onRetune(`把「${preview.theme.name}」再调一下：`) }}
      >
        <span>{tr('再调调')}</span>
      </button>}

      {!preview.chatUid && onOpenSettingsEditor && <button
        type="button"
        data-arkme-theme-edit="true"
        style={cardStyles.secondaryBtn}
        onClick={() => { onOpenSettingsEditor(preview.theme) }}
      >
        <SlidersHorizontal size={13} aria-hidden />
        <span>{tr('在设置里微调')}</span>
      </button>}

      {onShare && <button
        type="button"
        data-arkme-theme-share="true"
        style={cardStyles.secondaryBtn}
        onClick={() => { onShare(preview.theme, preview.cardLayout) }}
      >
        <ShareNetwork size={13} aria-hidden />
        <span>{tr('分享')}</span>
      </button>}
    </div>
  </section>
}

export function ArkmeThemeShareCard({
  sid,
  onOpenSettingsEditor,
}: {
  sid: string
  onOpenSettingsEditor?(theme: AppearanceTheme): void
}) {
  useArkmeLocale()
  useArkmeAppearanceTheme()
  const [detail, setDetail] = useState<{
    theme: AppearanceTheme
    cardLayout?: MessageCardLayout
    senderName?: string
  }>()
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState('')
  const [mode, setMode] = useState<'light' | 'dark'>(() => (currentDocumentIsDark() ? 'dark' : 'light'))

  useEffect(() => {
    let alive = true
    setLoading(true)
    setError('')
    void callArkme<ArkmeAppearanceThemeShareDetail>('appearance.theme.share.resolve', { sid }).then(result => {
      if (!alive) return
      const validated = validateAppearanceTheme(result.theme)
      const cardLayout = result.cardLayout ? validateMessageCardLayout(result.cardLayout) : undefined
      setDetail({
        theme: validated.theme,
        ...(cardLayout ? { cardLayout } : {}),
        ...(result.senderDisplayName ? { senderName: result.senderDisplayName } : {}),
      })
    }).catch(caught => {
      if (!alive) return
      setError(caught instanceof Error ? caught.message : tr('无法读取分享的主题'))
    }).finally(() => {
      if (alive) setLoading(false)
    })
    return () => { alive = false }
  }, [sid])

  if (loading) {
    return <div style={{ ...cardStyles.card, maxWidth: 360, fontSize: 12, color: arkmeTheme.secondary }}>
      {tr('正在加载分享的主题预览…')}
    </div>
  }
  if (error || !detail) {
    return <div style={{ ...cardStyles.card, maxWidth: 360, fontSize: 12, color: arkmeTheme.secondary }}>
      {error || tr('主题分享不可用')}
    </div>
  }

  const applied = arkmeAppearanceThemeStore.isThemeApplied(detail.theme)
  return <section data-arkme-owned="theme-share-card" style={{ ...cardStyles.card, maxWidth: 380 }}>
    <div style={cardStyles.header}>
      <div style={cardStyles.titleRow}>
        <Sparkle size={14} weight="fill" color="#5686fe" aria-hidden />
        <span style={cardStyles.title}>{detail.theme.name}</span>
        {detail.senderName && <span style={{ fontSize: 11, color: arkmeTheme.tertiary }}>{tr('来自 {v0}', { v0: detail.senderName })}</span>}
        {applied && <span style={cardStyles.pill}>{tr('使用中')}</span>}
      </div>
      <div style={cardStyles.modeSwitch}>
        <button type="button" style={{ ...cardStyles.modeBtn, ...(mode === 'light' ? cardStyles.modeBtnActive : {}) }} onClick={() => setMode('light')}><Sun size={11} /></button>
        <button type="button" style={{ ...cardStyles.modeBtn, ...(mode === 'dark' ? cardStyles.modeBtnActive : {}) }} onClick={() => setMode('dark')}><Moon size={11} /></button>
      </div>
    </div>
    <DesktopThemeMiniPreview theme={detail.theme} {...(detail.cardLayout ? { cardLayout: detail.cardLayout } : {})} mode={mode} compact />
    <div style={cardStyles.actions}>
      {!applied ? <button
        type="button"
        style={cardStyles.primaryBtn}
        onClick={() => {
          arkmeAppearanceThemeStore.applyTheme(detail.theme, detail.cardLayout ? { cardLayout: detail.cardLayout } : undefined)
        }}
      >
        <Check size={13} weight="bold" aria-hidden />
        <span>{tr('一键应用')}</span>
      </button> : <button
        type="button"
        style={cardStyles.secondaryBtn}
        onClick={() => { arkmeAppearanceThemeStore.undo() }}
      >
        <ArrowCounterClockwise size={13} aria-hidden />
        <span>{tr('撤销更改')}</span>
      </button>}
      {onOpenSettingsEditor && <button
        type="button"
        style={cardStyles.secondaryBtn}
        onClick={() => { onOpenSettingsEditor(detail.theme) }}
      >
        <SlidersHorizontal size={13} aria-hidden />
        <span>{tr('微调')}</span>
      </button>}
    </div>
  </section>
}

export function ArkmeThemeShareDialog({
  theme,
  cardLayout,
  onClose,
  onPublishedToMarket,
}: {
  theme: AppearanceTheme
  cardLayout?: MessageCardLayout
  onClose(): void
  onPublishedToMarket?(result: { recordUid?: string; shareSid: string; name: string }): void
}) {
  useArkmeLocale()
  const [link, setLink] = useState<ArkmeAppearanceThemeShareLink>()
  const [busy, setBusy] = useState(false)
  const [publishing, setPublishing] = useState(false)
  const [caption, setCaption] = useState('')
  const [statusMessage, setStatusMessage] = useState('')
  const [error, setError] = useState('')
  const [importInput, setImportInput] = useState('')
  const [importing, setImporting] = useState(false)
  const [sendingToChat, setSendingToChat] = useState(false)
  const auth = useSyncExternalStore(arkmeAuthStore.subscribe, arkmeAuthStore.getSnapshot, arkmeAuthStore.getSnapshot).auth
  const accountKey = auth?.userId !== undefined ? `${auth.environment}:${String(auth.userId)}` : undefined
  const conversations = useSyncExternalStore(
    arkmeChatDirectory.subscribe,
    arkmeChatDirectory.getConversationSnapshot,
    arkmeChatDirectory.getConversationSnapshot,
  )
  const shareChats = useMemo(() => {
    const scopeMatches = !accountKey || conversations.accountScope === accountKey
    if (!scopeMatches) return []
    return conversations.directory.sources
      .filter(source => source.kind === 'private_chat' || source.kind === 'group_chat')
      .map(source => ({
        sourceRef: source.sourceRef,
        displayName: source.displayName || source.sourceRef,
        kind: source.kind,
      }))
  }, [accountKey, conversations.accountScope, conversations.directory.sources])
  const [selectedChatRef, setSelectedChatRef] = useState('')
  const activeChatRef = shareChats.some(chat => chat.sourceRef === selectedChatRef)
    ? selectedChatRef
    : (shareChats[0]?.sourceRef ?? '')

  const sendThemeToChat = async () => {
    const target = shareChats.find(chat => chat.sourceRef === activeChatRef)
    if (!target || sendingToChat) return
    setSendingToChat(true)
    setError('')
    setStatusMessage('')
    try {
      const created = await ensureShareLink()
      const msg = formatAppearanceThemeShareMessage(theme.name, created.url)
      await callArkme('source.send-text', {
        sourceRef: target.sourceRef,
        textContent: msg,
        ...(auth?.userId !== undefined ? { expectedUserId: auth.userId } : {}),
      })
      setStatusMessage(tr('已将主题卡片发送到「{v0}」', { v0: target.displayName }))
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : tr('发送主题到聊天失败'))
    } finally {
      setSendingToChat(false)
    }
  }

  const ensureShareLink = async (): Promise<ArkmeAppearanceThemeShareLink> => {
    if (link) return link
    setBusy(true)
    setError('')
    try {
      const created = await callArkme<ArkmeAppearanceThemeShareLink>('appearance.theme.share.create', {
        theme: theme as unknown as Record<string, unknown>,
        ...(cardLayout ? { cardLayout: cardLayout as unknown as Record<string, unknown> } : {}),
      })
      setLink(created)
      return created
    } finally {
      setBusy(false)
    }
  }

  const copyPlainUrl = async () => {
    try {
      const created = await ensureShareLink()
      await navigator.clipboard?.writeText(created.url)
      setStatusMessage(tr('已复制分享链接：{v0}', { v0: created.url }))
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : tr('生成分享链接失败'))
    }
  }

  const copyChatCardText = async () => {
    try {
      const created = await ensureShareLink()
      const msg = formatAppearanceThemeShareMessage(theme.name, created.url)
      await navigator.clipboard?.writeText(msg)
      setStatusMessage(tr('已复制主题卡片文案，可直接粘贴发送到任意群聊或私聊（iPhone 与桌面端均会渲染预览卡片）'))
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : tr('生成分享文案失败'))
    }
  }

  const publishToMarket = async () => {
    setPublishing(true)
    setError('')
    setStatusMessage('')
    try {
      const created = await ensureShareLink()
      const res = await callArkme<{ created: boolean; state: 'published' | 'pending' | 'rejected'; recordUid?: string }>('appearance.theme.market.publish', {
        shareSid: created.sid,
        name: theme.name,
        theme: theme as unknown as Record<string, unknown>,
        cardLayout: cardLayout ? (cardLayout as unknown as Record<string, unknown>) : null,
        caption,
      })
      if (res.state === 'pending') {
        setStatusMessage(tr('已提交上架到主题市场，审核通过后将在市集展示'))
      } else if (res.state === 'rejected') {
        setError(tr('主题名称或简介未通过审核，请修改后重试'))
      } else if (res.created) {
        if (onPublishedToMarket !== undefined) {
          onPublishedToMarket({
            ...(res.recordUid ? { recordUid: res.recordUid } : {}),
            shareSid: created.sid,
            name: theme.name,
          })
        } else {
          onClose()
          arkmeUi.showMarketplace({
            section: 'published',
            category: 'all',
            forceLatestSort: true,
            highlight: {
              category: 'theme',
              id: res.recordUid || created.sid,
              title: theme.name,
            },
          })
        }
      } else {
        setStatusMessage(tr('已更新主题市场内容并同步到世界'))
      }
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : tr('上架到主题市场失败'))
    } finally {
      setPublishing(false)
    }
  }

  const importFromInput = async () => {
    const sid = parseAppearanceThemeImportInput(importInput)
    if (!sid) {
      setError(tr('请输入有效的主题分享链接（如 https://jiwo.cc/s/...）或分享码'))
      return
    }
    setImporting(true)
    setError('')
    setStatusMessage('')
    try {
      const detail = await callArkme<ArkmeAppearanceThemeShareDetail>('appearance.theme.share.resolve', { sid })
      const validated = validateAppearanceTheme(detail.theme)
      const parsedLayout = detail.cardLayout ? validateMessageCardLayout(detail.cardLayout) : undefined
      arkmeAppearanceThemeStore.applyTheme(validated.theme, parsedLayout ? { cardLayout: parsedLayout } : undefined)
      setStatusMessage(tr('已导入并应用主题「{v0}」', { v0: validated.theme.name }))
      setImportInput('')
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : tr('导入主题失败'))
    } finally {
      setImporting(false)
    }
  }

  return <div
    role="dialog"
    aria-modal="true"
    aria-label={tr('分享与导入主题')}
    style={{
      position: 'fixed',
      inset: 0,
      zIndex: 1200,
      background: 'rgba(15, 18, 24, .46)',
      display: 'grid',
      placeItems: 'center',
      padding: 20,
    }}
    onClick={onClose}
  >
    <div
      style={{
        width: 'min(480px, 100%)',
        borderRadius: 16,
        border: `1px solid ${arkmeTheme.border}`,
        background: arkmeTheme.elevated,
        padding: '18px 20px',
        display: 'flex',
        flexDirection: 'column',
        gap: 12,
        boxShadow: '0 20px 50px rgba(0,0,0,.22)',
      }}
      onClick={event => event.stopPropagation()}
    >
      <div style={cardStyles.header}>
        <strong style={{ fontSize: 15 }}>{tr('分享主题「{v0}」', { v0: theme.name })}</strong>
        <button type="button" aria-label={tr('关闭')} style={{ ...cardStyles.secondaryBtn, height: 28, padding: '0 7px' }} onClick={onClose}>
          <X size={14} />
        </button>
      </div>

      <DesktopThemeMiniPreview theme={theme} {...(cardLayout ? { cardLayout } : {})} mode={currentDocumentIsDark() ? 'dark' : 'light'} compact />

      <div style={cardStyles.actions}>
        <button type="button" disabled={busy} style={cardStyles.primaryBtn} onClick={() => { void copyChatCardText() }}>
          <ShareNetwork size={13} />
          <span>{tr('复制聊天卡片文案（发给好友/群聊）')}</span>
        </button>
        <button type="button" disabled={busy} style={cardStyles.secondaryBtn} onClick={() => { void copyPlainUrl() }}>
          <Copy size={13} />
          <span>{tr('仅复制链接')}</span>
        </button>
      </div>

      {shareChats.length > 0 && <div style={{ borderTop: `1px solid ${arkmeTheme.borderSoft}`, paddingTop: 10, display: 'flex', flexDirection: 'column', gap: 6 }}>
        <div style={{ fontSize: 12, fontWeight: 600, color: arkmeTheme.text }}>{tr('直接发送到即我聊天')}</div>
        <div style={{ display: 'flex', gap: 6 }}>
          <select
            aria-label={tr('选择发送目标聊天')}
            data-arkme-share-chat-select="true"
            value={activeChatRef}
            onChange={e => setSelectedChatRef(e.target.value)}
            style={{
              flex: 1,
              height: 32,
              padding: '0 10px',
              borderRadius: 8,
              border: `1px solid ${arkmeTheme.border}`,
              background: arkmeTheme.input,
              color: arkmeTheme.text,
              font: 'inherit',
              fontSize: 12,
            }}
          >
            {shareChats.map(chat => (
              <option key={chat.sourceRef} value={chat.sourceRef}>
                {`${chat.kind === 'group_chat' ? '[群聊] ' : ''}${chat.displayName}`}
              </option>
            ))}
          </select>
          <button
            type="button"
            data-arkme-share-send-to-chat="true"
            disabled={sendingToChat || busy || !activeChatRef}
            style={cardStyles.primaryBtn}
            onClick={() => { void sendThemeToChat() }}
          >
            <ShareNetwork size={13} />
            <span>{sendingToChat ? tr('发送中…') : tr('发送卡片')}</span>
          </button>
        </div>
      </div>}

      <div style={{ borderTop: `1px solid ${arkmeTheme.borderSoft}`, paddingTop: 10, display: 'flex', flexDirection: 'column', gap: 6 }}>
        <div style={{ fontSize: 12, fontWeight: 600, color: arkmeTheme.text }}>{tr('上架到主题市场（同步到世界）')}</div>
        <div style={{ display: 'flex', gap: 6 }}>
          <input
            type="text"
            value={caption}
            onChange={e => setCaption(e.target.value)}
            placeholder={tr('选填一句设计灵感或适用场景…')}
            maxLength={500}
            style={{
              flex: 1,
              height: 32,
              padding: '0 10px',
              borderRadius: 8,
              border: `1px solid ${arkmeTheme.border}`,
              background: arkmeTheme.input,
              color: arkmeTheme.text,
              font: 'inherit',
              fontSize: 12,
            }}
          />
          <button type="button" disabled={publishing || busy} style={cardStyles.secondaryBtn} onClick={() => { void publishToMarket() }}>
            <Globe size={13} />
            <span>{publishing ? tr('上架中…') : tr('上架市场')}</span>
          </button>
        </div>
      </div>

      <div style={{ borderTop: `1px solid ${arkmeTheme.borderSoft}`, paddingTop: 10, display: 'flex', flexDirection: 'column', gap: 6 }}>
        <div style={{ fontSize: 12, fontWeight: 600, color: arkmeTheme.text }}>{tr('导入他人分享的主题链接')}</div>
        <div style={{ display: 'flex', gap: 6 }}>
          <input
            type="text"
            value={importInput}
            onChange={e => setImportInput(e.target.value)}
            placeholder={tr('粘贴 https://jiwo.cc/s/... 链接或分享码')}
            style={{
              flex: 1,
              height: 32,
              padding: '0 10px',
              borderRadius: 8,
              border: `1px solid ${arkmeTheme.border}`,
              background: arkmeTheme.input,
              color: arkmeTheme.text,
              font: 'inherit',
              fontSize: 12,
            }}
          />
          <button type="button" disabled={importing} style={cardStyles.secondaryBtn} onClick={() => { void importFromInput() }}>
            <span>{importing ? tr('导入中…') : tr('导入应用')}</span>
          </button>
        </div>
      </div>

      {statusMessage && <div style={{ fontSize: 12, color: '#189c52', lineHeight: '18px' }}>{statusMessage}</div>}
      {error && <div style={{ fontSize: 12, color: '#d93a40', lineHeight: '18px' }}>{error}</div>}
    </div>
  </div>
}
