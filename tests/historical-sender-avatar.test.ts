import { describe, expect, it, vi } from 'vitest'
import {
  currentProfileRecordSnapshot,
  isDynamicProfileImageToken,
  isPresignedAvatarUrl,
  normalizeHistoricalAvatarSnapshotRef,
  recordSenderSnapshot,
} from '../src/record-sender-snapshot.js'
import { isImmutableAvatarRef } from '../src/client/avatar-image-store.js'
import { ProfileService } from '../src/services/profile-service.js'
import { MediaService } from '../src/services/media-service.js'
import { ArkmePluginError } from '../src/services/service.js'
import type { ArkmeUserProfile } from '../src/types.js'

function makeProfile(overrides: Partial<ArkmeUserProfile> = {}): ArkmeUserProfile {
  return {
    userId: 11,
    displayName: '森',
    nickname: '森',
    avatarRef: 'arkme-profile-image-v1.eyJ2ZXJzaW9uIjoxfQ.sig',
    arkmeId: 'sen',
    accountType: 1,
    createdAt: 1700000000000,
    bindings: {},
    ...overrides,
  }
}

describe('historical sender avatar snapshot contract', () => {
  it('never writes dynamic profile tokens or expiring presigned OSS URLs into sender_snapshot', () => {
    const withPresignedOnly = makeProfile({
      avatarRef: 'arkme-profile-image-v1.eyJ2ZXJzaW9uIjoxfQ.sig',
      avatarUrl: 'https://jotmo-userfiles.oss-cn-hangzhou.aliyuncs.com/records/files/11/images/01a03bce-e5a4-7313-b7bf-e5ca7796d247.jpg?x-oss-expires=604800&x-oss-signature=abc',
    })
    expect(currentProfileRecordSnapshot(withPresignedOnly)).toEqual({ nickname: '森' })

    const withAssetRef = makeProfile({
      avatarAssetRef: 'file_asset://01a03bce-e704-7073-a083-94ec6362e53d',
      avatarUrl: 'https://jotmo-userfiles.oss-cn-hangzhou.aliyuncs.com/records/files/11/images/01a03bce-e5a4-7313-b7bf-e5ca7796d247.jpg?x-oss-expires=604800&x-oss-signature=abc',
    })
    expect(currentProfileRecordSnapshot(withAssetRef)).toEqual({
      avatar: 'file_asset://01a03bce-e704-7073-a083-94ec6362e53d',
      nickname: '森',
    })
  })

  it('normalizes classic 3-segment OSS avatar paths and rejects polluted or malformed refs', () => {
    expect(isDynamicProfileImageToken('arkme-profile-image-v1.abc.def')).toBe(true)
    expect(isPresignedAvatarUrl('https://jotmo-userfiles.oss-cn-hangzhou.aliyuncs.com/a.jpg?x-oss-signature=123')).toBe(true)
    expect(normalizeHistoricalAvatarSnapshotRef('md5prefix/11/11_1715788863985_47_0.jpg')).toBe('11_1715788863985_47_0.jpg')
    expect(normalizeHistoricalAvatarSnapshotRef('file_asset://asset-A-123456')).toBe('file_asset://asset-A-123456')
    expect(normalizeHistoricalAvatarSnapshotRef('file_asset://short')).toBe('')
    expect(normalizeHistoricalAvatarSnapshotRef('file_asset://bad/path/traversal')).toBe('')
    expect(normalizeHistoricalAvatarSnapshotRef('arkme-profile-image-v1.abc.def')).toBe('')
    expect(normalizeHistoricalAvatarSnapshotRef('https://jotmo-userfiles.oss-cn-hangzhou.aliyuncs.com/a.jpg?x-oss-signature=123')).toBe('')
  })

  it('strips dynamic profile tokens and expiring presigned URLs when projecting recordSenderSnapshot', () => {
    const dirtyToken = recordSenderSnapshot({
      record_core: {
        avatar: 'arkme-profile-image-v1.eyJ2ZXJzaW9uIjoxfQ.sig',
        nickname: '森',
      },
    })
    expect(dirtyToken.avatarRef).toBeUndefined()
    expect(dirtyToken.senderName).toBe('森')

    const dirtyPresigned = recordSenderSnapshot({
      record_core: {
        avatar: 'https://jotmo-userfiles.oss-cn-hangzhou.aliyuncs.com/records/files/11/images/x.jpg?x-oss-expires=604800&x-oss-signature=dead',
        nickname: '森',
      },
    })
    expect(dirtyPresigned.avatarRef).toBeUndefined()

    const clean = recordSenderSnapshot({
      record_core: {
        avatar: 'file_asset://avatar-old-A-1234',
        nickname: '森',
      },
    })
    expect(clean.avatarRef).toBe('file_asset://avatar-old-A-1234')
  })

  it('seals deterministic immutable historical avatar refs, rejects untrusted HTTP hosts, and resolves via /api/v1/auth/resolve-avatar-refs', async () => {
    const calls: Array<{ path: string; body: unknown }> = []
    const runtime = {
      config: {
        environment: 'prod',
        authBaseUrl: 'https://api.jiwo.cc',
      },
      stateStore: {
        uniqueCode: async () => 'test-secret-key-32-bytes-long-abc',
      },
      authenticatedAuthPost: async (path: string, body: unknown) => {
        calls.push({ path, body })
        return {
          items: [
            {
              owner_user_id: 11,
              avatar_ref: 'file_asset://avatar-A-1234',
              url: 'https://jotmo-userfiles.oss-cn-hangzhou.aliyuncs.com/records/files/11/images/old-a.jpg?x-oss-signature=fresh1',
            },
          ],
        }
      },
    }
    const profileService = new ProfileService(runtime as never)
    const refA1 = await profileService.sealHistoricalAvatarRef(11, 11, 'file_asset://avatar-A-1234')
    const refA2 = await profileService.sealHistoricalAvatarRef(11, 11, ' file_asset://avatar-A-1234 ')
    expect(refA1).toBeDefined()
    expect(refA1).toBe(refA2)
    expect(isImmutableAvatarRef(refA1!)).toBe(true)

    // Dynamic tokens, presigned URLs, malformed file_asset refs, and untrusted external hosts are rejected.
    expect(await profileService.sealHistoricalAvatarRef(11, 11, 'arkme-profile-image-v1.abc.def')).toBeUndefined()
    expect(await profileService.sealHistoricalAvatarRef(11, 11, 'file_asset://bad')).toBeUndefined()
    expect(await profileService.sealHistoricalAvatarRef(11, 11, 'https://evil.tracker.invalid/pixel.png')).toBeUndefined()
    expect(await profileService.sealHistoricalAvatarRef(11, 11, 'https://jotmo-userfiles.oss-cn-hangzhou.aliyuncs.com/a.jpg?x-oss-signature=old')).toBeUndefined()

    const opened = await profileService.openHistoricalAvatarRef(refA1!, 11)
    expect(opened).toEqual({
      version: 1,
      viewerUserId: 11,
      ownerUserId: 11,
      avatarRef: 'file_asset://avatar-A-1234',
    })
    await expect(profileService.openHistoricalAvatarRef(refA1!, 99)).rejects.toThrow()

    const session = { userId: 11, token: 't', refreshToken: 'r' } as never
    const urlA = await profileService.resolveHistoricalAvatarUrl(11, 'file_asset://avatar-A-1234', session)
    expect(urlA).toContain('old-a.jpg')
    const urlACached = await profileService.resolveHistoricalAvatarUrl(11, 'file_asset://avatar-A-1234', session)
    expect(urlACached).toBe(urlA)
    expect(calls).toHaveLength(1)
    expect(calls[0]!.path).toBe('/api/v1/auth/resolve-avatar-refs')
  })

  it('ignores unrequested owner rows returned by /api/v1/auth/resolve-avatar-refs and enforces viewer isolation on openHistoricalAvatarRef', async () => {
    const runtime = {
      config: { environment: 'prod', authBaseUrl: 'https://api.jiwo.cc' },
      stateStore: { uniqueCode: async () => 'test-secret-key-32-bytes-long-abc' },
      authenticatedAuthPost: async () => ({
        items: [
          {
            owner_user_id: 99,
            avatar_ref: 'file_asset://avatar-A-1234',
            url: 'https://jotmo-userfiles.oss-cn-hangzhou.aliyuncs.com/records/files/99/images/leaked.jpg?x-oss-signature=sig',
          },
          {
            owner_user_id: 11,
            avatar_ref: 'file_asset://avatar-A-1234',
            url: 'https://jotmo-userfiles.oss-cn-hangzhou.aliyuncs.com/records/files/11/images/expected.jpg?x-oss-signature=sig',
          },
        ],
      }),
    }
    const profileService = new ProfileService(runtime as never)
    const session = { userId: 11, token: 't', refreshToken: 'r' } as never
    const resolvedMap = await profileService.resolveHistoricalAvatarUrls(
      [{ ownerUserId: 11, avatarRef: 'file_asset://avatar-A-1234' }],
      session,
    )
    expect(resolvedMap.size).toBe(1)
    expect([...resolvedMap.values()][0]).toContain('expected.jpg')
    expect([...resolvedMap.keys()].some(key => key.includes(':99:'))).toBe(false)

    const tokenForViewer11 = await profileService.sealHistoricalAvatarRef(11, 22, 'file_asset://avatar-B-5678')
    expect(tokenForViewer11).toBeDefined()
    await expect(profileService.openHistoricalAvatarRef(tokenForViewer11!, 99)).rejects.toMatchObject({
      code: 'image-ref-invalid',
    })
  })

  it('MediaService downloads historical snapshot, retries once with forceRefresh on expiry, caches to disk, and never falls back to latest profile', async () => {
    const avatarDiskCache = new Map<string, { mediaType: string; bytes: number; data: Uint8Array }>()
    const session = { userId: 11, token: 't', refreshToken: 'r' }
    const pngBytes = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])
    let resolveCount = 0
    let downloadCount = 0

    const runtime = {
      config: { environment: 'prod', authBaseUrl: 'https://api.jiwo.cc' },
      requireSession: async () => session,
      requestScope: () => 'scope:11',
      stateStore: {
        uniqueCode: async () => 'test-secret-key-32-bytes-long-abc',
        readAvatarCache: async (_uid: number, key: string) => avatarDiskCache.get(key),
        writeAvatarCache: async (_uid: number, key: string, value: { mediaType: string; bytes: number; data: Uint8Array }) => {
          avatarDiskCache.set(key, value)
        },
        deleteAvatarCache: async (_uid: number, key: string) => {
          avatarDiskCache.delete(key)
        },
      },
      authenticatedAuthPost: async () => {
        resolveCount += 1
        return {
          items: [
            {
              owner_user_id: 11,
              avatar_ref: 'file_asset://hist-asset-0001',
              url: `https://jotmo-userfiles.oss-cn-hangzhou.aliyuncs.com/records/files/11/images/hist-${resolveCount}.png?x-oss-signature=sig${resolveCount}`,
            },
          ],
        }
      },
    }
    const profileService = new ProfileService(runtime as never)
    const publicProfileSpy = vi.spyOn(profileService, 'publicProfilesByUserIds')
    const sealProfileSpy = vi.spyOn(profileService, 'sealProfileImageRef')

    const mediaService = new MediaService(runtime as never, profileService)
    vi.spyOn(mediaService as never, 'downloadSignedImage').mockImplementation(async (url: URL) => {
      downloadCount += 1
      if (url.pathname.includes('hist-1.png')) {
        throw new ArkmePluginError('image-download-failed', 'expired', true, 403)
      }
      return { mediaType: 'image/png', bytes: pngBytes.byteLength, data: pngBytes }
    })

    const sealed = await profileService.sealHistoricalAvatarRef(11, 11, 'file_asset://hist-asset-0001')
    expect(sealed).toBeDefined()

    // First read: initial URL fails with 403 -> retries once with forceRefresh=true -> succeeds and caches.
    const first = await mediaService.readImage(sealed!)
    expect(first.bytes).toBe(pngBytes.byteLength)
    expect(resolveCount).toBe(2)
    expect(downloadCount).toBe(2)
    expect(avatarDiskCache.has(sealed!)).toBe(true)

    // Second read hits cache with 0 network calls.
    const second = await mediaService.readImage(sealed!)
    expect(second.bytes).toBe(pngBytes.byteLength)
    expect(resolveCount).toBe(2)
    expect(downloadCount).toBe(2)

    // Missing historical asset throws 404 and NEVER queries current public profile.
    const missingSealed = await profileService.sealHistoricalAvatarRef(11, 11, 'file_asset://missing-asset-999')
    await expect(mediaService.readImage(missingSealed!)).rejects.toMatchObject({ code: 'image-ref-unavailable' })
    expect(publicProfileSpy).not.toHaveBeenCalled()
    expect(sealProfileSpy).not.toHaveBeenCalled()
  })
})
