import { mkdtemp, mkdir, writeFile, stat, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { act, create, type ReactTestRenderer } from 'react-test-renderer'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { ArkmeMessageContent } from '../src/client/ArkmeRichContent.js'
import { SearchMediaTile } from '../src/client/ArkmeSearchCategories.js'
import { ArkmeVoiceContent } from '../src/client/ArkmeVoiceContent.js'
import {
  canPlayHevc,
  createVideoFallbackErrorHandler,
  getCachedHevcCapability,
  parseVideoVariants,
  resetHevcCapabilityCacheForTesting,
  selectVideoVariantSource,
} from '../src/client/video-codec-guard.js'
import type { ArkmeSessionStore } from '../src/keychain-store.js'
import { createArkmeMediaHandler } from '../src/rich-media-routes.js'
import { FileTransfers } from '../src/services/file-transfers.js'
import { MediaService, ossSignedUrlExpiresAtMillis } from '../src/services/media-service.js'
import { originalFileKey } from '../src/services/original-file-store.js'
import { imagePresentationIdentity } from '../src/services/profile-image.js'
import { ProfileService } from '../src/services/profile-service.js'
import { ArkmePluginError, ServiceRuntime, type ArkmeServiceConfig, type StateStore } from '../src/services/service.js'
import type { ArkmeTimelineItem } from '../src/types.js'

const baseConfig: ArkmeServiceConfig = {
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

let view: ReactTestRenderer | undefined
afterEach(async () => {
  if (view) await act(async () => view!.unmount())
  view = undefined
  resetHevcCapabilityCacheForTesting()
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

describe('Stage 0 + Stage 1 CDN allowlists, redirects, and prepare-upload', () => {
  it('allows media.jotmo.cc (prod) and jotmo-media.senguo.me (test) in originalFileKey, rejects !style thumbnails, and strips auth_key in imagePresentationIdentity', () => {
    expect(originalFileKey('prod', 1, new URL('https://media.jotmo.cc/blob/a.mp4?auth_key=1'))).toMatch(/^[a-f0-9]{64}$/)
    expect(originalFileKey('test', 1, new URL('https://jotmo-media.senguo.me/blob/a.mp4?auth_key=1'))).toMatch(/^[a-f0-9]{64}$/)
    expect(originalFileKey('prod', 1, new URL('https://media.jotmo.cc/blob/photo.jpg!world_feed?auth_key=1'))).toBeUndefined()
    expect(originalFileKey('prod', 1, new URL('https://jotmo-media.senguo.me/blob/a.mp4'))).toBeUndefined()
    expect(originalFileKey('test', 1, new URL('https://media.jotmo.cc/blob/a.mp4'))).toBeUndefined()

    expect(imagePresentationIdentity('https://media.jotmo.cc/avatars/u1.jpg?auth_key=111-0-0-aaa&v=2'))
      .toBe(imagePresentationIdentity('https://media.jotmo.cc/avatars/u1.jpg?auth_key=999-0-0-zzz&v=2'))
    expect(imagePresentationIdentity('https://media.jotmo.cc/avatars/u1.jpg?auth_key=111-0-0-aaa&v=2'))
      .not.toBe(imagePresentationIdentity('https://media.jotmo.cc/avatars/u1.jpg?auth_key=111-0-0-aaa&v=3'))

    const prodRuntime = { config: { ...baseConfig, environment: 'prod' }, requireSession: async () => ({ userId: 7 }), fetchImpl: vi.fn() }
    const prodMedia = new MediaService(prodRuntime as never, {} as never, {} as never, {} as never)
    const ref = prodMedia.issueWorldSoundMediaRef(7, 'https://media.jotmo.cc/world/sound/clip.m4a?auth_key=abc', { recordUID: 'world-sound-x', index: 0 })
    expect(ref).toBeTruthy()
    expect(() => prodMedia.issueWorldSoundMediaRef(7, 'https://evil.example/clip.m4a', { recordUID: 'world-sound-x', index: 0 })).toThrow()
    prodMedia.dispose()
  })

  it('follows 1-hop 302 redirect only to trusted CDN hosts and rejects untrusted redirect targets', async () => {
    const sessions: ArkmeSessionStore = {
      async read() { return { userId: 42, accessToken: 'a', refreshToken: 'r' } },
      async write() {}, async delete() {},
    }
    const calls: Array<{ url: string; init: RequestInit | undefined }> = []
    const fetchImpl = vi.fn(async (input: URL | string | Request, init?: RequestInit) => {
      const urlStr = input instanceof URL ? input.toString() : typeof input === 'string' ? input : input.url
      calls.push({ url: urlStr, init })
      if (urlStr.includes('jotmo-userfiles-test.oss-cn-hangzhou.aliyuncs.com/redirect-ok')) {
        return new Response(null, {
          status: 302,
          headers: { Location: 'https://jotmo-media.senguo.me/v/video.mp4?auth_key=cdn-ok' },
        })
      }
      if (urlStr.includes('jotmo-userfiles-test.oss-cn-hangzhou.aliyuncs.com/redirect-evil')) {
        return new Response(null, {
          status: 302,
          headers: { Location: 'https://evil.example/steal.mp4' },
        })
      }
      return new Response('video-bytes', { status: 206, headers: { 'content-type': 'video/mp4' } })
    })
    const runtime = new ServiceRuntime(baseConfig, sessions, {} as StateStore, fetchImpl as typeof fetch)
    const media = new MediaService(runtime, new ProfileService(runtime), {} as never, { recordUid() { return '' } })

    const okBlocks = media.forwardContentBlocks([{ type: 3, name: 'clip.mp4', mime_type: 'video/mp4', download_url: 'https://jotmo-userfiles-test.oss-cn-hangzhou.aliyuncs.com/redirect-ok.mp4' }], 42)
    const okRes = await media.fetchMedia(okBlocks[0]!.mediaRef, 'bytes=0-10', undefined, false, 'HEAD')
    expect(okRes.response.status).toBe(206)
    await expect(okRes.response.text()).resolves.toBe('video-bytes')
    expect(calls).toHaveLength(2)
    expect(calls[0]!.init?.method).toBe('HEAD')
    expect(calls[0]!.init?.redirect).toBe('manual')
    expect(calls[1]!.url).toBe('https://jotmo-media.senguo.me/v/video.mp4?auth_key=cdn-ok')
    expect(calls[1]!.init?.method).toBe('HEAD')
    expect(calls[1]!.init?.redirect).toBe('error')
    expect((calls[1]!.init?.headers as Record<string, string>).Authorization).toBeUndefined()
    expect((calls[1]!.init?.headers as Record<string, string>).Cookie).toBeUndefined()

    const evilBlocks = media.forwardContentBlocks([{ type: 3, name: 'evil.mp4', mime_type: 'video/mp4', download_url: 'https://jotmo-userfiles-test.oss-cn-hangzhou.aliyuncs.com/redirect-evil.mp4' }], 42)
    await expect(media.fetchMedia(evilBlocks[0]!.mediaRef)).rejects.toMatchObject({ code: 'media-redirect-rejected' })
    media.dispose()
  })

  it('passes storage_scheme: c_blob_v1 in prepare-upload requests', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'arkme-upload-scheme-'))
    const filePath = join(dir, 'sample.bin')
    await writeFile(filePath, Buffer.from('hello-blob'))
    const postedBodies: Array<{ path: string; body: Record<string, unknown> }> = []
    const runtime = {
      config: baseConfig,
      requireSession: async () => ({ userId: 42, accessToken: 'a', refreshToken: 'r' }),
      authenticatedPost: vi.fn(async (path: string, body: Record<string, unknown>) => {
        postedBodies.push({ path, body })
        if (path === '/api/v1/files/prepare-upload') {
          return { upload_session_uid: 'sess-1', upload_url: 'https://jotmo-userfiles-test.oss-cn-hangzhou.aliyuncs.com/put', upload_headers: {} }
        }
        return { file_asset_uid: 'asset-1', file_name: 'sample.bin', mime_type: 'application/octet-stream', size: 10, file_kind: 4 }
      }),
      fetchImpl: vi.fn(async (_url: unknown, init: { body?: AsyncIterable<Uint8Array> }) => {
        if (init?.body) {
          for await (const _ of init.body) { /* drain upload stream */ }
        }
        return new Response(null, { status: 200, headers: { etag: '"etag1"' } })
      }),
    }
    const media = new MediaService(runtime as never, {} as never, {} as never, {} as never)
    try {
      await media.uploadLocalFile(filePath, {
        fileName: 'sample.bin',
        mimeType: 'application/octet-stream',
        size: 10,
        fileKind: 4,
        sha256: 'a'.repeat(64),
      })
      const prepareCall = postedBodies.find(call => call.path === '/api/v1/files/prepare-upload')
      expect(prepareCall?.body.storage_scheme).toBe('c_blob_v1')
      const completeCall = postedBodies.find(call => call.path === '/api/v1/files/complete-upload')
      expect(completeCall?.body.allow_processing).toBe(true)
    } finally {
      media.dispose()
      await rm(dir, { recursive: true, force: true })
    }
  })

  it('retries prepare-upload without storage_scheme on ErrContentBlobDisabled and polls complete-upload while processing', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'arkme-upload-resilience-'))
    const filePath = join(dir, 'large.bin')
    await writeFile(filePath, Buffer.from('hello-resilience'))
    const prepareBodies: Array<Record<string, unknown>> = []
    let completeAttempts = 0
    const runtime = {
      config: baseConfig,
      requireSession: async () => ({ userId: 42, accessToken: 'a', refreshToken: 'r' }),
      authenticatedPost: vi.fn(async (path: string, body: Record<string, unknown>) => {
        if (path === '/api/v1/files/prepare-upload') {
          prepareBodies.push(body)
          if (body.storage_scheme === 'c_blob_v1') {
            throw new ArkmePluginError('arkme-code-1002', 'C content blob uploads are not enabled', false, 400)
          }
          return { upload_session_uid: 'sess-fallback', upload_url: 'https://jotmo-userfiles-test.oss-cn-hangzhou.aliyuncs.com/put', upload_headers: {} }
        }
        if (path === '/api/v1/files/complete-upload') {
          completeAttempts += 1
          // When prepare-upload fell back to non-c_blob_v1, allow_processing must NOT be sent.
          expect(body.allow_processing).toBeUndefined()
          if (completeAttempts === 1) {
            return { completion_status: 'processing', retry_after_ms: 1 }
          }
          return { completion_status: 'completed', file_asset_uid: 'asset-polled', file_name: 'large.bin', mime_type: 'application/octet-stream', size: 16, file_kind: 4 }
        }
        throw new Error(`unexpected path: ${path}`)
      }),
      fetchImpl: vi.fn(async (_url: unknown, init: { body?: AsyncIterable<Uint8Array> }) => {
        if (init?.body) { for await (const _ of init.body) { /* drain */ } }
        return new Response(null, { status: 200, headers: { etag: '"etag-fallback"' } })
      }),
    }
    const media = new MediaService(runtime as never, {} as never, {} as never, {} as never)
    try {
      const asset = await media.uploadLocalFile(filePath, {
        fileName: 'large.bin',
        mimeType: 'application/octet-stream',
        size: 16,
        fileKind: 4,
        sha256: 'b'.repeat(64),
      })
      expect(asset.fileAssetUid).toBe('asset-polled')
      expect(prepareBodies).toHaveLength(2)
      expect(prepareBodies[0]!.storage_scheme).toBe('c_blob_v1')
      expect(prepareBodies[1]!.storage_scheme).toBeUndefined()
      expect(completeAttempts).toBe(2)
    } finally {
      media.dispose()
      await rm(dir, { recursive: true, force: true })
    }
  })

  it('falls back when complete-upload rejects unknown field allow_processing and recovers from transient poll blips without abort-upload', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'arkme-upload-poll-resilience-'))
    const filePath = join(dir, 'clip.mp4')
    await writeFile(filePath, Buffer.from('hello-poll-resilience'))
    const abortCalls: string[] = []
    let completeCallIndex = 0
    const runtime = {
      config: baseConfig,
      requireSession: async () => ({ userId: 42, accessToken: 'a', refreshToken: 'r' }),
      authenticatedPost: vi.fn(async (path: string, body: Record<string, unknown>) => {
        if (path === '/api/v1/files/prepare-upload') {
          return { upload_session_uid: 'sess-cblob', upload_url: 'https://jotmo-userfiles-test.oss-cn-hangzhou.aliyuncs.com/put', upload_headers: {} }
        }
        if (path === '/api/v1/files/abort-upload') {
          abortCalls.push(String(body.upload_session_uid ?? ''))
          return {}
        }
        if (path === '/api/v1/files/complete-upload') {
          completeCallIndex += 1
          if (completeCallIndex === 1) {
            expect(body.allow_processing).toBe(true)
            throw new ArkmePluginError('arkme-code-400', 'json: unknown field "allow_processing"', false, 400)
          }
          expect(body.allow_processing).toBeUndefined()
          if (completeCallIndex === 2) {
            return { completion_status: 'processing', retry_after_ms: 1 }
          }
          if (completeCallIndex === 3) {
            throw new ArkmePluginError('upstream-502', 'transient gateway error', true, 502)
          }
          return { completion_status: 'completed', file_asset_uid: 'asset-recovered', file_name: 'clip.mp4', mime_type: 'video/mp4', size: 21, file_kind: 3 }
        }
        throw new Error(`unexpected path: ${path}`)
      }),
      fetchImpl: vi.fn(async (_url: unknown, init: { body?: AsyncIterable<Uint8Array> }) => {
        if (init?.body) { for await (const _ of init.body) { /* drain */ } }
        return new Response(null, { status: 200, headers: { etag: '"etag-cblob"' } })
      }),
    }
    const media = new MediaService(runtime as never, {} as never, {} as never, {} as never)
    try {
      const asset = await media.uploadLocalFile(filePath, {
        fileName: 'clip.mp4',
        mimeType: 'video/mp4',
        size: 21,
        fileKind: 3,
        sha256: 'c'.repeat(64),
      })
      expect(asset.fileAssetUid).toBe('asset-recovered')
      expect(completeCallIndex).toBe(4)
      expect(abortCalls).toHaveLength(0)
    } finally {
      media.dispose()
      await rm(dir, { recursive: true, force: true })
    }
  })

  it('attaches refreshTarget to videoVariants mediaRefs and refreshes expired CDN auth_key URLs', async () => {
    const expiredTs = Math.floor(Date.now() / 1000) - 60
    const freshTs = Math.floor(Date.now() / 1000) + 3600
    expect(ossSignedUrlExpiresAtMillis(`https://jotmo-media.senguo.me/v/a.mp4?auth_key=${expiredTs}-0-0-abc`)).toBe(expiredTs * 1000)

    const sessions: ArkmeSessionStore = {
      async read() { return { userId: 42, accessToken: 'a', refreshToken: 'r' } },
      async write() {}, async delete() {},
    }
    const fetchedUrls: string[] = []
    const fetchImpl = vi.fn(async (input: URL | string | Request) => {
      const urlStr = input instanceof URL ? input.toString() : typeof input === 'string' ? input : input.url
      fetchedUrls.push(urlStr)
      if (urlStr.includes('/api/v1/records/media/batch-list')) {
        return new Response(JSON.stringify({
          code: 0,
          data: {
            items: [{
              record_uid: 'rec-1',
              items: [{
                file_asset_uid: 'vid-1',
                download_url: `https://jotmo-media.senguo.me/v/orig.mp4?auth_key=${freshTs}-0-0-orig`,
                video_variants: {
                  hevc_url: `https://jotmo-media.senguo.me/v/hevc.mp4?auth_key=${freshTs}-0-0-hevc`,
                  h264_url: `https://jotmo-media.senguo.me/v/h264.mp4?auth_key=${freshTs}-0-0-h264`,
                  poster_url: `https://jotmo-media.senguo.me/v/poster.jpg?auth_key=${freshTs}-0-0-poster`,
                },
              }],
            }],
          },
        }), { status: 200, headers: { 'content-type': 'application/json' } })
      }
      return new Response('hevc-fresh', { status: 206, headers: { 'content-type': 'video/mp4' } })
    })
    const runtime = new ServiceRuntime(baseConfig, sessions, {} as StateStore, fetchImpl as typeof fetch)
    const media = new MediaService(runtime, new ProfileService(runtime), {} as never, { recordUid() { return 'rec-1' } })
    const blocks = media.richContentBlocks({ record_uid: 'rec-1' }, 42, [{
      file_asset_uid: 'vid-1',
      file_name: 'clip.mp4',
      file_kind: 3,
      mime_type: 'video/mp4',
      size: 100,
      download_url: `https://jotmo-media.senguo.me/v/orig.mp4?auth_key=${expiredTs}-0-0-orig`,
      video_variants: {
        hevc_url: `https://jotmo-media.senguo.me/v/hevc.mp4?auth_key=${expiredTs}-0-0-oldhevc`,
        h264_url: `https://jotmo-media.senguo.me/v/h264.mp4?auth_key=${expiredTs}-0-0-oldh264`,
        poster_url: `https://jotmo-media.senguo.me/v/poster.jpg?auth_key=${expiredTs}-0-0-oldposter`,
      },
    }], undefined, { kind: 'record', recordUid: 'rec-1' })

    const hevcMediaRoute = blocks[0]!.videoVariants!.hevcUrl!
    const hevcRef = new URL(`http://127.0.0.1${hevcMediaRoute}`).searchParams.get('ref')!
    const result = await media.fetchMedia(hevcRef, 'bytes=0-9')
    expect(result.response.status).toBe(206)
    expect(fetchedUrls.some(u => u.includes(`auth_key=${freshTs}-0-0-hevc`))).toBe(true)
    media.dispose()
  })
})

