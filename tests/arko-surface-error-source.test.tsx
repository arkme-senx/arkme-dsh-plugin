// @vitest-environment jsdom
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { ArkmeArkoSurface } from '../src/client/ArkmeArkoSurface.js'
import { ArkmeClientError, callArkme } from '../src/client/api.js'
import { arkmeAuthStore } from '../src/client/auth-store.js'
import { arkmeArkoProfileStore } from '../src/client/arko-profile-store.js'
import { arkoModelCache } from '../src/client/arko-model-cache.js'
import { arkoTimelineMemory } from '../src/client/arko-timeline-memory.js'
import { ArkmeRequestQueueOverflowError, ArkmeStaleRequestError } from '../src/request-coordinator.js'

vi.mock('../src/client/api.js', async importOriginal => ({
  ...await importOriginal<typeof import('../src/client/api.js')>(),
  callArkme: vi.fn(),
}))

let root: Root
let host: HTMLDivElement

beforeEach(() => {
  arkoTimelineMemory.clear()
  arkoModelCache.clear()
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  vi.stubGlobal('requestAnimationFrame', (cb: FrameRequestCallback) => window.setTimeout(() => cb(performance.now()), 16))
  vi.stubGlobal('cancelAnimationFrame', (id: number) => window.clearTimeout(id))
  vi.spyOn(window, 'scrollBy').mockImplementation(() => {})
  Range.prototype.getBoundingClientRect = () => new DOMRect(20, 100, 1, 21)
  Range.prototype.getClientRects = () => ({ length: 0, item: () => null }) as unknown as DOMRectList
  arkmeArkoProfileStore.activateUser(undefined)
  arkmeAuthStore.setAuth({ status: 'authenticated', environment: 'test', userId: 10001 })
  host = document.createElement('div')
  document.body.appendChild(host)
  root = createRoot(host)
})

afterEach(async () => {
  if (root) await act(async () => { root.unmount() })
  host?.remove()
  vi.restoreAllMocks()
})

async function flush() {
  await act(async () => { await new Promise(resolve => setTimeout(resolve, 20)) })
}

