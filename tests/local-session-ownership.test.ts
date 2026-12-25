import { mkdtempSync, rmSync } from 'node:fs'
import { createServer } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { expect, it } from 'vitest'
import { LocalSessionOwnership } from '../src/local-session-ownership.js'

async function getUnusedPort(): Promise<number> {
  const server = createServer()
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve))
  const port = (server.address() as { port: number }).port
  await new Promise<void>(resolve => server.close(() => resolve()))
  return port
}

it('serializes two connections, retains identity, rejects stale owners and isolates accounts', () => {
  const root = mkdtempSync(join(tmpdir(), 'arkme takeover '))
  const scope = { environment: 'test' as const, accountId: '3016' }
  const a = new LocalSessionOwnership(root, scope)
  const b = new LocalSessionOwnership(root, scope)
  try {
    const initial = b.register('session-1', 'B')
    const prepared = b.prepare(initial, 'A')
    expect(() => a.prepare(initial, 'C')).toThrow('执行权已改变')
    expect(() => a.acquired(prepared, 'A')).toThrow('执行权已改变')
    const released = b.released(prepared)
    const active = a.acquired(released, 'A')
    expect(active).toMatchObject({ owner: 'A', epoch: 2, conversationRef: initial.conversationRef, phase: 'active' })
    expect(b.read('session-1')).toEqual(active)
    expect(() => b.recovered(initial, 'B')).toThrow('执行权已改变')
    expect(() => b.released(prepared)).toThrow('执行权已改变')
    const back = a.prepare(active, 'B')
    a.cancel(back)
    expect(b.read('session-1')).toMatchObject({ owner: 'A', epoch: 2, phase: 'active', transfer: null, target: null })
    expect(() => new LocalSessionOwnership(root, { ...scope, accountId: '3017' })).toThrow('其他账号或环境')
    expect(() => new LocalSessionOwnership(root, { ...scope, environment: 'prod' })).toThrow('其他账号或环境')
    expect(() => a.read('../../session')).toThrow('引用无效')
    expect(() => a.assertScope({ ...scope, accountId: '3017' })).toThrow('其他账号或环境')
  } finally { a.close(); b.close(); rmSync(root, { recursive: true }) }
})

it('enables WAL with busy_timeout and reclaims dead peers at the 256 limit without evicting live peers', async () => {
  const root = mkdtempSync(join(tmpdir(), 'arkme-peers-wal-'))
  const scope = { environment: 'test' as const, accountId: '3016' }
  const store = new LocalSessionOwnership(root, scope)
  const liveServer = createServer()
  await new Promise<void>(resolve => liveServer.listen(0, '127.0.0.1', resolve))
  const livePort = (liveServer.address() as { port: number }).port
  const deadPort = await getUnusedPort()
  const inspectDb = new DatabaseSync(join(root, 'ownership.sqlite'))
  try {
    expect((inspectDb.prepare('PRAGMA journal_mode').get() as { journal_mode: string }).journal_mode).toBe('wal')
    // A second handle opened concurrently succeeds under busy_timeout=1000 + WAL retry.
    const second = new LocalSessionOwnership(root, scope)
    second.close()
    store.publishPeer({ instance: 'live_keep', port: livePort, token: 'b'.repeat(64) })
    for (let i = 0; i < 255; i += 1) {
      store.publishPeer({ instance: `dead_${i}`, port: deadPort, token: 'a'.repeat(64) })
    }
    await store.publishPeerAsync({ instance: 'new_async', port: livePort, token: 'c'.repeat(64) })
    expect(store.peer('live_keep')).toBeDefined()
    expect(store.peer('new_async')).toBeDefined()
    expect(store.peer('dead_0')).toBeUndefined()

    // Also verify sync publishPeer reclaims dead rows when hitting 256.
    for (let i = 0; i < 254; i += 1) {
      store.publishPeer({ instance: `sync_dead_${i}`, port: deadPort, token: 'd'.repeat(64) })
    }
    store.publishPeer({ instance: 'new_sync', port: livePort, token: 'e'.repeat(64) })
    expect(store.peer('live_keep')).toBeDefined()
    expect(store.peer('new_async')).toBeDefined()
    expect(store.peer('new_sync')).toBeDefined()
    expect(store.peer('sync_dead_0')).toBeUndefined()

    // When all 256 rows are genuinely live, insertion is still refused without evicting any live row.
    for (let i = 0; i < 253; i += 1) {
      store.publishPeer({ instance: `live_${i}`, port: livePort, token: 'f'.repeat(64) })
    }
    await expect(store.publishPeerAsync({ instance: 'overflow', port: livePort, token: '1'.repeat(64) })).rejects.toThrow('上限')
    expect(store.peer('live_keep')).toBeDefined()
    expect(store.peer('overflow')).toBeUndefined()
  } finally {
    inspectDb.close()
    store.close()
    await new Promise<void>(resolve => liveServer.close(() => resolve()))
    rmSync(root, { recursive: true, force: true })
  }
})
