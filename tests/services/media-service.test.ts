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

it('skips locked rows on search audio while issueSnapshotAudioMedia bypasses 1s cache and rejects locked or omitted records', async () => {
  const sessions: ArkmeSessionStore = {
    async read() { return { userId: 42, accessToken: 'fixture', refreshToken: 'fixture' } },
    async write() {}, async delete() {},
  }
  let stage: 'v1' | 'v2' | 'locked' | 'omitted' = 'v1'
  const fetchImpl = vi.fn(async (input: RequestInfo | URL) => {
    const url = new URL(String(input))
    if (url.pathname === '/api/v1/records/media/batch-list') {
      if (stage === 'omitted') {
        return new Response(JSON.stringify({ code: 0, data: { items: [] } }), { status: 200 })
      }
      if (stage === 'locked') {
        return new Response(JSON.stringify({
          code: 0,
          data: {
            items: [{
              record_uid: 'rec-prog',
              content_access_state: 2,
              items: [{
                file_asset_uid: 'asset-a',
                content_file_role: 4,
                delivery_state: 1,
                mime_type: 'audio/mp4',
                download_url: 'https://jotmo-userfiles-test.oss-cn-hangzhou.aliyuncs.com/locked.m4a',
              }],
            }],
          },
        }), { status: 200 })
      }
      const items = stage === 'v1'
        ? [{
          file_asset_uid: 'asset-a',
          content_file_role: 4,
          delivery_state: 1,
          mime_type: 'audio/mp4',
          duration_sec: 4,
          download_url: 'https://jotmo-userfiles-test.oss-cn-hangzhou.aliyuncs.com/a.m4a',
        }]
        : [
          {
            file_asset_uid: 'asset-a',
            content_file_role: 4,
            delivery_state: 1,
            mime_type: 'audio/mp4',
            duration_sec: 4,
            download_url: 'https://jotmo-userfiles-test.oss-cn-hangzhou.aliyuncs.com/a.m4a',
          },
          {
            file_asset_uid: 'asset-b',
            content_file_role: 4,
            delivery_state: 1,
            mime_type: 'audio/mp4',
            duration_sec: 5,
            download_url: 'https://jotmo-userfiles-test.oss-cn-hangzhou.aliyuncs.com/b.m4a',
          },
        ]
      return new Response(JSON.stringify({
        code: 0,
        data: { items: [{ record_uid: 'rec-prog', content_access_state: 1, items }] },
      }), { status: 200 })
    }
    return new Response('audio-bytes', { status: 200, headers: { 'content-type': 'audio/mp4' } })
  }) as typeof fetch

  const runtime = new ServiceRuntime(config, sessions, {} as StateStore, fetchImpl)
  const media = new MediaService(runtime, new ProfileService(runtime), {} as never, {} as never)

  const v1 = await media.issueSnapshotAudioMedia(
    [{ recordUid: 'rec-prog', fileAssetUid: 'asset-a' }],
    undefined,
    { cacheKeySuffix: 'v1' },
  )
  expect(v1.get('rec-prog\0asset-a')?.mediaRef).toMatch(/^arkme-media-v1\./)

  stage = 'v2'
  const v2 = await media.issueSnapshotAudioMedia(
    [
      { recordUid: 'rec-prog', fileAssetUid: 'asset-a' },
      { recordUid: 'rec-prog', fileAssetUid: 'asset-b' },
    ],
    undefined,
    { cacheKeySuffix: 'v2' },
  )
  expect(v2.get('rec-prog\0asset-a')?.mediaRef).toMatch(/^arkme-media-v1\./)
  expect(v2.get('rec-prog\0asset-b')?.mediaRef).toMatch(/^arkme-media-v1\./)

  stage = 'locked'
  // Search callers silently skip protected records.
  const lockedSearch = await media.issueSearchAudioMedia(
    [{ recordUid: 'rec-prog', fileAssetUid: 'asset-a' }],
    undefined,
    { cacheKeySuffix: 'v3', bypassCache: true },
  )
  expect(lockedSearch.size).toBe(0)

  // Snapshot callers propagate explicit non-retryable access errors.
  await expect(media.issueSnapshotAudioMedia(
    [{ recordUid: 'rec-prog', fileAssetUid: 'asset-a' }],
    undefined,
    { cacheKeySuffix: 'v3' },
  )).rejects.toMatchObject({ code: 'record-privacy-locked', httpStatus: 403, retryable: false })

  stage = 'omitted'
  await expect(media.issueSnapshotAudioMedia(
    [{ recordUid: 'rec-prog', fileAssetUid: 'asset-a' }],
    undefined,
    { cacheKeySuffix: 'v4' },
  )).rejects.toMatchObject({ code: 'record-unavailable', httpStatus: 404, retryable: false })
  expect(fetchImpl).toHaveBeenCalledTimes(5)
})

