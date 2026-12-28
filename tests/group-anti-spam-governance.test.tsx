import { act, create, type ReactTestRenderer } from 'react-test-renderer'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { arkmeChatActivityPreview } from '../src/chat-activity-preview.js'
import { collapseConsecutiveOwnerRecallRows, CHAT_TIMELINE_SOURCES } from '../src/unified-chat-timeline.js'
import { UnifiedChatTimelineService } from '../src/services/unified-chat-timeline-service.js'
import { OfficialNotificationService } from '../src/services/official-notification-service.js'
import { PublicSocialService } from '../src/services/public-social-service.js'
import { ServiceRuntime } from '../src/services/service.js'
import {
  projectUnifiedMemberJoins,
  removeGroupMember,
} from '../src/services/chat-service/membership-and-reads.js'
import {
  listGroupModerationLogs,
  purgeGroupMemberMessages,
} from '../src/services/chat-service/message-state-and-tokens.js'
import { createHmac } from 'node:crypto'

const mocks = vi.hoisted(() => ({ callArkme: vi.fn() }))
vi.mock('../src/client/api.js', async importOriginal => {
  const actual = await importOriginal<typeof import('../src/client/api.js')>()
  return { ...actual, callArkme: mocks.callArkme }
})
vi.mock('react-dom', () => ({ createPortal: (children: unknown) => children }))

import { GroupModerationLogsPanel, formatGroupModerationLogSummary } from '../src/client/ArkmeGroupModerationLogsPanel.js'
import { PublicGroupJoinRequests } from '../src/client/PublicGroupJoinRequests.js'
import { ArkmeMemberJoinNotice } from '../src/client/conversation-row-helpers.js'

function createMockMembershipHost(postImpl: (path: string, body: Record<string, unknown>) => Promise<Record<string, unknown>>) {
  const signingKey = 'unit-test-signing-key-20261226'
  const scheduleChatSessionProjection = vi.fn()
  const host = {
    runtime: {
      requireSession: async () => ({ userId: 100, accessToken: 'tok', refreshToken: 'ref' }),
      stateStore: {
        uniqueCode: async () => signingKey,
        mergeConversationMembers: vi.fn(async () => undefined),
      },
      invalidateMemberCache: vi.fn(),
      authenticatedChatPost: vi.fn(async (path: string, body: Record<string, unknown>) => await postImpl(path, body)),
    },
    source: {
      openSourceRef: async () => ({ kind: 'group_chat' as const, ownerRef: 'group_session_1' }),
      sourceItem: async () => ({
        sourceRef: 'group-source-ref',
        kind: 'group_chat' as const,
        displayName: '即我群聊1号群',
        activeAtMillis: 1,
        unreadCount: 0,
      }),
    },
    profile: {
      publicProfileSummariesByUserIds: vi.fn(async () => new Map()),
    },
    realtime: {
      scheduleChatSessionProjection,
    },
    sealChatMemberRef: async (viewerId: number, chatUid: string, targetId: number) => {
      const encoded = Buffer.from(JSON.stringify({ version: 1, viewerUserId: viewerId, chatSessionUid: chatUid, targetUserId: targetId }), 'utf8').toString('base64url')
      const sig = createHmac('sha256', signingKey).update(encoded).digest('base64url')
      return `arkme-chat-member-v1.${encoded}.${sig}`
    },
    openChatMemberRef: async (memberRef: string) => {
      const [, encoded] = memberRef.split('.')
      const parsed = JSON.parse(Buffer.from(encoded!, 'base64url').toString('utf8')) as { targetUserId: number }
      return { version: 1 as const, viewerUserId: 100, chatSessionUid: 'group_session_1', targetUserId: parsed.targetUserId }
    },
    openSignedOpaquePayload: async (reference: string, prefix: string, code: string) => {
      const [actualPrefix, encoded, sig] = reference.split('.')
      if (actualPrefix !== prefix || !encoded || !sig) throw new Error(code)
      const expectedSig = createHmac('sha256', signingKey).update(encoded).digest('base64url')
      if (sig !== expectedSig) throw new Error(code)
      return JSON.parse(Buffer.from(encoded, 'base64url').toString('utf8')) as Record<string, unknown>
    },
  }
  return { host: host as never, scheduleChatSessionProjection }
}

