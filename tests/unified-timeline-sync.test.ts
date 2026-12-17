import { chmodSync, existsSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { DatabaseSync } from 'node:sqlite'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, expect, it, vi } from 'vitest'
import { UnifiedChatTimelineService } from '../src/services/unified-chat-timeline-service.js'
import { ArkmePluginError } from '../src/services/service-error.js'
import { ArkmeUpstreamResponseError } from '../src/services/service.js'
import { TimelineTokenCodec } from '../src/services/timeline-token.js'
import { chatTimelineEventId } from '../src/services/timeline-event-id.js'
import { UnifiedTimelineCache } from '../src/unified-timeline-cache.js'
import { CHAT_TIMELINE_SOURCES } from '../src/unified-chat-timeline.js'
import type { TimelineCachePort, TimelineCacheCommand } from '../src/timeline-cache-port.js'
import type { ArkmeTimelineItem, ArkmeTimelinePage } from '../src/types.js'
const cleanup: Array<() => void> = []
afterEach(() => { for (const close of cleanup.splice(0)) close() })
const response = (text = 'old', extra = {}) => ({ protocol_version: 3, chat_session_uid: 'chat',
  timeline_items: [{ event_id: 'event', kind: 'wechat_import', source: 'wechat_import', occurred_at: 10, order_tie: 'event', content_status: 'available', payload: { text_content: text } }],
  sources: CHAT_TIMELINE_SOURCES.map(source => ({ source, status: 'ready', item_count: source === 'wechat_import' ? 1 : 0 })),
  complete: true, window_token: 'window', older_has_more: false, newer_has_more: false, has_more: false, newer_cursor: 'tail', ...extra })
function setup(unavailable = false, readbackMissing = false, createPort?: (port: TimelineCachePort) => TimelineCachePort, kind: 'private_chat' | 'group_chat' = 'private_chat') {
  const directory = mkdtempSync(join(tmpdir(), 'arkme timeline sync '))
  const store = new UnifiedTimelineCache(directory)
  let userId = 1
  const post = vi.fn(async (_route?: string, _body?: unknown, _session?: unknown, _signal?: AbortSignal) => response())
  const writes = vi.fn()
  const port: TimelineCachePort = { async call<T>(command: TimelineCacheCommand): Promise<T> {
    if (unavailable) throw new Error('disk failed')
    let result: unknown
    switch (command.kind) {
      case 'sync': result = store.sync(command.command); break
      case 'reserve': result = store.reserve(); break
      case 'invalidate-all': store.invalidateAll(); break
      case 'retire-all-windows': store.retireAllWindows(); break
      case 'deny-scope': result = store.denyScope(command.scope, command.ticket, command.identity); break
      case 'revalidate-access': store.requireAccessRevalidation(command.scope); break
      case 'retire-windows': store.retireWindows(command.scope, command.ticket, command.generation); break
      case 'confirm-access': result = store.confirmAccess(command.scope, command.ticket); break
      case 'read': result = readbackMissing ? undefined : store.read(command.scope, command.request, command.anchorId, command.latest); break
      case 'write': {
        writes(command)
        const access = { restored: false }
        const accepted = store.write(command.scope, command.request, command.page, command.options, access)
        const page = accepted && command.readBack && !readbackMissing ? store.read(command.scope, command.request) : undefined
        result = access.restored && command.readBack ? { restoredAccess: true, page } : accepted && command.readBack ? page : accepted
        break
      }
      case 'invalidate': store.invalidate(command.scope, command.timelineItemKey, command.terminal, command.refreshOnly); break
      case 'invalidate-source': store.invalidateSource(command.sourceKey, command.timelineItemKey, command.terminal, command.refreshOnly); break
    }
    return result as T
  }, close() {} }
  const owner = new UnifiedChatTimelineService({ config: { environment: 'test', fileStateDirectory: directory },
    stateStore: { uniqueCode: async () => 'secret' }, requireSession: async () => ({ userId }), authenticatedChatPost: post } as never,
    { openSourceRef: async () => ({ kind, ownerRef: 'chat' }), sourceItem: async () => ({ sourceRef: 'ref', sourceKey: 'source-key', kind }),
      chatTimelineItemKey: async (_user: number, _chat: string, relation: string) => relation } as never,
    { projectChatTimelineItems: async () => [] } as never, {} as never, () => createPort?.(port) ?? port)
  cleanup.push(() => { owner.dispose(); store.close(); rmSync(directory, { recursive: true, force: true }) })
  return { directory, owner, post, writes, port, store, changeAccount: () => { userId = 2; owner.reset() } }
}
it.each(['arkme-code-2001', 'arkme-code-1004'])('does not restore a rejected initial timeline after resetting the Host or reopening SQLite: %s', async code => {
  const { directory, owner, post } = setup()
  await owner.read('ref')
  expect((await owner.read('ref', { cacheOnly: true })).unified?.events).toHaveLength(1)
  post.mockRejectedValueOnce(new ArkmePluginError(code, '会话不可读取', false, 403))
  await expect(owner.read('ref')).rejects.toMatchObject({ code })
  owner.reset()
  await expect(owner.read('ref', { cacheOnly: true })).rejects.toMatchObject({ code: 'chat-timeline-cache-miss' })
  const reopened = new UnifiedTimelineCache(directory)
  try { expect(reopened.read(JSON.stringify(['test', 1, 'chat']), '', undefined, true)).toBeUndefined() }
  finally { reopened.close() }
  expect(post).toHaveBeenCalledTimes(2)
})

it('forwards only authoritative conversation access decisions to the cross-window sync owner', async () => {
  const { owner, post } = setup()
  const access = vi.fn()
  await owner.read('ref')
  owner.onTimelineAccess = access
  post.mockRejectedValueOnce(new ArkmePluginError('arkme-code-1004', '会话不可读取', false, 403))
  await expect(owner.read('ref')).rejects.toMatchObject({ code: 'arkme-code-1004' })
  expect(access.mock.calls).toEqual([[1, 'source-key', 'restricted']])
  await expect(owner.read('ref', { cacheOnly: true })).rejects.toMatchObject({ code: 'chat-timeline-cache-miss' })
  post.mockRejectedValueOnce(new ArkmePluginError('arkme-http-error', '网关不可用', true, 503))
  await expect(owner.read('ref')).rejects.toMatchObject({ code: 'arkme-http-error' })
  expect(access).toHaveBeenCalledTimes(1)
  await owner.read('ref')
  await owner.read('ref', { cacheOnly: true })
  expect(access.mock.calls).toEqual([[1, 'source-key', 'restricted'], [1, 'source-key', 'accessible', true]])
})

it('retains the confirmed window after a missing around target or a failed upstream connection', async () => {
  const { owner, post } = setup()
  await owner.read('ref')
  post.mockRejectedValueOnce(new ArkmePluginError('arkme-code-2001', '记录不存在', false, 404))
  await expect(owner.read('ref', { mode: 'around', itemUid: 'missing', recordOwnerUserId: 9 })).rejects.toMatchObject({ code: 'arkme-code-2001' })
  post.mockRejectedValueOnce(new ArkmePluginError('arkme-http-error', '网关暂不可用', true, 502))
  await expect(owner.read('ref')).rejects.toMatchObject({ code: 'arkme-http-error' })
  owner.reset()
  expect((await owner.read('ref', { cacheOnly: true })).unified?.events).toHaveLength(1)
})

it('keeps authoritative membership invalidations queued through an overflow of unrelated item revocations', async () => {
  let congested = false
  const delivered: string[] = []
  const { owner, post } = setup(false, false, port => ({
    isClosed: false, close() {},
    async call<T>(command: TimelineCacheCommand): Promise<T> {
      if (congested) throw new Error('worker congested')
      delivered.push(command.kind)
      return port.call<T>(command)
    },
  }))
  await owner.read('ref')
  congested = true
  post.mockRejectedValueOnce(new ArkmePluginError('arkme-code-1004', '会话不可读取', false, 403))
  await expect(owner.read('ref')).rejects.toMatchObject({ code: 'arkme-code-1004' })
  await Promise.all(Array.from({ length: 600 }, (_, i) => owner.invalidate('source-' + i, 'item', true)))
  congested = false
  delivered.length = 0
  await expect(owner.read('ref', { cacheOnly: true })).rejects.toMatchObject({ code: 'chat-timeline-cache-miss' })
  // Since `reserve` failed during congestion (no SQLite ticket), membership revocation degrades safely to
  // non-destructive `revalidate-access` and still survives the 600-item invalidation overflow after `invalidate-all`.
  expect(delivered.slice(0, 2)).toEqual(['invalidate-all', 'revalidate-access'])
})

it('publishes only after the complete refresh and tail are committed, and restarts from that window', async () => {
  const { owner, post, writes } = setup()
  const first = await owner.read('ref')
  expect(first.cache?.persistence).toBe('committed')
  post.mockResolvedValueOnce(response('edited', { has_more: true, next_cursor: 'page-2' }))
    .mockResolvedValueOnce(response('edited')).mockResolvedValueOnce(response('edited'))
  const result = await owner.read('ref', { mode: 'refresh', windowTokens: first.unified!.windowTokens, reconcile: true, newerCursor: first.unified!.newerCursor })
  expect(post).toHaveBeenCalledTimes(4)
  expect(writes).toHaveBeenCalledTimes(2)
  expect(result.cache?.persistence).toBe('committed')
  const local = await owner.read('ref', { cacheOnly: true })
  expect(local.unified?.events[0]).toMatchObject({ text: 'edited' })
  expect(local.cache?.origin).toBe('local')
  expect(post).toHaveBeenCalledTimes(4)
})
it('failure on continuation keeps old data and a single raw refresh page is never a durable checkpoint', async () => {
  const { owner, post, writes } = setup()
  const first = await owner.read('ref')
  post.mockResolvedValueOnce(response('partial', { has_more: true, next_cursor: 'page-2' })).mockRejectedValueOnce(new Error('offline'))
  await expect(owner.read('ref', { mode: 'refresh', windowTokens: first.unified!.windowTokens, reconcile: true })).rejects.toThrow('offline')
  expect(writes).toHaveBeenCalledTimes(1)
  expect((await owner.read('ref', { cacheOnly: true })).unified?.events[0]).toMatchObject({ text: 'old' })
  post.mockResolvedValueOnce(response('partial'))
  expect((await owner.read('ref', { mode: 'refresh', windowTokens: first.unified!.windowTokens })).cache?.persistence).toBe('deferred')
  expect(writes).toHaveBeenCalledTimes(1)
})
it.each(['initial', 'older', 'newer', 'around', 'refresh'].flatMap(mode => [3, undefined, null, 0, 1, '3'].map(status => ({ mode: mode as 'initial' | 'older' | 'newer' | 'around' | 'refresh', status }))))('does not publish or persist unconfirmed hydration $status during $mode', async ({ mode, status }) => {
  const { owner, post, writes } = setup()
  post.mockResolvedValueOnce(response('old', { older_cursor: 'older' }))
  const first = await owner.read('ref')
  const unavailable = response('unused', { timeline_items: Array.from({ length: 40 }, (_, n) => ({
    event_id: `message-${n}`, kind: 'message', source: 'messages', occurred_at: n + 1, order_tie: String(n),
    content_status: 'unavailable', payload: { record: { status } },
  })) })
  post.mockResolvedValueOnce(unavailable)
  const query = mode === 'refresh' ? { mode, reconcile: true, windowTokens: first.unified!.windowTokens }
    : mode === 'older' ? { mode, cursor: first.unified!.olderCursor! }
      : mode === 'newer' ? { mode, cursor: first.unified!.newerCursor! }
        : mode === 'around' ? { mode, itemUid: 'record', recordOwnerUserId: 2 } : { mode }
  await expect(owner.read('ref', query)).rejects.toMatchObject({ code: 'chat-timeline-content-pending', retryable: true })
  expect(writes).toHaveBeenCalledTimes(1)
  expect((await owner.read('ref', { cacheOnly: true })).unified?.events[0]).toMatchObject({ text: 'old' })
  post.mockResolvedValueOnce(response('recovered'))
  expect((await owner.read('ref', query)).unified?.events[0]).toMatchObject({ text: 'recovered' })
  expect(writes).toHaveBeenCalledTimes(2)
})

it.each([2, 4])('continues honoring authoritative unavailable hydration status %s', async status => {
  const { owner, post, writes } = setup()
  post.mockResolvedValueOnce(response('unused', { timeline_items: [{ event_id: 'message', kind: 'message', source: 'messages',
    occurred_at: 1, order_tie: 'message', content_status: 'unavailable', payload: { record: { status } } }] }))
  const page = await owner.read('ref')
  expect(page.unified?.events).toEqual([expect.objectContaining({ contentStatus: 'unavailable', kind: 'notice',
    text: status === 2 ? '原消息未找到' : '此消息受隐私保护' })])
  expect(writes).toHaveBeenCalledOnce()
})

it('keeps authoritative recall notices even when their record hydration is pending', async () => {
  const { owner, post } = setup()
  post.mockResolvedValueOnce(response('unused', { timeline_items: [{ event_id: 'recall', kind: 'message_recalled', source: 'messages',
    occurred_at: 1, order_tie: 'relation', content_status: 'unavailable', payload: { own: true, rel_uid: 'relation', record: { status: 3 } } }] }))
  expect((await owner.read('ref')).unified?.events[0]).toMatchObject({
    eventId: chatTimelineEventId('secret', 1, 'test', 'chat', 'message:chat:relation'),
    kind: 'notice', text: '你撤回了一条消息',
  })
})

it('keeps network data available with an explicit persistence failure', async () => {
  const { owner } = setup(true)
  const result = await owner.read('ref')
  expect(result.unified?.events[0]).toMatchObject({ text: 'old' })
  expect(result.cache).toEqual({ origin: 'network', persistence: 'unavailable', stale: false })
  await expect(owner.read('ref', { cacheOnly: true })).rejects.toMatchObject({ code: 'chat-timeline-cache-miss' })
})
it('does not claim a durable projection when readback was evicted or missing', async () => {
  const { owner, writes } = setup(false, true)
  const result = await owner.read('ref')
  expect(writes).toHaveBeenCalledTimes(1)
  expect(result.unified?.events[0]).toMatchObject({ text: 'old' })
  expect(result.cache).toEqual({ origin: 'network', persistence: 'unavailable', stale: false })
})
it('preserves the durable invalidation state reported by readback', async () => {
  const { owner, port } = setup()
  const call = port.call.bind(port)
  vi.spyOn(port, 'call').mockImplementation(async command => {
    const value = await call<any>(command)
    return command.kind === 'write' && command.readBack && value ? { ...value, cache: { ...value.cache, stale: true } } : value
  })
  expect((await owner.read('ref')).cache).toMatchObject({ persistence: 'committed', stale: true })
})
it('starts the remote page while the reserved cache ticket is still in the worker queue', async () => {
  const { owner, post, port } = setup()
  const call = port.call.bind(port)
  let release!: () => void
  const ticketBlocked = new Promise<void>(resolve => { release = resolve })
  vi.spyOn(port, 'call').mockImplementation(async command => {
    if (command.kind === 'reserve') await ticketBlocked
    return await call(command)
  })
  const page = owner.read('ref')
  try {
    await vi.waitFor(() => expect(post).toHaveBeenCalledTimes(1))
  } finally { release() }
  expect((await page).cache?.persistence).toBe('committed')
})
it('does not publish a stale response when its durable commit is rejected by a newer refresh', async () => {
  const { owner, port } = setup()
  const call = port.call.bind(port)
  vi.spyOn(port, 'call').mockImplementation(async command => command.kind === 'write' ? false : call(command))
  await expect(owner.read('ref')).rejects.toMatchObject({ code: 'chat-timeline-stale' })
})
it('keeps a completed deletion authoritative over an overlapping late network response', async () => {
  const { owner, post } = setup()
  const initial = await owner.read('ref')
  const late = Promise.withResolvers<ReturnType<typeof response>>()
  post.mockReturnValueOnce(late.promise)
  const pending = owner.read('ref', { limit: 41 })
  await vi.waitFor(() => expect(post).toHaveBeenCalledTimes(2))
  post.mockResolvedValueOnce(response('', { timeline_items: [] }))
  const refreshed = await owner.read('ref', { mode: 'refresh', reconcile: true, windowTokens: initial.unified!.windowTokens })
  expect(refreshed.unified?.events).toEqual([])
  late.resolve(response('deleted body'))
  await expect(pending).rejects.toMatchObject({ code: 'chat-timeline-stale' })
  expect((await owner.read('ref', { cacheOnly: true })).unified?.events).toEqual([])
})
it('coalesces a sessions hint burst without flooding the storage queue and waits before local reads', async () => {
  const { owner, port } = setup()
  await owner.read('ref')
  const call = port.call.bind(port)
  let inFlight = 0, peak = 0, count = 0
  vi.spyOn(port, 'call').mockImplementation(async command => {
    if (command.kind === 'invalidate' || command.kind === 'invalidate-source') {
      count++; peak = Math.max(peak, ++inFlight)
      await new Promise(resolve => setTimeout(resolve, 1))
      try { return await call(command) } finally { inFlight-- }
    }
    return await call(command)
  })
  const hints = Array.from({ length: 120 }, (_, index) => owner.invalidate(index % 20 === 0 ? 'source-key' : `other-${index % 20}`))
  const local = owner.read('ref', { cacheOnly: true })
  await Promise.all(hints)
  expect((await local).cache).toMatchObject({ persistence: 'committed', stale: true })
  expect(count).toBe(20)
  expect(peak).toBe(1)
})
it('cancels a local read while queued storage invalidations are still draining', async () => {
  const { owner, port } = setup()
  await owner.read('ref')
  const call = port.call.bind(port)
  const gate = Promise.withResolvers<void>()
  const started = Promise.withResolvers<void>()
  vi.spyOn(port, 'call').mockImplementation(async command => {
    if (command.kind === 'invalidate') { started.resolve(); await gate.promise }
    return await call(command)
  })
  const invalidating = owner.invalidate('source-key')
  await started.promise
  const controller = new AbortController()
  const local = owner.read('ref', { cacheOnly: true }, controller.signal)
  await new Promise(resolve => setTimeout(resolve, 5))
  controller.abort(new Error('cancel storage wait'))
  await expect(local).rejects.toThrow('cancel storage wait')
  gate.resolve(); await invalidating
})
it('bounds a large arrival-only burst without discarding committed message windows', async () => {
  const { owner, port } = setup()
  await owner.read('ref')
  const call = port.call.bind(port)
  const commands: TimelineCacheCommand[] = []
  vi.spyOn(port, 'call').mockImplementation(async command => { commands.push(command); return call(command) })
  await Promise.all(Array.from({ length: 700 }, (_, i) => owner.refreshHint(`source-${i}`)))
  expect(commands.filter(command => command.kind === 'invalidate-source')).toHaveLength(512)
  expect(commands.some(command => command.kind === 'invalidate-all')).toBe(false)
  expect((await owner.read('ref', { cacheOnly: true })).unified?.events[0]).toMatchObject({ text: 'old' })
})
it.each(['account', 'hint', 'cancel'] as const)('rejects a response that crosses its %s fence', async fence => {
  const { owner, post, writes, changeAccount } = setup()
  await owner.read('ref')
  const deferred = Promise.withResolvers<ReturnType<typeof response>>()
  post.mockReturnValueOnce(deferred.promise)
  const controller = new AbortController()
  const pending = owner.read('ref', {}, controller.signal)
  await vi.waitFor(() => expect(post).toHaveBeenCalledTimes(2))
  if (fence === 'account') changeAccount()
  else if (fence === 'hint') await owner.invalidate('source-key')
  else controller.abort()
  deferred.resolve(response('late'))
  await expect(pending).rejects.toThrow()
  expect(writes).toHaveBeenCalledTimes(1)
})
it('keeps a missing remote older window a cache miss instead of substituting the local tail', async () => {
  const { owner, post } = setup()
  post.mockResolvedValueOnce(response('tail', { older_has_more: true, older_cursor: 'next' }))
  const tail = await owner.read('ref')
  await expect(owner.read('ref', { cacheOnly: true, mode: 'older', cursor: tail.unified!.olderCursor }))
    .rejects.toMatchObject({ code: 'chat-timeline-cache-miss' })
  expect(post).toHaveBeenCalledTimes(1)
})

