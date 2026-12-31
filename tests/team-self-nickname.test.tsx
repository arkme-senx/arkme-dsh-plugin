// @vitest-environment jsdom
import { act } from 'react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createRoot } from 'react-dom/client'
import { TEAM_MEMBER_NICKNAME_MAX_RUNES, type TeamMemberNicknameUpdateResult, type TeamMembers } from '../src/team-app-contract.js'
import { ArkmeSdkTeamsContacts } from '../src/sdk/domains/teams-contacts.js'
import { teamMemberTools } from '../src/tools/business/contacts/team-members.js'
import type { ArkmeCoreToolPorts } from '../src/tools/ports/index.js'
import { TeamAppService } from '../src/services/team-app-service.js'
import { ArkmePluginError, type ServiceRuntime } from '../src/services/service.js'
import {
  ArkmeTeamSelfNicknameDialog,
  canResetTeamSelfNickname,
  canSaveTeamSelfNickname,
  countTeamNicknameRunes,
  formatTeamMemberSubtitle,
  resolveTeamMemberDisplay,
  resolveTeamSelfNicknameBarState,
} from '../src/client/redesign/contacts/ArkmeTeamSelfNicknameDialog.js'
import { arkmeAvatarImages } from '../src/client/avatar-image-runtime.js'
import { invalidateTeamMessages } from '../src/client/team-messaging-events.js'
import { arkmeUi } from '../src/client/ui-controller.js'

const mocks = vi.hoisted(() => ({
  callArkme: vi.fn(),
}))
vi.mock('../src/client/api.js', () => ({ callArkme: mocks.callArkme }))

import { TeamDetailPane } from '../src/client/redesign/contacts/TeamDetailPane.js'

function deferred<T>() {
  let resolve!: (value: T) => void
  let reject!: (reason?: unknown) => void
  const promise = new Promise<T>((accept, decline) => { resolve = accept; reject = decline })
  return { promise, resolve, reject }
}

const tick = async () => { await Promise.resolve(); await Promise.resolve(); await Promise.resolve() }

function createTeamAppFixture(handler: (path: string, body: Record<string, unknown>) => unknown) {
  let actor = 11
  let refreshToken = 'tok-11'
  let env: 'prod' | 'test' = 'test'
  const requests: Array<{ path: string; body: Record<string, unknown> }> = []
  const store = new Map<string, string>()
  const runtime = {
    get config() { return { environment: env, routePath: '/arkme', teamBaseUrl: 'https://team.example.com' } },
    requireSession: vi.fn(async () => ({ userId: actor, refreshToken, accessToken: `access-${actor}` })),
    accountScopedSession: vi.fn(async () => ({ userId: actor, refreshToken, accessToken: `access-${actor}` })),
    stateStore: {
      uniqueCode: vi.fn(async () => {
        const key = 'unique'
        if (!store.has(key)) store.set(key, '0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef')
        return store.get(key)!
      }),
    },
    authenticatedTeamPost: vi.fn(async (path: string, body: Record<string, unknown>) => {
      requests.push({ path, body })
      return await handler(path, body)
    }),
  } as unknown as ServiceRuntime
  const avatars = { publicAvatarPresentationsByArkmeIds: vi.fn(async () => new Map()) }
  const service = new TeamAppService(runtime, avatars)
  return {
    service,
    requests,
    switchAccount(nextActor = 22) { actor = nextActor; refreshToken = `tok-${nextActor}` },
    setEnv(nextEnv: 'prod' | 'test') { env = nextEnv },
  }
}

