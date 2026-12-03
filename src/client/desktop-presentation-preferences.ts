import { useSyncExternalStore } from 'react'

type Patch = { locale?: 'zh-CN' | 'en'; displayTimeZone?: string }
type Bridge = { version: 1; current: Patch; read?(): { ok: boolean; value?: Patch }; set(patch: Patch): { ok: boolean; error?: string; value?: Patch } }
function bridge(): Bridge | undefined {
  if (typeof window === 'undefined') return
  const value = (window as unknown as { arkmeDesktop?: { presentationPreferences?: Bridge } }).arkmeDesktop?.presentationPreferences
  return value?.version === 1 ? value : undefined
}
let error = ''
const listeners = new Set<() => void>()
const subscribe = (listener: () => void) => { listeners.add(listener); return () => { listeners.delete(listener) } }
function publish(message: string) { error = message; for (const listener of listeners) listener() }
const snapshots = new WeakMap<Bridge, Patch>()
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
  } catch { /* Use the native snapshot without browser storage. */ }
  return current
}
/** Native storage acknowledges before selection is applied; browser profiles retain their existing owner. */
export function saveDesktopPresentationPreference(patch: Patch): boolean {
  const native = bridge()
  if (!native) return true
  try {
    const result = native.set(patch)
    if (!result.ok) throw new Error(result.error)
    snapshots.set(native, { ...readDesktopPresentationPreference(), ...patch, ...result.value })
    publish('')
    return true
  } catch { publish('本机设置保存失败，请重新选择后重试'); return false }
}
export function useDesktopPresentationSaveError(): string { return useSyncExternalStore(subscribe, () => error, () => '') }
