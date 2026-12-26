import { afterEach, expect, it, vi } from 'vitest'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { gunzipSync } from 'node:zlib'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { UnifiedTimelineCache, TIMELINE_CACHE_FILE } from '../src/unified-timeline-cache.js'
import { TimelineStorageAccounting } from '../src/chat-message-sync-store.js'
import { parseChatSyncPage, type ChatSyncCommand, type ChatSyncPlan, type ChatSyncWork, type ChatSyncSession } from '../src/chat-message-sync.js'
import { MessageSyncDisplay } from '../src/client/message-sync-store.js'
const paths: string[] = []
afterEach(() => { vi.useRealTimers(); for (const path of paths.splice(0)) rmSync(path, { force: true, recursive: true }) })
const session = (work: ChatSyncWork[], uid = 'chat'): ChatSyncSession => ({ uid, kind: 1, membership: 2, accessible: true, complete: true, position: { cursor: 10, initialized: true, membership_version: 2 }, cacheRequired: false, work, scope: `test:1:${uid}`, sourceKey: `source:${uid}` })
const work = (id = 'one', sequence = 1): ChatSyncWork => ({ id, revision: 1, version: 1, state: 'available', sequence, unread: true, eventId: `event:${id}`, itemKey: `key:${id}` })
const body = (item: ChatSyncWork): ChatSyncWork => ({ ...item, event: { eventId: item.eventId!, source: 'messages', occurredAtMillis: item.sequence, orderTie: item.id, kind: 'message', contentStatus: 'available', item: { itemUid: item.id, timelineItemKey: item.itemKey, recordVersion: item.version, textContent: '正文' } as never } })
function setup() {
  const path = mkdtempSync(join(tmpdir(), 'arkme sync test ')); paths.push(path)
  let cache = new UnifiedTimelineCache(path), plan: ChatSyncPlan
  const execute = (command: ChatSyncCommand) => cache.sync(command)
  const begin = () => plan = execute({ action: 'begin', account: 'test:1' }) as ChatSyncPlan
  const page = (sessions: ChatSyncSession[], manifest = true) => plan = execute({ action: manifest ? 'manifest' : 'commit', account: 'test:1', epoch: plan.epoch, expectedCheckpoint: plan.checkpoint,
    page: { manifest, checkpoint: 'checkpoint', hasMore: false, retry: false, sessions }, ticket: cache.reserve(), now: 100 }) as ChatSyncPlan
  const action = (action: 'freeze' | 'finish') => plan = execute({ action, account: 'test:1', epoch: plan.epoch }) as ChatSyncPlan
  return { path, execute, begin, page, action, get cache() { return cache }, get plan() { return plan }, reopen() { cache.close(); cache = new UnifiedTimelineCache(path) }, close() { cache.close() } }
}
it('commits bodies and checkpoint durably, freezes m, resumes without recounting and never writes read acknowledgements', () => {
  const s = setup()
  try {
    s.begin(); s.page([session([work(), work('two', 2)])]); expect(s.action('freeze').progress).toMatchObject({ total: 2, completed: 0 })
    s.page([session([body(work())])], false)
    expect(s.plan.progress).toMatchObject({ completed: 1, total: 2, pending: 1 })
    s.reopen(); expect(s.begin().progress).toMatchObject({ completed: 1, total: 2, pending: 1 })
    s.page([session([body(work('two', 2))])], false)
    expect(s.action('finish').progress).toMatchObject({ total: 2, completed: 2, pending: 0 })
    expect(s.execute({ action: 'read', scope: 'test:1:chat', limit: 40 })).toMatchObject({ events: [{ eventId: 'event:one' }, { eventId: 'event:two' }] })
    expect(s.execute({ action: 'read', scope: 'test:2:chat', limit: 40 })).toBeUndefined()
    const db = new DatabaseSync(join(s.path, TIMELINE_CACHE_FILE), { readOnly: true })
    expect(db.prepare("SELECT name FROM sqlite_master WHERE name LIKE '%read%'").all()).toEqual([]); db.close()
  } finally { s.close() }
})
it('keeps confirmed message actions in the committed projection and the reopened cache', () => {
  const s = setup()
  try {
    s.begin()
    s.page([session([work()])])
    s.action('freeze')
    const first = body(work())
    if (first.event?.kind === 'message') first.event.item.messageActionsV2 = true
    s.page([session([first])], false)
    const next = body({ ...work(), revision: 2, version: 2 })
    s.page([session([next])], false)
    expect(s.plan.projections).toMatchObject([{ changes: [{ item: { messageActionsV2: true, recordVersion: 2 } }] }])
    s.reopen()
    expect(s.execute({ action: 'read', scope: 'test:1:chat', limit: 40 }))
      .toMatchObject({ events: [{ item: { messageActionsV2: true, recordVersion: 2 } }] })
  } finally { s.close() }
})

