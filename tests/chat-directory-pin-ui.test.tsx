import { act, create, type ReactTestRenderer } from 'react-test-renderer'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { ArkmeBotSummary, ArkmeSourceItem } from '../src/types.js'
import type { TeamConversation } from '../src/team-app-contract.js'

const mocks = vi.hoisted(() => ({ callArkme: vi.fn() }))
vi.mock('../src/client/api.js', () => ({ callArkme: mocks.callArkme, ArkmeClientError: class extends Error {} }))
vi.mock('react-dom', () => ({ createPortal: (children: unknown) => children }))
vi.mock('../src/client/ArkmeNotificationPermissionBanner.js', () => ({ ArkmeNotificationPermissionBanner: () => null }))
vi.mock('../src/client/ArkmeDSHBetaCommunityEntry.js', () => ({
  ArkmeDSHBetaCommunityEntry: () => null, ArkmeDSHBetaCommunityEntryContent: () => null,
}))
vi.mock('../src/client/arko-conversation-preview-sync.js', () => ({
  ArkmeArkoConversationPreviewSync: class { start() { return () => undefined } },
}))

import { ArkmeArkoRow, ArkmeNavigation, DeepSeekHarnessRow } from '../src/client/ArkmeVirtualWorkspace.js'
import { arkmeAuthStore } from '../src/client/auth-store.js'
import { arkmeChatDirectory } from '../src/client/chat-directory-store.js'
import { arkmeUi } from '../src/client/ui-controller.js'
import { reactionNotifications } from '../src/client/reaction-notifications.js'

const source: ArkmeSourceItem = {
  sourceRef: 'chat-ref', sourceKey: 'chat-key', kind: 'private_chat', displayName: '置顶目标',
  isPinned: false, unreadCount: 0, activeAtMillis: 100,
}
let renderer: ReactTestRenderer | undefined
let resolvePin: (value: unknown) => void
let rejectPin: (reason: unknown) => void

function row() {
  return renderer!.root.findAllByProps({ role: 'treeitem' }).find(node => node.props['aria-label'] === source.displayName)!
}
function menu() { return renderer!.root.findAllByProps({ role: 'menuitem' }).find(node => node.props['aria-label'] === '置顶对话' || node.props['aria-label'] === '取消置顶')! }
function pinCalls() { return mocks.callArkme.mock.calls.filter(([operation]) => operation === 'source.directory.policy.set') }
async function openMenu() {
  await act(async () => { row().props.onContextMenu({ preventDefault() {}, clientX: 20, clientY: 20 }) })
}
async function startPin() {
  await openMenu()
  await act(async () => { menu().props.onClick() })
}
async function startRemove(name = source.displayName) {
  const target = renderer!.root.findAllByProps({ role: 'treeitem' }).find(node => node.props['aria-label'] === name)!
  await act(async () => { target.props.onContextMenu({ preventDefault() {}, clientX: 20, clientY: 20 }) })
  await act(async () => { renderer!.root.findAllByProps({ role: 'menuitem' }).find(node => node.props['aria-label'] === '移除')!.props.onClick() })
}
function deferRemoval() {
  let resolve!: () => void
  let reject!: (reason: unknown) => void
  const fallback = mocks.callArkme.getMockImplementation()!
  mocks.callArkme.mockImplementation(async (...args) => args[0] === 'conversation.directory.visibility.set'
    ? await new Promise<void>((yes, no) => { resolve = yes; reject = no }) : fallback(...args))
  return { resolve: () => resolve(), reject: (reason: unknown) => reject(reason) }
}

beforeEach(async () => {
  vi.stubGlobal('window', {
    location: {search:''},
    addEventListener: vi.fn(), removeEventListener: vi.fn(), innerWidth: 1200, innerHeight: 800,
    matchMedia: () => ({ matches: false, addEventListener: vi.fn(), removeEventListener: vi.fn() }),
    requestAnimationFrame: () => 1, cancelAnimationFrame: vi.fn(), setTimeout, clearTimeout,
  })
  vi.stubGlobal('document', {
    body: {}, visibilityState: 'visible', addEventListener: vi.fn(), removeEventListener: vi.fn(),
    querySelector: vi.fn(() => null),
  })
  mocks.callArkme.mockReset()
  mocks.callArkme.mockImplementation(async (operation: string) => {
    if (operation === 'provider.instance') return { instanceId: 'pin-ui-test-instance' }
    if (operation === 'sources.list') return { directory: 'root', items: [source], hasMore: false }
    if (operation === 'bots.private-chat.directory') return { items: [] }
    if (operation === 'private-interaction.directory') return { items: [], version: 'test', hasMore: false }
    if (operation === 'dingtalk.archive.summary') return { state: 'empty' }
    if (operation === 'source.directory.policy.set') {
      return await new Promise((resolve, reject) => { resolvePin = resolve; rejectPin = reject })
    }
    if (operation === 'chat.official-author.profile' || operation === 'arko.profile') throw new Error('not needed')
    return {}
  })
  arkmeChatDirectory.activateAccount('test:pin-ui')
  arkmeChatDirectory.publish([source])
  arkmeAuthStore.setAuth({ status: 'authenticated', environment: 'test', userId: 7001 })
  arkmeUi.selectSource(source)
  await act(async () => { renderer = create(<ArkmeNavigation />) })
})
afterEach(async () => {
  await act(async () => { renderer?.unmount() })
  renderer = undefined
  arkmeChatDirectory.activateAccount(undefined)
  arkmeAuthStore.setAuth({ status: 'logged-out', environment: 'test' })
  arkmeUi.showLogin()
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
  vi.useRealTimers()
})

