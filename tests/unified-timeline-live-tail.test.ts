import { describe, expect, it, vi } from 'vitest'
import { projectChatRecall, projectCommittedChatItems, projectCommittedChatMessage, projectCommittedChatWindow, removeUnifiedTimelineItems,
  UnifiedTimelineLiveTail, type ChatRecallNotice } from '../src/client/unified-timeline-live-tail.js'
import { ArkmeChatTimelineDeltaStore } from '../src/client/chat-directory-store.js'
import { ConversationReadAckQueue } from '../src/client/conversation-read-ack-queue.js'
import { CHAT_TIMELINE_SOURCES, mergeUnifiedTimelineWindow, type ArkmeUnifiedTimelineWindow } from '../src/unified-chat-timeline.js'
import type { ArkmeTimelineItem } from '../src/types.js'

const item = (sequence: number): ArkmeTimelineItem => ({ itemUid: `record-${sequence}`, timelineEventId: `event-${sequence}`,
  timelineItemKey: `relation-${sequence}`, timelineOrderTie: String(sequence).padStart(8, '0'), sequence,
  senderName: '同事', isMe: false, status: 1, sendAtMillis: sequence, title: '', textContent: `message ${sequence}` })
const window = (sequences: number[]): ArkmeUnifiedTimelineWindow => ({ protocolVersion: 2, complete: true,
  events: sequences.map(sequence => ({ eventId: item(sequence).timelineEventId!, kind: 'message', source: 'messages',
    occurredAtMillis: sequence, orderTie: item(sequence).timelineOrderTie!, contentStatus: 'available', item: item(sequence), windowToken: 'confirmed' })),
  sources: CHAT_TIMELINE_SOURCES.map(source => ({ source, status: 'ready', itemCount: 0 })),
  windowTokens: ['confirmed'], olderHasMore: true, newerHasMore: false, hasMore: true, olderCursor: 'older' })

it('keeps the recalled row in place when revocation arrives before the action result', () => {
  const base = window([1, 2, 3])
  const notice: ChatRecallNotice = {
    kind: 'notice', text: '', eventId: 'event-2', source: 'messages', occurredAtMillis: 2, orderTie: '00000002',
    contentStatus: 'available', recall: { own: false, timelineItemKey: 'relation-2' },
  }
  expect(projectChatRecall(base, notice, true)).toBe(base)
  const revoked = removeUnifiedTimelineItems(base, new Set(['relation-2']))
  const rows = [base.events[0], notice, base.events[2]]
  expect(projectChatRecall(revoked, notice, true).events).toEqual(rows)
  const confirmed = projectChatRecall(revoked, notice)
  expect(confirmed.events).toEqual(rows)
  expect(projectChatRecall(confirmed, notice)).toBe(confirmed)
})

