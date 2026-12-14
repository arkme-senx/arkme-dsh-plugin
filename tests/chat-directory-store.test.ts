import { afterEach, describe, expect, it, vi } from 'vitest'
import { ArkmeClientError } from '../src/sdk/index.js'

const { callArkmeMock } = vi.hoisted(() => ({ callArkmeMock: vi.fn() }))

vi.mock('../src/client/api.js', async importOriginal => ({
  ...await importOriginal<typeof import('../src/client/api.js')>(), callArkme: callArkmeMock,
}))

import {
  ArkmeChatDirectoryStore, ArkmeChatTimelineDeltaStore, ArkmeInterwovenInvalidationStore,
} from '../src/client/chat-directory-store.js'

describe('ArkmeChatDirectoryStore', () => {

  it('applies same-sequence joins and ignores older activity while allowing the next message', () => {
    const store = new ArkmeChatDirectoryStore()
    const row = { sourceRef: 'ref', sourceKey: 'group', kind: 'group_chat' as const, displayName: '讨论群',
      activeAtMillis: 100, latestSequence: 7, latestPreview: '旧消息', latestActivityAtMillis: 100,
      latestActivityKind: 'record' as const, unreadCount: 0 }
    store.publish([row])
    const joined = { ...row, latestPreview: '李四 加入了群聊', latestActivityKind: 'member_joined' as const, latestActivityAtMillis: 200, activeAtMillis: 200 }
    store.upsert(joined)
    expect(store.getSnapshot().sources[0]?.latestPreview).toBe(joined.latestPreview)
    store.upsert(row)
    expect(store.getSnapshot().sources[0]?.latestPreview).toBe(joined.latestPreview)
    store.upsert({ ...row, latestSequence: 8, latestPreview: '后续消息', latestActivityAtMillis: 201, activeAtMillis: 201 })
    expect(store.getSnapshot().sources[0]?.latestPreview).toBe('后续消息')
    expect(store.totalUnreadCount()).toBe(0)
  })
  it('replaces or clears a same-sequence preview after a lifecycle snapshot', () => {
    const store = new ArkmeChatDirectoryStore()
    const source = { sourceRef: 'ref', sourceKey: 'chat:preview', kind: 'private_chat' as const,
      displayName: '同事', activeAtMillis: 100, unreadCount: 1, latestSequence: 9, latestPreview: '已删除消息' }
    store.publish([source])
    store.upsert({ ...source, latestPreview: '上一条消息', unreadCount: 0 })
    expect(store.getSnapshot().sources[0]?.latestPreview).toBe('上一条消息')
    const { latestPreview: _, ...empty } = source
    store.upsert({ ...empty, unreadCount: 0 })
    expect(store.getSnapshot().sources[0]?.latestPreview).toBeUndefined()
    expect(store.getSnapshot().sources[0]?.latestSequence).toBe(9)
  })

  it('keeps arrivals unread until the displayed cursor covers the directory frontier', () => {
    const store = new ArkmeChatDirectoryStore()
    const source = { sourceRef: 'ref', sourceKey: 'chat:live', kind: 'private_chat' as const,
      displayName: '同事', activeAtMillis: 1, unreadCount: 2, latestSequence: 10 }
    store.publish([source])
    expect(store.markReadOptimistic(source, source.sourceKey, 9)).toBe(false)
    expect(store.totalUnreadCount()).toBe(2)
    store.markReadOptimistic(source, source.sourceKey, 10)
    expect(store.totalUnreadCount()).toBe(0)
    const arrival = { ...source, latestSequence: 11, unreadCount: 1, hasUnreadMention: true }
    store.upsert(arrival)
    store.updateReadAck('ref', source.sourceKey, 10, 0, 10)
    expect(store.totalUnreadCount()).toBe(1)
    store.markReadOptimistic(arrival, source.sourceKey, 11)
    expect(store.totalUnreadCount()).toBe(0)
    store.rejectOptimisticRead('ref', source.sourceKey, 10)
    expect(store.totalUnreadCount()).toBe(0)
    store.rejectOptimisticRead('ref', source.sourceKey, 11)
    expect(store.getSnapshot().sources[0]).toMatchObject({ unreadCount: 1, hasUnreadMention: true })
  })

  it('reduces a partial read immediately, then reconciles the confirmed boundary and preserves newer arrivals', () => {
    const store = new ArkmeChatDirectoryStore()
    const source = { sourceRef: 'partial', sourceKey: 'chat:partial', kind: 'group_chat' as const,
      displayName: '群', activeAtMillis: 1, unreadCount: 30, readSequence: 10, latestSequence: 40 }
    store.publish([source])
    store.markReadOptimistic(source, source.sourceKey, 20, [], 10)
    expect(store.getSnapshot().sources[0]).toMatchObject({ readSequence: 10, unreadCount: 20 })
    store.markReadOptimistic(source, source.sourceKey, 25, [], 15)
    expect(store.getSnapshot().sources[0]).toMatchObject({ readSequence: 10, unreadCount: 15 })
    store.updateReadAck(source.sourceRef, source.sourceKey, 20, 20, 40)
    expect(store.getSnapshot().sources[0]).toMatchObject({ readSequence: 20, unreadCount: 15 })
    store.rejectOptimisticRead(source.sourceRef, source.sourceKey, 25)
    expect(store.getSnapshot().sources[0]).toMatchObject({ readSequence: 20, unreadCount: 20 })

    store.markReadOptimistic(source, source.sourceKey, 25, [], 5)
    store.upsert({ ...source, latestSequence: 41, readSequence: 20, unreadCount: 21 })
    store.updateReadAck(source.sourceRef, source.sourceKey, 25, 15, 40)
    expect(store.getSnapshot().sources[0]).toMatchObject({ latestSequence: 41, readSequence: 20, unreadCount: 21 })
    store.upsert({ ...source, latestSequence: 41, readSequence: 25, unreadCount: 16 })
    expect(store.getSnapshot().sources[0]).toMatchObject({ latestSequence: 41, readSequence: 25, unreadCount: 16 })
  })

  it('waits for instance preparation before loading the first directory and coalesces concurrent reads', async () => {
    const prepared = Promise.withResolvers<void>()
    const prepareLoad = vi.fn(() => prepared.promise)
    const loadPage = vi.fn(async () => ({ directory: 'root' as const, items: [], hasMore: false }))
    const store = new ArkmeChatDirectoryStore({ prepareLoad, loadPage })
    store.activateAccount('test:1')
    const readiness: boolean[] = []
    store.subscribe(() => { readiness.push(store.getSnapshot().baselineReady) })
    const first = store.refreshRoot()
    const second = store.refreshRoot()
    await Promise.resolve()
    expect(loadPage).not.toHaveBeenCalled()
    expect(store.getSnapshot().baselineReady).toBe(false)
    prepared.resolve()
    await Promise.all([first, second])
    expect(prepareLoad).toHaveBeenCalledTimes(1)
    expect(loadPage).toHaveBeenCalledTimes(1)
    expect(store.getSnapshot().baselineReady).toBe(true)
    expect(readiness.slice(readiness.indexOf(true))).not.toContain(false)
  })

  it('retries failed preparation without reading a directory and ignores an old account preparation', async () => {
    const prepared = Promise.withResolvers<void>()
    const prepareLoad = vi.fn().mockRejectedValueOnce(new Error('instance unavailable')).mockImplementation(() => prepared.promise)
    const loadPage = vi.fn(async () => ({ directory: 'root' as const, items: [], hasMore: false }))
    const store = new ArkmeChatDirectoryStore({ prepareLoad, loadPage })
    store.activateAccount('test:1')
    await expect(store.refreshRoot()).rejects.toThrow('instance unavailable')
    expect(loadPage).not.toHaveBeenCalled()
    const pending = store.refreshRoot()
    store.activateAccount('test:2')
    prepared.resolve()
    await pending
    expect(loadPage).not.toHaveBeenCalled()
    expect(store.getSnapshot().baselineReady).toBe(false)
    await store.refreshRoot()
    expect(store.getSnapshot().baselineReady).toBe(true)
  })

  it('retains a private peer across partial message updates and rotated refs', () => {
    const store = new ArkmeChatDirectoryStore()
    const source = {
      sourceRef: 'author-before', sourceKey: 'chat:author', kind: 'private_chat' as const,
      displayName: '作者昵称', peerUserId: 11, activeAtMillis: 1, unreadCount: 0, latestSequence: 0,
    }
    store.publish([source])
    const { peerUserId: _peer, ...partial } = source
    for (const latestSequence of [1, 1, 0]) {
      store.upsert({ ...partial, sourceRef: 'author-after', latestSequence, latestPreview: 'hi' })
      expect(store.getSnapshot().sources).toHaveLength(1)
      expect(store.getSnapshot().sources[0]).toMatchObject({ peerUserId: 11, latestPreview: 'hi' })
    }
    store.upsert({ ...partial, sourceRef: 'other', sourceKey: 'chat:other' })
    expect(store.getSnapshot().sources.find(item => item.sourceKey === 'chat:other')).not.toHaveProperty('peerUserId')
    store.upsert({ ...partial, peerUserId: 12 })
    expect(store.getSnapshot().sources.find(item => item.sourceKey === 'chat:author')?.peerUserId).toBe(12)
    store.publish([partial])
    expect(store.getSnapshot().sources[0]).not.toHaveProperty('peerUserId')
    store.publish([source])
    store.upsert({ ...partial, kind: 'group_chat' })
    expect(store.getSnapshot().sources[0]).not.toHaveProperty('peerUserId')
    store.activateAccount('test:1')
    store.publish([source])
    store.activateAccount('test:2')
    expect(store.getSnapshot().sources).toEqual([])
    store.publish([partial])
    store.upsert(partial)
    expect(store.getSnapshot().sources[0]).not.toHaveProperty('peerUserId')
  })

  afterEach(() => { vi.useRealTimers() })

  it('recovers a transient policy read in the shared silent refresh without losing visible rows', async () => {
    vi.useFakeTimers()
    const row = { sourceRef: 'group', kind: 'group_chat' as const, displayName: '群聊', activeAtMillis: 1, unreadCount: 3, isPinned: false }
    const busy = new ArkmeClientError({ code: 'arkme-code-1002', message: '服务器繁忙', retryable: true })
    const loadPage = vi.fn().mockRejectedValueOnce(busy)
      .mockResolvedValue({ directory: 'root', items: [{ ...row, isPinned: true }], hasMore: false })
    const store = new ArkmeChatDirectoryStore({ loadPage })
    store.publish([row])
    store.invalidateRoot()
    const first = store.refreshRoot({ force: true, silent: true })
    const joined = store.refreshRoot({ force: true, silent: true })
    await vi.advanceTimersByTimeAsync(1999)
    expect(loadPage).toHaveBeenCalledTimes(1)
    expect(store.getSnapshot()).toMatchObject({ sources: [row], isRefreshing: false })
    await vi.advanceTimersByTimeAsync(1)
    await expect(first).resolves.toEqual([{ ...row, isPinned: true }])
    await expect(joined).resolves.toEqual([{ ...row, isPinned: true }])
    expect(loadPage).toHaveBeenCalledTimes(2)
  })

  it.each(['account', 'invalidation'] as const)('stops pending recovery after a new %s generation', async change => {
    vi.useFakeTimers()
    const loadPage = vi.fn().mockRejectedValue(new ArkmeClientError({ code: 'busy', message: 'busy', retryable: true }))
    const store = new ArkmeChatDirectoryStore({ loadPage })
    store.activateAccount('test:1')
    const pending = store.refreshRoot({ force: true })
    await vi.advanceTimersByTimeAsync(0)
    if (change === 'account') store.activateAccount('test:2')
    else store.invalidateRoot()
    await vi.runAllTimersAsync()
    await expect(pending).resolves.toEqual([])
    expect(loadPage).toHaveBeenCalledTimes(1)
    expect(store.getSnapshot().isRefreshing).toBe(false)
  })

  it('bounds failed recovery and permits a later refresh without publishing partial pages', async () => {
    vi.useFakeTimers()
    const row = { sourceRef: 'old', kind: 'group_chat' as const, displayName: '原会话', activeAtMillis: 1, unreadCount: 3 }
    const busy = new ArkmeClientError({ code: 'busy', message: 'busy', retryable: true })
    const loadPage = vi.fn().mockResolvedValueOnce({ directory: 'root', items: [], hasMore: true, nextCursor: 'page-2' })
      .mockRejectedValue(busy)
    const store = new ArkmeChatDirectoryStore({ loadPage })
    store.publish([row])
    const pending = store.refreshRoot({ force: true })
    const rejection = expect(pending).rejects.toBe(busy)
    await vi.runAllTimersAsync()
    await rejection
    expect(loadPage.mock.calls).toEqual([[undefined, true], ['page-2', true], ['page-2', true], ['page-2', true]])
    expect(store.getSnapshot()).toMatchObject({ sources: [row], isRefreshing: false })
    loadPage.mockResolvedValue({ directory: 'root', items: [row], hasMore: false })
    await expect(store.refreshRoot({ force: true })).resolves.toEqual([row])
  })

  it.each([new Error('unknown'), new ArkmeClientError({ code: 'denied', message: 'denied', retryable: false })])(
    'does not retry a failure without a retryable contract: %s', async error => {
      vi.useFakeTimers()
      const loadPage = vi.fn().mockRejectedValue(error)
      const store = new ArkmeChatDirectoryStore({ loadPage })
      await expect(store.refreshRoot({ force: true })).rejects.toBe(error)
      expect(loadPage).toHaveBeenCalledTimes(1)
      expect(vi.getTimerCount()).toBe(0)
    },
  )

  it('reconciles only existing chat pins in one publication without touching messages or refreshing', () => {
    const loadPage = vi.fn()
    const store = new ArkmeChatDirectoryStore({ loadPage })
    const group = { sourceKey: 'group-key', sourceRef: 'rotated-ref', kind: 'group_chat' as const,
      displayName: '群聊', activeAtMillis: 9, unreadCount: 3, latestSequence: 10,
      latestPreview: '最新消息', isPinned: false, chatPolicyUpdatedAtMillis: 1000 }
    const topic = { ...group, kind: 'topic' as const, sourceKey: 'topic-key' }
    store.publish([group, topic])
    const listener = vi.fn()
    store.subscribe(listener)
    const pins = [
      { sourceKey: 'group-key', pinned: true, policyUpdatedAtMillis: 3000 },
      { sourceKey: 'group-key', pinned: false, policyUpdatedAtMillis: 2000 },
      { sourceKey: 'removed-key', pinned: true, policyUpdatedAtMillis: 3000 },
      { sourceKey: 'topic-key', pinned: true, policyUpdatedAtMillis: 3000 },
    ]
    store.reconcilePins(pins)
    expect(store.getSnapshot().sources).toEqual([
      { ...group, isPinned: true, chatPolicyUpdatedAtMillis: 3000 }, topic,
    ])
    expect(listener).toHaveBeenCalledOnce()
    store.reconcilePins(pins)
    store.reconcilePins([{ sourceKey: 'group-key', pinned: false, policyUpdatedAtMillis: 2000 }])
    expect(listener).toHaveBeenCalledOnce()
    expect(loadPage).not.toHaveBeenCalled()
  })

  it('publishes one authoritative source snapshot to every Chat surface', () => {
    const store = new ArkmeChatDirectoryStore()
    const listener = vi.fn()
    store.subscribe(listener)
    const source = {
      sourceRef: 'source-1', kind: 'private_chat' as const, displayName: '联系人',
      activeAtMillis: 1, unreadCount: 2, latestSequence: 9,
    }

    store.publish([source])
    expect(store.getSnapshot()).toEqual({ revision: 1, sources: [source], baselineReady: true, isRefreshing: false })
    expect(listener).toHaveBeenCalledOnce()

    store.upsert({ ...source, unreadCount: 3, activeAtMillis: 2 })
    expect(store.getSnapshot().sources[0]).toMatchObject({ unreadCount: 3, activeAtMillis: 2 })

    store.clear()
    expect(store.getSnapshot()).toEqual({ revision: 3, sources: [], baselineReady: false, isRefreshing: false })
  })

  it('accepts a newer owner snapshot after a confirmed pin and a directory invalidation', async () => {
    const source = { sourceRef: 'old-ref', sourceKey: 'chat-key', kind: 'private_chat' as const, displayName: '会话', activeAtMillis: 1, unreadCount: 2, isPinned: false }
    let releaseStale!: (value: { items: typeof source[]; directory: 'root'; hasMore: boolean }) => void
    const loadPage = vi.fn()
      .mockImplementationOnce(async () => await new Promise(resolve => { releaseStale = resolve }))
      .mockResolvedValue({ directory: 'root', items: [{ ...source, sourceRef: 'new-ref', isPinned: false, chatPolicyUpdatedAtMillis: 2000, unreadCount: 5 }], hasMore: false })
    const store = new ArkmeChatDirectoryStore({ loadPage })
    store.publish([source])
    const stale = store.refreshRoot({ force: true })
    store.confirmPin(source, true, 1000)
    expect(store.getSnapshot()).toMatchObject({ isRefreshing: true, sources: [expect.objectContaining({ isPinned: true })] })
    store.invalidateRoot()
    await store.refreshRoot({ force: true })
    expect(loadPage).toHaveBeenCalledTimes(2)
    releaseStale({ directory: 'root', items: [source], hasMore: false })
    await stale
    expect(store.getSnapshot().sources).toEqual([expect.objectContaining({ sourceRef: 'new-ref', isPinned: false, unreadCount: 5 })])
  })

  it('does not treat a personal topic pin as a chat pin acknowledgement', () => {
    const source = { sourceRef: 'topic-ref', kind: 'topic' as const, displayName: '主题', activeAtMillis: 1, unreadCount: 0, isPinned: false }
    const store = new ArkmeChatDirectoryStore()
    store.publish([source])
    const before = store.getSnapshot()
    store.confirmPin(source, true, 1000)
    expect(store.getSnapshot()).toBe(before)
  })

  it('keeps a newer remote policy when an earlier local pin acknowledgement arrives late', () => {
    const source = { sourceRef: 'chat-ref', sourceKey: 'chat-key', kind: 'group_chat' as const, displayName: '群聊', activeAtMillis: 1, unreadCount: 0, isPinned: false, chatPolicyUpdatedAtMillis: 3000 }
    const store = new ArkmeChatDirectoryStore()
    store.publish([source])
    store.confirmPin(source, true, 2000)
    expect(store.getSnapshot().sources[0]).toMatchObject({ isPinned: false, chatPolicyUpdatedAtMillis: 3000 })
  })

  it.each(['delta', 'baseline'] as const)('keeps Chat policy freshness separate from message sequence in a late %s', kind => {
    const source = { sourceRef: 'chat-ref', sourceKey: 'chat-key', kind: 'group_chat' as const, displayName: '群聊', activeAtMillis: 1, unreadCount: 0, isPinned: true, chatPolicyUpdatedAtMillis: 3000, latestSequence: 10 }
    const store = new ArkmeChatDirectoryStore()
    store.publish([source])
    const incoming = { ...source, isPinned: false, chatPolicyUpdatedAtMillis: 2000, latestSequence: 11, latestPreview: '新消息', unreadCount: 1 }
    if (kind === 'delta') store.upsert(incoming)
    else store.publish([incoming])
    expect(store.getSnapshot().sources[0]).toMatchObject({ isPinned: true, chatPolicyUpdatedAtMillis: 3000, latestSequence: 11, latestPreview: '新消息', unreadCount: 1 })
  })

  it('accepts a newer policy even when its message sequence is older', () => {
    const source = { sourceRef: 'chat-ref', sourceKey: 'chat-key', kind: 'private_chat' as const, displayName: '私聊', activeAtMillis: 1, unreadCount: 2, isPinned: true, chatPolicyUpdatedAtMillis: 2000, latestSequence: 10 }
    const store = new ArkmeChatDirectoryStore()
    store.publish([source])
    store.upsert({ ...source, isPinned: false, chatPolicyUpdatedAtMillis: 3000, latestSequence: 9, unreadCount: 1 })
    expect(store.getSnapshot().sources[0]).toMatchObject({ isPinned: false, chatPolicyUpdatedAtMillis: 3000, latestSequence: 10, unreadCount: 2 })
  })

  it('does not cancel a newer directory read when ignoring a stale pin acknowledgement', async () => {
    const source = { sourceRef: 'chat-ref', sourceKey: 'chat-key', kind: 'group_chat' as const, displayName: '群聊', activeAtMillis: 1, unreadCount: 0, isPinned: false, chatPolicyUpdatedAtMillis: 3000 }
    let release!: (value: unknown) => void
    const store = new ArkmeChatDirectoryStore({ loadPage: async () => await new Promise(resolve => { release = resolve }) })
    store.publish([source])
    const pending = store.refreshRoot({ force: true })
    store.confirmPin(source, true, 2000)
    expect(store.getSnapshot().isRefreshing).toBe(true)
    release({ directory: 'root', items: [{ ...source, isPinned: true, chatPolicyUpdatedAtMillis: 4000 }], hasMore: false })
    await pending
    expect(store.getSnapshot().sources[0]).toMatchObject({ isPinned: true, chatPolicyUpdatedAtMillis: 4000 })
  })

  it('allows a pending remote policy read to finish after a local acknowledgement is applied', async () => {
    const source = { sourceRef: 'chat-ref', sourceKey: 'chat-key', kind: 'group_chat' as const, displayName: '群聊', activeAtMillis: 1, unreadCount: 0, isPinned: false, chatPolicyUpdatedAtMillis: 1000 }
    let release!: (value: unknown) => void
    const store = new ArkmeChatDirectoryStore({ loadPage: async () => await new Promise(resolve => { release = resolve }) })
    store.publish([source])
    const pending = store.refreshRoot({ force: true })
    store.confirmPin(source, true, 2000)
    expect(store.getSnapshot()).toMatchObject({ isRefreshing: true, sources: [{ isPinned: true }] })
    release({ directory: 'root', items: [{ ...source, isPinned: false, chatPolicyUpdatedAtMillis: 3000 }], hasMore: false })
    await pending
    expect(store.getSnapshot().sources[0]).toMatchObject({ isPinned: false, chatPolicyUpdatedAtMillis: 3000 })
  })

  it.each([true, false])('reads owner pin=%s after an invalidation while ignoring an older directory response', async pinned => {
    const source = { sourceRef: 'chat-ref', sourceKey: 'chat-key', kind: 'group_chat' as const, displayName: '群聊', activeAtMillis: 1, unreadCount: 3, isPinned: !pinned }
    let releaseOld!: (value: unknown) => void
    const loadPage = vi.fn()
      .mockImplementationOnce(async () => await new Promise(resolve => { releaseOld = resolve }))
      .mockResolvedValue({ directory: 'root', items: [{ ...source, isPinned: pinned }], hasMore: false })
    const store = new ArkmeChatDirectoryStore({ loadPage })
    store.publish([source])
    const oldRead = store.refreshRoot({ force: true })
    store.invalidateRoot()
    expect(store.getSnapshot().sources[0]?.isPinned).toBe(!pinned)
    await store.refreshRoot({ force: true })
    releaseOld({ directory: 'root', items: [source], hasMore: false })
    await oldRead
    expect(store.getSnapshot().sources).toEqual([{ ...source, isPinned: pinned }])
    expect(loadPage).toHaveBeenCalledTimes(2)
  })

  it('keeps visible rows when the owner read after invalidation fails, and permits retry', async () => {
    const source = { sourceRef: 'chat-ref', kind: 'group_chat' as const, displayName: '群聊', activeAtMillis: 1, unreadCount: 3, isPinned: false }
    const loadPage = vi.fn().mockRejectedValueOnce(new Error('offline')).mockResolvedValue({ directory: 'root', items: [{ ...source, isPinned: true }], hasMore: false })
    const store = new ArkmeChatDirectoryStore({ loadPage })
    store.publish([source])
    store.invalidateRoot()
    await expect(store.refreshRoot({ force: true })).rejects.toThrow('offline')
    expect(store.getSnapshot()).toMatchObject({ sources: [source], isRefreshing: false })
    await store.refreshRoot({ force: true })
    expect(store.getSnapshot().sources[0]?.isPinned).toBe(true)
  })

  it('keeps the current loading state when callers joined an invalidated read', async () => {
    const page = { directory: 'root' as const, items: [], hasMore: false }
    let releaseOld!: (value: typeof page) => void
    let releaseCurrent!: (value: typeof page) => void
    const loadPage = vi.fn()
      .mockImplementationOnce(async () => await new Promise(resolve => { releaseOld = resolve }))
      .mockImplementationOnce(async () => await new Promise(resolve => { releaseCurrent = resolve }))
    const store = new ArkmeChatDirectoryStore({ loadPage })
    const oldRead = store.refreshRoot()
    const joinedRead = store.refreshRoot()
    store.invalidateRoot()
    const currentRead = store.refreshRoot({ force: true })
    releaseOld(page)
    await Promise.all([oldRead, joinedRead])
    expect(store.getSnapshot().isRefreshing).toBe(true)
    releaseCurrent(page)
    await currentRead
    expect(store.getSnapshot().isRefreshing).toBe(false)
  })

  it.each(['policy-notice', 'account-change'] as const)('stops obsolete pagination after %s', async trigger => {
    let releaseOld!: (value: unknown) => void
    const loadPage = vi.fn()
      .mockImplementationOnce(async () => await new Promise(resolve => { releaseOld = resolve }))
      .mockResolvedValue({ directory: 'root', items: [], hasMore: false })
    const store = new ArkmeChatDirectoryStore({ loadPage })
    store.activateAccount('test:42')
    const oldRead = store.refreshRoot()
    if (trigger === 'policy-notice') store.invalidateRoot()
    else store.activateAccount('test:43')
    await store.refreshRoot({ force: true })
    releaseOld({ directory: 'root', items: [], hasMore: true, nextCursor: 'old-account-cursor' })
    await oldRead
    expect(loadPage).toHaveBeenCalledTimes(2)
  })

  it('can exclude muted conversations from an unread total', () => {
    const store = new ArkmeChatDirectoryStore()
    store.publish([{
      sourceRef: 'private-chat-1', kind: 'private_chat', displayName: '联系人',
      activeAtMillis: 2, unreadCount: 4,
    }, {
      sourceRef: 'muted-group-1', kind: 'group_chat', displayName: '免打扰群',
      activeAtMillis: 1, unreadCount: 120, isMuted: true,
    }])

    expect(store.totalUnreadCount()).toBe(124)
    expect(store.totalUnreadCount({ excludeMuted: true })).toBe(4)
    store.hydrateVisibility(store.getSnapshot().sources.map(source => ({ entryKind: 'source', entryRef: source.sourceRef, hidden: false })))
    expect(store.totalBadgeUnreadCount()).toBe(4)
  })

  it('keeps stable server order for unread-only updates and equal activity times', () => {
    const store = new ArkmeChatDirectoryStore()
    const first = {
      sourceRef: 'source-1', kind: 'private_chat' as const, displayName: '第一',
      activeAtMillis: 10, unreadCount: 1,
    }
    const second = { ...first, sourceRef: 'source-2', displayName: '第二', unreadCount: 0 }
    store.publish([first, second])

    store.updateReadAck('source-1', 'chat:source-1', 10, 0)
    store.upsert({ ...second, unreadCount: 2 })
    expect(store.getSnapshot().sources.map(item => item.sourceRef)).toEqual(['source-1', 'source-2'])
    expect(store.getSnapshot().sources[1]?.unreadCount).toBe(2)

    store.upsert({ ...second, activeAtMillis: 11 })
    expect(store.getSnapshot().sources.map(item => item.sourceRef)).toEqual(['source-2', 'source-1'])
  })

  it('single-flights a paginated refresh and reuses its last-success TTL cache', async () => {
    const loadPage = vi.fn(async (cursor?: string) => cursor === undefined
      ? {
          directory: 'root' as const,
          items: [{ sourceRef: 'source-1', kind: 'private_chat' as const, displayName: '第一', activeAtMillis: 2, unreadCount: 0 }],
          hasMore: true,
          nextCursor: 'next',
        }
      : {
          directory: 'root' as const,
          items: [{ sourceRef: 'source-2', kind: 'group_chat' as const, displayName: '第二', activeAtMillis: 1, unreadCount: 0 }],
          hasMore: false,
        })
    const store = new ArkmeChatDirectoryStore({ loadPage, maxAgeMs: 60_000 })

    const [first, concurrent] = await Promise.all([store.refreshRoot(), store.refreshRoot()])
    expect(loadPage).toHaveBeenCalledTimes(2)
    expect(first.map(item => item.sourceRef)).toEqual(['source-1', 'source-2'])
    expect(concurrent).toEqual(first)

    await expect(store.refreshRoot()).resolves.toEqual(first)
    expect(loadPage).toHaveBeenCalledTimes(2)
    await store.refreshRoot({ force: true })
    expect(loadPage).toHaveBeenCalledTimes(4)
  })

  it('deduplicates rotated capability refs for the same stable chat across directory pages', async () => {
    const loadPage = vi.fn(async (cursor?: string) => cursor === undefined
      ? {
          directory: 'root' as const,
          items: [{
            sourceRef: 'source-current', sourceKey: 'chat:stable', kind: 'group_chat' as const,
            displayName: '项目群', activeAtMillis: 2, unreadCount: 0,
          }],
          hasMore: true,
          nextCursor: 'next',
        }
      : {
          directory: 'root' as const,
          items: [{
            sourceRef: 'source-stale', sourceKey: 'chat:stable', kind: 'group_chat' as const,
            displayName: '项目群', activeAtMillis: 1, unreadCount: 0,
          }],
          hasMore: false,
        })
    const store = new ArkmeChatDirectoryStore({ loadPage })

    await expect(store.refreshRoot()).resolves.toMatchObject([{ sourceRef: 'source-current' }])
    expect(store.getSnapshot().sources).toHaveLength(1)
  })

  it('loads the root directory in 20-item pages while continuing through the server cursor', async () => {
    callArkmeMock.mockReset()
      .mockResolvedValueOnce({
        directory: 'root',
        items: [{ sourceRef: 'source-1', kind: 'private_chat', displayName: '第一', activeAtMillis: 2, unreadCount: 0 }],
        hasMore: true,
        nextCursor: 'next-page',
      })
      .mockResolvedValueOnce({
        directory: 'root',
        items: [{ sourceRef: 'source-2', kind: 'group_chat', displayName: '第二', activeAtMillis: 1, unreadCount: 0 }],
        hasMore: false,
      })
    const store = new ArkmeChatDirectoryStore()

    await expect(store.refreshRoot({ force: true })).resolves.toHaveLength(2)
    expect(callArkmeMock).toHaveBeenNthCalledWith(1, 'sources.list', {
      directory: 'root', limit: 20, localFirst: true, refresh: true,
    })
    expect(callArkmeMock).toHaveBeenNthCalledWith(2, 'sources.list', {
      directory: 'root', limit: 20, localFirst: true, cursor: 'next-page', refresh: true,
    })
  })

  it('publishes refresh state while a directory request is in flight', async () => {
    const page = {
      directory: 'root' as const,
      items: [{ sourceRef: 'source-1', kind: 'private_chat' as const, displayName: '第一', activeAtMillis: 1, unreadCount: 0 }],
      hasMore: false,
    }
    let resolvePage!: (page: typeof page) => void
    const store = new ArkmeChatDirectoryStore({
      loadPage: async () => await new Promise<typeof page>(resolve => { resolvePage = resolve }),
    })

    const pending = store.refreshRoot()
    expect(store.getSnapshot()).toMatchObject({ baselineReady: false, isRefreshing: true, sources: [] })

    resolvePage(page)
    await pending
    expect(store.getSnapshot()).toMatchObject({ baselineReady: true, isRefreshing: false, sources: page.items })
  })

  it('keeps the directory snapshot stable when a silent refresh only advances avatar computation time', async () => {
    const source = {
      sourceRef: 'group-1', sourceKey: 'chat:group-1', kind: 'group_chat' as const, displayName: '项目群',
      activeAtMillis: 10, unreadCount: 0,
      groupAvatar: {
        memberCount: 1, strategy: 'owner_recent_speakers_v1', computedAtMillis: 1,
        slots: [{ avatarRef: 'avatar-a' }],
      },
    }
    const store = new ArkmeChatDirectoryStore({
      loadPage: async () => ({
        directory: 'root', items: [{
          ...source,
          groupAvatar: { ...source.groupAvatar, computedAtMillis: 2 },
        }], hasMore: false,
      }),
    })
    store.publish([source])
    const before = store.getSnapshot()
    const listener = vi.fn()
    store.subscribe(listener)

    await store.refreshRoot({ force: true, silent: true })

    expect(store.getSnapshot()).toBe(before)
    expect(store.getSnapshot().sources[0]).toBe(source)
    expect(listener).not.toHaveBeenCalled()
  })

  it('publishes one silent-refresh revision and preserves unchanged row identities for real directory changes', async () => {
    const unchanged = {
      sourceRef: 'private-1', sourceKey: 'chat:private-1', kind: 'private_chat' as const, displayName: '联系人',
      activeAtMillis: 20, unreadCount: 0, avatarRef: 'avatar-a',
    }
    const changed = {
      sourceRef: 'group-1', sourceKey: 'chat:group-1', kind: 'group_chat' as const, displayName: '旧群名',
      activeAtMillis: 10, unreadCount: 0,
    }
    const store = new ArkmeChatDirectoryStore({
      loadPage: async () => ({
        directory: 'root', items: [unchanged, { ...changed, displayName: '新群名' }], hasMore: false,
      }),
    })
    store.publish([unchanged, changed])
    const before = store.getSnapshot()
    const listener = vi.fn()
    store.subscribe(listener)

    await store.refreshRoot({ force: true, silent: true })

    const after = store.getSnapshot()
    expect(after.revision).toBe(before.revision + 1)
    expect(after.isRefreshing).toBe(false)
    expect(after.sources[0]).toBe(before.sources[0])
    expect(after.sources[1]).not.toBe(before.sources[1])
    expect(after.sources[1]?.displayName).toBe('新群名')
    expect(listener).toHaveBeenCalledOnce()
  })

  it('compares ordered avatarRefs and structured groupAvatar as separate projections', async () => {
    const source = {
      sourceRef: 'group-1', sourceKey: 'chat:group-1', kind: 'group_chat' as const, displayName: '项目群',
      activeAtMillis: 10, unreadCount: 0, avatarRefs: ['legacy-a'],
      groupAvatar: {
        memberCount: 1, strategy: 'owner_recent_speakers_v1', computedAtMillis: 1,
        slots: [{ avatarRef: 'avatar-a', fallback: { kind: 'default' as const } }],
      },
    }
    let incoming = { ...source, avatarRefs: ['legacy-b'] }
    const store = new ArkmeChatDirectoryStore({
      loadPage: async () => ({ directory: 'root', items: [incoming], hasMore: false }),
    })
    store.publish([source])
    const initialRevision = store.getSnapshot().revision

    await store.refreshRoot({ force: true, silent: true })
    expect(store.getSnapshot().revision).toBe(initialRevision + 1)
    expect(store.getSnapshot().sources[0]?.avatarRefs).toEqual(['legacy-b'])

    incoming = {
      ...incoming,
      groupAvatar: {
        ...source.groupAvatar,
        computedAtMillis: 2,
        slots: [{ avatarRef: 'avatar-b', fallback: { kind: 'default' as const } }],
      },
    }
    await store.refreshRoot({ force: true, silent: true })
    expect(store.getSnapshot().revision).toBe(initialRevision + 2)
    expect(store.getSnapshot().sources[0]?.groupAvatar?.slots[0]?.avatarRef).toBe('avatar-b')

    incoming = {
      ...incoming,
      groupAvatar: {
        ...incoming.groupAvatar,
        computedAtMillis: 3,
        slots: [{ avatarRef: 'avatar-b', fallback: { kind: 'phone_default' as const, colorIndex: 3, label: 'B' } }],
      },
    }
    await store.refreshRoot({ force: true, silent: true })
    expect(store.getSnapshot().revision).toBe(initialRevision + 3)
    expect(store.getSnapshot().sources[0]?.groupAvatar?.slots[0]?.fallback).toEqual({
      kind: 'phone_default', colorIndex: 3, label: 'B',
    })
  })

  it('retains private and group avatars for newer or equal sessions-delta updates until a full baseline removes them', () => {
    const store = new ArkmeChatDirectoryStore()
    const privateSource = {
      sourceRef: 'private-ref-1', sourceKey: 'chat:private-1', kind: 'private_chat' as const,
      displayName: '联系人', avatarRef: 'private-avatar', activeAtMillis: 10,
      unreadCount: 2, badgeUnreadCount: 0, notificationAllowed: false, isMuted: true,
      latestSequence: 10,
    }
    const groupSource = {
      sourceRef: 'group-ref-1', sourceKey: 'chat:group-1', kind: 'group_chat' as const,
      displayName: '项目群', avatarRefs: ['group-avatar-a', 'group-avatar-b'], activeAtMillis: 9,
      unreadCount: 1, badgeUnreadCount: 1, notificationAllowed: true, isMuted: false,
      latestSequence: 10,
      groupAvatar: {
        memberCount: 2, strategy: 'owner_recent_speakers_v1', computedAtMillis: 1,
        slots: [{ avatarRef: 'group-avatar-a' }, { avatarRef: 'group-avatar-b' }],
      },
    }
    store.publish([privateSource, groupSource])

    store.upsert({
      sourceRef: 'private-ref-2', sourceKey: 'chat:private-1', kind: 'private_chat',
      displayName: '联系人', latestPreview: '较新的私聊消息', activeAtMillis: 12,
      avatarRef: '   ',
      unreadCount: 3, badgeUnreadCount: 0, notificationAllowed: false, isMuted: true,
      latestSequence: 11,
    })
    store.upsert({
      sourceRef: 'group-ref-2', sourceKey: 'chat:group-1', kind: 'group_chat',
      displayName: '项目群', latestPreview: '相等序列的群消息', activeAtMillis: 11,
      avatarRefs: [],
      unreadCount: 2, badgeUnreadCount: 2, notificationAllowed: true, isMuted: false,
      latestSequence: 10,
      groupAvatar: {
        memberCount: 2, strategy: 'owner_recent_speakers_v1', computedAtMillis: 2, slots: [],
      },
    })

    const privateDelta = store.getSnapshot().sources.find(source => source.sourceKey === 'chat:private-1')
    const groupDelta = store.getSnapshot().sources.find(source => source.sourceKey === 'chat:group-1')
    expect(privateDelta).toMatchObject({
      sourceRef: 'private-ref-2', avatarRef: 'private-avatar', unreadCount: 3,
      badgeUnreadCount: 0, notificationAllowed: false, isMuted: true, latestSequence: 11,
    })
    expect(groupDelta).toMatchObject({
      sourceRef: 'group-ref-2', avatarRefs: ['group-avatar-a', 'group-avatar-b'],
      groupAvatar: groupSource.groupAvatar, unreadCount: 2, badgeUnreadCount: 2,
      notificationAllowed: true, isMuted: false, latestSequence: 10,
    })

    store.upsert({
      sourceRef: 'group-ref-3', sourceKey: 'chat:group-1', kind: 'group_chat',
      displayName: '项目群', latestPreview: '较新的群消息', activeAtMillis: 13,
      avatarRefs: [],
      unreadCount: 3, badgeUnreadCount: 3, notificationAllowed: true, isMuted: false,
      latestSequence: 11,
      groupAvatar: {
        memberCount: 2, strategy: 'owner_recent_speakers_v1', computedAtMillis: 3, slots: [],
      },
    })

    expect(store.getSnapshot().sources.find(source => source.sourceKey === 'chat:group-1')).toMatchObject({
      sourceRef: 'group-ref-3', avatarRefs: ['group-avatar-a', 'group-avatar-b'],
      groupAvatar: groupSource.groupAvatar, unreadCount: 3, badgeUnreadCount: 3,
      latestSequence: 11,
    })

    store.publish([{
      sourceRef: 'private-baseline-3', sourceKey: 'chat:private-1', kind: 'private_chat',
      displayName: '联系人', activeAtMillis: 12, unreadCount: 3,
      badgeUnreadCount: 0, notificationAllowed: false, isMuted: true, latestSequence: 11,
    }, {
      sourceRef: 'group-baseline-3', sourceKey: 'chat:group-1', kind: 'group_chat',
      displayName: '项目群', activeAtMillis: 11, unreadCount: 2,
      badgeUnreadCount: 2, notificationAllowed: true, isMuted: false, latestSequence: 10,
    }])

    const privateBaseline = store.getSnapshot().sources.find(source => source.sourceKey === 'chat:private-1')
    const groupBaseline = store.getSnapshot().sources.find(source => source.sourceKey === 'chat:group-1')
    expect(privateBaseline).not.toHaveProperty('avatarRef')
    expect(groupBaseline).not.toHaveProperty('avatarRefs')
    expect(groupBaseline).not.toHaveProperty('groupAvatar')
  })

  it('keeps the last good directory usable after a silent refresh failure and allows retry', async () => {
    const source = {
      sourceRef: 'source-1', kind: 'private_chat' as const, displayName: '联系人',
      activeAtMillis: 1, unreadCount: 0,
    }
    const loadPage = vi.fn()
      .mockRejectedValueOnce(new Error('offline'))
      .mockResolvedValueOnce({ directory: 'root', items: [{ ...source, displayName: '新联系人' }], hasMore: false })
    const store = new ArkmeChatDirectoryStore({ loadPage })
    store.publish([source])
    const before = store.getSnapshot()
    const listener = vi.fn()
    store.subscribe(listener)

    await expect(store.refreshRoot({ force: true, silent: true })).rejects.toThrow('offline')
    expect(store.getSnapshot()).toBe(before)
    expect(store.getSnapshot().isRefreshing).toBe(false)
    expect(listener).not.toHaveBeenCalled()

    await expect(store.refreshRoot({ force: true, silent: true })).resolves.toMatchObject([{ displayName: '新联系人' }])
    expect(loadPage).toHaveBeenCalledTimes(2)
    expect(store.getSnapshot().sources[0]?.displayName).toBe('新联系人')
  })

  it('shows user-requested refresh feedback when it joins a silent refresh already in flight', async () => {
    const page = {
      directory: 'root' as const,
      items: [{
        sourceRef: 'source-1', kind: 'private_chat' as const, displayName: '联系人',
        activeAtMillis: 1, unreadCount: 0,
      }],
      hasMore: false,
    }
    let resolvePage!: (value: typeof page) => void
    const store = new ArkmeChatDirectoryStore({
      loadPage: async () => await new Promise<typeof page>(resolve => { resolvePage = resolve }),
    })
    store.publish(page.items)

    const background = store.refreshRoot({ force: true, silent: true })
    expect(store.getSnapshot().isRefreshing).toBe(false)
    const userRefresh = store.refreshRoot({ force: true })
    expect(store.getSnapshot().isRefreshing).toBe(true)

    resolvePage(page)
    await Promise.all([background, userRefresh])
    expect(store.getSnapshot().isRefreshing).toBe(false)
  })

  it('holds realtime mutations until the authoritative directory baseline is available', () => {
    const store = new ArkmeChatDirectoryStore()
    const listener = vi.fn()
    store.subscribe(listener)
    const baseline = {
      sourceRef: 'source-1', kind: 'private_chat' as const, displayName: '原会话',
      activeAtMillis: 10, unreadCount: 2,
    }
    const realtime = {
      sourceRef: 'source-2', kind: 'private_chat' as const, displayName: '新消息会话',
      activeAtMillis: 20, unreadCount: 1,
    }
    const latestRealtime = { ...realtime, activeAtMillis: 21, unreadCount: 2 }

    store.upsert(realtime)
    expect(store.unreadCount('source-2')).toBe(1)
    store.upsert(latestRealtime)
    expect(store.unreadCount('source-2')).toBe(2)
    store.updateReadAck('source-1', 'chat:source-1', 10, 0)
    expect(store.getSnapshot()).toEqual({ revision: 0, sources: [], baselineReady: false, isRefreshing: false })
    expect(listener).not.toHaveBeenCalled()

    store.publish([baseline])
    expect(store.getSnapshot()).toEqual({
      revision: 1,
      sources: [{
        ...latestRealtime,
        badgeUnreadCount: 2,
        notificationAllowed: true,
        isMuted: false,
      }, {
        ...baseline,
        readSequence: 10,
        latestSequence: 10,
        unreadCount: 0,
        badgeUnreadCount: 0,
        notificationAllowed: true,
        isMuted: false,
      }],
      baselineReady: true,
      isRefreshing: false,
    })
    expect(listener).toHaveBeenCalledOnce()
  })

  it('updates mention kind independently of the last message and count', () => {
    const store = new ArkmeChatDirectoryStore()
    const source = { sourceRef: 'g', kind: 'group_chat' as const, displayName: '群',
      activeAtMillis: 10, unreadCount: 2, hasUnreadMention: true, latestSequence: 8 }
    store.publish([{ ...source, unreadMentionKind: 'direct' }])
    store.updateReadAck('g', undefined, 7, 1, 8, { hasUnreadMention: true, unreadMentionKind: 'all' })
    expect(store.getSnapshot().sources[0]?.unreadMentionKind).toBe('all')
    store.markReadOptimistic(store.getSnapshot().sources[0]!, undefined, 8)
    expect(store.getSnapshot().sources[0]?.hasUnreadMention).toBe(false)
    store.rejectOptimisticRead('g', undefined, 8)
    expect(store.getSnapshot().sources[0]?.unreadMentionKind).toBe('all')
    store.upsert({ ...source, readSequence: 7, unreadCount: 1 })
    expect(store.getSnapshot().sources[0]?.unreadMentionKind).toBeUndefined()
  })

  it('keeps read acknowledgements authoritative over stale realtime projections', () => {
    const store = new ArkmeChatDirectoryStore()
    const source = {
      sourceRef: 'source-1', kind: 'group_chat' as const, displayName: '项目群',
      activeAtMillis: 10, unreadCount: 2, hasUnreadMention: true, latestSequence: 8,
    }
    store.publish([source])

    store.updateReadAck('source-1', 'chat:group-1', 8, 0)
    expect(store.getSnapshot().sources[0]).toMatchObject({ unreadCount: 0, hasUnreadMention: false, latestSequence: 8 })
    expect(store.totalUnreadCount()).toBe(0)

    store.upsert({ ...source, unreadCount: 2, activeAtMillis: 11, latestSequence: 8 }, 'chat:group-1')
    expect(store.getSnapshot().sources[0]).toMatchObject({ unreadCount: 0, hasUnreadMention: false, latestSequence: 8 })
    expect(store.totalUnreadCount()).toBe(0)
  })

  it('preserves unread mention flags when realtime projections omit the backend flag', () => {
    const store = new ArkmeChatDirectoryStore()
    const mentioned = {
      sourceRef: 'source-1', sourceKey: 'chat:group-1', kind: 'group_chat' as const, displayName: '项目群',
      activeAtMillis: 10, unreadCount: 1, hasUnreadMention: true, latestSequence: 8,
    }
    store.publish([mentioned])

    store.upsert({
      sourceRef: 'source-1', sourceKey: 'chat:group-1', kind: 'group_chat' as const, displayName: '项目群',
      activeAtMillis: 11, unreadCount: 1, latestSequence: 9,
    }, 'chat:group-1')

    expect(store.getSnapshot().sources[0]).toMatchObject({ unreadCount: 1, hasUnreadMention: true, latestSequence: 9 })
  })

  it('clears an old unread mention flag when a newer projection explicitly says false', () => {
    const store = new ArkmeChatDirectoryStore()
    store.publish([{
      sourceRef: 'source-1', sourceKey: 'chat:group-1', kind: 'group_chat', displayName: '项目群',
      activeAtMillis: 10, unreadCount: 2, hasUnreadMention: true, latestSequence: 8,
    }])

    store.upsert({
      sourceRef: 'source-1', sourceKey: 'chat:group-1', kind: 'group_chat', displayName: '项目群',
      activeAtMillis: 11, unreadCount: 1, hasUnreadMention: false, latestSequence: 9,
    }, 'chat:group-1')

    expect(store.getSnapshot().sources[0]).toMatchObject({ unreadCount: 1, hasUnreadMention: false, latestSequence: 9 })
  })

  it('keeps the read watermark when a renamed projection changes sourceRef', () => {
    const store = new ArkmeChatDirectoryStore()
    const source = {
      sourceRef: 'source-old-name', kind: 'group_chat' as const, displayName: '旧群名',
      activeAtMillis: 10, unreadCount: 2, latestSequence: 8,
    }
    store.publish([source])
    store.updateReadAck('source-old-name', 'chat:group-1', 8, 0)

    store.upsert({
      ...source,
      sourceRef: 'source-new-name',
      displayName: '新群名',
      activeAtMillis: 11,
      unreadCount: 2,
      latestSequence: 8,
    }, 'chat:group-1')

    expect(store.getSnapshot().sources).toHaveLength(1)
    expect(store.getSnapshot().sources[0]).toMatchObject({
      sourceRef: 'source-new-name',
      displayName: '新群名',
      unreadCount: 0,
      latestSequence: 8,
    })
    expect(store.unreadCount('source-old-name')).toBe(0)
    expect(store.unreadCount('source-new-name')).toBe(0)
  })

  it('keeps the read watermark when a refreshed source list changes sourceRef after rename', () => {
    const store = new ArkmeChatDirectoryStore()
    const source = {
      sourceRef: 'source-old-name', sourceKey: 'chat:group-1', kind: 'group_chat' as const, displayName: '旧群名',
      activeAtMillis: 10, unreadCount: 2, latestSequence: 8,
    }
    store.publish([source])
    store.updateReadAck('source-old-name', undefined, 8, 0)

    store.publish([{
      ...source,
      sourceRef: 'source-new-name',
      displayName: '新群名',
      activeAtMillis: 11,
      unreadCount: 2,
      latestSequence: 8,
    }])

    expect(store.getSnapshot().sources).toHaveLength(1)
    expect(store.getSnapshot().sources[0]).toMatchObject({
      sourceRef: 'source-new-name',
      sourceKey: 'chat:group-1',
      displayName: '新群名',
      unreadCount: 0,
      latestSequence: 8,
    })
    expect(store.totalUnreadCount()).toBe(0)
  })

  it('allows unread badges to return when a realtime projection moves beyond the read watermark', () => {
    const store = new ArkmeChatDirectoryStore()
    const source = {
      sourceRef: 'source-1', kind: 'private_chat' as const, displayName: '联系人',
      activeAtMillis: 10, unreadCount: 2, latestSequence: 8,
    }
    store.publish([source])
    store.updateReadAck('source-1', 'chat:private-1', 8, 0)

    store.upsert({ ...source, latestPreview: '新消息', activeAtMillis: 12, unreadCount: 1, latestSequence: 9 }, 'chat:private-1')
    expect(store.getSnapshot().sources[0]).toMatchObject({ latestPreview: '新消息', unreadCount: 1, latestSequence: 9 })
    expect(store.totalUnreadCount()).toBe(1)
  })

  it('clears unread badges immediately for an optimistic read intent and confirms it with the server ack', () => {
    const store = new ArkmeChatDirectoryStore()
    const source = {
      sourceRef: 'source-1', sourceKey: 'chat:private-1', kind: 'private_chat' as const, displayName: '联系人',
      activeAtMillis: 10, unreadCount: 2, latestSequence: 8,
    }
    store.publish([source])

    expect(store.markReadOptimistic(source, 'chat:private-1', 8)).toBe(true)
    expect(store.getSnapshot().sources[0]).toMatchObject({ unreadCount: 0, latestSequence: 8 })
    expect(store.totalUnreadCount()).toBe(0)
    expect(store.hasOptimisticRead('source-1', 'chat:private-1', 8)).toBe(true)

    store.updateReadAck('source-1', 'chat:private-1', 8, 0)
    expect(store.hasOptimisticRead('source-1', 'chat:private-1', 8)).toBe(false)
    expect(store.getSnapshot().sources[0]).toMatchObject({ unreadCount: 0, latestSequence: 8 })
  })

  it('clears unread badges immediately even before the root directory baseline is published', () => {
    const store = new ArkmeChatDirectoryStore()
    const cachedSource = {
      sourceRef: 'cached-source-1', sourceKey: 'chat:cached-private-1', kind: 'private_chat' as const, displayName: '缓存联系人',
      activeAtMillis: 20, unreadCount: 3, latestSequence: 12,
    }
    const otherCachedSource = {
      sourceRef: 'cached-source-2', sourceKey: 'chat:cached-private-2', kind: 'private_chat' as const, displayName: '另一个缓存联系人',
      activeAtMillis: 19, unreadCount: 4, latestSequence: 10,
    }

    expect(store.markReadOptimistic(cachedSource, 'chat:cached-private-1', 12, [cachedSource, otherCachedSource])).toBe(true)
    expect(store.getSnapshot().sources).toHaveLength(2)
    expect(store.getSnapshot().sources[0]).toMatchObject({
      sourceRef: 'cached-source-1',
      unreadCount: 0,
      latestSequence: 12,
    })
    expect(store.getSnapshot().sources[1]).toMatchObject({
      sourceRef: 'cached-source-2',
      unreadCount: 4,
      latestSequence: 10,
    })
    expect(store.totalUnreadCount()).toBe(4)

    store.publish([{ ...cachedSource, unreadCount: 3 }, otherCachedSource])
    expect(store.getSnapshot().sources[0]).toMatchObject({ unreadCount: 0, latestSequence: 12 })
    expect(store.getSnapshot().sources[1]).toMatchObject({ unreadCount: 4, latestSequence: 10 })
  })

  it('applies server ack unread count when confirmation arrives before the root baseline', () => {
    const store = new ArkmeChatDirectoryStore()
    const cachedSource = {
      sourceRef: 'cached-source-1', sourceKey: 'chat:cached-private-1', kind: 'private_chat' as const, displayName: '缓存联系人',
      activeAtMillis: 20, unreadCount: 3, latestSequence: 12,
    }

    store.markReadOptimistic(cachedSource, 'chat:cached-private-1', 12, [cachedSource])
    store.updateReadAck('cached-source-1', 'chat:cached-private-1', 12, 1)

    expect(store.hasOptimisticRead('cached-source-1', 'chat:cached-private-1', 12)).toBe(false)
    expect(store.getSnapshot().sources[0]).toMatchObject({ unreadCount: 1, latestSequence: 12 })
    expect(store.totalUnreadCount()).toBe(1)

    store.publish([{ ...cachedSource, unreadCount: 3 }])
    expect(store.getSnapshot().sources[0]).toMatchObject({ unreadCount: 1, latestSequence: 12 })
  })

  it('keeps stale projections from reviving an optimistically cleared unread badge', () => {
    const store = new ArkmeChatDirectoryStore()
    const source = {
      sourceRef: 'source-1', sourceKey: 'chat:private-1', kind: 'private_chat' as const, displayName: '联系人',
      activeAtMillis: 10, unreadCount: 2, latestSequence: 8,
    }
    store.publish([source])
    store.markReadOptimistic(source, 'chat:private-1', 8)

    store.upsert({ ...source, activeAtMillis: 11, unreadCount: 2, latestSequence: 8 })
    expect(store.getSnapshot().sources[0]).toMatchObject({ unreadCount: 0, latestSequence: 8 })
    expect(store.totalUnreadCount()).toBe(0)
  })

  it('lets newer realtime projections show unread even while an older optimistic read is pending', () => {
    const store = new ArkmeChatDirectoryStore()
    const source = {
      sourceRef: 'source-1', sourceKey: 'chat:private-1', kind: 'private_chat' as const, displayName: '联系人',
      activeAtMillis: 10, unreadCount: 2, latestSequence: 8,
    }
    store.publish([source])
    store.markReadOptimistic(source, 'chat:private-1', 8)

    store.upsert({ ...source, latestPreview: '新消息', activeAtMillis: 12, unreadCount: 1, latestSequence: 9 })
    expect(store.getSnapshot().sources[0]).toMatchObject({ latestPreview: '新消息', unreadCount: 1, latestSequence: 9 })
    expect(store.totalUnreadCount()).toBe(1)
  })

  it('removes only the optimistic watermark when the mark-read request fails before confirmation', () => {
    const store = new ArkmeChatDirectoryStore()
    const source = {
      sourceRef: 'source-1', sourceKey: 'chat:private-1', kind: 'private_chat' as const, displayName: '联系人',
      activeAtMillis: 10, unreadCount: 2, latestSequence: 8,
    }
    store.publish([source])
    store.markReadOptimistic(source, 'chat:private-1', 8)

    expect(store.rejectOptimisticRead('source-1', 'chat:private-1', 8)).toBe(true)
    expect(store.getSnapshot().sources[0]).toMatchObject({ unreadCount: 2, latestSequence: 8 })
    expect(store.totalUnreadCount()).toBe(2)
  })

  it('does not restore stale source fields when rejecting an optimistic read after a newer projection arrived', () => {
    const store = new ArkmeChatDirectoryStore()
    const source = {
      sourceRef: 'source-1', sourceKey: 'chat:private-1', kind: 'private_chat' as const, displayName: '联系人',
      latestPreview: '旧消息', activeAtMillis: 10, unreadCount: 2, latestSequence: 8,
    }
    store.publish([source])
    store.markReadOptimistic(source, 'chat:private-1', 8)
    store.upsert({ ...source, latestPreview: '当前投影', activeAtMillis: 11, unreadCount: 2, latestSequence: 8 })

    expect(store.rejectOptimisticRead('source-1', 'chat:private-1', 8)).toBe(true)
    expect(store.getSnapshot().sources[0]).toMatchObject({
      latestPreview: '当前投影',
      activeAtMillis: 11,
      unreadCount: 2,
      latestSequence: 8,
    })
  })

  it('does not let lower-sequence projections clear newer unread state', () => {
    const store = new ArkmeChatDirectoryStore()
    const source = {
      sourceRef: 'source-1', kind: 'private_chat' as const, displayName: '联系人',
      activeAtMillis: 10, unreadCount: 2, latestSequence: 8,
    }
    store.publish([source])
    store.updateReadAck('source-1', 'chat:private-1', 8, 0)
    store.upsert({ ...source, latestPreview: '新消息', activeAtMillis: 12, unreadCount: 1, latestSequence: 9 }, 'chat:private-1')

    store.upsert({
      ...source,
      latestPreview: '旧消息', activeAtMillis: 13, unreadCount: 0,
      badgeUnreadCount: 0, notificationAllowed: true, latestSequence: 8,
    }, 'chat:private-1')
    expect(store.getSnapshot().sources[0]).toMatchObject({
      activeAtMillis: 12,
      latestPreview: '新消息',
      unreadCount: 1,
      badgeUnreadCount: 1,
      notificationAllowed: true,
      latestSequence: 9,
    })
    expect(store.totalUnreadCount()).toBe(1)
  })

  it('drops pending realtime mutations and stale refresh results when the account changes', async () => {
    let resolveFirst: ((value: {
      directory: 'root'; items: Array<{
        sourceRef: string; kind: 'private_chat'; displayName: string; activeAtMillis: number; unreadCount: number
      }>; hasMore: false
    }) => void) | undefined
    const firstPage = new Promise<{
      directory: 'root'; items: Array<{
        sourceRef: string; kind: 'private_chat'; displayName: string; activeAtMillis: number; unreadCount: number
      }>; hasMore: false
    }>(resolve => { resolveFirst = resolve })
    const loadPage = vi.fn(async () => await firstPage)
    const store = new ArkmeChatDirectoryStore({ loadPage })
    store.activateAccount(1001)
    store.upsert({
      sourceRef: 'account-a-realtime', kind: 'private_chat', displayName: '账号 A', activeAtMillis: 2, unreadCount: 1,
    })
    const staleRefresh = store.refreshRoot()

    store.activateAccount(2002)
    resolveFirst?.({
      directory: 'root',
      items: [{ sourceRef: 'account-a-baseline', kind: 'private_chat', displayName: '账号 A', activeAtMillis: 1, unreadCount: 0 }],
      hasMore: false,
    })
    await staleRefresh

    expect(store.getSnapshot().sources).toEqual([])
    expect(store.unreadCount('account-a-realtime')).toBe(0)
  })

  it('publishes timeline deltas independently from directory snapshots', () => {
    const store = new ArkmeChatTimelineDeltaStore()
    store.publish([{ source: { sourceRef: 'source-1', sourceKey: 'chat:stable-1' }, items: [{
      itemUid: 'item-1', senderName: '联系人', isMe: false, sendAtMillis: 1,
      title: '', textContent: '新消息', status: 1, sequence: 9,
    }] }])
    expect(store.getSnapshot()).toMatchObject({ revision: 1 })
    expect(store.getSnapshot().itemsBySourceKey['chat:stable-1']?.[0]).toMatchObject({ itemUid: 'item-1', sequence: 9 })
  })

  it('keeps deleted timeline tombstones across stale deltas and clears them on recovery', () => {
    const store = new ArkmeChatTimelineDeltaStore()
    const item = {
      itemUid: 'item-1', timelineItemKey: 'opaque-item-1', senderName: '联系人', isMe: false,
      sendAtMillis: 1, title: '', textContent: '消息', status: 1, sequence: 9,
    }
    store.publish([{ source: { sourceRef: 'source-1', sourceKey: 'chat:stable-1' }, items: [item] }])
    store.applyTimelineChange({
      sourceKey: 'chat:stable-1', timelineItemKey: 'opaque-item-1', changeKind: 'deleted', changeVersion: 200, relationTerminal: false, throughSequence: 9,
    })
    expect(store.getSnapshotForSource('chat:stable-1')).toMatchObject({
      items: [], removedItemKeys: ['opaque-item-1'], invalidationRevision: 0,
    })

    store.publish([{ source: { sourceRef: 'source-1', sourceKey: 'chat:stable-1' }, items: [item] }])
    expect(store.getSnapshotForSource('chat:stable-1').items).toEqual([])
    expect(store.getSnapshotForSource('chat:stable-1').removedItemKeys).toEqual(['opaque-item-1'])

    store.applyTimelineChange({
      sourceKey: 'chat:stable-1', timelineItemKey: 'opaque-item-1', changeKind: 'recovered', changeVersion: 300, relationTerminal: false, throughSequence: 9,
    })
    expect(store.getSnapshotForSource('chat:stable-1').removedItemKeys).toEqual([])
    expect(store.getSnapshotForSource('chat:stable-1').invalidationRevision).toBe(1)
  })

  it('bounds per-conversation deletion tombstones while retaining the newest invalidations', () => {
    const store = new ArkmeChatTimelineDeltaStore()
    for (let index = 0; index < 520; index += 1) {
      store.applyTimelineChange({
        sourceKey: 'chat:stable-1', timelineItemKey: `opaque-item-${String(index)}`,
        changeKind: 'deleted', changeVersion: index + 1, relationTerminal: true, throughSequence: index + 1,
      })
    }
    const snapshot = store.getSnapshotForSource('chat:stable-1')
    expect(snapshot.removedItemKeys).toHaveLength(512)
    expect(snapshot.removedItemKeys.at(-1)).toBe('opaque-item-519')
    expect(snapshot.removedItemKeys).not.toContain('opaque-item-0')
  })

  it('ignores delayed and duplicate timeline changes without reviving withdrawn messages', () => {
    const store = new ArkmeChatTimelineDeltaStore()
    const change = {
      sourceKey: 'chat:stable-1', timelineItemKey: 'opaque-item-1', throughSequence: 9,
    }
    store.applyTimelineChange({ ...change, changeKind: 'deleted', changeVersion: 300, relationTerminal: true })
    const deleted = store.getSnapshotForSource('chat:stable-1')

    store.applyTimelineChange({ ...change, changeKind: 'deleted', changeVersion: 300, relationTerminal: true })
    expect(store.getSnapshotForSource('chat:stable-1')).toBe(deleted)

    store.applyTimelineChange({ ...change, changeKind: 'recovered', changeVersion: 299, relationTerminal: false })
    expect(store.getSnapshotForSource('chat:stable-1')).toBe(deleted)
    expect(store.getSnapshotForSource('chat:stable-1').removedItemKeys).toEqual(['opaque-item-1'])

    store.applyTimelineChange({ ...change, changeKind: 'recovered', changeVersion: 300, relationTerminal: false })
    expect(store.getSnapshotForSource('chat:stable-1')).toBe(deleted)
    expect(store.getSnapshotForSource('chat:stable-1').removedItemKeys).toEqual(['opaque-item-1'])

    store.applyTimelineChange({ ...change, changeKind: 'recovered', changeVersion: 301, relationTerminal: false })
    expect(store.getSnapshotForSource('chat:stable-1')).toBe(deleted)
    expect(store.getSnapshotForSource('chat:stable-1').removedItemKeys).toEqual(['opaque-item-1'])
  })

  it('keeps a source delta snapshot stable when only another conversation changes', () => {
    const store = new ArkmeChatTimelineDeltaStore()
    store.publish([{ source: { sourceRef: 'source-1', sourceKey: 'chat:stable-1' }, items: [{
      itemUid: 'item-1', senderName: '联系人', isMe: false, sendAtMillis: 1,
      title: '', textContent: '第一条', status: 1, sequence: 1,
    }] }])
    const selected = store.getSnapshotForSource('chat:stable-1')

    store.publish([{ source: { sourceRef: 'source-2', sourceKey: 'chat:stable-2' }, items: [{
      itemUid: 'item-2', senderName: '其他人', isMe: false, sendAtMillis: 2,
      title: '', textContent: '其他会话', status: 1, sequence: 2,
    }] }])

    expect(store.getSnapshotForSource('chat:stable-1')).toBe(selected)
    expect(store.getSnapshotForSource('chat:stable-2').items[0]).toMatchObject({ itemUid: 'item-2' })
  })

  it('clears timeline deltas when the authenticated account changes', () => {
    const store = new ArkmeChatTimelineDeltaStore()
    store.activateAccount(1001)
    store.publish([{ source: { sourceRef: 'source-a', sourceKey: 'chat:shared-key' }, items: [{
      itemUid: 'account-a-item', senderName: '账号 A', isMe: false, sendAtMillis: 1,
      title: '', textContent: '账号 A 的消息', status: 1, sequence: 9,
    }] }])

    store.activateAccount(2002)

    expect(store.getSnapshot()).toEqual({ revision: 2, itemsBySourceKey: {} })
  })

  it('treats the same numeric user id in different environments as different accounts', () => {
    const directory = new ArkmeChatDirectoryStore()
    const deltas = new ArkmeChatTimelineDeltaStore()
    directory.activateAccount('test:42')
    deltas.activateAccount('test:42')
    directory.publish([{
      sourceRef: 'source-test', sourceKey: 'chat:same', kind: 'private_chat', displayName: '测试环境',
      activeAtMillis: 1, unreadCount: 0,
    }])
    deltas.publish([{ source: { sourceRef: 'source-test', sourceKey: 'chat:same', latestSequence: 1 }, items: [{
      itemUid: 'item-test', senderName: '测试', isMe: false, sendAtMillis: 1,
      title: '', textContent: '测试环境', status: 1, sequence: 1,
    }] }])

    directory.activateAccount('prod:42')
    deltas.activateAccount('prod:42')

    expect(directory.getSnapshot().sources).toEqual([])
    expect(deltas.getSnapshotForSource('chat:same').items).toEqual([])
  })

  it('clears both aggregate and source-scoped delta snapshots explicitly', () => {
    const store = new ArkmeChatTimelineDeltaStore()
    store.publish([{ source: { sourceRef: 'source-a', sourceKey: 'chat:a', latestSequence: 1 }, items: [{
      itemUid: 'item-a', senderName: '账号 A', isMe: false, sendAtMillis: 1,
      title: '', textContent: '消息', status: 1, sequence: 1,
    }] }])

    store.publish([])

    expect(store.getSnapshot().itemsBySourceKey).toEqual({})
    expect(store.getSnapshotForSource('chat:a')).toMatchObject({ revision: 0, items: [] })
  })

  it('publishes revision-only interwoven invalidations without carrying realtime content', () => {
    const store = new ArkmeInterwovenInvalidationStore()
    const listener = vi.fn()
    store.subscribe(listener)

    store.invalidate()
    store.invalidate()

    expect(store.getSnapshot()).toEqual({ revision: 2 })
    expect(listener).toHaveBeenCalledTimes(2)
    expect(JSON.stringify(store.getSnapshot())).not.toContain('content')
  })

  it('scopes interwoven invalidation snapshots to the affected source', () => {
    const store = new ArkmeInterwovenInvalidationStore()
    store.activateAccount(1001)
    const selected = store.getSnapshotForSource('chat:selected')
    const other = store.getSnapshotForSource('chat:other')

    store.invalidate('chat:other')

    expect(store.getSnapshotForSource('chat:selected')).toBe(selected)
    expect(store.getSnapshotForSource('chat:other')).not.toBe(other)

    const beforeGlobal = store.getSnapshotForSource('chat:selected')
    store.invalidate()
    expect(store.getSnapshotForSource('chat:selected')).not.toBe(beforeGlobal)
  })

  it('never reuses a lower scoped revision after bounded source eviction', () => {
    const store = new ArkmeInterwovenInvalidationStore()
    store.activateAccount(1001)
    store.invalidate('chat:selected')
    const firstRevision = store.getSnapshotForSource('chat:selected').revision
    for (let index = 0; index < 300; index += 1) store.invalidate(`chat:other:${String(index)}`)

    store.invalidate('chat:selected')

    expect(store.getSnapshotForSource('chat:selected').revision).toBeGreaterThan(firstRevision)
  })
})

