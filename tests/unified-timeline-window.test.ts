import { describe, expect, it, vi } from 'vitest'
import { localOnlyOlderRecoveryCursor, recoverLocalOnlyOlderWindow, refreshUnifiedTimelineWindow } from '../src/client/unified-timeline-window.js'
import { reconcileUnifiedTimeline } from '../src/unified-timeline-reconcile.js'
import { CHAT_TIMELINE_SOURCES, type ArkmeUnifiedTimelineEvent, type ArkmeUnifiedTimelineWindow } from '../src/unified-chat-timeline.js'
import type { ArkmeTimelinePage } from '../src/types.js'
const event = (eventId: string, text = eventId, source: ArkmeUnifiedTimelineEvent['source'] = 'world_public'): ArkmeUnifiedTimelineEvent => ({ eventId, text, source, kind: 'notice', orderTie: eventId, occurredAtMillis: 1, contentStatus: 'available' })
const window = (events: ArkmeUnifiedTimelineEvent[] = []): ArkmeUnifiedTimelineWindow => ({ protocolVersion: 2, events,
  sources: CHAT_TIMELINE_SOURCES.map(source => ({ source, status: 'ready', itemCount: 0 })), complete: true,
  windowTokens: ['window'], hasMore: false, olderHasMore: true, newerHasMore: false, olderCursor: 'history-frontier', newerCursor: 'tail-frontier' })
const page = (unified: ArkmeUnifiedTimelineWindow): ArkmeTimelinePage => ({ source: {} as never, items: [], unified, hasMore: unified.hasMore })
const signal = () => new AbortController().signal

describe('unified window publication', () => {
  it('makes one Host reconciliation call and preserves the reading frontier', async () => {
    const read = vi.fn().mockResolvedValue(page({ ...window([event('same', 'edited'), event('new')]), newerCursor: 'new-tail' }))
    const result = await refreshUnifiedTimelineWindow(window([event('same', 'old')]), read, signal(), true)
    expect(read).toHaveBeenCalledExactlyOnceWith({ unified: { mode: 'refresh', windowTokens: ['window'], reconcile: true, newerCursor: 'tail-frontier' } })
    expect(result.unified?.events.find(event => event.eventId === 'same')).toMatchObject({ text: 'edited' })
    expect(result.unified?.olderCursor).toBe('history-frontier')
    expect(result.unified?.newerCursor).toBe('new-tail')
  })
  it('never publishes a failed refresh or mutates the previous window', async () => {
    const previous = window([event('same', 'old')]); const original = structuredClone(previous)
    await expect(refreshUnifiedTimelineWindow(previous, vi.fn().mockRejectedValue(new Error('offline')), signal(), false)).rejects.toThrow('offline')
    expect(previous).toEqual(original)
  })
  it('keeps gap content and retires explicitly inapplicable content', async () => {
    const previous = window([event('gap', 'retained', 'interwoven'), event('retire', 'gone', 'wechat_import')])
    const next = window(); next.complete = false; next.sources.find(s => s.source === 'interwoven')!.status = 'gap'
    next.sources.find(s => s.source === 'wechat_import')!.status = 'not_applicable'
    const result = await refreshUnifiedTimelineWindow(previous, vi.fn().mockResolvedValue(page(next)), signal(), true)
    expect(result.unified?.events.map(e => e.eventId)).toEqual(['gap'])
    expect(result.unified?.complete).toBe(false)
  })
  it('never follows the tail while restoring an around window; cancellation suppresses publication', async () => {
    const read = vi.fn().mockResolvedValue(page(window([event('anchor')])))
    await refreshUnifiedTimelineWindow(window(), read, signal(), false)
    expect(read.mock.calls[0]?.[0].unified.newerCursor).toBeUndefined()
    const controller = new AbortController(); controller.abort()
    await expect(refreshUnifiedTimelineWindow(window(), read, controller.signal, false)).rejects.toThrow()
    expect(read).toHaveBeenCalledTimes(1)
  })
})

