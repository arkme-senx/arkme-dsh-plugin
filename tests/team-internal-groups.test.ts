import { describe, expect, it, vi } from 'vitest'
import { canChooseTeamGroupIdentity, type TeamGroupContext } from '../src/team-group-contract.js'
import { GroupService } from '../src/services/group-service.js'
import { ArkmePluginError } from '../src/services/service.js'

describe('team internal groups contract', () => {
  const sampleTeam = {
    teamRef: 'team-ref-42',
    name: '森果研发',
    jotmoId: 'senguo_rd',
    currentUserRole: 'member' as const,
  } as TeamGroupContext['teams'][number]

  it('suppresses speaking identity picker when membershipPolicy alone is team_internal', () => {
    const ctx: TeamGroupContext = {
      state: 'ready',
      membershipPolicy: 'team_internal',
      teams: [sampleTeam],
    }
    expect(canChooseTeamGroupIdentity(ctx)).toBe(false)
  })

  it('suppresses speaking identity picker when isInternalGroup alone is true (backward-compat independent policy)', () => {
    const ctx: TeamGroupContext = {
      state: 'ready',
      membershipPolicy: 'independent',
      isInternalGroup: true,
      teams: [sampleTeam],
    }
    expect(canChooseTeamGroupIdentity(ctx)).toBe(false)
  })

  it('suppresses speaking identity picker when canSelectIdentity alone is false', () => {
    const ctx: TeamGroupContext = {
      state: 'ready',
      membershipPolicy: 'independent',
      canSelectIdentity: false,
      teams: [sampleTeam],
    }
    expect(canChooseTeamGroupIdentity(ctx)).toBe(false)
  })

  it('allows speaking identity picker on normal independent group with teams', () => {
    const ctx: TeamGroupContext = {
      state: 'ready',
      membershipPolicy: 'independent',
      canSelectIdentity: true,
      teams: [sampleTeam],
    }
    expect(canChooseTeamGroupIdentity(ctx)).toBe(true)
  })
})

