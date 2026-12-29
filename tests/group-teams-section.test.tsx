// @vitest-environment jsdom
import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { GroupTeamsSection } from '../src/client/GroupTeamsSection.js'
import type { ArkmeSourceItem } from '../src/types.js'

const call = vi.hoisted(() => vi.fn())
const publicCardProps = vi.hoisted(() => ({ last: undefined as undefined | { jotmoId: string; teamRef?: string } }))
vi.mock('../src/client/api.js', () => ({ callArkme: call }))
vi.mock('../src/client/chat-directory-store.js', () => ({ arkmeInterwovenInvalidation: { invalidate: vi.fn() } }))
vi.mock('../src/client/TeamPublicCardDialog.js', () => ({
  TeamPublicCardDialog: (props: { jotmoId: string; teamRef?: string }) => {
    publicCardProps.last = props
    return createElement('div', { 'data-testid': 'public-card' }, `名片:${props.jotmoId}`)
  },
}))
const avatarProps = vi.hoisted(() => ({ calls: [] as Array<{ size?: number; avatarRef?: string; fallback?: unknown; label?: string }> }))
vi.mock('../src/client/ArkmeTeamAvatar.js', () => ({ ArkmeTeamAvatar: () => null }))
vi.mock('../src/client/ArkmeAvatar.js', () => ({
  ArkmeUserAvatar: (props: { size?: number; avatarRef?: string; fallback?: unknown; label?: string }) => {
    avatarProps.calls.push(props)
    return createElement('span', { 'data-testid': 'user-avatar', 'data-size': String(props.size ?? ''), 'data-avatar-ref': props.avatarRef ?? '', 'data-fallback': props.fallback ? JSON.stringify(props.fallback) : '' })
  },
}))
vi.mock('../src/client/ArkmeDshMenu.js', () => ({
  ArkmeDshRowActionsMenu: ({ items, onSelect }: { items: { id: string; label: string }[]; onSelect(id: string): void }) =>
    createElement('div', {}, items.map(item => createElement('button', { key: item.id, onClick: () => onSelect(item.id) }, item.label))),
}))

let root: Root, host: HTMLDivElement
const source = { kind: 'group_chat', sourceKey: 'team-A-admission-1', sourceRef: 'opaque-source', displayName: '客户群', activeAtMillis: 1, unreadCount: 0 } satisfies ArkmeSourceItem
const team = { key: 'current-admission', mentionRef: 'mention', teamRef: 'team', name: '售后', jotmoId: 'support', revision: 3, canLeave: true }
const styles = {}

beforeEach(() => {
  globalThis.IS_REACT_ACT_ENVIRONMENT = true
  localStorage.clear()
  publicCardProps.last = undefined
  avatarProps.calls = []
  host = document.createElement('div')
  document.body.append(host)
  root = createRoot(host)
  call.mockReset()
})
afterEach(async () => {
  await act(async () => root.unmount())
  host.remove()
  vi.restoreAllMocks()
})

const render = async (
  canManage = false,
  rows = [team],
  extra?: { personalMemberCount?: number; onTeamMemberCountChange?: (teamKey: string, count: number | undefined) => void },
) => act(async () => root.render(
  <GroupTeamsSection accountKey="test:90" source={source} teams={rows} ready canManage={canManage} leaveAvailable refresh={() => {}} styles={styles} {...extra} />,
))

async function click(text: string) {
  const button = [...document.querySelectorAll('button')].find(item => item.textContent === text)
  expect(button, `button ${text}`).toBeDefined()
  await act(async () => button!.click())
}

it('offers proxy leave to current coworkers while reserving removal and approvals for real group managers', async () => {
  call.mockImplementation(async operation => {
    if (operation === 'team.app.teams') return []
    throw new Error(operation)
  })
  await render()
  expect(document.body.textContent).toContain('团队退出群聊')
  expect(document.body.textContent).not.toContain('将团队移出群聊')
  expect(call.mock.calls.filter(([operation]) => operation !== 'team.app.teams')).toHaveLength(0)
  await render(false, [{ ...team, canLeave: false }])
  expect(document.body.textContent).not.toContain('团队退出群聊')
})