describe('conversation pin interaction', () => {
  it('cancels root interaction reads while the Team directory is shown and resumes on return', async () => {
    await act(async () => { renderer!.unmount() }); renderer = undefined
    const reads: { signal: AbortSignal; resolve(value: unknown): void }[] = []
    const fallback = mocks.callArkme.getMockImplementation()!
    mocks.callArkme.mockImplementation((operation: string, params: unknown, signal: AbortSignal) => operation === 'private-interaction.directory'
      ? new Promise(resolve => { reads.push({ signal, resolve }) }) : fallback(operation, params, signal))
    arkmeChatDirectory.activateAccount('test:7001'); arkmeChatDirectory.publish([source])
    await act(async () => { renderer = create(<ArkmeNavigation />) })
    expect(reads).toHaveLength(1)
    const team = { ref: 'team-conversation', key: 'team-conversation', side: 'team',
      channel: { teamRef: 'team-ref', jotmoId: 'team-test', name: '团队', enabled: true },
    } as TeamConversation
    await act(async () => { arkmeUi.showTeamConversation({ kind: 'conversation', conversation: team }) })
    expect(reads[0]!.signal.aborted).toBe(true)
    await act(async () => { reads[0]!.resolve({ items: [{ ...source, displayName: '过期互动' }], version: 'old', hasMore: false }) })
    expect(JSON.stringify(renderer!.toJSON())).not.toContain('过期互动')
    await act(async () => { arkmeUi.selectSource(source) })
    expect(reads).toHaveLength(2)
    expect(reads[1]!.signal.aborted).toBe(false)
    await act(async () => renderer!.update(<ArkmeNavigation active={false} />))
    expect(reads[1]!.signal.aborted).toBe(true)
    await act(async () => renderer!.update(<ArkmeNavigation active />))
    expect(reads).toHaveLength(3)
    expect(reads[2]!.signal.aborted).toBe(false)
    await act(async () => { renderer!.unmount() }); renderer = undefined
    expect(reads[2]!.signal.aborted).toBe(true)
  })

  it('keeps cached conversations visible silently without showing a top-left sync failure banner when refreshing fails', async () => {
    await act(async () => { renderer!.unmount() })
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    arkmeChatDirectory.activateAccount(undefined)
    arkmeChatDirectory.activateAccount('test:7001')
    arkmeChatDirectory.publish([source])
    const original = mocks.callArkme.getMockImplementation()!
    mocks.callArkme.mockImplementation(async (operation, ...args) => {
      if (operation === 'sources.list') throw new Error('service unavailable')
      return original(operation, ...args)
    })
    await act(async () => { renderer = create(<ArkmeNavigation embeddedProductShell />) })
    const cachedRow = row()
    expect(cachedRow).toBeDefined()
    const initialRender = JSON.stringify(renderer!.toJSON())
    expect(renderer!.root.findAllByProps({ role: 'alert' })).toHaveLength(0)
    expect(renderer!.root.findAllByProps({ 'aria-label': '同步失败' })).toHaveLength(0)
    expect(renderer!.root.findAllByProps({ 'data-arkme-directory-empty-retry': true })).toHaveLength(0)
    // Even well past the old 4s debounce window, cached conversations stay completely calm without a global banner.
    await act(async () => { await vi.advanceTimersByTimeAsync(10_000) })
    expect(row()).toBe(cachedRow)
    expect(renderer!.root.findAllByProps({ 'aria-label': '同步失败' })).toHaveLength(0)
    expect(renderer!.root.findAllByProps({ role: 'alert' })).toHaveLength(0)
    expect(renderer!.root.findAllByProps({ 'data-arkme-directory-empty-retry': true })).toHaveLength(0)
    expect(JSON.stringify(renderer!.toJSON())).not.toContain('service unavailable')
    expect(initialRender).not.toContain('service unavailable')
    expect(mocks.callArkme).toHaveBeenCalledWith('sources.list', expect.objectContaining({ directory: 'root', localFirst: true }))
  })

  it('does not surface a top-left sync failure banner when auxiliary group interactions or local preferences fail', async () => {
    await act(async () => { renderer!.unmount() })
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    const original = mocks.callArkme.getMockImplementation()!
    mocks.callArkme.mockImplementation(async (operation, ...args) => {
      if (operation === 'private-interaction.directory' || operation === 'directory.preferences.read') {
        throw new Error('offline')
      }
      return original(operation, ...args)
    })
    await act(async () => { renderer = create(<ArkmeNavigation embeddedProductShell />) })
    await act(async () => { await vi.advanceTimersByTimeAsync(10_000) })
    const list = renderer!.root.findByProps({ role: 'tree', 'aria-label': 'Arkme 会话' })
    expect(list.findAllByType('button').some(button => button.props.children === '群互动同步暂未完成，点击重试')).toBe(false)
    expect(renderer!.root.findAllByProps({ 'aria-label': '同步失败' })).toHaveLength(0)
    expect(renderer!.root.findAllByProps({ role: 'alert' })).toHaveLength(0)
    expect(renderer!.root.findAllByProps({ 'data-arkme-directory-empty-retry': true })).toHaveLength(0)
    expect(JSON.stringify(renderer!.toJSON())).not.toContain('同步失败')
  })

  it('does not show Codex for a logged-in new user and shows it after confirmed enrollment',async()=>{
    const fallback=mocks.callArkme.getMockImplementation()!
    let bound=false
    mocks.callArkme.mockImplementation(async(operation:string,...args:unknown[])=>operation==='team.codex.entry-availability'
      ? {userId:7001,visible:bound,checked:true} : fallback(operation,...args))
    await act(async()=>{renderer!.update(<ArkmeNavigation showHarnessEntry embeddedProductShell/>)})
    expect(renderer!.root.findAllByProps({'data-arkme-codex-entry':true})).toHaveLength(0)
    await act(async()=>{renderer!.update(<ArkmeNavigation active={false} showHarnessEntry embeddedProductShell/>)})
    bound=true
    await act(async()=>{renderer!.update(<ArkmeNavigation showHarnessEntry embeddedProductShell/>)})
    expect(renderer!.root.findAllByProps({'data-arkme-codex-entry':true})).toHaveLength(1)
    await act(async()=>{arkmeAuthStore.setAuth({status:'authenticated',environment:'test',userId:8002})})
    expect(renderer!.root.findAllByProps({'data-arkme-codex-entry':true})).toHaveLength(0)
  })
  it.each([false, true])('uses a small curved top-left pin without moving content (compact=%s)', async compactDirectory => {
    await act(async () => { renderer!.update(<ArkmeNavigation compactDirectory={compactDirectory} embeddedProductShell />) })
    const before = row().props.style
    await act(async () => { arkmeChatDirectory.publish([{ ...source, isPinned: true }]) })
    const corner = row().findByProps({ role: 'img', 'aria-label': '已置顶' })
    expect(corner.props.style).toMatchObject({
      position: 'absolute', inset: 0, borderRadius: 4, overflow: 'hidden', pointerEvents: 'none',
    })
    expect(row().props.style).toMatchObject({ borderRadius: 12.5, overflow: 'visible' })
    const shape = corner.findByType('svg')
    expect(shape.props.style).toMatchObject({ top: 0, left: 0, width: 10, height: 9, fill: 'var(--arkme-directory-accent)' })
    expect(shape.props.style.right).toBeUndefined()
    expect(shape.props.style.clipPath).toBeUndefined()
    expect(shape.props['aria-hidden']).toBe(true)
    expect(shape.props.focusable).toBe('false')
    expect(shape.findByType('path').props.d).toBe('M0 0H10A19 19 0 0 0 0 9Z')
    expect(shape.props.style.height).toBeLessThan((row().props.style.height - 33) / 2)
    expect(row().props.style).toEqual(before)
    expect(pinCalls()).toHaveLength(0)
  })

  it.each(['private_chat', 'group_chat'] as const)('shows the corner only after a confirmed %s pin and removes it after unpin', async kind => {
    const corners = () => row().findAllByProps({ role: 'img', 'aria-label': '已置顶' })
    await act(async () => { arkmeChatDirectory.publish([{ ...source, kind }]) })
    expect(corners()).toHaveLength(0)
    await startPin()
    expect(corners()).toHaveLength(0)
    await act(async () => { resolvePin({ sourceRef: source.sourceRef, pinned: true, policyUpdatedAtMillis: 2000 }) })
    expect(corners()).toHaveLength(1)
    await act(async () => { arkmeUi.showHarness() })
    expect(corners()).toHaveLength(1)
    await startPin()
    await act(async () => { rejectPin(new Error('取消置顶失败')) })
    expect(corners()).toHaveLength(1)
    await startPin()
    await act(async () => { resolvePin({ sourceRef: source.sourceRef, pinned: false, policyUpdatedAtMillis: 3000 }) })
    expect(corners()).toHaveLength(0)
  })

  it.each([false, true])('keeps special entry destinations distinct in compact=%s', async compactDirectory => {
    await act(async () => { renderer!.update(<ArkmeNavigation compactDirectory={compactDirectory} showHarnessEntry embeddedProductShell />) })
    expect(renderer!.root.findAllByType(DeepSeekHarnessRow)).toHaveLength(0)
    expect(renderer!.root.findAllByType(ArkmeArkoRow)).toHaveLength(1)
    await act(async () => { row().props.onClick() })
    expect(arkmeUi.getSnapshot().mode).toBe('source')
    expect(arkmeUi.getSnapshot().selectedSource?.sourceKey).toBe(source.sourceKey)
    const self = renderer!.root.findAllByProps({ role: 'treeitem' }).find(node => node.type === 'button'
      && node.findAllByType('span').some(span => span.children.length === 1 && span.children[0] === '发给自己'))!
    await act(async () => { self.props.onClick() })
    expect(arkmeUi.getSnapshot().mode).toBe('source')
    expect(arkmeUi.getSnapshot().selectedSource).toBeUndefined()
    expect(pinCalls()).toHaveLength(0)
  })

  it('preserves a pending pin and its reentry guard while the directory narrows and expands', async () => {
    await startPin()
    for (const compactDirectory of [true, false]) {
      await act(async () => { renderer!.update(<ArkmeNavigation compactDirectory={compactDirectory} />) })
      expect(row().props['aria-busy']).toBe(true)
      expect(row().props['aria-disabled']).toBe(false)
      await openMenu()
      expect(renderer!.root.findAllByProps({ role: 'menuitem' })).toHaveLength(0)
      expect(pinCalls()).toHaveLength(1)
    }
    await act(async () => { resolvePin({ sourceRef: source.sourceRef, pinned: true, policyUpdatedAtMillis: 2000 }) })
    expect(arkmeChatDirectory.getSnapshot().sources[0]?.isPinned).toBe(true)
    await openMenu()
    expect(menu().props['aria-label']).toBe('取消置顶')
  })

  it('pins a group through the same Chat operation and current directory projection', async () => {
    await act(async () => { arkmeChatDirectory.publish([{ ...source, kind: 'group_chat' }]) })
    await startPin()
    expect(pinCalls()[0]?.[1]).toEqual({ sourceRef: source.sourceRef, pinned: true })
    await act(async () => { resolvePin({ sourceRef: source.sourceRef, pinned: true, policyUpdatedAtMillis: 2000 }) })
    expect(arkmeChatDirectory.getSnapshot().sources[0]).toMatchObject({ kind: 'group_chat', isPinned: true })
    await openMenu()
    expect(menu().props['aria-label']).toBe('取消置顶')
  })

  it('keeps Bot local pin preferences separate from a Chat with the same directory key', async () => {
    await act(async () => { renderer!.unmount() })
    const bot = { botRef: 'bot-ref', directoryKey: source.sourceKey, name: 'Bot 目标', provider: 'openclaw',
      description: '', status: 'offline', directChatAvailable: true, createdAtMillis: 100 }
    const fallback = mocks.callArkme.getMockImplementation()!
    mocks.callArkme.mockImplementation(async (...args) => args[0] === 'bots.private-chat.directory'
      ? { items: [bot] } : fallback(...args))
    await act(async () => { renderer = create(<ArkmeNavigation />) })
    const botRow = () => renderer!.root.findAllByProps({ role: 'treeitem' }).find(node => node.props['aria-label'] === bot.name)!
    await act(async () => { botRow().props.onContextMenu({ preventDefault() {}, clientX: 20, clientY: 20 }) })
    await act(async () => { menu().props.onClick() })
    expect(pinCalls()).toHaveLength(0)
    expect(arkmeChatDirectory.getSnapshot().sources[0]?.isPinned).toBe(false)
    await act(async () => { botRow().props.onContextMenu({ preventDefault() {}, clientX: 20, clientY: 20 }) })
    expect(menu().props['aria-label']).toBe('取消置顶')
    await openMenu()
    expect(menu().props['aria-label']).toBe('置顶对话')
    expect(botRow().findAllByProps({ role: 'img', 'aria-label': '已置顶' })).toHaveLength(1)
    expect(row().findAllByProps({ role: 'img', 'aria-label': '已置顶' })).toHaveLength(0)
  })

  it('keeps an open menu bound to the current pin and current capability for the same conversation', async () => {
    await openMenu()
    await act(async () => { arkmeChatDirectory.publish([{ ...source, sourceRef: 'current-ref', isPinned: true, chatPolicyUpdatedAtMillis: 3000 }]) })
    expect(menu().props['aria-label']).toBe('取消置顶')
    await act(async () => { menu().props.onClick() })
    expect(pinCalls()[0]?.[1]).toEqual({ sourceRef: 'current-ref', pinned: false })
    await act(async () => { resolvePin({ sourceRef: 'current-ref', pinned: false, policyUpdatedAtMillis: 4000 }) })
  })

  it('does not offer actions for a conversation removed while its menu is open', async () => {
    await openMenu()
    await act(async () => { arkmeChatDirectory.publish([]) })
    expect(renderer!.root.findAllByProps({ role: 'menuitem' })).toHaveLength(0)
    expect(pinCalls()).toHaveLength(0)
  })

  it.each(['account', 'environment', 'logout-return'] as const)('allows a fresh pin after %s changes while the old request is pending', async change => {
    await startPin()
    const oldResolve = resolvePin
    const nextAuth = { status: 'authenticated' as const, environment: change === 'environment' ? 'prod' as const : 'test' as const,
      userId: change === 'account' ? 7002 : 7001 }
    await act(async () => { arkmeAuthStore.setAuth(change === 'logout-return'
      ? { status: 'logged-out', environment: 'test' } : nextAuth) })
    if (change === 'logout-return') await act(async () => { arkmeAuthStore.setAuth(nextAuth) })
    await act(async () => { arkmeChatDirectory.publish([source]) })
    await startPin()
    expect(pinCalls()).toHaveLength(2)
    await act(async () => { oldResolve({ sourceRef: source.sourceRef, pinned: true, policyUpdatedAtMillis: 9000 }) })
    expect(arkmeChatDirectory.getSnapshot().sources[0]?.isPinned).toBe(false)
    expect(row().props['aria-busy']).toBe(true)
    await act(async () => { resolvePin({ sourceRef: source.sourceRef, pinned: true, policyUpdatedAtMillis: 2000 }) })
    expect(arkmeChatDirectory.getSnapshot().sources[0]?.chatPolicyUpdatedAtMillis).toBe(2000)
  })

  it('keeps a pending pin across a credential refresh for the same account', async () => {
    await startPin()
    const signal = pinCalls()[0]?.[2] as AbortSignal
    await act(async () => { arkmeAuthStore.setAuth({ status: 'authenticated', environment: 'test', userId: 7001, expiresAtMillis: 9000 }) })
    expect(signal.aborted).toBe(false)
    expect(row().props['aria-busy']).toBe(true)
    await act(async () => { resolvePin({ sourceRef: source.sourceRef, pinned: true, policyUpdatedAtMillis: 2000 }) })
    expect(arkmeChatDirectory.getSnapshot().sources[0]?.isPinned).toBe(true)
  })

  it('cancels local handling when unmounted even if the owner later returns success', async () => {
    await startPin()
    const signal = pinCalls()[0]?.[2] as AbortSignal
    await act(async () => { renderer!.unmount(); renderer = undefined })
    expect(signal.aborted).toBe(true)
    await act(async () => { resolvePin({ sourceRef: source.sourceRef, pinned: true, policyUpdatedAtMillis: 2000 }) })
    expect(arkmeChatDirectory.getSnapshot().sources[0]?.isPinned).toBe(false)
  })

  it('keeps a rotated capability busy without preventing navigation', async () => {
    await startPin()
    await act(async () => { arkmeChatDirectory.publish([{ ...source, sourceRef: 'rotated-ref' }]) })
    expect(row().props['aria-busy']).toBe(true)
    expect(row().props['aria-disabled']).toBe(false)
    await openMenu()
    expect(renderer!.root.findAllByProps({ role: 'menuitem' })).toHaveLength(0)
    await act(async () => { resolvePin({ sourceRef: source.sourceRef, pinned: true, policyUpdatedAtMillis: 2000 }) })
  })

  it.each(['success', 'failure'] as const)('preserves the distinct remove interaction on %s', async outcome => {
    vi.useFakeTimers()
    let resolveRemove!: () => void
    let rejectRemove!: (reason: unknown) => void
    const fallback = mocks.callArkme.getMockImplementation()!
    mocks.callArkme.mockImplementation(async (...args) => args[0] === 'conversation.directory.visibility.set'
      ? await new Promise<void>((resolve, reject) => { resolveRemove = resolve; rejectRemove = reject }) : fallback(...args))
    await openMenu()
    await act(async () => { renderer!.root.findAllByProps({ role: 'menuitem' }).find(node => node.props['aria-label'] === '移除')!.props.onClick() })
    expect(row().props['aria-disabled']).toBe(true)
    expect(pinCalls()).toHaveLength(0)
    await act(async () => {
      if (outcome === 'success') resolveRemove()
      else rejectRemove(new Error('移除失败'))
    })
    if (outcome === 'success') {
      expect(arkmeChatDirectory.getConversationSnapshot().sources).toHaveLength(0)
      expect(row().props['data-arkme-removal-phase']).toBe('accepted')
      expect(row().findByProps({ role: 'status' }).children).toEqual(['已移除对话，可在联系人中找回'])
      expect(renderer!.root.findAllByProps({ role: 'status' })).toHaveLength(1)
      await act(async () => { vi.advanceTimersByTime(699) })
      expect(row().props.style.height).toBe(58)
      await act(async () => { vi.advanceTimersByTime(1) })
      expect(row().props['data-arkme-removal-phase']).toBe('collapsing')
      expect(row().props.style.height).toBe(0)
      await act(async () => { vi.advanceTimersByTime(219) })
      expect(row()).toBeDefined()
      await act(async () => { vi.advanceTimersByTime(1) })
      expect(row()).toBeUndefined()
    }
    else {
      expect(row().props['aria-disabled']).toBe(false)
      expect(renderer!.root.findByProps({ role: 'status' }).children).toEqual(['移除失败'])
    }
  })

  it('keeps the new lifecycle pending when an old failure arrives after logout and login', async () => {
    await startPin()
    const oldReject = rejectPin
    const signal = pinCalls()[0]?.[2] as AbortSignal
    await act(async () => { arkmeAuthStore.setAuth({ status: 'logged-out', environment: 'test' }) })
    await act(async () => { arkmeAuthStore.setAuth({ status: 'authenticated', environment: 'test', userId: 7001 }) })
    await act(async () => { arkmeChatDirectory.publish([source]) })
    await startPin()
    expect(signal.aborted).toBe(true)
    await act(async () => { oldReject(new Error('旧账号失败')) })
    expect(row().props['aria-busy']).toBe(true)
    expect(renderer!.root.findAllByProps({ role: 'status' })).toHaveLength(0)
    await act(async () => { resolvePin({ sourceRef: source.sourceRef, pinned: true, policyUpdatedAtMillis: 2000 }) })
  })

  it('shows pending feedback, prevents reentry, then offers unpin after success', async () => {
    await startPin()
    expect(pinCalls()).toHaveLength(1)
    expect(pinCalls()[0]?.[1]).toEqual({ sourceRef: 'chat-ref', pinned: true })
    expect(row().props['aria-disabled']).toBe(false)
    expect(row().props['aria-busy']).toBe(true)
    await act(async () => { row().props.onClick() })
    expect(arkmeUi.getSnapshot().selectedSource?.sourceKey).toBe(source.sourceKey)
    await openMenu()
    expect(renderer!.root.findAllByProps({ role: 'menuitem' })).toHaveLength(0)
    expect(pinCalls()).toHaveLength(1)
    await act(async () => { resolvePin({ sourceRef: 'chat-ref', pinned: true, policyUpdatedAtMillis: 2000 }) })
    expect(row().props['aria-disabled']).toBe(false)
    expect(renderer!.root.findByProps({ role: 'status' }).children).toEqual(['已置顶对话'])
    await openMenu()
    expect(menu().props['aria-label']).toBe('取消置顶')
    await act(async () => { menu().props.onClick() })
    expect(pinCalls()[1]?.[1]).toEqual({ sourceRef: 'chat-ref', pinned: false })
    await act(async () => { resolvePin({ sourceRef: 'chat-ref', pinned: false, policyUpdatedAtMillis: 3000 }) })
    await openMenu()
    expect(menu().props['aria-label']).toBe('置顶对话')
  })

  it('restores the original state and allows retry after an owner rejection', async () => {
    await startPin()
    await act(async () => { rejectPin(new Error('没有会话权限')) })
    expect(row().props['aria-disabled']).toBe(false)
    expect(renderer!.root.findByProps({ role: 'status' }).children).toEqual(['没有会话权限'])
    await openMenu()
    expect(menu().props['aria-label']).toBe('置顶对话')
    await act(async () => { menu().props.onClick() })
    expect(pinCalls()).toHaveLength(2)
    await act(async () => { resolvePin({ sourceRef: 'chat-ref', pinned: true, policyUpdatedAtMillis: 2000 }) })
  })

  it.each(['success', 'failure'] as const)('preserves new messages and rotated refs during pin %s', async outcome => {
    await startPin()
    expect(arkmeChatDirectory.getSnapshot().sources.find(item => item.sourceKey === source.sourceKey)?.isPinned).toBe(false)
    const latest = { ...source, sourceRef: 'rotated-chat-ref', unreadCount: 8, latestPreview: '刚收到的新消息' }
    const other = { ...source, sourceKey: 'other-key', sourceRef: 'other-ref', displayName: '新会话' }
    await act(async () => { arkmeChatDirectory.publish([latest, other]) })
    await act(async () => {
      if (outcome === 'success') resolvePin({ sourceRef: source.sourceRef, pinned: true, policyUpdatedAtMillis: 2000 })
      else rejectPin(new Error('置顶失败'))
    })
    expect(arkmeChatDirectory.getSnapshot().sources).toEqual(expect.arrayContaining([
      expect.objectContaining({ sourceKey: source.sourceKey, sourceRef: 'rotated-chat-ref', unreadCount: 8, latestPreview: '刚收到的新消息', isPinned: outcome === 'success' }),
      expect.objectContaining({ sourceKey: 'other-key', displayName: '新会话' }),
    ]))
  })

  it.each(['success', 'failure'] as const)('keeps the self workspace usable while pin finishes with %s', async outcome => {
    await startPin()
    const selfRow = renderer!.root.findAllByProps({ role: 'treeitem' }).find(node =>
      node.findAll(child => child.type === 'span' && child.children.includes('发给自己')).length > 0,
    )!
    expect(selfRow.props.disabled).not.toBe(true)
    await act(async () => { selfRow.props.onClick() })
    expect(arkmeUi.getSnapshot()).toMatchObject({ mode: 'source' })
    expect(arkmeUi.getSnapshot().selectedSource).toBeUndefined()
    await act(async () => {
      if (outcome === 'success') resolvePin({ sourceRef: source.sourceRef, pinned: true, policyUpdatedAtMillis: 2000 })
      else rejectPin(new Error('置顶失败'))
    })
    expect(arkmeUi.getSnapshot().selectedSource).toBeUndefined()
    expect(row().props['aria-disabled']).toBe(false)
    expect(arkmeChatDirectory.getSnapshot().sources).toEqual([
      expect.objectContaining({ sourceKey: source.sourceKey, isPinned: outcome === 'success' }),
    ])
  })

  it('does not let an older directory refresh undo a confirmed pin', async () => {
    let releasePage!: (value: unknown) => void
    mocks.callArkme.mockImplementationOnce(async () => await new Promise(resolve => { releasePage = resolve }))
    let refresh!: Promise<ArkmeSourceItem[]>
    await act(async () => { refresh = arkmeChatDirectory.refreshRoot({ force: true }) })
    await startPin()
    await act(async () => { resolvePin({ sourceRef: source.sourceRef, pinned: true, policyUpdatedAtMillis: 2000 }) })
    expect(arkmeChatDirectory.getSnapshot().sources[0]?.isPinned).toBe(true)
    await act(async () => {
      releasePage({ directory: 'root', items: [source], hasMore: false })
      await refresh
    })
    expect(arkmeChatDirectory.getSnapshot().sources[0]?.isPinned).toBe(true)
    await openMenu()
    expect(menu().props['aria-label']).toBe('取消置顶')
  })

  it('does not resurrect a removed conversation when pin finishes', async () => {
    await startPin()
    await act(async () => { arkmeChatDirectory.publish([]) })
    await act(async () => { resolvePin({ sourceRef: source.sourceRef, pinned: true, policyUpdatedAtMillis: 2000 }) })
    expect(arkmeChatDirectory.getSnapshot().sources).toEqual([])
  })

  it('keeps a newer cross-device unpin when the local pin acknowledgement arrives later', async () => {
    await startPin()
    await act(async () => { arkmeChatDirectory.publish([{ ...source, isPinned: false, chatPolicyUpdatedAtMillis: 3000 }]) })
    await act(async () => { resolvePin({ sourceRef: source.sourceRef, pinned: true, policyUpdatedAtMillis: 2000 }) })
    expect(row().props['aria-disabled']).toBe(false)
    await openMenu()
    expect(menu().props['aria-label']).toBe('置顶对话')
    expect(pinCalls()).toHaveLength(1)
  })

  it('keeps another conversation navigable while pinning', async () => {
    const other = { ...source, sourceKey: 'other-key', sourceRef: 'other-ref', displayName: '其他会话' }
    await act(async () => { arkmeChatDirectory.publish([source, other]) })
    await startPin()
    const otherRow = renderer!.root.findAllByProps({ role: 'treeitem' }).find(node => node.props['aria-label'] === other.displayName)!
    expect(otherRow.props.disabled).not.toBe(true)
    await act(async () => { otherRow.props.onClick() })
    expect(arkmeUi.getSnapshot().selectedSource?.sourceKey).toBe(other.sourceKey)
    await act(async () => { resolvePin({ sourceRef: source.sourceRef, pinned: true, policyUpdatedAtMillis: 2000 }) })
    expect(arkmeUi.getSnapshot().selectedSource?.sourceKey).toBe(other.sourceKey)
  })

  it.each(['success', 'failure'] as const)('does not apply the old account %s after switching accounts', async outcome => {
    await startPin()
    await act(async () => { arkmeAuthStore.setAuth({ status: 'authenticated', environment: 'test', userId: 7002 }) })
    const before = arkmeChatDirectory.getSnapshot().sources
    await act(async () => {
      if (outcome === 'success') resolvePin({ sourceRef: source.sourceRef, pinned: true, policyUpdatedAtMillis: 2000 })
      else rejectPin(new Error('旧账号的错误'))
    })
    expect(arkmeChatDirectory.getSnapshot().sources).toEqual(before)
    const statuses = renderer!.root.findAllByProps({ role: 'status' }).flatMap(node => node.children)
    expect(statuses).not.toContain('旧账号的错误')
    expect(statuses).not.toContain('已置顶对话')
  })
})

