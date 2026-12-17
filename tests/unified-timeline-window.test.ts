import { describe, expect, it, vi } from 'vitest'
import { ArkmeClientError } from '../src/client/api.js'
import { arkmeConversationRestoredScrollTop } from '../src/client/conversation-memory-cache.js'
import { localOnlyOlderRecoveryCursor, localOnlyOlderRecoveryCursors, recoverLocalOnlyOlderWindow, refreshUnifiedTimelineWindow, resolveRestorableViewportForEvents } from '../src/client/unified-timeline-window.js'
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

  it('anchors synthetic welcome rows to the leading message and rejects unknown anchors that do not exist in returned events', async () => {
    const events: ArkmeUnifiedTimelineEvent[] = [
      messageEvent('1'),
      messageEvent('2'),
      messageEvent('3'),
    ]
    const previous = { ...window(events), windowTokens: [] }
    const returned = page(window(events))
    const read = vi.fn().mockResolvedValue(returned)

    const result = await refreshUnifiedTimelineWindow(previous, read, signal(), false, () => 'community-welcome:999')
    expect(read).toHaveBeenCalledExactlyOnceWith({ unified: { mode: 'around', itemUid: '1', recordOwnerUserId: 2 } })
    expect(result).toBe(returned)

    await expect(refreshUnifiedTimelineWindow(previous, vi.fn().mockResolvedValue(returned), signal(), false, () => 'unknown-stale-anchor'))
      .rejects.toThrow('阅读位置已变化，已保留当前窗口')
  })

  it('skips unlocatable messages without recordOwnerUserId when selecting a fallback anchor and requires a restorable viewport when the pending row disappears', async () => {
    const events: ArkmeUnifiedTimelineEvent[] = [
      messageEvent('1'),
      messageEvent('pending', null),
      messageEvent('2'),
    ]
    const previous = { ...window(events), windowTokens: [] }
    const returned = page(window([events[0]!, events[2]!]))
    const read = vi.fn().mockResolvedValue(returned)

    // Without a visible surviving row in the viewport, dropping message:m-pending must be rejected
    // after exhausting the nearby locatable candidates (R1-002).
    await expect(refreshUnifiedTimelineWindow(previous, read, signal(), false, () => 'message:m-pending'))
      .rejects.toThrow('阅读位置已变化，已保留当前窗口')
    expect(read.mock.calls).toEqual([
      [{ unified: { mode: 'around', itemUid: '2', recordOwnerUserId: 2 } }],
      [{ unified: { mode: 'around', itemUid: '1', recordOwnerUserId: 2 } }],
    ])

    // When the viewport proves message:m-2 is visibly mounted in the DOM, admission and restore succeed together.
    const fakeRoot = {
      getBoundingClientRect: () => ({ top: 100, bottom: 500 }),
      querySelectorAll: () => [
        { dataset: { arkmeConversationRow: 'message:m-pending' }, getBoundingClientRect: () => ({ top: 100, bottom: 140 }) },
        { dataset: { arkmeConversationRow: 'message:m-2' }, getBoundingClientRect: () => ({ top: 150, bottom: 210 }) },
      ] as never,
    }
    const captured = { scrollTop: 300, stickToBottom: false, anchorId: 'message:m-pending', anchorOffset: 0 }
    const result = await refreshUnifiedTimelineWindow(
      previous,
      vi.fn().mockResolvedValue(returned),
      signal(),
      false,
      () => 'message:m-pending',
      nextEvents => resolveRestorableViewportForEvents(fakeRoot, captured, nextEvents).ok,
    )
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

  const notFoundError = () => new ArkmeClientError({
    ok: false,
    code: 'arkme-code-2001',
    message: '消息不存在',
    retryable: false,
  }, 404)

  it('prefers the matched non-message event own systemRef before nearby messages', async () => {
    const events: ArkmeUnifiedTimelineEvent[] = [
      messageEvent('1'),
      joinEvent('join-10', 'sealed-sys-10'),
      messageEvent('2'),
    ]
    const previous = { ...window(events), windowTokens: [] }
    const returned = page(window(events))
    const read = vi.fn().mockResolvedValue(returned)

    const result = await refreshUnifiedTimelineWindow(previous, read, signal(), false, () => 'join-10')
    expect(read).toHaveBeenCalledExactlyOnceWith({ unified: { mode: 'around', systemRef: 'sealed-sys-10' } })
    expect(result).toBe(returned)
  })

  it('falls back to a nearby candidate on arkme-code-2001 and never leaks 2001 as conversation access loss', async () => {
    const events: ArkmeUnifiedTimelineEvent[] = [
      messageEvent('1'),
      joinEvent('join-10'),
      messageEvent('2'),
    ]
    const previous = { ...window(events), windowTokens: [] }
    const returned = page(window([events[0]!, events[1]!]))
    const read = vi.fn()
      .mockRejectedValueOnce(notFoundError())
      .mockResolvedValueOnce(returned)

    const result = await refreshUnifiedTimelineWindow(previous, read, signal(), false, () => 'join-10')
    expect(read.mock.calls).toEqual([
      [{ unified: { mode: 'around', itemUid: '2', recordOwnerUserId: 2 } }],
      [{ unified: { mode: 'around', itemUid: '1', recordOwnerUserId: 2 } }],
    ])
    expect(result).toBe(returned)

    // When all around candidates return 2001, verify access via bounded mode='initial' probe:
    // - Accessible chat (initial succeeds): preserve current window (never commit initial page or throw ArkmeClientError).
    const accessibleAfterAll2001 = vi.fn(async (cursor: ArkmeTimelineCursor) => {
      if (cursor.unified?.mode === 'initial') return page(window([messageEvent('99')]))
      throw notFoundError()
    })
    const preservedErr = await refreshUnifiedTimelineWindow(previous, accessibleAfterAll2001, signal(), false, () => 'join-10').catch(e => e)
    expect(accessibleAfterAll2001.mock.calls).toEqual([
      [{ unified: { mode: 'around', itemUid: '2', recordOwnerUserId: 2 } }],
      [{ unified: { mode: 'around', itemUid: '1', recordOwnerUserId: 2 } }],
      [{ unified: { mode: 'initial', accessProbe: true } }],
    ])
    expect(preservedErr).toBeInstanceOf(Error)
    expect(preservedErr).not.toBeInstanceOf(ArkmeClientError)
    expect((preservedErr as Error).message).toContain('已保留当前阅读位置')

    // - Revoked chat (initial probe also returns 2001): propagate ArkmeClientError so callers clear revoked cache (R1-001).
    const revokedAll2001 = vi.fn().mockRejectedValue(notFoundError())
    const revokedErr = await refreshUnifiedTimelineWindow(previous, revokedAll2001, signal(), false, () => 'join-10').catch(e => e)
    expect(revokedAll2001.mock.calls).toEqual([
      [{ unified: { mode: 'around', itemUid: '2', recordOwnerUserId: 2 } }],
      [{ unified: { mode: 'around', itemUid: '1', recordOwnerUserId: 2 } }],
      [{ unified: { mode: 'initial', accessProbe: true } }],
    ])
    expect(revokedErr).toBeInstanceOf(ArkmeClientError)
    expect((revokedErr as ArkmeClientError).body.code).toBe('arkme-code-2001')
  })

  it('rejects fallback confirmation when itemUid collides with a different owner and rejects unknown anchor drift', async () => {
    const events: ArkmeUnifiedTimelineEvent[] = [
      messageEvent('1', 2),
      joinEvent('join-10'),
      {
        eventId: 'm-2',
        kind: 'message',
        source: 'messages',
        contentStatus: 'available',
        orderTie: '2',
        occurredAtMillis: 2,
        item: { itemUid: 'shared-uid', recordOwnerUserId: 2 } as never,
      },
    ]
    const previous = { ...window(events), windowTokens: [] }
    const differentOwnerReturned = page(window([{
      eventId: 'm-other',
      kind: 'message',
      source: 'messages',
      contentStatus: 'available',
      orderTie: '2',
      occurredAtMillis: 2,
      item: { itemUid: 'shared-uid', recordOwnerUserId: 999 } as never,
    }]))
    await expect(refreshUnifiedTimelineWindow(previous, vi.fn().mockResolvedValue(differentOwnerReturned), signal(), false, () => 'join-10'))
      .rejects.toThrow('阅读位置已变化，已保留当前窗口')

    let anchor = 'community-welcome:1'
    const readDrift = vi.fn(async () => {
      anchor = 'community-welcome:2'
      return page(window(events))
    })
    await expect(refreshUnifiedTimelineWindow(previous, readDrift, signal(), false, () => anchor))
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

  it('builds ordered remote around recovery cursors from the oldest locatable events and skips invalid owners', () => {
    expect(localOnlyOlderRecoveryCursor(undefined)).toBeUndefined()
    expect(localOnlyOlderRecoveryCursor({ ...window([]), windowTokens: [] })).toBeUndefined()
    const invalidOwner = {
      eventId: 'm-bad',
      kind: 'message' as const,
      source: 'messages' as const,
      contentStatus: 'available' as const,
      orderTie: '0',
      occurredAtMillis: 0,
      item: { itemUid: 'bad', recordOwnerUserId: 'not-a-number' } as never,
    }
    expect(localOnlyOlderRecoveryCursors({
      ...window([joinEvent('join-0'), invalidOwner, messageEvent('pending', null), messageEvent('10'), messageEvent('20')]),
      windowTokens: [],
    })).toEqual([
      { unified: { mode: 'around', itemUid: '10', recordOwnerUserId: 2 } },
      { unified: { mode: 'around', itemUid: '20', recordOwnerUserId: 2 } },
    ])
    expect(localOnlyOlderRecoveryCursor({
      ...window([joinEvent('join-0', 'sys-oldest')]),
      windowTokens: [],
    })).toEqual({ unified: { mode: 'around', systemRef: 'sys-oldest' } })
  })

  it('recovers a remote window on cacheOnly older miss, tries next historical candidate on 2001 without jumping to initial, and guards reading position', async () => {
    const current = { ...window([messageEvent('10'), messageEvent('20'), messageEvent('80')]), windowTokens: [] }
    const remoteAround = page(window([messageEvent('5'), messageEvent('10'), messageEvent('20')]))
    const readAround = vi.fn().mockResolvedValue(remoteAround)
    const recovered = await recoverLocalOnlyOlderWindow(current, readAround, () => false, () => 'message:m-10')
    expect(readAround).toHaveBeenCalledExactlyOnceWith({ unified: { mode: 'around', itemUid: '10', recordOwnerUserId: 2 } })
    expect(recovered).toEqual({ page: remoteAround, rebuiltAround: true })

    const missingError = notFoundError()
    const readFallback = vi.fn()
      .mockRejectedValueOnce(missingError)
      .mockResolvedValueOnce(remoteAround)
    const fallbackRecovered = await recoverLocalOnlyOlderWindow(current, readFallback, err => err === missingError, () => 'message:m-20')
    expect(readFallback.mock.calls).toEqual([
      [{ unified: { mode: 'around', itemUid: '10', recordOwnerUserId: 2 } }],
      [{ unified: { mode: 'around', itemUid: '20', recordOwnerUserId: 2 } }],
    ])
    expect(fallbackRecovered).toEqual({ page: remoteAround, rebuiltAround: true })

    // R1-001: when all 3 around candidates return 2001, verify access via bounded mode='initial' probe:
    // - Accessible chat: preserves current window without jumping to initial.
    const allMissingAccessible = vi.fn(async (cursor: ArkmeTimelineCursor) => {
      if (cursor.unified?.mode === 'initial') return page(window([messageEvent('99')]))
      throw missingError
    })
    await expect(recoverLocalOnlyOlderWindow(current, allMissingAccessible, err => err === missingError, () => 'message:m-10'))
      .rejects.toThrow('已保留当前阅读位置，暂时无法加载更早消息，请重试')
    expect(allMissingAccessible.mock.calls).toEqual([
      [{ unified: { mode: 'around', itemUid: '10', recordOwnerUserId: 2 } }],
      [{ unified: { mode: 'around', itemUid: '20', recordOwnerUserId: 2 } }],
      [{ unified: { mode: 'around', itemUid: '80', recordOwnerUserId: 2 } }],
      [{ unified: { mode: 'initial', accessProbe: true } }],
    ])

    // - Revoked chat: initial probe returns 2001 -> propagates ArkmeClientError so caller revokes cache.
    const allMissingRevoked = vi.fn().mockRejectedValue(missingError)
    await expect(recoverLocalOnlyOlderWindow(current, allMissingRevoked, err => err === missingError, () => 'message:m-10'))
      .rejects.toBe(missingError)
    expect(allMissingRevoked.mock.calls).toEqual([
      [{ unified: { mode: 'around', itemUid: '10', recordOwnerUserId: 2 } }],
      [{ unified: { mode: 'around', itemUid: '20', recordOwnerUserId: 2 } }],
      [{ unified: { mode: 'around', itemUid: '80', recordOwnerUserId: 2 } }],
      [{ unified: { mode: 'initial', accessProbe: true } }],
    ])

    let readingAnchor: string | undefined = 'message:m-10'
    const readMoved = vi.fn(async () => {
      readingAnchor = 'message:m-80'
      return remoteAround
    })
    await expect(recoverLocalOnlyOlderWindow(current, readMoved, () => false, () => readingAnchor))
      .rejects.toThrow('阅读位置已变化，已保留当前窗口')

    const readUnknownPos = vi.fn(async () => {
      readingAnchor = undefined
      return remoteAround
    })
    await expect(recoverLocalOnlyOlderWindow(current, readUnknownPos, () => false, () => readingAnchor))
      .rejects.toThrow('阅读位置已变化，已保留当前窗口')

    const networkError = new Error('offline')
    await expect(recoverLocalOnlyOlderWindow(current, vi.fn().mockRejectedValue(networkError), () => false))
      .rejects.toThrow('offline')
  })

  it('unifies viewport restore admission: accepts visible surviving row with exact pixel offset, rejects invisible/unrenderable anchors and null root', async () => {
    const nextEvents: ArkmeUnifiedTimelineEvent[] = [messageEvent('2'), messageEvent('3')]
    const visibleRows = [
      { dataset: { arkmeConversationRow: 'join-10' }, getBoundingClientRect: () => ({ top: 100, bottom: 140 }) },
      { dataset: { arkmeConversationRow: 'message:m-2' }, getBoundingClientRect: () => ({ top: 148, bottom: 208 }) },
    ]
    const fakeRoot = {
      getBoundingClientRect: () => ({ top: 100, bottom: 500 }),
      querySelectorAll: () => visibleRows as never,
    }
    const captured = { scrollTop: 320, stickToBottom: false, anchorId: 'join-10', anchorOffset: 0 }
    const resolved = resolveRestorableViewportForEvents(fakeRoot, captured, nextEvents)
    expect(resolved).toEqual({
      ok: true,
      viewport: {
        scrollTop: 320,
        stickToBottom: false,
        anchorId: 'message:m-2',
        anchorOffset: 48,
      },
    })
    // In the new window, extra history pushed message:m-2 down by +500px (current offset = 548).
    // Restored scrollTop must shift by +500px (320 + (548 - 48) = 820), not stay at stale 320.
    expect(resolved.ok && arkmeConversationRestoredScrollTop(resolved.viewport, { currentScrollTop: 320, scrollHeight: 1800, anchorOffset: 548 })).toBe(820)

    // Case 1: no visible row in the DOM exists in nextEvents (message:m-2 is off-screen below viewport).
    const offscreenRoot = {
      getBoundingClientRect: () => ({ top: 100, bottom: 500 }),
      querySelectorAll: () => [
        { dataset: { arkmeConversationRow: 'join-10' }, getBoundingClientRect: () => ({ top: 100, bottom: 480 }) },
        { dataset: { arkmeConversationRow: 'message:m-2' }, getBoundingClientRect: () => ({ top: 520, bottom: 580 }) },
      ] as never,
    }
    expect(resolveRestorableViewportForEvents(offscreenRoot, captured, nextEvents)).toEqual({ ok: false })
    expect(resolveRestorableViewportForEvents(null, captured, nextEvents)).toEqual({ ok: false })

    // Case 2: returned event exists by ID but is unrenderable (unavailable message / hidden notice).
    const unrenderableEvents: ArkmeUnifiedTimelineEvent[] = [
      { ...messageEvent('2'), contentStatus: 'unavailable' },
      { eventId: 'join-10', kind: 'notice', source: 'group_metadata', text: 'hidden', hidden: true, orderTie: '1', occurredAtMillis: 1, contentStatus: 'available' },
    ]
    expect(resolveRestorableViewportForEvents(fakeRoot, captured, unrenderableEvents)).toEqual({ ok: false })

    // Case 3: older recovery also uses the unified admission check (rejects off-screen, accepts visible surviving row).
    const localOlderWindow = { ...window([joinEvent('join-10'), messageEvent('2'), messageEvent('3')]), windowTokens: [] }
    const remoteOlderPage = page(window([messageEvent('1'), messageEvent('2'), messageEvent('3')]))
    await expect(recoverLocalOnlyOlderWindow(
      localOlderWindow,
      vi.fn().mockResolvedValue(remoteOlderPage),
      () => false,
      () => 'join-10',
      (events, nextMode) => resolveRestorableViewportForEvents(offscreenRoot, captured, events, { nextMode }).ok,
    )).rejects.toThrow('阅读位置已变化，已保留当前窗口')
    await expect(recoverLocalOnlyOlderWindow(
      localOlderWindow,
      vi.fn().mockResolvedValue(remoteOlderPage),
      () => false,
      () => 'join-10',
      (events, nextMode) => resolveRestorableViewportForEvents(fakeRoot, captured, events, { nextMode }).ok,
    )).resolves.toEqual({ page: remoteOlderPage, rebuiltAround: true })

    // Case 4: community-welcome disappears when transitioning to 'around' mode.
    const welcomeCaptured = { scrollTop: 0, stickToBottom: false, anchorId: 'community-welcome:999', anchorOffset: 0 }
    const welcomeOnlyRoot = {
      getBoundingClientRect: () => ({ top: 100, bottom: 500 }),
      querySelectorAll: () => [
        { dataset: { arkmeConversationRow: 'community-welcome:999' }, getBoundingClientRect: () => ({ top: 100, bottom: 480 }) },
        { dataset: { arkmeConversationRow: 'message:m-2' }, getBoundingClientRect: () => ({ top: 520, bottom: 580 }) },
      ] as never,
    }
    expect(resolveRestorableViewportForEvents(welcomeOnlyRoot, welcomeCaptured, nextEvents, { nextMode: 'latest' })).toEqual({
      ok: true,
      viewport: welcomeCaptured,
    })
    expect(resolveRestorableViewportForEvents(welcomeOnlyRoot, welcomeCaptured, nextEvents, { nextMode: 'around' })).toEqual({
      ok: false,
    })
    const remoteAroundWithNewer = page({ ...window([messageEvent('1'), messageEvent('2'), messageEvent('3')]), newerHasMore: true })
    await expect(recoverLocalOnlyOlderWindow(
      localOlderWindow,
      vi.fn().mockResolvedValue(remoteAroundWithNewer),
      () => false,
      () => 'community-welcome:999',
      (events, nextMode) => resolveRestorableViewportForEvents(welcomeOnlyRoot, welcomeCaptured, events, { nextMode }).ok,
    )).rejects.toThrow('阅读位置已变化，已保留当前窗口')

    const welcomeWithVisibleMsgRoot = {
      getBoundingClientRect: () => ({ top: 100, bottom: 500 }),
      querySelectorAll: () => [
        { dataset: { arkmeConversationRow: 'community-welcome:999' }, getBoundingClientRect: () => ({ top: 100, bottom: 180 }) },
        { dataset: { arkmeConversationRow: 'message:m-2' }, getBoundingClientRect: () => ({ top: 192, bottom: 252 }) },
      ] as never,
    }
    const welcomeFallback = resolveRestorableViewportForEvents(welcomeWithVisibleMsgRoot, welcomeCaptured, nextEvents, { nextMode: 'around' })
    expect(welcomeFallback).toEqual({
      ok: true,
      viewport: {
        scrollTop: 0,
        stickToBottom: false,
        anchorId: 'message:m-2',
        anchorOffset: 92,
      },
    })
    expect(welcomeFallback.ok && arkmeConversationRestoredScrollTop(welcomeFallback.viewport, { currentScrollTop: 0, scrollHeight: 1600, anchorOffset: 492 })).toBe(400)

    // Case 5: local-only latest window with community-welcome as sole visible row stays 'latest' on refresh even if around response has newerHasMore=true.
    const { readConversationTimelineWindow } = await import('../src/client/conversation-timeline-refresh.js')
    const latestWelcomeWindow = { ...window([messageEvent('1'), messageEvent('2')]), windowTokens: [] }
    const aroundWithNewer = page({ ...window([messageEvent('1'), messageEvent('2')]), newerHasMore: true })
    await expect(readConversationTimelineWindow(
      { unified: latestWelcomeWindow, items: [], mode: 'latest' },
      vi.fn().mockResolvedValue(aroundWithNewer),
      signal(),
      () => false,
      () => 'community-welcome:999',
      (events, nextMode) => resolveRestorableViewportForEvents(welcomeOnlyRoot, welcomeCaptured, events, { nextMode }).ok,
    )).resolves.toBe(aroundWithNewer)
  })

  it('keeps trying remaining candidates within the 3-attempt bound when an earlier successful around page misses the visible viewport (R1-002)', async () => {
    // Older recovery: candidate 1 (msg 1) covers only 1..20, missing visible msg 21; candidate 2 (msg 2) covers 2..21 + olderCursor.
    const sliceEvents = [messageEvent('1'), messageEvent('2'), messageEvent('21')]
    const currentLocal = { ...window(sliceEvents), windowTokens: [] }
    const page1 = page({ ...window([messageEvent('1'), messageEvent('2')]), olderHasMore: true, olderCursor: 'older-from-1' })
    const page2 = page({ ...window([messageEvent('2'), messageEvent('21')]), olderHasMore: true, olderCursor: 'older-from-2' })
    const readOlder = vi.fn()
      .mockResolvedValueOnce(page1)
      .mockResolvedValueOnce(page2)

    const olderRecovered = await recoverLocalOnlyOlderWindow(
      currentLocal,
      readOlder,
      err => err instanceof ArkmeClientError && err.body.code === 'arkme-code-2001',
      () => 'message:m-21',
    )
    expect(readOlder.mock.calls).toEqual([
      [{ unified: { mode: 'around', itemUid: '1', recordOwnerUserId: 2 } }],
      [{ unified: { mode: 'around', itemUid: '2', recordOwnerUserId: 2 } }],
    ])
    expect(olderRecovered).toEqual({ page: page2, rebuiltAround: true })

    // Normal refresh (!followTail, windowTokens=[]): candidate 1 succeeds without visible row; candidate 2 preserves it.
    const refreshEvents: ArkmeUnifiedTimelineEvent[] = [messageEvent('1'), joinEvent('join-10'), messageEvent('2')]
    const localRefresh = { ...window(refreshEvents), windowTokens: [] }
    const missViewportPage = page(window([messageEvent('99')]))
    const hitViewportPage = page(window([messageEvent('1'), joinEvent('join-10')]))
    const readRefresh = vi.fn()
      .mockResolvedValueOnce(missViewportPage)
      .mockResolvedValueOnce(hitViewportPage)

    const refreshed = await refreshUnifiedTimelineWindow(localRefresh, readRefresh, signal(), false, () => 'join-10')
    expect(readRefresh.mock.calls).toEqual([
      [{ unified: { mode: 'around', itemUid: '2', recordOwnerUserId: 2 } }],
      [{ unified: { mode: 'around', itemUid: '1', recordOwnerUserId: 2 } }],
    ])
    expect(refreshed).toBe(hitViewportPage)

    // Stops trying further candidates immediately if the reader leaves the local slice mid-flight.
    let dynamicAnchor = 'message:m-21'
    const readDrift = vi.fn(async () => {
      dynamicAnchor = 'message:m-outside-slice'
      return page1
    })
    await expect(recoverLocalOnlyOlderWindow(
      currentLocal,
      readDrift,
      () => false,
      () => dynamicAnchor,
    )).rejects.toThrow('阅读位置已变化，已保留当前窗口')
    expect(readDrift).toHaveBeenCalledTimes(1)
  })

  it('preserves active world_public anchor on transient source gap and allows surviving neighbor replacement only when source is authoritative (R1-003)', async () => {
    const worldCard: ArkmeUnifiedTimelineEvent = {
      eventId: 'world-card-1',
      kind: 'world-public',
      source: 'world_public',
      contentStatus: 'available',
      orderTie: '1',
      occurredAtMillis: 1,
      item: { itemUid: 'world-1', textContent: '世界公开卡片' } as never,
    }
    const neighborMsg = messageEvent('2')
    const previousEvents: ArkmeUnifiedTimelineEvent[] = [worldCard, neighborMsg]
    const viewport = { scrollTop: 320, stickToBottom: false, anchorId: 'world-card-1', anchorOffset: 0 }
    const fakeRoot = {
      getBoundingClientRect: () => ({ top: 100, bottom: 500 }),
      querySelectorAll: () => [
        { dataset: { arkmeConversationRow: 'world-card-1' }, getBoundingClientRect: () => ({ top: 100, bottom: 160 }) },
        { dataset: { arkmeConversationRow: 'message:m-2' }, getBoundingClientRect: () => ({ top: 172, bottom: 232 }) },
      ] as never,
    }

    const gapWindow = {
      ...window([neighborMsg]),
      complete: false,
      sources: [
        { source: 'messages' as const, status: 'ready' as const, itemCount: 1 },
        { source: 'world_public' as const, status: 'gap' as const, itemCount: 0 },
      ],
    }
    const authoritativeWindow = {
      ...window([neighborMsg]),
      complete: true,
      sources: [
        { source: 'messages' as const, status: 'ready' as const, itemCount: 1 },
        { source: 'world_public' as const, status: 'not_applicable' as const, itemCount: 0 },
      ],
    }

    // 1. Direct gate rejects replacement when world_public is in gap, accepts with exact neighbor pixel offset once not_applicable.
    expect(resolveRestorableViewportForEvents(fakeRoot, viewport, gapWindow.events, {
      nextMode: 'around', nextWindow: gapWindow, previousEvents,
    })).toEqual({ ok: false })
    expect(resolveRestorableViewportForEvents(fakeRoot, viewport, authoritativeWindow.events, {
      nextMode: 'around', nextWindow: authoritativeWindow, previousEvents,
    })).toEqual({
      ok: true,
      viewport: {
        scrollTop: 320,
        stickToBottom: false,
        anchorId: 'message:m-2',
        anchorOffset: 72,
      },
    })

    // 2. Refresh on pure-local slice rejects gap page and succeeds once world_public is authoritative.
    const localWorldWindow = { ...window(previousEvents), windowTokens: [] }
    await expect(refreshUnifiedTimelineWindow(
      localWorldWindow,
      vi.fn().mockResolvedValue(page(gapWindow)),
      signal(),
      false,
      () => 'world-card-1',
      (events, nextMode, nextWindow) => resolveRestorableViewportForEvents(fakeRoot, viewport, events, {
        nextMode, nextWindow, previousEvents,
      }).ok,
    )).rejects.toThrow('阅读位置已变化，已保留当前窗口')

    const authoritativePage = page(authoritativeWindow)
    await expect(refreshUnifiedTimelineWindow(
      localWorldWindow,
      vi.fn().mockResolvedValue(authoritativePage),
      signal(),
      false,
      () => 'world-card-1',
      (events, nextMode, nextWindow) => resolveRestorableViewportForEvents(fakeRoot, viewport, events, {
        nextMode, nextWindow, previousEvents,
      }).ok,
    )).resolves.toBe(authoritativePage)
  })

  it('probes conversation access when an earlier unrestorable around candidate is followed by 2001 on both recovery paths (R2-001)', async () => {
    const sliceEvents = [messageEvent('1'), messageEvent('2'), messageEvent('3')]
    const localSlice = { ...window(sliceEvents), windowTokens: [] }
    const unrestorablePage = page(window([messageEvent('99')]))
    const missing = notFoundError()

    for (const outcome of ['revoked', 'accessible'] as const) {
      // 1. Refresh path (!followTail, windowTokens=[]): candidate 1 succeeds unrestorable, candidate 2 returns 2001.
      const readRefresh = vi.fn(async (cursor: ArkmeTimelineCursor) => {
        if (cursor.unified?.mode === 'initial') {
          expect(cursor.unified.accessProbe).toBe(true)
          if (outcome === 'revoked') throw missing
          return page(window([]))
        }
        if (readRefresh.mock.calls.length === 1) return unrestorablePage
        throw missing
      })
      const refreshErr = await refreshUnifiedTimelineWindow(
        localSlice,
        readRefresh,
        signal(),
        false,
        () => 'message:m-2',
      ).catch(e => e)
      expect(readRefresh.mock.calls.map(([c]) => ({ mode: c.unified?.mode, accessProbe: c.unified?.accessProbe }))).toEqual([
        { mode: 'around', accessProbe: undefined },
        { mode: 'around', accessProbe: undefined },
        { mode: 'around', accessProbe: undefined },
        { mode: 'initial', accessProbe: true },
      ])
      if (outcome === 'revoked') {
        expect(refreshErr).toBe(missing)
      } else {
        expect(refreshErr).toBeInstanceOf(Error)
        expect(refreshErr).not.toBeInstanceOf(ArkmeClientError)
        expect((refreshErr as Error).message).toBe('阅读位置已变化，已保留当前窗口')
      }

      // 2. cacheOnly older recovery path: candidate 1 succeeds unrestorable, candidate 2/3 return 2001.
      const readOlder = vi.fn(async (cursor: ArkmeTimelineCursor) => {
        if (cursor.unified?.mode === 'initial') {
          expect(cursor.unified.accessProbe).toBe(true)
          if (outcome === 'revoked') throw missing
          return page(window([]))
        }
        if (readOlder.mock.calls.length === 1) return unrestorablePage
        throw missing
      })
      const olderErr = await recoverLocalOnlyOlderWindow(
        localSlice,
        readOlder,
        err => err === missing,
        () => 'message:m-3',
      ).catch(e => e)
      expect(readOlder.mock.calls.map(([c]) => ({ mode: c.unified?.mode, accessProbe: c.unified?.accessProbe }))).toEqual([
        { mode: 'around', accessProbe: undefined },
        { mode: 'around', accessProbe: undefined },
        { mode: 'around', accessProbe: undefined },
        { mode: 'initial', accessProbe: true },
      ])
      if (outcome === 'revoked') {
        expect(olderErr).toBe(missing)
      } else {
        expect(olderErr).toBeInstanceOf(Error)
        expect(olderErr).not.toBeInstanceOf(ArkmeClientError)
        expect((olderErr as Error).message).toBe('阅读位置已变化，已保留当前窗口')
      }
    }

    // 3. When a later around candidate returns HTTP 200 (proving live access after an earlier 2001), skip the extra probe.
    const twoCandidateSlice = { ...window([messageEvent('1'), messageEvent('2')]), windowTokens: [] }
    const read2001ThenUnrestorable = vi.fn()
      .mockRejectedValueOnce(missing)
      .mockResolvedValueOnce(unrestorablePage)
    await expect(recoverLocalOnlyOlderWindow(
      twoCandidateSlice,
      read2001ThenUnrestorable,
      err => err === missing,
      () => 'message:m-2',
    )).rejects.toThrow('阅读位置已变化，已保留当前窗口')
    expect(read2001ThenUnrestorable).toHaveBeenCalledTimes(2)

    // 4. R3-001: unrestorable 200 -> 2001 -> timeout must still verify conversation access before propagating timeout.
    const timeoutErr = new ArkmeClientError({ ok: false, code: 'arkme-timeout', message: 'timeout', retryable: true })
    for (const outcome of ['revoked', 'accessible'] as const) {
      const readRefreshTimeout = vi.fn(async (cursor: ArkmeTimelineCursor) => {
        if (cursor.unified?.mode === 'initial') {
          expect(cursor.unified.accessProbe).toBe(true)
          if (outcome === 'revoked') throw missing
          return page(window([]))
        }
        const attempt = readRefreshTimeout.mock.calls.length
        if (attempt === 1) return unrestorablePage
        if (attempt === 2) throw missing
        throw timeoutErr
      })
      const refreshResult = await refreshUnifiedTimelineWindow(
        localSlice,
        readRefreshTimeout,
        signal(),
        false,
        () => 'message:m-2',
      ).catch(e => e)
      expect(readRefreshTimeout.mock.calls.map(([c]) => ({ mode: c.unified?.mode, accessProbe: c.unified?.accessProbe }))).toEqual([
        { mode: 'around', accessProbe: undefined },
        { mode: 'around', accessProbe: undefined },
        { mode: 'around', accessProbe: undefined },
        { mode: 'initial', accessProbe: true },
      ])
      expect(refreshResult).toBe(outcome === 'revoked' ? missing : timeoutErr)

      const readOlderTimeout = vi.fn(async (cursor: ArkmeTimelineCursor) => {
        if (cursor.unified?.mode === 'initial') {
          expect(cursor.unified.accessProbe).toBe(true)
          if (outcome === 'revoked') throw missing
          return page(window([]))
        }
        const attempt = readOlderTimeout.mock.calls.length
        if (attempt === 1) return unrestorablePage
        if (attempt === 2) throw missing
        throw timeoutErr
      })
      const olderResult = await recoverLocalOnlyOlderWindow(
        localSlice,
        readOlderTimeout,
        err => err === missing,
        () => 'message:m-3',
      ).catch(e => e)
      expect(readOlderTimeout.mock.calls.map(([c]) => ({ mode: c.unified?.mode, accessProbe: c.unified?.accessProbe }))).toEqual([
        { mode: 'around', accessProbe: undefined },
        { mode: 'around', accessProbe: undefined },
        { mode: 'around', accessProbe: undefined },
        { mode: 'initial', accessProbe: true },
      ])
      expect(olderResult).toBe(outcome === 'revoked' ? missing : timeoutErr)
    }
  })

  it('invokes canRestoreViewport even when readingAnchor returns undefined and forwards candidatePage for commit-mode parity (R2-002)', async () => {
    const sliceEvents = [messageEvent('1'), messageEvent('2'), messageEvent('3')]
    const localSlice = { ...window(sliceEvents), windowTokens: [] }
    const missPage = page(window([messageEvent('99')]))
    const hitPage = page(window([messageEvent('2'), messageEvent('3')]))
    const read = vi.fn()
      .mockResolvedValueOnce(missPage)
      .mockResolvedValueOnce(hitPage)

    const result = await refreshUnifiedTimelineWindow(
      localSlice,
      read,
      signal(),
      false,
      () => undefined,
      events => events.some(event => event.eventId === 'm-3'),
      'around',
    )
    expect(read).toHaveBeenCalledTimes(2)
    expect(result).toBe(hitPage)

    // Older recovery forwards candidatePage so callers can reject stale pages whose commit mode degrades to 'around'.
    const staleCompletePage: ArkmeTimelinePage = {
      ...page(window([messageEvent('1'), messageEvent('2')])),
      cache: { origin: 'network', persistence: 'committed', stale: true },
    }
    const freshCompletePage: ArkmeTimelinePage = {
      ...page(window([messageEvent('1'), messageEvent('2'), messageEvent('3')])),
      cache: { origin: 'network', persistence: 'committed', stale: false },
    }
    const readOlder = vi.fn()
      .mockResolvedValueOnce(staleCompletePage)
      .mockResolvedValueOnce(freshCompletePage)
    const recovered = await recoverLocalOnlyOlderWindow(
      localSlice,
      readOlder,
      () => false,
      () => 'community-welcome:999',
      (_events, _nextMode, _nextWindow, candidatePage) => candidatePage?.cache?.stale === false,
    )
    expect(readOlder).toHaveBeenCalledTimes(2)
    expect(recovered.page).toBe(freshCompletePage)
  })
})