describe('Stage 0 + Stage 1 UI media preload reduction, cache headers, and received file pruning', () => {
  it('renders static <img> poster without mounting <video> in GalleryVideoPreview when posterUrl is present', async () => {
    const item: ArkmeTimelineItem = {
      itemUid: 'video-poster-msg',
      status: 1,
      sendAtMillis: 1,
      senderName: 'Tester',
      isMe: true,
      title: '',
      textContent: '',
      contentBlocks: [{
        kind: 'video',
        fileAssetUid: 'v-1',
        mediaRef: 'ref-v1',
        fileName: 'clip.mp4',
        mimeType: 'video/mp4',
        size: 1024,
        durationSec: 15,
        sortOrder: 0,
        videoVariants: {
          h264Url: '/arkme-self/api/media?ref=h264',
          hevcUrl: '/arkme-self/api/media?ref=hevc',
          posterUrl: '/arkme-self/api/media?ref=poster',
        },
      }],
    }
    await act(async () => { view = create(<ArkmeMessageContent item={item} />) })
    expect(view!.root.findAllByType('video')).toHaveLength(0)
    const img = view!.root.findByType('img')
    expect(img.props.src).toBe('/arkme-self/api/media?ref=poster')
    expect(JSON.stringify(view!.toJSON())).toContain('00:15')

    const noDurationItem: ArkmeTimelineItem = {
      ...item,
      itemUid: 'video-poster-no-duration',
      contentBlocks: [{
        ...item.contentBlocks![0]!,
        fileAssetUid: 'v-no-dur',
        mediaRef: 'ref-v-no-dur',
        durationSec: undefined,
      }],
    }
    await act(async () => { view!.update(<ArkmeMessageContent item={noDurationItem} />) })
    const noDurMarkup = JSON.stringify(view!.toJSON())
    expect(noDurMarkup).not.toContain('00:00')
    expect(noDurMarkup).toContain('视频')
  })

  it('parses duration_millis into durationSec in richContentBlocks', () => {
    const sessions: ArkmeSessionStore = {
      async read() { return { userId: 42, accessToken: 'a', refreshToken: 'r' } },
      async write() {}, async delete() {},
    }
    const runtime = new ServiceRuntime(baseConfig, sessions, {} as StateStore, vi.fn() as typeof fetch)
    const media = new MediaService(runtime, new ProfileService(runtime), {} as never)
    const blocks = media.richContentBlocks({}, 42, [{
      file_asset_uid: 'vid-ms',
      file_name: 'clip.mp4',
      file_kind: 3,
      mime_type: 'video/mp4',
      size: 100,
      duration_millis: 6000,
      download_url: 'https://jotmo-media.senguo.me/v/orig.mp4?auth_key=1-0-0-abc',
    }])
    expect(blocks[0]?.durationSec).toBe(6)
    media.dispose()
  })

  it('uses poster <img> or play placeholder in SearchMediaTile (zero <video>) and preload="none" in ArkmeVoiceContent', async () => {
    await act(async () => {
      view = create(<SearchMediaTile url="/media/video.mp4" posterUrl="/media/poster.jpg" video name="demo.mp4" onOpen={() => {}} />)
    })
    expect(view!.root.findAllByType('video')).toHaveLength(0)
    expect(view!.root.findAllByType('img').some(img => img.props.src === '/media/poster.jpg')).toBe(true)

    await act(async () => {
      view!.update(<SearchMediaTile url="/media/video.mp4" video name="demo.mp4" onOpen={() => {}} />)
    })
    expect(view!.root.findAllByType('video')).toHaveLength(0)
    expect(JSON.stringify(view!.toJSON())).toContain('▶')
    expect(JSON.stringify(view!.toJSON())).toContain('视频')

    await act(async () => {
      view!.update(<ArkmeVoiceContent sourceKey="voice-1" src="/media/voice.m4a" durationSeconds={8} />)
    })
    expect(view!.root.findByType('audio').props.preload).toBe('none')
  })

  it('sets private, max-age=3600, upgrades application/octet-stream to concrete descriptor mimeType, and forwards etag/last-modified in createArkmeMediaHandler', async () => {
    const mockService = {
      fetchMedia: vi.fn(async () => ({
        response: new Response(null, {
          status: 206,
          headers: {
            'content-type': 'application/octet-stream',
            'content-range': 'bytes 0-9/100',
            etag: '"abc123"',
            'last-modified': 'Wed, 21 Oct 2026 07:28:00 GMT',
          },
        }),
        descriptor: { mimeType: 'video/mp4', fileName: 'clip.mp4', sourceBound: false },
      })),
    }
    const handler = createArkmeMediaHandler(mockService as never, {
      expectedPort: 4173,
      allowNonLoopback: false,
      temporaryDirectory: tmpdir(),
      maxUploadBytes: 1024 * 1024,
    })
    let writtenHeaders: Record<string, string> = {}
    const req = {
      method: 'HEAD',
      url: '/arkme-self/api/media?ref=abc',
      headers: { host: '127.0.0.1:4173', range: 'bytes=0-9' },
      socket: { remoteAddress: '127.0.0.1' },
    }
    const res = {
      headersSent: false,
      once: vi.fn(),
      removeListener: vi.fn(),
      writeHead: vi.fn((_status: number, headers: Record<string, string>) => { writtenHeaders = headers }),
      end: vi.fn(),
      destroy: vi.fn(),
    }
    await handler(req as never, res as never)
    expect(writtenHeaders['Content-Type']).toBe('video/mp4')
    expect(writtenHeaders['Cache-Control']).toBe('private, max-age=3600')
    expect(writtenHeaders.etag).toBe('"abc123"')
    expect(writtenHeaders['last-modified']).toBe('Wed, 21 Oct 2026 07:28:00 GMT')
  })

  it('prunes stale received files older than 7 days in FileTransfers while keeping recent received files', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'arkme-file-prune-'))
    const userDir = join(dir, '42')
    await mkdir(userDir, { recursive: true })
    const staleRef = 'arkme-file-v1.11111111-1111-4111-8111-111111111111'
    const recentRef = 'arkme-file-v1.22222222-2222-4222-8222-222222222222'
    await writeFile(join(userDir, staleRef), 'old-received')
    await writeFile(join(userDir, recentRef), 'new-received')
    await writeFile(join(userDir, 'state.json'), JSON.stringify({
      version: 1,
      files: {
        [staleRef]: {
          fileRef: staleRef,
          origin: 'received',
          fileName: 'old.txt',
          mimeType: 'text/plain',
          size: 12,
          fileKind: 4,
          sha256: 'a'.repeat(64),
          createdAtMillis: Date.now() - 8 * 24 * 3600_000,
        },
        [recentRef]: {
          fileRef: recentRef,
          origin: 'received',
          fileName: 'recent.txt',
          mimeType: 'text/plain',
          size: 12,
          fileKind: 4,
          sha256: 'b'.repeat(64),
          createdAtMillis: Date.now() - 1 * 24 * 3600_000,
        },
      },
      tasks: [],
      originals: {
        'media-ref-stale': staleRef,
        'media-ref-recent': recentRef,
      },
    }))
    const srcFresh = join(dir, 'fresh-local.txt')
    await writeFile(srcFresh, 'fresh-local')
    const service = new FileTransfers(dir, {
      currentUser: async () => 42,
      retainedFileRefs: async () => [],
    } as never, 100 * 1024 * 1024)
    try {
      // Trigger prune() via stage()
      const fresh = await service.stage(srcFresh, { fileName: 'fresh.txt', mimeType: 'text/plain', size: 11 }, 42)
      await expect(service.readLocal(staleRef)).rejects.toMatchObject({ code: 'file-ref-invalid' })
      await expect(stat(join(userDir, staleRef))).rejects.toThrow()
      const keptRecent = await service.readLocal(recentRef)
      await expect(stat(keptRecent.path)).resolves.toBeDefined()
      const freshRead = await service.readLocal(fresh.fileRef)
      await expect(stat(freshRead.path)).resolves.toBeDefined()
      const { readFile } = await import('node:fs/promises')
      const persisted = JSON.parse(await readFile(join(userDir, 'state.json'), 'utf8')) as { originals: Record<string, string> }
      expect(persisted.originals['media-ref-stale']).toBeUndefined()
      expect(persisted.originals['media-ref-recent']).toBe(recentRef)
    } finally {
      await rm(dir, { recursive: true, force: true })
    }
  })
})

