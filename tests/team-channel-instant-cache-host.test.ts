import { DatabaseSync } from 'node:sqlite'
import { describe, expect, it, vi } from 'vitest'
import { TeamTimelineCache } from '../src/team-timeline-cache.js'
import { TeamAppService } from '../src/services/team-app-service.js'
import { SourceService, type GroupDelegation } from '../src/services/source-service.js'
import { UnifiedChatTimelineService } from '../src/services/unified-chat-timeline-service.js'
import { ArkmePluginError, ArkmeUpstreamResponseError } from '../src/services/service.js'
import { CHAT_TIMELINE_SOURCES } from '../src/unified-chat-timeline.js'
import type { TeamTimeline } from '../src/team-app-contract.js'
import { teamMessageTools } from '../src/tools/business/conversation/team-messages.js'
import { createArkmeSdk } from '../src/sdk/index.js'

function createTeamFixture(handler: (path: string, body: Record<string, unknown>) => unknown) {
  const db = new DatabaseSync(':memory:')
  const tx = (work: () => void) => {
    db.exec('BEGIN IMMEDIATE')
    try { work(); db.exec('COMMIT') }
    catch (error) { db.exec('ROLLBACK'); throw error }
  }
  const teamTimeline = new TeamTimelineCache(db, tx)
  let currentUser = 90
  let routePath = '/arkme-a'
  const requests: Array<{ path: string; body: Record<string, unknown> }> = []
  const stateStore = {
    uniqueCode: async () => 'team-cache-test-key',
    teamTimeline,
  }
  const runtime = {
    config: {
      environment: 'test' as const,
      get routePath() { return routePath },
      shareWebsite: 'https://www.jotmo.cc',
      teamBaseUrl: 'https://team.example',
    },
    stateStore,
    requireSession: async () => ({ userId: currentUser, accessToken: 'tok', refreshToken: `ref-${currentUser}` }),
    accountScopedSession: async () => ({ userId: currentUser, accessToken: 'tok', refreshToken: `ref-${currentUser}` }),
    authenticatedTeamPost: vi.fn(async (path: string, body: Record<string, unknown>) => {
      requests.push({ path, body })
      return handler(path, body)
    }),
  }
  const avatars = { resolve: async () => new Map() }
  const service = new TeamAppService(runtime as never, avatars as never)
  return {
    db,
    teamTimeline,
    service,
    requests,
    setUser(id: number) { currentUser = id },
    setRoutePath(next: string) { routePath = next },
    close() { db.close() },
  }
}

const sampleChannel = {
  team_id: 42,
  name: '客服团队',
  jotmo_id: 'support',
  public_ref: 'pub-support',
  enabled: true,
  revision: 1,
  can_manage: true,
}

const sampleConversation = {
  conversation_uid: 'conv-dm-1',
  side: 'team',
  channel: sampleChannel,
  visitor: { nickname: '外部访客', kind: 'person', account_state: 'active' },
  external_user_id: 1001,
  last_seq: 5,
  latest_team_reply_seq: 4,
  my_read_seq: 4,
  unread: 1,
  needs_reply: true,
  blocked: false,
  revision: 2,
  updated_at: 1_700_000_000_000,
}

const sampleMessage = {
  message_uid: 'msg-dm-1',
  seq: 5,
  revision: 1,
  side: 'external',
  actor_user_id: 1001,
  sender: { nickname: '外部访客' },
  own: false,
  state: 'published',
  created_at: 1_700_000_000_000,
  can_edit: false,
  can_delete: true,
  can_recall: false,
  record: {
    version: 1,
    status: 'available',
    text_content: '你好，团队私聊秒开测试',
    template_kind: 2,
    content_payload: { media_refs: [{ file_asset_uid: 'asset-1' }] },
    media: [{ file_asset_uid: 'asset-1', file_name: 'a.png', mime_type: 'image/png', size: 1024, file_kind: 1 }],
  },
}