describe('Group Anti-Spam Governance v1 (Desktop)', () => {
  let renderer: ReactTestRenderer | undefined
  beforeEach(() => { mocks.callArkme.mockReset() })
  afterEach(async () => { await act(async () => { renderer?.unmount() }); renderer = undefined })

  it('sends purge_messages, prevent_rejoin and client_operation_uid when removing a group member', async () => {
    const captured: Array<{ path: string; body: Record<string, unknown> }> = []
    const { host, scheduleChatSessionProjection } = createMockMembershipHost(async (path, body) => {
      captured.push({ path, body })
      return {
        chat_session_uid: 'group_session_1',
        item: {
          chat_session_uid: 'group_session_1',
          user_id: 12345,
          action: 2,
          outcome: 1,
          role: 3,
          status: 3,
          join_restricted: true,
          operation_uid: 'gov-op-1',
          purge_messages: true,
          purge_status: 'completed',
          recalled_message_count: 4,
        },
      }
    })
    const targetMemberRef = await (host as unknown as { sealChatMemberRef(v: number, c: string, t: number): Promise<string> })
      .sealChatMemberRef(100, 'group_session_1', 12345)
    const result = await removeGroupMember(host, 'group-source-ref', targetMemberRef, {
      preventRejoin: true,
      purgeMessages: true,
      clientOperationUid: 'client-op-uuid-1',
    })
    expect(captured).toHaveLength(1)
    expect(captured[0]).toEqual({
      path: '/api/v1/chats/members/update',
      body: {
        chat_session_uid: 'group_session_1',
        target_user_id: 12345,
        action: 2,
        prevent_rejoin: true,
        purge_messages: true,
        client_operation_uid: 'client-op-uuid-1',
      },
    })
    expect(result).toEqual({
      sourceRef: 'group-source-ref',
      memberRef: targetMemberRef,
      status: 'removed',
      joinRestricted: true,
      operationUid: 'gov-op-1',
      purgeMessages: true,
      purgeStatus: 'completed',
      recalledMessageCount: 4,
    })
    expect(scheduleChatSessionProjection).toHaveBeenCalledTimes(1)
  })

  it('lists moderation logs without leaking raw target_user_id and executes retroactive purge via opaque token', async () => {
    const captured: Array<{ path: string; body: Record<string, unknown> }> = []
    const { host } = createMockMembershipHost(async (path, body) => {
      captured.push({ path, body })
      if (path === '/api/v1/chats/governance/moderation/logs') {
        return {
          chat_session_uid: 'group_session_1',
          items: [
            {
              operation_uid: 'op-remove-only-1',
              action_kind: 'remove_only',
              target_user_id: 8899,
              target_display_name: '清水',
              actor_display_name: '群主',
              purge_messages: false,
              purge_status: 'none',
              recalled_message_count: 0,
              prevent_rejoin: false,
              can_retroactive_purge: true,
              occurred_at: 1700000005000,
            },
          ],
          has_more: true,
          next_cursor: 'raw-cursor-2',
        }
      }
      return {
        chat_session_uid: 'group_session_1',
        target_user_id: 8899,
        operation_uid: 'op-retro-2',
        purge_status: 'completed',
        recalled_message_count: 3,
        already_purged: false,
      }
    })
    const page = await listGroupModerationLogs(host, 'group-source-ref')
    expect(page.items).toHaveLength(1)
    expect(JSON.stringify(page)).not.toContain('8899')
    expect(page.items[0]?.canRetroactivePurge).toBe(true)
    expect(page.items[0]?.retroactivePurgeRef).toMatch(/^arkme-retroactive-purge-v1\./)
    expect(page.nextCursor).toMatch(/^arkme-moderation-log-cursor-v1\./)
    expect(formatGroupModerationLogSummary(page.items[0]!)).toBe('将「清水」移出群聊 · 未撤回群内消息')

    const purgeRes = await purgeGroupMemberMessages(host, 'group-source-ref', {
      retroactivePurgeRef: page.items[0]!.retroactivePurgeRef!,
      clientOperationUid: 'retro-client-uid',
    })
    expect(captured[1]).toEqual({
      path: '/api/v1/chats/governance/moderation/purge-member-messages',
      body: {
        chat_session_uid: 'group_session_1',
        target_user_id: 8899,
        source_operation_uid: 'op-remove-only-1',
        client_operation_uid: 'retro-client-uid',
      },
    })
    expect(purgeRes.recalledMessageCount).toBe(3)
  })

  it('projects owner message_recalled without sender/avatar/snapshot, collapses consecutive items, and updates conversation preview', async () => {
    const sources = CHAT_TIMELINE_SOURCES.map(source => ({ source, status: 'ready', item_count: 0 }))
    const raw = {
      protocol_version: 4,
      chat_session_uid: 'group_session_1',
      timeline_items: [
        {
          event_id: 'recall:group_session_1:rel_1',
          kind: 'message_recalled',
          source: 'messages',
          occurred_at: 1000,
          order_tie: 'rel_1',
          content_status: 'unavailable',
          payload: {
            rel_uid: 'rel_1',
            recalled_at: 1005,
            sent_at: 1000,
            can_view_snapshot: false,
            own: false,
            sender_user_id: 0,
            recalled_by_role: 'owner',
            governance_operation_id: 'gov-op-1',
          },
        },
        {
          event_id: 'recall:group_session_1:rel_2',
          kind: 'message_recalled',
          source: 'messages',
          occurred_at: 1001,
          order_tie: 'rel_2',
          content_status: 'unavailable',
          payload: {
            rel_uid: 'rel_2',
            recalled_at: 1005,
            sent_at: 1001,
            can_view_snapshot: false,
            own: false,
            sender_user_id: 0,
            recalled_by_role: 'owner',
            governance_operation_id: 'gov-op-1',
          },
        },
      ],
      sources,
      complete: true,
      window_token: 'win-1',
      has_more: false,
      older_has_more: false,
      newer_has_more: false,
    }
    const projectChatRecallSender = vi.fn()
    const service = new UnifiedChatTimelineService(
      {
        requireSession: async () => ({ userId: 100 }),
        config: { environment: 'test' },
        stateStore: { uniqueCode: async () => 'key' },
        authenticatedChatPost: async () => raw,
      } as never,
      {
        openSourceRef: async () => ({ kind: 'group_chat', ownerRef: 'group_session_1' }),
        sourceItem: async () => ({ kind: 'group_chat', sourceRef: 'ref' }),
        chatTimelineItemKey: async (_u: number, _c: string, rel: string) => `item:${rel}`,
      } as never,
      { projectChatTimelineItems: async () => [], projectChatRecallSender } as never,
      {} as never,
    )
    try {
      const read = await service.read('ref')
      expect(projectChatRecallSender).not.toHaveBeenCalled()
      const events = read.unified!.events
      expect(events).toHaveLength(2)
      expect(events[0]).toMatchObject({
        kind: 'notice',
        text: '消息已被群主撤回',
        recall: { own: false, recalledByRole: 'owner', governanceOperationId: 'gov-op-1' },
      })
      expect((events[0] as { recallSender?: unknown }).recallSender).toBeUndefined()

      const collapsed = collapseConsecutiveOwnerRecallRows([
        { kind: 'notice', id: '1', recall: { own: false, recalledByRole: 'owner' as const } },
        { kind: 'notice', id: '2', recall: { own: false, recalledByRole: 'owner' as const } },
        { kind: 'message', id: '3' },
        { kind: 'notice', id: '4', recall: { own: false, recalledByRole: 'owner' as const } },
      ])
      expect(collapsed.map(r => r.id)).toEqual(['1', '3', '4'])
    } finally {
      service.dispose()
    }

    const preview = arkmeChatActivityPreview({
      session: { session_kind: 2 },
      latest_activity: {
        kind: 3,
        activity_at: 2000,
        activity_uid: 'recall:group_session_1:rel_2',
        message_recalled: {
          rel_uid: 'rel_2',
          sender_user_id: 0,
          sender_display_name_snapshot: '',
          recalled_by_role: 'owner',
        },
      },
    }, 100, 3000)
    expect(preview).toMatchObject({
      latestActivityKind: 'message_recalled',
      latestPreview: '消息已被群主撤回',
    })
  })

  it('projects member_join dual-perspective moderation warnings and join request platform notes', async () => {
    const { host } = createMockMembershipHost(async () => ({}))
    const joins = await projectUnifiedMemberJoins(
      host,
      [
        {
          user_id: 202,
          display_name_snapshot: '清水',
          join_at: 1700000000000,
          moderation_warning: {
            active: true,
            self_view: false,
            viewer_can_remove: true,
            notice_text: '该用户近期多次因群内消息违规被其他群主移出，请注意甄别',
            self_notice_text: '本人风险提示',
          },
        },
        {
          user_id: 100,
          display_name_snapshot: '我',
          join_at: 1700000001000,
          moderation_warning: {
            active: true,
            self_view: true,
            viewer_can_remove: false,
            notice_text: '他人风险提示',
            self_notice_text: '因你近期多次被移出群聊并撤回消息，本次入群已向群主及全体群成员展示风险提示，请遵守群聊规范',
          },
        },
      ],
      { kind: 'group_chat', ownerRef: 'group_session_1' } as never,
      { userId: 100, accessToken: 't', refreshToken: 'r' } as never,
    )
    expect(joins[0]?.moderationWarning).toMatchObject({
      active: true,
      selfView: false,
      viewerCanRemove: true,
      text: '该用户近期多次因群内消息违规被其他群主移出，请注意甄别',
      targetDisplayName: '清水',
    })
    expect(joins[1]?.moderationWarning).toMatchObject({
      active: true,
      selfView: true,
      viewerCanRemove: false,
    })

    const onRemove = vi.fn()
    await act(async () => {
      renderer = create(<ArkmeMemberJoinNotice
        rowId="join-1"
        event={joins[0]!}
        membersByRef={new Map()}
        onOpenMember={vi.fn()}
        onRemoveMember={onRemove}
      />)
    })
    const quickRemove = renderer!.root.findByProps({ 'data-arkme-member-join-quick-remove': 'true' })
    await act(async () => { quickRemove.props.onClick() })
    expect(onRemove).toHaveBeenCalledWith(joins[0]!.moderationWarning!.targetMemberRef, '清水')

    mocks.callArkme.mockResolvedValue({
      items: [{
        requestRef: 'req-1',
        displayName: '清水',
        status: 1,
        requestAt: 1000,
        moderationWarningNote: '⚠️ 近期曾多次因群内消息违规被其他群主移出并撤回消息',
        platformNotes: ['⚠️ 近期曾多次因群内消息违规被其他群主移出并撤回消息'],
      }],
      hasMore: false,
    })
    await act(async () => {
      renderer = create(<PublicGroupJoinRequests accountScope="test:100" sourceRef="group-ref" disabled={false} onBusyChange={vi.fn()} />)
      await Promise.resolve()
    })
    expect(JSON.stringify(renderer!.toJSON())).toContain('近期曾多次因群内消息违规被其他群主移出并撤回消息')
  })

  it('renders GroupModerationLogsPanel and triggers retroactive purge', async () => {
    mocks.callArkme.mockImplementation(async (op: string) => {
      if (op === 'group.moderation.logs') {
        return {
          sourceRef: 'group-ref',
          items: [{
            operationUid: 'op-1',
            actionKind: 'remove_only',
            targetDisplayName: '清水',
            actorDisplayName: '群主',
            purgeMessages: false,
            purgeStatus: 'none',
            recalledMessageCount: 0,
            preventRejoin: false,
            canRetroactivePurge: true,
            retroactivePurgeRef: 'opaque-retro-ref',
            occurredAtMillis: 1700000005000,
          }],
          hasMore: false,
        }
      }
      return {
        sourceRef: 'group-ref',
        operationUid: 'op-2',
        purgeStatus: 'completed',
        recalledMessageCount: 2,
        alreadyPurged: false,
      }
    })
    const onPurged = vi.fn()
    await act(async () => {
      renderer = create(<GroupModerationLogsPanel
        source={{ sourceRef: 'group-ref', kind: 'group_chat', displayName: '群', activeAtMillis: 1, unreadCount: 0 }}
        open
        onClose={vi.fn()}
        onStatus={vi.fn()}
        onPurged={onPurged}
      />)
      await Promise.resolve()
    })
    const retroBtn = renderer!.root.findByProps({ 'data-arkme-retroactive-purge-button': 'true' })
    await act(async () => { retroBtn.props.onClick() })
    const confirmBtn = renderer!.root.findAllByType('button').find(node => node.children.includes('确认撤回'))!
    await act(async () => {
      confirmBtn.props.onClick()
      await Promise.resolve()
    })
    expect(mocks.callArkme).toHaveBeenCalledWith('group.moderation.purge-member-messages', {
      sourceRef: 'group-ref',
      retroactivePurgeRef: 'opaque-retro-ref',
    }, expect.any(AbortSignal))
    expect(onPurged).toHaveBeenCalledTimes(1)
  })

  it('merges targeted governance notices into OfficialNotificationService and translates moderation restriction error codes', async () => {
    const session = { userId: 100, accessToken: 'tok', refreshToken: 'ref' }
    const chatCalls: Array<{ path: string; body: Record<string, unknown> }> = []
    const service = new OfficialNotificationService({
      config: { environment: 'test' },
      requireSession: async () => session,
      accountScopedSession: async () => session,
      requestScope: () => 'test:100',
      invalidateKey: vi.fn(),
      runCompositeOwnerRead: async (_k: string, _p: unknown, fn: (s: AbortSignal) => Promise<unknown>) => await fn(new AbortController().signal),
      authenticatedPost: async (path: string) => {
        if (path.endsWith('/summary')) return { total: 1, unread_count: 1 }
        if (path.endsWith('/query')) {
          return {
            items: [{
              id: 'official_20261226',
              title: '系统公告',
              summary: '公告摘要',
              status: 'published',
              published_at: 1000,
              read_at: 0,
            }],
            next_cursor: '',
          }
        }
        return { total: 1, unread_count: 0 }
      },
      authenticatedChatPost: async (path: string, body: Record<string, unknown>) => {
        chatCalls.push({ path, body })
        if (path.endsWith('/summary')) return { unread_count: 1, latest_at: 2000 }
        if (path.endsWith('/list')) {
          return {
            items: [{
              notice_uid: 'gov-notice-uuid-1',
              operation_uid: 'gov-op-1',
              chat_session_uid: 'group_1',
              group_title: '即我群聊1号群',
              title: '群聊移除与消息撤回通知',
              body_markdown: '你已被移出群聊「即我群聊1号群」，且你在该群发送的消息已被群主一并撤回。\n\n**平台规范提醒**：请遵守规范。',
              recalled_message_count: 1,
              strike_level: 1,
              restriction_until: 0,
              created_at: 2000,
              read_at: 0,
            }],
            has_more: false,
            next_cursor: '',
          }
        }
        return { unread_count: 0 }
      },
    } as never, { includeGovernanceNotices: true })

    const summary = await service.summary()
    expect(summary.unreadCount).toBe(2)
    expect(summary.total).toBe(2)

    const list = await service.list('')
    expect(list.items.map(i => i.id)).toEqual(['govn_gov-notice-uuid-1', 'official_20261226'])
    const detail = await service.detail('govn_gov-notice-uuid-1')
    expect(detail.title).toBe('群聊移除与消息撤回通知')
    expect(detail.bodyMarkdown).toContain('即我群聊1号群')

    const afterRead = await service.read({ accountKey: 'test:100', ids: ['govn_gov-notice-uuid-1'] })
    expect(afterRead.unreadCount).toBe(1)
    expect(chatCalls).toContainEqual({
      path: '/api/v1/chats/governance/notices/read',
      body: { notice_uids: ['gov-notice-uuid-1'], read_all: false },
    })

    // Restriction error codes surface friendly Chinese text (non-retryable) on HTTP 409 or business code 2002
    const publicSocial = new PublicSocialService(
      new ServiceRuntime(
        {
          environment: 'test',
          baseUrl: 'https://api.test',
          chatBaseUrl: 'https://chat.test',
          intelligentBaseUrl: 'https://ai.test',
          requestTimeoutMs: 5_000,
        } as never,
        { read: async () => session } as never,
        { uniqueCode: async () => 'k' } as never,
        async () => new Response(JSON.stringify({
          code: 2002,
          message: 'conflict',
          data: {
            reason: 'GROUP_MODERATION_APPROVAL_REQUIRED',
            approval_submitted: true,
            message: '因近期多次群聊违规记录，已转为群主审批，请等待审核',
          },
        }), { status: 409, headers: { 'Content-Type': 'application/json' } }),
      ),
      { openSourceRef: vi.fn() } as never,
    )
    await expect(publicSocial.joinGroup('chat_session_1', 'req_1', 'test:100')).rejects.toMatchObject({
      code: 'GROUP_MODERATION_APPROVAL_REQUIRED',
      reason: 'GROUP_MODERATION_APPROVAL_REQUIRED',
      retryable: false,
      message: '因近期多次群聊违规记录，已转为群主审批，请等待审核',
    })
  })

  it('covers composite official+governance pagination, cross-group token rejection, and unconfirmed purge fallback', async () => {
    // 1. Unconfirmed purge on legacy server response does not falsely set purgeMessages=true
    const { host } = createMockMembershipHost(async (path) => {
      if (path === '/api/v1/chats/members/update') {
        return {
          chat_session_uid: 'group_session_1',
          item: {
            chat_session_uid: 'group_session_1',
            user_id: 12345,
            action: 2,
            outcome: 1,
            role: 3,
            status: 3,
            join_restricted: true,
          },
        }
      }
      return {
        chat_session_uid: 'group_session_1',
        items: [{
          operation_uid: 'op-tamper-1',
          action_kind: 'remove_only',
          target_user_id: 12345,
          target_display_name: '清水',
          actor_display_name: '群主',
          purge_messages: false,
          purge_status: 'none',
          recalled_message_count: 0,
          prevent_rejoin: false,
          can_retroactive_purge: true,
          occurred_at: 1700000005000,
        }],
        has_more: true,
        next_cursor: 'cursor-page-2',
      }
    })
    const targetRef = await (host as unknown as { sealChatMemberRef(v: number, c: string, t: number): Promise<string> })
      .sealChatMemberRef(100, 'group_session_1', 12345)
    const legacyRemove = await removeGroupMember(host, 'group-source-ref', targetRef, {
      preventRejoin: true,
      purgeMessages: true,
    })
    expect(legacyRemove.purgeMessages).toBeUndefined()

    // 2. Cross-group / cross-user opaque token rejection (403)
    const logsPage = await listGroupModerationLogs(host, 'group-source-ref')
    const otherGroupHost = {
      ...(host as Record<string, unknown>),
      source: {
        openSourceRef: async () => ({ kind: 'group_chat' as const, ownerRef: 'different_group_session' }),
      },
    } as never
    await expect(purgeGroupMemberMessages(otherGroupHost, 'other-group-ref', {
      retroactivePurgeRef: logsPage.items[0]!.retroactivePurgeRef!,
    })).rejects.toMatchObject({ code: 'retroactive-purge-ref-invalid', httpStatus: 403 })
    await expect(listGroupModerationLogs(otherGroupHost, 'other-group-ref', {
      cursor: logsPage.nextCursor!,
    })).rejects.toMatchObject({ code: 'moderation-log-cursor-invalid', httpStatus: 403 })

    // 3. Multi-page composite cursor when official stream ends on page 1 while governance stream has page 2
    const session = { userId: 100, accessToken: 'tok', refreshToken: 'ref' }
    const officialQueryCalls: string[] = []
    const govListCalls: string[] = []
    const notifService = new OfficialNotificationService({
      config: { environment: 'test' },
      requireSession: async () => session,
      accountScopedSession: async () => session,
      requestScope: () => 'test:100',
      invalidateKey: vi.fn(),
      runCompositeOwnerRead: async (_k: string, _p: unknown, fn: (s: AbortSignal) => Promise<unknown>) => await fn(new AbortController().signal),
      authenticatedPost: async (_path: string, body: Record<string, unknown>) => {
        officialQueryCalls.push(String(body.cursor ?? ''))
        return { items: [], next_cursor: '' }
      },
      authenticatedChatPost: async (_path: string, body: Record<string, unknown>) => {
        const cur = String(body.cursor ?? '')
        govListCalls.push(cur)
        if (cur === '') {
          return {
            items: [{ notice_uid: 'gov-p1-uuid', title: '通知1', body_markdown: '内容1', created_at: 2000, read_at: 0 }],
            has_more: true,
            next_cursor: 'gov-cursor-2',
          }
        }
        return {
          items: [{ notice_uid: 'gov-p2-uuid', title: '通知2', body_markdown: '内容2', created_at: 1000, read_at: 0 }],
          has_more: false,
          next_cursor: '',
        }
      },
    } as never, { includeGovernanceNotices: true })
    const p1 = await notifService.list('')
    expect(p1.items.map(i => i.id)).toEqual(['govn_gov-p1-uuid'])
    expect(p1.nextCursor).toMatch(/^govcursor1:/)
    const p2 = await notifService.list(p1.nextCursor)
    expect(p2.items.map(i => i.id)).toEqual(['govn_gov-p2-uuid'])
    expect(p2.nextCursor).toBe('')
    expect(officialQueryCalls).toEqual([''])
    expect(govListCalls).toEqual(['', 'gov-cursor-2'])

    // 4. client_operation_uid conditional payload branches on removeGroupMember
    const updateBodies: Array<Record<string, unknown>> = []
    const { host: bodyHost } = createMockMembershipHost(async (path, body) => {
      if (path === '/api/v1/chats/members/update') updateBodies.push(body)
      return {
        chat_session_uid: 'group_session_1',
        item: { user_id: 12345, status: 3, join_restricted: false },
      }
    })
    await removeGroupMember(bodyHost, 'group-source-ref', targetRef)
    expect(updateBodies[0]).not.toHaveProperty('client_operation_uid')
    expect(updateBodies[0]).not.toHaveProperty('purge_messages')
    await removeGroupMember(bodyHost, 'group-source-ref', targetRef, { purgeMessages: false })
    expect(updateBodies[1]).not.toHaveProperty('client_operation_uid')
    expect(updateBodies[1]).toMatchObject({ purge_messages: false })
    await removeGroupMember(bodyHost, 'group-source-ref', targetRef, { purgeMessages: true })
    expect(typeof updateBodies[2]?.client_operation_uid).toBe('string')
    expect(String(updateBodies[2]?.client_operation_uid).length).toBeGreaterThan(8)
    await removeGroupMember(bodyHost, 'group-source-ref', targetRef, { clientOperationUid: 'explicit-op-uid-9' })
    expect(updateBodies[3]).toMatchObject({ client_operation_uid: 'explicit-op-uid-9' })

    // 5. Default standalone OfficialNotificationService does not call governance transport and rejects composite cursor
    const unexpectedChatPost = vi.fn()
    const defaultNotifService = new OfficialNotificationService({
      config: { environment: 'test' },
      requireSession: async () => session,
      accountScopedSession: async () => session,
      requestScope: () => 'test:100',
      invalidateKey: vi.fn(),
      runCompositeOwnerRead: async (_k: string, _p: unknown, fn: (s: AbortSignal) => Promise<unknown>) => await fn(new AbortController().signal),
      authenticatedPost: async (path: string) =>
        path.endsWith('/summary') ? { total: 1, unread_count: 0 } : { items: [], next_cursor: '' },
      authenticatedChatPost: unexpectedChatPost,
    } as never)
    await expect(defaultNotifService.summary()).resolves.toEqual({ total: 1, unreadCount: 0 })
    await expect(defaultNotifService.list('')).resolves.toEqual({ items: [], nextCursor: '' })
    await expect(defaultNotifService.list(p1.nextCursor)).rejects.toMatchObject({ code: 'official-notification-invalid' })
    await expect(defaultNotifService.detail('govn_gov-p1-uuid')).rejects.toMatchObject({ code: 'official-notification-not-found' })
    expect(unexpectedChatPost).not.toHaveBeenCalled()

    // 6. Account switch between Phase 1 (after Record post-check passes) and Phase 2 (Chat governance entry) rejects cleanly
    let activeSession = { userId: 100, accessToken: 'tok-100', refreshToken: 'ref-100' }
    let requireCalls = 0
    const crossAccountChatPost = vi.fn()
    const pinnedNotifService = new OfficialNotificationService({
      config: { environment: 'test' },
      requireSession: async () => {
        requireCalls += 1
        if (requireCalls === 3) {
          // 1st call: pinnedSession; 2nd call: Phase 1 request(); 3rd call: Phase 2 requestGovernance() after Phase 1 post-check passed!
          activeSession = { userId: 202, accessToken: 'tok-202', refreshToken: 'ref-202' }
        }
        return activeSession
      },
      accountScopedSession: async () => activeSession,
      requestScope: (uid: number) => `test:${uid}`,
      invalidateKey: vi.fn(),
      runCompositeOwnerRead: async (_k: string, _p: unknown, fn: (s: AbortSignal) => Promise<unknown>) => await fn(new AbortController().signal),
      authenticatedPost: async (path: string) =>
        path.endsWith('/summary') ? { total: 2, unread_count: 1 } : { items: [], next_cursor: '' },
      authenticatedChatPost: crossAccountChatPost,
    } as never, { includeGovernanceNotices: true })
    await expect(pinnedNotifService.list('')).rejects.toMatchObject({ code: 'official-notification-account-changed' })
    activeSession = { userId: 100, accessToken: 'tok-100', refreshToken: 'ref-100' }
    requireCalls = 0
    await expect(pinnedNotifService.summary()).rejects.toMatchObject({ code: 'official-notification-account-changed' })
    expect(crossAccountChatPost).not.toHaveBeenCalled()
  })
})
