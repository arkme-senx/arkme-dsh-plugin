import { createServer, type Server } from 'node:http'
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { startArkmeStandaloneCore, type StandaloneCoreHandle } from '../../src/standalone-core.js'
import { ArkmeDesktopMiniAppRuntime } from '../../src/miniapps/desktop-runtime.js'
import { MiniAppPublishClient, MiniAppPublishRejectedError } from '../../src/miniapps/publisher.js'
import { MINIAPP_PLACEHOLDER_ICON_PNG_BASE64 } from '../../src/miniapps/template.js'
import type { ArkmeSessionCredentials, ArkmeSessionStore } from '../../src/keychain-store.js'

const cleanupFns: Array<() => Promise<void> | void> = []

function createMemorySessionStore(): ArkmeSessionStore {
  let stored: ArkmeSessionCredentials | undefined
  return {
    async read() { return stored },
    async write(credentials) { stored = { ...credentials } },
    async delete() { stored = undefined },
  }
}

afterEach(async () => {
  while (cleanupFns.length > 0) {
    const fn = cleanupFns.pop()!
    await fn()
  }
})

function createMinimalMiniAppDir(rootDir: string): void {
  mkdirSync(rootDir, { recursive: true })
  writeFileSync(path.join(rootDir, 'manifest.json'), JSON.stringify({
    format: 'arkme-miniapp',
    format_version: 1,
    name: '习惯打卡',
    version: '1.0.0',
    min_bridge_version: '1.0.0',
    description: '自定义习惯每日打卡与统计工具',
    entry: 'index.html',
    icon: 'icon.png',
    age_rating: '4+',
    storage: { schema_version: 1 },
    permissions: [
      { scope: 'storage:private', required: true, default_range: 'created_by_app', reason: '保存打卡记录' },
    ],
    allowed_external_urls: [],
  }))
  writeFileSync(path.join(rootDir, 'index.html'), '<!doctype html><html><body><h1>Habit</h1><script src="app.js"></script></body></html>')
  writeFileSync(path.join(rootDir, 'app.js'), 'console.log("ok")')
  writeFileSync(path.join(rootDir, 'icon.png'), Buffer.from(MINIAPP_PLACEHOLDER_ICON_PNG_BASE64, 'base64'))
}

