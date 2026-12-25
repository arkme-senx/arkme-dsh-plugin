import { afterEach, describe, expect, it, vi } from 'vitest'
import type { ArkmeMessageReadReceiptDetail, ArkmeMessageReadReceiptSummaryList } from '../src/types.js'
import {
  ArkmeMessageReadReceiptStore,
  type ArkmeMessageReadReceiptTarget,
} from '../src/client/message-read-receipt-store.js'

function target(sequence: number, sourceKey = 'source-key-1'): ArkmeMessageReadReceiptTarget {
  return {
    sourceRef: 'source-ref-1', sourceKey, conversationKind: 'group_chat',
    itemUid: `item-${String(sequence)}`, sequence,
  }
}

afterEach(() => { vi.useRealTimers() })

describe('Arkme message read receipt store', () => {
  it('bounds unmounted receipt hints and does not publish duplicate send acknowledgements', () => {
    vi.useFakeTimers()
    const loadSummaries = vi.fn()
    const store = new ArkmeMessageReadReceiptStore({ loadSummaries })
    store.activateAccount(42)
    const changed = vi.fn()
    const unsubscribe = store.subscribe(changed)
    const messages = Array.from({ length: 6_000 }, (_, index) => target(index + 1))
    for (const message of messages) store.provision(message)
    expect(messages.filter(message => store.get(message) !== undefined)).toHaveLength(2_000)
    const published = changed.mock.calls.length
    for (let repeat = 0; repeat < 10; repeat++) for (const message of messages.slice(-2_000)) store.provision(message)
    expect(changed).toHaveBeenCalledTimes(published)
    expect(loadSummaries).not.toHaveBeenCalled()
    expect(vi.getTimerCount()).toBe(0)
    unsubscribe()
    store.activateAccount(undefined)
    expect(messages.every(message => store.get(message) === undefined)).toBe(true)
    expect(changed).toHaveBeenCalledTimes(published)
  })

  it('coalesces bursts for 2000 visible receipts with bounded batches and one in-flight request', async () => {
    vi.useFakeTimers()
    let active = 0, maximumActive = 0
    const loadSummaries = vi.fn(async (sourceRef: string, items: readonly { itemUid: string; sequence: number }[]) => {
      maximumActive = Math.max(maximumActive, ++active)
      await Promise.resolve()
      active--
      return { sourceRef, conversationKind: 'group_chat' as const,
        items: items.map(item => ({ ...item, readCount: 0, unreadCount: 1, totalMemberCount: 1, status: 'unread' as const })) }
    })
    const store = new ArkmeMessageReadReceiptStore({ loadSummaries })
    store.activateAccount(42)
    const messages = Array.from({ length: 2_000 }, (_, index) => target(index + 1))
    const registrations = messages.map(message => { store.provision(message); return store.register(message) })
    for (const registration of registrations) registration.setVisible(true)
    await vi.advanceTimersByTimeAsync(180)
    expect(loadSummaries).toHaveBeenCalledTimes(40)
    const revision = store.getSnapshot()
    for (let repeat = 0; repeat < 10; repeat++) for (const message of messages) store.provision(message)
    expect(store.getSnapshot()).toBe(revision)
    for (let hint = 0; hint < 100; hint++) store.invalidate('source-key-1', 2_000)
    await vi.advanceTimersByTimeAsync(180)
    expect(loadSummaries).toHaveBeenCalledTimes(80)
    expect(maximumActive).toBe(1)
    expect(loadSummaries.mock.calls.every(([, items]) => items.length <= 50)).toBe(true)
    store.setForeground(false)
    for (let hint = 0; hint < 100; hint++) store.invalidate('source-key-1', 2_000)
    await vi.advanceTimersByTimeAsync(60_000)
    expect(loadSummaries).toHaveBeenCalledTimes(80)
    expect(vi.getTimerCount()).toBe(0)
    for (const registration of registrations) registration.dispose()
    store.activateAccount(undefined)
    expect(vi.getTimerCount()).toBe(0)
  })

  it('releases polling on every conversation detach across repeated mounts', async () => {
    vi.useFakeTimers()
    const loadSummaries = vi.fn(async (sourceRef: string, items: readonly { itemUid: string; sequence: number }[]) => ({
      sourceRef, conversationKind: 'group_chat' as const,
      items: items.map(item => ({ ...item, readCount: 0, unreadCount: 1, totalMemberCount: 1, status: 'unread' as const })),
    }))
    const store = new ArkmeMessageReadReceiptStore({ loadSummaries })
    store.activateAccount(42)
    for (let cycle = 0; cycle < 20; cycle++) {
      const registrations = Array.from({ length: 50 }, (_, index) => store.register(target(index + 1, `source-${cycle}`)))
      for (const registration of registrations) registration.setVisible(true)
      await vi.advanceTimersByTimeAsync(180)
      expect(loadSummaries).toHaveBeenCalledTimes(cycle + 1)
      expect(vi.getTimerCount()).toBe(1)
      for (const registration of registrations) registration.dispose()
      expect(vi.getTimerCount()).toBe(0)
      await vi.advanceTimersByTimeAsync(60_000)
      expect(loadSummaries).toHaveBeenCalledTimes(cycle + 1)
    }
    store.activateAccount(undefined)
    expect(vi.getTimerCount()).toBe(0)
  })

  it.each(['empty', 'missing', 'error'] as const)('retains a local hint added during a request after an %s result', async result => {
    vi.useFakeTimers()
    const reply = Promise.withResolvers<ArkmeMessageReadReceiptSummaryList>()
    const store = new ArkmeMessageReadReceiptStore({ loadSummaries: async () => reply.promise })
    store.activateAccount(42)
    const message = target(8)
    store.register(message).setVisible(true)
    await vi.advanceTimersByTimeAsync(180)
    store.provision(message)
    if (result === 'error') reply.reject(new Error('offline'))
    else reply.resolve({ sourceRef: message.sourceRef, conversationKind: 'group_chat', items: result === 'missing' ? [] : [{
      itemUid: message.itemUid, sequence: 8, readCount: 0, unreadCount: 0, totalMemberCount: 0, status: 'unread',
    }] })
    await vi.advanceTimersByTimeAsync(0)
    expect(store.get(message)).toMatchObject({ status: result === 'empty' ? 'stale' : 'error', provisionalUnread: true })
    store.activateAccount(undefined)
  })

  it('keeps provisional unread independent of loading and realtime invalidation', async () => {
    vi.useFakeTimers()
    const reply = Promise.withResolvers<ArkmeMessageReadReceiptSummaryList>()
    const store = new ArkmeMessageReadReceiptStore({ loadSummaries: async () => reply.promise })
    store.activateAccount(42)
    const message = target(8)
    store.provision(message)
    store.register(message).setVisible(true)
    await vi.advanceTimersByTimeAsync(180)
    expect(store.get(message)).toMatchObject({ status: 'loading', provisionalUnread: true })
    store.invalidate(message.sourceKey, 8)
    expect(store.get(message)).toMatchObject({ status: 'stale', provisionalUnread: true })
    store.activateAccount(undefined)
    reply.resolve({ sourceRef: message.sourceRef, conversationKind: 'group_chat', items: [] })
  })

  it('accepts in-flight read truth after provisioning and never resets it with a late send receipt', async () => {
    vi.useFakeTimers()
    const reply = Promise.withResolvers<ArkmeMessageReadReceiptSummaryList>()
    const store = new ArkmeMessageReadReceiptStore({ loadSummaries: async () => reply.promise })
    store.activateAccount(42)
    const message = target(8)
    store.register(message).setVisible(true)
    await vi.advanceTimersByTimeAsync(180)
    store.provision(message)
    reply.resolve({ sourceRef: message.sourceRef, conversationKind: 'group_chat', items: [{ itemUid: message.itemUid,
      sequence: 8, readCount: 1, unreadCount: 0, totalMemberCount: 1, status: 'read' }] })
    await vi.advanceTimersByTimeAsync(0)
    expect(store.get(message)).toMatchObject({ status: 'ready', summary: { readCount: 1 } })
    expect(store.get(message)?.provisionalUnread).toBeUndefined()
    store.provision(message)
    expect(store.get(message)).toMatchObject({ status: 'ready', summary: { readCount: 1 } })
    store.activateAccount(undefined)
  })

  it('cancels a queued detail refresh when the page becomes hidden', async () => {
    vi.useFakeTimers()
    const store = new ArkmeMessageReadReceiptStore()
    store.activateAccount(42)
    const refresh = vi.fn()
    const release = store.observeDetail(target(8), refresh)
    store.invalidate('source-key-1', 8)
    store.setForeground(false)
    await vi.advanceTimersByTimeAsync(500)
    expect(refresh).not.toHaveBeenCalled()
    store.setForeground(true)
    await vi.advanceTimersByTimeAsync(180)
    expect(refresh).toHaveBeenCalledOnce()
    release(); store.activateAccount(undefined)
  })
  it('notifies open details once for a burst of hints and releases the final consumer', async () => {
    vi.useFakeTimers()
    const store = new ArkmeMessageReadReceiptStore()
    store.activateAccount(10001)
    const message = target(8)
    const first = vi.fn()
    const second = vi.fn()
    const releaseFirst = store.observeDetail(message, first)
    const releaseSecond = store.observeDetail(message, second)
    for (let index = 0; index < 20; index++) store.invalidate(message.sourceKey, 8)
    releaseFirst()
    await vi.advanceTimersByTimeAsync(180)
    expect(first).not.toHaveBeenCalled()
    expect(second).toHaveBeenCalledTimes(1)
    store.invalidate(message.sourceKey, 8)
    releaseSecond()
    await vi.advanceTimersByTimeAsync(180)
    expect(second).toHaveBeenCalledTimes(1)
    store.activateAccount(undefined)
  })

  it('rejects stale detail results and synchronizes the summary from fresh detail', async () => {
    let finish!: (value: ArkmeMessageReadReceiptDetail) => void
    let signal!: AbortSignal
    const loadDetail = vi.fn(async (sourceRef: string, itemUid: string, sequence: number, abort: AbortSignal) => {
      signal = abort
      return await new Promise<ArkmeMessageReadReceiptDetail>(resolve => { finish = resolve })
    })
    const store = new ArkmeMessageReadReceiptStore({ loadDetail })
    store.activateAccount(10001)
    const message = target(8)
    const stale = store.detail(message)
    store.invalidate(message.sourceKey, 8)
    expect(signal.aborted).toBe(true)
    const detail = { sourceRef: message.sourceRef, itemUid: message.itemUid, sequence: 8,
      readCount: 1, unreadCount: 0, totalMemberCount: 1, items: [] }
    finish(detail)
    await expect(stale).rejects.toThrow('已读详情已失效')
    loadDetail.mockResolvedValue(detail)
    await store.detail(message)
    expect(store.get(message)?.summary).toMatchObject({ readCount: 1, unreadCount: 0, status: 'read' })
    store.activateAccount(undefined)
  })

  it('keeps a slow detail single-flight beyond its cache TTL and cancels on final detach', async () => {
    let now = 0
    let signal!: AbortSignal
    const loadDetail = vi.fn(async (_source: string, _uid: string, _seq: number, abort: AbortSignal) => {
      signal = abort
      return await new Promise<never>((_resolve, reject) => abort.addEventListener('abort', () => reject(new Error('aborted'))))
    })
    const store = new ArkmeMessageReadReceiptStore({ loadDetail, now: () => now })
    store.activateAccount(10001)
    const message = target(8)
    const release = store.observeDetail(message, vi.fn())
    const first = store.detail(message).catch(error => error)
    now = 60_000
    const second = store.detail(message).catch(error => error)
    expect(loadDetail).toHaveBeenCalledTimes(1)
    release()
    expect(signal.aborted).toBe(true)
    await Promise.all([first, second])
    store.activateAccount(undefined)
  })

  it('does not let an older summary overwrite a newer detail result', async () => {
    vi.useFakeTimers()
    let finish!: (value: ArkmeMessageReadReceiptSummaryList) => void
    const store = new ArkmeMessageReadReceiptStore({
      loadSummaries: async () => await new Promise<ArkmeMessageReadReceiptSummaryList>(resolve => { finish = resolve }),
      loadDetail: async (sourceRef, itemUid, sequence) => ({ sourceRef, itemUid, sequence,
        readCount: 1, unreadCount: 0, totalMemberCount: 1, items: [] }),
    })
    store.activateAccount(10001)
    const message = target(8)
    store.register(message).setVisible(true)
    await vi.advanceTimersByTimeAsync(180)
    await store.detail(message)
    finish({ sourceRef: message.sourceRef, conversationKind: 'group_chat', items: [{ itemUid: message.itemUid,
      sequence: 8, readCount: 0, unreadCount: 1, totalMemberCount: 1, status: 'unread' }] })
    await vi.advanceTimersByTimeAsync(0)
    expect(store.get(message)?.summary?.readCount).toBe(1)
    store.activateAccount(undefined)
  })

  it('isolates the same user between environments and bounds closed detail caches', async () => {
    const loadDetail = vi.fn(async (sourceRef: string, itemUid: string, sequence: number) => ({ sourceRef, itemUid, sequence,
      readCount: 1, unreadCount: 0, totalMemberCount: 1, items: [] }))
    const store = new ArkmeMessageReadReceiptStore({ loadDetail })
    store.activateAccount(10001, 'test:10001')
    for (let index = 1; index <= 101; index++) await store.detail(target(index))
    await store.detail(target(1))
    expect(loadDetail).toHaveBeenCalledTimes(102)
    store.activateAccount(10001, 'prod:10001')
    expect(store.get(target(1))).toBeUndefined()
    await store.detail(target(1))
    expect(loadDetail).toHaveBeenCalledTimes(103)
    store.activateAccount(undefined)
  })

  it('keeps child registrations made before the parent account effect activates', async () => {
    vi.useFakeTimers()
    const loadSummaries = vi.fn(async (sourceRef: string, items: readonly { itemUid: string; sequence: number }[]) => ({
      sourceRef,
      conversationKind: 'private_chat' as const,
      items: items.map(item => ({
        ...item, readCount: 0, unreadCount: 1, totalMemberCount: 1, status: 'unread' as const,
      })),
    }))
    const store = new ArkmeMessageReadReceiptStore({ loadSummaries })
    const message = { ...target(8), conversationKind: 'private_chat' as const }
    store.register(message).setVisible(true)

    store.activateAccount(10001)
    await vi.advanceTimersByTimeAsync(0)

    expect(loadSummaries).toHaveBeenCalledOnce()
    expect(store.get(message)?.status).toBe('ready')
  })

  it('batches visible summaries in bounded groups and keeps HTTP results as truth', async () => {
    vi.useFakeTimers()
    const loadSummaries = vi.fn(async (sourceRef: string, items: readonly { itemUid: string; sequence: number }[]) => ({
      sourceRef,
      conversationKind: 'group_chat' as const,
      items: items.map(item => ({
        ...item, readCount: 1, unreadCount: 1, totalMemberCount: 2, status: 'partially_read' as const,
      })),
    }))
    const store = new ArkmeMessageReadReceiptStore({ loadSummaries })
    store.activateAccount(10001)
    const targets = Array.from({ length: 51 }, (_value, index) => target(index + 1))
    const unregister = targets.map(item => store.register(item))
    for (const registration of unregister) registration.setVisible(true)

    await vi.advanceTimersByTimeAsync(180)

    expect(loadSummaries).toHaveBeenCalledTimes(2)
    expect(loadSummaries.mock.calls.map(call => call[1].length)).toEqual([50, 1])
    expect(store.get(targets[0]!)).toMatchObject({
      status: 'ready', summary: { readCount: 1, unreadCount: 1, totalMemberCount: 2 },
    })
    unregister.forEach(registration => { registration.dispose() })
  })

  it('invalidates only matching messages at or below the realtime cursor', () => {
    vi.useFakeTimers()
    const store = new ArkmeMessageReadReceiptStore()
    store.activateAccount(10001)
    const before = target(8)
    const after = target(12)
    store.provision(before)
    store.provision(after)
    const unregisterBefore = store.register(before)
    const unregisterAfter = store.register(after)
    unregisterBefore.setVisible(true)
    unregisterAfter.setVisible(true)

    store.invalidate('source-key-1', 9)

    expect(store.get(before)?.status).toBe('stale')
    expect(store.get(after)?.status).toBe('provisional')
    unregisterBefore.dispose()
    unregisterAfter.dispose()
  })

  it('aborts in-flight work and drops cached state when the account changes', async () => {
    vi.useFakeTimers()
    let observedSignal: AbortSignal | undefined
    const loadSummaries = vi.fn(async (
      _sourceRef: string,
      _items: readonly { itemUid: string; sequence: number }[],
      signal: AbortSignal,
    ) => {
      observedSignal = signal
      return await new Promise<never>((_resolve, reject) => {
        signal.addEventListener('abort', () => { reject(new Error('aborted')) }, { once: true })
      })
    })
    const store = new ArkmeMessageReadReceiptStore({ loadSummaries })
    store.activateAccount(10001)
    const message = target(8)
    store.register(message).setVisible(true)
    await vi.advanceTimersByTimeAsync(180)
    expect(loadSummaries).toHaveBeenCalledOnce()

    store.activateAccount(20002)
    await Promise.resolve()

    expect(observedSignal?.aborted).toBe(true)
    expect(store.get(message)).toBeUndefined()
  })

  it('coalesces group member detail and expires it when realtime invalidates the message', async () => {
    const loadDetail = vi.fn(async (sourceRef: string, itemUid: string, sequence: number) => ({
      sourceRef, itemUid, sequence, readCount: 1, unreadCount: 1, totalMemberCount: 2,
      items: [{ memberRef: 'member-1', displayName: '成员一', readStatus: 'read' as const }],
    }))
    const store = new ArkmeMessageReadReceiptStore({ loadDetail })
    store.activateAccount(10001)
    const message = target(8)

    const [first, second] = await Promise.all([store.detail(message), store.detail(message)])
    expect(first).toEqual(second)
    expect(loadDetail).toHaveBeenCalledOnce()
    store.invalidate(message.sourceKey, message.sequence)
    await store.detail(message)
    expect(loadDetail).toHaveBeenCalledTimes(2)
  })
})