it('uploads a 500 MiB video via concurrent 8 MiB multipart parts with multi-batch signing, 403 URL expiry re-sign, and c_blob_v1 processing completion', async () => {
  const { mkdtemp, open, rm } = await import('node:fs/promises')
  const { tmpdir } = await import('node:os')
  const { join } = await import('node:path')
  const dir = await mkdtemp(join(tmpdir(), 'arkme-media-500m-'))
  try {
    const fileSize = 500 * 1024 * 1024 // exact 500 MiB = 63 x 8 MiB parts (62 x 8 MiB + 1 x 4 MiB)
    const partSize = 8 * 1024 * 1024
    const expectedParts = Math.ceil(fileSize / partSize)
    const filePath = join(dir, 'clip-500m.mp4')
    const handle = await open(filePath, 'w+')
    try {
      const ftyp = Buffer.from([0x00, 0x00, 0x00, 0x18, 0x66, 0x74, 0x79, 0x70, 0x69, 0x73, 0x6f, 0x6d])
      await handle.write(ftyp, 0, ftyp.length, 0)
      await handle.truncate(fileSize)
      const tail = Buffer.from('500m-video-tail!')
      await handle.write(tail, 0, tail.length, fileSize - tail.length)
    } finally {
      await handle.close()
    }

    const sessions: ArkmeSessionStore = {
      async read() { return { userId: 42, accessToken: 'tok', refreshToken: 'ref' } },
      async write() {},
      async delete() {},
    }
    const signCalls: number[][] = []
    let part3ExpiredOnce = false
    let activePuts = 0
    let maxActivePuts = 0
    let putBytesTotal = 0
    let completePolls = 0
    let completedPartsReceived: Array<{ part_number: number; etag: string }> = []
    const fetchImpl = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input)
      if (url.endsWith('/api/v1/files/prepare-upload')) {
        const body = JSON.parse(String(init?.body)) as Record<string, unknown>
        expect(body.planned_size).toBe(fileSize)
        expect(body.upload_mode).toBe(2)
        expect(body.file_kind).toBe(3)
        // Return only the first 50 parts initially to prove automatic multi-batch /multipart/parts/sign backfill.
        return new Response(JSON.stringify({
          code: 0,
          data: {
            upload_session_uid: 'sess-500m',
            upload_mode: 2,
            multipart_part_size: partSize,
            multipart_part_count: expectedParts,
            multipart_parts: Array.from({ length: 50 }, (_, idx) => ({
              part_number: idx + 1,
              upload_url: `https://oss.test/part/${idx + 1}?v=1`,
              upload_headers: { 'x-test-part': String(idx + 1) },
            })),
          },
        }), { status: 200 })
      }
      if (url.endsWith('/api/v1/files/multipart/parts/sign')) {
        const body = JSON.parse(String(init?.body)) as { upload_session_uid: string; part_numbers: number[] }
        expect(body.upload_session_uid).toBe('sess-500m')
        signCalls.push(body.part_numbers)
        return new Response(JSON.stringify({
          code: 0,
          data: {
            parts: body.part_numbers.map(n => ({
              part_number: n,
              upload_url: `https://oss.test/part/${n}?v=2`,
              upload_headers: { 'x-test-part': String(n) },
            })),
          },
        }), { status: 200 })
      }
      if (url.startsWith('https://oss.test/part/')) {
        activePuts++
        maxActivePuts = Math.max(maxActivePuts, activePuts)
        try {
          const match = /\/part\/(\d+)\?v=(\d+)/.exec(url)
          const partNum = Number(match?.[1] ?? 0)
          const ver = Number(match?.[2] ?? 1)
          if (partNum === 3 && ver === 1 && !part3ExpiredOnce) {
            part3ExpiredOnce = true
            return new Response('Expired', { status: 403 })
          }
          const body = init?.body
          if (body instanceof Uint8Array) {
            putBytesTotal += body.byteLength
          } else if (body && typeof (body as AsyncIterable<Uint8Array>)[Symbol.asyncIterator] === 'function') {
            for await (const chunk of body as unknown as AsyncIterable<Uint8Array>) {
              putBytesTotal += chunk.byteLength
            }
          }
          await new Promise(resolve => setTimeout(resolve, 2))
          return new Response('', { status: 200, headers: { etag: `"etag-${partNum}-v${ver}"` } })
        } finally {
          activePuts--
        }
      }
      if (url.endsWith('/api/v1/files/complete-upload')) {
        completePolls++
        const body = JSON.parse(String(init?.body)) as { uploaded_size: number; multipart_parts: Array<{ part_number: number; etag: string }> }
        expect(body.uploaded_size).toBe(fileSize)
        completedPartsReceived = body.multipart_parts
        if (completePolls === 1) {
          return new Response(JSON.stringify({
            code: 0,
            data: { completion_status: 'processing', retry_after_ms: 10 },
          }), { status: 200 })
        }
        return new Response(JSON.stringify({
          code: 0,
          data: { file_asset_uid: 'asset-500m-ok', mime_type: 'video/mp4', size: fileSize },
        }), { status: 200 })
      }
      throw new Error(`unexpected url: ${url}`)
    }) as typeof fetch

    const runtime = new ServiceRuntime({ ...config, richMediaSendEnabled: true }, sessions, {} as StateStore, fetchImpl)
    try {
      const media = new MediaService(runtime, new ProfileService(runtime), {} as never, {} as never)
      const progressEvents: number[] = []
      const uploaded = await media.uploadLocalFile(
        filePath,
        {
          size: fileSize,
          sha256: 'a'.repeat(64),
          mimeType: 'video/mp4',
          fileName: 'clip-500m.mp4',
          fileKind: 3,
        },
        {
          expectedUserId: 42,
          onProgress: p => { if (p.phase === 'uploading') progressEvents.push(p.sentBytes) },
        },
      )
      expect(uploaded).toMatchObject({ fileAssetUid: 'asset-500m-ok', size: fileSize, fileKind: 3 })
      expect(putBytesTotal).toBe(fileSize)
      expect(maxActivePuts).toBeGreaterThanOrEqual(2)
      expect(maxActivePuts).toBeLessThanOrEqual(3)
      // Multi-batch sign for parts 51..63 + single 403 re-sign for part 3.
      expect(signCalls).toContainEqual(Array.from({ length: 13 }, (_, idx) => idx + 51))
      expect(signCalls).toContainEqual([3])
      expect(completedPartsReceived).toHaveLength(expectedParts)
      expect(completedPartsReceived.map(p => p.part_number)).toEqual(Array.from({ length: expectedParts }, (_, i) => i + 1))
      expect(completedPartsReceived[2]).toEqual({ part_number: 3, etag: '"etag-3-v2"' })
      expect(progressEvents.at(-1)).toBe(fileSize)
      for (let i = 1; i < progressEvents.length; i++) {
        expect(progressEvents[i]!).toBeGreaterThanOrEqual(progressEvents[i - 1]!)
      }
      // Rejects 500 MiB + 1 byte under default 500 MiB limit.
      await expect(media.uploadLocalFile(
        filePath,
        { size: fileSize + 1, sha256: 'a'.repeat(64), mimeType: 'video/mp4', fileName: 'too-big.mp4', fileKind: 3 },
        { expectedUserId: 42 },
      )).rejects.toMatchObject({ code: 'upload-metadata-invalid' })
    } finally {
      runtime.dispose()
    }
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
}, 30_000)

