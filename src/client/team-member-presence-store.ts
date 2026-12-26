// PARITY_SPEC: docs/feature-parity/online-presence.md
import { useCallback, useEffect, useMemo, useRef, useSyncExternalStore } from 'react'
import { invalidatesMemberSnapshot } from '../member-directory.js'
import {
  ARKME_PRESENCE_REFRESH_INTERVAL_MS,
  ARKME_PRESENCE_TIMELINE_DEBOUNCE_MS,
  ARKME_PRESENCE_TTL_MS,
  isArkmePresenceDisplayModeActive,
} from '../presence.js'
import type {
  ArkmeCounterpartPresence,
  ArkmeGroupMemberPresenceBatch,
} from '../types.js'
import { callArkme } from './api.js'
import {
  MemberPresenceStoreCore,
  type MemberPresencePriority,
  type MemberPresenceSnapshot,
} from './member-presence-store-core.js'

export type TeamPresencePriority = MemberPresencePriority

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

export type TeamMemberPresenceSnapshot = MemberPresenceSnapshot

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

function teamEntryKey(account: string | undefined, teamKey: string): string {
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

/**
 * Shared session-scoped ephemeral presence coordinator for Team surfaces:
 * - Team Channel messages (side === 'team', internal human senders only)
 * - Team Channel read/unread receipts (internal members[] only; never external visitor)
 * - Team Detail member list
 * Strictly in-memory (60s per-user TTL + 60s negative cache, 45s single-flight foreground refresh,
 * independent expiryGeneration timer, authoritative scope_revoked / 1001 clear, 1002 cache preservation).
 */
export class TeamMemberPresenceStore {
  private readonly core: MemberPresenceStoreCore<string, TeamPresenceTarget>
  private readonly fetchPresence: NonNullable<TeamMemberPresenceStoreOptions['fetchPresence']>
  private readonly now: () => number

  constructor(options: TeamMemberPresenceStoreOptions = {}) {
    this.fetchPresence = options.fetchPresence ?? (async (request, signal) =>
      await callArkme<ArkmeGroupMemberPresenceBatch>('team.app.presence', {
        teamRef: request.teamRef,
        ...(request.conversationRef === undefined ? {} : { conversationRef: request.conversationRef }),
        targetRefs: [...request.targetRefs],
      }, signal))
    this.now = options.now ?? Date.now
    this.core = new MemberPresenceStoreCore<string, TeamPresenceTarget>({
      now: this.now,
      refreshIntervalMs: options.refreshIntervalMs ?? ARKME_PRESENCE_REFRESH_INTERVAL_MS,
      ttlMs: options.ttlMs ?? ARKME_PRESENCE_TTL_MS,
      entryKey: teamEntryKey,
      targetKey: target => target.personKey,
      isValidTarget: target => Boolean(target.personKey && target.targetRef && target.teamRef),
      isEligibleScope: () => true,
      isAuthoritativeClearError: isTeamPresenceAuthoritativeClearError,
      disableOnAuthoritativeError: true,
      resetFlagsOnClear: true,
      hasActiveDemand: entry => entry.consumers.size > 0 && entry.mergedTargets.length > 0,
      shouldStopTimersOnIdle: entry => entry.consumers.size === 0,
      incrementalOnlyWhenUncovered: hasUncovered => hasUncovered,
      fetchBatch: async ({ targets, signal, isStillCurrent, markRevoked, markDisabledAt }) => {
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

        const mergedItems: Record<string, ArkmeCounterpartPresence> = {}
        const mergedFailedKeys: string[] = []
        let resolvedDisplayMode = 'full'
        let succeededGroups = 0
        let firstError: unknown

        for (const group of groups.values()) {
          if (!isStillCurrent()) return 'handled'
          const refToPersonKey = new Map<string, string>()
          const targetRefs: string[] = []
          for (const target of group.targets) {
            refToPersonKey.set(target.targetRef, target.personKey)
            targetRefs.push(target.targetRef)
          }
          try {
            const batch = await this.fetchPresence(
              {
                teamRef: group.teamRef,
                ...(group.conversationRef === undefined ? {} : { conversationRef: group.conversationRef }),
                targetRefs,
              },
              signal,
            )
            if (!isStillCurrent()) return 'handled'
            succeededGroups += 1
            resolvedDisplayMode = batch.displayMode
            if (batch.scopeRevoked === true) {
              // Authoritative team revocation: discard ALL previously merged batches and wipe team cache immediately.
              markRevoked()
              return 'handled'
            }
            if (!isArkmePresenceDisplayModeActive(batch.displayMode)) {
              markDisabledAt(this.now())
              return 'handled'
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
            if (!isStillCurrent()) return 'handled'
            if (isTeamPresenceAuthoritativeClearError(error)) throw error
            if (firstError === undefined) firstError = error
            for (const target of group.targets) mergedFailedKeys.push(target.personKey)
          }
        }

        if (!isStillCurrent()) return 'handled'
        if (succeededGroups === 0 && firstError !== undefined) throw firstError
        return { displayMode: resolvedDisplayMode, items: mergedItems, failedMemberRefs: mergedFailedKeys }
      },
    })
  }

  activateAccount(account: string | undefined): void {
    this.core.activateAccount(account)
  }

  setForeground(foreground: boolean): void {
    this.core.setForeground(foreground)
  }

  get(account: string | undefined, teamKey: string | undefined): TeamMemberPresenceSnapshot {
    return this.core.get(account, teamKey)
  }

  getMember(
    account: string | undefined,
    teamKey: string | undefined,
    personKey: string | undefined,
  ): ArkmeCounterpartPresence | undefined {
    return this.core.getMember(account, teamKey, personKey)
  }

  subscribe(account: string, teamKey: string, listener: () => void): () => void {
    return this.core.subscribe(account, teamKey, listener)
  }

  subscribeMember(
    account: string,
    teamKey: string,
    personKey: string,
    listener: () => void,
  ): () => void {
    return this.core.subscribeMember(account, teamKey, personKey, listener)
  }

  syncConsumer(
    account: string | undefined,
    teamKey: string | undefined,
    consumerId: string,
    targets: readonly TeamPresenceTarget[],
    options: { priority?: TeamPresencePriority; debounceMs?: number; resetRevoked?: boolean } = {},
  ): void {
    if (account === undefined || account !== this.core.getAccount() || !teamKey) return
    const entry = this.core.ensureEntry(teamEntryKey(account, teamKey), account, teamKey)
    if (options.resetRevoked === true) {
      entry.revoked = false
      entry.disabled = false
    }
    entry.consumers.set(consumerId, {
      priority: options.priority ?? 2,
      targets: [...targets],
    })
    this.core.recomputeMergedTargets(entry)
    this.core.triggerConsumerRefresh(entry, options.debounceMs ?? 0, false)
  }

  unregisterConsumer(account: string | undefined, teamKey: string | undefined, consumerId: string): void {
    if (!teamKey) return
    this.core.unregisterConsumer(account, teamKey, consumerId)
  }

  refreshActive(): void {
    this.core.refreshActive()
  }

  removeMember(account: string | undefined, teamKey: string | undefined, personKey: string): void {
    if (!teamKey) return
    this.core.removeMember(account, teamKey, personKey, false)
  }

  clear(account: string | undefined, teamKey: string | undefined): void {
    if (!teamKey) return
    this.core.clear(account, teamKey)
  }

  reset(): void {
    this.core.reset()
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
