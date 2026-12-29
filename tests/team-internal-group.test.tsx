// @vitest-environment jsdom
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { TeamInternalGroupDialog } from '../src/client/TeamInternalGroupDialog.js'
import type { ArkmeSourceItem } from '../src/types.js'

const { call } = vi.hoisted(() => ({ call: vi.fn() }))
vi.mock('../src/client/api.js', () => ({ callArkme: call }))

const team = { teamRef: 'sealed-team', jotmoId: 'our_team', name: '即我', currentUserRole: 'owner', createdAtMillis: 1, updatedAtMillis: 1 }
const source: ArkmeSourceItem = { kind: 'group_chat', sourceRef: 'group-ref', displayName: '产品群', activeAtMillis: 1, unreadCount: 0 }
let host: HTMLDivElement, root: Root
const mount = async (element: React.ReactNode) => act(async () => root.render(element))
function button(label: string) {
  const found = [...document.querySelectorAll('button')].find(node => node.textContent === label)
  if (!found) throw new Error(label)
  return found
}
const click = async (label: string) => act(async () => button(label).click())

beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  call.mockReset().mockImplementation(async op => {
    if (op === 'team.app.teams') return [team]
    if (op === 'group.internal.candidates') {
      return {
        chatSessionUid: 'g-1',
        eligible: true,
        groupMemberCount: 3,
        candidates: [{ teamId: '42', name: '即我', jotmoId: 'our_team', groupMemberCount: 3 }],
      }
    }
    if (op === 'group.create') return source
    if (op === 'group.internal.bind') return { action: 'bind', activeMemberCount: 3 }
    if (op === 'group.internal.unbind') return { action: 'unbind', activeMemberCount: 3 }
    return {}
  })
  host = document.createElement('div')
  document.body.append(host)
  root = createRoot(host)
})

afterEach(async () => {
  await act(async () => root.unmount())
  host.remove()
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})

it('creates a real team internal group with isPublic=false and internalTeamRef', async () => {
  const onClose = vi.fn()
  const onCompleted = vi.fn()
  await mount(<TeamInternalGroupDialog accountKey="test:90" target={{ mode: 'create', teamJotmoId: 'our_team' }} onClose={onClose} onCompleted={onCompleted} />)
  expect(document.querySelector<HTMLInputElement>('input')!.value).toBe('即我内部群')
  await click('创建内部群')
  expect(call).toHaveBeenCalledWith(
    'group.create',
    expect.objectContaining({ title: '即我内部群', isPublic: false, internalTeamRef: 'sealed-team', accountScope: 'test:90' }),
    expect.any(AbortSignal),
  )
  expect(onCompleted).toHaveBeenCalledWith(source)
  expect(onClose).toHaveBeenCalledTimes(1)
})

it('loads 100% member candidates and binds normal group to internal team', async () => {
  const onClose = vi.fn()
  const onCompleted = vi.fn()
  await mount(<TeamInternalGroupDialog accountKey="test:90" target={{ mode: 'link', source }} onClose={onClose} onCompleted={onCompleted} />)
  expect(call).toHaveBeenCalledWith('group.internal.candidates', { sourceRef: 'group-ref', accountScope: 'test:90' }, expect.any(AbortSignal))
  await click('确认转为团队内部群')
  expect(call).toHaveBeenCalledWith('group.internal.bind', { sourceRef: 'group-ref', teamId: '42', accountScope: 'test:90' }, expect.any(AbortSignal))
  expect(onCompleted).toHaveBeenCalledTimes(1)
  expect(onClose).toHaveBeenCalledTimes(1)
})

it('shows ineligibility reason and disables submit when members are outside team', async () => {
  call.mockImplementation(async op => op === 'group.internal.candidates'
    ? { chatSessionUid: 'g-1', eligible: false, reason: 'members_not_in_same_team', groupMemberCount: 3, candidates: [] }
    : [])
  await mount(<TeamInternalGroupDialog accountKey="test:90" target={{ mode: 'link', source }} onClose={vi.fn()} />)
  expect(document.body.textContent).toContain('100% 活跃成员属于同一团队')
  expect(button('确认转为团队内部群').disabled).toBe(true)
})

it('unbinds an internal group back to normal and surfaces policy disabled message', async () => {
  call.mockRejectedValueOnce(new Error('internal_group_convert_disabled'))
  await mount(<TeamInternalGroupDialog accountKey="test:90" target={{ mode: 'unbind', source, internalTeamName: '即我' }} onClose={vi.fn()} />)
  await click('确认转为普通群')
  expect(call).toHaveBeenCalledWith('group.internal.unbind', { sourceRef: 'group-ref', accountScope: 'test:90' }, expect.any(AbortSignal))
  expect(document.querySelector('[role="alert"]')?.textContent).toContain('已关闭「允许内部群转为普通群」')
})

it('aborts in-flight candidates request on account switch and keeps Escape working', async () => {
  let resolve!: (value: unknown) => void
  call.mockImplementationOnce(() => new Promise(done => { resolve = done }))
  const close = vi.fn()
  await mount(<TeamInternalGroupDialog accountKey="test:90" target={{ mode: 'link', source }} onClose={close} />)
  const signal = call.mock.calls[0]![2] as AbortSignal
  call.mockResolvedValueOnce({ chatSessionUid: 'g-1', eligible: false, reason: 'members_not_in_same_team', groupMemberCount: 2, candidates: [] })
  await mount(<TeamInternalGroupDialog accountKey="test:91" target={{ mode: 'link', source }} onClose={close} />)
  expect(signal.aborted).toBe(true)
  await act(async () => resolve({ chatSessionUid: 'g-1', eligible: true, groupMemberCount: 2, candidates: [{ teamId: '42', name: '旧账号团队', jotmoId: 'old', groupMemberCount: 2 }] }))
  expect(document.body.textContent).not.toContain('旧账号团队')
  await act(async () => document.activeElement!.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })))
  expect(close).toHaveBeenCalledTimes(1)
})
