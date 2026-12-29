import type { ChatSyncProjection } from '../chat-message-sync.js'
import type { ArkmeSourceItem, ArkmeTimelineItem } from '../types.js'
import { arkmeChatSourceIdentityKey } from './source-identity.js'
import {
  clientAccountScopeKey,
  retainNewestMapEntries,
  type ArkmeClientAccountScope,
} from './chat-directory-store-shared.js'

export interface ArkmeChatTimelineDeltaSnapshot {
  revision: number
  itemsBySourceKey: Record<string, ArkmeTimelineItem[]>
}

export interface ArkmeChatTimelineSourceDeltaSnapshot {
  revision: number
  localCacheRevision?: number
  syncReset?: { access: NonNullable<ChatSyncProjection['reset']> }
  syncChanges?: ReadonlyMap<string, ChatSyncProjection['changes'][number]>
  syncChangeBytes?: number
  items: ArkmeTimelineItem[]
  removedItemKeys: string[]
  invalidationRevision: number
  /** Incremented only on whole-conversation invalidation/reset/overflow (not per-item timeline changes). */
  fullInvalidationRevision?: number
  windowMutationRevision: number
  latestSequence?: number
}

const EMPTY_CHAT_TIMELINE_SOURCE_DELTA: ArkmeChatTimelineSourceDeltaSnapshot = {
  revision: 0,
  items: [],
  removedItemKeys: [],
  invalidationRevision: 0,
  windowMutationRevision: 0,
}
const MAX_TIMELINE_REMOVED_ITEM_KEYS = 512
const MAX_TIMELINE_CHANGE_CURSORS = MAX_TIMELINE_REMOVED_ITEM_KEYS * 2
// The server can send 1,000 terminal identities in one manifest page.
const MAX_COMMITTED_SYNC_CHANGES = 2048
const MAX_COMMITTED_SYNC_BYTES = 8 * 1024 * 1024

type ArkmeChatTimelineChangeKind = 'deleted' | 'recovered' | 'reedited' | 'extended'

interface ArkmeChatTimelineChangeCursor {
  changeVersion: number
  changeKind: ArkmeChatTimelineChangeKind
  relationTerminal: boolean
}

const RESTRICTED_CHAT_TIMELINE_SOURCE_DELTA: ArkmeChatTimelineSourceDeltaSnapshot = {
  revision: 0,
  items: [],
  removedItemKeys: [],
  invalidationRevision: 0,
  windowMutationRevision: 0,
  syncReset: { access: 'restricted' },
}
const RECHECK_CHAT_TIMELINE_SOURCE_DELTA: ArkmeChatTimelineSourceDeltaSnapshot = {
  revision: 0,
  items: [],
  removedItemKeys: [],
  invalidationRevision: 0,
  windowMutationRevision: 0,
  syncReset: { access: 'recheck' },
}

