// @vitest-environment jsdom
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const { authStateRef, resizeCallbacks } = vi.hoisted(() => ({
  authStateRef: {
    current: {
      auth: { status: 'authenticated', userId: 11, environment: 'prod' },
    } as { auth?: { status: string; userId?: number; environment?: string } },
  },
  resizeCallbacks: new Map<Element, () => void>(),
}))

vi.mock('../src/client/auth-store.js', () => ({
  arkmeAuthStore: {
    subscribe: () => () => undefined,
    getSnapshot: () => authStateRef.current,
    refresh: async () => authStateRef.current,
  },
}))

vi.mock('../src/client/api.js', () => ({
  callArkme: vi.fn(async () => ({ eligible: true, killSwitch: false })),
}))

vi.mock('../src/client/locale.js', () => ({
  tr: (text: string) => text,
  useArkmeLocale: () => 'zh-CN',
}))

vi.mock('../src/client/modal-interactions.css?inline', async () => {
  const { readFileSync } = await import('node:fs')
  return { default: readFileSync('src/client/modal-interactions.css', 'utf8') }
})

import {
  ARKO_MAIN_WINDOW_TOP_DRAG_SAFE_INSET_PX,
  ARKO_MINIAPP_TOP_DRAG_SAFE_INSET_PX,
  ArkmeFloatingArkoCompanion,
  ArkmeQuickArkoWindow,
} from '../src/client/ArkmeFloatingArkoCompanion.js'

class MockResizeObserver {
  private readonly cb: () => void
  private readonly observed = new Set<Element>()
  constructor(cb: () => void) {
    this.cb = cb
  }
  observe(el: Element) {
    this.observed.add(el)
    resizeCallbacks.set(el, this.cb)
  }
  unobserve(el: Element) {
    this.observed.delete(el)
    if (resizeCallbacks.get(el) === this.cb) resizeCallbacks.delete(el)
  }
  disconnect() {
    this.observed.forEach(el => {
      if (resizeCallbacks.get(el) === this.cb) resizeCallbacks.delete(el)
    })
    this.observed.clear()
  }
}

let root: Root | undefined

function dispatchPointer(
  el: EventTarget,
  type: string,
  init: { clientX: number; clientY: number; button?: number; buttons?: number; pointerId?: number; pointerType?: string },
) {
  const ev = new MouseEvent(type, {
    bubbles: true,
    clientX: init.clientX,
    clientY: init.clientY,
    button: init.button ?? 0,
    buttons: init.buttons ?? (type === 'pointerup' ? 0 : 1),
  })
  Object.defineProperty(ev, 'pointerId', { value: init.pointerId ?? 1 })
  Object.defineProperty(ev, 'pointerType', { value: init.pointerType ?? 'mouse' })
  el.dispatchEvent(ev)
}

beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  vi.stubGlobal('ResizeObserver', MockResizeObserver)
  resizeCallbacks.clear()
  Object.defineProperty(window, 'innerWidth', { value: 1280, configurable: true })
  Object.defineProperty(window, 'innerHeight', { value: 820, configurable: true })
  if (!Element.prototype.scrollIntoView) {
    Element.prototype.scrollIntoView = () => undefined
  }
  if (!Element.prototype.setPointerCapture) {
    Element.prototype.setPointerCapture = () => undefined
  }
  if (!Element.prototype.releasePointerCapture) {
    Element.prototype.releasePointerCapture = () => undefined
  }
  if (!Element.prototype.hasPointerCapture) {
    Element.prototype.hasPointerCapture = () => false
  }
  window.localStorage.clear()
  authStateRef.current = {
    auth: { status: 'authenticated', userId: 11, environment: 'prod' },
  }
})

afterEach(async () => {
  if (root) {
    await act(async () => {
      root!.unmount()
    })
  }
  root = undefined
  document.body.replaceChildren()
  document.head.querySelectorAll('[data-plugin-css]').forEach(node => node.remove())
  resizeCallbacks.clear()
  vi.unstubAllGlobals()
})

