import { reactionPreview } from '../src/client/reaction-preview-store.js'
import { describe, it, expect, vi } from 'vitest'
import { ReactionNotifications } from '../src/client/reaction-notifications.js'
import type { ReactionNotification } from '../src/reaction-contract.js'
const item: ReactionNotification = { id:'a'.repeat(64), revision:1, actorUserId:2, sourceKey:'chat', itemUid:'old', recordOwnerUserId:1, sendAtMillis:1, text:'hello', selections:[{ key:'b'.repeat(64), expression:{text:'收到'}, at:1 }] }
const page = (items: ReactionNotification[]) => ({items,has_more:false,after_id:''})
describe('reaction notification ownership', () => {
 it('keeps history highlighting separate from notification read state and clears it on account switch', async () => {
  vi.useFakeTimers()
  const store = new ReactionNotifications(async () => page([item]))
  const release = store.acquire('test:1')
  try {
   await store.refresh(); store.beginViewing('chat', 'old')
   store.beginHistoryViewing('test:1', 'chat', 'old', 'exact-expression')
   expect(store.canAcknowledge('test:1', item)).toBe(false)
   expect(store.highlights('test:1', 'chat', 'old')).toBeUndefined()
   store.startHighlights('test:1', 'chat', 'old')
   expect(store.highlights('test:1', 'chat', 'old')?.expressionIdentity).toBe('exact-expression')
   expect(store.forSource('test:1', 'chat')).toEqual([item])
   vi.advanceTimersByTime(2300)
   expect(store.highlights('test:1', 'chat', 'old')).toBeUndefined()
   store.beginHistoryViewing('test:1', undefined, 'self', 'exact-expression')
   const other = store.acquire('test:2')
   expect(store.hasHistoryHighlight('test:2', undefined, 'self')).toBe(false)
   other()
  } finally { release(); vi.useRealTimers() }
 })
 it('recovers unread after a network failure and reopening, without resurrecting server-acknowledged rows', async () => {
  let online=true, unread=true
  const transport=vi.fn(async (request:any)=>{if(!online)throw Error('offline');if(request.action==='notifications')return page(unread?[item]:[]);unread=false;return {ok:true}})
  const first=new ReactionNotifications(transport);const close=first.acquire('test:1')
  await first.refresh();online=false;await first.refresh()
  expect(first.error).toBe('offline');expect(transport.mock.calls.every(([r])=>r.action==='notifications')).toBe(true)
  online=true;await first.refresh();expect(first.forSource('test:1','chat')).toEqual([item]);close()
  const reopened=new ReactionNotifications(transport);const release=reopened.acquire('test:1')
  await reopened.refresh();expect(reopened.forSource('test:1','chat')).toEqual([item]);await reopened.seen('test:1',[item]);release()
  const last=new ReactionNotifications(transport);const end=last.acquire('test:1');await last.refresh();expect(last.forSource('test:1','chat')).toEqual([]);end()
 })

 it('keeps the other message available after viewing one, and clears only the last viewed reminder', async () => {
  const other: ReactionNotification = {...item,id:'c'.repeat(64),itemUid:'another',selections:[{...item.selections[0]!,at:2}]}
  const store=new ReactionNotifications(async request=>request.action==='notifications'?page([item,other]):{ok:true})
  const release=store.acquire('test:1')
  try {
   await store.refresh()
   await store.seen('test:1',[other])
   expect(store.forSource('test:1','chat')).toEqual([item])
   await store.refresh()
   expect(store.forSource('test:1','chat')).toEqual([item])
   await store.seen('test:1',[item])
   expect(store.forSource('test:1','chat')).toEqual([])
  } finally { release() }
 })

 it('does not read on acquire or query; acknowledges exact displayed revision only', async () => {
  const transport=vi.fn(async request => request.action==='notifications' ? page([item]) : {ok:true})
  const store=new ReactionNotifications(transport);const release=store.acquire('test:1');await store.refresh()
  expect(store.forSource('test:1','chat')).toEqual([item]);expect(transport.mock.calls.every(([r])=>r.action==='notifications')).toBe(true)
  await store.seen('test:other',[item]);expect(transport).toHaveBeenCalledTimes(1)
  await store.seen('test:1',[item]);expect(transport.mock.calls.at(-1)?.[0]).toMatchObject({action:'notifications-read',items:[{id:item.id,revision:1}]})
  await store.refresh();expect(store.forSource('test:1','chat')).toEqual([])
  release()
 })
 it('keeps later revisions and unread on failed acknowledgement',async()=>{
  let current=item;let fail=true
  const store=new ReactionNotifications(async request=>{if(request.action==='notifications')return page([current]);if(fail)throw Error('offline');return {ok:true}})
  const release=store.acquire('test:1');await store.refresh();await store.seen('test:1',[item]);expect(store.forSource('test:1','chat')).toEqual([item])
  fail=false;current={...item,revision:2};await store.refresh();await store.seen('test:1',[item]);expect(store.forSource('test:1','chat')[0]?.revision).toBe(2);release()
 })
 it('releases requests on account switch and can reacquire same account',async()=>{
  let resolve!:(value:unknown)=>void
  const transport=vi.fn((_request,signal)=>new Promise(r=>{resolve=r;signal.addEventListener('abort',()=>r(page([])))}))
  const store=new ReactionNotifications(transport);store.acquire('test:1');const pending=store.refresh();const release=store.acquire('test:2');resolve(page([item]));await pending
  expect(store.forSource('test:1','chat')).toEqual([]);expect(store.forSource('test:2','chat')).toEqual([]);release()
 })
})


