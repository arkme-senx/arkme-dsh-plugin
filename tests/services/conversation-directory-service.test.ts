import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { ArkmeLocalDatabase } from '../../src/local-database.js'
import { ArkmeStateStore } from '../../src/state-store.js'
import { UnifiedTimelineCache } from '../../src/unified-timeline-cache.js'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { conversationListPreferenceRefKey } from '../../src/services/conversation-list-preference-service.js'
import { ArkmePluginError } from '../../src/services/service.js'
import { ConversationDirectoryService, mergeDirectorySource } from '../../src/services/conversation-directory-service.js'
import type { ServiceRuntime } from '../../src/services/service.js'
import type { SourceService } from '../../src/services/source-service.js'
import type { ConversationDirectoryVisibilityService } from '../../src/services/conversation-directory-visibility-service.js'
import type { ArkmeSourceItem, ArkmeSourceList } from '../../src/types.js'

function gate<T>() { let resolve!: (value: T) => void; let reject!: (error: Error) => void; const promise = new Promise<T>((yes, no) => { resolve = yes; reject = no }); return { promise, resolve, reject } }
const row = (id: number, extra: Partial<ArkmeSourceItem> = {}): ArkmeSourceItem => ({ sourceRef: `ref-${id}`, sourceKey: `key-${id}`, kind: 'private_chat', displayName: `Chat ${id}`, activeAtMillis: id, unreadCount: 0, latestSequence: id, ...extra })
const page = (items: ArkmeSourceItem[], nextCursor?: string): ArkmeSourceList => ({ directory: 'root', items, hasMore: nextCursor !== undefined, ...(nextCursor === undefined ? {} : { nextCursor }) })
const owners: ConversationDirectoryService[] = []
afterEach(() => { for (const owner of owners.splice(0)) owner.reset(); vi.useRealTimers() })
function setup(load: (cursor?: string) => Promise<ArkmeSourceList>, cached?: ArkmeSourceList, restoreBots?: (items: import('../../src/types.js').ArkmeBotSummary[], userId: number) => Promise<import('../../src/types.js').ArkmeBotSummary[]>, readLocalTimeline?: (sourceRef: string, signal: AbortSignal) => Promise<import('../../src/types.js').ArkmeTimelinePage>,
  readRestrictedSources?: (userId: number, keys: readonly string[]) => Promise<string[]>) {
  let userId = 1
  const write = vi.fn(async (_userId: number, _page: ArkmeSourceList) => undefined)
  const emitted: ArkmeSourceList[] = []
  const source = { listSources: vi.fn(async (_directory, options) => { expect(options.limit).toBe(50); return await load(options.cursor) }),
    chatDirectorySourceKey: vi.fn(async (_userId: number, uid: string) => `key-${uid}`),
    openSourceRef: vi.fn(async (ref: string) => ({ userId, ownerRef: ref.startsWith('ref-') ? ref.slice(4) : ref })),
    hydrateDirectoryPage: vi.fn(async (items: ArkmeSourceItem[]) => items),
    invalidateSourceListCache: vi.fn(),
    deleteChatSource: vi.fn(),
    pruneChatSourceCache: vi.fn(),
    setChatSource: vi.fn() }
  const preferences = { queryAffected: vi.fn(async (refs: string[], _bots: string[], expected: ReadonlyMap<string, number>) => ({
    items: refs.map(entryRef => ({ entryKind: 'source' as const, entryRef, hidden: true })), matched: [...expected.keys()],
  })), query: vi.fn(async (refs: string[]) => ({ items: refs.map(entryRef => ({ entryKind: 'source' as const, entryRef, hidden: false })) })) }
  const runtime = { config: { environment: 'test' }, authenticatedChatPost: vi.fn(async (path: string, body: { chat_session_uids?: string[]; chat_session_uid?: string }) => (
    path === '/api/v1/chats/detail'
      ? { session: { chat_session_uid: body.chat_session_uid ?? '' }, current_member: { status: 1 }, current_policy: { user_id: userId, pin_state: 2, privacy_state: 1, update_at: 20 } }
      : { items: (body.chat_session_uids ?? []).map(uid => ({ session: { chat_session_uid: uid }, current_policy: { user_id: userId, pin_state: 2, privacy_state: 1, update_at: 20 } })) }
  )), requireSession: async () => ({ userId }), accountScopedSession: async () => ({ userId }), stateStore: { readDirectoryCache: async (_userId: number) => cached, writeDirectoryCache: write } }
  const readBots = vi.fn(async () => ({ items: [] as import('../../src/types.js').ArkmeBotSummary[] }))
  const warmAvatar = vi.fn(async () => undefined)
  const owner = new ConversationDirectoryService(runtime as unknown as ServiceRuntime, source as unknown as SourceService, preferences as unknown as ConversationDirectoryVisibilityService, readBots, warmAvatar, value => { emitted.push(value) }, restoreBots, readLocalTimeline, readRestrictedSources)
  owners.push(owner)
  return { owner, source, write, emitted, preferences, runtime, readBots, warmAvatar, switchUser: (id: number) => { userId = id; owner.reset() } }
}

describe('local-first directory', () => {
  it('recovers only the matching latest preview before displaying the cached directory', async () => {
    const cached = [row(1, { latestSequence: 7, latestPreviewUnavailable: true }), row(2, { latestSequence: 8, latestPreviewUnavailable: true })]
    const remote = gate<ArkmeSourceList>()
    const test = setup(() => remote.promise, page(cached), undefined, async ref => ({
      source: cached.find(source => source.sourceRef === ref)!,
      items: [{ itemUid: 'video', sequence: 7, title: '', textContent: '', conversationPreview: '[视频]说明',
        senderName: '同事', isMe: false, status: 1, sendAtMillis: 10 }],
      hasMore: false,
    }))
    const first = await test.owner.read()
    expect(first.items[0]).toMatchObject({ latestPreview: '[视频]说明', latestPreviewUnavailable: false })
    expect(first.items[1]?.latestPreview).toBeUndefined()
    remote.resolve(page(cached))
    await test.owner.settled()
  })
  it('keeps a same-sequence media preview on temporary failure and replaces it after opening the latest message', async () => {
    let current = row(1, {latestSequence:7,latestPreview:'[图片]说明'})
    const test = setup(async () => page([current]))
    await test.owner.read()
    await test.owner.settled()
    current = row(1, {latestSequence:7,latestPreviewUnavailable:true})
    await test.owner.read(true)
    await test.owner.settled()
    expect((await test.owner.read()).items[0]?.latestPreview).toBe('[图片]说明')
    current = row(1, {latestSequence:8,latestPreviewUnavailable:true})
    await test.owner.read(true)
    await test.owner.settled()
    expect((await test.owner.read()).items[0]?.latestPreview).toBeUndefined()
    const source = (await test.owner.read()).items[0]!
    test.owner.rememberTimelinePreview(1, {source,items:[{
      itemUid:'video',sequence:8,title:'',textContent:'视频说明',senderName:'同事',isMe:false,status:1,sendAtMillis:10,
      contentBlocks:[{kind:'video',mediaRef:'video',fileName:'clip.mp4',mimeType:'video/mp4',size:1,sortOrder:0}],
    }],hasMore:false})
    expect((await test.owner.read()).items[0]).toMatchObject({latestPreview:'[视频] 视频说明',latestPreviewUnavailable:false})
  })
  it.each([false, true])('refreshes only the affected unread row and respects a concurrent read (read=%s)', async read => {
    const current = row(1, { latestSequence: 4, readSequence: 4, latestPreview: 'previous' })
    const test = setup(async () => page([current, row(2)]))
    await test.owner.read()
    await test.owner.settled()
    const snapshot = gate<{ items: Array<{ session: { chat_session_uid: string }; current_policy: { user_id: number; pin_state: number; update_at: number }; unread_snapshot: { session_last_seq: number; read_seq: number; unread_count: number } }> }>()
    test.runtime.authenticatedChatPost.mockImplementationOnce(() => snapshot.promise)
    const signal = new AbortController().signal
    const request = test.owner.refreshSyncedUnread({ userId: 1, accessToken: '', refreshToken: '' }, [{
      uid: '1', sourceKey: current.sourceKey!, sequence: 7,
      item: { itemUid: 'm', senderName: 'peer', isMe: false, sendAtMillis: 10, title: '', textContent: 'committed', status: 1 },
    }], signal)
    if (read) await test.owner.accept({ type: 'read-ack', revision: 1, sourceRef: current.sourceRef, sourceKey: current.sourceKey, effectiveReadSequence: 7, unreadCount: 0 })
    snapshot.resolve({ items: [{ session: { chat_session_uid: '1' }, current_policy: { user_id: 1, pin_state: 1, update_at: 1 },
      unread_snapshot: { session_last_seq: 7, read_seq: 4, unread_count: 3 } }] })
    await request
    expect(test.runtime.authenticatedChatPost).toHaveBeenCalledWith('/api/v1/chats/display-snapshots',
      { chat_session_uids: ['1'] }, expect.anything(), signal, expect.objectContaining({ lane: 'background-read' }))
    expect((await test.owner.read()).items.find(item => item.sourceKey === 'key-1')).toMatchObject({
      unreadCount: read ? 0 : 3, latestPreview: read ? 'previous' : 'committed',
      activeAtMillis: read ? 1 : 10,
    })
    expect(test.source.listSources).toHaveBeenCalledTimes(1)
  })

  it('allows a current nickname page through a concurrent read acknowledgement', async () => {
    const remote = gate<ArkmeSourceList>()
    const initial = row(1, { displayName: '旧名字', privateNickname: '旧名字', latestSequence: 7 })
    const cached = { ...page([initial]), projection: { revision: 1, phase: 'cached' as const, cachedAtMillis: 1, bots: [], visibility: [] } }
    const test = setup(() => remote.promise, cached)
    await test.owner.read()
    await test.owner.accept({ type: 'read-ack', revision: 2, sourceRef: initial.sourceRef, sourceKey: initial.sourceKey!, effectiveReadSequence: 7, unreadCount: 0 })
    remote.resolve(page([{ ...initial, displayName: '当前昵称', privateNickname: '当前昵称' }]))
    await test.owner.settled()
    expect((await test.owner.read()).items[0]).toMatchObject({ displayName: '当前昵称', readSequence: 7 })
  })

  it('keeps a live nickname change when an older same-sequence page arrives afterwards', async () => {
    const remote = gate<ArkmeSourceList>()
    const initial = row(1, { displayName: '旧名字', privateNickname: '旧名字', latestSequence: 7 })
    const cached = { ...page([initial]), projection: { revision: 1, phase: 'cached' as const, cachedAtMillis: 1, bots: [], visibility: [] } }
    const test = setup(() => remote.promise, cached)
    await test.owner.read()
    const current = { ...initial, displayName: '当前昵称', privateNickname: '当前昵称' }
    await test.owner.accept({ type: 'sessions-delta', revision: 2, updates: [{ sourceKey: current.sourceKey!, source: current, timelineItems: [] }] })
    remote.resolve(page([initial]))
    await test.owner.settled()
    expect((await test.owner.read()).items[0]).toMatchObject({ displayName: '当前昵称', privateNickname: '当前昵称', latestSequence: 7 })
    expect(test.write).toHaveBeenLastCalledWith(1, expect.objectContaining({ items: [expect.objectContaining({ displayName: '当前昵称' })] }))
  })

  it('persists and restores member activity while rejecting same-sequence older pages', async () => {
    const activity = row(1, { kind: 'group_chat', latestSequence: 7, activeAtMillis: 200,
      latestPreview: '李四 加入了群聊', latestActivityAtMillis: 200, latestActivityKind: 'member_joined' })
    const cached = { ...page([activity]), projection: { revision: 8, phase: 'cached' as const, cachedAtMillis: 1, bots: [], visibility: [] } }
    const older = row(1, { kind: 'group_chat', latestSequence: 7, latestPreview: '旧消息', latestActivityAtMillis: 100, latestActivityKind: 'record' })
    const test = setup(async () => page([older]), cached)
    expect((await test.owner.read()).items[0]).toMatchObject(activity)
    await test.owner.settled()
    expect((await test.owner.read()).items[0]).toMatchObject({ latestPreview: activity.latestPreview, latestActivityAtMillis: 200 })
    expect(test.write).toHaveBeenLastCalledWith(1, expect.objectContaining({ items: [expect.objectContaining({ latestActivityAtMillis: 200 })] }))
    const next = { ...activity, latestPreview: '新消息', latestActivityAtMillis: 201, latestActivityKind: 'record' as const, latestSequence: 8 }
    expect(mergeDirectorySource(activity, next).latestPreview).toBe('新消息')
  })

  it('refreshes a persisted generic card preview even when the last message sequence is unchanged', async () => {
    const cached = { ...page([row(1, { latestSequence: 8, latestPreview: '[卡片]' })]),
      projection: { revision: 8, phase: 'cached' as const, cachedAtMillis: 1, bots: [], visibility: [] } }
    const remote = gate<ArkmeSourceList>()
    const test = setup(() => remote.promise, cached)
    expect((await test.owner.read()).items[0]?.latestPreview).toBe('[卡片]')
    remote.resolve(page([row(1, { latestSequence: 8, latestPreview: '视频通话 已接听 00:59' })]))
    await test.owner.settled()
    expect((await test.owner.read()).items[0]?.latestPreview).toBe('视频通话 已接听 00:59')
    expect(test.write).toHaveBeenLastCalledWith(1, expect.objectContaining({
      items: expect.arrayContaining([expect.objectContaining({ latestPreview: '视频通话 已接听 00:59' })]),
    }))
  })

  it('publishes the first twenty rows before slow page two, avatars, or disk', async () => {
    const next = gate<ArkmeSourceList>(); const avatar = gate<ArkmeSourceItem[]>(); const disk = gate<void>()
    const test = setup(async cursor => cursor === undefined ? page(Array.from({ length: 20 }, (_, i) => row(i)), 'next') : next.promise)
    test.source.hydrateDirectoryPage.mockImplementation(() => avatar.promise)
    test.write.mockImplementation(() => disk.promise)
    const first = await test.owner.read()
    expect(first.items).toHaveLength(20)
    expect(first.projection?.phase).toBe('syncing')
    expect(test.source.listSources.mock.calls[0]?.[1].background).toBe(false)
    next.resolve(page([row(21)])); avatar.resolve([]); disk.resolve()
    await test.owner.settled()
    expect(test.source.listSources.mock.calls[1]?.[1].background).toBe(true)
    expect((await test.owner.read()).items).toHaveLength(21)
  })

  it('restores the entire local list with pins and hidden state before remote resolves', async () => {
    const firstPage = gate<ArkmeSourceList>()
    const secondPage = gate<ArkmeSourceList>()
    const cached = { ...page([row(1, { isPinned: true, avatarRef: 'local-avatar' }), row(2)]), projection: { revision: 8, phase: 'cached' as const, cachedAtMillis: 1, bots: [], visibility: [{ entryKind: 'source' as const, entryRef: 'ref-2', hidden: true }] } }
    const test = setup(cursor => cursor === undefined ? firstPage.promise : secondPage.promise, cached)
    expect(await test.owner.read()).toMatchObject({ items: cached.items, projection: { visibility: cached.projection.visibility, bots: [] } })
    firstPage.resolve(page([row(3)], 'next'))
    await vi.waitFor(() => expect(test.source.listSources).toHaveBeenCalledTimes(2))
    expect((await test.owner.read()).items.map(item => item.sourceRef)).toEqual(['ref-1', 'ref-2', 'ref-3'])
    secondPage.resolve(page([row(1, { isPinned: true, avatarRef: 'local-avatar' }), row(2)]))
    await test.owner.settled()
    expect((await test.owner.read()).items.map(item => item.sourceRef)).toEqual(['ref-1', 'ref-2', 'ref-3'])
  })

  it('automatically drains more than ten twenty-row pages without user input', async () => {
    const test = setup(async cursor => { const index = Number(cursor ?? 0); return page(Array.from({ length: 20 }, (_, offset) => row(index * 20 + offset)), index < 11 ? String(index + 1) : undefined) })
    await test.owner.read(); await test.owner.settled()
    expect(test.source.listSources).toHaveBeenCalledTimes(12)
    expect((await test.owner.read()).items).toHaveLength(240)
  })

  it('retains its first page and joins repeated refreshes while a rate-limited cursor waits', async () => {
    const limited = gate<number>()
    const attempts: (string | undefined)[] = []
    const starts: number[] = []
    const test = setup(async cursor => {
      attempts.push(cursor)
      starts.push(performance.now())
      if (cursor === undefined) return page([row(1)], 'next')
      if (attempts.length === 2) {
        limited.resolve(performance.now())
        throw new ArkmePluginError('arkme-code-1002', '请求较频繁', true, 502,
          { failureKind: 'rate_limited', retryAfterMillis: 1150 })
      }
      return page([row(2)])
    })
    expect((await test.owner.read()).items).toEqual([row(1)])
    const failureAt = await limited.promise
    const baseline = test.owner.complete()
    const repeated = await Promise.all([test.owner.read(true), test.owner.read(true)])
    expect(repeated.map(value => value.items.map(item => item.sourceKey))).toEqual([['key-1'], ['key-1']])
    expect(attempts).toEqual([undefined, 'next'])
    expect((await baseline).items).toEqual([row(1), row(2)])
    await test.owner.settled()
    expect(attempts).toEqual([undefined, 'next', 'next'])
    expect(starts[2]! - failureAt).toBeGreaterThanOrEqual(1145)
    expect(test.emitted.every(value => value.projection?.phase !== 'failed')).toBe(true)
    expect(test.emitted.at(-1)?.projection?.phase).toBe('complete')
  })

  it('cancels a pending cursor retry when the account changes', async () => {
    const limited = gate<void>()
    const test = setup(async cursor => {
      if (cursor === undefined) return page([row(1)], 'next')
      limited.resolve()
      throw new ArkmePluginError('arkme-http-error', 'too many requests', true, 502,
        { upstreamStatus: 429, retryAfterMillis: 10_000 })
    })
    await test.owner.read()
    await limited.promise
    const baseline = test.owner.complete()
    const settled = test.owner.settled()
    // Let complete join the old account's scan before changing the account.
    await new Promise<void>(resolve => setImmediate(resolve))
    test.switchUser(2)
    await expect(baseline).rejects.toMatchObject({ name: 'AbortError' })
    await expect(settled).rejects.toMatchObject({ name: 'AbortError' })
    expect(test.source.listSources).toHaveBeenCalledTimes(2)
    expect(test.emitted.every(value => value.projection?.phase !== 'failed')).toBe(true)
  })

  it('leaves cached pages usable after a long rate limit without an automatic full rescan', async () => {
    vi.useFakeTimers()
    const test = setup(async cursor => {
      if (cursor === undefined) return page([row(1)], 'next')
      throw new ArkmePluginError('arkme-code-1002', '请求较频繁', true, 502,
        { failureKind: 'rate_limited', retryAfterMillis: 60_000 })
    })
    await test.owner.read()
    const settled = expect(test.owner.settled()).rejects.toMatchObject({ failureKind: 'rate_limited' })
    await vi.advanceTimersByTimeAsync(120_000)
    await settled
    expect(await test.owner.read()).toMatchObject({ items: [row(1)], projection: { phase: 'failed' } })
    expect(test.source.listSources).toHaveBeenCalledTimes(2)
  })

  it('uses one scan when manual retry supersedes scheduled full recovery', async () => {
    vi.useFakeTimers()
    const cached = { ...page([row(1)]), projection: { revision: 1, phase: 'cached' as const, cachedAtMillis: 1, bots: [], visibility: [] } }
    let available = false
    const test = setup(async () => {
      if (!available) throw new Error('offline')
      return page([row(1)])
    }, cached)
    await test.owner.read()
    await expect(test.owner.settled()).rejects.toThrow('offline')
    available = true
    await test.owner.read(true)
    await vi.advanceTimersByTimeAsync(2000)
    await test.owner.settled()
    expect(test.source.listSources).toHaveBeenCalledTimes(2)
    expect(test.emitted.at(-1)?.projection?.phase).toBe('complete')
  })

  it('joins notification and browser reads in one scan', async () => {
    const remote = gate<ArkmeSourceList>(); const test = setup(() => remote.promise)
    const baseline = test.owner.complete(); const first = test.owner.read()
    remote.resolve(page([row(1)])); await Promise.all([baseline, first])
    expect(test.source.listSources).toHaveBeenCalledTimes(1)
  })

  it('keeps first-page rows on background failure and rejects a repeated cursor', async () => {
    const test = setup(async cursor => cursor === undefined ? page([row(1)], 'same') : page([row(2)], 'same'))
    await test.owner.read()
    await expect(test.owner.settled()).rejects.toThrow('游标')
    expect(test.emitted.at(-1)?.projection?.phase).toBe('failed')
    expect(test.emitted.flatMap(value => value.items)).toContainEqual(row(1))
  })

  it('never publishes an old account page after reset', async () => {
    const remote = gate<ArkmeSourceList>(); const test = setup(() => remote.promise)
    const first = test.owner.read(); await vi.waitFor(() => expect(test.source.listSources).toHaveBeenCalledTimes(1))
    test.switchUser(2); remote.resolve(page([row(1)]))
    await expect(first).rejects.toThrow()
    expect(test.emitted).toEqual([])
  })

  it('merges message and pin versions independently and preserves unknown avatar fields', () => {
    const local = row(1, { latestSequence: 8, latestPreview: 'new', isPinned: true, chatPolicyUpdatedAtMillis: 20, avatarRef: 'cached' })
    expect(mergeDirectorySource(local, row(1, { latestSequence: 7, latestPreview: 'old', isPinned: false, chatPolicyUpdatedAtMillis: 21 }))).toMatchObject({ latestSequence: 8, latestPreview: 'new', isPinned: false, avatarRef: 'cached' })
    expect(mergeDirectorySource(local, row(1, { latestSequence: 9, isPinned: false, chatPolicyUpdatedAtMillis: 19 }))).toMatchObject({ latestSequence: 9, isPinned: true })
  })
  it('uses the retained newer signed activity when reconciling a stale page dismissal', async () => {
    const current = row(1, { sourceRef: 'newer-ref', latestSequence: 10, activeAtMillis: 10 })
    const cached = { ...page([current]), projection: { revision: 3, phase: 'cached' as const, cachedAtMillis: 1, bots: [], visibility: [] } }
    const test = setup(async () => page([row(1, { sourceRef: 'older-ref', latestSequence: 5, activeAtMillis: 5 })]), cached)
    await test.owner.read(); await test.owner.settled()
    expect(test.preferences.query).toHaveBeenCalledWith(['newer-ref'], [], expect.any(AbortSignal))
    expect((await test.owner.read()).items[0]).toMatchObject({ sourceRef: 'newer-ref', latestSequence: 10 })
  })

  it('retains a cached Bot absent from a refresh until explicit deletion', async () => {
    const bot = { botRef: 'cached-bot', directoryKey: 'bot-key', name: 'Saved Bot' }
    const cached = { ...page([row(1)]), projection: { revision: 1, phase: 'cached' as const, cachedAtMillis: 1, visibility: [], bots: [bot] } } as ArkmeSourceList
    const test = setup(async () => page([row(1)]), cached)
    await test.owner.read(); await test.owner.settled()
    expect((await test.owner.read()).projection?.bots).toHaveLength(1)
    await test.owner.forgetBot('cached-bot')
    expect((await test.owner.read()).projection?.bots).toHaveLength(0)
  })

})