describe('ArkmeArkoSurface source-scoped error banner, retry, and model failure tooltip', () => {
  it('shows source-prefixed retryable session error, retries on click, and auto-clears only on session recovery', async () => {
    let sessionCalls = 0
    vi.mocked(callArkme).mockImplementation(async (method) => {
      if (method === 'arko.session') {
        sessionCalls += 1
        if (sessionCalls === 1) {
          throw new ArkmeClientError({ code: 'arkme-request-queue-full', message: '当前请求较多，请稍后重试', retryable: true })
        }
        return { sessionId: 88, name: 'Arko', created: false } as never
      }
      if (method === 'arko.pending.read') return [] as never
      if (method === 'arko.messages') return { items: [], hasMore: false } as never
      if (method === 'arko.models') {
        return {
          defaultRouteKey: 'managed-ai/deepseek-v4-flash',
          effectiveRouteKey: 'managed-ai/deepseek-v4-flash',
          selectionSource: 'default',
          options: [{ routeKey: 'managed-ai/deepseek-v4-flash', displayName: 'DeepSeek', provider: 'managed-ai', description: '', recommended: true, selected: true }],
        } as never
      }
      if (method === 'arko.profile') return { displayName: 'Arko', version: 1, thinkingMode: 'auto' } as never
      if (method === 'user.profile') return { profile: null } as never
      if (method === 'arko.timeline.cache') return null as never
      return {} as never
    })

    await act(async () => { root.render(<ArkmeArkoSurface />) })
    await flush()

    const banner = host.querySelector('[data-arkme-arko-error="true"]')
    expect(banner?.textContent).toContain('恢复 Arko 会话失败：当前请求较多，请稍后重试')
    const retryBtn = host.querySelector<HTMLButtonElement>('[data-arkme-arko-error-retry="true"]')
    expect(retryBtn).not.toBeNull()

    await act(async () => { retryBtn!.click() })
    await flush()

    expect(sessionCalls).toBe(2)
    expect(host.querySelector('[data-arkme-arko-error="true"]')).toBeNull()
  })

  it('preserves pending-read error when session and models recover, and shows model failure reason in button title', async () => {
    vi.mocked(callArkme).mockImplementation(async (method) => {
      if (method === 'arko.pending.read') {
        throw new ArkmeClientError({
          code: 'arko-recovery-corrupted',
          message: 'Arko 发送恢复数据异常，原记录已保留，请先检查或放弃待发送消息后重试',
          retryable: false,
        })
      }
      if (method === 'arko.session') return { sessionId: 88, name: 'Arko', created: false } as never
      if (method === 'arko.messages') return { items: [], hasMore: false } as never
      if (method === 'arko.models') {
        throw new ArkmeClientError({ code: 'arko-model-contract-invalid', message: 'Arko 模型目录响应无效', retryable: true })
      }
      if (method === 'arko.profile') return { displayName: 'Arko', version: 1, thinkingMode: 'auto' } as never
      if (method === 'user.profile') return { profile: null } as never
      if (method === 'arko.timeline.cache') return null as never
      return {} as never
    })

    await act(async () => { root.render(<ArkmeArkoSurface />) })
    await flush()

    const banner = host.querySelector('[data-arkme-arko-error="true"]')
    expect(banner?.textContent).toContain('读取待发送消息失败：Arko 发送恢复数据异常')
    expect(host.querySelector('[data-arkme-arko-error-retry="true"]')).toBeNull()

    const modelBtn = host.querySelector<HTMLButtonElement>('button[aria-label="选择模型"]')
    expect(modelBtn?.textContent).toContain('模型目录暂不可用')
    expect(modelBtn?.getAttribute('title')).toContain('Arko 模型目录响应无效')
    expect(modelBtn?.getAttribute('title')).toContain('点击重试')
  })

  it('suppresses stale account-switch errors silently instead of showing a red error banner', async () => {
    vi.mocked(callArkme).mockImplementation(async (method) => {
      if (method === 'arko.session') {
        throw new ArkmeClientError({ code: 'arkme-stale-request', message: '登录账号已变化，请重新操作', retryable: false })
      }
      if (method === 'arko.pending.read') return [] as never
      if (method === 'arko.messages') return { items: [], hasMore: false } as never
      if (method === 'arko.models') {
        return {
          defaultRouteKey: 'managed-ai/deepseek-v4-flash',
          effectiveRouteKey: 'managed-ai/deepseek-v4-flash',
          selectionSource: 'default',
          options: [{ routeKey: 'managed-ai/deepseek-v4-flash', displayName: 'DeepSeek', provider: 'managed-ai', description: '', recommended: true, selected: true }],
        } as never
      }
      if (method === 'arko.profile') return { displayName: 'Arko', version: 1, thinkingMode: 'auto' } as never
      if (method === 'user.profile') return { profile: null } as never
      if (method === 'arko.timeline.cache') return null as never
      return {} as never
    })

    await act(async () => { root.render(<ArkmeArkoSurface />) })
    await flush()

    expect(host.querySelector('[data-arkme-arko-error="true"]')).toBeNull()
  })

  it('keeps history clean when initial session fails and restores active run polling once session retry succeeds (F1)', async () => {
    let sessionCalls = 0
    const statusCalls: unknown[] = []
    vi.mocked(callArkme).mockImplementation(async (method, input) => {
      if (method === 'arko.session') {
        sessionCalls += 1
        if (sessionCalls === 1) {
          throw new ArkmeClientError({ code: 'arkme-request-queue-full', message: '当前请求较多，请稍后重试', retryable: true })
        }
        return { sessionId: 88, name: 'Arko', created: false } as never
      }
      if (method === 'arko.pending.read') return [] as never
      if (method === 'arko.messages') {
        return {
          items: [
            {
              messageId: 501,
              sessionId: 88,
              role: 'assistant',
              text: '',
              reasoning: '',
              status: 2,
              runUid: 'run-active-501',
              runStatus: 'running',
              createdAtMillis: 1_700_000_000_000,
              createdRecordUids: [],
            },
          ],
          hasMore: false,
        } as never
      }
      if (method === 'arko.run.status') {
        statusCalls.push(input)
        return { status: 'running', surfaceAssistantMsgId: 501 } as never
      }
      if (method === 'arko.models') {
        return {
          defaultRouteKey: 'managed-ai/deepseek-v4-flash',
          effectiveRouteKey: 'managed-ai/deepseek-v4-flash',
          selectionSource: 'default',
          options: [{ routeKey: 'managed-ai/deepseek-v4-flash', displayName: 'DeepSeek', provider: 'managed-ai', description: '', recommended: true, selected: true }],
        } as never
      }
      if (method === 'arko.profile') return { displayName: 'Arko', version: 1, thinkingMode: 'auto' } as never
      if (method === 'user.profile') return { profile: null } as never
      if (method === 'arko.timeline.cache') return null as never
      return {} as never
    })

    await act(async () => { root.render(<ArkmeArkoSurface />) })
    await flush()

    expect(host.textContent).not.toContain('加载 Arko 对话记录失败')
    const retryBtn = host.querySelector<HTMLButtonElement>('[data-arkme-arko-error-retry="true"]')
    expect(retryBtn).not.toBeNull()

    await act(async () => { retryBtn!.click() })
    await flush()

    expect(host.querySelector('[data-arkme-arko-error="true"]')).toBeNull()
    expect(host.querySelector('button[aria-label="停止当前 Arko 任务"]')).not.toBeNull()
    await act(async () => { await new Promise(resolve => setTimeout(resolve, 1_350)) })
    expect(statusCalls).toContainEqual({ sessionId: 88, runUid: 'run-active-501' })
  })

  it('prevents a late arko.session retry response from overwriting a newly created session (F2)', async () => {
    let sessionCalls = 0
    let resolveLateSession!: (value: unknown) => void
    const askCalls: unknown[] = []
    arkoTimelineMemory.set('test:10001', {
      schemaVersion: 1,
      savedAtMillis: Date.now(),
      session: { sessionId: 88, name: 'Arko', created: false },
      messages: [],
      interactions: [],
    })
    vi.mocked(callArkme).mockImplementation(async (method, input) => {
      if (method === 'arko.session') {
        sessionCalls += 1
        if (sessionCalls === 1) {
          throw new ArkmeClientError({ code: 'arkme-request-queue-full', message: '当前请求较多，请稍后重试', retryable: true })
        }
        return await new Promise(resolve => { resolveLateSession = resolve }) as never
      }
      if (method === 'arko.new-session') return { sessionId: 99, name: 'Arko', created: true } as never
      if (method === 'arko.ask') {
        askCalls.push(input)
        return { sessionId: 99, userMsgId: 1, assistantMsgId: 2, status: 'completed', text: 'ok', reasoning: '', createdRecordUids: [] } as never
      }
      if (method === 'arko.pending.read') return [] as never
      if (method === 'arko.pending.prepare' || method === 'arko.pending.acknowledge') return { saved: true } as never
      if (method === 'arko.messages') return { items: [], hasMore: false } as never
      if (method === 'arko.models') {
        return {
          defaultRouteKey: 'managed-ai/deepseek-v4-flash',
          effectiveRouteKey: 'managed-ai/deepseek-v4-flash',
          selectionSource: 'default',
          options: [{ routeKey: 'managed-ai/deepseek-v4-flash', displayName: 'DeepSeek', provider: 'managed-ai', description: '', recommended: true, selected: true }],
        } as never
      }
      if (method === 'arko.profile') return { displayName: 'Arko', version: 1, thinkingMode: 'auto' } as never
      if (method === 'user.profile') return { profile: null } as never
      if (method === 'arko.timeline.cache') return null as never
      return {} as never
    })

    await act(async () => { root.render(<ArkmeArkoSurface />) })
    await flush()

    const retryBtn = host.querySelector<HTMLButtonElement>('[data-arkme-arko-error-retry="true"]')!
    await act(async () => { retryBtn.click() })
    await flush()

    // Trigger clearContext ("清除上下文" -> confirm) while session retry is still in flight.
    const moreBtn = host.querySelector<HTMLButtonElement>('button[aria-label="更多 Arko 操作"]')!
    await act(async () => { moreBtn.click() })
    await flush()
    const clearItem = [...document.querySelectorAll<HTMLButtonElement>('[role="menu"] button')].find(b => b.textContent?.includes('清除上下文'))!
    expect(clearItem.disabled).toBe(false)
    await act(async () => { clearItem.click() })
    await flush()
    const confirmBtn = [...host.querySelectorAll<HTMLButtonElement>('[role="dialog"] button')].find(b => b.textContent?.includes('确认'))!
    await act(async () => { confirmBtn.click() })
    await flush()

    // Now the stale arko.session retry resolves with old sessionId 88.
    await act(async () => { resolveLateSession({ sessionId: 88, name: 'Arko', created: false }) })
    await flush()

    // Sending a message must use new session 99, NOT stale session 88.
    const { arkmeComposerDraftStore, arkmeArkoComposerDraftKey } = await import('../src/client/composer-draft-store.js')
    await act(async () => {
      arkmeComposerDraftStore.setRichText(arkmeArkoComposerDraftKey(10001), '你好新会话', [])
    })
    await flush()
    const sendBtn = host.querySelector<HTMLButtonElement>('button[aria-label="发送"]')!
    await act(async () => { sendBtn.click() })
    await flush()

    expect(askCalls).toHaveLength(1)
    expect(askCalls[0]).toMatchObject({ sessionId: 99, text: '你好新会话' })
  })

  it('prevents a late empty pending-read retry from wiping a newly created pendingTurn (F3)', async () => {
    let pendingReadCalls = 0
    let resolveLatePendingRead!: (value: unknown) => void
    vi.mocked(callArkme).mockImplementation(async (method) => {
      if (method === 'arko.pending.read') {
        pendingReadCalls += 1
        if (pendingReadCalls === 1) {
          throw new ArkmeClientError({ code: 'arkme-request-queue-full', message: '当前请求较多，请稍后重试', retryable: true })
        }
        return await new Promise(resolve => { resolveLatePendingRead = resolve }) as never
      }
      if (method === 'arko.pending.prepare' || method === 'arko.pending.acknowledge') return { saved: true } as never
      if (method === 'arko.ask') {
        throw new ArkmeClientError({ code: 'arkme-timeout', message: '请求超时', retryable: true })
      }
      if (method === 'arko.session') return { sessionId: 88, name: 'Arko', created: false } as never
      if (method === 'arko.messages') return { items: [], hasMore: false } as never
      if (method === 'arko.models') {
        return {
          defaultRouteKey: 'managed-ai/deepseek-v4-flash',
          effectiveRouteKey: 'managed-ai/deepseek-v4-flash',
          selectionSource: 'default',
          options: [{ routeKey: 'managed-ai/deepseek-v4-flash', displayName: 'DeepSeek', provider: 'managed-ai', description: '', recommended: true, selected: true }],
        } as never
      }
      if (method === 'arko.profile') return { displayName: 'Arko', version: 1, thinkingMode: 'auto' } as never
      if (method === 'user.profile') return { profile: null } as never
      if (method === 'arko.timeline.cache') return null as never
      return {} as never
    })

    await act(async () => { root.render(<ArkmeArkoSurface />) })
    await flush()

    const retryBtn = host.querySelector<HTMLButtonElement>('[data-arkme-arko-error-retry="true"]')!
    await act(async () => { retryBtn.click() })
    await flush()

    // While pending-read retry is still pending, user sends a new message that ends up retryable/unconfirmed.
    const { arkmeComposerDraftStore, arkmeArkoComposerDraftKey } = await import('../src/client/composer-draft-store.js')
    await act(async () => {
      arkmeComposerDraftStore.setRichText(arkmeArkoComposerDraftKey(10001), '新发消息', [])
    })
    await flush()
    await act(async () => { host.querySelector<HTMLButtonElement>('button[aria-label="发送"]')!.click() })
    await flush()

    expect(host.textContent).toContain('重试确认')
    expect(host.textContent).toContain('放弃本次发送')

    // Now the stale pending-read retry finishes with [].
    await act(async () => { resolveLatePendingRead([]) })
    await flush()

    // New pending turn controls MUST remain intact!
    expect(host.textContent).toContain('重试确认')
    expect(host.textContent).toContain('放弃本次发送')
  })

  it('keeps both session and pending-read errors queued across failure orders so neither retry entry is lost (R2-F1)', async () => {
    let sessionCalls = 0
    let pendingCalls = 0
    let rejectPendingFirst!: (error: unknown) => void
    vi.mocked(callArkme).mockImplementation(async (method) => {
      if (method === 'arko.session') {
        sessionCalls += 1
        if (sessionCalls === 1) {
          throw new ArkmeClientError({ code: 'arkme-request-queue-full', message: '会话队列忙', retryable: true })
        }
        return { sessionId: 88, name: 'Arko', created: false } as never
      }
      if (method === 'arko.pending.read') {
        pendingCalls += 1
        if (pendingCalls === 1) {
          return await new Promise((_, reject) => { rejectPendingFirst = reject }) as never
        }
        return [] as never
      }
      if (method === 'arko.messages') return { items: [], hasMore: false } as never
      if (method === 'arko.models') {
        return {
          defaultRouteKey: 'managed-ai/deepseek-v4-flash',
          effectiveRouteKey: 'managed-ai/deepseek-v4-flash',
          selectionSource: 'default',
          options: [{ routeKey: 'managed-ai/deepseek-v4-flash', displayName: 'DeepSeek', provider: 'managed-ai', description: '', recommended: true, selected: true }],
        } as never
      }
      if (method === 'arko.profile') return { displayName: 'Arko', version: 1, thinkingMode: 'auto' } as never
      if (method === 'user.profile') return { profile: null } as never
      if (method === 'arko.timeline.cache') return null as never
      return {} as never
    })

    await act(async () => { root.render(<ArkmeArkoSurface />) })
    await flush()

    // Session failed first.
    expect(host.querySelector('[data-arkme-arko-error="true"]')?.textContent).toContain('恢复 Arko 会话失败：会话队列忙')

    // Now pending-read fails AFTER session; session retry entry must NOT be lost.
    await act(async () => {
      rejectPendingFirst(new ArkmeClientError({ code: 'arkme-request-queue-full', message: '待发送读取忙', retryable: true }))
    })
    await flush()
    expect(host.querySelector('[data-arkme-arko-error="true"]')?.textContent).toContain('恢复 Arko 会话失败：会话队列忙')

    // Retry #1 recovers session -> pending-read error immediately surfaces with its own Retry button.
    await act(async () => { host.querySelector<HTMLButtonElement>('[data-arkme-arko-error-retry="true"]')!.click() })
    await flush()
    expect(sessionCalls).toBe(2)
    expect(host.querySelector('[data-arkme-arko-error="true"]')?.textContent).toContain('读取待发送消息失败：待发送读取忙')
    expect(host.querySelector('[data-arkme-arko-error-retry="true"]')).not.toBeNull()

    // Retry #2 recovers pending-read -> error banner clears cleanly.
    await act(async () => { host.querySelector<HTMLButtonElement>('[data-arkme-arko-error-retry="true"]')!.click() })
    await flush()
    expect(pendingCalls).toBe(2)
    expect(host.querySelector('[data-arkme-arko-error="true"]')).toBeNull()
  })

  it('restores active run polling even when session retry finishes before initial arko.messages resolves (R2-F2)', async () => {
    let sessionCalls = 0
    let resolveMessages!: (value: unknown) => void
    const statusCalls: unknown[] = []
    vi.mocked(callArkme).mockImplementation(async (method, input) => {
      if (method === 'arko.session') {
        sessionCalls += 1
        if (sessionCalls === 1) {
          throw new ArkmeClientError({ code: 'arkme-request-queue-full', message: '当前请求较多，请稍后重试', retryable: true })
        }
        return { sessionId: 88, name: 'Arko', created: false } as never
      }
      if (method === 'arko.messages') {
        return await new Promise(resolve => { resolveMessages = resolve }) as never
      }
      if (method === 'arko.run.status') {
        statusCalls.push(input)
        return { status: 'running', surfaceAssistantMsgId: 502 } as never
      }
      if (method === 'arko.pending.read') return [] as never
      if (method === 'arko.models') {
        return {
          defaultRouteKey: 'managed-ai/deepseek-v4-flash',
          effectiveRouteKey: 'managed-ai/deepseek-v4-flash',
          selectionSource: 'default',
          options: [{ routeKey: 'managed-ai/deepseek-v4-flash', displayName: 'DeepSeek', provider: 'managed-ai', description: '', recommended: true, selected: true }],
        } as never
      }
      if (method === 'arko.profile') return { displayName: 'Arko', version: 1, thinkingMode: 'auto' } as never
      if (method === 'user.profile') return { profile: null } as never
      if (method === 'arko.timeline.cache') return null as never
      return {} as never
    })

    await act(async () => { root.render(<ArkmeArkoSurface />) })
    await flush()

    // Retry session BEFORE arko.messages has returned.
    const retryBtn = host.querySelector<HTMLButtonElement>('[data-arkme-arko-error-retry="true"]')!
    await act(async () => { retryBtn.click() })
    await flush()
    expect(sessionCalls).toBe(2)
    expect(host.querySelector('[data-arkme-arko-error="true"]')).toBeNull()

    // Now delayed initial arko.messages resolves with an active run for session 88.
    await act(async () => {
      resolveMessages({
        items: [
          {
            messageId: 502,
            sessionId: 88,
            role: 'assistant',
            text: '',
            reasoning: '',
            status: 2,
            runUid: 'run-active-502',
            runStatus: 'running',
            createdAtMillis: 1_700_000_000_000,
            createdRecordUids: [],
          },
        ],
        hasMore: false,
      })
    })
    await flush()

    expect(host.querySelector('button[aria-label="停止当前 Arko 任务"]')).not.toBeNull()
    await act(async () => { await new Promise(resolve => setTimeout(resolve, 1_350)) })
    expect(statusCalls).toContainEqual({ sessionId: 88, runUid: 'run-active-502' })
  })

  it('establishes active session when restored pendingTurn confirms before initial arko.session settles (R2-F3)', async () => {
    let resolveInitialSession!: (value: unknown) => void
    const askCalls: unknown[] = []
    vi.mocked(callArkme).mockImplementation(async (method, input) => {
      if (method === 'arko.session') {
        return await new Promise(resolve => { resolveInitialSession = resolve }) as never
      }
      if (method === 'arko.pending.read') {
        return [{
          userId: 10001,
          sessionId: 88,
          clientTurnUid: '22222222-2222-4222-8222-222222222222',
          text: '恢复发送',
          createdAtMillis: 1_700_000_000_000,
          localUserMessageId: 'local-u-r2f3',
          localAssistantMessageId: 'local-a-r2f3',
        }] as never
      }
      if (method === 'arko.ask') {
        askCalls.push(input)
        return { sessionId: 88, userMsgId: 10, assistantMsgId: 11, status: 'completed', text: '已确认', reasoning: '', createdRecordUids: [] } as never
      }
      if (method === 'arko.pending.prepare' || method === 'arko.pending.acknowledge') return { saved: true } as never
      if (method === 'arko.messages') return { items: [], hasMore: false } as never
      if (method === 'arko.models') {
        return {
          defaultRouteKey: 'managed-ai/deepseek-v4-flash',
          effectiveRouteKey: 'managed-ai/deepseek-v4-flash',
          selectionSource: 'default',
          options: [{ routeKey: 'managed-ai/deepseek-v4-flash', displayName: 'DeepSeek', provider: 'managed-ai', description: '', recommended: true, selected: true }],
        } as never
      }
      if (method === 'arko.profile') return { displayName: 'Arko', version: 1, thinkingMode: 'auto' } as never
      if (method === 'user.profile') return { profile: null } as never
      if (method === 'arko.timeline.cache') return null as never
      return {} as never
    })

    await act(async () => { root.render(<ArkmeArkoSurface />) })
    await flush()

    // Confirm restored pendingTurn while initial arko.session is still pending.
    const confirmPendingBtn = [...host.querySelectorAll<HTMLButtonElement>('button')].find(b => b.textContent?.includes('重试确认'))!
    await act(async () => { confirmPendingBtn.click() })
    await flush()

    // Now the stale initial arko.session resolves late.
    await act(async () => { resolveInitialSession({ sessionId: 77, name: 'Arko', created: false }) })
    await flush()

    // Composer MUST be usable on established session 88!
    const { arkmeComposerDraftStore, arkmeArkoComposerDraftKey } = await import('../src/client/composer-draft-store.js')
    await act(async () => {
      arkmeComposerDraftStore.setRichText(arkmeArkoComposerDraftKey(10001), '确认后继续发消息', [])
    })
    await flush()
    const sendBtn = host.querySelector<HTMLButtonElement>('button[aria-label="发送"]')!
    expect(sendBtn.disabled).toBe(false)
    await act(async () => { sendBtn.click() })
    await flush()

    expect(askCalls).toHaveLength(2)
    expect(askCalls[1]).toMatchObject({ sessionId: 88, text: '确认后继续发消息' })
  })

  it('restores active run polling after dual initial failure when history reloads before session retries (R3-F1)', async () => {
    let sessionCalls = 0
    let messageCalls = 0
    const statusCalls: unknown[] = []
    vi.mocked(callArkme).mockImplementation(async (method, input) => {
      if (method === 'arko.session') {
        sessionCalls += 1
        if (sessionCalls === 1) {
          throw new ArkmeClientError({ code: 'arkme-request-queue-full', message: '会话忙', retryable: true })
        }
        return { sessionId: 88, name: 'Arko', created: false } as never
      }
      if (method === 'arko.messages') {
        messageCalls += 1
        if (messageCalls === 1) {
          throw new ArkmeClientError({ code: 'arkme-timeout', message: '历史超时', retryable: true })
        }
        return {
          items: [
            {
              messageId: 601,
              sessionId: 88,
              role: 'assistant',
              text: '',
              reasoning: '',
              status: 2,
              runUid: 'run-active-601',
              runStatus: 'running',
              createdAtMillis: 1_700_000_000_000,
              createdRecordUids: [],
            },
          ],
          hasMore: false,
        } as never
      }
      if (method === 'arko.run.status') {
        statusCalls.push(input)
        return { status: 'running', surfaceAssistantMsgId: 601 } as never
      }
      if (method === 'arko.pending.read') return [] as never
      if (method === 'arko.models') {
        return {
          defaultRouteKey: 'managed-ai/deepseek-v4-flash',
          effectiveRouteKey: 'managed-ai/deepseek-v4-flash',
          selectionSource: 'default',
          options: [{ routeKey: 'managed-ai/deepseek-v4-flash', displayName: 'DeepSeek', provider: 'managed-ai', description: '', recommended: true, selected: true }],
        } as never
      }
      if (method === 'arko.profile') return { displayName: 'Arko', version: 1, thinkingMode: 'auto' } as never
      if (method === 'user.profile') return { profile: null } as never
      if (method === 'arko.timeline.cache') return null as never
      return {} as never
    })

    await act(async () => { root.render(<ArkmeArkoSurface />) })
    await flush()

    // Both initial history and initial session failed. Reload history FIRST.
    const reloadHistoryBtn = [...host.querySelectorAll<HTMLButtonElement>('button')].find(b => b.textContent?.includes('重新加载'))!
    await act(async () => { reloadHistoryBtn.click() })
    await flush()
    expect(messageCalls).toBe(2)

    // Now retry session -> MUST pick up the history restored via retryHistory and start polling.
    const retrySessionBtn = host.querySelector<HTMLButtonElement>('[data-arkme-arko-error-retry="true"]')!
    await act(async () => { retrySessionBtn.click() })
    await flush()

    expect(sessionCalls).toBe(2)
    expect(host.querySelector('button[aria-label="停止当前 Arko 任务"]')).not.toBeNull()
    await act(async () => { await new Promise(resolve => setTimeout(resolve, 1_350)) })
    expect(statusCalls).toContainEqual({ sessionId: 88, runUid: 'run-active-601' })
  })

  it('mutually excludes session retry and send, and rolls back draft and optimistic bubbles if session changes mid-prepare (R3-F2)', async () => {
    let sessionCalls = 0
    let resolveSessionRetry!: (value: unknown) => void
    let resolvePendingPrepare!: (value: unknown) => void
    let resolveInitialSession!: (value: unknown) => void
    arkoTimelineMemory.set('test:10001', {
      schemaVersion: 1,
      savedAtMillis: Date.now(),
      session: { sessionId: 88, name: 'Arko', created: false },
      messages: [],
      interactions: [],
    })
    vi.mocked(callArkme).mockImplementation(async (method) => {
      if (method === 'arko.session') {
        sessionCalls += 1
        if (sessionCalls === 1) {
          throw new ArkmeClientError({ code: 'arkme-request-queue-full', message: '会话忙', retryable: true })
        }
        return await new Promise(resolve => { resolveSessionRetry = resolve }) as never
      }
      if (method === 'arko.pending.read') return [] as never
      if (method === 'arko.pending.prepare') return await new Promise(resolve => { resolvePendingPrepare = resolve }) as never
      if (method === 'arko.pending.acknowledge') return { saved: true } as never
      if (method === 'arko.messages') return { items: [], hasMore: false } as never
      if (method === 'arko.models') {
        return {
          defaultRouteKey: 'managed-ai/deepseek-v4-flash',
          effectiveRouteKey: 'managed-ai/deepseek-v4-flash',
          selectionSource: 'default',
          options: [{ routeKey: 'managed-ai/deepseek-v4-flash', displayName: 'DeepSeek', provider: 'managed-ai', description: '', recommended: true, selected: true }],
        } as never
      }
      if (method === 'arko.profile') return { displayName: 'Arko', version: 1, thinkingMode: 'auto' } as never
      if (method === 'user.profile') return { profile: null } as never
      if (method === 'arko.timeline.cache') return null as never
      return {} as never
    })

    await act(async () => { root.render(<ArkmeArkoSurface />) })
    await flush()

    const { arkmeComposerDraftStore, arkmeArkoComposerDraftKey } = await import('../src/client/composer-draft-store.js')
    await act(async () => {
      arkmeComposerDraftStore.setRichText(arkmeArkoComposerDraftKey(10001), '不能丢的草稿', [])
    })
    await flush()

    // Case 1: Starting session retry disables Send until session retry settles.
    const retryBtn = host.querySelector<HTMLButtonElement>('[data-arkme-arko-error-retry="true"]')!
    await act(async () => { retryBtn.click() })
    await flush()
    expect(host.querySelector<HTMLButtonElement>('button[aria-label="发送"]')?.disabled).toBe(true)

    await act(async () => { resolveSessionRetry({ sessionId: 91, name: 'Arko', created: false }) })
    await flush()
    expect(host.querySelector<HTMLButtonElement>('button[aria-label="发送"]')?.disabled).toBe(false)
    expect(arkmeComposerDraftStore.get(arkmeArkoComposerDraftKey(10001)).text).toBe('不能丢的草稿')

    // Case 2: If an initial arko.session resolves with a different sessionId while send is preparing,
    // draft and optimistic bubbles MUST roll back cleanly (never silently dropped).
    await act(async () => { root.unmount() })
    root = createRoot(host)
    arkoTimelineMemory.set('test:10001', {
      schemaVersion: 1,
      savedAtMillis: Date.now() + 10,
      session: { sessionId: 88, name: 'Arko', created: false },
      messages: [],
      interactions: [],
    })
    vi.mocked(callArkme).mockImplementation(async (method) => {
      if (method === 'arko.session') {
        return await new Promise(resolve => { resolveInitialSession = resolve }) as never
      }
      if (method === 'arko.pending.read') return [] as never
      if (method === 'arko.pending.prepare') return await new Promise(resolve => { resolvePendingPrepare = resolve }) as never
      if (method === 'arko.pending.acknowledge') return { saved: true } as never
      if (method === 'arko.messages') return { items: [], hasMore: false } as never
      if (method === 'arko.models') {
        return {
          defaultRouteKey: 'managed-ai/deepseek-v4-flash',
          effectiveRouteKey: 'managed-ai/deepseek-v4-flash',
          selectionSource: 'default',
          options: [{ routeKey: 'managed-ai/deepseek-v4-flash', displayName: 'DeepSeek', provider: 'managed-ai', description: '', recommended: true, selected: true }],
        } as never
      }
      if (method === 'arko.profile') return { displayName: 'Arko', version: 1, thinkingMode: 'auto' } as never
      if (method === 'user.profile') return { profile: null } as never
      if (method === 'arko.timeline.cache') return null as never
      return {} as never
    })
    await act(async () => { root.render(<ArkmeArkoSurface />) })
    await flush()
    await act(async () => {
      arkmeComposerDraftStore.setRichText(arkmeArkoComposerDraftKey(10001), '准备期间切会话草稿', [])
    })
    await flush()
    await act(async () => { host.querySelector<HTMLButtonElement>('button[aria-label="发送"]')!.click() })
    await flush()
    // Initial arko.session resolves with 95 while writeArkoPendingTurn is in flight.
    await act(async () => { resolveInitialSession({ sessionId: 95, name: 'Arko', created: false }) })
    await flush()
    await act(async () => { resolvePendingPrepare({ saved: true }) })
    await flush()

    expect(arkmeComposerDraftStore.get(arkmeArkoComposerDraftKey(10001)).text).toBe('准备期间切会话草稿')
    expect(host.querySelectorAll('li')).toHaveLength(0)
    expect(host.textContent).toContain('暂无对话记录')
  })

  it('offers Retry for browser-side queue overflow and fetch network TypeError, while staying silent on browser stale error (R3-F3)', async () => {
    let sessionCalls = 0
    vi.mocked(callArkme).mockImplementation(async (method) => {
      if (method === 'arko.session') {
        sessionCalls += 1
        if (sessionCalls === 1) throw new ArkmeRequestQueueOverflowError('interactive-read', 'intelligent')
        if (sessionCalls === 2) throw new TypeError('Failed to fetch')
        return { sessionId: 88, name: 'Arko', created: false } as never
      }
      if (method === 'arko.pending.read') throw new ArkmeStaleRequestError()
      if (method === 'arko.messages') return { items: [], hasMore: false } as never
      if (method === 'arko.models') {
        return {
          defaultRouteKey: 'managed-ai/deepseek-v4-flash',
          effectiveRouteKey: 'managed-ai/deepseek-v4-flash',
          selectionSource: 'default',
          options: [{ routeKey: 'managed-ai/deepseek-v4-flash', displayName: 'DeepSeek', provider: 'managed-ai', description: '', recommended: true, selected: true }],
        } as never
      }
      if (method === 'arko.profile') return { displayName: 'Arko', version: 1, thinkingMode: 'auto' } as never
      if (method === 'user.profile') return { profile: null } as never
      if (method === 'arko.timeline.cache') return null as never
      return {} as never
    })

    await act(async () => { root.render(<ArkmeArkoSurface />) })
    await flush()

    // 1. Browser queue overflow shows friendly Chinese message + Retry button (and ArkmeStaleRequestError on pending.read stays silent).
    expect(host.querySelector('[data-arkme-arko-error="true"]')?.textContent).toContain('恢复 Arko 会话失败：当前请求较多，请稍后重试')
    expect(host.querySelector('[data-arkme-arko-error-retry="true"]')).not.toBeNull()

    // 2. Retry hits browser fetch network TypeError -> still retryable with friendly message.
    await act(async () => { host.querySelector<HTMLButtonElement>('[data-arkme-arko-error-retry="true"]')!.click() })
    await flush()
    expect(host.querySelector('[data-arkme-arko-error="true"]')?.textContent).toContain('恢复 Arko 会话失败：网络连接失败，请稍后重试')
    expect(host.querySelector('[data-arkme-arko-error-retry="true"]')).not.toBeNull()

    // 3. Second retry succeeds -> banner clears cleanly!
    await act(async () => { host.querySelector<HTMLButtonElement>('[data-arkme-arko-error-retry="true"]')!.click() })
    await flush()
    expect(sessionCalls).toBe(3)
    expect(host.querySelector('[data-arkme-arko-error="true"]')).toBeNull()
  })

  it('hides manual pending actions while preparingTurn and restores full rich draft with emojis and whitespace on post-clear session swap (R4-F2 & R4-F4)', async () => {
    let resolveInitialSession!: (value: unknown) => void
    let resolveWorkroomRefresh!: () => void
    const { arkoWorkroomsStore } = await import('../src/client/arko-workrooms-store.js')
    const { arkmeComposerDraftStore, arkmeArkoComposerDraftKey } = await import('../src/client/composer-draft-store.js')
    const { arkmeDefaultEmojis } = await import('../src/client/arkme-emoji.js')
    const emojiId = arkmeDefaultEmojis[0]!.id
    const refreshSpy = vi.spyOn(arkoWorkroomsStore, 'refresh').mockImplementation(
      () => new Promise<void>(resolve => { resolveWorkroomRefresh = resolve }),
    )
    const desktopMod = await import('../src/client/desktop-engine-store.js')
    vi.spyOn(desktopMod, 'getDesktopDshEngineState').mockReturnValue({
      upright: true,
      status: 'ready',
      installed: true,
    } as never)

    arkoTimelineMemory.set('test:10001', {
      schemaVersion: 1,
      savedAtMillis: Date.now() + 20,
      session: { sessionId: 88, name: 'Arko', created: false },
      messages: [],
      interactions: [],
    })
    vi.mocked(callArkme).mockImplementation(async (method) => {
      if (method === 'arko.session') {
        return await new Promise(resolve => { resolveInitialSession = resolve }) as never
      }
      if (method === 'arko.pending.read') return [] as never
      if (method === 'arko.pending.prepare' || method === 'arko.pending.acknowledge') return { saved: true } as never
      if (method === 'arko.messages') return { items: [], hasMore: false } as never
      if (method === 'arko.models') {
        return {
          defaultRouteKey: 'managed-ai/deepseek-v4-flash',
          effectiveRouteKey: 'managed-ai/deepseek-v4-flash',
          selectionSource: 'default',
          executionModesSupported: true,
          options: [{ routeKey: 'managed-ai/deepseek-v4-flash', displayName: 'DeepSeek', provider: 'managed-ai', description: '', recommended: true, selected: true }],
        } as never
      }
      if (method === 'arko.profile') return { displayName: 'Arko', version: 1, thinkingMode: 'auto' } as never
      if (method === 'user.profile') return { profile: null } as never
      if (method === 'arko.timeline.cache') return null as never
      return {} as never
    })

    await act(async () => { root.render(<ArkmeArkoSurface />) })
    await flush()

    const draftKey = arkmeArkoComposerDraftKey(10001)
    const rawDraftText = '  保留前后空格和表情 \uFFFC  '
    const rawEmojis = [{ emojiId, startIndex: rawDraftText.indexOf('\uFFFC') }]
    await act(async () => {
      arkmeComposerDraftStore.setRichText(draftKey, rawDraftText, rawEmojis)
    })
    await flush()

    // Click Send -> writeArkoPendingTurn finishes, draft clears, optimistic bubble renders, then awaits arkoWorkroomsStore.refresh (preparingTurn=true).
    await act(async () => { host.querySelector<HTMLButtonElement>('button[aria-label="发送"]')!.click() })
    await flush()

    // R4-F2: While preparingTurn is true, manual pending actions ("重试确认" / "放弃本次发送") MUST NOT be shown!
    expect(host.textContent).not.toContain('重试确认')
    expect(host.textContent).not.toContain('放弃本次发送')
    expect(arkmeComposerDraftStore.get(draftKey).text).toBe('')
    expect(host.querySelectorAll('li').length).toBeGreaterThan(0)

    // Session switches mid-prepare (after draft cleared & optimistic bubble rendered!).
    await act(async () => { resolveInitialSession({ sessionId: 96, name: 'Arko', created: false }) })
    await act(async () => { resolveWorkroomRefresh() })
    await flush()

    // R4-F4: Optimistic bubbles removed AND full original rich draft (whitespace + emojis) restored verbatim!
    expect(host.querySelectorAll('li')).toHaveLength(0)
    const restored = arkmeComposerDraftStore.get(draftKey)
    expect(restored.text).toBe(rawDraftText)
    expect(restored.emojis).toEqual(rawEmojis)
    void refreshSpy
  })
})
