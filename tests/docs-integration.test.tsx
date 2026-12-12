// @vitest-environment jsdom
import { createServer } from 'node:http'
import { once } from 'node:events'
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  collectDocsLinkTargets,
  parseDocsLinkTarget,
  sanitizeDocsOpenPath,
} from '../src/docs-contract.js'
import { createArkmeDocsSsoCompleteHandler } from '../src/docs-sso-routes.js'
import { createArkmeHostApi } from '../src/host-api.js'
import { ArkmePluginError, type ServiceRuntime } from '../src/services/service.js'
import { DocsService } from '../src/services/docs-service.js'

const clientMocks = vi.hoisted(() => ({
  callArkme: vi.fn(),
}))
vi.mock('../src/client/api.js', async importOriginal => ({
  ...(await importOriginal<typeof import('../src/client/api.js')>()),
  callArkme: clientMocks.callArkme,
}))

import { arkmeAuthStore } from '../src/client/auth-store.js'
import { ArkmeMessageContent } from '../src/client/ArkmeRichContent.js'
import { ArkmeNotificationMessage } from '../src/client/ArkmeNotificationMessage.js'
import { docsLinkPreviewClient } from '../src/client/docs-link-preview-client.js'
import { ArkmeProductNavigation } from '../src/client/ArkmeProductNavigation.js'
import { docsNotifications } from '../src/client/docs-notification-store.js'
import { openDocsTarget } from '../src/client/docs-open.js'
import { arkmeUi } from '../src/client/ui-controller.js'

function createDocsServiceHarness(initialUserId = 42, environment: 'prod' | 'test' = 'prod') {
  let userId: number | undefined = initialUserId
  let refreshToken = 'refresh-user-42'
  const listeners = new Set<() => void>()
  const postCalls: Array<{
    baseUrl: string
    path: string
    body: Record<string, unknown>
    token?: string
    successCodes?: number[]
  }> = []
  let nextPostImpl: (
    baseUrl: string,
    path: string,
    body: Record<string, unknown>,
    token?: string,
  ) => unknown = () => ({})

  const runtime = {
    config: {
      environment,
      requestTimeoutMs: 2000,
      chatBaseUrl: 'https://chat.example.com',
      authBaseUrl: 'https://auth.example.com',
      worldBaseUrl: 'https://world.example.com',
      subjectBaseUrl: 'https://subject.example.com',
      webrtcBaseUrl: 'https://call.example.com',
      audioBaseUrl: 'https://audio.example.com',
      extensionPublishBaseUrl: 'https://extension.example.com',
      docsBaseUrl: environment === 'prod' ? 'https://docs.jotmo.cc' : 'https://jotmo-docs.senguo.me',
      docsApiBaseUrl: environment === 'prod' ? 'https://docs-api.jotmo.cc' : 'https://jotmo-docs-api.senguo.me',
    },
    subscribeAccountScope(listener: () => void) {
      listeners.add(listener)
      return () => listeners.delete(listener)
    },
    requestScope(uid: number) {
      return `${environment}:${uid}`
    },
    async accountScopedSession() {
      if (!userId) return undefined
      return { userId, accessToken: `access-${userId}`, refreshToken }
    },
    async requireSession() {
      if (!userId) throw new ArkmePluginError('login-required', '请先登录', false, 401)
      return { userId, accessToken: `access-${userId}`, refreshToken }
    },
    async refreshAccessToken(session: { userId: number; refreshToken: string }) {
      return { ...session, accessToken: `refreshed-${session.userId}` }
    },
    async post(
      baseUrl: string,
      path: string,
      body: Record<string, unknown>,
      token: string | undefined,
      successCodes: number[],
    ) {
      postCalls.push({ baseUrl, path, body, ...(token ? { token } : {}), successCodes })
      return nextPostImpl(baseUrl, path, body, token)
    },
  } as unknown as ServiceRuntime

  return {
    service: new DocsService(runtime),
    postCalls,
    setPostHandler(
      fn: (baseUrl: string, path: string, body: Record<string, unknown>, token?: string) => unknown,
    ) {
      nextPostImpl = fn
    },
    switchAccount(nextUserId?: number, nextRefresh = `refresh-user-${nextUserId ?? 0}`) {
      userId = nextUserId
      refreshToken = nextRefresh
      listeners.forEach(fn => fn())
    },
  }
}

