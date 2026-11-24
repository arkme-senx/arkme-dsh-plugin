import { createHash } from 'node:crypto'
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs'
import http from 'node:http'
import os from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { ArkmeDesktopMiniAppRuntime } from '../../src/miniapps/desktop-runtime.js'
import { packMiniAppDirectoryToZip } from '../../src/miniapps/publisher.js'
import { MINIAPP_PLACEHOLDER_ICON_PNG_BASE64 } from '../../src/miniapps/template.js'

const tempDirs: string[] = []

function makeTempDir(prefix: string): string {
  const dir = mkdtempSync(path.join(os.tmpdir(), prefix))
  tempDirs.push(dir)
  return dir
}

function writeSampleMiniApp(dir: string): void {
  mkdirSync(dir, { recursive: true })
  writeFileSync(path.join(dir, 'manifest.json'), JSON.stringify({
    format: 'arkme-miniapp',
    format_version: 1,
    name: '习惯打卡',
    version: '1.0.0',
    min_bridge_version: '1.0.0',
    description: '桌面实时体验测试小程序',
    entry: 'index.html',
    icon: 'icon.png',
    storage: { schema_version: 1 },
    permissions: [
      { scope: 'storage:private', required: true, default_range: 'created_by_app', reason: '保存打卡记录' },
      { scope: 'arrangement:read', required: true, default_range: 'all', reason: '读取安排' },
    ],
    allowed_external_urls: [],
  }))
  writeFileSync(path.join(dir, 'index.html'), '<!doctype html><html><head><title>Test</title></head><body><h1>Hello MiniApp</h1></body></html>')
  writeFileSync(path.join(dir, 'icon.png'), Buffer.from(MINIAPP_PLACEHOLDER_ICON_PNG_BASE64, 'base64'))
}

async function startTestServer(handler: (req: http.IncomingMessage, res: http.ServerResponse) => Promise<void>) {
  const server = http.createServer((req, res) => { void handler(req, res) })
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()))
  const address = server.address()
  const port = typeof address === 'object' && address ? address.port : 0
  return {
    port,
    close: () => new Promise<void>((resolve) => server.close(() => resolve())),
  }
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()!
    rmSync(dir, { recursive: true, force: true })
  }
})

