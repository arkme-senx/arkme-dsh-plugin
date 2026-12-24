// @vitest-environment jsdom
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const callArkmeMock = vi.hoisted(() => vi.fn())
vi.mock('../../src/client/api.js', () => ({
  callArkme: callArkmeMock,
  callArkmeExtensionAsset: vi.fn(),
  openArkmeMiniAppEventStream: vi.fn(() => () => {}),
}))

import { ArkmeMiniAppSidebarPanel } from '../../src/client/ArkmeMiniAppSidebarPanel.js'

const TEST_EXT_ID = 'mp-3d59659d6fbc471d96a07d4e6a28a9cf'

describe('ArkmeMiniAppSidebarPanel + real ArkmeMiniAppPlayerModal Escape coordination (R3-F2)', () => {
  let host: HTMLDivElement
  let root: Root

  beforeEach(() => {
    ;(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
    host = document.createElement('div')
    document.body.appendChild(host)
    root = createRoot(host)
    callArkmeMock.mockReset()
    callArkmeMock.mockImplementation(async (method: string) => {
      if (method === 'miniapps.desktop.open') {
        return {
          sessionId: 'sess-real-sidebar-1',
          sourceKind: 'cloud',
          extensionId: TEST_EXT_ID,
          name: '共同群聊',
          version: '1.0.0',
          bridgeVersion: '2.6.0',
          previewUrl: 'about:blank',
          entryUrl: 'about:blank',
          createdAt: Date.now(),
          grantsConfirmed: true,
          permissions: [],
          grantedPermissions: [],
          declaresNotification: false,
          display: { presentation: 'sheet', sheet_expandable: true, layout: 'responsive' },
          conversationKind: 'direct',
        }
      }
      return {}
    })
  })

  afterEach(async () => {
    await act(async () => {
      root.unmount()
    })
    host.remove()
    document.querySelectorAll('[data-test-external-modal]').forEach((el) => el.remove())
  })

  it('respects defaultPrevented and external overlays, and closes only sidebar once when unobstructed', async () => {
    const onClose = vi.fn()
    await act(async () => {
      root.render(
        <ArkmeMiniAppSidebarPanel
          accountKey="prod:11"
          extensionId={TEST_EXT_ID}
          title="共同群聊"
          conversationContext={{ kind: 'direct', sourceRef: 'priv-1', titleHint: '张三' }}
          onClose={onClose}
        />,
      )
      await Promise.resolve()
      await Promise.resolve()
    })

    // Confirm real player mounted inside sidebar
    expect(host.querySelector('[data-miniapp-player="desktop"][data-miniapp-presentation="sidebar"]')).not.toBeNull()

    // 1. Pre-handled Escape (defaultPrevented = true) must NOT close sidebar or player
    const preHandled = new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true })
    preHandled.preventDefault()
    await act(async () => {
      document.dispatchEvent(preHandled)
    })
    expect(onClose).not.toHaveBeenCalled()

    // 2. External modal overlay ([aria-modal="true"] outside sidebar) must block Escape dismissal
    const externalModal = document.createElement('div')
    externalModal.setAttribute('aria-modal', 'true')
    externalModal.setAttribute('data-test-external-modal', 'true')
    document.body.appendChild(externalModal)
    await act(async () => {
      document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }))
    })
    expect(onClose).not.toHaveBeenCalled()
    externalModal.remove()

    // 3. Unobstructed Escape closes sidebar exactly once (single owner)
    await act(async () => {
      document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }))
    })
    expect(onClose).toHaveBeenCalledTimes(1)
  })

  it('merges locate_message into getSupportedActions, handles dispatchAction(locate_message), and pushes context.reading_date into the unified sidebar iframe', async () => {
    const locateResult = {
      mode: 'date' as const,
      date: '2026-12-20',
      messageUid: 'msg-uid-99',
      sendAtMillis: 1797724800000,
    }
    callArkmeMock.mockReset()
    callArkmeMock.mockImplementation(async (method: string, params?: Record<string, unknown>) => {
      if (method === 'miniapps.desktop.open') {
        return {
          sessionId: 'sess-cal-unified-1',
          sourceKind: 'cloud',
          extensionId: 'mp-custom-calendar-fork-000000000001',
          name: '改一改对话日历',
          version: '1.0.0',
          bridgeVersion: '2.6.0',
          previewUrl: 'about:blank',
          entryUrl: 'about:blank',
          createdAt: Date.now(),
          grantsConfirmed: true,
          permissions: [
            { scope: 'conversation:mount', required: true, default_range: 'conversation', reason: '挂载对话' },
            { scope: 'chat:read', required: true, default_range: 'all', reason: '读取对话统计' },
          ],
          grantedPermissions: [
            { scope: 'conversation:mount', range: 'conversation' },
            { scope: 'chat:read', range: 'all' },
          ],
          declaresNotification: false,
          display: { presentation: 'sheet', sheet_expandable: true, layout: 'responsive' },
          conversationKind: 'group',
          conversationChatReadAuthorized: true,
        }
      }
      if (method === 'miniapps.desktop.bridge') {
        const env = (params?.envelope ?? {}) as Record<string, unknown>
        if (env.type === 'ready') {
          return {
            conversationChatReadAuthorized: true,
            reply: { v: 1, type: 'capabilities', source: 'host', target: 'web', method: 'capabilities.changed', params: {} },
          }
        }
        if (env.method === 'mp.host.getSupportedActions') {
          return {
            conversationChatReadAuthorized: true,
            reply: {
              v: 1,
              type: 'response',
              id: env.id,
              source: 'host',
              target: 'web',
              method: 'mp.host.getSupportedActions',
              result: { ok: true, data: { actions: [] }, error: null, meta: {} },
            },
          }
        }
      }
      if (method === 'miniapps.desktop.resolve-conversation-locate') {
        if (params?.mode === 'authorize_only') return { authorized: true }
        return locateResult
      }
      return {}
    })

    const groupSource = {
      kind: 'group_chat' as const,
      sourceRef: 'grp-ref-9',
      sourceKey: 'group:9',
      displayName: '产品讨论群',
      activeAtMillis: 0,
      unreadCount: 0,
    }
    const onClose = vi.fn()
    await act(async () => {
      root.render(
        <ArkmeMiniAppSidebarPanel
          accountKey="prod:11"
          extensionId="mp-custom-calendar-fork-000000000001"
          title="改一改对话日历"
          conversationContext={{ kind: 'group', sourceRef: 'grp-ref-9', titleHint: '产品讨论群' }}
          conversationSource={groupSource}
          readingDate="2026-12-21"
          onClose={onClose}
        />,
      )
      await Promise.resolve()
      await Promise.resolve()
    })

    const iframe = host.querySelector('iframe') as HTMLIFrameElement | null
    expect(iframe).not.toBeNull()
    const posted: Array<Record<string, unknown>> = []
    const fakeWin = { postMessage: (msg: Record<string, unknown>) => { posted.push(msg) } } as unknown as Window
    Object.defineProperty(iframe, 'contentWindow', { configurable: true, value: fakeWin })

    // 1. ready handshake pushes initial context.reading_date
    await act(async () => {
      window.dispatchEvent(new MessageEvent('message', {
        source: fakeWin,
        data: {
          __arkme_miniapp_bridge_req__: true,
          sessionId: 'sess-cal-unified-1',
          envelope: { v: 1, type: 'ready' },
        },
      }))
      await Promise.resolve()
      await Promise.resolve()
    })
    expect(posted.some((m) => {
      const reply = m.reply as { event?: string; payload?: { reading_date?: string } } | undefined
      return reply?.event === 'context.reading_date' && reply.payload?.reading_date === '2026-12-21'
    })).toBe(true)

    // 2. Subsequent readingDate prop update re-verifies authorize_only then pushes updated context.reading_date
    posted.length = 0
    await act(async () => {
      root.render(
        <ArkmeMiniAppSidebarPanel
          accountKey="prod:11"
          extensionId="mp-custom-calendar-fork-000000000001"
          title="改一改对话日历"
          conversationContext={{ kind: 'group', sourceRef: 'grp-ref-9', titleHint: '产品讨论群' }}
          conversationSource={groupSource}
          readingDate="2026-12-24"
          onClose={onClose}
        />,
      )
      await Promise.resolve()
      await Promise.resolve()
    })
    expect(callArkmeMock).toHaveBeenCalledWith(
      'miniapps.desktop.resolve-conversation-locate',
      { sessionId: 'sess-cal-unified-1', mode: 'authorize_only' },
      expect.any(AbortSignal),
    )
    expect(posted.some((m) => {
      const reply = m.reply as { event?: string; payload?: { reading_date?: string } } | undefined
      return reply?.event === 'context.reading_date' && reply.payload?.reading_date === '2026-12-24'
    })).toBe(true)

    // 2b. R2-F1: If a sibling session narrows/revokes chat:read, authorize_only rejects and scroll reading_date MUST NOT leak,
    // and live getSupportedActions reflects conversationChatReadAuthorized=false immediately.
    callArkmeMock.mockImplementation(async (method: string, params?: Record<string, unknown>) => {
      if (method === 'miniapps.desktop.resolve-conversation-locate' && params?.mode === 'authorize_only') {
        throw Object.assign(new Error('权限已收回'), { status: 403, code: 'miniapp-conversation-session-required' })
      }
      if (method === 'miniapps.desktop.bridge') {
        const env = (params?.envelope ?? {}) as Record<string, unknown>
        if (env.method === 'mp.host.getSupportedActions') {
          return {
            conversationChatReadAuthorized: false,
            reply: {
              v: 1,
              type: 'response',
              id: env.id,
              source: 'host',
              target: 'web',
              method: 'mp.host.getSupportedActions',
              result: { ok: true, data: { actions: [] }, error: null, meta: {} },
            },
          }
        }
      }
      if (method === 'miniapps.desktop.resolve-conversation-locate') return locateResult
      return {}
    })
    posted.length = 0
    await act(async () => {
      root.render(
        <ArkmeMiniAppSidebarPanel
          accountKey="prod:11"
          extensionId="mp-custom-calendar-fork-000000000001"
          title="改一改对话日历"
          conversationContext={{ kind: 'group', sourceRef: 'grp-ref-9', titleHint: '产品讨论群' }}
          conversationSource={groupSource}
          readingDate="2026-12-25"
          onClose={onClose}
        />,
      )
      await Promise.resolve()
      await Promise.resolve()
    })
    expect(posted.some((m) => (m.reply as { event?: string } | undefined)?.event === 'context.reading_date')).toBe(false)

    // Live mp.host.getSupportedActions reflects revoked state (no locate_message)
    posted.length = 0
    await act(async () => {
      window.dispatchEvent(new MessageEvent('message', {
        source: fakeWin,
        data: {
          __arkme_miniapp_bridge_req__: true,
          sessionId: 'sess-cal-unified-1',
          envelope: { v: 1, type: 'request', id: 'req-revoked-actions', method: 'mp.host.getSupportedActions', params: {} },
        },
      }))
      await Promise.resolve()
      await Promise.resolve()
    })
    const revokedActionsReply = posted.find((m) => (m.reply as { id?: string } | undefined)?.id === 'req-revoked-actions')
    expect(((revokedActionsReply?.reply as { result?: { data?: { actions?: string[] } } })?.result?.data?.actions)).toEqual([])

    // Restore authorized mock for steps 3 & 4
    callArkmeMock.mockImplementation(async (method: string, params?: Record<string, unknown>) => {
      if (method === 'miniapps.desktop.bridge') {
        const env = (params?.envelope ?? {}) as Record<string, unknown>
        if (env.method === 'mp.host.getSupportedActions') {
          return {
            conversationChatReadAuthorized: true,
            reply: {
              v: 1,
              type: 'response',
              id: env.id,
              source: 'host',
              target: 'web',
              method: 'mp.host.getSupportedActions',
              result: { ok: true, data: { actions: [] }, error: null, meta: {} },
            },
          }
        }
      }
      if (method === 'miniapps.desktop.resolve-conversation-locate') {
        if (params?.mode === 'authorize_only') return { authorized: true }
        return locateResult
      }
      return {}
    })

    // 3. mp.host.getSupportedActions merges 'locate_message'
    posted.length = 0
    await act(async () => {
      window.dispatchEvent(new MessageEvent('message', {
        source: fakeWin,
        data: {
          __arkme_miniapp_bridge_req__: true,
          sessionId: 'sess-cal-unified-1',
          envelope: { v: 1, type: 'request', id: 'req-actions', method: 'mp.host.getSupportedActions', params: {} },
        },
      }))
      await Promise.resolve()
      await Promise.resolve()
    })
    const actionsReply = posted.find((m) => (m.reply as { id?: string } | undefined)?.id === 'req-actions')
    expect(((actionsReply?.reply as { result?: { data?: { actions?: string[] } } })?.result?.data?.actions)).toContain('locate_message')

    // 4. mp.host.dispatchAction(locate_message) calls resolve-conversation-locate without dismissing sidebar when dismiss=false
    posted.length = 0
    await act(async () => {
      window.dispatchEvent(new MessageEvent('message', {
        source: fakeWin,
        data: {
          __arkme_miniapp_bridge_req__: true,
          sessionId: 'sess-cal-unified-1',
          envelope: {
            v: 1,
            type: 'request',
            id: 'req-locate',
            method: 'mp.host.dispatchAction',
            params: { action: 'locate_message', payload: { mode: 'date', date: '2026-12-20' }, dismiss: false },
          },
        },
      }))
      await Promise.resolve()
      await Promise.resolve()
    })
    expect(callArkmeMock).toHaveBeenCalledWith(
      'miniapps.desktop.resolve-conversation-locate',
      expect.objectContaining({ sessionId: 'sess-cal-unified-1', mode: 'date', date: '2026-12-20' }),
      expect.any(AbortSignal),
    )
    const locateReply = posted.find((m) => (m.reply as { id?: string } | undefined)?.id === 'req-locate')
    expect((locateReply?.reply as { result?: { ok?: boolean; data?: { status?: string } } })?.result).toEqual(
      expect.objectContaining({ ok: true, data: { status: 'executed' } }),
    )
    expect(onClose).not.toHaveBeenCalled()
  })

  it('does NOT expose locate_message or push context.reading_date when conversationChatReadAuthorized is false (F1 + F3)', async () => {
    callArkmeMock.mockReset()
    callArkmeMock.mockImplementation(async (method: string, params?: Record<string, unknown>) => {
      if (method === 'miniapps.desktop.open') {
        return {
          sessionId: 'sess-unauth-1',
          sourceKind: 'cloud',
          extensionId: 'mp-unauth-sidebar-0000000000000001',
          name: '未获chat:read授权的小程序',
          version: '1.0.0',
          bridgeVersion: '2.6.0',
          previewUrl: 'about:blank',
          entryUrl: 'about:blank',
          createdAt: Date.now(),
          grantsConfirmed: true,
          permissions: [
            { scope: 'conversation:mount', required: true, default_range: 'conversation', reason: '挂载' },
            { scope: 'chat:read', required: false, default_range: 'direct_only', reason: '范围不匹配群聊' },
          ],
          grantedPermissions: [
            { scope: 'conversation:mount', range: 'conversation' },
            { scope: 'chat:read', range: 'direct_only' },
          ],
          declaresNotification: false,
          display: { presentation: 'sheet', sheet_expandable: true, layout: 'responsive' },
          conversationKind: 'group',
          conversationChatReadAuthorized: false,
        }
      }
      if (method === 'miniapps.desktop.bridge') {
        const env = (params?.envelope ?? {}) as Record<string, unknown>
        if (env.type === 'ready') {
          return { reply: { v: 1, type: 'ready_ack', source: 'host', target: 'web' } }
        }
        if (env.method === 'mp.host.getSupportedActions') {
          return {
            reply: {
              v: 1,
              type: 'response',
              id: env.id,
              source: 'host',
              target: 'web',
              method: 'mp.host.getSupportedActions',
              result: { ok: true, data: { actions: ['open_common_group'] }, error: null, meta: {} },
            },
          }
        }
      }
      return {}
    })

    const groupSource = {
      kind: 'group_chat' as const,
      sourceRef: 'grp-ref-10',
      sourceKey: 'group:10',
      displayName: '产品讨论群',
      activeAtMillis: 0,
      unreadCount: 0,
    }
    await act(async () => {
      root.render(
        <ArkmeMiniAppSidebarPanel
          accountKey="prod:11"
          extensionId="mp-unauth-sidebar-0000000000000001"
          title="未获chat:read授权的小程序"
          conversationContext={{ kind: 'group', sourceRef: 'grp-ref-10', titleHint: '产品讨论群' }}
          conversationSource={groupSource}
          readingDate="2026-12-21"
          onClose={vi.fn()}
        />,
      )
      await Promise.resolve()
      await Promise.resolve()
    })

    // Confirm iframe is mounted and neither reading_date nor locate_message leaks when conversationChatReadAuthorized is false
    const iframe = host.querySelector('iframe') as HTMLIFrameElement | null
    expect(iframe).not.toBeNull()
    const posted: Array<Record<string, unknown>> = []
    const fakeWin = { postMessage: (msg: Record<string, unknown>) => { posted.push(msg) } } as unknown as Window
    Object.defineProperty(iframe, 'contentWindow', { configurable: true, value: fakeWin })

    await act(async () => {
      window.dispatchEvent(new MessageEvent('message', {
        source: fakeWin,
        data: { __arkme_miniapp_bridge_req__: true, sessionId: 'sess-unauth-1', envelope: { v: 1, type: 'ready' } },
      }))
      await Promise.resolve()
      await Promise.resolve()
    })
    expect(posted.some((m) => (m.reply as { event?: string } | undefined)?.event === 'context.reading_date')).toBe(false)

    posted.length = 0
    await act(async () => {
      window.dispatchEvent(new MessageEvent('message', {
        source: fakeWin,
        data: {
          __arkme_miniapp_bridge_req__: true,
          sessionId: 'sess-unauth-1',
          envelope: { v: 1, type: 'request', id: 'req-unauth-actions', method: 'mp.host.getSupportedActions', params: {} },
        },
      }))
      await Promise.resolve()
      await Promise.resolve()
    })
    const actionsReply = posted.find((m) => (m.reply as { id?: string } | undefined)?.id === 'req-unauth-actions')
    expect(((actionsReply?.reply as { result?: { data?: { actions?: string[] } } })?.result?.data?.actions)).toEqual(['open_common_group'])
  })

  it('denies reading_date on evicted/expired session ready handshake even without conversationChatReadAuthorized field (R3-F1)', async () => {
    callArkmeMock.mockReset()
    callArkmeMock.mockImplementation(async (method: string, params?: Record<string, unknown>) => {
      if (method === 'miniapps.desktop.open') {
        return {
          sessionId: 'sess-evicted-1',
          sourceKind: 'cloud',
          extensionId: 'mp-custom-calendar-fork-000000000002',
          name: '已淘汰会话日历',
          version: '1.0.0',
          bridgeVersion: '2.6.0',
          previewUrl: 'about:blank',
          entryUrl: 'about:blank',
          createdAt: Date.now(),
          grantsConfirmed: true,
          permissions: [
            { scope: 'conversation:mount', required: true, default_range: 'conversation', reason: '挂载' },
            { scope: 'chat:read', required: true, default_range: 'conversation', reason: '读记录' },
          ],
          grantedPermissions: [
            { scope: 'conversation:mount', range: 'conversation' },
            { scope: 'chat:read', range: 'conversation' },
          ],
          declaresNotification: false,
          display: { presentation: 'sheet', sheet_expandable: true, layout: 'responsive' },
          conversationKind: 'group',
          conversationChatReadAuthorized: true,
        }
      }
      if (method === 'miniapps.desktop.bridge') {
        const env = (params?.envelope ?? {}) as Record<string, unknown>
        if (env.type === 'ready') {
          // Simulates evicted/missing session error reply without conversationChatReadAuthorized
          return {
            reply: {
              v: 1,
              type: 'response',
              id: '',
              source: 'host',
              target: 'web',
              method: '',
              result: { ok: false, data: null, error: { code: 'upstream_unavailable', message: '体验会话已过期' }, meta: {} },
            },
          }
        }
      }
      return {}
    })

    const groupSource = {
      kind: 'group_chat' as const,
      sourceRef: 'grp-ref-evict',
      sourceKey: 'group:evict',
      displayName: '产品讨论群',
      activeAtMillis: 0,
      unreadCount: 0,
    }
    await act(async () => {
      root.render(
        <ArkmeMiniAppSidebarPanel
          accountKey="prod:11"
          extensionId="mp-custom-calendar-fork-000000000002"
          title="已淘汰会话日历"
          conversationContext={{ kind: 'group', sourceRef: 'grp-ref-evict', titleHint: '产品讨论群' }}
          conversationSource={groupSource}
          readingDate="2026-12-22"
          onClose={vi.fn()}
        />,
      )
      await Promise.resolve()
      await Promise.resolve()
    })

    const iframe = host.querySelector('iframe') as HTMLIFrameElement | null
    expect(iframe).not.toBeNull()
    const posted: Array<Record<string, unknown>> = []
    const fakeWin = { postMessage: (msg: Record<string, unknown>) => { posted.push(msg) } } as unknown as Window
    Object.defineProperty(iframe, 'contentWindow', { configurable: true, value: fakeWin })

    await act(async () => {
      window.dispatchEvent(new MessageEvent('message', {
        source: fakeWin,
        data: { __arkme_miniapp_bridge_req__: true, sessionId: 'sess-evicted-1', envelope: { v: 1, type: 'ready' } },
      }))
      await Promise.resolve()
      await Promise.resolve()
    })

    // Must NEVER push context.reading_date when ready handshake returned upstream_unavailable
    expect(posted.some((m) => (m.reply as { event?: string } | undefined)?.event === 'context.reading_date')).toBe(false)
  })

  it('recovers reading_date sync after a transient authorize_only failure on subsequent scroll (R3-F2)', async () => {
    callArkmeMock.mockReset()
    let authorizeAttempts = 0
    callArkmeMock.mockImplementation(async (method: string, params?: Record<string, unknown>) => {
      if (method === 'miniapps.desktop.open') {
        return {
          sessionId: 'sess-transient-1',
          sourceKind: 'cloud',
          extensionId: 'mp-custom-calendar-fork-000000000003',
          name: '对话日历',
          version: '1.0.0',
          bridgeVersion: '2.6.0',
          previewUrl: 'about:blank',
          entryUrl: 'about:blank',
          createdAt: Date.now(),
          grantsConfirmed: true,
          permissions: [
            { scope: 'conversation:mount', required: true, default_range: 'conversation', reason: '挂载' },
            { scope: 'chat:read', required: true, default_range: 'conversation', reason: '读记录' },
          ],
          grantedPermissions: [
            { scope: 'conversation:mount', range: 'conversation' },
            { scope: 'chat:read', range: 'conversation' },
          ],
          declaresNotification: false,
          display: { presentation: 'sheet', sheet_expandable: true, layout: 'responsive' },
          conversationKind: 'group',
          conversationChatReadAuthorized: true,
        }
      }
      if (method === 'miniapps.desktop.bridge') {
        const env = (params?.envelope ?? {}) as Record<string, unknown>
        if (env.type === 'ready') {
          return {
            conversationChatReadAuthorized: true,
            reply: { v: 1, type: 'capabilities', source: 'host', target: 'web', method: 'capabilities.changed', params: {} },
          }
        }
      }
      if (method === 'miniapps.desktop.resolve-conversation-locate' && params?.mode === 'authorize_only') {
        authorizeAttempts += 1
        if (authorizeAttempts === 1) {
          throw new Error('temporary network timeout')
        }
        return { authorized: true }
      }
      return {}
    })

    const groupSource = {
      kind: 'group_chat' as const,
      sourceRef: 'grp-ref-transient',
      sourceKey: 'group:transient',
      displayName: '产品讨论群',
      activeAtMillis: 0,
      unreadCount: 0,
    }
    await act(async () => {
      root.render(
        <ArkmeMiniAppSidebarPanel
          accountKey="prod:11"
          extensionId="mp-custom-calendar-fork-000000000003"
          title="对话日历"
          conversationContext={{ kind: 'group', sourceRef: 'grp-ref-transient', titleHint: '产品讨论群' }}
          conversationSource={groupSource}
          readingDate="2026-12-22"
          onClose={vi.fn()}
        />,
      )
      await Promise.resolve()
      await Promise.resolve()
    })

    const iframe = host.querySelector('iframe') as HTMLIFrameElement | null
    expect(iframe).not.toBeNull()
    const posted: Array<Record<string, unknown>> = []
    const fakeWin = { postMessage: (msg: Record<string, unknown>) => { posted.push(msg) } } as unknown as Window
    Object.defineProperty(iframe, 'contentWindow', { configurable: true, value: fakeWin })

    await act(async () => {
      window.dispatchEvent(new MessageEvent('message', {
        source: fakeWin,
        data: { __arkme_miniapp_bridge_req__: true, sessionId: 'sess-transient-1', envelope: { v: 1, type: 'ready' } },
      }))
      await Promise.resolve()
      await Promise.resolve()
    })

    // First day change hits transient error -> skipped, NOT permanently latched to false
    posted.length = 0
    await act(async () => {
      root.render(
        <ArkmeMiniAppSidebarPanel
          accountKey="prod:11"
          extensionId="mp-custom-calendar-fork-000000000003"
          title="对话日历"
          conversationContext={{ kind: 'group', sourceRef: 'grp-ref-transient', titleHint: '产品讨论群' }}
          conversationSource={groupSource}
          readingDate="2026-12-23"
          onClose={vi.fn()}
        />,
      )
      await Promise.resolve()
      await Promise.resolve()
    })
    expect(authorizeAttempts).toBe(1)
    expect(posted.some((m) => (m.reply as { event?: string } | undefined)?.event === 'context.reading_date')).toBe(false)

    // Subsequent day change re-verifies authorize_only and succeeds
    posted.length = 0
    await act(async () => {
      root.render(
        <ArkmeMiniAppSidebarPanel
          accountKey="prod:11"
          extensionId="mp-custom-calendar-fork-000000000003"
          title="对话日历"
          conversationContext={{ kind: 'group', sourceRef: 'grp-ref-transient', titleHint: '产品讨论群' }}
          conversationSource={groupSource}
          readingDate="2026-12-24"
          onClose={vi.fn()}
        />,
      )
      await Promise.resolve()
      await Promise.resolve()
    })
    expect(authorizeAttempts).toBe(2)
    expect(posted.some((m) => {
      const reply = m.reply as { event?: string; payload?: { reading_date?: string } } | undefined
      return reply?.event === 'context.reading_date' && reply.payload?.reading_date === '2026-12-24'
    })).toBe(true)
  })
})
