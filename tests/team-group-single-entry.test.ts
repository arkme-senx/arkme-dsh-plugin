import { describe, expect, it, vi, beforeEach } from 'vitest'
import { ArkmeService, type ArkmeServiceConfig } from '../src/arkme-service.js'
import type { ArkmeSessionCredentials } from '../src/keychain-store.js'
import {
  collectOwnedTeamGroupSourceKeys,
  computeDelegatedTeamGroupBadgeCount,
  groupTeamConversations,
  mergeTeamDirectoryRows,
} from '../src/client/team-conversation-directory.js'
import {
  clearTeamWorkspaceCache,
  readCachedTeamWorkspaceFolders,
  TEAM_FOLDERS_CACHE_PREFIX,
  writeCachedTeamWorkspaceFolders,
} from '../src/client/team-workspace-cache.js'
import type { TeamGroupContext, TeamWorkspaceFolder } from '../src/team-group-contract.js'
import type { TeamChannel } from '../src/team-app-contract.js'
import type { ArkmeSourceItem } from '../src/types.js'

const channelA: TeamChannel = {
  teamRef: 'team-ref-a',
  name: '即我',
  jotmoId: 'arkme_cn',
  canManage: true,
  enabled: true,
  publicUrl: 'https://jiwo.cc/t/arkme_cn',
  revision: 1,
}

const channelB: TeamChannel = {
  teamRef: 'team-ref-b',
  name: '协作团队',
  jotmoId: 'partner_team',
  canManage: false,
  enabled: true,
  publicUrl: 'https://jiwo.cc/t/partner_team',
  revision: 1,
}

function makeGroupRow(sourceKey: string, title: string, activeAtMillis: number, unreadCount = 0) {
  const source: ArkmeSourceItem = {
    sourceRef: `ref:${sourceKey}`,
    sourceKey,
    kind: 'group_chat',
    displayName: title,
    activeAtMillis,
    unreadCount,
  }
  return { kind: 'source' as const, source, activeAtMillis, pinned: false }
}

function makePrivateRow(sourceKey: string, title: string, activeAtMillis: number) {
  const source: ArkmeSourceItem = {
    sourceRef: `ref:${sourceKey}`,
    sourceKey,
    kind: 'private_chat',
    displayName: title,
    activeAtMillis,
    unreadCount: 0,
  }
  return { kind: 'source' as const, source, activeAtMillis, pinned: false }
}

