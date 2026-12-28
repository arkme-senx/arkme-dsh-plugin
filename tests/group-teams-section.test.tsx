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
vi.mock('../src/client/ArkmeTeamAvatar.js', () => ({ ArkmeTeamAvatar: () => null }))
vi.mock('../src/client/ArkmeAvatar.js', () => ({ ArkmeUserAvatar: () => null }))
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

it('auto-expands the sole owned team in a pure team group, paginates members, allows collapse, and keeps public card secondary', async () => {
  const counts: Array<[string, number | undefined]> = []
  call.mockImplementation(async (operation, params: Record<string, unknown>) => {
    if (operation === 'team.app.teams') {
      return [{ key: 'k-sg', teamRef: 'app-team-sg', name: '森果云', jotmoId: 'senguoyun', currentUserRole: 'owner' }]
    }
    if (operation === 'team.app.members') {
      if (!params.pageCursor) {
        return {
          team: { key: 'k-sg', teamRef: 'app-team-sg', name: '森果云', jotmoId: 'senguoyun', currentUserRole: 'owner' },
          totalCount: 2,
          membershipRevision: 1,
          canAddMembers: true,
          hasMore: true,
          nextPageCursor: 'cursor-2',
          items: [{ key: 'm1', userRef: 'u1', displayName: '张三', jotmoId: 'zhangsan', role: 'owner', isMe: true, canRemove: false }],
        }
      }
      return {
        team: { key: 'k-sg', teamRef: 'app-team-sg', name: '森果云', jotmoId: 'senguoyun', currentUserRole: 'owner' },
        totalCount: 2,
        membershipRevision: 1,
        canAddMembers: true,
        hasMore: false,
        items: [{ key: 'm2', userRef: 'u2', displayName: '李四', jotmoId: 'lisi', role: 'member', canRemove: false }],
      }
    }
    throw new Error(operation)
  })
  const ownTeam = { key: 'owner-row', mentionRef: 'm', teamRef: 'participant-ref', name: '森果云', jotmoId: 'senguoyun', revision: 1, isOwner: true, canLeave: false }
  await render(false, [ownTeam], {
    personalMemberCount: 0,
    onTeamMemberCountChange: (key, count) => { counts.push([key, count]) },
  })
  expect(host.querySelector('[data-arkme-group-team-expandable="true"]')?.getAttribute('aria-expanded')).toBe('true')
  expect(document.body.textContent).toContain('张三（我）')
  expect(document.body.textContent).toContain('所有者')
  expect(counts).toEqual([['owner-row', 2]])
  await click('加载更多（已显示 1/2）')
  expect(document.body.textContent).toContain('李四')
  // Secondary public card button still opens TeamPublicCardDialog.
  await click('资料')
  expect(publicCardProps.last?.jotmoId).toBe('senguoyun')
  // User can collapse the auto-expanded row without it snapping back open.
  const expandBtn = host.querySelector<HTMLButtonElement>('[data-arkme-group-team-expandable="true"]')!
  await act(async () => expandBtn.click())
  expect(expandBtn.getAttribute('aria-expanded')).toBe('false')
  expect(host.querySelector('[data-arkme-group-team-members]')).toBeNull()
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
