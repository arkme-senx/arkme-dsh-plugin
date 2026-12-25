import { mkdtempSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { DatabaseSync } from 'node:sqlite'
import { afterEach, describe, expect, it } from 'vitest'
import { TIMELINE_CACHE_FILE, UnifiedTimelineCache } from '../src/unified-timeline-cache.js'
import { TimelineTokenCodec } from '../src/services/timeline-token.js'
import { CHAT_TIMELINE_SOURCES } from '../src/unified-chat-timeline.js'
import type { ArkmeTimelinePage } from '../src/types.js'

const directories: string[] = []
afterEach(() => { for (const path of directories.splice(0)) rmSync(path, { recursive: true, force: true }) })
const page = (text = 'body'): ArkmeTimelinePage => ({ source: { sourceRef: 'opaque', kind: 'private_chat', displayName: 'Peer' } as never, items: [], hasMore: false,
  unified: { protocolVersion: 2, events: [{ eventId: 'event', source: 'interwoven', occurredAtMillis: 10, orderTie: 'tie', contentStatus: 'available', kind: 'notice', text }],
    sources: CHAT_TIMELINE_SOURCES.map(source => ({ source, status: 'ready', itemCount: 0 })), complete: true, windowTokens: ['opaque'], olderHasMore: false, newerHasMore: false, hasMore: false } })

describe('timeline cache and tokens', () => {
  it.each(['原消息未找到', '此消息受隐私保护', '关联内容未找到', '关联内容受隐私保护', '内容已不可用', '此消息已无法查看'])(
    'hides legacy %s notices while preserving authority and recall rows across restart', text => {
      const path = mkdtempSync(join(tmpdir(), 'arkme hidden status ')); directories.push(path)
      const store = new UnifiedTimelineCache(path)
      const legacy = page(text)
      legacy.unified!.events[0]!.contentStatus = 'unavailable'
      legacy.unified!.events.push({ ...legacy.unified!.events[0]!, source: 'messages', eventId: 'recall', kind: 'notice', text: '对方撤回了一条消息' })
      store.write('scope', 'old', legacy)
      store.close()
      const restored = new UnifiedTimelineCache(path)
      try {
        const events = restored.read('scope', 'old')!.unified!.events
        expect(events).toHaveLength(2)
        expect(events[0]).toMatchObject({ contentStatus: 'unavailable', hidden: true })
        expect(events[1]).toMatchObject({ text: '对方撤回了一条消息' })
        expect(events[1]).not.toHaveProperty('hidden')
      } finally { restored.close() }
    })
  it('fences an older high-version response behind a newer canonical access restriction', () => {
    const path = mkdtempSync(join(tmpdir(), 'arkme restricted body order ')); directories.push(path)
    const store = new UnifiedTimelineCache(path)
    const message = (version: number, restricted = false): ArkmeTimelinePage => {
      const value = page()
      value.unified!.events = [{ ...value.unified!.events[0]!, source: 'messages', kind: 'message',
        contentStatus: restricted ? 'unavailable' : 'available', item: { itemUid: 'record', timelineItemKey: 'relation',
          recordVersion: version, status: restricted ? 0 : 1, textContent: restricted ? '此消息受隐私保护' : 'private body' } as never }]
      return value
    }
    try {
      store.write('scope', 'first', message(9))
      const stale = store.reserve()
      store.write('scope', 'restricted', message(0, true))
      store.write('scope', 'late', message(10), { ticket: stale })
      expect(store.read('scope', 'late')?.items[0]).toMatchObject({ status: 0, textContent: '此消息受隐私保护' })
      store.write('scope', 'fresh', message(10))
      expect(store.read('scope', 'fresh')?.items[0]).toMatchObject({ status: 1, textContent: 'private body' })
    } finally { store.close() }
  })
  it('keeps a retryable linked-content notice partial and stale without losing readable content', () => {
    const path = mkdtempSync(join(tmpdir(), 'arkme partial read state ')); directories.push(path)
    const store = new UnifiedTimelineCache(path)
    try {
      const partial = page('readable')
      partial.unified!.events.push({ eventId: 'pending', kind: 'notice', source: 'wechat_import', occurredAtMillis: 20,
        orderTie: 'pending', contentStatus: 'unavailable', text: '关联内容加载失败', retryable: true })
      store.write('scope', 'partial', partial)
      const restored = store.read('scope', 'partial')!
      expect(restored.unified?.events).toHaveLength(2)
      expect(restored.unified?.events[0]).toMatchObject({ text: 'readable' })
      expect(restored.unified?.events[1]).toMatchObject({ text: '关联内容加载失败', retryable: true })
      expect(restored.unified?.complete).toBe(false)
      expect(restored.cache?.stale).toBe(true)
    } finally { store.close() }
  })
  it.each(['message', 'notice'] as const)('revalidates legacy generic %s placeholders while retaining readable cached content', kind => {
    const path = mkdtempSync(join(tmpdir(), 'arkme legacy read state ')); directories.push(path)
    const store = new UnifiedTimelineCache(path)
    try {
      const legacy = page('readable')
      legacy.unified!.events.push({ eventId: 'legacy', source: 'messages', occurredAtMillis: 20, orderTie: 'legacy', contentStatus: 'unavailable',
        ...(kind === 'message' ? { kind, item: { itemUid: 'legacy', status: 0, textContent: '内容暂时不可用' } as never }
          : { kind, text: '内容暂时不可用' }) })
      store.write('scope', 'old', legacy, { latest: true })
      const restored = store.read('scope', 'old')!
      expect(restored.unified?.events).toHaveLength(1)
      expect(restored.unified?.events[0]).toMatchObject({ text: 'readable' })
      expect(restored.unified?.sources.find(source => source.source === 'messages')?.status).toBe('gap')
      expect(restored.unified?.complete).toBe(false)
      expect(restored.cache?.stale).toBe(true)
      store.write('empty', 'old', { ...legacy, unified: { ...legacy.unified!, events: legacy.unified!.events.slice(1) } })
      expect(store.read('empty', 'old')).toBeUndefined()
    } finally { store.close() }
  })
  it('keeps tokens confidential, stable and bound to environment/account/session/purpose', () => {
    const codec = new TimelineTokenCodec('secret', 'test/account/session')
    const token = codec.seal('upstream-private-cursor', 'older')
    expect(token).toBe(codec.seal('upstream-private-cursor', 'older'))
    expect(token).not.toContain('upstream-private-cursor')
    expect(codec.open(token, 'older')).toBe('upstream-private-cursor')
    expect(() => codec.open(token, 'newer')).toThrow()
    expect(() => new TimelineTokenCodec('secret', 'prod/account/session').open(token, 'older')).toThrow()
    expect(() => new TimelineTokenCodec('other', 'test/account/session').open(token, 'older')).toThrow()
  })
  it('restores bounded pages across restart in a path with spaces, isolated by scope', () => {
    const path = mkdtempSync(join(tmpdir(), 'arkme timeline cache ')); directories.push(path)
    let store = new UnifiedTimelineCache(path)
    store.write('test/account/chat', 'initial', page())
    expect(store.read('prod/account/chat', 'initial')).toBeUndefined()
    expect(store.read('test/other/chat', 'initial')).toBeUndefined()
    store.close(); store = new UnifiedTimelineCache(path)
    expect(store.read('test/account/chat', 'initial')).toMatchObject(page())
    store.write('test/account/chat', 'initial', page('updated'))
    expect(store.read('test/account/chat', 'initial')?.unified?.events[0]).toMatchObject({ text: 'updated' })
    store.close()
  })
  it('retires a source from every cached window and persists that retirement across restart', () => {
    const path = mkdtempSync(join(tmpdir(), 'arkme retired cache ')); directories.push(path)
    let store = new UnifiedTimelineCache(path)
    store.write('scope', 'initial', page()); store.write('scope', 'older', page())
    const next = page(); next.unified!.events = []; next.unified!.sources.find(s => s.source === 'interwoven')!.status = 'not_applicable'
    store.write('scope', 'refresh', next); store.close(); store = new UnifiedTimelineCache(path)
    for (const request of ['initial', 'older', 'refresh']) {
      expect(store.read('scope', request)?.unified?.events).toEqual([])
      expect(store.read('scope', request)?.unified?.sources.find(s => s.source === 'interwoven')?.status).toBe('not_applicable')
    }
    store.close()
  })
  it('does not lose the last committed page on capacity rejection', () => {
    const path = mkdtempSync(join(tmpdir(), 'arkme timeline cache ')); directories.push(path)
    const store = new UnifiedTimelineCache(path)
    store.write('scope', 'initial', page('good'))
    expect(() => store.write('scope', 'initial', page('x'.repeat(5 * 1024 * 1024)))).toThrow()
    expect(store.read('scope', 'initial')?.unified?.events[0]).toMatchObject({ text: 'good' })
    store.close()
  })
})

describe('canonical events and commit fences', () => {
  const setup = () => {
    const path = mkdtempSync(join(tmpdir(), 'arkme canonical timeline ')); directories.push(path)
    return { path, store: new UnifiedTimelineCache(path) }
  }
  it('hydrates every old page from the latest event without rewriting its metadata', () => {
    const { store } = setup()
    try {
      store.write('scope', 'older', page('old'))
      store.write('scope', 'newer', page('edited'))
      expect(store.read('scope', 'older')?.unified?.events[0]).toMatchObject({ text: 'edited' })
      const oldTicket = store.reserve(), newTicket = store.reserve()
      store.write('scope', 'newer', page('newest'), { ticket: newTicket })
      store.write('scope', 'late', page('stale'), { ticket: oldTicket })
      expect(store.read('scope', 'late')?.unified?.events[0]).toMatchObject({ text: 'newest' })
    } finally { store.close() }
  })
  it('never regresses body versions and keeps terminal fences across restart', () => {
    let { path, store } = setup()
    const message = (version: number, textContent: string): ArkmeTimelinePage => {
      const value = page(); value.unified!.events = [{ ...value.unified!.events[0]!, source: 'messages', kind: 'message',
        item: { itemUid: 'record', timelineItemKey: 'relation', recordVersion: version, textContent } as never }]; return value
    }
    try {
      store.write('scope', 'initial', message(3, 'new'))
      store.write('scope', 'old-response', message(2, 'old'))
      expect(store.read('scope', 'old-response')?.items[0]?.textContent).toBe('new')
      const late = store.reserve()
      store.invalidate('scope', 'relation', true)
      expect(store.write('scope', 'initial', message(4, 'late secret'), { ticket: late })).toBe(false)
      store.close(); store = new UnifiedTimelineCache(path)
      expect(store.read('scope', 'initial')?.items).toEqual([])
      expect(store.read('scope', 'initial')?.unified?.events[0]).toMatchObject({ contentStatus: 'unavailable', text: '此消息已无法查看', hidden: true })
      expect(store.read('scope', 'initial')?.cache?.stale).toBe(true)
    } finally { store.close() }
  })
  it('keeps coverage tokens window-local while hydrating shared updated bodies and gaps', () => {
    const { store } = setup()
    try {
      const original = page('old'); original.unified!.events[0]!.windowToken = 'old-token'
      original.unified!.windowTokens = ['old-token']
      store.write('scope', 'old', original)
      const updated = page('edited'); updated.unified!.events[0]!.windowToken = 'new-token'
      updated.unified!.windowTokens = ['new-token']
      store.write('scope', 'new', updated)
      expect(store.read('scope', 'old')?.unified?.events[0]).toMatchObject({ text: 'edited', windowToken: 'old-token' })
      const gap = page(); gap.unified!.events = []; gap.unified!.complete = false
      gap.unified!.sources.find(source => source.source === 'interwoven')!.status = 'gap'
      store.write('scope', 'gap', gap, { refreshTokens: ['old-token'] })
      expect(store.read('scope', 'gap')?.unified?.events[0]).toMatchObject({ text: 'edited', windowToken: 'old-token' })
    } finally { store.close() }
  })
  it('only removes absent events inside completed ready coverage and retains gap bodies durably', () => {
    let { path, store } = setup()
    try {
      const first = page('covered'); first.unified!.events[0]!.windowToken = 'old-window'
      store.write('scope', 'initial', first)
      const refresh = page(); refresh.unified!.events = []; refresh.unified!.windowTokens = ['new-window']
      refresh.unified!.sources.find(source => source.source === 'interwoven')!.status = 'gap'; refresh.unified!.complete = false
      store.write('scope', 'refresh', refresh, { refreshTokens: ['old-window'], latest: true })
      store.close(); store = new UnifiedTimelineCache(path)
      expect(store.read('scope', '', undefined, true)?.unified?.events[0]).toMatchObject({ text: 'covered' })
      refresh.unified!.sources.find(source => source.source === 'interwoven')!.status = 'ready'; refresh.unified!.complete = true
      store.write('scope', 'complete', refresh, { refreshTokens: ['old-window'] })
      expect(store.read('scope', 'initial')?.unified?.events).toEqual([])
      expect(store.read('scope', 'refresh')?.unified?.events).toEqual([])
    } finally { store.close() }
  })
  it('restores the actual anchor window, never joins unrelated pages or accounts', () => {
    const { store } = setup()
    try {
      store.write('scope', 'around', page('history'))
      const latest = page('latest'); latest.unified!.events[0]!.eventId = 'tail'
      store.write('scope', 'initial', latest, { latest: true })
      expect(store.read('scope', '', 'event')?.unified?.events).toHaveLength(1)
      expect(store.read('scope', '', 'event')?.unified?.events[0]).toMatchObject({ text: 'history' })
      expect(store.read('scope', '', undefined, true)?.unified?.events[0]).toMatchObject({ eventId: 'tail' })
      expect(store.read('other-account', '', 'event')).toBeUndefined()
    } finally { store.close() }
  })
  it('rejects a late page after a completed refresh removed its event, including after restart', () => {
    let { path, store } = setup()
    try {
      const original = page(); original.unified!.events[0]!.windowToken = 'covered'
      store.write('scope', 'initial', original)
      const late = store.reserve()
      const refreshed = page(); refreshed.unified!.events = []
      store.write('scope', 'refresh', refreshed, { refreshTokens: ['covered'] })
      store.close(); store = new UnifiedTimelineCache(path)
      expect(store.write('scope', 'late-page', original, { ticket: late })).toBe(false)
      expect(store.read('scope', 'initial')?.unified?.events).toEqual([])
      expect(store.read('scope', 'late-page')).toBeUndefined()
    } finally { store.close() }
  })

  it('v3 migration evicts legacy dynamic-profile-avatar cached pages and marks affected sync rows for clean re-projection while preserving valid snapshots', () => {
    const path = mkdtempSync(join(tmpdir(), 'arkme avatar v3 migration ')); directories.push(path)
    const store = new UnifiedTimelineCache(path)
    const staleMixedPage: ArkmeTimelinePage = {
      ...page(),
      unified: {
        ...page().unified!,
        events: [
          {
            eventId: 'msg-stale-human',
            source: 'messages',
            occurredAtMillis: 100,
            orderTie: 'rel-1',
            contentStatus: 'available',
            kind: 'message',
            item: {
              itemUid: 'rec-1',
              senderName: 'Tison',
              isMe: true,
              sendAtMillis: 100,
              title: '',
              textContent: 'old cached message',
              status: 1,
              avatarRef: 'arkme-profile-image-v1.versionless.sig',
            } as never,
          },
          {
            eventId: 'msg-bot',
            source: 'messages',
            occurredAtMillis: 101,
            orderTie: 'rel-2',
            contentStatus: 'available',
            kind: 'message',
            item: {
              itemUid: 'rec-2',
              senderName: 'Bot',
              senderKind: 'bot',
              isMe: false,
              sendAtMillis: 101,
              title: '',
              textContent: 'bot reply',
              status: 1,
              avatarRef: 'arkme-bot-image-v1.bot.sig',
            } as never,
          },
        ],
      },
    }
    const validSnapshotPage: ArkmeTimelinePage = {
      ...page(),
      unified: {
        ...page().unified!,
        events: [
          {
            eventId: 'msg-valid-snapshot',
            source: 'messages',
            occurredAtMillis: 200,
            orderTie: 'rel-3',
            contentStatus: 'available',
            kind: 'message',
            item: {
              itemUid: 'rec-3',
              senderName: 'Tison',
              isMe: true,
              sendAtMillis: 200,
              title: '',
              textContent: 'snapshot preserved',
              status: 1,
              avatarSnapshot: true,
              avatarRef: 'arkme-avatar-snapshot-v1.valid.sig',
            } as never,
          },
        ],
      },
    }
    store.write('scope-stale', 'initial', staleMixedPage)
    store.write('scope-valid', 'initial', validSnapshotPage)
    store.close()

    // Simulate a pre-v3 SQLite store (user_version=2) that also had a synced work row for msg-stale-human.
    const rawDb = new DatabaseSync(join(path, TIMELINE_CACHE_FILE))
    rawDb.exec(`
      INSERT INTO message_sync_sessions(account,uid,scope,source_key,kind,membership,position,accessible)
      VALUES ('prod:11','chat-stale','scope-stale','src-stale',1,1,'{}',1);
      INSERT INTO message_sync_work(account,uid,id,scope,event_id,item_key,revision,version,stored_revision,stored_version,state,sequence,unread,cycle,counted,done,pending,attempts,retry_at)
      VALUES ('prod:11','chat-stale','rel-1','scope-stale','msg-stale-human','key-1',1,1,1,1,'available',10,0,1,1,1,0,0,0);
      PRAGMA user_version=2;
    `)
    rawDb.close()

    const migrated = new UnifiedTimelineCache(path)
    try {
      // Stale mixed page must be fully evicted (no partial bot-only window left behind).
      expect(migrated.read('scope-stale', 'initial')).toBeUndefined()
      // Valid historical snapshot page must remain intact.
      const kept = migrated.read('scope-valid', 'initial')
      expect(kept?.unified?.events).toHaveLength(1)
      expect(kept?.unified?.events[0]).toMatchObject({ eventId: 'msg-valid-snapshot' })
    } finally {
      migrated.close()
    }

    // Verify user_version=3, message_sync_work reset to pending re-projection, and no orphan contents left.
    const verifyDb = new DatabaseSync(join(path, TIMELINE_CACHE_FILE))
    try {
      expect(Number(verifyDb.prepare('PRAGMA user_version').get()!.user_version)).toBe(4)
      const workRow = verifyDb.prepare("SELECT stored_revision, stored_version, state, pending, done FROM message_sync_work WHERE event_id='msg-stale-human'").get() as Record<string, unknown>
      expect(workRow).toEqual({ stored_revision: -1, stored_version: -1, state: 'pending', pending: 1, done: 0 })
      const staleContents = verifyDb.prepare("SELECT COUNT(*) AS n FROM contents WHERE scope='scope-stale'").get() as { n: number }
      expect(Number(staleContents.n)).toBe(0)
    } finally {
      verifyDb.close()
    }
  })
})

it('persists arrival freshness separately from revocation fences across restart', () => {
  const path = mkdtempSync(join(tmpdir(), 'arkme arrival cache ')); directories.push(path)
  let store = new UnifiedTimelineCache(path)
  store.write('scope','initial',page())
  const ticket = store.reserve()
  store.invalidate('scope',undefined,false,true)
  expect(store.write('scope','initial',page('progress'),{ticket})).toBe(true)
  store.close(); store = new UnifiedTimelineCache(path)
  expect(store.read('scope','initial')).toMatchObject({cache:{stale:true},unified:{events:[{text:'progress'}]}})
  const late = store.reserve()
  store.invalidate('scope')
  expect(store.write('scope','initial',page('revoked'),{ticket:late})).toBe(false)
  expect(store.write('scope','initial',page('current'))).toBe(true)
  expect(store.read('scope','initial')?.cache?.stale).toBe(false)
  store.close()
})

it('bounds SQLite pages including coverage indexes before continuous writes exhaust the file', () => {
  const path = mkdtempSync(join(tmpdir(), 'arkme coverage capacity ')); directories.push(path)
  let store = new UnifiedTimelineCache(path)
  const window = page()
  const token = 'coverage-'.repeat(100)
  window.unified!.windowTokens = [token]
  window.unified!.events = Array.from({ length: 400 }, (_, i) => ({
    ...window.unified!.events[0]!, eventId: `event-${i}`, windowToken: token,
  }))
  try {
    for (let i = 0; i < 180; i++) {
      window.unified!.events[0]!.eventId = `anchor-${i}`
      expect(store.write('scope', `window-${i}`, window, { latest: true })).toBe(true)
    }
    expect(store.read('scope', 'window-0')).toBeUndefined()
    expect(store.read('scope', '', 'anchor-179')?.unified?.events).toHaveLength(400)
    store.close(); store = new UnifiedTimelineCache(path)
    expect(store.read('scope', '', undefined, true)?.unified?.events[0]?.eventId).toBe('anchor-179')
    const db = new DatabaseSync(join(path, TIMELINE_CACHE_FILE), { readOnly: true })
    try {
      const pages = Number(db.prepare('PRAGMA page_count').get()!.page_count)
      const free = Number(db.prepare('PRAGMA freelist_count').get()!.freelist_count)
      const size = Number(db.prepare('PRAGMA page_size').get()!.page_size)
      expect((pages - free) * size).toBeLessThanOrEqual(96 * 1024 * 1024)
      expect(db.prepare('PRAGMA quick_check').get()!.quick_check).toBe('ok')
    } finally { db.close() }
  } finally { store.close() }
}, 30_000)

it('reclaims an existing oversized coverage cache on open and keeps its recent anchor', () => {
  const path = mkdtempSync(join(tmpdir(), 'arkme legacy capacity ')); directories.push(path)
  const window = page()
  const token = 'coverage-'.repeat(100)
  window.unified!.windowTokens = [token]
  window.unified!.events = Array.from({ length: 400 }, (_, i) => ({
    ...window.unified!.events[0]!, eventId: `event-${i}`, windowToken: token,
  }))
  const original = new UnifiedTimelineCache(path)
  original.write('scope', 'seed', window, { latest: true }); original.close()
  // Valid old-format windows: before physical accounting these repeated indexed
  // coverage tokens were invisible to the payload-byte budget.
  const db = new DatabaseSync(join(path, TIMELINE_CACHE_FILE))
  try {
    db.exec('PRAGMA max_page_count=32768; CREATE TRIGGER entry_added AFTER INSERT ON entries BEGIN UPDATE contents SET refs=refs+1 WHERE scope=NEW.scope AND event_id=NEW.event_id; END; BEGIN')
    for (let i = 0; i < 140; i++) {
      db.prepare("INSERT INTO pages SELECT scope,?,metadata,?,?,1 FROM pages WHERE request='seed'").run(`legacy-${i}`, i + 2, i + 2)
      db.prepare("INSERT INTO entries SELECT scope,?,ordinal,event_id,token FROM entries WHERE request='seed'").run(`legacy-${i}`)
    }
    db.exec('UPDATE clock SET ticket=200; COMMIT')
    expect(Number(db.prepare('PRAGMA page_count').get()!.page_count) * 4096).toBeGreaterThan(96 * 1024 * 1024)
  } finally { db.close() }
  const store = new UnifiedTimelineCache(path)
  try {
    expect(store.read('scope', 'seed')).toBeUndefined()
    expect(store.read('scope', 'legacy-139')?.unified?.events).toHaveLength(400)
    expect(store.read('scope', '', 'event-0')?.unified?.events).toHaveLength(400)
    expect(store.write('scope', 'latest', page('new arrival'), { latest: true })).toBe(true)
    expect(store.read('scope', '', undefined, true)?.unified?.events[0]).toMatchObject({ text: 'new arrival' })
  } finally { store.close() }
}, 30_000)

it('persists a whole-chat denial with only foreground windows and fences late writes across restart', () => {
  const dir = mkdtempSync(join(tmpdir(), 'arkme scope denial ')); directories.push(dir)
  let store = new UnifiedTimelineCache(dir)
  try {
    store.write('group', 'initial', page('before denial'), { latest: true })
    store.write('group', 'older', page('history'))
    store.write('other', 'initial', page('unrelated'))
    const late = store.reserve()
    store.denyScope('group')
    store.close(); store = new UnifiedTimelineCache(dir)
    expect(store.read('group', '', undefined, true)).toBeUndefined()
    expect(store.read('group', 'older')).toBeUndefined()
    expect(store.write('group', 'late', page('old grant'), { ticket: late })).toBe(false)
    expect(store.read('other', 'initial')?.unified?.events).toMatchObject([{ text: 'unrelated' }])
    expect(store.write('group', 'current', page('rejoined'), { latest: true, ticket: store.reserve() })).toBe(true)
    expect(store.read('group', '', undefined, true)?.unified?.events).toMatchObject([{ text: 'rejoined' }])
  } finally { store.close() }
})
it('keeps a cutoff for in-flight writes when compacting window-only conversation fences', () => {
  const dir = mkdtempSync(join(tmpdir(), 'arkme scope cutoff ')); directories.push(dir)
  const store = new UnifiedTimelineCache(dir)
  try {
    const old = store.reserve()
    store.denyScope('original')
    for (let i = 0; i < 1024; i++) store.denyScope(`newer-${i}`)
    const db = new DatabaseSync(join(dir, TIMELINE_CACHE_FILE), { readOnly: true })
    try {
      expect(db.prepare('SELECT COUNT(*) AS n FROM scopes').get()?.n).toBe(1024)
      expect(db.prepare('SELECT fence FROM scopes WHERE scope=?').get('original')).toBeUndefined()
    } finally { db.close() }
    expect(store.write('original', 'late', page(), { ticket: old })).toBe(false)
    expect(store.write('original', 'current', page())).toBe(true)
  } finally { store.close() }
})

it('retires only the targeted window generation, rejects late writes for it, and preserves newer generations and rollback-safe denial', () => {
  const dir = mkdtempSync(join(tmpdir(), 'arkme retired generations ')); directories.push(dir)
  let store = new UnifiedTimelineCache(dir)
  try {
    expect(store.write('s', 'req-gen1', page('gen1'), { latest: true, generation: 'gen1', confirmAccess: true })).toBe(true)
    expect(store.write('s', 'req-gen2', page('gen2'), { latest: false, generation: 'gen2', confirmAccess: true })).toBe(true)
    store.retireWindows('s', store.reserve(), 'gen1')
    expect(store.read('s', 'req-gen1')).toBeUndefined()
    expect(store.read('s', 'req-gen2')?.unified?.events).toMatchObject([{ text: 'gen2' }])
    expect(store.write('s', 'req-gen1-late', page('gen1-late'), { ticket: store.reserve(), generation: 'gen1' })).toBe(false)

    // Reopen and verify retired generation survives restart while gen2 stays readable with windowGeneration metadata.
    store.close(); store = new UnifiedTimelineCache(dir)
    expect(store.read('s', 'req-gen1')).toBeUndefined()
    const gen2Read = store.read('s', 'req-gen2')
    expect(gen2Read?.unified?.events).toMatchObject([{ text: 'gen2' }])
    expect(gen2Read?.cache?.windowGeneration).toBe('gen2')
    expect(store.write('s', 'req-gen1-after-restart', page('gen1-late-2'), { ticket: store.reserve(), generation: 'gen1' })).toBe(false)

    // Opening a cache removes all legacy triggers and explicitly cleans up page_generations on delete.
    expect(store.write('s-direct', 'req-direct', page('direct'), { latest: true, generation: 'gen-direct' })).toBe(true)
    const dbDirect = new DatabaseSync(join(dir, TIMELINE_CACHE_FILE))
    try {
      expect(dbDirect.prepare("SELECT name FROM sqlite_master WHERE type='trigger'").all()).toEqual([])
      expect(dbDirect.prepare('SELECT COUNT(*) AS n FROM page_generations WHERE scope=?').get('s-direct')?.n).toBe(1)
    } finally { dbDirect.close() }
    store.retireWindows('s-direct', store.reserve(), 'gen-direct')
    const dbAfterRetire = new DatabaseSync(join(dir, TIMELINE_CACHE_FILE), { readOnly: true })
    try {
      expect(dbAfterRetire.prepare('SELECT COUNT(*) AS n FROM page_generations WHERE scope=?').get('s-direct')?.n).toBe(0)
    } finally { dbAfterRetire.close() }

    // denyScope removes all pages, page_generations, and retired_generations cleanly using v3.0.123-compatible tables.
    expect(store.denyScope('s', store.reserve(), { account: 'test:1', sourceKey: 'k' })).toBe(true)
    expect(store.read('s', 'req-gen2')).toBeUndefined()
    const db = new DatabaseSync(join(dir, TIMELINE_CACHE_FILE), { readOnly: true })
    try {
      expect(db.prepare('SELECT COUNT(*) AS n FROM page_generations WHERE scope=?').get('s')?.n).toBe(0)
      expect(db.prepare('SELECT COUNT(*) AS n FROM retired_generations WHERE scope=?').get('s')?.n).toBe(0)
    } finally { db.close() }
  } finally { store.close() }
})

it('drops all 29 legacy SQLite triggers on reopen, heals drifted stats, and keeps refs/cache_stats exact without triggers', () => {
  const dir = mkdtempSync(join(tmpdir(), 'arkme drop triggers ')); directories.push(dir)
  let store = new UnifiedTimelineCache(dir)
  try {
    expect(store.write('s1', 'r1', page('hello-世界'), { latest: true, generation: 'g1', confirmAccess: true })).toBe(true)
    expect(store.write('s1', 'r2', page('second-page'), { generation: 'g2', confirmAccess: true })).toBe(true)
    store.close()

    const legacyDb = new DatabaseSync(join(dir, TIMELINE_CACHE_FILE))
    try {
      legacyDb.exec(`
        CREATE TRIGGER entry_added AFTER INSERT ON entries BEGIN UPDATE contents SET refs=refs+1 WHERE scope=NEW.scope AND event_id=NEW.event_id; END;
        CREATE TRIGGER entry_removed AFTER DELETE ON entries BEGIN UPDATE contents SET refs=refs-1 WHERE scope=OLD.scope AND event_id=OLD.event_id; END;
        CREATE TRIGGER content_added AFTER INSERT ON contents BEGIN UPDATE cache_stats SET bytes=bytes+length(CAST(NEW.payload AS BLOB)) WHERE id=1; END;
        CREATE TRIGGER content_changed AFTER UPDATE OF payload ON contents WHEN NEW.payload<>OLD.payload BEGIN UPDATE cache_stats SET bytes=bytes+length(CAST(NEW.payload AS BLOB))-length(CAST(OLD.payload AS BLOB)) WHERE id=1; END;
        CREATE TRIGGER content_removed AFTER DELETE ON contents BEGIN UPDATE cache_stats SET bytes=bytes-length(CAST(OLD.payload AS BLOB)) WHERE id=1; END;
        CREATE TRIGGER page_added AFTER INSERT ON pages BEGIN UPDATE cache_stats SET bytes=bytes+length(CAST(NEW.metadata AS BLOB)) WHERE id=1; END;
        CREATE TRIGGER page_removed AFTER DELETE ON pages BEGIN UPDATE cache_stats SET bytes=bytes-length(CAST(OLD.metadata AS BLOB)) WHERE id=1; END;
        CREATE TRIGGER page_generation_removed AFTER DELETE ON pages BEGIN DELETE FROM page_generations WHERE scope=OLD.scope AND request=OLD.request; END;
        CREATE TRIGGER sync_account_added AFTER INSERT ON message_sync_accounts BEGIN UPDATE cache_stats SET bytes=bytes+length(CAST(NEW.checkpoint AS BLOB))+128 WHERE id=1; END;
        CREATE TRIGGER sync_account_changed AFTER UPDATE OF checkpoint ON message_sync_accounts BEGIN UPDATE cache_stats SET bytes=bytes+length(CAST(NEW.checkpoint AS BLOB))-length(CAST(OLD.checkpoint AS BLOB)) WHERE id=1; END;
        CREATE TRIGGER sync_ack_added AFTER INSERT ON message_sync_acks BEGIN UPDATE cache_stats SET bytes=bytes+length(CAST(NEW.account||NEW.source_key AS BLOB))+64 WHERE id=1; END;
        CREATE TRIGGER sync_work_added AFTER INSERT ON message_sync_work BEGIN UPDATE cache_stats SET bytes=bytes+length(CAST(NEW.scope||NEW.id||NEW.event_id||NEW.item_key AS BLOB))+192 WHERE id=1; END;
        CREATE TRIGGER sync_work_removed AFTER DELETE ON message_sync_work BEGIN UPDATE cache_stats SET bytes=bytes-length(CAST(OLD.scope||OLD.id||OLD.event_id||OLD.item_key AS BLOB))-192 WHERE id=1; END;
        CREATE TRIGGER sync_session_added AFTER INSERT ON message_sync_sessions BEGIN UPDATE cache_stats SET bytes=bytes+length(CAST(NEW.scope||NEW.source_key||NEW.position AS BLOB))+128 WHERE id=1; END;
        CREATE TRIGGER sync_session_changed AFTER UPDATE OF position ON message_sync_sessions BEGIN UPDATE cache_stats SET bytes=bytes+length(CAST(NEW.position AS BLOB))-length(CAST(OLD.position AS BLOB)) WHERE id=1; END;
        CREATE TRIGGER sync_session_pts_added AFTER INSERT ON message_sync_session_pts BEGIN UPDATE cache_stats SET bytes=bytes+length(CAST(NEW.account||NEW.uid||NEW.source_key AS BLOB))+96 WHERE id=1; END;
        CREATE TRIGGER sync_session_pts_removed AFTER DELETE ON message_sync_session_pts BEGIN UPDATE cache_stats SET bytes=bytes-length(CAST(OLD.account||OLD.uid||OLD.source_key AS BLOB))-96 WHERE id=1; END;
        CREATE TRIGGER sync_budget_account_added AFTER INSERT ON message_sync_accounts BEGIN UPDATE message_sync_stats SET metadata=metadata+length(CAST(NEW.checkpoint AS BLOB))+128 WHERE id=1; END;
        CREATE TRIGGER sync_budget_account_changed AFTER UPDATE OF checkpoint ON message_sync_accounts BEGIN UPDATE message_sync_stats SET metadata=metadata+length(CAST(NEW.checkpoint AS BLOB))-length(CAST(OLD.checkpoint AS BLOB)) WHERE id=1; END;
        CREATE TRIGGER sync_budget_ack_added AFTER INSERT ON message_sync_acks BEGIN UPDATE message_sync_stats SET metadata=metadata+length(CAST(NEW.account||NEW.source_key AS BLOB))+64 WHERE id=1; END;
        CREATE TRIGGER sync_budget_session_added AFTER INSERT ON message_sync_sessions BEGIN UPDATE message_sync_stats SET metadata=metadata+length(CAST(NEW.scope||NEW.source_key||NEW.position AS BLOB))+128 WHERE id=1; END;
        CREATE TRIGGER sync_budget_session_changed AFTER UPDATE OF position ON message_sync_sessions BEGIN UPDATE message_sync_stats SET metadata=metadata+length(CAST(NEW.position AS BLOB))-length(CAST(OLD.position AS BLOB)) WHERE id=1; END;
        CREATE TRIGGER sync_budget_session_pts_added AFTER INSERT ON message_sync_session_pts BEGIN UPDATE message_sync_stats SET metadata=metadata+length(CAST(NEW.account||NEW.uid||NEW.source_key AS BLOB))+96 WHERE id=1; END;
        CREATE TRIGGER sync_budget_session_pts_removed AFTER DELETE ON message_sync_session_pts BEGIN UPDATE message_sync_stats SET metadata=metadata-length(CAST(OLD.account||OLD.uid||OLD.source_key AS BLOB))-96 WHERE id=1; END;
        CREATE TRIGGER sync_budget_work_added AFTER INSERT ON message_sync_work BEGIN UPDATE message_sync_stats SET metadata=metadata+length(CAST(NEW.scope||NEW.id||NEW.event_id||NEW.item_key AS BLOB))+192 WHERE id=1; END;
        CREATE TRIGGER sync_budget_work_removed AFTER DELETE ON message_sync_work BEGIN UPDATE message_sync_stats SET metadata=metadata-length(CAST(OLD.scope||OLD.id||OLD.event_id||OLD.item_key AS BLOB))-192 WHERE id=1; END;
        CREATE TRIGGER sync_budget_body_added AFTER INSERT ON contents BEGIN UPDATE message_sync_stats SET bodies=bodies+length(CAST(NEW.payload AS BLOB)) WHERE id=1; END;
        CREATE TRIGGER sync_budget_body_changed AFTER UPDATE OF payload ON contents BEGIN UPDATE message_sync_stats SET bodies=bodies+length(CAST(NEW.payload AS BLOB))-length(CAST(OLD.payload AS BLOB)) WHERE id=1; END;
        CREATE TRIGGER sync_budget_body_removed AFTER DELETE ON contents BEGIN UPDATE message_sync_stats SET bodies=bodies-length(CAST(OLD.payload AS BLOB)) WHERE id=1; END;
        UPDATE cache_stats SET bytes=99999999 WHERE id=1;
        UPDATE message_sync_stats SET metadata=888888, bodies=777777 WHERE id=1;
        UPDATE contents SET refs=42;
      `)
      expect(legacyDb.prepare("SELECT COUNT(*) AS n FROM sqlite_master WHERE type='trigger'").get()?.n).toBe(29)
    } finally { legacyDb.close() }

    store = new UnifiedTimelineCache(dir)
    const verifyDb = new DatabaseSync(join(dir, TIMELINE_CACHE_FILE), { readOnly: true })
    const assertExact = () => {
      const actualContents = Number(verifyDb.prepare('SELECT COALESCE(SUM(length(CAST(payload AS BLOB))),0) AS n FROM contents').get()?.n)
      const actualPages = Number(verifyDb.prepare('SELECT COALESCE(SUM(length(CAST(metadata AS BLOB))),0) AS n FROM pages').get()?.n)
      const actualMeta = Number(verifyDb.prepare(`SELECT
        COALESCE((SELECT SUM(length(CAST(checkpoint AS BLOB))+128) FROM message_sync_accounts),0)+
        COALESCE((SELECT SUM(length(CAST(scope||id||event_id||item_key AS BLOB))+192) FROM message_sync_work),0)+
        COALESCE((SELECT SUM(length(CAST(scope||source_key||position AS BLOB))+128) FROM message_sync_sessions),0)+
        COALESCE((SELECT SUM(length(CAST(account||uid||source_key AS BLOB))+96) FROM message_sync_session_pts),0)+
        COALESCE((SELECT SUM(length(CAST(account||source_key AS BLOB))+64) FROM message_sync_acks),0) AS n`).get()?.n)
      const actualBodies = Number(verifyDb.prepare('SELECT COALESCE(SUM(length(CAST(payload AS BLOB))),0) AS n FROM contents c WHERE EXISTS(SELECT 1 FROM message_sync_work w WHERE w.scope=c.scope AND w.event_id=c.event_id)').get()?.n)
      expect(Number(verifyDb.prepare('SELECT bytes FROM cache_stats WHERE id=1').get()?.bytes)).toBe(actualContents + actualPages + actualMeta)
      expect(verifyDb.prepare('SELECT metadata,bodies FROM message_sync_stats WHERE id=1').get()).toEqual({ metadata: actualMeta, bodies: actualBodies })
      const driftedRefs = verifyDb.prepare('SELECT COUNT(*) AS n FROM contents c WHERE c.refs <> (SELECT COUNT(*) FROM entries e WHERE e.scope=c.scope AND e.event_id=c.event_id)').get()?.n
      expect(Number(driftedRefs)).toBe(0)
    }
    try {
      expect(verifyDb.prepare("SELECT name FROM sqlite_master WHERE type='trigger'").all()).toEqual([])
      expect(Number(verifyDb.prepare('PRAGMA user_version').get()?.user_version)).toBe(4)
      assertExact()
      expect(store.write('s1', 'r2', page('updated-longer-中文'), { generation: 'g2', confirmAccess: true })).toBe(true)
      assertExact()
      store.retireWindows('s1', store.reserve(), 'g1')
      assertExact()
      store.invalidateAll()
      assertExact()
      expect(Number(verifyDb.prepare('SELECT COUNT(*) AS n FROM page_generations').get()?.n)).toBe(0)
    } finally { verifyDb.close() }
  } finally { store.close() }
})

it('rolls back legacy trigger drops atomically if migration fails mid-way, and heals missing cache_stats rows on reopen', () => {
  const dir = mkdtempSync(join(tmpdir(), 'arkme atomic migration ')); directories.push(dir)
  const initial = new UnifiedTimelineCache(dir)
  expect(initial.write('keep', 'r1', page('survive-restart'), { latest: true, generation: 'g1', confirmAccess: true })).toBe(true)
  initial.close()

  // Seed legacy trigger + stale user_version=3 + drifted stats + fault trigger aborting recalibration.
  const db = new DatabaseSync(join(dir, TIMELINE_CACHE_FILE))
  try {
    db.exec(`
      CREATE TRIGGER page_added AFTER INSERT ON pages BEGIN UPDATE cache_stats SET bytes=bytes+length(CAST(NEW.metadata AS BLOB)) WHERE id=1; END;
      CREATE TRIGGER fail_recalibrate BEFORE UPDATE ON contents BEGIN SELECT RAISE(ABORT, 'simulated-migration-crash'); END;
      UPDATE cache_stats SET bytes=123456 WHERE id=1;
      PRAGMA user_version=3;
    `)
  } finally { db.close() }

  expect(() => new UnifiedTimelineCache(dir)).toThrow('simulated-migration-crash')

  // Because the entire migration ran in one transaction, page_added and user_version=3 MUST still exist!
  const afterCrash = new DatabaseSync(join(dir, TIMELINE_CACHE_FILE))
  try {
    expect(afterCrash.prepare("SELECT name FROM sqlite_master WHERE type='trigger' AND name='page_added'").get()).toBeDefined()
    expect(Number(afterCrash.prepare('PRAGMA user_version').get()?.user_version)).toBe(3)
    expect(Number(afterCrash.prepare('SELECT bytes FROM cache_stats WHERE id=1').get()?.bytes)).toBe(123456)
    // Remove fault and also delete cache_stats row to test missing-row recovery.
    afterCrash.exec('DROP TRIGGER fail_recalibrate; DELETE FROM cache_stats WHERE id=1;')
  } finally { afterCrash.close() }

  const recovered = new UnifiedTimelineCache(dir)
  try {
    expect(recovered.read('keep', 'r1')?.unified?.events).toMatchObject([{ text: 'survive-restart' }])
    const verifyDb = new DatabaseSync(join(dir, TIMELINE_CACHE_FILE), { readOnly: true })
    try {
      expect(verifyDb.prepare("SELECT name FROM sqlite_master WHERE type='trigger'").all()).toEqual([])
      expect(Number(verifyDb.prepare('PRAGMA user_version').get()?.user_version)).toBe(4)
      const actualContents = Number(verifyDb.prepare('SELECT COALESCE(SUM(length(CAST(payload AS BLOB))),0) AS n FROM contents').get()?.n)
      const actualPages = Number(verifyDb.prepare('SELECT COALESCE(SUM(length(CAST(metadata AS BLOB))),0) AS n FROM pages').get()?.n)
      expect(Number(verifyDb.prepare('SELECT bytes FROM cache_stats WHERE id=1').get()?.bytes)).toBe(actualContents + actualPages)
      expect(Number(verifyDb.prepare('SELECT COUNT(*) AS n FROM contents c WHERE c.refs<>(SELECT COUNT(*) FROM entries e WHERE e.scope=c.scope AND e.event_id=c.event_id)').get()?.n)).toBe(0)
    } finally { verifyDb.close() }
  } finally { recovered.close() }
})
