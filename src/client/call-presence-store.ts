// PARITY_SPEC: docs/feature-parity/arko-call-and-call-hub-presence.md (跨端对齐必读：桌面通话板块纯内存在线/可达态精细订阅存储)
import { useEffect, useRef, useSyncExternalStore } from 'react'
import {
  ARKME_PRESENCE_REFRESH_INTERVAL_MS,
  ARKME_PRESENCE_TTL_MS,
  isArkmeObservedPresenceFresh,
  isArkmePresenceDisplayModeActive,
  isArkmePresenceEntryFresh,
  sameArkmeCounterpartPresence,
  type ArkmePresenceEntry,
} from '../presence.js'
import type { ArkmeCallPresenceBatch, ArkmeCounterpartPresence } from '../types.js'
import { callArkme } from './api.js'
import { registerClientAccountReset } from './client-account-reset.js'

interface CallPresenceAccountBucket {
  entries: Map<string, ArkmePresenceEntry>
  absentAt: Map<string, number>
  /** Refs authoritatively observed absent in a succeeded batch; never fall back to stale source snapshots. */
  authoritativelyAbsent: Set<string>
  listenersByRef: Map<string, Set<() => void>>
  globalListeners: Set<() => void>
  consumers: Map<symbol, string[]>
  requestedRefs: string[]
  disabled: boolean
  inFlight: boolean
  pendingRefresh: boolean
  pendingFullRefresh: boolean
  requestGen: number
  lastRefreshAt: number
  refreshTimer: ReturnType<typeof setTimeout> | undefined
  abortController: AbortController | undefined
}

function emptyBucket(): CallPresenceAccountBucket {
  return {
    entries: new Map(),
    absentAt: new Map(),
    authoritativelyAbsent: new Set(),
    listenersByRef: new Map(),
    globalListeners: new Set(),
    consumers: new Map(),
    requestedRefs: [],
    disabled: false,
    inFlight: false,
    pendingRefresh: false,
    pendingFullRefresh: false,
    requestGen: 0,
    lastRefreshAt: 0,
    refreshTimer: undefined,
    abortController: undefined,
  }
}

const DEFAULT_CONSUMER_ID = Symbol('call-presence-default-consumer')

export class CallPresenceStore {
  private account: string | undefined
  private foreground = true
  private bucket = emptyBucket()
  private readonly fetchBatch: (refs: readonly string[], signal: AbortSignal) => Promise<ArkmeCallPresenceBatch>
  private readonly now: () => number

  constructor(options: {
    fetchBatch?: (refs: readonly string[], signal: AbortSignal) => Promise<ArkmeCallPresenceBatch>
    now?: () => number
  } = {}) {
    this.fetchBatch = options.fetchBatch ?? (async (refs, signal) =>
      await callArkme<ArkmeCallPresenceBatch>('calls.presence.batch', { presenceRefs: [...refs] }, signal))
    this.now = options.now ?? Date.now
    if (typeof document !== 'undefined') {
      document.addEventListener('visibilitychange', () => {
        this.setForeground(document.visibilityState !== 'hidden')
      })
    }
  }

  activateAccount(account: string | undefined): void {
    if (this.account === account) return
    this.clearCurrent({ resetDisabled: true, keepConsumers: false })
    this.account = account
  }

  clearAccount(previousAccount: string | undefined): void {
    if (!previousAccount || this.account === previousAccount) {
      this.clearCurrent({ resetDisabled: true, keepConsumers: false })
      this.account = undefined
    }
  }

  setForeground(foreground: boolean): void {
    if (this.foreground === foreground) return
    this.foreground = foreground
    if (!foreground) {
      // Background clears all ephemeral cache/timers but preserves active consumer demands
      // so returning to foreground immediately restores polling.
      this.clearCurrent({ resetDisabled: false, keepConsumers: true })
      return
    }
    // Re-evaluate display_mode on foreground return in case privacy/display settings changed.
    this.bucket.disabled = false
    if (this.account && this.bucket.requestedRefs.length > 0) {
      void this.refresh(true)
    }
  }