export class ArkmeChatTimelineDeltaStore {
  private snapshot: ArkmeChatTimelineDeltaSnapshot = { revision: 0, itemsBySourceKey: {} }
  private readonly sourceSnapshots = new Map<string, ArkmeChatTimelineSourceDeltaSnapshot>()
  private readonly persistedAccessBySource = new Map<string, 'restricted' | 'recheck'>()
  private readonly syncBodySizes = new WeakMap<object, number>()
  private readonly changeCursorsBySource = new Map<string, Map<string, ArkmeChatTimelineChangeCursor>>()
  private readonly pinnedSources = new Map<string, number>()
  private accountScopeKey: string | undefined
  private readonly listeners = new Set<() => void>()
  pinSource(sourceKey: string): () => void {
    const normalized = sourceKey.trim()
    if (!normalized) return () => undefined
    this.pinnedSources.set(normalized, (this.pinnedSources.get(normalized) ?? 0) + 1)
    let released = false
    return () => {
      if (released) return
      released = true
      const next = (this.pinnedSources.get(normalized) ?? 0) - 1
      if (next > 0) this.pinnedSources.set(normalized, next)
      else this.pinnedSources.delete(normalized)
    }
  }
  readonly getSnapshot = (): ArkmeChatTimelineDeltaSnapshot => this.snapshot
  readonly getSnapshotForSource = (sourceKey: string): ArkmeChatTimelineSourceDeltaSnapshot => {
    const persisted = this.persistedAccessBySource.get(sourceKey)
    const existing = this.sourceSnapshots.get(sourceKey)
    if (persisted !== undefined) {
      if (existing !== undefined && existing.syncReset?.access === persisted && existing.items.length === 0) {
        return existing
      }
      return persisted === 'restricted' ? RESTRICTED_CHAT_TIMELINE_SOURCE_DELTA : RECHECK_CHAT_TIMELINE_SOURCE_DELTA
    }
    return existing ?? EMPTY_CHAT_TIMELINE_SOURCE_DELTA
  }
  readonly subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener)
    return () => { this.listeners.delete(listener) }
  }
  getItemChangeVersion(sourceKey: string, timelineItemKey: string): number {
    const normalizedSource = sourceKey.trim()
    const normalizedItem = timelineItemKey.trim()
    if (normalizedSource === '' || normalizedItem === '') return 0
    const cursor = this.changeCursorsBySource.get(normalizedSource)?.get(normalizedItem)
    if (cursor === undefined || cursor.changeKind === 'deleted') return 0
    return cursor.changeVersion
  }
  activateAccount(scope: ArkmeClientAccountScope): void {
    const normalized = clientAccountScopeKey(scope)
    if (normalized === this.accountScopeKey) return
    this.accountScopeKey = normalized
    const hadScopedSnapshots = this.sourceSnapshots.size > 0 || this.persistedAccessBySource.size > 0
    this.sourceSnapshots.clear()
    this.persistedAccessBySource.clear()
    this.changeCursorsBySource.clear()
    if (!hadScopedSnapshots && Object.keys(this.snapshot.itemsBySourceKey).length === 0) return
    this.snapshot = { revision: this.snapshot.revision + 1, itemsBySourceKey: {} }
    for (const listener of this.listeners) listener()
  }
  invalidateWindows(sourceKeys: readonly string[]): void {
    for (const sourceKey of new Set([...this.sourceSnapshots.keys(), ...sourceKeys])) {
      if (!sourceKey) continue
      const previous = this.getSnapshotForSource(sourceKey)
      this.sourceSnapshots.set(sourceKey, {
        ...previous,
        revision: previous.revision + 1,
        invalidationRevision: previous.invalidationRevision + 1,
        fullInvalidationRevision: (previous.fullInvalidationRevision ?? 0) + 1,
        windowMutationRevision: previous.windowMutationRevision + 1,
      })
    }
    retainNewestMapEntries(this.sourceSnapshots, this.pinnedSources)
    this.snapshot = { ...this.snapshot, revision: this.snapshot.revision + 1 }
    for (const listener of this.listeners) listener()
  }
  applySyncProjections(projections: readonly ChatSyncProjection[]): void {
    for (const { sourceKey, reset, changes } of projections) {
      const previous = this.getSnapshotForSource(sourceKey)
      if (reset === 'restricted' || reset === 'recheck') {
        this.persistedAccessBySource.set(sourceKey, reset)
      } else if (reset === 'accessible') {
        this.persistedAccessBySource.delete(sourceKey)
      }
      const persisted = this.persistedAccessBySource.get(sourceKey)
      const next = new Map(reset ? undefined : previous.syncChanges)
      const removed = new Set(reset ? [] : previous.removedItemKeys)
      let removedChanged = false
      let visibilityChanged = false
      for (const change of changes) {
        const old = next.get(change.itemKey)
        // Personal-deletion tombstones (`!change.item`) must unconditionally supersede older body projections;
        // restored hydrated bodies (`change.item`) supersede a zero-revision personal-deletion tombstone.
        if (old && change.item && !(old.revision === 0 && !old.item) && old.revision > change.revision) continue
        if (change.item) {
          if (removed.delete(change.itemKey)) {
            removedChanged = true
            visibilityChanged = true
          }
          if (old && !old.item) visibilityChanged = true
        }
        next.delete(change.itemKey)
        next.set(change.itemKey, change)
      }
      let overflow = false
      while (next.size > MAX_COMMITTED_SYNC_CHANGES) {
        const oldestBody = [...next].find(([, change]) => change.item)?.[0]
        next.delete(oldestBody ?? next.keys().next().value!)
        overflow = true
      }
      let bytes = 0
      for (const { item } of next.values()) {
        if (!item) continue
        let size = this.syncBodySizes.get(item)
        if (size === undefined) {
          size = JSON.stringify(item).length * 2
          this.syncBodySizes.set(item, size)
        }
        bytes += size
      }
      this.sourceSnapshots.delete(sourceKey)
      this.sourceSnapshots.set(sourceKey, {
        ...previous,
        syncChanges: next,
        syncChangeBytes: bytes,
        ...(removedChanged ? { removedItemKeys: [...removed] } : {}),
        ...(overflow || reset === 'recheck' || reset === 'restricted' || visibilityChanged
          ? {
            revision: previous.revision + 1,
            invalidationRevision: previous.invalidationRevision + 1,
            ...(reset === 'recheck' || reset === 'restricted'
              ? { fullInvalidationRevision: (previous.fullInvalidationRevision ?? 0) + 1 }
              : {}),
            windowMutationRevision: previous.windowMutationRevision + 1,
          }
          : {}),
        ...(reset
          ? { syncReset: { access: reset }, items: [], removedItemKeys: [] }
          : persisted !== undefined
            ? { syncReset: { access: persisted }, items: [] }
            : {}),
      })
      if (reset) this.changeCursorsBySource.delete(sourceKey)
    }
    retainNewestMapEntries(this.sourceSnapshots, this.pinnedSources)
    let bytes = [...this.sourceSnapshots.values()].reduce((sum, source) => sum + (source.syncChangeBytes ?? 0), 0)
    // Strip unpinned background sources first so a mounted conversation does not lose
    // unrendered body projections to unrelated traffic; fall back to pinned only if still over budget.
    for (const allowPinned of [false, true]) {
      for (const [key, source] of this.sourceSnapshots) {
        if (bytes <= MAX_COMMITTED_SYNC_BYTES) break
        if (!allowPinned && this.pinnedSources.has(key)) continue
        if (!source.syncChangeBytes || !source.syncChanges) continue
        const tombstones = new Map([...source.syncChanges].filter(([, change]) => !change.item))
        this.sourceSnapshots.set(key, {
          ...source,
          syncChanges: tombstones,
          syncChangeBytes: 0,
          revision: source.revision + 1,
          invalidationRevision: source.invalidationRevision + 1,
          windowMutationRevision: source.windowMutationRevision + 1,
        })
        bytes -= source.syncChangeBytes
      }
    }
    this.retainChangeCursorsForKnownSources()
    this.snapshot = { ...this.snapshot, revision: this.snapshot.revision + 1 }
    for (const listener of this.listeners) listener()
  }
  localCacheUpdated(sourceKeys: readonly string[]): void {
    for (const sourceKey of new Set(sourceKeys.slice(0, 50))) {
      if (!sourceKey) continue
      const previous = this.getSnapshotForSource(sourceKey)
      this.sourceSnapshots.delete(sourceKey)
      this.sourceSnapshots.set(sourceKey, { ...previous, localCacheRevision: (previous.localCacheRevision ?? 0) + 1 })
    }
    retainNewestMapEntries(this.sourceSnapshots, this.pinnedSources)
    this.retainChangeCursorsForKnownSources()
    this.snapshot = { ...this.snapshot, revision: this.snapshot.revision + 1 }
    for (const listener of this.listeners) listener()
  }
  publish(updates: Array<{
    source: Pick<ArkmeSourceItem, 'sourceRef' | 'sourceKey' | 'latestSequence'>
    items: ArkmeTimelineItem[]
  }>): void {
    if (updates.length === 0) {
      this.sourceSnapshots.clear()
      this.changeCursorsBySource.clear()
    }
    for (const update of updates) {
      const sourceKey = arkmeChatSourceIdentityKey(update.source)
      if (this.persistedAccessBySource.has(sourceKey)) continue
      const previous = this.sourceSnapshots.get(sourceKey)
      if (previous?.syncReset?.access === 'restricted' || previous?.syncReset?.access === 'recheck') continue
      const removedItemKeys = previous?.removedItemKeys ?? []
      const removedItemKeySet = new Set(removedItemKeys)
      const visibleItems = update.items.filter(item => !removedItemKeySet.has(item.timelineItemKey ?? ''))
      if (previous !== undefined && previous.latestSequence === update.source.latestSequence
        && JSON.stringify(previous.items) === JSON.stringify(visibleItems)
        && JSON.stringify(previous.removedItemKeys) === JSON.stringify(removedItemKeys)) continue
      this.sourceSnapshots.delete(sourceKey)
      this.sourceSnapshots.set(sourceKey, {
        ...(previous?.syncReset ? { syncReset: previous.syncReset } : {}),
        ...(previous?.syncChanges ? { syncChanges: previous.syncChanges, syncChangeBytes: previous.syncChangeBytes ?? 0 } : {}),
        revision: (previous?.revision ?? 0) + 1,
        ...(previous?.localCacheRevision ? { localCacheRevision: previous.localCacheRevision } : {}),
        items: [...visibleItems],
        removedItemKeys,
        invalidationRevision: previous?.invalidationRevision ?? 0,
        ...(previous?.fullInvalidationRevision ? { fullInvalidationRevision: previous.fullInvalidationRevision } : {}),
        windowMutationRevision: previous?.windowMutationRevision ?? 0,
        ...(update.source.latestSequence === undefined ? {} : { latestSequence: update.source.latestSequence }),
      })
    }
    retainNewestMapEntries(this.sourceSnapshots, this.pinnedSources)
    this.retainChangeCursorsForKnownSources()
    this.snapshot = {
      revision: this.snapshot.revision + 1,
      itemsBySourceKey: Object.fromEntries(updates.map(update => {
        const sourceKey = arkmeChatSourceIdentityKey(update.source)
        return [sourceKey, [...(this.sourceSnapshots.get(sourceKey)?.items ?? [])]]
      })),
    }
    for (const listener of this.listeners) listener()
  }

  applyTimelineChange(change: {
    sourceKey: string
    timelineItemKey: string
    changeKind: ArkmeChatTimelineChangeKind
    changeVersion: number
    relationTerminal: boolean
    throughSequence: number
  }): boolean {
    const sourceKey = change.sourceKey.trim()
    const timelineItemKey = change.timelineItemKey.trim()
    if (sourceKey === '' || timelineItemKey === ''
      || !Number.isSafeInteger(change.changeVersion) || change.changeVersion <= 0) return false
    if (this.persistedAccessBySource.has(sourceKey)) return false
    const previous = this.sourceSnapshots.get(sourceKey) ?? EMPTY_CHAT_TIMELINE_SOURCE_DELTA
    const cursors = this.changeCursorsBySource.get(sourceKey) ?? new Map<string, ArkmeChatTimelineChangeCursor>()
    const previousCursor = cursors.get(timelineItemKey)
    if (!this.shouldApplyTimelineChange(
      previousCursor, change.changeVersion, change.changeKind, change.relationTerminal,
    )) return false
    const removed = new Set(previous.removedItemKeys)
    if (change.changeKind === 'deleted') removed.add(timelineItemKey)
    else if (change.changeKind === 'recovered') removed.delete(timelineItemKey)
    const boundedRemovedItemKeys = [...removed].slice(-MAX_TIMELINE_REMOVED_ITEM_KEYS)
    const boundedRemovedItemKeySet = new Set(boundedRemovedItemKeys)
    let nextSyncChanges = previous.syncChanges
    let nextSyncChangeBytes = previous.syncChangeBytes
    if ((change.changeKind === 'deleted' || change.relationTerminal) && previous.syncChanges?.has(timelineItemKey)) {
      const pruned = new Map(previous.syncChanges)
      const deletedEntry = pruned.get(timelineItemKey)
      pruned.delete(timelineItemKey)
      nextSyncChanges = pruned
      if (deletedEntry?.item && nextSyncChangeBytes !== undefined) {
        const itemSize = this.syncBodySizes.get(deletedEntry.item) ?? 0
        nextSyncChangeBytes = Math.max(0, nextSyncChangeBytes - itemSize)
      }
    }
    cursors.delete(timelineItemKey)
    cursors.set(timelineItemKey, {
      changeVersion: change.changeVersion,
      changeKind: change.changeKind,
      relationTerminal: change.relationTerminal,
    })
    this.retainNewestChangeCursors(cursors, boundedRemovedItemKeySet)
    this.changeCursorsBySource.delete(sourceKey)
    this.changeCursorsBySource.set(sourceKey, cursors)
    this.sourceSnapshots.delete(sourceKey)
    this.sourceSnapshots.set(sourceKey, {
      ...previous,
      ...(nextSyncChanges !== undefined ? { syncChanges: nextSyncChanges } : {}),
      ...(nextSyncChangeBytes !== undefined ? { syncChangeBytes: nextSyncChangeBytes } : {}),
      revision: previous.revision + 1,
      ...(previous.localCacheRevision ? { localCacheRevision: previous.localCacheRevision } : {}),
      items: previous.items.filter(item => !boundedRemovedItemKeySet.has(item.timelineItemKey ?? '')),
      removedItemKeys: boundedRemovedItemKeys,
      invalidationRevision: previous.invalidationRevision
        + (change.changeKind === 'deleted' ? 0 : 1),
      windowMutationRevision: previous.windowMutationRevision + 1,
      latestSequence: Math.max(previous.latestSequence ?? 0, change.throughSequence),
    })
    retainNewestMapEntries(this.sourceSnapshots, this.pinnedSources)
    this.retainChangeCursorsForKnownSources()
    this.snapshot = { revision: this.snapshot.revision + 1, itemsBySourceKey: {} }
    for (const listener of this.listeners) listener()
    return true
  }

  private shouldApplyTimelineChange(
    previous: ArkmeChatTimelineChangeCursor | undefined,
    changeVersion: number,
    changeKind: ArkmeChatTimelineChangeKind,
    relationTerminal: boolean,
  ): boolean {
    if (previous?.relationTerminal === true) return false
    if (relationTerminal) return true
    if (previous === undefined) return true
    if (changeKind === previous.changeKind) return changeVersion > previous.changeVersion
    const isRecordLifecyclePair = (changeKind === 'deleted' || changeKind === 'recovered')
      && (previous.changeKind === 'deleted' || previous.changeKind === 'recovered')
    if (!isRecordLifecyclePair) return true
    if (changeVersion !== previous.changeVersion) return changeVersion > previous.changeVersion
    return changeKind === 'deleted'
  }

  private retainNewestChangeCursors(
    cursors: Map<string, ArkmeChatTimelineChangeCursor>,
    removedItemKeys: Set<string>,
  ): void {
    while (cursors.size > MAX_TIMELINE_CHANGE_CURSORS) {
      const oldestNonRemoved = [...cursors.keys()].find(key => !removedItemKeys.has(key))
      if (oldestNonRemoved === undefined) return
      cursors.delete(oldestNonRemoved)
    }
  }

  private retainChangeCursorsForKnownSources(): void {
    for (const sourceKey of this.changeCursorsBySource.keys()) {
      if (!this.sourceSnapshots.has(sourceKey)) this.changeCursorsBySource.delete(sourceKey)
    }
  }
}

export const arkmeChatTimelineDelta = new ArkmeChatTimelineDeltaStore()
