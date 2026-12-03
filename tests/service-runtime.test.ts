import { afterEach, describe, expect, it, vi } from 'vitest'
import type { ArkmeSessionCredentials, ArkmeSessionStore } from '../src/keychain-store.js'
import { patchChatPolicy } from '../src/services/chat-policy.js'
import { ArkmeRequestQueueOverflowError } from '../src/request-coordinator.js'
import { ReactionService } from '../src/services/reaction-service.js'
import { ContactDirectoryService } from '../src/services/contact-directory-service.js'
import { ProfileService } from '../src/services/profile-service.js'
import { LoginDevicesService } from '../src/services/login-devices-service.js'
import {
  ArkmePluginError,
  ServiceRuntime,
  type ArkmeServiceConfig,
  type StateStore,
} from '../src/services/service.js'

const config: ArkmeServiceConfig = {
  environment: 'test',
  authBaseUrl: 'https://auth.test',
  subjectBaseUrl: 'https://subject.test',
  recordBaseUrl: 'https://record.test',
  chatBaseUrl: 'https://chat.test',
  botBaseUrl: 'https://bot.test',
  imBaseUrl: 'https://im.test',
  webrtcBaseUrl: 'https://webrtc.test',
  worldBaseUrl: 'https://world.test',
  relationBaseUrl: 'https://relation.test',
  intelligentBaseUrl: 'https://intelligent.test',
  routePath: '/arkme-self/api',
  audioBaseUrl: 'https://audio.test',
  requestTimeoutMs: 5_000,
  maxTextLength: 20_000,
  geetestCaptchaId: 'captcha-test-id-1234567890',
  interwovenMomentsEnabled: true,
}

const sessions: ArkmeSessionStore = {
  async read() { return undefined },
  async write() {},
  async delete() {},
}

function runtimeFixture(
  fetchImpl: typeof fetch,
  sessionStore: ArkmeSessionStore = sessions,
  pendingSessionStore?: ArkmeSessionStore,
): ServiceRuntime {
  return new ServiceRuntime(config, sessionStore, {} as StateStore, fetchImpl, pendingSessionStore)
}

afterEach(() => { vi.useRealTimers() })

it.each([
  ['chat', '/api/v1/conversation-list/preferences/query'], ['chat', '/api/v1/chats/read-receipts/summary-list'],
  ['record', '/api/v1/records/annotations/list'], ['record', '/api/v1/records/annotations/capabilities'],
  ['record', '/api/v1/topics/display/list'], ['record', '/api/v1/topics/hierarchy/relations/list'],
  ['record', '/api/v1/records/uncategorized/query'], ['record', '/api/v1/records/uncategorized/summary'],
  ['bot', '/api/v1/bot/group/list'],
])('admits %s %s as an independent read without adding cache or coalescing', async (service, route) => {
  let release!: () => void
  const gate = new Promise<void>(resolve => { release = resolve })
  const fetcher = vi.fn(async () => { await gate; return new Response(JSON.stringify({ code: 200, data: {} })) })
  const runtime = runtimeFixture(fetcher)
  const base = config[`${service}BaseUrl` as 'chatBaseUrl']
  try {
    const read = () => runtime.post(base, route, {}, 'token', [200])
    const first = read(), second = read()
    await vi.waitFor(() => expect(fetcher).toHaveBeenCalledTimes(2))
    const owner = service === 'bot' ? 'other' : service
    expect(runtime.requestStats()[`interactive-read:${owner}`]?.started).toBe(2)
    expect(runtime.requestStats()[`write:${owner}`]?.started ?? 0).toBe(0)
    release(); await Promise.all([first, second]); await read()
    expect(fetcher).toHaveBeenCalledTimes(3)
  } finally { release(); runtime.dispose() }
})

it('keeps query failures one-shot and leaves writes independent of their cooldown', async () => {
  const fetcher = vi.fn().mockResolvedValueOnce(new Response('', { status: 503 }))
    .mockResolvedValue(new Response(JSON.stringify({ code: 200, data: {} })))
  const runtime = runtimeFixture(fetcher)
  try {
    await expect(runtime.post(config.chatBaseUrl, '/api/v1/conversation-list/preferences/query', {}, 'token', [200])).rejects.toMatchObject({ upstreamStatus: 503 })
    expect(fetcher).toHaveBeenCalledOnce()
    await expect(runtime.post(config.chatBaseUrl, '/api/v1/chats/records/send', {}, 'token', [200])).resolves.toEqual({})
    expect(fetcher).toHaveBeenCalledTimes(2)
  } finally { runtime.dispose() }
})

it('recognizes query routes when services share a gateway base URL', async () => {
  const unified = { ...config, chatBaseUrl: config.recordBaseUrl, botBaseUrl: config.recordBaseUrl }
  const runtime = new ServiceRuntime(unified, sessions, {} as StateStore,
    vi.fn(async () => new Response(JSON.stringify({ code: 200, data: {} }))))
  try {
    await runtime.post(unified.recordBaseUrl, '/api/v1/topics/display/list', {}, 'token', [200])
    await runtime.post(unified.botBaseUrl, '/api/v1/bot/group/list', {}, 'token', [200])
    expect(runtime.requestStats()['interactive-read:chat']?.started).toBe(2)
    expect(runtime.requestStats()['write:chat']?.started ?? 0).toBe(0)
  } finally { runtime.dispose() }
})

it.each(['/api/v1/records/annotations/create', '/api/v1/records/annotations/remove', '/api/v1/bot/private-chat/open'])('preserves mutation admission and independent writes for %s', async route => {
  const runtime = runtimeFixture(vi.fn(async () => new Response(JSON.stringify({ code: 200, data: {} }))))
  const base = route.startsWith('/api/v1/bot/') ? config.botBaseUrl : config.recordBaseUrl
  try {
    await Promise.all([runtime.post(base, route, {}, 'token', [200]), runtime.post(base, route, {}, 'token', [200])])
    expect(runtime.requestStats()[`write:${base === config.botBaseUrl ? 'other' : 'record'}`]?.started).toBe(2)
  } finally { runtime.dispose() }
})