it('prepares changed message reactions before exposing orange previews and does not repeat unchanged work', async () => {
 let finish!: () => void
 const warm = vi.spyOn(reactionPreview, 'prepareNotifications').mockImplementation(() => new Promise<void>(resolve => { finish = resolve }))
 const store = new ReactionNotifications(async () => page([item]))
 const release = store.acquire('test:1')
 try {
   const reading = store.refresh()
   await Promise.resolve(); await Promise.resolve()
   expect(warm).toHaveBeenCalledTimes(1)
   expect(store.forSource('test:1', 'chat')).toEqual([])
   finish(); await reading
   expect(store.forSource('test:1', 'chat')).toEqual([item])
   await store.refresh()
   expect(warm).toHaveBeenCalledTimes(1)
 } finally { release(); warm.mockRestore() }
})

it('does not restore a reminder acknowledged while its reaction refresh is finishing', async () => {
 let finish!: () => void
 const warm = vi.spyOn(reactionPreview, 'prepareNotifications').mockImplementation(() => new Promise<void>(resolve => { finish = resolve }))
 const store = new ReactionNotifications(async request => request.action === 'notifications' ? page([item]) : { ok: true })
 const release = store.acquire('test:1')
 try {
   const reading = store.refresh()
   await Promise.resolve(); await Promise.resolve()
   await store.seen('test:1', [item])
   finish(); await reading
   expect(store.forSource('test:1', 'chat')).toEqual([])
 } finally { release(); warm.mockRestore() }
})


it('requires explicit opening and never treats later reaction revisions as already viewed', async () => {
 let current = item
 const store = new ReactionNotifications(async request => request.action === 'notifications' ? page([current]) : { ok: true })
 const release = store.acquire('test:1')
 try {
  await store.refresh(); expect(store.canAcknowledge('test:1', item)).toBe(false)
  store.beginViewing(item.sourceKey, item.itemUid)
  expect(store.canAcknowledge('test:1', item)).toBe(true)
  current = { ...item, revision: 2 }; await store.refresh()
  expect(store.canAcknowledge('test:1', current)).toBe(false)
  expect(store.canAcknowledge('test:other', item)).toBe(false)
  store.beginViewing('another-chat', 'another-message')
  expect(store.canAcknowledge('test:1', item)).toBe(false)
 } finally { release() }
})


