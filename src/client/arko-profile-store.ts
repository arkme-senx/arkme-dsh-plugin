// PARITY_SPEC: docs/feature-parity/arko-custom-avatar.md
import { mergeArkoProfile, sanitizePersistedArkoProfile } from '../contracts/ai-arko-billing.js'
import type { ArkmeArkoProfile, ArkmeEnvironment } from '../types.js'
import { callArkme } from './api.js'

export const ARKO_DEFAULT_DISPLAY_NAME = 'Arko'
const ARKO_PROFILE_BROADCAST_CHANNEL = 'arkme.arko-profile.v1'
const ARKO_PROFILE_STORAGE_SYNC_KEY = 'arkme:arko-profile-sync:v1'
const ARKO_PROFILE_FOREGROUND_COOLDOWN_MS = 20_000
const ARKO_PROFILE_VISIBLE_POLL_INTERVAL_MS = 60_000

export interface ArkmeArkoProfileStoreSnapshot {
  revision: number
  userId?: number
  environment?: ArkmeEnvironment
  profile?: ArkmeArkoProfile
}

interface CrossWindowProfileMessage {
  kind: 'arko-profile-sync'
  senderId: string
  userId: number
  environment?: ArkmeEnvironment
  profile: ArkmeArkoProfile
  ts: number
}

function normalizeEnvironment(raw: unknown): ArkmeEnvironment | undefined {
  return raw === 'prod' || raw === 'test' ? raw : undefined
}

export function arkoPresentationName(
  profile: ArkmeArkoProfile | undefined,
  fallback = ARKO_DEFAULT_DISPLAY_NAME,
): string {
  const displayName = typeof profile?.displayName === 'string' ? profile.displayName.trim() : ''
  if (displayName !== '') {
    return displayName === 'Agent'
      ? ARKO_DEFAULT_DISPLAY_NAME
      : displayName
  }
  return fallback.trim() || ARKO_DEFAULT_DISPLAY_NAME
}

function parseCrossWindowProfileMessage(raw: unknown): CrossWindowProfileMessage | undefined {
  if (!raw || typeof raw !== 'object') return undefined
  const obj = raw as Record<string, unknown>
  if (obj.kind !== 'arko-profile-sync') return undefined
  if (typeof obj.senderId !== 'string' || obj.senderId.trim() === '') return undefined
  if (typeof obj.userId !== 'number' || !Number.isSafeInteger(obj.userId) || obj.userId <= 0) return undefined
  if (!obj.profile || typeof obj.profile !== 'object') return undefined
  const p = obj.profile as Record<string, unknown>
  if (typeof p.displayName !== 'string' || p.displayName.trim() === '') return undefined
  if (typeof p.version !== 'number' || !Number.isSafeInteger(p.version) || p.version < 0) return undefined
  const environment = normalizeEnvironment(obj.environment)
  if (obj.environment !== undefined && environment === undefined) return undefined
  const profile = sanitizePersistedArkoProfile({
    displayName: p.displayName.trim(),
    version: p.version,
    ...(p.thinkingMode === 'auto' || p.thinkingMode === 'fast' || p.thinkingMode === 'deep'
      ? { thinkingMode: p.thinkingMode }
      : {}),
    ...(typeof p.avatarRef === 'string' ? { avatarRef: p.avatarRef } : {}),
    ...(p.avatarSpecified === true ? { avatarSpecified: true } : {}),
  })
  return {
    kind: 'arko-profile-sync',
    senderId: obj.senderId,
    userId: obj.userId,
    ...(environment === undefined ? {} : { environment }),
    profile,
    ts: typeof obj.ts === 'number' && Number.isFinite(obj.ts) && obj.ts > 0 ? obj.ts : 0,
  }
}

export class ArkmeArkoProfileStore {
  private snapshot: ArkmeArkoProfileStoreSnapshot = { revision: 0 }
  private lastAvatarAuthorityAt = 0
  private readonly listeners = new Set<() => void>()
  private readonly senderId = `arko-store-${Math.random().toString(36).slice(2)}-${Date.now().toString(36)}`
  private broadcastChannel: BroadcastChannel | undefined
  private storageListenerInstalled = false

  constructor(options?: { enableCrossWindowSync?: boolean }) {
    if (options?.enableCrossWindowSync === true) {
      this.installCrossWindowSync()
    }
  }