describe('team-owned group single-entry sidebar folding & unread projection', () => {
  it('folds groups owned by an accessible team out of ordinary list while retaining non-owner joined groups and DMs', () => {
    const ownedDualKey = 'arkme-chat-source-v1.vip-group'
    const joinedMemberKey = 'arkme-chat-source-v1.community-group'
    const personalGroupKey = 'arkme-chat-source-v1.friends-group'
    const dmKey = 'arkme-chat-source-v1.dm-peer'

    const folder: TeamWorkspaceFolder = {
      channel: channelA,
      activityAt: 200,
      preview: '[即我会员1群] RinKu: 你好',
      unread: 5,
      effectiveUnread: 3,
      hasMutedUnread: true,
      groupCount: 2,
      hasPublished: true,
      groups: [
        {
          sourceKey: ownedDualKey,
          unread: 3,
          lastSeq: 3805,
          effectiveUnread: 3,
          muted: false,
          hasPersonalMembership: true,
          ownerKind: 'team',
          membershipRole: 'owner',
          isOwnerTeam: true,
        },
        {
          sourceKey: joinedMemberKey,
          unread: 2,
          lastSeq: 90,
          effectiveUnread: 0,
          muted: true,
          hasPersonalMembership: true,
          ownerKind: 'user',
          membershipRole: 'member',
          isOwnerTeam: false,
        },
      ],
    }

    const ownedKeys = collectOwnedTeamGroupSourceKeys([folder])
    expect([...ownedKeys]).toEqual([ownedDualKey])

    const ordinary = [
      makeGroupRow(ownedDualKey, '即我会员1群', 200, 3),
      makeGroupRow(joinedMemberKey, '普通参群外部群', 150, 2),
      makeGroupRow(personalGroupKey, '纯个人群', 120, 0),
      makePrivateRow(dmKey, '张三', 110),
    ]

    const merged = mergeTeamDirectoryRows(ordinary, [], true, {}, [folder])
    const rowKindsAndKeys = merged.map(row =>
      row.kind === 'team-folder'
        ? `folder:${row.group.key}`
        : row.kind === 'source'
          ? `source:${row.source.sourceKey}`
          : row.kind,
    )

    // Owned dual-membership group is folded into folder:arkme_cn; member-only joined group, personal group, and DM remain.
    expect(rowKindsAndKeys).toEqual([
      'folder:arkme_cn',
      `source:${joinedMemberKey}`,
      `source:${personalGroupKey}`,
      `source:${dmKey}`,
    ])

    // Team folder row reflects effectiveUnread (3) and muted unread flag, not raw 5.
    const groups = groupTeamConversations([], true, [folder])
    expect(groups).toHaveLength(1)
    expect(groups[0]).toMatchObject({
      key: 'arkme_cn',
      unread: 5,
      attentionUnread: 3,
      hasMutedUnread: true,
    })

    // Fail-open when workspaceFolders is empty (e.g. transferred back to personal or folders fetch failed): external entry reappears.
    const restored = mergeTeamDirectoryRows(ordinary, [], true, {}, [])
    expect(restored.filter(r => r.kind === 'source').map(r => r.source.sourceKey)).toContain(ownedDualKey)
  })

  it('computes pure-team delegated badge supplement without double-counting dual-membership or multi-team groups', () => {
    const folders: TeamWorkspaceFolder[] = [
      {
        channel: channelA,
        activityAt: 300,
        preview: '',
        unread: 16,
        effectiveUnread: 9,
        hasMutedUnread: true,
        groupCount: 5,
        hasPublished: true,
        groups: [
          // Dual membership: already counted by personal directory -> must contribute 0 here.
          { sourceKey: 'g-dual', unread: 3, lastSeq: 10, hasPersonalMembership: true, muted: false, privacyLocked: false, isOwnerTeam: true },
          // Pure team, unmuted, unlocked -> contributes 4.
          { sourceKey: 'g-pure-shared', unread: 4, lastSeq: 20, effectiveUnread: 4, hasPersonalMembership: false, muted: false, privacyLocked: false, isOwnerTeam: true },
          // Pure team, muted -> contributes 0 to numeric badge.
          { sourceKey: 'g-pure-muted', unread: 2, lastSeq: 30, effectiveUnread: 0, hasPersonalMembership: false, muted: true, privacyLocked: false, isOwnerTeam: true },
          // Pure team, privacy locked -> contributes 0.
          { sourceKey: 'g-pure-locked', unread: 2, lastSeq: 40, effectiveUnread: 0, hasPersonalMembership: false, muted: false, privacyLocked: true, isOwnerTeam: true },
          // Pure team, effectiveUnread=0 with muted omitted -> must contribute 0, not raw unread 5.
          { sourceKey: 'g-pure-effective-zero', unread: 5, lastSeq: 45, effectiveUnread: 0, hasPersonalMembership: false, isOwnerTeam: true },
        ],
      },
      {
        channel: channelB,
        activityAt: 250,
        preview: '',
        unread: 9,
        effectiveUnread: 9,
        hasMutedUnread: false,
        groupCount: 2,
        hasPublished: true,
        groups: [
          // Same pure-team group appearing in second team -> must deduplicate, not double-count.
          { sourceKey: 'g-pure-shared', unread: 4, lastSeq: 20, hasPersonalMembership: false, muted: false, privacyLocked: false, isOwnerTeam: false },
          // Another pure-team group present locally in personal snapshot (race window) -> suppressed via knownPersonalSourceKeys.
          { sourceKey: 'g-race-personal', unread: 5, lastSeq: 50, hasPersonalMembership: false, muted: false, privacyLocked: false, isOwnerTeam: true },
        ],
      },
    ]

    const badge = computeDelegatedTeamGroupBadgeCount(folders, new Set(['g-dual', 'g-race-personal']))
    expect(badge).toBe(4)
  })

  it('persists sanitized folder summaries for zero-flicker cold-start folding and clears on account cleanup', () => {
    const store = new Map<string, string>()
    const fakeStorage = {
      get length() { return store.size },
      clear() { store.clear() },
      getItem(k: string) { return store.get(k) ?? null },
      key(i: number) { return [...store.keys()][i] ?? null },
      removeItem(k: string) { store.delete(k) },
      setItem(k: string, v: string) { store.set(k, v) },
    } as Storage

    const folder: TeamWorkspaceFolder = {
      channel: channelA,
      activityAt: 500,
      preview: '隐私敏感预览不得落盘',
      unread: 3,
      effectiveUnread: 3,
      hasMutedUnread: false,
      groupCount: 1,
      hasPublished: true,
      groups: [
        {
          sourceKey: 'g-owned-1',
          unread: 3,
          lastSeq: 55,
          title: '即我会员1群',
          isOwnerTeam: true,
          hasPersonalMembership: true,
          muted: false,
          privacyLocked: true,
        },
      ],
    }

    writeCachedTeamWorkspaceFolders('prod:11', [folder], fakeStorage)
    const restored = readCachedTeamWorkspaceFolders('prod:11', fakeStorage)
    expect(restored).toHaveLength(1)
    expect(restored![0]!.preview).toBeUndefined()
    expect(restored![0]!.groups[0]!.isOwnerTeam).toBe(true)
    expect(restored![0]!.groups[0]!.sourceKey).toBe('g-owned-1')
    expect(readCachedTeamWorkspaceFolders('prod:99', fakeStorage)).toBeUndefined()

    // Corrupt L2 payload (malformed group element) is discarded cleanly and removed.
    fakeStorage.setItem(`${TEAM_FOLDERS_CACHE_PREFIX}prod:11`, JSON.stringify({
      version: 1,
      accountKey: 'prod:11',
      savedAt: Date.now(),
      folders: [{ ...folder, groups: [null] }],
    }))
    expect(readCachedTeamWorkspaceFolders('prod:11', fakeStorage)).toBeUndefined()
    expect(fakeStorage.getItem(`${TEAM_FOLDERS_CACHE_PREFIX}prod:11`)).toBeNull()

    writeCachedTeamWorkspaceFolders('prod:11', [folder], fakeStorage)
    clearTeamWorkspaceCache('prod:11', { clearPersisted: true, storage: fakeStorage })
    expect(readCachedTeamWorkspaceFolders('prod:11', fakeStorage)).toBeUndefined()
  })
})

