import { describe, expect, it, vi } from 'vitest'
import { createServer } from 'node:http'
import type { AddressInfo } from 'node:net'
import type { ArkmeSessionStore } from '../../src/keychain-store.js'
import { createArkmeMediaHandler } from '../../src/rich-media-routes.js'
import { MediaService } from '../../src/services/media-service.js'
import { ProfileService } from '../../src/services/profile-service.js'
import { ServiceRuntime, type ArkmeServiceConfig, type StateStore } from '../../src/services/service.js'

const config: ArkmeServiceConfig = {
  environment: 'test', authBaseUrl: 'https://auth.test', subjectBaseUrl: 'https://subject.test',
  recordBaseUrl: 'https://record.test', chatBaseUrl: 'https://chat.test', botBaseUrl: 'https://bot.test',
  imBaseUrl: 'https://im.test', webrtcBaseUrl: 'https://webrtc.test', worldBaseUrl: 'https://world.test',
  relationBaseUrl: 'https://relation.test', intelligentBaseUrl: 'https://intelligent.test',
  routePath: '/arkme-self/api', audioBaseUrl: 'https://audio.test', requestTimeoutMs: 5_000,
  maxTextLength: 20_000, geetestCaptchaId: 'captcha-test-id-1234567890', interwovenMomentsEnabled: true,
}

