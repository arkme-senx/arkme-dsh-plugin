import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { LocalReadReceiptCache } from '../src/local-read-receipts.js'
import { ArkmeMessageReadReceiptStore } from '../src/client/message-read-receipt-store.js'
import { acquireTeamReceiptStore, clearAllTeamReceiptStores, evictTeamReceiptStore, TeamReceiptStore } from '../src/client/team-read-receipts.js'
import { readLocalChatReadReceiptsForTimeline } from '../src/services/chat-service/membership-and-reads.js'
import { shouldAdvanceConversationRead } from '../src/client/team-group-read-sync.js'
import { visibleMessageReadSequence } from '../src/client/visible-message-read.js'
import type { TeamMessage } from '../src/team-app-contract.js'

const { callMock } = vi.hoisted(() => ({ callMock: vi.fn() }))
vi.mock('../src/client/api.js', () => ({ callArkme: callMock }))

function createTempCache() {
  const dir = mkdtempSync(join(tmpdir(), 'arkme-read-receipts-'))
  const dbPath = join(dir, 'records.sqlite3')
  const db = new DatabaseSync(dbPath)
  const tx = (work: () => void) => {
    db.exec('BEGIN')
    try {
      work()
      db.exec('COMMIT')
    } catch (error) {
      db.exec('ROLLBACK')
      throw error
    }
  }
  const cache = new LocalReadReceiptCache(db, tx)
  return {
    cache,
    db,
    dbPath,
    cleanup() {
      db.close()
      rmSync(dir, { recursive: true, force: true })
    },
  }
}

afterEach(() => {
  callMock.mockReset()
  vi.useRealTimers()
  evictTeamReceiptStore('prod:11')
  evictTeamReceiptStore('prod:22')
})

