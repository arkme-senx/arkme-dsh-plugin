import { generateKeyPairSync, sign as signData, createHash } from 'node:crypto'
import { once } from 'node:events'
import { mkdtempSync, rmSync } from 'node:fs'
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

    // Unified Desktop MiniApp window path (`openCloud({ systemSlug: 'mail' })`) auto-grants system:mail and passes bridge gates
    const cloudMailSession = await runtime.openCloud({
      systemSlug: 'mail',
      launchParams: { route: 'home' },
    })
    expect(cloudMailSession.trustTier).toBe('system')
    expect(cloudMailSession.systemSlug).toBe('mail')
    expect(cloudMailSession.grantsConfirmed).toBe(true)
    expect(await runtime.verifyActiveSystemSession(cloudMailSession.sessionId, 'mail')).toBe(true)
    const cloudQ = await runtime.handleBridgeCall({
      sessionId: cloudMailSession.sessionId,
      envelope: {
        v: 1, type: 'request', id: 'm-cloud-1', method: 'mp.data.mail.query',
        params: { action: 'contacts/suggest', payload: { query: 'zhang', limit: 5 } },
      },
    })
    expect((cloudQ.reply as { result: { ok: boolean } }).result.ok).toBe(true)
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