describe('MediaService', () => {
  it.each(['', '   ', undefined])('uses the original when the image preview is %j', async preview => {
    const sessions: ArkmeSessionStore = { async read() { return { userId: 42, accessToken: 'fixture', refreshToken: 'fixture' } }, async write() {}, async delete() {} }
    const fetchImpl = vi.fn(async () => new Response('image', { headers: { 'content-type': 'image/jpeg' } }))
    const runtime = new ServiceRuntime(config, sessions, {} as StateStore, fetchImpl)
    const media = new MediaService(runtime, new ProfileService(runtime), {} as never, {} as never)
    const original = 'https://jotmo-userfiles-test.oss-cn-hangzhou.aliyuncs.com/photo.jpg'
    const raw = { content_payload: { media_refs: [{ file_asset_uid: 'photo', file_kind: 1, file_name: 'photo.jpg',
      mime_type: 'image/jpeg', preview_url: preview, download_url: original }] } }
    const blocks = media.richContentBlocks(raw, 42)
    expect(blocks).toHaveLength(1)
    expect(media.recordMediaUnavailable(raw, blocks)).toBe(false)
    expect(await (await media.fetchMedia(blocks[0]!.mediaRef)).response.text()).toBe('image')
    expect(fetchImpl).toHaveBeenCalledExactlyOnceWith(new URL(original), expect.anything())
  })
  it('resolves a private locator on demand and does not cache its mutable revision', async () => {
    const sessions: ArkmeSessionStore = {
      async read() { return { userId: 42, accessToken: 'fixture', refreshToken: 'fixture' } },
      async write() {}, async delete() {},
    }
    const locator = { child_id: '123456789012345678901234', source: 'enhanced' as const, ordinal: 7 }
    let revision = 'a'.repeat(64)
    const fetchImpl = vi.fn(async (url: URL | RequestInfo, init?: RequestInit) => {
      expect(new URL(String(url)).pathname).toBe('/api/v1/audio/playback/resolve')
      expect(JSON.parse(String(init?.body))).toEqual(locator)
      return new Response(JSON.stringify({ code: 200, data: {
        clip_ref: { ...locator, audio_revision: revision },
        content_path: `/api/v1/audio/clips/${locator.child_id}/enhanced/7/${revision}`,
        content_type: 'audio/ogg', duration_ms: 1200,
      } }), { headers: { 'content-type': 'application/json' } })
    })
    const runtime = new ServiceRuntime(config, sessions, {} as StateStore, fetchImpl)
    const media = new MediaService(runtime, new ProfileService(runtime), {} as never, {} as never)
    const input = { viewerUserId: 42, locator }
    const first = await media.issueRecordingPlaybackMediaRef(input)
    revision = 'b'.repeat(64)
    const second = await media.issueRecordingPlaybackMediaRef(input)
    expect(first).toMatch(/^arkme-media-v1\./)
    expect(second).not.toBe(first)
    expect(second).not.toContain(locator.child_id)
    expect(fetchImpl).toHaveBeenCalledTimes(2)
  })

  it('propagates optional origin_kind from playback resolve and context playback while ignoring unknown values', async () => {
    const sessions: ArkmeSessionStore = {
      async read() { return { userId: 42, accessToken: 'fixture', refreshToken: 'fixture' } },
      async write() {}, async delete() {},
    }
    const locator = { child_id: '123456789012345678901234', source: 'primary' as const, ordinal: 0 }
    const revision = 'c'.repeat(64)
    let originField: unknown = 'pendant'
    const fetchImpl = vi.fn(async () => new Response(JSON.stringify({ code: 200, data: {
      clip_ref: { ...locator, audio_revision: revision },
      content_path: `/api/v1/audio/clips/${locator.child_id}/primary/0/${revision}`,
      content_type: 'audio/ogg',
      duration_ms: 1500,
      ...(originField === undefined ? {} : { origin_kind: originField }),
    } }), { headers: { 'content-type': 'application/json' } }))
    const runtime = new ServiceRuntime(config, sessions, {} as StateStore, fetchImpl)
    const media = new MediaService(runtime, new ProfileService(runtime), {} as never, {} as never)

    const pendant = await media.issueRecordingPlaybackMedia({ viewerUserId: 42, locator })
    expect(pendant.playbackRef).toMatch(/^arkme-media-v1\./)
    expect(pendant.originKind).toBe('pendant')

    originField = undefined
    const legacy = await media.issueRecordingPlaybackMedia({ viewerUserId: 42, locator })
    expect(legacy.originKind).toBeUndefined()

    originField = 'future_unknown_origin'
    const unknown = await media.issueRecordingPlaybackMedia({ viewerUserId: 42, locator })
    expect(unknown.originKind).toBeUndefined()

    vi.spyOn(runtime, 'authenticatedAudioPost').mockResolvedValue({
      clips: [
        { clip_ref: { ...locator, audio_revision: revision }, mime_type: 'audio/ogg', start_offset_ms: 0, end_offset_ms: 800, origin_kind: 'legacy_hardware' },
        { clip_ref: { ...locator, ordinal: 1, audio_revision: revision }, mime_type: 'audio/ogg', start_offset_ms: 800, end_offset_ms: 1600 },
      ],
    })
    const ctx = await media.issueContextPlayback({ child_id: locator.child_id })
    expect(ctx.clips[0]?.originKind).toBe('legacy_hardware')
    expect(ctx.clips[1]?.originKind).toBeUndefined()
  })

  it.each(['ordinal', 'path', 'mime', 'duration'])('rejects mismatched locator resolution %s without OSS fallback', async mode => {
    const sessions: ArkmeSessionStore = {
      async read() { return { userId: 42, accessToken: 'fixture', refreshToken: 'fixture' } },
      async write() {}, async delete() {},
    }
    const locator = { child_id: '123456789012345678901234', source: 'primary' as const, ordinal: 0 }
    const revision = 'a'.repeat(64)
    const fetchImpl = vi.fn(async () => new Response(JSON.stringify({ code: 200, data: {
      clip_ref: { ...locator, ordinal: mode === 'ordinal' ? 1 : 0, audio_revision: revision },
      content_path: mode === 'path' ? 'https://untrusted.test/audio' : `/api/v1/audio/clips/${locator.child_id}/primary/0/${revision}`,
      content_type: mode === 'mime' ? 'text/html' : 'audio/ogg', duration_ms: mode === 'duration' ? 0 : 1000,
    } }), { headers: { 'content-type': 'application/json' } }))
    const runtime = new ServiceRuntime(config, sessions, {} as StateStore, fetchImpl)
    const media = new MediaService(runtime, new ProfileService(runtime), {} as never, {} as never)
    await expect(media.issueRecordingPlaybackMediaRef({ viewerUserId: 42, locator })).rejects.toMatchObject({ code: 'recording-media-invalid' })
    expect(fetchImpl).toHaveBeenCalledTimes(1)
  })

  it('discards a locator response after the account changes', async () => {
    let userId = 42
    const sessions: ArkmeSessionStore = {
      async read() { return { userId, accessToken: 'fixture', refreshToken: 'fixture' } },
      async write() {}, async delete() {},
    }
    const fetchImpl = vi.fn(async () => {
      userId = 99
      return new Response(JSON.stringify({ code: 200, data: {} }), { headers: { 'content-type': 'application/json' } })
    })
    const runtime = new ServiceRuntime(config, sessions, {} as StateStore, fetchImpl)
    const media = new MediaService(runtime, new ProfileService(runtime), {} as never, {} as never)
    await expect(media.issueRecordingPlaybackMediaRef({ viewerUserId: 42, locator: { child_id: '123456789012345678901234', source: 'primary', ordinal: 0 } }))
      .rejects.toMatchObject({ code: 'recording-playback-account-mismatch' })
    expect(fetchImpl).toHaveBeenCalledTimes(1)
  })

  it('uses an opaque account-scoped ref for semantic playback without OSS credentials', async () => {
    let userId = 42
    const sessions: ArkmeSessionStore = {
      async read() { return { userId, accessToken: 'private-fixture', refreshToken: 'refresh' } },
      async write() {}, async delete() {},
    }
    const fetchImpl = vi.fn(async (url: URL | RequestInfo) => String(url).endsWith('/playback/resolve')
      ? new Response(JSON.stringify({ code: 200, data: { clip_ref: clip, content_path: `/api/v1/audio/clips/${clip.child_id}/enhanced/3/${clip.audio_revision}`, content_type: 'audio/ogg', duration_ms: 1000 } }), { headers: { 'content-type': 'application/json' } })
      : new Response('audio', { headers: { 'content-type': 'audio/ogg', 'content-length': '5' } }))
    const runtime = new ServiceRuntime(config, sessions, {} as StateStore, fetchImpl)
    const media = new MediaService(runtime, new ProfileService(runtime), {} as never, {} as never)
    const clip = { child_id: '123456789012345678901234', source: 'enhanced' as const, ordinal: 3, audio_revision: 'a'.repeat(64) }
    const mediaRef = await media.issueRecordingPlaybackMediaRef({
      viewerUserId: 42, locator: { child_id: clip.child_id, source: clip.source, ordinal: clip.ordinal },
    })
    expect(mediaRef).toMatch(/^arkme-media-v1\./)
    expect(mediaRef).not.toContain(clip.child_id)
    expect(fetchImpl).toHaveBeenCalledTimes(1)
    const result = await media.fetchMedia(mediaRef)
    expect(await result.response.text()).toBe('audio')
    expect(fetchImpl).toHaveBeenCalledTimes(2)
    expect(new URL(String(fetchImpl.mock.calls[1]![0])).pathname).toBe(`/api/v1/audio/clips/${clip.child_id}/enhanced/3/${clip.audio_revision}`)
    userId = 99
    await expect(media.fetchMedia(mediaRef)).rejects.toMatchObject({ code: 'media-ref-invalid' })
    expect(fetchImpl).toHaveBeenCalledTimes(2)
  })
  it.each(['audio/ogg', 'audio/flac', 'audio/mpeg', 'audio/mp4', 'audio/wav'])('proxies authorized context playback for %s with account and range boundaries', async mimeType => {
    let userId = 42
    const url = 'https://jotmo-useraudio-test.oss-cn-hangzhou.aliyuncs.com/audio_output/clip?Signature=fixture'
    const fetchImpl = vi.fn(async () => new Response('audio', { status: 206, headers: {
      'content-length': '5', 'content-type': mimeType, 'content-range': 'bytes 0-4/100', 'accept-ranges': 'bytes',
    } }))
    const runtime = new ServiceRuntime(config, { read: async () => ({ userId, accessToken: 'a', refreshToken: 'r' }), write: async () => {}, delete: async () => {} }, {} as StateStore, fetchImpl)
    const media = new MediaService(runtime, new ProfileService(runtime), {} as never, {} as never)
    const clipRef = { child_id: '123456789012345678901234', source: 'primary', ordinal: 2, audio_revision: 'a'.repeat(64) }
    const read = vi.spyOn(runtime, 'authenticatedAudioPost').mockResolvedValue({ clips: [{ clip_ref: clipRef, mime_type: mimeType, start_offset_ms: 100, end_offset_ms: 900 }] })
    const request = { session_id: 'session', child_id: clipRef.child_id, evidence_id: 'evidence', version: 'version', ordinal: 0, from: 1, to: 8 }
    const { clips } = await media.issueContextPlayback(request)
    expect(read).toHaveBeenCalledWith('/api/v1/audio/context/playback', request, expect.objectContaining({ userId: 42 }), undefined, expect.objectContaining({ bypassCache: true }))
    expect(clips[0]).toMatchObject({ mimeType, startOffsetMillis: 100, endOffsetMillis: 900 })
    expect(JSON.stringify(clips)).not.toContain(url)
    const response = await media.fetchMedia(clips[0]!.playbackRef, 'bytes=0-4')
    expect(response.response.status).toBe(206)
    expect(response.response.headers.get('content-type')).toBe(mimeType)
    await expect(response.response.text()).resolves.toBe('audio')
    expect(new URL(String(fetchImpl.mock.calls[0]![0])).pathname).toBe(`/api/v1/audio/clips/${clipRef.child_id}/primary/2/${clipRef.audio_revision}`)
    expect(new Headers(fetchImpl.mock.calls[0]![1]?.headers).get('range')).toBe('bytes=0-4')
    userId = 99
    await expect(media.fetchMedia(clips[0]!.playbackRef)).rejects.toMatchObject({ code: 'media-ref-invalid' })
    expect(fetchImpl).toHaveBeenCalledTimes(1)
  })

  it.each([
    { mime_type: 'video/mp4' }, { mime_type: 'application/octet-stream' },
    { url: 'https://evil.test/clip?Signature=fixture' },
    { url: 'https://jotmo-useraudio-prod.oss-cn-hangzhou.aliyuncs.com/clip?Signature=fixture' },
    { start_offset_ms: -1 }, { end_offset_ms: 0 },
  ])('rejects invalid context playback before issuing a media reference: %j', async invalidClip => {
    const runtime = new ServiceRuntime(config, { read: async () => ({ userId: 42, accessToken: 'a', refreshToken: 'r' }), write: async () => {}, delete: async () => {} }, {} as StateStore, vi.fn())
    const media = new MediaService(runtime, new ProfileService(runtime), {} as never, {} as never)
    vi.spyOn(runtime, 'authenticatedAudioPost').mockResolvedValue({ clips: [{ url: 'https://jotmo-useraudio-test.oss-cn-hangzhou.aliyuncs.com/clip?Signature=fixture', mime_type: 'audio/mp4', start_offset_ms: 0, end_offset_ms: 1000, ...invalidClip }] })
    await expect(media.issueContextPlayback({})).rejects.toMatchObject({ code: 'offline-context-audio-invalid' })
  })

  it.each([true, false])('loads the recorded asset rather than the current avatar (asset available: %s)', async available => {
    const fetchImpl = vi.fn(async () => new Response(Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR4nGP4z8DwHwAFAAH/iZk9HQAAAABJRU5ErkJggg==', 'base64'), { headers: { 'Content-Type': 'image/png' } }))
    const runtime = new ServiceRuntime(config, { read: async () => ({ userId: 42, accessToken: 'a', refreshToken: 'r' }), write: async () => {}, delete: async () => {} }, {} as StateStore, fetchImpl)
    const profile = new ProfileService(runtime)
    const currentProfile = vi.spyOn(profile, 'publicProfilesByUserIds')
    const media = new MediaService(runtime, profile, {} as never, { recordUid: () => '' })
    const assets = vi.spyOn(runtime, 'authenticatedPost').mockResolvedValue({ items: available ? [{
      file_asset_uid: 'old-avatar', status: 'ready',
      preview_url: 'https://jotmo-userfiles-test.oss-cn-hangzhou.aliyuncs.com/avatar/old.png?x-oss-signature=fixture',
    }] : [] })
    if (available) await expect(media.readImage('file_asset://old-avatar')).resolves.toMatchObject({ mediaType: 'image/png', bytes: 70 })
    else await expect(media.readImage('file_asset://old-avatar')).rejects.toMatchObject({ code: 'image-ref-unavailable' })
    expect(assets).toHaveBeenCalledWith('/api/v1/files/assets/query', { file_asset_uids: ['old-avatar'] }, expect.objectContaining({ userId: 42 }), undefined, { lane: 'interactive-read' })
    expect(currentProfile).not.toHaveBeenCalled()
    expect(fetchImpl).toHaveBeenCalledTimes(available ? 1 : 0)
  })
  it.each([1, 2])('projects an explicit Live pair for cover render role %s', async (coverRenderRole) => {
    const media = new MediaService({ config: {} } as ServiceRuntime, {} as never, {} as never, {} as never)
    const refs = [
      { file_asset_uid: 'cover', render_role: coverRenderRole, dynamic_photo: { logical_uid: 'live', role: 'cover' }, file_name: 'photo.jpg', mime_type: 'image/jpeg', file_kind: 1, preview_url: 'https://example.test/cover' },
      { file_asset_uid: 'motion', render_role: 4, dynamic_photo: { logical_uid: 'live', role: 'motion' }, file_name: 'photo.mov', mime_type: 'video/quicktime', file_kind: 3, download_url: 'https://example.test/motion' },
    ]
    const raw = { content_payload: { media_refs: refs } }
    const blocks = media.richContentBlocks(raw, 42)
    expect(blocks).toHaveLength(1)
    expect(blocks[0]).toMatchObject({ kind: 'image', fileAssetUid: 'cover', dynamicPhoto: { logicalUid: 'live', motion: { kind: 'video', fileAssetUid: 'motion' } } })
    expect(JSON.stringify(blocks)).not.toContain('https:')
    expect(media.recordMediaUnavailable(raw, blocks)).toBe(false)
    const missing = { content_payload: { media_refs: [refs[0], { ...refs[1], download_url: '' }] } }
    const partial = media.richContentBlocks(missing, 42)
    expect(partial).toHaveLength(1)
    expect(partial[0]).toMatchObject({ dynamicPhoto: { logicalUid: 'live' } })
    expect(partial[0]?.dynamicPhoto?.motion).toBeUndefined()
    expect(media.recordMediaUnavailable(missing, partial)).toBe(true)
  })

  it('never pairs by name, sender, background role or ambiguous logical identity', () => {
    const media = new MediaService({ config: {} } as ServiceRuntime, {} as never, {} as never, {} as never)
    const cover = { file_asset_uid: 'cover', render_role: 1, dynamic_photo: { logical_uid: 'pair', role: 'cover' }, file_name: 'same.jpg', mime_type: 'image/jpeg', preview_url: 'https://example.test/cover' }
    const motion = { file_asset_uid: 'motion', render_role: 4, dynamic_photo: { logical_uid: 'pair', role: 'motion' }, file_name: 'same.mov', mime_type: 'video/quicktime', download_url: 'https://example.test/motion' }
    for (const others of [
      [{ ...motion, content_file_role: 4 }],
      [motion, { ...motion, file_asset_uid: 'duplicate-motion' }],
      [{ ...motion, dynamic_photo: { logical_uid: 'other', role: 'motion' } }],
    ]) {
      const blocks = media.richContentBlocks({ content_payload: { media_refs: [cover, ...others] } }, 42)
      expect(blocks[0]?.dynamicPhoto?.motion).toBeUndefined()
    }
    const ordinary = media.richContentBlocks({ content_payload: { media_refs: [
      { ...cover, dynamic_photo: undefined }, { ...motion, dynamic_photo: undefined, render_role: 1 },
    ] } }, 42)
    expect(ordinary.map(block => block.kind)).toEqual(['image', 'video'])
    expect(ordinary.every(block => block.dynamicPhoto === undefined)).toBe(true)
  })

  it('proxies trusted production COS call audio with ranges and account isolation', async () => {
    let userId = 42
    const sessions: ArkmeSessionStore = {
      async read() { return { userId, accessToken: 'fixture', refreshToken: 'fixture' } },
      async write() {}, async delete() {},
    }
    const fetchImpl = vi.fn(async () => new Response('audio', { status: 206 }))
    const runtime = new ServiceRuntime({ ...config, environment: 'prod' }, sessions, {} as StateStore, fetchImpl)
    const media = new MediaService(runtime, new ProfileService(runtime), {} as never, {} as never)
    const url = 'https://webrtc-record-prod-1403070603.cos.ap-shanghai.myqcloud.com/clip.wav?q-signature=secret'
    const blocks = media.forwardContentBlocks([{ type: 2, download_url: url }], 42)
    expect(blocks).toHaveLength(1)
    const result = await media.fetchMedia(blocks[0]!.mediaRef, 'bytes=0-4')
    expect(result.response.status).toBe(206)
    await expect(result.response.text()).resolves.toBe('audio')
    expect(fetchImpl).toHaveBeenCalledWith(new URL(url), expect.objectContaining({ headers: { Range: 'bytes=0-4' }, redirect: 'manual' }))
    for (const rejected of [url.replace('https:', 'http:'), url.replace('https://', 'https://user:pass@'),
      url.replace('.com/', '.com:8443/'), `${url}#fragment`, url.replace('.com/', '.com.evil.test/'),
      url.replace('1403070603', '9999999999')]) {
      expect(media.forwardContentBlocks([{ type: 2, download_url: rejected }], 42)).toEqual([])
    }
    runtime.config.environment = 'test'
    expect(media.forwardContentBlocks([{ type: 2, download_url: url }], 42)).toEqual([])
    await expect(media.fetchMedia(blocks[0]!.mediaRef)).rejects.toMatchObject({ code: 'media-host-rejected' })
    runtime.config.environment = 'prod'
    userId = 99
    await expect(media.fetchMedia(blocks[0]!.mediaRef)).rejects.toMatchObject({ code: 'media-ref-invalid' })
    expect(fetchImpl).toHaveBeenCalledTimes(1)
  })

  it('marks partially resolved media by asset identity, not just by count', () => {
    const runtime = { config: {} } as ServiceRuntime
    const media = new MediaService(runtime, {} as never, {} as never, { recordUid() { return 'r' } })
    const refs = ['a', 'b'].map((file_asset_uid, sort_order) => ({ file_asset_uid, sort_order,
      file_name: `${file_asset_uid}.png`, mime_type: 'image/png', file_kind: 1 }))
    const raw = { record: { version: 8, payload: { content_payload: { media_refs: refs } } },
      media_display_items: [{ ...refs[0], preview_url: 'https://example.test/a' }] }
    const blocks = media.richContentBlocks(raw, 42)
    expect(blocks).toHaveLength(1)
    expect(media.recordMediaUnavailable(raw, blocks)).toBe(true)
    expect(media.recordMediaUnavailable(raw, [blocks[0]!, { ...blocks[0]!, fileAssetUid: 'wrong' }])).toBe(true)
    expect(media.recordMediaUnavailable(raw, [blocks[0]!, { ...blocks[0]!, fileAssetUid: 'b' }])).toBe(false)
    expect(media.recordMediaUnavailable({ content_payload: { media_refs: [] } }, [])).toBe(false)
    expect(media.recordMediaUnavailable({ content_payload: { media_refs: [
      { file_asset_uid: 'background', content_file_role: 4 },
    ] } }, [])).toBe(false)
    expect(media.recordMediaUnavailable({ content_payload: { voice: { source_file_asset_uid: 'voice' } } }, [])).toBe(true)
    runtime.config.richMediaRenderEnabled = false
    expect(media.recordMediaUnavailable(raw, [])).toBe(false)
  })

  it('logs the final profile image failure once with its upstream status and no signed URL', async () => {
    const session = { userId: 42, accessToken: 'SECRET_ACCESS', refreshToken: 'SECRET_REFRESH' }
    const sessions: ArkmeSessionStore = { async read() { return session }, async write() {}, async delete() {} }
    const url = 'https://jotmo-userfiles-test.oss-cn-hangzhou.aliyuncs.com/avatar/private.jpg?x-oss-signature=SECRET_SIGNATURE'
    const runtime = new ServiceRuntime(config, sessions, {
      async uniqueCode() { return 'SECRET_DEVICE_KEY' },
    } as StateStore, vi.fn(async () => new Response('SECRET_RESPONSE', { status: 403 })))
    const profile = new ProfileService(runtime)
    vi.spyOn(profile, 'publicProfilesByUserIds').mockResolvedValue(new Map([[88, {
      userId: 88, displayName: 'SECRET_NAME', nickname: 'SECRET_NAME', avatarUrl: url,
    }]]))
    vi.spyOn(profile, 'publicProfileSummariesByUserIds').mockResolvedValue(new Map([[88, { userId: 88, displayName: 'SECRET_NAME', nickname: 'SECRET_NAME', avatarUrl: url }]]))
    const media = new MediaService(runtime, profile, {} as never, { recordUid() { return '' } })
    const ref = await profile.sealProfileImageRef(42, 88)
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    try {
      const results = await Promise.allSettled([media.readImage(ref), media.readImage(ref)])
      expect(results).toEqual([
        { status: 'rejected', reason: expect.objectContaining({ code: 'image-download-failed', httpStatus: 502 }) },
        { status: 'rejected', reason: expect.objectContaining({ code: 'image-download-failed', httpStatus: 502 }) },
      ])
      expect(warn).toHaveBeenCalledOnce()
      const line = String(warn.mock.calls[0]![0])
      expect(JSON.parse(line.slice('[ArkmeAvatarDiag] '.length))).toMatchObject({
        event: 'image_read_failed', viewerUserId: 42, referenceTargetUserId: 88,
        error: { code: 'image-download-failed', httpStatus: 502, upstreamStatus: 403 },
      })
      expect(line).not.toMatch(/SECRET|https:|arkme-profile-image-v1/)
    } finally { warn.mockRestore() }
  })

  it('rejects a direct upload before remote prepare when its captured account changed', async () => {
    const authenticatedPost = vi.fn()
    const media = new MediaService({
      config: { richMediaSendEnabled: true, maxUploadBytes: 1_000 },
      requireSession: async () => ({ userId: 43, accessToken: 'access', refreshToken: 'refresh' }),
      authenticatedPost,
    } as never, {} as never, {} as never, {} as never)

    await expect(media.uploadLocalFile('not-read-because-account-mismatch', {
      size: 10, sha256: 'a'.repeat(64), mimeType: 'audio/mp4', fileName: 'background.m4a', fileKind: 2,
    }, { expectedUserId: 42 })).rejects.toMatchObject({ code: 'file-account-changed' })
    expect(authenticatedPost).not.toHaveBeenCalled()
  })

  it('keeps previews separate from originals and classifies a stale file-marked MP3 as audio', async () => {
    const sessions: ArkmeSessionStore = { async read() { return { userId: 42, accessToken: 'fixture', refreshToken: 'fixture' } }, async write() {}, async delete() {} }
    const fetchImpl = vi.fn(async () => new Response('original'))
    const runtime = new ServiceRuntime(config, sessions, {} as StateStore, fetchImpl)
    const media = new MediaService(runtime, new ProfileService(runtime), {} as never, { recordUid() { return '' } })
    const origin = 'https://jotmo-userfiles-test.oss-cn-hangzhou.aliyuncs.com/'
    const blocks = media.richContentBlocks({ media_display_items: [
      { file_asset_uid: 'image-1', file_kind: 1, file_name: 'a.png', mime_type: 'image/png', preview_url: `${origin}preview`, download_url: `${origin}original`, size: 8 },
      { file_asset_uid: 'image-2', file_kind: 1, file_name: 'b.png', mime_type: 'image/png', preview_url: `${origin}preview-only`, size: 8 },
      { file_asset_uid: 'audio-1', file_kind: 4, file_name: 'song.mp3', mime_type: 'audio/mpeg', download_url: `${origin}song`, size: 8 },
    ] }, 42)
    expect(blocks[0]!.originalRef).toBeDefined()
    expect(blocks[0]!.originalRef).not.toBe(blocks[0]!.mediaRef)
    expect(blocks[1]!.originalRef).toBeUndefined()
    expect(blocks[2]!.kind).toBe('audio')
    await expect(media.fetchMedia(blocks[0]!.mediaRef, undefined, undefined, true)).rejects.toMatchObject({ code: 'original-unavailable' })
    await media.fetchMedia(blocks[0]!.originalRef!, undefined, undefined, true)
    expect(fetchImpl).toHaveBeenCalledWith(new URL(`${origin}original`), expect.anything())
  })
  it('classifies real media formats independently from stale upstream file markers and browser support', () => {
    const sessions: ArkmeSessionStore = { async read() { return { userId: 42, accessToken: 'fixture', refreshToken: 'fixture' } }, async write() {}, async delete() {} }
    const runtime = new ServiceRuntime(config, sessions, {} as StateStore, vi.fn())
    const media = new MediaService(runtime, new ProfileService(runtime), {} as never, { recordUid() { return '' } })
    const origin = 'https://jotmo-userfiles-test.oss-cn-hangzhou.aliyuncs.com/'
    const items = [
      { file_name: 'photo.jpg', file_kind: 0 },
      { file_name: 'clip.mov', file_kind: 0 },
      { file_name: 'animated.webp', file_kind: 0 },
      { file_name: 'explicit-file.jpg', file_kind: 4 },
      { file_name: 'legacy-installer.dmg', file_kind: 1, mime_type: 'image/png' },
      { file_name: 'photo.heic', file_kind: 1, mime_type: 'image/heic' },
      { file_name: 'movie.mkv', file_kind: 3, mime_type: 'video/x-matroska' },
      { file_name: 'legacy-photo.jpg', file_kind: 3, mime_type: 'image/jpeg' },
      { file_name: 'unsafe.svg', file_kind: 0 },
      { file_name: 'unknown.bin', file_kind: 0 },
    ].map((item, index) => ({ file_asset_uid: `asset-${String(index)}`, mime_type: '', download_url: `${origin}${item.file_name}`, size: 8, ...item }))
    const blocks = media.richContentBlocks({ media_display_items: items }, 42)

    expect(blocks.map(block => [block.fileName, block.mimeType, block.kind])).toEqual([
      ['photo.jpg', 'image/jpeg', 'image'],
      ['clip.mov', 'video/quicktime', 'video'],
      ['animated.webp', 'image/webp', 'image'],
      ['explicit-file.jpg', 'image/jpeg', 'image'],
      ['legacy-installer.dmg', 'image/png', 'file'],
      ['photo.heic', 'image/heic', 'image'],
      ['movie.mkv', 'video/x-matroska', 'video'],
      ['legacy-photo.jpg', 'image/jpeg', 'image'],
      ['unsafe.svg', 'image/svg+xml', 'image'],
      ['unknown.bin', 'application/octet-stream', 'file'],
    ])
  })
  it('proxies owner-authorized recording bytes with Range and HEAD while keeping the media ref account-bound', async () => {
    let userId = 42
    const sessions: ArkmeSessionStore = {
      async read() { return { userId, accessToken: 'access', refreshToken: 'refresh' } },
      async write() {}, async delete() {},
    }
    const locator = { child_id: 'aaaaaaaaaaaaaaaaaaaaaaaa', source: 'primary' as const, ordinal: 3 }
    const revision = 'b'.repeat(64)
    const path = `/api/v1/audio/clips/${locator.child_id}/primary/3/${revision}`
    const fetchImpl = vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
      const url = new URL(typeof input === 'string' || input instanceof URL ? input : input.url)
      if (url.pathname.endsWith('/playback/resolve')) return new Response(JSON.stringify({ code: 200, data: {
        clip_ref: { ...locator, audio_revision: revision }, content_path: path, content_type: 'audio/ogg', duration_ms: 1000,
      } }), { status: 200, headers: { 'content-type': 'application/json' } })
      if (init?.method === 'HEAD') return new Response(null, { headers: { 'content-type': 'audio/ogg', 'content-length': '100' } })
      return new Response('audio', { status: 206, headers: {
        'content-type': 'audio/ogg', 'content-range': 'bytes 0-4/100', 'content-length': '5', 'accept-ranges': 'bytes',
      } })
    }) as typeof fetch
    const runtime = new ServiceRuntime(config, sessions, {} as StateStore, fetchImpl)
    const service = new MediaService(runtime, new ProfileService(runtime), {} as never, { recordUid() { return '' } })

    const mediaRef = await service.issueRecordingPlaybackMediaRef({
      viewerUserId: 42, locator,
    })
    expect(mediaRef).toMatch(/^arkme-media-v1\./)
    expect(mediaRef).not.toContain('secret')
    await expect(service.fetchMedia(mediaRef, 'bytes=0-4')).resolves.toMatchObject({
      response: { status: 206 }, descriptor: { mimeType: 'application/octet-stream', fileName: 'recording-audio' },
    })
    const signedRequest = vi.mocked(fetchImpl).mock.calls.at(-1)?.[0]
    const signedUrl = new URL(typeof signedRequest === 'string' || signedRequest instanceof URL
      ? signedRequest : signedRequest!.url)
    expect(signedUrl.hostname).toBe('audio.test')
    expect(signedUrl.pathname).toBe(path)

    const server = createServer(createArkmeMediaHandler({
      fetchMedia: async (ref: string, range?: string, signal?: AbortSignal, method?: 'GET' | 'HEAD') => await service.fetchMedia(ref, range, signal, false, method),
    } as never, {
      expectedPort: 0, allowNonLoopback: false, temporaryDirectory: '/tmp/unused-recording-media-test', maxUploadBytes: 1,
    }))
    await new Promise<void>((resolve, reject) => server.listen(0, '127.0.0.1', resolve).once('error', reject))
    try {
      const port = (server.address() as AddressInfo).port
      const playbackUrl = `http://127.0.0.1:${String(port)}/media?ref=${encodeURIComponent(mediaRef)}`
      const ranged = await fetch(playbackUrl, { headers: { Range: 'bytes=0-4' } })
      expect(ranged.status).toBe(206)
      expect(ranged.headers.get('content-range')).toBe('bytes 0-4/100')
      await expect(ranged.text()).resolves.toBe('audio')
      const head = await fetch(playbackUrl, { method: 'HEAD' })
      expect(head.status).toBe(200)
      expect(head.headers.get('content-length')).toBe('100')
      expect(vi.mocked(fetchImpl).mock.calls.at(-1)?.[1]?.method).toBe('HEAD')
      expect(head.headers.get('content-type')).toBe('audio/ogg')
      await expect(head.text()).resolves.toBe('')
    } finally {
      await new Promise<void>((resolve, reject) => server.close(error => error === undefined ? resolve() : reject(error)))
    }

    userId = 99
    await expect(service.fetchMedia(mediaRef)).rejects.toMatchObject({ code: 'media-ref-invalid' })
    await expect(service.issueRecordingPlaybackMediaRef({
      viewerUserId: 99, locator: { ...locator, child_id: '../other-user' },
    })).rejects.toMatchObject({ code: 'recording-media-invalid' })
  })

  it('keeps forwarded media account-bound, rejects untrusted URLs, and preserves valid siblings', async () => {
    let userId = 42
    const sessions: ArkmeSessionStore = {
      async read() { return { userId, accessToken: 'fixture', refreshToken: 'fixture' } },
      async write() {}, async delete() {},
    }
    const fetchImpl = vi.fn(async () => new Response('audio', { status: 206 }))
    const runtime = new ServiceRuntime(config, sessions, {} as StateStore, fetchImpl as typeof fetch)
    const media = new MediaService(runtime, new ProfileService(runtime), {} as never, { recordUid() { return '' } })
    const url = 'https://jotmo-useraudio-test.oss-cn-hangzhou.aliyuncs.com/voice.wav?Signature=secret'
    const blocks = media.forwardContentBlocks([
      { type: 2, name: '语音', mime_type: 'audio/wav', download_url: url, file_asset_uid: 'internal-asset' },
      { type: 2, download_url: 'http://127.0.0.1/private' },
      { type: 2, download_url: 'https://evil.test/audio' },
      { type: 2, download_url: url.replace('https://', 'https://user:pass@') },
      { type: 2, download_url: url.replace('.com/', '.com:8443/') },
      { type: 2, download_url: url, content_file_role: 4 },
    ], 42)
    expect(blocks).toHaveLength(1)
    expect(JSON.stringify(blocks)).not.toMatch(/secret|internal-asset|https:/)
    await expect(media.fetchMedia(blocks[0]!.mediaRef, 'bytes=0-3')).resolves.toMatchObject({ response: { status: 206 } })
    expect(fetchImpl).toHaveBeenCalledWith(new URL(url), expect.objectContaining({ headers: { Range: 'bytes=0-3' }, redirect: 'manual' }))
    userId = 99
    await expect(media.fetchMedia(blocks[0]!.mediaRef)).rejects.toMatchObject({ code: 'media-ref-invalid' })
    expect(fetchImpl).toHaveBeenCalledTimes(1)
  })
  it('projects only safe file asset URLs', async () => {
    const sessions: ArkmeSessionStore = {
      async read() { return { userId: 42, accessToken: 'access', refreshToken: 'refresh' } },
      async write() {}, async delete() {},
    }
    const fetchImpl = vi.fn(async () => new Response(JSON.stringify({ code: 0, data: { items: [
      { file_asset_uid: 'video-1', status: 'ready', download_url: 'https://oss.example/video.mp4' },
      { file_asset_uid: 'cover-1', status: 'ready', preview_url: 'javascript:alert(1)' },
    ] } }), { status: 200 })) as typeof fetch
    const runtime = new ServiceRuntime(config, sessions, {} as StateStore, fetchImpl)
    const service = new MediaService(runtime, new ProfileService(runtime), {
      async openWorldImageRef() { throw new Error('unexpected world image') },
    }, { recordUid() { return '' } })

    await expect(service.queryFileAssets(['video-1', 'cover-1'])).resolves.toEqual([
      { fileAssetUid: 'video-1', status: 'ready', downloadUrl: 'https://oss.example/video.mp4' },
      { fileAssetUid: 'cover-1', status: 'ready' },
    ])
  })

  it('issues an opaque playable media ref for a search voice asset', async () => {
    const sessions: ArkmeSessionStore = {
      async read() { return { userId: 42, accessToken: 'access', refreshToken: 'refresh' } },
      async write() {}, async delete() {},
    }
    const fetchImpl = vi.fn(async () => new Response(JSON.stringify({ code: 0, data: { items: [{
      record_uid: 'record-1',
      items: [{
        file_asset_uid: 'voice-1',
        download_url: 'https://jotmo-useraudio-test.oss-cn-hangzhou.aliyuncs.com/voice-1.m4a?x-oss-signature=test',
        mime_type: 'audio/mp4',
        file_name: 'voice-1.m4a',
        size: 128,
        duration_sec: 4.25,
      }, {
        // Browser-captured background sound is uploaded through the generic
        // file owner rather than the dedicated legacy voice bucket.
        file_asset_uid: 'background-1',
        download_url: 'https://jotmo-userfiles-test.oss-cn-hangzhou.aliyuncs.com/background-1.webm?x-oss-signature=test',
        mime_type: 'audio/webm',
        file_name: 'background-1.webm',
        size: 256,
      }],
    }] } }), { status: 200 })) as typeof fetch
    const runtime = new ServiceRuntime(config, sessions, {} as StateStore, fetchImpl)
    const service = new MediaService(runtime, new ProfileService(runtime), {
      async openWorldImageRef() { throw new Error('unexpected world image') },
    }, { recordUid() { return '' } })

    const requests = [
      { recordUid: 'record-1', fileAssetUid: 'voice-1' },
      { recordUid: 'record-1', fileAssetUid: 'background-1' },
      { recordUid: 'record-1', fileAssetUid: 'missing' },
    ]
    const media = await service.issueSearchAudioMedia(requests)
    const refs = await service.issueSearchAudioMediaRefs(requests)

    expect(media.get('record-1\0voice-1')).toMatchObject({
      mediaRef: expect.stringMatching(/^arkme-media-v1\./),
      durationSeconds: 4.25,
    })
    expect(media.has('record-1\0missing')).toBe(false)
    expect(media.get('record-1\0background-1')?.mediaRef).toMatch(/^arkme-media-v1\./)
    expect(refs.get('record-1\0voice-1')).toMatch(/^arkme-media-v1\./)
    expect(refs.get('record-1\0background-1')).toMatch(/^arkme-media-v1\./)
    expect(refs.has('record-1\0missing')).toBe(false)
    expect(fetchImpl).toHaveBeenCalledTimes(1)
  })
})