describe('team self nickname helpers', () => {
  it('counts Unicode runes accurately (emoji & CJK) after trimming', () => {
    expect(countTeamNicknameRunes('  你好世界  ')).toBe(4)
    expect(countTeamNicknameRunes('😀'.repeat(20))).toBe(20)
    expect(countTeamNicknameRunes('😀'.repeat(21))).toBe(21)
    expect(countTeamNicknameRunes('  😀研发  ')).toBe(3)
    expect(TEAM_MEMBER_NICKNAME_MAX_RUNES).toBe(20)
  })

  it('enforces save and reset button enablement rules', () => {
    expect(canSaveTeamSelfNickname('', '', false)).toBe(false)
    expect(canSaveTeamSelfNickname('   ', '', false)).toBe(false)
    expect(canSaveTeamSelfNickname('研发', '研发', false)).toBe(false)
    expect(canSaveTeamSelfNickname('  研发  ', '研发', false)).toBe(false)
    expect(canSaveTeamSelfNickname('😀'.repeat(20), '', false)).toBe(true)
    expect(canSaveTeamSelfNickname('😀'.repeat(21), '', false)).toBe(false)
    expect(canSaveTeamSelfNickname('新昵称', '旧昵称', false)).toBe(true)
    expect(canSaveTeamSelfNickname('新昵称', '旧昵称', true)).toBe(false)

    expect(canResetTeamSelfNickname('', false)).toBe(false)
    expect(canResetTeamSelfNickname('   ', false)).toBe(false)
    expect(canResetTeamSelfNickname('研发', false)).toBe(true)
    expect(canResetTeamSelfNickname('研发', true)).toBe(false)
  })

  it('resolves member title and subtitle using tri-state teamNickname', () => {
    expect(resolveTeamMemberDisplay({
      displayName: '黄铁森',
      teamNickname: 'Tison',
      arkmeNickname: '黄铁森',
    })).toEqual({ title: 'Tison', hasTeamNickname: true, arkmeNicknameForSubtitle: '黄铁森' })
    expect(formatTeamMemberSubtitle({
      displayName: '黄铁森',
      teamNickname: 'Tison',
      arkmeNickname: '黄铁森',
    }, '@tison')).toBe('即我昵称：黄铁森 · @tison')

    // When global nickname equals team nickname, omit redundant prefix.
    expect(formatTeamMemberSubtitle({
      displayName: '何宏顺',
      teamNickname: '何宏顺',
      arkmeNickname: '何宏顺',
    }, '@hehs')).toBe('@hehs')

    // When teamNickname is unset ("") or unknown (undefined), keep displayName and identity only.
    expect(resolveTeamMemberDisplay({ displayName: '何宏顺', teamNickname: '' })).toEqual({
      title: '何宏顺', hasTeamNickname: false,
    })
    expect(formatTeamMemberSubtitle({ displayName: '何宏顺', teamNickname: undefined }, '@hehs')).toBe('@hehs')
    // When teamNickname is set without arkmeNickname, do not echo teamNickname as global nickname.
    expect(formatTeamMemberSubtitle({ displayName: 'Tison', teamNickname: 'Tison' }, '@tison')).toBe('@tison')
  })

  it('resolves tri-state primary entry bar labels without collapsing undefined into empty string', () => {
    expect(resolveTeamSelfNicknameBarState({ loading: true })).toMatchObject({ kind: 'loading', text: '加载中…' })
    expect(resolveTeamSelfNicknameBarState({ loading: false })).toMatchObject({ kind: 'unknown', text: '点击设置我在本团队的名称' })
    expect(resolveTeamSelfNicknameBarState({
      loading: false,
      selfMember: { displayName: '何宏顺' },
    })).toMatchObject({ kind: 'unknown', text: '点击设置我在本团队的名称', teamNickname: '' })
    expect(resolveTeamSelfNicknameBarState({
      loading: false,
      selfMember: { displayName: '何宏顺', teamNickname: '' },
    })).toMatchObject({ kind: 'unset', text: '未设置（默认显示即我昵称）', teamNickname: '', arkmeNickname: '何宏顺' })
    expect(resolveTeamSelfNicknameBarState({
      loading: false,
      selfMember: { displayName: '何宏顺·研发', teamNickname: '何宏顺·研发', arkmeNickname: '何宏顺' },
    })).toMatchObject({ kind: 'set', text: '何宏顺·研发', teamNickname: '何宏顺·研发', arkmeNickname: '何宏顺' })
  })
})