  readonly getSnapshot = (): ArkmeArkoProfileStoreSnapshot => this.snapshot

  readonly subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener)
    return () => { this.listeners.delete(listener) }
  }

  activateUser(userId: number | undefined, environment?: ArkmeEnvironment): void {
    const normalizedUserId = userId !== undefined && Number.isSafeInteger(userId) && userId > 0
      ? userId
      : undefined
    const normalizedEnv = normalizeEnvironment(environment)
    if (normalizedUserId === undefined) {
      if (this.snapshot.userId === undefined && this.snapshot.environment === undefined) return
      this.lastAvatarAuthorityAt = 0
      this.publish({ revision: this.snapshot.revision + 1 })
      return
    }
    // Preserve an already-bound environment when secondary callers only pass userId.
    const nextEnv = normalizedEnv ?? (this.snapshot.userId === normalizedUserId ? this.snapshot.environment : undefined)
    if (this.snapshot.userId === normalizedUserId && this.snapshot.environment === nextEnv) return
    this.lastAvatarAuthorityAt = 0
    this.publish({
      revision: this.snapshot.revision + 1,
      userId: normalizedUserId,
      ...(nextEnv === undefined ? {} : { environment: nextEnv }),
    })
  }

  setProfile(
    userId: number,
    profile: ArkmeArkoProfile,
    options?: { fromRemote?: boolean; environment?: ArkmeEnvironment | undefined; observedAt?: number },
  ): void {
    if (!Number.isSafeInteger(userId) || userId <= 0 || this.snapshot.userId !== userId) return
    const incomingEnv = normalizeEnvironment(options?.environment)
    if (
      options?.fromRemote === true
      && (incomingEnv !== this.snapshot.environment)
    ) {
      return
    }
    if (
      options?.fromRemote !== true
      && incomingEnv !== undefined
      && this.snapshot.environment !== undefined
      && incomingEnv !== this.snapshot.environment
    ) {
      return
    }

    const current = this.snapshot.profile
    const merged = mergeArkoProfile(current, profile)
    if (merged === undefined) return

    const observedAt =
      typeof options?.observedAt === 'number' && Number.isFinite(options.observedAt) && options.observedAt > 0
        ? options.observedAt
        : Date.now()

    // Guard same-version explicit avatar updates against out-of-order stale HTTP responses
    // or delayed cross-window broadcasts (e.g. a fetch started before an explicit reset).
    if (
      current !== undefined
      && merged.version === current.version
      && current.avatarSpecified === true
      && merged.avatarSpecified === true
      && merged.avatarRef !== current.avatarRef
      && observedAt < this.lastAvatarAuthorityAt
    ) {
      return
    }

    const authorityTs =
      merged.avatarSpecified === true
        ? Math.max(this.lastAvatarAuthorityAt, observedAt)
        : this.lastAvatarAuthorityAt
    this.lastAvatarAuthorityAt = authorityTs

    this.publish({
      revision: this.snapshot.revision + 1,
      userId,
      ...(this.snapshot.environment === undefined ? {} : { environment: this.snapshot.environment }),
      profile: merged,
    })
    if (options?.fromRemote !== true) {
      this.broadcastProfile(userId, this.snapshot.environment, merged, authorityTs || Date.now())
    }
  }

  private installCrossWindowSync(): void {
    if (typeof window === 'undefined') return
    if (typeof BroadcastChannel === 'function') {
      try {
        const channel = new BroadcastChannel(ARKO_PROFILE_BROADCAST_CHANNEL)
        channel.onmessage = (event: MessageEvent) => {
          const message = parseCrossWindowProfileMessage(event.data)
          if (message === undefined || message.senderId === this.senderId) return
          this.setProfile(message.userId, message.profile, {
            fromRemote: true,
            environment: message.environment,
            observedAt: message.ts,
          })
        }
        this.broadcastChannel = channel
      } catch { /* Restricted WebViews or non-browser environments fall back to storage/focus sync. */ }
    }
    if (!this.storageListenerInstalled && typeof window.addEventListener === 'function') {
      this.storageListenerInstalled = true
      try {
        window.addEventListener('storage', (event: StorageEvent) => {
          if (event.key !== ARKO_PROFILE_STORAGE_SYNC_KEY || !event.newValue) return
          try {
            const parsed = JSON.parse(event.newValue) as unknown
            const message = parseCrossWindowProfileMessage(parsed)
            if (message === undefined || message.senderId === this.senderId) return
            this.setProfile(message.userId, message.profile, {
              fromRemote: true,
              environment: message.environment,
              observedAt: message.ts,
            })
          } catch { /* Ignore corrupt storage sync payloads. */ }
        })
      } catch { /* Ignore environments without storage events. */ }
    }
  }

  private broadcastProfile(
    userId: number,
    environment: ArkmeEnvironment | undefined,
    profile: ArkmeArkoProfile,
    ts: number,
  ): void {
    const safeProfile = sanitizePersistedArkoProfile(profile)
    const message: CrossWindowProfileMessage = {
      kind: 'arko-profile-sync',
      senderId: this.senderId,
      userId,
      ...(environment === undefined ? {} : { environment }),
      profile: safeProfile,
      ts,
    }
    try {
      this.broadcastChannel?.postMessage(message)
    } catch { /* Ignore closed or unavailable channel. */ }
    try {
      if (typeof window !== 'undefined' && window.localStorage) {
        window.localStorage.setItem(ARKO_PROFILE_STORAGE_SYNC_KEY, JSON.stringify(message))
      }
    } catch { /* Private browsing or quota limits must never break profile updates. */ }
  }

  private publish(next: ArkmeArkoProfileStoreSnapshot): void {
    this.snapshot = next
    for (const listener of [...this.listeners]) {
      // Listeners may come from an embedded harness frame that has since unloaded.
      try { listener() } catch { /* One stale label must not stop the others. */ }
    }
  }
}

