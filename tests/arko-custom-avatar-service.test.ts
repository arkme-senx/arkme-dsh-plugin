import { describe, expect, it, vi } from 'vitest'
import { ArkoService } from '../src/services/arko-service.js'
import { MediaService } from '../src/services/media-service.js'
import { ProfileService } from '../src/services/profile-service.js'
import { MessageActionService } from '../src/services/message-action-service.js'
import type { ServiceRuntime } from '../src/services/service.js'

// Valid 1x1 PNG bytes (passes magic-byte & sharp/fallback validation)
const PNG_1X1 = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8/5+hHgAHggJ/PchI7wAAAABJRU5ErkJggg==',
  'base64',
)

function makeRuntime(options: {
  environment?: 'test' | 'prod'
  userId?: number
  postIntelligent?: (path: string, body: Record<string, unknown>) => Promise<Record<string, unknown>>
  postRecord?: (path: string, body: Record<string, unknown>) => Promise<Record<string, unknown>>
  fetchImpl?: typeof fetch
}) {
  const environment = options.environment ?? 'prod'
  const userId = options.userId ?? 11
  const diskCache = new Map<string, { data: Uint8Array; mediaType: string; bytes: number }>()
  const session = {
    environment,
    userId,
    accessToken: 'tok-test',
    refreshToken: 'ref-test',
  }
  const runtime = {
    config: { environment, fetch: options.fetchImpl ?? vi.fn(), requestTimeoutMs: 10_000 },
    requireSession: vi.fn(async () => session),
    requestScope: (uid: number) => `${environment}:${uid}`,
    requestCoordinator: {
      run: vi.fn(async ({ operation, signal }: { operation: (sig: AbortSignal) => Promise<unknown>; signal?: AbortSignal }) =>
        await operation(signal ?? new AbortController().signal)),
    },
    authenticatedIntelligentPost: vi.fn(async (path: string, body: Record<string, unknown>) => {
      if (options.postIntelligent) return await options.postIntelligent(path, body)
      return {}
    }),
    authenticatedPost: vi.fn(async (path: string, body: Record<string, unknown>) => {
      if (options.postRecord) return await options.postRecord(path, body)
      return {}
    }),
    fetchImpl: options.fetchImpl ?? vi.fn(),
    stateStore: {
      readAvatarCache: vi.fn(async (uid: number, key: string) => diskCache.get(`${uid}:${key}`)),
      writeAvatarCache: vi.fn(async (uid: number, key: string, val: { data: Uint8Array; mediaType: string; bytes: number }) => {
        diskCache.set(`${uid}:${key}`, { ...val, data: Uint8Array.from(val.data) })
      }),
    },
  } as unknown as ServiceRuntime
  return { runtime, diskCache }
}

