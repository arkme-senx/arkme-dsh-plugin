import { createHmac } from 'node:crypto'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { ArkmeLocalDatabase } from '../../src/local-database.js'
import { MediaService } from '../../src/services/media-service.js'
import { ServiceRuntime, type ArkmeServiceConfig } from '../../src/services/service.js'
import { UnifiedChatTimelineService } from '../../src/services/unified-chat-timeline-service.js'
import { UnifiedTimelineCache } from '../../src/unified-timeline-cache.js'
import { CHAT_TIMELINE_SOURCES } from '../../src/unified-chat-timeline.js'
import type { ArkmeTimelinePage } from '../../src/types.js'

const pngBytes = Buffer.from('89504e470d0a1a0a0000000d49484452', 'hex')
const webpBytes = Buffer.from('524946460400000057454250', 'hex')
const tempDirs: string[] = []
const dbs: ArkmeLocalDatabase[] = []

afterEach(() => {
  vi.restoreAllMocks()
  for (const db of dbs.splice(0)) {
    try { db.close() } catch { /* Already closed inside test. */ }
  }
  for (const dir of tempDirs.splice(0)) rmSync(dir, { recursive: true, force: true })
})

function createTempDir(): string {
  const dir = mkdtempSync(join(tmpdir(), 'arkme-media-ref-recovery-'))
  tempDirs.push(dir)
  return dir
}

async function flushRecovery(media: MediaService): Promise<void> {
  await media.flushPendingMediaRefRecovery()
}

function createPersistentFixture(options: {
  dir: string
  environment?: 'test' | 'prod'
  userId?: number
  fetchImpl: typeof fetch
}) {
  const db = new ArkmeLocalDatabase(options.dir, {
    uniqueCode: async () => 'test-unique-code',
  } as never)
  dbs.push(db)
  let activeUserId = options.userId ?? 11
  const sessions = {
    read: async () => ({ userId: activeUserId, accessToken: 'tok', refreshToken: 'ref' }),
    write: async () => {},
    delete: async () => {},
  }
  const runtime = new ServiceRuntime(
    {
      environment: options.environment ?? 'prod',
      recordBaseUrl: 'https://record.example',
      chatBaseUrl: 'https://chat.example',
      authBaseUrl: 'https://auth.example',
      requestTimeoutMs: 2_000,
    } as ArkmeServiceConfig,
    sessions,
    db,
    options.fetchImpl,
  )
  const media = new MediaService(runtime, {} as never, {} as never, {
    recordUid: raw => {
      const value = raw as Record<string, unknown>
      return typeof value.record_uid === 'string' ? value.record_uid : ''
    },
  })
  return {
    db,
    media,
    runtime,
    setUserId: (next: number) => { activeUserId = next },
  }
}

