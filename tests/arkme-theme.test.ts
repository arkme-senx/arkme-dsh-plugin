import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import { DEFAULT_APPEARANCE_THEME, messageCardLayoutFromPreset } from '../src/appearance-theme.js'
import { buildDesktopAppearanceThemeCss } from '../src/client/appearance-theme-store.js'
import { arkmeTheme } from '../src/client/arkme-theme.js'

describe('Arkme theme contract', () => {
  it('delegates theme-sensitive colors to DSH semantic tokens', () => {
    const themeSensitive = [
      arkmeTheme.base, arkmeTheme.layer1, arkmeTheme.layer2, arkmeTheme.layer3,
      arkmeTheme.sidebar, arkmeTheme.input, arkmeTheme.menu,
      arkmeTheme.subtle,
      arkmeTheme.elevated, arkmeTheme.primaryAction, arkmeTheme.onPrimaryAction,
      arkmeTheme.hover, arkmeTheme.active,
      arkmeTheme.text, arkmeTheme.secondary, arkmeTheme.tertiary, arkmeTheme.caption,
      arkmeTheme.border, arkmeTheme.borderSoft, arkmeTheme.accentSoft,
      arkmeTheme.infoSoft, arkmeTheme.dangerSoft, arkmeTheme.warningSoft,
    ]

    expect(themeSensitive.every(value => value.startsWith('var(--dsw-'))).toBe(true)
    expect(arkmeTheme.messageOther).toContain('--arkme-chat-other-bubble')
    expect(arkmeTheme.messageOther).toContain('--dsw-specific-bubble')
    expect(arkmeTheme.messageOwn).toContain('--arkme-chat-self-bubble')
    expect(arkmeTheme.messageOwn).toContain('--dsw-alias-state-business-tertiary')
    expect(arkmeTheme.primaryAction).toContain('--dsw-alias-button-primary-fill')
    expect(arkmeTheme.onPrimaryAction).toContain('--dsw-alias-label-primary-inverted')
  })

  it('keeps DSH as the only theme owner', () => {
    expect(Object.values(arkmeTheme).join('\n')).not.toContain('prefers-color-scheme')
    expect(Object.values(arkmeTheme).join('\n')).not.toContain('data-ds-dark-theme')
  })

  it('uses the client-compatible DSH bubble color for received messages', () => {
    expect(arkmeTheme.messageOther).toContain('--dsw-specific-bubble')
    expect(arkmeTheme.messageOther).not.toContain('--dsw-alias-bg-subtle')
  })

  it('matches boolean data-ds-dark-theme attributes used by both DSH and Standalone shells', () => {
    const baseCss = readFileSync(new URL('../src/client/arkme-base-theme.css', import.meta.url), 'utf8')
    const appearanceCss = buildDesktopAppearanceThemeCss(
      DEFAULT_APPEARANCE_THEME,
      messageCardLayoutFromPreset('classic'),
      { fontScale: 'standard', layoutComfort: 'standard' },
    )
    expect(baseCss).toContain('body[data-ds-dark-theme] {')
    expect(baseCss).not.toContain('data-ds-dark-theme="dark"')
    expect(appearanceCss).toContain('body[data-ds-dark-theme] {')
    expect(appearanceCss).not.toContain('data-ds-dark-theme="dark"')
  })
})