describe('docs contract & parsing', () => {
  it('parses prod and test node, share, and workspace links while ignoring code blocks and untrusted domains', () => {
    expect(sanitizeDocsOpenPath('https://evil.example.com/steal')).toBe('/')
    expect(sanitizeDocsOpenPath('/sso?code=x')).toBe('/')
    expect(sanitizeDocsOpenPath('/?node=node_1&thread=th_2#focus')).toBe('/?node=node_1&thread=th_2#focus')

    expect(parseDocsLinkTarget('https://docs.jotmo.cc/?node=n1&thread=t1#frag')).toEqual({
      url: 'https://docs.jotmo.cc/?node=n1&thread=t1#frag',
      canonicalUrl: 'https://docs.jotmo.cc/?node=n1&thread=t1',
      environment: 'prod',
      kind: 'node',
      nodeId: 'n1',
      threadId: 't1',
    })
    expect(parseDocsLinkTarget('https://jotmo-docs.senguo.me/share/ab_12-CD')).toEqual({
      url: 'https://jotmo-docs.senguo.me/share/ab_12-CD',
      canonicalUrl: 'https://jotmo-docs.senguo.me/share/ab_12-CD',
      environment: 'test',
      kind: 'share',
      slug: 'ab_12-CD',
    })
    expect(parseDocsLinkTarget('https://docs.jotmo.cc/?team_jotmo_id=team_abc')).toEqual({
      url: 'https://docs.jotmo.cc/?team_jotmo_id=team_abc',
      canonicalUrl: 'https://docs.jotmo.cc/?team_jotmo_id=team_abc',
      environment: 'prod',
      kind: 'workspace',
      teamJotmoId: 'team_abc',
    })
    expect(parseDocsLinkTarget('https://evil.jotmo.cc/?node=n1')).toBeUndefined()
    expect(parseDocsLinkTarget('http://docs.jotmo.cc/?node=n1')).toBeUndefined()

    const collected = collectDocsLinkTargets(
      '`https://docs.jotmo.cc/?node=ignored_code`\n看这个文档 https://docs.jotmo.cc/?node=doc_1#a 和重复 https://docs.jotmo.cc/?node=doc_1#b 以及 [分享](https://docs.jotmo.cc/share/pub_share_9)',
      'markdown',
    )
    expect(collected.map(item => item.canonicalUrl)).toEqual([
      'https://docs.jotmo.cc/?node=doc_1',
      'https://docs.jotmo.cc/share/pub_share_9',
    ])
  })
})