describe('conversation removal integration', () => {
  it.each(['private_chat', 'group_chat'] as const)('retains %s in place even if realtime visibility arrives before acknowledgement', async kind => {
    vi.useFakeTimers()
    await act(async () => { arkmeChatDirectory.publish([{ ...source, kind }]) })
    const removal = deferRemoval()
    await startRemove()
    const before = renderer!.root.findAllByProps({ role: 'treeitem' }).indexOf(row())
    await act(async () => { arkmeChatDirectory.confirmVisibility('source', source.sourceRef, true) })
    expect(arkmeChatDirectory.getConversationSnapshot().sources).toHaveLength(0)
    expect(row().props['data-arkme-removal-phase']).toBe('pending')
    expect(renderer!.root.findAllByProps({ role: 'treeitem' }).indexOf(row())).toBe(before)
    await act(async () => { vi.advanceTimersByTime(2000) })
    expect(row()).toBeDefined()
    await act(async () => { removal.resolve() })
    expect(row().props['data-arkme-removal-phase']).toBe('accepted')
    expect(row().findByProps({ role: 'status' }).children).toEqual(['已移除对话，可在联系人中找回'])
    await act(async () => { vi.advanceTimersByTime(920) })
    expect(row()).toBeUndefined()
  })

  it('uses identical inline feedback and timing for a Bot conversation', async () => {
    vi.useFakeTimers()
    const bot: ArkmeBotSummary = { botRef: 'remove-bot-ref', directoryKey: 'remove-bot-key', name: '移除 Bot',
      provider: 'openclaw', description: '', status: 'offline', directChatAvailable: true, createdAtMillis: 100 }
    await act(async () => { arkmeChatDirectory.applyHostPage({ directory: 'root', items: [source], hasMore: false,
      projection: { revision: 100, phase: 'complete', cachedAtMillis: 1, bots: [bot], visibility: [] } }) })
    const removal = deferRemoval()
    const botRow = () => renderer!.root.findAllByProps({ role: 'treeitem' }).find(node => node.props['aria-label'] === bot.name)
    await startRemove(bot.name)
    await act(async () => { removal.resolve() })
    expect(arkmeChatDirectory.getConversationSnapshot().bots).toHaveLength(0)
    expect(botRow()!.findByProps({ role: 'status' }).children).toEqual(['已移除对话，可在联系人中找回'])
    expect(renderer!.root.findAllByProps({ role: 'status' })).toHaveLength(1)
    await act(async () => { vi.advanceTimersByTime(700) })
    expect(botRow()!.props.style.height).toBe(0)
    await act(async () => { vi.advanceTimersByTime(220) })
    expect(botRow()).toBeUndefined()
    expect(row().props['aria-disabled']).toBe(false)
  })

  it.each(['pending', 'accepted', 'collapsing'] as const)('preserves a new message arriving during %s removal', async phase => {
    vi.useFakeTimers()
    const removal = deferRemoval()
    await startRemove()
    if (phase !== 'pending') await act(async () => { removal.resolve() })
    if (phase === 'collapsing') await act(async () => { vi.advanceTimersByTime(700) })
    await act(async () => {
      arkmeChatDirectory.upsert({ ...source, latestSequence: 2, activeAtMillis: 200, latestPreview: '移除时的新消息' })
      arkmeChatDirectory.confirmVisibility('source', source.sourceRef, false)
    })
    if (phase === 'pending') await act(async () => { removal.resolve() })
    await act(async () => { vi.advanceTimersByTime(10_000) })
    expect(row().props['aria-disabled']).toBe(false)
    expect(row().props['data-arkme-removal-phase']).toBeUndefined()
    expect(row().props.style.height).toBe(58)
    expect(arkmeChatDirectory.getConversationSnapshot().sources[0]?.latestPreview).toBe('移除时的新消息')
    expect(renderer!.root.findAllByProps({ role: 'status' })).toHaveLength(0)
  })

  it.each(['inactive', 'account', 'environment', 'logout'] as const)('clears the retained row on %s changes', async change => {
    vi.useFakeTimers()
    const removal = deferRemoval()
    await startRemove()
    await act(async () => { removal.resolve() })
    expect(row().props['data-arkme-removal-phase']).toBe('accepted')
    await act(async () => {
      if (change === 'inactive') renderer!.update(<ArkmeNavigation active={false} />)
      else arkmeAuthStore.setAuth(change === 'logout'
        ? { status: 'logged-out', environment: 'test' }
        : { status: 'authenticated', environment: change === 'environment' ? 'prod' : 'test', userId: change === 'account' ? 7002 : 7001 })
    })
    expect(renderer!.root.findAllByProps({ role: 'status' })).toHaveLength(0)
    await act(async () => { vi.advanceTimersByTime(1000) })
    expect(renderer!.root.findAllByProps({ role: 'status' })).toHaveLength(0)
  })
})


