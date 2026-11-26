import { describe, expect, it, vi } from 'vitest'
import { ArkmeService } from '../src/arkme-service.js'
import { ChatService } from '../src/services/chat-service.js'
import { RecordService } from '../src/services/record-service.js'
import { isDshAgentInputRawRecord } from '../src/dsh-agent-input-source.js'
import { collectArkmeConversationExportItems, arkmeConversationExportMarkdown } from '../src/client/conversation-export.js'

function raw(uid: string, at: number, extra: Record<string, unknown> = {}) {
  return { record_uid: uid, send_at: at, source_kind: 1, record_core: {
    record_uid: uid, send_at: at, text_content: uid, status: 1, template_kind: 1, owner_user_id: 42,
  }, ...extra }
}

function fixture(topicKindHint?: number) {
  const runtime = { config: { maxTextLength: 20_000 }, stateStore: { uniqueCode: async () => 'test-key' },
    requireSession: async () => ({ userId: 42 }), authenticatedPost: vi.fn() }
  const source = {
    openSourceRef: async (kind: string) => ({ kind, userId: 42, ownerRef: 'personal' }),
    sourceItem: async ({ kind }: { kind: string }) => ({ kind, sourceRef: kind, displayName: 'DSH Agent Input', activeAtMillis: 0, unreadCount: 0, ...(topicKindHint === undefined ? {} : { topicKind: topicKindHint }) }),
  }
  const media = { recordMediaUnavailable: () => false, richContentBlocks: () => [], hydrateRecordMediaPage: vi.fn(async () => ({ displayItemsByRecordUid: new Map(), unavailableRecordUids: new Set() })) }
  const record = new RecordService(runtime as never, media as never, source as never)
  const chat = new ChatService(runtime as never, source as never, {} as never, media as never, record,
    {} as never, {} as never, {} as never, {} as never, { lockedRecordUids: async () => new Set(['locked']) } as never)
  return { runtime, media, chat, source }
}

