import { createHash, generateKeyPairSync, sign as signData } from 'node:crypto'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { deflateRawSync } from 'node:zlib'
import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  ARKME_PRODUCTION_TRUSTED_SIGNING_KEYS,
  ARKME_TEST_SYSTEM_TRUSTED_SIGNING_KEYS,
  resolveSystemTrustedSigningKeys,
} from '../../src/extensions/trusted-signing-keys.js'
import {
  ArkmeDesktopMiniAppRuntime,
  buildDesktopBridgeScript,
  verifyMiniAppResolutionSignature,
} from '../../src/miniapps/desktop-runtime.js'
import {
  classifyDesktopEligibility,
  createDesktopSystemAccountBridge,
  normalizeBatchClientIds,
  normalizeOverviewSnapshot,
  runBoundedBatch,
  shouldQueryDesktopMute,
  type SystemAccountServicePorts,
} from '../../src/miniapps/system-account-host-bridge.js'
import { buildMiniAppWindowKey } from '../../src/client/miniapp-window.js'

function crc32(buf: Buffer): number {
  let c = 0xffffffff
  for (let i = 0; i < buf.length; i += 1) {
    c ^= buf[i]!
    for (let j = 0; j < 8; j += 1) {
      c = (c >>> 1) ^ (0xedb88320 & -(c & 1))
    }
  }
  return (c ^ 0xffffffff) >>> 0
}

function buildTestZip(files: Record<string, string | Buffer>): Buffer {
  const localParts: Buffer[] = []
  const centralParts: Buffer[] = []
  let offset = 0
  for (const [name, content] of Object.entries(files)) {
    const nameBuf = Buffer.from(name, 'utf8')
    const rawBuf = typeof content === 'string' ? Buffer.from(content, 'utf8') : content
    const compressed = deflateRawSync(rawBuf)
    const crc = crc32(rawBuf)

    const localHeader = Buffer.alloc(30)
    localHeader.writeUInt32LE(0x04034b50, 0)
    localHeader.writeUInt16LE(20, 4)
    localHeader.writeUInt16LE(0, 6)
    localHeader.writeUInt16LE(8, 8)
    localHeader.writeUInt16LE(0, 10)
    localHeader.writeUInt16LE(0, 12)
    localHeader.writeUInt32LE(crc, 14)
    localHeader.writeUInt32LE(compressed.length, 18)
    localHeader.writeUInt32LE(rawBuf.length, 22)
    localHeader.writeUInt16LE(nameBuf.length, 26)
    localHeader.writeUInt16LE(0, 28)
    localParts.push(localHeader, nameBuf, compressed)

    const central = Buffer.alloc(46)
    central.writeUInt32LE(0x02014b50, 0)
    central.writeUInt16LE(20, 4)
    central.writeUInt16LE(20, 6)
    central.writeUInt16LE(0, 8)
    central.writeUInt16LE(8, 10)
    central.writeUInt16LE(0, 12)
    central.writeUInt16LE(0, 14)
    central.writeUInt32LE(crc, 16)
    central.writeUInt32LE(compressed.length, 20)
    central.writeUInt32LE(rawBuf.length, 24)
    central.writeUInt16LE(nameBuf.length, 28)
    central.writeUInt16LE(0, 30)
    central.writeUInt16LE(0, 32)
    central.writeUInt16LE(0, 34)
    central.writeUInt16LE(0, 36)
    central.writeUInt32LE(0, 38)
    central.writeUInt32LE(offset, 42)
    centralParts.push(central, nameBuf)

    offset += localHeader.length + nameBuf.length + compressed.length
  }
  const centralBuf = Buffer.concat(centralParts)
  const eocd = Buffer.alloc(22)
  eocd.writeUInt32LE(0x06054b50, 0)
  eocd.writeUInt16LE(0, 4)
  eocd.writeUInt16LE(0, 6)
  eocd.writeUInt16LE(Object.keys(files).length, 8)
  eocd.writeUInt16LE(Object.keys(files).length, 10)
  eocd.writeUInt32LE(centralBuf.length, 12)
  eocd.writeUInt32LE(offset, 16)
  eocd.writeUInt16LE(0, 20)
  return Buffer.concat([...localParts, centralBuf, eocd])
}

function sha256(buf: Buffer | string): string {
  return createHash('sha256').update(buf).digest('hex')
}

function makeEd25519KeyPair() {
  const { publicKey, privateKey } = generateKeyPairSync('ed25519')
  const spki = publicKey.export({ format: 'der', type: 'spki' }) as Buffer
  const rawPub = spki.subarray(spki.length - 32).toString('base64')
  return { rawPub, privateKey }
}

function signResolution(
  privateKey: ReturnType<typeof generateKeyPairSync>['privateKey'],
  fields: {
    extension_id: string
    version: string
    artifact_sha256: string
    manifest_sha256: string
    published_at: number
    signing_key_id: string
    trust_tier?: 'system' | 'official'
    system_slug?: string
  },
): string {
  const canonical = JSON.stringify({
    format_version: 4,
    artifact_kind: 'arkme-miniapp',
    extension_id: fields.extension_id,
    version: fields.version,
    execution_model: 'arkme-miniapp-webview',
    artifact_sha256: fields.artifact_sha256,
    manifest_sha256: fields.manifest_sha256,
    published_at: fields.published_at,
    signing_key_id: fields.signing_key_id,
    ...(fields.trust_tier === 'system' && fields.system_slug
      ? { trust_tier: 'system', system_slug: fields.system_slug }
      : fields.trust_tier === 'official'
        ? { trust_tier: 'official' }
        : {}),
  })
  return signData(null, Buffer.from(canonical, 'utf8'), privateKey).toString('base64')
}

