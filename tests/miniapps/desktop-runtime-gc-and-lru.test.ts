import { spawn } from 'node:child_process'
import { generateKeyPairSync, sign } from 'node:crypto'
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  statSync,
  symlinkSync,
  utimesSync,
  writeFileSync,
} from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import ts from 'typescript'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { createDesktopChatArchiveBridge } from '../../src/miniapps/chat-import-host-bridge.js'
import { ArkmeDesktopMiniAppRuntime } from '../../src/miniapps/desktop-runtime.js'
import { pruneCacheDirectories, touchCacheDirectoryAsync } from '../../src/miniapps/desktop-runtime/bundle-store.js'
import { packMiniAppDirectoryToZip } from '../../src/miniapps/publisher.js'
import { MINIAPP_PLACEHOLDER_ICON_PNG_BASE64 } from '../../src/miniapps/template.js'

const tempDirs: string[] = []
const runtimes: ArkmeDesktopMiniAppRuntime[] = []

function makeTempDir(prefix: string): string {
  const dir = mkdtempSync(path.join(os.tmpdir(), prefix))
  tempDirs.push(dir)
  return dir
}

function makeExtId(index: number): string {
  return `mp-${index.toString(16).padStart(32, '0')}`
}

function makeBundleDir(cacheDir: string, dirName: string, payloadBytes: number, mtimeSec: number): string {
  const dir = path.join(cacheDir, dirName)
  mkdirSync(dir, { recursive: true })
  writeFileSync(path.join(dir, 'manifest.json'), '{}')
  writeFileSync(path.join(dir, 'bundle.bin'), Buffer.alloc(payloadBytes, 0x61))
  const t = new Date(mtimeSec * 1000)
  utimesSync(dir, t, t)
  return dir
}

function makeSignedKeyPair() {
  const { publicKey, privateKey } = generateKeyPairSync('ed25519')
  const pubPem = publicKey.export({ type: 'spki', format: 'pem' }).toString()
  return {
    keyId: 'gc-lru-test-key-1',
    pubPem,
    signEnvelope(envelope: Record<string, unknown>): string {
      return sign(null, Buffer.from(JSON.stringify(envelope), 'utf8'), privateKey).toString('base64')
    },
  }
}

function buildSignedBundle(extensionId: string, version: string, extraPaddingBytes = 0) {
  const srcDir = makeTempDir('arkme-gc-src-')
  const manifestObj = {
    format: 'arkme-miniapp',
    format_version: 2,
    name: `GC Test ${version}`,
    version,
    min_bridge_version: '2.0.0',
    description: 'cache GC integration test',
    entry: 'index.html',
    icon: 'icon.png',
    allowed_external_urls: [],
    permissions: [],
  }
  const manifestBytes = Buffer.from(JSON.stringify(manifestObj))
  writeFileSync(path.join(srcDir, 'manifest.json'), manifestBytes)
  writeFileSync(path.join(srcDir, 'index.html'), '<!doctype html><html><body>ok</body></html>')
  writeFileSync(path.join(srcDir, 'icon.png'), Buffer.from(MINIAPP_PLACEHOLDER_ICON_PNG_BASE64, 'base64'))
  if (extraPaddingBytes > 0) {
    writeFileSync(path.join(srcDir, 'data.json'), JSON.stringify({ pad: 'x'.repeat(extraPaddingBytes) }))
  }
  const packed = packMiniAppDirectoryToZip(srcDir)
  return {
    extensionId,
    version,
    zipBuffer: packed.zipBytes,
    artifactSha256: packed.artifactSha256,
    manifestSha256: packed.manifestSha256,
  }
}

function makeLocalAppDir(options?: { withActivity?: boolean; withConversationMount?: boolean; withDelete?: boolean }): string {
  const dir = makeTempDir('arkme-lru-app-')
  const permissions: Array<{ scope: string; required: boolean; default_range: string; reason: string }> = []
  if (options?.withDelete) {
    permissions.push({ scope: 'arrangement:delete', required: false, default_range: 'all', reason: 'delete test' })
  }
  if (options?.withActivity) {
    permissions.push({ scope: 'activity:write', required: false, default_range: 'all', reason: 'activity test' })
  }
  if (options?.withConversationMount) {
    permissions.push({ scope: 'conversation:mount', required: true, default_range: 'conversation', reason: 'mount test' })
  }
  writeFileSync(
    path.join(dir, 'manifest.json'),
    JSON.stringify({
      format: 'arkme-miniapp',
      format_version: 2,
      name: 'LRU App',
      version: '1.0.0',
      min_bridge_version: '2.5.0',
      description: 'session LRU eviction test',
      entry: 'index.html',
      icon: 'icon.png',
      allowed_external_urls: [],
      ...(options?.withConversationMount ? { conversation: { supported_kinds: ['direct'] } } : {}),
    permissions,
    }),
  )
  writeFileSync(path.join(dir, 'index.html'), '<!doctype html><html><body>ok</body></html>')
  writeFileSync(path.join(dir, 'icon.png'), Buffer.from(MINIAPP_PLACEHOLDER_ICON_PNG_BASE64, 'base64'))
  return dir
}

afterEach(async () => {
  while (runtimes.length > 0) {
    await runtimes.pop()!.close()
  }
  while (tempDirs.length > 0) {
    rmSync(tempDirs.pop()!, { recursive: true, force: true })
  }
})