describe('confirmed live tail', () => {
  it.each([2, 3])('recovers an existing image at version %s without advancing the sequence or replacing history', version => {
    const owner = new UnifiedTimelineLiveTail()
    const base = window([1, 2])
    const event = base.events[1]!
    if (event.kind !== 'message') throw new Error('expected message')
    event.item = { ...event.item, recordVersion: 2, mediaUnavailable: true, contentBlocks: [], messageActionsV2: true }
    const recovered = { ...item(2), recordVersion: version, contentBlocks: [{ kind: 'image' as const,
      fileAssetUid: 'image', mediaRef: 'opaque-media', fileName: 'photo.jpg', mimeType: 'image/jpeg', size: 100, sortOrder: 0 }] }
    const result = owner.receive(base, [recovered])
    expect(result.events[1]).toMatchObject({ item: { ...recovered, messageActionsV2: true } })
    expect(result.events[1]?.kind === 'message' && result.events[1].item.mediaUnavailable).not.toBe(true)
    expect(result.events[0]).toBe(base.events[0])
    expect(result.windowTokens).toBe(base.windowTokens)
    expect(result.olderCursor).toBe(base.olderCursor)
    expect(owner.hasPending).toBe(false)
    expect(owner.receive(result, [recovered])).toBe(result)
  })
  it.each(['older', 'unknown', 'deleted', 'other-occurrence'] as const)('does not recover cached media across %s boundaries', boundary => {
    const owner = new UnifiedTimelineLiveTail()
    const base = window([1])
    const event = base.events[0]!
    if (event.kind !== 'message') throw new Error('expected message')
    event.item = { ...event.item, recordVersion: 2, mediaUnavailable: true, status: boundary === 'deleted' ? 2 : 1 }
    const incoming = { ...item(1), recordVersion: boundary === 'older' ? 1 : boundary === 'unknown' ? 0 : 2,
      ...(boundary === 'other-occurrence' ? { timelineEventId: 'another-event', timelineItemKey: 'another-relation' } : {}), contentBlocks: [] }
    expect(owner.receive(base, [incoming])).toBe(base)
  })
  it('retains a recovered live attachment when an older in-flight page returns', () => {
    const owner = new UnifiedTimelineLiveTail()
    const base = window([1])
    const readRevision = owner.readRevision
    const live = owner.receive(base, [{ ...item(2), recordVersion: 1, mediaUnavailable: true }])
    const recovered = { ...item(2), recordVersion: 2, textContent: 'attachment ready' }
    owner.receive(live, [recovered])
    expect(owner.reconcile(base, readRevision).events.at(-1)).toMatchObject({ item: recovered })
  })
  it('displays every continuous arrival before an in-flight page, retaining identities and bounded coverage', () => {
    const owner = new UnifiedTimelineLiveTail()
    let live = window([1])
    const before = owner.readRevision
    for (let n = 2; n <= 101; n++) {
      live = owner.receive(live, [item(n)])
      expect(live.events.at(-1)?.eventId).toBe(`event-${n}`)
      expect(live.events).toHaveLength(n)
    }
    const raced = owner.reconcile(window([1]), before)
    expect(raced.events).toHaveLength(101)
    expect(raced.windowTokens).toEqual(['confirmed'])
    expect(raced.olderCursor).toBe('older')
    expect(owner.reconcile(window(Array.from({ length: 40 }, (_, i) => i + 62)), owner.readRevision).events).toHaveLength(40)
    expect(owner.hasPending).toBe(false)
  })
  it('falls back on gaps, unavailable content, partial sources and historical windows', () => {
    for (const base of [window([1]), { ...window([1]), complete: false }, { ...window([1]), newerHasMore: true }]) {
      const owner = new UnifiedTimelineLiveTail()
      expect(owner.receive(base, [item(3)])).toBe(base)
      expect(owner.receive(base, [{ ...item(2), status: 0 }])).toBe(base)
      expect(owner.receive(base, [{ ...item(2), timelineEventId: undefined }])).toBe(base)
      if (!base.complete || base.newerHasMore) expect(owner.receive(base, [item(2)])).toBe(base)
    }
  })
  it('requires sequence coverage or an explicit deletion to retire a delivered body', () => {
    const owner = new UnifiedTimelineLiveTail()
    owner.receive(window([1]), [item(2)])
    owner.remove(new Set(['relation-2']))
    expect(owner.reconcile(window([1]), 0).events).toHaveLength(1)
    owner.receive(window([1]), [item(2)])
    expect(owner.reconcile(window([1]), owner.readRevision).events).toHaveLength(2)
    expect(owner.reconcile(window([1, 3]), owner.readRevision).events).toHaveLength(2)
    expect(owner.hasPending).toBe(false)
  })
  it('does not infer deletion from partial or historical sequence frontiers', () => {
    for (const partial of [{ ...window([1, 3]), complete: false }, { ...window([1, 3]), newerHasMore: true }]) {
      const owner = new UnifiedTimelineLiveTail()
      owner.receive(window([1]), [item(2)])
      owner.reconcile(partial, owner.readRevision)
      expect(owner.hasPending).toBe(true)
      expect(owner.reconcile(window([1]), owner.readRevision).events.map(event => event.eventId)).toEqual(['event-1', 'event-2'])
    }
  })
  it('caps the active window and keeps same-record occurrences distinct', () => {
    const owner = new UnifiedTimelineLiveTail()
    const base = window(Array.from({ length: 1999 }, (_, i) => i + 1))
    const live = owner.receive(base, [{ ...item(2000), itemUid: 'record-1' }, item(2001)])
    expect(live.events).toHaveLength(2000)
    expect(live.events.at(-1)?.eventId).toBe('event-2000')
  })
  it('coalesces acknowledgements to one in flight plus the newest pending cursor', async () => {
    const queue = new ConversationReadAckQueue(0)
    const blocked = Promise.withResolvers<void>()
    const run = vi.fn(async (_sequence: number) => {})
    const first = queue.enqueue(1, async () => { await blocked.promise })
    await Promise.resolve()
    for (let n = 2; n <= 101; n++) queue.enqueue(n, async () => { await run(n) })
    expect(run).not.toHaveBeenCalled()
    blocked.resolve()
    await first
    expect(run).toHaveBeenCalledExactlyOnceWith(101)
  })
})