describe('durable avatar availability', () => {
  it('keeps signed URL renewals on the same avatar version and evicts a replaced version', async () => {
    const base = 'https://jotmo-userfiles-test.oss-cn-hangzhou.aliyuncs.com/avatar/a.png'
    const bytes = { mediaType: 'image/png' as const, bytes: 8, data: new Uint8Array([137,80,78,71,13,10,26,10]) }
    const state = { uniqueCode: async () => 'device', readAvatarCache: vi.fn(async () => bytes), deleteAvatarCache: vi.fn(async () => {}) }
    const fetcher = vi.fn<typeof fetch>()
    const runtime = new ServiceRuntime(config, { read: async () => ({ userId: 42, accessToken: 'a', refreshToken: 'r' }), write: async () => {}, delete: async () => {} }, state as unknown as StateStore, fetcher)
    try {
      const profile = new ProfileService(runtime)
      const ref = await profile.sealProfileImageRef(42, 88, `${base}?v=1&Signature=first`)
      expect(await profile.sealProfileImageRef(42, 88, `${base}?Signature=renewed&v=1`)).toBe(ref)
      expect(await profile.sealProfileImageRef(42, 88, `${base}?v=2`)).not.toBe(ref)
      vi.spyOn(profile, 'publicProfileSummariesByUserIds').mockResolvedValue(new Map([[88, { userId: 88, displayName: 'User', nickname: 'User', avatarUrl: `${base}?v=2` }]]))
      const media = new MediaService(runtime, profile, {} as never, { recordUid: () => '' })
      await expect(media.readImage(ref, { cacheOnly: true })).resolves.toMatchObject({ bytes: 8 })
      await expect(media.readImage(await profile.sealProfileImageRef(99, 88), { cacheOnly: true })).rejects.toMatchObject({ code: 'image-ref-invalid' })
      await expect(media.readImage(ref, { refresh: true })).rejects.toMatchObject({ code: 'image-ref-unavailable' })
      expect(state.deleteAvatarCache).toHaveBeenCalledWith(42, ref)
      expect(fetcher).not.toHaveBeenCalled()
    } finally { runtime.dispose() }
  })

  it.each(['read', 'write'])('keeps the downloaded profile avatar usable when cache %s fails', async failure => {
    const state = { uniqueCode: async () => 'device', readAvatarCache: vi.fn(async () => { if (failure === 'read') throw new Error('disk unavailable'); return undefined }),
      writeAvatarCache: vi.fn(async () => { if (failure === 'write') throw new Error('disk full') }) }
    const runtime = new ServiceRuntime(config, { read: async () => ({ userId: 42, accessToken: 'a', refreshToken: 'r' }), write: async () => {}, delete: async () => {} }, state as unknown as StateStore,
      vi.fn(async () => new Response(new Uint8Array([137,80,78,71,13,10,26,10]), { headers: { 'Content-Type': 'image/png' } })))
    const profile = new ProfileService(runtime)
    vi.spyOn(profile, 'publicProfilesByUserIds').mockResolvedValue(new Map([[88, { userId: 88, displayName: 'User', nickname: 'User', avatarUrl: 'https://jotmo-userfiles-test.oss-cn-hangzhou.aliyuncs.com/avatar/a.png?x-oss-signature=fixture' }]]))
    const media = new MediaService(runtime, profile, {} as never, { recordUid: () => '' })
    await expect(media.readImage(await profile.sealProfileImageRef(42, 88))).resolves.toMatchObject({ mediaType: 'image/png', bytes: 8 })
  })
})