it('admits a message before an earlier queued presence cancellation using the same write rate budget', async () => {
  vi.useFakeTimers()
  const order: string[] = []
  const runtime = runtimeFixture(vi.fn(async (url: string | URL | Request) => {
    order.push(String(url)); return new Response(JSON.stringify({ code: 200, data: {} }))
  }))
  try {
    for (let index = 0; index < 8; index++) await runtime.post(config.chatBaseUrl, '/api/v1/chats/records/send', { index }, 'token', [200])
    order.length = 0
    const presence = runtime.post(config.chatBaseUrl, '/api/v1/chats/messages/preparing/cancel', {}, 'token', [200])
    const send = runtime.post(config.chatBaseUrl, '/api/v1/chats/records/send', {}, 'token', [200])
    await vi.advanceTimersByTimeAsync(200)
    await send
    expect(order).toEqual([`${config.chatBaseUrl}/api/v1/chats/records/send`])
    await vi.advanceTimersByTimeAsync(200); await presence
    expect(order[1]).toBe(`${config.chatBaseUrl}/api/v1/chats/messages/preparing/cancel`)
    expect(runtime.requestStats()['write:chat']?.started).toBe(10)
  } finally { runtime.dispose() }
})

it('coalesces login device reads without caching and keeps the remaining observer alive', async () => {
  let release!: () => void
  const gate = new Promise<void>(resolve => { release = resolve })
  let transportSignal: AbortSignal | undefined
  const fetcher = vi.fn(async (_url: string | URL | Request, init?: RequestInit) => {
    transportSignal = init?.signal ?? undefined
    await gate
    return new Response(JSON.stringify({ code: 200, data: { items: [], total: 0, count_complete: false, next_client_id: 0, server_time: 1, capabilities: {} } }))
  })
  const runtime = runtimeFixture(fetcher, { async read() { return { userId: 42, accessToken: 'access', refreshToken: 'refresh' } }, async write() {}, async delete() {} })
  try {
    const devices = new LoginDevicesService(runtime), controller = new AbortController()
    const input = { action: 'list' as const, accountScope: 'test:42' }
    const first = devices.execute(input, controller.signal), second = devices.execute(input)
    const cancelled = expect(first).rejects.toBeDefined()
    await vi.waitFor(() => expect(runtime.requestStats()['interactive-read:auth']?.joined).toBe(1))
    expect(fetcher).toHaveBeenCalledTimes(1)
    controller.abort()
    await cancelled
    expect(transportSignal?.aborted).toBe(false)
    release()
    await expect(second).resolves.toMatchObject({ total: 0 })
    await devices.execute(input)
    expect(fetcher).toHaveBeenCalledTimes(2)
  } finally { release(); runtime.dispose() }
})