it('rolls back the entire commit on invalid bodies, counts zero-revision tombstones and holds pending work', () => {
  const s = setup()
  try {
    s.begin(); s.page([session([work(), work('two', 2)])]); s.action('freeze')
    expect(() => s.page([session([body(work()), work('two', 2)])], false)).toThrow('body-incomplete')
    expect(s.execute({ action: 'status', account: 'test:1' })).toMatchObject({ progress: { completed: 0, pending: 2 } })
    s.page([session([{ ...work(), state: 'removed', revision: 0, version: 0 }, { ...work('two', 2), state: 'pending', revision: 0 }])], false)
    expect(s.plan.progress).toMatchObject({ completed: 1, terminal: 1, pending: 1 })
    expect(s.execute({ action: 'pending', account: 'test:1', epoch: s.plan.epoch, now: 100, limit: 400 })).toEqual([])
  } finally { s.close() }
})
it('resolves local history anchors by event, item key and record identity after reopening', () => {
  const s = setup()
  try {
    const message = body(work())
    if (message.event?.kind === 'message') message.event.item.itemUid = 'record-one'
    s.begin(); s.page([session([work()])]); s.action('freeze')
    s.page([session([message])], false); s.action('finish'); s.reopen()
    for (const anchorId of ['event:one', 'key:one', 'record-one']) {
      expect(s.execute({ action: 'read', scope: 'test:1:chat', limit: 40, anchorId })).toMatchObject({ events: [{ item: { itemUid: 'record-one' } }] })
      expect(s.execute({ action: 'read', scope: 'test:2:chat', limit: 40, anchorId })).toBeUndefined()
    }
    expect(s.execute({ action: 'read', scope: 'test:1:chat', limit: 40, anchorId: 'unknown-record' })).toBeUndefined()
    s.cache.invalidateSource('source:chat', 'key:one', true)
    expect(s.execute({ action: 'read', scope: 'test:1:chat', limit: 40, anchorId: 'record-one' })).toBeUndefined()
  } finally { s.close() }
})
it('leaves settled unread receipts untouched on empty checks and carries only invalidated work into the next cohort', () => {
  const s = setup()
  try {
    s.begin(); s.page([session([work(), work('two', 2)])]); s.action('freeze')
    s.page([session([body(work()), body(work('two', 2))])], false); s.action('finish')
    const db = new DatabaseSync(join(s.path, TIMELINE_CACHE_FILE))
    try {
      db.exec('CREATE TABLE receipt_writes(n INTEGER); INSERT INTO receipt_writes VALUES (0); CREATE TRIGGER audit_receipts AFTER UPDATE ON message_sync_work BEGIN UPDATE receipt_writes SET n=n+1; END;')
      s.begin(); s.page([session([])]); s.action('freeze'); s.action('finish')
      expect(db.prepare('SELECT n FROM receipt_writes').get()!.n).toBe(0)
      expect(s.plan.progress).toMatchObject({ total: 0, completed: 0, pending: 0 })
      s.cache.invalidateSource('source:chat', 'key:one')
      db.exec('UPDATE receipt_writes SET n=0')
      s.begin(); s.page([session([])]); s.action('freeze')
      expect(db.prepare('SELECT n FROM receipt_writes').get()!.n).toBe(1)
      expect(s.plan.progress).toMatchObject({ total: 1, completed: 0, pending: 1 })
      s.page([session([body(work())])], false); s.action('finish')
      expect(s.plan.progress).toMatchObject({ total: 1, completed: 1, pending: 0 })
      expect(s.execute({ action: 'read', scope: 'test:1:chat', limit: 40 })).toMatchObject({ events: [{ eventId: 'event:one' }, { eventId: 'event:two' }] })
    } finally { db.close() }
  } finally { s.close() }
})
it('does not report a skipped newer body as committed when a later foreground ticket holds an older version', () => {
  const s = setup()
  try {
    const latest = { ...work(), version: 2 }
    s.begin(); s.page([session([latest])]); s.action('freeze')
    const delayedTicket = s.cache.reserve()
    const foreground = body(work()).event!
    s.cache.write('test:1:chat', 'latest', { source: {} as never, items: [], hasMore: false,
      unified: { protocolVersion: 2, events: [foreground], sources: [{ source: 'messages', status: 'ready', itemCount: 1 }],
        complete: true, windowTokens: ['window'], olderHasMore: false, newerHasMore: false, hasMore: false } })
    expect(() => s.execute({ action: 'commit', account: 'test:1', epoch: s.plan.epoch, expectedCheckpoint: s.plan.checkpoint,
      page: { manifest: false, checkpoint: 'checkpoint', retry: false, hasMore: false, sessions: [session([body(latest)])] },
      ticket: delayedTicket, now: 100 })).toThrow('message-sync-stale')
    expect(s.execute({ action: 'status', account: 'test:1' })).toMatchObject({ progress: { completed: 0, pending: 1 } })
    s.reopen()
    expect(s.begin().progress).toMatchObject({ completed: 0, pending: 1 })
    s.page([session([body(latest)])], false); s.action('finish')
    expect(s.plan.progress).toMatchObject({ completed: 1, pending: 0 })
    expect(s.execute({ action: 'read', scope: 'test:1:chat', limit: 40 })).toMatchObject({ events: [{ item: { recordVersion: 2 } }] })
  } finally { s.close() }
})
it('fences stale account epochs and realtime revocation and removes local content on membership loss', () => {
  const s = setup()
  try {
    s.begin(); s.page([session([work()])]); s.action('freeze'); const old = s.plan.epoch
    s.begin(); expect(() => s.execute({ action: 'finish', account: 'test:1', epoch: old })).toThrow('stale')
    const ticket = s.cache.reserve(); s.cache.invalidateSource('source:chat', 'key:one', true)
    expect(() => s.execute({ action: 'commit', account: 'test:1', epoch: s.plan.epoch, expectedCheckpoint: 'checkpoint', page: { manifest: false, checkpoint: 'checkpoint', retry: false, hasMore: false, sessions: [session([body(work())])] }, ticket, now: 0 })).toThrow('stale')
    s.page([session([body(work())])], false)
    s.page([{ ...session([]), accessible: false, membership: 3 }], false)
    expect(s.execute({ action: 'read', scope: 'test:1:chat', limit: 40 })).toBeUndefined()
    expect(s.plan.progress.pending).toBe(0)
  } finally { s.close() }
})
it('keeps unread pins when 256 windows are evicted; ignores read history with no local reference', () => {
  const s = setup()
  try {
    s.begin(); s.page([session([work(), { ...work('read'), unread: false }])]); expect(s.action('freeze').progress.total).toBe(1)
    s.page([session([body(work())])], false); s.action('finish')
    for (let i=0;i<260;i++) s.cache.write('other', String(i), { source: {} as never, items: [], hasMore: false, unified: { protocolVersion: 2, events: [], sources: [], complete: true, windowTokens: [], olderHasMore: false, newerHasMore: false, hasMore: false } })
    expect(s.execute({ action: 'read', scope: 'test:1:chat', limit: 40 })).toMatchObject({ events: [{ eventId: 'event:one' }] })
  } finally { s.close() }
})
it('round-robins a busy account across more than fifty sessions with bounded batches', () => {
  const s = setup()
  try {
    s.begin(); const sessions = Array.from({ length: 55 }, (_, i) => session(Array.from({ length: 12 }, (_, j) => work(`${i}-${j}`, j+1)), `chat-${String(i).padStart(2,'0')}`))
    s.page(sessions.slice(0,50)); s.page(sessions.slice(50)); s.action('freeze')
    const first = s.execute({ action: 'pending', account: 'test:1', epoch: s.plan.epoch, now: 0, limit: 400 }) as { uid: string; work: unknown[] }[]
    const second = s.execute({ action: 'pending', account: 'test:1', epoch: s.plan.epoch, now: 0, limit: 400 }) as { uid: string; work: unknown[] }[]
    expect(first.reduce((n,s) => n+s.work.length,0)).toBeLessThanOrEqual(400)
    expect(second.slice(0,5).map(s=>s.uid)).toEqual(['chat-50','chat-51','chat-52','chat-53','chat-54'])
  } finally { s.close() }
})
it('rejects malformed bodies and uses current authorization membership instead of checkpoint membership', () => {
  const raw = { manifest_only: true, checkpoint: 'cp', has_more: false, retry: false, sessions: [{ chat_session_uid: 'chat', accessible: true, session_kind: 1, membership_version: 3, position: { cursor: 1, membership_version: 2, initialized: true }, complete: true, manifest: [] }] }
  expect(parseChatSyncPage(raw, true).sessions[0]?.membership).toBe(3)
  expect(() => parseChatSyncPage({ ...raw, sessions: [...raw.sessions, ...raw.sessions] }, true)).toThrow('Duplicate')
  expect(() => parseChatSyncPage({ ...raw, manifest_only: false, sessions: [{ ...raw.sessions[0], items: [{ rel_uid: 'x', state: 'available' }] }] }, false)).toThrow('Missing')
})
it('hides quick work, holds completion, cancels old timers, and isolates account switches', () => {
  vi.useFakeTimers(); const display = new MessageSyncDisplay(); display.activateAccount('test:1')
  const progress = { accountKey: 'test:1', cycle: 1, revision: 1, phase: 'syncing' as const, completed: 0, total: 10, pending: 10, terminal: 0 }
  display.apply(progress); vi.advanceTimersByTime(200); display.apply({ ...progress, revision: 2, completed: 10, pending: 0, phase: 'idle' }); vi.advanceTimersByTime(300)
  expect(display.snapshot().visible).toBe(false)
  display.apply({ ...progress, revision: 3 }); vi.advanceTimersByTime(300); expect(display.snapshot().visible).toBe(true)
  display.apply({ ...progress, revision: 4, phase: 'idle', completed: 10, pending: 0 }); vi.advanceTimersByTime(349); expect(display.snapshot().visible).toBe(true)
  display.apply({ ...progress, revision: 5, cycle: 2 }); vi.advanceTimersByTime(200); expect(display.snapshot().visible).toBe(true)
  display.activateAccount('test:2'); display.apply({ ...progress, revision: 6 }); vi.advanceTimersByTime(1000); expect(display.snapshot()).toEqual({ visible: false }); display.dispose()
})
it('releases unread retention only on an existing acknowledged read cursor, preserves counts on capacity failure', () => {
  const s=setup()
  try {
    s.begin(); s.page([session([work()])]); s.action('freeze')
    const db = new DatabaseSync(join(s.path,TIMELINE_CACHE_FILE)); const bytes = db.prepare('SELECT metadata FROM message_sync_stats').get()!.metadata
    db.prepare('UPDATE message_sync_stats SET metadata=?').run(193*1024*1024)
    expect(()=>s.page([session([body(work())])],false)).toThrow('capacity')
    expect(s.execute({action:'status',account:'test:1'})).toMatchObject({progress:{completed:0,pending:1}})
    db.prepare('UPDATE message_sync_stats SET metadata=?').run(bytes); db.close()
    s.page([session([body(work())])],false); s.action('finish')
    s.execute({action:'ack',account:'other',sourceKey:'source:chat',through:10}); s.begin(); s.page([session([])]); s.action('freeze'); s.action('finish')
    expect(s.execute({action:'read',scope:'test:1:chat',limit:40})).toBeDefined()
    s.execute({action:'ack',account:'test:1',sourceKey:'source:chat',through:1}); s.begin()
    expect(s.execute({action:'read',scope:'test:1:chat',limit:40})).toBeUndefined()
  } finally {s.close()}
})
it('retains observed read acknowledgements across later manifest pages and body responses', () => {
  const s=setup()
  try {
    s.begin();s.page([session([work()])]);s.action('freeze')
    s.execute({action:'ack',account:'test:1',sourceKey:'source:chat',through:2})
    s.page([session([body(work())])],false);s.action('finish');s.begin()
    s.page([session([work(),work('two',2)])]);s.action('freeze')
    expect(s.plan.progress).toMatchObject({total:0,pending:0})
    expect(s.execute({action:'read',scope:'test:1:chat',limit:40})).toBeUndefined()
    s.execute({action:'ack',account:'test:1',sourceKey:'source:new',through:9})
    s.page([session([work('new',9)],'new')]);
    expect(s.plan.progress.pending).toBe(0)
  } finally {s.close()}
})