it('keeps the invalidation fence when a content change races a pending refresh', async () => {
  const { owner, post } = setup()
  const initial = await owner.read('ref')
  const gate = Promise.withResolvers<ReturnType<typeof response>>()
  post.mockReturnValueOnce(gate.promise)
  const pending = owner.read('ref', { mode:'refresh',windowTokens:initial.unified!.windowTokens,reconcile:true })
  const checked = expect(pending).rejects.toMatchObject({code:'chat-timeline-stale',retryable:true})
  await vi.waitFor(() => expect(post).toHaveBeenCalledTimes(2))
  await owner.invalidate('source-key')
  gate.resolve(response('new content'))
  await checked
  expect((await owner.read('ref',{cacheOnly:true})).unified!.events[0]).toMatchObject({text:'old'})
})

it('commits progress through continuous arrival hints while retaining durable stale state', async () => {
  const { owner, post, writes } = setup()
  let current = await owner.read('ref')
  for (let round = 0; round < 4; round++) {
    const gate = Promise.withResolvers<ReturnType<typeof response>>()
    post.mockReturnValueOnce(gate.promise)
    const pending = owner.read('ref', { mode: 'refresh', windowTokens: current.unified!.windowTokens, reconcile: true })
    await vi.waitFor(() => expect(post).toHaveBeenCalledTimes(round + 2))
    await Promise.all(Array.from({length: 100}, () => owner.refreshHint('source-key')))
    gate.resolve(response(`progress-${round}`))
    current = await pending
    expect(current.cache).toMatchObject({persistence:'committed',stale:true})
    expect(current.unified!.events[0]).toMatchObject({text:`progress-${round}`})
    expect((await owner.read('ref',{cacheOnly:true})).cache).toMatchObject({stale:true})
  }
  expect(writes).toHaveBeenCalledTimes(5)
  expect((await owner.read('ref')).cache).toMatchObject({persistence:'committed',stale:false})
})
it('a hard change still rejects a read after arrival hints', async () => {
  const { owner, post } = setup()
  const gate = Promise.withResolvers<ReturnType<typeof response>>()
  post.mockReturnValueOnce(gate.promise)
  const pending = owner.read('ref')
  const checked = expect(pending).rejects.toMatchObject({code:'chat-timeline-stale'})
  await vi.waitFor(() => expect(post).toHaveBeenCalledTimes(1))
  await owner.refreshHint('source-key')
  await owner.invalidate('source-key')
  gate.resolve(response('revoked'))
  await checked
})
async function commitPinnedMessages(owner: UnifiedChatTimelineService, count: number, kind = 1, times?: number[]) {
  const {epoch}=await owner.sync<import('../src/chat-message-sync.js').ChatSyncPlan>({action:'begin',account:'test:1'})
  const work=Array.from({length:count},(_,i)=>({id:String(i+1),revision:1,version:1,state:'available' as const,sequence:i+1,unread:true,eventId:`event:${i+1}`,itemKey:`key:${i+1}`}))
  const session={uid:'chat',kind,membership:1,accessible:true,complete:true,position:{cursor:80,initialized:true,membership_version:1},cacheRequired:false,scope:JSON.stringify(['test',1,'chat']),sourceKey:'source-key',work}
  const page={manifest:true,checkpoint:'private-checkpoint',hasMore:false,retry:false,sessions:[session]}
  await owner.sync({action:'manifest',account:'test:1',epoch,expectedCheckpoint:'',page,ticket:await owner.syncTicket(),now:0})
  await owner.sync({action:'freeze',account:'test:1',epoch})
  await owner.sync({action:'commit',account:'test:1',epoch,expectedCheckpoint:page.checkpoint,ticket:await owner.syncTicket(),now:0,
    page:{...page,manifest:false,sessions:[{...session,work:work.map(item=>({...item,event:{eventId:item.eventId,kind:'message' as const,source:'messages' as const,occurredAtMillis:times?.[item.sequence - 1] ?? item.sequence,orderTie:item.id,contentStatus:'available' as const,
      item:{itemUid:item.id,sequence:item.sequence,recordOwnerUserId:2,recordVersion:1,timelineItemKey:item.itemKey,textContent:'body'} as never}}))}]}})
  return work
}

it.each([false, true])('paginates late arrivals by display order across local pages (covered window=%s)', async covered => {
  const { owner, post } = setup()
  const base = covered ? await owner.read('ref') : undefined
  await commitPinnedMessages(owner, 7, 1, [110, 70, 20, 20, 15, 100, 1])
  const seen: string[] = []
  let page = await owner.read('ref', { cacheOnly: true, limit: 2 })
  for (let i = 0; i < 5; i++) {
    seen.unshift(...page.unified!.events.map(event => event.eventId))
    if (!page.nextCursor) break
    page = await owner.read('ref', { ...page.nextCursor.unified, limit: 2 })
  }
  const baseId = base?.unified!.events[0]!.eventId
  expect(seen).toEqual(['event:7', ...(baseId ? [baseId] : []), 'event:5', 'event:3', 'event:4', 'event:2', 'event:6', 'event:1'])
  expect(post).toHaveBeenCalledTimes(covered ? 1 : 0)
})

it('centers a local-only anchor on display neighbors and continues previously issued sequence cursors', async () => {
  const { owner, post } = setup()
  await commitPinnedMessages(owner, 7, 1, [110, 70, 20, 20, 15, 100, 1])
  const page = await owner.read('ref', { cacheOnly: true, anchorId: 'event:3', limit: 3 })
  expect(page.items.map(item => item.itemUid)).toEqual(['5', '3', '4'])
  expect((await owner.read('ref', page.nextCursor!.unified)).items.map(item => item.itemUid)).toEqual(['7'])
  const codec = new TimelineTokenCodec('secret', JSON.stringify(['test', 1, 'chat']))
  const legacy = await owner.read('ref', { mode: 'older', cacheOnly: true, cursor: codec.seal('3', 'local-message') })
  expect(legacy.items.map(item => item.itemUid)).toEqual(['1', '2'])
  expect(post).not.toHaveBeenCalled()
})

it.each(['private_chat', 'group_chat'] as const)('pages the local %s window and sync bodies without repeating a shared event', async kind => {
  const { owner, store, post, changeAccount } = setup(false, false, undefined, kind)
  const first = await owner.read('ref')
  await commitPinnedMessages(owner, 4, kind === 'private_chat' ? 1 : 2)
  const pinned = (await owner.read('ref', { cacheOnly: true })).unified!.events
  const shared = pinned.find(event => event.eventId === 'event:2')!
  const base = { ...first, unified: { ...first.unified!, events: [shared, ...first.unified!.events], recallPolicyV1: true as const } }
  store.write(JSON.stringify(['test', 1, 'chat']), 'covered', base, { latest: true })
  const latest = await owner.read('ref', { cacheOnly: true, limit: 2 })
  expect(latest.source.kind).toBe(kind)
  expect(latest.unified).toMatchObject({ complete: false, recallPolicyV1: true, windowTokens: [] })
  const events = [...latest.unified!.events]
  let continuation = latest.nextCursor?.unified
  for (let page = 0; continuation && page < 5; page++) {
    const older = await owner.read('ref', { ...continuation, limit: 2 })
    events.unshift(...older.unified!.events)
    continuation = older.nextCursor?.unified
  }
  expect(continuation).toBeUndefined()
  expect(events.map(event => event.eventId)).toEqual(['event:1', 'event:2', 'event:3', 'event:4', first.unified!.events[0]!.eventId])
  expect(post).toHaveBeenCalledTimes(1)
  // A bookmark must not combine the old positions with a different snapshot.
  store.write(JSON.stringify(['test', 1, 'chat']), 'replacement', first, { latest: true })
  await expect(owner.read('ref', latest.nextCursor!.unified)).rejects.toMatchObject({ code: 'chat-timeline-cache-miss' })
  changeAccount()
  await expect(owner.read('ref', latest.nextCursor!.unified)).rejects.toMatchObject({ code: 'chat-timeline-cache-miss' })
})

it.each([false, true])('reads synced unread bodies independently of an existing window (%s), with local pagination and offline anchors', async existingWindow => {
  const {owner,post,changeAccount}=setup()
  if (existingWindow) await owner.read('ref')
  const work = await commitPinnedMessages(owner, 80)
  const latest=await owner.read('ref',{cacheOnly:true,limit:40})
  expect(latest.items.map(item=>item.itemUid)).toEqual(work.slice(40).map(item=>item.id))
  expect(latest.unified).toMatchObject({complete:false,windowTokens:[]})
  expect(latest.nextCursor?.unified).toMatchObject({cacheOnly:true,mode:'older'})
  expect(JSON.stringify(latest)).not.toContain('private-checkpoint')
  const older=await owner.read('ref',latest.nextCursor!.unified)
  if (existingWindow) {
    // The retained external entry at t=10 sits between native bodies even when
    // the native tail is longer than one page. The continuation stays offline.
    expect(older.unified?.events).toHaveLength(40)
    expect(older.unified?.events).toContainEqual(expect.objectContaining({ kind: 'external', text: 'old' }))
    const last = await owner.read('ref', older.nextCursor!.unified)
    expect([...last.items, ...older.items].map(item => item.itemUid)).toEqual(work.slice(0, 40).map(item => item.id))
    expect(last.hasMore).toBe(false)
  } else {
    expect(older.items).toHaveLength(40);expect(older.items[0]?.itemUid).toBe('1')
  }
  const anchor=await owner.read('ref',{cacheOnly:true,anchorId:'message:key:20',limit:20})
  expect(anchor.items.some(item=>item.itemUid==='20')).toBe(true)
  const around=await owner.read('ref',{cacheOnly:true,mode:'around',itemUid:'20',recordOwnerUserId:2,limit:20})
  expect(around.items.some(item=>item.itemUid==='20')).toBe(true)
  await expect(owner.read('ref',{cacheOnly:true,mode:'around',itemUid:'missing',recordOwnerUserId:2})).rejects.toMatchObject({code:'chat-timeline-cache-miss'})
  await expect(owner.read('ref',{cacheOnly:true,mode:'newer',cursor:latest.unified!.olderCursor})).rejects.toMatchObject({code:'chat-timeline-cache-miss'})
  expect(post).toHaveBeenCalledTimes(existingWindow ? 1 : 0)
  changeAccount();await expect(owner.read('ref',{cacheOnly:true})).rejects.toMatchObject({code:'chat-timeline-cache-miss'})
})

it('recreates a failed worker after bounded backoff and shares its replacement across callers', async () => {
  let now = 0
  const clock = vi.spyOn(Date, 'now').mockImplementation(() => now)
  cleanup.push(() => clock.mockRestore())
  const {port}=setup()
  let created=0
  const owner = new UnifiedChatTimelineService({config:{environment:'test',fileStateDirectory:'fixture'},stateStore:{uniqueCode:async()=> 'key'},requireSession:async()=>({userId:1}),authenticatedChatPost:async()=>response()} as never,
    {openSourceRef:async()=>({kind:'private_chat',ownerRef:'chat'}),sourceItem:async()=>({sourceRef:'ref',sourceKey:'source-key',kind:'private_chat'})} as never,
    {projectChatTimelineItems:async()=>[]} as never,{} as never,()=>{
      created++
      return created===1 ? {call:async()=>{throw new Error('Timeline storage unavailable')},close(){}} : port
    })
  cleanup.push(()=>owner.dispose())
  const first=await owner.read('ref')
  expect(first.cache?.persistence).toBe('unavailable')
  await Promise.all(Array.from({ length: 20 }, () => owner.syncTicket().catch(() => undefined)))
  expect(created).toBe(1)
  now = 1000
  const second=await owner.read('ref')
  await Promise.all(Array.from({ length: 20 }, () => owner.syncTicket()))
  expect(created).toBe(2)
  owner.reset()
  const third=await owner.read('ref')
  expect(third.cache?.persistence).toBe('committed')
  expect(second.cache?.persistence).toBe('committed')
})

it('keeps healthy admission failures recoverable without restarting the worker', async () => {
  let created = 0, reject = true
  const { owner } = setup(false, false, port => {
    created++
    return { isClosed: false, close() {}, async call<T>(command: TimelineCacheCommand): Promise<T> {
      if (reject) { reject = false; throw new Error('Timeline storage unavailable') }
      return port.call<T>(command)
    } }
  })
  expect((await owner.read('ref')).cache?.persistence).toBe('unavailable')
  expect((await owner.read('ref')).cache?.persistence).toBe('committed')
  expect(created).toBe(1)
})

it.each([false, true])('retains a congested worker and replays terminal invalidations before concurrent reads (unknown source: %s)', async unknownSource => {
  let congested = false, created = 0
  const close = vi.fn()
  const commands: string[] = []
  const { owner, store, post } = setup(false, false, port => {
    created++
    return { isClosed: false, close, async call<T>(command: TimelineCacheCommand): Promise<T> {
      commands.push(command.kind)
      if (congested && command.kind.startsWith('invalidate')) throw new Error('Timeline storage unavailable')
      return port.call<T>(command)
    } }
  })
  const first = await owner.read('ref')
  const item: ArkmeTimelineItem = { itemUid: 'record', timelineItemKey: 'relation', sequence: 1, senderName: 'peer', isMe: false,
    sendAtMillis: 1, title: '', textContent: 'revoked body', status: 1 }
  store.write(JSON.stringify(['test', 1, 'chat']), 'seed', { ...first, items: [item], unified: { ...first.unified!,
    events: [{ kind: 'message', source: 'messages', eventId: 'event', occurredAtMillis: 1, orderTie: '1', contentStatus: 'available', item }] } }, { latest: true })
  if (unknownSource) owner.reset()
  congested = true
  commands.length = 0
  await owner.invalidate('source-key', 'relation', true)
  // Repeated callers must not bypass an undelivered revocation or restart a live worker.
  await Promise.all(Array.from({ length: 20 }, () => expect(owner.syncTicket()).rejects.toThrow('message-sync-storage')))
  await expect(owner.read('ref', { cacheOnly: true })).rejects.toMatchObject({ code: 'chat-timeline-cache-miss' })
  const invalidation = unknownSource ? 'invalidate-source' : 'invalidate'
  expect(commands.length).toBeGreaterThan(1)
  expect(commands.every(command => command === invalidation)).toBe(true)
  expect(close).not.toHaveBeenCalled()

  congested = false
  commands.length = 0
  const pages = await Promise.all(Array.from({ length: 3 }, () => owner.read('ref', { cacheOnly: true })))
  expect(commands[0]).toBe(invalidation)
  expect(commands.filter(command => command === invalidation)).toHaveLength(1)
  for (const page of pages) {
    expect(page.items).toEqual([])
    expect(JSON.stringify(page)).not.toContain('revoked body')
  }
  expect(created).toBe(1)
  expect(close).not.toHaveBeenCalled()
  expect(post).toHaveBeenCalledTimes(1)
})

