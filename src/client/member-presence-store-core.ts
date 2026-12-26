// PARITY_SPEC: docs/feature-parity/online-presence.md
import {
  ARKME_GROUP_MEMBER_PRESENCE_MAX_TARGETS,
  ARKME_PRESENCE_REFRESH_INTERVAL_MS,
  ARKME_PRESENCE_TTL_MS,
  applyScopedPresenceBatch,
  isArkmePresenceDotVisible,
  isArkmePresenceEntryFresh,
  pruneExpiredAbsentEntries,
  pruneExpiredPresenceEntries,
  sameArkmeCounterpartPresence,
  type ArkmePresenceEntry,
} from '../presence.js'
import type { ArkmeCounterpartPresence } from '../types.js'

export type MemberPresencePriority = 1 | 2 | 3
export type MemberPresenceSnapshot = ReadonlyMap<string, ArkmeCounterpartPresence>

export const EMPTY_MEMBER_PRESENCE: MemberPresenceSnapshot = new Map()
const MIN_EXPIRY_TIMER_MS = 200
const EXPIRY_TIMER_LEEWAY_MS = 250

export interface MemberPresenceConsumerDemand<TTarget> {
  priority: MemberPresencePriority
  targets: TTarget[]
}

export interface MemberPresenceEntryState<TScope, TTarget> {
  account: string
  scope: TScope
  entries: Map<string, ArkmePresenceEntry>
  absentEntries: Map<string, number>
  snapshot: MemberPresenceSnapshot
  consumers: Map<string, MemberPresenceConsumerDemand<TTarget>>
  mergedTargets: TTarget[]
  activeEligibleSet: Set<string>
  failedInLatestCycle: Set<string>
  listeners: Set<() => void>
  memberListeners: Map<string, Set<() => void>>
  /** Guards async network fetches; never shared with expiryTimer or periodic refreshTimer. */
  refreshGeneration: number
  /** Independent generation for periodic 45s full refresh so incremental fetches never postpone it. */
  refreshTimerGeneration: number
  /** Independent generation for the 60s expiry timer so 45s refresh aborts never cancel TTL cleanup. */
  expiryGeneration: number
  lastRefreshAtMillis: number
  lastAttemptAtMillis: number
  disabled: boolean
  revoked: boolean
  pendingFollowUp: 'none' | 'uncovered' | 'force'
  inFlight: Promise<void> | undefined
  controller: AbortController | undefined
  debounceTimer: ReturnType<typeof setTimeout> | undefined
  refreshTimer: ReturnType<typeof setTimeout> | undefined
  expiryTimer: ReturnType<typeof setTimeout> | undefined
}

export interface MemberPresenceBatchResult {
  displayMode: string
  items: Record<string, ArkmeCounterpartPresence>
  failedMemberRefs: string[]
  scopeRevoked?: boolean
}

export interface MemberPresenceFetchContext<TScope, TTarget> {
  scope: TScope
  targets: readonly TTarget[]
  signal: AbortSignal
  isStillCurrent: () => boolean
  markRevoked: () => void
  markDisabledAt: (timestampMillis: number) => void
}

export interface MemberPresenceCoreConfig<TScope, TTarget> {
  now: () => number
  refreshIntervalMs: number
  ttlMs: number
  entryKey: (account: string | undefined, scope: TScope) => string
  targetKey: (target: TTarget) => string
  isValidTarget: (target: TTarget) => boolean
  isEligibleScope: (scope: TScope) => boolean
  isAuthoritativeClearError: (error: unknown) => boolean
  disableOnAuthoritativeError: boolean
  resetFlagsOnClear: boolean
  hasActiveDemand: (entry: MemberPresenceEntryState<TScope, TTarget>) => boolean
  shouldStopTimersOnIdle: (entry: MemberPresenceEntryState<TScope, TTarget>) => boolean
  incrementalOnlyWhenUncovered: (hasUncovered: boolean, stale: boolean) => boolean
  isStillCurrentScope?: (entry: MemberPresenceEntryState<TScope, TTarget>, capturedScope: TScope) => boolean
  fetchBatch: (context: MemberPresenceFetchContext<TScope, TTarget>) => Promise<MemberPresenceBatchResult | 'handled'>
}

