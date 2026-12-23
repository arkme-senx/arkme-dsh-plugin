// PARITY_SPEC: docs/feature-parity/online-presence.md
import { useCallback, useEffect, useMemo, useRef, useSyncExternalStore } from 'react'
import { invalidatesMemberSnapshot } from '../member-directory.js'
import {
  ARKME_GROUP_MEMBER_PRESENCE_MAX_TARGETS,
  ARKME_PRESENCE_REFRESH_INTERVAL_MS,
  ARKME_PRESENCE_TIMELINE_DEBOUNCE_MS,
  ARKME_PRESENCE_TTL_MS,
  applyScopedPresenceBatch,
  isArkmePresenceDotVisible,
  isArkmePresenceEntryFresh,
  pruneExpiredAbsentEntries,
  pruneExpiredPresenceEntries,
  sameArkmeCounterpartPresence,
  type ArkmePresenceEntry,
} from '../presence.js'
import type {
  ArkmeConversationMemberItem,
  ArkmeCounterpartPresence,
  ArkmeGroupMemberPresenceBatch,
  ArkmeSourceItem,
} from '../types.js'
import { callArkme } from './api.js'

type Source = Pick<ArkmeSourceItem, 'sourceRef' | 'sourceKey' | 'kind' | 'accessKind'>

export type GroupMemberPresenceSnapshot = ReadonlyMap<string, ArkmeCounterpartPresence>
export type GroupPresencePriority = 1 | 2 | 3

const EMPTY_PRESENCE: GroupMemberPresenceSnapshot = new Map()
const MIN_EXPIRY_TIMER_MS = 200
const EXPIRY_TIMER_LEEWAY_MS = 250
const DRAWER_CONSUMER_ID = '__drawer__'

export interface GroupMemberPresenceStoreOptions {
  fetchPresence?: (
    sourceRef: string,
    memberRefs: readonly string[],
    signal: AbortSignal,
  ) => Promise<ArkmeGroupMemberPresenceBatch>
  now?: () => number
  refreshIntervalMs?: number
  ttlMs?: number
}

interface ConsumerDemand {
  priority: GroupPresencePriority
  refs: string[]
}

interface Entry {
  account: string
  source: Source
  entries: Map<string, ArkmePresenceEntry>
  absentEntries: Map<string, number>
  snapshot: GroupMemberPresenceSnapshot
  consumers: Map<string, ConsumerDemand>
  activeEligibleRefs: string[]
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
  pendingFollowUp: 'none' | 'uncovered' | 'force'
  inFlight: Promise<void> | undefined
  controller: AbortController | undefined
  debounceTimer: ReturnType<typeof setTimeout> | undefined
  refreshTimer: ReturnType<typeof setTimeout> | undefined
  expiryTimer: ReturnType<typeof setTimeout> | undefined
}

function sourceKeyOf(source: Source): string { return source.sourceKey ?? source.sourceRef }
function entryKey(account: string | undefined, source: Source): string { return JSON.stringify([account, sourceKeyOf(source)]) }

function isPresenceAuthOrAccessError(error: unknown): boolean {
  if (invalidatesMemberSnapshot(error)) return true
  if (typeof error === 'object' && error !== null) {
    const err = error as { status?: unknown; httpStatus?: unknown; upstreamStatus?: unknown; code?: unknown; body?: { code?: unknown; status?: unknown } }
    const status = err.status ?? err.httpStatus ?? err.upstreamStatus ?? err.body?.status
    if (status === 401 || status === 403) return true
    const code = err.body?.code ?? err.code
    if (
      code === 'auth-http-401'
      || code === 'auth-http-403'
      || code === 'auth-required'
      || code === 'chat-forbidden'
      || code === 'chat-member-ref-invalid'
      || code === 'member-cursor-invalid'
    ) return true
  }
  return false
}

