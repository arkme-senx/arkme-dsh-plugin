import { describe, expect, it, vi } from 'vitest'
import { ArkmeClientError } from '../src/client/api.js'
import { readConversationAdjacentPage, readConversationTimelineEntry, readConversationTimelineWindow } from '../src/client/conversation-timeline-refresh.js'
import type { ArkmeConversationTimelineSnapshot } from '../src/client/conversation-memory-cache.js'
import type { ArkmeSourceItem, ArkmeTimelineItem, ArkmeTimelinePage } from '../src/types.js'

const source: ArkmeSourceItem = { sourceRef: 'source', kind: 'private_chat', displayName: 'test', activeAtMillis: 0, unreadCount: 0 }
const record = (sequence: number): ArkmeTimelineItem => ({ itemUid: `r${sequence}`, sequence,
  sendAtMillis: sequence, title: '', textContent: '', status: 1, isMe: true, senderName: '我', version: 1 })
const window = (items: ArkmeTimelineItem[], mode: 'latest' | 'around' = 'latest'): ArkmeConversationTimelineSnapshot => ({
  items, mode, aiPolishNotices: [], hasMore: true, nextCursor: { beforeSequence: 1 },
})
const page = (items: ArkmeTimelineItem[], next?: number): ArkmeTimelinePage => ({ source, items,
  hasMore: next !== undefined, ...(next === undefined ? {} : { nextCursor: { beforeSequence: next } }) })