describe('Host incremental directory projection', () => {
  const projection = { revision: 1, phase: 'syncing' as const, cachedAtMillis: 1, visibility: [], bots: [] }
  const source = (id: number) => ({ sourceRef: `host-${id}`, sourceKey: `stable-${id}`, kind: 'private_chat' as const, displayName: `Row ${id}`, activeAtMillis: id, unreadCount: 0 })
  it('adds later pages and retains a live row when an older cache response arrives', () => {
    const store = new ArkmeChatDirectoryStore()
    store.activateAccount('test:1')
    store.applyHostPage({ directory: 'root', items: [source(2)], hasMore: true, projection: { ...projection, revision: 2 } })
    store.applyHostPage({ directory: 'root', items: [source(1)], hasMore: true, projection: { ...projection, visibility: [{ entryKind: 'source', entryRef: 'host-1', hidden: false }] } })
    store.applyHostPage({ directory: 'root', items: [source(3)], hasMore: false, projection: { ...projection, phase: 'complete', revision: 3 } })
    expect(store.getSnapshot().sources.map(item => item.sourceKey).sort()).toEqual(['stable-1', 'stable-2', 'stable-3'])
    expect(store.getSnapshot().projection?.phase).toBe('complete')
    expect(store.getSnapshot().projection?.visibility).toContainEqual({ entryKind: 'source', entryRef: 'host-1', hidden: false })
  })
})