describe('registered owner read recovery', () => {
 it('recovers a transient speaker lookup 503 but never automatically replays correction writes',async()=>{
  vi.useFakeTimers()
  const viewer={userId:510,accessToken:'synthetic',refreshToken:'synthetic'}
  const fetcher=vi.fn().mockResolvedValueOnce(new Response('',{status:503})).mockResolvedValueOnce(new Response(JSON.stringify({code:200,data:{state:'ready'}})))
  const runtime=runtimeFixture(fetcher,{async read(){return viewer},async write(){},async delete(){}})
  const read=runtime.authenticatedAudioPost('/api/v1/audio/speaker-directory/similar',{},viewer)
  const checked=expect(read).resolves.toEqual({state:'ready'})
  await vi.advanceTimersByTimeAsync(3000);await checked;expect(fetcher).toHaveBeenCalledTimes(2)
  fetcher.mockClear().mockResolvedValue(new Response('',{status:503}))
  const write=runtime.authenticatedAudioPost('/api/v1/audio/speaker-corrections/apply',{},viewer)
  const rejected=expect(write).rejects.toMatchObject({upstreamStatus:503})
  await vi.advanceTimersByTimeAsync(3000);await rejected;expect(fetcher).toHaveBeenCalledOnce()
  runtime.dispose()
 })
  it.each([false, true])('finishes profile recovery before contact degradation and preserves known names: exhausted=%s', async exhausted => {
    vi.useFakeTimers()
    let profileAttempts = 0
    let outage = false
    const viewer = { userId: 42, accessToken: 'access', refreshToken: 'refresh' }
    const fetcher = vi.fn(async (url: string | URL | Request) => {
      const path = new URL(String(url)).pathname
      const data = path === '/api/v1/chats/contacts/list' ? { items: [{ user_id: 7 }], has_more: false }
        : path === '/api/v1/chats/list' ? { items: [], has_more: false }
          : { items: [{ user_id: 7, nick_name: '真实姓名', head_img: '' }] }
      if (path === '/api/v1/auth/get-public-users-by-ids' && outage && (++profileAttempts < 3 || exhausted)) return busy()
      return new Response(JSON.stringify({ code: 200, data }))
    })
    const runtime = new ServiceRuntime(config, { async read() { return viewer }, async write() {}, async delete() {} }, { async uniqueCode() { return 'synthetic-key' } } as StateStore, fetcher)
    const profile = new ProfileService(runtime)
    const directory = new ContactDirectoryService(runtime, {} as never, {} as never, profile, {} as never, {} as never)
    const initial = directory.list('contacts')
    await vi.advanceTimersByTimeAsync(1000)
    expect((await initial).items[0]).toMatchObject({ displayName: '真实姓名' })
    await vi.advanceTimersByTimeAsync(61_000)
    outage = true
    const pending = directory.list('contacts', { refresh: true })
    await vi.advanceTimersByTimeAsync(3000)
    const page = await pending
    expect(profileAttempts).toBe(3)
    expect(page.items[0]).toMatchObject({ displayName: '真实姓名' })
    expect(page.projectionState).toBe(exhausted ? 'stale' : undefined)
    directory.dispose(); runtime.dispose()
  })

  it.each([1001, 1004, 2001])('does not retry unrelated profile business errors: %s', async code => {
    const fetcher = vi.fn(async () => new Response(JSON.stringify({ code, message: '业务拒绝', data: {} })))
    const runtime = runtimeFixture(fetcher)
    await expect(runtime.authenticatedAuthPost('/api/v1/auth/get-public-users-by-ids', { user_ids: [7] }, { userId: 42, accessToken: 'access', refreshToken: 'refresh' })).rejects.toMatchObject({ code: `arkme-code-${code}` })
    expect(fetcher).toHaveBeenCalledOnce()
    runtime.dispose()
  })
  it.each([false, true])('detaches pre-write flights even when a write outcome is unknown: %s', async fail => {
    const runtime = runtimeFixture(vi.fn(), { async read() { return { userId: 42, accessToken: 'access', refreshToken: 'refresh' } }, async write() {}, async delete() {} })
    let release!: () => void
    let entered!: () => void
    const started = new Promise<void>(resolve => { entered = resolve })
    const gate = new Promise<void>(resolve => { release = resolve })
    const first = runtime.runOwnerRead('openapi:teams:list', {}, async () => { entered(); await gate; return 'before-write' })
    await started
    const mutation = vi.fn(async () => { if (fail) throw new Error('unknown outcome'); return 'written' })
    const write = runtime.withOwnerReadInvalidation('openapi:teams:list', mutation)
    if (fail) await expect(write).rejects.toThrow('unknown outcome')
    else await expect(write).resolves.toBe('written')
    const next = runtime.runOwnerRead('openapi:teams:list', {}, async () => 'after-write')
    await new Promise<void>(resolve => setImmediate(resolve))
    release()
    await expect(first).resolves.toBe('before-write')
    await expect(next).resolves.toBe('after-write')
    expect(mutation).toHaveBeenCalledOnce()
    runtime.dispose()
  })

  it('allows short-token refresh without treating it as an account transition', async () => {
    let current = { userId: 42, accessToken: 'access', refreshToken: 'refresh' }
    const runtime = runtimeFixture(vi.fn(), { async read() { return current }, async write(value) { current = value }, async delete() {} })
    await expect(runtime.runOwnerRead('openapi:teams:list', {}, async () => {
      current = { ...current, accessToken: 'renewed-access' }
      return { teams: [] }
    })).resolves.toEqual({ teams: [] })
    runtime.dispose()
  })

  it('rejects a result when an independently credentialed owner crosses an account transition', async () => {
    let current = { userId: 42, accessToken: 'access', refreshToken: 'refresh' }
    const runtime = runtimeFixture(vi.fn(), { async read() { return current }, async write(value) { current = value }, async delete() {} })
    const operation = vi.fn(async () => {
      current = { ...current, userId: 43, refreshToken: 'next-login' }
      return { privateTeam: 'must-not-return' }
    })
    await expect(runtime.runOwnerRead('openapi:teams:list', {}, operation)).rejects.toMatchObject({ code: 'read-account-changed' })
    expect(operation).toHaveBeenCalledOnce()
    runtime.dispose()
  })

  const session = { userId: 42, accessToken: 'access', refreshToken: 'refresh' }
  const busy = (error?: object) => new Response(JSON.stringify({ code: 1002, message: '服务器繁忙', data: {}, ...(error ? { error } : {}) }))
  const ok = () => new Response(JSON.stringify({ code: 200, data: { items: [] } }))
  it.each(['workspace/folders/query', 'entry-preferences/list', 'entry-preferences/v2/list',
    'entry-preferences/query', 'entry-preferences/v2/query'])('recovers a connection reset during Team directory read %s', async route => {
    vi.useFakeTimers()
    const fetcher = vi.fn().mockRejectedValueOnce(new TypeError('fetch failed')).mockImplementation(ok)
    const runtime = new ServiceRuntime({ ...config, teamBaseUrl: 'https://team.test' }, sessions,
      { async uniqueCode() { return 'synthetic-key' } } as StateStore, fetcher)
    try {
      const check = expect(runtime.authenticatedTeamPost(`/api/v1/team/${route}`, {}, session, undefined, true))
        .resolves.toEqual({ items: [] })
      await Promise.all([vi.advanceTimersByTimeAsync(2000), check])
      expect(fetcher).toHaveBeenCalledTimes(2)
    } finally { runtime.dispose() }
  })
  it('silently recovers public profile reads without retrying profile mutations', async () => {
    vi.useFakeTimers()
    const fetcher = vi.fn().mockImplementationOnce(() => busy()).mockImplementationOnce(() => busy()).mockImplementation(ok)
    const runtime = runtimeFixture(fetcher)
    const result = runtime.authenticatedAuthPost('/api/v1/auth/get-public-users-by-ids', { user_ids: [7] }, session)
    const check = expect(result).resolves.toEqual({ items: [] })
    await vi.advanceTimersByTimeAsync(2000)
    await check
    expect(fetcher).toHaveBeenCalledTimes(3)
    runtime.dispose()
  })
  it.each([undefined, { code: 'rate_limited', retry_after_ms: 600, retry_scope: 'route', retryable: true }])('recovers legacy and classified busy without a fourth attempt: %j', async metadata => {
    vi.useFakeTimers()
    const fetcher = vi.fn().mockImplementationOnce(() => busy(metadata)).mockImplementationOnce(() => busy(metadata)).mockImplementation(ok)
    const runtime = runtimeFixture(fetcher)
    const result = runtime.authenticatedChatPost('/api/v1/chats/list', { limit: 50 }, session)
    await vi.advanceTimersByTimeAsync(2000)
    await expect(result).resolves.toEqual({ items: [] })
    expect(fetcher).toHaveBeenCalledTimes(3)
    runtime.dispose()
  })
  it('paces foreground and background chat list reads through the same account budget', async () => {
    vi.useFakeTimers()
    const requests: Array<{ limit: number; at: number }> = []
    const fetcher = vi.fn(async (_input, init) => {
      requests.push({ limit: JSON.parse(String(init?.body)).limit, at: Date.now() })
      return ok()
    })
    const runtime = runtimeFixture(fetcher)
    const initial = Date.now()
    try {
      const reads = [
        runtime.authenticatedChatPost('/api/v1/chats/list', { limit: 20 }, session, undefined, { lane: 'interactive-read' }),
        runtime.authenticatedChatPost('/api/v1/chats/list', { limit: 21 }, session, undefined, { lane: 'background-read' }),
        runtime.authenticatedChatPost('/api/v1/chats/list', { limit: 22 }, { ...session, userId: 43 }),
      ]
      await vi.advanceTimersByTimeAsync(249)
      expect(requests).toEqual([{ limit: 20, at: initial }, { limit: 22, at: initial }])
      await vi.advanceTimersByTimeAsync(1)
      await Promise.all(reads)
      expect(requests[2]).toEqual({ limit: 21, at: initial + 250 })
    } finally { runtime.dispose() }
  })
  it.each([60_000, 2_147_483_647, 3_000_000_000])('owns exhausted recovery without timer overflow for retry hint %s', async retryAfter => {
    vi.useFakeTimers()
    const timers = vi.spyOn(globalThis, 'setTimeout')
    const fetcher = vi.fn(() => busy({ code: 'rate_limited', retry_after_ms: retryAfter, retry_scope: 'route' }))
    const runtime = runtimeFixture(fetcher)
    const result = runtime.authenticatedChatPost('/api/v1/chats/list', {}, session)
    const check = expect(result).rejects.toMatchObject({ code: 'arkme-code-1002', failureKind: 'rate_limited', retryAfterMillis: retryAfter,
      recovery: { owner: 'host', attempts: 1, exhausted: true } })
    await vi.advanceTimersByTimeAsync(5000)
    await check
    expect(fetcher).toHaveBeenCalledOnce()
    const delays = timers.mock.calls.map(call => Number(call[1]))
    timers.mockRestore()
    expect(delays.every(delay => delay <= 2_147_483_647)).toBe(true)
    runtime.dispose()
  })
  it('joins only identical full parameters and retains parameter array order', async () => {
    vi.useFakeTimers()
    const fetcher = vi.fn(ok)
    const runtime = runtimeFixture(fetcher)
    const calls = [
      runtime.authenticatedChatPost('/api/v1/chats/display-snapshots', { ids: ['a', 'b'], limit: 2 }, session),
      runtime.authenticatedChatPost('/api/v1/chats/display-snapshots', { limit: 2, ids: ['a', 'b'] }, session),
      runtime.authenticatedChatPost('/api/v1/chats/display-snapshots', { ids: ['b', 'a'], limit: 2 }, session),
    ]
    await vi.advanceTimersByTimeAsync(1000)
    await Promise.all(calls)
    expect(fetcher).toHaveBeenCalledTimes(2)
    runtime.dispose()
  })
  it.each([1001, 1004, 1100, 2001])('does not replay Chat business error %s', async code => {
    const fetcher = vi.fn(() => new Response(JSON.stringify({ code, message: '业务拒绝', data: { marker: true } })))
    const runtime = runtimeFixture(fetcher)
    await expect(runtime.authenticatedChatPost('/api/v1/chats/list', {}, session)).rejects.toMatchObject({ code: `arkme-code-${code}`, responseData: { marker: true } })
    expect(fetcher).toHaveBeenCalledOnce()
    runtime.dispose()
  })
  it('never replays writes even when their response has the same busy code', async () => {
    const fetcher = vi.fn(() => busy())
    const runtime = runtimeFixture(fetcher)
    await expect(runtime.authenticatedChatPost('/api/v1/chats/join', {}, session)).rejects.toMatchObject({ code: 'arkme-code-1002' })
    expect(fetcher).toHaveBeenCalledOnce()
    runtime.dispose()
  })
  it.each([1000, 1001, 1101, 1102, 1106, 1107, 1108, 1202, 1206, 1207, 1208, 1301])(
    'marks deterministic intelligent rejection code %s as non-retryable',
    async code => {
      const fetcher = vi.fn(() => new Response(JSON.stringify({ code, message: '参数错误' })))
      const runtime = runtimeFixture(fetcher)
      await expect(runtime.authenticatedIntelligentPost('/api/v1/qa/new-msg-v3', {}, session))
        .rejects.toMatchObject({ code: `arkme-code-${code}`, retryable: false })
      runtime.dispose()
    },
  )
  it.each([500, 1002, 1105, 1203, 1205])(
    'keeps transient intelligent failure code %s retryable',
    async code => {
      const fetcher = vi.fn(() => new Response(JSON.stringify({ code, message: '请稍后重试' })))
      const runtime = runtimeFixture(fetcher)
      await expect(runtime.authenticatedIntelligentPost('/api/v1/qa/new-msg-v3', {}, session))
        .rejects.toMatchObject({ code: `arkme-code-${code}`, retryable: true })
      runtime.dispose()
    },
  )
})

