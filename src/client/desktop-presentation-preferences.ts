import { useSyncExternalStore } from 'react'

export type DesktopThemePreference = 'light' | 'dark' | 'system'
type PreferenceKey = 'locale' | 'displayTimeZone' | 'theme'
type Patch = { locale?: 'zh-CN' | 'en'; displayTimeZone?: string; theme?: DesktopThemePreference }
type Bridge = {
  version: 1
  supportedKeys?: readonly string[]
  current: Patch
  read?(): { ok: boolean; value?: Patch }
  set(patch: Patch): { ok: boolean; error?: string; value?: Patch }
  onChanged?(listener: (value: Patch) => void): () => void
}
function bridge(): Bridge | undefined {
  if (typeof window === 'undefined') return
  const value = (window as unknown as { arkmeDesktop?: { presentationPreferences?: Bridge } }).arkmeDesktop?.presentationPreferences
  return value?.version === 1 ? value : undefined
}
export function supportsDesktopPresentationPreferenceKey(key: PreferenceKey): boolean {
  const native = bridge()
  if (!native) return false
  if (Array.isArray(native.supportedKeys)) return native.supportedKeys.includes(key)
  return key === 'locale' || key === 'displayTimeZone'
}
function normalizePatch(value: unknown): Patch {
  if (!value || typeof value !== 'object') return {}
  const raw = value as Record<string, unknown>
  const result: Patch = {}
  if (raw.locale === 'zh-CN' || raw.locale === 'en') result.locale = raw.locale
  if (typeof raw.displayTimeZone === 'string' && raw.displayTimeZone.length > 0) result.displayTimeZone = raw.displayTimeZone
  if (raw.theme === 'light' || raw.theme === 'dark' || raw.theme === 'system') result.theme = raw.theme
  return result
}
let error = ''
const listeners = new Set<() => void>()
const subscribe = (listener: () => void) => { listeners.add(listener); return () => { listeners.delete(listener) } }
function publish(message: string) { error = message; for (const listener of listeners) listener() }
const snapshots = new WeakMap<Bridge, Patch>()
export function subscribeDesktopPresentationPreferences(listener: (value: Patch) => void): () => void {
  const native = bridge()
  if (!native?.onChanged) return () => undefined
  return native.onChanged(incoming => {
    const next = normalizePatch(incoming)
    snapshots.set(native, { ...(snapshots.get(native) ?? native.current), ...next })
    listener(next)
  })
}
export function readDesktopPresentationPreference(): Patch {
  const native = bridge()
  if (!native) return {}
  try {
    const latest = native.read?.()
    if (latest?.ok && latest.value) return latest.value
  } catch { /* Retain the last known values if the owner is temporarily unavailable. */ }
  const current = { ...(snapshots.get(native) ?? native.current) }
  // Preload seeded these from the file; storage events keep other open windows current.
  try {
    const locale = window.localStorage.getItem('dsh:locale')
    if (locale === 'en' || locale === 'zh-CN') current.locale = locale
    const zone = window.localStorage.getItem('arkme.display-time-zone.v1')
    if (zone) current.displayTimeZone = zone
    if (supportsDesktopPresentationPreferenceKey('theme')) {
      const theme = window.localStorage.getItem('dsh:theme')
      if (theme === 'light' || theme === 'dark' || theme === 'system') current.theme = theme
    }
  } catch { /* Use the native snapshot without browser storage. */ }
  return current
}
/** Native storage acknowledges before selection is applied; browser profiles and older hosts retain browser storage for unsupported keys. */
export function saveDesktopPresentationPreference(patch: Patch): boolean {
  const native = bridge()
  if (!native) return true
  const supportedPatch: Patch = {}
  if (patch.locale !== undefined && supportsDesktopPresentationPreferenceKey('locale')) supportedPatch.locale = patch.locale
  if (patch.displayTimeZone !== undefined && supportsDesktopPresentationPreferenceKey('displayTimeZone')) supportedPatch.displayTimeZone = patch.displayTimeZone
  if (patch.theme !== undefined && supportsDesktopPresentationPreferenceKey('theme')) supportedPatch.theme = patch.theme
  if (Object.keys(supportedPatch).length === 0) return true
  try {
    const result = native.set(supportedPatch)
    if (!result.ok) throw new Error(result.error)
    snapshots.set(native, { ...readDesktopPresentationPreference(), ...supportedPatch, ...result.value })
    publish('')
    return true
  } catch { publish('本机设置保存失败，请重新选择后重试'); return false }
}
export function useDesktopPresentationSaveError(): string { return useSyncExternalStore(subscribe, () => error, () => '') }
