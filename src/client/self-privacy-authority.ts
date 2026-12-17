import type { ArkmeSelfPrivacyState } from '../types.js'

interface AccountSelfPrivacyRecord {
  epoch?: string
  fresh: boolean
  unverified: boolean
  localCacheBlocked: boolean
}

export interface ArkmeSelfPrivacyReadToken {
  readonly instanceGeneration: number
  readonly hardGeneration: number
}

export function parseSelfPrivacyEpoch(epoch: string | undefined): readonly number[] | undefined {
  if (epoch === undefined) return undefined
  const trimmed = epoch.trim()
  if (trimmed === '') return undefined
  const parts = trimmed.split(':')
  if (parts.length !== 3) return undefined
  const tuple: number[] = []
  for (const part of parts) {
    if (!/^\d+$/.test(part)) return undefined
    const value = Number(part)
    if (!Number.isSafeInteger(value)) return undefined
    tuple.push(value)
  }
  return tuple
}

/**
 * Strictly monotonic comparison for Host privacy epochs (`globalGeneration:clearGeneration:snapshotVersion`).
 * Returns -1 if left < right, 0 if equal, 1 if left > right, or undefined when formats are incomparable.
 */
export function compareSelfPrivacyEpoch(left: string, right: string): -1 | 0 | 1 | undefined {
  if (left === right) return 0
  const leftParts = parseSelfPrivacyEpoch(left)
  const rightParts = parseSelfPrivacyEpoch(right)
  if (leftParts === undefined || rightParts === undefined) return undefined
  for (let index = 0; index < leftParts.length; index += 1) {
    if (leftParts[index]! < rightParts[index]!) return -1
    if (leftParts[index]! > rightParts[index]!) return 1
  }
  return 0
}

/**
 * Single client-side source of truth for account-scoped personal privacy authority.
 * Shared across ArkmeSidebar (main & detached windows), BuiltinConversationPreview,
 * ArkmePersistentShell, SelfTopicDirectoryCache, auth status refreshes, and WS reconcile.
 */
export class ArkmeSelfPrivacyAuthorityStore {
  private readonly accounts = new Map<string, AccountSelfPrivacyRecord>()
  private readonly withdrawalListeners = new Set<(userId?: number) => void>()
  private observedProviderInstanceId: string | undefined
  private readonly retiredProviderInstanceIds = new Set<string>()
  private instanceGeneration = 0
  private hardGeneration = 0

  /** Register a client-local store (e.g. composer drafts) to revoke personal references on privacy transitions without pulling heavy UI modules into lightweight Harness bundles. */
  registerWithdrawalListener(listener: (userId?: number) => void): () => void {
    this.withdrawalListeners.add(listener)
    return () => { this.withdrawalListeners.delete(listener) }
  }

  notifyWithdrawalListeners(userId?: number): void {
    for (const listener of this.withdrawalListeners) listener(userId)
  }

  /** Monotonic counter incremented on every hard invalidation/reset to reject stale in-flight responses. */
  currentGeneration(): number {
    return this.hardGeneration
  }

  /** Captures both the Host-instance boundary and the in-instance hard invalidation generation. */
  currentToken(): ArkmeSelfPrivacyReadToken {
    return {
      instanceGeneration: this.instanceGeneration,
      hardGeneration: this.hardGeneration,
    }
  }

  currentProviderInstanceId(): string | undefined {
    return this.observedProviderInstanceId
  }

  isRetiredProviderInstance(instanceId: string | undefined): boolean {
    const normalized = instanceId?.trim()
    return normalized !== undefined && normalized !== '' && this.retiredProviderInstanceIds.has(normalized)
  }

  markProviderInstanceRetired(instanceId: string | undefined): void {
    const normalized = instanceId?.trim()
    if (!normalized || normalized === this.observedProviderInstanceId) return
    this.retiredProviderInstanceIds.add(normalized)
    if (this.retiredProviderInstanceIds.size > 32) {
      const oldest = this.retiredProviderInstanceIds.values().next().value as string | undefined
      if (oldest !== undefined) this.retiredProviderInstanceIds.delete(oldest)
    }
  }