describe('Desktop standalone-core miniapps forwarding & CSP frame-ancestors', () => {
  it('handles cloud market catalog and miniapps.desktop.open locally without DSH while keeping DSH-only ops gated', async () => {
    const tmpDir = mkdtempSync(path.join(os.tmpdir(), 'arkme-core-miniapp-'))
    cleanupFns.push(() => rmSync(tmpDir, { recursive: true, force: true }))
    const sessionStore = createMemorySessionStore()
    await sessionStore.write({
      userId: 101,
      accessToken: 'test-token-standalone',
      refreshToken: 'test-refresh-standalone',
      expiresAt: Date.now() + 3600_000,
    })

    const mockFetch: typeof fetch = async (input, init) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url
      if (url.includes('/api/public/v1/extensions/list')) {
        return new Response(JSON.stringify({
          code: 0,
          data: {
            items: [{
              extension_id: 'mp-standalone-1',
              name: '无 DSH 云端小程序',
              description: '无需下载 Harness 引擎也可浏览',
              visibility: 'public',
              artifact_kind: 'arkme-miniapp',
              latest_stable_version: '1.0.0',
              version: '1.0.0',
              updated_at: 1_760_000_000_000,
              published_at: 1_760_000_000_000,
            }],
            has_more: false,
            total: 1,
          },
        }), { status: 200, headers: { 'Content-Type': 'application/json' } })
      }
      if (url.includes('/api/v1/extensions/my-list')) {
        return new Response(JSON.stringify({
          code: 0,
          data: {
            items: [{
              extension_id: 'mp-my-cloud-1',
              name: '我的云端小程序',
              description: '云端已发布作品',
              visibility: 'public',
              artifact_kind: 'arkme-miniapp',
              latest_stable_version: '1.0.0',
              version: '1.0.0',
              updated_at: 1_760_000_000_000,
            }],
            has_more: false,
            total: 1,
          },
        }), { status: 200, headers: { 'Content-Type': 'application/json' } })
      }
      if (url.includes('/api/v1/extensions/resolve-install')) {
        return new Response(JSON.stringify({
          code: 404,
          msg: 'miniapp artifact not found in mock',
        }), { status: 404, headers: { 'Content-Type': 'application/json' } })
      }
      if (init?.method === 'POST' && url.includes('/api/v1/users/public-profiles')) {
        return new Response(JSON.stringify({ code: 0, data: { items: [] } }), { status: 200, headers: { 'Content-Type': 'application/json' } })
      }
      return new Response(JSON.stringify({ code: 0, data: {} }), { status: 200, headers: { 'Content-Type': 'application/json' } })
    }

    const core = await startArkmeStandaloneCore({
      port: 0,
      environment: 'prod',
      sessionStore,
      pendingSessionStore: createMemorySessionStore(),
      stateDirectory: path.join(tmpDir, 'state'),
      dshHome: path.join(tmpDir, 'dsh'),
      fetchImpl: mockFetch,
    })
    cleanupFns.push(() => core.close())

    const baseUrl = core.url.replace(/\/+$/, '')

    // 1. Public catalog browsing works locally WITHOUT DSH
    const catalogRes = await fetch(`${baseUrl}/arkme-self/api`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Origin: baseUrl },
      body: JSON.stringify({ operation: 'extensions.catalog.list', params: { sort: 'published_at', limit: 20 } }),
    })
    expect(catalogRes.status).toBe(200)
    const catalogJson = await catalogRes.json() as { ok: boolean; value: { items: Array<{ extension_id: string }> } }
    expect(catalogJson.ok).toBe(true)
    expect(catalogJson.value.items[0]?.extension_id).toBe('mp-standalone-1')

    // 2. Cloud owned list works locally WITHOUT DSH
    const mineRes = await fetch(`${baseUrl}/arkme-self/api`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Origin: baseUrl },
      body: JSON.stringify({ operation: 'extensions.mine.list', params: {} }),
    })
    expect(mineRes.status).toBe(200)
    const mineJson = await mineRes.json() as { ok: boolean; value: { items: Array<{ published?: { extensionId: string } }> } }
    expect(mineJson.ok).toBe(true)
    expect(mineJson.value.items[0]?.published?.extensionId).toBe('mp-my-cloud-1')

    // 3. miniapps.desktop.open executes through built-in standalone runtime (NOT blocked by dsh-engine-not-ready)
    const openRes = await fetch(`${baseUrl}/arkme-self/api`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Origin: baseUrl },
      body: JSON.stringify({ operation: 'miniapps.desktop.open', params: { extensionId: 'mp-0123456789abcdef0123456789abcdef' } }),
    })
    const openBody = await openRes.json() as { ok: boolean; error: { code: string } }
    expect(openBody.ok).toBe(false)
    expect(openBody.error.code).not.toBe('dsh-engine-not-ready')
    expect(openBody.error.code).not.toBe('miniapp-runtime-unavailable')

    // 3b. miniapps.conversation.resolve and hide also execute locally without DSH (NOT blocked by dsh-engine-not-ready)
    const convResolveRes = await fetch(`${baseUrl}/arkme-self/api`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Origin: baseUrl },
      body: JSON.stringify({ operation: 'miniapps.conversation.resolve', params: { kind: 'group', sourceRef: '' } }),
    })
    const convResolveBody = await convResolveRes.json() as { ok: boolean; error: { code: string } }
    expect(convResolveRes.status).toBe(400)
    expect(convResolveBody.ok).toBe(false)
    expect(convResolveBody.error.code).toBe('miniapp-conversation-invalid')

    const convHideRes = await fetch(`${baseUrl}/arkme-self/api`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Origin: baseUrl },
      body: JSON.stringify({ operation: 'miniapps.conversation.hide', params: { kind: 'group', extensionId: '' } }),
    })
    const convHideBody = await convHideRes.json() as { ok: boolean; error: { code: string } }
    expect(convHideRes.status).toBe(400)
    expect(convHideBody.ok).toBe(false)
    expect(convHideBody.error.code).toBe('miniapp-extension-id-required')

    // 4. DSH-only legacy plugin operations still cleanly report extension-runtime-unavailable without DSH
    const installedRes = await fetch(`${baseUrl}/arkme-self/api`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Origin: baseUrl },
      body: JSON.stringify({ operation: 'extensions.installed-list', params: {} }),
    })
    expect(installedRes.status).toBe(503)
    const installedJson = await installedRes.json() as { ok: boolean; error: { code: string } }
    expect(installedJson.ok).toBe(false)
    expect(installedJson.error.code).toBe('extension-runtime-unavailable')

    // Large legitimate Host API payload (>16 MiB base64 image upload) must pass standalone-core buffer to host-api (not 500)
    const largeImageBody = JSON.stringify({
      operation: 'team.world',
      params: { action: 'image-upload', dataBase64: 'A'.repeat(18 * 1024 * 1024) },
    })
    const largeRes = await fetch(`${baseUrl}/arkme-self/api`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Origin: baseUrl },
      body: largeImageBody,
    })
    expect(largeRes.status).not.toBe(500)
    expect(largeRes.status).not.toBe(413)
  })

  it('routes Web-mode extension-icon and extension-preview to stateful runtime instead of 404, and preserves standalone latest session across DSH hot-start', async () => {
    // 1. Web mode extension-icon & extension-preview enter stateful runtime (return 400 validation error instead of 404)
    const webTmp = mkdtempSync(path.join(os.tmpdir(), 'arkme-web-market-img-'))
    cleanupFns.push(() => rmSync(webTmp, { recursive: true, force: true }))
    const webCore = await startArkmeStandaloneCore({
      port: 0,
      webMode: true,
      environment: 'prod',
      stateDirectory: path.join(webTmp, 'state'),
      dshHome: path.join(webTmp, 'dsh'),
    })
    cleanupFns.push(() => webCore.close())
    const webBase = webCore.url.replace(/\/+$/, '')
    const iconRes = await fetch(`${webBase}/arkme-self/api/extension-icon?extension_id=mp-1&icon_ref=bad`)
    expect(iconRes.status).toBe(400)
    const previewRes = await fetch(`${webBase}/arkme-self/api/extension-preview?extension_id=mp-1&preview_ref=bad`)
    expect(previewRes.status).toBe(400)

    // 2. Standalone MiniApp session opened before DSH attaches stays pinned on latest/close even after setDshEngineTarget
    const deskTmp = mkdtempSync(path.join(os.tmpdir(), 'arkme-hotstart-miniapp-'))
    cleanupFns.push(() => rmSync(deskTmp, { recursive: true, force: true }))
    const distDir = path.join(deskTmp, 'dist')
    createMinimalMiniAppDir(distDir)

    const localOwner = new ArkmeDesktopMiniAppRuntime({
      extensionPost: async () => ({}) as never,
      runtimeInvoke: async () => ({ ok: true, data: {} }),
      currentUserId: async () => 101,
      webPort: 0,
      cacheDirectory: path.join(deskTmp, 'cache'),
    })
    cleanupFns.push(() => localOwner.close())
    const opened = await localOwner.openLocal({ distDir, extensionId: 'mp-hot-1', version: '1.0.0' })

    const dshCalls: string[] = []
    const dshServer: Server = createServer(async (req, res) => {
      const chunks: Buffer[] = []
      for await (const c of req) chunks.push(Buffer.isBuffer(c) ? c : Buffer.from(c))
      const payload = JSON.parse(Buffer.concat(chunks).toString('utf8')) as { operation: string }
      dshCalls.push(payload.operation)
      res.writeHead(200, { 'Content-Type': 'application/json' })
      res.end(JSON.stringify({ ok: true, value: null }))
    })
    await new Promise<void>(resolve => dshServer.listen(0, '127.0.0.1', resolve))
    cleanupFns.push(() => new Promise<void>(resolve => dshServer.close(() => resolve())))
    const dshPort = (dshServer.address() as { port: number }).port

    const deskCore = await startArkmeStandaloneCore({
      port: 0,
      environment: 'prod',
      sessionStore: createMemorySessionStore(),
      pendingSessionStore: createMemorySessionStore(),
      stateDirectory: path.join(deskTmp, 'state'),
      dshHome: path.join(deskTmp, 'dsh'),
      miniAppDesktopRuntime: localOwner,
    })
    cleanupFns.push(() => deskCore.close())
    deskCore.setDshEngineTarget({ origin: `http://127.0.0.1:${dshPort}` })

    const deskBase = deskCore.url.replace(/\/+$/, '')
    const latestRes = await fetch(`${deskBase}/arkme-self/api`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Origin: deskBase },
      body: JSON.stringify({ operation: 'miniapps.desktop.latest', params: {} }),
    })
    expect(latestRes.status).toBe(200)
    const latestJson = await latestRes.json() as { ok: boolean; value: { sessionId: string } | null }
    expect(latestJson.value?.sessionId).toBe(opened.sessionId)
    expect(dshCalls).not.toContain('miniapps.desktop.latest')

    const closeRes = await fetch(`${deskBase}/arkme-self/api`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Origin: deskBase },
      body: JSON.stringify({ operation: 'miniapps.desktop.close', params: { sessionId: opened.sessionId } }),
    })
    expect(closeRes.status).toBe(200)
    expect(dshCalls).not.toContain('miniapps.desktop.close')
  })

  it('forwards miniapps.desktop.open to DSH and allows standalone-core origin in preview CSP frame-ancestors', async () => {
    const tmpDir = mkdtempSync(path.join(os.tmpdir(), 'arkme-core-miniapp-fwd-'))
    cleanupFns.push(() => rmSync(tmpDir, { recursive: true, force: true }))
    const distDir = path.join(tmpDir, 'dist')
    createMinimalMiniAppDir(distDir)

    let runtime: ArkmeDesktopMiniAppRuntime | undefined
    const dshServer: Server = createServer(async (req, res) => {
      try {
        const ancestor = req.headers['x-arkme-frame-ancestor-origin']
        if (typeof ancestor === 'string') {
          runtime?.registerAllowedFrameAncestor(ancestor)
        }
        const chunks: Buffer[] = []
        for await (const c of req) chunks.push(Buffer.isBuffer(c) ? c : Buffer.from(c))
        const payload = JSON.parse(Buffer.concat(chunks).toString('utf8')) as { operation: string }
        if (payload.operation === 'miniapps.desktop.open') {
          const session = await runtime!.openLocal({ distDir, extensionId: 'mp-0123456789abcdef0123456789abcdef', version: '1.0.0' })
          res.writeHead(200, { 'Content-Type': 'application/json' })
          res.end(JSON.stringify({ ok: true, value: session }))
          return
        }
        res.writeHead(404).end()
      } catch (error) {
        res.writeHead(500, { 'Content-Type': 'application/json' })
        res.end(JSON.stringify({ ok: false, error: error instanceof Error ? error.message : String(error) }))
      }
    })
    await new Promise<void>((resolve) => dshServer.listen(0, '127.0.0.1', resolve))
    cleanupFns.push(() => new Promise<void>((resolve) => dshServer.close(() => resolve())))
    const dshPort = (dshServer.address() as { port: number }).port

    runtime = new ArkmeDesktopMiniAppRuntime({
      extensionPost: async () => ({}) as never,
      runtimeInvoke: async () => ({ ok: true, data: {} }),
      currentUserId: async () => 101,
      webPort: dshPort,
      cacheDirectory: path.join(tmpDir, 'cache'),
    })
    cleanupFns.push(() => runtime!.close())

    // Verify fail-closed validation rejects non-loopback origins
    expect(runtime.registerAllowedFrameAncestor('https://evil.example.com:8080')).toBe(false)
    expect(runtime.registerAllowedFrameAncestor('http://192.168.1.9:3000')).toBe(false)
    expect(runtime.registerAllowedFrameAncestor('http://user:pass@127.0.0.1:3000')).toBe(false)

    const core: StandaloneCoreHandle = await startArkmeStandaloneCore({
      port: 0,
      sessionStore: createMemorySessionStore(),
      pendingSessionStore: createMemorySessionStore(),
      stateDirectory: path.join(tmpDir, 'state'),
      dshHome: path.join(tmpDir, 'dsh'),
      initialDshTarget: { origin: `http://127.0.0.1:${dshPort}` },
    })
    cleanupFns.push(() => core.close())

    const baseUrl = core.url.replace(/\/+$/, '')
    // Verify untrusted cross-site Origin is rejected BEFORE proxyHttpRequest rewrites Origin
    const evilRes = await fetch(`${baseUrl}/arkme-self/api`, {
      method: 'POST',
      headers: { 'Content-Type': 'text/plain', Origin: 'https://evil.example.com' },
      body: JSON.stringify({ operation: 'miniapps.desktop.open', params: { extensionId: 'mp-0123456789abcdef0123456789abcdef' } }),
    })
    expect(evilRes.status).toBe(403)

    const openRes = await fetch(`${baseUrl}/arkme-self/api`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Origin: baseUrl },
      body: JSON.stringify({ operation: 'miniapps.desktop.open', params: { extensionId: 'mp-0123456789abcdef0123456789abcdef' } }),
    })
    expect(openRes.status).toBe(200)
    const openJson = await openRes.json() as { ok: boolean; value: { previewUrl: string } }
    expect(openJson.ok).toBe(true)
    expect(openJson.value.previewUrl).toMatch(/^http:\/\/127\.0\.0\.1:\d+\/miniapp-preview\//)

    const previewRes = await fetch(openJson.value.previewUrl, {
      headers: { 'Sec-Fetch-Dest': 'iframe' },
    })
    expect(previewRes.status).toBe(200)
    const csp = previewRes.headers.get('content-security-policy') ?? ''
    expect(csp).toContain(`http://127.0.0.1:${dshPort}`)
    expect(csp).toContain(`http://127.0.0.1:${core.port}`)
    expect(csp).toContain(`http://localhost:${core.port}`)
  })

  it('routes miniapps.conversation.* locally without DSH and enforces safe proxy fallback for resolve vs hide (R3-F3)', async () => {
    const tmpDir = mkdtempSync(path.join(os.tmpdir(), 'arkme-conv-routing-'))
    cleanupFns.push(() => rmSync(tmpDir, { recursive: true, force: true }))
    const sessionStore = createMemorySessionStore()
    await sessionStore.write({
      userId: 101,
      accessToken: 'test-token-conv-routing',
      refreshToken: 'test-refresh-conv-routing',
      expiresAt: Date.now() + 3600_000,
    })

    const core = await startArkmeStandaloneCore({
      port: 0,
      environment: 'prod',
      sessionStore,
      pendingSessionStore: createMemorySessionStore(),
      stateDirectory: path.join(tmpDir, 'state'),
      dshHome: path.join(tmpDir, 'dsh'),
    })
    cleanupFns.push(() => core.close())
    const baseUrl = core.url.replace(/\/+$/, '')

    // 1. Without DSH: miniapps.conversation.resolve & hide run locally; DSH-only miniapps.notifications.summary stays 503.
    const gatedRes = await fetch(`${baseUrl}/arkme-self/api`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Origin: baseUrl },
      body: JSON.stringify({ operation: 'miniapps.notifications.summary', params: {} }),
    })
    expect(gatedRes.status).toBe(503)
    expect(((await gatedRes.json()) as { error: { code: string } }).error.code).toBe('dsh-engine-not-ready')

    // 2. With unreachable DSH (ECONNREFUSED): both resolve (read) and hide (pre-delivery connect failure) fall back locally.
    const closedServer = createServer()
    await new Promise<void>((resolve) => closedServer.listen(0, '127.0.0.1', () => resolve()))
    const closedPort = (closedServer.address() as { port: number }).port
    await new Promise<void>((resolve) => closedServer.close(() => resolve()))
    core.setDshEngineTarget({ origin: `http://127.0.0.1:${closedPort}` })

    const refResolveRes = await fetch(`${baseUrl}/arkme-self/api`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Origin: baseUrl },
      body: JSON.stringify({ operation: 'miniapps.conversation.resolve', params: { kind: 'group', sourceRef: '' } }),
    })
    expect(refResolveRes.status).toBe(400)
    expect(((await refResolveRes.json()) as { error: { code: string } }).error.code).toBe('miniapp-conversation-invalid')

    const refHideRes = await fetch(`${baseUrl}/arkme-self/api`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Origin: baseUrl },
      body: JSON.stringify({ operation: 'miniapps.conversation.hide', params: { kind: 'group', extensionId: '' } }),
    })
    expect(refHideRes.status).toBe(400)
    expect(((await refHideRes.json()) as { error: { code: string } }).error.code).toBe('miniapp-extension-id-required')

    // 3. With a DSH server that accepts the request and resets the socket (ECONNRESET after delivery):
    //    resolve (idempotent read) still falls back locally, while hide (mutation) MUST NOT replay locally.
    const resetServer = createServer((req) => {
      req.on('data', () => undefined)
      req.on('end', () => {
        req.socket.destroy()
      })
    })
    await new Promise<void>((resolve) => resetServer.listen(0, '127.0.0.1', () => resolve()))
    cleanupFns.push(() => new Promise<void>((resolve) => resetServer.close(() => resolve())))
    const resetPort = (resetServer.address() as { port: number }).port
    core.setDshEngineTarget({ origin: `http://127.0.0.1:${resetPort}` })

    const resetResolveRes = await fetch(`${baseUrl}/arkme-self/api`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Origin: baseUrl },
      body: JSON.stringify({ operation: 'miniapps.conversation.resolve', params: { kind: 'group', sourceRef: '' } }),
    })
    expect(resetResolveRes.status).toBe(400)
    expect(((await resetResolveRes.json()) as { error: { code: string } }).error.code).toBe('miniapp-conversation-invalid')

    const resetHideRes = await fetch(`${baseUrl}/arkme-self/api`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Origin: baseUrl },
      body: JSON.stringify({ operation: 'miniapps.conversation.hide', params: { kind: 'group', extensionId: '' } }),
    })
    expect(resetHideRes.status).toBe(502)
    const resetHideBody = await resetHideRes.json() as { ok: boolean; error: { code: string } }
    expect(resetHideBody.ok).toBe(false)
    expect(resetHideBody.error.code).not.toBe('miniapp-extension-id-required')
  })
})