it('clears an authoritative group-avatar deletion carried by a Host delta', () => {
  const store = new ArkmeChatDirectoryStore()
  const source: ArkmeSourceItem = { sourceRef: 'group', sourceKey: 'group-key', kind: 'group_chat', displayName: 'Group', activeAtMillis: 1, unreadCount: 0,
    avatarRefs: ['old'], groupAvatar: { memberCount: 1, strategy: 'members', computedAtMillis: 1, slots: [{ avatarRef: 'old' }] } }
  const projection = { revision: 1, phase: 'complete' as const, cachedAtMillis: 1, bots: [], visibility: [] }
  store.applyHostPage({ directory: 'root', items: [source], hasMore: false, projection })
  const { groupAvatar, ...removed } = source
  store.applyHostPage({ directory: 'root', items: [{ ...removed, avatarRefs: [] }], hasMore: false, projection: { ...projection, revision: 2 } })
  expect(store.getSnapshot().sources[0]?.groupAvatar).toBeUndefined()
  store.clear()
  expect(store.getSnapshot().projection).toBeUndefined()
})


it('does not resurrect a left group through a late snapshot or realtime delta', () => {
  const store = new ArkmeChatDirectoryStore()
  const source: ArkmeSourceItem = { sourceRef: 'left-group', sourceKey: 'group-key', kind: 'group_chat', displayName: 'Left', activeAtMillis: 1, unreadCount: 0 }
  const initial = { directory: 'root' as const, items: [source], hasMore: false, projection: { revision: 1, phase: 'complete' as const, cachedAtMillis: 1, bots: [], visibility: [] } }
  store.applyHostPage(initial)
  store.applyHostPage({ ...initial, items: [], projection: { ...initial.projection, revision: 2, removedSourceKeys: ['group-key'] } })
  store.applyHostPage(initial)
  store.upsert(source)
  expect(store.getSnapshot().sources).toEqual([])
  store.applyHostPage({ ...initial, projection: { ...initial.projection, revision: 3, removedSourceKeys: [] } })
  expect(store.getSnapshot().sources).toMatchObject([source])
})

