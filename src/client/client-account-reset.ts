import { arkmeAuthStore, type ArkmeAuthStore } from './auth-store.js'
import { arkmeAvatarImages } from './avatar-image-runtime.js'
import { detailExtensionSends } from './detail-extension-send.js'
import { clearFileSendAdmissionsForAccount } from './file-send-admission.js'
import { recordReeditBackground } from './record-reedit-background.js'
import { clearOriginIndicatorsPreference } from './recordings/recording-origin-presentation.js'

const DETAIL_EXTENSION_SENDS_KEY = 'arkme.detail-extension-sends.v1'
const RECORD_REEDIT_PENDING_KEY = 'arkme.record-reedit.pending.v1'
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

function pruneJsonArrayStorageByAccount(
  storage: Pick<Storage, 'getItem' | 'setItem' | 'removeItem'>,
  key: string,
  shouldDrop: (entry: unknown) => boolean,
): void {
  try {
    const raw = storage.getItem(key)
    if (!raw) return
    const parsed: unknown = JSON.parse(raw)
    if (!Array.isArray(parsed)) return
    const retained = parsed.filter(entry => !shouldDrop(entry))
    if (retained.length === parsed.length) return
    if (retained.length === 0) storage.removeItem(key)
    else storage.setItem(key, JSON.stringify(retained))
  } catch {
    // Ignore unavailable or corrupted browser storage.
  }
}

/**
 * Removes only the departing account's persisted localStorage records across
 * all five client-side journals/caches while preserving other accounts' data
 * and unrelated local preferences.
 */
export function clearClientAccountLocalStorage(
  previousAccountKey: string,
  storage?: Pick<Storage, 'length' | 'key' | 'getItem' | 'setItem' | 'removeItem'>,
): void {
  const scope = previousAccountKey.trim()
  if (!scope) return
  try {
    const target = storage ?? (typeof globalThis.localStorage !== 'undefined' ? globalThis.localStorage : undefined)
    if (!target) return
    pruneJsonArrayStorageByAccount(
      target,
      DETAIL_EXTENSION_SENDS_KEY,
      entry => typeof entry === 'object' && entry !== null && (entry as { accountKey?: unknown }).accountKey === scope,
    )
    pruneJsonArrayStorageByAccount(
      target,
      RECORD_REEDIT_PENDING_KEY,
      entry => typeof entry === 'object' && entry !== null && (entry as { accountKey?: unknown }).accountKey === scope,
    )
    pruneJsonArrayStorageByAccount(
      target,
      VIDEO_DURATIONS_KEY,
      entry => Array.isArray(entry) && typeof entry[0] === 'string' && entry[0].startsWith(`${scope}\0`),
    )
    clearFileSendAdmissionsForAccount(scope, target)
    clearOriginIndicatorsPreference(scope, target)
  } catch {
    // Restricted storage contexts must never disrupt logout/account switching.
  }
}

export function clearClientAccountState(
  previousAccountKey: string,
  storage?: Pick<Storage, 'length' | 'key' | 'getItem' | 'setItem' | 'removeItem'>,
): void {
  const scope = previousAccountKey.trim()
  if (!scope) return
  arkmeAvatarImages.clearScope?.(scope)
  detailExtensionSends.clearAccount(scope)
  recordReeditBackground.clearAccount(scope)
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
