import { createHash } from 'node:crypto'
import { Context } from '@deepseek-ai/cordis'
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs'
import { DatabaseSync } from 'node:sqlite'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { DshCloudImageSync, imageReferences, readCloudImage } from '../src/dsh-remote/cloud-images.js'
import { DshRemoteRuntimeStore } from '../src/dsh-remote/runtime-store.js'
import { DshRemoteSessionOwnershipStore } from '../src/dsh-remote/session-ownership-store.js'
import LocalSessionAttachments from '../src/local-session-attachments.js'
import { LocalSessionOwnership } from '../src/local-session-ownership.js'
import { projectDshHistoryNodes } from '../src/dsh-remote/turn-projector.js'
import type { DshRemoteStatus } from '../src/dsh-remote/types.js'

const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAIAAACQd1PeAAAAKHRFWHRmaXh0dXJlAGQyOGE4YjIxMDZmNjRmMTI5OTI0YWE2ZjNmMWFiOThi7z1rFgAAAAxJREFUeJxjUI6YAAABrQEMEFL3HAAAAABJRU5ErkJggg==', 'base64')
const sha = createHash('sha256').update(png).digest('hex')
const ref = { attachmentId: `sha256:${sha}`, mediaType: 'image/png', bytes: png.length, width: 1, height: 1 }
const timeline = [{ kind: 'user', anchor_seq: 0, data: { content: [{ type: 'image', attachment: ref }] } }]
const historyImage = { type: 'event' as const, event: { type: 'user/message', seq: 0, time: 1, surfaceOp: 'append',
  data: { id: 'message', source: { kind: 'user' }, content: timeline[0]!.data.content } } }
const status: DshRemoteStatus = { contractVersion: 1, enabled: true, available: true, connected: true,
  accountId: '42', runtimeRef: 'runtime_current', desktopRef: 'desktop_shared', hostGeneration: 5, capabilities: [], revision: 1 }
const dirs: string[] = []
function root() {
  const path = mkdtempSync(join(tmpdir(), 'dsh-image-cloud-test-'))
  dirs.push(path)
  return path
}
function localImage(home: string) {
  const file = join(home, 'attachments', 'v1', 'objects', sha.slice(0, 2), sha)
  mkdirSync(dirname(file), { recursive: true })
  writeFileSync(file, png)
}
afterEach(() => { for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true }) })

function network(references?: (body: Record<string, unknown>) => unknown) {
  const post = vi.fn(async (path: string, body: Record<string, unknown>) => {
    if (path.endsWith('/capabilities')) return { available: true }
    if (path.endsWith('/references')) return references?.(body) ?? { items: [{ attachment_id: ref.attachmentId, source_seq: 0,
      media_type: ref.mediaType, bytes: ref.bytes, width: 1, height: 1 }], complete: true }
    if (path.endsWith('/missing')) return { attachment_ids: body.attachment_ids }
    if (path.endsWith('/prepare')) return { upload_url: 'https://objects.test.invalid/new', upload_headers: { 'Content-Type': 'image/png' } }
    if (path.endsWith('/commit')) return { ready: true, attachment_id: body.attachment_id }
    return { ready: true, attachment_id: ref.attachmentId, media_type: ref.mediaType, bytes: ref.bytes, width: 1, height: 1,
      download_url: 'https://objects.test.invalid/existing' }
  })
  const fetcher = vi.fn<typeof fetch>(async (_url, options) =>
    options?.method === 'PUT' ? new Response(null, { status: 200 }) : new Response(new Uint8Array(png), { status: 200 }))
  return { post, fetcher }
}
const signal = () => new AbortController().signal