describe('MediaService persistent mediaRef recovery across restarts and cache eviction', () => {
  it('recovers chat mediaRef, thumbnailRef, originalRef, and videoVariants after Host restart with one coalesced refresh', async () => {
    const dir = createTempDir()
    const freshOrig = 'https://jotmo-userfiles.oss-cn-hangzhou.aliyuncs.com/orig-fresh.png?x-oss-date=20990101T000000Z&x-oss-expires=600&x-oss-signature=new'
    const freshThumb = 'https://jotmo-userfiles.oss-cn-hangzhou.aliyuncs.com/thumb-fresh.webp?x-oss-date=20990101T000000Z&x-oss-expires=600&x-oss-signature=new'
    let refreshCalls = 0
    const fetchImpl = vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input)
      if (url === 'https://chat.example/api/v1/chats/records/media-display') {
        refreshCalls += 1
        return new Response(JSON.stringify({
          code: 200,
          data: {
            chat_session_uid: 'chat-1',
            record_uid: 'rec-1',
            media_display_items: [
              { file_asset_uid: 'asset-orig', file_name: 'photo.png', mime_type: 'image/png', file_kind: 1, size: pngBytes.length, download_url: freshOrig },
              { file_asset_uid: 'asset-thumb', preview_for_attachment_uid: 'pa-1', file_name: 'preview.webp', mime_type: 'image/webp', file_kind: 1, size: webpBytes.length, download_url: freshThumb },
            ],
          },
        }), { status: 200, headers: { 'content-type': 'application/json' } })
      }
      if (url === freshOrig) return new Response(pngBytes, { status: 200, headers: { 'content-type': 'image/png' } })
      if (url === freshThumb) return new Response(webpBytes, { status: 200, headers: { 'content-type': 'image/webp' } })
      return new Response('expired', { status: 403 })
    }) as typeof fetch

    const beforeRestart = createPersistentFixture({ dir, fetchImpl })
    const raw = {
      media_display_items: [
        { file_asset_uid: 'asset-orig', file_name: 'photo.png', mime_type: 'image/png', file_kind: 1, size: pngBytes.length, download_url: 'https://jotmo-userfiles.oss-cn-hangzhou.aliyuncs.com/orig-old.png?Expires=100&Signature=old' },
        { file_asset_uid: 'asset-thumb', preview_for_attachment_uid: 'pa-1', file_name: 'preview.webp', mime_type: 'image/webp', file_kind: 1, size: webpBytes.length, download_url: 'https://jotmo-userfiles.oss-cn-hangzhou.aliyuncs.com/thumb-old.webp?Expires=100&Signature=old' },
      ],
      record: {
        payload: {
          content_payload: {
            media_refs: [{
              file_asset_uid: 'asset-orig',
              file_name: 'photo.png',
              upload: { attachment_uid: 'pa-1', generation: 1, state: 'ready', kind: 1, size: pngBytes.length, width: 640, height: 480, preview_asset_uid: 'asset-thumb' },
            }],
          },
        },
      },
    }
    const block = beforeRestart.media.richContentBlocks(raw, 11, [], undefined, {
      kind: 'chat',
      chatSessionUid: 'chat-1',
      recordUid: 'rec-1',
      recordOwnerUserId: 99,
      relationUid: 'rel-1',
    })[0]!
    expect(block.thumbnailRef).toBeDefined()
    expect(block.originalRef).toBeDefined()
    await flushRecovery(beforeRestart.media)
    beforeRestart.media.dispose()
    beforeRestart.db.close()

    // Simulate a fresh Host process after restart with empty RAM maps.
    const afterRestart = createPersistentFixture({ dir, fetchImpl })
    const [thumbRes, mediaRes, origRes] = await Promise.all([
      afterRestart.media.fetchMedia(block.thumbnailRef!),
      afterRestart.media.fetchMedia(block.mediaRef),
      afterRestart.media.fetchMedia(block.originalRef!, undefined, undefined, true),
    ])
    expect(refreshCalls).toBe(1)
    expect(Buffer.from(await thumbRes.response.arrayBuffer())).toEqual(webpBytes)
    expect(Buffer.from(await mediaRes.response.arrayBuffer())).toEqual(pngBytes)
    expect(Buffer.from(await origRes.response.arrayBuffer())).toEqual(pngBytes)
    expect(origRes.descriptor.purpose).toBe('original')
  })

  it('recovers personal record refs after restart and fails closed when privacy-locked (content_access_state=2)', async () => {
    const dir = createTempDir()
    const freshUrl = 'https://jotmo-userfiles.oss-cn-hangzhou.aliyuncs.com/self-fresh.png?Expires=4102444800&Signature=new'
    let locked = false
    const fetchImpl = vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input)
      if (url === 'https://record.example/api/v1/records/media/batch-list') {
        return new Response(JSON.stringify({
          code: 0,
          data: {
            items: [{
              record_uid: 'self-rec-1',
              content_access_state: locked ? 2 : 1,
              items: [{ file_asset_uid: 'self-asset-1', file_name: 'note.png', mime_type: 'image/png', file_kind: 1, size: pngBytes.length, download_url: freshUrl }],
            }],
          },
        }), { status: 200, headers: { 'content-type': 'application/json' } })
      }
      if (url === freshUrl) return new Response(pngBytes, { status: 200, headers: { 'content-type': 'image/png' } })
      return new Response('expired', { status: 403 })
    }) as typeof fetch

    const beforeRestart = createPersistentFixture({ dir, fetchImpl })
    const block = beforeRestart.media.richContentBlocks({
      record_uid: 'self-rec-1',
      media_display_items: [{
        file_asset_uid: 'self-asset-1',
        file_name: 'note.png',
        mime_type: 'image/png',
        file_kind: 1,
        size: pngBytes.length,
        download_url: 'https://jotmo-userfiles.oss-cn-hangzhou.aliyuncs.com/self-old.png?Expires=100&Signature=old',
      }],
    }, 11)[0]!
    await flushRecovery(beforeRestart.media)
    beforeRestart.media.dispose()
    beforeRestart.db.close()

    const afterRestart = createPersistentFixture({ dir, fetchImpl })
    const res = await afterRestart.media.fetchMedia(block.mediaRef)
    expect(Buffer.from(await res.response.arrayBuffer())).toEqual(pngBytes)

    // After another restart with privacy lock enabled, recovery must fail closed with 404.
    afterRestart.media.dispose()
    afterRestart.db.close()
    locked = true
    const afterLock = createPersistentFixture({ dir, fetchImpl })
    await expect(afterLock.media.fetchMedia(block.mediaRef)).rejects.toMatchObject({ code: 'media-ref-invalid', httpStatus: 404 })
  })

  it('isolates persisted mediaRef recovery by environment and userId', async () => {
    const dir = createTempDir()
    const fetchImpl = vi.fn(async () => new Response('unexpected', { status: 500 })) as typeof fetch
    const first = createPersistentFixture({ dir, environment: 'prod', userId: 11, fetchImpl })
    const block = first.media.richContentBlocks({
      record_uid: 'rec-iso',
      media_display_items: [{
        file_asset_uid: 'asset-iso',
        file_name: 'a.png',
        mime_type: 'image/png',
        file_kind: 1,
        size: pngBytes.length,
        download_url: 'https://jotmo-userfiles.oss-cn-hangzhou.aliyuncs.com/a.png?Expires=100&Signature=old',
      }],
    }, 11)[0]!
    await flushRecovery(first.media)
    first.media.dispose()
    first.db.close()

    const otherUser = createPersistentFixture({ dir, environment: 'prod', userId: 22, fetchImpl })
    await expect(otherUser.media.fetchMedia(block.mediaRef)).rejects.toMatchObject({ code: 'media-ref-invalid', httpStatus: 404 })
    otherUser.media.dispose()
    otherUser.db.close()

    const otherEnv = createPersistentFixture({ dir, environment: 'test', userId: 11, fetchImpl })
    await expect(otherEnv.media.fetchMedia(block.mediaRef)).rejects.toMatchObject({ code: 'media-ref-invalid', httpStatus: 404 })
    expect(fetchImpl).not.toHaveBeenCalled()
  })

  it('keeps transient refresh failures retryable without erasing SQLite recovery, and allows subsequent retry to succeed', async () => {
    const dir = createTempDir()
    const freshUrl = 'https://jotmo-userfiles.oss-cn-hangzhou.aliyuncs.com/retry-fresh.png?Expires=4102444800&Signature=new'
    let failUpstream = true
    const fetchImpl = vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input)
      if (url === 'https://chat.example/api/v1/chats/records/media-display') {
        if (failUpstream) return new Response(JSON.stringify({ code: 502, msg: 'upstream busy' }), { status: 502, headers: { 'content-type': 'application/json' } })
        return new Response(JSON.stringify({
          code: 200,
          data: {
            chat_session_uid: 'chat-retry',
            record_uid: 'rec-retry',
            media_display_items: [
              { file_asset_uid: 'asset-retry', file_name: 'retry.png', mime_type: 'image/png', file_kind: 1, size: pngBytes.length, download_url: freshUrl },
            ],
          },
        }), { status: 200, headers: { 'content-type': 'application/json' } })
      }
      if (url === freshUrl) return new Response(pngBytes, { status: 200, headers: { 'content-type': 'image/png' } })
      return new Response('expired', { status: 403 })
    }) as typeof fetch

    const beforeRestart = createPersistentFixture({ dir, fetchImpl })
    const block = beforeRestart.media.richContentBlocks({
      media_display_items: [{
        file_asset_uid: 'asset-retry',
        file_name: 'retry.png',
        mime_type: 'image/png',
        file_kind: 1,
        size: pngBytes.length,
        download_url: 'https://jotmo-userfiles.oss-cn-hangzhou.aliyuncs.com/retry-old.png?Expires=100&Signature=old',
      }],
    }, 11, [], undefined, {
      kind: 'chat',
      chatSessionUid: 'chat-retry',
      recordUid: 'rec-retry',
      recordOwnerUserId: 99,
      relationUid: 'rel-retry',
    })[0]!
    await flushRecovery(beforeRestart.media)
    beforeRestart.media.dispose()
    beforeRestart.db.close()

    const afterRestart = createPersistentFixture({ dir, fetchImpl })
    await expect(afterRestart.media.fetchMedia(block.mediaRef)).rejects.toMatchObject({
      code: 'media-fetch-failed',
      retryable: true,
      httpStatus: 502,
    })

    // Once upstream recovers, retrying the exact same mediaRef succeeds.
    failUpstream = false
    const recovered = await afterRestart.media.fetchMedia(block.mediaRef)
    expect(Buffer.from(await recovered.response.arrayBuffer())).toEqual(pngBytes)
  }, 15_000)

  it('prevents background sync projection from evicting active foreground mediaRefs while still persisting background refs', async () => {
    const dir = createTempDir()
    const freshFg = 'https://jotmo-userfiles.oss-cn-hangzhou.aliyuncs.com/fg.png?x-oss-date=20990101T000000Z&x-oss-expires=600&x-oss-signature=fg'
    const freshBg = 'https://jotmo-userfiles.oss-cn-hangzhou.aliyuncs.com/bg-last.png?x-oss-date=20990101T000000Z&x-oss-expires=600&x-oss-signature=bg'
    let refreshCalls = 0
    const fetchImpl = vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input)
      if (url === 'https://chat.example/api/v1/chats/records/media-display') {
        refreshCalls += 1
        return new Response(JSON.stringify({
          code: 200,
          data: {
            chat_session_uid: 'chat-bg',
            record_uid: 'rec-bg-4199',
            media_display_items: [
              { file_asset_uid: 'asset-bg-4199', file_name: 'bg.png', mime_type: 'image/png', file_kind: 1, size: pngBytes.length, download_url: freshBg },
            ],
          },
        }), { status: 200, headers: { 'content-type': 'application/json' } })
      }
      if (url === freshFg || url === freshBg) return new Response(pngBytes, { status: 200, headers: { 'content-type': 'image/png' } })
      return new Response('not found', { status: 404 })
    }) as typeof fetch

    const fixture = createPersistentFixture({ dir, fetchImpl })
    const fgBlock = fixture.media.richContentBlocks({
      media_display_items: [{
        file_asset_uid: 'asset-fg',
        file_name: 'fg.png',
        mime_type: 'image/png',
        file_kind: 1,
        size: pngBytes.length,
        download_url: freshFg,
      }],
    }, 11, [], undefined, {
      kind: 'chat',
      chatSessionUid: 'chat-fg',
      recordUid: 'rec-fg',
      recordOwnerUserId: 99,
      relationUid: 'rel-fg',
    })[0]!

    let lastBgBlock = fgBlock
    for (let i = 0; i < 4_200; i += 1) {
      lastBgBlock = fixture.media.richContentBlocks({
        media_display_items: [{
          file_asset_uid: `asset-bg-${String(i)}`,
          file_name: 'bg.png',
          mime_type: 'image/png',
          file_kind: 1,
          size: pngBytes.length,
          download_url: `https://jotmo-userfiles.oss-cn-hangzhou.aliyuncs.com/bg-${String(i)}.png?Expires=100&Signature=old`,
        }],
      }, 11, [], undefined, {
        kind: 'chat',
        chatSessionUid: 'chat-bg',
        recordUid: `rec-bg-${String(i)}`,
        recordOwnerUserId: 99,
        relationUid: `rel-bg-${String(i)}`,
      }, { background: true })[0]!
    }
    await flushRecovery(fixture.media)

    // Foreground image must still be hot in RAM (0 refresh calls needed).
    const fgRes = await fixture.media.fetchMedia(fgBlock.mediaRef)
    expect(Buffer.from(await fgRes.response.arrayBuffer())).toEqual(pngBytes)
    expect(refreshCalls).toBe(0)

    // Overflowing background-projected image must still recover cleanly via media_ref_recovery.
    const bgRes = await fixture.media.fetchMedia(lastBgBlock.mediaRef)
    expect(Buffer.from(await bgRes.response.arrayBuffer())).toEqual(pngBytes)
    expect(refreshCalls).toBe(1)

    // After restart, both fgBlock AND background ref must survive (no silent queue drop).
    fixture.media.dispose()
    fixture.db.close()
    const afterRestart = createPersistentFixture({ dir, fetchImpl })
    expect(await afterRestart.db.readMediaRefRecovery('prod', 11, fgBlock.mediaRef)).toBeDefined()
    expect(await afterRestart.db.readMediaRefRecovery('prod', 11, lastBgBlock.mediaRef)).toBeDefined()
  })

  it('self-heals legacy pre-fix SQLite cached pages on cacheOnly read and marks unrecoverable legacy/delegation pages stale', async () => {
    const dir = createTempDir()
    const freshUrl = 'https://jotmo-userfiles.oss-cn-hangzhou.aliyuncs.com/legacy-fresh.png?Expires=4102444800&Signature=new'
    const fetchImpl = vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input)
      if (url === 'https://chat.example/api/v1/chats/records/media-display') {
        return new Response(JSON.stringify({
          code: 200,
          data: {
            chat_session_uid: 'chat-legacy',
            record_uid: 'rec-legacy',
            media_display_items: [
              { file_asset_uid: 'asset-legacy', file_name: 'old.png', mime_type: 'image/png', file_kind: 1, size: pngBytes.length, download_url: freshUrl },
            ],
          },
        }), { status: 200, headers: { 'content-type': 'application/json' } })
      }
      if (url === freshUrl) return new Response(pngBytes, { status: 200, headers: { 'content-type': 'image/png' } })
      return new Response('not found', { status: 404 })
    }) as typeof fetch

    const fixture = createPersistentFixture({ dir, fetchImpl })
    const legacyMediaRef = 'arkme-media-v1.11111111-1111-4111-8111-111111111111'
    const legacyThumbRef = 'arkme-media-v1.22222222-2222-4222-8222-222222222222'
    const legacyItem = {
      itemUid: 'rec-legacy',
      timelineEventId: 'evt-legacy',
      timelineOrderTie: 'rel-legacy',
      recordOwnerUserId: 99,
      excerptSource: {
        kind: 'record' as const,
        record_uid: 'rec-legacy',
        owner_user_id: 99,
        chat_session_uid: 'chat-legacy',
        relation_uid: 'rel-legacy',
      },
      title: '',
      textContent: '',
      sendAtMillis: 1_700_000_000_000,
      status: 1,
      contentBlocks: [{
        kind: 'image' as const,
        mediaRef: legacyMediaRef,
        thumbnailRef: legacyThumbRef,
        fileAssetUid: 'asset-legacy',
        fileName: 'old.png',
        mimeType: 'image/png',
        size: pngBytes.length,
        sortOrder: 0,
      }],
    }
    const legacyPage: ArkmeTimelinePage = {
      source: { sourceRef: 'src-1', sourceKey: 'private_chat:chat-legacy', kind: 'private_chat', displayName: 'Peer' } as never,
      items: [legacyItem],
      hasMore: false,
      unified: {
        protocolVersion: 2,
        events: [{
          eventId: 'evt-legacy',
          source: 'messages',
          occurredAtMillis: 1_700_000_000_000,
          orderTie: 'rel-legacy',
          contentStatus: 'available',
          kind: 'message',
          item: legacyItem,
        }],
        sources: CHAT_TIMELINE_SOURCES.map(source => ({ source, status: 'ready', itemCount: source === 'messages' ? 1 : 0 })),
        complete: true,
        windowTokens: ['tok-1'],
        olderHasMore: false,
        newerHasMore: false,
        hasMore: false,
      },
    }

    const result = await fixture.media.ensureTimelinePageMediaRecoverable(11, legacyPage, {
      chatSessionUid: 'chat-legacy',
      isDelegation: false,
    })
    // Dead legacy thumbnailRef is omitted on the returned copy (no 404 flash), while stale signal remains true to upgrade SQLite when online.
    expect(result.hasUnrecoverable).toBe(true)
    expect(result.page.items[0]!.contentBlocks![0]!.thumbnailRef).toBeUndefined()
    expect(result.page.items[0]!.contentBlocks![0]!.mediaRef).toBe(legacyMediaRef)
    // Legacy mediaRef is now immediately fetchable via synthesized refreshTarget!
    const fetched = await fixture.media.fetchMedia(legacyMediaRef)
    expect(Buffer.from(await fetched.response.arrayBuffer())).toEqual(pngBytes)

    // Delegation page with dead sourceBound refs must NOT synthesize and must report hasUnrecoverable=true.
    const delegationCheck = await fixture.media.ensureTimelinePageMediaRecoverable(11, {
      ...legacyPage,
      items: [{
        ...legacyItem,
        contentBlocks: [{ ...legacyItem.contentBlocks[0]!, mediaRef: 'arkme-media-v1.33333333-3333-4333-8333-333333333333', thumbnailRef: undefined }],
      }],
      unified: {
        ...legacyPage.unified!,
        events: [{
          ...legacyPage.unified!.events[0]!,
          kind: 'message',
          item: {
            ...legacyItem,
            contentBlocks: [{ ...legacyItem.contentBlocks[0]!, mediaRef: 'arkme-media-v1.33333333-3333-4333-8333-333333333333', thumbnailRef: undefined }],
          },
        }],
      },
    }, { chatSessionUid: 'chat-legacy', isDelegation: true })
    expect(delegationCheck.hasUnrecoverable).toBe(true)

    // End-to-end UnifiedChatTimelineService.read(cacheOnly: true) marks unrecoverable pages stale so adjacent pagination refreshes from remote,
    // while keeping fully-recoverable pages non-stale (instant local hit).
    const cacheDir = join(dir, 'timeline')
    const cache = new UnifiedTimelineCache(cacheDir)
    const scope = JSON.stringify(['prod', 11, 'chat-legacy'])
    const requestKey = createHmac('sha256', 'test-unique-code')
      .update('projection:8\0')
      .update(JSON.stringify({ mode: 'initial', cacheOnly: undefined, limit: 40, optimisticDelegationPreview: undefined, anchorId: undefined }))
      .digest('hex')
    cache.write(scope, requestKey, {
      ...legacyPage,
      items: [{
        ...legacyItem,
        contentBlocks: [{ ...legacyItem.contentBlocks[0]!, mediaRef: 'arkme-media-v1.44444444-4444-4444-8444-444444444444', fileAssetUid: undefined, thumbnailRef: undefined }],
      }],
      unified: {
        ...legacyPage.unified!,
        events: [{
          ...legacyPage.unified!.events[0]!,
          kind: 'message',
          item: {
            ...legacyItem,
            contentBlocks: [{ ...legacyItem.contentBlocks[0]!, mediaRef: 'arkme-media-v1.44444444-4444-4444-8444-444444444444', fileAssetUid: undefined, thumbnailRef: undefined }],
          },
        }],
      },
    }, { latest: true, confirmAccess: true })
    const port = {
      isClosed: false,
      supportsCombinedLocalRead: false,
      close: () => { cache.close() },
      call: async (command: { kind: string; scope?: string; request?: string; anchorId?: string; latest?: boolean }) => {
        if (command.kind === 'read') {
          return cache.read(command.scope!, command.request!, command.anchorId, command.latest)
        }
        return undefined
      },
    }
    const timelineRuntime = {
      ...fixture.runtime,
      config: { ...fixture.runtime.config, fileStateDirectory: dir },
      requireSession: () => fixture.runtime.requireSession(),
      stateStore: fixture.db,
    }
    const sourceService = {
      openSourceRef: async () => ({ kind: 'private_chat', ownerRef: 'chat-legacy', sourceKey: 'private_chat:chat-legacy', displayName: 'Peer' }),
      sourceItem: async () => ({ sourceRef: 'src-1', sourceKey: 'private_chat:chat-legacy', kind: 'private_chat', displayName: 'Peer' }),
      sourceScopeKey: async () => 'private_chat:chat-legacy',
    }
    const unified = new UnifiedChatTimelineService(
      timelineRuntime as never,
      sourceService as never,
      {} as never,
      {} as never,
      () => port as never,
      undefined,
      fixture.media,
    )
    const unrecoverablePage = await unified.read('src-1', { mode: 'initial', cacheOnly: true, limit: 40 }, new AbortController().signal)
    expect(unrecoverablePage.cache?.stale).toBe(true)

    // Now overwrite SQLite with the recoverable mediaRef (already persisted) and verify cache.stale stays false.
    cache.write(scope, requestKey, {
      ...legacyPage,
      items: [{
        ...legacyItem,
        contentBlocks: [{ ...legacyItem.contentBlocks[0]!, mediaRef: legacyMediaRef, thumbnailRef: undefined }],
      }],
      unified: {
        ...legacyPage.unified!,
        events: [{
          ...legacyPage.unified!.events[0]!,
          kind: 'message',
          item: {
            ...legacyItem,
            contentBlocks: [{ ...legacyItem.contentBlocks[0]!, mediaRef: legacyMediaRef, thumbnailRef: undefined }],
          },
        }],
      },
    }, { latest: true, confirmAccess: true })
    const recoverablePage = await unified.read('src-1', { mode: 'initial', cacheOnly: true, limit: 40 }, new AbortController().signal)
    expect(recoverablePage.cache?.stale).toBe(false)
    unified.dispose()
  })

  it('rejects and cleans up malformed persisted media_ref_recovery rows', async () => {
    const dir = createTempDir()
    const fetchImpl = vi.fn(async () => new Response('unexpected', { status: 500 })) as typeof fetch
    const fixture = createPersistentFixture({ dir, fetchImpl })
    fixture.db.close()

    const rawDb = new DatabaseSync(join(dir, 'records.sqlite3'))
    rawDb.prepare('INSERT INTO media_ref_recovery (environment, user_id, media_ref, payload, touched_at) VALUES (?, ?, ?, ?, ?)')
      .run('prod', 11, 'arkme-media-v1.corrupt-row', '{"bad":true}', Date.now())
    rawDb.close()

    const reopened = createPersistentFixture({ dir, fetchImpl })
    await expect(reopened.media.fetchMedia('arkme-media-v1.corrupt-row')).rejects.toMatchObject({ code: 'media-ref-invalid', httpStatus: 404 })
    expect(await reopened.db.readMediaRefRecovery('prod', 11, 'arkme-media-v1.corrupt-row')).toBeUndefined()
  })

  it('batches async projection loops into <=2 SQLite writes instead of one write per message (R1-001)', async () => {
    const dir = createTempDir()
    const fetchImpl = vi.fn(async () => new Response('unused', { status: 200 })) as typeof fetch
    const fixture = createPersistentFixture({ dir, fetchImpl })
    const saveSpy = vi.spyOn(fixture.db, 'saveMediaRefRecoveries')

    for (let i = 0; i < 40; i += 1) {
      fixture.media.richContentBlocks({
        media_display_items: [{
          file_asset_uid: `batch-asset-${String(i)}`,
          file_name: `${String(i)}.png`,
          mime_type: 'image/png',
          file_kind: 1,
          size: pngBytes.length,
          download_url: `https://jotmo-userfiles.oss-cn-hangzhou.aliyuncs.com/${String(i)}.png?Expires=100&Signature=old`,
        }],
      }, 11, [], undefined, {
        kind: 'chat',
        chatSessionUid: 'chat-batch',
        recordUid: `rec-batch-${String(i)}`,
        recordOwnerUserId: 99,
        relationUid: `rel-batch-${String(i)}`,
      })
      // Simulate async per-message awaits inside ChatService projection loops.
      await Promise.resolve()
    }
    await fixture.media.flushPendingMediaRefRecovery()
    expect(saveSpy.mock.calls.length).toBeLessThanOrEqual(2)
  })

  it('fails closed (404 media-ref-invalid) on JSON business revocation errors (code 403/2001) instead of returning retryable 502 (R1-006)', async () => {
    const dir = createTempDir()
    const fetchImpl = vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input)
      if (url === 'https://chat.example/api/v1/chats/records/media-display') {
        return new Response(JSON.stringify({ code: 2001, msg: 'no permission' }), {
          status: 200,
          headers: { 'content-type': 'application/json' },
        })
      }
      return new Response('unexpected', { status: 404 })
    }) as typeof fetch

    const beforeRestart = createPersistentFixture({ dir, fetchImpl })
    const block = beforeRestart.media.richContentBlocks({
      media_display_items: [{
        file_asset_uid: 'asset-revoked',
        file_name: 'secret.png',
        mime_type: 'image/png',
        file_kind: 1,
        size: pngBytes.length,
        download_url: 'https://jotmo-userfiles.oss-cn-hangzhou.aliyuncs.com/secret.png?Expires=100&Signature=old',
      }],
    }, 11, [], undefined, {
      kind: 'chat',
      chatSessionUid: 'chat-revoked',
      recordUid: 'rec-revoked',
      recordOwnerUserId: 99,
      relationUid: 'rel-revoked',
    })[0]!
    await beforeRestart.media.flushPendingMediaRefRecovery()
    beforeRestart.media.dispose()
    beforeRestart.db.close()

    const afterRestart = createPersistentFixture({ dir, fetchImpl })
    await expect(afterRestart.media.fetchMedia(block.mediaRef)).rejects.toMatchObject({
      code: 'media-ref-invalid',
      retryable: false,
      httpStatus: 404,
    })
  })

  it('detects dead extensionParent and nested forward segment mediaRefs and heals self-feed extensionParent (R1-002)', async () => {
    const dir = createTempDir()
    const fetchImpl = vi.fn(async () => new Response('unused', { status: 200 })) as typeof fetch
    const fixture = createPersistentFixture({ dir, fetchImpl })
    const deadParentRef = 'arkme-media-v1.aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa'
    const deadSegRef = 'arkme-media-v1.bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb'
    const page: ArkmeTimelinePage = {
      source: { sourceRef: 's', sourceKey: 'private_chat:c1', kind: 'private_chat', displayName: 'Peer' } as never,
      items: [{
        itemUid: 'rec-child',
        title: '',
        textContent: 'reply',
        sendAtMillis: 1_700_000_000_000,
        status: 1,
        extensionParent: {
          itemUid: 'rec-parent',
          senderName: 'Alice',
          title: '',
          textContent: '',
          contentBlocks: [{
            kind: 'image',
            mediaRef: deadParentRef,
            fileAssetUid: 'asset-parent',
            fileName: 'parent.png',
            mimeType: 'image/png',
            size: 10,
            sortOrder: 0,
          }],
        },
        forwardRecords: {
          title: 'fwd',
          summaryLines: [],
          items: [{
            senderName: 'Bob',
            title: '',
            textContent: '',
            segments: [{
              speakerName: 'Bob',
              textContent: 'seg',
              contentBlocks: [{
                kind: 'image',
                mediaRef: deadSegRef,
                fileAssetUid: 'asset-seg',
                fileName: 'seg.png',
                mimeType: 'image/png',
                size: 10,
                sortOrder: 0,
              }],
            }],
          }],
        },
      }],
      hasMore: false,
    }
    const chatCheck = await fixture.media.ensureTimelinePageMediaRecoverable(11, page, { chatSessionUid: 'c1', isDelegation: false })
    expect(chatCheck.hasUnrecoverable).toBe(true)

    // Self-feed extensionParent can synthesize its record refreshTarget cleanly.
    const selfOnlyPage: ArkmeTimelinePage = {
      ...page,
      items: [{ ...page.items[0]!, forwardRecords: undefined }],
    }
    const selfCheck = await fixture.media.ensureTimelinePageMediaRecoverable(11, selfOnlyPage, { isSelfFeed: true })
    expect(selfCheck.hasUnrecoverable).toBe(false)
    await fixture.media.flushPendingMediaRefRecovery()
    expect(await fixture.db.readMediaRefRecovery('prod', 11, deadParentRef)).toMatchObject({
      refreshTarget: { kind: 'record', recordUid: 'rec-parent', fileAssetUid: 'asset-parent' },
    })
  })

  it('aborts in-flight persistence recovery writes when MediaService.dispose() runs across await (R1-003)', async () => {
    const dir = createTempDir()
    const fetchImpl = vi.fn(async () => new Response('unused', { status: 200 })) as typeof fetch
    const fixture = createPersistentFixture({ dir, fetchImpl })
    let resolveHas!: (value: ReadonlySet<string>) => void
    const hasDeferred = new Promise<ReadonlySet<string>>(resolve => { resolveHas = resolve })
    vi.spyOn(fixture.db, 'hasMediaRefRecoveries').mockReturnValueOnce(hasDeferred)
    const saveSpy = vi.spyOn(fixture.db, 'saveMediaRefRecoveries')

    const page: ArkmeTimelinePage = {
      source: { sourceRef: 's', sourceKey: 'send_to_self', kind: 'send_to_self', displayName: '我' } as never,
      items: [{
        itemUid: 'rec-dispose',
        title: '',
        textContent: '',
        sendAtMillis: 1_700_000_000_000,
        status: 1,
        contentBlocks: [{
          kind: 'image',
          mediaRef: 'arkme-media-v1.cccccccc-cccc-4ccc-8ccc-cccccccccccc',
          fileAssetUid: 'asset-dispose',
          fileName: 'd.png',
          mimeType: 'image/png',
          size: 10,
          sortOrder: 0,
        }],
      }],
      hasMore: false,
    }
    const pendingCheck = fixture.media.ensureTimelinePageMediaRecoverable(11, page, { isSelfFeed: true })
    fixture.media.dispose()
    resolveHas(new Set())
    await pendingCheck
    await fixture.media.flushPendingMediaRefRecovery()
    expect(saveSpy).not.toHaveBeenCalled()
    expect(await fixture.db.readMediaRefRecovery('prod', 11, 'arkme-media-v1.cccccccc-cccc-4ccc-8ccc-cccccccccccc')).toBeUndefined()
  })
})
