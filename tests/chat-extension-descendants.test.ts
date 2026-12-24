import { describe, expect, it, vi } from 'vitest'
import { createHash, createHmac } from 'node:crypto'
import { readExtensionSummaryBatch } from '../src/message-extension-summary.js'
import { MessageQuoteThreadStore } from '../src/client/message-quote-threads.js'
import { orderedDetailExtensions } from '../src/client/ArkmeNoteDetails.js'
import { readDetailExtensionPages } from '../src/client/detail-extension-pages.js'
import { ChatService } from '../src/services/chat-service.js'
import { ArkmePluginError, ServiceRuntime, type ArkmeServiceConfig, type StateStore } from '../src/services/service.js'
import { SourceService } from '../src/services/source-service.js'
import { MediaService } from '../src/services/media-service.js'
import { quoteContext, quoteSourceContent } from '../src/message-quote.js'
import type { ArkmeMessageCopyLinkExtensionItem, ArkmeSourceMessageExtensionContext, ArkmeTimelineItem } from '../src/types.js'

const makeExt = (
  uid: string,
  parentUid: string,
  sendAtMillis: number,
  level = 2,
  extra: Partial<ArkmeMessageCopyLinkExtensionItem> = {},
): ArkmeMessageCopyLinkExtensionItem => ({
  recordUid: uid,
  parentRecordUid: parentUid,
  recordOwnerUserId: 10,
  title: '',
  textContent: `msg-${uid}`,
  sendAtMillis,
  templateKind: 1,
  displayKind: 0,
  level,
  mediaItems: [],
  ...extra,
})

