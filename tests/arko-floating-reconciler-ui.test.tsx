// @vitest-environment jsdom
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const { authStateRef, callArkmeMock, showArkoHomeMock, openDshSettingsMock, openMainArkoMock } = vi.hoisted(() => ({
  authStateRef: {
    current: {
      auth: { status: 'authenticated', userId: 11, environment: 'prod' },
    } as { auth?: { status: string; userId?: number; environment?: string } },
  },
  callArkmeMock: vi.fn(),
  showArkoHomeMock: vi.fn(),
  openDshSettingsMock: vi.fn(),
  openMainArkoMock: vi.fn().mockResolvedValue(true),
}))

vi.mock('../src/client/auth-store.js', () => ({
  arkmeAuthStore: {
    subscribe: () => () => undefined,
    getSnapshot: () => authStateRef.current,
    refresh: async () => authStateRef.current,
  },
}))

vi.mock('../src/client/api.js', () => ({
  callArkme: callArkmeMock,
}))

vi.mock('../src/client/locale.js', () => ({
  tr: (text: string) => text,
  useArkmeLocale: () => 'zh-CN',
}))

vi.mock('../src/client/modal-interactions.css?inline', async () => {
  const { readFileSync } = await import('node:fs')
  return { default: readFileSync('src/client/modal-interactions.css', 'utf8') }
})

vi.mock('../src/client/ui-controller.js', async () => {
  const actual = await vi.importActual<typeof import('../src/client/ui-controller.js')>('../src/client/ui-controller.js')
  return {
    ...actual,
    arkmeUi: {
      ...actual.arkmeUi,
      showArkoHome: showArkoHomeMock,
      openDshSettings: openDshSettingsMock,
    },
  }
})

import { ArkmeFloatingArkoCompanion } from '../src/client/ArkmeFloatingArkoCompanion.js'

async function flushUi(rounds = 6): Promise<void> {
  for (let i = 0; i < rounds; i += 1) {
    await act(async () => {
      await Promise.resolve()
      await new Promise(resolve => setTimeout(resolve, 10))
    })
  }
}

function setTextareaValue(el: HTMLTextAreaElement, value: string): void {
  const setter = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')?.set
  setter?.call(el, value)
  el.dispatchEvent(new Event('input', { bubbles: true }))
}

function findButtonByText(container: HTMLElement, matcher: string | RegExp): HTMLButtonElement | undefined {
  const buttons = Array.from(container.querySelectorAll('button'))
  return buttons.find(btn => {
    const txt = (btn.textContent || '').trim()
    return typeof matcher === 'string' ? txt === matcher : matcher.test(txt)
  })
}

async function openFloatingDrawer(container: HTMLElement): Promise<HTMLTextAreaElement> {
  await flushUi()
  const orb = container.querySelector('button[aria-label="打开 Arko 随身浮窗"]') as HTMLButtonElement | null
  expect(orb).toBeTruthy()
  await act(async () => {
    const down = new MouseEvent('pointerdown', { bubbles: true, button: 0, clientX: 500, clientY: 500 })
    Object.defineProperty(down, 'pointerId', { value: 1 })
    const up = new MouseEvent('pointerup', { bubbles: true, button: 0, clientX: 500, clientY: 500 })
    Object.defineProperty(up, 'pointerId', { value: 1 })
    orb!.dispatchEvent(down)
    orb!.dispatchEvent(up)
  })
  await flushUi()
  const textarea = container.querySelector('textarea') as HTMLTextAreaElement | null
  expect(textarea).toBeTruthy()
  return textarea!
}