it('keeps a message observable when another view hides or disposes its own registration', async () => {
  vi.useFakeTimers()
  const loadSummaries = vi.fn(async (sourceRef: string, items: readonly { itemUid: string; sequence: number }[]) => ({
    sourceRef, conversationKind: 'group_chat' as const,
    items: items.map(item => ({ ...item, readCount: 0, unreadCount: 1, totalMemberCount: 1, status: 'unread' as const })),
  }))
  const store = new ArkmeMessageReadReceiptStore({ loadSummaries })
  store.activateAccount(42)
  const message = target(8)
  const conversation = store.register(message)
  const preview = store.register(message)
  conversation.setVisible(true)
  preview.setVisible(true)
  await vi.advanceTimersByTimeAsync(180)
  preview.setVisible(false)
  preview.dispose()
  preview.dispose()
  store.invalidate(message.sourceKey, message.sequence)
  await vi.advanceTimersByTimeAsync(180)
  expect(loadSummaries).toHaveBeenCalledTimes(2)
  conversation.dispose()
  store.invalidate(message.sourceKey, message.sequence)
  await vi.advanceTimersByTimeAsync(30_000)
  expect(loadSummaries).toHaveBeenCalledTimes(2)
  store.activateAccount(undefined)
})

it('ignores callbacks and cleanup from registrations belonging to a previous account', async () => {
  vi.useFakeTimers()
  const loadSummaries = vi.fn(async (sourceRef: string, items: readonly { itemUid: string; sequence: number }[]) => ({
    sourceRef, conversationKind: 'group_chat' as const,
    items: items.map(item => ({ ...item, readCount: 0, unreadCount: 1, totalMemberCount: 1, status: 'unread' as const })),
  }))
  const store = new ArkmeMessageReadReceiptStore({ loadSummaries })
  store.activateAccount(42)
  const message = target(8)
  const old = store.register(message)
  old.setVisible(true)
  store.activateAccount(43)
  const current = store.register(message)
  current.setVisible(true)
  old.setVisible(false)
  old.dispose()
  old.setVisible(true)
  await vi.advanceTimersByTimeAsync(180)
  expect(loadSummaries).toHaveBeenCalledOnce()
  current.dispose()
  store.activateAccount(undefined)
})