describe('desktop-runtime cacheDir quota LRU GC', () => {
  it('evicts oldest unpacked directories by entry count and byte quota while protecting grants, non-bundle dirs, symlinks, active sessions, and TOCTOU targets', async () => {
    const cacheDir = makeTempDir('arkme-gc-cache-')
    const outsideDir = makeTempDir('arkme-gc-outside-')
    const outsideSecret = path.join(outsideDir, 'keep.txt')
    writeFileSync(outsideSecret, 'never delete')

    const grantsPath = path.join(cacheDir, 'grants-v1.json')
    writeFileSync(grantsPath, '{"version":1}')
    const tmpPath = path.join(cacheDir, 'grants-v1.json.123.tmp')
    writeFileSync(tmpPath, '{}')
    const userDir = path.join(cacheDir, 'custom-user-dir')
    mkdirSync(userDir, { recursive: true })
    writeFileSync(path.join(userDir, 'note.txt'), 'keep me')
    const symlinkName = `${makeExtId(99)}-1.0.0-aaaaaaaaaaaa`
    symlinkSync(outsideDir, path.join(cacheDir, symlinkName))

    const d1Name = `${makeExtId(1)}-1.0.0-111111111111`
    const d2Name = `${makeExtId(2)}-1.0.0-222222222222`
    const d3Name = `sys-contacts-${makeExtId(3)}-1.0.0-333333333333`
    const d4Name = `${makeExtId(4)}-1.0.0-444444444444`

    const d1 = makeBundleDir(cacheDir, d1Name, 1024, 100) // oldest, protected
    const d2 = makeBundleDir(cacheDir, d2Name, 1024, 200) // second oldest, evictable
    const d3 = makeBundleDir(cacheDir, d3Name, 1024, 300) // third oldest, evictable
    const d4 = makeBundleDir(cacheDir, d4Name, 1024, 400) // newest

    // Entry-count eviction: protect d1 (active session / extracting), maxEntries = 2 -> evict oldest 2 evictable dirs.
    // Simulate d2 becoming protected right before deletion (TOCTOU guard) on the second check!
    // So d1 & d2 survive while d3 and d4 are evicted to reach maxEntries=2.
    let checks = 0
    const resEntries = await pruneCacheDirectories({
      cacheDir,
      maxEntries: 2,
      maxBytes: 1024 * 1024,
      getProtectedDirs: () => {
        checks += 1
        return checks >= 2 ? [d1, d2] : [d1]
      },
    })
    expect(existsSync(d1)).toBe(true)
    expect(existsSync(d2)).toBe(true)
    expect(existsSync(d3)).toBe(false)
    expect(existsSync(d4)).toBe(false)
    expect(resEntries.removed).toEqual([d3Name, d4Name])
    expect(existsSync(grantsPath)).toBe(true)
    expect(existsSync(tmpPath)).toBe(true)
    expect(existsSync(userDir)).toBe(true)
    expect(existsSync(outsideSecret)).toBe(true)

    // Byte-quota eviction + touchCacheDirectoryAsync recency refresh:
    // Add d5 (newer than original d2=200), then refresh d2 so d2 becomes newer than d5.
    // maxBytes=2200 keeps d1 (protected) + refreshed d2, evicting d5!
    const d5Name = `${makeExtId(5)}-1.0.0-555555555555`
    const d5 = makeBundleDir(cacheDir, d5Name, 1024, 500)
    await touchCacheDirectoryAsync(d2)
    expect(statSync(d2).mtimeMs).toBeGreaterThan(statSync(d5).mtimeMs)

    const resBytes = await pruneCacheDirectories({
      cacheDir,
      maxEntries: 10,
      maxBytes: 2200,
      getProtectedDirs: () => [d1],
    })
    expect(resBytes.removed).toEqual([d5Name])
    expect(existsSync(d1)).toBe(true)
    expect(existsSync(d2)).toBe(true)
    expect(existsSync(d5)).toBe(false)
    expect(existsSync(grantsPath)).toBe(true)
    expect(existsSync(outsideSecret)).toBe(true)
  })

  it('automatically prunes old unpacked cloud bundles after openCloud while keeping the active session rootDir and grants-v1.json', async () => {
    const cacheDir = makeTempDir('arkme-gc-rt-cache-')
    const key = makeSignedKeyPair()
    const b1 = buildSignedBundle(makeExtId(10), '1.0.0', 2048)
    const b2 = buildSignedBundle(makeExtId(11), '1.0.0', 2048)
    const b3 = buildSignedBundle(makeExtId(12), '1.0.0', 2048)
    const bundles = new Map([b1, b2, b3].map((b) => [b.extensionId, b]))

    const runtime = new ArkmeDesktopMiniAppRuntime({
      extensionPost: vi.fn(async (endpoint: string, body: Record<string, unknown>) => {
        if (endpoint === '/api/v1/extensions/resolve-install') {
          const extId = String(body.extension_id ?? '')
          const b = bundles.get(extId)!
          const publishedAt = 1735000000
          const envelope = {
            format_version: 4,
            artifact_kind: 'arkme-miniapp',
            extension_id: b.extensionId,
            version: b.version,
            execution_model: 'arkme-miniapp-webview',
            artifact_sha256: b.artifactSha256,
            manifest_sha256: b.manifestSha256,
            published_at: publishedAt,
            signing_key_id: key.keyId,
          }
          return {
            extension_id: b.extensionId,
            version: b.version,
            artifact_kind: 'arkme-miniapp',
            artifact_url: `https://example.invalid/${b.extensionId}.zip`,
            artifact_sha256: b.artifactSha256,
            manifest_sha256: b.manifestSha256,
            published_at: publishedAt,
            signing_key_id: key.keyId,
            signature: key.signEnvelope(envelope),
          } as never
        }
        return {} as never
      }),
      runtimeInvoke: vi.fn(async () => ({ ok: true as const, result: {} })),
      currentUserId: async () => 42,
      webPort: 18999,
      cacheDirectory: cacheDir,
      cacheMaxEntries: 2,
      trustedSigningKeys: { [key.keyId]: key.pubPem },
      fetchImpl: vi.fn(async (url: string | URL | Request) => {
        const extId = path.basename(String(url), '.zip')
        const b = bundles.get(extId)!
        return new Response(new Uint8Array(b.zipBuffer), { status: 200 })
      }) as typeof fetch,
    })
    runtimes.push(runtime)

    writeFileSync(path.join(cacheDir, 'grants-v1.json'), '{"version":1,"records":[]}')

    const s1 = await runtime.openCloud({ extensionId: b1.extensionId })
    // Destroy s1 so its unpacked directory is eligible for eviction once quota exceeds 2
    runtime.destroySession(s1.sessionId)
    await new Promise((r) => setTimeout(r, 20))

    const s2 = await runtime.openCloud({ extensionId: b2.extensionId })
    await new Promise((r) => setTimeout(r, 20))
    const s3 = await runtime.openCloud({ extensionId: b3.extensionId })

    await expect
      .poll(() => readdirSync(cacheDir).filter((name) => name.startsWith('mp-')).length, { timeout: 2_000 })
      .toBe(2)
    await runtime.close()
    runtimes.pop()

    const dirs = readdirSync(cacheDir).filter((name) => name.startsWith('mp-'))
    expect(dirs.length).toBe(2)
    expect(dirs).toContain(`${b2.extensionId}-${b2.version}-${b2.artifactSha256.slice(0, 12)}`)
    expect(dirs).toContain(`${b3.extensionId}-${b3.version}-${b3.artifactSha256.slice(0, 12)}`)
    expect(dirs).not.toContain(`${b1.extensionId}-${b1.version}-${b1.artifactSha256.slice(0, 12)}`)
    expect(existsSync(path.join(cacheDir, 'grants-v1.json'))).toBe(true)
    expect(s2.sessionId).not.toBe(s3.sessionId)
  })

  it('isolates bundle directories by cacheOwner while sharing grants-v1.json so cross-host GC never evicts active peer bundles', async () => {
    const sharedCacheDir = makeTempDir('arkme-gc-shared-')
    const key = makeSignedKeyPair()
    const b1 = buildSignedBundle(makeExtId(21), '1.0.0', 1024)
    const b2 = buildSignedBundle(makeExtId(22), '1.0.0', 1024)
    const b3 = buildSignedBundle(makeExtId(23), '1.0.0', 1024)
    const bundles = new Map([b1, b2, b3].map((b) => [b.extensionId, b]))

    const makeOwnerRuntime = (cacheOwner: string) => {
      const rt = new ArkmeDesktopMiniAppRuntime({
        extensionPost: vi.fn(async (endpoint: string, body: Record<string, unknown>) => {
          if (endpoint === '/api/v1/extensions/resolve-install') {
            const b = bundles.get(String(body.extension_id ?? ''))!
            const publishedAt = 1735000000
            const envelope = {
              format_version: 4,
              artifact_kind: 'arkme-miniapp',
              extension_id: b.extensionId,
              version: b.version,
              execution_model: 'arkme-miniapp-webview',
              artifact_sha256: b.artifactSha256,
              manifest_sha256: b.manifestSha256,
              published_at: publishedAt,
              signing_key_id: key.keyId,
            }
            return {
              extension_id: b.extensionId,
              version: b.version,
              artifact_kind: 'arkme-miniapp',
              artifact_url: `https://example.invalid/${b.extensionId}.zip`,
              artifact_sha256: b.artifactSha256,
              manifest_sha256: b.manifestSha256,
              published_at: publishedAt,
              signing_key_id: key.keyId,
              signature: key.signEnvelope(envelope),
            } as never
          }
          return {} as never
        }),
        runtimeInvoke: vi.fn(async () => ({ ok: true as const, result: {} })),
        currentUserId: async () => 99,
        webPort: 18999,
        cacheDirectory: sharedCacheDir,
        cacheOwner,
        cacheMaxEntries: 1,
        trustedSigningKeys: { [key.keyId]: key.pubPem },
        fetchImpl: vi.fn(async (url: string | URL | Request) => {
          const b = bundles.get(path.basename(String(url), '.zip'))!
          return new Response(new Uint8Array(b.zipBuffer), { status: 200 })
        }) as typeof fetch,
      })
      runtimes.push(rt)
      return rt
    }

    writeFileSync(path.join(sharedCacheDir, 'grants-v1.json'), '{"version":1,"records":[]}')
    const coreRt = makeOwnerRuntime('standalone-core')
    const dshRt = makeOwnerRuntime('dsh-plugin')

    const sCore = await coreRt.openCloud({ extensionId: b1.extensionId })
    const sDsh1 = await dshRt.openCloud({ extensionId: b2.extensionId })
    dshRt.destroySession(sDsh1.sessionId)
    await new Promise((r) => setTimeout(r, 20))
    await dshRt.openCloud({ extensionId: b3.extensionId })

    await expect
      .poll(
        () => readdirSync(path.join(sharedCacheDir, 'bundles-dsh-plugin')).filter((n) => n.startsWith('mp-')),
        { timeout: 2_000 },
      )
      .toEqual([`${b3.extensionId}-${b3.version}-${b3.artifactSha256.slice(0, 12)}`])

    // Standalone Core bundle must remain untouched and lazy asset fetch must still return 200
    expect(readdirSync(path.join(sharedCacheDir, 'bundles-standalone-core')).filter((n) => n.startsWith('mp-')))
      .toEqual([`${b1.extensionId}-${b1.version}-${b1.artifactSha256.slice(0, 12)}`])
    const lazyResp = await fetch(new URL('./data.json', sCore.previewUrl))
    expect(lazyResp.status).toBe(200)
    expect(existsSync(path.join(sharedCacheDir, 'grants-v1.json'))).toBe(true)
  })

  it('prunes pre-existing over-quota cache on initial cache-hit open and defers eviction until active sessions release', async () => {
    const cacheDir = makeTempDir('arkme-gc-hit-defer-')
    const key = makeSignedKeyPair()
    const b1 = buildSignedBundle(makeExtId(31), '1.0.0', 256)
    const b2 = buildSignedBundle(makeExtId(32), '1.0.0', 256)
    const b3 = buildSignedBundle(makeExtId(33), '1.0.0', 256)
    const bundles = new Map([b1, b2, b3].map((b) => [b.extensionId, b]))

    // Pre-seed all 3 unpacked dirs so opening b1/b2/b3 are pure cache hits (extractedFresh = false)
    const preSeed = async (b: ReturnType<typeof buildSignedBundle>, mtimeSec: number) => {
      const seedRt = new ArkmeDesktopMiniAppRuntime({
        extensionPost: vi.fn(async (endpoint: string, body: Record<string, unknown>) => {
          if (endpoint === '/api/v1/extensions/resolve-install') {
            const pkg = bundles.get(String(body.extension_id ?? ''))!
            const publishedAt = 1735000000
            const envelope = {
              format_version: 4,
              artifact_kind: 'arkme-miniapp',
              extension_id: pkg.extensionId,
              version: pkg.version,
              execution_model: 'arkme-miniapp-webview',
              artifact_sha256: pkg.artifactSha256,
              manifest_sha256: pkg.manifestSha256,
              published_at: publishedAt,
              signing_key_id: key.keyId,
            }
            return {
              extension_id: pkg.extensionId,
              version: pkg.version,
              artifact_kind: 'arkme-miniapp',
              artifact_url: `https://example.invalid/${pkg.extensionId}.zip`,
              artifact_sha256: pkg.artifactSha256,
              manifest_sha256: pkg.manifestSha256,
              published_at: publishedAt,
              signing_key_id: key.keyId,
              signature: key.signEnvelope(envelope),
            } as never
          }
          return {} as never
        }),
        runtimeInvoke: vi.fn(async () => ({ ok: true as const, result: {} })),
        currentUserId: async () => 55,
        webPort: 18999,
        cacheDirectory: cacheDir,
        cacheMaxEntries: 10,
        trustedSigningKeys: { [key.keyId]: key.pubPem },
        fetchImpl: vi.fn(async () => new Response(new Uint8Array(b.zipBuffer), { status: 200 })) as typeof fetch,
      })
      await seedRt.openCloud({ extensionId: b.extensionId })
      await seedRt.close()
      const dir = path.join(cacheDir, `${b.extensionId}-${b.version}-${b.artifactSha256.slice(0, 12)}`)
      utimesSync(dir, new Date(mtimeSec * 1000), new Date(mtimeSec * 1000))
      return dir
    }

    const d1 = await preSeed(b1, 100)
    const d2 = await preSeed(b2, 200)
    const d3 = await preSeed(b3, 300)

    const makePost = () => vi.fn(async (endpoint: string, body: Record<string, unknown>) => {
      if (endpoint === '/api/v1/extensions/resolve-install') {
        const pkg = bundles.get(String(body.extension_id ?? ''))!
        const publishedAt = 1735000000
        const envelope = {
          format_version: 4,
          artifact_kind: 'arkme-miniapp',
          extension_id: pkg.extensionId,
          version: pkg.version,
          execution_model: 'arkme-miniapp-webview',
          artifact_sha256: pkg.artifactSha256,
          manifest_sha256: pkg.manifestSha256,
          published_at: publishedAt,
          signing_key_id: key.keyId,
        }
        return {
          extension_id: pkg.extensionId,
          version: pkg.version,
          artifact_kind: 'arkme-miniapp',
          artifact_url: `https://example.invalid/${pkg.extensionId}.zip`,
          artifact_sha256: pkg.artifactSha256,
          manifest_sha256: pkg.manifestSha256,
          published_at: publishedAt,
          signing_key_id: key.keyId,
          signature: key.signEnvelope(envelope),
        } as never
      }
      return {} as never
    })

    // 1. Cache-hit-only runtime with maxEntries=1 must prune pre-existing over-quota dirs on first open
    const hitRt = new ArkmeDesktopMiniAppRuntime({
      extensionPost: makePost(),
      runtimeInvoke: vi.fn(async () => ({ ok: true as const, result: {} })),
      currentUserId: async () => 55,
      webPort: 18999,
      cacheDirectory: cacheDir,
      cacheMaxEntries: 1,
      trustedSigningKeys: { [key.keyId]: key.pubPem },
      fetchImpl: vi.fn(async () => { throw new Error('must not re-download on cache hit') }) as typeof fetch,
    })
    runtimes.push(hitRt)
    await hitRt.openCloud({ extensionId: b3.extensionId })
    await expect
      .poll(() => readdirSync(cacheDir).filter((n) => n.startsWith('mp-')).length, { timeout: 2_000 })
      .toBe(1)
    expect(existsSync(d1)).toBe(false)
    expect(existsSync(d2)).toBe(false)
    expect(existsSync(d3)).toBe(true)

    // 2. Deferred prune: keep BOTH sA (b1) and sB (b2) active with maxEntries=1 -> neither evicted while active,
    //    then destroying sA triggers deferred prune and removes b1 automatically without opening a new bundle.
    const deferRt = new ArkmeDesktopMiniAppRuntime({
      extensionPost: makePost(),
      runtimeInvoke: vi.fn(async () => ({ ok: true as const, result: {} })),
      currentUserId: async () => 55,
      webPort: 18999,
      cacheDirectory: cacheDir,
      cacheMaxEntries: 1,
      trustedSigningKeys: { [key.keyId]: key.pubPem },
      fetchImpl: vi.fn(async (url: string | URL | Request) => {
        const pkg = bundles.get(path.basename(String(url), '.zip'))!
        return new Response(new Uint8Array(pkg.zipBuffer), { status: 200 })
      }) as typeof fetch,
    })
    runtimes.push(deferRt)
    const sA = await deferRt.openCloud({ extensionId: b1.extensionId })
    await expect.poll(() => existsSync(d3), { timeout: 2_000 }).toBe(false)
    await deferRt.openCloud({ extensionId: b2.extensionId })
    await new Promise((r) => setTimeout(r, 30))
    expect(existsSync(d1)).toBe(true)
    expect(existsSync(d2)).toBe(true)

    deferRt.destroySession(sA.sessionId)
    await expect.poll(() => existsSync(d1), { timeout: 2_000 }).toBe(false)
    expect(existsSync(d2)).toBe(true)
  })

  it('serializes pruneCacheDirectories deletion via withEntryLock and cooperates with AbortSignal without blocking close()', async () => {
    const cacheDir = makeTempDir('arkme-gc-lock-abort-')
    const d1Name = `${makeExtId(41)}-1.0.0-aaaaaaaaaaaa`
    const d2Name = `${makeExtId(42)}-1.0.0-bbbbbbbbbbbb`
    const d1 = makeBundleDir(cacheDir, d1Name, 512, 100)
    const d2 = makeBundleDir(cacheDir, d2Name, 512, 200)

    const liveProtected = new Set<string>()
    const lockedPaths: string[] = []
    const lockRes = await pruneCacheDirectories({
      cacheDir,
      maxEntries: 1,
      maxBytes: 1024 * 1024,
      getProtectedDirs: () => liveProtected,
      withEntryLock: async (entryPath, work) => {
        lockedPaths.push(entryPath)
        // Simulate a concurrent openCloud winning the per-entry lock right before deletion
        liveProtected.add(entryPath)
        return await work()
      },
    })
    expect(lockedPaths.length).toBeGreaterThanOrEqual(1)
    expect(lockRes.removed).toEqual([])
    expect(lockRes.deferredDueToProtection).toBe(true)
    expect(existsSync(d1)).toBe(true)
    expect(existsSync(d2)).toBe(true)

    // Pre-aborted signal returns immediately with aborted=true and deletes nothing
    const ac = new AbortController()
    ac.abort()
    const abortRes = await pruneCacheDirectories({
      cacheDir,
      maxEntries: 0,
      maxBytes: 0,
      getProtectedDirs: () => [],
      signal: ac.signal,
    })
    expect(abortRes.aborted).toBe(true)
    expect(abortRes.removed).toEqual([])
    expect(existsSync(d1)).toBe(true)
    expect(existsSync(d2)).toBe(true)

    // runtime.close() aborts GC immediately instead of awaiting a stalled pruneCachePromise
    const rt = new ArkmeDesktopMiniAppRuntime({
      extensionPost: vi.fn(async (endpoint: string) => {
        if (endpoint === '/api/v1/miniapps/grants/get') throw Object.assign(new Error('not found'), { upstreamStatus: 404 })
        return { allowed: true } as never
      }),
      runtimeInvoke: vi.fn(async () => ({ ok: true as const, result: {} })),
      currentUserId: async () => 1,
      webPort: 18999,
      cacheDirectory: cacheDir,
    })
    ;(rt as unknown as { cachePrunePromise?: Promise<void> }).cachePrunePromise = new Promise<void>(() => {})
    const start = Date.now()
    await rt.close()
    expect(Date.now() - start).toBeLessThan(500)
    expect((rt as unknown as { cacheGcAbortController: AbortController }).cacheGcAbortController.signal.aborted).toBe(true)
  })
})

