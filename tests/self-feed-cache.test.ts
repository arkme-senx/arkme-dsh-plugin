import { DatabaseSync } from 'node:sqlite'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it, vi } from 'vitest'
import { ArkmeLocalDatabase } from '../src/local-database.js'
import { ArkmeStateStore } from '../src/state-store.js'
import { ArkmeService } from '../src/arkme-service.js'
import { ArkmePrivacyVisibilityService } from '../src/services/privacy-visibility.js'
import { RecordService } from '../src/services/record-service.js'
import { MediaService } from '../src/services/media-service.js'
import { ChatRealtimeService } from '../src/services/chat-realtime-service.js'
import type { ArkmeTimelineItem } from '../src/types.js'
import { SelfFeedCache } from '../src/self-feed-cache.js'

function item(itemUid: string, sendAtMillis: number): ArkmeTimelineItem {
  return { itemUid, sendAtMillis, textContent: itemUid, title: '', senderName: '我', isMe: true, status: 1, localState: 'synced' }
}

it('restores the authorized feed across restarts, including equal-time pages, and never mixes accounts or environments', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'Arkme self feed '))
  const path = join(dir, 'records.db')
  let db = new DatabaseSync(path)
  try {
    let cache = new SelfFeedCache(db)
    const head = [item('c', 8), item('b', 8)]
    const headTicket = cache.reserve('prod', 7)
    cache.commit('prod', 7, cache.reserve('prod', 7), { sendAtMillis: 8, itemUid: 'b' }, { items: [item('a', 8)], hasMore: false })
    cache.commit('prod', 7, headTicket, undefined, { items: head, hasMore: true, nextCursor: { sendAtMillis: 8, itemUid: 'b' } })
    db.close()
    db = new DatabaseSync(path)
    cache = new SelfFeedCache(db)
    expect(cache.hasHead('prod', 7)).toBe(true)
    expect(cache.read('prod', 7, undefined, 2).map(row => row.itemUid)).toEqual(['c', 'b'])
    expect(cache.read('prod', 7, { sendAtMillis: 8, itemUid: 'b' }, 2).map(row => row.itemUid)).toEqual(['a'])
    expect(cache.read('prod', 8, undefined, 2)).toEqual([])
    expect(cache.read('test', 7, undefined, 2)).toEqual([])
    // An authoritative empty page removes the previously cached range.
    cache.commit('prod', 7, cache.reserve('prod', 7), { sendAtMillis: 8, itemUid: 'b' }, { items: [], hasMore: false })
    expect(cache.read('prod', 7, undefined, 4).map(row => row.itemUid)).toEqual(['c', 'b'])
    const overlapping = cache.reserve('prod', 7)
    cache.commit('prod', 7, cache.reserve('prod', 7), undefined, { items: head, hasMore: false })
    cache.commit('prod', 7, overlapping, undefined, { items: [item('obsolete', 12)], hasMore: false })
    expect(cache.read('prod', 7, undefined, 4).map(row => row.itemUid)).toEqual(['c','b'])
    const stale = cache.reserve('prod', 7)
    cache.updateLocks('prod', 7, new Set(['b']))
    expect(cache.read('prod', 7, undefined, 4).map(row => row.itemUid)).toEqual(['c'])
    const otherAccount = cache.reserve('prod', 8)
    const otherEnv = cache.reserve('test', 7)
    cache.invalidate('prod', 7)
    cache.commit('prod', 8, otherAccount, undefined, { items: head, hasMore: false })
    cache.commit('test', 7, otherEnv, undefined, { items: head, hasMore: false })
    expect(cache.read('prod', 8, undefined, 1)[0]?.itemUid).toBe('c')
    expect(cache.read('test', 7, undefined, 1)[0]?.itemUid).toBe('c')
    expect(cache.hasHead('prod', 7)).toBe(false)
    cache.commit('prod', 7, stale, undefined, { items: head, hasMore: false })
    expect(cache.read('prod', 7, undefined, 4)).toEqual([])
  } finally { db.close(); await rm(dir, { recursive: true, force: true }) }
})