it('invalidates delegated group receipts and detail observers via canonicalSourceKey while isolating cache keys by team scope', async () => {
  vi.useFakeTimers()
  const loadSummaries = vi.fn(async (sourceRef: string, items: readonly { itemUid: string; sequence: number }[]) => ({
    sourceRef, conversationKind: 'group_chat' as const,
    items: items.map(item => ({ ...item, readCount: sourceRef === 'team-a-ref' ? 1 : 2, unreadCount: 1, totalMemberCount: sourceRef === 'team-a-ref' ? 2 : 3, status: 'partially_read' as const })),
  }))
  const store = new ArkmeMessageReadReceiptStore({ loadSummaries })
  store.activateAccount(42)
  const teamATarget: ArkmeMessageReadReceiptTarget = {
    sourceRef: 'team-a-ref', sourceKey: 'team-a-scope-key', canonicalSourceKey: 'canonical-group-key',
    accessKind: 'team_delegation', conversationKind: 'group_chat', itemUid: 'item-8', sequence: 8,
  }
  const teamBTarget: ArkmeMessageReadReceiptTarget = {
    sourceRef: 'team-b-ref', sourceKey: 'team-b-scope-key', canonicalSourceKey: 'canonical-group-key',
    accessKind: 'team_delegation', conversationKind: 'group_chat', itemUid: 'item-8', sequence: 8,
  }
  const regA = store.register(teamATarget)
  const regB = store.register(teamBTarget)
  regA.setVisible(true)
  regB.setVisible(true)
  await vi.advanceTimersByTimeAsync(180)
  expect(store.get(teamATarget)?.summary?.readCount).toBe(1)
  expect(store.get(teamBTarget)?.summary?.readCount).toBe(2)

  const detailRefresh = vi.fn()
  const stopObserve = store.observeDetail(teamATarget, detailRefresh)
  store.invalidate('canonical-group-key', 8)
  await vi.advanceTimersByTimeAsync(180)
  expect(loadSummaries).toHaveBeenCalledTimes(4)
  expect(detailRefresh).toHaveBeenCalledOnce()

  stopObserve()
  regA.dispose()
  regB.dispose()
  store.activateAccount(undefined)
})