it('bounds acknowledgement starts and flushes only the latest observed cursor on leaving', async () => {
  vi.useFakeTimers()
  try {
    const queue = new ConversationReadAckQueue()
    const calls: number[] = []
    const enqueue = (n: number) => queue.enqueue(n, async () => { calls.push(n) })
    await enqueue(1)
    for (let n = 2; n <= 101; n++) {
      void enqueue(n)
      await vi.advanceTimersByTimeAsync(5)
    }
    expect(calls).toEqual([1])
    await vi.advanceTimersByTimeAsync(500)
    expect(calls).toEqual([1, 101])
    const last = enqueue(102)
    await vi.advanceTimersByTimeAsync(10)
    expect(calls).toEqual([1, 101])
    queue.close()
    await last
    expect(calls).toEqual([1, 101, 102])
    expect(vi.getTimerCount()).toBe(0)
  } finally { vi.useRealTimers() }
})

it('projects committed edits and removals in a historical window without changing its coverage', () => {
  const history = { ...window([5, 6, 7]), newerHasMore: true }
  const changes = new Map([
    ['relation-5', { itemKey: 'relation-5', revision: 10, version: 2, item: { ...item(5), recordVersion: 2, textContent: 'edited' } }],
    ['relation-6', { itemKey: 'relation-6', revision: 11, version: 0 }],
  ])
  const projected = projectCommittedChatWindow(history, changes)
  expect(projected.events).toMatchObject([{ eventId: 'event-5', item: { sequence: 5, textContent: 'edited' } }, { eventId: 'event-7' }])
  expect(projected).toMatchObject({ newerHasMore: true, windowTokens: ['confirmed'], olderCursor: 'older' })
  expect(projectCommittedChatWindow(history, changes).events).toEqual(projected.events)
})

it('requires a fresh canonical access decision before a synced body replaces a protected message', () => {
  const blocked = { ...item(5), status: 0, quickNoteDetailsSupported: false, textContent: '此消息受隐私保护' }
  const stale = { ...item(5), recordVersion: 7, textContent: 'previously readable body' }
  const changes = new Map([['relation-5', { itemKey: 'relation-5', revision: 10, version: 7, item: stale }]])
  expect(projectCommittedChatMessage(blocked, changes)).toBe(blocked)
  const canonical = window([5])
  canonical.events[0] = { ...canonical.events[0]!, kind: 'message', contentStatus: 'unavailable', item: blocked }
  expect(projectCommittedChatWindow(canonical, changes)).toBe(canonical)
  expect(projectCommittedChatMessage(blocked, new Map([['relation-5', { itemKey: 'relation-5', revision: 11, version: 0 }]]))).toBeUndefined()
  expect(projectCommittedChatMessage(item(5), changes)?.textContent).toBe('previously readable body')
})

it('preserves the confirmed recall capability when a synced body replaces the same message', () => {
  const canonical = { ...item(5), isMe: true, messageActionRef: 'confirmed-ref', messageActionsV2: true }
  const synced = { ...item(5), isMe: true, messageActionRef: 'synced-ref', recordVersion: 2 }
  const change = { itemKey: 'relation-5', revision: 10, version: 2, item: synced }
  const changes = new Map([['relation-5', change]])
  const projected = projectCommittedChatMessage(canonical, changes)!
  expect(projected).toMatchObject({ messageActionsV2: true, messageActionRef: 'synced-ref', recordVersion: 2 })
  expect(projectCommittedChatMessage(projected, changes)).toBe(projected)
  expect(projectCommittedChatMessage(canonical, new Map([['relation-5', { ...change, item: undefined }]]))).toBeUndefined()
  expect(projectCommittedChatMessage(canonical, new Map([['relation-5', { ...change, item: { ...synced, messageActionsV2: false } }]])))
    .toMatchObject({ messageActionsV2: false })
})

it('keeps an entire manifest page of removals available to a mounted window', () => {
  const store = new ArkmeChatTimelineDeltaStore()
  store.applySyncProjections([{ sourceKey: 'chat', changes: Array.from({ length: 1000 }, (_, i) => ({
    itemKey: `relation-${i + 1}`, revision: i + 1, version: 1,
  })) }])
  const changes = store.getSnapshotForSource('chat').syncChanges!
  expect(projectCommittedChatWindow(window([1, 1000, 1001]), changes).events.map(row => row.eventId)).toEqual(['event-1001'])
})

