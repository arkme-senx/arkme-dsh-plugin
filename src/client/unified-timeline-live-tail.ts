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
  if (change.version !== 0 && (item.recordVersion ?? item.version ?? 0) > change.version) return item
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
  changes: ReadonlyMap<string, ChatSyncProjection['changes'][number]>,
  coverage?: { olderHasMore?: boolean; newerHasMore?: boolean },
): ArkmeTimelineItem[] {
  let minSeq = Number.POSITIVE_INFINITY
  let maxSeq = 0
  const presentKeys = new Set<string>()
  const next: ArkmeTimelineItem[] = []
  for (const raw of items) {
    const seq = raw.sequence ?? 0
    if (seq > 0) {
      if (seq < minSeq) minSeq = seq
      if (seq > maxSeq) maxSeq = seq
    }
    const projected = projectCommittedChatMessage(raw, changes)
    if (!projected) continue
    if (projected.timelineItemKey) presentKeys.add(projected.timelineItemKey)
    next.push(projected)
  }
  const olderHasMore = coverage?.olderHasMore ?? true
  const newerHasMore = coverage?.newerHasMore ?? false
  const hasRange = Number.isFinite(minSeq)
  const coversEmptyWindow = !hasRange && !olderHasMore && !newerHasMore
  for (const [itemKey, change] of changes) {
    if (next.length >= MAX_ACTIVE_TIMELINE_EVENTS) break
    const restored = change.item
    if (!restored || presentKeys.has(itemKey)) continue
    const seq = restored.sequence ?? 0
    if (seq <= 0) continue
    const withinCoverage = coversEmptyWindow
      || (hasRange && (!olderHasMore || seq >= minSeq) && (!newerHasMore || seq <= maxSeq))
    if (!withinCoverage) continue
    const insertAt = next.findIndex(existing => (existing.sequence ?? 0) > seq)
    next.splice(insertAt < 0 ? next.length : insertAt, 0, restored)
    presentKeys.add(itemKey)
  }
  return next
}

export function projectCommittedChatWindow(
  window: ArkmeUnifiedTimelineWindow,
  changes: ReadonlyMap<string, ChatSyncProjection['changes'][number]>,
): ArkmeUnifiedTimelineWindow {
  let changed = false
  let minSeq = Number.POSITIVE_INFINITY
  let maxSeq = 0
  const presentKeys = new Set<string>()
  const events = window.events.flatMap<ArkmeUnifiedTimelineWindow['events'][number]>(event => {
    if (event.kind !== 'message') return [event]
    const seq = event.item.sequence ?? 0
    if (seq > 0) {
      if (seq < minSeq) minSeq = seq
      if (seq > maxSeq) maxSeq = seq
    }
    const item = projectCommittedChatMessage(event.item, changes)
    if (item === event.item) {
      if (event.item.timelineItemKey) presentKeys.add(event.item.timelineItemKey)
      return [event]
    }
    changed = true
    if (!item) return []
    if (item.timelineItemKey) presentKeys.add(item.timelineItemKey)
    return [{ ...event, item, contentStatus: 'available' as const }]
  })
  // Re-insert restored bodies whose sequence falls inside this window's coverage (including empty/edge windows),
  // bounded by MAX_ACTIVE_TIMELINE_EVENTS so a large syncChanges map cannot bloat the mounted window.
  const hasRange = Number.isFinite(minSeq)
  const coversEmptyWindow = !hasRange && !window.olderHasMore && !window.newerHasMore
  for (const [itemKey, change] of changes) {
    if (events.length >= MAX_ACTIVE_TIMELINE_EVENTS) break
    const restored = change.item
    if (!restored || presentKeys.has(itemKey)) continue
    const seq = restored.sequence ?? 0
    if (seq <= 0) continue
    const withinCoverage = coversEmptyWindow
      || (hasRange && (!window.olderHasMore || seq >= minSeq) && (!window.newerHasMore || seq <= maxSeq))
    if (!withinCoverage) continue
    const restoredEvent: ArkmeUnifiedTimelineEvent = {
      kind: 'message',
      source: 'messages',
      eventId: restored.timelineEventId ?? `message:${restored.itemUid}`,
      occurredAtMillis: restored.sendAtMillis,
      orderTie: restored.timelineOrderTie ?? restored.itemUid,
      contentStatus: 'available',
      item: restored,
    }
    const insertAt = events.findIndex(existing => compareUnifiedTimelineEvents(restoredEvent, existing) < 0)
    events.splice(insertAt < 0 ? events.length : insertAt, 0, restoredEvent)
    presentKeys.add(itemKey)
    changed = true
  }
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
  reconcile(window: ArkmeUnifiedTimelineWindow, readRevision: number): ArkmeUnifiedTimelineWindow {
    const ids = new Set(window.events.filter(event => event.windowToken !== undefined).map(event => event.eventId))
    const frontier = window.complete && !window.newerHasMore
      ? Math.max(0, ...window.events.flatMap(event => event.kind === 'message' ? [event.item.sequence ?? 0] : [])) : 0
    for (const [id, entry] of this.pending) {
      if (ids.has(id) || entry.revision <= readRevision && (entry.item.sequence ?? Infinity) <= frontier) this.pending.delete(id)
    }
    return this.project(window)
  }

  remove(keys: ReadonlySet<string>): void {
    for (const [id, entry] of this.pending) if (keys.has(entry.item.timelineItemKey ?? '')) this.pending.delete(id)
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