it('stops polling when delegated group returns zero personal members and resumes after canonical invalidation', async () => {
  vi.useFakeTimers()
  let memberJoined = false
  const loadSummaries = vi.fn(async (sourceRef: string, items: readonly { itemUid: string; sequence: number }[]) => ({
    sourceRef, conversationKind: 'group_chat' as const,
    items: items.map(item => memberJoined
      ? { ...item, readCount: 0, unreadCount: 1, totalMemberCount: 1, status: 'unread' as const }
      : { ...item, readCount: 0, unreadCount: 0, totalMemberCount: 0, status: 'unread' as const }),
  }))
  const store = new ArkmeMessageReadReceiptStore({ loadSummaries })
  store.activateAccount(42)
  const delegated: ArkmeMessageReadReceiptTarget = {
    sourceRef: 'team-ref', sourceKey: 'team-scope-key', canonicalSourceKey: 'canonical-group-key',
    accessKind: 'team_delegation', conversationKind: 'group_chat', itemUid: 'item-8', sequence: 8,
  }
  store.provision(delegated)
  const reg = store.register(delegated)
  reg.setVisible(true)
  await vi.advanceTimersByTimeAsync(180)
  expect(loadSummaries).toHaveBeenCalledTimes(1)
  expect(store.get(delegated)).toMatchObject({ status: 'ready', summary: { totalMemberCount: 0 } })
  expect(store.get(delegated)?.provisionalUnread).toBeUndefined()
  expect(vi.getTimerCount()).toBe(0)

  await vi.advanceTimersByTimeAsync(60_000)
  expect(loadSummaries).toHaveBeenCalledTimes(1)

  memberJoined = true
  store.invalidate('canonical-group-key', Number.MAX_SAFE_INTEGER)
  await vi.advanceTimersByTimeAsync(180)
  expect(loadSummaries).toHaveBeenCalledTimes(2)
  expect(store.get(delegated)).toMatchObject({ status: 'ready', summary: { totalMemberCount: 1, unreadCount: 1 } })

  reg.dispose()
  store.activateAccount(undefined)
})

