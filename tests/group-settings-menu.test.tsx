// @vitest-environment jsdom
import { arkmeConversationMembers } from '../src/client/conversation-members-store.js'
import { act, create as createRenderer, type ReactTestRenderer } from 'react-test-renderer'
// Native MenuSurface portals its material backing; refs must be DOM Nodes.
const create: typeof createRenderer = (element, options) => createRenderer(element, {
  ...options,
  createNodeMock: node => {
    const ref = options?.createNodeMock?.(node)
      ?? (typeof node.type === 'string' ? document.createElement(node.type) : null)
    if (ref instanceof HTMLElement && 'data-menu-backing' in node.props) ref.setAttribute('data-menu-backing', '')
    return ref
  },
})
afterEach(() => { document.querySelectorAll('[data-menu-backing]').forEach(node => node.remove()) })
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { ArkmeGroupActionTarget, ArkmeSourceItem } from '../src/types.js'

const mocks = vi.hoisted(() => ({ callArkme: vi.fn() }))

vi.mock('react-dom', () => ({ createPortal: (node: React.ReactNode) => node }))
vi.mock('../src/client/api.js', async () => { const { memberPageFixture } = await import('./helpers/member-page-fixture.js'); return ({ callArkme: memberPageFixture(mocks.callArkme) }) })

import { ArkmeGroupChatControls } from '../src/client/ArkmeGroupChatControls.js'
import { ArkmeDshMenu } from '../src/client/ArkmeDshMenu.js'
import { arkmeSourceIdentityKey } from '../src/client/source-identity.js'

const source: ArkmeSourceItem = {
  sourceRef: 'group-ref', sourceKey: 'chat:group-1', kind: 'group_chat', displayName: '产品群',
  activeAtMillis: 1, unreadCount: 0,
}

const aiSettings = {
  sourceRef: source.sourceRef,
  groupName: source.displayName,
  enabled: false,
  canManage: true,
  viewerRole: 1,
  activeRuleName: '',
  updatedAtMillis: 1,
  rules: [],
}

function controls(currentSource: ArkmeSourceItem, options: {
  componentKey?: string
  onSourceProjectionUpdated?: (next: ArkmeSourceItem) => void
  onMembershipChanged?: (target: ArkmeGroupActionTarget) => void
  onMessageDndUpdated?: (target: ArkmeGroupActionTarget, result: { messageDnd: boolean; chatNotificationPolicyUpdatedAtMillis: number }) => boolean
  onStatus?: (message: string) => void
  onError?: (message: string) => void
  onExport?: () => void
  onRecallPolicy?: () => void
  exportBusy?: boolean
  exportProcessed?: number
} = {}) {
  return <ArkmeGroupChatControls
    key={options.componentKey ?? arkmeSourceIdentityKey(currentSource)}
    source={currentSource}
    accountScope="test:42"
    overlayHostRef={{ current: {} as HTMLElement }}
    aiPolishSettings={aiSettings}
    onAiPolishSettingsChanged={() => {}}
    onSourceProjectionUpdated={options.onSourceProjectionUpdated ?? (() => {})}
    onMembershipChanged={options.onMembershipChanged ?? (() => {})}
    onMessageDndUpdated={options.onMessageDndUpdated ?? ((_target, result) => result.messageDnd)}
    onMemberOpen={() => {}}
    onMemberContextMenu={() => {}}
    onStatus={options.onStatus}
    onError={options.onError ?? (() => {})}
    onExport={options.onExport}
    {...(options.onRecallPolicy ? { onRecallPolicy: options.onRecallPolicy } : {})}
    {...(options.exportBusy === undefined ? {} : { exportBusy: options.exportBusy })}
    {...(options.exportProcessed === undefined ? {} : { exportProcessed: options.exportProcessed })}
  />
}