describe('desktop-runtime sessions LRU eviction closure', () => {
  it('fully finalizes activities, closes visits, clears pending confirmations, aborts in-flight archive media, and resets latestSessionId when >24 sessions evict the oldest session', async () => {
    const closeCalls: Array<{ sessionId?: string }> = []
    const finalizedSummaries: Array<{ activityId?: string; metrics?: Record<string, unknown> }> = []
    let mediaAborted = false
    const runtime = new ArkmeDesktopMiniAppRuntime({
      extensionPost: vi.fn(async (endpoint: string) => {
        if (endpoint === '/api/v1/miniapps/grants/get') throw Object.assign(new Error('not found'), { upstreamStatus: 404 })
        return {} as never
      }),
      runtimeInvoke: vi.fn(async () => ({ ok: true as const, result: {} })),
      currentUserId: async () => 7,
      webPort: 18999,
      activityLedger: {
        recordMiniAppOpen: vi.fn(() => true),
        recordMiniAppClose: vi.fn((input) => {
          closeCalls.push(input)
          return true
        }),
        recordMiniAppActivitySummary: vi.fn((input) => {
          finalizedSummaries.push(input)
          return true
        }),
        discardOpenActivityActions: vi.fn(),
        syncPolicy: vi.fn(async () => ({ enabled: true, policyVersion: 1, actions: {} } as never)),
      },
      chatArchiveBridge: {
        queryDingtalkArchive: async () => ({ items: [] }),
        manageDingtalkArchive: async () => ({}),
        queryWechatImport: async () => ({ items: [] }),
        manageWechatImport: async () => ({}),
        readArchiveMedia: async (_opaqueRef, signal) => {
          await new Promise<void>((resolve) => {
            if (signal?.aborted) {
              mediaAborted = true
              resolve()
              return
            }
            signal?.addEventListener('abort', () => {
              mediaAborted = true
              resolve()
            }, { once: true })
          })
          return { data: Buffer.from([1, 2, 3]), mimeType: 'image/png' }
        },
      },
    })
    runtimes.push(runtime)

    const primaryDir = makeLocalAppDir({ withActivity: true, withDelete: true })
    const convDir = makeLocalAppDir({ withConversationMount: true })

    // Session #1 becomes latestSessionId
    const s1 = await runtime.openLocal({ distDir: primaryDir, extensionId: makeExtId(100) })
    await runtime.confirmGrants({
      sessionId: s1.sessionId,
      grants: [
        { scope: 'activity:write', range: 'all' },
        { scope: 'arrangement:delete', range: 'all' },
      ],
    })
    expect(runtime.getLatestSession()?.sessionId).toBe(s1.sessionId)
    runtime.openUsageSession({ sessionId: s1.sessionId, visitId: 'visit-s1' })

    // Start an open activity belonging to s1 (must be finalized on LRU eviction)
    const beginRes = await runtime.handleBridgeCall({
      sessionId: s1.sessionId,
      visitId: 'visit-s1',
      envelope: {
        v: 1,
        type: 'request',
        id: 'act-1',
        source: 'web',
        target: 'host',
        method: 'mp.activity.begin',
        params: { kind: 'practice', target_name: 'LRU Test' },
      },
    })
    const beginData = (beginRes.reply?.result as { ok: boolean; data?: { activity_id?: string } })
    expect(beginData.ok).toBe(true)
    const startedActivityId = beginData.data?.activity_id
    expect(startedActivityId).toBeTruthy()

    // Create a pending confirmation belonging to s1
    const confirmPromptRes = await runtime.handleBridgeCall({
      sessionId: s1.sessionId,
      envelope: {
        v: 1,
        type: 'request',
        id: 'del-1',
        source: 'web',
        target: 'host',
        method: 'mp.data.arrangement.delete',
        params: { arrangement_uid: 'arr_1' },
      },
    })
    const pendingToken = confirmPromptRes.confirmation?.token
    expect(confirmPromptRes.requiresConfirmation).toBe(true)
    expect(pendingToken).toBeTruthy()

    const internalConfirmations = (runtime as unknown as { pendingConfirmations: Map<string, { sessionId: string }> }).pendingConfirmations
    const internalRefreshMap = (runtime as unknown as { lastSurfaceRefreshAtBySession: Map<string, number> }).lastSurfaceRefreshAtBySession
    const internalSessions = (runtime as unknown as { sessions: Map<string, { archiveMediaRefs: Map<string, { opaqueRef: string }>; lifecycleController: AbortController }> }).sessions
    internalRefreshMap.set(s1.sessionId, Date.now())
    const s1Internal = internalSessions.get(s1.sessionId)!
    const archiveKey = 'archive_1111111111111111'
    s1Internal.archiveMediaRefs.set(archiveKey, { opaqueRef: 'opaque-1' })

    expect(internalConfirmations.has(pendingToken!)).toBe(true)
    expect(internalRefreshMap.has(s1.sessionId)).toBe(true)
    expect(s1Internal.lifecycleController.signal.aborted).toBe(false)

    // Start an in-flight proxied archive media request on s1
    const inFlightMedia = fetch(new URL(`./_media/${archiveKey}`, s1.previewUrl))
    await new Promise((r) => setTimeout(r, 20))

    // Open 24 more excluded sessions so s1 is evicted on the 25th session
    const convSessions = []
    for (let i = 1; i <= 24; i += 1) {
      convSessions.push(
        await runtime.openLocal({
          distDir: convDir,
          extensionId: makeExtId(200 + i),
          conversationContext: { kind: 'direct', chatSessionUid: `chat_${i}`, titleHint: `Chat ${i}` },
        }),
      )
    }

    const mediaResp = await inFlightMedia
    expect(mediaResp.status).toBe(404)
    expect(mediaAborted).toBe(true)
    expect(s1Internal.lifecycleController.signal.aborted).toBe(true)
    expect(runtime.hasSession(s1.sessionId)).toBe(false)
    expect(runtime.getLatestSession()).toBeUndefined()
    expect(closeCalls.some((c) => c.sessionId === 'visit-s1')).toBe(true)
    expect(finalizedSummaries.some((s) => s.activityId === startedActivityId && s.metrics?.status === 'abandoned')).toBe(true)
    expect(convSessions.every((s) => runtime.hasSession(s.sessionId))).toBe(true)

    // Calling handleBridgeCall with s1's old confirmation token must fail closed (session gone)
    const afterEvict = await runtime.handleBridgeCall({
      sessionId: s1.sessionId,
      confirmationToken: pendingToken,
      envelope: {
        v: 1,
        type: 'request',
        id: 'del-2',
        source: 'web',
        target: 'host',
        method: 'mp.data.arrangement.delete',
        params: { arrangement_uid: 'arr_1' },
      },
    })
    expect((afterEvict.reply?.result as { ok: boolean }).ok).toBe(false)

    // Pending confirmation & surface refresh maps must not retain evicted session entries
    expect(internalConfirmations.has(pendingToken!)).toBe(false)
    expect(internalRefreshMap.has(s1.sessionId)).toBe(false)
  })

  it('refreshes LRU recency on openUsageSession so an active older session survives eviction of an idle newer session', async () => {
    const runtime = new ArkmeDesktopMiniAppRuntime({
      extensionPost: vi.fn(async (endpoint: string) => {
        if (endpoint === '/api/v1/miniapps/grants/get') throw Object.assign(new Error('not found'), { upstreamStatus: 404 })
        return {} as never
      }),
      runtimeInvoke: vi.fn(async () => ({ ok: true as const, result: {} })),
      currentUserId: async () => 7,
      webPort: 18999,
    })
    runtimes.push(runtime)

    const dir = makeLocalAppDir()
    const s1 = await runtime.openLocal({ distDir: dir, extensionId: makeExtId(301) })
    const s2 = await runtime.openLocal({ distDir: dir, extensionId: makeExtId(302) })
    // Touch s1 so s2 becomes the LRU candidate
    runtime.openUsageSession({ sessionId: s1.sessionId, visitId: 'touch-s1' })
    for (let i = 3; i <= 25; i += 1) {
      await runtime.openLocal({ distDir: dir, extensionId: makeExtId(300 + i) })
    }
    expect(runtime.hasSession(s1.sessionId)).toBe(true)
    expect(runtime.hasSession(s2.sessionId)).toBe(false)
  })

  it('closes every active visitId when destroySession runs on a session with multiple open visits', async () => {
    const closedVisits: string[] = []
    const runtime = new ArkmeDesktopMiniAppRuntime({
      extensionPost: vi.fn(async (endpoint: string) => {
        if (endpoint === '/api/v1/miniapps/grants/get') throw Object.assign(new Error('not found'), { upstreamStatus: 404 })
        return {} as never
      }),
      runtimeInvoke: vi.fn(async () => ({ ok: true as const, result: {} })),
      currentUserId: async () => 7,
      webPort: 18999,
      activityLedger: {
        recordMiniAppOpen: vi.fn(() => true),
        recordMiniAppClose: vi.fn((input) => {
          if (input.sessionId) closedVisits.push(input.sessionId)
          return true
        }),
      },
    })
    runtimes.push(runtime)

    const dir = makeLocalAppDir()
    const s = await runtime.openLocal({ distDir: dir, extensionId: makeExtId(350) })
    runtime.openUsageSession({ sessionId: s.sessionId, visitId: 'visit-a' })
    runtime.openUsageSession({ sessionId: s.sessionId, visitId: 'visit-b' })
    runtime.destroySession(s.sessionId)
    expect(closedVisits).toEqual(['visit-a', 'visit-b'])
  })
})

