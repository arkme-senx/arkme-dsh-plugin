import { generateKeyPairSync, sign as signData, createHash } from 'node:crypto'
import { once } from 'node:events'
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { createServer } from 'node:http'
import os from 'node:os'
import path from 'node:path'
import { deflateRawSync } from 'node:zlib'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { createArkmeHostApi } from '../../src/host-api.js'
import type { ArkmeService } from '../../src/arkme-service.js'
import { parseArkmeMailCardMetadata } from '../../src/mail-card-metadata.js'
import {
  ArkmeDesktopMiniAppRuntime,
  buildDesktopBridgeScript,
  verifyMiniAppResolutionSignature,
} from '../../src/miniapps/desktop-runtime.js'
import { resolveMiniAppTrustedSigningRings } from '../../src/extensions/trusted-signing-keys.js'
import { extractMiniAppScopesFromCode, validateMiniAppManifest } from '../../src/miniapps/validator.js'

const CRC32_TABLE = new Uint32Array(256)
for (let i = 0; i < 256; i += 1) {
  let c = i
  for (let k = 0; k < 8; k += 1) c = (c & 1) !== 0 ? 0xedb88320 ^ (c >>> 1) : c >>> 1
  CRC32_TABLE[i] = c >>> 0
}
function crc32(buf: Buffer): number {
  let c = 0xffffffff
  for (let i = 0; i < buf.length; i += 1) c = CRC32_TABLE[(c ^ buf[i]!) & 0xff]! ^ (c >>> 8)
  return (c ^ 0xffffffff) >>> 0
}
function makeZip(files: Array<{ name: string; data: Buffer }>): Buffer {
  const localParts: Buffer[] = []
  const centralParts: Buffer[] = []
  let offset = 0
  for (const f of files) {
    const nameBuf = Buffer.from(f.name, 'utf8')
    const compressed = deflateRawSync(f.data)
    const crc = crc32(f.data)
    const lh = Buffer.alloc(30)
    lh.writeUInt32LE(0x04034b50, 0)
    lh.writeUInt16LE(20, 4)
    lh.writeUInt16LE(0x0800, 6)
    lh.writeUInt16LE(8, 8)
    lh.writeUInt32LE(crc, 14)
    lh.writeUInt32LE(compressed.length, 18)
    lh.writeUInt32LE(f.data.length, 22)
    lh.writeUInt16LE(nameBuf.length, 26)
    localParts.push(lh, nameBuf, compressed)

    const ch = Buffer.alloc(46)
    ch.writeUInt32LE(0x02014b50, 0)
    ch.writeUInt16LE(0x0314, 4)
    ch.writeUInt16LE(20, 6)
    ch.writeUInt16LE(0x0800, 8)
    ch.writeUInt16LE(8, 10)
    ch.writeUInt32LE(crc, 16)
    ch.writeUInt32LE(compressed.length, 20)
    ch.writeUInt32LE(f.data.length, 24)
    ch.writeUInt16LE(nameBuf.length, 28)
    ch.writeUInt32LE(offset, 42)
    centralParts.push(ch, nameBuf)
    offset += lh.length + nameBuf.length + compressed.length
  }
  const cd = Buffer.concat(centralParts)
  const eocd = Buffer.alloc(22)
  eocd.writeUInt32LE(0x06054b50, 0)
  eocd.writeUInt16LE(files.length, 8)
  eocd.writeUInt16LE(files.length, 10)
  eocd.writeUInt32LE(cd.length, 12)
  eocd.writeUInt32LE(offset, 16)
  return Buffer.concat([...localParts, cd, eocd])
}
function sha256Hex(buf: Buffer): string {
  return createHash('sha256').update(buf).digest('hex')
}

