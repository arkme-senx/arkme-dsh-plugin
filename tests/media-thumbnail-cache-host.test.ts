import { DatabaseSync } from 'node:sqlite'
import { mkdtemp, rm, stat, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { MediaThumbnailCache } from '../src/media-thumbnail-cache.js'
import { parseImageDimensions, deriveGalleryThumbnail } from '../src/services/media-thumbnail-deriver.js'
import { ArkmeLocalDatabase } from '../src/local-database.js'
import { ArkmeStateStore } from '../src/state-store.js'
import { TeamAppService } from '../src/services/team-app-service.js'
import { WorldService } from '../src/services/world-service.js'
import { createArkmeTeamMediaHandler } from '../src/rich-media-routes.js'
import type { IncomingMessage, ServerResponse } from 'node:http'

// Minimal valid 1x1 PNG (67 bytes)
const TINY_PNG = Uint8Array.from(Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==',
  'base64',
))

function makePngHeader(width: number, height: number): Uint8Array {
  const bytes = new Uint8Array(24)
  bytes.set([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a], 0)
  bytes[16] = (width >>> 24) & 0xff
  bytes[17] = (width >>> 16) & 0xff
  bytes[18] = (width >>> 8) & 0xff
  bytes[19] = width & 0xff
  bytes[20] = (height >>> 24) & 0xff
  bytes[21] = (height >>> 16) & 0xff
  bytes[22] = (height >>> 8) & 0xff
  bytes[23] = height & 0xff
  return bytes
}

function makeExifJpeg(width: number, height: number, orientation: number): Uint8Array {
  // Minimal JPEG: SOI + APP1 (Exif II TIFF with orientation tag 0x0112) + SOF0 (height, width) + EOI
  const app1Payload = new Uint8Array([
    0x45, 0x78, 0x69, 0x66, 0x00, 0x00, // Exif\0\0
    0x49, 0x49, 0x2a, 0x00, 0x08, 0x00, 0x00, 0x00, // II, 42, offset 8
    0x01, 0x00, // 1 IFD entry
    0x12, 0x01, 0x03, 0x00, 0x01, 0x00, 0x00, 0x00, orientation & 0xff, 0x00, 0x00, 0x00,
  ])
  const app1Len = app1Payload.length + 2
  const sof0 = new Uint8Array([
    0xff, 0xc0, 0x00, 0x0b, 0x08,
    (height >>> 8) & 0xff, height & 0xff,
    (width >>> 8) & 0xff, width & 0xff,
    0x01, 0x01, 0x11, 0x00,
  ])
  const out = new Uint8Array(2 + 4 + app1Payload.length + sof0.length + 2)
  let o = 0
  out[o++] = 0xff; out[o++] = 0xd8
  out[o++] = 0xff; out[o++] = 0xe1; out[o++] = (app1Len >>> 8) & 0xff; out[o++] = app1Len & 0xff
  out.set(app1Payload, o); o += app1Payload.length
  out.set(sof0, o); o += sof0.length
  out[o++] = 0xff; out[o++] = 0xd9
  return out
}

const tempDirs: string[] = []
afterEach(async () => {
  vi.restoreAllMocks()
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()!
    await rm(dir, { recursive: true, force: true }).catch(() => undefined)
  }
})

describe('parseImageDimensions & deriveGalleryThumbnail', () => {
  it('parses PNG, GIF, and EXIF-rotated JPEG dimensions accurately', () => {
    expect(parseImageDimensions(makePngHeader(1920, 1080))).toEqual({ width: 1920, height: 1080 })
    const gif = new Uint8Array([0x47, 0x49, 0x46, 0x38, 0x39, 0x61, 0x40, 0x01, 0xf0, 0x00])
    expect(parseImageDimensions(gif)).toEqual({ width: 320, height: 240 })
    // Orientation 6 rotates 90 degrees -> swaps 1600x900 to 900x1600
    expect(parseImageDimensions(makeExifJpeg(1600, 900, 6))).toEqual({ width: 900, height: 1600 })
    expect(parseImageDimensions(makeExifJpeg(1600, 900, 1))).toEqual({ width: 1600, height: 900 })
  })

  it('derives a bounded gallery thumbnail with valid dimensions', async () => {
    const derived = await deriveGalleryThumbnail({
      data: TINY_PNG,
      bytes: TINY_PNG.byteLength,
      mediaType: 'image/png',
    })
    expect(derived).toBeDefined()
    expect(derived!.width).toBe(1)
    expect(derived!.height).toBe(1)
    expect(derived!.bytes).toBeGreaterThan(0)
  })
})