it('restores expired Bot image bytes offline only from the current account cache', async () => {
  const bytes = { mediaType: 'image/png' as const, bytes: 8, data: new Uint8Array([137,80,78,71,13,10,26,10]) }
  const state = { readAvatarCache: vi.fn(async (viewer: number) => viewer === 42 ? bytes : undefined) }
  let userId = 42
  const sessionStore = { read: async () => ({ userId, accessToken: 'a', refreshToken: 'r' }), write: async () => {}, delete: async () => {} }
  const fetchImpl = vi.fn(async () => { throw new Error('offline') })
  const runtime = new ServiceRuntime(config, sessionStore, state as unknown as StateStore, fetchImpl)
  const openBotImageRef = vi.fn(async (_ref: string, viewer: number) => {
    if (viewer !== 42) throw new Error('foreign account reference')
    return { sourceUrl: 'https://jotmo-userfiles-test.oss-cn-hangzhou.aliyuncs.com/avatar/bot.png?x-oss-signature=fixture' }
  })
  const media = new MediaService(runtime, {} as never, {} as never, { recordUid: () => '' }, { openBotImageRef } as never)
  await expect(media.readImage('arkme-bot-image-v1.fixture')).resolves.toMatchObject({ bytes: 8 })
  expect(openBotImageRef).not.toHaveBeenCalled()
  expect(fetchImpl).not.toHaveBeenCalled()
  userId = 43
  const secondRuntime = new ServiceRuntime(config, sessionStore, state as unknown as StateStore, fetchImpl)
  const secondMedia = new MediaService(secondRuntime, {} as never, {} as never, { recordUid: () => '' }, { openBotImageRef } as never)
  await expect(secondMedia.readImage('arkme-bot-image-v1.fixture')).rejects.toThrow('foreign account')
  expect(state.readAvatarCache).toHaveBeenCalledTimes(2)
})