it('keeps the foreground window allowance when unread bodies exceed the old shared cache budget', () => {
  const s=setup()
  const foreground = { source: {} as never, items: [], hasMore: false, unified: { protocolVersion: 2 as const, events: [], sources: [], complete: true, windowTokens: [], olderHasMore: false, newerHasMore: false, hasMore: false } }
  try {
    s.cache.write('reading', 'anchor', foreground)
    s.begin(); const works=Array.from({length:65},(_,i)=>work(`large-${i}`,i+1));s.page([session(works)]);s.action('freeze')
    for(const w of works) {
      const b=body(w);if(b.event?.kind==='message')b.event.item.textContent='x'.repeat(1024*1024)
      s.page([session([b])],false)
    }
    s.action('finish')
    expect(s.cache.read('reading','anchor')).toBeDefined()
    expect(s.cache.write('live','latest',foreground)).toBe(true)
    expect(s.cache.read('reading','anchor')).toBeDefined()
    const db=new DatabaseSync(join(s.path,TIMELINE_CACHE_FILE),{readOnly:true})
    const stats=db.prepare('SELECT metadata,bodies FROM message_sync_stats').get()!
    const actual=db.prepare('SELECT SUM(length(CAST(payload AS BLOB))) AS bodies FROM contents').get()!
    expect(Number(stats.bodies)).toBeGreaterThan(64*1024*1024)
    expect(stats.bodies).toBe(actual.bodies)
    db.close();s.reopen()
    expect(s.cache.read('reading','anchor')).toBeDefined()
    s.execute({action:'ack',account:'test:1',sourceKey:'source:chat',through:65});s.begin()
    const clean=new DatabaseSync(join(s.path,TIMELINE_CACHE_FILE),{readOnly:true})
    expect(clean.prepare('SELECT bodies FROM message_sync_stats').get()!.bodies).toBe(0);clean.close()
  } finally {s.close()}
},30000)

