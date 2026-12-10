import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { renderToStaticMarkup } from 'react-dom/server'
import { act, create } from 'react-test-renderer'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { ArkmePresenceDot } from '../src/client/ArkmePresenceDot.js'
import { GroupBotRow, GroupMemberRow } from '../src/client/ArkmeGroupChatControls.js'
import { ArkmeChatDirectoryStore } from '../src/client/chat-directory-store.js'
import { GroupMemberPresenceStore } from '../src/client/group-member-presence-store.js'
import { DirectoryItemRow } from '../src/client/redesign/contacts/AlphabeticalContactList.js'
import { ContactDirectorySurface } from '../src/client/redesign/contacts/ContactDirectorySurface.js'
import type {
  ArkmeConversationMemberItem,
  ArkmeDirectoryItem,
  ArkmeDirectoryPage,
  ArkmeDirectorySectionKind,
  ArkmeGroupMemberPresenceBatch,
  ArkmeSourceItem,
} from '../src/types.js'

const root = fileURLToPath(new URL('..', import.meta.url))

afterEach(() => {
  vi.useRealTimers()
})

function makeMember(memberRef: string, overrides: Partial<ArkmeConversationMemberItem> = {}): ArkmeConversationMemberItem {
  return {
    memberRef,
    role: 'member',
    status: 'active',
    isSelf: false,
    isOwner: false,
    joinedAtMillis: 1_000,
    displayName: `Member ${memberRef}`,
    recordCount: 3,
    mentionCount: 0,
    statsKnown: true,
    ...overrides,
  }
}

describe('ArkmeChatDirectoryStore presence reconciliation', () => {
  it('propagates presence transitions, advances observed timestamp for out-of-order safety, retains on sparse delta, and prunes expired dots', async () => {
    let now = 10_000
    const store = new ArkmeChatDirectoryStore({
      ensureInstance: async () => false,
      now: () => now,
    })
    store.activateAccount('test:100')
    const base: ArkmeSourceItem = {
      sourceRef: 'src-1',
      sourceKey: 'key-1',
      kind: 'private_chat',
      displayName: 'Alice',
      directMessageAdmissionApplicable: true,
      activeAtMillis: 1_000,
      unreadCount: 0,
      latestSequence: 5,
      counterpartPresence: { tier: 'online', activityBucket: 'now' },
      presenceObservedAtMillis: 10_000,
    }
    await store.receiveHostPage({
      directory: 'root',
      items: [base],
      hasMore: false,
      projection: { phase: 'complete', revision: 1, cachedAtMillis: 10_000, bots: [], visibility: [] },
    })
    const first = store.getSnapshot().sources[0]!
    expect(first.counterpartPresence).toEqual({ tier: 'online', activityBucket: 'now' })

    // Same presence AND same timestamp preserves exact object identity (no churn).
    await store.receiveHostPage({
      directory: 'root',
      items: [{ ...base, counterpartPresence: { tier: 'online', activityBucket: 'now' }, presenceObservedAtMillis: 10_000 }],
      hasMore: false,
      projection: { phase: 'complete', revision: 2, cachedAtMillis: 10_000, bots: [], visibility: [] },
    })
    expect(store.getSnapshot().sources[0]).toBe(first)

    // F2/F9: Same presence tier+bucket with a NEWER observedAt advances presenceObservedAtMillis so out-of-order null cannot overwrite it.
    await store.receiveHostPage({
      directory: 'root',
      items: [{ ...base, counterpartPresence: { tier: 'online', activityBucket: 'now' }, presenceObservedAtMillis: 25_000 }],
      hasMore: false,
      projection: { phase: 'complete', revision: 3, cachedAtMillis: 25_000, bots: [], visibility: [] },
    })
    expect(store.getSnapshot().sources[0]?.presenceObservedAtMillis).toBe(25_000)

    // Out-of-order authoritative null from intermediate timestamp 18_000 must be ignored!
    await store.receiveHostPage({
      directory: 'root',
      items: [{ ...base, counterpartPresence: null, presenceObservedAtMillis: 18_000 }],
      hasMore: false,
      projection: { phase: 'complete', revision: 4, cachedAtMillis: 25_000, bots: [], visibility: [] },
    })
    expect(store.getSnapshot().sources[0]?.counterpartPresence).toEqual({ tier: 'online', activityBucket: 'now' })

    // Sparse upsert without counterpartPresence retains existing presence and timestamp.
    store.upsertMany([{ ...base, unreadCount: 1, latestSequence: 6, counterpartPresence: undefined, presenceObservedAtMillis: undefined }])
    expect(store.getSnapshot().sources[0]?.counterpartPresence).toEqual({ tier: 'online', activityBucket: 'now' })
    expect(store.getSnapshot().sources[0]?.presenceObservedAtMillis).toBe(25_000)

    // Authoritative change (push_reachable) and clear (null) update snapshot.
    await store.receiveHostPage({
      directory: 'root',
      items: [{ ...base, unreadCount: 1, latestSequence: 6, counterpartPresence: { tier: 'push_reachable', activityBucket: 'today' }, presenceObservedAtMillis: 30_000 }],
      hasMore: false,
      projection: { phase: 'complete', revision: 5, cachedAtMillis: 30_000, bots: [], visibility: [] },
    })
    expect(store.getSnapshot().sources[0]?.counterpartPresence).toEqual({ tier: 'push_reachable', activityBucket: 'today' })

    // F6: Prune clears expired presence after 60s TTL.
    now = 91_000
    store.pruneExpiredPresence()
    expect(store.getSnapshot().sources[0]?.counterpartPresence).toBeNull()
  })
})