  /**
   * Unifies Host instance observation across provider.instance probes, WS reconcile,
   * auth.status, and personal directory/timeline responses. Deduplicated by instanceId.
   */
  observeProviderInstance(instanceId: string | undefined): { changed: boolean; stale: boolean } {
    const normalized = instanceId?.trim()
    if (!normalized) return { changed: false, stale: false }
    if (this.observedProviderInstanceId === normalized) return { changed: false, stale: false }
    if (this.retiredProviderInstanceIds.has(normalized)) return { changed: false, stale: true }
    if (this.observedProviderInstanceId !== undefined) {
      const previous = this.observedProviderInstanceId
      this.observedProviderInstanceId = normalized
      this.markProviderInstanceRetired(previous)
      this.reset(undefined, { preserveProviderInstance: true })
      return { changed: true, stale: false }
    }
    this.observedProviderInstanceId = normalized
    return { changed: false, stale: false }
  }

  hasEstablishedEpoch(accountScope: string | undefined): boolean {
    if (!accountScope) return false
    return this.accounts.get(accountScope)?.epoch !== undefined
  }

  currentEpoch(accountScope: string | undefined): string | undefined {
    if (!accountScope) return undefined
    return this.accounts.get(accountScope)?.epoch
  }

  currentEpochForUser(userId: number | undefined): string | undefined {
    if (userId === undefined || !Number.isSafeInteger(userId) || userId <= 0) return undefined
    const suffix = `:${String(userId)}`
    for (const [scope, record] of this.accounts) {
      if (scope.endsWith(suffix) && record.epoch !== undefined) return record.epoch
    }
    return undefined
  }

  isAnyScopeUnverifiedForUser(userId: number | undefined): boolean {
    if (userId === undefined || !Number.isSafeInteger(userId) || userId <= 0) return false
    const suffix = `:${String(userId)}`
    for (const [scope, record] of this.accounts) {
      if (scope.endsWith(suffix) && (record.unverified || record.localCacheBlocked)) return true
    }
    return false
  }

  /** Record a live Host projection's initial epoch when no prior authority exists for this account. */
  seedBaselineEpoch(accountScope: string | undefined, epoch: string | undefined): void {
    if (!accountScope || !epoch) return
    if (this.accounts.has(accountScope)) return
    this.accounts.set(accountScope, {
      epoch,
      fresh: true,
      unverified: false,
      localCacheBlocked: false,
    })
  }

  applyHostState(
    state: ArkmeSelfPrivacyState | undefined,
    expected?: number | ArkmeSelfPrivacyReadToken,
  ): { accepted: boolean; hardInvalidated: boolean } {
    if (state === undefined || state.accountScope.trim() === '') {
      return { accepted: false, hardInvalidated: false }
    }
    const expectedInstanceGeneration = typeof expected === 'object' ? expected.instanceGeneration : undefined
    const expectedHardGeneration = typeof expected === 'object' ? expected.hardGeneration : expected
    // Numeric epochs from a previous Host instance are incomparable with the current Host instance.
    if (expectedInstanceGeneration !== undefined && expectedInstanceGeneration !== this.instanceGeneration) {
      return { accepted: false, hardInvalidated: false }
    }
    const previous = this.accounts.get(state.accountScope)
    const cmp = previous?.epoch !== undefined ? compareSelfPrivacyEpoch(state.epoch, previous.epoch) : undefined
    // Never allow an older-epoch Host state (e.g. delayed auth.status or WS reconcile) to roll back authority.
    if (cmp === -1) {
      return { accepted: false, hardInvalidated: false }
    }
    // Discard stale same-instance responses started before a hard invalidation unless they prove a strictly newer epoch.
    if (expectedHardGeneration !== undefined && expectedHardGeneration !== this.hardGeneration && cmp !== 1) {
      return { accepted: false, hardInvalidated: false }
    }
    const epochAdvanced = previous?.epoch !== undefined && (cmp === 1 || (cmp === undefined && previous.epoch !== state.epoch))
    const becameUnverified = state.unverified && previous?.unverified !== true
    const hardInvalidated = epochAdvanced || becameUnverified
    if (hardInvalidated) this.hardGeneration += 1
    const localCacheBlocked = state.unverified
      || hardInvalidated
      || (previous?.localCacheBlocked === true && !state.fresh)
    this.accounts.set(state.accountScope, {
      epoch: state.epoch,
      fresh: state.fresh,
      unverified: state.unverified,
      localCacheBlocked,
    })
    return { accepted: true, hardInvalidated }
  }