describe('refresh the loaded conversation window', () => {
  it('refreshes the latest window through all loaded history, including new arrivals but not older pages', async () => {
    const snapshot = window([record(1), record(20), record(80)])
    const read = vi.fn().mockResolvedValueOnce(page([record(99), record(80)], 60))
      .mockResolvedValueOnce(page([record(20)], 10)).mockResolvedValueOnce(page([record(1), record(0)], 1))
    const refreshed = await readConversationTimelineWindow(snapshot, read, new AbortController().signal)
    expect(refreshed.items.map(item => item.itemUid)).toEqual(['r99', 'r80', 'r20', 'r1'])
    expect(read.mock.calls).toEqual([[undefined], [{ beforeSequence: 60 }], [{ beforeSequence: 10 }]])
    expect(snapshot.items.map(item => item.itemUid)).toEqual(['r1', 'r20', 'r80'])
  })

  it('starts an around window at its upper sequence and does not fetch the latest page', async () => {
    const read = vi.fn().mockResolvedValue(page([record(12), record(10), record(9)], 9))
    const refreshed = await readConversationTimelineWindow(window([record(10), record(12)], 'around'), read, new AbortController().signal)
    expect(read).toHaveBeenCalledExactlyOnceWith({ beforeSequence: 13 })
    expect(refreshed.items.map(item => item.itemUid)).toEqual(['r12', 'r10'])
  })

  it('stops beyond a deleted oldest record and does not restore it from the old snapshot', async () => {
    const read = vi.fn().mockResolvedValue(page([record(12), record(9)], 9))
    const refreshed = await readConversationTimelineWindow(window([record(10), record(12)]), read, new AbortController().signal)
    expect(refreshed.items.map(item => item.itemUid)).toEqual(['r12'])
    expect(read).toHaveBeenCalledTimes(1)
  })

  it('refreshes the saved around range after all visible rows were removed', async () => {
    const snapshot = { ...window([], 'around'), aroundSequenceRange: { minimumSequence: 10, maximumSequence: 120 } }
    const read = vi.fn().mockResolvedValueOnce(page([record(120)], 110))
      .mockResolvedValueOnce(page([record(10), record(9)], 9))
    const refreshed = await readConversationTimelineWindow(snapshot, read, new AbortController().signal)
    expect(refreshed.items.map(item => item.itemUid)).toEqual(['r120', 'r10'])
    expect(read.mock.calls).toEqual([[{ beforeSequence: 121 }], [{ beforeSequence: 110 }]])
  })

  it.each([undefined, 100])('does not expand an around range for a locally sent item: %s', async sequence => {
    const snapshot = { ...window([record(10), record(12), { ...record(100), sequence }], 'around'),
      aroundSequenceRange: { minimumSequence: 10, maximumSequence: 12 } }
    const read = vi.fn().mockResolvedValue(page([record(50), record(12), record(10), record(9)], 9))
    const refreshed = await readConversationTimelineWindow(snapshot, read, new AbortController().signal)
    expect(read).toHaveBeenCalledExactlyOnceWith({ beforeSequence: 13 })
    expect(refreshed.items.map(item => item.itemUid)).toEqual(['r12', 'r10'])
  })

  it('does not use an unsent item to select the chat pagination contract', async () => {
    const snapshot = window([record(10), record(12), { ...record(100), status: 0, sequence: undefined, sendAtMillis: 1 }])
    const read = vi.fn().mockResolvedValue(page([record(12), record(9)], 9))
    const refreshed = await readConversationTimelineWindow(snapshot, read, new AbortController().signal)
    expect(refreshed.items.map(item => item.itemUid)).toEqual(['r12'])
    expect(read).toHaveBeenCalledTimes(1)
  })

  it('uses the record UID to stop and filter when a same-timestamp boundary was deleted', async () => {
    const records = [1, 2, 3].map(value => ({ ...record(value), sequence: undefined, sendAtMillis: 10 }))
    const read = vi.fn().mockResolvedValue({ source, items: [records[0], records[2]], hasMore: true,
      nextCursor: { sendAtMillis: 10, itemUid: 'r1' } })
    const refreshed = await readConversationTimelineWindow(window(records.slice(1)), read, new AbortController().signal)
    expect(refreshed.items.map(item => item.itemUid)).toEqual(['r3'])
    expect(read).toHaveBeenCalledTimes(1)
  })

  it.each([false, true])('uses the actual record cursor for same-timestamp self records regardless of display order: %s', async reversed => {
    const a = { ...record(1), sequence: undefined, sendAtMillis: 10 }
    const b = { ...record(2), sequence: undefined, sendAtMillis: 10 }
    const read = vi.fn().mockResolvedValueOnce({ source, items: [b], hasMore: true,
      nextCursor: { sendAtMillis: 10, itemUid: b.itemUid } }).mockResolvedValueOnce({ source, items: [a], hasMore: false })
    const refreshed = await readConversationTimelineWindow(window(reversed ? [b, a] : [a, b]), read, new AbortController().signal)
    expect(read.mock.calls[1]).toEqual([{ sendAtMillis: 10, itemUid: b.itemUid }])
    expect(refreshed.items.map(item => item.itemUid)).toEqual(['r2', 'r1'])
  })

  it('does not return a partial replacement when a later page fails', async () => {
    const snapshot = window([record(1), record(80)])
    const read = vi.fn().mockResolvedValueOnce(page([record(80)], 70)).mockRejectedValueOnce(new Error('offline'))
    await expect(readConversationTimelineWindow(snapshot, read, new AbortController().signal)).rejects.toThrow('offline')
    expect(snapshot.items).toEqual([record(1), record(80)])
  })

  it('rejects a stalled cursor instead of looping forever', async () => {
    const read = vi.fn().mockResolvedValue(page([record(80)], 70))
    await expect(readConversationTimelineWindow(window([record(1), record(80)]), read, new AbortController().signal)).rejects.toThrow('游标未推进')
    expect(read).toHaveBeenCalledTimes(2)
  })

  it('rejects a missing continuation cursor instead of treating incomplete reads as deletion', async () => {
    const read = vi.fn().mockResolvedValue({ source, items: [record(80)], hasMore: true })
    await expect(readConversationTimelineWindow(window([record(1), record(80)]), read, new AbortController().signal)).rejects.toThrow('缺少分页游标')
  })

  it('rejects a response after its source or navigation scope was cancelled', async () => {
    const controller = new AbortController()
    const read = vi.fn(async () => { controller.abort(); return page([record(1)]) })
    await expect(readConversationTimelineWindow(window([record(1)]), read, controller.signal)).rejects.toThrow()
    expect(read).toHaveBeenCalledTimes(1)
  })
})

