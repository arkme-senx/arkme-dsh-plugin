// @vitest-environment jsdom
import { act, type ReactNode } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, describe, expect, it, vi } from 'vitest'
import * as clientApi from '../src/client/api.js'
import {
  APPEARANCE_PRESETS,
  APPEARANCE_THEME_SCHEMA,
  DEFAULT_MESSAGE_CARD_LAYOUT,
  applyMessageCardShape,
  contrastRatio,
  detectMessageCardPreset,
  detectMessageCardShape,
  evaluateAppearanceThemePolicy,
  formatAppearanceThemeShareMessage,
  messageCardLayoutFromPreset,
  parseAppearanceThemeImportInput,
  parseAppearanceThemeShareLink,
  parseHexColor,
  validateAppearanceTheme,
  validateMessageCardLayout,
  type AppearanceTheme,
} from '../src/appearance-theme.js'
import {
  ArkmeAppearanceThemeStore,
  arkmeAppearanceThemeStore,
  buildDesktopAppearanceThemeCss,
} from '../src/client/appearance-theme-store.js'
import { ArkmeArkoThemePreviewCard, ArkmeThemeShareDialog } from '../src/client/ArkmeThemePreviewCard.js'
import { ArkmeAppearanceSettings } from '../src/client/ArkmeAppearanceSettings.js'
import { arkmeChatDirectory } from '../src/client/chat-directory-store.js'
import { isArkmeWebRuntimeMode } from '../src/client/desktop-engine-store.js'
import { ArkmeStartupAuthGate, startupAuthGateEnabled } from '../src/client/ArkmeStartupAuthGate.js'
import { defaultArkmeLoginTranslate } from '../src/client/arkme-login-locales.js'
import { arkmeAuthStore } from '../src/client/auth-store.js'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

let root: Root | undefined
let container: HTMLDivElement | undefined

function renderNode(node: ReactNode): HTMLDivElement {
  if (root) {
    act(() => { root!.unmount() })
    root = undefined
  }
  container?.remove()
  const el = document.createElement('div')
  document.body.appendChild(el)
  container = el
  root = createRoot(el)
  act(() => { root!.render(node) })
  return el
}

afterEach(() => {
  vi.restoreAllMocks()
  if (root) {
    act(() => { root!.unmount() })
    root = undefined
  }
  container?.remove()
  container = undefined
  arkmeAppearanceThemeStore.resetToDefault()
  document.head.querySelector('style[data-arkme-appearance-theme="true"]')?.remove()
})