describe('LocalReadReceiptCache (SQLite persistence & fail-closed boundaries)', () => {
  it('persists DM monotonic peer watermark + unread snapshots with zero writes on read', () => {
    const fixture = createTempCache()
    try {
      fixture.cache.writeChatSummaries('prod', 11, {
        conversationKind: 'private_chat',
        chatSessionUid: 'dm-11-21',
        scopeKey: 'dm-11-21',
        summaries: [
          { itemUid: 'r1', sequence: 10, readCount: 1, unreadCount: 0, totalMemberCount: 1, status: 'read' },
          { itemUid: 'r2', sequence: 11, readCount: 0, unreadCount: 1, totalMemberCount: 1, status: 'unread' },
        ],
      })

      // Open a read-only handle to prove hot-path read performs ZERO SQLite writes.
      const roDb = new DatabaseSync(fixture.dbPath, { readOnly: true })
      try {
        const roCache = Object.create(LocalReadReceiptCache.prototype) as LocalReadReceiptCache
        Object.assign(roCache, { db: roDb, transaction: () => { throw new Error('read must not start a write tx') } })
        const res = roCache.readChatReceipts('prod', 11, {
          conversationKind: 'private_chat',
          chatSessionUid: 'dm-11-21',
          scopeKey: 'dm-11-21',
          items: [
            { itemUid: 'r0', sequence: 8 },
            { itemUid: 'r1', sequence: 10 },
            { itemUid: 'r2', sequence: 11 },
          ],
        })
        expect(res.directPeerReadSequence).toBe(10)
        expect(res.summaries).toEqual([
          { itemUid: 'r0', sequence: 8, readCount: 1, unreadCount: 0, totalMemberCount: 1, status: 'read' },
          { itemUid: 'r1', sequence: 10, readCount: 1, unreadCount: 0, totalMemberCount: 1, status: 'read' },
          { itemUid: 'r2', sequence: 11, readCount: 0, unreadCount: 1, totalMemberCount: 1, status: 'unread' },
        ])
      } finally {
        roDb.close()
      }

      // Monotonic bump covers seq=11 and never regresses on smaller seq.
      fixture.cache.bumpDirectPeerWatermark('prod', 11, 'dm-11-21', 11)
      fixture.cache.bumpDirectPeerWatermark('prod', 11, 'dm-11-21', 5)
      expect(fixture.cache.readDirectPeerWatermark('prod', 11, 'dm-11-21')).toBe(11)

      // Account/environment isolation.
      expect(fixture.cache.readDirectPeerWatermark('test', 11, 'dm-11-21')).toBeUndefined()
      expect(fixture.cache.readDirectPeerWatermark('prod', 21, 'dm-11-21')).toBeUndefined()
    } finally {
      fixture.cleanup()
    }
  })

  it('isolates group & team_delegation scopes, enforces VisibleFromSeq, overwrites counts, and purges fail-closed', () => {
    const fixture = createTempCache()
    try {
      fixture.cache.writeChatSummaries('prod', 11, {
        conversationKind: 'group_chat',
        chatSessionUid: 'grp-1',
        scopeKey: 'delegated:team-42:grp-1',
        summaries: [
          { itemUid: 'g1', sequence: 5, readCount: 3, unreadCount: 2, totalMemberCount: 5, status: 'partially_read' },
          { itemUid: 'g2', sequence: 12, readCount: 4, unreadCount: 1, totalMemberCount: 5, status: 'partially_read' },
        ],
      })

      // Enforce VisibleFromSeq floor (seq=5 filtered out, seq=12 returned).
      const floored = fixture.cache.readChatReceipts('prod', 11, {
        conversationKind: 'group_chat',
        chatSessionUid: 'grp-1',
        scopeKey: 'delegated:team-42:grp-1',
        visibleFromSeq: 10,
        items: [{ itemUid: 'g1', sequence: 5 }, { itemUid: 'g2', sequence: 12 }],
      })
      expect(floored.summaries.map(item => item.itemUid)).toEqual(['g2'])

      // Server overwrite reduces count when a member leaves (never monotonically maxed).
      fixture.cache.writeChatSummaries('prod', 11, {
        conversationKind: 'group_chat',
        chatSessionUid: 'grp-1',
        scopeKey: 'delegated:team-42:grp-1',
        summaries: [
          { itemUid: 'g2', sequence: 12, readCount: 3, unreadCount: 1, totalMemberCount: 4, status: 'partially_read' },
        ],
      })
      const updated = fixture.cache.readChatReceipts('prod', 11, {
        conversationKind: 'group_chat',
        chatSessionUid: 'grp-1',
        scopeKey: 'delegated:team-42:grp-1',
        items: [{ itemUid: 'g2', sequence: 12 }],
      })
      expect(updated.summaries[0]).toMatchObject({ readCount: 3, unreadCount: 1, totalMemberCount: 4 })

      // Different scope must not see delegated scope data.
      expect(fixture.cache.readChatReceipts('prod', 11, {
        conversationKind: 'group_chat',
        chatSessionUid: 'grp-1',
        scopeKey: 'grp-1',
        items: [{ itemUid: 'g2', sequence: 12 }],
      }).summaries).toEqual([])

      // Revocation purges scope fail-closed.
      fixture.cache.purgeChatScope('prod', 11, 'delegated:team-42:grp-1')
      expect(fixture.cache.readChatReceipts('prod', 11, {
        conversationKind: 'group_chat',
        chatSessionUid: 'grp-1',
        scopeKey: 'delegated:team-42:grp-1',
        items: [{ itemUid: 'g2', sequence: 12 }],
      }).summaries).toEqual([])
    } finally {
      fixture.cleanup()
    }
  })

  it('persists team channel receipts, fences stale revisions, purges recalled messages, and denies fail-closed', () => {
    const fixture = createTempCache()
    try {
      fixture.cache.writeTeamReceipts('prod', 11, 'tc-1', 'team', {
        lastSeq: 10,
        myReadSeq: 9,
        unread: 1,
        revision: 5,
        items: [
          { messageUid: 'm1', sequence: 8, teamRead: true, advancesTeamSeen: true, visitorRead: true, advancesVisitorRead: true, summary: { read: 2, unread: 1, total: 3 } },
          { messageUid: 'm2', sequence: 9, teamRead: true, advancesTeamSeen: true, visitorRead: false, summary: { read: 1, unread: 2, total: 3 } },
          // Unverified/opposite-side row at seq=15 carrying teamRead=true MUST NOT pollute team_seen_seq.
          { messageUid: 'm-other', sequence: 15, teamRead: true, visitorRead: true },
        ],
      })

      // Older revision response must be fenced and ignored.
      fixture.cache.writeTeamReceipts('prod', 11, 'tc-1', 'team', {
        lastSeq: 8,
        myReadSeq: 5,
        unread: 3,
        revision: 3,
        items: [
          { messageUid: 'm1', sequence: 8, teamRead: false, visitorRead: false, summary: { read: 0, unread: 3, total: 3 } },
        ],
      })

      const snap = fixture.cache.readTeamReceipts('prod', 11, 'tc-1', 'team')
      expect(snap.meta?.revision).toBe(5)
      expect(snap.meta?.teamSeenSeq).toBe(9)
      expect(snap.meta?.visitorReadSeq).toBe(8)
      expect(snap.items.find(i => i.messageUid === 'm1')?.summary).toEqual({ read: 2, unread: 1, total: 3 })

      // Partial write (e.g. team.app.timeline side='team' providing only visitorRead) must NOT clobber cached teamRead=true.
      fixture.cache.writeTeamReceipts('prod', 11, 'tc-1', 'team', {
        lastSeq: 10,
        myReadSeq: 9,
        unread: 1,
        revision: 5,
        items: [
          { messageUid: 'm1', sequence: 8, visitorRead: true },
          { messageUid: 'm-partial', sequence: 10, visitorRead: false },
        ],
      })
      const afterPartial = fixture.cache.readTeamReceipts('prod', 11, 'tc-1', 'team')
      expect(afterPartial.items.find(i => i.messageUid === 'm1')?.teamRead).toBe(true)
      expect(afterPartial.items.find(i => i.messageUid === 'm-partial')?.teamRead).toBeUndefined()

      // Recalled message deleted from cache.
      fixture.cache.writeTeamReceipts('prod', 11, 'tc-1', 'team', {
        revision: 6,
        items: [{ messageUid: 'm2', recalled: true }],
      })
      expect(fixture.cache.readTeamReceipts('prod', 11, 'tc-1', 'team').items.map(i => i.messageUid).sort()).toEqual(['m-other', 'm-partial', 'm1'])

      // In-flight request ticket reserved BEFORE denyTeamConversation must be fenced and cannot clear denied=1.
      const preDenyTicket = fixture.cache.reserveTeamReceiptTicket()
      fixture.cache.denyTeamConversation('prod', 11, 'tc-1')
      const wrotePreDeny = fixture.cache.writeTeamReceipts('prod', 11, 'tc-1', 'team', {
        ticket: preDenyTicket,
        revision: 99,
        items: [{ messageUid: 'm1', sequence: 8, teamRead: true, summary: { read: 3, unread: 0, total: 3 } }],
      })
      expect(wrotePreDeny).toBe(false)
      // Unticketed write while denied must also be rejected.
      const wroteUnticketed = fixture.cache.writeTeamReceipts('prod', 11, 'tc-1', 'team', {
        revision: 100,
        items: [{ messageUid: 'm1', sequence: 8, teamRead: true }],
      })
      expect(wroteUnticketed).toBe(false)
      const denied = fixture.cache.readTeamReceipts('prod', 11, 'tc-1', 'team')
      expect(denied.meta).toBeUndefined()
      expect(denied.items).toEqual([])

      // Fresh post-reauthorization ticket reserved AFTER deny re-opens cleanly.
      const postReauthTicket = fixture.cache.reserveTeamReceiptTicket()
      const wrotePostReauth = fixture.cache.writeTeamReceipts('prod', 11, 'tc-1', 'team', {
        ticket: postReauthTicket,
        revision: 7,
        items: [{ messageUid: 'm1', sequence: 8, teamRead: true, summary: { read: 3, unread: 0, total: 3 } }],
      })
      expect(wrotePostReauth).toBe(true)
      expect(fixture.cache.readTeamReceipts('prod', 11, 'tc-1', 'team').items.find(i => i.messageUid === 'm1')?.summary).toEqual({ read: 3, unread: 0, total: 3 })

      // Account clear wipes all tables.
      fixture.cache.bumpDirectPeerWatermark('prod', 11, 'dm-x', 20)
      fixture.cache.clearUser('prod', 11)
      expect(fixture.cache.readDirectPeerWatermark('prod', 11, 'dm-x')).toBeUndefined()
    } finally {
      fixture.cleanup()
    }
  })

  it('refuses to hydrate cached receipts for unverified cacheOnly team_delegation timelines and enforces visibleFromSeq', async () => {
    const fixture = createTempCache()
    try {
      fixture.cache.writeChatSummaries('prod', 11, {
        conversationKind: 'group_chat',
        chatSessionUid: 'grp-del',
        scopeKey: 'delegated:scope-42',
        summaries: [
          { itemUid: 'below-floor', sequence: 5, readCount: 2, unreadCount: 1, totalMemberCount: 3, status: 'partially_read' },
          { itemUid: 'above-floor', sequence: 12, readCount: 3, unreadCount: 0, totalMemberCount: 3, status: 'read' },
        ],
      })
      const fakeHost = {
        runtime: { config: { environment: 'prod' }, stateStore: { readReceipts: fixture.cache } },
        source: { sourceScopeKey: async () => 'delegated:scope-42' },
      } as unknown as Parameters<typeof readLocalChatReadReceiptsForTimeline>[0]
      const delegatedSource = {
        kind: 'group_chat' as const,
        ownerRef: 'grp-del',
        groupDelegation: { teamId: '42', visibleFromSeq: 10 },
      } as unknown as Parameters<typeof readLocalChatReadReceiptsForTimeline>[1]
      const session = { userId: 11 } as Parameters<typeof readLocalChatReadReceiptsForTimeline>[2]
      const timelineItems = [
        { itemUid: 'below-floor', sequence: 5, isMe: true, status: 1 },
        { itemUid: 'above-floor', sequence: 12, isMe: true, status: 1 },
      ] as Parameters<typeof readLocalChatReadReceiptsForTimeline>[3]

      // Unverified cacheOnly read MUST return undefined (fail-closed).
      expect(await readLocalChatReadReceiptsForTimeline(fakeHost, delegatedSource, session, timelineItems, { cacheOnly: true })).toBeUndefined()

      // Authorized read filters out items below visibleFromSeq.
      const hydrated = await readLocalChatReadReceiptsForTimeline(fakeHost, delegatedSource, session, timelineItems, { cacheOnly: false })
      expect(hydrated?.summaries.map(s => s.itemUid)).toEqual(['above-floor'])
    } finally {
      fixture.cleanup()
    }
  })
})

