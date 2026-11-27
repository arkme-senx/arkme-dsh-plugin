import { useEffect, useSyncExternalStore } from 'react'
import {
  APPEARANCE_FONTS,
  APPEARANCE_PRESETS,
  DEFAULT_APPEARANCE_THEME,
  detectMessageCardPreset,
  detectMessageCardShape,
  deriveAppearanceSurfaces,
  gradientToCss,
  messageCardLayoutFromPreset,
  mixHex,
  validateAppearanceTheme,
  validateMessageCardLayout,
  wallpaperSvgDataUri,
  type AppearanceTheme,
  type AppearanceThemeAdjustment,
  type MessageCardLayout,
} from '../appearance-theme.js'

const DESKTOP_DEFAULT_CARD_LAYOUT: MessageCardLayout = messageCardLayoutFromPreset('classic')

export type DesktopFontScale = 'small' | 'standard' | 'large' | 'xlarge'
export type DesktopLayoutComfort = 'compact' | 'standard' | 'spacious'

export interface DesktopAppearanceExtras {
  fontScale: DesktopFontScale
  layoutComfort: DesktopLayoutComfort
}

export interface StoredArkoThemePreview {
  readonly key: string
  readonly sessionId: number
  readonly assistantMsgId: number
  readonly actionUid: string
  readonly theme: AppearanceTheme
  readonly cardLayout?: MessageCardLayout
  readonly note?: string
  readonly chatUid?: string
  readonly chatName?: string
  readonly adjustments: readonly AppearanceThemeAdjustment[]
  readonly createdAtMillis: number
}

export interface ChatThemeOverride {
  readonly chatUid: string
  readonly chatName?: string
  readonly theme: AppearanceTheme
}

export interface AppearanceUndoSlot {
  readonly theme: AppearanceTheme
  readonly cardLayout: MessageCardLayout
  readonly chatUid?: string
}

export interface AppearanceThemeSnapshot {
  readonly accountKey: string
  readonly theme: AppearanceTheme
  readonly presetToken: string | undefined
  readonly cardLayout: MessageCardLayout
  readonly extras: DesktopAppearanceExtras
  readonly chatOverrides: Readonly<Record<string, ChatThemeOverride>>
  readonly activeChatUid: string | undefined
  readonly undoSlot: AppearanceUndoSlot | undefined
  readonly previews: Readonly<Record<string, StoredArkoThemePreview>>
  readonly reportedActionUids: readonly string[]
  readonly pendingCustomizeTheme: AppearanceTheme | undefined
}

const DEFAULT_EXTRAS: DesktopAppearanceExtras = Object.freeze({
  fontScale: 'standard',
  layoutComfort: 'standard',
})

const STYLE_ELEMENT_ATTR = 'data-arkme-appearance-theme'
const MAX_STORED_PREVIEWS = 200
const MAX_REPORTED_ACTIONS = 200

function storageKey(prefix: string, accountKey: string): string {
  return `arkme.appearance.${prefix}.v1.${accountKey || 'guest'}`
}

function safeReadJson<T>(key: string): T | undefined {
  if (typeof window === 'undefined') return undefined
  try {
    const raw = window.localStorage.getItem(key)
    if (!raw) return undefined
    return JSON.parse(raw) as T
  } catch {
    return undefined
  }
}

function safeWriteJson(key: string, value: unknown): void {
  if (typeof window === 'undefined') return
  try {
    if (value === undefined) window.localStorage.removeItem(key)
    else window.localStorage.setItem(key, JSON.stringify(value))
  } catch { /* ignore storage quota errors */ }
}

function fontScaleMultiplier(scale: DesktopFontScale): number {
  if (scale === 'small') return 0.92
  if (scale === 'large') return 1.08
  if (scale === 'xlarge') return 1.16
  return 1
}

function resolveFontCss(family: string | undefined): string {
  const match = APPEARANCE_FONTS.find(item => item.family === family)
  return (match ?? APPEARANCE_FONTS[0]!).cssFamily
}

const CANONICAL_PRESET_JSON = APPEARANCE_PRESETS.map(preset => ({
  token: preset.token,
  json: JSON.stringify(validateAppearanceTheme(preset.theme).theme),
}))

function detectPresetToken(theme: AppearanceTheme): string | undefined {
  const targetJson = JSON.stringify(validateAppearanceTheme(theme).theme)
  for (const preset of CANONICAL_PRESET_JSON) {
    if (preset.json === targetJson) return preset.token
  }
  return undefined
}

function isCustomThemeActive(theme: AppearanceTheme, cardLayout: MessageCardLayout, extras: DesktopAppearanceExtras): boolean {
  const isDefaultTheme = JSON.stringify(theme) === JSON.stringify(DEFAULT_APPEARANCE_THEME)
  const isDefaultLayout = JSON.stringify(cardLayout) === JSON.stringify(DESKTOP_DEFAULT_CARD_LAYOUT)
  const isDefaultExtras = extras.fontScale === 'standard' && extras.layoutComfort === 'standard'
  return !(isDefaultTheme && isDefaultLayout && isDefaultExtras)
}

