// @vitest-environment jsdom
import { act } from 'react'
import { createRoot } from 'react-dom/client'
;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
import { afterEach, describe, expect, it, vi } from 'vitest'
import { buildDesktopBridgeScript, injectDesktopPreviewHead } from '../../src/miniapps/desktop-runtime.js'
import type { DesktopMiniAppSessionSummary } from '../../src/miniapps/desktop-runtime.js'
import { ArkmeMiniAppPlayerModal } from '../../src/client/ArkmeMiniAppPlayerModal.js'

vi.mock('../../src/client/api.js', () => ({
  callArkme: vi.fn().mockResolvedValue({}),
}))

function makeCalendarSession(overrides: Partial<DesktopMiniAppSessionSummary> = {}): DesktopMiniAppSessionSummary {
  return {
    sessionId: 'sess-cal-dark-1',
    extensionId: 'mp-725b9b53e9084440afa721fb5081139e',
    version: '2.0.2',
    name: '即我日历',
    sourceKind: 'published',
    previewUrl: 'http://127.0.0.1:43210/miniapp-preview/sess-cal-dark-1/index.html',
    grantsConfirmed: true,
    permissions: [
      { scope: 'record:read', required: true, default_range: 'all', reason: '读取非私密快记分布' },
    ],
    grantedPermissions: [
      { scope: 'record:read', range: 'all' },
    ],
    display: {
      theme: 'auto',
      layout: 'responsive',
      ui_kit: 'arkme-v1',
      navigation_title: '即我日历',
    },
    ...overrides,
  }
}

afterEach(() => {
  document.body.removeAttribute('data-ds-dark-theme')
  document.body.innerHTML = ''
  vi.restoreAllMocks()
})