it('keeps all 100 long article snapshot images with local inline aliases', () => {
  const media = new MediaService({config} as ServiceRuntime, {} as never, {} as never, {} as never)
  const files = Array.from({length:100}, (_, i) => ({type:1,name:`${i}.png`,mime_type:'image/png',file_asset_uid:`private-${i}`,inline_ref:`arkme-asset:media-${i}`,preview_url:`https://jotmo-useraudio-test.oss-cn-hangzhou.aliyuncs.com/${i}.png`}))
  const blocks = media.forwardContentBlocks(files,42,{longArticle:true})
  expect(blocks).toHaveLength(100)
  expect(blocks[99]!.fileAssetUid).toBe('media-99')
  expect(JSON.stringify(blocks)).not.toContain('private-')
})

it('does not treat hidden rich media as a complete original-attachment export', () => {
  const media = new MediaService({ config: { richMediaRenderEnabled: false } } as never, {} as never, {} as never, { recordUid: () => 'one' })
  const raw = { content_payload: { media_refs: [{ file_asset_uid: 'original', file_kind: 4 }] } }
  expect(media.recordMediaUnavailable(raw, [])).toBe(false)
  expect(media.recordMediaUnavailable(raw, [], true)).toBe(true)
  expect(media.recordMediaUnavailable({ payload: {} }, [], true)).toBe(false)
})