describe('Phase 5 — Cross-Platform Theme Schema, WCAG Validator & Policy Evaluator', () => {
  it('auto-repairs low-contrast text and clamps out-of-range bubble corners & borders', () => {
    const validated = validateAppearanceTheme({
      schema: APPEARANCE_THEME_SCHEMA,
      name: '雾蓝测试',
      accent: { light: '#E6E6E6', dark: '#222222' },
      bubble: {
        outgoing: {
          fill: { light: '#FFFFFF', dark: '#111111' },
          text: { light: '#DDDDDD', dark: '#1D1D1D' },
        },
        incoming: {
          fill: { light: '#F6F6F6', dark: '#2B2B2B' },
        },
        corner: { radius: 42, tail: 30 },
        border: { width: 5, color: { light: '#CCCCCC', dark: '#444444' }, style: 'dashed' },
      },
      wallpaper: {
        pattern: 'water',
        base: { light: '#EDF6FA', dark: '#172329' },
        ink: { light: '#000000', dark: '#FFFFFF' },
      },
    })

    expect(validated.theme.bubble.corner.radius).toBe(24)
    expect(validated.theme.bubble.corner.tail).toBe(24)
    expect(validated.theme.bubble.border?.width).toBe(2)
    expect(validated.theme.bubble.border?.style).toBe('dashed')
    expect(validated.adjustments.length).toBeGreaterThan(0)

    const lightOutFill = parseHexColor(validated.theme.bubble.outgoing.fill.light)!
    const lightOutText = parseHexColor(validated.theme.bubble.outgoing.text!.light)!
    expect(contrastRatio(lightOutText, lightOutFill)).toBeGreaterThanOrEqual(4.5)

    const wpBase = parseHexColor(validated.theme.wallpaper!.base.light)!
    const wpInk = parseHexColor(validated.theme.wallpaper!.ink!.light)!
    expect(contrastRatio(wpInk, wpBase)).toBeLessThanOrEqual(1.85)
  })

  it('evaluates Camellia client.appearance.theme_preview.v1 policy and rejects invalid/oversized themes', () => {
    const ok = evaluateAppearanceThemePolicy({
      theme_schema: APPEARANCE_THEME_SCHEMA,
      theme: {
        schema: APPEARANCE_THEME_SCHEMA,
        name: '薄荷晴空',
        accent: { light: '#0E9DEC', dark: '#0E9DEC' },
        bubble: {
          outgoing: {
            fill: { light: '#DBF0FC', dark: '#0D8DD4' },
            fill_gradient: {
              angle: 135,
              stops: [
                { at: 0, light: '#DBF0FC', dark: '#0D8DD4' },
                { at: 1, light: '#E0F7FA', dark: '#12659C' },
              ],
            },
          },
          incoming: { fill: { light: '#F6F6F6', dark: '#2B2B2B' } },
          corner: { radius: 14, tail: 4 },
        },
        wallpaper: { pattern: 'stars', base: { light: '#F3F0FA', dark: '#181622' } },
        list: { rows: 'cards', avatar: 'rounded', density: 'compact', pin: 'corner', badge: 'avatar' },
      },
      card_layout: applyMessageCardShape(messageCardLayoutFromPreset('stacked'), 'ticket'),
      note: '清透桌面渐变主题',
    })

    expect(ok.ok).toBe(true)
    if (ok.ok) {
      expect(ok.theme.name).toBe('薄荷晴空')
      expect(ok.clientResult.status).toBe('previewed')
      const summary = ok.clientResult.summary as Record<string, unknown>
      expect(summary.gradients).toBe(1)
      expect(summary.wallpaper).toBe('stars')
      expect(summary.list_badge).toBe('avatar')
      expect(summary.layout).toBe('stacked')
      expect(detectMessageCardShape(ok.cardLayout!)).toBe('ticket')
    }

    const rejectedSchema = evaluateAppearanceThemePolicy({ theme_schema: 'arkme.theme.v99', theme: {} })
    expect(rejectedSchema.ok).toBe(false)
    if (!rejectedSchema.ok) expect(rejectedSchema.code).toBe('theme_unsupported_schema')

    const rejectedMissing = evaluateAppearanceThemePolicy({ theme_schema: APPEARANCE_THEME_SCHEMA })
    expect(rejectedMissing.ok).toBe(false)
    if (!rejectedMissing.ok) expect(rejectedMissing.code).toBe('theme_missing')

    const hugeTheme = { schema: APPEARANCE_THEME_SCHEMA, name: 'x', padding: 'a'.repeat(5000) }
    const rejectedLarge = evaluateAppearanceThemePolicy({ theme_schema: APPEARANCE_THEME_SCHEMA, theme: hugeTheme })
    expect(rejectedLarge.ok).toBe(false)
    if (!rejectedLarge.ok) expect(rejectedLarge.code).toBe('theme_too_large')
  })

  it('parses & formats cross-platform #theme share links and import inputs', () => {
    const msg = formatAppearanceThemeShareMessage('雾蓝', 'https://jiwo.cc/s/AbCdEfGh12345678')
    expect(msg).toBe('分享了聊天主题「雾蓝」 https://jiwo.cc/s/AbCdEfGh12345678#theme')

    const parsed = parseAppearanceThemeShareLink(msg)
    expect(parsed).toEqual({
      sid: 'AbCdEfGh12345678',
      url: 'https://jiwo.cc/s/AbCdEfGh12345678',
      caption: '分享了聊天主题「雾蓝」',
    })
    expect(parseAppearanceThemeShareLink('https://jiwo.cc/s/AbCdEfGh12345678')).toBeUndefined()
    expect(parseAppearanceThemeShareLink('https://evil.example.com/s/AbCdEfGh12345678#theme')).toBeUndefined()
    expect(parseAppearanceThemeShareLink('https://custom.arkme.dev/s/AbCdEfGh12345678#theme', 'https://custom.arkme.dev')?.sid).toBe('AbCdEfGh12345678')
    expect(parseAppearanceThemeImportInput('https://jiwo.cc/s/AbCdEfGh12345678')).toBe('AbCdEfGh12345678')
    expect(parseAppearanceThemeImportInput('jotmo://action?type=openMessageCopyLink&sid=ZyXwVuTs87654321')).toBe('ZyXwVuTs87654321')
  })

  it('validates message card layout presets and shapes cleanly', () => {
    const classic = validateMessageCardLayout(messageCardLayoutFromPreset('classic'))!
    expect(detectMessageCardPreset(classic)).toBe('classic')
    const wave = applyMessageCardShape(DEFAULT_MESSAGE_CARD_LAYOUT, 'wave')
    expect(detectMessageCardShape(wave)).toBe('wave')
  })
})