describe('ArkmeFloatingArkoCompanion reconciler UI', () => {
  let host: HTMLDivElement
  let root: Root | null = null

  beforeEach(() => {
    vi.clearAllMocks()
    ;(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
    openMainArkoMock.mockResolvedValue(true)
    window.history.replaceState({}, '', '/')
    delete (window as unknown as { arkmeArkoFloat?: unknown }).arkmeArkoFloat
    Element.prototype.scrollIntoView = vi.fn()
    Element.prototype.setPointerCapture = vi.fn()
    Element.prototype.releasePointerCapture = vi.fn()
    host = document.createElement('div')
    document.body.appendChild(host)
    root = createRoot(host)
  })

  afterEach(async () => {
    if (root) {
      await act(async () => {
        root!.unmount()
      })
      root = null
    }
    host.remove()
  })

  it('sends waitSeconds=15, allows stopping wait and refreshing without re-sending arko.ask', async () => {
    let resolveStatus = false
    callArkmeMock.mockImplementation(async (method: string) => {
      if (method === 'arko.eligibility') return { eligible: true, killSwitch: false }
      if (method === 'arko.thinking.get') return { mode: 'auto' }
      if (method === 'arko.ask') {
        return {
          sessionId: 18968,
          runUid: 'run-ui-refresh',
          assistantMsgId: 90542,
          status: 'running',
          timedOut: true,
          text: '',
        }
      }
      if (method === 'arko.run.status') {
        return resolveStatus
          ? { status: 'completed', surfaceAssistantMsgId: 90542 }
          : { status: 'running', surfaceAssistantMsgId: 90542 }
      }
      if (method === 'arko.messages') {
        return {
          items: [{ messageId: 90542, role: 'assistant', text: '刷新后已拿到最终结果', runStatus: 'completed', status: 1 }],
          hasMore: false,
          scanned: 1,
          consistency: 'live',
        }
      }
      return {}
    })

    await act(async () => {
      root!.render(<ArkmeFloatingArkoCompanion surface="miniapp" />)
    })
    const textarea = await openFloatingDrawer(host)
    await act(async () => {
      setTextareaValue(textarea, '把报错转给开工bot')
    })
    const sendBtn = findButtonByText(host, '发送')
    expect(sendBtn).toBeTruthy()
    await act(async () => {
      sendBtn!.click()
    })
    await flushUi()

    expect(callArkmeMock).toHaveBeenCalledWith(
      'arko.ask',
      expect.objectContaining({ waitSeconds: 15, text: '把报错转给开工bot' }),
      expect.any(AbortSignal),
    )

    const stopBtn = findButtonByText(host, '停止等待')
    expect(stopBtn).toBeTruthy()
    await act(async () => {
      stopBtn!.click()
    })
    await flushUi()

    const refreshBtn = findButtonByText(host, '立即刷新')
    expect(refreshBtn).toBeTruthy()
    resolveStatus = true
    await act(async () => {
      refreshBtn!.click()
    })
    await flushUi()

    expect(host.textContent).toContain('刷新后已拿到最终结果')
    const askCalls = callArkmeMock.mock.calls.filter(([method]) => method === 'arko.ask')
    expect(askCalls).toHaveLength(1)
  })

  it('renders model_timeout failure card with switch-model & main-chat buttons and no raw retry button', async () => {
    callArkmeMock.mockImplementation(async (method: string) => {
      if (method === 'arko.eligibility') return { eligible: true, killSwitch: false }
      if (method === 'arko.thinking.get') return { mode: 'auto' }
      if (method === 'arko.ask') {
        return {
          sessionId: 18968,
          runUid: 'run-ui-timeout',
          assistantMsgId: 90542,
          status: 'running',
          timedOut: true,
          text: '',
        }
      }
      if (method === 'arko.run.status') {
        return { status: 'failed', errorCode: 'model_timeout', surfaceAssistantMsgId: 90542 }
      }
      if (method === 'arko.messages') {
        return {
          items: [{ messageId: 90542, role: 'assistant', text: '', runStatus: 'failed', errorCode: 'model_timeout', status: 3 }],
          hasMore: false,
          scanned: 1,
          consistency: 'live',
        }
      }
      return {}
    })

    await act(async () => {
      root!.render(<ArkmeFloatingArkoCompanion surface="miniapp" />)
    })
    const textarea = await openFloatingDrawer(host)
    await act(async () => {
      setTextareaValue(textarea, '转发报错')
    })
    await act(async () => {
      findButtonByText(host, '发送')!.click()
    })
    await flushUi()

    expect(host.textContent).toContain('当前模型响应超时')
    expect(findButtonByText(host, '去切换模型')).toBeTruthy()
    expect(findButtonByText(host, '前往完整对话 ↗')).toBeTruthy()
    expect(findButtonByText(host, '重试')).toBeUndefined()
  })

  it('does not duplicate identical error text on direct-failed arko.ask, but preserves distinct partial content', async () => {
    callArkmeMock.mockImplementation(async (method: string) => {
      if (method === 'arko.eligibility') return { eligible: true, killSwitch: false }
      if (method === 'arko.thinking.get') return { mode: 'auto' }
      if (method === 'arko.ask') {
        return {
          sessionId: 18968,
          runUid: 'run-direct-dup',
          assistantMsgId: 90549,
          status: 'failed',
          text: '上游网关超时',
          errorMessage: '上游网关超时',
          run: { status: 'failed', errorCode: 'upstream_error' },
        }
      }
      return {}
    })

    await act(async () => {
      root!.render(<ArkmeFloatingArkoCompanion surface="miniapp" />)
    })
    const textarea = await openFloatingDrawer(host)
    await act(async () => {
      setTextareaValue(textarea, '直接失败去重')
    })
    await act(async () => {
      findButtonByText(host, '发送')!.click()
    })
    await flushUi()

    const dupMatches = (host.textContent || '').match(/上游网关超时/g) ?? []
    expect(dupMatches).toHaveLength(1)

    // Distinct partial text before failure should be preserved alongside the error card.
    callArkmeMock.mockImplementation(async (method: string) => {
      if (method === 'arko.eligibility') return { eligible: true, killSwitch: false }
      if (method === 'arko.thinking.get') return { mode: 'auto' }
      if (method === 'arko.ask') {
        return {
          sessionId: 18968,
          runUid: 'run-direct-partial',
          assistantMsgId: 90550,
          status: 'failed',
          text: '已读取前两段报错日志',
          errorMessage: '后续工具调用失败',
          run: { status: 'failed', errorCode: 'upstream_error' },
        }
      }
      return {}
    })

    await act(async () => {
      setTextareaValue(textarea, '保留前置正文')
    })
    await act(async () => {
      findButtonByText(host, '发送')!.click()
    })
    await flushUi()

    expect(host.textContent).toContain('已读取前两段报错日志')
    expect(host.textContent).toContain('后续工具调用失败')
  })

  it('uses arkmeArkoFloat.openMainArko bridge in standalone miniapp windows instead of no-op local showArkoHome', async () => {
    window.history.replaceState({}, '', '/?arkmeMiniApp=1')
    ;(window as unknown as { arkmeArkoFloat?: { openMainArko: () => Promise<boolean> } }).arkmeArkoFloat = {
      openMainArko: openMainArkoMock,
    }

    callArkmeMock.mockImplementation(async (method: string) => {
      if (method === 'arko.eligibility') return { eligible: true, killSwitch: false }
      if (method === 'arko.thinking.get') return { mode: 'auto' }
      if (method === 'arko.ask') {
        return {
          sessionId: 18968,
          runUid: 'run-standalone-nav',
          assistantMsgId: 90555,
          status: 'running',
          timedOut: true,
          text: '',
        }
      }
      if (method === 'arko.run.status') {
        return { status: 'running', surfaceAssistantMsgId: 90555 }
      }
      return {}
    })

    await act(async () => {
      root!.render(<ArkmeFloatingArkoCompanion surface="miniapp" />)
    })
    const textarea = await openFloatingDrawer(host)
    await act(async () => {
      setTextareaValue(textarea, '在独立小程序窗口跳转主对话')
    })
    await act(async () => {
      findButtonByText(host, '发送')!.click()
    })
    await flushUi()

    const openMainButtons = Array.from(host.querySelectorAll('button')).filter(b =>
      (b.textContent || '').includes('完整对话 ↗'),
    )
    expect(openMainButtons.length).toBeGreaterThanOrEqual(2)
    await act(async () => {
      openMainButtons[openMainButtons.length - 1]!.click()
    })
    await flushUi()

    expect(openMainArkoMock).toHaveBeenCalledTimes(1)
    expect(showArkoHomeMock).not.toHaveBeenCalled()
  })

  it('reconciles direct completed arko.ask with empty text instead of leaving an invisible turn', async () => {
    callArkmeMock.mockImplementation(async (method: string) => {
      if (method === 'arko.eligibility') return { eligible: true, killSwitch: false }
      if (method === 'arko.thinking.get') return { mode: 'auto' }
      if (method === 'arko.ask') {
        return {
          sessionId: 18968,
          runUid: 'run-empty-direct',
          assistantMsgId: 90560,
          status: 'completed',
          timedOut: false,
          text: '',
        }
      }
      if (method === 'arko.run.status') {
        return { status: 'completed', surfaceAssistantMsgId: 90560 }
      }
      if (method === 'arko.messages') {
        return {
          items: [{ messageId: 90560, sessionId: 18968, role: 'assistant', runUid: 'run-empty-direct', text: '回填后的完整回复', runStatus: 'completed', status: 1 }],
          hasMore: false,
          scanned: 1,
          consistency: 'live',
        }
      }
      return {}
    })

    await act(async () => {
      root!.render(<ArkmeFloatingArkoCompanion surface="miniapp" />)
    })
    const textarea = await openFloatingDrawer(host)
    await act(async () => {
      setTextareaValue(textarea, '直返空正文也应自动回填')
    })
    await act(async () => {
      findButtonByText(host, '发送')!.click()
    })
    await flushUi()

    expect(host.textContent).toContain('回填后的完整回复')
  })

  it('preserves server assistant text when arko.ask returns direct screenshot confirmation action', async () => {
    callArkmeMock.mockImplementation(async (method: string) => {
      if (method === 'arko.eligibility') return { eligible: true, killSwitch: false }
      if (method === 'arko.thinking.get') return { mode: 'auto' }
      if (method === 'arko.ask') {
        return {
          sessionId: 18968,
          runUid: 'run-shot-with-text',
          assistantMsgId: 90561,
          status: 'waiting_tool',
          timedOut: false,
          text: '我需要截取当前邮箱页面来查看报错详情：',
          run: {
            status: 'waiting_tool',
            clientAction: {
              kind: 'client.screen.screenshot_share.v1',
              action_uid: 'act-shot-1',
              tool_call_id: 'tc-shot-1',
              tool_name: 'propose_screen_screenshot_share',
              policy: { reason: '查看页面报错' },
            },
          },
        }
      }
      return {}
    })

    await act(async () => {
      root!.render(<ArkmeFloatingArkoCompanion surface="miniapp" />)
    })
    const textarea = await openFloatingDrawer(host)
    await act(async () => {
      setTextareaValue(textarea, '截个图看看')
    })
    await act(async () => {
      findButtonByText(host, '发送')!.click()
    })
    await flushUi()

    expect(host.textContent).toContain('我需要截取当前邮箱页面来查看报错详情：')
    const statusCalls = callArkmeMock.mock.calls.filter(([method]) => method === 'arko.run.status')
    expect(statusCalls).toHaveLength(0)
  })
})
