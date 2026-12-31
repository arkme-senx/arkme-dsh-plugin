import { DatabaseSync } from 'node:sqlite'
import { mkdtemp, rm, stat, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { MediaThumbnailCache } from '../src/media-thumbnail-cache.js'
import { parseImageDimensions, deriveGalleryThumbnail } from '../src/services/media-thumbnail-deriver.js'
import { ArkmeLocalDatabase } from '../src/local-database.js'
import { ArkmeStateStore } from '../src/state-store.js'
import { ArkmePluginError } from '../src/services/service.js'
import { MediaService } from '../src/services/media-service.js'
import { TeamAppService } from '../src/services/team-app-service.js'
import { TeamWorldService } from '../src/services/team-world-service.js'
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

  it('never falls back to unencoded oversized-dimension PNG or GIF bytes when encoders fail', async () => {
    // Corrupted/truncated 24-byte PNG claiming 1024x1024 (> 512 maxSide): sharp fails, fallback must reject.
    const oversizedHeader = makePngHeader(1024, 1024)
    expect(await deriveGalleryThumbnail({
      data: oversizedHeader,
      bytes: oversizedHeader.byteLength,
      mediaType: 'image/png',
    })).toBeUndefined()

    // Truncated GIF header (64x64): sharp fails, fallback must NOT return GIF raw bytes.
    const truncatedGif = new Uint8Array([0x47, 0x49, 0x46, 0x38, 0x39, 0x61, 0x40, 0x00, 0x40, 0x00])
    expect(await deriveGalleryThumbnail({
      data: truncatedGif,
      bytes: truncatedGif.byteLength,
      mediaType: 'image/gif',
    })).toBeUndefined()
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

  it('isolates long cache keys (>128 chars) with shared prefix and migrates legacy tables missing etag column', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'arkme-long-key-'))
    tempDirs.push(dir)
    const db = new DatabaseSync(join(dir, 'index.sqlite3'))
    // Pre-create legacy schema without `etag` column to verify ALTER TABLE migration.
    db.exec(`
      CREATE TABLE media_thumbnail_index (
        environment TEXT NOT NULL,
        user_id INTEGER NOT NULL,
        cache_key TEXT NOT NULL,
        file_id TEXT NOT NULL,
        media_type TEXT NOT NULL,
        bytes INTEGER NOT NULL,
        width INTEGER NOT NULL DEFAULT 0,
        height INTEGER NOT NULL DEFAULT 0,
        touched_at INTEGER NOT NULL,
        PRIMARY KEY (environment, user_id, cache_key)
      );
    `)
    const tx = (work: () => void): void => {
      db.exec('BEGIN')
      try { work(); db.exec('COMMIT') } catch (e) { db.exec('ROLLBACK'); throw e }
    }
    const cache = new MediaThumbnailCache(db, tx, dir)

    const longPrefix = `team_ext:${'x'.repeat(160)}`
    const keyA = `${longPrefix}:asset-a`
    const keyB = `${longPrefix}:asset-b`
    const fence = cache.captureFence('prod', 11, ['team_ext:share-1'])
    expect(await cache.write('prod', 11, keyA, ['team_ext:share-1'], {
      data: TINY_PNG, mediaType: 'image/png', bytes: TINY_PNG.byteLength, width: 111, height: 222, etag: '"etag-a"',
    }, fence)).toBe(true)
    expect(await cache.write('prod', 11, keyB, ['team_ext:share-1'], {
      data: TINY_PNG, mediaType: 'image/png', bytes: TINY_PNG.byteLength, width: 333, height: 444, etag: '"etag-b"',
    }, fence)).toBe(true)

    const hitA = await cache.read('prod', 11, keyA)
    const hitB = await cache.read('prod', 11, keyB)
    expect(hitA?.width).toBe(111)
    expect(hitA?.etag).toBe('"etag-a"')
    expect(hitB?.width).toBe(333)
    expect(hitB?.etag).toBe('"etag-b"')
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

  it('rejects WorldService and TeamWorldService thumbnail reads on account switch or abort after download', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'arkme-world-race-'))
    tempDirs.push(dir)
    const stateStore = new ArkmeStateStore(dir)
    const db = new ArkmeLocalDatabase(dir, stateStore)

    let activeSession = { userId: 11, accessToken: 'tok11', refreshToken: 'ref11', expiresAtMillis: Date.now() + 3600_000 }
    const world = new WorldService(
      {
        config: { environment: 'test' as const, worldBaseUrl: 'https://world.test' },
        stateStore: db,
        requireSession: vi.fn(async () => activeSession),
        requestScope: () => `test:${String(activeSession.userId)}`,
      } as never,
      {} as never,
      {
        downloadSignedImage: vi.fn(async () => {
          // Simulate account switch completing right before thumbnail derivation finishes.
          const img = { data: TINY_PNG, bytes: TINY_PNG.byteLength, mediaType: 'image/png' as const }
          queueMicrotask(() => {
            activeSession = { userId: 22, accessToken: 'tok22', refreshToken: 'ref22', expiresAtMillis: Date.now() + 3600_000 }
          })
          return img
        }),
      } as never,
      {} as never,
    )
    const ref = await (world as unknown as {
      sealWorldImageRef: (uid: number, url: string, id: string) => Promise<string>
    }).sealWorldImageRef(11, 'https://jotmo-userfiles-test.oss-cn-hangzhou.aliyuncs.com/b.png', 'world-item-2')

    await expect(world.readWorldImage(ref, { thumbnail: true })).rejects.toMatchObject({ code: 'world-image-ref-invalid' })

    // TeamWorldService: abort during thumbnail read must throw AbortError (not fall back to raw bytes).
    const controller = new AbortController()
    const teamSession = { userId: 11, accessToken: 'tok11', refreshToken: 'ref11', expiresAtMillis: Date.now() + 3600_000 }
    const teamWorld = new TeamWorldService(
      {
        config: { environment: 'test' as const },
        stateStore: db,
        requireSession: vi.fn(async () => teamSession),
        authenticatedRecordImage: vi.fn(async () => {
          controller.abort(new DOMException('cancelled', 'AbortError'))
          return new Response(Buffer.from(TINY_PNG), { status: 200, headers: { 'Content-Type': 'image/png' } })
        }),
      } as never,
      { recordRef: vi.fn(async () => 'rec-ref') } as never,
    )
    const twRef = await (teamWorld as unknown as {
      seal: (k: string, a: number, v: Record<string, unknown>) => Promise<string>
    }).seal('image', 11, {
      team: 100,
      uid: 'content-1',
      revision: 1,
      asset: { file_asset_uid: 'asset-1', owner_user_id: 11, upload_uid: 'up-1' },
    })
    await expect(teamWorld.readImage(twRef, { thumbnail: true, signal: controller.signal })).rejects.toThrow(/cancelled|abort/i)

    db.close()
  })
})

