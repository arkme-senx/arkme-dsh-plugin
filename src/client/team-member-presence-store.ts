// PARITY_SPEC: docs/feature-parity/online-presence.md
import { useCallback, useEffect, useMemo, useRef, useSyncExternalStore } from 'react'
import {
  ARKME_GROUP_MEMBER_PRESENCE_MAX_TARGETS,
  ARKME_PRESENCE_REFRESH_INTERVAL_MS,
  ARKME_PRESENCE_TIMELINE_DEBOUNCE_MS,
  ARKME_PRESENCE_TTL_MS,
  applyScopedPresenceBatch,
  isArkmePresenceDisplayModeActive,
  isArkmePresenceDotVisible,
  isArkmePresenceEntryFresh,
  pruneExpiredAbsentEntries,
  pruneExpiredPresenceEntries,
  sameArkmeCounterpartPresence,
  type ArkmePresenceEntry,
} from '../presence.js'
import type {
  ArkmeCounterpartPresence,
  ArkmeGroupMemberPresenceBatch,
} from '../types.js'
import { invalidatesMemberSnapshot } from '../member-directory.js'
import { callArkme } from './api.js'

export type TeamPresencePriority = 1 | 2 | 3

export interface TeamPresenceTarget {
  /** Stable viewer-scoped identity key shared across Team Detail, Team Channel messages, and Team Receipts. */
  personKey: string
  /** Opaque ref bound either to teamRef ('member' ref) or conversationRef ('person' ref). */
  targetRef: string
  /** Opaque teamRef identifying the team scope. */
  teamRef: string
  /** Present when targetRef is a conversation-scoped 'person' ref (Team Channel side='team'). */
  conversationRef?: string | undefined
}

export type TeamMemberPresenceSnapshot = ReadonlyMap<string, ArkmeCounterpartPresence>

const EMPTY_PRESENCE: TeamMemberPresenceSnapshot = new Map()
const MIN_EXPIRY_TIMER_MS = 200
const EXPIRY_TIMER_LEEWAY_MS = 250

export interface TeamMemberPresenceStoreOptions {
  fetchPresence?: (
    request: {
      teamRef: string
      conversationRef?: string
      targetRefs: readonly string[]
    },
    signal: AbortSignal,
  ) => Promise<ArkmeGroupMemberPresenceBatch>
  now?: () => number
  refreshIntervalMs?: number
  ttlMs?: number
}

interface ConsumerDemand {
  priority: TeamPresencePriority
  targets: TeamPresenceTarget[]
}