it('preserves root multipart upload error when sibling workers abort and rejects incomplete re-sign responses', async () => {
  const { mkdtemp, open, rm } = await import('node:fs/promises')
  const { tmpdir } = await import('node:os')
  const { join } = await import('node:path')
  const dir = await mkdtemp(join(tmpdir(), 'arkme-media-500m-err-'))
  try {
    const fileSize = 24 * 1024 * 1024 // 3 x 8 MiB parts -> triggers upload_mode=2 with 3 workers
    const partSize = 8 * 1024 * 1024
    const filePath = join(dir, 'err.mp4')
    const handle = await open(filePath, 'w+')
    try {
      await handle.truncate(fileSize)
    } finally {
      await handle.close()
    }
    const sessions: ArkmeSessionStore = {
      async read() { return { userId: 42, accessToken: 'tok', refreshToken: 'ref' } },
      async write() {},
      async delete() {},
    }

    // Case 1: Worker 2 fails with 500 while Worker 1 is still pending -> must abort Worker 1 and surface upload-storage-failed (not AbortError).
    let abortCalled = false
    const fetchWorkerFail = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input)
      if (url.endsWith('/api/v1/files/prepare-upload')) {
        return new Response(JSON.stringify({
          code: 0,
          data: {
            upload_session_uid: 'sess-err-1',
            upload_mode: 2,
            multipart_part_size: partSize,
            multipart_part_count: 3,
            multipart_parts: [1, 2, 3].map(n => ({ part_number: n, upload_url: `https://oss.test/e1/${n}`, upload_headers: {} })),
          },
        }), { status: 200 })
      }
      if (url === 'https://oss.test/e1/1') {
        return await new Promise<Response>((_resolve, reject) => {
          init?.signal?.addEventListener('abort', () => {
            abortCalled = true
            reject(new DOMException('aborted', 'AbortError'))
          }, { once: true })
        })
      }
      if (url === 'https://oss.test/e1/2') {
        await new Promise(resolve => setTimeout(resolve, 10))
        return new Response('Storage error', { status: 500 })
      }
      if (url === 'https://oss.test/e1/3') {
        return new Response('', { status: 200, headers: { etag: '"e3"' } })
      }
      if (url.endsWith('/api/v1/files/abort-upload')) {
        return new Response(JSON.stringify({ code: 0, data: {} }), { status: 200 })
      }
      throw new Error(`unexpected url: ${url}`)
    }) as typeof fetch

    const runtime1 = new ServiceRuntime({ ...config, richMediaSendEnabled: true }, sessions, {} as StateStore, fetchWorkerFail)
    try {
      const media = new MediaService(runtime1, new ProfileService(runtime1), {} as never, {} as never)
      await expect(media.uploadLocalFile(
        filePath,
        { size: fileSize, sha256: 'b'.repeat(64), mimeType: 'video/mp4', fileName: 'err.mp4', fileKind: 3 },
        { expectedUserId: 42 },
      )).rejects.toMatchObject({ code: 'upload-storage-failed' })
      expect(abortCalled).toBe(true)
    } finally {
      runtime1.dispose()
    }

    // Case 2: 403 triggers /multipart/parts/sign, server omits requested part -> must fail with upload-parts-missing rather than looping stale URL.
    let part1Puts = 0
    const fetchIncompleteSign = vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input)
      if (url.endsWith('/api/v1/files/prepare-upload')) {
        return new Response(JSON.stringify({
          code: 0,
          data: {
            upload_session_uid: 'sess-err-2',
            upload_mode: 2,
            multipart_part_size: partSize,
            multipart_part_count: 3,
            multipart_parts: [1, 2, 3].map(n => ({ part_number: n, upload_url: `https://oss.test/e2/${n}`, upload_headers: {} })),
          },
        }), { status: 200 })
      }
      if (url === 'https://oss.test/e2/1') {
        part1Puts++
        return new Response('Expired', { status: 403 })
      }
      if (url.startsWith('https://oss.test/e2/')) {
        return new Response('', { status: 200, headers: { etag: '"ok"' } })
      }
      if (url.endsWith('/api/v1/files/multipart/parts/sign')) {
        return new Response(JSON.stringify({ code: 0, data: { parts: [] } }), { status: 200 })
      }
      if (url.endsWith('/api/v1/files/abort-upload')) {
        return new Response(JSON.stringify({ code: 0, data: {} }), { status: 200 })
      }
      throw new Error(`unexpected url: ${url}`)
    }) as typeof fetch

    const runtime2 = new ServiceRuntime({ ...config, richMediaSendEnabled: true }, sessions, {} as StateStore, fetchIncompleteSign)
    try {
      const media = new MediaService(runtime2, new ProfileService(runtime2), {} as never, {} as never)
      await expect(media.uploadLocalFile(
        filePath,
        { size: fileSize, sha256: 'b'.repeat(64), mimeType: 'video/mp4', fileName: 'err.mp4', fileKind: 3 },
        { expectedUserId: 42 },
      )).rejects.toMatchObject({ code: 'upload-parts-missing' })
      expect(part1Puts).toBe(1)
    } finally {
      runtime2.dispose()
    }

    // Case 3: Image direct upload still enforces 50 MiB maxImageBytes even when maxUploadBytes is 500 MiB (R1-002).
    const runtime3 = new ServiceRuntime({ ...config, richMediaSendEnabled: true }, sessions, {} as StateStore, vi.fn() as typeof fetch)
    try {
      const media = new MediaService(runtime3, new ProfileService(runtime3), {} as never, {} as never)
      await expect(media.uploadLocalFile(
        filePath,
        { size: 50 * 1024 * 1024 + 1, sha256: 'b'.repeat(64), mimeType: 'image/jpeg', fileName: 'huge.jpg', fileKind: 1 },
        { expectedUserId: 42 },
      )).rejects.toMatchObject({ code: 'upload-metadata-invalid' })
    } finally {
      runtime3.dispose()
    }

    // Case 4: Active slow streaming (>3x partIdleTimeoutMs total) succeeds via stall watchdog resets,
    // while a stalled multipart PUT times out cleanly via partIdleTimeoutMs and aborts sibling workers (R2-001/R1-003).
    const fetchSlowActive = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input)
      if (url.endsWith('/api/v1/files/prepare-upload')) {
        return new Response(JSON.stringify({
          code: 0,
          data: {
            upload_session_uid: 'sess-slow-active',
            upload_mode: 2,
            multipart_part_size: partSize,
            multipart_part_count: 3,
            multipart_parts: [1, 2, 3].map(n => ({ part_number: n, upload_url: `https://oss.test/slow/${n}`, upload_headers: {} })),
          },
        }), { status: 200 })
      }
      if (url.startsWith('https://oss.test/slow/')) {
        expect(Number((init?.headers as Record<string, string>)['content-length'])).toBe(partSize)
        const body = init?.body as unknown as AsyncIterable<Uint8Array>
        let chunks = 0
        for await (const chunk of body) {
          expect(chunk.byteLength).toBeGreaterThan(0)
          chunks++
          // Yield every 16th chunk (8 pauses x 15ms = 120ms > 45ms partIdleTimeoutMs) to prove active transfer never falsely times out.
          if (chunks % 16 === 0) await new Promise(resolve => setTimeout(resolve, 15))
        }
        return new Response('', { status: 200, headers: { etag: '"slow-ok"' } })
      }
      if (url.endsWith('/api/v1/files/complete-upload')) {
        return new Response(JSON.stringify({ code: 0, data: { file_asset_uid: 'asset-slow-ok', mime_type: 'video/mp4', size: fileSize } }), { status: 200 })
      }
      throw new Error(`unexpected url: ${url}`)
    }) as typeof fetch
    const runtimeSlow = new ServiceRuntime({ ...config, richMediaSendEnabled: true }, sessions, {} as StateStore, fetchSlowActive)
    try {
      const media = new MediaService(runtimeSlow, new ProfileService(runtimeSlow), {} as never, {} as never)
      const slowOk = await media.uploadLocalFile(
        filePath,
        { size: fileSize, sha256: 'b'.repeat(64), mimeType: 'video/mp4', fileName: 'slow-active.mp4', fileKind: 3 },
        { expectedUserId: 42, partIdleTimeoutMs: 45 },
      )
      expect(slowOk.fileAssetUid).toBe('asset-slow-ok')
    } finally {
      runtimeSlow.dispose()
    }

    let siblingAborted = false
    const fetchHung = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input)
      if (url.endsWith('/api/v1/files/prepare-upload')) {
        return new Response(JSON.stringify({
          code: 0,
          data: {
            upload_session_uid: 'sess-hung',
            upload_mode: 2,
            multipart_part_size: partSize,
            multipart_part_count: 3,
            multipart_parts: [1, 2, 3].map(n => ({ part_number: n, upload_url: `https://oss.test/hung/${n}`, upload_headers: {} })),
          },
        }), { status: 200 })
      }
      if (url === 'https://oss.test/hung/1') {
        return await new Promise<Response>((_resolve, reject) => {
          init?.signal?.addEventListener('abort', () => reject(new DOMException('timeout', 'AbortError')), { once: true })
        })
      }
      if (url === 'https://oss.test/hung/2') {
        return await new Promise<Response>((_resolve, reject) => {
          init?.signal?.addEventListener('abort', () => {
            siblingAborted = true
            reject(new DOMException('aborted', 'AbortError'))
          }, { once: true })
        })
      }
      if (url === 'https://oss.test/hung/3') {
        return new Response('', { status: 200, headers: { etag: '"h3"' } })
      }
      if (url.endsWith('/api/v1/files/abort-upload')) {
        return new Response(JSON.stringify({ code: 0, data: {} }), { status: 200 })
      }
      throw new Error(`unexpected url: ${url}`)
    }) as typeof fetch
    const runtime4 = new ServiceRuntime({ ...config, richMediaSendEnabled: true }, sessions, {} as StateStore, fetchHung)
    try {
      const media = new MediaService(runtime4, new ProfileService(runtime4), {} as never, {} as never)
      await expect(media.uploadLocalFile(
        filePath,
        { size: fileSize, sha256: 'b'.repeat(64), mimeType: 'video/mp4', fileName: 'hung.mp4', fileKind: 3 },
        { expectedUserId: 42, partIdleTimeoutMs: 40 },
      )).rejects.toMatchObject({ code: 'upload-part-timeout' })
      expect(siblingAborted).toBe(true)
    } finally {
      runtime4.dispose()
    }

    // Case 5: Record-faithful clock: 2h multipart session vs 10m part URL TTL.
    // Advancing clock past 10m proactively re-signs remaining part without re-uploading completed parts;
    // advancing clock past 2h terminates cleanly with upload-session-expired (R1-001).
    let virtualNow = 1_800_000_000_000
    const sessionAllowUntil = virtualNow + 2 * 60 * 60_000
    const uploadedParts = new Map<number, number>()
    const clockSignCalls: number[][] = []
    let releaseAfterPart1!: () => void
    const part1Completed = new Promise<void>(resolve => { releaseAfterPart1 = resolve })
    const fetchClock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input)
      if (url.endsWith('/api/v1/files/prepare-upload')) {
        return new Response(JSON.stringify({
          code: 0,
          data: {
            upload_session_uid: 'sess-clock',
            upload_mode: 2,
            allow_until: sessionAllowUntil,
            multipart_part_size: partSize,
            multipart_part_count: 3,
            multipart_parts: [1, 2, 3].map(n => ({
              part_number: n,
              upload_url: `https://oss.test/clk/${n}?exp=${virtualNow + 600_000}`,
              upload_headers: {},
              allow_until: virtualNow + 600_000,
            })),
          },
        }), { status: 200 })
      }
      if (url.endsWith('/api/v1/files/multipart/parts/sign')) {
        const body = JSON.parse(String(init?.body)) as { part_numbers: number[] }
        clockSignCalls.push(body.part_numbers)
        if (virtualNow >= sessionAllowUntil) {
          return new Response(JSON.stringify({ code: 40001, message: 'upload session expired' }), { status: 200 })
        }
        const newExp = Math.min(virtualNow + 600_000, sessionAllowUntil)
        return new Response(JSON.stringify({
          code: 0,
          data: {
            allow_until: sessionAllowUntil,
            parts: body.part_numbers.map(n => ({
              part_number: n,
              upload_url: `https://oss.test/clk/${n}?exp=${newExp}`,
              upload_headers: {},
              allow_until: newExp,
            })),
          },
        }), { status: 200 })
      }
      if (url.startsWith('https://oss.test/clk/')) {
        const match = /\/clk\/(\d+)\?exp=(\d+)/.exec(url)
        const partNum = Number(match?.[1] ?? 0)
        const exp = Number(match?.[2] ?? 0)
        // Deterministically serialize sibling parts behind part 1 so concurrent workers cannot all finish
        // before virtualNow advances past the 10-minute part URL TTL.
        if (partNum !== 1) {
          await part1Completed
        }
        if (virtualNow >= exp) return new Response('Expired', { status: 403 })
        uploadedParts.set(partNum, (uploadedParts.get(partNum) ?? 0) + 1)
        if (partNum === 1) {
          // Simulate slow broadband: 11 minutes elapse after part 1 finishes (past 10m URL TTL, inside 2h session).
          virtualNow += 11 * 60_000
          releaseAfterPart1()
        }
        return new Response('', { status: 200, headers: { etag: `"clk-${partNum}"` } })
      }
      if (url.endsWith('/api/v1/files/complete-upload')) {
        if (virtualNow >= sessionAllowUntil) {
          return new Response(JSON.stringify({ code: 40001, message: 'upload session expired' }), { status: 200 })
        }
        return new Response(JSON.stringify({ code: 0, data: { file_asset_uid: 'asset-clk-ok', mime_type: 'video/mp4', size: fileSize } }), { status: 200 })
      }
      if (url.endsWith('/api/v1/files/abort-upload')) {
        return new Response(JSON.stringify({ code: 0, data: {} }), { status: 200 })
      }
      throw new Error(`unexpected url: ${url}`)
    }) as typeof fetch
    const runtime5 = new ServiceRuntime({ ...config, richMediaSendEnabled: true }, sessions, {} as StateStore, fetchClock)
    try {
      const media = new MediaService(runtime5, new ProfileService(runtime5), {} as never, {} as never)
      const ok = await media.uploadLocalFile(
        filePath,
        { size: fileSize, sha256: 'b'.repeat(64), mimeType: 'video/mp4', fileName: 'slow.mp4', fileKind: 3 },
        { expectedUserId: 42, now: () => virtualNow },
      )
      expect(ok.fileAssetUid).toBe('asset-clk-ok')
      expect(uploadedParts.get(1)).toBe(1) // Part 1 was never re-uploaded.
      expect(clockSignCalls.length).toBeGreaterThanOrEqual(1)

      // Now advance past 2h session allow_until -> terminates cleanly with upload-session-expired.
      let expiredClock = 1_800_000_000_000
      const fetchExpiredSession = vi.fn(async (input: RequestInfo | URL) => {
        const url = String(input)
        if (url.endsWith('/api/v1/files/prepare-upload')) {
          return new Response(JSON.stringify({
            code: 0,
            data: {
              upload_session_uid: 'sess-expired',
              upload_mode: 2,
              allow_until: expiredClock + 2 * 60 * 60_000,
              multipart_part_size: partSize,
              multipart_part_count: 3,
              multipart_parts: [1, 2, 3].map(n => ({
                part_number: n,
                upload_url: `https://oss.test/exp/${n}`,
                upload_headers: {},
                allow_until: expiredClock + 600_000,
              })),
            },
          }), { status: 200 })
        }
        if (url.startsWith('https://oss.test/exp/')) {
          expiredClock += 3 * 60 * 60_000 // jump past 2h session TTL
          return new Response('Expired', { status: 403 })
        }
        if (url.endsWith('/api/v1/files/abort-upload')) {
          return new Response(JSON.stringify({ code: 0, data: {} }), { status: 200 })
        }
        throw new Error(`unexpected url: ${url}`)
      }) as typeof fetch
      const runtime6 = new ServiceRuntime({ ...config, richMediaSendEnabled: true }, sessions, {} as StateStore, fetchExpiredSession)
      try {
        const media6 = new MediaService(runtime6, new ProfileService(runtime6), {} as never, {} as never)
        await expect(media6.uploadLocalFile(
          filePath,
          { size: fileSize, sha256: 'b'.repeat(64), mimeType: 'video/mp4', fileName: 'expired.mp4', fileKind: 3 },
          { expectedUserId: 42, now: () => expiredClock },
        )).rejects.toMatchObject({ code: 'upload-session-expired' })
      } finally {
        runtime6.dispose()
      }
    } finally {
      runtime5.dispose()
    }
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})