describe('persistent DSH cloud images', () => {
  it('deduplicates message image blocks and ignores opaque tool arguments', () => {
    const valid = { event: { type: 'assistant/message', seq: 7, data: { message: { content: [{ type: 'image', attachment: ref }] } } } }
    expect(imageReferences([valid, valid, { event: { type: 'tool/call', data: timeline } }])).toHaveLength(1)
    expect(imageReferences([{ event: { type: 'tool/call', data: timeline } }])).toEqual([])
    const projected = projectDshHistoryNodes([{ type: 'event', event: {
      type: 'tool/call', seq: 2, time: 1, data: { callId: 'private', arguments: timeline },
    } }])
    expect(projected).toHaveLength(1)
    expect(imageReferences(projected)).toEqual([])
  })

  it('recovers a queued send after the desktop process restarts', async () => {
    const parent = root(), home = join(parent, 'dsh'), state = join(parent, 'queue')
    const ctx = new Context()
    const shared = new LocalSessionAttachments(ctx, { dshHome: join(parent, 'account-shared') })
    ctx.provide('arkmeLocalHistory', { attachmentHomes: () => [] } as never)
    const stored = await shared.saveImage({ data: png, mediaType: 'image/png' })
    const request = network()
    const options = { request, home, environment: 'test', fetcher: request.fetcher,
      readCurrentImage: shared.readImage.bind(shared),
      ownership: new DshRemoteSessionOwnershipStore(state, 'current'),
      directory: {} }
    const prior = new DshCloudImageSync(state, options)
    prior.capture('42', 'runtime_current', 'session_new', [{ ...historyImage,
      event: { ...historyImage.event, data: { ...historyImage.event.data, content: [{ type: 'image', attachment: stored }] } },
    }])
    prior.close()
    const resumed = new DshCloudImageSync(state, options)
    try {
      await resumed.tick(status, signal())
      await resumed.tick(status, signal())
      expect(request.fetcher).toHaveBeenCalledTimes(1)
      expect(request.post).toHaveBeenCalledWith(expect.stringContaining('/commit'), expect.objectContaining({
        runtime_ref: 'runtime_current', session_ref: 'session_new', attachment_id: stored.attachmentId, width: 1, height: 1, source_seq: 0,
      }), expect.any(AbortSignal))
    } finally { resumed.close(); await ctx.fiber.dispose() }
  })

  it('uses an account-scoped shared ownership database to discover the original session before reading its attachment', async () => {
    const parent = root(), home = join(parent, 'new'), source = join(parent, 'old')
    const ctx = new Context()
    const ownership = new LocalSessionOwnership(join(parent, 'account'), { accountId: '42', environment: 'test' })
    ownership.bindAddress('session_old', 'runtime_old')
    localImage(source)
    let discovered = false
    ctx.provide('arkmeLocalHistory', { attachmentHomes: () => discovered ? [source] : [] } as never)
    const shared = new LocalSessionAttachments(ctx, { dshHome: join(parent, 'account-shared') })
    const request = network()
    const discoverRetired = vi.fn(async (runtime: string, session: string) => {
      discovered = ownership.address(session) === runtime
      return discovered
    })
    const queuePath = join(parent, 'queue')
    const options = {
      home, request, environment: 'test', fetcher: request.fetcher, discoverRetired,
      readCurrentImage: shared.readImage.bind(shared),
      ownership: new DshRemoteSessionOwnershipStore(queuePath, 'current'),
      directory: { list: async () => ({ contractVersion: 1 as const, items: [
        { runtimeRef: 'runtime_remote', sessionRef: 'session_remote', sameDesktop: false },
        { runtimeRef: 'runtime_old', sessionRef: 'session_old', sameDesktop: true },
      ] as never[] }) },
    }
    const scanner = new DshCloudImageSync(queuePath, options)
    await scanner.tick(status, signal())
    expect(request.fetcher).not.toHaveBeenCalled()
    scanner.close()
    discovered = false
    const queue = new DshCloudImageSync(queuePath, options)
    try {
      await queue.tick(status, signal())
      expect(discoverRetired).toHaveBeenCalledTimes(2)
      expect(discoverRetired).toHaveBeenCalledWith('runtime_old', 'session_old', expect.any(AbortSignal))
      expect(request.post).toHaveBeenCalledWith(expect.stringContaining('/commit'), expect.objectContaining({
        runtime_ref: 'runtime_old', session_ref: 'session_old', uploader_runtime_ref: 'runtime_current', source_seq: 0,
      }), expect.any(AbortSignal))
    } finally { queue.close(); ownership.close(); await ctx.fiber.dispose() }
  })

  it('backfills an owned retired desktop directory without reassigning the session', async () => {
    const parent = root()
    const containers = join(parent, 'dsh-containers')
    const home = join(containers, `scope_${'a'.repeat(32)}`, 'dsh')
    const retired = join(containers, `scope_${'b'.repeat(32)}`, 'dsh')
    const state = join(retired, 'arkme-self', 'test')
    mkdirSync(home, { recursive: true })
    localImage(retired)
    const older = new DshRemoteRuntimeStore(state)
    await older.bindDesktop('42', { desktopRef: status.desktopRef! })
    const runtime = await older.activateRuntime({ accountId: '42', profileRef: 'retired', capabilities: [] })
    await new DshRemoteSessionOwnershipStore(state, 'retired').claimUnownedAndListOwned({
      accountId: '42', sessionRefs: ['session_old'], origin: 'existing-at-login',
    })
    await new DshRemoteSessionOwnershipStore(state, 'retired').claimUnownedAndListOwned({
      accountId: '43', sessionRefs: ['session_foreign'], origin: 'existing-at-login',
    })
    let now = Date.now()
    const clock = vi.spyOn(Date, 'now').mockImplementation(() => now)
    let pages = 0
    const request = network(body => {
      pages++
      if (pages === 1) return { items: [], next_cursor: { view: 'initial', archive: true } }
      if (pages === 2) {
        expect(body.cursor).toEqual({ view: 'initial', archive: true })
        throw Object.assign(new Error('history changed'), { code: 'REMOTE_PROJECTION_CONFLICT' })
      }
      if (pages === 3) {
        expect(body.cursor).toBeUndefined()
        return { items: [{ attachment_id: ref.attachmentId, source_seq: 200, history_view: 'legacy',
          media_type: ref.mediaType, bytes: ref.bytes, width: 1, height: 1 }], complete: true, revision: 'next' }
      }
      expect(body.known_revision).toBe('next')
      return { items: [], complete: true, revision: 'next' }
    })
    const queue = new DshCloudImageSync(join(parent, 'queue'), { request, home, environment: 'test', fetcher: request.fetcher,
      ownership: new DshRemoteSessionOwnershipStore(join(parent, 'queue'), 'current'), directory: {} })
    try {
      await queue.tick(status, signal())
      now += 12_000
      await queue.tick(status, signal())
      now += 12_000
      await queue.tick(status, signal())
      await queue.tick(status, signal())
      expect(request.post).toHaveBeenCalledWith(expect.stringContaining('/references'), { runtime_ref: runtime.runtimeRef, session_ref: 'session_old' }, expect.any(AbortSignal))
      expect(request.post).toHaveBeenCalledWith(expect.stringContaining('/commit'), expect.objectContaining({
        runtime_ref: runtime.runtimeRef, session_ref: 'session_old', uploader_runtime_ref: 'runtime_current', history_view: 'legacy',
      }), expect.any(AbortSignal))
      const image = await readCloudImage(request, { runtime: runtime.runtimeRef, session: 'session_old' }, ref.attachmentId, signal(), request.fetcher)
      expect(image?.data).toBe(png.toString('base64'))
    } finally { queue.close() }
  })
  it('scans the whole retired queue before repeating completed sessions', async () => {
    const parent = root()
    const containers = join(parent, 'dsh-containers')
    const home = join(containers, `scope_${'a'.repeat(32)}`, 'dsh')
    const retired = join(containers, `scope_${'b'.repeat(32)}`, 'dsh')
    const state = join(retired, 'arkme-self', 'test')
    const sessions = Array.from({ length: 8 }, (_, index) => `retired_${index}`)
    mkdirSync(home, { recursive: true })
    localImage(retired)
    const older = new DshRemoteRuntimeStore(state)
    await older.bindDesktop('42', { desktopRef: status.desktopRef! })
    await older.activateRuntime({ accountId: '42', profileRef: 'retired', capabilities: [] })
    await new DshRemoteSessionOwnershipStore(state, 'retired').claimUnownedAndListOwned({
      accountId: '42', sessionRefs: sessions, origin: 'existing-at-login',
    })
    let now = Date.now()
    const clock = vi.spyOn(Date, 'now').mockImplementation(() => now)
    const scanned: string[] = []
    const request = network(body => {
      const session = String(body.session_ref)
      if (session === 'shared') return { items: [], complete: true, revision: 'shared-cut' }
      if (body.known_revision !== undefined) {
        expect(body.known_revision).toBe(session)
        scanned.push('recheck:' + session)
        return { items: [], complete: true, revision: session }
      }
      scanned.push(session)
      return { items: [{ attachment_id: ref.attachmentId, source_seq: 200, media_type: ref.mediaType,
        bytes: ref.bytes, width: 1, height: 1 }], complete: true, revision: session }
    })
    const queue = new DshCloudImageSync(join(parent, 'queue'), { request, home, environment: 'test', fetcher: request.fetcher,
      ownership: new DshRemoteSessionOwnershipStore(join(parent, 'queue'), 'current'),
      discoverRetired: async () => true,
      directory: { list: async () => ({ contractVersion: 1, items: [
        { runtimeRef: 'runtime_shared', sessionRef: 'shared', sameDesktop: true },
      ] as never[] }) },
    })
    try {
      for (let i = 0; i < 26; i++) {
        await queue.tick(status, signal())
        now += 12_000
      }
      expect(scanned.slice(0, sessions.length)).toEqual(sessions)
      expect(scanned).toContain('recheck:retired_7')
      expect(request.post).toHaveBeenCalledWith(expect.stringContaining('/commit'), expect.objectContaining({
        session_ref: 'retired_7', source_seq: 200,
      }), expect.any(AbortSignal))
    } finally { queue.close(); clock.mockRestore() }
  })

  it('rechecks published references for its current session after the upload queue restarts', async () => {
    const parent = root(), home = join(parent, 'dsh'), state = join(parent, 'queue')
    localImage(home)
    const ownership = new DshRemoteSessionOwnershipStore(state, 'current')
    await ownership.claimUnownedAndListOwned({
      accountId: '42', sessionRefs: ['session_new'], origin: 'observed-while-active',
    })
    const request = network(body => {
      expect(body.runtime_ref).toBe('runtime_current')
      expect(body.session_ref).toBe('session_new')
      return { items: [{ attachment_id: ref.attachmentId, source_seq: 200, history_view: 'legacy',
        media_type: ref.mediaType, bytes: ref.bytes, width: 1, height: 1 }], complete: true, revision: 'published-legacy' }
    })
    const options = { request, home, environment: 'test', ownership, fetcher: request.fetcher,
      directory: { list: async () => ({ contractVersion: 1 as const, items: [
        { runtimeRef: 'runtime_current', sessionRef: 'session_new', sameDesktop: true },
      ] as never[] }) } }
    const first = new DshCloudImageSync(state, options)
    first.capture('42', 'runtime_current', 'session_new', [historyImage])
    // Complete the first transfer while the catalog is temporarily unavailable.
    const list = options.directory.list
    options.directory.list = async () => ({ contractVersion: 1, items: [] })
    await first.tick(status, signal())
    first.close()
    expect(request.fetcher).toHaveBeenCalledTimes(1)

    options.directory.list = list
    const restarted = new DshCloudImageSync(state, options)
    try {
      await restarted.tick(status, signal())
      await restarted.tick(status, signal())
      expect(request.post).toHaveBeenCalledWith(expect.stringContaining('/references'), {
        runtime_ref: 'runtime_current', session_ref: 'session_new',
      }, expect.any(AbortSignal))
      expect(request.fetcher).toHaveBeenCalledTimes(1)
    } finally { restarted.close() }
  })

  it('sets busy_timeout=3000, migrates completed_at, prunes expired/excess completed jobs while preserving pending jobs, and keeps tick single-flight and cancellable', async () => {
    const parent = root(), home = join(parent, 'dsh'), state = join(parent, 'queue')
    mkdirSync(state, { recursive: true })
    const dbPath = join(state, 'images.sqlite3')
    // Seed a legacy schema without completed_at column.
    const legacy = new DatabaseSync(dbPath)
    legacy.exec(`
      CREATE TABLE image_jobs (
        id INTEGER PRIMARY KEY, account TEXT NOT NULL, runtime_ref TEXT NOT NULL,
        session_ref TEXT NOT NULL, home TEXT NOT NULL, attachment_id TEXT NOT NULL,
        image TEXT NOT NULL, priority INTEGER NOT NULL DEFAULT 0, attempts INTEGER NOT NULL DEFAULT 0,
        retry_at INTEGER NOT NULL DEFAULT 0, complete INTEGER NOT NULL DEFAULT 0, last_error_code TEXT,
        UNIQUE(account, runtime_ref, session_ref, attachment_id, home)
      );
      INSERT INTO image_jobs(account, runtime_ref, session_ref, home, attachment_id, image, complete)
      VALUES ('42', 'r', 's', '${home.replace(/'/g, "''")}', 'sha256:${'1'.repeat(64)}', '{}', 1);
    `)
    legacy.close()

    let releaseCap!: () => void
    let capCalls = 0
    const request = {
      post: vi.fn(async (path: string) => {
        if (path.endsWith('/capabilities')) {
          capCalls++
          await new Promise<void>(resolve => { releaseCap = resolve })
          return { available: false }
        }
        return { items: [], complete: true }
      }),
    }
    const sync = new DshCloudImageSync(state, {
      request, home, environment: 'test',
      ownership: new DshRemoteSessionOwnershipStore(state, 'current'),
      directory: {},
    })
    const db = new DatabaseSync(dbPath)
    try {
      expect(Number((sync as unknown as { db: DatabaseSync }).db.prepare('PRAGMA busy_timeout').get()?.timeout)).toBe(3000)
      // Existing completed row is backfilled instead of dropped on upgrade.
      expect(Number(db.prepare('SELECT COUNT(*) AS n FROM image_jobs WHERE complete=1').get()?.n)).toBe(1)
      const now = Date.now()
      db.exec('BEGIN IMMEDIATE')
      const insert = db.prepare('INSERT INTO image_jobs(account, runtime_ref, session_ref, home, attachment_id, image, complete, completed_at) VALUES (?,?,?,?,?,?,?,?)')
      // 1 expired completed row (8 days old) + 1 pending row (must never be pruned) + 2005 fresh completed rows.
      insert.run('42', 'r', 's', home, `sha256:${'0'.repeat(64)}`, '{}', 1, now - 8 * 24 * 60 * 60_000)
      insert.run('42', 'r', 's', home, `sha256:${'f'.repeat(64)}`, '{}', 0, null)
      for (let i = 1; i <= 2005; i++) {
        insert.run('42', 'r', 's', home, `sha256:${i.toString(16).padStart(64, '0')}`, '{}', 1, now + i)
      }
      db.exec('COMMIT')
      sync.close()

      const reopened = new DshCloudImageSync(state, {
        request, home, environment: 'test',
        ownership: new DshRemoteSessionOwnershipStore(state, 'current'),
        directory: {},
      })
      try {
        expect(Number(db.prepare('SELECT COUNT(*) AS n FROM image_jobs WHERE complete=1').get()?.n)).toBe(2000)
        expect(Number(db.prepare('SELECT COUNT(*) AS n FROM image_jobs WHERE complete=0').get()?.n)).toBe(1)
        expect(db.prepare('SELECT 1 FROM image_jobs WHERE attachment_id=?').get(`sha256:${'0'.repeat(64)}`)).toBeUndefined()
        // Concurrent tick() calls share a single in-flight probe and close() aborts cleanly.
        const firstTick = reopened.tick(status, signal())
        const secondTick = reopened.tick(status, signal())
        expect(capCalls).toBe(1)
        reopened.close()
        releaseCap()
        await Promise.all([firstTick, secondTick])
      } finally { reopened.close() }
    } finally { db.close(); sync.close() }
  })

  it('backfills NULL completed_at even when column already exists and batch-filters already-uploaded cloud references without flooding the queue', async () => {
    const parent = root(), home = join(parent, 'dsh'), state = join(parent, 'queue')
    mkdirSync(state, { recursive: true })
    const dbPath = join(state, 'images.sqlite3')
    const ownership = new DshRemoteSessionOwnershipStore(state, 'current')
    await ownership.claimUnownedAndListOwned({
      accountId: '42', sessionRefs: ['session_new'], origin: 'observed-while-active',
    })
    // Seed a DB where completed_at column ALREADY exists (interrupted migration) with NULL on a complete=1 row and one complete=0 row.
    const seeded = new DatabaseSync(dbPath)
    seeded.exec(`
      CREATE TABLE image_jobs (
        id INTEGER PRIMARY KEY, account TEXT NOT NULL, runtime_ref TEXT NOT NULL,
        session_ref TEXT NOT NULL, home TEXT NOT NULL, attachment_id TEXT NOT NULL,
        image TEXT NOT NULL, priority INTEGER NOT NULL DEFAULT 0, attempts INTEGER NOT NULL DEFAULT 0,
        retry_at INTEGER NOT NULL DEFAULT 0, complete INTEGER NOT NULL DEFAULT 0, last_error_code TEXT,
        completed_at INTEGER,
        UNIQUE(account, runtime_ref, session_ref, attachment_id, home)
      );
      INSERT INTO image_jobs(account, runtime_ref, session_ref, home, attachment_id, image, complete, completed_at)
      VALUES ('42', 'r', 's', '${home.replace(/'/g, "''")}', 'sha256:${'a'.repeat(64)}', '{}', 1, NULL);
      INSERT INTO image_jobs(account, runtime_ref, session_ref, home, attachment_id, image, complete, completed_at)
      VALUES ('42', 'r', 's', '${home.replace(/'/g, "''")}', 'sha256:${'b'.repeat(64)}', '{}', 0, NULL);
    `)
    seeded.close()

    // Prepare 2,000 already-uploaded cloud references across pages + 1 genuinely missing tail image (real `ref.attachmentId`).
    localImage(home)
    let pageIdx = 0
    const totalUploaded = 2000
    const missingBatches: number[] = []
    const request = {
      post: vi.fn(async (path: string, body: Record<string, unknown>) => {
        if (path.endsWith('/capabilities')) return { available: true }
        if (path.endsWith('/references')) {
          const start = pageIdx * 64
          pageIdx += 1
          const items: Array<Record<string, unknown>> = []
          for (let i = start; i < Math.min(totalUploaded, start + 64); i++) {
            items.push({
              attachment_id: `sha256:${(i + 1).toString(16).padStart(64, '0')}`,
              source_seq: i, media_type: 'image/png', bytes: png.length, width: 1, height: 1,
            })
          }
          if (start + 64 >= totalUploaded) {
            items.push({ attachment_id: ref.attachmentId, source_seq: totalUploaded, media_type: 'image/png', bytes: png.length, width: 1, height: 1 })
            return { items, complete: true, revision: 'rev-final' }
          }
          return { items, next_cursor: { view: 'active', offset: start + 64 } }
        }
        if (path.endsWith('/missing')) {
          const ids = body.attachment_ids as string[]
          missingBatches.push(ids.length)
          return { attachment_ids: ids.filter(id => id === ref.attachmentId) }
        }
        if (path.endsWith('/prepare')) return { upload_url: 'https://objects.test.invalid/new', upload_headers: { 'Content-Type': 'image/png' } }
        if (path.endsWith('/commit')) return { ready: true, attachment_id: body.attachment_id }
        throw new Error(`unexpected ${path}`)
      }),
    }
    const fetcher = vi.fn<typeof fetch>(async () => new Response(null, { status: 200 }))
    let now = Date.now()
    const clock = vi.spyOn(Date, 'now').mockImplementation(() => now)
    const queue = new DshCloudImageSync(state, {
      request, home, environment: 'test', ownership, fetcher,
      directory: { list: async () => ({ contractVersion: 1 as const, items: [{ runtimeRef: 'runtime_current', sessionRef: 'session_new', sameDesktop: true }] as never[] }) },
    })
    const db = new DatabaseSync(dbPath)
    try {
      const backfilled = db.prepare('SELECT completed_at FROM image_jobs WHERE attachment_id=?').get(`sha256:${'a'.repeat(64)}`) as { completed_at: number | null }
      expect(backfilled.completed_at).not.toBeNull()
      expect(Number(db.prepare('SELECT COUNT(*) AS n FROM image_jobs WHERE complete=0').get()?.n)).toBe(1)

      // Walk all reference pages (each <= 64 items). Only the single truly missing image may be enqueued and uploaded.
      for (let i = 0; i < 34; i++) {
        await queue.tick(status, signal())
        now += 12_000
      }
      expect(missingBatches.every(size => size <= 64)).toBe(true)
      expect(fetcher).toHaveBeenCalledTimes(1)
      expect(db.prepare('SELECT attachment_id FROM image_jobs WHERE complete=1 AND session_ref=?').all('session_new')).toEqual([{ attachment_id: ref.attachmentId }])
    } finally {
      clock.mockRestore()
      db.close()
      queue.close()
    }
  })

  it('refreshes complete=0 pending rows with authoritative legacy history_view and source_seq while skipping complete=1 and already-uploaded pruned items', async () => {
    const parent = root(), home = join(parent, 'dsh'), state = join(parent, 'queue')
    localImage(home)
    const ownership = new DshRemoteSessionOwnershipStore(state, 'current')
    await ownership.claimUnownedAndListOwned({
      accountId: '42', sessionRefs: ['session_new'], origin: 'observed-while-active',
    })
    const alreadyDoneId = `sha256:${'c'.repeat(64)}`
    const prunedCloudId = `sha256:${'d'.repeat(64)}`
    const commitBodies: Array<Record<string, unknown>> = []
    const missingChecked: string[][] = []
    const request = {
      post: vi.fn(async (path: string, body: Record<string, unknown>) => {
        if (path.endsWith('/capabilities')) return { available: true }
        if (path.endsWith('/references')) {
          return {
            items: [
              { attachment_id: ref.attachmentId, source_seq: 200, history_view: 'legacy', media_type: ref.mediaType, bytes: ref.bytes, width: 1, height: 1 },
              { attachment_id: alreadyDoneId, source_seq: 10, media_type: ref.mediaType, bytes: ref.bytes, width: 1, height: 1 },
              { attachment_id: prunedCloudId, source_seq: 11, media_type: ref.mediaType, bytes: ref.bytes, width: 1, height: 1 },
            ],
            complete: true,
            revision: 'rev-legacy',
          }
        }
        if (path.endsWith('/missing')) {
          const ids = body.attachment_ids as string[]
          missingChecked.push(ids)
          return { attachment_ids: ids.filter(id => id === ref.attachmentId) }
        }
        if (path.endsWith('/prepare')) return { upload_url: 'https://objects.test.invalid/legacy', upload_headers: { 'Content-Type': 'image/png' } }
        if (path.endsWith('/commit')) {
          commitBodies.push(body)
          return { ready: true, attachment_id: body.attachment_id }
        }
        throw new Error(`unexpected ${path}`)
      }),
    }
    const fetcher = vi.fn<typeof fetch>(async () => new Response(null, { status: 200 }))
    const queue = new DshCloudImageSync(state, {
      request, home, environment: 'test', ownership, fetcher,
      directory: { list: async () => ({ contractVersion: 1 as const, items: [{ runtimeRef: 'runtime_current', sessionRef: 'session_new', sameDesktop: true }] as never[] }) },
    })
    const db = new DatabaseSync(join(state, 'images.sqlite3'))
    try {
      // Simulate a realtime-captured complete=0 row (seq=0, no history_view) AND an already-completed row.
      queue.capture('42', 'runtime_current', 'session_new', [historyImage])
      db.prepare('INSERT INTO image_jobs(account, runtime_ref, session_ref, home, attachment_id, image, complete, completed_at) VALUES (?,?,?,?,?,?,1,?)')
        .run('42', 'runtime_current', 'session_new', home, alreadyDoneId, JSON.stringify({ ...ref, attachmentId: alreadyDoneId, sourceSeq: 10 }), Date.now())

      // First tick runs drain AFTER scan? Drain runs before scan, so force pending retry_at future for tick 1 so scan runs first!
      db.prepare('UPDATE image_jobs SET retry_at=? WHERE attachment_id=?').run(Date.now() + 60_000, ref.attachmentId)
      await queue.tick(status, signal())

      // Only the untracked prunedCloudId should hit /missing during scan; alreadyDoneId stays skipped; ref is refreshed in place!
      expect(missingChecked).toEqual([[prunedCloudId]])
      const refreshed = db.prepare('SELECT image, complete FROM image_jobs WHERE attachment_id=?').get(ref.attachmentId) as { image: string; complete: number }
      expect(refreshed.complete).toBe(0)
      expect(JSON.parse(refreshed.image)).toMatchObject({ historyView: 'legacy', sourceSeq: 200 })
      expect(db.prepare('SELECT 1 FROM image_jobs WHERE attachment_id=?').get(prunedCloudId)).toBeUndefined()

      // Allow drain to upload the refreshed job and verify it commits using history_view='legacy' and source_seq=200.
      db.prepare('UPDATE image_jobs SET retry_at=0 WHERE attachment_id=?').run(ref.attachmentId)
      await queue.tick(status, signal())
      expect(commitBodies).toHaveLength(1)
      expect(commitBodies[0]).toMatchObject({ attachment_id: ref.attachmentId, history_view: 'legacy', source_seq: 200 })
    } finally {
      db.close()
      queue.close()
    }
  })

})