describe('ArkmeMessageReadReceiptStore local hydration & 0-RTT DM flip', () => {
  it('renders hydrated DM read instantly with 0 network calls, refreshes DM unread & group snapshots in background, and flips DM on t=18', async () => {
    vi.useFakeTimers()
    const loadSummaries = vi.fn().mockResolvedValue({
      sourceRef: 'dm-ref',
      conversationKind: 'private_chat',
      items: [{ itemUid: 'm2', sequence: 11, readCount: 0, unreadCount: 1, totalMemberCount: 1, status: 'unread' }],
    })
    const store = new ArkmeMessageReadReceiptStore({ loadSummaries })
    store.activateAccount(11, 'prod:11')

    store.hydrateLocalCache(
      { sourceRef: 'dm-ref', sourceKey: 'dm-key', conversationKind: 'private_chat' },
      {
        directPeerReadSequence: 10,
        summaries: [
          { itemUid: 'm1', sequence: 10, readCount: 1, unreadCount: 0, totalMemberCount: 1, status: 'read' },
          { itemUid: 'm2', sequence: 11, readCount: 0, unreadCount: 1, totalMemberCount: 1, status: 'unread' },
        ],
      },
    )

    const t1 = { sourceRef: 'dm-ref', sourceKey: 'dm-key', conversationKind: 'private_chat' as const, itemUid: 'm1', sequence: 10 }
    const t0 = { sourceRef: 'dm-ref', sourceKey: 'dm-key', conversationKind: 'private_chat' as const, itemUid: 'm0', sequence: 7 }
    const t2 = { sourceRef: 'dm-ref', sourceKey: 'dm-key', conversationKind: 'private_chat' as const, itemUid: 'm2', sequence: 11 }
    const r0 = store.register(t0)
    const r1 = store.register(t1)
    const r2 = store.register(t2)
    r0.setVisible(true)
    r1.setVisible(true)
    r2.setVisible(true)

    // Both m0 (seq 7 <= watermark 10) and m1 (seq 10) are immediately ready with 0 cloud calls; m2 starts stale with cached unread!
    expect(store.get(t0)?.status).toBe('ready')
    expect(store.get(t0)?.summary?.status).toBe('read')
    expect(store.get(t1)?.status).toBe('ready')
    expect(store.get(t2)?.status).toBe('stale')
    expect(store.get(t2)?.summary?.status).toBe('unread')

    await vi.advanceTimersByTimeAsync(200)
    // Only m2 (unread) was fetched over the network; m0 & m1 skipped cloud!
    expect(loadSummaries).toHaveBeenCalledTimes(1)
    expect(loadSummaries.mock.calls[0]?.[1]).toEqual([{ itemUid: 'm2', sequence: 11 }])

    // Realtime t=18 with directPeerReadSequence=11 flips m2 immediately to ready with 0 additional network calls!
    store.invalidate('dm-key', 11, 11)
    expect(store.get(t2)?.status).toBe('ready')
    expect(store.get(t2)?.summary?.readCount).toBe(1)
    expect(store.get(t2)?.summary?.unreadCount).toBe(0)
    await vi.advanceTimersByTimeAsync(200)
    expect(loadSummaries).toHaveBeenCalledTimes(1)

    r0.dispose(); r1.dispose(); r2.dispose()
    store.activateAccount(undefined)
  })
})

