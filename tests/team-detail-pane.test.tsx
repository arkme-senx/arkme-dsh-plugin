import { arkmeContactsTab } from '../src/client/redesign/contacts/contacts-tab-store.js'
import { act, create, type ReactTestInstance, type ReactTestRenderer } from 'react-test-renderer'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import type { TeamMembers } from '../src/team-app-contract.js'
import type { ArkmeTeamMemberPage } from '../src/types.js'
import { arkmeAvatarImages } from '../src/client/avatar-image-runtime.js'
import { ArkmeUserAvatar } from '../src/client/ArkmeAvatar.js'

const mocks = vi.hoisted(() => ({
  callArkme: vi.fn(),
  forceUnconfiguredMiniApp: false,
}))
vi.mock('../src/client/api.js', () => ({ callArkme: mocks.callArkme }))
vi.mock('../src/client/team-ai-miniapp-config.js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../src/client/team-ai-miniapp-config.js')>()
  return {
    ...actual,
    resolveTeamAiMiniAppExtensionId: (...args: Parameters<typeof actual.resolveTeamAiMiniAppExtensionId>) =>
      mocks.forceUnconfiguredMiniApp ? undefined : actual.resolveTeamAiMiniAppExtensionId(...args),
  }
})

import { TeamChannelSettings } from '../src/client/TeamMessagingPanel.js'

import { TeamDetailPane } from '../src/client/redesign/contacts/TeamDetailPane.js'
import { ArkmeMiniAppPlayerHost } from '../src/client/ArkmeMiniAppPlayerHost.js'
import {
  buildTeamAiActivityWebUrl,
  resolveTeamAiMiniAppExtensionId,
  teamAiMiniAppOverrideStorageKey,
} from '../src/client/team-ai-miniapp-config.js'
import {
  resolveTeamIntakeMiniAppExtensionId,
  teamIntakeMiniAppOverrideStorageKey,
} from '../src/client/team-intake-miniapp-config.js'
import { arkmeUi } from '../src/client/ui-controller.js'

const teamRefA = 'team-app-team.a'
const teamRefB = 'team-app-team.b'

function page(teamRef: string, name: string, overrides: Partial<TeamMembers> = {}): TeamMembers {
  return {
    team: {
      teamRef,
      name,
      jotmoId: name === '团队 A' ? 'team_a' : 'team_b',
      currentUserRole: 'member',
      createdAtMillis: 1,
      updatedAtMillis: 2,
    },
    items: [{
      key: 'member-1', canRemove: false,
      userRef: `usr_v1_${'u'.repeat(32)}`,
      displayName: `${name}成员`,
      jotmoId: 'member_id',
      identityState: 'ready',
      role: 'owner',
      joinedAtMillis: 1,
      codexSync: { state: 'enabled', hasConversations: true, canViewConversations: true },
    }],
    membershipRevision: 1, canAddMembers:false,
    totalCount: 1,
    hasMore: false,
    ...overrides,
  }
}

function deferred<T>() {
  let resolve!: (value: T) => void
  let reject!: (reason?: unknown) => void
  const promise = new Promise<T>((accept, decline) => { resolve = accept; reject = decline })
  return { promise, resolve, reject }
}

function text(node: ReactTestInstance): string {
  return node.children.map(child => typeof child === 'string' ? child : text(child)).join('')
}

function button(renderer: ReactTestRenderer, label: string): ReactTestInstance {
  const match = renderer.root.findAllByType('button').find(node => text(node) === label)
  if (match === undefined) throw new Error(`button not found: ${label}`)
  return match
}

const tick = async () => { await Promise.resolve(); await Promise.resolve() }