it('recovers a lost ACK after remount using the permanent status receipt before another mutation', async () => {
  call.mockImplementation(async operation => {
    if (operation === 'team.app.teams') return []
    if (operation === 'team.app.group.command') throw new Error('确认响应丢失')
    if (operation === 'team.app.group.status') return { state: 'left', accessStatus: 'unavailable' }
    throw new Error(operation)
  })
  await render()
  await click('团队退出群聊')
  await click('退出群聊')
  expect(document.body.textContent).toContain('确认响应丢失')
  const command = call.mock.calls.find(([operation]) => operation === 'team.app.group.command')![1]
  expect(localStorage.length).toBe(1)
  await act(async () => root.render(<div />))
  await render()
  await click('团队退出群聊')
  await click('退出群聊')
  expect(call.mock.calls.filter(([operation]) => operation === 'team.app.group.command')).toHaveLength(1)
  expect(call).toHaveBeenLastCalledWith('team.app.group.status', { expectedAccountKey: 'test:90', requestUid: command.requestUid }, expect.any(AbortSignal))
  expect(localStorage.length).toBe(0)
  expect(document.querySelector('[aria-modal="true"]')).toBeNull()
})

it('uses the selected admission revision and reference for explicit approval', async () => {
  call.mockImplementation(async operation => {
    if (operation === 'team.app.teams') return []
    return operation === 'team.app.group.approvals'
      ? { items: [{ key: 'approval', teamRef: 'pending-team', name: '支持组', jotmoId: 'pending', revision: 4, admissionRef: 'exact-admission' }], hasMore: false }
      : { state: 'joined', accessStatus: 'available' }
  })
  await render(true)
  await click('同意')
  await click('同意入群')
  expect(call).toHaveBeenCalledWith('team.app.group.command', expect.objectContaining({ action: 'approve', expectedRevision: 4, admissionRef: 'exact-admission', teamRef: 'pending-team', sourceRef: source.sourceRef, expectedAccountKey: 'test:90' }), expect.any(AbortSignal))
})

