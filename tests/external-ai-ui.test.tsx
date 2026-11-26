import { act, create, type ReactTestRenderer } from 'react-test-renderer'
import { afterEach, expect, it, vi } from 'vitest'
import { ArkmeExternalAi, CLAUDE_CONNECTORS_URL, WORKBUDDY_CONNECTOR_URL, type ArkmeExternalAiDesktopBridge } from '../src/client/ArkmeExternalAi.js'
import { callArkme } from '../src/client/api.js'
import { stopWatchingWorkBuddyAuthorization, watchWorkBuddyAuthorization, WORKBUDDY_AUTHORIZATION_STATUS } from '../src/client/workbuddy-authorization.js'

vi.mock('../src/client/api.js', () => ({ callArkme: vi.fn() }))
// Vitest stubs CSS imports in Node. Use a sentinel to check runtime style registration.
vi.mock('../src/client/external-ai.css?inline', () => ({ default: 'external-ai-css-sentinel' }))
afterEach(() => { stopWatchingWorkBuddyAuthorization(); vi.useRealTimers(); vi.unstubAllGlobals(); vi.resetAllMocks() })

function surfaces(foreground = true, openConnector?: () => Promise<string>, externalAi?: ArkmeExternalAiDesktopBridge) {
  const browser = new EventTarget()
  Object.assign(browser, {
    arkmeWorkBuddy: openConnector ? { openConnector } : undefined,
    arkmeExternalAi: externalAi,
    open: vi.fn(),
  })
  const doc = Object.assign(new EventTarget(), { visibilityState: foreground ? 'visible' : 'hidden', hasFocus: () => foreground })
  vi.stubGlobal('window', browser)
  vi.stubGlobal('document', doc)
  return browser
}

it('detects a delayed WorkBuddy grant without refresh and revokes only after confirmation', async () => {
  vi.useFakeTimers()
  const id = 'a'.repeat(43)
  const manageUrl = 'https://openapi.jotmo.cc/oauth/connections'
  const browser = surfaces()
  const blank = { grants: [], manageUrl }
  vi.mocked(callArkme).mockResolvedValueOnce(blank).mockResolvedValueOnce(blank)
    .mockResolvedValueOnce({ grants: [{ id, platform: 'workbuddy', approvedAt: new Date().toISOString() }], manageUrl })
    .mockResolvedValueOnce(undefined)
  let ui!: ReactTestRenderer
  await act(async () => { ui = create(<ArkmeExternalAi accountScope="prod:42" displayName="林小满" onClose={() => {}} />) })
  const button = (label: string) => ui.root.findAllByType('button').find(node => node.props.children === label || node.props['aria-label'] === label)!
  expect(button('刷新连接状态')).toBeUndefined()
  act(() => button('连接 WorkBuddy').props.onClick())
  const launch = ui.root.findByProps({ href: WORKBUDDY_CONNECTOR_URL })
  expect(launch.props.target).toBe('_blank')
  act(() => launch.props.onClick())
  await act(async () => { browser.dispatchEvent(new Event('focus')) })
  expect(JSON.stringify(ui.toJSON())).toContain('等待 WorkBuddy 授权')
  await act(async () => { await vi.advanceTimersByTimeAsync(2_500) })
  expect(JSON.stringify(ui.toJSON())).toContain('WorkBuddy 已连接')
  expect(ui.root.findByType('dialog').props['data-view']).toBe('workbuddy')
  expect(button('解除连接')).toBeUndefined()
  const summary = () => ui.root.findByProps({ 'aria-controls': 'arkme-external-ai-grant-list' })
  expect(summary().props['aria-expanded']).toBe(false)
  expect(summary().findByType('small').props.children).toContain(1)
  expect(summary().findByProps({ className: 'arkme-external-ai-grant-date' }).props.children).toMatch(/^最近授权于 /)
  act(() => summary().props.onClick())
  expect(summary().props['aria-expanded']).toBe(true)
  act(() => button('解除连接').props.onClick())
  expect(callArkme).toHaveBeenCalledTimes(3)
  await act(async () => { button('确认解除连接').props.onClick() })
  expect(callArkme).toHaveBeenLastCalledWith('external-ai.grants.revoke', { expectedAccountScope: 'prod:42', id }, expect.any(AbortSignal))
  expect(button('解除连接')).toBeUndefined()
  act(() => ui.unmount())
})

