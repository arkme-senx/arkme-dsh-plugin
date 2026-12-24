import { act, create, type ReactTestRenderer } from 'react-test-renderer'
import { afterEach, expect, it, vi } from 'vitest'
import { ArkmeExternalAi, CLAUDE_CONNECTORS_URL, TODAY_DOWNLOAD_URL, WORKBUDDY_CONNECTOR_URL, type ArkmeExternalAiDesktopBridge } from '../src/client/ArkmeExternalAi.js'
import { ArkmeClientError, callArkme } from '../src/client/api.js'
import {
  isWatchingExternalAiAuthorization, stopWatchingWorkBuddyAuthorization, watchExternalAiAuthorization,
  watchWorkBuddyAuthorization, WORKBUDDY_AUTHORIZATION_STATUS,
} from '../src/client/workbuddy-authorization.js'

vi.mock('../src/client/api.js', async () => {
  const { ArkmeClientError: RealArkmeClientError } = await import('../src/sdk/index.js')
  return { callArkme: vi.fn(), ArkmeClientError: RealArkmeClientError }
})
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
    expectedAccountScope: 'prod:42', after: next, oauthOnly: true,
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
    'WorkBuddy', 'Codex', 'Claude', 'Antigravity（反重力）', 'Today AI', '豆包',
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
  expect(callArkme).toHaveBeenCalledWith('external-ai.local-client.connect', { expectedAccountScope: 'prod:42', target: 'claude-code' }, expect.any(AbortSignal))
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
  expect(callArkme).toHaveBeenCalledWith('external-ai.local-client.connect', { expectedAccountScope: 'prod:42', target: 'antigravity' }, expect.any(AbortSignal))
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

it('shares one OAuth poller across concurrent targets, ignores API keys, honors real ArkmeClientError 60s Retry-After, and recovers after network errors', async () => {
  vi.useFakeTimers()
  const browser = surfaces()
  const events: unknown[] = []
  browser.addEventListener(WORKBUDDY_AUTHORIZATION_STATUS, event => {
    events.push((event as CustomEvent).detail)
  })
  const manageUrl = 'https://openapi.jotmo.cc/oauth/connections'
  const claudeApiKey = {
    id: 'apikey:0123456789abcdef01234567',
    platform: 'unknown' as const,
    clientName: 'Claude Code',
    approvedAt: new Date().toISOString(),
    credentialKind: 'api-key' as const,
  }
  const claudeOAuth = {
    id: 'c'.repeat(43),
    platform: 'claude' as const,
    approvedAt: new Date().toISOString(),
  }
  const workbuddyOAuth = {
    id: 'w'.repeat(43),
    platform: 'workbuddy' as const,
    approvedAt: new Date().toISOString(),
  }

  vi.mocked(callArkme)
    .mockResolvedValueOnce({ grants: [claudeApiKey], manageUrl }) // shared tick 1: api-key must NOT match Claude OAuth
    .mockRejectedValueOnce(new ArkmeClientError({
      code: 'external-ai-rate-limited',
      message: '请求过于频繁，请稍后再试',
      retryable: true,
      retryAfterMillis: 60_000,
    })) // shared tick 2: real ArkmeClientError 429 with 60s Retry-After!
    .mockRejectedValueOnce(new Error('transient network drop')) // shared tick 3 (at +60s): ordinary network error must NOT stall poller!
    .mockResolvedValueOnce({ grants: [claudeApiKey, claudeOAuth], manageUrl }) // shared tick 4 (+2.5s): Claude resolves, WorkBuddy continues!
    .mockResolvedValueOnce({ grants: [claudeApiKey, claudeOAuth, workbuddyOAuth], manageUrl }) // shared tick 5: WorkBuddy resolves!

  // Watching 3 concurrent targets on the SAME account must issue only 1 shared OAuth request per interval!
  watchExternalAiAuthorization('prod:42', 'workbuddy')
  watchExternalAiAuthorization('prod:42', 'claude')
  watchExternalAiAuthorization('prod:42', 'codex')
  expect(isWatchingExternalAiAuthorization('prod:42', 'workbuddy')).toBe(true)
  expect(isWatchingExternalAiAuthorization('prod:42', 'claude')).toBe(true)
  expect(isWatchingExternalAiAuthorization('prod:42', 'codex')).toBe(true)

  await vi.advanceTimersByTimeAsync(2_500)
  expect(callArkme).toHaveBeenCalledTimes(1)
  expect(events.some(e => (e as { state?: string }).state === 'connected')).toBe(false)

  // Tick 2 triggers real ArkmeClientError 60s backoff
  await vi.advanceTimersByTimeAsync(2_500)
  expect(callArkme).toHaveBeenCalledTimes(2)

  // Advancing 55s must issue ZERO polls because full 60s Retry-After is honored
  await vi.advanceTimersByTimeAsync(55_000)
  expect(callArkme).toHaveBeenCalledTimes(2)

  // At 60s, tick 3 hits transient network error -> poller recovers after 2.5s instead of stalling!
  await vi.advanceTimersByTimeAsync(5_000)
  expect(callArkme).toHaveBeenCalledTimes(3)

  await vi.advanceTimersByTimeAsync(2_500)
  expect(callArkme).toHaveBeenCalledTimes(4)
  expect(events).toContainEqual(expect.objectContaining({ state: 'connected', target: 'claude', grant: { ...claudeOAuth } }))
  expect(isWatchingExternalAiAuthorization('prod:42', 'claude')).toBe(false)
  expect(isWatchingExternalAiAuthorization('prod:42', 'workbuddy')).toBe(true)

  await vi.advanceTimersByTimeAsync(2_500)
  expect(callArkme).toHaveBeenCalledTimes(5)
  expect(events).toContainEqual(expect.objectContaining({ state: 'connected', target: 'workbuddy', grant: { ...workbuddyOAuth } }))
  expect(isWatchingExternalAiAuthorization('prod:42', 'workbuddy')).toBe(false)
  expect(isWatchingExternalAiAuthorization('prod:42', 'codex')).toBe(true)
})