const tempDirs: string[] = []
const runtimes: ArkmeDesktopMiniAppRuntime[] = []

afterEach(async () => {
  while (runtimes.length > 0) {
    await runtimes.pop()!.close()
  }
  while (tempDirs.length > 0) {
    rmSync(tempDirs.pop()!, { recursive: true, force: true })
  }
})

describe('system MiniApp signature & key ring isolation', () => {
  it('verifies both legacy community envelopes and extended trust_tier=system envelopes while blocking downgrade/forgery', () => {
    const mainKey = makeEd25519KeyPair()
    const sysKey = makeEd25519KeyPair()
    const extId = 'mp-60a88847c5574056bf2c1bf1ae2340e5'
    const artSha = 'a'.repeat(64)
    const manSha = 'b'.repeat(64)

    // 1. Community package (with or without explicit trust_tier="community") uses 9-field canonical JSON.
    const communitySig = signResolution(mainKey.privateKey, {
      extension_id: extId,
      version: '1.0.0',
      artifact_sha256: artSha,
      manifest_sha256: manSha,
      published_at: 1796711000000,
      signing_key_id: 'main-key-1',
    })
    expect(
      verifyMiniAppResolutionSignature(
        {
          extension_id: extId,
          version: '1.0.0',
          artifact_sha256: artSha,
          manifest_sha256: manSha,
          published_at: 1796711000000,
          signing_key_id: 'main-key-1',
          signature: communitySig,
          trust_tier: 'community',
        },
        new Map([['main-key-1', mainKey.rawPub]]),
      ),
    ).toEqual({ trustTier: 'community' })

    // Forging trust_tier="system" on a community-signed package MUST FAIL.
    expect(() =>
      verifyMiniAppResolutionSignature(
        {
          extension_id: extId,
          version: '1.0.0',
          artifact_sha256: artSha,
          manifest_sha256: manSha,
          published_at: 1796711000000,
          signing_key_id: 'main-key-1',
          signature: communitySig,
          trust_tier: 'system',
          system_slug: 'account-devices',
        },
        new Map([['main-key-1', mainKey.rawPub]]),
      ),
    ).toThrow(/Ed25519/)

    // 2. System package verifies with dedicated system key ring AND fails if trust_tier/system_slug are stripped.
    const sysSig = signResolution(sysKey.privateKey, {
      extension_id: extId,
      version: '1.0.5',
      artifact_sha256: artSha,
      manifest_sha256: manSha,
      published_at: 1796711079109,
      signing_key_id: 'sys-key-1',
      trust_tier: 'system',
      system_slug: 'account-devices',
    })
    expect(
      verifyMiniAppResolutionSignature(
        {
          extension_id: extId,
          version: '1.0.5',
          artifact_sha256: artSha,
          manifest_sha256: manSha,
          published_at: 1796711079109,
          signing_key_id: 'sys-key-1',
          signature: sysSig,
          trust_tier: 'system',
          system_slug: 'account-devices',
        },
        new Map([['main-key-1', mainKey.rawPub]]),
        { systemKeys: new Map([['sys-key-1', sysKey.rawPub]]) },
      ),
    ).toEqual({ trustTier: 'system', systemSlug: 'account-devices' })

    // Stripping trust_tier/system_slug from a system-signed envelope fails verification.
    expect(() =>
      verifyMiniAppResolutionSignature(
        {
          extension_id: extId,
          version: '1.0.5',
          artifact_sha256: artSha,
          manifest_sha256: manSha,
          published_at: 1796711079109,
          signing_key_id: 'sys-key-1',
          signature: sysSig,
        },
        new Map([['sys-key-1', sysKey.rawPub]]),
      ),
    ).toThrow(/Ed25519/)

    // Community envelope signed by a system-only key MUST be rejected (strict ring separation).
    const commWithSysKeySig = signResolution(sysKey.privateKey, {
      extension_id: extId,
      version: '1.0.0',
      artifact_sha256: artSha,
      manifest_sha256: manSha,
      published_at: 1796711079109,
      signing_key_id: 'sys-key-1',
    })
    expect(() =>
      verifyMiniAppResolutionSignature(
        {
          extension_id: extId,
          version: '1.0.0',
          artifact_sha256: artSha,
          manifest_sha256: manSha,
          published_at: 1796711079109,
          signing_key_id: 'sys-key-1',
          signature: commWithSysKeySig,
        },
        new Map([['main-key-1', mainKey.rawPub]]),
        { systemKeys: new Map([['sys-key-1', sysKey.rawPub]]) },
      ),
    ).toThrow(/不信任/)

    // Official envelope signed by community trustedKeys MUST be rejected (no fallback to trustedKeys).
    const offWithCommKeySig = signResolution(mainKey.privateKey, {
      extension_id: extId,
      version: '1.0.0',
      artifact_sha256: artSha,
      manifest_sha256: manSha,
      published_at: 1796711079109,
      signing_key_id: 'main-key-1',
      trust_tier: 'official',
    })
    expect(() =>
      verifyMiniAppResolutionSignature(
        {
          extension_id: extId,
          version: '1.0.0',
          artifact_sha256: artSha,
          manifest_sha256: manSha,
          published_at: 1796711079109,
          signing_key_id: 'main-key-1',
          signature: offWithCommKeySig,
          trust_tier: 'official',
        },
        new Map([['main-key-1', mainKey.rawPub]]),
        { officialKeys: new Map([['off-key-1', sysKey.rawPub]]) },
      ),
    ).toThrow(/不信任/)

    // 3. PROD key ring NEVER includes TEST system keys.
    const prodSysKeys = resolveSystemTrustedSigningKeys('prod')
    const testSysKeys = resolveSystemTrustedSigningKeys('test')
    for (const keyId of Object.keys(ARKME_TEST_SYSTEM_TRUSTED_SIGNING_KEYS)) {
      expect(prodSysKeys[keyId]).toBeUndefined()
      expect(testSysKeys[keyId]).toBeTruthy()
    }
    expect(Object.keys(JSON.parse(ARKME_PRODUCTION_TRUSTED_SIGNING_KEYS) as Record<string, string>)).toContain(
      'prod-ed25519-20260819-1',
    )
  })
})

