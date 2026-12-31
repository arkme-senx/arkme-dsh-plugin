import { afterEach, describe, expect, it, vi } from 'vitest'
import { generateKeyPairSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import * as fs from 'node:fs'
import * as os from 'node:os'
import * as path from 'node:path'
import * as vm from 'node:vm'
import { generateKeyPairSync as genCryptoKeyPair, sign as ed25519Sign, createHash } from 'node:crypto'
import { ArkmeDesktopMiniAppRuntime } from '../../src/miniapps/desktop-runtime.js'
import { packMiniAppDirectoryToZip } from '../../src/miniapps/publisher.js'
import { generateMiniAppBlueprintFiles } from '../../src/miniapps/blueprints.js'
import { ARKME_UI_SCRIPT } from '../../src/miniapps/native-ui.generated.js'

const tempDirs: string[] = []
const activeRuntimes: ArkmeDesktopMiniAppRuntime[] = []

function makeTempDir(prefix: string): string {
  const dir = mkdtempSync(path.join(os.tmpdir(), prefix))
  tempDirs.push(dir)
  return dir
}

function sha256Hex(buf: Buffer | string): string {
  return createHash('sha256').update(buf).digest('hex')
}

function buildSignedBundle(opts: {
  extId: string
  name: string
  version: string
  privacyTier?: 'standard' | 'strict_isolated'
  permissions?: Array<{ scope: string; required: boolean; default_range: string; reason: string }>
  conversation?: Record<string, unknown>
  privateKey: ReturnType<typeof genCryptoKeyPair>['privateKey']
}) {
  const distDir = makeTempDir('arkme-cache-pkg-')
  const manifest = {
    format: 'arkme-miniapp',
    format_version: 1,
    name: opts.name,
    version: opts.version,
    min_bridge_version: opts.privacyTier === 'strict_isolated' ? '2.5.0' : '1.0.0',
    description: '统一缓存契约单测小程序',
    entry: 'index.html',
    icon: 'icon.png',
    age_rating: '4+',
    ...(opts.privacyTier ? { privacy_tier: opts.privacyTier } : {}),
    ...(opts.conversation ? { conversation: opts.conversation } : {}),
    permissions: opts.permissions ?? [],
    allowed_external_urls: [],
  }
  const manifestBytes = Buffer.from(JSON.stringify(manifest, null, 2), 'utf8')
  writeFileSync(path.join(distDir, 'manifest.json'), manifestBytes)
  writeFileSync(path.join(distDir, 'index.html'), '<!doctype html><html><head></head><body><div id="app">ok</div></body></html>')
  writeFileSync(path.join(distDir, 'icon.png'), Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==', 'base64'))
  const packed = packMiniAppDirectoryToZip(distDir)
  const manifestSha = packed.manifestSha256
  const publishedAt = Date.now()
  const payload = JSON.stringify({
    format_version: 4,
    artifact_kind: 'arkme-miniapp',
    extension_id: opts.extId,
    version: opts.version,
    execution_model: 'arkme-miniapp-webview',
    artifact_sha256: packed.artifactSha256,
    manifest_sha256: manifestSha,
    published_at: publishedAt,
    signing_key_id: 'test-k1',
  })
  const sig = ed25519Sign(null, Buffer.from(payload, 'utf8'), opts.privateKey).toString('base64')
  return { packed, manifestSha, publishedAt, sig }
}

afterEach(async () => {
  while (activeRuntimes.length > 0) {
    const rt = activeRuntimes.pop()!
    await rt.close()
  }
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()!
    rmSync(dir, { recursive: true, force: true })
  }
})

describe('Desktop unified MiniApp cache, mp.local disk persistence, and Local-First open', () => {
  it('persists mp.local saves across runtime restarts, isolates mp.cache with boot pre-injection, and protects bare saves on clearMiniAppCache', async () => {
    const { publicKey, privateKey } = genCryptoKeyPair('ed25519')
    const rawPubB64 = Buffer.from(publicKey.export({ format: 'der', type: 'spki' })).subarray(-32).toString('base64')
    const extId = 'mp-11112222333344445555666677778888'
    const v1 = buildSignedBundle({ extId, name: '缓存看板', version: '1.0.0', privateKey })
    const cacheDirectory = makeTempDir('arkme-cache-root-')
    let resolveCount = 0

    const makeRuntime = (webPort: number) => {
      const rt = new ArkmeDesktopMiniAppRuntime({
        cacheDirectory,
        environment: 'test',
        trustedSigningKeys: { 'test-k1': rawPubB64 },
        currentUserId: async () => 11,
        webPort,
        runtimeInvoke: async () => ({ ok: true, result: {} }),
        extensionPost: async (endpoint: string) => {
          if (endpoint === '/api/v1/extensions/resolve-install') {
            resolveCount += 1
            return {
              extension_id: extId,
              version: '1.0.0',
              artifact_kind: 'arkme-miniapp',
              artifact_url: 'https://cdn.example.test/v1.zip',
              artifact_sha256: v1.packed.artifactSha256,
              manifest_sha256: v1.manifestSha,
              published_at: v1.publishedAt,
              signing_key_id: 'test-k1',
              signature: v1.sig,
              visibility: 'private',
            } as never
          }
          return {} as never
        },
        fetchImpl: (async () => new Response(new Uint8Array(v1.packed.zipBytes), { status: 200 })) as typeof fetch,
      })
      activeRuntimes.push(rt)
      return rt
    }

    const rt1 = makeRuntime(36501)
    const s1 = await rt1.openCloud({ extensionId: extId })
    expect(resolveCount).toBe(1)

    // Write bare save + legacy __cache__: key into mp.local, and boot snapshot into mp.cache
    await rt1.handleBridgeCall({
      sessionId: s1.sessionId,
      envelope: {
        v: 1, type: 'request', id: '1', method: 'mp.local.set',
        params: { items: { game_save: '{"level":9}', '__cache__:old_view': '{"v":1,"payload":"legacy"}' } },
      },
    })
    const cacheSetRes = await rt1.handleBridgeCall({
      sessionId: s1.sessionId,
      envelope: {
        v: 1, type: 'request', id: '2', method: 'mp.cache.set',
        params: { items: { home_boot: '{"v":1,"saved_at":9999999999999,"ttl_ms":86400000,"payload":{"kpi":42}}' }, boot_keys: ['home_boot'] },
      },
    })
    expect((cacheSetRes.reply.result as { ok: boolean }).ok).toBe(true)

    // Restart runtime: mp.local AND mp.cache survive across restarts, AND Frame-0 bridge script pre-injects __ARKME_BOOT_CACHE__
    await rt1.close()
    const rt2 = makeRuntime(36502)
    const s2 = await rt2.openCloud({ extensionId: extId })

    const localGet = await rt2.handleBridgeCall({
      sessionId: s2.sessionId,
      envelope: { v: 1, type: 'request', id: '3', method: 'mp.local.get', params: { keys: ['game_save'] } },
    })
    expect((localGet.reply.result as { data: { items: Record<string, string> } }).data.items.game_save).toBe('{"level":9}')

    const bridgeUrl = s2.previewUrl.replace(/index\.html.*$/, '__arkme_desktop_mp_bridge__.js')
    const bridgeResp = await fetch(bridgeUrl)
    const bridgeCode = await bridgeResp.text()
    expect(bridgeCode).toContain('window.__ARKME_BOOT_CACHE__')
    expect(bridgeCode).toContain('home_boot')

    // Storage summary separates cleanable caches from protected local saves
    const beforeClear = await rt2.getStorageSummary({ extensionId: extId })
    expect(beforeClear.cleanableCacheBytes).toBeGreaterThan(0)
    expect(beforeClear.protectedLocalSaveBytes).toBeGreaterThan(0)
    expect(beforeClear.activeBundleBytes).toBeGreaterThan(0)

    // Clearing cache removes app-cache + __cache__:* legacy keys, while 100% preserving bare `game_save`
    const clearRes = await rt2.clearMiniAppCache({ extensionId: extId })
    expect(clearRes.clearedBytes).toBeGreaterThan(0)
    expect(clearRes.preservedSaveBytes).toBeGreaterThan(0)

    const afterLocal = await rt2.handleBridgeCall({
      sessionId: s2.sessionId,
      envelope: { v: 1, type: 'request', id: '4', method: 'mp.local.get', params: { keys: ['game_save', '__cache__:old_view'] } },
    })
    const afterItems = (afterLocal.reply.result as { data: { items: Record<string, string | null> } }).data.items
    expect(afterItems.game_save).toBe('{"level":9}')
    expect(afterItems['__cache__:old_view']).toBeNull()

    const afterCache = await rt2.handleBridgeCall({
      sessionId: s2.sessionId,
      envelope: { v: 1, type: 'request', id: '5', method: 'mp.cache.get', params: { keys: ['home_boot'] } },
    })
    expect((afterCache.reply.result as { data: { items: Record<string, string | null> } }).data.items.home_boot).toBeNull()

    // Stale epoch write is safely ignored instead of resurrecting deleted cache
    const staleWrite = await rt2.handleBridgeCall({
      sessionId: s2.sessionId,
      envelope: { v: 1, type: 'request', id: '6', method: 'mp.cache.set', params: { items: { home_boot: 'stale' }, epoch: 0 } },
    })
    expect((staleWrite.reply.result as { data: { ignored_stale_epoch?: boolean } }).data.ignored_stale_epoch).toBe(true)
  })

  it('strictly blocks mp.cache.* and disk persistence for privacy_tier="strict_isolated" MiniApps', async () => {
    const { publicKey, privateKey } = genCryptoKeyPair('ed25519')
    const rawPubB64 = Buffer.from(publicKey.export({ format: 'der', type: 'spki' })).subarray(-32).toString('base64')
    const extId = 'mp-aaaaaaaabbbbbbbbccccccccdddddddd'
    const pkg = buildSignedBundle({ extId, name: '私密归档', version: '1.0.0', privacyTier: 'strict_isolated', privateKey })
    const cacheDirectory = makeTempDir('arkme-strict-cache-')

    const makeRuntime = (webPort: number) => {
      const rt = new ArkmeDesktopMiniAppRuntime({
        cacheDirectory,
        environment: 'test',
        trustedSigningKeys: { 'test-k1': rawPubB64 },
        currentUserId: async () => 11,
        webPort,
        runtimeInvoke: async () => ({ ok: true, result: {} }),
        extensionPost: async (endpoint: string) => {
          if (endpoint === '/api/v1/extensions/resolve-install') {
            return {
              extension_id: extId,
              version: '1.0.0',
              artifact_kind: 'arkme-miniapp',
              artifact_url: 'https://cdn.example.test/strict.zip',
              artifact_sha256: pkg.packed.artifactSha256,
              manifest_sha256: pkg.manifestSha,
              published_at: pkg.publishedAt,
              signing_key_id: 'test-k1',
              signature: pkg.sig,
              visibility: 'private',
              privacy_tier: 'strict_isolated',
            } as never
          }
          return {} as never
        },
        fetchImpl: (async () => new Response(new Uint8Array(pkg.packed.zipBytes), { status: 200 })) as typeof fetch,
      })
      activeRuntimes.push(rt)
      return rt
    }

    const rt1 = makeRuntime(36511)
    const s1 = await rt1.openCloud({ extensionId: extId })
    const cacheDenied = await rt1.handleBridgeCall({
      sessionId: s1.sessionId,
      envelope: { v: 1, type: 'request', id: '1', method: 'mp.cache.set', params: { items: { x: '1' } } },
    })
    expect((cacheDenied.reply.result as { ok: boolean; error: { code: string } }).ok).toBe(false)
    expect((cacheDenied.reply.result as { error: { code: string } }).error.code).toBe('permission_denied')

    // mp.local stays ephemeral in memory only for strict_isolated and vanishes across reopen
    await rt1.handleBridgeCall({
      sessionId: s1.sessionId,
      envelope: { v: 1, type: 'request', id: '2', method: 'mp.local.set', params: { items: { secret: 'ephemeral' } } },
    })
    await rt1.close()

    const rt2 = makeRuntime(36512)
    const s2 = await rt2.openCloud({ extensionId: extId })
    const getAfter = await rt2.handleBridgeCall({
      sessionId: s2.sessionId,
      envelope: { v: 1, type: 'request', id: '3', method: 'mp.local.get', params: { keys: ['secret'] } },
    })
    expect((getAfter.reply.result as { data: { items: Record<string, string | null> } }).data.items.secret).toBeNull()
  })

  it('generates insight-dashboard blueprint with boot_cache=swr and ui.swr()', () => {
    const files = generateMiniAppBlueprintFiles({
      blueprint: 'insight-dashboard',
      name: '统计洞察',
      description: '秒开缓存看板',
      version: '1.0.0',
    })
    const manifest = JSON.parse(String(files['manifest.json']))
    expect(manifest.display.boot_cache).toBe('swr')
    expect(String(files['assets/app.js'])).toContain('ui.swr')
    expect(String(files['assets/arkme-ui.js'])).toContain('api.swr')
    expect(String(files['assets/arkme-ui.js'])).toContain('expectedHostEpoch')
    expect(String(files['assets/arkme-ui.js'])).toContain('__ARKME_BOOT_CACHE_EPOCH__')
  })

  it('enforces background revocation, server-authoritative strict_isolated escalation, active bundle protection, and bridge epoch injection', async () => {
    const { publicKey, privateKey } = genCryptoKeyPair('ed25519')
    const rawPubB64 = Buffer.from(publicKey.export({ format: 'der', type: 'spki' })).subarray(-32).toString('base64')
    const extId = 'mp-99998888777766665555444433332222'
    const pkgV1 = buildSignedBundle({ extId, name: '后台校验测试', version: '1.0.0', privateKey })
    const cacheDirectory = makeTempDir('arkme-bg-guard-')
    let bgBehavior: 'ok' | 'escalate_strict' | 'revoked' = 'ok'

    const makeRuntime = (webPort: number) => {
      const rt = new ArkmeDesktopMiniAppRuntime({
        cacheDirectory,
        environment: 'test',
        trustedSigningKeys: { 'test-k1': rawPubB64 },
        currentUserId: async () => 11,
        webPort,
        runtimeInvoke: async () => ({ ok: true, result: {} }),
        extensionPost: async (endpoint: string) => {
          if (endpoint === '/api/v1/extensions/resolve-install') {
            if (bgBehavior === 'revoked') {
              return { extension_id: extId, revoked: true } as never
            }
            return {
              extension_id: extId,
              version: '1.0.0',
              artifact_kind: 'arkme-miniapp',
              artifact_url: 'https://cdn.example.test/v1.zip',
              artifact_sha256: pkgV1.packed.artifactSha256,
              manifest_sha256: pkgV1.manifestSha,
              published_at: pkgV1.publishedAt,
              signing_key_id: 'test-k1',
              signature: pkgV1.sig,
              visibility: 'private',
              ...(bgBehavior === 'escalate_strict' ? { privacy_tier: 'strict_isolated' } : {}),
            } as never
          }
          return {} as never
        },
        fetchImpl: (async () => new Response(new Uint8Array(pkgV1.packed.zipBytes), { status: 200 })) as typeof fetch,
      })
      activeRuntimes.push(rt)
      return rt
    }

    const rt = makeRuntime(36521)
    const s1 = await rt.openCloud({ extensionId: extId })
    // Bridge script injects __ARKME_BOOT_CACHE_EPOCH__ for non-strict_isolated sessions
    const bridgeJs = await (await fetch(new URL('__arkme_desktop_mp_bridge__.js', s1.previewUrl).toString())).text()
    expect(bridgeJs).toContain('window.__ARKME_BOOT_CACHE_EPOCH__ = 0;')
    expect(bridgeJs).toContain('if (req.epoch === undefined && typeof _epoch === \'number\') req.epoch = _epoch;')

    // Trigger Local-First open with background server-side escalation to strict_isolated
    rt.destroySession(s1.sessionId)
    bgBehavior = 'escalate_strict'
    const s2 = await rt.openCloud({ extensionId: extId })
    // Wait briefly for background refresh task to finish kicking & purging strict_isolated meta
    await new Promise((r) => setTimeout(r, 120))
    const callAfterEscalation = await rt.handleBridgeCall({
      sessionId: s2.sessionId,
      envelope: { v: 1, type: 'request', id: 'esc-1', method: 'mp.cache.getMeta', params: {} },
    })
    expect((callAfterEscalation.reply.result as { ok: boolean }).ok).toBe(false)

    // Reopening now takes slow path and enforces strict_isolated on mp.cache.set
    const s3 = await rt.openCloud({ extensionId: extId })
    const deniedAfterReopen = await rt.handleBridgeCall({
      sessionId: s3.sessionId,
      envelope: { v: 1, type: 'request', id: 'esc-2', method: 'mp.cache.set', params: { items: { k: 'v' } } },
    })
    expect((deniedAfterReopen.reply.result as { ok: boolean }).ok).toBe(false)

    // clearMiniAppBundle cleanly closes active session and deletes unpacked bundle, then reopen re-downloads
    const bundleClear = await rt.clearMiniAppBundle({ extensionId: extId })
    expect(bundleClear.skippedActive).toBe(false)
    expect(bundleClear.clearedBytes).toBeGreaterThan(0)
    bgBehavior = 'ok'
    const s4 = await rt.openCloud({ extensionId: extId })
    expect(s4.extensionId).toBe(extId)
    rt.destroySession(s4.sessionId)
  })

  it('invalidates Local-First meta on undefined->public visibility change and isolates anonymous uid=0 cache buckets', async () => {
    const { publicKey, privateKey } = genCryptoKeyPair('ed25519')
    const rawPubB64 = Buffer.from(publicKey.export({ format: 'der', type: 'spki' })).subarray(-32).toString('base64')
    const extId = 'mp-77776666555544443333222211110000'
    const pkg = buildSignedBundle({ extId, name: '可见性变更测试', version: '1.0.0', privateKey })
    const cacheDirectory = makeTempDir('arkme-vis-anon-')
    let serverVisibility: string | undefined = undefined
    let resolveCalls = 0
    let currentUid = 11

    const rt = new ArkmeDesktopMiniAppRuntime({
      cacheDirectory,
      environment: 'test',
      trustedSigningKeys: { 'test-k1': rawPubB64 },
      currentUserId: async () => currentUid,
      webPort: 36529,
      runtimeInvoke: async () => ({ ok: true, result: {} }),
      extensionPost: async (endpoint: string) => {
        if (endpoint === '/api/v1/extensions/resolve-install') {
          resolveCalls += 1
          return {
            extension_id: extId,
            version: '1.0.0',
            artifact_kind: 'arkme-miniapp',
            artifact_url: 'https://cdn.example.test/vis.zip',
            artifact_sha256: pkg.packed.artifactSha256,
            manifest_sha256: pkg.manifestSha,
            published_at: pkg.publishedAt,
            signing_key_id: 'test-k1',
            signature: pkg.sig,
            ...(serverVisibility ? { visibility: serverVisibility } : {}),
          } as never
        }
        return {} as never
      },
      fetchImpl: (async () => new Response(new Uint8Array(pkg.packed.zipBytes), { status: 200 })) as typeof fetch,
    })
    activeRuntimes.push(rt)

    const s1 = await rt.openCloud({ extensionId: extId })
    rt.destroySession(s1.sessionId)
    expect(resolveCalls).toBe(1)

    // Visibility changes from undefined -> public on same version; Local-First open triggers background refresh which invalidates meta
    serverVisibility = 'public'
    const s2 = await rt.openCloud({ extensionId: extId })
    await new Promise((r) => setTimeout(r, 120))
    rt.destroySession(s2.sessionId)
    expect(resolveCalls).toBe(2)

    // Next open MUST run live resolve because stale meta was invalidated on visibility transition
    const s3 = await rt.openCloud({ extensionId: extId })
    expect(resolveCalls).toBe(3)
    rt.destroySession(s3.sessionId)

    // Anonymous (uid=0) sessions must NOT share mp.cache across sessions
    currentUid = 0
    const anon1 = await rt.openCloud({ extensionId: extId })
    await rt.handleBridgeCall({
      sessionId: anon1.sessionId,
      envelope: { v: 1, type: 'request', id: 'a1', method: 'mp.cache.set', params: { items: { secret_k: 'anon1_val' } } },
    })
    const anon2 = await rt.openCloud({ extensionId: extId })
    const anon2Get = await rt.handleBridgeCall({
      sessionId: anon2.sessionId,
      envelope: { v: 1, type: 'request', id: 'a2', method: 'mp.cache.get', params: { keys: ['secret_k'] } },
    })
    expect((anon2Get.reply.result as { data: { items: Record<string, string | null> } }).data.items.secret_k).toBeNull()
  })

  it('executes real arkme-ui.js SWR state machine: native clear invalidation, epoch anti-resurrection, error contract, and large legacy eviction', async () => {
    const loadArkmeUI = (win: Record<string, unknown>) => {
      const ctx = vm.createContext({
        window: win,
        document: {
          hidden: false,
          addEventListener: () => {},
        },
        Blob,
        Date,
        Promise,
        Object,
        Array,
        JSON,
        Math,
        Error,
        Number,
        String,
        isFinite,
      })
      win.window = win
      win.addEventListener = () => {}
      vm.runInContext(ARKME_UI_SCRIPT, ctx)
      return win.arkmeUI as {
        cache: {
          readBoot: (k: string) => unknown
          get: (k: string) => Promise<{ data: unknown; source: string } | null>
          set: (k: string, v: unknown, opts?: Record<string, unknown>) => Promise<boolean>
          clear: () => Promise<void>
        }
        swr: (k: string, fetcher: () => Promise<unknown>, opts?: Record<string, unknown>) => Promise<Record<string, unknown>>
      }
    }

    // 1) Native clear replacing window.__ARKME_BOOT_CACHE__ = {} invalidates cached boot snapshot (F2)
    //    AND clear during in-flight fetcher prevents stale fallback & passes { hadCached } to onError (F6/F5)
    let epoch = 0
    const store = new Map<string, string>()
    const initialEnvelope = JSON.stringify({ v: 1, saved_at: Date.now(), ttl_ms: 60_000, payload: { title: 'boot-v1' } })
    store.set('home', initialEnvelope)
    const win1: Record<string, unknown> = {
      __ARKME_BOOT_CACHE__: { home: initialEnvelope },
      __ARKME_BOOT_CACHE_EPOCH__: 0,
      mp: {
        cache: {
          getMeta: async () => ({ epoch, key_count: store.size, bytes_used: 0 }),
          get: async ({ keys }: { keys: string[] }) => ({
            epoch,
            items: Object.fromEntries(keys.map((k) => [k, store.get(k) ?? null])),
          }),
          set: async ({ items, epoch: reqEpoch }: { items: Record<string, string>; epoch?: number }) => {
            if (reqEpoch !== undefined && reqEpoch !== epoch) {
              return { epoch, ignored_stale_epoch: true, key_count: store.size, bytes_used: 0 }
            }
            for (const [k, v] of Object.entries(items)) store.set(k, v)
            return { epoch, key_count: store.size, bytes_used: 0 }
          },
          clear: async () => {
            epoch += 1
            store.clear()
            win1.__ARKME_BOOT_CACHE__ = {}
            return { epoch, cleared: true, key_count: 0, bytes_used: 0 }
          },
        },
      },
    }
    const ui1 = loadArkmeUI(win1)
    expect(ui1.cache.readBoot('home')).not.toBeNull()
    await (win1.mp as { cache: { clear: () => Promise<unknown> } }).cache.clear()
    expect(ui1.cache.readBoot('home')).toBeNull()

    // Re-seed and verify clear during in-flight fetcher does NOT fall back to cleared cache and passes { hadCached: false }
    await ui1.cache.set('home', { title: 'v2' }, { boot: true })
    let rejectFetch!: (e: Error) => void
    let capturedErrMeta: unknown = null
    const swrPromise = ui1.swr(
      'home',
      () => new Promise((_, rej) => { rejectFetch = rej }),
      {
        onError: (_err: unknown, meta: unknown) => { capturedErrMeta = meta },
      },
    )
    await ui1.cache.clear()
    rejectFetch(new Error('offline'))
    await expect(swrPromise).rejects.toThrow('offline')
    expect(capturedErrMeta).toEqual({ hadCached: false })

    // 2) First native set when hostCacheEpoch is null fetches getMeta() epoch first so concurrent clear blocks resurrection (F3)
    let epoch2 = 5
    const store2 = new Map<string, string>()
    let releaseSet!: () => void
    let setStarted!: () => void
    const setStartedPromise = new Promise<void>((r) => { setStarted = r })
    let seenSetEpoch: number | undefined
    const win2: Record<string, unknown> = {
      mp: {
        cache: {
          getMeta: async () => ({ epoch: epoch2, key_count: store2.size, bytes_used: 0 }),
          get: async ({ keys }: { keys: string[] }) => ({
            epoch: epoch2,
            items: Object.fromEntries(keys.map((k) => [k, store2.get(k) ?? null])),
          }),
          set: async ({ items, epoch: reqEpoch }: { items: Record<string, string>; epoch?: number }) => {
            seenSetEpoch = reqEpoch
            setStarted()
            await new Promise<void>((r) => { releaseSet = r })
            if (reqEpoch !== undefined && reqEpoch !== epoch2) {
              return { epoch: epoch2, ignored_stale_epoch: true, key_count: store2.size, bytes_used: 0 }
            }
            for (const [k, v] of Object.entries(items)) store2.set(k, v)
            return { epoch: epoch2, key_count: store2.size, bytes_used: 0 }
          },
          clear: async () => {
            epoch2 += 1
            store2.clear()
            return { epoch: epoch2, cleared: true, key_count: 0, bytes_used: 0 }
          },
        },
      },
    }
    const ui2 = loadArkmeUI(win2)
    const pendingSet = ui2.cache.set('race_key', { ok: true })
    await setStartedPromise
    expect(seenSetEpoch).toBe(5)
    await ui2.cache.clear()
    releaseSet()
    expect(await pendingSet).toBe(false)
    expect(store2.size).toBe(0)

    // 3) Legacy fallback eviction handles 40 KiB entries under 192 KiB batch get limit without failing (F5)
    const legacyStore = new Map<string, string>()
    const bigPayload = 'x'.repeat(40 * 1024)
    for (let i = 0; i < 6; i += 1) {
      legacyStore.set(`__cache__:old_${i}`, JSON.stringify({ v: 1, saved_at: 1000 + i, ttl_ms: 60_000, payload: bigPayload }))
    }
    legacyStore.set('user_save', 'protected')
    let quotaHitOnce = false
    const win3: Record<string, unknown> = {
      mp: {
        local: {
          listKeys: async ({ prefix }: { prefix?: string }) => ({
            keys: [...legacyStore.keys()].filter((k) => !prefix || k.startsWith(prefix)),
          }),
          get: async ({ keys }: { keys: string[] }) => {
            let bytes = 0
            const items: Record<string, string | null> = {}
            for (const k of keys) {
              const v = legacyStore.get(k) ?? null
              bytes += v ? v.length : 4
              if (bytes > 192 * 1024) throw { code: 'payload_too_large' }
              items[k] = v
            }
            return { items }
          },
          set: async ({ items }: { items: Record<string, string> }) => {
            if (!quotaHitOnce && legacyStore.size >= 7) {
              quotaHitOnce = true
              throw { code: 'quota_exceeded' }
            }
            for (const [k, v] of Object.entries(items)) legacyStore.set(k, v)
            return { key_count: legacyStore.size }
          },
          remove: async ({ keys }: { keys: string[] }) => {
            for (const k of keys) legacyStore.delete(k)
            return { key_count: legacyStore.size }
          },
        },
      },
    }
    const ui3 = loadArkmeUI(win3)
    const legacyOk = await ui3.cache.set('new_big', { ok: true })
    expect(legacyOk).toBe(true)
    expect(legacyStore.get('user_save')).toBe('protected')
    expect(legacyStore.has('__cache__:new_big')).toBe(true)
    expect(legacyStore.has('__cache__:old_0')).toBe(false)
  })

  it('hits Local-First fast-path for direct_auto and granted single_card (while failing closed for ungranted single_card and non-cacheable modes), supports quick_note official calendar, bounded offline fallback, and sanitized Frame-0 bootstrap.chat_stats', async () => {
    const { publicKey, privateKey } = genCryptoKeyPair('ed25519')
    const rawPubB64 = Buffer.from(publicKey.export({ format: 'der', type: 'spki' })).subarray(-32).toString('base64')

    // 1. Exhaustive server open_policy.mode contract verification (zero-perm apps are already grantsConfirmed=true)
    const policyCases: Array<{ mode: string; expectCacheHit: boolean; extId: string }> = [
      { mode: 'direct_auto', expectCacheHit: true, extId: 'mp-11110000111100001111000011110001' },
      { mode: 'direct_provisional', expectCacheHit: false, extId: 'mp-11110000111100001111000011110002' },
      { mode: 'single_card', expectCacheHit: true, extId: 'mp-11110000111100001111000011110003' },
      { mode: 'legacy', expectCacheHit: false, extId: 'mp-11110000111100001111000011110004' },
      { mode: 'future_unknown_mode', expectCacheHit: false, extId: 'mp-11110000111100001111000011110005' },
    ]
    const cacheDirectory = makeTempDir('arkme-open-policy-lf-')
    const resolveCounts = new Map<string, number>()
    const bundles = new Map<string, ReturnType<typeof buildSignedBundle>>()
    const modeByExt = new Map<string, string>()
    for (const tc of policyCases) {
      bundles.set(tc.extId, buildSignedBundle({ extId: tc.extId, name: `P-${tc.mode.slice(0, 12)}`, version: '1.0.0', privateKey }))
      modeByExt.set(tc.extId, tc.mode)
    }

    // Conversation-bound MiniApp with conversation:mount + direct/group support
    const convExtId = 'mp-22220000222200002222000022220001'
    const convPkg = buildSignedBundle({
      extId: convExtId,
      name: '对话工具',
      version: '1.0.0',
      permissions: [{ scope: 'conversation:mount', required: true, default_range: 'conversation', reason: '挂在对话内' }],
      conversation: {
        supported_kinds: ['direct', 'group'],
        presentation: 'fullscreen',
      },
      privateKey,
    })

    const rt = new ArkmeDesktopMiniAppRuntime({
      cacheDirectory,
      environment: 'test',
      trustedSigningKeys: { 'test-k1': rawPubB64 },
      currentUserId: async () => 11,
      webPort: 36544,
      runtimeInvoke: async () => ({ ok: true, result: {} }),
      extensionPost: async (endpoint: string, body?: unknown) => {
        if (endpoint === '/api/v1/extensions/resolve-install') {
          const reqId = String((body as { extension_id?: string } | undefined)?.extension_id ?? '')
          resolveCounts.set(reqId, (resolveCounts.get(reqId) ?? 0) + 1)
          if (reqId === convExtId) {
            return {
              extension_id: convExtId,
              version: '1.0.0',
              artifact_kind: 'arkme-miniapp',
              artifact_url: `https://cdn.example.test/${convExtId}.zip`,
              artifact_sha256: convPkg.packed.artifactSha256,
              manifest_sha256: convPkg.manifestSha,
              published_at: convPkg.publishedAt,
              signing_key_id: 'test-k1',
              signature: convPkg.sig,
              visibility: 'private',
              first_party_official: true,
              open_policy: {
                policy_version: 'v2',
                mode: 'direct_auto',
                redline_safe: true,
                auto_grants: [{ scope: 'conversation:mount', range: 'conversation' }],
              },
            } as never
          }
          const pkg = bundles.get(reqId)!
          const mode = modeByExt.get(reqId)!
          return {
            extension_id: reqId,
            version: '1.0.0',
            artifact_kind: 'arkme-miniapp',
            artifact_url: `https://cdn.example.test/${reqId}.zip`,
            artifact_sha256: pkg.packed.artifactSha256,
            manifest_sha256: pkg.manifestSha,
            published_at: pkg.publishedAt,
            signing_key_id: 'test-k1',
            signature: pkg.sig,
            visibility: 'private',
            first_party_official: true,
            open_policy: {
              policy_version: 'v2',
              mode,
              redline_safe: true,
              auto_grants: [],
            },
          } as never
        }
        if (endpoint === '/api/v1/miniapps/grants/get') {
          throw Object.assign(new Error('not found'), { upstreamStatus: 404 })
        }
        return { ok: true } as never
      },
      fetchImpl: (async (url: string | URL) => {
        const strUrl = String(url)
        if (strUrl.includes(convExtId)) {
          return new Response(new Uint8Array(convPkg.packed.zipBytes), { status: 200 })
        }
        for (const [id, pkg] of bundles) {
          if (strUrl.includes(id)) {
            return new Response(new Uint8Array(pkg.packed.zipBytes), { status: 200 })
          }
        }
        return new Response(null, { status: 404 })
      }) as typeof fetch,
    })
    activeRuntimes.push(rt)

    let policyResolveGate: Promise<void> | null = null
    let releasePolicyResolveGate: (() => void) | null = null
    const origPostForPolicy = (rt as unknown as { options: { extensionPost: (e: string, b?: unknown) => Promise<unknown> } }).options.extensionPost
    ;(rt as unknown as { options: { extensionPost: (e: string, b?: unknown) => Promise<unknown> } }).options.extensionPost = async (e, b) => {
      if (policyResolveGate && e === '/api/v1/extensions/resolve-install') {
        await policyResolveGate
      }
      return await origPostForPolicy(e, b)
    }

    for (const tc of policyCases) {
      const s1 = await rt.openCloud({ extensionId: tc.extId })
      rt.destroySession(s1.sessionId)
      expect(resolveCounts.get(tc.extId)).toBe(1)

      if (tc.expectCacheHit) {
        // Gate resolve-install: second open MUST resolve immediately via Local-First while network is blocked!
        policyResolveGate = new Promise<void>((r) => { releasePolicyResolveGate = r })
        const s2 = await rt.openCloud({ extensionId: tc.extId })
        expect(s2.grantsConfirmed).toBe(true)
        expect(resolveCounts.get(tc.extId)).toBe(1)
        rt.destroySession(s2.sessionId)
        // Release gate and wait for background refresh to complete & verify meta is NOT deleted for direct_auto
        const release2 = releasePolicyResolveGate!
        policyResolveGate = null
        releasePolicyResolveGate = null
        release2()
        await new Promise((r) => setTimeout(r, 120))
        expect(resolveCounts.get(tc.extId)).toBe(2)

        // Third open after background refresh MUST STILL hit Local-First while network is blocked!
        policyResolveGate = new Promise<void>((r) => { releasePolicyResolveGate = r })
        const s3 = await rt.openCloud({ extensionId: tc.extId })
        expect(s3.grantsConfirmed).toBe(true)
        expect(resolveCounts.get(tc.extId)).toBe(2)
        rt.destroySession(s3.sessionId)
        const release3 = releasePolicyResolveGate!
        policyResolveGate = null
        releasePolicyResolveGate = null
        release3()
        await new Promise((r) => setTimeout(r, 120))
        expect(resolveCounts.get(tc.extId)).toBe(3)
      } else {
        // Non-direct_auto modes fail-closed and run live resolve-install on every open
        const s2 = await rt.openCloud({ extensionId: tc.extId })
        rt.destroySession(s2.sessionId)
        expect(resolveCounts.get(tc.extId)).toBe(2)
      }
    }

    // 2. Conversation-bound MiniApp: first open resolves & auto-grants; second open in another conversation hits Local-First
    const conv1 = await rt.openCloud({
      extensionId: convExtId,
      conversationContext: { kind: 'direct', chatSessionUid: 'chat-a', sourceRef: 'src-a' },
    })
    expect(conv1.grantsConfirmed).toBe(true)
    expect(conv1.conversationKind).toBe('direct')
    expect(resolveCounts.get(convExtId)).toBe(1)
    rt.destroySession(conv1.sessionId)

    // Second open in a different group conversation hits Local-First immediately (and excludes from latest)
    let resolveBlocked = true
    let releaseConvRefresh!: () => void
    const convRefreshGate = new Promise<void>((r) => { releaseConvRefresh = r })
    const origExtPost = (rt as unknown as { options: { extensionPost: (e: string, b?: unknown) => Promise<unknown> } }).options.extensionPost
    ;(rt as unknown as { options: { extensionPost: (e: string, b?: unknown) => Promise<unknown> } }).options.extensionPost = async (e, b) => {
      if (resolveBlocked && e === '/api/v1/extensions/resolve-install') {
        await convRefreshGate
      }
      return await origExtPost(e, b)
    }

    const conv2 = await rt.openCloud({
      extensionId: convExtId,
      conversationContext: { kind: 'group', chatSessionUid: 'chat-b', sourceRef: 'src-b' },
    })
    expect(conv2.conversationKind).toBe('group')
    expect(conv2.grantsConfirmed).toBe(true)
    rt.destroySession(conv2.sessionId)

    // Unsupported conversation kind MUST still fail-closed even on Local-First cache hit!
    await expect(rt.openCloud({
      extensionId: convExtId,
      conversationContext: { kind: 'team_channel', chatSessionUid: 'team_conv:1', teamSide: 'team', sourceRef: 'conv-1' },
    })).rejects.toMatchObject({ code: 'miniapp-conversation-kind-unsupported' })

    resolveBlocked = false
    releaseConvRefresh()
    await new Promise((r) => setTimeout(r, 60))
  })

  it('keeps unconfirmed single_card fail-closed, enables Local-First + quick_note + bounded offline fallback + Frame-0 sanitized bootstrap.chat_stats after grant confirmation, and clears cache via hook', async () => {
    const { publicKey, privateKey } = genCryptoKeyPair('ed25519')
    const rawPubB64 = Buffer.from(publicKey.export({ format: 'der', type: 'spki' })).subarray(-32).toString('base64')
    const calExtId = 'mp-80db86f1f9af4a31b0e0b5effd508996' // Official TEST Conversation Calendar
    const calPkg = buildSignedBundle({
      extId: calExtId,
      name: '对话日历',
      version: '2.0.2',
      permissions: [
        { scope: 'conversation:mount', required: true, default_range: 'conversation', reason: '挂载日历' },
        { scope: 'chat:read', required: true, default_range: 'all', reason: '读取统计' },
      ],
      conversation: {
        supported_kinds: ['direct', 'group'],
      },
      privateKey,
    })

    const cacheDirectory = makeTempDir('arkme-cal-single-card-offline-')
    let resolveCount = 0
    let offlineError: Error | null = null
    let clearHookCalledWith: { environment: string; userId: number; extensionId?: string } | undefined
    const cachedStatsProvider = vi.fn(async () => ({
      session_kind: 'quick_note' as const,
      message_count: 15,
      active_days: 2,
      mutual_active_days: 0,
      daily_data: [
        { date: '2026-12-27', count: 5, first_record_uid: 'LEAK_SHOULD_STRIP' } as unknown as { date: string; count: number },
        { date: '2026-12-28', count: 10 },
      ],
      chat_session_uid: 'LEAK_SESSION_UID',
    }))

    const rt = new ArkmeDesktopMiniAppRuntime({
      cacheDirectory,
      environment: 'test',
      trustedSigningKeys: { 'test-k1': rawPubB64 },
      currentUserId: async () => 11,
      webPort: 36545,
      runtimeInvoke: async () => ({ ok: true, result: {} }),
      readCachedBoundConversationStats: cachedStatsProvider,
      onClearMiniAppCache: async (info) => { clearHookCalledWith = info },
      extensionPost: async (endpoint: string) => {
        if (endpoint === '/api/v1/extensions/resolve-install') {
          resolveCount += 1
          if (offlineError) throw offlineError
          return {
            extension_id: calExtId,
            version: '2.0.2',
            artifact_kind: 'arkme-miniapp',
            artifact_url: `https://cdn.example.test/${calExtId}.zip`,
            artifact_sha256: calPkg.packed.artifactSha256,
            manifest_sha256: calPkg.manifestSha,
            published_at: calPkg.publishedAt,
            signing_key_id: 'test-k1',
            signature: calPkg.sig,
            trust_tier: 'community',
            visibility: 'public',
            first_party_official: false,
            open_policy: {
              policy_version: 'v2',
              mode: 'single_card',
              redline_safe: true,
              auto_grants: [],
              prompt_scopes: ['conversation:mount', 'chat:read'],
            },
          } as never
        }
        if (endpoint === '/api/v1/miniapps/grants/get') {
          throw Object.assign(new Error('not found'), { upstreamStatus: 404 })
        }
        return { ok: true } as never
      },
      fetchImpl: (async () => new Response(new Uint8Array(calPkg.packed.zipBytes), { status: 200 })) as typeof fetch,
    })
    activeRuntimes.push(rt)

    // 1. Before user confirms grants, single_card MUST NOT hit Local-First AND bridge MUST NOT inject chat_stats
    const s1 = await rt.openCloud({
      extensionId: calExtId,
      conversationContext: { kind: 'quick_note', sourceRef: 'self-ref', timezone: 'Asia/Shanghai', timezoneOffsetMillis: 28_800_000 },
    })
    expect(s1.grantsConfirmed).toBe(false)
    expect(resolveCount).toBe(1)
    const ungrantedBridgeRes = await fetch(s1.previewUrl.replace(/index\.html$/, '__arkme_desktop_mp_bridge__.js'))
    const ungrantedBridgeJs = await ungrantedBridgeRes.text()
    expect(ungrantedBridgeJs).not.toContain('chat_stats')
    expect(cachedStatsProvider).not.toHaveBeenCalled()
    rt.destroySession(s1.sessionId)

    // Second open still unconfirmed -> MUST hit live resolve-install (fail-closed)
    const s2 = await rt.openCloud({
      extensionId: calExtId,
      conversationContext: { kind: 'quick_note', sourceRef: 'self-ref', timezone: 'Asia/Shanghai', timezoneOffsetMillis: 28_800_000 },
    })
    expect(resolveCount).toBe(2)
    expect(s2.grantsConfirmed).toBe(false)

    // 2. Confirm grants + public social ack -> subsequent opens hit 0ms Local-First even for quick_note!
    const confirmed = await rt.confirmGrants({
      sessionId: s2.sessionId,
      acknowledgePublicSocial: true,
      grants: [
        { scope: 'conversation:mount', range: 'conversation' },
        { scope: 'chat:read', range: 'all' },
      ],
    })
    expect(confirmed.grantsConfirmed).toBe(true)
    rt.destroySession(s2.sessionId)

    // Block network to prove 0ms Local-First works for granted single_card + official calendar quick_note
    offlineError = Object.assign(new Error('fetch failed'), { code: 'ECONNREFUSED' })
    const s3 = await rt.openCloud({
      extensionId: calExtId,
      conversationContext: { kind: 'quick_note', sourceRef: 'self-ref', timezone: 'Asia/Shanghai', timezoneOffsetMillis: 28_800_000 },
    })
    expect(s3.grantsConfirmed).toBe(true)
    expect(s3.conversationKind).toBe('quick_note')
    // Bridge script MUST inject sanitized Frame-0 bootstrap.chat_stats with zero raw ID leakage
    const grantedBridgeRes = await fetch(s3.previewUrl.replace(/index\.html$/, '__arkme_desktop_mp_bridge__.js'))
    const grantedBridgeJs = await grantedBridgeRes.text()
    expect(grantedBridgeJs).toContain('"chat_stats"')
    expect(grantedBridgeJs).toContain('"session_kind":"quick_note"')
    expect(grantedBridgeJs).toContain('"date":"2026-12-28","count":10')
    expect(grantedBridgeJs).not.toContain('LEAK_SHOULD_STRIP')
    expect(grantedBridgeJs).not.toContain('LEAK_SESSION_UID')
    rt.destroySession(s3.sessionId)

    // 3. Age cached meta to 5 days (> 24h online TTL, < 30d offline grace): offline transport error still succeeds!
    const metaFiles = fs.readdirSync(path.join(cacheDirectory)).filter((n) => n.startsWith('resolved-meta'))
    expect(metaFiles.length).toBeGreaterThan(0)
    const metaPath = path.join(cacheDirectory, metaFiles[0]!, 'test_u11', `${calExtId}.json`)
    const metaObj = JSON.parse(fs.readFileSync(metaPath, 'utf8')) as { savedAt: number }
    metaObj.savedAt = Date.now() - 5 * 24 * 60 * 60 * 1000
    fs.writeFileSync(metaPath, JSON.stringify(metaObj), 'utf8')

    const sOffline = await rt.openCloud({
      extensionId: calExtId,
      conversationContext: { kind: 'quick_note', sourceRef: 'self-ref', timezone: 'Asia/Shanghai' },
    })
    expect(sOffline.grantsConfirmed).toBe(true)
    rt.destroySession(sOffline.sessionId)

    // 4. HTTP 403, bare HTTP 503, and TLS certificate errors MUST NOT fall back to offline cache!
    offlineError = Object.assign(new Error('Forbidden'), { status: 403 })
    await expect(rt.openCloud({
      extensionId: calExtId,
      conversationContext: { kind: 'quick_note', sourceRef: 'self-ref', timezone: 'Asia/Shanghai' },
    })).rejects.toThrow('Forbidden')

    offlineError = Object.assign(new Error('Service Unavailable'), { httpStatus: 503 })
    await expect(rt.openCloud({
      extensionId: calExtId,
      conversationContext: { kind: 'quick_note', sourceRef: 'self-ref', timezone: 'Asia/Shanghai' },
    })).rejects.toThrow('Service Unavailable')

    offlineError = new TypeError('fetch failed', { cause: Object.assign(new Error('unable to verify leaf signature'), { code: 'UNABLE_TO_VERIFY_LEAF_SIGNATURE' }) })
    await expect(rt.openCloud({
      extensionId: calExtId,
      conversationContext: { kind: 'quick_note', sourceRef: 'self-ref', timezone: 'Asia/Shanghai' },
    })).rejects.toThrow('fetch failed')

    // 5. Beyond 30-day offline grace window MUST fail closed even on transport error!
    metaObj.savedAt = Date.now() - 31 * 24 * 60 * 60 * 1000
    fs.writeFileSync(metaPath, JSON.stringify(metaObj), 'utf8')
    offlineError = Object.assign(new Error('fetch failed'), { code: 'ENOTFOUND' })
    await expect(rt.openCloud({
      extensionId: calExtId,
      conversationContext: { kind: 'quick_note', sourceRef: 'self-ref', timezone: 'Asia/Shanghai' },
    })).rejects.toThrow('fetch failed')

    // 6. Clearing MiniApp cache triggers onClearMiniAppCache hook
    await rt.clearMiniAppCache({ extensionId: calExtId })
    expect(clearHookCalledWith).toEqual({ environment: 'test', userId: 11, extensionId: calExtId })
  })

  it('does not persist or reuse Local-First resolved metadata when a private MiniApp is opened via shareRef', async () => {
    const { publicKey, privateKey } = genCryptoKeyPair('ed25519')
    const rawPubB64 = Buffer.from(publicKey.export({ format: 'der', type: 'spki' })).subarray(-32).toString('base64')
    const extId = 'mp-22223333444455556666777788889999'
    const shareRef = 'extshare_0123456789abcdef0123456789abcdef'
    const pkg = buildSignedBundle({ extId, name: '私有分享看板', version: '1.0.0', privateKey })
    const cacheDirectory = makeTempDir('arkme-private-share-cache-')
    let allowDirect = false
    let offlineDirect = false
    let resolveCalls = 0

    const rt = new ArkmeDesktopMiniAppRuntime({
      cacheDirectory,
      environment: 'test',
      trustedSigningKeys: { 'test-k1': rawPubB64 },
      currentUserId: async () => 11,
      webPort: 36555,
      runtimeInvoke: async () => ({ ok: true, result: {} }),
      extensionPost: async (endpoint: string, body?: unknown) => {
        if (endpoint === '/api/v1/extensions/resolve-install') {
          resolveCalls += 1
          const sentShareRef = (body as { share_ref?: string } | undefined)?.share_ref
          if (sentShareRef === shareRef || allowDirect) {
            return {
              extension_id: extId,
              version: '1.0.0',
              artifact_kind: 'arkme-miniapp',
              artifact_url: 'https://cdn.example.test/private-share.zip',
              artifact_sha256: pkg.packed.artifactSha256,
              manifest_sha256: pkg.manifestSha,
              published_at: pkg.publishedAt,
              signing_key_id: 'test-k1',
              signature: pkg.sig,
              visibility: 'private',
              open_policy: { policy_version: 'v2', mode: 'direct_auto', redline_safe: true, auto_grants: [] },
            } as never
          }
          if (offlineDirect) {
            throw Object.assign(new Error('fetch failed'), { code: 'ENOTFOUND' })
          }
          throw Object.assign(new Error('share rotated'), { status: 403 })
        }
        return {} as never
      },
      fetchImpl: (async () => new Response(new Uint8Array(pkg.packed.zipBytes), { status: 200 })) as typeof fetch,
    })
    activeRuntimes.push(rt)

    // Seed a pre-existing resolved cache (e.g. formerly authorized user), then open via shareRef: meta must be removed.
    allowDirect = true
    const seeded = await rt.openCloud({ extensionId: extId })
    expect(rt.getLatestSession()?.sessionId).toBe(seeded.sessionId)
    rt.destroySession(seeded.sessionId)
    const metaFiles = fs.readdirSync(cacheDirectory).filter((n) => n.startsWith('resolved-meta'))
    expect(metaFiles.length).toBeGreaterThan(0)
    const metaPath = path.join(cacheDirectory, metaFiles[0]!, 'test_u11', `${extId}.json`)
    expect(fs.existsSync(metaPath)).toBe(true)

    allowDirect = false
    const viaShare = await rt.openCloud({ extensionId: extId, shareRef })
    // R3-001: keep share session alive and verify generic marketplace `latest` slot excludes it.
    expect(rt.getLatestSession()).toBeUndefined()
    expect(fs.existsSync(metaPath)).toBe(false)

    // Subsequent direct open online (after share rotation) and offline MUST fail closed even while share session stays open.
    const callsBeforeDirect = resolveCalls
    await expect(rt.openCloud({ extensionId: extId })).rejects.toThrow('share rotated')
    expect(resolveCalls).toBe(callsBeforeDirect + 1)

    offlineDirect = true
    await expect(rt.openCloud({ extensionId: extId })).rejects.toThrow('fetch failed')
    expect(resolveCalls).toBe(callsBeforeDirect + 2)
    rt.destroySession(viaShare.sessionId)
  })
})
