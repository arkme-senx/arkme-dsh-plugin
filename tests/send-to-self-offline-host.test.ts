import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { ArkmeService } from '../src/arkme-service.js'
import type { ArkmeSessionStore } from '../src/keychain-store.js'
import { SelfFeedCache } from '../src/self-feed-cache.js'
import { ConversationDirectoryService } from '../src/services/conversation-directory-service.js'
import { FileTransfers } from '../src/services/file-transfers.js'
import { ArkmePrivacyVisibilityService } from '../src/services/privacy-visibility.js'
import { ProfileService } from '../src/services/profile-service.js'
import { RecordService } from '../src/services/record-service.js'
import { ServiceRuntime, type ArkmeServiceConfig, type StateStore } from '../src/services/service.js'
import { SourceService } from '../src/services/source-service.js'
import type { ArkmeSourceItem, ArkmeTimelineItem } from '../src/types.js'

const config: ArkmeServiceConfig = {
  environment: 'prod',
  authBaseUrl: 'https://auth.example.test',
  subjectBaseUrl: 'https://subject.example.test',
  recordBaseUrl: 'https://record.example.test',
  chatBaseUrl: 'https://chat.example.test',
  botBaseUrl: 'https://bot.example.test',
  imBaseUrl: 'https://im.example.test',
  webrtcBaseUrl: 'https://webrtc.example.test',
  worldBaseUrl: 'https://world.example.test',
  relationBaseUrl: 'https://relation.example.test',
  intelligentBaseUrl: 'https://intelligent.example.test',
  routePath: '/arkme-self/api',
  audioBaseUrl: 'https://audio.example.test',
  requestTimeoutMs: 5_000,
  maxTextLength: 10_000,
  geetestCaptchaId: 'captcha-test-id-1234567890',
  interwovenMomentsEnabled: true,
}

const sessions: ArkmeSessionStore = {
  async read() { return { userId: 42, accessToken: 'access', refreshToken: 'refresh' } },
  async write() {},
  async delete() {},
}

function makeRecordItem(raw: unknown) {
  const item = raw as { record_uid?: string; send_at?: number; record_core?: Record<string, unknown> }
  const core = item.record_core ?? {}
  const recordUid = String(item.record_uid ?? core.record_uid ?? '').trim()
  if (!recordUid) return undefined
  return {
    recordUid,
    sendAtMillis: Number(item.send_at ?? core.send_at ?? 0),
    title: String(core.title ?? ''),
    textContent: String(core.text_content ?? ''),
    status: 1,
    templateKind: 1,
    version: 1,
  }
}

function timelineItem(uid: string, sendAtMillis: number, text: string): ArkmeTimelineItem {
  return {
    itemUid: uid,
    senderName: '我',
    isMe: true,
    sendAtMillis,
    title: '',
    textContent: text,
    status: 1,
    displayKind: 0,
    version: 1,
  }
}

const tempDirs: string[] = []

afterEach(async () => {
  vi.useRealTimers()
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()!
    await rm(dir, { recursive: true, force: true }).catch(() => undefined)
  }
})