it('publishes same-sequence edits and permission changes only from the committed SQLite result', () => {
  const s = setup()
  try {
    s.begin()
    s.page([session([work()])])
    s.action('freeze')
    const created = s.page([session([body(work())])], false)
    expect(created.projections).toBeUndefined()
    expect(created.unreadPreviews).toMatchObject([{ uid: 'chat', sourceKey: 'source:chat', sequence: work().sequence,
      item: { timelineItemKey: 'key:one', recordVersion: 1 } }])
    s.action('finish')
    s.begin()
    const edited = { ...work(), revision: 2, version: 2 }
    s.page([session([edited])])
    s.action('freeze')
    const committed = s.page([session([body(edited)])], false)
    expect(committed.projections).toMatchObject([{ sourceKey: 'source:chat', changes: [{ itemKey: 'key:one', revision: 2, item: { recordVersion: 2 } }] }])
    expect(s.execute({ action: 'read', scope: 'test:1:chat', limit: 40 })).toMatchObject({ events: [{ item: { recordVersion: 2 } }] })
    s.action('finish')
    s.begin()
    expect(s.page([session([{ ...edited, revision: 3, state: 'removed' }])]).projections).toEqual([
      { sourceKey: 'source:chat', changes: [{ itemKey: 'key:one', revision: 3, version: 2 }] },
    ])
    expect(s.execute({ action: 'read', scope: 'test:1:chat', limit: 40 })).toBeUndefined()
    expect(s.page([{ ...session([]), accessible: false }]).projections).toEqual([
      { sourceKey: 'source:chat', reset: 'restricted', changes: [] },
    ])
    expect(s.page([session([])]).projections).toEqual([
      { sourceKey: 'source:chat', reset: 'accessible', changes: [] },
    ])
  } finally { s.close() }
})

