// PARITY_SPEC: docs/feature-parity/online-presence.md
import { useCallback, useEffect, useMemo, useRef, useSyncExternalStore } from 'react'
import { invalidatesMemberSnapshot } from '../member-directory.js'
import {
  ARKME_GROUP_MEMBER_PRESENCE_MAX_TARGETS,
  ARKME_PRESENCE_REFRESH_INTERVAL_MS,
  ARKME_PRESENCE_TIMELINE_DEBOUNCE_MS,
  ARKME_PRESENCE_TTL_MS,
} from '../presence.js'
import type {
  ArkmeConversationMemberItem,
  ArkmeCounterpartPresence,
  ArkmeGroupMemberPresenceBatch,
  ArkmeSourceItem,
} from '../types.js'
import { callArkme } from './api.js'
import {
  EMPTY_MEMBER_PRESENCE,
  MemberPresenceStoreCore,
  type MemberPresencePriority,
  type MemberPresenceSnapshot,
} from './member-presence-store-core.js'

type Source = Pick<ArkmeSourceItem, 'sourceRef' | 'sourceKey' | 'kind' | 'accessKind'>

export type GroupMemberPresenceSnapshot = MemberPresenceSnapshot
export type GroupPresencePriority = MemberPresencePriority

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

function sourceKeyOf(source: Source): string { return source.sourceKey ?? source.sourceRef }
function groupEntryKey(account: string | undefined, source: Source): string { return JSON.stringify([account, sourceKeyOf(source)]) }

function isEligibleGroup(source: Source): boolean {
  return source.kind === 'group_chat' && source.accessKind !== 'team_delegation'
}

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
 * Shared ephemeral in-memory presence coordinator for ordinary group chats:
 * - Group chat message timeline (debounced visible senders, per-member fine-grained dot subscriptions)
 * - Group chat read/unread receipt detail popover (high-priority demand sharing cache)
 * - GroupMembersDrawer (roster consumer)
 * Strictly isolated from ConversationMembersStore and SQLite member caches.
 */
export class GroupMemberPresenceStore {
  private readonly core: MemberPresenceStoreCore<Source, string>
  private readonly fetchPresence: NonNullable<GroupMemberPresenceStoreOptions['fetchPresence']>

  constructor(options: GroupMemberPresenceStoreOptions = {}) {
    this.fetchPresence = options.fetchPresence ?? (async (sourceRef, memberRefs, signal) =>
      await callArkme<ArkmeGroupMemberPresenceBatch>('source.members.presence', { sourceRef, memberRefs: [...memberRefs] }, signal))
    this.core = new MemberPresenceStoreCore<Source, string>({
      now: options.now ?? Date.now,
      refreshIntervalMs: options.refreshIntervalMs ?? ARKME_PRESENCE_REFRESH_INTERVAL_MS,
      ttlMs: options.ttlMs ?? ARKME_PRESENCE_TTL_MS,
      entryKey: groupEntryKey,
      targetKey: ref => ref,
      isValidTarget: ref => Boolean(ref),
      isEligibleScope: isEligibleGroup,
      isAuthoritativeClearError: isPresenceAuthOrAccessError,
      disableOnAuthoritativeError: false,
      resetFlagsOnClear: false,
      hasActiveDemand: entry => entry.mergedTargets.length > 0 && (entry.listeners.size > 0 || entry.consumers.size > 0),
      shouldStopTimersOnIdle: entry => entry.listeners.size === 0 && entry.consumers.size === 0,
      incrementalOnlyWhenUncovered: (hasUncovered, stale) => hasUncovered && !stale,
      isStillCurrentScope: (entry, capturedScope) => entry.scope.sourceRef === capturedScope.sourceRef,
      fetchBatch: ({ scope, targets, signal }) => this.fetchPresence(scope.sourceRef, targets, signal),
    })
  }

  activateAccount(account: string | undefined): void {
    this.core.activateAccount(account)
  }

  setForeground(foreground: boolean): void {
    this.core.setForeground(foreground)
  }

  get(account: string | undefined, source: Source | undefined): GroupMemberPresenceSnapshot {
    return this.core.get(account, source)
  }

  getMember(
    account: string | undefined,
    source: Source | undefined,
    memberRef: string | undefined,
  ): ArkmeCounterpartPresence | undefined {
    return this.core.getMember(account, source, memberRef)
  }