it('bounds rotating source-ref aliases without losing stable-key read acknowledgements', () => {
  const store = new ArkmeChatDirectoryStore()
  const initial = { sourceRef: 'initial', sourceKey: 'stable', kind: 'private_chat' as const, displayName: 'Chat', activeAtMillis: 1, unreadCount: 1, latestSequence: 1 }
  store.activateAccount('test:alias-capacity')
  store.publish([initial])
  store.hydrateVisibility([{ entryKind: 'source', entryRef: 'initial', hidden: false }])
  store.upsertMany(Array.from({ length: 40010 }, (_, i) => ({ ...initial, sourceRef: `ref-${i}`, activeAtMillis: i + 2, latestSequence: i + 2 })))
  expect((store as unknown as { sourceKeysByRef: Map<string, string> }).sourceKeysByRef.size).toBeLessThanOrEqual(40000)
  expect(store.totalBadgeUnreadCount()).toBe(1)
  store.updateReadAck('initial', 'stable', 40011, 0)
  expect(store.totalBadgeUnreadCount()).toBe(0)
  store.activateAccount('test:next')
  expect((store as unknown as { sourceKeysByRef: Map<string, string> }).sourceKeysByRef.size).toBe(0)
}, 10000)

it('invalidates every audience of one canonical group while retaining unrelated conversations',()=>{
 const store=new ArkmeInterwovenInvalidationStore();store.activateAccount(1001)
 const first=store.getSnapshotForSource('team-A-epoch1','canonical-group'),second=store.getSnapshotForSource('team-B-epoch4','canonical-group'),other=store.getSnapshotForSource('private-chat')
 store.invalidate('canonical-group')
 expect(store.getSnapshotForSource('team-A-epoch1','canonical-group').revision).toBeGreaterThan(first.revision)
 expect(store.getSnapshotForSource('team-B-epoch4','canonical-group').revision).toBeGreaterThan(second.revision)
 expect(store.getSnapshotForSource('private-chat')).toBe(other)
})