  isDisabled(account: string | undefined): boolean {
    return Boolean(account && account === this.account && this.bucket.disabled)
  }

  get(account: string | undefined, presenceRef: string | undefined): ArkmeCounterpartPresence | undefined {
    if (!account || account !== this.account || !presenceRef || this.bucket.disabled || !this.foreground) return undefined
    const entry = this.bucket.entries.get(presenceRef)
    if (!entry) return undefined
    if (!isArkmePresenceEntryFresh(entry.updatedAtMillis, this.now(), ARKME_PRESENCE_TTL_MS)) return undefined
    return entry.presence
  }

  resolve(
    account: string | undefined,
    presenceRef: string | undefined,
    fallback?: ArkmeCounterpartPresence | null,
    fallbackObservedAtMillis?: number,
  ): ArkmeCounterpartPresence | undefined {
    if (!account || !this.foreground) return undefined
    if (account === this.account && this.bucket.disabled) return undefined
    const now = this.now()
    if (account === this.account && presenceRef) {
      const entry = this.bucket.entries.get(presenceRef)
      if (entry && isArkmePresenceEntryFresh(entry.updatedAtMillis, now, ARKME_PRESENCE_TTL_MS)) {
        return entry.presence
      }
      if (this.bucket.authoritativelyAbsent.has(presenceRef)) {
        return undefined
      }
      const absent = this.bucket.absentAt.get(presenceRef)
      if (absent !== undefined && isArkmePresenceEntryFresh(absent, now, ARKME_PRESENCE_TTL_MS)) {
        return undefined
      }
    }
    if (
      fallback
      && (fallback.tier === 'online' || fallback.tier === 'push_reachable')
      && isArkmeObservedPresenceFresh(fallbackObservedAtMillis, now, ARKME_PRESENCE_TTL_MS)
    ) {
      return fallback
    }
    return undefined
  }

  subscribe(account: string | undefined, presenceRef: string | undefined, listener: () => void): () => void {
    if (!account) return () => {}
    this.activateAccount(account)
    if (!presenceRef) {
      this.bucket.globalListeners.add(listener)
      return () => {
        this.bucket.globalListeners.delete(listener)
      }
    }
    let set = this.bucket.listenersByRef.get(presenceRef)
    if (!set) {
      set = new Set()
      this.bucket.listenersByRef.set(presenceRef, set)
    }
    set.add(listener)
    return () => {
      const current = this.bucket.listenersByRef.get(presenceRef)
      if (!current) return
      current.delete(listener)
      if (current.size === 0) this.bucket.listenersByRef.delete(presenceRef)
    }
  }

  /** Backward-compatible single-consumer target setter (delegates to default consumer). */
  setTargets(account: string | undefined, refs: readonly string[], active: boolean): void {
    if (!account || !active) {
      this.activateAccount(account)
      this.unregisterConsumer(DEFAULT_CONSUMER_ID)
      return
    }
    this.registerConsumer(account, DEFAULT_CONSUMER_ID, refs)
  }

  registerConsumer(account: string | undefined, consumerId: symbol, refs: readonly string[]): void {
    this.activateAccount(account)
    if (!account) {
      this.unregisterConsumer(consumerId)
      return
    }
    const cleaned = [...new Set(refs.map(ref => ref.trim()).filter(Boolean))].slice(0, 200)
    this.bucket.consumers.set(consumerId, cleaned)
    this.recomputeConsumersAndRefresh()
  }

  unregisterConsumer(consumerId: symbol): void {
    if (!this.bucket.consumers.delete(consumerId)) {
      if (this.bucket.requestedRefs.length === 0) {
        this.cancelActiveWork()
      }
      return
    }
    this.recomputeConsumersAndRefresh()
  }