it('stabilizes committed projections with inherited capabilities across repeated layout commits', () => {
  const history = window([5])
  const event = history.events[0]!
  if (event.kind !== 'message') throw new Error('expected message fixture')
  event.item = { ...event.item, messageActionsV2: true }
  const synced = { ...item(5), recordVersion: 2, textContent: 'edited' }
  const changes = new Map([['relation-5', { itemKey: 'relation-5', revision: 10, version: 2, item: synced }]])
  const projected = projectCommittedChatWindow(history, changes)
  expect(projected.events[0]).toMatchObject({ item: { textContent: 'edited', messageActionsV2: true } })
  expect(projectCommittedChatWindow(projected, changes)).toBe(projected)
  expect(synced).not.toHaveProperty('messageActionsV2')
  const next = { ...synced, recordVersion: 3, textContent: 'edited again' }
  changes.set('relation-5', { itemKey: 'relation-5', revision: 11, version: 3, item: next })
  const updated = projectCommittedChatWindow(projected, changes)
  expect(updated.events[0]).toMatchObject({ item: { textContent: 'edited again', recordVersion: 3, messageActionsV2: true } })
  expect(projectCommittedChatWindow(updated, changes)).toBe(updated)
})

it('does not clear pending live-tail messages when a merged newer response is complete and empty (R5-001a)', () => {
  const owner = new UnifiedTimelineLiveTail()
  const base = window([1, 2])
  const projected = owner.receive(base, [item(3)])
  expect(owner.hasPending).toBe(true)
  expect(projected.events.map(e => e.eventId)).toEqual(['event-1', 'event-2', 'event-3'])

  const readRev = owner.readRevision
  // Server returns a complete empty newer page while event-3 has not yet been indexed.
  const emptyNewerPage: ArkmeUnifiedTimelineWindow = {
    ...window([]),
    windowTokens: ['tok-empty-newer'],
    olderHasMore: true,
    newerHasMore: false,
    newerCursor: 'after-2',
  }
  const merged = mergeUnifiedTimelineWindow(projected, emptyNewerPage, 'newer')
  const reconciled = owner.reconcile(merged, readRev, emptyNewerPage)
  expect(owner.hasPending).toBe(true)
  expect(reconciled.events.map(e => e.eventId)).toEqual(['event-1', 'event-2', 'event-3'])

  // Once a subsequent authoritative newer page confirms event-3, pending clears cleanly.
  const confirmedPage: ArkmeUnifiedTimelineWindow = {
    ...window([3]),
    windowTokens: ['tok-confirmed-3'],
    olderHasMore: true,
    newerHasMore: false,
    newerCursor: 'after-3',
  }
  const mergedConfirmed = mergeUnifiedTimelineWindow(reconciled, confirmedPage, 'newer')
  const finalWindow = owner.reconcile(mergedConfirmed, readRev, confirmedPage)
  expect(owner.hasPending).toBe(false)
  expect(finalWindow.events.map(e => e.eventId)).toEqual(['event-1', 'event-2', 'event-3'])
})

it('retires a pending live-tail message when an authoritative recall notice arrives for its timelineItemKey', () => {
  const owner = new UnifiedTimelineLiveTail()
  owner.receive(window([1, 2]), [item(3)])
  expect(owner.hasPending).toBe(true)

  const recallNotice: ChatRecallNotice = {
    kind: 'notice',
    text: '对方撤回了一条消息',
    eventId: 'recall-3',
    source: 'messages',
    occurredAtMillis: 3,
    orderTie: '00000003',
    windowToken: 'confirmed',
    contentStatus: 'available',
    recall: { own: false, timelineItemKey: 'relation-3' },
  }
  const recalledWindow: ArkmeUnifiedTimelineWindow = {
    ...window([1, 2]),
    events: [...window([1, 2]).events, recallNotice],
  }
  const afterRecall = owner.reconcile(recalledWindow, owner.readRevision, recalledWindow)
  expect(owner.hasPending).toBe(false)
  expect(afterRecall.events.some(e => e.eventId === 'event-3')).toBe(false)
  expect(afterRecall.events.some(e => e.eventId === 'recall-3')).toBe(true)
})

it('prevents zero-version synced bodies from overwriting newer items while keeping tombstones unconditional', () => {
  const newer = { ...item(5), recordVersion: 3, textContent: '最新正文', messageActionsV2: true }
  const staleBody = { ...item(5), recordVersion: 1, textContent: '旧正文' }
  const staleChange = new Map([['relation-5', { itemKey: 'relation-5', revision: 12, version: 0, item: staleBody }]])
  expect(projectCommittedChatMessage(newer, staleChange)).toBe(newer)

  const sameOrNewerBody = { ...item(5), recordVersion: 3, textContent: '同版本同步正文' }
  const matchingChange = new Map([['relation-5', { itemKey: 'relation-5', revision: 13, version: 0, item: sameOrNewerBody }]])
  expect(projectCommittedChatMessage(newer, matchingChange)).toMatchObject({
    textContent: '同版本同步正文',
    messageActionsV2: true,
  })

  const tombstone = new Map([['relation-5', { itemKey: 'relation-5', revision: 14, version: 0 }]])
  expect(projectCommittedChatMessage(newer, tombstone)).toBeUndefined()
})

