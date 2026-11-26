import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { arkoIdentityName } from '../src/arko-identity.js'
import { ArkmeService } from '../src/arkme-service.js'
import { ArkmeStateStore } from '../src/state-store.js'
import { arkoModelChoices, modelAvailable } from '../src/model-directory.js'
import {
  ArkoConversationDirectory,
  ArkoExecutionModeTabs,
  ArkoTopCenterSessionDropdown,
} from '../src/client/ArkmeArkoHeaderControls.js'
import { ArkoDestinationPicker } from '../src/client/ArkmeArkoHomeChrome.js'
import { arkoNavPreferencesStore } from '../src/client/arko-nav-preferences.js'
import { arkoPresentationName } from '../src/client/arko-profile-store.js'
import { arkmeUi } from '../src/client/ui-controller.js'
import type { ArkmeSessionCredentials, ArkmeSessionStore } from '../src/keychain-store.js'
import type { FetchLike, StateStore } from '../src/services/service.js'

function createMemorySessionStore(initial?: ArkmeSessionCredentials): ArkmeSessionStore {
  let current = initial
  return {
    async read() { return current },
    async write(creds) { current = { ...creds } },
    async delete() { current = undefined },
  }
}

function jsonResponse(data: unknown, status = 200): Response {
  return new Response(JSON.stringify({ code: 200, data }), {
    status,
    headers: { 'content-type': 'application/json' },
  })
}

afterEach(() => {
  arkoNavPreferencesStore.setMode('dropdown')
  arkmeUi.closeArkoDirectory()
})

