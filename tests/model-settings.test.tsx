// @vitest-environment jsdom
import { act, type ReactNode } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { ArkmeModelSettings } from '../src/client/ArkmeModelSettings.js'
import { arkmeAuthStore } from '../src/client/auth-store.js'
import type { ModelHubPanelExternalModal } from '../src/client/ModelHubPanel.js'

vi.mock('../src/client/api.js', () => ({
  callArkme: vi.fn(async (op: string, params?: { expectedAccountScope?: string }) => {
    if (op === 'account.points.query') {
      return {
        accountScope: params?.expectedAccountScope ?? 'prod:11',
        unit: 'ai_points',
        availablePoints: '250.5',
        reservedPoints: '0',
        grantedPoints: '100',
        purchasedPoints: '150.5',
        observedAt: 1700000000000,
        grants: [],
      }
    }
    return {}
  }),
}))
vi.mock('../src/client/AccountModelsPanel.js', () => ({
  AccountModelsPanel: ({ scope, tab }: { scope: string; tab: string }) => (
    <div data-account-panel={`${scope}:${tab}`} />
  ),
}))
vi.mock('../src/client/ModelHubPanel.js', () => ({
  ModelHubPanel: ({
    scope,
    activeSection,
    initialFilter,
    externalModal,
    extraCustomContent,
  }: {
    scope: string
    activeSection?: string
    initialFilter?: string
    externalModal?: ModelHubPanelExternalModal
    extraCustomContent?: ReactNode
  }) => (
    <div
      data-model-hub={scope}
      data-active-section={activeSection ?? 'all'}
      data-initial-filter={initialFilter ?? 'all'}
      data-external-modal={externalModal ? `${externalModal.kind}:${externalModal.seq}` : ''}
    >
      {externalModal?.kind === 'custom' && extraCustomContent}
    </div>
  ),
}))

let root: Root
let host: HTMLDivElement
const tab = (label: string) => [...host.querySelectorAll<HTMLButtonElement>('[role="tab"]')].find(item => item.textContent === label)!

beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  arkmeAuthStore.setAuth({ status: 'authenticated', environment: 'prod', userId: 11 })
  host = document.createElement('div')
  document.body.append(host)
  root = createRoot(host)
})

afterEach(async () => {
  await act(async () => root.unmount())
  host.remove()
  vi.unstubAllGlobals()
})

