import { describe, expect, it, vi } from 'vitest'
import {
  isLocalSliceRecoveryAcceptable,
  locateLocalSliceAroundAnchor,
  recoverLocalOnlyOlderWindow,
  refreshUnifiedTimelineWindow,
  resolveLocalSliceCommitViewport,
} from '../src/client/unified-timeline-window.js'
import { invalidatesTimelineAccess } from '../src/client/conversation-timeline-refresh.js'
import { ArkmeClientError } from '../src/client/api.js'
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

describe('local-only slice deterministic single-anchor recovery', () => {
  const msg = (id: number, owner: number | string = 2, status: 'available' | 'unavailable' = 'available'): ArkmeUnifiedTimelineEvent => ({
    eventId: `ev-msg-${id}`,
    kind: 'message',
    source: 'messages',
    contentStatus: status,
    orderTie: String(id).padStart(6, '0'),
    occurredAtMillis: 1000 + id,
    item: {
      itemUid: `rec-${id}`,
      relationUid: `rel-${id}`,
      timelineEventId: `ev-msg-${id}`,
      timelineItemKey: `key:${id}`,
      recordOwnerUserId: owner as number,
      title: '',
      textContent: `msg-${id}`,
      sendAtMillis: 1000 + id,
      senderName: '测试',
      isMe: false,
      status: 1,
      sequence: id,
    },
  })

  const worldCard = (id: string, seq: number): ArkmeUnifiedTimelineEvent => ({
    eventId: id,
    kind: 'world-public',
    source: 'world_public',
    contentStatus: 'available',
    orderTie: String(seq).padStart(6, '0'),
    occurredAtMillis: 1000 + seq,
    recordRef: `rec-${id}`,
    authorName: '作者',
  })

  const joinRow = (id: string, seq: number, systemRef?: string): ArkmeUnifiedTimelineEvent => ({
    eventId: id,
    kind: 'member-join',
    source: 'group_metadata',
    contentStatus: 'available',
    orderTie: String(seq).padStart(6, '0'),
    occurredAtMillis: 1000 + seq,
    ...(systemRef ? { systemRef } : {}),
    item: { eventId: id, action: 'join', occurredAtMillis: 1000 + seq, invitees: [] },
  })

  it('uses systemRef/contextRef directly when present and falls back to nearest valid message for non-message rows', async () => {
    const withSystemRef: ArkmeUnifiedTimelineWindow = { ...window([joinRow('join-sys', 1, 'sys-ref-1')]), windowTokens: [] }
    const readSys = vi.fn(async () => page(window([joinRow('join-sys', 1, 'sys-ref-1')])))
    await refreshUnifiedTimelineWindow(withSystemRef, readSys, signal(), false, () => 'join-sys')
    expect(readSys).toHaveBeenCalledExactlyOnceWith({ unified: { mode: 'around', systemRef: 'sys-ref-1' } })

    const withNeighbor: ArkmeUnifiedTimelineWindow = {
      ...window([msg(1), msg(2, 0), joinRow('join-10', 3), msg(4, 2, 'unavailable'), msg(5)]),
      windowTokens: [],
    }
    // Index 2 is join-10: index 3 is unavailable, index 1 has invalid owner 0, index 4 (msg 5) is distance 2 forward.
    const plan = locateLocalSliceAroundAnchor(withNeighbor.events, 'join-10')
    expect(plan).toEqual({
      cursor: { mode: 'around', itemUid: 'rec-5', recordOwnerUserId: 2 },
      anchorId: 'join-10',
      fallbackAnchorId: 'message:ev-msg-5',
      fallbackSource: 'group_metadata',
    })

    const unlocatable: ArkmeUnifiedTimelineWindow = { ...window([joinRow('join-only', 1)]), windowTokens: [] }
    await expect(refreshUnifiedTimelineWindow(unlocatable, vi.fn(), signal(), false, () => 'join-only'))
      .rejects.toThrow('已保留当前阅读位置，暂时无法恢复线上窗口')
  })

  it('propagates 2001 directly without swallowing or extra probe calls on both refresh and older recovery', async () => {
    const localSlice: ArkmeUnifiedTimelineWindow = { ...window([msg(1), joinRow('join-2', 2), msg(3)]), windowTokens: [] }
    const err2001 = new ArkmeClientError({ code: 'arkme-code-2001', message: '会话不存在或无权访问', retryable: false })
    const readRefresh = vi.fn().mockRejectedValue(err2001)
    await expect(refreshUnifiedTimelineWindow(localSlice, readRefresh, signal(), false, () => 'join-2')).rejects.toBe(err2001)
    expect(readRefresh).toHaveBeenCalledTimes(1)

    const readOlder = vi.fn().mockRejectedValue(err2001)
    await expect(recoverLocalOnlyOlderWindow(localSlice, readOlder, signal(), () => 'message:ev-msg-1')).rejects.toBe(err2001)
    expect(readOlder).toHaveBeenCalledTimes(1)
  })

  it('protects world_public cards during transient source gap and allows neighbor fallback only when authoritative', async () => {
    const card = worldCard('world-1', 2)
    const localSlice: ArkmeUnifiedTimelineWindow = { ...window([msg(1), card, msg(3)]), windowTokens: [] }

    const gapWindow = window([msg(1), msg(3)])
    gapWindow.complete = false
    gapWindow.sources.find(s => s.source === 'world_public')!.status = 'gap'
    await expect(refreshUnifiedTimelineWindow(localSlice, vi.fn().mockResolvedValue(page(gapWindow)), signal(), false, () => 'world-1'))
      .rejects.toThrow('阅读位置已变化，已保留当前窗口')

    const authoritativeWindow = window([msg(1), msg(3)])
    authoritativeWindow.sources.find(s => s.source === 'world_public')!.status = 'not_applicable'
    const ok = await refreshUnifiedTimelineWindow(localSlice, vi.fn().mockResolvedValue(page(authoritativeWindow)), signal(), false, () => 'world-1')
    expect(ok.unified?.events.map(e => e.eventId)).toEqual(['ev-msg-1', 'ev-msg-3'])
  })

  it('validates community-welcome anchors against final window mode (latest vs around)', () => {
    const w = window([msg(1)])
    expect(isLocalSliceRecoveryAcceptable(w, 'community-welcome:1', 'message:ev-msg-1', undefined, { nextMode: 'latest' })).toBe(true)
    expect(isLocalSliceRecoveryAcceptable(w, 'community-welcome:1', 'message:ev-msg-1', undefined, { nextMode: 'around' })).toBe(true)
    expect(isLocalSliceRecoveryAcceptable(window([msg(9)]), 'community-welcome:1', 'message:ev-msg-1', undefined, { nextMode: 'around' })).toBe(false)
  })

  it('recovers cacheOnly older miss around the current reading anchor (not index 0) and rejects tokenless windows', async () => {
    const events = Array.from({ length: 40 }, (_, i) => msg(i + 1))
    const localSlice: ArkmeUnifiedTimelineWindow = { ...window(events), windowTokens: [] }

    // User scrolled to item #21: anchoring around #21 covers visible row #21 in one single around call.
    const read = vi.fn(async () => page({ ...window(events.slice(1, 40)), olderCursor: 'srv-older-1', newerHasMore: true }))
    const recovered = await recoverLocalOnlyOlderWindow(localSlice, read, signal(), () => 'message:ev-msg-21')
    expect(read).toHaveBeenCalledExactlyOnceWith({ unified: { mode: 'around', itemUid: 'rec-21', recordOwnerUserId: 2 } })
    expect(recovered.rebuiltAround).toBe(true)
    expect(recovered.page.unified?.windowTokens).toEqual(['window'])
    expect(recovered.page.unified?.olderCursor).toBe('srv-older-1')

    // Tokenless response must be rejected so cacheOnly pagination cannot loop.
    const tokenless = vi.fn(async () => page({ ...window(events), windowTokens: [] }))
    await expect(recoverLocalOnlyOlderWindow(localSlice, tokenless, signal(), () => 'message:ev-msg-21'))
      .rejects.toThrow('已保留当前阅读位置，暂时无法加载更早消息')

    // Without a reading anchor, falls back to earliest anchorable event (index 0).
    const readOldest = vi.fn(async () => page(window(events.slice(0, 20))))
    await recoverLocalOnlyOlderWindow(localSlice, readOldest, signal())
    expect(readOldest).toHaveBeenCalledExactlyOnceWith({ unified: { mode: 'around', itemUid: 'rec-1', recordOwnerUserId: 2 } })
  })

  it('distinguishes chat_timeline_anchor_not_found from bare 2001 revocation in invalidatesTimelineAccess', () => {
    const anchorMissing = new ArkmeClientError({
      code: 'arkme-code-2001',
      message: '锚点不存在',
      retryable: false,
      reason: 'chat_timeline_anchor_not_found',
    })
    const bareRevoked = new ArkmeClientError({
      code: 'arkme-code-2001',
      message: '会话不存在或无权访问',
      retryable: false,
    })
    expect(invalidatesTimelineAccess(anchorMissing, true)).toBe(false)
    expect(invalidatesTimelineAccess(anchorMissing, false)).toBe(false)
    expect(invalidatesTimelineAccess(bareRevoked, true)).toBe(true)
    expect(invalidatesTimelineAccess(bareRevoked, false)).toBe(false)
  })

  it('requires a visible intersecting surviving row when committing a fallback replacement (R5-002)', () => {
    const card = worldCard('world-1', 1)
    const m2 = msg(2)
    const prev = { ...window([card, m2]), windowTokens: [] }
    const nextAuth = window([m2])
    nextAuth.sources.find(s => s.source === 'world_public')!.status = 'not_applicable'

    // Card is the only visible row; fallback m2 is offscreen -> must reject replacement.
    expect(resolveLocalSliceCommitViewport({
      previousWindow: prev,
      previousMode: 'latest',
      nextWindow: nextAuth,
      nextMode: 'around',
      rebuiltFromLocalOlder: false,
      viewport: { scrollTop: 200, stickToBottom: false, anchorId: 'world-1', anchorOffset: 20 },
      unmountedVirtualScroll: false,
      liveDomReady: true,
      visibleRows: [{ anchorId: 'world-1', anchorOffset: 20 }],
      preferredFallbackAnchorId: 'message:ev-msg-2',
    })).toEqual({ acceptable: false })

    // Community-welcome is the only visible row in around mode -> must reject replacement.
    expect(resolveLocalSliceCommitViewport({
      previousWindow: prev,
      previousMode: 'latest',
      nextWindow: nextAuth,
      nextMode: 'around',
      rebuiltFromLocalOlder: false,
      viewport: { scrollTop: 100, stickToBottom: false, anchorId: 'community-welcome:1', anchorOffset: 10 },
      unmountedVirtualScroll: false,
      liveDomReady: true,
      visibleRows: [{ anchorId: 'community-welcome:1', anchorOffset: 10 }],
      preferredFallbackAnchorId: 'message:ev-msg-2',
    })).toEqual({ acceptable: false })

    // Once m2 intersects the viewport, commit directly with m2's measured live pixel offset.
    expect(resolveLocalSliceCommitViewport({
      previousWindow: prev,
      previousMode: 'latest',
      nextWindow: nextAuth,
      nextMode: 'around',
      rebuiltFromLocalOlder: false,
      viewport: { scrollTop: 240, stickToBottom: false, anchorId: 'world-1', anchorOffset: -180 },
      unmountedVirtualScroll: false,
      liveDomReady: true,
      visibleRows: [
        { anchorId: 'world-1', anchorOffset: -180 },
        { anchorId: 'message:ev-msg-2', anchorOffset: 220 },
      ],
      preferredFallbackAnchorId: 'message:ev-msg-2',
    })).toEqual({
      acceptable: true,
      viewport: { scrollTop: 240, stickToBottom: false, anchorId: 'message:ev-msg-2', anchorOffset: 220 },
    })

    // Cold-start keeps persisted viewport when original anchor survives; rejects unmeasured offscreen fallback.
    expect(resolveLocalSliceCommitViewport({
      previousWindow: prev,
      previousMode: 'around',
      nextWindow: nextAuth,
      nextMode: 'around',
      rebuiltFromLocalOlder: false,
      viewport: { scrollTop: 500, stickToBottom: false, anchorId: 'message:ev-msg-2', anchorOffset: 40 },
      unmountedVirtualScroll: false,
      liveDomReady: false,
    })).toEqual({
      acceptable: true,
      viewport: { scrollTop: 500, stickToBottom: false, anchorId: 'message:ev-msg-2', anchorOffset: 40 },
    })
    expect(resolveLocalSliceCommitViewport({
      previousWindow: prev,
      previousMode: 'around',
      nextWindow: nextAuth,
      nextMode: 'around',
      rebuiltFromLocalOlder: false,
      viewport: { scrollTop: 500, stickToBottom: false, anchorId: 'world-1', anchorOffset: 40 },
      unmountedVirtualScroll: false,
      liveDomReady: false,
      preferredFallbackAnchorId: 'message:ev-msg-2',
    })).toEqual({ acceptable: false })
  })
})