  private recomputeConsumersAndRefresh(): void {
    const merged: string[] = []
    const seen = new Set<string>()
    for (const refs of this.bucket.consumers.values()) {
      for (const ref of refs) {
        if (seen.has(ref)) continue
        seen.add(ref)
        merged.push(ref)
        if (merged.length >= 200) break
      }
      if (merged.length >= 200) break
    }
    const prevKey = this.bucket.requestedRefs.join('\0')
    const nextKey = merged.join('\0')
    this.bucket.requestedRefs = merged
    if (merged.length === 0) {
      this.cancelActiveWork()
      return
    }
    if (!this.account || !this.foreground || this.bucket.disabled) return
    const now = this.now()
    const hasUncovered = merged.some(ref => {
      const entry = this.bucket.entries.get(ref)
      if (entry && isArkmePresenceEntryFresh(entry.updatedAtMillis, now, ARKME_PRESENCE_TTL_MS)) return false
      const absent = this.bucket.absentAt.get(ref)
      if (absent !== undefined && isArkmePresenceEntryFresh(absent, now, ARKME_PRESENCE_TTL_MS)) return false
      return true
    })
    const stale = this.bucket.lastRefreshAt === 0 || now - this.bucket.lastRefreshAt >= ARKME_PRESENCE_REFRESH_INTERVAL_MS
    if (hasUncovered || stale || prevKey !== nextKey) {
      void this.refresh(stale)
    }
  }

  private cancelActiveWork(): void {
    this.bucket.requestGen += 1
    if (this.bucket.refreshTimer !== undefined) {
      clearTimeout(this.bucket.refreshTimer)
      this.bucket.refreshTimer = undefined
    }
    this.bucket.abortController?.abort()
    this.bucket.abortController = undefined
    this.bucket.inFlight = false
    this.bucket.pendingRefresh = false
    this.bucket.pendingFullRefresh = false
  }

  private clearCurrent(options: { resetDisabled: boolean; keepConsumers: boolean }): void {
    this.cancelActiveWork()
    const prevListeners = this.bucket.listenersByRef
    const prevGlobal = this.bucket.globalListeners
    const prevConsumers = options.keepConsumers ? this.bucket.consumers : new Map<symbol, string[]>()
    const prevRequested = options.keepConsumers ? this.bucket.requestedRefs : []
    const prevDisabled = this.bucket.disabled
    const nextGen = this.bucket.requestGen + 1
    this.bucket = emptyBucket()
    this.bucket.requestGen = nextGen
    this.bucket.listenersByRef = prevListeners
    this.bucket.globalListeners = prevGlobal
    this.bucket.consumers = prevConsumers
    this.bucket.requestedRefs = prevRequested
    if (!options.resetDisabled) this.bucket.disabled = prevDisabled
    for (const listeners of prevListeners.values()) {
      listeners.forEach(listener => listener())
    }
    prevGlobal.forEach(listener => listener())
  }

  private scheduleNext(): void {
    if (this.bucket.refreshTimer !== undefined) clearTimeout(this.bucket.refreshTimer)
    if (!this.foreground || this.bucket.disabled || this.bucket.requestedRefs.length === 0) return
    this.bucket.refreshTimer = setTimeout(() => {
      this.bucket.refreshTimer = undefined
      void this.refresh(true)
    }, ARKME_PRESENCE_REFRESH_INTERVAL_MS)
  }

