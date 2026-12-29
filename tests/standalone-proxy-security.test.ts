import { afterEach, describe, expect, it, vi } from 'vitest'
import { createServer, type IncomingMessage, type Server } from 'node:http'
import { createConnection } from 'node:net'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { networkInterfaces, tmpdir } from 'node:os'
import { join } from 'node:path'
import { WebSocket, WebSocketServer } from 'ws'
import type { ArkmeSessionCredentials, ArkmeSessionStore } from '../src/keychain-store.js'
import { ArkmeDesktopMiniAppRuntime } from '../src/miniapps/desktop-runtime.js'
import { MINIAPP_PLACEHOLDER_ICON_PNG_BASE64 } from '../src/miniapps/template.js'
import {
  evaluateDesktopProxyRequestTrust,
  proxyHttpRequest,
  startArkmeStandaloneCore,
  type StandaloneCoreHandle,
} from '../src/standalone-core.js'

function createMemorySessionStore(initial?: ArkmeSessionCredentials): ArkmeSessionStore {
  let stored: ArkmeSessionCredentials | undefined = initial ? { ...initial } : undefined
  return {
    async read() { return stored },
    async write(creds) { stored = { ...creds } },
    async delete() { stored = undefined },
  }
}

function makeFakeReq(input: {
  remoteAddress?: string
  headers?: Record<string, string | string[] | undefined>
  rawHeaders?: string[]
}): IncomingMessage {
  return {
    socket: { remoteAddress: input.remoteAddress ?? '127.0.0.1' },
    headers: input.headers ?? {},
    rawHeaders: input.rawHeaders,
  } as unknown as IncomingMessage
}

async function rawHttpExchange(port: number, payload: string, host = '127.0.0.1'): Promise<string> {
  return await new Promise((resolve, reject) => {
    const socket = createConnection({ host, port })
    let response = ''
    socket.once('error', reject)
    socket.once('connect', () => {
      socket.write(payload)
    })
    socket.on('data', chunk => {
      response += chunk.toString('utf8')
    })
    socket.once('end', () => { resolve(response) })
    socket.once('close', () => { resolve(response) })
  })
}

async function attemptWs(url: string, headers: Record<string, string>): Promise<{ opened: boolean; errorMessage: string; message?: string }> {
  return await new Promise(resolve => {
    const ws = new WebSocket(url, { headers })
    let settled = false
    const done = (result: { opened: boolean; errorMessage: string; message?: string }) => {
      if (settled) return
      settled = true
      resolve(result)
    }
    ws.once('open', () => {
      ws.once('message', data => {
        const msg = data.toString('utf8')
        ws.close()
        done({ opened: true, errorMessage: '', message: msg })
      })
      ws.send('ping-from-client')
    })
    ws.once('unexpected-response', (_req, res) => {
      res.resume()
      done({ opened: false, errorMessage: `HTTP ${String(res.statusCode ?? 0)}` })
    })
    ws.once('error', error => {
      done({ opened: false, errorMessage: error.message })
    })
  })
}

