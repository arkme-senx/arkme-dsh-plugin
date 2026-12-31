/**
 * Phase 1 reversible trial toggle for the official Hardware Devices System MiniApp (`system_slug="hardware-devices"`).
 * Defaults to `false` (legacy native LocalRecorderPanel active) so zero existing features are removed during parallel validation.
 */
const STORAGE_KEY_PREFIX = 'arkme.hardwareDevicesMiniApp.enabled.v1:'

const listeners = new Set<() => void>()
const memoryCache = new Map<string, boolean>()

function storageKey(accountKey: string | undefined): string | undefined {
  const clean = accountKey?.trim()
  return clean ? `${STORAGE_KEY_PREFIX}${clean}` : undefined
}

function readPersisted(accountKey: string | undefined): boolean {
  const key = storageKey(accountKey)
  if (!key) return false
  if (memoryCache.has(key)) return memoryCache.get(key) === true
  try {
    if (typeof window !== 'undefined' && window.localStorage) {
      const raw = window.localStorage.getItem(key)
      const val = raw === '1' || raw === 'true'
      memoryCache.set(key, val)
      return val
    }
  } catch {
    // Ignore storage unavailability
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

export const arkmeHardwareDevicesMiniAppPref = {
  subscribe(listener: () => void): () => void {
    listeners.add(listener)
    return () => {
      listeners.delete(listener)
    }
  },
  isEnabled(accountKey: string | undefined): boolean {
    return readPersisted(accountKey)
  },
  setEnabled(accountKey: string | undefined, enabled: boolean): void {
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