it('flattens the sole owned team in a pure team group without a redundant parent header, hydrates deferred avatars, truncates long @ids, and paginates', async () => {
  const counts: Array<[string, number | undefined]> = []
  call.mockImplementation(async (operation, params: Record<string, unknown>) => {
    if (operation === 'team.app.teams') {
      return [{ key: 'k-sg', teamRef: 'app-team-sg', name: '森果云', jotmoId: 'senguoyun', currentUserRole: 'owner' }]
    }
    if (operation === 'team.app.members') {
      if (!params.pageCursor) {
        if (params.avatarMode === 'wait') {
          return {
            team: { key: 'k-sg', teamRef: 'app-team-sg', name: '森果云', jotmoId: 'senguoyun', currentUserRole: 'owner' },
            totalCount: 2,
            membershipRevision: 1,
            canAddMembers: true,
            hasMore: true,
            nextPageCursor: 'cursor-2',
            avatarState: 'ready',
            items: [{ key: 'm1', userRef: 'u1', displayName: '张三', jotmoId: 'jw-very-long-team-member-identifier-001', avatarRef: 'arkme-profile-image-v1.hydrated', role: 'owner', isMe: true, canRemove: false }],
          }
        }
        return {
          team: { key: 'k-sg', teamRef: 'app-team-sg', name: '森果云', jotmoId: 'senguoyun', currentUserRole: 'owner' },
          totalCount: 2,
          membershipRevision: 1,
          canAddMembers: true,
          hasMore: true,
          nextPageCursor: 'cursor-2',
          avatarState: 'pending',
          items: [{ key: 'm1', userRef: 'u1', displayName: '张三', jotmoId: 'jw-very-long-team-member-identifier-001', role: 'owner', isMe: true, canRemove: false }],
        }
      }
      return {
        team: { key: 'k-sg', teamRef: 'app-team-sg', name: '森果云', jotmoId: 'senguoyun', currentUserRole: 'owner' },
        totalCount: 2,
        membershipRevision: 1,
        canAddMembers: true,
        hasMore: false,
        avatarState: 'ready',
        items: [{ key: 'm2', userRef: 'u2', displayName: '李四', jotmoId: 'lisi', avatarFallback: { kind: 'phone_default', label: '88', colorIndex: 2 }, role: 'member', canRemove: false }],
      }
    }
    throw new Error(operation)
  })
  const ownTeam = { key: 'owner-row', mentionRef: 'm', teamRef: 'participant-ref', name: '森果云', jotmoId: 'senguoyun', revision: 1, isOwner: true, canLeave: false }
  await render(false, [ownTeam], {
    personalMemberCount: 0,
    onTeamMemberCountChange: (key, count) => { counts.push([key, count]) },
  })
  // No redundant collapsible team parent row in pure single-own-team group.
  expect(host.querySelector('[data-arkme-group-team-row]')).toBeNull()
  expect(host.querySelector('[data-arkme-group-team-members-flat="true"]')).not.toBeNull()
  expect(document.body.textContent).toContain('张三（我）')
  expect(document.body.textContent).toContain('所有者')
  expect(counts).toEqual([['owner-row', 2]])
  // Two-phase avatar hydration ran and populated avatarRef on the 32px flat avatar.
  expect(call).toHaveBeenCalledWith('team.app.members', { teamRef: 'app-team-sg', limit: 50, avatarMode: 'wait' }, expect.any(AbortSignal))
  const firstAvatar = host.querySelector('[data-testid="user-avatar"]')
  expect(firstAvatar?.getAttribute('data-size')).toBe('32')
  expect(firstAvatar?.getAttribute('data-avatar-ref')).toBe('arkme-profile-image-v1.hydrated')
  // Flat member row removes the 34px nested left padding and keeps long @jotmoId single-line ellipsized.
  const firstRow = host.querySelector<HTMLElement>('[data-arkme-group-team-member-row]')!
  expect(firstRow.style.padding).not.toContain('34px')
  const subtitle = host.querySelector<HTMLElement>('[title="@jw-very-long-team-member-identifier-001"]')!
  expect(subtitle.style.whiteSpace).toBe('nowrap')
  expect(subtitle.style.textOverflow).toBe('ellipsis')
  expect(subtitle.style.overflow).toBe('hidden')
  // Pagination loads page 2 without firing an extra wait call when avatarState is already ready.
  await click('加载更多（已显示 1/2）')
  expect(document.body.textContent).toContain('李四')
  const waitCalls = call.mock.calls.filter(([op, params]) => op === 'team.app.members' && (params as Record<string, unknown>)?.avatarMode === 'wait')
  expect(waitCalls).toHaveLength(1)
  // Flat pure-team drawer preserves the lightweight team public card entry.
  await click('团队资料')
  expect(publicCardProps.last?.jotmoId).toBe('senguoyun')
})

it('revokes roster immediately when wait hydration returns member_management_forbidden and rebuilds on snapshot_stale', async () => {
  const counts: Array<[string, number | undefined]> = []
  let waitCalls = 0
  call.mockImplementation(async (operation, params: Record<string, unknown>) => {
    if (operation === 'team.app.teams') {
      return [{ key: 'k-sg', teamRef: 'app-team-sg', name: '森果云', jotmoId: 'senguoyun', currentUserRole: 'member' }]
    }
    if (operation === 'team.app.members') {
      if (params.avatarMode === 'deferred') {
        return {
          totalCount: 2, membershipRevision: 1, canAddMembers: false, hasMore: false, avatarState: 'pending',
          items: [{ key: 'm1', userRef: 'u1', displayName: '张三', jotmoId: 'zhangsan', role: 'member', canRemove: false }],
        }
      }
      waitCalls += 1
      if (waitCalls === 1) {
        const stale = new Error('名单已更新') as Error & { status: number; body: { code: string } }
        stale.status = 409
        stale.body = { code: 'team-snapshot_stale' }
        throw stale
      }
      const forbidden = new Error('无权查看成员') as Error & { status: number; body: { code: string } }
      forbidden.status = 403
      forbidden.body = { code: 'team-member_management_forbidden' }
      throw forbidden
    }
    throw new Error(operation)
  })
  const ownTeam = { key: 'owner-row', mentionRef: 'm', teamRef: 'participant-ref', name: '森果云', jotmoId: 'senguoyun', revision: 1, isOwner: true, canLeave: false }
  await render(false, [ownTeam], {
    personalMemberCount: 0,
    onTeamMemberCountChange: (key, count) => { counts.push([key, count]) },
  })
  // First wait hit snapshot_stale -> rebuilt -> second wait hit forbidden -> revoked & degraded to public card row.
  expect(waitCalls).toBe(2)
  expect(host.querySelector('[data-arkme-group-team-members]')).toBeNull()
  expect(host.querySelector('[data-arkme-group-team-expandable="true"]')).toBeNull()
  expect(host.querySelector('[data-arkme-group-team-row]')).not.toBeNull()
  expect(counts.at(-1)).toEqual(['owner-row', undefined])
})