describe('GroupMemberPresenceStore ephemeral lifecycle & TTL', () => {
  const groupSource = { sourceRef: 'grp-ref-1', sourceKey: 'grp-key-1', kind: 'group_chat' as const }

  it('preserves original per-member timestamp on partial failure so member A expires at 60s while refreshed B remains', async () => {
    vi.useFakeTimers()
    let now = 10_000
    let call = 0
    const fetchPresence = vi.fn(async (_src: string, _refs: readonly string[]): Promise<ArkmeGroupMemberPresenceBatch> => {
      call += 1
      if (call === 1) {
        return {
          displayMode: 'full',
          items: {
            mA: { tier: 'online', activityBucket: 'now' },
            mB: { tier: 'online', activityBucket: 'now' },
          },
          failedMemberRefs: [],
        }
      }
      // Second call at +45s: mA chunk fails, mB chunk succeeds.
      return {
        displayMode: 'full',
        items: { mB: { tier: 'push_reachable', activityBucket: 'today' } },
        failedMemberRefs: ['mA'],
      }
    })
    const store = new GroupMemberPresenceStore({ fetchPresence, now: () => now })
    store.activateAccount('test:100')
    const listener = vi.fn()
    const unsub = store.subscribe('test:100', groupSource, listener)
    store.syncMembers('test:100', groupSource, [makeMember('self', { isSelf: true }), makeMember('mA'), makeMember('mB')])
    await vi.advanceTimersByTimeAsync(1)
    expect(fetchPresence).toHaveBeenCalledTimes(1)
    expect(fetchPresence.mock.calls[0]![1]).toEqual(['mA', 'mB'])
    expect(store.get('test:100', groupSource).get('mA')?.tier).toBe('online')
    expect(store.get('test:100', groupSource).get('mB')?.tier).toBe('online')

    // Advance 45s -> second refresh runs; mA fails (keeps original timestamp 10_000), mB refreshes at 55_000.
    now = 55_000
    await vi.advanceTimersByTimeAsync(45_000)
    expect(fetchPresence).toHaveBeenCalledTimes(2)
    expect(store.get('test:100', groupSource).get('mA')?.tier).toBe('online')
    expect(store.get('test:100', groupSource).get('mB')?.tier).toBe('push_reachable')

    // At T=10_000 + 59_000 = 69_000, mA is still within 60s TTL.
    now = 69_000
    await vi.advanceTimersByTimeAsync(14_000)
    expect(store.get('test:100', groupSource).get('mA')?.tier).toBe('online')

    // At T=10_000 + 61_000 = 71_000, mA MUST expire while mB (updated at 55_000) remains visible!
    now = 71_000
    await vi.advanceTimersByTimeAsync(2_000)
    expect(store.get('test:100', groupSource).has('mA')).toBe(false)
    expect(store.get('test:100', groupSource).get('mB')?.tier).toBe('push_reachable')
    unsub()
  })

  it('keeps independent expiryTimer alive when a 45s refresh hangs past 60s', async () => {
    vi.useFakeTimers()
    let now = 1_000
    let call = 0
    let resolveHanging: ((value: ArkmeGroupMemberPresenceBatch) => void) | undefined
    const fetchPresence = vi.fn(async (): Promise<ArkmeGroupMemberPresenceBatch> => {
      call += 1
      if (call === 1) {
        return { displayMode: 'full', items: { mA: { tier: 'online', activityBucket: 'now' } }, failedMemberRefs: [] }
      }
      return await new Promise<ArkmeGroupMemberPresenceBatch>(resolve => { resolveHanging = resolve })
    })
    const store = new GroupMemberPresenceStore({ fetchPresence, now: () => now })
    store.activateAccount('test:100')
    const unsub = store.subscribe('test:100', groupSource, vi.fn())
    store.syncMembers('test:100', groupSource, [makeMember('mA')])
    await vi.advanceTimersByTimeAsync(1)
    expect(store.get('test:100', groupSource).get('mA')?.tier).toBe('online')

    // T+45s starts hanging refresh (never settles before T+61s).
    now = 46_000
    await vi.advanceTimersByTimeAsync(45_000)
    expect(fetchPresence).toHaveBeenCalledTimes(2)
    expect(store.get('test:100', groupSource).get('mA')?.tier).toBe('online')

    // T+61s: independent expiry timer must fire and clear mA even while 45s refresh is in flight!
    now = 62_000
    await vi.advanceTimersByTimeAsync(16_000)
    expect(store.get('test:100', groupSource).size).toBe(0)
    resolveHanging?.({ displayMode: 'full', items: {}, failedMemberRefs: [] })
    unsub()
  })

  it('clears on background, drawer close, member removal, display_mode=off, auth error, and skips team_delegation', async () => {
    vi.useFakeTimers()
    let now = 1_000
    let resolveInFlight: ((value: ArkmeGroupMemberPresenceBatch) => void) | undefined
    const fetchPresence = vi.fn(async () => await new Promise<ArkmeGroupMemberPresenceBatch>(resolve => { resolveInFlight = resolve }))
    const store = new GroupMemberPresenceStore({ fetchPresence, now: () => now })
    store.activateAccount('test:100')

    // team_delegation group must never trigger fetchPresence.
    const delegated = { ...groupSource, accessKind: 'team_delegation' as const }
    const unsubDelegated = store.subscribe('test:100', delegated, vi.fn())
    store.syncMembers('test:100', delegated, [makeMember('m1')])
    await vi.advanceTimersByTimeAsync(10)
    expect(fetchPresence).not.toHaveBeenCalled()
    unsubDelegated()

    // Member removed while request is in flight cannot be resurrected on resolve.
    const unsub = store.subscribe('test:100', groupSource, vi.fn())
    store.syncMembers('test:100', groupSource, [makeMember('m1'), makeMember('m2')])
    await vi.advanceTimersByTimeAsync(1)
    store.removeMember('test:100', groupSource, 'm1')
    resolveInFlight?.({
      displayMode: 'full',
      items: {
        m1: { tier: 'online', activityBucket: 'now' },
        m2: { tier: 'online', activityBucket: 'now' },
      },
      failedMemberRefs: [],
    })
    await vi.advanceTimersByTimeAsync(1)
    expect(store.get('test:100', groupSource).has('m1')).toBe(false)
    expect(store.get('test:100', groupSource).get('m2')?.tier).toBe('online')

    // Going background clears immediately.
    store.setForeground(false)
    expect(store.get('test:100', groupSource).size).toBe(0)
    store.setForeground(true)

    // Returning display_mode=off clears immediately.
    now = 50_000
    await vi.advanceTimersByTimeAsync(1)
    resolveInFlight?.({ displayMode: 'off', items: {}, failedMemberRefs: [] })
    await vi.advanceTimersByTimeAsync(1)
    expect(store.get('test:100', groupSource).size).toBe(0)

    // Unsubscribing (drawer close) cleans up.
    unsub()
    expect(store.get('test:100', groupSource).size).toBe(0)
  })

  it('guards unsubscribe identity race (F3), throttles transient failure retries (F4), honors force follow-up (F10), and clears on ArkmeClientError auth code', async () => {
    vi.useFakeTimers()
    let now = 1_000
    let mode: 'fail' | 'hang' | 'auth403' | 'ok' = 'fail'
    let resolveHanging: ((value: ArkmeGroupMemberPresenceBatch) => void) | undefined
    const fetchPresence = vi.fn(async (): Promise<ArkmeGroupMemberPresenceBatch> => {
      if (mode === 'fail') throw new Error('temporary network outage')
      if (mode === 'auth403') throw Object.assign(new Error('forbidden'), { body: { code: 'auth-http-403' } })
      if (mode === 'hang') return await new Promise<ArkmeGroupMemberPresenceBatch>(resolve => { resolveHanging = resolve })
      return { displayMode: 'full', items: { m1: { tier: 'online', activityBucket: 'now' } }, failedMemberRefs: [] }
    })
    const store = new GroupMemberPresenceStore({ fetchPresence, now: () => now })
    store.activateAccount('test:100')

    // F4: transient failure should NOT retry on repeated syncMembers calls with fresh array refs.
    const unsub1 = store.subscribe('test:100', groupSource, vi.fn())
    store.syncMembers('test:100', groupSource, [makeMember('m1')])
    await vi.advanceTimersByTimeAsync(1)
    expect(fetchPresence).toHaveBeenCalledTimes(1)
    store.syncMembers('test:100', groupSource, [makeMember('m1', { recordCount: 4 })])
    store.syncMembers('test:100', groupSource, [makeMember('m1', { recordCount: 5 })])
    await vi.advanceTimersByTimeAsync(10)
    expect(fetchPresence).toHaveBeenCalledTimes(1)

    // F3: old unsubscribe after account bounce A -> undefined -> A must NOT delete the rebuilt entry.
    store.activateAccount(undefined)
    store.activateAccount('test:100')
    mode = 'ok'
    const unsub2 = store.subscribe('test:100', groupSource, vi.fn())
    store.syncMembers('test:100', groupSource, [makeMember('m1')])
    await vi.advanceTimersByTimeAsync(1)
    expect(store.get('test:100', groupSource).get('m1')?.tier).toBe('online')
    // Now stale unsub1 fires -> MUST leave rebuilt entry intact!
    unsub1()
    expect(store.get('test:100', groupSource).get('m1')?.tier).toBe('online')

    // F10: refreshActive() (force) while a fetch is in flight runs one follow-up after it settles.
    mode = 'hang'
    now = 50_000
    const beforeForceCalls = fetchPresence.mock.calls.length
    await vi.advanceTimersByTimeAsync(45_000)
    expect(fetchPresence).toHaveBeenCalledTimes(beforeForceCalls + 1)
    store.refreshActive()
    mode = 'ok'
    resolveHanging?.({ displayMode: 'full', items: { m1: { tier: 'online', activityBucket: 'now' } }, failedMemberRefs: [] })
    await vi.advanceTimersByTimeAsync(1)
    expect(fetchPresence).toHaveBeenCalledTimes(beforeForceCalls + 2)

    // ArkmeClientError-shaped body.code='auth-http-403' clears immediately.
    mode = 'auth403'
    now = 100_000
    await vi.advanceTimersByTimeAsync(45_000)
    expect(store.get('test:100', groupSource).size).toBe(0)
    unsub2()
  })
})