it.each([{ pages: 21, perPage: 100, bytes: 32 }, { pages: 6, perPage: 20, bytes: 96 * 1024 }])(
  'keeps the newest authorized page after row or byte pressure ($pages pages)', ({ pages, perPage, bytes }) => {
    const db = new DatabaseSync(':memory:')
    try {
      const cache = new SelfFeedCache(db)
      let before: { sendAtMillis: number; itemUid: string } | undefined
      let head = ''
      for (let p = 0; p < pages; p++) {
        const rows = Array.from({ length: perPage }, (_, index) => {
          const at = pages * perPage - p * perPage - index
          return { ...item(String(at), at), textContent: 'x'.repeat(bytes) }
        })
        if (!p) head = rows[0]!.itemUid
        const nextCursor = { sendAtMillis: rows.at(-1)!.sendAtMillis, itemUid: rows.at(-1)!.itemUid }
        expect(cache.commit('test', 7, cache.reserve('test', 7), before, { items: rows, hasMore: p < pages - 1, nextCursor })).toBe(true)
        before = nextCursor
      }
      const stats = db.prepare('SELECT count(*) AS n, sum(bytes) AS bytes FROM self_feed_rows').get()!
      expect(Number(stats.n)).toBeLessThanOrEqual(2000)
      expect(Number(stats.bytes)).toBeLessThanOrEqual(8 * 1024 * 1024)
      expect(cache.hasHead('test', 7)).toBe(true)
      expect(cache.read('test', 7, undefined, 1)[0]?.itemUid).toBe(head)
    } finally { db.close() }
  },
)

it('hides locked pending writes on cold open without suppressing delivery or other pending rows', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'self feed lock '))
  let db = new ArkmeLocalDatabase(dir, new ArkmeStateStore(dir))
  try {
    for (const [key, at] of [['shown', 1], ['locked', 2], ['deleted', 3], ['uncertain', 4]] as const) {
      await db.putPending(7, { recordUid: key, textContent: key, createdAtMillis: at, sendAtMillis: at, attempts: 0 })
    }
    db.selfFeed.updateLocks('prod', 7, new Set(['locked']))
    db.selfFeed.recordDeletions('prod', 7, [{ recordUid: 'deleted', result: 'deleted', version: 3 },
      { recordUid: 'uncertain', result: 'unknown', version: 2 }])
    db.close()
    db = new ArkmeLocalDatabase(dir, new ArkmeStateStore(dir))
    const source = { kind: 'send_to_self', sourceRef: 'self' }
    const remote = vi.fn()
    const service = Object.assign(Object.create(ArkmeService.prototype), {
      config: { environment: 'prod' }, stateStore: db, filesOwner: () => ({
        tasks: async () => ['shown','locked','deleted','uncertain'].map(recordUid => ({ recordUid, content: { textContent: recordUid } })),
        reconcile: async () => ({ recordUid: 'locked', content: {textContent:'不可见正文'} }),
      }),
      runtime: { stateStore: db, requireSession: async () => ({ userId: 7, refreshToken: 't' }) },
      source: { openSourceRef: async () => source, sourceItem: async () => source },
      record: { recordTimelineItem: (entry: { recordUid: string; sendAtMillis: number }) => item(entry.recordUid, entry.sendAtMillis) },
      chat: { readSource: remote },
    }) as ArkmeService
    const page = await service.readSource('self', { limit: 1, cursor: { unified: { mode: 'initial', cacheOnly: true } } })
    expect(page.items.map(row => row.itemUid)).toEqual(['shown'])
    expect(page.hasMore).toBe(false)
    expect((await service.fileSendTasks('self')).map(task => task.recordUid)).toEqual(['shown'])
    expect((await service.fileSendTasks()).map(task => task.recordUid)).toEqual(['shown'])
    await expect(service.fileSendReconcile('retained-task-ref')).rejects.toMatchObject({ code:'record-not-visible' })
    expect((await db.listPending(7)).map(entry => entry.recordUid)).toEqual(['shown','locked','deleted','uncertain'])
    const commit = (uid: string, version: number) => db.selfFeed.commit('prod', 7, db.selfFeed.reserve('prod', 7), undefined,
      { items: [{ ...item(uid, 3), recordVersion: version }], hasMore: false })
    expect(commit('deleted', 2)).toBe(false)
    expect(commit('uncertain', 2)).toBe(true)
    expect(commit('deleted', 4)).toBe(true)
    expect((await service.fileSendTasks()).map(task => task.recordUid)).toEqual(['shown','deleted','uncertain'])
    expect(remote).not.toHaveBeenCalled()
  } finally { db.close(); await rm(dir, { recursive: true, force: true }) }
})