describe('TeamReceiptStore LRU pool, hydration, external terminal skip & revision fence', () => {
  it('reuses pooled store across conversation switches, hydrates local cache, skips terminal external polling, and fences stale revisions', async () => {
    vi.useFakeTimers()
    const s1 = acquireTeamReceiptStore('prod:11', 'conv-A')
    const release = s1.retain()
    s1.hydrateLocal({
      teamSeenSeq: 5,
      visitorReadSeq: 0,
      revision: 10,
      items: [{ key: 'm-team', teamRead: true, summary: { read: 2, unread: 1, total: 3 } }],
    }, [{ key: 'm-ext', ref: 'm-ext', seq: 5, side: 'external', own: true } as TeamMessage])
    expect(s1.get('m-team').value?.summary).toEqual({ read: 2, unread: 1, total: 3 })
    expect(s1.get('m-ext').value?.teamRead).toBe(true)
    release()

    // Re-acquiring same conversation preserves cached state immediately.
    const s1Again = acquireTeamReceiptStore('prod:11', 'conv-A')
    expect(s1Again).toBe(s1)
    expect(s1Again.get('m-ext').value?.teamRead).toBe(true)

    // External message with teamRead===true skips redundant cloud summary fetch.
    const stopWatch = s1Again.watch({ key: 'm-ext', ref: 'm-ext', seq: 5, side: 'external', own: true } as TeamMessage)
    await vi.advanceTimersByTimeAsync(50)
    expect(callMock).not.toHaveBeenCalled()
    stopWatch()

    // Stale revision response is fenced by knownRevision (10), then triggers progressive backoff retries (150ms -> 300ms -> 1500ms) and converges.
    const s2 = new TeamReceiptStore('prod:11')
    s2.noteConversationRevision(10)
    callMock
      .mockResolvedValueOnce({
        items: [{ key: 'm-stale', teamRead: false, summary: { read: 0, unread: 3, total: 3 } }],
        lastSeq: 5,
        myReadSeq: 5,
        unread: 0,
        revision: 8,
      })
      .mockResolvedValueOnce({
        items: [{ key: 'm-stale', teamRead: false, summary: { read: 0, unread: 3, total: 3 } }],
        lastSeq: 5,
        myReadSeq: 5,
        unread: 0,
        revision: 9,
      })
      .mockResolvedValueOnce({
        items: [{ key: 'm-stale', teamRead: false, summary: { read: 0, unread: 3, total: 3 } }],
        lastSeq: 5,
        myReadSeq: 5,
        unread: 0,
        revision: 9,
      })
      .mockResolvedValueOnce({
        items: [{ key: 'm-stale', teamRead: true, summary: { read: 2, unread: 1, total: 3 } }],
        lastSeq: 5,
        myReadSeq: 5,
        unread: 0,
        revision: 10,
      })
    const stop2 = s2.watch({ key: 'm-stale', ref: 'm-stale', seq: 5, side: 'team', own: true } as TeamMessage)
    await vi.advanceTimersByTimeAsync(50)
    expect(s2.get('m-stale').value).toBeUndefined()
    await vi.advanceTimersByTimeAsync(2_100)
    expect(callMock).toHaveBeenCalledTimes(4)
    expect(s2.get('m-stale').value?.summary).toEqual({ read: 2, unread: 1, total: 3 })
    stop2()
    s2.dispose()

    // Switching accounts disposes previous account's pooled store fail-closed, and logout clearAll disposes all.
    const otherAcc = acquireTeamReceiptStore('prod:22', 'conv-B')
    expect(s1.inactive).toBe(true)
    expect(otherAcc.inactive).toBe(false)
    clearAllTeamReceiptStores()
    expect(otherAcc.inactive).toBe(true)
  })
})

