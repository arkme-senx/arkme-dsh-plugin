// PARITY_SPEC: docs/feature-parity/desktop-home-modal-and-execution-modes.md
import { useCallback, useSyncExternalStore } from 'react'
import type { ArkmeArkoExecutionMode, ArkmeArkoProfile, ArkmeArkoThinkingMode } from '../types.js'
import { callArkme, ArkmeClientError } from './api.js'
import { arkmeArkoProfileStore } from './arko-profile-store.js'

const EXECUTION_STORAGE_PREFIX = 'arkme.arko.execution-mode.v1:'

export function normalizeArkoExecutionMode(value: unknown): ArkmeArkoExecutionMode {
  if (value === 'cloud' || value === 'local' || value === 'cloud_workspace' || value === 'auto') {
    return value
  }
  return 'auto'
}

export function normalizeArkoThinkingMode(value: unknown): ArkmeArkoThinkingMode {
  if (value === 'fast' || value === 'deep' || value === 'auto') {
    return value
  }
  return 'auto'
}

/**
 * Resolves the effective execution mode for the current device/account capability envelope.
 * - On pure Web (`isWebMode`), `local` has no host engine and safely clamps to `auto`.
 * - When `cloudWorkspaceSupported === false`, `cloud_workspace` safely clamps to `auto`.
 */
export function resolveEffectiveArkoExecutionMode(
  stored: ArkmeArkoExecutionMode,
  capabilities: {
    readonly isWebMode?: boolean | undefined
    readonly cloudWorkspaceSupported?: boolean | undefined
  } = {},
): ArkmeArkoExecutionMode {
  if (stored === 'local' && capabilities.isWebMode === true) return 'auto'
  if (stored === 'cloud_workspace' && capabilities.cloudWorkspaceSupported === false) return 'auto'
  return stored
}

function readStoredExecutionMode(accountKey: string): ArkmeArkoExecutionMode {
  if (!accountKey) return 'auto'
  try {
    if (typeof window === 'undefined' || !window.localStorage) return 'auto'
    return normalizeArkoExecutionMode(window.localStorage.getItem(`${EXECUTION_STORAGE_PREFIX}${accountKey}`))
  } catch {
    return 'auto'
  }
}

function writeStoredExecutionMode(accountKey: string, mode: ArkmeArkoExecutionMode): void {
  if (!accountKey) return
  try {
    if (typeof window === 'undefined' || !window.localStorage) return
    window.localStorage.setItem(`${EXECUTION_STORAGE_PREFIX}${accountKey}`, mode)
  } catch {
    // Ignore storage quota or private browsing errors.
  }
}

export class ArkoExecutionPreferencesStore {
  private readonly modes = new Map<string, ArkmeArkoExecutionMode>()
  private readonly listeners = new Set<() => void>()
  private revision = 0

  readonly subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener)
    return () => { this.listeners.delete(listener) }
  }

  readonly getRevision = (): number => this.revision

  getMode(accountKey: string | undefined): ArkmeArkoExecutionMode {
    const scope = accountKey?.trim() ?? ''
    if (scope === '') return 'auto'
    const cached = this.modes.get(scope)
    if (cached !== undefined) return cached
    const loaded = readStoredExecutionMode(scope)
    this.modes.set(scope, loaded)
    return loaded
  }

  setMode(accountKey: string | undefined, next: ArkmeArkoExecutionMode): void {
    const scope = accountKey?.trim() ?? ''
    if (scope === '') return
    const normalized = normalizeArkoExecutionMode(next)
    const previous = this.getMode(scope)
    if (previous === normalized) return
    this.modes.set(scope, normalized)
    writeStoredExecutionMode(scope, normalized)
    this.revision += 1
    for (const listener of [...this.listeners]) {
      try { listener() } catch { /* ignore */ }
    }
  }

  clearMemoryForTests(): void {
    this.modes.clear()
    this.revision += 1
    for (const listener of [...this.listeners]) {
      try { listener() } catch { /* ignore */ }
    }
  }
}

export const arkoExecutionPreferencesStore = new ArkoExecutionPreferencesStore()

