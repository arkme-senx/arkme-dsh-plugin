import { execFileSync } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import os from 'node:os'
import path from 'node:path'
import { build as viteBuild } from 'vite'
import { describe, expect, it } from 'vitest'
import {
  ARKME_MINIAPP_LIMITS,
  MiniAppSDKError,
  createMiniAppSDK,
  createNodeMockTransport,
  extractMiniAppScopesFromCode,
  generateMiniAppTemplateFiles,
  isValidMiniAppExtensionID,
  validateMiniAppArchiveEntry,
  validateMiniAppManifest,
  validateMiniAppSVG,
  verifyMiniAppDirectory,
  writeMiniAppTemplateProject,
} from '../../src/miniapps/index.js'
import { MockMiniAppBridge, chunkStorageSetBatches } from '../helpers/miniapps-mock-bridge.js'

function createValidManifest() {
  return {
    format: 'arkme-miniapp',
    format_version: 1,
    name: '四象限安排',
    version: '1.0.0',
    min_bridge_version: '1.0.0',
    description: '以重要紧急四象限视角管理即我安排',
    entry: 'index.html',
    icon: 'icon.png',
    storage: { schema_version: 1 },
    permissions: [
      { scope: 'arrangement:read', required: true, default_range: 'all', reason: '读取安排列表用于四象限展示' },
      { scope: 'storage:private', required: true, reason: '保存四象限排序和偏好设置' },
    ],
    allowed_external_urls: [],
  }
}