it('hydrates visibility for a newly opened Bot that is not yet in the Host snapshot', async () => {
  mocks.callArkme.mockImplementation(async (operation: string, params: { botRefs?: string[] }) => {
    if (operation === 'conversation.directory.visibility.query') return { items: (params.botRefs ?? []).map(entryRef => ({ entryKind: 'bot', entryRef, hidden: false })) }
    return {}
  })
  await act(async () => {
    arkmeChatDirectory.applyHostPage({ directory: 'root', items: [source], hasMore: false, projection: { revision: 1, phase: 'complete', cachedAtMillis: 1, bots: [], visibility: [{ entryKind: 'source', entryRef: source.sourceRef, hidden: false }] } })
    arkmeUi.openBotConversation({ botRef: 'new-bot', name: 'New Bot', provider: 'openclaw', description: '', status: 'offline', directChatAvailable: true })
  })
  expect(renderer!.root.findAllByProps({ role: 'treeitem' }).some(node => node.props['aria-label'] === 'New Bot')).toBe(true)
  expect(mocks.callArkme.mock.calls.some(([operation, params]) => operation === 'conversation.directory.visibility.query' && params.botRefs?.includes('new-bot'))).toBe(true)
})

it('keeps a hidden conversation directory updated without taking over Contacts or reloading on return', async () => {
  const readsBefore = mocks.callArkme.mock.calls.filter(([op]) => op === 'sources.list').length
  vi.spyOn(Date, 'now').mockReturnValue(Date.now() + 60_000)
  await act(async () => {
    arkmeUi.showContacts()
    renderer!.update(<ArkmeNavigation active={false} />)
  })
  await act(async () => { arkmeChatDirectory.upsert({ ...source, latestSequence: 2, latestPreview: 'background message' }) })
  expect(arkmeUi.getSnapshot().productMode).toBe('contacts')
  await act(async () => {
    arkmeUi.showConversations()
    renderer!.update(<ArkmeNavigation active />)
  })
  expect(mocks.callArkme.mock.calls.filter(([op]) => op === 'sources.list')).toHaveLength(readsBefore)
  expect(arkmeChatDirectory.getSnapshot().sources[0]?.latestPreview).toBe('background message')
})

