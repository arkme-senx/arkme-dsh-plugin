import { generateKeyPairSync, sign } from 'node:crypto'
import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import vm from 'node:vm'
import ts from 'typescript'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { ArkmeDesktopMiniAppRuntime } from '../../src/miniapps/desktop-runtime.js'
import { ArkmeService } from '../../src/arkme-service.js'
import { ArkmeUpstreamResponseError } from '../../src/services/service.js'
import { packMiniAppDirectoryToZip } from '../../src/miniapps/publisher.js'
import { applyDeterministicManifestFixes } from '../../src/miniapps/self-heal.js'
import { generateMiniAppTemplateFiles, MINIAPP_PLACEHOLDER_ICON_PNG_BASE64 } from '../../src/miniapps/template.js'
import { validateMiniAppManifest, verifyMiniAppDirectory } from '../../src/miniapps/validator.js'

const tempDirs: string[] = []
const activeRuntimes: ArkmeDesktopMiniAppRuntime[] = []

function makeTempDir(prefix: string): string {
  const dir = mkdtempSync(path.join(os.tmpdir(), prefix))
  tempDirs.push(dir)
  return dir
}

function writeSampleMiniApp(dir: string, schemaVersion = 3): void {
  mkdirSync(dir, { recursive: true })
  writeFileSync(path.join(dir, 'manifest.json'), JSON.stringify({
    format: 'arkme-miniapp',
    format_version: 1,
    name: '习惯打卡',
    version: '1.0.0',
    min_bridge_version: '1.0.0',
    description: '桌面实时体验安全测试小程序',
    entry: 'index.html',
    icon: 'icon.png',
    storage: { schema_version: schemaVersion },
    permissions: [
      { scope: 'storage:private', required: true, default_range: 'created_by_app', reason: '保存打卡记录' },
      { scope: 'arrangement:read', required: true, default_range: 'all', reason: '读取安排' },
      { scope: 'arrangement:write', required: false, default_range: 'created_by_app', reason: '修改安排' },
      { scope: 'arrangement:delete', required: false, default_range: 'created_by_app', reason: '删除安排' },
    ],
    allowed_external_urls: [],
  }))
  writeFileSync(path.join(dir, 'index.html'), '<!doctype html><html><head><title>Test</title></head><body><h1>Hello MiniApp</h1></body></html>')
  writeFileSync(path.join(dir, 'icon.png'), Buffer.from(MINIAPP_PLACEHOLDER_ICON_PNG_BASE64, 'base64'))
}

function makeSignedKeyPair() {
  const { publicKey, privateKey } = generateKeyPairSync('ed25519')
  const pubPem = publicKey.export({ type: 'spki', format: 'pem' }).toString()
  return {
    keyId: 'test-ed25519-unit-1',
    pubPem,
    signEnvelope(envelope: Record<string, unknown>): string {
      return sign(null, Buffer.from(JSON.stringify(envelope), 'utf8'), privateKey).toString('base64')
    },
  }
}

afterEach(async () => {
  while (activeRuntimes.length > 0) {
    await activeRuntimes.pop()!.close()
  }
  while (tempDirs.length > 0) {
    rmSync(tempDirs.pop()!, { recursive: true, force: true })
  }
})

