import { createHash } from 'node:crypto'
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { DshCloudImageSync, imageReferences, readCloudImage } from '../src/dsh-remote/cloud-images.js'
import { DshRemoteRuntimeStore } from '../src/dsh-remote/runtime-store.js'
import { DshRemoteSessionOwnershipStore } from '../src/dsh-remote/session-ownership-store.js'
import type { DshRemoteStatus } from '../src/dsh-remote/types.js'

const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jRz8AAAAASUVORK5CYII=', 'base64')
const sha = createHash('sha256').update(png).digest('hex')
const ref = { attachmentId: `sha256:${sha}`, mediaType: 'image/png', bytes: png.length, width: 1, height: 1 }
const timeline = [{ kind: 'user', data: { content: [{ type: 'image', attachment: ref }] } }]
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

function network() {
  const post = vi.fn(async (path: string, body: Record<string, unknown>) => {
    if (path.endsWith('/capabilities')) return { available: true }
    if (path.endsWith('/missing')) return { attachment_ids: [ref.attachmentId] }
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
    const valid = { event: { type: 'assistant/message', data: { message: { content: [{ type: 'image', attachment: ref }] } } } }
    expect(imageReferences([valid, valid, { event: { type: 'tool/call', data: timeline } }])).toHaveLength(1)
    expect(imageReferences([{ event: { type: 'tool/call', data: timeline } }])).toEqual([])
  })

  it('recovers a queued send after the desktop process restarts', async () => {
    const parent = root(), home = join(parent, 'dsh'), state = join(parent, 'queue')
    localImage(home)
    const request = network()
    const options = { request, home, environment: 'test', fetcher: request.fetcher,
      ownership: new DshRemoteSessionOwnershipStore(state, 'current'),
      directory: { read: async () => ({ nodes: [], complete: true, online: false }) } }
    const prior = new DshCloudImageSync(state, options)
    prior.capture('42', 'runtime_current', 'session_new', timeline)
    prior.close()
    const resumed = new DshCloudImageSync(state, options)
    try {
      await resumed.tick(status, signal())
      await resumed.tick(status, signal())
      expect(request.fetcher).toHaveBeenCalledTimes(1)
      expect(request.post).toHaveBeenCalledWith(expect.stringContaining('/commit'), expect.objectContaining({
        runtime_ref: 'runtime_current', session_ref: 'session_new', attachment_id: ref.attachmentId, width: 1, height: 1,
      }), expect.any(AbortSignal))
    } finally { resumed.close() }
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
    const request = network()
    const read = vi.fn(async () => ({ nodes: timeline as never[], complete: true, online: false }))
    const queue = new DshCloudImageSync(join(parent, 'queue'), { request, home, environment: 'test', fetcher: request.fetcher,
      ownership: new DshRemoteSessionOwnershipStore(join(parent, 'queue'), 'current'), directory: { read } })
    try {
      await queue.tick(status, signal())
      await queue.tick(status, signal())
      expect(read).toHaveBeenCalledTimes(1)
      expect(read).toHaveBeenCalledWith({ runtimeRef: runtime.runtimeRef, sessionRef: 'session_old', source: 'cloud' }, expect.any(AbortSignal))
      expect(request.post).toHaveBeenCalledWith(expect.stringContaining('/commit'), expect.objectContaining({
        runtime_ref: runtime.runtimeRef, session_ref: 'session_old', uploader_runtime_ref: 'runtime_current',
      }), expect.any(AbortSignal))
      const image = await readCloudImage(request, { runtime: runtime.runtimeRef, session: 'session_old' }, ref.attachmentId, signal(), request.fetcher)
      expect(image?.data).toBe(png.toString('base64'))
    } finally { queue.close() }
  })
})
