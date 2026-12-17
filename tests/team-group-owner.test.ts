import { describe, expect, it } from 'vitest'
import { ArkmeService, type ArkmeServiceConfig } from '../src/arkme-service.js'
import type { ArkmeSessionCredentials } from '../src/keychain-store.js'
import { groupToolModules } from '../src/tools/business/groups/index.js'
import { teamGroupsReadTool, teamGroupsChangeTool } from '../src/tools/business/conversation/team-groups.js'
import { teamMemberTools } from '../src/tools/business/contacts/team-members.js'
import type { ArkmeCoreToolPorts } from '../src/tools/ports/index.js'

const config: ArkmeServiceConfig = {
  environment: 'test', authBaseUrl: 'https://auth.test', recordBaseUrl: 'https://record.test',
  chatBaseUrl: 'https://chat.test', botBaseUrl: 'https://bot.test', imBaseUrl: 'https://im.test',
  webrtcBaseUrl: 'https://webrtc.test', worldBaseUrl: 'https://world.test', relationBaseUrl: 'https://relation.test',
  teamBaseUrl: 'https://team.test',
  intelligentBaseUrl: 'https://intelligent.test', audioBaseUrl: 'https://audio.test', routePath: '/arkme-self/api',
  requestTimeoutMs: 5000, maxTextLength: 20_000, geetestCaptchaId: 'test',
}

class Sessions {
  session: ArkmeSessionCredentials | undefined = { userId: 1001, accessToken: 'access', refreshToken: 'refresh' }
  async read() { return this.session }
  async write(value: ArkmeSessionCredentials) { this.session = value }
  async delete() { this.session = undefined }
}

const state = { async uniqueCode() { return 'team-group-owner-test-device' } } as never
const ok = (data: unknown) => new Response(JSON.stringify({ code: 200, data }), {
  headers: { 'content-type': 'application/json' },
})