it('retained old body stays readable while edited body is pending', () => {
 const s=setup()
 try {
  s.begin();s.page([session([work()])]);s.action('freeze');s.page([session([body(work())])],false)
  expect(s.execute({action:'read',scope:'test:1:chat',limit:40})).toMatchObject({events:[{item:{recordVersion:1}}]})
  s.page([session([{...work(),revision:2,version:2,state:'pending'}])])
  expect(s.execute({action:'read',scope:'test:1:chat',limit:40})).toMatchObject({events:[{item:{recordVersion:1}}]})
 } finally {s.close()}
})

it.each(['removed','restricted'] as const)('keeps old edit bodies only until explicit %s', state => {
 const s=setup()
 try {
  s.begin();s.page([session([work()])]);s.action('freeze');s.page([session([body(work())])],false)
  s.page([session([{...work(),revision:2,version:2,state:'pending'}])])
  s.reopen()
  expect(s.execute({action:'read',scope:'test:1:chat',limit:40,anchorId:'key:one'})).toMatchObject({events:[{item:{recordVersion:1}}]})
  s.page([session([{...work(),revision:3,version:3,state}])],false)
  expect(s.execute({action:'read',scope:'test:1:chat',limit:40})).toBeUndefined()
 }finally{s.close()}
})
it('keeps retained-body pagination indexed while versions are pending',()=>{
 const s=setup()
 try {
  s.begin();s.page([session([work()])]);s.action('freeze');s.page([session([body(work())])],false)
  const db=new DatabaseSync(join(s.path,TIMELINE_CACHE_FILE),{readOnly:true})
  try {
   const plan=db.prepare(`EXPLAIN QUERY PLAN SELECT c.payload,w.sequence,c.ticket FROM message_sync_work w JOIN contents c ON c.scope=w.scope AND c.event_id=w.event_id
    WHERE w.scope=? AND w.stored_version>=0 AND w.state IN ('available','pending','missing') AND json_extract(c.payload,'$.contentStatus')='available' AND w.sequence<? ORDER BY w.sequence DESC LIMIT ?`).all('test:1:chat',Number.MAX_SAFE_INTEGER,41)
   expect(plan.some(row=>String(row.detail).includes('message_sync_cached'))).toBe(true)
   expect(plan.some(row=>String(row.detail).includes('TEMP B-TREE'))).toBe(false)
  }finally{db.close()}
 }finally{s.close()}
})

it('seeks the complete display bookmark without sorting retained history', () => {
  const s = setup()
  const db = new DatabaseSync(join(s.path, TIMELINE_CACHE_FILE), { readOnly: true })
  try {
    s.begin(); s.page([session([work()])]); s.action('freeze'); s.page([session([body(work())])], false)
    const statements = vi.spyOn(DatabaseSync.prototype, 'prepare')
    try {
      s.execute({ action: 'read', scope: 'test:1:chat', displayBefore: [2, 'same', 'edge'], limit: 4 })
      const sql = statements.mock.calls.find(([sql]) => sql.includes('c INDEXED BY contents_message_display_key'))![0]
      const plan = db.prepare('EXPLAIN QUERY PLAN ' + sql).all('test:1:chat', 2, 'same', 'edge', 5)
        .map(row => String(row.detail)).join('\n')
      expect(plan).toMatch(/SEARCH c USING INDEX contents_message_display_key \(scope=\? AND <expr><\?\)/)
      expect(plan).toContain('SEARCH w USING INDEX message_sync_pin')
      expect(plan).not.toMatch(/SCAN c|TEMP B-TREE/)
    } finally { statements.mockRestore() }
  } finally { db.close(); s.close() }
})

it('settles work on scope denial, rejects delayed hydration and rehydrates after authoritative membership recovery', () => {
  const s = setup()
  try {
    s.begin(); s.page([session([work(), work('two', 2)])]); s.action('freeze')
    s.page([session([body(work())])], false)
    const ticket = s.cache.reserve()
    s.cache.denyScope('test:1:chat'); s.reopen()
    expect(s.execute({ action: 'read', scope: 'test:1:chat', limit: 40 })).toBeUndefined()
    expect(s.execute({ action: 'status', account: 'test:1' })).toMatchObject({ progress: { pending: 0, total: 2, completed: 2, terminal: 1 } })
    expect(() => s.execute({ action: 'commit', account: 'test:1', epoch: s.plan.epoch, expectedCheckpoint: s.plan.checkpoint,
      page: { checkpoint: s.plan.checkpoint, manifest: false, retry: false, hasMore: false, sessions: [session([body(work())])] }, ticket, now: 10 })).toThrow('message-sync-stale')
    s.action('finish'); s.begin(); s.page([session([work(),work('two',2)])]); s.action('freeze')
    s.page([session([body(work()),body(work('two',2))])],false)
    expect(s.execute({ action:'read', scope:'test:1:chat', limit:40 })).toMatchObject({events:[{ eventId:'event:one' },{ eventId:'event:two' }]})
  } finally { s.close() }
})