it('retains the overflow invalidation fence through healthy worker congestion', async () => {
  let congested = false, created = 0
  const close = vi.fn()
  const commands: string[] = []
  const { owner, store } = setup(false, false, port => {
    created++
    return { isClosed: false, close, async call<T>(command: TimelineCacheCommand): Promise<T> {
      commands.push(command.kind)
      if (congested && command.kind.startsWith('invalidate')) throw new Error('Timeline storage unavailable')
      return port.call<T>(command)
    } }
  })
  const page = await owner.read('ref')
  const oldTicket = store.reserve()
  congested = true
  await Promise.all(Array.from({ length: 600 }, (_, i) => owner.invalidate(`source-${i}`, `key-${i}`, true)))
  await expect(owner.read('ref', { cacheOnly: true })).rejects.toMatchObject({ code: 'chat-timeline-cache-miss' })
  expect(close).not.toHaveBeenCalled()
  congested = false
  commands.length = 0
  await expect(owner.read('ref', { cacheOnly: true })).rejects.toMatchObject({ code: 'chat-timeline-cache-miss' })
  expect(commands[0]).toBe('invalidate-all')
  expect(store.write('previously-uncached-scope', 'late', page, { ticket: oldTicket })).toBe(false)
  expect((await owner.read('ref')).cache?.persistence).toBe('committed')
  expect(created).toBe(1)
  expect(close).not.toHaveBeenCalled()
})

it('replays a failed terminal invalidation before any read after worker recovery and account reset', async () => {
  let now = 0, fail = false, created = 0
  const clock = vi.spyOn(Date, 'now').mockImplementation(() => now)
  cleanup.push(() => clock.mockRestore())
  const recovered: string[] = []
  const { owner, store } = setup(false, false, port => {
    const generation = ++created
    let closed = false
    return { get isClosed() { return closed }, close() { closed = true }, async call<T>(command: TimelineCacheCommand): Promise<T> {
      if (generation === 1 && fail) { closed = true; throw new Error('Timeline storage unavailable') }
      if (generation > 1) recovered.push(command.kind)
      return port.call<T>(command)
    } }
  })
  await owner.read('ref')
  const item: ArkmeTimelineItem = { itemUid: 'record', timelineItemKey: 'relation', sequence: 1, senderName: 'peer', isMe: false,
    sendAtMillis: 1, title: '', textContent: 'revoked body', status: 1 }
  const page: ArkmeTimelinePage = { source: { sourceRef: 'ref', sourceKey: 'source-key', kind: 'private_chat', displayName: 'peer' }, items: [item], hasMore: false,
    unified: { protocolVersion: 2, complete: true, windowTokens: ['window'], hasMore: false, olderHasMore: false, newerHasMore: false,
      sources: CHAT_TIMELINE_SOURCES.map(source => ({ source, status: 'ready', itemCount: 0 })),
      events: [{ kind: 'message', source: 'messages', eventId: 'event', occurredAtMillis: 1, orderTie: '1', contentStatus: 'available', item }] } }
  store.write(JSON.stringify(['test', 1, 'chat']), 'seed', page, { latest: true })
  fail = true
  await owner.invalidate('source-key', 'relation', true)
  owner.reset()
  await expect(owner.read('ref', { cacheOnly: true })).rejects.toMatchObject({ code: 'chat-timeline-cache-miss' })
  expect(created).toBe(1)
  now = 1000
  const local = await owner.read('ref', { cacheOnly: true })
  expect(created).toBe(2)
  expect(recovered[0]).toBe('invalidate')
  expect(JSON.stringify(local)).not.toContain('revoked body')
  expect(local.items).toEqual([])
})

it('discards unsafe projections before recovering an overflowed revocation backlog', async () => {
  let now = 0, fail = false, created = 0
  const clock = vi.spyOn(Date, 'now').mockImplementation(() => now)
  cleanup.push(() => clock.mockRestore())
  const commands: string[] = []
  const { owner, store } = setup(false, false, port => {
    const generation = ++created
    return { close() {}, async call<T>(command: TimelineCacheCommand): Promise<T> {
      if (generation === 1 && fail) throw new Error('Timeline storage unavailable')
      if (generation > 1) commands.push(command.kind)
      return port.call<T>(command)
    } }
  })
  const page = await owner.read('ref')
  const oldTicket = store.reserve()
  fail = true
  await Promise.all(Array.from({ length: 600 }, (_, i) => owner.invalidate(`source-${i}`, `key-${i}`, true)))
  now = 1000
  await expect(owner.read('ref', { cacheOnly: true })).rejects.toMatchObject({ code: 'chat-timeline-cache-miss' })
  expect(commands[0]).toBe('invalidate-all')
  expect(created).toBe(2)
  expect(store.write(JSON.stringify(['test', 1, 'chat']), 'late', page, { ticket: oldTicket })).toBe(false)
  expect(store.write('previously-uncached-scope', 'late', page, { ticket: oldTicket })).toBe(false)
  expect((await owner.read('ref')).cache?.persistence).toBe('committed')
})


it.each([true, false])('keeps newly confirmed access when the older denial completes first=%s', async denyFirst => {
  const { owner, post, directory } = setup()
  const access = vi.fn()
  owner.onTimelineAccess = access
  const denied = Promise.withResolvers<ReturnType<typeof response>>()
  const granted = Promise.withResolvers<ReturnType<typeof response>>()
  post.mockImplementationOnce(() => denied.promise).mockImplementationOnce(() => granted.promise)
  const oldRead = owner.read('ref', { limit: 1 }).catch(error => error)
  await vi.waitFor(() => expect(post).toHaveBeenCalledTimes(1))
  const rejoined = owner.read('ref', { limit: 2 })
  await vi.waitFor(() => expect(post).toHaveBeenCalledTimes(2))
  const finishOld = async () => {
    denied.reject(new ArkmePluginError('arkme-code-1004', 'prior denial', false, 403))
    expect(await oldRead).toMatchObject({ code: 'arkme-code-1004' })
  }
  if (denyFirst) {
    await finishOld()
    expect(await owner.restrictedSources(1, ['source-key'])).toEqual(['source-key'])
  }
  granted.resolve(response('rejoined'))
  expect((await rejoined).cache?.persistence).toBe('committed')
  if (!denyFirst) await finishOld()
  expect(await owner.restrictedSources(1, ['source-key'])).toEqual([])
  expect(access.mock.calls.filter(([, , verdict]) => verdict === 'restricted')).toHaveLength(denyFirst ? 1 : 0)
  const reopened = new UnifiedTimelineCache(directory)
  try {
    expect(reopened.read(JSON.stringify(['test', 1, 'chat']), '', undefined, true)?.unified?.events).toMatchObject([{ text: 'rejoined' }])
  } finally { reopened.close() }
})

it('holds a newer membership denial through a late success, awaits directory notification and restores a cold source once', async () => {
  const { owner, post, directory } = setup()
  const delayed = Promise.withResolvers<ReturnType<typeof response>>()
  post.mockImplementationOnce(() => delayed.promise)
  const old = owner.read('ref', { limit: 1 }).catch(error => error)
  await vi.waitFor(() => expect(post).toHaveBeenCalledTimes(1))
  const notify = Promise.withResolvers<void>()
  const callbackStarted = Promise.withResolvers<void>()
  owner.onTimelineAccess = async (_user, _source, access) => {
    if (access === 'restricted') {
      expect(await owner.restrictedSources(1, ['source-key'])).toEqual(['source-key'])
      callbackStarted.resolve()
      await notify.promise
    }
  }
  post.mockRejectedValueOnce(new ArkmePluginError('arkme-code-2001', 'latest denial', false, 404))
  let returned = false
  const denied = owner.read('ref', { limit: 2 }).catch(error => { returned = true; return error })
  await callbackStarted.promise
  expect(returned).toBe(false)
  notify.resolve()
  expect(await denied).toMatchObject({ code: 'arkme-code-2001' })
  delayed.resolve(response('outdated grant'))
  expect(await old).toMatchObject({ code: 'chat-timeline-stale' })
  const reopened = new UnifiedTimelineCache(directory)
  try {
    expect(reopened.sync({ action: 'restricted-sources', account: 'test:1', sourceKeys: ['source-key'] })).toEqual(['source-key'])
    expect(reopened.sync({ action: 'restricted-sources', account: 'test:2', sourceKeys: ['source-key'] })).toEqual([])
    expect(reopened.read(JSON.stringify(['test', 1, 'chat']), '', undefined, true)).toBeUndefined()
  } finally { reopened.close() }
  owner.reset()
  const restored = vi.fn()
  owner.onTimelineAccess = restored
  await owner.read('ref'); await owner.read('ref')
  expect(restored.mock.calls).toEqual([[1, 'source-key', 'accessible', true], [1, 'source-key', 'accessible']])
})

it('keeps a newer account manifest grant when an older foreground denial arrives after the sync write', async () => {
  const { owner, post } = setup()
  const gate = Promise.withResolvers<ReturnType<typeof response>>()
  post.mockImplementationOnce(() => gate.promise)
  const earlier = owner.read('ref').catch(error => error)
  await vi.waitFor(() => expect(post).toHaveBeenCalledOnce())
  await commitPinnedMessages(owner, 2)
  gate.reject(new ArkmePluginError('arkme-code-1004', 'older denial', false, 403))
  await earlier
  expect(await owner.restrictedSources(1, ['source-key'])).toEqual([])
  expect((await owner.read('ref', { cacheOnly: true })).items).toHaveLength(2)
})


it('keeps newly rejoined foreground events when sync confirms membership and clears them on a subsequent unseen membership change', async () => {
  const { owner, post } = setup()
  await commitPinnedMessages(owner, 2)
  post.mockRejectedValueOnce(new ArkmePluginError('arkme-code-2001', 'revoked', false, 404))
  await expect(owner.read('ref')).rejects.toMatchObject({ code: 'arkme-code-2001' })
  post.mockResolvedValueOnce(response('new structural event after rejoining'))
  await owner.read('ref')
  const cached = () => owner.read('ref', { cacheOnly: true })
  expect((await cached()).unified?.events).toMatchObject([{ text: 'new structural event after rejoining' }])
  const account = 'test:1'
  for (const membership of [2, 3]) {
    const plan = await owner.sync<import('../src/chat-message-sync.js').ChatSyncPlan>({ action: 'status', account })
    await owner.sync({ action: 'manifest', account, epoch: plan.epoch, expectedCheckpoint: plan.checkpoint,
      page: { manifest: true, checkpoint: String(membership), hasMore: false, retry: false, sessions: [{
        uid: 'chat', scope: JSON.stringify(['test', 1, 'chat']), sourceKey: 'source-key', kind: 1,
        membership, accessible: true, complete: true, position: {}, cacheRequired: false, work: [],
      }] }, ticket: await owner.syncTicket(), now: 0 })
    if (membership === 2) expect((await cached()).unified?.events).toMatchObject([{ text: 'new structural event after rejoining' }])
    else await expect(cached()).rejects.toMatchObject({ code: 'chat-timeline-cache-miss' })
  }
})

it.each(['arkme-code-2001', 'arkme-code-1004'])('denies persistent local cache when reconcile refresh succeeds but internal newer tail sub-request returns %s (R2-002)', async code => {
  const { directory, owner, post } = setup()
  const first = await owner.read('ref')
  expect(first.cache?.persistence).toBe('committed')
  expect((await owner.read('ref', { cacheOnly: true })).unified?.events).toHaveLength(1)
  // Outer refresh succeeds, then membership is revoked before the internal newer tail sub-request runs.
  post.mockResolvedValueOnce(response('refresh-page-before-revocation'))
    .mockRejectedValueOnce(new ArkmePluginError(code, '会话不可读取', false, 403))
  await expect(owner.read('ref', {
    mode: 'refresh',
    windowTokens: first.unified!.windowTokens,
    reconcile: true,
    newerCursor: first.unified!.newerCursor,
  })).rejects.toMatchObject({ code })
  expect(await owner.restrictedSources(1, ['source-key'])).toEqual(['source-key'])
  await expect(owner.read('ref', { cacheOnly: true })).rejects.toMatchObject({ code: 'chat-timeline-cache-miss' })
  owner.reset()
  await expect(owner.read('ref', { cacheOnly: true })).rejects.toMatchObject({ code: 'chat-timeline-cache-miss' })
  const reopened = new UnifiedTimelineCache(directory)
  try { expect(reopened.read(JSON.stringify(['test', 1, 'chat']), '', undefined, true)).toBeUndefined() }
  finally { reopened.close() }
})

it.each([
  ['newer', 'arkme-code-2001'],
  ['newer', 'arkme-code-1004'],
  ['older', 'arkme-code-2001'],
  ['older', 'arkme-code-1004'],
] as const)('denies persistent local cache and reports restricted access when direct %s paging returns %s (R1-001)', async (mode, code) => {
  const { directory, owner, post } = setup()
  const access = vi.fn()
  owner.onTimelineAccess = access
  post.mockResolvedValueOnce(response('old', { older_has_more: true, older_cursor: 'older-1' }))
  const first = await owner.read('ref')
  expect(first.cache?.persistence).toBe('committed')
  expect((await owner.read('ref', { cacheOnly: true })).unified?.events).toHaveLength(1)

  const cursor = mode === 'newer' ? first.unified!.newerCursor : first.unified!.olderCursor
  post.mockRejectedValueOnce(new ArkmePluginError(code, '会话不可读取', false, code === 'arkme-code-2001' ? 404 : 403))
  await expect(owner.read('ref', { mode, cursor: cursor! })).rejects.toMatchObject({ code })
  expect(access).toHaveBeenCalledWith(1, 'source-key', 'restricted')
  expect(await owner.restrictedSources(1, ['source-key'])).toEqual(['source-key'])
  await expect(owner.read('ref', { cacheOnly: true })).rejects.toMatchObject({ code: 'chat-timeline-cache-miss' })
  owner.reset()
  await expect(owner.read('ref', { cacheOnly: true })).rejects.toMatchObject({ code: 'chat-timeline-cache-miss' })
  const reopened = new UnifiedTimelineCache(directory)
  try { expect(reopened.read(JSON.stringify(['test', 1, 'chat']), '', undefined, true)).toBeUndefined() }
  finally { reopened.close() }
})

it('retires stale SQLite projection pages and filtered world_public cards on chat_timeline_window_invalid while preserving synced native message bodies (R2-001)', async () => {
  const { directory, owner, post } = setup()
  const scope = JSON.stringify(['test', 1, 'chat'])
  // Independently synced native message bodies must survive projection retirement.
  await commitPinnedMessages(owner, 2, 1, [100, 200])

  const worldCardItem = {
    event_id: 'world-private-old',
    kind: 'world_public',
    source: 'world_public',
    occurred_at: 150,
    order_tie: 'world-private-old',
    content_status: 'available',
    payload: { record_uid: 'rec-world-old', nick_name: '好友' },
  }
  const worldReadySources = (worldCount: number) => CHAT_TIMELINE_SOURCES.map(source => ({
    source,
    status: 'ready' as const,
    item_count: source === 'world_public' ? worldCount : source === 'wechat_import' ? 1 : 0,
  }))
  post.mockResolvedValueOnce(response('old-initial', {
    timeline_items: [
      { event_id: 'event-old', kind: 'wechat_import', source: 'wechat_import', occurred_at: 120, order_tie: 'event-old', content_status: 'available', payload: { text_content: 'old-initial' } },
      worldCardItem,
    ],
    sources: worldReadySources(1),
    newer_has_more: false,
    newer_cursor: 'old-cursor-1',
    window_token: 'win-old-1',
  }))
  const initial = await owner.read('ref')
  const oldCursor = initial.unified!.newerCursor!
  expect(initial.unified?.events.some(e => e.kind === 'world-public')).toBe(true)

  // Commit a second page keyed by oldCursor too, so both latest=1 and cursor pages exist on disk.
  post.mockResolvedValueOnce(response('old-newer-page', {
    timeline_items: [
      { event_id: 'event-old-2', kind: 'wechat_import', source: 'wechat_import', occurred_at: 160, order_tie: 'event-old-2', content_status: 'available', payload: { text_content: 'old-newer-page' } },
      worldCardItem,
    ],
    sources: worldReadySources(1),
    newer_has_more: true,
    newer_cursor: 'old-cursor-2',
    window_token: 'win-old-2',
  }))
  await owner.read('ref', { mode: 'newer', cursor: oldCursor })

  // Private chat subscription scope changes -> upstream rejects oldCursor with chat_timeline_window_invalid.
  post.mockRejectedValueOnce(new ArkmeUpstreamResponseError('arkme-code-2002', 'window invalid', false, 400, { reason: 'chat_timeline_window_invalid' }))
  await expect(owner.read('ref', { mode: 'newer', cursor: oldCursor })).rejects.toMatchObject({ code: 'chat-timeline-window-invalid' })

  // Client recovers with around; world_public stays status='ready' while the filtered card is absent.
  post.mockResolvedValueOnce(response('fresh-around', {
    timeline_items: [
      { event_id: 'event-fresh', kind: 'wechat_import', source: 'wechat_import', occurred_at: 210, order_tie: 'event-fresh', content_status: 'available', payload: { text_content: 'fresh-around' } },
    ],
    sources: worldReadySources(0),
    newer_has_more: true,
    newer_cursor: 'fresh-cursor-1',
    window_token: 'win-fresh-1',
  }))
  const recovered = await owner.read('ref', { mode: 'around', itemUid: '1', recordOwnerUserId: 2 })
  expect(recovered.cache?.persistence).toBe('committed')
  expect(recovered.unified?.events.some(e => e.kind === 'world-public')).toBe(false)

  // Cold restart / preview reopen must NOT revive the stale world_public card or old cursor from SQLite,
  // while independently synced native message bodies remain readable offline!
  owner.reset()
  await expect(owner.read('ref', { mode: 'newer', cursor: oldCursor, cacheOnly: true })).rejects.toMatchObject({ code: 'chat-timeline-cache-miss' })
  const coldLatest = await owner.read('ref', { cacheOnly: true })
  expect(coldLatest.unified?.events.some(e => e.kind === 'world-public')).toBe(false)
  expect(coldLatest.unified?.newerCursor).toBeUndefined()
  expect(coldLatest.items.map(item => item.itemUid)).toEqual(['1', '2'])

  const reopened = new UnifiedTimelineCache(directory)
  try {
    expect(reopened.read(scope, '', undefined, true)).toBeUndefined()
    const aroundCached = reopened.read(scope, '', recovered.unified!.events[0]!.eventId)
    expect(aroundCached?.unified?.events.some(e => e.kind === 'world-public')).toBe(false)
    expect(aroundCached?.unified?.newerCursor).toBe(recovered.unified!.newerCursor)
  } finally { reopened.close() }
})