describe('final review regressions', () => {
  it.each([false, true])('does not requery confirmed visible rows for 100 arrivals (older page pending: %s)', async scanning => {
    const older = gate<ArkmeSourceList>()
    const test = setup(async cursor => cursor ? older.promise : page([row(1)], scanning ? 'older' : undefined))
    await test.owner.read()
    if (!scanning) await test.owner.settled()
    test.preferences.query.mockClear()
    for (let sequence = 2; sequence <= 101; sequence++) {
      await test.owner.accept({ type: 'sessions-delta', revision: sequence, updates: [{ source: row(1, {
        sourceRef: `ref-1-${sequence}`, latestSequence: sequence, activeAtMillis: sequence,
      }), timelineItems: [] }] })
    }
    expect(test.preferences.query).not.toHaveBeenCalled()
    expect((await test.owner.read()).projection?.visibility).toContainEqual({ entryKind: 'source', entryRef: 'ref-1-101', hidden: false })
    expect((await test.owner.read()).items[0]?.latestSequence).toBe(101)
    older.resolve(page([])); await test.owner.settled()
  })

  it('still reconciles hidden and newly discovered rows on arrivals', async () => {
    const test = setup(async () => page([row(1)]))
    await test.owner.read(); await test.owner.settled()
    await test.owner.confirmVisibility('source', 'ref-1', true, 1)
    test.preferences.query.mockClear()
    await test.owner.accept({ type: 'sessions-delta', revision: 10, updates: [
      { source: row(1, { latestSequence: 10, activeAtMillis: 10 }), timelineItems: [] },
      { source: row(2), timelineItems: [] },
    ] })
    expect(test.preferences.query).toHaveBeenCalledExactlyOnceWith(['ref-1', 'ref-2'], [], expect.any(AbortSignal))
    expect((await test.owner.read()).projection?.visibility).toEqual(expect.arrayContaining([
      { entryKind: 'source', entryRef: 'ref-1', hidden: false }, { entryKind: 'source', entryRef: 'ref-2', hidden: false },
    ]))
  })

  it('keeps an acknowledged read when a later equal-sequence refresh is stale', async () => {
    const test = setup(async () => page([row(1, { latestSequence: 10, unreadCount: 4 })]))
    await test.owner.read(); await test.owner.settled()
    await test.owner.accept({ type: 'read-ack', revision: 1, sourceKey: 'key-1', sourceRef: 'ref-1', effectiveReadSequence: 10, unreadCount: 0 })
    await test.owner.read(true); await test.owner.settled()
    expect((await test.owner.read()).items[0]?.unreadCount).toBe(0)
  })

  it('does not lose a preference invalidation received during a scan', async () => {
    const next = gate<ArkmeSourceList>()
    const test = setup(async cursor => cursor === undefined ? page([row(1)], 'next') : next.promise)
    await test.owner.read()
    await test.owner.accept({ type: 'conversation-list-preference-invalidated', revision: 1 })
    test.preferences.query.mockImplementation(async refs => ({ items: refs.map(entryRef => ({ entryKind: 'source', entryRef, hidden: true })) }))
    next.resolve(page([]))
    await test.owner.settled()
    expect((await test.owner.read()).projection?.visibility).toContainEqual({ entryKind: 'source', entryRef: 'ref-1', hidden: true })
  })

  it('preserves a newer live message visibility when an older preference query resolves last', async () => {
    const test = setup(async () => page([row(1)]))
    await test.owner.read(); await test.owner.settled()
    await test.owner.confirmVisibility('source', 'ref-1', true, 1)
    const oldVisibility = gate<{items: {entryKind: 'source'; entryRef: string; hidden: boolean}[]}>()
    test.preferences.query.mockImplementationOnce(() => oldVisibility.promise)
    const old = test.owner.accept({ type: 'sessions-delta', revision: 1, updates: [{ source: row(1, { latestSequence: 2, activeAtMillis: 2, sourceRef: 'old-ref' }), timelineItems: [] }] })
    await vi.waitFor(() => expect(test.preferences.query).toHaveBeenCalledWith(['old-ref'], [], expect.any(AbortSignal)))
    await test.owner.accept({ type: 'sessions-delta', revision: 2, updates: [{ source: row(1, { latestSequence: 3, activeAtMillis: 3, sourceRef: 'new-ref' }), timelineItems: [] }] })
    oldVisibility.resolve({ items: [{ entryKind: 'source', entryRef: 'old-ref', hidden: true }] }); await old
    const result = await test.owner.read()
    expect(result.items[0]?.sourceRef).toBe('new-ref')
    expect(result.projection?.visibility).not.toContainEqual({ entryKind: 'source', entryRef: 'old-ref', hidden: true })
  })

  it('clears an authoritative removed group avatar, but does not clear on failed hydration', async () => {
    const test = setup(async () => page([row(1, { kind: 'group_chat', avatarRefs: ['avatar'], groupAvatar: { memberCount: 1, strategy: 'members', computedAtMillis: 1, slots: [{ avatarRef: 'avatar' }] } })]))
    await test.owner.read(); await test.owner.settled()
    test.source.hydrateDirectoryPage.mockImplementation(async items => items.map(({ groupAvatar, avatarRefs, ...item }) => item))
    await test.owner.read(true); await test.owner.settled()
    expect((await test.owner.read()).items[0]?.groupAvatar).toBeUndefined()
  })

  it('does not expose mutable owner state to SDK callers', async () => {
    const test = setup(async () => page([row(1)]))
    await test.owner.read(); await test.owner.settled()
    const result = await test.owner.read()
    result.items[0]!.displayName = 'consumer mutation'
    expect((await test.owner.read()).items[0]?.displayName).toBe('Chat 1')
  })
})


