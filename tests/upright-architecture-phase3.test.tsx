// @vitest-environment jsdom
import { act, type ReactNode } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  ArkmeShellSlotOutlet,
  ArkmeShellSlotRegistry,
  arkmeShellSlots,
  installArkmeShellExtensionsBridge,
} from '../src/client/arkme-shell-slots.js'
import { ArkmeDshEnginePanel } from '../src/client/ArkmeDshEnginePanel.js'
import { ArkoHomeHero } from '../src/client/ArkmeArkoHomeChrome.js'
import type { ArkmeDesktopEngineBridge, DesktopDshEngineState } from '../src/client/desktop-engine-store.js'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

let mountedRoot: Root | undefined
let mountedContainer: HTMLDivElement | undefined

function mountNode(node: ReactNode): HTMLDivElement {
  if (mountedRoot) {
    act(() => { mountedRoot!.unmount() })
    mountedRoot = undefined
  }
  mountedContainer?.remove()
  const container = document.createElement('div')
  document.body.appendChild(container)
  mountedContainer = container
  mountedRoot = createRoot(container)
  act(() => { mountedRoot!.render(node) })
  return container
}

afterEach(() => {
  if (mountedRoot) {
    act(() => { mountedRoot!.unmount() })
    mountedRoot = undefined
  }
  mountedContainer?.remove()
  mountedContainer = undefined
})

describe('Phase 3 Upright Architecture — Hot-Reloadable Isolated Shell Slots', () => {
  beforeEach(() => {
    for (const item of arkmeShellSlots.list('home.widgets')) {
      arkmeShellSlots.unregister('home.widgets', item.id)
    }
  })

  afterEach(() => {
    for (const item of arkmeShellSlots.list('home.widgets')) {
      arkmeShellSlots.unregister('home.widgets', item.id)
    }
  })

  it('registers, orders, hot-unmounts widgets and isolates crashing extensions via ErrorBoundary', () => {
    const spy = vi.spyOn(console, 'error').mockImplementation(() => undefined)
    try {
      const registry = new ArkmeShellSlotRegistry()
      const disposeB = registry.register({
        id: 'ext-second',
        slot: 'home.widgets',
        order: 20,
        title: '第二卡片',
        render: () => <div data-testid="widget-b">Widget B</div>,
      })
      registry.register({
        id: 'ext-first',
        slot: 'home.widgets',
        order: 10,
        title: '第一卡片',
        render: () => <div data-testid="widget-a">Widget A</div>,
      })
      registry.register({
        id: 'ext-broken',
        slot: 'home.widgets',
        order: 15,
        title: '故障扩展',
        render: () => { throw new Error('Simulated extension crash') },
      })

      const container = mountNode(<div data-testid="host-shell">
        <span>Host UI Alive</span>
        <ArkmeShellSlotOutlet slot="home.widgets" registry={registry} />
      </div>)

      expect(container.textContent).toContain('Host UI Alive')
      expect(container.querySelector('[data-testid="widget-a"]')?.textContent).toBe('Widget A')
      expect(container.querySelector('[data-testid="widget-b"]')?.textContent).toBe('Widget B')
      expect(container.textContent).toContain('故障扩展')
      expect(container.textContent).toContain('已安全隔离')

      // Hot-unregister updates immediately without remounting host.
      act(() => { disposeB() })
      expect(container.querySelector('[data-testid="widget-b"]')).toBeNull()
      expect(container.querySelector('[data-testid="widget-a"]')).not.toBeNull()
    } finally {
      spy.mockRestore()
    }
  })

  it('exposes window.arkmeShellExtensions bridge with hot register/list/unregister', () => {
    installArkmeShellExtensionsBridge(window)
    const bridge = (window as unknown as {
      arkmeShellExtensions?: {
        version: number
        slots: readonly string[]
        register: typeof arkmeShellSlots.register
        unregister: typeof arkmeShellSlots.unregister
        list: (slot: 'home.widgets') => readonly { id: string }[]
      }
    }).arkmeShellExtensions
    expect(bridge?.version).toBe(1)
    expect(bridge?.slots).toContain('home.widgets')
    const dispose = bridge!.register({
      id: 'live-widget',
      slot: 'home.widgets',
      render: () => <div>Live Widget</div>,
    })
    expect(bridge!.list('home.widgets').map(item => item.id)).toContain('live-widget')
    dispose()
    expect(bridge!.list('home.widgets').map(item => item.id)).not.toContain('live-widget')
  })
})