it('persists unconfirmed window retirement across Host restart when worker rejects retire-windows while keeping synced native messages readable (R3-001)', async () => {
  const directory = mkdtempSync(join(tmpdir(), 'arkme timeline retire-restart '))
  const scope = JSON.stringify(['test', 1, 'chat'])
  const worldCardItem = {
    event_id: 'world-private-restart',
    kind: 'world_public',
    source: 'world_public',
    occurred_at: 150,
    order_tie: 'world-private-restart',
    content_status: 'available',
    payload: { record_uid: 'rec-world-restart', nick_name: '好友' },
  }
  const worldReadySources = (worldCount: number) => CHAT_TIMELINE_SOURCES.map(source => ({
    source,
    status: 'ready' as const,
    item_count: source === 'world_public' ? worldCount : source === 'wechat_import' ? 1 : 0,
  }))
  const makeHost = (rejectRetire: boolean) => {
    const store = new UnifiedTimelineCache(directory)
    const post = vi.fn(async () => response())
    const port: TimelineCachePort = {
      isClosed: false,
      async call<T>(command: TimelineCacheCommand): Promise<T> {
        if (rejectRetire && (command.kind === 'retire-windows' || command.kind === 'retire-all-windows')) {
          throw new Error('worker rejected retire-windows')
        }
        let result: unknown
        switch (command.kind) {
          case 'sync': result = store.sync(command.command); break
          case 'reserve': result = store.reserve(); break
          case 'invalidate-all': store.invalidateAll(); break
          case 'retire-all-windows': store.retireAllWindows(); break
          case 'deny-scope': result = store.denyScope(command.scope, command.ticket, command.identity); break
      case 'revalidate-access': store.requireAccessRevalidation(command.scope); break
          case 'retire-windows': store.retireWindows(command.scope, command.ticket, command.generation); break
          case 'confirm-access': result = store.confirmAccess(command.scope, command.ticket); break
          case 'read': result = store.read(command.scope, command.request, command.anchorId, command.latest); break
          case 'write': {
            const access = { restored: false }
            const accepted = store.write(command.scope, command.request, command.page, command.options, access)
            const page = accepted && command.readBack ? store.read(command.scope, command.request) : undefined
            result = access.restored && command.readBack ? { restoredAccess: true, page } : accepted && command.readBack ? page : accepted
            break
          }
          case 'invalidate': store.invalidate(command.scope, command.timelineItemKey, command.terminal, command.refreshOnly); break
          case 'invalidate-source': store.invalidateSource(command.sourceKey, command.timelineItemKey, command.terminal, command.refreshOnly); break
        }
        return result as T
      },
      close() {},
    }
    const owner = new UnifiedChatTimelineService(
      { config: { environment: 'test', fileStateDirectory: directory }, stateStore: { uniqueCode: async () => 'secret' },
        requireSession: async () => ({ userId: 1 }), authenticatedChatPost: post } as never,
      { openSourceRef: async () => ({ kind: 'private_chat', ownerRef: 'chat' }), sourceItem: async () => ({ sourceRef: 'ref', sourceKey: 'source-key', kind: 'private_chat' }),
        chatTimelineItemKey: async (_user: number, _chat: string, relation: string) => relation } as never,
      { projectChatTimelineItems: async () => [] } as never, {} as never, () => port,
    )
    return { owner, store, post }
  }
  cleanup.push(() => rmSync(directory, { recursive: true, force: true }))

  // Host 1: commits synced native messages + old world_public window, then fails to persist retire-windows to SQLite.
  const host1 = makeHost(true)
  let oldCursor = ''
  try {
    await commitPinnedMessages(host1.owner, 2, 1, [100, 200])
    host1.post.mockResolvedValueOnce(response('old-initial', {
      timeline_items: [
        { event_id: 'event-old', kind: 'wechat_import', source: 'wechat_import', occurred_at: 120, order_tie: 'event-old', content_status: 'available', payload: { text_content: 'old-initial' } },
        worldCardItem,
      ],
      sources: worldReadySources(1),
      newer_has_more: false,
      newer_cursor: 'old-cursor-restart',
      window_token: 'win-restart-1',
    }))
    const initial = await host1.owner.read('ref')
    oldCursor = initial.unified!.newerCursor!
    host1.post.mockRejectedValueOnce(new ArkmeUpstreamResponseError('arkme-code-2002', 'window invalid', false, 400, { reason: 'chat_timeline_window_invalid' }))
    await expect(host1.owner.read('ref', { mode: 'newer', cursor: oldCursor })).rejects.toMatchObject({ code: 'chat-timeline-window-invalid' })
  } finally {
    host1.owner.dispose()
    host1.store.close()
  }

  // Host 2 (restarted while worker STILL rejects retire-windows): old projection and old cursor remain blocked,
  // while independently synced native message bodies are still readable offline!
  const host2 = makeHost(true)
  try {
    await expect(host2.owner.read('ref', { mode: 'newer', cursor: oldCursor, cacheOnly: true })).rejects.toMatchObject({ code: 'chat-timeline-cache-miss' })
    const offlineBodies = await host2.owner.read('ref', { cacheOnly: true })
    expect(offlineBodies.unified?.events.some(e => e.kind === 'world-public')).toBe(false)
    expect(offlineBodies.unified?.newerCursor).toBeUndefined()
    expect(offlineBodies.items.map(item => item.itemUid)).toEqual(['1', '2'])
  } finally {
    host2.owner.dispose()
    host2.store.close()
  }

  // Host 3 (restarted with healthy worker): drains persisted retirement to SQLite and clears the stale projection on disk.
  const host3 = makeHost(false)
  try {
    const offlineBodies = await host3.owner.read('ref', { cacheOnly: true })
    expect(offlineBodies.unified?.events.some(e => e.kind === 'world-public')).toBe(false)
    expect(offlineBodies.unified?.newerCursor).toBeUndefined()
    expect(offlineBodies.items.map(item => item.itemUid)).toEqual(['1', '2'])
  } finally {
    host3.owner.dispose()
    host3.store.close()
  }

  const reopened = new UnifiedTimelineCache(directory)
  try { expect(reopened.read(scope, '', undefined, true)).toBeUndefined() }
  finally { reopened.close() }
})

it('preserves a freshly committed around window when a late stale-cursor chat_timeline_window_invalid arrives after rebuild (R3-002)', async () => {
  const { directory, owner, post } = setup()
  const scope = JSON.stringify(['test', 1, 'chat'])
  post.mockResolvedValueOnce(response('old-1', { newer_has_more: true, newer_cursor: 'stale-cur-1', window_token: 'win-stale-1' }))
  const first = await owner.read('ref')
  const staleCur1 = first.unified!.newerCursor!

  post.mockResolvedValueOnce(response('old-2', { newer_has_more: true, newer_cursor: 'stale-cur-2', window_token: 'win-stale-2' }))
  const second = await owner.read('ref', { mode: 'newer', cursor: staleCur1 })
  const staleCur2 = second.unified!.newerCursor!

  // Start two concurrent stale-cursor reads before rebuild: req1 fails first, rebuild commits fresh window, then req2 fails late.
  let resolveReq2!: (error: Error) => void
  const req2Gate = new Promise<never>((_resolve, reject) => { resolveReq2 = reject })
  const windowInvalid = () => new ArkmeUpstreamResponseError('arkme-code-2002', 'window invalid', false, 400, { reason: 'chat_timeline_window_invalid' })

  post
    .mockRejectedValueOnce(windowInvalid())
    .mockImplementationOnce(() => req2Gate)
    .mockResolvedValueOnce(response('fresh-around', {
      timeline_items: [{ event_id: 'event-fresh-gen2', kind: 'wechat_import', source: 'wechat_import', occurred_at: 210, order_tie: 'event-fresh-gen2', content_status: 'available', payload: { text_content: 'fresh-around' } }],
      newer_has_more: true,
      newer_cursor: 'fresh-cur-1',
      window_token: 'win-fresh-gen2',
    }))

  const req1 = owner.read('ref', { mode: 'newer', cursor: staleCur1 })
  const req2 = owner.read('ref', { mode: 'newer', cursor: staleCur2 })
  await expect(req1).rejects.toMatchObject({ code: 'chat-timeline-window-invalid' })

  const recovered = await owner.read('ref', { mode: 'around', itemUid: '1', recordOwnerUserId: 2 })
  expect(recovered.cache?.persistence).toBe('committed')
  const freshAnchor = recovered.unified!.events[0]!.eventId
  const freshCursor = recovered.unified!.newerCursor!

  // Late failure from req2 (and even a post-rebuild stale cursor call) MUST NOT retire the freshly committed around window.
  resolveReq2(windowInvalid())
  await expect(req2).rejects.toMatchObject({ code: 'chat-timeline-window-invalid' })
  post.mockRejectedValueOnce(windowInvalid())
  await expect(owner.read('ref', { mode: 'newer', cursor: staleCur1 })).rejects.toMatchObject({ code: 'chat-timeline-window-invalid' })

  const reopened = new UnifiedTimelineCache(directory)
  try {
    const cachedFresh = reopened.read(scope, '', freshAnchor)
    expect(cachedFresh?.unified?.newerCursor).toBe(freshCursor)
    expect(cachedFresh?.cache?.stale).toBe(false)
  } finally { reopened.close() }

  // A subsequent genuine invalidation against the NEW generation's cursor DOES retire the gen2 window.
  post.mockRejectedValueOnce(windowInvalid())
  await expect(owner.read('ref', { mode: 'newer', cursor: freshCursor })).rejects.toMatchObject({ code: 'chat-timeline-window-invalid' })
  const reopenedAfterGen2 = new UnifiedTimelineCache(directory)
  try { expect(reopenedAfterGen2.read(scope, '', freshAnchor)).toBeUndefined() }
  finally { reopenedAfterGen2.close() }
})

it('preserves a higher-ticket around window when an older page still exists with no prior retirement and oldCursor returns 2002, and still retires after ordinary invalidate() (R4-001)', async () => {
  const { directory, owner, post, store } = setup()
  const scope = JSON.stringify(['test', 1, 'chat'])
  const windowInvalid = () => new ArkmeUpstreamResponseError('arkme-code-2002', 'window invalid', false, 400, { reason: 'chat_timeline_window_invalid' })

  // 1. Old initial page committed (t1), then a fresh around window committed (t2 > t1) with NO prior retirement!
  post.mockResolvedValueOnce(response('old-gen1', { newer_has_more: true, newer_cursor: 'gen1-cur', window_token: 'win-gen1' }))
  const gen1 = await owner.read('ref')
  const gen1Cursor = gen1.unified!.newerCursor!

  post.mockResolvedValueOnce(response('fresh-gen2-around', {
    timeline_items: [{ event_id: 'event-gen2-keep', kind: 'wechat_import', source: 'wechat_import', occurred_at: 220, order_tie: 'event-gen2-keep', content_status: 'available', payload: { text_content: 'fresh-gen2-around' } }],
    newer_has_more: true,
    newer_cursor: 'gen2-cur',
    window_token: 'win-gen2',
  }))
  const gen2 = await owner.read('ref', { mode: 'around', itemUid: '1', recordOwnerUserId: 2 })
  const gen2Anchor = gen2.unified!.events[0]!.eventId

  // Late request using gen1Cursor (reserved AFTER gen2!) hits 2002 -> must delete ONLY gen1 (t1) and preserve gen2 (t2)!
  post.mockRejectedValueOnce(windowInvalid())
  await expect(owner.read('ref', { mode: 'newer', cursor: gen1Cursor })).rejects.toMatchObject({ code: 'chat-timeline-window-invalid' })

  const reopened = new UnifiedTimelineCache(directory)
  try {
    expect(reopened.read(scope, '', undefined, true)).toBeUndefined()
    const preserved = reopened.read(scope, '', gen2Anchor)
    expect(preserved?.unified?.newerCursor).toBe(gen2.unified!.newerCursor)
    expect(preserved?.cache?.stale).toBe(false)
  } finally { reopened.close() }

  // 2. Ordinary invalidate() advances scopes.fence; a subsequent window_retirement with empty hints must NOT become a no-op!
  const scope2 = JSON.stringify(['test', 1, 'chat-ordinary-inv'])
  store.invalidate(scope2)
  store.write(scope2, 'req-after-inv', gen2, { latest: true })
  expect(store.read(scope2, '', undefined, true)).toBeDefined()
  store.retireWindows(scope2)
  expect(store.read(scope2, '', undefined, true)).toBeUndefined()
})

it('revalidates unconfirmed projections across restart when BOTH pending-marker write AND worker retire-windows fail, and deletes corrupt markers after recovery (R4-003)', async () => {
  const directory = mkdtempSync(join(tmpdir(), 'arkme timeline dual-fail '))
  const scope = JSON.stringify(['test', 1, 'chat'])
  const journalPath = join(directory, 'timeline-pending-retirements.json')
  const worldCardItem = {
    event_id: 'world-dual-fail',
    kind: 'world_public',
    source: 'world_public',
    occurred_at: 150,
    order_tie: 'world-dual-fail',
    content_status: 'available',
    payload: { record_uid: 'rec-dual-fail', nick_name: '好友' },
  }
  const makeHost = (initialRejectRetire: boolean) => {
    let rejectRetire = initialRejectRetire
    const store = new UnifiedTimelineCache(directory)
    const post = vi.fn(async () => response())
    const commands: string[] = []
    const port: TimelineCachePort = {
      isClosed: false,
      async call<T>(command: TimelineCacheCommand): Promise<T> {
        commands.push(command.kind)
        if (rejectRetire && (command.kind === 'retire-windows' || command.kind === 'retire-all-windows')) {
          throw new Error('worker rejected retirement')
        }
        let result: unknown
        switch (command.kind) {
          case 'sync': result = store.sync(command.command); break
          case 'reserve': result = store.reserve(); break
          case 'invalidate-all': store.invalidateAll(); break
          case 'retire-all-windows': store.retireAllWindows(); break
          case 'deny-scope': result = store.denyScope(command.scope, command.ticket, command.identity); break
      case 'revalidate-access': store.requireAccessRevalidation(command.scope); break
          case 'retire-windows': store.retireWindows(command.scope, command.ticket, command.generation); break
          case 'confirm-access': result = store.confirmAccess(command.scope, command.ticket); break
          case 'read': result = store.read(command.scope, command.request, command.anchorId, command.latest); break
          case 'write': {
            const access = { restored: false }
            const accepted = store.write(command.scope, command.request, command.page, command.options, access)
            const page = accepted && command.readBack ? store.read(command.scope, command.request) : undefined
            result = access.restored && command.readBack ? { restoredAccess: true, page } : accepted && command.readBack ? page : accepted
            break
          }
          case 'invalidate': store.invalidate(command.scope, command.timelineItemKey, command.terminal, command.refreshOnly); break
          case 'invalidate-source': store.invalidateSource(command.sourceKey, command.timelineItemKey, command.terminal, command.refreshOnly); break
        }
        return result as T
      },
      close() {},
    }
    const owner = new UnifiedChatTimelineService(
      { config: { environment: 'test', fileStateDirectory: directory }, stateStore: { uniqueCode: async () => 'secret' },
        requireSession: async () => ({ userId: 1 }), authenticatedChatPost: post } as never,
      { openSourceRef: async () => ({ kind: 'private_chat', ownerRef: 'chat' }), sourceItem: async () => ({ sourceRef: 'ref', sourceKey: 'source-key', kind: 'private_chat' }),
        chatTimelineItemKey: async (_user: number, _chat: string, relation: string) => relation } as never,
      { projectChatTimelineItems: async () => [] } as never, {} as never, () => port,
    )
    return { owner, store, post, commands, setRejectRetire: (value: boolean) => { rejectRetire = value } }
  }
  cleanup.push(() => rmSync(directory, { recursive: true, force: true }))

  // 1. Host 1 commits synced native bodies + old world_public window cleanly, then worker rejects retire-windows -> persisted in scoped pending file!
  const host1 = makeHost(false)
  let oldCursor = ''
  try {
    await commitPinnedMessages(host1.owner, 2, 1, [100, 200])
    host1.post.mockResolvedValueOnce(response('old-initial', {
      timeline_items: [
        { event_id: 'event-old', kind: 'wechat_import', source: 'wechat_import', occurred_at: 120, order_tie: 'event-old', content_status: 'available', payload: { text_content: 'old-initial' } },
        worldCardItem,
      ],
      newer_has_more: false,
      newer_cursor: 'old-dual-cursor',
      window_token: 'win-dual-1',
    }))
    const initial = await host1.owner.read('ref')
    oldCursor = initial.unified!.newerCursor!
    // Worker rejects retirement -> single-writer keeps pending retirement durable in timeline-pending-mutations.<id>.json without main-thread SQLite writes.
    host1.setRejectRetire(true)
    host1.post.mockRejectedValueOnce(new ArkmeUpstreamResponseError('arkme-code-2002', 'window invalid', false, 400, { reason: 'chat_timeline_window_invalid' }))
    await expect(host1.owner.read('ref', { mode: 'newer', cursor: oldCursor })).rejects.toMatchObject({ code: 'chat-timeline-window-invalid' })
  } finally {
    host1.owner.dispose()
    await host1.owner.whenDisposed()
    host1.store.close()
  }

  // 2. Host 2 restarts (worker still rejecting): pending retirement blocks old projections while keeping synced native bodies readable!
  const host2 = makeHost(true)
  try {
    await expect(host2.owner.read('ref', { mode: 'newer', cursor: oldCursor, cacheOnly: true })).rejects.toMatchObject({ code: 'chat-timeline-cache-miss' })
    const offlineBodies = await host2.owner.read('ref', { cacheOnly: true })
    expect(offlineBodies.unified?.events.some(e => e.kind === 'world-public')).toBe(false)
    expect(offlineBodies.unified?.newerCursor).toBeUndefined()
    expect(offlineBodies.items.map(item => item.itemUid)).toEqual(['1', '2'])
  } finally {
    host2.owner.dispose()
    await host2.owner.whenDisposed()
    host2.store.close()
  }

  // 3. Host 3 restarts with a corrupt legacy journal AND corrupt pending file + healthy worker: retires old projections, preserves native bodies, AND cleans BOTH files!
  const corruptPendingPath = join(directory, 'timeline-pending-mutations.deadbeef.json')
  writeFileSync(journalPath, '{corrupt-json')
  writeFileSync(corruptPendingPath, '{corrupt-pending')
  const host3 = makeHost(false)
  try {
    const offlineBodies = await host3.owner.read('ref', { cacheOnly: true })
    expect(offlineBodies.unified?.events.some(e => e.kind === 'world-public')).toBe(false)
    expect(offlineBodies.items.map(item => item.itemUid)).toEqual(['1', '2'])
    expect(existsSync(journalPath)).toBe(false)
    expect(existsSync(corruptPendingPath)).toBe(false)
    host3.post.mockResolvedValueOnce(response('fresh-after-corrupt', { newer_cursor: 'fresh-cur-after-corrupt', window_token: 'win-fresh-corrupt' }))
    await host3.owner.read('ref')
    // Within the same running Host, fresh projections serve directly from SQLite without repeating retire-all-windows.
    const retireCountBeforeCacheHit = host3.commands.filter(c => c === 'retire-all-windows').length
    const cachedInSameHost = await host3.owner.read('ref', { cacheOnly: true })
    expect(host3.commands.filter(c => c === 'retire-all-windows')).toHaveLength(retireCountBeforeCacheHit)
    expect(cachedInSameHost.unified?.events.some(e => e.source === 'wechat_import')).toBe(true)
  } finally {
    host3.owner.dispose()
    host3.store.close()
  }

  // 4. Host 4 restarts cleanly: no legacy journal remains -> preserves committed offline windows directly without retire-all-windows!
  const host4 = makeHost(false)
  try {
    const cached = await host4.owner.read('ref', { cacheOnly: true })
    expect(host4.commands).not.toContain('retire-all-windows')
    expect(cached.unified?.events.some(e => e.source === 'wechat_import')).toBe(true)
    const rawProjection = host4.store.read(scope, '', undefined, true)
    expect(rawProjection?.unified?.newerCursor).toBeDefined()
  } finally {
    host4.owner.dispose()
    host4.store.close()
  }
})

