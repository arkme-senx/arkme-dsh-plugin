import { afterEach, describe, expect, it, vi } from 'vitest'
import { MediaService, ossSignedUrlExpiresAtMillis } from '../../src/services/media-service.js'
import { ServiceRuntime, type ArkmeServiceConfig, type StateStore } from '../../src/services/service.js'

const webpBytes = Buffer.from('524946460400000057454250', 'hex')
const pngBytes = Buffer.from('89504e470d0a1a0a0000000d49484452', 'hex')

function createMediaFixture(fetchImpl: typeof fetch) {
  const sessions = {
    read: async () => ({ userId: 11, accessToken: 'fake-token', refreshToken: 'fake-refresh' }),
    write: async () => {},
    delete: async () => {},
  }
  const runtime = new ServiceRuntime(
    {
      environment: 'prod',
      recordBaseUrl: 'https://record.example',
      chatBaseUrl: 'https://chat.example',
      authBaseUrl: 'https://auth.example',
      requestTimeoutMs: 2_000,
    } as ArkmeServiceConfig,
    sessions,
    { uniqueCode: async () => 'fake-key' } as StateStore,
    fetchImpl,
  )
  const media = new MediaService(runtime, {} as never, {} as never, {
    recordUid: raw => {
      const value = raw as Record<string, unknown>
      return typeof value.record_uid === 'string' ? value.record_uid : ''
    },
  })
  return { media, runtime }
}