describe('Phase 3 Upright Architecture — DSH Engine Recovery Panel & Home Telemetry', () => {
  const win = window as Window & { arkmeDesktopEngine?: ArkmeDesktopEngineBridge }

  afterEach(() => {
    delete win.arkmeDesktopEngine
  })

  it('renders failed DSH engine panel with safe-mode quarantine, retry, and return home actions', async () => {
    const onStart = vi.fn(async () => undefined)
    const onRestart = vi.fn(async () => undefined)
    const onRepairSafeMode = vi.fn(async () => undefined)
    const onReturnHome = vi.fn()

    const container = mountNode(<ArkmeDshEnginePanel
      engine={{
        upright: true,
        status: 'failed',
        lazy: false,
        error: 'Plugin cordis-broken-ext crashed during boot',
      }}
      onStart={onStart}
      onRestart={onRestart}
      onRepairSafeMode={onRepairSafeMode}
      onReturnHome={onReturnHome}
    />)

    expect(container.textContent).toContain('本机电脑引擎（DSH）启动异常')
    expect(container.textContent).toContain('Plugin cordis-broken-ext crashed')
    expect(container.textContent).toContain('不影响日常使用')

    const buttons = [...container.querySelectorAll('button')]
    const safeModeBtn = buttons.find(btn => btn.textContent?.includes('安全模式启动'))
    const retryBtn = buttons.find(btn => btn.textContent?.includes('重试启动'))
    const returnBtn = buttons.find(btn => btn.textContent?.includes('返回 Arko 首页'))

    await act(async () => { safeModeBtn?.click() })
    expect(onRepairSafeMode).toHaveBeenCalledTimes(1)

    await act(async () => { retryBtn?.click() })
    expect(onRestart).toHaveBeenCalledTimes(1)

    act(() => { returnBtn?.click() })
    expect(onReturnHome).toHaveBeenCalledTimes(1)
  })

  it('reflects real desktop engine telemetry on ArkoHomeHero and updates live on state transitions', () => {
    let currentState: DesktopDshEngineState = { upright: true, status: 'starting', lazy: false }
    const listeners = new Set<(state: DesktopDshEngineState) => void>()
    win.arkmeDesktopEngine = {
      getState: () => currentState,
      onState: listener => {
        listeners.add(listener)
        return () => { listeners.delete(listener) }
      },
      start: async () => undefined,
      restart: async () => undefined,
      repairSafeMode: async () => undefined,
    }

    const onOpenDshEngine = vi.fn()
    const container = mountNode(<ArkoHomeHero
      displayName="Arko"
      accountKey="test:1"
      localReady={false}
      onOpenDshEngine={onOpenDshEngine}
    />)

    expect(container.textContent).toContain('Arko 在线')
    expect(container.textContent).toContain('本机 dsh 后台启动中')

    act(() => {
      currentState = { upright: true, status: 'failed', lazy: false, error: 'boom' }
      for (const listener of listeners) listener(currentState)
    })
    const btn = [...container.querySelectorAll('button')].find(b => b.textContent?.includes('本机 dsh 异常'))
    expect(btn).toBeTruthy()
    act(() => { btn?.click() })
    expect(onOpenDshEngine).toHaveBeenCalledTimes(1)

    act(() => {
      currentState = { upright: true, status: 'ready', lazy: false, url: 'http://127.0.0.1:4321' }
      for (const listener of listeners) listener(currentState)
    })
    expect(container.textContent).toContain('本机 dsh 就绪')
  })
})