describe('Team group owner & multi-entry join host contracts', () => {
  it('creates a team-owned group using sealed teamRef without exposing raw IDs', async () => {
    const calls: Array<{ url: string; body: Record<string, unknown> }> = []
    const service = new ArkmeService(config, new Sessions(), state, async (input, init) => {
      const url = String(input)
      const body = init?.body ? JSON.parse(String(init.body)) as Record<string, unknown> : {}
      calls.push({ url, body })
      if (url.endsWith('/api/v1/team/list-mine')) {
        return ok({ teams: [{ team_id: '77', name: 'Arkme 核心团队', jotmo_id: 'arkme_core', role: 1, membership_revision: 3 }] })
      }
      if (url.endsWith('/api/v1/chats/create-group')) {
        return ok({
          session: { chat_session_uid: body.chat_session_uid, session_kind: 2, title: body.title, last_active_at: 1, last_seq: 0 },
          current_policy: {}, unread_snapshot: { unread_count: 0 },
          owner_display: { kind: 'team', team_id: '77', name: 'Arkme 核心团队', jotmo_id: 'arkme_core' },
        })
      }
      return ok({})
    })

    const teams = await service.executeTeamApp('team.app.teams', {}) as Array<{ teamRef: string; name: string }>
    expect(teams).toHaveLength(1)

    const created = await service.createGroup('研发群', 'ccfe56ca-4d7a-4c95-b383-fce1c65a635b', {
      ownerTeamRef: teams[0]!.teamRef,
      isPublic: true,
    })
    expect(created.kind).toBe('group_chat')
    const createCall = calls.find(c => c.url.endsWith('/api/v1/chats/create-group'))
    expect(createCall?.body).toMatchObject({
      owner_kind: 'team',
      owner_team_id: '77',
      title: '研发群',
      is_public: true,
    })
  })

  it('defaults share_history_with_team to true on personal-to-team ownership transfer and allows false override', async () => {
    const calls: Array<{ url: string; body: Record<string, unknown> }> = []
    const service = new ArkmeService(config, new Sessions(), state, async (input, init) => {
      const url = String(input)
      const body = init?.body ? JSON.parse(String(init.body)) as Record<string, unknown> : {}
      calls.push({ url, body })
      if (url.endsWith('/api/v1/team/list-mine')) {
        return ok({ teams: [{ team_id: '88', name: '产品团队', jotmo_id: 'prod_team', role: 1, membership_revision: 1 }] })
      }
      if (url.endsWith('/api/v1/chats/create-group')) {
        return ok({
          session: { chat_session_uid: body.chat_session_uid, session_kind: 2, title: body.title, last_active_at: 1, last_seq: 0 },
          current_member: { user_id: 1001, role: 1, status: 1 },
          current_policy: {}, unread_snapshot: { unread_count: 0 },
        })
      }
      if (url.endsWith('/api/v1/chats/detail')) {
        return ok({
          session: { chat_session_uid: body.chat_session_uid, session_kind: 2, title: '产品讨论群', last_active_at: 1, last_seq: 5 },
          current_member: null,
          current_policy: { mute_state: 1, notify_state: 1, update_at: 100 },
          unread_snapshot: { unread_count: 0 },
          owner_display: { kind: 'team', team_id: '88', name: '产品团队', jotmo_id: 'prod_team' },
          acting_as: { kind: 'team', team_id: '88', team_name: '产品团队', team_role: 2, role_label: '管理员' },
          capabilities: {
            can_view_config: true, can_edit_config: true, can_rename: true, can_manage_members: true,
            can_manage_teams: true, can_manage_approvals: true, can_manage_ai_polish_rules: true,
            can_manage_ai_polish_model: false, can_view_leave_events: true, can_withdraw_others: true,
            can_transfer_owner: false, can_dissolve: false, has_governance_access: true,
          },
          team_count: 2,
        })
      }
      if (url.endsWith('/api/v1/chats/governance/owner/transfer')) {
        return ok({
          owner_display: { kind: body.target_owner_kind, team_id: body.target_team_id, name: '产品团队' },
        })
      }
      return ok({})
    })

    const teams = await service.executeTeamApp('team.app.teams', {}) as Array<{ teamRef: string }>
    const group = await service.createGroup('产品讨论群', '11111111-2222-4333-8444-555555555555')

    // 1. Default personal -> team transfer MUST send share_history_with_team: true ("所有历史一并转")
    const resDefault = await service.transferGroupOwner(group.sourceRef, {
      targetOwnerKind: 'team',
      targetTeamRef: teams[0]!.teamRef,
    })
    expect(resDefault.status).toBe('ok')
    expect(resDefault.ownerDisplay.kind).toBe('team')
    const transferCalls = calls.filter(c => c.url.endsWith('/api/v1/chats/governance/owner/transfer'))
    expect(transferCalls[0]?.body).toMatchObject({
      target_owner_kind: 'team',
      target_team_id: '88',
      share_history_with_team: true,
      keep_personal_membership: true,
      keep_team_membership: true,
    })
    expect(transferCalls[0]?.body).not.toHaveProperty('update_at')

    // 2. Secondary option shareHistoryWithTeam: false sends false explicitly
    await service.transferGroupOwner(group.sourceRef, {
      targetOwnerKind: 'team',
      targetTeamRef: teams[0]!.teamRef,
      shareHistoryWithTeam: false,
    })
    expect(calls.filter(c => c.url.endsWith('/api/v1/chats/governance/owner/transfer'))[1]?.body).toMatchObject({
      share_history_with_team: false,
    })

    // 3. Capability-driven groupSettings honors team Admin governance (canRename=true, canDissolve=false, canTransferOwner=false)
    const settings = await service.groupSettings(group.sourceRef)
    expect(settings.canRename).toBe(true)
    expect(settings.canDissolve).toBe(false)
    expect(settings.canTransferOwner).toBe(false)
    expect(settings.ownerDisplay?.kind).toBe('team')
    expect(settings.actingAs?.teamRole).toBe(2)
    expect(settings.teamCount).toBe(2)
  })

  it('supports external team invites, team pending invites list, accept_invite, and team member set-role', async () => {
    const calls: Array<{ url: string; body: Record<string, unknown> }> = []
    const service = new ArkmeService(config, new Sessions(), state, async (input, init) => {
      const url = String(input)
      const body = init?.body ? JSON.parse(String(init.body)) as Record<string, unknown> : {}
      calls.push({ url, body })
      if (url.endsWith('/api/v1/team/list-mine')) {
        return ok({ teams: [{ team_id: '99', name: '合作团队', jotmo_id: 'partner_team', role: 1, membership_revision: 2 }] })
      }
      if (url.endsWith('/api/v1/team/members/snapshot')) {
        return ok({
          membership_revision: 2,
          can_add_members: true,
          member_count: 2,
          items: [{ user_id: 2002, display_name: '同事A', jotmo_id: 'colleague_a', identity_state: 'ready', role: 3, joined_at: 100, can_remove: true, can_set_role: true }],
          has_more: false,
        })
      }
      if (url.endsWith('/api/v1/team/members/set-role')) {
        return ok({ team_id: body.team_id, target_user_id: body.target_user_id, role: body.role })
      }
      if (url.endsWith('/api/v1/chats/team-group/invites')) {
        return ok({
          items: [{
            chat_session_uid: 'group-ext-1',
            group_title: '跨团队联合群',
            invite_note: '欢迎一起协作',
            expected_revision: 1,
            admission: { admission_uid: 'adm-1', accepted_at: 1700000000000, command: { chat_session_uid: 'group-ext-1', team_id: '99' } },
            team: { name: '合作团队', jotmo_id: 'partner_team' },
          }],
          has_more: false,
        })
      }
      if (url.endsWith('/api/v1/chats/team-group/command')) {
        return ok({
          state: body.action === 'accept_invite' ? 'joined' : 'invited',
          access_status: 'available',
          command: { request_uid: body.request_uid },
          current_membership: { revision: 2 },
        })
      }
      return ok({})
    })

    const teams = await service.executeTeamApp('team.app.teams', {}) as Array<{ teamRef: string }>
    const members = await service.executeTeamApp('team.app.members', { teamRef: teams[0]!.teamRef }) as { items: Array<{ userRef: string; canSetRole?: boolean }> }
    expect(members.items[0]?.canSetRole).toBe(true)

    await service.setTeamMemberRole(members.items[0]!.userRef, 'admin')
    expect(calls.find(c => c.url.endsWith('/api/v1/team/members/set-role'))?.body).toMatchObject({
      team_id: '99', target_user_id: '2002', role: 2,
    })

    const invitesPage = await service.teamGroups({ operation: 'invites', teamRef: teams[0]!.teamRef }) as { items: Array<{ admissionRef: string; groupTitle: string }> }
    expect(invitesPage.items).toHaveLength(1)
    expect(invitesPage.items[0]?.groupTitle).toBe('跨团队联合群')

    const accepted = await service.teamGroups({
      operation: 'command',
      command: {
        action: 'accept_invite',
        admissionRef: invitesPage.items[0]!.admissionRef,
        requestUid: 'req-accept-1',
        expectedRevision: 1,
      },
    }) as { state: string }
    expect(accepted.state).toBe('joined')
    expect(calls.find(c => c.url.endsWith('/api/v1/chats/team-group/command'))?.body).toMatchObject({
      action: 'accept_invite',
      chat_session_uid: 'group-ext-1',
      team_id: '99',
      target_request_uid: 'adm-1',
    })
  })

  it('registers DSH tools for team group transfer, external invites, and team admin set-role', async () => {
    const toolNames = [
      ...groupToolModules.map(m => m.meta.toolName),
      teamGroupsReadTool.meta.toolName,
      teamGroupsChangeTool.meta.toolName,
      ...teamMemberTools.map(m => m.meta.toolName),
    ]
    expect(toolNames).toContain('arkme_group_create')
    expect(toolNames).toContain('arkme_group_owner_transfer')
    expect(toolNames).toContain('arkme_team_groups_read')
    expect(toolNames).toContain('arkme_team_groups_change')
    expect(toolNames).toContain('arkme_team_member_set_role')

    let receivedShareHistory: boolean | undefined
    const transferTool = groupToolModules.find(m => m.meta.toolName === 'arkme_group_owner_transfer')!.create({
      transferGroupOwner: async (_ref, input) => {
        receivedShareHistory = input.shareHistoryWithTeam
        return { status: 'ok', ownerDisplay: { kind: 'team', name: 'T' } }
      },
    } as unknown as ArkmeCoreToolPorts)
    await transferTool.execute({ group_source_ref: 'src-1', target_owner_kind: 'team', target_team_ref: 'team-1' }, { callId: 'c1', signal: new AbortController().signal } as never)
    expect(receivedShareHistory).toBe(true)
  })

  it('validates boundaries: invalid jotmo_id, self set-role, capabilities fallback, and transfer ownerDisplay fallback', async () => {
    const service = new ArkmeService(config, new Sessions(), state, async (input, init) => {
      const url = String(input)
      const body = init?.body ? JSON.parse(String(init.body)) as Record<string, unknown> : {}
      if (url.endsWith('/api/v1/team/list-mine')) {
        return ok({ teams: [{ team_id: '55', name: '边界测试团队', jotmo_id: 'edge_team', role: 1, membership_revision: 1 }] })
      }
      if (url.endsWith('/api/v1/team/members/snapshot')) {
        return ok({
          membership_revision: 1,
          can_add_members: true,
          member_count: 1,
          items: [{ user_id: 1001, display_name: '我自己', jotmo_id: 'self_user', identity_state: 'ready', role: 1, joined_at: 100, can_remove: false, can_set_role: false }],
          has_more: false,
        })
      }
      if (url.endsWith('/api/v1/chats/create-group')) {
        return ok({
          session: { chat_session_uid: body.chat_session_uid, session_kind: 2, title: body.title, last_active_at: 1, last_seq: 0 },
          current_member: { user_id: 1001, role: 1, status: 1 },
          current_policy: {}, unread_snapshot: { unread_count: 0 },
        })
      }
      if (url.endsWith('/api/v1/chats/detail')) {
        return ok({
          session: { chat_session_uid: body.chat_session_uid, session_kind: 2, title: '旧版群', last_active_at: 1, last_seq: 0 },
          current_member: { user_id: 1001, role: 1, status: 1 },
          current_policy: { mute_state: 1, notify_state: 1, update_at: 10 },
          unread_snapshot: { unread_count: 0 },
        })
      }
      if (url.endsWith('/api/v1/chats/governance/owner/transfer')) {
        return ok({})
      }
      return ok({})
    })

    const teams = await service.executeTeamApp('team.app.teams', {}) as Array<{ teamRef: string }>
    const members = await service.executeTeamApp('team.app.members', { teamRef: teams[0]!.teamRef }) as { items: Array<{ userRef: string }> }
    // Self set-role rejected before network call
    await expect(service.setTeamMemberRole(members.items[0]!.userRef, 'member')).rejects.toMatchObject({ code: 'team-reference-invalid' })

    const group = await service.createGroup('旧版群', '22222222-3333-4444-8555-666666666666')
    // Legacy detail without capabilities falls back cleanly to personal owner role
    const legacySettings = await service.groupSettings(group.sourceRef)
    expect(legacySettings.canRename).toBe(true)
    expect(legacySettings.canDissolve).toBe(true)
    expect(legacySettings.canTransferOwner).toBe(true)

    // Invalid external jotmo_id rejected before network call
    await expect(service.teamGroups({
      operation: 'command',
      command: { sourceRef: group.sourceRef, action: 'invite', targetTeamJotmoId: 'bad handle with spaces!', requestUid: 'req-bad-1', expectedRevision: 0 },
    })).rejects.toMatchObject({ code: 'team-reference-invalid' })

    // Transfer fallback ownerDisplay never leaves name empty
    const transferRes = await service.transferGroupOwner(group.sourceRef, { targetOwnerKind: 'team', targetTeamRef: teams[0]!.teamRef })
    expect(transferRes.ownerDisplay.name).toBe('旧版群')
  })
})