function buildVisibleSnapshot(entries: ReadonlyMap<string, ArkmePresenceEntry>): MemberPresenceSnapshot {
  if (entries.size === 0) return EMPTY_MEMBER_PRESENCE
  const visible = new Map<string, ArkmeCounterpartPresence>()
  for (const [key, entry] of entries) {
    if (isArkmePresenceDotVisible(entry.presence)) {
      visible.set(key, entry.presence)
    }
  }
  return visible.size === 0 ? EMPTY_MEMBER_PRESENCE : visible
}

function sameSnapshot(left: MemberPresenceSnapshot, right: MemberPresenceSnapshot): boolean {
  if (left === right) return true
  if (left.size !== right.size) return false
  for (const [key, presence] of left) {
    if (!sameArkmeCounterpartPresence(presence, right.get(key))) return false
  }
  return true
}

/**
 * Shared ephemeral in-memory presence coordinator backing both Team and ordinary Group stores.
 * Preserves per-entry TTL, negative caching, single-flight 45s refresh, independent expiry timers,
 * authoritative clear semantics, and fine-grained per-member subscriptions.
 */
export class MemberPresenceStoreCore<TScope, TTarget> {
  private account: string | undefined
  private foreground = true
  private readonly entries = new Map<string, MemberPresenceEntryState<TScope, TTarget>>()
  private readonly now: () => number
  private readonly refreshIntervalMs: number
  private readonly ttlMs: number

  constructor(private readonly config: MemberPresenceCoreConfig<TScope, TTarget>) {
    this.now = config.now ?? Date.now
    this.refreshIntervalMs = config.refreshIntervalMs ?? ARKME_PRESENCE_REFRESH_INTERVAL_MS
    this.ttlMs = config.ttlMs ?? ARKME_PRESENCE_TTL_MS
  }

  getAccount(): string | undefined {
    return this.account
  }

  isForeground(): boolean {
    return this.foreground
  }

  getEntry(account: string | undefined, scope: TScope): MemberPresenceEntryState<TScope, TTarget> | undefined {
    return this.entries.get(this.config.entryKey(account, scope))
  }

  ensureEntry(identity: string, account: string, scope: TScope): MemberPresenceEntryState<TScope, TTarget> {
    let entry = this.entries.get(identity)
    if (entry === undefined) {
      entry = {
        account,
        scope,
        entries: new Map(),
        absentEntries: new Map(),
        snapshot: EMPTY_MEMBER_PRESENCE,
        consumers: new Map(),
        mergedTargets: [],
        activeEligibleSet: new Set(),
        failedInLatestCycle: new Set(),
        listeners: new Set(),
        memberListeners: new Map(),
        refreshGeneration: 0,
        refreshTimerGeneration: 0,
        expiryGeneration: 0,
        lastRefreshAtMillis: 0,
        lastAttemptAtMillis: 0,
        disabled: false,
        revoked: false,
        pendingFollowUp: 'none',
        inFlight: undefined,
        controller: undefined,
        debounceTimer: undefined,
        refreshTimer: undefined,
        expiryTimer: undefined,
      }
      this.entries.set(identity, entry)
    }
    return entry
  }

  isCurrentEntry(identity: string, entry: MemberPresenceEntryState<TScope, TTarget>): boolean {
    return this.entries.get(identity) === entry
  }

  activateAccount(account: string | undefined): void {
    if (account === this.account) return
    this.account = account
    for (const [identity, entry] of [...this.entries]) {
      if (entry.account !== account) {
        this.clearEntry(entry, true)
        this.entries.delete(identity)
      }
    }
  }

  setForeground(foreground: boolean): void {
    if (this.foreground === foreground) return
    this.foreground = foreground
    if (!foreground) {
      for (const entry of this.entries.values()) {
        this.clearEntry(entry, false)
      }
      return
    }
    for (const entry of this.entries.values()) {
      entry.disabled = false
      if (!entry.revoked && this.config.hasActiveDemand(entry) && this.config.isEligibleScope(entry.scope)) {
        void this.refreshEntry(entry, true)
      }
    }
  }