const SHARED_STORE_KEY = Symbol.for('arkme.arko-profile-store.v1')

/**
 * The harness UI is a same-origin iframe, and each plugin bundle loaded there carries its own
 * copy of this module. Only the outer Arkme app reads and writes the profile, so every bundle
 * uses the one store kept on the topmost same-origin window: a rename or avatar change then
 * repaints labels and avatars inside the iframe too, while BroadcastChannel + storage events
 * keep separate Electron BrowserWindows (Quick Arko, detached MiniApp windows) and Web tabs synced.
 */
export function sharedArkoProfileStore(
  win: Window | undefined = typeof window === 'undefined' ? undefined : window,
): ArkmeArkoProfileStore {
  const host = topSameOriginWindow(win) as unknown as Record<symbol, unknown> | undefined
  const existing = host?.[SHARED_STORE_KEY]
  if (isProfileStore(existing)) return existing
  const store = new ArkmeArkoProfileStore({ enableCrossWindowSync: host !== undefined })
  if (host !== undefined) host[SHARED_STORE_KEY] = store
  return store
}

function topSameOriginWindow(win: Window | undefined): Window | undefined {
  let host = win
  try {
    while (host !== undefined && host.parent != null && host.parent !== host) {
      void host.parent.document // Throws for a cross-origin parent.
      host = host.parent
    }
  } catch { /* Stop at the last same-origin window. */ }
  return host
}

function isProfileStore(value: unknown): value is ArkmeArkoProfileStore {
  const store = value as Partial<ArkmeArkoProfileStore> | null | undefined
  return typeof store?.getSnapshot === 'function' && typeof store.subscribe === 'function'
    && typeof store.activateUser === 'function' && typeof store.setProfile === 'function'
}

export const arkmeArkoProfileStore = sharedArkoProfileStore()

export interface ArkoProfileForegroundSyncHandle {
  refresh(options?: { force?: boolean }): void
  stop(): void
}

interface SharedForegroundSyncEntry {
  refCount: number
  refresh(options?: { force?: boolean }): void
  teardown(): void
}

const sharedForegroundSyncRegistry = new WeakMap<ArkmeArkoProfileStore, Map<string, SharedForegroundSyncEntry>>()

function getStoreSyncRegistry(store: ArkmeArkoProfileStore): Map<string, SharedForegroundSyncEntry> {
  let registry = sharedForegroundSyncRegistry.get(store)
  if (registry === undefined) {
    registry = new Map()
    sharedForegroundSyncRegistry.set(store, registry)
  }
  return registry
}

/**
 * Keeps the active account's Arko profile (display name, thinking mode, custom avatar) converged
 * across mobile edits via a single ref-counted sync loop per `(store, environment, userId)` so
 * mounting PersistentShell + one or more FloatingArkoCompanion surfaces never duplicates fetches.
 */
