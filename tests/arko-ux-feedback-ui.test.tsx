// @vitest-environment jsdom
import { act } from 'react'
import { createRoot } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { ArkmeArkoTimelineCache } from '../src/arko-timeline-contract.js'
import { ArkmeClientError, callArkme } from '../src/client/api.js'
import { ArkmeArkoSurface } from '../src/client/ArkmeArkoSurface.js'
import { ArkmeArkoThreadPane } from '../src/client/ArkmeArkoThreadPane.js'
import { ArkmeNavigation } from '../src/client/ArkmeVirtualWorkspace.js'
import { arkoTimelineMemory } from '../src/client/arko-timeline-memory.js'
import { arkoWorkroomsStore } from '../src/client/arko-workrooms-store.js'
import { arkmeAuthStore } from '../src/client/auth-store.js'
import { HARNESS_NATIVE_OPEN, type NativeSessionRequest } from '../src/client/harness-native-navigation.js'
import { arkmeUi } from '../src/client/ui-controller.js'

vi.mock('../src/client/api.js', async original => ({
  ...await original<typeof import('../src/client/api.js')>(),
  callArkme: vi.fn(),
}))

function baseCache(): ArkmeArkoTimelineCache {
  return {
    schemaVersion: 1,
    savedAtMillis: Date.now(),
    messages: [
      { id: 'history:20', messageId: 20, sessionId: 88, role: 'user', text: '同毫秒较新消息', status: 'done', createdAtMillis: 2000, orderAtMillis: 2000 },
      { id: 'history:30', messageId: 30, sessionId: 88, role: 'assistant', text: '最新一条缓存消息', status: 'done', createdAtMillis: 3000, orderAtMillis: 3000 },
    ],
    interactions: [],
    session: { sessionId: 88, name: 'Arko', created: false },
    historyCursor: 'expired-cursor-token',
    viewport: { scrollTop: 0, followTail: false },
  }
}