it('restores cached Bots on the first mount instead of clearing them in the account initialization effect', async () => {
  const bot = { botRef: 'cached-bot', directoryKey: 'cached-key', name: 'Cached Bot', provider: 'openclaw' as const, description: '', status: 'offline' as const, directChatAvailable: true }
  await act(async () => {
    arkmeChatDirectory.applyHostPage({ directory: 'root', items: [source], hasMore: false, projection: {
      revision: 100, phase: 'complete', cachedAtMillis: 1, bots: [bot], botPinnedKeys: ['cached-key'],
      visibility: [{ entryKind: 'source', entryRef: source.sourceRef, hidden: false }, { entryKind: 'bot', entryRef: bot.botRef, hidden: false }],
    } })
    renderer?.unmount()
  })
  await act(async () => { renderer = create(<ArkmeNavigation />) })
  expect(renderer!.root.findAllByProps({ role: 'treeitem' }).some(node => node.props['aria-label'] === 'Cached Bot')).toBe(true)
})

it('keeps background failures out of cached chat and personal-record rows, and shows a calm empty-state retry only on core cold failure', async () => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
  const coreFailed = { revision: 101, phase: 'failed' as const, failureScope: 'core' as const, cachedAtMillis: 1, bots: [], visibility: [], error: 'offline' }
  const secondaryFailed = { revision: 102, phase: 'failed' as const, failureScope: 'secondary' as const, degradedStages: ['source-visibility' as const], cachedAtMillis: 1, bots: [], visibility: [], error: 'visibility timeout' }
  await act(async () => { arkmeChatDirectory.applyHostPage({ directory: 'root', items: [source], hasMore: true, projection: coreFailed }) })
  expect(row()).toBeDefined()
  expect(renderer!.root.findAllByProps({ role: 'alert' })).toHaveLength(0)
  expect(renderer!.root.findAllByProps({ 'aria-label': '同步失败' })).toHaveLength(0)
  expect(renderer!.root.findAllByProps({ 'data-arkme-directory-empty-retry': true })).toHaveLength(0)
  await act(async () => { await vi.advanceTimersByTimeAsync(10_000) })
  expect(renderer!.root.findAllByProps({ 'aria-label': '同步失败' })).toHaveLength(0)
  expect(renderer!.root.findAllByProps({ 'data-arkme-directory-empty-retry': true })).toHaveLength(0)

  // Secondary failure even on an empty directory MUST NOT show an empty-state retry.
  await act(async () => {
    arkmeChatDirectory.clear()
    arkmeChatDirectory.applyHostPage({ directory: 'root', items: [], hasMore: false, projection: secondaryFailed })
  })
  expect(renderer!.root.findAllByProps({ 'data-arkme-directory-empty-retry': true })).toHaveLength(0)

  // Core failure with truly empty directory renders the calm empty-state retry immediately.
  await act(async () => {
    arkmeChatDirectory.applyHostPage({ directory: 'root', items: [], hasMore: true, projection: { ...coreFailed, revision: 103 } })
  })
  expect(renderer!.root.findByProps({ 'data-arkme-directory-empty-retry': true })).toBeDefined()
  expect(JSON.stringify(renderer!.toJSON())).toContain('暂时无法加载会话列表')
  expect(renderer!.root.findAllByProps({ 'aria-label': '同步失败' })).toHaveLength(0)

  // Once a cached personal record (sendToSelfSource) makes the directory usable, even a core failure stays silent.
  await act(async () => { renderer!.update(<ArkmeNavigation embeddedProductShell sendToSelfSource={{ ...source, kind: 'send_to_self', latestPreview: 'cached personal record' }} />) })
  await act(async () => { await vi.advanceTimersByTimeAsync(10_000) })
  expect(JSON.stringify(renderer!.toJSON())).toContain('cached personal record')
  expect(renderer!.root.findAllByProps({ role: 'alert' })).toHaveLength(0)
  expect(renderer!.root.findAllByProps({ 'aria-label': '同步失败' })).toHaveLength(0)
  expect(renderer!.root.findAllByProps({ 'data-arkme-directory-empty-retry': true })).toHaveLength(0)

  // Back to truly empty directory + core failure: clicking the calm retry button recovers and removes the prompt.
  const complete = { ...coreFailed, revision: 105, phase: 'complete' as const, failureScope: undefined }
  await act(async () => {
    renderer!.update(<ArkmeNavigation embeddedProductShell />)
    arkmeChatDirectory.applyHostPage({ directory: 'root', items: [], hasMore: true, projection: { ...coreFailed, revision: 104 } })
  })
  const fallback = mocks.callArkme.getMockImplementation()!
  mocks.callArkme.mockImplementation(async (op, params) => op === 'sources.list' && params.refresh
    ? { directory: 'root', items: [source], hasMore: false, projection: complete }
    : fallback(op, params))
  const retryContainer = renderer!.root.findByProps({ 'data-arkme-directory-empty-retry': true })
  const retryButton = retryContainer.findByType('button')
  await act(async () => { retryButton.props.onClick() })
  expect(row()).toBeDefined()
  expect(renderer!.root.findAllByProps({ 'data-arkme-directory-empty-retry': true })).toHaveLength(0)
  expect(renderer!.root.findAllByProps({ 'aria-label': '同步失败' })).toHaveLength(0)
  expect(renderer!.root.findAllByProps({ role: 'alert' })).toHaveLength(0)
})