describe('official system mail MiniApp (system_slug="mail")', () => {
  const tmpDirs: string[] = []
  const runtimes: ArkmeDesktopMiniAppRuntime[] = []

  afterEach(async () => {
    for (const r of runtimes.splice(0)) await r.close()
    for (const d of tmpDirs.splice(0)) rmSync(d, { recursive: true, force: true })
  })

  it('rejects system:mail for community manifests and detects mp.data.mail.* scopes', () => {
    const manifest = {
      format: 'arkme-miniapp',
      format_version: 2,
      name: '即我邮箱',
      version: '1.0.0',
      min_bridge_version: '2.0.0',
      description: '官方即我邮箱系统小程序',
      entry: 'index.html',
      icon: 'icon.png',
      display: { layout: 'responsive', ui_kit: 'arkme-v1' },
      permissions: [
        { scope: 'system:mail', required: true, default_range: 'all', reason: '收发即我邮箱与管理别名' },
      ],
      allowed_external_urls: [],
    }
    const commErrors = validateMiniAppManifest(manifest).errors
    expect(commErrors.some((i) => i.code === 'manifest_permission_scope')).toBe(true)
    const sysErrors = validateMiniAppManifest(manifest, { allowSystemScopes: true }).errors
    expect(sysErrors).toHaveLength(0)

    const detected = extractMiniAppScopesFromCode(`
      window.mp.data.mail.query({ action: 'identity/overview' })
      window.mp.data.mail.mutate({ action: 'mail/send', payload: {} })
    `)
    expect(detected).toContain('system:mail')
  })

  it('verifies system signing envelope, isolates mail vs contacts/community bridges, and proxies queryMail avatars', async () => {
    const tmpDir = mkdtempSync(path.join(os.tmpdir(), 'dsh-sys-mail-'))
    tmpDirs.push(tmpDir)

    const sysKp = generateKeyPairSync('ed25519')
    const sysPubPem = sysKp.publicKey.export({ format: 'pem', type: 'spki' }).toString()
    const commKp = generateKeyPairSync('ed25519')
    const commPubPem = commKp.publicKey.export({ format: 'pem', type: 'spki' }).toString()

    const mailManifestBuf = Buffer.from(JSON.stringify({
      format: 'arkme-miniapp',
      format_version: 2,
      name: '即我邮箱',
      version: '1.0.0',
      min_bridge_version: '2.0.0',
      description: '官方即我邮箱系统小程序',
      entry: 'index.html',
      icon: 'icon.png',
      display: { layout: 'responsive', ui_kit: 'arkme-v1' },
      permissions: [
        { scope: 'system:mail', required: true, default_range: 'all', reason: '收发即我邮箱' },
      ],
      allowed_external_urls: [],
    }), 'utf8')
    const mailZip = makeZip([
      { name: 'manifest.json', data: mailManifestBuf },
      { name: 'index.html', data: Buffer.from('<!doctype html><html><body>mail</body></html>', 'utf8') },
    ])
    const mailExtId = 'mp-33333333333333333333333333333333'
    const mailCanonical = JSON.stringify({
      format_version: 4,
      artifact_kind: 'arkme-miniapp',
      extension_id: mailExtId,
      version: '1.0.0',
      execution_model: 'arkme-miniapp-webview',
      artifact_sha256: sha256Hex(mailZip),
      manifest_sha256: sha256Hex(mailManifestBuf),
      published_at: 1735000000000,
      signing_key_id: 'test-sys-ed25519-unit',
      trust_tier: 'system',
      system_slug: 'mail',
    })
    const mailSig = signData(null, Buffer.from(mailCanonical, 'utf8'), sysKp.privateKey).toString('base64')

    const rings = resolveMiniAppTrustedSigningRings('test', {
      'test-sys-ed25519-unit': sysPubPem,
      'test-ed25519-unit': commPubPem,
    })
    expect(() => verifyMiniAppResolutionSignature({
      ...JSON.parse(mailCanonical),
      signature: mailSig,
    }, rings.publicKeys, rings)).not.toThrow()

    const contactsManifestBuf = Buffer.from(JSON.stringify({
      format: 'arkme-miniapp',
      format_version: 2,
      name: '联系人',
      version: '1.0.0',
      min_bridge_version: '2.0.0',
      description: '官方联系人系统小程序',
      entry: 'index.html',
      icon: 'icon.png',
      permissions: [
        { scope: 'system:contacts', required: true, default_range: 'all', reason: '管理联系人' },
      ],
      allowed_external_urls: [],
    }), 'utf8')
    const contactsZip = makeZip([
      { name: 'manifest.json', data: contactsManifestBuf },
      { name: 'index.html', data: Buffer.from('<!doctype html><html><body>contacts</body></html>', 'utf8') },
    ])
    const contactsExtId = 'mp-44444444444444444444444444444444'
    const contactsCanonical = JSON.stringify({
      format_version: 4,
      artifact_kind: 'arkme-miniapp',
      extension_id: contactsExtId,
      version: '1.0.0',
      execution_model: 'arkme-miniapp-webview',
      artifact_sha256: sha256Hex(contactsZip),
      manifest_sha256: sha256Hex(contactsManifestBuf),
      published_at: 1735000000000,
      signing_key_id: 'test-sys-ed25519-unit',
      trust_tier: 'system',
      system_slug: 'contacts',
    })
    const contactsSig = signData(null, Buffer.from(contactsCanonical, 'utf8'), sysKp.privateKey).toString('base64')

    const runtimeInvoke = vi.fn(async (body: Record<string, unknown>) => {
      if (body.operation_id === 'queryMail') {
        return {
          ok: true as const,
          result: {
            items: [{ email: 'zhangsan@gmail.com', avatar_url: 'https://cdn.example.com/u102.png' }],
          },
        }
      }
      return { ok: true as const, result: { accepted: true } }
    })

    const runtime = new ArkmeDesktopMiniAppRuntime({
      environment: 'test',
      webPort: 18080,
      cacheDirectory: tmpDir,
      currentUserId: async () => 11,
      trustedSigningKeys: {
        'test-sys-ed25519-unit': sysPubPem,
        'test-ed25519-unit': commPubPem,
      },
      fetchImpl: (async (url: string) => {
        const buf = String(url).includes('contacts') ? contactsZip : mailZip
        return new Response(new Uint8Array(buf), { status: 200 })
      }) as unknown as typeof fetch,
      fetchAvatar: async () => ({
        data: Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00, 0x00, 0x0d]),
        mimeType: 'image/png',
      }),
      extensionPost: async <T>(apiPath: string, body: Record<string, unknown>) => {
        if (apiPath === '/api/v1/extensions/resolve-install') {
          if (body.system_slug === 'mail') {
            return {
              extension_id: mailExtId,
              version: '1.0.0',
              artifact_kind: 'arkme-miniapp',
              artifact_url: 'https://oss.example.com/mail.zip',
              artifact_sha256: sha256Hex(mailZip),
              manifest_sha256: sha256Hex(mailManifestBuf),
              published_at: 1735000000000,
              signing_key_id: 'test-sys-ed25519-unit',
              signature: mailSig,
              trust_tier: 'system',
              system_slug: 'mail',
            } as T
          }
          return {
            extension_id: contactsExtId,
            version: '1.0.0',
            artifact_kind: 'arkme-miniapp',
            artifact_url: 'https://oss.example.com/contacts.zip',
            artifact_sha256: sha256Hex(contactsZip),
            manifest_sha256: sha256Hex(contactsManifestBuf),
            published_at: 1735000000000,
            signing_key_id: 'test-sys-ed25519-unit',
            signature: contactsSig,
            trust_tier: 'system',
            system_slug: 'contacts',
          } as T
        }
        if (apiPath === '/api/v1/miniapps/grants/get') {
          throw Object.assign(new Error('not found'), { upstreamStatus: 404 })
        }
        if (apiPath === '/api/v1/miniapps/grants/upsert-conditional') return { ok: true, grant_revision: 1 } as T
        throw new Error(`unexpected path: ${apiPath}`)
      },
      runtimeInvoke,
    })
    runtimes.push(runtime)

    const contactsSession = await runtime.openCloudSystem({ systemSlug: 'contacts' })
    const deniedContacts = await runtime.handleBridgeCall({
      sessionId: contactsSession.sessionId,
      envelope: { v: 1, type: 'request', id: 'c1', method: 'mp.data.mail.query', params: { action: 'identity/overview' } },
    })
    expect((deniedContacts.reply as { result: { ok: boolean; error: { code: string } } }).result.ok).toBe(false)
    expect((deniedContacts.reply as { result: { error: { code: string } } }).result.error.code).toBe('permission_denied')

    const mailSession = await runtime.openCloudSystem({
      systemSlug: 'mail',
      launchParams: { route: 'compose', to: 'partner@corp.com' },
    })
    expect(mailSession.systemSlug).toBe('mail')
    expect(await runtime.verifyActiveSystemSession(mailSession.sessionId, 'mail')).toBe(true)

    const qRes = await runtime.handleBridgeCall({
      sessionId: mailSession.sessionId,
      envelope: {
        v: 1, type: 'request', id: 'm1', method: 'mp.data.mail.query',
        params: { action: 'contacts/suggest', payload: { query: 'zhang', limit: 5 } },
      },
    })
    const qResult = (qRes.reply as { result: { ok: boolean; data: { items: Array<{ avatar_url: string }> } } }).result
    expect(qResult.ok).toBe(true)
    expect(qResult.data.items[0]!.avatar_url).toMatch(/^http:\/\/127\.0\.0\.1:\d+\/miniapp-preview\/.+\/_media\/avatar_/)

    const mRes = await runtime.handleBridgeCall({
      sessionId: mailSession.sessionId,
      envelope: {
        v: 1, type: 'request', id: 'm2', method: 'mp.data.mail.mutate',
        params: { action: 'mail/send', payload: { subject: 'Hello' } },
      },
    })
    expect((mRes.reply as { result: { ok: boolean } }).result.ok).toBe(true)
    expect(runtimeInvoke).toHaveBeenCalledWith(expect.objectContaining({ operation_id: 'mutateMail' }), expect.any(AbortSignal))

    // Mail session must NOT access system:contacts
    const deniedMail = await runtime.handleBridgeCall({
      sessionId: mailSession.sessionId,
      envelope: { v: 1, type: 'request', id: 'm3', method: 'mp.data.contacts.query', params: { action: 'directory/overview' } },
    })
    expect((deniedMail.reply as { result: { ok: boolean } }).result.ok).toBe(false)

    // Unified Desktop MiniApp window path (`openCloud({ systemSlug: 'mail' })`) MUST persist the cloud
    // installation grant via `/grants/upsert-conditional` before returning, and self-heal once if cloud
    // grant state later drifts (preventing RuntimeAuthorize HTTP 403 grant_not_found).
    const cloudGrantTable = new Map<string, {
      extension_id: string
      version: string
      web_sha256: string
      grants: Array<{ scope: string; range: string }>
      grant_revision: number
    }>()
    let failBusiness403 = false
    let upsertCalls = 0
    let runtimeInvokeCalls = 0
    const strictRuntime = new ArkmeDesktopMiniAppRuntime({
      environment: 'test',
      webPort: 18080,
      cacheDirectory: path.join(tmpDir, 'strict-cache'),
      persistGrantsToDisk: true,
      currentUserId: async () => 11,
      trustedSigningKeys: {
        'test-sys-ed25519-unit': sysPubPem,
        'test-ed25519-unit': commPubPem,
      },
      fetchImpl: (async () => new Response(new Uint8Array(mailZip), { status: 200 })) as unknown as typeof fetch,
      extensionPost: async <T>(apiPath: string, body: Record<string, unknown>) => {
        if (apiPath === '/api/v1/extensions/resolve-install') {
          return {
            extension_id: mailExtId,
            version: '1.0.0',
            artifact_kind: 'arkme-miniapp',
            artifact_url: 'https://oss.example.com/mail.zip',
            artifact_sha256: sha256Hex(mailZip),
            manifest_sha256: sha256Hex(mailManifestBuf),
            published_at: 1735000000000,
            signing_key_id: 'test-sys-ed25519-unit',
            signature: mailSig,
            trust_tier: 'system',
            system_slug: 'mail',
          } as T
        }
        if (apiPath === '/api/v1/miniapps/grants/get') {
          const key = `${String(body.installation_id)}:${String(body.extension_id)}`
          const found = cloudGrantTable.get(key)
          if (!found) throw Object.assign(new Error('not found'), { upstreamStatus: 404 })
          return found as T
        }
        if (apiPath === '/api/v1/miniapps/grants/upsert-conditional') {
          upsertCalls += 1
          const key = `${String(body.installation_id)}:${String(body.extension_id)}`
          const existing = cloudGrantTable.get(key)
          const expectedRev = Number(body.expected_grant_revision)
          if (expectedRev === -1 && existing) {
            throw Object.assign(new Error('grant_conflict'), { upstreamStatus: 409, code: 'grant_conflict' })
          }
          if (expectedRev >= 0 && (!existing || existing.grant_revision !== expectedRev)) {
            throw Object.assign(new Error('grant_conflict'), { upstreamStatus: 409, code: 'grant_conflict' })
          }
          const nextRev = (existing?.grant_revision ?? 0) + 1
          const record = {
            extension_id: String(body.extension_id),
            version: String(body.version),
            web_sha256: String(body.web_sha256),
            grants: (body.grants as Array<{ scope: string; range: string }>),
            grant_revision: nextRev,
          }
          cloudGrantTable.set(key, record)
          return { ok: true, grant_revision: nextRev } as T
        }
        throw new Error(`unexpected path: ${apiPath}`)
      },
      runtimeInvoke: async (body: Record<string, unknown>) => {
        runtimeInvokeCalls += 1
        const key = `${String(body.installation_id)}:${String(body.extension_id)}`
        const grant = cloudGrantTable.get(key)
        if (
          !grant ||
          grant.version !== String(body.version) ||
          grant.web_sha256 !== String(body.web_sha256) ||
          !grant.grants.some((g) => g.scope === 'system:mail' && g.range === 'all')
        ) {
          return { ok: false, code: 'permission_denied', message: 'Runtime invoke failed (HTTP 403)' }
        }
        if (failBusiness403) {
          return { ok: false, code: 'permission_denied', message: '无该团队邮箱管理权限' }
        }
        return { ok: true, result: { ok: true, data: { items: [] } } }
      },
    })
    runtimes.push(strictRuntime)

    const cloudMailSession = await strictRuntime.openCloud({
      systemSlug: 'mail',
      launchParams: { route: 'home' },
    })
    expect(cloudMailSession.trustTier).toBe('system')
    expect(cloudMailSession.systemSlug).toBe('mail')
    expect(cloudMailSession.grantsConfirmed).toBe(true)
    expect(upsertCalls).toBe(1)
    expect(await strictRuntime.verifyActiveSystemSession(cloudMailSession.sessionId, 'mail')).toBe(true)

    // First query succeeds immediately because openCloud persisted the cloud grant record
    const cloudQ = await strictRuntime.handleBridgeCall({
      sessionId: cloudMailSession.sessionId,
      envelope: {
        v: 1, type: 'request', id: 'm-cloud-1', method: 'mp.data.mail.query',
        params: { action: 'mail/list', payload: { page: 1 } },
      },
    })
    expect((cloudQ.reply as { result: { ok: boolean } }).result.ok).toBe(true)
    expect(runtimeInvokeCalls).toBe(1)

    // Simulate cloud grant table wipe while local cache still holds confirmed grants ->
    // TWO concurrent startup queries (`identity/overview` + `mail/list`) MUST BOTH self-heal
    // cleanly with a single cloud grant upsert!
    cloudGrantTable.clear()
    const [selfHealedList, selfHealedIdentity] = await Promise.all([
      strictRuntime.handleBridgeCall({
        sessionId: cloudMailSession.sessionId,
        envelope: {
          v: 1, type: 'request', id: 'm-cloud-heal-1', method: 'mp.data.mail.query',
          params: { action: 'mail/list', payload: { page: 1 } },
        },
      }),
      strictRuntime.handleBridgeCall({
        sessionId: cloudMailSession.sessionId,
        envelope: {
          v: 1, type: 'request', id: 'm-cloud-heal-2', method: 'mp.data.mail.query',
          params: { action: 'identity/overview', payload: {} },
        },
      }),
    ])
    expect((selfHealedList.reply as { result: { ok: boolean } }).result.ok).toBe(true)
    expect((selfHealedIdentity.reply as { result: { ok: boolean } }).result.ok).toBe(true)
    expect(upsertCalls).toBe(2) // only 1 extra upsert shared by both concurrent callers
    expect(runtimeInvokeCalls).toBe(5) // 1 initial + 2 denied + 2 retried after shared self-heal

    // Genuine business 403 while cloud grant IS valid must NOT rewrite grants, retry, or churn local revision/disk
    failBusiness403 = true
    const sessionBeforeBiz403 = strictRuntime.getLatestSession()
    const grantRevisionBeforeBiz403 = sessionBeforeBiz403?.grantRevision
    const persistedPath = path.join(tmpDir, 'strict-cache', 'grants-v1.json')
    const persistedBeforeBiz403 = readFileSync(persistedPath, 'utf8')
    const businessDeniedQ = await strictRuntime.handleBridgeCall({
      sessionId: cloudMailSession.sessionId,
      envelope: {
        v: 1, type: 'request', id: 'm-cloud-biz403', method: 'mp.data.mail.query',
        params: { action: 'team/settings', payload: { team_id: 99 } },
      },
    })
    expect((businessDeniedQ.reply as { result: { ok: boolean; error: { message: string } } }).result.ok).toBe(false)
    expect((businessDeniedQ.reply as { result: { error: { message: string } } }).result.error.message).toBe('无该团队邮箱管理权限')
    expect(upsertCalls).toBe(2)
    expect(runtimeInvokeCalls).toBe(6)
    expect(strictRuntime.getLatestSession()?.grantRevision).toBe(grantRevisionBeforeBiz403)
    expect(strictRuntime.getLatestSession()?.grantedPermissions).toEqual(sessionBeforeBiz403?.grantedPermissions)
    expect(readFileSync(persistedPath, 'utf8')).toBe(persistedBeforeBiz403)

    // F2 regression: drifted range (non-'all' on all-only system:mail) MUST be normalized and healed to 'all'
    failBusiness403 = false
    const mailGrantKey = `dsh-preview-11-${mailExtId}:${mailExtId}`
    const existingMailGrant = cloudGrantTable.get(mailGrantKey)!
    cloudGrantTable.set(mailGrantKey, {
      ...existingMailGrant,
      grants: [{ scope: 'system:mail', range: 'created_by_app' }],
    })
    const rangeHealedQ = await strictRuntime.handleBridgeCall({
      sessionId: cloudMailSession.sessionId,
      envelope: {
        v: 1, type: 'request', id: 'm-cloud-range-heal', method: 'mp.data.mail.query',
        params: { action: 'mail/list', payload: { page: 1 } },
      },
    })
    expect((rangeHealedQ.reply as { result: { ok: boolean } }).result.ok).toBe(true)
    expect(upsertCalls).toBe(3)
    expect(cloudGrantTable.get(mailGrantKey)?.grants).toEqual([{ scope: 'system:mail', range: 'all' }])

    // F1 regression: when cloud grant already upgraded to a newer version (1.1.0), an older active session (1.0.0)
    // MUST NOT downgrade cloud grant back to 1.0.0 or retry on 403!
    const upgradedRev = (cloudGrantTable.get(mailGrantKey)?.grant_revision ?? 0) + 1
    cloudGrantTable.set(mailGrantKey, {
      extension_id: mailExtId,
      version: '1.1.0',
      web_sha256: 'f'.repeat(64),
      grants: [{ scope: 'system:mail', range: 'all' }],
      grant_revision: upgradedRev,
    })
    const staleVersionDeniedQ = await strictRuntime.handleBridgeCall({
      sessionId: cloudMailSession.sessionId,
      envelope: {
        v: 1, type: 'request', id: 'm-cloud-stale-ver', method: 'mp.data.mail.query',
        params: { action: 'mail/list', payload: { page: 1 } },
      },
    })
    expect((staleVersionDeniedQ.reply as { result: { ok: boolean } }).result.ok).toBe(false)
    expect(upsertCalls).toBe(3) // MUST NOT overwrite newer 1.1.0 grant
    expect(cloudGrantTable.get(mailGrantKey)?.version).toBe('1.1.0')
    expect(cloudGrantTable.get(mailGrantKey)?.grant_revision).toBe(upgradedRev)

    // Fail-closed & CAS 409 retry, revoked, grants/get 500, newer-version guard, and contacts openCloud coverage:
    let casConflictInjected = false
    let failUpsert500 = true
    let failGrantsGet500 = false
    let simulateRevoked = false
    let retryUpsertAttempts = 0
    const casGrantTable = new Map<string, {
      extension_id: string
      version: string
      web_sha256: string
      grants: Array<{ scope: string; range: string }>
      grant_revision: number
      revoked?: boolean
    }>()

    const casRuntime = new ArkmeDesktopMiniAppRuntime({
      environment: 'test',
      webPort: 18080,
      cacheDirectory: path.join(tmpDir, 'cas-cache'),
      persistGrantsToDisk: true,
      currentUserId: async () => 11,
      trustedSigningKeys: {
        'test-sys-ed25519-unit': sysPubPem,
        'test-ed25519-unit': commPubPem,
      },
      fetchImpl: (async (url: string | URL) => {
        const u = String(url)
        return new Response(new Uint8Array(u.includes('contacts') ? contactsZip : mailZip), { status: 200 })
      }) as unknown as typeof fetch,
      extensionPost: async <T>(apiPath: string, body: Record<string, unknown>) => {
        if (apiPath === '/api/v1/extensions/resolve-install') {
          if (body.system_slug === 'contacts') {
            return {
              extension_id: contactsExtId,
              version: '1.0.0',
              artifact_kind: 'arkme-miniapp',
              artifact_url: 'https://oss.example.com/contacts.zip',
              artifact_sha256: sha256Hex(contactsZip),
              manifest_sha256: sha256Hex(contactsManifestBuf),
              published_at: 1735000000000,
              signing_key_id: 'test-sys-ed25519-unit',
              signature: contactsSig,
              trust_tier: 'system',
              system_slug: 'contacts',
            } as T
          }
          return {
            extension_id: mailExtId,
            version: '1.0.0',
            artifact_kind: 'arkme-miniapp',
            artifact_url: 'https://oss.example.com/mail.zip',
            artifact_sha256: sha256Hex(mailZip),
            manifest_sha256: sha256Hex(mailManifestBuf),
            published_at: 1735000000000,
            signing_key_id: 'test-sys-ed25519-unit',
            signature: mailSig,
            trust_tier: 'system',
            system_slug: 'mail',
          } as T
        }
        if (apiPath === '/api/v1/miniapps/grants/get') {
          if (failGrantsGet500) {
            throw Object.assign(new Error('grants get 500'), { upstreamStatus: 500 })
          }
          if (simulateRevoked) {
            return { extension_id: String(body.extension_id), grant_revision: 5, revoked: true, grants: [] } as T
          }
          const key = `${String(body.installation_id)}:${String(body.extension_id)}`
          const found = casGrantTable.get(key)
          if (!found) throw Object.assign(new Error('not found'), { upstreamStatus: 404 })
          return found as T
        }
        if (apiPath === '/api/v1/miniapps/grants/upsert-conditional') {
          retryUpsertAttempts += 1
          if (failUpsert500) {
            throw Object.assign(new Error('upstream 500'), { upstreamStatus: 500 })
          }
          const key = `${String(body.installation_id)}:${String(body.extension_id)}`
          if (!casConflictInjected && body.extension_id === mailExtId) {
            casConflictInjected = true
            // Simulate concurrent writer creating an older-version grant right before our CAS write
            casGrantTable.set(key, {
              extension_id: mailExtId,
              version: '0.9.0',
              web_sha256: '0'.repeat(64),
              grants: [{ scope: 'system:mail', range: 'all' }],
              grant_revision: 1,
            })
            throw Object.assign(new Error('grant_conflict'), { upstreamStatus: 409, code: 'grant_conflict' })
          }
          const existing = casGrantTable.get(key)
          expect(body.expected_grant_revision).toBe(existing?.grant_revision ?? -1)
          const nextRev = (existing?.grant_revision ?? 0) + 1
          casGrantTable.set(key, {
            extension_id: String(body.extension_id),
            version: String(body.version),
            web_sha256: String(body.web_sha256),
            grants: body.grants as Array<{ scope: string; range: string }>,
            grant_revision: nextRev,
          })
          return { ok: true, grant_revision: nextRev } as T
        }
        throw new Error(`unexpected path: ${apiPath}`)
      },
      runtimeInvoke: async (body: Record<string, unknown>) => {
        const key = `${String(body.installation_id)}:${String(body.extension_id)}`
        const grant = casGrantTable.get(key)
        if (!grant || grant.version !== String(body.version) || grant.web_sha256 !== String(body.web_sha256)) {
          return { ok: false, code: 'permission_denied', message: 'Runtime invoke failed (HTTP 403)' }
        }
        return { ok: true, result: { ok: true } }
      },
    })
    runtimes.push(casRuntime)

    // grants/get 500 and cloud revoked MUST fail closed on openCloud
    failGrantsGet500 = true
    await expect(casRuntime.openCloud({ systemSlug: 'mail' })).rejects.toThrow(/无法读取云端系统组件权限状态/)
    failGrantsGet500 = false
    simulateRevoked = true
    await expect(casRuntime.openCloud({ systemSlug: 'mail' })).rejects.toThrow(/已被撤销/)
    simulateRevoked = false

    // Newer cloud grant (1.1.0) MUST fail closed on older openCloud (1.0.0) without overwriting cloud
    const casMailKey = `dsh-preview-11-${mailExtId}:${mailExtId}`
    casGrantTable.set(casMailKey, {
      extension_id: mailExtId,
      version: '1.1.0',
      web_sha256: 'e'.repeat(64),
      grants: [{ scope: 'system:mail', range: 'all' }],
      grant_revision: 9,
    })
    await expect(casRuntime.openCloud({ systemSlug: 'mail' })).rejects.toThrow(/新版本/)
    expect(retryUpsertAttempts).toBe(0)
    expect(casGrantTable.get(casMailKey)?.grant_revision).toBe(9)
    casGrantTable.delete(casMailKey)

    // 500 on upsert-conditional MUST fail closed (never return a broken 403 session)
    await expect(casRuntime.openCloud({ systemSlug: 'mail' })).rejects.toThrow(/upstream 500/)
    // 409 grant_conflict on attempt 0 MUST re-fetch latest revision and succeed on attempt 1
    failUpsert500 = false
    const casSession = await casRuntime.openCloud({ systemSlug: 'mail' })
    expect(casSession.grantsConfirmed).toBe(true)
    expect(retryUpsertAttempts).toBe(3) // 1 failed 500 + 1 failed 409 + 1 succeeded CAS retry

    // Runtime resync error (grants/get 500) swallows cleanly and returns original 403 without retry
    casGrantTable.delete(casMailKey)
    failGrantsGet500 = true
    const failedHealQ = await casRuntime.handleBridgeCall({
      sessionId: casSession.sessionId,
      envelope: {
        v: 1, type: 'request', id: 'm-heal-err', method: 'mp.data.mail.query',
        params: { action: 'mail/list', payload: { page: 1 } },
      },
    })
    expect((failedHealQ.reply as { result: { ok: boolean; error: { message: string } } }).result.ok).toBe(false)
    expect((failedHealQ.reply as { result: { error: { message: string } } }).result.error.message).toContain('HTTP 403')
    failGrantsGet500 = false

    // Contacts openCloud path also syncs cloud installation grant and authorizes queryContacts
    const cloudContactsSession = await casRuntime.openCloud({ systemSlug: 'contacts' })
    expect(cloudContactsSession.grantsConfirmed).toBe(true)
    const contactsQ = await casRuntime.handleBridgeCall({
      sessionId: cloudContactsSession.sessionId,
      envelope: {
        v: 1, type: 'request', id: 'c-cloud-1', method: 'mp.data.contacts.query',
        params: { action: 'directory/overview', payload: {} },
      },
    })
    expect((contactsQ.reply as { result: { ok: boolean } }).result.ok).toBe(true)
  })

  it('installs window.mp under opaque sandboxed http origin while blocking about:/data:/blob: subframes, and enforces schema_version=1', () => {
    const script = buildDesktopBridgeScript('sid-1', { route: 'detail', mail_uid: 'mail_01' }, undefined, { isSystemApp: true })
    expect(script).not.toContain("window.origin === 'null'")
    expect(script).toContain("proto === 'about:'")
    expect(script).toContain('mp.data.mail.query')
    expect(script).toContain('mp.data.mail.mutate')

    // Execute script under simulated sandbox="allow-scripts allow-forms allow-modals" (origin === 'null', protocol === 'http:')
    const makeFakeWindow = (protocol: string, origin: string) => ({
      origin,
      location: { protocol, href: `${protocol}//127.0.0.1:18080/index.html` },
      parent: null as unknown,
      addEventListener: () => undefined,
      removeEventListener: () => undefined,
      setTimeout,
      clearTimeout,
    })
    const httpSandboxWin = makeFakeWindow('http:', 'null')
    new Function('window', 'document', 'navigator', script)(
      httpSandboxWin,
      { documentElement: { setAttribute: () => undefined, style: { setProperty: () => undefined } }, addEventListener: () => undefined, readyState: 'loading' },
      { userAgent: 'vitest', language: 'zh-CN', onLine: true },
    )
    expect((httpSandboxWin as { mp?: { data?: { mail?: { query?: unknown; mutate?: unknown } } } }).mp?.data?.mail?.query).toBeTypeOf('function')
    expect((httpSandboxWin as { mp?: { data?: { mail?: { query?: unknown; mutate?: unknown } } } }).mp?.data?.mail?.mutate).toBeTypeOf('function')

    // Nested <iframe sandbox="" srcdoc="..."> has protocol === 'about:': window.mp MUST NOT install
    const srcdocWin = makeFakeWindow('about:', 'null')
    new Function('window', 'document', 'navigator', script)(
      srcdocWin,
      { documentElement: { setAttribute: () => undefined, style: { setProperty: () => undefined } }, addEventListener: () => undefined, readyState: 'loading' },
      { userAgent: 'vitest', language: 'zh-CN', onLine: true },
    )
    expect((srcdocWin as { mp?: unknown }).mp).toBeUndefined()

    const parsed = parseArkmeMailCardMetadata({
      template_extra: {
        mail_card: {
          schema_version: 1,
          mail_uid: 'mail_0195',
          direction: 'inbound',
          from_email: 'zhangsan@gmail.com',
          from_name: '张三',
          primary_to_email: 'tison@arkme.cn',
          cc_count: 2,
          attachment_count: 1,
          first_attachment_name: '合作协议_v3.pdf',
          trust_tier: 'unverified_spoof_warning',
          has_unverified_warning: true,
          delivery_status: 'delivered',
        },
      },
    })
    expect(parsed).toMatchObject({
      mailUid: 'mail_0195',
      fromEmail: 'zhangsan@gmail.com',
      ccCount: 2,
      attachmentCount: 1,
      hasUnverifiedWarning: true,
    })
    expect(parseArkmeMailCardMetadata({
      template_extra: { mail_card: { schema_version: 2, mail_uid: 'mail_02' } },
    })).toBeUndefined()
    expect(parseArkmeMailCardMetadata({
      template_extra: { mail_card: { schema_version: 1.5, mail_uid: 'mail_03' } },
    })).toBeUndefined()
    expect(parseArkmeMailCardMetadata({
      template_extra: { mail_card: { mail_uid: 'mail_04' } },
    })).toBeUndefined()
    expect(parseArkmeMailCardMetadata({
      template_extra: { mail_card: { schema_version: 1 } },
    })).toBeUndefined()
    expect(parseArkmeMailCardMetadata({
      template_extra: { mail_card: { schema_version: 1, mail_uid: 'mail_warn', trust_tier: 'UNVERIFIED_SPOOF_WARNING' } },
    })).toMatchObject({ mailUid: 'mail_warn', trustTier: 'unverified_spoof_warning', hasUnverifiedWarning: true })
  })

  it('authorizes active mail system session on resolve-contacts-target (forwarding botId) and rejects non-system sessions', async () => {
    const resolveTarget = vi.fn(async () => ({
      kind: 'bot' as const,
      bot: { botId: 42, name: '邮件助手' },
    }))
    const fakeService = {
      resolveContactsMiniAppTarget: resolveTarget,
    } as unknown as ArkmeService
    const fakeRuntime = {
      verifyActiveSystemSession: vi.fn(async (sessionId: string, slug: string) => sessionId === 'mail-sid-ok' && slug === 'mail'),
    }
    const server = createServer(
      createArkmeHostApi(fakeService, {
        miniAppDesktopRuntime: fakeRuntime as unknown as Parameters<typeof createArkmeHostApi>[1]['miniAppDesktopRuntime'],
        expectedPort: 0,
      }),
    )
    server.listen(0, '127.0.0.1')
    await once(server, 'listening')
    const port = (server.address() as { port: number }).port
    const postApi = async (operation: string, params: Record<string, unknown>) => {
      const resp = await fetch(`http://127.0.0.1:${port}/arkme-self/api`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ operation, params }),
      })
      const json = (await resp.json()) as { ok: boolean; value?: Record<string, unknown>; error?: { code: string } }
      return { status: resp.status, json }
    }
    try {
      const denied = await postApi('miniapps.desktop.resolve-contacts-target', {
        sessionId: 'community-sid',
        targetKind: 'bot',
        botId: 42,
      })
      expect(denied.status).toBe(403)
      expect(denied.json.error?.code).toBe('miniapp-system-session-required')
      expect(resolveTarget).not.toHaveBeenCalled()

      const allowed = await postApi('miniapps.desktop.resolve-contacts-target', {
        sessionId: 'mail-sid-ok',
        targetKind: 'bot',
        botId: 42,
        displayName: '邮件助手',
      })
      expect(allowed.status).toBe(200)
      expect(allowed.json.ok).toBe(true)
      expect(allowed.json.value).toMatchObject({ kind: 'bot', bot: { botId: 42 } })
      expect(resolveTarget).toHaveBeenCalledWith(
        { targetKind: 'bot', botId: '42', displayName: '邮件助手' },
        expect.anything(),
      )
    } finally {
      server.close()
    }
  })
})
