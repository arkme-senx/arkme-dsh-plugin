import { expect, it } from 'vitest'
import { TimelineCacheWorker } from '../src/timeline-cache-port.js'
const fixture = (source: string) => new URL(`data:text/javascript,${encodeURIComponent(`import { parentPort } from 'node:worker_threads'; ${source}`)}`)
it('bounds admission and isolates a worker failure from subsequent callers', async () => {
  const worker = new TimelineCacheWorker('unused', fixture("parentPort.on('message', ({id}) => setTimeout(() => parentPort.postMessage({id,value:17}), 30));"))
  try {
    const requests = Array.from({ length: 32 }, () => worker.call<number>({ kind: 'reserve' }))
    await expect(worker.call({ kind: 'reserve' })).rejects.toThrow('unavailable')
    expect(worker.isClosed).toBe(false)
    expect(await Promise.all(requests)).toEqual(Array(32).fill(17))
    expect(await worker.call({ kind: 'reserve' })).toBe(17)
  } finally { worker.close() }
  const broken = new TimelineCacheWorker('unused', fixture("parentPort.on('message', () => { throw new Error('private disk detail'); });"))
  await expect(broken.call({ kind: 'reserve' })).rejects.toThrow('Timeline storage unavailable')
  expect(broken.isClosed).toBe(true)
  await expect(broken.call({ kind: 'reserve' })).rejects.toThrow('Timeline storage unavailable')
  broken.close()
})
it('rejects oversized writes before cloning them into the worker', async () => {
  const worker = new TimelineCacheWorker('unused', fixture("parentPort.on('message', ({id}) => parentPort.postMessage({id}));"))
  try {
    await expect(worker.call({ kind: 'sync', command: { action: 'begin', account: 'x'.repeat(3 * 1024 * 1024) } })).rejects.toThrow('unavailable')
    await expect(worker.call({ kind: 'write', scope: 'scope', request: 'page', options: {},
      page: { source: {}, items: [], hasMore: false, large: 'x'.repeat(3 * 1024 * 1024) } as never })).rejects.toThrow('unavailable')
    await expect(worker.call({ kind: 'write', scope: 'scope', request: 'page',
      options: { refreshTokens: Array.from({ length: 500 }, () => 'x'.repeat(32768)) },
      page: { source: {}, items: [], hasMore: false } as never })).rejects.toThrow('unavailable')
  } finally { worker.close() }
})

it('keeps cold initialization recoverable after an individual caller deadline without releasing queued admission', async () => {
  const worker = new TimelineCacheWorker('unused', fixture("const queued=[];let ready=false;parentPort.on('message',m=>{if(ready)parentPort.postMessage({id:m.id,value:17});else queued.push(m)});setTimeout(()=>{ready=true;parentPort.postMessage({ready:true});for(const m of queued)parentPort.postMessage({id:m.id,value:17})},5300);"))
  try {
    await expect(worker.call({kind:'reserve'})).rejects.toThrow('unavailable')
    await expect(worker.call({kind:'reserve'})).resolves.toBe(17)
    await expect(worker.call({kind:'reserve'})).resolves.toBe(17)
  } finally {worker.close()}
},10000)

it('drains full foreground queue and shutdown flush commands in FIFO order before close (R9-001)', async () => {
  const worker = new TimelineCacheWorker('unused', fixture("const seen=[];parentPort.on('message', ({id, command}) => { seen.push(command.kind); const snapshot = command.kind === 'deny-scope' ? [...seen] : undefined; setTimeout(() => { parentPort.postMessage({id, value: snapshot ?? seen.length}); if (command.kind === 'close') parentPort.close(); }, 15); });"))
  const foreground = Array.from({ length: 32 }, () => worker.call<number>({ kind: 'reserve' }))
  await expect(worker.call({ kind: 'reserve' })).rejects.toThrow('unavailable')
  const flushed = worker.flushOnClose<string[]>({ kind: 'deny-scope', scope: 's1', ticket: 5 })
  expect(worker.isClosed).toBe(true)
  await expect(worker.call({ kind: 'reserve' })).rejects.toThrow('unavailable')
  worker.close()
  expect(await Promise.all(foreground)).toHaveLength(32)
  const seenAtFlush = await flushed
  expect(seenAtFlush).toHaveLength(33)
  expect(seenAtFlush.slice(0, 32).every(kind => kind === 'reserve')).toBe(true)
  expect(seenAtFlush[32]).toBe('deny-scope')
})