const hostConfig: ArkmeServiceConfig = {
  environment: 'test',
  authBaseUrl: 'https://auth.test',
  recordBaseUrl: 'https://record.test',
  chatBaseUrl: 'https://chat.test',
  botBaseUrl: 'https://bot.test',
  imBaseUrl: 'https://im.test',
  webrtcBaseUrl: 'https://webrtc.test',
  worldBaseUrl: 'https://world.test',
  relationBaseUrl: 'https://relation.test',
  teamBaseUrl: 'https://team.test',
  intelligentBaseUrl: 'https://intelligent.test',
  audioBaseUrl: 'https://audio.test',
  routePath: '/arkme-self/api',
  requestTimeoutMs: 5000,
  maxTextLength: 20_000,
  geetestCaptchaId: 'test',
}

class HostSessions {
  session: ArkmeSessionCredentials | undefined = { userId: 11, accessToken: 'access', refreshToken: 'refresh' }
  async read() { return this.session }
  async write(value: ArkmeSessionCredentials) { this.session = value }
  async delete() { this.session = undefined }
}

const hostState = { async uniqueCode() { return 'single-entry-host-test-device' } } as never
const hostOk = (data: unknown) => new Response(JSON.stringify({ code: 200, data }), {
  headers: { 'content-type': 'application/json' },
})