it('accepts a read window without cache, pagination or AI enhancement metadata', async () => {
  const read = vi.fn().mockResolvedValue(page([record(3), record(2), record(1)], 1))
  const result = await readConversationTimelineWindow({ items: [record(2)] }, read, new AbortController().signal)
  expect(result.items.map(item => item.sequence)).toEqual([3, 2])
  expect(read).toHaveBeenCalledOnce()
})


describe('cold conversation entry preserves durable reading', () => {
  const anchor = { scrollTop: 1800, stickToBottom: false, anchorId: 'message:event-history', anchorOffset: -12,
    messageAnchor: { itemUid: 'history', recordOwnerUserId: '9223372036854775806' } }
  const history = { ...record(5), itemUid: 'history' }
  const restored = { ...page([history]), unified: { protocolVersion: 2 as const,
    events: [{ kind: 'message' as const, source: 'messages' as const, eventId: 'event-history', item: history }],
    sources: [], windowTokens: ['confirmed'], complete: true, hasMore: true, olderHasMore: true, newerHasMore: true } } as ArkmeTimelinePage
  it('locates old history in one bounded read after all message cache rows were removed', async () => {
    const read = vi.fn().mockResolvedValue(restored)
    expect(await readConversationTimelineEntry(anchor, read, new AbortController().signal)).toBe(restored)
    expect(read).toHaveBeenCalledExactlyOnceWith({ unified: { mode: 'around', ...anchor.messageAnchor } })
  })
  it.each([
    { kind: 'notice' as const, source: 'group_metadata' as const, text: '群聊已创建', systemRef: 'sealed-system' },
    { kind: 'offline-context' as const, source: 'offline_context' as const, entryRef: 'sealed-context',
      revision: '1', title: '', summary: '' },
  ])('restores a cold $kind anchor without loading the latest window', async event => {
    const ref = event.kind === 'notice' ? { systemRef: event.systemRef } : { contextRef: event.entryRef }
    const saved = { scrollTop: 1800, stickToBottom: false, anchorId: 'history-event', anchorOffset: -12, ...ref }
    const expected = { ...restored, unified: { ...restored.unified!, events: [{
      ...event, eventId: 'history-event', occurredAtMillis: 5, orderTie: 'a', contentStatus: 'available' as const,
    }] } }
    const read = vi.fn().mockResolvedValue(expected)
    await expect(readConversationTimelineEntry(saved, read, new AbortController().signal)).resolves.toBe(expected)
    expect(read).toHaveBeenCalledExactlyOnceWith({ unified: { mode: 'around', ...ref } })
  })
  it('restores a legacy geometry anchor when the first page still contains it', async () => {
    const { messageAnchor: _, ...legacy } = anchor
    const read = vi.fn().mockResolvedValue(restored)
    expect(await readConversationTimelineEntry(legacy, read, new AbortController().signal)).toBe(restored)
    expect(read).toHaveBeenCalledExactlyOnceWith(undefined)
  })
  it('never substitutes latest history or scans pages when an old anchor is gone', async () => {
    const read = vi.fn().mockResolvedValue(page([record(99)]))
    await expect(readConversationTimelineEntry(anchor, read, new AbortController().signal)).rejects.toThrow('已保留阅读位置')
    expect(read).toHaveBeenCalledTimes(1)
    expect(anchor.stickToBottom).toBe(false)
  })
  it('does not restore an old account or navigation response after cancellation', async () => {
    const controller = new AbortController()
    const read = vi.fn(async () => { controller.abort(); return restored })
    await expect(readConversationTimelineEntry(anchor, read, controller.signal)).rejects.toThrow()
  })
  it('continues to read the latest page for bottom-follow intent', async () => {
    const read = vi.fn().mockResolvedValue(page([record(99)]))
    await readConversationTimelineEntry({ ...anchor, stickToBottom: true }, read, new AbortController().signal)
    expect(read).toHaveBeenCalledExactlyOnceWith(undefined)
  })
})