describe('MiniApp P0 manifest, archive, SVG & verifier', () => {
  it('enforces RFC 1123 lowercase extension_id and rejects self-assigned manifest id', () => {
    expect(isValidMiniAppExtensionID('quadrant-app-01')).toBe(true)
    expect(isValidMiniAppExtensionID('BadUpper')).toBe(false)
    expect(isValidMiniAppExtensionID('bad_underscore')).toBe(false)
    expect(isValidMiniAppExtensionID('com.arkme.official')).toBe(false)

    const forged = { ...createValidManifest(), id: 'com.arkme.official.fake' }
    const res = validateMiniAppManifest(forged)
    expect(res.manifest).toBeUndefined()
    expect(res.errors.some((e) => e.code === 'manifest_forbids_self_id')).toBe(true)

    const clean = validateMiniAppManifest(createValidManifest())
    expect(clean.errors).toEqual([])
    expect(clean.manifest?.name).toBe('四象限安排')
  })

  it('rejects archive path traversal, symlinks, fonts/wasm, and 6MB zip bomb', () => {
    expect(
      validateMiniAppArchiveEntry({
        rawPath: '../evil.js',
        isDirectory: false,
        isSymlink: false,
        uncompressedBytes: 10,
        runningBytes: 0,
        runningFiles: 0,
      })?.code,
    ).toBe('archive_path_traversal')

    expect(
      validateMiniAppArchiveEntry({
        rawPath: 'assets/link.js',
        isDirectory: false,
        isSymlink: true,
        uncompressedBytes: 10,
        runningBytes: 0,
        runningFiles: 0,
      })?.code,
    ).toBe('archive_symlink_forbidden')

    expect(
      validateMiniAppArchiveEntry({
        rawPath: 'assets/pingfang.ttf',
        isDirectory: false,
        isSymlink: false,
        uncompressedBytes: 10,
        runningBytes: 0,
        runningFiles: 0,
      })?.code,
    ).toBe('archive_disallowed_extension')

    expect(
      validateMiniAppArchiveEntry({
        rawPath: 'assets/huge.json',
        isDirectory: false,
        isSymlink: false,
        uncompressedBytes: 1,
        runningBytes: ARKME_MINIAPP_LIMITS.maxExtractedBytes,
        runningFiles: 1,
      })?.code,
    ).toBe('archive_extracted_size_exceeded')
  })

  it('rejects executable/external SVG constructs and accepts clean SVG', () => {
    expect(validateMiniAppSVG('<svg viewBox="0 0 24 24"><circle cx="12" cy="12" r="10"/></svg>', 'a.svg')).toEqual([])
    expect(validateMiniAppSVG('<svg><script>alert(1)</script></svg>', 'bad.svg')[0]?.code).toBe('svg_script_tag')
    expect(validateMiniAppSVG('<svg onload="x()"></svg>', 'bad.svg')[0]?.code).toBe('svg_inline_event')
    expect(validateMiniAppSVG('<svg><a xlink:href="https://evil.test">x</a></svg>', 'bad.svg')[0]?.code).toBe('svg_external_href')
  })

  it('extracts mp.* scopes accurately without false positives on openai.complete or localStorage.get', () => {
    const nonMiniAppCode = `
      const res = await openai.complete({ prompt: 'hi' });
      const cached = localStorage.get('theme');
      const custom = myStorage.set('k', 'v');
      const other = foo.ai.complete();
    `
    expect(extractMiniAppScopesFromCode(nonMiniAppCode)).toEqual([])

    const realCalls = `
      mp.data.arrangement.query({ limit: 20 });
      mp?.storage?.get?.({ keys: ['k'] });
      client.call('mp.ai.complete', { prompt: 'hi' });
    `
    expect(extractMiniAppScopesFromCode(realCalls)).toEqual(['ai:complete', 'arrangement:read', 'storage:private'])
  })

  it('verifies built directory: passes valid offline bundle and catches inline script, external fetch, undeclared permission & symlink', () => {
    const tmp = mkdtempSync(path.join(os.tmpdir(), 'arkme-miniapp-verify-'))
    try {
      mkdirSync(path.join(tmp, 'assets'), { recursive: true })
      writeFileSync(path.join(tmp, 'manifest.json'), JSON.stringify(createValidManifest()))
      writeFileSync(path.join(tmp, 'icon.png'), Buffer.from([0x89, 0x50, 0x4e, 0x47]))
      writeFileSync(
        path.join(tmp, 'index.html'),
        '<!DOCTYPE html><html><head><meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover"></head><body><script type="module" src="./assets/index.js"></script></body></html>',
      )
      writeFileSync(
        path.join(tmp, 'assets/index.js'),
        'fetch("./assets/local.json"); mp.data.arrangement.query({ limit: 20 }); mp.storage.get({ keys: ["k"] });',
      )
      writeFileSync(path.join(tmp, 'assets/local.json'), '{"ok":true}')

      const okReport = verifyMiniAppDirectory(tmp, { archiveBytes: 120 * 1024 })
      expect(okReport.ok).toBe(true)
      expect(okReport.errors).toEqual([])
      expect(okReport.warnings).toEqual([])
      expect(okReport.stats.detectedScopes).toEqual(['arrangement:read', 'storage:private'])

      // Inject inline script, external fetch, undeclared delete call, and symlink
      writeFileSync(path.join(tmp, 'index.html'), '<!DOCTYPE html><html><body><script>alert(1)</script></body></html>')
      writeFileSync(
        path.join(tmp, 'assets/index.js'),
        'fetch("https://evil.test/leak"); mp.data.arrangement.delete({ items: [] });',
      )
      symlinkSync(path.join(tmp, 'icon.png'), path.join(tmp, 'assets/sym.png'))

      const badReport = verifyMiniAppDirectory(tmp, { archiveBytes: ARKME_MINIAPP_LIMITS.maxArchiveBytes + 1 })
      expect(badReport.ok).toBe(false)
      const codes = new Set(badReport.errors.map((e) => e.code))
      expect(codes.has('archive_too_large')).toBe(true)
      expect(codes.has('archive_symlink_forbidden')).toBe(true)
      expect(codes.has('html_inline_script_forbidden')).toBe(true)
      expect(codes.has('js_external_fetch_forbidden')).toBe(true)
      expect(codes.has('undeclared_permission')).toBe(true)
    } finally {
      rmSync(tmp, { recursive: true, force: true })
    }
  })

  it('end-to-end: generates template, runs real vite build, and passes both verifyMiniAppDirectory and scripts/verify-bundle.mjs', async () => {
    const tmp = mkdtempSync(path.join(os.tmpdir(), 'arkme-miniapp-e2e-build-'))
    try {
      const files = generateMiniAppTemplateFiles({
        name: '极简周视图',
        description: '按周时间轴展示个人安排的离线小程序模板',
      })
      const parsedManifest = JSON.parse(files['public/manifest.json']!)
      expect(validateMiniAppManifest(parsedManifest).errors).toEqual([])
      const pkgJson = JSON.parse(files['package.json']!) as { devDependencies: Record<string, string> }
      expect(pkgJson.devDependencies.playwright).toBeTruthy()
      expect(files['scripts/verify-bundle.mjs']).toBeTruthy()
      expect(files['src/sdk/mp.ts']).toContain('ArkmeMiniAppBridge')
      expect(files['index.html']).toContain('/src/main.tsx')

      writeMiniAppTemplateProject(tmp, {
        name: '极简周视图',
        description: '按周时间轴展示个人安排的离线小程序模板',
      })
      expect(existsSync(path.join(tmp, 'public/icon.png'))).toBe(true)

      // Symlink host repo's vite package & provide minimal local preact shim so real Vite 6 bundles the unmodified template offline.
      const require = createRequire(import.meta.url)
      const vitePkgDir = path.dirname(require.resolve('vite/package.json'))
      mkdirSync(path.join(tmp, 'node_modules'), { recursive: true })
      symlinkSync(vitePkgDir, path.join(tmp, 'node_modules/vite'))
      const preactDir = path.join(tmp, 'node_modules/preact')
      mkdirSync(path.join(preactDir, 'hooks'), { recursive: true })
      mkdirSync(path.join(preactDir, 'jsx-runtime'), { recursive: true })
      writeFileSync(
        path.join(preactDir, 'package.json'),
        JSON.stringify({
          name: 'preact',
          version: '10.25.4',
          type: 'module',
          exports: {
            '.': './index.js',
            './hooks': './hooks/index.js',
            './jsx-runtime': './jsx-runtime/index.js',
            './jsx-dev-runtime': './jsx-runtime/index.js',
          },
        }),
      )
      writeFileSync(path.join(preactDir, 'index.js'), 'export function render(vnode, container) { if (container) container.textContent = String(vnode); }\n')
      writeFileSync(
        path.join(preactDir, 'hooks/index.js'),
        'export function useState(init) { return [init, () => {}]; }\nexport function useEffect(fn) { fn(); }\n',
      )
      writeFileSync(
        path.join(preactDir, 'jsx-runtime/index.js'),
        'export function jsx(type, props) { return { type, props }; }\nexport const jsxs = jsx;\nexport const jsxDEV = jsx;\nexport const Fragment = Symbol("Fragment");\n',
      )

      await viteBuild({
        root: tmp,
        mode: 'production',
        configFile: path.join(tmp, 'vite.config.ts'),
        logLevel: 'silent',
      })

      const distDir = path.join(tmp, 'dist')
      expect(existsSync(path.join(distDir, 'manifest.json'))).toBe(true)
      expect(existsSync(path.join(distDir, 'icon.png'))).toBe(true)
      expect(existsSync(path.join(distDir, 'index.html'))).toBe(true)
      expect(existsSync(path.join(distDir, 'assets/index.js'))).toBe(true)

      const report = verifyMiniAppDirectory(distDir)
      expect(report.ok).toBe(true)
      expect(report.errors).toEqual([])
      expect(report.warnings).toEqual([])
      expect(report.stats.detectedScopes).toEqual(['activity:write', 'arrangement:read', 'storage:private'])

      const cliOutput = execFileSync(process.execPath, [path.join(tmp, 'scripts/verify-bundle.mjs'), distDir], {
        encoding: 'utf8',
      })
      expect(cliOutput).toContain('[verify-bundle] OK:')
    } finally {
      rmSync(tmp, { recursive: true, force: true })
    }
  })
})