describe('Send-to-self offline resilience & privacy boundary (Host)', () => {
  it('keeps local SQLite SelfFeedCache readable on pure offline transport failure, while still failing closed on upstream HTTP 502 and never escaping unverified state when going offline later', async () => {
    vi.useFakeTimers()
    const db = new DatabaseSync(':memory:')
    const selfFeed = new SelfFeedCache(db)
    let mode: 'ok' | 'offline' | 'http502' = 'ok'
    const emittedEvents: Array<{ type: string; projection?: string; hard?: boolean; selfPrivacy?: { fresh: boolean; unverified: boolean } }> = []
    const fetchImpl = vi.fn(async (input) => {
      const path = new URL(String(input)).pathname
      if (path === '/api/v1/records/privacy/visibility-snapshot') {
        if (mode === 'offline') throw new TypeError('fetch failed')
        if (mode === 'http502') return new Response('bad gateway', { status: 502 })
        return new Response(JSON.stringify({ code: 0, data: { items: [{ record_uid: 'rec-locked' }], has_more: false } }), { status: 200 })
      }
      throw new Error(`unexpected path: ${path}`)
    }) as typeof fetch
    const runtime = new ServiceRuntime(config, sessions, {
      async uniqueCode() { return 'secret' },
      selfFeed,
      async listPending() { return [] },
    } as unknown as StateStore, fetchImpl)
    const privacy = new ArkmePrivacyVisibilityService(runtime)
    const sources = new SourceService(runtime, new ProfileService(runtime), {
      async summary() { return { recordCount: 1, wordsCount: 0, totalSec: 0 } },
      recordItem: makeRecordItem,
    }, privacy)
    const directory = new ConversationDirectoryService(
      runtime, sources, {} as never, async () => ({ items: [] }),
      async () => ({ bytes: Buffer.alloc(0), mimeType: 'image/png', url: '' }), () => {},
    )
    Object.assign(directory as unknown as Record<string, unknown>, { userId: 42, activate: async () => {}, publish: () => {} })
    let revision = 0
    const selfRef = await sources.sealSourceRef(42, 'send_to_self', 'all', '发给自己')
    const selfSource: ArkmeSourceItem = { kind: 'send_to_self', sourceRef: selfRef, displayName: '发给自己', activeAtMillis: 9000, unreadCount: 0 }
    const host = Object.assign(Object.create(ArkmeService.prototype), {
      config, runtime, source: sources, privacy, directory,
      messageSync: { preferConversation() {} },
      realtime: {
        nextChatClientRevision: () => ++revision,
        emitChatClientEvent: (event: typeof emittedEvents[number]) => { emittedEvents.push(event) },
      },
      chat: {
        readSource: vi.fn(async (_ref: string, opts?: { signal?: AbortSignal }) => {
          const locked = await privacy.lockedRecordUids(await runtime.requireSession(), opts?.signal)
          const visible = [
            timelineItem('rec-visible', 9000, '离线也要看得到'),
            timelineItem('rec-locked', 8000, '隐私锁内容'),
          ].filter(item => !locked.has(item.itemUid))
          return { source: selfSource, items: visible, hasMore: false }
        }),
      },
      withSelfRoleSnapshots: async (page: unknown) => page,
    }) as ArkmeService
    privacy.onPrivacySnapshotUnavailable = userId => { (host as unknown as { handleSelfPrivacyChange(id: number): void }).handleSelfPrivacyChange(userId) }
    privacy.onPrivacySnapshotVerified = userId => {
      ;(host as unknown as { selfPrivacyUnverified?: Set<number>; lastSelfPrivacyHardInvalidationEpoch?: Map<number, string> }).selfPrivacyUnverified?.delete(userId)
      ;(host as unknown as { lastSelfPrivacyHardInvalidationEpoch?: Map<number, string> }).lastSelfPrivacyHardInvalidationEpoch?.delete(userId)
    }

    try {
      // 1) Online initial read commits lock-filtered rows into SQLite SelfFeedCache.
      const initial = await host.readSource(selfRef, { limit: 40 })
      expect(initial.items.map(i => i.itemUid)).toEqual(['rec-visible'])
      expect(selfFeed.hiddenLocalSubset('prod', 42, ['rec-locked'])).toEqual(new Set(['rec-locked']))

      // 2) Go completely offline past the 30s snapshot TTL.
      await vi.advanceTimersByTimeAsync(31_000)
      mode = 'offline'
      await expect(host.readSource(selfRef, { limit: 40 })).rejects.toMatchObject({ code: 'arkme-network-error' })
      expect(privacy.isSnapshotUnavailable(42)).toBe(false)
      expect(emittedEvents).toHaveLength(0)

      // Local SQLite cacheOnly read MUST still succeed offline and honor persisted locks.
      const offlineCached = await host.readSource(selfRef, { limit: 40, cursor: { unified: { mode: 'initial', cacheOnly: true } } })
      expect(offlineCached.items.map(i => i.itemUid)).toEqual(['rec-visible'])
      expect(offlineCached.cache?.origin).toBe('local')

      // 3) Upstream HTTP 502 MUST still trigger fail-closed hard invalidation and withhold cacheOnly.
      mode = 'http502'
      await expect(host.readSource(selfRef, { limit: 40 })).rejects.toThrow()
      await vi.advanceTimersByTimeAsync(10)
      expect(privacy.isSnapshotUnavailable(42)).toBe(true)
      expect(emittedEvents).toHaveLength(1)
      expect(emittedEvents[0]).toMatchObject({ type: 'projection-invalidated', projection: 'topic-directory', hard: true, selfPrivacy: { unverified: true } })
      const withheld = await host.readSource(selfRef, { limit: 40, cursor: { unified: { mode: 'initial', cacheOnly: true } } })
      expect(withheld.items).toEqual([])

      // 4) Subsequent offline transport failure MUST NOT clear existing unverified/fail-closed state.
      mode = 'offline'
      await expect(host.readSource(selfRef, { limit: 40 })).rejects.toMatchObject({ code: 'arkme-network-error' })
      expect(privacy.isSnapshotUnavailable(42)).toBe(true)
      const stillWithheld = await host.readSource(selfRef, { limit: 40, cursor: { unified: { mode: 'initial', cacheOnly: true } } })
      expect(stillWithheld.items).toEqual([])
    } finally {
      runtime.dispose()
      db.close()
    }
  })

  it('aggregates personal pending tasks under send_to_self, hides locked UIDs, isolates topics/chats, and wakes exhausted offline tasks on reconnect wake', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'arkme-self-offline-tasks-'))
    tempDirs.push(dir)
    const db = new DatabaseSync(':memory:')
    const selfFeed = new SelfFeedCache(db)
    const runtime = new ServiceRuntime(config, sessions, {
      async uniqueCode() { return 'secret-key' },
      selfFeed,
    } as unknown as StateStore)
    const sources = new SourceService(runtime, new ProfileService(runtime), {
      async summary() { return { recordCount: 0, wordsCount: 0, totalSec: 0 } },
      recordItem: makeRecordItem,
    })

    const selfRef = await sources.sealSourceRef(42, 'send_to_self', 'all', '发给自己')
    const defaultRef = await sources.sealSourceRef(42, 'default_category', 'uncategorized', '未分类')
    const topicRef = await sources.sealSourceRef(42, 'topic', 'topic-work', '工作')
    const chatRef = await sources.sealSourceRef(42, 'private_chat', 'chat-peer-1', '张三')

    const sendMock = vi.fn(async () => ({
      kind: 'owner_not_accepted' as const,
      code: 'arkme-network-error',
      message: 'offline',
      retryable: true,
    }))

    const transfers = new FileTransfers(dir, {
      currentUser: async () => 42,
      validateSource: async (sourceRef, userId) => {
        const opened = await sources.openSourceRef(sourceRef, userId)
        return `${opened.kind}:${await sources.sourceScopeKey(opened)}`
      },
      upload: async () => { throw new Error('offline') },
      send: sendMock,
    })

    const reconnectSpy = vi.fn()
    const host = Object.assign(Object.create(ArkmeService.prototype), {
      config,
      runtime,
      stateStore: runtime.stateStore,
      fileTransfers: transfers,
      realtime: { reconnect: reconnectSpy },
    }) as ArkmeService

    try {
      const uidSelf = '11111111-1111-4111-8111-111111111111'
      const uidDefault = '22222222-2222-4222-8222-222222222222'
      const uidTopic = '33333333-3333-4333-8333-333333333333'
      const uidChat = '44444444-4444-4444-8444-444444444444'

      await transfers.enqueue({ sourceRef: selfRef, recordUid: uidSelf, relationUid: uidSelf, fileRefs: [], content: { textContent: '全部离线草稿', sendAtMillis: 1001 } })
      await transfers.enqueue({ sourceRef: defaultRef, recordUid: uidDefault, relationUid: uidDefault, fileRefs: [], content: { textContent: '未分类离线草稿', sendAtMillis: 1002 } })
      await transfers.enqueue({ sourceRef: topicRef, recordUid: uidTopic, relationUid: uidTopic, fileRefs: [], content: { textContent: '主题离线草稿', sendAtMillis: 1003 } })
      await transfers.enqueue({ sourceRef: chatRef, recordUid: uidChat, relationUid: uidChat, fileRefs: [], content: { textContent: '私聊离线草稿', sendAtMillis: 1004 } })

      // send_to_self aggregates all personal pending tasks (send_to_self + default_category + topic) and excludes private_chat.
      const aggregateTasks = await host.fileSendTasks(selfRef)
      expect(aggregateTasks.map(t => t.recordUid).sort()).toEqual([uidSelf, uidDefault, uidTopic].sort())

      // topic view remains strictly scoped to that exact topic.
      const topicTasks = await host.fileSendTasks(topicRef)
      expect(topicTasks.map(t => t.recordUid)).toEqual([uidTopic])

      // Privacy lock filter hides locked UIDs even in aggregated personal fileTasks.
      selfFeed.addLocks('prod', 42, [uidTopic])
      const filteredTasks = await host.fileSendTasks(selfRef)
      expect(filteredTasks.map(t => t.recordUid).sort()).toEqual([uidSelf, uidDefault].sort())

      // Calling fileSendTasks(..., wake=true) triggers realtime reconnect + throttled wake
      // while STILL hiding locked UIDs via hiddenLocalSubset.
      const resumeSpy = vi.spyOn(transfers, 'resumeAfterReconnect')
      const wokenTasks = await host.fileSendTasks(selfRef, undefined, true)
      expect(reconnectSpy).toHaveBeenCalledTimes(1)
      expect(resumeSpy).toHaveBeenCalledTimes(1)
      expect(wokenTasks.map(t => t.recordUid).sort()).toEqual([uidSelf, uidDefault].sort())

      // Immediate second wake within 1.5s is throttled to prevent online flap storms.
      await host.fileSendTasks(selfRef, undefined, true)
      expect(reconnectSpy).toHaveBeenCalledTimes(1)
      expect(resumeSpy).toHaveBeenCalledTimes(1)
    } finally {
      transfers.dispose()
      runtime.dispose()
      db.close()
    }
  })

  it('aggregates legacy persisted topic tasks lacking sourceKey under send_to_self', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'arkme-self-legacy-tasks-'))
    tempDirs.push(dir)
    const db = new DatabaseSync(':memory:')
    const selfFeed = new SelfFeedCache(db)
    const runtime = new ServiceRuntime(config, sessions, {
      async uniqueCode() { return 'secret-key' },
      selfFeed,
    } as unknown as StateStore)
    const sources = new SourceService(runtime, new ProfileService(runtime), {
      async summary() { return { recordCount: 0, wordsCount: 0, totalSec: 0 } },
      recordItem: makeRecordItem,
    })

    const selfRef = await sources.sealSourceRef(42, 'send_to_self', 'all', '发给自己')
    const topicRef = await sources.sealSourceRef(42, 'topic', 'topic-legacy', '旧版主题')
    const chatRef = await sources.sealSourceRef(42, 'private_chat', 'chat-peer-legacy', '李四')
    const legacyTopicUid = '66666666-6666-4666-8666-666666666666'
    const legacyChatUid = '77777777-7777-4777-8777-777777777777'

    await mkdir(join(dir, '42'), { recursive: true })
    await writeFile(join(dir, '42', 'text-sends.json'), JSON.stringify({
      version: 1,
      tasks: [
        {
          taskRef: 'arkme-send-v1.legacy-topic',
          sourceRef: topicRef,
          recordUid: legacyTopicUid,
          relationUid: legacyTopicUid,
          fileRefs: [],
          files: [],
          content: { textContent: '遗留无 sourceKey 主题任务', sendAtMillis: 2001 },
          createdAtMillis: 2001,
          state: 'failed',
          retryable: true,
          retryAttempts: 6,
        },
        {
          taskRef: 'arkme-send-v1.legacy-chat',
          sourceRef: chatRef,
          recordUid: legacyChatUid,
          relationUid: legacyChatUid,
          fileRefs: [],
          files: [],
          content: { textContent: '遗留私聊任务不该混入', sendAtMillis: 2002 },
          createdAtMillis: 2002,
          state: 'failed',
          retryable: true,
          retryAttempts: 6,
        },
      ],
    }))

    const transfers = new FileTransfers(dir, {
      currentUser: async () => 42,
      validateSource: async (sourceRef, userId) => {
        const opened = await sources.openSourceRef(sourceRef, userId)
        return `${opened.kind}:${await sources.sourceScopeKey(opened)}`
      },
      upload: async () => { throw new Error('offline') },
      send: async () => ({ kind: 'owner_not_accepted', code: 'arkme-network-error', message: 'offline', retryable: true }),
    })

    try {
      const aggregate = await transfers.tasks(selfRef)
      expect(aggregate.map(t => t.recordUid)).toEqual([legacyTopicUid])
    } finally {
      transfers.dispose()
      runtime.dispose()
      db.close()
    }
  })

  it('acknowledges /api/v1/topics/records/create receipts into SelfFeedCache', async () => {
    const db = new DatabaseSync(':memory:')
    const selfFeed = new SelfFeedCache(db)
    const uid = '55555555-5555-4555-8555-555555555555'
    const fetchImpl = vi.fn(async () => new Response(JSON.stringify({
      code: 0,
      data: { record_uid: uid, record_status: 1, record_version: 1, send_at: 1_700_000_050_000 },
    }), { status: 200 })) as typeof fetch
    const runtime = new ServiceRuntime(config, sessions, {
      async uniqueCode() { return 'secret' },
      selfFeed,
    } as unknown as StateStore, fetchImpl)
    const mediaStub = {
      richContentBlocks: () => [],
      recordMediaUnavailable: () => false,
    }
    const recordService = new RecordService(runtime, mediaStub as never, {} as never)

    try {
      await recordService.createPersonalRecord('/api/v1/topics/records/create', {
        topic_uid: 'topic-work',
        record_uid: uid,
        template_kind: 1,
        title: '',
        text_content: '主题联网回执入缓存',
        send_at: 1_700_000_050_000,
      })
      const rows = selfFeed.read('prod', 42, undefined, 20)
      expect(rows.map(r => r.itemUid)).toContain(uid)
      expect(rows.find(r => r.itemUid === uid)?.textContent).toBe('主题联网回执入缓存')
    } finally {
      runtime.dispose()
      db.close()
    }
  })
})