describe('Desktop MiniApp dark mode boot & live host theme sync', () => {
  it('injects data-arkme-theme, data-scheme, and dark CSS tokens on first paint', () => {
    const html = '<!doctype html><html lang="zh-CN"><head><title>Cal</title></head><body></body></html>'
    const darkOut = injectDesktopPreviewHead(html, { theme: 'auto', layout: 'responsive', ui_kit: 'arkme-v1' }, 'dark')
    expect(darkOut).toContain('data-arkme-theme="dark"')
    expect(darkOut).toContain('data-scheme="dark"')
    expect(darkOut).toContain('color-scheme:dark')
    expect(darkOut).toContain('--arkme-page:#111317')
    expect(darkOut).toContain('--arkme-surface:#1C1F26')

    const lightOut = injectDesktopPreviewHead(html, { theme: 'auto', layout: 'responsive', ui_kit: 'arkme-v1' }, 'light')
    expect(lightOut).toContain('data-arkme-theme="light"')
    expect(lightOut).toContain('data-scheme="light"')
    expect(lightOut).toContain('color-scheme:light')
  })

  it('overwrites pre-existing opposite html theme attributes and supports fragments without <html> tag', async () => {
    const conflictingHtml = '<!doctype html><html lang="zh-CN" x-data-scheme="keep" data-scheme="light" data-arkme-theme="light"><head></head><body></body></html>'
    const darkOut = injectDesktopPreviewHead(conflictingHtml, { theme: 'auto', layout: 'responsive' }, 'dark')
    expect(darkOut).toContain('data-arkme-theme="dark"')
    expect(darkOut).toContain('data-scheme="dark"')
    expect(darkOut).toContain('x-data-scheme="keep"')
    expect(darkOut).not.toContain(' data-arkme-theme="light"')
    expect(darkOut).not.toContain(' data-scheme="light"')

    const fragmentHtml = '<head><title>Fragment</title></head><body>Hi</body>'
    const fragDark = injectDesktopPreviewHead(fragmentHtml, { theme: 'auto' }, 'dark')
    expect(fragDark).toContain('data-arkme-theme-mode="dark"')

    // Execute generated desktop bridge script in jsdom to verify real runtime getTheme & set_theme contract
    const bridge = buildDesktopBridgeScript('sess-frag', { theme: 'auto' })
    const styleEl = document.createElement('style')
    styleEl.setAttribute('data-arkme-theme', 'v1')
    styleEl.setAttribute('data-arkme-theme-mode', 'dark')
    document.head.appendChild(styleEl)
    document.documentElement.removeAttribute('data-arkme-theme')
    document.documentElement.removeAttribute('data-scheme')
    delete (window as unknown as Record<string, unknown>).__ARKME_DESKTOP_MP_INSTALLED__
    delete (window as unknown as Record<string, unknown>).mp
    const origParentDesc = Object.getOwnPropertyDescriptor(window, 'parent')
    const fakeParent = { postMessage: vi.fn() }
    Object.defineProperty(window, 'parent', { configurable: true, value: fakeParent })
    try {
      // eslint-disable-next-line no-new-func
      new Function(bridge)()
      expect(document.documentElement.getAttribute('data-arkme-theme')).toBe('dark')
      expect(document.documentElement.getAttribute('data-scheme')).toBe('dark')
      const mpObj = (window as unknown as {
        mp: {
          ui: { getTheme: () => Promise<{ mode: string; scheme: string; surface: string }> }
          onEvent: (ev: string, fn: (p: { mode?: string; scheme?: string }) => void) => void
        }
      }).mp
      const receivedEvents: Array<{ mode?: string; scheme?: string }> = []
      mpObj.onEvent('theme.changed', (p) => receivedEvents.push(p))
      const bootTheme = await mpObj.ui.getTheme()
      expect(bootTheme.mode).toBe('dark')
      expect(bootTheme.scheme).toBe('dark')

      window.dispatchEvent(new MessageEvent('message', {
        source: fakeParent as unknown as MessageEventSource,
        data: { __arkme_miniapp_audit_cmd__: 'set_theme', sessionId: 'sess-frag', themeMode: 'light' },
      }))
      const liveTheme = await mpObj.ui.getTheme()
      expect(liveTheme.mode).toBe('light')
      expect(liveTheme.scheme).toBe('light')
      expect(document.documentElement.getAttribute('data-arkme-theme')).toBe('light')
      expect(document.documentElement.getAttribute('data-scheme')).toBe('light')
      expect(receivedEvents.some((e) => e.mode === 'light' && e.scheme === 'light')).toBe(true)
    } finally {
      if (origParentDesc) Object.defineProperty(window, 'parent', origParentDesc)
      else Object.defineProperty(window, 'parent', { configurable: true, value: window })
      styleEl.remove()
      document.documentElement.removeAttribute('data-arkme-theme')
      document.documentElement.removeAttribute('data-scheme')
      delete (window as unknown as Record<string, unknown>).__ARKME_DESKTOP_MP_INSTALLED__
      delete (window as unknown as Record<string, unknown>).mp
    }
  })

  it('respects explicit display.theme light declaration even when host is dark', async () => {
    document.body.setAttribute('data-ds-dark-theme', 'dark')
    const host = document.createElement('div')
    document.body.appendChild(host)
    const root = createRoot(host)
    await act(async () => {
      root.render(
        <ArkmeMiniAppPlayerModal
          session={makeCalendarSession({
            display: { theme: 'light', layout: 'responsive', ui_kit: 'arkme-v1' },
          })}
          presentation="window"
          onClose={() => {}}
        />,
      )
    })
    const iframe = host.querySelector('iframe')!
    expect(iframe.getAttribute('src')).toContain('theme=light')
    expect(host.querySelector('[data-miniapp-theme-mode]')?.getAttribute('data-miniapp-theme-mode')).toBe('light')
    await act(async () => {
      root.unmount()
    })
  })

  it('normalizes existing theme query param, respects manual override priority, restores host theme on devPreview close, resyncs onLoad and session switch', async () => {
    document.body.setAttribute('data-ds-dark-theme', 'dark')
    const host = document.createElement('div')
    document.body.appendChild(host)
    const root = createRoot(host)

    await act(async () => {
      root.render(
        <ArkmeMiniAppPlayerModal
          session={makeCalendarSession({
            previewUrl: 'http://127.0.0.1:43210/miniapp-preview/sess-cal-dark-1/index.html?theme=light&from=cal#top',
          })}
          presentation="modal"
          onClose={() => {}}
        />,
      )
    })

    const iframe = document.body.querySelector('iframe')!
    const src = iframe.getAttribute('src') ?? ''
    expect(src).toContain('from=cal')
    expect(src).toContain('theme=dark')
    expect(src).not.toContain('theme=light')
    expect(src).toContain('#top')

    const posted: Array<{ __arkme_miniapp_audit_cmd__?: string; themeMode?: string }> = []
    Object.defineProperty(iframe, 'contentWindow', {
      configurable: true,
      value: { postMessage: (msg: unknown) => posted.push(msg as { __arkme_miniapp_audit_cmd__?: string; themeMode?: string }) },
    })

    // Fire iframe load event -> host resyncs current theme via set_theme
    await act(async () => {
      iframe.dispatchEvent(new Event('load'))
      await Promise.resolve()
    })
    expect(posted.some((m) => m.__arkme_miniapp_audit_cmd__ === 'set_theme' && m.themeMode === 'dark')).toBe(true)

    // Open DevPreview toolbar, then click manual light theme override
    const devPreviewBtn = Array.from(document.body.querySelectorAll('button')).find((b) => b.textContent?.includes('开发预览'))
    expect(devPreviewBtn).toBeDefined()
    await act(async () => {
      devPreviewBtn!.click()
      await Promise.resolve()
    })
    const lightBtn = document.body.querySelector('button[data-miniapp-theme-btn="light"]') as HTMLButtonElement | null
    expect(lightBtn).not.toBeNull()
    posted.length = 0
    await act(async () => {
      lightBtn!.click()
      await Promise.resolve()
    })
    expect(document.body.querySelector('[data-miniapp-theme-mode]')?.getAttribute('data-miniapp-theme-mode')).toBe('light')
    expect(posted.some((m) => m.__arkme_miniapp_audit_cmd__ === 'set_theme' && m.themeMode === 'light')).toBe(true)

    // Host toggles body theme while manual override is active -> manual override wins
    posted.length = 0
    await act(async () => {
      document.body.removeAttribute('data-ds-dark-theme')
      await Promise.resolve()
      document.body.setAttribute('data-ds-dark-theme', 'dark')
      await Promise.resolve()
    })
    expect(document.body.querySelector('[data-miniapp-theme-mode]')?.getAttribute('data-miniapp-theme-mode')).toBe('light')
    expect(posted.filter((m) => m.__arkme_miniapp_audit_cmd__ === 'set_theme')).toHaveLength(0)

    // Closing DevPreview clears manual override and resyncs back to host dark theme
    posted.length = 0
    await act(async () => {
      devPreviewBtn!.click()
      await Promise.resolve()
    })
    expect(document.body.querySelector('[data-miniapp-theme-mode]')?.getAttribute('data-miniapp-theme-mode')).toBe('dark')
    expect(posted.some((m) => m.__arkme_miniapp_audit_cmd__ === 'set_theme' && m.themeMode === 'dark')).toBe(true)

    // Re-enable manual light override, then switch to a new session -> boots fresh from host dark theme
    await act(async () => {
      devPreviewBtn!.click()
      await Promise.resolve()
    })
    const lightBtn2 = document.body.querySelector('button[data-miniapp-theme-btn="light"]') as HTMLButtonElement | null
    await act(async () => {
      lightBtn2!.click()
      await Promise.resolve()
    })
    expect(document.body.querySelector('[data-miniapp-theme-mode]')?.getAttribute('data-miniapp-theme-mode')).toBe('light')

    await act(async () => {
      root.render(
        <ArkmeMiniAppPlayerModal
          session={makeCalendarSession({
            sessionId: 'sess-cal-dark-2',
            previewUrl: 'http://127.0.0.1:43210/miniapp-preview/sess-cal-dark-2/index.html?theme=light',
          })}
          presentation="modal"
          onClose={() => {}}
        />,
      )
    })
    const iframe2 = document.body.querySelector('iframe')!
    expect(iframe2.getAttribute('src')).toContain('theme=dark')
    expect(document.body.querySelector('[data-miniapp-theme-mode]')?.getAttribute('data-miniapp-theme-mode')).toBe('dark')

    await act(async () => {
      root.unmount()
    })
  })

  it('boots iframe with theme=dark when host body has data-ds-dark-theme and live-syncs theme toggles without reloading iframe', async () => {
    document.body.setAttribute('data-ds-dark-theme', 'dark')
    const host = document.createElement('div')
    document.body.appendChild(host)
    const root = createRoot(host)

    await act(async () => {
      root.render(
        <ArkmeMiniAppPlayerModal
          session={makeCalendarSession()}
          presentation="window"
          onClose={() => {}}
        />,
      )
    })

    const iframe = host.querySelector('iframe')
    expect(iframe).not.toBeNull()
    const initialSrc = iframe!.getAttribute('src') ?? ''
    expect(initialSrc).toContain('theme=dark')
    expect(initialSrc).toContain('r=0')
    expect(iframe!.style.background).toContain('rgb(17, 19, 23)')
    expect(host.querySelector('[data-miniapp-theme-mode]')?.getAttribute('data-miniapp-theme-mode')).toBe('dark')

    const posted: unknown[] = []
    Object.defineProperty(iframe!, 'contentWindow', {
      configurable: true,
      value: { postMessage: (msg: unknown) => posted.push(msg) },
    })

    await act(async () => {
      document.body.removeAttribute('data-ds-dark-theme')
      await Promise.resolve()
    })

    expect(host.querySelector('[data-miniapp-theme-mode]')?.getAttribute('data-miniapp-theme-mode')).toBe('light')
    expect(iframe!.getAttribute('src')).toBe(initialSrc)
    expect(
      posted.some(
        (m) =>
          (m as { __arkme_miniapp_audit_cmd__?: string; themeMode?: string }).__arkme_miniapp_audit_cmd__ === 'set_theme' &&
          (m as { themeMode?: string }).themeMode === 'light',
      ),
    ).toBe(true)

    await act(async () => {
      document.body.setAttribute('data-ds-dark-theme', 'dark')
      await Promise.resolve()
    })

    expect(host.querySelector('[data-miniapp-theme-mode]')?.getAttribute('data-miniapp-theme-mode')).toBe('dark')
    expect(
      posted.some(
        (m) =>
          (m as { __arkme_miniapp_audit_cmd__?: string; themeMode?: string }).__arkme_miniapp_audit_cmd__ === 'set_theme' &&
          (m as { themeMode?: string }).themeMode === 'dark',
      ),
    ).toBe(true)

    await act(async () => {
      root.unmount()
    })
  })
})