  get(account: string | undefined, scope: TScope | undefined): MemberPresenceSnapshot {
    if (account === undefined || account !== this.account || scope === undefined || !this.config.isEligibleScope(scope)) {
      return EMPTY_MEMBER_PRESENCE
    }
    return this.entries.get(this.config.entryKey(account, scope))?.snapshot ?? EMPTY_MEMBER_PRESENCE
  }

  getMember(
    account: string | undefined,
    scope: TScope | undefined,
    memberKey: string | undefined,
  ): ArkmeCounterpartPresence | undefined {
    if (
      account === undefined
      || account !== this.account
      || scope === undefined
      || !memberKey
      || !this.config.isEligibleScope(scope)
    ) {
      return undefined
    }
    return this.entries.get(this.config.entryKey(account, scope))?.snapshot.get(memberKey)
  }

  subscribe(
    account: string,
    scope: TScope,
    listener: () => void,
    hooks?: {
      onEntry?: (identity: string, entry: MemberPresenceEntryState<TScope, TTarget>) => void
      onEmptyListeners?: (entry: MemberPresenceEntryState<TScope, TTarget>) => void
    },
  ): () => void {
    const identity = this.config.entryKey(account, scope)
    const entry = this.ensureEntry(identity, account, scope)
    hooks?.onEntry?.(identity, entry)
    entry.listeners.add(listener)
    return () => {
      entry.listeners.delete(listener)
      if (entry.listeners.size === 0) hooks?.onEmptyListeners?.(entry)
      this.cleanupIfIdle(identity, entry)
    }
  }

  subscribeMember(
    account: string,
    scope: TScope,
    memberKey: string,
    listener: () => void,
    onEntry?: (entry: MemberPresenceEntryState<TScope, TTarget>) => void,
  ): () => void {
    const identity = this.config.entryKey(account, scope)
    const entry = this.ensureEntry(identity, account, scope)
    onEntry?.(entry)
    let set = entry.memberListeners.get(memberKey)
    if (set === undefined) {
      set = new Set()
      entry.memberListeners.set(memberKey, set)
    }
    set.add(listener)
    return () => {
      const current = entry.memberListeners.get(memberKey)
      if (current !== undefined) {
        current.delete(listener)
        if (current.size === 0) entry.memberListeners.delete(memberKey)
      }
      this.cleanupIfIdle(identity, entry)
    }
  }

  unregisterConsumer(account: string | undefined, scope: TScope, consumerId: string): void {
    if (account === undefined) return
    const identity = this.config.entryKey(account, scope)
    const entry = this.entries.get(identity)
    if (entry === undefined) return
    if (!entry.consumers.delete(consumerId)) return
    this.recomputeMergedTargets(entry)
    if (
      this.config.hasActiveDemand(entry)
      && this.foreground
      && !entry.disabled
      && !entry.revoked
      && this.config.isEligibleScope(entry.scope)
    ) {
      if (this.selectUncoveredTargets(entry, this.now()).length > 0) {
        void this.refreshEntry(entry, false, true)
      }
    }
    this.cleanupIfIdle(identity, entry)
  }

  refreshActive(): void {
    if (!this.foreground) return
    for (const entry of this.entries.values()) {
      if (entry.account !== this.account || entry.revoked || !this.config.hasActiveDemand(entry)) continue
      if (!this.config.isEligibleScope(entry.scope)) continue
      entry.disabled = false
      void this.refreshEntry(entry, true)
    }
  }

  removeMember(
    account: string | undefined,
    scope: TScope,
    memberKey: string,
    recomputeAfter = false,
  ): void {
    if (account === undefined || account !== this.account || !memberKey) return
    const entry = this.entries.get(this.config.entryKey(account, scope))
    if (entry === undefined) return
    for (const consumer of entry.consumers.values()) {
      consumer.targets = consumer.targets.filter(item => this.config.targetKey(item) !== memberKey)
    }
    if (recomputeAfter) {
      this.recomputeMergedTargets(entry)
    } else {
      entry.activeEligibleSet.delete(memberKey)
      entry.mergedTargets = entry.mergedTargets.filter(item => this.config.targetKey(item) !== memberKey)
    }
    entry.failedInLatestCycle.delete(memberKey)
    entry.absentEntries.delete(memberKey)
    if (entry.entries.delete(memberKey)) {
      this.publishIfChanged(entry)
      this.scheduleExpiry(entry)
    }
  }