it('allows bot avatars up to 8 MiB and cancels rejected image/media response bodies without exhausting pooled sockets', async () => {
  const { default: http } = await import('node:http')
  const { createArkmePooledFetch } = await import('../../src/services/http-transport.js')
  const pngHeader = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])
  const largeBotAvatar = Buffer.concat([pngHeader, Buffer.alloc(2_500_000, 0x11)])
  const oversizedChunk = Buffer.alloc(64 * 1024, 0x22)
  const server = http.createServer((req, res) => {
    const pathname = new URL(req.url ?? '/', 'http://127.0.0.1').pathname
    if (pathname === '/oversized-bot.jpg') {
      res.writeHead(200, { 'content-type': 'image/jpeg', 'content-length': String(10 * 1024 * 1024) })
      let i = 0
      const push = () => {
        while (i < 160 && !res.destroyed) {
          i += 1
          if (!res.write(oversizedChunk)) { res.once('drain', push); return }
        }
        if (!res.destroyed) res.end()
      }
      push()
      return
    }
    if (pathname === '/error-500.jpg') {
      res.writeHead(500, { 'content-type': 'text/plain', 'content-length': String(256 * 1024) })
      for (let i = 0; i < 4; i += 1) res.write(oversizedChunk)
      res.end()
      return
    }
    if (pathname === '/video-not-image.mp4') {
      res.writeHead(200, { 'content-type': 'video/mp4', 'content-length': String(1024 * 1024) })
      let i = 0
      const push = () => {
        while (i < 16 && !res.destroyed) {
          i += 1
          if (!res.write(oversizedChunk)) { res.once('drain', push); return }
        }
        if (!res.destroyed) res.end()
      }
      push()
      return
    }
    if (pathname === '/bot-2_5mb.png') {
      res.writeHead(200, { 'content-type': 'image/png', 'content-length': String(largeBotAvatar.byteLength) })
      res.end(largeBotAvatar)
      return
    }
    res.writeHead(200, { 'content-type': 'image/png', 'content-length': String(pngHeader.byteLength) })
    res.end(pngHeader)
  })
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve))
  const port = (server.address() as { port: number }).port
  const baseUrl = `http://127.0.0.1:${String(port)}`
  // Disable transport timers so the test strictly proves MediaService cancels every rejected body itself.
  const pooled = createArkmePooledFetch({
    interactiveMaxSockets: 2,
    interactiveMaxFreeSockets: 2,
    unconsumedBodyTimeoutMs: 0,
    bodyIdleTimeoutMs: 0,
  })
  // Rewrite trusted HTTPS test host to our local HTTP server while routing every byte through createArkmePooledFetch.
  const routedFetch: typeof fetch = (input, init) => {
    const raw = input instanceof URL ? input.toString() : String(input)
    const rewritten = raw.replace(/^https:\/\/jotmo-userfiles-test\.oss-cn-hangzhou\.aliyuncs\.com/, baseUrl)
    return pooled(rewritten, init)
  }
  const sessions = { read: async () => ({ userId: 42, accessToken: 'a', refreshToken: 'r' }), write: async () => {}, delete: async () => {} }
  const runtime = new ServiceRuntime(config, sessions, {} as StateStore, routedFetch)
  const openBotImageRef = vi.fn(async (ref: string) => {
    if (ref.includes('oversized')) return { sourceUrl: 'https://jotmo-userfiles-test.oss-cn-hangzhou.aliyuncs.com/oversized-bot.jpg?x-oss-signature=fixture' }
    if (ref.includes('err500')) return { sourceUrl: 'https://jotmo-userfiles-test.oss-cn-hangzhou.aliyuncs.com/error-500.jpg?x-oss-signature=fixture' }
    if (ref.includes('bot25')) return { sourceUrl: 'https://jotmo-userfiles-test.oss-cn-hangzhou.aliyuncs.com/bot-2_5mb.png?x-oss-signature=fixture' }
    return { sourceUrl: 'https://jotmo-userfiles-test.oss-cn-hangzhou.aliyuncs.com/small.png?x-oss-signature=fixture' }
  })
  const media = new MediaService(runtime, new ProfileService(runtime), {} as never, { recordUid: () => '' }, { openBotImageRef } as never)
  try {
    // 1) A 2.5 MiB bot avatar must succeed (aligned with MAX_ARKME_PROFILE_IMAGE_BYTES = 8 MiB).
    const bot25 = await media.readImage('arkme-bot-image-v1.bot25', { signal: AbortSignal.timeout(5_000) })
    expect(bot25.mediaType).toBe('image/png')
    expect(bot25.bytes).toBe(largeBotAvatar.byteLength)

    // 2) Repeated >8 MiB 413 rejections, 500 responses, non-image 415 refs, and fetchMedia 500s
    // (> interactiveMaxSockets=2) must cancel response bodies and NEVER deadlock the pool.
    for (let i = 0; i < 4; i += 1) {
      await expect(media.readImage(`arkme-bot-image-v1.oversized-${String(i)}`, { signal: AbortSignal.timeout(2_000) }))
        .rejects.toMatchObject({ code: 'image-too-large' })
      await expect(media.readImage(`arkme-bot-image-v1.err500-${String(i)}`, { signal: AbortSignal.timeout(2_000) }))
        .rejects.toMatchObject({ code: 'image-download-failed' })
    }
    const videoRef = media.issueMediaRef(42, {
      remoteUrl: 'https://jotmo-userfiles-test.oss-cn-hangzhou.aliyuncs.com/video-not-image.mp4',
      mimeType: 'video/mp4',
      fileName: 'clip.mp4',
      size: 1024 * 1024,
    })
    for (let i = 0; i < 3; i += 1) {
      await expect(media.readImage(videoRef, { signal: AbortSignal.timeout(2_000) }))
        .rejects.toMatchObject({ code: 'image-type-unsupported' })
    }
    const errorMediaRef = media.issueMediaRef(42, {
      remoteUrl: 'https://jotmo-userfiles-test.oss-cn-hangzhou.aliyuncs.com/error-500.jpg',
      mimeType: 'image/jpeg',
      fileName: 'broken.jpg',
      size: 256 * 1024,
    })
    for (let i = 0; i < 3; i += 1) {
      await expect(media.fetchMedia(errorMediaRef, undefined, AbortSignal.timeout(2_000)))
        .rejects.toMatchObject({ code: 'media-fetch-failed' })
    }

    // 3) Pool must still serve fresh images immediately.
    const fresh = await media.readImage('arkme-bot-image-v1.small-ok', { signal: AbortSignal.timeout(2_000) })
    expect(fresh.mediaType).toBe('image/png')
    expect(fresh.bytes).toBe(pngHeader.byteLength)
  } finally {
    runtime.dispose()
    pooled.dispose()
    await new Promise<void>(resolve => { server.closeAllConnections?.(); server.close(() => resolve()) })
  }
})