  markHardInvalidated(
    accountScope: string | undefined,
    state?: ArkmeSelfPrivacyState,
  ): { accepted: boolean; hardInvalidated: boolean } {
    if (!accountScope) return { accepted: false, hardInvalidated: false }
    const previous = this.accounts.get(accountScope)
    const scopedState = state?.accountScope === accountScope ? state : undefined
    if (scopedState !== undefined && previous?.epoch !== undefined) {
      const cmp = compareSelfPrivacyEpoch(scopedState.epoch, previous.epoch)
      // A delayed hard-invalidation event carrying a strictly older epoch is already superseded.
      if (cmp === -1) {
        return { accepted: false, hardInvalidated: false }
      }
    }
    this.hardGeneration += 1
    const epoch = scopedState !== undefined ? scopedState.epoch : previous?.epoch
    this.accounts.set(accountScope, {
      ...(epoch === undefined ? {} : { epoch }),
      fresh: scopedState !== undefined ? scopedState.fresh : false,
      unverified: scopedState !== undefined ? scopedState.unverified : true,
      localCacheBlocked: true,
    })
    return { accepted: true, hardInvalidated: true }
  }

  markNetworkTimelineVerified(
    accountScope: string | undefined,
    epoch: string | undefined,
    expected?: number | ArkmeSelfPrivacyReadToken,
  ): { accepted: boolean; epochChanged: boolean } {
    if (!accountScope || !epoch) return { accepted: false, epochChanged: false }
    const expectedInstanceGeneration = typeof expected === 'object' ? expected.instanceGeneration : undefined
    const expectedHardGeneration = typeof expected === 'object' ? expected.hardGeneration : expected
    // Unconditionally drop responses initiated against a previous Host instance or prior login session.
    if (expectedInstanceGeneration !== undefined && expectedInstanceGeneration !== this.instanceGeneration) {
      return { accepted: false, epochChanged: false }
    }
    const previous = this.accounts.get(accountScope)
    const cmp = previous?.epoch !== undefined ? compareSelfPrivacyEpoch(epoch, previous.epoch) : undefined
    // Reject strictly older epochs so a late pre-revocation response can never roll back authority.
    if (cmp === -1) {
      return { accepted: false, epochChanged: false }
    }
    // Reject same-epoch/untracked responses that started before a hard invalidation.
    if (expectedHardGeneration !== undefined && expectedHardGeneration !== this.hardGeneration && cmp !== 1) {
      return { accepted: false, epochChanged: false }
    }
    const epochChanged = previous?.epoch !== undefined && (cmp === 1 || (cmp === undefined && previous.epoch !== epoch))
    if (epochChanged) this.hardGeneration += 1
    this.accounts.set(accountScope, {
      epoch,
      fresh: true,
      unverified: false,
      localCacheBlocked: false,
    })
    return { accepted: true, epochChanged }
  }

  /**
   * True when a root directory projection's sendToSelf.latestPreview may be adopted.
   * Rejects previews while unverified, on stale/mismatched epochs, or on untagged pages after revocation/lock transitions.
   */
  canAcceptProjectionPreview(
    accountScope: string | undefined,
    projectionEpoch: string | undefined,
    revokedSinceLastProjection: boolean,
  ): boolean {
    if (!accountScope) return !revokedSinceLastProjection
    const record = this.accounts.get(accountScope)
    if (record === undefined) return !revokedSinceLastProjection
    if (record.unverified || record.localCacheBlocked) return false
    if (record.epoch !== undefined) {
      if (projectionEpoch !== undefined) {
        return compareSelfPrivacyEpoch(projectionEpoch, record.epoch) === 0
      }
      if (revokedSinceLastProjection || compareSelfPrivacyEpoch(record.epoch, '0:0:0') === 1) {
        return false
      }
    }
    return true
  }

  canUseLocalSelfCache(accountScope: string | undefined): boolean {
    if (!accountScope) return true
    const record = this.accounts.get(accountScope)
    if (record === undefined) return true
    return !record.localCacheBlocked && !record.unverified
  }

  isUnverified(accountScope: string | undefined): boolean {
    if (!accountScope) return false
    return this.accounts.get(accountScope)?.unverified === true
  }

  reset(accountScope?: string, options?: { preserveProviderInstance?: boolean }): void {
    this.instanceGeneration += 1
    this.hardGeneration += 1
    if (accountScope === undefined) {
      this.accounts.clear()
      if (options?.preserveProviderInstance !== true) {
        this.observedProviderInstanceId = undefined
        this.retiredProviderInstanceIds.clear()
      }
      return
    }
    this.accounts.delete(accountScope)
  }
}

export const arkmeSelfPrivacyAuthority = new ArkmeSelfPrivacyAuthorityStore()