describe('personal/DSH record isolation', () => {
  it('uses provenance and system kind, never a topic title', () => {
    expect(isDshAgentInputRawRecord({ creation_source: '3' })).toBe(true)
    expect(isDshAgentInputRawRecord({ record_core: { creationSource: 3 } })).toBe(true)
    expect(isDshAgentInputRawRecord({ topic_core: { kind: 3 } })).toBe(true)
    expect(isDshAgentInputRawRecord({ topic_core: { kind: 1, title: 'DSH Agent Input' } })).toBe(false)
  })

  it('backfills filtered home pages and exports every remaining record exactly once', async () => {
    const { runtime, media, chat } = fixture()
    const rows = [raw('DSH-1', 700, { creation_source: '3' }), raw('personal-1', 600),
      raw('DSH-2', 500, { topic_core: { kind: 3 } }), raw('personal-2', 400),
      raw('locked', 300), raw('personal-3', 200), raw('personal-4', 100)]
    runtime.authenticatedPost.mockImplementation(async (path, body) => {
      expect(path).toBe('/api/v1/home/feed/query')
      const rest = rows.filter(row => !body.cursor_send_at || row.send_at < body.cursor_send_at)
      const page = rest.slice(0, body.limit)
      const last = page.at(-1)
      return { items: page, has_more: rest.length > page.length,
        ...(rest.length > page.length ? { next_cursor_send_at: last!.send_at, next_cursor_record_uid: last!.record_uid } : {}) }
    })
    const first = await chat.readSource('send_to_self', { limit: 2 })
    expect(first.items.map(item => item.itemUid)).toEqual(['personal-1', 'personal-2'])
    expect(first.nextCursor).toEqual({ sendAtMillis: 400, itemUid: 'personal-2' })
    const exported = await collectArkmeConversationExportItems(cursor => chat.readSource('send_to_self', { limit: 2, cursor }))
    expect(exported.map(item => item.itemUid)).toEqual(['personal-4', 'personal-3', 'personal-2', 'personal-1'])
    expect(media.hydrateRecordMediaPage.mock.calls.flatMap(call => (call as unknown[])[0] as object[])
      .some(item => isDshAgentInputRawRecord(item))).toBe(false)
    const markdown = arkmeConversationExportMarkdown({ source: first.source, items: exported, exportedAt: new Date(0) })
    expect(markdown).not.toContain('DSH-')
    expect(markdown).toContain('personal')
  })

  it('does not skip a visible overflow record when backfilling a page', async () => {
    const { runtime, chat } = fixture()
    runtime.authenticatedPost.mockImplementation(async (_path, body) => body.cursor_record_uid
      ? { items: [raw('personal-2', 200), raw('personal-3', 100)], has_more: false }
      : { items: [raw('dsh', 400, { creationSource: 3 }), raw('personal-1', 300)], has_more: true,
        next_cursor_send_at: 300, next_cursor_record_uid: 'personal-1' })
    const result = await chat.readSource('send_to_self', { limit: 2 })
    expect(result.items.map(item => item.itemUid)).toEqual(['personal-1', 'personal-2'])
    expect(result.hasMore).toBe(true)
    expect(result.nextCursor).toEqual({ sendAtMillis: 200, itemUid: 'personal-2' })
  })

  it.each([{}, {items:[]}, {items:[{}],has_more:false}])('rejects an incomplete home response before it can replace cached history', async envelope => {
    const { runtime, chat } = fixture()
    runtime.authenticatedPost.mockResolvedValue(envelope)
    await expect(chat.readSource('send_to_self')).rejects.toMatchObject({code:'self-feed-response-incomplete'})
  })

  it('rejects a stalled filtered cursor instead of reporting a successful partial export', async () => {
    const { runtime, chat } = fixture()
    runtime.authenticatedPost.mockResolvedValue({ items: [raw('dsh', 300, { creationSource: 3 })], has_more: true,
      next_cursor_send_at: 300, next_cursor_record_uid: 'dsh' })
    await expect(chat.readSource('send_to_self', { limit: 2 })).rejects.toMatchObject({ code: 'self-feed-cursor-invalid' })
  })

  it('backfills personal topic records with the same DSH rule', async () => {
    const { runtime, chat } = fixture()
    runtime.authenticatedPost.mockImplementation(async (path, body) => {
      if (path.endsWith('/metadata')) return { topic_core: { topic_uid: 'personal', kind: 1, privacy_state: 1, show_in_home: true } }
      return body.cursor_record_uid ? { topic_uid: 'personal', privacy_state: 1, records: [raw('personal', 200)], has_more: false }
        : { topic_uid: 'personal', privacy_state: 1, records: [raw('dsh', 300, { creationSource: 3 })], has_more: true,
          next_cursor_send_at: 300, next_cursor_record_uid: 'dsh' }
    })
    expect((await chat.readSource('topic', { limit: 1 })).items.map(item => item.itemUid)).toEqual(['personal'])
  })

  it.each([undefined, 1, 3])('reads an authorized archive using metadata, not source hint %s, while preserving pagination and privacy', async hint => {
    const { runtime, media, chat, source } = fixture(hint)
    const open = vi.spyOn(source, 'openSourceRef')
    runtime.authenticatedPost.mockImplementation(async (path, body, session) => {
      expect(session.userId).toBe(42)
      expect(body.topic_uid).toBe('personal')
      if (path.endsWith('/metadata')) return { topic_core: { topic_uid: 'personal', kind: 3, privacy_state: 1, show_in_home: false } }
      expect(path).toBe('/api/v1/topics/display/records/page')
      if (body.cursor_record_uid === 'archive-2') return { topic_uid: 'personal', privacy_state: 1,
        records: [raw('archive-3', 100, { creation_source: 3 })], has_more: false }
      return { topic_uid: 'personal', privacy_state: 1, records: [
        raw('locked', 500, { creation_source: 3 }),
        raw('private', 450, { creation_source: 3, record_core: { ...raw('private', 450).record_core, content_access_state: 2 } }),
        raw('archive-1', 400, { creation_source: 3 }), raw('archive-2', 300, { creation_source: 3 }),
      ], has_more: true, next_cursor_send_at: 300, next_cursor_record_uid: 'archive-2' }
    })
    const first = await chat.readSource('topic', { limit: 2 })
    expect(first.source.topicKind).toBe(3)
    expect(first.items.map(item => item.itemUid)).toEqual(['archive-1', 'archive-2'])
    expect(first.hasMore).toBe(true)
    expect((await chat.readSource('topic', { limit: 2, cursor: first.nextCursor })).items.map(item => item.itemUid)).toEqual(['archive-3'])
    expect(open.mock.calls.every(call => call[1] === 42)).toBe(true)
    expect(media.hydrateRecordMediaPage.mock.calls.flatMap(call => (call as unknown[])[0] as Array<{ record_uid: string }>)
      .map(item => item.record_uid)).toEqual(['archive-1', 'archive-2', 'archive-3'])
  })

  it('does not let a stale archive hint bypass ordinary-topic provenance filtering', async () => {
    const { runtime, chat } = fixture(3)
    runtime.authenticatedPost.mockImplementation(async path => path.endsWith('/metadata')
      ? { topic_core: { topic_uid: 'personal', kind: 1, privacy_state: 1, show_in_home: true } }
      : { topic_uid: 'personal', privacy_state: 1, records: [raw('dsh', 300, { creation_source: 3 }), raw('ordinary', 200)], has_more: false })
    expect((await chat.readSource('topic')).items.map(item => item.itemUid)).toEqual(['ordinary'])
  })

  it.each(['metadata', 'page'])('denies a privacy-locked archive at the %s boundary before media hydration', async boundary => {
    const { runtime, media, chat } = fixture()
    runtime.authenticatedPost.mockImplementation(async path => path.endsWith('/metadata')
      ? { topic_core: { topic_uid: 'personal', kind: 3, privacy_state: boundary === 'metadata' ? 2 : 1, show_in_home: false } }
      : { topic_uid: 'personal', privacy_state: 2, records: [raw('hidden', 300, { creation_source: 3 })], has_more: false })
    await expect(chat.readSource('topic')).rejects.toMatchObject({ code: 'topic-privacy-locked' })
    expect(media.hydrateRecordMediaPage).not.toHaveBeenCalled()
    expect(runtime.authenticatedPost).toHaveBeenCalledTimes(boundary === 'metadata' ? 1 : 2)
  })

})