  clear(account: string | undefined, scope: TScope): void {
    if (account === undefined) return
    const entry = this.entries.get(this.config.entryKey(account, scope))
    if (entry === undefined) return
    this.clearEntry(entry, this.config.resetFlagsOnClear)
  }

  reset(): void {
    for (const [identity, entry] of [...this.entries]) {
      this.clearEntry(entry, this.config.resetFlagsOnClear)
      if (!this.hasSubscribersOrConsumers(entry)) this.entries.delete(identity)
    }
  }

  hasSubscribersOrConsumers(entry: MemberPresenceEntryState<TScope, TTarget>): boolean {
    return entry.listeners.size > 0 || entry.memberListeners.size > 0 || entry.consumers.size > 0
  }

  cleanupIfIdle(identity: string, entry: MemberPresenceEntryState<TScope, TTarget>): void {
    if (this.config.shouldStopTimersOnIdle(entry)) {
      if (entry.refreshTimer !== undefined) {
        clearTimeout(entry.refreshTimer)
        entry.refreshTimer = undefined
      }
      if (entry.debounceTimer !== undefined) {
        clearTimeout(entry.debounceTimer)
        entry.debounceTimer = undefined
      }
    }
    if (!this.hasSubscribersOrConsumers(entry)) {
      this.clearEntry(entry, this.config.resetFlagsOnClear)
      if (this.entries.get(identity) === entry) this.entries.delete(identity)
    }
  }

  recomputeMergedTargets(entry: MemberPresenceEntryState<TScope, TTarget>): void {
    const sorted = [...entry.consumers.values()].sort((a, b) => a.priority - b.priority)
    const ordered: TTarget[] = []
    const set = new Set<string>()
    for (const consumer of sorted) {
      for (const target of consumer.targets) {
        if (!this.config.isValidTarget(target)) continue
        const key = this.config.targetKey(target)
        if (set.has(key)) continue
        set.add(key)
        ordered.push(target)
        if (ordered.length >= ARKME_GROUP_MEMBER_PRESENCE_MAX_TARGETS) {
          entry.mergedTargets = ordered
          entry.activeEligibleSet = set
          return
        }
      }
    }
    entry.mergedTargets = ordered
    entry.activeEligibleSet = set
  }

  selectUncoveredTargets(entry: MemberPresenceEntryState<TScope, TTarget>, nowMillis: number): TTarget[] {
    return entry.mergedTargets.filter(target => {
      const key = this.config.targetKey(target)
      const existing = entry.entries.get(key)
      if (existing !== undefined && isArkmePresenceEntryFresh(existing.updatedAtMillis, nowMillis, this.ttlMs)) return false
      const absentAt = entry.absentEntries.get(key)
      if (absentAt !== undefined && isArkmePresenceEntryFresh(absentAt, nowMillis, this.ttlMs)) return false
      if (entry.failedInLatestCycle.has(key)) return false
      return true
    })
  }

  triggerConsumerRefresh(
    entry: MemberPresenceEntryState<TScope, TTarget>,
    debounceMs: number,
    requireActiveDemandBeforeCheck: boolean,
  ): void {
    if (requireActiveDemandBeforeCheck && !this.config.hasActiveDemand(entry)) return
    if (!this.foreground || entry.disabled || entry.revoked || entry.mergedTargets.length === 0) return

    const nowMillis = this.now()
    const hasUncovered = this.selectUncoveredTargets(entry, nowMillis).length > 0
    const lastContact = Math.max(entry.lastRefreshAtMillis, entry.lastAttemptAtMillis)
    const stale = lastContact === 0 || nowMillis - lastContact >= this.refreshIntervalMs
    if (!hasUncovered && !stale) return

    if (debounceMs > 0 && lastContact > 0) {
      if (entry.debounceTimer !== undefined) clearTimeout(entry.debounceTimer)
      const gen = entry.refreshGeneration
      entry.debounceTimer = setTimeout(() => {
        entry.debounceTimer = undefined
        if (gen !== entry.refreshGeneration || !this.foreground || entry.disabled || entry.revoked) return
        if (requireActiveDemandBeforeCheck && !this.config.hasActiveDemand(entry)) return
        void this.refreshEntry(entry, false, true)
      }, debounceMs)
      return
    }
    if (entry.debounceTimer !== undefined) {
      clearTimeout(entry.debounceTimer)
      entry.debounceTimer = undefined
    }
    if (entry.inFlight !== undefined && hasUncovered && entry.pendingFollowUp === 'none') {
      entry.pendingFollowUp = 'uncovered'
    }
    void this.refreshEntry(entry, false, this.config.incrementalOnlyWhenUncovered(hasUncovered, stale))
  }