it('[Clients R4-002] honors previewClearedUnverified in receiveHostPage/applyHostPage without reviving prior plaintext/activity or faking confirmed_empty, then recovers on verified preview', async () => {
  const store = new ArkmeChatDirectoryStore()
  store.activateAccount('test:42')
  const baseProjection = { revision: 1, phase: 'complete' as const, cachedAtMillis: 1000, bots: [], visibility: [] }
  const initialRow: ArkmeSourceItem = {
    sourceRef: 'ref-drift',
    sourceKey: 'key-drift',
    kind: 'private_chat',
    displayName: '漂移联系人',
    activeAtMillis: 6000,
    unreadCount: 1,
    latestSequence: 9,
    latestPreview: '旧明文绝密内容',
    latestPreviewState: 'has_preview',
    latestActivityAtMillis: 5000,
    latestActivityKind: 'record',
    latestPreviewUpdatedAtMillis: 5500,
    worldSubscriptionAlertAtMillis: 6000,
    worldSubscriptionAlertUnreadCount: 1,
    privacyLocked: false,
  }
  await store.receiveHostPage({ directory: 'root', items: [initialRow], hasMore: false, projection: baseProjection })
  expect(store.getSnapshot().sources[0]?.latestPreview).toBe('旧明文绝密内容')

  // Host strips unverified preview on drifted /detail failure and pushes directory-update with previewClearedUnverified=true.
  const clearedRow: ArkmeSourceItem = {
    sourceRef: 'ref-drift',
    sourceKey: 'key-drift',
    kind: 'private_chat',
    displayName: '漂移联系人',
    activeAtMillis: 5000,
    unreadCount: 1,
    latestSequence: 9,
    previewClearedUnverified: true,
    privacyLocked: false,
  }
  await store.receiveHostPage({
    directory: 'root',
    items: [clearedRow],
    hasMore: false,
    projection: { ...baseProjection, revision: 2, phase: 'failed' },
  })
  const afterClear = store.getSnapshot().sources[0]
  expect(afterClear).toBeDefined()
  expect(afterClear?.previewClearedUnverified).toBe(true)
  expect(afterClear?.latestPreview).toBeUndefined()
  expect(afterClear?.latestPreviewState).toBeUndefined()
  expect(afterClear?.latestActivityAtMillis).toBeUndefined()
  expect(afterClear?.latestActivityKind).toBeUndefined()
  expect(afterClear?.latestPreviewUpdatedAtMillis).toBeUndefined()
  expect(afterClear?.worldSubscriptionAlertAtMillis).toBeUndefined()
  expect(afterClear?.worldSubscriptionAlertUnreadCount).toBeUndefined()
  expect(JSON.stringify(store.getSnapshot())).not.toContain('旧明文绝密内容')

  // Unverified same-sequence sparse realtime/cached projection MUST NOT clear previewClearedUnverified or resurrect plaintext.
  store.upsert({
    sourceRef: 'ref-drift',
    sourceKey: 'key-drift',
    kind: 'private_chat',
    displayName: '漂移联系人',
    activeAtMillis: 6000,
    unreadCount: 1,
    latestSequence: 9,
    latestPreview: '旧明文绝密内容',
    latestActivityAtMillis: 5000,
    latestActivityKind: 'record',
    privacyLocked: false,
  }, 'key-drift')
  const afterUnverifiedUpsert = store.getSnapshot().sources[0]
  expect(afterUnverifiedUpsert?.previewClearedUnverified).toBe(true)
  expect(afterUnverifiedUpsert?.latestPreview).toBeUndefined()
  expect(afterUnverifiedUpsert?.latestActivityAtMillis).toBeUndefined()
  expect(afterUnverifiedUpsert?.activeAtMillis).toBe(5000)
  expect(JSON.stringify(store.getSnapshot())).not.toContain('旧明文绝密内容')

  // Subsequent authoritative Host retry restores verified preview and clears previewClearedUnverified.
  const verifiedRow: ArkmeSourceItem = {
    sourceRef: 'ref-drift',
    sourceKey: 'key-drift',
    kind: 'private_chat',
    displayName: '漂移联系人',
    activeAtMillis: 5000,
    unreadCount: 1,
    latestSequence: 9,
    latestPreview: '已隐藏',
    latestPreviewState: 'has_preview',
    latestPreviewUnavailable: false,
    privacyLocked: false,
  }
  await store.receiveHostPage({
    directory: 'root',
    items: [verifiedRow],
    hasMore: false,
    projection: { ...baseProjection, revision: 3, phase: 'complete' },
  })
  const afterRecover = store.getSnapshot().sources[0]
  expect(afterRecover?.latestPreview).toBe('已隐藏')
  expect(afterRecover?.latestPreviewState).toBe('has_preview')
  expect(afterRecover?.previewClearedUnverified).toBeUndefined()
})

