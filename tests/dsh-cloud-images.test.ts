import { createHash } from 'node:crypto'
import { Context } from '@deepseek-ai/cordis'
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs'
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

})