it('opens all actors on the clicked message while preserving later arrivals and other messages', async () => {
 const second = { ...item, id: 'second', actorUserId: 3 }
 const other = { ...item, id: 'other', itemUid: 'other-message' }
 const later = { ...item, id: 'later', actorUserId: 4 }
 let rows = [item, second, other]
 const store = new ReactionNotifications(async request => request.action === 'notifications' ? page(rows) : { ok: true })
 const release = store.acquire('test:1')
 try {
  await store.refresh(); store.beginViewing(item.sourceKey, item.itemUid)
  expect(store.canAcknowledge('test:1', item)).toBe(true)
  expect(store.canAcknowledge('test:1', second)).toBe(true)
  expect(store.canAcknowledge('test:1', other)).toBe(false)
  const updated = { ...item, revision: 2 }
  rows = [updated, second, other, later]; await store.refresh()
  expect(store.canAcknowledge('test:1', updated)).toBe(false)
  expect(store.canAcknowledge('test:1', later)).toBe(false)
  await store.seen('test:1', [item, second])
  expect(store.forSource('test:1', item.sourceKey).map(row => row.id)).toEqual([updated.id, other.id, later.id])
 } finally { release() }
})


it('retains the clicked highlight after acknowledgement, expires it after 2.3 seconds and excludes later arrivals', async () => {
 vi.useFakeTimers()
 let current = item
 const store = new ReactionNotifications(async request => request.action === 'notifications' ? page([current]) : { ok: true })
 const release = store.acquire('test:1')
 try {
  await store.refresh(); store.beginViewing(item.sourceKey, item.itemUid)
  expect(store.highlights('test:1', item.sourceKey, item.itemUid)).toBeUndefined()
  store.startHighlights('test:1', item.sourceKey, item.itemUid)
  await store.seen('test:1', [item])
  expect(store.highlights('test:1', item.sourceKey, item.itemUid)?.rows).toEqual([item])
  current = { ...item, revision: 2 }; await store.refresh()
  expect(store.highlights('test:1', item.sourceKey, item.itemUid)?.rows[0]?.revision).toBe(1)
  await vi.advanceTimersByTimeAsync(2299)
  expect(store.highlights('test:1', item.sourceKey, item.itemUid)).toBeDefined()
  await vi.advanceTimersByTimeAsync(1)
  expect(store.highlights('test:1', item.sourceKey, item.itemUid)).toBeUndefined()
 } finally { release(); vi.useRealTimers() }
})

it('retains read notifications through refresh, recreation and later additions', async () => {
 let current = { ...item, unread: true }
 const transport = vi.fn(async (request: any) => {
  if (request.action === 'notifications') return page(request.include_read || current.unread ? [current] : [])
  if (request.items[0].revision >= current.revision) current = { ...current, unread: false }
  return { ok: true }
 })
 const store = new ReactionNotifications(transport), release = store.acquireHistory('test:1')
 try {
  await store.refreshHistory(); await store.refresh()
  await store.seen('test:1', [current])
  expect(store.forHistory('test:1')).toEqual([{ ...item, unread: false }])
  expect(store.forSource('test:1', 'chat')).toEqual([])
  await store.refreshHistory()
  expect(store.forHistory('test:1')[0]?.unread).toBe(false)
  const reopened = new ReactionNotifications(transport), close = reopened.acquireHistory('test:1')
  try { await reopened.refreshHistory(); expect(reopened.forHistory('test:1')[0]?.unread).toBe(false) } finally { close() }
  current = { ...current, revision: 2, unread: true }
  await store.refreshHistory(); await store.seen('test:1', [item])
  expect(store.forHistory('test:1')[0]).toMatchObject({ revision: 2, unread: true })
 } finally { release() }
})

it('retains notification history on query failure and rejects cyclic cursors', async () => {
 let fail = false, cycle = false
 const store = new ReactionNotifications(async request => {
  if (fail) throw Error('offline')
  return cycle ? { ...page([item]), has_more: true, after_id: 'loop' } : page([item])
 })
 const release = store.acquireHistory('test:1')
 try {
  await store.refreshHistory(); fail = true; await store.refreshHistory()
  expect(store.forHistory('test:1')).toEqual([item]); expect(store.historyError).not.toBe('')
  fail = false; cycle = true; await store.refreshHistory()
  expect(store.forHistory('test:1')).toEqual([item]); expect(store.historyError).not.toBe('')
 } finally { release() }
})

