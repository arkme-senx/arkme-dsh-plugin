// @vitest-environment jsdom
import { act, lazy, Suspense } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const { mockCallArkme } = vi.hoisted(() => {
  ;(globalThis as { __ARKME_SKIP_STANDALONE_AUTO_MOUNT__?: boolean }).__ARKME_SKIP_STANDALONE_AUTO_MOUNT__ = true
  return {
    mockCallArkme: vi.fn<(operation: string, params?: Record<string, unknown>) => Promise<unknown>>(),
  }
})

vi.mock('../src/client/api.js', async () => {
  const actual = await vi.importActual<typeof import('../src/client/api.js')>('../src/client/api.js')
  return {
    ...actual,
    callArkme: (operation: string, params?: Record<string, unknown>) => mockCallArkme(operation, params),
  }
})

import { ArkmeExtensionRecoveryNotice } from '../src/client/ArkmeExtensionRecoveryNotice.js'
import { ArkmeModelSettings } from '../src/client/ArkmeModelSettings.js'
import { ArkmeOutgoingCallHost } from '../src/client/ArkmeOutgoingCallHost.js'
import { ArkmeSettingsSurface } from '../src/client/ArkmeSettingsSurface.js'
import { StandaloneChunkErrorBoundary } from '../src/client/StandaloneChunkErrorBoundary.js'
import { StandaloneApp, createStandalonePreferences } from '../src/client/standalone-shell.js'
import { arkmeAuthStore, startArkmeAuthRevalidation } from '../src/client/auth-store.js'

let container: HTMLDivElement | undefined
let root: Root | undefined

function setWebMode(enabled: boolean): void {
  const win = window as Window & { __ARKME_WEB_MODE__?: boolean; arkmeDesktop?: unknown }
  if (enabled) {
    win.__ARKME_WEB_MODE__ = true
    delete win.arkmeDesktop
  } else {
    delete win.__ARKME_WEB_MODE__
  }
}

