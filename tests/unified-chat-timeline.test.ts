import { describe, expect, it, vi } from 'vitest'
import { CHAT_TIMELINE_SOURCES, compareUnifiedTimelineEvents, mergeUnifiedTimelineWindow, type ArkmeUnifiedTimelineEvent, type ArkmeUnifiedTimelineWindow } from '../src/unified-chat-timeline.js'
import { parseUnifiedTimelineResponse, UnifiedChatTimelineService } from '../src/services/unified-chat-timeline-service.js'
import { ChatService } from '../src/services/chat-service.js'
import { ArkmeUpstreamResponseError } from '../src/services/service.js'
import { OfflineContextService } from '../src/services/offline-context-service.js'

const statuses = () => CHAT_TIMELINE_SOURCES.map(source => ({ source, status: 'ready' as const, itemCount: 0 }))
function response() { return { protocol_version: 3, chat_session_uid: 'chat', timeline_items: [], sources: statuses().map(s => ({ source: s.source, status: s.status, item_count: 0 })), complete: true, window_token: 'window', has_more: false, older_has_more: false, newer_has_more: false } }
function event(eventId: string, source: ArkmeUnifiedTimelineEvent['source'] = 'messages', occurredAtMillis = 10): ArkmeUnifiedTimelineEvent {
  return { eventId, source, occurredAtMillis, orderTie: eventId, contentStatus: 'available', kind: 'notice', text: eventId }
}
function window(events: ArkmeUnifiedTimelineEvent[] = []): ArkmeUnifiedTimelineWindow {
  return { protocolVersion: 2, events, sources: statuses(), complete: true, windowTokens: ['window'], olderCursor: 'older', newerCursor: 'newer', olderHasMore: true, newerHasMore: false, hasMore: false }
}
describe('unified timeline owner contract', () => {
  it('does not queue a local cache lookup behind a network owner', async () => {
    const owner = vi.fn(async () => { throw new Error('network admission reached') })
    const service = new UnifiedChatTimelineService({ requireSession: async () => ({ userId: 1 }), config: { environment: 'test' },
      stateStore: { uniqueCode: async () => 'key' }, runCompositeOwnerRead: owner } as never,
      { openSourceRef: async () => ({ kind: 'private_chat', ownerRef: 'chat' }), sourceItem: async () => ({ kind: 'private_chat' }) } as never,
      {} as never, {} as never)
    try {
      await expect(service.read('ref', { cacheOnly: true })).rejects.toMatchObject({ code: 'chat-timeline-cache-miss' })
      expect(owner).not.toHaveBeenCalled()
    } finally { service.dispose() }
  })

  it('revalidates an existing window behind interactive opening and history reads', async () => {
    const post = vi.fn().mockResolvedValue(response())
    const service = new UnifiedChatTimelineService({ requireSession: async () => ({ userId: 1 }), config: { environment: 'test' }, stateStore: { uniqueCode: async () => 'key' }, authenticatedChatPost: post } as never,
      { openSourceRef: async () => ({ kind: 'private_chat', ownerRef: 'chat' }), sourceItem: async () => ({ kind: 'private_chat' }) } as never,
      { projectChatTimelineItems: async () => [] } as never, {} as never)
    const initial = await service.read('ref')
    await service.read('ref', { mode: 'refresh', windowTokens: initial.unified!.windowTokens })
    await service.read('ref', {}, undefined, true)
    expect(post.mock.calls.map(call => call[4].lane)).toEqual(['interactive-read', 'background-read', 'background-read'])
    expect(post.mock.calls[0]?.[1]).toEqual(post.mock.calls[2]?.[1])
    service.dispose()
  })
  it('retains the reverse server total order including same-time source priority and World ties', () => {
    const events = [event('b', 'world_public'), event('a', 'world_public'), event('a'), event('b')].sort(compareUnifiedTimelineEvents)
    expect(events.map(e => `${e.source}:${e.eventId}`)).toEqual(['world_public:b', 'world_public:a', 'messages:a', 'messages:b'])
  })
  it('refreshes stable content, retains gaps and retires not-applicable sources without changing frontiers', () => {
    const before = window([event('old'), event('gap', 'interwoven'), event('retired', 'wechat_import')])
    const next = window([{ ...event('old'), text: 'edited' }])
    next.sources.find(s => s.source === 'interwoven')!.status = 'gap'
    next.sources.find(s => s.source === 'wechat_import')!.status = 'not_applicable'
    next.complete = false
    next.olderCursor = 'refresh-boundary'
    const merged = mergeUnifiedTimelineWindow(before, next, 'refresh')
    expect(merged.events.map(e => e.eventId)).toEqual(['gap', 'old'])
    expect(merged.events.at(-1)).toMatchObject({ text: 'edited' })
    expect(merged.olderCursor).toBe('older')
  })
  it('rejects missing completeness, wrong scope and missing continuation rather than presenting empty history', () => {
    expect(parseUnifiedTimelineResponse(response(), 'chat').events).toEqual([])
    for (const patch of [{ sources: [] }, { chat_session_uid: 'other' }, { has_more: true }, { protocol_version: 1 }]) {
      expect(() => parseUnifiedTimelineResponse({ ...response(), ...patch }, 'chat')).toThrow()
    }
  })
  it('retains the realtime message identity when the authoritative page replaces its provisional row', async () => {
    const { chatTimelineEventId } = await import('../src/services/timeline-event-id.js')
    const id = chatTimelineEventId('key', 1, 'test', 'chat', 'message:chat:relation')
    const item = { itemUid: 'record', timelineItemKey: 'opaque-relation', timelineEventId: id,
      senderName: '同事', isMe: false, sendAtMillis: 10, title: '', textContent: '正文', status: 1, sequence: 9 }
    const raw = { ...response(), timeline_items: [{ event_id: 'message:chat:relation', kind: 'message', source: 'messages',
      occurred_at: 10, order_tie: 'relation', content_status: 'available', payload: { relation: { rel_uid: 'relation', record_owner_user_id: 2 } } }] }
    const service = new UnifiedChatTimelineService({ requireSession: async () => ({ userId: 1 }), config: { environment: 'test' },
      stateStore: { uniqueCode: async () => 'key' }, authenticatedChatPost: async () => raw } as never,
      { openSourceRef: async () => ({ kind: 'private_chat', ownerRef: 'chat' }), sourceItem: async () => ({ kind: 'private_chat' }),
        chatTimelineItemKey: async () => 'opaque-relation' } as never,
      { projectChatTimelineItems: async () => [item] } as never, {} as never)
    const result = await service.read('ref')
    expect(result.unified?.events[0]).toMatchObject({ eventId: id, orderTie: 'relation', item: { timelineEventId: id } })
    expect(chatTimelineEventId('key', 1, 'prod', 'chat', 'message:chat:relation')).not.toBe(id)
    expect(chatTimelineEventId('key', 2, 'test', 'chat', 'message:chat:relation')).not.toBe(id)
  })
  it.each([2, '6690025278483443577'] as const)('loads a full message page with exact offline-context owner %s', async owner => {
    const item = { itemUid: 'record', timelineItemKey: 'opaque-relation', senderName: 'Bot', isMe: false,
      sendAtMillis: 10, title: '', textContent: 'build notification', status: 1, sequence: 9 }
    const raw = { ...response(), timeline_items: [{ event_id: 'message:chat:relation', kind: 'message', source: 'messages',
      occurred_at: 10, order_tie: 'relation', content_status: 'available', payload: { relation: { rel_uid: 'relation', record_owner_user_id: owner } } }] }
    const runtime = { requireSession: async () => ({ userId: 1 }), config: { environment: 'test' },
      stateStore: { uniqueCode: async () => 'key' }, subscribeAccountScope: () => () => {}, authenticatedChatPost: async () => raw }
    const source = { openSourceRef: async () => ({ kind: 'group_chat', ownerRef: 'chat' }),
      sourceItem: async () => ({ kind: 'group_chat' }), chatTimelineItemKey: async () => 'opaque-relation' }
    const contexts = new OfflineContextService(runtime as never, source as never)
    const service = new UnifiedChatTimelineService(runtime as never, source as never,
      { projectChatTimelineItems: async () => [item] } as never, {} as never, undefined, contexts)
    try {
      const page = await service.read('ref')
      expect(page.unified?.complete).toBe(true)
      expect(page.items).toHaveLength(1)
      expect(page.items[0]?.recordOwnerUserId).toBe(owner)
      expect(await contexts.messageAnchor(page.items[0]!.offlineContextMessageRef!, 'chat'))
        .toEqual({ record_uid: 'record', record_owner_user_id: owner })
    } finally { service.dispose(); contexts.dispose() }
  })
  it.each(['initial', 'older'] as const)('keeps %s history readable when Bot IDs exceed offline-context limits', async mode => {
    const record = 'r'.repeat(210), relation = 'm'.repeat(215), owner = '6690025278483443577'
    const items = [{ itemUid: record, timelineItemKey: relation, senderName: 'Bot', isMe: false,
      sendAtMillis: 10, title: '', textContent: 'build notification', status: 1, sequence: 9 },
    { itemUid: 'ordinary-record', timelineItemKey: 'ordinary-relation', senderName: '同事', isMe: false,
      sendAtMillis: 9, title: '', textContent: 'previous message', status: 1, sequence: 8 }]
    const raw = { ...response(), older_has_more: true, has_more: true, older_cursor: 'next', next_cursor: 'next',
      timeline_items: items.map(item => ({ event_id: item.timelineItemKey, kind: 'message', source: 'messages',
        occurred_at: item.sendAtMillis, order_tie: item.timelineItemKey, content_status: 'available',
        payload: { relation: { rel_uid: item.timelineItemKey, record_uid: item.itemUid, record_owner_user_id: owner } } })) }
    const runtime = { requireSession: async () => ({ userId: 1 }), config: { environment: 'test' },
      stateStore: { uniqueCode: async () => 'key' }, subscribeAccountScope: () => () => {}, authenticatedChatPost: vi.fn(async () => raw) }
    const source = { openSourceRef: async () => ({ kind: 'group_chat', ownerRef: 'chat' }),
      sourceItem: async () => ({ kind: 'group_chat' }), chatTimelineItemKey: async (_user: number, _chat: string, id: string) => id }
    const contexts = new OfflineContextService(runtime as never, source as never)
    const service = new UnifiedChatTimelineService(runtime as never, source as never,
      { projectChatTimelineItems: async () => items } as never, {} as never, undefined, contexts)
    try {
      const initial = await service.read('ref')
      const page = mode === 'older' ? await service.read('ref', { mode, cursor: initial.unified!.olderCursor }) : initial
      expect(page.unified?.complete).toBe(true)
      expect(page.items.map(item => item.itemUid)).toEqual(['ordinary-record', record])
      expect(page.items[1]).not.toHaveProperty('offlineContextMessageRef')
      expect(page.items[0]?.offlineContextMessageRef).toBeTruthy()
      expect(page.unified?.olderHasMore).toBe(true)
      expect(page.unified?.olderCursor).toBeTruthy()
      expect(runtime.authenticatedChatPost.mock.calls).toHaveLength(mode === 'older' ? 2 : 1)
    } finally { service.dispose(); contexts.dispose() }
  })
  it.each([
    ['group_chat', false, true, '群内昵称撤回了一条消息'],
    ['group_chat', true, true, '你撤回了一条消息'],
    ['private_chat', false, true, '对方撤回了一条消息'],
    ['group_chat', false, false, '对方撤回了一条消息'],
  ])('projects recall identity for %s, own=%s, identity=%s', async (kind, own, identity, text) => {
    const runtime = { requireSession: async () => ({ userId: 1 }), config: { environment: 'test' },
      stateStore: { uniqueCode: async () => 'key' }, authenticatedChatPost: async () => ({ ...response(), timeline_items: [
        { event_id: 'recall', source: 'messages', kind: 'message_recalled', occurred_at: 10, order_tie: 'r', content_status: 'unavailable',
          payload: { own, ...(identity ? { sender_user_id: 2001, display_name_snapshot: '群内昵称' } : {}) } },
      ] }) }
    const chat = new ChatService(runtime as never, {} as never, {} as never, {} as never, {} as never, {} as never, {} as never, {} as never, {} as never)
    const project = vi.spyOn(chat, 'projectChatTimelineItems').mockResolvedValue([])
    const service = new UnifiedChatTimelineService(runtime as never,
      { openSourceRef: async () => ({ kind, ownerRef: 'chat' }), sourceItem: async () => ({ kind }) } as never, chat, {} as never)
    try {
      const page = await service.read('ref')
      expect(page.items).toEqual([])
      expect(project.mock.calls[0]?.[0]).toEqual([])
      const notice = page.unified!.events[0]!
      expect(notice).toMatchObject({ kind: 'notice', text, contentStatus: 'unavailable' })
      if (kind === 'group_chat' && identity) {
        expect(notice).toMatchObject({ recallSender: { senderName: '群内昵称', isMe: own, memberRef: expect.stringMatching(/^arkme-chat-member/) } })
        expect(JSON.stringify(page)).not.toContain('sender_user_id')
      } else expect(notice).not.toHaveProperty('recallSender')
    } finally { service.dispose() }
  })
  it('preserves confirmed missing message slots without exposing their payload', async () => {
    const raw = { ...response(), timeline_items: [{ event_id: 'm', kind: 'message', source: 'messages', occurred_at: 10, order_tie: 'm', content_status: 'unavailable', payload: { record: { status: 2 }, secret: 'do not expose' } }] }
    const post = vi.fn().mockResolvedValue(raw)
    const service = new UnifiedChatTimelineService({ requireSession: async () => ({ userId: 1 }), config: { environment: 'test' }, stateStore: { uniqueCode: async () => 'key' }, authenticatedChatPost: post } as never,
      { openSourceRef: async () => ({ kind: 'private_chat', ownerRef: 'chat' }), sourceItem: async () => ({ kind: 'private_chat' }) } as never,
      { projectChatTimelineItems: async () => [] } as never, {} as never)
    const result = await service.read('ref')
    expect(post.mock.calls[0]?.[0]).toBe('/api/v1/chat/timeline/unified/v3')
    expect(result.items).toEqual([])
    expect(result.unified?.events).toEqual([expect.objectContaining({ kind: 'notice', contentStatus: 'unavailable', text: '原消息未找到', hidden: true })])
    expect(JSON.stringify(result)).not.toContain('do not expose')
  })
  it.each(['interwoven', 'world_public', 'wechat_import'] as const)('keeps an unclassified %s failure retryable without blocking the rest of the page', async sourceKind => {
    const raw = { ...response(), timeline_items: [{ event_id: 'pending', source: sourceKind, kind: 'group', occurred_at: 10,
      order_tie: 'pending', content_status: 'unavailable', payload: {} }] }
    const service = new UnifiedChatTimelineService({ requireSession: async () => ({ userId: 1 }), config: { environment: 'test' },
      stateStore: { uniqueCode: async () => 'key' }, authenticatedChatPost: async () => raw } as never,
      { openSourceRef: async () => ({ kind: 'private_chat', ownerRef: 'chat' }), sourceItem: async () => ({ kind: 'private_chat' }) } as never,
      { projectChatTimelineItems: async () => [] } as never, {} as never)
    try {
      const page = await service.read('ref')
      expect(page.unified?.events[0]).toMatchObject({ kind: 'notice', text: '关联内容加载失败', retryable: true })
      expect(page.unified?.complete).toBe(false)
      expect(page.unified?.sources.find(source => source.source === sourceKind)?.status).toBe('gap')
    }
    finally { service.dispose() }
  })
  it('projects public publications as compact, restart-safe references without copying their full text', async () => {
    const raw = { ...response(), timeline_items: [{ event_id: 'world', kind: 'world_public', source: 'world_public', occurred_at: 10, order_tie: 'world', content_status: 'available', payload: { record_uid: 'private-locator', nick_name: '小明', text_content: 'very long public body' } }] }
    const service = new UnifiedChatTimelineService({ requireSession: async () => ({ userId: 1 }), config: { environment: 'test' }, stateStore: { uniqueCode: async () => 'key' }, authenticatedChatPost: async () => raw } as never,
      { openSourceRef: async () => ({ kind: 'private_chat', ownerRef: 'chat' }), sourceItem: async () => ({ kind: 'private_chat' }) } as never,
      { projectChatTimelineItems: async () => [] } as never, {} as never)
    const result = await service.read('ref')
    expect(result.unified?.events[0]).toMatchObject({ kind: 'world-public', authorName: '小明', recordRef: expect.stringMatching(/^atw1\./) })
    expect(JSON.stringify(result)).not.toContain('very long public body')
    expect(JSON.stringify(result)).not.toContain('private-locator')
  })
  it('classifies only the precise owner recovery reason and never invokes legacy reads', async () => {
    const post = vi.fn().mockRejectedValue(new ArkmeUpstreamResponseError('arkme-code-2002', 'bad', false, 502, { reason: 'chat_timeline_window_invalid' }))
    const service = new UnifiedChatTimelineService({ requireSession: async () => ({ userId: 1 }), config: { environment: 'test' }, stateStore: { uniqueCode: async () => 'key' }, authenticatedChatPost: post } as never,
      { openSourceRef: async () => ({ kind: 'group_chat', ownerRef: 'chat' }), sourceItem: async () => ({ kind: 'group_chat' }) } as never, {} as never, {} as never)
    await expect(service.read('ref')).rejects.toMatchObject({ code: 'chat-timeline-window-invalid' })
    post.mockRejectedValue(new ArkmeUpstreamResponseError('arkme-code-2002', 'bad', false, 502, { reason: 'other' }))
    await expect(service.read('ref')).rejects.toMatchObject({ code: 'arkme-code-2002' })
    expect(post.mock.calls.every(call => call[0] === '/api/v1/chat/timeline/unified/v3')).toBe(true)
  })
})