describe('chat extension descendants (summaries, subtree/page, fallback, and logical ordering)', () => {
  const anchor = {
    version: 1 as const,
    projection: 'arkme-text-v1' as const,
    sourceDigest: 'a'.repeat(64),
    start: 0,
    end: 2,
    text: '原文',
    prefix: '',
    suffix: '',
  }
  const rootItem: ArkmeTimelineItem = {
    itemUid: 'rec-a',
    recordOwnerUserId: 8,
    sequence: 1,
    recordVersion: 1,
    messageActionRef: 'action-a',
    status: 1,
    senderName: 'A作者',
    textContent: '原文',
    title: '',
    isMe: false,
    sendAtMillis: 100,
  }

  it('parses additive descendant_count / descendant_complete and uses descendantCount for badge while isolating direct anchors', async () => {
    const wire = {
      version: 1,
      items: [{
        target_index: 0,
        accessible: true,
        complete: true,
        comment_count: 1,
        descendant_count: 3,
        descendant_complete: true,
        quote_count: 1,
        source_record_version: 1,
        anchors: [anchor],
      }],
    }
    const batch = readExtensionSummaryBatch(wire, ['action-a'])
    expect(batch[0]?.summary).toMatchObject({
      commentCount: 1,
      descendantCount: 3,
      descendantComplete: true,
      quoteCount: 1,
    })

    const store = new MessageQuoteThreadStore(true)
    await store.readSummaries('source-1', [rootItem], new AbortController().signal, async () => batch)
    // Card badge shows total visible descendants (3), while inline quote highlights stay direct-only (1 anchor).
    expect(store.thread(rootItem).count).toBe(3)
    expect(store.quotes(rootItem)).toEqual([anchor])

    // Legacy backend omitting descendant_count falls back cleanly to comment_count.
    const legacyBatch = readExtensionSummaryBatch({
      version: 1,
      items: [{
        target_index: 0,
        accessible: true,
        complete: true,
        comment_count: 2,
        quote_count: 0,
        source_record_version: 1,
        anchors: [],
      }],
    }, ['action-a'])
    expect(legacyBatch[0]?.summary.descendantCount).toBeUndefined()
    await store.readSummaries('source-1', [rootItem], new AbortController().signal, async () => legacyBatch)
    expect(store.thread(rootItem).count).toBe(2)

    // Nested quote reply attributes the real replied-to parent author instead of root author.
    const bText = 'B的消息正文'
    const quoteB = {
      version: 1 as const,
      projection: 'arkme-text-v1' as const,
      sourceDigest: createHash('sha256').update(quoteSourceContent({ title: '', textContent: bText, textFormat: 'plain' })).digest('hex'),
      start: 0,
      end: 3,
      text: 'B的消',
      ...quoteContext(bText, 0, 3),
    }
    const childC = makeExt('rec-c', 'rec-b', 300, 3, { quote: quoteB, quoteState: 'available' })
    expect(store.commentParent(rootItem, childC, 'B作者')).toMatchObject({
      itemUid: 'rec-b',
      senderName: 'B作者',
      quote: quoteB,
      quoteState: 'available',
    })
  })

  it.each([
    { comment_count: 2, descendant_count: 1, descendant_complete: true, accessible: true, complete: true },
    { comment_count: 0, descendant_count: 1, descendant_complete: false, accessible: true, complete: false },
    { comment_count: 0, descendant_count: 1, descendant_complete: false, accessible: false, complete: true },
    { comment_count: 1, descendant_count: -1, descendant_complete: true, accessible: true, complete: true },
  ])('rejects invalid descendant_count summary payload %j', row => {
    expect(() => readExtensionSummaryBatch({
      version: 1,
      items: [{ target_index: 0, quote_count: 0, source_record_version: 1, anchors: [], ...row }],
    }, ['action-a'])).toThrow('评论汇总')
  })

  it('orders multi-level branches logically (direct newest-first, descendants DFS chronological ascending) and guards against cycles', () => {
    const items = [
      makeExt('b1', 'a', 100, 2),
      makeExt('c1', 'b1', 200, 3),
      makeExt('d1', 'c1', 400, 4),
      makeExt('b2', 'a', 300, 2),
      makeExt('c2', 'b2', 500, 3),
    ]
    const ordered = orderedDetailExtensions(items, 'a')
    expect(ordered.map(entry => [entry.item.recordUid, entry.nested])).toEqual([
      ['b2', false],
      ['c2', true],
      ['b1', false],
      ['c1', true],
      ['d1', true],
    ])

    // Cycle guard: cyclic items x <-> y never loop infinitely or duplicate.
    const cyclic = [
      makeExt('x', 'y', 100, 3),
      makeExt('y', 'x', 200, 3),
    ]
    const safe = orderedDetailExtensions(cyclic, 'a')
    expect(safe.map(entry => entry.item.recordUid)).toEqual(['y', 'x'])

    // Disconnected orphan branch (p's parent is missing from loaded set, child c is newer than p):
    // parent p MUST still render before child c.
    const disconnected = [
      makeExt('p', 'missing-parent', 100, 3),
      makeExt('c', 'p', 500, 4),
    ]
    const orderedDisconnected = orderedDetailExtensions(disconnected, 'a')
    expect(orderedDisconnected.map(entry => [entry.item.recordUid, entry.nested])).toEqual([
      ['p', true],
      ['c', true],
    ])
  })

  it('falls back to complete direct commentCount when descendantComplete is false', async () => {
    const partialBatch = readExtensionSummaryBatch({
      version: 1,
      items: [{
        target_index: 0,
        accessible: true,
        complete: true,
        comment_count: 2,
        descendant_count: 5,
        descendant_complete: false,
        quote_count: 0,
        source_record_version: 1,
        anchors: [],
      }],
    }, ['action-a'])
    const store = new MessageQuoteThreadStore(true)
    await store.readSummaries('source-1', [rootItem], new AbortController().signal, async () => partialBatch)
    expect(store.thread(rootItem).count).toBe(2)
  })

  it('preserves legacy cursor tree semantics (F1), handles real ServiceRuntime code=2002 stale cursor (F2/F6), mid-pagination 404 (F5), and truncated flag (F7)', async () => {
    const session = { userId: 42, accessToken: 'tok', refreshToken: 'ref' }
    const calls: Array<{ path: string; body: Record<string, unknown> }> = []
    let scenario: 'legacy-cursor' | 'stale-2002-nonpaginated' | 'mid-404-paginated' | 'truncated' = 'legacy-cursor'
    let staleAttempt = 0
    let mid404Attempt = 0
    const runtime = new ServiceRuntime(
      { environment: 'test', chatBaseUrl: 'https://chat.example', requestTimeoutMs: 1000 } as ArkmeServiceConfig,
      { read: async () => session, write: async () => {}, delete: async () => {} },
      { uniqueCode: async () => 'r2-test-key' } as StateStore,
      (async (input, init) => {
        const path = new URL(String(input)).pathname
        const body = init?.body ? JSON.parse(String(init.body)) as Record<string, unknown> : {}
        calls.push({ path, body })
        if (scenario === 'legacy-cursor') {
          if (path !== '/api/v1/chats/extensions/tree/page') throw new Error(`legacy cursor must call /tree/page, got ${path}`)
          return new Response(JSON.stringify({
            code: 200,
            data: { chat_session_uid: 'chat-1', total: 1, has_more: false, children: [] },
          }))
        }
        if (scenario === 'stale-2002-nonpaginated') {
          staleAttempt += 1
          if (staleAttempt === 1) {
            return new Response(JSON.stringify({
              code: 200,
              data: {
                chat_session_uid: 'chat-1',
                total_visible_count: 2,
                has_more: true,
                next_after_cursor: { child_record_owner_user_id: 11, child_record_uid: 'rec-b1' },
                children: [{
                  depth: 1,
                  branch_root_record_uid: 'rec-b1',
                  edge: { parent_record_owner_user_id: 42, parent_record_uid: 'rec-a', child_record_owner_user_id: 11, child_record_uid: 'rec-b1', root_record_uid: 'rec-a', created_at: 200 },
                  item: { relation: { rel_uid: 'rel-b1', record_uid: 'rec-b1', record_owner_user_id: 11, sender_user_id: 11, seq: 2, attach_at: 200 }, record: { status: 1, payload: { record_uid: 'rec-b1', text_content: 'B1' } } },
                }],
              },
            }))
          }
          if (staleAttempt === 2) {
            // Exact real jotmo-chat DomainConflict response for ErrChatExtensionCursorStale.
            return new Response(JSON.stringify({
              code: 2002,
              message: '延展分页游标已失效',
              data: { reason: 'extension_cursor_stale' },
            }), { status: 200 })
          }
          return new Response(JSON.stringify({
            code: 200,
            data: {
              chat_session_uid: 'chat-1',
              total_visible_count: 1,
              has_more: false,
              children: [{
                depth: 1,
                branch_root_record_uid: 'rec-b2',
                edge: { parent_record_owner_user_id: 42, parent_record_uid: 'rec-a', child_record_owner_user_id: 12, child_record_uid: 'rec-b2', root_record_uid: 'rec-a', created_at: 300 },
                item: { relation: { rel_uid: 'rel-b2', record_uid: 'rec-b2', record_owner_user_id: 12, sender_user_id: 12, seq: 3, attach_at: 300 }, record: { status: 1, payload: { record_uid: 'rec-b2', text_content: 'B2' } } },
              }],
            },
          }))
        }
        if (scenario === 'mid-404-paginated') {
          mid404Attempt += 1
          if (mid404Attempt === 1) {
            return new Response(JSON.stringify({
              code: 200,
              data: {
                chat_session_uid: 'chat-1',
                total_visible_count: 2,
                has_more: true,
                next_after_cursor: { child_record_owner_user_id: 11, child_record_uid: 'rec-b1' },
                children: [],
              },
            }))
          }
          return new Response(JSON.stringify({ code: 404, message: 'not found' }), { status: 404 })
        }
        // truncated
        return new Response(JSON.stringify({
          code: 200,
          data: {
            chat_session_uid: 'chat-1',
            total_visible_count: 1,
            truncated: true,
            has_more: false,
            children: [{
              depth: 1,
              branch_root_record_uid: 'rec-b1',
              edge: { parent_record_owner_user_id: 42, parent_record_uid: 'rec-a', child_record_owner_user_id: 11, child_record_uid: 'rec-b1', root_record_uid: 'rec-a', created_at: 200 },
              item: { relation: { rel_uid: 'rel-b1', record_uid: 'rec-b1', record_owner_user_id: 11, sender_user_id: 11, seq: 2, attach_at: 200 }, record: { status: 1, payload: { record_uid: 'rec-b1', text_content: 'B1' } } },
            }],
          },
        }))
      }) as typeof fetch,
    )
    const sources = new SourceService(runtime, {} as never, {} as never)
    const media = new MediaService(runtime, {} as never, {} as never, {} as never)
    const chat = new ChatService(runtime, sources, { sealProfileImageRef: async () => '' } as never, media as never, {} as never, {} as never, { currentUserAgentSourceFallback: () => undefined } as never, { timelineAiPolish: () => undefined } as never, {} as never)
    try {
      const sourceRef = await sources.sealSourceRef(42, 'group_chat', 'chat-1', '测试群')
      const source = await sources.openSourceRef(sourceRef, 42)
      const [msgA] = await chat.projectChatTimelineItems([{
        relation: { rel_uid: 'rel-a', record_uid: 'rec-a', record_owner_user_id: 42, sender_user_id: 42, seq: 1, attach_at: 100 },
        record: { status: 1, payload: { record_uid: 'rec-a', owner_user_id: 42, version: 1, text_content: 'A' } },
      }], source, session, undefined, { basicPresentation: true })

      // F1: Legacy v1 cursor without `publicMode` continues on `/tree/page` keeping `created_at`.
      const scope = JSON.stringify([42, 'chat-1', '42', 'rec-a', 'rel-a', 1])
      const legacyEncoded = Buffer.from(JSON.stringify({
        scope,
        after: { created_at: 100, child_record_owner_user_id: 11, child_record_uid: 'rec-old' },
        publicDone: false,
        publicTotal: 1,
        privateAfter: '',
        privateVersion: '',
        privateDone: true,
        privateTotal: 0,
        privateSupported: false,
      })).toString('base64url')
      const legacySig = createHmac('sha256', 'r2-test-key').update(legacyEncoded).digest('base64url')
      const legacyCursor = `arkme-extension-page-v1.${legacyEncoded}.${legacySig}`
      await chat.sourceMessageExtensionContext(sourceRef, msgA!.messageActionRef!, { paginated: true, pageCursor: legacyCursor })
      expect(calls).toEqual([{
        path: '/api/v1/chats/extensions/tree/page',
        body: expect.objectContaining({
          after_cursor: { created_at: 100, child_record_owner_user_id: 11, child_record_uid: 'rec-old' },
        }),
      }])

      // F2 + F6: Real ServiceRuntime code=2002 data.reason=extension_cursor_stale restarts non-paginated loop bypassing cache.
      calls.length = 0
      scenario = 'stale-2002-nonpaginated'
      const recovered = await chat.sourceMessageExtensionContext(sourceRef, msgA!.messageActionRef!)
      expect(staleAttempt).toBe(3)
      expect(recovered.extensions.map(e => e.recordUid)).toEqual(['rec-b2'])

      // F5: Mid-pagination 404 maps to retryable `extension-cursor-stale` for clean page-1 renegotiation.
      calls.length = 0
      scenario = 'mid-404-paginated'
      const page1 = await chat.sourceMessageExtensionContext(sourceRef, msgA!.messageActionRef!, { paginated: true })
      await expect(chat.sourceMessageExtensionContext(sourceRef, msgA!.messageActionRef!, { paginated: true, pageCursor: page1.nextCursor! }))
        .rejects.toMatchObject({ code: 'extension-cursor-stale' })

      // F7: `truncated: true` propagates to context & mergePages.
      calls.length = 0
      scenario = 'truncated'
      const trunc = await chat.sourceMessageExtensionContext(sourceRef, msgA!.messageActionRef!)
      expect(trunc.truncated).toBe(true)
    } finally {
      runtime.dispose()
    }
  })

  it('loads multi-level subtree from /subtree/page and falls back to /tree/page on 404 preserving mode in pagination cursor', async () => {
    const session = { userId: 42, accessToken: 'tok', refreshToken: 'ref' }
    const calls: string[] = []
    let mode: 'subtree' | 'legacy-404' = 'subtree'
    let legacyPage = 0
    const runtime = new ServiceRuntime(
      { environment: 'test', chatBaseUrl: 'https://chat.example', requestTimeoutMs: 1000 } as ArkmeServiceConfig,
      { read: async () => session, write: async () => {}, delete: async () => {} },
      { uniqueCode: async () => 'subtree-test-key' } as StateStore,
      (async (input) => {
        const path = new URL(String(input)).pathname
        calls.push(path)
        if (path === '/api/v1/chats/extensions/subtree/page') {
          if (mode === 'legacy-404') {
            return new Response(JSON.stringify({ code: 404, message: 'not found' }), { status: 404 })
          }
          return new Response(JSON.stringify({
            code: 200,
            data: {
              chat_session_uid: 'chat-1',
              total_visible_count: 3,
              has_more: false,
              children: [
                {
                  depth: 1,
                  branch_root_record_uid: 'rec-b',
                  edge: { parent_record_owner_user_id: 42, parent_record_uid: 'rec-a', child_record_owner_user_id: 11, child_record_uid: 'rec-b', root_record_uid: 'rec-a', created_at: 200 },
                  item: { relation: { rel_uid: 'rel-b', record_uid: 'rec-b', record_owner_user_id: 11, sender_user_id: 11, seq: 2, attach_at: 200 }, record: { status: 1, payload: { record_uid: 'rec-b', text_content: 'B' } } },
                },
                {
                  depth: 2,
                  branch_root_record_uid: 'rec-b',
                  edge: { parent_record_owner_user_id: 11, parent_record_uid: 'rec-b', child_record_owner_user_id: 12, child_record_uid: 'rec-c', root_record_uid: 'rec-a', created_at: 300 },
                  item: { relation: { rel_uid: 'rel-c', record_uid: 'rec-c', record_owner_user_id: 12, sender_user_id: 12, seq: 3, attach_at: 300 }, record: { status: 1, payload: { record_uid: 'rec-c', text_content: 'C' } } },
                },
                {
                  depth: 3,
                  branch_root_record_uid: 'rec-b',
                  edge: { parent_record_owner_user_id: 12, parent_record_uid: 'rec-c', child_record_owner_user_id: 13, child_record_uid: 'rec-d', root_record_uid: 'rec-a', created_at: 400 },
                  item: { relation: { rel_uid: 'rel-d', record_uid: 'rec-d', record_owner_user_id: 13, sender_user_id: 13, seq: 4, attach_at: 400 }, record: { status: 1, payload: { record_uid: 'rec-d', text_content: 'D' } } },
                },
              ],
            },
          }))
        }
        if (path === '/api/v1/chats/extensions/tree/page') {
          legacyPage += 1
          return new Response(JSON.stringify({
            code: 200,
            data: {
              chat_session_uid: 'chat-1',
              total: 2,
              has_more: legacyPage === 1,
              next_after_cursor: legacyPage === 1 ? { created_at: 200, child_record_owner_user_id: 11, child_record_uid: 'rec-b' } : null,
              children: [{
                edge: { parent_record_owner_user_id: 42, parent_record_uid: 'rec-a', child_record_owner_user_id: 11, child_record_uid: `rec-legacy-${legacyPage}`, root_record_uid: 'rec-a', created_at: 200 + legacyPage },
                item: { relation: { rel_uid: `rel-l-${legacyPage}`, record_uid: `rec-legacy-${legacyPage}`, record_owner_user_id: 11, sender_user_id: 11, seq: 10 + legacyPage, attach_at: 200 + legacyPage }, record: { status: 1, payload: { record_uid: `rec-legacy-${legacyPage}`, text_content: `legacy-${legacyPage}` } } },
              }],
            },
          }))
        }
        throw new Error(`unexpected path: ${path}`)
      }) as typeof fetch,
    )
    const sources = new SourceService(runtime, {} as never, {} as never)
    const media = new MediaService(runtime, {} as never, {} as never, {} as never)
    const chat = new ChatService(runtime, sources, { sealProfileImageRef: async () => '' } as never, media as never, {} as never, {} as never, { currentUserAgentSourceFallback: () => undefined } as never, { timelineAiPolish: () => undefined } as never, {} as never)
    try {
      const sourceRef = await sources.sealSourceRef(42, 'group_chat', 'chat-1', '测试群')
      const source = await sources.openSourceRef(sourceRef, 42)
      const [msgA] = await chat.projectChatTimelineItems([{
        relation: { rel_uid: 'rel-a', record_uid: 'rec-a', record_owner_user_id: 42, sender_user_id: 42, seq: 1, attach_at: 100 },
        record: { status: 1, payload: { record_uid: 'rec-a', owner_user_id: 42, version: 1, text_content: 'A' } },
      }], source, session, undefined, { basicPresentation: true })

      // 1. Subtree mode returns B(depth 1, level 2), C(depth 2, level 3), D(depth 3, level 4) with total=3,
      // and orderedDetailExtensions renders them logically as B -> C -> D.
      const sub = await chat.sourceMessageExtensionContext(sourceRef, msgA!.messageActionRef!)
      expect(sub.extensionCount).toBe(3)
      expect(orderedDetailExtensions(sub.extensions, 'rec-a').map(({ item: e, nested }) => ({ uid: e.recordUid, parent: e.parentRecordUid, depth: e.depth, level: e.level, branch: e.branchRootRecordUid, nested }))).toEqual([
        { uid: 'rec-b', parent: 'rec-a', depth: 1, level: 2, branch: 'rec-b', nested: false },
        { uid: 'rec-c', parent: 'rec-b', depth: 2, level: 3, branch: 'rec-b', nested: true },
        { uid: 'rec-d', parent: 'rec-c', depth: 3, level: 4, branch: 'rec-b', nested: true },
      ])

      // 2. 404 fallback switches to /tree/page and stays on /tree/page for page 2 cursor!
      calls.length = 0
      mode = 'legacy-404'
      const p1 = await chat.sourceMessageExtensionContext(sourceRef, msgA!.messageActionRef!, { paginated: true })
      expect(p1.nextCursor).toBeTruthy()
      expect(calls).toEqual(['/api/v1/chats/extensions/subtree/page', '/api/v1/chats/extensions/tree/page'])
      const p2 = await chat.sourceMessageExtensionContext(sourceRef, msgA!.messageActionRef!, { paginated: true, pageCursor: p1.nextCursor! })
      expect(p2.nextCursor).toBeUndefined()
      expect(calls).toEqual(['/api/v1/chats/extensions/subtree/page', '/api/v1/chats/extensions/tree/page', '/api/v1/chats/extensions/tree/page'])
    } finally {
      runtime.dispose()
    }
  })

  it('restarts detail extension pagination once from page 1 on extension-cursor-stale', async () => {
    const pages: ArkmeSourceMessageExtensionContext[] = []
    let attempt = 0
    const loadPage = vi.fn(async (cursor?: string): Promise<ArkmeSourceMessageExtensionContext> => {
      attempt += 1
      if (attempt === 1) {
        expect(cursor).toBeUndefined()
        return { parentRecordUid: 'a', extensionCount: 2, extensions: [makeExt('b1', 'a', 100)], nextCursor: 'cur-1' }
      }
      if (attempt === 2) {
        expect(cursor).toBe('cur-1')
        throw new ArkmePluginError('extension-cursor-stale', 'stale', true, 409, { reason: 'extension_cursor_stale' })
      }
      expect(cursor).toBeUndefined()
      return { parentRecordUid: 'a', extensionCount: 1, extensions: [makeExt('b2', 'a', 200)] }
    })

    await readDetailExtensionPages({
      parentRecordUid: 'a',
      loadPage,
      onPage: ctx => pages.push(ctx),
      signal: new AbortController().signal,
    })
    expect(loadPage).toHaveBeenCalledTimes(3)
    expect(pages.at(-1)?.extensions.map(e => e.recordUid)).toEqual(['b2'])
  })
})