describe('Host single-entry contracts: workspace folders, dual-identity speaking, search dedup & transfer cleanup', () => {
  it('parses opaque isOwnerTeam/effectiveUnread/hasPersonalMembership from workspace folders without leaking raw team IDs', async () => {
    const service = new ArkmeService(hostConfig, new HostSessions(), hostState, async (input) => {
      const url = String(input)
      if (url.endsWith('/api/v1/team/workspace/folders/query')) {
        return hostOk({
          items: [
            {
              team_id: '2',
              group_count: 2,
              activity_at: 1797933533999,
              unread_count: 5,
              effective_unread_count: 3,
              has_muted_unread: true,
              channel: { team_id: '2', name: '即我', jotmo_id: 'arkme_cn', enabled: true, can_manage: true, revision: 1 },
              latest_group: {
                chat_session_uid: 'g-owned-1',
                title: '即我会员1群',
                access_kind: 'team_delegation',
                membership_policy: 'independent',
                access_ref: 'ref-owned-1',
                activity_at: 1797933533999,
                activity_seq: 3805,
                position: 'pos-1',
                owner_kind: 'team',
                owner_team_id: '2',
                representation: {
                  team_id: '2', membership_kind: 'owner', membership_revision: 0, group_join_at: 0,
                  group_membership_uid: 'team-owner-g-owned-1-2', group_membership_revision: 1,
                  name: '即我', jotmo_id: 'arkme_cn',
                },
                membership: {
                  chat_session_uid: 'g-owned-1', team_id: '2', membership_uid: 'team-owner-g-owned-1-2',
                  revision: 1, active: true, role: 'owner', visible_from_seq: 1, team_name: '即我', team_jotmo_id: 'arkme_cn',
                },
              },
              groups: [
                {
                  visible_from_seq: 1,
                  chat_session_uid: 'g-owned-1',
                  unread_count: 3,
                  last_seq: 3805,
                  title: '即我会员1群',
                  activity_at: 1797933533999,
                  muted: false,
                  privacy_locked: false,
                  effective_unread_count: 3,
                  has_personal_membership: true,
                  owner_kind: 'team',
                  owner_team_id: '2',
                  membership_role: 'owner',
                },
                {
                  visible_from_seq: 10,
                  chat_session_uid: 'g-member-2',
                  unread_count: 2,
                  last_seq: 90,
                  title: '外部合作群',
                  activity_at: 1797920000000,
                  muted: true,
                  privacy_locked: false,
                  effective_unread_count: 0,
                  has_personal_membership: true,
                  owner_kind: 'user',
                  membership_role: 'owner',
                },
              ],
            },
          ],
        })
      }
      return hostOk({})
    })

    const folders = await service.executeTeamApp('team.app.workspace.request', {
      request: { operation: 'folders' },
    }) as TeamWorkspaceFolder[]

    expect(folders).toHaveLength(1)
    expect(folders[0]?.effectiveUnread).toBe(3)
    expect(folders[0]?.hasMutedUnread).toBe(true)
    expect(folders[0]?.groups[0]).toMatchObject({
      isOwnerTeam: true,
      effectiveUnread: 3,
      hasPersonalMembership: true,
      muted: false,
      privacyLocked: false,
      ownerKind: 'team',
      membershipRole: 'owner',
      title: '即我会员1群',
    })
    expect(folders[0]?.groups[0]).not.toHaveProperty('owner_team_id')
    expect(folders[0]?.groups[0]).not.toHaveProperty('ownerTeamId')
    expect(folders[0]?.groups[1]).toMatchObject({
      isOwnerTeam: false,
      effectiveUnread: 0,
      hasPersonalMembership: true,
      muted: true,
    })
  })

  it('unlocks dual-identity switching when has_personal_membership is true and omits X-Chat-Access-Ref on speakAsPersonal send', async () => {
    let hasPersonal = true
    const sentCalls: Array<{ url: string; headers: Record<string, string>; body: Record<string, unknown> }> = []
    const service = new ArkmeService(hostConfig, new HostSessions(), hostState, async (input, init) => {
      const url = String(input)
      const body = init?.body ? JSON.parse(String(init.body)) as Record<string, unknown> : {}
      const headers = new Headers(init?.headers)
      const headerMap: Record<string, string> = {}
      headers.forEach((v, k) => { headerMap[k.toLowerCase()] = v })
      if (url.endsWith('/api/v1/chats/records/send')) {
        sentCalls.push({ url, headers: headerMap, body })
        return hostOk({ seq: 101, record_uid: body.record_uid, rel_uid: body.rel_uid, audit_status: 1 })
      }
      if (url.endsWith('/api/v1/team/list-mine')) {
        return hostOk({ teams: [{ team_id: '2', name: '即我', jotmo_id: 'arkme_cn', role: 1, membership_revision: 0 }] })
      }
      if (url.endsWith('/api/v1/team/workspace/page')) {
        return hostOk({
          items: [
            {
              conversation_kind: 'team_group',
              key: 'tg:g-dual-1',
              activity_at: 1797933533999,
              group: {
                chat_session_uid: 'g-dual-1',
                title: '即我会员1群',
                access_kind: 'team_delegation',
                membership_policy: 'independent',
                access_ref: 'delegation-ref-xyz',
                activity_at: 1797933533999,
                activity_seq: 100,
                position: 'pos-1',
                owner_kind: 'team',
                owner_team_id: '2',
                representation: {
                  team_id: '2', membership_kind: 'owner', membership_revision: 0, group_join_at: 0,
                  group_membership_uid: 'team-owner-g-dual-1-2', group_membership_revision: 3,
                  name: '即我', jotmo_id: 'arkme_cn',
                },
                membership: {
                  chat_session_uid: 'g-dual-1', team_id: '2', membership_uid: 'team-owner-g-dual-1-2',
                  revision: 3, active: true, role: 'owner', visible_from_seq: 1, team_name: '即我', team_jotmo_id: 'arkme_cn',
                },
              },
            },
          ],
          has_more: false,
          complete: true,
          unavailable_sources: [],
        })
      }
      if (url.endsWith('/api/v1/chats/team-group/access')) {
        return hostOk({
          state: 'ready',
          access_kind: 'team_delegation',
          membership_policy: 'independent',
          has_personal_membership: hasPersonal,
          representation: {
            team_id: '2',
            membership_kind: 'owner',
            membership_revision: 0,
            group_join_at: 0,
            group_membership_uid: 'team-owner-g-dual-1-2',
            group_membership_revision: 3,
            name: '即我',
            jotmo_id: 'arkme_cn',
          },
        })
      }
      if (url.endsWith('/api/v1/chats/group-identity/context')) {
        return hostOk({
          state: 'ready',
          membership_policy: 'independent',
          group_join_at: 1700000000000,
          teams: [
            { team_id: '2', membership_kind: 'owner', membership_revision: 0, name: '即我', jotmo_id: 'arkme_cn' },
            { team_id: '9', membership_kind: 'member', membership_revision: 4, name: '协作队', jotmo_id: 'partner_9' },
          ],
        })
      }
      return hostOk({})
    })

    const teams = await service.executeTeamApp('team.app.teams', {}) as Array<{ teamRef: string }>
    const page = await service.executeTeamApp('team.app.workspace.request', {
      request: { operation: 'page', teamRef: teams[0]!.teamRef },
    }) as { items: Array<{ kind: string; source?: ArkmeSourceItem }> }
    const delegatedSource = page.items[0]!.source!
    expect(delegatedSource.accessKind).toBe('team_delegation')

    // 1. Dual membership: returns canSpeakPersonal: true with NO defaultIdentity or fixedIdentity (defaults to personal).
    const dualCtx = await service.executeTeamApp('team.app.group.context', {
      sourceRef: delegatedSource.sourceRef,
    }) as TeamGroupContext
    expect(dualCtx.fixedIdentity).toBeUndefined()
    expect(dualCtx.defaultIdentity).toBeUndefined()
    expect(dualCtx.canSpeakPersonal).toBe(true)
    expect(dualCtx.teams.map(t => t.jotmoId)).toContain('arkme_cn')

    // 2. Explicit team representation send carries X-Chat-Access-Ref + bound representation.
    const ownerTeam = dualCtx.teams.find(t => t.jotmoId === 'arkme_cn')
    expect(ownerTeam?.representation).toBeDefined()
    await service.sendSourceText(delegatedSource.sourceRef, '团队身份发言', {
      recordUid: '11111111-1111-4111-8111-111111111111',
      relationUid: '22222222-2222-4222-8222-222222222222',
      sendAtMillis: 1797934000000,
      representation: ownerTeam!.representation!,
    })
    expect(sentCalls[0]?.headers['x-chat-access-ref']).toBe('delegation-ref-xyz')
    expect(sentCalls[0]?.headers['x-chat-send-identity']).toBeUndefined()
    expect(sentCalls[0]?.body.representation).toMatchObject({ team_id: '2', group_membership_uid: 'team-owner-g-dual-1-2' })

    // 3. Explicit speakAsPersonal: true keeps X-Chat-Access-Ref + X-Chat-Send-Identity: personal and omits representation (fail-closed for pure & dual members).
    await service.sendSourceText(delegatedSource.sourceRef, '个人身份发言', {
      recordUid: '33333333-3333-4333-8333-333333333333',
      relationUid: '44444444-4444-4444-8444-444444444444',
      sendAtMillis: 1797934001000,
      speakAsPersonal: true,
    })
    expect(sentCalls[1]?.headers['x-chat-access-ref']).toBe('delegation-ref-xyz')
    expect(sentCalls[1]?.headers['x-chat-send-identity']).toBe('personal')
    expect(sentCalls[1]?.body.representation).toBeUndefined()

    // 3b. Personal-membership-backed secondary team representation (groupJoinAt > 0, no groupMembershipUid) omits X-Chat-Access-Ref.
    const partnerTeam = dualCtx.teams.find(t => t.jotmoId === 'partner_9')
    expect(partnerTeam?.representation).toBeDefined()
    await service.sendSourceText(delegatedSource.sourceRef, '另一团队个人授权发言', {
      recordUid: '55555555-5555-4555-8555-555555555555',
      relationUid: '66666666-6666-4666-8666-666666666666',
      sendAtMillis: 1797934002000,
      representation: partnerTeam!.representation!,
    })
    expect(sentCalls[2]?.headers['x-chat-access-ref']).toBeUndefined()
    expect(sentCalls[2]?.body.representation).toMatchObject({ team_id: '9', group_join_at: 1700000000000 })

    // 3c. Forged cross-team delegated representation (with groupMembershipUid / groupJoinAt=0) MUST be rejected by Host.
    await expect(service.sendSourceText(delegatedSource.sourceRef, '伪造跨团队委托发言', {
      recordUid: '77777777-7777-4777-8777-777777777777',
      relationUid: '88888888-8888-4888-8888-888888888888',
      sendAtMillis: 1797934003000,
      representation: {
        teamRef: partnerTeam!.teamRef!,
        membershipKind: 'member',
        membershipRevision: 4,
        groupJoinAt: 0,
        groupMembershipUid: 'forged-uid-9',
        groupMembershipRevision: 1,
      },
    })).rejects.toMatchObject({ code: 'team-identity-invalid' })

    // 4. Pure team member (has_personal_membership: false): also defaults to personal (no fixedIdentity/defaultIdentity), only exposes delegated team.
    hasPersonal = false
    const pureCtx = await service.executeTeamApp('team.app.group.context', {
      sourceRef: delegatedSource.sourceRef,
    }) as TeamGroupContext
    expect(pureCtx.fixedIdentity).toBeUndefined()
    expect(pureCtx.defaultIdentity).toBeUndefined()
    expect(pureCtx.canSpeakPersonal).toBe(true)
    expect(pureCtx.teams.map(t => t.jotmoId)).toEqual(['arkme_cn'])
  })
})
