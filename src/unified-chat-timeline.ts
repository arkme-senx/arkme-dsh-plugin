import type { ArkmeConversationMemberJoinEvent, ArkmeConversationMemberJoinPerson, ArkmeInterwovenMention, ArkmeMemberEvent, ArkmeTimelineItem } from './types.js'

export const CHAT_TIMELINE_SOURCES = ['messages', 'interwoven', 'group_metadata', 'member_left', 'ai_polish', 'world_public', 'wechat_import', 'offline_context','team_membership', 'dingtalk_import'] as const
export type ArkmeTimelineSource = typeof CHAT_TIMELINE_SOURCES[number]
export type ArkmeTimelineMode = 'initial' | 'older' | 'newer' | 'around' | 'refresh'
export interface ArkmeUnifiedTimelineQuery {
  cacheOnly?: boolean
  /**
   * Online foreground SWR preview only: allows `team_delegation` `cacheOnly` reads to
   * return confirmed local SQLite windows immediately after local session/denial checks
   * while Host enforces single-flight async delegation revalidation and revokes/clears
   * immediately on failure. Always marks returned cache as `stale: true`.
   */
  optimisticDelegationPreview?: boolean
  /** Read a committed window containing this opaque event/row identity; cacheOnly only. */
  anchorId?: string
  /** Host completes all refresh pages before committing. Bounded by 2000 events / 4 MiB. */
  reconcile?: boolean
  /** Optional tail catch-up in the same reconcile transaction; never used for history reading. */
  newerCursor?: string
  mode?: ArkmeTimelineMode
  cursor?: string
  windowTokens?: string[]
  limit?: number
  messageRef?: string
  systemRef?: string
  contextRef?: string
  itemUid?: string
  recordOwnerUserId?: number | string
}
export interface ArkmeTimelineSourceStatus {
  source: ArkmeTimelineSource
  status: 'ready' | 'not_applicable' | 'gap'
  itemCount: number
}
export interface ArkmeTimelineEventOrder {
  /** Stable account-bound event identity, distinct from a Record identity. */
  eventId: string
  /** Host-issued locator for system rows supported by the around endpoint. */
  systemRef?: string
  source: ArkmeTimelineSource
  occurredAtMillis: number
  orderTie: string
  windowToken?: string
  contentStatus: 'available' | 'unavailable'
}
export type ArkmeTimelineMemberJoinEvent = ArkmeConversationMemberJoinEvent | {
  eventId: string
  action: 'join'
  occurredAtMillis: number
  invitees: ArkmeConversationMemberJoinPerson[]
  moderationWarning?: import('./types.js').ArkmeMemberJoinModerationWarning
}

export interface RecalledTimelineMessage {
  own: boolean
  timelineItemKey?: string
  snapshotRef?: string
  recalledByRole?: 'owner'
  governanceOperationId?: string
}
export type ArkmeUnifiedTimelineEvent = ArkmeTimelineEventOrder & (
  | { kind: 'message'; item: ArkmeTimelineItem }
  | { kind: 'moment'; item: ArkmeInterwovenMention }
  | { kind: 'member-event'; item: ArkmeMemberEvent }
  | { kind: 'member-join'; item: ArkmeTimelineMemberJoinEvent }
  | { kind: 'notice'; text: string; retryable?: true; hidden?: true; recallSender?: Pick<ArkmeTimelineItem, 'senderName' | 'memberRef' | 'isMe'>
    recall?: RecalledTimelineMessage; recallPolicy?: import('./conversation-recall.js').RecallPolicyEvent }
  | { kind: 'external'; title: string; text: string; dingtalk?: { bindingId: string; mid: string; senderName: string; senderSide: 'self' | 'peer' | 'neutral'; attachmentCount: number; dingtalkChatName: string } }
  | { kind: 'world-public'; recordRef: string; authorName: string; isOwn?: boolean; memberRef?: string }
  | { kind: 'offline-context'; entryRef: string; revision: string; title: string; summary: string }
)
export interface ArkmeUnifiedTimelineWindow {
  protocolVersion: 2
  recallPolicyV1?: true
  events: ArkmeUnifiedTimelineEvent[]
  sources: ArkmeTimelineSourceStatus[]
  complete: boolean
  windowTokens: string[]
  olderCursor?: string | undefined
  newerCursor?: string | undefined
  nextCursor?: string
  olderHasMore: boolean
  newerHasMore: boolean
  hasMore: boolean
}