describe('MediaThumbnailCache (SQLite + private file storage)', () => {
  it('persists thumbnails in paths with spaces, enforces scope/account revocation fences, and sweeps orphan files', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'arkme thumb cache '))
    tempDirs.push(dir)
    const db = new DatabaseSync(join(dir, 'index.sqlite3'))
    const tx = <T,>(work: () => T): T => {
      db.exec('BEGIN')
      try { const res = work(); db.exec('COMMIT'); return res } catch (e) { db.exec('ROLLBACK'); throw e }
    }
    const cache = new MediaThumbnailCache(db, tx, dir)

    const fence = cache.captureFence('prod', 11, ['team_conv:c1:team', 'team_msg:m1'])
    const written = await cache.write('prod', 11, 'k1', ['team_conv:c1:team', 'team_msg:m1'], {
      data: TINY_PNG,
      mediaType: 'image/png',
      bytes: TINY_PNG.byteLength,
      width: 800,
      height: 600,
    }, fence)
    expect(written).toBe(true)
    expect(cache.peekDimensions('prod', 11, 'k1')).toEqual({ width: 800, height: 600 })
    // Account isolation: user 22 cannot read user 11's thumbnail.
    expect(await cache.read('prod', 22, 'k1')).toBeUndefined()
    const hit = await cache.read('prod', 11, 'k1')
    expect(hit?.bytes).toBe(TINY_PNG.byteLength)
    expect(hit?.width).toBe(800)

    // In-flight stale write fence rejected if invalidated before commit.
    const staleFence = cache.captureFence('prod', 11, ['team_conv:c1:team', 'team_msg:m2'])
    cache.invalidateScope('prod', 11, 'team_conv:c1:team')
    expect(await cache.read('prod', 11, 'k1')).toBeUndefined()
    expect(cache.peekDimensions('prod', 11, 'k1')).toBeUndefined()
    const rejected = await cache.write('prod', 11, 'k2', ['team_conv:c1:team', 'team_msg:m2'], {
      data: TINY_PNG,
      mediaType: 'image/png',
      bytes: TINY_PNG.byteLength,
      width: 640,
      height: 480,
    }, staleFence)
    expect(rejected).toBe(false)
    expect(await cache.read('prod', 11, 'k2')).toBeUndefined()

    // Orphan file cleanup removes unindexed .thumb files.
    const orphanPath = join(dir, 'media-thumbs-v1', 'prod', '11', `${'a'.repeat(64)}.thumb`)
    await writeFile(orphanPath, TINY_PNG)
    expect(await cache.pruneOrphanFiles('prod', 11)).toBeGreaterThanOrEqual(1)
    await expect(stat(orphanPath)).rejects.toThrow()

    cache.flushTouches()
    db.close()
  })
})