beforeEach(() => {
  ;(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
  mockCallArkme.mockReset()
  mockCallArkme.mockResolvedValue({})
  container = document.createElement('div')
  document.body.appendChild(container)
  root = createRoot(container)
})

afterEach(async () => {
  if (root) {
    await act(async () => { root!.unmount() })
    root = undefined
  }
  container?.remove()
  container = undefined
  setWebMode(false)
  arkmeAuthStore.setAuth({ status: 'logged-out', environment: 'prod' })
  vi.restoreAllMocks()
})

describe('Pure Web mode client hardening', () => {
  it('prevents ArkmeOutgoingCallHost from polling calls.outgoing.intent.claim while logged out and starts only after login', async () => {
    mockCallArkme.mockImplementation(async operation => {
      if (operation === 'auth.config') return { callAssetBasePath: '/arkme-self/api/call' }
      if (operation === 'calls.outgoing.intent.claim') return null
      if (operation === 'calls.receiver.prepare') return { accountUserId: 77, bootstrap: { userId: 'u77' } }
      return {}
    })

    arkmeAuthStore.setAuth({ status: 'logged-out', environment: 'prod' })
    await act(async () => {
      root!.render(<ArkmeOutgoingCallHost />)
      await new Promise(resolve => setTimeout(resolve, 60))
    })

    const loggedOutOps = mockCallArkme.mock.calls.map(call => call[0])
    expect(loggedOutOps).not.toContain('calls.outgoing.intent.claim')

    await act(async () => {
      arkmeAuthStore.setAuth({ status: 'authenticated', environment: 'prod', userId: 77 })
      await new Promise(resolve => setTimeout(resolve, 60))
    })

    const loggedInOps = mockCallArkme.mock.calls.map(call => call[0])
    expect(loggedInOps).toContain('calls.outgoing.intent.claim')
  })

  it('skips extensions.quarantine.status default fetch in pure Web mode while keeping Desktop mode active', async () => {
    setWebMode(true)
    await act(async () => {
      root!.render(<ArkmeExtensionRecoveryNotice />)
      await new Promise(resolve => setTimeout(resolve, 30))
    })
    expect(mockCallArkme.mock.calls.map(call => call[0])).not.toContain('extensions.quarantine.status')

    setWebMode(false)
    await act(async () => {
      root!.unmount()
      root = createRoot(container!)
      root.render(<ArkmeExtensionRecoveryNotice />)
      await new Promise(resolve => setTimeout(resolve, 30))
    })
    expect(mockCallArkme.mock.calls.map(call => call[0])).toContain('extensions.quarantine.status')
  })

  it('replaces the native DSH models iframe with a Web-mode desktop download hint', async () => {
    setWebMode(true)
    mockCallArkme.mockImplementation(async (op: string) => {
      if (op === 'models.hub.catalog') {
        return {
          accountScope: 'prod:77',
          revision: 1,
          categories: [],
          slots: [],
          platforms: [],
          models: [],
          custom_models: [],
          preferences: { slot_overrides: {}, billing_priority: 'official_first', auto_fallback_enabled: true },
          official_enabled: true,
        }
      }
      return { items: [] }
    })
    arkmeAuthStore.setAuth({ status: 'authenticated', environment: 'prod', userId: 77 })

    await act(async () => {
      root!.render(<ArkmeModelSettings initialTab="custom" />)
      await new Promise(resolve => setTimeout(resolve, 40))
    })

    expect(container!.querySelector('iframe')).toBeNull()
    const hint = container!.querySelector('[data-arkme-web-native-models-hint="true"]')
    expect(hint).not.toBeNull()
    expect(hint?.textContent).toContain('下载即我桌面端')
    expect(hint?.querySelector('a')?.getAttribute('href')).toBe('https://jiwo.cc/download')
  })

  it('surfaces desktop download and official website rows in Settings About in pure Web mode', async () => {
    setWebMode(true)
    await act(async () => {
      root!.render(<ArkmeSettingsSurface view="about" />)
      await new Promise(resolve => setTimeout(resolve, 20))
    })

    const links = Array.from(container!.querySelectorAll('a')).map(el => el.getAttribute('href'))
    expect(links).toContain('https://jiwo.cc/download')
    expect(links).toContain('https://jiwo.cc')
  })

  it('catches dynamic workspace chunk import failures with a localized reload recovery UI', async () => {
    const consoleErrorSpy = vi.spyOn(console, 'error').mockImplementation(() => undefined)
    const onReload = vi.fn()
    const BrokenLazy = lazy(async () => {
      throw new TypeError('Failed to fetch dynamically imported module')
    })

    await act(async () => {
      root!.render(
        <StandaloneChunkErrorBoundary locale="zh" onReload={onReload}>
          <Suspense fallback={<div>loading</div>}>
            <BrokenLazy />
          </Suspense>
        </StandaloneChunkErrorBoundary>,
      )
      await new Promise(resolve => setTimeout(resolve, 30))
    })

    const alert = container!.querySelector('[data-arkme-chunk-error="true"]')
    expect(alert).not.toBeNull()
    expect(alert?.textContent).toContain('工作台模块加载失败')
    const button = alert?.querySelector('button')
    expect(button).not.toBeNull()
    button!.click()
    expect(onReload).toHaveBeenCalledOnce()
    consoleErrorSpy.mockRestore()
  })

  it('revalidates auth state on focus and online events while logged out', async () => {
    const prevVisibility = Object.getOwnPropertyDescriptor(document, 'visibilityState')
    Object.defineProperty(document, 'visibilityState', { value: 'visible', configurable: true })
    const refreshSpy = vi.spyOn(arkmeAuthStore, 'refresh').mockImplementation(async () => {
      const next = { status: 'authenticated' as const, environment: 'prod' as const, userId: 99 }
      arkmeAuthStore.setAuth(next)
      return next
    })

    const stop = startArkmeAuthRevalidation()
    try {
      await act(async () => {
        window.dispatchEvent(new Event('focus'))
        window.dispatchEvent(new Event('online'))
        await new Promise(resolve => setTimeout(resolve, 20))
      })
      expect(refreshSpy).toHaveBeenCalledTimes(2)
      expect(arkmeAuthStore.getSnapshot().auth?.status).toBe('authenticated')
    } finally {
      stop()
      if (prevVisibility) Object.defineProperty(document, 'visibilityState', prevVisibility)
      else delete (document as { visibilityState?: string }).visibilityState
    }
  })

  it('retains logout failure feedback polling and toast rendering in StandaloneApp while logged out (R2-F1)', async () => {
    setWebMode(true)
    window.sessionStorage.removeItem('arkme:logout-failure-shown')
    let feedbackCalls = 0
    mockCallArkme.mockImplementation(async operation => {
      if (operation === 'auth.status') return { status: 'logged-out', environment: 'prod' }
      if (operation === 'auth.config') return { jiwoScanLoginEnabled: false, testLoginEnabled: false, captchaId: '' }
      if (operation === 'auth.begin') return { status: 'pending', environment: 'prod', attemptId: 'att-1', qrContent: 'https://jiwo.cc/qr' }
      if (operation === 'auth.logout.feedback') {
        feedbackCalls += 1
        if (feedbackCalls === 1) return { status: 'pending' }
        return { status: 'failed', id: 'logout-fail-1', message: '设备锁退出清理失败，请重试' }
      }
      return {}
    })

    arkmeAuthStore.setAuth({ status: 'logged-out', environment: 'prod' })
    const { preferences, localePort, dispose } = createStandalonePreferences()
    try {
      await act(async () => {
        root!.render(<StandaloneApp preferences={preferences} localePort={localePort} />)
      })
      await act(async () => {
        await new Promise(resolve => setTimeout(resolve, 650))
      })

      expect(container!.querySelector('[data-arkme-workspace-placeholder="true"]')).not.toBeNull()
      expect(container!.querySelector('[data-arkme-web-login-footer="true"]')).not.toBeNull()
      expect(feedbackCalls).toBeGreaterThanOrEqual(2)
      expect(document.body.textContent).toContain('设备锁退出清理失败，请重试')
    } finally {
      dispose()
    }
  })
})

it('uses durable desktop preferences after a fresh renderer origin and refuses failed language saves', () => {
  localStorage.clear()
  let saved = { locale: 'en' as 'en' | 'zh-CN', displayTimeZone: 'Asia/Shanghai' }
  const set = vi.fn((patch: Partial<typeof saved>) => { saved = { ...saved, ...patch }; return { ok: true, value: saved } })
  Object.assign(window, { arkmeDesktop: { presentationPreferences: { version: 1, current: saved, set } } })
  const first = createStandalonePreferences()
  expect(first.localePort.getSnapshot().active).toBe('en')
  first.localePort.setLocale('zh-CN')
  expect(saved.locale).toBe('zh-CN')
  first.dispose(); localStorage.clear()
  Object.assign(window, { arkmeDesktop: { presentationPreferences: { version: 1, current: saved, set } } })
  const restarted = createStandalonePreferences()
  expect(restarted.localePort.getSnapshot().active).toBe('zh-CN')
  set.mockReturnValueOnce({ ok: false } as ReturnType<typeof set>)
  restarted.localePort.setLocale('en')
  expect(restarted.localePort.getSnapshot().active).toBe('zh-CN')
  expect(localStorage.getItem('dsh:locale')).toBeNull()
  restarted.dispose(); delete (window as unknown as { arkmeDesktop?: unknown }).arkmeDesktop
})

it('persists desktop theme across fresh renderer origins, refuses failed saves, degrades safely on old hosts, and syncs open windows via storage events', () => {
  localStorage.clear()
  document.body.removeAttribute('data-ds-dark-theme')
  let saved: { locale?: 'en' | 'zh-CN'; displayTimeZone?: string; theme?: 'light' | 'dark' | 'system' } = {
    locale: 'zh-CN',
    theme: 'light',
  }
  const set = vi.fn((patch: Partial<typeof saved>) => { saved = { ...saved, ...patch }; return { ok: true, value: saved } })
  const read = vi.fn(() => ({ ok: true, value: saved }))
  Object.assign(window, {
    arkmeDesktop: {
      presentationPreferences: {
        version: 1,
        supportedKeys: ['locale', 'displayTimeZone', 'theme'],
        current: saved,
        read,
        set,
      },
    },
  })

  const first = createStandalonePreferences()
  expect(first.preferences.theme.getTheme().preference).toBe('light')
  expect(document.body.hasAttribute('data-ds-dark-theme')).toBe(false)
  first.preferences.theme.setTheme('dark')
  expect(saved.theme).toBe('dark')
  expect(document.body.hasAttribute('data-ds-dark-theme')).toBe(true)
  expect(document.documentElement.getAttribute('data-arkme-boot-theme')).toBe('dark')
  first.dispose()

  // Simulate full desktop restart on a new ephemeral localhost port (empty localStorage).
  localStorage.clear()
  document.body.removeAttribute('data-ds-dark-theme')
  Object.assign(window, {
    arkmeDesktop: {
      presentationPreferences: {
        version: 1,
        supportedKeys: ['locale', 'displayTimeZone', 'theme'],
        current: saved,
        read,
        set,
      },
    },
  })
  const restarted = createStandalonePreferences()
  expect(restarted.preferences.theme.getTheme().preference).toBe('dark')
  expect(document.body.hasAttribute('data-ds-dark-theme')).toBe(true)

  // Failed durable write keeps prior theme and does not mutate localStorage or DOM.
  set.mockReturnValueOnce({ ok: false } as ReturnType<typeof set>)
  restarted.preferences.theme.setTheme('light')
  expect(restarted.preferences.theme.getTheme().preference).toBe('dark')
  expect(localStorage.getItem('dsh:theme')).toBeNull()
  expect(document.body.hasAttribute('data-ds-dark-theme')).toBe(true)

  // Cross-window storage event updates open auxiliary windows.
  const themeListener = vi.fn()
  const stopTheme = restarted.preferences.on('theme/change', themeListener)
  saved = { ...saved, theme: 'light' }
  localStorage.setItem('dsh:theme', 'light')
  window.dispatchEvent(new StorageEvent('storage', { key: 'dsh:theme', newValue: 'light' }))
  expect(restarted.preferences.theme.getTheme().preference).toBe('light')
  expect(document.body.hasAttribute('data-ds-dark-theme')).toBe(false)
  expect(themeListener).toHaveBeenCalledWith({ preference: 'light', resolved: 'light' })
  stopTheme()
  restarted.dispose()

  // Cross-window authoritative host broadcast syncs open auxiliary windows even when
  // localStorage already contains the target value (stale preload race) or throws QuotaExceededError.
  saved = { ...saved, theme: 'dark' }
  const hostListeners = new Set<(value: { locale?: 'en' | 'zh-CN'; theme?: 'light' | 'dark' | 'system' }) => void>()
  const onChanged = vi.fn((listener: (value: { locale?: 'en' | 'zh-CN'; theme?: 'light' | 'dark' | 'system' }) => void) => {
    hostListeners.add(listener)
    return () => { hostListeners.delete(listener) }
  })
  localStorage.setItem('dsh:theme', 'dark')
  Object.assign(window, {
    arkmeDesktop: {
      presentationPreferences: {
        version: 1,
        supportedKeys: ['locale', 'displayTimeZone', 'theme'],
        current: { locale: 'zh-CN', theme: 'dark' },
        read: () => ({ ok: true, value: saved }),
        set,
        onChanged,
      },
    },
  })
  const aux = createStandalonePreferences()
  expect(aux.preferences.theme.getTheme().preference).toBe('dark')
  expect(document.body.hasAttribute('data-ds-dark-theme')).toBe(true)
  const auxListener = vi.fn()
  const stopAux = aux.preferences.on('theme/change', auxListener)
  const setItemSpy = vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
    throw new DOMException('QuotaExceededError', 'QuotaExceededError')
  })
  try {
    saved = { ...saved, theme: 'light' }
    for (const listener of hostListeners) listener({ locale: 'zh-CN', theme: 'light' })
    expect(aux.preferences.theme.getTheme().preference).toBe('light')
    expect(document.body.hasAttribute('data-ds-dark-theme')).toBe(false)
    expect(auxListener).toHaveBeenLastCalledWith({ preference: 'light', resolved: 'light' })

    // Even though localStorage still holds stale 'dark' (no storage event possible),
    // switching back to 'dark' still updates the auxiliary window via host IPC broadcast.
    saved = { ...saved, theme: 'dark' }
    for (const listener of hostListeners) listener({ locale: 'zh-CN', theme: 'dark' })
    expect(aux.preferences.theme.getTheme().preference).toBe('dark')
    expect(document.body.hasAttribute('data-ds-dark-theme')).toBe(true)
    expect(auxListener).toHaveBeenLastCalledWith({ preference: 'dark', resolved: 'dark' })
  } finally {
    setItemSpy.mockRestore()
    stopAux()
    aux.dispose()
  }
  expect(hostListeners.size).toBe(0)

  // Older host (3.0.48 without supportedKeys) must not fail when switching theme locally.
  localStorage.clear()
  const legacySet = vi.fn(() => ({ ok: false, error: 'Invalid patch' }))
  Object.assign(window, {
    arkmeDesktop: {
      presentationPreferences: { version: 1, current: { locale: 'zh-CN' }, set: legacySet },
    },
  })
  const legacy = createStandalonePreferences()
  legacy.preferences.theme.setTheme('dark')
  expect(legacySet).not.toHaveBeenCalled()
  expect(legacy.preferences.theme.getTheme().preference).toBe('dark')
  expect(localStorage.getItem('dsh:theme')).toBe('dark')
  expect(document.body.hasAttribute('data-ds-dark-theme')).toBe(true)
  legacy.dispose()
  delete (window as unknown as { arkmeDesktop?: unknown }).arkmeDesktop
  document.body.removeAttribute('data-ds-dark-theme')
})