it('reports a new grant in the background even after settings are closed', async () => {
  vi.useFakeTimers()
  const id = 'b'.repeat(43)
  const old = { id: 'a'.repeat(43), platform: 'workbuddy', approvedAt: new Date().toISOString() }
  const fresh = { id, platform: 'workbuddy', approvedAt: new Date().toISOString() }
  const manageUrl = 'https://openapi.jotmo.cc/oauth/connections'
  const browser = surfaces()
  const showWorkBuddyConnected = vi.fn(async () => ({ shown: true }))
  Object.assign(browser, { arkmeDesktopNotifications: {
    isWindowForeground: () => false, showWorkBuddyConnected, show: vi.fn(), onActivated: vi.fn(),
  } })
  const listener = vi.fn()
  browser.addEventListener(WORKBUDDY_AUTHORIZATION_STATUS, listener)
  vi.mocked(callArkme).mockResolvedValueOnce({ grants: [old], manageUrl })
    .mockResolvedValueOnce({ grants: [old], manageUrl })
    .mockResolvedValueOnce({ grants: [old, fresh], manageUrl })
  let ui!: ReactTestRenderer
  await act(async () => { ui = create(<ArkmeExternalAi accountScope="prod:42" displayName="林小满" onClose={() => {}} />) })
  act(() => ui.root.findAllByType('button').find(node => node.props.children === '管理')!.props.onClick())
  act(() => ui.root.findByProps({ href: WORKBUDDY_CONNECTOR_URL }).props.onClick())
  act(() => ui.unmount())
  await vi.advanceTimersByTimeAsync(12_000)
  expect(listener.mock.calls.map(([event]) => (event as CustomEvent).detail)).toMatchObject([
    { state: 'pending', accountScope: 'prod:42' },
    { state: 'connected', accountScope: 'prod:42', foreground: false, grant: { id } },
  ])
  expect(showWorkBuddyConnected).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
    activation: { kind: 'workbuddy-grant', accountScope: 'prod:42', grantId: id },
  }))
  expect(callArkme).toHaveBeenCalledTimes(3)
})

it('fetches one page per poll and stops fetching after the deadline', async () => {
  vi.useFakeTimers()
  const browser = surfaces()
  const next = 'b'.repeat(43)
  vi.mocked(callArkme).mockResolvedValue({ grants: [], next, manageUrl: 'https://openapi.jotmo.cc/oauth/connections' })
  watchWorkBuddyAuthorization('prod:42')
  await vi.advanceTimersByTimeAsync(2_500)
  expect(callArkme).toHaveBeenCalledTimes(1)
  await vi.advanceTimersByTimeAsync(2_500)
  expect(callArkme).toHaveBeenCalledTimes(2)
  expect(callArkme).toHaveBeenLastCalledWith('external-ai.grants.list', {
    expectedAccountScope: 'prod:42', after: next,
  }, expect.any(AbortSignal))
  browser.dispatchEvent(new Event('focus'))
  expect(callArkme).toHaveBeenCalledTimes(2)
  await vi.advanceTimersByTimeAsync(85_000)
  expect(callArkme).toHaveBeenCalledTimes(35)
  await vi.advanceTimersByTimeAsync(30_000)
  expect(callArkme).toHaveBeenCalledTimes(35)
})