it('rejects a late succeeding old-generation continuation and preserves a newer around window across repeated 2002s (R5-001)', async () => {
  const { directory, owner, post } = setup()
  const scope = JSON.stringify(['test', 1, 'chat'])
  const windowInvalid = () => new ArkmeUpstreamResponseError('arkme-code-2002', 'window invalid', false, 400, { reason: 'chat_timeline_window_invalid' })

  // 1. Old initial window (gen1, t1) commits, then fresh around window (gen2, t2 > t1) commits.
  post.mockResolvedValueOnce(response('gen1-initial', {
    timeline_items: [{ event_id: 'event-gen1-init', kind: 'wechat_import', source: 'wechat_import', occurred_at: 100, order_tie: 'event-gen1-init', content_status: 'available', payload: { text_content: 'gen1-initial' } }],
    newer_has_more: true,
    newer_cursor: 'gen1-cur-1',
    window_token: 'win-gen1-1',
  }))
  const gen1 = await owner.read('ref')
  const gen1Cursor = gen1.unified!.newerCursor!

  post.mockResolvedValueOnce(response('gen2-around', {
    timeline_items: [{ event_id: 'event-gen2-around', kind: 'wechat_import', source: 'wechat_import', occurred_at: 200, order_tie: 'event-gen2-around', content_status: 'available', payload: { text_content: 'gen2-around' } }],
    newer_has_more: true,
    newer_cursor: 'gen2-cur-1',
    window_token: 'win-gen2-1',
  }))
  const gen2 = await owner.read('ref', { mode: 'around', itemUid: '1', recordOwnerUserId: 2 })
  const gen2Anchor = gen2.unified!.events[0]!.eventId
  const gen2Cursor = gen2.unified!.newerCursor!

  // 2. Also commit a higher-ticket gen1 continuation BEFORE 2002 arrives (t_early > t2) to prove generation-based
  // deletion removes ALL gen1 pages regardless of ticket order while keeping gen2 intact.
  post.mockResolvedValueOnce(response('gen1-early-cont', {
    timeline_items: [{ event_id: 'event-gen1-early', kind: 'wechat_import', source: 'wechat_import', occurred_at: 110, order_tie: 'event-gen1-early', content_status: 'available', payload: { text_content: 'gen1-early-cont' } }],
    newer_has_more: true,
    newer_cursor: 'gen1-cur-2',
    window_token: 'win-gen1-2',
  }))
  const gen1Early = await owner.read('ref', { mode: 'newer', cursor: gen1Cursor })
  const gen1Cursor2 = gen1Early.unified!.newerCursor!

  // 3. Start TWO concurrent gen1 requests AFTER gen2: req1 (t3) hits 2002, while req2 (t4 > t3 > t2) succeeds late!
  const req1Gate = Promise.withResolvers<ReturnType<typeof response>>()
  const req2Gate = Promise.withResolvers<ReturnType<typeof response>>()
  post
    .mockImplementationOnce(() => req1Gate.promise)
    .mockImplementationOnce(() => req2Gate.promise)

  const req1 = owner.read('ref', { mode: 'newer', cursor: gen1Cursor })
  const req2 = owner.read('ref', { mode: 'newer', cursor: gen1Cursor2 })
  await vi.waitFor(() => expect(post).toHaveBeenCalledTimes(5))

  // req1 gets 2002 -> retires gen1 (deleting BOTH gen1-init and gen1-early-cont) while keeping gen2 untouched & stale=false!
  req1Gate.reject(windowInvalid())
  await expect(req1).rejects.toMatchObject({ code: 'chat-timeline-window-invalid' })

  // req2 (holding higher ticket t4 > t3 > t2 from gen1) SUCCEEDS late -> MUST be rejected as chat-timeline-stale and NEVER commit!
  req2Gate.resolve(response('gen1-late-success', {
    timeline_items: [{ event_id: 'event-gen1-late', kind: 'wechat_import', source: 'wechat_import', occurred_at: 120, order_tie: 'event-gen1-late', content_status: 'available', payload: { text_content: 'gen1-late-success' } }],
    newer_has_more: true,
    newer_cursor: 'gen1-cur-3',
    window_token: 'win-gen1-3',
  }))
  await expect(req2).rejects.toMatchObject({ code: 'chat-timeline-stale' })

  // A second late gen1 2002 MUST STILL preserve gen2!
  post.mockRejectedValueOnce(windowInvalid())
  await expect(owner.read('ref', { mode: 'newer', cursor: gen1Cursor2 })).rejects.toMatchObject({ code: 'chat-timeline-window-invalid' })

  // Verify SQLite directly: zero gen1 pages survive, req2 never persisted as stale=false, and gen2 is untouched & fresh.
  await expect(owner.read('ref', { mode: 'newer', cursor: gen1Cursor2, cacheOnly: true })).rejects.toMatchObject({ code: 'chat-timeline-cache-miss' })
  const reopenedAfterGen1 = new UnifiedTimelineCache(directory)
  try {
    expect(reopenedAfterGen1.read(scope, '', undefined, true)).toBeUndefined()
    expect(reopenedAfterGen1.read(scope, '', gen1Early.unified!.events[0]!.eventId)).toBeUndefined()
    const preservedGen2 = reopenedAfterGen1.read(scope, '', gen2Anchor)
    expect(preservedGen2?.unified?.newerCursor).toBe(gen2Cursor)
    expect(preservedGen2?.cache?.stale).toBe(false)
  } finally { reopenedAfterGen1.close() }

  // 4. A gen2 continuation commits cleanly, and a later genuine 2002 on gen2 retires ALL gen2 pages!
  post.mockResolvedValueOnce(response('gen2-cont', {
    timeline_items: [{ event_id: 'event-gen2-cont', kind: 'wechat_import', source: 'wechat_import', occurred_at: 210, order_tie: 'event-gen2-cont', content_status: 'available', payload: { text_content: 'gen2-cont' } }],
    newer_has_more: false,
    newer_cursor: 'gen2-cur-2',
    window_token: 'win-gen2-2',
  }))
  const gen2Cont = await owner.read('ref', { mode: 'newer', cursor: gen2Cursor })
  expect(gen2Cont.cache?.persistence).toBe('committed')

  post.mockRejectedValueOnce(windowInvalid())
  await expect(owner.read('ref', { mode: 'newer', cursor: gen2Cont.unified!.newerCursor! })).rejects.toMatchObject({ code: 'chat-timeline-window-invalid' })

  const reopenedAfterGen2 = new UnifiedTimelineCache(directory)
  try {
    expect(reopenedAfterGen2.read(scope, '', gen2Anchor)).toBeUndefined()
    expect(reopenedAfterGen2.read(scope, '', gen2Cont.unified!.events[0]!.eventId)).toBeUndefined()
  } finally { reopenedAfterGen2.close() }
})

it('retires both conversation A and B across restart even if a partial legacy journal only listed A and B failed while worker rejected (R5-002)', async () => {
  const directory = mkdtempSync(join(tmpdir(), 'arkme timeline multi-scope-fail '))
  const legacyJournalPath = join(directory, 'timeline-pending-retirements.json')
  const scopeA = JSON.stringify(['test', 1, 'chat-a'])
  const scopeB = JSON.stringify(['test', 1, 'chat-b'])
  const worldCard = (id: string) => ({
    event_id: `world-${id}`,
    kind: 'world_public',
    source: 'world_public',
    occurred_at: 150,
    order_tie: `world-${id}`,
    content_status: 'available',
    payload: { record_uid: `rec-${id}`, nick_name: '好友' },
  })
  const makeHost = (initialRejectRetire: boolean) => {
    let rejectRetire = initialRejectRetire
    const store = new UnifiedTimelineCache(directory)
    const post = vi.fn(async (_route?: string, body?: { chat_session_uid?: string }) => response('default', { chat_session_uid: body?.chat_session_uid ?? 'chat-a' }))
    const commands: string[] = []
    const port: TimelineCachePort = {
      isClosed: false,
      async call<T>(command: TimelineCacheCommand): Promise<T> {
        commands.push(command.kind)
        if (rejectRetire && (command.kind === 'retire-windows' || command.kind === 'retire-all-windows')) {
          throw new Error('worker rejected retirement')
        }
        let result: unknown
        switch (command.kind) {
          case 'sync': result = store.sync(command.command); break
          case 'reserve': result = store.reserve(); break
          case 'invalidate-all': store.invalidateAll(); break
          case 'retire-all-windows': store.retireAllWindows(); break
          case 'deny-scope': result = store.denyScope(command.scope, command.ticket, command.identity); break
      case 'revalidate-access': store.requireAccessRevalidation(command.scope); break
          case 'retire-windows': store.retireWindows(command.scope, command.ticket, command.generation); break
          case 'confirm-access': result = store.confirmAccess(command.scope, command.ticket); break
          case 'read': result = store.read(command.scope, command.request, command.anchorId, command.latest); break
          case 'write': {
            const access = { restored: false }
            const accepted = store.write(command.scope, command.request, command.page, command.options, access)
            const page = accepted && command.readBack ? store.read(command.scope, command.request) : undefined
            result = access.restored && command.readBack ? { restoredAccess: true, page } : accepted && command.readBack ? page : accepted
            break
          }
          case 'invalidate': store.invalidate(command.scope, command.timelineItemKey, command.terminal, command.refreshOnly); break
          case 'invalidate-source': store.invalidateSource(command.sourceKey, command.timelineItemKey, command.terminal, command.refreshOnly); break
        }
        return result as T
      },
      close() {},
    }
    const owner = new UnifiedChatTimelineService(
      { config: { environment: 'test', fileStateDirectory: directory }, stateStore: { uniqueCode: async () => 'secret' },
        requireSession: async () => ({ userId: 1 }), authenticatedChatPost: post } as never,
      {
        openSourceRef: async (ref: string) => ({ kind: 'private_chat', ownerRef: ref === 'ref-b' ? 'chat-b' : 'chat-a' }),
        sourceItem: async (src: { ownerRef: string }) => ({ sourceRef: src.ownerRef === 'chat-b' ? 'ref-b' : 'ref-a', sourceKey: `key-${src.ownerRef}`, kind: 'private_chat' }),
        chatTimelineItemKey: async (_user: number, _chat: string, relation: string) => relation,
      } as never,
      { projectChatTimelineItems: async () => [] } as never, {} as never, () => port,
    )
    return { owner, store, post, commands, setRejectRetire: (value: boolean) => { rejectRetire = value } }
  }
  const seedSyncedBodies = async (owner: UnifiedChatTimelineService) => {
    const { epoch } = await owner.sync<import('../src/chat-message-sync.js').ChatSyncPlan>({ action: 'begin', account: 'test:1' })
    const makeSession = (uid: string, scope: string, sourceKey: string, msgId: string) => ({
      uid, kind: 1, membership: 1, accessible: true, complete: true,
      position: { cursor: 10, initialized: true, membership_version: 1 }, cacheRequired: false, scope, sourceKey,
      work: [{ id: msgId, revision: 1, version: 1, state: 'available' as const, sequence: 1, unread: true, eventId: `ev:${msgId}`, itemKey: `k:${msgId}` }],
    })
    const sessions = [makeSession('chat-a', scopeA, 'key-chat-a', 'a-1'), makeSession('chat-b', scopeB, 'key-chat-b', 'b-1')]
    const manifestPage = { manifest: true, checkpoint: 'cp-ab', hasMore: false, retry: false, sessions }
    await owner.sync({ action: 'manifest', account: 'test:1', epoch, expectedCheckpoint: '', page: manifestPage, ticket: await owner.syncTicket(), now: 0 })
    await owner.sync({ action: 'freeze', account: 'test:1', epoch })
    await owner.sync({
      action: 'commit', account: 'test:1', epoch, expectedCheckpoint: 'cp-ab', ticket: await owner.syncTicket(), now: 0,
      page: {
        ...manifestPage, manifest: false,
        sessions: sessions.map(s => ({
          ...s,
          work: s.work.map(w => ({
            ...w,
            event: {
              eventId: w.eventId, kind: 'message' as const, source: 'messages' as const, occurredAtMillis: 100, orderTie: w.id, contentStatus: 'available' as const,
              item: { itemUid: w.id, sequence: 1, recordOwnerUserId: 2, recordVersion: 1, timelineItemKey: w.itemKey, textContent: `body-${w.id}` } as never,
            },
          })),
        })),
      },
    })
  }
  cleanup.push(() => rmSync(directory, { recursive: true, force: true }))

  // 1. Host 1 commits synced native bodies and projections for BOTH A and B.
  const host1 = makeHost(false)
  let cursorA = ''
  let cursorB = ''
  try {
    await seedSyncedBodies(host1.owner)
    host1.post
      .mockResolvedValueOnce(response('a-init', {
        chat_session_uid: 'chat-a',
        timeline_items: [
          { event_id: 'ev-a-old', kind: 'wechat_import', source: 'wechat_import', occurred_at: 120, order_tie: 'ev-a-old', content_status: 'available', payload: { text_content: 'a-init' } },
          worldCard('a'),
        ],
        newer_cursor: 'cur-a-old',
        window_token: 'win-a-old',
      }))
      .mockResolvedValueOnce(response('b-init', {
        chat_session_uid: 'chat-b',
        timeline_items: [
          { event_id: 'ev-b-old', kind: 'wechat_import', source: 'wechat_import', occurred_at: 120, order_tie: 'ev-b-old', content_status: 'available', payload: { text_content: 'b-init' } },
          worldCard('b'),
        ],
        newer_cursor: 'cur-b-old',
        window_token: 'win-b-old',
      }))
    cursorA = (await host1.owner.read('ref-a')).unified!.newerCursor!
    cursorB = (await host1.owner.read('ref-b')).unified!.newerCursor!

    // Worker starts rejecting retirements; A gets 2002, then a partial legacy journal containing ONLY A sits on disk,
    // and B also gets 2002 while worker still rejects.
    host1.setRejectRetire(true)
    const windowInvalid = () => new ArkmeUpstreamResponseError('arkme-code-2002', 'window invalid', false, 400, { reason: 'chat_timeline_window_invalid' })
    host1.post.mockRejectedValueOnce(windowInvalid()).mockRejectedValueOnce(windowInvalid())
    await expect(host1.owner.read('ref-a', { mode: 'newer', cursor: cursorA })).rejects.toMatchObject({ code: 'chat-timeline-window-invalid' })
    writeFileSync(legacyJournalPath, JSON.stringify([{ scope: scopeA, cursors: [cursorA], windowTokens: [], requestKeys: [] }]))
    await expect(host1.owner.read('ref-b', { mode: 'newer', cursor: cursorB })).rejects.toMatchObject({ code: 'chat-timeline-window-invalid' })
  } finally {
    host1.owner.dispose()
    host1.store.close()
  }

  // 2. Host 2 restarts (worker STILL rejecting): MUST NOT trust the partial legacy journal that only listed A;
  // BOTH A and B projections & stale cursors are blocked while synced native bodies remain readable!
  const host2 = makeHost(true)
  try {
    await expect(host2.owner.read('ref-a', { mode: 'newer', cursor: cursorA, cacheOnly: true })).rejects.toMatchObject({ code: 'chat-timeline-cache-miss' })
    await expect(host2.owner.read('ref-b', { mode: 'newer', cursor: cursorB, cacheOnly: true })).rejects.toMatchObject({ code: 'chat-timeline-cache-miss' })
    const offlineA = await host2.owner.read('ref-a', { cacheOnly: true })
    const offlineB = await host2.owner.read('ref-b', { cacheOnly: true })
    expect(offlineA.unified?.events.some(e => e.kind === 'world-public')).toBe(false)
    expect(offlineA.unified?.newerCursor).toBeUndefined()
    expect(offlineA.items.map(i => i.itemUid)).toEqual(['a-1'])
    expect(offlineB.unified?.events.some(e => e.kind === 'world-public')).toBe(false)
    expect(offlineB.unified?.newerCursor).toBeUndefined()
    expect(offlineB.items.map(i => i.itemUid)).toEqual(['b-1'])
  } finally {
    host2.owner.dispose()
    host2.store.close()
  }

  // 3. Host 3 restarts with healthy worker: runs retire-all-windows for BOTH A and B, removes stale legacy journal, preserves native bodies!
  const host3 = makeHost(false)
  try {
    const offlineB = await host3.owner.read('ref-b', { cacheOnly: true })
    expect(offlineB.unified?.events.some(e => e.kind === 'world-public')).toBe(false)
    expect(offlineB.items.map(i => i.itemUid)).toEqual(['b-1'])
    expect(existsSync(legacyJournalPath)).toBe(false)
    expect(host3.store.read(scopeA, '', undefined, true)).toBeUndefined()
    expect(host3.store.read(scopeB, '', undefined, true)).toBeUndefined()
  } finally {
    host3.owner.dispose()
    host3.store.close()
  }
})