it('does not resurrect read markers from an in-flight history scan after more than 200 acknowledgements', async () => {
 const rows = Array.from({ length: 251 }, (_, i) => ({ ...item, id: i.toString(16).padStart(64, '0'), unread: true }))
 let hold = false, resume!: () => void, started!: () => void
 const entered = new Promise<void>(resolve => { started = resolve })
 const gate = new Promise<void>(resolve => { resume = resolve })
 const transport = async (request: any) => {
  if (request.action === 'notifications-read') {
   for (const ack of request.items) { const row = rows.find(row => row.id === ack.id)!; row.unread = false }
   return { ok: true }
  }
  const offset = request.after_id ? rows.findIndex(row => row.id === request.after_id) + 1 : 0
  const selected = rows.slice(offset, offset + 50).map(row => ({ ...row }))
  if (hold && request.include_read && !request.after_id) { hold = false; started(); await gate }
  return { items: selected, has_more: offset + 50 < rows.length, after_id: offset + 50 < rows.length ? selected.at(-1)!.id : '' }
 }
 const store = new ReactionNotifications(transport), release = store.acquire('test:1')
 try {
  await store.refreshHistory(); hold = true
  const pending = store.refreshHistory(); await entered
  for (let offset = 0; offset < rows.length; offset += 50) await store.seen('test:1', rows.slice(offset, offset + 50))
  resume(); await pending
  expect(store.forHistory('test:1')).toHaveLength(251)
  expect(store.forHistory('test:1').every(row => row.unread === false)).toBe(true)
 } finally { resume?.(); release() }
})

it('chunks bulk acknowledgements into 50-item batches, hides optimistically, and rolls back only failed batches', async () => {
 const rows = Array.from({ length: 125 }, (_, i) => ({
  ...item,
  id: (i + 1).toString(16).padStart(64, '0'),
  itemUid: `m-${i}`,
 }))
 const readSizes: number[] = []
 let failBatchIndex = -1
 let batchCall = 0
 const transport = vi.fn(async (request: any) => {
  if (request.action === 'notifications') {
   const offset = request.after_id ? rows.findIndex(row => row.id === request.after_id) + 1 : 0
   const slice = rows.slice(offset, offset + 50)
   return { items: slice, has_more: offset + 50 < rows.length, after_id: offset + 50 < rows.length ? slice.at(-1)!.id : '' }
  }
  readSizes.push(request.items.length)
  if (batchCall++ === failBatchIndex) throw new Error('batch-2-failed')
  return { ok: true }
 })
 const store = new ReactionNotifications(transport)
 const release = store.acquire('test:1')
 try {
  await store.refresh()
  expect(store.forAccount('test:1')).toHaveLength(125)
  failBatchIndex = 1
  const pending = store.seen('test:1', rows)
  // Optimistically hidden before transport settles.
  expect(store.forAccount('test:1')).toHaveLength(0)
  const partial = await pending
  expect(readSizes).toEqual([50, 50])
  expect(partial).toEqual({ acknowledged: 50, failed: 75, error: 'batch-2-failed' })
  // First 50 stay cleared; remaining 75 roll back cleanly.
  expect(store.forAccount('test:1')).toHaveLength(75)
  expect(store.forAccount('test:1')[0]?.id).toBe(rows[50]!.id)

  failBatchIndex = -1
  const retry = await store.seen('test:1', store.forAccount('test:1'))
  expect(readSizes).toEqual([50, 50, 50, 25])
  expect(retry).toEqual({ acknowledged: 75, failed: 0 })
  expect(store.forAccount('test:1')).toHaveLength(0)
 } finally { release() }
})

it('triggers one coalesced refresh after bulk ack when hasMore is true so remaining reminders enter', async () => {
 let serverRows = Array.from({ length: 210 }, (_, i) => ({
  ...item,
  id: (i + 1).toString(16).padStart(64, '0'),
  itemUid: `more-${i}`,
 }))
 const transport = vi.fn(async (request: any) => {
  if (request.action === 'notifications') {
   const offset = request.after_id ? serverRows.findIndex(row => row.id === request.after_id) + 1 : 0
   const slice = serverRows.slice(offset, offset + 50)
   return { items: slice, has_more: offset + 50 < serverRows.length, after_id: offset + 50 < serverRows.length ? slice.at(-1)!.id : '' }
  }
  const ackIds = new Set(request.items.map((x: { id: string }) => x.id))
  serverRows = serverRows.filter(row => !ackIds.has(row.id))
  return { ok: true }
 })
 const store = new ReactionNotifications(transport)
 const release = store.acquire('test:1')
 try {
  await store.refresh()
  expect(store.forAccount('test:1')).toHaveLength(200)
  expect(store.hasMoreForScope('test:1')).toBe(true)
  const result = await store.seen('test:1', store.forAccount('test:1'))
  expect(result).toEqual({ acknowledged: 200, failed: 0 })
  await Promise.resolve(); await Promise.resolve(); await Promise.resolve()
  expect(store.forAccount('test:1')).toHaveLength(10)
  expect(store.hasMoreForScope('test:1')).toBe(false)
 } finally { release() }
})