it('serves the self outbox without a confirmed feed cache and rejects an account switch', async () => {
  const source = { kind: 'send_to_self', sourceRef: 'self' }
  const requireSession = vi.fn().mockResolvedValue({ userId: 42, refreshToken: 'current' })
  const listPending = vi.fn().mockResolvedValue([{ recordUid: 'pending', textContent: 'local only', sendAtMillis: 12 }])
  const remote = vi.fn()
  const service = Object.assign(Object.create(ArkmeService.prototype), {
    runtime: { requireSession, stateStore: { listPending } },
    source: { openSourceRef: async () => source, sourceItem: async () => source },
    record: { recordTimelineItem: ({ recordUid }: { recordUid: string }) => ({ itemUid: recordUid }) },
    chat: { readSource: remote },
  }) as ArkmeService
  const options = { desktopLocal: true, cursor: { unified: { mode: 'initial', cacheOnly: true } } } as const
  await expect(service.readSource('self', options)).resolves.toMatchObject({
    items: [{ itemUid: 'pending', localState: 'pending', awaitingTimelineProjection: true }], hasMore: false,
  })
  requireSession.mockResolvedValueOnce({ userId: 42, refreshToken: 'current' })
    .mockResolvedValueOnce({ userId: 43, refreshToken: 'new' })
  await expect(service.readSource('self', options)).rejects.toMatchObject({ code: 'read-account-changed' })
  expect(listPending.mock.calls).toEqual([[42, { limit: 41, before: undefined }], [42, { limit: 41, before: undefined }]])
  expect(remote).not.toHaveBeenCalled()
})
