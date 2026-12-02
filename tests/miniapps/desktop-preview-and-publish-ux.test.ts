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
  it('returns clear dsh-engine-not-ready when DSH target is not yet connected', async () => {
    const tmpDir = mkdtempSync(path.join(os.tmpdir(), 'arkme-core-miniapp-'))
    cleanupFns.push(() => rmSync(tmpDir, { recursive: true, force: true }))
    const core = await startArkmeStandaloneCore({
      port: 0,
      sessionStore: createMemorySessionStore(),
      pendingSessionStore: createMemorySessionStore(),
      stateDirectory: path.join(tmpDir, 'state'),
      dshHome: path.join(tmpDir, 'dsh'),
    })
    cleanupFns.push(() => core.close())

    const baseUrl = core.url.replace(/\/+$/, '')
    const res = await fetch(`${baseUrl}/arkme-self/api`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Origin: baseUrl },
      body: JSON.stringify({ operation: 'miniapps.desktop.open', params: { extensionId: 'mp-0123456789abcdef0123456789abcdef' } }),
    })
    expect(res.status).toBe(503)
    const body = await res.json() as { ok: boolean; error: { code: string; message: string } }
    expect(body.ok).toBe(false)
    expect(body.error.code).toBe('dsh-engine-not-ready')
    expect(body.error.message).toContain('尚未启动')
    expect(body.error.message).toContain('下载并启动')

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