it('projects remote pending/failed slots without URLs, grants or missing-asset queries', () => {
  const media = new MediaService({ config: {} } as ServiceRuntime, {} as never, {} as never, {} as never)
  const raw = { content_payload: { media_refs: [
    { file_asset_uid: '', file_name: 'photo.png', sort_order: 0, upload: { attachment_uid: 'photo', kind: 1, size: 5, state: 'pending' } },
    { file_asset_uid: '', file_name: 'movie.mp4', sort_order: 1, upload: { attachment_uid: 'video', kind: 3, size: 50, state: 'failed' } },
    { file_asset_uid: '', file_name: 'paper.pdf', sort_order: 2, upload: { attachment_uid: 'file', kind: 4, size: 10, state: 'pending' } },
  ] } }
  const blocks = media.richContentBlocks(raw, 42)
  expect(blocks.map(block => [block.kind, block.attachmentState, block.mediaRef])).toEqual([
    ['image', 'pending', ''], ['video', 'failed', ''], ['file', 'pending', ''],
  ])
  expect(media.recordMediaUnavailable(raw, blocks)).toBe(false)
})

it.each(['image/png', 'video/mp4'])('retains the real logical slot as a %s attachment becomes ready', mimeType => {
  const media = new MediaService({config:{}} as ServiceRuntime, {} as never, {} as never, {} as never)
  const kind=mimeType.startsWith('image/')?1:3
  const name=kind===1?'same.png':'same.mp4'
  const pendingRefs=['slot-a','slot-b'].map((uid,sort_order)=>({file_asset_uid:'',file_name:name,sort_order,
    upload:{attachment_uid:uid,generation:1,state:'pending',kind,size:10}}))
  const pending=media.richContentBlocks({content_payload:{media_refs:pendingRefs}},42)
  // The owner may complete either same-named slot first; file name or position
  // cannot establish which pending attachment acquired this asset.
  const readyRefs=pendingRefs.map((ref,index)=>({...ref,file_asset_uid:`asset-${index}`,upload:{...ref.upload,state:'ready'}}))
  const display=readyRefs.map(ref=>({file_asset_uid:ref.file_asset_uid,file_kind:kind,mime_type:mimeType,size:10,
    preview_url:`https://fixture.invalid/${ref.file_asset_uid}`,download_url:`https://fixture.invalid/${ref.file_asset_uid}`}))
  const ready=media.richContentBlocks({record_core:{content_payload:{media_refs:readyRefs}}},42,display)
  expect(pending.map(block=>block.attachmentUid)).toEqual(['slot-a','slot-b'])
  expect(ready.map(block=>block.attachmentUid)).toEqual(['slot-a','slot-b'])
  expect(ready.map(block=>block.fileAssetUid)).toEqual(['asset-0','asset-1'])
  expect(ready.map(block=>block.sortOrder)).toEqual([0,1])
  for(const block of ready){
    expect(block.mediaRef).toMatch(/^arkme-media-v1\./)
    expect(block).not.toHaveProperty('attachmentState')
  }
})