describe('Team DM L2 SQLite cache, invalidation fencing, and SDK/Tool parity', () => {
  it('persists latest page on network read, serves cacheOnly with zero network & zero writes, and rewrites routePath on restart', async () => {
    const f = createTeamFixture(path => {
      if (path.endsWith('/open')) return { channel: sampleChannel, conversation: sampleConversation }
      return { conversation: sampleConversation, messages: [sampleMessage], has_more: false, before_seq: 0 }
    })
    try {
      const opened = await f.service.execute('team.app.open', { publicRef: 'pub-support' }) as { conversation: { ref: string } }
      const convRef = opened.conversation.ref

      // Cold cacheOnly misses before first network read.
      await expect(f.service.execute('team.app.timeline', { conversationRef: convRef, cacheOnly: true }))
        .rejects.toMatchObject({ code: 'team-timeline-cache-miss', httpStatus: 404 })

      // Invalid cacheOnly combinations reject with 400.
      await expect(f.service.execute('team.app.timeline', { conversationRef: convRef, beforeSeq: 5, cacheOnly: true }))
        .rejects.toMatchObject({ code: 'team-timeline-query-invalid', httpStatus: 400 })
      await expect(f.service.execute('team.app.locate', { conversationRef: convRef, messageRef: 'm', cacheOnly: true }))
        .rejects.toMatchObject({ code: 'team-timeline-query-invalid', httpStatus: 400 })

      // First network read populates SQLite.
      const net = await f.service.execute('team.app.timeline', { conversationRef: convRef }) as TeamTimeline
      expect(net.cache).toEqual({ origin: 'network', stale: false })
      expect(net.messages[0]?.media[0]?.url).toContain('/arkme-a/team/media?ref=')
      const callsBeforeCacheRead = f.requests.length

      // Simulate restart with a different routePath; verify zero network calls and pure read-only SQLite read.
      f.setRoutePath('/arkme-b')
      const totalChangesBefore = Number((f.db.prepare('SELECT total_changes() AS n').get() as { n: number }).n)
      const local = await f.service.execute('team.app.timeline', { conversationRef: convRef, cacheOnly: true }) as TeamTimeline
      const totalChangesAfter = Number((f.db.prepare('SELECT total_changes() AS n').get() as { n: number }).n)

      expect(f.requests.length).toBe(callsBeforeCacheRead)
      expect(totalChangesAfter).toBe(totalChangesBefore)
      expect(local.cache).toEqual({ origin: 'local', stale: true })
      expect(local.messages).toHaveLength(1)
      expect(local.messages[0]?.content?.text_content).toBe('你好，团队私聊秒开测试')
      expect(local.messages[0]?.media[0]?.url).toContain('/arkme-b/team/media?ref=')
    } finally {
      f.close()
    }
  })

  it('evicts on recall/delete/edit/revocation and fences stale in-flight writes from resurrecting old messages', async () => {
    let releaseSlowRead!: () => void
    let slowMode = false
    const f = createTeamFixture(async path => {
      if (path.endsWith('/open')) return { channel: sampleChannel, conversation: sampleConversation }
      if (path.endsWith('/timeline/page')) {
        if (slowMode) {
          await new Promise<void>(resolve => { releaseSlowRead = resolve })
        }
        return { conversation: sampleConversation, messages: [sampleMessage], has_more: false, before_seq: 0 }
      }
      if (path.endsWith('/messages/delete/v2')) {
        return { conversation_uid: sampleConversation.conversation_uid, message_uid: sampleMessage.message_uid, deleted_at: 1_700_000_000_999 }
      }
      return {}
    })
    try {
      const opened = await f.service.execute('team.app.open', { publicRef: 'pub-support' }) as { conversation: { ref: string } }
      const convRef = opened.conversation.ref
      const first = await f.service.execute('team.app.timeline', { conversationRef: convRef }) as TeamTimeline
      const msgRef = first.messages[0]!.ref

      // Start an in-flight slow network timeline read.
      slowMode = true
      const slowReadPromise = f.service.execute('team.app.timeline', { conversationRef: convRef }) as Promise<TeamTimeline>
      await Promise.resolve(); await Promise.resolve()

      // Delete message while slow read is in flight -> evicts SQLite & advances monotonic fence.
      await f.service.execute('team.app.delete', { conversationRef: convRef, messageRef: msgRef })
      await expect(f.service.execute('team.app.timeline', { conversationRef: convRef, cacheOnly: true }))
        .rejects.toMatchObject({ code: 'team-timeline-cache-miss' })

      // When the stale slow read finishes, ticket fencing MUST block it from resurrecting deleted content in SQLite.
      releaseSlowRead()
      await slowReadPromise
      await expect(f.service.execute('team.app.timeline', { conversationRef: convRef, cacheOnly: true }))
        .rejects.toMatchObject({ code: 'team-timeline-cache-miss' })

      // Fresh read repopulates cache, then SSE revocation denies & evicts it.
      slowMode = false
      await f.service.execute('team.app.timeline', { conversationRef: convRef })
      expect((await f.service.execute('team.app.timeline', { conversationRef: convRef, cacheOnly: true }) as TeamTimeline).messages).toHaveLength(1)

      await f.service.changeHint({ kind: 'team.access.revoked', conversationUid: sampleConversation.conversation_uid }, 90)
      await expect(f.service.execute('team.app.timeline', { conversationRef: convRef, cacheOnly: true }))
        .rejects.toMatchObject({ code: 'team-timeline-cache-miss' })
    } finally {
      f.close()
    }
  })

  it('denies & purges SQLite cache when upstream returns team-not_accessible', async () => {
    let denyUpstream = false
    const f = createTeamFixture(path => {
      if (path.endsWith('/open')) return { channel: sampleChannel, conversation: sampleConversation }
      if (denyUpstream) {
        throw new ArkmeUpstreamResponseError('not_accessible', '无权访问', 403, undefined, { reason: 'not_accessible' })
      }
      return { conversation: sampleConversation, messages: [sampleMessage], has_more: false, before_seq: 0 }
    })
    try {
      const opened = await f.service.execute('team.app.open', { publicRef: 'pub-support' }) as { conversation: { ref: string } }
      const convRef = opened.conversation.ref
      await f.service.execute('team.app.timeline', { conversationRef: convRef })
      expect((await f.service.execute('team.app.timeline', { conversationRef: convRef, cacheOnly: true }) as TeamTimeline).messages).toHaveLength(1)

      denyUpstream = true
      await expect(f.service.execute('team.app.timeline', { conversationRef: convRef })).rejects.toMatchObject({ code: 'team-not_accessible' })
      await expect(f.service.execute('team.app.timeline', { conversationRef: convRef, cacheOnly: true }))
        .rejects.toMatchObject({ code: 'team-timeline-cache-miss' })
    } finally {
      f.close()
    }
  })

  it('exposes cacheOnly safely through both public SDK readTeamMessages and arkme_team_messages Tool via the shared owner', async () => {
    const readTeamMessages = vi.fn(async (_ref: string, options?: Record<string, unknown>) => ({
      conversation: sampleConversation,
      messages: [],
      hasMore: false,
      beforeSeq: 0,
      cache: { origin: options?.cacheOnly ? 'local' : 'network', stale: Boolean(options?.cacheOnly) },
    }))

    // Tool path: arkme_team_messages with cache_only: true
    const toolMod = teamMessageTools.find(m => m.meta.toolName === 'arkme_team_messages')!
    const tool = toolMod.create({ readTeamMessages } as never)
    const toolOutput = await tool.execute({ conversation_ref: 'conv-ref-1', cache_only: true } as never, { callId: 'c1', signal: new AbortController().signal } as never)
    expect(readTeamMessages).toHaveBeenCalledWith('conv-ref-1', { cacheOnly: true }, expect.any(AbortSignal))
    expect(String(toolOutput)).toContain('"origin": "local"')

    // SDK path: ArkmeClient.readTeamMessages(ref, { cacheOnly: true })
    const sdkCalls: Array<{ operation: string; params: Record<string, unknown> }> = []
    const sdk = createArkmeSdk({
      fetchImpl: (async (_url: RequestInfo | URL, init?: RequestInit) => {
        const parsed = JSON.parse(String(init?.body)) as { operation: string; params: Record<string, unknown> }
        sdkCalls.push(parsed)
        if (parsed.operation === 'provider.capabilities') {
          return new Response(JSON.stringify({ ok: true, value: { contractVersion: 1, features: { teamMessageInteractions: 1 } } }))
        }
        return new Response(JSON.stringify({ ok: true, value: { conversation: sampleConversation, messages: [], hasMore: false, beforeSeq: 0, cache: { origin: 'local', stale: true } } }))
      }) as typeof fetch,
    })
    const sdkRes = await sdk.readTeamMessages('conv-ref-1', { cacheOnly: true })
    expect(sdkRes.cache).toEqual({ origin: 'local', stale: true })
    expect(sdkCalls.find(c => c.operation === 'team.messages.read')?.params).toEqual({
      conversationRef: 'conv-ref-1',
      options: { cacheOnly: true },
    })
  })
})