it('preserves array and window identity when committed sync changes do not affect mounted rows', () => {
  const baseItems = [item(1), item(2)]
  const baseWindow = window([1, 2])
  const unrelatedChanges = new Map([
    ['relation-999', { itemKey: 'relation-999', revision: 1, version: 2, item: item(999) }],
  ])
  expect(projectCommittedChatItems(baseItems, unrelatedChanges)).toBe(baseItems)
  expect(projectCommittedChatItems(baseItems, undefined, new Set(['relation-999']))).toBe(baseItems)
  expect(projectCommittedChatWindow(baseWindow, unrelatedChanges)).toBe(baseWindow)
  expect(projectCommittedChatWindow(baseWindow, undefined, new Set(['relation-999']))).toBe(baseWindow)
})

it('prunes pending live tail rows with versioned tombstone rules instead of clearing newer versions', () => {
  const owner = new UnifiedTimelineLiveTail()
  const v3 = { ...item(21), recordVersion: 3, version: 3, textContent: '新版正文 v3' }
  owner.receive(window([20]), [v3])
  expect(owner.hasPending).toBe(true)

  // Stale v2 tombstone must NOT evict v3 pending item.
  const staleTombstone = new Map([['relation-21', { itemKey: 'relation-21', revision: 10, version: 2 }]])
  owner.pruneCommitted(staleTombstone)
  expect(owner.hasPending).toBe(true)
  const partialWindow: ArkmeUnifiedTimelineWindow = {
    ...window([20]),
    sources: [{ source: 'messages', status: 'ready' }, { source: 'interwoven', status: 'gap' }],
  }
  expect(owner.reconcile(partialWindow, owner.readRevision).events.map(event => event.eventId)).toEqual(['event-20', 'event-21'])

  // Zero-version personal deletion tombstone MUST evict v3 pending item.
  const personalDelete = new Map([['relation-21', { itemKey: 'relation-21', revision: 11, version: 0 }]])
  owner.pruneCommitted(personalDelete)
  expect(owner.hasPending).toBe(false)
})

it('suppresses unkeyed local receipts when merged against raw canonical rows prior to tombstone projection', async () => {
  const { ArkmeConversationMessageMergeOwner } = await import('../src/client/conversation-message-merge.js')
  const mergeOwner = new ArkmeConversationMessageMergeOwner()
  const sourceKey = 'chat:r1-002-receipt'
  const optimistic = {
    ...item(10),
    itemUid: 'local-1',
    timelineEventId: undefined,
    timelineItemKey: undefined,
    timelineOrderTie: undefined,
    textContent: '待删除的本地回执',
    status: 0,
  }
  const started = mergeOwner.begin(sourceKey, optimistic, '00000010')
  // Confirmed receipt without timelineItemKey (matching real send receipt shape).
  mergeOwner.confirm(sourceKey, 'local-1', {
    itemUid: 'shared-uid-1',
    sequence: 10,
    sendAtMillis: 10_000,
    status: 1,
  }, started, [started])

  const rawDeleted = {
    ...item(10),
    itemUid: 'shared-uid-1',
    timelineItemKey: 'rel-deleted-10',
    timelineOrderTie: '00000010',
    textContent: '已被他端个人删除',
  }
  const rawForwarded = {
    ...item(11),
    itemUid: 'shared-uid-1',
    timelineItemKey: 'rel-forwarded-11',
    timelineOrderTie: '00000011',
    textContent: '同 UID 另一条转发关系',
  }
  const changes = new Map([['rel-deleted-10', { itemKey: 'rel-deleted-10', revision: 20, version: 0 }]])
  const merged = mergeOwner.merge(sourceKey, [rawDeleted, rawForwarded], 10_001)
  const projected = projectCommittedChatItems(merged, changes)
  expect(projected.map(row => row.timelineItemKey)).toEqual(['rel-forwarded-11'])
  expect(projected.some(row => row.textContent === '待删除的本地回执')).toBe(false)

  // Subsequent refresh omitting rawDeleted must still suppress the now-keyed receipt.
  const nextMerged = mergeOwner.merge(sourceKey, [rawForwarded], 10_002)
  const nextProjected = projectCommittedChatItems(nextMerged, changes)
  expect(nextProjected.map(row => row.timelineItemKey)).toEqual(['rel-forwarded-11'])
})