function borderCss(
  border: AppearanceTheme['bubble']['border'],
  mode: 'light' | 'dark',
): string {
  if (!border || border.width <= 0) return 'none'
  return `${String(border.width)}px ${border.style ?? 'solid'} ${border.color[mode]}`
}

function shadowCss(shadow: AppearanceTheme['bubble']['shadow']): string {
  if (!shadow || shadow.opacity <= 0) return 'none'
  return `0 ${String(shadow.y)}px ${String(shadow.radius * 2)}px rgba(0, 0, 0, ${String(shadow.opacity)})`
}

function buildModeCssVars(
  theme: AppearanceTheme,
  cardLayout: MessageCardLayout,
  extras: DesktopAppearanceExtras,
  mode: 'light' | 'dark',
): string {
  const surfaces = deriveAppearanceSurfaces(theme)
  const accent = theme.accent[mode]
  const accentSoft = mode === 'light'
    ? mixHex(surfaces.page.light, accent, 0.12)
    : mixHex(surfaces.page.dark, accent, 0.22)
  const pageBg = theme.page_gradient
    ? gradientToCss(theme.page_gradient, mode)
    : (theme.page?.[mode] ?? (mode === 'light' ? '#ffffff' : '#15171b'))
  const surfaceBg = theme.page
    ? surfaces.surface[mode]
    : (mode === 'light' ? '#ffffff' : '#1e222a')
  const layer1 = theme.page
    ? mixHex(surfaces.page[mode], surfaces.primaryText[mode], mode === 'light' ? 0.03 : 0.05)
    : (mode === 'light' ? '#f8f9fa' : '#1b1e24')
  const layer2 = theme.page
    ? mixHex(surfaces.page[mode], surfaces.primaryText[mode], mode === 'light' ? 0.055 : 0.08)
    : (mode === 'light' ? '#f3f4f6' : '#232730')
  const sidebarBg = theme.sidebar_gradient
    ? gradientToCss(theme.sidebar_gradient, mode)
    : (theme.sidebar?.[mode] ?? (theme.page ? layer1 : (mode === 'light' ? '#f6f7f9' : '#191c22')))
  const sidebarSolid = theme.sidebar?.[mode] ?? (theme.page ? layer1 : (mode === 'light' ? '#f6f7f9' : '#191c22'))
  const outgoingBg = theme.bubble.outgoing.fill_gradient
    ? gradientToCss(theme.bubble.outgoing.fill_gradient, mode)
    : theme.bubble.outgoing.fill[mode]
  const incomingBg = theme.bubble.incoming.fill_gradient
    ? gradientToCss(theme.bubble.incoming.fill_gradient, mode)
    : theme.bubble.incoming.fill[mode]
  const outgoingText = theme.bubble.outgoing.text?.[mode] ?? (mode === 'light' ? '#2B2B2B' : '#FFFFFF')
  const incomingText = theme.bubble.incoming.text?.[mode] ?? (mode === 'light' ? '#2B2B2B' : '#D2D2D2')
  const outgoingLink = theme.bubble.outgoing.link?.[mode] ?? accent
  const incomingLink = theme.bubble.incoming.link?.[mode] ?? accent
  const composerBg = theme.composer?.fill_gradient
    ? gradientToCss(theme.composer.fill_gradient, mode)
    : (theme.composer?.fill?.[mode] ?? (theme.page ? surfaceBg : (mode === 'light' ? '#f5f6f8' : '#20242c')))
  const composerText = theme.composer?.text?.[mode] ?? surfaces.primaryText[mode]
  const composerSend = theme.composer?.send_gradient
    ? gradientToCss(theme.composer.send_gradient, mode)
    : (theme.composer?.send?.[mode] ?? accent)
  const composerRadius = theme.composer?.radius ?? Math.max(10, Math.min(20, theme.bubble.corner.radius + 4))
  const composerBorder = theme.composer?.border !== undefined
    ? borderCss(theme.composer.border, mode)
    : `1px solid ${surfaces.border[mode]}`
  const wpPattern = theme.wallpaper?.pattern ?? 'none'
  const wpBase = theme.wallpaper?.gradient
    ? gradientToCss(theme.wallpaper.gradient, mode)
    : theme.wallpaper?.base_end
    ? `linear-gradient(180deg, ${theme.wallpaper.base[mode]} 0%, ${theme.wallpaper.base_end[mode]} 100%)`
    : theme.wallpaper?.base?.[mode]
  const wpSvg = theme.wallpaper && wpPattern !== 'none'
    ? wallpaperSvgDataUri(wpPattern, theme.wallpaper.ink?.[mode] ?? mixHex(theme.wallpaper.base[mode], accent, 0.25))
    : undefined
  const chatCanvasBg = wpSvg && wpBase
    ? `${wpSvg}, ${wpBase}`
    : wpSvg
    ? `${wpSvg}, ${pageBg}`
    : (wpBase ?? pageBg)
  const fontCss = resolveFontCss(theme.font)
  const scale = fontScaleMultiplier(extras.fontScale)
  const radius = theme.bubble.corner.radius
  const shape = detectMessageCardShape(cardLayout)
  const bubbleBorder = borderCss(theme.bubble.border, mode)
  const bubbleShadow = shadowCss(theme.bubble.shadow)
  const worldCardSolidBg = theme.world_card?.fill?.[mode] ?? surfaceBg
  const worldCardBg = theme.world_card?.fill_gradient
    ? gradientToCss(theme.world_card.fill_gradient, mode)
    : worldCardSolidBg
  const worldCardText = theme.world_card?.text?.[mode] ?? surfaces.primaryText[mode]
  const worldCardSecondary = mixHex(worldCardText, worldCardSolidBg, 0.28)
  const worldCardRadius = theme.world_card?.radius ?? 14
  const worldCardMediaRadius = theme.world_card?.media_radius ?? 10
  const worldCardBorder = theme.world_card?.border === false
    ? 'none'
    : theme.world_card?.border
    ? borderCss(theme.world_card.border, mode)
    : `1px solid ${surfaces.border[mode]}`
  const worldCardShadow = theme.world_card?.shadow === false
    ? 'none'
    : theme.world_card?.shadow
    ? shadowCss(theme.world_card.shadow)
    : 'none'

  return `
  --arkme-page: ${surfaces.page[mode]};
  --arkme-surface: ${surfaces.surface[mode]};
  --arkme-primary-text: ${surfaces.primaryText[mode]};
  --arkme-secondary-text: ${surfaces.secondaryText[mode]};
  --arkme-tertiary-text: ${surfaces.tertiaryText[mode]};
  --arkme-chip: ${surfaces.chip[mode]};
  --arkme-border: ${surfaces.border[mode]};
  --arkme-accent: ${accent};
  --arkme-corner-radius: ${String(radius)}px;
  --arkme-theme-page-bg: ${pageBg};
  --arkme-theme-chat-canvas-bg: ${chatCanvasBg};
  --arkme-theme-sidebar-bg: ${sidebarBg};
  --arkme-theme-outgoing-bg: ${outgoingBg};
  --arkme-theme-outgoing-text: ${outgoingText};
  --arkme-theme-outgoing-link: ${outgoingLink};
  --arkme-theme-incoming-bg: ${incomingBg};
  --arkme-theme-incoming-text: ${incomingText};
  --arkme-theme-incoming-link: ${incomingLink};
  --arkme-theme-bubble-radius: ${String(radius)}px;
  --arkme-theme-bubble-border: ${bubbleBorder};
  --arkme-theme-bubble-shadow: ${bubbleShadow};
  --arkme-theme-bubble-opacity: ${String(cardLayout.fill.opacity)};
  --arkme-theme-composer-bg: ${composerBg};
  --arkme-theme-composer-text: ${composerText};
  --arkme-theme-composer-border: ${composerBorder};
  --arkme-theme-composer-radius: ${String(composerRadius)}px;
  --arkme-theme-composer-send: ${composerSend};
  --arkme-theme-world-card-bg: ${worldCardBg};
  --arkme-theme-world-card-text: ${worldCardText};
  --arkme-theme-world-card-secondary: ${worldCardSecondary};
  --arkme-theme-world-card-radius: ${String(worldCardRadius)}px;
  --arkme-theme-world-card-media-radius: ${String(worldCardMediaRadius)}px;
  --arkme-theme-world-card-border: ${worldCardBorder};
  --arkme-theme-world-card-shadow: ${worldCardShadow};
  --arkme-theme-font-family: ${fontCss};
  --arkme-theme-font-scale: ${String(scale)};
  --arkme-theme-card-shape: ${shape};
  --dsw-alias-state-business-primary: ${accent};
  --dsw-alias-state-business-tertiary: ${accentSoft};
  --arkme-directory-accent: ${accent};
  --arkme-chat-self-bubble: ${theme.bubble.outgoing.fill[mode]};
  --arkme-chat-other-bubble: ${theme.bubble.incoming.fill[mode]};
  ${theme.page ? `
  --dsw-alias-bg-base: ${surfaces.page[mode]};
  --dsw-alias-bg-layer-1: ${layer1};
  --dsw-alias-bg-layer-2: ${layer2};
  --dsw-alias-bg-layer-3: ${surfaceBg};
  --dsw-alias-button-elevated-fill: ${surfaceBg};
  --dsw-alias-label-primary: ${surfaces.primaryText[mode]};
  --dsw-alias-label-secondary: ${surfaces.secondaryText[mode]};
  --dsw-alias-label-tertiary: ${surfaces.tertiaryText[mode]};
  --dsw-alias-border-l2: ${surfaces.border[mode]};
  ` : ''}
  ${theme.sidebar || theme.page ? `
  --dsw-specific-sidebar-fill: ${sidebarSolid};
  ` : ''}
`
}