describe('TeamAppService team_nickname passthrough & self-nickname update', () => {
  it('preserves tri-state team_nickname from members/snapshot without turning missing into ""', async () => {
    const channel = { team_id: 7, name: '森果云', jotmo_id: 'senguo', role: 1 }
    const f = createTeamAppFixture(path => {
      if (path.endsWith('/list-mine')) return { teams: [channel] }
      if (path.endsWith('/members/snapshot')) {
        return {
          member_count: 3,
          membership_revision: 1,
          can_add_members: true,
          has_more: false,
          items: [
            { user_id: 11, display_name: 'Tison', team_nickname: 'Tison', arkme_nickname: '黄铁森', identity_state: 'ready', role: 1, joined_at: 1 },
            { user_id: 12, display_name: '林小华', team_nickname: '', arkme_nickname: '林小华', identity_state: 'ready', role: 3, joined_at: 2 },
            { user_id: 13, display_name: '旧数据成员', identity_state: 'ready', role: 3, joined_at: 3 },
          ],
        }
      }
      return {}
    })
    const teams = await f.service.execute('team.app.teams', {}) as Array<{ teamRef: string }>
    const page = await f.service.execute('team.app.members', { teamRef: teams[0]!.teamRef, avatarMode: 'deferred' }) as TeamMembers
    expect(page.items[0]).toMatchObject({ isMe: true, teamNickname: 'Tison', arkmeNickname: '黄铁森', displayName: 'Tison' })
    expect(page.items[1]).toMatchObject({ teamNickname: '', arkmeNickname: '林小华', displayName: '林小华' })
    expect('teamNickname' in page.items[1]!).toBe(true)
    expect(page.items[2]!.teamNickname).toBeUndefined()
    expect('teamNickname' in page.items[2]!).toBe(false)
  })

  it('calls /api/v1/team-agent/members/nickname with strict { team_id, nickname } body and validates boundaries', async () => {
    const channel = { team_id: 42, name: '森果云', jotmo_id: 'senguo', role: 3 }
    const f = createTeamAppFixture((path, body) => {
      if (path.endsWith('/list-mine')) return { teams: [channel] }
      if (path === '/api/v1/team-agent/members/nickname') {
        const nick = String(body.nickname)
        return {
          team_id: 42,
          user_id: 11,
          team_nickname: nick,
          arkme_nickname: '何宏顺',
          display_name: nick || '何宏顺',
          updated_at: 1700000000000,
        }
      }
      return {}
    })
    const teams = await f.service.execute('team.app.teams', {}) as Array<{ teamRef: string }>
    const teamRef = teams[0]!.teamRef

    const updated = await f.service.execute('team.app.member.self-nickname.set', {
      teamRef,
      nickname: '  何宏顺·研发  ',
    }) as TeamMemberNicknameUpdateResult
    expect(f.requests.at(-1)).toEqual({
      path: '/api/v1/team-agent/members/nickname',
      body: { team_id: 42, nickname: '何宏顺·研发' },
    })
    expect(Object.keys(f.requests.at(-1)!.body)).toEqual(['team_id', 'nickname'])
    expect(updated).toMatchObject({
      teamRef,
      teamNickname: '何宏顺·研发',
      arkmeNickname: '何宏顺',
      displayName: '何宏顺·研发',
      updatedAtMillis: 1700000000000,
    })

    // Clearing with empty string restores default Arkme nickname.
    const cleared = await f.service.execute('team.app.member.self-nickname.set', {
      teamRef,
      nickname: '   ',
    }) as TeamMemberNicknameUpdateResult
    expect(f.requests.at(-1)!.body).toEqual({ team_id: 42, nickname: '' })
    expect(cleared).toMatchObject({ teamNickname: '', arkmeNickname: '何宏顺', displayName: '何宏顺' })

    // 20 emoji runes allowed; 21 rejected before hitting network.
    const requestCountBefore = f.requests.length
    await expect(f.service.execute('team.app.member.self-nickname.set', {
      teamRef,
      nickname: '😀'.repeat(21),
    })).rejects.toMatchObject({ code: 'team-nickname-invalid' })
    expect(f.requests).toHaveLength(requestCountBefore)

    const emoji20 = '😀'.repeat(20)
    await f.service.execute('team.app.member.self-nickname.set', { teamRef, nickname: emoji20 })
    expect(f.requests.at(-1)!.body).toEqual({ team_id: 42, nickname: emoji20 })

    // Cross-environment teamRef rejected before network call.
    const beforeEnv = f.requests.length
    f.setEnv('prod')
    await expect(f.service.execute('team.app.member.self-nickname.set', { teamRef, nickname: '新名字' }))
      .rejects.toMatchObject({ code: 'team-reference-invalid' })
    expect(f.requests).toHaveLength(beforeEnv)
  })

  it('rejects mismatched response identity, missing team_nickname, and account switches during save', async () => {
    const channel = { team_id: 42, name: '森果云', jotmo_id: 'senguo', role: 3 }
    let mode: 'mismatch' | 'missing' | 'switch' = 'mismatch'
    const f = createTeamAppFixture(path => {
      if (path.endsWith('/list-mine')) return { teams: [channel] }
      if (path === '/api/v1/team-agent/members/nickname') {
        if (mode === 'mismatch') return { team_id: 99, user_id: 11, team_nickname: 'x', arkme_nickname: 'a', display_name: 'x', updated_at: 1 }
        if (mode === 'missing') return { team_id: 42, user_id: 11, arkme_nickname: 'a', display_name: 'a', updated_at: 1 }
        f.switchAccount(22)
        return { team_id: 42, user_id: 11, team_nickname: 'x', arkme_nickname: 'a', display_name: 'x', updated_at: 1 }
      }
      return {}
    })
    const [team] = await f.service.execute('team.app.teams', {}) as Array<{ teamRef: string }>

    await expect(f.service.execute('team.app.member.self-nickname.set', { teamRef: team!.teamRef, nickname: 'x' }))
      .rejects.toMatchObject({ code: 'team-nickname-invalid-response' })
    mode = 'missing'
    await expect(f.service.execute('team.app.member.self-nickname.set', { teamRef: team!.teamRef, nickname: 'x' }))
      .rejects.toMatchObject({ code: 'team-nickname-invalid-response' })
    mode = 'switch'
    await expect(f.service.execute('team.app.member.self-nickname.set', { teamRef: team!.teamRef, nickname: 'x' }))
      .rejects.toMatchObject({ code: 'team-account-changed' })
  })
})