describe('ArkmeFloatingArkoCompanion quick-window layout & floating header drag', () => {
  it('renders authenticated quick-window with full-height fixed root, flex-safe scroll container, region role, modal-interactions stylesheet, and drag header', async () => {
    const host = document.createElement('div')
    document.body.appendChild(host)
    root = createRoot(host)

    await act(async () => {
      root!.render(<ArkmeQuickArkoWindow />)
    })

    const modalCss = document.head.querySelector('style[data-plugin-css="@senguoyun/dsh-arkme/modal-interactions"]')
    expect(modalCss).not.toBeNull()

    const rootEl = host.querySelector<HTMLElement>('[data-arko-companion="true"]')!
    expect(rootEl.getAttribute('data-arko-surface')).toBe('quick-window')
    expect(rootEl.style.position).toBe('fixed')
    expect(['0', '0px']).toContain(rootEl.style.inset)
    expect(rootEl.style.width).toBe('100%')
    expect(rootEl.style.height).toBe('100%')
    expect(rootEl.style.overflow).toBe('hidden')

    const panel = host.querySelector<HTMLElement>('[data-arko-floating-panel="true"]')!
    expect(panel.getAttribute('role')).toBe('region')
    expect(panel.style.height).toBe('100%')
    expect(panel.style.minHeight).toBe('0')
    expect(panel.style.overflow).toBe('hidden')

    const header = host.querySelector<HTMLElement>('[data-arko-floating-header="true"]')!
    expect(header.getAttribute('data-arkme-window-drag-region')).toBe('quick-window')
    expect(header.getAttribute('data-arko-quick-drag-active')).toBe('true')
    expect(header.style.flexShrink).toBe('0')
    expect(header.style.userSelect).toBe('none')

    const messages = host.querySelector<HTMLElement>('[data-arko-messages-scroll="true"]')!
    expect(messages.style.flex).toContain('1')
    expect(messages.style.minHeight).toBe('0')

    const form = host.querySelector<HTMLElement>('[data-arko-composer-form="true"]')!
    expect(form.style.flexShrink).toBe('0')

    const textarea = host.querySelector<HTMLTextAreaElement>('textarea')!
    expect(textarea.placeholder).toBe('问 Arko，支持粘贴链接或截图')
    expect(textarea.style.height).toBe('34px')
    expect(textarea.style.overflowY).toBe('hidden')
  })

  it('renders unauthenticated quick-window with matching full-height fixed root', async () => {
    authStateRef.current = { auth: { status: 'unauthenticated' } }
    const host = document.createElement('div')
    document.body.appendChild(host)
    root = createRoot(host)

    await act(async () => {
      root!.render(<ArkmeQuickArkoWindow />)
    })

    const rootEl = host.querySelector<HTMLElement>('[data-arko-companion="true"]')!
    expect(rootEl.style.position).toBe('fixed')
    expect(['0', '0px']).toContain(rootEl.style.inset)
    expect(rootEl.style.height).toBe('100%')
  })

  it('captures pointer immediately on header pointerdown, handles blur/buttons=0 recovery, enforces top safe-band, and marks safe-floating allowlist', async () => {
    const host = document.createElement('div')
    document.body.appendChild(host)
    root = createRoot(host)

    await act(async () => {
      root!.render(<ArkmeFloatingArkoCompanion surface="main" />)
    })

    const orb = host.querySelector<HTMLButtonElement>('button[aria-label="打开 Arko 随身浮窗"]')!
    await act(async () => {
      dispatchPointer(orb, 'pointerdown', { clientX: 1200, clientY: 600 })
      dispatchPointer(orb, 'pointerup', { clientX: 1200, clientY: 600 })
    })

    const panel = host.querySelector<HTMLElement>('[data-arko-floating-panel="true"]')!
    expect(panel.getAttribute('role')).toBe('dialog')
    expect(panel.getAttribute('data-arkme-drag-safe-floating')).toBe('true')
    const initialLeft = Number.parseFloat(panel.style.left)
    const initialTop = Number.parseFloat(panel.style.top)
    expect(initialTop).toBeGreaterThanOrEqual(ARKO_MAIN_WINDOW_TOP_DRAG_SAFE_INSET_PX)

    const header = host.querySelector<HTMLElement>('[data-arko-drag-handle="true"]')!
    const captureSpy = vi.spyOn(header, 'setPointerCapture')

    // Drag header up-left past top safe-band: pointerCapture happens immediately on pointerdown
    await act(async () => {
      dispatchPointer(header, 'pointerdown', { clientX: 900, clientY: 250, pointerId: 1 })
    })
    expect(captureSpy).toHaveBeenCalledWith(1)

    await act(async () => {
      dispatchPointer(header, 'pointermove', { clientX: 600, clientY: -200, pointerId: 1, buttons: 1 })
      dispatchPointer(header, 'pointerup', { clientX: 600, clientY: -200, pointerId: 1, buttons: 0 })
    })

    expect(Number.parseFloat(panel.style.left)).toBe(initialLeft - 300)
    expect(Number.parseFloat(panel.style.top)).toBe(ARKO_MAIN_WINDOW_TOP_DRAG_SAFE_INSET_PX)

    // Reset button restores default position
    const resetBtn = host.querySelector<HTMLButtonElement>('button[title="还原默认窗口位置与大小"]')!
    await act(async () => {
      resetBtn.click()
    })
    expect(Number.parseFloat(panel.style.left)).toBe(initialLeft)
    expect(Number.parseFloat(panel.style.top)).toBe(initialTop)

    // Simulate pointerdown followed by window blur (e.g. iframe took focus): must NOT strand state
    await act(async () => {
      dispatchPointer(header, 'pointerdown', { clientX: 900, clientY: 250, pointerId: 2 })
      window.dispatchEvent(new Event('blur'))
    })

    // Next drag succeeds and auto-finalizes if buttons === 0 is observed during move
    await act(async () => {
      dispatchPointer(header, 'pointerdown', { clientX: 900, clientY: 250, pointerId: 3 })
      dispatchPointer(window, 'pointermove', { clientX: 760, clientY: 220, pointerId: 3, buttons: 1 })
      dispatchPointer(window, 'pointermove', { clientX: 700, clientY: 220, pointerId: 3, buttons: 0 })
    })
    expect(Number.parseFloat(panel.style.left)).toBe(initialLeft - 140)

    // Resizing window wider mid-drag immediately expands allowed horizontal drag bounds (no stale closure clamp)
    await act(async () => {
      dispatchPointer(header, 'pointerdown', { clientX: 700, clientY: 250, pointerId: 4 })
      Object.defineProperty(window, 'innerWidth', { value: 1800, configurable: true })
      window.dispatchEvent(new Event('resize'))
      dispatchPointer(window, 'pointermove', { clientX: 1400, clientY: 250, pointerId: 4, buttons: 1 })
      dispatchPointer(window, 'pointerup', { clientX: 1400, clientY: 250, pointerId: 4, buttons: 0 })
    })
    expect(Number.parseFloat(panel.style.left)).toBeGreaterThan(1280 - 410 - 12)
  })

  it('re-syncs multiline composer height and re-attaches ResizeObserver after suppressed hide/restore cycle', async () => {
    const host = document.createElement('div')
    document.body.appendChild(host)
    root = createRoot(host)

    await act(async () => {
      root!.render(<ArkmeFloatingArkoCompanion surface="main" suppressed={false} />)
    })

    const orb = host.querySelector<HTMLButtonElement>('button[aria-label="打开 Arko 随身浮窗"]')!
    await act(async () => {
      dispatchPointer(orb, 'pointerdown', { clientX: 1200, clientY: 600 })
      dispatchPointer(orb, 'pointerup', { clientX: 1200, clientY: 600 })
    })

    const firstTextarea = host.querySelector<HTMLTextAreaElement>('textarea')!
    const setter = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!
    await act(async () => {
      setter.call(firstTextarea, '第一行内容\n第二行内容\n第三行内容')
      firstTextarea.dispatchEvent(new Event('input', { bubbles: true }))
    })

    // Temporarily hide via suppressed=true (unmounts textarea DOM while preserving draft & panelOpen)
    await act(async () => {
      root!.render(<ArkmeFloatingArkoCompanion surface="main" suppressed={true} />)
    })
    expect(host.querySelector('textarea')).toBeNull()

    // Restore suppressed=false: new textarea node must receive height sync and ResizeObserver
    await act(async () => {
      root!.render(<ArkmeFloatingArkoCompanion surface="main" suppressed={false} />)
    })
    const restoredTextarea = host.querySelector<HTMLTextAreaElement>('textarea')!
    expect(restoredTextarea).not.toBe(firstTextarea)
    expect(restoredTextarea.value).toBe('第一行内容\n第二行内容\n第三行内容')

    Object.defineProperty(restoredTextarea, 'scrollHeight', { value: 78, configurable: true })
    const roCallback = resizeCallbacks.get(restoredTextarea)
    expect(roCallback).toBeTypeOf('function')
    await act(async () => {
      roCallback!()
    })
    expect(restoredTextarea.style.height).toBe('78px')
    expect(restoredTextarea.style.overflowY).toBe('hidden')
  })

  it('keeps miniapp drawer inside narrow container via CSS fallback before measurement AND clamps accurately once offsetParent is measured & resized', async () => {
    // 1. Pre-measurement CSS fallback (no offsetParent dimensions yet)
    const unmeasuredHost = document.createElement('div')
    unmeasuredHost.style.position = 'relative'
    document.body.appendChild(unmeasuredHost)
    root = createRoot(unmeasuredHost)

    await act(async () => {
      root!.render(<ArkmeFloatingArkoCompanion surface="miniapp" />)
    })

    const orb1 = unmeasuredHost.querySelector<HTMLButtonElement>('button[aria-label="打开 Arko 随身浮窗"]')!
    await act(async () => {
      dispatchPointer(orb1, 'pointerdown', { clientX: 380, clientY: 600 })
      dispatchPointer(orb1, 'pointerup', { clientX: 380, clientY: 600 })
    })

    const fallbackPanel = unmeasuredHost.querySelector<HTMLElement>('[data-arko-floating-panel="true"]')!
    expect(fallbackPanel.style.position).toBe('absolute')
    expect(fallbackPanel.style.right).toBe('16px')
    expect(fallbackPanel.style.bottom).toBe('16px')
    expect(fallbackPanel.style.left).toBe('')

    await act(async () => {
      root!.unmount()
    })

    // 2. Measured offsetParent (430x720) + ResizeObserver shrinking container to 340x500
    const measuredHost = document.createElement('div')
    measuredHost.style.position = 'relative'
    let containerW = 430
    let containerH = 720
    Object.defineProperty(measuredHost, 'clientWidth', { get: () => containerW, configurable: true })
    Object.defineProperty(measuredHost, 'clientHeight', { get: () => containerH, configurable: true })
    document.body.appendChild(measuredHost)

    const origOffsetParentDesc = Object.getOwnPropertyDescriptor(HTMLElement.prototype, 'offsetParent')
    Object.defineProperty(HTMLElement.prototype, 'offsetParent', {
      get() {
        return measuredHost.contains(this) && this !== measuredHost ? measuredHost : null
      },
      configurable: true,
    })

    try {
      root = createRoot(measuredHost)
      await act(async () => {
        root!.render(<ArkmeFloatingArkoCompanion surface="miniapp" />)
      })

      const orb2 = measuredHost.querySelector<HTMLButtonElement>('button[aria-label="打开 Arko 随身浮窗"]')!
      await act(async () => {
        dispatchPointer(orb2, 'pointerdown', { clientX: 380, clientY: 600 })
        dispatchPointer(orb2, 'pointerup', { clientX: 380, clientY: 600 })
      })

      const panel = measuredHost.querySelector<HTMLElement>('[data-arko-floating-panel="true"]')!
      expect(Number.parseFloat(panel.style.width)).toBe(370)
      expect(Number.parseFloat(panel.style.height)).toBe(520)
      expect(Number.parseFloat(panel.style.left)).toBe(44)
      expect(Number.parseFloat(panel.style.top)).toBe(184)
      expect(Number.parseFloat(panel.style.top)).toBeGreaterThanOrEqual(ARKO_MINIAPP_TOP_DRAG_SAFE_INSET_PX)

      // Shrink container to 340x500 via ResizeObserver -> drawer re-clamps inside container & below top safe-band
      containerW = 340
      containerH = 500
      const containerRo = resizeCallbacks.get(measuredHost)
      expect(containerRo).toBeTypeOf('function')
      await act(async () => {
        containerRo!()
      })
      const shrunkW = Number.parseFloat(panel.style.width)
      const shrunkH = Number.parseFloat(panel.style.height)
      const shrunkLeft = Number.parseFloat(panel.style.left)
      const shrunkTop = Number.parseFloat(panel.style.top)
      expect(shrunkW).toBeLessThanOrEqual(340 - 24)
      expect(shrunkTop).toBeGreaterThanOrEqual(ARKO_MINIAPP_TOP_DRAG_SAFE_INSET_PX)
      expect(shrunkLeft + shrunkW).toBeLessThanOrEqual(340 - 12)
      expect(shrunkTop + shrunkH).toBeLessThanOrEqual(500 - 16)
    } finally {
      if (origOffsetParentDesc) {
        Object.defineProperty(HTMLElement.prototype, 'offsetParent', origOffsetParentDesc)
      } else {
        delete (HTMLElement.prototype as { offsetParent?: unknown }).offsetParent
      }
    }
  })

  it('isolates desktopTaskAbortRef from activeRunAbortRef so task stop/exit never cancels ordinary Arko turns (R1-014)', async () => {
    const { callArkme } = await import('../src/client/api.js')
    const mockCall = vi.mocked(callArkme)
    const origImpl = mockCall.getMockImplementation()
    let messageSignal: AbortSignal | undefined
    let askSignal: AbortSignal | undefined
    mockCall.mockImplementation(async (op: string, params?: Record<string, unknown>, signal?: AbortSignal) => {
      if (op === 'arko.ask') {
        askSignal = signal
        return await new Promise((_resolve, reject) => {
          signal?.addEventListener('abort', () => reject(Object.assign(new Error('aborted'), { name: 'AbortError' })), { once: true })
        })
      }
      if (op === 'arko.task.session' && params?.action === 'startByCode') {
        return {
          instance: { instance_uid: 'inst-1', status: 'COLLECTING', version: 1, collected_fields: {} },
          definition: { share_code: 'AbCd1234', title: '测试表单', fields: [], disable_memory_save: false },
          privacy_bar: { respondent_mode: 'standard' },
          messages: [],
        }
      }
      if (op === 'arko.task.session' && params?.action === 'message') {
        messageSignal = signal
        return await new Promise((_resolve, reject) => {
          signal?.addEventListener('abort', () => reject(Object.assign(new Error('aborted'), { name: 'AbortError' })), { once: true })
        })
      }
      return { eligible: true, killSwitch: false }
    })
    const host = document.createElement('div')
    document.body.appendChild(host)
    root = createRoot(host)
    try {
      await act(async () => {
        root!.render(<ArkmeFloatingArkoCompanion />)
      })
      const orb = host.querySelector<HTMLButtonElement>('button[aria-label="打开 Arko 随身浮窗"]')!
      await act(async () => {
        dispatchPointer(orb, 'pointerdown', { clientX: 380, clientY: 600 })
        dispatchPointer(orb, 'pointerup', { clientX: 380, clientY: 600 })
      })
      const textarea = host.querySelector<HTMLTextAreaElement>('textarea')!
      const setter = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!
      await act(async () => {
        setter.call(textarea, '普通对话')
        textarea.dispatchEvent(new Event('input', { bubbles: true }))
      })
      await act(async () => {
        textarea.closest('form')!.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }))
      })
      expect(askSignal?.aborted).toBe(false)

      // Mount task form while ordinary Arko ask is in flight -> ask MUST remain un-aborted.
      await act(async () => {
        root!.render(<ArkmeFloatingArkoCompanion pendingTaskMount={{ shareCode: 'AbCd1234', nonce: 1 }} />)
      })
      expect(askSignal?.aborted).toBe(false)
      await act(async () => {
        setter.call(textarea, '填写测试内容')
        textarea.dispatchEvent(new Event('input', { bubbles: true }))
      })
      await act(async () => {
        textarea.closest('form')!.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }))
      })
      expect(messageSignal?.aborted).toBe(false)
      const stopBtn = [...host.querySelectorAll('button')].find(b => b.textContent?.trim() === '停止')!
      await act(async () => { stopBtn.click() })
      expect(messageSignal?.aborted).toBe(true)
      expect(askSignal?.aborted).toBe(false)
      expect(host.textContent).toContain('已停止本次等待')
    } finally {
      await act(async () => { root?.unmount() })
      root = undefined
      host.remove()
      if (origImpl) mockCall.mockImplementation(origImpl)
    }
  })
})
