import { DatabaseSync } from 'node:sqlite'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it, vi } from 'vitest'
import { LocalChatReadIntents } from '../src/local-chat-read-intents.js'
import { ChatReadRecovery } from '../src/chat-read-recovery.js'
import { ArkmePluginError } from '../src/services/service-error.js'

describe('durable chat read acknowledgements', () => {
  const scope = 'test:7'
  const chat = { scope, chatUid: 'group-a', kind: 'group_chat' as const }
  const offline = new ArkmePluginError('arkme-network-error', 'offline', true, 502)
  it('retains only the greatest observed sequence and fences a stale completion and other accounts', () => {
    const db = new DatabaseSync(':memory:')
    const store = new LocalChatReadIntents(db)
    const first = { ...chat, readSequence: 8, readAt: 100, ackId: 'first' }
    const next = { ...first, readSequence: 10, readAt: 130, ackId: 'second' }
    store.retain(first); store.retain(next); store.retain(first)
    store.remove(first)
    expect(store.get(scope, chat.chatUid)).toEqual(next)
    expect(store.list('test:8')).toEqual([])
    store.clear(scope)
    expect(store.list(scope)).toEqual([])
    db.close()
  })
  it('reopens a persisted cursor with its original ACK and time after closing the database', async () => {
    const directory = mkdtempSync(join(tmpdir(), 'arkme read recovery '))
    const path = join(directory, 'local.sqlite')
    let db = new DatabaseSync(path)
    let store = new LocalChatReadIntents(db)
    const send = vi.fn().mockRejectedValueOnce(offline).mockResolvedValue({ effectiveReadSequence: 8 })
    let owner = new ChatReadRecovery(store, async () => scope, send)
    try {
      await expect(owner.submit(chat, 8)).rejects.toMatchObject({ code: 'source-read-pending' })
      const request = send.mock.calls[0]![0]
      expect(store.list(scope)).toEqual([request])
      owner.dispose(); db.close()
      db = new DatabaseSync(path)
      store = new LocalChatReadIntents(db)
      owner = new ChatReadRecovery(store, async () => scope, send)
      await owner.recover()
      expect(send.mock.calls[1]![0]).toEqual(request)
      expect(store.list(scope)).toEqual([])
    } finally { owner.dispose(); db.close(); rmSync(directory, { recursive: true, force: true }) }
  })
  it.each([false, true])('recovers the last admitted intent after shutdown during its first request (newer=%s)', async newer => {
    const directory = mkdtempSync(join(tmpdir(), 'arkme in flight read '))
    const path = join(directory, 'local.sqlite')
    let db = new DatabaseSync(path), store = new LocalChatReadIntents(db)
    let settle!: (value: { effectiveReadSequence: number }) => void
    const deliver = vi.fn().mockImplementationOnce(() => new Promise(done => { settle = done }))
      .mockImplementation(async row => ({ effectiveReadSequence: row.readSequence }))
    let owner = new ChatReadRecovery(store, async () => scope, deliver)
    try {
      const running = [owner.submit(chat, 8)]
      if (newer) running.push(owner.submit(chat, 15))
      await vi.waitFor(() => expect(deliver).toHaveBeenCalledTimes(1))
      const prepared = store.get(scope, chat.chatUid)
      expect(prepared?.readSequence).toBe(newer ? 15 : 8)
      if (!newer) expect(prepared).toEqual(deliver.mock.calls[0]![0])
      const interrupted = Promise.allSettled(running)
      owner.dispose(); db.close()
      settle({ effectiveReadSequence: 8 })
      await interrupted
      db = new DatabaseSync(path); store = new LocalChatReadIntents(db)
      owner = new ChatReadRecovery(store, async () => scope, deliver)
      await owner.recover()
      expect(deliver.mock.calls[1]![0]).toEqual(prepared)
      expect(store.list(scope)).toEqual([])
    } finally { owner.dispose(); db.close(); rmSync(directory, { recursive: true, force: true }) }
  })

  it('shares the same in-flight cursor, preserves a newer one and clears revoked intents', async () => {
    const db = new DatabaseSync(':memory:'), store = new LocalChatReadIntents(db)
    let reject!: (error: unknown) => void
    const send = vi.fn().mockImplementationOnce(() => new Promise((_done, fail) => { reject = fail }))
      .mockRejectedValueOnce(offline).mockRejectedValueOnce(new ArkmePluginError('denied', 'revoked', false, 403))
    const owner = new ChatReadRecovery(store, async () => scope, send)
    const results = Promise.allSettled([owner.submit(chat, 8), owner.submit(chat, 8), owner.submit(chat, 10)])
    await vi.waitFor(() => expect(send).toHaveBeenCalledTimes(1))
    reject(offline)
    expect((await results).every(result => result.status === 'rejected')).toBe(true)
    expect(send).toHaveBeenCalledTimes(2)
    expect(store.get(scope, chat.chatUid)?.readSequence).toBe(10)
    await owner.recover()
    expect(store.list(scope)).toEqual([])
    owner.dispose(); db.close()
  })
  it('continues beyond a batch and after a transient failure; dispose removes the retry timer', async () => {
    vi.useFakeTimers()
    const db = new DatabaseSync(':memory:'), store = new LocalChatReadIntents(db)
    const send = vi.fn().mockRejectedValueOnce(offline).mockResolvedValue({ effectiveReadSequence: 1 })
    const owner = new ChatReadRecovery(store, async () => scope, send)
    try {
      for (let index = 0; index < 19; index++) {
        store.retain({ ...chat, chatUid: String(index), readSequence: 1, readAt: index + 1, ackId: String(index) })
      }
      owner.schedule()
      await vi.advanceTimersByTimeAsync(0)
      expect(send).toHaveBeenCalledTimes(1)
      await vi.advanceTimersByTimeAsync(60_000)
      expect(store.list(scope)).toEqual([])
      expect(send).toHaveBeenCalledTimes(20)
      owner.dispose()
      expect(vi.getTimerCount()).toBe(0)
    } finally { owner.dispose(); db.close(); vi.useRealTimers() }
  })

  it('drops late completions on logout and shares only the largest subsequent visible frontier', async () => {
    const db = new DatabaseSync(':memory:'), store = new LocalChatReadIntents(db)
    let settle!: (value: { effectiveReadSequence: number }) => void
    const send = vi.fn().mockImplementationOnce(() => new Promise(done => { settle = done }))
      .mockImplementation(async row => ({ effectiveReadSequence: row.readSequence }))
    const owner = new ChatReadRecovery(store, async () => scope, send)
    const result = Promise.all([8, 11, 14, 15].map(seq => owner.submit(chat, seq)))
    await vi.waitFor(() => expect(send).toHaveBeenCalledTimes(1))
    settle({ effectiveReadSequence: 8 })
    expect((await result).map(row => row.effectiveReadSequence)).toEqual([8, 15, 15, 15])
    expect(send.mock.calls.map(([row]) => row.readSequence)).toEqual([8, 15])
    let fail!: (error: unknown) => void
    send.mockImplementationOnce(() => new Promise((_done, reject) => { fail = reject }))
    const abandoned = owner.submit(chat, 20)
    await vi.waitFor(() => expect(send).toHaveBeenCalledTimes(3))
    owner.reset([scope]); fail(offline)
    await expect(abandoned).rejects.toMatchObject({ name: 'AbortError' })
    expect(store.list(scope)).toEqual([])
    owner.dispose(); db.close()
  })

  it.each([
    new ArkmePluginError('arkme-code-1002', 'server busy', false, 502),
    new ArkmePluginError('source-read-ack-invalid', 'incomplete reply', true, 502),
    new ArkmePluginError('arkme-http-error', 'timeout', true, 502, { upstreamStatus: 408 }),
    new ArkmePluginError('arkme-http-error', 'unavailable', true, 502, { upstreamStatus: 500 }),
  ])('retains a temporary $code error and discards only an actual forbidden or removed chat', async temporary => {
    const db = new DatabaseSync(':memory:'), store = new LocalChatReadIntents(db)
    const send = vi.fn().mockRejectedValueOnce(temporary)
      .mockRejectedValueOnce(new ArkmePluginError('arkme-code-1004', 'no permission', false, 502))
      .mockRejectedValueOnce(temporary)
      .mockRejectedValueOnce(new ArkmePluginError('arkme-code-2001', 'missing', false, 502))
    const owner = new ChatReadRecovery(store, async () => scope, send)
    try {
      for (const chatUid of ['group-a', 'group-b']) {
        await expect(owner.submit({ ...chat, chatUid }, 8)).rejects.toMatchObject({ code: 'source-read-pending' })
        await owner.recover()
        expect(store.get(scope, chatUid)).toBeUndefined()
      }
    } finally { owner.dispose(); db.close() }
  })

  it('refuses overflow without evicting an intent and still accepts a larger cursor for an existing chat', () => {
    const db = new DatabaseSync(':memory:'), store = new LocalChatReadIntents(db)
    const intent = { ...chat, chatUid: 'first', readSequence: 1, readAt: 1, ackId: 'first' }
    try {
      store.retain(intent)
      for (let n = 1; n < 1024; n++) store.retain({ ...intent, chatUid: String(n) })
      expect(() => store.retain({ ...intent, chatUid: 'overflow' })).toThrow('已满')
      store.retain({ ...intent, readSequence: 8, ackId: 'latest' })
      expect(store.get(scope, 'first')).toMatchObject({ readSequence: 8, ackId: 'latest' })
      expect(store.get(scope, '1')).toBeDefined()
    } finally { db.close() }
  })

  it('parks a 401 for the same authenticated account and never claims a read ACK until reauthentication', async () => {
    vi.useFakeTimers()
    const db = new DatabaseSync(':memory:'), store = new LocalChatReadIntents(db)
    const send = vi.fn().mockRejectedValueOnce(new ArkmePluginError('auth-http-401', 'login', false, 401))
      .mockResolvedValueOnce({ effectiveReadSequence: 8 })
    const owner = new ChatReadRecovery(store, async () => scope, send)
    try {
      await expect(owner.submit(chat, 8)).rejects.toMatchObject({ code: 'auth-http-401' })
      const original = store.get(scope, chat.chatUid)
      expect(original).toBeDefined()
      await owner.recover(); await vi.advanceTimersByTimeAsync(60000)
      expect(send).toHaveBeenCalledTimes(1)
      owner.reconnect(); await vi.advanceTimersByTimeAsync(3000)
      expect(send.mock.calls[1]![0]).toEqual(original)
      expect(store.list(scope)).toEqual([])
    } finally { owner.dispose(); db.close(); vi.useRealTimers() }
  })

  it('joins an identical cursor during ACK cleanup without recreating a durable intent', async () => {
    const db = new DatabaseSync(':memory:'), store = new LocalChatReadIntents(db)
    let allowAccount!: (account: string) => void, finish!: (ack: { effectiveReadSequence: number }) => void
    const account = vi.fn().mockResolvedValue(scope).mockResolvedValueOnce(scope)
      .mockImplementationOnce(() => new Promise(done => { allowAccount = done }))
    const send = vi.fn().mockImplementationOnce(() => new Promise(done => { finish = done }))
      .mockResolvedValue({ effectiveReadSequence: 8 })
    const owner = new ChatReadRecovery(store, account, send)
    try {
      const first = owner.submit(chat, 8)
      await vi.waitFor(() => expect(send).toHaveBeenCalledOnce())
      const concurrent = owner.submit(chat, 8)
      finish({ effectiveReadSequence: 8 }); allowAccount(scope)
      await Promise.all([first, concurrent])
      expect(store.list(scope)).toEqual([])
      await owner.recover()
      expect(send).toHaveBeenCalledOnce()
      expect(db.prepare('SELECT total_changes() AS n').get()!.n).toBe(2)
    } finally { owner.dispose(); db.close() }
  })

  it('performs one admission and one conditional delete on a healthy ACK and ignores a late lower ACK', async () => {
    const db = new DatabaseSync(':memory:'), store = new LocalChatReadIntents(db)
    const changes = () => Number(db.prepare('SELECT total_changes() AS n').get()!.n)
    const send = vi.fn().mockResolvedValueOnce({ effectiveReadSequence: 8 })
    const owner = new ChatReadRecovery(store, async () => scope, send)
    try {
      await owner.submit(chat, 8)
      expect(changes()).toBe(2)
      expect(send).toHaveBeenCalledTimes(1)
      let finish!: (response: { effectiveReadSequence: number }) => void
      send.mockImplementationOnce(() => new Promise(done => { finish = done }))
        .mockImplementationOnce(async row => {
          expect(store.get(scope, chat.chatUid)?.ackId).toBe(row.ackId)
          return { effectiveReadSequence: row.readSequence }
        })
      const lower = owner.submit(chat, 9), higher = owner.submit(chat, 16)
      await vi.waitFor(() => expect(store.get(scope, chat.chatUid)?.readSequence).toBe(16))
      finish({ effectiveReadSequence: 9 })
      await Promise.all([lower, higher])
      expect(store.list(scope)).toEqual([])
    } finally { owner.dispose(); db.close() }
  })

})