it('stops background polling on non-retryable failure (top-level or body.retryable) and clears flag on sourceRef refresh', async () => {
  vi.useFakeTimers()
  let mode: 'revoked_body' | 'revoked_top' | 'transient' | 'ok' = 'revoked_body'
  const loadSummaries = vi.fn(async (sourceRef: string, items: readonly { itemUid: string; sequence: number }[]) => {
    if (mode === 'revoked_body') throw Object.assign(new Error('无操作权限'), { body: { retryable: false } })
    if (mode === 'revoked_top') throw Object.assign(new Error('无操作权限'), { retryable: false })
    if (mode === 'transient') throw Object.assign(new Error('网络波动'), { retryable: true })
    return {
      sourceRef, conversationKind: 'group_chat' as const,
      items: items.map(item => ({ ...item, readCount: 1, unreadCount: 0, totalMemberCount: 1, status: 'read' as const })),
    }
  })
  const store = new ArkmeMessageReadReceiptStore({ loadSummaries })
  store.activateAccount(42)
  const delegated: ArkmeMessageReadReceiptTarget = {
    sourceRef: 'team-ref', sourceKey: 'team-scope-key', canonicalSourceKey: 'canonical-group-key',
    accessKind: 'team_delegation', conversationKind: 'group_chat', itemUid: 'item-8', sequence: 8,
  }
  const reg = store.register(delegated)
  reg.setVisible(true)
  await vi.advanceTimersByTimeAsync(180)
  expect(loadSummaries).toHaveBeenCalledTimes(1)
  expect(store.get(delegated)).toMatchObject({ status: 'error', nonRetryable: true })
  expect(vi.getTimerCount()).toBe(0)

  await vi.advanceTimersByTimeAsync(60_000)
  expect(loadSummaries).toHaveBeenCalledTimes(1)

  // Re-sealing sourceRef clears nonRetryable so a subsequent transient error still schedules polling.
  mode = 'transient'
  const reseeded = { ...delegated, sourceRef: 'team-ref-2' }
  const reg2 = store.register(reseeded)
  reg2.setVisible(true)
  reg.dispose()
  await vi.advanceTimersByTimeAsync(180)
  expect(loadSummaries).toHaveBeenCalledTimes(2)
  expect(store.get(reseeded)?.status).toBe('error')
  expect(store.get(reseeded)?.nonRetryable).toBeUndefined()
  expect(vi.getTimerCount()).toBe(1)

  // Top-level retryable: false (ArkmePluginError shape) also halts polling cleanly.
  mode = 'revoked_top'
  store.retry(reseeded)
  await vi.advanceTimersByTimeAsync(0)
  expect(store.get(reseeded)).toMatchObject({ status: 'error', nonRetryable: true })
  expect(vi.getTimerCount()).toBe(0)

  mode = 'ok'
  store.retry(reseeded)
  await vi.advanceTimersByTimeAsync(0)
  expect(store.get(reseeded)).toMatchObject({ status: 'ready', summary: { readCount: 1, totalMemberCount: 1 } })

  reg2.dispose()
  store.activateAccount(undefined)
})

