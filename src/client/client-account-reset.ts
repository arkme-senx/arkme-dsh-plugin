import { arkmeAuthStore, type ArkmeAuthStore } from './auth-store.js'
import { arkmeAvatarImages } from './avatar-image-runtime.js'
import { detailExtensionSends } from './detail-extension-send.js'
import { clearFileSendAdmissionsForAccount } from './file-send-admission.js'
import { recordReeditBackground } from './record-reedit-background.js'

const VIDEO_DURATIONS_KEY = 'arkme:video-durations:v1'

type ClientAccountResetHandler = (previousAccountKey: string) => void

const resetHandlers = new Set<ClientAccountResetHandler>()

/**
 * Registers an in-memory account-scoped cleanup callback invoked on logout or
 * account switch without introducing circular imports into UI modules.
 */
export function registerClientAccountReset(handler: ClientAccountResetHandler): () => void {
  resetHandlers.add(handler)
  return () => { resetHandlers.delete(handler) }
}

/**
 * Clears only pure rebuildable per-account caches in localStorage. Durable
 * unconfirmed delivery journals and persistent per-account preferences stay
 * scoped on disk so logging back into the same account never loses data.
 */
export function clearClientAccountLocalStorage(
  previousAccountKey: string,
  storage?: Pick<Storage, 'getItem' | 'setItem' | 'removeItem'>,
): void {
  const scope = previousAccountKey.trim()
  if (!scope) return
  try {
    const target = storage ?? (typeof globalThis.localStorage !== 'undefined' ? globalThis.localStorage : undefined)
    if (!target) return
    const raw = target.getItem(VIDEO_DURATIONS_KEY)
    if (!raw) return
    const parsed: unknown = JSON.parse(raw)
    if (!Array.isArray(parsed)) return
    const prefix = `${scope}\0`
    const retained = parsed.filter(entry =>
      Array.isArray(entry) && typeof entry[0] === 'string' && !entry[0].startsWith(prefix),
    )
    if (retained.length === parsed.length) return
    if (retained.length === 0) target.removeItem(VIDEO_DURATIONS_KEY)
    else target.setItem(VIDEO_DURATIONS_KEY, JSON.stringify(retained))
  } catch {
    // Restricted storage contexts must never disrupt logout/account switching.
  }
}

export function clearClientAccountState(
  previousAccountKey: string,
  storage?: Pick<Storage, 'getItem' | 'setItem' | 'removeItem'>,
): void {
  const scope = previousAccountKey.trim()
  if (!scope) return
  arkmeAvatarImages.clearScope?.(scope)
  // Abort in-flight work and hide/park in-memory projections while keeping
  // unconfirmed delivery journals intact on disk for same-account recovery.
  detailExtensionSends.clearAccount(scope)
  recordReeditBackground.clearAccount(scope)
  clearFileSendAdmissionsForAccount(scope)
  clearClientAccountLocalStorage(scope, storage)
  for (const handler of [...resetHandlers]) {
    try { handler(scope) } catch { /* Isolate individual client cleaners. */ }
  }
}

function authenticatedAccountKey(auth: Pick<ArkmeAuthStore, 'getSnapshot'>): string | undefined {
  const snapshot = auth.getSnapshot().auth
  return snapshot?.status === 'authenticated' && snapshot.userId !== undefined
    ? `${snapshot.environment}:${String(snapshot.userId)}`
    : undefined
}

export function bindClientAccountReset(
  auth: Pick<ArkmeAuthStore, 'subscribe' | 'getSnapshot'> = arkmeAuthStore,
): () => void {
  let previousAccountKey = authenticatedAccountKey(auth)
  return auth.subscribe(() => {
    const nextAccountKey = authenticatedAccountKey(auth)
    if (previousAccountKey !== undefined && previousAccountKey !== nextAccountKey) {
      clearClientAccountState(previousAccountKey)
    }
    previousAccountKey = nextAccountKey
  })
}

bindClientAccountReset(arkmeAuthStore)
