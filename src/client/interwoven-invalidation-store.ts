import type { ChatSyncProjection } from '../chat-message-sync.js'
import {
  clientAccountScopeKey,
  retainNewestMapEntries,
  type ArkmeClientAccountScope,
} from './chat-directory-store-shared.js'

export interface ArkmeInterwovenInvalidationSnapshot {
  revision: number
}

export interface ArkmeInterwovenSourceInvalidationSnapshot extends ArkmeInterwovenInvalidationSnapshot {
  windowMutationRevision: number
}

/** Realtime frames are invalidation hints only; interwoven content always comes from its owner read endpoint. */
export class ArkmeInterwovenInvalidationStore {
  private snapshot: ArkmeInterwovenInvalidationSnapshot = { revision: 0 }
  private accountScopeKey: string | undefined
  private nextScopedRevision = 0
  private globalRevision = 0
  private globalWindowMutationRevision = 0
  private readonly sourceRevisions = new Map<string, number>()
  private readonly sourceWindowMutationRevisions = new Map<string, number>()
  private readonly sourceSnapshots = new Map<string, {
    globalRevision: number
    sourceRevision: number
    globalWindowMutationRevision: number
    sourceWindowMutationRevision: number
    snapshot: ArkmeInterwovenSourceInvalidationSnapshot
  }>()
  private readonly groupAccessListeners = new Set<(restricted: ReadonlySet<string>) => void>()
  private readonly restrictedGroups = new Set<string>()
  private readonly directoryListeners = new Set<(peers?: readonly string[], revalidate?: boolean, reason?: string, sourceKey?: string) => void>()
  private readonly listeners = new Set<() => void>()
  readonly getSnapshot = (): ArkmeInterwovenInvalidationSnapshot => this.snapshot
  readonly getSnapshotForSource = (sourceKey: string, canonicalChatSourceKey?: string): ArkmeInterwovenSourceInvalidationSnapshot => {
    const sourceRevision = Math.max(this.sourceRevisions.get(sourceKey) ?? 0, canonicalChatSourceKey ? this.sourceRevisions.get(canonicalChatSourceKey) ?? 0 : 0)
    const sourceWindowMutationRevision = Math.max(
      this.sourceWindowMutationRevisions.get(sourceKey) ?? 0,
      canonicalChatSourceKey ? this.sourceWindowMutationRevisions.get(canonicalChatSourceKey) ?? 0 : 0,
    )
    const cached = this.sourceSnapshots.get(sourceKey)
    if (cached?.globalRevision === this.globalRevision
      && cached.sourceRevision === sourceRevision
      && cached.globalWindowMutationRevision === this.globalWindowMutationRevision
      && cached.sourceWindowMutationRevision === sourceWindowMutationRevision) return cached.snapshot
    const snapshot: ArkmeInterwovenSourceInvalidationSnapshot = {
      revision: Math.max(this.globalRevision, sourceRevision),
      windowMutationRevision: Math.max(this.globalWindowMutationRevision, sourceWindowMutationRevision),
    }
    this.sourceSnapshots.delete(sourceKey)
    this.sourceSnapshots.set(sourceKey, {
      globalRevision: this.globalRevision,
      sourceRevision,
      globalWindowMutationRevision: this.globalWindowMutationRevision,
      sourceWindowMutationRevision,
      snapshot,
    })
    retainNewestMapEntries(this.sourceSnapshots)
    return snapshot
  }
  readonly subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener)
    return () => { this.listeners.delete(listener) }
  }
  activateAccount(scope: ArkmeClientAccountScope): void {
    const normalized = clientAccountScopeKey(scope)
    if (normalized === this.accountScopeKey) return
    this.accountScopeKey = normalized
    this.nextScopedRevision = 0
    this.globalRevision = 0
    this.globalWindowMutationRevision = 0
    this.sourceRevisions.clear()
    this.sourceWindowMutationRevisions.clear()
    this.restrictedGroups.clear()
    this.sourceSnapshots.clear()
    this.snapshot = { revision: this.snapshot.revision + 1 }
    for (const listener of this.listeners) listener()
    for (const listener of this.directoryListeners) listener(undefined, true, 'account-change')
  }
  subscribeDirectory(listener: (peers?: readonly string[], revalidate?: boolean, reason?: string, sourceKey?: string) => void): () => void {
    this.directoryListeners.add(listener)
    return () => { this.directoryListeners.delete(listener) }
  }
  readonly subscribeGroupAccess = (listener: (restricted: ReadonlySet<string>) => void): (() => void) => {
    this.groupAccessListeners.add(listener)
    listener(this.restrictedGroups)
    return () => { this.groupAccessListeners.delete(listener) }
  }
  applyGroupAccess(projections: readonly ChatSyncProjection[]): void {
    let changed = false
    for (const projection of projections) {
      if (projection.reset === 'restricted' && !this.restrictedGroups.has(projection.sourceKey)) {
        this.restrictedGroups.add(projection.sourceKey)
        if (this.restrictedGroups.size > 20_000) this.restrictedGroups.delete(this.restrictedGroups.values().next().value!)
        changed = true
      } else if (projection.reset === 'accessible' && this.restrictedGroups.delete(projection.sourceKey)) changed = true
    }
    if (changed) for (const listener of this.groupAccessListeners) listener(this.restrictedGroups)
  }
  refreshDirectory(reason: string): void {
    for (const listener of this.directoryListeners) listener(undefined, false, reason)
  }
  invalidate(sourceKey?: string, interactionPeers?: readonly string[], revalidate = false, reason = 'unscoped'): void {
    const isTailSessionDelta = reason === 'session-delta-unscoped' || reason === 'group-session-delta-unscoped'
    if (sourceKey === undefined || sourceKey.trim() === '') {
      const revision = ++this.nextScopedRevision
      this.globalRevision = revision
      if (!isTailSessionDelta) this.globalWindowMutationRevision = revision
      this.sourceSnapshots.clear()
    } else {
      const normalized = sourceKey.trim()
      const revision = ++this.nextScopedRevision
      this.sourceRevisions.delete(normalized)
      this.sourceRevisions.set(normalized, revision)
      if (!isTailSessionDelta) {
        this.sourceWindowMutationRevisions.delete(normalized)
        this.sourceWindowMutationRevisions.set(normalized, revision)
        retainNewestMapEntries(this.sourceWindowMutationRevisions)
      }
      this.sourceSnapshots.delete(normalized)
      retainNewestMapEntries(this.sourceRevisions)
    }
    this.snapshot = { revision: this.snapshot.revision + 1 }
    for (const listener of this.listeners) listener()
    if (interactionPeers?.length !== 0) {
      for (const listener of this.directoryListeners) {
        if (reason === 'timeline-deleted' || reason === 'timeline-private-deleted') listener(interactionPeers, revalidate, reason, sourceKey)
        else listener(interactionPeers, revalidate, reason)
      }
    }
  }
}

export const arkmeInterwovenInvalidation = new ArkmeInterwovenInvalidationStore()