describe('group settings menu', () => {
  let renderer: ReactTestRenderer | undefined

  const menuItem = (label: string) => renderer!.root.findAllByProps({ role: 'menuitem' })
    .find(node => node.findAll(child => child.children.includes(label)).length > 0)!
  const openManagement = async () => { await act(async () => { menuItem('群管理').props.onClick() }) }
  const menuIds = () => renderer!.root.findByType(ArkmeDshMenu).props.items.map((item: { id: string }) => item.id)

  beforeEach(() => {
    arkmeConversationMembers.activateAccount('test:42')
    vi.stubGlobal('window', {
      addEventListener: vi.fn(), removeEventListener: vi.fn(), confirm: vi.fn(() => true), setInterval: globalThis.setInterval, clearInterval: globalThis.clearInterval,
    })
    mocks.callArkme.mockReset()
    mocks.callArkme.mockImplementation(async (operation: string) => {
      if (operation === 'group.settings') return {
        target: source, selfRole: 'member', selfStatus: 'active', canRename: false,
        canDissolve: false, canLeave: true, messageDnd: false,
      }
      if (operation === 'source.ai-polish.settings') return aiSettings
      throw new Error(`unexpected ${operation}`)
    })
  })

  afterEach(async () => {
    await act(async () => { renderer?.unmount() })
    renderer = undefined
    arkmeConversationMembers.activateAccount(undefined)
    vi.unstubAllGlobals()
  })

  it('offers own nickname to ordinary active members without group rename permission', async () => {
    await act(async () => { renderer = create(controls(source)) })
    await act(async () => { renderer!.root.findByProps({ 'aria-label': '群聊设置' }).props.onClick() })
    expect(JSON.stringify(renderer!.toJSON())).toContain('修改群昵称')
    expect(JSON.stringify(renderer!.toJSON())).not.toContain('修改群名称')
  })

  it.each([true, false])('uses directory group ownership %s before settings resolves', async viewerIsGroupOwner => {
    const onRecallPolicy = vi.fn()
    mocks.callArkme.mockImplementation(async operation => {
      if (operation === 'group.settings') return new Promise(() => {})
      if (operation === 'source.ai-polish.settings') return aiSettings
      throw new Error(`unexpected ${operation}`)
    })
    await act(async () => { renderer = create(controls({ ...source, viewerIsGroupOwner }, { onRecallPolicy })) })
    await act(async () => { renderer!.root.findByProps({ 'aria-label': '群聊设置' }).props.onClick() })
    expect(menuIds().includes('recall-policy')).toBe(viewerIsGroupOwner)
    expect(mocks.callArkme.mock.calls.some(([operation]) => operation === 'conversation.recall-policy.query')).toBe(false)
    if (viewerIsGroupOwner) {
      await act(async () => { menuItem('撤回规则').props.onClick() })
      expect(onRecallPolicy).toHaveBeenCalledOnce()
    }
  })

  it('hides personal leave and dissolve when viewing a group through team delegation', async () => {
    const delegated = { ...source, sourceRef: 'delegated-group', accessKind: 'team_delegation' as const }
    mocks.callArkme.mockImplementation(async (operation: string) => {
      if (operation === 'group.settings') return {
        target: delegated, selfRole: 'unknown', selfStatus: 'unknown', canRename: false,
        canDissolve: false, canLeave: false, messageDnd: false,
      }
      if (operation === 'source.ai-polish.settings') return aiSettings
      throw new Error(`unexpected ${operation}`)
    })
    await act(async () => { renderer = create(controls(delegated)) })
    await act(async () => { renderer!.root.findByProps({ 'aria-label': '群聊设置' }).props.onClick() })
    expect(menuIds()).not.toContain('leave')
    expect(menuIds()).not.toContain('leave-separator')
    expect(menuIds()).toContain('export')
    expect(mocks.callArkme.mock.calls.some(([operation]) => operation === 'group.leave' || operation === 'group.dissolve')).toBe(false)
  })

  it('keeps personal leave hidden while its capability is loading or unavailable', async () => {
    let reject!: (error: Error) => void
    mocks.callArkme.mockImplementation(async (operation: string) => {
      if (operation === 'group.settings') return await new Promise((_resolve, fail) => { reject = fail })
      if (operation === 'source.ai-polish.settings') return aiSettings
      throw new Error(`unexpected ${operation}`)
    })
    await act(async () => { renderer = create(controls(source)) })
    await act(async () => { renderer!.root.findByProps({ 'aria-label': '群聊设置' }).props.onClick() })
    expect(menuIds()).not.toContain('leave')
    await act(async () => { reject(new Error('settings unavailable')) })
    expect(menuIds()).not.toContain('leave')
    expect(menuIds()).not.toContain('leave-separator')
  })

  it('hides unavailable AI settings for a team-only viewer without reporting a page error or retaining old settings', async () => {
    const delegated = { ...source, accessKind: 'team_delegation' as const }
    const onError = vi.fn()
    const original = mocks.callArkme.getMockImplementation()!
    mocks.callArkme.mockImplementation(async (operation: string, ...args: unknown[]) => {
      if (operation === 'source.ai-polish.settings') throw Object.assign(new Error('需要真人群成员资格'), { body: { code: 'group-ai-polish-membership-required', retryable: false } })
      return await original(operation, ...args)
    })
    await act(async () => { renderer = create(controls(delegated, { onError })) })
    await act(async () => { renderer!.root.findByProps({ 'aria-label': '群聊设置' }).props.onClick() })
    expect(menuIds()).not.toContain('ai-polish')
    expect(onError).not.toHaveBeenCalled()
  })

  it('retains real AI settings for a dual member and keeps real service failures visible', async () => {
    const delegated = { ...source, accessKind: 'team_delegation' as const }
    const onError = vi.fn()
    await act(async () => { renderer = create(controls(delegated, { onError })) })
    await act(async () => { renderer!.root.findByProps({ 'aria-label': '群聊设置' }).props.onClick() })
    expect(menuIds()).toContain('ai-polish')
    expect(onError).not.toHaveBeenCalled()
    await act(async () => { renderer!.root.findByProps({ 'aria-label': '群聊设置' }).props.onClick() })
    const original = mocks.callArkme.getMockImplementation()!
    mocks.callArkme.mockImplementation(async (operation: string, ...args: unknown[]) => {
      if (operation === 'source.ai-polish.settings') throw new Error('service unavailable')
      return await original(operation, ...args)
    })
    await act(async () => { renderer!.root.findByProps({ 'aria-label': '群聊设置' }).props.onClick() })
    expect(menuIds()).toContain('ai-polish')
    expect(onError).toHaveBeenCalledWith('service unavailable')
  })

  it('opens the nickname editor immediately even while group settings are unavailable', async () => {
    const onError = vi.fn()
    let rejectSettings!: (error: Error) => void
    mocks.callArkme.mockImplementation(async (operation: string) => {
      if (operation === 'group.settings') return await new Promise((_resolve, reject) => { rejectSettings = reject })
      if (operation === 'source.ai-polish.settings') return aiSettings
      if (operation === 'group.self-nickname') return { sourceRef: source.sourceRef, memberRef: 'self', nickname: '我的昵称' }
      throw new Error(`unexpected ${operation}`)
    })
    await act(async () => { renderer = create(controls(source, { onError })) })
    await act(async () => { renderer!.root.findByProps({ 'aria-label': '群聊设置' }).props.onClick() })
    const initialIds = menuIds()
    expect(menuItem('修改群昵称').props.disabled).not.toBe(true)
    await act(async () => { rejectSettings(new Error('群设置读取失败')) })
    expect(menuIds()).toEqual(initialIds)
    expect(menuItem('群管理').props.disabled).toBe(true)
    await act(async () => { menuItem('修改群昵称').props.onClick() })
    expect(renderer!.root.findByProps({ 'aria-label': '我在本群聊的昵称' }).props.value).toBe('我的昵称')
    expect(onError).toHaveBeenCalledWith('群设置读取失败')
  })

  it('adds the confirmed membership action and retains known capabilities during a refresh', async () => {
    let resolveSettings!: (value: unknown) => void
    mocks.callArkme.mockImplementation(async (operation: string) => {
      if (operation === 'group.settings') return await new Promise(resolve => { resolveSettings = resolve })
      if (operation === 'source.ai-polish.settings') return aiSettings
      throw new Error(`unexpected ${operation}`)
    })
    await act(async () => { renderer = create(controls(source)) })
    const toggle = () => renderer!.root.findByProps({ 'aria-label': '群聊设置' }).props.onClick()
    await act(async () => { toggle() })
    const initialIds = menuIds()
    expect(menuItem('群管理').props.disabled).toBe(true)
    await act(async () => { resolveSettings({ target: source, selfRole: 'owner', selfStatus: 'active',
      canRename: true, canDissolve: true, canLeave: false, messageDnd: false }) })
    const loadedIds = [...initialIds, 'leave-separator', 'leave']
    expect(menuIds()).toEqual(loadedIds)
    expect(menuItem('群管理').props.disabled).toBe(false)
    await openManagement()
    expect(menuItem('修改群名称').props.disabled).toBe(false)
    expect(menuItem('禁止加入名单').props.disabled).toBe(false)
    expect(menuItem('转为团队内部群').props.disabled).toBe(false)
    await act(async () => { menuItem('返回群聊设置').props.onClick() })
    expect(menuIds()).toEqual(loadedIds)
    await act(async () => { toggle() })
    await act(async () => { toggle() })
    expect(menuItem('群管理').props.disabled).toBe(false)
    expect(menuIds()).toEqual(loadedIds)
    expect(mocks.callArkme.mock.calls.filter(call => call[0] === 'group.settings')).toHaveLength(2)
    await act(async () => { resolveSettings({ target: source, selfRole: 'member', selfStatus: 'active',
      canRename: false, canDissolve: false, canLeave: true, messageDnd: false }) })
    expect(menuItem('群管理').props.disabled).toBe(true)
    expect(menuIds()).toEqual(loadedIds)
  })

  it('opens an internal-group conversion dialog from group management and loads candidates without mutating members', async () => {
    mocks.callArkme.mockImplementation(async operation => operation === 'group.settings'
      ? { target: source, selfRole: 'owner', selfStatus: 'active', canRename: true, canDissolve: true, canLeave: false, messageDnd: false }
      : operation === 'group.internal.candidates'
        ? { chatSessionUid: 'chat-1', eligible: true, groupMemberCount: 2, candidates: [{ teamId: '42', name: '团队', jotmoId: 'team', groupMemberCount: 2 }] }
        : operation === 'group.internal.bind'
          ? { action: 'bind', activeMemberCount: 2, internalTeam: { teamId: '42', name: '团队', jotmoId: 'team' } }
          : operation === 'source.ai-polish.settings' ? aiSettings : { state: 'ready' })
    await act(async () => { renderer = create(controls(source)) })
    await act(async () => { renderer!.root.findByProps({ 'aria-label': '群聊设置' }).props.onClick() })
    await openManagement()
    await act(async () => { menuItem('转为团队内部群').props.onClick() })
    await act(async () => { await Promise.resolve() })
    expect(mocks.callArkme.mock.calls.find(([op]) => op === 'group.internal.candidates')?.[1])
      .toMatchObject({ sourceRef: source.sourceRef, accountScope: 'test:42' })
    expect(JSON.stringify(renderer!.toJSON())).toContain('转为团队内部群')
    expect(JSON.stringify(renderer!.toJSON())).toContain('团队')
    const confirmBtn = renderer!.root.findAllByType('button').find(node => node.children.includes('确认转为团队内部群'))!
    await act(async () => { confirmBtn.props.onClick() })
    await act(async () => { await Promise.resolve() })
    expect(mocks.callArkme.mock.calls.find(([op]) => op === 'group.internal.bind')?.[1])
      .toMatchObject({ sourceRef: source.sourceRef, teamId: '42', accountScope: 'test:42' })
    expect(mocks.callArkme.mock.calls.some(([op]) => ['group.members.add', 'group.members.remove'].includes(op))).toBe(false)
  })

  it('exports the current group from the shared three-dot menu', async () => {
    const onExport = vi.fn()
    await act(async () => { renderer = create(controls(source, { onExport })) })
    await act(async () => { renderer!.root.findByProps({ 'aria-label': '群聊设置' }).props.onClick() })
    const exportButton = renderer!.root.findAllByProps({ role: 'menuitem' })
      .find(button => button.findAll(node => node.children.includes('导出')).length > 0)
    expect(exportButton).toBeDefined()
    await act(async () => { exportButton!.props.onClick() })
    expect(onExport).toHaveBeenCalledOnce()
  })

  it('shows live export progress without allowing a duplicate group export', async () => {
    const onExport = vi.fn()
    await act(async () => { renderer = create(controls(source, { onExport, exportBusy: true, exportProcessed: 238 })) })
    await act(async () => { renderer!.root.findByProps({ 'aria-label': '群聊设置' }).props.onClick() })
    const exportButton = renderer!.root.findAllByProps({ role: 'menuitem' })
      .find(button => button.findAll(node => node.children.includes('正在导出 · 238 条')).length > 0)
    expect(exportButton).toBeDefined()
    expect(exportButton!.props.disabled).toBe(true)
    expect(onExport).not.toHaveBeenCalled()
  })

  it('does not reactivate the current source when settings are read', async () => {
    const onSourceProjectionUpdated = vi.fn()
    await act(async () => { renderer = create(controls(source, { onSourceProjectionUpdated })) })

    const settingsButton = renderer!.root.findByProps({ 'aria-label': '群聊设置' })
    await act(async () => {
      settingsButton.props.onClick()
      await Promise.resolve()
      await Promise.resolve()
    })

    expect(mocks.callArkme.mock.calls.filter(call => call[0] === 'group.settings')).toHaveLength(1)
    expect(onSourceProjectionUpdated).not.toHaveBeenCalled()

    await act(async () => { settingsButton.props.onClick() })
    await act(async () => {
      settingsButton.props.onClick()
      await Promise.resolve()
      await Promise.resolve()
    })

    expect(mocks.callArkme.mock.calls.filter(call => call[0] === 'group.settings')).toHaveLength(2)
    expect(onSourceProjectionUpdated).not.toHaveBeenCalled()
  })

  it('silently refreshes existing members without adding a loading row or changing the heading', async () => {
    const result = { source, items: [{ memberRef: 'member-a', displayName: '已有成员', role: 'member', status: 'active',
      isSelf: false, isOwner: false, joinedAtMillis: 1, recordCount: 7, mentionCount: 0 }], total: 1, activeCount: 1 }
    mocks.callArkme.mockImplementation(async (operation: string) => {
      if (operation === 'source.members') return result
      if (operation === 'source.ai-polish.settings') return aiSettings
      throw new Error(`unexpected ${operation}`)
    })
    await act(async () => { renderer = create(controls(source)) })
    await act(async () => { renderer!.root.findByProps({ 'aria-label': '查看群成员' }).props.onClick() })
    const heading = renderer!.root.findByType('h3').children.join('')
    let finish!: (value: unknown) => void
    mocks.callArkme.mockImplementationOnce(async () => await new Promise(resolve => { finish = resolve }))
    let pending!: Promise<void>
    await act(async () => { pending = arkmeConversationMembers.ensure('test:42', source, true) })
    expect(arkmeConversationMembers.get('test:42', source).refreshing).toBe(true)
    expect(renderer!.root.findByType('h3').children.join('')).toBe(heading)
    const visible = JSON.stringify(renderer!.toJSON())
    expect(visible).toContain('已有成员')
    expect(visible).toContain('7条快记')
    expect(visible).not.toMatch(/更新中|正在更新|正在读取资料|正在读取群成员/)
    await act(async () => { finish(result); await pending })
  })

  it('does not show the previous group while current group members are loading', async () => {
    const nextSource: ArkmeSourceItem = {
      ...source, sourceRef: 'group-ref-2', sourceKey: 'chat:group-2', displayName: '研发群',
    }
    const currentGroupMembers = new Promise(() => undefined)
    mocks.callArkme.mockImplementation(async (operation: string, params?: Record<string, unknown>) => {
      if (operation === 'source.members' && params?.sourceRef === source.sourceRef) return {
        source,
        items: [{
          memberRef: 'member-a', displayName: '产品群成员', role: 'member', status: 'active',
          isSelf: false, isOwner: false, joinedAtMillis: 1, recordCount: 0, mentionCount: 0,
        }],
        total: 1,
        activeCount: 1,
      }
      if (operation === 'source.members' && params?.sourceRef === nextSource.sourceRef) {
        return await currentGroupMembers
      }
      if (operation === 'source.ai-polish.settings') return aiSettings
      throw new Error(`unexpected ${operation}`)
    })
    await act(async () => {
      renderer = create(controls(source, { componentKey: 'persistent-group-controls' }))
    })

    await act(async () => {
      renderer!.root.findByProps({ 'aria-label': '查看群成员' }).props.onClick()
      await Promise.resolve()
      await Promise.resolve()
    })
    expect(JSON.stringify(renderer!.toJSON())).toContain('产品群成员')

    const drawerScrim = renderer!.root.find(node =>
      node.props['aria-hidden'] === true && typeof node.props.onPointerDown === 'function')
    await act(async () => {
      drawerScrim.props.onPointerDown({ preventDefault: vi.fn() })
      renderer!.update(controls(nextSource, { componentKey: 'persistent-group-controls' }))
      await Promise.resolve()
    })
    await act(async () => {
      renderer!.root.findByProps({ 'aria-label': '查看群成员' }).props.onClick()
      await Promise.resolve()
    })

    const rendered = JSON.stringify(renderer!.toJSON())
    expect(rendered).toContain('正在读取群成员')
    expect(rendered).not.toContain('产品群成员')
  })

  it('ignores the previous group member response after switching groups', async () => {
    const nextSource: ArkmeSourceItem = {
      ...source, sourceRef: 'group-ref-2', sourceKey: 'chat:group-2', displayName: '研发群',
    }
    let previousMembersSignal: AbortSignal | undefined
    let resolvePreviousMembers: ((value: unknown) => void) | undefined
    mocks.callArkme.mockImplementation(async (
      operation: string,
      params?: Record<string, unknown>,
      signal?: AbortSignal,
    ) => {
      if (operation === 'source.members' && params?.sourceRef === source.sourceRef) {
        previousMembersSignal = signal
        return await new Promise(resolve => { resolvePreviousMembers = resolve })
      }
      if (operation === 'source.members' && params?.sourceRef === nextSource.sourceRef) return {
        source: nextSource,
        items: [{
          memberRef: 'member-b', displayName: '研发群成员', role: 'member', status: 'active',
          isSelf: false, isOwner: false, joinedAtMillis: 1, recordCount: 0, mentionCount: 0,
        }],
        total: 1,
        activeCount: 1,
      }
      if (operation === 'source.ai-polish.settings') return aiSettings
      throw new Error(`unexpected ${operation}`)
    })
    await act(async () => {
      renderer = create(controls(source, { componentKey: 'persistent-group-controls' }))
    })

    await act(async () => {
      renderer!.root.findByProps({ 'aria-label': '查看群成员' }).props.onClick()
      await Promise.resolve()
    })
    await act(async () => {
      renderer!.update(controls(nextSource, { componentKey: 'persistent-group-controls' }))
      await Promise.resolve()
      await Promise.resolve()
    })

    expect(previousMembersSignal?.aborted).toBe(true)
    expect(JSON.stringify(renderer!.toJSON())).toContain('研发群成员')

    await act(async () => {
      resolvePreviousMembers?.({
        source,
        items: [{
          memberRef: 'member-a', displayName: '产品群成员', role: 'member', status: 'active',
          isSelf: false, isOwner: false, joinedAtMillis: 1, recordCount: 0, mentionCount: 0,
        }],
        total: 1,
        activeCount: 1,
      })
      await Promise.resolve()
      await Promise.resolve()
    })

    const rendered = JSON.stringify(renderer!.toJSON())
    expect(rendered).toContain('研发群成员')
    expect(rendered).not.toContain('产品群成员')
  })

  it('keeps the menu open when the same group rotates its source ref', async () => {
    const rotatedSource: ArkmeSourceItem = { ...source, sourceRef: 'group-ref-rotated' }
    let initialSettingsSignal: AbortSignal | undefined
    let resolveInitialSettings: ((value: unknown) => void) | undefined
    mocks.callArkme.mockImplementation(async (
      operation: string,
      params?: Record<string, unknown>,
      signal?: AbortSignal,
    ) => {
      if (operation === 'group.settings' && params?.sourceRef === source.sourceRef) {
        initialSettingsSignal = signal
        return await new Promise(resolve => { resolveInitialSettings = resolve })
      }
      if (operation === 'group.settings') return {
        target: rotatedSource,
        selfRole: 'member', selfStatus: 'active', canRename: false,
        canDissolve: false, canLeave: true, messageDnd: true,
      }
      if (operation === 'source.ai-polish.settings') return {
        ...aiSettings,
        sourceRef: String(params?.sourceRef ?? ''),
      }
      throw new Error(`unexpected ${operation}`)
    })
    await act(async () => { renderer = create(controls(source)) })

    await act(async () => {
      renderer!.root.findByProps({ 'aria-label': '群聊设置' }).props.onClick()
      await Promise.resolve()
      await Promise.resolve()
    })
    expect(renderer!.root.findByProps({ role: 'menu' })).toBeDefined()

    await act(async () => {
      renderer!.update(controls(rotatedSource))
      await Promise.resolve()
      await Promise.resolve()
    })

    expect(renderer!.root.findByProps({ role: 'menu' })).toBeDefined()
    expect(mocks.callArkme).toHaveBeenCalledWith('group.settings', {
      sourceRef: rotatedSource.sourceRef,
    }, expect.any(AbortSignal))
    expect(initialSettingsSignal?.aborted).toBe(true)

    await act(async () => {
      resolveInitialSettings?.({
        target: source,
        selfRole: 'member', selfStatus: 'active', canRename: false,
        canDissolve: false, canLeave: true, messageDnd: false,
      })
      await Promise.resolve()
      await Promise.resolve()
    })
    expect(renderer!.root.findByProps({ 'aria-label': '消息免打扰' }).props['aria-checked']).toBe(true)
  })

  it('does not retain an old action capability while the same group refreshes its source ref', async () => {
    const rotatedSource: ArkmeSourceItem = { ...source, sourceRef: 'group-ref-rotated' }
    mocks.callArkme.mockImplementation(async (operation: string, params?: Record<string, unknown>) => {
      if (operation === 'group.settings' && params?.sourceRef === source.sourceRef) return {
        target: source,
        selfRole: 'owner', selfStatus: 'active', canRename: true,
        canDissolve: true, canLeave: false, messageDnd: false,
      }
      if (operation === 'group.settings' && params?.sourceRef === rotatedSource.sourceRef) {
        return await new Promise(() => undefined)
      }
      if (operation === 'source.ai-polish.settings') return {
        ...aiSettings,
        sourceRef: String(params?.sourceRef ?? ''),
      }
      throw new Error(`unexpected ${operation}`)
    })
    await act(async () => { renderer = create(controls(source)) })
    await act(async () => {
      renderer!.root.findByProps({ 'aria-label': '群聊设置' }).props.onClick()
      await Promise.resolve()
      await Promise.resolve()
    })
    expect(renderer!.root.findAllByProps({ role: 'menuitem' }).some(node =>
      node.findAll(child => child.children.includes('群管理')).length > 0 && node.props.disabled === false)).toBe(true)

    await act(async () => {
      renderer!.update(controls(rotatedSource))
      await Promise.resolve()
    })

    expect(renderer!.root.findAllByProps({ role: 'menuitem' }).some(node =>
      node.findAll(child => child.children.includes('修改群名称')).length > 0)).toBe(false)
    const membershipButton = renderer!.root.findAllByProps({ role: 'menuitem' }).find(node =>
      node.findAll(child => child.children.includes('退出群聊')).length > 0)
    expect(membershipButton).toBeUndefined()
  })

  it('lets only the owner inspect and lift future join restrictions', async () => {
    const onStatus = vi.fn()
    mocks.callArkme.mockImplementation(async (operation: string) => {
      if (operation === 'group.settings') return {
        target: source, selfRole: 'owner', selfStatus: 'active', canRename: true,
        canDissolve: true, canLeave: false, messageDnd: false,
      }
      if (operation === 'source.ai-polish.settings') return aiSettings
      if (operation === 'group.join-restrictions') return {
        sourceRef: source.sourceRef,
        items: [{ memberRef: 'member-ref-1', displayName: '小林', restrictedAtMillis: 123 }],
      }
      if (operation === 'group.join-restriction.set') return {
        sourceRef: source.sourceRef, memberRef: 'member-ref-1', restricted: false,
      }
      throw new Error(`unexpected ${operation}`)
    })
    await act(async () => { renderer = create(controls(source, { onStatus })) })
    await act(async () => {
      renderer!.root.findByProps({ 'aria-label': '群聊设置' }).props.onClick()
      await Promise.resolve()
      await Promise.resolve()
    })
    await openManagement()
    const entry = renderer!.root.findAllByProps({ role: 'menuitem' }).find(node =>
      node.findAll(child => child.children.includes('禁止加入名单')).length > 0)!
    await act(async () => {
      entry.props.onClick()
      await Promise.resolve()
      await Promise.resolve()
    })
    const panel = renderer!.root.findByProps({ 'aria-labelledby': 'arkme-group-join-restrictions-title' })
    expect(panel.props['aria-modal']).toBe('true')
    expect(JSON.stringify(renderer!.toJSON())).toContain('小林')
    expect(JSON.stringify(renderer!.toJSON())).toContain('邀请、添加或入群审批')
    const lift = renderer!.root.findAllByType('button').find(node => node.children.includes('解除限制'))!
    expect(lift.props.style).toMatchObject({ height: 34, minWidth: 82 })
    await act(async () => {
      lift.props.onClick()
      await Promise.resolve()
    })
    expect(mocks.callArkme.mock.calls.filter(call => call[0] === 'group.join-restriction.set')).toHaveLength(0)
    expect(window.confirm).not.toHaveBeenCalled()
    const confirmation = renderer!.root.findByProps({ 'data-arkme-confirm-dialog': 'true' })
    expect(JSON.stringify(renderer!.toJSON())).toContain('不会自动加入群聊')
    const confirm = confirmation.findAllByType('button').find(node => node.children.includes('解除限制'))!
    await act(async () => {
      confirm.props.onClick()
      await Promise.resolve()
      await Promise.resolve()
    })
    expect(mocks.callArkme).toHaveBeenCalledWith('group.join-restriction.set', {
      sourceRef: source.sourceRef, memberRef: 'member-ref-1', restricted: false,
    }, expect.any(AbortSignal))
    expect(onStatus).toHaveBeenCalledWith('已解除对 小林 的加入限制')
    expect(JSON.stringify(renderer!.toJSON())).not.toContain('小林')
  })

  it('keeps list loading failures separate from mutations and retries the failed page', async () => {
    let listAttempts = 0
    mocks.callArkme.mockImplementation(async (operation: string) => {
      if (operation === 'group.settings') return {
        target: source, selfRole: 'owner', selfStatus: 'active', canRename: true,
        canDissolve: true, canLeave: false, messageDnd: false,
      }
      if (operation === 'source.ai-polish.settings') return aiSettings
      if (operation === 'group.join-restrictions') {
        listAttempts += 1
        if (listAttempts === 1) throw new Error('网络异常')
        return { sourceRef: source.sourceRef, items: [] }
      }
      throw new Error(`unexpected ${operation}`)
    })
    await act(async () => { renderer = create(controls(source)) })
    await act(async () => {
      renderer!.root.findByProps({ 'aria-label': '群聊设置' }).props.onClick()
      await Promise.resolve()
      await Promise.resolve()
    })
    await openManagement()
    const entry = renderer!.root.findAllByProps({ role: 'menuitem' }).find(node =>
      node.findAll(child => child.children.includes('禁止加入名单')).length > 0)!
    await act(async () => {
      entry.props.onClick()
      await Promise.resolve()
      await Promise.resolve()
    })
    expect(JSON.stringify(renderer!.toJSON())).toContain('网络异常')
    await act(async () => {
      renderer!.root.findAllByType('button').find(node => node.children.includes('重试'))!.props.onClick()
      await Promise.resolve()
      await Promise.resolve()
    })
    expect(listAttempts).toBe(2)
    expect(JSON.stringify(renderer!.toJSON())).toContain('暂无被限制的用户')
  })

  it('uses the current source mute projection while settings are still loading', async () => {
    const mutedSource: ArkmeSourceItem = { ...source, isMuted: true }
    mocks.callArkme.mockImplementation(async (operation: string) => {
      if (operation === 'group.settings') return await new Promise(() => undefined)
      if (operation === 'source.ai-polish.settings') return aiSettings
      throw new Error(`unexpected ${operation}`)
    })
    await act(async () => { renderer = create(controls(mutedSource)) })

    await act(async () => {
      renderer!.root.findByProps({ 'aria-label': '群聊设置' }).props.onClick()
      await Promise.resolve()
    })

    expect(renderer!.root.findByProps({ 'aria-label': '消息免打扰' }).props['aria-checked']).toBe(true)
  })

  it('uses the settings action target locally for rename without reactivating it on read', async () => {
    const onSourceProjectionUpdated = vi.fn()
    mocks.callArkme.mockImplementation(async (operation: string) => {
      if (operation === 'group.settings') return {
        target: { ...source, sourceRef: 'group-renamed-ref', displayName: '服务端最新群名' },
        selfRole: 'owner', selfStatus: 'active', canRename: true,
        canDissolve: true, canLeave: false, messageDnd: false,
      }
      if (operation === 'source.ai-polish.settings') return aiSettings
      if (operation === 'group.rename') return { source: { ...source, displayName: '服务端最新群名' } }
      throw new Error(`unexpected ${operation}`)
    })
    await act(async () => { renderer = create(controls(source, { onSourceProjectionUpdated })) })

    await act(async () => {
      renderer!.root.findByProps({ 'aria-label': '群聊设置' }).props.onClick()
      await Promise.resolve()
      await Promise.resolve()
    })
    await openManagement()
    const renameEntry = renderer!.root.findAllByProps({ role: 'menuitem' }).find(node =>
      node.findAll(child => child.children.includes('修改群名称')).length > 0)
    expect(renameEntry).toBeDefined()
    await act(async () => { renameEntry!.props.onClick() })

    expect(renderer!.root.findByProps({ 'aria-label': '群聊名称' }).props.value).toBe('服务端最新群名')
    const save = renderer!.root.findAllByType('button').find(node => node.children.includes('保存'))
    expect(save).toBeDefined()
    await act(async () => {
      save!.props.onClick()
      await Promise.resolve()
      await Promise.resolve()
    })

    expect(mocks.callArkme).toHaveBeenCalledWith('group.rename', {
      sourceRef: 'group-renamed-ref',
      title: '服务端最新群名',
    }, expect.any(AbortSignal))
    expect(onSourceProjectionUpdated).toHaveBeenCalledOnce()
    expect(onSourceProjectionUpdated).toHaveBeenCalledWith({ ...source, displayName: '服务端最新群名' })
  })

  it('does not reuse one group settings snapshot after switching groups', async () => {
    const nextSource: ArkmeSourceItem = {
      ...source,
      sourceRef: 'group-ref-2',
      sourceKey: 'chat:group-2',
      displayName: '研发群',
    }
    mocks.callArkme.mockImplementation(async (operation: string, params?: Record<string, unknown>) => {
      if (operation === 'group.settings' && params?.sourceRef === source.sourceRef) return {
        target: { ...source, displayName: '产品群（最新）' },
        selfRole: 'owner', selfStatus: 'active', canRename: true,
        canDissolve: true, canLeave: false, messageDnd: true,
      }
      if (operation === 'group.settings' && params?.sourceRef === nextSource.sourceRef) {
        return await new Promise(() => undefined)
      }
      if (operation === 'source.ai-polish.settings') return {
        ...aiSettings,
        sourceRef: String(params?.sourceRef ?? ''),
      }
      throw new Error(`unexpected ${operation}`)
    })
    await act(async () => { renderer = create(controls(source)) })

    await act(async () => {
      renderer!.root.findByProps({ 'aria-label': '群聊设置' }).props.onClick()
      await Promise.resolve()
      await Promise.resolve()
    })
    expect(renderer!.root.findAllByProps({ role: 'menuitem' }).some(node =>
      node.findAll(child => child.children.includes('群管理')).length > 0 && node.props.disabled === false)).toBe(true)
    expect(renderer!.root.findByProps({ 'aria-label': '消息免打扰' }).props['aria-checked']).toBe(true)

    await act(async () => {
      renderer!.update(controls(nextSource))
      await Promise.resolve()
    })
    await act(async () => {
      renderer!.root.findByProps({ 'aria-label': '群聊设置' }).props.onClick()
      await Promise.resolve()
    })

    expect(renderer!.root.findAllByProps({ role: 'menuitem' }).some(node =>
      node.findAll(child => child.children.includes('修改群名称')).length > 0)).toBe(false)
    expect(renderer!.root.findByProps({ 'aria-label': '消息免打扰' }).props['aria-checked']).toBe(false)
    const leaveButton = renderer!.root.findAllByProps({ role: 'menuitem' }).find(node =>
      node.findAll(child => child.children.includes('退出群聊')).length > 0)
    expect(leaveButton).toBeUndefined()
  })

  it('updates an open notification switch when the source carries newer policy evidence', async () => {
    await act(async () => { renderer = create(controls({ ...source, isMuted: false, chatNotificationPolicyUpdatedAtMillis: 1000 })) })
    await act(async () => {
      renderer!.root.findByProps({ 'aria-label': '群聊设置' }).props.onClick()
      await Promise.resolve()
    })
    await act(async () => {
      renderer!.update(controls({ ...source, isMuted: true, chatNotificationPolicyUpdatedAtMillis: 2000 }))
      await Promise.resolve()
    })
    expect(renderer!.root.findByProps({ 'aria-label': '消息免打扰' }).props['aria-checked']).toBe(true)
  })

  it('keeps a successful notification result when an earlier settings read arrives late', async () => {
    let resolveSettings!: (value: unknown) => void
    const settings = new Promise(resolve => { resolveSettings = resolve })
    mocks.callArkme.mockImplementation(async (operation: string) => {
      if (operation === 'group.settings') return await settings
      if (operation === 'source.ai-polish.settings') return aiSettings
      if (operation === 'group.notification.set') return { messageDnd: true, chatNotificationPolicyUpdatedAtMillis: 2000 }
      throw new Error(`unexpected ${operation}`)
    })
    await act(async () => { renderer = create(controls({ ...source, isMuted: false, chatNotificationPolicyUpdatedAtMillis: 1000 })) })
    await act(async () => {
      renderer!.root.findByProps({ 'aria-label': '群聊设置' }).props.onClick()
      await Promise.resolve()
    })
    await act(async () => {
      renderer!.root.findByProps({ 'aria-label': '消息免打扰' }).props.onClick({ stopPropagation: vi.fn() })
      await Promise.resolve()
    })
    expect(renderer!.root.findByProps({ 'aria-label': '消息免打扰' }).props['aria-checked']).toBe(true)
    await act(async () => {
      resolveSettings({ target: source, selfRole: 'member', selfStatus: 'active', canRename: false,
        canDissolve: false, canLeave: true, messageDnd: false, chatNotificationPolicyUpdatedAtMillis: 1000 })
      await settings
    })
    expect(renderer!.root.findByProps({ 'aria-label': '消息免打扰' }).props['aria-checked']).toBe(true)
  })

  it('keeps newer source evidence when the local notification write fails', async () => {
    let rejectWrite!: (reason: Error) => void
    const write = new Promise((_resolve, reject) => { rejectWrite = reject })
    const baseCall = mocks.callArkme.getMockImplementation()!
    mocks.callArkme.mockImplementation(async (operation: string) => operation === 'group.notification.set'
      ? await write : await baseCall(operation))
    await act(async () => { renderer = create(controls({ ...source, isMuted: false, chatNotificationPolicyUpdatedAtMillis: 1000 })) })
    await act(async () => {
      renderer!.root.findByProps({ 'aria-label': '群聊设置' }).props.onClick()
      await Promise.resolve()
    })
    await act(async () => {
      renderer!.root.findByProps({ 'aria-label': '消息免打扰' }).props.onClick({ stopPropagation: vi.fn() })
      await Promise.resolve()
    })
    await act(async () => {
      renderer!.update(controls({ ...source, isMuted: true, chatNotificationPolicyUpdatedAtMillis: 2000 }))
      await Promise.resolve()
    })
    await act(async () => { rejectWrite(new Error('设置失败')); await write.catch(() => undefined) })
    expect(renderer!.root.findByProps({ 'aria-label': '消息免打扰' }).props['aria-checked']).toBe(true)
  })

  it('publishes only the message DND field after the mutation succeeds', async () => {
    const onSourceProjectionUpdated = vi.fn()
    const onMessageDndUpdated = vi.fn((_target, result) => result.messageDnd)
    const visibleSource = {
      ...source, latestPreview: '当前消息摘要', latestSequence: 9, avatarRef: 'group-avatar-ref',
    }
    const settingsSource: ArkmeSourceItem = {
      sourceRef: 'group-settings-ref', sourceKey: source.sourceKey, kind: 'group_chat',
      displayName: source.displayName, activeAtMillis: source.activeAtMillis, unreadCount: source.unreadCount,
    }
    mocks.callArkme.mockImplementation(async (operation: string) => {
      if (operation === 'group.settings') return {
        target: settingsSource, selfRole: 'member', selfStatus: 'active', canRename: false,
        canDissolve: false, canLeave: true, messageDnd: false,
      }
      if (operation === 'source.ai-polish.settings') return aiSettings
      if (operation === 'group.notification.set') return { messageDnd: true, chatNotificationPolicyUpdatedAtMillis: 2000 }
      throw new Error(`unexpected ${operation}`)
    })
    await act(async () => {
      renderer = create(controls(visibleSource, { onSourceProjectionUpdated, onMessageDndUpdated }))
    })

    await act(async () => {
      renderer!.root.findByProps({ 'aria-label': '群聊设置' }).props.onClick()
      await Promise.resolve()
      await Promise.resolve()
    })
    expect(onSourceProjectionUpdated).not.toHaveBeenCalled()

    await act(async () => {
      renderer!.root.findByProps({ 'aria-label': '消息免打扰' }).props.onClick({ stopPropagation: vi.fn() })
      await Promise.resolve()
      await Promise.resolve()
    })

    expect(mocks.callArkme).toHaveBeenCalledWith('group.notification.set', {
      sourceRef: settingsSource.sourceRef,
      enabled: true,
    }, expect.any(AbortSignal))
    expect(onSourceProjectionUpdated).not.toHaveBeenCalled()
    expect(onMessageDndUpdated).toHaveBeenCalledOnce()
    expect(onMessageDndUpdated).toHaveBeenCalledWith({
      sourceRef: settingsSource.sourceRef,
      sourceKey: settingsSource.sourceKey,
      kind: settingsSource.kind,
      displayName: settingsSource.displayName,
    }, { messageDnd: true, chatNotificationPolicyUpdatedAtMillis: 2000 })
  })

  it('restores the switch and does not publish when a mutation fails', async () => {
    const onError = vi.fn()
    const onSourceProjectionUpdated = vi.fn()
    const onMessageDndUpdated = vi.fn((_target, result) => result.messageDnd)
    mocks.callArkme.mockImplementation(async (operation: string) => {
      if (operation === 'group.settings') return {
        target: source, selfRole: 'member', selfStatus: 'active', canRename: false,
        canDissolve: false, canLeave: true, messageDnd: false,
      }
      if (operation === 'source.ai-polish.settings') return aiSettings
      if (operation === 'group.notification.set') throw new Error('免打扰设置失败')
      throw new Error(`unexpected ${operation}`)
    })
    await act(async () => {
      renderer = create(controls(source, { onSourceProjectionUpdated, onMessageDndUpdated, onError }))
    })
    await act(async () => {
      renderer!.root.findByProps({ 'aria-label': '群聊设置' }).props.onClick()
      await Promise.resolve()
      await Promise.resolve()
    })

    await act(async () => {
      renderer!.root.findByProps({ 'aria-label': '消息免打扰' }).props.onClick({ stopPropagation: vi.fn() })
      await Promise.resolve()
      await Promise.resolve()
    })

    expect(renderer!.root.findByProps({ 'aria-label': '消息免打扰' }).props['aria-checked']).toBe(false)
    expect(onSourceProjectionUpdated).not.toHaveBeenCalled()
    expect(onMessageDndUpdated).not.toHaveBeenCalled()
    expect(onError).toHaveBeenCalledWith('免打扰设置失败')
  })

  it('does not surface a stale mutation error after switching groups', async () => {
    const onError = vi.fn()
    const nextSource: ArkmeSourceItem = {
      ...source, sourceRef: 'group-ref-2', sourceKey: 'chat:group-2', displayName: '研发群',
    }
    let rejectNotification: ((reason: Error) => void) | undefined
    const notificationResult = new Promise<never>((_resolve, reject) => { rejectNotification = reject })
    mocks.callArkme.mockImplementation(async (operation: string, params?: Record<string, unknown>) => {
      if (operation === 'group.settings') return {
        target: params?.sourceRef === nextSource.sourceRef ? nextSource : source,
        selfRole: 'member', selfStatus: 'active', canRename: false,
        canDissolve: false, canLeave: true, messageDnd: false,
      }
      if (operation === 'source.ai-polish.settings') return aiSettings
      if (operation === 'group.notification.set') return await notificationResult
      throw new Error(`unexpected ${operation}`)
    })
    await act(async () => { renderer = create(controls(source, { onError })) })
    await act(async () => {
      renderer!.root.findByProps({ 'aria-label': '群聊设置' }).props.onClick()
      await Promise.resolve()
      await Promise.resolve()
    })
    await act(async () => {
      renderer!.root.findByProps({ 'aria-label': '消息免打扰' }).props.onClick({ stopPropagation: vi.fn() })
      await Promise.resolve()
    })

    await act(async () => {
      renderer!.update(controls(nextSource, { onError }))
      await Promise.resolve()
    })
    await act(async () => {
      rejectNotification?.(new Error('旧群免打扰设置失败'))
      await notificationResult.catch(() => undefined)
      await Promise.resolve()
    })

    expect(onError).not.toHaveBeenCalled()
  })

  it('uses the settings capability for leave after the read resolves', async () => {
    const settingsSource = { ...source, sourceRef: 'group-leave-ref' }
    const onMembershipChanged = vi.fn()
    mocks.callArkme.mockImplementation(async (operation: string) => {
      if (operation === 'group.settings') return {
        target: settingsSource, selfRole: 'member', selfStatus: 'active', canRename: false,
        canDissolve: false, canLeave: true, messageDnd: false,
      }
      if (operation === 'source.ai-polish.settings') return aiSettings
      if (operation === 'group.leave') return { status: 'ok' }
      throw new Error(`unexpected ${operation}`)
    })
    await act(async () => { renderer = create(controls(source, { onMembershipChanged })) })

    await act(async () => {
      renderer!.root.findByProps({ 'aria-label': '群聊设置' }).props.onClick()
      await Promise.resolve()
      await Promise.resolve()
    })
    const leaveButton = renderer!.root.findAllByProps({ role: 'menuitem' }).find(node =>
      node.findAll(child => child.children.includes('退出群聊')).length > 0)
    expect(leaveButton).toBeDefined()
    await act(async () => {
      leaveButton!.props.onClick()
      await Promise.resolve()
    })
    expect(mocks.callArkme.mock.calls.filter(call => call[0] === 'group.leave')).toHaveLength(0)
    const leaveDialog = renderer!.root.findByProps({ 'data-arkme-confirm-dialog': 'true' })
    const confirmLeave = leaveDialog.findAllByType('button').find(node => node.children.includes('确认退出'))!
    await act(async () => {
      confirmLeave.props.onClick()
      await Promise.resolve()
      await Promise.resolve()
    })

    expect(mocks.callArkme).toHaveBeenCalledWith('group.leave', {
      sourceRef: settingsSource.sourceRef,
    }, expect.any(AbortSignal))
    expect(onMembershipChanged).toHaveBeenCalledOnce()
    expect(onMembershipChanged).toHaveBeenCalledWith({
      sourceRef: settingsSource.sourceRef,
      sourceKey: settingsSource.sourceKey,
      kind: settingsSource.kind,
      displayName: settingsSource.displayName,
    })
  })

  it('uses the settings capability for dissolve when the current member is the owner', async () => {
    const settingsSource = { ...source, sourceRef: 'group-dissolve-ref' }
    const onMembershipChanged = vi.fn()
    mocks.callArkme.mockImplementation(async (operation: string) => {
      if (operation === 'group.settings') return {
        target: settingsSource, selfRole: 'owner', selfStatus: 'active', canRename: true,
        canDissolve: true, canLeave: false, messageDnd: false,
      }
      if (operation === 'source.ai-polish.settings') return aiSettings
      if (operation === 'group.dissolve') return { status: 'ok' }
      throw new Error(`unexpected ${operation}`)
    })
    await act(async () => { renderer = create(controls(source, { onMembershipChanged })) })

    await act(async () => {
      renderer!.root.findByProps({ 'aria-label': '群聊设置' }).props.onClick()
      await Promise.resolve()
      await Promise.resolve()
    })
    const dissolveButton = renderer!.root.findAllByProps({ role: 'menuitem' }).find(node =>
      node.findAll(child => child.children.includes('解散群聊')).length > 0)
    expect(dissolveButton).toBeDefined()
    await act(async () => {
      dissolveButton!.props.onClick()
      await Promise.resolve()
    })
    expect(mocks.callArkme.mock.calls.filter(call => call[0] === 'group.dissolve')).toHaveLength(0)
    const dissolveDialog = renderer!.root.findByProps({ 'data-arkme-confirm-dialog': 'true' })
    expect(dissolveDialog.findAll(node => node.children.includes('解散后将移出群内全部活跃成员及协作团队，且无法恢复，确定解散吗？')).length).toBeGreaterThan(0)
    const confirmDissolve = dissolveDialog.findAllByType('button').find(node => node.children.includes('确认解散'))!
    await act(async () => {
      confirmDissolve.props.onClick()
      await Promise.resolve()
      await Promise.resolve()
    })

    expect(mocks.callArkme).toHaveBeenCalledWith('group.dissolve', {
      sourceRef: settingsSource.sourceRef,
    }, expect.any(AbortSignal))
    expect(renderer!.root.findAllByProps({ 'data-arkme-confirm-dialog': 'true' })).toHaveLength(0)
    expect(onMembershipChanged).toHaveBeenCalledOnce()
    expect(onMembershipChanged).toHaveBeenCalledWith({
      sourceRef: settingsSource.sourceRef,
      sourceKey: settingsSource.sourceKey,
      kind: settingsSource.kind,
      displayName: settingsSource.displayName,
    })
  })

  it('shows server conflict message inside the dissolve dialog when dissolve fails', async () => {
    const settingsSource = { ...source, sourceRef: 'group-dissolve-conflict-ref' }
    const onMembershipChanged = vi.fn()
    const onError = vi.fn()
    const conflictMessage = '当前群聊状态已变更，请刷新后重试'
    mocks.callArkme.mockImplementation(async (operation: string) => {
      if (operation === 'group.settings') return {
        target: settingsSource, selfRole: 'owner', selfStatus: 'active', canRename: true,
        canDissolve: true, canLeave: false, messageDnd: false,
      }
      if (operation === 'source.ai-polish.settings') return aiSettings
      if (operation === 'group.dissolve') throw new Error(conflictMessage)
      throw new Error(`unexpected ${operation}`)
    })
    await act(async () => { renderer = create(controls(source, { onMembershipChanged, onError })) })

    await act(async () => {
      renderer!.root.findByProps({ 'aria-label': '群聊设置' }).props.onClick()
      await Promise.resolve()
      await Promise.resolve()
    })
    const dissolveButton = renderer!.root.findAllByProps({ role: 'menuitem' }).find(node =>
      node.findAll(child => child.children.includes('解散群聊')).length > 0)!
    await act(async () => {
      dissolveButton.props.onClick()
      await Promise.resolve()
    })
    const dissolveDialog = renderer!.root.findByProps({ 'data-arkme-confirm-dialog': 'true' })
    const confirmDissolve = dissolveDialog.findAllByType('button').find(node => node.children.includes('确认解散'))!
    await act(async () => {
      confirmDissolve.props.onClick()
      await Promise.resolve()
      await Promise.resolve()
    })

    const remainingDialogs = renderer!.root.findAllByProps({ 'data-arkme-confirm-dialog': 'true' })
    expect(remainingDialogs).toHaveLength(1)
    expect(remainingDialogs[0]!.findByProps({ role: 'alert' }).children).toContain(conflictMessage)
    expect(onError).toHaveBeenCalledWith(conflictMessage)
    expect(onMembershipChanged).not.toHaveBeenCalled()
  })

  it('keeps the current group and menu when the settings read fails', async () => {
    const onError = vi.fn()
    const onSourceProjectionUpdated = vi.fn()
    mocks.callArkme.mockImplementation(async (operation: string) => {
      if (operation === 'group.settings') throw new Error('群设置读取失败')
      if (operation === 'source.ai-polish.settings') return aiSettings
      throw new Error(`unexpected ${operation}`)
    })
    await act(async () => {
      renderer = create(controls(source, { onSourceProjectionUpdated, onError }))
    })

    await act(async () => {
      renderer!.root.findByProps({ 'aria-label': '群聊设置' }).props.onClick()
      await Promise.resolve()
      await Promise.resolve()
    })

    expect(onError).toHaveBeenCalledWith('群设置读取失败')
    expect(onSourceProjectionUpdated).not.toHaveBeenCalled()
    expect(renderer!.root.findByProps({ role: 'menu' })).toBeDefined()
  })
})
