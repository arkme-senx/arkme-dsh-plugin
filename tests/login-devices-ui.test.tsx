// @vitest-environment jsdom
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { LoginDeviceEntry } from '../src/client/ArkmeLoginDevices.js'
import { ArkmeProductNavigation } from '../src/client/ArkmeProductNavigation.js'
import { arkmeAuthStore } from '../src/client/auth-store.js'
import {
  publishLoginDeviceChange,
  publishLoginDeviceSurfaceRefresh,
} from '../src/client/login-device-events.js'
import { arkmeUi } from '../src/client/ui-controller.js'

const mocks = vi.hoisted(() => ({ call: vi.fn() }))
vi.mock('../src/client/api.js', () => ({ callArkme: mocks.call }))

describe('desktop login device entry & system miniapp launch', () => {
  let root: Root
  let host: HTMLDivElement

  beforeEach(() => {
    ;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
    host = document.createElement('div')
    document.body.append(host)
    root = createRoot(host)
    mocks.call.mockReset().mockResolvedValue({ accountScope: 'test:7', total: 0 })
    arkmeUi.dismissMiniAppLaunch()
  })

  afterEach(async () => {
    await act(async () => { root.unmount() })
    host.remove()
    arkmeUi.dismissMiniAppLaunch()
  })

  it('shows default label until summary resolves and updates live on surface refresh without cross-account leakage', async () => {
    mocks.call.mockResolvedValueOnce({ accountScope: 'test:7', total: 0 })
    await act(async () => { root.render(<LoginDeviceEntry accountScope="test:7" onOpen={() => {}} />) })
    expect(host.textContent).toBe('登录设备管理')
    expect(mocks.call).toHaveBeenCalledWith('account.devices.summary', { accountScope: 'test:7' }, expect.any(AbortSignal))

    mocks.call.mockResolvedValueOnce({ accountScope: 'test:7', total: 3 })
    await act(async () => { publishLoginDeviceSurfaceRefresh('test:7') })
    expect(host.textContent).toBe('已在3台设备上登录')

    // Events for another account must not trigger a reload or overwrite the badge.
    const callsBefore = mocks.call.mock.calls.length
    await act(async () => { publishLoginDeviceSurfaceRefresh('test:99') })
    await act(async () => { publishLoginDeviceChange('test:99', true) })
    expect(mocks.call.mock.calls.length).toBe(callsBefore)
    expect(host.textContent).toBe('已在3台设备上登录')

    // Realtime connection updates for the active account trigger a fresh summary read.
    mocks.call.mockResolvedValueOnce({ accountScope: 'test:7', total: 2 })
    await act(async () => { publishLoginDeviceChange('test:7', true) })
    expect(host.textContent).toBe('已在2台设备上登录')
  })

  it('falls back cleanly to default label when summary fails', async () => {
    mocks.call.mockRejectedValueOnce(new Error('network error'))
    await act(async () => { root.render(<LoginDeviceEntry accountScope="test:7" onOpen={() => {}} />) })
    expect(host.textContent).toBe('登录设备管理')
  })

  it('opens the official account-devices system MiniApp from the bottom-left avatar popover without mounting any legacy modal', async () => {
    arkmeAuthStore.setAuth({ status: 'authenticated', environment: 'test', userId: 11 })
    mocks.call.mockImplementation(async (op: string) => {
      if (op === 'account.devices.summary') return { accountScope: 'test:11', total: 2 }
      return new Promise(() => {})
    })

    await act(async () => { root.render(<ArkmeProductNavigation compact={false} />) })
    const profileBtn = host.querySelector<HTMLButtonElement>('[aria-label="个人资料"]')!
    await act(async () => { profileBtn.click() })

    const entryBtn = document.body.querySelector<HTMLButtonElement>('.device-profile-entry')
    expect(entryBtn).not.toBeNull()
    expect(entryBtn?.textContent).toContain('已在2台设备上登录')

    await act(async () => { entryBtn!.click() })

    // Popover closes, no legacy <dialog class="device-dialog"> is rendered, and systemSlug launch is dispatched.
    expect(document.body.querySelector('.device-dialog')).toBeNull()
    expect(document.body.querySelector('.arkme-redesign-profile-popover')).toBeNull()
    expect(arkmeUi.getViewSnapshot().miniAppLaunchRequest).toMatchObject({
      systemSlug: 'account-devices',
      launchSource: 'avatar_menu',
      launchParams: { tab: 'devices', entry: 'settings' },
      accountKey: 'test:11',
    })
  })
})
