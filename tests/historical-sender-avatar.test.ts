import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { describe, expect, it, vi } from 'vitest'
import {
  currentProfileRecordSnapshot,
  firstHistoricalAvatarSnapshotRef,
  isDynamicProfileImageToken,
  isPresignedAvatarUrl,
  normalizeHistoricalAvatarSnapshotRef,
  recordSenderSnapshot,
} from '../src/record-sender-snapshot.js'
import { isImmutableAvatarRef } from '../src/client/avatar-image-store.js'
import { ProfileService } from '../src/services/profile-service.js'
import { MediaService } from '../src/services/media-service.js'
import { ChatService } from '../src/services/chat-service.js'
import { ArkmeLocalDatabase } from '../src/local-database.js'
import { ArkmeStateStore } from '../src/state-store.js'
import { ArkmePluginError } from '../src/services/service.js'
import type { ArkmeUserProfile, ArkmeUserProfileSnapshot } from '../src/types.js'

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
    contact: {},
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

  it('firstHistoricalAvatarSnapshotRef skips polluted earlier candidates to recover valid fallback snapshot', () => {
    expect(firstHistoricalAvatarSnapshotRef(
      'arkme-profile-image-v1.polluted.sig',
      'https://jotmo-userfiles.oss-cn-hangzhou.aliyuncs.com/a.jpg?x-oss-signature=expired',
      'file_asset://01a2a0b5-0ebb-7a0f-a62d-f6a28ac22836',
    )).toBe('file_asset://01a2a0b5-0ebb-7a0f-a62d-f6a28ac22836')
    expect(firstHistoricalAvatarSnapshotRef('arkme-profile-image-v1.only-polluted.sig', '')).toBe('')
  })

  it('version-seals self profile avatarRef across cross-device iOS avatar updates, busts 24h cache, and notifies listeners only on real change', async () => {
    const avatarDiskCache = new Map<string, { mediaType: string; bytes: number; data: Uint8Array }>()
    const session = { userId: 11, accessToken: 't', refreshToken: 'r' }
    let headImg = 'file_asset://01a03bce-e704-7073-a083-94ec6362e53d'
    let publicUrl = 'https://jotmo-userfiles.oss-cn-hangzhou.aliyuncs.com/records/files/11/images/old.jpg?x-oss-signature=sig1'
    let cachedSnapshot: ArkmeUserProfileSnapshot = { profile: null, revision: 0, cachedAtMillis: 0 }
    const updates: Array<{ scope: string; avatarRef: string }> = []
    let publicFetchCalls = 0

    const runtime = {
      config: { environment: 'prod', authBaseUrl: 'https://api.jiwo.cc' },
      requireSession: async () => session,
      requireAuthFlowSession: async () => session,
      requestScope: () => 'prod:11',
      requestCoordinator: { invalidateKey: vi.fn() },
      stateStore: {
        uniqueCode: async () => 'test-secret-key-32-bytes-long-abc',
        cachedProfile: async () => cachedSnapshot,
        cacheProfile: async (_userId: number, profile: ArkmeUserProfile) => {
          cachedSnapshot = { profile, revision: cachedSnapshot.revision + 1, cachedAtMillis: Date.now() }
          return cachedSnapshot
        },
        readAvatarCache: async (_uid: number, key: string) => avatarDiskCache.get(key),
        writeAvatarCache: async (_uid: number, key: string, value: { mediaType: string; bytes: number; data: Uint8Array }) => {
          avatarDiskCache.set(key, value)
        },
        deleteAvatarCache: async (_uid: number, key: string) => { avatarDiskCache.delete(key) },
      },
      authenticatedAuthGet: async () => ({
        user_id: 11,
        nick_name: 'Tison',
        head_img: headImg,
        jotmo_id: 'arkmets',
        type: 2,
        create_at: 1000,
        phone: '',
        email: '',
        has_bind_apple: true,
        has_bind_wechat: true,
        has_bind_google: false,
      }),
      authenticatedAuthPost: async (path: string) => {
        if (path === '/api/v1/auth/get-public-users-by-ids') {
          publicFetchCalls += 1
          return { items: [{ user_id: 11, nick_name: 'Tison', head_img: publicUrl }] }
        }
        return { items: [] }
      },
    }

    const profileService = new ProfileService(runtime as never, {
      onSelfProfileUpdated: (scope, snapshot) => {
        updates.push({ scope, avatarRef: snapshot.profile?.avatarRef ?? '' })
      },
    })
    const mediaService = new MediaService(runtime as never, profileService)
    vi.spyOn(mediaService as never, 'downloadSignedImage').mockImplementation(async (url: URL) => {
      const tag = url.pathname.includes('new.jpg') ? 2 : 1
      const bytes = new Uint8Array([0x89, 0x50, 0x4e, 0x47, tag])
      return { mediaType: 'image/png', bytes: bytes.byteLength, data: bytes }
    })

    // 1. Initial refresh caches OLD avatar with deterministic imageVersion.
    const first = await profileService.refreshProfileForSession(session)
    const oldRef = first.profile!.avatarRef
    expect(oldRef).toMatch(/^arkme-profile-image-v1\./)
    expect(first.profile!.avatarAssetRef).toBe(headImg)
    expect(updates).toHaveLength(0)

    const oldImg = await mediaService.readImage(oldRef)
    expect(oldImg.data[4]).toBe(1)

    // 2. Refresh again with unchanged avatar: produces identical ref and emits 0 notifications.
    const repeat = await profileService.refreshProfileForSession(session)
    expect(repeat.profile!.avatarRef).toBe(oldRef)
    expect(updates).toHaveLength(0)

    // 3. User changes avatar on iOS -> next refresh invalidates public cache, produces NEW versioned ref,
    //    emits self-profile-updated, and MediaService downloads NEW bytes instead of hitting 24h old cache.
    headImg = 'file_asset://01a2a0b5-0ebb-7a0f-a62d-f6a28ac22836'
    publicUrl = 'https://jotmo-userfiles.oss-cn-hangzhou.aliyuncs.com/records/files/11/images/new.jpg?x-oss-signature=sig2'
    const updated = await profileService.refreshProfileForSession(session)
    const newRef = updated.profile!.avatarRef
    expect(newRef).not.toBe(oldRef)
    expect(updated.profile!.avatarAssetRef).toBe(headImg)
    expect(publicFetchCalls).toBe(2)
    expect(updates).toEqual([{ scope: 'prod:11', avatarRef: newRef }])

    const newImg = await mediaService.readImage(newRef)
    expect(newImg.data[4]).toBe(2)
  })

  it('MediaService resolves asset-versioned self profile refs via queryFileAssets when publicAvatarUrl is absent', async () => {
    const session = { userId: 11, accessToken: 't', refreshToken: 'r' }
    const assetRef = 'file_asset://01a2a0b5-0ebb-7a0f-a62d-f6a28ac22836'
    let cachedSnapshot: ArkmeUserProfileSnapshot = { profile: null, revision: 0, cachedAtMillis: 0 }
    const runtime = {
      config: { environment: 'prod', authBaseUrl: 'https://api.jiwo.cc' },
      requireSession: async () => session,
      requestScope: () => 'prod:11',
      stateStore: {
        uniqueCode: async () => 'test-secret-key-32-bytes-long-abc',
        cachedProfile: async () => cachedSnapshot,
        cacheProfile: async (_userId: number, profile: ArkmeUserProfile) => {
          cachedSnapshot = { profile, revision: 1, cachedAtMillis: Date.now() }
          return cachedSnapshot
        },
        readAvatarCache: async () => undefined,
        writeAvatarCache: async () => {},
      },
      authenticatedAuthGet: async () => ({
        user_id: 11, nick_name: 'Tison', head_img: assetRef, jotmo_id: 'arkmets',
        type: 2, create_at: 1000, phone: '', email: '', has_bind_apple: false, has_bind_wechat: false, has_bind_google: false,
      }),
      authenticatedAuthPost: async () => ({ items: [] }),
    }
    const profileService = new ProfileService(runtime as never)
    const mediaService = new MediaService(runtime as never, profileService)
    vi.spyOn(mediaService as never, 'queryFileAssets').mockResolvedValue([
      { fileAssetUid: '01a2a0b5-0ebb-7a0f-a62d-f6a28ac22836', previewUrl: 'https://jotmo-userfiles.oss-cn-hangzhou.aliyuncs.com/asset-new.jpg?x-oss-signature=sig' },
    ])
    vi.spyOn(mediaService as never, 'downloadSignedImage').mockResolvedValue({
      mediaType: 'image/png', bytes: 5, data: new Uint8Array([0x89, 0x50, 0x4e, 0x47, 9]),
    })

    const refreshed = await profileService.refreshProfileForSession(session)
    const img = await mediaService.readImage(refreshed.profile!.avatarRef)
    expect(img.data[4]).toBe(9)
  })

  it('chatTimelineItems seals historical avatar snapshots, respects prefetchHistoricalAvatars flag, and detects newer self avatar drift only', async () => {
    const session = { userId: 11, accessToken: 't', refreshToken: 'r' }
    const prefetched: Array<Array<{ ownerUserId: number; avatarRef: string }>> = []
    const observed: Array<{ ref: string; sendAt?: number }> = []
    const runtime = {
      config: { environment: 'prod', authBaseUrl: 'https://api.jiwo.cc' },
      stateStore: { uniqueCode: async () => 'test-secret-key-32-bytes-long-abc' },
    }
    const profileService = new ProfileService(runtime as never)
    vi.spyOn(profileService, 'prefetchHistoricalAvatars').mockImplementation(items => {
      prefetched.push([...items])
    })
    vi.spyOn(profileService, 'observeSelfMessageAvatarSnapshot').mockImplementation((_s, ref, sendAt) => {
      observed.push({ ref, ...(sendAt === undefined ? {} : { sendAt }) })
    })
    const chatService = new ChatService(
      runtime as never,
      { chatTimelineItemKey: async (_u: number, _c: string, rel: string) => `key:${rel}` } as never,
      profileService,
      { richContentBlocks: () => [], recordMediaUnavailable: () => false, recordContentPayload: () => ({}) } as never,
      {} as never,
      {} as never,
      { currentUserAgentSourceFallback: () => undefined } as never,
      { timelineAiPolish: () => undefined } as never,
      {} as never,
      undefined,
      undefined,
      { timelineCallRecord: async () => undefined } as never,
    )

    const rawTimeline = {
      items: [
        {
          relation: {
            rel_uid: 'rel-old',
            record_uid: 'rec-old',
            seq: 351,
            sender_user_id: 11,
            sender_actor_kind: 1,
            sender_avatar_url: 'file_asset://01a03bce-e704-7073-a083-94ec6362e53d',
            attach_at: 1797920000000,
          },
          record: { status: 1, payload: { record_uid: 'rec-old', text_content: '旧消息', template_kind: 1, display_kind: 0 } },
        },
        {
          relation: {
            rel_uid: 'rel-new',
            record_uid: 'rec-new',
            seq: 353,
            sender_user_id: 11,
            sender_actor_kind: 1,
            sender_avatar_url: 'file_asset://01a2a0b5-0ebb-7a0f-a62d-f6a28ac22836',
            attach_at: 1797993000000,
          },
          record: { status: 1, payload: { record_uid: 'rec-new', text_content: '新消息', template_kind: 1, display_kind: 0 } },
        },
      ],
    }

    // Foreground realtime projection seals distinct historical snapshots AND triggers prefetch.
    const liveItems = await chatService.chatTimelineItems(rawTimeline, session, 'chat-1', 'private_chat')
    expect(liveItems).toHaveLength(2)
    expect(liveItems[0]!.avatarSnapshot).toBe(true)
    expect(liveItems[1]!.avatarSnapshot).toBe(true)
    expect(liveItems[0]!.avatarRef).toMatch(/^arkme-avatar-snapshot-v1\./)
    expect(liveItems[1]!.avatarRef).toMatch(/^arkme-avatar-snapshot-v1\./)
    expect(liveItems[0]!.avatarRef).not.toBe(liveItems[1]!.avatarRef)
    expect(prefetched).toHaveLength(1)
    expect(prefetched[0]).toHaveLength(2)
    expect(observed).toHaveLength(2)

    // Background sync projection seals the exact same deterministic snapshots with ZERO eager prefetch.
    const syncItems = await chatService.chatTimelineItems(rawTimeline, session, 'chat-1', 'private_chat', undefined, undefined, { prefetchHistoricalAvatars: false })
    expect(syncItems[0]!.avatarRef).toBe(liveItems[0]!.avatarRef)
    expect(syncItems[1]!.avatarRef).toBe(liveItems[1]!.avatarRef)
    expect(prefetched).toHaveLength(1)
  })

  it('observeSelfMessageAvatarSnapshot refreshes only when own message is newer than cachedProfile and has a different avatar', async () => {
    const session = { userId: 11, accessToken: 't', refreshToken: 'r' }
    const cached: ArkmeUserProfileSnapshot = {
      profile: makeProfile({ avatarAssetRef: 'file_asset://01a03bce-e704-7073-a083-94ec6362e53d' }),
      revision: 1,
      cachedAtMillis: 1_000_000,
    }
    const runtime = {
      config: { environment: 'prod', authBaseUrl: 'https://api.jiwo.cc' },
      requestScope: () => 'prod:11',
      requestCoordinator: { invalidateKey: vi.fn() },
      stateStore: { uniqueCode: async () => 'secret', cachedProfile: async () => cached },
    }
    const profileService = new ProfileService(runtime as never)
    const refreshSpy = vi.spyOn(profileService, 'refreshProfileForSession').mockResolvedValue(cached)

    // Historical message older than cachedAtMillis -> MUST NOT refresh.
    profileService.observeSelfMessageAvatarSnapshot(session, 'file_asset://01999999-old-avatar-1234', 900_000)
    await new Promise(resolve => setTimeout(resolve, 15))
    expect(refreshSpy).not.toHaveBeenCalled()

    // Newer message with SAME avatar -> MUST NOT refresh.
    profileService.observeSelfMessageAvatarSnapshot(session, 'file_asset://01a03bce-e704-7073-a083-94ec6362e53d', 1_100_000)
    await new Promise(resolve => setTimeout(resolve, 15))
    expect(refreshSpy).not.toHaveBeenCalled()

    // Newer message with DIFFERENT avatar -> triggers single-flight refresh once (debounced).
    profileService.observeSelfMessageAvatarSnapshot(session, 'file_asset://01a2a0b5-0ebb-7a0f-a62d-f6a28ac22836', 1_200_000)
    profileService.observeSelfMessageAvatarSnapshot(session, 'file_asset://01a2a0b5-0ebb-7a0f-a62d-f6a28ac22836', 1_200_500)
    await new Promise(resolve => setTimeout(resolve, 15))
    expect(refreshSpy).toHaveBeenCalledTimes(1)
  })

  it('persists avatar_asset_ref in ArkmeLocalDatabase across restart and migrates legacy DBs without the column', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'arkme profile asset ref '))
    try {
      const stateStore = new ArkmeStateStore(dir)
      let db = new ArkmeLocalDatabase(dir, stateStore)
      await db.cacheProfile(11, makeProfile({
        avatarRef: 'arkme-profile-image-v1.versioned.sig',
        avatarAssetRef: 'file_asset://01a2a0b5-0ebb-7a0f-a62d-f6a28ac22836',
        avatarUrl: 'https://jotmo-userfiles.oss-cn-hangzhou.aliyuncs.com/new.jpg?x-oss-signature=sig',
      }))
      db.close()

      db = new ArkmeLocalDatabase(dir, stateStore)
      const restored = await db.cachedProfile(11)
      expect(restored.profile?.avatarAssetRef).toBe('file_asset://01a2a0b5-0ebb-7a0f-a62d-f6a28ac22836')
      db.close()

      // Verify column exists and survives reopening legacy table structure.
      const legacyDir = mkdtempSync(join(tmpdir(), 'arkme legacy profile db '))
      try {
        const legacyDbPath = join(legacyDir, 'cache.sqlite')
        const raw = new DatabaseSync(legacyDbPath)
        raw.exec(`CREATE TABLE user_profile_cache (
          user_id INTEGER PRIMARY KEY, display_name TEXT NOT NULL, nickname TEXT NOT NULL,
          avatar_ref TEXT NOT NULL, avatar_url TEXT, arkme_id TEXT NOT NULL,
          account_type INTEGER NOT NULL, created_at INTEGER NOT NULL,
          bind_apple INTEGER NOT NULL, bind_wechat INTEGER NOT NULL, bind_google INTEGER NOT NULL,
          phone_masked TEXT, email_masked TEXT, updated_at_millis INTEGER NOT NULL
        );`)
        raw.close()
        const migrated = new ArkmeLocalDatabase(legacyDir, new ArkmeStateStore(legacyDir))
        await migrated.cacheProfile(11, makeProfile({ avatarAssetRef: 'file_asset://migrated-asset-0001' }))
        expect((await migrated.cachedProfile(11)).profile?.avatarAssetRef).toBe('file_asset://migrated-asset-0001')
        migrated.close()
      } finally {
        rmSync(legacyDir, { recursive: true, force: true })
      }
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  it('sends stable cached sender_avatar_url hint on chat text sends without dynamic token pollution', async () => {
    const sentBodies: Record<string, unknown>[] = []
    const session = { userId: 11, accessToken: 't', refreshToken: 'r' }
    const cached: ArkmeUserProfileSnapshot = {
      profile: makeProfile({
        avatarRef: 'arkme-profile-image-v1.dynamic.sig',
        avatarAssetRef: 'file_asset://01a2a0b5-0ebb-7a0f-a62d-f6a28ac22836',
      }),
      revision: 1,
      cachedAtMillis: Date.now(),
    }
    const runtime = {
      config: { environment: 'prod', maxTextLength: 20_000, authBaseUrl: 'https://api.jiwo.cc' },
      requireSession: async () => session,
      stateStore: { uniqueCode: async () => 'secret-key', cachedProfile: async () => cached },
      authenticatedChatPost: async (path: string, body: Record<string, unknown>) => {
        if (path === '/api/v1/chats/records/send') {
          sentBodies.push(body)
          return { record_uid: body.record_uid, rel_uid: body.rel_uid, seq: 354 }
        }
        return {}
      },
    }
    const profileService = new ProfileService(runtime as never)
    const chatService = new ChatService(
      runtime as never,
      { openSourceRef: async () => ({ kind: 'private_chat', ownerRef: 'chat-1', userId: 11 }) } as never,
      profileService,
      {} as never,
      {} as never,
      {} as never,
      {} as never,
      {} as never,
      { scheduleChatSessionProjection: vi.fn() } as never,
    )

    await chatService.sendSourceText('opaque-source-ref', '早安', { recordUid: '11111111-1111-4111-8111-111111111111' })
    expect(sentBodies).toHaveLength(1)
    expect(sentBodies[0]!.sender_avatar_url).toBe('file_asset://01a2a0b5-0ebb-7a0f-a62d-f6a28ac22836')
  })
})
