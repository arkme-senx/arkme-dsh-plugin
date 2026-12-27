import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { pathToFileURL } from 'node:url'
import { DatabaseSync } from 'node:sqlite'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { TIMELINE_CACHE_FILE, UnifiedTimelineCache } from '../src/unified-timeline-cache.js'
import { TimelineCacheWorker, type TimelineCacheCommand, type TimelineCachePort } from '../src/timeline-cache-port.js'
import { UnifiedChatTimelineService } from '../src/services/unified-chat-timeline-service.js'
import { ChatService } from '../src/services/chat-service.js'
import { ArkmeService } from '../src/arkme-service.js'
import { dispatchArkmeHostOperation } from '../src/host-api.js'
import { CHAT_TIMELINE_SOURCES } from '../src/unified-chat-timeline.js'
import type { ArkmeTimelinePage } from '../src/types.js'

const directories: string[] = []
const cleanup: Array<() => void> = []

afterEach(() => {
  for (const fn of cleanup.splice(0)) fn()
  for (const dir of directories.splice(0)) rmSync(dir, { recursive: true, force: true })
})

const makePage = (text = 'body', eventId = 'event-1'): ArkmeTimelinePage => ({
  source: { sourceRef: 'opaque', sourceKey: 'private_chat:1', kind: 'private_chat', displayName: 'Peer' } as never,
  items: [],
  hasMore: false,
  unified: {
    protocolVersion: 2,
    events: [{
      eventId,
      source: 'interwoven',
      occurredAtMillis: 1000,
      orderTie: eventId,
      contentStatus: 'available',
      kind: 'notice',
      text,
    }],
    sources: CHAT_TIMELINE_SOURCES.map(source => ({ source, status: 'ready', itemCount: 0 })),
    complete: true,
    windowTokens: ['opaque'],
    olderHasMore: false,
    newerHasMore: false,
    hasMore: false,
  },
})

const makeRemoteResponse = (text = 'hello', sessionUid = 'chat-1', extraItems: Array<Record<string, unknown>> = []) => ({
  protocol_version: 4,
  chat_session_uid: sessionUid,
  timeline_items: [
    {
      event_id: 'msg-1',
      kind: 'message',
      source: 'messages',
      occurred_at: 1_700_000_001_000,
      order_tie: '000000000001',
      content_status: 'available',
      payload: {
        relation: {
          record_uid: 'msg-1',
          record_owner_user_id: 2,
          sequence: 1,
          sender_id: 2,
          sender_name: 'Alice',
          send_time: 1_700_000_001_000,
          content: text,
          text_content: text,
          status: 1,
        },
        record_uid: 'msg-1',
        sequence: 1,
        sender_id: 2,
        sender_name: 'Alice',
        send_time: 1_700_000_001_000,
        content: text,
        text_content: text,
        status: 1,
      },
    },
    ...extraItems,
  ],
  sources: CHAT_TIMELINE_SOURCES.map(source => ({ source, status: 'ready', item_count: source === 'messages' ? 1 : 0 })),
  complete: true,
  window_token: 'win-1',
  older_has_more: false,
  newer_has_more: false,
  has_more: false,
})