describe('ServiceRuntime', () => {
  it('preserves upstream status and retry-after on HTTP failures', async () => {
    const runtime = runtimeFixture(vi.fn(async () => new Response('', {
      status: 429,
      headers: { 'retry-after': '2' },
    })))

    await expect(runtime.postDirect(
      'https://example.test', '/api/test', {}, undefined, [200],
    )).rejects.toMatchObject({
      code: 'arkme-http-error',
      upstreamStatus: 429,
      retryAfterMillis: 2_000,
    })
  })

  it('passes existing ArkmePluginError through unchanged', async () => {
    const original = new ArkmePluginError('domain-failure', '业务失败', false, 409)
    const runtime = runtimeFixture(vi.fn().mockRejectedValue(original) as typeof fetch)

    await expect(runtime.getDirect(
      'https://example.test', '/api/test', undefined, [200],
    )).rejects.toBe(original)
  })

  it('requires an active session for authenticated services', async () => {
    const runtime = runtimeFixture(vi.fn() as typeof fetch)
    await expect(runtime.requireSession()).rejects.toMatchObject({
      code: 'login-required',
      httpStatus: 401,
    })
  })

  it('refreshes and persists an expired access token', async () => {
    let stored = {
      accessToken: 'expired-access',
      refreshToken: 'refresh-token',
      userId: 42,
    }
    const sessionStore: ArkmeSessionStore = {
      async read() { return stored },
      async write(session) { stored = session },
      async delete() {},
    }
    const runtime = runtimeFixture(vi.fn(async () => new Response(JSON.stringify({
      code: 200,
      data: { access_token: 'new-access' },
    }), { status: 200, headers: { 'Content-Type': 'application/json' } })), sessionStore)

    await expect(runtime.refreshAccessToken(stored)).resolves.toMatchObject({ accessToken: 'new-access' })
    expect(stored.accessToken).toBe('new-access')
  })

  it.each([
    { name: 'another account', userId: 43, refreshToken: 'refresh-B' },
    { name: 'new credentials for the same account', userId: 42, refreshToken: 'new-refresh-A' },
  ])('does not restore stale credentials after switching to $name', async replacement => {
    const initial = { userId: 42, accessToken: 'expired-A', refreshToken: 'refresh-A' }
    const next = { userId: replacement.userId, accessToken: 'new-access', refreshToken: replacement.refreshToken }
    let stored: ArkmeSessionCredentials | undefined = initial
    const sessionStore: ArkmeSessionStore = {
      async read() { return stored }, async write(session) { stored = session }, async delete() { stored = undefined },
    }
    let resolveRefresh!: (value: Response) => void
    let refreshStarted!: () => void
    const pending = new Promise<Response>(resolve => { resolveRefresh = resolve })
    const started = new Promise<void>(resolve => { refreshStarted = resolve })
    let policyRequests = 0
    const runtime = runtimeFixture(async input => {
      if (String(input).endsWith('/new-short')) { refreshStarted(); return await pending }
      policyRequests += 1
      if (policyRequests === 1) return new Response('', { status: 401 })
      return new Response(JSON.stringify({ code: 200, data: {
        chat_session_uid: 'chat-1', user_id: 42, show_in_home_state: 1, privacy_state: 1,
        mute_state: 1, pin_state: 2, notify_state: 1, status: 1, update_at: 2000,
      } }), { status: 200 })
    }, sessionStore)
    const write = patchChatPolicy(runtime, initial, 'chat-1', { pin_state: 2 })
    const result = expect(write).rejects.toMatchObject({ code: 'login-context-changed' })
    await started
    await runtime.writeSession(next)
    resolveRefresh(new Response(JSON.stringify({ code: 200, data: { access_token: 'refreshed-A' } }), { status: 200 }))
    await result
    expect(stored).toEqual(next)
    expect(policyRequests).toBe(1)
  })

  it.each([401, 403, 1004])('does not clear a new account after stale refresh failure %s', async status => {
    const initial = { userId: 42, accessToken: 'expired-A', refreshToken: 'refresh-A' }
    const next = { userId: 43, accessToken: 'access-B', refreshToken: 'refresh-B' }
    let stored: ArkmeSessionCredentials | undefined = initial
    const sessionStore: ArkmeSessionStore = {
      async read() { return stored }, async write(session) { stored = session }, async delete() { stored = undefined },
    }
    let resolveRefresh!: (value: Response) => void
    let refreshStarted!: () => void
    const pending = new Promise<Response>(resolve => { resolveRefresh = resolve })
    const started = new Promise<void>(resolve => { refreshStarted = resolve })
    const runtime = runtimeFixture(async () => { refreshStarted(); return await pending }, sessionStore)
    const refresh = runtime.refreshAccessToken(initial)
    const result = expect(refresh).rejects.toMatchObject({ code: 'login-context-changed' })
    await started
    await runtime.writeSession(next)
    resolveRefresh(status === 1004
      ? new Response(JSON.stringify({ code: 1004, message: '账号异常' }), { status: 200 })
      : new Response('', { status }))
    await result
    expect(stored).toEqual(next)
  })

  it('does not join an old refresh after the same account receives new credentials', async () => {
    const initial = { userId: 42, accessToken: 'expired-A', refreshToken: 'refresh-A' }
    const next = { ...initial, refreshToken: 'new-refresh-A' }
    let stored: ArkmeSessionCredentials | undefined = initial
    const sessionStore: ArkmeSessionStore = {
      async read() { return stored }, async write(session) { stored = session }, async delete() { stored = undefined },
    }
    let resolveOld!: (value: Response) => void
    let refreshStarted!: () => void
    const pending = new Promise<Response>(resolve => { resolveOld = resolve })
    const started = new Promise<void>(resolve => { refreshStarted = resolve })
    const authorizations: string[] = []
    const runtime = runtimeFixture(async (_input, init) => {
      const authorization = new Headers(init?.headers).get('Authorization') ?? ''
      authorizations.push(authorization)
      if (authorization === 'Bearer refresh-A') { refreshStarted(); return await pending }
      return new Response(JSON.stringify({ code: 200, data: { access_token: 'fresh-new-session' } }), { status: 200 })
    }, sessionStore)
    const oldRefresh = runtime.refreshAccessToken(initial)
    const oldResult = expect(oldRefresh).rejects.toMatchObject({ code: 'login-context-changed' })
    await started
    await runtime.writeSession(next)
    const fresh = runtime.refreshAccessToken(next)
    resolveOld(new Response(JSON.stringify({ code: 200, data: { access_token: 'stale-old-session' } }), { status: 200 }))
    await oldResult
    await expect(fresh).resolves.toMatchObject({ accessToken: 'fresh-new-session', refreshToken: 'new-refresh-A' })
    expect(authorizations).toEqual(['Bearer refresh-A', 'Bearer new-refresh-A'])
    expect(stored).toMatchObject({ accessToken: 'fresh-new-session', refreshToken: 'new-refresh-A' })
  })

  it('invalidates a legacy stored session without conflating generic account-inactive with a ban', async () => {
    const stored = { accessToken: 'legacy-access', refreshToken: 'legacy-refresh', userId: 42 }
    const deleteSession = vi.fn()
    const runtime = runtimeFixture(vi.fn(async () => new Response(JSON.stringify({
      code: 1004,
      message: '账号异常',
    }), { status: 200 })), {
      async read() { return stored }, async write() {}, delete: deleteSession,
    })

    await expect(runtime.refreshAccessToken(stored)).rejects.toMatchObject({
      code: 'account-unavailable',
      httpStatus: 403,
      retryable: false,
    })
    expect(deleteSession).toHaveBeenCalledOnce()
  })

  it('keeps permission response data opaque and nonretryable without deleting authentication', async () => {
    const stored = { accessToken: 'access', refreshToken: 'refresh', userId: 42 }
    const deleteSession = vi.fn()
    const runtime = runtimeFixture(vi.fn(async () => new Response(JSON.stringify({ code: 1004, message: 'No permission', data: { opaque: 'business-owner-only' } }))),
      { async read() { return stored }, async write() {}, delete: deleteSession })
    await expect(runtime.authenticatedChatPost('/api/v1/chats/records/send', {}, stored)).rejects.toMatchObject({ code: 'arkme-code-1004', retryable: false, responseData: { opaque: 'business-owner-only' } })
    expect(deleteSession).not.toHaveBeenCalled()
  })

  it('retries an authenticated request once with a refreshed token', async () => {
    let stored = {
      accessToken: 'expired-access',
      refreshToken: 'refresh-token',
      userId: 42,
    }
    const sessionStore: ArkmeSessionStore = {
      async read() { return stored },
      async write(session) { stored = session },
      async delete() {},
    }
    const authorizations: string[] = []
    const runtime = runtimeFixture(vi.fn(async (input, init) => {
      const url = String(input)
      const authorization = new Headers(init?.headers).get('Authorization') ?? ''
      if (url.endsWith('/api/public/v1/auth/new-short')) {
        return new Response(JSON.stringify({ code: 200, data: { access_token: 'new-access' } }), { status: 200 })
      }
      authorizations.push(authorization)
      if (authorization === 'Bearer expired-access') return new Response('', { status: 401 })
      return new Response(JSON.stringify({ code: 200, data: { ok: true } }), { status: 200 })
    }), sessionStore)

    await expect(runtime.authenticatedAuthPost<{ ok: boolean }>('/api/test', {}, stored))
      .resolves.toEqual({ ok: true })
    expect(authorizations).toEqual(['Bearer expired-access', 'Bearer new-access'])
  })

  it('reads a legacy private owner from the authenticated API with interactive coordination', async () => {
    const activeSession = { accessToken: 'auth-access', refreshToken: 'refresh-token', userId: 42 }
    const fetchImpl = vi.fn(async () => new Response(JSON.stringify({
      code: 200,
      data: { member_type: 2 },
    }), { status: 200, headers: { 'Content-Type': 'application/json' } })) as typeof fetch
    const runtime = runtimeFixture(fetchImpl, {
      async read() { return activeSession }, async write() {}, async delete() {},
    })

    await expect(runtime.authenticatedAuthReadPost<{ member_type: number }>(
      '/api/v1/premium/get/member', {}, activeSession,
    )).resolves.toEqual({ member_type: 2 })
    expect(fetchImpl).toHaveBeenCalledWith(
      'https://auth.test/api/v1/premium/get/member',
      expect.objectContaining({
        method: 'POST',
        headers: expect.objectContaining({ Authorization: 'Bearer auth-access' }),
      }),
    )
    expect(runtime.requestStats()).toMatchObject({
      'interactive-read:auth': expect.objectContaining({ started: 1 }),
    })
  })

  it('reads public auth data without presenting or mutating the active credential', async () => {
    const writeSession = vi.fn()
    const deleteSession = vi.fn()
    const fetchImpl = vi.fn(async () => new Response(JSON.stringify({
      code: 200,
      data: { items: [] },
    }), { status: 200, headers: { 'Content-Type': 'application/json' } })) as typeof fetch
    const runtime = runtimeFixture(fetchImpl, {
      async read() { return { accessToken: 'private-access', refreshToken: 'private-refresh', userId: 42 } },
      write: writeSession,
      delete: deleteSession,
    })

    await expect(runtime.accountScopedPublicAuthReadPost<{ items: unknown[] }>(
      '/api/public/v1/auth/get-public-user-by-jotmo-ids',
      { jotmo_ids: ['member_one'] },
      42,
    )).resolves.toEqual({ items: [] })
    expect(fetchImpl).toHaveBeenCalledWith(
      'https://auth.test/api/public/v1/auth/get-public-user-by-jotmo-ids',
      expect.objectContaining({
        method: 'POST',
        headers: expect.not.objectContaining({ Authorization: expect.anything() }),
      }),
    )
    expect(writeSession).not.toHaveBeenCalled()
    expect(deleteSession).not.toHaveBeenCalled()
    expect(runtime.requestStats()).toMatchObject({
      'background-read:auth': expect.objectContaining({ started: 1 }),
    })
  })

  it('does not refresh or delete credentials when a public auth read is rejected', async () => {
    const writeSession = vi.fn()
    const deleteSession = vi.fn()
    const fetchImpl = vi.fn(async () => new Response('', { status: 401 })) as typeof fetch
    const runtime = runtimeFixture(fetchImpl, {
      async read() { return { accessToken: 'private-access', refreshToken: 'private-refresh', userId: 42 } },
      write: writeSession,
      delete: deleteSession,
    })

    await expect(runtime.accountScopedPublicAuthReadPost(
      '/api/public/v1/auth/get-public-user-by-jotmo-ids',
      { jotmo_ids: ['member_one'] },
      42,
    )).rejects.toMatchObject({ code: 'auth-http-401' })
    expect(fetchImpl).toHaveBeenCalledOnce()
    expect(writeSession).not.toHaveBeenCalled()
    expect(deleteSession).not.toHaveBeenCalled()
  })

  it('marks only genuinely unknown remote write outcomes', async () => {
    const activeSession = { accessToken: 'access', refreshToken: 'refresh-token', userId: 42 }
    const sessionStore: ArkmeSessionStore = {
      async read() { return activeSession }, async write() {}, async delete() {},
    }
    const knownRejection = runtimeFixture(vi.fn(async () => new Response(JSON.stringify({
      code: 1001, message: '参数错误',
    }), { status: 200 })), sessionStore)

    await expect(knownRejection.authenticatedChatPost('/api/v1/chats/records/send', {}, activeSession, undefined, {
      trackWriteOutcome: true,
    })).rejects.toMatchObject({ code: 'arkme-code-1001', writeOutcomeUnknown: undefined })

    const disconnected = runtimeFixture(vi.fn(async () => { throw new TypeError('offline') }), sessionStore)
    await expect(disconnected.authenticatedChatPost('/api/v1/chats/records/send', {}, activeSession, undefined, {
      trackWriteOutcome: true,
    })).rejects.toMatchObject({ code: 'arkme-network-error', writeOutcomeUnknown: true })

    for (const response of [
      new Response('', { status: 408 }),
      new Response('', { status: 500 }),
      new Response('not-json', { status: 200 }),
    ]) {
      const unknown = runtimeFixture(vi.fn(async () => response), sessionStore)
      await expect(unknown.authenticatedChatPost('/api/v1/chats/records/send', {}, activeSession, undefined, {
        trackWriteOutcome: true,
      })).rejects.toHaveProperty('writeOutcomeUnknown', true)
    }

    for (const status of [400, 429]) {
      const knownHttpRejection = runtimeFixture(vi.fn(async () => new Response('', { status })), sessionStore)
      await expect(knownHttpRejection.authenticatedChatPost('/api/v1/chats/records/send', {}, activeSession, undefined, {
        trackWriteOutcome: true,
      })).rejects.toHaveProperty('writeOutcomeUnknown', undefined)
    }
  })

  it('does not confuse a failed auth refresh with an unknown business write result', async () => {
    const activeSession = { accessToken: 'expired-access', refreshToken: 'refresh-token', userId: 42 }
    const sessionStore: ArkmeSessionStore = {
      async read() { return activeSession }, async write() {}, async delete() {},
    }
    const runtime = runtimeFixture(vi.fn(async input => {
      if (String(input).endsWith('/api/public/v1/auth/new-short')) throw new TypeError('auth offline')
      return new Response('', { status: 401 })
    }), sessionStore)

    await expect(runtime.authenticatedChatPost('/api/v1/chats/records/send', {}, activeSession, undefined, {
      trackWriteOutcome: true,
    })).rejects.toMatchObject({ code: 'arkme-network-error', writeOutcomeUnknown: undefined })
  })

  it('keeps coordinator failures before transport admission recoverable', async () => {
    const activeSession = { accessToken: 'access', refreshToken: 'refresh-token', userId: 42 }
    const runtime = runtimeFixture(vi.fn(), {
      async read() { return activeSession }, async write() {}, async delete() {},
    })
    const untrackedOverflow = new ArkmeRequestQueueOverflowError('write', 'chat')
    vi.spyOn(runtime.requestCoordinator, 'run')
      .mockRejectedValueOnce(untrackedOverflow)
      .mockRejectedValueOnce(new ArkmeRequestQueueOverflowError('write', 'chat'))
      .mockRejectedValueOnce(Object.assign(new Error('cancelled before admission'), { name: 'AbortError' }))

    await expect(runtime.authenticatedChatPost('/api/v1/chats/records/send', {}, activeSession))
      .rejects.toBe(untrackedOverflow)
    await expect(runtime.authenticatedChatPost('/api/v1/chats/records/send', {}, activeSession, undefined, {
      trackWriteOutcome: true,
    })).rejects.toMatchObject({ code: 'arkme-request-queue-full', writeOutcomeUnknown: undefined })
    await expect(runtime.authenticatedChatPost('/api/v1/chats/records/send', {}, activeSession, undefined, {
      trackWriteOutcome: true,
    })).rejects.toMatchObject({ code: 'arkme-request-aborted', writeOutcomeUnknown: undefined })
  })

  it('preserves canonical DSH remote errors from HTTP 200 GET envelopes', async () => {
    const activeSession = { accessToken: 'remote-access', refreshToken: 'refresh-token', userId: 42 }
    const runtime = runtimeFixture(vi.fn(async () => new Response(JSON.stringify({
      code: 1001, message: '参数错误', data: {
        error_code: 'RUNTIME_LIMIT_REACHED', message: '该电脑已达 Runtime 上限', trace_ref: 'trace-remote-01',
      },
    }), { status: 200 })), {
      async read() { return activeSession }, async write() {}, async delete() {},
    })

    await expect(runtime.authenticatedDshRemoteGet('/api/v1/dsh-remote/bindings')).rejects.toMatchObject({
      code: 'RUNTIME_LIMIT_REACHED', message: '该电脑已达 Runtime 上限', retryable: false,
    })
  })

  it('posts audio multipart bodies without overriding the boundary and refreshes auth once', async () => {
    let stored = { accessToken: 'expired-access', refreshToken: 'refresh-token', userId: 42 }
    const sessionStore: ArkmeSessionStore = {
      async read() { return stored },
      async write(session) { stored = session },
      async delete() {},
    }
    const requests: Array<{ authorization: string; contentType: string | null; body: BodyInit | null | undefined }> = []
    const runtime = runtimeFixture(vi.fn(async (input, init) => {
      if (String(input).endsWith('/api/public/v1/auth/new-short')) {
        return new Response(JSON.stringify({ code: 200, data: { access_token: 'new-access' } }), { status: 200 })
      }
      const headers = new Headers(init?.headers)
      requests.push({
        authorization: headers.get('Authorization') ?? '',
        contentType: headers.get('Content-Type'),
        body: init?.body,
      })
      if (headers.get('Authorization') === 'Bearer expired-access') return new Response('', { status: 401 })
      return new Response(JSON.stringify({ code: 200, data: { enrolled: true } }), { status: 200 })
    }), sessionStore)
    const form = new FormData()
    form.set('audio', new Blob(['RIFF'], { type: 'audio/wav' }), 'voiceprint.wav')

    await expect(runtime.authenticatedAudioMultipartPost<{ enrolled: boolean }>(
      '/api/v1/audio/voiceprint/enroll-from-audio', form, stored,
    )).resolves.toEqual({ enrolled: true })
    expect(requests.map(request => request.authorization)).toEqual([
      'Bearer expired-access', 'Bearer new-access',
    ])
    expect(requests.every(request => request.contentType === null)).toBe(true)
    expect(requests.every(request => request.body === form)).toBe(true)
  })

  it('fails explicitly when the extension service is disabled', async () => {
    const runtime = runtimeFixture(vi.fn() as typeof fetch)
    await expect(runtime.extensionPost('/api/test', {})).rejects.toMatchObject({
      code: 'extension-service-disabled',
      httpStatus: 503,
    })
  })
})


