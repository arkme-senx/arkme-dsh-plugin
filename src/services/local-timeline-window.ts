import { compareUnifiedTimelineEvents, type ArkmeUnifiedTimelineEvent } from '../unified-chat-timeline.js'
import type { ChatSyncDisplayEdge, ChatSyncLocalPage } from '../chat-message-sync.js'
import type { ArkmeTimelinePage } from '../types.js'

/** A bookmark in each of two independently committed sources. Sealed for this account and chat. */
export interface LocalWindowBookmark {
  windowRevision: number
  bodyBefore: true | false | ChatSyncDisplayEdge
  windowEdge?: string
}

export function mergeLocalTimelinePage(
  base: ArkmeTimelinePage, bodies: ChatSyncLocalPage | undefined, limit: number,
  bookmark: LocalWindowBookmark, seal: (bookmark: LocalWindowBookmark) => string,
): ArkmeTimelinePage | undefined {
  const window = base.unified
  if (!window || base.cache?.revision !== bookmark.windowRevision) return undefined
  // SQLite excludes identities owned by this window from the body page. Keep
  // the canonical structured row (including recalls) for overlapping identities.
  let windowIndex = bookmark.windowEdge === undefined ? window.events.length : window.events.findIndex(event => event.eventId === bookmark.windowEdge)
  if (windowIndex < 0) return undefined
  const messages = bodies?.events ?? []
  let messageIndex = messages.length, bodyBefore = bookmark.bodyBefore, windowEdge = bookmark.windowEdge
  let bytes = 0
  const selected: ArkmeUnifiedTimelineEvent[] = []
  while (selected.length < limit && (windowIndex || messageIndex)) {
    // A byte-limited body page can be shorter than the requested limit. Its
    // next body must be compared before advancing any further into the window.
    if (!messageIndex && bodies?.before !== undefined) break
    const structure = window.events[windowIndex - 1], body = messages[messageIndex - 1]
    const useWindow = structure && (!body || compareUnifiedTimelineEvents(structure, body) >= 0)
    const event = useWindow ? structure : body!
    bytes += Buffer.byteLength(JSON.stringify(event))
    if (selected.length && bytes > 4 * 1024 * 1024) break
    if (useWindow) {
      windowIndex--
      windowEdge = event.eventId
    } else {
      messageIndex--
      bodyBefore = [event.occurredAtMillis, event.orderTie, event.eventId]
    }
    selected.push(event)
  }
  if (!selected.length) return undefined
  if (!messageIndex && bodies?.before === undefined) bodyBefore = false
  const cursor = windowIndex || messageIndex || bodies?.before !== undefined
    ? seal({ windowRevision: bookmark.windowRevision, bodyBefore, ...(windowEdge ? { windowEdge } : {}) })
    : window.olderHasMore ? window.olderCursor : undefined
  const events = selected.reverse().sort(compareUnifiedTimelineEvents)
  const sources = window.sources.map(source => ({ ...source, status: source.status === 'not_applicable' ? 'not_applicable' as const : 'gap' as const,
    itemCount: events.filter(event => event.source === source.source).length }))
  return {
    source: base.source, items: events.flatMap(event => event.kind === 'message' ? [event.item] : []),
    cache: { origin: 'local', persistence: 'committed', stale: true, revision: Math.max(bookmark.windowRevision, bodies?.revision ?? 0) },
    unified: { protocolVersion: 2, ...(window.recallPolicyV1 ? { recallPolicyV1: true } : {}), events, sources, complete: false, windowTokens: [],
      olderHasMore: Boolean(cursor), hasMore: Boolean(cursor), newerHasMore: false, ...(cursor ? { olderCursor: cursor, nextCursor: cursor } : {}) },
    hasMore: Boolean(cursor), ...(cursor ? { nextCursor: { unified: { mode: 'older', cacheOnly: true, cursor } } } : {}),
  }
}