it('keeps the WorkBuddy TEST guide on the TEST MCP endpoint', async () => {
  vi.useFakeTimers()
  const launch = vi.fn(async () => 'handed-off')
  surfaces(true, launch)
  const writeText = vi.fn(async () => undefined)
  vi.stubGlobal('navigator', { clipboard: { writeText } })
  vi.mocked(callArkme).mockResolvedValue({ grants: [], manageUrl: 'https://jotmo-openapi.senguo.me/oauth/connections' })
  let ui!: ReactTestRenderer
  await act(async () => { ui = create(<ArkmeExternalAi accountScope="test:42" displayName="测试用户" onClose={() => {}} />) })
  const button = (label: string) => ui.root.findAllByType('button').find(node => node.props.children === label || node.props['aria-label'] === label)!
  act(() => button('连接 WorkBuddy').props.onClick())
  expect(ui.root.findAllByProps({ href: WORKBUDDY_CONNECTOR_URL })).toHaveLength(0)
  await act(async () => { button('复制 TEST MCP 地址').props.onClick() })
  expect(writeText).toHaveBeenCalledExactlyOnceWith('https://jotmo-openapi.senguo.me/mcp')
  expect(launch).not.toHaveBeenCalled()
  await act(async () => { await vi.advanceTimersByTimeAsync(90_000) })
  expect(JSON.stringify(ui.toJSON())).toContain('暂未检测到新授权')
  act(() => ui.unmount())
})

it('opens and expands the exact WorkBuddy record from notification navigation', async () => {
  surfaces()
  const id = 'a'.repeat(43)
  vi.mocked(callArkme).mockResolvedValue({
    grants: [{ id, platform: 'workbuddy', approvedAt: new Date().toISOString() }],
    manageUrl: 'https://openapi.jotmo.cc/oauth/connections',
  })
  let ui!: ReactTestRenderer
  await act(async () => {
    ui = create(<ArkmeExternalAi accountScope="prod:42" workBuddyGrantId={id} displayName="林小满" onClose={() => {}} />)
  })
  expect(ui.root.findByType('dialog').props['data-view']).toBe('workbuddy')
  expect(ui.root.findByProps({ 'data-workbuddy-grant-target': '' })).toBeDefined()
  expect(ui.root.findByProps({ 'aria-controls': 'arkme-external-ai-grant-list' }).props['aria-expanded']).toBe(true)
  act(() => ui.unmount())
})

it('installs external AI dialog styling through the DSH redesign stylesheet', async () => {
  const style = { dataset: {}, textContent: '', remove: vi.fn() }
  const append = vi.fn()
  vi.stubGlobal('document', { querySelector: () => null, createElement: () => style, head: { append } })
  const { installArkmeRedesignStyles } = await import('../src/client/redesign/styles.js')
  const dispose = installArkmeRedesignStyles()
  expect(append).toHaveBeenCalledWith(style)
  expect(style.textContent).toContain('external-ai-css-sentinel')
  dispose()
  expect(style.remove).toHaveBeenCalledOnce()
})

it.each(['handed-off', 'share-page', 'unavailable'] as const)('keeps %s distinct from confirmed authorization', async result => {
  const openConnector = vi.fn(async () => result)
  const browser = surfaces(true, openConnector)
  vi.mocked(callArkme).mockResolvedValue({ grants: [], manageUrl: 'https://openapi.jotmo.cc/oauth/connections' })
  let ui!: ReactTestRenderer
  await act(async () => { ui = create(<ArkmeExternalAi accountScope="prod:42" displayName="林小满" onClose={() => {}} />) })
  act(() => ui.root.findAllByType('button').find(node => node.props['aria-label'] === '连接 WorkBuddy')!.props.onClick())
  await act(async () => { ui.root.findByProps({ className: 'arkme-external-ai-primary' }).props.onClick() })
  expect(openConnector).toHaveBeenCalledOnce()
  expect(JSON.stringify(ui.toJSON())).not.toContain('WorkBuddy 已连接')
  expect(ui.root.findAllByProps({ href: WORKBUDDY_CONNECTOR_URL }).length).toBe(result === 'unavailable' ? 1 : 0)
  await act(async () => { browser.dispatchEvent(new Event('focus')); browser.dispatchEvent(new Event('focus')) })
  expect(callArkme).toHaveBeenCalledTimes(2)
  act(() => ui.unmount())
})