describe('TeamAppService thumbnail caching, post-restart gate, and revocation', () => {
  it('gates post-restart media-thumb.batch behind online timeline verification, serves variant=thumb from cache, and purges on recall', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'arkme-team-thumb-'))
    tempDirs.push(dir)
    const stateStore = new ArkmeStateStore(dir)
    const db = new ArkmeLocalDatabase(dir, stateStore)

    let mediaUpstreamCalls = 0
    const rawMessage = {
      message_uid: 'msg-1',
      seq: 1,
      revision: 1,
      side: 'team',
      actor_user_id: 11,
      own: true,
      state: 'published',
      created_at: 1_700_000_000_000,
      record: {
        status: 'available',
        version: 1,
        text_content: 'hi',
        template_kind: 1,
        media: [{
          file_asset_uid: 'asset-1',
          file_name: 'photo.png',
          mime_type: 'image/png',
          size: TINY_PNG.byteLength,
          file_kind: 1,
        }],
      },
    }
    const rawConv = {
      conversation_uid: 'conv-1',
      side: 'team',
      last_seq: 1,
      my_read_seq: 1,
      unread: 0,
      revision: 1,
      updated_at: 1_700_000_000_000,
      channel: { team_id: 100, name: 'Test Team', jotmo_id: 'team1', enabled: true, revision: 1, can_manage: true },
    }

    const fetchMock = vi.fn(async (input: string | URL | Request) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url
      if (url.includes('/api/v1/team/conversations/messages/media')) {
        mediaUpstreamCalls += 1
        return new Response(Buffer.from(TINY_PNG), {
          status: 200,
          headers: { 'Content-Type': 'image/png', 'Content-Length': String(TINY_PNG.byteLength) },
        })
      }
      throw new Error(`Unexpected fetch ${url}`)
    })

    const session = { userId: 11, accessToken: 'tok', refreshToken: 'ref', expiresAtMillis: Date.now() + 3600_000 }
    const runtime = {
      config: { environment: 'test' as const, routePath: '/arkme-self/api', teamBaseUrl: 'https://team.test' },
      stateStore: db,
      fetchImpl: fetchMock,
      requireSession: vi.fn(async () => session),
      accountScopedSession: vi.fn(async () => session),
      refreshAccessToken: vi.fn(async () => session),
      authenticatedTeamPost: vi.fn(async (path: string) => {
        if (path.includes('conversations/timeline/page')) return { conversation: rawConv, messages: [rawMessage], has_more: false, before_seq: 0 }
        if (path.includes('conversations/messages/recall')) return { changed: true, message: { ...rawMessage, state: 'recalled' } }
        return {}
      }),
    }

    const service1 = new TeamAppService(runtime as never, {
      listMembers: vi.fn(async () => ({ items: [] })),
    } as never)
    const convRef = await (service1 as unknown as { ref: (k: string, v: Record<string, unknown>, a: number) => Promise<string> })
      .ref('conversation', { conversation_uid: 'conv-1', side: 'team' }, 11)

    // 1. Online timeline verifies conversation & projects media
    const timeline = await service1.execute('team.app.timeline', { conversationRef: convRef, beforeSeq: 0, expectedAccountKey: 'test:11' }) as {
      messages: Array<{ ref: string; media: Array<{ ref: string; key: string; width?: number; height?: number }> }>
    }
    const mediaRef = timeline.messages[0]!.media[0]!.ref
    const mediaKey = timeline.messages[0]!.media[0]!.key

    // 2. First variant=thumb hits upstream once, derives & stores thumbnail
    const first = await service1.fetchMedia(mediaRef, undefined, new AbortController().signal, { variant: 'thumb' })
    expect(first.resolvedVariant).toBe('thumb')
    expect(mediaUpstreamCalls).toBe(1)

    // 3. Second variant=thumb hits local Host cache with ZERO upstream fetches
    const second = await service1.fetchMedia(mediaRef, undefined, new AbortController().signal, { variant: 'thumb' })
    expect(second.resolvedVariant).toBe('thumb')
    expect(mediaUpstreamCalls).toBe(1)

    // 4. Simulate full Host restart (fresh TeamAppService sharing the same SQLite + disk)
    const service2 = new TeamAppService(runtime as never, {
      listMembers: vi.fn(async () => ({ items: [] })),
    } as never)
    // Before online timeline verification, batch MUST refuse to return cached thumbnail!
    const preAuthBatch = await service2.execute('team.app.media-thumb.batch', { mediaRefs: [mediaRef] }) as Array<unknown>
    expect(preAuthBatch).toEqual([null])

    // After online timeline confirms conversation is still authorized, batch hydrates locally with 0 image upstream calls!
    const timeline2 = await service2.execute('team.app.timeline', { conversationRef: convRef, beforeSeq: 0, expectedAccountKey: 'test:11' }) as {
      messages: Array<{ ref: string; media: Array<{ ref: string; key: string; width?: number; height?: number }> }>
    }
    expect(timeline2.messages[0]!.media[0]!.width).toBe(1)
    expect(timeline2.messages[0]!.media[0]!.height).toBe(1)
    const postAuthBatch = await service2.execute('team.app.media-thumb.batch', { mediaRefs: [timeline2.messages[0]!.media[0]!.ref] }) as Array<{ mediaKey: string; base64: string } | null>
    expect(postAuthBatch[0]?.mediaKey).toBe(mediaKey)
    expect(postAuthBatch[0]?.base64.length).toBeGreaterThan(0)
    expect(mediaUpstreamCalls).toBe(1)

    // 5. Recall immediately purges thumbnail cache -> batch returns null
    await service2.execute('team.app.recall', {
      conversationRef: convRef,
      messageRef: timeline2.messages[0]!.ref,
      expectedAccountKey: 'test:11',
    })
    const postRecallBatch = await service2.execute('team.app.media-thumb.batch', { mediaRefs: [timeline2.messages[0]!.media[0]!.ref] }) as Array<unknown>
    expect(postRecallBatch).toEqual([null])

    // 6. Route handler preserves Cache-Control: private, no-store even for variant=thumb
    const handler = createArkmeTeamMediaHandler({
      fetchTeamMedia: vi.fn(async (_ref, _range, _signal, opts) => ({
        response: new Response(Buffer.from(TINY_PNG), { status: 200, headers: { 'Content-Length': String(TINY_PNG.byteLength) } }),
        fileName: 'photo.png',
        mimeType: 'image/webp',
        size: TINY_PNG.byteLength,
        width: 800,
        height: 600,
        resolvedVariant: opts?.variant ?? 'original',
      })),
    } as never, { expectedPort: 4173, requestTimeoutMs: 5000 })
    const headersOut: Record<string, string> = {}
    let statusOut = 0
    const res = {
      headersSent: false,
      once: vi.fn(),
      off: vi.fn(),
      writeHead(code: number, h: Record<string, string>) { statusOut = code; Object.assign(headersOut, h); this.headersSent = true },
      end: vi.fn(),
      write: vi.fn(() => true),
      on: vi.fn(),
      emit: vi.fn(),
      removeListener: vi.fn(),
    } as unknown as ServerResponse
    await handler({
      method: 'HEAD',
      url: '/team/media?ref=opaque&variant=thumb',
      headers: { host: '127.0.0.1:4173' },
      socket: { remoteAddress: '127.0.0.1' },
    } as unknown as IncomingMessage, res)
    expect(statusOut).toBe(200)
    expect(headersOut['Cache-Control']).toBe('private, no-store')
    expect(headersOut['X-Arkme-Media-Variant']).toBe('thumb')
    expect(headersOut['X-Arkme-Image-Width']).toBe('800')
    expect(headersOut['X-Arkme-Image-Height']).toBe('600')

    db.close()
  })
})