it('restores the scroll position before showing a retained conversation list', async () => {
  const scrollElement = { scrollTop: 0, getClientRects: () => [{}] }
  await act(async () => { renderer?.unmount() })
  await act(async () => { renderer = create(<ArkmeNavigation />, { createNodeMock: node => node.props['aria-label'] === 'Arkme 会话' ? scrollElement : null }) })
  const tree = renderer!.root.findByProps({ role: 'tree', 'aria-label': 'Arkme 会话' })
  scrollElement.scrollTop = 630
  act(() => { tree.props.onScroll({ currentTarget: scrollElement }) })
  await act(async () => { renderer!.update(<ArkmeNavigation active={false} />) })
  scrollElement.scrollTop = 0
  act(() => { tree.props.onScroll({ currentTarget: scrollElement }) })
  await act(async () => { renderer!.update(<ArkmeNavigation active />) })
  expect(scrollElement.scrollTop).toBe(630)
})


it('jumps immediately through unread rows and does not open or acknowledge the target', async () => {
  await act(async () => { renderer?.unmount() })
  const scrollTo = vi.fn()
  const list = { scrollTop: 0, scrollTo, getBoundingClientRect: () => ({ top: 100 }), getClientRects: () => [{}] }
  await act(async () => { renderer = create(<ArkmeNavigation />, { createNodeMock: node => {
    if (node.props['aria-label'] === 'Arkme 会话') return list
    if (node.props['data-arkme-directory-row'] === 'source') return { getBoundingClientRect: () => ({ top: node.props['aria-label'].startsWith('First') ? 400 : 700 }), closest: () => null }
    return null
  } }) })
  await act(async () => { arkmeChatDirectory.applyHostPage({ directory: 'root', items: [
    { ...source, sourceRef: 'first', sourceKey: 'first', displayName: 'First', unreadCount: 3, activeAtMillis: 20 },
    { ...source, sourceRef: 'second', sourceKey: 'second', displayName: 'Second', unreadCount: 2, activeAtMillis: 10 },
  ], hasMore: false, projection: { revision: 1, phase: 'complete', cachedAtMillis: 1, bots: [], visibility: [
    { entryKind: 'source', entryRef: 'first', hidden: false }, { entryKind: 'source', entryRef: 'second', hidden: false },
  ] } }) })
  const selected = arkmeUi.getSnapshot().selectedSource
  mocks.callArkme.mockClear()
  await act(async () => { arkmeUi.locateNextUnreadConversation() })
  expect(scrollTo).toHaveBeenLastCalledWith({ top: 300, behavior: 'instant' })
  await act(async () => { arkmeUi.locateNextUnreadConversation() })
  expect(scrollTo).toHaveBeenLastCalledWith({ top: 600, behavior: 'instant' })
  await act(async () => { arkmeUi.locateNextUnreadConversation() })
  expect(scrollTo).toHaveBeenLastCalledWith({ top: 0, behavior: 'instant' })
  await act(async () => { arkmeUi.locateNextUnreadConversation() })
  expect(scrollTo).toHaveBeenLastCalledWith({ top: 300, behavior: 'instant' })
  expect(arkmeUi.getSnapshot().selectedSource).toEqual(selected)
  expect(mocks.callArkme.mock.calls.some(([operation]) => operation === 'source.mark-read')).toBe(false)
})