describe('v3.0.81 Codex P1 UI regression tests', () => {
  beforeEach(() => {
    arkoTimelineMemory.clear()
    arkoWorkroomsStore.reset('')
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
    vi.stubGlobal('IntersectionObserver', class { observe() {} disconnect() {} })
    vi.stubGlobal('requestAnimationFrame', () => 0)
    vi.stubGlobal('cancelAnimationFrame', vi.fn())
    arkmeAuthStore.setAuth({ status: 'authenticated', environment: 'test', userId: 10001 })
    arkmeUi.authChanged(true)
  })

  afterEach(() => {
    arkoTimelineMemory.clear()
    vi.unstubAllGlobals()
    vi.clearAllMocks()
  })

  it('F1: opening Local workbench from Arko surface and thread pane session dropdown dispatches account-scoped HARNESS_NATIVE_OPEN clearing remote session', async () => {
    vi.mocked(callArkme).mockImplementation(async (method) => {
      if (method === 'arko.session') return { sessionId: 88, name: 'Arko', created: false } as never
      if (method === 'arko.messages') return { items: [], hasMore: false, scanned: 0, consistency: 'live' } as never
      if (method === 'arko.interactions') return { accountScope: 'test:10001', items: [], removedKeys: [], hasMore: false } as never
      if (method === 'arko.profile') return { displayName: 'Agent', version: 2 } as never
      if (method === 'arko.conversations.list') return { items: [], hasMore: false } as never
      if (method === 'remote.sessions.list') return { items: [], hasMore: false } as never
      if (method === 'remote.desktops.list') return { items: [] } as never
      return new Promise(() => {}) as never
    })

    const received: NativeSessionRequest[] = []
    const onNativeOpen = (event: Event) => {
      received.push((event as CustomEvent<NativeSessionRequest>).detail)
    }
    document.addEventListener(HARNESS_NATIVE_OPEN, onNativeOpen)

    const host = document.createElement('div')
    document.body.append(host)
    const root = createRoot(host)
    try {
      arkmeUi.showArko()
      await act(async () => { root.render(<ArkmeArkoSurface homeMode={false} />) })
      expect(host.querySelector('[data-arkme-arko-mode-tab]')).toBeNull()
      const dropdown = host.querySelector<HTMLButtonElement>('[data-arkme-arko-session-dropdown="true"]')
      expect(dropdown).not.toBeNull()
      await act(async () => { dropdown!.click() })
      const localWorkbenchBtn = document.querySelector<HTMLButtonElement>('[data-arkme-switcher-local-workbench="true"]')
      expect(localWorkbenchBtn).not.toBeNull()
      await act(async () => { localWorkbenchBtn!.click() })
      expect(received).toContainEqual({
        runtimeRef: '',
        sessionRef: '',
        accountId: '10001',
        accountScope: 'test:10001',
      })
      expect(arkmeUi.getViewSnapshot().mode).toBe('harness')

      received.length = 0
      arkmeUi.showArkoThread(99, '分支测试')
      await act(async () => { root.render(<ArkmeArkoThreadPane sessionId={99} title="分支测试" />) })
      expect(host.querySelector('[data-arkme-arko-mode-tab]')).toBeNull()
      const threadDropdown = host.querySelector<HTMLButtonElement>('[data-arkme-arko-session-dropdown="true"]')
      expect(threadDropdown).not.toBeNull()
      await act(async () => { threadDropdown!.click() })
      const threadLocalBtn = document.querySelector<HTMLButtonElement>('[data-arkme-switcher-local-workbench="true"]')
      expect(threadLocalBtn).not.toBeNull()
      await act(async () => { threadLocalBtn!.click() })
      expect(received).toContainEqual({
        runtimeRef: '',
        sessionRef: '',
        accountId: '10001',
        accountScope: 'test:10001',
      })
      expect(arkmeUi.getViewSnapshot().mode).toBe('harness')
    } finally {
      document.removeEventListener(HARNESS_NATIVE_OPEN, onNativeOpen)
      await act(async () => { root.unmount() })
      host.remove()
    }
  })

  it('F2: expired earlier-history cursor falls back to half-open endAtMillis = oldest + 1 so same-millisecond siblings are not skipped', async () => {
    const observers: Array<{ callback: (entries: unknown[]) => void; options: { rootMargin?: string }; active: boolean }> = []
    vi.stubGlobal('IntersectionObserver', class {
      entry: { callback: (entries: unknown[]) => void; options: { rootMargin?: string }; active: boolean }
      constructor(callback: (entries: unknown[]) => void, options: { rootMargin?: string }) {
        this.entry = { callback, options, active: true }
        observers.push(this.entry)
      }
      observe() {}
      disconnect() { this.entry.active = false }
    })

    arkoTimelineMemory.set('test:10001', baseCache())
    const seenEarlierQueries: Array<Record<string, unknown>> = []
    vi.mocked(callArkme).mockImplementation(async (method, params) => {
      const p = (params ?? {}) as Record<string, unknown>
      if (method === 'arko.timeline.cache') return undefined as never
      if (method === 'arko.session') return { sessionId: 88, name: 'Arko', created: false } as never
      if (method === 'arko.interactions') return { accountScope: 'test:10001', items: [], removedKeys: [], hasMore: false } as never
      if (method === 'arko.messages') {
        if (p.startAtMillis) return { items: [], hasMore: false, scanned: 0, consistency: 'live' } as never
        seenEarlierQueries.push(p)
        if (p.cursor === 'expired-cursor-token') {
          throw new ArkmeClientError({
            code: 'arko-invalid_or_expired_cursor',
            message: '历史查询参数或游标无效，请重新读取',
            retryable: false,
          })
        }
        // Half-open [start_at, end_at): only returns same-millisecond sibling (orderAtMillis=2000) when endAtMillis > 2000
        const endAt = typeof p.endAtMillis === 'number' ? p.endAtMillis : Infinity
        const items = endAt > 2000
          ? [
              { messageId: 19, sessionId: 88, role: 'user', text: '同毫秒较早消息-绝不能漏', reasoning: '', createdAtMillis: 2000, orderAtMillis: 2000, status: 1, createdRecordUids: [] },
              { messageId: 20, sessionId: 88, role: 'user', text: '同毫秒较新消息', reasoning: '', createdAtMillis: 2000, orderAtMillis: 2000, status: 1, createdRecordUids: [] },
            ]
          : []
        return { items, hasMore: false, scanned: items.length, consistency: 'live' } as never
      }
      return new Promise(() => {}) as never
    })

    const host = document.createElement('div')
    document.body.append(host)
    const root = createRoot(host)
    try {
      await act(async () => { root.render(<ArkmeArkoSurface />) })
      const sentinelObserver = observers.filter(o => o.active && o.options?.rootMargin === '120px 0px 0px').at(-1)
      expect(sentinelObserver).toBeDefined()
      await act(async () => { sentinelObserver!.callback([{ isIntersecting: true }]) })

      expect(seenEarlierQueries).toEqual([
        { limit: 50, cursor: 'expired-cursor-token' },
        { limit: 50, endAtMillis: 2001 },
      ])
      expect(host.textContent).toContain('同毫秒较早消息-绝不能漏')
      expect(host.textContent).not.toContain('历史查询参数或游标无效')
    } finally {
      await act(async () => { root.unmount() })
      host.remove()
    }
  })

  it('F3: retrying after a failed latest-sync with cached messages retries latest messages instead of paging backward', async () => {
    arkoTimelineMemory.set('test:10001', {
      ...baseCache(),
      historyCursor: undefined,
    })

    let latestAttempts = 0
    const queries: Array<Record<string, unknown>> = []
    vi.mocked(callArkme).mockImplementation(async (method, params) => {
      const p = (params ?? {}) as Record<string, unknown>
      if (method === 'arko.timeline.cache') return undefined as never
      if (method === 'arko.session') return { sessionId: 88, name: 'Arko', created: false } as never
      if (method === 'arko.interactions') return { accountScope: 'test:10001', items: [], removedKeys: [], hasMore: false } as never
      if (method === 'arko.messages') {
        queries.push(p)
        latestAttempts += 1
        if (latestAttempts === 1) {
          throw new ArkmeClientError({
            code: 'arkme-network-error',
            message: '网络抖动',
            retryable: true,
          })
        }
        return {
          items: [
            { messageId: 31, sessionId: 88, role: 'assistant', text: '重试后拉回的新消息', reasoning: '', createdAtMillis: 4000, orderAtMillis: 4000, status: 1, createdRecordUids: [] },
          ],
          hasMore: false,
          scanned: 1,
          consistency: 'live',
        } as never
      }
      return new Promise(() => {}) as never
    })

    const host = document.createElement('div')
    document.body.append(host)
    const root = createRoot(host)
    try {
      await act(async () => { root.render(<ArkmeArkoSurface />) })
      expect(host.textContent).toContain('加载 Arko 对话记录失败')

      const retryButton = [...host.querySelectorAll('button')].find(btn => btn.textContent?.includes('重新加载'))
      expect(retryButton).toBeDefined()
      await act(async () => { retryButton!.click() })

      // Must retry latest messages (no endAtMillis backward boundary) and render the newly arrived message
      expect(queries.at(-1)).toEqual({ limit: 50 })
      expect(host.textContent).toContain('重试后拉回的新消息')
      expect(host.textContent).not.toContain('加载 Arko 对话记录失败')
    } finally {
      await act(async () => { root.unmount() })
      host.remove()
    }
  })

  it('R2-F1: failed earlier interaction pagination pauses auto-observer without infinite retry loop', async () => {
    let sentinelObservations = 0
    vi.stubGlobal('IntersectionObserver', class {
      private readonly cb: (entries: unknown[]) => void
      private readonly opts: { rootMargin?: string }
      constructor(cb: (entries: unknown[]) => void, opts: { rootMargin?: string }) {
        this.cb = cb
        this.opts = opts
      }
      observe() {
        if (this.opts?.rootMargin === '120px 0px 0px') {
          sentinelObservations += 1
          // Simulate sentinel remaining visible immediately whenever observer attaches
          if (sentinelObservations <= 4) {
            queueMicrotask(() => { this.cb([{ isIntersecting: true }]) })
          }
        }
      }
      disconnect() {}
    })

    arkoTimelineMemory.set('test:10001', {
      ...baseCache(),
      historyCursor: undefined,
      interactionCursor: 'bad-interaction-cursor',
    })

    let interactionOlderCalls = 0
    vi.mocked(callArkme).mockImplementation(async (method, params) => {
      const p = (params ?? {}) as Record<string, unknown>
      if (method === 'arko.timeline.cache') return undefined as never
      if (method === 'arko.session') return { sessionId: 88, name: 'Arko', created: false } as never
      if (method === 'arko.messages') return { items: [], hasMore: false, scanned: 0, consistency: 'live' } as never
      if (method === 'arko.interactions') {
        if (p.cursor === 'bad-interaction-cursor') {
          interactionOlderCalls += 1
          throw new ArkmeClientError({ code: 'arkme-http-error', message: '服务端临时失败', retryable: true })
        }
        return { accountScope: 'test:10001', items: [], removedKeys: [], hasMore: false } as never
      }
      return new Promise(() => {}) as never
    })

    const host = document.createElement('div')
    document.body.append(host)
    const root = createRoot(host)
    try {
      await act(async () => { root.render(<ArkmeArkoSurface />) })
      await act(async () => { await Promise.resolve(); await Promise.resolve() })
      // Once failed, interactionError pauses auto-observer so the failing page is only attempted ONCE
      expect(interactionOlderCalls).toBe(1)
      expect(host.textContent).toContain('互动记录暂未同步')
    } finally {
      await act(async () => { root.unmount() })
      host.remove()
    }
  })

  it('R2-F2: 2nd-column Arko sidebar surfaces create-thread failures instead of swallowing them', async () => {
    vi.mocked(callArkme).mockImplementation(async (method) => {
      if (method === 'arko.conversations') return { items: [], hasMore: false } as never
      if (method === 'arko.new-session') throw new Error('创建分支服务繁忙')
      return new Promise(() => {}) as never
    })

    const host = document.createElement('div')
    document.body.append(host)
    const root = createRoot(host)
    try {
      arkmeUi.showArko()
      arkmeUi.openArkoDirectory()
      await act(async () => { root.render(<ArkmeNavigation embeddedProductShell />) })
      const createBtn = host.querySelector<HTMLButtonElement>('[data-arkme-switcher-new-cloud="true"]')
      expect(createBtn).not.toBeNull()
      await act(async () => { createBtn!.click() })
      expect(host.textContent).toContain('创建分支服务繁忙')
    } finally {
      arkmeUi.closeArkoDirectory()
      await act(async () => { root.unmount() })
      host.remove()
    }
  })

  it('R3-F1: deleting a cloud thread from the 2nd-column sidebar closes its matching split workroom pane', async () => {
    vi.mocked(callArkme).mockImplementation(async (method) => {
      if (method === 'arko.conversations.list') {
        return {
          items: [{
            sessionId: 777,
            title: '分屏中的分支',
            origin: 'main_spawned',
            status: 'completed',
            unreadInMain: false,
            updatedAtMillis: Date.now(),
            createdAtMillis: Date.now(),
          }],
          hasMore: false,
        } as never
      }
      if (method === 'arko.conversations.delete') return { sessionId: 777, deleted: true } as never
      if (method === 'arko.profile') return { displayName: 'Arko', version: 1 } as never
      if (method === 'remote.sessions.list') return { items: [], hasMore: false } as never
      if (method === 'remote.desktops.list') return { items: [] } as never
      return new Promise(() => {}) as never
    })

    const host = document.createElement('div')
    document.body.append(host)
    const root = createRoot(host)
    try {
      arkmeUi.showArko()
      arkmeUi.openArkoSplitWorkroom(777, '分屏中的分支')
      arkmeUi.openArkoDirectory()
      await act(async () => { root.render(<ArkmeNavigation embeddedProductShell />) })
      await act(async () => { await arkoWorkroomsStore.refresh('test:10001') })
      // Hover row to reveal delete icon button
      const rowBtn = host.querySelector<HTMLButtonElement>('[data-arkme-switcher-cloud-session="777"]')
      expect(rowBtn).not.toBeNull()
      await act(async () => {
        rowBtn!.parentElement!.dispatchEvent(new MouseEvent('mouseover', { bubbles: true }))
      })
      const deleteTrigger = host.querySelector<HTMLButtonElement>('[data-arkme-thread-delete="777"]')
      expect(deleteTrigger).not.toBeNull()
      await act(async () => { deleteTrigger!.click() })
      const confirmDelete = host.querySelector<HTMLButtonElement>('[data-arkme-thread-delete-confirm="777"] button')
      expect(confirmDelete).not.toBeNull()
      await act(async () => { confirmDelete!.click() })
      expect(arkmeUi.getViewSnapshot().arkoSplitWorkroom).toBeUndefined()
    } finally {
      arkmeUi.closeArkoSplitWorkroom()
      arkmeUi.closeArkoDirectory()
      await act(async () => { root.unmount() })
      host.remove()
    }
  })
})