/** Canonical DOM row identity (`data-arkme-conversation-row`) shared by render, anchor lookup, and viewport recovery. */
export function unifiedTimelineEventRowId(event: ArkmeUnifiedTimelineEvent): string {
  if (event.kind === 'message') return `message:${event.eventId}`
  if (event.kind === 'moment') return `moment:${event.item.momentId}`
  if (event.kind === 'notice' && event.recall) return `message:${event.eventId}`
  return event.eventId
}

/** Matches either the canonical rendered row identity or legacy message/recall item-key anchor identity. */
export function unifiedTimelineEventMatchesAnchorId(event: ArkmeUnifiedTimelineEvent, anchorId: string): boolean {
  if (unifiedTimelineEventRowId(event) === anchorId) return true
  if (event.kind === 'message' && event.item.timelineItemKey !== undefined && `message:${event.item.timelineItemKey}` === anchorId) return true
  if (event.kind === 'notice' && event.recall?.timelineItemKey !== undefined && `message:${event.recall.timelineItemKey}` === anchorId) return true
  return false
}

/** Reverse of the Chat owner's descending total order; never use locale collation. */
export function compareUnifiedTimelineEvents(a: ArkmeTimelineEventOrder, b: ArkmeTimelineEventOrder): number {
  if (a.occurredAtMillis !== b.occurredAtMillis) return a.occurredAtMillis - b.occurredAtMillis
  if (a.source !== b.source) return CHAT_TIMELINE_SOURCES.indexOf(b.source) - CHAT_TIMELINE_SOURCES.indexOf(a.source)
  const tie = a.orderTie < b.orderTie ? -1 : a.orderTie > b.orderTie ? 1 : 0
  return a.source === 'world_public' ? -tie : tie
}

/** Collapse adjacent consecutive owner-recalled placeholder notices into a single centered notice row. */
export function collapseConsecutiveOwnerRecallRows<T extends { kind: string; recall?: RecalledTimelineMessage | undefined }>(
  rows: readonly T[],
  canCollapseWithPrevious?: (previous: T, current: T) => boolean,
): T[] {
  if (rows.length < 2) return [...rows]
  const out: T[] = []
  for (const row of rows) {
    const isOwnerRecall = row.kind === 'notice' && row.recall?.recalledByRole === 'owner'
    const prev = out[out.length - 1]
    const prevIsOwnerRecall = prev !== undefined && prev.kind === 'notice' && prev.recall?.recalledByRole === 'owner'
    if (isOwnerRecall && prevIsOwnerRecall && (canCollapseWithPrevious === undefined || canCollapseWithPrevious(prev, row))) continue
    out.push(row)
  }
  return out
}

/** Merge only confirmed pages. A refresh's input is the entire completed covered window. */
export function mergeUnifiedTimelineWindow(
  previous: ArkmeUnifiedTimelineWindow | undefined,
  incoming: ArkmeUnifiedTimelineWindow,
  mode: ArkmeTimelineMode,
): ArkmeUnifiedTimelineWindow {
  const replace = mode === 'initial' || mode === 'around'
  const gap = new Set(incoming.sources.filter(s => s.status === 'gap').map(s => s.source))
  const retired = new Set(incoming.sources.filter(s => s.status === 'not_applicable').map(s => s.source))
  const retained = replace ? [] : (previous?.events ?? []).filter(event => !retired.has(event.source)
    && (mode !== 'refresh' || gap.has(event.source)))
  const events = new Map(retained.map(event => [event.eventId, event]))
  for (const event of incoming.events) events.set(event.eventId, event)
  return {
    ...incoming,
    events: [...events.values()].sort(compareUnifiedTimelineEvents),
    windowTokens: [...new Set([...(replace || mode === 'refresh' && gap.size === 0 ? [] : previous?.windowTokens ?? []), ...incoming.windowTokens])],
    ...(mode === 'refresh' && previous ? {
      olderCursor: previous.olderCursor, olderHasMore: previous.olderHasMore,
      newerCursor: previous.newerCursor, newerHasMore: previous.newerHasMore,
    } : mode === 'older' && previous ? { newerCursor: previous.newerCursor, newerHasMore: previous.newerHasMore }
      : mode === 'newer' && previous ? { olderCursor: previous.olderCursor, olderHasMore: previous.olderHasMore } : {}),
  }
}
