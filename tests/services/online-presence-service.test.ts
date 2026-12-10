import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { ArkmeLocalDatabase } from '../../src/local-database.js'
import {
  applyGroupMemberPresenceBatch,
  arkmePresenceContactLabel,
  arkmePresenceDotLabel,
  isArkmePresenceDotVisible,
  mergeArkmeSourcePresence,
  parseArkmeCounterpartPresence,
  stripArkmeSourceTransientPresence,
} from '../../src/presence.js'
import { ChatService } from '../../src/services/chat-service.js'
import { ContactDirectoryService } from '../../src/services/contact-directory-service.js'
import { mergeDirectorySource } from '../../src/services/conversation-directory-service.js'
import { ArkmePluginError, type ServiceRuntime } from '../../src/services/service.js'
import { SourceService } from '../../src/services/source-service.js'
import type { ArkmeSourceItem, ArkmeSourceList } from '../../src/types.js'

const tempDirs: string[] = []

afterEach(() => {
  while (tempDirs.length > 0) {
    rmSync(tempDirs.pop()!, { recursive: true, force: true })
  }
})

function makeRuntime(overrides: Partial<ServiceRuntime> = {}): ServiceRuntime {
  const session = { userId: 100, accessToken: 'tok', refreshToken: 'ref', expiresAtMillis: Date.now() + 3_600_000 }
  return {
    config: { environment: 'test', chatMemberJoinEventsEnabled: false },
    stateStore: { uniqueCode: vi.fn(async () => 'test-secret-signing-key') },
    requireSession: vi.fn(async () => session),
    requestScope: vi.fn((userId: number) => `test:${String(userId)}`),
    readRevision: vi.fn(() => 1),
    authenticatedChatPost: vi.fn(async () => ({ items: [] })),
    authenticatedPost: vi.fn(async () => ({ items: [] })),
    ...overrides,
  } as unknown as ServiceRuntime
}