it('retains a read acknowledgement received before the first directory page', async () => {
  const remote = gate<ArkmeSourceList>(); const test = setup(() => remote.promise)
  const first = test.owner.read()
  await vi.waitFor(() => expect(test.source.listSources).toHaveBeenCalledOnce())
  await test.owner.accept({ type: 'read-ack', revision: 1, sourceKey: 'key-1', sourceRef: 'ref-1', effectiveReadSequence: 10, unreadCount: 0 })
  remote.resolve(page([row(1, { latestSequence: 10, unreadCount: 4 })]))
  expect((await first).items[0]).toMatchObject({ readSequence: 10, unreadCount: 0 })
  await test.owner.settled()
})

it('accepts restored unread relations at the same message sequence when the read cursor has not advanced', () => {
  expect(mergeDirectorySource(row(1, { latestSequence: 10, readSequence: 2, unreadCount: 1 }), row(1, { latestSequence: 10, readSequence: 2, unreadCount: 3 })).unreadCount).toBe(3)
})

it('does not reuse a completed notification baseline for a later connection', async () => {
  const test = setup(async () => page([row(1)]))
  const bots = gate<{ items: import('../../src/types.js').ArkmeBotSummary[] }>()
  test.readBots.mockImplementationOnce(() => bots.promise)
  await test.owner.complete()
  await vi.waitFor(() => expect(test.readBots).toHaveBeenCalledOnce())
  const second = test.owner.complete()
  bots.resolve({ items: [] })
  await second; await test.owner.settled()
  expect(test.source.listSources).toHaveBeenCalledTimes(2)
})

it('detaches an aborted caller while another caller receives the shared first page', async () => {
  const remote = gate<ArkmeSourceList>(); const test = setup(() => remote.promise)
  const controller = new AbortController()
  const canceled = test.owner.read(false, controller.signal)
  const another = test.owner.read()
  controller.abort(new Error('caller canceled'))
  await expect(canceled).rejects.toThrow('caller canceled')
  remote.resolve(page([row(1)]))
  expect((await another).items).toHaveLength(1)
  await test.owner.settled()
  expect(test.source.listSources).toHaveBeenCalledOnce()
})

it('drops late special and visibility projections from the previous account', async () => {
  const test = setup(async () => page([row(2)]))
  test.switchUser(2)
  await test.owner.rememberSpecial({ arkoProfile: { displayName: 'Old user', version: 1 } }, 1)
  await test.owner.confirmVisibility('bot', 'old-ref', true, 1)
  const result = await test.owner.read(); await test.owner.settled()
  expect(result.projection?.arkoProfile).toBeUndefined()
  expect(result.projection?.visibility).not.toContainEqual({ entryKind: 'bot', entryRef: 'old-ref', hidden: true })
})

it('loads a newly created Bot for pinning and warms its persisted image', async () => {
  const test = setup(async () => page([row(1)]))
  await test.owner.read(); await test.owner.settled()
  const bot = { botRef: 'new-bot', directoryKey: 'new-key', name: 'New', provider: 'openclaw' as const, description: '', status: 'offline' as const, directChatAvailable: true, avatarRef: 'bot-image' }
  test.readBots.mockResolvedValue({ items: [bot] })
  await test.owner.pinBot(bot.botRef, true)
  expect((await test.owner.read()).projection?.botPinnedKeys).toEqual(['new-key'])
  await test.owner.read(true); await test.owner.settled()
  expect(test.warmAvatar).toHaveBeenCalledWith('bot-image', expect.any(AbortSignal))
})

it('rolls back local Bot pinning on a failed durable write', async () => {
  const test = setup(async () => page([row(1)]))
  test.readBots.mockResolvedValue({ items: [{ botRef: 'bot', name: 'Bot', provider: 'openclaw', description: '', status: 'offline', directChatAvailable: true }] })
  await test.owner.read(); await test.owner.settled()
  test.write.mockRejectedValue(new Error('disk full'))
  await expect(test.owner.pinBot('bot', true)).rejects.toMatchObject({ code: 'directory-cache-write-failed' })
  expect((await test.owner.read()).projection?.botPinnedKeys).toEqual([])
  await test.owner.settled()
})


it('does not interpret sparse realtime avatar fields as an authoritative deletion', async () => {
  const avatar = { memberCount: 1, strategy: 'members', computedAtMillis: 1, slots: [{ avatarRef: 'saved-image' }] }
  const test = setup(async () => page([row(1, { kind: 'group_chat', avatarRefs: ['saved-image'], groupAvatar: avatar })]))
  await test.owner.read(); await test.owner.settled()
  await test.owner.accept({ type: 'sessions-delta', revision: 1, updates: [{ source: row(1, { kind: 'group_chat', latestSequence: 3, avatarRefs: [] }), timelineItems: [] }] })
  expect((await test.owner.read()).items[0]?.groupAvatar).toEqual(avatar)
})


it('flushes a queued old-account delta instead of overwriting it during account switch', async () => {
  const disk = gate<void>()
  const test = setup(async () => page([row(1)]))
  test.write.mockImplementationOnce(() => disk.promise)
  await test.owner.read()
  await vi.waitFor(() => expect(test.write).toHaveBeenCalledOnce())
  await test.owner.confirmPin('ref-1', true, 100)
  test.switchUser(2)
  await test.owner.read()
  disk.resolve()
  await test.owner.settled()
  expect(test.write.mock.calls.some(([userId, delta]) => userId === 1 && delta.items.some(item => item.isPinned === true))).toBe(true)
})


it('removes a denied chat preview on a cold directory and fences a late scan without removing another chat', async () => {
  const old = gate<ArkmeSourceList>()
  const stale = row(1, { latestPreview: 'private cached preview' })
  const other = row(2, { latestPreview: 'still visible' })
  const cached = page([stale, other])
  const test = setup(() => old.promise, cached)
  const denied = { type: 'message-sync-progress' as const, revision: 2,
    progress: { accountKey: 'test:1', cycle: 1, revision: 2, phase: 'idle' as const, completed: 0, total: 0, pending: 0, terminal: 0 },
    projections: [{ sourceKey: 'key-1', reset: 'restricted' as const, changes: [] }] }
  await test.owner.accept({ ...denied, progress: { ...denied.progress, accountKey: 'test:2' } })
  expect(test.write).not.toHaveBeenCalled()
  await test.owner.accept(denied)
  expect(test.source.listSources).not.toHaveBeenCalled()
  expect((await test.owner.read()).items).toEqual([other])
  const notificationBaseline = test.owner.complete()
  await test.owner.accept({ ...denied, projections: [{ sourceKey: 'key-2', reset: 'restricted', changes: [] }] })
  old.resolve(page([other]))
  expect((await notificationBaseline).items).toEqual([])
  await test.owner.settled()
  expect((await test.owner.read()).items).toEqual([])
  expect(test.write.mock.calls.at(-1)?.[1].projection?.removedSourceKeys).toEqual(expect.arrayContaining(['key-1', 'key-2']))
})

function accessEvent(reset: 'accessible' | 'restricted', revision: number, ...sourceKeys: string[]) {
  return {
    type: 'message-sync-progress' as const, revision,
    progress: { accountKey: 'test:1', cycle: 1, revision, phase: 'idle' as const, completed: 0, total: 0, pending: 0, terminal: 0 },
    projections: sourceKeys.map(sourceKey => ({ sourceKey, reset, changes: [] })),
  }
}

it('checks persisted membership in one batch after a directory deletion rolls back and the Host restarts', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'arkme-directory-membership-'))
  let records = new ArkmeLocalDatabase(directory, new ArkmeStateStore(directory))
  let timeline = new UnifiedTimelineCache(directory)
  const remote = gate<ArkmeSourceList>()
  const rows = Array.from({ length: 64 }, (_, i) => row(i + 1, {
    kind: i % 2 === 0 ? 'private_chat' : 'group_chat', latestPreview: `cached preview ${i + 1}`,
  }))
  const readRestricted = vi.fn(async (userId: number, sourceKeys: readonly string[]) =>
    timeline.sync({ action: 'restricted-sources', account: `test:${userId}`, sourceKeys }) as string[])
  const openDirectory = () => {
    const current = setup(cursor => {
      if (cursor === undefined) return remote.promise
      const offset = Number(cursor)
      return Promise.resolve(page(rows.slice(offset, offset + 20), offset + 20 < rows.length ? String(offset + 20) : undefined))
    }, undefined, undefined, undefined, readRestricted)
    current.runtime.stateStore.readDirectoryCache = userId => records.readDirectoryCache(userId)
    current.write.mockImplementation(async (userId, delta) => { await records.writeDirectoryCache(userId, delta) })
    return current
  }
  let current = openDirectory()
  try {
    await records.writeDirectoryCache(1, { ...page(rows), projection: {
      revision: 5, phase: 'complete', cachedAtMillis: 1, visibility: [], bots: [], removedSourceKeys: ['former-key'],
    } })
    for (const sourceKey of ['key-1', 'key-2']) {
      timeline.denyScope(JSON.stringify(['test', 1, sourceKey]), undefined, { account: 'test:1', sourceKey })
    }
    const raw = new DatabaseSync(join(directory, 'records.sqlite3'))
    try {
      raw.exec("CREATE TRIGGER reject_directory_delete BEFORE DELETE ON conversation_directory BEGIN SELECT RAISE(ABORT, 'injected delete failure'); END")
      await current.owner.accept(accessEvent('restricted', 6, 'key-1', 'key-2'))
      await current.owner.settled()
      expect(current.write).toHaveBeenCalledOnce()
      await expect(current.write.mock.results[0]!.value).rejects.toThrow('injected delete failure')
      expect((await records.readDirectoryCache(1))?.items).toHaveLength(64)
      raw.exec('DROP TRIGGER reject_directory_delete')
    } finally { raw.close() }
    current.owner.dispose()
    records.close()
    timeline.close()
    records = new ArkmeLocalDatabase(directory, new ArkmeStateStore(directory))
    timeline = new UnifiedTimelineCache(directory)
    readRestricted.mockClear()
    current = openDirectory()
    const restored = await current.owner.read()
    expect(restored.items.map(item => item.sourceKey).sort()).toEqual(rows.slice(2).map(item => item.sourceKey).sort())
    expect(readRestricted).toHaveBeenCalledTimes(1)
    expect(readRestricted.mock.calls[0]![0]).toBe(1)
    expect([...readRestricted.mock.calls[0]![1]].sort()).toEqual([...rows.map(item => item.sourceKey!), 'former-key'].sort())
    const notifications = current.owner.complete()
    remote.resolve(page(rows.slice(0, 20), '20'))
    expect((await notifications).items.map(item => item.sourceKey)).toEqual(rows.slice(2).map(item => item.sourceKey))
    await current.owner.settled()
    expect((await current.owner.read()).items).toHaveLength(62)
    expect(readRestricted).toHaveBeenCalledTimes(1)
  } finally {
    remote.resolve(page([]))
    await current.owner.settled()
    current.owner.dispose()
    records.close()
    timeline.close()
    await rm(directory, { recursive: true, force: true })
  }
})

it('keeps a newer access decision for the same source while a delayed denial still applies to another source', async () => {
  const test = setup(async () => page([row(1), row(2)]))
  await test.owner.read()
  await test.owner.settled()
  const wait = gate<{ userId: number }>()
  vi.spyOn(test.runtime, 'accountScopedSession').mockImplementationOnce(() => wait.promise)
  const old = test.owner.accept(accessEvent('restricted', 10, 'key-1', 'key-2'))
  try { await test.owner.accept(accessEvent('accessible', 11, 'key-1')) }
  finally { wait.resolve({ userId: 1 }); await old }
  await test.owner.settled()
  expect((await test.owner.read()).items.map(item => item.sourceKey)).toEqual(['key-1'])
})

it('returns a known empty homepage on the first turn after its only cached conversation loses access', async () => {
  const remote = gate<ArkmeSourceList>()
  const test = setup(() => remote.promise, page([row(1, { latestPreview: 'revoked' })]))
  try {
    await test.owner.accept(accessEvent('restricted', 4, 'key-1'))
    let pageBeforeNetwork: ArkmeSourceList | undefined
    const first = test.owner.read().then(value => { pageBeforeNetwork = value })
    await new Promise<void>(resolve => setImmediate(resolve))
    expect(pageBeforeNetwork?.items).toEqual([])
    expect(test.source.listSources).toHaveBeenCalledOnce()
    await first
  } finally { remote.resolve(page([])); await test.owner.settled() }
})

it('requests the authoritative directory after access returns and waits for its fresh preview', async () => {
  const initial = row(1, { kind: 'group_chat', latestPreview: 'before leaving' })
  const fresh = row(1, { kind: 'group_chat', latestSequence: 9, latestPreview: 'after rejoining' })
  const test = setup(async () => page([initial]))
  await test.owner.read()
  await test.owner.settled()
  await test.owner.accept(accessEvent('restricted', 10, 'key-1'))
  expect((await test.owner.read()).items).toEqual([])
  const authority = gate<ArkmeSourceList>()
  test.source.listSources.mockImplementationOnce(() => authority.promise)
  try {
    await test.owner.accept(accessEvent('accessible', 11, 'key-1'))
    expect(test.source.listSources).toHaveBeenCalledTimes(2)
    expect((await test.owner.read()).items).toEqual([])
  } finally { authority.resolve(page([fresh])); await test.owner.settled() }
  expect((await test.owner.read()).items).toMatchObject([fresh])
})

it('removes an explicitly left group, ignores the older scan, and accepts a later authoritative rejoin', async () => {
  const old = gate<ArkmeSourceList>()
  const test = setup(async () => page([row(1, { kind: 'group_chat' })]))
  await test.owner.read(); await test.owner.settled()
  test.source.listSources.mockImplementationOnce(() => old.promise)
  await test.owner.read(true)
  await test.owner.forgetSource('ref-1', 1)
  old.resolve(page([row(1, { kind: 'group_chat' })]))
  await test.owner.settled()
  const removed = await test.owner.read()
  expect(removed.items).toEqual([])
  expect(removed.projection?.removedSourceKeys).toEqual(['key-1'])
  await test.owner.read(true); await test.owner.settled()
  expect((await test.owner.read()).items).toHaveLength(1)
  expect((await test.owner.read()).projection?.removedSourceKeys).toEqual([])
})