describe('Desktop mark-read fixes (tall messages & stale unreadCount===0)', () => {
  it('recognizes tall partially-clipped messages whose visible overlap covers >=50% of the viewport', () => {
    const fakeRow = {
      dataset: { arkmeReadSequence: '42' },
      getBoundingClientRect: () => ({ top: 10, bottom: 900, left: 0, right: 400, width: 400, height: 890 }),
    }
    const fakeViewport = {
      clientHeight: 500,
      clientTop: 0,
      scrollTop: 0,
      scrollHeight: 1000,
      ownerDocument: { defaultView: { innerHeight: 800 } },
      getBoundingClientRect: () => ({ top: 0, bottom: 500, left: 0, right: 400, width: 400, height: 500 }),
      querySelectorAll: () => [fakeRow],
    } as unknown as HTMLElement
    expect(visibleMessageReadSequence(fakeViewport, 0)).toBe(42)
  })

  it('advances personal chat read cursor past confirmed cursor even when stale directory unreadCount is 0', () => {
    expect(shouldAdvanceConversationRead({
      readSequence: 12,
      accessKind: 'personal_membership',
      confirmedReadSequence: 10,
      unreadCount: 0,
      hasOptimisticRead: false,
      knownLatestSequence: 10,
    })).toBe(true)
    expect(shouldAdvanceConversationRead({
      readSequence: 10,
      accessKind: 'personal_membership',
      confirmedReadSequence: 10,
      unreadCount: 0,
      hasOptimisticRead: false,
      knownLatestSequence: 10,
    })).toBe(false)
  })
})