it('does not unmount a row between a new-message sourceRef and its visibility receipt', async () => {
  const original = { ...source, latestSequence: 10, unreadCount: 0, avatarRef: 'same-avatar' }
  await act(async () => { arkmeChatDirectory.applyHostPage({ directory: 'root', items: [original], hasMore: false,
    projection: { revision: 1, phase: 'complete', cachedAtMillis: 1, bots: [], visibility: [
      { entryKind: 'source', entryRef: original.sourceRef, hidden: false },
    ] } }) })
  const firstRow = renderer!.root.findByProps({ 'data-arkme-directory-row': 'source' })
  mocks.callArkme.mockClear()
  const received = { ...original, sourceRef: 'new-message-capability', latestSequence: 11, unreadCount: 1, activeAtMillis: 101 }
  await act(async () => { arkmeChatDirectory.upsert(received) })
  expect(renderer!.root.findByProps({ 'data-arkme-directory-row': 'source' })).toBe(firstRow)
  expect(arkmeChatDirectory.totalBadgeUnreadCount()).toBe(1)
  expect(mocks.callArkme.mock.calls.some(([operation]) => operation === 'conversation.directory.visibility.query')).toBe(false)
  await act(async () => { arkmeChatDirectory.applyHostPage({ directory: 'root', items: [received], hasMore: false,
    projection: { revision: 2, phase: 'complete', cachedAtMillis: 2, bots: [], visibility: [
      { entryKind: 'source', entryRef: received.sourceRef, hidden: false },
    ] } }) })
  expect(renderer!.root.findByProps({ 'data-arkme-directory-row': 'source' })).toBe(firstRow)
})