it('lists WorkBuddy, Codex, Claude, Antigravity (no Other MCP Clients), defaults Claude to installed Claude Code, and supports 1-click native connect', async () => {
  vi.useFakeTimers()
  const writeText = vi.fn(async () => undefined)
  vi.stubGlobal('navigator', { clipboard: { writeText } })
  const connectCodex = vi.fn(async () => ({ status: 'launched' as const }))
  const openClaudeConnectors = vi.fn(async () => ({ status: 'launched' as const }))
  const focusApp = vi.fn(async () => true)
  const detectTools = vi.fn(async () => ({ codexCli: true, claudeCodeCli: true, antigravityApp: true }))
  surfaces(true, undefined, { version: 1, detectTools, connectCodex, openClaudeConnectors, focusApp })

  const manageUrl = 'https://openapi.jotmo.cc/oauth/connections'
  const codexGrantId = 'c'.repeat(43)
  const claudeKeyGrant = { id: 'apikey:0123456789abcdef01234567', platform: 'unknown' as const, clientName: 'Claude Code', approvedAt: new Date().toISOString(), credentialKind: 'api-key' as const }
  const agKeyGrant = { id: 'apikey:fedcba9876543210fedcba98', platform: 'unknown' as const, clientName: 'Antigravity', approvedAt: new Date().toISOString(), credentialKind: 'api-key' as const }
  vi.mocked(callArkme)
    .mockResolvedValueOnce({
      grants: [
        { id: 'a'.repeat(43), platform: 'workbuddy', approvedAt: new Date().toISOString() },
        { id: 'b'.repeat(43), platform: 'claude', approvedAt: new Date().toISOString() },
      ],
      manageUrl,
    })
    .mockResolvedValueOnce({
      grants: [
        { id: 'a'.repeat(43), platform: 'workbuddy', approvedAt: new Date().toISOString() },
        { id: 'b'.repeat(43), platform: 'claude', approvedAt: new Date().toISOString() },
        { id: codexGrantId, platform: 'unknown', clientName: 'Codex', approvedAt: new Date().toISOString() },
      ],
      manageUrl,
    })
    .mockResolvedValueOnce({ grant: claudeKeyGrant })
    .mockResolvedValueOnce({
      grants: [
        { id: 'a'.repeat(43), platform: 'workbuddy', approvedAt: new Date().toISOString() },
        { id: 'b'.repeat(43), platform: 'claude', approvedAt: new Date().toISOString() },
        { id: codexGrantId, platform: 'unknown', clientName: 'Codex', approvedAt: new Date().toISOString() },
        claudeKeyGrant,
      ],
      manageUrl,
    })
    .mockResolvedValueOnce({ grant: agKeyGrant })
    .mockResolvedValueOnce({
      grants: [
        { id: 'a'.repeat(43), platform: 'workbuddy', approvedAt: new Date().toISOString() },
        { id: 'b'.repeat(43), platform: 'claude', approvedAt: new Date().toISOString() },
        { id: codexGrantId, platform: 'unknown', clientName: 'Codex', approvedAt: new Date().toISOString() },
        claudeKeyGrant,
        agKeyGrant,
      ],
      manageUrl,
    })

  let ui!: ReactTestRenderer
  await act(async () => { ui = create(<ArkmeExternalAi accountScope="prod:42" displayName="林小满" onClose={() => {}} />) })
  expect(detectTools).toHaveBeenCalledOnce()
  expect(ui.root.findAllByType('strong').map(element => element.props.children)).toEqual([
    'WorkBuddy', 'Codex', 'Claude', 'Antigravity（反重力）', '豆包', 'Today AI',
  ])
  expect(JSON.stringify(ui.toJSON())).not.toContain('其他 MCP 客户端')

  // 1) Codex legacy fallback still works
  act(() => ui.root.findByProps({ 'aria-label': '连接 Codex' }).props.onClick())
  await act(async () => { ui.root.findByProps({ className: 'arkme-external-ai-primary' }).props.onClick() })
  expect(connectCodex).toHaveBeenCalledExactlyOnceWith()
  await act(async () => { await vi.advanceTimersByTimeAsync(2_500) })
  expect(JSON.stringify(ui.toJSON())).toContain('Codex 已连接')

  // 2) Claude auto-selects Claude Code tab when installed -> 1-click native consent -> Approve
  act(() => ui.root.findAllByType('button').find(n => String(n.props.children).includes('返回平台列表'))!.props.onClick())
  act(() => ui.root.findByProps({ 'aria-label': '管理 Claude' }).props.onClick())
  const claudeTabs = ui.root.findAllByProps({ role: 'tab' })
  expect(claudeTabs[0]!.props['aria-selected']).toBe(true) // Claude Code selected automatically!
  act(() => { ui.root.findByProps({ className: 'arkme-external-ai-primary' }).props.onClick() })
  expect(JSON.stringify(ui.toJSON())).toContain('允许 Claude Code 通过即我 MCP 使用你的账号能力')
  await act(async () => {
    ui.root.findAllByType('button').find(n => n.props.children === '同意授权')!.props.onClick()
  })
  expect(callArkme).toHaveBeenCalledWith('external-ai.local-client.connect', { expectedAccountScope: 'prod:42', target: 'claude-code' })
  expect(JSON.stringify(ui.toJSON())).toContain('Claude 已连接')

  // Also test Claude Web tab copy & open
  act(() => claudeTabs[1]!.props.onClick())
  await act(async () => { ui.root.findByProps({ className: 'arkme-external-ai-primary' }).props.onClick() })
  expect(writeText).toHaveBeenCalledWith('https://openapi.jotmo.cc/mcp')
  expect(openClaudeConnectors).toHaveBeenCalledOnce()
  expect(CLAUDE_CONNECTORS_URL).toBe('https://claude.ai/settings/connectors')

  // 3) Antigravity 1-click native consent -> Approve
  act(() => ui.root.findAllByType('button').find(n => String(n.props.children).includes('返回平台列表'))!.props.onClick())
  act(() => ui.root.findByProps({ 'aria-label': '连接 Antigravity' }).props.onClick())
  act(() => { ui.root.findByProps({ className: 'arkme-external-ai-primary' }).props.onClick() })
  expect(JSON.stringify(ui.toJSON())).toContain('允许 Antigravity 通过即我 MCP 使用你的账号能力')
  await act(async () => {
    ui.root.findAllByType('button').find(n => n.props.children === '同意授权')!.props.onClick()
  })
  expect(callArkme).toHaveBeenCalledWith('external-ai.local-client.connect', { expectedAccountScope: 'prod:42', target: 'antigravity' })
  expect(JSON.stringify(ui.toJSON())).toContain('Antigravity 已连接')

  act(() => ui.unmount())
})