it('backs off unchanged foreground polls (2s -> 5s -> 15s -> 30s) and resets on visibility restore', async () => {
 vi.useFakeTimers()
 const doc = Object.assign(new EventTarget(), { hidden: false })
 vi.stubGlobal('document', doc)
 const transport = vi.fn(async () => page([item]))
 const store = new ReactionNotifications(transport)
 const release = store.acquire('test:1')
 try {
  // Initial visibility-triggered refresh runs immediately (changed: [] -> [item], stays at 2s).
  await vi.advanceTimersByTimeAsync(0)
  expect(transport).toHaveBeenCalledTimes(1)

  // 2s later: poll #2 unchanged -> steps to 5s.
  await vi.advanceTimersByTimeAsync(2_000)
  expect(transport).toHaveBeenCalledTimes(2)

  // 4.9s later: must not poll yet; at 5s poll #3 unchanged -> steps to 15s.
  await vi.advanceTimersByTimeAsync(4_999)
  expect(transport).toHaveBeenCalledTimes(2)
  await vi.advanceTimersByTimeAsync(1)
  expect(transport).toHaveBeenCalledTimes(3)

  // 14.9s later: no poll; at 15s poll #4 unchanged -> steps to 30s.
  await vi.advanceTimersByTimeAsync(14_999)
  expect(transport).toHaveBeenCalledTimes(3)
  await vi.advanceTimersByTimeAsync(1)
  expect(transport).toHaveBeenCalledTimes(4)

  // 29.9s later: no poll; at 30s poll #5 runs.
  await vi.advanceTimersByTimeAsync(29_999)
  expect(transport).toHaveBeenCalledTimes(4)
  await vi.advanceTimersByTimeAsync(1)
  expect(transport).toHaveBeenCalledTimes(5)

  // Hidden pauses polling completely.
  doc.hidden = true
  doc.dispatchEvent(new Event('visibilitychange'))
  await vi.advanceTimersByTimeAsync(120_000)
  expect(transport).toHaveBeenCalledTimes(5)

  // Becoming visible polls immediately and resets cadence back to 2s.
  doc.hidden = false
  doc.dispatchEvent(new Event('visibilitychange'))
  await vi.advanceTimersByTimeAsync(0)
  expect(transport).toHaveBeenCalledTimes(6)
 } finally {
  release()
  vi.unstubAllGlobals()
  vi.useRealTimers()
 }
})

it('restores an optimistically hidden item immediately on ack failure even if refresh completed while ack was in flight', async () => {
 let rejectAck!: (error: Error) => void
 const transport = vi.fn(async (request: any) => {
  if (request.action === 'notifications') return page([item])
  return await new Promise((_resolve, reject) => { rejectAck = reject })
 })
 const store = new ReactionNotifications(transport)
 const release = store.acquire('test:1')
 try {
  await store.refresh()
  expect(store.forSource('test:1', 'chat')).toEqual([item])
  const pendingAck = store.seen('test:1', [item])
  expect(store.forSource('test:1', 'chat')).toEqual([])
  // A foreground refresh arrives while notifications-read is still in flight.
  await store.refresh()
  expect(store.forSource('test:1', 'chat')).toEqual([])
  // When notifications-read fails, the item must reappear immediately without waiting for the next poll.
  rejectAck(new Error('timeout'))
  const result = await pendingAck
  expect(result).toEqual({ acknowledged: 0, failed: 1, error: 'timeout' })
  expect(store.forSource('test:1', 'chat')).toEqual([item])
 } finally { release() }
})