it('rebinds cached Bot visibility to its directory lookup and keeps local actions valid after fresh refs arrive', async () => {
  const remote = gate<ArkmeSourceList>()
  const bot = { botRef: 'old-process-ref', directoryKey: 'stable-bot', name: 'Bot', provider: 'openclaw' as const, description: '', status: 'offline' as const, directChatAvailable: true }
  const cached = { ...page([row(1)]), projection: { revision: 1, phase: 'cached' as const, cachedAtMillis: 1, bots: [bot], visibility: [{ entryKind: 'bot' as const, entryRef: bot.botRef, hidden: true }] } }
  const test = setup(() => remote.promise, cached, async bots => bots.map(bot => ({ ...bot, botRef: 'directory-lookup' })))
  const restored = await test.owner.read()
  expect(restored.projection?.visibility).toContainEqual({ entryKind: 'bot', entryRef: 'directory-lookup', hidden: true })
  await test.owner.rememberBots([{ ...bot, botRef: 'fresh-live-ref' }], 1)
  await test.owner.pinBot('directory-lookup', true)
  expect((await test.owner.read()).projection?.botPinnedKeys).toEqual(['stable-bot'])
  remote.resolve(page([row(1)])); await test.owner.settled()
})

 it('keeps notification freshness independent from pin freshness when merging directory rows', () => {
  const current = row(1, { isPinned: true, chatPolicyUpdatedAtMillis: 10,
    isMuted: true, chatNotificationPolicyUpdatedAtMillis: 30 })
  const incoming = row(1, { isPinned: false, chatPolicyUpdatedAtMillis: 20,
    isMuted: false, chatNotificationPolicyUpdatedAtMillis: 20, unreadCount: 3 })
  const merged = mergeDirectorySource(current, incoming)
  expect(merged.isPinned).toBe(false)
  expect(merged.chatPolicyUpdatedAtMillis).toBe(20)
  expect(merged.isMuted).toBe(true)
  expect(merged.chatNotificationPolicyUpdatedAtMillis).toBe(30)
})

it('projects known unread immediately while a later directory page is pending', async () => {
  const later = gate<ArkmeSourceList>()
  const test = setup(async cursor => cursor === undefined ? page([row(1, { unreadCount: 2 })], 'next') : later.promise)
  await test.owner.read()
  let result: Awaited<ReturnType<ConversationDirectoryService['attentionSummary']>> | undefined
  const pending = test.owner.attentionSummary().then(value => { result = value })
  try {
    await new Promise<void>(resolve => setImmediate(resolve))
    expect(result?.badgeCount).toBe(2)
    expect(result?.stale).toBe(true)
  } finally {
    later.resolve(page([row(2, { unreadCount: 3 })]))
    await test.owner.settled()
    await pending
  }
  expect((await test.owner.attentionSummary()).badgeCount).toBe(5)
})

it('keeps directory summary versions monotonic when wall-clock time moves backwards', async () => {
  const clock = vi.spyOn(Date, 'now').mockReturnValue(2000)
  const test = setup(async () => page([row(10, { unreadCount: 2 })]))
  try {
    await test.owner.read(); await test.owner.settled()
    const before = await test.owner.attentionSummary()
    clock.mockReturnValue(1000)
    await test.owner.accept({ type: 'read-ack', revision: 99, sourceRef: 'ref-10', sourceKey: 'key-10', effectiveReadSequence: 10, unreadCount: 0 })
    const after = await test.owner.attentionSummary()
    expect(after.badgeCount).toBe(0)
    expect(after.summaryVersion).toBeGreaterThan(before.summaryVersion)
  } finally { clock.mockRestore() }
})

it('accepts current-account Bot facts before the first root directory read', async () => {
  const test = setup(async () => page([]))
  test.preferences.query.mockImplementation(async (_sources: string[], bots?: string[]) => ({ items: (bots ?? []).map(entryRef => ({ entryKind: 'bot' as const, entryRef, hidden: false })) }))
  await test.owner.rememberBots([{ botRef: 'early', directoryKey: 'stable-early', name: 'Early', provider: 'openclaw', description: '', status: 'offline', directChatAvailable: true, unreadCount: 2 }], 1)
  expect((await test.owner.attentionSummary()).badgeCount).toBe(2)
})


describe('cross-device directory recovery', () => {
  it('does not report complete when visibility read fails and recovers without a second event', async () => {
    const test = setup(async () => page([row(1)]))
    await test.owner.read(); await test.owner.settled()
    test.preferences.query.mockRejectedValueOnce(new ArkmePluginError('upstream-unavailable', '暂时不可用', true, 503))
    await test.owner.read(true)
    await test.owner.settled().catch(() => undefined)
    expect(test.emitted.at(-1)?.projection?.phase).toBe('failed')
    test.preferences.query.mockImplementation(async refs => ({ items: refs.map(entryRef => ({ entryKind: 'source', entryRef, hidden: true })) }))
    await vi.waitFor(() => expect(test.emitted.at(-1)?.projection?.phase).toBe('complete'), { timeout: 2500 })
  })
})

const preferenceHint = (ids: number[], revision = 1) => ({ eventUid: `visibility-${revision}`, userId: 1,
  items: ids.map(id => ({ entityKind: 1 as const, entityUid: String(id), revision })), acceptedAtMillis: 1, sourceClientId: 2 })
const pinHint = (id = 1, version = 20) => ({ eventUid: `pin-${version}`, userId: 1, chatSessionUid: String(id),
  pinState: 2 as const, policyUpdateAtMillis: version, eventAtMillis: 1 })

describe('targeted cross-device changes', () => {
  it.each([20, 2000])('queries just the changed row out of %i cached rows without scanning pages', async count => {
    const test = setup(async cursor => {
      const offset = Number(cursor ?? 0)
      return page(Array.from({ length: Math.min(20, count - offset) }, (_, i) => row(offset + i + 1)), offset + 20 < count ? String(offset + 20) : undefined)
    })
    await test.owner.read(); await test.owner.settled()
    test.source.listSources.mockClear(); test.preferences.query.mockClear()
    await test.owner.invalidate(preferenceHint([count]))
    await vi.waitFor(() => expect(test.preferences.queryAffected).toHaveBeenCalledOnce())
    await vi.waitFor(() => expect(test.emitted.some(p => p.projection?.visibility.some(v => v.entryRef === `ref-${count}` && v.hidden))).toBe(true))
    expect(test.preferences.queryAffected.mock.calls[0]?.[0]).toEqual([`ref-${count}`])
    expect(test.source.listSources).not.toHaveBeenCalled()
    expect(test.preferences.query).not.toHaveBeenCalled()
  })

  it('coalesces repeated notifications and keeps the newest minimum revision', async () => {
    const test = setup(async () => page([row(1)]))
    await test.owner.read(); await test.owner.settled()
    await Promise.all(Array.from({ length: 100 }, (_, i) => test.owner.invalidate(preferenceHint([1], i + 1))))
    await vi.waitFor(() => expect(test.preferences.queryAffected).toHaveBeenCalledOnce())
    expect([...test.preferences.queryAffected.mock.calls[0]![2].values()]).toEqual([100])
  })

  it('retries a failed targeted read without rescanning or another notification', async () => {
    const test = setup(async () => page([row(1)]))
    await test.owner.read(); await test.owner.settled()
    test.preferences.queryAffected.mockRejectedValueOnce(new Error('temporary'))
    await test.owner.invalidate(preferenceHint([1]))
    await vi.waitFor(() => expect(test.emitted.at(-1)?.projection?.phase).toBe('failed'))
    await vi.waitFor(() => expect(test.preferences.queryAffected).toHaveBeenCalledTimes(2), { timeout: 3000 })
    await vi.waitFor(() => expect(test.emitted.at(-1)?.projection?.phase).toBe('complete'))
    expect(test.source.listSources).toHaveBeenCalledOnce()
    expect((await test.owner.read()).projection?.visibility).toContainEqual({ entryKind: 'source', entryRef: 'ref-1', hidden: true })
  })

  it('discards an old in-flight result and queries the newer event before acknowledging it', async () => {
    const test = setup(async () => page([row(1)]))
    await test.owner.read(); await test.owner.settled()
    const old = gate<{ items: { entryKind: 'source'; entryRef: string; hidden: boolean }[]; matched: string[] }>()
    test.preferences.queryAffected.mockImplementationOnce(() => old.promise)
    test.preferences.queryAffected.mockResolvedValue({ items: [{ entryKind: 'source', entryRef: 'ref-1', hidden: false }], matched: [conversationListPreferenceRefKey({ entityKind: 1, entityUid: '1' })] })
    await test.owner.invalidate(preferenceHint([1], 1))
    await vi.waitFor(() => expect(test.preferences.queryAffected).toHaveBeenCalledOnce())
    await test.owner.invalidate(preferenceHint([1], 2))
    const start = test.emitted.length
    old.resolve({ items: [{ entryKind: 'source', entryRef: 'ref-1', hidden: true }], matched: [conversationListPreferenceRefKey({ entityKind: 1, entityUid: '1' })] })
    await vi.waitFor(() => expect(test.preferences.queryAffected).toHaveBeenCalledTimes(2))
    expect(test.emitted.slice(start).flatMap(p => p.projection?.visibility ?? []).some(v => v.hidden)).toBe(false)
  })

  it('reads authoritative pin state without loading message history or the directory', async () => {
    const test = setup(async () => page([row(1, { isPinned: false, chatPolicyUpdatedAtMillis: 10, latestPreview: '保留消息' })]))
    await test.owner.read(); await test.owner.settled()
    await test.owner.invalidate(pinHint())
    await vi.waitFor(() => expect(test.runtime.authenticatedChatPost).toHaveBeenCalledOnce())
    await vi.waitFor(() => expect(test.emitted.flatMap(p => p.items).some(r => r.isPinned === true)).toBe(true))
    expect(test.source.listSources).toHaveBeenCalledOnce()
    expect(test.preferences.queryAffected).not.toHaveBeenCalled()
    expect((await test.owner.read()).items[0]).toMatchObject({ isPinned: true, latestPreview: '保留消息', chatPolicyUpdatedAtMillis: 20 })
  })

  it('keeps a later confirmed local pin when an older targeted response arrives', async () => {
    const test = setup(async () => page([row(1, { isPinned: false, chatPolicyUpdatedAtMillis: 10 })]))
    await test.owner.read(); await test.owner.settled()
    const response = gate<any>()
    test.runtime.authenticatedChatPost.mockImplementationOnce(() => response.promise)
    await test.owner.invalidate(pinHint())
    await vi.waitFor(() => expect(test.runtime.authenticatedChatPost).toHaveBeenCalledOnce())
    await test.owner.confirmPin('ref-1', false, 30)
    response.resolve({ items: [{ session: { chat_session_uid: '1' }, current_policy: { user_id: 1, pin_state: 2, update_at: 20 } }] })
    await new Promise(resolve => setTimeout(resolve, 20))
    expect((await test.owner.read()).items[0]).toMatchObject({ isPinned: false, chatPolicyUpdatedAtMillis: 30 })
  })

  it('cancels delayed work and drops in-flight results when the account changes', async () => {
    const test = setup(async () => page([row(1)]))
    await test.owner.read(); await test.owner.settled()
    const result = gate<any>()
    test.preferences.queryAffected.mockImplementationOnce(() => result.promise)
    await test.owner.invalidate(preferenceHint([1]))
    await vi.waitFor(() => expect(test.preferences.queryAffected).toHaveBeenCalledOnce())
    const signal = test.preferences.queryAffected.mock.calls[0]![3] as AbortSignal
    test.switchUser(2); const emitted = test.emitted.length
    result.resolve({ items: [{ entryKind: 'source', entryRef: 'ref-1', hidden: true }], matched: [] })
    await new Promise(resolve => setTimeout(resolve, 20))
    expect(signal.aborted).toBe(true)
    expect(test.emitted).toHaveLength(emitted)
    await test.owner.invalidate(preferenceHint([1], 2))
    expect(test.preferences.queryAffected).toHaveBeenCalledOnce()
  })

  it('stops retrying after the bounded budget and resumes on explicit refresh', async () => {
    const test = setup(async () => page([row(1)]))
    await test.owner.read(); await test.owner.settled()
    vi.useFakeTimers()
    test.preferences.queryAffected.mockRejectedValue(new Error('offline'))
    await test.owner.invalidate(preferenceHint([1]))
    await vi.advanceTimersByTimeAsync(120_000)
    expect(test.preferences.queryAffected).toHaveBeenCalledTimes(5)
    expect(test.emitted.at(-1)?.projection?.phase).toBe('failed')
    await vi.advanceTimersByTimeAsync(120_000)
    expect(test.preferences.queryAffected).toHaveBeenCalledTimes(5)
    test.preferences.queryAffected.mockResolvedValue({ items: [{ entryKind: 'source', entryRef: 'ref-1', hidden: true }], matched: [conversationListPreferenceRefKey({ entityKind: 1, entityUid: '1' })] })
    await test.owner.read(true); await vi.advanceTimersByTimeAsync(100)
    expect(test.preferences.queryAffected).toHaveBeenCalledTimes(6)
    expect(test.emitted.at(-1)?.projection?.phase).toBe('complete')
    test.owner.reset(); expect(vi.getTimerCount()).toBe(0)
  })
})


it('applies a change during a blocked background page without waiting for that page', async () => {
  let paginated = false
  const second = gate<ArkmeSourceList>()
  const test = setup(async cursor => !paginated ? page([row(1), row(2)]) : cursor === undefined ? page([row(1)], 'next') : second.promise)
  await test.owner.read(); await test.owner.settled(); paginated = true
  await test.owner.read(true)
  await vi.waitFor(() => expect(test.source.listSources).toHaveBeenCalledTimes(3))
  await test.owner.invalidate(preferenceHint([2]))
  await vi.waitFor(() => expect(test.emitted.some(p => p.projection?.visibility.some(v => v.entryRef === 'ref-2' && v.hidden))).toBe(true))
  second.resolve(page([row(2)])); await test.owner.settled()
  expect((await test.owner.read()).projection?.visibility).toContainEqual({ entryKind: 'source', entryRef: 'ref-2', hidden: true })
})

it('performs one shared reconciliation for unknown entries then checks their notified revision', async () => {
  let extra = false
  const test = setup(async () => page(extra ? [row(1), row(2)] : [row(1)]))
  await test.owner.read(); await test.owner.settled(); extra = true
  test.preferences.queryAffected.mockImplementation(async (refs, _bots, expected) => ({ items: refs.map(entryRef => ({ entryKind: 'source', entryRef, hidden: true })), matched: refs.length ? [...expected.keys()] : [] }))
  await test.owner.invalidate(preferenceHint([2], 3))
  await vi.waitFor(() => expect(test.preferences.queryAffected).toHaveBeenCalledTimes(2))
  expect(test.source.listSources).toHaveBeenCalledTimes(2)
  expect([...test.preferences.queryAffected.mock.calls[1]![2].values()]).toEqual([3])
  await vi.waitFor(() => expect(test.emitted.at(-1)?.projection?.phase).toBe('complete'))
})