interface Entry {
  account: string
  teamKey: string
  entries: Map<string, ArkmePresenceEntry>
  absentEntries: Map<string, number>
  snapshot: TeamMemberPresenceSnapshot
  consumers: Map<string, ConsumerDemand>
  mergedTargets: TeamPresenceTarget[]
  activeEligibleSet: Set<string>
  failedInLatestCycle: Set<string>
  listeners: Set<() => void>
  memberListeners: Map<string, Set<() => void>>
  refreshGeneration: number
  refreshTimerGeneration: number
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

function entryKey(account: string | undefined, teamKey: string): string {
  return JSON.stringify([account, teamKey])
}

function isTeamPresenceAuthoritativeClearError(error: unknown): boolean {
  if (invalidatesMemberSnapshot(error)) return true
  if (typeof error === 'object' && error !== null) {
    const err = error as {
      status?: unknown
      httpStatus?: unknown
      upstreamStatus?: unknown
      code?: unknown
      body?: { code?: unknown; status?: unknown }
    }
    const status = err.status ?? err.httpStatus ?? err.upstreamStatus ?? err.body?.status
    if (status === 401 || status === 403) return true
    const code = err.body?.code ?? err.code
    if (
      code === 'auth-http-401'
      || code === 'auth-http-403'
      || code === 'auth-required'
      || code === 'team-account-changed'
      || code === 'arkme-code-401'
      || code === 'arkme-code-403'
      || code === 'arkme-code-1001'
    ) {
      return true
    }
  }
  return false
}

function buildVisibleSnapshot(entries: ReadonlyMap<string, ArkmePresenceEntry>): TeamMemberPresenceSnapshot {
  if (entries.size === 0) return EMPTY_PRESENCE
  const visible = new Map<string, ArkmeCounterpartPresence>()
  for (const [key, entry] of entries) {
    if (isArkmePresenceDotVisible(entry.presence)) visible.set(key, entry.presence)
  }
  return visible.size === 0 ? EMPTY_PRESENCE : visible
}

function sameSnapshot(left: TeamMemberPresenceSnapshot, right: TeamMemberPresenceSnapshot): boolean {
  if (left === right) return true
  if (left.size !== right.size) return false
  for (const [key, presence] of left) {
    if (!sameArkmeCounterpartPresence(presence, right.get(key))) return false
  }
  return true
}

function mergeConsumerTargets(consumers: ReadonlyMap<string, ConsumerDemand>): {
  ordered: TeamPresenceTarget[]
  set: Set<string>
} {
  const sorted = [...consumers.values()].sort((a, b) => a.priority - b.priority)
  const ordered: TeamPresenceTarget[] = []
  const set = new Set<string>()
  for (const consumer of sorted) {
    for (const target of consumer.targets) {
      if (!target.personKey || !target.targetRef || !target.teamRef) continue
      if (set.has(target.personKey)) continue
      set.add(target.personKey)
      ordered.push(target)
      if (ordered.length >= ARKME_GROUP_MEMBER_PRESENCE_MAX_TARGETS) {
        return { ordered, set }
      }
    }
  }
  return { ordered, set }
}

/**
 * Shared session-scoped ephemeral presence coordinator for Team surfaces:
 * - Team Channel messages (side === 'team', internal human senders only)
 * - Team Channel read/unread receipts (internal members[] only; never external visitor)
 * - Team Detail member list
 * Strictly in-memory (60s per-user TTL + 60s negative cache, 45s single-flight foreground refresh,
 * independent expiryGeneration timer, authoritative scope_revoked / 1001 clear, 1002 cache preservation).
 */
export class TeamMemberPresenceStore {
  private account: string | undefined
  private foreground = true
  private readonly entries = new Map<string, Entry>()
  private readonly fetchPresence: NonNullable<TeamMemberPresenceStoreOptions['fetchPresence']>
  private readonly now: () => number
  private readonly refreshIntervalMs: number
  private readonly ttlMs: number

  constructor(options: TeamMemberPresenceStoreOptions = {}) {
    this.fetchPresence = options.fetchPresence ?? (async (request, signal) =>
      await callArkme<ArkmeGroupMemberPresenceBatch>('team.app.presence', {
        teamRef: request.teamRef,
        ...(request.conversationRef === undefined ? {} : { conversationRef: request.conversationRef }),
        targetRefs: [...request.targetRefs],
      }, signal))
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
      if (!entry.revoked && this.hasActiveDemand(entry)) {
        void this.refreshEntry(entry, true)
      }
    }
  }

  get(account: string | undefined, teamKey: string | undefined): TeamMemberPresenceSnapshot {
    if (account === undefined || account !== this.account || !teamKey) return EMPTY_PRESENCE
    return this.entries.get(entryKey(account, teamKey))?.snapshot ?? EMPTY_PRESENCE
  }

  getMember(
    account: string | undefined,
    teamKey: string | undefined,
    personKey: string | undefined,
  ): ArkmeCounterpartPresence | undefined {
    if (account === undefined || account !== this.account || !teamKey || !personKey) return undefined
    return this.entries.get(entryKey(account, teamKey))?.snapshot.get(personKey)
  }

  subscribe(account: string, teamKey: string, listener: () => void): () => void {
    const identity = entryKey(account, teamKey)
    const entry = this.ensureEntry(identity, account, teamKey)
    entry.listeners.add(listener)
    return () => {
      entry.listeners.delete(listener)
      this.cleanupIfIdle(identity, entry)
    }
  }

  subscribeMember(
    account: string,
    teamKey: string,
    personKey: string,
    listener: () => void,
  ): () => void {
    const identity = entryKey(account, teamKey)
    const entry = this.ensureEntry(identity, account, teamKey)
    let set = entry.memberListeners.get(personKey)
    if (set === undefined) {
      set = new Set()
      entry.memberListeners.set(personKey, set)
    }
    set.add(listener)
    return () => {
      const current = entry.memberListeners.get(personKey)
      if (current !== undefined) {
        current.delete(listener)
        if (current.size === 0) entry.memberListeners.delete(personKey)
      }
      this.cleanupIfIdle(identity, entry)
    }
  }