it('keeps existing history after a local create but fences in-flight network output after a deletion or lock', async () => {
  const db = new DatabaseSync(':memory:')
  try {
    const cache = new SelfFeedCache(db)
    const source = { kind: 'send_to_self', sourceRef: 'self' }
    const requireSession = async () => ({ userId: 7, refreshToken: 't' })
    const runtime = { config: { environment: 'prod' }, stateStore: { selfFeed: cache, listPending: async () => [] }, requireSession,
      sessionStore: { read: requireSession }, invalidateKey() {}, requestScope: () => 'prod:7' }
    const changed = Object.assign(Object.create(ChatRealtimeService.prototype), {
      runtime, source: { invalidateSourceListCache() {} }, emitChatClientEvent() {}, nextChatClientRevision: () => 1,
      projectionReader: { invalidateSelfFeed: (uid: number, ids?: readonly string[]) => cache.invalidate('prod', uid, ids) },
    }) as ChatRealtimeService
    const read = vi.fn()
    const service = Object.assign(Object.create(ArkmeService.prototype), {
      config: runtime.config, runtime, messageSync: { preferConversation() {} }, privacy: { knownLocks: () => undefined },
      source: { openSourceRef: async () => source, sourceItem: async () => source },
      chat: { readSource: read }, withSelfRoleSnapshots: async (page: unknown) => page,
    }) as ArkmeService
    const rows = [item('a', 9), item('b', 8)]
    read.mockResolvedValueOnce({ source, items: rows, hasMore: false })
    await service.readSource('self')
    await changed.invalidateRecordProjection({ contentOnly: true })
    expect((await service.readSource('self', {cursor:{unified:{mode:'initial',cacheOnly:true}}})).items.map(row => row.itemUid)).toEqual(['a','b'])
    for (const kind of ['deleted', 'locked']) {
      const started = Promise.withResolvers<void>(), finish = Promise.withResolvers<unknown>()
      read.mockImplementationOnce(() => { started.resolve(); return finish.promise })
      read.mockResolvedValueOnce({ source, items: [item('a', 9)], hasMore: false })
      const pending = service.readSource('self')
      await started.promise
      if (kind === 'deleted') await changed.invalidateRecordProjection({ recordUids: ['b'] })
      else cache.updateLocks('prod', 7, new Set(['b']))
      finish.resolve({ source, items: rows, hasMore: false })
      const recovered = await pending
      expect(recovered.items.map(row => row.itemUid)).toEqual(['a'])
      expect(cache.read('prod', 7, undefined, 10).map(row => row.itemUid)).toEqual(['a'])
    }
    cache.updateLocks('prod', 7, new Set(['b']))
    read.mockResolvedValue({ source, items: rows, hasMore: false })
    await expect(service.readSource('self')).rejects.toSatisfy((error: { code?: string; message?: string }) =>
      error.code === 'self-feed-read-stale' && !String(error.message ?? '').includes('隐私状态'))
    expect(cache.read('prod', 7, undefined, 10).map(row => row.itemUid)).toEqual(['a'])
  } finally { db.close() }
})

it('retains prior privacy evidence when a snapshot contains an unidentified UID, and honors every identified locked UID', async () => {
  const db = new DatabaseSync(':memory:')
  try {
    const cache = new SelfFeedCache(db)
    cache.updateLocks('prod', 7, new Set(['old']))
    const read = vi.fn().mockResolvedValueOnce({ items: [{}], has_more: false })
      .mockResolvedValueOnce({items: [{record_uid: 'new'}], has_more: false})
    const privacy = new ArkmePrivacyVisibilityService({ config: {environment:'prod'}, stateStore: {selfFeed:cache}, authenticatedPost:read } as never)
    const account = {userId:7, refreshToken:'test'}
    await expect(privacy.lockedRecordUids(account)).rejects.toMatchObject({code:'privacy-visibility-snapshot-invalid'})
    expect(cache.hiddenLocalSubset('prod', 7, ['old'])).toEqual(new Set(['old']))
    await expect(privacy.lockedRecordUids(account)).resolves.toEqual(new Set(['new']))
    expect(cache.hiddenLocalSubset('prod', 7, ['old','new'])).toEqual(new Set(['new']))
  } finally { db.close() }
})

