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
import { TeamAppService } from '../../src/services/team-app-service.js'
import type { ArkmeGroupMemberPresenceBatch, ArkmeSourceItem, ArkmeSourceList } from '../../src/types.js'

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
    accountScopedSession: vi.fn(async () => session),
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

describe('TeamAppService team.app.presence fail-closed contract', () => {
  function setupTeamAppService(authenticatedChatPost: ReturnType<typeof vi.fn>) {
    const runtime = makeRuntime({ authenticatedChatPost })
    const service = new TeamAppService(runtime, {
      publicAvatarPresentationsByArkmeIds: vi.fn(async () => new Map()),
    })
    const seal = (kind: string, value: Record<string, unknown>, actor = 100) =>
      (service as unknown as { ref(k: string, v: Record<string, unknown>, a: number): Promise<string> }).ref(kind, value, actor)
    return { runtime, service, seal }
  }

  it('queries team_id presence for team-side conversation personRefs, skips self, and rejects external side fail-closed', async () => {
    const calls: Array<{ user_ids: number[]; team_id?: number | string; chat_session_uid?: string }> = []
    const post = vi.fn(async (_path: string, body: unknown) => {
      const payload = body as { user_ids: number[]; team_id?: number | string; chat_session_uid?: string }
      calls.push(payload)
      return {
        display_mode: 'full',
        items: [{ user_id: 201, tier: 'online', activity_bucket: 'now' }],
      }
    })
    const { service, seal } = setupTeamAppService(post)
    const teamRef = await seal('team', { team_id: 88 })
    const otherTeamRef = await seal('team', { team_id: 99 })
    const teamConvRef = await seal('conversation', { conversation_uid: 'conv-1', side: 'team', team_id: 88 })
    const extConvRef = await seal('conversation', { conversation_uid: 'conv-1', side: 'external', team_id: 88 })
    const selfRef = await seal('person', { conversation_uid: 'conv-1', side: 'team', team_id: 88, presence_eligible: true, user_id: 100 })
    const peerRef = await seal('person', { conversation_uid: 'conv-1', side: 'team', team_id: 88, presence_eligible: true, user_id: 201 })
    const visitorRef = await seal('person', { conversation_uid: 'conv-1', side: 'team', user_id: 301 })
    const crossTeamPersonRef = await seal('person', { conversation_uid: 'conv-1', side: 'team', team_id: 99, presence_eligible: true, user_id: 203 })
    const otherConvRef = await seal('person', { conversation_uid: 'conv-2', side: 'team', team_id: 88, presence_eligible: true, user_id: 202 })

    const res = await service.execute('team.app.presence', {
      teamRef,
      conversationRef: teamConvRef,
      targetRefs: [selfRef, peerRef],
    }) as ArkmeGroupMemberPresenceBatch
    expect(calls).toHaveLength(1)
    expect(calls[0]).toEqual({ user_ids: [201], team_id: 88 })
    expect(calls[0]!.chat_session_uid).toBeUndefined()
    expect(res.items[peerRef]).toEqual({ tier: 'online', activityBucket: 'now' })
    expect(res.items[selfRef]).toBeUndefined()

    // External side fails closed without hitting backend.
    const extRes = await service.execute('team.app.presence', {
      teamRef,
      conversationRef: extConvRef,
      targetRefs: [peerRef],
    }) as ArkmeGroupMemberPresenceBatch
    expect(extRes).toEqual({ displayMode: 'full', items: {}, failedMemberRefs: [] })
    expect(calls).toHaveLength(1)

    // Cross-conversation personRef is rejected before hitting backend.
    await expect(service.execute('team.app.presence', {
      teamRef,
      conversationRef: teamConvRef,
      targetRefs: [otherConvRef],
    })).rejects.toThrow()

    // External visitor personRef (missing presence_eligible) is rejected fail-closed without hitting backend.
    await expect(service.execute('team.app.presence', {
      teamRef,
      conversationRef: teamConvRef,
      targetRefs: [visitorRef],
    })).rejects.toThrow()

    // Cross-team conversationRef / teamRef mismatch is rejected before hitting backend.
    await expect(service.execute('team.app.presence', {
      teamRef: otherTeamRef,
      conversationRef: teamConvRef,
      targetRefs: [peerRef],
    })).rejects.toThrow()

    // Cross-team personRef is rejected before hitting backend.
    await expect(service.execute('team.app.presence', {
      teamRef,
      conversationRef: teamConvRef,
      targetRefs: [crossTeamPersonRef],
    })).rejects.toThrow()

    expect(calls).toHaveLength(1)
  })

  it('aborts multi-chunk fetch immediately on auth-http-401 and auth-http-403', async () => {
    for (const [code, status] of [['auth-http-401', 401], ['auth-http-403', 403]] as const) {
      let calls = 0
      const post = vi.fn(async (_path: string, body: unknown) => {
        calls += 1
        if (calls === 2) throw new ArkmePluginError(code, 'unauthorized', false, status)
        const payload = body as { user_ids: number[] }
        return { display_mode: 'full', items: [{ user_id: payload.user_ids[0], tier: 'online', activity_bucket: 'now' }] }
      })
      const { service, seal } = setupTeamAppService(post)
      const teamRef = await seal('team', { team_id: 91 })
      const refs: string[] = []
      for (let uid = 6001; uid <= 6250; uid++) {
        refs.push(await seal('member', { team_id: 91, user_id: uid }))
      }
      await expect(service.execute('team.app.presence', { teamRef, targetRefs: refs })).rejects.toThrow('unauthorized')
      expect(calls).toBe(2)
    }
  })

  it('aborts remaining chunks and discards prior items on scope_revoked, rethrows 1001, and preserves partial failures on 1002', async () => {
    let chunk = 0
    const post = vi.fn(async (_path: string, body: unknown) => {
      chunk += 1
      const payload = body as { user_ids: number[] }
      if (chunk === 1) {
        return { display_mode: 'full', items: [{ user_id: payload.user_ids[0], tier: 'online', activity_bucket: 'now' }] }
      }
      return { display_mode: 'full', scope_revoked: true, items: [] }
    })
    const { service, seal } = setupTeamAppService(post)
    const teamRef = await seal('team', { team_id: 99 })
    const refs: string[] = []
    for (let uid = 3001; uid <= 3250; uid++) {
      refs.push(await seal('member', { team_id: 99, user_id: uid }))
    }

    const revokedRes = await service.execute('team.app.presence', { teamRef, targetRefs: refs }) as ArkmeGroupMemberPresenceBatch
    expect(post).toHaveBeenCalledTimes(2)
    expect(revokedRes).toEqual({ displayMode: 'full', scopeRevoked: true, items: {}, failedMemberRefs: [] })

    // 1001 InvalidParam must throw authoritatively without retrying without team_id.
    const post1001 = vi.fn(async () => { throw new ArkmePluginError('arkme-code-1001', 'invalid param', false, 400) })
    const h1001 = setupTeamAppService(post1001)
    const tRef1 = await h1001.seal('team', { team_id: 77 })
    const mRef1 = await h1001.seal('member', { team_id: 77, user_id: 4001 })
    await expect(h1001.service.execute('team.app.presence', { teamRef: tRef1, targetRefs: [mRef1] })).rejects.toThrow('invalid param')
    expect(post1001).toHaveBeenCalledTimes(1)

    // Partial chunk 1002 ServerBusy reports failedMemberRefs while preserving chunk 1 items.
    let part = 0
    const post1002 = vi.fn(async (_path: string, body: unknown) => {
      part += 1
      const payload = body as { user_ids: number[] }
      if (part === 2) throw new ArkmePluginError('arkme-code-1002', 'busy', true, 503)
      return { display_mode: 'full', items: [{ user_id: payload.user_ids[0], tier: 'push_reachable', activity_bucket: 'today' }] }
    })
    const h1002 = setupTeamAppService(post1002)
    const tRef2 = await h1002.seal('team', { team_id: 78 })
    const mRefs2: string[] = []
    for (let uid = 5001; uid <= 5150; uid++) mRefs2.push(await h1002.seal('member', { team_id: 78, user_id: uid }))
    const partialRes = await h1002.service.execute('team.app.presence', { teamRef: tRef2, targetRefs: mRefs2 }) as ArkmeGroupMemberPresenceBatch
    expect(Object.keys(partialRes.items)).toHaveLength(1)
    expect(partialRes.failedMemberRefs).toHaveLength(50)
  })

  it('preserves team_id across team.app.send -> team.app.receipts -> team.app.presence without leaking team_id upstream', async () => {
    const teamPosts: Array<{ path: string; body: Record<string, unknown> }> = []
    const chatPosts: Array<{ path: string; body: Record<string, unknown> }> = []
    const runtime = makeRuntime({
      authenticatedTeamPost: vi.fn(async (path: string, body: unknown) => {
        const record = body as Record<string, unknown>
        teamPosts.push({ path, body: record })
        if (path.endsWith('/conversations/messages/send')) {
          return {
            message_uid: 'msg-sent-1',
            seq: 12,
            revision: 1,
            side: 'team',
            own: true,
            state: 'published',
            created_at: 1_700_000_000_000,
            actor_user_id: 100,
            sender: { user_id: 100, nickname: '我', side: 'team' },
            record: { status: 'available', version: 1, text_content: 'hello', template_kind: 1 },
          }
        }
        if (path.endsWith('/conversations/read-receipts/query')) {
          return {
            summary: { read_count: 1, unread_count: 1, recipient_count: 2 },
            visitor_read: false,
            has_more: false,
            sender_excluded: true,
            members: [
              { user_id: 201, identity: { nickname: '同事甲' }, read: false },
            ],
          }
        }
        return {}
      }),
      authenticatedChatPost: vi.fn(async (path: string, body: unknown) => {
        chatPosts.push({ path, body: body as Record<string, unknown> })
        return {
          display_mode: 'full',
          items: [{ user_id: 201, tier: 'online', activity_bucket: 'now' }],
        }
      }),
    })
    const service = new TeamAppService(runtime, {
      publicAvatarPresentationsByArkmeIds: vi.fn(async () => new Map()),
    })
    const seal = (kind: string, value: Record<string, unknown>, actor = 100) =>
      (service as unknown as { ref(k: string, v: Record<string, unknown>, a: number): Promise<string> }).ref(kind, value, actor)
    const teamRef = await seal('team', { team_id: 88 })
    const convRef = await seal('conversation', { conversation_uid: 'conv-send-1', side: 'team', team_id: 88 })

    const sent = await service.execute('team.app.send', {
      conversationRef: convRef,
      clientUid: 'client-1',
      expectedReplySeq: 11,
      content: { text_content: 'hello', template_kind: 1 },
    }) as { message: { ref: string } }
    // Upstream send payload must NOT include sealed team_id.
    expect(teamPosts[0]!.body.team_id).toBeUndefined()

    const receipts = await service.execute('team.app.receipts', {
      messageRef: sent.message.ref,
    }) as { members: Array<{ personRef?: string; presenceEligible?: boolean }> }
    const memberRef = receipts.members[0]?.personRef
    expect(receipts.members[0]?.presenceEligible).toBe(true)
    expect(memberRef).toBeTruthy()

    const presence = await service.execute('team.app.presence', {
      teamRef,
      conversationRef: convRef,
      targetRefs: [memberRef!],
    }) as ArkmeGroupMemberPresenceBatch
    expect(chatPosts).toHaveLength(1)
    expect(chatPosts[0]!.body).toEqual({ user_ids: [201], team_id: 88 })
    expect(presence.items[memberRef!]).toEqual({ tier: 'online', activityBucket: 'now' })
  })

  it('rejects cross-environment team, conversation, person, and member refs before hitting upstream', async () => {
    const post = vi.fn(async () => ({ display_mode: 'full', items: [] }))
    const { service, seal } = setupTeamAppService(post)
    // Seal valid 'test' refs and cross-environment 'prod' refs for the SAME viewer ID (100).
    const testTeamRef = await seal('team', { team_id: 88 })
    const testConvRef = await seal('conversation', { conversation_uid: 'conv-1', side: 'team', team_id: 88 })
    const testPersonRef = await seal('person', { conversation_uid: 'conv-1', side: 'team', team_id: 88, presence_eligible: true, user_id: 201 })
    const testMemberRef = await seal('member', { team_id: 88, user_id: 201 })

    const codec = (service as unknown as { codec: { seal(k: string, v: Record<string, unknown>): Promise<string> } }).codec
    const prodTeamRef = await codec.seal('team-app-team', { team_id: 88, viewer: 100, environment: 'prod' })
    const prodConvRef = await codec.seal('team-app-conversation', { conversation_uid: 'conv-1', side: 'team', team_id: 88, viewer: 100, environment: 'prod' })
    const prodPersonRef = await codec.seal('team-app-person', { conversation_uid: 'conv-1', side: 'team', team_id: 88, presence_eligible: true, user_id: 201, viewer: 100, environment: 'prod' })
    const prodMemberRef = await codec.seal('team-app-member', { team_id: 88, user_id: 201, viewer: 100, environment: 'prod' })

    await expect(service.execute('team.app.presence', { teamRef: prodTeamRef, targetRefs: [testMemberRef] })).rejects.toThrow()
    await expect(service.execute('team.app.presence', { teamRef: testTeamRef, conversationRef: prodConvRef, targetRefs: [testPersonRef] })).rejects.toThrow()
    await expect(service.execute('team.app.presence', { teamRef: testTeamRef, conversationRef: testConvRef, targetRefs: [prodPersonRef] })).rejects.toThrow()
    await expect(service.execute('team.app.presence', { teamRef: testTeamRef, targetRefs: [prodMemberRef] })).rejects.toThrow()
    expect(post).not.toHaveBeenCalled()
  })
})
