import { DatabaseSync } from 'node:sqlite'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { ArkmeService } from '../src/arkme-service.js'
import { ChatService } from '../src/services/chat-service.js'
import { RecordService } from '../src/services/record-service.js'
import { selectPersistentSendToSelfSource } from '../src/client/ArkmePersistentShell.js'
import { collectArkmeConversationExportTopics } from '../src/client/conversation-export.js'
import { ConversationDirectoryService } from '../src/services/conversation-directory-service.js'
import { sealRecordDeletionRef } from '../src/record-deletion-ref.js'
import { sanitizeSelfFeedErrorMessage } from '../src/self-feed-cursor.js'
import { SelfFeedCache } from '../src/self-feed-cache.js'
import {
  SelfTopicDirectoryCache,
  invalidateSelfTopicDirectories,
  resetSelfTopicDirectories,
  selfTopicDirectory,
} from '../src/client/self-topic-directory-cache.js'
import { readNavigationCache, writeNavigationCache } from '../src/client/navigation-cache.js'
import { arkmeSelfPrivacyAuthority } from '../src/client/self-privacy-authority.js'
import type { ArkmeSessionStore } from '../src/keychain-store.js'
import { arkmeTimelineConversationPreview } from '../src/message-preview.js'
import { ArkmePrivacyVisibilityService } from '../src/services/privacy-visibility.js'
import { ProfileService } from '../src/services/profile-service.js'
import { PublicSocialService } from '../src/services/public-social-service.js'
import { RecordDeletionService } from '../src/services/record-deletion-service.js'
import { ServiceRuntime, type ArkmeServiceConfig, type StateStore } from '../src/services/service.js'
import { SourceService, canPreserveChatPrivacyEpoch } from '../src/services/source-service.js'
import type { ArkmeSourceItem, ArkmeSourceList, ArkmeTimelineItem } from '../src/types.js'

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
    templateKind: Number(core.template_kind ?? 1),
    displayKind: Number(core.display_kind ?? 0),
    status: Number(core.status ?? 1),
    version: Number(core.version ?? 1),
  }
}

function timelineItem(itemUid: string, sendAtMillis: number, patch: Partial<ArkmeTimelineItem> = {}): ArkmeTimelineItem {
  return { itemUid, sendAtMillis, textContent: '', title: '', senderName: '我', isMe: true, status: 1, localState: 'synced', ...patch }
}

afterEach(() => {
  arkmeSelfPrivacyAuthority.reset()
  vi.useRealTimers()
})

describe('send-to-self non-text sidebar preview', () => {
  it.each([
    ['image', { template_kind: 2, content_payload: { media_refs: [{ file_asset_uid: 'a1', file_name: 'photo.jpg', render_role: 1 }] } }, '[图片]'],
    ['video', { template_kind: 2, content_payload: { media_refs: [{ file_asset_uid: 'a2', file_name: 'clip.mp4', render_role: 1 }] } }, '[视频]'],
    ['image + video', { template_kind: 2, content_payload: { media_refs: [{ file_asset_uid: 'a1', file_name: 'photo.jpg', render_role: 1 }, { file_asset_uid: 'a2', file_name: 'clip.mp4', render_role: 1 }] } }, '[图片] [视频]'],
    ['file', { template_kind: 2, content_payload: { media_refs: [{ file_asset_uid: 'a3', file_name: 'report.pdf', render_role: 1 }] } }, '[文件]'],
    ['voice', { template_kind: 3, content_payload: { voice: { source_file_asset_uid: 'v1' } } }, '[语音]'],
    ['sticker', { template_kind: 2, content_payload: { media_refs: [{ file_asset_uid: 's1', render_role: 3 }] } }, '[表情]'],
    ['location', { template_kind: 1, content_payload: { location_mentions: [{ name: '杭州西湖' }] } }, '[位置] 杭州西湖'],
    ['forward records', { template_kind: 5, content_payload: { forward_records: { title: '会议纪要' } } }, '[转发] 会议纪要'],
    ['recording', { template_kind: 7, content_payload: {} }, '[录音]'],
    ['call', { template_kind: 9, content_payload: {} }, '[通话]'],
    ['long article', { template_kind: 8, display_kind: 1, content_payload: {} }, '[长文]'],
    ['opaque attachment', { template_kind: 2, content_payload: { media_refs: [{ file_asset_uid: 'opaque-1' }] } }, '[附件]'],
  ])('projects %s uncategorized record into semantic sidebar preview instead of 非文本内容', async (_label, coreFields, expected) => {
    const fetchImpl = vi.fn(async (input) => {
      const path = new URL(String(input)).pathname
      if (path === '/api/v1/records/privacy/visibility-snapshot') return new Response(JSON.stringify({ code: 0, data: { items: [], has_more: false } }), { status: 200 })
      if (path === '/api/v1/topics/display/list') return new Response(JSON.stringify({ code: 0, data: { items: [] } }), { status: 200 })
      if (path === '/api/v1/topics/hierarchy/relations/list') return new Response(JSON.stringify({ code: 0, data: { relations: [] } }), { status: 200 })
      if (path === '/api/v1/records/uncategorized/query') {
        return new Response(JSON.stringify({ code: 0, data: { items: [{
          record_uid: 'rec-1', send_at: 2000,
          record_core: { record_uid: 'rec-1', send_at: 2000, text_content: '', title: '', ...coreFields },
        }] } }), { status: 200 })
      }
      throw new Error(`unexpected path: ${path}`)
    }) as typeof fetch
    const runtime = new ServiceRuntime(config, sessions, { async uniqueCode() { return 'secret' } } as StateStore, fetchImpl)
    const service = new SourceService(runtime, new ProfileService(runtime), {
      async summary() { return { recordCount: 1, wordsCount: 0, totalSec: 0 } },
      recordItem: makeRecordItem,
    })
    try {
      const result = await service.listSources('send_to_self', { refresh: true })
      const aggregate = result.items.find(item => item.kind === 'send_to_self')
      const uncategorized = result.items.find(item => item.kind === 'default_category')
      expect(uncategorized?.latestPreview).toBe(expected)
      expect(aggregate?.latestPreview).toBe(expected)
      expect(aggregate?.latestPreview).not.toBe('非文本内容')
    } finally {
      runtime.dispose()
    }
  })

  it('upgrades opaque media_refs from hydrated SelfFeedCache, hides locked topic previews, and never emits 非文本内容 when latest_record_core is empty', async () => {
    const db = new DatabaseSync(':memory:')
    const selfFeed = new SelfFeedCache(db)
    selfFeed.commit('prod', 42, selfFeed.reserve('prod', 42), undefined, {
      items: [timelineItem('rec-opaque', 3000, {
        contentBlocks: [{ kind: 'image', mediaRef: 'img-1', sortOrder: 0 }],
      })],
      hasMore: false,
    })
    const fetchImpl = vi.fn(async (input) => {
      const path = new URL(String(input)).pathname
      if (path === '/api/v1/records/privacy/visibility-snapshot') return new Response(JSON.stringify({ code: 0, data: { items: [{ record_uid: 'locked-topic-rec' }], has_more: false } }), { status: 200 })
      if (path === '/api/v1/topics/display/list') {
        return new Response(JSON.stringify({ code: 0, data: { items: [
          { topic_core: { topic_uid: 't-locked', title: '锁内容主题', privacy_state: 1 }, summary: { record_count: 1, latest_send_at: 2000 }, latest_record_core: { record_uid: 'locked-topic-rec', text_content: '绝密文字', send_at: 2000 } },
          { topic_core: { topic_uid: 't-empty', title: '缺正文主题', privacy_state: 1 }, summary: { record_count: 1, latest_send_at: 4000 } },
        ] } }), { status: 200 })
      }
      if (path === '/api/v1/topics/hierarchy/relations/list') return new Response(JSON.stringify({ code: 0, data: { relations: [] } }), { status: 200 })
      if (path === '/api/v1/records/uncategorized/query') {
        return new Response(JSON.stringify({ code: 0, data: { items: [{
          record_uid: 'rec-opaque', send_at: 3000,
          record_core: { record_uid: 'rec-opaque', send_at: 3000, text_content: '', template_kind: 2, content_payload: { media_refs: [{ file_asset_uid: 'opaque-only' }] } },
        }] } }), { status: 200 })
      }
      throw new Error(`unexpected path: ${path}`)
    }) as typeof fetch
    const runtime = new ServiceRuntime(config, sessions, { async uniqueCode() { return 'secret' }, selfFeed } as unknown as StateStore, fetchImpl)
    const service = new SourceService(runtime, new ProfileService(runtime), {
      async summary() { return { recordCount: 1, wordsCount: 0, totalSec: 0 } },
      recordItem: makeRecordItem,
    })
    try {
      const result = await service.listSources('send_to_self', { refresh: true })
      expect(result.items.find(item => item.kind === 'default_category')?.latestPreview).toBe('[图片]')
      expect(result.items.find(item => item.displayName === '锁内容主题')?.latestPreview).toBe('已隐藏')
      expect(JSON.stringify(result)).not.toContain('绝密文字')
      expect(result.items.find(item => item.kind === 'send_to_self')?.latestPreview).toBeUndefined()
      expect(JSON.stringify(result)).not.toContain('非文本内容')
    } finally {
      runtime.dispose()
      db.close()
    }
  })

  it('uses hydrated SelfFeedCache preview when uncategorized remote query fails, and formats call/template kinds without 非文本内容', async () => {
    const db = new DatabaseSync(':memory:')
    const selfFeed = new SelfFeedCache(db)
    selfFeed.commit('prod', 42, selfFeed.reserve('prod', 42), undefined, {
      items: [timelineItem('rec-img', 5000, { contentBlocks: [{ kind: 'image', mediaRef: 'img', sortOrder: 0 }] })],
      hasMore: false,
    })
    const fetchImpl = vi.fn(async (input) => {
      const path = new URL(String(input)).pathname
      if (path === '/api/v1/records/privacy/visibility-snapshot') return new Response(JSON.stringify({ code: 0, data: { items: [], has_more: false } }), { status: 200 })
      if (path === '/api/v1/topics/display/list') return new Response(JSON.stringify({ code: 0, data: { items: [] } }), { status: 200 })
      if (path === '/api/v1/topics/hierarchy/relations/list') return new Response(JSON.stringify({ code: 0, data: { relations: [] } }), { status: 200 })
      if (path === '/api/v1/records/uncategorized/query') return new Response('upstream error', { status: 502 })
      throw new Error(`unexpected path: ${path}`)
    }) as typeof fetch
    const runtime = new ServiceRuntime(config, sessions, {
      async uniqueCode() { return 'secret' },
      async cachedSnapshot() { return { items: [], hasMore: false, cachedAtMillis: 0, revision: 0 } },
      selfFeed,
    } as unknown as StateStore, fetchImpl)
    const service = new SourceService(runtime, new ProfileService(runtime), {
      async summary() { return { recordCount: 1, wordsCount: 0, totalSec: 0 } },
      recordItem: makeRecordItem,
    })
    try {
      const result = await service.listSources('send_to_self', { refresh: true })
      expect(result.items.find(item => item.kind === 'send_to_self')?.latestPreview).toBe('[图片]')
      expect(arkmeTimelineConversationPreview(timelineItem('c1', 1, { callRecord: { mediaType: 'audio', text: '语音通话 已接听 00:08' } }))).toBe('语音通话 已接听 00:08')
      expect(arkmeTimelineConversationPreview(timelineItem('r7', 1, { templateKind: 7 }))).toBe('[录音]')
      expect(arkmeTimelineConversationPreview(timelineItem('r9', 1, { templateKind: 9 }))).toBe('[通话]')
      expect(arkmeTimelineConversationPreview(timelineItem('r5', 1, { templateKind: 5 }))).toBe('[卡片]')
      expect(arkmeTimelineConversationPreview(timelineItem('r2', 1, { templateKind: 2 }))).toBe('[附件]')
      expect(arkmeTimelineConversationPreview(timelineItem('empty', 1, { templateKind: 1 }), '')).toBe('')
      expect(arkmeTimelineConversationPreview(timelineItem('empty', 1, { templateKind: 1 }))).toBe('非文本内容')
    } finally {
      runtime.dispose()
      db.close()
    }
  })
})