describe('presence pure helpers', () => {
  it('parses valid counterpart_presence payloads and rejects unknown tiers', () => {
    expect(parseArkmeCounterpartPresence({ tier: 'online', activity_bucket: 'now' }))
      .toEqual({ tier: 'online', activityBucket: 'now' })
    expect(parseArkmeCounterpartPresence({ tier: 'push_reachable', activity_bucket: 'today' }))
      .toEqual({ tier: 'push_reachable', activityBucket: 'today' })
    expect(parseArkmeCounterpartPresence({ tier: 'push_reachable', activity_bucket: 'unknown_bucket' }))
      .toEqual({ tier: 'push_reachable', activityBucket: 'none' })
    expect(parseArkmeCounterpartPresence({ tier: 'uncertain', activity_bucket: 'recent_15d' }))
      .toEqual({ tier: 'uncertain', activityBucket: 'recent_15d' })
    expect(parseArkmeCounterpartPresence({ tier: 'away', activity_bucket: 'now' })).toBeUndefined()
    expect(parseArkmeCounterpartPresence(null)).toBeUndefined()
  })

  it('matches iOS visibility and labels without exposing notification disabled or mute state', () => {
    const tr = (s: string) => s
    expect(isArkmePresenceDotVisible({ tier: 'online', activityBucket: 'now' })).toBe(true)
    expect(isArkmePresenceDotVisible({ tier: 'push_reachable', activityBucket: 'today' })).toBe(true)
    expect(isArkmePresenceDotVisible({ tier: 'uncertain', activityBucket: 'none' })).toBe(false)
    expect(isArkmePresenceDotVisible(null)).toBe(false)
    expect(arkmePresenceContactLabel({ tier: 'online', activityBucket: 'now' }, tr)).toEqual({ text: '在线', tone: 'online' })
    expect(arkmePresenceContactLabel({ tier: 'push_reachable', activityBucket: 'today' }, tr)).toEqual({ text: '今日活跃', tone: 'reachable' })
    expect(arkmePresenceContactLabel({ tier: 'push_reachable', activityBucket: 'recent_3d' }, tr)).toEqual({ text: '可收通知', tone: 'reachable' })
    expect(arkmePresenceContactLabel({ tier: 'uncertain', activityBucket: 'none' }, tr)).toBeUndefined()
    expect(arkmePresenceDotLabel({ tier: 'push_reachable', activityBucket: 'today' }, tr)).toBe('今日活跃 · 可收通知')
  })

  it('distinguishes authoritative clear (null), sparse omission (undefined), and out-of-order observations', () => {
    const online = { counterpartPresence: { tier: 'online' as const, activityBucket: 'now' as const }, presenceObservedAtMillis: 2_000 }
    // Sparse update (undefined) retains previous presence and original timestamp.
    expect(mergeArkmeSourcePresence(online, {})).toEqual(online)
    // Authoritative clear (null) clears previous presence when timestamp is newer or equal.
    expect(mergeArkmeSourcePresence(online, { counterpartPresence: null, presenceObservedAtMillis: 3_000 }))
      .toEqual({ counterpartPresence: null, presenceObservedAtMillis: 3_000 })
    // Out-of-order older authoritative response cannot overwrite newer observation.
    expect(mergeArkmeSourcePresence(online, { counterpartPresence: null, presenceObservedAtMillis: 1_000 }))
      .toEqual(online)
  })

  it('applies group member batch with original per-member timestamp preserved on partial failure and active intersection', () => {
    const initial = new Map([
      ['m1', { presence: { tier: 'online' as const, activityBucket: 'now' as const }, updatedAtMillis: 1_000 }],
      ['m2', { presence: { tier: 'online' as const, activityBucket: 'now' as const }, updatedAtMillis: 1_000 }],
      ['removed', { presence: { tier: 'online' as const, activityBucket: 'now' as const }, updatedAtMillis: 1_000 }],
    ])
    const res = applyGroupMemberPresenceBatch(
      initial,
      ['m1', 'm2', 'removed'],
      new Set(['m1', 'm2']),
      {
        displayMode: 'full',
        items: {
          m2: { tier: 'push_reachable', activityBucket: 'today' },
          removed: { tier: 'online', activityBucket: 'now' },
        },
        failedMemberRefs: ['m1'],
      },
      46_000,
      46_000,
    )
    expect(res.disabled).toBe(false)
    // Failed member m1 keeps its ORIGINAL timestamp 1_000 (not 46_000).
    expect(res.next.get('m1')).toEqual({ presence: { tier: 'online', activityBucket: 'now' }, updatedAtMillis: 1_000 })
    // Succeeded member m2 updates to 46_000.
    expect(res.next.get('m2')).toEqual({ presence: { tier: 'push_reachable', activityBucket: 'today' }, updatedAtMillis: 46_000 })
    // Removed member cannot be resurrected by in-flight batch.
    expect(res.next.has('removed')).toBe(false)

    // display_mode=off clears immediately.
    const off = applyGroupMemberPresenceBatch(
      res.next,
      ['m1', 'm2'],
      new Set(['m1', 'm2']),
      { displayMode: 'off', items: {}, failedMemberRefs: [] },
      50_000,
      50_000,
    )
    expect(off.disabled).toBe(true)
    expect(off.next.size).toBe(0)
  })
})