it('preserves in-flight flush response when register updates canonicalSourceKey metadata in place', async () => {
  vi.useFakeTimers()
  const reply = Promise.withResolvers<ArkmeMessageReadReceiptSummaryList>()
  const loadSummaries = vi.fn(async () => reply.promise)
  const store = new ArkmeMessageReadReceiptStore({ loadSummaries })
  store.activateAccount(42)
  const initial: ArkmeMessageReadReceiptTarget = {
    sourceRef: 'team-ref', sourceKey: 'team-scope-key', accessKind: 'team_delegation',
    conversationKind: 'group_chat', itemUid: 'item-8', sequence: 8,
  }
  const reg1 = store.register(initial)
  reg1.setVisible(true)
  await vi.advanceTimersByTimeAsync(180)
  expect(store.get(initial)?.status).toBe('loading')

  const enriched: ArkmeMessageReadReceiptTarget = { ...initial, canonicalSourceKey: 'canonical-group-key' }
  const reg2 = store.register(enriched)
  reg2.setVisible(true)
  reg1.dispose()

  reply.resolve({
    sourceRef: 'team-ref', conversationKind: 'group_chat',
    items: [{ itemUid: 'item-8', sequence: 8, readCount: 2, unreadCount: 1, totalMemberCount: 3, status: 'partially_read' }],
  })
  await vi.advanceTimersByTimeAsync(0)
  expect(store.get(enriched)).toMatchObject({ status: 'ready', summary: { readCount: 2, totalMemberCount: 3 } })

  reg2.dispose()
  store.activateAccount(undefined)
})