describe('GroupService internal group operations', () => {
  const makeService = (chatPost: ReturnType<typeof vi.fn>) => {
    const runtime = {
      config: { environment: 'test' },
      requireSession: vi.fn().mockResolvedValue({ userId: 11, accessToken: 'tok' }),
      authenticatedChatPost: chatPost,
    } as unknown as ConstructorParameters<typeof GroupService>[0]
    const source = {
      openSourceRef: vi.fn().mockResolvedValue({ version: 1, userId: 11, kind: 'group_chat', ownerRef: 'chat-uid-1', displayName: '研发群' }),
      authorizeGroupDelegation: vi.fn().mockResolvedValue(undefined),
      sealSourceRef: vi.fn().mockResolvedValue('sealed-ref'),
      chatDirectorySourceKey: vi.fn().mockResolvedValue('source-key-1'),
      chatSourceFromBundle: vi.fn().mockResolvedValue({ sourceRef: 'sealed-ref', sourceKey: 'source-key-1', kind: 'group_chat', displayName: '研发群', activeAtMillis: 1, unreadCount: 0 }),
      setChatSourceByKey: vi.fn(),
      invalidateSourceListCache: vi.fn(),
    } as unknown as ConstructorParameters<typeof GroupService>[1]
    const profile = {} as unknown as ConstructorParameters<typeof GroupService>[2]
    const resolveTeamId = vi.fn().mockResolvedValue('42')
    return {
      service: new GroupService(runtime, source, profile, undefined, undefined, resolveTeamId),
      chatPost,
      source,
      resolveTeamId,
    }
  }

  it('rejects createGroup when both ownerTeamRef and internalTeamRef are passed', async () => {
    const chatPost = vi.fn()
    const { service } = makeService(chatPost)
    await expect(service.createGroup('冲突群', '0195c8e0-1111-7111-8111-111111111111', {
      ownerTeamRef: 'team-ref-42',
      internalTeamRef: 'team-ref-42',
    })).rejects.toThrow(ArkmePluginError)
    expect(chatPost).not.toHaveBeenCalled()
  })

  it('forces is_public=false and sends internal_team_id on internal group createGroup', async () => {
    const chatPost = vi.fn().mockResolvedValue({ session: { chat_session_uid: '0195c8e0-1111-7111-8111-111111111111', session_kind: 2, title: '内部群', internal_team_id: '42' } })
    const { service } = makeService(chatPost)
    await service.createGroup('内部群', '0195c8e0-1111-7111-8111-111111111111', {
      isPublic: true,
      internalTeamRef: 'team-ref-42',
    })
    expect(chatPost).toHaveBeenCalledWith(
      '/api/v1/chats/create-group',
      expect.objectContaining({ internal_team_id: '42', is_public: false }),
      expect.anything(),
      undefined,
    )
    const payload = chatPost.mock.calls[0]![1] as Record<string, unknown>
    expect(payload.owner_kind).toBeUndefined()
    expect(payload.owner_team_id).toBeUndefined()
  })

  it('parses numeric team_id in candidates and departed_self_only in groupSettings', async () => {
    const chatPost = vi.fn()
      .mockResolvedValueOnce({
        chat_session_uid: 'chat-uid-1',
        eligible: true,
        group_member_count: 3,
        candidates: [{ team_id: 42, name: '森果研发', jotmo_id: 'senguo_rd', group_member_count: 3 }],
      })
      .mockResolvedValueOnce({
        access_kind: 'departed_self_only',
        session: { chat_session_uid: 'chat-uid-1', session_kind: 2, title: '冻结群名', internal_team_id: 42 },
        current_member: { role: 3, status: 3, has_departed_self_archive: true },
        current_policy: { mute_state: 1, notify_state: 1, update_at: 100 },
      })
    const { service } = makeService(chatPost)
    const cands = await service.listInternalGroupCandidates('ref-1', undefined, { accountScope: 'test:11' })
    expect(cands.eligible).toBe(true)
    expect(cands.candidates).toHaveLength(1)
    expect(cands.candidates[0]!.teamId).toBe('42')

    const settings = await service.groupSettings('ref-1')
    expect(settings.isInternalGroup).toBe(true)
    expect(settings.internalTeam?.teamId).toBe('42')
    expect(settings.isDepartedSelfOnly).toBe(true)
    expect(settings.canRename).toBe(false)
    expect(settings.canDissolve).toBe(false)
    expect(settings.canTransferOwner).toBe(false)
    expect(settings.canLeave).toBe(false)
  })

  it('enforces accountScope mismatch 409 on bind/unbind/candidates', async () => {
    const chatPost = vi.fn()
    const { service } = makeService(chatPost)
    await expect(service.listInternalGroupCandidates('ref-1', undefined, { accountScope: 'test:999' })).rejects.toThrow('账号已切换')
    await expect(service.bindInternalGroup('ref-1', '42', undefined, { accountScope: 'test:999' })).rejects.toThrow('账号已切换')
    await expect(service.unbindInternalGroup('ref-1', undefined, { accountScope: 'test:999' })).rejects.toThrow('账号已切换')
    expect(chatPost).not.toHaveBeenCalled()
  })

  it('rejects internal group conversion endpoints when opened via groupDelegation', async () => {
    const chatPost = vi.fn()
    const { service, source } = makeService(chatPost)
    ;(source.openSourceRef as ReturnType<typeof vi.fn>).mockResolvedValue({
      version: 1,
      userId: 11,
      kind: 'group_chat',
      ownerRef: 'chat-uid-1',
      displayName: '代理群',
      groupDelegation: { teamId: '42', accessRef: 'delegated-ref' },
    })
    await expect(service.listInternalGroupCandidates('ref-1')).rejects.toThrow('团队代理视图下不支持内部群双向转换')
    await expect(service.bindInternalGroup('ref-1', '42')).rejects.toThrow('团队代理视图下不支持内部群双向转换')
    await expect(service.unbindInternalGroup('ref-1')).rejects.toThrow('团队代理视图下不支持内部群双向转换')
    expect(chatPost).not.toHaveBeenCalled()
  })
})