describe('desktop chat instant cache open — Host SQLite, Worker & Service fast paths', () => {
  it('keeps UnifiedTimelineCache.read and readLocal strictly write-free while preserving LRU eviction order on flush', () => {
    const dir = mkdtempSync(join(tmpdir(), 'arkme-readonly-read-'))
    directories.push(dir)
    const store = new UnifiedTimelineCache(dir)
    try {
      expect(store.write('s1', 'r1', makePage('one', 'e1'), { latest: true })).toBe(true)
      expect(store.write('s2', 'r2', makePage('two', 'e2'), { latest: true })).toBe(true)

      const inspector = new DatabaseSync(join(dir, TIMELINE_CACHE_FILE), { readOnly: true })
      try {
        const clockBefore = Number((inspector.prepare('SELECT ticket FROM clock WHERE id=1').get() as { ticket: number }).ticket)
        const touchedBefore = Number((inspector.prepare('SELECT touched FROM pages WHERE scope=? AND request=?').get('s1', 'r1') as { touched: number }).touched)
        const dataVersionBefore = Number((inspector.prepare('PRAGMA data_version').get() as { data_version: number }).data_version)

        // Repeated read() and readLocal() calls must perform ZERO SQLite writes.
        for (let i = 0; i < 5; i++) {
          expect(store.read('s1', '', undefined, true)?.unified?.events[0]).toMatchObject({ text: 'one' })
          expect(store.readLocal('s1', '', undefined, true).cached?.unified?.events[0]).toMatchObject({ text: 'one' })
        }

        const clockAfterReads = Number((inspector.prepare('SELECT ticket FROM clock WHERE id=1').get() as { ticket: number }).ticket)
        const touchedAfterReads = Number((inspector.prepare('SELECT touched FROM pages WHERE scope=? AND request=?').get('s1', 'r1') as { touched: number }).touched)
        const dataVersionAfterReads = Number((inspector.prepare('PRAGMA data_version').get() as { data_version: number }).data_version)

        expect(clockAfterReads).toBe(clockBefore)
        expect(touchedAfterReads).toBe(touchedBefore)
        expect(dataVersionAfterReads).toBe(dataVersionBefore)

        // The next write() flushes deferred touches first and still assigns the newly written page a strictly newer touched ticket.
        expect(store.write('s3', 'r3', makePage('three', 'e3'), { latest: true })).toBe(true)
        const t1 = Number((inspector.prepare('SELECT touched FROM pages WHERE scope=? AND request=?').get('s1', 'r1') as { touched: number }).touched)
        const t2 = Number((inspector.prepare('SELECT touched FROM pages WHERE scope=? AND request=?').get('s2', 'r2') as { touched: number }).touched)
        const t3 = Number((inspector.prepare('SELECT touched FROM pages WHERE scope=? AND request=?').get('s3', 'r3') as { touched: number }).touched)
        expect(t1).toBeGreaterThan(t2)
        expect(t3).toBeGreaterThan(t1)
      } finally {
        inspector.close()
      }
    } finally {
      store.close()
    }
  })

  it('batches refresh hints in one transaction and supports onlyIfMissing cold seeding without overwriting existing windows', () => {
    const dir = mkdtempSync(join(tmpdir(), 'arkme-batch-hints-'))
    directories.push(dir)
    const store = new UnifiedTimelineCache(dir)
    try {
      expect(store.write('s1', 'init', makePage('first', 'e1'), { latest: true })).toBe(true)
      expect(store.write('s2', 'init', makePage('second', 'e2'), { latest: true })).toBe(true)

      // onlyIfMissing must NOT overwrite an already-cached window.
      expect(store.write('s1', 'seed', makePage('partial-seed', 'e-seed'), { latest: true, onlyIfMissing: true })).toBe(false)
      expect(store.read('s1', '', undefined, true)?.unified?.events[0]).toMatchObject({ text: 'first' })

      // onlyIfMissing DOES seed a cold empty scope.
      expect(store.write('s-cold', 'seed', makePage('cold-seed', 'e-cold'), { latest: true, onlyIfMissing: true })).toBe(true)
      expect(store.read('s-cold', '', undefined, true)?.unified?.events[0]).toMatchObject({ text: 'cold-seed' })

      // batchRefreshHints marks multiple scopes stale without discarding cached content.
      store.batchRefreshHints([{ scope: 's1' }, { scope: 's2' }])
      expect(store.read('s1', '', undefined, true)?.cache?.stale).toBe(true)
      expect(store.read('s2', '', undefined, true)?.cache?.stale).toBe(true)
      expect(store.read('s1', '', undefined, true)?.unified?.events[0]).toMatchObject({ text: 'first' })
    } finally {
      store.close()
    }
  })

  it('prioritizes foreground read-local ahead of queued background sync writes, respects earlier barriers, and reserves 8/32 slots', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'arkme-worker-priority-'))
    directories.push(dir)
    const workerFile = join(dir, 'mock-worker.mjs')
    // Deterministic worker that records received command order and introduces a small delay per command so queues build up.
    writeFileSync(workerFile, `
      import { parentPort } from 'node:worker_threads'
      const order = []
      parentPort.postMessage({ ready: true })
      parentPort.on('message', ({ id, command }) => {
        const tag = command.kind === 'sync' ? 'sync:' + command.command.action : command.kind
        order.push(tag)
        if (command.kind === 'close') {
          parentPort.postMessage({ id, value: order.slice() })
          parentPort.close()
          return
        }
        setTimeout(() => {
          parentPort.postMessage({ id, value: { tag, order: order.slice() } })
        }, 15)
      })
    `)
    const worker = new TimelineCacheWorker(dir, pathToFileURL(workerFile))
    cleanup.push(() => worker.close())

    // 1. First command occupies the single worker in-flight slot; queue background sync writes + refresh-hints, then a read-local.
    const p1 = worker.call<{ tag: string; order: string[] }>({ kind: 'sync', command: { action: 'begin', account: 'test:1', conversations: [] } as never })
    const p2 = worker.call<{ tag: string; order: string[] }>({ kind: 'sync', command: { action: 'append', account: 'test:1', conversationId: 'c1', items: [] } as never })
    const p3 = worker.call<{ tag: string; order: string[] }>({ kind: 'refresh-hints', items: [{ scope: 's1' }] })
    const pRead = worker.call<{ tag: string; order: string[] }>({ kind: 'read-local', scope: 's1', request: '', latest: true })

    const [, , , readRes] = await Promise.all([p1, p2, p3, pRead])
    // read-local MUST execute right after in-flight p1, jumping ahead of queued sync:append (p2) and refresh-hints (p3)!
    expect(readRes.order).toEqual(['sync:begin', 'read-local'])

    // 2. When an earlier security barrier (deny-scope) is queued ahead of read-local, read-local MUST NOT overtake deny-scope.
    const b1 = worker.call<{ tag: string; order: string[] }>({ kind: 'sync', command: { action: 'append', account: 'test:1', conversationId: 'c1', items: [] } as never })
    const bDeny = worker.call<{ tag: string; order: string[] }>({ kind: 'deny-scope', scope: 's-denied' })
    const bRead = worker.call<{ tag: string; order: string[] }>({ kind: 'read-local', scope: 's-denied', request: '', latest: true })
    const [, , barrierReadRes] = await Promise.all([b1, bDeny, bRead])
    const denyIdx = barrierReadRes.order.lastIndexOf('deny-scope')
    const readIdx = barrierReadRes.order.lastIndexOf('read-local')
    expect(denyIdx).toBeGreaterThan(-1)
    expect(readIdx).toBeGreaterThan(denyIdx)

    // 3. Admission cap: background sync writes stop at 24 pending, leaving 8 slots available for foreground read-local.
    const bgPromises: Promise<unknown>[] = []
    for (let i = 0; i < 24; i++) {
      bgPromises.push(worker.call({ kind: 'sync', command: { action: 'append', account: 'test:1', conversationId: `c-${i}`, items: [] } as never }))
    }
    // 25th background sync write must be rejected immediately!
    await expect(worker.call({ kind: 'sync', command: { action: 'append', account: 'test:1', conversationId: 'c-overflow', items: [] } as never }))
      .rejects.toThrow('Timeline storage unavailable')
    // Meanwhile a foreground read-local is still admitted into the reserved 8 slots and jumps ahead!
    const urgentRead = await worker.call<{ tag: string; order: string[] }>({ kind: 'read-local', scope: 's-urgent', request: '', latest: true })
    expect(urgentRead.tag).toBe('read-local')
    await Promise.all(bgPromises)
  })

  it('lets cacheOnly bypass queued refresh-only hints (marking cache.stale=true) while strictly blocking on security invalidations', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'arkme-refresh-hints-bypass-'))
    directories.push(dir)
    const store = new UnifiedTimelineCache(dir)
    cleanup.push(() => store.close())

    const commands: string[] = []
    const releaseRefreshHints = Promise.withResolvers<void>()
    let holdRefreshHints = false

    const port: TimelineCachePort = {
      isClosed: false,
      supportsCombinedLocalRead: true,
      supportsBatchRefreshHints: true,
      close() {},
      async call<T>(command: TimelineCacheCommand): Promise<T> {
        commands.push(command.kind)
        if (command.kind === 'refresh-hints' && holdRefreshHints) {
          await releaseRefreshHints.promise
        }
        switch (command.kind) {
          case 'reserve': return store.reserve() as T
          case 'read': return store.read(command.scope, command.request, command.anchorId, command.latest) as T
          case 'read-local': return store.readLocal(command.scope, command.request, command.anchorId, command.latest, command.sync) as T
          case 'refresh-hints': store.batchRefreshHints(command.items); return undefined as T
          case 'write': {
            const access = { restored: false }
            const accepted = store.write(command.scope, command.request, command.page, command.options, access)
            const page = accepted && command.readBack ? store.read(command.scope, command.request) : undefined
            return (access.restored && command.readBack ? { restoredAccess: true, page } : accepted && command.readBack ? page : accepted) as T
          }
          case 'deny-scope': return store.denyScope(command.scope, command.ticket, command.identity) as T
          case 'invalidate': store.invalidate(command.scope, command.timelineItemKey, command.terminal, command.refreshOnly); return undefined as T
          case 'invalidate-source': store.invalidateSource(command.sourceKey, command.timelineItemKey, command.terminal, command.refreshOnly); return undefined as T
          case 'invalidate-all': store.invalidateAll(); return undefined as T
          case 'sync': return store.sync(command.command) as T
          default: return undefined as T
        }
      },
    }

    const post = vi.fn(async () => makeRemoteResponse('cached message', 'chat-1'))
    const service = new UnifiedChatTimelineService(
      { requireSession: async () => ({ userId: 1 }), config: { environment: 'test', fileStateDirectory: dir }, stateStore: { uniqueCode: async () => 'key' }, authenticatedChatPost: post } as never,
      { openSourceRef: async () => ({ kind: 'private_chat', ownerRef: 'chat-1', sourceKey: 'private_chat:chat-1' }), sourceItem: async () => ({ sourceRef: 'ref-1', sourceKey: 'private_chat:chat-1', kind: 'private_chat', displayName: 'Peer' }), chatTimelineItemKey: async () => 'key-1' } as never,
      { projectChatTimelineItems: async (items: Array<{ content: string; record_uid: string; sequence: number; send_time: number }>) => items.map(item => ({ itemUid: item.record_uid, timelineItemKey: 'key-1', sequence: item.sequence, senderName: 'Alice', isMe: false, sendAtMillis: item.send_time, title: '', textContent: item.content, status: 1 })) } as never,
      {} as never,
      () => port,
    )
    cleanup.push(() => service.dispose())

    // Populate SQLite cache first.
    const initial = await service.read('ref-1')
    expect(initial.cache?.persistence).toBe('committed')
    expect(initial.items[0]?.textContent).toBe('cached message')

    // Queue a burst of refreshOnly hints while holding the refresh-hints flush.
    holdRefreshHints = true
    commands.length = 0
    for (let i = 0; i < 20; i++) {
      void service.refreshHint(`private_chat:other-${i}`)
    }
    void service.refreshHint('private_chat:chat-1')

    // Foreground cacheOnly read MUST NOT block on pendingRefreshHints, uses combined read-local, and marks stale=true in memory!
    const local = await service.read('ref-1', { cacheOnly: true })
    expect(local.items[0]?.textContent).toBe('cached message')
    expect(local.cache?.stale).toBe(true)
    expect(commands).toContain('read-local')
    expect(commands).not.toContain('read')

    // Unblock refresh-hints and confirm they flushed in batched refresh-hints command(s), not 21 sequential invalidate calls.
    releaseRefreshHints.resolve()
    await new Promise(resolve => setTimeout(resolve, 20))
    expect(commands.filter(cmd => cmd === 'refresh-hints').length).toBeGreaterThanOrEqual(1)
    expect(commands.filter(cmd => cmd === 'invalidate' || cmd === 'invalidate-source')).toHaveLength(0)

    // Contrast: a security/terminal invalidation MUST still strictly block cacheOnly until drained.
    const terminalInval = service.invalidate('private_chat:chat-1', 'key-revoked', true)
    await terminalInval
    expect(commands.filter(cmd => cmd === 'invalidate' || cmd === 'invalidate-source').length).toBe(1)
  })

  it('seeds non-group_metadata messages on cold initial joinProfileTimedOut without committing generic fallback names', async () => {
    vi.useFakeTimers()
    try {
      const dir = mkdtempSync(join(tmpdir(), 'arkme-cold-join-seed-'))
      directories.push(dir)
      const store = new UnifiedTimelineCache(dir)
      cleanup.push(() => store.close())

      const port: TimelineCachePort = {
        isClosed: false,
        supportsCombinedLocalRead: true,
        supportsBatchRefreshHints: true,
        close() {},
        async call<T>(command: TimelineCacheCommand): Promise<T> {
          switch (command.kind) {
            case 'reserve': return store.reserve() as T
            case 'read-local': return store.readLocal(command.scope, command.request, command.anchorId, command.latest, command.sync) as T
            case 'write': {
            const access = { restored: false }
            const accepted = store.write(command.scope, command.request, command.page, command.options, access)
            const page = accepted && command.readBack ? store.read(command.scope, command.request) : undefined
            return (access.restored && command.readBack ? { restoredAccess: true, page } : accepted && command.readBack ? page : accepted) as T
          }
            case 'sync': return store.sync(command.command) as T
            default: return undefined as T
          }
        },
      }

      const lookup = vi.fn((_ids: number[], _session: unknown, signal?: AbortSignal) => new Promise<Map<number, { displayName: string }>>((_resolve, reject) => {
        signal?.addEventListener('abort', () => reject(signal.reason), { once: true })
      }))
      const post = vi.fn(async () => makeRemoteResponse('readable chat message', 'grp-1', [{
        event_id: 'join-7',
        kind: 'member_join',
        source: 'group_metadata',
        occurred_at: 1_700_000_002_000,
        order_tie: 'join-7',
        content_status: 'available',
        payload: { user_id: 7, extra_json: {} },
      }]))

      const chat = new ChatService(
        { requireSession: async () => ({ userId: 1 }), config: { environment: 'test' }, stateStore: { uniqueCode: async () => 'key' } } as never,
        {} as never,
        { publicProfileSummariesByUserIds: lookup, prefetchTimelineAvatars: vi.fn() } as never,
        {} as never,
      )
      vi.spyOn(chat, 'projectChatTimelineItems').mockImplementation(async (items: Array<{ record_uid?: string; sequence?: number; send_time?: number; content?: string; text_content?: string }>) => items.map(item => ({
        itemUid: item.record_uid ?? 'msg-1',
        timelineItemKey: 'key-1',
        sequence: item.sequence ?? 1,
        senderName: 'Alice',
        isMe: false,
        sendAtMillis: item.send_time ?? 1_700_000_001_000,
        title: '',
        textContent: item.content ?? item.text_content ?? '',
        status: 1,
      })))

      const service = new UnifiedChatTimelineService(
        { requireSession: async () => ({ userId: 1 }), config: { environment: 'test', fileStateDirectory: dir }, stateStore: { uniqueCode: async () => 'key' }, authenticatedChatPost: post } as never,
        { openSourceRef: async () => ({ kind: 'group_chat', ownerRef: 'grp-1', sourceKey: 'group_chat:grp-1' }), sourceItem: async () => ({ sourceRef: 'grp-ref', sourceKey: 'group_chat:grp-1', kind: 'group_chat', displayName: 'Group' }), chatTimelineItemKey: async () => 'key-1' } as never,
        chat as never,
        {} as never,
        () => port,
      )
      cleanup.push(() => service.dispose())

      const pending = service.read('grp-ref', { mode: 'initial' })
      await vi.advanceTimersByTimeAsync(450)
      const initial = await pending

      // Live response keeps deferred + memberProfilesPending contract intact.
      expect(initial.cache).toMatchObject({ persistence: 'deferred', stale: true, memberProfilesPending: true })
      expect(initial.unified?.events.some(event => event.kind === 'member-join' && event.item.invitees[0]?.displayName === '群成员')).toBe(true)

      // Subsequent cold cacheOnly read gets the real chat message immediately WITHOUT any persisted '群成员' fallback notice!
      const cached = await service.read('grp-ref', { cacheOnly: true })
      expect(cached.items).toHaveLength(1)
      expect(cached.items[0]?.textContent).toBe('readable chat message')
      expect(cached.cache?.stale).toBe(true)
      expect(cached.unified?.events.some(event => event.source === 'group_metadata')).toBe(false)
      expect(JSON.stringify(cached)).not.toContain('群成员')
    } finally {
      vi.useRealTimers()
    }
  })

  it('forwards firstPaint on source.timeline-around and defers messageSync.preferConversation until after foreground read completes', async () => {
    const signal = new AbortController().signal
    const mockHostService = { readSourceAround: vi.fn(async () => ({ items: [], hasMore: false })) }
    await dispatchArkmeHostOperation(
      mockHostService as never,
      'source.timeline-around',
      { sourceRef: 'chat-ref', itemUid: 'msg-50', sendAtMillis: 1_700_000_050_000, firstPaint: true },
      undefined, undefined, undefined, undefined, signal,
    )
    expect(mockHostService.readSourceAround).toHaveBeenCalledWith(
      'chat-ref',
      'msg-50',
      0,
      expect.objectContaining({
        firstPaint: true,
        signal,
      }),
    )

    // Verify ArkmeService.readSource waits for unifiedTimeline.read() to finish before calling messageSync.preferConversation on member chats.
    const events: string[] = []
    const readGate = Promise.withResolvers<ArkmeTimelinePage>()
    const fakeService = Object.create(ArkmeService.prototype) as Record<string, unknown>
    fakeService.runtime = { requireSession: vi.fn(async () => ({ userId: 11, refreshToken: 'rt' })) }
    fakeService.source = {
      openSourceRef: vi.fn(async () => ({ kind: 'group_chat', ownerRef: 'grp-102', groupDelegation: false })),
      sourceItem: vi.fn(async () => ({ sourceRef: 'chat-ref', kind: 'group_chat', displayName: 'Group 102' })),
    }
    fakeService.messageSync = {
      preferConversation: vi.fn(() => { events.push('preferConversation') }),
    }
    fakeService.realtime = { preferChatProjection: vi.fn() }
    fakeService.directory = { rememberTimelinePreview: vi.fn() }
    fakeService.chat = { readLocalChatReadReceiptsForTimeline: vi.fn(async () => undefined) }
    fakeService.withSelfRoleSnapshots = vi.fn(async (p: ArkmeTimelinePage) => p)
    fakeService.unifiedTimeline = {
      read: vi.fn(async () => {
        events.push('unifiedTimeline.read:start')
        const result = await readGate.promise
        events.push('unifiedTimeline.read:end')
        return result
      }),
    }

    const readPromise = (ArkmeService.prototype.readSource as (this: unknown, ref: string, opts?: Record<string, unknown>) => Promise<ArkmeTimelinePage>)
      .call(fakeService, 'chat-ref', { limit: 40, firstPaint: true })

    await vi.waitFor(() => expect(events).toEqual(['unifiedTimeline.read:start']))
    expect((fakeService.messageSync as { preferConversation: ReturnType<typeof vi.fn> }).preferConversation).not.toHaveBeenCalled()

    readGate.resolve(makePage('done'))
    await readPromise
    expect(events).toEqual(['unifiedTimeline.read:start', 'unifiedTimeline.read:end', 'preferConversation'])
  })
})
