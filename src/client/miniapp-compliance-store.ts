// PARITY_SPEC: docs/feature-parity/miniapp-compliance-killswitch.md (跨端对齐必读：桌面端渲染层小程序合规策略订阅)
import { useEffect, useSyncExternalStore } from 'react'
import {
  createDefaultMiniAppCompliancePolicy,
  type MiniAppCompliancePolicy,
  type MiniAppFeatureStateResponse,
} from '../miniapps/compliance-policy.js'
import { callArkme } from './api.js'
import { arkmeAuthStore } from './auth-store.js'

export interface MiniAppComplianceClientSnapshot {
  enabled: boolean
  policy: MiniAppCompliancePolicy
  loaded: boolean
  accountScope: string
}

const POLL_INTERVAL_MS = 60_000
const THROTTLE_MS = 30_000

function currentAuthScope(): string {
  const auth = arkmeAuthStore.getSnapshot().auth
  if (auth?.status === 'authenticated' && typeof auth.userId === 'number' && auth.userId > 0) {
    return `${auth.environment}:${auth.userId}`
  }
  return ''
}

function makeDefaultSnapshot(accountScope: string): MiniAppComplianceClientSnapshot {
  return {
    enabled: true,
    policy: createDefaultMiniAppCompliancePolicy(),
    loaded: false,
    accountScope,
  }
}

let activeScope = currentAuthScope()
let scopeGeneration = 0
let snapshot: MiniAppComplianceClientSnapshot = makeDefaultSnapshot(activeScope)
const listeners = new Set<() => void>()
let lastFetchAt = 0
let inFlight: { promise: Promise<MiniAppComplianceClientSnapshot>; forced: boolean; gen: number } | null = null
let envBound = false
let authUnsubscribe: (() => void) | null = null
let pollTimer: ReturnType<typeof setInterval> | null = null

function emit(): void {
  for (const listener of listeners) {
    try {
      listener()
    } catch {
      // Ignore individual subscriber errors.
    }
  }
}

function syncAccountScope(): void {
  const nextScope = currentAuthScope()
  if (nextScope === activeScope) return
  activeScope = nextScope
  scopeGeneration += 1
  lastFetchAt = 0
  inFlight = null
  snapshot = makeDefaultSnapshot(nextScope)
  emit()
  if (nextScope !== '' && listeners.size > 0) {
    void refreshMiniAppComplianceSnapshot(true)
  }
}

function handleFocusOrVisible(): void {
  if (typeof document !== 'undefined' && document.visibilityState === 'hidden') return
  void refreshMiniAppComplianceSnapshot(false)
}

function ensureEnvironmentHooks(): void {
  if (!authUnsubscribe) {
    authUnsubscribe = arkmeAuthStore.subscribe(() => {
      syncAccountScope()
    })
  }
  if (!envBound && typeof window !== 'undefined') {
    envBound = true
    window.addEventListener('focus', handleFocusOrVisible)
    if (typeof document !== 'undefined') {
      document.addEventListener('visibilitychange', handleFocusOrVisible)
    }
  }
  if (!pollTimer && typeof setInterval !== 'undefined') {
    pollTimer = setInterval(() => {
      if (listeners.size === 0) return
      if (typeof document !== 'undefined' && document.visibilityState === 'hidden') return
      void refreshMiniAppComplianceSnapshot(false)
    }, POLL_INTERVAL_MS)
  }
}

function teardownEnvironmentHooksIfIdle(): void {
  if (listeners.size > 0) return
  if (pollTimer) {
    clearInterval(pollTimer)
    pollTimer = null
  }
  if (envBound && typeof window !== 'undefined') {
    window.removeEventListener('focus', handleFocusOrVisible)
    if (typeof document !== 'undefined') {
      document.removeEventListener('visibilitychange', handleFocusOrVisible)
    }
    envBound = false
  }
}

export function getMiniAppComplianceSnapshot(): MiniAppComplianceClientSnapshot {
  syncAccountScope()
  return snapshot
}

export async function refreshMiniAppComplianceSnapshot(force = false): Promise<MiniAppComplianceClientSnapshot> {
  syncAccountScope()
  const requestScope = activeScope
  const requestGen = scopeGeneration
  const now = Date.now()
  if (!force && snapshot.loaded && now - lastFetchAt < THROTTLE_MS) {
    return snapshot
  }
  if (inFlight && inFlight.gen === requestGen) {
    if (!force || inFlight.forced) {
      return inFlight.promise
    }
    // Wait for non-force flight, then run a fresh forced fetch if still on same account scope.
    await inFlight.promise.catch(() => undefined)
    if (scopeGeneration !== requestGen) return snapshot
  }
  let entry: { promise: Promise<MiniAppComplianceClientSnapshot>; forced: boolean; gen: number } | null = null
  const promise = (async (): Promise<MiniAppComplianceClientSnapshot> => {
    try {
      const res = await callArkme<MiniAppFeatureStateResponse>('miniapps.compliance.get', force ? { force: true } : {})
      if (scopeGeneration !== requestGen || activeScope !== requestScope) {
        return snapshot
      }
      if (res && typeof res === 'object' && res.policy) {
        snapshot = {
          enabled: typeof res.enabled === 'boolean' ? res.enabled : true,
          policy: res.policy,
          loaded: true,
          accountScope: requestScope,
        }
        lastFetchAt = Date.now()
        emit()
      }
    } catch {
      // Preserve last known policy snapshot for this account scope on transient errors.
    } finally {
      if (entry && inFlight === entry) {
        inFlight = null
      }
    }
    return snapshot
  })()
  entry = { forced: force, gen: requestGen, promise }
  inFlight = entry
  return promise
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener)
  syncAccountScope()
  ensureEnvironmentHooks()
  return () => {
    listeners.delete(listener)
    teardownEnvironmentHooksIfIdle()
  }
}

export function resetMiniAppComplianceStoreForTests(): void {
  activeScope = currentAuthScope()
  scopeGeneration += 1
  lastFetchAt = 0
  inFlight = null
  snapshot = makeDefaultSnapshot(activeScope)
  listeners.clear()
  teardownEnvironmentHooksIfIdle()
}

export function useMiniAppCompliancePolicy(): MiniAppComplianceClientSnapshot {
  const state = useSyncExternalStore(subscribe, getMiniAppComplianceSnapshot, getMiniAppComplianceSnapshot)
  useEffect(() => {
    void refreshMiniAppComplianceSnapshot(false)
  }, [state.accountScope])
  return state
}