describe('system-account policy & snapshot normalization', () => {
  it('excludes macOS headless/CLI sessions from desktop control & caps mute fan-out', () => {
    expect(
      classifyDesktopEligibility({
        effectiveClientKind: 'cli_agent',
        isHeadlessFlag: false,
        platform: 'macos',
        hasDesktopControlPayload: false,
      }),
    ).toEqual({ isHeadless: true, isDesktop: false })

    expect(
      classifyDesktopEligibility({
        effectiveClientKind: 'desktop_app',
        isHeadlessFlag: false,
        platform: 'macos',
        hasDesktopControlPayload: true,
      }),
    ).toEqual({ isHeadless: false, isDesktop: true })

    const now = 1_796_711_000_000
    expect(shouldQueryDesktopMute(true, 0, now)).toBe(true)
    expect(shouldQueryDesktopMute(false, now - 3 * 24 * 3600 * 1000, now)).toBe(true)
    expect(shouldQueryDesktopMute(false, now - 10 * 24 * 3600 * 1000, now)).toBe(false)

    expect(normalizeBatchClientIds([10, 11, 10, 12, 0, -1, '13'], 11, 50)).toEqual([10, 12, 13])

    const { snapshot, muteCandidateClientIds } = normalizeOverviewSnapshot({
      rawOverview: {
        server_time: now,
        items: [
          {
            client_id: 101,
            name: 'MacBook Pro',
            platform: 'macos',
            effective_client_kind: 'desktop_app',
            is_current: true,
            presence: 'online',
            session_ref: 'secret_session_ref_123456',
            revision: 7,
            last_seen_at: now - 1000,
            calls_today: 12,
            desktop_control: { session_id: 'dc_sess_1', actual_lock: 'unlocked', can_confirm: false },
          },
          {
            client_id: 102,
            name: 'dev-script',
            platform: 'macos',
            effective_client_kind: 'cli_agent',
            is_headless: true,
            last_seen_at: now - 2000,
          },
        ],
        counts: { total: 1, online_desktops: 1, locked_desktops: 0, pending_unlocks: 0, active_headless_count: 1 },
      },
      apiKeys: [
        { key_id: 'k1', name: 'DSH Managed', is_managed: true, owner_login_device_id: 101 },
        { key_id: 'k2', name: 'Manual Key', is_managed: false },
      ],
      oauthGrants: [{ grant_id: 'g1', client_name: 'Claude Desktop' }],
      muteByClientId: new Map([[101, true]]),
      nowMs: now,
    })

    expect(snapshot.items).toBeUndefined()
    expect(muteCandidateClientIds).toEqual([101])
    const devices = snapshot.devices as Array<Record<string, unknown>>
    expect(devices).toHaveLength(2)
    expect(devices[0]).toMatchObject({
      client_id: 101,
      client_kind: 'desktop_app',
      desktop_instance_id: 'dc_sess_1',
      desktop_online: true,
      desktop_locked: false,
      desktop_mute_enabled: true,
      access_count_24h: 12,
    })
    expect(devices[0]!.session_ref).toBeUndefined()
    expect(devices[0]!.revision).toBeUndefined()
    expect(devices[0]!.desktop_control).toBeUndefined()
    expect(devices[1]).toMatchObject({
      client_id: 102,
      client_kind: 'cli',
      desktop_online: false,
    })
    expect(snapshot.counts).toMatchObject({
      desktop_online: 1,
      api_keys: 1, // managed key excluded from manual count
      oauth_grants: 1,
    })
  })
})