it('keeps external teams public-card-only and degrades owned team to public card on 403 revocation', async () => {
  const counts: Array<[string, number | undefined]> = []
  call.mockImplementation(async (operation, params: Record<string, unknown>) => {
    if (operation === 'team.app.teams') {
      return [{ key: 'k-mine', teamRef: 'app-team-mine', name: '本团队', jotmoId: 'mine', currentUserRole: 'member' }]
    }
    if (operation === 'team.app.members') {
      expect(params.teamRef).toBe('app-team-mine')
      const denied = new Error('无权访问该团队') as Error & { status: number; body: { code: string } }
      denied.status = 403
      denied.body = { code: 'team-not_accessible' }
      throw denied
    }
    throw new Error(operation)
  })
  const externalTeam = { key: 'ext-row', mentionRef: 'm-ext', teamRef: 'ext-ref', name: '外部团队', jotmoId: 'external', revision: 1, canLeave: false }
  const mineTeam = { key: 'mine-row', mentionRef: 'm-mine', teamRef: 'mine-ref', name: '本团队', jotmoId: 'mine', revision: 1, canLeave: false }
  await render(false, [externalTeam, mineTeam], {
    personalMemberCount: 1,
    onTeamMemberCountChange: (key, count) => { counts.push([key, count]) },
  })
  const rows = [...host.querySelectorAll<HTMLButtonElement>('[data-arkme-group-team-row]')]
  expect(rows).toHaveLength(2)
  expect(rows[0]!.getAttribute('data-arkme-group-team-expandable')).toBeNull()
  expect(rows[1]!.getAttribute('data-arkme-group-team-expandable')).toBe('true')
  // Expanding revoked owned team fails closed and degrades to public-card-only.
  await act(async () => rows[1]!.click())
  expect(host.querySelector('[data-arkme-group-team-expandable="true"]')).toBeNull()
  expect(counts).toEqual([['mine-row', undefined]])
  // Clicking external team row opens public card directly without calling team.app.members again.
  await act(async () => rows[0]!.click())
  expect(publicCardProps.last?.jotmoId).toBe('external')
  expect(call.mock.calls.filter(([operation]) => operation === 'team.app.members')).toHaveLength(1)
})

it('rebuilds from page 1 on snapshot_stale and clears roster on member_management_forbidden during pagination', async () => {
  const counts: Array<[string, number | undefined]> = []
  let memberCalls = 0
  call.mockImplementation(async (operation, params: Record<string, unknown>) => {
    if (operation === 'team.app.teams') {
      return [{ key: 'stable-team-id-50', teamRef: 'app-team-50', name: '森果云', jotmoId: 'new-id', currentUserRole: 'member' }]
    }
    if (operation === 'team.app.members') {
      memberCalls++
      if (memberCalls === 1) {
        return {
          totalCount: 2, canAddMembers: true, hasMore: true, nextPageCursor: 'c-stale',
          items: [{ key: 'm1', userRef: 'u1', displayName: '张三', jotmoId: 'z', role: 'owner', canRemove: false }],
        }
      }
      if (memberCalls === 2) {
        expect(params.pageCursor).toBe('c-stale')
        const stale = new Error('名单已更新') as Error & { status: number; body: { code: string } }
        stale.status = 409
        stale.body = { code: 'team-snapshot_stale' }
        throw stale
      }
      if (memberCalls === 3) {
        expect(params.pageCursor).toBeUndefined()
        return {
          totalCount: 2, canAddMembers: true, hasMore: true, nextPageCursor: 'c-fresh',
          items: [{ key: 'm1b', userRef: 'u1', displayName: '新首屏成员', jotmoId: 'z2', role: 'owner', canRemove: false }],
        }
      }
      const forbidden = new Error('无权查看成员') as Error & { status: number; body: { code: string } }
      forbidden.status = 409
      forbidden.body = { code: 'team-member_management_forbidden' }
      throw forbidden
    }
    throw new Error(operation)
  })
  // Even with stale participant jotmoId, stable teamKey still matches current user's team.
  const team = { key: 'row-50', teamKey: 'stable-team-id-50', mentionRef: 'm', teamRef: 'p-ref', name: '森果云', jotmoId: 'old-id', revision: 1, canLeave: false }
  await render(false, [team], { personalMemberCount: 0, onTeamMemberCountChange: (key, count) => { counts.push([key, count]) } })
  expect(document.body.textContent).toContain('张三')
  await click('加载更多（已显示 1/2）')
  expect(document.body.textContent).toContain('新首屏成员')
  await click('加载更多（已显示 1/2）')
  expect(host.querySelector('[data-arkme-group-team-expandable="true"]')).toBeNull()
  expect(counts.at(-1)).toEqual(['row-50', undefined])
})