it('never leaves a clean sentinel when queue overflow escalates retirement to invalidateAll while a late write finishes, and keeps synced native bodies readable across restart (R6-001)', async () => {
  const directory = mkdtempSync(join(tmpdir(), 'arkme timeline overflow-clean '))
  const cleanSentinelPath = join(directory, 'timeline-projections-clean')
  const scope = JSON.stringify(['test', 1, 'chat'])
  const worldCard = {
    event_id: 'world-overflow',
    kind: 'world_public',
    source: 'world_public',
    occurred_at: 150,
    order_tie: 'world-overflow',
    content_status: 'available',
    payload: { record_uid: 'rec-overflow', nick_name: '好友' },
  }
  const makeHost = (initialRejectMutations: boolean) => {
    let rejectMutations = initialRejectMutations
    let pauseNextWrite: ReturnType<typeof Promise.withResolvers<void>> | undefined
    const store = new UnifiedTimelineCache(directory)
    const post = vi.fn(async () => response())
    const commands: string[] = []
    const port: TimelineCachePort = {
      isClosed: false,
      async call<T>(command: TimelineCacheCommand): Promise<T> {
        commands.push(command.kind)
        if (rejectMutations && ['retire-windows', 'retire-all-windows', 'invalidate-all', 'invalidate', 'invalidate-source'].includes(command.kind)) {
          throw new Error('worker rejected mutation')
        }
        let result: unknown
        switch (command.kind) {
          case 'sync': result = store.sync(command.command); break
          case 'reserve': result = store.reserve(); break
          case 'invalidate-all': store.invalidateAll(); break
          case 'retire-all-windows': store.retireAllWindows(); break
          case 'deny-scope': result = store.denyScope(command.scope, command.ticket, command.identity); break
      case 'revalidate-access': store.requireAccessRevalidation(command.scope); break
          case 'retire-windows': store.retireWindows(command.scope, command.ticket, command.generation); break
          case 'confirm-access': result = store.confirmAccess(command.scope, command.ticket); break
          case 'read': result = store.read(command.scope, command.request, command.anchorId, command.latest); break
          case 'write': {
            const access = { restored: false }
            const accepted = store.write(command.scope, command.request, command.page, command.options, access)
            const page = accepted && command.readBack ? store.read(command.scope, command.request) : undefined
            if (pauseNextWrite) {
              const gate = pauseNextWrite
              pauseNextWrite = undefined
              await gate.promise
            }
            result = access.restored && command.readBack ? { restoredAccess: true, page } : accepted && command.readBack ? page : accepted
            break
          }
          case 'invalidate': store.invalidate(command.scope, command.timelineItemKey, command.terminal, command.refreshOnly); break
          case 'invalidate-source': store.invalidateSource(command.sourceKey, command.timelineItemKey, command.terminal, command.refreshOnly); break
        }
        return result as T
      },
      close() {},
    }
    const owner = new UnifiedChatTimelineService(
      { config: { environment: 'test', fileStateDirectory: directory }, stateStore: { uniqueCode: async () => 'secret' },
        requireSession: async () => ({ userId: 1 }), authenticatedChatPost: post } as never,
      { openSourceRef: async () => ({ kind: 'private_chat', ownerRef: 'chat' }), sourceItem: async () => ({ sourceRef: 'ref', sourceKey: 'source-key', kind: 'private_chat' }),
        chatTimelineItemKey: async (_user: number, _chat: string, relation: string) => relation } as never,
      { projectChatTimelineItems: async () => [] } as never, {} as never, () => port,
    )
    return {
      owner,
      store,
      post,
      commands,
      setRejectMutations: (value: boolean) => { rejectMutations = value },
      pauseNextWrite: () => {
        pauseNextWrite = Promise.withResolvers<void>()
        return pauseNextWrite
      },
    }
  }
  cleanup.push(() => rmSync(directory, { recursive: true, force: true }))

  // 1. Host 1 commits synced native bodies + old projection, then starts a write that completes late AFTER queue overflow triggers invalidateAll.
  const host1 = makeHost(false)
  let oldCursor = ''
  try {
    await commitPinnedMessages(host1.owner, 2, 1, [100, 200])
    host1.post.mockResolvedValueOnce(response('old-overflow', {
      timeline_items: [
        { event_id: 'ev-overflow-old', kind: 'wechat_import', source: 'wechat_import', occurred_at: 120, order_tie: 'ev-overflow-old', content_status: 'available', payload: { text_content: 'old-overflow' } },
        worldCard,
      ],
      newer_has_more: false,
      newer_cursor: 'cur-overflow-old',
      window_token: 'win-overflow-1',
    }))
    const initial = await host1.owner.read('ref')
    oldCursor = initial.unified!.newerCursor!
    // While running, no static '1' clean sentinel may exist on disk.
    expect(existsSync(cleanSentinelPath)).toBe(false)

    // Launch a second read whose write commit pauses right before returning its receipt.
    const lateWriteGate = host1.pauseNextWrite()
    host1.post.mockResolvedValueOnce(response('late-write', {
      timeline_items: [
        { event_id: 'ev-late-write', kind: 'wechat_import', source: 'wechat_import', occurred_at: 130, order_tie: 'ev-late-write', content_status: 'available', payload: { text_content: 'late-write' } },
        worldCard,
      ],
      newer_has_more: false,
      newer_cursor: 'cur-late-write',
      window_token: 'win-late-write',
    }))
    const lateRead = host1.owner.read('ref', { mode: 'around', itemUid: '1', recordOwnerUserId: 2 })
    await vi.waitFor(() => expect(host1.commands.filter(c => c === 'write')).toHaveLength(2))

    // Reject worker mutations, enqueue 2002 retirement, then overflow pendingInvalidations (>=512) so retirement escalates to invalidateAll + epoch++.
    host1.setRejectMutations(true)
    host1.post.mockRejectedValueOnce(new ArkmeUpstreamResponseError('arkme-code-2002', 'window invalid', false, 400, { reason: 'chat_timeline_window_invalid' }))
    await expect(host1.owner.read('ref', { mode: 'newer', cursor: oldCursor })).rejects.toMatchObject({ code: 'chat-timeline-window-invalid' })
    for (let i = 0; i < 515; i += 1) {
      await host1.owner.invalidate(`other-source-${i}`, `item-${i}`)
    }

    // Release the late write receipt while invalidateAll is still unconfirmed -> MUST reject as stale AND MUST NOT create clean sentinel!
    lateWriteGate.resolve()
    await expect(lateRead).rejects.toMatchObject({ code: 'chat-timeline-stale' })
    expect(existsSync(cleanSentinelPath)).toBe(false)
  } finally {
    host1.owner.dispose()
    await host1.owner.whenDisposed()
    host1.store.close()
  }
  // dispose() with unconfirmed invalidateAll MUST NOT write clean sentinel and MUST keep a durable pending file.
  expect(existsSync(cleanSentinelPath)).toBe(false)
  expect(readdirSync(directory).some(name => /^timeline-pending-mutations\.[a-f0-9]+\.json$/.test(name))).toBe(true)

  // 2. Host 2 restarts while worker still rejects mutations: pending invalidateAll keeps offline reads blocked!
  const host2 = makeHost(true)
  try {
    await expect(host2.owner.read('ref', { mode: 'newer', cursor: oldCursor, cacheOnly: true })).rejects.toMatchObject({ code: 'chat-timeline-cache-miss' })
    await expect(host2.owner.read('ref', { cacheOnly: true })).rejects.toMatchObject({ code: 'chat-timeline-cache-miss' })
  } finally {
    host2.owner.dispose()
    await host2.owner.whenDisposed()
    host2.store.close()
  }

  // 3. Host 3 restarts with healthy single worker: replays invalidateAll through the single worker, cleans pending file, commits fresh window and preserves it across normal restart!
  const host3 = makeHost(false)
  try {
    await expect(host3.owner.read('ref', { cacheOnly: true })).rejects.toMatchObject({ code: 'chat-timeline-cache-miss' })
    expect(host3.commands).toContain('invalidate-all')
    expect(host3.store.read(scope, '', undefined, true)).toBeUndefined()
    expect(readdirSync(directory).some(name => /^timeline-pending-mutations\.[a-f0-9]+\.json$/.test(name))).toBe(false)
    host3.post.mockResolvedValueOnce(response('fresh-after-overflow', { newer_cursor: 'cur-fresh', window_token: 'win-fresh' }))
    await host3.owner.read('ref')
  } finally {
    host3.owner.dispose()
    await host3.owner.whenDisposed()
    host3.store.close()
  }
  expect(existsSync(cleanSentinelPath)).toBe(false)

  const host4 = makeHost(false)
  try {
    const cached = await host4.owner.read('ref', { cacheOnly: true })
    expect(host4.commands).not.toContain('retire-all-windows')
    expect(cached.unified?.events.some(e => e.source === 'wechat_import')).toBe(true)
  } finally {
    host4.owner.dispose()
    host4.store.close()
  }
})

it('preserves confirmed offline windows (unsynced native messages and wechat_import) across normal restart while persistently retiring/denying only affected scopes in the single SQLite authority when worker rejects or dispose interrupts revocation (R7-001, R8-002)', async () => {
  const directory = mkdtempSync(join(tmpdir(), 'arkme timeline sqlite-authority '))
  const timelineDir = join(directory, 'timeline')
  const scopeNormal = JSON.stringify(['test', 1, 'chat-normal'])
  const scopeRetired = JSON.stringify(['test', 1, 'chat-retired'])
  const scopeRevoked = JSON.stringify(['test', 1, 'chat-revoked'])
  const worldCard = (id: string) => ({
    event_id: `world-${id}`,
    kind: 'world_public',
    source: 'world_public',
    occurred_at: 150,
    order_tie: `world-${id}`,
    content_status: 'available',
    payload: { record_uid: `rec-${id}`, nick_name: '好友' },
  })
  cleanup.push(() => rmSync(directory, { recursive: true, force: true }))

  const makeHost = (initialRejectMutations: boolean) => {
    let rejectMutations = initialRejectMutations
    let sessionGate: ReturnType<typeof Promise.withResolvers<void>> | undefined
    const store = new UnifiedTimelineCache(timelineDir)
    const post = vi.fn(async (_route?: string, body?: { chat_session_uid?: string }) => response('default', { chat_session_uid: body?.chat_session_uid ?? 'chat-normal' }))
    const commands: string[] = []
    const port: TimelineCachePort = {
      isClosed: false,
      async call<T>(command: TimelineCacheCommand): Promise<T> {
        commands.push(command.kind)
        if (rejectMutations && (command.kind === 'retire-windows' || command.kind === 'retire-all-windows' || command.kind === 'deny-scope')) {
          throw new Error('worker rejected mutation')
        }
        let result: unknown
        switch (command.kind) {
          case 'sync': result = store.sync(command.command); break
          case 'reserve': result = store.reserve(); break
          case 'invalidate-all': store.invalidateAll(); break
          case 'retire-all-windows': store.retireAllWindows(); break
          case 'deny-scope': result = store.denyScope(command.scope, command.ticket, command.identity); break
      case 'revalidate-access': store.requireAccessRevalidation(command.scope); break
          case 'retire-windows': store.retireWindows(command.scope, command.ticket, command.generation); break
          case 'confirm-access': result = store.confirmAccess(command.scope, command.ticket); break
          case 'read': result = store.read(command.scope, command.request, command.anchorId, command.latest); break
          case 'write': {
            const access = { restored: false }
            const accepted = store.write(command.scope, command.request, command.page, command.options, access)
            const page = accepted && command.readBack ? store.read(command.scope, command.request) : undefined
            result = access.restored && command.readBack ? { restoredAccess: true, page } : accepted && command.readBack ? page : accepted
            break
          }
          case 'invalidate': store.invalidate(command.scope, command.timelineItemKey, command.terminal, command.refreshOnly); break
          case 'invalidate-source': store.invalidateSource(command.sourceKey, command.timelineItemKey, command.terminal, command.refreshOnly); break
        }
        return result as T
      },
      close() {},
    }
    const owner = new UnifiedChatTimelineService(
      {
        config: { environment: 'test', fileStateDirectory: directory },
        stateStore: { uniqueCode: async () => 'secret' },
        requireSession: async () => {
          if (sessionGate) {
            const gate = sessionGate
            sessionGate = undefined
            await gate.promise
          }
          return { userId: 1, refreshToken: 'tok-1' }
        },
        authenticatedChatPost: post,
      } as never,
      {
        openSourceRef: async (ref: string) => ({ kind: 'private_chat', ownerRef: ref === 'ref-retired' ? 'chat-retired' : ref === 'ref-revoked' ? 'chat-revoked' : 'chat-normal' }),
        sourceItem: async (src: { ownerRef: string }) => ({ sourceRef: `ref-${src.ownerRef.replace('chat-', '')}`, sourceKey: `key-${src.ownerRef}`, kind: 'private_chat' }),
        chatTimelineItemKey: async (_user: number, _chat: string, relation: string) => relation,
      } as never,
      {
        projectChatTimelineItems: async (payloads: Array<{ relation: { rel_uid: string; record_uid: string; seq: number }; text: string }>) =>
          payloads.map<ArkmeTimelineItem>(p => ({
            itemUid: p.relation.record_uid,
            sequence: p.relation.seq,
            recordOwnerUserId: 7,
            senderName: 'peer',
            isMe: false,
            status: 1,
            sendAtMillis: 100,
            title: '',
            textContent: p.text,
            timelineItemKey: p.relation.rel_uid,
          })),
      } as never,
      {} as never,
      () => port,
    )
    return {
      owner,
      store,
      post,
      commands,
      setRejectMutations: (value: boolean) => { rejectMutations = value },
      deferNextSession: () => {
        sessionGate = Promise.withResolvers<void>()
        return sessionGate
      },
    }
  }

  // 1. Host 1 commits THREE conversations WITHOUT any independent message sync:
  // - chat-normal: contains an unsynced native message + a wechat_import entry (must survive normal restart AND other scopes' failures!)
  // - chat-retired: will hit 2002 while worker rejects retire-windows
  // - chat-revoked: will hit 2001 revocation interrupted by dispose() while awaiting requireSession()
  const host1 = makeHost(false)
  let retiredCursor = ''
  let revokedCursor = ''
  try {
    host1.post
      .mockResolvedValueOnce(response('wechat-normal', {
        chat_session_uid: 'chat-normal',
        timeline_items: [
          {
            event_id: 'ev-native-unsynced',
            kind: 'message',
            source: 'messages',
            occurred_at: 100,
            order_tie: '0001',
            content_status: 'available',
            payload: { relation: { rel_uid: 'rel-normal-1', record_uid: 'rec-normal-1', record_owner_user_id: 7, seq: 1 }, text: 'unsynced-native-body' },
          },
          { event_id: 'ev-wechat-normal', kind: 'wechat_import', source: 'wechat_import', occurred_at: 110, order_tie: '0002', content_status: 'available', payload: { text_content: 'wechat-import-body' } },
        ],
        sources: CHAT_TIMELINE_SOURCES.map(src => ({ source: src, status: 'ready', item_count: src === 'messages' || src === 'wechat_import' ? 1 : 0 })),
        newer_has_more: false,
        newer_cursor: 'cur-normal',
        window_token: 'win-normal',
      }))
      .mockResolvedValueOnce(response('retired-init', {
        chat_session_uid: 'chat-retired',
        timeline_items: [
          { event_id: 'ev-retired', kind: 'wechat_import', source: 'wechat_import', occurred_at: 120, order_tie: 'ev-retired', content_status: 'available', payload: { text_content: 'retired-init' } },
          worldCard('retired'),
        ],
        newer_has_more: false,
        newer_cursor: 'cur-retired',
        window_token: 'win-retired',
      }))
      .mockResolvedValueOnce(response('revoked-init', {
        chat_session_uid: 'chat-revoked',
        timeline_items: [
          { event_id: 'ev-revoked', kind: 'wechat_import', source: 'wechat_import', occurred_at: 125, order_tie: 'ev-revoked', content_status: 'available', payload: { text_content: 'revoked-init' } },
          worldCard('revoked'),
        ],
        newer_has_more: false,
        newer_cursor: 'cur-revoked',
        window_token: 'win-revoked',
      }))
    await host1.owner.read('ref-normal')
    retiredCursor = (await host1.owner.read('ref-retired')).unified!.newerCursor!
    revokedCursor = (await host1.owner.read('ref-revoked')).unified!.newerCursor!
  } finally {
    host1.owner.dispose()
    host1.store.close()
  }

  // 2. Normal restart (Host 2): chat-normal's unsynced native message AND wechat_import MUST remain readable offline with ZERO retire-all-windows (R8-002)!
  const host2 = makeHost(false)
  try {
    const offlineNormal = await host2.owner.read('ref-normal', { cacheOnly: true })
    expect(host2.commands).not.toContain('retire-all-windows')
    expect(offlineNormal.items.map(i => i.textContent)).toEqual(['unsynced-native-body'])
    expect(offlineNormal.unified?.events.some(e => e.source === 'wechat_import')).toBe(true)

    // 3. Now inject BOTH failures in Host 2:
    // (a) chat-retired receives 2002 while worker rejects retire-windows -> single SQLite authority retires ONLY chat-retired's generation;
    // (b) chat-revoked receives 2001 revocation and dispose() interrupts while awaiting requireSession() -> single SQLite authority denies ONLY chat-revoked!
    host2.setRejectMutations(true)
    host2.post.mockRejectedValueOnce(new ArkmeUpstreamResponseError('arkme-code-2002', 'window invalid', false, 400, { reason: 'chat_timeline_window_invalid' }))
    await expect(host2.owner.read('ref-retired', { mode: 'newer', cursor: retiredCursor })).rejects.toMatchObject({ code: 'chat-timeline-window-invalid' })

    let deferredSession: ReturnType<typeof Promise.withResolvers<void>> | undefined
    host2.post.mockImplementationOnce(async () => {
      deferredSession = host2.deferNextSession()
      throw new ArkmePluginError('arkme-code-2001', '已退出群聊', false, 403)
    })
    const revocationResult = host2.owner.read('ref-revoked').then(() => undefined, error => error)
    await vi.waitFor(() => expect(deferredSession).toBeDefined())
    host2.owner.dispose()
    deferredSession!.resolve()
    expect(await revocationResult).toMatchObject({ code: 'arkme-code-2001' })
  } finally {
    host2.owner.dispose()
    host2.store.close()
  }

  // 4. Restart offline (Host 3):
  // - chat-retired old projection & cursor are gone;
  // - chat-revoked old projection & cursor are gone;
  // - chat-normal's confirmed offline window (unsynced native message + wechat_import) STILL survives untouched!
  const host3 = makeHost(false)
  try {
    await expect(host3.owner.read('ref-retired', { mode: 'newer', cursor: retiredCursor, cacheOnly: true })).rejects.toMatchObject({ code: 'chat-timeline-cache-miss' })
    await expect(host3.owner.read('ref-retired', { cacheOnly: true })).rejects.toMatchObject({ code: 'chat-timeline-cache-miss' })
    await expect(host3.owner.read('ref-revoked', { mode: 'newer', cursor: revokedCursor, cacheOnly: true })).rejects.toMatchObject({ code: 'chat-timeline-cache-miss' })
    await expect(host3.owner.read('ref-revoked', { cacheOnly: true })).rejects.toMatchObject({ code: 'chat-timeline-cache-miss' })
    expect(host3.store.read(scopeRetired, '', undefined, true)).toBeUndefined()
    expect(host3.store.read(scopeRevoked, '', undefined, true)).toBeUndefined()

    const preservedNormal = await host3.owner.read('ref-normal', { cacheOnly: true })
    expect(host3.commands).not.toContain('retire-all-windows')
    expect(preservedNormal.items.map(i => i.textContent)).toEqual(['unsynced-native-body'])
    expect(preservedNormal.unified?.events.some(e => e.source === 'wechat_import')).toBe(true)
    expect(host3.store.read(scopeNormal, '', undefined, true)).toBeDefined()
  } finally {
    host3.owner.dispose()
    await host3.owner.whenDisposed()
    host3.store.close()
  }
})