it('keeps a Bot opened before the Host directory snapshot in the same row-and-total owner', async () => {
  mocks.callArkme.mockImplementation(async (operation: string, params: { botRefs?: string[]; sourceRefs?: string[] }) => {
    if (operation === 'conversation.directory.visibility.query') return { items: [
      ...(params.sourceRefs ?? []).map(entryRef => ({ entryKind: 'source', entryRef, hidden: false })),
      ...(params.botRefs ?? []).map(entryRef => ({ entryKind: 'bot', entryRef, hidden: false })),
    ] }
    return {}
  })
  await act(async () => { arkmeUi.openBotConversation({ botRef: 'early-bot', directoryKey: 'stable-early-bot', name: 'Early Bot', provider: 'openclaw', description: '', status: 'offline', directChatAvailable: true, unreadCount: 2 }) })
  expect(renderer!.root.findAllByProps({ role: 'treeitem' }).some(node => node.props['aria-label'] === 'Early Bot，2 条未读')).toBe(true)
  expect(arkmeChatDirectory.totalBadgeUnreadCount()).toBe(2)
})

it('formats timestamps only for mounted directory rows, including an offscreen selection', async () => {
  vi.stubGlobal('IntersectionObserver', class { observe() {} disconnect() {} })
  const rows = Array.from({ length: 1_000 }, (_, index) => ({
    ...source, sourceRef: `large-${index}`, sourceKey: `large-key-${index}`,
    displayName: `Large ${index}`, activeAtMillis: Date.now() - index * 1_000,
  }))
  const Original = Intl.DateTimeFormat
  const format = vi.spyOn(Intl, 'DateTimeFormat').mockImplementation(function (...args) { return new Original(...args) })
  await act(async () => { arkmeChatDirectory.publish(rows) })
  expect(renderer!.root.findAllByProps({ 'data-arkme-directory-row': 'source' })).toHaveLength(20)
  expect(format.mock.calls.length).toBeLessThan(100)
  format.mockClear()
  await act(async () => { arkmeUi.selectSource(rows[801]!) })
  expect(renderer!.root.findAllByProps({ 'data-arkme-directory-row': 'source' })).toHaveLength(40)
  expect(renderer!.root.findAllByProps({ role: 'treeitem' }).some(row => row.props['aria-label'] === 'Large 801')).toBe(true)
  expect(format.mock.calls.length).toBeLessThan(200)
})

it('shows reaction dismiss action in conversation context menu only when unread reactions exist and marks them read', async () => {
  await openMenu()
  expect(renderer!.root.findAllByProps({ role: 'menuitem' }).some(node => String(node.props['aria-label']).includes('表态'))).toBe(false)

  const unreadReaction = {
    id: 'a'.repeat(64),
    revision: 2,
    actorUserId: 9,
    actorName: '同事',
    sourceKey: source.sourceKey!,
    itemUid: 'msg-1',
    recordOwnerUserId: 1,
    sendAtMillis: 100,
    text: '原消息',
    selections: [{ key: 'b'.repeat(64), expression: { text: '收到' }, at: 200 }],
  }
  const forSource = vi.spyOn(reactionNotifications, 'forSource').mockImplementation((_scope, key) => key === source.sourceKey ? [unreadReaction] : [])
  const hasMore = vi.spyOn(reactionNotifications, 'hasMoreForScope').mockReturnValue(false)
  const seen = vi.spyOn(reactionNotifications, 'seen').mockResolvedValue({ acknowledged: 1, failed: 0 })
  try {
    await openMenu()
    const clearItem = renderer!.root.findAllByProps({ role: 'menuitem' }).find(node => node.props['aria-label'] === '表态全部已读（1）')
    expect(clearItem).toBeDefined()
    await act(async () => { clearItem!.props.onClick() })
    expect(seen).toHaveBeenCalledWith('test:7001', [unreadReaction])
    expect(renderer!.root.findByProps({ role: 'status' }).children).toEqual(['已将当前会话表态标为已读'])
  } finally {
    forSource.mockRestore()
    hasMore.mockRestore()
    seen.mockRestore()
  }
})