describe('cache-first adjacent pages', () => {
  const older = { ...page([record(1)]), cache: { origin: 'local' as const, persistence: 'committed' as const, stale: false },
    unified: { protocolVersion: 2 as const, events: [], sources: [], windowTokens: ['exact-page'],
      complete: true, olderHasMore: false, newerHasMore: false, hasMore: false } }
  it('uses one committed cache read without starting network', async () => {
    const local = vi.fn().mockResolvedValue(older)
    const remote = vi.fn()
    await expect(readConversationAdjacentPage(local, remote, new AbortController().signal, false, 'requested', 'older')).resolves.toBe(older)
    expect(local).toHaveBeenCalledOnce()
    expect(remote).not.toHaveBeenCalled()
  })
  it.each([
    { ...older, cache: { ...older.cache, stale: true } },
    { ...older, unified: { ...older.unified, complete: false } },
    { ...older, unified: { ...older.unified, windowTokens: [] } },
    { ...older, unified: { ...older.unified, olderHasMore: true, olderCursor: 'requested' } },
    { ...older, unified: { ...older.unified, olderHasMore: true } },
    undefined,
  ])('uses network after an unusable local read', async cached => {
    const local = vi.fn().mockResolvedValue(cached)
    const authoritative = page([record(2)])
    const remote = vi.fn().mockResolvedValue(authoritative)
    await expect(readConversationAdjacentPage(local, remote, new AbortController().signal, false, 'requested', 'older')).resolves.toBe(authoritative)
    expect(local).toHaveBeenCalledOnce()
    expect(remote).toHaveBeenCalledOnce()
  })
  it.each([false, true])('validates the newer continuation before using the local page (advances=%s)', async advances => {
    const cached = { ...older, unified: { ...older.unified, newerHasMore: true,
      newerCursor: advances ? 'next' : 'requested' } }
    const authoritative = page([record(2)])
    const remote = vi.fn().mockResolvedValue(authoritative)
    await expect(readConversationAdjacentPage(vi.fn().mockResolvedValue(cached), remote, new AbortController().signal,
      false, 'requested', 'newer')).resolves.toBe(advances ? cached : authoritative)
    expect(remote).toHaveBeenCalledTimes(advances ? 0 : 1)
  })
  it('starts network after the short local budget expires and aborts the slow lookup', async () => {
    let localSignal: AbortSignal | undefined
    const local = vi.fn((signal: AbortSignal) => { localSignal = signal; return new Promise<ArkmeTimelinePage>(() => {}) })
    const remote = vi.fn().mockResolvedValue(older)
    await expect(readConversationAdjacentPage(local, remote, new AbortController().signal, false, 'requested', 'older')).resolves.toBe(older)
    expect(localSignal?.aborted).toBe(true)
    expect(remote).toHaveBeenCalledOnce()
  })
  it('starts network faster for newer pages when local cache lookup stalls', async () => {
    vi.useFakeTimers()
    try {
      let localSignal: AbortSignal | undefined
      const local = vi.fn((signal: AbortSignal) => {
        localSignal = signal
        return new Promise<ArkmeTimelinePage>((_, reject) => {
          signal.addEventListener('abort', () => reject(signal.reason), { once: true })
        })
      })
      const remote = vi.fn().mockResolvedValue(older)
      const pending = readConversationAdjacentPage(local, remote, new AbortController().signal, false, 'requested', 'newer')
      await vi.advanceTimersByTimeAsync(34)
      expect(localSignal?.aborted).toBe(false)
      expect(remote).not.toHaveBeenCalled()
      await vi.advanceTimersByTimeAsync(1)
      await expect(pending).resolves.toBe(older)
      expect(localSignal?.aborted).toBe(true)
      expect(remote).toHaveBeenCalledOnce()
    } finally {
      vi.useRealTimers()
    }
  })
  it('does not let a cached terminal newer page hide a subsequently advanced message head', async () => {
    const remote = vi.fn().mockResolvedValue(page([record(10)]))
    await expect(readConversationAdjacentPage(vi.fn().mockResolvedValue(older), remote,
      new AbortController().signal, false, 'old-tail', 'newer', undefined, 10)).resolves.toMatchObject({ items: [record(10)] })
    expect(remote).toHaveBeenCalledOnce()
  })
  it('does not start network when switching conversations during a local read', async () => {
    const scope = new AbortController()
    const local = vi.fn(async () => { scope.abort(); return older })
    const remote = vi.fn()
    await expect(readConversationAdjacentPage(local, remote, scope.signal, false, 'requested', 'older')).rejects.toMatchObject({ name: 'AbortError' })
    expect(remote).not.toHaveBeenCalled()
  })
})

