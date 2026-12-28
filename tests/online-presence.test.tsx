import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { renderToStaticMarkup } from 'react-dom/server'
import { act, create } from 'react-test-renderer'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { ArkmePresenceDot } from '../src/client/ArkmePresenceDot.js'
import { GroupBotRow, GroupMemberRow } from '../src/client/ArkmeGroupChatControls.js'
import { ArkmeChatDirectoryStore } from '../src/client/chat-directory-store.js'
import { GroupMemberPresenceStore, arkmeGroupMemberPresence } from '../src/client/group-member-presence-store.js'
import { TeamMemberPresenceStore, arkmeTeamMemberPresence } from '../src/client/team-member-presence-store.js'
import { ArkmeMessageReadReceipt } from '../src/client/ArkmeMessageReadReceipt.js'
import { arkmeMessageReadReceipts } from '../src/client/message-read-receipt-store.js'
import { arkmeConversationMembers } from '../src/client/conversation-members-store.js'
import { arkmeAuthStore } from '../src/client/auth-store.js'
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
    expect(css).toContain('.arkme-team-member-avatar-wrap')
  })

  it('shares group presence across timeline and receipt consumers, negative-caches absent senders, and notifies only changed members', async () => {
    vi.useFakeTimers()
    let now = 500_000
    const fetchedBatches: string[][] = []
    const fetchPresence = vi.fn(async (_sourceRef: string, memberRefs: readonly string[]) => {
      fetchedBatches.push([...memberRefs])
      return {
        displayMode: 'full',
        items: memberRefs.includes('m-alice')
          ? { 'm-alice': { tier: 'online' as const, activityBucket: 'now' as const } }
          : {},
        failedMemberRefs: [],
      }
    })
    const store = new GroupMemberPresenceStore({ fetchPresence, now: () => now })
    const source: ArkmeSourceItem = { sourceRef: 'grp-shared-ref', sourceKey: 'grp-shared', kind: 'group_chat', displayName: '共享群' }
    store.activateAccount('test:100')

    const aliceListener = vi.fn()
    const bobListener = vi.fn()
    const unsubAlice = store.subscribeMember('test:100', source, 'm-alice', aliceListener)
    const unsubBob = store.subscribeMember('test:100', source, 'm-bob', bobListener)

    // Timeline consumer registers Alice (online) and Bob (absent/exited).
    store.syncConsumer('test:100', source, 'timeline', ['m-alice', 'm-bob'], { priority: 2, debounceMs: 0 })
    await Promise.resolve(); await Promise.resolve()
    expect(fetchPresence).toHaveBeenCalledTimes(1)
    expect(aliceListener).toHaveBeenCalledTimes(1)
    expect(bobListener).toHaveBeenCalledTimes(0)
    expect(store.getMember('test:100', source, 'm-alice')?.tier).toBe('online')
    expect(store.getMember('test:100', source, 'm-bob')).toBeUndefined()

    // Receipt consumer opens with Alice & Bob: both are covered (Alice cached, Bob negative-cached) -> 0 extra fetches!
    store.syncConsumer('test:100', source, 'receipt:m1', ['m-alice', 'm-bob'], { priority: 1, debounceMs: 0 })
    await Promise.resolve(); await Promise.resolve()
    expect(fetchPresence).toHaveBeenCalledTimes(1)

    // Closing receipt keeps timeline cache warm.
    store.unregisterConsumer('test:100', source, 'receipt:m1')
    expect(store.getMember('test:100', source, 'm-alice')?.tier).toBe('online')

    // Adding an uncovered sender triggers incremental fetch for only that sender.
    store.syncConsumer('test:100', source, 'timeline', ['m-alice', 'm-bob', 'm-carol'], { priority: 2, debounceMs: 0 })
    await Promise.resolve(); await Promise.resolve()
    expect(fetchPresence).toHaveBeenCalledTimes(2)
    expect(fetchedBatches[1]).toEqual(['m-carol'])
    expect(aliceListener).toHaveBeenCalledTimes(1)

    // Unregistering all consumers and listeners cleans up.
    store.unregisterConsumer('test:100', source, 'timeline')
    unsubAlice()
    unsubBob()
    expect(store.getMember('test:100', source, 'm-alice')).toBeUndefined()
  })

  it('handles TeamMemberPresenceStore scope_revoked, 1001 clear, 1002 TTL preservation, and per-member notifications', async () => {
    vi.useFakeTimers()
    let now = 700_000
    let mode: 'ok' | '1002' | 'revoked' | '1001' = 'ok'
    const fetchPresence = vi.fn(async () => {
      if (mode === '1002') throw Object.assign(new Error('busy'), { code: 'arkme-code-1002', status: 503 })
      if (mode === '1001') throw Object.assign(new Error('invalid'), { code: 'arkme-code-1001', status: 400 })
      if (mode === 'revoked') return { displayMode: 'full', scopeRevoked: true, items: {}, failedMemberRefs: [] }
      return {
        displayMode: 'full',
        items: { 'ref-p1': { tier: 'push_reachable' as const, activityBucket: 'today' as const } },
        failedMemberRefs: [],
      }
    })
    const store = new TeamMemberPresenceStore({ fetchPresence, now: () => now })
    store.activateAccount('test:100')

    const flushMicrotasks = async () => {
      for (let i = 0; i < 6; i += 1) await Promise.resolve()
    }
    const p1Listener = vi.fn()
    const unsubP1 = store.subscribeMember('test:100', 'team-key-1', 'person-1', p1Listener)
    store.syncConsumer('test:100', 'team-key-1', 'timeline:c1', [
      { personKey: 'person-1', targetRef: 'ref-p1', teamRef: 't-ref-1', conversationRef: 'conv-ref-1' },
    ], { priority: 2, debounceMs: 0 })
    await flushMicrotasks()
    expect(store.getMember('test:100', 'team-key-1', 'person-1')?.tier).toBe('push_reachable')
    expect(p1Listener).toHaveBeenCalledTimes(1)

    // Transient 1002 at +46s preserves unexpired entry (<60s) with original timestamp.
    mode = '1002'
    now += 46_000
    await vi.advanceTimersByTimeAsync(46_000)
    expect(store.getMember('test:100', 'team-key-1', 'person-1')?.tier).toBe('push_reachable')

    // Advancing past original 60s TTL (+15s -> total 61s) prunes the entry.
    now += 15_000
    await vi.advanceTimersByTimeAsync(15_000)
    expect(store.getMember('test:100', 'team-key-1', 'person-1')).toBeUndefined()

    // Re-hydrate then verify authoritative scope_revoked clears immediately.
    mode = 'ok'
    store.syncConsumer('test:100', 'team-key-1', 'receipt:m1', [
      { personKey: 'person-1', targetRef: 'ref-p1', teamRef: 't-ref-1', conversationRef: 'conv-ref-1' },
    ], { priority: 1, debounceMs: 0 })
    await flushMicrotasks()
    expect(store.getMember('test:100', 'team-key-1', 'person-1')?.tier).toBe('push_reachable')

    mode = 'revoked'
    store.refreshActive()
    await flushMicrotasks()
    expect(store.getMember('test:100', 'team-key-1', 'person-1')).toBeUndefined()

    // Reset revoked & test authoritative 1001 clear.
    mode = 'ok'
    store.syncConsumer('test:100', 'team-key-1', 'receipt:m1', [
      { personKey: 'person-1', targetRef: 'ref-p1', teamRef: 't-ref-1', conversationRef: 'conv-ref-1' },
    ], { priority: 1, debounceMs: 0, resetRevoked: true })
    await flushMicrotasks()
    expect(store.getMember('test:100', 'team-key-1', 'person-1')?.tier).toBe('push_reachable')

    mode = '1001'
    store.refreshActive()
    await flushMicrotasks()
    expect(store.getMember('test:100', 'team-key-1', 'person-1')).toBeUndefined()

    store.unregisterConsumer('test:100', 'team-key-1', 'timeline:c1')
    store.unregisterConsumer('test:100', 'team-key-1', 'receipt:m1')
    unsubP1()
  })

  it('keeps 45s periodic full refresh anchored across incremental fetches, retains cache across receipt close/reopen, and clears on auth-http-401', async () => {
    vi.useFakeTimers()
    let now = 800_000
    const fetchedGroupBatches: string[][] = []
    let groupErrorCode: string | undefined
    const fetchGroupPresence = vi.fn(async (_sourceRef: string, memberRefs: string[]) => {
      fetchedGroupBatches.push(memberRefs)
      if (groupErrorCode) throw Object.assign(new Error('auth expired'), { code: groupErrorCode })
      const items: Record<string, { tier: 'online'; activityBucket: 'now' }> = {}
      for (const ref of memberRefs) items[ref] = { tier: 'online', activityBucket: 'now' }
      return { displayMode: 'full', items, failedMemberRefs: [] }
    })
    const groupStore = new GroupMemberPresenceStore({ fetchPresence: fetchGroupPresence, now: () => now })
    const source: ArkmeSourceItem = { sourceRef: 'grp-anchor-ref', sourceKey: 'grp-anchor', kind: 'group_chat', displayName: '长对话群' }
    groupStore.activateAccount('test:100')
    const flushMicrotasks = async () => {
      for (let i = 0; i < 6; i += 1) await Promise.resolve()
    }

    // t=0: timeline hydrates A.
    groupStore.syncConsumer('test:100', source, 'timeline', ['m-a'], { priority: 2, debounceMs: 0 })
    await flushMicrotasks()
    expect(groupStore.getMember('test:100', source, 'm-a')?.tier).toBe('online')
    expect(fetchedGroupBatches).toEqual([['m-a']])

    // t=+30s: incremental fetch for newly arrived B must NOT postpone A's 45s periodic full refresh.
    now += 30_000
    await vi.advanceTimersByTimeAsync(30_000)
    groupStore.syncConsumer('test:100', source, 'timeline', ['m-a', 'm-b'], { priority: 2, debounceMs: 0 })
    await flushMicrotasks()
    expect(fetchedGroupBatches).toEqual([['m-a'], ['m-b']])

    // t=+45s (15s after B's incremental fetch): periodic full refresh fires for BOTH [m-a, m-b], keeping A alive past t=60s!
    now += 15_000
    await vi.advanceTimersByTimeAsync(15_000)
    await flushMicrotasks()
    expect(fetchedGroupBatches).toHaveLength(3)
    expect(fetchedGroupBatches[2]).toEqual(['m-a', 'm-b'])

    now += 20_000
    await vi.advanceTimersByTimeAsync(20_000)
    expect(groupStore.getMember('test:100', source, 'm-a')?.tier).toBe('online')

    // Receipt consumer opens with C, closes, timeline triggers incremental D, then receipt reopens with C:
    // C stays warm in cache without requiring a re-fetch until TTL expires.
    groupStore.syncConsumer('test:100', source, 'receipt:m1', ['m-c'], { priority: 1, debounceMs: 0 })
    await flushMicrotasks()
    expect(groupStore.getMember('test:100', source, 'm-c')?.tier).toBe('online')
    const callsBeforeClose = fetchGroupPresence.mock.calls.length
    groupStore.unregisterConsumer('test:100', source, 'receipt:m1')
    groupStore.syncConsumer('test:100', source, 'timeline', ['m-a', 'm-b', 'm-d'], { priority: 2, debounceMs: 0 })
    await flushMicrotasks()
    expect(fetchGroupPresence).toHaveBeenCalledTimes(callsBeforeClose + 1)
    expect(fetchedGroupBatches.at(-1)).toEqual(['m-d'])
    // Reopen receipt with C: immediately cached, 0 extra fetches.
    groupStore.syncConsumer('test:100', source, 'receipt:m1', ['m-c'], { priority: 1, debounceMs: 0 })
    await flushMicrotasks()
    expect(fetchGroupPresence).toHaveBeenCalledTimes(callsBeforeClose + 1)
    expect(groupStore.getMember('test:100', source, 'm-c')?.tier).toBe('online')

    // Serialized auth-http-401 error (code-only, no numeric status) immediately clears group cache.
    groupErrorCode = 'auth-http-401'
    groupStore.refreshActive()
    await flushMicrotasks()
    expect(groupStore.getMember('test:100', source, 'm-a')).toBeUndefined()
    expect(groupStore.getMember('test:100', source, 'm-c')).toBeUndefined()

    groupStore.unregisterConsumer('test:100', source, 'receipt:m1')
    groupStore.unregisterConsumer('test:100', source, 'timeline')

    // Verify TeamMemberPresenceStore also clears immediately on serialized auth-http-403 (code-only) and preserves 45s anchor.
    let teamErr: string | undefined
    const fetchedTeamBatches: string[][] = []
    const teamStore = new TeamMemberPresenceStore({
      fetchPresence: async request => {
        fetchedTeamBatches.push([...request.targetRefs])
        if (teamErr) throw Object.assign(new Error('forbidden'), { code: teamErr })
        const items: Record<string, { tier: 'push_reachable'; activityBucket: 'today' }> = {}
        for (const ref of request.targetRefs) items[ref] = { tier: 'push_reachable', activityBucket: 'today' }
        return { displayMode: 'full', items, failedMemberRefs: [] }
      },
      now: () => now,
    })
    teamStore.activateAccount('test:100')
    teamStore.syncConsumer('test:100', 'team-anchor', 'timeline:c1', [
      { personKey: 'p-a', targetRef: 'ref-a', teamRef: 't-1', conversationRef: 'c-1' },
    ], { priority: 2, debounceMs: 0 })
    await flushMicrotasks()
    expect(teamStore.getMember('test:100', 'team-anchor', 'p-a')?.tier).toBe('push_reachable')

    now += 30_000
    await vi.advanceTimersByTimeAsync(30_000)
    teamStore.syncConsumer('test:100', 'team-anchor', 'timeline:c1', [
      { personKey: 'p-a', targetRef: 'ref-a', teamRef: 't-1', conversationRef: 'c-1' },
      { personKey: 'p-b', targetRef: 'ref-b', teamRef: 't-1', conversationRef: 'c-1' },
    ], { priority: 2, debounceMs: 0 })
    await flushMicrotasks()
    expect(fetchedTeamBatches).toEqual([['ref-a'], ['ref-b']])

    now += 15_000
    await vi.advanceTimersByTimeAsync(15_000)
    await flushMicrotasks()
    expect(fetchedTeamBatches).toHaveLength(3)
    expect(fetchedTeamBatches[2]).toEqual(['ref-a', 'ref-b'])

    teamErr = 'auth-http-403'
    teamStore.refreshActive()
    await flushMicrotasks()
    expect(teamStore.getMember('test:100', 'team-anchor', 'p-a')).toBeUndefined()
    // Reconnect recovery (`refreshActive`) clears disabled and re-hydrates mounted team consumers.
    teamErr = undefined
    teamStore.refreshActive()
    await flushMicrotasks()
    expect(teamStore.getMember('test:100', 'team-anchor', 'p-a')?.tier).toBe('push_reachable')
    teamStore.unregisterConsumer('test:100', 'team-anchor', 'timeline:c1')

    // Multi-group TeamMemberPresenceStore stops immediately on ANY non-active displayMode (not just literal 'off').
    let multiCalls = 0
    const multiGroupStore = new TeamMemberPresenceStore({
      fetchPresence: async request => {
        multiCalls += 1
        if (multiCalls === 1) {
          return { displayMode: 'disabled', items: {}, failedMemberRefs: [] }
        }
        const items: Record<string, { tier: 'online'; activityBucket: 'now' }> = {}
        for (const ref of request.targetRefs) items[ref] = { tier: 'online', activityBucket: 'now' }
        return { displayMode: 'full', items, failedMemberRefs: [] }
      },
      now: () => now,
    })
    multiGroupStore.activateAccount('test:100')
    multiGroupStore.syncConsumer('test:100', 'team-multi', 'timeline:c1', [
      { personKey: 'p-1', targetRef: 'ref-1', teamRef: 't-1', conversationRef: 'c-1' },
      { personKey: 'p-2', targetRef: 'ref-2', teamRef: 't-1', conversationRef: 'c-2' },
    ], { priority: 2, debounceMs: 0 })
    await flushMicrotasks()
    expect(multiCalls).toBe(1)
    expect(multiGroupStore.getMember('test:100', 'team-multi', 'p-1')).toBeUndefined()
    expect(multiGroupStore.getMember('test:100', 'team-multi', 'p-2')).toBeUndefined()
    multiGroupStore.unregisterConsumer('test:100', 'team-multi', 'timeline:c1')
  })

  it('keeps group timeline, team timeline, and read-receipt wiring aligned with privacy and badge collision rules', () => {
    const sidebar = `${readFileSync(join(root, 'src/client/ArkmeSidebar.tsx'), 'utf8')}\n${readFileSync(join(root, 'src/client/ConversationMessageRow.tsx'), 'utf8')}`
    const teamPanel = readFileSync(join(root, 'src/client/TeamMessagingPanel.tsx'), 'utf8')
    const receipt = readFileSync(join(root, 'src/client/ArkmeMessageReadReceipt.tsx'), 'utf8')
    expect(sidebar).toContain('item.representation === undefined')
    expect(sidebar).toContain('ArkmeGroupMemberPresenceDot')
    expect(sidebar).toContain('onOpenMember={(...args) => timelineActions.current.openMemberProfile(...args)}')
    expect(teamPanel).toContain("current.side === 'team' && m.side === 'team' && !m.own && !m.sender.isMe")
    expect(teamPanel).toContain('ArkmeTeamMemberPresenceDot')
    expect(receipt).toContain('ArkmeGroupMemberPresenceDot')
    expect(receipt).toContain('onOpenMember(memberTarget)')
    // Ensure global singletons are cleanable.
    expect(arkmeGroupMemberPresence).toBeDefined()
    expect(arkmeTeamMemberPresence).toBeDefined()
    expect(ArkmeMessageReadReceipt).toBeDefined()
    expect(arkmeMessageReadReceipts).toBeDefined()
    expect(arkmeConversationMembers).toBeDefined()
    expect(arkmeAuthStore).toBeDefined()
  })
})