it('defaults to 3 consumer-first tabs (模型广场 / 场景偏好 / 用量与额度) with top-right ··· menu and official points card', async () => {
  const onOpenUsageAndPoints = vi.fn()
  await act(async () => root.render(<ArkmeModelSettings onOpenUsageAndPoints={onOpenUsageAndPoints} />))
  const tabs = [...host.querySelectorAll<HTMLButtonElement>('[role="tab"]')].map(el => el.textContent)
  expect(tabs).toEqual(['模型广场', '场景偏好', '用量与额度'])
  expect(tab('模型广场').getAttribute('aria-selected')).toBe('true')
  const hubEl = host.querySelector<HTMLElement>('[data-model-hub]')!
  expect(hubEl.getAttribute('data-model-hub')).toBe('prod:11')
  expect(hubEl.getAttribute('data-active-section')).toBe('square')
  expect(host.querySelector('iframe')).toBeNull()

  // Open top-right ··· menu -> 平台与厂商密钥
  const moreBtn = host.querySelector<HTMLButtonElement>('[data-model-settings-more]')!
  await act(async () => moreBtn.click())
  const platformsMenuBtn = host.querySelector<HTMLButtonElement>('[data-model-settings-menu-platforms]')!
  expect(platformsMenuBtn.textContent).toContain('平台与厂商密钥')
  await act(async () => platformsMenuBtn.click())
  expect(hubEl.getAttribute('data-external-modal')).toBe('platforms:1')

  // Open top-right ··· menu -> 自定义模型 -> mounts folded native Host model configuration lazily
  await act(async () => moreBtn.click())
  const customMenuBtn = host.querySelector<HTMLButtonElement>('[data-model-settings-menu-custom]')!
  await act(async () => customMenuBtn.click())
  expect(hubEl.getAttribute('data-external-modal')).toBe('custom:2')

  const disclosure = host.querySelector<HTMLDetailsElement>('.arkme-model-settings-native-disclosure')!
  expect(disclosure.querySelector('summary')?.textContent).toBe('高级 / 本机模型配置')
  expect(host.querySelector('iframe')).toBeNull()

  await act(async () => {
    disclosure.open = true
    disclosure.dispatchEvent(new Event('toggle'))
  })
  const frame = host.querySelector('iframe')!
  expect(frame.getAttribute('src')).toBe('/arkme-self/harness-frame?arkme-harness-embed=1&arkme-model-settings=1')
  expect(host.textContent).toContain('需要跨场景使用时，请在上方绑定本机连接器')

  // Switch to 场景偏好 -> ModelHubPanel renders preferences section alongside AccountModelsPanel preferences
  await act(async () => tab('场景偏好').click())
  expect(hubEl.getAttribute('data-active-section')).toBe('preferences')
  expect(host.querySelector('[data-account-panel="prod:11:preferences"]')).not.toBeNull()

  // Switch to 用量与额度 -> official AI points card + jump link + AccountModelsPanel usage are rendered
  await act(async () => tab('用量与额度').click())
  expect(hubEl.getAttribute('data-active-section')).toBe('none')
  expect(host.querySelector('[data-account-panel="prod:11:usage"]')).not.toBeNull()
  const pointsCard = host.querySelector<HTMLElement>('[data-official-points-card]')!
  expect(pointsCard.textContent).toContain('250.5 积分')
  expect(pointsCard.textContent).toContain('赠送 100 积分 · 充值 150.5 积分')
  const jumpBtn = pointsCard.querySelector<HTMLButtonElement>('[data-open-usage-and-points]')!
  await act(async () => jumpBtn.click())
  expect(onOpenUsageAndPoints).toHaveBeenCalledTimes(1)
})

it('maps legacy initialTab="custom" and "official", supports keyboard navigation, and unmounts on account changes and logout', async () => {
  await act(async () => root.render(<ArkmeModelSettings initialTab="custom" />))
  const hubEl = host.querySelector<HTMLElement>('[data-model-hub]')!
  expect(hubEl.getAttribute('data-external-modal')).toBe('custom:1')
  const disclosure = host.querySelector<HTMLDetailsElement>('.arkme-model-settings-native-disclosure')!
  await act(async () => {
    disclosure.open = true
    disclosure.dispatchEvent(new Event('toggle'))
  })
  const frame = host.querySelector('iframe')!
  expect(frame.isConnected).toBe(true)

  // Keyboard navigation across the 3 tabs
  await act(async () => tab('用量与额度').click())
  tab('用量与额度').focus()
  await act(async () => tab('用量与额度').dispatchEvent(new KeyboardEvent('keydown', { key: 'Home', bubbles: true })))
  expect(document.activeElement).toBe(tab('模型广场'))
  expect(tab('模型广场').getAttribute('aria-selected')).toBe('true')

  // Account switch resets mounted scope cleanly
  await act(async () => arkmeAuthStore.setAuth({ status: 'authenticated', environment: 'prod', userId: 22 }))
  expect(frame.isConnected).toBe(false)
  expect(host.querySelector('[data-model-hub]')?.getAttribute('data-model-hub')).toBe('prod:22')

  // initialTab="official" maps to hub pre-filtered to official
  await act(async () => root.render(<ArkmeModelSettings initialTab="official" />))
  expect(host.querySelector('[data-model-hub]')?.getAttribute('data-initial-filter')).toBe('official')

  // Logout unmounts configuration surface
  await act(async () => arkmeAuthStore.setAuth({ status: 'logged-out', environment: 'prod' }))
  expect(host.querySelector('iframe')).toBeNull()
  expect(host.textContent).toContain('登录后查看模型设置')
})