describe('unified member join names', () => {
  function setup(payloads: Record<string, unknown>[], lookup = vi.fn(async (_ids: readonly number[], _session: unknown, _signal?: AbortSignal) => new Map([[7, { displayName: '小明' }], [8, { displayName: '小红' }]]))) {
    const session = { userId: 1, accessToken: 'fixture', refreshToken: 'fixture' }
    const raw = { ...response(), timeline_items: payloads.map((payload, index) => ({
      event_id: `join-${index}`, kind: 'member_join', source: 'group_metadata', occurred_at: 1700000000000 + index,
      order_tie: `join-${index}`, content_status: 'available', payload,
    })) }
    const post = vi.fn(async () => raw)
    const runtime = { requireSession: async () => session, config: { environment: 'test' }, stateStore: { uniqueCode: async () => 'key' }, authenticatedChatPost: post }
    const source = { openSourceRef: async () => ({ kind: 'group_chat', ownerRef: 'chat' }), sourceItem: async () => ({ kind: 'group_chat' }) }
    const chat = new ChatService(runtime as never, source as never, { publicProfileSummariesByUserIds: lookup } as never,
      {} as never, {} as never, {} as never, {} as never, {} as never, {} as never)
    vi.spyOn(chat, 'projectChatTimelineItems').mockResolvedValue([])
    return { service: new UnifiedChatTimelineService(runtime as never, source as never, chat, {} as never), lookup, post }
  }
  it('hydrates missing roster snapshots once per page and preserves group nicknames', async () => {
    const { service, lookup, post } = setup([
      { user_id: 7, display_name_snapshot: '', group_display_name: '', extra_json: {} },
      { user_id: 8, display_name_snapshot: '', group_display_name: '', extra_json: {} },
      { user_id: 9, display_name_snapshot: '旧名称', group_display_name: '群内昵称', extra_json: {} },
    ])
    const signal = new AbortController().signal
    const page = await service.read('ref', {}, signal)
    expect(page.unified?.events.map(event => event.kind === 'member-join' ? event.item.invitees[0]?.displayName : event.kind)).toEqual(['小明', '小红', '群内昵称'])
    expect(lookup).toHaveBeenCalledExactlyOnceWith([7, 8], expect.objectContaining({ userId: 1 }), expect.any(AbortSignal))
    expect(post).toHaveBeenCalledTimes(1)
    expect(JSON.stringify(page)).not.toContain('user_id')
  })
  it('keeps invitation details after filling an empty invitee snapshot', async () => {
    const { service } = setup([{ user_id: 7, join_at: 1700000000000, display_name_snapshot: '', group_display_name: '',
      extra_json: { inviter_user_id: 1, inviter_display_name: '群主', join_source_type: 'direct_add' } }])
    const page = await service.read('ref')
    expect(page.unified?.events[0]).toMatchObject({ kind: 'member-join', item: { action: 'direct_add',
      inviter: { displayName: '群主', isSelf: true }, invitees: [{ displayName: '小明', isSelf: false, memberRef: expect.any(String) }] } })
  })
  it.each([['direct_add', 'direct_add'], ['invite_accept', 'invite']] as const)('preserves canonical %s actor and hydrates both names in one batch', async (source, action) => {
    const { service, lookup } = setup([{ user_id: 8, display_name_snapshot: '', group_display_name: '',
      extra_json: { join_source: source, join_actor_user_id: 7 } }])
    const page = await service.read('ref')
    expect(page.unified?.events[0]).toMatchObject({ kind: 'member-join', item: { action,
      inviter: { displayName: '小明', memberRef: expect.any(String), isSelf: false },
      invitees: [{ displayName: '小红', memberRef: expect.any(String), isSelf: false }] } })
    expect(lookup).toHaveBeenCalledExactlyOnceWith([8, 7], expect.any(Object), expect.any(AbortSignal))
  })
  it('uses an inviter group nickname available in the same page without extra reads', async () => {
    const { service, lookup } = setup([
      { user_id: 7, group_display_name: '群主昵称', extra_json: {} },
      { user_id: 8, group_display_name: '成员昵称', extra_json: JSON.stringify({ join_source: 'invite_accept', inviter_user_id: 7 }) },
    ])
    expect((await service.read('ref')).unified?.events[1]).toMatchObject({ kind: 'member-join', item: {
      action: 'invite', inviter: { displayName: '群主昵称', memberRef: expect.any(String) }, invitees: [{ displayName: '成员昵称' }],
    } })
    expect(lookup).not.toHaveBeenCalled()
  })
  it('does not request profiles when names are already present', async () => {
    const { service, lookup } = setup([{ user_id: 7, group_display_name: '群昵称', extra_json: {} }])
    expect((await service.read('ref')).unified?.events[0]).toMatchObject({ kind: 'member-join', item: { action: 'join', invitees: [{ displayName: '群昵称', memberRef: expect.any(String) }] } })
    expect(lookup).not.toHaveBeenCalled()
  })
  it('deduplicates missing members in a full page', async () => {
    const { service, lookup } = setup(Array.from({ length: 100 }, () => ({ user_id: 7, extra_json: {} })))
    expect((await service.read('ref')).unified?.events).toHaveLength(100)
    expect(lookup).toHaveBeenCalledTimes(1)
    expect(lookup.mock.calls[0]?.[0]).toEqual([7])
  })
  it('keeps the timeline readable on profile failure without showing raw IDs', async () => {
    const lookup = vi.fn().mockRejectedValue(new Error('unavailable'))
    const { service } = setup([{ user_id: 7, extra_json: {} }], lookup)
    expect((await service.read('ref')).unified?.events[0]).toMatchObject({ kind: 'member-join', item: { action: 'join', invitees: [{ displayName: '群成员' }] } })
    expect(lookup).toHaveBeenCalledTimes(1)
  })
  it('propagates cancellation during name hydration', async () => {
    const controller = new AbortController()
    const lookup = vi.fn().mockImplementation(async () => { controller.abort(); throw controller.signal.reason })
    const { service } = setup([{ user_id: 7, extra_json: {} }], lookup)
    await expect(service.read('ref', {}, controller.signal)).rejects.toMatchObject({ name: 'AbortError' })
  })

  it('falls back to default member name when join profile lookup exceeds the 400ms budget', async () => {
    vi.useFakeTimers()
    try {
      let lookupSignal: AbortSignal | undefined
      const lookup = vi.fn((_ids: number[], _session: unknown, signal?: AbortSignal) => {
        lookupSignal = signal
        return new Promise<Map<number, { displayName: string }>>((_, reject) => {
          signal?.addEventListener('abort', () => reject(signal.reason), { once: true })
        })
      })
      const { service } = setup([{ user_id: 7, extra_json: {} }], lookup)
      const pending = service.read('ref')
      await vi.advanceTimersByTimeAsync(400)
      const page = await pending
      expect(lookupSignal?.aborted).toBe(true)
      expect(page.unified?.events[0]).toMatchObject({ kind: 'member-join', item: { invitees: [{ displayName: '群成员' }] } })
      service.dispose()
    } finally {
      vi.useRealTimers()
    }
  })

  it('uses a tighter 30ms profile budget for newer pagination member joins', async () => {
    vi.useFakeTimers()
    try {
      let lookupSignal: AbortSignal | undefined
      const lookup = vi.fn((_ids: number[], _session: unknown, signal?: AbortSignal) => {
        lookupSignal = signal
        return new Promise<Map<number, { displayName: string }>>((_, reject) => {
          signal?.addEventListener('abort', () => reject(signal.reason), { once: true })
        })
      })
      const post = vi.fn(async () => ({ ...response(), newer_cursor: 'next-newer', timeline_items: [{
        event_id: 'join-7', kind: 'member_join', source: 'group_metadata', occurred_at: 1700000000000,
        order_tie: 'join-7', content_status: 'available', payload: { user_id: 7, extra_json: {} },
      }] }))
      const chat = new ChatService({ requireSession: async () => ({ userId: 1 }), config: { environment: 'test' },
        stateStore: { uniqueCode: async () => 'key' } } as never, {} as never, { publicProfileSummariesByUserIds: lookup, prefetchTimelineAvatars: vi.fn() } as never, {} as never)
      const service = new UnifiedChatTimelineService({ requireSession: async () => ({ userId: 1 }), config: { environment: 'test' },
        stateStore: { uniqueCode: async () => 'key' }, authenticatedChatPost: post } as never,
        { openSourceRef: async () => ({ kind: 'group_chat', ownerRef: 'chat' }), sourceItem: async () => ({ kind: 'group_chat' }) } as never,
        chat as never, {} as never)
      try {
        const initPending = service.read('ref')
        await vi.advanceTimersByTimeAsync(400)
        const initial = await initPending
        lookupSignal = undefined
        const newerPending = service.read('ref', { mode: 'newer', cursor: initial.unified!.newerCursor! })
        await vi.advanceTimersByTimeAsync(30)
        const page = await newerPending
        expect(lookupSignal?.aborted).toBe(true)
        expect(page.unified?.events[0]).toMatchObject({ kind: 'member-join', item: { invitees: [{ displayName: '群成员' }] } })
        expect(page.cache).toMatchObject({ persistence: 'deferred', stale: true, memberProfilesPending: true })
        // A 400ms compensation refresh that ALSO times out keeps memberProfilesPending=true and never commits generic names.
        expect(initial.cache).toMatchObject({ persistence: 'deferred', stale: true, memberProfilesPending: true })
        const refreshPending = service.read('ref', { mode: 'refresh', windowTokens: page.unified!.windowTokens })
        await vi.advanceTimersByTimeAsync(400)
        const refreshed = await refreshPending
        expect(refreshed.unified?.events[0]).toMatchObject({ kind: 'member-join', item: { invitees: [{ displayName: '群成员' }] } })
        expect(refreshed.cache).toMatchObject({ persistence: 'deferred', stale: true, memberProfilesPending: true })
      } finally { service.dispose() }
    } finally {
      vi.useRealTimers()
    }
  })

  it('preserves real member join names on newer pagination when profiles resolve within the 30ms budget', async () => {
    const lookup = vi.fn(async () => new Map([[7, { displayName: '缓存命中成员' }]]))
    const post = vi.fn(async () => ({ ...response(), newer_cursor: 'next-newer', timeline_items: [{
      event_id: 'join-7', kind: 'member_join', source: 'group_metadata', occurred_at: 1700000000000,
      order_tie: 'join-7', content_status: 'available', payload: { user_id: 7, extra_json: {} },
    }] }))
    const chat = new ChatService({ requireSession: async () => ({ userId: 1 }), config: { environment: 'test' },
      stateStore: { uniqueCode: async () => 'key' } } as never, {} as never, { publicProfileSummariesByUserIds: lookup, prefetchTimelineAvatars: vi.fn() } as never, {} as never)
    const service = new UnifiedChatTimelineService({ requireSession: async () => ({ userId: 1 }), config: { environment: 'test' },
      stateStore: { uniqueCode: async () => 'key' }, authenticatedChatPost: post } as never,
      { openSourceRef: async () => ({ kind: 'group_chat', ownerRef: 'chat' }), sourceItem: async () => ({ kind: 'group_chat' }) } as never,
      chat as never, {} as never)
    try {
      const initial = await service.read('ref')
      const page = await service.read('ref', { mode: 'newer', cursor: initial.unified!.newerCursor! })
      expect(page.unified?.events[0]).toMatchObject({ kind: 'member-join', item: { invitees: [{ displayName: '缓存命中成员' }] } })
      expect(page.cache?.stale).toBe(false)
    } finally { service.dispose() }
  })

  it('defers caching on fast profile lookup failure during newer pagination and keeps 400ms budget for older', async () => {
    vi.useFakeTimers()
    try {
      const lookup = vi.fn().mockRejectedValueOnce(new Error('fast network error'))
        .mockImplementationOnce((_ids: number[], _session: unknown, signal?: AbortSignal) => new Promise<Map<number, { displayName: string }>>((resolve, reject) => {
          signal?.addEventListener('abort', () => reject(signal.reason), { once: true })
          setTimeout(() => resolve(new Map([[7, { displayName: '历史成员' }]])), 50)
        }))
      const post = vi.fn(async () => ({ ...response(), newer_cursor: 'next-newer', older_cursor: 'next-older', timeline_items: [{
        event_id: 'join-7', kind: 'member_join', source: 'group_metadata', occurred_at: 1700000000000,
        order_tie: 'join-7', content_status: 'available', payload: { user_id: 7, extra_json: {} },
      }] }))
      const chat = new ChatService({ requireSession: async () => ({ userId: 1 }), config: { environment: 'test' },
        stateStore: { uniqueCode: async () => 'key' } } as never, {} as never, { publicProfileSummariesByUserIds: lookup, prefetchTimelineAvatars: vi.fn() } as never, {} as never)
      const service = new UnifiedChatTimelineService({ requireSession: async () => ({ userId: 1 }), config: { environment: 'test' },
        stateStore: { uniqueCode: async () => 'key' }, authenticatedChatPost: post } as never,
        { openSourceRef: async () => ({ kind: 'group_chat', ownerRef: 'chat' }), sourceItem: async () => ({ kind: 'group_chat' }) } as never,
        chat as never, {} as never)
      try {
        const init = await service.read('ref', { mode: 'initial' })
        // Reset mock for explicit newer fast-fail + older 50ms test
        lookup.mockReset()
        lookup.mockRejectedValueOnce(new Error('fast network error'))
        lookup.mockImplementationOnce((_ids: number[], _session: unknown, signal?: AbortSignal) => new Promise<Map<number, { displayName: string }>>((resolve, reject) => {
          signal?.addEventListener('abort', () => reject(signal.reason), { once: true })
          setTimeout(() => resolve(new Map([[7, { displayName: '历史成员' }]])), 50)
        }))
        const newerPage = await service.read('ref', { mode: 'newer', cursor: init.unified!.newerCursor! })
        expect(newerPage.unified?.events[0]).toMatchObject({ kind: 'member-join', item: { invitees: [{ displayName: '群成员' }] } })
        expect(newerPage.cache).toMatchObject({ persistence: 'deferred', stale: true })

        const olderPending = service.read('ref', { mode: 'older', cursor: init.unified!.olderCursor! })
        await vi.advanceTimersByTimeAsync(50)
        const olderPage = await olderPending
        expect(olderPage.unified?.events[0]).toMatchObject({ kind: 'member-join', item: { invitees: [{ displayName: '历史成员' }] } })
        expect(olderPage.cache?.stale).toBe(false)
      } finally { service.dispose() }
    } finally {
      vi.useRealTimers()
    }
  })

  it.each(['newer', 'older'] as const)('defers human avatars on %s pagination reads for non-delegated chats', async mode => {
    const project = vi.fn(async () => [])
    const post = vi.fn(async () => ({ ...response(), newer_cursor: 'next-newer', older_cursor: 'next-older' }))
    const service = new UnifiedChatTimelineService({ requireSession: async () => ({ userId: 1 }), config: { environment: 'test' },
      stateStore: { uniqueCode: async () => 'key' }, authenticatedChatPost: post } as never,
      { openSourceRef: async () => ({ kind: 'group_chat', ownerRef: 'chat' }), sourceItem: async () => ({ kind: 'group_chat' }) } as never,
      { projectChatTimelineItems: project } as never, {} as never)
    try {
      const initial = await service.read('ref')
      const cursor = mode === 'newer' ? initial.unified!.newerCursor! : initial.unified!.olderCursor!
      project.mockClear()
      await service.read('ref', { mode, cursor })
      expect(project.mock.calls[0]?.[4]).toEqual({ deferHumanAvatars: true })
    } finally { service.dispose() }
  })
})