  clearEntry(entry: MemberPresenceEntryState<TScope, TTarget>, resetDisabledAndRevoked: boolean): void {
    entry.refreshGeneration += 1
    entry.refreshTimerGeneration += 1
    entry.expiryGeneration += 1
    entry.controller?.abort()
    entry.controller = undefined
    entry.inFlight = undefined
    if (entry.debounceTimer !== undefined) {
      clearTimeout(entry.debounceTimer)
      entry.debounceTimer = undefined
    }
    if (entry.refreshTimer !== undefined) {
      clearTimeout(entry.refreshTimer)
      entry.refreshTimer = undefined
    }
    if (entry.expiryTimer !== undefined) {
      clearTimeout(entry.expiryTimer)
      entry.expiryTimer = undefined
    }
    entry.lastRefreshAtMillis = 0
    entry.lastAttemptAtMillis = 0
    entry.pendingFollowUp = 'none'
    entry.failedInLatestCycle.clear()
    entry.absentEntries.clear()
    if (resetDisabledAndRevoked) {
      entry.disabled = false
      entry.revoked = false
    }
    if (entry.entries.size > 0 || entry.snapshot !== EMPTY_MEMBER_PRESENCE) {
      entry.entries.clear()
      this.publishIfChanged(entry)
    }
  }

  publishIfChanged(entry: MemberPresenceEntryState<TScope, TTarget>): void {
    const prevSnapshot = entry.snapshot
    const nextSnapshot = buildVisibleSnapshot(entry.entries)
    if (sameSnapshot(prevSnapshot, nextSnapshot)) return
    entry.snapshot = nextSnapshot
    for (const listener of entry.listeners) listener()
    if (entry.memberListeners.size > 0) {
      const changedKeys = new Set<string>()
      for (const [key, prev] of prevSnapshot) {
        if (!sameArkmeCounterpartPresence(prev, nextSnapshot.get(key))) changedKeys.add(key)
      }
      for (const [key, next] of nextSnapshot) {
        if (!sameArkmeCounterpartPresence(prevSnapshot.get(key), next)) changedKeys.add(key)
      }
      for (const key of changedKeys) {
        const listeners = entry.memberListeners.get(key)
        if (listeners !== undefined) {
          for (const listener of listeners) listener()
        }
      }
    }
  }

  private scheduleRefresh(entry: MemberPresenceEntryState<TScope, TTarget>, preserveExisting = false): void {
    if (preserveExisting && entry.refreshTimer !== undefined) return
    if (entry.refreshTimer !== undefined) {
      clearTimeout(entry.refreshTimer)
      entry.refreshTimer = undefined
    }
    if (
      !this.foreground
      || entry.disabled
      || entry.revoked
      || !this.config.hasActiveDemand(entry)
      || !this.config.isEligibleScope(entry.scope)
    ) {
      return
    }
    const timerGen = ++entry.refreshTimerGeneration
    const anchor = Math.max(entry.lastRefreshAtMillis, entry.lastAttemptAtMillis) || this.now()
    const delayMs = Math.max(100, anchor + this.refreshIntervalMs - this.now())
    entry.refreshTimer = setTimeout(() => {
      entry.refreshTimer = undefined
      if (timerGen !== entry.refreshTimerGeneration) return
      if (!this.foreground || entry.disabled || entry.revoked || !this.config.hasActiveDemand(entry)) return
      void this.refreshEntry(entry, true)
    }, delayMs)
  }