it('retains updated canonicalSourceKey when the sole registration disposes and re-registers during an in-flight flush', async () => {
  vi.useFakeTimers()
  let resolveFirst!: (value: ArkmeMessageReadReceiptSummaryList) => void
  const loadSummaries = vi.fn<NonNullable<ArkmeMessageReadReceiptStoreOptions['loadSummaries']>>()
    .mockImplementationOnce(async () => await new Promise<ArkmeMessageReadReceiptSummaryList>(resolve => { resolveFirst = resolve }))
    .mockResolvedValueOnce({
      sourceRef: 'delegated-ref',
      conversationKind: 'group_chat',
      items: [{ itemUid: 'item-8', sequence: 8, readCount: 3, unreadCount: 0, totalMemberCount: 3, status: 'read' }],
    })
  const store = new ArkmeMessageReadReceiptStore({ loadSummaries })
  store.activateAccount(11)

  const initial: ArkmeMessageReadReceiptTarget = {
    sourceRef: 'delegated-ref',
    sourceKey: 'team-group:42:group-1',
    accessKind: 'team_delegation',
    conversationKind: 'group_chat',
    itemUid: 'item-8',
    sequence: 8,
  }
  const reg1 = store.register(initial)
  reg1.setVisible(true)
  await vi.advanceTimersByTimeAsync(180)
  expect(loadSummaries).toHaveBeenCalledTimes(1)

  // Mirror React effect cleanup-before-setup when target gains canonicalSourceKey mid-flight.
  reg1.dispose()
  const enriched: ArkmeMessageReadReceiptTarget = {
    ...initial,
    canonicalSourceKey: 'group:canonical-1',
  }
  const reg2 = store.register(enriched)
  reg2.setVisible(true)

  resolveFirst({
    sourceRef: 'delegated-ref',
    conversationKind: 'group_chat',
    items: [{ itemUid: 'item-8', sequence: 8, readCount: 2, unreadCount: 0, totalMemberCount: 2, status: 'read' }],
  })
  await vi.advanceTimersByTimeAsync(0)

  expect(store.get(enriched)?.target.canonicalSourceKey).toBe('group:canonical-1')
  expect(store.get(enriched)).toMatchObject({ status: 'ready', summary: { readCount: 2, totalMemberCount: 2 } })

  store.invalidate('group:canonical-1', 8)
  await vi.advanceTimersByTimeAsync(180)
  expect(loadSummaries).toHaveBeenCalledTimes(2)
  expect(store.get(enriched)).toMatchObject({ status: 'ready', summary: { readCount: 3, totalMemberCount: 3 } })

  reg2.dispose()
  store.activateAccount(undefined)
})

