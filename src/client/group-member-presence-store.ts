// PARITY_SPEC: docs/feature-parity/online-presence.md
import { useCallback, useEffect, useSyncExternalStore } from 'react'
import { invalidatesMemberSnapshot } from '../member-directory.js'
import {
  ARKME_GROUP_MEMBER_PRESENCE_MAX_TARGETS,
  ARKME_PRESENCE_REFRESH_INTERVAL_MS,
  ARKME_PRESENCE_TTL_MS,
  applyGroupMemberPresenceBatch,
  isArkmePresenceDotVisible,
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

const EMPTY_PRESENCE: GroupMemberPresenceSnapshot = new Map()
const MIN_EXPIRY_TIMER_MS = 200
const EXPIRY_TIMER_LEEWAY_MS = 250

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

interface Entry {
  account: string
  source: Source
  entries: Map<string, ArkmePresenceEntry>
  snapshot: GroupMemberPresenceSnapshot
  activeEligibleRefs: string[]
  activeEligibleSet: Set<string>
  attemptedInLatestCycle: Set<string>
  listeners: Set<() => void>
  /** Guards async network fetches; never shared with expiryTimer. */
  refreshGeneration: number
  /** Independent generation for the 60s expiry timer so 45s refresh aborts never cancel TTL cleanup. */
  expiryGeneration: number
  lastRefreshAtMillis: number
  lastAttemptAtMillis: number
  disabled: boolean
  pendingFollowUp: 'none' | 'uncovered' | 'force'
  inFlight: Promise<void> | undefined
  controller: AbortController | undefined
  refreshTimer: ReturnType<typeof setTimeout> | undefined
  expiryTimer: ReturnType<typeof setTimeout> | undefined
}

function sourceKeyOf(source: Source): string { return source.sourceKey ?? source.sourceRef }
function entryKey(account: string | undefined, source: Source): string { return JSON.stringify([account, sourceKeyOf(source)]) }

function isPresenceAuthOrAccessError(error: unknown): boolean {
  if (invalidatesMemberSnapshot(error)) return true
  if (typeof error === 'object' && error !== null) {
    const err = error as { status?: unknown; upstreamStatus?: unknown; code?: unknown; body?: { code?: unknown; status?: unknown } }
    const status = err.status ?? err.upstreamStatus ?? err.body?.status
    if (status === 401 || status === 403) return true
    const code = err.body?.code ?? err.code
    if (
      code === 'auth-required'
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

/**
 * Pure ephemeral in-memory presence store for GroupMembersDrawer.
 * Strictly isolated from ConversationMembersStore and SQLite member caches:
 * - 45s single-flight refresh while open & foreground
 * - 60s per-member TTL with independent expiryGeneration timer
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
      if (entry.listeners.size > 0 && entry.activeEligibleRefs.length > 0 && this.isEligibleGroup(entry.source)) {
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
        if (this.entries.get(identity) === entry && entry.listeners.size > 0) {
          void this.refreshEntry(entry, false)
        }
      })
    }
    return () => {
      entry.listeners.delete(listener)
      if (entry.listeners.size === 0) {
        this.clearEntry(entry, false)
        if (this.entries.get(identity) === entry) this.entries.delete(identity)
      }
    }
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
    const nextSet = new Set(nextRefs)
    entry.activeEligibleRefs = nextRefs
    entry.activeEligibleSet = nextSet

    // Immediately drop removed/inactive/self members from ephemeral cache.
    let pruned = false
    for (const ref of [...entry.entries.keys()]) {
      if (!nextSet.has(ref)) {
        entry.entries.delete(ref)
        pruned = true
      }
    }
    if (pruned) {
      this.publishIfChanged(entry)
      this.scheduleExpiry(entry)
    }

    if (entry.listeners.size === 0 || !this.foreground || entry.disabled || nextRefs.length === 0) return
    const hasUncovered = nextRefs.some(ref => !entry.attemptedInLatestCycle.has(ref))
    const lastContact = Math.max(entry.lastRefreshAtMillis, entry.lastAttemptAtMillis)
    const stale = lastContact === 0 || this.now() - lastContact >= this.refreshIntervalMs
    if (hasUncovered || stale) {
      if (entry.inFlight !== undefined && hasUncovered && entry.pendingFollowUp === 'none') {
        entry.pendingFollowUp = 'uncovered'
      }
      void this.refreshEntry(entry, hasUncovered)
    }
  }

  refreshActive(): void {
    if (!this.foreground) return
    for (const entry of this.entries.values()) {
      if (entry.account !== this.account || entry.listeners.size === 0 || entry.activeEligibleRefs.length === 0) continue
      if (!this.isEligibleGroup(entry.source)) continue
      entry.disabled = false
      void this.refreshEntry(entry, true)
    }
  }

  removeMember(account: string | undefined, source: Pick<ArkmeSourceItem, 'sourceRef' | 'sourceKey'>, memberRef: string): void {
    if (account === undefined || account !== this.account) return
    const entry = this.entries.get(entryKey(account, { ...source, kind: 'group_chat' }))
    if (entry === undefined) return
    entry.activeEligibleSet.delete(memberRef)
    entry.activeEligibleRefs = entry.activeEligibleRefs.filter(ref => ref !== memberRef)
    entry.attemptedInLatestCycle.delete(memberRef)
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
      if (entry.listeners.size === 0) this.entries.delete(identity)
    }
  }

  private isEligibleGroup(source: Source): boolean {
    return source.kind === 'group_chat' && source.accessKind !== 'team_delegation'
  }

  private ensureEntry(identity: string, account: string, source: Source): Entry {
    let entry = this.entries.get(identity)
    if (entry === undefined) {
      entry = {
        account,
        source,
        entries: new Map(),
        snapshot: EMPTY_PRESENCE,
        activeEligibleRefs: [],
        activeEligibleSet: new Set(),
        attemptedInLatestCycle: new Set(),
        listeners: new Set(),
        refreshGeneration: 0,
        expiryGeneration: 0,
        lastRefreshAtMillis: 0,
        lastAttemptAtMillis: 0,
        disabled: false,
        pendingFollowUp: 'none',
        inFlight: undefined,
        controller: undefined,
        refreshTimer: undefined,
        expiryTimer: undefined,
      }
      this.entries.set(identity, entry)
    }
    return entry
  }

  private clearEntry(entry: Entry, resetDisabled: boolean): void {
    entry.refreshGeneration += 1
    entry.expiryGeneration += 1
    entry.controller?.abort()
    entry.controller = undefined
    entry.inFlight = undefined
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
    entry.attemptedInLatestCycle.clear()
    if (resetDisabled) entry.disabled = false
    if (entry.entries.size > 0 || entry.snapshot !== EMPTY_PRESENCE) {
      entry.entries.clear()
      this.publishIfChanged(entry)
    }
  }

  private publishIfChanged(entry: Entry): void {
    const nextSnapshot = buildVisibleSnapshot(entry.entries)
    if (sameSnapshot(entry.snapshot, nextSnapshot)) return
    entry.snapshot = nextSnapshot
    for (const listener of entry.listeners) listener()
  }

  private scheduleRefresh(entry: Entry): void {
    if (entry.refreshTimer !== undefined) {
      clearTimeout(entry.refreshTimer)
      entry.refreshTimer = undefined
    }
    if (!this.foreground || entry.listeners.size === 0 || entry.disabled || !this.isEligibleGroup(entry.source)) return
    const scheduledGen = entry.refreshGeneration
    entry.refreshTimer = setTimeout(() => {
      entry.refreshTimer = undefined
      if (scheduledGen !== entry.refreshGeneration) return
      if (!this.foreground || entry.listeners.size === 0 || entry.disabled) return
      void this.refreshEntry(entry, false)
    }, this.refreshIntervalMs)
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
    if (earliestUpdatedAtMillis === undefined) return
    const delayMs = Math.max(
      MIN_EXPIRY_TIMER_MS,
      earliestUpdatedAtMillis + this.ttlMs - this.now() + EXPIRY_TIMER_LEEWAY_MS,
    )
    entry.expiryTimer = setTimeout(() => {
      entry.expiryTimer = undefined
      if (capturedExpiryGen !== entry.expiryGeneration) return
      const pruned = pruneExpiredPresenceEntries(entry.entries, this.now(), this.ttlMs)
      if (pruned.changed) {
        entry.entries = pruned.next
        this.publishIfChanged(entry)
      }
      if (entry.entries.size > 0) this.scheduleExpiry(entry)
    }, delayMs)
  }

  private async refreshEntry(entry: Entry, force: boolean): Promise<void> {
    if (!this.foreground || entry.account !== this.account || entry.listeners.size === 0) return
    if (entry.disabled || !this.isEligibleGroup(entry.source)) return
    const targets = [...entry.activeEligibleRefs]
    if (targets.length === 0) return
    if (entry.inFlight !== undefined) {
      if (force) entry.pendingFollowUp = 'force'
      return await entry.inFlight
    }
    const lastContact = Math.max(entry.lastRefreshAtMillis, entry.lastAttemptAtMillis)
    if (!force && lastContact > 0 && this.now() - lastContact < this.refreshIntervalMs) {
      const hasUncovered = targets.some(ref => !entry.attemptedInLatestCycle.has(ref))
      if (!hasUncovered) return
    }
    if (entry.refreshTimer !== undefined) {
      clearTimeout(entry.refreshTimer)
      entry.refreshTimer = undefined
    }
    // Note: incrementing refreshGeneration NEVER cancels expiryTimer / expiryGeneration!
    const refreshGen = ++entry.refreshGeneration
    const controller = new AbortController()
    entry.controller = controller
    const sourceRef = entry.source.sourceRef

    const isStillCurrent = () =>
      !controller.signal.aborted
      && refreshGen === entry.refreshGeneration
      && entry.account === this.account
      && this.foreground
      && entry.listeners.size > 0
      && this.isEligibleGroup(entry.source)
      && entry.source.sourceRef === sourceRef

    const work = Promise.resolve()
      .then(async () => {
        const batch = await this.fetchPresence(sourceRef, targets, controller.signal)
        if (!isStillCurrent()) return
        const observedAtMillis = this.now()
        const applied = applyGroupMemberPresenceBatch(
          entry.entries,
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
          entry.attemptedInLatestCycle.clear()
          entry.lastRefreshAtMillis = observedAtMillis
          entry.lastAttemptAtMillis = observedAtMillis
          this.publishIfChanged(entry)
          this.scheduleExpiry(entry)
          return
        }
        entry.entries = applied.next
        entry.lastRefreshAtMillis = observedAtMillis
        entry.lastAttemptAtMillis = observedAtMillis
        for (const ref of targets) entry.attemptedInLatestCycle.add(ref)
        this.publishIfChanged(entry)
        this.scheduleExpiry(entry)
        this.scheduleRefresh(entry)
      })
      .catch(error => {
        if (!isStillCurrent()) return
        if (isPresenceAuthOrAccessError(error)) {
          this.clearEntry(entry, false)
          return
        }
        // Transient network/server failure: keep unexpired (<60s) entries with ORIGINAL per-member timestamps,
        // and advance lastAttemptAtMillis + attemptedInLatestCycle so React member snapshot updates do not storm retries.
        const attemptAtMillis = this.now()
        entry.lastAttemptAtMillis = attemptAtMillis
        for (const ref of targets) entry.attemptedInLatestCycle.add(ref)
        const pruned = pruneExpiredPresenceEntries(entry.entries, attemptAtMillis, this.ttlMs)
        if (pruned.changed) {
          entry.entries = pruned.next
          this.publishIfChanged(entry)
        }
        this.scheduleExpiry(entry)
        this.scheduleRefresh(entry)
      })
      .finally(() => {
        if (entry.controller === controller) {
          entry.controller = undefined
          entry.inFlight = undefined
          const followUp = entry.pendingFollowUp
          entry.pendingFollowUp = 'none'
          const shouldFollowUp = followUp === 'force'
            || (followUp === 'uncovered' && entry.activeEligibleRefs.some(ref => !entry.attemptedInLatestCycle.has(ref)))
          if (
            shouldFollowUp
            && refreshGen === entry.refreshGeneration
            && entry.account === this.account
            && this.foreground
            && entry.listeners.size > 0
            && !entry.disabled
            && this.isEligibleGroup(entry.source)
          ) {
            void this.refreshEntry(entry, true)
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
