import { mkdtemp, readFile, rm, stat } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { ArkmeSessionStore } from '../src/keychain-store.js'
import { prepareAskDshNotes } from '../src/client/ask-dsh-notes.js'
import { FileTransfers, type FileTransferPorts } from '../src/services/file-transfers.js'
import { MediaService } from '../src/services/media-service.js'
import { OriginalFileStore, originalFileKey } from '../src/services/original-file-store.js'
import { ProfileService } from '../src/services/profile-service.js'
import { ServiceRuntime, type ArkmeServiceConfig, type StateStore } from '../src/services/service.js'
import type { ArkmeContentBlock, ArkmeMessageSnapshotDetail, ArkmeTimelineItem } from '../src/types.js'

const config: ArkmeServiceConfig = {
  environment: 'test',
  authBaseUrl: 'https://auth.test',
  subjectBaseUrl: 'https://subject.test',
  recordBaseUrl: 'https://record.test',
  chatBaseUrl: 'https://chat.test',
  botBaseUrl: 'https://bot.test',
  imBaseUrl: 'https://im.test',
  webrtcBaseUrl: 'https://webrtc.test',
  worldBaseUrl: 'https://world.test',
  relationBaseUrl: 'https://relation.test',
  intelligentBaseUrl: 'https://intelligent.test',
  routePath: '/arkme-self/api',
  audioBaseUrl: 'https://audio.test',
  requestTimeoutMs: 5_000,
  maxTextLength: 20_000,
  geetestCaptchaId: 'captcha-test-id-1234567890',
  interwovenMomentsEnabled: true,
}

const PNG_BYTES = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00, 0x00, 0x0d])

const cleanupDirs: string[] = []
afterEach(async () => {
  vi.useRealTimers()
  vi.restoreAllMocks()
  for (const dir of cleanupDirs.splice(0)) {
    await rm(dir, { recursive: true, force: true })
  }
})

function sessionStore(userId = 42): ArkmeSessionStore {
  return {
    async read() { return { userId, accessToken: 'access-token', refreshToken: 'refresh-token' } },
    async write() {},
    async delete() {},
  }
}