export function useArkoExecutionMode(
  accountKey: string | undefined,
  capabilities: {
    readonly isWebMode?: boolean | undefined
    readonly cloudWorkspaceSupported?: boolean | undefined
  } = {},
): [ArkmeArkoExecutionMode, (next: ArkmeArkoExecutionMode) => void] {
  useSyncExternalStore(
    arkoExecutionPreferencesStore.subscribe,
    arkoExecutionPreferencesStore.getRevision,
    arkoExecutionPreferencesStore.getRevision,
  )
  const stored = arkoExecutionPreferencesStore.getMode(accountKey)
  const effective = resolveEffectiveArkoExecutionMode(stored, capabilities)
  const setMode = useCallback((next: ArkmeArkoExecutionMode) => {
    arkoExecutionPreferencesStore.setMode(accountKey, next)
  }, [accountKey])
  return [effective, setMode]
}

interface ThinkingOptimisticEntry {
  readonly seq: number
  readonly optimisticMode?: ArkmeArkoThinkingMode | undefined
  readonly confirmedMode?: ArkmeArkoThinkingMode | undefined
  readonly confirmedVersion?: number | undefined
  readonly confirmedSeq?: number | undefined
  readonly abortController?: AbortController | undefined
  readonly saving: boolean
  readonly error?: string | undefined
}

/**
 * Coordinates account-level `thinking_mode` optimistic updates against `POST /api/v1/agent/profile/update`
 * using per-account request cancellation + monotonic sequence (`latest-wins`) + confirmed version floor,
 * preventing stale background profile refreshes from bouncing the pill UI and rolling back to the last
 * confirmed mode if the latest mutation fails.
 */
export class ArkoThinkingModeController {
  private readonly entries = new Map<string, ThinkingOptimisticEntry>()
  private readonly listeners = new Set<() => void>()
  private revision = 0