describe('chat-import-host-bridge messages keyword scan paging', () => {
  it('uses fixed whole-page scanLimit (>=50) instead of degrading to limit=remaining and preserves next_cursor without dropping matches', async () => {
    const recordedCalls: Array<{ limit?: number; cursor?: string }> = []
    // 4 pages of 50 messages each; matches at idx 2, 70, 120, 170
    const totalPages = 4
    const bridge = createDesktopChatArchiveBridge({
      dingTalkArchiveSummary: async () => ({} as never),
      dingTalkArchiveChats: async () => ({ items: [] } as never),
      dingTalkArchiveMessages: async () => ({ items: [] } as never),
      dingTalkArchiveContext: async () => ({ items: [] } as never),
      dingTalkArchiveHistory: async () => ({ items: [] } as never),
      dingTalkArchiveRollbackPreview: async () => ({} as never),
      dingTalkArchiveRollbackExecute: async () => ({} as never),
      wechatQuery: async (input) => {
        if (input.op !== 'messages') throw new Error(`unexpected op ${input.op}`)
        recordedCalls.push({
          ...(input.limit !== undefined ? { limit: input.limit } : {}),
          ...(input.cursor !== undefined ? { cursor: input.cursor } : {}),
        })
        const pageIdx = input.cursor ? Number(input.cursor.replace('p', '')) : 0
        const start = pageIdx * 50
        const messages = Array.from({ length: 50 }, (_, offset) => {
          const globalIdx = start + offset
          const isMatch = globalIdx === 2 || globalIdx === 70 || globalIdx === 120 || globalIdx === 170
          return {
            messageRef: `m-${globalIdx}`,
            senderName: isMatch ? 'TargetUser' : 'Other',
            content: isMatch ? `hit-${globalIdx}` : `noise-${globalIdx}`,
          }
        })
        const hasMore = pageIdx + 1 < totalPages
        return {
          messages,
          hasMore,
          ...(hasMore ? { nextCursor: `p${pageIdx + 1}` } : {}),
        } as never
      },
      wechatImportBatches: async () => ({ items: [] } as never),
      wechatDeleteImportBatch: async () => ({} as never),
      readImage: async () => ({ data: new Uint8Array(), mediaType: 'image/png' }),
    })

    const first = await bridge.queryWechatImport(
      'messages',
      { conversation_ref: 'conv_1', keyword: 'hit-', page_size: 3 },
      () => undefined,
    )
    expect(recordedCalls.length).toBe(3)
    expect(recordedCalls.every((c) => c.limit === 50)).toBe(true)
    expect((first.items as Array<{ content: string }>).map((m) => m.content)).toEqual(['hit-2', 'hit-70', 'hit-120'])
    expect(first.has_more).toBe(true)
    expect(first.next_cursor).toBe('p3')

    const second = await bridge.queryWechatImport(
      'messages',
      { conversation_ref: 'conv_1', keyword: 'hit-', page_size: 3, cursor: String(first.next_cursor) },
      () => undefined,
    )
    expect(recordedCalls[3]).toEqual({ limit: 50, cursor: 'p3' })
    expect((second.items as Array<{ content: string }>).map((m) => m.content)).toEqual(['hit-170'])
    expect(second.has_more).toBe(false)
    expect(second.next_cursor).toBeUndefined()
  })

  it('marks truncated=true and preserves next_cursor when 10-page scan cap is hit before matching page_size', async () => {
    const recordedLimits: number[] = []
    const bridge = createDesktopChatArchiveBridge({
      dingTalkArchiveSummary: async () => ({} as never),
      dingTalkArchiveChats: async () => ({ items: [] } as never),
      dingTalkArchiveMessages: async () => ({ items: [] } as never),
      dingTalkArchiveContext: async () => ({ items: [] } as never),
      dingTalkArchiveHistory: async () => ({ items: [] } as never),
      dingTalkArchiveRollbackPreview: async () => ({} as never),
      dingTalkArchiveRollbackExecute: async () => ({} as never),
      wechatQuery: async (input) => {
        if (input.op !== 'messages') throw new Error(`unexpected op ${input.op}`)
        recordedLimits.push(Number(input.limit))
        const pageIdx = input.cursor ? Number(input.cursor.replace('p', '')) : 0
        return {
          messages: Array.from({ length: 50 }, (_, i) => ({
            messageRef: `m-${pageIdx}-${i}`,
            senderName: 'Other',
            content: 'no match here',
          })),
          hasMore: true,
          nextCursor: `p${pageIdx + 1}`,
        } as never
      },
      wechatImportBatches: async () => ({ items: [] } as never),
      wechatDeleteImportBatch: async () => ({} as never),
      readImage: async () => ({ data: new Uint8Array(), mediaType: 'image/png' }),
    })

    const res = await bridge.queryWechatImport(
      'messages',
      { conversation_ref: 'conv_1', keyword: 'needle', page_size: 2 },
      () => undefined,
    )
    expect(recordedLimits).toHaveLength(10)
    expect(recordedLimits.every((l) => l === 50)).toBe(true)
    expect(res.items).toEqual([])
    expect(res.has_more).toBe(true)
    expect(res.next_cursor).toBe('p10')
    expect(res.truncated).toBe(true)
  })

  it('registers media refs only for keyword-matched messages and conversations so >512 non-matching rows never evict hit media', async () => {
    const registeredMsgRefs: string[] = []
    const registeredConvRefs: string[] = []
    const bridge = createDesktopChatArchiveBridge({
      dingTalkArchiveSummary: async () => ({} as never),
      dingTalkArchiveChats: async () => ({ items: [] } as never),
      dingTalkArchiveMessages: async () => ({ items: [] } as never),
      dingTalkArchiveContext: async () => ({ items: [] } as never),
      dingTalkArchiveHistory: async () => ({ items: [] } as never),
      dingTalkArchiveRollbackPreview: async () => ({} as never),
      dingTalkArchiveRollbackExecute: async () => ({} as never),
      wechatQuery: async (input) => {
        if (input.op === 'messages') {
          const pageIdx = input.cursor ? Number(input.cursor.replace('p', '')) : 0
          const messages = Array.from({ length: 100 }, (_, i) => {
            const globalIdx = pageIdx * 100 + i
            const isMatch = globalIdx === 0
            return {
              messageRef: `m-${globalIdx}`,
              senderName: 'Alice',
              content: isMatch ? 'target-photo' : `noise-${globalIdx}`,
              imageRef: `img-${globalIdx}`,
            }
          })
          return {
            messages,
            hasMore: pageIdx < 9,
            nextCursor: `p${pageIdx + 1}`,
          } as never
        }
        if (input.op === 'conversations') {
          const pageIdx = input.cursor ? Number(input.cursor.replace('c', '')) : 0
          const conversations = Array.from({ length: 50 }, (_, i) => {
            const globalIdx = pageIdx * 50 + i
            return {
              conversationRef: `conv-${globalIdx}`,
              name: globalIdx === 0 ? 'VIP-Group' : `Other-${globalIdx}`,
              isGroup: true,
              avatarRef: `ava-${globalIdx}`,
            }
          })
          return {
            conversations,
            hasMore: pageIdx < 12,
            nextCursor: `c${pageIdx + 1}`,
          } as never
        }
        throw new Error(`unexpected op ${input.op}`)
      },
      wechatImportBatches: async () => ({ items: [] } as never),
      wechatDeleteImportBatch: async () => ({} as never),
      readImage: async () => ({ data: new Uint8Array(), mediaType: 'image/png' }),
    })

    const msgRes = await bridge.queryWechatImport(
      'messages',
      { conversation_ref: 'conv_1', keyword: 'target-photo', page_size: 100 },
      (opaqueRef) => {
        registeredMsgRefs.push(opaqueRef)
        return `./_media/archive_${opaqueRef}`
      },
    )
    // Only the single matching message may register a media handle across 10 pages x 100 rows (1000 rows scanned).
    expect(registeredMsgRefs).toEqual(['img-0'])
    expect((msgRes.items as Array<{ image_url: string }>)[0]?.image_url).toBe('./_media/archive_img-0')

    const convRes = await bridge.queryWechatImport(
      'conversations',
      { keyword: 'VIP-Group', page_size: 20 },
      (opaqueRef) => {
        registeredConvRefs.push(opaqueRef)
        return `./_media/archive_${opaqueRef}`
      },
    )
    expect(registeredConvRefs).toEqual(['ava-0'])
    expect((convRes.items as Array<{ avatar_url: string }>)[0]?.avatar_url).toBe('./_media/archive_ava-0')
  })

  it('R2-001: atomic rename hides evicted bundles under .evict-* so reopen re-downloads cleanly and next GC sweeps leftover .evict-*', async () => {
    const cacheDir = makeTempDir('arkme-gc-r2-001-')
    const key = makeSignedKeyPair()
    const b1 = buildSignedBundle(makeExtId(51), '1.0.0', 256)
    const b2 = buildSignedBundle(makeExtId(52), '1.0.0', 256)
    const bundles = new Map([b1, b2].map((b) => [b.extensionId, b]))

    // Seed leftover .evict-* directory simulating crash mid-rm
    const staleTrash = path.join(cacheDir, '.evict-deadbeef0001')
    mkdirSync(staleTrash, { recursive: true })
    writeFileSync(path.join(staleTrash, 'partial.bin'), 'stale')

    let fetchCount = 0
    const rt = new ArkmeDesktopMiniAppRuntime({
      extensionPost: vi.fn(async (endpoint: string, body: Record<string, unknown>) => {
        if (endpoint === '/api/v1/extensions/resolve-install') {
          const pkg = bundles.get(String(body.extension_id ?? ''))!
          const publishedAt = 1735000000
          const envelope = {
            format_version: 4,
            artifact_kind: 'arkme-miniapp',
            extension_id: pkg.extensionId,
            version: pkg.version,
            execution_model: 'arkme-miniapp-webview',
            artifact_sha256: pkg.artifactSha256,
            manifest_sha256: pkg.manifestSha256,
            published_at: publishedAt,
            signing_key_id: key.keyId,
          }
          return {
            extension_id: pkg.extensionId,
            version: pkg.version,
            artifact_kind: 'arkme-miniapp',
            artifact_url: `https://example.invalid/${pkg.extensionId}.zip`,
            artifact_sha256: pkg.artifactSha256,
            manifest_sha256: pkg.manifestSha256,
            published_at: publishedAt,
            signing_key_id: key.keyId,
            signature: key.signEnvelope(envelope),
          } as never
        }
        return {} as never
      }),
      runtimeInvoke: vi.fn(async () => ({ ok: true as const, result: {} })),
      currentUserId: async () => 51,
      webPort: 18999,
      cacheDirectory: cacheDir,
      cacheMaxEntries: 1,
      trustedSigningKeys: { [key.keyId]: key.pubPem },
      fetchImpl: vi.fn(async (url: string | URL | Request) => {
        fetchCount += 1
        const pkg = bundles.get(path.basename(String(url), '.zip'))!
        return new Response(new Uint8Array(pkg.zipBuffer), { status: 200 })
      }) as typeof fetch,
    })
    runtimes.push(rt)

    const s1 = await rt.openCloud({ extensionId: b1.extensionId })
    expect(fetchCount).toBe(1)
    await expect.poll(() => existsSync(staleTrash), { timeout: 2_000 }).toBe(false)

    // Destroy s1, open b2 -> b1 is atomically renamed out and evicted; simulate leftover trash from b1 too
    rt.destroySession(s1.sessionId)
    await rt.openCloud({ extensionId: b2.extensionId })
    await expect.poll(() => existsSync(path.join(cacheDir, `${b1.extensionId}-${b1.version}-${b1.artifactSha256.slice(0, 12)}`)), { timeout: 2_000 }).toBe(false)
    const manualTrash = path.join(cacheDir, '.evict-manual000002')
    mkdirSync(manualTrash, { recursive: true })
    writeFileSync(path.join(manualTrash, 'manifest.json'), '{}')

    // Reopen b1 must re-download cleanly (not hit .evict-*), serve 200 for entry & lazy asset, and sweep manualTrash
    const s1Re = await rt.openCloud({ extensionId: b1.extensionId })
    expect(fetchCount).toBe(3)
    expect((await fetch(s1Re.previewUrl, { headers: { 'Sec-Fetch-Dest': 'iframe' } })).status).toBe(200)
    expect((await fetch(new URL('./data.json', s1Re.previewUrl))).status).toBe(200)
    await expect.poll(() => existsSync(manualTrash), { timeout: 2_000 }).toBe(false)
  })

  it('R2-002: two live instances sharing cacheOwner=standalone-core never evict each other and lease reclaims after close()', async () => {
    const sharedCacheDir = makeTempDir('arkme-gc-r2-002-')
    const key = makeSignedKeyPair()
    const b1 = buildSignedBundle(makeExtId(61), '1.0.0', 256)
    const b2 = buildSignedBundle(makeExtId(62), '1.0.0', 256)
    const b3 = buildSignedBundle(makeExtId(63), '1.0.0', 256)
    const bundles = new Map([b1, b2, b3].map((b) => [b.extensionId, b]))

    const makeSameOwnerRt = () => {
      const rt = new ArkmeDesktopMiniAppRuntime({
        extensionPost: vi.fn(async (endpoint: string, body: Record<string, unknown>) => {
          if (endpoint === '/api/v1/extensions/resolve-install') {
            const pkg = bundles.get(String(body.extension_id ?? ''))!
            const publishedAt = 1735000000
            const envelope = {
              format_version: 4,
              artifact_kind: 'arkme-miniapp',
              extension_id: pkg.extensionId,
              version: pkg.version,
              execution_model: 'arkme-miniapp-webview',
              artifact_sha256: pkg.artifactSha256,
              manifest_sha256: pkg.manifestSha256,
              published_at: publishedAt,
              signing_key_id: key.keyId,
            }
            return {
              extension_id: pkg.extensionId,
              version: pkg.version,
              artifact_kind: 'arkme-miniapp',
              artifact_url: `https://example.invalid/${pkg.extensionId}.zip`,
              artifact_sha256: pkg.artifactSha256,
              manifest_sha256: pkg.manifestSha256,
              published_at: publishedAt,
              signing_key_id: key.keyId,
              signature: key.signEnvelope(envelope),
            } as never
          }
          return {} as never
        }),
        runtimeInvoke: vi.fn(async () => ({ ok: true as const, result: {} })),
        currentUserId: async () => 61,
        webPort: 18999,
        cacheDirectory: sharedCacheDir,
        cacheOwner: 'standalone-core',
        cacheMaxEntries: 1,
        trustedSigningKeys: { [key.keyId]: key.pubPem },
        fetchImpl: vi.fn(async (url: string | URL | Request) => {
          const pkg = bundles.get(path.basename(String(url), '.zip'))!
          return new Response(new Uint8Array(pkg.zipBuffer), { status: 200 })
        }) as typeof fetch,
      })
      runtimes.push(rt)
      return rt
    }

    const rtA = makeSameOwnerRt()
    const rtB = makeSameOwnerRt()
    const sA = await rtA.openCloud({ extensionId: b1.extensionId })
    const sB1 = await rtB.openCloud({ extensionId: b2.extensionId })
    rtB.destroySession(sB1.sessionId)
    await rtB.openCloud({ extensionId: b3.extensionId })

    // Instance A keeps canonical bundles-standalone-core and still serves lazy asset 200
    expect(existsSync(path.join(sharedCacheDir, 'bundles-standalone-core', `${b1.extensionId}-${b1.version}-${b1.artifactSha256.slice(0, 12)}`))).toBe(true)
    expect((await fetch(new URL('./data.json', sA.previewUrl))).status).toBe(200)

    // After closing A and B, a new C instance re-acquires the canonical bundles-standalone-core directory
    await rtA.close()
    await rtB.close()
    const rtC = makeSameOwnerRt()
    expect((rtC as unknown as { bundleCacheDir: string }).bundleCacheDir).toBe(path.join(sharedCacheDir, 'bundles-standalone-core'))
    expect((rtC as unknown as { bundleCacheOwnerLease: { isEphemeral: boolean } }).bundleCacheOwnerLease.isEphemeral).toBe(false)
  })

  it('R2-003: refreshes archiveMediaRefs LRU on reuse so a small keyword page keeps both hit old handle and new media readable (HTTP 200)', async () => {
    const appDir = makeTempDir('arkme-r2-003-app-')
    writeFileSync(
      path.join(appDir, 'manifest.json'),
      JSON.stringify({
        format: 'arkme-miniapp',
        format_version: 2,
        name: '微信导入',
        version: '1.0.0',
        min_bridge_version: '2.5.0',
        description: 'LRU refresh test',
        entry: 'index.html',
        icon: 'icon.png',
        privacy_tier: 'strict_isolated',
        allowed_external_urls: [],
        permissions: [{ scope: 'wechat_import:read', required: true, default_range: 'all', reason: 'read' }],
      }),
    )
    writeFileSync(path.join(appDir, 'index.html'), '<!doctype html><html><body>ok</body></html>')
    writeFileSync(path.join(appDir, 'icon.png'), Buffer.from(MINIAPP_PLACEHOLDER_ICON_PNG_BASE64, 'base64'))

    const bridge = createDesktopChatArchiveBridge({
      dingTalkArchiveSummary: async () => ({} as never),
      dingTalkArchiveChats: async () => ({ items: [] } as never),
      dingTalkArchiveMessages: async () => ({ items: [] } as never),
      dingTalkArchiveContext: async () => ({ items: [] } as never),
      dingTalkArchiveHistory: async () => ({ items: [] } as never),
      dingTalkArchiveRollbackPreview: async () => ({} as never),
      dingTalkArchiveRollbackExecute: async () => ({} as never),
      wechatQuery: async (input) => {
        if (input.op !== 'messages') throw new Error(`unexpected op ${input.op}`)
        if (input.cursor === 'fill') {
          return {
            messages: Array.from({ length: 100 }, (_, i) => ({
              messageRef: `f-${i}`,
              senderName: 'Alice',
              content: 'fill',
              imageRef: `old-${Math.floor(Math.random() * 1e9)}-${i}`,
            })),
            hasMore: false,
          } as never
        }
        if (input.cursor === 'seed') {
          return {
            messages: [
              { messageRef: 'm-old-0', senderName: 'Alice', content: 'seed-0', imageRef: 'seed-img-0' },
              ...Array.from({ length: 99 }, (_, i) => ({
                messageRef: `m-seed-${i + 1}`,
                senderName: 'Alice',
                content: 'seed',
                imageRef: `seed-img-${i + 1}`,
              })),
            ],
            hasMore: false,
          } as never
        }
        // Keyword search returning 1 old reused handle + 1 brand-new handle after filling 512 refs
        return {
          messages: [
            { messageRef: 'm-hit-old', senderName: 'Alice', content: 'both-hit old', imageRef: 'seed-img-0' },
            { messageRef: 'm-hit-new', senderName: 'Alice', content: 'both-hit new', imageRef: 'brand-new-img' },
            { messageRef: 'm-noise', senderName: 'Alice', content: 'noise', imageRef: 'noise-img' },
          ],
          hasMore: false,
        } as never
      },
      wechatImportBatches: async () => ({ items: [] } as never),
      wechatDeleteImportBatch: async () => ({} as never),
      readImage: async () => ({ data: Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), mediaType: 'image/png' }),
    })

    const rt = new ArkmeDesktopMiniAppRuntime({
      extensionPost: vi.fn(async (endpoint: string) => {
        if (endpoint === '/api/v1/miniapps/grants/get') throw Object.assign(new Error('not found'), { upstreamStatus: 404 })
        return { allowed: true } as never
      }),
      runtimeInvoke: vi.fn(async () => ({ ok: true as const, result: {} })),
      currentUserId: async () => 11,
      webPort: 18999,
      chatArchiveBridge: bridge,
    })
    runtimes.push(rt)
    const session = await rt.openLocal({ distDir: appDir, extensionId: makeExtId(71) })
    await rt.confirmGrants({ sessionId: session.sessionId, grants: [{ scope: 'wechat_import:read', range: 'all' }] })

    // Fill 512 refs starting with seed-img-0 (oldest entry)
    await rt.handleBridgeCall({
      sessionId: session.sessionId,
      envelope: { v: 1, type: 'request', id: 'seed', method: 'mp.data.wechatImport.query', params: { action: 'messages', params: { conversation_ref: 'c1', cursor: 'seed' } } },
    })
    for (let i = 0; i < 4; i += 1) {
      await rt.handleBridgeCall({
        sessionId: session.sessionId,
        envelope: { v: 1, type: 'request', id: `fill-${i}`, method: 'mp.data.wechatImport.query', params: { action: 'messages', params: { conversation_ref: 'c1', cursor: 'fill' } } },
      })
    }
    const fillersLeft = 12
    const internalSession = (rt as unknown as { sessions: Map<string, { archiveMediaRefs: Map<string, { opaqueRef: string }>; archiveMediaRefToToken: Map<string, string> }> }).sessions.get(session.sessionId)!
    for (let i = 0; i < fillersLeft; i += 1) {
      const tok = `archive_${(i + 1).toString(16).padStart(32, '0')}`
      internalSession.archiveMediaRefs.set(tok, { opaqueRef: `pad-${i}` })
      internalSession.archiveMediaRefToToken.set(`pad-${i}`, tok)
    }
    expect(internalSession.archiveMediaRefs.size).toBe(512)

    // Search hits seed-img-0 (oldest) AND brand-new-img (causes 1 eviction).
    // Because seed-img-0 refreshes LRU recency, it MUST survive alongside brand-new-img!
    const searchRes = await rt.handleBridgeCall({
      sessionId: session.sessionId,
      envelope: {
        v: 1,
        type: 'request',
        id: 'search',
        method: 'mp.data.wechatImport.query',
        params: { action: 'messages', params: { conversation_ref: 'c1', keyword: 'both-hit', page_size: 2 } },
      },
    })
    const items = ((searchRes.reply?.result as { ok: boolean; data?: { items: Array<{ image_url: string }> } }).data?.items) ?? []
    expect(items).toHaveLength(2)
    expect((await fetch(new URL(items[0]!.image_url, session.previewUrl))).status).toBe(200)
    expect((await fetch(new URL(items[1]!.image_url, session.previewUrl))).status).toBe(200)
  })

  it('R2-005: schedules GC immediately upon bundle publish so cancelling before registerSession still converges to quota', async () => {
    const cacheDir = makeTempDir('arkme-gc-r2-005-')
    const key = makeSignedKeyPair()
    const b1 = buildSignedBundle(makeExtId(81), '1.0.0', 256)
    const b2 = buildSignedBundle(makeExtId(82), '1.0.0', 256)
    const bundles = new Map([b1, b2].map((b) => [b.extensionId, b]))

    const ac = new AbortController()
    let cancelAfterFetch = false
    const rt = new ArkmeDesktopMiniAppRuntime({
      extensionPost: vi.fn(async (endpoint: string, body: Record<string, unknown>) => {
        if (endpoint === '/api/v1/extensions/resolve-install') {
          const pkg = bundles.get(String(body.extension_id ?? ''))!
          const publishedAt = 1735000000
          const envelope = {
            format_version: 4,
            artifact_kind: 'arkme-miniapp',
            extension_id: pkg.extensionId,
            version: pkg.version,
            execution_model: 'arkme-miniapp-webview',
            artifact_sha256: pkg.artifactSha256,
            manifest_sha256: pkg.manifestSha256,
            published_at: publishedAt,
            signing_key_id: key.keyId,
          }
          return {
            extension_id: pkg.extensionId,
            version: pkg.version,
            artifact_kind: 'arkme-miniapp',
            artifact_url: `https://example.invalid/${pkg.extensionId}.zip`,
            artifact_sha256: pkg.artifactSha256,
            manifest_sha256: pkg.manifestSha256,
            published_at: publishedAt,
            signing_key_id: key.keyId,
            signature: key.signEnvelope(envelope),
          } as never
        }
        return {} as never
      }),
      runtimeInvoke: vi.fn(async () => ({ ok: true as const, result: {} })),
      currentUserId: async () => {
        if (cancelAfterFetch) ac.abort()
        return 81
      },
      webPort: 18999,
      cacheDirectory: cacheDir,
      cacheMaxEntries: 1,
      trustedSigningKeys: { [key.keyId]: key.pubPem },
      fetchImpl: vi.fn(async (url: string | URL | Request) => {
        const pkg = bundles.get(path.basename(String(url), '.zip'))!
        return new Response(new Uint8Array(pkg.zipBuffer), { status: 200 })
      }) as typeof fetch,
    })
    runtimes.push(rt)

    const s1 = await rt.openCloud({ extensionId: b1.extensionId })
    rt.destroySession(s1.sessionId)
    await new Promise((r) => setTimeout(r, 20))

    // Cancel b2 AFTER extract/publish finishes and BEFORE registerSession runs
    cancelAfterFetch = true
    await expect(rt.openCloud({ extensionId: b2.extensionId, signal: ac.signal })).rejects.toThrow()
    // Even though registerSession never ran, GC scheduled at publish time + releaseExtractDir converges back to 1
    await expect
      .poll(() => readdirSync(cacheDir).filter((n) => n.startsWith('mp-')).length, { timeout: 2_000 })
      .toBe(1)
  })

  it('R3-001: Dekker unique .live-* barrier prevents two concurrent processes from reclaiming a dead lease into the same canonical dir, and close() blocks delayed downloads from publishing after lease release', async () => {
    const sharedCacheDir = makeTempDir('arkme-gc-r3-001-')
    const buildDir = makeTempDir('arkme-gc-r3-001-esm-')
    mkdirSync(path.join(buildDir, 'desktop-runtime'), { recursive: true })
    writeFileSync(path.join(buildDir, 'package.json'), '{"type":"module"}')
    for (const [srcRel, outRel] of [
      ['src/miniapps/types.ts', 'types.js'],
      ['src/miniapps/desktop-runtime/types.ts', 'desktop-runtime/types.js'],
      ['src/miniapps/desktop-runtime/bundle-store.ts', 'desktop-runtime/bundle-store.js'],
    ] as const) {
      const srcPath = path.resolve(process.cwd(), srcRel)
      const transpiled = ts.transpileModule(readFileSync(srcPath, 'utf8'), {
        compilerOptions: { module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2022 },
      }).outputText
      writeFileSync(path.join(buildDir, outRel), transpiled, 'utf8')
    }

    const deadLease = path.join(sharedCacheDir, '.live-standalone-core-999999999-deadbeef00001111')
    writeFileSync(deadLease, '{"pid":999999999,"token":"deadbeef00001111","startedAt":1}', 'utf8')

    const workerScript = path.join(buildDir, 'worker.js')
    writeFileSync(
      workerScript,
      `import { acquireBundleCacheOwner } from './desktop-runtime/bundle-store.js'
const cacheDir = process.argv[2]
process.stdout.write('READY\\n')
process.stdin.once('data', () => {
  const lease = acquireBundleCacheOwner(cacheDir, 'standalone-core')
  process.stdout.write(JSON.stringify({ isEphemeral: lease.isEphemeral, dir: lease.bundleCacheDir }) + '\\n')
  setTimeout(() => { lease.release(); process.exit(0) }, 120)
})
`,
      'utf8',
    )

    const spawnWorker = () => new Promise<{ child: ReturnType<typeof spawn>; output: Promise<{ isEphemeral: boolean; dir: string }> }>((resolve, reject) => {
      const child = spawn(process.execPath, [workerScript, sharedCacheDir], { stdio: ['pipe', 'pipe', 'pipe'] })
      let buf = ''
      let errBuf = ''
      let resolvedReady = false
      let resolveOut!: (v: { isEphemeral: boolean; dir: string }) => void
      let rejectOut!: (e: Error) => void
      const output = new Promise<{ isEphemeral: boolean; dir: string }>((res, rej) => { resolveOut = res; rejectOut = rej })
      child.stderr!.on('data', (chunk: Buffer) => { errBuf += chunk.toString('utf8') })
      child.stdout!.on('data', (chunk: Buffer) => {
        buf += chunk.toString('utf8')
        if (!resolvedReady && buf.includes('READY\n')) {
          resolvedReady = true
          buf = buf.slice(buf.indexOf('READY\n') + 6)
          resolve({ child, output })
        }
        const nl = buf.indexOf('\n')
        if (resolvedReady && nl >= 0) {
          const line = buf.slice(0, nl).trim()
          buf = buf.slice(nl + 1)
          resolveOut(JSON.parse(line) as { isEphemeral: boolean; dir: string })
        }
      })
      child.on('error', (err) => { if (!resolvedReady) reject(err); else rejectOut(err) })
      child.on('exit', (code) => {
        if (code !== 0) {
          const err = new Error(`worker exited ${code}: ${errBuf.trim()}`)
          if (!resolvedReady) reject(err)
          else rejectOut(err)
        }
      })
    })

    const [w1, w2] = await Promise.all([spawnWorker(), spawnWorker()])
    w1.child.stdin!.write('GO\n')
    w2.child.stdin!.write('GO\n')
    const [r1, r2] = await Promise.all([w1.output, w2.output])
    await Promise.all([
      new Promise<void>((res) => w1.child.once('exit', () => res())),
      new Promise<void>((res) => w2.child.once('exit', () => res())),
    ])

    expect(existsSync(deadLease)).toBe(false)
    const canonicalCount = [r1, r2].filter((r) => !r.isEphemeral).length
    // Mathematically impossible for both concurrent live processes to win canonical bundles-standalone-core
    expect(canonicalCount).toBeLessThanOrEqual(1)
    expect(readdirSync(sharedCacheDir).filter((n) => n.startsWith('.live-standalone-core-'))).toEqual([])

    // Delayed download in closing rtA must NOT overwrite rtB's bundle after rtA releases its lease
    const key = makeSignedKeyPair()
    const b1 = buildSignedBundle(makeExtId(91), '1.0.0', 256)
    const resolvePayload = () => {
      const publishedAt = 1735000000
      const envelope = {
        format_version: 4,
        artifact_kind: 'arkme-miniapp',
        extension_id: b1.extensionId,
        version: b1.version,
        execution_model: 'arkme-miniapp-webview',
        artifact_sha256: b1.artifactSha256,
        manifest_sha256: b1.manifestSha256,
        published_at: publishedAt,
        signing_key_id: key.keyId,
      }
      return {
        extension_id: b1.extensionId,
        version: b1.version,
        artifact_kind: 'arkme-miniapp',
        artifact_url: `https://example.invalid/${b1.extensionId}.zip`,
        artifact_sha256: b1.artifactSha256,
        manifest_sha256: b1.manifestSha256,
        published_at: publishedAt,
        signing_key_id: key.keyId,
        signature: key.signEnvelope(envelope),
      }
    }
    let releaseDelayedFetch!: () => void
    const delayedFetchGate = new Promise<void>((res) => { releaseDelayedFetch = res })
    let fetchStarted!: () => void
    const fetchStartedPromise = new Promise<void>((res) => { fetchStarted = res })
    const rtA = new ArkmeDesktopMiniAppRuntime({
      extensionPost: vi.fn(async () => resolvePayload() as never),
      runtimeInvoke: vi.fn(async () => ({ ok: true as const, result: {} })),
      currentUserId: async () => 91,
      webPort: 18999,
      cacheDirectory: sharedCacheDir,
      cacheOwner: 'standalone-core',
      trustedSigningKeys: { [key.keyId]: key.pubPem },
      fetchImpl: vi.fn(async () => {
        fetchStarted()
        await delayedFetchGate
        // Ignore abort signal intentionally to prove post-fetch closed guard stops publishing
        return new Response(new Uint8Array(b1.zipBuffer), { status: 200 })
      }) as typeof fetch,
    })
    runtimes.push(rtA)
    const openA = rtA.openCloud({ extensionId: b1.extensionId })
    await fetchStartedPromise
    await rtA.close()

    const rtB = new ArkmeDesktopMiniAppRuntime({
      extensionPost: vi.fn(async () => resolvePayload() as never),
      runtimeInvoke: vi.fn(async () => ({ ok: true as const, result: {} })),
      currentUserId: async () => 91,
      webPort: 18999,
      cacheDirectory: sharedCacheDir,
      cacheOwner: 'standalone-core',
      trustedSigningKeys: { [key.keyId]: key.pubPem },
      fetchImpl: vi.fn(async () => new Response(new Uint8Array(b1.zipBuffer), { status: 200 })) as typeof fetch,
    })
    runtimes.push(rtB)
    const sB = await rtB.openCloud({ extensionId: b1.extensionId })
    const sentinelFile = path.join(sharedCacheDir, 'bundles-standalone-core', `${b1.extensionId}-${b1.version}-${b1.artifactSha256.slice(0, 12)}`, 'sentinel.txt')
    writeFileSync(sentinelFile, 'owned-by-rtB', 'utf8')

    // Now unblock rtA's late fetch response -> must abort cleanly and leave rtB's dir untouched!
    releaseDelayedFetch()
    await expect(openA).rejects.toThrow()
    expect(readFileSync(sentinelFile, 'utf8')).toBe('owned-by-rtB')
    expect((await fetch(new URL('./data.json', sB.previewUrl))).status).toBe(200)
  })

  it('R3-002: canonical owner GC sweeps dead ephemeral sibling dirs while preserving live peer ephemeral dirs', async () => {
    const sharedCacheDir = makeTempDir('arkme-gc-r3-002-')
    const canonicalDir = path.join(sharedCacheDir, 'bundles-standalone-core')
    mkdirSync(canonicalDir, { recursive: true })

    const deadEp = path.join(sharedCacheDir, 'bundles-standalone-core-ephemeral-999999999-aaaa111122223333')
    mkdirSync(deadEp, { recursive: true })
    writeFileSync(path.join(deadEp, 'stale.txt'), 'dead')

    const liveChild = spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)'], { stdio: 'ignore' })
    try {
      const liveEp = path.join(sharedCacheDir, `bundles-standalone-core-ephemeral-${liveChild.pid}-bbbb111122223333`)
      mkdirSync(liveEp, { recursive: true })
      writeFileSync(path.join(liveEp, 'active.txt'), 'alive')

      await pruneCacheDirectories({
        cacheDir: canonicalDir,
        parentCacheDir: sharedCacheDir,
        cacheOwner: 'standalone-core',
        isCanonicalOwner: true,
        maxEntries: 10,
        maxBytes: 1024 * 1024,
        getProtectedDirs: () => [],
      })

      expect(existsSync(deadEp)).toBe(false)
      expect(existsSync(liveEp)).toBe(true)
      expect(readFileSync(path.join(liveEp, 'active.txt'), 'utf8')).toBe('alive')
    } finally {
      liveChild.kill('SIGKILL')
    }
  })
})
