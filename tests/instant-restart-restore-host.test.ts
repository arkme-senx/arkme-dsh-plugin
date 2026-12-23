import { randomBytes } from 'node:crypto'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import sharp from 'sharp'
import type { ArkmeSessionCredentials, ArkmeSessionStore } from '../src/keychain-store.js'
import { ArkmeLocalDatabase } from '../src/local-database.js'
import { createArkmeSdk } from '../src/sdk/index.js'
import { ConversationDirectoryService } from '../src/services/conversation-directory-service.js'
import type { ConversationDirectoryVisibilityService } from '../src/services/conversation-directory-visibility-service.js'
import { MediaService } from '../src/services/media-service.js'
import { ProfileService } from '../src/services/profile-service.js'
import { ServiceRuntime, type ArkmeServiceConfig, type StateStore } from '../src/services/service.js'
import type { SourceService } from '../src/services/source-service.js'
import { startArkmeStandaloneCore, type StandaloneCoreHandle } from '../src/standalone-core.js'
import { ArkmeStateStore } from '../src/state-store.js'
import type { TimelineCacheCommand, TimelineCachePort } from '../src/timeline-cache-port.js'
import { UnifiedTimelineCache } from '../src/unified-timeline-cache.js'
import type { ArkmeSourceItem, ArkmeSourceList } from '../src/types.js'