it.each([undefined,{}, {state:'ready'}, {state:'ready',attachment_uid:''}])('does not synthesize a slot for a ready attachment without one: %j', upload => {
  const media=new MediaService({config:{}} as ServiceRuntime,{} as never,{} as never,{} as never)
  const blocks=media.richContentBlocks({content_payload:{media_refs:[{file_asset_uid:'real-asset',file_name:'same.png',
    ...(upload===undefined?{}:{upload})}]}},42,[{file_asset_uid:'real-asset',file_kind:1,mime_type:'image/png',preview_url:'https://fixture.invalid/image'}])
  expect(blocks).toHaveLength(1)
  expect(blocks[0]).not.toHaveProperty('attachmentUid')
})

it('proxies favorite clips with fresh authorization, Range and no-store, rejecting private path forgery and account reuse', async () => {
  let userId = 42
  const sessions: ArkmeSessionStore = { async read() { return { userId, accessToken: 'fixture', refreshToken: 'fixture' } }, async write() {}, async delete() {} }
  const fetchImpl = vi.fn(async () => new Response('ogg', { status: 206, headers: { 'content-type': 'audio/ogg', 'content-range': 'bytes 0-2/100', 'content-length': '3' } }))
  const runtime = new ServiceRuntime(config, sessions, {} as StateStore, fetchImpl)
  const media = new MediaService(runtime, new ProfileService(runtime), {} as never, {} as never)
  const path = `/api/v1/chats/recording-favorites/${'a'.repeat(64)}/audio/1`
  expect(() => media.issueChatRecordingMediaRef(42, '/api/internal/v1/secrets')).toThrow()
  const ref = media.issueChatRecordingMediaRef(42, path)
  expect(ref).not.toContain(path)
  const result = await media.fetchMedia(ref, 'bytes=0-2')
  expect(result.response.headers.get('cache-control')).toBe('private, no-store')
  expect(JSON.stringify(result.descriptor)).not.toContain(path)
  expect(await result.response.text()).toBe('ogg')
  expect(String(fetchImpl.mock.calls[0]?.[0])).toBe(`https://chat.test${path}`)
  userId = 43
  await expect(media.fetchMedia(ref, 'bytes=0-2')).rejects.toThrow()
  expect(fetchImpl).toHaveBeenCalledOnce()
})

it('recovers finalized role=4 creation background audio via single-record /media/list while rejecting locked, ordinary, untrusted, or undelivered items', async () => {
  const authenticatedPost = vi.fn(async (path: string, body: Record<string, unknown>) => {
    expect(path).toBe('/api/v1/records/media/list')
    if (body.record_uid === 'rec-bg-locked') {
      return {
        record_uid: 'rec-bg-locked',
        content_access_state: 2,
        items: [{
          file_asset_uid: 'asset-locked',
          creation_attachment_uid: 'pa-bg-1',
          content_file_role: 4,
          binding_type: 4,
          delivery_state: 1,
          mime_type: 'audio/mp4',
          download_url: 'https://jotmo-userfiles-test.oss-cn-hangzhou.aliyuncs.com/locked.m4a',
        }],
      }
    }
    return {
      record_uid: 'rec-bg-1',
      content_access_state: 1,
      items: [
        // Ordinary body audio with matching creation_attachment_uid must be ignored.
        {
          file_asset_uid: 'asset-body',
          creation_attachment_uid: 'pa-bg-1',
          content_file_role: 1,
          binding_type: 1,
          delivery_state: 1,
          mime_type: 'audio/mp4',
          download_url: 'https://jotmo-userfiles-test.oss-cn-hangzhou.aliyuncs.com/body.m4a',
        },
        // Undelivered role=4 item must be ignored.
        {
          file_asset_uid: 'asset-bg-pending',
          creation_attachment_uid: 'pa-bg-1',
          content_file_role: 4,
          binding_type: 4,
          delivery_state: 0,
          mime_type: 'audio/mp4',
          download_url: 'https://jotmo-userfiles-test.oss-cn-hangzhou.aliyuncs.com/pending.m4a',
        },
        // Untrusted host must be rejected.
        {
          file_asset_uid: 'asset-bg-evil',
          creation_attachment_uid: 'pa-bg-evil',
          content_file_role: 4,
          binding_type: 4,
          delivery_state: 1,
          mime_type: 'audio/mp4',
          download_url: 'https://evil.test/bg.m4a',
        },
        // Later-added role=4 audio with no creation_attachment_uid must be ignored.
        {
          file_asset_uid: 'asset-bg-later',
          content_file_role: 4,
          binding_type: 4,
          delivery_state: 1,
          mime_type: 'audio/mp4',
          download_url: 'https://jotmo-userfiles-test.oss-cn-hangzhou.aliyuncs.com/later.m4a',
        },
        // Legitimate finalized role=4 creation background sound.
        {
          file_asset_uid: 'asset-bg-ok',
          creation_attachment_uid: 'pa-bg-1',
          content_file_role: 4,
          binding_type: 4,
          delivery_state: 1,
          mime_type: 'audio/mp4',
          duration_sec: 5,
          download_url: 'https://jotmo-userfiles-test.oss-cn-hangzhou.aliyuncs.com/bg.m4a',
        },
      ],
    }
  })
  const runtime = {
    config: { ...config, environment: 'test', richMediaRenderEnabled: true },
    requireSession: vi.fn(async () => ({ userId: 42, accessToken: 'fixture', refreshToken: 'fixture' })),
    authenticatedPost,
  } as unknown as ServiceRuntime
  const media = new MediaService(runtime, {} as never, {} as never, {} as never)
  const issued = await media.issueCreationBackgroundAudioMedia('rec-bg-1', ['pa-bg-1', 'pa-bg-evil', 'pa-bg-missing'])
  expect(issued.access).toBe('available')
  expect([...issued.recoveredBySlotUid.keys()]).toEqual(['pa-bg-1'])
  expect(issued.recoveredBySlotUid.get('pa-bg-1')!.fileAssetUid).toBe('asset-bg-ok')
  expect(issued.recoveredBySlotUid.get('pa-bg-1')!.media.mediaRef).toMatch(/^arkme-media-v1\./)
  expect(issued.recoveredBySlotUid.get('pa-bg-1')!.media.durationSeconds).toBe(5)

  const locked = await media.issueCreationBackgroundAudioMedia('rec-bg-locked', ['pa-bg-1'])
  expect(locked.access).toBe('protected')
  expect(locked.recoveredBySlotUid.size).toBe(0)
})