describe('ArkmeDesktopMiniAppRuntime', () => {
  it('serves local MiniApp with CSP, injected window.mp bridge, and ephemeral local KV before publish', async () => {
    const distDir = makeTempDir('arkme-mp-local-')
    writeSampleMiniApp(distDir)

    const runtimeInvoke = vi.fn(async () => ({ ok: true as const, result: { items: [] } }))
    const runtime = new ArkmeDesktopMiniAppRuntime({
      extensionPost: vi.fn(async () => ({}) as never),
      runtimeInvoke,
      currentUserId: async () => 1001,
      routePrefix: '/arkme/miniapp-preview',
      webPort: 0,
    })
    const server = await startTestServer(runtime.createRouteHandler({ allowNonLoopback: false }))
    try {
      const session = await runtime.openLocal({ distDir })
      expect(session.sourceKind).toBe('local')
      expect(session.name).toBe('习惯打卡')
      expect(runtime.getLatestSession()?.sessionId).toBe(session.sessionId)

      const base = `http://127.0.0.1:${server.port}/arkme/miniapp-preview/${session.sessionId}`
      const htmlRes = await fetch(`${base}/index.html`)
      expect(htmlRes.status).toBe(200)
      expect(htmlRes.headers.get('content-security-policy')).toContain("default-src 'self'")
      const html = await htmlRes.text()
      expect(html).toContain('./__arkme_desktop_mp_bridge__.js')
      expect(html).toContain('--arkme-bg:')

      const jsRes = await fetch(`${base}/__arkme_desktop_mp_bridge__.js`)
      expect(jsRes.status).toBe(200)
      const js = await jsRes.text()
      expect(js).toContain('window.mp')
      expect(js).toContain('ArkmeMiniAppBridge')

      // Local storage set/get works without publishing
      const setRes = await fetch(`${base}/__arkme_desktop_mp_bridge__`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          v: 1, type: 'request', id: 'req-1', source: 'web', target: 'host',
          method: 'mp.storage.set', params: { items: { habit: 'done' } },
        }),
      })
      const setJson = await setRes.json() as { result: { ok: boolean; data: { key_count: number } } }
      expect(setJson.result.ok).toBe(true)
      expect(setJson.result.data.key_count).toBe(1)

      const getRes = await fetch(`${base}/__arkme_desktop_mp_bridge__`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          v: 1, type: 'request', id: 'req-2', source: 'web', target: 'host',
          method: 'mp.storage.get', params: { keys: ['habit'] },
        }),
      })
      const getJson = await getRes.json() as { result: { ok: boolean; data: { items: Record<string, string | null> } } }
      expect(getJson.result.ok).toBe(true)
      expect(getJson.result.data.items.habit).toBe('done')

      // Path traversal blocked
      const travRes = await fetch(`${base}/..%2F..%2Fetc%2Fpasswd`)
      expect(travRes.status).toBe(400)
    } finally {
      await server.close()
    }
  })

  it('downloads, verifies, extracts cloud MiniApp ZIP and forwards mp.data.* to runtimeInvoke', async () => {
    const distDir = makeTempDir('arkme-mp-src-')
    const cacheDir = makeTempDir('arkme-mp-cache-')
    writeSampleMiniApp(distDir)
    const packed = packMiniAppDirectoryToZip(distDir)
    const extId = 'mp-0123456789abcdef0123456789abcdef'
    const zipSha = packed.artifactSha256

    const grantCalls: Array<Record<string, unknown>> = []
    const extensionPost = vi.fn(async (endpoint: string, body: Record<string, unknown>) => {
      if (endpoint === '/api/v1/extensions/resolve-install') {
        return {
          extension_id: extId,
          version: '1.0.0',
          artifact_kind: 'arkme-miniapp',
          artifact_url: 'https://cdn.example.test/miniapp.zip',
          artifact_sha256: zipSha,
          revoked: false,
        }
      }
      if (endpoint === '/api/v1/miniapps/grants/upsert') {
        grantCalls.push(body)
        return { ok: true }
      }
      return {}
    })
    const runtimeInvoke = vi.fn(async (body: Record<string, unknown>) => ({
      ok: true as const,
      result: { items: [{ arrangement_uid: 'arr_1', title: '测试安排', status: 'following', version: 1 }], operation: body.operation_id },
    }))
    const fakeFetch = vi.fn(async () => new Response(new Uint8Array(packed.zipBytes), { status: 200 }))

    const runtime = new ArkmeDesktopMiniAppRuntime({
      extensionPost: extensionPost as never,
      runtimeInvoke,
      currentUserId: async () => 42,
      routePrefix: '/arkme/miniapp-preview',
      webPort: 0,
      cacheDirectory: cacheDir,
      fetchImpl: fakeFetch as unknown as typeof fetch,
    })
    const server = await startTestServer(runtime.createRouteHandler({ allowNonLoopback: false }))
    try {
      const session = await runtime.openCloud({ extensionId: extId })
      expect(session.sourceKind).toBe('cloud')
      expect(session.extensionId).toBe(extId)
      expect(grantCalls.length).toBe(1)

      const base = `http://127.0.0.1:${server.port}/arkme/miniapp-preview/${session.sessionId}`
      const queryRes = await fetch(`${base}/__arkme_desktop_mp_bridge__`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          v: 1, type: 'request', id: 'req-arr', source: 'web', target: 'host',
          method: 'mp.data.arrangement.query', params: { limit: 10 },
        }),
      })
      const queryJson = await queryRes.json() as { result: { ok: boolean; data: { items: Array<{ arrangement_uid: string }> } } }
      expect(queryJson.result.ok).toBe(true)
      expect(queryJson.result.data.items[0]?.arrangement_uid).toBe('arr_1')
      expect(runtimeInvoke).toHaveBeenCalledWith(expect.objectContaining({
        extension_id: extId,
        operation_id: 'queryArrangements',
      }))
    } finally {
      await server.close()
    }
  })
})
