import { describe, expect, it, vi } from 'vitest'
import { cachedMemberItem } from '../src/member-directory.js'
import { projectChatMembers, sourceMembersPresentation } from '../src/services/chat-service/membership-and-reads.js'
import { humanMentionMetadata } from '../src/services/chat-service/message-writes.js'

const session = {
  userId: 1001,
  accessToken: 'tok',
  refreshToken: 'ref',
  environment: 'test' as const,
  expiresAtMillis: Date.now() + 3600_000,
}

const groupSource = {
  kind: 'group_chat' as const,
  userId: 1001,
  ownerRef: 'grp-pure-team-1',
  displayName: '森果云',
}

describe('team group pure-member bugs', () => {
  it('cachedMemberItem preserves valid membershipKind and rejects invalid values', () => {
    const base = {
      memberRef: 'm-1',
      role: 'member' as const,
      status: 'active' as const,
      isSelf: false,
      isOwner: false,
      joinedAtMillis: 1000,
      displayName: '曾莉',
      recordCount: 0,
      mentionCount: 0,
    }
    expect(cachedMemberItem({ ...base, membershipKind: 'team_delegation' })?.membershipKind).toBe('team_delegation')
    expect(cachedMemberItem({ ...base, membershipKind: 'personal_membership' })?.membershipKind).toBe('personal_membership')
    expect(cachedMemberItem({ ...base, membershipKind: 'bogus' as never })).toBeUndefined()
  })

  it('sourceMembersPresentation keeps team_delegation member for hover card and excludes it from personal SQLite cache', async () => {
    const mergeConversationMembers = vi.fn().mockResolvedValue(undefined)
    const host = {
      runtime: {
        requireSession: vi.fn().mockResolvedValue(session),
        memberCacheEpoch: () => 1,
        stateStore: { mergeConversationMembers },
      },
      source: {
        openSourceRef: vi.fn().mockResolvedValue(groupSource),
        sourceItem: vi.fn().mockResolvedValue({ sourceRef: 'src-1', kind: 'group_chat', displayName: '森果云' }),
        sourceScopeKey: vi.fn().mockResolvedValue('grp-pure-team-1'),
      },
      openChatMemberRef: vi.fn().mockImplementation(async (ref: string) => ({
        targetUserId: ref === 'ref-personal' ? 2001 : 2002,
      })),
      sealChatMemberRef: vi.fn().mockImplementation(async (_u: number, _g: string, id: number) => id === 2001 ? 'ref-personal' : 'ref-team'),
      sealChatHumanMentionRef: vi.fn().mockImplementation(async (_u: number, _g: string, id: number, name: string) => `mention-${id}-${name}`),
      memberRead: vi.fn().mockResolvedValue({
        chat_session_uid: groupSource.ownerRef,
        items: [
          { user_id: 2001, role: 3, status: 1, join_at: 1000, display_name: '个人成员', extra: { record_count: 1, mention_count: 0 } },
          { user_id: 2002, role: 3, status: 1, join_at: 2000, display_name: '曾莉', membership_kind: 'team_delegation', extra: { record_count: 3, mention_count: 1 } },
        ],
      }),
      profile: {
        publicProfileSummariesByUserIds: vi.fn().mockResolvedValue(new Map([
          [2001, { displayName: '个人成员', avatarUrl: 'https://cdn/1.png' }],
          [2002, { displayName: '曾莉', avatarUrl: 'https://cdn/2.png' }],
        ])),
        sealProfileImageRef: vi.fn().mockImplementation(async (_u: number, id: number) => `avatar-${id}`),
      },
    } as never

    const res = await sourceMembersPresentation(host, 'src-1', ['ref-personal', 'ref-team'])
    expect(res.removedMemberRefs).toEqual([])
    expect(res.items.find(i => i.memberRef === 'ref-team')).toMatchObject({
      displayName: '曾莉',
      membershipKind: 'team_delegation',
      mentionRef: 'mention-2002-曾莉',
      recordCount: 3,
      mentionCount: 1,
    })
    expect(mergeConversationMembers).toHaveBeenCalledTimes(1)
    const cachedUpdate = mergeConversationMembers.mock.calls[0]?.[2]
    expect(cachedUpdate.items.map((i: { memberRef: string }) => i.memberRef)).toEqual(['ref-personal'])
  })

  it('projectChatMembers passes through membershipKind only when recognized', async () => {
    const host = {
      profile: {
        publicProfileSummariesByUserIds: vi.fn().mockResolvedValue(new Map()),
        sealProfileImageRef: vi.fn(),
      },
      source: { privateChatViewerLabelsByUserIds: vi.fn().mockResolvedValue(new Map()) },
      sealChatMemberRef: vi.fn().mockImplementation(async (_u: number, _g: string, id: number) => `m-${id}`),
      sealChatHumanMentionRef: vi.fn().mockImplementation(async (_u: number, _g: string, id: number) => `mt-${id}`),
    } as never
    const items = await projectChatMembers(host, 'grp-1', [
      { user_id: 2002, role: 3, status: 1, join_at: 1000, display_name: '曾莉', membership_kind: 'team_delegation' },
      { user_id: 2003, role: 3, status: 1, join_at: 1001, display_name: '同事', membership_kind: 'unexpected' },
    ], session, { includeViewerLabels: false, includeHumanMentionRefs: true })
    expect(items.find(i => i.memberRef === 'm-2002')?.membershipKind).toBe('team_delegation')
    expect(items.find(i => i.memberRef === 'm-2003')?.membershipKind).toBeUndefined()
  })

  it('humanMentionMetadata falls back to /api/v1/chats/members/by-user-ids for active pure team members and still rejects outsiders', async () => {
    const memberRead = vi.fn().mockResolvedValue({
      chat_session_uid: groupSource.ownerRef,
      items: [{ user_id: 2002, status: 1, membership_kind: 'team_delegation' }],
    })
    const host = {
      rawChatMembers: vi.fn().mockResolvedValue([]),
      memberRead,
      openChatHumanMentionRef: vi.fn().mockImplementation(async (ref: string) => {
        if (ref === 'mt-zengli') return { targetUserId: 2002, displayNameSnapshot: '曾莉' }
        return { targetUserId: 9999, displayNameSnapshot: '外部人' }
      }),
    } as never

    const result = await humanMentionMetadata(
      host,
      groupSource,
      '@曾莉 你好',
      '@曾莉 你好',
      [{ mentionRef: 'mt-zengli', startIndex: 0, length: 3 }],
      session,
    )
    expect(result).toEqual([{ user_id: 2002, display_name_snapshot: '曾莉', start_index: 0, length: 3 }])
    expect(memberRead).toHaveBeenCalledWith(
      session,
      groupSource,
      '/api/v1/chats/members/by-user-ids',
      { chat_session_uid: groupSource.ownerRef, user_ids: [2002], active_only: true, include_stats: false },
      undefined,
    )

    await expect(humanMentionMetadata(
      host,
      groupSource,
      '@外部人 你好',
      '@外部人 你好',
      [{ mentionRef: 'mt-outsider', startIndex: 0, length: 4 }],
      session,
    )).rejects.toMatchObject({ code: 'chat-member-ref-stale' })
  })
})
