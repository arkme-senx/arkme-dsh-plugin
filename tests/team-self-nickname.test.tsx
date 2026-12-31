// @vitest-environment jsdom
import { act } from 'react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createRoot } from 'react-dom/client'
import {
  TEAM_MEMBER_NICKNAME_MAX_RUNES,
  isBlankTeamNicknameInput,
  sanitizeTeamMemberNickname,
  type TeamMemberNicknameUpdateResult,
  type TeamMembers,
} from '../src/team-app-contract.js'
import { ARKME_SDK_UNPUBLISHED_METHODS } from '../src/sdk/public-methods.js'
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
import {
  invalidateTeamMessages,
  notifyTeamMemberNicknameChanged,
  subscribeTeamMessageChanges,
} from '../src/client/team-messaging-events.js'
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

function createTeamAppFixture(handler: (path: string, body: Record<string, unknown>, wire?: { extraHeaders?: Readonly<Record<string, string>> }) => unknown) {
  let actor = 11
  let refreshToken = 'tok-11'
  let env: 'prod' | 'test' = 'test'
  const requests: Array<{ path: string; body: Record<string, unknown>; extraHeaders?: Readonly<Record<string, string>> }> = []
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
    authenticatedTeamPost: vi.fn(async (
      path: string,
      body: Record<string, unknown>,
      _session?: unknown,
      _signal?: unknown,
      _read?: unknown,
      wire?: { extraHeaders?: Readonly<Record<string, string>> },
    ) => {
      requests.push({ path, body, ...(wire?.extraHeaders ? { extraHeaders: wire.extraHeaders } : {}) })
      return await handler(path, body, wire)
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
  it('sanitizes and counts Unicode runes identically to Go SanitizeRunes', () => {
    expect(sanitizeTeamMemberNickname('  你好世界  ')).toBe('你好世界')
    expect(sanitizeTeamMemberNickname('a\tb\nc\rd')).toBe('a b c d')
    expect(sanitizeTeamMemberNickname('😀\u0000\u007f\ud800研发')).toBe('😀研发')
    expect(sanitizeTeamMemberNickname('\u0000\u007f')).toBe('')
    // Go unicode.IsSpace parity: U+0085, U+2028, U+2029 are trimmed; U+FEFF is preserved.
    expect(isBlankTeamNicknameInput('\u0085')).toBe(true)
    expect(isBlankTeamNicknameInput('\u2028\u2029')).toBe(true)
    expect(sanitizeTeamMemberNickname('\u0085\u2028研发\u2029\u0085')).toBe('研发')
    expect(isBlankTeamNicknameInput('\ufeff')).toBe(false)
    expect(sanitizeTeamMemberNickname('\ufeff研发')).toBe('\ufeff研发')
    expect(countTeamNicknameRunes('\u2028' + '😀'.repeat(20) + '\u2029')).toBe(20)
    expect(countTeamNicknameRunes('\ufeff' + '😀'.repeat(20))).toBe(21)
    expect(countTeamNicknameRunes('  你好世界  ')).toBe(4)
    expect(countTeamNicknameRunes('😀'.repeat(20) + '\u0000\u007f')).toBe(20)
    expect(countTeamNicknameRunes('😀'.repeat(21))).toBe(21)
    expect(countTeamNicknameRunes('  😀研发  ')).toBe(3)
    expect(TEAM_MEMBER_NICKNAME_MAX_RUNES).toBe(20)
  })

  it('enforces save and reset button enablement rules including unknown and control-only inputs', () => {
    expect(canSaveTeamSelfNickname('', '', false)).toBe(false)
    expect(canSaveTeamSelfNickname('   ', '', false)).toBe(false)
    expect(canSaveTeamSelfNickname('\u0000\u007f', '旧昵称', false)).toBe(false)
    expect(canSaveTeamSelfNickname('研发', '研发', false)).toBe(false)
    expect(canSaveTeamSelfNickname('  研发  ', '研发', false)).toBe(false)
    expect(canSaveTeamSelfNickname('😀'.repeat(20) + '\u0000', '', false)).toBe(true)
    expect(canSaveTeamSelfNickname('😀'.repeat(21), '', false)).toBe(false)
    expect(canSaveTeamSelfNickname('新昵称', '旧昵称', false)).toBe(true)
    expect(canSaveTeamSelfNickname('新昵称', undefined, false)).toBe(true)
    expect(canSaveTeamSelfNickname('新昵称', '旧昵称', true)).toBe(false)

    // Unknown (undefined) allows explicit reset; confirmed empty ("") disables reset.
    expect(canResetTeamSelfNickname(undefined, false)).toBe(true)
    expect(canResetTeamSelfNickname(undefined, true)).toBe(false)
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
    // Member display uses the same Go whitespace rule as top bar/SDK/Host.
    expect(resolveTeamMemberDisplay({ displayName: '何宏顺', teamNickname: '\u0085\u2028' })).toEqual({
      title: '何宏顺', hasTeamNickname: false,
    })
    expect(resolveTeamMemberDisplay({ displayName: '何宏顺', teamNickname: '\ufeff' })).toEqual({
      title: '\ufeff', hasTeamNickname: true,
    })
  })

  it('resolves tri-state primary entry bar labels without collapsing undefined into empty string', () => {
    expect(resolveTeamSelfNicknameBarState({ loading: true })).toMatchObject({ kind: 'loading', text: '加载中…', teamNickname: undefined })
    expect(resolveTeamSelfNicknameBarState({ loading: false })).toMatchObject({ kind: 'unknown', text: '点击设置我在本团队的名称', teamNickname: undefined })
    expect(resolveTeamSelfNicknameBarState({
      loading: false,
      selfMember: { displayName: '何宏顺' },
    })).toMatchObject({ kind: 'unknown', text: '点击设置我在本团队的名称', teamNickname: undefined })
    expect(resolveTeamSelfNicknameBarState({
      loading: false,
      selfMember: { displayName: '何宏顺', teamNickname: '' },
    })).toMatchObject({ kind: 'unset', text: '未设置（默认显示即我昵称）', teamNickname: '' })
    expect(resolveTeamSelfNicknameBarState({
      loading: false,
      selfMember: { displayName: '何宏顺', teamNickname: '' },
    }).arkmeNickname).toBeUndefined()
    expect(resolveTeamSelfNicknameBarState({
      loading: false,
      selfMember: { displayName: '团队成员', teamNickname: '新名' },
      savedSelf: { teamNickname: '', arkmeNickname: '团队成员', displayName: '团队成员', updatedAtMillis: 12 },
    }).arkmeNickname).toBeUndefined()
    expect(resolveTeamSelfNicknameBarState({
      loading: false,
      selfMember: { displayName: '团队成员', teamNickname: '', arkmeNickname: '团队成员' },
    }).arkmeNickname).toBeUndefined()
    expect(resolveTeamSelfNicknameBarState({
      loading: false,
      selfMember: { displayName: '何宏顺', teamNickname: '何宏顺·研发', arkmeNickname: '何宏顺' },
    })).toMatchObject({ kind: 'set', text: '何宏顺·研发', teamNickname: '何宏顺·研发', arkmeNickname: '何宏顺' })
    // Skipped-hydration save receipt with empty arkmeNickname preserves known global nickname.
    expect(resolveTeamSelfNicknameBarState({
      loading: false,
      selfMember: { displayName: '何宏顺', teamNickname: '旧名', arkmeNickname: '何宏顺' },
      savedSelf: { teamNickname: '新名', arkmeNickname: '', displayName: '新名', updatedAtMillis: 10 },
    })).toMatchObject({ kind: 'set', text: '新名', teamNickname: '新名', arkmeNickname: '何宏顺' })
  })
})

describe('TeamAppService team_nickname passthrough & self-nickname update', () => {
  it('maps real members/snapshot shape (display_name global, tri-state team_nickname, no arkme_nickname) and keeps mentions global', async () => {
    const channel = { team_id: 7, name: '森果云', jotmo_id: 'senguo', role: 1 }
    const f = createTeamAppFixture(path => {
      if (path.endsWith('/list-mine')) return { teams: [channel] }
      if (path.endsWith('/conversations/list')) {
        return {
          items: [{
            conversation_uid: 'conv-7',
            side: 'team',
            channel: { team_id: 7, name: '森果云', jotmo_id: 'senguo', public_ref: 'pub-7', link: 'https://t', enabled: true, revision: 1, can_manage: true },
            visitor: { kind: 'person', nickname: '外部访客', account_state: 'active' },
            external_user_id: 99,
            last_seq: 1,
            latest_team_reply_seq: 0,
            my_read_seq: 0,
            unread: 0,
            needs_reply: false,
            blocked: false,
            revision: 1,
            updated_at: 1,
          }],
          has_more: false,
        }
      }
      if (path.endsWith('/conversations/timeline/page')) {
        return {
          conversation: {
            conversation_uid: 'conv-7',
            side: 'team',
            channel: { team_id: 7 },
            visitor: { kind: 'person', nickname: '外部访客', account_state: 'active' },
            external_user_id: 99,
          },
          items: [],
          has_more: false,
          before_seq: 0,
        }
      }
      if (path.endsWith('/members/snapshot')) {
        return {
          member_count: 5,
          membership_revision: 1,
          can_add_members: true,
          has_more: false,
          items: [
            { user_id: 11, display_name: '黄铁森', team_nickname: 'Tison', identity_state: 'ready', role: 1, joined_at: 1 },
            { user_id: 12, display_name: '林小华', team_nickname: '', identity_state: 'ready', role: 3, joined_at: 2 },
            { user_id: 13, display_name: '旧数据成员', identity_state: 'ready', role: 3, joined_at: 3 },
            { user_id: 14, display_name: '用户', team_nickname: '降级别名', identity_state: 'unavailable', role: 3, joined_at: 4 },
            { user_id: 15, display_name: '用户', team_nickname: '不完整别名', identity_state: 'incomplete', role: 3, joined_at: 5 },
            { user_id: 16, display_name: '团队成员', team_nickname: '占位别名', identity_state: 'incomplete', role: 3, joined_at: 6 },
          ],
        }
      }
      return {}
    })
    const teams = await f.service.execute('team.app.teams', {}) as Array<{ teamRef: string }>
    const page = await f.service.execute('team.app.members', { teamRef: teams[0]!.teamRef, avatarMode: 'deferred' }) as TeamMembers
    expect(page.items[0]).toMatchObject({ isMe: true, teamNickname: 'Tison', arkmeNickname: '黄铁森', displayName: '黄铁森' })
    expect(page.items[1]).toMatchObject({ teamNickname: '', arkmeNickname: '林小华', displayName: '林小华' })
    expect('teamNickname' in page.items[1]!).toBe(true)
    expect(page.items[2]!.teamNickname).toBeUndefined()
    expect('teamNickname' in page.items[2]!).toBe(false)
    expect(page.items[2]!.arkmeNickname).toBe('旧数据成员')
    expect(page.items[3]!.arkmeNickname).toBeUndefined()
    expect(page.items[4]!.arkmeNickname).toBeUndefined()
    expect(page.items[5]!.arkmeNickname).toBeUndefined()

    // Mention candidates in visitor-facing conversations MUST use global display_name, never team_nickname.
    const convs = await f.service.execute('team.app.conversations', { side: 'team' }) as { items: Array<{ ref: string }> }
    const candidates = await f.service.execute('team.app.members', {
      teamRef: teams[0]!.teamRef,
      conversationRef: convs.items[0]!.ref,
      mentionCandidates: true,
    }) as { items: Array<{ nickname: string }> }
    expect(candidates.items.map(item => item.nickname)).toContain('黄铁森')
    expect(candidates.items.map(item => item.nickname)).not.toContain('Tison')
  })

  it('calls /api/v1/team-agent/members/nickname with strict body, X-Skip-Roster-Hydration, sanitization, team_v1_* support, and scoped listener', async () => {
    const channel = { team_id: 42, name: '森果云', jotmo_id: 'senguo', role: 3 }
    const emitted: Array<{ teamKey: string }> = []
    const f = createTeamAppFixture((path, body) => {
      if (path.endsWith('/list-mine')) return { teams: [channel] }
      if (path === '/api/v1/team-agent/members/nickname') {
        const nick = String(body.nickname)
        return {
          team_id: 42,
          user_id: 11,
          team_nickname: nick,
          arkme_nickname: nick ? '' : '何宏顺',
          display_name: nick || '何宏顺',
          updated_at: 1700000000000,
        }
      }
      return {}
    })
    f.service.attachSelfNicknameListener(event => emitted.push(event))
    const openApiRef = `team_v1_${'a'.repeat(32)}`
    const foreignOpenApiRef = `team_v1_${'b'.repeat(32)}`
    const otherAccountRef = `team_v1_${'c'.repeat(32)}`
    f.service.attachTeamDirectory({
      listMembers: vi.fn(async (ref: string) => {
        if (ref === openApiRef) return { team: { jotmoId: 'senguo' }, items: [], totalCount: 1, hasMore: false } as never
        if (ref === foreignOpenApiRef) return { team: { jotmoId: 'other_team' }, items: [], totalCount: 1, hasMore: false } as never
        throw new ArkmePluginError('team-openapi-invalid-input', 'cross account ref', false, 400)
      }),
    })
    const teams = await f.service.execute('team.app.teams', {}) as Array<{ key: string; teamRef: string }>
    const teamRef = teams[0]!.teamRef

    const updated = await f.service.execute('team.app.member.self-nickname.set', {
      teamRef,
      nickname: '  何宏顺\t研发\u0000  ',
    }) as TeamMemberNicknameUpdateResult
    expect(f.requests.at(-1)).toEqual({
      path: '/api/v1/team-agent/members/nickname',
      body: { team_id: 42, nickname: '何宏顺 研发' },
      extraHeaders: { 'X-Skip-Roster-Hydration': '1' },
    })
    expect(Object.keys(f.requests.at(-1)!.body)).toEqual(['team_id', 'nickname'])
    expect(updated).toMatchObject({
      teamRef,
      teamNickname: '何宏顺 研发',
      arkmeNickname: '',
      displayName: '何宏顺 研发',
      updatedAtMillis: 1700000000000,
    })
    expect(emitted.at(-1)).toEqual({ teamKey: teams[0]!.key })
    expect(Object.keys(emitted.at(-1)!)).toEqual(['teamKey'])

    // Same team written via OpenAPI team_v1_* ref resolves to team_id 42.
    const viaOpenApi = await f.service.execute('team.app.member.self-nickname.set', {
      teamRef: openApiRef,
      nickname: 'OpenAPI别名',
    }) as TeamMemberNicknameUpdateResult
    expect(viaOpenApi.teamRef).toBe(openApiRef)
    expect(f.requests.at(-1)).toMatchObject({
      path: '/api/v1/team-agent/members/nickname',
      body: { team_id: 42, nickname: 'OpenAPI别名' },
      extraHeaders: { 'X-Skip-Roster-Hydration': '1' },
    })

    // Foreign / cross-account team_v1_* refs fail before hitting nickname write endpoint.
    const beforeDenied = f.requests.length
    await expect(f.service.execute('team.app.member.self-nickname.set', { teamRef: foreignOpenApiRef, nickname: 'x' }))
      .rejects.toMatchObject({ code: 'team-reference-invalid' })
    await expect(f.service.execute('team.app.member.self-nickname.set', { teamRef: otherAccountRef, nickname: 'x' }))
      .rejects.toMatchObject({ code: 'team-openapi-invalid-input' })
    expect(f.requests.slice(beforeDenied).filter(r => r.path === '/api/v1/team-agent/members/nickname')).toHaveLength(0)

    // Clearing with whitespace (including Go space U+0085) omits X-Skip-Roster-Hydration so server can resolve global nickname.
    const cleared = await f.service.execute('team.app.member.self-nickname.set', {
      teamRef,
      nickname: '\u0085   \u0085',
    }) as TeamMemberNicknameUpdateResult
    expect(f.requests.at(-1)).toEqual({
      path: '/api/v1/team-agent/members/nickname',
      body: { team_id: 42, nickname: '' },
    })
    expect(cleared).toMatchObject({ teamNickname: '', arkmeNickname: '何宏顺', displayName: '何宏顺' })

    // Non-empty input that sanitizes to empty is rejected before network call (never deletes nickname).
    const beforeCtrl = f.requests.length
    await expect(f.service.execute('team.app.member.self-nickname.set', {
      teamRef,
      nickname: '\u0000\u007f',
    })).rejects.toMatchObject({ code: 'team-nickname-invalid' })
    expect(f.requests).toHaveLength(beforeCtrl)

    // 20 emoji runes + removable control char allowed; 21 rejected before hitting network.
    const requestCountBefore = f.requests.length
    await expect(f.service.execute('team.app.member.self-nickname.set', {
      teamRef,
      nickname: '😀'.repeat(21),
    })).rejects.toMatchObject({ code: 'team-nickname-invalid' })
    expect(f.requests).toHaveLength(requestCountBefore)

    const emoji20 = '😀'.repeat(20)
    await f.service.execute('team.app.member.self-nickname.set', { teamRef, nickname: `${emoji20}\u0000` })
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
    expect(ARKME_SDK_UNPUBLISHED_METHODS.has('setMyTeamNickname')).toBe(true)
    await expect(sdk.setMyTeamNickname('', '小明')).rejects.toThrow(TypeError)
    await expect(sdk.setMyTeamNickname('team-1', '\u0000\u007f')).rejects.toThrow(TypeError)
    await expect(sdk.setMyTeamNickname('team-1', '😀'.repeat(21))).rejects.toThrow(RangeError)
    const result = await sdk.setMyTeamNickname(' team-1 ', '  小明\t研发\u0000  ')
    expect(call).toHaveBeenCalledWith('team.app.member.self-nickname.set', { teamRef: 'team-1', nickname: '小明 研发' }, undefined)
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

    // Control-char-only input disables save and displays inline validation hint.
    await act(async () => {
      setter.call(input, '\u0000\u007f')
      input.dispatchEvent(new Event('input', { bubbles: true }))
      await tick()
    })
    expect(saveBtn().disabled).toBe(true)
    expect(document.getElementById('arkme-team-self-nickname-hint')?.textContent).toContain('不可见控制字符')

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

  it('renders primary entry, keeps management signals active after nickname save, avoids message invalidation, and refreshes on scoped hint', async () => {
    const staleRefresh = deferred<TeamMembers>()
    const broadcastSpy = vi.fn()
    const unsubscribeBroadcast = subscribeTeamMessageChanges(broadcastSpy)
    let loadCount = 0
    let savedNick = '何宏顺·研发'
    let lastRoleSignal: AbortSignal | undefined
    mocks.callArkme.mockImplementation(async (operation, params, signal?: AbortSignal) => {
      if (operation === 'team.app.members') {
        loadCount += 1
        if (loadCount === 2) return await staleRefresh.promise
        return {
          team: { key: 'team-key-a', teamRef: params.teamRef, name: '森果云', jotmoId: 'senguo', currentUserRole: 'owner', createdAtMillis: 1, updatedAtMillis: 2 },
          items: [
            {
              key: 'me', userRef: 'u-me', isMe: true, displayName: '何宏顺',
              teamNickname: savedNick, arkmeNickname: '何宏顺', jotmoId: 'hehs',
              identityState: 'ready', role: 'owner', joinedAtMillis: 1, canRemove: false,
            },
            {
              key: 'colleague', userRef: 'u-t', isMe: false, displayName: '黄铁森',
              teamNickname: 'Tison', arkmeNickname: '黄铁森', jotmoId: 'tison',
              identityState: 'ready', role: 'member', joinedAtMillis: 2, canRemove: true, canSetRole: true,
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
          arkmeNickname: '',
          displayName: savedNick,
          updatedAtMillis: 99,
        }
      }
      if (operation === 'team.app.member.set-role') {
        lastRoleSignal = signal
        return {}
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
    broadcastSpy.mockClear()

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

    // Saving must NOT broadcast account-wide message invalidation.
    expect(broadcastSpy).not.toHaveBeenCalled()
    // Global subtitle must remain intact even when skipped-hydration receipt returns arkmeNickname: "".
    expect(container.textContent).toContain('即我昵称：何宏顺 · @hehs')

    // Resolve the stale pre-save snapshot and verify confirmed name stays intact.
    await act(async () => {
      staleRefresh.resolve({
        team: { key: 'team-key-a', teamRef: 'team-app-a', name: '森果云', jotmoId: 'senguo', currentUserRole: 'owner', createdAtMillis: 1, updatedAtMillis: 2 },
        items: [{
          key: 'me', userRef: 'u-me', isMe: true, displayName: '何宏顺',
          teamNickname: '旧名字', arkmeNickname: '何宏顺', jotmoId: 'hehs',
          identityState: 'ready', role: 'owner', joinedAtMillis: 1, canRemove: false,
        }, {
          key: 'colleague', userRef: 'u-t', isMe: false, displayName: '黄铁森',
          teamNickname: 'Tison', arkmeNickname: '黄铁森', jotmoId: 'tison',
          identityState: 'ready', role: 'member', joinedAtMillis: 2, canRemove: true, canSetRole: true,
        }],
        membershipRevision: 1, canAddMembers: false, totalCount: 2, hasMore: false,
      })
      await tick()
    })
    expect(primaryEntry().textContent).toContain('架构师老何')

    // Management action right after nickname save must receive an active (non-aborted) signal and re-enable buttons.
    const promoteBtn = () => Array.from(container.querySelectorAll('button')).find(b => b.textContent === '设为管理员') as HTMLButtonElement
    await act(async () => { promoteBtn().click(); await tick() })
    expect(lastRoleSignal?.aborted).toBe(false)
    expect(promoteBtn().disabled).toBe(false)

    // Scoped plaintext-free hint for another team/account is ignored; matching team triggers 1 targeted refresh.
    const loadsBeforeOther = loadCount
    await act(async () => {
      notifyTeamMemberNicknameChanged({ accountKey: 'prod:11', teamKey: 'team-key-b' })
      notifyTeamMemberNicknameChanged({ accountKey: 'prod:22', teamKey: 'team-key-a' })
      await tick()
    })
    expect(loadCount).toBe(loadsBeforeOther)

    savedNick = 'SDK新名'
    await act(async () => {
      notifyTeamMemberNicknameChanged({ accountKey: 'prod:11', teamKey: 'team-key-a' })
      await tick()
    })
    expect(loadCount).toBe(loadsBeforeOther + 1)
    expect(primaryEntry().textContent).toContain('SDK新名')

    // R3-001 interleaving: hang a pre-event refresh, let SDK hint refresh finish first, then release stale response.
    const hangingPreEvent = deferred<TeamMembers>()
    const prevImpl = mocks.callArkme.getMockImplementation()!
    let nextHang = true
    mocks.callArkme.mockImplementation(async (operation, params, signal?: AbortSignal) => {
      if (operation === 'team.app.members' && nextHang) {
        nextHang = false
        return await hangingPreEvent.promise
      }
      return await prevImpl(operation, params, signal)
    })
    await act(async () => {
      invalidateTeamMessages('prod:11', false, { kind: 'team.directory.changed' })
      await tick()
    })
    savedNick = 'SDK并发终值'
    await act(async () => {
      notifyTeamMemberNicknameChanged({ accountKey: 'prod:11', teamKey: 'team-key-a' })
      await tick()
    })
    expect(primaryEntry().textContent).toContain('SDK并发终值')
    await act(async () => {
      hangingPreEvent.resolve({
        team: { key: 'team-key-a', teamRef: 'team-app-a', name: '森果云', jotmoId: 'senguo', currentUserRole: 'owner', createdAtMillis: 1, updatedAtMillis: 2 },
        items: [{
          key: 'me', userRef: 'u-me', isMe: true, displayName: '何宏顺',
          teamNickname: '过期旧值', arkmeNickname: '何宏顺', jotmoId: 'hehs',
          identityState: 'ready', role: 'owner', joinedAtMillis: 1, canRemove: false,
        }],
        membershipRevision: 1, canAddMembers: false, totalCount: 1, hasMore: false,
      })
      await tick()
    })
    expect(primaryEntry().textContent).toContain('SDK并发终值')

    unsubscribeBroadcast()
    await act(async () => { root.unmount(); await tick() })
  })

  it('allows resetting unknown nickname when self member is on page 2, preserves pagination, and clears savedSelf on authoritative page load', async () => {
    let selfOnPage2 = '第51人旧名'
    mocks.callArkme.mockImplementation(async (operation, params) => {
      if (operation === 'team.app.members') {
        if (params.pageCursor === 'cursor-p2') {
          return {
            team: { key: 'team-key-big', teamRef: params.teamRef, name: '大团队', jotmoId: 'bigteam', currentUserRole: 'member', createdAtMillis: 1, updatedAtMillis: 2 },
            items: [{
              key: 'me', userRef: 'u-me', isMe: true, displayName: '何宏顺',
              teamNickname: selfOnPage2, arkmeNickname: '何宏顺', jotmoId: 'hehs',
              identityState: 'ready', role: 'member', joinedAtMillis: 51, canRemove: false,
            }],
            membershipRevision: 2, canAddMembers: false, totalCount: 51, hasMore: false,
          } satisfies TeamMembers
        }
        return {
          team: { key: 'team-key-big', teamRef: params.teamRef, name: '大团队', jotmoId: 'bigteam', currentUserRole: 'member', createdAtMillis: 1, updatedAtMillis: 2 },
          items: [{
            key: 'owner', userRef: 'u-owner', isMe: false, displayName: '所有者',
            teamNickname: '', arkmeNickname: '所有者', jotmoId: 'owner',
            identityState: 'ready', role: 'owner', joinedAtMillis: 1, canRemove: false,
          }],
          membershipRevision: 1, canAddMembers: false, totalCount: 51, hasMore: true, nextPageCursor: 'cursor-p2',
        } satisfies TeamMembers
      }
      if (operation === 'team.app.member.self-nickname.set') {
        selfOnPage2 = String(params.nickname)
        return {
          teamRef: params.teamRef,
          teamNickname: selfOnPage2,
          arkmeNickname: '何宏顺',
          displayName: selfOnPage2 || '何宏顺',
          updatedAtMillis: 100,
        }
      }
      return {}
    })

    const root = createRoot(container)
    await act(async () => {
      root.render(<TeamDetailPane accountKey="prod:11" teamRef="team-app-big" />)
      await tick()
    })
    const primaryEntry = () => container.querySelector('[data-team-self-nickname-entry="true"]') as HTMLButtonElement
    expect(primaryEntry().getAttribute('data-team-self-nickname-state')).toBe('unknown')

    // Without paging to page 2, reset button in dialog must be enabled and send "".
    await act(async () => { primaryEntry().click(); await tick() })
    const resetBtn = document.querySelector('[data-team-self-nickname-reset="true"]') as HTMLButtonElement
    expect(resetBtn.disabled).toBe(false)
    await act(async () => { resetBtn.click(); await tick() })
    expect(mocks.callArkme).toHaveBeenCalledWith(
      'team.app.member.self-nickname.set',
      { expectedAccountKey: 'prod:11', teamRef: 'team-app-big', nickname: '' },
      expect.any(AbortSignal),
    )
    expect(primaryEntry().getAttribute('data-team-self-nickname-state')).toBe('unset')

    // Delayed hint arriving while only page 1 is loaded (no isMe) must NOT clear confirmed savedSelf or reuse stale cursors.
    const cursorCallsBeforeHint = mocks.callArkme.mock.calls.filter(c => c[0] === 'team.app.members' && c[1]?.pageCursor !== undefined).length
    await act(async () => {
      notifyTeamMemberNicknameChanged({ accountKey: 'prod:11', teamKey: 'team-key-big' })
      await tick()
    })
    const cursorCallsAfterHint = mocks.callArkme.mock.calls.filter(c => c[0] === 'team.app.members' && c[1]?.pageCursor !== undefined).length
    expect(cursorCallsAfterHint).toBe(cursorCallsBeforeHint)
    expect(primaryEntry().getAttribute('data-team-self-nickname-state')).toBe('unset')

    // Now simulate authoritative server change and load page 2; savedSelf must yield to page 2 value and keep page 1 rows.
    selfOnPage2 = '服务端新名'
    const loadMoreBtn = Array.from(container.querySelectorAll('button')).find(b => b.textContent === '加载更多成员')!
    await act(async () => { loadMoreBtn.click(); await tick() })
    expect(container.textContent).toContain('所有者')
    expect(container.textContent).toContain('服务端新名')
    expect(primaryEntry().textContent).toContain('服务端新名')

    // After page 2 is loaded, a subsequent scoped nickname hint rebuilds from page 1 (never reusing a stale cursor).
    const cursorCallsAfterPage2 = mocks.callArkme.mock.calls.filter(c => c[0] === 'team.app.members' && c[1]?.pageCursor !== undefined).length
    await act(async () => {
      notifyTeamMemberNicknameChanged({ accountKey: 'prod:11', teamKey: 'team-key-big' })
      await tick()
    })
    const cursorCallsAfterRebuild = mocks.callArkme.mock.calls.filter(c => c[0] === 'team.app.members' && c[1]?.pageCursor !== undefined).length
    expect(cursorCallsAfterRebuild).toBe(cursorCallsAfterPage2)
    expect(primaryEntry().getAttribute('data-team-self-nickname-state')).toBe('unknown')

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

  it('syncs unedited dialog input with live nickname updates without enabling stale save, while preserving edited drafts', async () => {
    let serverNick = '旧名'
    mocks.callArkme.mockImplementation(async (operation, params) => {
      if (operation === 'team.app.members') {
        return {
          team: { key: 'team-key-sync', teamRef: params.teamRef, name: '森果云', jotmoId: 'senguo', currentUserRole: 'member', createdAtMillis: 1, updatedAtMillis: 2 },
          items: [{
            key: 'me', userRef: 'u-me', isMe: true, displayName: '何宏顺',
            teamNickname: serverNick, arkmeNickname: '何宏顺', jotmoId: 'hehs',
            identityState: 'ready', role: 'member', joinedAtMillis: 1, canRemove: false,
          }],
          membershipRevision: 1, canAddMembers: false, totalCount: 1, hasMore: false,
        } satisfies TeamMembers
      }
      return {}
    })

    const root = createRoot(container)
    await act(async () => {
      root.render(<TeamDetailPane accountKey="prod:11" teamRef="team-app-sync" />)
      await tick()
    })

    const primaryEntry = () => container.querySelector('[data-team-self-nickname-entry="true"]') as HTMLButtonElement
    await act(async () => { primaryEntry().click(); await tick() })
    const input = () => document.getElementById('arkme-team-self-nickname-input') as HTMLInputElement
    const saveBtn = () => Array.from(document.querySelectorAll('button')).find(b => b.textContent === '保存') as HTMLButtonElement
    expect(input().value).toBe('旧名')
    expect(saveBtn().disabled).toBe(true)

    // Remote/Tool updates nickname while dialog is unedited -> input follows, save stays disabled, Enter does NOT write.
    serverNick = '新名'
    await act(async () => {
      notifyTeamMemberNicknameChanged({ accountKey: 'prod:11', teamKey: 'team-key-sync' })
      await tick()
    })
    expect(input().value).toBe('新名')
    expect(saveBtn().disabled).toBe(true)
    await act(async () => {
      input().dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }))
      await tick()
    })
    expect(mocks.callArkme.mock.calls.filter(c => c[0] === 'team.app.member.self-nickname.set')).toHaveLength(0)

    // Clearing remotely while unedited also updates input to empty and keeps save disabled.
    serverNick = ''
    await act(async () => {
      notifyTeamMemberNicknameChanged({ accountKey: 'prod:11', teamKey: 'team-key-sync' })
      await tick()
    })
    expect(input().value).toBe('')
    expect(saveBtn().disabled).toBe(true)

    // Once user types a draft, subsequent live updates must NOT overwrite the user's draft.
    const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!
    await act(async () => {
      setter.call(input(), '我的草稿')
      input().dispatchEvent(new Event('input', { bubbles: true }))
      await tick()
    })
    expect(saveBtn().disabled).toBe(false)
    serverNick = '另一端更新'
    await act(async () => {
      notifyTeamMemberNicknameChanged({ accountKey: 'prod:11', teamKey: 'team-key-sync' })
      await tick()
    })
    expect(input().value).toBe('我的草稿')
    expect(saveBtn().disabled).toBe(false)

    await act(async () => { root.unmount(); await tick() })
  })
})