describe('Host R1 security, concurrency, and delegation persistence regressions', () => {
  it('enforces asset-version online verification, revokes on read-states/non-head 403/SSE changeHint, rejects mid-flight revocation, handles >20MiB stream fallback, and avoids aborted flight join', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'arkme-team-r1-'))
    tempDirs.push(dir)
    const stateStore = new ArkmeStateStore(dir)
    const db = new ArkmeLocalDatabase(dir, stateStore)

    const makeRawMsg = (uid: string, seq: number, version: number, assetUid: string) => ({
      message_uid: uid,
      seq,
      revision: version,
      side: 'team',
      actor_user_id: 11,
      own: true,
      state: 'published',
      created_at: 1_700_000_000_000 + seq,
      record: {
        status: 'available',
        version,
        text_content: uid,
        template_kind: 1,
        media: [{
          file_asset_uid: assetUid,
          file_name: `${uid}.png`,
          mime_type: 'image/png',
          size: TINY_PNG.byteLength,
          file_kind: 1,
        }],
      },
    })
    const rawConv = {
      conversation_uid: 'conv-1',
      side: 'team',
      last_seq: 2,
      my_read_seq: 2,
      unread: 0,
      revision: 1,
      updated_at: 1_700_000_000_000,
      channel: { team_id: 100, name: 'Test Team', jotmo_id: 'team1', enabled: true, revision: 1, can_manage: true },
    }

    let timelineMessages = [makeRawMsg('msg-1', 1, 1, 'asset-1'), makeRawMsg('msg-2', 2, 1, 'asset-2')]
    let timelineShould403 = false
    let readStatesAccessible = true
    let mediaUpstreamCalls = 0
    let customFetchHandler: ((url: string, init?: RequestInit) => Promise<Response>) | undefined

    const fetchMock = vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url
      mediaUpstreamCalls += 1
      if (customFetchHandler) return await customFetchHandler(url, init)
      return new Response(Buffer.from(TINY_PNG), {
        status: 200,
        headers: { 'Content-Type': 'image/png', 'Content-Length': String(TINY_PNG.byteLength) },
      })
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
        if (path.includes('conversations/timeline/page')) {
          if (timelineShould403) throw new ArkmePluginError('team-not_accessible', '无权访问', false, 403)
          return { conversation: rawConv, messages: timelineMessages, has_more: false, before_seq: 0 }
        }
        if (path.includes('conversations/read-state/query-list')) {
          return { items: [{ conversation_uid: 'conv-1', accessible: readStatesAccessible, unread: 0, last_seq: 2, my_read_seq: 2 }] }
        }
        if (path.includes('conversations/messages/recall')) {
          return { changed: true, message: { ...makeRawMsg('msg-1', 1, 1, 'asset-1'), state: 'recalled' } }
        }
        return {}
      }),
    }

    const svc1 = new TeamAppService(runtime as never, { listMembers: vi.fn(async () => ({ items: [] })) } as never)
    const convRef = await (svc1 as unknown as { ref: (k: string, v: Record<string, unknown>, a: number) => Promise<string> })
      .ref('conversation', { conversation_uid: 'conv-1', side: 'team' }, 11)

    // Populate disk cache for both msg-1 (v1) and msg-2 (v1).
    const tl1 = await svc1.execute('team.app.timeline', { conversationRef: convRef, beforeSeq: 0, expectedAccountKey: 'test:11' }) as {
      messages: Array<{ ref: string; media: Array<{ ref: string; key: string }> }>
    }
    const msg1v1Ref = tl1.messages[0]!.media[0]!.ref
    const msg2v1Ref = tl1.messages[1]!.media[0]!.ref
    await svc1.fetchMedia(msg1v1Ref, undefined, new AbortController().signal, { variant: 'thumb' })
    await svc1.fetchMedia(msg2v1Ref, undefined, new AbortController().signal, { variant: 'thumb' })
    expect(mediaUpstreamCalls).toBe(2)

    // F1: Fresh service after restart; timeline returns ONLY msg-1 (v1), NOT msg-2.
    const svc2 = new TeamAppService(runtime as never, { listMembers: vi.fn(async () => ({ items: [] })) } as never)
    timelineMessages = [makeRawMsg('msg-1', 1, 1, 'asset-1')]
    await svc2.execute('team.app.timeline', { conversationRef: convRef, beforeSeq: 0, expectedAccountKey: 'test:11' })
    // Batch MUST return hit for msg-1 and null for unverified msg-2!
    const batch1 = await svc2.execute('team.app.media-thumb.batch', { mediaRefs: [msg1v1Ref, msg2v1Ref] }) as Array<{ mediaKey: string } | null>
    expect(batch1[0]).not.toBeNull()
    expect(batch1[1]).toBeNull()

    // F1b: When msg-1 is edited to record.version=2, old v1 ref is rejected & evicted.
    timelineMessages = [makeRawMsg('msg-1', 1, 2, 'asset-1')]
    await svc2.execute('team.app.timeline', { conversationRef: convRef, beforeSeq: 0, expectedAccountKey: 'test:11' })
    const batchStale = await svc2.execute('team.app.media-thumb.batch', { mediaRefs: [msg1v1Ref] }) as Array<unknown>
    expect(batchStale).toEqual([null])

    // Populate msg-1 (v2) into cache, then test F2: read-states accessible=false revokes scope.
    const tlV2 = await svc2.execute('team.app.timeline', { conversationRef: convRef, beforeSeq: 0, expectedAccountKey: 'test:11' }) as {
      messages: Array<{ ref: string; media: Array<{ ref: string; key: string }> }>
    }
    const msg1v2Ref = tlV2.messages[0]!.media[0]!.ref
    await svc2.fetchMedia(msg1v2Ref, undefined, new AbortController().signal, { variant: 'thumb' })
    expect((await svc2.execute('team.app.media-thumb.batch', { mediaRefs: [msg1v2Ref] }) as Array<unknown>)[0]).not.toBeNull()
    readStatesAccessible = false
    await svc2.execute('team.app.read-states', { conversationRefs: [convRef] })
    expect(await svc2.execute('team.app.media-thumb.batch', { mediaRefs: [msg1v2Ref] })).toEqual([null])

    // F2b: Re-populate, then non-head timeline (beforeSeq > 0) 403 revokes scope.
    await svc2.execute('team.app.timeline', { conversationRef: convRef, beforeSeq: 0, expectedAccountKey: 'test:11' })
    await svc2.fetchMedia(msg1v2Ref, undefined, new AbortController().signal, { variant: 'thumb' })
    expect((await svc2.execute('team.app.media-thumb.batch', { mediaRefs: [msg1v2Ref] }) as Array<unknown>)[0]).not.toBeNull()
    timelineShould403 = true
    await expect(svc2.execute('team.app.timeline', { conversationRef: convRef, beforeSeq: 10, expectedAccountKey: 'test:11' })).rejects.toMatchObject({ code: 'team-not_accessible' })
    expect(await svc2.execute('team.app.media-thumb.batch', { mediaRefs: [msg1v2Ref] })).toEqual([null])
    timelineShould403 = false

    // F2c: SSE changeHint (team.message.changed) immediately purges disk thumbnail.
    await svc2.execute('team.app.timeline', { conversationRef: convRef, beforeSeq: 0, expectedAccountKey: 'test:11' })
    await svc2.fetchMedia(msg1v2Ref, undefined, new AbortController().signal, { variant: 'thumb' })
    expect((await svc2.execute('team.app.media-thumb.batch', { mediaRefs: [msg1v2Ref] }) as Array<unknown>)[0]).not.toBeNull()
    await svc2.changeHint({ kind: 'team.message.changed', conversationUid: 'conv-1', messageUid: 'msg-1' }, 11)
    expect(await svc2.execute('team.app.media-thumb.batch', { mediaRefs: [msg1v2Ref] })).toEqual([null])

    // F3: Mid-flight revocation during fetchMedia(variant=thumb) MUST reject with 403/abort and never persist.
    let resolveInFlight!: (res: Response) => void
    customFetchHandler = () => new Promise<Response>(resolve => { resolveInFlight = resolve })
    const inFlightPromise = svc2.fetchMedia(msg1v2Ref, undefined, new AbortController().signal, { variant: 'thumb' })
    await vi.waitFor(() => expect(resolveInFlight).toBeDefined())
    await svc2.changeHint({ kind: 'team.message.changed', conversationUid: 'conv-1', messageUid: 'msg-1' }, 11)
    resolveInFlight(new Response(Buffer.from(TINY_PNG), { status: 200, headers: { 'Content-Type': 'image/png', 'Content-Length': String(TINY_PNG.byteLength) } }))
    await expect(inFlightPromise).rejects.toThrow()
    expect(await svc2.execute('team.app.media-thumb.batch', { mediaRefs: [msg1v2Ref] })).toEqual([null])

    // F6: Rapid cancel (joiners===0) + immediate re-request starts fresh flight instead of joining aborted flight.
    let flightAttempt = 0
    customFetchHandler = (_url, init) => {
      flightAttempt += 1
      if (flightAttempt === 1) {
        return new Promise<Response>((_resolve, reject) => {
          init?.signal?.addEventListener('abort', () => reject(new DOMException('Aborted', 'AbortError')), { once: true })
        })
      }
      return Promise.resolve(new Response(Buffer.from(TINY_PNG), {
        status: 200,
        headers: { 'Content-Type': 'image/png', 'Content-Length': String(TINY_PNG.byteLength) },
      }))
    }
    const c1 = new AbortController()
    const p1 = svc2.fetchMedia(msg1v2Ref, undefined, c1.signal, { variant: 'thumb' })
    await vi.waitFor(() => expect(flightAttempt).toBe(1))
    c1.abort(new DOMException('caller1 cancelled', 'AbortError'))
    const p2 = svc2.fetchMedia(msg1v2Ref, undefined, new AbortController().signal, { variant: 'thumb' })
    await expect(p1).rejects.toThrow(/cancelled|abort/i)
    const r2 = await p2
    expect(r2.resolvedVariant).toBe('thumb')
    expect(flightAttempt).toBe(2)

    // F5: Stream without Content-Length exceeding 20 MiB throws team-media-too-large and falls back to original stream.
    await svc2.changeHint({ kind: 'team.message.changed', conversationUid: 'conv-1', messageUid: 'msg-1' }, 11)
    let oversizeCalls = 0
    const oneMiB = new Uint8Array(1024 * 1024)
    customFetchHandler = async () => {
      oversizeCalls += 1
      if (oversizeCalls === 1) {
        let sent = 0
        const stream = new ReadableStream<Uint8Array>({
          pull(ctrl) {
            if (sent < 21) { sent += 1; ctrl.enqueue(oneMiB) } else ctrl.close()
          },
        })
        return new Response(stream, { status: 200, headers: { 'Content-Type': 'image/png' } })
      }
      return new Response(Buffer.from(TINY_PNG), { status: 200, headers: { 'Content-Type': 'image/png', 'Content-Length': String(TINY_PNG.byteLength) } })
    }
    const fallbackRes = await svc2.fetchMedia(msg1v2Ref, undefined, new AbortController().signal, { variant: 'thumb' })
    expect(fallbackRes.resolvedVariant).toBe('original')
    expect(oversizeCalls).toBe(2)

    db.close()
  })

  it('reuses persisted delegation chatSource thumbnail + etag on 304 after cold RAM restart', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'arkme-deleg-thumb-'))
    tempDirs.push(dir)
    const stateStore = new ArkmeStateStore(dir)
    const db = new ArkmeLocalDatabase(dir, stateStore)

    const session = { userId: 11, accessToken: 'tok', refreshToken: 'ref', expiresAtMillis: Date.now() + 3600_000 }
    const validatorsSeen: Array<string | undefined> = []
    let streamFallbacks = 0
    const makeRuntime = () => ({
      config: { environment: 'test' as const },
      stateStore: db,
      requireSession: vi.fn(async () => session),
      authenticatedRecordSourceThumbnail: vi.fn(async (_cs: unknown, _uid: number, _k: string, validator?: string) => {
        validatorsSeen.push(validator)
        if (validator === '"etag-deleg-1"') return { data: undefined, etag: '"etag-deleg-1"' }
        return { data: TINY_PNG, etag: '"etag-deleg-1"' }
      }),
      authenticatedRecordSourceStream: vi.fn(async () => {
        streamFallbacks += 1
        return new Response(Buffer.from(TINY_PNG), { status: 200 })
      }),
    })

    const issueThumbRef = (svc: MediaService) => (svc as unknown as {
      refBroker: {
        issue: (uid: number, desc: Record<string, unknown>, stableKey?: string) => string
      }
    }).refBroker.issue(11, {
      chatSource: { chat_session_uid: 'deleg-chat-1', record_uid: 'rec-1', version: 1, attachment: 'att-1' },
      sourceBound: true,
      purpose: 'thumbnail',
      mimeType: 'image/png',
      fileName: 'deleg.png',
      size: TINY_PNG.byteLength,
    }, 'deleg-stable-1')

    // Cold run #1: upstream returns 200 + etag -> persisted to SQLite+disk
    const svc1 = new MediaService(makeRuntime() as never, {} as never, {} as never, {} as never)
    const ref1 = issueThumbRef(svc1)
    const stableKey1 = (svc1 as unknown as { refBroker: { get: (ref: string) => { stableKey?: string } | undefined } }).refBroker.get(ref1)?.stableKey
    expect(stableKey1).toBeTruthy()
    const res1 = await svc1.fetchMedia(ref1)
    expect(res1.response.status).toBe(200)
    expect((await res1.response.arrayBuffer()).byteLength).toBe(TINY_PNG.byteLength)
    // Allow best-effort fire-and-forget write to flush
    await vi.waitFor(async () => {
      const stored = await db.mediaThumbnails.read('test', 11, `chat_source_thumb:${stableKey1!}`)
      expect(stored?.etag).toBe('"etag-deleg-1"')
    })

    // Cold run #2 (fresh MediaService -> empty RAM avatarMedia cache): passes persisted etag & serves disk on 304!
    const svc2 = new MediaService(makeRuntime() as never, {} as never, {} as never, {} as never)
    const ref2 = issueThumbRef(svc2)
    const res2 = await svc2.fetchMedia(ref2)
    expect(res2.response.status).toBe(200)
    expect((await res2.response.arrayBuffer()).byteLength).toBe(TINY_PNG.byteLength)
    expect(validatorsSeen).toEqual([undefined, '"etag-deleg-1"'])
    expect(streamFallbacks).toBe(0)

    db.close()
  })

  it('R2: maps TeamWorldService media-fetch-failed 401/403/404/409 to team-world-not-accessible, enforces delegation 304 revocation fence, aborts stale cold v1 derivation on v2 timeline, re-verifies mid-batch revocation, revokes external share on original 403, and rejects mid-flight oversized fallback with HTTP 403', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'arkme-r2-guards-'))
    tempDirs.push(dir)
    const stateStore = new ArkmeStateStore(dir)
    const db = new ArkmeLocalDatabase(dir, stateStore)
    const session = { userId: 11, accessToken: 'tok', refreshToken: 'ref', expiresAtMillis: Date.now() + 3600_000 }

    // R2-F1: TeamWorldService.readImage maps media-fetch-failed 401/403/404/409 -> team-world-not-accessible
    for (const status of [401, 403, 404, 409] as const) {
      const tw = new TeamWorldService(
        {
          config: { environment: 'test' as const },
          stateStore: db,
          requireSession: vi.fn(async () => session),
          authenticatedRecordImage: vi.fn(async () => {
            throw new ArkmePluginError('media-fetch-failed', '媒体当前不可用', false, status, { upstreamStatus: status })
          }),
        } as never,
        { recordRef: vi.fn(async () => 'rec-ref') } as never,
      )
      const twRef = await (tw as unknown as {
        seal: (k: string, a: number, v: Record<string, unknown>) => Promise<string>
      }).seal('image', 11, {
        team: 100, uid: 'c1', revision: 1,
        asset: { file_asset_uid: 'a1', owner_user_id: 11, upload_uid: 'u1' },
      })
      await expect(tw.readImage(twRef)).rejects.toMatchObject({
        code: 'team-world-not-accessible',
        retryable: false,
        httpStatus: status,
      })
    }

    // R2-F2: Delegation chatSource concurrent 304 vs 403 revocation fence
    let resolveDelayed304!: (v: { data?: Uint8Array; etag: string }) => void
    let delegCall = 0
    const delegRuntime = {
      config: { environment: 'test' as const },
      stateStore: db,
      requireSession: vi.fn(async () => session),
      authenticatedRecordSourceThumbnail: vi.fn(async () => {
        delegCall += 1
        if (delegCall === 1) return { data: TINY_PNG, etag: '"e-r2"' }
        if (delegCall === 2) return await new Promise<{ data?: Uint8Array; etag: string }>(resolve => { resolveDelayed304 = resolve })
        throw new ArkmePluginError('media-fetch-failed', '无权访问', false, 403, { upstreamStatus: 403 })
      }),
      authenticatedRecordSourceStream: vi.fn(async () => new Response(Buffer.from(TINY_PNG), { status: 200 })),
    }
    const ms1 = new MediaService(delegRuntime as never, {} as never, {} as never, {} as never)
    const issueDeleg = (svc: MediaService) => (svc as unknown as {
      refBroker: { issue: (u: number, d: Record<string, unknown>, k?: string) => string }
    }).refBroker.issue(11, {
      chatSource: { chat_session_uid: 'deleg-r2', record_uid: 'rec-r2', version: 1, attachment: 'att-r2' },
      sourceBound: true, purpose: 'thumbnail', mimeType: 'image/png', fileName: 'd.png', size: TINY_PNG.byteLength,
    }, 'deleg-r2-key')
    const dRef1 = issueDeleg(ms1)
    await ms1.fetchMedia(dRef1)
    await vi.waitFor(async () => {
      const sk = (ms1 as unknown as { refBroker: { get: (r: string) => { stableKey?: string } | undefined } }).refBroker.get(dRef1)?.stableKey
      expect(await db.mediaThumbnails.read('test', 11, `chat_source_thumb:${sk!}`)).toBeDefined()
    })
    // Fresh MediaService so persisted disk thumbnail is read before 304
    const ms2 = new MediaService(delegRuntime as never, {} as never, {} as never, {} as never)
    const dRef2 = issueDeleg(ms2)
    const p304 = ms2.fetchMedia(dRef2)
    await vi.waitFor(() => expect(resolveDelayed304).toBeDefined())
    // Concurrent request hits 403 -> invalidates delegation scope before p304 settles
    await expect(ms2.fetchMedia(dRef2)).rejects.toMatchObject({ httpStatus: 403 })
    resolveDelayed304({ data: undefined, etag: '"e-r2"' })
    await expect(p304).rejects.toMatchObject({ code: 'media-ref-invalid', httpStatus: 403 })

    // R2-F3, F4, F5, F6 + Route HTTP 403
    const makeRawMsg = (uid: string, seq: number, version: number, assetUid: string) => ({
      message_uid: uid, seq, revision: version, side: 'team', actor_user_id: 11, own: true, state: 'published', created_at: 1_700_000_000_000 + seq,
      record: {
        status: 'available', version, text_content: uid, template_kind: 1,
        media: [{ file_asset_uid: assetUid, file_name: `${uid}.png`, mime_type: 'image/png', size: TINY_PNG.byteLength, file_kind: 1 }],
      },
    })
    const rawConv = {
      conversation_uid: 'conv-r2', side: 'team', last_seq: 2, my_read_seq: 2, unread: 0, revision: 1, updated_at: 1_700_000_000_000,
      channel: { team_id: 100, name: 'Test Team', jotmo_id: 'team1', enabled: true, revision: 1, can_manage: true },
    }
    let tlMsgs = [makeRawMsg('msg-a', 1, 1, 'asset-a'), makeRawMsg('msg-b', 2, 1, 'asset-b')]
    let extDenied = false
    let fetchHandler: ((url: string, init?: RequestInit) => Promise<Response>) | undefined
    const teamRuntime = {
      config: { environment: 'test' as const, routePath: '/arkme-self/api', teamBaseUrl: 'https://team.test' },
      stateStore: db,
      fetchImpl: vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
        const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url
        if (fetchHandler) return await fetchHandler(url, init)
        return new Response(Buffer.from(TINY_PNG), { status: 200, headers: { 'Content-Type': 'image/png', 'Content-Length': String(TINY_PNG.byteLength) } })
      }),
      requireSession: vi.fn(async () => session),
      accountScopedSession: vi.fn(async () => session),
      refreshAccessToken: vi.fn(async () => session),
      authenticatedTeamPost: vi.fn(async (path: string) => {
        if (path.includes('conversations/timeline/page')) {
          return { conversation: rawConv, messages: tlMsgs, has_more: false, before_seq: 0 }
        }
        if (path.includes('external-chats/page')) {
          if (extDenied) throw new ArkmePluginError('team-not_accessible', '分享已取消', false, 403)
          return {
            has_more: false, next_before_seq: 0,
            items: [{
              relation: { rel_uid: 'rel-1', seq: 1, sender_user_id: 11, attach_at: 1000, display_name_snapshot: 'Alice' },
              record: {
                status: 1,
                payload: {
                  version: 1, title: '', text_content: '', template_kind: 1, display_kind: 0,
                  media_display_items: [{
                    file_asset_uid: 'ext-asset-1', file_uid: 'ext-file-1', file_name: 'ext.png', mime_type: 'image/png', size: TINY_PNG.byteLength, file_kind: 1,
                    preview_url: 'https://jotmo-userfiles-test.oss-cn-hangzhou.aliyuncs.com/ext.png',
                    download_url: 'https://jotmo-userfiles-test.oss-cn-hangzhou.aliyuncs.com/ext.png',
                  }],
                },
              },
            }],
          }
        }
        return {}
      }),
    }

    const svcA = new TeamAppService(teamRuntime as never, { listMembers: vi.fn(async () => ({ items: [] })) } as never)
    const convRef = await (svcA as unknown as { ref: (k: string, v: Record<string, unknown>, a: number) => Promise<string> })
      .ref('conversation', { conversation_uid: 'conv-r2', side: 'team' }, 11)
    const tlInit = await svcA.execute('team.app.timeline', { conversationRef: convRef, beforeSeq: 0, expectedAccountKey: 'test:11' }) as {
      messages: Array<{ media: Array<{ ref: string }> }>
    }
    const msgAv1Ref = tlInit.messages[0]!.media[0]!.ref
    const msgBv1Ref = tlInit.messages[1]!.media[0]!.ref

    // R2-F3: Fresh cold service (empty onlineVerifiedAssets): cold v1 derivation in flight when timeline delivers v2 -> aborts v1 with 403!
    const svcCold = new TeamAppService(teamRuntime as never, { listMembers: vi.fn(async () => ({ items: [] })) } as never)
    let resolveColdV1!: (res: Response) => void
    fetchHandler = () => new Promise<Response>(resolve => { resolveColdV1 = resolve })
    const coldV1Promise = svcCold.fetchMedia(msgAv1Ref, undefined, new AbortController().signal, { variant: 'thumb' })
    await vi.waitFor(() => expect(resolveColdV1).toBeDefined())
    tlMsgs = [makeRawMsg('msg-a', 1, 2, 'asset-a'), makeRawMsg('msg-b', 2, 1, 'asset-b')]
    const tlV2 = await svcCold.execute('team.app.timeline', { conversationRef: convRef, beforeSeq: 0, expectedAccountKey: 'test:11' }) as {
      messages: Array<{ media: Array<{ ref: string }> }>
    }
    const msgAv2Ref = tlV2.messages[0]!.media[0]!.ref
    resolveColdV1(new Response(Buffer.from(TINY_PNG), { status: 200, headers: { 'Content-Type': 'image/png', 'Content-Length': String(TINY_PNG.byteLength) } }))
    await expect(coldV1Promise).rejects.toMatchObject({ code: 'team-not_accessible', httpStatus: 403 })
    expect(await svcCold.execute('team.app.media-thumb.batch', { mediaRefs: [msgAv1Ref] })).toEqual([null])

    // R2-F4: Mid-batch revocation while reading item 2 nulls out earlier hit 1!
    fetchHandler = undefined
    await svcCold.fetchMedia(msgAv2Ref, undefined, new AbortController().signal, { variant: 'thumb' })
    await svcCold.fetchMedia(msgBv1Ref, undefined, new AbortController().signal, { variant: 'thumb' })
    const origRead = db.mediaThumbnails.read.bind(db.mediaThumbnails)
    let readIdx = 0
    vi.spyOn(db.mediaThumbnails, 'read').mockImplementation(async (env, uid, key) => {
      readIdx += 1
      if (readIdx === 2) {
        await svcCold.changeHint({ kind: 'team.message.changed', conversationUid: 'conv-r2', messageUid: 'msg-a' }, 11)
      }
      return await origRead(env, uid, key)
    })
    const midRevokedBatch = await svcCold.execute('team.app.media-thumb.batch', { mediaRefs: [msgAv2Ref, msgBv1Ref] }) as Array<unknown>
    expect(midRevokedBatch[0]).toBeNull()
    expect(midRevokedBatch[1]).not.toBeNull()
    vi.restoreAllMocks()

    // R2-F5: External share original fetchMedia 403 revokes whole team_ext:<shareUid> scope
    const shareRef = await (svcCold as unknown as { ref: (k: string, v: Record<string, unknown>, a: number) => Promise<string> })
      .ref('external-share', { share_uid: 'share-r2', sharer_id: 11, sharer_name: 'Alice', peer_name: 'Bob' }, 11)
    const extPage = await svcCold.execute('team.app.external.page', { shareRef, beforeSeq: 0 }) as {
      items: Array<{ contentBlocks: Array<{ mediaRef: string }> }>
    }
    const extMediaRef = extPage.items[0]!.contentBlocks[0]!.mediaRef
    await svcCold.fetchMedia(extMediaRef, undefined, new AbortController().signal, { variant: 'thumb' })
    expect((await svcCold.execute('team.app.media-thumb.batch', { mediaRefs: [extMediaRef] }) as Array<unknown>)[0]).not.toBeNull()
    extDenied = true
    await expect(svcCold.fetchMedia(extMediaRef, undefined, new AbortController().signal)).rejects.toMatchObject({ code: 'team-not_accessible', httpStatus: 403 })
    expect(await svcCold.execute('team.app.media-thumb.batch', { mediaRefs: [extMediaRef] })).toEqual([null])

    // R2-F6 + Residual Risk: Oversized fallback revoked mid-flight rejects with exact HTTP 403 via route handler!
    await svcCold.execute('team.app.timeline', { conversationRef: convRef, beforeSeq: 0, expectedAccountKey: 'test:11' })
    let fallbackStep = 0
    let resolveFallback2!: (res: Response) => void
    fetchHandler = async () => {
      fallbackStep += 1
      if (fallbackStep === 1) {
        return new Response(Buffer.from(TINY_PNG), {
          status: 200,
          headers: { 'Content-Type': 'image/png', 'Content-Length': String(25 * 1024 * 1024) },
        })
      }
      return await new Promise<Response>(resolve => { resolveFallback2 = resolve })
    }
    const routeHandler = createArkmeTeamMediaHandler(
      { fetchTeamMedia: (r: string, rng: string | undefined, s: AbortSignal, o?: { variant?: 'original' | 'thumb' }) => svcCold.fetchMedia(r, rng, s, o) } as never,
      { expectedPort: 4173, requestTimeoutMs: 5000 },
    )
    let routeStatus = 0
    let routeBody = ''
    const mockRes = {
      headersSent: false, once: vi.fn(), off: vi.fn(),
      writeHead(code: number) { routeStatus = code; this.headersSent = true },
      end(chunk?: string | Buffer) { if (chunk) routeBody += String(chunk) },
      write: vi.fn(() => true), on: vi.fn(), emit: vi.fn(), removeListener: vi.fn(),
    } as unknown as ServerResponse
    const routePromise = routeHandler({
      method: 'GET',
      url: `/team/media?ref=${encodeURIComponent(msgAv2Ref)}&variant=thumb`,
      headers: { host: '127.0.0.1:4173' },
      socket: { remoteAddress: '127.0.0.1' },
    } as unknown as IncomingMessage, mockRes)
    await vi.waitFor(() => expect(resolveFallback2).toBeDefined())
    await svcCold.changeHint({ kind: 'team.message.changed', conversationUid: 'conv-r2', messageUid: 'msg-a' }, 11)
    resolveFallback2(new Response(Buffer.from(TINY_PNG), { status: 200, headers: { 'Content-Type': 'image/png', 'Content-Length': String(TINY_PNG.byteLength) } }))
    await routePromise
    expect(routeStatus).toBe(403)
    expect(routeBody).toContain('team-not_accessible')

    // R3-F1: Out-of-order delayed v1 timeline MUST NOT roll back already-observed v2 or re-verify v1!
    tlMsgs = [makeRawMsg('msg-a', 1, 2, 'asset-a')]
    await svcCold.execute('team.app.timeline', { conversationRef: convRef, beforeSeq: 0, expectedAccountKey: 'test:11' })
    fetchHandler = undefined
    await svcCold.fetchMedia(msgAv2Ref, undefined, new AbortController().signal, { variant: 'thumb' })
    expect((await svcCold.execute('team.app.media-thumb.batch', { mediaRefs: [msgAv2Ref] }) as Array<unknown>)[0]).not.toBeNull()
    // Now a stale v1 timeline response arrives late out-of-order
    tlMsgs = [makeRawMsg('msg-a', 1, 1, 'asset-a')]
    await svcCold.execute('team.app.timeline', { conversationRef: convRef, beforeSeq: 0, expectedAccountKey: 'test:11' })
    // v2 MUST stay verified & cached; v1 MUST NOT become verified!
    const postOutOfOrder = await svcCold.execute('team.app.media-thumb.batch', { mediaRefs: [msgAv2Ref, msgAv1Ref] }) as Array<unknown>
    expect(postOutOfOrder[0]).not.toBeNull()
    expect(postOutOfOrder[1]).toBeNull()

    // R3-F2: Mid-stream revocation AFTER first chunk of oversized fallback stops subsequent chunks immediately!
    await svcCold.changeHint({ kind: 'team.message.changed', conversationUid: 'conv-r2', messageUid: 'msg-a' }, 11)
    tlMsgs = [makeRawMsg('msg-a', 1, 2, 'asset-a')]
    await svcCold.execute('team.app.timeline', { conversationRef: convRef, beforeSeq: 0, expectedAccountKey: 'test:11' })
    let streamStep = 0
    let upstreamCancelled = false
    fetchHandler = async () => {
      streamStep += 1
      if (streamStep === 1) {
        return new Response(Buffer.from(TINY_PNG), {
          status: 200,
          headers: { 'Content-Type': 'image/png', 'Content-Length': String(25 * 1024 * 1024) },
        })
      }
      let sent = 0
      const chunked = new ReadableStream<Uint8Array>({
        pull(ctrl) {
          if (sent === 0) {
            sent += 1
            ctrl.enqueue(new Uint8Array([1, 2, 3, 4]))
            return
          }
          // Block waiting for second chunk until revocation cancels the upstream stream.
          return new Promise<void>(() => {})
        },
        cancel() {
          upstreamCancelled = true
        },
      })
      return new Response(chunked, { status: 200, headers: { 'Content-Type': 'image/png' } })
    }
    const streamedFallback = await svcCold.fetchMedia(msgAv2Ref, undefined, new AbortController().signal, { variant: 'thumb' })
    expect(streamedFallback.resolvedVariant).toBe('original')
    const reader = streamedFallback.response.body!.getReader()
    const firstChunk = await reader.read()
    expect(firstChunk.done).toBe(false)
    expect([...firstChunk.value!]).toEqual([1, 2, 3, 4])
    // Revoke mid-stream BEFORE second chunk arrives -> upstream stream cancelled and read rejects with 403!
    const secondReadExpectation = expect(reader.read()).rejects.toMatchObject({ code: 'team-not_accessible', httpStatus: 403 })
    await svcCold.changeHint({ kind: 'team.message.changed', conversationUid: 'conv-r2', messageUid: 'msg-a' }, 11)
    await secondReadExpectation
    expect(upstreamCancelled).toBe(true)

    // R4-F4: Consumer pauses AFTER reading chunk 1 while upstream eagerly yields chunk 2 -> revocation synchronously errors wrapped stream so next read rejects with 403 without delivering chunk 2!
    tlMsgs = [makeRawMsg('msg-a', 1, 2, 'asset-a')]
    await svcCold.execute('team.app.timeline', { conversationRef: convRef, beforeSeq: 0, expectedAccountKey: 'test:11' })
    let pausedStep = 0
    fetchHandler = async () => {
      pausedStep += 1
      if (pausedStep === 1) {
        return new Response(Buffer.from(TINY_PNG), {
          status: 200,
          headers: { 'Content-Type': 'image/png', 'Content-Length': String(25 * 1024 * 1024) },
        })
      }
      const eager = new ReadableStream<Uint8Array>({
        start(ctrl) {
          ctrl.enqueue(new Uint8Array([10, 20]))
          ctrl.enqueue(new Uint8Array([30, 40]))
          ctrl.close()
        },
      })
      return new Response(eager, { status: 200, headers: { 'Content-Type': 'image/png' } })
    }
    const pausedFallback = await svcCold.fetchMedia(msgAv2Ref, undefined, new AbortController().signal, { variant: 'thumb' })
    const pausedReader = pausedFallback.response.body!.getReader()
    const chunk1 = await pausedReader.read()
    expect([...chunk1.value!]).toEqual([10, 20])
    // Consumer is paused here while chunk 2 ([30, 40]) sits ready in upstream queue. Revoke BEFORE calling read() again!
    await svcCold.changeHint({ kind: 'team.message.changed', conversationUid: 'conv-r2', messageUid: 'msg-a' }, 11)
    await expect(pausedReader.read()).rejects.toMatchObject({ code: 'team-not_accessible', httpStatus: 403 })

    // R4-F2: Delayed timeline response whose message was revoked via changeHint while in flight MUST NOT re-verify that message!
    fetchHandler = undefined
    tlMsgs = [makeRawMsg('msg-a', 1, 2, 'asset-a')]
    await svcCold.execute('team.app.timeline', { conversationRef: convRef, beforeSeq: 0, expectedAccountKey: 'test:11' })
    await svcCold.fetchMedia(msgAv2Ref, undefined, new AbortController().signal, { variant: 'thumb' })
    let resolveDelayedTimeline!: (v: Record<string, unknown>) => void
    const origTeamPost = teamRuntime.authenticatedTeamPost
    teamRuntime.authenticatedTeamPost = vi.fn(async (path: string, ...args: unknown[]) => {
      if (path.includes('conversations/timeline/page')) {
        return await new Promise<Record<string, unknown>>(resolve => { resolveDelayedTimeline = resolve })
      }
      return await (origTeamPost as (...a: unknown[]) => Promise<Record<string, unknown>>)(path, ...args)
    })
    const delayedTlPromise = svcCold.execute('team.app.timeline', { conversationRef: convRef, beforeSeq: 0, expectedAccountKey: 'test:11' })
    await vi.waitFor(() => expect(resolveDelayedTimeline).toBeDefined())
    await svcCold.changeHint({ kind: 'team.message.changed', conversationUid: 'conv-r2', messageUid: 'msg-a' }, 11)
    resolveDelayedTimeline({ conversation: rawConv, messages: [makeRawMsg('msg-a', 1, 2, 'asset-a')], has_more: false, before_seq: 0 })
    await delayedTlPromise
    teamRuntime.authenticatedTeamPost = origTeamPost
    expect(await svcCold.execute('team.app.media-thumb.batch', { mediaRefs: [msgAv2Ref] })).toEqual([null])

    // R4-F3: Stale v1 mediaRef thumb or 403 original failure MUST NOT revoke newer verified v2!
    await svcCold.execute('team.app.timeline', { conversationRef: convRef, beforeSeq: 0, expectedAccountKey: 'test:11' })
    await svcCold.fetchMedia(msgAv2Ref, undefined, new AbortController().signal, { variant: 'thumb' })
    expect((await svcCold.execute('team.app.media-thumb.batch', { mediaRefs: [msgAv2Ref] }) as Array<unknown>)[0]).not.toBeNull()
    await expect(svcCold.fetchMedia(msgAv1Ref, undefined, new AbortController().signal, { variant: 'thumb' })).rejects.toMatchObject({ code: 'team-not_accessible', httpStatus: 403 })
    fetchHandler = async () => new Response(null, { status: 403 })
    await expect(svcCold.fetchMedia(msgAv1Ref, undefined, new AbortController().signal)).rejects.toMatchObject({ code: 'team-not_accessible', httpStatus: 403 })
    fetchHandler = undefined
    expect((await svcCold.execute('team.app.media-thumb.batch', { mediaRefs: [msgAv2Ref] }) as Array<unknown>)[0]).not.toBeNull()

    // R4-F1: Revoking external share while external.page is paused inside async ref sealing MUST NOT re-verify revoked share!
    extDenied = false
    const extPage2 = await svcCold.execute('team.app.external.page', { shareRef, beforeSeq: 0 }) as {
      items: Array<{ contentBlocks: Array<{ mediaRef: string }> }>
    }
    const extMediaRef2 = extPage2.items[0]!.contentBlocks[0]!.mediaRef
    await svcCold.fetchMedia(extMediaRef2, undefined, new AbortController().signal, { variant: 'thumb' })
    let releaseSeal!: () => void
    const codecObj = (svcCold as unknown as { codec: { seal: (k: string, v: Record<string, unknown>) => Promise<string> } }).codec
    const origSeal = codecObj.seal.bind(codecObj)
    let pausedOnce = false
    vi.spyOn(codecObj, 'seal').mockImplementation(async (kind: string, val: Record<string, unknown>) => {
      if (kind === 'team-app-media' && !pausedOnce) {
        pausedOnce = true
        await new Promise<void>(resolve => { releaseSeal = resolve })
      }
      return await origSeal(kind, val)
    })
    const extInFlight = svcCold.execute('team.app.external.page', { shareRef, beforeSeq: 0 })
    await vi.waitFor(() => expect(releaseSeal).toBeDefined())
    await svcCold.execute('team.app.external.unshare', { shareRef })
    releaseSeal()
    await extInFlight
    vi.restoreAllMocks()
    expect(await svcCold.execute('team.app.media-thumb.batch', { mediaRefs: [extMediaRef2] })).toEqual([null])

    // Cold-start direct v2 derivation records observed version so a subsequent stale v1 403 original read never evicts v2!
    const svcFresh = new TeamAppService(teamRuntime as never, { listMembers: vi.fn(async () => ({ items: [] })) } as never)
    fetchHandler = undefined
    await svcFresh.fetchMedia(msgAv2Ref, undefined, new AbortController().signal, { variant: 'thumb' })
    expect((await svcFresh.execute('team.app.media-thumb.batch', { mediaRefs: [msgAv2Ref] }) as Array<unknown>)[0]).not.toBeNull()
    fetchHandler = async () => new Response(null, { status: 403 })
    await expect(svcFresh.fetchMedia(msgAv1Ref, undefined, new AbortController().signal)).rejects.toMatchObject({ code: 'team-not_accessible', httpStatus: 403 })
    fetchHandler = undefined
    expect((await svcFresh.execute('team.app.media-thumb.batch', { mediaRefs: [msgAv2Ref] }) as Array<unknown>)[0]).not.toBeNull()

    db.close()
  })
})