describe('reaction request scheduling', () => {
  const session = { userId: 42, accessToken: 'access', refreshToken: 'refresh' }
  it('promotes an explicit deferred query already queued behind passive reads without duplicating the owner request', async () => {
    vi.useFakeTimers()
    let release!: () => void
    const blocker = new Promise<void>(resolve => { release = resolve })
    const paths: string[] = []
    const fetcher = vi.fn(async (url: string | URL | Request) => {
      const path = new URL(String(url)).pathname; paths.push(path)
      if (path.startsWith('/occupied/')) await blocker
      return new Response(JSON.stringify({ code: 0, data: { items: [] } }))
    })
    const runtime = runtimeFixture(fetcher, { read: async () => session, write: async () => {}, delete: async () => {} })
    const service = new ReactionService(runtime, async () => ({ record_uid: 'record', owned: true }))
    const query = { action: 'query' as const, accountKey: 'test:42', targets: [{ id: 'clicked', sourceRef: 'source', messageActionRef: 'message' }], actorPresentation: 'deferred' as const }
    const pending: Promise<unknown>[] = [0, 1].map(index => runtime.authenticatedPost(`/occupied/${index}`, {}, session, undefined, { lane: 'background-read' }))
    try {
      await vi.advanceTimersByTimeAsync(0)
      expect(paths).toHaveLength(2)
      pending.push(service.request(query))
      await vi.advanceTimersByTimeAsync(0)
      expect(paths).toHaveLength(2)
      pending.push(service.request({ ...query, readPriority: 'interactive' }))
      await vi.advanceTimersByTimeAsync(0)
      expect(paths.filter(path => path === '/api/v1/reactions/query')).toHaveLength(1)
      await Promise.all(pending.slice(2))
      expect(runtime.requestCoordinator.snapshotStats()['interactive-read:record']?.started).toBe(1)
    } finally {
      release(); await vi.advanceTimersByTimeAsync(1000)
      await Promise.allSettled(pending); runtime.dispose()
    }
  })
  it('shares identical reads, isolates accounts, and keeps notification polling off the write lane', async () => {
    vi.useFakeTimers()
    let finish!: () => void
    const gate = new Promise<void>(resolve => { finish = resolve })
    const fetcher = vi.fn(async () => { await gate; return new Response(JSON.stringify({ code: 0, data: {} })) })
    const runtime = runtimeFixture(fetcher)
    const query = '/api/v1/reactions/query', body = { targets: [{ record_uid: 'record' }] }
    const reads = [runtime.authenticatedPost(query, body, session), runtime.authenticatedPost(query, body, session),
      runtime.authenticatedPost(query, body, { ...session, userId: 43 }),
      runtime.authenticatedPost('/api/v1/reactions/notifications/query', { limit: 50 }, session)]
    await vi.advanceTimersByTimeAsync(0)
    expect(fetcher).toHaveBeenCalledTimes(3)
    expect(runtime.requestCoordinator.snapshotStats()).toMatchObject({
      'interactive-read:record': { started: 2, joined: 1 }, 'background-read:record': { started: 1 },
    })
    finish(); await Promise.all(reads); runtime.dispose()
  })
  it.each([false, true])('does not merge writes or reuse a pre-write read (unknown outcome=%s)', async failed => {
    vi.useFakeTimers()
    let finish!: () => void
    const gate = new Promise<void>(resolve => { finish = resolve })
    let reads = 0
    const fetcher = vi.fn(async (url: string | URL | Request) => {
      if (String(url).endsWith('/query') && ++reads === 1) await gate
      if (failed && String(url).endsWith('/set')) throw new Error('network failed')
      return new Response(JSON.stringify({ code: 0, data: { reads } }))
    })
    const runtime = runtimeFixture(fetcher), body = { targets: [{ record_uid: 'record' }] }
    const before = runtime.authenticatedPost('/api/v1/reactions/query', body, session)
    await vi.advanceTimersByTimeAsync(0)
    await Promise.allSettled([runtime.authenticatedPost('/api/v1/reactions/set', {}, session), runtime.authenticatedPost('/api/v1/reactions/set', {}, session)])
    const after = runtime.authenticatedPost('/api/v1/reactions/query', body, session)
    finish(); await vi.advanceTimersByTimeAsync(250)
    await Promise.all([before, after])
    expect(reads).toBe(2)
    expect(fetcher.mock.calls.filter(([url]) => String(url).endsWith('/set'))).toHaveLength(2)
    expect(runtime.requestCoordinator.snapshotStats()['write:record']?.started).toBe(2)
    runtime.dispose()
  })
})