describe('Phase 5 — Reactive Desktop CSS Engine, Persistence & UI Components', () => {
  it('injects light/dark CSS tokens, MiniApp tokens, wallpapers, per-chat overrides, and undo/reset', () => {
    const store = new ArkmeAppearanceThemeStore()
    store.setAccount('test:101')
    const blue = APPEARANCE_PRESETS.find(item => item.token === 'blue')!.theme
    const custom: AppearanceTheme = {
      ...blue,
      name: '深海蓝',
      page: { light: '#F2F6FA', dark: '#111820' },
      wallpaper: { pattern: 'water', base: { light: '#EDF6FA', dark: '#132029' } },
      list: { rows: 'cards', avatar: 'rounded', density: 'compact', pin: 'corner', badge: 'avatar' },
    }
    store.applyTheme(custom)
    const css = buildDesktopAppearanceThemeCss(store.effectiveTheme(), store.getSnapshot().cardLayout, store.getSnapshot().extras)
    expect(css).toContain('--arkme-accent: #0E9DEC')
    expect(css).toContain('--arkme-page:')
    expect(css).toContain('data:image/svg+xml')
    expect(css).toContain('[data-arkme-directory-row="source"]')
    expect(css).toContain('[data-arkme-avatar]')

    // Per-chat theme override activates only when viewing that chat
    const pink = APPEARANCE_PRESETS.find(item => item.token === 'pink')!.theme
    store.applyChatTheme('chat:design', pink, '设计群')
    store.setActiveChatUid('chat:design')
    expect(store.effectiveTheme().name).toBe('粉色')
    store.setActiveChatUid(undefined)
    expect(store.effectiveTheme().name).toBe('深海蓝')

    // Undo and reset work cleanly
    store.clearChatTheme('chat:design')
    expect(Object.keys(store.getSnapshot().chatOverrides)).toHaveLength(0)
    store.resetToDefault()
    expect(store.getSnapshot().presetToken).toBe('green')
  })

  it('renders Arko theme preview card with live preview, apply/undo, retune, and settings handoff', () => {
    arkmeAppearanceThemeStore.setAccount('test:202')
    const purple = APPEARANCE_PRESETS.find(item => item.token === 'purple')!.theme
    const onRetune = vi.fn()
    const onOpenSettingsEditor = vi.fn()
    const onShare = vi.fn()

    const el = renderNode(<ArkmeArkoThemePreviewCard
      preview={{
        key: '10:20',
        sessionId: 10,
        assistantMsgId: 20,
        actionUid: 'act-1',
        theme: { ...purple, name: '暮光紫' },
        note: '适合夜间沉浸专注',
        adjustments: [],
        createdAtMillis: Date.now(),
      }}
      onRetune={onRetune}
      onOpenSettingsEditor={onOpenSettingsEditor}
      onShare={onShare}
    />)

    expect(el.textContent).toContain('暮光紫')
    expect(el.textContent).toContain('适合夜间沉浸专注')
    expect(el.querySelector('[data-arkme-theme-mini-preview]')).not.toBeNull()

    const applyBtn = el.querySelector<HTMLButtonElement>('[data-arkme-theme-apply="true"]')
    act(() => { applyBtn?.click() })
    expect(arkmeAppearanceThemeStore.getSnapshot().theme.name).toBe('暮光紫')
    expect(el.textContent).toContain('使用中')

    const undoBtn = el.querySelector<HTMLButtonElement>('[data-arkme-theme-undo="true"]')
    act(() => { undoBtn?.click() })
    expect(arkmeAppearanceThemeStore.getSnapshot().presetToken).toBe('green')

    act(() => { el.querySelector<HTMLButtonElement>('[data-arkme-theme-retune="true"]')?.click() })
    expect(onRetune).toHaveBeenCalledWith('把「暮光紫」再调一下：')

    act(() => { el.querySelector<HTMLButtonElement>('[data-arkme-theme-edit="true"]')?.click() })
    expect(onOpenSettingsEditor).toHaveBeenCalledTimes(1)

    act(() => { el.querySelector<HTMLButtonElement>('[data-arkme-theme-share="true"]')?.click() })
    expect(onShare).toHaveBeenCalledTimes(1)
  })

  it('renders Desktop Theme GUI workbench with 10 presets, live edits, and Arko design CTA', () => {
    const onClose = vi.fn()
    const el = renderNode(<ArkmeAppearanceSettings onRequestCloseDialog={onClose} />)

    expect(el.textContent).toContain('主题与样式定制')
    expect(el.textContent).toContain('前往统一市集 · 主题')
    expect(el.textContent).toContain('让 Arko 帮我设计')
    expect(el.textContent).toContain('本机电脑显示名称')

    // Click blue preset
    const bluePreset = el.querySelector<HTMLButtonElement>('[data-arkme-theme-preset="blue"]')
    act(() => { bluePreset?.click() })
    expect(arkmeAppearanceThemeStore.getSnapshot().presetToken).toBe('blue')

    // Click "让 Arko 帮我设计"
    const askBtn = el.querySelector<HTMLButtonElement>('[data-arkme-ask-arko-theme="true"]')
    act(() => { askBtn?.click() })
    expect(onClose).toHaveBeenCalledTimes(1)
  })

  it('preserves pendingCustomizeTheme staged from Arko preview card instead of overwriting on mount', () => {
    arkmeAppearanceThemeStore.setAccount('test:303')
    const purple = APPEARANCE_PRESETS.find(item => item.token === 'purple')!.theme
    arkmeAppearanceThemeStore.stageCustomizeTheme({ ...purple, name: '未应用草稿紫' })

    const el = renderNode(<ArkmeAppearanceSettings />)
    const nameInput = el.querySelector<HTMLInputElement>('input[value="未应用草稿紫"]')
    expect(nameInput).not.toBeNull()
    expect(arkmeAppearanceThemeStore.getSnapshot().pendingCustomizeTheme).toBeUndefined()
  })

  it('detects Web runtime mode cleanly, enables startup login gate, and makes shell siblings inert until authenticated', () => {
    const fakeWin = {
      location: { search: '?arkme-web-mode=1' },
      __ARKME_WEB_MODE__: true,
    } as unknown as Parameters<typeof isArkmeWebRuntimeMode>[0]
    expect(isArkmeWebRuntimeMode(fakeWin)).toBe(true)
    expect(startupAuthGateEnabled({ __ARKME_WEB_MODE__: true })).toBe(true)
    expect(startupAuthGateEnabled({})).toBe(false)
    expect(startupAuthGateEnabled({ arkmeDesktop: { startupAuthGate: true } })).toBe(true)

    vi.spyOn(arkmeAuthStore, 'refresh').mockResolvedValue({ status: 'logged-out', environment: 'prod' })
    vi.spyOn(arkmeAuthStore, 'getSnapshot').mockReturnValue({
      auth: { status: 'logged-out', environment: 'prod' },
      loading: false,
      error: '',
    } as ReturnType<typeof arkmeAuthStore.getSnapshot>)

    const host = renderNode(
      <div data-arkme-standalone-shell="true" style={{ position: 'relative' }}>
        <div data-testid="bg-grid">background</div>
        <div data-shell-overlay="true">
          <ArkmeStartupAuthGate t={defaultArkmeLoginTranslate} />
        </div>
      </div>,
    )
    const dialog = host.querySelector('[role="dialog"]')
    const bgGrid = host.querySelector<HTMLElement>('[data-testid="bg-grid"]')!
    expect(dialog).not.toBeNull()
    expect(bgGrid.getAttribute('aria-hidden')).toBe('true')
  })

  it('harmonizes extreme black-to-white bubble gradients so every interpolated pixel meets WCAG 4.5:1 (F6)', () => {
    const validated = validateAppearanceTheme({
      schema: APPEARANCE_THEME_SCHEMA,
      name: '极端渐变测试',
      accent: { light: '#0E9DEC', dark: '#0E9DEC' },
      bubble: {
        outgoing: {
          fill: { light: '#808080', dark: '#808080' },
          fill_gradient: {
            angle: 135,
            stops: [
              { at: 0, light: '#000000', dark: '#000000' },
              { at: 1, light: '#FFFFFF', dark: '#FFFFFF' },
            ],
          },
          text: { light: '#757575', dark: '#757575' },
        },
        incoming: { fill: { light: '#F6F6F6', dark: '#2B2B2B' } },
        corner: { radius: 14, tail: 4 },
      },
    })

    const grad = validated.theme.bubble.outgoing.fill_gradient!
    const textLight = parseHexColor(validated.theme.bubble.outgoing.text!.light)!
    const stopA = parseHexColor(grad.stops[0]!.light)!
    const stopB = parseHexColor(grad.stops[1]!.light)!
    for (const t of [0, 0.25, 0.5, 0.75, 1]) {
      const interp = {
        r: Math.round(stopA.r + (stopB.r - stopA.r) * t),
        g: Math.round(stopA.g + (stopB.g - stopA.g) * t),
        b: Math.round(stopA.b + (stopB.b - stopA.b) * t),
        a: 255,
      }
      expect(contrastRatio(textLight, interp)).toBeGreaterThanOrEqual(4.5)
    }
  })

  it('targets real private/group chat bubble DOM attributes (data-arkme-message-direction) in generated CSS (F5)', () => {
    const blue = APPEARANCE_PRESETS.find(item => item.token === 'blue')!.theme
    const css = buildDesktopAppearanceThemeCss(
      { ...blue, name: '暗气泡测试', bubble: { ...blue.bubble, outgoing: { fill: { light: '#16324F', dark: '#16324F' }, text: { light: '#FFFFFF', dark: '#FFFFFF' } } } },
      DEFAULT_MESSAGE_CARD_LAYOUT,
      { fontScale: 'md', layoutComfort: 'standard' },
    )
    expect(css).toContain('[data-arkme-message-direction="self"]')
    expect(css).toContain('[data-arkme-message-direction="other"]')
    expect(css).toContain('[data-arkme-message-direction="self-role"]')
    expect(css).toContain('--arkme-theme-outgoing-text: #FFFFFF')
    expect(css).toContain('--arkme-theme-outgoing-link:')
  })

  it('accepts account-scoped HMAC sourceKey as chat_uid for single-chat overrides (F4)', () => {
    const sourceKey = 'arkme-chat-source-v1.AbCdEfGhIjKlMnOpQrStUvWxYz0123456789_-abcde'
    const blue = APPEARANCE_PRESETS.find(item => item.token === 'blue')!.theme
    const evaluated = evaluateAppearanceThemePolicy({
      theme_schema: APPEARANCE_THEME_SCHEMA,
      theme: { ...blue, name: '专属群聊蓝' },
      chat_uid: sourceKey,
      chat_name: '核心研发群',
    })
    expect(evaluated.ok).toBe(true)
    if (evaluated.ok) {
      expect(evaluated.chatUid).toBe(sourceKey)
      const store = new ArkmeAppearanceThemeStore()
      store.setAccount('test:404')
      store.applyChatTheme(evaluated.chatUid!, evaluated.theme, evaluated.chatName)
      store.setActiveChatUid(sourceKey)
      expect(store.effectiveTheme().name).toBe('专属群聊蓝')
    }
  })

  it('routes Theme Market entry from Appearance Settings to Unified Market · 主题 instead of embedded panel', async () => {
    const onClose = vi.fn()
    const el = renderNode(<ArkmeAppearanceSettings onRequestCloseDialog={onClose} />)
    expect(el.querySelector('[data-arkme-owned="theme-market-panel"]')).toBeNull()
    const openBtn = el.querySelector<HTMLButtonElement>('[data-arkme-open-unified-theme-market="true"]')!
    expect(openBtn).not.toBeNull()
    await act(async () => { openBtn.click() })
    expect(onClose).toHaveBeenCalledTimes(1)
  })

  it('auto-repairs omitted composer.text contrast on dark/light fills and emits distinct layout CSS for classic/wrap/stacked (R2-F2, R2-F4)', () => {
    const validated = validateAppearanceTheme({
      schema: APPEARANCE_THEME_SCHEMA,
      name: '暗黑输入框',
      accent: { light: '#0E9DEC', dark: '#0E9DEC' },
      bubble: {
        outgoing: { fill: { light: '#DBF0FC', dark: '#0D8DD4' } },
        incoming: { fill: { light: '#F6F6F6', dark: '#2B2B2B' } },
        corner: { radius: 14, tail: 4 },
      },
      composer: {
        fill: { light: '#000000', dark: '#FFFFFF' },
      },
    })
    expect(validated.theme.composer?.text).toBeDefined()
    expect(contrastRatio(parseHexColor(validated.theme.composer!.text!.light)!, parseHexColor('#000000')!)).toBeGreaterThanOrEqual(4.5)
    expect(contrastRatio(parseHexColor(validated.theme.composer!.text!.dark)!, parseHexColor('#FFFFFF')!)).toBeGreaterThanOrEqual(4.5)

    const classicCss = buildDesktopAppearanceThemeCss(validated.theme, messageCardLayoutFromPreset('classic'), { fontScale: 'standard', layoutComfort: 'standard' })
    const stackedCss = buildDesktopAppearanceThemeCss(validated.theme, messageCardLayoutFromPreset('stacked'), { fontScale: 'standard', layoutComfort: 'standard' })
    const wrapCss = buildDesktopAppearanceThemeCss(validated.theme, messageCardLayoutFromPreset('wrapped'), { fontScale: 'standard', layoutComfort: 'standard' })

    expect(classicCss).toContain('[data-arkme-primary-composer="true"] :is(textarea, input, [contenteditable="true"])')
    expect(stackedCss).toContain('flex-direction: column !important')
    expect(wrapCss).toContain('margin-right: -10px !important')
    expect(stackedCss).not.toBe(classicCss)
    expect(wrapCss).not.toBe(classicCss)
  })

  it('generates World Card CSS targeting feed cards and supports GUI single-chat override + direct share-to-chat', async () => {
    const blue = APPEARANCE_PRESETS.find(item => item.token === 'blue')!.theme
    const worldTheme: AppearanceTheme = {
      ...blue,
      name: '晨雾世界卡片',
      world_card: {
        fill: { light: '#F4F8FF', dark: '#1B2230' },
        radius: 18,
        media_radius: 12,
        border: { width: 1, color: { light: '#CBD8F0', dark: '#33415C' } },
        shadow: { opacity: 0.1, radius: 6, y: 2 },
      },
    }
    const worldCss = buildDesktopAppearanceThemeCss(
      worldTheme,
      DEFAULT_MESSAGE_CARD_LAYOUT,
      { fontScale: 'standard', layoutComfort: 'standard' },
    )
    expect(worldCss).toContain('[data-world-record-ref]:not([data-world-detail-content="true"])')
    expect(worldCss).toContain('--arkme-theme-world-card-bg: #F4F8FF')
    expect(worldCss).toContain('--arkme-theme-world-card-radius: 18px')

    // Self-review & R2-F4 contrast regression: omitted world_card.text on dark/bright fills
    // auto-repairs to >= 4.5:1 AND scopes --dsw-alias-label-primary/secondary inside WorldCard.
    const darkFillWorld = validateAppearanceTheme({
      ...blue,
      name: '暗色世界卡',
      world_card: {
        fill: { light: '#111111', dark: '#FFFFFF' },
      },
    })
    expect(darkFillWorld.theme.world_card?.text).toBeDefined()
    expect(contrastRatio(parseHexColor(darkFillWorld.theme.world_card!.text!.light)!, parseHexColor('#111111')!)).toBeGreaterThanOrEqual(4.5)
    expect(contrastRatio(parseHexColor(darkFillWorld.theme.world_card!.text!.dark)!, parseHexColor('#FFFFFF')!)).toBeGreaterThanOrEqual(4.5)
    const darkWorldCss = buildDesktopAppearanceThemeCss(
      darkFillWorld.theme,
      DEFAULT_MESSAGE_CARD_LAYOUT,
      { fontScale: 'standard', layoutComfort: 'standard' },
    )
    expect(darkWorldCss).toContain('--arkme-theme-world-card-text: #FFFFFF')
    expect(darkWorldCss).toContain('--dsw-alias-label-primary: var(--arkme-theme-world-card-text)')
    expect(darkWorldCss).toContain('--dsw-alias-label-secondary: var(--arkme-theme-world-card-secondary)')
    // Verify real DOM WorldCard text element inherits scoped primary label variable
    const styleEl = document.createElement('style')
    styleEl.textContent = darkWorldCss
    document.head.appendChild(styleEl)
    const cardHost = renderNode(
      <article data-world-record-ref="rec_dark_test">
        <p data-testid="world-body" style={{ color: 'var(--dsw-alias-label-primary)' }}>暗底卡片正文</p>
      </article>,
    )
    const cardArticle = cardHost.querySelector<HTMLElement>('[data-world-record-ref="rec_dark_test"]')!
    expect(getComputedStyle(cardArticle).getPropertyValue('--dsw-alias-label-primary').trim()).toBe('var(--arkme-theme-world-card-text)')
    styleEl.remove()

    // Populate chat directory with a real private chat and group chat
    arkmeChatDirectory.activateAccount(undefined)
    arkmeChatDirectory.publish([
      {
        sourceRef: 'src_chat_alice',
        sourceKey: 'key_chat_alice',
        canonicalChatSourceKey: 'canon_chat_alice',
        kind: 'private_chat',
        displayName: 'Alice',
        unreadCount: 0,
      },
      {
        sourceRef: 'src_group_dev',
        sourceKey: 'key_group_dev',
        canonicalChatSourceKey: 'canon_group_dev',
        kind: 'group_chat',
        displayName: '桌面架构群',
        unreadCount: 0,
      },
    ])

    arkmeAppearanceThemeStore.setAccount('test:505')
    const settingsEl = renderNode(<ArkmeAppearanceSettings />)
    const worldToggle = settingsEl.querySelector<HTMLInputElement>('[data-arkme-world-card-toggle="true"]')
    expect(worldToggle).not.toBeNull()
    act(() => { worldToggle?.click() })
    expect(settingsEl.textContent).toContain('世界卡片圆角')

    const applyOverrideBtn = settingsEl.querySelector<HTMLButtonElement>('[data-arkme-apply-chat-override="true"]')
    expect(applyOverrideBtn).not.toBeNull()
    act(() => { applyOverrideBtn?.click() })
    expect(arkmeAppearanceThemeStore.getSnapshot().chatOverrides.canon_chat_alice).toBeDefined()
    expect(arkmeAppearanceThemeStore.getSnapshot().chatOverrides.canon_chat_alice?.chatName).toBe('Alice')

    // Direct send-to-chat inside ArkmeThemeShareDialog
    const sentCalls: Array<{ operation: string; params: unknown }> = []
    vi.spyOn(clientApi, 'callArkme').mockImplementation(async (operation, params) => {
      sentCalls.push({ operation, params })
      if (operation === 'appearance.theme.share.create') {
        return { sid: 'sid_theme_001', url: 'https://jiwo.cc/s/sid_theme_001#theme' }
      }
      return { ok: true }
    })

    const dialogEl = renderNode(<ArkmeThemeShareDialog theme={worldTheme} onClose={() => undefined} />)
    const sendBtn = dialogEl.querySelector<HTMLButtonElement>('[data-arkme-share-send-to-chat="true"]')
    expect(sendBtn).not.toBeNull()
    await act(async () => { sendBtn?.click() })
    await act(async () => { await Promise.resolve(); await Promise.resolve() })

    expect(sentCalls.some(c => c.operation === 'appearance.theme.share.create')).toBe(true)
    const sendCall = sentCalls.find(c => c.operation === 'source.send-text')
    expect(sendCall).toBeDefined()
    expect((sendCall!.params as { sourceRef: string; textContent: string }).sourceRef).toBe('src_chat_alice')
    expect((sendCall!.params as { sourceRef: string; textContent: string }).textContent).toContain('https://jiwo.cc/s/sid_theme_001#theme')
  })

  it('switches real app appearance via preferences, stays synced with theme/change, and isolates preview toggle', () => {
    let snapshot: { preference: 'light' | 'dark' | 'system'; resolved: 'light' | 'dark' } = {
      preference: 'dark',
      resolved: 'dark',
    }
    const listeners = new Set<(next: typeof snapshot) => void>()
    const setTheme = vi.fn((next: 'light' | 'dark' | 'system') => {
      snapshot = { preference: next, resolved: next === 'system' ? 'dark' : next }
      for (const listener of listeners) listener(snapshot)
    })
    const preferences = {
      theme: { getTheme: () => snapshot, setTheme },
      on: (_event: string, listener: (next: typeof snapshot) => void) => {
        listeners.add(listener)
        return () => { listeners.delete(listener) }
      },
    } as unknown as Parameters<typeof ArkmeAppearanceSettings>[0]['preferences']

    const el = renderNode(<ArkmeAppearanceSettings preferences={preferences} />)
    const appGroup = el.querySelector('[data-arkme-app-appearance="true"]')!
    expect(appGroup).not.toBeNull()
    const lightBtn = appGroup.querySelector<HTMLButtonElement>('[data-arkme-app-appearance-option="light"]')!
    const darkBtn = appGroup.querySelector<HTMLButtonElement>('[data-arkme-app-appearance-option="dark"]')!
    const previewGroup = el.querySelector('[aria-label="预览配色模式"]')!
    const previewLightBtn = [...previewGroup.querySelectorAll<HTMLButtonElement>('button')].find(btn => btn.textContent?.includes('浅色'))!
    const previewDarkBtn = [...previewGroup.querySelectorAll<HTMLButtonElement>('button')].find(btn => btn.textContent?.includes('深色'))!

    expect(darkBtn.getAttribute('aria-pressed')).toBe('true')
    expect(previewDarkBtn.getAttribute('aria-pressed')).toBe('true')

    // Preview toggle alone must NOT mutate global app appearance.
    act(() => { previewLightBtn.click() })
    expect(setTheme).not.toHaveBeenCalled()
    expect(darkBtn.getAttribute('aria-pressed')).toBe('true')
    expect(previewLightBtn.getAttribute('aria-pressed')).toBe('true')

    // Unrelated theme/change (e.g. font size update) keeps user's chosen preview edit mode.
    act(() => {
      for (const listener of listeners) listener(snapshot)
    })
    expect(darkBtn.getAttribute('aria-pressed')).toBe('true')
    expect(previewLightBtn.getAttribute('aria-pressed')).toBe('true')

    // Rejected setTheme keeps both prior app appearance AND user's manual preview edit mode.
    setTheme.mockImplementationOnce(() => undefined)
    act(() => { lightBtn.click() })
    expect(darkBtn.getAttribute('aria-pressed')).toBe('true')
    expect(previewLightBtn.getAttribute('aria-pressed')).toBe('true')

    // Successful switch writes through preferences.theme and syncs preview mode.
    act(() => { lightBtn.click() })
    expect(setTheme).toHaveBeenCalledWith('light')
    expect(lightBtn.getAttribute('aria-pressed')).toBe('true')
    expect(previewLightBtn.getAttribute('aria-pressed')).toBe('true')

    // External update (e.g. General -> Appearance) syncs back cleanly.
    act(() => {
      snapshot = { preference: 'dark', resolved: 'dark' }
      for (const listener of listeners) listener(snapshot)
    })
    expect(darkBtn.getAttribute('aria-pressed')).toBe('true')
    expect(previewDarkBtn.getAttribute('aria-pressed')).toBe('true')
  })
})
