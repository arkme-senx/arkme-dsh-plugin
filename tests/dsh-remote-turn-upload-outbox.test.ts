import { gunzipSync } from 'node:zlib'
import { existsSync } from 'node:fs'
import { mkdtemp, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { describe, expect, it, vi } from 'vitest'
import { DshRemoteTurnUploadOutbox } from '../src/dsh-remote/turn-upload-outbox.js'
import type { DshRemoteHistoryEntry } from '../src/dsh-remote/dsh-event-contract.js'
import { DshRemoteError } from '../src/dsh-remote/errors.js'
import type { DshRemoteControlPlane, DshRemoteRuntimeProjection } from '../src/dsh-remote/types.js'

const runtime: DshRemoteRuntimeProjection = {
  runtimeRef: 'runtime-01', profileRef: 'web', accountId: 'account-01',
  hostGeneration: 7, capabilities: ['session.events'], updatedAtMillis: 1,
}

function entry(type: string, seq: number, data: Record<string, unknown> = {}): DshRemoteHistoryEntry {
  return { event: { type, seq, time: seq, data } }
}

function backend(input: {
  prepare?: (value: Record<string, unknown>) => Promise<Record<string, unknown>>
  commit?: (value: Record<string, unknown>) => Promise<Record<string, unknown>>
  complete?: (value: Record<string, unknown>) => Promise<Record<string, unknown>>
} = {}): DshRemoteControlPlane {
  return {
    prepareSessionTurnUpload: input.prepare ?? (async () => ({
      upload_id: 'upload-01', upload_url: 'https://oss.example.test/exact-object',
      upload_headers: { 'x-oss-meta-content-sha256': 'signed' }, expires_at: 9_999_999_999_999,
    })),
    commitSessionTurnUpload: input.commit ?? (async () => ({})),
    completeSessionTurnObjectHistory: input.complete ?? (async () => ({})),
  } as unknown as DshRemoteControlPlane
}

function uploadCollector(target: Buffer[], fail = false): typeof fetch {
  return vi.fn(async (_url: string | URL | Request, init?: RequestInit) => {
    if (fail) throw new TypeError('network unavailable')
    target.push(Buffer.from(await new Response(init?.body).arrayBuffer()))
    return new Response('', { status: 200 })
  }) as unknown as typeof fetch
}

describe('DSH remote Turn OSS outbox', () => {
  it.each(['SEALED', 'PREPARED', 'UPLOADED'])('preserves %s payload bytes when a source binding clears old upload credentials', async state => {
    const directory = await mkdtemp(join(tmpdir(), 'dsh-binding-pending-'))
    const uploads: Buffer[] = []
    const outbox = new DshRemoteTurnUploadOutbox({ directory, profileRef: 'web', key: Buffer.alloc(32, 1), controlPlane: backend(), fetch: uploadCollector(uploads) })
    const events = [entry('turn/start', 1), entry('assistant/message', 2, { text: 'keep pending bytes' }), entry('turn/end', 3)]
    try {
      expect(Number((outbox as unknown as { database: DatabaseSync }).database.prepare('PRAGMA busy_timeout').get()?.timeout)).toBe(3000)
      await outbox.capture('s', events)
      const db = new DatabaseSync(join(directory, 'turn-upload.sqlite3'))
      db.prepare('UPDATE dsh_turn_upload_v2 SET state = ?, upload_id = ?, next_attempt_at_millis = ?').run(state, 'old-source-grant', Number.MAX_SAFE_INTEGER)
      const bytes = (db.prepare('SELECT spool_bytes FROM dsh_turn_upload_v2').get() as { spool_bytes: number }).spool_bytes
      expect(await outbox.reconcileSourceBindings({ s: 'b'.repeat(64) }, async () => undefined)).toBe(true)
      expect(db.prepare('SELECT state,upload_id,spool_bytes,next_attempt_at_millis FROM dsh_turn_upload_v2').get()).toEqual({ state: 'SEALED', upload_id: null, spool_bytes: bytes, next_attempt_at_millis: 0 })
      db.close()
      await outbox.activate(runtime)
      await outbox.drain()
      expect(uploads).toHaveLength(1)
      expect(JSON.parse(gunzipSync(uploads[0]!).toString()).events).toEqual(events)
    } finally { await outbox.close() }
  })

  it('repairs a foreign receipt once while preserving pending payloads and an open live Turn across restart', async () => {
    const directory = await mkdtemp(join(tmpdir(), 'dsh-source-binding-'))
    const uploads: Buffer[] = []
    let denied = true
    const prepare = vi.fn(async () => {
      if (denied) throw new DshRemoteError('REMOTE_PROJECTION_CONFLICT', 'old source')
      return { upload_id: 'u', upload_url: 'https://oss.example.test/o', upload_headers: {}, expires_at: 9_999_999_999_999 }
    })
    const options = { directory, profileRef: 'web', key: Buffer.alloc(32, 1), controlPlane: backend({ prepare }), fetch: uploadCollector(uploads) }
    const first = new DshRemoteTurnUploadOutbox(options)
    const bindings = { 'session-01': 'a'.repeat(64) }
    const quiesce = vi.fn(async () => undefined)
    try {
      // An old server redirect was mistaken for this source's committed receipt.
      const db = new DatabaseSync(join(directory, 'turn-upload.sqlite3'))
      await first.capture('session-01', [entry('turn/start', 1), entry('turn/end', 2)])
      db.exec("UPDATE dsh_turn_upload_v2 SET state = 'COMMITTED', spool_bytes = 0")
      db.exec("INSERT INTO dsh_history_scan_v2 VALUES ('session-01', 'native-journal-v2:old', 2, 1)")
      db.close()
      expect(first.historyResumeSeq('session-01')).toBe(3)
      const pending = [entry('turn/start', 10), entry('assistant/message', 11), entry('turn/end', 12)]
      await first.capture('session-01', pending)
      await first.capture('session-01', [entry('turn/start', 20), entry('assistant/message', 21)])
      await first.activate(runtime)
      await first.drain()
      expect(first.stats()).toMatchObject({ COMMITTED: 1, SEALED: 1, OPEN: 1 })
      denied = false
      expect(await first.reconcileSourceBindings(bindings, quiesce)).toBe(true)
      expect(first.historyResumeSeq('session-01')).toBe(0)
      expect(first.needsHistoryRevision('session-01', 'old')).toBe(true)
      expect(first.stats()).toMatchObject({ COMMITTED: 0, SEALED: 1, OPEN: 1 })
      // Replaying the original journal now captures the previously skipped Turn.
      await first.capture('session-01', [entry('turn/start', 1), entry('turn/end', 2)], 1)
      await first.drain()
      expect(first.stats()).toMatchObject({ COMMITTED: 2, OPEN: 1 })
      expect(uploads.map(x => JSON.parse(gunzipSync(x).toString()).events)).toContainEqual(pending)
      expect(await first.reconcileSourceBindings(bindings, quiesce)).toBe(false)
      expect(first.stats().COMMITTED).toBe(2)
      expect(quiesce).toHaveBeenCalledTimes(1)
    } finally { await first.close() }
    const second = new DshRemoteTurnUploadOutbox(options)
    try {
      expect(await second.reconcileSourceBindings(bindings, quiesce)).toBe(false)
      expect(second.stats().COMMITTED).toBe(2)
      expect(quiesce).toHaveBeenCalledTimes(1)
    } finally { await second.close() }
  })

  it('serializes concurrent binding receipts behind an in-flight commit without cancelling its upload', async () => {
    const directory = await mkdtemp(join(tmpdir(), 'dsh-source-binding-flight-'))
    let release!: () => void
    const barrier = new Promise<void>(resolve => { release = resolve })
    const commit = vi.fn(async () => { await barrier; return {} })
    const outbox = new DshRemoteTurnUploadOutbox({ directory, profileRef: 'web', key: Buffer.alloc(32, 1), controlPlane: backend({ commit }), fetch: uploadCollector([]) })
    try {
      await outbox.capture('session-01', [entry('turn/start', 1), entry('turn/end', 2)])
      await outbox.activate(runtime)
      const drain = outbox.drain()
      await vi.waitFor(() => expect(commit).toHaveBeenCalledTimes(1))
      const stop = vi.fn(async () => undefined)
      const repairs = Array.from({ length: 40 }, () => outbox.reconcileSourceBindings({ 'session-01': 'a'.repeat(64) }, stop))
      expect(outbox.isReconcilingSourceBindings()).toBe(true)
      release()
      await drain
      const repaired = await Promise.all(repairs)
      expect(repaired.filter(Boolean)).toHaveLength(1)
      expect(stop).toHaveBeenCalledTimes(1)
      expect(outbox.stats()).toMatchObject({ COMMITTED: 0, SEALED: 0, UPLOADED: 0 })
      expect(outbox.isReconcilingSourceBindings()).toBe(false)
    } finally { release(); await outbox.close() }
  })

  it('restores an evicted short-object receipt from the server and backfills its tail without reuploading', async () => {
    const directory = await mkdtemp(join(tmpdir(), 'dsh-turn-restore-receipt-'))
    const prepare = vi.fn(), complete = vi.fn(async () => ({}))
    const list = vi.fn(async () => ({ items: [{
      object_ref: 'object-01', turn_ref: 'turn:1:2', start_seq: 1, end_seq: 2,
      status: 'interrupted', event_count: 2, content_sha256: 'a'.repeat(64), compressed_bytes: 100,
    }], has_more: false }))
    const outbox = new DshRemoteTurnUploadOutbox({
      directory, profileRef: 'web', key: Buffer.alloc(32, 1),
      controlPlane: { ...backend({ prepare, complete }), listSessionTurnObjects: list },
    })
    try {
      await outbox.activate(runtime)
      await outbox.restoreHistoryReceipts('session-01', new AbortController().signal)
      await outbox.capture('session-01', [entry('turn/start', 1), entry('assistant/message', 2), entry('assistant/message', 3), entry('turn/end', 4)], 1)
      expect(outbox.historyUncoveredFrom('session-01', 1, 4)).toBe(3)
      outbox.queueHistoryFinalization('session-01', 'revision-1', 4)
      await outbox.drain()
      expect(prepare).not.toHaveBeenCalled()
      expect(complete).toHaveBeenCalledWith(expect.objectContaining({
        through_seq: 4, committed_turn_count: 1, last_committed_turn_ref: 'turn:1:2', last_committed_end_seq: 2,
      }), expect.any(AbortSignal))
      expect(outbox.historyResumeSeq('session-01')).toBe(5)
    } finally { await outbox.close() }
  })

  it('rejects non-progressing receipt pages without marking the journal complete', async () => {
    const directory = await mkdtemp(join(tmpdir(), 'dsh-turn-restore-pagination-'))
    const outbox = new DshRemoteTurnUploadOutbox({
      directory, profileRef: 'web', key: Buffer.alloc(32, 1),
      controlPlane: { ...backend(), listSessionTurnObjects: async () => ({ items: [], has_more: true, next_cursor: 'stuck' }) },
    })
    try {
      await outbox.activate(runtime)
      await expect(outbox.restoreHistoryReceipts('session-01', new AbortController().signal)).rejects.toThrow('分页无效')
      expect(outbox.historyResumeSeq('session-01')).toBe(0)
    } finally { await outbox.close() }
  })

  it('replays a long historical Turn without sealing or mixing the currently running Turn', async () => {
    const directory = await mkdtemp(join(tmpdir(), 'dsh-turn-replay-live-'))
    const uploads: Buffer[] = []
    const outbox = new DshRemoteTurnUploadOutbox({
      directory, profileRef: 'web', key: Buffer.alloc(32, 1), controlPlane: backend(), fetch: uploadCollector(uploads),
    })
    try {
      await outbox.activate(runtime)
      await outbox.capture('session-01', [entry('turn/start', 201), entry('assistant/message', 202)])
      const older = [entry('turn/start', 1), ...Array.from({ length: 100 }, (_, i) => entry('assistant/message', i + 2)), entry('turn/end', 102)]
      for (let offset = 0; offset < older.length; offset += 50) {
        await outbox.capture('session-01', older.slice(offset, offset + 50), 1)
        if (offset === 0) await outbox.capture('session-01', [entry('assistant/message', 203)])
      }
      await outbox.drain()
      expect(outbox.stats()).toMatchObject({ COMMITTED: 1, OPEN: 1 })
      expect(outbox.historyUncoveredFrom('session-01', 1, 102)).toBe(103)
      await outbox.capture('session-01', [entry('turn/end', 204)])
      await outbox.drain()
      const turns = uploads.map(buffer => JSON.parse(gunzipSync(buffer).toString()).events)
      expect(turns).toEqual([older, [entry('turn/start', 201), entry('assistant/message', 202), entry('assistant/message', 203), entry('turn/end', 204)]])
    } finally { await outbox.close() }
  })

  it('exposes the missing tail of an old sealed object without overwriting its immutable payload', async () => {
    const directory = await mkdtemp(join(tmpdir(), 'dsh-turn-short-object-'))
    const uploads: Buffer[] = []
    const options = { directory, profileRef: 'web', key: Buffer.alloc(32, 1), controlPlane: backend(), fetch: uploadCollector(uploads) }
    const first = new DshRemoteTurnUploadOutbox(options)
    await first.capture('session-01', [entry('turn/start', 1), entry('assistant/message', 2)])
    await first.close()
    // Simulate a receipt produced by the previous replay/live cursor bug.
    const db = new DatabaseSync(join(directory, 'turn-upload.sqlite3'))
    db.exec("UPDATE dsh_turn_upload_v2 SET state = 'SEALED', turn_ref = 'turn:1:2'")
    db.close()
    const outbox = new DshRemoteTurnUploadOutbox(options)
    try {
      await outbox.activate(runtime)
      await outbox.drain()
      const complete = [entry('turn/start', 1), entry('assistant/message', 2), entry('assistant/message', 3), entry('turn/end', 4)]
      await outbox.capture('session-01', complete)
      expect(outbox.historyUncoveredFrom('session-01', 1, 4)).toBe(3)
      expect(uploads).toHaveLength(1)
      expect(JSON.parse(gunzipSync(uploads[0]!).toString()).events).toEqual(complete.slice(0, 2))
    } finally { await outbox.close() }
  })

  it('persists a journal resume point only after successful finalization and invalidates old Turn-only checkpoints', async () => {
    const directory = await mkdtemp(join(tmpdir(), 'dsh-journal-checkpoint-'))
    const options = { directory, profileRef: 'web', key: Buffer.alloc(32, 1), controlPlane: backend(), fetch: uploadCollector([]) }
    const first = new DshRemoteTurnUploadOutbox(options)
    await first.capture('session-01', [entry('turn/start', 1), entry('turn/end', 2)])
    first.queueHistoryFinalization('session-01', 'revision-1', 3)
    expect(first.historyResumeSeq('session-01')).toBe(0)
    await first.activate(runtime)
    await first.drain()
    expect(first.historyResumeSeq('session-01')).toBe(4)
    await first.close()

    const second = new DshRemoteTurnUploadOutbox(options)
    expect(second.historyResumeSeq('session-01')).toBe(4)
    expect(second.needsHistoryRevision('session-01', 'revision-1')).toBe(false)
    second.queueHistoryFinalization('session-01', 'revision-2', 8)
    expect(second.historyResumeSeq('session-01')).toBe(4)
    await second.close()

    const db = new DatabaseSync(join(directory, 'turn-upload.sqlite3'))
    db.prepare('UPDATE dsh_history_scan_v2 SET source_revision = ?').run('revision-1')
    db.prepare('UPDATE dsh_history_completion_v2 SET source_revision = ?').run('revision-1')
    db.close()
    const old = new DshRemoteTurnUploadOutbox(options)
    expect(old.historyResumeSeq('session-01')).toBe(0)
    expect(old.needsHistoryRevision('session-01', 'revision-1')).toBe(true)
    await old.close()
  })

  it('removes the pre-finalization revision table so local history is proven again', async () => {
    const directory = await mkdtemp(join(tmpdir(), 'dsh-turn-finalization-cutover-'))
    const database = new DatabaseSync(join(directory, 'turn-upload.sqlite3'))
    database.exec(`
      CREATE TABLE dsh_history_backfill_v1 (
        session_ref TEXT PRIMARY KEY,
        source_revision TEXT NOT NULL,
        queued_at_millis INTEGER NOT NULL
      );
      INSERT INTO dsh_history_backfill_v1 VALUES ('session-01', 'revision-1', 1);
      CREATE TABLE dsh_history_finalization_v1 (
        session_ref TEXT PRIMARY KEY,
        source_revision TEXT NOT NULL,
        through_seq INTEGER NOT NULL,
        state TEXT NOT NULL,
        attempts INTEGER NOT NULL,
        next_attempt_at_millis INTEGER NOT NULL,
        created_at_millis INTEGER NOT NULL,
        updated_at_millis INTEGER NOT NULL
      );
      INSERT INTO dsh_history_finalization_v1
        VALUES ('session-01', 'revision-1', 5, 'FINALIZED', 0, 0, 1, 1);
    `)
    database.close()

    const outbox = new DshRemoteTurnUploadOutbox({
      directory, profileRef: 'web', key: Buffer.alloc(32, 1), controlPlane: backend(),
    })
    expect(outbox.needsHistoryRevision('session-01', 'revision-1')).toBe(true)
    await outbox.close()
  })

  it('isolates interleaved sessions and commits complete Turns through exact-object PUT', async () => {
    const directory = await mkdtemp(join(tmpdir(), 'dsh-turn-outbox-'))
    const uploads: Buffer[] = []
    const prepare = vi.fn(async (value: Record<string, unknown>) => ({
      upload_id: `upload-${String(value.session_ref)}`,
      upload_url: `https://oss.example.test/${String(value.session_ref)}`,
      upload_headers: {}, expires_at: 9_999_999_999_999,
    }))
    const commit = vi.fn(async () => ({}))
    const outbox = new DshRemoteTurnUploadOutbox({
      directory, profileRef: 'web', key: Buffer.alloc(32, 1), controlPlane: backend({ prepare, commit }), fetch: uploadCollector(uploads),
    })
    await outbox.activate(runtime)

    await outbox.capture('session-a', [entry('turn/start', 1), entry('assistant/chunk', 2, { chunk: { type: 'text-delta', index: 0, text: 'A' } })])
    await outbox.capture('session-b', [entry('turn/start', 10), entry('assistant/chunk', 11, { chunk: { type: 'text-delta', index: 0, text: 'B' } })])
    await outbox.capture('session-a', [entry('turn/end', 3)])
    await outbox.capture('session-b', [entry('turn/end', 12, { reason: { kind: 'error' } })])
    await outbox.capture('session-c', [
      entry('turn/start', 20), entry('turn/cancelled', 21),
      entry('turn/end', 22, { reason: { kind: 'interrupted' } }),
    ])
    await outbox.drain()

    expect(outbox.stats()).toMatchObject({ COMMITTED: 3, OPEN: 0 })
    expect(prepare).toHaveBeenCalledTimes(3)
    expect(prepare.mock.calls.map(call => call[0])).toEqual(expect.arrayContaining([
      expect.objectContaining({
        session_ref: 'session-a', turn_ref: 'turn:1:3', status: 'completed',
        content_md5: expect.stringMatching(/^[A-Za-z0-9+/]{22}==$/),
      }),
      expect.objectContaining({ session_ref: 'session-b', turn_ref: 'turn:10:12', status: 'error' }),
      expect.objectContaining({ session_ref: 'session-c', turn_ref: 'turn:20:22', status: 'interrupted' }),
    ]))
    expect(commit).toHaveBeenCalledTimes(3)
    const payloads = uploads.map(value => JSON.parse(gunzipSync(value).toString('utf8')) as Record<string, unknown>)
    expect(payloads.map(value => (value.turn as Record<string, unknown>).turn_ref).sort())
      .toEqual(['turn:10:12', 'turn:1:3', 'turn:20:22'].sort())
    expect(payloads.every(value => Array.isArray(value.events))).toBe(true)
    await outbox.close()
  })

  it('finalizes one stable history cut only after every Turn object is committed', async () => {
    const directory = await mkdtemp(join(tmpdir(), 'dsh-turn-finalization-'))
    const complete = vi.fn(async () => ({}))
    const onFinalized = vi.fn()
    const outbox = new DshRemoteTurnUploadOutbox({
      directory, profileRef: 'web', key: Buffer.alloc(32, 1),
      controlPlane: backend({ complete }), fetch: uploadCollector([]), onFinalized,
    })
    await outbox.activate(runtime)
    await outbox.capture('session-01', [
      entry('turn/start', 1), entry('assistant/message', 2), entry('turn/end', 3),
    ])
    outbox.queueHistoryFinalization('session-01', 'revision-1', 5)
    await outbox.drain()

    expect(complete).toHaveBeenCalledWith({
      runtime_ref: 'runtime-01', host_generation: 7, session_ref: 'session-01', through_seq: 5,
      committed_turn_count: 1, last_committed_turn_ref: 'turn:1:3', last_committed_end_seq: 3,
    }, expect.any(AbortSignal))
    expect(outbox.needsHistoryRevision('session-01', 'revision-1')).toBe(false)
    expect(onFinalized).toHaveBeenCalledWith('session-01')
    await outbox.drain()
    expect(complete).toHaveBeenCalledOnce()
    await outbox.close()
  })

  it('waits for the new journal gaps before advancing completion of a live Turn', async () => {
    const directory = await mkdtemp(join(tmpdir(), 'dsh-turn-live-completion-'))
    const complete = vi.fn(async () => ({}))
    const outbox = new DshRemoteTurnUploadOutbox({
      directory, profileRef: 'web', key: Buffer.alloc(32, 1),
      controlPlane: backend({ complete }), fetch: uploadCollector([]),
    })
    await outbox.activate(runtime)
    await outbox.capture('session-01', [entry('turn/start', 1), entry('turn/end', 2)])
    outbox.queueHistoryFinalization('session-01', 'revision-1', 2)
    await outbox.drain()
    complete.mockClear()

    await outbox.capture('session-01', [entry('turn/start', 3), entry('turn/end', 4)])
    await outbox.drain()

    expect(complete).not.toHaveBeenCalled()
    expect(outbox.historyResumeSeq('session-01')).toBe(3)
    outbox.queueHistoryFinalization('session-01', 'revision-2', 4)
    await outbox.drain()

    expect(complete).toHaveBeenCalledWith(expect.objectContaining({
      session_ref: 'session-01', through_seq: 4,
      committed_turn_count: 2, last_committed_end_seq: 4,
    }), expect.any(AbortSignal))
    expect(outbox.needsHistoryRevision('session-01', 'revision-2')).toBe(false)
    await outbox.close()
  })

  it('requires a current-start history proof before advancing live completion after restart', async () => {
    const directory = await mkdtemp(join(tmpdir(), 'dsh-turn-live-restart-proof-'))
    const first = new DshRemoteTurnUploadOutbox({
      directory, profileRef: 'web', key: Buffer.alloc(32, 1),
      controlPlane: backend(), fetch: uploadCollector([]),
    })
    await first.activate(runtime)
    await first.capture('session-01', [entry('turn/start', 1), entry('turn/end', 2)])
    first.queueHistoryFinalization('session-01', 'revision-1', 2)
    await first.drain()
    await first.close()

    const complete = vi.fn(async () => ({}))
    const second = new DshRemoteTurnUploadOutbox({
      directory, profileRef: 'web', key: Buffer.alloc(32, 1),
      controlPlane: backend({ complete }), fetch: uploadCollector([]),
    })
    await second.activate(runtime)
    await second.capture('session-01', [entry('turn/start', 3), entry('turn/end', 4)])
    await second.drain()
    expect(complete).not.toHaveBeenCalled()

    second.queueHistoryFinalization('session-01', 'revision-2', 4)
    await second.drain()
    expect(complete).toHaveBeenCalledWith(expect.objectContaining({
      session_ref: 'session-01', through_seq: 4, committed_turn_count: 2,
    }), expect.any(AbortSignal))
    await second.close()
  })

  it('recovers a pending history finalization after restart without recapturing Turn payloads', async () => {
    const directory = await mkdtemp(join(tmpdir(), 'dsh-turn-finalization-recovery-'))
    let now = 1_000
    const firstComplete = vi.fn(async () => {
      throw new DshRemoteError('REMOTE_PROJECTION_CONFLICT', 'complete rejected', false)
    })
    const first = new DshRemoteTurnUploadOutbox({
      directory, profileRef: 'web', key: Buffer.alloc(32, 1), now: () => now,
      retryBaseMillis: 100, controlPlane: backend({ complete: firstComplete }), fetch: uploadCollector([]),
    })
    await first.activate(runtime)
    await first.capture('session-01', [entry('turn/start', 1), entry('turn/end', 2)])
    first.queueHistoryFinalization('session-01', 'revision-1', 2)
    await first.drain()
    expect(firstComplete).toHaveBeenCalledOnce()
    expect(first.stats().COMMITTED).toBe(1)
    await first.close()

    now = 2_000
    const recoveredComplete = vi.fn(async () => ({}))
    const second = new DshRemoteTurnUploadOutbox({
      directory, profileRef: 'web', key: Buffer.alloc(32, 1), now: () => now,
      retryBaseMillis: 100, controlPlane: backend({ complete: recoveredComplete }), fetch: uploadCollector([]),
    })
    await second.activate(runtime)
    await second.drain()
    expect(recoveredComplete).toHaveBeenCalledWith(expect.objectContaining({
      session_ref: 'session-01', through_seq: 2, committed_turn_count: 1,
      last_committed_turn_ref: 'turn:1:2', last_committed_end_seq: 2,
    }), expect.any(AbortSignal))
    expect(second.stats().COMMITTED).toBe(1)
    await second.close()
  })

  it('keeps error and cancel lifecycle events inside the Turn until the canonical turn/end', async () => {
    const directory = await mkdtemp(join(tmpdir(), 'dsh-turn-terminal-boundary-'))
    const prepare = vi.fn(async () => ({
      upload_id: 'upload-error', upload_url: 'https://oss.example.test/error',
      upload_headers: {}, expires_at: 9_999_999_999_999,
    }))
    const outbox = new DshRemoteTurnUploadOutbox({
      directory, profileRef: 'web', key: Buffer.alloc(32, 1),
      controlPlane: backend({ prepare }), fetch: uploadCollector([]),
    })
    await outbox.activate(runtime)
    await outbox.capture('session-01', [
      entry('turn/start', 1), entry('turn/error', 2), entry('turn/cancelled', 3),
    ])
    await outbox.drain()
    expect(outbox.stats()).toMatchObject({ OPEN: 1, COMMITTED: 0 })
    expect(prepare).not.toHaveBeenCalled()

    await outbox.capture('session-01', [entry('turn/end', 4, { reason: { kind: 'error' } })])
    await outbox.drain()
    expect(prepare).toHaveBeenCalledWith(expect.objectContaining({
      turn_ref: 'turn:1:4', end_seq: 4, event_count: 4, status: 'error',
    }), expect.any(AbortSignal))
    expect(outbox.stats().COMMITTED).toBe(1)
    await outbox.close()
  })

  it('recovers PREPARED unknown outcomes after restart without regenerating the Turn identity', async () => {
    const directory = await mkdtemp(join(tmpdir(), 'dsh-turn-recovery-'))
    let now = 1_000
    const prepare = vi.fn(async () => ({
      upload_id: 'upload-stable', upload_url: 'https://oss.example.test/stable',
      upload_headers: {}, expires_at: 100_000,
    }))
    const first = new DshRemoteTurnUploadOutbox({
      directory, profileRef: 'web', key: Buffer.alloc(32, 1), controlPlane: backend({ prepare }), fetch: uploadCollector([], true),
      now: () => now, retryBaseMillis: 100,
    })
    await first.activate(runtime)
    await first.capture('session-01', [entry('turn/start', 1), entry('turn/end', 2)])
    await first.drain()
    expect(first.stats().PREPARED).toBe(1)
    await first.close()

    now = 2_000
    const uploads: Buffer[] = []
    const commit = vi.fn(async () => ({}))
    const second = new DshRemoteTurnUploadOutbox({
      directory, profileRef: 'web', key: Buffer.alloc(32, 1), controlPlane: backend({ prepare, commit }), fetch: uploadCollector(uploads),
      now: () => now, retryBaseMillis: 100,
    })
    await second.activate(runtime)
    await second.drain()

    expect(prepare).toHaveBeenCalledOnce()
    expect(commit).toHaveBeenCalledWith({ session_ref: 'session-01', upload_id: 'upload-stable', content_sha256: expect.any(String) }, expect.any(AbortSignal))
    expect(second.stats().COMMITTED).toBe(1)
    expect(uploads).toHaveLength(1)
    await second.close()
  })

  it('recovers an UPLOADED commit outcome without repeating prepare or PUT', async () => {
    const directory = await mkdtemp(join(tmpdir(), 'dsh-turn-commit-recovery-'))
    let now = 1_000
    const prepare = vi.fn(async () => ({
      upload_id: 'upload-stable', upload_url: 'https://oss.example.test/stable',
      upload_headers: {}, expires_at: 100_000,
    }))
    const firstUpload = uploadCollector([])
    const first = new DshRemoteTurnUploadOutbox({
      directory, profileRef: 'web', key: Buffer.alloc(32, 4), now: () => now,
      controlPlane: backend({ prepare, commit: async () => { throw new TypeError('unknown commit outcome') } }),
      fetch: firstUpload, retryBaseMillis: 100,
    })
    await first.activate(runtime)
    await first.capture('session-01', [entry('turn/start', 1), entry('turn/end', 2)])
    await first.drain()
    expect(first.stats().UPLOADED).toBe(1)
    await first.close()

    now = 2_000
    const secondUpload = uploadCollector([])
    const commit = vi.fn(async () => ({}))
    const second = new DshRemoteTurnUploadOutbox({
      directory, profileRef: 'web', key: Buffer.alloc(32, 4), now: () => now,
      controlPlane: backend({ prepare, commit }), fetch: secondUpload, retryBaseMillis: 100,
    })
    await second.activate(runtime)
    await second.drain()

    expect(prepare).toHaveBeenCalledOnce()
    expect(firstUpload).toHaveBeenCalledOnce()
    expect(secondUpload).not.toHaveBeenCalled()
    expect(commit).toHaveBeenCalledOnce()
    expect(second.stats().COMMITTED).toBe(1)
    await second.close()
  })

  it.each(['PREPARED', 'UPLOADED'] as const)(
    'keeps the immutable idempotency key when %s recovery refreshes Host authority',
    async failureState => {
      const directory = await mkdtemp(join(tmpdir(), `dsh-turn-generation-${failureState.toLowerCase()}-`))
      let now = 1_000
      const prepare = vi.fn(async () => ({
        upload_id: `upload-${String(prepare.mock.calls.length)}`,
        upload_url: `https://oss.example.test/${String(prepare.mock.calls.length)}`,
        upload_headers: {}, expires_at: 100_000,
      }))
      let uploadCalls = 0
      const upload = vi.fn(async () => {
        uploadCalls += 1
        if (failureState === 'PREPARED' && uploadCalls === 1) throw new TypeError('upload outcome unknown')
        return new Response('', { status: 200 })
      }) as unknown as typeof fetch
      let commitCalls = 0
      const commit = vi.fn(async () => {
        commitCalls += 1
        if (failureState === 'UPLOADED' && commitCalls === 1) throw new TypeError('commit outcome unknown')
        return {}
      })
      const outbox = new DshRemoteTurnUploadOutbox({
        directory, profileRef: 'web', key: Buffer.alloc(32, 6), now: () => now,
        controlPlane: backend({ prepare, commit }), fetch: upload, retryBaseMillis: 100,
      })
      await outbox.activate(runtime)
      await outbox.capture('session-01', [entry('turn/start', 1), entry('turn/end', 2)])
      await outbox.drain()
      expect(outbox.stats()[failureState]).toBe(1)

      now = 2_000
      await outbox.activate({ ...runtime, hostGeneration: 8 })
      await outbox.drain()

      expect(prepare).toHaveBeenCalledTimes(2)
      expect(prepare.mock.calls[0]![0].idempotency_key)
        .toBe(prepare.mock.calls[1]![0].idempotency_key)
      expect(outbox.stats().COMMITTED).toBe(1)
      await outbox.close()
    },
  )

  it('re-prepares expired credentials and keeps exact-object PUT concurrency at one', async () => {
    const directory = await mkdtemp(join(tmpdir(), 'dsh-turn-concurrency-'))
    let now = 10_000
    let prepares = 0
    let active = 0
    let maximum = 0
    const prepare = vi.fn(async (value: Record<string, unknown>) => {
      prepares += 1
      return {
        upload_id: `upload-${String(value.turn_ref)}-${String(prepares)}`,
        upload_url: `https://oss.example.test/${String(prepares)}`,
        upload_headers: {}, expires_at: prepares === 1
          ? Math.trunc(now / 1_000) + 1
          : Math.trunc((now + 60_000) / 1_000),
      }
    })
    const upload = vi.fn(async () => {
      active += 1
      maximum = Math.max(maximum, active)
      await new Promise(resolve => setTimeout(resolve, 5))
      active -= 1
      return new Response('', { status: 200 })
    }) as unknown as typeof fetch
    const outbox = new DshRemoteTurnUploadOutbox({
      directory, profileRef: 'web', key: Buffer.alloc(32, 5), now: () => now,
      controlPlane: backend({ prepare }), fetch: upload, retryBaseMillis: 100,
    })
    await outbox.activate(runtime)
    await outbox.capture('session-a', [entry('turn/start', 1), entry('turn/end', 2)])
    await outbox.capture('session-b', [entry('turn/start', 10), entry('turn/end', 11)])
    await outbox.drain()
    expect(outbox.stats().SEALED).toBe(2)

    now += 1_000
    await outbox.drain()
    expect(outbox.stats().COMMITTED).toBe(2)
    expect(prepares).toBe(3)
    expect(maximum).toBe(1)
    await outbox.close()
  })

  it('skips PUT when Backend reports that the immutable Turn already exists', async () => {
    const directory = await mkdtemp(join(tmpdir(), 'dsh-turn-committed-'))
    const upload = vi.fn(async () => new Response('', { status: 200 })) as unknown as typeof fetch
    const commit = vi.fn(async () => ({}))
    const outbox = new DshRemoteTurnUploadOutbox({
      directory, profileRef: 'web', key: Buffer.alloc(32, 2), fetch: upload,
      controlPlane: backend({
        prepare: async () => ({
          already_committed: true,
        }),
        commit,
      }),
    })
    await outbox.activate(runtime)
    await outbox.capture('session-01', [entry('turn/start', 41), entry('turn/end', 42)])
    await outbox.drain()

    expect(upload).not.toHaveBeenCalled()
    expect(commit).not.toHaveBeenCalled()
    expect(outbox.stats().COMMITTED).toBe(1)
    await outbox.close()
  })

  it('refuses an oversized single object with a stable non-retryable error', async () => {
    const directory = await mkdtemp(join(tmpdir(), 'dsh-turn-limit-'))
    const errors: unknown[] = []
    const prepare = vi.fn(async () => ({}))
    const outbox = new DshRemoteTurnUploadOutbox({
      directory, profileRef: 'web', key: Buffer.alloc(32, 3), controlPlane: backend({ prepare }),
      fetch: uploadCollector([]), maxObjectBytes: 1, onError: error => { errors.push(error) },
    })
    await outbox.activate(runtime)
    await outbox.capture('session-01', [entry('turn/start', 1), entry('turn/end', 2)])
    await outbox.drain()

    expect(prepare).not.toHaveBeenCalled()
    expect(errors).toEqual([expect.objectContaining({ code: 'CAPABILITY_UNSUPPORTED', retryable: false })])
    expect(outbox.stats().SEALED).toBe(1)
    await outbox.close()
  })

  it('bounds pending local spool growth without blocking later realtime delivery', async () => {
    const directory = await mkdtemp(join(tmpdir(), 'dsh-turn-spool-limit-'))
    const outbox = new DshRemoteTurnUploadOutbox({
      directory, profileRef: 'web', key: Buffer.alloc(32, 3), controlPlane: backend(),
      maxPendingSpoolBytes: 64,
    })
    await outbox.activate(runtime)
    await expect(outbox.capture('session-01', [
      entry('turn/start', 1),
      entry('assistant/chunk', 2, { chunk: { type: 'text-delta', index: 0, text: 'x'.repeat(256) } }),
    ])).rejects.toMatchObject({ code: 'REMOTE_STORAGE_FAILED', retryable: false })
    expect(outbox.stats().COMMITTED).toBe(0)
    await outbox.close()
  })

  it('pauses a non-retryable poison row and continues draining later Turns', async () => {
    const directory = await mkdtemp(join(tmpdir(), 'dsh-turn-poison-'))
    const prepare = vi.fn(async (value: Record<string, unknown>) => {
      if (value.session_ref === 'session-poison') {
        throw new DshRemoteError('REMOTE_PROJECTION_CONFLICT', 'hash mismatch')
      }
      return {
        upload_id: 'upload-good', upload_url: 'https://oss.example.test/good',
        upload_headers: {}, expires_at: 9_999_999_999_999,
      }
    })
    const outbox = new DshRemoteTurnUploadOutbox({
      directory, profileRef: 'web', key: Buffer.alloc(32, 7),
      controlPlane: backend({ prepare }), fetch: uploadCollector([]),
    })
    await outbox.activate(runtime)
    await outbox.capture('session-poison', [entry('turn/start', 1), entry('turn/end', 2)])
    await outbox.capture('session-good', [entry('turn/start', 10), entry('turn/end', 11)])
    await outbox.drain()

    expect(outbox.stats()).toMatchObject({ SEALED: 1, COMMITTED: 1 })
    expect(prepare.mock.calls.map(call => call[0].session_ref)).toEqual(['session-poison', 'session-good'])
    await outbox.close()
  })

  it('resumes only published NOT_FOUND work with the same immutable request identity', async () => {
    const directory = await mkdtemp(join(tmpdir(), 'dsh-turn-catalog-recovered-'))
    let recovered = false
    const prepare = vi.fn(async (value: Record<string, unknown>) => {
      if (value.session_ref === 'invalid') throw new DshRemoteError('REMOTE_PROJECTION_CONFLICT', 'hash mismatch')
      if (!recovered) throw new DshRemoteError('REMOTE_NOT_FOUND', 'canonical session unavailable')
      return { already_committed: true }
    })
    const finalized = vi.fn()
    const outbox = new DshRemoteTurnUploadOutbox({
      directory, profileRef: 'web', key: Buffer.alloc(32, 7),
      controlPlane: backend({ prepare }), onFinalized: finalized,
    })
    try {
      await outbox.activate(runtime)
      for (const id of ['restored', 'unpublished', 'invalid']) {
        await outbox.capture(id, [entry('turn/start', 1), entry('turn/end', 2)])
      }
      outbox.queueHistoryFinalization('restored', 'r1', 2)
      await outbox.drain()
      expect(outbox.stats()).toMatchObject({ SEALED: 3, COMMITTED: 0 })
      recovered = true
      outbox.resumePublishedSessions(['restored', 'invalid'])
      await outbox.drain()
      expect(outbox.stats()).toMatchObject({ SEALED: 2, COMMITTED: 1 })
      expect(prepare.mock.calls.map(([value]) => value.session_ref)).toEqual(['restored', 'unpublished', 'invalid', 'restored'])
      expect(prepare.mock.calls[0]![0].idempotency_key).toBe(prepare.mock.calls[3]![0].idempotency_key)
      outbox.queueHistoryFinalization('restored', 'r1', 2)
      outbox.resumePublishedSessions(['restored', 'invalid'])
      await outbox.drain()
      expect(prepare).toHaveBeenCalledTimes(4)
    } finally { await outbox.close() }
  })

  it('resumes NOT_FOUND finalization only for a current published owner', async () => {
    const directory = await mkdtemp(join(tmpdir(), 'dsh-finalization-catalog-recovered-'))
    let recovered = false, owned = true
    const complete = vi.fn(async () => {
      if (!recovered) throw new DshRemoteError('REMOTE_NOT_FOUND', 'canonical session unavailable')
      return {}
    })
    const finalized = vi.fn()
    const outbox = new DshRemoteTurnUploadOutbox({
      directory, profileRef: 'web', key: Buffer.alloc(32, 7),
      controlPlane: backend({ prepare: async () => ({ already_committed: true }), complete }),
      onFinalized: finalized, canUploadSession: () => owned,
    })
    try {
      await outbox.activate(runtime)
      outbox.queueHistoryFinalization('restored', 'r1', -1)
      await outbox.drain()
      expect(complete).toHaveBeenCalledOnce()
      recovered = true; owned = false
      outbox.resumePublishedSessions(['restored'])
      await outbox.drain()
      expect(complete).toHaveBeenCalledOnce()
      owned = true
      outbox.resumePublishedSessions(['restored'])
      await outbox.drain()
      expect(complete).toHaveBeenCalledTimes(2)
      expect(finalized).toHaveBeenCalledWith('restored')
    } finally { await outbox.close() }
  })

  it('migrates an old paused outbox through the existing startup retry before classifying recovery', async () => {
    const directory = await mkdtemp(join(tmpdir(), 'dsh-turn-old-catalog-failure-'))
    let recovered = false
    const prepare = vi.fn(async () => {
      if (!recovered) throw new DshRemoteError('REMOTE_NOT_FOUND', 'canonical session unavailable')
      return { already_committed: true }
    })
    const options = { directory, profileRef: 'web', key: Buffer.alloc(32, 7), controlPlane: backend({ prepare }) }
    const first = new DshRemoteTurnUploadOutbox(options)
    await first.activate(runtime)
    await first.capture('restored', [entry('turn/start', 1), entry('turn/end', 2)])
    await first.drain(); await first.close()
    const db = new DatabaseSync(join(directory, 'turn-upload.sqlite3'))
    for (const table of ['dsh_turn_upload_v2', 'dsh_history_completion_v2']) db.exec(`ALTER TABLE ${table} DROP COLUMN last_error_code`)
    expect(db.prepare('SELECT next_attempt_at_millis AS deadline FROM dsh_turn_upload_v2').get()).toMatchObject({ deadline: Number.MAX_SAFE_INTEGER })
    db.close()
    const upgraded = new DshRemoteTurnUploadOutbox(options)
    try {
      expect(upgraded.resumePublishedSessions(['restored'])).toBe(false)
      await upgraded.activate(runtime)
      await upgraded.drain()
      expect(prepare).toHaveBeenCalledTimes(2)
      recovered = true
      expect(upgraded.resumePublishedSessions(['restored'])).toBe(true)
      await upgraded.drain()
      expect(prepare).toHaveBeenCalledTimes(3)
      expect(upgraded.stats()).toMatchObject({ SEALED: 0, COMMITTED: 1 })
    } finally { await upgraded.close() }
  })

  it('retries a paused SEALED Turn once after restart', async () => {
    const directory = await mkdtemp(join(tmpdir(), 'dsh-turn-paused-restart-'))
    const first = new DshRemoteTurnUploadOutbox({
      directory, profileRef: 'web', key: Buffer.alloc(32, 7),
      controlPlane: backend({
        prepare: async () => { throw new DshRemoteError('REMOTE_PROJECTION_CONFLICT', 'old backend rejection') },
      }),
    })
    await first.activate(runtime)
    await first.capture('session-01', [entry('turn/start', 1), entry('turn/end', 2)])
    await first.drain()
    expect(first.stats().SEALED).toBe(1)
    await first.close()

    const prepare = vi.fn(async () => ({
      upload_id: 'upload-recovered', upload_url: 'https://oss.example.test/recovered',
      upload_headers: {}, expires_at: 9_999_999_999_999,
    }))
    const second = new DshRemoteTurnUploadOutbox({
      directory, profileRef: 'web', key: Buffer.alloc(32, 7),
      controlPlane: backend({ prepare }), fetch: uploadCollector([]),
    })
    await second.activate(runtime)
    await second.drain()

    expect(prepare).toHaveBeenCalledOnce()
    expect(second.stats()).toMatchObject({ SEALED: 0, COMMITTED: 1 })
    await second.close()
  })

  it('keeps an OPEN Turn resumable across restart instead of inventing an interrupted terminal state', async () => {
    const directory = await mkdtemp(join(tmpdir(), 'dsh-turn-open-recovery-'))
    const first = new DshRemoteTurnUploadOutbox({
      directory, profileRef: 'web', key: Buffer.alloc(32, 8), controlPlane: backend(),
    })
    await first.activate(runtime)
    await first.capture('session-01', [
      entry('turn/start', 1),
      entry('assistant/chunk', 2, { chunk: { type: 'text-delta', index: 0, text: 'prefix' } }),
    ])
    expect(first.stats().OPEN).toBe(1)
    await first.close()
    const database = new DatabaseSync(join(directory, 'turn-upload.sqlite3'))
    database.exec(`
      UPDATE dsh_turn_upload_v2
      SET state = 'OPEN', event_count = 0, end_seq = 0, spool_bytes = 0
    `)
    database.close()

    const prepare = vi.fn(async () => ({
      upload_id: 'upload-interrupted', upload_url: 'https://oss.example.test/interrupted',
      upload_headers: {}, expires_at: 9_999_999_999_999,
    }))
    const second = new DshRemoteTurnUploadOutbox({
      directory, profileRef: 'web', key: Buffer.alloc(32, 8), controlPlane: backend({ prepare }),
      fetch: uploadCollector([]),
    })
    await second.activate(runtime)
    // The account-scoped durable OPEN row proves continuity; recovery repairs
    // stale SQLite counters from the spool before appending the suffix.
    await second.capture('session-01', [entry('turn/end', 3)])
    await second.drain()

    expect(prepare).toHaveBeenCalledWith(expect.objectContaining({
      turn_ref: 'turn:1:3', end_seq: 3, status: 'completed', event_count: 3,
    }), expect.any(AbortSignal))
    expect(second.stats().COMMITTED).toBe(1)
    await second.close()
  })

  it('discards a corrupt OPEN spool and its revision checkpoint so cold history can rebuild it', async () => {
    const directory = await mkdtemp(join(tmpdir(), 'dsh-turn-corrupt-open-'))
    const first = new DshRemoteTurnUploadOutbox({
      directory, profileRef: 'web', key: Buffer.alloc(32, 8), controlPlane: backend(),
    })
    await first.activate(runtime)
    await first.capture('session-01', [entry('turn/start', 1), entry('assistant/chunk', 2)])
    first.queueHistoryFinalization('session-01', 'revision-corrupt', 2)
    await first.close()
    const database = new DatabaseSync(join(directory, 'turn-upload.sqlite3'))
    const row = database.prepare(`
      SELECT spool_name FROM dsh_turn_upload_v2 WHERE state = 'OPEN'
    `).get() as unknown as { spool_name: string }
    database.close()
    await writeFile(join(directory, 'spool', row.spool_name), '{not-json}\n')

    const second = new DshRemoteTurnUploadOutbox({
      directory, profileRef: 'web', key: Buffer.alloc(32, 8), controlPlane: backend(),
    })
    await second.activate(runtime)
    expect(second.stats()).toEqual({ OPEN: 0, SEALED: 0, PREPARED: 0, UPLOADED: 0, COMMITTED: 0 })
    expect(second.needsHistoryRevision('session-01', 'revision-corrupt')).toBe(true)
    await second.close()
  })

  it('re-prepares when an UPLOADED commit finds an expired UploadIntent', async () => {
    const directory = await mkdtemp(join(tmpdir(), 'dsh-turn-intent-expired-'))
    let now = 1_000
    const prepare = vi.fn(async () => ({
      upload_id: `upload-${String(prepare.mock.calls.length)}`,
      upload_url: `https://oss.example.test/${String(prepare.mock.calls.length)}`,
      upload_headers: {}, expires_at: 100_000,
    }))
    let commitCalls = 0
    const commit = vi.fn(async () => {
      commitCalls += 1
      if (commitCalls === 1) throw new DshRemoteError('REMOTE_NOT_FOUND', 'intent expired')
      return {}
    })
    const outbox = new DshRemoteTurnUploadOutbox({
      directory, profileRef: 'web', key: Buffer.alloc(32, 9), now: () => now,
      controlPlane: backend({ prepare, commit }), fetch: uploadCollector([]), retryBaseMillis: 100,
    })
    await outbox.activate(runtime)
    await outbox.capture('session-01', [entry('turn/start', 1), entry('turn/end', 2)])
    await outbox.drain()
    expect(outbox.stats().SEALED).toBe(1)

    now = 2_000
    await outbox.drain()
    expect(prepare).toHaveBeenCalledTimes(2)
    expect(commit).toHaveBeenCalledTimes(2)
    expect(outbox.stats().COMMITTED).toBe(1)
    await outbox.close()
  })

  it('removes payload files left after a COMMITTED metadata crash window', async () => {
    const directory = await mkdtemp(join(tmpdir(), 'dsh-turn-committed-cleanup-'))
    const first = new DshRemoteTurnUploadOutbox({
      directory, profileRef: 'web', key: Buffer.alloc(32, 10),
      controlPlane: backend(), fetch: uploadCollector([]),
    })
    await first.activate(runtime)
    await first.capture('session-01', [entry('turn/start', 1), entry('turn/end', 2)])
    await first.drain()
    const database = new DatabaseSync(join(directory, 'turn-upload.sqlite3'))
    const row = database.prepare(`
      SELECT spool_name, object_name FROM dsh_turn_upload_v2 WHERE state = 'COMMITTED'
    `).get() as unknown as { spool_name: string; object_name: string }
    database.close()
    await first.close()

    const spoolPath = join(directory, 'spool', row.spool_name)
    const objectPath = join(directory, 'spool', row.object_name)
    await writeFile(spoolPath, 'orphan')
    await writeFile(objectPath, 'orphan')
    const second = new DshRemoteTurnUploadOutbox({
      directory, profileRef: 'web', key: Buffer.alloc(32, 10), controlPlane: backend(),
    })
    await second.activate(runtime)
    expect(existsSync(spoolPath)).toBe(false)
    expect(existsSync(objectPath)).toBe(false)
    await second.close()
  })

  it('rescans retained source journals when old Turn receipts expire instead of reusing an incomplete count', async () => {
    const directory = await mkdtemp(join(tmpdir(), 'dsh-journal-retention-'))
    let now = 1_000
    const options = { directory, profileRef: 'web', key: Buffer.alloc(32, 1), controlPlane: backend(), fetch: uploadCollector([]), now: () => now }
    const first = new DshRemoteTurnUploadOutbox(options)
    await first.activate(runtime)
    await first.capture('session-01', [entry('turn/start', 1), entry('turn/end', 2)])
    first.queueHistoryFinalization('session-01', 'revision-1', 2)
    await first.drain()
    expect(first.historyResumeSeq('session-01')).toBe(3)
    await first.close()

    now += 8 * 24 * 60 * 60_000
    const second = new DshRemoteTurnUploadOutbox(options)
    expect(second.stats().COMMITTED).toBe(0)
    expect(second.historyResumeSeq('session-01')).toBe(0)
    expect(second.needsHistoryRevision('session-01', 'revision-1')).toBe(true)
    await second.close()
  })

  it('streams a large raw event set without adding cold-generation or ordinal fields', async () => {
    const yieldSpy = vi.spyOn(globalThis, 'setImmediate')
    const directory = await mkdtemp(join(tmpdir(), 'dsh-turn-large-'))
    const prepare = vi.fn(async () => ({
      upload_id: `upload-${String(prepare.mock.calls.length)}`,
      upload_url: `https://oss.example.test/${String(prepare.mock.calls.length)}`,
      upload_headers: {}, expires_at: 9_999_999_999_999,
    }))
    const uploads: Buffer[] = []
    const outbox = new DshRemoteTurnUploadOutbox({
      directory, profileRef: 'web', key: Buffer.alloc(32, 1), controlPlane: backend({ prepare }), fetch: uploadCollector(uploads),
    })
    await outbox.activate(runtime)
    const large = [entry('turn/start', 1)]
    for (let seq = 2; seq < 100_002; seq += 1) {
      large.push(entry('assistant/chunk', seq, { turn: 1, step: 1, chunk: { type: 'text-delta', index: 0, text: 'x'.repeat(64) } }))
    }
    large.push(entry('turn/end', 100_002))
    await outbox.capture('session-large', large)
    await outbox.capture('session-live', [entry('turn/start', 20_000), entry('turn/end', 20_001)])
    await outbox.drain()

    const largePrepare = prepare.mock.calls.find(call => call[0].session_ref === 'session-large')?.[0]
    const live = prepare.mock.calls.find(call => call[0].session_ref === 'session-live')?.[0]
    expect(largePrepare).toMatchObject({ event_count: 100_002 })
    expect(largePrepare).not.toHaveProperty('history_generation')
    expect(largePrepare).not.toHaveProperty('ordinal')
    expect(largePrepare).not.toHaveProperty('part_count')
    expect(live).not.toHaveProperty('history_generation')
    expect(live).not.toHaveProperty('ordinal')
    const raw = uploads
      .map(value => JSON.parse(gunzipSync(value).toString('utf8')) as {
        turn: { turn_ref: string }
        presentation: { truncated?: boolean }
        events: unknown[]
      })
      .find(value => value.turn.turn_ref === 'turn:1:100002')!
    expect(raw.events).toHaveLength(100_002)
    expect(raw.presentation.truncated).toBe(true)
    expect(yieldSpy).toHaveBeenCalled()
    yieldSpy.mockRestore()
    await outbox.close()
  }, 30_000)
})

it('defers transferred sessions without starving another upload and resumes retained payloads on return', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'dsh-owner-outbox-'))
  let now = 1_000, owned = true
  const prepare = vi.fn(async () => ({ already_committed: true }))
  const onError = vi.fn(), complete = vi.fn(async () => ({}))
  const outbox = new DshRemoteTurnUploadOutbox({ directory, profileRef: 'web', key: Buffer.alloc(32, 1),
    now: () => now, controlPlane: backend({ prepare, complete }), onError,
    canUploadSession: id => id !== 'transferred' || owned,
  })
  try {
    await outbox.capture('transferred', [entry('turn/start', 1), entry('turn/end', 2)])
    outbox.queueHistoryFinalization('transferred', 'revision', 2)
    owned = false
    await outbox.activate(runtime)
    await outbox.capture('active', [entry('turn/start', 1), entry('turn/end', 2)])
    await outbox.drain()
    expect(prepare).toHaveBeenCalledTimes(1)
    expect(prepare).toHaveBeenCalledWith(expect.objectContaining({ session_ref: 'active' }), expect.any(AbortSignal))
    expect(onError).not.toHaveBeenCalled()
    expect(outbox.stats()).toMatchObject({ SEALED: 1, COMMITTED: 1 })
    owned = true; now += 30_001
    await outbox.drain()
    expect(outbox.stats()).toMatchObject({ SEALED: 0, COMMITTED: 2 })
    expect(complete).toHaveBeenCalledWith(expect.objectContaining({ session_ref: 'transferred' }), expect.any(AbortSignal))
  } finally { await outbox.close() }
})