describe('Host reconciliation bounds', () => {
  it('drains empty filtered pages, auxiliary pages and the tail before returning', async () => {
    const read = vi.fn().mockResolvedValueOnce(page({ ...window(), hasMore: true, nextCursor: 'next' }))
      .mockResolvedValueOnce(page(window([event('old', 'edited')]))).mockResolvedValueOnce(page(window([event('new')])))
    const result = await reconcileUnifiedTimeline({ mode: 'refresh', windowTokens: ['covered'], newerCursor: 'tail' }, read, signal())
    expect(result.unified?.events.map(event => event.eventId).sort()).toEqual(['new', 'old'])
    expect(read.mock.calls.map(args => args[0])).toEqual([
      { mode: 'refresh', windowTokens: ['covered'], limit: undefined },
      { mode: 'refresh', cursor: 'next', limit: undefined },
      { mode: 'newer', cursor: 'tail', limit: undefined },
    ])
  })
  it('publishes healthy sources from a finite partial page and retains missing source content', async () => {
    const partial = (events: ArkmeUnifiedTimelineEvent[], cursor: string) => {
      const value = { ...window(events), complete: false, hasMore: false, nextCursor: cursor }
      value.sources.find(source => source.source === 'world_public')!.status = 'gap'
      return page(value)
    }
    const read = vi.fn().mockResolvedValueOnce(partial([event('linked-card', 'confirmed', 'offline_context')], 'retry'))
    const updated = await reconcileUnifiedTimeline({ windowTokens: ['w'] }, read, signal())
    expect(read).toHaveBeenCalledTimes(1)
    expect(updated.unified?.complete).toBe(false)
    expect(updated.unified?.sources.find(source => source.source === 'world_public')?.status).toBe('gap')
    const previous = window([event('retained-world'), event('stale-card', 'old', 'offline_context')])
    const result = await refreshUnifiedTimelineWindow(previous, async () => updated, signal(), false)
    expect(result.unified?.events.map(item => item.eventId).sort()).toEqual(['linked-card', 'retained-world'])
  })
  it('rejects repeated continuation, overflow and failures without returning partial data', async () => {
    const repeated = vi.fn().mockResolvedValue(page({ ...window(), hasMore: true, nextCursor: 'repeat' }))
    await expect(reconcileUnifiedTimeline({ windowTokens: ['w'] }, repeated, signal())).rejects.toThrow('未推进')
    expect(repeated).toHaveBeenCalledTimes(2)
    await expect(reconcileUnifiedTimeline({ windowTokens: ['w'] }, async () => page(window([event('large', 'x'.repeat(4 * 1024 * 1024))])), signal())).rejects.toThrow('容量')
    const failed = vi.fn().mockResolvedValueOnce(page({ ...window([event('partial')]), hasMore: true, nextCursor: 'next' })).mockRejectedValueOnce(new Error('offline'))
    await expect(reconcileUnifiedTimeline({ windowTokens: ['w'] }, failed, signal())).rejects.toThrow('offline')
  })
})

describe('bounded live tail reads', () => {
  it('replaces accumulated history with one authoritative tail and its actual older cursor', async () => {
    const { readConversationTimelineWindow } = await import('../src/client/conversation-timeline-refresh.js')
    const previous = window(Array.from({ length: 2000 }, (_, n) => event(String(n))))
    const latest = page({ ...window([event('2001')]), olderCursor: 'tail-older', windowTokens: ['tail'] })
    const read = vi.fn().mockResolvedValue(latest)
    const result = await readConversationTimelineWindow({ unified: previous, items: [], mode: 'latest' }, read, signal(), () => true)
    expect(read.mock.calls).toEqual([[]])
    expect(result).toBe(latest)
    expect(previous.events).toHaveLength(2000)
  })
  it.each(['history', 'around', 'gap', 'interrupted'] as const)('preserves the reading window for %s', async reason => {
    const { readConversationTimelineWindow } = await import('../src/client/conversation-timeline-refresh.js')
    const previous = window([event('anchor')])
    let follows = reason !== 'history'
    const latest = page(window([event('new')]))
    if (reason === 'gap') latest.unified!.complete = false
    const read = vi.fn(async cursor => {
      if (cursor === undefined) { if (reason === 'interrupted') follows = false; return latest }
      return page(window([event('anchor', 'updated')]))
    })
    const result = await readConversationTimelineWindow({ unified: previous, items: [], mode: reason === 'around' ? 'around' : 'latest' }, read, signal(), () => follows)
    expect(result.unified!.events.map(e => e.eventId)).toEqual(['anchor'])
    expect(read.mock.lastCall?.[0].unified.mode).toBe('refresh')
    expect(result.unified!.olderCursor).toBe('history-frontier')
  })
})