  subscribe(account: string, source: Source, listener: () => void): () => void {
    return this.core.subscribe(account, source, listener, {
      onEntry: (identity, entry) => {
        if (entry.scope.sourceRef !== source.sourceRef || entry.scope.accessKind !== source.accessKind) {
          entry.scope = source
          this.core.clearEntry(entry, false)
        } else {
          entry.scope = source
        }
        entry.disabled = false
        if (isEligibleGroup(source) && this.core.isForeground() && entry.mergedTargets.length > 0) {
          queueMicrotask(() => {
            if (this.core.isCurrentEntry(identity, entry)) {
              this.core.triggerConsumerRefresh(entry, 0, true)
            }
          })
        }
      },
      onEmptyListeners: entry => {
        entry.consumers.delete(DRAWER_CONSUMER_ID)
        this.core.recomputeMergedTargets(entry)
      },
    })
  }

  subscribeMember(account: string, source: Source, memberRef: string, listener: () => void): () => void {
    return this.core.subscribeMember(account, source, memberRef, listener, entry => {
      if (entry.scope.sourceRef !== source.sourceRef || entry.scope.accessKind !== source.accessKind) {
        entry.scope = source
        this.core.clearEntry(entry, false)
      } else {
        entry.scope = source
      }
    })
  }

  syncConsumer(
    account: string | undefined,
    source: Source,
    consumerId: string,
    memberRefs: readonly string[],
    options: { priority?: GroupPresencePriority; debounceMs?: number } = {},
  ): void {
    if (account === undefined || account !== this.core.getAccount()) return
    const entry = this.core.ensureEntry(groupEntryKey(account, source), account, source)
    const accessChanged = entry.scope.accessKind !== source.accessKind || entry.scope.sourceRef !== source.sourceRef
    entry.scope = source
    if (!isEligibleGroup(source)) {
      this.core.clearEntry(entry, false)
      return
    }
    if (accessChanged) {
      this.core.clearEntry(entry, false)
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
      targets: deduped,
    })
    this.core.recomputeMergedTargets(entry)
    this.core.triggerConsumerRefresh(entry, options.debounceMs ?? 0, true)
  }

  unregisterConsumer(account: string | undefined, source: Source, consumerId: string): void {
    this.core.unregisterConsumer(account, source, consumerId)
  }

  syncMembers(account: string | undefined, source: Source, members: readonly ArkmeConversationMemberItem[]): void {
    if (account === undefined || account !== this.core.getAccount()) return
    const entry = this.core.getEntry(account, source)
    if (entry === undefined) return
    const accessChanged = entry.scope.accessKind !== source.accessKind || entry.scope.sourceRef !== source.sourceRef
    entry.scope = source
    if (!isEligibleGroup(source)) {
      this.core.clearEntry(entry, false)
      return
    }
    if (accessChanged) {
      this.core.clearEntry(entry, false)
      entry.disabled = false
    }
    const nextRefs = eligibleTargetRefs(members)
    const drawerSet = new Set(nextRefs)
    const inactiveOrSelfRefs = new Set<string>()
    for (const member of members) {
      if ((member.status !== 'active' || member.isSelf) && member.memberRef) {
        inactiveOrSelfRefs.add(member.memberRef)
      }
    }
    const previousDrawerRefs = entry.consumers.get(DRAWER_CONSUMER_ID)?.targets ?? []
    entry.consumers.set(DRAWER_CONSUMER_ID, { priority: 3, targets: nextRefs })
    this.core.recomputeMergedTargets(entry)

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
      this.core.publishIfChanged(entry)
      this.core.scheduleExpiry(entry)
    }

    if (entry.listeners.size === 0 && entry.consumers.size === 0) return
    this.core.triggerConsumerRefresh(entry, 0, true)
  }

  refreshActive(): void {
    this.core.refreshActive()
  }

  removeMember(account: string | undefined, source: Pick<ArkmeSourceItem, 'sourceRef' | 'sourceKey'>, memberRef: string): void {
    this.core.removeMember(account, { ...source, kind: 'group_chat' }, memberRef, true)
  }

  clear(account: string | undefined, source: Pick<ArkmeSourceItem, 'sourceRef' | 'sourceKey'>): void {
    this.core.clear(account, { ...source, kind: 'group_chat' })
  }

  reset(): void {
    this.core.reset()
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
      return EMPTY_MEMBER_PRESENCE
    }
    return arkmeGroupMemberPresence.get(account, {
      sourceRef,
      kind: sourceKind,
      ...(sourceKey === undefined ? {} : { sourceKey }),
      ...(sourceAccessKind === undefined ? {} : { accessKind: sourceAccessKind }),
    })
  }, [active, account, sourceRef, sourceKey, sourceKind, sourceAccessKind])
  const snapshot = useSyncExternalStore(subscribe, getSnapshot, () => EMPTY_MEMBER_PRESENCE)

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