export function startArkoProfileForegroundSync(options: {
  userId: number | undefined
  environment?: ArkmeEnvironment | undefined
  store?: ArkmeArkoProfileStore
  fetcher?: (signal: AbortSignal) => Promise<ArkmeArkoProfile>
  cooldownMs?: number
  visiblePollIntervalMs?: number
  immediate?: boolean
}): ArkoProfileForegroundSyncHandle {
  const userId = options.userId
  const environment = normalizeEnvironment(options.environment)
  const store = options.store ?? arkmeArkoProfileStore

  if (userId === undefined || !Number.isSafeInteger(userId) || userId <= 0) {
    return { refresh: () => undefined, stop: () => undefined }
  }

  store.activateUser(userId, environment)
  const registry = getStoreSyncRegistry(store)
  const scopeKey = `${environment ?? ''}:${String(userId)}`
  let entry = registry.get(scopeKey)

  if (entry === undefined) {
    const fetcher = options.fetcher ?? ((signal: AbortSignal) =>
      callArkme<ArkmeArkoProfile>('arko.profile', undefined, signal, { priority: 'background' }))
    const cooldownMs = options.cooldownMs ?? ARKO_PROFILE_FOREGROUND_COOLDOWN_MS
    const pollIntervalMs = options.visiblePollIntervalMs ?? ARKO_PROFILE_VISIBLE_POLL_INTERVAL_MS

    const controller = new AbortController()
    let inFlight = false
    let lastAttemptAt = 0

    const refresh = (refreshOptions?: { force?: boolean }) => {
      if (controller.signal.aborted || inFlight) return
      if (typeof document !== 'undefined' && document.visibilityState === 'hidden' && refreshOptions?.force !== true) return
      const now = Date.now()
      if (refreshOptions?.force !== true && now - lastAttemptAt < cooldownMs) return
      lastAttemptAt = now
      inFlight = true
      const startedAt = now
      let pending: Promise<ArkmeArkoProfile> | ArkmeArkoProfile | undefined
      try {
        pending = fetcher(controller.signal)
      } catch {
        inFlight = false
        return
      }
      void Promise.resolve(pending)
        .then(profile => {
          if (controller.signal.aborted || !profile || typeof profile !== 'object') return
          store.setProfile(userId, profile, { environment, observedAt: startedAt })
        })
        .catch(() => undefined)
        .finally(() => { inFlight = false })
    }

    const onFocus = () => { refresh() }
    const onVisibility = () => {
      if (typeof document !== 'undefined' && document.visibilityState === 'visible') refresh()
    }
    if (typeof window !== 'undefined') window.addEventListener('focus', onFocus)
    if (typeof document !== 'undefined') document.addEventListener('visibilitychange', onVisibility)
    const pollTimer = pollIntervalMs > 0
      ? setInterval(() => {
          if (typeof document === 'undefined' || document.visibilityState === 'visible') refresh()
        }, pollIntervalMs)
      : undefined

    entry = {
      refCount: 0,
      refresh,
      teardown: () => {
        controller.abort()
        if (pollTimer !== undefined) clearInterval(pollTimer)
        if (typeof window !== 'undefined') window.removeEventListener('focus', onFocus)
        if (typeof document !== 'undefined') document.removeEventListener('visibilitychange', onVisibility)
      },
    }
    registry.set(scopeKey, entry)
  }

  entry.refCount += 1
  const sharedEntry = entry
  const snap = store.getSnapshot()
  const needsInitialAvatarAuthority =
    snap.userId !== userId
    || (environment !== undefined && snap.environment !== environment)
    || snap.profile === undefined
    || snap.profile.avatarSpecified !== true
  if (options.immediate === true || needsInitialAvatarAuthority) {
    sharedEntry.refresh({ force: true })
  }

  let stopped = false
  return {
    refresh: (refreshOptions) => {
      if (!stopped) sharedEntry.refresh(refreshOptions)
    },
    stop: () => {
      if (stopped) return
      stopped = true
      sharedEntry.refCount = Math.max(0, sharedEntry.refCount - 1)
      if (sharedEntry.refCount === 0 && registry.get(scopeKey) === sharedEntry) {
        registry.delete(scopeKey)
        sharedEntry.teardown()
      }
    },
  }
}