describe('ArkoService + MediaService custom avatar hint & fallback', () => {
  it('seeds trusted avatar_url hint from arkoProfile so readImage avoids extra /api/v1/files/assets/query RPC', async () => {
    const signedUrl = 'https://media.jotmo.cc/avatar/u11/a1.png?auth_key=1799999999-0-0-abc'
    const fetchMock = vi.fn(async (input: string | URL) => {
      expect(String(input)).toBe(signedUrl)
      return new Response(PNG_1X1, {
        status: 200,
        headers: { 'content-type': 'image/png', 'content-length': String(PNG_1X1.byteLength) },
      })
    })
    const { runtime, diskCache } = makeRuntime({
      environment: 'prod',
      userId: 11,
      postIntelligent: async (path) => {
        expect(path).toBe('/api/v1/agent/profile/query')
        return {
          display_name: 'Arko',
          version: 7,
          avatar: 'file_asset://a1',
          avatar_url: signedUrl,
        }
      },
      fetchImpl: fetchMock as unknown as typeof fetch,
    })

    const media = new MediaService(
      runtime,
      {} as ProfileService,
      { readWorldImage: vi.fn() } as never,
      { recordKey: vi.fn() } as never,
    )
    const arko = new ArkoService(runtime, {} as ProfileService, {} as MessageActionService, {
      read: vi.fn(),
      upload: vi.fn(),
      project: vi.fn(() => []),
      seedAvatarUrl: (uid, assetUid, url) => media.seedFileAssetAvatarUrl(uid, assetUid, url),
    })

    const profile = await arko.arkoProfile()
    expect(profile).toEqual({
      displayName: 'Arko',
      version: 7,
      avatarRef: 'file_asset://a1',
      avatarSpecified: true,
    })

    // Cold read uses the seeded signed URL directly — ZERO /api/v1/files/assets/query calls!
    const bytes = await media.readImage('file_asset://a1')
    expect(bytes.mediaType).toBe('image/png')
    expect(bytes.bytes).toBe(PNG_1X1.byteLength)
    expect(fetchMock).toHaveBeenCalledTimes(1)
    expect(runtime.authenticatedPost).not.toHaveBeenCalled()
    expect(diskCache.has('11:asset:prod:a1')).toBe(true)
  })

  it('rejects untrusted avatar_url hosts and falls back to /api/v1/files/assets/query when hint fails', async () => {
    const fallbackSignedUrl = 'https://jotmo-userfiles.oss-cn-hangzhou.aliyuncs.com/u11/avatar.png?x-oss-expires=1799999999&x-oss-signature=abc'
    const fetchMock = vi.fn(async (input: string | URL) => {
      const url = String(input)
      if (url.includes('expired')) {
        return new Response('Forbidden', { status: 403 })
      }
      expect(url).toBe(fallbackSignedUrl)
      return new Response(PNG_1X1, {
        status: 200,
        headers: { 'content-type': 'image/png', 'content-length': String(PNG_1X1.byteLength) },
      })
    })
    const { runtime } = makeRuntime({
      environment: 'prod',
      userId: 11,
      postRecord: async (path, body) => {
        expect(path).toBe('/api/v1/files/assets/query')
        expect(body).toEqual({ file_asset_uids: ['asset_fallback_9'] })
        return {
          items: [{
            file_asset_uid: 'asset_fallback_9',
            status: 'ready',
            file_kind: 1,
            mime_type: 'image/png',
            preview_url: fallbackSignedUrl,
          }],
        }
      },
      fetchImpl: fetchMock as unknown as typeof fetch,
    })

    const media = new MediaService(
      runtime,
      {} as ProfileService,
      { readWorldImage: vi.fn() } as never,
      { recordKey: vi.fn() } as never,
    )

    // Untrusted host must be silently ignored (SSRF protection)
    media.seedFileAssetAvatarUrl(11, 'asset_fallback_9', 'https://evil.attacker.invalid/pwn.png')
    // Seed an expired trusted host URL that returns 403 -> must cleanly fall back to /api/v1/files/assets/query
    media.seedFileAssetAvatarUrl(11, 'asset_fallback_9', 'https://media.jotmo.cc/expired.png?auth_key=1-0-0-old')

    const bytes = await media.readImage('file_asset://asset_fallback_9')
    expect(bytes.mediaType).toBe('image/png')
    expect(runtime.authenticatedPost).toHaveBeenCalledTimes(1)
  })

  it('allows explicit avatar reset (empty string) without seeding any hint', async () => {
    const seedSpy = vi.fn()
    const { runtime } = makeRuntime({
      environment: 'prod',
      userId: 11,
      postIntelligent: async () => ({
        display_name: 'Arko',
        version: 9,
        avatar: '',
      }),
    })
    const arko = new ArkoService(runtime, {} as ProfileService, {} as MessageActionService, {
      read: vi.fn(),
      upload: vi.fn(),
      project: vi.fn(() => []),
      seedAvatarUrl: seedSpy,
    })

    const profile = await arko.arkoProfile()
    expect(profile).toEqual({
      displayName: 'Arko',
      version: 9,
      avatarRef: '',
      avatarSpecified: true,
    })
    expect(seedSpy).not.toHaveBeenCalled()
  })
})