it('aborts in-flight pagination on collapse so late response cannot overwrite re-expanded roster', async () => {
  const counts: Array<[string, number | undefined]> = []
  let rejectStalePage!: (err: unknown) => void
  let staleSignal!: AbortSignal
  let memberCalls = 0
  call.mockImplementation(async (operation, params: Record<string, unknown>, signal?: AbortSignal) => {
    if (operation === 'team.app.teams') {
      return [{ key: 'k-50', teamRef: 'app-team-50', name: '森果云', jotmoId: 'senguoyun', currentUserRole: 'member' }]
    }
    if (operation === 'team.app.members') {
      memberCalls++
      if (memberCalls === 1) {
        return {
          totalCount: 2, canAddMembers: true, hasMore: true, nextPageCursor: 'c-1',
          items: [{ key: 'm1', userRef: 'u1', displayName: '首屏旧人', jotmoId: 'a', role: 'owner', canRemove: false }],
        }
      }
      if (params.pageCursor === 'c-1') {
        staleSignal = signal!
        return new Promise((_resolve, reject) => { rejectStalePage = reject })
      }
      return {
        totalCount: 5, canAddMembers: true, hasMore: false,
        items: [{ key: 'm-new', userRef: 'u-new', displayName: '重开新名单', jotmoId: 'n', role: 'owner', canRemove: false }],
      }
    }
    throw new Error(operation)
  })
  const team = { key: 'row-50', teamKey: 'k-50', mentionRef: 'm', teamRef: 'p-ref', name: '森果云', jotmoId: 'senguoyun', revision: 1, canLeave: false }
  await render(false, [team], { personalMemberCount: 1, onTeamMemberCountChange: (key, count) => { counts.push([key, count]) } })
  const expandBtn = host.querySelector<HTMLButtonElement>('[data-arkme-group-team-expandable="true"]')!
  await act(async () => expandBtn.click())
  const moreBtn = [...document.querySelectorAll('button')].find(btn => btn.textContent?.includes('加载更多'))!
  await act(async () => moreBtn.click())
  await act(async () => expandBtn.click())
  expect(staleSignal.aborted).toBe(true)
  await act(async () => expandBtn.click())
  expect(document.body.textContent).toContain('重开新名单')
  expect(counts.at(-1)).toEqual(['row-50', 5])
  await act(async () => {
    const denied = new Error('late revoked') as Error & { status: number; body: { code: string } }
    denied.status = 403
    denied.body = { code: 'team-not_accessible' }
    rejectStalePage(denied)
    await Promise.resolve()
  })
  expect(host.querySelector('[data-arkme-group-team-expandable="true"]')?.getAttribute('aria-expanded')).toBe('true')
  expect(document.body.textContent).toContain('重开新名单')
  expect(counts.at(-1)).toEqual(['row-50', 5])
  // Secondary public card button still opens TeamPublicCardDialog in collapsible multi-party mode.
  await click('资料')
  expect(publicCardProps.last?.jotmoId).toBe('senguoyun')
})