it('discards stale Codex handshake on view switch, forces fresh reload over in-flight load, handles partial/cleanup warnings, and checks custom URL / manual fallback', async () => {
  const manageUrl = 'https://openapi.jotmo.cc/oauth/connections'
  const requestId = 'f'.repeat(43)
  const callbackPrefix = 'http://127.0.0.1:54321/callback/nonce99'

  let resolveCodex!: (v: { status: 'awaiting-approval'; requestId: string; callbackPrefix: string }) => void
  const connectCodex = vi.fn(() => new Promise<{ status: 'awaiting-approval'; requestId: string; callbackPrefix: string }>(resolve => { resolveCodex = resolve }))
  const cancelCodexConnect = vi.fn(async () => true)
  const detectTools = vi.fn(async () => ({
    codexCli: true,
    claudeCodeCli: true,
    antigravityApp: true,
    codexMcpUrl: 'https://openapi.jotmo.cc/mcp',
  }))
  surfaces(true, undefined, { version: 1, detectTools, connectCodex, cancelCodexConnect })

  const agKeyGrant = {
    id: 'apikey:fedcba9876543210fedcba98',
    platform: 'unknown' as const,
    clientName: 'Antigravity',
    approvedAt: new Date().toISOString(),
    credentialKind: 'api-key' as const,
  }

  let resolveStaleLoad!: (v: unknown) => void
  let loadCalls = 0
  vi.mocked(callArkme).mockImplementation(((op: string, _params?: unknown, signal?: AbortSignal) => {
    if (op === 'external-ai.grants.list') {
      loadCalls += 1
      if (loadCalls === 1) return Promise.resolve({ grants: [], manageUrl, apiKeyLoadFailed: true })
      if (loadCalls === 2) {
        return new Promise((resolve, reject) => {
          resolveStaleLoad = resolve
          signal?.addEventListener('abort', () => reject(new Error('aborted')))
        })
      }
      return Promise.resolve({ grants: [agKeyGrant], manageUrl, apiKeyManageUrl: 'https://openapi.jotmo.cc/console' })
    }
    if (op === 'external-ai.local-client.connect') {
      return Promise.resolve({ grant: agKeyGrant })
    }
    if (op === 'external-ai.grants.revoke') {
      return Promise.resolve({ revoked: true, localCleanupFailed: true, cleanupTarget: 'antigravity' })
    }
    return Promise.resolve(undefined)
  }) as never)

  let ui!: ReactTestRenderer
  await act(async () => { ui = create(<ArkmeExternalAi accountScope="prod:42" displayName="林小满" onClose={() => {}} />) })

  // F06: apiKeyLoadFailed surfaces explicit alert
  expect(JSON.stringify(ui.toJSON())).toContain('本机专属连接密钥状态暂时无法读取')

  // F12: start Codex handshake, then navigate away before it resolves -> stale outcome cancelled and never shown
  act(() => ui.root.findByProps({ 'aria-label': '连接 Codex' }).props.onClick())
  act(() => { void ui.root.findByProps({ className: 'arkme-external-ai-primary' }).props.onClick() })
  act(() => ui.root.findAllByType('button').find(n => String(n.props.children).includes('返回平台列表'))!.props.onClick())
  await act(async () => {
    resolveCodex({ status: 'awaiting-approval', requestId, callbackPrefix })
    await Promise.resolve()
  })
  expect(cancelCodexConnect).toHaveBeenCalledWith(requestId)
  expect(JSON.stringify(ui.toJSON())).not.toContain('确认授权')

  // F17: Antigravity manual fallback shows Authorization header template and /console link
  act(() => ui.root.findByProps({ 'aria-label': '连接 Antigravity' }).props.onClick())
  expect(JSON.stringify(ui.toJSON())).toContain('Bearer <YOUR_ARKME_API_KEY>')
  expect(ui.root.findAllByProps({ href: 'https://openapi.jotmo.cc/console' }).length).toBeGreaterThanOrEqual(1)

  // F13: Trigger a slow focus reload, then approve Antigravity connect -> forced reload aborts stale load and keeps fresh grant
  window.dispatchEvent(new Event('focus'))
  act(() => ui.root.findByProps({ className: 'arkme-external-ai-primary' }).props.onClick())
  await act(async () => {
    ui.root.findAllByType('button').find(n => n.props.children === '同意授权')!.props.onClick()
  })
  resolveStaleLoad({ grants: [], manageUrl })
  await act(async () => { await Promise.resolve() })
  expect(JSON.stringify(ui.toJSON())).toContain('Antigravity 已连接')
  expect(JSON.stringify(ui.toJSON())).toContain('授权记录')

  // F07: Revoke with localCleanupFailed surfaces warning + idempotent retry button
  act(() => ui.root.findByProps({ 'aria-controls': 'arkme-external-ai-grant-list' }).props.onClick())
  act(() => ui.root.findAllByType('button').find(n => n.props.children === '解除连接')!.props.onClick())
  await act(async () => {
    ui.root.findAllByType('button').find(n => n.props.children === '确认解除连接')!.props.onClick()
  })
  expect(JSON.stringify(ui.toJSON())).toContain('未能自动清理本机配置文件')
  const retryBtn = ui.root.findAllByType('button').find(n => n.props.children === '重试清理本地配置')
  expect(retryBtn).toBeDefined()

  vi.mocked(callArkme).mockResolvedValueOnce({ revoked: true })
  await act(async () => { retryBtn!.props.onClick() })
  expect(JSON.stringify(ui.toJSON())).toContain('已清理本机配置文件中的失效授权')
  act(() => ui.unmount())
})