describe('SDK and Tool surface for team self nickname', () => {
  it('validates and forwards setMyTeamNickname via shared operation', async () => {
    const call = vi.fn(async () => ({
      teamRef: 'team-1', teamNickname: '小明', arkmeNickname: '张三', displayName: '小明', updatedAtMillis: 10,
    }))
    class TestSdk extends ArkmeSdkTeamsContacts {
      protected override async call<T>(operation: string, params?: Record<string, unknown>, signal?: AbortSignal): Promise<T> {
        return await call(operation, params, signal) as T
      }
    }
    const sdk = new TestSdk({} as never)
    await expect(sdk.setMyTeamNickname('', '小明')).rejects.toThrow(TypeError)
    await expect(sdk.setMyTeamNickname('team-1', '😀'.repeat(21))).rejects.toThrow(RangeError)
    const result = await sdk.setMyTeamNickname(' team-1 ', '  小明  ')
    expect(call).toHaveBeenCalledWith('team.app.member.self-nickname.set', { teamRef: 'team-1', nickname: '小明' }, undefined)
    expect(result.teamNickname).toBe('小明')

    const toolModule = teamMemberTools.find(m => m.meta.toolName === 'arkme_team_self_nickname_set')!
    expect(toolModule.meta.grant).toBe('explicit-user-write')
    const setMyTeamNickname = vi.fn(async () => result)
    const tool = toolModule.create({ setMyTeamNickname } as unknown as ArkmeCoreToolPorts)
    await tool.execute({ team_ref: 'team-1', nickname: '' }, { callId: 'c1', signal: new AbortController().signal } as never)
    expect(setMyTeamNickname).toHaveBeenCalledWith('team-1', '', expect.any(AbortSignal))
  })
})