describe('v3.0.81 Arko UX feedback fixes', () => {
  it('1) maps legacy Agent displayName to Arko at any profile version (iOS parity)', () => {
    expect(arkoPresentationName({ displayName: 'Agent', version: 0 })).toBe('Arko')
    expect(arkoPresentationName({ displayName: 'Agent', version: 3 })).toBe('Arko')
    expect(arkoPresentationName({ displayName: '  Agent  ', version: 9 })).toBe('Arko')
    expect(arkoPresentationName({ displayName: '小森', version: 2 })).toBe('小森')

    expect(arkoIdentityName({ displayName: 'Agent', version: 0 })).toBe('Arko')
    expect(arkoIdentityName({ displayName: 'Agent', version: 5 })).toBe('Arko')
    expect(arkoIdentityName({ displayName: '小森', version: 5 })).toBe('小森')
  })

  it('2) accepts user-api, platform-key (Model Hub), and custom-media routes in arkoModelCatalog and arkoActivateModel', async () => {
    const userRoute = 'user-api/ModelUid_AbC12/Ver_XyZ99'
    const hubRoute = 'platform-key/tencent-tokenhub/deepseek-v4.1-flash'
    const openRouterRoute = 'platform-key/openrouter/anthropic/claude-sonnet-4:free'
    const longHubRoute = `platform-key/openrouter/org/${'a'.repeat(140)}`
    const customMediaRoute = 'custom-media/cm_AbC123-456'
    const fetchImpl: FetchLike = async (input) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url
      if (url.endsWith('/api/v1/qa/new-msg-v2')) {
        return jsonResponse({ session_id: 88, user_msg_id: 101, assistant_msg_id: 102, run_uid: 'run-long-route' })
      }
      if (url.includes('/api/v1/qa/stream-v2')) {
        return new Response('data: {"tail":{"status":"completed"}}\n\n', { headers: { 'Content-Type': 'text/event-stream' } })
      }
      if (url.endsWith('/api/v1/agent/model/list') || url.endsWith('/api/v1/agent/model/activate')) {
        return jsonResponse({
          default_route_key: 'managed-ai/deepseek-v4.1-flash',
          effective_route_key: hubRoute,
          selection_source: 'personal',
          items: [
            {
              route_key: 'managed-ai/deepseek-v4.1-flash',
              display_name: 'DeepSeek V4.1 Flash',
              provider: 'managed-ai',
              description: '响应更快',
              cost_description: '按量计费',
              recommended: true,
              selected: false,
            },
            {
              route_key: userRoute,
              display_name: '我的 Claude 自备模型',
              provider: 'user-api',
              description: '自提供模型，使用自己的 API 额度',
              cost_description: '由提供方账号计费',
              recommended: false,
              selected: false,
            },
            {
              route_key: hubRoute,
              display_name: 'DeepSeek V4.1 Flash · 腾讯云 TokenHub',
              provider: 'platform-key',
              description: '模型广场 · 使用你的自有 API Key',
              cost_description: '由云平台 / 提供方账号计费',
              recommended: false,
              selected: true,
            },
            {
              route_key: openRouterRoute,
              display_name: 'Claude Sonnet 4 · OpenRouter',
              provider: 'platform-key',
              description: '模型广场 · 使用你的自有 API Key',
              cost_description: '由云平台 / 提供方账号计费',
              recommended: false,
              selected: false,
            },
            {
              route_key: customMediaRoute,
              display_name: '我的自定义网关 · 自定义端点',
              provider: 'custom-media',
              description: '模型广场 · 使用你的自有 API Key',
              cost_description: '由云平台 / 提供方账号计费',
              recommended: false,
              selected: false,
            },
          ],
        })
      }
      if (url.endsWith('/api/v1/arko/interactions/query')) {
        return new Response('404 page not found', { status: 404 })
      }
      throw new Error(`Unexpected URL ${url}`)
    }

    const tempDir = mkdtempSync(join(tmpdir(), 'arko-ux-fixes-'))
    const stateStore = new ArkmeStateStore(tempDir)
    const service = new ArkmeService(
      {
        environment: 'test',
        authBaseUrl: 'https://auth.test',
        chatBaseUrl: 'https://chat.test',
        recordBaseUrl: 'https://record.test',
        intelligentBaseUrl: 'https://intelligent.test',
        audioBaseUrl: 'https://audio.test',
        requestTimeoutMs: 5_000,
        maxTextLength: 20_000,
      },
      createMemorySessionStore({ accessToken: 'tok_1', refreshToken: 'ref_1', userId: 42 }),
      stateStore as unknown as StateStore,
      fetchImpl,
    )

    try {
      const catalog = await service.arkoModelCatalog()
      expect(catalog.effectiveRouteKey).toBe(hubRoute)
      expect(catalog.options).toHaveLength(5)
      expect(catalog.options.find(item => item.routeKey === hubRoute)?.available).toBe(true)
      expect(catalog.options.find(item => item.routeKey === openRouterRoute)?.available).toBe(true)
      expect(catalog.options.find(item => item.routeKey === customMediaRoute)?.available).toBe(true)

      const choices = arkoModelChoices(catalog)
      expect(choices.every(choice => modelAvailable(choice, 'arko'))).toBe(true)
      expect(choices.find(choice => choice.arko === hubRoute)?.channel).toBe('模型广场')
      expect(choices.find(choice => choice.arko === customMediaRoute)?.channel).toBe('自定义模型')

      const activated = await service.arkoActivateModel(openRouterRoute)
      expect(activated.effectiveRouteKey).toBe(hubRoute)
      await expect(service.arkoActivateModel(longHubRoute)).resolves.toMatchObject({ effectiveRouteKey: hubRoute })
      await expect(service.arkoAsk('hello', { sessionId: 88, modelRouteKey: longHubRoute, waitMillis: 100 }))
        .resolves.toMatchObject({ sessionId: 88, runUid: 'run-long-route' })
      await expect(service.arkoActivateModel('platform-key/../etc/passwd')).rejects.toMatchObject({ code: 'arko-model-route-invalid' })
      await expect(service.arkoAsk('hello', { sessionId: 88, modelRouteKey: 'platform-key/../etc/passwd' }))
        .rejects.toMatchObject({ code: 'arko-model-route-invalid' })

      // Undeployed optional interactions endpoint (HTTP 404) returns an empty page instead of surfacing a permanent error banner
      const interactions = await service.arkoInteractions({ limit: 20 })
      expect(interactions).toEqual({ accountScope: 'test:42', items: [], removedKeys: [], hasMore: false })
    } finally {
      service.dispose()
      stateStore.close()
      rmSync(tempDir, { recursive: true, force: true })
    }
  })

  it('3) ArkoDestinationPicker excludes offline historical peer desktops from online count and trigger', () => {
    const html = renderToStaticMarkup(createElement(ArkoDestinationPicker, {
      destination: 'cloud',
      localReady: true,
      localDesktopName: '我的 MacBook',
      remoteDesktopTargets: [
        { runtimeRef: 'local-1', desktopName: '我的 MacBook', local: true, online: true },
        { runtimeRef: 'remote-online', desktopName: '公司台式机', local: false, online: true },
        { runtimeRef: 'remote-offline', desktopName: '旧笔记本-已离线', local: false, online: false },
      ],
      onChange: () => undefined,
    }))
    // Local (ready) + 1 online peer = 2台电脑 (offline laptop is excluded)
    expect(html).toContain('data-arkme-arko-online-devices="2"')
    expect(html).not.toContain('旧笔记本-已离线')
  })

  it('4) ArkoExecutionModeTabs, ArkoTopCenterSessionDropdown, and ArkoConversationDirectory render cleanly', () => {
    const tabsHtml = renderToStaticMarkup(createElement(ArkoExecutionModeTabs, {
      active: 'cloud',
      localOnline: true,
      onSelectCloud: () => undefined,
      onSelectLocal: () => undefined,
    }))
    expect(tabsHtml).toContain('data-arkme-arko-mode-tab="cloud"')
    expect(tabsHtml).toContain('data-arkme-arko-mode-tab="local"')
    expect(tabsHtml).toContain('云端')
    expect(tabsHtml).toContain('本机')

    const dropdownHtml = renderToStaticMarkup(createElement(ArkoTopCenterSessionDropdown, {
      displayName: 'Arko',
      currentTitle: '主对话',
      activeHome: false,
      activeMain: true,
      cloudItems: [],
      loading: false,
      hasMore: false,
      navMode: 'dropdown',
      onSelectHome: () => undefined,
      onSelectMain: () => undefined,
      onCreateCloudThread: () => undefined,
      onSelectCloudThread: () => undefined,
      onRenameCloudThread: async () => undefined,
      onDeleteCloudThread: async () => undefined,
      onLoadMore: () => undefined,
      onRefresh: () => undefined,
      onSwitchToSidebar: () => undefined,
    }))
    expect(dropdownHtml).toContain('data-arkme-arko-session-dropdown="true"')
    expect(dropdownHtml).toContain('主对话')

    const dirHtml = renderToStaticMarkup(createElement(ArkoConversationDirectory, {
      displayName: 'Arko',
      activeHome: false,
      activeMain: true,
      cloudItems: [{
        sessionId: 101,
        title: '重构 Arko 首页',
        origin: 'main_spawned',
        status: 'running',
        unreadInMain: false,
        updatedAtMillis: Date.now(),
        createdAtMillis: Date.now(),
      }],
      loading: false,
      hasMore: false,
      onBack: () => undefined,
      onSwitchToDropdown: () => undefined,
      onSelectHome: () => undefined,
      onSelectMain: () => undefined,
      onCreateCloudThread: () => undefined,
      onSelectCloudThread: () => undefined,
      onRenameCloudThread: async () => undefined,
      onDeleteCloudThread: async () => undefined,
      onLoadMore: () => undefined,
      onRefresh: () => undefined,
    }))
    expect(dirHtml).toContain('data-arkme-owned="arko-conversation-directory"')
    expect(dirHtml).toContain('Arko 对话')
    expect(dirHtml).toContain('重构 Arko 首页')
    expect(dirHtml).toContain('主对话派发')
  })

  it('5) arkoNavPreferencesStore and arkmeUi arkoDirectoryOpen coordinate dropdown vs 2nd-rail sidebar modes', () => {
    const listener = vi.fn()
    const unsubscribe = arkoNavPreferencesStore.subscribe(listener)
    try {
      expect(arkoNavPreferencesStore.getMode()).toBe('dropdown')
      arkoNavPreferencesStore.setMode('sidebar')
      expect(arkoNavPreferencesStore.getMode()).toBe('sidebar')
      expect(listener).toHaveBeenCalledTimes(1)

      arkmeUi.authChanged(true)
      arkmeUi.showArko()
      arkmeUi.openArkoDirectory()
      expect(arkmeUi.getViewSnapshot().arkoDirectoryOpen).toBe(true)

      // Switching away from Arko to another surface automatically closes the 2nd-column Arko directory
      arkmeUi.showNotifications()
      expect(arkmeUi.getViewSnapshot().arkoDirectoryOpen).toBeUndefined()
    } finally {
      unsubscribe()
    }
  })
})