it('keeps capacity bounded and combines overflow into one full reconciliation', async () => {
  const test = setup(async () => page(Array.from({ length: 1001 }, (_, i) => row(i + 1))))
  await test.owner.read(); await test.owner.settled()
  vi.useFakeTimers()
  await test.owner.invalidate(preferenceHint(Array.from({ length: 1001 }, (_, i) => i + 1)))
  await vi.advanceTimersByTimeAsync(100)
  expect(test.source.listSources).toHaveBeenCalledTimes(2)
  expect(test.preferences.queryAffected).toHaveBeenCalledTimes(20)
  expect(test.preferences.queryAffected.mock.calls.every(([refs]) => refs.length <= 50)).toBe(true)
  expect(test.emitted.at(-1)?.projection?.phase).toBe('complete')
  test.owner.reset(); expect(vi.getTimerCount()).toBe(0)
})


it('does not drop another row visibility when a pin and removal share a batch', async () => {
  const test = setup(async () => page([row(1), row(2)]))
  await test.owner.read(); await test.owner.settled()
  await Promise.all([test.owner.invalidate(pinHint(1)), test.owner.invalidate(preferenceHint([2]))])
  await vi.waitFor(() => expect(test.runtime.authenticatedChatPost).toHaveBeenCalledOnce())
  await vi.waitFor(() => expect(test.emitted.at(-1)?.projection?.phase).toBe('complete'))
  const snapshot = await test.owner.read()
  expect(snapshot.items.find(row => row.sourceRef === 'ref-1')?.isPinned).toBe(true)
  expect(snapshot.projection?.visibility).toContainEqual({ entryKind: 'source', entryRef: 'ref-2', hidden: true })
})

it('rejects an older pin response until the authoritative policy catches up', async () => {
  const test = setup(async () => page([row(1, { isPinned: false })]))
  await test.owner.read(); await test.owner.settled()
  vi.useFakeTimers()
  test.runtime.authenticatedChatPost.mockResolvedValueOnce({ items: [{ session: { chat_session_uid: '1' }, current_policy: { user_id: 1, pin_state: 2, update_at: 19 } }] })
  await test.owner.invalidate(pinHint())
  await vi.advanceTimersByTimeAsync(100)
  expect(test.emitted.flatMap(p => p.items).some(row => row.isPinned === true)).toBe(false)
  await vi.advanceTimersByTimeAsync(2000)
  expect(test.runtime.authenticatedChatPost).toHaveBeenCalledTimes(2)
  expect(test.emitted.flatMap(p => p.items).some(row => row.isPinned === true)).toBe(true)
})

it('does not reactivate a disposed directory when a notification is waiting on account lookup', async () => {
  const test = setup(async () => page([row(1)]))
  const session = gate<{ userId: number }>()
  test.runtime.accountScopedSession = () => session.promise
  const pending = test.owner.invalidate({ eventUid: 'late', userId: 1, items: [{ entityKind: 1, entityUid: '1', revision: 2 }], acceptedAtMillis: 1, sourceClientId: 1 })
  test.owner.dispose(); session.resolve({ userId: 1 })
  await expect(pending).rejects.toThrow('Directory disposed')
  expect(test.source.listSources).not.toHaveBeenCalled()
  expect(test.preferences.queryAffected).not.toHaveBeenCalled()
  expect(test.emitted).toEqual([])
})

it.each([
  { route: 'targeted', rotated: false, hiddenAfter: true },
  { route: 'legacy', rotated: false, hiddenAfter: true },
  { route: 'targeted', rotated: true, hiddenAfter: true },
  { route: 'legacy', rotated: true, hiddenAfter: true },
  { route: 'targeted', rotated: false, hiddenAfter: false },
])('reconciles displaced visibility before completion ($route, rotated=$rotated, hidden=$hiddenAfter)', async ({ route, rotated, hiddenAfter }) => {
  let item = row(1, { latestSequence: 11, activeAtMillis: 11, latestPreview: '消息保持' })
  const test = setup(async () => page([item]))
  await test.owner.read(); await test.owner.settled()
  vi.useFakeTimers()
  let hidden = false
  test.preferences.query.mockImplementation(async refs => ({ items: refs.map(entryRef => ({ entryKind: 'source', entryRef, hidden })) }))
  const response = gate<{ items: { entryKind: 'source'; entryRef: string; hidden: boolean }[]; matched: string[] }>()
  if (route === 'targeted') {
    test.preferences.queryAffected.mockImplementationOnce(() => response.promise)
    await test.owner.invalidate(preferenceHint([1], 3))
  } else {
    test.preferences.query.mockImplementationOnce(() => response.promise)
    await test.owner.accept({ type: 'conversation-list-preference-invalidated', revision: 10 })
  }
  await vi.advanceTimersByTimeAsync(1)
  // The message query observed revision 2; the pending revision 3 removal includes its activity.
  if (rotated) item = { ...item, sourceRef: 'fresh-ref' }
  await test.owner.accept({ type: 'sessions-delta', revision: 11, updates: [{ source: item, timelineItems: [] }] })
  // A subsequent restore must also win over the delayed removal on reconciliation.
  hidden = hiddenAfter
  response.resolve({ items: [{ entryKind: 'source', entryRef: 'ref-1', hidden: true }], matched: ['1:1'] })
  await vi.advanceTimersByTimeAsync(1)
  expect(test.emitted.at(-1)?.projection?.phase).toBe('syncing')
  expect((await test.owner.read()).projection?.visibility).toContainEqual({ entryKind: 'source', entryRef: item.sourceRef, hidden: false })
  await vi.advanceTimersByTimeAsync(1100)
  const result = await test.owner.read()
  expect(result.projection?.phase).toBe('complete')
  expect(result.projection?.visibility).toContainEqual({ entryKind: 'source', entryRef: item.sourceRef, hidden: hiddenAfter })
  expect(result.items[0]?.latestPreview).toBe('消息保持')
  expect(test.source.listSources).toHaveBeenCalledTimes(route === 'targeted' ? 2 : 3)
  expect(vi.getTimerCount()).toBe(0)
})

it('bounds reconciliation under repeated visibility conflicts and recovers on explicit refresh', async () => {
  const test = setup(async () => page([row(1)]))
  await test.owner.read(); await test.owner.settled()
  vi.useFakeTimers()
  test.preferences.query.mockImplementation(async refs => {
    if (refs.length > 0) await test.owner.confirmVisibility('source', 'ref-1', false, 1)
    return { items: refs.map(entryRef => ({ entryKind: 'source', entryRef, hidden: true })) }
  })
  await test.owner.accept({ type: 'conversation-list-preference-invalidated', revision: 10 })
  await vi.advanceTimersByTimeAsync(100_000)
  expect(test.emitted.at(-1)?.projection?.phase).toBe('failed')
  expect(test.source.listSources).toHaveBeenCalledTimes(7)
  expect(vi.getTimerCount()).toBe(0)
  test.preferences.query.mockImplementation(async refs => ({ items: refs.map(entryRef => ({ entryKind: 'source', entryRef, hidden: true })) }))
  await test.owner.read(true)
  await vi.advanceTimersByTimeAsync(1100)
  expect((await test.owner.read()).projection).toMatchObject({ phase: 'complete', visibility: [{ entryKind: 'source', entryRef: 'ref-1', hidden: true }] })
  expect(vi.getTimerCount()).toBe(0)
})


it.each([false, true])('keeps the server ACK frontier with unread counts before baseline: %s', async beforeBaseline => {
  const remote = gate<ArkmeSourceList>()
  const test = setup(async () => remote.promise)
  const first = test.owner.read()
  await vi.waitFor(() => expect(test.source.listSources).toHaveBeenCalledOnce())
  if (!beforeBaseline) { remote.resolve(page([row(1, { latestSequence: 8, unreadCount: 0 })])); await first; await test.owner.settled() }
  await test.owner.accept({ type: 'read-ack', revision: 1, sourceKey: 'key-1', sourceRef: 'ref-1', effectiveReadSequence: 9, unreadCount: 2, latestSequence: 11 })
  if (beforeBaseline) remote.resolve(page([row(1, { latestSequence: 8, unreadCount: 0 })]))
  await first; await test.owner.settled()
  expect((await test.owner.read()).items[0]).toMatchObject({ latestSequence: 11, readSequence: 9, unreadCount: 2 })
})

it('finishes a scan whose visible preference agrees with a newer activity ref instead of rescanning the whole directory', async () => {
  const test = setup(async () => page([row(1)]))
  await test.owner.read(); await test.owner.settled()
  const visibility = gate<Awaited<ReturnType<typeof test.preferences.query>>>()
  test.preferences.query.mockImplementationOnce(() => visibility.promise)
  await test.owner.read(true)
  await vi.waitFor(() => expect(test.preferences.query).toHaveBeenCalledTimes(2))
  await test.owner.accept({ type: 'sessions-delta', revision: 10,
    updates: [{ source: row(1, { sourceRef: 'latest-ref', latestSequence: 2, activeAtMillis: 2 }), timelineItems: [] }] })
  visibility.resolve({ items: [{ entryKind: 'source', entryRef: 'ref-1', hidden: false }] })
  await test.owner.settled()
  expect((await test.owner.read()).projection?.phase).toBe('complete')
  expect(test.source.listSources).toHaveBeenCalledTimes(2)
})

