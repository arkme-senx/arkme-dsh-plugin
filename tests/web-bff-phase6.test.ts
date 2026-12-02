import { createHash } from 'node:crypto'
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import type { IncomingMessage, ServerResponse } from 'node:http'
import { request as httpRequest } from 'node:http'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { brotliDecompressSync, gunzipSync } from 'node:zlib'
import { afterEach, describe, expect, it } from 'vitest'
import { WebSocket } from 'ws'
import { ArkmeAccountSessionOwner } from '../src/account-session-owner.js'
import { ArkmeChatRealtimeRuntime } from '../src/chat-realtime.js'
import {
  parseStandaloneCoreCliArgs,
  resolveDesktopPreloadChunks,
  startArkmeStandaloneCore,
  type StandaloneCoreHandle,
} from '../src/standalone-core.js'
import {
  ArkmeWebCookieSessionStore,
  buildWebCookieAad,
  createSignedWebSessionId,
  decryptWebSessionCookie,
  deriveWebCookieAesKey,
  encryptWebSessionCookie,
  isOriginTrusted,
  runOutsideWebCookieContext,
  runWithWebCookieContext,
  verifySignedWebSessionId,
} from '../src/web-cookie-session-store.js'
import type { ArkmeSessionCredentials, ArkmeSessionStore } from '../src/keychain-store.js'
import type { FetchLike } from '../src/services/service.js'

function createMemorySessionStore(): ArkmeSessionStore {
  let stored: ArkmeSessionCredentials | undefined
  return {
    async read() { return stored },
    async write(creds) { stored = { ...creds } },
    async delete() { stored = undefined },
  }
}

function createFixtureShellAssets(rootDir: string): string {
  const assetsDir = join(rootDir, 'fixture-assets')
  const chunksDir = join(assetsDir, 'standalone-chunks')
  mkdirSync(chunksDir, { recursive: true })
  const chunkFile = 'StandaloneAuthenticatedWorkspace-fixture01.js'
  writeFileSync(
    join(assetsDir, 'standalone-shell.js'),
    `import './standalone-chunks/${chunkFile}';\n${'// standalone shell entry fixture padding\n'.repeat(16)}`,
    'utf8',
  )
  writeFileSync(
    join(assetsDir, 'standalone-shell.css'),
    `html,body{margin:0;padding:0;}\n${'.arkme-fixture-rule{display:flex;}\n'.repeat(16)}`,
    'utf8',
  )
  writeFileSync(
    join(chunksDir, chunkFile),
    `export const workspaceFixture = true;\n${'// workspace chunk fixture padding\n'.repeat(16)}`,
    'utf8',
  )
  return assetsDir
}

function mockReq(headers: Record<string, string> = {}, encrypted = false): IncomingMessage {
  return {
    headers,
    socket: { encrypted },
  } as unknown as IncomingMessage
}

function mockRes(): { res: ServerResponse; getSetCookies(): string[] } {
  const map = new Map<string, string | string[]>()
  const res = {
    headersSent: false,
    getHeader(name: string) { return map.get(name.toLowerCase()) },
    setHeader(name: string, value: string | string[]) { map.set(name.toLowerCase(), value) },
  } as unknown as ServerResponse
  return {
    res,
    getSetCookies() {
      const value = map.get('set-cookie')
      if (!value) return []
      return Array.isArray(value) ? value : [value]
    },
  }
}

function rawHttpRequest(
  urlStr: string,
  options: { method?: string; headers?: Record<string, string>; body?: string } = {},
): Promise<{ status: number; headers: Record<string, string | string[] | undefined>; body: Buffer }> {
  return new Promise((resolve, reject) => {
    const parsed = new URL(urlStr)
    const req = httpRequest({
      hostname: parsed.hostname,
      port: parsed.port,
      path: `${parsed.pathname}${parsed.search}`,
      method: options.method ?? 'GET',
      headers: options.headers,
    }, res => {
      const chunks: Buffer[] = []
      res.on('data', chunk => chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk)))
      res.on('end', () => resolve({
        status: res.statusCode ?? 0,
        headers: res.headers,
        body: Buffer.concat(chunks),
      }))
    })
    req.on('error', reject)
    if (options.body !== undefined) req.write(options.body)
    req.end()
  })
}

class CookieJar {
  private readonly cookies = new Map<string, string>()

  ingest(setCookieHeader: string | string[] | undefined): void {
    if (!setCookieHeader) return
    const lines = Array.isArray(setCookieHeader) ? setCookieHeader : [setCookieHeader]
    for (const line of lines) {
      const firstSemi = line.indexOf(';')
      const pair = (firstSemi >= 0 ? line.slice(0, firstSemi) : line).trim()
      const eq = pair.indexOf('=')
      if (eq <= 0) continue
      const name = pair.slice(0, eq).trim()
      const value = pair.slice(eq + 1).trim()
      if (/Max-Age=0\b/i.test(line) || value === '') {
        this.cookies.delete(name)
      } else {
        this.cookies.set(name, value)
      }
    }
  }

  get(name: string): string | undefined {
    return this.cookies.get(name)
  }

  header(): string {
    return [...this.cookies.entries()].map(([k, v]) => `${k}=${v}`).join('; ')
  }
}

function jsonResponse(payload: unknown, status = 200): Response {
  return new Response(JSON.stringify({ code: 200, message: 'ok', data: payload }), {
    status,
    headers: { 'content-type': 'application/json' },
  })
}

const activeHandles: StandaloneCoreHandle[] = []
const tempDirs: string[] = []

afterEach(async () => {
  while (activeHandles.length > 0) {
    const handle = activeHandles.pop()!
    await handle.close().catch(() => undefined)
  }
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()!
    rmSync(dir, { recursive: true, force: true })
  }
})