describe('Desktop presence UI across 3 lists', () => {
  it('renders ArkmePresenceDot with exact colors for online/push_reachable and hides uncertain', () => {
    const htmlOnline = renderToStaticMarkup(<ArkmePresenceDot presence={{ tier: 'online', activityBucket: 'now' }} />)
    expect(htmlOnline).toContain('data-arkme-presence-dot="online"')
    expect(htmlOnline).toContain('background:#22c55e')
    expect(htmlOnline).toContain('title="在线"')
    expect(htmlOnline).toContain('class="arkme-presence-dot"')

    const htmlReachable = renderToStaticMarkup(<ArkmePresenceDot presence={{ tier: 'push_reachable', activityBucket: 'today' }} />)
    expect(htmlReachable).toContain('data-arkme-presence-dot="push_reachable"')
    expect(htmlReachable).toContain('background:#38bdf8')
    expect(htmlReachable).toContain('title="今日活跃 · 可收通知"')

    const htmlUncertain = renderToStaticMarkup(<ArkmePresenceDot presence={{ tier: 'uncertain', activityBucket: 'none' }} />)
    expect(htmlUncertain).toBe('')
  })

  it('renders dot outside clipped avatar + trailing label only on registered contact rows in Contacts List', () => {
    const contactOnline: ArkmeDirectoryItem = {
      kind: 'contact', contactRef: 'c-1', displayName: 'Alice', nickname: 'Alice', remark: '', letter: 'A',
      counterpartPresence: { tier: 'online', activityBucket: 'now' },
    }
    const html1 = renderToStaticMarkup(<DirectoryItemRow item={contactOnline} selected={false} onOpenGroup={vi.fn()} onOpenBot={vi.fn()} onSelect={vi.fn()} />)
    expect(html1).toContain('class="arkme-contact-directory-avatar-wrap"')
    // Dot must sit AFTER the closing </span> of .arkme-contact-directory-avatar (not clipped inside it).
    expect(html1).toMatch(/class="arkme-contact-directory-avatar">.*?<\/span><span class="arkme-presence-dot" data-arkme-presence-dot="online"/)
    expect(html1).toContain('data-arkme-contact-presence-label="online">在线</span>')
    expect(html1).toContain('arkme-contact-directory-presence is-online')

    const contactPushToday: ArkmeDirectoryItem = {
      kind: 'contact', contactRef: 'c-2', displayName: 'Bob', nickname: 'Bob', remark: '', letter: 'B',
      counterpartPresence: { tier: 'push_reachable', activityBucket: 'today' },
    }
    const html2 = renderToStaticMarkup(<DirectoryItemRow item={contactPushToday} selected={false} onOpenGroup={vi.fn()} onOpenBot={vi.fn()} onSelect={vi.fn()} />)
    expect(html2).toContain('data-arkme-presence-dot="push_reachable"')
    expect(html2).toContain('data-arkme-contact-presence-label="push_reachable">今日活跃</span>')

    const contactPushOther: ArkmeDirectoryItem = {
      kind: 'contact', contactRef: 'c-3', displayName: 'Carol', nickname: 'Carol', remark: '', letter: 'C',
      counterpartPresence: { tier: 'push_reachable', activityBucket: 'recent_15d' },
    }
    const html3 = renderToStaticMarkup(<DirectoryItemRow item={contactPushOther} selected={false} onOpenGroup={vi.fn()} onOpenBot={vi.fn()} onSelect={vi.fn()} />)
    expect(html3).toContain('data-arkme-contact-presence-label="push_reachable">可收通知</span>')

    const contactUncertain: ArkmeDirectoryItem = {
      kind: 'contact', contactRef: 'c-4', displayName: 'Dave', nickname: 'Dave', remark: '', letter: 'D',
      counterpartPresence: { tier: 'uncertain', activityBucket: 'none' },
    }
    const html4 = renderToStaticMarkup(<DirectoryItemRow item={contactUncertain} selected={false} onOpenGroup={vi.fn()} onOpenBot={vi.fn()} onSelect={vi.fn()} />)
    expect(html4).not.toContain('data-arkme-presence-dot')
    expect(html4).not.toContain('data-arkme-contact-presence-label')

    const groupRow: ArkmeDirectoryItem = { kind: 'group', sourceRef: 'g-1', displayName: 'Group' }
    const html5 = renderToStaticMarkup(<DirectoryItemRow item={groupRow} selected={false} onOpenGroup={vi.fn()} onOpenBot={vi.fn()} onSelect={vi.fn()} />)
    expect(html5).not.toContain('data-arkme-presence-dot')
    expect(html5).not.toContain('data-arkme-contact-presence-label')
  })

  it('renders presence dot on active non-self GroupMemberRow only, never self/removed/bot', () => {
    const htmlActive = renderToStaticMarkup(<GroupMemberRow
      member={makeMember('m-active')}
      presence={{ tier: 'online', activityBucket: 'now' }}
      onMemberOpen={vi.fn()}
      onMemberContextMenu={vi.fn()}
    />)
    expect(htmlActive).toContain('data-arkme-member-avatar="true"')
    expect(htmlActive).toContain('data-arkme-presence-dot="online"')

    const htmlSelf = renderToStaticMarkup(<GroupMemberRow
      member={makeMember('m-self', { isSelf: true })}
      presence={{ tier: 'online', activityBucket: 'now' }}
      onMemberOpen={vi.fn()}
      onMemberContextMenu={vi.fn()}
    />)
    expect(htmlSelf).not.toContain('data-arkme-presence-dot')

    const htmlRemoved = renderToStaticMarkup(<GroupMemberRow
      member={makeMember('m-removed', { status: 'removed' })}
      presence={{ tier: 'online', activityBucket: 'now' }}
      onMemberOpen={vi.fn()}
      onMemberContextMenu={vi.fn()}
    />)
    expect(htmlRemoved).not.toContain('data-arkme-presence-dot')

    const htmlBot = renderToStaticMarkup(<GroupBotRow bot={{ botRef: 'b-1', name: 'Helper', directoryKey: 'b-1' } as never} />)
    expect(htmlBot).not.toContain('data-arkme-presence-dot')
  })

  it('silently refreshes Contacts List every 45s while visible (F1/F5) and hides expired (>60s) presence (F6)', async () => {
    vi.useFakeTimers()
    vi.setSystemTime(100_000)
    let contactsCalls = 0
    const loadPage = vi.fn(async (section: ArkmeDirectorySectionKind): Promise<ArkmeDirectoryPage> => {
      if (section !== 'contacts') {
        return { section, items: [], total: 0, hasMore: false }
      }
      contactsCalls += 1
      return {
        section: 'contacts',
        items: [{
          kind: 'contact',
          contactRef: 'c-live',
          displayName: 'Alice',
          nickname: 'Alice',
          remark: '',
          letter: 'A',
          counterpartPresence: contactsCalls === 1 ? { tier: 'online', activityBucket: 'now' } : null,
          presenceObservedAtMillis: Date.now(),
        }],
        total: 1,
        hasMore: false,
      }
    })
    let renderer!: ReturnType<typeof create>
    await act(async () => {
      renderer = create(<ContactDirectorySurface
        accountKey="test:100"
        active={true}
        loadPage={loadPage}
        onSelect={vi.fn()}
        onOpenGroup={vi.fn()}
        onOpenBot={vi.fn()}
      />)
    })
    await act(async () => { await Promise.resolve() })
    expect(contactsCalls).toBe(1)

    // Advance 45s while staying visible -> silent periodic refresh triggers and updates status to offline/null.
    await act(async () => {
      await vi.advanceTimersByTimeAsync(45_000)
    })
    expect(contactsCalls).toBe(2)
    await act(async () => { renderer.unmount() })

    // Expired contact row (>60s old presenceObservedAtMillis) must hide dot and trailing label.
    const staleContact: ArkmeDirectoryItem = {
      kind: 'contact',
      contactRef: 'c-stale',
      displayName: 'Stale',
      nickname: 'Stale',
      remark: '',
      letter: 'S',
      counterpartPresence: { tier: 'online', activityBucket: 'now' },
      presenceObservedAtMillis: Date.now() - 61_000,
    }
    const htmlStale = renderToStaticMarkup(<DirectoryItemRow item={staleContact} selected={false} onOpenGroup={vi.fn()} onOpenBot={vi.fn()} onSelect={vi.fn()} />)
    expect(htmlStale).not.toContain('data-arkme-presence-dot')
    expect(htmlStale).not.toContain('data-arkme-contact-presence-label')
  })

  it('expires staggered contacts sequentially across 60s TTL even when silent refreshes keep failing (R2 F1)', async () => {
    vi.useFakeTimers()
    vi.setSystemTime(100_000)
    let contactsCalls = 0
    const loadPage = vi.fn(async (section: ArkmeDirectorySectionKind): Promise<ArkmeDirectoryPage> => {
      if (section !== 'contacts') return { section, items: [], total: 0, hasMore: false }
      contactsCalls += 1
      if (contactsCalls > 1) throw new Error('offline')
      return {
        section: 'contacts',
        items: [
          {
            kind: 'contact', contactRef: 'c-early', displayName: 'Alice', nickname: 'Alice', remark: '', letter: 'A',
            counterpartPresence: { tier: 'online', activityBucket: 'now' },
            presenceObservedAtMillis: 100_000,
          },
          {
            kind: 'contact', contactRef: 'c-late', displayName: 'Bob', nickname: 'Bob', remark: '', letter: 'B',
            counterpartPresence: { tier: 'push_reachable', activityBucket: 'today' },
            presenceObservedAtMillis: 115_000,
          },
        ],
        total: 2,
        hasMore: false,
      }
    })
    let renderer!: ReturnType<typeof create>
    await act(async () => {
      renderer = create(<ContactDirectorySurface
        accountKey="test:100"
        active={true}
        loadPage={loadPage}
        onSelect={vi.fn()}
        onOpenGroup={vi.fn()}
        onOpenBot={vi.fn()}
      />)
    })
    await act(async () => { await Promise.resolve() })
    const countDots = () => renderer.root.findAll(node => node.props?.['data-arkme-presence-dot'] !== undefined).length
    expect(countDots()).toBe(2)

    // Advance 61s (to 161_000): silent 45s refresh rejected; c-early (100_000) expires, c-late (115_000) still fresh.
    await act(async () => { await vi.advanceTimersByTimeAsync(61_000) })
    expect(countDots()).toBe(1)

    // Advance another 16s (to 177_000): c-late (115_000 + 60_000 = 175_000) MUST also expire via rescheduled timer!
    await act(async () => { await vi.advanceTimersByTimeAsync(16_000) })
    expect(countDots()).toBe(0)
    await act(async () => { renderer.unmount() })
  })

  it('wires Conversation List dot gating and circular corner-shape CSS', () => {
    const workspace = readFileSync(join(root, 'src/client/ArkmeVirtualWorkspace.tsx'), 'utf8')
    const css = readFileSync(join(root, 'src/client/redesign/arkme-redesign.css'), 'utf8')
    expect(workspace).toContain("source.kind === 'private_chat' && source.directMessageAdmissionApplicable !== false")
    expect(workspace).toContain('effectiveArkmeCounterpartPresence(source.counterpartPresence, source.presenceObservedAtMillis)')
    expect(css).toContain('.arkme-presence-dot { corner-shape: round; }')
    expect(css).toContain('.arkme-contact-directory-avatar-wrap')
  })
})