function buildVisibleSnapshot(entries: ReadonlyMap<string, ArkmePresenceEntry>): GroupMemberPresenceSnapshot {
  if (entries.size === 0) return EMPTY_PRESENCE
  const visible = new Map<string, ArkmeCounterpartPresence>()
  for (const [ref, entry] of entries) {
    if (isArkmePresenceDotVisible(entry.presence)) visible.set(ref, entry.presence)
  }
  return visible.size === 0 ? EMPTY_PRESENCE : visible
}

function sameSnapshot(left: GroupMemberPresenceSnapshot, right: GroupMemberPresenceSnapshot): boolean {
  if (left === right) return true
  if (left.size !== right.size) return false
  for (const [ref, presence] of left) {
    if (!sameArkmeCounterpartPresence(presence, right.get(ref))) return false
  }
  return true
}

function eligibleTargetRefs(members: readonly ArkmeConversationMemberItem[]): string[] {
  const refs: string[] = []
  const seen = new Set<string>()
  for (const member of members) {
    if (member.status !== 'active' || member.isSelf) continue
    if (!member.memberRef || seen.has(member.memberRef)) continue
    seen.add(member.memberRef)
    refs.push(member.memberRef)
    if (refs.length >= ARKME_GROUP_MEMBER_PRESENCE_MAX_TARGETS) break
  }
  return refs
}

function mergeConsumerRefs(consumers: ReadonlyMap<string, ConsumerDemand>): {
  ordered: string[]
  set: Set<string>
} {
  const sorted = [...consumers.values()].sort((a, b) => a.priority - b.priority)
  const ordered: string[] = []
  const set = new Set<string>()
  for (const consumer of sorted) {
    for (const ref of consumer.refs) {
      if (!ref || set.has(ref)) continue
      set.add(ref)
      ordered.push(ref)
      if (ordered.length >= ARKME_GROUP_MEMBER_PRESENCE_MAX_TARGETS) {
        return { ordered, set }
      }
    }
  }
  return { ordered, set }
}

/**
 * Shared ephemeral in-memory presence coordinator for ordinary group chats:
 * - Group chat message timeline (debounced visible senders, per-member fine-grained dot subscriptions)
 * - Group chat read/unread receipt detail popover (high-priority demand sharing cache)
 * - GroupMembersDrawer (roster consumer)
 * Strictly isolated from ConversationMembersStore and SQLite member caches:
 * - 45s single-flight refresh while open & foreground
 * - 60s per-member TTL + 60s negative cache with independent expiryGeneration timer
 * - Partial failure preserves unexpired entries with original per-member timestamps
 * - Immediate clear on close, background, account/source switch, team_delegation, auth error, or display_mode=off
 */
export class GroupMemberPresenceStore {
  private account: string | undefined
  private foreground = true
  private readonly entries = new Map<string, Entry>()
  private readonly fetchPresence: NonNullable<GroupMemberPresenceStoreOptions['fetchPresence']>
  private readonly now: () => number
  private readonly refreshIntervalMs: number
  private readonly ttlMs: number