it('restores a previously removed or hidden source when upserted with restoreRemoved both before and after baseline', () => {
  const store = new ArkmeChatDirectoryStore()
  const hiddenSource = {
    sourceRef: 'ref-hidden-dm',
    sourceKey: 'chat:hidden-dm',
    kind: 'private_chat' as const,
    displayName: '被删除过的同事',
    peerUserId: 22,
    activeAtMillis: 1000,
    unreadCount: 0,
  }
  const baseProjection = {
    revision: 1,
    phase: 'complete' as const,
    bots: [],
    visibility: [{ entryKind: 'source' as const, entryRef: hiddenSource.sourceRef, hidden: true }],
    removedSourceKeys: [hiddenSource.sourceKey],
  }

  // Case 1: baseline already ready with source marked removed + hidden.
  store.applyHostPage({
    directory: 'root',
    items: [],
    hasMore: false,
    projection: baseProjection,
  })
  expect(store.getSnapshot().sources).toHaveLength(0)

  // Ordinary upsert stays suppressed while removed.
  store.upsert(hiddenSource)
  expect(store.getSnapshot().sources).toHaveLength(0)

  // Explicit restoreRemoved clears removedSourceKeys & hidden visibility and inserts the row.
  store.upsert(hiddenSource, undefined, { restoreRemoved: true })
  expect(store.getSnapshot().sources).toHaveLength(1)
  expect(store.getSnapshot().sources[0]?.sourceRef).toBe(hiddenSource.sourceRef)
  expect(store.getSnapshot().projection?.removedSourceKeys).toEqual([])
  expect(store.getSnapshot().projection?.visibility).toEqual([
    { entryKind: 'source', entryRef: hiddenSource.sourceRef, hidden: false },
  ])

  // An in-flight host page with the SAME revision (including rotated sourceRef) MUST NOT re-hide it.
  const rotatedHidden = { ...hiddenSource, sourceRef: 'ref-hidden-dm-v2' }
  store.applyHostPage({
    directory: 'root',
    items: [rotatedHidden],
    hasMore: false,
    projection: {
      ...baseProjection,
      revision: 1,
      visibility: [{ entryKind: 'source' as const, entryRef: rotatedHidden.sourceRef, hidden: true }],
      removedSourceKeys: [hiddenSource.sourceKey],
    },
  })
  expect(store.getSnapshot().sources).toHaveLength(1)
  expect(store.getSnapshot().projection?.removedSourceKeys).toEqual([])
  expect(store.getSnapshot().projection?.visibility).toEqual([
    { entryKind: 'source', entryRef: rotatedHidden.sourceRef, hidden: false },
  ])

  // Once server advances to a strictly newer revision, an explicit server removal is honored again.
  store.applyHostPage({
    directory: 'root',
    items: [],
    hasMore: false,
    projection: {
      ...baseProjection,
      revision: 2,
      visibility: [{ entryKind: 'source' as const, entryRef: rotatedHidden.sourceRef, hidden: true }],
      removedSourceKeys: [hiddenSource.sourceKey],
    },
  })
  expect(store.getSnapshot().sources).toHaveLength(0)

  // Case 2: restoreRemoved upsert queued BEFORE baselineReady survives an in-flight stale host page.
  const coldStore = new ArkmeChatDirectoryStore()
  coldStore.upsert(hiddenSource, undefined, { restoreRemoved: true })
  coldStore.applyHostPage({
    directory: 'root',
    items: [],
    hasMore: false,
    projection: baseProjection,
  })
  expect(coldStore.getSnapshot().sources).toHaveLength(1)
  expect(coldStore.getSnapshot().sources[0]?.sourceRef).toBe(hiddenSource.sourceRef)
  expect(coldStore.getSnapshot().projection?.removedSourceKeys).toEqual([])
  expect(coldStore.getSnapshot().projection?.visibility).toEqual([
    { entryKind: 'source', entryRef: hiddenSource.sourceRef, hidden: false },
  ])
})