describe('MiniAppPublishClient async HTTP 202 settlement polling', () => {
  it('keeps a missing or unsettled completion status pending instead of claiming publication', async () => {
    const tmpDir = mkdtempSync(path.join(os.tmpdir(), 'arkme-miniapp-pub-pending-'))
    cleanupFns.push(() => rmSync(tmpDir, { recursive: true, force: true }))
    createMinimalMiniAppDir(tmpDir)
    for (const receipt of [{}, { status: 'validating', execution_state: 'running' }]) {
      const client = new MiniAppPublishClient(
        async <T>(apiPath: string): Promise<T> => {
          if (apiPath === '/api/v1/extensions/publish-session/create') {
            return {
              publish_session_id: 'pub_pending',
              extension_id: 'mp-0123456789abcdef0123456789abcdef',
              version: '1.0.0',
              upload_url: 'https://upload.example.test/put',
            } as T
          }
          if (apiPath === '/api/v1/extensions/publish-session/complete') return receipt as T
          throw new Error(`unexpected path: ${apiPath}`)
        },
        async () => new Response('', { status: 200 }),
        { intervalMs: 0, maxReads: 0 },
      )
      expect((await client.publishDirectory({ distDir: tmpDir })).status).toBe('validating')
    }
  })

  it('polls status when complete returns validating/running and throws MiniAppPublishRejectedError on audit_rejected', async () => {
    const tmpDir = mkdtempSync(path.join(os.tmpdir(), 'arkme-miniapp-pub-'))
    cleanupFns.push(() => rmSync(tmpDir, { recursive: true, force: true }))
    createMinimalMiniAppDir(tmpDir)

    let statusReads = 0
    const client = new MiniAppPublishClient(
      async <T>(apiPath: string): Promise<T> => {
        if (apiPath === '/api/v1/extensions/publish-session/create') {
          return {
            publish_session_id: 'pub_001',
            extension_id: 'mp-0123456789abcdef0123456789abcdef',
            version: '1.0.0',
            upload_url: 'https://upload.example.test/put',
          } as T
        }
        if (apiPath === '/api/v1/extensions/publish-session/complete') {
          return {
            publish_session_id: 'pub_001',
            extension_id: 'mp-0123456789abcdef0123456789abcdef',
            version: '1.0.0',
            status: 'validating',
            execution_state: 'running',
          } as T
        }
        if (apiPath === '/api/v1/extensions/publish-session/status') {
          statusReads += 1
          if (statusReads === 1) {
            return { status: 'validating', execution_state: 'running' } as T
          }
          return {
            status: 'audit_rejected',
            execution_state: 'audit_rejected',
            audit_reason: '疑似突破离线沙箱的桥接发送逻辑 + 动态代码构造',
            audit_categories: ['sandbox_escape'],
            audit_evidence: ['app.js:12 new Function'],
          } as T
        }
        throw new Error(`unexpected path: ${apiPath}`)
      },
      async () => new Response('', { status: 200 }),
      { intervalMs: 1, maxReads: 5 },
    )

    await expect(client.publishDirectory({ distDir: tmpDir })).rejects.toThrow(MiniAppPublishRejectedError)
    expect(statusReads).toBe(2)
  })

  it('polls until published and returns status=published when audit approves', async () => {
    const tmpDir = mkdtempSync(path.join(os.tmpdir(), 'arkme-miniapp-pub-ok-'))
    cleanupFns.push(() => rmSync(tmpDir, { recursive: true, force: true }))
    createMinimalMiniAppDir(tmpDir)

    let statusReads = 0
    const client = new MiniAppPublishClient(
      async <T>(apiPath: string): Promise<T> => {
        if (apiPath === '/api/v1/extensions/publish-session/create') {
          return {
            publish_session_id: 'pub_002',
            extension_id: 'mp-0123456789abcdef0123456789abcdef',
            version: '1.0.0',
            upload_url: 'https://upload.example.test/put',
          } as T
        }
        if (apiPath === '/api/v1/extensions/publish-session/complete') {
          return { status: 'validating', execution_state: 'running' } as T
        }
        if (apiPath === '/api/v1/extensions/publish-session/status') {
          statusReads += 1
          return { status: 'published', execution_state: 'published', version: '1.0.0' } as T
        }
        throw new Error(`unexpected path: ${apiPath}`)
      },
      async () => new Response('', { status: 200 }),
      { intervalMs: 1, maxReads: 5 },
    )

    const result = await client.publishDirectory({ distDir: tmpDir })
    expect(statusReads).toBe(1)
    expect(result.status).toBe('published')
  })
})