describe('SourceService + ConversationDirectoryService + SQLite presence hygiene', () => {
  it('hydrates presence only for human direct chats and clears bot/group/pending/self', async () => {
    const runtime = makeRuntime({
      authenticatedChatPost: vi.fn(async (path: string) => {
        if (path !== '/api/v1/chats/list') return { items: [] }
        return {
          items: [
            {
              session: { chat_session_uid: 'dm-human', session_kind: 1, title: '', last_seq: 1 },
              private_counterpart: { user_id: 201, display_name_snapshot: 'Alice' },
              counterpart_presence: { tier: 'online', activity_bucket: 'now' },
            },
            {
              session: { chat_session_uid: 'dm-bot', session_kind: 1, title: '', last_seq: 1 },
              private_counterpart: { user_id: 202, display_name_snapshot: 'Bot' },
              bot_participants: [{ bot_uid: 'b1' }],
              counterpart_presence: { tier: 'online', activity_bucket: 'now' },
            },
            {
              session: { chat_session_uid: 'dm-self', session_kind: 1, title: '', last_seq: 1 },
              private_counterpart: { user_id: 100, display_name_snapshot: 'Me' },
              counterpart_presence: { tier: 'online', activity_bucket: 'now' },
            },
            {
              session: { chat_session_uid: 'dm-pending', session_kind: 3, title: '', last_seq: 1 },
              private_counterpart: { user_id: 203, display_name_snapshot: 'Pending' },
              counterpart_presence: { tier: 'online', activity_bucket: 'now' },
            },
            {
              session: { chat_session_uid: 'grp-1', session_kind: 2, title: 'Team Group', last_seq: 1 },
              counterpart_presence: { tier: 'online', activity_bucket: 'now' },
            },
          ],
          has_more: false,
        }
      }),
    })
    const service = new SourceService(
      runtime,
      { publicProfileSummariesByUserIds: vi.fn(async () => new Map()), hydrateAvatarRef: vi.fn(async () => undefined) } as never,
      { lockedRecordUids: vi.fn(async () => new Set()) } as never,
      { summary: vi.fn(async () => ({})) } as never,
    )
    const list = await service.listSources('root', { refresh: true, firstPaint: true })
    const byName = new Map(list.items.map(item => [item.displayName, item]))
    expect(byName.get('Alice')?.counterpartPresence).toEqual({ tier: 'online', activityBucket: 'now' })
    expect(byName.get('Alice')?.presenceObservedAtMillis).toBeGreaterThan(0)
    expect(byName.get('Bot')?.counterpartPresence).toBeNull()
    expect(byName.get('Me')?.counterpartPresence).toBeNull()
    expect(byName.get('Pending')?.counterpartPresence).toBeNull()
    expect(byName.get('Team Group')?.counterpartPresence).toBeNull()
  })

  it('preserves presence across sparse display-snapshots merges and strips transient presence in SQLite cache', async () => {
    const base: ArkmeSourceItem = {
      sourceRef: 'src-1',
      sourceKey: 'key-1',
      kind: 'private_chat',
      displayName: 'Alice',
      activeAtMillis: 1_000,
      unreadCount: 0,
      latestSequence: 10,
      counterpartPresence: { tier: 'online', activityBucket: 'now' },
      presenceObservedAtMillis: 5_000,
    }
    const sparse: ArkmeSourceItem = {
      sourceRef: 'src-1',
      sourceKey: 'key-1',
      kind: 'private_chat',
      displayName: 'Alice',
      activeAtMillis: 2_000,
      unreadCount: 1,
      latestSequence: 11,
    }
    const mergedSparse = mergeDirectorySource(base, sparse)
    expect(mergedSparse.counterpartPresence).toEqual({ tier: 'online', activityBucket: 'now' })
    expect(mergedSparse.presenceObservedAtMillis).toBe(5_000)

    const cleared = mergeDirectorySource(mergedSparse, { ...sparse, counterpartPresence: null, presenceObservedAtMillis: 6_000 })
    expect(cleared.counterpartPresence).toBeNull()
    expect(cleared.presenceObservedAtMillis).toBe(6_000)

    // SQLite write & read must strip transient presence so cold start never shows stale dots.
    const dir = mkdtempSync(join(tmpdir(), 'arkme-presence-db-'))
    tempDirs.push(dir)
    const db = new ArkmeLocalDatabase(dir, {} as never)
    const page: ArkmeSourceList = {
      directory: 'root',
      items: [base],
      hasMore: false,
      projection: {
        phase: 'complete',
        revision: 1,
        cachedAtMillis: 5_000,
        bots: [],
        visibility: [],
      },
    }
    await db.writeDirectoryCache(100, page)
    const restored = await db.readDirectoryCache(100)
    expect(restored?.items[0]?.counterpartPresence).toBeUndefined()
    expect(restored?.items[0]?.presenceObservedAtMillis).toBeUndefined()
    expect(stripArkmeSourceTransientPresence(base).counterpartPresence).toBeUndefined()
  })
})