describe('ArkmeDesktopMiniAppRuntime security & contract', () => {
  it('isolates preview on a separate port, rejects top-level browser opening, enforces CSP & arkme.theme.v1, and requires explicit grants', async () => {
    const distDir = makeTempDir('arkme-mp-local-')
    writeSampleMiniApp(distDir, 3)

    const dshHostPort = 34567
    const runtime = new ArkmeDesktopMiniAppRuntime({
      extensionPost: vi.fn(async () => ({}) as never),
      runtimeInvoke: vi.fn(async () => ({ ok: true as const, result: {} })),
      currentUserId: async () => 1001,
      webPort: dshHostPort,
    })
    activeRuntimes.push(runtime)

    const session = await runtime.openLocal({ distDir })
    expect(session.grantsConfirmed).toBe(false)
    expect(session.storageSchemaVersion).toBe(3)

    // 1. Separate isolated origin port (never DSH host port)
    const parsed = new URL(session.previewUrl)
    expect(parsed.hostname).toBe('127.0.0.1')
    expect(Number(parsed.port)).toBeGreaterThan(0)
    expect(Number(parsed.port)).not.toBe(dshHostPort)

    // 2. Reject top-level browser navigation (`Sec-Fetch-Dest: document`)
    const topLevelRes = await fetch(session.previewUrl, { headers: { 'Sec-Fetch-Dest': 'document' } })
    expect(topLevelRes.status).toBe(403)

    // 3. Allow iframe fetch with strict CSP (no 'self' in connect-src) & arkme.theme.v1 tokens
    const iframeRes = await fetch(session.previewUrl, { headers: { 'Sec-Fetch-Dest': 'iframe' } })
    expect(iframeRes.status).toBe(200)
    const csp = iframeRes.headers.get('content-security-policy') ?? ''
    expect(csp).not.toContain("'self'")
    expect(csp).toContain(`frame-ancestors http://127.0.0.1:${dshHostPort} http://localhost:${dshHostPort}`)
    const html = await iframeRes.text()
    expect(html).toContain('--arkme-page:')
    expect(html).toContain('--arkme-primary-text:')
    expect(html).toContain('./__arkme_desktop_mp_bridge__.js')

    // 4. Before confirmGrants, bridge denies storage access
    const denied = await runtime.handleBridgeCall({
      sessionId: session.sessionId,
      envelope: { v: 1, type: 'request', id: 'r1', source: 'web', target: 'host', method: 'mp.storage.get', params: { keys: ['k'] } },
    })
    expect((denied.reply?.result as { ok: boolean; error: { code: string } }).ok).toBe(false)
    expect((denied.reply?.result as { error: { code: string } }).error.code).toBe('permission_denied')

    // 5. After confirmGrants, local storage works
    const granted = await runtime.confirmGrants({
      sessionId: session.sessionId,
      grants: [{ scope: 'storage:private', range: 'created_by_app' }],
    })
    expect(granted.grantsConfirmed).toBe(true)

    const setRes = await runtime.handleBridgeCall({
      sessionId: session.sessionId,
      envelope: { v: 1, type: 'request', id: 'r2', source: 'web', target: 'host', method: 'mp.storage.set', params: { items: { habit: 'done' } } },
    })
    expect((setRes.reply?.result as { ok: boolean }).ok).toBe(true)

    const getRes = await runtime.handleBridgeCall({
      sessionId: session.sessionId,
      envelope: { v: 1, type: 'request', id: 'r3', source: 'web', target: 'host', method: 'mp.storage.get', params: { keys: ['habit'] } },
    })
    expect((getRes.reply?.result as { data: { items: Record<string, string> } }).data.items.habit).toBe('done')
  })

  it('verifies Ed25519 signature on cloud packages, blocks unsigned/tampered packages, enforces confirmation gate for delete and >5 batch writes, and passes schema_version + commitMigration', async () => {
    const distDir = makeTempDir('arkme-mp-src-')
    const cacheDir = makeTempDir('arkme-mp-cache-')
    writeSampleMiniApp(distDir, 4)
    const packed = packMiniAppDirectoryToZip(distDir)
    const extId = 'mp-0123456789abcdef0123456789abcdef'
    const publishedAt = 1795435200000
    const signer = makeSignedKeyPair()
    const validSig = signer.signEnvelope({
      format_version: 4,
      artifact_kind: 'arkme-miniapp',
      extension_id: extId,
      version: '1.0.0',
      execution_model: 'arkme-miniapp-webview',
      artifact_sha256: packed.artifactSha256,
      manifest_sha256: packed.manifestSha256,
      published_at: publishedAt,
      signing_key_id: signer.keyId,
    })

    let returnBadSig = true
    const publishCalls: Array<{ endpoint: string; body: Record<string, unknown> }> = []
    const extensionPost = vi.fn(async (endpoint: string, body: Record<string, unknown>) => {
      publishCalls.push({ endpoint, body })
      if (endpoint === '/api/v1/extensions/resolve-install') {
        return {
          extension_id: extId,
          version: '1.0.0',
          artifact_kind: 'arkme-miniapp',
          artifact_url: 'https://cdn.example.test/miniapp.zip',
          artifact_sha256: packed.artifactSha256,
          manifest_sha256: packed.manifestSha256,
          published_at: publishedAt,
          signing_key_id: signer.keyId,
          signature: returnBadSig ? 'AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA==' : validSig,
          revoked: false,
        }
      }
      if (endpoint === '/api/v1/miniapps/grants/get') {
        throw Object.assign(new Error('not found'), { upstreamStatus: 404 })
      }
      if (endpoint === '/api/v1/miniapps/storage/set') {
        return { key_count: 1, total_bytes: 12, stored_schema_version: 4 }
      }
      if (endpoint === '/api/v1/miniapps/storage/migration/commit') {
        return { stored_schema_version: 4, key_count: 1, total_bytes: 12 }
      }
      return { ok: true }
    })
    const runtimeInvoke = vi.fn(async (body: Record<string, unknown>) => ({
      ok: true as const,
      result: { operation: body.operation_id, items: [] },
    }))
    const fakeFetch = vi.fn(async () => new Response(new Uint8Array(packed.zipBytes), { status: 200 }))

    const runtime = new ArkmeDesktopMiniAppRuntime({
      extensionPost: extensionPost as never,
      runtimeInvoke,
      currentUserId: async () => 42,
      webPort: 34567,
      trustedSigningKeys: { [signer.keyId]: signer.pubPem },
      cacheDirectory: cacheDir,
      fetchImpl: fakeFetch as unknown as typeof fetch,
    })
    activeRuntimes.push(runtime)

    // 1. Tampered Ed25519 signature MUST fail closed
    await expect(runtime.openCloud({ extensionId: extId })).rejects.toThrow('Ed25519')

    // 2. Valid Ed25519 signature succeeds WITHOUT auto-granting
    returnBadSig = false
    const session = await runtime.openCloud({ extensionId: extId })
    expect(session.grantsConfirmed).toBe(false)
    expect(publishCalls.some((c) => c.endpoint === '/api/v1/miniapps/grants/upsert-conditional')).toBe(false)

    // 3. Explicit user grant writes to server
    await runtime.confirmGrants({
      sessionId: session.sessionId,
      grants: [
        { scope: 'storage:private', range: 'created_by_app' },
        { scope: 'arrangement:write', range: 'created_by_app' },
        { scope: 'arrangement:delete', range: 'created_by_app' },
      ],
    })
    expect(publishCalls.some((c) => c.endpoint === '/api/v1/miniapps/grants/upsert-conditional')).toBe(true)

    // 4. Storage uses manifest schema_version=4 and real commitMigration endpoint
    await runtime.handleBridgeCall({
      sessionId: session.sessionId,
      envelope: { v: 1, type: 'request', id: 'st-1', source: 'web', target: 'host', method: 'mp.storage.set', params: { items: { a: '1' } } },
    })
    const setCall = publishCalls.find((c) => c.endpoint === '/api/v1/miniapps/storage/set')
    expect(setCall?.body.client_schema_version).toBe(4)

    await runtime.handleBridgeCall({
      sessionId: session.sessionId,
      envelope: { v: 1, type: 'request', id: 'st-2', source: 'web', target: 'host', method: 'mp.storage.commitMigration', params: { migration_token: 'mig_tok_1' } },
    })
    expect(publishCalls.some((c) => c.endpoint === '/api/v1/miniapps/storage/migration/commit' && c.body.migration_token === 'mig_tok_1')).toBe(true)

    // 5. arrangement.delete ALWAYS requires confirmation; zero backend calls before confirmation
    const delEnvelope = {
      v: 1, type: 'request', id: 'del-1', source: 'web', target: 'host',
      method: 'mp.data.arrangement.delete', params: { items: [{ arrangement_uid: 'arr_1', expected_status: 'following' }] },
    }
    const delGate = await runtime.handleBridgeCall({ sessionId: session.sessionId, envelope: delEnvelope })
    expect(delGate.requiresConfirmation).toBe(true)
    expect(delGate.confirmation?.isDestructive).toBe(true)
    expect(runtimeInvoke).not.toHaveBeenCalled()

    // Approving with the one-time token executes once; replaying the token is rejected back to confirmation
    const delApproved = await runtime.handleBridgeCall({
      sessionId: session.sessionId,
      envelope: delEnvelope,
      confirmationToken: delGate.confirmation!.token,
    })
    expect(delApproved.requiresConfirmation).toBeUndefined()
    expect((delApproved.reply?.result as { ok: boolean }).ok).toBe(true)
    expect(runtimeInvoke).toHaveBeenCalledTimes(1)

    const delReplay = await runtime.handleBridgeCall({
      sessionId: session.sessionId,
      envelope: delEnvelope,
      confirmationToken: delGate.confirmation!.token,
    })
    expect(delReplay.requiresConfirmation).toBe(true)
    expect(runtimeInvoke).toHaveBeenCalledTimes(1)

    // 6. arrangement.update with 6 items (> 5) requires confirmation
    const batch6 = await runtime.handleBridgeCall({
      sessionId: session.sessionId,
      envelope: {
        v: 1, type: 'request', id: 'upd-6', source: 'web', target: 'host',
        method: 'mp.data.arrangement.update',
        params: { items: [1, 2, 3, 4, 5, 6].map((n) => ({ arrangement_uid: `a_${n}`, version: 1 })) },
      },
    })
    expect(batch6.requiresConfirmation).toBe(true)
    expect(batch6.confirmation?.itemCount).toBe(6)
    expect(runtimeInvoke).toHaveBeenCalledTimes(1)
  })

  it('supports mp.collection.* under storage:private and never exposes mp.collection.clear', async () => {
    const extensionPost = vi.fn(async (endpoint: string) => {
      if (endpoint === '/api/v1/miniapps/grants/get') {
        throw Object.assign(new Error('not found'), { upstreamStatus: 404 })
      }
      if (endpoint === '/api/v1/miniapps/grants/upsert-conditional') {
        return { ok: true, grant_revision: 1 } as never
      }
      return {
        stored_schema_version: 2,
        latest_seq: 1,
        doc_count: 1,
        total_bytes: 16,
        results: [{ collection: 'expenses', doc_id: 'e1', status: 'applied', version: 1, seq: 1 }],
      } as never
    })
    const runtime = new ArkmeDesktopMiniAppRuntime({
      runtimeInvoke: vi.fn(async () => ({ ok: true as const, result: {} })),
      extensionPost,
      currentUserId: async () => 1001,
      webPort: 34568,
    })
    activeRuntimes.push(runtime)
    const distDir = makeTempDir('arkme-mp-col-')
    writeSampleMiniApp(distDir, 2)
    const session = await runtime.openLocal({ distDir, extensionId: 'mp-0123456789abcdef0123456789abcdef' })

    // Before grant confirmation -> permission_denied
    const denied = await runtime.handleBridgeCall({
      sessionId: session.sessionId,
      envelope: {
        v: 1, type: 'request', id: 'col-1', source: 'web', target: 'host',
        method: 'mp.collection.upsert',
        params: { items: [{ collection: 'expenses', doc_id: 'e1', payload: { amount: 42 } }] },
      },
    })
    expect((denied.reply?.result as { ok: boolean; error?: { code: string } })?.ok).toBe(false)
    expect((denied.reply?.result as { error?: { code: string } })?.error?.code).toBe('permission_denied')

    // Confirm storage:private grant -> upsert forwards to /api/v1/miniapps/collection/upsert
    await runtime.confirmGrants({
      sessionId: session.sessionId,
      grants: [
        { scope: 'storage:private', range: 'created_by_app' },
        { scope: 'arrangement:read', range: 'all' },
      ],
    })
    const ok = await runtime.handleBridgeCall({
      sessionId: session.sessionId,
      envelope: {
        v: 1, type: 'request', id: 'col-2', source: 'web', target: 'host',
        method: 'mp.collection.upsert',
        params: { items: [{ collection: 'expenses', doc_id: 'e1', payload: { amount: 42 } }] },
      },
    })
    expect((ok.reply?.result as { ok: boolean })?.ok).toBe(true)
    expect(extensionPost).toHaveBeenCalledWith(
      '/api/v1/miniapps/collection/upsert',
      expect.objectContaining({
        extension_id: 'mp-0123456789abcdef0123456789abcdef',
        client_schema_version: 2,
      }),
      expect.any(AbortSignal),
    )

    // mp.collection.clear MUST NOT be exposed to MiniApp bridge
    const clearAttempt = await runtime.handleBridgeCall({
      sessionId: session.sessionId,
      envelope: {
        v: 1, type: 'request', id: 'col-clear', source: 'web', target: 'host',
        method: 'mp.collection.clear',
        params: {},
      },
    })
    expect((clearAttempt.reply?.result as { ok: boolean })?.ok).toBe(false)
  })

  it('enforces media:* grants and returns bridge_unsupported (never method_not_found) on desktop preview for all 5 mp.media.* methods', async () => {
    const distDir = makeTempDir('arkme-mp-media-')
    mkdirSync(distDir, { recursive: true })
    writeFileSync(path.join(distDir, 'manifest.json'), JSON.stringify({
      format: 'arkme-miniapp',
      format_version: 1,
      name: '语音拍照记录',
      version: '1.0.0',
      min_bridge_version: '1.0.0',
      description: '测试桌面端 media 权限与降级契约',
      entry: 'index.html',
      icon: 'icon.png',
      storage: { schema_version: 1 },
      permissions: [
        { scope: 'media:pick', required: false, default_range: 'created_by_app', reason: '选取图片或视频' },
        { scope: 'media:camera', required: false, default_range: 'created_by_app', reason: '拍照或扫码' },
        { scope: 'media:microphone', required: false, default_range: 'created_by_app', reason: '录制语音' },
      ],
      allowed_external_urls: [],
    }))
    writeFileSync(path.join(distDir, 'index.html'), '<!doctype html><html><body>Media Test</body></html>')
    writeFileSync(path.join(distDir, 'icon.png'), Buffer.from(MINIAPP_PLACEHOLDER_ICON_PNG_BASE64, 'base64'))

    const runtime = new ArkmeDesktopMiniAppRuntime({
      extensionPost: vi.fn(async () => ({}) as never),
      runtimeInvoke: vi.fn(async () => ({ ok: true as const, result: {} })),
      currentUserId: async () => 1001,
      webPort: 34569,
    })
    activeRuntimes.push(runtime)
    const session = await runtime.openLocal({ distDir })

    const methods = [
      'mp.media.pickImage',
      'mp.media.pickVideo',
      'mp.media.takePhoto',
      'mp.media.scanCode',
      'mp.media.recordAudio',
    ] as const

    // 1. Before grant -> permission_denied for all 5
    for (const method of methods) {
      const denied = await runtime.handleBridgeCall({
        sessionId: session.sessionId,
        envelope: { v: 1, type: 'request', id: `deny-${method}`, source: 'web', target: 'host', method, params: {} },
      })
      const result = denied.reply?.result as { ok: boolean; error?: { code: string } }
      expect(result.ok).toBe(false)
      expect(result.error?.code).toBe('permission_denied')
    }

    // 2. Confirm all 3 media scopes -> deterministic bridge_unsupported with unsupported_on_desktop meta
    await runtime.confirmGrants({
      sessionId: session.sessionId,
      grants: [
        { scope: 'media:pick', range: 'created_by_app' },
        { scope: 'media:camera', range: 'created_by_app' },
        { scope: 'media:microphone', range: 'created_by_app' },
      ],
    })
    for (const method of methods) {
      const res = await runtime.handleBridgeCall({
        sessionId: session.sessionId,
        envelope: { v: 1, type: 'request', id: `unsup-${method}`, source: 'web', target: 'host', method, params: {} },
      })
      const result = res.reply?.result as { ok: boolean; error?: { code: string; message: string }; meta?: Record<string, unknown> }
      expect(result.ok).toBe(false)
      expect(result.error?.code).toBe('bridge_unsupported')
      expect(result.error?.message).toContain(method)
      expect(result.meta?.reason).toBe('unsupported_on_desktop')
      expect(result.meta?.platform).toBe('desktop-preview')
    }
  })

  it('guards waitCollectionChanges by session/grant state, clamps timeout, and forwards AbortSignal to events/wait', async () => {
    const extId = 'mp-fedcba9876543210fedcba9876543210'
    const extensionPost = vi.fn(async (endpoint: string) => {
      if (endpoint === '/api/v1/miniapps/grants/get') {
        throw Object.assign(new Error('not found'), { upstreamStatus: 404 })
      }
      if (endpoint === '/api/v1/miniapps/collection/events/wait') {
        return { changed: true, latest_seq: 9, collections: ['expenses'] }
      }
      return { ok: true }
    })
    const runtime = new ArkmeDesktopMiniAppRuntime({
      extensionPost: extensionPost as never,
      runtimeInvoke: vi.fn(async () => ({ ok: true as const, result: {} })),
      currentUserId: async () => 1001,
      webPort: 34570,
    })
    activeRuntimes.push(runtime)
    const distDir = makeTempDir('arkme-mp-wait-')
    writeSampleMiniApp(distDir, 1)

    // 1. Unknown session -> inactive, never hits upstream
    const missing = await runtime.waitCollectionChanges({ sessionId: 'missing', lastKnownSeq: 3 })
    expect(missing).toEqual({ changed: false, latest_seq: 3, active: false })
    expect(extensionPost).not.toHaveBeenCalled()

    // 2. Unconfirmed published session -> inactive, never hits upstream
    const session = await runtime.openLocal({ distDir, extensionId: extId })
    const beforeGrant = await runtime.waitCollectionChanges({ sessionId: session.sessionId, lastKnownSeq: 2 })
    expect(beforeGrant).toEqual({ changed: false, latest_seq: 2, active: false })
    expect(extensionPost).not.toHaveBeenCalled()

    // 3. Confirmed with storage:private -> forwards clamped timeout + AbortSignal
    await runtime.confirmGrants({
      sessionId: session.sessionId,
      grants: [
        { scope: 'storage:private', range: 'created_by_app' },
        { scope: 'arrangement:read', range: 'all' },
      ],
    })
    const ac = new AbortController()
    const res = await runtime.waitCollectionChanges({
      sessionId: session.sessionId,
      lastKnownSeq: 4,
      timeoutMs: 99_999,
      signal: ac.signal,
    })
    expect(res).toEqual({ changed: true, latest_seq: 9, collections: ['expenses'], active: true })
    expect(extensionPost).toHaveBeenCalledWith(
      '/api/v1/miniapps/collection/events/wait',
      expect.objectContaining({
        extension_id: extId,
        last_known_seq: 4,
        timeout_ms: 25_000,
      }),
      ac.signal,
    )
  })

  it('replays buffered data.changed events across injected desktop bridge AND bundled template SDK (MiniAppRuntimeClient) on delayed onHostEvent subscription', async () => {
    const distDir = makeTempDir('arkme-mp-sdk-replay-')
    writeSampleMiniApp(distDir, 1)
    const runtime = new ArkmeDesktopMiniAppRuntime({
      extensionPost: vi.fn(async () => ({}) as never),
      runtimeInvoke: vi.fn(async () => ({ ok: true as const, result: {} })),
      currentUserId: async () => 1001,
      webPort: 34571,
    })
    activeRuntimes.push(runtime)
    const session = await runtime.openLocal({ distDir })

    // Fetch real HTML served by desktop preview server and fetch the CSP-compliant external bridge script.
    const html = await (await fetch(session.previewUrl)).text()
    const srcMatch = html.match(/<script[^>]+src="([^"]+)"[^>]*><\/script>/)
    expect(srcMatch?.[1]).toBeTruthy()
    const injectedBridgeJS = await (await fetch(new URL(srcMatch![1], session.previewUrl))).text()
    expect(injectedBridgeJS).toContain('__ARKME_BRIDGE_RECEIVE__')

    // Generate real bundled SDK source from generateMiniAppTemplateFiles and transpile to CJS.
    const templateSdkTS = generateMiniAppTemplateFiles({ name: 'ReplayTest', description: 'test' })['src/sdk/mp.ts']!
    const templateSdkJS = ts.transpileModule(templateSdkTS, {
      compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020 },
    }).outputText

    // Build sandboxed iframe window with message event support.
    const messageHandlers: Array<(ev: { source: unknown; data: unknown }) => void> = []
    const parentWindow = { postMessage: vi.fn() }
    const fakeWindow: Record<string, unknown> = {
      parent: parentWindow,
      addEventListener: (name: string, fn: (ev: { source: unknown; data: unknown }) => void) => {
        if (name === 'message') messageHandlers.push(fn)
      },
      setTimeout,
      clearTimeout,
      TextEncoder,
      Promise,
    }
    fakeWindow.window = fakeWindow
    const mod = { exports: {} as Record<string, unknown> }
    const sandbox: Record<string, unknown> = {
      window: fakeWindow,
      self: fakeWindow,
      document: { documentElement: { style: { setProperty: () => {} } } },
      setTimeout,
      clearTimeout,
      TextEncoder,
      Promise,
      console,
      exports: mod.exports,
      module: mod,
    }
    const ctx = vm.createContext(sandbox)

    // 1. Run injected desktop bridge script first.
    vm.runInContext(injectedBridgeJS, ctx)

    // 2. Host posts data.changed #1 BEFORE template SDK registers window.__ARKME_BRIDGE_RECEIVE__.
    for (const fn of messageHandlers) {
      fn({
        source: parentWindow,
        data: {
          __arkme_miniapp_bridge_res__: true,
          sessionId: session.sessionId,
          reply: {
            v: 1, type: 'event', source: 'host', target: 'web', event: 'data.changed',
            payload: { category: 'collection', collections: ['expenses'], entity_uids: ['expenses'], latest_seq: 10 },
          },
        },
      })
    }

    // 3. Load bundled template SDK (registers window.__ARKME_BRIDGE_RECEIVE__ setter -> receives #1 into SDK buffer).
    vm.runInContext(templateSdkJS, ctx)
    const sdkExports = (sandbox.module as { exports: Record<string, unknown> }).exports as {
      onHostEvent: (event: string, fn: (payload: Record<string, unknown>) => void) => () => void
    }

    // 4. Host posts collection #2 AND arrangement change AFTER SDK loaded but BEFORE onHostEvent('data.changed').
    for (const fn of messageHandlers) {
      fn({
        source: parentWindow,
        data: {
          __arkme_miniapp_bridge_res__: true,
          sessionId: session.sessionId,
          reply: {
            v: 1, type: 'event', source: 'host', target: 'web', event: 'data.changed',
            payload: { category: 'collection', collections: ['notes'], entity_uids: ['notes'], latest_seq: 12 },
          },
        },
      })
      fn({
        source: parentWindow,
        data: {
          __arkme_miniapp_bridge_res__: true,
          sessionId: session.sessionId,
          reply: {
            v: 1, type: 'event', source: 'host', target: 'web', event: 'data.changed',
            payload: { category: 'arrangement', entity_uids: ['arr_1'] },
          },
        },
      })
    }

    // 5. Delayed subscription via bundled SDK's onHostEvent MUST receive separate replayed categories!
    const sdkReceived: Array<Record<string, unknown>> = []
    sdkExports.onHostEvent('data.changed', (payload) => { sdkReceived.push(payload) })
    await Promise.resolve()
    await Promise.resolve()

    expect(sdkReceived).toHaveLength(2)
    expect(sdkReceived[0]).toMatchObject({ category: 'collection', collections: ['expenses', 'notes'], latest_seq: 12 })
    expect(sdkReceived[1]).toEqual({ category: 'arrangement', entity_uids: ['arr_1'] })
  })

  it('delegates mp.data.person.resolve to resolvePeople with person:read scope', async () => {
    const dir = makeTempDir('arkme-mp-person-')
    writeSampleMiniApp(dir)
    writeFileSync(path.join(dir, 'manifest.json'), JSON.stringify({
      format: 'arkme-miniapp',
      format_version: 1,
      name: '人物解析测试',
      version: '1.0.0',
      min_bridge_version: '1.0.0',
      description: '验证 person:read 委托',
      entry: 'index.html',
      icon: 'icon.png',
      permissions: [{ scope: 'person:read', required: true, default_range: 'all', reason: '解析可见人物' }],
      allowed_external_urls: [],
    }))
    const invoked: Array<{ operation_id: string; input: Record<string, unknown> }> = []
    const runtime = new ArkmeDesktopMiniAppRuntime({
      webPort: 18123,
      currentUserId: async () => 101,
      extensionPost: async (endpoint: string) => {
        if (endpoint === '/api/v1/miniapps/grants/get') throw Object.assign(new Error('not found'), { upstreamStatus: 404 })
        return {} as never
      },
      runtimeInvoke: async (params) => {
        invoked.push({
          operation_id: String(params.operation_id ?? ''),
          input: (params.input as Record<string, unknown>) ?? {},
        })
        return {
          ok: true as const,
          result: {
            items: [{
              item_id: 'p1',
              candidates: [{ user_ref: 'usr_v1_0123456789abcdef0123456789abcdef', display_name: '张三', relationships: ['contact'] }],
              has_more: false,
            }],
          },
        }
      },
    })
    activeRuntimes.push(runtime)
    const session = await runtime.openLocal({
      distDir: dir,
      extensionId: 'mp-0123456789abcdef0123456789abcdef',
    })
    await runtime.confirmGrants({
      sessionId: session.sessionId,
      grants: [{ scope: 'person:read', range: 'all' }],
    })
    const res = await runtime.handleBridgeCall({
      sessionId: session.sessionId,
      envelope: {
        v: 1,
        type: 'request',
        id: 'req-person-1',
        source: 'web',
        target: 'host',
        method: 'mp.data.person.resolve',
        params: { items: [{ item_id: 'p1', query: '张三', limit: 5 }] },
      },
    })
    expect((res.reply?.result as { ok: boolean }).ok).toBe(true)
    expect(invoked).toHaveLength(1)
    expect(invoked[0]).toEqual({
      operation_id: 'resolvePeople',
      input: { items: [{ item_id: 'p1', query: '张三', limit: 5 }] },
    })

    // Non-'all' ranges for person:read MUST be rejected by confirmGrants.
    await expect(runtime.confirmGrants({
      sessionId: session.sessionId,
      grants: [{ scope: 'person:read', range: 'created_by_app' }],
    })).rejects.toThrow('person:read')
    await expect(runtime.confirmGrants({
      sessionId: session.sessionId,
      grants: [{ scope: 'person:read', range: 'topics', allowed_topic_uids: ['t1'] }],
    })).rejects.toThrow('person:read')
  })

  it('enforces explicit default_range="all" for person:read across validator and self-heal', () => {
    const baseManifest = {
      format: 'arkme-miniapp',
      format_version: 1,
      name: '人物权限校验',
      version: '1.0.0',
      min_bridge_version: '1.0.0',
      description: '验证 person:read 必须声明 all 范围',
      entry: 'index.html',
      icon: 'icon.png',
      allowed_external_urls: [],
    }
    for (const badRange of [undefined, 'created_by_app', 'topics']) {
      const perm: Record<string, unknown> = { scope: 'person:read', required: true, reason: '解析可见人物信息' }
      if (badRange !== undefined) perm.default_range = badRange
      const res = validateMiniAppManifest({ ...baseManifest, permissions: [perm] })
      expect(res.errors.some((e) => e.code === 'manifest_permission_range')).toBe(true)
    }
    const okRes = validateMiniAppManifest({
      ...baseManifest,
      permissions: [{ scope: 'person:read', required: true, default_range: 'all', reason: '解析可见人物信息' }],
    })
    expect(okRes.errors).toEqual([])

    // Self-heal auto-declares undeclared person:read with default_range="all" AND repairs wrong default_range.
    const dir = makeTempDir('arkme-mp-person-heal-')
    writeSampleMiniApp(dir)
    const manifestPath = path.join(dir, 'manifest.json')
    writeFileSync(manifestPath, JSON.stringify({ ...baseManifest, permissions: [] }))
    writeFileSync(path.join(dir, 'index.html'), '<!doctype html><html><body><script type="module" src="./app.js"></script></body></html>')
    writeFileSync(path.join(dir, 'app.js'), 'window.mp.data.person.resolve({ items: [{ item_id: "1", query: "张三" }] });')
    const report1 = verifyMiniAppDirectory(dir)
    expect(report1.ok).toBe(false)
    const fixed1 = applyDeterministicManifestFixes(manifestPath, report1)
    expect(fixed1).toContain('undeclared_permission')
    const healed1 = JSON.parse(readFileSync(manifestPath, 'utf8')) as { permissions: Array<{ scope: string; default_range?: string }> }
    expect(healed1.permissions.find((p) => p.scope === 'person:read')?.default_range).toBe('all')
    expect(verifyMiniAppDirectory(dir).ok).toBe(true)

    // Repair existing person:read with invalid created_by_app range.
    writeFileSync(manifestPath, JSON.stringify({
      ...baseManifest,
      permissions: [{ scope: 'person:read', required: true, default_range: 'created_by_app', reason: '解析可见人物信息' }],
    }))
    const report2 = verifyMiniAppDirectory(dir)
    expect(report2.ok).toBe(false)
    const fixed2 = applyDeterministicManifestFixes(manifestPath, report2)
    expect(fixed2).toContain('manifest_permission_range')
    expect(verifyMiniAppDirectory(dir).ok).toBe(true)
  })

  it('exposes Tier-0 mp.device.haptic, mp.audio.playSfx, and mp.local.* in desktop preview bridge without TypeError (F1)', async () => {
    const distDir = makeTempDir('arkme-mp-tier0-')
    writeSampleMiniApp(distDir)
    const runtime = new ArkmeDesktopMiniAppRuntime({
      extensionPost: vi.fn(async () => ({}) as never),
      runtimeInvoke: vi.fn(async () => ({ ok: true as const, result: {} })),
      currentUserId: async () => 1001,
      webPort: 34568,
    })
    activeRuntimes.push(runtime)
    const session = await runtime.openLocal({ distDir })

    // Fetch live injected desktop bridge JS and execute it in a sandboxed VM window.
    const bridgeUrl = new URL('./__arkme_desktop_mp_bridge__.js', session.previewUrl).toString()
    const bridgeRes = await fetch(bridgeUrl, { headers: { 'Sec-Fetch-Dest': 'script' } })
    expect(bridgeRes.status).toBe(200)
    const bridgeJs = await bridgeRes.text()

    const listeners: Array<(ev: { source: unknown; data: unknown }) => void> = []
    const observedPayloadSizes: number[] = []
    const HOST_REQUEST_LIMIT_BYTES = 300 * 1024
    const sandboxWindow: Record<string, unknown> = {
      addEventListener: (_type: string, fn: (ev: { source: unknown; data: unknown }) => void) => listeners.push(fn),
      parent: {
        postMessage: (msg: { __arkme_miniapp_bridge_req__?: boolean; envelope?: Record<string, unknown> }) => {
          if (msg?.__arkme_miniapp_bridge_req__ && msg.envelope) {
            const wireBytes = Buffer.byteLength(JSON.stringify(msg.envelope), 'utf8')
            observedPayloadSizes.push(wireBytes)
            expect(wireBytes).toBeLessThan(HOST_REQUEST_LIMIT_BYTES)
            void runtime.handleBridgeCall({
              sessionId: session.sessionId,
              envelope: msg.envelope,
            }).then((res) => {
              if (res.reply) {
                for (const fn of listeners) fn({ source: sandboxWindow.parent, data: { __arkme_miniapp_bridge_res__: true, sessionId: session.sessionId, reply: res.reply } })
              }
            })
          }
        },
      },
    }
    sandboxWindow.window = sandboxWindow
    vm.runInNewContext(bridgeJs, {
      window: sandboxWindow,
      Promise,
      TextEncoder,
      setTimeout,
      clearTimeout,
      Date,
      Math,
      JSON,
      Object,
      Array,
      String,
    })

    const mp = sandboxWindow.mp as {
      device: { haptic: (p: { style: string }) => Promise<{ ok: boolean; supported: boolean }> }
      audio: { playSfx: (p: { preset: string }) => Promise<{ ok: boolean; supported: boolean }> }
      local: {
        set: (p: string | { items: Record<string, string> }, v?: string) => Promise<{ key_count: number; bytes_used: number; max_bytes: number; max_keys: number }>
        get: (p: string | string[] | { keys: string[] }) => Promise<{ items: Record<string, string | null> }>
        listKeys: () => Promise<{ keys: string[]; key_count: number; bytes_used: number }>
        getMeta: () => Promise<{ key_count: number; bytes_used: number; max_bytes: number; max_keys: number }>
        remove: (p: string | string[]) => Promise<{ key_count: number; bytes_used: number }>
        clear: () => Promise<{ cleared: boolean; key_count: number; bytes_used: number }>
      }
    }
    expect(await mp.device.haptic({ style: 'light' })).toEqual({ ok: true, supported: false })
    expect(await mp.audio.playSfx({ preset: 'tap' })).toEqual({ ok: true, supported: false })

    // F3: Exact iOS return contract parity (bytes_used / max_bytes / max_keys, no total_bytes or has_more)
    const setRes = await mp.local.set('streak', '7')
    expect(setRes).toEqual({ key_count: 1, bytes_used: 7, max_bytes: 2 * 1024 * 1024, max_keys: 500 })
    expect((await mp.local.get('streak')).items.streak).toBe('7')
    const listRes = await mp.local.listKeys()
    expect(listRes).toEqual({ keys: ['streak'], key_count: 1, bytes_used: 7 })
    expect('has_more' in listRes).toBe(false)
    const metaRes = await mp.local.getMeta()
    expect(metaRes).toEqual({ key_count: 1, bytes_used: 7, max_bytes: 2 * 1024 * 1024, max_keys: 500 })
    expect('total_bytes' in metaRes).toBe(false)

    // F2: Multi-key large write (10 x 60 KiB = 600 KiB) transparently chunks into <= 192 KiB batches (< 300 KiB host limit)
    const bigItems: Record<string, string> = {}
    const chunkVal = 'x'.repeat(60 * 1024)
    for (let i = 0; i < 10; i++) bigItems[`k_${i}`] = chunkVal
    const beforeCount = observedPayloadSizes.length
    const bigSetRes = await mp.local.set({ items: bigItems })
    expect(bigSetRes.key_count).toBe(11)
    expect(observedPayloadSizes.length - beforeCount).toBeGreaterThanOrEqual(4)
    // Transparent split-on-payload_too_large when reading all 10 large keys at once
    const bigGetRes = await mp.local.get(Object.keys(bigItems))
    expect(Object.keys(bigGetRes.items)).toHaveLength(10)
    expect(bigGetRes.items.k_9?.length).toBe(60 * 1024)

    // F1: Atomic quota & validation enforcement (single value > 64 KiB, > 2 MiB cumulative, > 500 keys)
    await expect(mp.local.set('too_big', 'a'.repeat(64 * 1024 + 1))).rejects.toMatchObject({ code: 'payload_too_large' })
    expect((await mp.local.get('too_big')).items.too_big).toBeNull()

    // Fill close to 2 MiB then push over 2 MiB atomically — rejected write must leave existing keys untouched
    const moreItems: Record<string, string> = {}
    for (let i = 10; i < 36; i++) moreItems[`k_${i}`] = 'y'.repeat(63 * 1024)
    await expect(mp.local.set({ items: moreItems })).rejects.toMatchObject({ code: 'quota_exceeded' })
    expect((await mp.local.getMeta()).bytes_used).toBeLessThanOrEqual(2 * 1024 * 1024)
    expect((await mp.local.get('streak')).items.streak).toBe('7')

    expect((await mp.local.clear())).toEqual({ cleared: true, key_count: 0, bytes_used: 0 })

    // Exceed 500-key quota cleanly rejected atomically
    const many500: Record<string, string> = {}
    for (let i = 0; i < 500; i++) many500[`m_${i}`] = '1'
    expect((await mp.local.set({ items: many500 })).key_count).toBe(500)
    await expect(mp.local.set('m_500', '1')).rejects.toMatchObject({ code: 'quota_exceeded' })
    expect((await mp.local.getMeta()).key_count).toBe(500)
    expect((await mp.local.remove('m_0')).key_count).toBe(499)
    expect((await mp.local.clear())).toEqual({ cleared: true, key_count: 0, bytes_used: 0 })
  })

  it('pullCloudBundle verifies Ed25519 + SHA-256, extracts safely, enforces overwrite guard, and preserves existing dir on tampered signature', async () => {
    const srcDir = makeTempDir('arkme-mp-pull-src-')
    writeSampleMiniApp(srcDir, 3)
    const packed = packMiniAppDirectoryToZip(srcDir)
    const extId = 'mp-abcdef0123456789abcdef0123456789'
    const publishedAt = 1795435200000
    const signer = makeSignedKeyPair()
    const validSig = signer.signEnvelope({
      format_version: 4,
      artifact_kind: 'arkme-miniapp',
      extension_id: extId,
      version: '1.0.0',
      execution_model: 'arkme-miniapp-webview',
      artifact_sha256: packed.artifactSha256,
      manifest_sha256: packed.manifestSha256,
      published_at: publishedAt,
      signing_key_id: signer.keyId,
    })

    let tamperSignature = false
    const runtime = new ArkmeDesktopMiniAppRuntime({
      extensionPost: vi.fn(async () => ({
        extension_id: extId,
        version: '1.0.0',
        artifact_kind: 'arkme-miniapp',
        artifact_url: 'https://cdn.example.com/miniapp.zip',
        artifact_sha256: packed.artifactSha256,
        manifest_sha256: packed.manifestSha256,
        published_at: publishedAt,
        signing_key_id: signer.keyId,
        signature: tamperSignature ? 'AAAA' : validSig,
      }) as never),
      runtimeInvoke: vi.fn(async () => ({ ok: true as const, result: {} })),
      currentUserId: async () => 1001,
      webPort: 34567,
      trustedSigningKeys: { [signer.keyId]: signer.pubPem },
      fetchImpl: (async () => new Response(new Uint8Array(packed.zipBytes), { status: 200 })) as typeof fetch,
    })
    activeRuntimes.push(runtime)

    const wsDir = makeTempDir('arkme-mp-pull-dest-')
    const targetDir = path.join(wsDir, '.arkme-miniapps', extId)

    // 1. Clean pull succeeds and extracts verified bundle
    const pulled = await runtime.pullCloudBundle({ extensionId: extId, destDir: targetDir })
    expect(pulled.extensionId).toBe(extId)
    expect(pulled.version).toBe('1.0.0')
    expect(pulled.files).toEqual(expect.arrayContaining(['manifest.json', 'index.html', 'icon.png']))
    expect(pulled.manifest.name).toBe('习惯打卡')
    expect(readFileSync(path.join(targetDir, 'index.html'), 'utf8')).toContain('Hello MiniApp')

    // 2. Second pull without overwrite fails safely without wiping local edits
    writeFileSync(path.join(targetDir, 'local-edit.txt'), 'keep-me')
    await expect(runtime.pullCloudBundle({ extensionId: extId, destDir: targetDir })).rejects.toThrow(/非空/)
    expect(readFileSync(path.join(targetDir, 'local-edit.txt'), 'utf8')).toBe('keep-me')

    // 3. Tampered signature with overwrite=true fails BEFORE touching existing targetDir
    tamperSignature = true
    await expect(runtime.pullCloudBundle({ extensionId: extId, destDir: targetDir, overwrite: true })).rejects.toThrow(/签名校验失败/)
    expect(readFileSync(path.join(targetDir, 'local-edit.txt'), 'utf8')).toBe('keep-me')

    // 4. Valid signature with overwrite=true replaces atomically
    tamperSignature = false
    const repulled = await runtime.pullCloudBundle({ extensionId: extId, destDir: targetDir, overwrite: true })
    expect(repulled.version).toBe('1.0.0')
    expect(readFileSync(path.join(targetDir, 'index.html'), 'utf8')).toContain('Hello MiniApp')

    // 5. Large valid bundle between 6 MiB and 12 MiB (matches ARKME_MINIAPP_LIMITS.maxExtractedBytes = 12 MiB)
    const bigSrcDir = makeTempDir('arkme-mp-pull-big-src-')
    writeSampleMiniApp(bigSrcDir, 3)
    writeFileSync(path.join(bigSrcDir, 'big-bundle.js'), '// '.concat('a'.repeat(7 * 1024 * 1024)))
    const bigPacked = packMiniAppDirectoryToZip(bigSrcDir)
    const bigSig = signer.signEnvelope({
      format_version: 4,
      artifact_kind: 'arkme-miniapp',
      extension_id: extId,
      version: '2.0.0',
      execution_model: 'arkme-miniapp-webview',
      artifact_sha256: bigPacked.artifactSha256,
      manifest_sha256: bigPacked.manifestSha256,
      published_at: publishedAt,
      signing_key_id: signer.keyId,
    })
    const bigRuntime = new ArkmeDesktopMiniAppRuntime({
      extensionPost: vi.fn(async () => ({
        extension_id: extId,
        version: '2.0.0',
        artifact_kind: 'arkme-miniapp',
        artifact_url: 'https://cdn.example.com/big-miniapp.zip',
        artifact_sha256: bigPacked.artifactSha256,
        manifest_sha256: bigPacked.manifestSha256,
        published_at: publishedAt,
        signing_key_id: signer.keyId,
        signature: bigSig,
      }) as never),
      runtimeInvoke: vi.fn(async () => ({ ok: true as const, result: {} })),
      currentUserId: async () => 1001,
      webPort: 34568,
      trustedSigningKeys: { [signer.keyId]: signer.pubPem },
      fetchImpl: (async () => new Response(new Uint8Array(bigPacked.zipBytes), { status: 200 })) as typeof fetch,
    })
    activeRuntimes.push(bigRuntime)
    const bigTarget = path.join(wsDir, '.arkme-miniapps', 'big-out')
    const bigPulled = await bigRuntime.pullCloudBundle({ extensionId: extId, version: '2.0.0', destDir: bigTarget })
    expect(bigPulled.files).toContain('big-bundle.js')
    expect(readFileSync(path.join(bigTarget, 'big-bundle.js'), 'utf8').length).toBeGreaterThan(7 * 1024 * 1024)
  })

  it('preserves range="conversation" during cloud preview grant confirmation and returns unmounted preview context', async () => {
    const signer = makeSignedKeyPair()
    const extId = 'mp-cccccccccccccccccccccccccccccccc'
    const srcDir = makeTempDir('arkme-mp-conv-src-')
    writeSampleMiniApp(srcDir, 1)
    const baseManifest = JSON.parse(readFileSync(path.join(srcDir, 'manifest.json'), 'utf8')) as Record<string, unknown>
    writeFileSync(
      path.join(srcDir, 'manifest.json'),
      JSON.stringify({
        ...baseManifest,
        name: '群待办认领板',
        description: '群聊底部协同待办小程序',
        permissions: [
          { scope: 'conversation:mount', required: true, default_range: 'conversation', reason: '挂载到所选对话底部' },
          { scope: 'conversation:state', required: true, default_range: 'conversation', reason: '同步对话成员待办' },
        ],
        conversation: {
          supported_kinds: ['direct', 'group'],
          default_mount_mode: 'selected',
          collections: { items: { write_policy: 'any_member', delete_policy: 'creator_or_group_owner' } },
        },
      }),
    )
    const packed = packMiniAppDirectoryToZip(srcDir)
    const sig = signer.signEnvelope({
      format_version: 4,
      artifact_kind: 'arkme-miniapp',
      extension_id: extId,
      version: '1.0.0',
      execution_model: 'arkme-miniapp-webview',
      artifact_sha256: packed.artifactSha256,
      manifest_sha256: packed.manifestSha256,
      published_at: 1700000000000,
      signing_key_id: signer.keyId,
    })

    let upsertedGrants: unknown = null
    const extensionPost = vi.fn(async (apiPath: string, body: Record<string, unknown>) => {
      if (apiPath === '/api/v1/extensions/resolve-install') {
        return {
          extension_id: extId,
          version: '1.0.0',
          artifact_kind: 'arkme-miniapp',
          artifact_url: 'https://cdn.example.com/conv.zip',
          artifact_sha256: packed.artifactSha256,
          manifest_sha256: packed.manifestSha256,
          published_at: 1700000000000,
          signing_key_id: signer.keyId,
          signature: sig,
        } as never
      }
      if (apiPath === '/api/v1/miniapps/grants/get') {
        throw Object.assign(new Error('not found'), { upstreamStatus: 404 })
      }
      if (apiPath === '/api/v1/miniapps/grants/upsert-conditional') {
        upsertedGrants = body.grants
        return { ok: true, grant_revision: 1 } as never
      }
      return { ok: true } as never
    })

    const runtime = new ArkmeDesktopMiniAppRuntime({
      extensionPost,
      runtimeInvoke: vi.fn(async () => ({ ok: true as const, result: {} })),
      currentUserId: async () => 1001,
      webPort: 34569,
      trustedSigningKeys: { [signer.keyId]: signer.pubPem },
      fetchImpl: (async () => new Response(new Uint8Array(packed.zipBytes), { status: 200 })) as typeof fetch,
      cacheDirectory: makeTempDir('arkme-mp-conv-cache-'),
      persistGrantsToDisk: true,
    })
    activeRuntimes.push(runtime)

    const session = await runtime.openCloud({ extensionId: extId })
    expect(session.permissions.map((p) => p.default_range)).toEqual(['conversation', 'conversation'])

    await expect(
      runtime.confirmGrants({
        sessionId: session.sessionId,
        grants: [
          { scope: 'conversation:mount', range: 'all' },
          { scope: 'conversation:state', range: 'conversation' },
        ],
      }),
    ).rejects.toThrow(/range="conversation"/)

    const confirmed = await runtime.confirmGrants({
      sessionId: session.sessionId,
      grants: [
        { scope: 'conversation:mount', range: 'conversation' },
        { scope: 'conversation:state', range: 'conversation' },
      ],
    })
    expect(confirmed.grantsConfirmed).toBe(true)
    expect(upsertedGrants).toEqual([
      { scope: 'conversation:mount', range: 'conversation' },
      { scope: 'conversation:state', range: 'conversation' },
    ])

    const ctxRes = await runtime.handleBridgeCall({
      sessionId: session.sessionId,
      envelope: { v: 1, type: 'request', id: 'c-ctx', source: 'web', target: 'host', method: 'mp.conversation.getContext', params: {} },
    })
    const ctxPayload = ctxRes.reply?.result as { ok: boolean; data: Record<string, unknown> }
    expect(ctxPayload.ok).toBe(true)
    expect(ctxPayload.data).toMatchObject({
      mounted_in_conversation: false,
      space_id: '',
    })

    const unsupportedRes = await runtime.handleBridgeCall({
      sessionId: session.sessionId,
      envelope: { v: 1, type: 'request', id: 'c-query', source: 'web', target: 'host', method: 'mp.conversation.collection.query', params: { collection: 'items' } },
    })
    const errCode =
      (unsupportedRes.reply?.error as { code?: string } | undefined)?.code ??
      (unsupportedRes.reply?.result as { error?: { code?: string } } | undefined)?.error?.code
    expect(errCode).toBe('bridge_unsupported')
  })

  it('triggers one_time_social on zero-permission public community MiniApp first open, persists ack across restarts, and auto-opens subsequent public apps', async () => {
    const signer = makeSignedKeyPair()
    const cacheDirectory = makeTempDir('arkme-mp-social-ack-cache-')

    const makeZeroPermApp = async (extId: string, name: string) => {
      const appDir = makeTempDir(`arkme-mp-zero-${extId.slice(0, 8)}-`)
      mkdirSync(appDir, { recursive: true })
      writeFileSync(path.join(appDir, 'manifest.json'), JSON.stringify({
        format: 'arkme-miniapp',
        format_version: 1,
        name,
        version: '1.0.0',
        min_bridge_version: '1.0.0',
        description: '零权限公开社区小程序测试',
        entry: 'index.html',
        icon: 'icon.png',
        storage: { schema_version: 1 },
        permissions: [],
        allowed_external_urls: [],
      }))
      writeFileSync(path.join(appDir, 'index.html'), '<!doctype html><html><body><h1>ZeroPerm</h1></body></html>')
      writeFileSync(path.join(appDir, 'icon.png'), Buffer.from(MINIAPP_PLACEHOLDER_ICON_PNG_BASE64, 'base64'))
      const packed = packMiniAppDirectoryToZip(appDir)
      const sig = signer.signEnvelope({
        format_version: 4,
        artifact_kind: 'arkme-miniapp',
        extension_id: extId,
        version: '1.0.0',
        execution_model: 'arkme-miniapp-webview',
        artifact_sha256: packed.artifactSha256,
        manifest_sha256: packed.manifestSha256,
        published_at: 1700000000000,
        signing_key_id: signer.keyId,
      })
      return { extId, packed, sig }
    }

    const appA = await makeZeroPermApp('mp-10101010101010101010101010101010', '公开趣味小工具A')
    const appB = await makeZeroPermApp('mp-20202020202020202020202020202020', '公开趣味小工具B')
    const appsById = new Map([
      [appA.extId, appA],
      [appB.extId, appB],
    ])

    const makeRuntime = (port: number) => {
      const extensionPost = vi.fn(async (apiPath: string, body: Record<string, unknown>) => {
        if (apiPath === '/api/v1/extensions/resolve-install') {
          const target = appsById.get(String(body.extension_id))!
          return {
            extension_id: target.extId,
            version: '1.0.0',
            artifact_kind: 'arkme-miniapp',
            artifact_url: `https://cdn.example.com/${target.extId}.zip`,
            artifact_sha256: target.packed.artifactSha256,
            manifest_sha256: target.packed.manifestSha256,
            published_at: 1700000000000,
            signing_key_id: signer.keyId,
            signature: target.sig,
            visibility: 'public',
            first_party_official: false,
            open_policy: {
              policy_version: 'v2',
              mode: 'direct_auto',
              reason: 'public_l1_sandbox',
              redline_safe: true,
              auto_grants: [],
            },
          } as never
        }
        if (apiPath === '/api/v1/miniapps/grants/get') throw Object.assign(new Error('not found'), { upstreamStatus: 404 })
        return { ok: true } as never
      })
      const runtime = new ArkmeDesktopMiniAppRuntime({
        extensionPost,
        runtimeInvoke: vi.fn(async () => ({ ok: true as const, result: {} })),
        currentUserId: async () => 2048,
        webPort: port,
        trustedSigningKeys: { [signer.keyId]: signer.pubPem },
        fetchImpl: (async (url: string | URL) => {
          const id = String(url).includes(appB.extId) ? appB.extId : appA.extId
          return new Response(new Uint8Array(appsById.get(id)!.packed.zipBytes), { status: 200 })
        }) as typeof fetch,
        cacheDirectory,
        persistGrantsToDisk: true,
      })
      activeRuntimes.push(runtime)
      return runtime
    }

    // 1. First open of zero-permission public community MiniApp must show one_time_social
    const rt1 = makeRuntime(34570)
    const firstA = await rt1.openCloud({ extensionId: appA.extId })
    expect(firstA.grantsConfirmed).toBe(false)
    expect(firstA.openPlanMode).toBe('one_time_social')

    // 2. Confirming with empty grants & acknowledgePublicSocial=true persists account-level ack
    const confirmedA = await rt1.confirmGrants({
      sessionId: firstA.sessionId,
      grants: [],
      acknowledgePublicSocial: true,
    })
    expect(confirmedA.grantsConfirmed).toBe(true)

    // 3. Reopening appA and opening a brand-new public community appB both open directly
    const reopenA = await rt1.openCloud({ extensionId: appA.extId })
    expect(reopenA.grantsConfirmed).toBe(true)
    expect(reopenA.openPlanMode).not.toBe('one_time_social')

    const openB = await rt1.openCloud({ extensionId: appB.extId })
    expect(openB.grantsConfirmed).toBe(true)
    expect(openB.openPlanMode).not.toBe('one_time_social')

    // 4. Reconstructing runtime from disk recovers persisted publicSocialAckUserIds
    await rt1.close()
    const rt2 = makeRuntime(34571)
    const afterRestartB = await rt2.openCloud({ extensionId: appB.extId })
    expect(afterRestartB.grantsConfirmed).toBe(true)
    expect(afterRestartB.openPlanMode).not.toBe('one_time_social')
  })

  it('serves static assets, HTML entry, HEAD, and 404 asynchronously via fs.promises without blocking on sync FS', async () => {
    const distDir = makeTempDir('arkme-mp-async-assets-')
    writeSampleMiniApp(distDir, 1)
    writeFileSync(path.join(distDir, 'app.js'), 'console.log("ok")')
    const runtime = new ArkmeDesktopMiniAppRuntime({
      extensionPost: vi.fn(async () => ({}) as never),
      runtimeInvoke: vi.fn(async () => ({ ok: true as const, result: {} })),
      currentUserId: async () => 1002,
      webPort: 34572,
    })
    activeRuntimes.push(runtime)
    const session = await runtime.openLocal({ distDir })
    const baseUrl = session.previewUrl.replace(/index\.html.*$/, '')

    const jsRes = await fetch(`${baseUrl}app.js`)
    expect(jsRes.status).toBe(200)
    expect(jsRes.headers.get('content-type')).toContain('javascript')
    expect(await jsRes.text()).toBe('console.log("ok")')

    const headRes = await fetch(`${baseUrl}app.js`, { method: 'HEAD' })
    expect(headRes.status).toBe(200)
    expect(await headRes.text()).toBe('')

    const missingRes = await fetch(`${baseUrl}does-not-exist.js`)
    expect(missingRes.status).toBe(404)
  })

  it('serializes concurrent pullCloudBundle calls to the same destDir and returns each call its own verified manifest', async () => {
    const extId = 'mp-abcdef0123456789abcdef0123456789'
    const publishedAt = 1795435200000
    const signer = makeSignedKeyPair()
    const makePkg = (version: string, name: string) => {
      const dir = makeTempDir(`arkme-mp-conc-${version}-`)
      writeSampleMiniApp(dir, 1)
      const manifestPath = path.join(dir, 'manifest.json')
      const manifest = JSON.parse(readFileSync(manifestPath, 'utf8'))
      manifest.version = version
      manifest.name = name
      writeFileSync(manifestPath, JSON.stringify(manifest))
      const packed = packMiniAppDirectoryToZip(dir)
      const sig = signer.signEnvelope({
        format_version: 4, artifact_kind: 'arkme-miniapp', extension_id: extId, version,
        execution_model: 'arkme-miniapp-webview', artifact_sha256: packed.artifactSha256,
        manifest_sha256: packed.manifestSha256, published_at: publishedAt, signing_key_id: signer.keyId,
      })
      return { version, name, packed, sig }
    }
    const v1 = makePkg('1.0.0', '应用一')
    const v2 = makePkg('2.0.0', '应用二')
    const byVersion = new Map([[v1.version, v1], [v2.version, v2]])
    const runtime = new ArkmeDesktopMiniAppRuntime({
      extensionPost: vi.fn(async (_path: string, body?: unknown) => {
        const version = (body as { version?: string } | undefined)?.version ?? '1.0.0'
        const pkg = byVersion.get(version)!
        return {
          extension_id: extId, version: pkg.version, artifact_kind: 'arkme-miniapp',
          artifact_url: `https://cdn.example.com/${pkg.version}.zip`,
          artifact_sha256: pkg.packed.artifactSha256, manifest_sha256: pkg.packed.manifestSha256,
          published_at: publishedAt, signing_key_id: signer.keyId, signature: pkg.sig,
        } as never
      }),
      runtimeInvoke: vi.fn(async () => ({ ok: true as const, result: {} })),
      currentUserId: async () => 1003,
      webPort: 34573,
      trustedSigningKeys: { [signer.keyId]: signer.pubPem },
      fetchImpl: (async (url: string | URL | Request) => {
        const ver = String(url).includes('2.0.0') ? '2.0.0' : '1.0.0'
        if (ver === '1.0.0') await new Promise(r => setTimeout(r, 20))
        return new Response(new Uint8Array(byVersion.get(ver)!.packed.zipBytes), { status: 200 })
      }) as typeof fetch,
    })
    activeRuntimes.push(runtime)

    // Non-overwrite: only one succeeds and first artifact stays intact.
    const destNoOverwrite = path.join(makeTempDir('arkme-mp-conc-no-'), 'app')
    const settled = await Promise.allSettled([
      runtime.pullCloudBundle({ extensionId: extId, version: '1.0.0', destDir: destNoOverwrite }),
      runtime.pullCloudBundle({ extensionId: extId, version: '2.0.0', destDir: destNoOverwrite }),
    ])
    const fulfilled = settled.filter(
      (r): r is PromiseFulfilledResult<Awaited<ReturnType<typeof runtime.pullCloudBundle>>> => r.status === 'fulfilled',
    )
    const rejected = settled.filter((r): r is PromiseRejectedResult => r.status === 'rejected')
    expect(fulfilled).toHaveLength(1)
    expect(rejected).toHaveLength(1)
    const winner = fulfilled[0]!.value
    expect(winner.manifest.name).toBe(byVersion.get(winner.version)!.name)
    expect(JSON.parse(readFileSync(path.join(destNoOverwrite, 'manifest.json'), 'utf8')).version).toBe(winner.version)

    // Explicit overwrite: both succeed and each returns its own verified version & manifest name.
    const destOverwrite = path.join(makeTempDir('arkme-mp-conc-ow-'), 'app')
    const [r1, r2] = await Promise.all([
      runtime.pullCloudBundle({ extensionId: extId, version: '1.0.0', destDir: destOverwrite, overwrite: true }),
      runtime.pullCloudBundle({ extensionId: extId, version: '2.0.0', destDir: destOverwrite, overwrite: true }),
    ])
    expect({ v: r1.version, n: r1.manifest.name }).toEqual({ v: '1.0.0', n: '应用一' })
    expect({ v: r2.version, n: r2.manifest.name }).toEqual({ v: '2.0.0', n: '应用二' })
  })

  it('cancels openCloud/openCloudSystem on account switch and blocks destroyed session asset responses', async () => {
    const { createHash } = await import('node:crypto')
    const makeStoredZip = (files: Array<{ name: string; data: Buffer }>) => {
      const locals: Buffer[] = []
      const centrals: Buffer[] = []
      let offset = 0
      for (const f of files) {
        const nameBuf = Buffer.from(f.name, 'utf8')
        const lh = Buffer.alloc(30)
        lh.writeUInt32LE(0x04034b50, 0); lh.writeUInt16LE(20, 4); lh.writeUInt32LE(f.data.length, 18); lh.writeUInt32LE(f.data.length, 22); lh.writeUInt16LE(nameBuf.length, 26)
        locals.push(lh, nameBuf, f.data)
        const ch = Buffer.alloc(46)
        ch.writeUInt32LE(0x02014b50, 0); ch.writeUInt16LE(20, 4); ch.writeUInt16LE(20, 6); ch.writeUInt32LE(f.data.length, 20); ch.writeUInt32LE(f.data.length, 24); ch.writeUInt16LE(nameBuf.length, 28); ch.writeUInt32LE(offset, 42)
        centrals.push(ch, nameBuf)
        offset += lh.length + nameBuf.length + f.data.length
      }
      const cdBuf = Buffer.concat(centrals)
      const eocd = Buffer.alloc(22)
      eocd.writeUInt32LE(0x06054b50, 0); eocd.writeUInt16LE(files.length, 8); eocd.writeUInt16LE(files.length, 10); eocd.writeUInt32LE(cdBuf.length, 12); eocd.writeUInt32LE(offset, 16)
      return Buffer.concat([...locals, cdBuf, eocd])
    }
    const sha = (buf: Buffer) => createHash('sha256').update(buf).digest('hex')

    const srcDir = makeTempDir('arkme-mp-switch-src-')
    writeSampleMiniApp(srcDir, 1)
    writeFileSync(path.join(srcDir, 'app.js'), 'console.log("secret")')
    const packed = packMiniAppDirectoryToZip(srcDir)
    const sysManifestBuf = Buffer.from(JSON.stringify({
      format: 'arkme-miniapp', format_version: 2, name: '联系人', version: '1.0.0', min_bridge_version: '2.0.0',
      description: '官方联系人系统小程序', entry: 'index.html', icon: 'icon.png',
      permissions: [{ scope: 'system:contacts', required: true, default_range: 'all', reason: '管理联系人与团队目录' }],
      allowed_external_urls: [],
    }), 'utf8')
    const sysZipBytes = makeStoredZip([
      { name: 'manifest.json', data: sysManifestBuf },
      { name: 'index.html', data: Buffer.from('<!doctype html><html><body>contacts</body></html>', 'utf8') },
    ])
    const sysArtifactSha = sha(sysZipBytes)
    const sysManifestSha = sha(sysManifestBuf)
    const extId = 'mp-11223344556677889900aabbccddeeff'
    const publishedAt = 1795435200000
    const signer = makeSignedKeyPair()
    const cloudSig = signer.signEnvelope({
      format_version: 4, artifact_kind: 'arkme-miniapp', extension_id: extId, version: '1.0.0',
      execution_model: 'arkme-miniapp-webview', artifact_sha256: packed.artifactSha256,
      manifest_sha256: packed.manifestSha256, published_at: publishedAt, signing_key_id: signer.keyId,
    })
    const sysSig = signer.signEnvelope({
      format_version: 4, artifact_kind: 'arkme-miniapp', extension_id: extId, version: '1.0.0',
      execution_model: 'arkme-miniapp-webview', artifact_sha256: sysArtifactSha,
      manifest_sha256: sysManifestSha, published_at: publishedAt, signing_key_id: signer.keyId,
      trust_tier: 'system', system_slug: 'contacts',
    })

    let releaseFetch!: () => void
    let fetchStarted!: () => void
    let fetchGate = new Promise<void>(r => { releaseFetch = r })
    let fetchStartedPromise = new Promise<void>(r => { fetchStarted = r })
    const runtime = new ArkmeDesktopMiniAppRuntime({
      extensionPost: vi.fn(async (_p: string, body?: unknown) => {
        const isSys = Boolean((body as { system_slug?: string } | undefined)?.system_slug)
        return {
          extension_id: extId, version: '1.0.0', artifact_kind: 'arkme-miniapp',
          artifact_url: `https://cdn.example.com/${isSys ? 'sys' : 'cloud'}.zip`,
          artifact_sha256: isSys ? sysArtifactSha : packed.artifactSha256,
          manifest_sha256: isSys ? sysManifestSha : packed.manifestSha256,
          published_at: publishedAt, signing_key_id: signer.keyId,
          signature: isSys ? sysSig : cloudSig,
          ...(isSys ? { trust_tier: 'system', system_slug: 'contacts' } : {}),
        } as never
      }),
      runtimeInvoke: vi.fn(async () => ({ ok: true as const, result: {} })),
      currentUserId: async () => 1004,
      webPort: 34574,
      cacheDirectory: makeTempDir('arkme-mp-switch-cache-'),
      trustedSigningKeys: { [signer.keyId]: signer.pubPem },
      systemTrustedSigningKeys: { [signer.keyId]: signer.pubPem },
      fetchImpl: (async (url: string | URL | Request) => {
        const isSys = String(url).includes('sys.zip')
        fetchStarted()
        await fetchGate
        return new Response(new Uint8Array(isSys ? sysZipBytes : packed.zipBytes), { status: 200 })
      }) as typeof fetch,
    })
    activeRuntimes.push(runtime)

    // 1. Account switch while openCloud is in flight prevents session registration.
    const cloudOpen = runtime.openCloud({ extensionId: extId })
    await fetchStartedPromise
    runtime.purgeSessionsForAccountSwitch()
    releaseFetch()
    await expect(cloudOpen).rejects.toThrow(/账号已切换/)
    expect((runtime as unknown as { sessions: Map<string, unknown> }).sessions.size).toBe(0)
    expect((runtime as unknown as { latestSessionId?: string }).latestSessionId).toBeUndefined()

    // 2. Account switch while openCloudSystem is in flight prevents session registration.
    fetchGate = new Promise<void>(r => { releaseFetch = r })
    fetchStartedPromise = new Promise<void>(r => { fetchStarted = r })
    const sysOpen = runtime.openCloudSystem({ systemSlug: 'contacts' })
    await fetchStartedPromise
    runtime.purgeSessionsForAccountSwitch()
    releaseFetch()
    await expect(sysOpen).rejects.toThrow(/账号已切换/)
    expect((runtime as unknown as { sessions: Map<string, unknown> }).sessions.size).toBe(0)

    // 3. Destroying a session while static asset/HTML fetch is pending returns 404 Session expired with no body leak.
    const localDir = makeTempDir('arkme-mp-switch-local-')
    writeSampleMiniApp(localDir, 1)
    writeFileSync(path.join(localDir, 'app.js'), 'console.log("secret")')
    const localSession = await runtime.openLocal({ distDir: localDir })
    const baseUrl = localSession.previewUrl.replace(/index\.html.*$/, '')
    const { ServerResponse } = await import('node:http')
    const fakeRes = () => {
      let status = 0
      let endedBody = ''
      const res = {
        writableEnded: false,
        destroyed: false,
        writeHead(code: number) { status = code; return res },
        end(body?: string | Buffer) { res.writableEnded = true; endedBody = body ? String(body) : ''; return res },
      }
      return { res: res as unknown as InstanceType<typeof ServerResponse>, get status() { return status }, get body() { return endedBody } }
    }
    const handleReq = (runtime as unknown as { handleIsolatedAssetRequest(req: unknown, res: unknown): Promise<void> }).handleIsolatedAssetRequest.bind(runtime)
    for (const target of [`/miniapp-preview/${localSession.sessionId}/index.html`, `/miniapp-preview/${localSession.sessionId}/app.js`]) {
      const s = await runtime.openLocal({ distDir: localDir })
      const url = target.replace(localSession.sessionId, s.sessionId)
      const out = fakeRes()
      const promise = handleReq({ socket: { remoteAddress: '127.0.0.1' }, method: 'GET', url, headers: { 'sec-fetch-dest': 'iframe' } }, out.res)
      runtime.destroySession(s.sessionId)
      await promise
      expect(out.status).toBe(404)
      expect(out.body).toBe('Session expired')
    }
    runtime.destroySession(localSession.sessionId)
    expect((await fetch(`${baseUrl}app.js`)).status).toBe(404)
  })

  it('uses atomic rmdir for default non-overwrite pullCloudBundle so concurrent files survive and symlink aliases share the lock', async () => {
    const { symlinkSync } = await import('node:fs')
    const extId = 'mp-abcdef0123456789abcdef0123456789'
    const publishedAt = 1795435200000
    const signer = makeSignedKeyPair()
    const srcDir = makeTempDir('arkme-mp-atomic-src-')
    writeSampleMiniApp(srcDir, 1)
    const packed = packMiniAppDirectoryToZip(srcDir)
    const sig = signer.signEnvelope({
      format_version: 4, artifact_kind: 'arkme-miniapp', extension_id: extId, version: '1.0.0',
      execution_model: 'arkme-miniapp-webview', artifact_sha256: packed.artifactSha256,
      manifest_sha256: packed.manifestSha256, published_at: publishedAt, signing_key_id: signer.keyId,
    })

    const realParent = makeTempDir('arkme-mp-atomic-real-')
    const aliasParent = path.join(makeTempDir('arkme-mp-atomic-alias-'), 'link')
    symlinkSync(realParent, aliasParent)
    const targetEmpty = path.join(realParent, 'app')
    const targetAlias = path.join(aliasParent, 'app')
    mkdirSync(targetEmpty, { recursive: true })

    let fetchCount = 0
    const runtime = new ArkmeDesktopMiniAppRuntime({
      extensionPost: vi.fn(async () => ({
        extension_id: extId, version: '1.0.0', artifact_kind: 'arkme-miniapp',
        artifact_url: 'https://cdn.example.com/pkg.zip',
        artifact_sha256: packed.artifactSha256, manifest_sha256: packed.manifestSha256,
        published_at: publishedAt, signing_key_id: signer.keyId, signature: sig,
      }) as never),
      runtimeInvoke: vi.fn(async () => ({ ok: true as const, result: {} })),
      currentUserId: async () => 1005,
      webPort: 34575,
      trustedSigningKeys: { [signer.keyId]: signer.pubPem },
      fetchImpl: (async () => {
        fetchCount += 1
        // Simulate another writer dropping a file into the originally empty dir BEFORE swap!
        if (fetchCount === 1) {
          writeFileSync(path.join(targetEmpty, 'user-concurrent.txt'), 'keep-my-work')
        }
        return new Response(new Uint8Array(packed.zipBytes), { status: 200 })
      }) as typeof fetch,
    })
    activeRuntimes.push(runtime)

    // Default overwrite=false MUST fail atomically via rmdir and preserve user-concurrent.txt!
    await expect(runtime.pullCloudBundle({ extensionId: extId, destDir: targetEmpty })).rejects.toThrow(/非空/)
    expect(readFileSync(path.join(targetEmpty, 'user-concurrent.txt'), 'utf8')).toBe('keep-my-work')

    // Accessing the same physical dir through a symlink alias shares the canonical lock and rejects non-empty dir too.
    const freshReal = makeTempDir('arkme-mp-alias-fresh-')
    const freshAlias = path.join(makeTempDir('arkme-mp-alias-link-'), 'link')
    symlinkSync(freshReal, freshAlias)
    const results = await Promise.allSettled([
      runtime.pullCloudBundle({ extensionId: extId, destDir: path.join(freshReal, 'same') }),
      runtime.pullCloudBundle({ extensionId: extId, destDir: path.join(freshAlias, 'same') }),
    ])
    expect(results.filter(r => r.status === 'fulfilled')).toHaveLength(1)
    expect(results.filter(r => r.status === 'rejected')).toHaveLength(1)
  })

  it('normalizes HTTP 426 client_bridge_version_too_old errors across openCloud, openCloudSystem, and pullCloudBundle without exposing raw 40001 suffix', async () => {
    const extId = 'mp-abcdef0123456789abcdef0123456789'
    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => undefined)
    try {
      // 1) Raw unnormalized 426 error (e.g. custom host adapter with raw service code suffix)
      const runtimeRaw = new ArkmeDesktopMiniAppRuntime({
        extensionPost: vi.fn(async () => {
          throw new ArkmeUpstreamResponseError(
            'arkme-code-40001',
            '当前客户端版本过低，请升级以运行该小程序（需要桥接版本 >= 2.12.0）（服务错误码 40001）',
            false,
            426,
            { reason_code: 'client_bridge_version_too_old' },
            { upstreamStatus: 426 },
          )
        }),
        runtimeInvoke: vi.fn(async () => ({ ok: true as const, result: {} })),
        currentUserId: async () => 1006,
        webPort: 34576,
      })
      activeRuntimes.push(runtimeRaw)

      for (const invoke of [
        () => runtimeRaw.openCloud({ extensionId: extId }),
        () => runtimeRaw.openCloudSystem({ systemSlug: 'contacts' }),
        () => runtimeRaw.pullCloudBundle({ extensionId: extId, destDir: path.join(makeTempDir('arkme-mp-426-'), 'app') }),
      ]) {
        const caught = await invoke().catch(error => error)
        expect(caught).toMatchObject({
          code: 'client_bridge_version_too_old',
          reason: 'client_bridge_version_too_old',
          message: '当前客户端版本过低，请升级即我桌面端至最新版本后重试（需要桥接版本 >= 2.12.0）',
          retryable: false,
          httpStatus: 426,
          upstreamStatus: 426,
        })
        expect((caught as Error).message).not.toContain('服务错误码')
      }

      // 2) Already-normalized error from ArkmeService.extensionPost passes through idempotently without extra warning
      warnSpy.mockClear()
      const preNormalized = new ArkmeUpstreamResponseError(
        'client_bridge_version_too_old',
        '当前客户端版本过低，请升级即我桌面端至最新版本后重试（需要桥接版本 >= 2.12.0）',
        false,
        426,
        { reason_code: 'client_bridge_version_too_old' },
        { reason: 'client_bridge_version_too_old', upstreamStatus: 426 },
      )
      const runtimeNormalized = new ArkmeDesktopMiniAppRuntime({
        extensionPost: vi.fn(async () => { throw preNormalized }),
        runtimeInvoke: vi.fn(async () => ({ ok: true as const, result: {} })),
        currentUserId: async () => 1006,
        webPort: 34577,
      })
      activeRuntimes.push(runtimeNormalized)

      const passthrough = await runtimeNormalized.openCloud({ extensionId: extId }).catch(error => error)
      expect(passthrough).toBe(preNormalized)
      expect(warnSpy).not.toHaveBeenCalled()

      // 3) Non-426 errors (e.g. HTTP 400 or 503) or HTTP 426 with a different reason_code pass through untouched
      const non426Err = new ArkmeUpstreamResponseError(
        'arkme-code-40001',
        '原始参数错（服务错误码 40001）',
        true,
        503,
        { reason_code: 'client_bridge_version_too_old' },
        { upstreamStatus: 503 },
      )
      const other426Err = new ArkmeUpstreamResponseError(
        'arkme-code-40001',
        '其他升级原因（服务错误码 40001）',
        false,
        426,
        { reason_code: 'other_upgrade_reason' },
        { upstreamStatus: 426 },
      )
      for (const expectedErr of [non426Err, other426Err]) {
        const runtimePassthrough = new ArkmeDesktopMiniAppRuntime({
          extensionPost: vi.fn(async () => { throw expectedErr }),
          runtimeInvoke: vi.fn(async () => ({ ok: true as const, result: {} })),
          currentUserId: async () => 1006,
          webPort: 34578,
        })
        activeRuntimes.push(runtimePassthrough)
        const got = await runtimePassthrough.openCloud({ extensionId: extId }).catch(error => error)
        expect(got).toBe(expectedErr)
      }
      expect(warnSpy).not.toHaveBeenCalled()

      // 4) Real ArkmeService.extensionPost chained into ArkmeDesktopMiniAppRuntime preserves top-level non-bridge reason_code & explicit error_code
      const sessionStore = {
        session: { userId: 1006, accessToken: 'access', refreshToken: 'refresh' },
        async read() { return this.session },
        async write(next: { userId: number; accessToken: string; refreshToken: string }) { this.session = next },
        async delete() { this.session = undefined as never },
      }
      const noopStateStore = {
        async read() { return undefined },
        async write() {},
        async delete() {},
      } as unknown as ConstructorParameters<typeof ArkmeService>[2]
      for (const [payload, expected] of [
        [
          { code: 40001, message: '其他协议升级要求', reason_code: 'protocol_upgrade_required' },
          { code: 'arkme-code-40001', reason: 'protocol_upgrade_required', message: '其他协议升级要求（服务错误码 40001）', httpStatus: 426 },
        ],
        [
          { code: 40001, message: '其他协议升级要求', reason_code: 'protocol_upgrade_required', data: {} },
          { code: 'arkme-code-40001', reason: 'protocol_upgrade_required', message: '其他协议升级要求（服务错误码 40001）', httpStatus: 426 },
        ],
        [
          { code: 40001, message: '其他协议升级要求', reason_code: 'protocol_upgrade_required', data: ['detail-a'] },
          { code: 'arkme-code-40001', reason: 'protocol_upgrade_required', message: '其他协议升级要求（服务错误码 40001）', httpStatus: 426, responseData: ['detail-a'] },
        ],
        [
          { code: 40001, message: '自定义业务升级要求', error_code: 'custom_upgrade_required' },
          { code: 'custom_upgrade_required', reason: 'custom_upgrade_required', message: '自定义业务升级要求', httpStatus: 426 },
        ],
      ] as const) {
        const chainedService = new ArkmeService(
          {
            environment: 'test',
            authBaseUrl: 'https://auth.test',
            recordBaseUrl: 'https://record.test',
            chatBaseUrl: 'https://chat.test',
            intelligentBaseUrl: 'https://intelligent.test',
            audioBaseUrl: 'https://audio.test',
            worldBaseUrl: 'https://world.test',
            extensionPublishBaseUrl: 'https://extension.test',
          } as ConstructorParameters<typeof ArkmeService>[0],
          sessionStore,
          noopStateStore,
          async () => new Response(JSON.stringify(payload), { status: 426, headers: { 'Content-Type': 'application/json' } }),
        )
        const chainedRuntime = new ArkmeDesktopMiniAppRuntime({
          extensionPost: (p, body, signal) => chainedService.extensionPost(p, body, signal),
          runtimeInvoke: vi.fn(async () => ({ ok: true as const, result: {} })),
          currentUserId: async () => 1006,
          webPort: 34579,
        })
        activeRuntimes.push(chainedRuntime)
        await expect(chainedRuntime.openCloud({ extensionId: extId })).rejects.toMatchObject(expected)
      }
      expect(warnSpy).not.toHaveBeenCalled()
    } finally {
      warnSpy.mockRestore()
    }
  })
})