it('disables one-click Codex until runtime URL is confirmed (R2-F07), preserves metadata on load more (R2-F08), cancels stale legacy fallback (R2-F10), isolates revoke from force reload (R2-F11), and parses real ArkmeClientError codes (R2-F06)', async () => {
  let resolveInitialLoad!: (v: unknown) => void
  const cancelCodexConnect = vi.fn(async () => true)
  let resolveLegacyCodex!: (v: { status: 'launched'; sessionId: string }) => void
  const connectCodex = vi.fn(() => new Promise<{ status: 'launched'; sessionId: string }>(resolve => { resolveLegacyCodex = resolve }))
  const detectTools = vi.fn(async () => ({
    codexCli: true,
    claudeCodeCli: false,
    antigravityApp: true,
    codexMcpUrl: 'https://openapi.jotmo.cc/mcp',
  }))
  surfaces(true, undefined, { version: 1, detectTools, connectCodex, cancelCodexConnect })

  const nextCursor = 'n'.repeat(43)
  const firstGrant = { id: 'a'.repeat(43), platform: 'workbuddy' as const, approvedAt: new Date().toISOString() }
  const secondGrant = { id: 'b'.repeat(43), platform: 'workbuddy' as const, approvedAt: new Date().toISOString() }
  let revokeSignalAborted = false
  let resolveRevoke!: (v: unknown) => void
  let listCalls = 0
  vi.mocked(callArkme).mockImplementation(((op: string, params?: Record<string, unknown>, signal?: AbortSignal) => {
    if (op === 'external-ai.grants.list') {
      listCalls += 1
      if (listCalls === 1) {
        return new Promise(resolve => { resolveInitialLoad = resolve })
      }
      if (params?.after === nextCursor) {
        return Promise.resolve({ grants: [secondGrant], manageUrl: 'https://openapi.jotmo.cc/oauth/connections' })
      }
      return Promise.resolve({ grants: [firstGrant], manageUrl: 'https://openapi.jotmo.cc/oauth/connections' })
    }
    if (op === 'external-ai.local-client.connect') {
      return Promise.reject(new ArkmeClientError({
        code: 'external-ai-config-exists',
        message: 'existing custom config',
        retryable: false,
      }))
    }
    if (op === 'external-ai.grants.revoke') {
      return new Promise(resolve => {
        resolveRevoke = resolve
        signal?.addEventListener('abort', () => { revokeSignalAborted = true })
      })
    }
    return Promise.resolve(undefined)
  }) as never)

  let ui!: ReactTestRenderer
  await act(async () => { ui = create(<ArkmeExternalAi accountScope="prod:42" displayName="林小满" onClose={() => {}} />) })

  // R2-F07: Before Host load resolves, one-click Codex MUST stay disabled even when detectTools returned codexCli: true
  const codexRowBefore = ui.root.findAllByProps({ className: 'arkme-external-ai-row' })[1]!
  expect(codexRowBefore.findAllByProps({ className: 'arkme-external-ai-sub' })).toHaveLength(0)

  // Resolve initial load with matching prod URL + apiKeyLoadFailed + pendingLocalCleanups + next cursor
  await act(async () => {
    resolveInitialLoad({
      grants: [firstGrant],
      next: nextCursor,
      manageUrl: 'https://openapi.jotmo.cc/oauth/connections',
      apiKeyLoadFailed: true,
      pendingLocalCleanups: [{ id: 'apikey:0123456789abcdef01234567', target: 'antigravity' }],
    })
    await Promise.resolve()
  })
  const codexRowAfter = ui.root.findAllByProps({ className: 'arkme-external-ai-row' })[1]!
  expect(codexRowAfter.findAllByProps({ className: 'arkme-external-ai-sub' })).toHaveLength(1)

  // R2-F08: Loading next OAuth page MUST preserve first-page apiKeyLoadFailed & pendingLocalCleanups!
  await act(async () => {
    ui.root.findAllByType('button').find(n => n.props.children === '加载更多')!.props.onClick()
  })
  expect(JSON.stringify(ui.toJSON())).toContain('本机专属连接密钥状态暂时无法读取')

  // R2-F10: Stale legacy browser fallback `{ status: 'launched', sessionId }` after view switch cancels exact sessionId
  act(() => ui.root.findByProps({ 'aria-label': '连接 Codex' }).props.onClick())
  act(() => { void ui.root.findByProps({ className: 'arkme-external-ai-primary' }).props.onClick() })
  act(() => ui.root.findAllByType('button').find(n => String(n.props.children).includes('返回平台列表'))!.props.onClick())
  await act(async () => {
    resolveLegacyCodex({ status: 'launched', sessionId: 'legacy-session-42' })
    await Promise.resolve()
  })
  expect(cancelCodexConnect).toHaveBeenCalledWith('legacy-session-42')

  // R2-F06 + R2-F08: Antigravity view still shows pendingLocalCleanups retry AND real ArkmeClientError.body.code shows exact message
  act(() => ui.root.findByProps({ 'aria-label': '连接 Antigravity' }).props.onClick())
  expect(JSON.stringify(ui.toJSON())).toContain('重试清理本地配置')
  act(() => ui.root.findByProps({ className: 'arkme-external-ai-primary' }).props.onClick())
  await act(async () => {
    ui.root.findAllByType('button').find(n => n.props.children === '同意授权')!.props.onClick()
  })
  expect(JSON.stringify(ui.toJSON())).toContain('Antigravity 中已存在自定义或非当前账号/环境的 jotmo 配置')

  // R2-F11 + R3-F05: In-flight revoke is NOT aborted by concurrent focus load, AND stale focus load never resurrects revoked grant
  act(() => ui.root.findAllByType('button').find(n => String(n.props.children).includes('返回平台列表'))!.props.onClick())
  act(() => ui.root.findByProps({ 'aria-label': '管理 WorkBuddy' }).props.onClick())
  act(() => ui.root.findByProps({ 'aria-controls': 'arkme-external-ai-grant-list' }).props.onClick())
  act(() => ui.root.findAllByType('button').find(n => n.props.children === '解除连接')!.props.onClick())
  act(() => { void ui.root.findAllByType('button').find(n => n.props.children === '确认解除连接')!.props.onClick() })
  let resolveStaleFocusLoad!: (v: unknown) => void
  vi.mocked(callArkme).mockImplementationOnce(((op: string) => {
    expect(op).toBe('external-ai.grants.list')
    return new Promise(resolve => { resolveStaleFocusLoad = resolve })
  }) as never)
  window.dispatchEvent(new Event('focus'))
  await act(async () => { await Promise.resolve() })
  expect(revokeSignalAborted).toBe(false)
  await act(async () => { resolveRevoke({ revoked: true }); await Promise.resolve() })
  // Late resolution of stale pre-revoke focus load MUST be ignored!
  await act(async () => {
    resolveStaleFocusLoad({ grants: [firstGrant, secondGrant], manageUrl: 'https://openapi.jotmo.cc/oauth/connections' })
    await Promise.resolve()
  })
  expect(ui.root.findAllByProps({ className: 'arkme-external-ai-grant-meta' })).toHaveLength(1)
  act(() => ui.unmount())
})