it('reopens a local-only window around the actual reading anchor and rejects movement outside the returned window', async () => {
  const { readConversationTimelineWindow } = await import('../src/client/conversation-timeline-refresh.js')
  const messages = Array.from({length:80},(_,i)=>({ eventId:String(i),kind:'message',source:'messages',contentStatus:'available',orderTie:String(i),occurredAtMillis:i,
    item:{itemUid:String(i),recordOwnerUserId:2,timelineItemKey:`key:${i}`} })) as ArkmeUnifiedTimelineEvent[]
  const previous={...window(messages),windowTokens:[]}
  let anchor='message:5'
  const read=vi.fn(async()=>page(window(messages.slice(0,20))))
  await readConversationTimelineWindow({unified:previous,items:[],mode:'latest'},read,signal(),()=>false,()=>anchor)
  expect(read).toHaveBeenCalledExactlyOnceWith({unified:{mode:'around',itemUid:'5',recordOwnerUserId:2}})
  read.mockImplementationOnce(async()=>{anchor='message:70';return page(window(messages.slice(0,20)))})
  await expect(readConversationTimelineWindow({unified:previous,items:[],mode:'latest'},read,signal(),()=>false,()=>anchor)).rejects.toThrow('已保留当前窗口')
  expect(previous.events).toHaveLength(80)
})