it('removes a shared queued reaction read when its final consumer disconnects', async () => {
  vi.useFakeTimers()
  const session = { userId: 42, accessToken: 'access', refreshToken: 'refresh' }
  const fetcher = vi.fn(async () => new Response(JSON.stringify({ code: 0, data: {} })))
  const runtime = runtimeFixture(fetcher), path = '/api/v1/reactions/query', body = { targets: [] }
  let release!: () => void
  const held = new Promise<void>(resolve => { release = resolve })
  fetcher.mockImplementation(async () => { await held; return new Response(JSON.stringify({ code: 0, data: {} })) })
  const occupied = Promise.all(Array.from({ length: 4 }, (_, index) =>
    runtime.authenticatedPost(path, { index }, session)))
  await vi.advanceTimersByTimeAsync(0)
  const a = new AbortController(), b = new AbortController()
  const first = runtime.authenticatedPost(path, body, session, a.signal)
  const second = runtime.authenticatedPost(path, body, session, b.signal)
  const firstRejected = expect(first).rejects.toMatchObject({ name: 'AbortError' })
  const secondRejected = expect(second).rejects.toMatchObject({ name: 'AbortError' })
  a.abort(); await firstRejected
  expect(fetcher).toHaveBeenCalledTimes(4)
  b.abort(); await secondRejected
  await vi.advanceTimersByTimeAsync(1000)
  expect(fetcher).toHaveBeenCalledTimes(4)
  release(); await occupied
  runtime.dispose()
})

