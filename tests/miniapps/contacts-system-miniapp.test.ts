import { generateKeyPairSync, sign as signData, createHash } from 'node:crypto'
import { mkdtempSync, rmSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { deflateRawSync } from 'node:zlib'
import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  ArkmeDesktopMiniAppRuntime,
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

describe('Desktop System Contacts MiniApp host runtime', () => {
  const tmpDirs: string[] = []
  const runtimes: ArkmeDesktopMiniAppRuntime[] = []

  afterEach(async () => {
    while (runtimes.length > 0) {
      await runtimes.pop()!.close()
    }
    while (tmpDirs.length > 0) {
      rmSync(tmpDirs.pop()!, { recursive: true, force: true })
    }
  })

  it('validates system:contacts strictly on allowSystemScopes and isolates trust_tier signing rings', () => {
    expect(extractMiniAppScopesFromCode(`await window.mp.data.contacts.query({ action: 'directory/overview' })`)).toContain('system:contacts')

    const sysManifest = {
      format: 'arkme-miniapp',
      format_version: 2,
      name: '联系人',
      version: '1.0.0',
      min_bridge_version: '2.0.0',
      description: '官方系统联系人小程序',
      entry: 'index.html',
      icon: 'icon.png',
      allowed_external_urls: [],
      permissions: [
        { scope: 'system:contacts', required: true, default_range: 'all', reason: '管理本人联系人与团队目录' },
      ],
    }
    // Community validator rejects system:contacts by default; system validator accepts it
    expect(validateMiniAppManifest(sysManifest).errors.some(e => e.code === 'manifest_permission_scope')).toBe(true)
    expect(validateMiniAppManifest(sysManifest, { allowSystemScopes: true }).errors).toHaveLength(0)

    const sysKp = generateKeyPairSync('ed25519')
    const sysPubPem = sysKp.publicKey.export({ format: 'pem', type: 'spki' }).toString()
    const commKp = generateKeyPairSync('ed25519')
    const commPubPem = commKp.publicKey.export({ format: 'pem', type: 'spki' }).toString()
    const rings = resolveMiniAppTrustedSigningRings('test', {
      'test-sys-ed25519-custom': sysPubPem,
      'test-ed25519-custom': commPubPem,
    })
    expect(rings.systemKeys.has('test-sys-ed25519-custom')).toBe(true)
    expect(rings.publicKeys.has('test-sys-ed25519-custom')).toBe(false)

    const payload = {
      format_version: 4,
      artifact_kind: 'arkme-miniapp',
      extension_id: 'mp-0123456789abcdef0123456789abcdef',
      version: '1.0.0',
      execution_model: 'arkme-miniapp-webview',
      artifact_sha256: 'a'.repeat(64),
      manifest_sha256: 'b'.repeat(64),
      published_at: 1735000000000,
      signing_key_id: 'test-sys-ed25519-custom',
      trust_tier: 'system',
      system_slug: 'contacts',
    }
    const sig = signData(null, Buffer.from(JSON.stringify(payload), 'utf8'), sysKp.privateKey).toString('base64')

    // Valid system signature passes
    expect(() => verifyMiniAppResolutionSignature({ ...payload, signature: sig }, rings.publicKeys, rings)).not.toThrow()
    // System resolution without system_slug fails
    expect(() => verifyMiniAppResolutionSignature({ ...payload, system_slug: '', signature: sig }, rings.publicKeys, rings)).toThrow(/system_slug/)
    // Community resolution CANNOT use system key
    expect(() => verifyMiniAppResolutionSignature({
      ...payload,
      trust_tier: 'community',
      system_slug: '',
      signature: sig,
    }, rings.publicKeys, rings)).toThrow(/不信任/)

    // A community-signed envelope (signed without trust_tier/system_slug) CANNOT be replayed as trust_tier="system"
    const commPayload = {
      format_version: 4,
      artifact_kind: 'arkme-miniapp',
      extension_id: 'mp-0123456789abcdef0123456789abcdef',
      version: '1.0.0',
      execution_model: 'arkme-miniapp-webview',
      artifact_sha256: 'a'.repeat(64),
      manifest_sha256: 'b'.repeat(64),
      published_at: 1735000000000,
      signing_key_id: 'test-ed25519-custom',
    }
    const commSig = signData(null, Buffer.from(JSON.stringify(commPayload), 'utf8'), commKp.privateKey).toString('base64')
    expect(() => verifyMiniAppResolutionSignature({
      ...commPayload,
      trust_tier: 'system',
      system_slug: 'contacts',
      signature: commSig,
    }, rings.publicKeys, rings)).toThrow(/Ed25519/)
  })

  it('enforces system contacts bridge isolation, preserves latestSession, rolls back grant failures, and destroys sessions cleanly', async () => {
    const tmpDir = mkdtempSync(path.join(os.tmpdir(), 'dsh-sys-contacts-'))
    tmpDirs.push(tmpDir)

    const sysKp = generateKeyPairSync('ed25519')
    const sysPubPem = sysKp.publicKey.export({ format: 'pem', type: 'spki' }).toString()
    const commKp = generateKeyPairSync('ed25519')
    const commPubPem = commKp.publicKey.export({ format: 'pem', type: 'spki' }).toString()

    const sysManifestBuf = Buffer.from(JSON.stringify({
      format: 'arkme-miniapp',
      format_version: 2,
      name: '联系人',
      version: '1.0.0',
      min_bridge_version: '2.0.0',
      description: '官方联系人系统小程序',
      entry: 'index.html',
      icon: 'icon.png',
      display: { layout: 'responsive', ui_kit: 'arkme-v1' },
      permissions: [
        { scope: 'system:contacts', required: true, default_range: 'all', reason: '管理联系人与团队目录' },
      ],
      allowed_external_urls: [],
    }), 'utf8')
    const sysZip = makeZip([
      { name: 'manifest.json', data: sysManifestBuf },
      { name: 'index.html', data: Buffer.from('<!doctype html><html><body>contacts</body></html>', 'utf8') },
    ])
    const sysExtId = 'mp-11111111111111111111111111111111'
    const sysCanonical = JSON.stringify({
      format_version: 4,
      artifact_kind: 'arkme-miniapp',
      extension_id: sysExtId,
      version: '1.0.0',
      execution_model: 'arkme-miniapp-webview',
      artifact_sha256: sha256Hex(sysZip),
      manifest_sha256: sha256Hex(sysManifestBuf),
      published_at: 1735000000000,
      signing_key_id: 'test-sys-ed25519-unit',
      trust_tier: 'system',
      system_slug: 'contacts',
    })
    const sysSig = signData(null, Buffer.from(sysCanonical, 'utf8'), sysKp.privateKey).toString('base64')

    const commManifestBuf = Buffer.from(JSON.stringify({
      format: 'arkme-miniapp',
      format_version: 2,
      name: '普通社区小程序',
      version: '1.0.0',
      min_bridge_version: '1.0.0',
      description: '社区测试包',
      entry: 'index.html',
      icon: 'icon.png',
      permissions: [
        { scope: 'storage:private', required: true, default_range: 'created_by_app', reason: '保存本地配置' },
      ],
      allowed_external_urls: [],
    }), 'utf8')
    const commZip = makeZip([
      { name: 'manifest.json', data: commManifestBuf },
      { name: 'index.html', data: Buffer.from('<!doctype html><html><body>community</body></html>', 'utf8') },
    ])
    const commExtId = 'mp-22222222222222222222222222222222'
    const commCanonical = JSON.stringify({
      format_version: 4,
      artifact_kind: 'arkme-miniapp',
      extension_id: commExtId,
      version: '1.0.0',
      execution_model: 'arkme-miniapp-webview',
      artifact_sha256: sha256Hex(commZip),
      manifest_sha256: sha256Hex(commManifestBuf),
      published_at: 1735000000000,
      signing_key_id: 'test-ed25519-unit',
    })
    const commSig = signData(null, Buffer.from(commCanonical, 'utf8'), commKp.privateKey).toString('base64')

    let activeUid = 11
    let failNextGrantUpsert = false
    const grantsUpserted: unknown[] = []
    const runtimeInvoke = vi.fn(async (body: Record<string, unknown>) => {
      if (body.operation_id === 'queryContacts') {
        return {
          ok: true as const,
          result: {
            contacts: [
              { user_id: 22, display_name: '周鹏', avatar_url: 'https://cdn.example.com/u22.png' },
            ],
          },
        }
      }
      return { ok: true as const, result: { ok: true, invalidated_scopes: ['contacts'] } }
    })

    const runtime = new ArkmeDesktopMiniAppRuntime({
      environment: 'test',
      webPort: 18080,
      cacheDirectory: tmpDir,
      currentUserId: async () => activeUid,
      trustedSigningKeys: {
        'test-sys-ed25519-unit': sysPubPem,
        'test-ed25519-unit': commPubPem,
      },
      fetchImpl: (async (url: string) => {
        const buf = String(url).includes('community') ? commZip : sysZip
        return new Response(new Uint8Array(buf), { status: 200 })
      }) as unknown as typeof fetch,
      fetchAvatar: async () => ({
        data: Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00, 0x00, 0x0d]),
        mimeType: 'image/png',
      }),
      extensionPost: async <T>(apiPath: string, body: Record<string, unknown>) => {
        if (apiPath === '/api/v1/extensions/resolve-install') {
          if (body.system_slug === 'contacts') {
            return {
              extension_id: sysExtId,
              version: '1.0.0',
              artifact_kind: 'arkme-miniapp',
              artifact_url: 'https://oss.example.com/contacts.zip',
              artifact_sha256: sha256Hex(sysZip),
              manifest_sha256: sha256Hex(sysManifestBuf),
              published_at: 1735000000000,
              signing_key_id: 'test-sys-ed25519-unit',
              signature: sysSig,
              trust_tier: 'system',
              system_slug: 'contacts',
            } as T
          }
          return {
            extension_id: commExtId,
            version: '1.0.0',
            artifact_kind: 'arkme-miniapp',
            artifact_url: 'https://oss.example.com/community.zip',
            artifact_sha256: sha256Hex(commZip),
            manifest_sha256: sha256Hex(commManifestBuf),
            published_at: 1735000000000,
            signing_key_id: 'test-ed25519-unit',
            signature: commSig,
          } as T
        }
        if (apiPath === '/api/v1/miniapps/grants/get') {
          throw Object.assign(new Error('not found'), { upstreamStatus: 404 })
        }
        if (apiPath === '/api/v1/miniapps/grants/upsert-conditional') {
          if (failNextGrantUpsert) {
            throw new Error('simulated grant upsert failure')
          }
          grantsUpserted.push(body)
          return { ok: true, grant_revision: grantsUpserted.length } as T
        }
        throw new Error(`unexpected path: ${apiPath}`)
      },
      runtimeInvoke,
    })
    runtimes.push(runtime)

    // 1. Open a normal community preview first -> becomes latestSession
    const commSession = await runtime.openCloud({ extensionId: commExtId })
    expect(runtime.getLatestSession()?.sessionId).toBe(commSession.sessionId)

    // 2. Community session calling BOTH mp.data.contacts.query and mutate MUST be denied with 0 runtimeInvoke calls
    for (const method of ['mp.data.contacts.query', 'mp.data.contacts.mutate']) {
      const denied = await runtime.handleBridgeCall({
        sessionId: commSession.sessionId,
        envelope: {
          v: 1,
          type: 'request',
          id: `comm-${method}`,
          method,
          params: { action: 'directory/overview' },
        },
      })
      const reply = (denied.reply as { result: { ok: boolean; error: { code: string } } }).result
      expect(reply.ok).toBe(false)
      expect(reply.error.code).toBe('permission_denied')
    }
    expect(runtimeInvoke).not.toHaveBeenCalled()

    // 3. F9: If silent grant upsert fails, openCloudSystem MUST roll back and not leave a dangling session
    failNextGrantUpsert = true
    await expect(runtime.openCloudSystem({ systemSlug: 'contacts' })).rejects.toThrow(/simulated grant upsert failure/)
    failNextGrantUpsert = false

    // 4. Open verified system contacts session -> does NOT overwrite latestSession (F6)
    const session = await runtime.openCloudSystem({ systemSlug: 'contacts' })
    expect(session.trustTier).toBe('system')
    expect(session.systemSlug).toBe('contacts')
    expect(session.grantsConfirmed).toBe(true)
    expect(runtime.getLatestSession()?.sessionId).toBe(commSession.sessionId)
    expect(await runtime.verifyActiveSystemSession(session.sessionId, 'contacts')).toBe(true)
    expect(grantsUpserted).toHaveLength(1)

    // 5. Verified system contacts session succeeds on BOTH queryContacts & mutateContacts and proxies avatars
    const qRes = await runtime.handleBridgeCall({
      sessionId: session.sessionId,
      envelope: {
        v: 1,
        type: 'request',
        id: 'req-q',
        method: 'mp.data.contacts.query',
        params: { action: 'directory/overview', payload: { page_size: 50 } },
      },
    })
    expect(runtimeInvoke).toHaveBeenCalledWith(expect.objectContaining({
      operation_id: 'queryContacts',
      input: { action: 'directory/overview', payload: { page_size: 50 } },
    }), expect.any(AbortSignal))
    const replyData = (qRes.reply as { result: { ok: boolean; data: { contacts: Array<{ avatar_url: string }> } } }).result
    expect(replyData.ok).toBe(true)
    expect(replyData.data.contacts[0]!.avatar_url).toMatch(/^http:\/\/127\.0\.0\.1:\d+\/miniapp-preview\/.+\/_media\/avatar_/)

    const mRes = await runtime.handleBridgeCall({
      sessionId: session.sessionId,
      envelope: {
        v: 1,
        type: 'request',
        id: 'req-m',
        method: 'mp.data.contacts.mutate',
        params: { action: 'contact/remark/update', payload: { user_id: 22, remark: '老周' } },
      },
    })
    expect(runtimeInvoke).toHaveBeenCalledWith(expect.objectContaining({
      operation_id: 'mutateContacts',
    }), expect.any(AbortSignal))
    expect((mRes.reply as { result: { ok: boolean } }).result.ok).toBe(true)

    // 6. F3: Account switch invalidates verifyActiveSystemSession; destroySession permanently deletes session
    activeUid = 99
    expect(await runtime.verifyActiveSystemSession(session.sessionId, 'contacts')).toBe(false)
    activeUid = 11
    expect(await runtime.verifyActiveSystemSession(session.sessionId, 'contacts')).toBe(true)

    expect(runtime.destroySession(session.sessionId)).toEqual({ destroyed: true })
    expect(runtime.hasSession(session.sessionId)).toBe(false)
    expect(await runtime.verifyActiveSystemSession(session.sessionId, 'contacts')).toBe(false)
  })
})