it('hides local one-click connect in cloud web mode and displays manual setup directly (R3-F06)', async () => {
  const browser = surfaces()
  Object.assign(browser, { __ARKME_WEB_MODE__: true })
  vi.mocked(callArkme).mockResolvedValueOnce({
    grants: [],
    manageUrl: 'https://openapi.jotmo.cc/oauth/connections',
  })
  let ui!: ReactTestRenderer
  await act(async () => { ui = create(<ArkmeExternalAi accountScope="prod:42" displayName="林小满" onClose={() => {}} />) })

  // Claude Code tab shows manual command directly with NO one-click button
  act(() => ui.root.findByProps({ 'aria-label': '连接 Claude' }).props.onClick())
  act(() => ui.root.findAllByProps({ role: 'tab' })[0]!.props.onClick())
  expect(JSON.stringify(ui.toJSON())).not.toContain('一键连接 Claude Code')
  expect(JSON.stringify(ui.toJSON())).toContain('claude mcp add --transport http --scope user jotmo https://openapi.jotmo.cc/mcp')

  // Antigravity view shows manual JSON + /console link directly with NO one-click button
  act(() => ui.root.findAllByType('button').find(n => String(n.props.children).includes('返回平台列表'))!.props.onClick())
  act(() => ui.root.findByProps({ 'aria-label': '连接 Antigravity' }).props.onClick())
  expect(JSON.stringify(ui.toJSON())).not.toContain('一键连接 Antigravity')
  expect(JSON.stringify(ui.toJSON())).toContain('Bearer <YOUR_ARKME_API_KEY>')
  expect(ui.root.findByProps({ href: 'https://openapi.jotmo.cc/console' })).toBeDefined()
  act(() => ui.unmount())
})

it('disables one-click Codex when desktop bridge codexMcpUrl differs from runtime custom OpenAPI URL (F16)', async () => {
  const connectCodex = vi.fn(async () => ({ status: 'launched' as const }))
  const detectTools = vi.fn(async () => ({
    codexCli: true,
    claudeCodeCli: false,
    antigravityApp: false,
    codexMcpUrl: 'https://openapi.jotmo.cc/mcp',
  }))
  surfaces(true, undefined, { version: 1, detectTools, connectCodex })
  vi.mocked(callArkme).mockResolvedValueOnce({
    grants: [],
    manageUrl: 'https://custom-openapi.example.com/oauth/connections',
  })

  let ui!: ReactTestRenderer
  await act(async () => { ui = create(<ArkmeExternalAi accountScope="prod:42" displayName="林小满" onClose={() => {}} />) })
  expect(JSON.stringify(ui.toJSON())).not.toContain('本机已安装 · 支持一键连接')
  act(() => ui.root.findByProps({ 'aria-label': '连接 Codex' }).props.onClick())
  expect(JSON.stringify(ui.toJSON())).not.toContain('一键连接 Codex')
  expect(JSON.stringify(ui.toJSON())).toContain('https://custom-openapi.example.com/mcp')
  act(() => ui.unmount())
})

