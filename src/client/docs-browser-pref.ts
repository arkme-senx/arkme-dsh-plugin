// PARITY_SPEC: docs/feature-parity/miniapp-desktop-window.md
/**
 * Per-account preference for opening Jotmo Docs directly in the system browser
 * instead of the default Desktop first-party online Docs MiniApp window.
 * Defaults to `false` (Desktop MiniApp window is primary; users can always jump
 * to the system browser from the toolbar / `···` menu at any time).
 */
const STORAGE_KEY_PREFIX = 'arkme.docsAlwaysOpenInBrowser.v1:'

const listeners = new Set<() => void>()
const memoryCache = new Map<string, boolean>()
let storageSyncInstalled = false

function ensureStorageSync(): void {
  if (storageSyncInstalled || typeof window === 'undefined' || typeof window.addEventListener !== 'function') return
  storageSyncInstalled = true
  window.addEventListener('storage', (ev) => {
    if (!ev.key || ev.key.startsWith(STORAGE_KEY_PREFIX)) {
      if (ev.key) memoryCache.delete(ev.key)
      else memoryCache.clear()
      emit()
    }
  })
}

function storageKey(accountKey: string | undefined): string | undefined {
  const clean = accountKey?.trim()
  return clean ? `${STORAGE_KEY_PREFIX}${clean}` : undefined
}

function readPersisted(accountKey: string | undefined): boolean {
  const key = storageKey(accountKey)
  if (!key) return false
  ensureStorageSync()
  if (memoryCache.has(key)) return memoryCache.get(key) === true
  try {
    if (typeof window !== 'undefined' && window.localStorage) {
      const raw = window.localStorage.getItem(key)
      const val = raw === '1' || raw === 'true'
      memoryCache.set(key, val)
      return val
    }
  } catch {
    // Cache default fallback so private browsing does not repeatedly throw on render.
    memoryCache.set(key, false)
  }
  return false
}

function emit(): void {
  for (const listener of listeners) {
    try {
      listener()
    } catch {
      // Ignore subscriber errors
    }
  }
}

export const arkmeDocsBrowserPref = {
  subscribe(listener: () => void): () => void {
    listeners.add(listener)
    return () => {
      listeners.delete(listener)
    }
  },
  alwaysOpenInBrowser(accountKey: string | undefined): boolean {
    return readPersisted(accountKey)
  },
  setAlwaysOpenInBrowser(accountKey: string | undefined, enabled: boolean): void {
    const key = storageKey(accountKey)
    if (!key) return
    memoryCache.set(key, enabled)
    try {
      if (typeof window !== 'undefined' && window.localStorage) {
        if (enabled) window.localStorage.setItem(key, '1')
        else window.localStorage.removeItem(key)
      }
    } catch {
      // Ignore storage write errors
    }
    emit()
  },
  resetForTest(): void {
    memoryCache.clear()
    emit()
  },
}