describe('DocsService security, SSO handoff & HTTP boundary', () => {
  it('completes single-use loopback SSO handoff and rejects replay or account switches', async () => {
    const { service, postCalls, setPostHandler, switchAccount } = createDocsServiceHarness(42, 'prod')
    setPostHandler((_baseUrl, path) => {
      if (path === '/api/public/v1/auth/web-sso-code') return { code: 'sso_code_xyz' }
      return {}
    })

    const prepared = await service.prepareOpenUrl(
      { teamJotmoId: 'team_1' },
      { handoffOrigin: 'http://127.0.0.1:41234' },
    )
    const startUrl = new URL(prepared.url)
    expect(startUrl.origin).toBe('https://docs.jotmo.cc')
    expect(startUrl.pathname).toBe('/sso')
    expect(startUrl.searchParams.get('dsh_handoff')).toBe('1')
    expect(startUrl.searchParams.get('return_to')).toBe('/?team_jotmo_id=team_1')
    const nonce = startUrl.searchParams.get('handoff_nonce')!
    expect(nonce.length).toBeGreaterThanOrEqual(16)

    const completed = await service.completeSsoHandoff({
      nonce,
      state: 'csrf_state_123456',
      returnTo: '/?node=doc_9',
    })
    const callbackUrl = new URL(completed.redirectUrl)
    expect(callbackUrl.origin).toBe('http://invalid.invalid' ? 'https://docs.jotmo.cc' : 'https://docs.jotmo.cc')
    expect(callbackUrl.pathname).toBe('/sso')
    expect(callbackUrl.searchParams.get('code')).toBe('sso_code_xyz')
    expect(callbackUrl.searchParams.get('state')).toBe('csrf_state_123456')
    expect(callbackUrl.searchParams.get('return_to')).toBe('/?node=doc_9')
    expect(postCalls[0]).toMatchObject({
      baseUrl: 'https://auth.example.com',
      path: '/api/public/v1/auth/web-sso-code',
      body: { audience: 'docs', redirect_origin: 'https://docs.jotmo.cc' },
      successCodes: [200],
    })

    // Single-use nonce replay rejected.
    await expect(service.completeSsoHandoff({ nonce, state: 'csrf_state_123456' })).rejects.toMatchObject({
      code: 'docs-sso-expired',
      httpStatus: 403,
    })

    // Account switch invalidates pending handoffs.
    const prepared2 = await service.prepareOpenUrl({}, { handoffOrigin: 'http://127.0.0.1:41234' })
    const nonce2 = new URL(prepared2.url).searchParams.get('handoff_nonce')!
    switchAccount(99)
    await expect(service.completeSsoHandoff({ nonce: nonce2, state: 'csrf_state_123456' })).rejects.toMatchObject({
      code: 'docs-sso-expired',
      httpStatus: 403,
    })
  })

  it('deduplicates concurrent ensureDocsToken calls into one exchange and sends distinct mark-read bodies', async () => {
    const postSpy = vi.fn(async (_base: string, path: string, body: Record<string, unknown>) => {
      if (path === '/api/public/v1/auth/web-sso-code') {
        await new Promise(resolve => setTimeout(resolve, 10))
        return { code: 'single_flight_code' }
      }
      if (path === '/api/public/v1/auth/sso/exchange') return { access_token: 'docs_jwt_1' }
      if (path === '/api/v1/docs/notifications/summary') return { unread_count: 2 }
      if (path === '/api/v1/docs/notifications/list') return { items: [], unread_count: 2 }
      if (path === '/api/v1/docs/notifications/read') return { updated_count: Array.isArray(body.notification_ids) ? body.notification_ids.length : 1 }
      return {}
    })
    const keys: Array<string | undefined> = []
    const runtime = {
      config: {
        environment: 'prod',
        requestTimeoutMs: 2000,
        chatBaseUrl: 'https://chat.example.com',
        authBaseUrl: 'https://auth.example.com',
        docsBaseUrl: 'https://docs.jotmo.cc',
        docsApiBaseUrl: 'https://docs-api.jotmo.cc',
      },
      subscribeAccountScope: () => () => {},
      requestScope: (uid: number) => `prod:${uid}`,
      async accountScopedSession() {
        return { userId: 42, accessToken: 'a42', refreshToken: 'r42' }
      },
      async requireSession() {
        return { userId: 42, accessToken: 'a42', refreshToken: 'r42' }
      },
      async refreshAccessToken(s: unknown) {
        return s
      },
      async post(
        base: string,
        path: string,
        body: Record<string, unknown>,
        _token: string | undefined,
        _codes: number[],
        _sig: AbortSignal | undefined,
        _enc: boolean | undefined,
        opts?: { key?: string },
      ) {
        keys.push(opts?.key)
        return await postSpy(base, path, body)
      },
    } as unknown as ServiceRuntime

    const svc = new DocsService(runtime)
    await Promise.all([svc.notificationSummary(), svc.listNotifications({ limit: 30 })])
    expect(postSpy.mock.calls.filter(c => c[1] === '/api/public/v1/auth/web-sso-code')).toHaveLength(1)
    expect(postSpy.mock.calls.filter(c => c[1] === '/api/public/v1/auth/sso/exchange')).toHaveLength(1)

    await Promise.all([
      svc.markNotificationsRead({ notificationIds: ['n1'] }),
      svc.markNotificationsRead({ notificationIds: ['n2'] }),
    ])
    const readCalls = postSpy.mock.calls.filter(c => c[1] === '/api/v1/docs/notifications/read')
    expect(readCalls).toHaveLength(2)
    expect(readCalls.map(c => c[2].notification_ids)).toEqual([['n1'], ['n2']])
  })

  it('rejects cross-environment preview and avoids leaking restricted metadata', async () => {
    const { service, postCalls, setPostHandler } = createDocsServiceHarness(42, 'prod')
    expect(await service.previewLink('https://jotmo-docs.senguo.me/?node=n1')).toBeNull()
    expect(postCalls).toHaveLength(0)

    setPostHandler(() => ({
      preview: {
        resolved: true,
        available: false,
        reason: 'forbidden',
        target_kind: 'node',
        can_open: false,
      },
    }))
    const restricted = await service.previewLink('https://docs.jotmo.cc/?node=secret_n1')
    expect(restricted).toEqual({
      resolved: true,
      available: false,
      reason: 'forbidden',
      targetKind: 'node',
      canOpen: false,
      canonicalUrl: 'https://docs.jotmo.cc/?node=secret_n1',
    })
  })

  it('validates HTTP docs-sso/complete loopback host and docs.* origin guard', async () => {
    const { service, setPostHandler } = createDocsServiceHarness(42, 'prod')
    setPostHandler(() => ({ code: 'code_http_1' }))
    const openedUrls: string[] = []
    let boundHandler: ((req: import('node:http').IncomingMessage, res: import('node:http').ServerResponse) => void) | undefined

    const server = createServer((req, res) => {
      boundHandler?.(req, res)
    })
    server.listen(0, '127.0.0.1')
    await once(server, 'listening')
    const addr = server.address()
    if (!addr || typeof addr === 'string') throw new Error('server missing')
    const port = addr.port

    const facade = {
      prepareDocsOpen: (input: Parameters<DocsService['prepareOpenUrl']>[0], opts: Parameters<DocsService['prepareOpenUrl']>[1]) =>
        service.prepareOpenUrl(input, opts),
      completeDocsSsoHandoff: (params: Parameters<DocsService['completeSsoHandoff']>[0]) =>
        service.completeSsoHandoff(params),
      previewDocsLink: (url: string, signal?: AbortSignal) => service.previewLink(url, signal),
      docsNotificationSummary: (signal?: AbortSignal, accountKey?: string) =>
        service.notificationSummary(signal, accountKey),
      listDocsNotifications: (input: Parameters<DocsService['listNotifications']>[0], signal?: AbortSignal) =>
        service.listNotifications(input, signal),
      markDocsNotificationsRead: (input: Parameters<DocsService['markNotificationsRead']>[0], signal?: AbortSignal) =>
        service.markNotificationsRead(input, signal),
    }

    const ssoHandler = createArkmeDocsSsoCompleteHandler(facade as never, { expectedPort: port })
    const hostApi = createArkmeHostApi(
      facade as never,
      {
        expectedPort: port,
        allowNonLoopback: false,
        openDocsExternalUrl: url => {
          openedUrls.push(url)
        },
      },
    )
    boundHandler = (req, res) => {
      if ((req.url ?? '').startsWith('/arkme-self/api/docs-sso/complete')) {
        void ssoHandler(req, res)
        return
      }
      void hostApi(req, res)
    }

    try {
      // Missing Origin header on docs.open returns 403.
      const blocked = await fetch(`http://127.0.0.1:${port}/arkme-self/api`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ operation: 'docs.open', params: { teamJotmoId: 'team_8' } }),
      })
      expect(blocked.status).toBe(403)

      const blockedNotif = await fetch(`http://127.0.0.1:${port}/arkme-self/api`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ operation: 'docs.notifications.summary', params: {} }),
      })
      expect(blockedNotif.status).toBe(403)

      const emptyMarkRead = await fetch(`http://127.0.0.1:${port}/arkme-self/api`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Origin: `http://127.0.0.1:${port}` },
        body: JSON.stringify({ operation: 'docs.notifications.mark-read', params: {} }),
      })
      expect(emptyMarkRead.status).toBe(400)

      // Valid Origin invokes loopback handoff + openDocsExternalUrl.
      const allowed = await fetch(`http://127.0.0.1:${port}/arkme-self/api`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Origin: `http://127.0.0.1:${port}`,
        },
        body: JSON.stringify({ operation: 'docs.open', params: { teamJotmoId: 'team_8' } }),
      })
      expect(allowed.status).toBe(200)
      const json = (await allowed.json()) as { ok: boolean; value: { url: string; openedInBrowser: boolean } }
      expect(json.ok).toBe(true)
      expect(json.value.openedInBrowser).toBe(true)
      expect(openedUrls).toHaveLength(1)

      const nonce = new URL(json.value.url).searchParams.get('handoff_nonce')!
      // Exact loopback complete redirects 302 to docs.jotmo.cc/sso with code & state & return_to.
      const ssoRes = await fetch(
        `http://127.0.0.1:${port}/arkme-self/api/docs-sso/complete?nonce=${encodeURIComponent(nonce)}&state=state_abc_12345&return_to=%2F%3Fteam_jotmo_id%3Dteam_8`,
        { redirect: 'manual' },
      )
      expect(ssoRes.status).toBe(302)
      expect(ssoRes.headers.get('location')).toBe(
        'https://docs.jotmo.cc/sso?code=code_http_1&state=state_abc_12345&return_to=%2F%3Fteam_jotmo_id%3Dteam_8',
      )

      // Spoofed/mismatched Host port is rejected with 403.
      const mismatchedPortHandler = createArkmeDocsSsoCompleteHandler(service, { expectedPort: port + 1 })
      const fakeReq = {
        method: 'GET',
        url: '/arkme-self/api/docs-sso/complete?handoff_nonce=abcdef1234567890&state=state_abc_12345',
        headers: { host: 'evil.example.com' },
        socket: { remoteAddress: '127.0.0.1' },
      } as unknown as import('node:http').IncomingMessage
      let statusCode = 0
      const fakeRes = {
        writeHead(code: number) {
          statusCode = code
          return fakeRes
        },
        end() {
          return fakeRes
        },
      } as unknown as import('node:http').ServerResponse
      await mismatchedPortHandler(fakeReq, fakeRes)
      expect(statusCode).toBe(403)

      // allowNonLoopback=true refuses loopback SSO handoff completion with 403.
      const nonLoopbackHandler = createArkmeDocsSsoCompleteHandler(service, {
        expectedPort: port,
        allowNonLoopback: true,
      })
      let nonLoopbackStatus = 0
      await nonLoopbackHandler(
        {
          method: 'GET',
          url: '/arkme-self/api/docs-sso/complete?nonce=abcdef1234567890&state=state_abc_12345',
          headers: { host: `127.0.0.1:${port}` },
          socket: { remoteAddress: '127.0.0.1' },
        } as unknown as import('node:http').IncomingMessage,
        {
          writeHead(code: number) {
            nonLoopbackStatus = code
            return this
          },
          end() {
            return this
          },
        } as unknown as import('node:http').ServerResponse,
      )
      expect(nonLoopbackStatus).toBe(403)

      // Malicious return_to is scrubbed back to '/' (omitted from SSO callback), and expired nonce (>60s) fails.
      const freshOpen = await service.prepareOpenUrl({ teamJotmoId: 'team_9' }, { handoffOrigin: `http://127.0.0.1:${port}` })
      const freshNonce = new URL(freshOpen.url).searchParams.get('handoff_nonce')!
      const scrubbed = await service.completeSsoHandoff({
        nonce: freshNonce,
        state: 'state_xyz_12345',
        returnTo: '//evil.example.com/steal',
      })
      expect(new URL(scrubbed.redirectUrl).searchParams.get('return_to')).toBeNull()

      vi.useFakeTimers()
      try {
        const expOpen = await service.prepareOpenUrl({}, { handoffOrigin: `http://127.0.0.1:${port}` })
        const expNonce = new URL(expOpen.url).searchParams.get('handoff_nonce')!
        vi.advanceTimersByTime(65_000)
        await expect(service.completeSsoHandoff({ nonce: expNonce, state: 'state_exp_12345' })).rejects.toThrow('过期')
      } finally {
        vi.useRealTimers()
      }
    } finally {
      server.close()
    }
  })
})