describe('sealed system event navigation', () => {
 it('uses one exact around request and rejects cross-account, conversation, environment and forged anchors', async () => {
  const { systemTimelineAnchorCodec } = await import('../src/services/system-timeline-anchor.js')
  const ref = systemTimelineAnchorCodec('key', 'test', 1, 'chat').seal('group_metadata', 'group_invite:chat')
  const post = vi.fn(async () => ({ ...response(), timeline_items: [{
    event_id: 'group_invite:chat', source: 'group_metadata', kind: 'group_invite',
    occurred_at: 1700000000000, order_tie: 'invite', content_status: 'available', payload: {},
  }] }))
  const service = new UnifiedChatTimelineService({ requireSession: async () => ({ userId: 1 }), config: { environment: 'test' },
    stateStore: { uniqueCode: async () => 'key' }, authenticatedChatPost: post } as never,
    { openSourceRef: async () => ({ kind: 'group_chat', ownerRef: 'chat' }), sourceItem: async () => ({ kind: 'group_chat' }) } as never,
    { projectChatTimelineItems: async () => [] } as never, {} as never)
  try {
   const page = await service.read('ref', { mode: 'around', systemRef: ref, limit: 40 })
   expect(page.unified?.events[0]).toMatchObject({ kind: 'notice', systemRef: ref })
   expect(post).toHaveBeenCalledTimes(1)
   expect(post.mock.calls[0]).toEqual(expect.arrayContaining([expect.objectContaining({ mode: 'around', anchor_source: 'group_metadata', anchor_id: 'group_invite:chat' })]))
   for (const other of [systemTimelineAnchorCodec('key', 'test', 2, 'chat'), systemTimelineAnchorCodec('key', 'prod', 1, 'chat'), systemTimelineAnchorCodec('key', 'test', 1, 'other'), systemTimelineAnchorCodec('other-key', 'test', 1, 'chat')]) {
    await expect(service.read('ref', { mode: 'around', systemRef: other.seal('group_metadata', 'group_invite:chat') })).rejects.toThrow()
   }
   await expect(service.read('ref', { systemRef: ref })).rejects.toThrow()
   await expect(service.read('ref', { mode: 'around', systemRef: ref, itemUid: 'record', recordOwnerUserId: 1 })).rejects.toThrow()
   expect(post).toHaveBeenCalledTimes(1)
  } finally { service.dispose() }
 })
})