describe('authoritative full-scan pruning', () => {
  it('verifies absent direct chats via /api/v1/chats/display-snapshots: evicts locked/exited/missing, retains active privacy_state=1, and invalidates root source list cache', async () => {
    const firstPage = gate<ArkmeSourceList>()
    const cachedLockedOffline = row(1, { latestPreview: '绝密内容', privacyLocked: false })
    const cachedStillVisible = row(2, { latestPreview: '保留内容', privacyLocked: false })
    const cachedLeftGroup = row(4, { kind: 'group_chat', latestPreview: '已退群', privacyLocked: false })
    const cachedRemovedMember = row(5, { kind: 'group_chat', latestPreview: '被移出群', privacyLocked: false })
    const cachedDelegation = row(99, { kind: 'group_chat', accessKind: 'team_delegation', latestPreview: '团队群' })
    const cached = {
      ...page([cachedLockedOffline, cachedStillVisible, cachedLeftGroup, cachedRemovedMember, cachedDelegation]),
      projection: {
        revision: 4,
        phase: 'cached' as const,
        cachedAtMillis: 1,
        bots: [],
        visibility: [
          { entryKind: 'source' as const, entryRef: 'ref-1', hidden: false },
          { entryKind: 'source' as const, entryRef: 'ref-2', hidden: false },
          { entryKind: 'source' as const, entryRef: 'ref-4', hidden: false },
          { entryKind: 'source' as const, entryRef: 'ref-5', hidden: false },
        ],
      },
    }
    const test = setup(() => firstPage.promise, cached)
    test.runtime.authenticatedChatPost.mockImplementation(async (path: string, body: { chat_session_uids?: string[]; chat_session_uid?: string }) => {
      if (path === '/api/v1/chats/detail') {
        expect(body.chat_session_uid).toBe('3')
        return {
          session: { chat_session_uid: '3', session_kind: 1, status: 1, last_seq: 3, last_active_at: 300 },
          current_member: { status: 1 },
          current_policy: { user_id: 1, pin_state: 1, privacy_state: 1, update_at: 30 },
          unread_snapshot: { session_last_seq: 3, read_seq: 2, unread_count: 1 },
          latest_preview_state: 'has_preview',
          latest_preview: { relation: { seq: 3, attach_at: 300 }, record: { status: 1, payload: { text_content: '新到达会话' } } },
        }
      }
      expect(path).toBe('/api/v1/chats/display-snapshots')
      const items: Record<string, unknown>[] = []
      for (const uid of body.chat_session_uids ?? []) {
        if (uid === '1') {
          items.push({ session: { chat_session_uid: '1' }, current_member: { status: 1 }, current_policy: { user_id: 1, pin_state: 1, privacy_state: 2, update_at: 99 } })
        } else if (uid === '3') {
          items.push({ session: { chat_session_uid: '3', last_seq: 3, last_active_at: 300 }, current_member: { status: 1 }, current_policy: { user_id: 1, pin_state: 1, privacy_state: 1, update_at: 30 }, unread_snapshot: { session_last_seq: 3, read_seq: 2, unread_count: 1 } })
        } else if (uid === '5') {
          items.push({ session: { chat_session_uid: '5' }, current_member: { status: 2 }, current_policy: { user_id: 1, pin_state: 1, privacy_state: 1, update_at: 50 } })
        }
        // uid === '4' intentionally omitted (server confirms missing/exited)
      }
      return { items }
    })
    await test.owner.read()

    // Concurrent live arrival during the in-flight scan is verified as privacy_state=1 and survives.
    const liveArrival = row(3, { latestPreview: '新到达会话', privacyLocked: false })
    await test.owner.accept({
      type: 'sessions-delta',
      revision: 10,
      updates: [{ sourceKey: liveArrival.sourceKey!, source: liveArrival, timelineItems: [] }],
    })
    // Even a delayed non-locked delta for chat 1 cannot shield it once display-snapshots confirms privacy_state=2.
    await test.owner.accept({
      type: 'sessions-delta',
      revision: 11,
      updates: [{ sourceKey: cachedLockedOffline.sourceKey!, source: { ...cachedLockedOffline, privacyLocked: false, chatPolicyUpdatedAtMillis: 50 }, timelineItems: [] }],
    })

    firstPage.resolve(page([cachedStillVisible]))
    await test.owner.settled()

    expect(test.runtime.authenticatedChatPost).toHaveBeenCalledWith(
      '/api/v1/chats/display-snapshots',
      { chat_session_uids: expect.arrayContaining(['1', '3', '4', '5']) },
      expect.anything(),
      expect.any(AbortSignal),
      expect.objectContaining({ lane: 'interactive-read', bypassCache: true }),
    )
    expect(test.runtime.authenticatedChatPost).toHaveBeenCalledWith(
      '/api/v1/chats/detail',
      { chat_session_uid: '3' },
      expect.anything(),
      expect.any(AbortSignal),
      expect.objectContaining({ lane: 'interactive-read', bypassCache: true }),
    )
    expect(test.source.invalidateSourceListCache).toHaveBeenCalledWith(1, 'root')
    expect(test.source.pruneChatSourceCache).toHaveBeenCalledWith(1, new Set(['2', '3']))
    expect(test.source.deleteChatSource).toHaveBeenCalledWith(1, '1')
    expect(test.source.deleteChatSource).toHaveBeenCalledWith(1, '4')
    expect(test.source.deleteChatSource).toHaveBeenCalledWith(1, '5')

    const after = await test.owner.read()
    expect(after.projection?.phase).toBe('complete')
    expect(after.items.map(item => item.sourceKey).sort()).toEqual(['key-2', 'key-3', 'key-99'])
    expect(after.projection?.removedSourceKeys?.sort()).toEqual(['key-1', 'key-4', 'key-5'])
    expect(after.projection?.visibility.some(item => item.entryRef === 'ref-1')).toBe(false)
    expect(test.write.mock.calls.at(-1)?.[1].projection?.removedSourceKeys).toEqual(expect.arrayContaining(['key-1', 'key-4', 'key-5']))
    expect(test.write.mock.calls.at(-1)?.[1].items.some(item => item.sourceKey === 'key-1')).toBe(false)
  })

  it('retains and refreshes a normal chat absent from paginated /chats/list due to pin/activity pagination drift using authoritative /api/v1/chats/detail preview', async () => {
    const drifted = row(2, { latestPreview: '旧缓存预览', isPinned: false, latestSequence: 5, unreadCount: 0, privacyLocked: false })
    const cached = {
      ...page([row(1, { latestPreview: '首页会话' }), drifted]),
      projection: { revision: 3, phase: 'cached' as const, cachedAtMillis: 1, bots: [], visibility: [] },
    }
    const test = setup(async cursor => (
      cursor === undefined ? page([row(1, { latestPreview: '首页会话' })], 'page-2') : page([])
    ), cached)
    test.runtime.authenticatedChatPost.mockImplementation(async (path: string) => {
      if (path === '/api/v1/chats/display-snapshots') {
        return {
          items: [{
            session: { chat_session_uid: '2', last_seq: 9, last_active_at: 9000 },
            current_member: { status: 1 },
            current_policy: { user_id: 1, pin_state: 2, privacy_state: 1, mute_state: 1, notify_state: 1, update_at: 9000 },
            unread_snapshot: { session_last_seq: 9, read_seq: 6, unread_count: 3 },
          }],
        }
      }
      expect(path).toBe('/api/v1/chats/detail')
      return {
        session: { chat_session_uid: '2', session_kind: 1, status: 1, last_seq: 9, last_active_at: 9000 },
        current_member: { status: 1 },
        current_policy: { user_id: 1, pin_state: 2, privacy_state: 1, mute_state: 1, notify_state: 1, update_at: 9000 },
        unread_snapshot: { session_last_seq: 9, read_seq: 6, unread_count: 3 },
        latest_preview_state: 'has_preview',
        latest_preview: { relation: { seq: 9, attach_at: 9000 }, record: { status: 1, payload: { text_content: '服务端最新消息' } } },
      }
    })

    await test.owner.read()
    await test.owner.settled()

    const after = await test.owner.read()
    expect(after.projection?.phase).toBe('complete')
    expect(after.projection?.removedSourceKeys).toEqual([])
    expect(after.items.map(item => item.sourceKey).sort()).toEqual(['key-1', 'key-2'])
    expect(after.items.find(item => item.sourceKey === 'key-2')).toMatchObject({
      isPinned: true,
      privacyLocked: false,
      latestSequence: 9,
      readSequence: 6,
      unreadCount: 3,
      latestPreview: '服务端最新消息',
      activeAtMillis: 9000,
    })
  })

  it('neither deletes absent chats nor marks directory complete when /api/v1/chats/display-snapshots verification fails', async () => {
    const cached = {
      ...page([row(1, { latestPreview: '待核验会话' }), row(2, { latestPreview: '页内会话' })]),
      projection: { revision: 2, phase: 'cached' as const, cachedAtMillis: 1, bots: [], visibility: [] },
    }
    const test = setup(async () => page([row(2, { latestPreview: '页内会话' })]), cached)
    test.runtime.authenticatedChatPost.mockRejectedValueOnce(new ArkmePluginError('arkme-network-error', '快照校验超时', true, 503))

    await test.owner.read()
    await test.owner.settled()

    const failedSnapshot = await test.owner.read()
    expect(failedSnapshot.projection?.phase).toBe('failed')
    expect(failedSnapshot.projection?.failureScope).toBe('secondary')
    expect(failedSnapshot.projection?.degradedStages).toEqual(['absent-verification'])
    expect(failedSnapshot.items.map(item => item.sourceKey).sort()).toEqual(['key-1', 'key-2'])
    expect(failedSnapshot.projection?.removedSourceKeys).toEqual([])

    // Once display-snapshots recovers on scheduled retry, it authoritatively evicts locked chat 1 and completes.
    test.runtime.authenticatedChatPost.mockResolvedValueOnce({
      items: [{ session: { chat_session_uid: '1' }, current_member: { status: 1 }, current_policy: { user_id: 1, pin_state: 1, privacy_state: 2, update_at: 8000 } }],
    })
    await vi.waitFor(async () => {
      const recovered = await test.owner.read()
      expect(recovered.projection?.phase).toBe('complete')
      expect(recovered.items.map(item => item.sourceKey)).toEqual(['key-2'])
      expect(recovered.projection?.removedSourceKeys).toEqual(['key-1'])
    }, { timeout: 2500 })
  })

  it('does not prune cached chats when a multi-page scan fails before hasMore=false', async () => {
    const cached = {
      ...page([row(1, { latestPreview: '第一页外缓存' }), row(2, { latestPreview: '第一页缓存' })]),
      projection: { revision: 2, phase: 'cached' as const, cachedAtMillis: 1, bots: [], visibility: [] },
    }
    const test = setup(async cursor => {
      if (cursor === undefined) return page([row(2)], 'page-2')
      throw new ArkmePluginError('arkme-network-error', '网络中断', true, 502)
    }, cached)
    await test.owner.read()
    await expect(test.owner.settled()).rejects.toThrow('网络中断')
    const snapshot = await test.owner.read()
    expect(snapshot.items.map(item => item.sourceKey).sort()).toEqual(['key-1', 'key-2'])
    expect(snapshot.projection?.removedSourceKeys).toEqual([])
  })

  it('evicts a prior sessions-delta entry once display-snapshots confirms privacy_state=2 and re-admits when unlocked', async () => {
    let serverRows: ArkmeSourceItem[] = [row(1)]
    const test = setup(async () => page(serverRows))
    await test.owner.read(); await test.owner.settled()
    await test.owner.accept({
      type: 'sessions-delta',
      revision: 5,
      updates: [{ sourceKey: 'key-2', source: row(2, { latestPreview: '随后离线加锁' }), timelineItems: [] }],
    })
    expect((await test.owner.read()).items.map(item => item.sourceKey).sort()).toEqual(['key-1', 'key-2'])

    // Subsequent authoritative scan omits key-2 and display-snapshots confirms privacy_state=2 -> pruned.
    test.runtime.authenticatedChatPost.mockResolvedValueOnce({
      items: [{ session: { chat_session_uid: '2' }, current_member: { status: 1 }, current_policy: { user_id: 1, pin_state: 1, privacy_state: 2, update_at: 500 } }],
    })
    await test.owner.read(true); await test.owner.settled()
    const pruned = await test.owner.read()
    expect(pruned.items.map(item => item.sourceKey)).toEqual(['key-1'])
    expect(pruned.projection?.removedSourceKeys).toEqual(['key-2'])

    // Later scan returns key-2 again (e.g. unlocked on another device) -> re-admitted.
    serverRows = [row(1), row(2, { latestPreview: '重新解锁' })]
    await test.owner.read(true); await test.owner.settled()
    const restored = await test.owner.read()
    expect(restored.items.map(item => item.sourceKey).sort()).toEqual(['key-1', 'key-2'])
    expect(restored.projection?.removedSourceKeys).toEqual([])
  })

  it.each([
    {
      name: 'recalled message replaces cached plaintext preview',
      detail: {
        session: { chat_session_uid: '2', session_kind: 1, status: 1, last_seq: 5, last_active_at: 6000 },
        current_member: { status: 1 },
        current_policy: { user_id: 1, pin_state: 2, privacy_state: 1, update_at: 6000 },
        unread_snapshot: { session_last_seq: 5, read_seq: 5, unread_count: 0 },
        latest_preview_state: 'confirmed_empty',
        latest_activity: { kind: 3, activity_at: 6000, activity_uid: 'recall-1', message_recalled: { actor_user_id: 99 } },
      },
      expectedPreview: '对方撤回了一条消息',
    },
    {
      name: 'protected message replaces cached plaintext preview with 已隐藏',
      detail: {
        session: { chat_session_uid: '2', session_kind: 1, status: 1, last_seq: 5, last_active_at: 5000 },
        current_member: { status: 1 },
        current_policy: { user_id: 1, pin_state: 2, privacy_state: 1, update_at: 6000 },
        unread_snapshot: { session_last_seq: 5, read_seq: 5, unread_count: 0 },
        latest_preview_state: 'has_preview',
        latest_preview: { relation: { seq: 5, attach_at: 5000 }, record: { status: 4 } },
      },
      expectedPreview: '已隐藏',
    },
    {
      name: 'confirmed_empty clears cached plaintext preview',
      detail: {
        session: { chat_session_uid: '2', session_kind: 1, status: 1, last_seq: 5, last_active_at: 5000 },
        current_member: { status: 1 },
        current_policy: { user_id: 1, pin_state: 2, privacy_state: 1, update_at: 6000 },
        unread_snapshot: { session_last_seq: 5, read_seq: 5, unread_count: 0 },
        latest_preview_state: 'confirmed_empty',
      },
      expectedPreview: undefined,
    },
    {
      name: 'newer message supersedes cached plaintext preview',
      detail: {
        session: { chat_session_uid: '2', session_kind: 1, status: 1, last_seq: 7, last_active_at: 7000 },
        current_member: { status: 1 },
        current_policy: { user_id: 1, pin_state: 2, privacy_state: 1, update_at: 7000 },
        unread_snapshot: { session_last_seq: 7, read_seq: 5, unread_count: 2 },
        latest_preview_state: 'has_preview',
        latest_preview: { relation: { seq: 7, attach_at: 7000 }, record: { status: 1, payload: { text_content: '覆盖后的新消息' } } },
      },
      expectedPreview: '覆盖后的新消息',
    },
  ])('[Clients R3-004] hydrates pagination-drifted chat via /api/v1/chats/detail: $name', async ({ detail, expectedPreview }) => {
    const drifted = row(2, {
      latestPreview: '必须淘汰的旧明文',
      latestActivityAtMillis: 5000,
      latestActivityKind: 'record',
      latestSequence: 5,
      privacyLocked: false,
    })
    const cached = {
      ...page([row(1, { latestPreview: '页内会话' }), drifted]),
      projection: { revision: 3, phase: 'cached' as const, cachedAtMillis: 1, bots: [], visibility: [] },
    }
    const test = setup(async () => page([row(1, { latestPreview: '页内会话' })]), cached)
    test.runtime.authenticatedChatPost.mockImplementation(async (path: string) => {
      if (path === '/api/v1/chats/display-snapshots') {
        return {
          items: [{
            session: { chat_session_uid: '2', session_kind: 1, status: 1, last_seq: detail.session.last_seq, last_active_at: detail.session.last_active_at },
            current_member: { status: 1 },
            current_policy: detail.current_policy,
            unread_snapshot: detail.unread_snapshot,
          }],
        }
      }
      expect(path).toBe('/api/v1/chats/detail')
      return detail
    })

    await test.owner.read()
    await test.owner.settled()

    const after = await test.owner.read()
    expect(after.projection?.phase).toBe('complete')
    const item = after.items.find(candidate => candidate.sourceKey === 'key-2')
    expect(item).toBeDefined()
    expect(item?.latestPreview).toBe(expectedPreview)
    expect(JSON.stringify(after)).not.toContain('必须淘汰的旧明文')
  })

  it.each([
    { label: '403 access denied', error: new ArkmePluginError('arkme-code-1004', '无权访问', false, 502) },
    { label: '404 not found', error: new ArkmePluginError('arkme-code-2001', '会话不存在', false, 502) },
    { label: 'privacy_state=2 in detail', response: { session: { chat_session_uid: '2', session_kind: 1, status: 1 }, current_member: { status: 1 }, current_policy: { user_id: 1, pin_state: 1, privacy_state: 2, update_at: 9999 } } },
  ])('[Clients R3-004] evicts drifted chat immediately when /api/v1/chats/detail denies access ($label)', async ({ error, response }) => {
    const drifted = row(2, { latestPreview: '不可见旧明文', latestSequence: 5, privacyLocked: false })
    const cached = {
      ...page([row(1, { latestPreview: '页内会话' }), drifted]),
      projection: { revision: 3, phase: 'cached' as const, cachedAtMillis: 1, bots: [], visibility: [] },
    }
    const test = setup(async () => page([row(1, { latestPreview: '页内会话' })]), cached)
    test.runtime.authenticatedChatPost.mockImplementation(async (path: string) => {
      if (path === '/api/v1/chats/display-snapshots') {
        return {
          items: [{
            session: { chat_session_uid: '2', session_kind: 1, status: 1, last_seq: 5 },
            current_member: { status: 1 },
            current_policy: { user_id: 1, pin_state: 1, privacy_state: 1, update_at: 5000 },
          }],
        }
      }
      if (error !== undefined) throw error
      return response
    })

    await test.owner.read()
    await test.owner.settled()

    const after = await test.owner.read()
    expect(after.projection?.phase).toBe('complete')
    expect(after.items.map(item => item.sourceKey)).toEqual(['key-1'])
    expect(after.projection?.removedSourceKeys).toEqual(['key-2'])
    expect(test.source.deleteChatSource).toHaveBeenCalledWith(1, '2')
  })

  it('[Clients R3-003 + R3-004] clears unverified old preview, blocks complete() baseline when /api/v1/chats/detail fails transiently, and recovers on retry', async () => {
    const drifted = row(2, {
      displayName: '漂移联系人',
      latestPreview: '未验证敏感明文',
      latestActivityAtMillis: 5000,
      latestActivityKind: 'record',
      latestSequence: 5,
      privacyLocked: false,
    })
    const cached = {
      ...page([row(1, { latestPreview: '页内会话', latestSequence: 10 }), drifted]),
      projection: { revision: 3, phase: 'cached' as const, cachedAtMillis: 1, bots: [], visibility: [] },
    }
    const test = setup(async () => page([row(1, { latestPreview: '页内会话', latestSequence: 10 })]), cached)
    let failDetail = true
    test.runtime.authenticatedChatPost.mockImplementation(async (path: string) => {
      if (path === '/api/v1/chats/display-snapshots') {
        return {
          items: [{
            session: { chat_session_uid: '2', session_kind: 1, status: 1, last_seq: 5, last_active_at: 5000 },
            current_member: { status: 1 },
            current_policy: { user_id: 1, pin_state: 2, privacy_state: 1, update_at: 6000 },
            unread_snapshot: { session_last_seq: 5, read_seq: 4, unread_count: 1 },
          }],
        }
      }
      if (failDetail) {
        throw new ArkmePluginError('arkme-network-error', '详情暂时不可用', true, 503)
      }
      return {
        session: { chat_session_uid: '2', session_kind: 1, status: 1, last_seq: 5, last_active_at: 5000 },
        current_member: { status: 1 },
        current_policy: { user_id: 1, pin_state: 2, privacy_state: 1, update_at: 6000 },
        unread_snapshot: { session_last_seq: 5, read_seq: 4, unread_count: 1 },
        latest_preview_state: 'has_preview',
        latest_preview: { relation: { seq: 5, attach_at: 5000 }, record: { status: 4 } },
      }
    })

    const baselinePromise = test.owner.complete()
    await expect(baselinePromise).rejects.toMatchObject({ code: 'directory-absent-verification-failed' })
    await test.owner.settled()

    // Navigation identity stays intact, but stale plaintext preview is immediately stripped & disk/cache cleared.
    const failedSnapshot = await test.owner.read()
    expect(failedSnapshot.projection?.phase).toBe('failed')
    expect(failedSnapshot.projection?.removedSourceKeys).toEqual([])
    const strippedRow = failedSnapshot.items.find(item => item.sourceKey === 'key-2')
    expect(strippedRow).toMatchObject({
      sourceRef: 'ref-2',
      displayName: '漂移联系人',
      isPinned: true,
      unreadCount: 1,
    })
    expect(strippedRow?.latestPreview).toBeUndefined()
    expect(strippedRow?.latestPreviewState).toBeUndefined()
    expect(strippedRow?.previewClearedUnverified).toBe(true)
    expect(strippedRow?.latestActivityAtMillis).toBeUndefined()
    expect(JSON.stringify(failedSnapshot)).not.toContain('未验证敏感明文')
    expect(test.source.deleteChatSource).toHaveBeenCalledWith(1, '2')
    expect(test.source.pruneChatSourceCache).toHaveBeenCalledWith(1, new Set(['1']))

    // On retry recovery, /api/v1/chats/detail succeeds, phase becomes 'complete', and complete() resolves with full baseline.
    failDetail = false
    const recoveredBaseline = await test.owner.complete()
    expect(recoveredBaseline.items.map(item => item.sourceKey).sort()).toEqual(['key-1', 'key-2'])
    expect(recoveredBaseline.items.find(item => item.sourceKey === 'key-2')?.latestPreview).toBe('已隐藏')
    expect(recoveredBaseline.items.find(item => item.sourceKey === 'key-2')?.previewClearedUnverified).toBeUndefined()
    await test.owner.settled()
    expect((await test.owner.read()).projection?.phase).toBe('complete')
    expect((await test.owner.read()).items.find(item => item.sourceKey === 'key-2')?.previewClearedUnverified).toBeUndefined()
    expect(test.source.pruneChatSourceCache).toHaveBeenLastCalledWith(1, new Set(['1', '2']))
  })

  it.each([
    {
      name: 'live same-sequence recall',
      liveUpdate: {
        latestPreview: '对方撤回了一条消息',
        latestPreviewState: 'confirmed_empty' as const,
        latestActivityAtMillis: 6000,
        latestActivityKind: 'message_recalled' as const,
        activeAtMillis: 6000,
      },
      expectedPreview: '对方撤回了一条消息',
      expectedState: 'confirmed_empty' as const,
    },
    {
      name: 'live same-sequence protected message (已隐藏)',
      liveUpdate: {
        latestPreview: '已隐藏',
        latestPreviewState: 'has_preview' as const,
        latestPreviewUnavailable: false,
        activeAtMillis: 5000,
      },
      expectedPreview: '已隐藏',
      expectedState: 'has_preview' as const,
    },
    {
      name: 'live same-sequence confirmed_empty deletion rolling activeAtMillis backward',
      liveUpdate: {
        latestPreview: undefined,
        latestPreviewState: 'confirmed_empty' as const,
        latestPreviewUnavailable: false,
        activeAtMillis: 4000,
      },
      expectedPreview: undefined,
      expectedState: 'confirmed_empty' as const,
    },
  ])('[Clients R4-003] adjudicates slow in-flight /api/v1/chats/detail against concurrent $name before updating directory owner and SourceService cache', async ({ liveUpdate, expectedPreview, expectedState }) => {
    const drifted = row(2, {
      displayName: '漂移联系人',
      latestPreview: '旧可读明文',
      latestActivityAtMillis: 5000,
      latestActivityKind: 'record',
      latestSequence: 5,
      activeAtMillis: 5000,
      privacyLocked: false,
    })
    const cached = {
      ...page([row(1, { latestPreview: '页内会话', latestSequence: 10 }), drifted]),
      projection: { revision: 3, phase: 'cached' as const, cachedAtMillis: 1, bots: [], visibility: [] },
    }
    const detailGate = gate<Record<string, unknown>>()
    const test = setup(async () => page([row(1, { latestPreview: '页内会话', latestSequence: 10 })]), cached)
    test.runtime.authenticatedChatPost.mockImplementation(async (path: string) => {
      if (path === '/api/v1/chats/display-snapshots') {
        return {
          items: [{
            session: { chat_session_uid: '2', session_kind: 1, status: 1, last_seq: 5, last_active_at: 5000 },
            current_member: { status: 1 },
            current_policy: { user_id: 1, pin_state: 1, privacy_state: 1, update_at: 5000 },
            unread_snapshot: { session_last_seq: 5, read_seq: 5, unread_count: 0 },
          }],
        }
      }
      expect(path).toBe('/api/v1/chats/detail')
      return await detailGate.promise
    })

    // t0: start directory scan; drifted chat 2 enters /api/v1/chats/detail in-flight.
    await test.owner.read()
    await vi.waitFor(() => {
      expect(test.runtime.authenticatedChatPost).toHaveBeenCalledWith(
        '/api/v1/chats/detail',
        { chat_session_uid: '2' },
        expect.anything(),
        expect.any(AbortSignal),
        expect.objectContaining({ bypassCache: true }),
      )
    })

    // t1: while /chats/detail is in flight, realtime lifecycle event commits same-sequence recall/protected/empty state.
    const liveRow: ArkmeSourceItem = {
      sourceRef: 'ref-2',
      sourceKey: 'key-2',
      kind: 'private_chat',
      displayName: '漂移联系人',
      unreadCount: 0,
      latestSequence: 5,
      privacyLocked: false,
      ...liveUpdate,
    }
    await test.owner.accept({
      type: 'sessions-delta',
      revision: 10,
      updates: [{ sourceKey: 'key-2', source: liveRow, timelineItems: [] }],
    })

    // t2: slow /chats/detail returns pre-t1 readable plaintext at the same sequence 5.
    detailGate.resolve({
      session: { chat_session_uid: '2', session_kind: 1, status: 1, last_seq: 5, last_active_at: 5000 },
      current_member: { status: 1 },
      current_policy: { user_id: 1, pin_state: 1, privacy_state: 1, update_at: 5000 },
      unread_snapshot: { session_last_seq: 5, read_seq: 5, unread_count: 0 },
      latest_preview_state: 'has_preview',
      latest_preview: { relation: { seq: 5, attach_at: 5000 }, record: { status: 1, payload: { text_content: '旧可读明文' } } },
    })
    await test.owner.settled()

    // Both directory owner and SourceService.setChatSource must keep t1's adjudicated state!
    const after = await test.owner.read()
    expect(after.projection?.phase).toBe('complete')
    const rowAfter = after.items.find(item => item.sourceKey === 'key-2')
    expect(rowAfter?.latestPreview).toBe(expectedPreview)
    expect(rowAfter?.latestPreviewState).toBe(expectedState)
    expect(JSON.stringify(after)).not.toContain('旧可读明文')
    expect(test.source.setChatSource).toHaveBeenCalledWith(1, '2', expect.objectContaining({
      sourceKey: 'key-2',
      latestPreviewState: expectedState,
      ...(expectedPreview === undefined ? {} : { latestPreview: expectedPreview }),
    }))
    const cachedWritten = test.source.setChatSource.mock.calls.at(-1)?.[2] as ArkmeSourceItem | undefined
    expect(cachedWritten?.latestPreview).toBe(expectedPreview)
    expect(JSON.stringify(cachedWritten)).not.toContain('旧可读明文')
  })

  it('[Clients R5-003] allows authoritative /api/v1/chats/detail without concurrent live mutation to roll back recalled activity to an earlier surviving normal message while blocking stale replay after later live recall', async () => {
    const recalledCached = row(2, {
      displayName: '漂移联系人',
      latestPreview: '对方撤回了一条消息',
      latestPreviewState: 'confirmed_empty',
      latestActivityAtMillis: 6000,
      latestActivityKind: 'message_recalled',
      latestPreviewUpdatedAtMillis: 6100,
      latestSequence: 9,
      activeAtMillis: 6000,
      privacyLocked: false,
    })
    const cached = {
      ...page([row(1, { latestPreview: '页内会话', latestSequence: 10 }), recalledCached]),
      projection: { revision: 3, phase: 'cached' as const, cachedAtMillis: 1, bots: [], visibility: [] },
    }
    const test = setup(async () => page([row(1, { latestPreview: '页内会话', latestSequence: 10 })]), cached)
    test.runtime.authenticatedChatPost.mockImplementation(async (path: string) => {
      if (path === '/api/v1/chats/display-snapshots') {
        return {
          items: [{
            session: { chat_session_uid: '2', session_kind: 1, status: 1, last_seq: 9, last_active_at: 4000 },
            current_member: { status: 1 },
            current_policy: { user_id: 1, pin_state: 1, privacy_state: 1, update_at: 5000 },
            unread_snapshot: { session_last_seq: 9, read_seq: 9, unread_count: 0 },
          }],
        }
      }
      expect(path).toBe('/api/v1/chats/detail')
      return {
        session: { chat_session_uid: '2', session_kind: 1, status: 1, last_seq: 9, last_active_at: 4000 },
        current_member: { status: 1 },
        current_policy: { user_id: 1, pin_state: 1, privacy_state: 1, update_at: 5000 },
        unread_snapshot: { session_last_seq: 9, read_seq: 9, unread_count: 0 },
        latest_preview_state: 'has_preview',
        latest_preview: { relation: { seq: 8, attach_at: 4000 }, record: { status: 1, payload: { text_content: '更早的普通消息' } } },
        latest_activity: { kind: 2, activity_uid: 'rec-8', activity_at: 4000 },
      }
    })

    await test.owner.read()
    await test.owner.settled()

    const after = await test.owner.read()
    expect(after.projection?.phase).toBe('complete')
    const rowAfter = after.items.find(item => item.sourceKey === 'key-2')
    expect(rowAfter).toMatchObject({
      latestPreview: '更早的普通消息',
      latestPreviewState: 'has_preview',
      latestActivityAtMillis: 4000,
      latestActivityKind: 'record',
      activeAtMillis: 4000,
      authoritativePreviewRevision: 1,
    })
    expect(rowAfter?.latestPreviewUpdatedAtMillis).toBeUndefined()
    expect(JSON.stringify(after)).not.toContain('对方撤回了一条消息')
    expect(test.source.setChatSource).toHaveBeenCalledWith(1, '2', expect.objectContaining({
      latestPreview: '更早的普通消息',
      latestActivityAtMillis: 4000,
      latestActivityKind: 'record',
      activeAtMillis: 4000,
      authoritativePreviewRevision: 1,
    }))

    // After a newer live recall commits, replaying the same authoritativePreviewRevision MUST NOT roll it back.
    const afterLiveRecall = mergeDirectorySource(rowAfter, {
      ...rowAfter!,
      latestPreview: '你撤回了一条消息',
      latestPreviewState: 'confirmed_empty',
      latestActivityAtMillis: 7000,
      latestActivityKind: 'message_recalled',
      activeAtMillis: 7000,
    })
    expect(afterLiveRecall).toMatchObject({
      latestPreview: '你撤回了一条消息',
      latestActivityAtMillis: 7000,
      latestActivityKind: 'message_recalled',
      authoritativePreviewRevision: 1,
    })
    const replayedOldAuthoritative = mergeDirectorySource(afterLiveRecall, rowAfter!)
    expect(replayedOldAuthoritative).toMatchObject({
      latestPreview: '你撤回了一条消息',
      latestActivityAtMillis: 7000,
      latestActivityKind: 'message_recalled',
      authoritativePreviewRevision: 1,
    })
  })

  it('caps eager avatar hydration to the top 50 conversations across pages and bounds concurrency to 4', async () => {
    // Server returns /api/v1/chats/list in descending activity order across limit=50 pages.
    const firstPageItems = Array.from({ length: 50 }, (_, index) => {
      const id = 80 - index
      return row(id, { activeAtMillis: id * 1000, avatarRef: `avatar-ref-${id}` })
    })
    const secondPageItems = Array.from({ length: 30 }, (_, index) => {
      const id = 30 - index
      return row(id, { activeAtMillis: id * 1000, avatarRef: `avatar-ref-${id}` })
    })
    let inFlight = 0
    let maxInFlight = 0
    const warmedRefs: string[] = []
    const test = setup(async cursor => (cursor === undefined
      ? page(firstPageItems, 'page-2')
      : page(secondPageItems)))
    test.warmAvatar.mockImplementation(async (avatarRef: string) => {
      warmedRefs.push(avatarRef)
      inFlight += 1
      maxInFlight = Math.max(maxInFlight, inFlight)
      await new Promise(resolve => setTimeout(resolve, 2))
      inFlight -= 1
    })

    await test.owner.read()
    await test.owner.settled()
    await vi.waitFor(() => expect(warmedRefs).toHaveLength(50), { timeout: 3_000 })
    await new Promise(resolve => setTimeout(resolve, 20))

    expect(warmedRefs).toHaveLength(50)
    expect(maxInFlight).toBeLessThanOrEqual(4)
    expect(maxInFlight).toBeGreaterThanOrEqual(1)
    expect(warmedRefs).toContain('avatar-ref-80')
    expect(warmedRefs).toContain('avatar-ref-31')
    expect(warmedRefs).not.toContain('avatar-ref-30')
    expect(warmedRefs).not.toContain('avatar-ref-1')
  })
})