it('preserves content_access_state on snapshot background lookups and revokes previously issued mediaRefs when locked or omitted', async () => {
  const sessions: ArkmeSessionStore = {
    async read() { return { userId: 42, accessToken: 'fixture', refreshToken: 'fixture' } },
    async write() {}, async delete() {},
  }
  let batchMode: 'available' | 'locked' | 'omitted' = 'available'
  let listMode: 'available' | 'locked' = 'available'
  const fetchImpl = vi.fn(async (input: RequestInfo | URL) => {
    const url = new URL(String(input))
    if (url.pathname === '/api/v1/records/media/batch-list') {
      if (batchMode === 'omitted') return new Response(JSON.stringify({ code: 0, data: { items: [] } }), { status: 200 })
      if (batchMode === 'locked') {
        return new Response(JSON.stringify({
          code: 0,
          data: { items: [{ record_uid: 'rec-lock-1', content_access_state: 2, items: [] }] },
        }), { status: 200 })
      }
      return new Response(JSON.stringify({
        code: 0,
        data: {
          items: [{
            record_uid: 'rec-lock-1',
            content_access_state: 1,
            items: [{
              file_asset_uid: 'asset-a',
              content_file_role: 4,
              delivery_state: 1,
              mime_type: 'audio/mp4',
              duration_sec: 4,
              download_url: 'https://jotmo-userfiles-test.oss-cn-hangzhou.aliyuncs.com/lock-a.m4a',
            }],
          }],
        },
      }), { status: 200 })
    }
    if (url.pathname === '/api/v1/records/media/list') {
      if (listMode === 'locked') {
        return new Response(JSON.stringify({
          code: 0,
          data: { record_uid: 'rec-lock-2', content_access_state: 2, items: [] },
        }), { status: 200 })
      }
      return new Response(JSON.stringify({
        code: 0,
        data: {
          record_uid: 'rec-lock-2',
          content_access_state: 1,
          items: [{
            file_asset_uid: 'asset-b',
            creation_attachment_uid: 'pa-b',
            content_file_role: 4,
            binding_type: 4,
            delivery_state: 1,
            mime_type: 'audio/mp4',
            duration_sec: 3,
            download_url: 'https://jotmo-userfiles-test.oss-cn-hangzhou.aliyuncs.com/lock-b.m4a',
          }],
        },
      }), { status: 200 })
    }
    return new Response('audio-bytes', { status: 200, headers: { 'content-type': 'audio/mp4' } })
  }) as typeof fetch

  const runtime = new ServiceRuntime(config, sessions, {} as StateStore, fetchImpl)
  const media = new MediaService(runtime, new ProfileService(runtime), {} as never, {} as never)

  // Batch lookup: available -> fetchMedia works; then content_access_state=2 immediately revokes issued ref.
  const batchOk = await media.issueSnapshotBackgroundAudioMedia('rec-lock-1', ['asset-a'], undefined, { bypassCache: true })
  expect(batchOk.access).toBe('available')
  const refA = batchOk.mediaByAssetUid.get('asset-a')!.mediaRef
  await expect((await media.fetchMedia(refA)).response.text()).resolves.toBe('audio-bytes')

  batchMode = 'locked'
  const batchLocked = await media.issueSnapshotBackgroundAudioMedia('rec-lock-1', ['asset-a'], undefined, { bypassCache: true })
  expect(batchLocked.access).toBe('protected')
  expect(batchLocked.mediaByAssetUid.size).toBe(0)
  await expect(media.fetchMedia(refA)).rejects.toMatchObject({ code: 'media-ref-invalid' })

  // Omitted record from batch-list (deleted / non-owned) also reports protected and revokes refs.
  batchMode = 'available'
  const reissued = await media.issueSnapshotBackgroundAudioMedia('rec-lock-1', ['asset-a'], undefined, { bypassCache: true })
  const refA2 = reissued.mediaByAssetUid.get('asset-a')!.mediaRef
  batchMode = 'omitted'
  const batchOmitted = await media.issueSnapshotBackgroundAudioMedia('rec-lock-1', ['asset-a'], undefined, { bypassCache: true })
  expect(batchOmitted.access).toBe('protected')
  await expect(media.fetchMedia(refA2)).rejects.toMatchObject({ code: 'media-ref-invalid' })

  // Single-record /media/list creation recovery: available -> fetchMedia works; then content_access_state=2 revokes ref.
  const listOk = await media.issueCreationBackgroundAudioMedia('rec-lock-2', ['pa-b'])
  expect(listOk.access).toBe('available')
  const refB = listOk.recoveredBySlotUid.get('pa-b')!.media.mediaRef
  await expect((await media.fetchMedia(refB)).response.text()).resolves.toBe('audio-bytes')

  listMode = 'locked'
  const listLocked = await media.issueCreationBackgroundAudioMedia('rec-lock-2', ['pa-b'])
  expect(listLocked.access).toBe('protected')
  expect(listLocked.recoveredBySlotUid.size).toBe(0)
  await expect(media.fetchMedia(refB)).rejects.toMatchObject({ code: 'media-ref-invalid' })
})

it('blocks stale pre-revocation media responses from re-issuing refs after concurrent revocation and allows recovery on a post-unlock read (R4-004)', async () => {
  const sessions: ArkmeSessionStore = {
    async read() { return { userId: 42, accessToken: 'fixture', refreshToken: 'fixture' } },
    async write() {}, async delete() {},
  }
  let resolveSlowBatch!: (response: Response) => void
  let batchCallCount = 0
  let listMode: 'locked' | 'not-found' | 'generic-invalid' = 'locked'
  const fetchImpl = vi.fn(async (input: RequestInfo | URL) => {
    const url = new URL(String(input))
    if (url.pathname === '/api/v1/records/media/batch-list') {
      batchCallCount += 1
      if (batchCallCount === 1) {
        return await new Promise<Response>(resolve => { resolveSlowBatch = resolve })
      }
      return new Response(JSON.stringify({
        code: 0,
        data: {
          items: [{
            record_uid: 'rec-race',
            content_access_state: 1,
            items: [{
              file_asset_uid: 'asset-race',
              content_file_role: 4,
              delivery_state: 1,
              mime_type: 'audio/mp4',
              duration_sec: 4,
              download_url: 'https://jotmo-userfiles-test.oss-cn-hangzhou.aliyuncs.com/race-unlocked.m4a',
            }],
          }],
        },
      }), { status: 200 })
    }
    if (url.pathname === '/api/v1/records/media/list') {
      if (listMode === 'locked') {
        return new Response(JSON.stringify({
          code: 0,
          data: { record_uid: 'rec-race', content_access_state: 2, items: [] },
        }), { status: 200 })
      }
      if (listMode === 'not-found') {
        return new Response(JSON.stringify({ code: 40001, message: 'record is not found', data: null }), { status: 200 })
      }
      return new Response(JSON.stringify({ code: 40001, message: 'limit must be positive', data: null }), { status: 200 })
    }
    return new Response('race-audio', { status: 200, headers: { 'content-type': 'audio/mp4' } })
  }) as typeof fetch

  const runtime = new ServiceRuntime(config, sessions, {} as StateStore, fetchImpl)
  const media = new MediaService(runtime, new ProfileService(runtime), {} as never, {} as never)

  // Start batch read BEFORE lock, then let concurrent /media/list return content_access_state=2 first.
  const slowBatchPromise = media.issueSnapshotBackgroundAudioMedia('rec-race', ['asset-race'])
  await Promise.resolve()
  await Promise.resolve()

  const locked = await media.issueCreationBackgroundAudioMedia('rec-race', ['pa-race'])
  expect(locked.access).toBe('protected')

  // Now the pre-revocation batch response resolves late with content_access_state=1 -> MUST NOT issue a ref!
  resolveSlowBatch(new Response(JSON.stringify({
    code: 0,
    data: {
      items: [{
        record_uid: 'rec-race',
        content_access_state: 1,
        items: [{
          file_asset_uid: 'asset-race',
          content_file_role: 4,
          delivery_state: 1,
          mime_type: 'audio/mp4',
          duration_sec: 4,
          download_url: 'https://jotmo-userfiles-test.oss-cn-hangzhou.aliyuncs.com/race-stale.m4a',
        }],
      }],
    },
  }), { status: 200 }))
  const lateResult = await slowBatchPromise
  expect(lateResult.access).toBe('protected')
  expect(lateResult.mediaByAssetUid.size).toBe(0)

  // A fresh read started AFTER unlock uses the new access epoch and bypasses pre-revocation cache.
  const unlocked = await media.issueSnapshotBackgroundAudioMedia('rec-race', ['asset-race'])
  expect(unlocked.access).toBe('available')
  const freshRef = unlocked.mediaByAssetUid.get('asset-race')!.mediaRef
  await expect((await media.fetchMedia(freshRef)).response.text()).resolves.toBe('race-audio')

  // HTTP 200 code 40001 with "record is not found" classifies as protected and revokes freshRef,
  // whereas a generic 40001 validation error still rejects instead of falsely revoking access.
  listMode = 'generic-invalid'
  await expect(media.issueCreationBackgroundAudioMedia('rec-race', ['pa-race'])).rejects.toMatchObject({ code: 'arkme-code-40001' })
  await expect((await media.fetchMedia(freshRef)).response.text()).resolves.toBe('race-audio')

  listMode = 'not-found'
  const notFound = await media.issueCreationBackgroundAudioMedia('rec-race', ['pa-race'])
  expect(notFound.access).toBe('protected')
  await expect(media.fetchMedia(freshRef)).rejects.toMatchObject({ code: 'media-ref-invalid' })
})