  scheduleExpiry(entry: MemberPresenceEntryState<TScope, TTarget>): void {
    if (entry.expiryTimer !== undefined) {
      clearTimeout(entry.expiryTimer)
      entry.expiryTimer = undefined
    }
    entry.expiryGeneration += 1
    const capturedExpiryGen = entry.expiryGeneration
    let earliestUpdatedAtMillis: number | undefined
    for (const item of entry.entries.values()) {
      if (earliestUpdatedAtMillis === undefined || item.updatedAtMillis < earliestUpdatedAtMillis) {
        earliestUpdatedAtMillis = item.updatedAtMillis
      }
    }
    for (const observedAt of entry.absentEntries.values()) {
      if (earliestUpdatedAtMillis === undefined || observedAt < earliestUpdatedAtMillis) {
        earliestUpdatedAtMillis = observedAt
      }
    }
    if (earliestUpdatedAtMillis === undefined) return
    const delayMs = Math.max(
      MIN_EXPIRY_TIMER_MS,
      earliestUpdatedAtMillis + this.ttlMs - this.now() + EXPIRY_TIMER_LEEWAY_MS,
    )
    entry.expiryTimer = setTimeout(() => {
      entry.expiryTimer = undefined
      if (capturedExpiryGen !== entry.expiryGeneration) return
      const nowMillis = this.now()
      const prevEntries = entry.entries
      const prevAbsent = entry.absentEntries
      const pruned = pruneExpiredPresenceEntries(prevEntries, nowMillis, this.ttlMs)
      entry.absentEntries = pruneExpiredAbsentEntries(prevAbsent, nowMillis, this.ttlMs)
      for (const key of prevEntries.keys()) {
        if (!pruned.next.has(key)) entry.failedInLatestCycle.delete(key)
      }
      for (const key of prevAbsent.keys()) {
        if (!entry.absentEntries.has(key)) entry.failedInLatestCycle.delete(key)
      }
      if (pruned.changed) {
        entry.entries = pruned.next
        this.publishIfChanged(entry)
      }
      if (entry.entries.size > 0 || entry.absentEntries.size > 0) this.scheduleExpiry(entry)
    }, delayMs)
  }