it('reopens an accepted record-only create before Home catches up, without restoring a deleted, locked, or DSH record', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'self feed receipt '))
  let db = new ArkmeLocalDatabase(dir, new ArkmeStateStore(dir))
  try {
    const account = { userId: 7, refreshToken: 't' }
    const runtime = { config: { environment: 'prod' }, stateStore: db, requireSession: async () => account,
      authenticatedPost: vi.fn(async (_path: string, body: {record_uid: string}) => ({ record_uid:body.record_uid, status:1 })) }
    const media = new MediaService(runtime as never, {} as never, {} as never, { recordUid: () => '' })
    const service = new RecordService(runtime as never, media, {} as never)
    const oldRead = db.selfFeed.reserve('prod', 7)
    db.selfFeed.updateLocks('prod',7,new Set(['locked']))
    db.selfFeed.recordDeletions('prod',7,[{recordUid:'deleted',version:2,result:'deleted'}])
    const body = {send_at:100, text_content:'刚刚发出的正文',template_kind:1}
    await db.putPending(7, {recordUid:'mine',textContent:body.text_content,createdAtMillis:100,sendAtMillis:100,attempts:0})
    for (const record_uid of ['mine','locked','deleted']) {
      await service.createPersonalRecord('/api/v1/records/create', {...body,record_uid})
    }
    await db.markSynced(7,'mine',1)
    await service.createPersonalRecord('/api/v1/records/dsh-agent-input/create', {...body, record_uid:'dsh'})
    db.selfFeed.commit('prod',7,oldRead,undefined,{items:[],hasMore:false})
    db.close()
    db = new ArkmeLocalDatabase(dir, new ArkmeStateStore(dir))
    expect(await db.listPending(7)).toEqual([])
    expect(db.selfFeed.read('prod',7,undefined,20)).toMatchObject([{itemUid:'mine', textContent:body.text_content,
      awaitingTimelineProjection:true, localState:'synced'}])
    db.selfFeed.commit('prod',7,db.selfFeed.reserve('prod',7),undefined,{items:[{...item('mine',100),textContent:'正式正文'}],hasMore:false})
    expect(db.selfFeed.read('prod',7,undefined,20)).toEqual([{...item('mine',100),textContent:'正式正文'}])
  } finally { db.close(); await rm(dir, {recursive:true,force:true}) }
})

it('bounds old deletions while retaining unresolved or still-present send evidence from both owners', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'self feed prune '))
  const db = new ArkmeLocalDatabase(dir, new ArkmeStateStore(dir))
  try {
    const account = 7, env = 'test'
    const ids = Array.from({length:2010}, (_, i) => String(i))
    await db.putPending(account, {recordUid:'0',createdAtMillis:1,sendAtMillis:1,textContent:'待确认',attempts:0})
    db.selfFeed.recordDeletions(env,account,ids.map(recordUid => ({recordUid,version:2,result:'deleted'})))
    expect(db.selfFeed.needsDeletionTrim(env,account)).toBe(true)
    db.selfFeed.trimDeletions(env,account,['1'])
    const hidden = db.selfFeed.hiddenLocalSubset(env,account,ids)
    expect(hidden.size).toBe(2002)
    expect([...hidden].filter(uid => Number(uid)<10).sort()).toEqual(['0','1'])
    await db.markSynced(account,'0',1)
    db.selfFeed.trimDeletions(env,account,[])
    expect(db.selfFeed.hiddenLocalSubset(env,account,ids).size).toBe(2000)
    expect(db.selfFeed.needsDeletionTrim(env,account)).toBe(false)
  } finally {db.close();await rm(dir,{recursive:true,force:true})}
})

it('preserves a concurrent receipt for a different UID while suppressing the one affected by an edit or removal', () => {
  const db = new DatabaseSync(':memory:')
  try {
    const cache = new SelfFeedCache(db)
    const mine = cache.reserve('prod',7,'mine'), changed = cache.reserve('prod',7,'changed')
    for (let i = 0; i < 140; i++) cache.reserve('test',9)
    cache.invalidate('prod',7,['changed'])
    cache.acknowledge('prod',7,mine,item('mine',4))
    cache.acknowledge('prod',7,changed,item('changed',3))
    expect(cache.read('prod',7,undefined,10).map(row=>row.itemUid)).toEqual(['mine'])
    const all = cache.reserve('prod',7,'other')
    cache.invalidate('prod',7)
    cache.acknowledge('prod',7,all,item('other',5))
    expect(cache.read('prod',7,undefined,10)).toEqual([])
  } finally { db.close() }
})