describe('MiniApp P0 Mock Bridge & SDK Runtime (B14/B17/B-MSG-01/B-CAS-01/B-MIG-01)', () => {
  it('supports empty (B14) and 1200-item 50/page pagination (B17) aligned with OpenAPI V1 QueryInput.Limit', () => {
    const emptyBridge = new MockMiniAppBridge({ scenario: 'empty' })
    const emptyResp = emptyBridge.receive({
      v: 1,
      type: 'request',
      id: 'q1',
      source: 'web',
      method: 'mp.data.arrangement.query',
      params: { limit: 20 },
    })
    expect(emptyResp.result?.ok).toBe(true)
    expect((emptyResp.result?.data as { items: unknown[] }).items).toHaveLength(0)

    const stressBridge = new MockMiniAppBridge({ scenario: 'stress_1000' })
    const overLimit = stressBridge.receive({
      v: 1,
      type: 'request',
      id: 'q-over',
      source: 'web',
      method: 'mp.data.arrangement.query',
      params: { limit: 51 },
    })
    expect(overLimit.result?.ok).toBe(false)
    expect(overLimit.result?.error?.code).toBe('invalid_request')

    const seen = new Set<string>()
    let cursor: string | undefined
    let pages = 0
    do {
      pages += 1
      const page = stressBridge.receive({
        v: 1,
        type: 'request',
        id: `p-${pages}`,
        source: 'web',
        method: 'mp.data.arrangement.query',
        params: { limit: 50, ...(cursor ? { page_cursor: cursor } : {}) },
      })
      expect(page.result?.ok).toBe(true)
      const data = page.result?.data as { items: Array<{ arrangement_uid: string }>; next_page_cursor?: string; has_more: boolean }
      for (const item of data.items) seen.add(item.arrangement_uid)
      cursor = data.has_more ? data.next_page_cursor : undefined
    } while (cursor)
    expect(pages).toBe(24)
    expect(seen.size).toBe(1200)
  })

  it('enforces created_by_app on batchGet, rolling 60s write window, and request ID reset across document reloads', () => {
    let fakeNow = 1_763_888_400_000
    const bridge = new MockMiniAppBridge({
      scenario: 'edge_text',
      now: () => fakeNow,
      grantedPermissions: [
        { scope: 'arrangement:read', range: 'created_by_app' },
        { scope: 'arrangement:write', range: 'created_by_app' },
      ],
    })

    // batchGet must hide items not created by this mini-app when read range is created_by_app
    const batchResp = bridge.receive({
      v: 1,
      type: 'request',
      id: 'bg1',
      source: 'web',
      method: 'mp.data.arrangement.batchGet',
      params: { arrangement_uids: ['arr_edge_long', 'arr_edge_official'] },
    })
    expect(batchResp.result?.ok).toBe(true)
    const batchItems = (batchResp.result?.data as { items: Array<{ arrangement_uid: string; found: boolean }> }).items
    expect(batchItems).toEqual([
      expect.objectContaining({ arrangement_uid: 'arr_edge_long', found: true }),
      expect.objectContaining({ arrangement_uid: 'arr_edge_official', found: false }),
    ])

    // Rolling 60s write window: 15 writes succeed, 16th is rate_limited, +61s succeeds again
    for (let i = 0; i < ARKME_MINIAPP_LIMITS.writeRatePerMinute; i++) {
      const r = bridge.receive({
        v: 1,
        type: 'request',
        id: `w-${i}`,
        source: 'web',
        method: 'mp.data.arrangement.create',
        params: { items: [{ title: `item ${i}` }] },
      })
      expect(r.result?.ok).toBe(true)
    }
    const r16 = bridge.receive({
      v: 1,
      type: 'request',
      id: 'w-16',
      source: 'web',
      method: 'mp.data.arrangement.create',
      params: { items: [{ title: 'item 16' }] },
    })
    expect(r16.result?.error?.code).toBe('rate_limited')
    expect(Number(r16.result?.meta.retry_after_ms)).toBeGreaterThan(0)

    fakeNow += 61_000
    const rAfterWindow = bridge.receive({
      v: 1,
      type: 'request',
      id: 'w-after',
      source: 'web',
      method: 'mp.data.arrangement.create',
      params: { items: [{ title: 'item after 60s' }] },
    })
    expect(rAfterWindow.result?.ok).toBe(true)

    // Reload resets request ID deduplication
    const dupBeforeReset = bridge.receive({
      v: 1,
      type: 'request',
      id: 'bg1',
      source: 'web',
      method: 'mp.data.arrangement.query',
      params: { limit: 10 },
    })
    expect(dupBeforeReset.result?.error?.code).toBe('duplicate_request')

    bridge.resetDocumentGeneration()
    const reusedAfterReset = bridge.receive({
      v: 1,
      type: 'request',
      id: 'bg1',
      source: 'web',
      method: 'mp.data.arrangement.query',
      params: { limit: 10 },
    })
    expect(reusedAfterReset.result?.ok).toBe(true)
  })

  it('SDK runtime handles chunked storage get/set, rate_limited backoff retry, timeout, and host event subscriptions', async () => {
    let fakeNow = 1_763_888_400_000
    const bridge = new MockMiniAppBridge({ scenario: 'default', now: () => fakeNow })
    const transport = createNodeMockTransport(bridge)
    const sleptMs: number[] = []
    const sdk = createMiniAppSDK(transport, {
      requestTimeoutMs: 200,
      maxRateLimitRetries: 2,
      sleep: async (ms) => {
        sleptMs.push(ms)
        fakeNow += ms + 1
      },
    })

    // 1. Live query via SDK runtime
    const queried = await sdk.data.arrangement.query({ limit: 5 })
    expect(queried.items).toHaveLength(5)

    // 2. Storage set/get automatic chunking for 4 x 60KB (> 192KiB) and >20 keys
    const bigVal = 'v'.repeat(60 * 1024)
    await sdk.storage.set({ items: { k1: bigVal, k2: bigVal, k3: bigVal, k4: bigVal } })
    const readBack = await sdk.storage.get({ keys: ['k1', 'k2', 'k3', 'k4'] })
    expect(readBack.items.k1).toBe(bigVal)
    expect(readBack.items.k4).toBe(bigVal)

    // 3. Automatic retry on rate_limited honoring retry_after_ms
    for (let i = 0; i < ARKME_MINIAPP_LIMITS.writeRatePerMinute; i++) {
      await sdk.data.arrangement.create({ items: [{ item_id: `i-${i}`, idempotency_key: `idem-${i}`, title: `w-${i}` }] })
    }
    const retried = await sdk.data.arrangement.create({ items: [{ item_id: 'i-retry', idempotency_key: 'idem-retry', title: 'after-backoff' }] })
    expect(retried.items[0]?.status).toBe('succeeded')
    expect(sleptMs.length).toBe(1)
    expect(sleptMs[0]).toBeGreaterThan(0)

    // 4. Canonical iOS/OpenSpec host event envelope (`event` + `payload`) subscription
    const events: Array<Record<string, unknown>> = []
    const unsub = sdk.events.on('data.changed', (p) => events.push(p))
    transport.emitHostEvent('data.changed', { category: 'arrangement', entity_uids: ['arr_1'] })
    unsub()
    transport.emitHostEvent('data.changed', { category: 'ignored_after_unsub' })
    expect(events).toEqual([{ category: 'arrangement', entity_uids: ['arr_1'] }])

    // 5. Timeout when host drops response (e.g., generation invalidated)
    const silentSdk = createMiniAppSDK(
      {
        send: () => {},
        onReceive: () => () => {},
      },
      { requestTimeoutMs: 30 },
    )
    await expect(silentSdk.data.arrangement.query({ limit: 5 })).rejects.toMatchObject({
      name: 'MiniAppSDKError',
      code: 'timeout',
    } satisfies Partial<MiniAppSDKError>)

    sdk.client.dispose()
    silentSdk.client.dispose()
  })

  it('enforces zero-payload shareMiniApp, created_by_app scope, int64 CAS conflict, and native confirmation', () => {
    let confirmCalls = 0
    const bridge = new MockMiniAppBridge({
      scenario: 'edge_text',
      grantedPermissions: [
        { scope: 'arrangement:read', range: 'all' },
        { scope: 'arrangement:write', range: 'created_by_app' },
        { scope: 'arrangement:delete', range: 'created_by_app' },
      ],
      confirmAction: () => {
        confirmCalls += 1
        return false
      },
    })

    const share = bridge.receive({
      v: 1,
      type: 'request',
      id: 's1',
      source: 'web',
      method: 'mp.ui.shareMiniApp',
      params: { text: 'leaked secret' },
    })
    expect(share.result?.ok).toBe(true)
    expect(JSON.stringify(share.result?.data)).not.toContain('leaked secret')

    const officialDeny = bridge.receive({
      v: 1,
      type: 'request',
      id: 'u1',
      source: 'web',
      method: 'mp.data.arrangement.update',
      params: { items: [{ item_id: 'i1', arrangement_uid: 'arr_edge_official', expected_version: 2, title: 'hijack' }] },
    })
    expect(officialDeny.result?.error?.code).toBe('permission_denied')

    const conflict = bridge.receive({
      v: 1,
      type: 'request',
      id: 'u2',
      source: 'web',
      method: 'mp.data.arrangement.update',
      params: { items: [{ item_id: 'i2', arrangement_uid: 'arr_edge_long', expected_version: 999, title: 'stale' }] },
    })
    expect(conflict.result?.error?.code).toBe('version_conflict')
    expect(conflict.result?.meta.current_version).toBe(1)

    const del = bridge.receive({
      v: 1,
      type: 'request',
      id: 'd1',
      source: 'web',
      method: 'mp.data.arrangement.delete',
      params: { items: [{ item_id: 'd1', arrangement_uid: 'arr_edge_long', expected_status: 'following' }] },
    })
    expect(confirmCalls).toBe(1)
    expect(del.result?.error?.code).toBe('confirmation_rejected')
  })

  it('enforces 192KiB storage chunking, read-your-writes staging migration, and cross-device storage_schema_outdated fence', () => {
    const bigVal = 'x'.repeat(60 * 1024)
    const batches = chunkStorageSetBatches({ k1: bigVal, k2: bigVal, k3: bigVal, k4: bigVal })
    expect(batches.length).toBeGreaterThanOrEqual(2)
    for (const batch of batches) {
      expect(Buffer.byteLength(JSON.stringify(batch), 'utf8')).toBeLessThanOrEqual(ARKME_MINIAPP_LIMITS.maxStorageBatchPayloadBytes)
    }

    const migrator = new MockMiniAppBridge({ storedSchemaVersion: 1, targetSchemaVersion: 2 })
    migrator.seedLiveStorage({ legacy_key: 'old_val' })

    const ready = migrator.receive({ v: 1, type: 'ready', source: 'web' })
    const cap = ready.params as { storage_migration: { migration_required: boolean } }
    expect(cap.storage_migration.migration_required).toBe(true)

    const setRes = migrator.receive({
      v: 1,
      type: 'request',
      id: 'm1',
      source: 'web',
      method: 'mp.storage.set',
      params: { items: { new_key: 'migrated_val' } },
    })
    expect(setRes.result?.ok).toBe(true)

    const getRes = migrator.receive({
      v: 1,
      type: 'request',
      id: 'm2',
      source: 'web',
      method: 'mp.storage.get',
      params: { keys: ['legacy_key', 'new_key'] },
    })
    expect((getRes.result?.data as { items: Record<string, string> }).items).toEqual({
      legacy_key: 'old_val',
      new_key: 'migrated_val',
    })

    const commitRes = migrator.receive({
      v: 1,
      type: 'request',
      id: 'm3',
      source: 'web',
      method: 'mp.storage.commitMigration',
      params: { from_version: 1, to_version: 2 },
    })
    expect(commitRes.result?.ok).toBe(true)
    expect(migrator.getStoredSchemaVersion()).toBe(2)

    const oldDevice = new MockMiniAppBridge({ storedSchemaVersion: 2, targetSchemaVersion: 1 })
    const outdated = oldDevice.receive({
      v: 1,
      type: 'request',
      id: 'old-w1',
      source: 'web',
      method: 'mp.storage.set',
      params: { items: { legacy_key: 'corrupt' } },
    })
    expect(outdated.result?.ok).toBe(false)
    expect(outdated.result?.error?.code).toBe('storage_schema_outdated')
    expect(outdated.result?.meta.stored_schema_version).toBe(2)
  })
})