  readonly subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener)
    return () => { this.listeners.delete(listener) }
  }

  readonly getRevision = (): number => this.revision

  getEntry(accountKey: string | undefined): ThinkingOptimisticEntry | undefined {
    if (!accountKey) return undefined
    return this.entries.get(accountKey)
  }

  resolveEffectiveMode(
    accountKey: string | undefined,
    serverProfile: ArkmeArkoProfile | undefined,
  ): ArkmeArkoThinkingMode {
    const entry = this.getEntry(accountKey)
    if (entry?.optimisticMode !== undefined) return entry.optimisticMode
    if (entry?.confirmedMode !== undefined) {
      const floorVersion = entry.confirmedVersion ?? 0
      if (
        serverProfile === undefined
        || serverProfile.version < floorVersion
        || (serverProfile.version === floorVersion && serverProfile.thinkingMode !== entry.confirmedMode)
      ) {
        return entry.confirmedMode
      }
    }
    return normalizeArkoThinkingMode(serverProfile?.thinkingMode)
  }

  async selectMode(
    accountKey: string | undefined,
    userId: number | undefined,
    next: ArkmeArkoThinkingMode,
    persist: (mode: ArkmeArkoThinkingMode, signal: AbortSignal) => Promise<ArkmeArkoProfile> = (mode, signal) =>
      callArkme<ArkmeArkoProfile>('arko.profile.thinking-mode', { thinkingMode: mode }, signal),
  ): Promise<boolean> {
    if (!accountKey || userId === undefined || userId <= 0) return false
    const normalized = normalizeArkoThinkingMode(next)
    const prevEntry = this.entries.get(accountKey)
    prevEntry?.abortController?.abort()
    const snap = arkmeArkoProfileStore.getSnapshot()
    const baselineProfile = snap.userId === userId ? snap.profile : undefined
    const priorConfirmedMode = prevEntry?.confirmedMode ?? baselineProfile?.thinkingMode
    const priorConfirmedVersion = prevEntry?.confirmedVersion ?? baselineProfile?.version
    const priorConfirmedSeq = prevEntry?.confirmedSeq ?? 0
    const controller = new AbortController()
    const seq = (prevEntry?.seq ?? 0) + 1
    this.entries.set(accountKey, {
      seq,
      optimisticMode: normalized,
      confirmedMode: priorConfirmedMode,
      confirmedVersion: priorConfirmedVersion,
      confirmedSeq: priorConfirmedSeq,
      abortController: controller,
      saving: true,
    })
    this.publish()
    try {
      const updated = await persist(normalized, controller.signal)
      const persistedMode = normalizeArkoThinkingMode(updated.thinkingMode ?? normalized)
      const latest = this.entries.get(accountKey)
      if (!latest) return true
      if (latest.seq !== seq) {
        // Only record this older server-committed floor if NO newer selection (> seq) has already
        // succeeded; never let a late-returning aborted request overwrite an already-confirmed newer choice!
        if (seq > (latest.confirmedSeq ?? 0) && (updated.version ?? 0) >= (latest.confirmedVersion ?? 0)) {
          this.entries.set(accountKey, {
            ...latest,
            confirmedMode: persistedMode,
            confirmedVersion: updated.version,
            confirmedSeq: seq,
          })
          this.publish()
        }
        return true
      }
      arkmeArkoProfileStore.setProfile(userId, {
        ...updated,
        thinkingMode: persistedMode,
      })
      this.entries.set(accountKey, {
        seq,
        confirmedMode: persistedMode,
        confirmedVersion: updated.version,
        confirmedSeq: seq,
        saving: false,
      })
      this.publish()
      return true
    } catch (caught) {
      const latest = this.entries.get(accountKey)
      if (latest && latest.seq === seq) {
        const message = caught instanceof ArkmeClientError
          ? caught.body.message
          : caught instanceof Error
            ? caught.message
            : '思考模式保存失败，已恢复原设置'
        this.entries.set(accountKey, {
          seq,
          confirmedMode: latest.confirmedMode,
          confirmedVersion: latest.confirmedVersion,
          confirmedSeq: latest.confirmedSeq,
          saving: false,
          error: message,
        })
        this.publish()
      }
      return false
    }
  }

  clearError(accountKey: string | undefined): void {
    if (!accountKey) return
    const current = this.entries.get(accountKey)
    if (!current?.error) return
    this.entries.set(accountKey, {
      seq: current.seq,
      saving: current.saving,
      optimisticMode: current.optimisticMode,
      confirmedMode: current.confirmedMode,
      confirmedVersion: current.confirmedVersion,
      confirmedSeq: current.confirmedSeq,
      abortController: current.abortController,
    })
    this.publish()
  }

  resetForTests(): void {
    for (const entry of this.entries.values()) {
      entry.abortController?.abort()
    }
    this.entries.clear()
    this.publish()
  }

  private publish(): void {
    this.revision += 1
    for (const listener of [...this.listeners]) {
      try { listener() } catch { /* ignore */ }
    }
  }
}

export const arkoThinkingModeController = new ArkoThinkingModeController()

export function useArkoThinkingMode(
  accountKey: string | undefined,
  userId: number | undefined,
): {
  readonly mode: ArkmeArkoThinkingMode
  readonly saving: boolean
  readonly error: string | undefined
  readonly selectMode: (next: ArkmeArkoThinkingMode) => Promise<boolean>
} {
  const profileSnap = useSyncExternalStore(
    arkmeArkoProfileStore.subscribe,
    arkmeArkoProfileStore.getSnapshot,
    arkmeArkoProfileStore.getSnapshot,
  )
  useSyncExternalStore(
    arkoThinkingModeController.subscribe,
    arkoThinkingModeController.getRevision,
    arkoThinkingModeController.getRevision,
  )
  const profile = profileSnap.userId === userId ? profileSnap.profile : undefined
  const mode = arkoThinkingModeController.resolveEffectiveMode(accountKey, profile)
  const entry = arkoThinkingModeController.getEntry(accountKey)
  const selectMode = useCallback(
    (next: ArkmeArkoThinkingMode) => arkoThinkingModeController.selectMode(accountKey, userId, next),
    [accountKey, userId],
  )
  return {
    mode,
    saving: entry?.saving === true,
    error: entry?.error,
    selectMode,
  }
}