it('connects Today AI via Host clipboard API key handoff + Today deep link, enforces fail-closed PROD / pendingRevokes / key-issued copy, and handles web/test/custom/abort modes', async () => {
  const manageUrl = 'https://openapi.jotmo.cc/oauth/connections'
  const todayGrant = {
    id: 'apikey:111122223333444455556666',
    platform: 'unknown' as const,
    clientName: 'Today AI',
    approvedAt: new Date().toISOString(),
    credentialKind: 'api-key' as const,
  }
  const pendingRevokeItem = {
    id: 'apikey:303030303030303030303030',
    target: 'today' as const,
    clientName: 'Today AI',
    createdAt: new Date().toISOString(),
  }
  const openTodayConnector = vi.fn()
    .mockResolvedValueOnce({ status: 'launched' as const })
    .mockResolvedValueOnce({ status: 'not-installed' as const })
  const detectTools = vi.fn(async () => ({
    codexCli: false,
    claudeCodeCli: false,
    antigravityApp: false,
    todayApp: true,
    codexMcpUrl: 'https://openapi.jotmo.cc/mcp',
  }))
  surfaces(true, undefined, { version: 1, detectTools, openTodayConnector })

  vi.mocked(callArkme)
    .mockResolvedValueOnce({ grants: [], manageUrl })
    .mockResolvedValueOnce({ grant: todayGrant })
    .mockResolvedValueOnce({ grants: [todayGrant], manageUrl, apiKeyManageUrl: 'https://openapi.jotmo.cc/console' })
    .mockRejectedValueOnce(new ArkmeClientError({ code: 'external-ai-clipboard-failed', message: 'clipboard failed', retryable: true }))
    .mockRejectedValueOnce(new ArkmeClientError({ code: 'external-ai-clipboard-rollback-pending', message: 'rollback pending', retryable: true }))
    .mockResolvedValueOnce({ grants: [todayGrant], manageUrl, apiKeyManageUrl: 'https://openapi.jotmo.cc/console', pendingRevokes: [pendingRevokeItem] })
    .mockResolvedValueOnce({ revoked: true })
    .mockResolvedValueOnce({ grants: [todayGrant], manageUrl, apiKeyManageUrl: 'https://openapi.jotmo.cc/console' })
    .mockResolvedValueOnce({ revoked: true })

  let ui!: ReactTestRenderer
  await act(async () => { ui = create(<ArkmeExternalAi accountScope="prod:42" displayName="林小满" onClose={() => {}} />) })
  expect(JSON.stringify(ui.toJSON())).toContain('本机已安装 · 支持一键连接')

  // 1) Open Today AI view -> consent -> approve -> Host mints & copies key -> launches Today credentials dialog
  act(() => ui.root.findByProps({ 'aria-label': '连接 Today AI' }).props.onClick())
  act(() => ui.root.findByProps({ className: 'arkme-external-ai-primary' }).props.onClick())
  expect(JSON.stringify(ui.toJSON())).toContain('允许 Today AI 通过即我 MCP 使用你的账号能力')
  await act(async () => {
    ui.root.findAllByType('button').find(n => n.props.children === '同意授权')!.props.onClick()
  })
  expect(callArkme).toHaveBeenCalledWith('external-ai.local-client.connect', { expectedAccountScope: 'prod:42', target: 'today' }, expect.any(AbortSignal))
  expect(openTodayConnector).toHaveBeenCalledTimes(1)
  expect(JSON.stringify(ui.toJSON())).toContain('已生成并复制 Today AI 专属密钥，并已打开 Today 凭据窗口')

  // F06: Header displays '已生成专属密钥' (NOT '已连接'), and platform list displays '已生成密钥'
  expect(JSON.stringify(ui.toJSON())).toContain('已生成专属密钥')
  act(() => ui.root.findAllByType('button').find(n => String(n.props.children).includes('返回平台列表'))!.props.onClick())
  expect(JSON.stringify(ui.toJSON())).toContain('已生成密钥')
  act(() => ui.root.findByProps({ 'aria-label': '管理 Today AI' }).props.onClick())

  // 2) Grant list shows clean 'Today AI' badge (not '(本机)'), offers reopen button & rotate button
  act(() => ui.root.findByProps({ 'aria-controls': 'arkme-external-ai-grant-list' }).props.onClick())
  expect(JSON.stringify(ui.toJSON())).not.toContain('Today AI（本机）')
  expect(ui.root.findByProps({ href: TODAY_DOWNLOAD_URL })).toBeDefined()

  // Reopen Today window when app isn't installed shows clear error
  await act(async () => {
    ui.root.findAllByType('button').find(n => String(n.props.children).includes('打开 Today 凭据窗口'))!.props.onClick()
  })
  expect(openTodayConnector).toHaveBeenCalledTimes(2)
  expect(JSON.stringify(ui.toJSON())).toContain('未检测到本机 Today 客户端')

  // Clipboard failure with confirmed rollback surfaces auto-revoked message
  act(() => ui.root.findByProps({ className: 'arkme-external-ai-primary' }).props.onClick())
  await act(async () => {
    ui.root.findAllByType('button').find(n => n.props.children === '同意授权')!.props.onClick()
  })
  expect(JSON.stringify(ui.toJSON())).toContain('无法将密钥写入系统剪贴板，本次签发的密钥已自动撤销')

  // F02 + R2-F03: Clipboard failure with unconfirmed rollback reloads pendingRevokes, prioritizes '待撤销密钥' even when an active key coexists, and renders retry button
  act(() => ui.root.findByProps({ className: 'arkme-external-ai-primary' }).props.onClick())
  await act(async () => {
    ui.root.findAllByType('button').find(n => n.props.children === '同意授权')!.props.onClick()
  })
  expect(JSON.stringify(ui.toJSON())).toContain('且自动撤销尚未确认')
  expect(JSON.stringify(ui.toJSON())).toContain('重试撤销密钥')
  expect(JSON.stringify(ui.toJSON())).toContain('待撤销密钥')
  // Platform list MUST prioritize '待撤销密钥' over '已生成密钥' when active key + pendingRevoke coexist!
  act(() => ui.root.findAllByType('button').find(n => String(n.props.children).includes('返回平台列表'))!.props.onClick())
  const todayPlatformRow = ui.root.findAllByProps({ className: 'arkme-external-ai-row' })[4]!
  expect(todayPlatformRow.findAllByType('small').map(n => n.props.children)).toEqual(['待撤销密钥'])
  act(() => ui.root.findByProps({ 'aria-label': '管理 Today AI' }).props.onClick())
  await act(async () => {
    ui.root.findAllByType('button').find(n => n.props.children === '重试撤销密钥')!.props.onClick()
  })
  expect(callArkme).toHaveBeenCalledWith('external-ai.grants.revoke', { expectedAccountScope: 'prod:42', id: pendingRevokeItem.id }, expect.any(AbortSignal))
  expect(callArkme).toHaveBeenLastCalledWith('external-ai.grants.list', { expectedAccountScope: 'prod:42' }, expect.any(AbortSignal))
  expect(JSON.stringify(ui.toJSON())).toContain('已撤销待处理密钥')
  // Need to expand grants list again after navigating back from platform list
  act(() => ui.root.findByProps({ 'aria-controls': 'arkme-external-ai-grant-list' }).props.onClick())

  // Revoke removes Today AI grant cleanly
  act(() => ui.root.findAllByType('button').find(n => n.props.children === '解除连接')!.props.onClick())
  await act(async () => {
    ui.root.findAllByType('button').find(n => n.props.children === '确认解除连接')!.props.onClick()
  })
  expect(callArkme).toHaveBeenLastCalledWith('external-ai.grants.revoke', { expectedAccountScope: 'prod:42', id: todayGrant.id }, expect.any(AbortSignal))
  expect(JSON.stringify(ui.toJSON())).toContain('已解除连接')
  act(() => ui.unmount())

  // R2-F03 + R2-F02: Verify post-refresh rollback reconciliation states:
  // (a) auto-reconcile succeeds on refresh -> reports confirmed auto-revoked (no phantom retry prompt)
  // (b) refresh degraded (apiKeyLoadFailed) -> reports status unknown + Developer Console recovery link
  // (c) untracked rollback error -> reports unconfirmed revocation + Developer Console recovery link
  vi.mocked(callArkme)
    .mockResolvedValueOnce({ grants: [], manageUrl })
    .mockRejectedValueOnce(new ArkmeClientError({ code: 'external-ai-clipboard-rollback-pending', message: 'pending', retryable: true }))
    .mockResolvedValueOnce({ grants: [], manageUrl })
    .mockRejectedValueOnce(new ArkmeClientError({ code: 'external-ai-clipboard-rollback-pending', message: 'pending', retryable: true }))
    .mockResolvedValueOnce({ grants: [], manageUrl, apiKeyLoadFailed: true })
    .mockRejectedValueOnce(new ArkmeClientError({ code: 'external-ai-rollback-untracked', message: 'untracked', retryable: false }))
  await act(async () => { ui = create(<ArkmeExternalAi accountScope="prod:42" displayName="林小满" onClose={() => {}} />) })
  act(() => ui.root.findByProps({ 'aria-label': '连接 Today AI' }).props.onClick())
  // (a) Auto-reconciled during refresh
  act(() => ui.root.findByProps({ className: 'arkme-external-ai-primary' }).props.onClick())
  await act(async () => {
    ui.root.findAllByType('button').find(n => n.props.children === '同意授权')!.props.onClick()
  })
  expect(JSON.stringify(ui.toJSON())).toContain('本次签发的密钥已自动撤销')
  expect(JSON.stringify(ui.toJSON())).not.toContain('且自动撤销尚未确认')
  expect(JSON.stringify(ui.toJSON())).not.toContain('重试撤销密钥')
  // (b) Refresh degraded -> unknown revocation status + console recovery link
  act(() => ui.root.findByProps({ className: 'arkme-external-ai-primary' }).props.onClick())
  await act(async () => {
    ui.root.findAllByType('button').find(n => n.props.children === '同意授权')!.props.onClick()
  })
  expect(JSON.stringify(ui.toJSON())).toContain('暂时无法确认本次签发密钥是否已自动撤销')
  expect(ui.root.findAllByProps({ href: 'https://openapi.jotmo.cc/console' }).length).toBeGreaterThanOrEqual(1)
  // (c) Untracked rollback -> explicit unconfirmed revocation + console recovery link
  act(() => ui.root.findByProps({ className: 'arkme-external-ai-primary' }).props.onClick())
  await act(async () => {
    ui.root.findAllByType('button').find(n => n.props.children === '同意授权')!.props.onClick()
  })
  expect(JSON.stringify(ui.toJSON())).toContain('未能确认自动撤销或保存待撤销记录')
  expect(JSON.stringify(ui.toJSON())).not.toContain('无法自动完成 Today AI 授权配置')
  act(() => ui.unmount())

  // R4-F02: Manual retryPendingRevoke returning registryPersistFailed + displacedRevokePending MUST surface explicit
  // recovery error + Developer Console link even when the subsequent bounded listGrants refresh omits apiKeyLoadFailed!
  const oldAgGrant = {
    id: 'apikey:a1a1a1a1a1a1a1a1a1a1a1a1',
    platform: 'unknown' as const,
    clientName: 'Antigravity',
    approvedAt: new Date().toISOString(),
    credentialKind: 'api-key' as const,
  }
  const agPendingItem = {
    id: 'apikey:b2b2b2b2b2b2b2b2b2b2b2b2',
    target: 'antigravity' as const,
    clientName: 'Antigravity',
    createdAt: new Date().toISOString(),
  }
  vi.mocked(callArkme)
    .mockResolvedValueOnce({ grants: [oldAgGrant], manageUrl, apiKeyManageUrl: 'https://openapi.jotmo.cc/console', pendingRevokes: [agPendingItem] })
    .mockResolvedValueOnce({ revoked: true, registryPersistFailed: true, displacedRevokePending: true })
    .mockResolvedValueOnce({ grants: [oldAgGrant], manageUrl, apiKeyManageUrl: 'https://openapi.jotmo.cc/console' })
  await act(async () => { ui = create(<ArkmeExternalAi accountScope="prod:42" displayName="林小满" onClose={() => {}} />) })
  act(() => ui.root.findByProps({ 'aria-label': '管理 Antigravity' }).props.onClick())
  await act(async () => {
    ui.root.findAllByType('button').find(n => n.props.children === '重试撤销密钥')!.props.onClick()
  })
  expect(JSON.stringify(ui.toJSON())).toContain('被替换的旧密钥未能确认撤销且本机登记写入失败')
  expect(JSON.stringify(ui.toJSON())).not.toContain('已撤销待处理密钥')
  expect(ui.root.findAllByProps({ href: 'https://openapi.jotmo.cc/console' }).length).toBeGreaterThanOrEqual(1)
  act(() => ui.unmount())

  // F01: Unmounting while connect is in-flight aborts the request AbortSignal
  let capturedConnectSignal: AbortSignal | undefined
  vi.mocked(callArkme)
    .mockResolvedValueOnce({ grants: [], manageUrl })
    .mockImplementationOnce(((_op: string, _params: unknown, signal?: AbortSignal) => {
      capturedConnectSignal = signal
      return new Promise(() => {})
    }) as never)
  await act(async () => { ui = create(<ArkmeExternalAi accountScope="prod:42" displayName="林小满" onClose={() => {}} />) })
  act(() => ui.root.findByProps({ 'aria-label': '连接 Today AI' }).props.onClick())
  act(() => ui.root.findByProps({ className: 'arkme-external-ai-primary' }).props.onClick())
  act(() => { void ui.root.findAllByType('button').find(n => n.props.children === '同意授权')!.props.onClick() })
  expect(capturedConnectSignal?.aborted).toBe(false)
  act(() => ui.unmount())
  expect(capturedConnectSignal?.aborted).toBe(true)

  // F03: When grants.list fails (unknown environment), Today AI fails closed and hides one-click connect
  vi.mocked(callArkme).mockRejectedValueOnce(new Error('network error'))
  await act(async () => { ui = create(<ArkmeExternalAi accountScope="prod:42" displayName="林小满" onClose={() => {}} />) })
  act(() => ui.root.findByProps({ 'aria-label': '连接 Today AI' }).props.onClick())
  expect(JSON.stringify(ui.toJSON())).not.toContain('一键连接 Today AI')
  act(() => ui.unmount())

  // F05: Web mode + TEST AND Web mode + custom non-PROD OpenAPI both show Custom MCP with actual URL
  const webBrowser = surfaces()
  Object.assign(webBrowser, { __ARKME_WEB_MODE__: true })
  vi.mocked(callArkme).mockResolvedValueOnce({ grants: [], manageUrl: 'https://jotmo-openapi.senguo.me/oauth/connections' })
  await act(async () => { ui = create(<ArkmeExternalAi accountScope="test:42" displayName="测试用户" onClose={() => {}} />) })
  act(() => ui.root.findByProps({ 'aria-label': '连接 Today AI' }).props.onClick())
  expect(JSON.stringify(ui.toJSON())).toContain('https://jotmo-openapi.senguo.me/mcp')
  expect(JSON.stringify(ui.toJSON())).toContain('添加自定义 MCP')
  expect(JSON.stringify(ui.toJSON())).not.toContain('一键连接 Today AI')
  act(() => ui.unmount())

  vi.mocked(callArkme).mockResolvedValueOnce({ grants: [], manageUrl: 'https://custom-openapi.example.com/oauth/connections' })
  await act(async () => { ui = create(<ArkmeExternalAi accountScope="prod:42" displayName="林小满" onClose={() => {}} />) })
  act(() => ui.root.findByProps({ 'aria-label': '连接 Today AI' }).props.onClick())
  expect(JSON.stringify(ui.toJSON())).toContain('https://custom-openapi.example.com/mcp')
  expect(JSON.stringify(ui.toJSON())).toContain('自定义开放平台环境')
  expect(JSON.stringify(ui.toJSON())).not.toContain('TEST 环境')
  act(() => ui.unmount())

  // Cloud Web mode on official PROD shows Developer Console + Today download links (no one-click)
  vi.mocked(callArkme).mockResolvedValueOnce({ grants: [], manageUrl })
  await act(async () => { ui = create(<ArkmeExternalAi accountScope="prod:42" displayName="林小满" onClose={() => {}} />) })
  act(() => ui.root.findByProps({ 'aria-label': '连接 Today AI' }).props.onClick())
  expect(JSON.stringify(ui.toJSON())).not.toContain('一键连接 Today AI')
  expect(ui.root.findByProps({ href: 'https://openapi.jotmo.cc/console' })).toBeDefined()
  expect(ui.root.findByProps({ href: TODAY_DOWNLOAD_URL })).toBeDefined()
  act(() => ui.unmount())
})