  syncConsumer(
    account: string | undefined,
    teamKey: string | undefined,
    consumerId: string,
    targets: readonly TeamPresenceTarget[],
    options: { priority?: TeamPresencePriority; debounceMs?: number; resetRevoked?: boolean } = {},
  ): void {
    if (account === undefined || account !== this.account || !teamKey) return
    const identity = entryKey(account, teamKey)
    const entry = this.ensureEntry(identity, account, teamKey)
    if (options.resetRevoked === true) {
      entry.revoked = false
      entry.disabled = false
    }
    entry.consumers.set(consumerId, {
      priority: options.priority ?? 2,
      targets: [...targets],
    })
    this.recomputeMergedTargets(entry)
    if (!this.foreground || entry.disabled || entry.revoked || entry.mergedTargets.length === 0) return

    const nowMillis = this.now()
    const hasUncovered = this.selectUncoveredTargets(entry, nowMillis).length > 0
    const lastContact = Math.max(entry.lastRefreshAtMillis, entry.lastAttemptAtMillis)
    const stale = lastContact === 0 || nowMillis - lastContact >= this.refreshIntervalMs
    if (!hasUncovered && !stale) return

    const debounceMs = options.debounceMs ?? 0
    if (debounceMs > 0 && lastContact > 0) {
      if (entry.debounceTimer !== undefined) clearTimeout(entry.debounceTimer)
      const gen = entry.refreshGeneration
      entry.debounceTimer = setTimeout(() => {
        entry.debounceTimer = undefined
        if (gen !== entry.refreshGeneration || !this.foreground || entry.disabled || entry.revoked) return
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
    void this.refreshEntry(entry, false, hasUncovered)
  }

  unregisterConsumer(account: string | undefined, teamKey: string | undefined, consumerId: string): void {
    if (account === undefined || !teamKey) return
    const identity = entryKey(account, teamKey)
    const entry = this.entries.get(identity)
    if (entry === undefined) return
    if (!entry.consumers.delete(consumerId)) return
    this.recomputeMergedTargets(entry)
    if (this.hasActiveDemand(entry) && this.foreground && !entry.disabled && !entry.revoked) {
      if (this.selectUncoveredTargets(entry, this.now()).length > 0) {
        void this.refreshEntry(entry, false, true)
      }
    }
    this.cleanupIfIdle(identity, entry)
  }

  refreshActive(): void {
    if (!this.foreground) return
    for (const entry of this.entries.values()) {
      if (entry.account !== this.account || entry.revoked || !this.hasActiveDemand(entry)) continue
      entry.disabled = false
      void this.refreshEntry(entry, true)
    }
  }

  removeMember(account: string | undefined, teamKey: string | undefined, personKey: string): void {
    if (account === undefined || account !== this.account || !teamKey || !personKey) return
    const entry = this.entries.get(entryKey(account, teamKey))
    if (entry === undefined) return
    entry.activeEligibleSet.delete(personKey)
    entry.mergedTargets = entry.mergedTargets.filter(item => item.personKey !== personKey)
    entry.failedInLatestCycle.delete(personKey)
    entry.absentEntries.delete(personKey)
    for (const consumer of entry.consumers.values()) {
      consumer.targets = consumer.targets.filter(item => item.personKey !== personKey)
    }
    if (entry.entries.delete(personKey)) {
      this.publishIfChanged(entry)
      this.scheduleExpiry(entry)
    }
  }

  clear(account: string | undefined, teamKey: string | undefined): void {
    if (account === undefined || !teamKey) return
    const entry = this.entries.get(entryKey(account, teamKey))
    if (entry === undefined) return
    this.clearEntry(entry, true)
  }

  reset(): void {
    for (const [identity, entry] of [...this.entries]) {
      this.clearEntry(entry, true)
      if (!this.hasSubscribersOrConsumers(entry)) this.entries.delete(identity)
    }
  }

  private hasSubscribersOrConsumers(entry: Entry): boolean {
    return entry.listeners.size > 0 || entry.memberListeners.size > 0 || entry.consumers.size > 0
  }

  private hasActiveDemand(entry: Entry): boolean {
    return entry.consumers.size > 0 && entry.mergedTargets.length > 0
  }

  private cleanupIfIdle(identity: string, entry: Entry): void {
    if (entry.consumers.size === 0) {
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
      this.clearEntry(entry, true)
      if (this.entries.get(identity) === entry) this.entries.delete(identity)
    }
  }

  private recomputeMergedTargets(entry: Entry): void {
    const merged = mergeConsumerTargets(entry.consumers)
    entry.mergedTargets = merged.ordered
    entry.activeEligibleSet = merged.set
  }

  private selectUncoveredTargets(entry: Entry, nowMillis: number): TeamPresenceTarget[] {
    return entry.mergedTargets.filter(target => {
      const existing = entry.entries.get(target.personKey)
      if (existing !== undefined && isArkmePresenceEntryFresh(existing.updatedAtMillis, nowMillis, this.ttlMs)) return false
      const absentAt = entry.absentEntries.get(target.personKey)
      if (absentAt !== undefined && isArkmePresenceEntryFresh(absentAt, nowMillis, this.ttlMs)) return false
      if (entry.failedInLatestCycle.has(target.personKey)) return false
      return true
    })
  }

  private ensureEntry(identity: string, account: string, teamKey: string): Entry {
    let entry = this.entries.get(identity)
    if (entry === undefined) {
      entry = {
        account,
        teamKey,
        entries: new Map(),
        absentEntries: new Map(),
        snapshot: EMPTY_PRESENCE,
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

  private clearEntry(entry: Entry, resetDisabledAndRevoked: boolean): void {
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

  private scheduleRefresh(entry: Entry, preserveExisting = false): void {
    if (preserveExisting && entry.refreshTimer !== undefined) return
    if (entry.refreshTimer !== undefined) {
      clearTimeout(entry.refreshTimer)
      entry.refreshTimer = undefined
    }
    if (!this.foreground || entry.disabled || entry.revoked || !this.hasActiveDemand(entry)) return
    const timerGen = ++entry.refreshTimerGeneration
    const anchor = Math.max(entry.lastRefreshAtMillis, entry.lastAttemptAtMillis) || this.now()
    const delayMs = Math.max(100, anchor + this.refreshIntervalMs - this.now())
    entry.refreshTimer = setTimeout(() => {
      entry.refreshTimer = undefined
      if (timerGen !== entry.refreshTimerGeneration) return
      if (!this.foreground || entry.disabled || entry.revoked || !this.hasActiveDemand(entry)) return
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
    if (entry.disabled || entry.revoked) return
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
    const refreshGen = ++entry.refreshGeneration
    const controller = new AbortController()
    entry.controller = controller

    const isStillCurrent = () =>
      !controller.signal.aborted
      && refreshGen === entry.refreshGeneration
      && entry.account === this.account
      && this.foreground
      && !entry.revoked
      && this.hasActiveDemand(entry)

    // Group targets by (teamRef, conversationRef ?? '') because 'person' refs require their conversationRef.
    const groups = new Map<string, { teamRef: string; conversationRef?: string; targets: TeamPresenceTarget[] }>()
    for (const target of targets) {
      const gk = `${target.teamRef}\0${target.conversationRef ?? ''}`
      let group = groups.get(gk)
      if (group === undefined) {
        group = {
          teamRef: target.teamRef,
          ...(target.conversationRef === undefined ? {} : { conversationRef: target.conversationRef }),
          targets: [],
        }
        groups.set(gk, group)
      }
      group.targets.push(target)
    }

    const work = Promise.resolve()
      .then(async () => {
        const mergedItems: Record<string, ArkmeCounterpartPresence> = {}
        const mergedFailedKeys: string[] = []
        let resolvedDisplayMode = 'full'
        let succeededGroups = 0
        let firstError: unknown

        for (const group of groups.values()) {
          if (!isStillCurrent()) return
          const refToPersonKey = new Map<string, string>()
          const targetRefs: string[] = []
          for (const t of group.targets) {
            refToPersonKey.set(t.targetRef, t.personKey)
            targetRefs.push(t.targetRef)
          }
          try {
            const batch = await this.fetchPresence(
              {
                teamRef: group.teamRef,
                ...(group.conversationRef === undefined ? {} : { conversationRef: group.conversationRef }),
                targetRefs,
              },
              controller.signal,
            )
            if (!isStillCurrent()) return
            succeededGroups += 1
            resolvedDisplayMode = batch.displayMode
            if (batch.scopeRevoked === true) {
              // Authoritative team revocation: discard ALL previously merged batches and wipe team cache immediately.
              entry.revoked = true
              this.clearEntry(entry, false)
              return
            }
            if (!isArkmePresenceDisplayModeActive(batch.displayMode)) {
              entry.disabled = true
              entry.entries.clear()
              entry.absentEntries.clear()
              entry.failedInLatestCycle.clear()
              const ts = this.now()
              entry.lastRefreshAtMillis = ts
              entry.lastAttemptAtMillis = ts
              this.publishIfChanged(entry)
              this.scheduleExpiry(entry)
              return
            }
            for (const [ref, presence] of Object.entries(batch.items)) {
              const pk = refToPersonKey.get(ref)
              if (pk !== undefined) mergedItems[pk] = presence
            }
            for (const failedRef of batch.failedMemberRefs) {
              const pk = refToPersonKey.get(failedRef)
              if (pk !== undefined) mergedFailedKeys.push(pk)
            }
          } catch (error) {
            if (!isStillCurrent()) return
            if (isTeamPresenceAuthoritativeClearError(error)) throw error
            if (firstError === undefined) firstError = error
            for (const t of group.targets) mergedFailedKeys.push(t.personKey)
          }
        }

        if (!isStillCurrent()) return
        if (succeededGroups === 0 && firstError !== undefined) throw firstError

        const observedAtMillis = this.now()
        const requestedKeys = targets.map(t => t.personKey)
        const applied = applyScopedPresenceBatch(
          entry.entries,
          entry.absentEntries,
          requestedKeys,
          entry.activeEligibleSet,
          { displayMode: resolvedDisplayMode, items: mergedItems, failedMemberRefs: mergedFailedKeys },
          observedAtMillis,
          observedAtMillis,
          this.ttlMs,
        )
        if (applied.scopeRevoked) {
          entry.revoked = true
          this.clearEntry(entry, false)
          return
        }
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
        const failedSet = new Set(mergedFailedKeys)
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
        if (isTeamPresenceAuthoritativeClearError(error)) {
          entry.disabled = true
          this.clearEntry(entry, false)
          return
        }
        // Transient error (e.g. 1002 ServerBusy / 503 / network): retain unexpired (<60s) entries with ORIGINAL timestamps.
        const attemptAtMillis = this.now()
        if (isFullRefresh || entry.lastAttemptAtMillis === 0) {
          entry.lastAttemptAtMillis = attemptAtMillis
        }
        for (const t of targets) entry.failedInLatestCycle.add(t.personKey)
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
            && this.hasActiveDemand(entry)
          ) {
            void this.refreshEntry(entry, followUp === 'force', followUp === 'uncovered')
          }
        }
      })

    entry.inFlight = work
    await work
  }
}

export const arkmeTeamMemberPresence = new TeamMemberPresenceStore()

export function useTeamPresenceDemand(
  account: string | undefined,
  teamKey: string | undefined,
  consumerId: string,
  targets: readonly TeamPresenceTarget[],
  enabled: boolean,
  options: { priority?: TeamPresencePriority; debounceMs?: number } = {},
): void {
  const priority = options.priority ?? 2
  const debounceMs = options.debounceMs ?? (priority === 2 ? ARKME_PRESENCE_TIMELINE_DEBOUNCE_MS : 0)
  const signature = useMemo(
    () => (enabled ? targets.map(t => `${t.personKey}:${t.targetRef}:${t.conversationRef ?? ''}`).join('|') : ''),
    [enabled, targets],
  )
  const latestTargets = useRef(targets)
  latestTargets.current = targets

  useEffect(() => {
    if (!enabled || account === undefined || !teamKey) return
    arkmeTeamMemberPresence.syncConsumer(account, teamKey, consumerId, latestTargets.current, { priority, debounceMs })
  }, [account, consumerId, debounceMs, enabled, priority, signature, teamKey])

  useEffect(() => {
    if (!enabled || account === undefined || !teamKey) return
    return () => {
      arkmeTeamMemberPresence.unregisterConsumer(account, teamKey, consumerId)
    }
  }, [account, consumerId, enabled, teamKey])
}

export function useTeamMemberPresenceDot(
  account: string | undefined,
  teamKey: string | undefined,
  personKey: string | undefined,
  enabled: boolean,
): ArkmeCounterpartPresence | undefined {
  const active = enabled && account !== undefined && Boolean(teamKey) && Boolean(personKey)
  const subscribe = useCallback((listener: () => void) => {
    if (!active || account === undefined || !teamKey || !personKey) return () => undefined
    return arkmeTeamMemberPresence.subscribeMember(account, teamKey, personKey, listener)
  }, [account, active, personKey, teamKey])
  const getSnapshot = useCallback(() => {
    if (!active || account === undefined || !teamKey || !personKey) return undefined
    return arkmeTeamMemberPresence.getMember(account, teamKey, personKey)
  }, [account, active, personKey, teamKey])
  return useSyncExternalStore(subscribe, getSnapshot, () => undefined)
}