describe('directory sync resilience under high latency and partial failures', () => {
  it('flushes page-1 visibility immediately and batches pages 2..11 into 200-item queries (502 sessions -> 4 visibility calls)', async () => {
    const total = 502
    const allRows = Array.from({ length: total }, (_, idx) => row(total - idx, { activeAtMillis: (total - idx) * 10 }))
    const pages: ArkmeSourceItem[][] = []
    for (let i = 0; i < allRows.length; i += 50) pages.push(allRows.slice(i, i + 50))
    expect(pages).toHaveLength(11)

    const batchSizes: number[] = []
    const test = setup(async cursor => {
      const idx = cursor === undefined ? 0 : Number(cursor)
      const next = idx + 1 < pages.length ? String(idx + 1) : undefined
      return page(pages[idx]!, next)
    })
    test.preferences.query.mockImplementation(async (refs: string[]) => {
      batchSizes.push(refs.length)
      return { items: refs.map(entryRef => ({ entryKind: 'source' as const, entryRef, hidden: false })) }
    })

    await test.owner.read()
    await test.owner.settled()

    const after = await test.owner.read()
    expect(after.projection?.phase).toBe('complete')
    expect(after.projection?.failureScope).toBeUndefined()
    expect(after.projection?.degradedStages).toBeUndefined()
    expect(after.projection?.lastCoreSyncAtMillis).toBeTypeOf('number')
    expect(after.items).toHaveLength(total)
    expect(test.source.listSources).toHaveBeenCalledTimes(11)
    // Page 1 (50) immediately, then pages 2..5 (200), pages 6..9 (200), pages 10..11 (52) = 4 queries instead of 11!
    expect(batchSizes).toEqual([50, 200, 200, 52])
  })

  it('degrades partial source-visibility 504 as secondary failure and recovers ONLY the failed batch without rescanning chats/list', async () => {
    const allRows = Array.from({ length: 120 }, (_, idx) => row(120 - idx, { activeAtMillis: (120 - idx) * 10 }))
    const pages = [allRows.slice(0, 50), allRows.slice(50, 100), allRows.slice(100, 120)]
    const test = setup(async cursor => {
      const idx = cursor === undefined ? 0 : Number(cursor)
      const next = idx + 1 < pages.length ? String(idx + 1) : undefined
      return page(pages[idx]!, next)
    })

    vi.useFakeTimers()
    const visibilityCalls: number[] = []
    let failSecondBatch = true
    test.preferences.query.mockImplementation(async (refs: string[]) => {
      visibilityCalls.push(refs.length)
      if (refs.length === 70 && failSecondBatch) {
        failSecondBatch = false
        throw new ArkmePluginError('arkme-http-504', 'Gateway Timeout', true, 504)
      }
      return { items: refs.map(entryRef => ({ entryKind: 'source' as const, entryRef, hidden: false })) }
    })

    await test.owner.read()
    await vi.advanceTimersByTimeAsync(10)

    const degraded = await test.owner.read()
    expect(degraded.items).toHaveLength(120)
    expect(degraded.projection?.phase).toBe('failed')
    expect(degraded.projection?.failureScope).toBe('secondary')
    expect(degraded.projection?.degradedStages).toEqual(['source-visibility'])
    expect(test.source.listSources).toHaveBeenCalledTimes(3)

    // Scheduled targeted recovery runs ~1s later and queries ONLY the 70 failed refs without re-running chats/list!
    // Even if a caller invokes read() while targeted changeWork is in flight, it MUST NOT start a redundant full scan.
    const targetedRecoveryGate = gate<Awaited<ReturnType<typeof test.preferences.query>>>()
    test.preferences.query.mockImplementationOnce(async (refs: string[]) => {
      visibilityCalls.push(refs.length)
      return await targetedRecoveryGate.promise
    })
    await vi.advanceTimersByTimeAsync(1_050)
    expect(visibilityCalls).toEqual([50, 70, 70])
    const midRecoveryRead = await test.owner.read()
    expect(midRecoveryRead.items).toHaveLength(120)
    expect(test.source.listSources).toHaveBeenCalledTimes(3)
    targetedRecoveryGate.resolve({
      items: allRows.slice(50, 120).map(item => ({ entryKind: 'source' as const, entryRef: item.sourceRef, hidden: false })),
    })
    await vi.advanceTimersByTimeAsync(50)
    const recovered = await test.owner.read()
    expect(recovered.projection?.phase).toBe('complete')
    expect(recovered.projection?.failureScope).toBeUndefined()
    expect(recovered.projection?.degradedStages).toBeUndefined()
    expect(test.source.listSources).toHaveBeenCalledTimes(3)
    expect(visibilityCalls).toEqual([50, 70, 70])
    expect(vi.getTimerCount()).toBe(0)
  })

  it('degrades bot-visibility 504 as secondary failure, keeps bots visible, and recovers ONLY bot visibility without rescanning chats/list', async () => {
    const bot = {
      botRef: 'bot-1',
      directoryKey: 'bot:1',
      name: 'Alpha Bot',
      provider: 'openclaw' as const,
      description: '',
      status: 'online' as const,
      directChatAvailable: true,
    }
    const test = setup(async () => page([row(1)]))
    test.readBots.mockResolvedValue({ items: [bot] })

    vi.useFakeTimers()
    let failBotVisibility = true
    test.preferences.query.mockImplementation(async (refs: string[], bots?: string[]) => {
      if ((bots?.length ?? 0) > 0 && failBotVisibility) {
        failBotVisibility = false
        throw new ArkmePluginError('arkme-http-504', 'Bot visibility timeout', true, 504)
      }
      return {
        items: [
          ...refs.map(entryRef => ({ entryKind: 'source' as const, entryRef, hidden: false })),
          ...(bots ?? []).map(entryRef => ({ entryKind: 'bot' as const, entryRef, hidden: false })),
        ],
      }
    })

    await test.owner.read()
    await vi.advanceTimersByTimeAsync(10)

    const degraded = await test.owner.read()
    expect(degraded.items).toHaveLength(1)
    expect(degraded.projection?.bots).toHaveLength(1)
    expect(degraded.projection?.phase).toBe('failed')
    expect(degraded.projection?.failureScope).toBe('secondary')
    expect(degraded.projection?.degradedStages).toEqual(['bot-visibility'])
    expect(test.source.listSources).toHaveBeenCalledTimes(1)

    await vi.advanceTimersByTimeAsync(1_500)
    const recovered = await test.owner.read()
    expect(recovered.projection?.phase).toBe('complete')
    expect(recovered.projection?.bots).toHaveLength(1)
    expect(recovered.projection?.visibility).toContainEqual({ entryKind: 'bot', entryRef: 'bot-1', hidden: false })
    // Must NOT have rescanned chats/list!
    expect(test.source.listSources).toHaveBeenCalledTimes(1)
    expect(vi.getTimerCount()).toBe(0)
  })

  it('continues low-frequency jittered self-healing probe after 5 fast retries on retryable 504 errors and clears timer on reset', async () => {
    vi.useFakeTimers()
    let remainingFailures = 6 // initial + 5 fast retries all fail; 1st low-freq probe succeeds
    const test = setup(async () => {
      if (remainingFailures > 0) {
        remainingFailures -= 1
        throw new ArkmePluginError('arkme-http-504', 'Upstream 504', true, 504)
      }
      return page([row(1)])
    })

    await expect(test.owner.read()).rejects.toThrow('Upstream 504')
    // Initial attempt + 5 fast retries (1s + 2s + 4s + 8s + 16s = 31s; none fires between 32s and 240s)
    await vi.advanceTimersByTimeAsync(240_000)
    expect(test.source.listSources).toHaveBeenCalledTimes(6)
    expect(test.emitted.at(-1)?.projection).toMatchObject({ phase: 'failed', failureScope: 'core' })

    // Advance past 300s+jitter low-frequency probe mark (31s + 315s = 346s total) -> self-heals!
    await vi.advanceTimersByTimeAsync(120_000)
    expect(test.source.listSources).toHaveBeenCalledTimes(7)
    const healed = await test.owner.read()
    expect(healed.projection?.phase).toBe('complete')
    expect(healed.items).toHaveLength(1)
    expect(vi.getTimerCount()).toBe(0)

    // Also verify reset() tears down an active low-frequency probe cleanly with zero leaked timers.
    remainingFailures = 100
    await test.owner.read(true)
    await vi.advanceTimersByTimeAsync(60_000)
    expect(vi.getTimerCount()).toBeGreaterThan(0)
    test.owner.reset()
    expect(vi.getTimerCount()).toBe(0)
  })

  it('recovers sessions-delta visibility failure via targeted visibility retry without rescanning chats/list', async () => {
    const test = setup(async () => page([row(1)]))
    await test.owner.read()
    await test.owner.settled()
    expect(test.source.listSources).toHaveBeenCalledTimes(1)

    vi.useFakeTimers()
    let failDeltaVisibility = true
    test.preferences.query.mockImplementation(async (refs: string[]) => {
      if (refs.includes('ref-2') && failDeltaVisibility) {
        failDeltaVisibility = false
        throw new ArkmePluginError('arkme-http-504', 'Delta visibility timeout', true, 504)
      }
      return { items: refs.map(entryRef => ({ entryKind: 'source' as const, entryRef, hidden: false })) }
    })

    await test.owner.accept({
      type: 'sessions-delta',
      revision: 12,
      updates: [{ source: row(2, { activeAtMillis: 200 }), timelineItems: [] }],
    })
    const degraded = await test.owner.read()
    expect(degraded.projection?.phase).toBe('failed')
    expect(degraded.projection?.failureScope).toBe('secondary')
    expect(degraded.projection?.degradedStages).toEqual(['source-visibility'])

    await vi.advanceTimersByTimeAsync(1_500)
    const healed = await test.owner.read()
    expect(healed.projection?.phase).toBe('complete')
    expect(healed.projection?.visibility).toContainEqual({ entryKind: 'source', entryRef: 'ref-2', hidden: false })
    expect(test.source.listSources).toHaveBeenCalledTimes(1)
    expect(vi.getTimerCount()).toBe(0)
  })

  it('wakes a waiting low-frequency probe immediately when an SSE invalidation arrives', async () => {
    vi.useFakeTimers()
    let remainingFailures = 6
    const test = setup(async () => {
      if (remainingFailures > 0) {
        remainingFailures -= 1
        throw new ArkmePluginError('arkme-http-504', 'Upstream 504', true, 504)
      }
      return page([row(1)])
    })

    await expect(test.owner.read()).rejects.toThrow('Upstream 504')
    // Exhaust all 5 fast retries; low-frequency 300s+ probe is now armed.
    await vi.advanceTimersByTimeAsync(60_000)
    expect(test.source.listSources).toHaveBeenCalledTimes(6)
    expect(vi.getTimerCount()).toBeGreaterThan(0)

    // SSE invalidation arrives before the 5-minute probe fires -> cancels probe and heals immediately!
    await test.owner.accept({ type: 'conversation-list-preference-invalidated', revision: 20 })
    await vi.advanceTimersByTimeAsync(10)
    const healed = await test.owner.read()
    expect(healed.projection?.phase).toBe('complete')
    expect(healed.items).toHaveLength(1)
    expect(test.source.listSources).toHaveBeenCalledTimes(7)
    expect(vi.getTimerCount()).toBe(0)
  })

  it('isolates delegated partial read-ack counts from Host personal directory rows for both live and pending ACKs while zeroing full-frontier reads (R1-003)', async () => {
    const dualGroup1 = row(1, {
      kind: 'group_chat',
      sourceKey: 'arkme-chat-v1.dual-1',
      readSequence: 2,
      latestSequence: 10,
      unreadCount: 5,
      badgeUnreadCount: 5,
      hasUnreadMention: true,
      unreadMentionKind: 'direct',
    })
    const dualGroup2 = row(2, {
      kind: 'group_chat',
      sourceKey: 'arkme-chat-v1.dual-2',
      readSequence: 2,
      latestSequence: 10,
      unreadCount: 4,
      badgeUnreadCount: 4,
      hasUnreadMention: true,
      unreadMentionKind: 'all',
    })
    const test = setup(async () => page([dualGroup1]))
    await test.owner.read()
    await test.owner.settled()

    // 1) Live partial delegated ACK on already-loaded dualGroup1: advances readSequence to 6, MUST preserve personal unreadCount=5 & mention=true!
    await test.owner.accept({
      type: 'read-ack',
      revision: 30,
      sourceRef: 'delegated-ref-1',
      sourceKey: 'arkme-chat-v1.dual-1',
      delegated: true,
      effectiveReadSequence: 6,
      unreadCount: 1,
      latestSequence: 10,
      mention: { hasUnreadMention: false },
    })
    const afterPartial = (await test.owner.read()).items.find(i => i.sourceKey === 'arkme-chat-v1.dual-1')
    expect(afterPartial).toMatchObject({
      readSequence: 6,
      unreadCount: 5,
      badgeUnreadCount: 5,
      hasUnreadMention: true,
      unreadMentionKind: 'direct',
    })

    // 2) Delayed partial delegated ACK queued BEFORE dualGroup2 arrives via sessions-delta: MUST preserve personal unreadCount=4 & mention=true!
    await test.owner.accept({
      type: 'read-ack',
      revision: 31,
      sourceRef: 'delegated-ref-2',
      sourceKey: 'arkme-chat-v1.dual-2',
      delegated: true,
      effectiveReadSequence: 6,
      unreadCount: 1,
      latestSequence: 10,
      mention: { hasUnreadMention: false },
    })
    await test.owner.accept({
      type: 'sessions-delta',
      revision: 32,
      updates: [{ source: dualGroup2, timelineItems: [] }],
    })
    const afterDelayed = (await test.owner.read()).items.find(i => i.sourceKey === 'arkme-chat-v1.dual-2')
    expect(afterDelayed).toMatchObject({
      readSequence: 6,
      unreadCount: 4,
      badgeUnreadCount: 4,
      hasUnreadMention: true,
      unreadMentionKind: 'all',
    })

    // 3) Full-frontier delegated ACK (effectiveReadSequence=10 >= latestSequence=10) cleanly zeroes personal unread & mention!
    await test.owner.accept({
      type: 'read-ack',
      revision: 33,
      sourceRef: 'delegated-ref-1',
      sourceKey: 'arkme-chat-v1.dual-1',
      delegated: true,
      effectiveReadSequence: 10,
      unreadCount: 0,
      latestSequence: 10,
      mention: { hasUnreadMention: false },
    })
    const afterFull = (await test.owner.read()).items.find(i => i.sourceKey === 'arkme-chat-v1.dual-1')
    expect(afterFull).toMatchObject({
      readSequence: 10,
      unreadCount: 0,
      badgeUnreadCount: 0,
      hasUnreadMention: false,
    })
  })
})