describe('local-only window recovery for non-message anchors and cacheOnly older fallback', () => {
  const messageEvent = (id: string, ownerId: number | null = 2): ArkmeUnifiedTimelineEvent => ({
    eventId: `m-${id}`,
    kind: 'message',
    source: 'messages',
    contentStatus: 'available',
    orderTie: id,
    occurredAtMillis: Number(id) || 1,
    item: {
      itemUid: id,
      ...(ownerId !== null ? { recordOwnerUserId: ownerId } : {}),
      timelineItemKey: `key:${id}`,
    } as never,
  })
  const joinEvent = (id: string, systemRef?: string): ArkmeUnifiedTimelineEvent => ({
    eventId: id,
    kind: 'member-join',
    source: 'group_metadata',
    contentStatus: 'available',
    orderTie: id,
    occurredAtMillis: 10,
    ...(systemRef ? { systemRef } : {}),
    item: { eventId: id, action: 'join', occurredAtMillis: 10, invitees: [] },
  })

  it('falls back to the nearest locatable message when the reading anchor is a non-message event', async () => {
    const events: ArkmeUnifiedTimelineEvent[] = [
      messageEvent('1'),
      joinEvent('join-10'),
      messageEvent('2'),
      messageEvent('3'),
    ]
    const previous = { ...window(events), windowTokens: [] }
    const returned = page(window(events))
    const read = vi.fn().mockResolvedValue(returned)

    const result = await refreshUnifiedTimelineWindow(previous, read, signal(), false, () => 'join-10')
    expect(read).toHaveBeenCalledExactlyOnceWith({ unified: { mode: 'around', itemUid: '2', recordOwnerUserId: 2 } })
    expect(result).toBe(returned)
  })

  it('falls back to the midpoint message when the reading anchor is absent from events and accepts unchanged anchor when fallback message is present', async () => {
    const events: ArkmeUnifiedTimelineEvent[] = [
      messageEvent('1'),
      messageEvent('2'),
      messageEvent('3'),
    ]
    const previous = { ...window(events), windowTokens: [] }
    const returned = page(window(events))
    const read = vi.fn().mockResolvedValue(returned)

    const result = await refreshUnifiedTimelineWindow(previous, read, signal(), false, () => 'community-welcome:999')
    expect(read).toHaveBeenCalledExactlyOnceWith({ unified: { mode: 'around', itemUid: '2', recordOwnerUserId: 2 } })
    expect(result).toBe(returned)
  })

  it('skips unlocatable messages without recordOwnerUserId when selecting a fallback anchor', async () => {
    const events: ArkmeUnifiedTimelineEvent[] = [
      messageEvent('1'),
      messageEvent('pending', null),
      messageEvent('2'),
    ]
    const previous = { ...window(events), windowTokens: [] }
    const returned = page(window([events[0]!, events[2]!]))
    const read = vi.fn().mockResolvedValue(returned)

    const result = await refreshUnifiedTimelineWindow(previous, read, signal(), false, () => 'message:m-pending')
    expect(read).toHaveBeenCalledExactlyOnceWith({ unified: { mode: 'around', itemUid: '2', recordOwnerUserId: 2 } })
    expect(result).toBe(returned)
  })

  it('still rejects when the user scrolls far away to another non-message anchor outside the returned window', async () => {
    const events: ArkmeUnifiedTimelineEvent[] = [
      messageEvent('1'),
      joinEvent('join-1'),
      messageEvent('2'),
      messageEvent('70'),
      joinEvent('join-70'),
      messageEvent('71'),
    ]
    const previous = { ...window(events), windowTokens: [] }
    let anchor = 'join-1'
    const read = vi.fn(async () => {
      anchor = 'join-70'
      return page(window(events.slice(0, 3)))
    })

    await expect(refreshUnifiedTimelineWindow(previous, read, signal(), false, () => anchor))
      .rejects.toThrow('阅读位置已变化，已保留当前窗口')
  })

  it('uses systemRef when no locatable message exists and throws when no around anchor is available', async () => {
    const withSystemRef = { ...window([joinEvent('join-only', 'sealed-sys')]), windowTokens: [] }
    const read = vi.fn().mockResolvedValue(page(window([joinEvent('join-only', 'sealed-sys')])))
    await refreshUnifiedTimelineWindow(withSystemRef, read, signal(), false, () => 'join-only')
    expect(read).toHaveBeenCalledExactlyOnceWith({ unified: { mode: 'around', systemRef: 'sealed-sys' } })

    const unlocatable = { ...window([joinEvent('join-no-ref')]), windowTokens: [] }
    await expect(refreshUnifiedTimelineWindow(unlocatable, vi.fn(), signal(), false, () => 'join-no-ref'))
      .rejects.toThrow('已保留当前阅读位置，暂时无法恢复线上窗口')
  })

  it('builds a remote around recovery cursor from the oldest locatable event for cacheOnly older miss', () => {
    expect(localOnlyOlderRecoveryCursor(undefined)).toBeUndefined()
    expect(localOnlyOlderRecoveryCursor({ ...window([]), windowTokens: [] })).toBeUndefined()
    expect(localOnlyOlderRecoveryCursor({
      ...window([joinEvent('join-0'), messageEvent('pending', null), messageEvent('10'), messageEvent('20')]),
      windowTokens: [],
    })).toEqual({ unified: { mode: 'around', itemUid: '10', recordOwnerUserId: 2 } })
    expect(localOnlyOlderRecoveryCursor({
      ...window([joinEvent('join-0', 'sys-oldest')]),
      windowTokens: [],
    })).toEqual({ unified: { mode: 'around', systemRef: 'sys-oldest' } })
  })

  it('recovers a remote window on cacheOnly older miss and falls back to initial if the oldest message was deleted', async () => {
    const current = { ...window([messageEvent('10'), messageEvent('20')]), windowTokens: [] }
    const remoteAround = page(window([messageEvent('5'), messageEvent('10'), messageEvent('20')]))
    const readAround = vi.fn().mockResolvedValue(remoteAround)
    const recovered = await recoverLocalOnlyOlderWindow(current, readAround, () => false)
    expect(readAround).toHaveBeenCalledExactlyOnceWith({ unified: { mode: 'around', itemUid: '10', recordOwnerUserId: 2 } })
    expect(recovered).toEqual({ page: remoteAround, rebuiltAround: true })

    const remoteInitial = page(window([messageEvent('20')]))
    const missingError = Object.assign(new Error('not found'), { code: 'arkme-code-2001' })
    const readFallback = vi.fn()
      .mockRejectedValueOnce(missingError)
      .mockResolvedValueOnce(remoteInitial)
    const fallbackRecovered = await recoverLocalOnlyOlderWindow(current, readFallback, err => err === missingError)
    expect(readFallback.mock.calls).toEqual([
      [{ unified: { mode: 'around', itemUid: '10', recordOwnerUserId: 2 } }],
      [undefined],
    ])
    expect(fallbackRecovered).toEqual({ page: remoteInitial, rebuiltAround: false })

    const networkError = new Error('offline')
    await expect(recoverLocalOnlyOlderWindow(current, vi.fn().mockRejectedValue(networkError), () => false))
      .rejects.toThrow('offline')
  })
})