describe('non-mutating conversation access probe (R2-003/R3-002/R3-004)', () => {
  it('verifies access via members/page without touching unified initial/world unread, SQLite latest window or directory preview, and still revokes cache on denial', async () => {
    const { mkdtempSync, rmSync } = await import('node:fs')
    const { join } = await import('node:path')
    const { tmpdir } = await import('node:os')
    const { UnifiedTimelineCache } = await import('../src/unified-timeline-cache.js')
    const { ArkmePluginError } = await import('../src/services/service.js')
    const { ArkmeService } = await import('../src/arkme-service.js')

    const dir = mkdtempSync(join(tmpdir(), 'arkme access probe '))
    let store: InstanceType<typeof UnifiedTimelineCache> | undefined
    const createCache = (directory: string) => {
      store = new UnifiedTimelineCache(directory)
      let closed = false
      return {
        get isClosed() { return closed },
        async call<T>(command: import('../src/timeline-cache-port.js').TimelineCacheCommand): Promise<T> {
          switch (command.kind) {
            case 'reserve': return store!.reserve() as T
            case 'read': return store!.read(command.scope, command.request, command.anchorId, command.latest) as T
            case 'write': {
              const access = { restored: false }
              const ok = store!.write(command.scope, command.request, command.page, command.options, access)
              if (!ok) return false as T
              const readBack = command.readBack ? store!.read(command.scope, command.request) : undefined
              return (access.restored ? { restoredAccess: true, page: readBack } : readBack ?? true) as T
            }
            case 'confirm-access': return store!.confirmAccess(command.scope, command.ticket) as T
            case 'deny-scope': return store!.denyScope(command.scope, command.ticket, command.identity) as T
            case 'retire-windows': store!.retireWindows(command.scope, command.ticket, command.generation); return undefined as T
            case 'invalidate': store!.invalidate(command.scope, command.timelineItemKey, command.terminal, command.refreshOnly); return undefined as T
            case 'invalidate-source': store!.invalidateSource(command.sourceKey, command.timelineItemKey, command.terminal, command.refreshOnly); return undefined as T
            case 'invalidate-all': store!.invalidateAll(); return undefined as T
            case 'sync': return store!.sync(command.command) as T
          }
        },
        close() { closed = true; store?.close() },
      }
    }

    const session = { userId: 1, accessToken: 'tok', refreshToken: 'ref-tok' }
    const initialRaw = {
      ...response(),
      window_token: 'win-with-world',
      timeline_items: [
        {
          event_id: 'world-card-1',
          kind: 'world_public',
          source: 'world_public',
          occurred_at: 1700000001000,
          order_tie: '1',
          content_status: 'available',
          payload: { record_uid: 'world-rec-1', nick_name: '世界作者' },
        },
      ],
    }
    const membersPageRaw = {
      chat_session_uid: 'chat',
      self_role: 3,
      access_kind: 'personal_membership',
      items: [],
      has_more: false,
    }
    let nextProbeOutcome: 'accessible' | 'revoked' = 'accessible'
    const post = vi.fn(async (path: string, _body: Record<string, unknown>, _session: unknown, _signal?: AbortSignal, _options?: Record<string, unknown>) => {
      if (path.startsWith('/api/v1/chat/timeline/unified/')) return initialRaw
      if (path === '/api/v1/chats/members/page') {
        if (nextProbeOutcome === 'revoked') {
          throw new ArkmePluginError('arkme-code-2001', '无权限访问该会话', false, 404)
        }
        return membersPageRaw
      }
      throw new Error(`unexpected path: ${path}`)
    })
    const projectMessages = vi.fn(async () => [])
    const onTimelineAccess = vi.fn()
    const runCompositeOwnerRead = vi.fn(async (_route: string, _params: unknown, op: (signal: AbortSignal) => Promise<unknown>, signal?: AbortSignal) => op(signal ?? new AbortController().signal))
    const sourceItem = { sourceRef: 'ref', sourceKey: 'chat:probe-1', kind: 'private_chat' as const, displayName: '私聊探测对象' }
    const runtime = {
      requireSession: async () => session,
      config: { environment: 'test', fileStateDirectory: dir },
      stateStore: { uniqueCode: async () => 'key' },
      authenticatedChatPost: post,
      runCompositeOwnerRead,
    }
    const sourceService = {
      openSourceRef: async () => ({ kind: 'private_chat', ownerRef: 'chat' }),
      sourceItem: async () => sourceItem,
    }
    const service = new UnifiedChatTimelineService(
      runtime as never,
      sourceService as never,
      { projectChatTimelineItems: projectMessages } as never,
      {} as never,
      createCache,
    )
    service.onTimelineAccess = onTimelineAccess

    try {
      // 1. Seed a committed latest window containing a world_public card in SQLite.
      const committed = await service.read('ref')
      expect(committed.unified?.events.map(e => e.kind)).toEqual(['world-public'])
      expect(committed.cache?.persistence).toBe('committed')
      expect(runCompositeOwnerRead).toHaveBeenCalledTimes(1)

      const beforeLocal = await service.read('ref', { mode: 'initial', cacheOnly: true })
      expect(beforeLocal.unified?.events.map(e => e.kind)).toEqual(['world-public'])

      // 2. Run accessProbe through ArkmeService.readSource: MUST call /api/v1/chats/members/page (never unified initial / MarkRead),
      //    bypass composite & transport coalescing, and skip SQLite write and directory preview.
      projectMessages.mockClear()
      const rememberTimelinePreview = vi.fn()
      const preferConversation = vi.fn()
      const preferChatProjection = vi.fn()
      const withSelfRoleSnapshots = vi.fn(async (page: unknown) => page)
      const probeResult = await ArkmeService.prototype.readSource.call({
        runtime,
        source: sourceService,
        unifiedTimeline: service,
        directory: { rememberTimelinePreview },
        messageSync: { preferConversation },
        realtime: { preferChatProjection },
        withSelfRoleSnapshots,
      }, 'ref', { limit: 100, cursor: { unified: { mode: 'initial', accessProbe: true } } })

      expect(probeResult.items).toEqual([])
      expect(probeResult.cache?.persistence).toBe('deferred')
      expect(runCompositeOwnerRead).toHaveBeenCalledTimes(1)
      expect(post.mock.calls[1]?.[0]).toBe('/api/v1/chats/members/page')
      expect(post.mock.calls[1]?.[1]).toEqual({ chat_session_uid: 'chat', after_user_id: 0, limit: 1, active_only: true })
      expect(post.mock.calls[1]?.[4]).toMatchObject({ bypassCache: true, bypassInFlight: true })
      expect(post.mock.calls[1]?.[4]).not.toHaveProperty('key')
      expect(projectMessages).not.toHaveBeenCalled()
      expect(rememberTimelinePreview).not.toHaveBeenCalled()
      expect(preferConversation).not.toHaveBeenCalled()
      expect(preferChatProjection).not.toHaveBeenCalled()
      expect(withSelfRoleSnapshots).not.toHaveBeenCalled()

      // 3. Unanchored local open MUST still read the original committed latest window with the world_public card!
      const afterProbeLocal = await service.read('ref', { mode: 'initial', cacheOnly: true })
      expect(afterProbeLocal.unified?.events.map(e => e.kind)).toEqual(['world-public'])

      // 4. Invalid accessProbe combinations are rejected before hitting upstream.
      const callsBeforeInvalid = post.mock.calls.length
      await expect(service.read('ref', { mode: 'around', accessProbe: true, itemUid: '1', recordOwnerUserId: 2 }))
        .rejects.toMatchObject({ code: 'chat-timeline-query-invalid' })
      await expect(service.read('ref', { mode: 'initial', cacheOnly: true, accessProbe: true }))
        .rejects.toMatchObject({ code: 'chat-timeline-query-invalid' })
      expect(post.mock.calls.length).toBe(callsBeforeInvalid)

      // 5. When membership is revoked, accessProbe propagates 2001, fires restricted access, and clears SQLite cache.
      nextProbeOutcome = 'revoked'
      await expect(service.read('ref', { mode: 'initial', accessProbe: true }))
        .rejects.toMatchObject({ code: 'arkme-code-2001' })
      expect(onTimelineAccess).toHaveBeenLastCalledWith(1, 'chat:probe-1', 'restricted')
      await expect(service.read('ref', { mode: 'initial', cacheOnly: true }))
        .rejects.toMatchObject({ code: 'chat-timeline-cache-miss' })
    } finally {
      service.dispose()
      rmSync(dir, { recursive: true, force: true })
    }
  })

  it('never joins an in-flight pre-revocation limit=1 initial read or earlier probe, and fences stale grants after revocation (R3-002)', async () => {
    const { mkdtempSync, rmSync } = await import('node:fs')
    const { join } = await import('node:path')
    const { tmpdir } = await import('node:os')
    const { ArkmeRequestCoordinator } = await import('../src/request-coordinator.js')
    const { UnifiedTimelineCache } = await import('../src/unified-timeline-cache.js')
    const { ArkmePluginError } = await import('../src/services/service.js')

    const dir = mkdtempSync(join(tmpdir(), 'arkme probe no-coalesce '))
    let store: InstanceType<typeof UnifiedTimelineCache> | undefined
    const createCache = (directory: string) => {
      store = new UnifiedTimelineCache(directory)
      let closed = false
      return {
        get isClosed() { return closed },
        async call<T>(command: import('../src/timeline-cache-port.js').TimelineCacheCommand): Promise<T> {
          switch (command.kind) {
            case 'reserve': return store!.reserve() as T
            case 'read': return store!.read(command.scope, command.request, command.anchorId, command.latest) as T
            case 'write': {
              const ok = store!.write(command.scope, command.request, command.page, command.options)
              if (!ok) return false as T
              return (command.readBack ? store!.read(command.scope, command.request) : true) as T
            }
            case 'confirm-access': return store!.confirmAccess(command.scope, command.ticket) as T
            case 'deny-scope': return store!.denyScope(command.scope, command.ticket, command.identity) as T
            case 'retire-windows': store!.retireWindows(command.scope, command.ticket, command.generation); return undefined as T
            case 'invalidate': store!.invalidate(command.scope, command.timelineItemKey, command.terminal, command.refreshOnly); return undefined as T
            case 'invalidate-source': store!.invalidateSource(command.sourceKey, command.timelineItemKey, command.terminal, command.refreshOnly); return undefined as T
            case 'invalidate-all': store!.invalidateAll(); return undefined as T
            case 'sync': return store!.sync(command.command) as T
          }
        },
        close() { closed = true; store?.close() },
      }
    }

    const coordinator = new ArkmeRequestCoordinator()
    const session = { userId: 1, accessToken: 'tok', refreshToken: 'ref-tok' }
    let releaseStaleInitial!: () => void
    let releaseStaleProbe!: () => void
    let staleInitialEntered!: () => void
    let staleProbeEntered!: () => void
    const staleInitialStarted = new Promise<void>(resolve => { staleInitialEntered = resolve })
    const staleProbeStarted = new Promise<void>(resolve => { staleProbeEntered = resolve })
    let revoked = false
    let memberProbeCalls = 0
    const onTimelineAccess = vi.fn()

    const runtime = {
      requireSession: async () => session,
      config: { environment: 'test', fileStateDirectory: dir },
      stateStore: { uniqueCode: async () => 'key' },
      authenticatedChatPost: async (path: string, _body: Record<string, unknown>, _session: unknown, signal?: AbortSignal, options: Record<string, unknown> = {}) =>
        await coordinator.run({
          scope: 'test:1',
          lane: (options.lane as 'interactive-read' | 'background-read' | undefined) ?? 'interactive-read',
          service: 'chat',
          ...(typeof options.key === 'string' ? { key: options.key } : {}),
          ...(options.bypassCache === true ? { bypassCache: true } : {}),
          ...(options.bypassInFlight === true ? { bypassInFlight: true } : {}),
          ...(signal ? { signal } : {}),
          operation: async () => {
            if (path.startsWith('/api/v1/chat/timeline/unified/')) {
              staleInitialEntered()
              await new Promise<void>(resolve => { releaseStaleInitial = resolve })
              return response()
            }
            if (path === '/api/v1/chats/members/page') {
              memberProbeCalls += 1
              if (memberProbeCalls === 1) {
                staleProbeEntered()
                await new Promise<void>(resolve => { releaseStaleProbe = resolve })
                return { chat_session_uid: 'chat', self_role: 3, access_kind: 'personal_membership', items: [], has_more: false }
              }
              if (revoked) throw new ArkmePluginError('arkme-code-2001', '无权限访问该会话', false, 404)
              return { chat_session_uid: 'chat', self_role: 3, access_kind: 'personal_membership', items: [], has_more: false }
            }
            throw new Error(`unexpected path: ${path}`)
          },
        }),
    }

    const service = new UnifiedChatTimelineService(
      runtime as never,
      {
        openSourceRef: async () => ({ kind: 'group_chat', ownerRef: 'chat' }),
        sourceItem: async () => ({ sourceRef: 'ref', sourceKey: 'chat:race-1', kind: 'group_chat' }),
      } as never,
      { projectChatTimelineItems: async () => [] } as never,
      {} as never,
      createCache,
    )
    service.onTimelineAccess = onTimelineAccess

    try {
      // 1. Start a pre-revocation limit=1 initial read (e.g. legacy welcome card) AND an earlier accessProbe.
      const pendingInitial = service.read('ref', { mode: 'initial', limit: 1 })
      const pendingEarlierProbe = service.read('ref', { mode: 'initial', accessProbe: true })
      await Promise.all([staleInitialStarted, staleProbeStarted])

      // 2. Revoke membership, then run a post-2001 accessProbe. It must execute independently and deny immediately.
      revoked = true
      await expect(service.read('ref', { mode: 'initial', accessProbe: true }))
        .rejects.toMatchObject({ code: 'arkme-code-2001' })
      expect(memberProbeCalls).toBe(2)
      expect(onTimelineAccess).toHaveBeenLastCalledWith(1, 'chat:race-1', 'restricted')

      // 3. Releasing the earlier pre-revocation responses must be fenced as stale and never restore cached windows.
      releaseStaleInitial()
      releaseStaleProbe()
      await expect(pendingInitial).rejects.toMatchObject({ code: 'chat-timeline-stale' })
      await expect(pendingEarlierProbe).rejects.toMatchObject({ code: 'chat-timeline-stale' })
      await expect(service.read('ref', { mode: 'initial', cacheOnly: true }))
        .rejects.toMatchObject({ code: 'chat-timeline-cache-miss' })
    } finally {
      service.dispose()
      rmSync(dir, { recursive: true, force: true })
    }
  })
})