describe('Stage 1 H.265 compatibility guard & fallback helper', () => {
  it('defaults to H.264 when hardware HEVC is not confirmed and selects HEVC only when confirmed', async () => {
    vi.stubGlobal('document', { createElement: () => ({ canPlayType: () => 'probably' }) })
    vi.stubGlobal('navigator', {
      mediaCapabilities: {
        decodingInfo: vi.fn(async () => ({ supported: true, smooth: true, powerEfficient: false })),
      },
    })
    expect(getCachedHevcCapability()).toBeUndefined()
    await expect(canPlayHevc()).resolves.toBe(false)
    expect(getCachedHevcCapability()).toBe(false)

    resetHevcCapabilityCacheForTesting()
    expect(getCachedHevcCapability()).toBeUndefined()
    vi.stubGlobal('navigator', {
      mediaCapabilities: {
        decodingInfo: vi.fn(async () => ({ supported: true, smooth: true, powerEfficient: true })),
      },
    })
    await expect(canPlayHevc()).resolves.toBe(true)
    expect(getCachedHevcCapability()).toBe(true)

    const variants = parseVideoVariants({
      h264_url: 'https://media.jotmo.cc/v/h264.mp4',
      hevc_url: 'https://media.jotmo.cc/v/hevc.mp4',
      poster_url: 'https://media.jotmo.cc/v/poster.jpg',
    })
    expect(selectVideoVariantSource('https://fallback.mp4', variants, false)).toEqual({
      src: 'https://media.jotmo.cc/v/h264.mp4',
      fallbackUrl: 'https://fallback.mp4',
      fallbackUrls: ['https://fallback.mp4'],
    })
    expect(selectVideoVariantSource('https://fallback.mp4', variants, true)).toEqual({
      src: 'https://media.jotmo.cc/v/hevc.mp4',
      fallbackUrl: 'https://media.jotmo.cc/v/h264.mp4',
      fallbackUrls: ['https://media.jotmo.cc/v/h264.mp4', 'https://fallback.mp4'],
    })

    const fallbacks: string[] = []
    const onTerminalError = vi.fn()
    const onError = createVideoFallbackErrorHandler({
      fallbackUrls: ['https://media.jotmo.cc/v/h264.mp4', 'https://fallback.mp4'],
      onFallback: url => { fallbacks.push(url) },
      onTerminalError,
    })
    onError()
    onError()
    expect(fallbacks).toEqual(['https://media.jotmo.cc/v/h264.mp4', 'https://fallback.mp4'])
    expect(onTerminalError).not.toHaveBeenCalled()
    onError()
    expect(onTerminalError).toHaveBeenCalledOnce()
  })
})