/**
 * Generates reactive CSS covering both light and dark modes, targeting desktop
 * three-column shell chrome, Arko Home canvas, message bubbles, wallpapers,
 * sidebar list density/avatar/cards, composer styling, and font scale.
 */
export function buildDesktopAppearanceThemeCss(
  theme: AppearanceTheme,
  cardLayout: MessageCardLayout,
  extras: DesktopAppearanceExtras,
): string {
  const lightVars = buildModeCssVars(theme, cardLayout, extras, 'light')
  const darkVars = buildModeCssVars(theme, cardLayout, extras, 'dark')
  const customActive = isCustomThemeActive(theme, cardLayout, extras)
  const listStyle = theme.list
  const densityPadding = listStyle?.density === 'compact'
    ? '6px 10px'
    : listStyle?.density === 'comfortable'
    ? '12px 12px'
    : undefined
  const avatarRadius = listStyle?.avatar === 'rounded' ? '10px' : undefined
  const shape = detectMessageCardShape(cardLayout)
  const layoutPreset = detectMessageCardPreset(cardLayout)
  const layoutAvatarSize = Math.round(cardLayout.avatar.size)
  const layoutRules = layoutPreset === 'stacked'
    ? `
[data-arkme-message-line] {
  flex-direction: column !important;
  gap: 5px !important;
}
[data-arkme-message-line="self"] {
  align-items: flex-end !important;
}
[data-arkme-message-line="other"] {
  align-items: flex-start !important;
}
[data-arkme-message-line] > [data-arkme-message-avatar] {
  width: ${String(Math.min(30, layoutAvatarSize))}px !important;
  height: ${String(Math.min(30, layoutAvatarSize))}px !important;
}
`
    : layoutPreset === 'wrapped'
    ? `
[data-arkme-message-line] {
  gap: 0 !important;
}
[data-arkme-message-line="other"] > [data-arkme-message-avatar] {
  margin-right: -10px !important;
  margin-top: -4px !important;
  position: relative;
  z-index: 2;
  box-shadow: 0 0 0 2px var(--arkme-page);
  border-radius: 999px;
  width: ${String(layoutAvatarSize)}px !important;
  height: ${String(layoutAvatarSize)}px !important;
}
[data-arkme-message-line="self"] > [data-arkme-message-avatar] {
  margin-left: -10px !important;
  margin-top: -4px !important;
  position: relative;
  z-index: 2;
  box-shadow: 0 0 0 2px var(--arkme-page);
  border-radius: 999px;
  width: ${String(layoutAvatarSize)}px !important;
  height: ${String(layoutAvatarSize)}px !important;
}
[data-arkme-message-line="other"] .arkme-timed-bubble {
  padding-left: 18px !important;
}
[data-arkme-message-line="self"] .arkme-timed-bubble {
  padding-right: 18px !important;
}
`
    : ''
  const shapeClipRule = shape === 'cut'
    ? 'clip-path: polygon(10px 0, 100% 0, 100% calc(100% - 10px), calc(100% - 10px) 100%, 0 100%, 0 10px);'
    : ''
  const shapeBorderRule = shape === 'ticket'
    ? 'border-top-style: dashed !important; border-bottom-style: dashed !important;'
    : shape === 'wave'
    ? 'border-radius: 18px !important;'
    : ''
  const fontScale = fontScaleMultiplier(extras.fontScale)
  const comfortGap = extras.layoutComfort === 'compact' ? '0.92' : extras.layoutComfort === 'spacious' ? '1.08' : '1'

  return `
:root {
${lightVars}
  --arkme-layout-comfort: ${comfortGap};
}
body[data-ds-dark-theme="dark"] {
${darkVars}
  --arkme-layout-comfort: ${comfortGap};
}
${theme.font && theme.font !== 'system' ? `
body, button, input, textarea, select {
  font-family: var(--arkme-theme-font-family) !important;
}
` : ''}
${fontScale !== 1 ? `
[data-arko-message-viewport],
[data-arkme-conversation-viewport],
[data-arkme-arko-home-canvas="true"] {
  font-size: calc(14px * var(--arkme-theme-font-scale));
}
` : ''}
${(theme.page || theme.page_gradient) ? `
[data-slot="main"],
[data-arkme-arko-home-canvas="true"] {
  background: var(--arkme-theme-page-bg) !important;
}
` : ''}
${(theme.wallpaper || theme.page || theme.page_gradient) ? `
[data-arko-message-viewport],
[data-arkme-conversation-viewport] {
  background: var(--arkme-theme-chat-canvas-bg) !important;
}
` : ''}
${(theme.sidebar || theme.sidebar_gradient) ? `
[data-slot="sidebar"],
[data-arkme-owned="sidebar"] {
  background: var(--arkme-theme-sidebar-bg) !important;
}
` : ''}
${customActive ? `
[data-arkme-bubble-role="user"],
[data-arkme-message-direction="self"],
[data-arkme-message-own="true"] .arkme-timed-bubble {
  background: var(--arkme-theme-outgoing-bg) !important;
  color: var(--arkme-theme-outgoing-text) !important;
  --arkme-bubble-fade: var(--arkme-theme-outgoing-bg);
  border-radius: var(--arkme-theme-bubble-radius) !important;
  border: var(--arkme-theme-bubble-border);
  box-shadow: var(--arkme-theme-bubble-shadow);
  opacity: var(--arkme-theme-bubble-opacity);
  ${shapeClipRule}
  ${shapeBorderRule}
}
[data-arkme-bubble-role="user"] a,
[data-arkme-message-direction="self"] a {
  color: var(--arkme-theme-outgoing-link) !important;
}
[data-arkme-bubble-role="assistant"],
[data-arkme-message-direction="other"],
[data-arkme-message-direction="self-role"],
[data-arkme-message-own="false"] .arkme-timed-bubble {
  background: var(--arkme-theme-incoming-bg) !important;
  color: var(--arkme-theme-incoming-text) !important;
  --arkme-bubble-fade: var(--arkme-theme-incoming-bg);
  border-radius: var(--arkme-theme-bubble-radius) !important;
  border: var(--arkme-theme-bubble-border);
  box-shadow: var(--arkme-theme-bubble-shadow);
  opacity: var(--arkme-theme-bubble-opacity);
  ${shapeClipRule}
  ${shapeBorderRule}
}
[data-arkme-bubble-role="assistant"] a,
[data-arkme-message-direction="other"] a,
[data-arkme-message-direction="self-role"] a {
  color: var(--arkme-theme-incoming-link) !important;
}
` : ''}
${layoutRules}
${theme.composer ? `
[data-arkme-primary-composer="true"] {
  background: var(--arkme-theme-composer-bg) !important;
  color: var(--arkme-theme-composer-text) !important;
  caret-color: var(--arkme-theme-composer-text);
  border: var(--arkme-theme-composer-border) !important;
  border-radius: var(--arkme-theme-composer-radius) !important;
}
[data-arkme-primary-composer="true"] :is(textarea, input, [contenteditable="true"]) {
  color: var(--arkme-theme-composer-text) !important;
  caret-color: var(--arkme-theme-composer-text);
}
[data-arkme-primary-composer="true"] [data-arkme-arko-send],
[data-arkme-primary-composer="true"] button[type="submit"] {
  background: var(--arkme-theme-composer-send) !important;
}
` : ''}
${listStyle?.rows === 'cards' ? `
[aria-label="Arkme 会话列表"] [data-arkme-directory-row="source"],
[data-arkme-directory-row="source"] {
  margin: 4px 8px !important;
  border-radius: 12px !important;
  background: var(--arkme-surface) !important;
  border: 1px solid var(--arkme-border) !important;
}
` : ''}
${densityPadding ? `
[aria-label="Arkme 会话列表"] [data-arkme-directory-row="source"],
[data-arkme-directory-row="source"] {
  padding: ${densityPadding} !important;
}
` : ''}
${avatarRadius ? `
[data-arkme-directory-row="source"] [data-arkme-avatar],
[data-arkme-directory-row="source"] img,
[data-arkme-message-avatar],
[data-arkme-avatar] {
  border-radius: ${avatarRadius} !important;
}
` : ''}
${theme.world_card ? `
[data-world-record-ref]:not([data-world-detail-content="true"]) {
  background: var(--arkme-theme-world-card-bg) !important;
  color: var(--arkme-theme-world-card-text) !important;
  --dsw-alias-label-primary: var(--arkme-theme-world-card-text);
  --dsw-alias-label-secondary: var(--arkme-theme-world-card-secondary);
  --dsw-alias-label-tertiary: var(--arkme-theme-world-card-secondary);
  --dsw-alias-label-caption: var(--arkme-theme-world-card-secondary);
  --arkme-primary-text: var(--arkme-theme-world-card-text);
  --arkme-secondary-text: var(--arkme-theme-world-card-secondary);
  border-radius: var(--arkme-theme-world-card-radius) !important;
  border: var(--arkme-theme-world-card-border) !important;
  box-shadow: var(--arkme-theme-world-card-shadow) !important;
}
[data-world-record-ref]:not([data-world-detail-content="true"]) img {
  border-radius: var(--arkme-theme-world-card-media-radius);
}
` : ''}
`.trim()
}