describe('ContactDirectoryService presence authority', () => {
  it('uses contacts/list presence authoritatively and only fills direct-only contacts from chats/list', async () => {
    const runtime = makeRuntime({
      authenticatedChatPost: vi.fn(async (path: string) => {
        if (path === '/api/v1/chats/contacts/list') {
          return {
            items: [
              { user_id: 201, chat_session_uid: 'dm-201', remark: 'Alice', counterpart_presence: { tier: 'online', activity_bucket: 'now' } },
              // Authoritatively omitted (e.g. hidden/offline) in contacts/list:
              { user_id: 202, chat_session_uid: 'dm-202', remark: 'Bob' },
            ],
            has_more: false,
          }
        }
        if (path === '/api/v1/chats/list') {
          return {
            items: [
              // Even if chats/list had stale/different presence for 202, contacts/list omission must stay authoritative.
              {
                session: { chat_session_uid: 'dm-202', session_kind: 1 },
                private_counterpart: { user_id: 202, display_name_snapshot: 'Bob' },
                counterpart_presence: { tier: 'online', activity_bucket: 'now' },
              },
              // Contact 203 only exists in chats/list: should adopt its presence.
              {
                session: { chat_session_uid: 'dm-203', session_kind: 1 },
                private_counterpart: { user_id: 203, display_name_snapshot: 'Charlie' },
                counterpart_presence: { tier: 'push_reachable', activity_bucket: 'today' },
              },
            ],
            has_more: false,
          }
        }
        return { items: [] }
      }),
    })
    const service = new ContactDirectoryService(
      runtime,
      {} as never,
      {} as never,
      {
        publicProfileSummariesByUserIds: vi.fn(async () => new Map([
          [201, { userId: 201, nickname: 'Alice' }],
          [202, { userId: 202, nickname: 'Bob' }],
          [203, { userId: 203, nickname: 'Charlie' }],
        ])),
      } as never,
      {} as never,
      {} as never,
    )
    const page = await service.list('contacts', { limit: 50, refresh: true })
    const contacts = page.items.filter((item): item is Extract<typeof item, { kind: 'contact' }> => item.kind === 'contact')
    const byName = new Map(contacts.map(item => [item.displayName, item]))
    expect(byName.get('Alice')?.counterpartPresence).toEqual({ tier: 'online', activityBucket: 'now' })
    expect(byName.get('Bob')?.counterpartPresence).toBeNull()
    expect(byName.get('Charlie')?.counterpartPresence).toEqual({ tier: 'push_reachable', activityBucket: 'today' })
  })
})