it('keeps revoked sessions settled when realtime invalidation arrives after the membership denial', () => {
  const s = setup()
  try {
    s.begin()
    s.page([session([work()])])
    s.action('freeze')
    s.cache.denyScope('test:1:chat')
    expect(() => s.page([session([body(work())])], false)).toThrow('message-sync-membership-changed')
    s.cache.invalidate('test:1:chat')
    expect(s.execute({ action: 'status', account: 'test:1' })).toMatchObject({ progress: { pending: 0 } })
    s.cache.invalidateAll()
    expect(s.action('finish').progress).toMatchObject({ pending: 0, completed: 1, terminal: 1 })
  } finally { s.close() }
})


it('upgrades a database written by 20467d4a while preserving active membership work and cached windows', () => {
  // Original store calls: two memberships, one committed body, one revoked membership, then invalidate(revoked).
  const dir = mkdtempSync(join(tmpdir(), 'arkme sync upgrade ')); paths.push(dir)
  const fixture = new URL('./fixtures/restricted-membership-20467d4a.sqlite3.gz', import.meta.url)
  const file = join(dir, TIMELINE_CACHE_FILE)
  writeFileSync(file, gunzipSync(readFileSync(fixture)))
  const baseline = new DatabaseSync(file, { readOnly: true })
  try {
    expect(baseline.prepare('PRAGMA user_version').get()?.user_version).toBe(0)
    expect(baseline.prepare('SELECT COUNT(*) AS n FROM message_sync_work WHERE pending=1').get()?.n).toBe(2)
    expect(baseline.prepare('SELECT COUNT(*) AS n FROM pages WHERE scope=?').get('test:1:group')?.n).toBe(1)
  } finally { baseline.close() }
  const prepared = vi.spyOn(DatabaseSync.prototype, 'prepare')
  try {
    for (const opening of [1, 2]) {
      prepared.mockClear()
      const cache = new UnifiedTimelineCache(dir)
      try {
        expect(prepared.mock.calls.some(([sql]) => sql.includes('SELECT s.scope FROM message_sync_sessions s WHERE s.accessible=0'))).toBe(opening === 1)
        const plan = cache.sync({ action: 'status', account: 'test:1' }) as ChatSyncPlan
        expect(plan.progress).toMatchObject({ total: 3, completed: 2, terminal: 1, pending: 1 })
        expect(cache.sync({ action: 'pending', account: 'test:1', epoch: plan.epoch, limit: 40, now: 10 })).toMatchObject([{ uid: 'active', work: [{ id: 'two' }] }])
        expect(cache.read('test:1:group', 'initial')).toBeUndefined()
        expect(cache.read('test:1:active', 'initial')?.unified?.events).toMatchObject([{ text: 'synthetic' }])
        expect(cache.sync({ action: 'read', scope: 'test:1:active', limit: 40 })).toMatchObject({ events: [{ item: { textContent: 'Synthetic active body' } }] })
      } finally { cache.close() }
    }
  } finally { prepared.mockRestore() }
})


it('restores or revokes a directory source from a fresh manifest and isolates the durable verdict by account', () => {
  const s = setup(), scope = 'test:1:chat'
  try {
    s.cache.denyScope(scope, s.cache.reserve(), { account: 'test:1', sourceKey: 'source:chat' })
    s.cache.denyScope('test:2:other', s.cache.reserve(), { account: 'test:2', sourceKey: 'other' })
    s.reopen()
    expect(s.execute({ action: 'restricted-sources', account: 'test:1', sourceKeys: ['other', 'source:chat'] })).toEqual(['source:chat'])
    expect(s.execute({ action: 'restricted-sources', account: 'test:2', sourceKeys: ['other', 'source:chat'] })).toEqual(['other'])
    s.begin()
    const older = s.cache.reserve()
    expect(s.page([session([])]).projections).toEqual([{ sourceKey: 'source:chat', reset: 'accessible', changes: [] }])
    const denied = { ...session([]), accessible: false }
    expect(() => s.execute({ action: 'manifest', account: 'test:1', epoch: s.plan.epoch, expectedCheckpoint: s.plan.checkpoint,
      page: { manifest: true, checkpoint: 'late', hasMore: false, retry: false, sessions: [denied] }, ticket: older, now: 1 })).toThrow('message-sync-stale')
    expect(s.execute({ action: 'restricted-sources', account: 'test:1', sourceKeys: ['other', 'source:chat'] })).toEqual([])
    s.page([denied])
    const staleGrant = s.cache.reserve()
    s.page([denied])
    expect(s.cache.confirmAccess(scope, staleGrant)).toBe(false)
    s.reopen()
    expect(s.execute({ action: 'restricted-sources', account: 'test:1', sourceKeys: ['other', 'source:chat'] })).toEqual(['source:chat'])
    expect(s.execute({ action: 'restricted-sources', account: 'test:2', sourceKeys: ['other', 'source:chat'] })).toEqual(['other'])
  } finally { s.close() }
})