describe('background pool isolation & avatar timeout convergence', () => {
  it('routes OSS/CDN/media/avatar/stream downloads to background pool while keeping PUT uploads on interactive pool', async () => {
    const { mkdtemp, writeFile, rm } = await import('node:fs/promises')
    const { tmpdir } = await import('node:os')
    const { join } = await import('node:path')
    const { createArkmePooledFetch } = await import('../../src/services/http-transport.js')
    const pngBytes = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR4nGP4z8DwHwAFAAH/iZk9HQAAAABJRU5ErkJggg==', 'base64')
    const poolsUsed: Array<{ pool: string; method: string; url: string }> = []
    const server = createServer((req, res) => {
      if (req.method === 'PUT') {
        req.resume()
        req.once('end', () => {
          res.writeHead(200, { etag: '"etag-put"' })
          res.end()
        })
        return
      }
      if (req.url === '/api/v1/audio/clips/123456789012345678901234/primary/0/' + 'a'.repeat(64)) {
        res.writeHead(200, { 'content-type': 'audio/ogg', 'content-length': '5' })
        res.end('audio')
        return
      }
      res.writeHead(200, { 'content-type': 'image/png', 'content-length': String(pngBytes.byteLength) })
      res.end(pngBytes)
    })
    await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve))
    const baseUrl = `http://127.0.0.1:${String((server.address() as AddressInfo).port)}`
    const pooled = createArkmePooledFetch({ interactiveMaxSockets: 4, backgroundMaxSockets: 2 })
    const rewrite = (input: RequestInfo | URL): string => {
      const raw = input instanceof URL ? input.href : String(input)
      return raw.replace(/^https:\/\/(?:jotmo-userfiles-test\.oss-cn-hangzhou\.aliyuncs\.com|audio\.test)/, baseUrl)
    }
    const routedPooledFetch = Object.assign(
      (input: RequestInfo | URL, init?: RequestInit) => {
        const url = input instanceof URL ? input.href : String(input)
        poolsUsed.push({ pool: 'interactive', method: (init?.method ?? 'GET').toUpperCase(), url })
        return pooled.fetchPool('interactive', rewrite(input), init)
      },
      {
        isArkmePooledFetch: true as const,
        fetchPool: (pool: 'interactive' | 'background', input: RequestInfo | URL, init?: RequestInit) => {
          const url = input instanceof URL ? input.href : String(input)
          poolsUsed.push({ pool, method: (init?.method ?? 'GET').toUpperCase(), url })
          return pooled.fetchPool(pool, rewrite(input), init)
        },
        stats: () => pooled.stats(),
        dispose: () => pooled.dispose(),
      },
    )
    const sessions: ArkmeSessionStore = {
      async read() { return { userId: 42, accessToken: 'a', refreshToken: 'r' } },
      async write() {}, async delete() {},
    }
    const runtime = new ServiceRuntime(config, sessions, {} as StateStore, routedPooledFetch)
    vi.spyOn(runtime, 'authenticatedPost').mockImplementation(async path => {
      if (path === '/api/v1/files/prepare-upload') {
        return { upload_session_uid: 'sess-1', upload_url: 'https://jotmo-userfiles-test.oss-cn-hangzhou.aliyuncs.com/upload.bin', upload_headers: {} }
      }
      return { file_asset_uid: 'asset-1', file_name: 'sample.bin', mime_type: 'application/octet-stream', size: 4, file_kind: 4 }
    })
    const profile = new ProfileService(runtime)
    const media = new MediaService(runtime, profile, {} as never, { recordUid: () => '' })
    const dir = await mkdtemp(join(tmpdir(), 'arkme-pool-isolation-'))
    const filePath = join(dir, 'sample.bin')
    await writeFile(filePath, Buffer.from('test'))
    try {
      // 1. Media download -> background pool
      const ref = media.issueMediaRef(42, {
        remoteUrl: 'https://jotmo-userfiles-test.oss-cn-hangzhou.aliyuncs.com/photo.png',
        mimeType: 'image/png',
        fileName: 'photo.png',
        size: pngBytes.byteLength,
      })
      await (await media.fetchMedia(ref)).response.arrayBuffer()
      // 2. Signed avatar download -> background pool
      await media.downloadSignedImage(new URL('https://jotmo-userfiles-test.oss-cn-hangzhou.aliyuncs.com/avatar.png?x-oss-signature=sig'), 1024 * 1024, undefined, 'user:42')
      // 3. Authenticated audio media stream -> background pool
      const audioRes = await runtime.authenticatedAudioStream('/api/v1/audio/clips/123456789012345678901234/primary/0/' + 'a'.repeat(64), { expectedUserId: 42 })
      expect(await audioRes.text()).toBe('audio')
      // 4. PUT upload -> interactive pool (must NOT be starved behind background downloads)
      await media.uploadLocalFile(filePath, {
        fileName: 'sample.bin',
        mimeType: 'application/octet-stream',
        size: 4,
        fileKind: 4,
        sha256: 'a'.repeat(64),
      })

      const getCalls = poolsUsed.filter(entry => entry.method === 'GET')
      expect(getCalls).toHaveLength(3)
      expect(getCalls.every(entry => entry.pool === 'background')).toBe(true)
      expect(pooled.stats().background.requests).toBe(3)
      expect(poolsUsed.filter(entry => entry.method === 'PUT')).toEqual([
        expect.objectContaining({ pool: 'interactive', method: 'PUT', url: 'https://jotmo-userfiles-test.oss-cn-hangzhou.aliyuncs.com/upload.bin' }),
      ])
    } finally {
      media.dispose()
      runtime.dispose()
      pooled.dispose()
      await new Promise<void>(resolve => { server.closeAllConnections?.(); server.close(() => resolve()) })
      await rm(dir, { recursive: true, force: true })
    }
  })

  it('caps avatar download timeout at 15s and never triggers a second profile refresh/download on image-download-timeout', async () => {
    vi.useFakeTimers()
    const sessions: ArkmeSessionStore = {
      async read() { return { userId: 42, accessToken: 'a', refreshToken: 'r' } },
      async write() {}, async delete() {},
    }
    let fetchCalls = 0
    const fetchImpl = vi.fn((_input: URL | RequestInfo, init?: RequestInit) => {
      fetchCalls += 1
      return new Promise<Response>((_resolve, reject) => {
        init?.signal?.addEventListener('abort', () => {
          reject(Object.assign(new Error('socket prematurely closed after timeout'), { code: 'ERR_STREAM_PREMATURE_CLOSE' }))
        }, { once: true })
      })
    }) as unknown as typeof fetch

    const runtime = new ServiceRuntime(
      { ...config, requestTimeoutMs: 30_000 },
      sessions,
      {
        uniqueCode: async () => 'test-secret',
        cachedProfile: async () => ({
          profile: {
            userId: 42, nickname: 'Me', avatarRef: 'own',
            avatarUrl: 'https://jotmo-userfiles-test.oss-cn-hangzhou.aliyuncs.com/own.png?x-oss-signature=sig',
          },
        }),
      } as unknown as StateStore,
      fetchImpl,
    )
    const profile = new ProfileService(runtime)
    vi.spyOn(profile, 'publicProfilesByUserIds').mockResolvedValue(new Map([[7, {
      userId: 7, nickname: 'Peer', avatarRef: 'peer',
      avatarUrl: 'https://jotmo-userfiles-test.oss-cn-hangzhou.aliyuncs.com/peer.png?x-oss-signature=sig',
    }]]))
    vi.spyOn(profile, 'resolveHistoricalAvatarUrl').mockResolvedValue(
      'https://jotmo-userfiles-test.oss-cn-hangzhou.aliyuncs.com/hist.png?x-oss-signature=sig',
    )
    const invalidatePublic = vi.spyOn(profile, 'invalidatePublicProfile')
    const refreshPublic = vi.spyOn(profile, 'publicProfileSummariesByUserIds')
    const refreshOwn = vi.spyOn(profile, 'refreshProfileForSession')
    const media = new MediaService(runtime, profile, {} as never, { recordUid: () => '' })
    try {
      // 1. Public profile avatar: aborts at 15s (not 30s) and does NOT invalidate/refresh/retry.
      const publicRef = await profile.sealProfileImageRef(42, 7)
      const publicPromise = media.readImage(publicRef)
      const publicExpect = expect(publicPromise).rejects.toMatchObject({ code: 'image-download-timeout', httpStatus: 504 })
      await vi.advanceTimersByTimeAsync(15_000)
      await publicExpect
      expect(fetchCalls).toBe(1)
      expect(invalidatePublic).not.toHaveBeenCalled()
      expect(refreshPublic).not.toHaveBeenCalled()

      // 2. Own profile avatar: aborts at 15s and does NOT refreshProfileForSession.
      const ownRef = await profile.sealProfileImageRef(42, 42)
      const ownPromise = media.readImage(ownRef)
      const ownExpect = expect(ownPromise).rejects.toMatchObject({ code: 'image-download-timeout', httpStatus: 504 })
      await vi.advanceTimersByTimeAsync(15_000)
      await ownExpect
      expect(fetchCalls).toBe(2)
      expect(refreshOwn).not.toHaveBeenCalled()

      // 3. Historical avatar snapshot: aborts at 15s and does NOT call resolveHistoricalAvatarUrl a second time.
      const histRef = await profile.sealHistoricalAvatarRef(42, 7, 'file_asset://historical-avatar-01')
      expect(histRef).toBeDefined()
      const histPromise = media.readImage(histRef!)
      const histExpect = expect(histPromise).rejects.toMatchObject({ code: 'image-download-timeout', httpStatus: 504 })
      await vi.advanceTimersByTimeAsync(15_000)
      await histExpect
      expect(fetchCalls).toBe(3)
      expect(profile.resolveHistoricalAvatarUrl).toHaveBeenCalledTimes(1)
    } finally {
      vi.useRealTimers()
      media.dispose()
      runtime.dispose()
    }
  })
})