export class ArkmeAppearanceThemeStore {
  private snapshot: AppearanceThemeSnapshot = {
    accountKey: '',
    theme: DEFAULT_APPEARANCE_THEME,
    presetToken: 'green',
    cardLayout: DESKTOP_DEFAULT_CARD_LAYOUT,
    extras: DEFAULT_EXTRAS,
    chatOverrides: {},
    activeChatUid: undefined,
    undoSlot: undefined,
    previews: {},
    reportedActionUids: [],
    pendingCustomizeTheme: undefined,
  }

  private readonly listeners = new Set<() => void>()

  readonly getSnapshot = (): AppearanceThemeSnapshot => this.snapshot

  readonly subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener)
    return () => { this.listeners.delete(listener) }
  }

  private emit(next: AppearanceThemeSnapshot): void {
    this.snapshot = next
    this.applyDomStyles()
    for (const listener of this.listeners) listener()
  }

  effectiveTheme(chatUid = this.snapshot.activeChatUid): AppearanceTheme {
    if (chatUid && this.snapshot.chatOverrides[chatUid]) {
      return this.snapshot.chatOverrides[chatUid]!.theme
    }
    return this.snapshot.theme
  }

  setAccount(accountKey: string): void {
    if (this.snapshot.accountKey === accountKey && accountKey !== '') {
      this.applyDomStyles()
      return
    }
    const storedThemeRaw = safeReadJson<unknown>(storageKey('theme', accountKey))
    const theme = storedThemeRaw
      ? validateAppearanceTheme(storedThemeRaw).theme
      : DEFAULT_APPEARANCE_THEME
    const storedLayoutRaw = safeReadJson<unknown>(storageKey('card-layout', accountKey))
    const cardLayout = validateMessageCardLayout(storedLayoutRaw) ?? DESKTOP_DEFAULT_CARD_LAYOUT
    const storedExtras = safeReadJson<Partial<DesktopAppearanceExtras>>(storageKey('desktop-extras', accountKey))
    const extras: DesktopAppearanceExtras = {
      fontScale: storedExtras?.fontScale === 'small' || storedExtras?.fontScale === 'large' || storedExtras?.fontScale === 'xlarge'
        ? storedExtras.fontScale
        : 'standard',
      layoutComfort: storedExtras?.layoutComfort === 'compact' || storedExtras?.layoutComfort === 'spacious'
        ? storedExtras.layoutComfort
        : 'standard',
    }
    const rawOverrides = safeReadJson<Record<string, { chatUid?: string; chatName?: string; theme?: unknown }>>(storageKey('chat-overrides', accountKey)) ?? {}
    const chatOverrides: Record<string, ChatThemeOverride> = {}
    for (const [key, entry] of Object.entries(rawOverrides)) {
      if (!entry?.theme) continue
      chatOverrides[key] = {
        chatUid: entry.chatUid || key,
        ...(entry.chatName ? { chatName: entry.chatName } : {}),
        theme: validateAppearanceTheme(entry.theme).theme,
      }
    }
    const rawPreviews = safeReadJson<Record<string, Partial<StoredArkoThemePreview>>>(storageKey('arko-previews', accountKey)) ?? {}
    const previews: Record<string, StoredArkoThemePreview> = {}
    for (const [key, entry] of Object.entries(rawPreviews)) {
      if (!entry?.theme || typeof entry.sessionId !== 'number' || typeof entry.assistantMsgId !== 'number' || typeof entry.actionUid !== 'string') continue
      const validatedLayout = entry.cardLayout ? validateMessageCardLayout(entry.cardLayout) : undefined
      previews[key] = {
        key,
        sessionId: entry.sessionId,
        assistantMsgId: entry.assistantMsgId,
        actionUid: entry.actionUid,
        theme: validateAppearanceTheme(entry.theme).theme,
        ...(validatedLayout ? { cardLayout: validatedLayout } : {}),
        ...(typeof entry.note === 'string' ? { note: entry.note } : {}),
        ...(typeof entry.chatUid === 'string' ? { chatUid: entry.chatUid } : {}),
        ...(typeof entry.chatName === 'string' ? { chatName: entry.chatName } : {}),
        adjustments: Array.isArray(entry.adjustments) ? entry.adjustments : [],
        createdAtMillis: typeof entry.createdAtMillis === 'number' ? entry.createdAtMillis : 0,
      }
    }
    const reported = safeReadJson<string[]>(storageKey('reported-actions', accountKey)) ?? []
    const rawUndo = safeReadJson<Partial<AppearanceUndoSlot>>(storageKey('undo', accountKey))
    const undoSlot: AppearanceUndoSlot | undefined = rawUndo?.theme
      ? {
        theme: validateAppearanceTheme(rawUndo.theme).theme,
        cardLayout: validateMessageCardLayout(rawUndo.cardLayout) ?? DESKTOP_DEFAULT_CARD_LAYOUT,
        ...(typeof rawUndo.chatUid === 'string' && rawUndo.chatUid !== '' ? { chatUid: rawUndo.chatUid } : {}),
      }
      : undefined

    this.emit({
      accountKey,
      theme,
      presetToken: detectPresetToken(theme),
      cardLayout,
      extras,
      chatOverrides,
      activeChatUid: this.snapshot.activeChatUid,
      undoSlot,
      previews,
      reportedActionUids: Array.isArray(reported) ? reported : [],
      pendingCustomizeTheme: undefined,
    })
  }

  setActiveChatUid(chatUid: string | undefined): void {
    if (this.snapshot.activeChatUid === chatUid) return
    this.emit({ ...this.snapshot, activeChatUid: chatUid })
  }

  applyTheme(
    rawTheme: AppearanceTheme,
    options?: { cardLayout?: MessageCardLayout; clearChatOverride?: string },
  ): AppearanceTheme {
    const validated = validateAppearanceTheme(rawTheme).theme
    const nextLayout = options?.cardLayout
      ? (validateMessageCardLayout(options.cardLayout) ?? this.snapshot.cardLayout)
      : this.snapshot.cardLayout
    const undoSlot: AppearanceUndoSlot = {
      theme: this.snapshot.theme,
      cardLayout: this.snapshot.cardLayout,
    }
    const nextOverrides = { ...this.snapshot.chatOverrides }
    if (options?.clearChatOverride) {
      delete nextOverrides[options.clearChatOverride]
    }
    const accountKey = this.snapshot.accountKey
    safeWriteJson(storageKey('theme', accountKey), validated)
    safeWriteJson(storageKey('card-layout', accountKey), nextLayout)
    safeWriteJson(storageKey('undo', accountKey), undoSlot)
    safeWriteJson(storageKey('chat-overrides', accountKey), nextOverrides)

    this.emit({
      ...this.snapshot,
      theme: validated,
      presetToken: detectPresetToken(validated),
      cardLayout: nextLayout,
      chatOverrides: nextOverrides,
      undoSlot,
    })
    return validated
  }

  applyPreset(token: string): AppearanceTheme | undefined {
    const preset = APPEARANCE_PRESETS.find(item => item.token === token)
    if (!preset) return undefined
    return this.applyTheme(preset.theme)
  }

  applyChatTheme(chatUid: string, rawTheme: AppearanceTheme, chatName?: string): AppearanceTheme {
    const validated = validateAppearanceTheme(rawTheme).theme
    const prev = this.snapshot.chatOverrides[chatUid]?.theme ?? this.snapshot.theme
    const undoSlot: AppearanceUndoSlot = {
      theme: prev,
      cardLayout: this.snapshot.cardLayout,
      chatUid,
    }
    const nextOverrides: Record<string, ChatThemeOverride> = {
      ...this.snapshot.chatOverrides,
      [chatUid]: { chatUid, ...(chatName ? { chatName } : {}), theme: validated },
    }
    const accountKey = this.snapshot.accountKey
    safeWriteJson(storageKey('chat-overrides', accountKey), nextOverrides)
    safeWriteJson(storageKey('undo', accountKey), undoSlot)
    this.emit({
      ...this.snapshot,
      chatOverrides: nextOverrides,
      undoSlot,
    })
    return validated
  }

  clearChatTheme(chatUid: string): void {
    if (!this.snapshot.chatOverrides[chatUid]) return
    const nextOverrides = { ...this.snapshot.chatOverrides }
    delete nextOverrides[chatUid]
    safeWriteJson(storageKey('chat-overrides', this.snapshot.accountKey), nextOverrides)
    this.emit({ ...this.snapshot, chatOverrides: nextOverrides })
  }

  setExtras(patch: Partial<DesktopAppearanceExtras>): void {
    const nextExtras: DesktopAppearanceExtras = { ...this.snapshot.extras, ...patch }
    safeWriteJson(storageKey('desktop-extras', this.snapshot.accountKey), nextExtras)
    this.emit({ ...this.snapshot, extras: nextExtras })
  }

  undo(): boolean {
    const slot = this.snapshot.undoSlot
    if (!slot) return false
    const accountKey = this.snapshot.accountKey
    if (slot.chatUid) {
      const nextOverrides = { ...this.snapshot.chatOverrides }
      if (JSON.stringify(slot.theme) === JSON.stringify(this.snapshot.theme)) {
        delete nextOverrides[slot.chatUid]
      } else {
        const existing = nextOverrides[slot.chatUid]
        nextOverrides[slot.chatUid] = {
          chatUid: slot.chatUid,
          ...(existing?.chatName ? { chatName: existing.chatName } : {}),
          theme: slot.theme,
        }
      }
      safeWriteJson(storageKey('chat-overrides', accountKey), nextOverrides)
      safeWriteJson(storageKey('undo', accountKey), undefined)
      this.emit({ ...this.snapshot, chatOverrides: nextOverrides, undoSlot: undefined })
      return true
    }
    safeWriteJson(storageKey('theme', accountKey), slot.theme)
    safeWriteJson(storageKey('card-layout', accountKey), slot.cardLayout)
    safeWriteJson(storageKey('undo', accountKey), undefined)
    this.emit({
      ...this.snapshot,
      theme: slot.theme,
      presetToken: detectPresetToken(slot.theme),
      cardLayout: slot.cardLayout,
      undoSlot: undefined,
    })
    return true
  }

  resetToDefault(): void {
    this.applyTheme(DEFAULT_APPEARANCE_THEME, { cardLayout: DESKTOP_DEFAULT_CARD_LAYOUT })
    this.setExtras(DEFAULT_EXTRAS)
  }

  isThemeApplied(theme: AppearanceTheme, chatUid?: string): boolean {
    const active = chatUid ? this.snapshot.chatOverrides[chatUid]?.theme : this.snapshot.theme
    if (!active) return false
    return JSON.stringify(active) === JSON.stringify(theme)
  }

  saveArkoPreview(preview: Omit<StoredArkoThemePreview, 'key'>): StoredArkoThemePreview {
    const key = `${String(preview.sessionId)}:${String(preview.assistantMsgId)}`
    const stored: StoredArkoThemePreview = { ...preview, key }
    const entries = Object.values({ ...this.snapshot.previews, [key]: stored })
      .sort((a, b) => b.createdAtMillis - a.createdAtMillis)
      .slice(0, MAX_STORED_PREVIEWS)
    const nextPreviews: Record<string, StoredArkoThemePreview> = {}
    for (const item of entries) nextPreviews[item.key] = item
    safeWriteJson(storageKey('arko-previews', this.snapshot.accountKey), nextPreviews)
    this.emit({ ...this.snapshot, previews: nextPreviews })
    return stored
  }

  getArkoPreview(sessionId: number | undefined, assistantMsgId: number | undefined): StoredArkoThemePreview | undefined {
    if (sessionId === undefined || assistantMsgId === undefined) return undefined
    return this.snapshot.previews[`${String(sessionId)}:${String(assistantMsgId)}`]
  }

  hasReportedAction(actionUid: string): boolean {
    return this.snapshot.reportedActionUids.includes(actionUid)
  }

  markActionReported(actionUid: string): void {
    if (this.snapshot.reportedActionUids.includes(actionUid)) return
    const next = [...this.snapshot.reportedActionUids, actionUid].slice(-MAX_REPORTED_ACTIONS)
    safeWriteJson(storageKey('reported-actions', this.snapshot.accountKey), next)
    this.emit({ ...this.snapshot, reportedActionUids: next })
  }

  stageCustomizeTheme(theme: AppearanceTheme | undefined): void {
    this.emit({ ...this.snapshot, pendingCustomizeTheme: theme })
  }

  consumeCustomizeTheme(): AppearanceTheme | undefined {
    const pending = this.snapshot.pendingCustomizeTheme
    if (pending !== undefined) {
      this.emit({ ...this.snapshot, pendingCustomizeTheme: undefined })
    }
    return pending
  }

  applyDomStyles(doc: Document | undefined = typeof document === 'undefined' ? undefined : document): void {
    if (!doc?.head) return
    const activeTheme = this.effectiveTheme()
    const css = buildDesktopAppearanceThemeCss(activeTheme, this.snapshot.cardLayout, this.snapshot.extras)
    let styleEl = doc.head.querySelector<HTMLStyleElement>(`style[${STYLE_ELEMENT_ATTR}="true"]`)
    if (!styleEl) {
      styleEl = doc.createElement('style')
      styleEl.setAttribute(STYLE_ELEMENT_ATTR, 'true')
      doc.head.appendChild(styleEl)
    }
    if (styleEl.textContent !== css) {
      styleEl.textContent = css
    }
    doc.documentElement.dataset.arkmeThemeName = activeTheme.name
    if (activeTheme.list) {
      doc.documentElement.dataset.arkmeListRows = activeTheme.list.rows
      doc.documentElement.dataset.arkmeListDensity = activeTheme.list.density
      doc.documentElement.dataset.arkmeListBadge = activeTheme.list.badge
    } else {
      delete doc.documentElement.dataset.arkmeListRows
      delete doc.documentElement.dataset.arkmeListDensity
      delete doc.documentElement.dataset.arkmeListBadge
    }
  }
}

export const arkmeAppearanceThemeStore = new ArkmeAppearanceThemeStore()

export function useArkmeAppearanceTheme(accountKey?: string): AppearanceThemeSnapshot {
  const snapshot = useSyncExternalStore(
    arkmeAppearanceThemeStore.subscribe,
    arkmeAppearanceThemeStore.getSnapshot,
    arkmeAppearanceThemeStore.getSnapshot,
  )
  useEffect(() => {
    if (accountKey !== undefined) {
      arkmeAppearanceThemeStore.setAccount(accountKey)
    } else {
      arkmeAppearanceThemeStore.applyDomStyles()
    }
  }, [accountKey])
  return snapshot
}