describe('MediaService OSS signed URL expiry and on-demand refresh', () => {
  afterEach(() => {
    vi.restoreAllMocks()
  })

  it('parses OSS V4 and V1 signed URL expiration timestamps', () => {
    const v4 = 'https://jotmo-userfiles.oss-cn-hangzhou.aliyuncs.com/a/b.png?x-oss-date=20261125T095334Z&x-oss-expires=600&x-oss-signature=abc'
    expect(ossSignedUrlExpiresAtMillis(v4)).toBe(Date.UTC(2026, 10, 25, 9, 53, 34) + 600_000)

    const v1 = 'https://jotmo-userfiles.oss-cn-hangzhou.aliyuncs.com/a/b.png?Expires=1764065014&Signature=abc'
    expect(ossSignedUrlExpiresAtMillis(v1)).toBe(1_764_065_014_000)

    expect(ossSignedUrlExpiresAtMillis('https://jotmo-userfiles.oss-cn-hangzhou.aliyuncs.com/a/b.png')).toBeUndefined()
  })

  it('proactively refreshes expired chat OSS URLs and updates sibling thumbnail/original descriptors in one call', async () => {
    const expiredThumb = 'https://jotmo-userfiles.oss-cn-hangzhou.aliyuncs.com/thumb-old.webp?x-oss-date=20200101T000000Z&x-oss-expires=600&x-oss-signature=old'
    const expiredOrig = 'https://jotmo-userfiles.oss-cn-hangzhou.aliyuncs.com/orig-old.png?x-oss-date=20200101T000000Z&x-oss-expires=600&x-oss-signature=old'
    const freshThumb = 'https://jotmo-userfiles.oss-cn-hangzhou.aliyuncs.com/thumb-fresh.webp?x-oss-date=20990101T000000Z&x-oss-expires=600&x-oss-signature=new'
    const freshOrig = 'https://jotmo-userfiles.oss-cn-hangzhou.aliyuncs.com/orig-fresh.png?x-oss-date=20990101T000000Z&x-oss-expires=600&x-oss-signature=new'

    let refreshCalls = 0
    const ossUrls: string[] = []
    const fetchImpl = vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input)
      if (url === 'https://chat.example/api/v1/chats/records/media-display') {
        refreshCalls += 1
        return new Response(JSON.stringify({
          code: 200,
          data: {
            chat_session_uid: 'chat-dm-1',
            record_uid: 'rec-1',
            media_display_items: [
              { file_asset_uid: 'orig-asset', file_name: 'image.png', mime_type: 'image/png', file_kind: 1, size: pngBytes.length, download_url: freshOrig },
              { file_asset_uid: 'thumb-asset', preview_for_attachment_uid: 'pa-1', file_name: 'preview.webp', mime_type: 'image/webp', file_kind: 1, size: webpBytes.length, download_url: freshThumb },
            ],
          },
        }), { status: 200, headers: { 'content-type': 'application/json' } })
      }
      ossUrls.push(url)
      if (url === freshThumb) return new Response(webpBytes, { status: 200, headers: { 'content-type': 'image/webp' } })
      if (url === freshOrig) return new Response(pngBytes, { status: 200, headers: { 'content-type': 'image/png' } })
      return new Response('expired', { status: 403 })
    }) as typeof fetch

    const { media } = createMediaFixture(fetchImpl)
    const raw = {
      media_display_items: [
        { file_asset_uid: 'orig-asset', file_name: 'image.png', mime_type: 'image/png', file_kind: 1, size: pngBytes.length, download_url: expiredOrig },
        { file_asset_uid: 'thumb-asset', preview_for_attachment_uid: 'pa-1', file_name: 'preview.webp', mime_type: 'image/webp', file_kind: 1, size: webpBytes.length, download_url: expiredThumb },
      ],
      record: {
        payload: {
          content_payload: {
            media_refs: [{
              file_asset_uid: 'orig-asset',
              file_name: 'image.png',
              upload: { attachment_uid: 'pa-1', generation: 1, state: 'ready', kind: 1, size: pngBytes.length, width: 866, height: 864, preview_asset_uid: 'thumb-asset' },
            }],
          },
        },
      },
    }
    const blocks = media.richContentBlocks(raw, 11, [], undefined, {
      kind: 'chat',
      chatSessionUid: 'chat-dm-1',
      recordUid: 'rec-1',
      recordOwnerUserId: 21698,
      relationUid: 'rel-1',
    })
    expect(blocks).toHaveLength(1)
    const block = blocks[0]!
    expect(block.thumbnailRef).toBeDefined()

    const [thumbResult, origResult] = await Promise.all([
      media.fetchMedia(block.thumbnailRef!),
      media.fetchMedia(block.mediaRef),
    ])
    expect(refreshCalls).toBe(1)
    expect(Buffer.from(await thumbResult.response.arrayBuffer())).toEqual(webpBytes)
    expect(Buffer.from(await origResult.response.arrayBuffer())).toEqual(pngBytes)
    expect(ossUrls).toEqual([freshThumb, freshOrig])
    expect(thumbResult.descriptor).not.toHaveProperty('refreshTarget')
    expect(thumbResult.descriptor).not.toHaveProperty('remoteUrl')

    // Re-projecting stale cached timeline data with the older expired URL must not clobber the freshly refreshed URL.
    const reprojected = media.richContentBlocks(raw, 11, [], undefined, {
      kind: 'chat',
      chatSessionUid: 'chat-dm-1',
      recordUid: 'rec-1',
      recordOwnerUserId: 21698,
      relationUid: 'rel-1',
    })[0]!
    const cachedThumb = await media.fetchMedia(reprojected.thumbnailRef!)
    expect(refreshCalls).toBe(1)
    expect(Buffer.from(await cachedThumb.response.arrayBuffer())).toEqual(webpBytes)
  })

  it('retries once after HTTP 403 from OSS by refreshing via chat media-display and fails closed when revoked', async () => {
    const staleUrl = 'https://jotmo-userfiles.oss-cn-hangzhou.aliyuncs.com/no-exp-old.png?sig=old'
    const freshUrl = 'https://jotmo-userfiles.oss-cn-hangzhou.aliyuncs.com/no-exp-new.png?sig=new'
    let revoked = false
    let refreshCalls = 0
    const fetchImpl = vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input)
      if (url === 'https://chat.example/api/v1/chats/records/media-display') {
        refreshCalls += 1
        if (revoked) return new Response(JSON.stringify({ code: 403, msg: 'forbidden' }), { status: 403 })
        return new Response(JSON.stringify({
          code: 200,
          data: {
            chat_session_uid: 'chat-dm-2',
            record_uid: 'rec-2',
            media_display_items: [
              { file_asset_uid: 'asset-2', file_name: 'qr.png', mime_type: 'image/png', file_kind: 1, size: pngBytes.length, download_url: freshUrl },
            ],
          },
        }), { status: 200, headers: { 'content-type': 'application/json' } })
      }
      if (url === staleUrl) return new Response('AccessDenied', { status: 403 })
      if (url === freshUrl) return new Response(pngBytes, { status: 200, headers: { 'content-type': 'image/png' } })
      return new Response('not found', { status: 404 })
    }) as typeof fetch

    const { media } = createMediaFixture(fetchImpl)
    const raw = {
      media_display_items: [
        { file_asset_uid: 'asset-2', file_name: 'qr.png', mime_type: 'image/png', file_kind: 1, size: pngBytes.length, download_url: staleUrl },
      ],
    }
    const block = media.richContentBlocks(raw, 11, [], undefined, {
      kind: 'chat',
      chatSessionUid: 'chat-dm-2',
      recordUid: 'rec-2',
      recordOwnerUserId: 21698,
      relationUid: 'rel-2',
    })[0]!

    const recovered = await media.fetchMedia(block.mediaRef)
    expect(refreshCalls).toBe(1)
    expect(Buffer.from(await recovered.response.arrayBuffer())).toEqual(pngBytes)

    revoked = true
    const revokedBlock = media.richContentBlocks(raw, 11, [], undefined, {
      kind: 'chat',
      chatSessionUid: 'chat-dm-2',
      recordUid: 'rec-2',
      recordOwnerUserId: 21698,
      relationUid: 'rel-2',
    })[0]!
    await expect(media.fetchMedia(revokedBlock.mediaRef)).rejects.toMatchObject({ code: 'media-fetch-failed', httpStatus: 502 })
  })

  it('refreshes expired personal record OSS URLs via /api/v1/records/media/batch-list', async () => {
    const expiredUrl = 'https://jotmo-userfiles.oss-cn-hangzhou.aliyuncs.com/rec-old.png?Expires=1000000000&Signature=old'
    const freshUrl = 'https://jotmo-userfiles.oss-cn-hangzhou.aliyuncs.com/rec-new.png?Expires=4102444800&Signature=new'
    let batchCalls = 0
    const fetchImpl = vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input)
      if (url === 'https://record.example/api/v1/records/media/batch-list') {
        batchCalls += 1
        return new Response(JSON.stringify({
          code: 0,
          data: {
            items: [{
              record_uid: 'self-rec-1',
              items: [{ file_asset_uid: 'self-asset-1', file_name: 'note.png', mime_type: 'image/png', file_kind: 1, size: pngBytes.length, download_url: freshUrl }],
            }],
          },
        }), { status: 200, headers: { 'content-type': 'application/json' } })
      }
      if (url === freshUrl) return new Response(pngBytes, { status: 200, headers: { 'content-type': 'image/png' } })
      return new Response('expired', { status: 403 })
    }) as typeof fetch

    const { media } = createMediaFixture(fetchImpl)
    const raw = {
      record_uid: 'self-rec-1',
      media_display_items: [
        { file_asset_uid: 'self-asset-1', file_name: 'note.png', mime_type: 'image/png', file_kind: 1, size: pngBytes.length, download_url: expiredUrl },
      ],
    }
    const block = media.richContentBlocks(raw, 11)[0]!
    const fetched = await media.fetchMedia(block.mediaRef)
    expect(batchCalls).toBe(1)
    expect(Buffer.from(await fetched.response.arrayBuffer())).toEqual(pngBytes)
  })
})
