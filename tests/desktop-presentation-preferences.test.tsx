// @vitest-environment jsdom
import { afterEach, expect, it, vi } from 'vitest'
afterEach(() => { vi.unstubAllGlobals(); vi.resetModules(); localStorage.clear(); delete (window as unknown as { arkmeDesktop?: unknown }).arkmeDesktop })
it('restores the display time zone from desktop storage on a fresh origin and keeps the previous choice on failure', async () => {
  const set = vi.fn().mockReturnValue({ ok: true, value: { displayTimeZone: 'system' } })
  Object.assign(window, { arkmeDesktop: { presentationPreferences: { version: 1, current: { displayTimeZone: 'Asia/Shanghai' }, set } } })
  const zone = await import('../src/client/display-time-zone.js')
  expect(zone.getArkmeDisplayTimeZone()).toBe('Asia/Shanghai')
  zone.setArkmeDisplayTimeZone('system')
  expect(set).toHaveBeenCalledWith({ displayTimeZone: 'system' }); expect(zone.getArkmeDisplayTimeZone()).toBeUndefined()
  set.mockReturnValue({ ok: false })
  zone.setArkmeDisplayTimeZone('America/Los_Angeles')
  expect(zone.getArkmeDisplayTimeZone()).toBeUndefined(); expect(localStorage.getItem('arkme.display-time-zone.v1')).toBe('system')
})
it('accepts storage changes from another window rather than reverting to its bootstrap snapshot', async () => {
  Object.assign(window, { arkmeDesktop: { presentationPreferences: { version: 1, current: { displayTimeZone: 'Asia/Shanghai' }, set: vi.fn() } } })
  const zone = await import('../src/client/display-time-zone.js'); const listener = vi.fn(); const stop = zone.subscribeArkmeTimeZone(listener)
  localStorage.setItem('arkme.display-time-zone.v1', 'America/Los_Angeles')
  window.dispatchEvent(new StorageEvent('storage', { key: 'arkme.display-time-zone.v1' }))
  expect(zone.getArkmeDisplayTimeZone()).toBe('America/Los_Angeles'); expect(listener).toHaveBeenCalledOnce(); stop()
})
it('retains browser-profile storage for older hosts and Web', async () => {
  const zone = await import('../src/client/display-time-zone.js'); zone.setArkmeDisplayTimeZone('Asia/Shanghai')
  expect(localStorage.getItem('arkme.display-time-zone.v1')).toBe('Asia/Shanghai')
  vi.resetModules(); expect((await import('../src/client/display-time-zone.js')).getArkmeDisplayTimeZone()).toBe('Asia/Shanghai')
})

it('reads the native owner after another window changes settings and browser storage is cleared', async () => {
  let value = { locale: 'en' as 'en' | 'zh-CN', displayTimeZone: 'Asia/Shanghai', theme: 'dark' as 'light' | 'dark' | 'system' }
  Object.assign(window, {
    arkmeDesktop: {
      presentationPreferences: {
        version: 1,
        supportedKeys: ['locale', 'displayTimeZone', 'theme'],
        current: value,
        read: () => ({ ok: true, value }),
        set: vi.fn(),
      },
    },
  })
  const prefs = await import('../src/client/desktop-presentation-preferences.js')
  expect(prefs.readDesktopPresentationPreference()).toEqual(value)
  value = { locale: 'zh-CN', displayTimeZone: 'system', theme: 'light' }; localStorage.clear()
  expect(prefs.readDesktopPresentationPreference()).toEqual(value)
})

it('skips native theme IPC writes on older hosts without theme capability while preserving locale and time zone writes', async () => {
  const set = vi.fn((patch: Record<string, unknown>) => {
    if ('theme' in patch) return { ok: false, error: 'Invalid patch' }
    return { ok: true, value: patch }
  })
  Object.assign(window, { arkmeDesktop: { presentationPreferences: { version: 1, current: { locale: 'zh-CN' }, set } } })
  const prefs = await import('../src/client/desktop-presentation-preferences.js')
  expect(prefs.supportsDesktopPresentationPreferenceKey('locale')).toBe(true)
  expect(prefs.supportsDesktopPresentationPreferenceKey('displayTimeZone')).toBe(true)
  expect(prefs.supportsDesktopPresentationPreferenceKey('theme')).toBe(false)
  expect(prefs.saveDesktopPresentationPreference({ theme: 'dark' })).toBe(true)
  expect(set).not.toHaveBeenCalled()
  expect(prefs.saveDesktopPresentationPreference({ locale: 'en', theme: 'dark' })).toBe(true)
  expect(set).toHaveBeenCalledWith({ locale: 'en' })
})

it('persists theme through native desktop storage when advertised in supportedKeys and rejects failures', async () => {
  const set = vi.fn().mockReturnValue({ ok: true, value: { theme: 'dark' } })
  Object.assign(window, {
    arkmeDesktop: {
      presentationPreferences: {
        version: 1,
        supportedKeys: ['locale', 'displayTimeZone', 'theme'],
        current: { theme: 'light' },
        set,
      },
    },
  })
  const prefs = await import('../src/client/desktop-presentation-preferences.js')
  expect(prefs.supportsDesktopPresentationPreferenceKey('theme')).toBe(true)
  expect(prefs.saveDesktopPresentationPreference({ theme: 'dark' })).toBe(true)
  expect(set).toHaveBeenCalledWith({ theme: 'dark' })
  set.mockReturnValueOnce({ ok: false, error: 'disk full' })
  expect(prefs.saveDesktopPresentationPreference({ theme: 'light' })).toBe(false)
})