  private async refresh(full: boolean): Promise<void> {
    if (!this.account || !this.foreground || this.bucket.disabled) return
    if (this.bucket.inFlight) {
      this.bucket.pendingRefresh = true
      if (full) this.bucket.pendingFullRefresh = true
      return
    }
    const now = this.now()
    const targets = full
      ? this.bucket.requestedRefs
      : this.bucket.requestedRefs.filter(ref => {
        const entry = this.bucket.entries.get(ref)
        if (entry && isArkmePresenceEntryFresh(entry.updatedAtMillis, now, ARKME_PRESENCE_TTL_MS)) return false
        const absent = this.bucket.absentAt.get(ref)
        if (absent !== undefined && isArkmePresenceEntryFresh(absent, now, ARKME_PRESENCE_TTL_MS)) return false
        return true
      })
    if (targets.length === 0) {
      this.scheduleNext()
      return
    }
    const capturedAccount = this.account
    const capturedBucket = this.bucket
    const gen = ++capturedBucket.requestGen
    const controller = new AbortController()
    capturedBucket.abortController?.abort()
    capturedBucket.abortController = controller
    capturedBucket.inFlight = true
    capturedBucket.pendingRefresh = false
    capturedBucket.pendingFullRefresh = false
    try {
      const result = await this.fetchBatch(targets, controller.signal)
      if (controller.signal.aborted || this.account !== capturedAccount || this.bucket !== capturedBucket
        || capturedBucket.requestGen !== gen || !this.foreground) return
      const doneAt = this.now()
      if (full) capturedBucket.lastRefreshAt = doneAt
      if (!isArkmePresenceDisplayModeActive(result.displayMode)) {
        capturedBucket.disabled = true
        this.clearCurrent({ resetDisabled: false, keepConsumers: true })
        return
      }
      const failedSet = new Set(result.failedRefs ?? [])
      const changedRefs = new Set<string>()
      for (const ref of targets) {
        if (failedSet.has(ref)) continue
        const incoming = result.items[ref]
        const previous = capturedBucket.entries.get(ref)?.presence
        if (incoming && (incoming.tier === 'online' || incoming.tier === 'push_reachable')) {
          capturedBucket.entries.set(ref, { presence: incoming, updatedAtMillis: doneAt })
          capturedBucket.absentAt.delete(ref)
          capturedBucket.authoritativelyAbsent.delete(ref)
          if (!sameArkmeCounterpartPresence(previous, incoming)) changedRefs.add(ref)
        } else {
          if (capturedBucket.entries.delete(ref)) changedRefs.add(ref)
          capturedBucket.absentAt.set(ref, doneAt)
          if (!capturedBucket.authoritativelyAbsent.has(ref)) {
            capturedBucket.authoritativelyAbsent.add(ref)
            changedRefs.add(ref)
          }
        }
      }
      for (const ref of changedRefs) {
        capturedBucket.listenersByRef.get(ref)?.forEach(listener => listener())
      }
      if (changedRefs.size > 0) capturedBucket.globalListeners.forEach(listener => listener())
    } catch {
      // Fail-open on transient errors: retain unexpired cache until TTL.
    } finally {
      if (this.bucket === capturedBucket && capturedBucket.requestGen === gen) {
        capturedBucket.abortController = undefined
        capturedBucket.inFlight = false
        if (capturedBucket.pendingRefresh && this.foreground && !capturedBucket.disabled && capturedBucket.requestedRefs.length > 0) {
          const nextFull = capturedBucket.pendingFullRefresh
          capturedBucket.pendingRefresh = false
          capturedBucket.pendingFullRefresh = false
          void this.refresh(nextFull)
        } else {
          this.scheduleNext()
        }
      }
    }
  }
}

export const callPresenceStore = new CallPresenceStore()

registerClientAccountReset(previousAccountKey => {
  callPresenceStore.clearAccount(previousAccountKey)
})

export function useCallPresence(
  account: string | undefined,
  presenceRef: string | undefined,
  fallback?: ArkmeCounterpartPresence | null,
  fallbackObservedAtMillis?: number,
): ArkmeCounterpartPresence | undefined {
  return useSyncExternalStore(
    listener => callPresenceStore.subscribe(account, presenceRef, listener),
    () => callPresenceStore.resolve(account, presenceRef, fallback, fallbackObservedAtMillis),
    () => undefined,
  )
}

export function useCallPresenceDisabled(account: string | undefined): boolean {
  return useSyncExternalStore(
    listener => callPresenceStore.subscribe(account, undefined, listener),
    () => callPresenceStore.isDisabled(account),
    () => false,
  )
}

export function useCallPresenceTargets(
  account: string | undefined,
  refs: readonly string[],
  active: boolean,
): void {
  const consumerRef = useRef<symbol | undefined>(undefined)
  if (consumerRef.current === undefined) consumerRef.current = Symbol('call-presence-consumer')
  const consumerId = consumerRef.current
  const key = refs.join('\0')
  useEffect(() => {
    if (account && active) {
      callPresenceStore.registerConsumer(account, consumerId, refs)
    } else {
      callPresenceStore.unregisterConsumer(consumerId)
    }
    return () => {
      callPresenceStore.unregisterConsumer(consumerId)
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [account, key, active, consumerId])
}