describe('DSH client docs cards, left rail entry, and mention notifications', () => {
  let host: HTMLDivElement
  let root: Root

  beforeEach(() => {
    Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true })
    clientMocks.callArkme.mockReset()
    docsLinkPreviewClient.setScope('')
    arkmeAuthStore.setAuth({ status: 'authenticated', environment: 'prod', userId: 42 })
    arkmeUi.showConversations()
    host = document.createElement('div')
    document.body.append(host)
    root = createRoot(host)
  })

  afterEach(() => {
    act(() => root.unmount())
    host.remove()
    vi.restoreAllMocks()
  })

  it('renders rich collaboration card for docs link, shows safe restricted state, and clears preview on account switch', async () => {
    clientMocks.callArkme.mockImplementation(async (operation: string, params?: Record<string, unknown>) => {
      if (operation === 'docs.link.preview') {
        const currentAuth = arkmeAuthStore.getSnapshot().auth
        const currentUid = currentAuth?.status === 'authenticated' ? currentAuth.userId : 0
        if (String(params?.url).includes('secret_doc') || currentUid === 99) {
          return {
            resolved: true,
            available: false,
            reason: 'forbidden',
            targetKind: 'node',
            canOpen: false,
            canonicalUrl: String(params?.url),
          }
        }
        return {
          resolved: true,
          available: true,
          targetKind: 'node',
          nodeId: 'sheet_1',
          nodeType: 'sheet',
          title: '2026 Q2 运营周报',
          spaceName: '产品研发团队',
          canOpen: true,
          openPath: '/?node=sheet_1&thread=th_7',
          canonicalUrl: String(params?.url),
        }
      }
      if (operation === 'docs.open') {
        return { url: 'https://docs.jotmo.cc/sso?dsh_handoff=1', openedInBrowser: true }
      }
      return {}
    })

    await act(async () => {
      root.render(
        <ArkmeMessageContent
          item={{
            itemUid: 'msg_1',
            senderName: '张三',
            isMe: false,
            sendAtMillis: 1790000000000,
            status: 1,
            title: '',
            textContent: '请查收表格 https://docs.jotmo.cc/?node=sheet_1&thread=th_7',
          }}
        />,
      )
      await Promise.resolve()
      await Promise.resolve()
    })

    const card = host.querySelector<HTMLAnchorElement>('[data-arkme-docs-card="true"]')!
    expect(card).not.toBeNull()
    expect(card.getAttribute('data-arkme-docs-kind')).toBe('sheet')
    expect(card.textContent).toContain('2026 Q2 运营周报')
    expect(card.textContent).toContain('产品研发团队')
    expect(card.textContent).toContain('即我表格')

    await act(async () => {
      card.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true }))
    })
    expect(clientMocks.callArkme).toHaveBeenCalledWith('docs.open', {
      path: '/?node=sheet_1&thread=th_7',
    })

    // Switching account to user 99 immediately clears cached sheet title and renders zero-leak restricted state.
    await act(async () => {
      arkmeAuthStore.setAuth({ status: 'authenticated', environment: 'prod', userId: 99 })
      await Promise.resolve()
      await Promise.resolve()
      await Promise.resolve()
    })
    const switchedCard = host.querySelector<HTMLAnchorElement>('[data-arkme-docs-card="true"]')!
    expect(switchedCard.getAttribute('data-arkme-docs-available')).toBe('false')
    expect(switchedCard.getAttribute('href')).toBeNull()
    expect(switchedCard.textContent).not.toContain('2026 Q2 运营周报')
    expect(switchedCard.textContent).toContain('暂无权限查看此文档')
    const clickEvt = new MouseEvent('click', { bubbles: true, cancelable: true })
    await act(async () => {
      switchedCard.dispatchEvent(clickEvt)
    })
    expect(clickEvt.defaultPrevented).toBe(true)

    // Hook ordering safety: transitioning same itemUid from forwardRecords card to rich docs message must not crash.
    await act(async () => {
      root.render(
        <ArkmeMessageContent
          item={{
            itemUid: 'hook_transition_msg',
            senderName: '张三',
            isMe: false,
            sendAtMillis: 1790000000000,
            status: 1,
            title: '',
            textContent: '',
            forwardRecords: {
              title: '合并转发',
              summaryLines: ['一条聊天'],
              items: [],
            },
          }}
        />,
      )
    })
    await act(async () => {
      root.render(
        <ArkmeMessageContent
          item={{
            itemUid: 'hook_transition_msg',
            senderName: '张三',
            isMe: false,
            sendAtMillis: 1790000000000,
            status: 1,
            title: '',
            textContent: '转为文本消息 https://docs.jotmo.cc/?node=sheet_1&thread=th_7',
          }}
        />,
      )
      await Promise.resolve()
      await Promise.resolve()
    })
    expect(host.querySelector('[data-arkme-docs-card="true"]')).not.toBeNull()
  })

  it('provides left navigation rail 文档 button calling docs.open and tracks docs notifications store', async () => {
    clientMocks.callArkme.mockImplementation(async (operation: string) => {
      if (operation === 'user.profile') return { profile: null }
      if (operation === 'user.profile.refresh') return { profile: null }
      if (operation === 'docs.open') return { url: 'https://docs.jotmo.cc/sso?dsh_handoff=1', openedInBrowser: true }
      if (operation === 'docs.notifications.summary') return { unreadCount: 1 }
      if (operation === 'docs.notifications.list') {
        return {
          unreadCount: 1,
          items: [
            {
              id: 'dn_1',
              kind: 'mention',
              nodeId: 'doc_1',
              nodeType: 'doc',
              nodeTitle: '需求评审文档',
              spaceId: 'sp_1',
              spaceName: '核心产研',
              threadId: 'th_5',
              threadStatus: 'open',
              commentId: 'c_9',
              actorId: 12,
              actorName: '王五',
              commentExcerpt: '@你 请看第三段预算口径',
              isRead: false,
              createdAtMillis: 1790000005000,
              openPath: '/?node=doc_1&thread=th_5',
            },
          ],
        }
      }
      if (operation === 'docs.notifications.mark-read') return { updatedCount: 1 }
      return {}
    })

    await act(async () => {
      root.render(<ArkmeProductNavigation compact />)
      await Promise.resolve()
    })

    const docsButton = [...host.querySelectorAll('button')].find(btn => btn.textContent?.includes('文档'))
    expect(docsButton).toBeDefined()
    await act(async () => {
      docsButton!.click()
      await Promise.resolve()
    })
    expect(clientMocks.callArkme).toHaveBeenCalledWith('docs.open', {})

    await act(async () => {
      await docsNotifications.refresh('prod:42')
    })
    expect(docsNotifications.getSnapshot().summary.unreadCount).toBe(1)
    expect(docsNotifications.getSnapshot().items[0]?.openPath).toBe('/?node=doc_1&thread=th_5')

    await act(async () => {
      await docsNotifications.read('prod:42', { notificationIds: ['dn_1'] })
    })
    expect(docsNotifications.getSnapshot().summary.unreadCount).toBe(0)
    expect(docsNotifications.getSnapshot().items[0]?.isRead).toBe(true)

    // Concurrent invalidate while refresh is in-flight MUST drain follow-up refresh and reset loading=false.
    let resolveFirst!: (v: unknown) => void
    let listCall = 0
    clientMocks.callArkme.mockImplementation(async (operation: string) => {
      if (operation === 'docs.notifications.summary') return { unreadCount: listCall >= 2 ? 2 : 1 }
      if (operation === 'docs.notifications.list') {
        listCall += 1
        if (listCall === 1) {
          return await new Promise(resolve => {
            resolveFirst = resolve
          })
        }
        return { unreadCount: 2, items: [{ id: 'dn_fresh', kind: 'mention', nodeId: 'doc_2', nodeType: 'doc', nodeTitle: '新通知', spaceId: 'sp_1', spaceName: '研发', threadId: 'th_2', threadStatus: 'open', commentId: 'c_2', actorId: 8, actorName: '赵六', commentExcerpt: '最新', isRead: false, createdAtMillis: 1790000010000, openPath: '/?node=doc_2&thread=th_2' }] }
      }
      return {}
    })
    const firstRefresh = docsNotifications.refresh('prod:42', true)
    await Promise.resolve()
    expect(docsNotifications.getSnapshot().loading).toBe(true)
    docsNotifications.invalidate('prod:42')
    resolveFirst({ unreadCount: 1, items: [] })
    await act(async () => {
      await firstRefresh
      await Promise.resolve()
      await Promise.resolve()
      await new Promise(resolve => setTimeout(resolve, 20))
    })
    expect(docsNotifications.getSnapshot().loading).toBe(false)
    expect(docsNotifications.getSnapshot().ready).toBe(true)
    expect(docsNotifications.getSnapshot().items[0]?.id).toBe('dn_fresh')

    // Notification message renders docs icon + deep link button triggering click-through callback.
    const onOpen = vi.fn()
    const noticeItem = docsNotifications.getSnapshot().items[0]!
    await act(async () => {
      root.render(
        <ArkmeNotificationMessage
          item={{
            id: `docs:${noticeItem.id}`,
            kind: 'docs',
            title: '王五 在文档评论中 @了你',
            preview: noticeItem.commentExcerpt,
            sourceLabel: `${noticeItem.spaceName} · ${noticeItem.nodeTitle}`,
            atMillis: noticeItem.createdAtMillis,
            unread: true,
            docsNotification: noticeItem,
          }}
          scope="prod:42"
          category="文档"
          timeLabel="10:00"
          readOnly={false}
          busy={false}
          onOpen={onOpen}
        />,
      )
    })
    const actionBtn = host.querySelector<HTMLButtonElement>('[data-arkme-docs-notification-action="true"]')!
    expect(actionBtn).not.toBeNull()
    expect(actionBtn.textContent).toContain('查看文档定位')
    await act(async () => {
      actionBtn.click()
    })
    expect(onOpen).toHaveBeenCalledTimes(1)
  })

  it('guards openDocsTarget webMode window handle, surfaces errors, blocks 401 cross-account retry, and queues store.more()', async () => {
    // 1. webMode window pre-open WITHOUT noopener, explicit opener=null, location.replace, and rethrow when onError omitted
    const fakeWin = {
      closed: false,
      opener: window as unknown,
      location: { replace: vi.fn() },
      close: vi.fn(),
    }
    const openSpy = vi.spyOn(window, 'open').mockReturnValue(fakeWin as unknown as Window)
    const winWithEngine = window as unknown as {
      arkmeDesktopEngine?: { getState: () => { status: 'not-installed'; upright: boolean; runtimeMode: 'web' }; onState: () => () => void; onNavigate: () => () => void }
    }
    const prevBridge = winWithEngine.arkmeDesktopEngine
    winWithEngine.arkmeDesktopEngine = {
      getState: () => ({ status: 'not-installed', upright: false, runtimeMode: 'web' }),
      onState: () => () => {},
      onNavigate: () => () => {},
    }
    try {
      clientMocks.callArkme.mockResolvedValueOnce({ url: 'https://docs.jotmo.cc/?node=web_1', openedInBrowser: false })
      const ok = await openDocsTarget({ nodeId: 'web_1' })
      expect(ok?.url).toBe('https://docs.jotmo.cc/?node=web_1')
      expect(openSpy).toHaveBeenCalledWith('about:blank', '_blank')
      expect(fakeWin.opener).toBeNull()
      expect(fakeWin.location.replace).toHaveBeenCalledWith('https://docs.jotmo.cc/?node=web_1')

      clientMocks.callArkme.mockRejectedValueOnce(new Error('network_down'))
      await expect(openDocsTarget({ nodeId: 'web_1' })).rejects.toThrow('network_down')
      expect(fakeWin.close).toHaveBeenCalled()
    } finally {
      if (prevBridge === undefined) delete winWithEngine.arkmeDesktopEngine
      else winWithEngine.arkmeDesktopEngine = prevBridge
      openSpy.mockRestore()
    }

    // 2. DocsService 401 retry MUST abort with docs-account-changed if active session switched mid-flight
    let currentUid = 11
    let currentRt = 'rt_11'
    const postSpy = vi.fn(async (_base: string, path: string) => {
      if (path === '/api/public/v1/auth/web-sso-code') return { code: 'c1' }
      if (path === '/api/public/v1/auth/sso/exchange') return { access_token: 'tok_11' }
      if (path === '/api/v1/docs/notifications/summary') {
        currentUid = 22
        currentRt = 'rt_22'
        throw new ArkmePluginError('auth-http-401', 'unauthorized', true, 401)
      }
      return {}
    })
    const switchedSvc = new DocsService({
      config: {
        environment: 'prod',
        requestTimeoutMs: 2000,
        chatBaseUrl: 'https://chat.example.com',
        authBaseUrl: 'https://auth.example.com',
        docsBaseUrl: 'https://docs.jotmo.cc',
        docsApiBaseUrl: 'https://docs-api.jotmo.cc',
      },
      subscribeAccountScope: () => () => {},
      requestScope: (uid: number) => `prod:${uid}`,
      async accountScopedSession() {
        return { userId: currentUid, accessToken: `a_${currentUid}`, refreshToken: currentRt }
      },
      async requireSession() {
        return { userId: currentUid, accessToken: `a_${currentUid}`, refreshToken: currentRt }
      },
      async refreshAccessToken(s: unknown) {
        return s
      },
      post: postSpy,
    } as unknown as ServiceRuntime)
    await expect(switchedSvc.notificationSummary()).rejects.toThrow('账号已切换')
    expect(postSpy.mock.calls.filter(c => c[1] === '/api/v1/docs/notifications/summary')).toHaveLength(1)

    // 3. store.more() while background refresh(limit=20) is inflight MUST schedule follow-up refresh with limit=40
    const limitsRequested: number[] = []
    let releaseBg!: (v: unknown) => void
    clientMocks.callArkme.mockImplementation(async (operation: string, params?: Record<string, unknown>) => {
      if (operation === 'docs.notifications.summary') return { unreadCount: 1 }
      if (operation === 'docs.notifications.list') {
        const lim = Number(params?.limit ?? 0)
        limitsRequested.push(lim)
        if (limitsRequested.length === 1) {
          return await new Promise(resolve => {
            releaseBg = resolve
          })
        }
        return { unreadCount: 1, items: [] }
      }
      return {}
    })
    const bgPromise = docsNotifications.refresh('prod:42', false)
    await Promise.resolve()
    const morePromise = docsNotifications.more('prod:42')
    releaseBg({ unreadCount: 1, items: [] })
    await act(async () => {
      await Promise.all([bgPromise, morePromise])
    })
    expect(limitsRequested).toEqual([30, 60])
  })
})