describe('TeamDetailPane', () => {
  let renderer: ReactTestRenderer | undefined
  let avatarScope = 0

  function mockCodex() {
    mocks.callArkme.mockImplementation(async (operation, params) => {
      const team = page(params?.teamRef ?? teamRefA, params?.teamRef === teamRefB ? '团队 B' : '团队 A')
      if (operation === 'team.app.members') return team
      if (operation === 'team.resolve') return [{ candidates: [{ ...team.team, teamRef: 'team_v1_' + 'c'.repeat(32) }] }]
      if (operation === 'team.members.list') return { ...team, team: { ...team.team, teamRef: params.teamRef } }
      if (operation === 'team.app.channel') return { canManage: false }
      return { self: null, localOnly: true, installations: [], tasks: [] }
    })
  }

  beforeEach(() => {
    avatarScope += 1
    arkmeAvatarImages.activateScope(`team-detail:${String(avatarScope)}`)
    mocks.callArkme.mockReset()
    arkmeUi.authChanged(false)
  })
  afterEach(async () => {
    await act(async () => { renderer?.unmount(); await tick() })
    arkmeAvatarImages.activateScope(undefined)
    renderer = undefined
    vi.useRealTimers()
  })

  it('shows members while avatars are pending and retries enrichment without replacing the list', async () => {
    vi.useFakeTimers()
    const pending = page(teamRefA, '团队 A', { avatarState: 'pending' })
    const fresh = page(teamRefA, '团队 A', { avatarState: 'ready' })
    fresh.items[0]!.avatarRef = 'recovered-avatar'
    let attempts = 0
    mocks.callArkme.mockImplementation(async (operation, params) => {
      if (operation !== 'team.app.members') return { mediaType: 'image/png', dataBase64: 'AA==' }
      if (params.avatarMode === 'deferred') return pending
      if (++attempts === 1) return { ...pending, avatarState: 'unavailable' }
      return fresh
    })
    await act(async () => { renderer = create(<TeamDetailPane accountKey="account-a" teamRef={teamRefA} />); await tick() })
    const container = renderer!.root.findByProps({ className: 'arkme-team-members-container' })
    expect(text(renderer!.root)).toContain('团队 A成员')
    expect(text(renderer!.root)).not.toContain('正在加载团队成员')
    expect(attempts).toBe(1)
    await act(async () => { await vi.advanceTimersByTimeAsync(6_000); await tick() })
    expect(renderer!.root.findByType(ArkmeUserAvatar).props.avatarRef).toBe('recovered-avatar')
    expect(renderer!.root.findByProps({ className: 'arkme-team-members-container' })).toBe(container)
    await act(async () => { await vi.advanceTimersByTimeAsync(60_000) })
    expect(attempts).toBe(2)
  })

  it('retains known avatars on background failure and stops after bounded retries', async () => {
    vi.useFakeTimers()
    const pending = page(teamRefA, '团队 A', { avatarState: 'pending' })
    pending.items[0]!.avatarRef = 'cached-avatar'
    let attempts = 0
    mocks.callArkme.mockImplementation(async (operation, params) => {
      if (operation !== 'team.app.members') return { mediaType: 'image/png', dataBase64: 'AA==' }
      if (params.avatarMode === 'deferred') return pending
      attempts++; throw new Error('temporary network error')
    })
    await act(async () => { renderer = create(<TeamDetailPane accountKey="account-a" teamRef={teamRefA} />); await tick() })
    await act(async () => { await vi.advanceTimersByTimeAsync(60_000); await tick() })
    expect(attempts).toBe(3)
    expect(renderer!.root.findByType(ArkmeUserAvatar).props.avatarRef).toBe('cached-avatar')
    expect(text(renderer!.root)).not.toContain('temporary network error')
  })

  it('ignores an old team avatar response after switching teams', async () => {
    const later = deferred<TeamMembers>()
    let avatarSignal: AbortSignal | undefined
    mocks.callArkme.mockImplementation(async (operation, params, signal) => {
      if (operation !== 'team.app.members') return { mediaType: 'image/png', dataBase64: 'AA==' }
      if (params.avatarMode === 'wait') { avatarSignal = signal; return later.promise }
      return page(params.teamRef, params.teamRef === teamRefA ? '团队 A' : '团队 B',
        params.teamRef === teamRefA ? { avatarState: 'pending' } : {})
    })
    await act(async () => { renderer = create(<TeamDetailPane accountKey="account-a" teamRef={teamRefA} />); await tick() })
    await act(async () => { renderer!.update(<TeamDetailPane accountKey="account-a" teamRef={teamRefB} />); await tick() })
    expect(avatarSignal?.aborted).toBe(true)
    const old = page(teamRefA, '团队 A', { avatarState: 'ready' }); old.items[0]!.avatarRef = 'old-avatar'
    await act(async () => { later.resolve(old); await tick() })
    expect(renderer!.root.findByType(ArkmeUserAvatar).props.avatarRef).toBeUndefined()
    expect(text(renderer!.root)).toContain('团队 B成员')
  })

  it('keeps a failed leave on the existing Team detail and permits retry', async () => {
    const teamPage = page(teamRefA, '团队 A')
    let attempts = 0
    arkmeContactsTab.activateAccount('account-a')
    arkmeContactsTab.select({ kind: 'team', teamRef: teamRefA })
    mocks.callArkme.mockImplementation(async (operation: string) => {
      if (operation === 'team.app.members') return teamPage
      if (operation === 'team.app.leave' && ++attempts === 1) throw new Error('退出失败')
      return { canManage: false, publicRef: '', enabled: false }
    })
    await act(async () => { renderer = create(<TeamDetailPane accountKey="account-a" teamRef={teamRefA} />); await tick() })
    await act(async () => { button(renderer!, '退出团队').props.onClick(); await tick() })
    expect(attempts).toBe(0)
    await act(async () => { button(renderer!, '确认退出').props.onClick(); await tick() })
    expect(arkmeContactsTab.getSnapshot().selection.kind).toBe('team')
    expect(text(renderer!.root)).toContain('退出失败')
    await act(async () => { button(renderer!, '确认退出').props.onClick(); await tick() })
    expect(attempts).toBe(2)
    expect(arkmeContactsTab.getSnapshot().selection.kind).toBe('none')
  })

  it('retains the current member view while refreshing after a message-setting change', async () => {
    const later = deferred<ArkmeTeamMemberPage>()
    let refresh = false
    mocks.callArkme.mockImplementation(async (operation: string) => operation === 'team.app.members'
      ? refresh ? await later.promise : page(teamRefA, '团队 A') : { canManage: false })
    await act(async () => { renderer = create(<TeamDetailPane accountKey="account-a" teamRef={teamRefA} />); await tick() })
    const detail = renderer!.root.findByProps({ 'data-team-ref': teamRefA })
    await act(async () => { button(renderer!, '团队消息通道›').props.onClick(); await tick() })
    refresh = true
    await act(async () => { renderer!.root.findByType(TeamChannelSettings).props.onChanged(); await tick() })
    expect(renderer!.root.findByProps({ 'data-team-ref': teamRefA })).toBe(detail)
    expect(text(renderer!.root)).not.toContain('正在加载团队成员')
    await act(async () => { later.resolve(page(teamRefA, '团队 A', { totalCount: 2 })); await tick() })
    expect(renderer!.root.findByProps({ 'aria-label': '2 位成员' })).toBeDefined()
  })

  it.each(['owner', 'admin', 'member'] as const)('offers the add-members picker only to managers: %s', async role => {
    const teamPage = page(teamRefA, '团队 A')
    teamPage.team.currentUserRole = role
    teamPage.canAddMembers = role !== 'member'
    mocks.callArkme.mockImplementation(async (operation: string) => operation === 'team.app.members' ? teamPage : { canManage: false })
    await act(async () => { renderer = create(<TeamDetailPane accountKey="account-a" teamRef={teamRefA} />); await tick() })
    expect(renderer!.root.findAllByType('button').some(node => text(node) === '＋ 添加成员')).toBe(role !== 'member')
  })

  it('does not offer the owner a leave action', async () => {
    const teamPage = page(teamRefA, '团队 A')
    teamPage.team.currentUserRole = 'owner'
    mocks.callArkme.mockImplementation(async (operation: string) => operation === 'team.app.members' ? teamPage : { canManage: false })
    await act(async () => { renderer = create(<TeamDetailPane accountKey="account-a" teamRef={teamRefA} />); await tick() })
    expect(text(renderer!.root)).not.toContain('退出团队')
  })

  it('places an accessible owner edit icon next to the name and opens the fresh profile', async () => {
    const teamPage = page(teamRefA, '团队 A')
    teamPage.team.currentUserRole = 'owner'
    teamPage.team.canEditProfile = true
    const profile = {profileRef: teamRefA, name: '团队 A', jotmoId: 'team_a', profileRevision: 3, canEditProfile: true, avatar: {mode: 'default', key: 'default'}}
    mocks.callArkme.mockImplementation(async (operation: string) => operation === 'team.app.members' ? teamPage : operation === 'team.app.profile.get' ? profile : {canManage: false})
    await act(async () => { renderer = create(<TeamDetailPane accountKey="account-a" teamRef={teamRefA} />); await tick() })
    const entry = renderer!.root.findByProps({'aria-label': '编辑团队'})
    expect(entry.type).toBe('button')
    expect(text(entry)).toBe('')
    expect(entry.parent!.findByType('h1').children).toEqual(['团队 A'])
    await act(async () => { entry.props.onClick(); await tick() })
    expect(mocks.callArkme).toHaveBeenCalledWith('team.app.profile.get', {teamRef: teamRefA}, expect.any(AbortSignal))
    expect(renderer!.root.findByType('dialog').props['aria-label']).toBe('编辑团队')
  })

  it.each(['owner', 'admin', 'member'] as const)('hides editing without the server capability for %s', async role => {
    const teamPage = page(teamRefA, '团队 A')
    teamPage.team.currentUserRole = role
    teamPage.canAddMembers = role !== 'member'
    teamPage.team.canEditProfile = false
    mocks.callArkme.mockImplementation(async (operation: string) => operation === 'team.app.members' ? teamPage : {canManage: false})
    await act(async () => { renderer = create(<TeamDetailPane accountKey="account-a" teamRef={teamRefA} />); await tick() })
    expect(renderer!.root.findAllByProps({'aria-label': '编辑团队'})).toHaveLength(0)
  })

  it('renders real member avatars and identity degradation without mixing their semantics', async () => {
    const teamPage = page(teamRefA, '团队 A', {
      items: [
        {
          key: 'member-1', canRemove: false,
          userRef: `usr_v1_${'u'.repeat(32)}`,
          displayName: '头像成员',
          jotmoId: 'avatar_member',
          avatarRef: 'avatar-member-one',
          identityState: 'ready',
          role: 'owner',
          joinedAtMillis: 1,
        },
        {
          key: 'member-2', canRemove: false,
          userRef: `usr_v1_${'v'.repeat(32)}`,
          displayName: '身份待恢复成员',
          identityState: 'unavailable',
          role: 'member',
          joinedAtMillis: 2,
        },
      ],
      membershipRevision: 1, canAddMembers:false,
    totalCount: 2,
    })
    mocks.callArkme.mockImplementation(async (operation: string) => operation === 'team.app.members'
      ? teamPage
      : { mediaType: 'image/png', bytes: 1, dataBase64: 'AA==' })

    await act(async () => { renderer = create(<TeamDetailPane accountKey="account-a" teamRef={teamRefA} />); await tick() })

    expect(mocks.callArkme).toHaveBeenCalledWith('team.app.members', { teamRef: teamRefA, limit: 50, avatarMode: 'deferred' }, expect.any(AbortSignal))
    expect(renderer!.root.findByProps({ 'data-team-ref': teamRefA })).toBeDefined()
    expect(text(renderer!.root)).toContain('团队 A')
    expect(text(renderer!.root)).toContain('@team_a')
    expect(text(renderer!.root)).toContain('@avatar_member')
    expect(text(renderer!.root)).toContain('身份信息暂不可用')
    expect(renderer!.root.findByProps({ className: 'arkme-team-detail-header-main' })).toBeDefined()
    expect(renderer!.root.findByProps({ className: 'arkme-team-members-container' })).toBeDefined()
    expect(renderer!.root.findAllByProps({ className: 'arkme-team-detail-shell' })).toHaveLength(0)
    expect(renderer!.root.findByProps({ 'data-team-role': 'member' })).toBeDefined()
    expect(renderer!.root.findByProps({ 'data-team-member-role': 'owner' })).toBeDefined()
    expect(renderer!.root.findAllByType(ArkmeUserAvatar).map(avatar => avatar.props.avatarRef))
      .toEqual(['avatar-member-one', undefined])
  })

  it('routes a member to the shared reader with an opaque identity, not their display name', async () => {
    const data=page(teamRefA,'团队 A')
    mockCodex()
    await act(async()=>{renderer=create(<TeamDetailPane accountKey="account-a" teamRef={teamRefA}/>);await tick()})
    await act(async()=>{button(renderer!,'查看对话 ›').props.onClick();await tick()})
    expect(arkmeUi.getSnapshot().codexTarget).toMatchObject({accountKey:'account-a',team:{ ...data.team, teamRef:'team_v1_'+'c'.repeat(32) },member:data.items[0]!.userRef,memberName:data.items[0]!.displayName,returnView:'members'})
    expect(mocks.callArkme).toHaveBeenCalledWith('team.resolve', expect.anything(), expect.any(AbortSignal))
  })

  it('shows only explicitly available conversation entries and distinguishes missing from negative evidence', async () => {
    const data = page(teamRefA, '团队 A')
    const states: Array<TeamMembers['items'][number]['codexSync']> = [
      undefined, { state: 'not_connected', hasConversations: false, canViewConversations: false },
      { state: 'enabled', hasConversations: false, canViewConversations: true },
      { state: 'paused', hasConversations: true, canViewConversations: true },
      { state: 'enabled', hasConversations: true, canViewConversations: false },
    ]
    const { codexSync: _sync, ...member } = data.items[0]!
    data.items = states.map((sync, index) => ({ ...member, key: `member-${index}`, displayName: `成员${index}`,
      ...(sync ? { codexSync: sync } : {}),
    }))
    mocks.callArkme.mockResolvedValue(data)
    await act(async () => { renderer = create(<TeamDetailPane accountKey="account-a" teamRef={teamRefA} />); await tick() })
    expect(text(renderer!.root)).toContain('同步状态暂不可用')
    expect(text(renderer!.root)).toContain('未开通同步')
    expect(text(renderer!.root)).toContain('已开通·暂无对话')
    expect(text(renderer!.root)).toContain('已暂停同步')
    expect(text(renderer!.root)).toContain('暂无对话查看权限')
    expect(renderer!.root.findAllByProps({ className: 'arkme-team-member-conversations' }).map(b => b.props['aria-label']))
      .toEqual(['查看 成员2 的 Codex 对话', '查看 成员3 的 Codex 对话'])
    expect(mocks.callArkme).toHaveBeenCalledTimes(1)
  })

  it('retries a later member page in place without dropping previously loaded members', async () => {
    const first = page(teamRefA, '团队 A', { hasMore: true, nextPageCursor: 'next', totalCount: 2 })
    const second = page(teamRefA, '团队 A')
    second.items[0] = { ...second.items[0]!, key: 'second', displayName: '第二位成员', codexSync: { state: 'unavailable', reason: 'failed' } }
    const recovery = deferred<TeamMembers>()
    let reads = 0
    mocks.callArkme.mockImplementation(async (_operation, params) => !params.pageCursor ? first : ++reads === 1 ? second : recovery.promise)
    await act(async () => { renderer = create(<TeamDetailPane accountKey="account-a" teamRef={teamRefA} />); await tick() })
    await act(async () => { button(renderer!, '加载更多成员').props.onClick(); await tick() })
    const list = renderer!.root.findByProps({ className: 'arkme-team-member-list' })
    await act(async () => { button(renderer!, '重试').props.onClick(); await tick() })
    expect(text(renderer!.root)).toContain('正在获取同步状态…')
    expect(mocks.callArkme).toHaveBeenLastCalledWith('team.app.members', { teamRef: teamRefA, limit: 50, avatarMode: 'deferred', pageCursor: 'next' }, expect.any(AbortSignal))
    await act(async () => {
      recovery.resolve({ ...second, items: [{ ...second.items[0]!, codexSync: { state: 'enabled', hasConversations: false, canViewConversations: true } }] }); await tick()
    })
    expect(renderer!.root.findByProps({ className: 'arkme-team-member-list' })).toBe(list)
    expect(renderer!.root.findAllByProps({ role: 'listitem' })).toHaveLength(2)
    expect(text(renderer!.root)).toContain('已开通·暂无对话')
    expect(text(renderer!.root)).not.toContain('状态获取失败')
  })

  it('does not apply an in-flight sync retry to a different account', async () => {
    const data = page(teamRefA, '团队 A'), later = deferred<TeamMembers>()
    data.items[0]!.codexSync = { state: 'unavailable', reason: 'failed' }
    let reads = 0
    mocks.callArkme.mockImplementation(async () => ++reads === 2 ? later.promise : data)
    await act(async () => { renderer = create(<TeamDetailPane accountKey="account-a" teamRef={teamRefA} />); await tick() })
    await act(async () => { button(renderer!, '重试').props.onClick(); await tick() })
    const signal = mocks.callArkme.mock.calls[1]![2] as AbortSignal
    await act(async () => { renderer!.update(<TeamDetailPane accountKey="account-b" teamRef={teamRefA} />); await tick() })
    await act(async () => { later.resolve(page(teamRefA, '团队 A')); await tick() })
    expect(signal.aborted).toBe(true)
    expect(renderer!.root.findAllByProps({ 'aria-label': '查看 团队 A成员 的 Codex 对话' })).toHaveLength(0)
    expect(text(renderer!.root)).toContain('状态获取失败')
  })

  it('opens the legacy management route as a dialog above the retained member list', async () => {
    mockCodex()
    await act(async()=>{renderer=create(<TeamDetailPane accountKey="account-a" teamRef={teamRefA} initialView="activity"/>);await tick()})
    expect(text(renderer!.root)).toContain('Codex 同步')
    expect(text(renderer!.root)).toContain('团队 A成员')
    expect(renderer!.root.findByProps({ role: 'dialog' })).toBeDefined()
    expect(renderer!.root.findAllByProps({ className: 'arkme-team-tabs' })).toHaveLength(0)
    expect(text(renderer!.root)).not.toContain('把正在做的事留在团队里')
    expect(renderer!.root.findAllByProps({className:'arkme-codex-task-sidebar'})).toHaveLength(0)
    expect(renderer!.root.findAllByProps({className:'arkme-codex-conversation'})).toHaveLength(0)
    expect(mocks.callArkme.mock.calls.every(call=>['team.app.members','team.app.channel','team.resolve','team.members.list','team.codex.state'].includes(call[0]))).toBe(true)
    await act(async()=>{button(renderer!,'查看团队对话 ›').props.onClick();await tick()})
    expect(arkmeUi.getSnapshot().codexTarget).toMatchObject({member:'',returnView:'activity',accountKey:'account-a'})
    expect(renderer!.root.findAllByProps({ role: 'dialog' })).toHaveLength(0)
  })

  it('loads sync only on opening its feature and keeps the member list mounted on close', async () => {
    mockCodex()
    await act(async () => { renderer = create(<TeamDetailPane accountKey="account-a" teamRef={teamRefA} />); await tick() })
    expect(text(renderer!.root)).toContain('团队功能')
    expect(renderer!.root.findAllByProps({ role:'dialog' })).toHaveLength(0)
    expect(mocks.callArkme.mock.calls.map(call => call[0])).toEqual(['team.app.members'])
    const members = renderer!.root.findByProps({ className:'arkme-team-member-list' })
    await act(async () => { button(renderer!, 'Codex 同步›').props.onClick(); await tick() })
    expect(renderer!.root.findByProps({ role:'dialog' })).toBeDefined()
    await act(async () => { renderer!.root.findByProps({ 'aria-label':'关闭' }).props.onClick(); await tick() })
    expect(renderer!.root.findAllByProps({ role:'dialog' })).toHaveLength(0)
    expect(renderer!.root.findByProps({ className:'arkme-team-member-list' })).toBe(members)
    expect(mocks.callArkme.mock.calls.filter(call => call[0] === 'team.app.members')).toHaveLength(1)
    expect(mocks.callArkme.mock.calls.every(call => ['team.app.members','team.app.channel','team.resolve','team.members.list','team.codex.state'].includes(call[0]))).toBe(true)
  })

  it.each(['account', 'team'])('closes the old sync dialog when the %s changes', async scope => {
    const pendingSync = deferred<unknown>()
    mockCodex()
    const standard = mocks.callArkme.getMockImplementation()!
    mocks.callArkme.mockImplementation(async (operation, params, signal) => operation === 'team.codex.state' ? pendingSync.promise : standard(operation, params, signal))
    await act(async () => { renderer = create(<TeamDetailPane accountKey="account-a" teamRef={teamRefA} />); await tick() })
    await act(async () => { button(renderer!, 'Codex 同步›').props.onClick(); await tick() })
    const syncSignal = mocks.callArkme.mock.calls.find(call => call[0] === 'team.codex.state')?.[2] as AbortSignal
    await act(async () => { renderer!.update(<TeamDetailPane accountKey={scope === 'account' ? 'account-b' : 'account-a'} teamRef={scope === 'team' ? teamRefB : teamRefA} />); await tick() })
    expect(renderer!.root.findAllByProps({ role:'dialog' })).toHaveLength(0)
    expect(syncSignal.aborted).toBe(true)
    pendingSync.resolve({ self:null, localOnly:true, installations:[], tasks:[] })
    await act(async () => { await tick() })
    expect(renderer!.root.findAllByProps({ role:'dialog' })).toHaveLength(0)
  })

  it('opens internal group creation for this team only on demand', async () => {
    const current = page(teamRefA, '团队 A')
    current.team.currentUserRole = 'owner'
    mocks.callArkme.mockImplementation(async operation => operation === 'team.app.members' ? current
      : operation === 'team.app.teams' ? [current.team] : { state: 'backend_pending' })
    await act(async () => { renderer = create(<TeamDetailPane accountKey="account-a" teamRef={teamRefA} />); await tick() })
    expect(mocks.callArkme.mock.calls.some(([op]) => op === 'team.app.teams')).toBe(false)
    await act(async () => { button(renderer!, '团队内部群›').props.onClick(); await tick() })
    expect(text(renderer!.root)).toContain('创建团队内部群')
    expect(renderer!.root.findByType('input').props.value).toBe('团队 A内部群')
    await act(async () => { button(renderer!, '检查创建条件').props.onClick(); await tick() })
    expect(text(renderer!.root)).toContain('尚未创建群聊')
    expect(mocks.callArkme.mock.calls.find(([op]) => op === 'team.app.internal-group.prepare')?.[1])
      .toMatchObject({ mode: 'create', teamRef: teamRefA, expectedAccountKey: 'account-a' })
  })

  it('collects the channel actions under the feature to the right of Codex, loading only on demand', async () => {
    mockCodex()
    await act(async()=>{renderer=create(<TeamDetailPane accountKey="account-a" teamRef={teamRefA}/>);await tick()})
    const members=renderer!.root.findByProps({className:'arkme-team-member-list'})
    const features=renderer!.root.findByProps({className:'arkme-team-feature-list'})
    expect(features.findAllByType('button').map(text)).toEqual(['Codex 同步›','团队消息通道›','团队内部群›','团队的世界›','团队订阅›','对外私聊›','AI 作战看板›','团队需求中枢›','团队文档›'])
    expect(text(renderer!.root)).not.toContain('查看团队对话')
    expect(text(renderer!.root)).not.toContain('接收外部消息')
    expect(mocks.callArkme.mock.calls.map(call=>call[0])).toEqual(['team.app.members'])
    await act(async()=>{button(renderer!,'团队消息通道›').props.onClick();await tick()})
    const dialog=renderer!.root.findByProps({role:'dialog'})
    expect(text(dialog)).toContain('团队消息通道 · 团队 A')
    expect(text(dialog)).toContain('查看团队对话')
    expect(text(dialog)).toContain('接收外部消息')
    expect(renderer!.root.findAllByType(TeamChannelSettings)).toHaveLength(1)
    expect(mocks.callArkme.mock.calls.map(call=>call[0])).toEqual(['team.app.members','team.app.channel'])
    await act(async()=>{renderer!.root.findByProps({'aria-label':'关闭'}).props.onClick();await tick()})
    expect(renderer!.root.findByProps({className:'arkme-team-member-list'})).toBe(members)
    await act(async()=>{button(renderer!,'团队消息通道›').props.onClick();await tick()})
    await act(async()=>{button(renderer!,'查看团队对话›').props.onClick();await tick()})
    expect(arkmeUi.getSnapshot().teamIntent).toEqual({kind:'team',teamRef:teamRefA})
    expect(renderer!.root.findAllByProps({role:'dialog'})).toHaveLength(0)
  })

  it.each(['account','team'])('closes the channel and cancels old settings on a %s change', async scope=>{
    mockCodex()
    await act(async()=>{renderer=create(<TeamDetailPane accountKey="account-a" teamRef={teamRefA}/>);await tick()})
    await act(async()=>{button(renderer!,'团队消息通道›').props.onClick();await tick()})
    const signal=mocks.callArkme.mock.calls.find(call=>call[0]==='team.app.channel')?.[2] as AbortSignal
    await act(async()=>{renderer!.update(<TeamDetailPane accountKey={scope==='account'?'account-b':'account-a'} teamRef={scope==='team'?teamRefB:teamRefA}/>);await tick()})
    expect(signal.aborted).toBe(true)
    expect(renderer!.root.findAllByProps({role:'dialog'})).toHaveLength(0)
    expect(renderer!.root.findAllByType(TeamChannelSettings)).toHaveLength(0)
  })

  it('uses the opaque next cursor and merges a later member page without duplicating rows', async () => {
    const second = deferred<ArkmeTeamMemberPage>()
    mocks.callArkme.mockImplementation(async (operation, params) => {
      if (operation === 'team.app.channel') return { teamRef: teamRefA, name: '团队 A', canManage: false }
      return params.pageCursor ? await second.promise : page(teamRefA, '团队 A', { hasMore: true, nextPageCursor: 'cursor_v1_next', totalCount: 2 })
    })
    await act(async () => { renderer = create(<TeamDetailPane accountKey="account-a" teamRef={teamRefA} />); await tick() })

    await act(async () => { button(renderer!, '加载更多成员').props.onClick(); await tick() })
    expect(mocks.callArkme).toHaveBeenLastCalledWith('team.app.members', {
      teamRef: teamRefA,
      limit: 50,
      avatarMode: 'deferred',
      pageCursor: 'cursor_v1_next',
    }, expect.any(AbortSignal))
    expect(text(renderer!.root)).toContain('加载中…')

    second.resolve(page(teamRefA, '团队 A', {
      items: [
        {
          key: 'member-1', canRemove: false,
          userRef: `usr_v1_${'u'.repeat(32)}`,
          displayName: '更新后的成员',
          jotmoId: 'member_id',
          identityState: 'ready',
          role: 'owner',
          joinedAtMillis: 1,
        },
        {
          key: 'member-2', canRemove: false,
          userRef: `usr_v1_${'v'.repeat(32)}`,
          displayName: '第二位成员',
          identityState: 'incomplete',
          role: 'member',
          joinedAtMillis: 2,
        },
      ],
      membershipRevision: 1, canAddMembers:false,
    totalCount: 2,
    }))
    await act(async () => { await tick() })

    expect(renderer!.root.findAllByProps({ role: 'listitem' })).toHaveLength(2)
    expect(text(renderer!.root)).not.toContain('团队 A成员')
    expect(text(renderer!.root)).toContain('更新后的成员')
    expect(text(renderer!.root)).toContain('身份信息不完整')
    expect(renderer!.root.findByProps({ 'data-team-member-role': 'member' })).toBeDefined()
  })

  it('aborts the previous account generation and ignores its late result', async () => {
    const first = deferred<ArkmeTeamMemberPage>()
    let firstSignal: AbortSignal | undefined
    mocks.callArkme
      .mockImplementationOnce(async (_operation, _params, signal?: AbortSignal) => {
        firstSignal = signal
        return await first.promise
      })
      .mockResolvedValueOnce(page(teamRefB, '团队 B'))

    await act(async () => { renderer = create(<TeamDetailPane accountKey="account-a" teamRef={teamRefA} />); await tick() })
    await act(async () => { renderer!.update(<TeamDetailPane accountKey="account-b" teamRef={teamRefB} />); await tick() })

    expect(firstSignal?.aborted).toBe(true)
    expect(text(renderer!.root)).toContain('团队 B')
    first.resolve(page(teamRefA, '团队 A'))
    await act(async () => { await tick() })
    expect(text(renderer!.root)).not.toContain('团队 A')
    expect(renderer!.root.findByProps({ 'data-team-ref': teamRefB })).toBeDefined()
  })

  it('launches Team AI Ops MiniApp with team_jotmo_id and entry=team_detail when extension ID is configured', async () => {
    const extId = 'mp-abcdef0123456789abcdef0123456789'
    const store = new Map<string, string>([
      [teamAiMiniAppOverrideStorageKey('prod'), extId],
    ])
    const prevWindow = (globalThis as { window?: unknown }).window
    ;(globalThis as { window?: unknown }).window = {
      localStorage: {
        getItem: (key: string) => store.get(key) ?? null,
        setItem: (key: string, val: string) => { store.set(key, val) },
      },
    }
    try {
      expect(resolveTeamAiMiniAppExtensionId('prod:42')).toBe(extId)
      expect(resolveTeamAiMiniAppExtensionId('test:42')).toBe('mp-9b1a68c49db545678eabb51774b086a3')

      const openSpy = vi.spyOn(arkmeUi, 'openMiniApp')
      mocks.callArkme.mockImplementation(async (operation: string) => operation === 'team.app.members' ? page(teamRefA, '团队 A') : { canManage: false })
      await act(async () => { renderer = create(<TeamDetailPane accountKey="prod:42" teamRef={teamRefA} />); await tick() })

      await act(async () => { button(renderer!, 'AI 作战看板›').props.onClick(); await tick() })
      expect(openSpy).toHaveBeenCalledTimes(1)
      expect(openSpy).toHaveBeenCalledWith({
        extensionId: extId,
        accountKey: 'prod:42',
        launchSource: 'team_detail',
        launchParams: {
          team_jotmo_id: 'team_a',
          entry: 'team_detail',
        },
        fallbackWebUrl: 'https://app.jiwo.cc/team/ai-activity?team_jotmo_id=team_a',
        fallbackLabel: '打开网页版 AI 作战看板',
      })
      expect(arkmeUi.getSnapshot().miniAppLaunchRequest).toMatchObject({
        extensionId: extId,
        accountKey: 'prod:42',
        launchParams: { team_jotmo_id: 'team_a', entry: 'team_detail' },
      })
      expect(renderer!.root.findAllByProps({ 'data-team-ai-board-fallback': 'true' })).toHaveLength(0)
    } finally {
      if (prevWindow === undefined) delete (globalThis as { window?: unknown }).window
      else (globalThis as { window?: unknown }).window = prevWindow
      vi.restoreAllMocks()
    }
  })

  it('shows a graceful web fallback notice for AI 作战看板 when extension ID is not configured', async () => {
    expect(resolveTeamAiMiniAppExtensionId('prod:42')).toBe('mp-f1e222aeeeed4138ad0c95f732c518c7')
    expect(resolveTeamAiMiniAppExtensionId('test:42')).toBe('mp-9b1a68c49db545678eabb51774b086a3')
    expect(buildTeamAiActivityWebUrl('prod:42', 'team_a')).toBe('https://app.jiwo.cc/team/ai-activity?team_jotmo_id=team_a')
    expect(buildTeamAiActivityWebUrl('test:42', 'team_a')).toBe('https://jotmo-app.senguo.me/team/ai-activity?team_jotmo_id=team_a')
    mocks.forceUnconfiguredMiniApp = true
    try {
      const openSpy = vi.spyOn(arkmeUi, 'openMiniApp')
      mocks.callArkme.mockImplementation(async (operation: string) => operation === 'team.app.members' ? page(teamRefA, '团队 A') : { canManage: false })
      await act(async () => { renderer = create(<TeamDetailPane accountKey="prod:42" teamRef={teamRefA} />); await tick() })

      await act(async () => { button(renderer!, 'AI 作战看板›').props.onClick(); await tick() })
      expect(openSpy).not.toHaveBeenCalled()
      const fallback = renderer!.root.findByProps({ 'data-team-ai-board-fallback': 'true' })
      const link = fallback.findByType('a')
      expect(link.props.href).toBe('https://app.jiwo.cc/team/ai-activity?team_jotmo_id=team_a')
      expect(text(link)).toBe('打开网页版 AI 作战看板')

      await act(async () => { button(renderer!, '关闭').props.onClick(); await tick() })
      expect(renderer!.root.findAllByProps({ 'data-team-ai-board-fallback': 'true' })).toHaveLength(0)
    } finally {
      mocks.forceUnconfiguredMiniApp = false
      vi.restoreAllMocks()
    }
  })

  it('ArkmeMiniAppPlayerHost opens miniapps.desktop.open and falls back gracefully on miniapp_not_found', async () => {
    const extId = 'mp-fedcba9876543210fedcba9876543210'
    mocks.callArkme.mockImplementation(async (operation: string) => {
      if (operation === 'miniapps.desktop.open') {
        const err = Object.assign(new Error('miniapp_not_found'), { body: { code: 'miniapp_not_found' } })
        throw err
      }
      return {}
    })
    await act(async () => { renderer = create(<ArkmeMiniAppPlayerHost />); await tick() })
    await act(async () => {
      arkmeUi.openMiniApp({
        extensionId: extId,
        accountKey: 'test:42',
        launchSource: 'team_detail',
        launchParams: { team_jotmo_id: 'team_a', entry: 'team_detail' },
        fallbackWebUrl: 'https://jotmo-app.senguo.me/team/ai-activity?team_jotmo_id=team_a',
        fallbackLabel: '打开网页版 AI 作战看板',
      })
      await tick()
    })
    expect(mocks.callArkme).toHaveBeenCalledWith(
      'miniapps.desktop.open',
      {
        extensionId: extId,
        launchSource: 'team_detail',
        launchParams: { team_jotmo_id: 'team_a', entry: 'team_detail' },
      },
      expect.any(AbortSignal),
    )
    const errDialog = renderer!.root.findByProps({ 'data-miniapp-launch-error': 'true' })
    expect(errDialog.props['data-miniapp-launch-error-not-found']).toBe('true')
    const fallbackLink = renderer!.root.findByProps({ 'data-miniapp-launch-fallback-link': 'true' })
    expect(fallbackLink.props.href).toBe('https://jotmo-app.senguo.me/team/ai-activity?team_jotmo_id=team_a')

    // Now simulate a successful open -> mounts ArkmeMiniAppPlayerModal
    mocks.callArkme.mockImplementation(async (operation: string) => {
      if (operation === 'miniapps.desktop.open') {
        return {
          sessionId: 'sess_host_ok_1',
          sourceKind: 'cloud',
          extensionId: extId,
          name: '团队 AI 作战看板',
          description: '团队 AI 作战看板',
          version: '1.0.0',
          entry: 'index.html',
          previewUrl: 'http://127.0.0.1:19999/miniapp-preview/sess_host_ok_1/index.html',
          display: { layout: 'responsive', ui_kit: 'arkme-v1' },
          storageSchemaVersion: 1,
          grantsConfirmed: true,
          grantedPermissions: [],
          permissions: [],
          launchParams: { team_jotmo_id: 'team_a', entry: 'team_detail' },
          createdAt: Date.now(),
        }
      }
      return { opened: true, closed: true }
    })
    await act(async () => {
      arkmeUi.openMiniApp({
        extensionId: extId,
        accountKey: 'test:42',
        launchSource: 'team_detail',
        launchParams: { team_jotmo_id: 'team_a', entry: 'team_detail' },
      })
      await tick()
    })
    const player = renderer!.root.findByProps({ 'data-miniapp-player': 'desktop' })
    expect(player.props['data-miniapp-size-mode']).toBe('wide')
  })

  it('resolves built-in PROD/TEST extension IDs and launches 团队需求中枢 with launchTeamRef + launchParams (respecting localStorage override)', async () => {
    expect(resolveTeamIntakeMiniAppExtensionId('prod:42')).toBe('mp-fb9007be85ac40ef86feecd18100ba76')
    expect(resolveTeamIntakeMiniAppExtensionId('test:42')).toBe('mp-8b46f065b50e4e14a32ebd795339e3b9')

    mocks.callArkme.mockImplementation(async (operation: string) => operation === 'team.app.members' ? page(teamRefA, '团队 A') : { canManage: false })
    await act(async () => { renderer = create(<TeamDetailPane accountKey="prod:42" teamRef={teamRefA} />); await tick() })
    expect(renderer!.root.findAllByProps({ 'data-team-feature': 'team-intake-hub' })).toHaveLength(1)

    const extId = 'mp-22223333444455556666777788889999'
    const store = new Map<string, string>([
      [teamIntakeMiniAppOverrideStorageKey('prod'), extId],
    ])
    const prevWindow = (globalThis as { window?: unknown }).window
    ;(globalThis as { window?: unknown }).window = {
      localStorage: {
        getItem: (key: string) => store.get(key) ?? null,
        setItem: (key: string, val: string) => { store.set(key, val) },
      },
    }
    try {
      expect(resolveTeamIntakeMiniAppExtensionId('prod:42')).toBe(extId)
      expect(resolveTeamIntakeMiniAppExtensionId('test:42')).toBe('mp-8b46f065b50e4e14a32ebd795339e3b9')

      const openSpy = vi.spyOn(arkmeUi, 'openMiniApp')
      await act(async () => { renderer!.unmount() })
      await act(async () => { renderer = create(<TeamDetailPane accountKey="prod:42" teamRef={teamRefA} />); await tick() })

      const intakeBtn = renderer!.root.findByProps({ 'data-team-feature': 'team-intake-hub' })
      expect(text(intakeBtn)).toBe('团队需求中枢›')
      await act(async () => { intakeBtn.props.onClick(); await tick() })

      expect(openSpy).toHaveBeenCalledTimes(1)
      expect(openSpy).toHaveBeenCalledWith({
        extensionId: extId,
        accountKey: 'prod:42',
        launchSource: 'team_detail',
        launchTeamRef: teamRefA,
        launchParams: {
          team_jotmo_id: 'team_a',
          entry: 'team_detail',
        },
      })
    } finally {
      if (prevWindow === undefined) delete (globalThis as { window?: unknown }).window
      else (globalThis as { window?: unknown }).window = prevWindow
      vi.restoreAllMocks()
    }
  })

  it('launches 团队文档 via docs.open with teamJotmoId', async () => {
    mocks.callArkme.mockImplementation(async (operation, params) => {
      if (operation === 'team.app.members') return page(params?.teamRef ?? teamRefA, '团队 A')
      if (operation === 'docs.open') return { url: 'https://docs.jotmo.cc/sso?dsh_handoff=1', openedInBrowser: true }
      return {}
    })
    await act(async () => { renderer = create(<TeamDetailPane accountKey="prod:42" teamRef={teamRefA} />); await tick() })
    const docsBtn = renderer!.root.findByProps({ 'data-team-feature': 'team-docs' })
    expect(text(docsBtn)).toBe('团队文档›')
    await act(async () => { docsBtn.props.onClick(); await tick() })
    expect(mocks.callArkme).toHaveBeenCalledWith('docs.open', { teamJotmoId: 'team_a' })
  })
})
