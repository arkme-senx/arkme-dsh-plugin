import type { ChatSyncProjection } from '../chat-message-sync.js'
import type { ArkmeTimelineItem } from '../types.js'
import { compareUnifiedTimelineEvents, type ArkmeUnifiedTimelineEvent, type ArkmeUnifiedTimelineWindow } from '../unified-chat-timeline.js'
import { MAX_ACTIVE_TIMELINE_EVENTS } from './unified-timeline-window.js'

/** Revocations apply to visible canonical rows as well as the uncommitted tail. */
export function removeUnifiedTimelineItems(window: ArkmeUnifiedTimelineWindow, keys: ReadonlySet<string>): ArkmeUnifiedTimelineWindow {
  if (!keys.size) return window
  const events = window.events.filter(event => event.kind !== 'message' || !keys.has(event.item.timelineItemKey ?? ''))
  return events.length === window.events.length ? window : { ...window, events }
}

export type ChatRecallNotice = Extract<ArkmeUnifiedTimelineEvent, { kind: 'notice' }>

/** Replace a mounted occurrence even if a revocation has already removed its body. */
export function projectChatRecall(window: ArkmeUnifiedTimelineWindow, notice: ChatRecallNotice,
  keepLiveMessage = false): ArkmeUnifiedTimelineWindow {
  const key = notice.recall?.timelineItemKey
  if (!key || window.events.some(event => event.kind === 'notice' && event.recall?.timelineItemKey === key)) return window
  const index = window.events.findIndex(event => event.kind === 'message' && event.item.timelineItemKey === key)
  if (index >= 0 && keepLiveMessage) return window
  const events = [...window.events]
  if (index >= 0) events[index] = notice
  else {
    const after = events.findIndex(event => compareUnifiedTimelineEvents(notice, event) < 0)
    events.splice(after < 0 ? events.length : after, 0, notice)
  }
  return { ...window, events }
}

// A committed body may omit capabilities confirmed by the canonical read.
// Reuse its augmented projection so committing it back to React state reaches
// a fixed point instead of producing another object on every layout pass.
const committedBodiesWithConfirmedActions = new WeakMap<ArkmeTimelineItem, ArkmeTimelineItem>()

export function projectCommittedChatMessage(
  item: ArkmeTimelineItem,
  changes: ReadonlyMap<string, ChatSyncProjection['changes'][number]>,
): ArkmeTimelineItem | undefined {
  const change = item.timelineItemKey ? changes.get(item.timelineItemKey) : undefined
  if (!change) return item
  // A canonical access restriction must be cleared by a fresh authorized timeline read.
  if (change.item && item.status === 0 && item.quickNoteDetailsSupported === false) return item
  const changeVersion = change.version !== 0
    ? change.version
    : (change.item ? (change.item.recordVersion ?? change.item.version ?? 0) : 0)
  if (changeVersion !== 0 && (item.recordVersion ?? item.version ?? 0) > changeVersion) return item
  if (change.item && change.item.messageActionsV2 === undefined && item.messageActionsV2 === true) {
    let projected = committedBodiesWithConfirmedActions.get(change.item)
    if (projected === undefined) {
      projected = { ...change.item, messageActionsV2: true }
      committedBodiesWithConfirmedActions.set(change.item, projected)
    }
    return projected
  }
  return change.item
}

export function projectCommittedChatItems(
  items: readonly ArkmeTimelineItem[],
  changes?: ReadonlyMap<string, ChatSyncProjection['changes'][number]>,
  removedItemKeys?: ReadonlySet<string>,
): ArkmeTimelineItem[] {
  if (!changes?.size && !removedItemKeys?.size) return items as ArkmeTimelineItem[]
  let changed = false
  const next: ArkmeTimelineItem[] = []
  for (const raw of items) {
    if (removedItemKeys?.size && raw.timelineItemKey && removedItemKeys.has(raw.timelineItemKey)) {
      changed = true
      continue
    }
    const projected = changes?.size ? projectCommittedChatMessage(raw, changes) : raw
    if (projected !== raw) changed = true
    if (!projected) continue
    next.push(projected)
  }
  return changed ? next : items as ArkmeTimelineItem[]
}

export function projectCommittedChatWindow(
  window: ArkmeUnifiedTimelineWindow,
  changes?: ReadonlyMap<string, ChatSyncProjection['changes'][number]>,
  removedItemKeys?: ReadonlySet<string>,
): ArkmeUnifiedTimelineWindow {
  if (!changes?.size && !removedItemKeys?.size) return window
  let changed = false
  const events = window.events.flatMap<ArkmeUnifiedTimelineWindow['events'][number]>(event => {
    if (event.kind !== 'message') return [event]
    if (removedItemKeys?.size && event.item.timelineItemKey && removedItemKeys.has(event.item.timelineItemKey)) {
      changed = true
      return []
    }
    const item = changes?.size ? projectCommittedChatMessage(event.item, changes) : event.item
    if (item === event.item) return [event]
    changed = true
    if (!item) return []
    return [{ ...event, item, contentStatus: 'available' as const }]
  })
  return changed ? { ...window, events } : window
}

/** Mounted-conversation overlay, never a durable window or a pagination owner. */
export class UnifiedTimelineLiveTail {
  private revision = 0
  private readonly pending = new Map<string, { revision: number; item: ArkmeTimelineItem }>()

  clear(): void { this.pending.clear() }

  get readRevision(): number { return this.revision }
  get hasPending(): boolean { return this.pending.size > 0 }

