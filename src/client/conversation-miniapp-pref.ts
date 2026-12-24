// PARITY_SPEC: docs/feature-parity/conversation-calendar-and-statistics-miniapps.md
/**
 * Shared reversible rollout toggle, per-account uninstall tracking, cross-window
 * storage sync, and environment extension ID resolution for official conversation
 * sidebar MiniApps on Desktop.
 */

export interface ConversationMiniAppPrefOptions {
  readonly prodExtensionId: string
  readonly testExtensionId: string
  readonly storagePrefix: string
}

export interface ConversationMiniAppPref {
  subscribe(listener: () => void): () => void
  isEnabled(accountKey: string | undefined): boolean
  setEnabled(accountKey: string | undefined, enabled: boolean): void
  isUninstalled(accountKey: string | undefined): boolean
  setUninstalled(accountKey: string | undefined, uninstalled: boolean): void
  resolveExtensionId(environment: 'prod' | 'test' | string | undefined): string
}

const MINIAPP_OVERRIDE_RE = /^mp-[a-zA-Z0-9_-]{8,64}$/

function readStorage(key: string): string | null {
  try {
    if (typeof window !== 'undefined' && window.localStorage) {
      return window.localStorage.getItem(key)
    }
  } catch {
    // Ignore storage unavailability
  }
  return null
}

function writeStorage(key: string, value: string | null): void {
  try {
    if (typeof window !== 'undefined' && window.localStorage) {
      if (value === null) window.localStorage.removeItem(key)
      else window.localStorage.setItem(key, value)
    }
  } catch {
    // Ignore storage unavailability
  }
}

export function createConversationMiniAppPref(
  options: ConversationMiniAppPrefOptions,
): ConversationMiniAppPref {
  const enabledKeyPrefix = `${options.storagePrefix}.enabled.v1:`
  const uninstalledKeyPrefix = `${options.storagePrefix}.uninstalled.v1:`
  const overrideIdKey = `${options.storagePrefix}.extensionId.v1`
  const listeners = new Set<() => void>()
  let storageBound = false

  const emit = (): void => {
    for (const listener of listeners) {
      try {
        listener()
      } catch {
        // Ignore subscriber errors
      }
    }
  }

  const onStorageEvent = (event: StorageEvent): void => {
    const key = event.key
    if (
      key === null ||
      key === overrideIdKey ||
      key.startsWith(enabledKeyPrefix) ||
      key.startsWith(uninstalledKeyPrefix)
    ) {
      emit()
    }
  }

  const ensureStorageListener = (): void => {
    if (storageBound) return
    try {
      if (typeof window !== 'undefined' && typeof window.addEventListener === 'function') {
        window.addEventListener('storage', onStorageEvent)
        storageBound = true
      }
    } catch {
      // Ignore environments without window events
    }
  }

  return {
    subscribe(listener: () => void): () => void {
      ensureStorageListener()
      listeners.add(listener)
      return () => {
        listeners.delete(listener)
      }
    },
    isEnabled(accountKey: string | undefined): boolean {
      const clean = accountKey?.trim()
      if (!clean) return true
      const raw = readStorage(`${enabledKeyPrefix}${clean}`)
      if (raw === '0' || raw === 'false') return false
      return true
    },
    setEnabled(accountKey: string | undefined, enabled: boolean): void {
      const clean = accountKey?.trim()
      if (!clean) return
      writeStorage(`${enabledKeyPrefix}${clean}`, enabled ? null : '0')
      emit()
    },
    isUninstalled(accountKey: string | undefined): boolean {
      const clean = accountKey?.trim()
      if (!clean) return false
      const raw = readStorage(`${uninstalledKeyPrefix}${clean}`)
      return raw === '1' || raw === 'true'
    },
    setUninstalled(accountKey: string | undefined, uninstalled: boolean): void {
      const clean = accountKey?.trim()
      if (!clean) return
      writeStorage(`${uninstalledKeyPrefix}${clean}`, uninstalled ? '1' : null)
      emit()
    },
    resolveExtensionId(environment: 'prod' | 'test' | string | undefined): string {
      const override = readStorage(overrideIdKey)?.trim()
      if (override && MINIAPP_OVERRIDE_RE.test(override)) {
        return override
      }
      return environment === 'test'
        ? options.testExtensionId
        : options.prodExtensionId
    },
  }
}