describe('Desktop standalone-core proxy trust policy', () => {
  it('enforces loopback, strict Host allowlist, Sec-Fetch-Site, Origin, Referer, and duplicate-header checks', () => {
    const base = { expectedPort: 4173, allowNonLoopback: false }

    // Legitimate desktop requests
    expect(evaluateDesktopProxyRequestTrust(makeFakeReq({
      remoteAddress: '127.0.0.1',
      headers: { host: '127.0.0.1:4173', origin: 'http://127.0.0.1:4173', 'sec-fetch-site': 'same-origin' },
    }), base)).toEqual({ ok: true })
    expect(evaluateDesktopProxyRequestTrust(makeFakeReq({
      remoteAddress: '::ffff:127.0.0.1',
      headers: { host: 'localhost:4173', origin: 'http://localhost:4173', 'sec-fetch-site': 'same-origin' },
    }), base)).toEqual({ ok: true })
    expect(evaluateDesktopProxyRequestTrust(makeFakeReq({
      remoteAddress: '::1',
      headers: { host: '127.0.0.1:4173', origin: 'http://127.0.0.1:4173', 'sec-fetch-site': 'same-origin' },
    }), base)).toEqual({ ok: true })
    // Keep HTTP Host/Origin loopback contract aligned with isOriginTrusted (127.0.0.1 / localhost only).
    expect(evaluateDesktopProxyRequestTrust(makeFakeReq({
      remoteAddress: '::1',
      headers: { host: '[::1]:4173', origin: 'http://[::1]:4173', 'sec-fetch-site': 'same-origin' },
    }), base)).toMatchObject({ ok: false, code: 'host-rejected' })
    expect(evaluateDesktopProxyRequestTrust(makeFakeReq({
      headers: { host: '127.0.0.1:4173', 'sec-fetch-site': 'none' },
    }), base)).toEqual({ ok: true })
    expect(evaluateDesktopProxyRequestTrust(makeFakeReq({
      headers: { host: '127.0.0.1:4173' },
    }), base)).toEqual({ ok: true })
    expect(evaluateDesktopProxyRequestTrust(makeFakeReq({
      headers: { host: '127.0.0.1:4173', referer: 'http://127.0.0.1:4173/index.html' },
    }), base)).toEqual({ ok: true })
    expect(evaluateDesktopProxyRequestTrust(makeFakeReq({
      headers: { host: '127.0.0.1' },
    }), { expectedPort: 80, allowNonLoopback: false })).toEqual({ ok: true })

    // Non-loopback remote socket
    expect(evaluateDesktopProxyRequestTrust(makeFakeReq({
      remoteAddress: '192.168.1.25',
      headers: { host: '127.0.0.1:4173', origin: 'http://127.0.0.1:4173' },
    }), base)).toMatchObject({ ok: false, code: 'loopback-required' })

    // DNS Rebinding & malformed Host
    for (const badHost of [
      undefined,
      '',
      'attacker.example:4173',
      '127.0.0.1:9999',
      '127.0.0.1:4173@evil.example',
      '127.0.0.1:4173/path',
      ' 127.0.0.1:4173',
      '127.0.0.1:4173,evil.example',
      'localhost.:4173',
      '127.0.0.1:04173',
    ]) {
      expect(evaluateDesktopProxyRequestTrust(makeFakeReq({
        headers: { ...(badHost === undefined ? {} : { host: badHost }) },
      }), base)).toMatchObject({ ok: false, code: 'host-rejected' })
    }
    expect(evaluateDesktopProxyRequestTrust(makeFakeReq({
      headers: { host: '127.0.0.1:4173' },
    }), { expectedPort: 0, allowNonLoopback: false })).toMatchObject({ ok: false, code: 'host-rejected' })

    // Duplicate sensitive headers in rawHeaders
    expect(evaluateDesktopProxyRequestTrust(makeFakeReq({
      headers: { host: '127.0.0.1:4173' },
      rawHeaders: ['Host', '127.0.0.1:4173', 'Host', 'evil.example'],
    }), base)).toMatchObject({ ok: false, code: 'origin-rejected' })
    expect(evaluateDesktopProxyRequestTrust(makeFakeReq({
      headers: { host: '127.0.0.1:4173', referer: 'http://127.0.0.1:4173/' },
      rawHeaders: ['Referer', 'http://127.0.0.1:4173/', 'Referer', 'https://evil.example/'],
    }), base)).toMatchObject({ ok: false, code: 'origin-rejected' })

    // Sec-Fetch-Site rejections
    for (const site of ['cross-site', 'same-site', 'same-origin, cross-site']) {
      expect(evaluateDesktopProxyRequestTrust(makeFakeReq({
        headers: { host: '127.0.0.1:4173', 'sec-fetch-site': site },
      }), base)).toMatchObject({ ok: false, code: 'origin-rejected' })
    }
    expect(evaluateDesktopProxyRequestTrust(makeFakeReq({
      headers: { host: '127.0.0.1:4173', origin: 'http://127.0.0.1:5173', 'sec-fetch-site': 'same-site' },
    }), { ...base, allowedOrigins: ['http://127.0.0.1:5173'] })).toMatchObject({ ok: false, code: 'origin-rejected' })

    // Origin rejections & cross-loopback hostname mismatch
    expect(evaluateDesktopProxyRequestTrust(makeFakeReq({
      headers: { host: '127.0.0.1:4173', origin: 'null' },
    }), base)).toMatchObject({ ok: false, code: 'origin-invalid' })
    expect(evaluateDesktopProxyRequestTrust(makeFakeReq({
      headers: { host: '127.0.0.1:4173', origin: '' },
    }), base)).toMatchObject({ ok: false, code: 'origin-invalid' })
    expect(evaluateDesktopProxyRequestTrust(makeFakeReq({
      headers: { host: '127.0.0.1:4173', origin: 'https://127.0.0.1:4173' },
    }), base)).toMatchObject({ ok: false, code: 'origin-rejected' })
    expect(evaluateDesktopProxyRequestTrust(makeFakeReq({
      headers: { host: '127.0.0.1:4173', origin: 'http://localhost:4173' },
    }), base)).toMatchObject({ ok: false, code: 'origin-rejected' })
    expect(evaluateDesktopProxyRequestTrust(makeFakeReq({
      headers: { host: '127.0.0.1:4173', origin: 'https://evil.example' },
    }), base)).toMatchObject({ ok: false, code: 'origin-rejected' })

    // Upgrade requires Origin
    expect(evaluateDesktopProxyRequestTrust(makeFakeReq({
      headers: { host: '127.0.0.1:4173' },
    }), { ...base, requireOrigin: true })).toMatchObject({ ok: false, code: 'origin-required' })

    // Referer checks when Origin is absent on HTTP
    expect(evaluateDesktopProxyRequestTrust(makeFakeReq({
      headers: { host: '127.0.0.1:4173', referer: 'https://evil.example/attack' },
    }), base)).toMatchObject({ ok: false, code: 'origin-rejected' })
    expect(evaluateDesktopProxyRequestTrust(makeFakeReq({
      headers: { host: '127.0.0.1:4173', referer: 'not-a-valid-url' },
    }), base)).toMatchObject({ ok: false, code: 'origin-rejected' })
    expect(evaluateDesktopProxyRequestTrust(makeFakeReq({
      headers: { host: '127.0.0.1:4173', referer: 'https://127.0.0.1:4173/' },
    }), base)).toMatchObject({ ok: false, code: 'origin-rejected' })
  })

  it('preserves explicit allowNonLoopback and allowedOrigins semantics while blocking untrusted Hosts', () => {
    const withAllowlist = {
      expectedPort: 4173,
      allowNonLoopback: true,
      allowedOrigins: ['https://app.jiwo.cc'],
      boundHost: '0.0.0.0',
    }
    expect(evaluateDesktopProxyRequestTrust(makeFakeReq({
      remoteAddress: '10.0.0.8',
      headers: {
        host: 'app.jiwo.cc',
        origin: 'https://app.jiwo.cc',
        'sec-fetch-site': 'cross-site',
      },
    }), withAllowlist)).toEqual({ ok: true })
    expect(evaluateDesktopProxyRequestTrust(makeFakeReq({
      remoteAddress: '10.0.0.8',
      headers: {
        host: 'app.jiwo.cc:443',
        origin: 'https://app.jiwo.cc',
        'sec-fetch-site': 'cross-site',
      },
    }), withAllowlist)).toEqual({ ok: true })
    expect(evaluateDesktopProxyRequestTrust(makeFakeReq({
      remoteAddress: '10.0.0.8',
      headers: {
        host: 'app.jiwo.cc:80',
        origin: 'https://app.jiwo.cc',
        'sec-fetch-site': 'cross-site',
      },
    }), withAllowlist)).toMatchObject({ ok: false, code: 'host-rejected' })
    expect(evaluateDesktopProxyRequestTrust(makeFakeReq({
      remoteAddress: '10.0.0.8',
      headers: { host: 'app.jiwo.cc', origin: 'https://app.jiwo.cc:8443' },
    }), {
      expectedPort: 4173,
      allowNonLoopback: true,
      allowedOrigins: ['https://app.jiwo.cc:8443'],
      boundHost: '0.0.0.0',
    })).toMatchObject({ ok: false, code: 'host-rejected' })
    expect(evaluateDesktopProxyRequestTrust(makeFakeReq({
      remoteAddress: '10.0.0.8',
      headers: { host: 'app.jiwo.cc:8443', origin: 'https://app.jiwo.cc:8443' },
    }), {
      expectedPort: 4173,
      allowNonLoopback: true,
      allowedOrigins: ['https://app.jiwo.cc:8443'],
      boundHost: '0.0.0.0',
    })).toEqual({ ok: true })
    expect(evaluateDesktopProxyRequestTrust(makeFakeReq({
      remoteAddress: '10.0.0.8',
      headers: { host: '127.0.0.1:4173', origin: 'http://127.0.0.1:4173', 'sec-fetch-site': 'same-origin' },
    }), withAllowlist)).toEqual({ ok: true })
    expect(evaluateDesktopProxyRequestTrust(makeFakeReq({
      remoteAddress: '10.0.0.8',
      headers: { host: 'evil.example:4173', origin: 'https://evil.example' },
    }), withAllowlist)).toMatchObject({ ok: false, code: 'host-rejected' })
    expect(evaluateDesktopProxyRequestTrust(makeFakeReq({
      remoteAddress: '10.0.0.8',
      headers: { host: 'app.jiwo.cc', origin: 'https://evil.example', 'sec-fetch-site': 'cross-site' },
    }), withAllowlist)).toMatchObject({ ok: false, code: 'origin-rejected' })
    expect(evaluateDesktopProxyRequestTrust(makeFakeReq({
      remoteAddress: '10.0.0.8',
      headers: { host: 'app.jiwo.cc', 'sec-fetch-site': 'cross-site' },
    }), withAllowlist)).toMatchObject({ ok: false, code: 'origin-rejected' })

    // Explicit same-site cross-subdomain / cross-port origins under allowNonLoopback + allowedOrigins
    const withSubdomainAllowlist = {
      expectedPort: 4173,
      allowNonLoopback: true,
      allowedOrigins: ['https://app.jiwo.cc', 'https://web.jiwo.cc'],
      boundHost: '0.0.0.0',
    }
    expect(evaluateDesktopProxyRequestTrust(makeFakeReq({
      remoteAddress: '10.0.0.8',
      headers: { host: 'app.jiwo.cc', origin: 'https://web.jiwo.cc', 'sec-fetch-site': 'same-site' },
    }), withSubdomainAllowlist)).toEqual({ ok: true })
    expect(evaluateDesktopProxyRequestTrust(makeFakeReq({
      remoteAddress: '10.0.0.8',
      headers: { host: 'app.jiwo.cc', origin: 'https://web.jiwo.cc', 'sec-fetch-site': 'same-site' },
    }), { ...withSubdomainAllowlist, requireOrigin: true })).toEqual({ ok: true })
    expect(evaluateDesktopProxyRequestTrust(makeFakeReq({
      remoteAddress: '10.0.0.8',
      headers: { host: 'app.jiwo.cc', origin: 'https://untrusted.jiwo.cc', 'sec-fetch-site': 'same-site' },
    }), withSubdomainAllowlist)).toMatchObject({ ok: false, code: 'origin-rejected' })
    expect(evaluateDesktopProxyRequestTrust(makeFakeReq({
      remoteAddress: '10.0.0.8',
      headers: { host: 'app.jiwo.cc', 'sec-fetch-site': 'same-site' },
    }), withSubdomainAllowlist)).toMatchObject({ ok: false, code: 'origin-rejected' })

    const withLocalDevPortAllowlist = {
      expectedPort: 4173,
      allowNonLoopback: true,
      allowedOrigins: ['http://127.0.0.1:5173'],
      boundHost: '127.0.0.1',
    }
    expect(evaluateDesktopProxyRequestTrust(makeFakeReq({
      remoteAddress: '127.0.0.1',
      headers: { host: '127.0.0.1:4173', origin: 'http://127.0.0.1:5173', 'sec-fetch-site': 'same-site' },
    }), withLocalDevPortAllowlist)).toEqual({ ok: true })
    expect(evaluateDesktopProxyRequestTrust(makeFakeReq({
      remoteAddress: '127.0.0.1',
      headers: { host: '127.0.0.1:4173', origin: 'http://127.0.0.1:5173', 'sec-fetch-site': 'same-site' },
    }), { ...withLocalDevPortAllowlist, requireOrigin: true })).toEqual({ ok: true })
    expect(evaluateDesktopProxyRequestTrust(makeFakeReq({
      remoteAddress: '127.0.0.1',
      headers: { host: '127.0.0.1:4173', origin: 'http://127.0.0.1:3000', 'sec-fetch-site': 'same-site' },
    }), withLocalDevPortAllowlist)).toMatchObject({ ok: false, code: 'origin-rejected' })
    expect(evaluateDesktopProxyRequestTrust(makeFakeReq({
      remoteAddress: '127.0.0.1',
      headers: { host: '127.0.0.1:4173', 'sec-fetch-site': 'same-site' },
    }), withLocalDevPortAllowlist)).toMatchObject({ ok: false, code: 'origin-rejected' })

    // Explicit non-wildcard boundHost must remain trusted as server target Host even when
    // allowedOrigins only lists caller origins (static or dynamic port), while wrong ports / rebinding stay rejected.
    const lanBoundWithCallerOnlyAllowlist = {
      expectedPort: 4173,
      allowNonLoopback: true,
      allowedOrigins: ['http://192.168.1.5:3000'],
      boundHost: '192.168.1.5',
    }
    expect(evaluateDesktopProxyRequestTrust(makeFakeReq({
      remoteAddress: '192.168.1.20',
      headers: { host: '192.168.1.5:4173', origin: 'http://192.168.1.5:3000', 'sec-fetch-site': 'same-site' },
    }), lanBoundWithCallerOnlyAllowlist)).toEqual({ ok: true })
    expect(evaluateDesktopProxyRequestTrust(makeFakeReq({
      remoteAddress: '192.168.1.20',
      headers: { host: '192.168.1.5:4173', origin: 'http://192.168.1.5:3000', 'sec-fetch-site': 'same-site' },
    }), { ...lanBoundWithCallerOnlyAllowlist, requireOrigin: true })).toEqual({ ok: true })
    expect(evaluateDesktopProxyRequestTrust(makeFakeReq({
      remoteAddress: '192.168.1.20',
      headers: { host: '192.168.1.5:54321', origin: 'http://192.168.1.5:3000', 'sec-fetch-site': 'same-site' },
    }), { ...lanBoundWithCallerOnlyAllowlist, expectedPort: 54321 })).toEqual({ ok: true })
    expect(evaluateDesktopProxyRequestTrust(makeFakeReq({
      remoteAddress: '192.168.1.20',
      headers: { host: '192.168.1.5:54321', origin: 'http://192.168.1.5:3000', 'sec-fetch-site': 'same-site' },
    }), { ...lanBoundWithCallerOnlyAllowlist, expectedPort: 54321, requireOrigin: true })).toEqual({ ok: true })
    expect(evaluateDesktopProxyRequestTrust(makeFakeReq({
      remoteAddress: '192.168.1.20',
      headers: { host: '192.168.1.5:9999', origin: 'http://192.168.1.5:3000', 'sec-fetch-site': 'same-site' },
    }), lanBoundWithCallerOnlyAllowlist)).toMatchObject({ ok: false, code: 'host-rejected' })
    expect(evaluateDesktopProxyRequestTrust(makeFakeReq({
      remoteAddress: '192.168.1.20',
      headers: { host: 'evil.example:4173', origin: 'http://192.168.1.5:3000', 'sec-fetch-site': 'cross-site' },
    }), lanBoundWithCallerOnlyAllowlist)).toMatchObject({ ok: false, code: 'host-rejected' })
    expect(evaluateDesktopProxyRequestTrust(makeFakeReq({
      remoteAddress: '192.168.1.20',
      headers: { host: '192.168.1.5:4173', origin: 'http://192.168.1.5:8888', 'sec-fetch-site': 'same-site' },
    }), lanBoundWithCallerOnlyAllowlist)).toMatchObject({ ok: false, code: 'origin-rejected' })
    expect(evaluateDesktopProxyRequestTrust(makeFakeReq({
      remoteAddress: '192.168.1.20',
      headers: { host: '192.168.1.5:4173', origin: 'http://192.168.1.5:8888' },
    }), lanBoundWithCallerOnlyAllowlist)).toMatchObject({ ok: false, code: 'origin-rejected' })
    expect(evaluateDesktopProxyRequestTrust(makeFakeReq({
      remoteAddress: '192.168.1.20',
      headers: { host: '192.168.1.5:4173' },
    }), { ...lanBoundWithCallerOnlyAllowlist, requireOrigin: true })).toMatchObject({ ok: false, code: 'origin-required' })

    const lanBound = {
      expectedPort: 4173,
      allowNonLoopback: true,
      boundHost: '192.168.1.5',
    }
    expect(evaluateDesktopProxyRequestTrust(makeFakeReq({
      remoteAddress: '192.168.1.20',
      headers: { host: '192.168.1.5:4173', origin: 'http://192.168.1.5:4173', 'sec-fetch-site': 'same-origin' },
    }), lanBound)).toEqual({ ok: true })
    expect(evaluateDesktopProxyRequestTrust(makeFakeReq({
      remoteAddress: '192.168.1.20',
      headers: { host: '192.168.1.5:9999', origin: 'http://192.168.1.5:9999', 'sec-fetch-site': 'same-origin' },
    }), lanBound)).toMatchObject({ ok: false, code: 'host-rejected' })
    expect(evaluateDesktopProxyRequestTrust(makeFakeReq({
      remoteAddress: '192.168.1.20',
      headers: { host: '192.168.1.5:4173', origin: 'http://192.168.1.5:3000', 'sec-fetch-site': 'same-site' },
    }), lanBound)).toMatchObject({ ok: false, code: 'origin-rejected' })
    expect(evaluateDesktopProxyRequestTrust(makeFakeReq({
      remoteAddress: '192.168.1.20',
      headers: { host: 'evil.example:4173', origin: 'http://evil.example:4173' },
    }), lanBound)).toMatchObject({ ok: false, code: 'host-rejected' })

    const wildcardLan = {
      expectedPort: 4173,
      allowNonLoopback: true,
      boundHost: '0.0.0.0',
    }
    expect(evaluateDesktopProxyRequestTrust(makeFakeReq({
      remoteAddress: '192.168.1.20',
      headers: { host: '192.168.1.5:4173', origin: 'http://192.168.1.5:4173', 'sec-fetch-site': 'same-origin' },
    }), wildcardLan)).toEqual({ ok: true })
    expect(evaluateDesktopProxyRequestTrust(makeFakeReq({
      remoteAddress: '192.168.1.20',
      headers: { host: '192.168.1.5:4173', origin: 'https://evil.example', 'sec-fetch-site': 'cross-site' },
    }), wildcardLan)).toMatchObject({ ok: false, code: 'origin-rejected' })
    expect(evaluateDesktopProxyRequestTrust(makeFakeReq({
      remoteAddress: '192.168.1.20',
      headers: { host: '192.168.1.5:4173' },
    }), { ...wildcardLan, requireOrigin: true })).toMatchObject({ ok: false, code: 'origin-required' })
  })
})