describe('Phase 6 Web BFF cookie store, origin trust, compression, isolation, and DSH fallback', () => {
  it('encrypts, authenticates with purpose+SID AAD (F3), isolates, expires, and clears HttpOnly session cookies', async () => {
    const secret = 'super-secret-for-test'
    const sidA = createSignedWebSessionId(secret)
    const sidB = createSignedWebSessionId(secret)
    expect(verifySignedWebSessionId(sidA.signedValue, secret)).toBe(sidA.sid)
    expect(verifySignedWebSessionId(`${sidA.signedValue}tamper`, secret)).toBeUndefined()

    const key = deriveWebCookieAesKey(secret, 'session', 'arkme_web_session_test')
    const aadA = buildWebCookieAad('session', 'arkme_web_session_test', sidA.sid)
    const aadB = buildWebCookieAad('session', 'arkme_web_session_test', sidB.sid)
    const creds = { accessToken: 'tok_acc_123', refreshToken: 'tok_ref_456', userId: 42 }
    const encrypted = encryptWebSessionCookie(creds, key, 1_700_000_000_000, 60, aadA)
    expect(decryptWebSessionCookie(encrypted, key, 1_700_000_010_000, aadA)).toEqual(creds)
    // Wrong SID AAD fails decryption
    expect(decryptWebSessionCookie(encrypted, key, 1_700_000_010_000, aadB)).toBeUndefined()
    // Expired fails
    expect(decryptWebSessionCookie(encrypted, key, 1_700_000_061_000, aadA)).toBeUndefined()
    // Tampered fails
    expect(decryptWebSessionCookie(`${encrypted.slice(0, -2)}AA`, key, 1_700_000_010_000, aadA)).toBeUndefined()
    // Wrong key fails
    const wrongKey = createHash('sha256').update('other-key').digest()
    expect(decryptWebSessionCookie(encrypted, wrongKey, 1_700_000_010_000, aadA)).toBeUndefined()

    // F3: Pending-binding cookie renamed to session cookie MUST fail verification!
    const sessionStore = new ArkmeWebCookieSessionStore({
      cookieName: 'arkme_web_session_test',
      purpose: 'session',
      secret,
      boundSid: sidA.sid,
    })
    const pendingStore = new ArkmeWebCookieSessionStore({
      cookieName: 'arkme_web_pending_test',
      purpose: 'pending-binding',
      secret,
      boundSid: sidA.sid,
    })
    const pendingMock = mockRes()
    await runWithWebCookieContext(mockReq({ 'x-forwarded-proto': 'https' }), pendingMock.res, async () => {
      await pendingStore.write(creds)
    })
    const pendingRawValue = decodeURIComponent(pendingMock.getSetCookies()[0]!.split(';')[0]!.split('=').slice(1).join('='))
    // Attack: rename arkme_web_pending_test -> arkme_web_session_test
    await runWithWebCookieContext(
      mockReq({ cookie: `arkme_web_session_test=${encodeURIComponent(pendingRawValue)}` }),
      mockRes().res,
      async () => {
        expect(await sessionStore.read()).toBeUndefined()
      },
    )

    // Normal session cookie lifecycle
    const mockA = mockRes()
    await runWithWebCookieContext(
      mockReq({ 'x-forwarded-proto': 'https' }),
      mockA.res,
      async () => {
        await sessionStore.write(creds)
        expect(await sessionStore.read()).toEqual(creds)
      },
    )
    const setCookiesA = mockA.getSetCookies()
    expect(setCookiesA).toHaveLength(1)
    expect(setCookiesA[0]).toContain('HttpOnly')
    expect(setCookiesA[0]).toContain('SameSite=Lax')
    expect(setCookiesA[0]).toContain('Secure')
    const cookiePairA = setCookiesA[0]!.split(';')[0]!

    // Request B (no cookie) cannot see Request A's session
    await runWithWebCookieContext(mockReq(), mockRes().res, async () => {
      expect(await sessionStore.read()).toBeUndefined()
    })

    // Request C (with Request A's cookie) reads creds and can logout -> Max-Age=0
    const mockC = mockRes()
    await runWithWebCookieContext(mockReq({ cookie: cookiePairA }), mockC.res, async () => {
      expect(await sessionStore.read()).toEqual(creds)
      await sessionStore.delete()
      expect(await sessionStore.read()).toBeUndefined()
    })
    expect(mockC.getSetCookies()[0]).toContain('Max-Age=0')
  })

  it('enforces strict origin trust rules for local desktop and Web BFF allowlists', () => {
    expect(isOriginTrusted('http://127.0.0.1:4173', '127.0.0.1:4173', {
      expectedPort: 4173,
      allowNonLoopback: false,
    })).toBe('ok')
    expect(isOriginTrusted('https://app.jiwo.cc', 'app.jiwo.cc', {
      expectedPort: 4173,
      allowNonLoopback: false,
    })).toBe('rejected')
    expect(isOriginTrusted('https://app.jiwo.cc', 'app.jiwo.cc', {
      expectedPort: 4173,
      allowNonLoopback: true,
      allowedOrigins: ['https://app.jiwo.cc'],
    })).toBe('ok')
    expect(isOriginTrusted('https://evil.example', 'app.jiwo.cc', {
      expectedPort: 4173,
      allowNonLoopback: true,
      allowedOrigins: ['https://app.jiwo.cc'],
    })).toBe('rejected')
    expect(isOriginTrusted('not a url', 'app.jiwo.cc', {
      expectedPort: 4173,
      allowNonLoopback: true,
    })).toBe('invalid')
  })

  it('parses CLI flags and cloud Pod environment variables (including standard PORT) for --web mode', () => {
    const parsed = parseStandaloneCoreCliArgs(
      ['--web', '--port', '4173', '--host=0.0.0.0', '--allowed-origins=https://app.jiwo.cc,https://web.jiwo.cc', '--secure-cookies', '--env', 'test'],
      {},
    )
    expect(parsed).toEqual({
      webMode: true,
      port: 4173,
      host: '0.0.0.0',
      allowedOrigins: ['https://app.jiwo.cc', 'https://web.jiwo.cc'],
      secureCookies: true,
      environment: 'test',
    })

    const fromCloudEnv = parseStandaloneCoreCliArgs([], {
      PORT: '3000',
      ARKME_CORE_HOST: '0.0.0.0',
      ARKME_CORE_ENV: 'prod',
      ARKME_WEB_MODE: '1',
      ARKME_WEB_SECURE_COOKIES: '1',
      ARKME_WEB_ALLOWED_ORIGINS: 'https://web.jiwo.cc',
    })
    expect(fromCloudEnv).toEqual({
      webMode: true,
      port: 3000,
      host: '0.0.0.0',
      environment: 'prod',
      secureCookies: true,
      allowedOrigins: ['https://web.jiwo.cc'],
    })
  })

  it('boots standalone-core in webMode with __ARKME_WEB_MODE__, br/gzip + ETag/304, origin allowlist, and WS cookie auth', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'arkme-web-bff-'))
    tempDirs.push(dir)
    const handle = await startArkmeStandaloneCore({
      environment: 'test',
      stateDirectory: dir,
      webMode: true,
      allowedOrigins: ['https://app.jiwo.cc'],
      cookieSecret: 'test-web-bff-secret',
    })
    activeHandles.push(handle)
    expect(handle.webMode).toBe(true)

    const health = await rawHttpRequest(`${handle.url}arkme-standalone/health`)
    expect(health.status).toBe(200)
    const healthJson = JSON.parse(health.body.toString('utf8')) as Record<string, unknown>
    expect(healthJson.mode).toBe('web-bff')
    expect(healthJson.webMode).toBe(true)
    expect(healthJson.compressAssets).toBe(true)

    const htmlRes = await rawHttpRequest(handle.url)
    expect(htmlRes.status).toBe(200)
    expect(htmlRes.body.toString('utf8')).toContain('window.__ARKME_WEB_MODE__=true')
    // Mints signed browser SID cookie on initial HTML load
    const setCookieHeader = htmlRes.headers['set-cookie']
    const setCookieLines = Array.isArray(setCookieHeader) ? setCookieHeader : setCookieHeader ? [setCookieHeader] : []
    expect(setCookieLines.some(line => line.startsWith('arkme_web_sid_test='))).toBe(true)

    const targetRes = await rawHttpRequest(`${handle.url}_arkme-core/engine-target`, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        'x-arkme-core-control-token': handle.controlToken,
      },
      body: JSON.stringify({ origin: 'http://127.0.0.1:9999' }),
    })
    expect(targetRes.status).toBe(403)

    if (healthJson.hasShellCss) {
      const brRes = await rawHttpRequest(`${handle.url}arkme-standalone/shell.css`, {
        headers: { 'accept-encoding': 'br, gzip' },
      })
      expect(brRes.status).toBe(200)
      expect(brRes.headers['content-encoding']).toBe('br')
      expect(typeof brRes.headers.etag).toBe('string')
      expect(brotliDecompressSync(brRes.body).byteLength).toBeGreaterThan(brRes.body.byteLength)

      const notModified = await rawHttpRequest(`${handle.url}arkme-standalone/shell.css`, {
        headers: {
          'accept-encoding': 'br, gzip',
          'if-none-match': String(brRes.headers.etag),
        },
      })
      expect(notModified.status).toBe(304)

      const gzipRes = await rawHttpRequest(`${handle.url}arkme-standalone/shell.css`, {
        headers: { 'accept-encoding': 'br;q=0, gzip' },
      })
      expect(gzipRes.status).toBe(200)
      expect(gzipRes.headers['content-encoding']).toBe('gzip')
      expect(gunzipSync(gzipRes.body).byteLength).toBeGreaterThan(gzipRes.body.byteLength)
    }

    const allowedApi = await rawHttpRequest(`${handle.url}arkme-self/api`, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        origin: 'https://app.jiwo.cc',
      },
      body: JSON.stringify({ operation: 'auth.status' }),
    })
    expect(allowedApi.status).toBe(200)

    const rejectedApi = await rawHttpRequest(`${handle.url}arkme-self/api`, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        origin: 'https://evil.example',
      },
      body: JSON.stringify({ operation: 'auth.status' }),
    })
    expect(rejectedApi.status).toBe(403)

    const wsError = await new Promise<Error | undefined>(resolve => {
      const ws = new WebSocket(`ws://127.0.0.1:${String(handle.port)}/arkme-self/api/events`, {
        headers: { origin: 'https://app.jiwo.cc' },
      })
      ws.once('open', () => { ws.close(); resolve(undefined) })
      ws.once('error', err => resolve(err))
    })
    expect(wsError).toBeInstanceOf(Error)
    expect(wsError?.message).toContain('401')
  })

  it('isolates pending login state (F1), WS event channels (F2), concurrent remote sessions (F4), and activates per-SID chatRealtime (F5)', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'arkme-web-isolation-'))
    tempDirs.push(dir)
    const secret = 'isolation-test-secret'
    const realtimeTokensSeen = new Set<string>()
    const remoteDesktopTokensSeen: string[] = []

    const mockFetch: FetchLike = async (input, init) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url
      const headers = new Headers(init?.headers)
      const authHeader = headers.get('authorization') ?? ''
      const token = authHeader.replace(/^Bearer\s+/i, '')

      if (url.includes('/api/public/v1/auth/verify-phone-code-login')) {
        const body = JSON.parse(String(init?.body ?? '{}')) as { phone?: string }
        if (body.phone === '13800138001') {
          return jsonResponse({
            ok: true,
            user_id: 101,
            access_token: 'acc_user_101',
            refresh_token: 'ref_user_101',
            rest_days_cancel: 5,
          })
        }
        return jsonResponse({
          ok: true,
          user_id: 202,
          access_token: 'acc_user_202',
          refresh_token: 'ref_user_202',
          rest_days_cancel: 0,
        })
      }
      if (url.includes('/api/v1/auth/abort-cancel')) {
        return jsonResponse({ ok: true })
      }
      if (url.includes('/api/v1/auth/get-user-info')) {
        const userId = token === 'acc_user_101' ? 101 : 202
        return jsonResponse({
          user_id: userId,
          nickname: userId === 101 ? 'Alice' : 'Bob',
          phone: userId === 101 ? '13800138001' : '13800138002',
          has_phone: true,
        })
      }
      if (url.includes('/api/v1/auth/logout')) {
        return jsonResponse({ ok: true })
      }
      if (url.includes('/api/v1/im/') || url.includes('jotmo-im.senguo.me') || url.includes('/events') || url.includes('/sse')) {
        if (token) realtimeTokensSeen.add(token)
        // Return a harmless empty JSON/SSE response
        return new Response('', { status: 200, headers: { 'content-type': 'text/event-stream' } })
      }
      if (url.includes('/api/v1/chat/') || url.includes('jotmo-chat.senguo.me')) {
        if (token) realtimeTokensSeen.add(token)
        return jsonResponse({ items: [], sessions: [], list: [], has_more: false })
      }
      if (url.includes('/api/v1/dsh/') || url.includes('dsh-remote') || url.includes('desktops')) {
        if (token) remoteDesktopTokensSeen.push(token)
        const desktopName = token === 'acc_user_101' ? 'Alice-MacBook' : 'Bob-MacBook'
        return jsonResponse({
          desktops: [{
            runtime_ref: `rt_${token}`,
            desktop_ref: `desk_${token}`,
            display_name: desktopName,
            online: true,
            capabilities: [],
            updated_at: Date.now(),
          }],
        })
      }
      return jsonResponse({ items: [], list: [], has_more: false })
    }

    const handle = await startArkmeStandaloneCore({
      environment: 'test',
      stateDirectory: dir,
      webMode: true,
      allowedOrigins: ['https://app.jiwo.cc'],
      cookieSecret: secret,
      fetchImpl: mockFetch,
    })
    activeHandles.push(handle)

    const apiCall = async (jar: CookieJar, operation: string, params: Record<string, unknown> = {}) => {
      const res = await rawHttpRequest(`${handle.url}arkme-self/api`, {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          origin: 'https://app.jiwo.cc',
          ...(jar.header() ? { cookie: jar.header() } : {}),
        },
        body: JSON.stringify({ operation, params }),
      })
      jar.ingest(res.headers['set-cookie'])
      return { status: res.status, body: JSON.parse(res.body.toString('utf8')) as { ok: boolean; value?: Record<string, unknown>; error?: { code?: string; message?: string } } }
    }

    const browserA = new CookieJar()
    const browserB = new CookieJar()

    // Bootstrap SIDs via GET /
    const bootA = await rawHttpRequest(handle.url)
    browserA.ingest(bootA.headers['set-cookie'])
    const bootB = await rawHttpRequest(handle.url)
    browserB.ingest(bootB.headers['set-cookie'])
    expect(browserA.get('arkme_web_sid_test')).toBeTruthy()
    expect(browserB.get('arkme_web_sid_test')).toBeTruthy()
    expect(browserA.get('arkme_web_sid_test')).not.toBe(browserB.get('arkme_web_sid_test'))

    // F1: Browser A starts login into cancellation-pending state
    const loginA = await apiCall(browserA, 'auth.phone.verify', { phone: '13800138001', code: '123456' })
    expect(loginA.status).toBe(200)
    expect(loginA.body.ok).toBe(true)
    expect(loginA.body.value?.status).toBe('cancellation-pending')

    // Browser B tries to hijack Browser A's pending cancellation login -> MUST FAIL!
    const hijackB = await apiCall(browserB, 'auth.cancellation.login.resolve', { continueLogin: true })
    expect(hijackB.body.ok).toBe(false)
    expect(hijackB.body.error?.code).toBe('cancellation-login-expired')
    expect(browserB.get('arkme_web_session_test')).toBeUndefined()

    // Browser A resolves its OWN pending cancellation login -> SUCCEEDS & receives session cookie!
    const resolveA = await apiCall(browserA, 'auth.cancellation.login.resolve', { continueLogin: true })
    expect(resolveA.status).toBe(200)
    expect(resolveA.body.ok).toBe(true)
    expect(resolveA.body.value?.status).toBe('authenticated')
    expect(resolveA.body.value?.userId).toBe(101)
    expect(browserA.get('arkme_web_session_test')).toBeTruthy()

    // Browser B logs in as Account 202
    const loginB = await apiCall(browserB, 'auth.phone.verify', { phone: '13800138002', code: '123456' })
    expect(loginB.status).toBe(200)
    expect(loginB.body.ok).toBe(true)
    expect(loginB.body.value?.status).toBe('authenticated')
    expect(loginB.body.value?.userId).toBe(202)
    expect(browserB.get('arkme_web_session_test')).toBeTruthy()

    // F5: Wait a tick for per-SID startChatRealtime() to kick off upstream requests for BOTH authenticated SIDs
    await new Promise(resolve => setTimeout(resolve, 120))
    expect(realtimeTokensSeen.has('acc_user_101')).toBe(true)
    expect(realtimeTokensSeen.has('acc_user_202')).toBe(true)

    // F2: Both Browser A and Browser B open WebSocket /arkme-self/api/events;
    //     Account B must NOT receive any cross-account events, and Account A's WS closes on logout!
    const openWs = (jar: CookieJar) => new Promise<{ ws: WebSocket; frames: string[] }>((resolve, reject) => {
      const frames: string[] = []
      const ws = new WebSocket(`ws://127.0.0.1:${String(handle.port)}/arkme-self/api/events`, {
        headers: {
          origin: 'https://app.jiwo.cc',
          cookie: jar.header(),
        },
      })
      ws.on('message', data => { frames.push(String(data)) })
      ws.once('open', () => resolve({ ws, frames }))
      ws.once('error', reject)
    })

    const wsA = await openWs(browserA)
    const wsB = await openWs(browserB)
    await new Promise(resolve => setTimeout(resolve, 60))
    const initialCountB = wsB.frames.length
    expect(initialCountB).toBeGreaterThanOrEqual(1)

    // Cross-SID cookie transplant MUST be rejected on WS upgrade (Browser A's session cookie + Browser B's SID)
    const transplantedCookie = `arkme_web_sid_test=${browserB.get('arkme_web_sid_test')!}; arkme_web_session_test=${browserA.get('arkme_web_session_test')!}`
    const transplantErr = await new Promise<Error | undefined>(resolve => {
      const ws = new WebSocket(`ws://127.0.0.1:${String(handle.port)}/arkme-self/api/events`, {
        headers: { origin: 'https://app.jiwo.cc', cookie: transplantedCookie },
      })
      ws.once('open', () => { ws.close(); resolve(undefined) })
      ws.once('error', err => resolve(err))
    })
    expect(transplantErr).toBeInstanceOf(Error)
    expect(transplantErr?.message).toContain('401')

    // F4: Concurrent & alternating remote.desktops.list across User 101 and User 202 must NEVER cancel each other
    const [remA1, remB1, remA2, remB2] = await Promise.all([
      apiCall(browserA, 'remote.desktops.list'),
      apiCall(browserB, 'remote.desktops.list'),
      apiCall(browserA, 'remote.desktops.list'),
      apiCall(browserB, 'remote.desktops.list'),
    ])
    for (const res of [remA1, remB1, remA2, remB2]) {
      expect(res.body.error?.message ?? '').not.toContain('账号已切换')
      expect(res.body.error?.code ?? '').not.toBe('remote-account-changed')
    }

    // Logging out Browser A must immediately close Browser A's WS without closing Browser B's WS!
    const wsAClosed = new Promise<number>(resolve => { wsA.ws.once('close', code => resolve(code)) })
    await apiCall(browserA, 'auth.logout')
    const closeCodeA = await wsAClosed
    expect(closeCodeA).toBe(4001)
    expect(wsB.ws.readyState).toBe(WebSocket.OPEN)
    expect(wsB.frames.length).toBe(initialCountB)
    wsB.ws.close()
  })

  it('transparently falls back to standalone-core cloud remote handler when DSH target is unreachable', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'arkme-dsh-fallback-'))
    tempDirs.push(dir)
    const handle = await startArkmeStandaloneCore({
      environment: 'test',
      stateDirectory: dir,
      initialDshTarget: { origin: 'http://127.0.0.1:1' },
      sessionStore: createMemorySessionStore(),
      pendingSessionStore: createMemorySessionStore(),
    })
    activeHandles.push(handle)

    const remoteRes = await rawHttpRequest(`${handle.url}arkme-self/api`, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        origin: `http://127.0.0.1:${String(handle.port)}`,
      },
      body: JSON.stringify({ operation: 'remote.desktops.list' }),
    })
    const remoteBody = JSON.parse(remoteRes.body.toString('utf8')) as { ok: boolean; error?: { code?: string } }
    expect(remoteRes.status).not.toBe(502)
    expect(remoteBody.error?.code).not.toBe('dsh-engine-unavailable')

    const extRes = await rawHttpRequest(`${handle.url}arkme-self/api`, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        origin: `http://127.0.0.1:${String(handle.port)}`,
      },
      body: JSON.stringify({ operation: 'extensions.list' }),
    })
    expect(extRes.status).toBe(502)
    const extBody = JSON.parse(extRes.body.toString('utf8')) as { error?: { code?: string } }
    expect(extBody.error?.code).toBe('dsh-engine-unavailable')
  })

  it('propagates background token refresh to browser cookie without stale AsyncLocalStorage (R2-F1) and survives sync stop->start (R2-F2)', async () => {
    const secret = 'r2-f1-f2-secret'
    const sid = createSignedWebSessionId(secret).sid
    const store = new ArkmeWebCookieSessionStore({
      cookieName: 'arkme_web_session_test',
      purpose: 'session',
      secret,
      boundSid: sid,
      allowBackgroundSession: true,
    })
    const initialCreds = { accessToken: 'acc_old', refreshToken: 'ref_1', userId: 77 }

    // 1. Login inside HTTP request 1; spawn an async task inside it that runs AFTER request 1 finishes
    const res1 = mockRes()
    let leakedAsyncRefresh!: Promise<void>
    await runWithWebCookieContext(mockReq({ 'x-forwarded-proto': 'https' }), res1.res, async () => {
      await store.write(initialCreds)
      leakedAsyncRefresh = new Promise<void>(resolve => {
        setTimeout(() => {
          void store.write({ ...initialCreds, accessToken: 'acc_new' }).then(resolve)
        }, 15)
      })
    })
    // Simulate HTTP response 1 already sent
    ;(res1.res as { headersSent: boolean }).headersSent = true
    const oldCookiePair = res1.getSetCookies()[0]!.split(';')[0]!

    // Wait for background refresh to complete after request 1 ended
    await leakedAsyncRefresh
    // Outside request context, background read sees refreshed token
    expect((await runOutsideWebCookieContext(() => store.read()))?.accessToken).toBe('acc_new')

    // 2. TWO parallel HTTP requests arrive with browser's OLD cookie -> BOTH get acc_new + Set-Cookie, never reverting to acc_old (R3-F2)!
    const res2a = mockRes()
    await runWithWebCookieContext(mockReq({ cookie: oldCookiePair, 'x-forwarded-proto': 'https' }), res2a.res, async () => {
      const reconciled = store.reconcileWithCurrentRequest()
      expect(reconciled?.accessToken).toBe('acc_new')
      expect((await store.read())?.accessToken).toBe('acc_new')
    })
    const refreshedCookies = res2a.getSetCookies()
    expect(refreshedCookies).toHaveLength(1)
    const newCookieRaw = decodeURIComponent(refreshedCookies[0]!.split(';')[0]!.split('=').slice(1).join('='))
    expect(store.decryptRaw(newCookieRaw)?.accessToken).toBe('acc_new')

    const res2b = mockRes()
    await runWithWebCookieContext(mockReq({ cookie: oldCookiePair, 'x-forwarded-proto': 'https' }), res2b.res, async () => {
      const reconciled = store.reconcileWithCurrentRequest()
      expect(reconciled?.accessToken).toBe('acc_new')
      expect((await store.read())?.accessToken).toBe('acc_new')
    })
    expect(res2b.getSetCookies()).toHaveLength(1)
    expect((await runOutsideWebCookieContext(() => store.read()))?.accessToken).toBe('acc_new')

    // 2b. R3-F1: Account A's delayed HTTP updateAccessToken MUST NOT overwrite newly logged-in Account B!
    const owner = new ArkmeAccountSessionOwner(store)
    await owner.start()
    const credsB = { accessToken: 'acc_user_B', refreshToken: 'ref_B', userId: 88 }
    const resSwitchB = mockRes()
    await runWithWebCookieContext(mockReq({ cookie: oldCookiePair }), resSwitchB.res, async () => {
      await owner.write(credsB)
    })
    const resStaleA = mockRes()
    let updatedStaleA = true
    await runWithWebCookieContext(mockReq({ cookie: oldCookiePair }), resStaleA.res, async () => {
      updatedStaleA = await owner.updateAccessToken({ ...initialCreds, accessToken: 'acc_new' }, 'acc_A_hijack')
    })
    expect(updatedStaleA).toBe(false)
    expect(resStaleA.getSetCookies()).toHaveLength(0)
    expect((await runOutsideWebCookieContext(() => store.read()))?.userId).toBe(88)
    const cookieBPair = resSwitchB.getSetCookies()[0]!.split(';')[0]!

    // 3. Logout clears session; a stale late background refresh must NOT resurrect the logged-out session
    const res3 = mockRes()
    await runWithWebCookieContext(mockReq({ cookie: cookieBPair }), res3.res, async () => {
      await store.delete()
    })
    await runOutsideWebCookieContext(() => store.write({ ...credsB, accessToken: 'acc_zombie' }))
    expect(await runOutsideWebCookieContext(() => store.read())).toBeUndefined()

    // 4. R2-F2: ArkmeChatRealtimeRuntime synchronous stop() -> start() must restart a fresh active loop
    const seenAccessTokens: string[] = []
    let currentToken = 'tok_account_A'
    const runtime = new ArkmeChatRealtimeRuntime({
      imBaseUrl: 'https://im.test.local',
      readSession: async () => ({
        accessToken: currentToken,
        refreshToken: 'ref',
        userId: currentToken === 'tok_account_A' ? 1 : 2,
      }),
      fetchImpl: async (_input, init) => {
        const headers = new Headers(init?.headers)
        const auth = headers.get('authorization')?.replace(/^Bearer\s+/i, '') ?? ''
        if (auth) seenAccessTokens.push(auth)
        return await new Promise<Response>((_resolve, reject) => {
          const signal = init?.signal
          if (signal?.aborted) { reject(signal.reason); return }
          signal?.addEventListener('abort', () => reject(signal.reason), { once: true })
        })
      },
    })
    const stopA = runtime.start()
    await new Promise(resolve => setTimeout(resolve, 35))
    expect(seenAccessTokens).toContain('tok_account_A')

    // Switch account and synchronously stop -> start in the same tick!
    currentToken = 'tok_account_B'
    stopA()
    const stopB = runtime.start()
    await new Promise(resolve => setTimeout(resolve, 60))
    expect(seenAccessTokens).toContain('tok_account_B')
    stopB()
  })

  it('rejects unknown paths and untrusted origins with zero runtime allocation and protects online users from anonymous floods (R2-F3)', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'arkme-web-capacity-'))
    tempDirs.push(dir)
    const secret = 'capacity-test-secret'
    const mockFetch: FetchLike = async (input, init) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url
      const headers = new Headers(init?.headers)
      const token = (headers.get('authorization') ?? '').replace(/^Bearer\s+/i, '')
      if (url.includes('/api/public/v1/auth/verify-phone-code-login')) {
        const body = JSON.parse(String(init?.body ?? '{}')) as { phone?: string }
        const userId = body.phone === '13800138011' ? 111 : 222
        return jsonResponse({
          ok: true,
          user_id: userId,
          access_token: `acc_${String(userId)}`,
          refresh_token: `ref_${String(userId)}`,
          rest_days_cancel: 0,
        })
      }
      if (url.includes('/api/v1/auth/get-user-info')) {
        const userId = token === 'acc_111' ? 111 : 222
        return jsonResponse({ user_id: userId, nickname: `U${String(userId)}`, phone: '13800138011', has_phone: true })
      }
      if (url.includes('/api/v1/im/') || url.includes('jotmo-im')) {
        return new Response('', { status: 200, headers: { 'content-type': 'text/event-stream' } })
      }
      return jsonResponse({ items: [], list: [], has_more: false })
    }

    const handle = await startArkmeStandaloneCore({
      environment: 'test',
      stateDirectory: dir,
      webMode: true,
      maxWebSessions: 2,
      allowedOrigins: ['https://app.jiwo.cc'],
      cookieSecret: secret,
      fetchImpl: mockFetch,
    })
    activeHandles.push(handle)

    // 1. Unknown paths, disallowed methods (R3-F3), and untrusted origins allocate ZERO runtimes and ZERO disk session directories
    for (let i = 0; i < 5; i += 1) {
      const notFound = await rawHttpRequest(`${handle.url}nonexistent-probe-${String(i)}`)
      expect(notFound.status).toBe(404)
    }
    const postMedia = await rawHttpRequest(`${handle.url}arkme-self/api/media`, {
      method: 'POST',
      headers: { origin: 'https://app.jiwo.cc' },
    })
    expect(postMedia.status).toBe(405)
    const getAvatar = await rawHttpRequest(`${handle.url}arkme-self/api/self-role-avatar`, {
      method: 'GET',
      headers: { origin: 'https://app.jiwo.cc' },
    })
    expect(getAvatar.status).toBe(405)
    const badOrigin = await rawHttpRequest(`${handle.url}arkme-self/api`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', origin: 'https://evil.example' },
      body: JSON.stringify({ operation: 'auth.status' }),
    })
    expect(badOrigin.status).toBe(403)
    const healthBefore = JSON.parse((await rawHttpRequest(`${handle.url}arkme-standalone/health`)).body.toString('utf8')) as { activeWebSessions: number }
    expect(healthBefore.activeWebSessions).toBe(0)
    expect(existsSync(join(dir, 'sessions'))).toBe(false)

    // HEAD on media read endpoints is allowed (not rejected with 405 by pre-filter, R3-F3)
    const headMedia = await rawHttpRequest(`${handle.url}arkme-self/api/media`, {
      method: 'HEAD',
      headers: { origin: 'https://app.jiwo.cc' },
    })
    expect(headMedia.status).not.toBe(405)
    const headLocal = await rawHttpRequest(`${handle.url}arkme-self/api/files/local`, {
      method: 'HEAD',
      headers: { origin: 'https://app.jiwo.cc' },
    })
    expect(headLocal.status).not.toBe(405)

    // 2. Two authenticated users log in and connect WS (occupying all 2 slots)
    const apiCall = async (jar: CookieJar, operation: string, params: Record<string, unknown> = {}) => {
      const res = await rawHttpRequest(`${handle.url}arkme-self/api`, {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          origin: 'https://app.jiwo.cc',
          ...(jar.header() ? { cookie: jar.header() } : {}),
        },
        body: JSON.stringify({ operation, params }),
      })
      jar.ingest(res.headers['set-cookie'])
      return res
    }
    const jar1 = new CookieJar()
    const jar2 = new CookieJar()
    await apiCall(jar1, 'auth.phone.verify', { phone: '13800138011', code: '123456' })
    await apiCall(jar2, 'auth.phone.verify', { phone: '13800138022', code: '123456' })

    const openWs = (jar: CookieJar) => new Promise<WebSocket>((resolve, reject) => {
      const ws = new WebSocket(`ws://127.0.0.1:${String(handle.port)}/arkme-self/api/events`, {
        headers: { origin: 'https://app.jiwo.cc', cookie: jar.header() },
      })
      ws.once('open', () => resolve(ws))
      ws.once('error', reject)
    })
    const ws1 = await openWs(jar1)
    const ws2 = await openWs(jar2)

    // 3. Anonymous flood must be rejected with 503 web-capacity-exceeded and NEVER disconnect online users or grow disk!
    for (let i = 0; i < 4; i += 1) {
      const flood = await rawHttpRequest(`${handle.url}arkme-self/api`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', origin: 'https://app.jiwo.cc' },
        body: JSON.stringify({ operation: 'auth.status' }),
      })
      expect(flood.status).toBe(503)
      const body = JSON.parse(flood.body.toString('utf8')) as { error?: { code?: string } }
      expect(body.error?.code).toBe('web-capacity-exceeded')
      expect(flood.headers['set-cookie']).toBeUndefined()
    }
    expect(ws1.readyState).toBe(WebSocket.OPEN)
    expect(ws2.readyState).toBe(WebSocket.OPEN)
    expect(readdirSync(join(dir, 'sessions')).length).toBe(2)

    ws1.close()
    ws2.close()
  })

  it('serves ESM standalone-shell entry and immutable compressed standalone-chunks with method/path guards and zero session allocation', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'arkme-web-chunks-'))
    tempDirs.push(dir)
    const assetDirectory = existsSync(join(process.cwd(), 'lib', 'standalone-shell.js'))
      && existsSync(join(process.cwd(), 'lib', 'standalone-chunks'))
      ? undefined
      : createFixtureShellAssets(dir)
    const handle = await startArkmeStandaloneCore({
      environment: 'test',
      stateDirectory: dir,
      webMode: true,
      allowedOrigins: ['https://web.jiwo.cc'],
      cookieSecret: 'chunks-test-secret',
      ...(assetDirectory ? { assetDirectory } : {}),
    })
    activeHandles.push(handle)

    const rootRes = await rawHttpRequest(`${handle.url}`)
    expect(rootRes.status).toBe(200)
    const html = rootRes.body.toString('utf8')
    expect(html).toContain('window.__ARKME_WEB_MODE__=true')
    expect(html).toContain('<script type="module" src="/arkme-standalone/shell.js"></script>')

    const health = JSON.parse((await rawHttpRequest(`${handle.url}arkme-standalone/health`)).body.toString('utf8')) as {
      hasShellJs: boolean
      shellChunkCount: number
      activeWebSessions: number
    }
    expect(health.hasShellJs).toBe(true)
    expect(health.shellChunkCount).toBeGreaterThan(0)
    expect(health.activeWebSessions).toBe(0)

    const shellJs = await rawHttpRequest(`${handle.url}arkme-standalone/shell.js`, {
      headers: { 'accept-encoding': 'br' },
    })
    expect(shellJs.status).toBe(200)
    expect(shellJs.headers['cache-control']).toBe('public, max-age=0, must-revalidate')
    expect(shellJs.headers['content-encoding']).toBe('br')
    const decodedEntry = brotliDecompressSync(shellJs.body).toString('utf8')
    const chunkMatch = decodedEntry.match(/\.\/standalone-chunks\/([A-Za-z0-9._-]+\.js)/)
    expect(chunkMatch?.[1]).toBeTruthy()
    const chunkName = chunkMatch![1]!

    // Chunk GET returns immutable cache headers + Brotli + ETag/304
    const chunkRes = await rawHttpRequest(`${handle.url}arkme-standalone/standalone-chunks/${chunkName}`, {
      headers: { 'accept-encoding': 'br' },
    })
    expect(chunkRes.status).toBe(200)
    expect(chunkRes.headers['cache-control']).toBe('public, max-age=31536000, immutable')
    expect(chunkRes.headers['content-encoding']).toBe('br')
    expect(typeof chunkRes.headers.etag).toBe('string')
    expect(brotliDecompressSync(chunkRes.body).byteLength).toBeGreaterThan(0)

    const chunk304 = await rawHttpRequest(`${handle.url}arkme-standalone/standalone-chunks/${chunkName}`, {
      headers: { 'accept-encoding': 'br', 'if-none-match': String(chunkRes.headers.etag) },
    })
    expect(chunk304.status).toBe(304)

    // Disallowed methods and missing/traversal chunk paths fail cleanly without creating any Web session
    const chunkPost = await rawHttpRequest(`${handle.url}arkme-standalone/standalone-chunks/${chunkName}`, { method: 'POST' })
    expect(chunkPost.status).toBe(405)
    const entryPost = await rawHttpRequest(`${handle.url}arkme-standalone/shell.js`, { method: 'POST' })
    expect(entryPost.status).toBe(405)
    const missingChunk = await rawHttpRequest(`${handle.url}arkme-standalone/standalone-chunks/nonexistent.js`)
    expect(missingChunk.status).toBe(404)
    const traversalChunk = await rawHttpRequest(`${handle.url}arkme-standalone/standalone-chunks/%2e%2e%2fstandalone-core.js`)
    expect(traversalChunk.status).toBe(404)

    const healthAfter = JSON.parse((await rawHttpRequest(`${handle.url}arkme-standalone/health`)).body.toString('utf8')) as {
      activeWebSessions: number
    }
    expect(healthAfter.activeWebSessions).toBe(0)
    expect(existsSync(join(dir, 'sessions'))).toBe(false)
  })

  it('emits modulepreload links for core workspace chunks only in desktop mode while keeping boot theme zero-flash in both modes', async () => {
    expect(resolveDesktopPreloadChunks([
      'cpp-Dmf-DZZl.js',
      'arkme-theme-DQKhCpN1.js',
      'StandaloneAuthenticatedWorkspace-B9WRddwb.js',
      'arkme-shell-slots-B58uDXXp.js',
    ])).toEqual([
      'StandaloneAuthenticatedWorkspace-B9WRddwb.js',
      'arkme-shell-slots-B58uDXXp.js',
      'arkme-theme-DQKhCpN1.js',
    ])

    const dir = mkdtempSync(join(tmpdir(), 'arkme-desktop-preload-'))
    tempDirs.push(dir)
    const stubFetch: FetchLike = async () => new Response(JSON.stringify({ code: 0 }), {
      status: 200,
      headers: { 'content-type': 'application/json' },
    })
    const assetDirectory = existsSync(join(process.cwd(), 'lib', 'standalone-chunks'))
      ? undefined
      : createFixtureShellAssets(dir)
    const desktopHandle = await startArkmeStandaloneCore({
      environment: 'test',
      dshHome: dir,
      stateDirectory: join(dir, 'desktop'),
      webMode: false,
      fetchImpl: stubFetch,
      sessionStore: createMemorySessionStore(),
      pendingSessionStore: createMemorySessionStore(),
      ...(assetDirectory ? { assetDirectory } : {}),
    })
    activeHandles.push(desktopHandle)
    const webHandle = await startArkmeStandaloneCore({
      environment: 'test',
      dshHome: dir,
      stateDirectory: join(dir, 'web'),
      webMode: true,
      cookieSecret: 'test-preload-secret',
      fetchImpl: stubFetch,
      ...(assetDirectory ? { assetDirectory } : {}),
    })
    activeHandles.push(webHandle)

    const desktopHtml = (await rawHttpRequest(desktopHandle.url)).body.toString('utf8')
    const webHtml = (await rawHttpRequest(webHandle.url)).body.toString('utf8')

    expect(desktopHtml).toContain('data-arkme-boot-theme')
    expect(desktopHtml).toContain('var(--dsw-alias-bg-base,#15171b)')
    expect(desktopHtml).toContain('id="arkme-standalone-boot-skeleton"')
    expect(desktopHtml).toContain('arkme-preboot-rail')
    expect(desktopHtml).toContain('arkme-preboot-error-card')
    expect(desktopHtml).not.toContain('arkme-boot-card')
    expect(desktopHtml).toContain('window.__arkmeBootFail')
    expect(desktopHtml).toContain('window.__arkmeBootCleanup')
    expect(desktopHtml).toContain("t.tagName==='SCRIPT'")
    expect(webHtml).toContain('data-arkme-boot-theme')
    expect(webHtml).toContain('id="arkme-standalone-boot-skeleton"')
    expect(webHtml).toContain('arkme-preboot-error-card')
    expect(webHtml).not.toContain('arkme-boot-card')
    expect(webHtml).toContain('window.__arkmeBootFail')
    expect(webHtml).not.toContain('arkme-preboot-rail')
    expect(webHtml).not.toContain('rel="modulepreload"')
    expect(desktopHtml).toContain('rel="modulepreload"')
    expect(desktopHtml).toContain('StandaloneAuthenticatedWorkspace-')
    await desktopHandle.close()
    await webHandle.close()
    await new Promise(resolve => setTimeout(resolve, 50))
  })

  it('builds standalone-core.js without top-level non-builtin static imports so requiredPlugin boots without Harness', async () => {
    const coreBundlePath = join(process.cwd(), 'lib', 'standalone-core.js')
    if (!existsSync(coreBundlePath)) return
    const ts = await import('typescript')
    const source = readFileSync(coreBundlePath, 'utf8')
    const sf = ts.createSourceFile('standalone-core.js', source, ts.ScriptTarget.Latest, false, ts.ScriptKind.JS)
    const staticImports: string[] = []
    for (const stmt of sf.statements) {
      if (ts.isImportDeclaration(stmt) && ts.isStringLiteral(stmt.moduleSpecifier)) {
        staticImports.push(stmt.moduleSpecifier.text)
      }
    }
    expect(staticImports.length).toBeGreaterThan(0)
    expect(staticImports.filter(specifier => !specifier.startsWith('node:'))).toEqual([])
    expect(staticImports).not.toContain('@deepseek-ai/cordis')
    expect(staticImports).not.toContain('@deepseek-ai/dsh-session')
    expect(staticImports).not.toContain('@deepseek-ai/dsh-tools')
    expect(staticImports).not.toContain('@deepseek-ai/dsh-typert-protocol')
    expect(staticImports).not.toContain('@sentry/node')
    expect(staticImports).not.toContain('ali-oss')
    expect(staticImports).not.toContain('sharp')
    expect(staticImports).not.toContain('ws')
    expect(staticImports).not.toContain('semver')
    // Bundled @deepseek-ai/dsh-session/surface validators must be inlined into standalone-core.js (Codex Finding #3)
    expect(source).toContain('validateSurfaceMetadata')
    expect(source).toContain('validateSessionEventData')
  })

  it('inspects PNG/JPEG/EXIF dimensions without sharp and accepts harnessNodeModules via engine-target control route (Codex Finding #3)', async () => {
    const { inspectImageBytes, getHarnessNodeModulesPath, setHarnessNodeModulesPath } = await import('../src/services/sharp-loader.js')
    const { validateSessionEventData, validateSurfaceMetadata } = await import('@deepseek-ai/dsh-session/surface')

    // Valid 1x1 PNG (IHDR + IDAT + IEND)
    const png = Buffer.from(
      'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==',
      'base64',
    )
    expect(inspectImageBytes(png)).toEqual({
      format: 'png',
      width: 1,
      height: 1,
      orientedWidth: 1,
      orientedHeight: 1,
    })
    expect(inspectImageBytes(Buffer.from('not-an-image'))).toBeUndefined()

    // Surface validators are pure JS and validate a canonical user/message event
    const event = {
      seq: 1,
      time: 1_700_000_000_000,
      type: 'user/message',
      surfaceOp: 'append',
      data: { role: 'user', content: [{ type: 'text', text: 'hello' }] },
    }
    expect(() => { validateSurfaceMetadata(event as never) }).not.toThrow()
    expect(() => { validateSessionEventData(event as never, 'cloud session event') }).not.toThrow()

    // Control route /_arkme-core/engine-target updates harnessNodeModules dynamically without restarting standalone-core
    const fixtureRoot = mkdtempSync(join(tmpdir(), 'arkme-core-hm-'))
    const handle = await startArkmeStandaloneCore({
      environment: 'prod',
      port: 0,
      dshHome: join(fixtureRoot, 'dsh'),
      stateDirectory: join(fixtureRoot, 'state'),
      sessionStore: createMemorySessionStore(),
      pendingSessionStore: createMemorySessionStore(),
      assetDirectory: createFixtureShellAssets(fixtureRoot),
      webMode: false,
      fetchImpl: async () => new Response(JSON.stringify({ code: 0 }), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      }),
    })
    activeHandles.push(handle)
    const prevPath = getHarnessNodeModulesPath()
    try {
      const targetModules = '/tmp/fake-release/harness/node_modules'
      const res = await fetch(`${handle.url}_arkme-core/engine-target`, {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          'x-arkme-core-control-token': handle.controlToken,
        },
        body: JSON.stringify({ origin: null, harnessNodeModules: targetModules }),
      })
      expect(res.status).toBe(200)
      expect(getHarnessNodeModulesPath()).toBe(targetModules)
    } finally {
      setHarnessNodeModulesPath(prevPath)
      await handle.close()
    }
  })
})