  async refreshEntry(
    entry: MemberPresenceEntryState<TScope, TTarget>,
    force: boolean,
    incrementalOnly = false,
  ): Promise<void> {
    if (!this.foreground || entry.account !== this.account || !this.config.hasActiveDemand(entry)) return
    if (entry.disabled || entry.revoked || !this.config.isEligibleScope(entry.scope)) return
    const nowMillis = this.now()
    const lastContact = Math.max(entry.lastRefreshAtMillis, entry.lastAttemptAtMillis)
    const stale = lastContact === 0 || nowMillis - lastContact >= this.refreshIntervalMs
    const isFullRefresh = force || stale || !incrementalOnly
    const targets = isFullRefresh
      ? [...entry.mergedTargets]
      : this.selectUncoveredTargets(entry, nowMillis)
    if (targets.length === 0) return
    if (entry.inFlight !== undefined) {
      if (force) entry.pendingFollowUp = 'force'
      else if (entry.pendingFollowUp === 'none') entry.pendingFollowUp = 'uncovered'
      return await entry.inFlight
    }
    if (isFullRefresh && entry.refreshTimer !== undefined) {
      clearTimeout(entry.refreshTimer)
      entry.refreshTimer = undefined
      entry.refreshTimerGeneration += 1
    }
    if (entry.debounceTimer !== undefined) {
      clearTimeout(entry.debounceTimer)
      entry.debounceTimer = undefined
    }
    // Incrementing refreshGeneration never cancels expiryTimer / expiryGeneration or an incremental refreshTimer.
    const refreshGen = ++entry.refreshGeneration
    const controller = new AbortController()
    entry.controller = controller
    const capturedScope = entry.scope

    const isStillCurrent = () =>
      !controller.signal.aborted
      && refreshGen === entry.refreshGeneration
      && entry.account === this.account
      && this.foreground
      && !entry.revoked
      && this.config.hasActiveDemand(entry)
      && this.config.isEligibleScope(entry.scope)
      && (this.config.isStillCurrentScope?.(entry, capturedScope) ?? true)

    const markRevoked = () => {
      entry.revoked = true
      this.clearEntry(entry, false)
    }

    const markDisabledAt = (timestampMillis: number) => {
      entry.disabled = true
      entry.entries.clear()
      entry.absentEntries.clear()
      entry.failedInLatestCycle.clear()
      entry.lastRefreshAtMillis = timestampMillis
      entry.lastAttemptAtMillis = timestampMillis
      this.publishIfChanged(entry)
      this.scheduleExpiry(entry)
    }

    const work = Promise.resolve()
      .then(async () => {
        const result = await this.config.fetchBatch({
          scope: capturedScope,
          targets,
          signal: controller.signal,
          isStillCurrent,
          markRevoked,
          markDisabledAt,
        })
        if (result === 'handled' || !isStillCurrent()) return
        const observedAtMillis = this.now()
        const requestedKeys = targets.map(target => this.config.targetKey(target))
        const applied = applyScopedPresenceBatch(
          entry.entries,
          entry.absentEntries,
          requestedKeys,
          entry.activeEligibleSet,
          result,
          observedAtMillis,
          observedAtMillis,
          this.ttlMs,
        )
        if (applied.scopeRevoked) {
          markRevoked()
          return
        }
        if (applied.disabled) {
          markDisabledAt(observedAtMillis)
          return
        }
        entry.entries = applied.next
        entry.absentEntries = applied.nextAbsent
        if (isFullRefresh || entry.lastRefreshAtMillis === 0) {
          entry.lastRefreshAtMillis = observedAtMillis
        }
        if (isFullRefresh || entry.lastAttemptAtMillis === 0) {
          entry.lastAttemptAtMillis = observedAtMillis
        }
        if (isFullRefresh) entry.failedInLatestCycle.clear()
        const failedSet = new Set(result.failedMemberRefs)
        for (const key of requestedKeys) {
          if (failedSet.has(key)) entry.failedInLatestCycle.add(key)
          else entry.failedInLatestCycle.delete(key)
        }
        this.publishIfChanged(entry)
        this.scheduleExpiry(entry)
        this.scheduleRefresh(entry, !isFullRefresh)
      })
      .catch(error => {
        if (!isStillCurrent()) return
        if (this.config.isAuthoritativeClearError(error)) {
          if (this.config.disableOnAuthoritativeError) entry.disabled = true
          this.clearEntry(entry, false)
          return
        }
        const attemptAtMillis = this.now()
        if (isFullRefresh || entry.lastAttemptAtMillis === 0) {
          entry.lastAttemptAtMillis = attemptAtMillis
        }
        for (const target of targets) entry.failedInLatestCycle.add(this.config.targetKey(target))
        const pruned = pruneExpiredPresenceEntries(entry.entries, attemptAtMillis, this.ttlMs)
        entry.absentEntries = pruneExpiredAbsentEntries(entry.absentEntries, attemptAtMillis, this.ttlMs)
        if (pruned.changed) {
          entry.entries = pruned.next
          this.publishIfChanged(entry)
        }
        this.scheduleExpiry(entry)
        this.scheduleRefresh(entry, !isFullRefresh)
      })
      .finally(() => {
        if (entry.controller === controller) {
          entry.controller = undefined
          entry.inFlight = undefined
          const followUp = entry.pendingFollowUp
          entry.pendingFollowUp = 'none'
          const nowAfter = this.now()
          const shouldFollowUp = followUp === 'force'
            || (followUp === 'uncovered' && this.selectUncoveredTargets(entry, nowAfter).length > 0)
          if (
            shouldFollowUp
            && refreshGen === entry.refreshGeneration
            && entry.account === this.account
            && this.foreground
            && !entry.disabled
            && !entry.revoked
            && this.config.hasActiveDemand(entry)
            && this.config.isEligibleScope(entry.scope)
          ) {
            void this.refreshEntry(entry, followUp === 'force', followUp === 'uncovered')
          }
        }
      })

    entry.inFlight = work
    await work
  }
}