describe('speaker directory HTTP contract', () => {
  it.each([[2, 45000], [60, 2000]])('honors both Retry-After and retry_after_ms: %s seconds, %s ms', async (seconds, milliseconds) => {
    vi.useFakeTimers()
    const fetcher = vi.fn(async () => new Response(JSON.stringify({ code: 429, data: { error_code: 'directory_rate_limited', retry_after_ms: milliseconds } }), { status: 429, headers: { 'Retry-After': String(seconds) } }))
    const runtime = runtimeFixture(fetcher)
    const checked = expect(runtime.authenticatedAudioPost('/api/v1/audio/speaker-directory/list', {}, { userId: 7, accessToken: 'access', refreshToken: 'refresh' }))
      .rejects.toMatchObject({ upstreamStatus: 429, retryAfterMillis: Math.max(seconds * 1000, milliseconds) })
    await vi.advanceTimersByTimeAsync(5001);await checked
    expect(fetcher).toHaveBeenCalledTimes(1); runtime.dispose()
  })
  it.each([0, 1001, 1002])('does not treat HTTP 200 business code %s as success', async code => {
    const runtime = runtimeFixture(vi.fn(async () => new Response(JSON.stringify({ code, data: { items: [] } }))))
    await expect(runtime.authenticatedAudioPost('/api/v1/audio/speaker-directory/list', {}, { userId: 7, accessToken: 'access', refreshToken: 'refresh' }))
      .rejects.toMatchObject({ code: `arkme-code-${code}` })
    runtime.dispose()
  })
})