it('probes the membership index only for cached directory candidates', () => {
  const s = setup()
  const db = new DatabaseSync(join(s.path, TIMELINE_CACHE_FILE), { readOnly: true })
  const statements = vi.spyOn(DatabaseSync.prototype, 'prepare')
  try {
    s.cache.denyScope('test:1:unrelated', s.cache.reserve(), { account: 'test:1', sourceKey: 'unrelated' })
    s.cache.denyScope('test:1:known', s.cache.reserve(), { account: 'test:1', sourceKey: 'known' })
    expect(s.execute({ action: 'restricted-sources', account: 'test:1', sourceKeys: ['known', 'allowed', 'known'] })).toEqual(['known'])
    const sql = statements.mock.calls.find(([sql]) => sql.includes('SELECT k.value AS source_key'))![0]
    const plan = db.prepare('EXPLAIN QUERY PLAN ' + sql).all('["known","allowed"]', 'test:1').map(row => String(row.detail)).join('\n')
    expect(plan).toMatch(/SEARCH d(?: EXISTS)? USING COVERING INDEX timeline_denials_by_account \(account=\? AND source_key=\?\)/)
    expect(plan).not.toMatch(/SCAN d\b|TEMP B-TREE/)
  } finally { statements.mockRestore(); db.close(); s.close() }
})

it('maintains exact cache_stats and message_sync_stats across inserts, updates, deletes (including accounts/acks/sessions) and shared work rows', () => {
  const s = setup()
  const db = new DatabaseSync(join(s.path, TIMELINE_CACHE_FILE))
  const accounting = new TimelineStorageAccounting(db)
  const assertExact = () => {
    const actualContents = Number(db.prepare('SELECT COALESCE(SUM(length(CAST(payload AS BLOB))),0) AS n FROM contents').get()?.n)
    const actualPages = Number(db.prepare('SELECT COALESCE(SUM(length(CAST(metadata AS BLOB))),0) AS n FROM pages').get()?.n)
    const actualMeta = Number(db.prepare(`SELECT
      COALESCE((SELECT SUM(length(CAST(checkpoint AS BLOB))+128) FROM message_sync_accounts),0)+
      COALESCE((SELECT SUM(length(CAST(scope||id||event_id||item_key AS BLOB))+192) FROM message_sync_work),0)+
      COALESCE((SELECT SUM(length(CAST(scope||source_key||position AS BLOB))+128) FROM message_sync_sessions),0)+
      COALESCE((SELECT SUM(length(CAST(account||uid||source_key AS BLOB))+96) FROM message_sync_session_pts),0)+
      COALESCE((SELECT SUM(length(CAST(account||source_key AS BLOB))+64) FROM message_sync_acks),0) AS n`).get()?.n)
    const actualBodies = Number(db.prepare('SELECT COALESCE(SUM(length(CAST(payload AS BLOB))),0) AS n FROM contents c WHERE EXISTS(SELECT 1 FROM message_sync_work w WHERE w.scope=c.scope AND w.event_id=c.event_id)').get()?.n)
    expect(Number(db.prepare('SELECT bytes FROM cache_stats WHERE id=1').get()?.bytes)).toBe(actualContents + actualPages + actualMeta)
    expect(db.prepare('SELECT metadata,bodies FROM message_sync_stats WHERE id=1').get()).toEqual({ metadata: actualMeta, bodies: actualBodies })
  }
  try {
    expect(db.prepare("SELECT name FROM sqlite_master WHERE type='trigger'").all()).toEqual([])
    s.begin()
    const w1 = work('one', 1)
    const w2 = work('two', 2)
    s.page([session([w1, w2])])
    s.action('freeze')
    assertExact()
    s.page([session([body(w1), body(w2)])], false)
    s.action('finish')
    assertExact()
    s.execute({ action: 'ack', account: 'test:1', sourceKey: 'source:chat', through: 1 })
    assertExact()
    s.execute({ action: 'stage-account-anchor', account: 'test:1', epoch: s.plan.epoch, anchorHead: 10, rebuildBaseline: false })
    s.execute({ action: 'commit-account-diff', account: 'test:1', epoch: s.plan.epoch, expectedAccountPts: 10, expectedAccountPtsReady: true,
      page: { resetRequired: false, hasMore: false, nextAccountPts: 11, changes: [{ opType: 'membership_change', chatSessionUid: 'chat', relationUid: '', sequence: 0, action: '' }] },
      resolved: { chat: { scope: 'test:1:chat', sourceKey: 'source:chat' } }, workIds: {}, ticket: s.cache.reserve() })
    assertExact()

    // Duplicate work row pointing to the same (scope, event_id) deducts body bytes only when the LAST work row is deleted.
    db.exec('BEGIN IMMEDIATE')
    try {
      db.prepare(`INSERT INTO message_sync_work(account,uid,id,scope,event_id,item_key,revision,version,stored_revision,stored_version,state,sequence,unread,cycle,counted,done,pending,attempts,retry_at)
        VALUES ('test:1','chat','two-dup','test:1:chat','event:two','key:two',1,1,1,1,'available',2,1,1,1,1,0,0,0)`).run()
      accounting.recordWorkInserted('test:1:chat', 'two-dup', 'event:two', 'key:two')
      db.exec('COMMIT')
    } catch (err) { db.exec('ROLLBACK'); throw err }
    assertExact()
    db.exec('BEGIN IMMEDIATE')
    try {
      expect(accounting.deleteWorkItem('test:1', 'chat', 'two-dup')).toBe(1)
      db.exec('COMMIT')
    } catch (err) { db.exec('ROLLBACK'); throw err }
    assertExact()
    db.exec('BEGIN IMMEDIATE')
    try {
      expect(accounting.deleteWorkItem('test:1', 'chat', 'two')).toBe(1)
      db.exec('COMMIT')
    } catch (err) { db.exec('ROLLBACK'); throw err }
    assertExact()

    // Explicitly verify DELETE deductions on the 3 tables that previously lacked AFTER DELETE triggers.
    db.exec('BEGIN IMMEDIATE')
    try {
      expect(accounting.deleteSessionPts('test:1', 'chat')).toBe(1)
      expect(accounting.deleteAck('test:1', 'source:chat')).toBe(1)
      expect(accounting.deleteSession('test:1', 'chat')).toBe(1)
      expect(accounting.deleteAccount('test:1')).toBe(1)
      db.exec('COMMIT')
    } catch (err) { db.exec('ROLLBACK'); throw err }
    assertExact()
  } finally {
    accounting.clearStatements()
    db.close()
    s.close()
  }
})