describe('unified tokenless slice refresh avoids duplicate initial read', () => {
  it('returns an incomplete initial unified response once instead of falling through to a second initial read', async () => {
    const item1 = record(1)
    const item2 = record(2)
    const localSlice = {
      protocolVersion: 2 as const,
      events: [{
        kind: 'message' as const,
        source: 'messages' as const,
        eventId: 'msg:1',
        occurredAtMillis: item1.sendAtMillis,
        orderTie: 'msg:1',
        contentStatus: 'available' as const,
        item: item1,
      }],
      sources: [{ source: 'messages' as const, status: 'ready' as const, itemCount: 1 }],
      windowTokens: [],
      complete: false,
      hasMore: false,
      olderHasMore: false,
      newerHasMore: false,
    }
    const incompleteServerPage: ArkmeTimelinePage = {
      ...page([item2, item1]),
      unified: {
        protocolVersion: 2 as const,
        events: [
          {
            kind: 'message' as const,
            source: 'messages' as const,
            eventId: 'msg:1',
            occurredAtMillis: item1.sendAtMillis,
            orderTie: 'msg:1',
            contentStatus: 'available' as const,
            item: item1,
          },
          {
            kind: 'message' as const,
            source: 'messages' as const,
            eventId: 'msg:2',
            occurredAtMillis: item2.sendAtMillis,
            orderTie: 'msg:2',
            contentStatus: 'available' as const,
            item: item2,
          },
        ],
        sources: [
          { source: 'messages' as const, status: 'ready' as const, itemCount: 2 },
          { source: 'world_public' as const, status: 'gap' as const, itemCount: 0 },
        ],
        windowTokens: ['tok-1'],
        complete: false,
        hasMore: false,
        olderHasMore: false,
        newerHasMore: false,
      },
    }
    const read = vi.fn().mockResolvedValue(incompleteServerPage)
    const result = await readConversationTimelineWindow(
      { items: [item1], mode: 'latest', unified: localSlice },
      read,
      new AbortController().signal,
      () => true,
    )
    expect(result).toBe(incompleteServerPage)
    expect(read).toHaveBeenCalledTimes(1)
  })

  it('recovers via one bounded initial read when auxiliary-gap token refresh hits chat-timeline-window-limit while following latest', async () => {
    const item1 = record(1)
    const item2 = record(2)
    const anchoredWithAuxGap = {
      protocolVersion: 2 as const,
      events: [{
        kind: 'message' as const,
        source: 'messages' as const,
        eventId: 'msg:1',
        occurredAtMillis: item1.sendAtMillis,
        orderTie: 'msg:1',
        contentStatus: 'available' as const,
        item: item1,
      }],
      sources: [
        { source: 'messages' as const, status: 'ready' as const, itemCount: 1 },
        { source: 'world_public' as const, status: 'gap' as const, itemCount: 0 },
      ],
      windowTokens: ['tok-large-1'],
      complete: false,
      hasMore: true,
      olderHasMore: true,
      newerHasMore: false,
    }
    const recoveredLatest: ArkmeTimelinePage = {
      ...page([item2]),
      hasMore: true,
      unified: {
        protocolVersion: 2,
        events: [{
          kind: 'message',
          source: 'messages',
          eventId: 'msg:2',
          occurredAtMillis: item2.sendAtMillis,
          orderTie: 'msg:2',
          contentStatus: 'available',
          item: item2,
        }],
        sources: [
          { source: 'messages', status: 'ready', itemCount: 1 },
          { source: 'world_public', status: 'ready', itemCount: 0 },
        ],
        windowTokens: ['tok-recovered-2'],
        complete: true,
        hasMore: true,
        olderHasMore: true,
        newerHasMore: false,
      },
    }
    const read = vi.fn(async (cursor?: any) => {
      if (cursor?.unified?.mode === 'refresh') {
        throw new ArkmeClientError({ code: 'chat-timeline-window-limit', message: 'window limit reached', retryable: false })
      }
      return recoveredLatest
    })
    const result = await readConversationTimelineWindow(
      { items: [item1], mode: 'latest', unified: anchoredWithAuxGap },
      read,
      new AbortController().signal,
      () => true,
    )
    expect(result).toBe(recoveredLatest)
    expect(read).toHaveBeenCalledTimes(2)
    expect(read.mock.calls[0]?.[0]?.unified?.mode).toBe('refresh')
    expect(read.mock.calls[1]?.[0]).toBeUndefined()
  })

  it('recovers via bounded initial read on client-side merge limit and aborts replacement if user scrolled into history mid-flight', async () => {
    const prevTokens = Array.from({ length: 490 }, (_, idx) => `tok-prev-${idx}`)
    const refreshTokens = Array.from({ length: 20 }, (_, idx) => `tok-new-${idx}`)
    const item1 = record(1)
    const item2 = record(2)
    const nearLimitWithAuxGap = {
      protocolVersion: 2 as const,
      events: [{
        kind: 'message' as const,
        source: 'messages' as const,
        eventId: 'msg:1',
        occurredAtMillis: item1.sendAtMillis,
        orderTie: 'msg:1',
        contentStatus: 'available' as const,
        item: item1,
      }],
      sources: [
        { source: 'messages' as const, status: 'ready' as const, itemCount: 1 },
        { source: 'world_public' as const, status: 'gap' as const, itemCount: 0 },
      ],
      windowTokens: prevTokens,
      complete: false,
      hasMore: true,
      olderHasMore: true,
      newerHasMore: false,
    }
    const refreshOverflowPage: ArkmeTimelinePage = {
      ...page([item1]),
      hasMore: true,
      unified: {
        protocolVersion: 2,
        events: [{
          kind: 'message',
          source: 'messages',
          eventId: 'msg:1',
          occurredAtMillis: item1.sendAtMillis,
          orderTie: 'msg:1',
          contentStatus: 'available',
          item: item1,
        }],
        sources: [
          { source: 'messages', status: 'ready', itemCount: 1 },
          { source: 'world_public', status: 'gap', itemCount: 0 },
        ],
        windowTokens: refreshTokens,
        complete: false,
        hasMore: true,
        olderHasMore: true,
        newerHasMore: false,
      },
    }
    const rebuiltPage: ArkmeTimelinePage = {
      ...page([item2]),
      hasMore: true,
      unified: {
        protocolVersion: 2,
        events: [{
          kind: 'message',
          source: 'messages',
          eventId: 'msg:2',
          occurredAtMillis: item2.sendAtMillis,
          orderTie: 'msg:2',
          contentStatus: 'available',
          item: item2,
        }],
        sources: [
          { source: 'messages', status: 'ready', itemCount: 1 },
          { source: 'world_public', status: 'ready', itemCount: 0 },
        ],
        windowTokens: ['tok-rebuilt'],
        complete: true,
        hasMore: true,
        olderHasMore: true,
        newerHasMore: false,
      },
    }
    const read = vi.fn(async (cursor?: any) => cursor?.unified?.mode === 'refresh' ? refreshOverflowPage : rebuiltPage)
    const recovered = await readConversationTimelineWindow(
      { items: [item1], mode: 'latest', unified: nearLimitWithAuxGap },
      read,
      new AbortController().signal,
      () => true,
    )
    expect(recovered).toBe(rebuiltPage)
    expect(read).toHaveBeenCalledTimes(2)
    expect(read.mock.calls[0]?.[0]?.unified?.mode).toBe('refresh')
    expect(read.mock.calls[1]?.[0]).toBeUndefined()

    // If user scrolls into history while rebuild is in flight, refuse replacing the window.
    let following = true
    const readWithMidFlightScroll = vi.fn(async (cursor?: any) => {
      if (cursor?.unified?.mode === 'refresh') return refreshOverflowPage
      following = false
      return rebuiltPage
    })
    await expect(readConversationTimelineWindow(
      { items: [item1], mode: 'latest', unified: nearLimitWithAuxGap },
      readWithMidFlightScroll,
      new AbortController().signal,
      () => following,
    )).rejects.toThrow('已加载历史较多')
  })
})