it('preserves nonRetryable errors across foreground reconcile and invalidations until explicit retry or sourceRef change, and strips unknown accessKind', async () => {
  vi.useFakeTimers()
  const nonRetryableError = Object.assign(new Error('无操作权限'), {
    body: { code: 'arkme-code-1004', message: '无操作权限', retryable: false },
  })
  const loadSummaries = vi.fn<NonNullable<ArkmeMessageReadReceiptStoreOptions['loadSummaries']>>()
    .mockRejectedValueOnce(nonRetryableError)
    .mockResolvedValueOnce({
      sourceRef: 'delegated-ref',
      conversationKind: 'group_chat',
      items: [{ itemUid: 'item-8', sequence: 8, readCount: 1, unreadCount: 1, totalMemberCount: 2, status: 'partially_read' }],
    })
  const store = new ArkmeMessageReadReceiptStore({ loadSummaries })
  store.activateAccount(11)

  const unknownAccessTarget = {
    sourceRef: 'delegated-ref',
    sourceKey: 'team-group:42:group-1',
    canonicalSourceKey: 'group:canonical-1',
    accessKind: 'unexpected_runtime_value' as unknown as ArkmeMessageReadReceiptTarget['accessKind'],
    conversationKind: 'group_chat' as const,
    itemUid: 'item-8',
    sequence: 8,
  }
  const reg = store.register(unknownAccessTarget)
  expect(store.get(unknownAccessTarget)?.target.accessKind).toBeUndefined()

  reg.setVisible(true)
  await vi.advanceTimersByTimeAsync(180)
  expect(loadSummaries).toHaveBeenCalledTimes(1)
  expect(store.get(unknownAccessTarget)).toMatchObject({ status: 'error', nonRetryable: true })
  expect(vi.getTimerCount()).toBe(0)

  store.invalidate('group:canonical-1', 8)
  store.setForeground(false)
  store.setForeground(true)
  store.reconcile()
  await vi.advanceTimersByTimeAsync(20_000)
  expect(loadSummaries).toHaveBeenCalledTimes(1)
  expect(store.get(unknownAccessTarget)).toMatchObject({ status: 'error', nonRetryable: true })

  store.retry(unknownAccessTarget)
  await vi.advanceTimersByTimeAsync(180)
  expect(loadSummaries).toHaveBeenCalledTimes(2)
  expect(store.get(unknownAccessTarget)).toMatchObject({ status: 'ready', summary: { readCount: 1, totalMemberCount: 2 } })

  reg.dispose()
  store.activateAccount(undefined)
})