it('completes Codex authorization natively in-app using the existing Arkme session (approve & deny)', async () => {
  vi.useFakeTimers()
  const requestId = 'f'.repeat(43)
  const callbackPrefix = 'http://127.0.0.1:54321/callback/nonce42'
  const manageUrl = 'https://openapi.jotmo.cc/oauth/connections'
  const connectCodex = vi.fn(async () => ({ status: 'awaiting-approval' as const, requestId, callbackPrefix }))
  const waitCodexCompletion = vi.fn(async () => ({ status: 'connected' as const }))
  const cancelCodexConnect = vi.fn(async () => true)
  const detectTools = vi.fn(async () => ({ codexCli: true, claudeCodeCli: false, cursorApp: false, vscodeCli: false }))
  surfaces(true, undefined, { version: 1, detectTools, connectCodex, waitCodexCompletion, cancelCodexConnect })

  const pendingDetails = {
    nickname: '林小满',
    scope: 'mcp:full',
    platform: 'unknown' as const,
    clientName: 'Codex',
    clientVerified: false,
    workBuddyMarket: false,
  }
  const codexGrant = { id: requestId, platform: 'unknown' as const, clientName: 'Codex', approvedAt: new Date().toISOString() }

  vi.mocked(callArkme)
    .mockResolvedValueOnce({ grants: [], manageUrl }) // initial load
    .mockResolvedValueOnce(pendingDetails) // external-ai.oauth.request (1st attempt: deny)
    .mockResolvedValueOnce({ approved: false, callbackDelivered: false }) // external-ai.oauth.decide (deny)
    .mockResolvedValueOnce(pendingDetails) // external-ai.oauth.request (2nd attempt: approve)
    .mockResolvedValueOnce({ approved: true, callbackDelivered: true }) // external-ai.oauth.decide (approve)
    .mockResolvedValueOnce({ grants: [codexGrant], manageUrl }) // post-approve load

  let ui!: ReactTestRenderer
  await act(async () => { ui = create(<ArkmeExternalAi accountScope="prod:42" displayName="林小满" onClose={() => {}} />) })
  act(() => ui.root.findByProps({ 'aria-label': '连接 Codex' }).props.onClick())

  // 1) Click one-click connect -> shows native confirmation card -> click Deny
  await act(async () => { ui.root.findByProps({ className: 'arkme-external-ai-primary' }).props.onClick() })
  expect(connectCodex).toHaveBeenCalledTimes(1)
  expect(JSON.stringify(ui.toJSON())).toContain('林小满')
  expect(JSON.stringify(ui.toJSON())).toContain('使用即我当前提供的全部公开 MCP 工具')
  await act(async () => {
    ui.root.findAllByType('button').find(n => n.props.children === '拒绝')!.props.onClick()
  })
  expect(callArkme).toHaveBeenCalledWith('external-ai.oauth.decide', {
    expectedAccountScope: 'prod:42',
    id: requestId,
    approve: false,
    scope: 'mcp:full',
    expectedCallbackPrefix: callbackPrefix,
  })
  expect(cancelCodexConnect).toHaveBeenCalledWith(requestId)
  expect(JSON.stringify(ui.toJSON())).toContain('已取消本次 Codex 授权')

  // 2) Click one-click connect again -> click Approve -> waits for CLI -> reloads grants -> shows Codex 已连接
  await act(async () => { ui.root.findByProps({ className: 'arkme-external-ai-primary' }).props.onClick() })
  await act(async () => {
    ui.root.findAllByType('button').find(n => n.props.children === '同意授权')!.props.onClick()
  })
  expect(callArkme).toHaveBeenCalledWith('external-ai.oauth.decide', {
    expectedAccountScope: 'prod:42',
    id: requestId,
    approve: true,
    scope: 'mcp:full',
    expectedCallbackPrefix: callbackPrefix,
  })
  expect(waitCodexCompletion).toHaveBeenCalledExactlyOnceWith(requestId)
  expect(JSON.stringify(ui.toJSON())).toContain('Codex 已连接')
  expect(JSON.stringify(ui.toJSON())).toContain('授权记录')

  act(() => ui.unmount())
})

it('focuses Arkme automatically when a new external AI grant completes while in the background', async () => {
  vi.useFakeTimers()
  const focusApp = vi.fn(async () => true)
  surfaces(false, undefined, { version: 1, focusApp })
  const manageUrl = 'https://openapi.jotmo.cc/oauth/connections'
  const grantId = 'e'.repeat(43)
  vi.mocked(callArkme)
    .mockResolvedValueOnce({ grants: [], manageUrl })
    .mockResolvedValueOnce({ grants: [{ id: grantId, platform: 'claude', approvedAt: new Date().toISOString() }], manageUrl })

  let ui!: ReactTestRenderer
  await act(async () => { ui = create(<ArkmeExternalAi accountScope="prod:42" displayName="林小满" onClose={() => {}} />) })
  act(() => ui.root.findByProps({ 'aria-label': '连接 Claude' }).props.onClick())
  await act(async () => { ui.root.findAllByType('button').find(n => String(n.props.children).includes('仅复制地址'))!.props.onClick() })
  await act(async () => { await vi.advanceTimersByTimeAsync(2_500) })
  expect(focusApp).toHaveBeenCalledOnce()
  expect(JSON.stringify(ui.toJSON())).toContain('Claude 已连接')
  act(() => ui.unmount())
})