it('never blocks the Host event loop on SQLITE_BUSY during dispose and replays only unconfirmed affected scopes on restart while unrelated chats stay readable offline (R9-001)', async () => {
  const directory = mkdtempSync(join(tmpdir(), 'arkme timeline r9-001 busy '))
  const timelineDir = join(directory, 'timeline')
  const scopeNormal = JSON.stringify(['test', 1, 'chat-normal'])
  const scopeRevoked = JSON.stringify(['test', 1, 'chat-revoked'])
  const scopeRetired = JSON.stringify(['test', 1, 'chat-retired'])
  cleanup.push(() => rmSync(directory, { recursive: true, force: true }))

  const makeHost = (mode: 'healthy' | 'sqlite-busy') => {
    let busyMode = mode === 'sqlite-busy'
    let sessionGate: ReturnType<typeof Promise.withResolvers<void>> | undefined
    const store = new UnifiedTimelineCache(timelineDir)
    const post = vi.fn(async (_route?: string, body?: { chat_session_uid?: string }) =>
      response('default', { chat_session_uid: body?.chat_session_uid ?? 'chat-normal' }))
    const commands: string[] = []
    let closeCalls = 0
    const execute = async <T>(command: TimelineCacheCommand): Promise<T> => {
      commands.push(command.kind)
      if (busyMode && (command.kind === 'deny-scope' || command.kind === 'retire-windows' || command.kind === 'revalidate-access')) {
        const busyError = Object.assign(new Error('database is locked'), { code: 'ERR_SQLITE_ERROR', errcode: 5 })
        throw busyError
      }
      let result: unknown
      switch (command.kind) {
        case 'sync': result = store.sync(command.command); break
        case 'reserve': result = store.reserve(); break
        case 'invalidate-all': store.invalidateAll(); break
        case 'retire-all-windows': store.retireAllWindows(); break
        case 'deny-scope': result = store.denyScope(command.scope, command.ticket, command.identity); break
        case 'revalidate-access': store.requireAccessRevalidation(command.scope); break
        case 'retire-windows': store.retireWindows(command.scope, command.ticket, command.generation); break
        case 'confirm-access': result = store.confirmAccess(command.scope, command.ticket); break
        case 'read': result = store.read(command.scope, command.request, command.anchorId, command.latest); break
        case 'write': {
          const access = { restored: false }
          const accepted = store.write(command.scope, command.request, command.page, command.options, access)
          const page = accepted && command.readBack ? store.read(command.scope, command.request) : undefined
          result = access.restored && command.readBack ? { restoredAccess: true, page } : accepted && command.readBack ? page : accepted
          break
        }
        case 'invalidate': store.invalidate(command.scope, command.timelineItemKey, command.terminal, command.refreshOnly); break
        case 'invalidate-source': store.invalidateSource(command.sourceKey, command.timelineItemKey, command.terminal, command.refreshOnly); break
      }
      return result as T
    }
    const port: TimelineCachePort = {
      isClosed: false,
      call: execute,
      flushOnClose: execute,
      close() { closeCalls += 1 },
    }
    const owner = new UnifiedChatTimelineService(
      {
        config: { environment: 'test', fileStateDirectory: directory },
        stateStore: { uniqueCode: async () => 'secret' },
        requireSession: async () => {
          if (sessionGate) {
            const gate = sessionGate
            sessionGate = undefined
            await gate.promise
          }
          return { userId: 1, refreshToken: 'tok-1' }
        },
        authenticatedChatPost: post,
      } as never,
      {
        openSourceRef: async (ref: string) => ({ kind: 'private_chat', ownerRef: ref.replace('ref-', 'chat-') }),
        sourceItem: async (src: { ownerRef: string }) => ({ sourceRef: `ref-${src.ownerRef.replace('chat-', '')}`, sourceKey: `key-${src.ownerRef}`, kind: 'private_chat' }),
        chatTimelineItemKey: async (_user: number, _chat: string, relation: string) => relation,
      } as never,
      {
        projectChatTimelineItems: async (payloads: Array<{ relation: { rel_uid: string; record_uid: string; seq: number }; text: string }>) =>
          payloads.map<ArkmeTimelineItem>(p => ({
            itemUid: p.relation.record_uid,
            sequence: p.relation.seq,
            recordOwnerUserId: 7,
            senderName: 'peer',
            isMe: false,
            status: 1,
            sendAtMillis: 100,
            title: '',
            textContent: p.text,
            timelineItemKey: p.relation.rel_uid,
          })),
      } as never,
      {} as never,
      () => port,
    )
    return {
      owner,
      store,
      post,
      commands,
      get closeCalls() { return closeCalls },
      setBusy: (value: boolean) => { busyMode = value },
      deferNextSession: () => {
        sessionGate = Promise.withResolvers<void>()
        return sessionGate
      },
    }
  }

  // 1. Seed 3 conversations with unsynced native messages & wechat_import.
  const host1 = makeHost('healthy')
  let retiredCursor = ''
  try {
    host1.post
      .mockResolvedValueOnce(response('normal-wechat', {
        chat_session_uid: 'chat-normal',
        timeline_items: [
          {
            event_id: 'ev-normal-msg',
            kind: 'message',
            source: 'messages',
            occurred_at: 100,
            order_tie: '0001',
            content_status: 'available',
            payload: { relation: { rel_uid: 'rel-n1', record_uid: 'rec-n1', record_owner_user_id: 7, seq: 1 }, text: 'normal-unsynced-native' },
          },
          { event_id: 'ev-normal-wx', kind: 'wechat_import', source: 'wechat_import', occurred_at: 110, order_tie: '0002', content_status: 'available', payload: { text_content: 'normal-wechat' } },
        ],
        sources: CHAT_TIMELINE_SOURCES.map(src => ({ source: src, status: 'ready', item_count: src === 'messages' || src === 'wechat_import' ? 1 : 0 })),
        newer_cursor: 'cur-normal',
        window_token: 'win-normal',
      }))
      .mockResolvedValueOnce(response('revoked-init', { chat_session_uid: 'chat-revoked', newer_cursor: 'cur-revoked', window_token: 'win-revoked' }))
      .mockResolvedValueOnce(response('retired-init', { chat_session_uid: 'chat-retired', newer_cursor: 'cur-retired', window_token: 'win-retired' }))
    await host1.owner.read('ref-normal')
    await host1.owner.read('ref-revoked')
    retiredCursor = (await host1.owner.read('ref-retired')).unified!.newerCursor!

    // 2. Start ref-revoked's remote read BEFORE lockHolder grabs BEGIN IMMEDIATE so reserve() succeeds
    // with its original SQLite ticket T_revoked; then hold an actual external SQLite BEGIN IMMEDIATE
    // write lock AND make the worker throw SQLITE_BUSY on mutations.
    const revokedUpstream = Promise.withResolvers<ReturnType<typeof response>>()
    host1.post.mockImplementationOnce(() => revokedUpstream.promise)
    const revokedRead = host1.owner.read('ref-revoked').then(() => undefined, error => error)
    await vi.waitFor(() => expect(host1.post).toHaveBeenCalledTimes(4))

    const lockHolder = new DatabaseSync(join(timelineDir, 'chat-timeline-v2.sqlite3'))
    lockHolder.exec('BEGIN IMMEDIATE')
    try {
      host1.setBusy(true)
      host1.post.mockRejectedValueOnce(new ArkmeUpstreamResponseError('arkme-code-2002', 'window invalid', false, 400, { reason: 'chat_timeline_window_invalid' }))
      await expect(host1.owner.read('ref-retired', { mode: 'newer', cursor: retiredCursor })).rejects.toMatchObject({ code: 'chat-timeline-window-invalid' })

      const deferredSession = host1.deferNextSession()
      revokedUpstream.reject(new ArkmePluginError('arkme-code-1004', '会话已失权', false, 403))
      await vi.waitFor(() => expect(host1.owner['inFlightMutations'].size).toBe(1))

      // dispose() MUST NOT open a synchronous main-thread SQLite connection (which would stall 1000ms on lockHolder's BEGIN IMMEDIATE)!
      const startedAt = Date.now()
      host1.owner.dispose()
      const elapsedMs = Date.now() - startedAt
      expect(elapsedMs).toBeLessThan(250)
      await host1.owner.whenDisposed()
      expect(host1.closeCalls).toBe(1)
      deferredSession.resolve()
      expect(await revokedRead).toMatchObject({ code: 'arkme-code-1004' })
    } finally {
      lockHolder.exec('ROLLBACK')
      lockHolder.close()
    }
  } finally {
    host1.owner.dispose()
    await host1.owner.whenDisposed()
    host1.store.close()
  }

  // Pending mutations file MUST survive SQLITE_BUSY failure during dispose.
  expect(readdirSync(directory).some(name => /^timeline-pending-mutations\.[a-f0-9]+\.json$/.test(name))).toBe(true)

  // 3. Restart offline (Host 2 with healthy single worker): replays ONLY chat-retired & chat-revoked BEFORE opening offline reads!
  const host2 = makeHost('healthy')
  try {
    await expect(host2.owner.read('ref-revoked', { cacheOnly: true })).rejects.toMatchObject({ code: 'chat-timeline-cache-miss' })
    await expect(host2.owner.read('ref-retired', { cacheOnly: true })).rejects.toMatchObject({ code: 'chat-timeline-cache-miss' })
    expect(await host2.owner.restrictedSources(1, ['key-chat-revoked', 'key-chat-normal'])).toEqual(['key-chat-revoked'])
    expect(host2.store.read(scopeRevoked, '', undefined, true)).toBeUndefined()
    expect(host2.store.read(scopeRetired, '', undefined, true)).toBeUndefined()

    // Unrelated chat-normal MUST remain readable offline (including unsynced native message + wechat_import) with ZERO retire-all-windows!
    const preservedNormal = await host2.owner.read('ref-normal', { cacheOnly: true })
    expect(host2.commands).not.toContain('retire-all-windows')
    expect(preservedNormal.items.map(i => i.textContent)).toEqual(['normal-unsynced-native'])
    expect(preservedNormal.unified?.events.some(e => e.source === 'wechat_import')).toBe(true)
    expect(host2.store.read(scopeNormal, '', undefined, true)).toBeDefined()
    expect(readdirSync(directory).some(name => /^timeline-pending-mutations\.[a-f0-9]+\.json$/.test(name))).toBe(false)
  } finally {
    host2.owner.dispose()
    await host2.owner.whenDisposed()
    host2.store.close()
  }
})