describe('Team delegated group chat instant cache open & Host-enforced revalidation', () => {
  it('reduces network delegation auth to 1x, serves optimisticDelegationPreview before auth settles, and evicts on background revocation', async () => {
    let revoked = false
    let deferAccess = false
    let resolveAccess!: () => void
    let accessCalls = 0
    let ticket = 0
    const session = { userId: 90, accessToken: 'fake', refreshToken: 'fake-refresh' }
    const store = new Map<string, unknown>()
    const deniedScopes: string[] = []
    const restrictedNotifications: Array<{ userId: number; sourceKey: string; access: string }> = []
    const delegation: GroupDelegation = {
      accessRef: 'team-A-ref',
      teamId: '42',
      membershipKind: 'member',
      membershipRevision: 7,
      groupMembershipUid: 'epoch-A',
      groupMembershipRevision: 1,
      visibleFromSeq: 10,
    }
    const post = vi.fn(async (path: string, body: Record<string, unknown>) => {
      if (path.endsWith('/team-group/access')) {
        accessCalls++
        if (deferAccess) {
          await new Promise<void>(resolve => { resolveAccess = resolve })
        }
        if (revoked) throw new ArkmePluginError('team_group_forbidden', '团队资格已撤销', false, 403)
        return {
          state: 'ready',
          access_kind: 'team_delegation',
          membership_policy: 'independent',
          representation: { team_id: '42', membership_kind: 'member', membership_revision: 7, group_membership_uid: 'epoch-A', group_membership_revision: 1 },
        }
      }
      return {
        protocol_version: 3,
        chat_session_uid: body.chat_session_uid,
        timeline_items: [{ event_id: 'ev-team', kind: 'team_membership', source: 'team_membership', occurred_at: 100, order_tie: 'ev-team', content_status: 'available', payload: { chat_session_uid: 'group', team_name: '接待', kind: 'joined' } }],
        sources: CHAT_TIMELINE_SOURCES.filter(s => s !== 'dingtalk_import').map(source => ({ source, status: source === 'team_membership' ? 'ready' : 'not_applicable', item_count: source === 'team_membership' ? 1 : 0 })),
        complete: true,
        window_token: 'window',
        older_cursor: 'older',
        has_more: false,
        older_has_more: false,
        newer_has_more: false,
      }
    })
    const runtime = { requireSession: async () => session, config: { environment: 'test', fileStateDirectory: 'virtual' }, stateStore: { uniqueCode: async () => 'fake-key' }, authenticatedChatPost: post }
    const source = new SourceService(runtime as never, {} as never, {} as never)
    const ref = await source.sealSourceRef(90, 'group_chat', 'group', '客户群', { groupDelegation: delegation })
    const cache = {
      isClosed: false,
      close() {},
      async call(c: Record<string, unknown>) {
        const key = `${c.scope}:${c.request}`
        if (c.kind === 'reserve') return ++ticket
        if (c.kind === 'write') { store.set(key, c.page); return c.readBack ? c.page : true }
        if (c.kind === 'read') return store.get(key)
        if (c.kind === 'deny-scope') {
          deniedScopes.push(String(c.scope))
          for (const k of [...store.keys()]) if (k.startsWith(`${c.scope}:`)) store.delete(k)
          return true
        }
        return undefined
      },
    }
    const projectChatTimelineItems = vi.fn(async () => [])
    const service = new UnifiedChatTimelineService(runtime as never, source, { projectChatTimelineItems } as never, {} as never, () => cache as never)
    service.onTimelineAccess = (userId, sourceKey, access) => {
      restrictedNotifications.push({ userId, sourceKey, access })
    }
    try {
      // 1. Network read calls /team-group/access ONLY ONCE (not 3-4x!) and enables deferHumanAvatars on firstPaint.
      const first = await service.read(ref, { mode: 'initial' }, undefined, false, true)
      expect(accessCalls).toBe(1)
      expect(projectChatTimelineItems).toHaveBeenCalledWith(expect.any(Array), expect.any(Object), session, expect.any(AbortSignal), { deferHumanAvatars: true })

      // 1b. Concurrent network read right after optimisticDelegationPreview coalesces with Host's in-flight revalidation (total /team-group/access = 1, not 2!).
      accessCalls = 0
      deferAccess = true
      const warmPreview = await service.read(ref, { mode: 'initial', cacheOnly: true, optimisticDelegationPreview: true })
      expect(warmPreview.unified!.events).toEqual(first.unified!.events)
      expect(accessCalls).toBe(1)
      const concurrentNet = service.read(ref, { mode: 'initial' }, undefined, false, true)
      await new Promise(resolve => setTimeout(resolve, 10))
      expect(accessCalls).toBe(1)
      resolveAccess()
      await concurrentNet
      expect(accessCalls).toBe(1)

      // 2. Optimistic SWR preview returns SQLite IMMEDIATELY while /team-group/access is still pending!
      accessCalls = 0
      deferAccess = true
      revoked = true
      const preview = await service.read(ref, { mode: 'initial', cacheOnly: true, optimisticDelegationPreview: true })
      expect(preview.unified!.events).toEqual(first.unified!.events)
      expect(preview.cache?.stale).toBe(true)
      // Background single-flight revalidation was kicked off by Host.
      expect(accessCalls).toBe(1)

      // 3. When background revalidation resolves with revocation, Host denies SQLite scope & notifies restricted!
      resolveAccess()
      await new Promise(resolve => setTimeout(resolve, 20))
      expect(deniedScopes.length).toBe(1)
      expect(restrictedNotifications.some(n => n.access === 'restricted')).toBe(true)

      // 4. Subsequent optimistic preview immediately rejects without touching SQLite!
      await expect(service.read(ref, { mode: 'initial', cacheOnly: true, optimisticDelegationPreview: true }))
        .rejects.toMatchObject({ code: 'team-source-access-changed' })
    } finally {
      service.dispose()
    }
  })
})