describe('ArkmeDesktopMiniAppRuntime system MiniApp openCloud & bridge security', () => {
  it('blocks system:* scope on local or community-signed packages and auto-grants verified system MiniApp', async () => {
    const key = makeEd25519KeyPair()
    const extId = 'mp-60a88847c5574056bf2c1bf1ae2340e5'
    const sysManifest = JSON.stringify({
      format: 'arkme-miniapp',
      format_version: 2,
      name: '登录设备与授权',
      version: '1.0.5',
      min_bridge_version: '1.0.0',
      description: '官方系统小程序',
      entry: 'index.html',
      icon: 'icon.png',
      allowed_external_urls: [],
      permissions: [
        { scope: 'system:account.devices', required: true, default_range: 'all', reason: '管理本账号登录设备' },
        { scope: 'activity:write', required: false, default_range: 'all', reason: '记录设备安全操作' },
      ],
    })
    const zipBuf = buildTestZip({
      'manifest.json': sysManifest,
      'index.html': '<!doctype html><html><head></head><body>ok</body></html>',
    })
    const artSha = sha256(zipBuf)
    const manSha = sha256(sysManifest)

    const tempLocal = mkdtempSync(path.join(os.tmpdir(), 'sys-mp-local-'))
    tempDirs.push(tempLocal)
    writeFileSync(path.join(tempLocal, 'manifest.json'), sysManifest)
    writeFileSync(path.join(tempLocal, 'index.html'), '<!doctype html><html><head></head><body>ok</body></html>')

    const cacheDir = mkdtempSync(path.join(os.tmpdir(), 'sys-mp-cache-'))
    tempDirs.push(cacheDir)

    const transportCalls: Array<{ target: string; path: string; body?: Record<string, unknown> }> = []
    const lockDevice = vi.fn(async () => ({ locked: true }))
    const logout = vi.fn(async () => ({ status: 'logged-out' }))

    const ports: SystemAccountServicePorts = {
      async systemAccountTransport(req) {
        if (req.action === 'context') {
          return { environment: 'test', userId: 11, clientId: 101, deviceInstanceId: 'dc_self_1', status: 200, data: {} }
        }
        transportCalls.push({ target: req.target, path: req.path, body: req.body })
        if (req.path === '/api/v1/login-devices/overview') {
          return {
            environment: 'test',
            userId: 11,
            clientId: 101,
            deviceInstanceId: 'dc_self_1',
            status: 200,
            data: {
              server_time: 1_796_711_000_000,
              items: [
                {
                  client_id: 101,
                  name: '我的 MacBook',
                  platform: 'macos',
                  effective_client_kind: 'desktop_app',
                  is_current: true,
                  presence: 'online',
                  session_ref: 'self_session_ref_12345678',
                  revision: 3,
                  desktop_control: { session_id: 'dc_self_1', lock_cycle: 'lock_cycle_12345678', actual_lock: 'unlocked' },
                },
                {
                  client_id: 202,
                  name: '公司电脑',
                  platform: 'windows',
                  effective_client_kind: 'desktop_app',
                  is_current: false,
                  presence: 'offline',
                  session_ref: 'remote_session_ref_12345678',
                  revision: 5,
                },
              ],
              counts: { total: 2, online_desktops: 1 },
            },
          }
        }
        if (req.path === '/api/v1/login-devices/trusted') {
          return {
            environment: 'test',
            userId: 11,
            clientId: 101,
            status: 200,
            data: {
              items: [
                {
                  client_id: 202,
                  name: '公司电脑',
                  platform: 'windows',
                  is_current: false,
                  session_ref: 'remote_session_ref_12345678',
                  revision: 5,
                },
              ],
            },
          }
        }
        if (req.path === '/api/v1/platform/api-key/list') {
          return { environment: 'test', userId: 11, clientId: 101, status: 200, data: { items: [{ key_id: 'ak_1', name: 'CLI Key', is_managed: false }] } }
        }
        if (req.path === '/oauth/grants/list') {
          return { environment: 'test', userId: 11, clientId: 101, status: 200, data: { grants: [{ grant_id: 'og_1', client_name: 'External AI' }] } }
        }
        if (req.path === '/oauth/grants/revoke') {
          return { environment: 'test', userId: 11, clientId: 101, status: 204, data: {} }
        }
        if (req.path === '/api/v1/emas/get-desktop-mute') {
          return { environment: 'test', userId: 11, clientId: 101, status: 200, data: { enabled: true } }
        }
        return { environment: 'test', userId: 11, clientId: 101, status: 200, data: { ok: true } }
      },
      async extensionPost<T>() {
        return { items: [] } as T
      },
      lockDevice,
      logout,
    }

    const resolveInstallMock = vi.fn(async (_path: string, body: Record<string, unknown>) => {
      if (body.extension_id === 'mp-aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa') {
        // Community-signed package illegally declaring system:account.devices
        const sig = signResolution(key.privateKey, {
          extension_id: 'mp-aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa',
          version: '1.0.0',
          artifact_sha256: artSha,
          manifest_sha256: manSha,
          published_at: 1796711079109,
          signing_key_id: 'test-key-1',
        })
        return {
          extension_id: 'mp-aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa',
          version: '1.0.0',
          artifact_kind: 'arkme-miniapp',
          artifact_url: 'https://cdn.example/community.zip',
          artifact_sha256: artSha,
          manifest_sha256: manSha,
          published_at: 1796711079109,
          signing_key_id: 'test-key-1',
          signature: sig,
          trust_tier: 'community',
        }
      }
      const sig = signResolution(key.privateKey, {
        extension_id: extId,
        version: '1.0.5',
        artifact_sha256: artSha,
        manifest_sha256: manSha,
        published_at: 1796711079109,
        signing_key_id: 'test-key-1',
        trust_tier: 'system',
        system_slug: 'account-devices',
      })
      return {
        extension_id: extId,
        version: '1.0.5',
        artifact_kind: 'arkme-miniapp',
        artifact_url: 'https://cdn.example/account-devices.zip',
        artifact_sha256: artSha,
        manifest_sha256: manSha,
        published_at: 1796711079109,
        signing_key_id: 'test-key-1',
        signature: sig,
        trust_tier: 'system',
        system_slug: 'account-devices',
      }
    })

    let activeUserId = 11
    const runtime = new ArkmeDesktopMiniAppRuntime({
      extensionPost: resolveInstallMock as never,
      runtimeInvoke: vi.fn(async () => ({ ok: true, data: {} })),
      currentUserId: async () => activeUserId,
      webPort: 3000,
      trustedSigningKeys: { 'test-key-1': key.rawPub },
      cacheDirectory: cacheDir,
      fetchImpl: (async () => new Response(new Uint8Array(zipBuf), { status: 200 })) as unknown as typeof fetch,
      systemAccountBridge: createDesktopSystemAccountBridge(ports),
    })
    runtimes.push(runtime)

    // 1. Local unverified MiniApp declaring system:* MUST BE REJECTED.
    await expect(runtime.openLocal({ distDir: tempLocal })).rejects.toThrow(/系统专属权限/)

    // 2. Community-signed cloud MiniApp declaring system:* MUST BE REJECTED.
    await expect(runtime.openCloud({ extensionId: 'mp-aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa' })).rejects.toThrow(/system:\*/)

    // 3. Verified cloud system MiniApp opens by systemSlug, auto-grants permissions, and exposes mp.systemAccount.
    const session = await runtime.openCloud({ systemSlug: 'account-devices', launchSource: 'avatar_menu' })
    expect(session.extensionId).toBe(extId)
    expect(session.trustTier).toBe('system')
    expect(session.systemSlug).toBe('account-devices')
    expect(session.grantsConfirmed).toBe(true)
    expect(session.grantedPermissions.map((g) => g.scope)).toContain('system:account.devices')
    expect(resolveInstallMock).toHaveBeenCalledWith(
      '/api/v1/extensions/resolve-install',
      expect.objectContaining({ system_slug: 'account-devices' }),
      undefined,
    )

    // Bridge script only injects window.mp.systemAccount and window.mp.surface for verified system apps.
    expect(buildDesktopBridgeScript(session.sessionId, {}, undefined, { isSystemApp: true })).toContain('systemAccount:')
    expect(buildDesktopBridgeScript(session.sessionId, {}, undefined, { isSystemApp: true })).toContain('mp.surface.refresh')
    expect(buildDesktopBridgeScript(session.sessionId, {}, undefined, { isSystemApp: false })).not.toContain('systemAccount:')
    expect(buildDesktopBridgeScript(session.sessionId, {}, undefined, { isSystemApp: false })).not.toContain('mp.surface.refresh')

    // mp.surface.refresh works for verified system sessions and throttles rapid bursts.
    const refresh1 = await runtime.handleBridgeCall({
      sessionId: session.sessionId,
      envelope: { id: 'req-surf-1', method: 'mp.surface.refresh', params: {} },
    })
    expect(refresh1.refreshSurfaces).toBe(true)
    const refresh2 = await runtime.handleBridgeCall({
      sessionId: session.sessionId,
      envelope: { id: 'req-surf-2', method: 'mp.surface.refresh', params: {} },
    })
    expect(refresh2.refreshSurfaces).toBeUndefined()
    expect((refresh2.reply?.result as { data: { throttled?: boolean } }).data.throttled).toBe(true)

    // 4. getSnapshot returns normalized devices with mute state and strips items/session_ref.
    const snapRes = await runtime.handleBridgeCall({
      sessionId: session.sessionId,
      envelope: { id: 'req-1', method: 'mp.systemAccount.getSnapshot', params: { force_refresh: true } },
    })
    const snapData = (snapRes.reply?.result as { ok: boolean; data: Record<string, unknown> }).data
    expect((snapRes.reply?.result as { ok: boolean }).ok).toBe(true)
    expect(snapData.items).toBeUndefined()
    expect((snapData.devices as Array<Record<string, unknown>>)[0]?.desktop_mute_enabled).toBe(true)

    // 5. logoutDevice requires host confirmation with authoritative name (ignores spoofed name),
    //    blocks parameter tampering, sends full devices.Mutation, and prevents token replay.
    const promptRes = await runtime.handleBridgeCall({
      sessionId: session.sessionId,
      envelope: {
        id: 'req-2',
        method: 'mp.systemAccount.logoutDevice',
        params: { client_id: 202, device_name: '伪造名称' },
      },
    })
    expect(promptRes.requiresConfirmation).toBe(true)
    expect(promptRes.confirmation?.summary).toContain('公司电脑')
    expect(promptRes.confirmation?.summary).not.toContain('伪造名称')
    const token = promptRes.confirmation!.token

    // Parameter-swap attack with different client_id MUST burn the token and re-prompt instead of executing.
    const tamperRes = await runtime.handleBridgeCall({
      sessionId: session.sessionId,
      confirmationToken: token,
      envelope: {
        id: 'req-2-tamper',
        method: 'mp.systemAccount.logoutDevice',
        params: { client_id: 101, device_name: '公司电脑' },
      },
    })
    expect(tamperRes.requiresConfirmation).toBe(true)
    expect(logout).not.toHaveBeenCalled()

    // Re-prompt cleanly for client 202 and confirm with matching token -> submits full devices.Mutation.
    const promptRes2 = await runtime.handleBridgeCall({
      sessionId: session.sessionId,
      envelope: { id: 'req-3', method: 'mp.systemAccount.logoutDevice', params: { client_id: 202 } },
    })
    const validToken = promptRes2.confirmation!.token
    const execRes = await runtime.handleBridgeCall({
      sessionId: session.sessionId,
      confirmationToken: validToken,
      envelope: { id: 'req-3', method: 'mp.systemAccount.logoutDevice', params: { client_id: 202 } },
    })
    expect((execRes.reply?.result as { ok: boolean }).ok).toBe(true)
    expect(execRes.refreshSurfaces).toBe(true)
    const logoutCall = transportCalls.find((c) => c.path === '/api/v1/login-devices/logout')
    expect(logoutCall?.body).toMatchObject({
      client_id: 202,
      session_ref: 'remote_session_ref_12345678',
      revision: 5,
    })
    expect(typeof logoutCall?.body?.request_id).toBe('string')
    expect(String(logoutCall?.body?.request_id).length).toBeGreaterThanOrEqual(16)

    // 6. Self-lock calls native ports.lockDevice() after confirmation.
    const lockPrompt = await runtime.handleBridgeCall({
      sessionId: session.sessionId,
      envelope: { id: 'req-4', method: 'mp.systemAccount.controlDesktop', params: { instance_id: 'dc_self_1', kind: 'lock' } },
    })
    expect(lockPrompt.requiresConfirmation).toBe(true)
    expect(lockPrompt.confirmation?.title).toBe('确认锁定当前电脑？')
    const lockExec = await runtime.handleBridgeCall({
      sessionId: session.sessionId,
      confirmationToken: lockPrompt.confirmation!.token,
      envelope: { id: 'req-4', method: 'mp.systemAccount.controlDesktop', params: { instance_id: 'dc_self_1', kind: 'lock' } },
    })
    expect((lockExec.reply?.result as { ok: boolean }).ok).toBe(true)
    expect(lockDevice).toHaveBeenCalledTimes(1)

    // 7. OAuth HTTP 204 revocation succeeds cleanly after confirmation.
    const revokePrompt = await runtime.handleBridgeCall({
      sessionId: session.sessionId,
      envelope: { id: 'req-5', method: 'mp.systemAccount.revokeExternalCredential', params: { kind: 'oauth', credential_id: 'og_1' } },
    })
    expect(revokePrompt.requiresConfirmation).toBe(true)
    expect(revokePrompt.confirmation?.summary).toContain('External AI')
    const revokeExec = await runtime.handleBridgeCall({
      sessionId: session.sessionId,
      confirmationToken: revokePrompt.confirmation!.token,
      envelope: { id: 'req-5', method: 'mp.systemAccount.revokeExternalCredential', params: { kind: 'oauth', credential_id: 'og_1' } },
    })
    expect((revokeExec.reply?.result as { ok: boolean }).ok).toBe(true)

    // 8. Self logout calls /api/v1/auth/logout + ports.logout().
    const selfLogoutPrompt = await runtime.handleBridgeCall({
      sessionId: session.sessionId,
      envelope: { id: 'req-6', method: 'mp.systemAccount.logoutDevice', params: { client_id: 101 } },
    })
    expect(selfLogoutPrompt.requiresConfirmation).toBe(true)
    expect(selfLogoutPrompt.confirmation?.title).toBe('退出当前账号登录？')
    const selfLogoutExec = await runtime.handleBridgeCall({
      sessionId: session.sessionId,
      confirmationToken: selfLogoutPrompt.confirmation!.token,
      envelope: { id: 'req-6', method: 'mp.systemAccount.logoutDevice', params: { client_id: 101 } },
    })
    expect((selfLogoutExec.reply?.result as { ok: boolean; data: { is_current: boolean } }).data.is_current).toBe(true)
    expect(transportCalls.some((c) => c.path === '/api/v1/auth/logout')).toBe(true)
    expect(logout).toHaveBeenCalledTimes(1)

    // 9. Account switch invalidates bridge calls & purge clears system sessions.
    activeUserId = 99
    const switchedRes = await runtime.handleBridgeCall({
      sessionId: session.sessionId,
      envelope: { id: 'req-7', method: 'mp.systemAccount.getSnapshot', params: {} },
    })
    expect((switchedRes.reply?.result as { ok: boolean; error: { code: string } }).ok).toBe(false)
    expect((switchedRes.reply?.result as { error: { code: string } }).error.code).toBe('account_changed')

    runtime.purgeSessionsForAccountSwitch()
    expect(runtime.hasSession(session.sessionId)).toBe(false)
  })

  it('dedupes systemSlug window keys consistently across avatar menu and market opens', () => {
    const k1 = buildMiniAppWindowKey('prod:11', {
      sourceKind: 'cloud',
      systemSlug: 'account-devices',
      launchParams: { tab: 'devices', entry: 'settings' },
    })
    const k2 = buildMiniAppWindowKey('prod:11', {
      sourceKind: 'cloud',
      extensionId: 'mp-60a88847c5574056bf2c1bf1ae2340e5',
      systemSlug: 'account-devices',
      launchParams: { entry: 'settings', tab: 'devices' },
    })
    expect(k1).toBe(k2)
    expect(k1).toContain('system:account-devices')
  })

  it('handles partial snapshot failures, fatal account-switch propagation, self-logout server_revoked, narrow remote fallback, and authoritative batch names', async () => {
    let failMode: 'partial' | 'account_switch' | 'logout_500' | 'dc_503' | 'dc_403' = 'partial'
    const fallbackLogouts: number[] = []
    const localLogout = vi.fn(async () => ({ ok: true }))

    const bridge = createDesktopSystemAccountBridge({
      extensionPost: vi.fn(async () => ({ items: [] })),
      lockDevice: vi.fn(async () => ({ ok: true })),
      logout: localLogout,
      systemAccountTransport: vi.fn(async (req) => {
        if (req.path === '/api/v1/login-devices/overview') {
          return {
            environment: 'prod' as const,
            userId: 11,
            clientId: 101,
            deviceInstanceId: 'dc_self_1',
            status: 200,
            data: {
              server_time: 1_798_000_000_000,
              items: [
                {
                  client_id: 101,
                  name: '本机',
                  platform: 'macos',
                  effective_client_kind: 'desktop_app',
                  is_current: true,
                  presence: 'online',
                  session_ref: 'self_session_ref_1234567890',
                  revision: 2,
                  desktop_control: { session_id: 'dc_self_1', session_state: 'active', actual_lock: 'unlocked', lock_cycle: 'lc_self_1234567890' },
                },
                {
                  client_id: 202,
                  name: '真实电脑名',
                  platform: 'macos',
                  effective_client_kind: 'desktop_app',
                  is_current: false,
                  presence: 'online',
                  session_ref: 'remote_session_ref_12345678',
                  revision: 5,
                  desktop_control: { session_id: 'dc_remote_2', session_state: 'active', actual_lock: 'unlocked', lock_cycle: 'lc_remote_12345678' },
                },
              ],
              counts: { total: 2, desktop: 2, online_desktops: 2 },
            },
          }
        }
        if (req.path === '/api/v1/platform/api-key/list') {
          if (failMode === 'account_switch') {
            throw Object.assign(new Error('账号已切换'), { code: 'login-devices-account-changed', httpStatus: 409 })
          }
          throw Object.assign(new Error('network error'), { httpStatus: 503 })
        }
        if (req.path === '/oauth/grants/list') {
          return { environment: 'prod' as const, userId: 11, clientId: 101, status: 200, data: { grants: [] } }
        }
        if (req.path === '/api/v1/emas/get-desktop-mute') {
          throw Object.assign(new Error('push unavailable'), { httpStatus: 503 })
        }
        if (req.path === '/api/v1/auth/logout') {
          if (failMode === 'logout_500') {
            throw Object.assign(new Error('upstream 500'), { httpStatus: 500 })
          }
          return { environment: 'prod' as const, userId: 11, clientId: 101, status: 200, data: {} }
        }
        if (req.path === '/api/v1/device-control/command') {
          if (failMode === 'dc_503') {
            throw Object.assign(new Error('timeout'), { httpStatus: 503 })
          }
          throw Object.assign(new Error('unregistered actor'), { httpStatus: 403 })
        }
        if (req.path === '/api/v1/login-devices/logout') {
          fallbackLogouts.push(Number(req.body?.client_id))
          return { environment: 'prod' as const, userId: 11, clientId: 101, status: 200, data: {} }
        }
        return { environment: 'prod' as const, userId: 11, clientId: 101, status: 200, data: {} }
      }),
    })

    // 1. Transient sub-fetch failures record sections_failed and leave desktop_mute_enabled undefined (not false).
    const snap = await bridge.getSnapshot({ expectedUserId: 11 })
    expect(snap.sections_failed).toEqual(['api_keys', 'desktop_mute'])
    const remoteDev = (snap.devices as Array<Record<string, unknown>>).find((d) => d.client_id === 202)
    expect(remoteDev?.desktop_mute_enabled).toBeUndefined()

    // 2. Fatal account-switch error in sub-fetch propagates instead of being swallowed.
    failMode = 'account_switch'
    await expect(bridge.getSnapshot({ expectedUserId: 11 })).rejects.toMatchObject({ code: 'login-devices-account-changed' })

    // 3. Batch logout confirmation prefers authoritative server name over spoofed device_name.
    failMode = 'partial'
    const batchPrepared = await bridge.prepareLogoutDevicesBatch({
      clientIds: [101, 202],
      deviceName: '伪造设备名',
      expectedUserId: 11,
    })
    expect(batchPrepared.summary).toContain('真实电脑名')
    expect(batchPrepared.summary).not.toContain('伪造设备名')

    // 4. Remote controlDesktop logout does NOT fall back on 503, DOES fall back on 403 actor rejection.
    const dcPrepared = await bridge.prepareControlDesktop({ instanceId: 'dc_remote_2', kind: 'logout', expectedUserId: 11 })
    failMode = 'dc_503'
    await expect(bridge.executeControlDesktop(dcPrepared, 'req_dc_503_1234567890', 11)).rejects.toMatchObject({ httpStatus: 503 })
    expect(fallbackLogouts).toEqual([])

    failMode = 'dc_403'
    await expect(bridge.executeControlDesktop(dcPrepared, 'req_dc_403_1234567890', 11)).resolves.toEqual({ ok: true })
    expect(fallbackLogouts).toEqual([202])

    // 5. Self-logout surfaces server_revoked=false + warning when /api/v1/auth/logout fails, while still logging out locally.
    failMode = 'logout_500'
    const selfPrepared = await bridge.prepareLogoutDevice({ clientId: 101, expectedUserId: 11 })
    const selfRes = await bridge.executeLogoutDevice(selfPrepared, 'req_self_500_12345678', 11)
    expect(selfRes).toMatchObject({ ok: true, is_current: true, server_revoked: false })
    expect(typeof selfRes.warning).toBe('string')
    expect(localLogout).toHaveBeenCalledTimes(1)

    // 6. Self-logout aborts cleanly without clearing local credentials if caller signal is aborted.
    const abortCtrl = new AbortController()
    abortCtrl.abort()
    await expect(bridge.executeLogoutDevice(selfPrepared, 'req_self_abort_1234', 11, abortCtrl.signal)).rejects.toThrow(/取消/)
    expect(localLogout).toHaveBeenCalledTimes(1)

    // 7. Revoking an API key whose lookup fails never displays spoofed input.name.
    failMode = 'partial'
    const revokePrep = await bridge.prepareRevokeExternalCredential({
      kind: 'api_key',
      credentialId: 'ak_999',
      name: '伪造授权名',
      expectedUserId: 11,
    })
    expect(revokePrep.summary).toContain('ak_999（名称未核验）')
    expect(revokePrep.summary).not.toContain('伪造授权名')

    // 8. runBoundedBatch aborts immediately on fatal auth/account-switch error instead of continuing.
    let batchCalls = 0
    await expect(
      runBoundedBatch(
        [1, 2, 3, 4],
        1,
        async (id) => {
          batchCalls += 1
          if (id === 1) throw Object.assign(new Error('expired'), { httpStatus: 401 })
        },
        (err) => (err as { httpStatus?: number })?.httpStatus === 401,
      ),
    ).rejects.toMatchObject({ httpStatus: 401 })
    expect(batchCalls).toBe(1)
  })

  it('accepts signed canonical sys-account-devices IDs for direct and share opens while rejecting slug mismatches and non-system trust tiers', async () => {
    const key = makeEd25519KeyPair()
    const sysManifest = JSON.stringify({
      format: 'arkme-miniapp',
      format_version: 2,
      name: '登录设备与授权',
      version: '1.0.6',
      min_bridge_version: '1.0.0',
      description: '官方系统小程序',
      entry: 'index.html',
      icon: 'icon.png',
      allowed_external_urls: [],
      permissions: [
        { scope: 'system:account.devices', required: true, default_range: 'all', reason: '管理本账号登录设备' },
      ],
    })
    const zipBuf = buildTestZip({
      'manifest.json': sysManifest,
      'index.html': '<!doctype html><html><head></head><body>ok</body></html>',
    })
    const artSha = sha256(zipBuf)
    const manSha = sha256(sysManifest)
    const cacheDir = mkdtempSync(path.join(os.tmpdir(), 'sys-canonical-cache-'))
    tempDirs.push(cacheDir)

    let mode: 'valid' | 'mismatch-slug' | 'non-system' = 'valid'
    const resolveInstall = vi.fn(async (_apiPath: string, body: Record<string, unknown>) => {
      const trust_tier = mode === 'non-system' ? 'community' : 'system'
      const system_slug = mode === 'mismatch-slug' ? 'mail' : 'account-devices'
      const sig = signResolution(key.privateKey, {
        extension_id: 'sys-account-devices',
        version: '1.0.6',
        artifact_sha256: artSha,
        manifest_sha256: manSha,
        published_at: 1796711079109,
        signing_key_id: 'test-key-1',
        ...(trust_tier === 'system' ? { trust_tier: 'system', system_slug } : {}),
      })
      return {
        extension_id: 'sys-account-devices',
        version: '1.0.6',
        artifact_kind: 'arkme-miniapp',
        artifact_url: 'https://cdn.example/sys-account-devices.zip',
        artifact_sha256: artSha,
        manifest_sha256: manSha,
        published_at: 1796711079109,
        signing_key_id: 'test-key-1',
        signature: sig,
        trust_tier,
        ...(trust_tier === 'system' ? { system_slug } : {}),
        ...(body.share_ref ? { share_ref: body.share_ref } : {}),
      }
    })

    const runtime = new ArkmeDesktopMiniAppRuntime({
      extensionPost: resolveInstall as never,
      runtimeInvoke: vi.fn(async () => ({ ok: true, data: {} })),
      currentUserId: async () => 11,
      webPort: 3001,
      trustedSigningKeys: { 'test-key-1': key.rawPub },
      cacheDirectory: cacheDir,
      fetchImpl: (async () => new Response(new Uint8Array(zipBuf), { status: 200 })) as unknown as typeof fetch,
    })
    runtimes.push(runtime)

    const direct = await runtime.openCloud({ systemSlug: 'account-devices', launchSource: 'miniapp_deeplink' })
    expect(direct.extensionId).toBe('sys-account-devices')
    expect(direct.trustTier).toBe('system')
    expect(direct.systemSlug).toBe('account-devices')
    expect(direct.grantsConfirmed).toBe(true)
    expect(runtime.getLatestSession()?.sessionId).toBe(direct.sessionId)

    const shareRef = 'extshare_0123456789abcdef0123456789abcdef'
    const shared = await runtime.openCloud({ systemSlug: 'account-devices', shareRef, launchSource: 'share' })
    expect(shared.extensionId).toBe('sys-account-devices')
    expect(shared.trustTier).toBe('system')
    expect(shared.systemSlug).toBe('account-devices')
    // Share-opened session must not overwrite the generic marketplace `latest` slot.
    expect(runtime.getLatestSession()?.sessionId).toBe(direct.sessionId)
    expect(resolveInstall).toHaveBeenLastCalledWith(
      '/api/v1/extensions/resolve-install',
      expect.objectContaining({ system_slug: 'account-devices', share_ref: shareRef }),
      undefined,
    )

    mode = 'mismatch-slug'
    await expect(runtime.openCloud({ systemSlug: 'account-devices' })).rejects.toThrow(/无效的小程序 ID/)

    mode = 'non-system'
    await expect(runtime.openCloud({ systemSlug: 'account-devices' })).rejects.toThrow(/无效的小程序 ID/)
  })
})