  receive(window: ArkmeUnifiedTimelineWindow, items: readonly ArkmeTimelineItem[], options?: { allowAuxiliaryGap?: boolean }): ArkmeUnifiedTimelineWindow {
    // Attachment completion edits an existing occurrence without advancing its sequence.
    const visible = new Map(window.events.flatMap(event => event.kind === 'message' ? [[event.eventId, event.item] as const] : []))
    const changes = new Map<string, ChatSyncProjection['changes'][number]>()
    for (const item of items) {
      const previous = visible.get(item.timelineEventId ?? '')
      const version = item.recordVersion ?? item.version ?? 0
      const previousVersion = previous?.recordVersion ?? previous?.version ?? 0
      if (!previous || previous.status !== 1 || item.status !== 1 || previous.itemUid !== item.itemUid
        || !item.timelineItemKey || previous.timelineItemKey !== item.timelineItemKey || version <= 0 || previousVersion <= 0) continue
      if (version > previousVersion || version === previousVersion && previous.mediaUnavailable === true
        && item.mediaUnavailable !== true && (item.contentBlocks?.length ?? 0) > 0) {
        changes.set(item.timelineItemKey, { itemKey: item.timelineItemKey, revision: 0, version, item })
        if (this.pending.has(item.timelineEventId!)) this.pending.set(item.timelineEventId!, { revision: ++this.revision, item })
      }
    }
    if (changes.size) window = projectCommittedChatWindow(window, changes)
    const frontierReady = !window.newerHasMore && (window.complete
      || (options?.allowAuxiliaryGap === true && window.windowTokens.length > 0
        && window.sources.some(source => source.source === 'messages' && source.status === 'ready')))
    if (!frontierReady) return window
    const messages = window.events.flatMap(event => event.kind === 'message' ? [event.item] : [])
    let sequence = Math.max(0, ...messages.map(item => item.sequence ?? 0))
    // Without a confirmed frontier we cannot prove that a tail is gap-free.
    if (!sequence) return window
    const ids = new Set(window.events.map(event => event.eventId))
    let accepted = 0
    for (const item of [...items].sort((a, b) => (a.sequence ?? 0) - (b.sequence ?? 0))) {
      if ((item.sequence ?? 0) <= sequence) continue
      if (item.sequence !== sequence + 1 || item.status !== 1 || !item.timelineEventId || !item.timelineOrderTie) break
      if (ids.size + accepted >= MAX_ACTIVE_TIMELINE_EVENTS || this.pending.size >= MAX_ACTIVE_TIMELINE_EVENTS) break
      sequence = item.sequence
      if (ids.has(item.timelineEventId)) continue
      this.pending.set(item.timelineEventId, { revision: ++this.revision, item })
      accepted++
    }
    return accepted ? this.project(window) : window
  }

  /** Request order is not coverage: a completed read may still lag a delivered body. */
  reconcile(
    window: ArkmeUnifiedTimelineWindow,
    readRevision: number,
    authoritativePage?: ArkmeUnifiedTimelineWindow,
  ): ArkmeUnifiedTimelineWindow {
    const pageIds = new Set(authoritativePage?.events.map(event => event.eventId) ?? [])
    const ids = new Set([
      ...window.events.filter(event => event.windowToken !== undefined).map(event => event.eventId),
      ...pageIds,
    ])
    const authoritativeEvents = [
      ...window.events.filter(event => !this.pending.has(event.eventId) || ids.has(event.eventId)),
      ...(authoritativePage?.events ?? []),
    ]
    const recalledKeys = new Set(
      authoritativeEvents.flatMap(event =>
        event.kind === 'notice' && event.recall?.timelineItemKey ? [event.recall.timelineItemKey] : []),
    )
    const frontier = window.complete && !window.newerHasMore
      ? Math.max(0, ...authoritativeEvents.flatMap(event => event.kind === 'message' ? [event.item.sequence ?? 0] : [])) : 0
    for (const [id, entry] of this.pending) {
      const explicitlyConfirmed = ids.has(id)
        || (entry.item.timelineItemKey !== undefined && recalledKeys.has(entry.item.timelineItemKey))
      if (explicitlyConfirmed || entry.revision <= readRevision && (entry.item.sequence ?? Infinity) <= frontier) {
        this.pending.delete(id)
      }
    }
    return this.project(window)
  }

  remove(keys: ReadonlySet<string>): void {
    for (const [id, entry] of this.pending) if (keys.has(entry.item.timelineItemKey ?? '')) this.pending.delete(id)
  }

  /** Prune pending tail rows using the exact same versioned projection rule as visible rows. */
  pruneCommitted(
    changes?: ReadonlyMap<string, ChatSyncProjection['changes'][number]>,
    removedKeys?: ReadonlySet<string>,
  ): void {
    if (!changes?.size && !removedKeys?.size) return
    for (const [id, entry] of this.pending) {
      if (removedKeys?.size && removedKeys.has(entry.item.timelineItemKey ?? '')) {
        this.pending.delete(id)
        continue
      }
      if (changes?.size && !projectCommittedChatMessage(entry.item, changes)) {
        this.pending.delete(id)
      }
    }
  }

  private project(window: ArkmeUnifiedTimelineWindow): ArkmeUnifiedTimelineWindow {
    if (!this.pending.size || window.newerHasMore) return window
    const events = new Map(window.events.map(event => [event.eventId, event]))
    for (const [id, { item }] of this.pending) {
      if (events.has(id) || events.size >= MAX_ACTIVE_TIMELINE_EVENTS) continue
      events.set(id, { kind: 'message', source: 'messages', eventId: id, occurredAtMillis: item.sendAtMillis,
        orderTie: item.timelineOrderTie!, contentStatus: 'available', item })
    }
    return events.size === window.events.length ? window : { ...window, events: [...events.values()].sort(compareUnifiedTimelineEvents) }
  }
}