describe('WorldService thumbnail persistent caching', () => {
  it('persists derived World thumbnail on Host and skips second upstream download', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'arkme-world-thumb-'))
    tempDirs.push(dir)
    const stateStore = new ArkmeStateStore(dir)
    const db = new ArkmeLocalDatabase(dir, stateStore)

    let downloads = 0
    const session = { userId: 11, accessToken: 'tok', refreshToken: 'ref', expiresAtMillis: Date.now() + 3600_000 }
    const world = new WorldService(
      {
        config: { environment: 'test' as const, worldBaseUrl: 'https://world.test' },
        stateStore: db,
        requireSession: vi.fn(async () => session),
        requestScope: () => 'test:11',
      } as never,
      {} as never,
      {
        downloadSignedImage: vi.fn(async () => {
          downloads += 1
          return { data: TINY_PNG, bytes: TINY_PNG.byteLength, mediaType: 'image/png' as const }
        }),
      } as never,
      {} as never,
    )

    const ref = await (world as unknown as {
      sealWorldImageRef: (uid: number, url: string, id: string) => Promise<string>
    }).sealWorldImageRef(11, 'https://jotmo-userfiles-test.oss-cn-hangzhou.aliyuncs.com/a.png', 'world-item-1')

    const first = await world.readWorldImage(ref, { thumbnail: true })
    expect(first.bytes).toBeGreaterThan(0)
    expect(downloads).toBe(1)

    const second = await world.readWorldImage(ref, { thumbnail: true })
    expect(second.bytes).toBe(first.bytes)
    expect(downloads).toBe(1)

    db.close()
  })
})