describe('Desktop standalone-core HTTP/WS fallback proxy enforcement', () => {
  let tmpDir: string | undefined
  let core: StandaloneCoreHandle | undefined
  let mockDshServer: Server | undefined
  let mockWss: WebSocketServer | undefined

  afterEach(async () => {
    if (core) {
      await core.close()
      core = undefined
    }
    if (mockWss) {
      for (const client of mockWss.clients) client.terminate()
      mockWss.close()
      mockWss = undefined
    }
    if (mockDshServer) {
      mockDshServer.closeAllConnections?.()
      await new Promise<void>(resolve => { mockDshServer!.close(() => { resolve() }) })
      mockDshServer = undefined
    }
    if (tmpDir) {
      rmSync(tmpDir, { recursive: true, force: true })
      tmpDir = undefined
    }
  })

  it('blocks cross-site HTTP, DNS Rebinding, duplicate Host, and CSWSH upgrades while preserving legitimate desktop traffic and frame headers', async () => {
    tmpDir = mkdtempSync(join(tmpdir(), 'arkme-standalone-sec-p0-'))
    const dshHttpHits: Array<{ url: string; method: string; cookie?: string; origin?: string; referer?: string }> = []
    const dshUpgradeHits: Array<{ url: string; cookie?: string; origin?: string }> = []

    mockDshServer = createServer(async (req, res) => {
      dshHttpHits.push({
        url: req.url ?? '',
        method: req.method ?? '',
        ...(typeof req.headers.cookie === 'string' ? { cookie: req.headers.cookie } : {}),
        ...(typeof req.headers.origin === 'string' ? { origin: req.headers.origin } : {}),
        ...(typeof req.headers.referer === 'string' ? { referer: req.headers.referer } : {}),
      })
      if (req.url?.startsWith('/arkme-self/harness-frame')) {
        const mode = new URL(req.url, 'http://127.0.0.1').searchParams.get('csp')
        const headers: Record<string, string> = {
          'Content-Type': 'text/html; charset=utf-8',
          'X-Frame-Options': 'DENY',
        }
        if (mode === 'default') headers['Content-Security-Policy'] = "default-src 'self'"
        if (mode === 'none') headers['Content-Security-Policy'] = "default-src 'self'; frame-ancestors 'none'"
        res.writeHead(200, headers)
        res.end('<html><body>EMBED_OK</body></html>')
        return
      }
      if (req.url === '/dsh-page') {
        res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8', 'X-Frame-Options': 'DENY' })
        res.end('<html><body>DSH_PAGE</body></html>')
        return
      }
      if (req.url === '/api/dsh-action' && req.method === 'POST') {
        res.writeHead(200, { 'Content-Type': 'application/json' })
        res.end(JSON.stringify({ ok: true, reached: true }))
        return
      }
      if (req.url === '/arkme-self/api' && req.method === 'POST') {
        res.writeHead(200, { 'Content-Type': 'application/json' })
        res.end(JSON.stringify({ ok: true, value: { proxied: true } }))
        return
      }
      res.writeHead(404).end('not found')
    })
    mockWss = new WebSocketServer({ noServer: true })
    mockDshServer.on('upgrade', (req, socket, head) => {
      dshUpgradeHits.push({
        url: req.url ?? '',
        ...(typeof req.headers.cookie === 'string' ? { cookie: req.headers.cookie } : {}),
        ...(typeof req.headers.origin === 'string' ? { origin: req.headers.origin } : {}),
      })
      mockWss!.handleUpgrade(req, socket, head, ws => {
        ws.on('message', () => {
          ws.send(JSON.stringify({ ok: true, cookie: req.headers.cookie ?? '' }))
        })
      })
    })
    await new Promise<void>(resolve => { mockDshServer!.listen(0, '127.0.0.1', () => { resolve() }) })
    const dshPort = (mockDshServer.address() as { port: number }).port
    const dshOrigin = `http://127.0.0.1:${String(dshPort)}`

    core = await startArkmeStandaloneCore({
      environment: 'test',
      dshHome: tmpDir,
      stateDirectory: join(tmpDir, 'state'),
      sessionStore: createMemorySessionStore(),
      pendingSessionStore: createMemorySessionStore(),
    })
    const baseUrl = core.url.replace(/\/+$/, '')
    const localhostOrigin = `http://localhost:${String(core.port)}`

    // 0. While DSH is disconnected, embed path still returns 503 dsh-engine-not-ready.
    const beforeAttach = await fetch(`${baseUrl}/arkme-self/harness-frame?arkme-harness-embed=1`)
    expect(beforeAttach.status).toBe(503)
    expect(await beforeAttach.json()).toMatchObject({ error: { code: 'dsh-engine-not-ready' } })

    core.setDshEngineTarget({ origin: dshOrigin, cookieHeader: 'dsh_session=secret-cookie' })

    // 1. Untrusted fallback HTTP requests must be rejected before reaching DSH.
    const crossOriginHttp = await fetch(`${baseUrl}/api/dsh-action`, {
      method: 'POST',
      headers: { 'content-type': 'text/plain', origin: 'https://evil.example', 'sec-fetch-site': 'cross-site' },
      body: 'attack',
    })
    expect(crossOriginHttp.status).toBe(403)
    expect(crossOriginHttp.headers.get('cache-control')).toBe('no-store')
    expect(await crossOriginHttp.json()).toMatchObject({ ok: false, error: { code: 'origin-rejected' } })

    const rebindingHttp = await rawHttpExchange(
      core.port,
      `GET /dsh-page HTTP/1.1\r\nHost: attacker.example:${String(core.port)}\r\nConnection: close\r\n\r\n`,
    )
    expect(rebindingHttp).toMatch(/^HTTP\/1\.1 403 /)
    expect(rebindingHttp).toContain('host-rejected')

    const duplicateHostHttp = await rawHttpExchange(
      core.port,
      `GET /dsh-page HTTP/1.1\r\nHost: 127.0.0.1:${String(core.port)}\r\nHost: evil.example\r\nConnection: close\r\n\r\n`,
    )
    expect(duplicateHostHttp).toMatch(/^HTTP\/1\.1 403 /)

    for (const site of ['cross-site', 'same-site'] as const) {
      const fetchSiteRejected = await fetch(`${baseUrl}/dsh-page`, {
        headers: { 'sec-fetch-site': site },
      })
      expect(fetchSiteRejected.status).toBe(403)
      expect(await fetchSiteRejected.json()).toMatchObject({ ok: false, error: { code: 'origin-rejected' } })
    }

    const nullOriginHttp = await fetch(`${baseUrl}/api/dsh-action`, {
      method: 'POST',
      headers: { origin: 'null' },
    })
    expect(nullOriginHttp.status).toBe(403)
    expect(await nullOriginHttp.json()).toMatchObject({ ok: false, error: { code: 'origin-invalid' } })

    const badRefererHttp = await fetch(`${baseUrl}/dsh-page`, {
      headers: { referer: 'https://evil.example/landing' },
    })
    expect(badRefererHttp.status).toBe(403)
    expect(await badRefererHttp.json()).toMatchObject({ ok: false, error: { code: 'origin-rejected' } })

    const absoluteFormSsrf = await rawHttpExchange(
      core.port,
      `GET http://127.0.0.1:${String(dshPort)}/steal HTTP/1.1\r\nHost: 127.0.0.1:${String(core.port)}\r\nConnection: close\r\n\r\n`,
    )
    expect(absoluteFormSsrf).toMatch(/^HTTP\/1\.1 400 /)
    expect(absoluteFormSsrf).toContain('invalid-proxy-url')

    const absoluteFormUpgrade = await rawHttpExchange(
      core.port,
      `GET http://127.0.0.1:${String(dshPort)}/steal-ws HTTP/1.1\r\nHost: 127.0.0.1:${String(core.port)}\r\nOrigin: ${baseUrl}\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Key: dGhlIHNhbXBsZSBub25jZQ==\r\nSec-WebSocket-Version: 13\r\n\r\n`,
    )
    expect(absoluteFormUpgrade).toMatch(/^HTTP\/1\.1 400 /)

    // 2. Untrusted /arkme-self/api DSH forwarding requests must also be rejected before reaching DSH.
    const apiRebind = await rawHttpExchange(
      core.port,
      `POST /arkme-self/api HTTP/1.1\r\nHost: evil.example:${String(core.port)}\r\nContent-Type: application/json\r\nContent-Length: 27\r\nConnection: close\r\n\r\n{"operation":"remote.list"}`,
    )
    expect(apiRebind).toMatch(/^HTTP\/1\.1 403 /)
    expect(apiRebind).toContain('host-rejected')

    const apiCrossSite = await fetch(`${baseUrl}/arkme-self/api`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'sec-fetch-site': 'cross-site' },
      body: JSON.stringify({ operation: 'remote.status' }),
    })
    expect(apiCrossSite.status).toBe(403)
    expect(await apiCrossSite.json()).toMatchObject({ ok: false, error: { code: 'origin-rejected' } })

    const apiBadReferer = await fetch(`${baseUrl}/arkme-self/api`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', referer: 'https://evil.example/' },
      body: JSON.stringify({ operation: 'remote.status' }),
    })
    expect(apiBadReferer.status).toBe(403)

    // 3. Untrusted fallback WebSocket Upgrade requests (CSWSH) must be rejected before reaching DSH.
    const wsUrl = `ws://127.0.0.1:${String(core.port)}/dsh-ws`
    const wsCrossOrigin = await attemptWs(wsUrl, { origin: 'https://evil.example', 'sec-fetch-site': 'cross-site' })
    expect(wsCrossOrigin.opened).toBe(false)
    expect(wsCrossOrigin.errorMessage).toContain('403')

    const wsMissingOrigin = await attemptWs(wsUrl, {})
    expect(wsMissingOrigin.opened).toBe(false)
    expect(wsMissingOrigin.errorMessage).toContain('403')

    const wsCrossLoopback = await attemptWs(wsUrl, { origin: localhostOrigin, 'sec-fetch-site': 'cross-site' })
    expect(wsCrossLoopback.opened).toBe(false)
    expect(wsCrossLoopback.errorMessage).toContain('403')

    const wsRebind = await attemptWs(wsUrl, { host: `evil.example:${String(core.port)}`, origin: `http://evil.example:${String(core.port)}` })
    expect(wsRebind.opened).toBe(false)
    expect(wsRebind.errorMessage).toContain('403')

    const wsSameSite = await attemptWs(wsUrl, { origin: baseUrl, 'sec-fetch-site': 'same-site' })
    expect(wsSameSite.opened).toBe(false)
    expect(wsSameSite.errorMessage).toContain('403')

    expect(dshHttpHits).toHaveLength(0)
    expect(dshUpgradeHits).toHaveLength(0)

    // 4. Legitimate desktop HTTP requests pass, with XFO stripped ONLY on /arkme-self/harness-frame and CSP frame-ancestors enforced.
    const embedRes = await fetch(`${baseUrl}/arkme-self/harness-frame?arkme-harness-embed=1`, {
      headers: { 'sec-fetch-site': 'same-origin' },
    })
    expect(embedRes.status).toBe(200)
    expect(embedRes.headers.get('x-frame-options')).toBeNull()
    expect(embedRes.headers.get('content-security-policy')).toBe("frame-ancestors 'self'")

    const embedDefaultCsp = await fetch(`${baseUrl}/arkme-self/harness-frame?csp=default`, {
      headers: { 'sec-fetch-site': 'none' },
    })
    expect(embedDefaultCsp.status).toBe(200)
    expect(embedDefaultCsp.headers.get('x-frame-options')).toBeNull()
    expect(embedDefaultCsp.headers.get('content-security-policy')).toContain("default-src 'self'")
    expect(embedDefaultCsp.headers.get('content-security-policy')).toContain("frame-ancestors 'self'")

    const embedStrictCsp = await fetch(`${baseUrl}/arkme-self/harness-frame?csp=none`)
    expect(embedStrictCsp.status).toBe(200)
    expect(embedStrictCsp.headers.get('x-frame-options')).toBeNull()
    expect(embedStrictCsp.headers.get('content-security-policy')).toBe("default-src 'self'; frame-ancestors 'none'")

    const normalizedEmbedRes = await rawHttpExchange(
      core.port,
      `GET /arkme-self/./harness-frame HTTP/1.1\r\nHost: 127.0.0.1:${String(core.port)}\r\nConnection: close\r\n\r\n`,
    )
    expect(normalizedEmbedRes).toMatch(/^HTTP\/1\.1 200 /)
    expect(normalizedEmbedRes.toLowerCase()).not.toContain('x-frame-options:')
    expect(normalizedEmbedRes.toLowerCase()).toContain("frame-ancestors 'self'")

    const dshPageRes = await fetch(`${baseUrl}/dsh-page`)
    expect(dshPageRes.status).toBe(200)
    expect(dshPageRes.headers.get('x-frame-options')).toBe('DENY')

    const sameOriginPost = await fetch(`${baseUrl}/api/dsh-action`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', origin: baseUrl, 'sec-fetch-site': 'same-origin' },
      body: '{}',
    })
    expect(sameOriginPost.status).toBe(200)

    const noOriginPost = await fetch(`${baseUrl}/api/dsh-action`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: '{}',
    })
    expect(noOriginPost.status).toBe(200)

    const apiSameOrigin = await fetch(`${baseUrl}/arkme-self/api`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', origin: baseUrl, 'sec-fetch-site': 'same-origin' },
      body: JSON.stringify({ operation: 'remote.status' }),
    })
    expect(apiSameOrigin.status).toBe(200)

    const apiNoOrigin = await fetch(`${baseUrl}/arkme-self/api`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ operation: 'remote.status' }),
    })
    expect(apiNoOrigin.status).toBe(200)

    // 5. Legitimate same-origin WebSocket upgrades (both 127.0.0.1 and localhost) succeed with DSH cookie injected.
    const wsOk = await attemptWs(wsUrl, { origin: baseUrl, 'sec-fetch-site': 'same-origin' })
    expect(wsOk.opened).toBe(true)
    expect(JSON.parse(wsOk.message!)).toMatchObject({ ok: true, cookie: 'dsh_session=secret-cookie' })

    const wsLocalhostOk = await attemptWs(`ws://localhost:${String(core.port)}/dsh-ws`, {
      origin: localhostOrigin,
      'sec-fetch-site': 'same-origin',
    })
    expect(wsLocalhostOk.opened).toBe(true)
    expect(JSON.parse(wsLocalhostOk.message!)).toMatchObject({ ok: true, cookie: 'dsh_session=secret-cookie' })

    // Verify all forwarded HTTP requests carried the DSH cookie.
    expect(dshHttpHits.length).toBeGreaterThanOrEqual(8)
    expect(dshHttpHits.every(hit => hit.cookie?.includes('dsh_session=secret-cookie'))).toBe(true)
    expect(dshUpgradeHits).toHaveLength(2)
  })

  it('allows explicit allowedOrigins same-site traffic on DSH API, fallback HTTP, and fallback WS while rejecting unlisted same-site origins', async () => {
    tmpDir = mkdtempSync(join(tmpdir(), 'arkme-standalone-sec-same-site-'))
    const dshHttpHits: string[] = []
    const dshUpgradeHits: string[] = []

    mockDshServer = createServer((req, res) => {
      dshHttpHits.push(`${req.method ?? ''} ${req.url ?? ''}`)
      if (req.url === '/arkme-self/api' && req.method === 'POST') {
        res.writeHead(200, { 'Content-Type': 'application/json' })
        res.end(JSON.stringify({ ok: true, value: { proxied: true } }))
        return
      }
      if (req.url === '/dsh-page') {
        res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' })
        res.end('<html><body>DSH_PAGE</body></html>')
        return
      }
      res.writeHead(404).end('not found')
    })
    mockWss = new WebSocketServer({ noServer: true })
    mockDshServer.on('upgrade', (req, socket, head) => {
      dshUpgradeHits.push(req.url ?? '')
      mockWss!.handleUpgrade(req, socket, head, ws => {
        ws.on('message', () => {
          ws.send(JSON.stringify({ ok: true, cookie: req.headers.cookie ?? '' }))
        })
      })
    })
    await new Promise<void>(resolve => { mockDshServer!.listen(0, '127.0.0.1', () => { resolve() }) })
    const dshPort = (mockDshServer.address() as { port: number }).port
    const dshOrigin = `http://127.0.0.1:${String(dshPort)}`

    const trustedDevOrigin = 'http://127.0.0.1:5173'
    const untrustedPortOrigin = 'http://127.0.0.1:3000'
    core = await startArkmeStandaloneCore({
      environment: 'test',
      dshHome: tmpDir,
      stateDirectory: join(tmpDir, 'state'),
      allowNonLoopback: true,
      allowedOrigins: [trustedDevOrigin],
      sessionStore: createMemorySessionStore(),
      pendingSessionStore: createMemorySessionStore(),
    })
    core.setDshEngineTarget({ origin: dshOrigin, cookieHeader: 'dsh_session=secret-cookie' })
    const baseUrl = core.url.replace(/\/+$/, '')
    const wsUrl = `ws://127.0.0.1:${String(core.port)}/dsh-ws`

    // Unlisted same-site origin and missing-Origin same-site requests must still be rejected across all 3 proxy paths.
    const apiUnlisted = await fetch(`${baseUrl}/arkme-self/api`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', origin: untrustedPortOrigin, 'sec-fetch-site': 'same-site' },
      body: JSON.stringify({ operation: 'remote.status' }),
    })
    expect(apiUnlisted.status).toBe(403)
    expect(await apiUnlisted.json()).toMatchObject({ ok: false, error: { code: 'origin-rejected' } })

    const fallbackMissingOrigin = await fetch(`${baseUrl}/dsh-page`, {
      headers: { 'sec-fetch-site': 'same-site' },
    })
    expect(fallbackMissingOrigin.status).toBe(403)
    expect(await fallbackMissingOrigin.json()).toMatchObject({ ok: false, error: { code: 'origin-rejected' } })

    const wsUnlisted = await attemptWs(wsUrl, { origin: untrustedPortOrigin, 'sec-fetch-site': 'same-site' })
    expect(wsUnlisted.opened).toBe(false)
    expect(wsUnlisted.errorMessage).toContain('403')

    expect(dshHttpHits).toHaveLength(0)
    expect(dshUpgradeHits).toHaveLength(0)

    // Explicitly allowed same-site origin must succeed across DSH API forwarding, fallback HTTP, and fallback WS.
    const apiAllowed = await fetch(`${baseUrl}/arkme-self/api`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', origin: trustedDevOrigin, 'sec-fetch-site': 'same-site' },
      body: JSON.stringify({ operation: 'remote.status' }),
    })
    expect(apiAllowed.status).toBe(200)

    const fallbackAllowed = await fetch(`${baseUrl}/dsh-page`, {
      headers: { origin: trustedDevOrigin, 'sec-fetch-site': 'same-site' },
    })
    expect(fallbackAllowed.status).toBe(200)

    const wsAllowed = await attemptWs(wsUrl, { origin: trustedDevOrigin, 'sec-fetch-site': 'same-site' })
    expect(wsAllowed.opened).toBe(true)
    expect(JSON.parse(wsAllowed.message!)).toMatchObject({ ok: true, cookie: 'dsh_session=secret-cookie' })

    expect(dshHttpHits).toEqual(['POST /arkme-self/api', 'GET /dsh-page'])
    expect(dshUpgradeHits).toEqual(['/dsh-ws'])
  })

  it('trusts explicit non-wildcard boundHost with dynamic port when allowedOrigins only lists caller origins', async () => {
    tmpDir = mkdtempSync(join(tmpdir(), 'arkme-standalone-sec-bound-host-'))
    const dshHttpHits: string[] = []
    const dshUpgradeHits: string[] = []

    mockDshServer = createServer((req, res) => {
      dshHttpHits.push(`${req.method ?? ''} ${req.url ?? ''}`)
      if (req.url === '/arkme-self/api' && req.method === 'POST') {
        res.writeHead(200, { 'Content-Type': 'application/json' })
        res.end(JSON.stringify({ ok: true, value: { proxied: true } }))
        return
      }
      if (req.url === '/dsh-page') {
        res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' })
        res.end('<html><body>DSH_PAGE</body></html>')
        return
      }
      res.writeHead(404).end('not found')
    })
    mockWss = new WebSocketServer({ noServer: true })
    mockDshServer.on('upgrade', (req, socket, head) => {
      dshUpgradeHits.push(req.url ?? '')
      mockWss!.handleUpgrade(req, socket, head, ws => {
        ws.on('message', () => {
          ws.send(JSON.stringify({ ok: true, cookie: req.headers.cookie ?? '' }))
        })
      })
    })
    await new Promise<void>(resolve => { mockDshServer!.listen(0, '127.0.0.1', () => { resolve() }) })
    const dshPort = (mockDshServer.address() as { port: number }).port
    const dshOrigin = `http://127.0.0.1:${String(dshPort)}`

    const pickNonLoopbackHost = (): string => {
      const ifaces = networkInterfaces()
      for (const addrs of Object.values(ifaces)) {
        for (const addr of addrs ?? []) {
          if (addr.family === 'IPv4' && !addr.internal && !addr.address.startsWith('169.254.')) {
            return addr.address
          }
        }
      }
      return '::1'
    }
    const bindHost = pickNonLoopbackHost()
    const hostLiteral = bindHost.includes(':') ? `[${bindHost}]` : bindHost
    const callerOrigin = `http://${hostLiteral}:3000`
    const unlistedOrigin = `http://${hostLiteral}:8888`

    core = await startArkmeStandaloneCore({
      environment: 'test',
      host: bindHost,
      port: 0,
      dshHome: tmpDir,
      stateDirectory: join(tmpDir, 'state'),
      allowNonLoopback: true,
      allowedOrigins: [callerOrigin],
      sessionStore: createMemorySessionStore(),
      pendingSessionStore: createMemorySessionStore(),
    })
    core.setDshEngineTarget({ origin: dshOrigin, cookieHeader: 'dsh_session=secret-cookie' })
    const targetAuthority = `${hostLiteral}:${String(core.port)}`
    const baseUrl = `http://${targetAuthority}`
    const wsUrl = `ws://${targetAuthority}/dsh-ws`

    // Wrong port Host, DNS Rebinding Host, and unlisted Origin must all be rejected before reaching DSH.
    const wrongPortRes = await rawHttpExchange(
      core.port,
      `GET /dsh-page HTTP/1.1\r\nHost: ${hostLiteral}:9999\r\nOrigin: ${callerOrigin}\r\nSec-Fetch-Site: same-site\r\nConnection: close\r\n\r\n`,
      bindHost,
    )
    expect(wrongPortRes).toMatch(/^HTTP\/1\.1 403 /)
    expect(wrongPortRes).toContain('host-rejected')

    const rebindingRes = await rawHttpExchange(
      core.port,
      `GET /dsh-page HTTP/1.1\r\nHost: evil.example:${String(core.port)}\r\nOrigin: ${callerOrigin}\r\nSec-Fetch-Site: cross-site\r\nConnection: close\r\n\r\n`,
      bindHost,
    )
    expect(rebindingRes).toMatch(/^HTTP\/1\.1 403 /)
    expect(rebindingRes).toContain('host-rejected')

    const unlistedApiRes = await fetch(`${baseUrl}/arkme-self/api`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', origin: unlistedOrigin, 'sec-fetch-site': 'same-site' },
      body: JSON.stringify({ operation: 'remote.status' }),
    })
    expect(unlistedApiRes.status).toBe(403)
    expect(await unlistedApiRes.json()).toMatchObject({ ok: false, error: { code: 'origin-rejected' } })

    const unlistedWs = await attemptWs(wsUrl, { origin: unlistedOrigin, 'sec-fetch-site': 'same-site' })
    expect(unlistedWs.opened).toBe(false)
    expect(unlistedWs.errorMessage).toContain('403')

    expect(dshHttpHits).toHaveLength(0)
    expect(dshUpgradeHits).toHaveLength(0)

    // Requests to the server's boundHost:dynamicPort from the allowlisted caller Origin must pass all 3 proxy paths.
    const apiAllowed = await fetch(`${baseUrl}/arkme-self/api`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', origin: callerOrigin, 'sec-fetch-site': 'same-site' },
      body: JSON.stringify({ operation: 'remote.status' }),
    })
    expect(apiAllowed.status).toBe(200)

    const fallbackAllowed = await fetch(`${baseUrl}/dsh-page`, {
      headers: { origin: callerOrigin, 'sec-fetch-site': 'same-site' },
    })
    expect(fallbackAllowed.status).toBe(200)

    const wsAllowed = await attemptWs(wsUrl, { origin: callerOrigin, 'sec-fetch-site': 'same-site' })
    expect(wsAllowed.opened).toBe(true)
    expect(JSON.parse(wsAllowed.message!)).toMatchObject({ ok: true, cookie: 'dsh_session=secret-cookie' })

    expect(dshHttpHits).toEqual(['POST /arkme-self/api', 'GET /dsh-page'])
    expect(dshUpgradeHits).toEqual(['/dsh-ws'])
  })

  it('does not supersede built-in local latest MiniApp session when an invalid-url open request is rejected', async () => {
    tmpDir = mkdtempSync(join(tmpdir(), 'arkme-standalone-miniapp-guard-'))
    const distDir = join(tmpDir, 'dist')
    mkdirSync(distDir, { recursive: true })
    writeFileSync(join(distDir, 'manifest.json'), JSON.stringify({
      format: 'arkme-miniapp',
      format_version: 1,
      name: '测试工具',
      version: '1.0.0',
      min_bridge_version: '1.0.0',
      description: '验证被拒绝打开请求不破坏本地最新会话归属',
      entry: 'index.html',
      icon: 'icon.png',
      age_rating: '4+',
      storage: { schema_version: 1 },
      permissions: [{ scope: 'storage:private', required: true, default_range: 'created_by_app', reason: '保存数据' }],
      allowed_external_urls: [],
    }))
    writeFileSync(join(distDir, 'index.html'), '<!doctype html><html><body>OK</body></html>')
    writeFileSync(join(distDir, 'icon.png'), Buffer.from(MINIAPP_PLACEHOLDER_ICON_PNG_BASE64, 'base64'))

    let dshOpenHits = 0
    mockDshServer = createServer(async (req, res) => {
      if (req.url === '/arkme-self/api' && req.method === 'POST') {
        const chunks: Buffer[] = []
        for await (const c of req) chunks.push(Buffer.isBuffer(c) ? c : Buffer.from(c))
        const parsed = JSON.parse(Buffer.concat(chunks).toString('utf8')) as { operation?: string }
        if (parsed.operation === 'miniapps.desktop.open') dshOpenHits += 1
        res.writeHead(200, { 'Content-Type': 'application/json' })
        res.end(JSON.stringify({ ok: true, value: null }))
        return
      }
      res.writeHead(404).end()
    })
    await new Promise<void>(resolve => { mockDshServer!.listen(0, '127.0.0.1', () => { resolve() }) })
    const dshPort = (mockDshServer.address() as { port: number }).port

    const openCloudSpy = vi.spyOn(ArkmeDesktopMiniAppRuntime.prototype, 'openCloud').mockImplementation(function (this: ArkmeDesktopMiniAppRuntime) {
      return this.openLocal({ distDir, extensionId: 'mp-0123456789abcdef0123456789abcdef', version: '1.0.0' })
    })
    try {
      core = await startArkmeStandaloneCore({
        environment: 'test',
        dshHome: tmpDir,
        stateDirectory: join(tmpDir, 'state'),
        sessionStore: createMemorySessionStore({ accessToken: 'acc_1', refreshToken: 'ref_1', userId: 1 }),
        pendingSessionStore: createMemorySessionStore(),
      })
      const baseUrl = core.url.replace(/\/+$/, '')

      const localOpenRes = await fetch(`${baseUrl}/arkme-self/api`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', origin: baseUrl },
        body: JSON.stringify({
          operation: 'miniapps.desktop.open',
          params: { extensionId: 'mp-0123456789abcdef0123456789abcdef' },
        }),
      })
      expect(localOpenRes.status).toBe(200)
      const localOpenJson = await localOpenRes.json() as { ok: boolean; value: { sessionId: string } }
      expect(localOpenJson.ok).toBe(true)

      core.setDshEngineTarget({ origin: `http://127.0.0.1:${String(dshPort)}` })

      const body = JSON.stringify({
        operation: 'miniapps.desktop.open',
        params: { extensionId: 'mp-0123456789abcdef0123456789abcdef' },
      })
      const rejectedOpen = await rawHttpExchange(
        core.port,
        `POST http://127.0.0.1:${String(dshPort)}/arkme-self/api HTTP/1.1\r\nHost: 127.0.0.1:${String(core.port)}\r\nOrigin: ${baseUrl}\r\nContent-Type: application/json\r\nContent-Length: ${String(Buffer.byteLength(body))}\r\nConnection: close\r\n\r\n${body}`,
      )
      expect(rejectedOpen).toMatch(/^HTTP\/1\.1 400 /)
      expect(rejectedOpen).toContain('invalid-proxy-url')
      expect(dshOpenHits).toBe(0)

      const latestRes = await fetch(`${baseUrl}/arkme-self/api`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', origin: baseUrl },
        body: JSON.stringify({ operation: 'miniapps.desktop.latest', params: {} }),
      })
      expect(latestRes.status).toBe(200)
      const latestJson = await latestRes.json() as { ok: boolean; value: { sessionId: string } | null }
      expect(latestJson.value?.sessionId).toBe(localOpenJson.value.sessionId)
    } finally {
      openCloudSpy.mockRestore()
    }
  })

  it('drops invalid or non-http Referer headers inside proxyHttpRequest instead of forwarding them', async () => {
    let seenReferer: string | string[] | undefined = 'unset'
    mockDshServer = createServer((req, res) => {
      seenReferer = req.headers.referer
      res.writeHead(200, { 'Content-Type': 'application/json' })
      res.end('{}')
    })
    await new Promise<void>(resolve => { mockDshServer!.listen(0, '127.0.0.1', () => { resolve() }) })
    const dshPort = (mockDshServer.address() as { port: number }).port

    const proxyServer = createServer((req, res) => {
      proxyHttpRequest(req, res, { origin: `http://127.0.0.1:${String(dshPort)}` })
    })
    await new Promise<void>(resolve => { proxyServer.listen(0, '127.0.0.1', () => { resolve() }) })
    const proxyPort = (proxyServer.address() as { port: number }).port

    try {
      const resp = await rawHttpExchange(
        proxyPort,
        `GET /check HTTP/1.1\r\nHost: 127.0.0.1:${String(proxyPort)}\r\nReferer: not-a-url\r\nConnection: close\r\n\r\n`,
      )
      expect(resp).toMatch(/^HTTP\/1\.1 200 /)
      expect(seenReferer).toBeUndefined()

      seenReferer = 'unset'
      const respProto = await rawHttpExchange(
        proxyPort,
        `GET /check HTTP/1.1\r\nHost: 127.0.0.1:${String(proxyPort)}\r\nReferer: javascript:alert(1)\r\nConnection: close\r\n\r\n`,
      )
      expect(respProto).toMatch(/^HTTP\/1\.1 200 /)
      expect(seenReferer).toBeUndefined()
    } finally {
      proxyServer.closeAllConnections?.()
      await new Promise<void>(resolve => { proxyServer.close(() => { resolve() }) })
    }
  })
})
