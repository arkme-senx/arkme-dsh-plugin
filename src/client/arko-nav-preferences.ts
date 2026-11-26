import { useCallback, useSyncExternalStore } from 'react'

export type ArkoConversationNavMode = 'dropdown' | 'sidebar'

const STORAGE_KEY = 'arkme.arko.nav-mode.v1'

function readStoredNavMode(): ArkoConversationNavMode {
  try {
    if (typeof window === 'undefined' || !window.localStorage) return 'dropdown'
    const raw = window.localStorage.getItem(STORAGE_KEY)
    return raw === 'sidebar' ? 'sidebar' : 'dropdown'
  } catch {
    return 'dropdown'
  }
}

function writeStoredNavMode(mode: ArkoConversationNavMode): void {
  try {
    if (typeof window === 'undefined' || !window.localStorage) return
    window.localStorage.setItem(STORAGE_KEY, mode)
  } catch {
    // Ignore storage quota / private mode failures.
  }
}

class ArkoNavPreferencesStore {
  private mode: ArkoConversationNavMode = readStoredNavMode()
  private readonly listeners = new Set<() => void>()

  readonly getMode = (): ArkoConversationNavMode => this.mode

  readonly subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener)
    return () => { this.listeners.delete(listener) }
  }

  setMode(next: ArkoConversationNavMode): void {
    const normalized: ArkoConversationNavMode = next === 'sidebar' ? 'sidebar' : 'dropdown'
    if (this.mode === normalized) return
    this.mode = normalized
    writeStoredNavMode(normalized)
    for (const listener of [...this.listeners]) {
      try { listener() } catch { /* ignore */ }
    }
  }
}

export const arkoNavPreferencesStore = new ArkoNavPreferencesStore()

export function useArkoNavMode(): [ArkoConversationNavMode, (next: ArkoConversationNavMode) => void] {
  const mode = useSyncExternalStore(
    arkoNavPreferencesStore.subscribe,
    arkoNavPreferencesStore.getMode,
    arkoNavPreferencesStore.getMode,
  )
  const setMode = useCallback((next: ArkoConversationNavMode) => {
    arkoNavPreferencesStore.setMode(next)
  }, [])
  return [mode, setMode]
}