it('preserves the original SQLite ticket across dispose and restart so an older in-flight 1004/2001 never overwrites a newer account-sync grant (R9-002)', async () => {
  const runCase = async (options: { workerRejectsOnDispose: boolean; deferReserve: boolean; code: 'arkme-code-1004' | 'arkme-code-2001' }) => {
    const directory = mkdtempSync(join(tmpdir(), 'arkme timeline r9-002 ticket '))
    const timelineDir = join(directory, 'timeline')
    cleanup.push(() => rmSync(directory, { recursive: true, force: true }))

    const makeHost = (rejectOnDispose: boolean) => {
      let rejectMutations = rejectOnDispose
      let sessionGate: ReturnType<typeof Promise.withResolvers<void>> | undefined
      let reserveGate: ReturnType<typeof Promise.withResolvers<void>> | undefined
      const store = new UnifiedTimelineCache(timelineDir)
      const post = vi.fn(async () => response('confirmed-window'))
      const commands: TimelineCacheCommand[] = []
      const execute = async <T>(command: TimelineCacheCommand): Promise<T> => {
        commands.push(command)
        if (command.kind === 'reserve' && reserveGate) {
          const gate = reserveGate
          reserveGate = undefined
          await gate.promise
        }
        if (rejectMutations && (command.kind === 'deny-scope' || command.kind === 'revalidate-access')) {
          throw new Error('worker unavailable during dispose')
        }
        let result: unknown
        switch (command.kind) {
          case 'sync': result = store.sync(command.command); break
          case 'reserve': result = store.reserve(); break
          case 'invalidate-all': store.invalidateAll(); break
          case 'retire-all-windows': store.retireAllWindows(); break
          case 'deny-scope': result = store.denyScope(command.scope, command.ticket, command.identity); break
          case 'revalidate-access': store.requireAccessRevalidation(command.scope); break
          case 'retire-windows': store.retireWindows(command.scope, command.ticket, command.generation); break
          case 'confirm-access': result = store.confirmAccess(command.scope, command.ticket); break
          case 'read': result = store.read(command.scope, command.request, command.anchorId, command.latest); break
          case 'write': {
            const access = { restored: false }
            const accepted = store.write(command.scope, command.request, command.page, command.options, access)
            const page = accepted && command.readBack ? store.read(command.scope, command.request) : undefined
            result = access.restored && command.readBack ? { restoredAccess: true, page } : accepted && command.readBack ? page : accepted
            break
          }
          case 'invalidate': store.invalidate(command.scope, command.timelineItemKey, command.terminal, command.refreshOnly); break
          case 'invalidate-source': store.invalidateSource(command.sourceKey, command.timelineItemKey, command.terminal, command.refreshOnly); break
        }
        return result as T
      }
      const port: TimelineCachePort = {
        isClosed: false,
        call: execute,
        flushOnClose: execute,
        close() {},
      }
      const owner = new UnifiedChatTimelineService(
        {
          config: { environment: 'test', fileStateDirectory: directory },
          stateStore: { uniqueCode: async () => 'secret' },
          requireSession: async () => {
            if (sessionGate) {
              const gate = sessionGate
              sessionGate = undefined
              await gate.promise
            }
            return { userId: 1, refreshToken: 'tok-1' }
          },
          authenticatedChatPost: post,
        } as never,
        {
          openSourceRef: async () => ({ kind: 'private_chat', ownerRef: 'chat' }),
          sourceItem: async () => ({ sourceRef: 'ref', sourceKey: 'source-key', kind: 'private_chat' }),
          chatTimelineItemKey: async (_user: number, _chat: string, relation: string) => relation,
        } as never,
        { projectChatTimelineItems: async () => [] } as never,
        {} as never,
        () => port,
      )
      return {
        owner,
        store,
        post,
        commands,
        setRejectMutations: (value: boolean) => { rejectMutations = value },
        deferNextSession: () => {
          sessionGate = Promise.withResolvers<void>()
          return sessionGate
        },
        deferNextReserve: () => {
          reserveGate = Promise.withResolvers<void>()
          return reserveGate
        },
      }
    }

    const host1 = makeHost(false)
    try {
      // Seed an initial committed window first.
      await host1.owner.read('ref')

      // Start an older read whose upstream request will later return 1004/2001.
      const pendingReserve = options.deferReserve ? host1.deferNextReserve() : undefined
      const olderUpstream = Promise.withResolvers<ReturnType<typeof response>>()
      host1.post.mockImplementationOnce(() => olderUpstream.promise)
      const olderRead = host1.owner.read('ref', { limit: 1 }).then(() => undefined, error => error)
      await vi.waitFor(() => expect(host1.post).toHaveBeenCalledTimes(2))

      // If reserve was deferred, release it right BEFORE account-sync commits the newer grant so
      // ticket ordering is strictly T_old < T_new when reserve returns, OR keep it unresolved across dispose when workerRejectsOnDispose!
      if (!options.deferReserve) {
        // Reserve has already resolved to T_old < T_new; now commit newer account-sync grant!
        await commitPinnedMessages(host1.owner, 2)
      } else if (!options.workerRejectsOnDispose) {
        // Defer reserve across post rejection and dispose(); account-sync commits a newer grant first using store directly after reserving T_old!
        // First reserve T_old when gate releases AFTER dispose() starts waiting on ticketPromise.
        await commitPinnedMessages(host1.owner, 2)
      } else {
        await commitPinnedMessages(host1.owner, 2)
      }

      // Now older upstream returns 1004/2001 and pauses in requireSession().
      const deferredSession = host1.deferNextSession()
      if (options.workerRejectsOnDispose) host1.setRejectMutations(true)
      olderUpstream.reject(new ArkmePluginError(options.code, 'older denial', false, options.code === 'arkme-code-2001' ? 404 : 403))
      await vi.waitFor(() => expect(host1.owner['inFlightMutations'].size).toBe(1))

      // dispose() runs while older 1004/2001 is still awaiting requireSession() (and optionally reserve!).
      host1.owner.dispose()
      if (pendingReserve && !options.workerRejectsOnDispose) {
        // Even if reserve stayed unresolved at dispose(), it MUST NOT degrade to ticketless deny-scope!
        // Here release pendingReserve only AFTER dispose() kicked off drainOnDispose.
        pendingReserve.resolve()
      }
      await host1.owner.whenDisposed()
      deferredSession.resolve()
      pendingReserve?.resolve()
      expect(await olderRead).toMatchObject({ code: options.code })
    } finally {
      host1.owner.dispose()
      await host1.owner.whenDisposed()
      host1.store.close()
    }

    // Restart Host 2 and verify SQLite state!
    const host2 = makeHost(false)
    try {
      // NEVER marked restricted when a newer grant exists!
      expect(await host2.owner.restrictedSources(1, ['source-key'])).toEqual([])
      if (!options.deferReserve) {
        // Original ticket T_old < T_new was carried across dispose/restart -> SQLite rejected stale denial
        // and BOTH the confirmed window AND synced native bodies stay immediately readable offline!
        const offline = await host2.owner.read('ref', { cacheOnly: true })
        expect(offline.items).toHaveLength(2)
        expect(host2.commands.filter(c => c.kind === 'deny-scope').every(c => c.kind === 'deny-scope' && typeof c.ticket === 'number')).toBe(true)
      } else if (options.workerRejectsOnDispose) {
        // Reserve never resolved before crash/dispose -> persisted non-destructive `revalidate-access`
        // (NEVER ticketless deny-scope): offline read is safely fenced until online confirmation,
        // while newer grant / restrictedSources remain untouched and online read immediately restores offline access!
        expect(host2.commands.some(c => c.kind === 'deny-scope')).toBe(false)
        expect(host2.commands.some(c => c.kind === 'revalidate-access')).toBe(true)
        await expect(host2.owner.read('ref', { cacheOnly: true })).rejects.toMatchObject({ code: 'chat-timeline-cache-miss' })
        host2.post.mockResolvedValueOnce(response('reconfirmed-online'))
        await host2.owner.read('ref')
        const restored = await host2.owner.read('ref', { cacheOnly: true })
        expect(restored.items).toHaveLength(2)
      }
    } finally {
      host2.owner.dispose()
      await host2.owner.whenDisposed()
      host2.store.close()
    }
  }

  // Case 1: Resolved ticket + healthy worker drain on dispose (1004)
  await runCase({ workerRejectsOnDispose: false, deferReserve: false, code: 'arkme-code-1004' })
  // Case 2: Resolved ticket + worker unavailable on dispose -> restart replay carries exact original ticket (2001)
  await runCase({ workerRejectsOnDispose: true, deferReserve: false, code: 'arkme-code-2001' })
  // Case 3: Unresolved reserve + worker unavailable on dispose -> non-destructive revalidate-access, never ticketless deny-scope
  await runCase({ workerRejectsOnDispose: true, deferReserve: true, code: 'arkme-code-1004' })
})

it('degrades online 1004/2001 to non-destructive revalidate-access when reserve fails so a newer account-sync grant is never overwritten (R10-001)', async () => {
  let rejectReserve = false
  const delivered: TimelineCacheCommand[] = []
  const { owner, post } = setup(false, false, port => ({
    isClosed: false,
    close() { port.close() },
    async call<T>(command: TimelineCacheCommand): Promise<T> {
      if (rejectReserve && command.kind === 'reserve') throw new Error('worker foreground queue full')
      delivered.push(command)
      return await port.call<T>(command)
    },
  }))
  const access = vi.fn()
  owner.onTimelineAccess = access

  // 1. Worker foreground queue rejects reserve() when the older read starts -> ticket resolves to undefined.
  rejectReserve = true
  const olderUpstream = Promise.withResolvers<ReturnType<typeof response>>()
  post.mockImplementationOnce(() => olderUpstream.promise)
  const olderRead = owner.read('ref').then(() => undefined, error => error)
  await vi.waitFor(() => expect(post).toHaveBeenCalledTimes(1))

  // 2. Worker queue clears and account-sync commits a newer accessible grant with synced native bodies!
  rejectReserve = false
  await commitPinnedMessages(owner, 2)

  // 3. Older read now finishes online with 1004 (no SQLite ticket!) -> MUST emit revalidate-access, NEVER ticketless deny-scope!
  delivered.length = 0
  olderUpstream.reject(new ArkmePluginError('arkme-code-1004', 'older denial without ticket', false, 403))
  expect(await olderRead).toMatchObject({ code: 'arkme-code-1004' })

  expect(delivered.some(cmd => cmd.kind === 'deny-scope')).toBe(false)
  expect(delivered.some(cmd => cmd.kind === 'revalidate-access')).toBe(true)
  expect(access.mock.calls.filter(([, , verdict]) => verdict === 'restricted')).toHaveLength(0)
  expect(await owner.restrictedSources(1, ['source-key'])).toEqual([])
  // Offline reads remain safely fenced until online confirmation, then restore full synced messages immediately!
  await expect(owner.read('ref', { cacheOnly: true })).rejects.toMatchObject({ code: 'chat-timeline-cache-miss' })
  post.mockResolvedValueOnce(response('reconfirmed-after-r10-001'))
  await owner.read('ref')
  const restored = await owner.read('ref', { cacheOnly: true })
  expect(restored.items).toHaveLength(2)
})

it('does not let an older ticketed deny-scope overwrite a newer ticketless revalidate-access in pendingInvalidations', async () => {
  let rejectReserve = false
  let pauseDrain = false
  let drainGate: ReturnType<typeof Promise.withResolvers<void>> | undefined
  const delivered: TimelineCacheCommand[] = []
  const { owner, post } = setup(false, false, port => ({
    isClosed: false,
    close() { port.close() },
    async call<T>(command: TimelineCacheCommand): Promise<T> {
      if (rejectReserve && command.kind === 'reserve') throw new Error('worker foreground queue full')
      if (pauseDrain && (command.kind === 'revalidate-access' || command.kind === 'deny-scope')) {
        drainGate ??= Promise.withResolvers<void>()
        await drainGate.promise
      }
      delivered.push(command)
      return await port.call<T>(command)
    },
  }))

  // 1. Start an older read that gets a valid SQLite ticket T_old.
  const olderUpstream = Promise.withResolvers<ReturnType<typeof response>>()
  post.mockImplementationOnce(() => olderUpstream.promise)
  const olderRead = owner.read('ref', { limit: 1 }).then(() => undefined, error => error)
  await vi.waitFor(() => expect(post).toHaveBeenCalledTimes(1))

  // 2. Account sync commits a newer accessible grant T_new > T_old with synced native bodies.
  await commitPinnedMessages(owner, 2)

  // 3. Start a NEWER read while worker reserve fails (ticket === undefined).
  rejectReserve = true
  const newerUpstream = Promise.withResolvers<ReturnType<typeof response>>()
  post.mockImplementationOnce(() => newerUpstream.promise)
  const newerRead = owner.read('ref', { limit: 2 }).then(() => undefined, error => error)
  await vi.waitFor(() => expect(post).toHaveBeenCalledTimes(2))
  rejectReserve = false

  // 4. Pause drain so both 1004 results enqueue into pendingInvalidations before worker runs them:
  //    newer (ticketless -> revalidate-access) first, then older (T_old -> deny-scope) second!
  pauseDrain = true
  delivered.length = 0
  newerUpstream.reject(new ArkmePluginError('arkme-code-1004', 'newer real denial', false, 403))
  await vi.waitFor(() => expect(owner['pendingInvalidations'].size).toBe(1))
  olderUpstream.reject(new ArkmePluginError('arkme-code-1004', 'older stale denial', false, 403))
  await vi.waitFor(() => expect(owner['pendingInvalidations'].size).toBe(2))

  pauseDrain = false
  drainGate?.resolve()
  expect(await newerRead).toMatchObject({ code: 'arkme-code-1004' })
  expect(await olderRead).toMatchObject({ code: 'arkme-code-1004' })

  // Even though older deny-scope(T_old) is rejected by hasNewerGrant, newer revalidate-access MUST survive and fence offline reads!
  expect(delivered.some(cmd => cmd.kind === 'revalidate-access')).toBe(true)
  await expect(owner.read('ref', { cacheOnly: true })).rejects.toMatchObject({ code: 'chat-timeline-cache-miss' })
})

it('preserves unconfirmed inFlight revocations when a late post-dispose mutation arrives and falls back to timeline dir when parent dir is read-only', async () => {
  const rootDir = mkdtempSync(join(tmpdir(), 'arkme late dispose fallback '))
  cleanup.push(() => {
    try { chmodSync(rootDir, 0o700) } catch { /* ignore */ }
    rmSync(rootDir, { recursive: true, force: true })
  })
  const dbDir = join(rootDir, 'timeline')
  const makeHost = (rejectDisposeDrain: boolean) => {
    const store = new UnifiedTimelineCache(dbDir)
    let sessionGate: ReturnType<typeof Promise.withResolvers<void>> | undefined
    let flushGate: ReturnType<typeof Promise.withResolvers<void>> | undefined
    const post = vi.fn(async (_route?: string, body?: { chat_session_uid?: string }) => response('seeded', { chat_session_uid: body?.chat_session_uid ?? 'chat' }))
    const dispatch = (command: TimelineCacheCommand): unknown => {
      switch (command.kind) {
        case 'reserve': return store.reserve()
        case 'read': return store.read(command.scope, command.request, command.anchorId, command.latest)
        case 'write': {
          const access = { restored: false }
          const accepted = store.write(command.scope, command.request, command.page, command.options, access)
          const page = accepted && command.readBack ? store.read(command.scope, command.request) : undefined
          return access.restored && command.readBack ? { restoredAccess: true, page } : accepted && command.readBack ? page : accepted
        }
        case 'confirm-access': return store.confirmAccess(command.scope, command.ticket)
        case 'deny-scope': return store.denyScope(command.scope, command.ticket, command.identity)
        case 'revalidate-access': return store.requireAccessRevalidation(command.scope)
        case 'retire-windows': return store.retireWindows(command.scope, command.ticket, command.generation)
        case 'retire-all-windows': return store.retireAllWindows()
        case 'invalidate-all': return store.invalidateAll()
        case 'invalidate': return store.invalidate(command.scope, command.timelineItemKey, command.terminal, command.refreshOnly)
        case 'invalidate-source': return store.invalidateSource(command.sourceKey, command.timelineItemKey, command.terminal, command.refreshOnly)
        case 'sync': return store.sync(command.command)
      }
    }
    const port: TimelineCachePort = {
      isClosed: false,
      close() { this.isClosed = true },
      async call<T>(command: TimelineCacheCommand): Promise<T> {
        return dispatch(command) as T
      },
      async flushOnClose<T>(command: TimelineCacheCommand): Promise<T> {
        if (flushGate) await flushGate.promise
        if (rejectDisposeDrain) throw new Error('SQLITE_BUSY during dispose')
        return dispatch(command) as T
      },
    }
    const owner = new UnifiedChatTimelineService(
      {
        config: { environment: 'test', requestTimeoutMs: 5000, fileStateDirectory: rootDir },
        stateStore: { uniqueCode: async () => 'secret' },
        requireSession: async () => {
          if (sessionGate) {
            const gate = sessionGate
            sessionGate = undefined
            await gate.promise
          }
          return { userId: 1, refreshToken: 'rt' }
        },
        authenticatedChatPost: post,
      } as never,
      {
        openSourceRef: async (ref: string) => ({ kind: 'private_chat', ownerRef: ref }),
        sourceItem: async (src: { ownerRef: string }) => ({ sourceRef: src.ownerRef, sourceKey: `key:${src.ownerRef}`, kind: 'private_chat' }),
        chatTimelineItemKey: async (_user: number, _chat: string, relation: string) => relation,
      } as never,
      { projectChatTimelineItems: async () => [] } as never,
      {} as never,
      () => port,
    )
    return {
      owner,
      store,
      post,
      deferNextSession: () => { sessionGate = Promise.withResolvers<void>(); return sessionGate },
      deferFlushOnClose: () => { flushGate = Promise.withResolvers<void>(); return flushGate },
    }
  }

  const host1 = makeHost(true)
  try {
    // 1. Seed two separate conversations into SQLite.
    await host1.owner.read('chat-a')
    await host1.owner.read('chat-b')

    // 2. Start read A (will enter inFlightMutations with 1004 before dispose) and read B (will finish with 1004 AFTER dispose!).
    const upstreamA = Promise.withResolvers<ReturnType<typeof response>>()
    const upstreamB = Promise.withResolvers<ReturnType<typeof response>>()
    host1.post.mockImplementationOnce(() => upstreamA.promise)
    host1.post.mockImplementationOnce(() => upstreamB.promise)
    const readA = host1.owner.read('chat-a', { limit: 1 }).then(() => undefined, error => error)
    const readB = host1.owner.read('chat-b', { limit: 1 }).then(() => undefined, error => error)
    await vi.waitFor(() => expect(host1.post).toHaveBeenCalledTimes(4))

    const sessionGate = host1.deferNextSession()
    upstreamA.reject(new ArkmePluginError('arkme-code-1004', 'revoked A', false, 403))
    await vi.waitFor(() => expect(host1.owner['inFlightMutations'].size).toBe(1))

    // 3. Make parent fileStateDirectory read-only (0o500) while dbDir remains writable (0o700), then dispose!
    const flushGate = host1.deferFlushOnClose()
    chmodSync(rootDir, 0o500)
    host1.owner.dispose()

    // 4. While drainOnDispose is still awaiting flushOnClose for chat-a, chat-b fails late with 1004!
    upstreamB.reject(new ArkmePluginError('arkme-code-1004', 'late revoked B', false, 403))
    await vi.waitFor(() => expect(host1.owner['pendingInvalidations'].size).toBeGreaterThanOrEqual(1))

    // 5. Release flushGate -> Worker fails with SQLITE_BUSY -> BOTH chat-a AND chat-b must survive in the fallback pending file in dbDir!
    flushGate.resolve()
    await host1.owner.whenDisposed()
    sessionGate.resolve()
    expect(await readA).toMatchObject({ code: 'arkme-code-1004' })
    expect(await readB).toMatchObject({ code: 'arkme-code-1004' })
    expect(readdirSync(dbDir).some(name => /^timeline-pending-mutations\..+\.json$/.test(name))).toBe(true)
  } finally {
    chmodSync(rootDir, 0o700)
    host1.owner.dispose()
    await host1.owner.whenDisposed()
    host1.store.close()
  }

  // 6. Restart Host 2 and verify BOTH chat-a (inFlight) AND chat-b (late post-dispose) stay revoked offline!
  const host2 = makeHost(false)
  try {
    await expect(host2.owner.read('chat-a', { cacheOnly: true })).rejects.toMatchObject({ code: 'chat-timeline-cache-miss' })
    await expect(host2.owner.read('chat-b', { cacheOnly: true })).rejects.toMatchObject({ code: 'chat-timeline-cache-miss' })
    expect(readdirSync(dbDir).some(name => /^timeline-pending-mutations\..+\.json$/.test(name))).toBe(false)
  } finally {
    host2.owner.dispose()
    await host2.owner.whenDisposed()
    host2.store.close()
  }
})