const TEST_CONFIG: ArkmeServiceConfig = {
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

function createMemorySessionStore(initial?: ArkmeSessionCredentials): ArkmeSessionStore {
  let current = initial ? { ...initial } : undefined
  return {
    async read() { return current },
    async write(creds) { current = { ...creds } },
    async delete() { current = undefined },
  }
}

function createInProcessTimelineCache(directory: string): TimelineCachePort {
  const store = new UnifiedTimelineCache(directory)
  let closed = false
  return {
    get isClosed() { return closed },
    supportsCombinedLocalRead: true,
    supportsBatchRefreshHints: true,
    async call<T>(command: TimelineCacheCommand): Promise<T> {
      switch (command.kind) {
        case 'reserve': return store.reserve() as T
        case 'read': return store.read(command.scope, command.request, command.anchorId, command.latest) as T
        case 'read-local': return store.readLocal(command.scope, command.request, command.anchorId, command.latest, command.sync) as T
        case 'sync': return store.sync(command.command) as T
        case 'deny-scope': return store.denyScope(command.scope, command.ticket, command.identity) as T
        case 'retire-windows': store.retireWindows(command.scope, command.ticket, command.generation); return undefined as T
        case 'confirm-access': return store.confirmAccess(command.scope, command.ticket) as T
        case 'invalidate-all': store.invalidateAll(); return undefined as T
        case 'invalidate': store.invalidate(command.scope, command.timelineItemKey, command.terminal, command.refreshOnly); return undefined as T
        case 'invalidate-source': store.invalidateSource(command.sourceKey, command.timelineItemKey, command.terminal, command.refreshOnly); return undefined as T
        case 'refresh-hints': store.batchRefreshHints(command.items); return undefined as T
        case 'write': {
          const access = { restored: false }
          const accepted = store.write(command.scope, command.request, command.page, command.options, access)
          const page = accepted && command.readBack ? store.read(command.scope, command.request) : undefined
          return (access.restored && command.readBack ? { restoredAccess: true, page } : accepted && command.readBack ? page : accepted) as T
        }
        case 'close': closed = true; store.close(); return undefined as T
      }
    },
    close() {
      if (closed) return
      closed = true
      store.close()
    },
  }
}

async function createLargePng(width = 512, height = 512): Promise<Uint8Array> {
  // High-entropy noise guarantees the source PNG comfortably exceeds the 24 KiB thumbnail threshold.
  const raw = randomBytes(width * height * 3)
  const png = await sharp(raw, { raw: { width, height, channels: 3 } }).png({ compressionLevel: 1 }).toBuffer()
  return Uint8Array.from(png)
}

describe('Desktop instant restart restore — Host cache, thumbnails, directory & bootstrap', () => {
  const cleanups: Array<() => Promise<void>> = []

  afterEach(async () => {
    while (cleanups.length > 0) {
      await cleanups.pop()!().catch(() => undefined)
    }
  })

  it('serves versioned profile avatars past 24h with 0 upstream downloads, generates 128px thumbnails, and honors Bot cacheOnly', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'arkme-instant-avatar-'))
    const stateStore = new ArkmeStateStore(dir)
    const db = new ArkmeLocalDatabase(dir, stateStore)
    cleanups.push(async () => {
      db.close()
      await stateStore.close()
      await rm(dir, { recursive: true, force: true })
    })

    const largePng = await createLargePng(384, 384)
    expect(largePng.byteLength).toBeGreaterThan(30_000)

    const sessions = createMemorySessionStore({ userId: 11, accessToken: 'tok', refreshToken: 'ref' })
    const fetchImpl = vi.fn(async () => { throw new Error('unexpected network call') }) as unknown as typeof fetch
    const runtime = new ServiceRuntime(TEST_CONFIG, sessions, db as unknown as StateStore, fetchImpl)
    cleanups.push(async () => { runtime.dispose() })

    const profile = new ProfileService(runtime)
    const versionedRef = await profile.sealProfileImageRef(
      11,
      88,
      'https://jotmo-userfiles-test.oss-cn-hangzhou.aliyuncs.com/avatar/u88.png?v=1&Signature=abc',
    )
    const versionlessRef = await profile.sealProfileImageRef(11, 89)
    const botRef = 'arkme-bot-image-v1.fixture-bot-1'

    // Seed rows written 72 hours ago (past the old 24h hard expiry cliff).
    const sql = (db as unknown as { database: import('node:sqlite').DatabaseSync }).database
    const seventyTwoHoursAgo = Date.now() - 72 * 60 * 60_000
    sql.prepare('INSERT INTO avatar_cache VALUES (?, ?, ?, ?, ?)').run(11, versionedRef, 'image/png', largePng, seventyTwoHoursAgo)
    sql.prepare('INSERT INTO avatar_cache VALUES (?, ?, ?, ?, ?)').run(11, versionlessRef, 'image/png', largePng, seventyTwoHoursAgo)
    sql.prepare('INSERT INTO avatar_cache VALUES (?, ?, ?, ?, ?)').run(11, botRef, 'image/png', largePng, seventyTwoHoursAgo)

    const media = new MediaService(runtime, profile, {} as never, { recordUid: () => '' })

    // 1. Versioned profile ref > 72h old hits cache with 0 network calls and returns 'cached' on warmAvatarImage.
    await expect(media.warmAvatarImage(versionedRef)).resolves.toBe('cached')
    expect(fetchImpl).not.toHaveBeenCalled()

    // 2. Thumbnail was lazily persisted and is drastically smaller than the original PNG.
    const thumb = await media.readImage(versionedRef, { cacheOnly: true, thumbnail: true })
    expect(thumb.bytes).toBeLessThan(largePng.byteLength)
    expect(thumb.bytes).toBeLessThanOrEqual(48 * 1024)

    // 3. Hot reads (after one-time thumbnail write) do NOT perform synchronous SQLite UPDATE
    //    (touched_at stays old until a subsequent write or close() flushes pending touches).
    sql.prepare('UPDATE avatar_cache SET touched_at=? WHERE user_id=? AND image_ref IN (?, ?)').run(
      seventyTwoHoursAgo,
      11,
      versionedRef,
      `thumb128:${versionedRef}`,
    )
    const hotThumb = await media.readImage(versionedRef, { cacheOnly: true, thumbnail: true })
    expect(hotThumb.bytes).toBe(thumb.bytes)
    const hotOriginal = await media.readImage(versionedRef, { cacheOnly: true })
    expect(hotOriginal.bytes).toBe(largePng.byteLength)
    const rowAfterHotRead = sql.prepare('SELECT touched_at FROM avatar_cache WHERE user_id=? AND image_ref=?').get(11, versionedRef) as { touched_at: number }
    const thumbAfterHotRead = sql.prepare('SELECT touched_at FROM avatar_cache WHERE user_id=? AND image_ref=?').get(11, `thumb128:${versionedRef}`) as { touched_at: number }
    expect(rowAfterHotRead.touched_at).toBe(seventyTwoHoursAgo)
    expect(thumbAfterHotRead.touched_at).toBe(seventyTwoHoursAgo)

    // 4. Legacy versionless profile ref still honors 24h write-time expiry.
    await expect(media.readImage(versionlessRef, { cacheOnly: true })).rejects.toMatchObject({ code: 'image-cache-miss' })

    // 5. Bot avatar supports cacheOnly + thumbnail and batch probe.
    const botThumb = await media.readImage(botRef, { cacheOnly: true, thumbnail: true })
    expect(botThumb.bytes).toBeLessThan(largePng.byteLength)

    const batch = await media.readCachedImagesBatch([versionedRef, botRef, versionlessRef, versionedRef], { thumbnail: true })
    expect(batch).toHaveLength(4)
    expect(batch[0]?.bytes).toBe(thumb.bytes)
    expect(batch[1]?.bytes).toBe(botThumb.bytes)
    expect(batch[2]).toBeNull()
    expect(batch[3]?.bytes).toBe(thumb.bytes)

    // 5b. Batch probe with tight maxBytes (< original PNG size) still lazily creates & returns thumbnail.
    sql.prepare('DELETE FROM avatar_cache WHERE user_id=? AND image_ref=?').run(11, `thumb128:${botRef}`)
    const freshMedia = new MediaService(runtime, profile, {} as never, { recordUid: () => '' })
    const tightBatch = await freshMedia.readCachedImagesBatch([botRef], { thumbnail: true, maxBytes: 48 * 1024 })
    expect(tightBatch[0]).not.toBeNull()
    expect(tightBatch[0]!.bytes).toBeLessThanOrEqual(48 * 1024)

    // 6. Deleting an avatar atomically deletes its cached thumb128 derivative too.
    await db.deleteAvatarCache(11, versionedRef)
    const remainingThumb = sql.prepare('SELECT image_ref FROM avatar_cache WHERE user_id=? AND image_ref=?').get(11, `thumb128:${versionedRef}`)
    expect(remainingThumb).toBeUndefined()
  })

  it('suppresses spurious directory-update avatarRefs broadcasts when warmAvatar reports cached', async () => {
    const emitted: ArkmeSourceList[] = []
    const item: ArkmeSourceItem = {
      sourceRef: 'ref-1',
      sourceKey: 'key-1',
      kind: 'private_chat',
      displayName: '同事 A',
      activeAtMillis: 100,
      unreadCount: 0,
      latestSequence: 1,
      avatarRef: 'arkme-profile-image-v1.cached',
    }
    const source = {
      listSources: vi.fn(async () => ({ directory: 'root' as const, items: [item], hasMore: false })),
      chatDirectorySourceKey: vi.fn(async () => 'key-1'),
      openSourceRef: vi.fn(async () => ({ userId: 1, ownerRef: '1' })),
      hydrateDirectoryPage: vi.fn(async (items: ArkmeSourceItem[]) => items),
      invalidateSourceListCache: vi.fn(),
      deleteChatSource: vi.fn(),
      pruneChatSourceCache: vi.fn(),
      setChatSource: vi.fn(),
    }
    const preferences = {
      query: vi.fn(async (refs: string[]) => ({ items: refs.map(entryRef => ({ entryKind: 'source' as const, entryRef, hidden: false })) })),
    }
    const runtime = {
      config: { environment: 'test' },
      requireSession: async () => ({ userId: 1 }),
      accountScopedSession: async () => ({ userId: 1 }),
      stateStore: {
        readDirectoryCache: async () => ({
          directory: 'root' as const,
          items: [item],
          hasMore: false,
          projection: { revision: 1, phase: 'cached' as const, cachedAtMillis: 10, bots: [], visibility: [] },
        }),
        writeDirectoryCache: vi.fn(async () => undefined),
      },
    }

    let warmOutcome: 'cached' | 'updated' = 'cached'
    const warmAvatar = vi.fn(async () => warmOutcome)
    const dirService = new ConversationDirectoryService(
      runtime as unknown as ServiceRuntime,
      source as unknown as SourceService,
      preferences as unknown as ConversationDirectoryVisibilityService,
      async () => ({ items: [] }),
      warmAvatar,
      page => { emitted.push(page) },
    )
    cleanups.push(async () => { dirService.reset() })

    // readCachedOnly restores locally without triggering any upstream source.listSources scan.
    const cachedOnly = await dirService.readCachedOnly()
    expect(cachedOnly?.items).toHaveLength(1)
    expect(source.listSources).not.toHaveBeenCalled()

    // Normal read triggers scan + warmAvatar; when warmAvatar returns 'cached', no avatarRefs broadcast is emitted.
    await dirService.read()
    await dirService.settled()
    expect(warmAvatar).toHaveBeenCalledWith('arkme-profile-image-v1.cached', expect.any(AbortSignal))
    expect(emitted.some(event => (event.projection?.avatarRefs?.length ?? 0) > 0)).toBe(false)

    // When an avatar is actually newly fetched ('updated'), projection.avatarRefs IS emitted.
    warmOutcome = 'updated'
    await dirService.read(true)
    await dirService.settled()
    expect(emitted.some(event => event.projection?.avatarRefs?.includes('arkme-profile-image-v1.cached'))).toBe(true)
  })

  it('restores conversation list + top-screen avatars across a cold restart on a brand-new loopback port with 0 upstream calls', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'arkme-restart-bootstrap-'))
    const stateDir = join(dir, 'state')
    let core1: StandaloneCoreHandle | undefined
    let core2: StandaloneCoreHandle | undefined
    cleanups.push(async () => {
      if (core1) await core1.close()
      if (core2) await core2.close()
      await rm(dir, { recursive: true, force: true })
    })

    // Seed persistent SQLite directory + avatar_cache as if from the previous app session.
    const stateStore = new ArkmeStateStore(stateDir)
    const db = new ArkmeLocalDatabase(stateDir, stateStore)
    await db.cacheProfile(11, {
      userId: 11,
      displayName: '测试用户',
      nickname: '测试用户',
      avatarRef: '',
      arkmeId: 'test_u11',
      accountType: 1,
      createdAt: 1000,
      bindings: { apple: false, wechat: false, google: false },
      contact: { phoneMasked: '138****8000' },
    })
    const runtimeSeed = new ServiceRuntime(
      TEST_CONFIG,
      createMemorySessionStore({ userId: 11, accessToken: 'a', refreshToken: 'r' }),
      db as unknown as StateStore,
      vi.fn() as unknown as typeof fetch,
    )
    const profileSeed = new ProfileService(runtimeSeed)
    const dmAvatarRef = await profileSeed.sealProfileImageRef(
      11,
      201,
      'https://jotmo-userfiles-test.oss-cn-hangzhou.aliyuncs.com/avatar/dm201.png?v=1&Signature=old',
    )
    const groupSlotRef = await profileSeed.sealProfileImageRef(
      11,
      202,
      'https://jotmo-userfiles-test.oss-cn-hangzhou.aliyuncs.com/avatar/g202.png?v=1&Signature=old',
    )
    const { SourceService: SourceServiceCtor } = await import('../src/services/source-service.js')
    const sourceSeed = new SourceServiceCtor(runtimeSeed, profileSeed)
    const dmSourceRef = await sourceSeed.sealSourceRef(11, 'private_chat', 'dm-201', '张三')
    const groupSourceRef = await sourceSeed.sealSourceRef(11, 'group_chat', 'grp-301', '核心群')
    const lockedSourceRef = await sourceSeed.sealSourceRef(11, 'private_chat', 'dm-locked', '私密会话')
    const restrictedSourceRef = await sourceSeed.sealSourceRef(11, 'group_chat', 'grp-restricted', '已被踢出的群')

    const largePng = await createLargePng(256, 256)
    await db.writeAvatarCache(11, dmAvatarRef, { mediaType: 'image/png', bytes: largePng.byteLength, data: largePng })
    await db.writeAvatarCache(11, groupSlotRef, { mediaType: 'image/png', bytes: largePng.byteLength, data: largePng })
    // Seed a revoked chat in timeline SQLite so bootstrap MUST withhold it via directoryAccess.
    const timelineSeed = new UnifiedTimelineCache(join(stateDir, 'files', 'timeline'))
    timelineSeed.denyScope('test:11:chat:grp-restricted', undefined, { account: 'test:11', sourceKey: 'chat:grp-restricted' })
    timelineSeed.close()
    await db.writeDirectoryCache(11, {
      directory: 'root',
      hasMore: false,
      items: [
        {
          sourceRef: dmSourceRef,
          sourceKey: 'chat:dm-201',
          kind: 'private_chat',
          displayName: '张三',
          avatarRef: dmAvatarRef,
          activeAtMillis: 2_000,
          unreadCount: 2,
          latestPreview: '上次退出的消息',
          isPinned: true,
        },
        {
          sourceRef: groupSourceRef,
          sourceKey: 'chat:grp-301',
          kind: 'group_chat',
          displayName: '核心群',
          avatarRefs: [groupSlotRef],
          groupAvatar: { memberCount: 3, strategy: 'members', computedAtMillis: 1_000, slots: [{ avatarRef: groupSlotRef }] },
          activeAtMillis: 1_500,
          unreadCount: 0,
          latestPreview: '群里讨论完了',
        },
        {
          sourceRef: lockedSourceRef,
          sourceKey: 'chat:dm-locked',
          kind: 'private_chat',
          displayName: '私密会话',
          activeAtMillis: 1_800,
          unreadCount: 1,
          privacyLocked: true,
          latestPreview: '绝不能泄露的敏感内容',
        },
        {
          sourceRef: restrictedSourceRef,
          sourceKey: 'chat:grp-restricted',
          kind: 'group_chat',
          displayName: '已被踢出的群',
          activeAtMillis: 1_900,
          unreadCount: 5,
          latestPreview: '已撤权群消息绝不能露出',
        },
      ],
      projection: {
        revision: 9,
        phase: 'complete',
        cachedAtMillis: Date.now() - 60_000,
        bots: [],
        visibility: [],
      },
    })
    runtimeSeed.dispose()
    db.close()
    await stateStore.close()

    // Start Core #1 and then Core #2 on a DIFFERENT ephemeral port, blocking all upstream network calls.
    const offlineFetch = vi.fn(async () => { throw new Error('offline during cold restart') }) as unknown as typeof fetch
    const session = { userId: 11, accessToken: 'a', refreshToken: 'r' }
    core1 = await startArkmeStandaloneCore({
      environment: 'test',
      dshHome: dir,
      stateDirectory: stateDir,
      sessionStore: createMemorySessionStore(session),
      pendingSessionStore: createMemorySessionStore(),
      fetchImpl: offlineFetch,
      createTimelineCache: createInProcessTimelineCache,
    })
    const port1 = core1.port
    await core1.close()
    core1 = undefined

    core2 = await startArkmeStandaloneCore({
      environment: 'test',
      dshHome: dir,
      stateDirectory: stateDir,
      sessionStore: createMemorySessionStore(session),
      pendingSessionStore: createMemorySessionStore(),
      fetchImpl: offlineFetch,
      createTimelineCache: createInProcessTimelineCache,
    })
    expect(core2.port).not.toBe(port1)

    const baseUrl = core2.url.replace(/\/+$/, '')

    // 1. HTML includes zero-PII early prefetch script and leaks zero user data.
    const html = await fetch(`${baseUrl}/`).then(r => r.text())
    expect(html).toContain('/arkme-standalone/bootstrap')
    expect(html).not.toContain('上次退出的消息')
    expect(html).not.toContain('绝不能泄露的敏感内容')

    // 2. Method, CSRF header, Sec-Fetch-Site & Origin enforcement on /arkme-standalone/bootstrap.
    expect((await fetch(`${baseUrl}/arkme-standalone/bootstrap`, { method: 'POST', headers: { 'x-arkme-bootstrap': '1' } })).status).toBe(405)
    expect((await fetch(`${baseUrl}/arkme-standalone/bootstrap`)).status).toBe(403)
    expect((await fetch(`${baseUrl}/arkme-standalone/bootstrap`, { headers: { 'x-arkme-bootstrap': '1', 'sec-fetch-site': 'cross-site' } })).status).toBe(403)
    expect((await fetch(`${baseUrl}/arkme-standalone/bootstrap`, { headers: { 'x-arkme-bootstrap': '1', origin: 'https://evil.example' } })).status).toBe(403)

    // 3. Single bootstrap request returns auth + full restored directory (with locked preview stripped & restricted source withheld!) + top-screen avatar thumbnails.
    const bootRes = await fetch(`${baseUrl}/arkme-standalone/bootstrap`, {
      headers: { origin: baseUrl, 'x-arkme-bootstrap': '1', 'sec-fetch-site': 'same-origin' },
    })
    expect(bootRes.status).toBe(200)
    expect(bootRes.headers.get('cache-control')).toBe('no-store')
    const bootJson = await bootRes.json() as {
      ok: boolean
      result: {
        schemaVersion: number
        providerInstanceId: string
        auth: { status: string; userId?: number }
        directory?: ArkmeSourceList
        avatars?: Record<string, { mediaType: string; bytes: number; dataBase64: string }>
        timings: { prewarmed: boolean; buildMs: number }
      }
    }
    expect(bootJson.ok).toBe(true)
    expect(bootJson.result.schemaVersion).toBe(1)
    expect(bootJson.result.providerInstanceId).toBeTruthy()
    expect(bootJson.result.auth).toMatchObject({ status: 'authenticated', userId: 11 })
    expect(bootJson.result.timings.prewarmed).toBe(true)
    expect(bootJson.result.directory?.items.map(i => i.displayName).sort()).toEqual(['张三', '核心群', '私密会话'].sort())
    const lockedItem = bootJson.result.directory?.items.find(i => i.displayName === '私密会话')
    expect(lockedItem?.latestPreview).toBeUndefined()
    expect(bootJson.result.avatars?.[dmAvatarRef]).toBeDefined()
    expect(bootJson.result.avatars?.[groupSlotRef]).toBeDefined()
    expect(bootJson.result.avatars![dmAvatarRef]!.bytes).toBeLessThan(largePng.byteLength)

    // 4. Web multi-tenant mode never exposes /arkme-standalone/bootstrap (404).
    const webCore = await startArkmeStandaloneCore({
      environment: 'test',
      dshHome: dir,
      stateDirectory: join(dir, 'web-state'),
      webMode: true,
      fetchImpl: offlineFetch,
    })
    cleanups.push(async () => { await webCore.close() })
    expect((await fetch(`${webCore.url.replace(/\/+$/, '')}/arkme-standalone/bootstrap`)).status).toBe(404)

    // 5. Unauthenticated desktop bootstrap omits directory and avatars.
    const loggedOutCore = await startArkmeStandaloneCore({
      environment: 'test',
      dshHome: dir,
      stateDirectory: join(dir, 'logged-out-state'),
      sessionStore: createMemorySessionStore(),
      pendingSessionStore: createMemorySessionStore(),
      fetchImpl: offlineFetch,
    })
    cleanups.push(async () => { await loggedOutCore.close() })
    const loggedOutJson = await fetch(`${loggedOutCore.url.replace(/\/+$/, '')}/arkme-standalone/bootstrap`, {
      headers: { 'x-arkme-bootstrap': '1' },
    }).then(r => r.json()) as {
      ok: boolean
      result: { auth: { status: string }; directory?: unknown; avatars?: unknown }
    }
    expect(loggedOutJson.ok).toBe(true)
    expect(loggedOutJson.result.auth.status).toBe('logged-out')
    expect(loggedOutJson.result.directory).toBeUndefined()
    expect(loggedOutJson.result.avatars).toBeUndefined()

    // 6. Logout invalidates boot prewarm and never leaks the prior account's directory or avatars.
    const switchCore = await startArkmeStandaloneCore({
      environment: 'test',
      dshHome: dir,
      stateDirectory: stateDir,
      sessionStore: createMemorySessionStore(session),
      pendingSessionStore: createMemorySessionStore(),
      fetchImpl: offlineFetch,
      createTimelineCache: createInProcessTimelineCache,
    })
    cleanups.push(async () => { await switchCore.close() })
    const switchBase = switchCore.url.replace(/\/+$/, '')
    const logoutRes = await fetch(`${switchBase}/arkme-self/api`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', origin: switchBase },
      body: JSON.stringify({ operation: 'auth.logout', params: {} }),
    })
    expect(logoutRes.status).toBe(200)
    const afterLogoutJson = await fetch(`${switchBase}/arkme-standalone/bootstrap`, {
      headers: { origin: switchBase, 'x-arkme-bootstrap': '1' },
    }).then(r => r.json()) as {
      ok: boolean
      result: { auth: { status: string }; directory?: unknown; avatars?: unknown; timings: { prewarmed: boolean } }
    }
    expect(afterLogoutJson.ok).toBe(true)
    expect(afterLogoutJson.result.auth.status).toBe('logged-out')
    expect(afterLogoutJson.result.directory).toBeUndefined()
    expect(afterLogoutJson.result.avatars).toBeUndefined()
    expect(afterLogoutJson.result.timings.prewarmed).toBe(false)
  })

  it('exposes SDK readCachedImages with capability discovery and fails clearly on older Providers', async () => {
    const ok = (value: unknown) => new Response(JSON.stringify({ ok: true, value }))
    const fetchImpl = vi.fn(async (_url: unknown, init?: RequestInit) => {
      const req = JSON.parse(String(init?.body))
      if (req.operation === 'provider.capabilities') {
        return ok({ contractVersion: 1, features: { imageCacheRead: true, imageCacheBatch: true } })
      }
      expect(req.operation).toBe('image.cache.batch')
      expect(req.params).toEqual({ imageRefs: ['ref-a', 'ref-b'], thumbnail: true })
      return ok([{ mediaType: 'image/webp', bytes: 4, dataBase64: 'AAAA' }, null])
    })
    const sdk = createArkmeSdk({ fetchImpl })
    const result = await sdk.readCachedImages(['ref-a', 'ref-b'], { thumbnail: true })
    expect(result).toEqual([{ mediaType: 'image/webp', bytes: 4, dataBase64: 'AAAA' }, undefined])

    const oldSdk = createArkmeSdk({ fetchImpl: async () => ok({ contractVersion: 1, features: { imageCacheRead: true } }) })
    await expect(oldSdk.readCachedImages(['ref-a'])).rejects.toThrow('不支持批量本地头像探测')
  })
})