  constructor(options: GroupMemberPresenceStoreOptions = {}) {
    this.fetchPresence = options.fetchPresence ?? (async (sourceRef, memberRefs, signal) =>
      await callArkme<ArkmeGroupMemberPresenceBatch>('source.members.presence', { sourceRef, memberRefs: [...memberRefs] }, signal))
    this.now = options.now ?? Date.now
    this.refreshIntervalMs = options.refreshIntervalMs ?? ARKME_PRESENCE_REFRESH_INTERVAL_MS
    this.ttlMs = options.ttlMs ?? ARKME_PRESENCE_TTL_MS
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
      if (this.hasActiveDemand(entry) && this.isEligibleGroup(entry.source)) {
        void this.refreshEntry(entry, true)
      }
    }
  }

  get(account: string | undefined, source: Source | undefined): GroupMemberPresenceSnapshot {
    if (account === undefined || account !== this.account || source === undefined || !this.isEligibleGroup(source)) {
      return EMPTY_PRESENCE
    }
    return this.entries.get(entryKey(account, source))?.snapshot ?? EMPTY_PRESENCE
  }

  getMember(
    account: string | undefined,
    source: Source | undefined,
    memberRef: string | undefined,
  ): ArkmeCounterpartPresence | undefined {
    if (account === undefined || account !== this.account || source === undefined || !memberRef || !this.isEligibleGroup(source)) {
      return undefined
    }
    return this.entries.get(entryKey(account, source))?.snapshot.get(memberRef)
  }

  subscribe(account: string, source: Source, listener: () => void): () => void {
    const identity = entryKey(account, source)
    const entry = this.ensureEntry(identity, account, source)
    if (entry.source.sourceRef !== source.sourceRef || entry.source.accessKind !== source.accessKind) {
      entry.source = source
      this.clearEntry(entry, false)
    } else {
      entry.source = source
    }
    entry.disabled = false
    entry.listeners.add(listener)
    if (this.isEligibleGroup(source) && this.foreground && entry.activeEligibleRefs.length > 0) {
      queueMicrotask(() => {
        if (this.entries.get(identity) === entry && this.hasActiveDemand(entry)) {
          void this.refreshEntry(entry, false)
        }
      })
    }
    return () => {
      entry.listeners.delete(listener)
      if (entry.listeners.size === 0) {
        entry.consumers.delete(DRAWER_CONSUMER_ID)
        this.recomputeMergedRefs(entry)
      }
      this.cleanupIfIdle(identity, entry)
    }
  }

  subscribeMember(account: string, source: Source, memberRef: string, listener: () => void): () => void {
    const identity = entryKey(account, source)
    const entry = this.ensureEntry(identity, account, source)
    if (entry.source.sourceRef !== source.sourceRef || entry.source.accessKind !== source.accessKind) {
      entry.source = source
      this.clearEntry(entry, false)
    } else {
      entry.source = source
    }
    let set = entry.memberListeners.get(memberRef)
    if (set === undefined) {
      set = new Set()
      entry.memberListeners.set(memberRef, set)
    }
    set.add(listener)
    return () => {
      const current = entry.memberListeners.get(memberRef)
      if (current !== undefined) {
        current.delete(listener)
        if (current.size === 0) entry.memberListeners.delete(memberRef)
      }
      this.cleanupIfIdle(identity, entry)
    }
  }

  syncConsumer(
    account: string | undefined,
    source: Source,
    consumerId: string,
    memberRefs: readonly string[],
    options: { priority?: GroupPresencePriority; debounceMs?: number } = {},
  ): void {
    if (account === undefined || account !== this.account) return
    const identity = entryKey(account, source)
    const entry = this.ensureEntry(identity, account, source)
    const accessChanged = entry.source.accessKind !== source.accessKind || entry.source.sourceRef !== source.sourceRef
    entry.source = source
    if (!this.isEligibleGroup(source)) {
      this.clearEntry(entry, false)
      return
    }
    if (accessChanged) {
      this.clearEntry(entry, false)
      entry.disabled = false
    }
    const deduped: string[] = []
    const seen = new Set<string>()
    for (const ref of memberRefs) {
      if (!ref || seen.has(ref)) continue
      seen.add(ref)
      deduped.push(ref)
      if (deduped.length >= ARKME_GROUP_MEMBER_PRESENCE_MAX_TARGETS) break
    }
    entry.consumers.set(consumerId, {
      priority: options.priority ?? 2,
      refs: deduped,
    })
    this.recomputeMergedRefs(entry)
    this.triggerConsumerRefresh(entry, options.debounceMs ?? 0)
  }

  unregisterConsumer(account: string | undefined, source: Source, consumerId: string): void {
    if (account === undefined) return
    const identity = entryKey(account, source)
    const entry = this.entries.get(identity)
    if (entry === undefined) return
    if (!entry.consumers.delete(consumerId)) return
    this.recomputeMergedRefs(entry)
    if (this.hasActiveDemand(entry) && this.foreground && !entry.disabled && this.isEligibleGroup(entry.source)) {
      if (this.selectUncoveredRefs(entry, this.now()).length > 0) {
        void this.refreshEntry(entry, false, true)
      }
    }
    this.cleanupIfIdle(identity, entry)
  }

  syncMembers(account: string | undefined, source: Source, members: readonly ArkmeConversationMemberItem[]): void {
    if (account === undefined || account !== this.account) return
    const identity = entryKey(account, source)
    const entry = this.entries.get(identity)
    if (entry === undefined) return
    const accessChanged = entry.source.accessKind !== source.accessKind || entry.source.sourceRef !== source.sourceRef
    entry.source = source
    if (!this.isEligibleGroup(source)) {
      this.clearEntry(entry, false)
      return
    }
    if (accessChanged) {
      this.clearEntry(entry, false)
      entry.disabled = false
    }
    const nextRefs = eligibleTargetRefs(members)
    const drawerSet = new Set(nextRefs)
    // Drop any explicitly known inactive/removed/self member from the roster snapshot immediately.
    const inactiveOrSelfRefs = new Set<string>()
    for (const member of members) {
      if ((member.status !== 'active' || member.isSelf) && member.memberRef) {
        inactiveOrSelfRefs.add(member.memberRef)
      }
    }
    const previousDrawerRefs = entry.consumers.get(DRAWER_CONSUMER_ID)?.refs ?? []
    entry.consumers.set(DRAWER_CONSUMER_ID, { priority: 3, refs: nextRefs })
    this.recomputeMergedRefs(entry)

    // Immediately drop removed/inactive/self members from ephemeral cache.
    let pruned = false
    for (const ref of [...entry.entries.keys()]) {
      const removedFromDrawer = previousDrawerRefs.includes(ref) && !drawerSet.has(ref)
      if (inactiveOrSelfRefs.has(ref) || removedFromDrawer || !entry.activeEligibleSet.has(ref)) {
        entry.entries.delete(ref)
        entry.absentEntries.delete(ref)
        pruned = true
      }
    }
    if (pruned) {
      this.publishIfChanged(entry)
      this.scheduleExpiry(entry)
    }

    if (entry.listeners.size === 0 && entry.consumers.size === 0) return
    this.triggerConsumerRefresh(entry, 0)
  }

  refreshActive(): void {
    if (!this.foreground) return
    for (const entry of this.entries.values()) {
      if (entry.account !== this.account || !this.hasActiveDemand(entry)) continue
      if (!this.isEligibleGroup(entry.source)) continue
      entry.disabled = false
      void this.refreshEntry(entry, true)
    }
  }

  removeMember(account: string | undefined, source: Pick<ArkmeSourceItem, 'sourceRef' | 'sourceKey'>, memberRef: string): void {
    if (account === undefined || account !== this.account) return
    const entry = this.entries.get(entryKey(account, { ...source, kind: 'group_chat' }))
    if (entry === undefined) return
    for (const consumer of entry.consumers.values()) {
      consumer.refs = consumer.refs.filter(ref => ref !== memberRef)
    }
    this.recomputeMergedRefs(entry)
    entry.failedInLatestCycle.delete(memberRef)
    entry.absentEntries.delete(memberRef)
    if (entry.entries.delete(memberRef)) {
      this.publishIfChanged(entry)
      this.scheduleExpiry(entry)
    }
  }

  clear(account: string | undefined, source: Pick<ArkmeSourceItem, 'sourceRef' | 'sourceKey'>): void {
    if (account === undefined) return
    const identity = entryKey(account, { ...source, kind: 'group_chat' })
    const entry = this.entries.get(identity)
    if (entry === undefined) return
    this.clearEntry(entry, false)
  }

  reset(): void {
    for (const [identity, entry] of [...this.entries]) {
      this.clearEntry(entry, false)
      if (!this.hasSubscribersOrConsumers(entry)) this.entries.delete(identity)
    }
  }

  private isEligibleGroup(source: Source): boolean {
    return source.kind === 'group_chat' && source.accessKind !== 'team_delegation'
  }

  private hasSubscribersOrConsumers(entry: Entry): boolean {
    return entry.listeners.size > 0 || entry.memberListeners.size > 0 || entry.consumers.size > 0
  }

  private hasActiveDemand(entry: Entry): boolean {
    return entry.activeEligibleRefs.length > 0 && (entry.listeners.size > 0 || entry.consumers.size > 0)
  }

  private cleanupIfIdle(identity: string, entry: Entry): void {
    if (entry.listeners.size === 0 && entry.consumers.size === 0) {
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
      this.clearEntry(entry, false)
      if (this.entries.get(identity) === entry) this.entries.delete(identity)
    }
  }

  private recomputeMergedRefs(entry: Entry): void {
    const merged = mergeConsumerRefs(entry.consumers)
    entry.activeEligibleRefs = merged.ordered
    entry.activeEligibleSet = merged.set
  }

  private selectUncoveredRefs(entry: Entry, nowMillis: number): string[] {
    return entry.activeEligibleRefs.filter(ref => {
      const existing = entry.entries.get(ref)
      if (existing !== undefined && isArkmePresenceEntryFresh(existing.updatedAtMillis, nowMillis, this.ttlMs)) return false
      const absentAt = entry.absentEntries.get(ref)
      if (absentAt !== undefined && isArkmePresenceEntryFresh(absentAt, nowMillis, this.ttlMs)) return false
      if (entry.failedInLatestCycle.has(ref)) return false
      return true
    })
  }

  private triggerConsumerRefresh(entry: Entry, debounceMs: number): void {
    if (!this.hasActiveDemand(entry) || !this.foreground || entry.disabled) return
    const nowMillis = this.now()
    const uncovered = this.selectUncoveredRefs(entry, nowMillis)
    const hasUncovered = uncovered.length > 0
    const lastContact = Math.max(entry.lastRefreshAtMillis, entry.lastAttemptAtMillis)
    const stale = lastContact === 0 || nowMillis - lastContact >= this.refreshIntervalMs
    if (!hasUncovered && !stale) return

    if (debounceMs > 0 && lastContact > 0) {
      if (entry.debounceTimer !== undefined) clearTimeout(entry.debounceTimer)
      const gen = entry.refreshGeneration
      entry.debounceTimer = setTimeout(() => {
        entry.debounceTimer = undefined
        if (gen !== entry.refreshGeneration || !this.foreground || entry.disabled || !this.hasActiveDemand(entry)) return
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
    void this.refreshEntry(entry, false, hasUncovered && !stale)
  }

  private ensureEntry(identity: string, account: string, source: Source): Entry {
    let entry = this.entries.get(identity)
    if (entry === undefined) {
      entry = {
        account,
        source,
        entries: new Map(),
        absentEntries: new Map(),
        snapshot: EMPTY_PRESENCE,
        consumers: new Map(),
        activeEligibleRefs: [],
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

  private clearEntry(entry: Entry, resetDisabled: boolean): void {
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
    if (resetDisabled) entry.disabled = false
    if (entry.entries.size > 0 || entry.snapshot !== EMPTY_PRESENCE) {
      entry.entries.clear()
      this.publishIfChanged(entry)
    }
  }

  private publishIfChanged(entry: Entry): void {
    const prevSnapshot = entry.snapshot
    const nextSnapshot = buildVisibleSnapshot(entry.entries)
    if (sameSnapshot(prevSnapshot, nextSnapshot)) return
    entry.snapshot = nextSnapshot
    for (const listener of entry.listeners) listener()
    if (entry.memberListeners.size > 0) {
      const changedRefs = new Set<string>()
      for (const [ref, prev] of prevSnapshot) {
        if (!sameArkmeCounterpartPresence(prev, nextSnapshot.get(ref))) changedRefs.add(ref)
      }
      for (const [ref, next] of nextSnapshot) {
        if (!sameArkmeCounterpartPresence(prevSnapshot.get(ref), next)) changedRefs.add(ref)
      }
      for (const ref of changedRefs) {
        const listeners = entry.memberListeners.get(ref)
        if (listeners !== undefined) {
          for (const listener of listeners) listener()
        }
      }
    }
  }

  private scheduleRefresh(entry: Entry, preserveExisting = false): void {
    if (preserveExisting && entry.refreshTimer !== undefined) return
    if (entry.refreshTimer !== undefined) {
      clearTimeout(entry.refreshTimer)
      entry.refreshTimer = undefined
    }
    if (!this.foreground || !this.hasActiveDemand(entry) || entry.disabled || !this.isEligibleGroup(entry.source)) return
    const timerGen = ++entry.refreshTimerGeneration
    const anchor = Math.max(entry.lastRefreshAtMillis, entry.lastAttemptAtMillis) || this.now()
    const delayMs = Math.max(100, anchor + this.refreshIntervalMs - this.now())
    entry.refreshTimer = setTimeout(() => {
      entry.refreshTimer = undefined
      if (timerGen !== entry.refreshTimerGeneration) return
      if (!this.foreground || !this.hasActiveDemand(entry) || entry.disabled) return
      void this.refreshEntry(entry, true)
    }, delayMs)
  }

  private scheduleExpiry(entry: Entry): void {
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

  private async refreshEntry(entry: Entry, force: boolean, incrementalOnly = false): Promise<void> {
    if (!this.foreground || entry.account !== this.account || !this.hasActiveDemand(entry)) return
    if (entry.disabled || !this.isEligibleGroup(entry.source)) return
    const nowMillis = this.now()
    const lastContact = Math.max(entry.lastRefreshAtMillis, entry.lastAttemptAtMillis)
    const stale = lastContact === 0 || nowMillis - lastContact >= this.refreshIntervalMs
    const isFullRefresh = force || stale || !incrementalOnly
    const targets = isFullRefresh
      ? [...entry.activeEligibleRefs]
      : this.selectUncoveredRefs(entry, nowMillis)
    if (targets.length === 0) return
    if (entry.inFlight !== undefined) {
      if (force) entry.pendingFollowUp = 'force'
      else if (entry.pendingFollowUp === 'none') entry.pendingFollowUp = 'uncovered'
      return await entry.inFlight
    }
    if (!force && !stale && !incrementalOnly) {
      const hasUncovered = this.selectUncoveredRefs(entry, nowMillis).length > 0
      if (!hasUncovered) return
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
    // Note: incrementing refreshGeneration NEVER cancels expiryTimer / expiryGeneration or an incremental-preserved refreshTimer!
    const refreshGen = ++entry.refreshGeneration
    const controller = new AbortController()
    entry.controller = controller
    const sourceRef = entry.source.sourceRef

    const isStillCurrent = () =>
      !controller.signal.aborted
      && refreshGen === entry.refreshGeneration
      && entry.account === this.account
      && this.foreground
      && this.hasActiveDemand(entry)
      && this.isEligibleGroup(entry.source)
      && entry.source.sourceRef === sourceRef

    const work = Promise.resolve()
      .then(async () => {
        const batch = await this.fetchPresence(sourceRef, targets, controller.signal)
        if (!isStillCurrent()) return
        const observedAtMillis = this.now()
        const applied = applyScopedPresenceBatch(
          entry.entries,
          entry.absentEntries,
          targets,
          entry.activeEligibleSet,
          batch,
          observedAtMillis,
          observedAtMillis,
          this.ttlMs,
        )
        if (applied.disabled) {
          entry.disabled = true
          entry.entries.clear()
          entry.absentEntries.clear()
          entry.failedInLatestCycle.clear()
          entry.lastRefreshAtMillis = observedAtMillis
          entry.lastAttemptAtMillis = observedAtMillis
          this.publishIfChanged(entry)
          this.scheduleExpiry(entry)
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
        const failedSet = new Set(batch.failedMemberRefs)
        for (const ref of targets) {
          if (failedSet.has(ref)) entry.failedInLatestCycle.add(ref)
          else entry.failedInLatestCycle.delete(ref)
        }
        this.publishIfChanged(entry)
        this.scheduleExpiry(entry)
        this.scheduleRefresh(entry, !isFullRefresh)
      })
      .catch(error => {
        if (!isStillCurrent()) return
        if (isPresenceAuthOrAccessError(error)) {
          this.clearEntry(entry, false)
          return
        }
        // Transient network/server failure: keep unexpired (<60s) entries with ORIGINAL per-member timestamps,
        // and advance failedInLatestCycle so React member snapshot updates do not storm retries.
        const attemptAtMillis = this.now()
        if (isFullRefresh || entry.lastAttemptAtMillis === 0) {
          entry.lastAttemptAtMillis = attemptAtMillis
        }
        for (const ref of targets) entry.failedInLatestCycle.add(ref)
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
            || (followUp === 'uncovered' && this.selectUncoveredRefs(entry, nowAfter).length > 0)
          if (
            shouldFollowUp
            && refreshGen === entry.refreshGeneration
            && entry.account === this.account
            && this.foreground
            && this.hasActiveDemand(entry)
            && !entry.disabled
            && this.isEligibleGroup(entry.source)
          ) {
            void this.refreshEntry(entry, followUp === 'force', followUp === 'uncovered')
          }
        }
      })
    entry.inFlight = work
    await work
  }
}

export const arkmeGroupMemberPresence = new GroupMemberPresenceStore()

export function useGroupMemberPresence(
  account: string | undefined,
  source: Source | undefined,
  members: readonly ArkmeConversationMemberItem[],
  enabled: boolean,
): GroupMemberPresenceSnapshot {
  const sourceKey = source === undefined ? undefined : sourceKeyOf(source)
  const sourceRef = source?.sourceRef
  const sourceKind = source?.kind
  const sourceAccessKind = source?.accessKind
  const active = enabled
    && account !== undefined
    && sourceRef !== undefined
    && sourceKind === 'group_chat'
    && sourceAccessKind !== 'team_delegation'
  const subscribe = useCallback((listener: () => void) => {
    if (!active || account === undefined || sourceRef === undefined || sourceKind === undefined) {
      return () => undefined
    }
    return arkmeGroupMemberPresence.subscribe(
      account,
      {
        sourceRef,
        kind: sourceKind,
        ...(sourceKey === undefined ? {} : { sourceKey }),
        ...(sourceAccessKind === undefined ? {} : { accessKind: sourceAccessKind }),
      },
      listener,
    )
  }, [active, account, sourceRef, sourceKey, sourceKind, sourceAccessKind])
  const getSnapshot = useCallback(() => {
    if (!active || account === undefined || sourceRef === undefined || sourceKind === undefined) {
      return EMPTY_PRESENCE
    }
    return arkmeGroupMemberPresence.get(account, {
      sourceRef,
      kind: sourceKind,
      ...(sourceKey === undefined ? {} : { sourceKey }),
      ...(sourceAccessKind === undefined ? {} : { accessKind: sourceAccessKind }),
    })
  }, [active, account, sourceRef, sourceKey, sourceKind, sourceAccessKind])
  const snapshot = useSyncExternalStore(subscribe, getSnapshot, () => EMPTY_PRESENCE)

  useEffect(() => {
    if (!enabled || account === undefined || sourceRef === undefined || sourceKind === undefined) return
    arkmeGroupMemberPresence.syncMembers(
      account,
      {
        sourceRef,
        kind: sourceKind,
        ...(sourceKey === undefined ? {} : { sourceKey }),
        ...(sourceAccessKind === undefined ? {} : { accessKind: sourceAccessKind }),
      },
      members,
    )
  }, [account, enabled, members, sourceAccessKind, sourceKey, sourceKind, sourceRef])

  return snapshot
}

export function useGroupPresenceDemand(
  account: string | undefined,
  source: Source | undefined,
  consumerId: string,
  memberRefs: readonly string[],
  enabled: boolean,
  options: { priority?: GroupPresencePriority; debounceMs?: number } = {},
): void {
  const sourceKey = source === undefined ? undefined : sourceKeyOf(source)
  const sourceRef = source?.sourceRef
  const sourceKind = source?.kind
  const sourceAccessKind = source?.accessKind
  const active = enabled
    && account !== undefined
    && sourceRef !== undefined
    && sourceKind === 'group_chat'
    && sourceAccessKind !== 'team_delegation'
  const priority = options.priority ?? 2
  const debounceMs = options.debounceMs ?? (priority === 2 ? ARKME_PRESENCE_TIMELINE_DEBOUNCE_MS : 0)
  const signature = useMemo(() => (active ? memberRefs.join('|') : ''), [active, memberRefs])
  const latestRefs = useRef(memberRefs)
  latestRefs.current = memberRefs

  useEffect(() => {
    if (!active || account === undefined || sourceRef === undefined || sourceKind === undefined) return
    arkmeGroupMemberPresence.syncConsumer(
      account,
      {
        sourceRef,
        kind: sourceKind,
        ...(sourceKey === undefined ? {} : { sourceKey }),
        ...(sourceAccessKind === undefined ? {} : { accessKind: sourceAccessKind }),
      },
      consumerId,
      latestRefs.current,
      { priority, debounceMs },
    )
  }, [account, active, consumerId, debounceMs, priority, signature, sourceAccessKind, sourceKey, sourceKind, sourceRef])

  useEffect(() => {
    if (!active || account === undefined || sourceRef === undefined || sourceKind === undefined) return
    const targetSource: Source = {
      sourceRef,
      kind: sourceKind,
      ...(sourceKey === undefined ? {} : { sourceKey }),
      ...(sourceAccessKind === undefined ? {} : { accessKind: sourceAccessKind }),
    }
    return () => {
      arkmeGroupMemberPresence.unregisterConsumer(account, targetSource, consumerId)
    }
  }, [account, active, consumerId, sourceAccessKind, sourceKey, sourceKind, sourceRef])
}

export function useGroupMemberPresenceDot(
  account: string | undefined,
  source: Source | undefined,
  memberRef: string | undefined,
  enabled: boolean,
): ArkmeCounterpartPresence | undefined {
  const sourceKey = source === undefined ? undefined : sourceKeyOf(source)
  const sourceRef = source?.sourceRef
  const sourceKind = source?.kind
  const sourceAccessKind = source?.accessKind
  const active = enabled
    && account !== undefined
    && sourceRef !== undefined
    && sourceKind === 'group_chat'
    && sourceAccessKind !== 'team_delegation'
    && Boolean(memberRef)
  const subscribe = useCallback((listener: () => void) => {
    if (!active || account === undefined || sourceRef === undefined || sourceKind === undefined || !memberRef) {
      return () => undefined
    }
    return arkmeGroupMemberPresence.subscribeMember(
      account,
      {
        sourceRef,
        kind: sourceKind,
        ...(sourceKey === undefined ? {} : { sourceKey }),
        ...(sourceAccessKind === undefined ? {} : { accessKind: sourceAccessKind }),
      },
      memberRef,
      listener,
    )
  }, [account, active, memberRef, sourceAccessKind, sourceKey, sourceKind, sourceRef])
  const getSnapshot = useCallback(() => {
    if (!active || account === undefined || sourceRef === undefined || sourceKind === undefined || !memberRef) {
      return undefined
    }
    return arkmeGroupMemberPresence.getMember(
      account,
      {
        sourceRef,
        kind: sourceKind,
        ...(sourceKey === undefined ? {} : { sourceKey }),
        ...(sourceAccessKind === undefined ? {} : { accessKind: sourceAccessKind }),
      },
      memberRef,
    )
  }, [account, active, memberRef, sourceAccessKind, sourceKey, sourceKind, sourceRef])
  return useSyncExternalStore(subscribe, getSnapshot, () => undefined)
}