describe('ChatService.sourceMembersPresence', () => {
  function setupChatService(authenticatedChatPost: ServiceRuntime['authenticatedChatPost']) {
    const mergeConversationMembers = vi.fn()
    const runtime = makeRuntime({
      authenticatedChatPost,
      stateStore: {
        uniqueCode: vi.fn(async () => 'presence-test-hmac-secret'),
        mergeConversationMembers,
      } as never,
    })
    const sourceService = new SourceService(
      runtime,
      { publicProfileSummariesByUserIds: vi.fn(async () => new Map()), hydrateAvatarRef: vi.fn(async () => undefined) } as never,
      { lockedRecordUids: vi.fn(async () => new Set()) } as never,
      { summary: vi.fn(async () => ({})) } as never,
    )
    const chatService = new ChatService(
      runtime,
      sourceService,
      { publicProfileSummariesByUserIds: vi.fn(async () => new Map()) } as never,
      {} as never,
      {} as never,
      {} as never,
    )
    return { runtime, sourceService, chatService, mergeConversationMembers }
  }

  it('chunks at 100 sequentially, skips self, handles partial chunk failure, and never writes SQLite cache', async () => {
    const calls: Array<{ user_ids: number[]; chat_session_uid: string }> = []
    const { sourceService, chatService, mergeConversationMembers } = setupChatService(vi.fn(async (path: string, body: unknown) => {
      if (path !== '/api/v1/chats/presence/batch-get') throw new Error(`unexpected path ${path}`)
      const payload = body as { user_ids: number[]; chat_session_uid: string }
      calls.push(payload)
      if (calls.length === 2) {
        throw new ArkmePluginError('arkme-http-error', 'upstream 503', true, 503)
      }
      return {
        display_mode: 'full',
        items: payload.user_ids.slice(0, 2).map(uid => ({
          user_id: uid,
          tier: uid % 2 === 0 ? 'online' : 'push_reachable',
          activity_bucket: 'today',
        })),
      }
    }))

    const sourceRef = await sourceService.sealSourceRef(100, 'group_chat', 'grp-uid-1', 'Test Group')
    const seal = (chatService as unknown as { sealChatMemberRef(v: number, g: string, u: number): Promise<string> }).sealChatMemberRef.bind(chatService)
    const selfRef = await seal(100, 'grp-uid-1', 100)
    const memberRefs: string[] = [selfRef]
    for (let uid = 1001; uid <= 1220; uid++) {
      memberRefs.push(await seal(100, 'grp-uid-1', uid))
    }

    const result = await chatService.sourceMembersPresence(sourceRef, memberRefs)
    expect(calls).toHaveLength(3)
    expect(calls[0]!.user_ids).toHaveLength(100)
    expect(calls[1]!.user_ids).toHaveLength(100)
    expect(calls[2]!.user_ids).toHaveLength(20)
    expect(calls.every(call => call.chat_session_uid === 'grp-uid-1')).toBe(true)
    expect(calls.flatMap(call => call.user_ids)).not.toContain(100)
    expect(result.displayMode).toBe('full')
    expect(result.failedMemberRefs).toHaveLength(100)
    expect(Object.keys(result.items)).toHaveLength(4)
    expect(mergeConversationMembers).not.toHaveBeenCalled()
  })

  it('short-circuits remaining chunks immediately when display_mode turns off mid-batch, fetches signingKey once, and rethrows AbortError', async () => {
    let chunkCall = 0
    const post = vi.fn(async (_path: string, body: unknown) => {
      chunkCall += 1
      const payload = body as { user_ids: number[] }
      if (chunkCall === 1) {
        return {
          display_mode: 'full',
          items: [{ user_id: payload.user_ids[0], tier: 'online', activity_bucket: 'now' }],
        }
      }
      return { display_mode: 'off', items: [] }
    })
    const { runtime, sourceService, chatService } = setupChatService(post)
    const sourceRef = await sourceService.sealSourceRef(100, 'group_chat', 'grp-uid-off', 'Off Group')
    const seal = (chatService as unknown as { sealChatMemberRef(v: number, g: string, u: number): Promise<string> }).sealChatMemberRef.bind(chatService)
    const refs: string[] = []
    for (let uid = 2001; uid <= 2250; uid++) refs.push(await seal(100, 'grp-uid-off', uid))

    ;(runtime.stateStore.uniqueCode as ReturnType<typeof vi.fn>).mockClear()
    const result = await chatService.sourceMembersPresence(sourceRef, refs)
    // Chunk 1 returned full, chunk 2 returned off -> chunk 3 must NOT run and items must be cleared.
    expect(post).toHaveBeenCalledTimes(2)
    expect(result).toEqual({ displayMode: 'off', items: {}, failedMemberRefs: [] })
    // F7: uniqueCode fetched only once for all 250 memberRefs (plus openSourceRef).
    expect((runtime.stateStore.uniqueCode as ReturnType<typeof vi.fn>).mock.calls.length).toBeLessThanOrEqual(2)

    // AbortSignal cancellation must rethrow AbortError immediately rather than reporting failedMemberRefs.
    const abortController = new AbortController()
    const abortPost = vi.fn(async () => {
      abortController.abort()
      throw new DOMException('Aborted', 'AbortError')
    })
    const { sourceService: ss2, chatService: cs2 } = setupChatService(abortPost)
    const src2 = await ss2.sealSourceRef(100, 'group_chat', 'grp-uid-abort', 'Abort Group')
    const seal2 = (cs2 as unknown as { sealChatMemberRef(v: number, g: string, u: number): Promise<string> }).sealChatMemberRef.bind(cs2)
    const ref2 = await seal2(100, 'grp-uid-abort', 2999)
    await expect(cs2.sourceMembersPresence(src2, [ref2], { signal: abortController.signal })).rejects.toThrow()
  })

  it('blocks cross-group memberRef reuse and skips team_delegation groups', async () => {
    const post = vi.fn(async () => ({ display_mode: 'full', items: [] }))
    const { sourceService, chatService } = setupChatService(post)
    const groupA = await sourceService.sealSourceRef(100, 'group_chat', 'grp-A', 'Group A')
    const seal = (chatService as unknown as { sealChatMemberRef(v: number, g: string, u: number): Promise<string> }).sealChatMemberRef.bind(chatService)
    const foreignRef = await seal(100, 'grp-B', 3001)

    await expect(chatService.sourceMembersPresence(groupA, [foreignRef])).rejects.toThrow()
    expect(post).not.toHaveBeenCalled()

    const delegatedGroup = await sourceService.sealSourceRef(100, 'group_chat', 'grp-team', 'Team Group', {
      groupDelegation: {
        accessRef: 'team-access-ref',
        teamId: '101',
        membershipKind: 'member',
        membershipRevision: 1,
        groupMembershipUid: 'gm-uid-1',
        groupMembershipRevision: 1,
        visibleFromSeq: 1,
      },
    })
    const teamMemberRef = await seal(100, 'grp-team', 3002)
    const delegatedRes = await chatService.sourceMembersPresence(delegatedGroup, [teamMemberRef])
    expect(delegatedRes).toEqual({ displayMode: 'full', items: {}, failedMemberRefs: [] })
    expect(post).not.toHaveBeenCalled()
  })
})