it('rolls back first realtime ACK atomically on stats failure, counts retries once, and avoids full payload reads in upsertContent', () => {
  const s = setup()
  const db = new DatabaseSync(join(s.path, TIMELINE_CACHE_FILE))
  const accounting = new TimelineStorageAccounting(db)
  try {
    s.begin()
    const w = work('ack-msg', 5)
    s.page([session([w])])
    s.action('freeze')
    s.page([session([body(w)])], false)
    s.action('finish')

    const beforeCache = Number(db.prepare('SELECT bytes FROM cache_stats WHERE id=1').get()?.bytes)
    const beforeStats = db.prepare('SELECT metadata,bodies FROM message_sync_stats WHERE id=1').get()
    db.exec("CREATE TRIGGER fail_ack_stats BEFORE UPDATE ON message_sync_stats BEGIN SELECT RAISE(ABORT, 'ack-stats-failed'); END;")
    expect(() => s.execute({ action: 'ack', account: 'test:1', sourceKey: 'source:chat', through: 5 })).toThrow('ack-stats-failed')
    expect(db.prepare('SELECT * FROM message_sync_acks').all()).toEqual([])
    expect(Number(db.prepare('SELECT bytes FROM cache_stats WHERE id=1').get()?.bytes)).toBe(beforeCache)
    expect(db.prepare('SELECT metadata,bodies FROM message_sync_stats WHERE id=1').get()).toEqual(beforeStats)
    expect(Number(db.prepare("SELECT unread FROM message_sync_work WHERE id='ack-msg'").get()?.unread)).toBe(1)

    db.exec('DROP TRIGGER fail_ack_stats;')
    s.execute({ action: 'ack', account: 'test:1', sourceKey: 'source:chat', through: 5 })
    const afterFirstMeta = Number(db.prepare('SELECT metadata FROM message_sync_stats WHERE id=1').get()?.metadata)
    expect(Number(db.prepare("SELECT unread FROM message_sync_work WHERE id='ack-msg'").get()?.unread)).toBe(0)
    // Repeated ACK must not double-count metadata bytes.
    s.execute({ action: 'ack', account: 'test:1', sourceKey: 'source:chat', through: 5 })
    expect(Number(db.prepare('SELECT metadata FROM message_sync_stats WHERE id=1').get()?.metadata)).toBe(afterFirstMeta)

    // Verify upsertContent handles equal-length replacement, rejected stale write, and synced work bodies without fetching full payload text.
    const prepareSpy = vi.spyOn(db, 'prepare')
    try {
      db.exec('BEGIN IMMEDIATE')
      accounting.upsertContent('test:1:chat', 'event:ack-msg', 'messages', JSON.stringify({ eventId: 'event:ack-msg', source: 'messages', contentStatus: 'available', text: 'A'.repeat(200) }), 2, 100, true)
      accounting.upsertContent('test:1:chat', 'event:ack-msg', 'messages', JSON.stringify({ eventId: 'event:ack-msg', source: 'messages', contentStatus: 'available', text: 'B'.repeat(200) }), 2, 101, true)
      accounting.upsertContent('test:1:chat', 'event:ack-msg', 'messages', JSON.stringify({ eventId: 'event:ack-msg', source: 'messages', contentStatus: 'available', text: 'C'.repeat(500) }), 1, 50, true)
      db.exec('COMMIT')
      const selectedPayload = prepareSpy.mock.calls.some(([sql]) => /SELECT\s+payload\b/i.test(String(sql)))
      expect(selectedPayload).toBe(false)
    } finally {
      prepareSpy.mockRestore()
    }
    const actualBodies = Number(db.prepare('SELECT COALESCE(SUM(length(CAST(payload AS BLOB))),0) AS n FROM contents c WHERE EXISTS(SELECT 1 FROM message_sync_work w WHERE w.scope=c.scope AND w.event_id=c.event_id)').get()?.n)
    expect(Number(db.prepare('SELECT bodies FROM message_sync_stats WHERE id=1').get()?.bodies)).toBe(actualBodies)
  } finally {
    accounting.clearStatements()
    db.close()
    s.close()
  }
})