describe('privacy visibility & self-feed concurrency convergence', () => {
  it('converges transparently when privacy.clear fires mid-flight without persisting stale locks, and isolates caller aborts', async () => {
    const db = new DatabaseSync(':memory:')
    const selfFeed = new SelfFeedCache(db)
    const pending: Array<(value: Record<string, unknown>) => void> = []
    const authenticatedPost = vi.fn(async () => await new Promise<Record<string, unknown>>(resolve => { pending.push(resolve) }))
    const privacy = new ArkmePrivacyVisibilityService({
      config: { environment: 'prod' },
      stateStore: { selfFeed },
      authenticatedPost,
    } as unknown as ServiceRuntime)
    const account = { userId: 7, accessToken: 'a', refreshToken: 'r' }
    try {
      const controllerA = new AbortController()
      const readA = privacy.lockedRecordUids(account, controllerA.signal)
      const readB = privacy.lockedRecordUids(account)
      await vi.waitFor(() => { expect(pending).toHaveLength(1) })
      controllerA.abort()
      await expect(readA).rejects.toMatchObject({ name: 'AbortError' })
      // Invalidation arrives mid-flight: stale snapshot must NOT be published; readB retries cleanly.
      privacy.clear(7)
      pending.shift()!({ items: [{ record_uid: 'stale-only' }], has_more: false })
      await vi.waitFor(() => { expect(pending).toHaveLength(1) })
      expect(selfFeed.hiddenLocalSubset('prod', 7, ['stale-only']).size).toBe(0)
      pending.shift()!({ items: [{ record_uid: 'fresh-lock' }], has_more: false })
      await expect(readB).resolves.toEqual(new Set(['fresh-lock']))
      expect(selfFeed.hiddenLocalSubset('prod', 7, ['fresh-lock'])).toEqual(new Set(['fresh-lock']))
      expect(authenticatedPost).toHaveBeenCalledTimes(2)
    } finally {
      db.close()
    }
  })

  it('never leaks privacy-status wording when snapshot invalidation storm exhausts bounded retries', async () => {
    const db = new DatabaseSync(':memory:')
    const selfFeed = new SelfFeedCache(db)
    const pending: Array<(value: Record<string, unknown>) => void> = []
    const privacy = new ArkmePrivacyVisibilityService({
      config: { environment: 'prod' },
      stateStore: { selfFeed },
      authenticatedPost: vi.fn(async () => await new Promise<Record<string, unknown>>(resolve => { pending.push(resolve) })),
    } as unknown as ServiceRuntime)
    const account = { userId: 7, accessToken: 'a', refreshToken: 'r' }
    try {
      const read = privacy.lockedRecordUids(account)
      for (let i = 0; i < 4; i += 1) {
        await vi.waitFor(() => { expect(pending).toHaveLength(1) })
        privacy.clear(7)
        pending.shift()!({ items: [{ record_uid: `stale-${i}` }], has_more: false })
      }
      await expect(read).rejects.toSatisfy((error: { code?: string; retryable?: boolean; message?: string }) =>
        error.code === 'privacy-snapshot-changed' && error.retryable === true && !String(error.message ?? '').includes('隐私状态'))
      expect(selfFeed.hiddenLocalSubset('prod', 7, ['stale-0', 'stale-1', 'stale-2', 'stale-3']).size).toBe(0)
    } finally {
      db.close()
    }
  })

  it('coalesces concurrent identical send_to_self reads without self-feed-read-stale collision', async () => {
    const db = new DatabaseSync(':memory:')
    const cache = new SelfFeedCache(db)
    const source = { kind: 'send_to_self' as const, sourceRef: 'self', displayName: '发给自己', activeAtMillis: 10, unreadCount: 0 }
    const release = Promise.withResolvers<unknown>()
    const read = vi.fn(() => release.promise)
    const runtime = {
      config: { environment: 'prod' },
      stateStore: { selfFeed: cache, listPending: async () => [] },
      requireSession: async () => ({ userId: 7, refreshToken: 't' }),
    }
    const service = Object.assign(Object.create(ArkmeService.prototype), {
      config: runtime.config,
      runtime,
      messageSync: { preferConversation() {} },
      privacy: { knownLocks: () => undefined },
      source: { openSourceRef: async () => source, sourceItem: async () => source },
      chat: { readSource: read },
      withSelfRoleSnapshots: async (page: unknown) => page,
    }) as ArkmeService
    try {
      const p1 = service.readSource('self', { limit: 40 })
      const p2 = service.readSource('self', { limit: 40 })
      await vi.waitFor(() => { expect(read).toHaveBeenCalledTimes(1) })
      release.resolve({ source, items: [timelineItem('a', 10, { textContent: 'hello' })], hasMore: false })
      const [r1, r2] = await Promise.all([p1, p2])
      expect(r1.items.map(item => item.itemUid)).toEqual(['a'])
      expect(r2.items.map(item => item.itemUid)).toEqual(['a'])
      expect(read).toHaveBeenCalledTimes(1)
    } finally {
      db.close()
    }
  })

  it('does not bump chat privacy epoch for personal record deletion or non-privacy policy updates', async () => {
    const runtime = new ServiceRuntime(config, sessions, { async uniqueCode() { return 'secret' } } as StateStore, vi.fn() as typeof fetch)
    const sources = new SourceService(runtime, new ProfileService(runtime), {
      async summary() { return { recordCount: 0, wordsCount: 0, totalSec: 0 } },
      recordItem: makeRecordItem,
    })
    try {
      const before = sources.currentPrivacyEpoch(42)
      sources.setChatSource(42, 'chat-1', {
        sourceRef: 'ref', kind: 'private_chat', displayName: '好友', activeAtMillis: 100, unreadCount: 0, privacyLocked: false,
      })
      sources.applyConfirmedChatPolicy({
        user_id: 42, chat_session_uid: 'chat-1', pin_state: 2, privacy_state: 1, mute_state: 1, notify_state: 1, update_at: 200,
      })
      expect(sources.currentPrivacyEpoch(42)).toBe(before)
      sources.applyConfirmedChatPolicy({
        user_id: 42, chat_session_uid: 'chat-1', pin_state: 2, privacy_state: 2, mute_state: 1, notify_state: 1, update_at: 300,
      })
      expect(sources.currentPrivacyEpoch(42)).toBe(before + 1)

      const invalidateSpy = vi.spyOn(sources, 'invalidateSourceListCache')
      const selfRef = await sources.sealSourceRef(42, 'send_to_self', 'all', '发给自己')
      const deleteRef = sealRecordDeletionRef({
        userId: 42, sourceKind: 'send_to_self', sourceOwnerRef: 'all', recordUid: 'rec-del-1', recordVersion: 1,
      }, 'secret')
      const deletion = new RecordDeletionService(runtime, sources, {
        async deleteBatch() { return { deletedCount: 1, items: [{ recordUid: 'rec-del-1', version: 1, result: 'deleted' }] } },
      })
      const epochBeforeDelete = sources.currentPrivacyEpoch(42)
      const deleted = await deletion.delete(selfRef, [deleteRef])
      expect(deleted.deletedCount).toBe(1)
      expect(invalidateSpy).toHaveBeenCalledWith(42, 'send_to_self', { preservePrivacyEpoch: true })
      expect(sources.currentPrivacyEpoch(42)).toBe(epochBeforeDelete)
    } finally {
      runtime.dispose()
    }
  })

  it('auto-recovers subscribed SelfTopicDirectoryCache on transient privacy-snapshot-changed without leaking privacy wording', async () => {
    vi.useFakeTimers()
    const baseSources: ArkmeSourceItem[] = [
      { sourceRef: 'self', kind: 'send_to_self', displayName: '发给自己', activeAtMillis: 1, unreadCount: 0 },
      { sourceRef: 'default', kind: 'default_category', displayName: '未分类', activeAtMillis: 1, unreadCount: 0 },
    ]
    const load = vi.fn<(cursor: string | undefined, signal: AbortSignal, refresh: boolean) => Promise<ArkmeSourceList>>()
      .mockRejectedValueOnce(Object.assign(new Error('隐私状态已变化，请重新读取'), { body: { code: 'privacy-snapshot-changed' } }))
      .mockResolvedValueOnce({ directory: 'send_to_self', items: baseSources, hasMore: false })
    const cache = new SelfTopicDirectoryCache(42, 'prod', load, () => undefined, () => {})
    const off = cache.subscribe(() => {})
    try {
      await cache.ensure(true)
      expect(cache.getSnapshot().sources).toEqual([])
      expect(cache.getSnapshot().error).toBe('')
      await vi.advanceTimersByTimeAsync(250)
      expect(load).toHaveBeenCalledTimes(2)
      expect(cache.getSnapshot().complete).toBe(true)
      expect(cache.getSnapshot().sources).toEqual(baseSources)
      expect(cache.getSnapshot().error).toBe('')
      expect(sanitizeSelfFeedErrorMessage('self-feed-read-stale', '快记或隐私状态已变化，请重新读取')).toBe('内容正在同步，请稍后重试')
      expect(sanitizeSelfFeedErrorMessage('privacy-epoch-stale', '会话列表隐私状态已变更，请重试')).toBe('内容正在同步，请稍后重试')
      expect(sanitizeSelfFeedErrorMessage('privacy-visibility-snapshot-invalid', '隐私锁快记状态不完整，已停止显示快记')).toBe('隐私锁快记状态不完整，已停止显示快记')
    } finally {
      off()
      cache.dispose()
    }
  })

  it('re-checks privacy epoch before returning send_to_self directory and skips stale rememberSpecial writes', async () => {
    let snapshotCalls = 0
    let topicsCalls = 0
    let releaseFirstTopics: (() => void) | undefined
    const fetchImpl = vi.fn(async (input) => {
      const path = new URL(String(input)).pathname
      if (path === '/api/v1/records/privacy/visibility-snapshot') {
        snapshotCalls += 1
        const items = snapshotCalls === 1 ? [] : [{ record_uid: 'rec-secret' }]
        return new Response(JSON.stringify({ code: 0, data: { items, has_more: false } }), { status: 200 })
      }
      if (path === '/api/v1/topics/display/list') {
        topicsCalls += 1
        if (topicsCalls === 1) {
          await new Promise<void>(resolve => { releaseFirstTopics = resolve })
        }
        return new Response(JSON.stringify({ code: 0, data: { items: [] } }), { status: 200 })
      }
      if (path === '/api/v1/topics/hierarchy/relations/list') {
        return new Response(JSON.stringify({ code: 0, data: { relations: [] } }), { status: 200 })
      }
      if (path === '/api/v1/records/uncategorized/query') {
        return new Response(JSON.stringify({ code: 0, data: { items: [
          { record_uid: 'rec-secret', send_at: 2000, record_core: { record_uid: 'rec-secret', send_at: 2000, text_content: '绝密内容', template_kind: 1 } },
          { record_uid: 'rec-public', send_at: 1000, record_core: { record_uid: 'rec-public', send_at: 1000, text_content: '公开内容', template_kind: 1 } },
        ] } }), { status: 200 })
      }
      throw new Error(`unexpected path: ${path}`)
    }) as typeof fetch
    const runtime = new ServiceRuntime(config, sessions, { async uniqueCode() { return 'secret' } } as StateStore, fetchImpl)
    const privacy = new ArkmePrivacyVisibilityService(runtime)
    const sources = new SourceService(runtime, new ProfileService(runtime), {
      async summary() { return { recordCount: 2, wordsCount: 0, totalSec: 0 } },
      recordItem: makeRecordItem,
    }, privacy)
    try {
      const pagePromise = sources.listSources('send_to_self', { refresh: true })
      await vi.waitFor(() => { expect(releaseFirstTopics).toBeDefined() })
      // Realtime lock arrives AFTER the first visibility snapshot completed but BEFORE the directory returns.
      privacy.clear(42)
      releaseFirstTopics!()
      const page = await pagePromise
      expect(snapshotCalls).toBe(2)
      expect(page.items.find(item => item.kind === 'send_to_self')?.latestPreview).toBe('公开内容')
      expect(JSON.stringify(page)).not.toContain('绝密内容')

      // Verify ArkmeService.listSources guards directory.rememberSpecial when privacy clears before apply.
      let capturedGuard: (() => boolean) | undefined
      const rememberSpecial = vi.fn(async (_patch: unknown, _userId?: number, shouldApply?: () => boolean) => {
        capturedGuard = shouldApply
      })
      const host = Object.assign(Object.create(ArkmeService.prototype), {
        runtime,
        source: sources,
        privacy,
        directory: { rememberSpecial },
      }) as ArkmeService
      await host.listSources('send_to_self')
      expect(rememberSpecial).toHaveBeenCalledTimes(1)
      expect(capturedGuard?.()).toBe(true)
      privacy.clear(42)
      expect(capturedGuard?.()).toBe(false)
    } finally {
      runtime.dispose()
    }
  })

  it('only preserves chat privacyEpoch when detail explicitly confirms unlocked and unchanged', async () => {
    expect(canPreserveChatPrivacyEpoch({ privacyLocked: false }, { privacyLocked: false }, { explicitBundlePrivacyLocked: false })).toBe(true)
    expect(canPreserveChatPrivacyEpoch({ privacyLocked: true }, { privacyLocked: false }, { explicitBundlePrivacyLocked: true })).toBe(false)
    expect(canPreserveChatPrivacyEpoch({ privacyLocked: false }, { privacyLocked: true }, { explicitBundlePrivacyLocked: false })).toBe(false)
    expect(canPreserveChatPrivacyEpoch({ privacyLocked: false }, { privacyLocked: false }, { explicitBundlePrivacyLocked: undefined })).toBe(false)
    expect(canPreserveChatPrivacyEpoch({ privacyLocked: false }, undefined, { allowNewUnlocked: false, explicitBundlePrivacyLocked: false })).toBe(false)
    expect(canPreserveChatPrivacyEpoch({ privacyLocked: false }, undefined, { allowNewUnlocked: true, explicitBundlePrivacyLocked: false })).toBe(true)
    expect(canPreserveChatPrivacyEpoch({ privacyLocked: false }, undefined, { allowNewUnlocked: true, explicitBundlePrivacyLocked: undefined })).toBe(false)

    let detailResponse: Record<string, unknown> = {
      session: { chat_session_uid: 'g-1', session_kind: 2, title: '公开群' },
      current_member: { user_id: 42, status: 1, role: 3 },
      current_policy: { privacy_state: 1, update_at: 10 },
    }
    const fetchImpl = vi.fn(async (input) => {
      const path = new URL(String(input)).pathname
      if (path === '/api/v1/chats/detail') {
        return new Response(JSON.stringify({ code: 200, data: detailResponse }), { status: 200, headers: { 'content-type': 'application/json' } })
      }
      throw new Error(`unexpected path: ${path}`)
    }) as typeof fetch
    const runtime = new ServiceRuntime(config, sessions, { async uniqueCode() { return 'secret' } } as StateStore, fetchImpl)
    const sources = new SourceService(runtime, new ProfileService(runtime), {
      async summary() { return { recordCount: 0, wordsCount: 0, totalSec: 0 } },
      recordItem: makeRecordItem,
    })
    const publicSocial = new PublicSocialService(runtime, sources)
    try {
      sources.setChatSource(42, 'g-1', {
        sourceRef: 'ref', kind: 'group_chat', displayName: '公开群', activeAtMillis: 1, unreadCount: 0, privacyLocked: false,
      })
      const baseEpoch = sources.currentPrivacyEpoch(42)
      await publicSocial.openGroup('g-1', 'prod:42')
      expect(sources.currentPrivacyEpoch(42)).toBe(baseEpoch)

      // Sparse detail without privacy_state must bump epoch even though cached was unlocked.
      detailResponse = {
        session: { chat_session_uid: 'g-1', session_kind: 2, title: '公开群' },
        current_member: { user_id: 42, status: 1, role: 3 },
      }
      await publicSocial.openGroup('g-1', 'prod:42')
      expect(sources.currentPrivacyEpoch(42)).toBe(baseEpoch + 1)

      // Locked detail must also bump epoch.
      detailResponse = {
        session: { chat_session_uid: 'g-1', session_kind: 2, title: '公开群' },
        current_member: { user_id: 42, status: 1, role: 3 },
        current_policy: { privacy_state: 2, update_at: 20 },
      }
      await publicSocial.openGroup('g-1', 'prod:42')
      expect(sources.currentPrivacyEpoch(42)).toBe(baseEpoch + 2)
    } finally {
      runtime.dispose()
    }
  })

  it('upgrades main sidebar sendToSelf from [附件] after timeline hydration and deduplicates repeated reads', async () => {
    const db = new DatabaseSync(':memory:')
    const cache = new SelfFeedCache(db)
    const source: ArkmeSourceItem = {
      kind: 'send_to_self', sourceRef: 'self', displayName: '发给自己', activeAtMillis: 5000, unreadCount: 0, latestPreview: '[附件]',
    }
    let currentSendToSelf: ArkmeSourceItem | undefined = source
    let epoch = '0:1'
    let locks: ReadonlySet<string> | undefined = new Set()
    let lastGuard: (() => boolean) | undefined
    const invalidateSourceListCache = vi.fn()
    const rememberSpecial = vi.fn(async (patch: { sendToSelf?: ArkmeSourceItem }, _userId?: number, shouldApply?: () => boolean) => {
      lastGuard = shouldApply
      if (shouldApply === undefined || shouldApply()) {
        currentSendToSelf = patch.sendToSelf
      }
    })
    const runtime = {
      config: { environment: 'prod' },
      stateStore: { selfFeed: cache, listPending: async () => [] },
      requireSession: async () => ({ userId: 42, refreshToken: 't' }),
    }
    const read = vi.fn(async () => ({
      source,
      items: [timelineItem('rec-media', 5000, {
        version: 1,
        contentBlocks: [{ kind: 'image', mediaRef: 'img-1', sortOrder: 0 }],
      })],
      hasMore: false,
    }))
    const service = Object.assign(Object.create(ArkmeService.prototype), {
      config: runtime.config,
      runtime,
      messageSync: { preferConversation() {} },
      privacy: { knownLocks: () => locks, currentEpoch: () => epoch },
      source: { openSourceRef: async () => source, sourceItem: async () => source, invalidateSourceListCache },
      directory: { currentSendToSelf: () => currentSendToSelf, rememberSpecial },
      chat: { readSource: read },
      withSelfRoleSnapshots: async (page: unknown) => page,
    }) as ArkmeService
    try {
      await service.readSource('self', { limit: 40 })
      expect(invalidateSourceListCache).toHaveBeenCalledTimes(1)
      expect(invalidateSourceListCache).toHaveBeenCalledWith(42, 'send_to_self', { preservePrivacyEpoch: true })
      expect(rememberSpecial).toHaveBeenCalledTimes(1)
      expect(currentSendToSelf?.latestPreview).toBe('[图片]')
      expect(lastGuard?.()).toBe(true)
      epoch = '0:2'
      locks = undefined
      expect(lastGuard?.()).toBe(false)

      // Repeating an identical read must not invalidate or republish again.
      await service.readSource('self', { limit: 40 })
      expect(invalidateSourceListCache).toHaveBeenCalledTimes(1)
      expect(rememberSpecial).toHaveBeenCalledTimes(1)
    } finally {
      db.close()
    }
  })

  it('reads hydrated SelfFeedCache at most once per send_to_self directory page across multiple opaque topics', async () => {
    const db = new DatabaseSync(':memory:')
    const selfFeed = new SelfFeedCache(db)
    selfFeed.commit('prod', 42, selfFeed.reserve('prod', 42), undefined, {
      items: [
        timelineItem('rec-uncat', 3000, { contentBlocks: [{ kind: 'image', mediaRef: 'img', sortOrder: 0 }] }),
        timelineItem('rec-t1', 2500, { contentBlocks: [{ kind: 'video', mediaRef: 'vid', sortOrder: 0 }] }),
        timelineItem('rec-t2', 2000, { contentBlocks: [{ kind: 'file', mediaRef: 'doc', sortOrder: 0 }] }),
      ],
      hasMore: false,
    })
    const readSpy = vi.spyOn(selfFeed, 'read')
    const fetchImpl = vi.fn(async (input) => {
      const path = new URL(String(input)).pathname
      if (path === '/api/v1/records/privacy/visibility-snapshot') return new Response(JSON.stringify({ code: 0, data: { items: [], has_more: false } }), { status: 200 })
      if (path === '/api/v1/topics/display/list') {
        return new Response(JSON.stringify({ code: 0, data: { items: [
          { topic_core: { topic_uid: 't1', title: '视频主题', privacy_state: 1 }, summary: { record_count: 1, latest_send_at: 2500 }, latest_record_core: { record_uid: 'rec-t1', send_at: 2500, text_content: '', template_kind: 2, content_payload: { media_refs: [{ file_asset_uid: 'v-opaque' }] } } },
          { topic_core: { topic_uid: 't2', title: '文件主题', privacy_state: 1 }, summary: { record_count: 1, latest_send_at: 2000 }, latest_record_core: { record_uid: 'rec-t2', send_at: 2000, text_content: '', template_kind: 2, content_payload: { media_refs: [{ file_asset_uid: 'f-opaque' }] } } },
        ] } }), { status: 200 })
      }
      if (path === '/api/v1/topics/hierarchy/relations/list') return new Response(JSON.stringify({ code: 0, data: { relations: [] } }), { status: 200 })
      if (path === '/api/v1/records/uncategorized/query') {
        return new Response(JSON.stringify({ code: 0, data: { items: [{
          record_uid: 'rec-uncat', send_at: 3000,
          record_core: { record_uid: 'rec-uncat', send_at: 3000, text_content: '', template_kind: 2, content_payload: { media_refs: [{ file_asset_uid: 'i-opaque' }] } },
        }] } }), { status: 200 })
      }
      throw new Error(`unexpected path: ${path}`)
    }) as typeof fetch
    const runtime = new ServiceRuntime(config, sessions, { async uniqueCode() { return 'secret' }, selfFeed } as unknown as StateStore, fetchImpl)
    const service = new SourceService(runtime, new ProfileService(runtime), {
      async summary() { return { recordCount: 1, wordsCount: 0, totalSec: 0 } },
      recordItem: makeRecordItem,
    })
    try {
      const result = await service.listSources('send_to_self', { refresh: true })
      expect(result.items.find(item => item.kind === 'default_category')?.latestPreview).toBe('[图片]')
      expect(result.items.find(item => item.displayName === '视频主题')?.latestPreview).toBe('[视频]')
      expect(result.items.find(item => item.displayName === '文件主题')?.latestPreview).toBe('[文件]')
      expect(readSpy).toHaveBeenCalledTimes(1)
    } finally {
      runtime.dispose()
      db.close()
    }
  })

  it('reads SelfFeedCache at most once even when uncategorized query degrades and topics have opaque attachments', async () => {
    const db = new DatabaseSync(':memory:')
    const selfFeed = new SelfFeedCache(db)
    selfFeed.commit('prod', 42, selfFeed.reserve('prod', 42), undefined, {
      items: [
        timelineItem('rec-uncat', 3000, { contentBlocks: [{ kind: 'image', mediaRef: 'img', sortOrder: 0 }] }),
        timelineItem('rec-t1', 2500, {
          selfTopic: { topicHierarchyKey: 'k1', title: '视频主题' },
          contentBlocks: [{ kind: 'video', mediaRef: 'vid', sortOrder: 0 }],
        }),
      ],
      hasMore: false,
    })
    const readSpy = vi.spyOn(selfFeed, 'read')
    const fetchImpl = vi.fn(async (input) => {
      const path = new URL(String(input)).pathname
      if (path === '/api/v1/records/privacy/visibility-snapshot') return new Response(JSON.stringify({ code: 0, data: { items: [], has_more: false } }), { status: 200 })
      if (path === '/api/v1/topics/display/list') {
        return new Response(JSON.stringify({ code: 0, data: { items: [
          { topic_core: { topic_uid: 't1', title: '视频主题', privacy_state: 1 }, summary: { record_count: 1, latest_send_at: 2500 }, latest_record_core: { record_uid: 'rec-t1', send_at: 2500, text_content: '', template_kind: 2, content_payload: { media_refs: [{ file_asset_uid: 'v-opaque' }] } } },
        ] } }), { status: 200 })
      }
      if (path === '/api/v1/topics/hierarchy/relations/list') return new Response(JSON.stringify({ code: 0, data: { relations: [] } }), { status: 200 })
      if (path === '/api/v1/records/uncategorized/query') return new Response('upstream error', { status: 502 })
      throw new Error(`unexpected path: ${path}`)
    }) as typeof fetch
    const runtime = new ServiceRuntime(config, sessions, {
      async uniqueCode() { return 'secret' },
      async cachedSnapshot() { return { items: [], hasMore: false, cachedAtMillis: 0, revision: 0 } },
      selfFeed,
    } as unknown as StateStore, fetchImpl)
    const service = new SourceService(runtime, new ProfileService(runtime), {
      async summary() { return { recordCount: 1, wordsCount: 0, totalSec: 0 } },
      recordItem: makeRecordItem,
    })
    try {
      const result = await service.listSources('send_to_self', { refresh: true })
      expect(result.items.find(item => item.kind === 'default_category')?.latestPreview).toBe('[图片]')
      expect(result.items.find(item => item.displayName === '视频主题')?.latestPreview).toBe('[视频]')
      expect(readSpy).toHaveBeenCalledTimes(1)
    } finally {
      runtime.dispose()
      db.close()
    }
  })

  it('evicts still-valid send_to_self directory cache when privacy snapshot TTL reload discovers a newly locked record', async () => {
    vi.useFakeTimers()
    vi.setSystemTime(new Date('2026-12-15T00:00:00Z'))
    let lockActive = false
    const fetchImpl = vi.fn(async (input) => {
      const path = new URL(String(input)).pathname
      if (path === '/api/v1/records/privacy/visibility-snapshot') {
        const items = lockActive ? [{ record_uid: 'rec-secret' }] : []
        return new Response(JSON.stringify({ code: 0, data: { items, has_more: false } }), { status: 200 })
      }
      if (path === '/api/v1/topics/display/list') return new Response(JSON.stringify({ code: 0, data: { items: [] } }), { status: 200 })
      if (path === '/api/v1/topics/hierarchy/relations/list') return new Response(JSON.stringify({ code: 0, data: { relations: [] } }), { status: 200 })
      if (path === '/api/v1/records/uncategorized/query') {
        return new Response(JSON.stringify({ code: 0, data: { items: [
          { record_uid: 'rec-secret', send_at: 2000, record_core: { record_uid: 'rec-secret', send_at: 2000, text_content: '绝密文字', template_kind: 1 } },
          { record_uid: 'rec-public', send_at: 1000, record_core: { record_uid: 'rec-public', send_at: 1000, text_content: '公开文字', template_kind: 1 } },
        ] } }), { status: 200 })
      }
      throw new Error(`unexpected path: ${path}`)
    }) as typeof fetch
    const runtime = new ServiceRuntime(config, sessions, { async uniqueCode() { return 'secret' } } as StateStore, fetchImpl)
    const privacy = new ArkmePrivacyVisibilityService(runtime)
    const sources = new SourceService(runtime, new ProfileService(runtime), {
      async summary() { return { recordCount: 2, wordsCount: 0, totalSec: 0 } },
      recordItem: makeRecordItem,
    }, privacy)
    const session = { userId: 42, accessToken: 'access', refreshToken: 'refresh' }
    try {
      // t=0: warm initial unlocked privacy snapshot (expires at t=30s).
      expect(await privacy.lockedRecordUids(session)).toEqual(new Set())
      // t=20s: populate send_to_self directory cache (valid until t=50s).
      vi.advanceTimersByTime(20_000)
      const before = await sources.listSources('send_to_self')
      expect(before.items.find(item => item.kind === 'send_to_self')?.latestPreview).toBe('绝密文字')
      // t=31s: privacy snapshot expires and reloads with rec-secret locked (without clear()).
      vi.advanceTimersByTime(11_000)
      lockActive = true
      expect(await privacy.lockedRecordUids(session)).toEqual(new Set(['rec-secret']))
      // t=35s: directory cache entry is still within its 30s TTL, but must be evicted because snapshot version changed.
      vi.advanceTimersByTime(4_000)
      const after = await sources.listSources('send_to_self')
      expect(after.items.find(item => item.kind === 'send_to_self')?.latestPreview).toBe('公开文字')
      expect(JSON.stringify(after)).not.toContain('绝密文字')
    } finally {
      runtime.dispose()
    }
  })

  it('rejects stale send_to_self page when privacy clear + lock reload occur between SourceService return and ArkmeService handoff', async () => {
    let snapshotCalls = 0
    const fetchImpl = vi.fn(async (input) => {
      const path = new URL(String(input)).pathname
      if (path === '/api/v1/records/privacy/visibility-snapshot') {
        snapshotCalls += 1
        const items = snapshotCalls === 1 ? [] : [{ record_uid: 'rec-secret' }]
        return new Response(JSON.stringify({ code: 0, data: { items, has_more: false } }), { status: 200 })
      }
      if (path === '/api/v1/topics/display/list') return new Response(JSON.stringify({ code: 0, data: { items: [] } }), { status: 200 })
      if (path === '/api/v1/topics/hierarchy/relations/list') return new Response(JSON.stringify({ code: 0, data: { relations: [] } }), { status: 200 })
      if (path === '/api/v1/records/uncategorized/query') {
        return new Response(JSON.stringify({ code: 0, data: { items: [
          { record_uid: 'rec-secret', send_at: 2000, record_core: { record_uid: 'rec-secret', send_at: 2000, text_content: '绝密文字', template_kind: 1 } },
          { record_uid: 'rec-public', send_at: 1000, record_core: { record_uid: 'rec-public', send_at: 1000, text_content: '公开文字', template_kind: 1 } },
        ] } }), { status: 200 })
      }
      throw new Error(`unexpected path: ${path}`)
    }) as typeof fetch
    const runtime = new ServiceRuntime(config, sessions, { async uniqueCode() { return 'secret' } } as StateStore, fetchImpl)
    const privacy = new ArkmePrivacyVisibilityService(runtime)
    const sources = new SourceService(runtime, new ProfileService(runtime), {
      async summary() { return { recordCount: 2, wordsCount: 0, totalSec: 0 } },
      recordItem: makeRecordItem,
    }, privacy)
    const originalListSources = sources.listSources.bind(sources)
    let intercepted = false
    vi.spyOn(sources, 'listSources').mockImplementation(async (directory, options) => {
      const page = await originalListSources(directory, options)
      if (!intercepted && directory === 'send_to_self') {
        intercepted = true
        // Simulate realtime clear AND a concurrent reader rebuilding knownLocks BEFORE ArkmeService resumes.
        privacy.clear(42)
        await privacy.lockedRecordUids({ userId: 42, accessToken: 'access', refreshToken: 'refresh' })
      }
      return page
    })
    const published: ArkmeSourceItem[] = []
    const rememberSpecial = vi.fn(async (patch: { sendToSelf?: ArkmeSourceItem }, _userId?: number, shouldApply?: () => boolean) => {
      if (shouldApply !== undefined && !shouldApply()) return false
      if (patch.sendToSelf) published.push(patch.sendToSelf)
      return true
    })
    const host = Object.assign(Object.create(ArkmeService.prototype), {
      config,
      runtime,
      source: sources,
      privacy,
      directory: { rememberSpecial },
    }) as ArkmeService
    try {
      const page = await host.listSources('send_to_self')
      expect(page.items.find(item => item.kind === 'send_to_self')?.latestPreview).toBe('公开文字')
      expect(JSON.stringify(page)).not.toContain('绝密文字')
      expect(published).toHaveLength(1)
      expect(published[0]?.latestPreview).toBe('公开文字')
    } finally {
      runtime.dispose()
    }
  })

  it('prevents an in-flight [附件] directory read from downgrading a freshly hydrated [图片] sidebar preview and retries dedupe when rememberSpecial declines', async () => {
    const db = new DatabaseSync(':memory:')
    const selfFeed = new SelfFeedCache(db)
    let releaseFirstTopics: (() => void) | undefined
    let topicsCalls = 0
    const fetchImpl = vi.fn(async (input) => {
      const path = new URL(String(input)).pathname
      if (path === '/api/v1/records/privacy/visibility-snapshot') return new Response(JSON.stringify({ code: 0, data: { items: [], has_more: false } }), { status: 200 })
      if (path === '/api/v1/topics/display/list') {
        topicsCalls += 1
        if (topicsCalls === 1) await new Promise<void>(resolve => { releaseFirstTopics = resolve })
        return new Response(JSON.stringify({ code: 0, data: { items: [] } }), { status: 200 })
      }
      if (path === '/api/v1/topics/hierarchy/relations/list') return new Response(JSON.stringify({ code: 0, data: { relations: [] } }), { status: 200 })
      if (path === '/api/v1/records/uncategorized/query') {
        return new Response(JSON.stringify({ code: 0, data: { items: [{
          record_uid: 'rec-media', send_at: 5000,
          record_core: { record_uid: 'rec-media', send_at: 5000, text_content: '', template_kind: 2, content_payload: { media_refs: [{ file_asset_uid: 'opaque-only' }] } },
        }] } }), { status: 200 })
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
      runtime,
      sources,
      {} as never,
      async () => ({ items: [] }),
      async () => ({ bytes: Buffer.alloc(0), mimeType: 'image/png', url: '' }),
      () => {},
    )
    // Activate directory in-memory for user 42 without needing SQLite directory tables.
    Object.assign(directory as unknown as Record<string, unknown>, {
      userId: 42,
      activate: async () => {},
      publish: () => {},
    })
    const selfRef = await sources.sealSourceRef(42, 'send_to_self', 'all', '发给自己')
    const selfSource: ArkmeSourceItem = {
      kind: 'send_to_self', sourceRef: selfRef, displayName: '发给自己', activeAtMillis: 5000, unreadCount: 0, latestPreview: '[附件]',
    }
    const host = Object.assign(Object.create(ArkmeService.prototype), {
      config,
      runtime,
      source: sources,
      privacy,
      directory,
      messageSync: { preferConversation() {} },
      chat: {
        readSource: vi.fn(async () => ({
          source: selfSource,
          items: [timelineItem('rec-media', 5000, { version: 1, contentBlocks: [{ kind: 'image', mediaRef: 'img-1', sortOrder: 0 }] })],
          hasMore: false,
        })),
      },
      withSelfRoleSnapshots: async (page: unknown) => page,
    }) as ArkmeService
    try {
      // Seed initial [附件] placeholder in directory projection.
      await directory.rememberSpecial({ sendToSelf: selfSource }, 42)
      expect(directory.currentSendToSelf(42)?.latestPreview).toBe('[附件]')

      // 1) Start slow directory read that observes [附件] before SelfFeedCache is hydrated.
      const slowDirPromise = host.listSources('send_to_self')
      await vi.waitFor(() => { expect(releaseFirstTopics).toBeDefined() })

      // 2) Timeline read hydrates [图片], commits SelfFeedCache, and upgrades directory projection first.
      await host.readSource(selfRef, { limit: 40 })
      await vi.waitFor(() => { expect(directory.currentSendToSelf(42)?.latestPreview).toBe('[图片]') })

      // 3) Slow directory read finishes last; Host retries against hydrated SelfFeedCache so
      //    BOTH the returned page AND directory projection carry [图片], never downgrading back to [附件].
      releaseFirstTopics!()
      const slowPage = await slowDirPromise
      await Promise.resolve()
      expect(slowPage.items.find(item => item.kind === 'send_to_self')?.latestPreview).toBe('[图片]')
      expect(directory.currentSendToSelf(42)?.latestPreview).toBe('[图片]')

      // 4) PersistentShell reconciliation prefers newer Host projection across BOTH same and different activeAtMillis,
      //    without any timestamp/[附件] heuristic.
      const baselineProjected: ArkmeSourceItem = { ...selfSource, activeAtMillis: 5000, latestPreview: '[附件]' }
      const hydratedNewerAt: ArkmeSourceItem = { ...selfSource, activeAtMillis: 6000, latestPreview: '[图片]' }
      expect(selectPersistentSendToSelfSource(
        { userId: 42, source: baselineProjected, baselineProjected },
        hydratedNewerAt,
        42,
      )?.latestPreview).toBe('[图片]')

      // 5) Dedupe recovery: when rememberSpecial declines on read 1, read 2 still repairs [附件] -> [视频].
      await directory.rememberSpecial({ sendToSelf: { ...selfSource, activeAtMillis: 6000, latestPreview: '[附件]' } }, 42)
      const rememberSpy = vi.spyOn(directory, 'rememberSpecial')
        .mockResolvedValueOnce(false)
      const chatMock = (host as unknown as { chat: { readSource: ReturnType<typeof vi.fn> } }).chat.readSource
      chatMock.mockResolvedValue({
        source: { ...selfSource, activeAtMillis: 6000 },
        items: [timelineItem('rec-media-2', 6000, { version: 1, contentBlocks: [{ kind: 'video', mediaRef: 'vid-1', sortOrder: 0 }] })],
        hasMore: false,
      })
      await host.readSource(selfRef, { limit: 40 })
      await Promise.resolve()
      expect(directory.currentSendToSelf(42)?.latestPreview).toBe('[附件]')
      await host.readSource(selfRef, { limit: 40 })
      await vi.waitFor(() => { expect(directory.currentSendToSelf(42)?.latestPreview).toBe('[视频]') })
      expect(rememberSpy).toHaveBeenCalledTimes(2)
    } finally {
      directory.dispose()
      runtime.dispose()
      db.close()
    }
  })

  it('replaces locked same-millisecond plaintext with another unlocked record [附件] in both directory projection and PersistentShell', async () => {
    let lockSecret = false
    const fetchImpl = vi.fn(async (input) => {
      const path = new URL(String(input)).pathname
      if (path === '/api/v1/records/privacy/visibility-snapshot') {
        const items = lockSecret ? [{ record_uid: 'rec-secret' }] : []
        return new Response(JSON.stringify({ code: 0, data: { items, has_more: false } }), { status: 200 })
      }
      if (path === '/api/v1/topics/display/list') return new Response(JSON.stringify({ code: 0, data: { items: [] } }), { status: 200 })
      if (path === '/api/v1/topics/hierarchy/relations/list') return new Response(JSON.stringify({ code: 0, data: { relations: [] } }), { status: 200 })
      if (path === '/api/v1/records/uncategorized/query') {
        return new Response(JSON.stringify({ code: 0, data: { items: [
          { record_uid: 'rec-secret', send_at: 5000, record_core: { record_uid: 'rec-secret', send_at: 5000, text_content: '同毫秒机密文案', template_kind: 1 } },
          { record_uid: 'rec-opaque', send_at: 5000, record_core: { record_uid: 'rec-opaque', send_at: 5000, text_content: '', template_kind: 2, content_payload: { media_refs: [{ file_asset_uid: 'opaque-b' }] } } },
        ] } }), { status: 200 })
      }
      throw new Error(`unexpected path: ${path}`)
    }) as typeof fetch
    const runtime = new ServiceRuntime(config, sessions, { async uniqueCode() { return 'secret' } } as StateStore, fetchImpl)
    const privacy = new ArkmePrivacyVisibilityService(runtime)
    const sources = new SourceService(runtime, new ProfileService(runtime), {
      async summary() { return { recordCount: 2, wordsCount: 0, totalSec: 0 } },
      recordItem: makeRecordItem,
    }, privacy)
    const directory = new ConversationDirectoryService(
      runtime,
      sources,
      {} as never,
      async () => ({ items: [] }),
      async () => ({ bytes: Buffer.alloc(0), mimeType: 'image/png', url: '' }),
      () => {},
    )
    Object.assign(directory as unknown as Record<string, unknown>, {
      userId: 42,
      activate: async () => {},
      publish: () => {},
    })
    const host = Object.assign(Object.create(ArkmeService.prototype), {
      config,
      runtime,
      source: sources,
      privacy,
      directory,
    }) as ArkmeService
    try {
      const beforePage = await host.listSources('send_to_self')
      await vi.waitFor(() => { expect(directory.currentSendToSelf(42)?.latestPreview).toBe('同毫秒机密文案') })
      const projectedBeforeLock = directory.currentSendToSelf(42)!
      expect(beforePage.items.find(item => item.kind === 'send_to_self')?.latestPreview).toBe('同毫秒机密文案')

      // Lock rec-secret; rec-opaque shares the exact same send_at=5000 and has [附件].
      lockSecret = true
      privacy.clear(42)
      const afterPage = await host.listSources('send_to_self', { refresh: true })
      const afterSendToSelf = afterPage.items.find(item => item.kind === 'send_to_self')!
      expect(afterSendToSelf.latestPreview).toBe('[附件]')
      expect(JSON.stringify(afterPage)).not.toContain('同毫秒机密文案')
      // Even before SSE updates projectedSendToSelf, PersistentShell immediately renders the fresh local [附件].
      expect(selectPersistentSendToSelfSource(
        { userId: 42, source: afterSendToSelf, baselineProjected: projectedBeforeLock },
        projectedBeforeLock,
        42,
      )?.latestPreview).toBe('[附件]')
      // Directory projection must also accept [附件] and drop the locked plaintext.
      await vi.waitFor(() => { expect(directory.currentSendToSelf(42)?.latestPreview).toBe('[附件]') })
    } finally {
      directory.dispose()
      runtime.dispose()
    }
  })

  it('restarts multi-page SelfTopicDirectoryCache scan from page 1 and clears page-1 plaintext when page 2 discovers a newly locked record after snapshot TTL expiry', async () => {
    vi.useFakeTimers()
    vi.setSystemTime(new Date('2026-12-15T00:00:00Z'))
    let lockTopic1 = false
    const fetchImpl = vi.fn(async (input, init) => {
      const path = new URL(String(input)).pathname
      if (path === '/api/v1/records/privacy/visibility-snapshot') {
        const items = lockTopic1 ? [{ record_uid: 'rec-t1' }] : []
        return new Response(JSON.stringify({ code: 0, data: { items, has_more: false } }), { status: 200 })
      }
      if (path === '/api/v1/topics/display/list') {
        const body = JSON.parse(String(init?.body ?? '{}')) as { offset?: number }
        if (!body.offset) {
          return new Response(JSON.stringify({ code: 0, data: {
            items: [{
              topic_core: { topic_uid: 't1', title: '第一页主题', privacy_state: 1 },
              summary: { record_count: 1, latest_send_at: 2000 },
              latest_record_core: { record_uid: 'rec-t1', send_at: 2000, text_content: '第一页机密明文', template_kind: 1 },
            }],
            has_more: true,
            next_offset: 1,
          } }), { status: 200 })
        }
        return new Response(JSON.stringify({ code: 0, data: {
          items: [{
            topic_core: { topic_uid: 't2', title: '第二页主题', privacy_state: 1 },
            summary: { record_count: 1, latest_send_at: 1000 },
            latest_record_core: { record_uid: 'rec-t2', send_at: 1000, text_content: '第二页公开内容', template_kind: 1 },
          }],
          has_more: false,
        } }), { status: 200 })
      }
      if (path === '/api/v1/topics/hierarchy/relations/list') return new Response(JSON.stringify({ code: 0, data: { relations: [] } }), { status: 200 })
      if (path === '/api/v1/records/uncategorized/query') return new Response(JSON.stringify({ code: 0, data: { items: [] } }), { status: 200 })
      throw new Error(`unexpected path: ${path}`)
    }) as typeof fetch
    const runtime = new ServiceRuntime(config, sessions, { async uniqueCode() { return 'secret' } } as StateStore, fetchImpl)
    const privacy = new ArkmePrivacyVisibilityService(runtime)
    const sources = new SourceService(runtime, new ProfileService(runtime), {
      async summary() { return { recordCount: 0, wordsCount: 0, totalSec: 0 } },
      recordItem: makeRecordItem,
    }, privacy)
    const host = Object.assign(Object.create(ArkmeService.prototype), {
      config,
      runtime,
      source: sources,
      privacy,
      directory: { rememberSpecial: vi.fn(async () => true) },
    }) as ArkmeService
    let persisted: unknown
    let page2TriggeredLock = false
    const cache = new SelfTopicDirectoryCache(
      42,
      'prod',
      async (cursor, signal, refresh) => {
        if (cursor !== undefined && !page2TriggeredLock) {
          page2TriggeredLock = true
          // Advance past the 30s privacy snapshot TTL so page 2 reloads snapshot and discovers rec-t1 is locked.
          vi.advanceTimersByTime(31_000)
          lockTopic1 = true
        }
        return await host.listSources('send_to_self', {
          limit: 100,
          ...(cursor === undefined ? {} : { cursor }),
          signal,
          refresh,
        })
      },
      () => undefined,
      value => { persisted = value },
      () => Date.now(),
    )
    try {
      await cache.ensure(true)
      const snapshot = cache.getSnapshot()
      expect(snapshot.complete).toBe(true)
      expect(snapshot.error).toBe('')
      expect(snapshot.sources.find(item => item.displayName === '第一页主题')?.latestPreview).toBe('已隐藏')
      expect(snapshot.sources.find(item => item.displayName === '第二页主题')?.latestPreview).toBe('第二页公开内容')
      expect(JSON.stringify(snapshot)).not.toContain('第一页机密明文')
      expect(JSON.stringify(persisted)).not.toContain('第一页机密明文')
    } finally {
      cache.dispose()
      runtime.dispose()
    }
  })

  it('invalidates scan and withdraws page-1 plaintext when page 2 observes content_access_state=2 before snapshot TTL expires or realtime arrives', async () => {
    let lockSharedRecord = false
    const fetchImpl = vi.fn(async (input, init) => {
      const path = new URL(String(input)).pathname
      if (path === '/api/v1/records/privacy/visibility-snapshot') {
        // Snapshot stays empty until TTL/realtime; only page 2's latest_record_core reports content_access_state=2.
        return new Response(JSON.stringify({ code: 0, data: { items: [], has_more: false } }), { status: 200 })
      }
      if (path === '/api/v1/topics/display/list') {
        const body = JSON.parse(String(init?.body ?? '{}')) as { offset?: number }
        if (!body.offset) {
          return new Response(JSON.stringify({ code: 0, data: {
            items: [{
              topic_core: { topic_uid: 't1', title: '主题一', privacy_state: 1 },
              summary: { record_count: 1, latest_send_at: 2000 },
              latest_record_core: {
                record_uid: 'rec-shared',
                send_at: 2000,
                text_content: '共享机密文案',
                template_kind: 1,
                ...(lockSharedRecord ? { content_access_state: 2 } : {}),
              },
            }],
            has_more: true,
            next_offset: 1,
          } }), { status: 200 })
        }
        return new Response(JSON.stringify({ code: 0, data: {
          items: [{
            topic_core: { topic_uid: 't2', title: '主题二', privacy_state: 1 },
            summary: { record_count: 1, latest_send_at: 2000 },
            latest_record_core: {
              record_uid: 'rec-shared',
              send_at: 2000,
              text_content: '共享机密文案',
              template_kind: 1,
              content_access_state: 2,
            },
          }],
          has_more: false,
        } }), { status: 200 })
      }
      if (path === '/api/v1/topics/hierarchy/relations/list') return new Response(JSON.stringify({ code: 0, data: { relations: [] } }), { status: 200 })
      if (path === '/api/v1/records/uncategorized/query') return new Response(JSON.stringify({ code: 0, data: { items: [] } }), { status: 200 })
      throw new Error(`unexpected path: ${path}`)
    }) as typeof fetch
    const runtime = new ServiceRuntime(config, sessions, { async uniqueCode() { return 'secret' } } as StateStore, fetchImpl)
    const privacy = new ArkmePrivacyVisibilityService(runtime)
    const sources = new SourceService(runtime, new ProfileService(runtime), {
      async summary() { return { recordCount: 0, wordsCount: 0, totalSec: 0 } },
      recordItem: makeRecordItem,
    }, privacy)
    const host = Object.assign(Object.create(ArkmeService.prototype), {
      config,
      runtime,
      source: sources,
      privacy,
      directory: { rememberSpecial: vi.fn(async () => true), clearSendToSelfPreview: vi.fn(async () => true) },
    }) as ArkmeService
    let persisted: unknown
    const cache = new SelfTopicDirectoryCache(
      42,
      'prod',
      async (cursor, signal, refresh) => {
        if (cursor !== undefined) lockSharedRecord = true
        return await host.listSources('send_to_self', {
          limit: 100,
          ...(cursor === undefined ? {} : { cursor }),
          signal,
          refresh,
        })
      },
      () => undefined,
      value => { persisted = value },
      () => Date.now(),
    )
    try {
      await cache.ensure(true)
      const snapshot = cache.getSnapshot()
      expect(snapshot.complete).toBe(true)
      expect(snapshot.sources.find(item => item.displayName === '主题一')?.latestPreview).toBe('已隐藏')
      expect(snapshot.sources.find(item => item.displayName === '主题二')?.latestPreview).toBe('已隐藏')
      expect(JSON.stringify(snapshot)).not.toContain('共享机密文案')
      expect(JSON.stringify(persisted)).not.toContain('共享机密文案')
    } finally {
      cache.dispose()
      runtime.dispose()
    }
  })

  it('clears directory and persisted sendToSelf preview when lock snapshot succeeds but topics refresh fails', async () => {
    let lockActive = false
    let failTopics = false
    const persistedDirectoryPages: ArkmeSourceList[] = []
    const emittedDirectoryPages: ArkmeSourceList[] = []
    const fetchImpl = vi.fn(async (input) => {
      const path = new URL(String(input)).pathname
      if (path === '/api/v1/records/privacy/visibility-snapshot') {
        return new Response(JSON.stringify({ code: 0, data: { items: lockActive ? [{ record_uid: 'rec-secret' }] : [], has_more: false } }), { status: 200 })
      }
      if (path === '/api/v1/topics/display/list') {
        if (failTopics) return new Response('timeout', { status: 502 })
        return new Response(JSON.stringify({ code: 0, data: { items: [] } }), { status: 200 })
      }
      if (path === '/api/v1/topics/hierarchy/relations/list') return new Response(JSON.stringify({ code: 0, data: { relations: [] } }), { status: 200 })
      if (path === '/api/v1/records/uncategorized/query') {
        return new Response(JSON.stringify({ code: 0, data: { items: [
          { record_uid: 'rec-secret', send_at: 5000, record_core: { record_uid: 'rec-secret', send_at: 5000, text_content: '待锁旧明文', template_kind: 1 } },
        ] } }), { status: 200 })
      }
      throw new Error(`unexpected path: ${path}`)
    }) as typeof fetch
    const runtime = new ServiceRuntime(config, sessions, {
      async uniqueCode() { return 'secret' },
      async writeDirectoryCache(_userId: number, page: ArkmeSourceList) { persistedDirectoryPages.push(page) },
    } as unknown as StateStore, fetchImpl)
    const privacy = new ArkmePrivacyVisibilityService(runtime)
    const sources = new SourceService(runtime, new ProfileService(runtime), {
      async summary() { return { recordCount: 1, wordsCount: 0, totalSec: 0 } },
      recordItem: makeRecordItem,
    }, privacy)
    const directory = new ConversationDirectoryService(
      runtime,
      sources,
      {} as never,
      async () => ({ items: [] }),
      async () => ({ bytes: Buffer.alloc(0), mimeType: 'image/png', url: '' }),
      page => { emittedDirectoryPages.push(page) },
    )
    Object.assign(directory as unknown as Record<string, unknown>, {
      userId: 42,
      activate: async () => {},
    })
    const host = Object.assign(Object.create(ArkmeService.prototype), {
      config,
      runtime,
      source: sources,
      privacy,
      directory,
    }) as ArkmeService
    privacy.onPrivacyChange = userId => {
      if (userId !== undefined) (host as unknown as { handleSelfPrivacyChange(id: number): void }).handleSelfPrivacyChange(userId)
    }
    try {
      const initialPage = await host.listSources('send_to_self', { limit: 100 })
      await vi.waitFor(() => { expect(directory.currentSendToSelf(42)?.latestPreview).toBe('待锁旧明文') })
      const initialLocal = initialPage.items.find(item => item.kind === 'send_to_self')!
      const initialProjected = emittedDirectoryPages.at(-1)?.projection?.sendToSelf

      // Lock arrives and visibility snapshot confirms rec-secret is locked, then topics/display/list fails.
      lockActive = true
      failTopics = true
      privacy.clear(42)
      await expect(host.listSources('send_to_self', { limit: 100, refresh: true })).rejects.toThrow()
      await vi.waitFor(() => { expect(directory.currentSendToSelf(42)?.latestPreview).toBeUndefined() })
      await vi.waitFor(() => { expect(persistedDirectoryPages.at(-1)?.projection?.sendToSelf?.latestPreview).toBeUndefined() })
      const clearedProjected = emittedDirectoryPages.at(-1)?.projection?.sendToSelf
      expect(clearedProjected?.latestPreview).toBeUndefined()
      expect(selectPersistentSendToSelfSource(
        { userId: 42, source: initialLocal, baselineProjected: initialProjected },
        clearedProjected,
        42,
      )?.latestPreview).toBeUndefined()
    } finally {
      directory.dispose()
      runtime.dispose()
    }
  })

  it('prevents a smaller-limit (50) forward picker read from overwriting the persistent sidebar (100) media preview when topic #51 is newest', async () => {
    const allTopics = Array.from({ length: 51 }, (_, index) => {
      const isLast = index === 50
      return {
        topic_core: { topic_uid: `t-${index + 1}`, title: `主题${index + 1}`, privacy_state: 1, update_at: 10_000 - index },
        summary: { record_count: 1, latest_send_at: isLast ? 9000 : 1000 + index },
        latest_record_core: isLast
          ? { record_uid: 'rec-51', send_at: 9000, text_content: '', template_kind: 2, content_payload: { media_refs: [{ file_asset_uid: 'a51', file_name: 'latest.jpg', render_role: 1 }] } }
          : { record_uid: `rec-${index + 1}`, send_at: 1000 + index, text_content: `旧文案${index + 1}`, template_kind: 1 },
      }
    })
    const fetchImpl = vi.fn(async (input, init) => {
      const path = new URL(String(input)).pathname
      if (path === '/api/v1/records/privacy/visibility-snapshot') return new Response(JSON.stringify({ code: 0, data: { items: [], has_more: false } }), { status: 200 })
      if (path === '/api/v1/topics/display/list') {
        const body = JSON.parse(String(init?.body ?? '{}')) as { limit?: number }
        const limit = body.limit ?? 30
        return new Response(JSON.stringify({ code: 0, data: {
          items: allTopics.slice(0, limit),
          has_more: allTopics.length > limit,
          ...(allTopics.length > limit ? { next_offset: limit } : {}),
        } }), { status: 200 })
      }
      if (path === '/api/v1/topics/hierarchy/relations/list') return new Response(JSON.stringify({ code: 0, data: { relations: [] } }), { status: 200 })
      if (path === '/api/v1/records/uncategorized/query') return new Response(JSON.stringify({ code: 0, data: { items: [] } }), { status: 200 })
      throw new Error(`unexpected path: ${path}`)
    }) as typeof fetch
    const runtime = new ServiceRuntime(config, sessions, { async uniqueCode() { return 'secret' } } as StateStore, fetchImpl)
    const privacy = new ArkmePrivacyVisibilityService(runtime)
    const sources = new SourceService(runtime, new ProfileService(runtime), {
      async summary() { return { recordCount: 0, wordsCount: 0, totalSec: 0 } },
      recordItem: makeRecordItem,
    }, privacy)
    const directory = new ConversationDirectoryService(
      runtime,
      sources,
      {} as never,
      async () => ({ items: [] }),
      async () => ({ bytes: Buffer.alloc(0), mimeType: 'image/png', url: '' }),
      () => {},
    )
    Object.assign(directory as unknown as Record<string, unknown>, {
      userId: 42,
      activate: async () => {},
      publish: () => {},
    })
    const host = Object.assign(Object.create(ArkmeService.prototype), {
      config,
      runtime,
      source: sources,
      privacy,
      directory,
    }) as ArkmeService
    try {
      // 1) Persistent sidebar reads 100 topics -> topic #51 has [图片] at send_at=9000.
      const sidebarPage = await host.listSources('send_to_self', { limit: 100 })
      expect(sidebarPage.items.find(item => item.kind === 'send_to_self')?.latestPreview).toBe('[图片]')
      await vi.waitFor(() => { expect(directory.currentSendToSelf(42)?.latestPreview).toBe('[图片]') })

      // 2) Forward picker reads only 50 topics (hasMore: true) -> must NOT overwrite sidebar's [图片].
      const forwardPage = await host.listSources('send_to_self', { limit: 50 })
      expect(forwardPage.hasMore).toBe(true)
      expect(forwardPage.items.find(item => item.kind === 'send_to_self')?.latestPreview).toBe('旧文案50')
      await Promise.resolve()
      expect(directory.currentSendToSelf(42)?.latestPreview).toBe('[图片]')

      // 3) Export topic collector aborts whole export on privacy-snapshot-changed (fail-closed, never silently merging with already-fetched items).
      let calls = 0
      await expect(collectArkmeConversationExportTopics(async cursor => {
        calls += 1
        if (calls === 1) return { directory: 'send_to_self', items: [{ sourceRef: 't1', topicHierarchyKey: 't1', kind: 'topic', displayName: '旧页', latestPreview: '旧明文', activeAtMillis: 1, unreadCount: 0 }], hasMore: true, nextCursor: 'stale-c' }
        expect(cursor).toBe('stale-c')
        throw Object.assign(new Error('内容正在同步，请稍后重试'), { body: { code: 'privacy-snapshot-changed' } })
      })).rejects.toMatchObject({ body: { code: 'privacy-snapshot-changed' } })
      expect(calls).toBe(2)
    } finally {
      directory.dispose()
      runtime.dispose()
    }
  })

  it('converts mid-flight continuation 502 into privacy-snapshot-changed when privacy epoch advances while page 2 is awaiting topics', async () => {
    let releasePage2Topics: (() => void) | undefined
    const fetchImpl = vi.fn(async (input, init) => {
      const path = new URL(String(input)).pathname
      if (path === '/api/v1/records/privacy/visibility-snapshot') {
        return new Response(JSON.stringify({ code: 0, data: { items: [], has_more: false } }), { status: 200 })
      }
      if (path === '/api/v1/topics/display/list') {
        const body = JSON.parse(String(init?.body ?? '{}')) as { offset?: number }
        if (!body.offset) {
          return new Response(JSON.stringify({ code: 0, data: {
            items: [{ topic_core: { topic_uid: 't1', title: '主题一', privacy_state: 1 }, summary: { record_count: 1, latest_send_at: 2000 }, latest_record_core: { record_uid: 'rec-1', send_at: 2000, text_content: '第一页明文', template_kind: 1 } }],
            has_more: true,
            next_offset: 1,
          } }), { status: 200 })
        }
        await new Promise<void>(resolve => { releasePage2Topics = resolve })
        return new Response('bad gateway', { status: 502 })
      }
      if (path === '/api/v1/topics/hierarchy/relations/list') return new Response(JSON.stringify({ code: 0, data: { relations: [] } }), { status: 200 })
      if (path === '/api/v1/records/uncategorized/query') return new Response(JSON.stringify({ code: 0, data: { items: [] } }), { status: 200 })
      throw new Error(`unexpected path: ${path}`)
    }) as typeof fetch
    const runtime = new ServiceRuntime(config, sessions, { async uniqueCode() { return 'secret' } } as StateStore, fetchImpl)
    const privacy = new ArkmePrivacyVisibilityService(runtime)
    const sources = new SourceService(runtime, new ProfileService(runtime), {
      async summary() { return { recordCount: 0, wordsCount: 0, totalSec: 0 } },
      recordItem: makeRecordItem,
    }, privacy)
    const clearSendToSelfPreview = vi.fn(async () => true)
    const host = Object.assign(Object.create(ArkmeService.prototype), {
      config,
      runtime,
      source: sources,
      privacy,
      directory: { rememberSpecial: vi.fn(async () => true), clearSendToSelfPreview },
    }) as ArkmeService
    try {
      const page1 = await host.listSources('send_to_self', { limit: 50 })
      expect(page1.nextCursor).toBeDefined()
      const page2Promise = host.listSources('send_to_self', { limit: 50, cursor: page1.nextCursor })
      await vi.waitFor(() => { expect(releasePage2Topics).toBeDefined() })
      // Another request confirms lock and advances privacy epoch before topics/display/list fails with 502.
      privacy.observeProtectedRecords(42, ['rec-1'])
      releasePage2Topics!()
      await expect(page2Promise).rejects.toMatchObject({ code: 'privacy-snapshot-changed' })
      expect(clearSendToSelfPreview).toHaveBeenCalled()
    } finally {
      runtime.dispose()
    }
  })

  it('observes protected UID from uncategorized/query and clears SSE/persisted sendToSelf preview even when parallel topics/display/list fails while snapshot is still valid', async () => {
    let lockInUncategorized = false
    let failTopics = false
    const persistedPages: ArkmeSourceList[] = []
    const emittedPages: ArkmeSourceList[] = []
    const fetchImpl = vi.fn(async (input) => {
      const path = new URL(String(input)).pathname
      if (path === '/api/v1/records/privacy/visibility-snapshot') {
        // Snapshot remains empty & valid within 30s TTL; no realtime event arrives.
        return new Response(JSON.stringify({ code: 0, data: { items: [], has_more: false } }), { status: 200 })
      }
      if (path === '/api/v1/topics/display/list') {
        if (failTopics) return new Response('topics unavailable', { status: 502 })
        return new Response(JSON.stringify({ code: 0, data: { items: [] } }), { status: 200 })
      }
      if (path === '/api/v1/topics/hierarchy/relations/list') return new Response(JSON.stringify({ code: 0, data: { relations: [] } }), { status: 200 })
      if (path === '/api/v1/records/uncategorized/query') {
        return new Response(JSON.stringify({ code: 0, data: { items: [{
          record_uid: 'rec-secret', send_at: 5000,
          record_core: {
            record_uid: 'rec-secret', send_at: 5000, text_content: '旧未分类明文', template_kind: 1,
            ...(lockInUncategorized ? { content_access_state: 2 } : {}),
          },
        }] } }), { status: 200 })
      }
      throw new Error(`unexpected path: ${path}`)
    }) as typeof fetch
    const runtime = new ServiceRuntime(config, sessions, {
      async uniqueCode() { return 'secret' },
      async writeDirectoryCache(_userId: number, page: ArkmeSourceList) { persistedPages.push(page) },
    } as unknown as StateStore, fetchImpl)
    const privacy = new ArkmePrivacyVisibilityService(runtime)
    const sources = new SourceService(runtime, new ProfileService(runtime), {
      async summary() { return { recordCount: 1, wordsCount: 0, totalSec: 0 } },
      recordItem: makeRecordItem,
    }, privacy)
    const directory = new ConversationDirectoryService(
      runtime,
      sources,
      {} as never,
      async () => ({ items: [] }),
      async () => ({ bytes: Buffer.alloc(0), mimeType: 'image/png', url: '' }),
      page => { emittedPages.push(page) },
    )
    Object.assign(directory as unknown as Record<string, unknown>, {
      userId: 42,
      activate: async () => {},
    })
    const host = Object.assign(Object.create(ArkmeService.prototype), {
      config,
      runtime,
      source: sources,
      privacy,
      directory,
    }) as ArkmeService
    privacy.onPrivacyChange = userId => {
      if (userId !== undefined) (host as unknown as { handleSelfPrivacyChange(id: number): void }).handleSelfPrivacyChange(userId)
    }
    try {
      await host.listSources('send_to_self', { limit: 100 })
      await vi.waitFor(() => { expect(directory.currentSendToSelf(42)?.latestPreview).toBe('旧未分类明文') })

      // Snapshot TTL is STILL valid and no clear() arrived; uncategorized returns content_access_state=2 while topics fails with 502.
      lockInUncategorized = true
      failTopics = true
      await expect(host.listSources('send_to_self', { limit: 100, refresh: true })).rejects.toMatchObject({ code: 'privacy-snapshot-changed' })
      await vi.waitFor(() => { expect(directory.currentSendToSelf(42)?.latestPreview).toBeUndefined() })
      await vi.waitFor(() => { expect(persistedPages.at(-1)?.projection?.sendToSelf?.latestPreview).toBeUndefined() })
      expect(emittedPages.at(-1)?.projection?.sendToSelf?.latestPreview).toBeUndefined()
    } finally {
      directory.dispose()
      runtime.dispose()
    }
  })

  it('immediately observes protected UID from uncategorized/query and clears SSE/persisted preview even if topics fails, summary hangs, and caller aborts', async () => {
    let lockInUncategorized = false
    let failTopics = false
    let hangSummary = false
    let uncategorizedDone = false
    const persistedPages: ArkmeSourceList[] = []
    const emittedPages: ArkmeSourceList[] = []
    const fetchImpl = vi.fn(async (input) => {
      const path = new URL(String(input)).pathname
      if (path === '/api/v1/records/privacy/visibility-snapshot') {
        return new Response(JSON.stringify({ code: 0, data: { items: [], has_more: false } }), { status: 200 })
      }
      if (path === '/api/v1/topics/display/list') {
        if (failTopics) return new Response('topics unavailable', { status: 502 })
        return new Response(JSON.stringify({ code: 0, data: { items: [] } }), { status: 200 })
      }
      if (path === '/api/v1/topics/hierarchy/relations/list') return new Response(JSON.stringify({ code: 0, data: { relations: [] } }), { status: 200 })
      if (path === '/api/v1/records/uncategorized/query') {
        if (lockInUncategorized) uncategorizedDone = true
        return new Response(JSON.stringify({ code: 0, data: { items: [{
          record_uid: 'rec-secret', send_at: 5000,
          record_core: {
            record_uid: 'rec-secret', send_at: 5000, text_content: '未完成摘要前旧明文', template_kind: 1,
            ...(lockInUncategorized ? { content_access_state: 2 } : {}),
          },
        }] } }), { status: 200 })
      }
      throw new Error(`unexpected path: ${path}`)
    }) as typeof fetch
    const runtime = new ServiceRuntime(config, sessions, {
      async uniqueCode() { return 'secret' },
      async writeDirectoryCache(_userId: number, page: ArkmeSourceList) { persistedPages.push(page) },
    } as unknown as StateStore, fetchImpl)
    const privacy = new ArkmePrivacyVisibilityService(runtime)
    let releaseSummary: (() => void) | undefined
    const sources = new SourceService(runtime, new ProfileService(runtime), {
      async summary() {
        if (hangSummary) await new Promise<void>(resolve => { releaseSummary = resolve })
        return { recordCount: 1, wordsCount: 0, totalSec: 0 }
      },
      recordItem: makeRecordItem,
    }, privacy)
    const directory = new ConversationDirectoryService(
      runtime,
      sources,
      {} as never,
      async () => ({ items: [] }),
      async () => ({ bytes: Buffer.alloc(0), mimeType: 'image/png', url: '' }),
      page => { emittedPages.push(page) },
    )
    Object.assign(directory as unknown as Record<string, unknown>, {
      userId: 42,
      activate: async () => {},
    })
    const host = Object.assign(Object.create(ArkmeService.prototype), {
      config,
      runtime,
      source: sources,
      privacy,
      directory,
    }) as ArkmeService
    privacy.onPrivacyChange = userId => {
      if (userId !== undefined) (host as unknown as { handleSelfPrivacyChange(id: number): void }).handleSelfPrivacyChange(userId)
    }
    try {
      await host.listSources('send_to_self', { limit: 100 })
      await vi.waitFor(() => { expect(directory.currentSendToSelf(42)?.latestPreview).toBe('未完成摘要前旧明文') })

      // topics fails 502, summary hangs, uncategorized resolves with content_access_state=2:
      // even without caller abort, listSources fails fast with privacy-snapshot-changed and clears SSE/persisted preview.
      lockInUncategorized = true
      failTopics = true
      hangSummary = true
      await expect(host.listSources('send_to_self', { limit: 100, refresh: true })).rejects.toMatchObject({
        code: 'privacy-snapshot-changed',
      })
      expect(uncategorizedDone).toBe(true)
      await vi.waitFor(() => { expect(directory.currentSendToSelf(42)?.latestPreview).toBeUndefined() })
      await vi.waitFor(() => { expect(persistedPages.at(-1)?.projection?.sendToSelf?.latestPreview).toBeUndefined() })
      expect(emittedPages.at(-1)?.projection?.sendToSelf?.latestPreview).toBeUndefined()
    } finally {
      releaseSummary?.()
      directory.dispose()
      runtime.dispose()
    }
  })

  it('fails fast on topics 502 without waiting for a hung summary request when no privacy change occurs', async () => {
    let failTopics = false
    let hangSummary = false
    let releaseSummary: (() => void) | undefined
    const fetchImpl = vi.fn(async (input) => {
      const path = new URL(String(input)).pathname
      if (path === '/api/v1/records/privacy/visibility-snapshot') {
        return new Response(JSON.stringify({ code: 0, data: { items: [], has_more: false } }), { status: 200 })
      }
      if (path === '/api/v1/topics/display/list') {
        if (failTopics) return new Response('topics unavailable', { status: 502 })
        return new Response(JSON.stringify({ code: 0, data: { items: [] } }), { status: 200 })
      }
      if (path === '/api/v1/topics/hierarchy/relations/list') return new Response(JSON.stringify({ code: 0, data: { relations: [] } }), { status: 200 })
      if (path === '/api/v1/records/uncategorized/query') return new Response(JSON.stringify({ code: 0, data: { items: [] } }), { status: 200 })
      throw new Error(`unexpected path: ${path}`)
    }) as typeof fetch
    const runtime = new ServiceRuntime(config, sessions, { async uniqueCode() { return 'secret' } } as StateStore, fetchImpl)
    const privacy = new ArkmePrivacyVisibilityService(runtime)
    const sources = new SourceService(runtime, new ProfileService(runtime), {
      async summary() {
        if (hangSummary) await new Promise<void>(resolve => { releaseSummary = resolve })
        return { recordCount: 0, wordsCount: 0, totalSec: 0 }
      },
      recordItem: makeRecordItem,
    }, privacy)
    try {
      await sources.listSources('send_to_self', { limit: 100 })
      failTopics = true
      hangSummary = true
      const started = Date.now()
      await expect(sources.listSources('send_to_self', { limit: 100, refresh: true })).rejects.toMatchObject({
        code: 'arkme-http-error',
        httpStatus: 502,
      })
      expect(Date.now() - started).toBeLessThan(1_000)
    } finally {
      releaseSummary?.()
      runtime.dispose()
    }
  })

  it('keeps existing SQLite self_feed_locks intact when incremental observeProtectedRecords runs after privacy.clear()', async () => {
    const db = new DatabaseSync(':memory:')
    const selfFeed = new SelfFeedCache(db)
    let snapshotItems = [{ record_uid: 'rec-existing-lock' }]
    const fetchImpl = vi.fn(async (input) => {
      const path = new URL(String(input)).pathname
      if (path === '/api/v1/records/privacy/visibility-snapshot') {
        return new Response(JSON.stringify({ code: 0, data: { items: snapshotItems, has_more: false } }), { status: 200 })
      }
      throw new Error(`unexpected path: ${path}`)
    }) as typeof fetch
    const runtime = new ServiceRuntime(config, sessions, {
      async uniqueCode() { return 'secret' },
      selfFeed,
    } as unknown as StateStore, fetchImpl)
    const privacy = new ArkmePrivacyVisibilityService(runtime)
    try {
      const session = (await sessions.read())!
      await privacy.lockedRecordUidsSnapshot(session)
      const ticket = selfFeed.reserve('prod', 42)
      selfFeed.commit('prod', 42, ticket, undefined, {
        items: [
          timelineItem('rec-new-lock', 9000, { version: 1, textContent: '将被新锁' }),
          timelineItem('rec-public', 5000, { version: 1, textContent: '公开可见' }),
        ],
        hasMore: false,
      })
      expect(selfFeed.lockedSubset('prod', 42, ['rec-existing-lock', 'rec-new-lock'])).toEqual(new Set(['rec-existing-lock']))

      // Realtime invalidation clears in-memory locks while SQLite retains rec-existing-lock.
      privacy.clear(42)
      expect(privacy.knownLocks(42)).toBeUndefined()

      // An in-flight query reports a newly protected record before the next full snapshot arrives.
      expect(privacy.observeProtectedRecords(42, ['rec-new-lock'])).toBe(true)
      // Existing persisted lock MUST remain enforced alongside the new lock, and rec-new-lock must be purged from rows.
      expect(selfFeed.lockedSubset('prod', 42, ['rec-existing-lock', 'rec-new-lock'])).toEqual(new Set(['rec-existing-lock', 'rec-new-lock']))
      expect(selfFeed.hiddenLocalSubset('prod', 42, ['rec-existing-lock', 'rec-new-lock', 'rec-public'])).toEqual(new Set(['rec-existing-lock', 'rec-new-lock']))
      expect(selfFeed.read('prod', 42, undefined, 10).map(item => item.itemUid)).toEqual(['rec-public'])

      // Only a subsequent complete full snapshot may remove unlocked UIDs.
      snapshotItems = [{ record_uid: 'rec-new-lock' }]
      await privacy.lockedRecordUidsSnapshot(session)
      expect(selfFeed.lockedSubset('prod', 42, ['rec-existing-lock', 'rec-new-lock'])).toEqual(new Set(['rec-new-lock']))
    } finally {
      runtime.dispose()
      db.close()
    }
  })

  it('reconciles truncated 100-topic directory with global timeline authority, withdraws empty timeline head, and drops stale preview after directory invalidation', async () => {
    const db = new DatabaseSync(':memory:')
    const selfFeed = new SelfFeedCache(db)
    const fetchImpl = vi.fn(async (input) => {
      const path = new URL(String(input)).pathname
      if (path === '/api/v1/records/privacy/visibility-snapshot') return new Response(JSON.stringify({ code: 0, data: { items: [], has_more: false } }), { status: 200 })
      if (path === '/api/v1/topics/display/list') {
        return new Response(JSON.stringify({ code: 0, data: {
          items: [{ topic_core: { topic_uid: 't-1', title: '公开主题', privacy_state: 1 }, summary: { record_count: 1, latest_send_at: 5000 }, latest_record_core: { record_uid: 'rec-public', send_at: 5000, text_content: '较旧公开文案', template_kind: 1 } }],
          has_more: true,
          next_offset: 100,
        } }), { status: 200 })
      }
      if (path === '/api/v1/topics/hierarchy/relations/list') return new Response(JSON.stringify({ code: 0, data: { relations: [] } }), { status: 200 })
      if (path === '/api/v1/records/uncategorized/query') return new Response(JSON.stringify({ code: 0, data: { items: [] } }), { status: 200 })
      throw new Error(`unexpected path: ${path}`)
    }) as typeof fetch
    const runtime = new ServiceRuntime(config, sessions, {
      async uniqueCode() { return 'secret' },
      selfFeed,
      async listPending() { return [] },
    } as unknown as StateStore, fetchImpl)
    const privacy = new ArkmePrivacyVisibilityService(runtime)
    const sources = new SourceService(runtime, new ProfileService(runtime), {
      async summary() { return { recordCount: 0, wordsCount: 0, totalSec: 0 } },
      recordItem: makeRecordItem,
    }, privacy)
    const directory = new ConversationDirectoryService(
      runtime,
      sources,
      {} as never,
      async () => ({ items: [] }),
      async () => ({ bytes: Buffer.alloc(0), mimeType: 'image/png', url: '' }),
      () => {},
    )
    Object.assign(directory as unknown as Record<string, unknown>, {
      userId: 42,
      activate: async () => {},
      publish: () => {},
    })
    const selfRef = await sources.sealSourceRef(42, 'send_to_self', 'all', '发给自己')
    const selfSource: ArkmeSourceItem = {
      kind: 'send_to_self', sourceRef: selfRef, displayName: '发给自己', activeAtMillis: 5000, unreadCount: 0, latestPreview: '较旧公开文案',
    }
    let feedState: 'topic-101-image' | 'older-public' | 'empty' = 'topic-101-image'
    const host = Object.assign(Object.create(ArkmeService.prototype), {
      config,
      runtime,
      source: sources,
      privacy,
      directory,
      messageSync: { preferConversation() {} },
      chat: {
        readSource: vi.fn(async () => ({
          source: selfSource,
          items: feedState === 'topic-101-image'
            ? [timelineItem('rec-topic-101', 9000, {
              version: 1,
              textContent: '',
              contentBlocks: [{ kind: 'image', mediaRef: 'img-101', label: 'a.jpg' }],
            })]
            : feedState === 'older-public'
              ? [timelineItem('rec-public', 5000, { version: 1, textContent: '较旧公开文案' })]
              : [],
          hasMore: false,
        })),
      },
      withSelfRoleSnapshots: async (page: unknown) => page,
    }) as ArkmeService
    try {
      // 1) Global timeline confirms topic #101 image at 9000ms; subsequent truncated 100-topic directory (5000ms) MUST preserve [图片].
      await host.readSource(selfRef, { limit: 40 })
      await vi.waitFor(() => { expect(directory.currentSendToSelf(42)?.latestPreview).toBe('[图片]') })
      const truncatedPage = await host.listSources('send_to_self', { limit: 100, refresh: true })
      expect(truncatedPage.items.find(item => item.kind === 'send_to_self')?.latestPreview).toBe('[图片]')
      expect(directory.currentSendToSelf(42)?.latestPreview).toBe('[图片]')
      expect(directory.currentSendToSelf(42)?.activeAtMillis).toBe(9000)

      // 2) Topic #101 turns private without realtime notice or record lock change -> authoritative timeline head rolls back to 5000ms.
      feedState = 'older-public'
      await host.readSource(selfRef, { limit: 40 })
      await vi.waitFor(() => { expect(directory.currentSendToSelf(42)?.latestPreview).toBe('较旧公开文案') })
      expect(directory.currentSendToSelf(42)?.activeAtMillis).toBe(5000)

      // 3) Only visible topic turns private without record lock change -> authoritative empty timeline head explicitly withdraws plaintext,
      // and a same-epoch truncated directory refresh MUST NOT resurrect stale positive-timestamp preview.
      feedState = 'empty'
      await host.readSource(selfRef, { limit: 40 })
      await vi.waitFor(() => { expect(directory.currentSendToSelf(42)?.latestPreview).toBeUndefined() })
      expect(directory.currentSendToSelf(42)?.activeAtMillis).toBe(0)
      const sameEpochAfterEmpty = await host.listSources('send_to_self', { limit: 100, refresh: true })
      expect(sameEpochAfterEmpty.items.find(item => item.kind === 'send_to_self')?.latestPreview).toBeUndefined()
      expect(sameEpochAfterEmpty.items.find(item => item.kind === 'send_to_self')?.activeAtMillis).toBe(0)
      expect(directory.currentSendToSelf(42)?.latestPreview).toBeUndefined()

      // 4) After topic directory invalidation clears stale timeline authority, truncated refresh adopts the new page-1 aggregate.
      await directory.rememberSpecial({ sendToSelf: { ...selfSource, activeAtMillis: 9000, latestPreview: '私密前主题明文' } }, 42)
      sources.invalidateSourceListCache(42, 'send_to_self')
      const refreshedAfterInvalidate = await host.listSources('send_to_self', { limit: 100, refresh: true })
      expect(refreshedAfterInvalidate.items.find(item => item.kind === 'send_to_self')?.latestPreview).toBe('较旧公开文案')
      await vi.waitFor(() => { expect(directory.currentSendToSelf(42)?.latestPreview).toBe('较旧公开文案') })
    } finally {
      directory.dispose()
      runtime.dispose()
      db.close()
    }
  })

  it('rejects continuation pages after independent topic-directory invalidation (both between pages and while page 2 is in flight) and restarts cleanly', async () => {
    let topicsVersion = 1
    let holdPage2 = false
    let releasePage2: (() => void) | undefined
    const fetchImpl = vi.fn(async (input, init) => {
      const path = new URL(String(input)).pathname
      if (path === '/api/v1/records/privacy/visibility-snapshot') return new Response(JSON.stringify({ code: 0, data: { items: [], has_more: false } }), { status: 200 })
      if (path === '/api/v1/topics/hierarchy/relations/list') return new Response(JSON.stringify({ code: 0, data: { relations: [] } }), { status: 200 })
      if (path === '/api/v1/records/uncategorized/query') return new Response(JSON.stringify({ code: 0, data: { items: [] } }), { status: 200 })
      if (path === '/api/v1/topics/display/list') {
        const body = JSON.parse(String(init?.body ?? '{}')) as { offset?: number }
        if ((body.offset ?? 0) > 0) {
          if (holdPage2) {
            await new Promise<void>(resolve => { releasePage2 = resolve })
          }
          return new Response(JSON.stringify({ code: 0, data: {
            items: [{ topic_core: { topic_uid: 't-2', title: `主题二-v${topicsVersion}`, privacy_state: 1 }, summary: { record_count: 1, latest_send_at: 2000 }, latest_record_core: { record_uid: 'r-2', send_at: 2000, text_content: `二页-v${topicsVersion}`, template_kind: 1 } }],
            has_more: false,
          } }), { status: 200 })
        }
        return new Response(JSON.stringify({ code: 0, data: {
          items: [{ topic_core: { topic_uid: 't-1', title: `主题一-v${topicsVersion}`, privacy_state: 1 }, summary: { record_count: 1, latest_send_at: 3000 }, latest_record_core: { record_uid: 'r-1', send_at: 3000, text_content: `首页-v${topicsVersion}`, template_kind: 1 } }],
          has_more: true,
          next_offset: 100,
        } }), { status: 200 })
      }
      throw new Error(`unexpected path: ${path}`)
    }) as typeof fetch
    const runtime = new ServiceRuntime(config, sessions, { async uniqueCode() { return 'secret' } } as StateStore, fetchImpl)
    const privacy = new ArkmePrivacyVisibilityService(runtime)
    const sources = new SourceService(runtime, new ProfileService(runtime), {
      async summary() { return { recordCount: 0, wordsCount: 0, totalSec: 0 } },
      recordItem: makeRecordItem,
    }, privacy)
    const host = Object.assign(Object.create(ArkmeService.prototype), {
      config,
      runtime,
      source: sources,
      privacy,
      directory: { rememberSpecial: vi.fn(async () => true), clearSendToSelfPreview: vi.fn(async () => true) },
    }) as ArkmeService
    try {
      // Case A: Topic directory invalidation happens AFTER page 1 completes (without record lock change).
      let invalidatedBetween = false
      const cache = new SelfTopicDirectoryCache(
        42,
        'prod',
        async (cursor, signal, refresh) => {
          if (cursor !== undefined && !invalidatedBetween) {
            invalidatedBetween = true
            topicsVersion = 2
            sources.invalidateSourceListCache(42, 'send_to_self')
          }
          return await host.listSources('send_to_self', {
            limit: 100,
            ...(cursor ? { cursor } : {}),
            ...(refresh ? { refresh: true } : {}),
            signal,
          })
        },
        () => undefined,
        () => {},
      )
      await cache.ensure(true)
      expect(cache.getSnapshot().complete).toBe(true)
      expect(cache.getSnapshot().sources.filter(item => item.kind === 'topic').map(item => item.latestPreview)).toEqual(['首页-v2', '二页-v2'])
      cache.dispose()

      // Case B: Topic directory invalidation happens WHILE page 2 is already in flight.
      sources.invalidateSourceListCache(42, 'send_to_self')
      const freshPage1 = await sources.listSources('send_to_self', { limit: 100, refresh: true })
      holdPage2 = true
      const inFlightPage2 = sources.listSources('send_to_self', { limit: 100, cursor: freshPage1.nextCursor })
      await vi.waitFor(() => { expect(releasePage2).toBeDefined() })
      sources.invalidateSourceListCache(42, 'send_to_self')
      releasePage2!()
      await expect(inFlightPage2).rejects.toMatchObject({ code: 'privacy-snapshot-changed' })
    } finally {
      runtime.dispose()
    }
  })

  it('hard-invalidates mounted SelfTopicDirectoryCache and persisted navigation cache when Host proactively discovers a privacy lock, without flickering sidebar preview on normal invalidateSelfFeed', async () => {
    const storage = new Map<string, string>()
    const originalWindow = (globalThis as { window?: unknown }).window
    Object.defineProperty(globalThis, 'window', {
      configurable: true,
      value: {
        localStorage: {
          getItem: (key: string) => storage.get(key) ?? null,
          setItem: (key: string, value: string) => { storage.set(key, value) },
          removeItem: (key: string) => { storage.delete(key) },
        },
      },
    })
    let lockRecord = false
    const emittedEvents: Array<{ type: string; projection?: string; hard?: boolean; accountScope?: string }> = []
    const fetchImpl = vi.fn(async (input) => {
      const path = new URL(String(input)).pathname
      if (path === '/api/v1/records/privacy/visibility-snapshot') return new Response(JSON.stringify({ code: 0, data: { items: [], has_more: false } }), { status: 200 })
      if (path === '/api/v1/topics/hierarchy/relations/list') return new Response(JSON.stringify({ code: 0, data: { relations: [] } }), { status: 200 })
      if (path === '/api/v1/topics/display/list') return new Response(JSON.stringify({ code: 0, data: { items: [] } }), { status: 200 })
      if (path === '/api/v1/records/uncategorized/query') {
        return new Response(JSON.stringify({ code: 0, data: { items: [{
          record_uid: 'rec-1', send_at: 5000,
          record_core: {
            record_uid: 'rec-1', send_at: 5000, text_content: '旧公开明文', template_kind: 1,
            ...(lockRecord ? { content_access_state: 2 } : {}),
          },
        }] } }), { status: 200 })
      }
      throw new Error(`unexpected path: ${path}`)
    }) as typeof fetch
    const runtime = new ServiceRuntime(config, sessions, { async uniqueCode() { return 'secret' } } as StateStore, fetchImpl)
    const privacy = new ArkmePrivacyVisibilityService(runtime)
    const sources = new SourceService(runtime, new ProfileService(runtime), {
      async summary() { return { recordCount: 1, wordsCount: 0, totalSec: 0 } },
      recordItem: makeRecordItem,
    }, privacy)
    const clearSendToSelfPreview = vi.fn(async () => true)
    let revision = 0
    const host = Object.assign(Object.create(ArkmeService.prototype), {
      config,
      runtime,
      source: sources,
      privacy,
      directory: { rememberSpecial: vi.fn(async () => true), clearSendToSelfPreview },
      realtime: {
        nextChatClientRevision: () => ++revision,
        emitChatClientEvent: (event: { type: string; projection?: string; hard?: boolean; accountScope?: string }) => {
          emittedEvents.push(event)
          if (event.type === 'projection-invalidated' && event.projection === 'topic-directory'
            && (event.accountScope === undefined || event.accountScope === 'prod:42')) {
            invalidateSelfTopicDirectories(event.hard === true, event.hard === true ? 42 : undefined)
          }
        },
      },
    }) as ArkmeService
    privacy.onPrivacyChange = userId => {
      if (userId !== undefined) (host as unknown as { handleSelfPrivacyChange(id: number): void }).handleSelfPrivacyChange(userId)
    }
    try {
      // Seed mounted SelfTopicDirectoryCache and persisted navigation-cache with old plaintext.
      writeNavigationCache({
        version: 1,
        userId: 42,
        directory: 'root',
        sources: {
          send_to_self: [{
            kind: 'topic', sourceRef: 'topic-secret', topicHierarchyKey: 'k-secret', displayName: '私密主题',
            latestPreview: '目录里的旧明文', activeAtMillis: 5000, unreadCount: 0,
          }],
        },
        selfTopics: { environment: 'prod', complete: true, refreshedAtMillis: Date.now() },
        updatedAtMillis: Date.now(),
      })
      resetSelfTopicDirectories()
      const mountedCache = selfTopicDirectory(42, 'prod')
      // Unverified disk topic rows are withheld on cold start; persisted navigation-cache still holds metadata until hard invalidation.
      expect(mountedCache.getSnapshot().sources).toEqual([])
      expect(readNavigationCache(42)?.sources.send_to_self?.[0]?.sourceRef).toBe('topic-secret')
      expect(readNavigationCache(42)?.sources.send_to_self?.[0]?.latestPreview).toBeUndefined()

      // Normal privacy.clear(42) (as triggered by normal record send/receive) MUST NOT eagerly wipe sidebar preview.
      privacy.clear(42)
      expect(clearSendToSelfPreview).not.toHaveBeenCalled()
      expect(emittedEvents).toHaveLength(0)

      // Independent sources.list discovers protected record -> Host clears sidebar preview AND hard-invalidates topic directory cache & navigation cache.
      lockRecord = true
      await host.listSources('send_to_self', { limit: 100, refresh: true }).catch(() => undefined)
      await vi.waitFor(() => {
        expect(emittedEvents).toContainEqual(expect.objectContaining({
          type: 'projection-invalidated',
          projection: 'topic-directory',
          hard: true,
          accountScope: 'prod:42',
        }))
      })
      expect(clearSendToSelfPreview).toHaveBeenCalled()
      expect(mountedCache.getSnapshot().sources).toEqual([])
      expect(readNavigationCache(42)?.sources.send_to_self).toEqual([])
    } finally {
      resetSelfTopicDirectories()
      if (originalWindow === undefined) {
        delete (globalThis as { window?: unknown }).window
      } else {
        Object.defineProperty(globalThis, 'window', { configurable: true, value: originalWindow })
      }
      runtime.dispose()
    }
  })

  it('delivers staleInvalidated and selfPrivacyEpoch via internalMeta to concurrent SharedReadGroup joiners as well as the flight creator', async () => {
    let releaseTopics: (() => void) | undefined
    const fetchImpl = vi.fn(async (input) => {
      const path = new URL(String(input)).pathname
      if (path === '/api/v1/records/privacy/visibility-snapshot') return new Response(JSON.stringify({ code: 0, data: { items: [], has_more: false } }), { status: 200 })
      if (path === '/api/v1/topics/hierarchy/relations/list') return new Response(JSON.stringify({ code: 0, data: { relations: [] } }), { status: 200 })
      if (path === '/api/v1/records/uncategorized/query') return new Response(JSON.stringify({ code: 0, data: { items: [] } }), { status: 200 })
      if (path === '/api/v1/topics/display/list') {
        await new Promise<void>(resolve => { releaseTopics = resolve })
        return new Response(JSON.stringify({ code: 0, data: { items: [] } }), { status: 200 })
      }
      throw new Error(`unexpected path: ${path}`)
    }) as typeof fetch
    const runtime = new ServiceRuntime(config, sessions, { async uniqueCode() { return 'secret' } } as StateStore, fetchImpl)
    const privacy = new ArkmePrivacyVisibilityService(runtime)
    const sources = new SourceService(runtime, new ProfileService(runtime), {
      async summary() { return { recordCount: 0, wordsCount: 0, totalSec: 0 } },
      recordItem: makeRecordItem,
    }, privacy)
    try {
      const creatorMeta: { selfPrivacyEpoch?: string; selfDirectoryEpoch?: number; staleInvalidated?: boolean } = {}
      const joinerMeta: { selfPrivacyEpoch?: string; selfDirectoryEpoch?: number; staleInvalidated?: boolean } = {}
      const creatorRead = sources.listSources('send_to_self', { limit: 100, internalMeta: creatorMeta })
      const joinerRead = sources.listSources('send_to_self', { limit: 100, internalMeta: joinerMeta })
      await vi.waitFor(() => { expect(releaseTopics).toBeDefined() })
      sources.invalidateSourceListCache(42, 'send_to_self')
      releaseTopics!()
      await Promise.all([creatorRead, joinerRead])
      expect(creatorMeta.staleInvalidated).toBe(true)
      expect(joinerMeta.staleInvalidated).toBe(true)
      expect(joinerMeta.selfPrivacyEpoch).toBe(creatorMeta.selfPrivacyEpoch)
    } finally {
      runtime.dispose()
    }
  })

  it('preserves diff baseline across privacy.clear() so unchanged non-empty lock reloads do not trigger sidebar flicker or hard topic-directory invalidation', async () => {
    let lockedIds = ['rec-existing-lock']
    const emittedEvents: Array<{ type: string; projection?: string; hard?: boolean; accountScope?: string }> = []
    const fetchImpl = vi.fn(async (input) => {
      const path = new URL(String(input)).pathname
      if (path === '/api/v1/records/privacy/visibility-snapshot') {
        return new Response(JSON.stringify({ code: 0, data: { items: lockedIds.map(id => ({ record_uid: id })), has_more: false } }), { status: 200 })
      }
      if (path === '/api/v1/topics/hierarchy/relations/list') return new Response(JSON.stringify({ code: 0, data: { relations: [] } }), { status: 200 })
      if (path === '/api/v1/topics/display/list') return new Response(JSON.stringify({ code: 0, data: { items: [] } }), { status: 200 })
      if (path === '/api/v1/records/uncategorized/query') {
        return new Response(JSON.stringify({ code: 0, data: { items: [{
          record_uid: 'rec-public', send_at: 5000,
          record_core: { record_uid: 'rec-public', send_at: 5000, text_content: '常态公开预览', template_kind: 1 },
        }] } }), { status: 200 })
      }
      throw new Error(`unexpected path: ${path}`)
    }) as typeof fetch
    const runtime = new ServiceRuntime(config, sessions, { async uniqueCode() { return 'secret' } } as StateStore, fetchImpl)
    const privacy = new ArkmePrivacyVisibilityService(runtime)
    const sources = new SourceService(runtime, new ProfileService(runtime), {
      async summary() { return { recordCount: 1, wordsCount: 0, totalSec: 0 } },
      recordItem: makeRecordItem,
    }, privacy)
    const clearSendToSelfPreview = vi.fn(async () => true)
    let revision = 0
    const host = Object.assign(Object.create(ArkmeService.prototype), {
      config,
      runtime,
      source: sources,
      privacy,
      directory: { rememberSpecial: vi.fn(async () => true), clearSendToSelfPreview },
      realtime: {
        nextChatClientRevision: () => ++revision,
        emitChatClientEvent: (event: { type: string; projection?: string; hard?: boolean; accountScope?: string }) => {
          emittedEvents.push(event)
        },
      },
    }) as ArkmeService
    privacy.onPrivacyChange = userId => {
      if (userId !== undefined) (host as unknown as { handleSelfPrivacyChange(id: number): void }).handleSelfPrivacyChange(userId)
    }
    try {
      // Cold start loads non-empty lock set once.
      await host.listSources('send_to_self', { limit: 100 })
      await new Promise(resolve => setTimeout(resolve, 10))
      clearSendToSelfPreview.mockClear()
      emittedEvents.length = 0

      // Normal record create/receive runs privacy.clear(42) and reloads the EXACT SAME lock set -> ZERO flicker / ZERO hard event!
      privacy.clear(42)
      const reloaded = await host.listSources('send_to_self', { limit: 100, refresh: true })
      await new Promise(resolve => setTimeout(resolve, 10))
      expect(reloaded.items.find(item => item.kind === 'send_to_self')?.latestPreview).toBe('常态公开预览')
      expect(clearSendToSelfPreview).not.toHaveBeenCalled()
      expect(emittedEvents).toHaveLength(0)

      // When lock set genuinely changes, hard invalidation and sidebar clear STILL fire.
      lockedIds = ['rec-existing-lock', 'rec-newly-locked']
      privacy.clear(42)
      await host.listSources('send_to_self', { limit: 100, refresh: true })
      await vi.waitFor(() => {
        expect(emittedEvents).toContainEqual(expect.objectContaining({
          type: 'projection-invalidated',
          projection: 'topic-directory',
          hard: true,
          accountScope: 'prod:42',
        }))
      })
      expect(clearSendToSelfPreview).toHaveBeenCalled()
    } finally {
      runtime.dispose()
    }
  })

  it('keeps page-1 timeline-aligned send_to_self preview intact across multi-page SelfTopicDirectoryCache scans and persistence', async () => {
    const db = new DatabaseSync(':memory:')
    const selfFeed = new SelfFeedCache(db)
    const fetchImpl = vi.fn(async (input, init) => {
      const path = new URL(String(input)).pathname
      if (path === '/api/v1/records/privacy/visibility-snapshot') return new Response(JSON.stringify({ code: 0, data: { items: [], has_more: false } }), { status: 200 })
      if (path === '/api/v1/topics/hierarchy/relations/list') return new Response(JSON.stringify({ code: 0, data: { relations: [] } }), { status: 200 })
      if (path === '/api/v1/records/uncategorized/query') return new Response(JSON.stringify({ code: 0, data: { items: [] } }), { status: 200 })
      if (path === '/api/v1/topics/display/list') {
        const body = JSON.parse(String(init?.body ?? '{}')) as { offset?: number }
        if ((body.offset ?? 0) > 0) {
          return new Response(JSON.stringify({ code: 0, data: {
            items: [{ topic_core: { topic_uid: 't-101', title: '主题101', privacy_state: 1 }, summary: { record_count: 1, latest_send_at: 9000 }, latest_record_core: { record_uid: 'rec-101', send_at: 9000, text_content: '', template_kind: 2 } }],
            has_more: false,
          } }), { status: 200 })
        }
        return new Response(JSON.stringify({ code: 0, data: {
          items: [{ topic_core: { topic_uid: 't-1', title: '主题1', privacy_state: 1 }, summary: { record_count: 1, latest_send_at: 5000 }, latest_record_core: { record_uid: 'rec-1', send_at: 5000, text_content: '首页旧文案', template_kind: 1 } }],
          has_more: true,
          next_offset: 100,
        } }), { status: 200 })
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
      async summary() { return { recordCount: 0, wordsCount: 0, totalSec: 0 } },
      recordItem: makeRecordItem,
    }, privacy)
    const directory = new ConversationDirectoryService(
      runtime, sources, {} as never, async () => ({ items: [] }),
      async () => ({ bytes: Buffer.alloc(0), mimeType: 'image/png', url: '' }), () => {},
    )
    Object.assign(directory as unknown as Record<string, unknown>, { userId: 42, activate: async () => {}, publish: () => {} })
    const selfRef = await sources.sealSourceRef(42, 'send_to_self', 'all', '发给自己')
    const selfSource: ArkmeSourceItem = { kind: 'send_to_self', sourceRef: selfRef, displayName: '发给自己', activeAtMillis: 0, unreadCount: 0 }
    const host = Object.assign(Object.create(ArkmeService.prototype), {
      config, runtime, source: sources, privacy, directory,
      messageSync: { preferConversation() {} },
      chat: {
        readSource: vi.fn(async () => ({
          source: selfSource,
          items: [timelineItem('rec-101', 9000, { version: 1, textContent: '', contentBlocks: [{ kind: 'image', mediaRef: 'img-101', label: 'a.jpg' }] })],
          hasMore: false,
        })),
      },
      withSelfRoleSnapshots: async (page: unknown) => page,
    }) as ArkmeService
    let persisted: { sources?: { send_to_self?: ArkmeSourceItem[] } } | undefined
    try {
      await host.readSource(selfRef, { limit: 40 })
      await vi.waitFor(() => { expect(directory.currentSendToSelf(42)?.latestPreview).toBe('[图片]') })
      const cache = new SelfTopicDirectoryCache(
        42, 'prod',
        async (cursor, signal, refresh) => await host.listSources('send_to_self', {
          limit: 100, ...(cursor ? { cursor } : {}), ...(refresh ? { refresh: true } : {}), signal,
        }),
        () => undefined,
        value => { persisted = value },
      )
      await cache.ensure(true)
      expect(cache.getSnapshot().complete).toBe(true)
      expect(cache.getSnapshot().sources.find(item => item.kind === 'send_to_self')).toMatchObject({
        latestPreview: '[图片]',
        activeAtMillis: 9000,
      })
      expect(persisted?.sources?.send_to_self?.find(item => item.kind === 'send_to_self')).toMatchObject({
        activeAtMillis: 9000,
      })
      expect(persisted?.sources?.send_to_self?.find(item => item.kind === 'send_to_self')?.latestPreview).toBeUndefined()
      cache.dispose()
    } finally {
      directory.dispose()
      runtime.dispose()
      db.close()
    }
  })

  it('rejects a continuation page at the ArkmeService boundary when selfDirectoryEpoch advances right after SourceService returns', async () => {
    const fetchImpl = vi.fn(async (input, init) => {
      const path = new URL(String(input)).pathname
      if (path === '/api/v1/records/privacy/visibility-snapshot') return new Response(JSON.stringify({ code: 0, data: { items: [], has_more: false } }), { status: 200 })
      if (path === '/api/v1/topics/hierarchy/relations/list') return new Response(JSON.stringify({ code: 0, data: { relations: [] } }), { status: 200 })
      if (path === '/api/v1/records/uncategorized/query') return new Response(JSON.stringify({ code: 0, data: { items: [] } }), { status: 200 })
      if (path === '/api/v1/topics/display/list') {
        const body = JSON.parse(String(init?.body ?? '{}')) as { offset?: number }
        if ((body.offset ?? 0) > 0) {
          return new Response(JSON.stringify({ code: 0, data: { items: [{ topic_core: { topic_uid: 't-2', title: '二页主题', privacy_state: 1 }, summary: { record_count: 1, latest_send_at: 2000 } }], has_more: false } }), { status: 200 })
        }
        return new Response(JSON.stringify({ code: 0, data: { items: [{ topic_core: { topic_uid: 't-1', title: '一页主题', privacy_state: 1 }, summary: { record_count: 1, latest_send_at: 3000 } }], has_more: true, next_offset: 100 } }), { status: 200 })
      }
      throw new Error(`unexpected path: ${path}`)
    }) as typeof fetch
    const runtime = new ServiceRuntime(config, sessions, { async uniqueCode() { return 'secret' } } as StateStore, fetchImpl)
    const privacy = new ArkmePrivacyVisibilityService(runtime)
    const sources = new SourceService(runtime, new ProfileService(runtime), {
      async summary() { return { recordCount: 0, wordsCount: 0, totalSec: 0 } },
      recordItem: makeRecordItem,
    }, privacy)
    const originalListSources = sources.listSources.bind(sources)
    vi.spyOn(sources, 'listSources').mockImplementation(async (dir, opts) => {
      const result = await originalListSources(dir, opts)
      if (dir === 'send_to_self' && opts?.cursor !== undefined) {
        // Simulate independent directory invalidation landing between SourceService return and ArkmeService handoff.
        sources.invalidateSourceListCache(42, 'send_to_self')
      }
      return result
    })
    const host = Object.assign(Object.create(ArkmeService.prototype), {
      config, runtime, source: sources, privacy,
      directory: { rememberSpecial: vi.fn(async () => true), clearSendToSelfPreview: vi.fn(async () => true) },
    }) as ArkmeService
    try {
      const page1 = await host.listSources('send_to_self', { limit: 100 })
      await expect(host.listSources('send_to_self', { limit: 100, cursor: page1.nextCursor })).rejects.toMatchObject({
        code: 'privacy-snapshot-changed',
      })
    } finally {
      runtime.dispose()
    }
  })

  it('deduplicates hard topic-directory invalidations across repeated snapshot 502 failures and skips broadcast on caller abort', async () => {
    let failSnapshot = true
    const emittedEvents: Array<{ type: string; projection?: string; hard?: boolean }> = []
    const fetchImpl = vi.fn(async (input) => {
      const path = new URL(String(input)).pathname
      if (path === '/api/v1/records/privacy/visibility-snapshot') {
        if (failSnapshot) return new Response('snapshot down', { status: 502 })
        return new Response(JSON.stringify({ code: 0, data: { items: [], has_more: false } }), { status: 200 })
      }
      if (path === '/api/v1/topics/hierarchy/relations/list') return new Response(JSON.stringify({ code: 0, data: { relations: [] } }), { status: 200 })
      if (path === '/api/v1/topics/display/list') return new Response(JSON.stringify({ code: 0, data: { items: [] } }), { status: 200 })
      if (path === '/api/v1/records/uncategorized/query') {
        return new Response(JSON.stringify({ code: 0, data: { items: [{ record_uid: 'r-ok', send_at: 5000, record_core: { record_uid: 'r-ok', send_at: 5000, text_content: '恢复后预览', template_kind: 1 } }] } }), { status: 200 })
      }
      throw new Error(`unexpected path: ${path}`)
    }) as typeof fetch
    const runtime = new ServiceRuntime(config, sessions, { async uniqueCode() { return 'secret' } } as StateStore, fetchImpl)
    const privacy = new ArkmePrivacyVisibilityService(runtime)
    const sources = new SourceService(runtime, new ProfileService(runtime), {
      async summary() { return { recordCount: 1, wordsCount: 0, totalSec: 0 } },
      recordItem: makeRecordItem,
    }, privacy)
    let revision = 0
    const host = Object.assign(Object.create(ArkmeService.prototype), {
      config, runtime, source: sources, privacy,
      directory: { rememberSpecial: vi.fn(async () => true), clearSendToSelfPreview: vi.fn(async () => true) },
      realtime: {
        nextChatClientRevision: () => ++revision,
        emitChatClientEvent: (event: { type: string; projection?: string; hard?: boolean }) => { emittedEvents.push(event) },
      },
    }) as ArkmeService
    try {
      // Aborted call while knownLocks is undefined MUST NOT emit hard invalidation.
      const abortedController = new AbortController()
      abortedController.abort()
      await expect(host.listSources('send_to_self', { limit: 100, signal: abortedController.signal })).rejects.toThrow()
      await new Promise(resolve => setTimeout(resolve, 10))
      expect(emittedEvents).toHaveLength(0)

      // Persistent 502s at the same privacy epoch broadcast hard invalidation at most ONCE and do not churn directoryEpoch.
      await expect(host.listSources('send_to_self', { limit: 100 })).rejects.toThrow()
      await vi.waitFor(() => { expect(emittedEvents).toHaveLength(1) })
      const dirEpochAfterFirstFailure = sources.currentSelfDirectoryEpoch(42)
      await expect(host.listSources('send_to_self', { limit: 100 })).rejects.toThrow()
      await expect(host.listSources('send_to_self', { limit: 100 })).rejects.toThrow()
      await new Promise(resolve => setTimeout(resolve, 10))
      expect(emittedEvents).toHaveLength(1)
      expect(sources.currentSelfDirectoryEpoch(42)).toBe(dirEpochAfterFirstFailure)

      // Once snapshot recovers, listSources restores the preview cleanly.
      failSnapshot = false
      const recovered = await host.listSources('send_to_self', { limit: 100, refresh: true })
      expect(recovered.items.find(item => item.kind === 'send_to_self')?.latestPreview).toBe('恢复后预览')
    } finally {
      runtime.dispose()
    }
  })

  it('registers timeline authority even when directory already displays the exact same preview and timestamp so later truncated directory reads cannot regress it', async () => {
    const db = new DatabaseSync(':memory:')
    const selfFeed = new SelfFeedCache(db)
    let directoryReturnsOlder = false
    const fetchImpl = vi.fn(async (input) => {
      const path = new URL(String(input)).pathname
      if (path === '/api/v1/records/privacy/visibility-snapshot') return new Response(JSON.stringify({ code: 0, data: { items: [], has_more: false } }), { status: 200 })
      if (path === '/api/v1/topics/hierarchy/relations/list') return new Response(JSON.stringify({ code: 0, data: { relations: [] } }), { status: 200 })
      if (path === '/api/v1/records/uncategorized/query') return new Response(JSON.stringify({ code: 0, data: { items: [] } }), { status: 200 })
      if (path === '/api/v1/topics/display/list') {
        return new Response(JSON.stringify({ code: 0, data: {
          items: [directoryReturnsOlder
            ? { topic_core: { topic_uid: 't-1', title: '主题1', privacy_state: 1 }, summary: { record_count: 1, latest_send_at: 5000 }, latest_record_core: { record_uid: 'rec-old', send_at: 5000, text_content: '较旧公开文案', template_kind: 1 } }
            : { topic_core: { topic_uid: 't-1', title: '主题1', privacy_state: 1 }, summary: { record_count: 1, latest_send_at: 9000 }, latest_record_core: { record_uid: 'rec-img', send_at: 9000, text_content: '', template_kind: 2, content_payload: { media_refs: [{ file_asset_uid: 'img-1', file_name: 'a.jpg', render_role: 1 }] } } }],
          has_more: true,
          next_offset: 100,
        } }), { status: 200 })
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
      async summary() { return { recordCount: 0, wordsCount: 0, totalSec: 0 } },
      recordItem: makeRecordItem,
    }, privacy)
    const directory = new ConversationDirectoryService(
      runtime, sources, {} as never, async () => ({ items: [] }),
      async () => ({ bytes: Buffer.alloc(0), mimeType: 'image/png', url: '' }), () => {},
    )
    Object.assign(directory as unknown as Record<string, unknown>, { userId: 42, activate: async () => {}, publish: () => {} })
    const rememberSpy = vi.spyOn(directory, 'rememberSpecial')
    const selfRef = await sources.sealSourceRef(42, 'send_to_self', 'all', '发给自己')
    const selfSource: ArkmeSourceItem = { kind: 'send_to_self', sourceRef: selfRef, displayName: '发给自己', activeAtMillis: 9000, unreadCount: 0, latestPreview: '[图片]' }
    const host = Object.assign(Object.create(ArkmeService.prototype), {
      config, runtime, source: sources, privacy, directory,
      messageSync: { preferConversation() {} },
      chat: {
        readSource: vi.fn(async () => ({
          source: selfSource,
          items: [timelineItem('rec-img', 9000, { version: 1, textContent: '', contentBlocks: [{ kind: 'image', mediaRef: 'img-1', label: 'a.jpg' }] })],
          hasMore: false,
        })),
      },
      withSelfRoleSnapshots: async (page: unknown) => page,
    }) as ArkmeService
    try {
      // 1) Directory first establishes [图片] @ 9000ms.
      await host.listSources('send_to_self', { limit: 100 })
      await vi.waitFor(() => { expect(directory.currentSendToSelf(42)?.latestPreview).toBe('[图片]') })
      const writesBeforeTimeline = rememberSpy.mock.calls.length

      // 2) Global timeline confirms the EXACT SAME [图片] @ 9000ms: skips redundant write/push, yet registers timeline authority.
      await host.readSource(selfRef, { limit: 40 })
      expect(rememberSpy.mock.calls.length).toBe(writesBeforeTimeline)

      // 3) Later same-epoch truncated directory returning older 5000ms preview MUST NOT overwrite [图片].
      directoryReturnsOlder = true
      const laterPage = await host.listSources('send_to_self', { limit: 100, refresh: true })
      expect(laterPage.items.find(item => item.kind === 'send_to_self')).toMatchObject({
        latestPreview: '[图片]',
        activeAtMillis: 9000,
      })
      expect(directory.currentSendToSelf(42)).toMatchObject({
        latestPreview: '[图片]',
        activeAtMillis: 9000,
      })
    } finally {
      directory.dispose()
      runtime.dispose()
      db.close()
    }
  })

  it('triggers deduplicated hard invalidation when a previously cached privacy snapshot expires and refresh returns 502, then recovers when 200 returns', async () => {
    vi.useFakeTimers()
    let failSnapshot = false
    let previewText = '过期前旧预览'
    const emittedEvents: Array<{ type: string; projection?: string; hard?: boolean; accountScope?: string }> = []
    const fetchImpl = vi.fn(async (input) => {
      const path = new URL(String(input)).pathname
      if (path === '/api/v1/records/privacy/visibility-snapshot') {
        if (failSnapshot) return new Response('snapshot expired 502', { status: 502 })
        return new Response(JSON.stringify({ code: 0, data: { items: [{ record_uid: 'rec-locked-keep' }], has_more: false } }), { status: 200 })
      }
      if (path === '/api/v1/topics/hierarchy/relations/list') return new Response(JSON.stringify({ code: 0, data: { relations: [] } }), { status: 200 })
      if (path === '/api/v1/topics/display/list') return new Response(JSON.stringify({ code: 0, data: { items: [] } }), { status: 200 })
      if (path === '/api/v1/records/uncategorized/query') {
        return new Response(JSON.stringify({ code: 0, data: { items: [{ record_uid: 'r-visible', send_at: 5000, record_core: { record_uid: 'r-visible', send_at: 5000, text_content: previewText, template_kind: 1 } }] } }), { status: 200 })
      }
      throw new Error(`unexpected path: ${path}`)
    }) as typeof fetch
    const runtime = new ServiceRuntime(config, sessions, { async uniqueCode() { return 'secret' } } as StateStore, fetchImpl)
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
    const host = Object.assign(Object.create(ArkmeService.prototype), {
      config, runtime, source: sources, privacy, directory,
      realtime: {
        nextChatClientRevision: () => ++revision,
        emitChatClientEvent: (event: { type: string; projection?: string; hard?: boolean; accountScope?: string }) => { emittedEvents.push(event) },
      },
    }) as ArkmeService
    try {
      // 1) Initial load succeeds and caches snapshot + preview.
      await host.listSources('send_to_self', { limit: 100 })
      await vi.advanceTimersByTimeAsync(10)
      expect(directory.currentSendToSelf(42)?.latestPreview).toBe('过期前旧预览')
      expect(privacy.hasFreshSnapshot(42)).toBe(true)

      // 2) Advance beyond 30s TTL: knownLocks remains for local diff/suppression, but hasFreshSnapshot is now false.
      await vi.advanceTimersByTimeAsync(31_000)
      expect(privacy.knownLocks(42)).toEqual(new Set(['rec-locked-keep']))
      expect(privacy.hasFreshSnapshot(42)).toBe(false)

      // 3) Snapshot refresh fails with 502 -> withdraws old preview and broadcasts hard invalidation ONCE across repeated 502s.
      failSnapshot = true
      await expect(host.listSources('send_to_self', { limit: 100, refresh: true })).rejects.toThrow()
      await vi.advanceTimersByTimeAsync(10)
      expect(directory.currentSendToSelf(42)?.latestPreview).toBeUndefined()
      expect(emittedEvents).toHaveLength(1)
      expect(emittedEvents[0]).toMatchObject({ type: 'projection-invalidated', projection: 'topic-directory', hard: true, accountScope: 'prod:42' })
      await expect(host.listSources('send_to_self', { limit: 100, refresh: true })).rejects.toThrow()
      await vi.advanceTimersByTimeAsync(10)
      expect(emittedEvents).toHaveLength(1)

      // 4) Snapshot recovers (200) -> preview re-projects cleanly.
      failSnapshot = false
      previewText = '恢复后新预览'
      const recovered = await host.listSources('send_to_self', { limit: 100, refresh: true })
      await vi.advanceTimersByTimeAsync(10)
      expect(recovered.items.find(item => item.kind === 'send_to_self')?.latestPreview).toBe('恢复后新预览')
      expect(directory.currentSendToSelf(42)?.latestPreview).toBe('恢复后新预览')
      expect(privacy.hasFreshSnapshot(42)).toBe(true)
    } finally {
      vi.useRealTimers()
      directory.dispose()
      runtime.dispose()
    }
  })

  it('triggers deduplicated hard invalidation and withholds local SQLite cacheOnly reads when send_to_self timeline refresh hits snapshot 502 after TTL expiry without any listSources call', async () => {
    vi.useFakeTimers()
    const db = new DatabaseSync(':memory:')
    const selfFeed = new SelfFeedCache(db)
    let failSnapshot = false
    const emittedEvents: Array<{ type: string; projection?: string; hard?: boolean; accountScope?: string; selfPrivacy?: { epoch: string; fresh: boolean; unverified: boolean } }> = []
    const fetchImpl = vi.fn(async (input) => {
      const path = new URL(String(input)).pathname
      if (path === '/api/v1/records/privacy/visibility-snapshot') {
        if (failSnapshot) return new Response('snapshot 502', { status: 502 })
        return new Response(JSON.stringify({ code: 0, data: { items: [], has_more: false } }), { status: 200 })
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
          await privacy.lockedRecordUids(await runtime.requireSession(), opts?.signal)
          return {
            source: selfSource,
            items: [timelineItem('rec-visible', 9000, { version: 1, textContent: '时间线明文' })],
            hasMore: false,
          }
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
      // 1) Initial send_to_self timeline read succeeds (NO listSources call at all) and populates SQLite + preview.
      const initial = await host.readSource(selfRef, { limit: 40 })
      expect(initial.items.map(i => i.itemUid)).toEqual(['rec-visible'])
      expect(initial.selfPrivacyEpoch).toBe('0:0:0')
      await vi.advanceTimersByTimeAsync(10)
      expect(directory.currentSendToSelf(42)?.latestPreview).toBe('时间线明文')

      // 2) Advance 31s past 30s TTL; timeline refresh hits 502 with ZERO listSources calls.
      await vi.advanceTimersByTimeAsync(31_000)
      failSnapshot = true
      await expect(host.readSource(selfRef, { limit: 40 })).rejects.toThrow()
      await vi.advanceTimersByTimeAsync(10)
      expect(directory.currentSendToSelf(42)?.latestPreview).toBeUndefined()
      expect(emittedEvents).toHaveLength(1)
      expect(emittedEvents[0]).toMatchObject({
        type: 'projection-invalidated',
        projection: 'topic-directory',
        hard: true,
        accountScope: 'prod:42',
        selfPrivacy: { accountScope: 'prod:42', fresh: false, unverified: true },
      })

      // 3) Host cacheOnly local SQLite read MUST NOT leak stale rows while unverified.
      const localWhileUnverified = await host.readSource(selfRef, {
        limit: 40,
        cursor: { unified: { mode: 'initial', cacheOnly: true } },
      })
      expect(localWhileUnverified.items).toEqual([])
      expect(localWhileUnverified.cache).toBeUndefined()

      // 4) Repeated 502 on timeline refresh deduplicates hard invalidation.
      await expect(host.readSource(selfRef, { limit: 40 })).rejects.toThrow()
      await vi.advanceTimersByTimeAsync(10)
      expect(emittedEvents).toHaveLength(1)

      // 5) Recovery (200) clears unverified latch and restores timeline + cacheOnly + preview.
      failSnapshot = false
      const recovered = await host.readSource(selfRef, { limit: 40 })
      expect(recovered.items.map(i => i.itemUid)).toEqual(['rec-visible'])
      const localAfterRecovery = await host.readSource(selfRef, {
        limit: 40,
        cursor: { unified: { mode: 'initial', cacheOnly: true } },
      })
      expect(localAfterRecovery.items.map(i => i.itemUid)).toEqual(['rec-visible'])
    } finally {
      vi.useRealTimers()
      directory.dispose()
      runtime.dispose()
      db.close()
    }
  })

  it('triggers deduplicated hard invalidation when topic timeline refresh hits snapshot 502 after TTL expiry without any listSources call', async () => {
    vi.useFakeTimers()
    let failSnapshot = false
    const emittedEvents: Array<{ type: string; projection?: string; hard?: boolean; accountScope?: string; selfPrivacy?: { fresh: boolean; unverified: boolean } }> = []
    const fetchImpl = vi.fn(async (input) => {
      const path = new URL(String(input)).pathname
      if (path === '/api/v1/records/privacy/visibility-snapshot') {
        if (failSnapshot) return new Response('topic snapshot 502', { status: 502 })
        return new Response(JSON.stringify({ code: 0, data: { items: [], has_more: false } }), { status: 200 })
      }
      throw new Error(`unexpected path: ${path}`)
    }) as typeof fetch
    const runtime = new ServiceRuntime(config, sessions, { async uniqueCode() { return 'secret' } } as StateStore, fetchImpl)
    const privacy = new ArkmePrivacyVisibilityService(runtime)
    const sources = new SourceService(runtime, new ProfileService(runtime), {
      async summary() { return { recordCount: 1, wordsCount: 0, totalSec: 0 } },
      recordItem: makeRecordItem,
    }, privacy)
    let revision = 0
    const topicRef = await sources.sealSourceRef(42, 'topic', 'topic-1', '工作主题')
    const topicSource: ArkmeSourceItem = { kind: 'topic', sourceRef: topicRef, displayName: '工作主题', activeAtMillis: 9000, unreadCount: 0 }
    const host = Object.assign(Object.create(ArkmeService.prototype), {
      config, runtime, source: sources, privacy,
      directory: { rememberSpecial: vi.fn(async () => true), clearSendToSelfPreview: vi.fn(async () => true) },
      messageSync: { preferConversation() {} },
      realtime: {
        nextChatClientRevision: () => ++revision,
        emitChatClientEvent: (event: typeof emittedEvents[number]) => { emittedEvents.push(event) },
      },
      chat: {
        readSource: vi.fn(async (_ref: string, opts?: { signal?: AbortSignal }) => {
          await privacy.lockedRecordUids(await runtime.requireSession(), opts?.signal)
          return {
            source: topicSource,
            items: [timelineItem('rec-topic-1', 9000, { version: 1, textContent: '主题明文' })],
            hasMore: false,
          }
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
      const initial = await host.readSource(topicRef, { limit: 40 })
      expect(initial.selfPrivacyEpoch).toBe('0:0:0')
      await vi.advanceTimersByTimeAsync(31_000)
      failSnapshot = true
      await expect(host.readSource(topicRef, { limit: 40 })).rejects.toThrow()
      await vi.advanceTimersByTimeAsync(10)
      expect(emittedEvents).toHaveLength(1)
      expect(emittedEvents[0]).toMatchObject({
        type: 'projection-invalidated',
        projection: 'topic-directory',
        hard: true,
        accountScope: 'prod:42',
        selfPrivacy: { fresh: false, unverified: true },
      })
      await expect(host.readSource(topicRef, { limit: 40 })).rejects.toThrow()
      await vi.advanceTimersByTimeAsync(10)
      expect(emittedEvents).toHaveLength(1)
      failSnapshot = false
      const recovered = await host.readSource(topicRef, { limit: 40 })
      expect(recovered.items.map(i => i.itemUid)).toEqual(['rec-topic-1'])
    } finally {
      vi.useRealTimers()
      runtime.dispose()
    }
  })

  it('converges directory response, persisted directory, and timeline authority to a single preview when timestamp matches but preview differs, while protecting hidden preview when locks exist', async () => {
    const db = new DatabaseSync(':memory:')
    const selfFeed = new SelfFeedCache(db)
    let directoryPreview = '旧文案'
    const fetchImpl = vi.fn(async (input) => {
      const path = new URL(String(input)).pathname
      if (path === '/api/v1/records/privacy/visibility-snapshot') return new Response(JSON.stringify({ code: 0, data: { items: [], has_more: false } }), { status: 200 })
      if (path === '/api/v1/topics/hierarchy/relations/list') return new Response(JSON.stringify({ code: 0, data: { relations: [] } }), { status: 200 })
      if (path === '/api/v1/records/uncategorized/query') return new Response(JSON.stringify({ code: 0, data: { items: [] } }), { status: 200 })
      if (path === '/api/v1/topics/display/list') {
        return new Response(JSON.stringify({ code: 0, data: {
          items: [{
            topic_core: { topic_uid: 't-1', title: '主题1', privacy_state: 1 },
            summary: { record_count: 1, latest_send_at: 9000 },
            latest_record_core: { record_uid: 'rec-same-ts', send_at: 9000, text_content: directoryPreview, template_kind: 1 },
          }],
          has_more: false,
        } }), { status: 200 })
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
    const pushedPreviews: Array<string | undefined> = []
    const directory = new ConversationDirectoryService(
      runtime, sources, {} as never, async () => ({ items: [] }),
      async () => ({ bytes: Buffer.alloc(0), mimeType: 'image/png', url: '' }),
      page => { pushedPreviews.push(page.projection?.sendToSelf?.latestPreview ?? page.items.find(i => i.kind === 'send_to_self')?.latestPreview) },
    )
    Object.assign(directory as unknown as Record<string, unknown>, { userId: 42, activate: async () => {} })
    const rememberSpy = vi.spyOn(directory, 'rememberSpecial')
    const selfRef = await sources.sealSourceRef(42, 'send_to_self', 'all', '发给自己')
    const selfSource: ArkmeSourceItem = { kind: 'send_to_self', sourceRef: selfRef, displayName: '发给自己', activeAtMillis: 9000, unreadCount: 0 }
    const host = Object.assign(Object.create(ArkmeService.prototype), {
      config, runtime, source: sources, privacy, directory,
      messageSync: { preferConversation() {} },
      chat: {
        readSource: vi.fn(async () => ({
          source: selfSource,
          items: [timelineItem('rec-same-ts', 9000, { version: 2, textContent: '', contentBlocks: [{ kind: 'image', mediaRef: 'img-1', label: 'a.jpg' }] })],
          hasMore: false,
        })),
      },
      withSelfRoleSnapshots: async (page: unknown) => page,
    }) as ArkmeService
    try {
      // 1) Directory initially stores 旧文案 @ 9000ms.
      await host.listSources('send_to_self', { limit: 100 })
      await vi.waitFor(() => { expect(directory.currentSendToSelf(42)?.latestPreview).toBe('旧文案') })
      const writesBeforeTimeline = rememberSpy.mock.calls.length

      // 2) Timeline confirms [图片] at the EXACT SAME timestamp 9000ms -> MUST persist & push so directory response, persistence, and sidebar all converge to [图片].
      await host.readSource(selfRef, { limit: 40 })
      await vi.waitFor(() => {
        expect(rememberSpy.mock.calls.length).toBeGreaterThan(writesBeforeTimeline)
        expect(directory.currentSendToSelf(42)?.latestPreview).toBe('[图片]')
      })
      expect(pushedPreviews.at(-1)).toBe('[图片]')

      // 3) Even if persisted directory drifted back to 旧文案 while timelineAuthoritative holds, listSources self-heals both response and persisted directory to [图片].
      await directory.rememberSpecial({ sendToSelf: { ...selfSource, activeAtMillis: 9000, latestPreview: '旧文案' } }, 42)
      expect(directory.currentSendToSelf(42)?.latestPreview).toBe('旧文案')
      directoryPreview = '旧文案'
      const aligned = await host.listSources('send_to_self', { limit: 100, refresh: true })
      expect(aligned.items.find(i => i.kind === 'send_to_self')?.latestPreview).toBe('[图片]')
      await vi.waitFor(() => {
        expect(directory.currentSendToSelf(42)?.latestPreview).toBe('[图片]')
      })

      // 4) When directory shows 已隐藏 at the same timestamp while locks exist, syncHydratedSelfSidebarPreview preserves 已隐藏.
      privacy.observeProtectedRecords(42, ['rec-locked-at-9000'])
      await directory.rememberSpecial({ sendToSelf: { ...selfSource, activeAtMillis: 9000, latestPreview: '已隐藏' } }, 42)
      await host.readSource(selfRef, { limit: 40 })
      expect(directory.currentSendToSelf(42)?.latestPreview).toBe('已隐藏')
    } finally {
      directory.dispose()
      runtime.dispose()
      db.close()
    }
  })

  it('retries topic timeline read when a new privacy lock commits during media hydration instead of stamping the new epoch onto stale filtered items', async () => {
    let lockedOnServer = false
    let topicReadAttempt = 0
    const fetchImpl = vi.fn(async (input) => {
      const path = new URL(String(input)).pathname
      if (path === '/api/v1/records/privacy/visibility-snapshot') {
        return new Response(JSON.stringify({
          code: 0,
          data: {
            items: lockedOnServer ? [{ record_uid: 'rec-will-lock' }] : [],
            has_more: false,
          },
        }), { status: 200 })
      }
      if (path === '/api/v1/topics/detail') {
        return new Response(JSON.stringify({
          code: 0,
          data: { topic_core: { topic_uid: 'topic-1', title: '工作主题', privacy_state: 1, topic_kind: 0 } },
        }), { status: 200 })
      }
      if (path === '/api/v1/records/topic/query') {
        return new Response(JSON.stringify({
          code: 0,
          data: {
            items: [
              { record_uid: 'rec-will-lock', send_at: 9000, record_core: { record_uid: 'rec-will-lock', send_at: 9000, text_content: '即将被锁正文', template_kind: 1, owner_user_id: 42 } },
              { record_uid: 'rec-public', send_at: 5000, record_core: { record_uid: 'rec-public', send_at: 5000, text_content: '公开正文', template_kind: 1, owner_user_id: 42 } },
            ],
            has_more: false,
          },
        }), { status: 200 })
      }
      throw new Error(`unexpected path: ${path}`)
    }) as typeof fetch
    const runtime = new ServiceRuntime(config, sessions, { async uniqueCode() { return 'secret' } } as StateStore, fetchImpl)
    const privacy = new ArkmePrivacyVisibilityService(runtime)
    const sources = new SourceService(runtime, new ProfileService(runtime), {
      async summary() { return { recordCount: 2, wordsCount: 0, totalSec: 0 } },
      recordItem: makeRecordItem,
    }, privacy)
    const topicRef = await sources.sealSourceRef(42, 'topic', 'topic-1', '工作主题')
    const topicSource: ArkmeSourceItem = { kind: 'topic', sourceRef: topicRef, displayName: '工作主题', activeAtMillis: 9000, unreadCount: 0 }
    const host = Object.assign(Object.create(ArkmeService.prototype), {
      config, runtime, source: sources, privacy,
      directory: { rememberSpecial: vi.fn(async () => true), clearSendToSelfPreview: vi.fn(async () => true) },
      messageSync: { preferConversation() {} },
      chat: {
        readSource: vi.fn(async (_ref: string, opts?: { signal?: AbortSignal }) => {
          topicReadAttempt += 1
          const snap = await privacy.lockedRecordUidsSnapshot(await runtime.requireSession(), opts?.signal)
          const visible = [
            timelineItem('rec-will-lock', 9000, { version: 1, textContent: '即将被锁正文' }),
            timelineItem('rec-public', 5000, { version: 1, textContent: '公开正文' }),
          ].filter(item => !snap.lockedRecordUids.has(item.itemUid))
          if (topicReadAttempt === 1) {
            // Simulate a concurrent privacy lock committing DURING media hydration (after lock filtering!).
            lockedOnServer = true
            privacy.clear(42)
            await privacy.lockedRecordUidsSnapshot(await runtime.requireSession(), opts?.signal)
          }
          return {
            source: topicSource,
            items: visible,
            hasMore: false,
            selfPrivacyEpoch: snap.epoch,
          }
        }),
      },
      withSelfRoleSnapshots: async (page: unknown) => page,
    }) as ArkmeService
    try {
      const page = await host.readSource(topicRef, { limit: 40 })
      expect(topicReadAttempt).toBe(2)
      expect(page.items.map(item => item.itemUid)).toEqual(['rec-public'])
      expect(page.selfPrivacyEpoch).toBe(privacy.currentEpoch(42))
    } finally {
      runtime.dispose()
    }
  })

  it('does not trigger hard privacy invalidation on an unrelated non-privacy topic read failure after 30s snapshot TTL expiry', async () => {
    vi.useFakeTimers()
    let failTopicQuery = false
    const emittedEvents: Array<{ type: string; projection?: string; hard?: boolean }> = []
    const fetchImpl = vi.fn(async (input) => {
      const path = new URL(String(input)).pathname
      if (path === '/api/v1/records/privacy/visibility-snapshot') {
        return new Response(JSON.stringify({ code: 0, data: { items: [], has_more: false } }), { status: 200 })
      }
      throw new Error(`unexpected path: ${path}`)
    }) as typeof fetch
    const runtime = new ServiceRuntime(config, sessions, { async uniqueCode() { return 'secret' } } as StateStore, fetchImpl)
    const privacy = new ArkmePrivacyVisibilityService(runtime)
    const sources = new SourceService(runtime, new ProfileService(runtime), {
      async summary() { return { recordCount: 1, wordsCount: 0, totalSec: 0 } },
      recordItem: makeRecordItem,
    }, privacy)
    const clearSpy = vi.fn(async () => true)
    let revision = 0
    const topicRef = await sources.sealSourceRef(42, 'topic', 'topic-1', '工作主题')
    const topicSource: ArkmeSourceItem = { kind: 'topic', sourceRef: topicRef, displayName: '工作主题', activeAtMillis: 9000, unreadCount: 0 }
    const host = Object.assign(Object.create(ArkmeService.prototype), {
      config, runtime, source: sources, privacy,
      directory: { rememberSpecial: vi.fn(async () => true), clearSendToSelfPreview: clearSpy },
      messageSync: { preferConversation() {} },
      realtime: {
        nextChatClientRevision: () => ++revision,
        emitChatClientEvent: (event: typeof emittedEvents[number]) => { emittedEvents.push(event) },
      },
      chat: {
        readSource: vi.fn(async (_ref: string, opts?: { signal?: AbortSignal }) => {
          if (failTopicQuery) throw new Error('upstream topic query 500 before privacy snapshot')
          const snap = await privacy.lockedRecordUidsSnapshot(await runtime.requireSession(), opts?.signal)
          return {
            source: topicSource,
            items: [timelineItem('rec-topic-ok', 9000, { version: 1, textContent: '主题正常正文' })],
            hasMore: false,
            selfPrivacyEpoch: snap.epoch,
          }
        }),
      },
      withSelfRoleSnapshots: async (page: unknown) => page,
    }) as ArkmeService
    privacy.onPrivacySnapshotUnavailable = userId => { (host as unknown as { handleSelfPrivacyChange(id: number): void }).handleSelfPrivacyChange(userId) }
    try {
      await host.readSource(topicRef, { limit: 40 })
      expect(privacy.hasFreshSnapshot(42)).toBe(true)

      // Advance past 30s TTL: snapshot naturally expired, NOT explicitly failed.
      await vi.advanceTimersByTimeAsync(31_000)
      expect(privacy.hasFreshSnapshot(42)).toBe(false)
      expect(privacy.isSnapshotUnavailable(42)).toBe(false)

      // Unrelated topic query failure must NOT trigger hard privacy invalidation or clear preview.
      failTopicQuery = true
      await expect(host.readSource(topicRef, { limit: 40 })).rejects.toThrow('upstream topic query 500')
      await vi.advanceTimersByTimeAsync(10)
      expect(emittedEvents).toHaveLength(0)
      expect(clearSpy).not.toHaveBeenCalled()
    } finally {
      vi.useRealTimers()
      runtime.dispose()
    }
  })

  it('cancels delayed B write when same-timestamp timeline preview interleaves A -> B(delayed) -> A so persisted directory and sidebar push stay on A', async () => {
    const db = new DatabaseSync(':memory:')
    const selfFeed = new SelfFeedCache(db)
    const fetchImpl = vi.fn(async (input) => {
      const path = new URL(String(input)).pathname
      if (path === '/api/v1/records/privacy/visibility-snapshot') return new Response(JSON.stringify({ code: 0, data: { items: [], has_more: false } }), { status: 200 })
      if (path === '/api/v1/topics/hierarchy/relations/list') return new Response(JSON.stringify({ code: 0, data: { relations: [] } }), { status: 200 })
      if (path === '/api/v1/records/uncategorized/query') return new Response(JSON.stringify({ code: 0, data: { items: [] } }), { status: 200 })
      if (path === '/api/v1/topics/display/list') {
        return new Response(JSON.stringify({ code: 0, data: {
          items: [{
            topic_core: { topic_uid: 't-1', title: '主题1', privacy_state: 1 },
            summary: { record_count: 1, latest_send_at: 9000 },
            latest_record_core: { record_uid: 'rec-a', send_at: 9000, text_content: '摘要A', template_kind: 1 },
          }],
          has_more: false,
        } }), { status: 200 })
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
    const pushedPreviews: Array<string | undefined> = []
    let holdNextActivate: (() => void) | undefined
    let shouldHoldActivate = false
    const directory = new ConversationDirectoryService(
      runtime, sources, {} as never, async () => ({ items: [] }),
      async () => ({ bytes: Buffer.alloc(0), mimeType: 'image/png', url: '' }),
      page => { pushedPreviews.push(page.projection?.sendToSelf?.latestPreview) },
    )
    Object.assign(directory as unknown as Record<string, unknown>, {
      userId: 42,
      activate: async () => {
        if (shouldHoldActivate) {
          shouldHoldActivate = false
          await new Promise<void>(resolve => { holdNextActivate = resolve })
        }
      },
    })
    const selfRef = await sources.sealSourceRef(42, 'send_to_self', 'all', '发给自己')
    const selfSource: ArkmeSourceItem = { kind: 'send_to_self', sourceRef: selfRef, displayName: '发给自己', activeAtMillis: 9000, unreadCount: 0 }
    let timelineText = '摘要B'
    const host = Object.assign(Object.create(ArkmeService.prototype), {
      config, runtime, source: sources, privacy, directory,
      messageSync: { preferConversation() {} },
      chat: {
        readSource: vi.fn(async (_ref: string, opts?: { signal?: AbortSignal }) => {
          const snap = await privacy.lockedRecordUidsSnapshot(await runtime.requireSession(), opts?.signal)
          return {
            source: selfSource,
            items: [timelineItem('rec-same-ts', 9000, { version: 1, textContent: timelineText })],
            hasMore: false,
            selfPrivacyEpoch: snap.epoch,
          }
        }),
      },
      withSelfRoleSnapshots: async (page: unknown) => page,
    }) as ArkmeService
    try {
      // 1) Initial directory establishes 摘要A @ 9000ms.
      await host.listSources('send_to_self', { limit: 100 })
      await vi.waitFor(() => { expect(directory.currentSendToSelf(42)?.latestPreview).toBe('摘要A') })
      pushedPreviews.length = 0

      // 2) Timeline read B starts an async rememberSpecial(B), paused before applying.
      shouldHoldActivate = true
      timelineText = '摘要B'
      await host.readSource(selfRef, { limit: 40 })
      await vi.waitFor(() => { expect(holdNextActivate).toBeDefined() })
      expect(directory.currentSendToSelf(42)?.latestPreview).toBe('摘要A')

      // 3) Newer timeline read A arrives while B's write is still pending -> hits alreadyMatches, yet bumps writeSeq to cancel B!
      timelineText = '摘要A'
      await host.readSource(selfRef, { limit: 40 })

      // 4) Release delayed write B -> must be rejected by writeSeq guard!
      holdNextActivate!()
      await new Promise(resolve => setTimeout(resolve, 20))
      expect(directory.currentSendToSelf(42)?.latestPreview).toBe('摘要A')
      expect(pushedPreviews).not.toContain('摘要B')
      const finalList = await host.listSources('send_to_self', { limit: 100, refresh: true })
      expect(finalList.items.find(item => item.kind === 'send_to_self')?.latestPreview).toBe('摘要A')

      // 5) R6-005: Same A -> B(delayed) -> A interleave when the newer A read hits SQLite selfFeed.reserve failure (ticket === undefined).
      shouldHoldActivate = true
      holdNextActivate = undefined
      timelineText = '摘要B2'
      await host.readSource(selfRef, { limit: 40 })
      await vi.waitFor(() => { expect(holdNextActivate).toBeDefined() })
      const reserveSpy = vi.spyOn(selfFeed, 'reserve').mockImplementationOnce(() => { throw new Error('sqlite reserve degraded') })
      timelineText = '摘要A'
      await host.readSource(selfRef, { limit: 40 })
      expect(reserveSpy).toHaveBeenCalledTimes(1)
      holdNextActivate!()
      await new Promise(resolve => setTimeout(resolve, 20))
      expect(directory.currentSendToSelf(42)?.latestPreview).toBe('摘要A')
      expect(pushedPreviews).not.toContain('摘要B2')
    } finally {
      directory.dispose()
      runtime.dispose()
      db.close()
    }
  })

  it('strips stale source.latestPreview on topic timeline responses and registers newly discovered content_access_state=2 records into shared privacy locks', async () => {
    const fetchImpl = vi.fn(async (input) => {
      const path = new URL(String(input)).pathname
      if (path === '/api/v1/records/privacy/visibility-snapshot') {
        return new Response(JSON.stringify({ code: 0, data: { items: [], has_more: false } }), { status: 200 })
      }
      if (path === '/api/v1/topics/hierarchy/relations/list') {
        return new Response(JSON.stringify({ code: 0, data: { relations: [] } }), { status: 200 })
      }
      if (path === '/api/v1/records/uncategorized/query') {
        return new Response(JSON.stringify({ code: 0, data: { items: [] } }), { status: 200 })
      }
      if (path === '/api/v1/topics/display/list') {
        return new Response(JSON.stringify({
          code: 0,
          data: {
            items: [{
              topic_core: { topic_uid: 'topic-1', title: '工作主题', privacy_state: 1 },
              summary: { record_count: 1, latest_send_at: 9000 },
              latest_record_core: { record_uid: 'rec-now-locked', send_at: 9000, text_content: '锁前主题旧摘要', template_kind: 1 },
            }],
            has_more: false,
          },
        }), { status: 200 })
      }
      if (path === '/api/v1/topics/display/metadata') {
        return new Response(JSON.stringify({
          code: 0,
          data: { topic_core: { topic_uid: 'topic-1', title: '工作主题', privacy_state: 1, kind: 1, show_in_home: true } },
        }), { status: 200 })
      }
      if (path === '/api/v1/topics/display/records/page') {
        return new Response(JSON.stringify({
          code: 0,
          data: {
            topic_uid: 'topic-1',
            privacy_state: 1,
            has_more: false,
            records: [{
              record_uid: 'rec-now-locked',
              send_at: 9000,
              content_access_state: 2,
              record_core: {
                record_uid: 'rec-now-locked',
                send_at: 9000,
                text_content: '已加锁正文',
                template_kind: 1,
                content_access_state: 2,
                owner_user_id: 42,
              },
            }],
          },
        }), { status: 200 })
      }
      throw new Error(`unexpected path: ${path}`)
    }) as typeof fetch
    const runtime = new ServiceRuntime(config, sessions, { async uniqueCode() { return 'secret' } } as StateStore, fetchImpl)
    const privacy = new ArkmePrivacyVisibilityService(runtime)
    const profile = new ProfileService(runtime)
    const media = {
      async hydrateRecordMediaPage() {
        return { displayItemsByRecordUid: new Map(), unavailableRecordUids: new Set<string>() }
      },
    } as never
    const recordService = new RecordService(runtime, media, privacy)
    const sources = new SourceService(runtime, profile, {
      async summary() { return { recordCount: 1, wordsCount: 0, totalSec: 0 } },
      recordItem: makeRecordItem,
    }, privacy)
    const chat = new ChatService(runtime, sources, profile, media, recordService, {} as never, {} as never, {} as never, {} as never, privacy, {} as never, {} as never)
    const host = Object.assign(Object.create(ArkmeService.prototype), {
      config, runtime, source: sources, privacy, chat,
      directory: { rememberSpecial: vi.fn(async () => true), clearSendToSelfPreview: vi.fn(async () => true) },
      messageSync: { preferConversation() {} },
      withSelfRoleSnapshots: async (page: unknown) => page,
    }) as ArkmeService
    privacy.onPrivacyChange = userId => { if (userId !== undefined) (host as unknown as { handleSelfPrivacyChange(id: number): void }).handleSelfPrivacyChange(userId) }
    try {
      // 1) Populate topic directory cache with pre-lock summary 锁前主题旧摘要 at epoch 0:0:0.
      const dirPage = await host.listSources('send_to_self', { limit: 100 })
      const topicItem = dirPage.items.find(item => item.kind === 'topic')!
      expect(topicItem.latestPreview).toBe('锁前主题旧摘要')
      const epochBefore = privacy.currentEpoch(42)

      // 2) Topic timeline encounters content_access_state=2 -> observes lock into shared privacy authority, retries on new epoch, and strips source.latestPreview!
      const timeline = await host.readSource(topicItem.sourceRef, { limit: 40 })
      expect(timeline.items).toEqual([])
      expect(timeline.source.latestPreview).toBeUndefined()
      expect(privacy.knownLocks(42)?.has('rec-now-locked')).toBe(true)
      expect(privacy.currentEpoch(42)).not.toBe(epochBefore)
      expect(timeline.selfPrivacyEpoch).toBe(privacy.currentEpoch(42))
    } finally {
      runtime.dispose()
    }
  })

  it('still verifies and returns selfPrivacyEpoch on send_to_self timeline reads when local SQLite selfFeed.reserve degrades', async () => {
    const fetchImpl = vi.fn(async (input) => {
      const path = new URL(String(input)).pathname
      if (path === '/api/v1/records/privacy/visibility-snapshot') return new Response(JSON.stringify({ code: 0, data: { items: [], has_more: false } }), { status: 200 })
      throw new Error(`unexpected path: ${path}`)
    }) as typeof fetch
    const degradedSelfFeed = {
      reserve: vi.fn(() => { throw new Error('sqlite busy') }),
      commit: vi.fn(),
      release: vi.fn(),
      read: vi.fn(() => []),
      hasHead: vi.fn(() => false),
      hiddenLocalSubset: vi.fn(() => new Set<string>()),
      updateLocks: vi.fn(),
      addLocks: vi.fn(),
      invalidate: vi.fn(),
    }
    const runtime = new ServiceRuntime(config, sessions, {
      async uniqueCode() { return 'secret' },
      selfFeed: degradedSelfFeed,
      async listPending() { return [] },
    } as unknown as StateStore, fetchImpl)
    const privacy = new ArkmePrivacyVisibilityService(runtime)
    const sources = new SourceService(runtime, new ProfileService(runtime), {
      async summary() { return { recordCount: 1, wordsCount: 0, totalSec: 0 } },
      recordItem: makeRecordItem,
    }, privacy)
    const selfRef = await sources.sealSourceRef(42, 'send_to_self', 'all', '发给自己')
    const selfSource: ArkmeSourceItem = { kind: 'send_to_self', sourceRef: selfRef, displayName: '发给自己', activeAtMillis: 9000, unreadCount: 0 }
    const host = Object.assign(Object.create(ArkmeService.prototype), {
      config, runtime, source: sources, privacy,
      directory: { rememberSpecial: vi.fn(async () => true), clearSendToSelfPreview: vi.fn(async () => true) },
      messageSync: { preferConversation() {} },
      chat: {
        readSource: vi.fn(async (_ref: string, opts?: { signal?: AbortSignal }) => {
          const snap = await privacy.lockedRecordUidsSnapshot(await runtime.requireSession(), opts?.signal)
          return {
            source: selfSource,
            items: [timelineItem('rec-degraded-ok', 9000, { version: 1, textContent: '降级可用正文' })],
            hasMore: false,
            selfPrivacyEpoch: snap.epoch,
          }
        }),
      },
      withSelfRoleSnapshots: async (page: unknown) => page,
    }) as ArkmeService
    try {
      const page = await host.readSource(selfRef, { limit: 40 })
      expect(page.items.map(i => i.itemUid)).toEqual(['rec-degraded-ok'])
      expect(page.selfPrivacyEpoch).toBe('0:0:0')
    } finally {
      runtime.dispose()
    }
  })

  it('rejects an older different-limit send_to_self first-page network response from committing SQLite or overwriting directory/sidebar when a newer first-page read suffered selfFeed.reserve failure', async () => {
    const db = new DatabaseSync(':memory:')
    const selfFeed = new SelfFeedCache(db)
    const fetchImpl = vi.fn(async (input) => {
      const path = new URL(String(input)).pathname
      if (path === '/api/v1/records/privacy/visibility-snapshot') {
        return new Response(JSON.stringify({ code: 0, data: { items: [], has_more: false } }), { status: 200 })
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
    const pushedPreviews: Array<string | undefined> = []
    const directory = new ConversationDirectoryService(
      runtime, sources, {} as never, async () => ({ items: [] }),
      async () => ({ bytes: Buffer.alloc(0), mimeType: 'image/png', url: '' }),
      page => { pushedPreviews.push(page.projection?.sendToSelf?.latestPreview) },
    )
    Object.assign(directory as unknown as Record<string, unknown>, {
      userId: 42,
      activate: async () => {},
    })
    const selfRef = await sources.sealSourceRef(42, 'send_to_self', 'all', '发给自己')
    const selfSource: ArkmeSourceItem = { kind: 'send_to_self', sourceRef: selfRef, displayName: '发给自己', activeAtMillis: 9000, unreadCount: 0 }

    let limit40Calls = 0
    let resolveOldLimit40!: (page: ArkmeTimelinePage) => void
    let resolveRetryLimit40!: (page: ArkmeTimelinePage) => void
    let resolveReverseOldLimit40!: (page: ArkmeTimelinePage) => void
    let resolveOldContinuation!: (page: ArkmeTimelinePage) => void
    let phase: 'newer-reserve-fails' | 'older-reserve-fails' | 'continuation-vs-degraded-first' = 'newer-reserve-fails'

    const host = Object.assign(Object.create(ArkmeService.prototype), {
      config, runtime, source: sources, privacy, directory,
      messageSync: { preferConversation() {} },
      chat: {
        readSource: vi.fn(async (_ref: string, opts?: { limit?: number; cursor?: { itemUid?: string; sendAtMillis?: number }; signal?: AbortSignal }) => {
          const snap = await privacy.lockedRecordUidsSnapshot(await runtime.requireSession(), opts?.signal)
          if (phase === 'newer-reserve-fails') {
            if (opts?.limit === 40) {
              limit40Calls += 1
              if (limit40Calls === 1) {
                return await new Promise<ArkmeTimelinePage>(resolve => { resolveOldLimit40 = resolve })
              }
              return await new Promise<ArkmeTimelinePage>(resolve => { resolveRetryLimit40 = resolve })
            }
            // Newer limit=20 read returns FIRST with same-timestamp newer summary '新摘要'.
            return {
              source: selfSource,
              items: [timelineItem('rec-new', 9000, { version: 2, textContent: '新摘要' })],
              hasMore: false,
              selfPrivacyEpoch: snap.epoch,
            }
          }
          if (phase === 'older-reserve-fails') {
            if (opts?.limit === 40) {
              limit40Calls += 1
              if (limit40Calls === 1) {
                return await new Promise<ArkmeTimelinePage>(resolve => { resolveReverseOldLimit40 = resolve })
              }
              return {
                source: selfSource,
                items: [timelineItem('rec-rev-new', 9500, { version: 2, textContent: '反向新摘要' })],
                hasMore: false,
                selfPrivacyEpoch: snap.epoch,
              }
            }
            return {
              source: selfSource,
              items: [timelineItem('rec-rev-new', 9500, { version: 2, textContent: '反向新摘要' })],
              hasMore: false,
              selfPrivacyEpoch: snap.epoch,
            }
          }
          // phase === 'continuation-vs-degraded-first'
          if (opts?.cursor?.itemUid) {
            limit40Calls += 1
            if (limit40Calls === 1) {
              return await new Promise<ArkmeTimelinePage>(resolve => { resolveOldContinuation = resolve })
            }
            return {
              source: selfSource,
              items: [],
              hasMore: false,
              selfPrivacyEpoch: snap.epoch,
            }
          }
          return {
            source: selfSource,
            items: [timelineItem('rec-head-only', 9900, { version: 3, textContent: '仅剩首条' })],
            hasMore: false,
            selfPrivacyEpoch: snap.epoch,
          }
        }),
      },
      withSelfRoleSnapshots: async (page: unknown) => page,
    }) as ArkmeService

    try {
      // 1) Older first-page read (limit=40) starts FIRST and obtains a valid SQLite ticket, then waits on network.
      const olderPromise = host.readSource(selfRef, { limit: 40 })
      await vi.waitFor(() => { expect(resolveOldLimit40).toBeDefined() })

      // 2) Newer first-page read (limit=20) suffers SQLite reserve failure (ticket=undefined), yet confirms '新摘要' first!
      const reserveSpy = vi.spyOn(selfFeed, 'reserve').mockImplementationOnce(() => { throw new Error('sqlite busy') })
      const newerPage = await host.readSource(selfRef, { limit: 20 })
      expect(reserveSpy).toHaveBeenCalledTimes(1)
      expect(newerPage.items[0]?.textContent).toBe('新摘要')
      await vi.waitFor(() => { expect(directory.currentSendToSelf(42)?.latestPreview).toBe('新摘要') })
      expect(pushedPreviews).toEqual(['新摘要'])

      // 3) Older limit=40 network response now arrives LAST with stale '旧摘要' at the same timestamp 9000.
      const snapEpoch = privacy.currentEpoch(42)
      resolveOldLimit40!({
        source: selfSource,
        items: [timelineItem('rec-old', 9000, { version: 1, textContent: '旧摘要' })],
        hasMore: false,
        selfPrivacyEpoch: snapEpoch,
      })

      // Wait for older read to be rejected as stale and start its retry (attempt 2), held before resolving!
      await vi.waitFor(() => { expect(resolveRetryLimit40).toBeDefined() })
      // Assert BEFORE retry commits: SQLite MUST NOT hold '旧摘要', directory & sidebar push MUST stay on '新摘要'!
      expect(selfFeed.read(config.environment, 42, undefined, 20).map(item => item.textContent)).not.toContain('旧摘要')
      expect(directory.currentSendToSelf(42)?.latestPreview).toBe('新摘要')
      expect(pushedPreviews).not.toContain('旧摘要')

      // 4) Release retry (attempt 2) with fresh '新摘要' -> converges cleanly across SQLite, directory, and sidebar!
      resolveRetryLimit40!({
        source: selfSource,
        items: [timelineItem('rec-new', 9000, { version: 2, textContent: '新摘要' })],
        hasMore: false,
        selfPrivacyEpoch: snapEpoch,
      })
      const olderConverged = await olderPromise
      expect(olderConverged.items[0]?.textContent).toBe('新摘要')
      expect(selfFeed.read(config.environment, 42, undefined, 20).map(item => item.textContent)).toEqual(['新摘要'])
      expect(directory.currentSendToSelf(42)?.latestPreview).toBe('新摘要')
      expect(pushedPreviews).not.toContain('旧摘要')

      // 5) Reverse degradation variant: older limit=40 fails reserve (ticket=undefined), newer limit=20 commits '反向新摘要' first,
      //    then older limit=40 returns '反向旧摘要' last -> MUST also be rejected and never clobber directory/sidebar!
      phase = 'older-reserve-fails'
      limit40Calls = 0
      pushedPreviews.length = 0
      reserveSpy.mockImplementationOnce(() => { throw new Error('sqlite busy on older') })
      const reverseOlderPromise = host.readSource(selfRef, { limit: 40 })
      await vi.waitFor(() => { expect(resolveReverseOldLimit40).toBeDefined() })
      await host.readSource(selfRef, { limit: 20 })
      await vi.waitFor(() => { expect(directory.currentSendToSelf(42)?.latestPreview).toBe('反向新摘要') })
      resolveReverseOldLimit40!({
        source: selfSource,
        items: [timelineItem('rec-rev-old', 9500, { version: 1, textContent: '反向旧摘要' })],
        hasMore: false,
        selfPrivacyEpoch: snapEpoch,
      })
      const reverseConverged = await reverseOlderPromise
      expect(reverseConverged.items[0]?.textContent).toBe('反向新摘要')
      expect(directory.currentSendToSelf(42)?.latestPreview).toBe('反向新摘要')
      expect(pushedPreviews).not.toContain('反向旧摘要')

      // 6) Continuation vs degraded overlapping first-page variant: older continuation read (valid ticket) in flight while
      //    newer degraded first-page read (reserve failed, hasMore: false) confirms -> older continuation MUST NOT commit stale older rows to SQLite!
      phase = 'continuation-vs-degraded-first'
      limit40Calls = 0
      const olderContPromise = host.readSource(selfRef, {
        limit: 40,
        cursor: { itemUid: 'rec-head-only', sendAtMillis: 9900 },
      })
      await vi.waitFor(() => { expect(resolveOldContinuation).toBeDefined() })
      reserveSpy.mockImplementationOnce(() => { throw new Error('sqlite busy on newer first page') })
      await host.readSource(selfRef, { limit: 20 })
      resolveOldContinuation!({
        source: selfSource,
        items: [timelineItem('rec-deleted-older', 7000, { version: 1, textContent: '已删更早旧行' })],
        hasMore: false,
        selfPrivacyEpoch: snapEpoch,
      })
      const contConverged = await olderContPromise
      expect(contConverged.items).toEqual([])
      expect(selfFeed.read(config.environment, 42, undefined, 20).map(item => item.itemUid)).not.toContain('rec-deleted-older')
    } finally {
      directory.dispose()
      runtime.dispose()
      db.close()
    }
  })

  it('clears complete cached and persisted topic directory immediately when page 1 of a refresh advances selfPrivacyEpoch while page 2 hangs or fails', async () => {
    let persisted: unknown
    let phase: 'initial' | 'refresh' = 'initial'
    let rejectPage2!: (error: Error) => void
    const topic1Old: ArkmeSourceItem = {
      kind: 'topic', sourceRef: 't1', topicHierarchyKey: 't1', displayName: '主题一',
      latestPreview: '锁前主题密文摘要', activeAtMillis: 9000, unreadCount: 0,
    }
    const topic1Hidden: ArkmeSourceItem = { ...topic1Old, latestPreview: '已隐藏' }
    const selfItem: ArkmeSourceItem = {
      kind: 'send_to_self', sourceRef: 'self-all', displayName: '发给自己',
      latestPreview: '锁前发给自己密文', activeAtMillis: 9000, unreadCount: 0,
    }
    const selfItemHidden: ArkmeSourceItem = { ...selfItem, latestPreview: '已隐藏' }
    const defaultCat: ArkmeSourceItem = {
      kind: 'default_category', sourceRef: 'self-default', displayName: '未分类', activeAtMillis: 1, unreadCount: 0,
    }
    const cache = new SelfTopicDirectoryCache(
      42,
      'prod',
      async (cursor) => {
        if (phase === 'initial') {
          return {
            directory: 'send_to_self',
            items: [selfItem, defaultCat, topic1Old],
            hasMore: false,
            selfPrivacyEpoch: '0:0:0',
          }
        }
        if (cursor === undefined) {
          return {
            directory: 'send_to_self',
            items: [selfItemHidden, defaultCat, topic1Hidden],
            hasMore: true,
            nextCursor: 'page-2',
            selfPrivacyEpoch: '0:0:1',
          }
        }
        return await new Promise<ArkmeSourceList>((_resolve, reject) => { rejectPage2 = reject })
      },
      () => undefined,
      value => { persisted = value },
    )
    try {
      // 1) Initial scan completes at epoch 0:0:0 with pre-lock summaries.
      await cache.ensure(true)
      expect(cache.getSnapshot().complete).toBe(true)
      expect(JSON.stringify(cache.getSnapshot())).toContain('锁前主题密文摘要')
      expect(JSON.stringify(persisted)).not.toContain('锁前主题密文摘要')
      expect((persisted as { selfTopics?: { complete?: boolean }; sources?: { send_to_self?: ArkmeSourceItem[] } } | undefined)?.selfTopics?.complete).toBe(true)
      expect((persisted as { sources?: { send_to_self?: ArkmeSourceItem[] } } | undefined)?.sources?.send_to_self?.some(item => item.sourceRef === 't1')).toBe(true)

      // 2) Refresh page 1 discovers epoch 0:0:1 while page 2 hangs.
      phase = 'refresh'
      const refreshing = cache.ensure(true)
      await vi.waitFor(() => { expect(rejectPage2).toBeDefined() })

      // While page 2 is hanging: old pre-lock summaries MUST already be gone from BOTH memory and persisted cache!
      expect(cache.getSnapshot().complete).toBe(false)
      expect(JSON.stringify(cache.getSnapshot())).not.toContain('锁前主题密文摘要')
      expect(JSON.stringify(cache.getSnapshot())).not.toContain('锁前发给自己密文')
      expect((persisted as { selfTopics?: { complete?: boolean }; sources?: { send_to_self?: ArkmeSourceItem[] } } | undefined)?.selfTopics?.complete).toBe(false)
      expect((persisted as { sources?: { send_to_self?: ArkmeSourceItem[] } } | undefined)?.sources?.send_to_self).toEqual([])
      expect(cache.getSnapshot().sources.find(item => item.sourceRef === 't1')?.latestPreview).toBe('已隐藏')

      // 3) Page 2 fails with network error -> complete MUST stay false and old pre-lock summaries MUST stay absent!
      rejectPage2(new Error('network timeout on page 2'))
      await refreshing
      expect(cache.getSnapshot().complete).toBe(false)
      expect(JSON.stringify(cache.getSnapshot())).not.toContain('锁前主题密文摘要')
      expect(JSON.stringify(persisted)).not.toContain('锁前主题密文摘要')
    } finally {
      cache.dispose()
    }
  })

  it('strips stale disk-cached sendToSelf.latestPreview during cold start restore so offline-locked summaries never leak while privacy snapshot is pending or failing', async () => {
    const { ArkmeChatDirectoryStore } = await import('../src/client/chat-directory-store.js')
    const fetchImpl = vi.fn(async () => new Response(JSON.stringify({ code: 0, data: { items: [], has_more: false } }), { status: 200 })) as typeof fetch
    const selfSourceOnDisk: ArkmeSourceItem = {
      kind: 'send_to_self',
      sourceRef: 'ref-self-disk',
      sourceKey: 'send_to_self:all',
      displayName: '发给自己',
      activeAtMillis: 9000,
      unreadCount: 0,
      latestPreview: '离线期间被锁旧摘要',
    }
    const diskCache: ArkmeSourceList = {
      directory: 'root',
      items: [],
      hasMore: false,
      projection: {
        phase: 'complete',
        revision: 4,
        cachedAtMillis: Date.now(),
        pendingChanges: false,
        bots: [],
        visibility: [],
        sendToSelf: selfSourceOnDisk,
        sendToSelfPrivacyEpoch: '0:0:2',
      },
    }
    const runtime = new ServiceRuntime(config, sessions, {
      async uniqueCode() { return 'secret' },
      async readDirectoryCache() { return diskCache },
      async writeDirectoryCache() {},
    } as unknown as StateStore, fetchImpl)
    const privacy = new ArkmePrivacyVisibilityService(runtime)
    const sources = new SourceService(runtime, new ProfileService(runtime), {
      async summary() { return { recordCount: 1, wordsCount: 0, totalSec: 0 } },
      recordItem: makeRecordItem,
    }, privacy)
    const directory = new ConversationDirectoryService(
      runtime, sources, {} as never, async () => ({ items: [] }),
      async () => ({ bytes: Buffer.alloc(0), mimeType: 'image/png', url: '' }),
    )
    try {
      // Cold-start local-first read restores sendToSelf metadata WITHOUT unverified disk plaintext or old-process epoch!
      const coldPage = await directory.read(false)
      expect(coldPage.projection?.sendToSelf?.sourceRef).toBe('ref-self-disk')
      expect(coldPage.projection?.sendToSelf?.latestPreview).toBeUndefined()
      expect(coldPage.projection?.sendToSelfPrivacyEpoch).toBeUndefined()

      // Even if a fresh client already established 0:0:0, applying the cold-start page never surfaces disk plaintext.
      arkmeSelfPrivacyAuthority.markNetworkTimelineVerified('prod:42', '0:0:0')
      const clientDir = new ArkmeChatDirectoryStore({ loadPage: async () => coldPage })
      clientDir.activateAccount('prod:42')
      clientDir.applyHostPage(coldPage)
      expect(clientDir.getSnapshot().projection?.sendToSelf?.latestPreview).toBeUndefined()
    } finally {
      directory.dispose()
      runtime.dispose()
    }
  })
})