describe('ordinary chat/record multi-image fetch optimizations', () => {
  it('streams more than 10 concurrent source-bound images without hitting default 10-burst or 4-slot throttling', async () => {
    let active = 0
    let peak = 0
    const releases: Array<() => void> = []
    const fetchImpl = vi.fn(async () => {
      active += 1
      peak = Math.max(peak, active)
      await new Promise<void>(resolve => { releases.push(resolve) })
      active -= 1
      return new Response('img', {
        status: 200,
        headers: { 'content-type': 'image/png', 'content-length': '3', 'X-Jotmo-Source-Stream': '1' },
      })
    }) as unknown as typeof fetch

    const runtime = new ServiceRuntime(config, sessionStore(), {} as StateStore, fetchImpl)
    try {
      const pending = Array.from({ length: 16 }, (_, index) =>
        runtime.authenticatedRecordSourceStream({ attachment: `att-${String(index)}` }, { expectedUserId: 42 })
          .then(async response => await response.text()),
      )
      await vi.waitFor(() => expect(releases).toHaveLength(12))
      expect(peak).toBe(12)
      for (const release of releases.splice(0)) release()
      await vi.waitFor(() => expect(releases).toHaveLength(4))
      for (const release of releases.splice(0)) release()
      const results = await Promise.all(pending)
      expect(results).toHaveLength(16)
      expect(results.every(text => text === 'img')).toBe(true)
    } finally {
      runtime.dispose()
    }
  })

  it('downloads more than 12 signed images concurrently on the oss service without hitting default burst throttling', async () => {
    let active = 0
    let peak = 0
    const releases: Array<() => void> = []
    const fetchImpl = vi.fn(async () => {
      active += 1
      peak = Math.max(peak, active)
      await new Promise<void>(resolve => { releases.push(resolve) })
      active -= 1
      return new Response(PNG_BYTES, { status: 200, headers: { 'content-type': 'image/png' } })
    }) as unknown as typeof fetch

    const runtime = new ServiceRuntime(config, sessionStore(), {} as StateStore, fetchImpl)
    const media = new MediaService(runtime, new ProfileService(runtime), {} as never, { recordUid: () => '' })
    try {
      const pending = Array.from({ length: 16 }, (_, index) =>
        media.downloadSignedImage(
          new URL(`https://jotmo-media.senguo.me/photos/${String(index)}.png?auth_key=9999999999-0-0-sig`),
          1024 * 1024,
          undefined,
          'user:42',
        ),
      )
      await vi.waitFor(() => expect(releases).toHaveLength(8))
      expect(peak).toBe(8)
      for (const release of releases.splice(0)) release()
      await vi.waitFor(() => expect(releases).toHaveLength(8))
      for (const release of releases.splice(0)) release()
      const images = await Promise.all(pending)
      expect(images).toHaveLength(16)
      expect(images.every(image => image.mediaType === 'image/png')).toBe(true)
    } finally {
      media.dispose()
      runtime.dispose()
    }
  })

  it('caches trusted 302 CDN redirects and falls back cleanly when a cached CDN target expires', async () => {
    let cdnExpired = false
    const calls: string[] = []
    const originUrl = 'https://jotmo-userfiles-test.oss-cn-hangzhou.aliyuncs.com/photos/multi.jpg?x-oss-signature=sig'
    let redirectVersion = 1
    const fetchImpl = vi.fn(async (input: URL | RequestInfo) => {
      const url = input instanceof URL ? input.toString() : typeof input === 'string' ? input : input.url
      calls.push(url)
      if (url === originUrl) {
        const exp = Math.floor(Date.now() / 1000) + 600
        return new Response(null, {
          status: 302,
          headers: { Location: `https://jotmo-media.senguo.me/photos/multi.jpg?auth_key=${String(exp)}-0-0-v${String(redirectVersion)}` },
        })
      }
      if (cdnExpired && url.includes('-v1')) {
        return new Response(null, { status: 403 })
      }
      return new Response('jpeg-bytes', { status: 200, headers: { 'content-type': 'image/jpeg' } })
    }) as unknown as typeof fetch

    const runtime = new ServiceRuntime(config, sessionStore(), {} as StateStore, fetchImpl)
    const media = new MediaService(runtime, new ProfileService(runtime), {} as never, { recordUid: () => '' })
    try {
      const blocks = media.richContentBlocks({
        media_display_items: [{ file_asset_uid: 'img-1', file_kind: 1, file_name: 'multi.jpg', mime_type: 'image/jpeg', preview_url: originUrl, size: 10 }],
      }, 42)
      const ref = blocks[0]!.mediaRef

      expect(await (await media.fetchMedia(ref)).response.text()).toBe('jpeg-bytes')
      expect(calls).toHaveLength(2)

      // Second fetch reuses cached CDN target directly (no origin 302 hop).
      expect(await (await media.fetchMedia(ref)).response.text()).toBe('jpeg-bytes')
      expect(calls).toHaveLength(3)
      expect(calls[2]).toContain('https://jotmo-media.senguo.me/photos/multi.jpg')

      // If cached CDN target returns 403, evicts and re-resolves via origin 302.
      cdnExpired = true
      redirectVersion = 2
      expect(await (await media.fetchMedia(ref)).response.text()).toBe('jpeg-bytes')
      expect(calls.at(-1)).toContain('-v2')
    } finally {
      media.dispose()
      runtime.dispose()
    }
  })

  it('evicts aborted waiters from withImageDownloadPermit immediately without consuming a permit', async () => {
    const runtime = new ServiceRuntime(config, sessionStore(), {} as StateStore, vi.fn())
    const media = new MediaService(runtime, new ProfileService(runtime), {} as never, { recordUid: () => '' })
    const releases: Array<() => void> = []
    try {
      const active = Array.from({ length: 4 }, () =>
        media.withImageDownloadPermit(async () => {
          await new Promise<void>(resolve => { releases.push(resolve) })
          return 'ok'
        }),
      )
      await vi.waitFor(() => expect(releases).toHaveLength(4))

      const cancelled = new AbortController()
      const abortedOperation = vi.fn(async () => 'never')
      const waitingAborted = media.withImageDownloadPermit(abortedOperation, cancelled.signal)
      const waitingLive = media.withImageDownloadPermit(async () => 'live')

      cancelled.abort(new DOMException('Cancelled', 'AbortError'))
      await expect(waitingAborted).rejects.toMatchObject({ name: 'AbortError' })
      expect(abortedOperation).not.toHaveBeenCalled()

      releases[0]!()
      await expect(waitingLive).resolves.toBe('live')
      for (const release of releases.slice(1)) release()
      await Promise.all(active)
    } finally {
      media.dispose()
      runtime.dispose()
    }
  })

  it('reuses cached OSS STS credentials across concurrent legacy image reads', async () => {
    let stsCalls = 0
    const fetchImpl = vi.fn(async (input: URL | RequestInfo) => {
      const url = String(input)
      if (url.includes('/api/v1/synch/get/sts-credentials')) {
        stsCalls += 1
        return new Response(JSON.stringify({
          code: 200,
          data: {
            access_key_id: 'ak',
            access_key_secret: 'sk',
            security_token: 'sts',
            expiration: new Date(Date.now() + 10 * 60_000).toISOString(),
          },
        }), { status: 200, headers: { 'content-type': 'application/json' } })
      }
      return new Response(PNG_BYTES, { status: 200, headers: { 'content-type': 'image/png' } })
    }) as unknown as typeof fetch

    const runtime = new ServiceRuntime(config, sessionStore(), {} as StateStore, fetchImpl)
    const media = new MediaService(runtime, new ProfileService(runtime), {} as never, { recordUid: () => '' })
    try {
      const results = await Promise.all([
        media.readImage('42_legacy-photo-1.png'),
        media.readImage('42_legacy-photo-2.png'),
        media.readImage('42_legacy-photo-3.png'),
        media.readImage('42_legacy-photo-4.png'),
      ])
      expect(results).toHaveLength(4)
      expect(stsCalls).toBe(1)
    } finally {
      media.dispose()
      runtime.dispose()
    }
  })

  it('queues more than 2 concurrent FileTransfers receptions (peak 4) and throttles cache-hit state writes', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'arkme-multi-reception-'))
    cleanupDirs.push(dir)
    let active = 0
    let peak = 0
    const releases: Array<() => void> = []
    const ports: FileTransferPorts = {
      currentUser: async () => 42,
      validateSource: async () => {},
      upload: async () => { throw new Error('unused') },
      send: async () => { throw new Error('unused') },
      fetchMedia: vi.fn(async (ref: string) => {
        active += 1
        peak = Math.max(peak, active)
        await new Promise<void>(resolve => { releases.push(resolve) })
        active -= 1
        const payload = `bytes:${ref}`
        return {
          response: new Response(payload, { status: 200, headers: { 'content-length': String(Buffer.byteLength(payload)) } }),
          descriptor: { fileName: `${ref.slice(-6)}.png`, mimeType: 'image/png', size: Buffer.byteLength(payload) },
        }
      }),
    }
    const owner = new FileTransfers(dir, ports, 10 * 1024 * 1024)
    try {
      const refs = Array.from({ length: 6 }, (_, i) => `arkme-media-v1.00000000-0000-4000-8000-00000000000${String(i)}`)
      const started = await Promise.all(refs.map(ref => owner.reception(ref, true)))
      expect(started.every(item => item.state === 'receiving')).toBe(true)

      await vi.waitFor(() => expect(releases).toHaveLength(4))
      expect(peak).toBe(4)
      for (const release of releases.splice(0)) release()
      await vi.waitFor(() => expect(releases).toHaveLength(2))
      for (const release of releases.splice(0)) release()
      await owner.settled()

      const ready = await Promise.all(refs.map(ref => owner.reception(ref)))
      expect(ready.every(item => item.state === 'ready' && item.file !== undefined)).toBe(true)

      const statePath = join(dir, '42', 'state.json')
      const before = await stat(statePath)
      const persisted = JSON.parse(await readFile(statePath, 'utf8')) as { originals: Record<string, string> }
      expect(Object.keys(persisted.originals)).toHaveLength(6)

      // Immediate cache-hit reception should not rewrite state.json on every access.
      await owner.reception(refs[0]!, false)
      const after = await stat(statePath)
      expect(after.mtimeMs).toBe(before.mtimeMs)
    } finally {
      owner.dispose()
    }
  })

  it('captures original bytes with pipelined writes and populates the verified cache immediately', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'arkme-original-pipeline-'))
    cleanupDirs.push(dir)
    const runtime = { config: { environment: 'test', fileStateDirectory: dir } }
    const store = new OriginalFileStore(runtime as never)
    const url = new URL('https://jotmo-media.senguo.me/photos/large.png?auth_key=1-0-0-abc')
    const key = originalFileKey('test', 11, url)!
    const chunks = [new Uint8Array([1, 2, 3, 4]), new Uint8Array([5, 6, 7, 8])]
    const source = new ReadableStream<Uint8Array>({
      start(controller) {
        for (const chunk of chunks) controller.enqueue(chunk)
        controller.close()
      },
    })
    const captured = await store.capture(11, key, new Response(source, { headers: { 'content-length': '8' } }), 8)
    const received = new Uint8Array(await captured.arrayBuffer())
    expect(Array.from(received)).toEqual([1, 2, 3, 4, 5, 6, 7, 8])
    const cached = await store.read(11, key, 8)
    expect(cached?.size).toBe(8)
  })

  it('downloads up to four Ask DSH attachments concurrently while preserving file order', async () => {
    let active = 0
    let peak = 0
    const releases: Array<() => void> = []
    const blocks: ArkmeContentBlock[] = Array.from({ length: 6 }, (_, i) => ({
      kind: 'image', fileAssetUid: `asset-${String(i)}`, fileName: `photo-${String(i)}.png`,
      originalRef: `orig-${String(i)}`, mediaRef: `media-${String(i)}`, mimeType: 'image/png', size: 4, sortOrder: i,
    }))
    const item: ArkmeTimelineItem = {
      itemUid: 'rec-1', title: '多图快记', textContent: '多图内容', messageActionRef: 'act-1',
      senderName: '我', isMe: true, sendAtMillis: 1000, status: 1, contentBlocks: blocks,
    }
    const detail = async (): Promise<ArkmeMessageSnapshotDetail> => ({
      itemUid: 'rec-1', textContent: '多图内容', backgroundSound: 'unknown', contentBlocks: blocks,
    })
    const pending = prepareAskDshNotes([item], {
      detail,
      original: async block => {
        active += 1
        peak = Math.max(peak, active)
        await new Promise<void>(resolve => { releases.push(resolve) })
        active -= 1
        return new Blob([block.fileName])
      },
    }, new AbortController().signal)

    await vi.waitFor(() => expect(releases).toHaveLength(4))
    expect(peak).toBe(4)
    releases[3]!(); releases[2]!(); releases[1]!(); releases[0]!()
    await vi.waitFor(() => expect(releases).toHaveLength(6))
    releases[5]!(); releases[4]!()
    const files = await pending
    expect(files.map(file => file.name)).toEqual([
      '快记摘录.md', 'photo-0.png', 'photo-1.png', 'photo-2.png', 'photo-3.png', 'photo-4.png', 'photo-5.png',
    ])
  })
})