describe('ArkmeTeamSelfNicknameDialog and TeamDetailPane integration', () => {
  let container: HTMLDivElement

  beforeEach(() => {
    ;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
    container = document.createElement('div')
    document.body.appendChild(container)
    arkmeAvatarImages.activateScope('team-self-nickname-test')
    mocks.callArkme.mockReset()
    arkmeUi.authChanged(false)
  })

  afterEach(async () => {
    container.remove()
    document.body.innerHTML = ''
    arkmeAvatarImages.activateScope(undefined)
  })

  it('pre-fills confirmed nickname, counts emoji runes, surfaces errors, saves, and resets', async () => {
    const onSaved = vi.fn()
    const onClose = vi.fn()
    mocks.callArkme.mockRejectedValueOnce(new ArkmePluginError('team-nickname-rejected', '名称包含敏感词', false, 400))

    const root = createRoot(container)
    await act(async () => {
      root.render(
        <ArkmeTeamSelfNicknameDialog
          accountKey="prod:11"
          teamRef="team-app-a"
          teamName="森果云"
          currentTeamNickname="何宏顺·研发"
          globalNickname="何宏顺"
          onClose={onClose}
          onSaved={onSaved}
        />,
      )
      await tick()
    })

    const input = document.getElementById('arkme-team-self-nickname-input') as HTMLInputElement
    expect(input.value).toBe('何宏顺·研发')
    const count = document.querySelector('[data-team-self-nickname-count="true"]')!
    expect(count.textContent).toBe('6/20')

    const buttons = () => Array.from(document.querySelectorAll('button'))
    const saveBtn = () => buttons().find(b => b.textContent === '保存')!
    const resetBtn = () => document.querySelector('[data-team-self-nickname-reset="true"]') as HTMLButtonElement

    // Unchanged -> disabled; reset enabled.
    expect(saveBtn().disabled).toBe(true)
    expect(resetBtn().disabled).toBe(false)

    // 21 emoji runes -> over limit, save disabled.
    const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!
    await act(async () => {
      setter.call(input, '😀'.repeat(21))
      input.dispatchEvent(new Event('input', { bubbles: true }))
      await tick()
    })
    expect(count.textContent).toBe('21/20')
    expect(saveBtn().disabled).toBe(true)

    // Valid new nickname -> backend error shown inline.
    await act(async () => {
      setter.call(input, '  😀新名称  ')
      input.dispatchEvent(new Event('input', { bubbles: true }))
      await tick()
    })
    expect(count.textContent).toBe('4/20')
    expect(saveBtn().disabled).toBe(false)

    await act(async () => { saveBtn().click(); await tick() })
    expect(document.querySelector('[role="alert"]')?.textContent).toBe('名称包含敏感词')
    expect(onSaved).not.toHaveBeenCalled()

    // Reset sends empty string nickname: "".
    mocks.callArkme.mockResolvedValueOnce({
      teamRef: 'team-app-a',
      teamNickname: '',
      arkmeNickname: '何宏顺',
      displayName: '何宏顺',
      updatedAtMillis: 20,
    })
    await act(async () => { resetBtn().click(); await tick() })
    expect(mocks.callArkme).toHaveBeenLastCalledWith(
      'team.app.member.self-nickname.set',
      { expectedAccountKey: 'prod:11', teamRef: 'team-app-a', nickname: '' },
      expect.any(AbortSignal),
    )
    expect(onSaved).toHaveBeenCalledWith(expect.objectContaining({ teamNickname: '', displayName: '何宏顺' }))
    expect(onClose).toHaveBeenCalledTimes(1)

    await act(async () => { root.unmount(); await tick() })
  })

  it('renders primary entry, self-row quick button, colleague subtitle, and prevents stale snapshot overwrite', async () => {
    const staleRefresh = deferred<TeamMembers>()
    let loadCount = 0
    let savedNick = '何宏顺·研发'
    mocks.callArkme.mockImplementation(async (operation, params) => {
      if (operation === 'team.app.members') {
        loadCount += 1
        if (loadCount === 2) return await staleRefresh.promise
        return {
          team: { teamRef: params.teamRef, name: '森果云', jotmoId: 'senguo', currentUserRole: 'member', createdAtMillis: 1, updatedAtMillis: 2 },
          items: [
            {
              key: 'me', userRef: 'u-me', isMe: true, displayName: savedNick || '何宏顺',
              teamNickname: savedNick, arkmeNickname: '何宏顺', jotmoId: 'hehs',
              identityState: 'ready', role: 'member', joinedAtMillis: 1, canRemove: false,
            },
            {
              key: 'colleague', userRef: 'u-t', isMe: false, displayName: 'Tison',
              teamNickname: 'Tison', arkmeNickname: '黄铁森', jotmoId: 'tison',
              identityState: 'ready', role: 'admin', joinedAtMillis: 2, canRemove: false,
            },
          ],
          membershipRevision: 1, canAddMembers: false, totalCount: 2, hasMore: false,
        } satisfies TeamMembers
      }
      if (operation === 'team.app.member.self-nickname.set') {
        savedNick = String(params.nickname)
        return {
          teamRef: params.teamRef,
          teamNickname: savedNick,
          arkmeNickname: '何宏顺',
          displayName: savedNick || '何宏顺',
          updatedAtMillis: 99,
        }
      }
      return {}
    })

    const root = createRoot(container)
    await act(async () => {
      root.render(<TeamDetailPane accountKey="prod:11" teamRef="team-app-a" />)
      await tick()
    })

    const primaryEntry = () => container.querySelector('[data-team-self-nickname-entry="true"]') as HTMLButtonElement
    expect(primaryEntry().getAttribute('data-team-self-nickname-state')).toBe('set')
    expect(primaryEntry().textContent).toContain('我在本团队的名称')
    expect(primaryEntry().textContent).toContain('何宏顺·研发')

    const selfRowBtns = container.querySelectorAll<HTMLButtonElement>('[data-team-self-nickname-row-entry="true"]')
    expect(selfRowBtns).toHaveLength(1)

    const allText = container.textContent ?? ''
    expect(allText).toContain('即我昵称：何宏顺 · @hehs')
    expect(allText).toContain('即我昵称：黄铁森 · @tison')

    // Start an older background snapshot load BEFORE saving, keep it hanging until after save completes.
    await act(async () => {
      invalidateTeamMessages('prod:11', false, { kind: 'team.directory.changed' })
      await tick()
    })
    expect(loadCount).toBe(2)

    // Open dialog from self-row quick button and save a new nickname.
    await act(async () => { selfRowBtns[0]!.click(); await tick() })
    const input = document.getElementById('arkme-team-self-nickname-input') as HTMLInputElement
    const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!
    await act(async () => {
      setter.call(input, '架构师老何')
      input.dispatchEvent(new Event('input', { bubbles: true }))
      await tick()
    })
    const saveBtn = Array.from(document.querySelectorAll('button')).find(b => b.textContent === '保存')!
    await act(async () => { saveBtn.click(); await tick() })

    // Resolve the stale pre-save snapshot and verify confirmed name stays intact.
    await act(async () => {
      staleRefresh.resolve({
        team: { teamRef: 'team-app-a', name: '森果云', jotmoId: 'senguo', currentUserRole: 'member', createdAtMillis: 1, updatedAtMillis: 2 },
        items: [{
          key: 'me', userRef: 'u-me', isMe: true, displayName: '旧名字',
          teamNickname: '旧名字', arkmeNickname: '何宏顺', jotmoId: 'hehs',
          identityState: 'ready', role: 'member', joinedAtMillis: 1, canRemove: false,
        }],
        membershipRevision: 1, canAddMembers: false, totalCount: 1, hasMore: false,
      })
      await tick()
    })
    expect(loadCount).toBe(3)
    expect(primaryEntry().textContent).toContain('架构师老何')

    await act(async () => { root.unmount(); await tick() })
  })

  it('prevents switching teams from leaking an in-flight nickname save across teams', async () => {
    const saveDeferred = deferred<TeamMemberNicknameUpdateResult>()
    const onSaved = vi.fn()
    const onClose = vi.fn()
    mocks.callArkme.mockImplementation(async operation => {
      if (operation === 'team.app.member.self-nickname.set') return await saveDeferred.promise
      return {
        team: { teamRef: 'team-app-b', name: '团队 B', jotmoId: 'team_b', currentUserRole: 'member', createdAtMillis: 1, updatedAtMillis: 2 },
        items: [{
          key: 'me-b', userRef: 'u-me-b', isMe: true, displayName: '团队B原名',
          teamNickname: '', arkmeNickname: '何宏顺', jotmoId: 'hehs',
          identityState: 'ready', role: 'member', joinedAtMillis: 1, canRemove: false,
        }],
        membershipRevision: 1, canAddMembers: false, totalCount: 1, hasMore: false,
      } satisfies TeamMembers
    })

    const root = createRoot(container)
    await act(async () => {
      root.render(
        <ArkmeTeamSelfNicknameDialog
          key="team-app-a"
          accountKey="prod:11"
          teamRef="team-app-a"
          teamName="森果云"
          currentTeamNickname=""
          globalNickname="何宏顺"
          onClose={onClose}
          onSaved={onSaved}
        />,
      )
      await tick()
    })

    const input = document.getElementById('arkme-team-self-nickname-input') as HTMLInputElement
    const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!
    await act(async () => {
      setter.call(input, '团队A昵称')
      input.dispatchEvent(new Event('input', { bubbles: true }))
      await tick()
    })
    const saveBtn = Array.from(document.querySelectorAll('button')).find(b => b.textContent === '保存')!
    await act(async () => { saveBtn.click(); await tick() })

    // User switches to team B before team A's save resolves.
    await act(async () => {
      root.render(
        <ArkmeTeamSelfNicknameDialog
          key="team-app-b"
          accountKey="prod:11"
          teamRef="team-app-b"
          teamName="团队 B"
          currentTeamNickname=""
          globalNickname="何宏顺"
          onClose={onClose}
          onSaved={onSaved}
        />,
      )
      await tick()
    })
    await act(async () => {
      saveDeferred.resolve({
        teamRef: 'team-app-a',
        teamNickname: '团队A昵称',
        arkmeNickname: '何宏顺',
        displayName: '团队A昵称',
        updatedAtMillis: 123,
      })
      await tick()
    })
    expect(onSaved).not.toHaveBeenCalled()
    expect(onClose).not.toHaveBeenCalled()

    await act(async () => { root.unmount(); await tick() })
  })
})