describe('device revocation response compatibility', () => {
  it.each(['business-denied', 'unavailable', 'revoked', 'refresh-unavailable'] as const)('keeps extension auth and business errors separate: %s', async mode => {
    let stored: ArkmeSessionCredentials | undefined = { userId: 42, accessToken: 'active', refreshToken: 'refresh' }
    const removed = vi.fn(async () => { stored = undefined })
    const calls: string[] = []
    const runtime = new ServiceRuntime({ ...config, extensionPublishBaseUrl: 'https://extensions.test' }, {
      async read() { return stored }, async write(value) { stored = value }, delete: removed,
    }, {} as StateStore, vi.fn(async input => {
      const url = String(input); calls.push(url)
      if (url.includes('/auth/new-short')) return new Response('', { status: mode === 'refresh-unavailable' ? 503 : 403, headers: mode === 'refresh-unavailable' ? {} : { 'X-Jotmo-Auth-Failure': 'session_ended' } })
      return new Response('', { status: mode === 'unavailable' ? 503 : 403, headers: mode === 'revoked' || mode === 'refresh-unavailable' ? { 'X-Jotmo-Auth-Failure': 'session_ended' } : {} })
    }))
    try {
      await expect(runtime.extensionPost('/api/v1/extensions/mine', {})).rejects.toMatchObject({ code: mode === 'revoked' ? 'login-expired' : 'arkme-http-error' })
      expect(calls.filter(url => url.includes('/auth/new-short'))).toHaveLength(mode === 'revoked' || mode === 'refresh-unavailable' ? 1 : 0)
      expect(removed).toHaveBeenCalledTimes(mode === 'revoked' ? 1 : 0)
      expect(stored === undefined).toBe(mode === 'revoked')
      expect(calls.filter(url => url.includes('/extensions/mine'))).toHaveLength(1)
    } finally { runtime.dispose() }
  })
})