it('hydrates Antigravity remote dispatch card from grants.list without extra mount RPCs and supports 1-click enable, test-dispatch, and deep-link open', async () => {
  const browser = surfaces(true, undefined, {
    version: 1,
    detectTools: vi.fn(async () => ({ codexCli: false, claudeCodeCli: false, antigravityApp: true })),
  })
  const manageUrl = 'https://openapi.jotmo.cc/oauth/connections'
  const deepLink = 'https://app.jiwo.cc/app/miniapp/mp-f1e222aeeeed4138ad0c95f732c518c7?page=task&team_ref=agyp_42_abcdef&ticket_uid=agyt_108_conv1'
  vi.mocked(callArkme)
    .mockResolvedValueOnce({
      grants: [],
      manageUrl,
      antigravityRemoteStatus: {
        supported: true,
        enabled: false,
        bridgeState: 'disabled',
        deviceName: 'Tison-Air',
        antigravityInstalled: true,
        antigravityRunning: true,
        collectorConfigured: false,
        collectorRunning: false,
      },
    })
    .mockResolvedValueOnce({
      supported: true,
      enabled: true,
      bridgeState: 'online',
      deviceName: 'Tison-Air',
      antigravityInstalled: true,
      antigravityRunning: true,
      collectorConfigured: true,
      collectorRunning: true,
      bot: { botRef: 'bot_42', name: 'Antigravity 开工（Tison-Air）', provider: 'openclaw', status: 'online' },
    })
    .mockResolvedValueOnce({
      status: {
        supported: true,
        enabled: true,
        bridgeState: 'online',
        deviceName: 'Tison-Air',
        antigravityInstalled: true,
        antigravityRunning: true,
        collectorConfigured: true,
        collectorRunning: true,
        bot: { botRef: 'bot_42', name: 'Antigravity 开工（Tison-Air）', provider: 'openclaw', status: 'online' },
        lastDeepLink: deepLink,
      },
      conversationId: 'conv1',
      miniAppDeepLink: deepLink,
      ticketUid: 'agyt_108_conv1',
      taskId: '00112233445566778899aabbccddeeff',
      deviceName: 'Tison-Air',
      receiptDelivered: true,
    })

  let ui!: ReactTestRenderer
  await act(async () => { ui = create(<ArkmeExternalAi accountScope="prod:42" displayName="林小满" onClose={() => {}} />) })
  expect(callArkme).toHaveBeenCalledTimes(1)

  act(() => ui.root.findByProps({ 'aria-label': '连接 Antigravity' }).props.onClick())
  expect(callArkme).toHaveBeenCalledTimes(1)
  expect(JSON.stringify(ui.toJSON())).toContain('Tison-Air')
  expect(ui.root.findAllByProps({ className: 'arkme-external-ai-primary' })).toHaveLength(1)

  await act(async () => {
    ui.root.findByProps({ className: 'arkme-external-ai-remote-cta' }).props.onClick()
  })
  expect(callArkme).toHaveBeenLastCalledWith('external-ai.antigravity-remote.enable', { expectedAccountScope: 'prod:42' })
  expect(JSON.stringify(ui.toJSON())).toContain('在线待命')

  await act(async () => {
    ui.root.findByProps({ className: 'arkme-external-ai-remote-cta' }).props.onClick()
  })
  expect(callArkme).toHaveBeenLastCalledWith('external-ai.antigravity-remote.test-dispatch', { expectedAccountScope: 'prod:42' })
  expect(JSON.stringify(ui.toJSON())).toContain('查看最近开工对话上下文')

  act(() => {
    ui.root.findAllByType('button').find(n => n.props.children === '查看最近开工对话上下文')!.props.onClick()
  })
  expect((browser as unknown as { open: ReturnType<typeof vi.fn> }).open).toHaveBeenCalledWith(deepLink, '_blank', 'noopener,noreferrer')
  act(() => ui.unmount())

  // Race guard (F2): a slow focus grants.list resolving AFTER enable() MUST NOT overwrite enabled=true with stale enabled=false
  let resolveSlowFocusLoad!: (v: unknown) => void
  vi.mocked(callArkme)
    .mockResolvedValueOnce({
      grants: [],
      manageUrl,
      antigravityRemoteStatus: {
        supported: true,
        enabled: false,
        bridgeState: 'disabled',
        deviceName: 'Tison-Air',
        antigravityInstalled: true,
        antigravityRunning: true,
        collectorConfigured: false,
        collectorRunning: false,
      },
    })
    .mockImplementationOnce((() => new Promise(resolve => { resolveSlowFocusLoad = resolve })) as never)
    .mockResolvedValueOnce({
      supported: true,
      enabled: true,
      bridgeState: 'online',
      deviceName: 'Tison-Air',
      antigravityInstalled: true,
      antigravityRunning: true,
      collectorConfigured: true,
      collectorRunning: true,
    })

  await act(async () => { ui = create(<ArkmeExternalAi accountScope="prod:42" displayName="林小满" onClose={() => {}} />) })
  act(() => ui.root.findByProps({ 'aria-label': '连接 Antigravity' }).props.onClick())
  window.dispatchEvent(new Event('focus'))
  await act(async () => {
    ui.root.findByProps({ className: 'arkme-external-ai-remote-cta' }).props.onClick()
  })
  expect(JSON.stringify(ui.toJSON())).toContain('在线待命')
  await act(async () => {
    resolveSlowFocusLoad({
      grants: [],
      manageUrl,
      antigravityRemoteStatus: {
        supported: true,
        enabled: false,
        bridgeState: 'disabled',
        deviceName: 'Tison-Air',
        antigravityInstalled: true,
        antigravityRunning: true,
        collectorConfigured: false,
        collectorRunning: false,
      },
    })
    await Promise.resolve()
  })
  expect(JSON.stringify(ui.toJSON())).toContain('在线待命')
  expect(JSON.stringify(ui.toJSON())).not.toContain('一键开启手机远程开工')
  act(() => ui.unmount())

  // OpenAPI outage fallback (F3): when grants.list fails, entering Antigravity view loads local status and keeps Disable accessible
  vi.mocked(callArkme)
    .mockRejectedValueOnce(new Error('openapi 502'))
    .mockResolvedValueOnce({
      supported: true,
      enabled: true,
      bridgeState: 'online',
      deviceName: 'Tison-Air',
      antigravityInstalled: true,
      antigravityRunning: true,
      collectorConfigured: true,
      collectorRunning: true,
    })
    .mockResolvedValueOnce({
      supported: true,
      enabled: false,
      bridgeState: 'disabled',
      deviceName: 'Tison-Air',
      antigravityInstalled: true,
      antigravityRunning: true,
      collectorConfigured: true,
      collectorRunning: false,
    })

  await act(async () => { ui = create(<ArkmeExternalAi accountScope="prod:42" displayName="林小满" onClose={() => {}} />) })
  await act(async () => {
    ui.root.findByProps({ 'aria-label': '连接 Antigravity' }).props.onClick()
  })
  expect(callArkme).toHaveBeenLastCalledWith('external-ai.antigravity-remote.status', { expectedAccountScope: 'prod:42' }, expect.any(AbortSignal))
  expect(JSON.stringify(ui.toJSON())).toContain('在线待命')
  await act(async () => {
    ui.root.findAllByType('button').find(n => n.props.children === '关闭')!.props.onClick()
  })
  expect(callArkme).toHaveBeenLastCalledWith('external-ai.antigravity-remote.disable', { expectedAccountScope: 'prod:42' })
  expect(JSON.stringify(ui.toJSON())).toContain('已关闭本机手机远程开工')

  // Account switch prop update (R2-F2): switching accountScope on mounted dialog clears old state and hydrates new account's enabled=true from grants.list
  vi.mocked(callArkme).mockResolvedValueOnce({
    grants: [],
    manageUrl,
    antigravityRemoteStatus: {
      supported: true,
      enabled: true,
      bridgeState: 'online',
      deviceName: 'Studio-Mac',
      antigravityInstalled: true,
      antigravityRunning: true,
      collectorConfigured: true,
      collectorRunning: true,
    },
  })
  await act(async () => {
    ui.update(<ArkmeExternalAi accountScope="prod:99" displayName="新账号" onClose={() => {}} />)
  })
  expect(JSON.stringify(ui.toJSON())).toContain('Studio-Mac')
  expect(JSON.stringify(ui.toJSON())).toContain('试跑一次远程开工')
  act(() => ui.unmount())

  // Aborted fallback refresh during focus reload (R2-F1): agyRemoteBusy MUST clear so buttons stay enabled after focus recovery!
  vi.mocked(callArkme)
    .mockRejectedValueOnce(new Error('initial openapi 502'))
    .mockImplementationOnce(((_op: string, _params: unknown, signal?: AbortSignal) => new Promise((_resolve, reject) => {
      signal?.addEventListener('abort', () => reject(new Error('aborted')))
    })) as never)
    .mockResolvedValueOnce({
      grants: [],
      manageUrl,
      antigravityRemoteStatus: {
        supported: true,
        enabled: false,
        bridgeState: 'disabled',
        deviceName: 'Tison-Air',
        antigravityInstalled: true,
        antigravityRunning: true,
        collectorConfigured: false,
        collectorRunning: false,
      },
    })

  await act(async () => { ui = create(<ArkmeExternalAi accountScope="prod:42" displayName="林小满" onClose={() => {}} />) })
  act(() => ui.root.findByProps({ 'aria-label': '连接 Antigravity' }).props.onClick())
  // Fallback status RPC is now in-flight (agyRemoteBusy === 'loading'); focus reload aborts it and resolves grants.list!
  await act(async () => {
    window.dispatchEvent(new Event('focus'))
    await Promise.resolve()
  })
  const enableBtnAfterAbort = ui.root.findByProps({ className: 'arkme-external-ai-remote-cta' })
  expect(enableBtnAfterAbort.props.disabled).toBe(false)
  act(() => ui.unmount())
})
