import { afterEach, describe, expect, it, vi } from 'vitest'
import { createHash } from 'node:crypto'
import { EventEmitter } from 'node:events'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import type http from 'node:http'
import type https from 'node:https'
import type { LookupFunction } from 'node:net'
import os from 'node:os'
import path from 'node:path'
import { ArkmeDesktopMiniAppRuntime } from '../../src/miniapps/index.js'

const VALID_PNG = (() => {
  const buf = Buffer.alloc(33)
  Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]).copy(buf, 0)
  buf.writeUInt32BE(13, 8)
  buf.write('IHDR', 12, 'ascii')
  buf.writeUInt32BE(128, 16)
  buf.writeUInt32BE(128, 20)
  buf[24] = 8
  buf[25] = 6
  return buf
})()

const VALID_JPEG = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46, 0x49, 0x46, 0x00, 0x01])
const VALID_GIF = Buffer.from('GIF89a\x01\x00\x01\x00\x80\x00\x00\x00\x00\x00\xff\xff\xff!\xf9\x04\x01\x00\x00\x00\x00,\x00\x00\x00\x00\x01\x00\x01\x00\x00\x02\x02D\x01\x00;', 'binary')
const VALID_WEBP = Buffer.from([
  0x52, 0x49, 0x46, 0x46, 0x14, 0x00, 0x00, 0x00,
  0x57, 0x45, 0x42, 0x50, 0x56, 0x50, 0x38, 0x20,
])
const SVG_BYTES = Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script></svg>', 'utf8')

const TEST_EXT_ID = 'mp-1234567890abcdef1234567890abcdef'

function expectedUserAsset(sessionBase: string, userId: number, rawUrl: string): string {
  const hash12 = createHash('sha256').update(rawUrl, 'utf8').digest('hex').slice(0, 12)
  return `${sessionBase}_media/avatar_ta_u${userId}_${hash12}`
}

function expectedHashAsset(sessionBase: string, rawUrl: string): string {
  const hash16 = createHash('sha256').update(rawUrl, 'utf8').digest('hex').slice(0, 16)
  return `${sessionBase}_media/avatar_ta_h${hash16}`
}

const tempDirs: string[] = []
const activeRuntimes: ArkmeDesktopMiniAppRuntime[] = []

function makeTempDir(prefix: string): string {
  const dir = mkdtempSync(path.join(os.tmpdir(), prefix))
  tempDirs.push(dir)
  return dir
}

function writeTeamAgentApp(dir: string): void {
  mkdirSync(dir, { recursive: true })
  writeFileSync(path.join(dir, 'manifest.json'), JSON.stringify({
    format: 'arkme-miniapp',
    format_version: 1,
    name: '团队 AI 作战看板',
    version: '1.0.0',
    min_bridge_version: '1.0.0',
    description: '团队 AI 头像代理测试',
    entry: 'index.html',
    icon: 'icon.png',
    display: { layout: 'responsive', ui_kit: 'arkme-v1' },
    permissions: [
      { scope: 'team_agent:read', required: true, default_range: 'all', reason: '读取团队 AI 作战看板数据' },
    ],
    allowed_external_urls: [],
  }))
  writeFileSync(path.join(dir, 'index.html'), '<!doctype html><html><body>ok</body></html>')
  writeFileSync(path.join(dir, 'icon.png'), VALID_PNG)
}

async function openGrantedTeamAgentSession(
  runtime: ArkmeDesktopMiniAppRuntime,
): Promise<{ sessionId: string; sessionBase: string }> {
  const distDir = makeTempDir('arkme-ta-avatar-')
  writeTeamAgentApp(distDir)
  const session = await runtime.openLocal({ distDir, extensionId: TEST_EXT_ID })
  await runtime.confirmGrants({
    sessionId: session.sessionId,
    grants: [{ scope: 'team_agent:read', range: 'all' }],
  })
  const preview = new URL(session.previewUrl)
  const sessionBase = `${preview.origin}/miniapp-preview/${session.sessionId}/`
  return { sessionId: session.sessionId, sessionBase }
}

async function queryTeamAgent(
  runtime: ArkmeDesktopMiniAppRuntime,
  sessionId: string,
  action = 'timeline/overview',
): Promise<Record<string, unknown>> {
  const res = await runtime.handleBridgeCall({
    sessionId,
    envelope: {
      v: 1,
      type: 'request',
      id: `req_${Math.random().toString(36).slice(2)}`,
      source: 'web',
      target: 'host',
      method: 'mp.data.teamAgent.query',
      params: { action, payload: { team_jotmo_id: 'team_demo' } },
    },
  })
  const result = res.reply?.result as { ok: boolean; data?: Record<string, unknown> }
  expect(result?.ok).toBe(true)
  return result.data!
}

afterEach(async () => {
  while (activeRuntimes.length > 0) {
    await activeRuntimes.pop()!.close()
  }
  while (tempDirs.length > 0) {
    rmSync(tempDirs.pop()!, { recursive: true, force: true })
  }
  vi.restoreAllMocks()
})

describe('Desktop MiniApp teamAgent zero-network avatar proxy', () => {
  it('rewrites nested/deep/null-proto avatar_urls, serves exact image bytes with hardened headers, and avoids re-fetching on cache hit', async () => {
    const aliceUrl = 'https://cdn.example.com/avatars/alice.png'
    const bobUrl = 'https://cdn.example.com/avatars/bob.jpg'
    const carolUrl = 'https://cdn.example.com/avatars/carol.gif'
    const revUrl = 'https://cdn.example.com/revisions/editor-webp.webp'
    const deepUrl = 'https://cdn.example.com/avatars/deep.png'
    const inlineDataUrl = 'data:image/png;base64,iVBORw0KGgo='

    const sharedMember = {
      user_id: 42,
      display_name: 'Alice',
      avatar_url: aliceUrl,
    }
    const nullProtoRecord = Object.assign(Object.create(null) as Record<string, unknown>, {
      user_id: 103,
      avatar_url: aliceUrl,
    })

    // Build a 45-level nested structure (well past any fixed 32-level depth cutoff)
    let deepNode: Record<string, unknown> = { user_id: 450, avatar_url: deepUrl }
    for (let i = 0; i < 45; i += 1) {
      deepNode = { child: deepNode }
    }

    const fetchAvatar = vi.fn(async (url: string) => {
      if (url === aliceUrl || url === deepUrl) return { data: VALID_PNG, mimeType: 'image/png' }
      if (url === bobUrl) return { data: VALID_JPEG, mimeType: 'image/jpeg' }
      if (url === revUrl) return { data: VALID_WEBP, mimeType: 'image/webp' }
      if (url === carolUrl) return { data: VALID_GIF, mimeType: 'image/gif' }
      return null
    })

    const runtime = new ArkmeDesktopMiniAppRuntime({
      extensionPost: vi.fn(async (endpoint: string) => {
        if (endpoint === '/api/v1/miniapps/grants/get') throw Object.assign(new Error('not found'), { upstreamStatus: 404 })
        return {} as never
      }),
      runtimeInvoke: vi.fn(async () => ({
        ok: true as const,
        result: {
          member: sharedMember,
          null_proto: nullProtoRecord,
          deep: deepNode,
          members: [
            { member: sharedMember },
            { member: { user_id: 99, display_name: 'Bob', avatar_url: bobUrl } },
            { member: { user_id: 100, display_name: 'Inline', avatar_url: inlineDataUrl } },
            { member: { user_id: 101, display_name: 'Empty', avatar_url: '   ' } },
          ],
          items: [
            { member: { user_id: 102, display_name: 'Carol', avatar_url: carolUrl } },
          ],
          recent_revisions: [
            { editor_name: 'Anon', avatar_url: revUrl },
          ],
        },
      })),
      currentUserId: async () => 18,
      webPort: 4173,
      fetchAvatar,
    })
    activeRuntimes.push(runtime)

    const { sessionId, sessionBase } = await openGrantedTeamAgentSession(runtime)
    const first = await queryTeamAgent(runtime, sessionId)

    const expectedAlice = expectedUserAsset(sessionBase, 42, aliceUrl)
    const expectedNullProto = expectedUserAsset(sessionBase, 103, aliceUrl)
    const expectedBob = expectedUserAsset(sessionBase, 99, bobUrl)
    const expectedCarol = expectedUserAsset(sessionBase, 102, carolUrl)
    const expectedRev = expectedHashAsset(sessionBase, revUrl)
    const expectedDeep = expectedUserAsset(sessionBase, 450, deepUrl)

    expect((first.member as { avatar_url: string }).avatar_url).toBe(expectedAlice)
    expect((first.null_proto as { avatar_url: string }).avatar_url).toBe(expectedNullProto)
    expect(Object.getPrototypeOf(first.null_proto)).toBeNull()

    let deepCursor = first.deep as Record<string, unknown>
    for (let i = 0; i < 45; i += 1) {
      deepCursor = deepCursor.child as Record<string, unknown>
    }
    expect(deepCursor.avatar_url).toBe(expectedDeep)

    const members = first.members as Array<{ member: { avatar_url: string } }>
    expect(members[0]?.member.avatar_url).toBe(expectedAlice)
    expect(members[1]?.member.avatar_url).toBe(expectedBob)
    expect(members[2]?.member.avatar_url).toBe(inlineDataUrl)
    expect(members[3]?.member.avatar_url).toBe('')
    expect(((first.items as Array<{ member: { avatar_url: string } }>)[0])?.member.avatar_url).toBe(expectedCarol)
    expect(((first.recent_revisions as Array<{ avatar_url: string }>)[0])?.avatar_url).toBe(expectedRev)

    // 5 distinct remote URLs (aliceUrl shared by user 42 & user 103 -> downloaded only once!)
    expect(fetchAvatar).toHaveBeenCalledTimes(5)

    // Verify isolated HTTP serving of proxied assets with hardened headers
    const pngRes = await fetch(expectedAlice)
    expect(pngRes.status).toBe(200)
    expect(pngRes.headers.get('content-type')).toBe('image/png')
    expect(pngRes.headers.get('content-length')).toBe(String(VALID_PNG.length))
    expect(pngRes.headers.get('x-content-type-options')).toBe('nosniff')
    expect(pngRes.headers.get('content-security-policy')).toBe("sandbox; default-src 'none'")
    expect(pngRes.headers.get('cache-control')).toBe('no-store')
    expect(pngRes.headers.get('access-control-allow-origin')).toBe('*')
    expect(Buffer.from(await pngRes.arrayBuffer())).toEqual(VALID_PNG)

    const jpegRes = await fetch(expectedBob)
    expect(jpegRes.status).toBe(200)
    expect(jpegRes.headers.get('content-type')).toBe('image/jpeg')
    expect(Buffer.from(await jpegRes.arrayBuffer())).toEqual(VALID_JPEG)

    const webpRes = await fetch(expectedRev)
    expect(webpRes.status).toBe(200)
    expect(webpRes.headers.get('content-type')).toBe('image/webp')
    expect(Buffer.from(await webpRes.arrayBuffer())).toEqual(VALID_WEBP)

    const headRes = await fetch(expectedCarol, { method: 'HEAD' })
    expect(headRes.status).toBe(200)
    expect(headRes.headers.get('content-type')).toBe('image/gif')
    expect(headRes.headers.get('content-length')).toBe(String(VALID_GIF.length))
    expect((await headRes.arrayBuffer()).byteLength).toBe(0)

    const missingRes = await fetch(`${sessionBase}_media/avatar_ta_u999999_000000000000`)
    expect(missingRes.status).toBe(404)

    // Second query hits cache and does NOT re-invoke fetchAvatar
    const second = await queryTeamAgent(runtime, sessionId)
    expect((second.member as { avatar_url: string }).avatar_url).toBe(expectedAlice)
    expect(fetchAvatar).toHaveBeenCalledTimes(5)
  })

  it('scrubs SSRF targets (including reserved IPv4/IPv6/NAT64/6to4/Teredo), SVG/HTML/invalid payloads, and failed URLs to empty string', async () => {
    const ssrfAndBadUrls = [
      'http://127.0.0.1/secret.png',
      'http://localhost/secret.png',
      'http://printer.local/a.png',
      'http://metadata.google.internal/a.png',
      'http://10.0.0.5/a.png',
      'http://172.16.1.2/a.png',
      'http://192.0.0.1/a.png',
      'http://192.168.0.10/a.png',
      'http://198.18.0.1/a.png',
      'http://169.254.169.254/latest/meta-data',
      'http://100.64.0.1/a.png',
      'http://0.0.0.0/a.png',
      'http://[::1]/a.png',
      'http://[fc00::1]/a.png',
      'http://[fe80::1]/a.png',
      'http://[::ffff:127.0.0.1]/a.png',
      'http://[::ffff:198.18.0.1]/a.png',
      'http://[64:ff9b::169.254.169.254]/a.png',
      'http://[64:ff9b:1::1]/a.png',
      'http://[2002:7f00:1::1]/a.png',
      'http://[2001:0:4136:e378::1]/a.png',
      'file:///etc/passwd',
      'data:image/svg+xml;base64,PHN2Zy8+',
    ]

    const fetchAvatar = vi.fn(async (url: string) => {
      if (url === 'https://cdn.example.com/evil.svg') return { data: SVG_BYTES, mimeType: 'image/svg+xml' }
      if (url === 'https://cdn.example.com/spoofed-svg.png') return { data: SVG_BYTES, mimeType: 'image/png' }
      if (url === 'https://cdn.example.com/html.png') return { data: Buffer.from('<html>hi</html>'), mimeType: 'text/html' }
      if (url === 'https://cdn.example.com/unreachable.png') throw new Error('ECONNREFUSED')
      if (url === 'https://cdn.example.com/huge.png') {
        const huge = Buffer.alloc(2 * 1024 * 1024 + 1)
        VALID_PNG.copy(huge, 0)
        return { data: huge, mimeType: 'image/png' }
      }
      return { data: VALID_PNG, mimeType: 'image/png' }
    })

    const payloadMembers = [
      ...ssrfAndBadUrls.map((url, i) => ({ user_id: 200 + i, avatar_url: url })),
      { user_id: 301, avatar_url: 'https://cdn.example.com/evil.svg' },
      { user_id: 302, avatar_url: 'https://cdn.example.com/spoofed-svg.png' },
      { user_id: 303, avatar_url: 'https://cdn.example.com/html.png' },
      { user_id: 304, avatar_url: 'https://cdn.example.com/unreachable.png' },
      { user_id: 305, avatar_url: 'https://cdn.example.com/huge.png' },
    ]

    const runtime = new ArkmeDesktopMiniAppRuntime({
      extensionPost: vi.fn(async (endpoint: string) => {
        if (endpoint === '/api/v1/miniapps/grants/get') throw Object.assign(new Error('not found'), { upstreamStatus: 404 })
        return {} as never
      }),
      runtimeInvoke: vi.fn(async () => ({
        ok: true as const,
        result: { members: payloadMembers.map((member) => ({ member })) },
      })),
      currentUserId: async () => 18,
      webPort: 4173,
      fetchAvatar,
    })
    activeRuntimes.push(runtime)

    const { sessionId } = await openGrantedTeamAgentSession(runtime)
    const data = await queryTeamAgent(runtime, sessionId)
    const members = data.members as Array<{ member: { user_id: number; avatar_url: string } }>

    for (const item of members) {
      expect(item.member.avatar_url).toBe('')
    }

    // SSRF / non-http(s) / SVG data URLs must NEVER reach fetchAvatar
    const calledUrls = fetchAvatar.mock.calls.map(([u]) => u)
    expect(calledUrls.sort()).toEqual([
      'https://cdn.example.com/evil.svg',
      'https://cdn.example.com/html.png',
      'https://cdn.example.com/huge.png',
      'https://cdn.example.com/spoofed-svg.png',
      'https://cdn.example.com/unreachable.png',
    ])

    // Immediate retry honors 60s failure cooldown and makes zero extra fetches
    await queryTeamAgent(runtime, sessionId)
    expect(fetchAvatar).toHaveBeenCalledTimes(5)
  })

  it('built-in safe fetcher validates redirect hops, rejects SSRF redirects, rejects >3 hops, enforces 2 MiB limit, and sniffs magic bytes', async () => {
    const fetchImpl = vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url
      expect(init?.redirect).toBe('manual')
      if (url === 'https://cdn.example.com/hop1') {
        return new Response(null, { status: 302, headers: { location: 'https://cdn.example.com/hop2' } })
      }
      if (url === 'https://cdn.example.com/hop2') {
        return new Response(null, { status: 301, headers: { location: '/final.bin' } })
      }
      if (url === 'https://cdn.example.com/final.bin') {
        return new Response(new Uint8Array(VALID_PNG), {
          status: 200,
          headers: { 'content-type': 'application/octet-stream' },
        })
      }
      if (url === 'https://cdn.example.com/redir-ssrf') {
        return new Response(null, { status: 302, headers: { location: 'http://127.0.0.1/secret.png' } })
      }
      if (url === 'https://cdn.example.com/loop1') {
        return new Response(null, { status: 302, headers: { location: 'https://cdn.example.com/loop2' } })
      }
      if (url === 'https://cdn.example.com/loop2') {
        return new Response(null, { status: 302, headers: { location: 'https://cdn.example.com/loop3' } })
      }
      if (url === 'https://cdn.example.com/loop3') {
        return new Response(null, { status: 302, headers: { location: 'https://cdn.example.com/loop4' } })
      }
      if (url === 'https://cdn.example.com/loop4') {
        return new Response(null, { status: 302, headers: { location: 'https://cdn.example.com/final.bin' } })
      }
      if (url === 'https://cdn.example.com/too-big.png') {
        const big = new Uint8Array(2 * 1024 * 1024 + 16)
        big.set(VALID_PNG, 0)
        return new Response(big, { status: 200, headers: { 'content-type': 'image/png' } })
      }
      if (url === 'https://cdn.example.com/evil.svg') {
        return new Response(new Uint8Array(SVG_BYTES), { status: 200, headers: { 'content-type': 'image/svg+xml' } })
      }
      return new Response('Not Found', { status: 404 })
    })

    const avatarDnsLookup = vi.fn(async () => [{ address: '93.184.216.34', family: 4 }])

    const runtime = new ArkmeDesktopMiniAppRuntime({
      extensionPost: vi.fn(async (endpoint: string) => {
        if (endpoint === '/api/v1/miniapps/grants/get') throw Object.assign(new Error('not found'), { upstreamStatus: 404 })
        return {} as never
      }),
      runtimeInvoke: vi.fn(async () => ({
        ok: true as const,
        result: {
          members: [
            { member: { user_id: 1, avatar_url: 'https://cdn.example.com/hop1' } },
            { member: { user_id: 2, avatar_url: 'https://cdn.example.com/redir-ssrf' } },
            { member: { user_id: 3, avatar_url: 'https://cdn.example.com/loop1' } },
            { member: { user_id: 4, avatar_url: 'https://cdn.example.com/too-big.png' } },
            { member: { user_id: 5, avatar_url: 'https://cdn.example.com/evil.svg' } },
          ],
        },
      })),
      currentUserId: async () => 18,
      webPort: 4173,
      fetchImpl: fetchImpl as unknown as typeof fetch,
      avatarDnsLookup,
    })
    activeRuntimes.push(runtime)

    const { sessionId, sessionBase } = await openGrantedTeamAgentSession(runtime)
    const data = await queryTeamAgent(runtime, sessionId)
    const members = data.members as Array<{ member: { user_id: number; avatar_url: string } }>

    const expectedHop1 = expectedUserAsset(sessionBase, 1, 'https://cdn.example.com/hop1')
    expect(members[0]?.member.avatar_url).toBe(expectedHop1)
    expect(members[1]?.member.avatar_url).toBe('')
    expect(members[2]?.member.avatar_url).toBe('')
    expect(members[3]?.member.avatar_url).toBe('')
    expect(members[4]?.member.avatar_url).toBe('')

    // SSRF redirect target must never have been requested
    const requestedUrls = fetchImpl.mock.calls.map(([u]) => String(u))
    expect(requestedUrls).not.toContain('http://127.0.0.1/secret.png')
    expect(avatarDnsLookup).toHaveBeenCalled()

    // Sniffed MIME type replaces application/octet-stream when serving over loopback
    const served = await fetch(expectedHop1)
    expect(served.status).toBe(200)
    expect(served.headers.get('content-type')).toBe('image/png')
    expect(Buffer.from(await served.arrayBuffer())).toEqual(VALID_PNG)
  })

  it('unconditionally enforces DNS SSRF validation even with custom fetchImpl (blocks private/loopback/mixed records and private redirect targets, allows public IPv4-mapped/NAT64)', async () => {
    const dnsMap: Record<string, Array<{ address: string; family: number }>> = {
      'rebind-loopback.example.com': [{ address: '127.0.0.1', family: 4 }],
      'rebind-meta.example.com': [{ address: '169.254.169.254', family: 4 }],
      'rebind-v6.example.com': [{ address: '::1', family: 6 }],
      'rebind-mixed.example.com': [
        { address: '93.184.216.34', family: 4 },
        { address: '10.0.0.5', family: 4 },
      ],
      'rebind-mapped-priv.example.com': [{ address: '::ffff:127.0.0.1', family: 6 }],
      'rebind-nat64-priv.example.com': [{ address: '64:ff9b::10.0.0.1', family: 6 }],
      'private-target.example.com': [{ address: '10.0.0.9', family: 4 }],
      'redir-to-priv-dns.example.com': [{ address: '93.184.216.34', family: 4 }],
      'public-mapped.example.com': [{ address: '::ffff:93.184.216.34', family: 6 }],
      'public-nat64.example.com': [{ address: '64:ff9b::93.184.216.34', family: 6 }],
    }

    const blockedFetch = vi.fn(async () => new Response(new Uint8Array(VALID_PNG), {
      status: 200,
      headers: { 'content-type': 'image/png' },
    }))
    const blockedRuntime = new ArkmeDesktopMiniAppRuntime({
      extensionPost: vi.fn(async (endpoint: string) => {
        if (endpoint === '/api/v1/miniapps/grants/get') throw Object.assign(new Error('not found'), { upstreamStatus: 404 })
        return {} as never
      }),
      runtimeInvoke: vi.fn(async () => ({
        ok: true as const,
        result: {
          members: [
            { member: { user_id: 1, avatar_url: 'https://rebind-loopback.example.com/a.png' } },
            { member: { user_id: 2, avatar_url: 'https://rebind-meta.example.com/a.png' } },
            { member: { user_id: 3, avatar_url: 'https://rebind-v6.example.com/a.png' } },
            { member: { user_id: 4, avatar_url: 'https://rebind-mixed.example.com/a.png' } },
            { member: { user_id: 5, avatar_url: 'https://rebind-mapped-priv.example.com/a.png' } },
            { member: { user_id: 6, avatar_url: 'https://rebind-nat64-priv.example.com/a.png' } },
          ],
        },
      })),
      currentUserId: async () => 18,
      webPort: 4173,
      fetchImpl: blockedFetch as unknown as typeof fetch,
      avatarDnsLookup: async (host) => dnsMap[host] ?? [],
    })
    activeRuntimes.push(blockedRuntime)

    const blockedSession = await openGrantedTeamAgentSession(blockedRuntime)
    const blockedData = await queryTeamAgent(blockedRuntime, blockedSession.sessionId)
    for (const item of blockedData.members as Array<{ member: { avatar_url: string } }>) {
      expect(item.member.avatar_url).toBe('')
    }
    // Critical F1 assertion: fetchImpl MUST be called 0 times when DNS resolves to any private/loopback IP
    expect(blockedFetch).toHaveBeenCalledTimes(0)

    // Redirect hop to a hostname resolving to a private IP must be blocked before calling fetchImpl on redirect target;
    // public IPv4-mapped IPv6 and well-known NAT64 with public IPv4 must be allowed.
    const mixedFetch = vi.fn(async (input: string | URL | Request) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url
      if (url === 'https://redir-to-priv-dns.example.com/start.png') {
        return new Response(null, { status: 302, headers: { location: 'https://private-target.example.com/secret.png' } })
      }
      return new Response(new Uint8Array(VALID_PNG), {
        status: 200,
        headers: { 'content-type': 'image/png' },
      })
    })
    const mixedRuntime = new ArkmeDesktopMiniAppRuntime({
      extensionPost: vi.fn(async (endpoint: string) => {
        if (endpoint === '/api/v1/miniapps/grants/get') throw Object.assign(new Error('not found'), { upstreamStatus: 404 })
        return {} as never
      }),
      runtimeInvoke: vi.fn(async () => ({
        ok: true as const,
        result: {
          members: [
            { member: { user_id: 10, avatar_url: 'https://redir-to-priv-dns.example.com/start.png' } },
            { member: { user_id: 11, avatar_url: 'https://public-mapped.example.com/ok.png' } },
            { member: { user_id: 12, avatar_url: 'https://public-nat64.example.com/ok.png' } },
          ],
        },
      })),
      currentUserId: async () => 18,
      webPort: 4173,
      fetchImpl: mixedFetch as unknown as typeof fetch,
      avatarDnsLookup: async (host) => dnsMap[host] ?? [],
    })
    activeRuntimes.push(mixedRuntime)

    const mixedSession = await openGrantedTeamAgentSession(mixedRuntime)
    const mixedData = await queryTeamAgent(mixedRuntime, mixedSession.sessionId)
    const mixedMembers = mixedData.members as Array<{ member: { avatar_url: string } }>
    expect(mixedMembers[0]?.member.avatar_url).toBe('')
    expect(mixedMembers[1]?.member.avatar_url).toBe(
      expectedUserAsset(mixedSession.sessionBase, 11, 'https://public-mapped.example.com/ok.png'),
    )
    expect(mixedMembers[2]?.member.avatar_url).toBe(
      expectedUserAsset(mixedSession.sessionBase, 12, 'https://public-nat64.example.com/ok.png'),
    )
    const mixedRequestedUrls = mixedFetch.mock.calls.map(([u]) => String(u))
    expect(mixedRequestedUrls).not.toContain('https://private-target.example.com/secret.png')
  })

  it('gives same user_id with two different avatar_urls distinct non-colliding handles serving their respective images', async () => {
    const urlA = 'https://cdn.example.com/avatars/u42-v1.png'
    const urlB = 'https://cdn.example.com/avatars/u42-v2.jpg'
    const fetchAvatar = vi.fn(async (url: string) => {
      if (url === urlA) return { data: VALID_PNG, mimeType: 'image/png' }
      if (url === urlB) return { data: VALID_JPEG, mimeType: 'image/jpeg' }
      return null
    })

    const runtime = new ArkmeDesktopMiniAppRuntime({
      extensionPost: vi.fn(async (endpoint: string) => {
        if (endpoint === '/api/v1/miniapps/grants/get') throw Object.assign(new Error('not found'), { upstreamStatus: 404 })
        return {} as never
      }),
      runtimeInvoke: vi.fn(async () => ({
        ok: true as const,
        result: {
          members: [
            { member: { user_id: 42, avatar_url: urlA } },
            { member: { user_id: 42, avatar_url: urlB } },
          ],
        },
      })),
      currentUserId: async () => 18,
      webPort: 4173,
      fetchAvatar,
    })
    activeRuntimes.push(runtime)

    const { sessionId, sessionBase } = await openGrantedTeamAgentSession(runtime)
    const data = await queryTeamAgent(runtime, sessionId)
    const members = data.members as Array<{ member: { avatar_url: string } }>
    const handleA = members[0]?.member.avatar_url ?? ''
    const handleB = members[1]?.member.avatar_url ?? ''

    expect(handleA).toBe(expectedUserAsset(sessionBase, 42, urlA))
    expect(handleB).toBe(expectedUserAsset(sessionBase, 42, urlB))
    expect(handleA).not.toBe(handleB)

    const resA = await fetch(handleA)
    expect(resA.status).toBe(200)
    expect(resA.headers.get('content-type')).toBe('image/png')
    expect(Buffer.from(await resA.arrayBuffer())).toEqual(VALID_PNG)

    const resB = await fetch(handleB)
    expect(resB.status).toBe(200)
    expect(resB.headers.get('content-type')).toBe('image/jpeg')
    expect(Buffer.from(await resB.arrayBuffer())).toEqual(VALID_JPEG)

    // Repeat query must hit cache for both handles with zero extra fetches
    await queryTeamAgent(runtime, sessionId)
    expect(fetchAvatar).toHaveBeenCalledTimes(2)
  })

  it('deduplicates concurrent in-flight mp.data.teamAgent.query avatar fetches to a single outbound call', async () => {
    const sharedUrl = 'https://cdn.example.com/avatars/concurrent-u7.png'
    let releaseFetch!: () => void
    const gate = new Promise<void>((resolve) => {
      releaseFetch = resolve
    })

    const fetchAvatar = vi.fn(async () => {
      await gate
      return { data: VALID_PNG, mimeType: 'image/png' }
    })

    const runtime = new ArkmeDesktopMiniAppRuntime({
      extensionPost: vi.fn(async (endpoint: string) => {
        if (endpoint === '/api/v1/miniapps/grants/get') throw Object.assign(new Error('not found'), { upstreamStatus: 404 })
        return {} as never
      }),
      runtimeInvoke: vi.fn(async () => ({
        ok: true as const,
        result: { member: { user_id: 7, avatar_url: sharedUrl } },
      })),
      currentUserId: async () => 18,
      webPort: 4173,
      fetchAvatar,
    })
    activeRuntimes.push(runtime)

    const { sessionId, sessionBase } = await openGrantedTeamAgentSession(runtime)
    const p1 = queryTeamAgent(runtime, sessionId)
    const p2 = queryTeamAgent(runtime, sessionId)

    // Yield a macrotask so both queries enter the in-flight avatar stage before releasing the fetch
    await new Promise((r) => setTimeout(r, 15))
    expect(fetchAvatar).toHaveBeenCalledTimes(1)

    releaseFetch()
    const [r1, r2] = await Promise.all([p1, p2])
    const expected = expectedUserAsset(sessionBase, 7, sharedUrl)
    expect((r1.member as { avatar_url: string }).avatar_url).toBe(expected)
    expect((r2.member as { avatar_url: string }).avatar_url).toBe(expected)
    expect(fetchAvatar).toHaveBeenCalledTimes(1)
  })

  it('enforces per-session 24 MiB byte budget with LRU eviction and clears all avatar caches on close()', async () => {
    const makeSizedPng = (sizeBytes: number, marker: number): Buffer => {
      const buf = Buffer.alloc(sizeBytes, marker)
      VALID_PNG.copy(buf, 0)
      return buf
    }
    const perAvatarBytes = Math.floor(1.8 * 1024 * 1024) // 16 * 1.8 MiB = 28.8 MiB > 24 MiB (each <= 2 MiB)

    const fetchAvatar = vi.fn(async (url: string) => {
      const match = /big-(\d+)\.png$/.exec(url)
      const idx = match ? Number(match[1]) : 0
      return { data: makeSizedPng(perAvatarBytes, idx & 0xff), mimeType: 'image/png' }
    })

    let nextPayload: Record<string, unknown> = {}
    const runtime = new ArkmeDesktopMiniAppRuntime({
      extensionPost: vi.fn(async (endpoint: string) => {
        if (endpoint === '/api/v1/miniapps/grants/get') throw Object.assign(new Error('not found'), { upstreamStatus: 404 })
        return {} as never
      }),
      runtimeInvoke: vi.fn(async () => ({ ok: true as const, result: nextPayload })),
      currentUserId: async () => 18,
      webPort: 4173,
      fetchAvatar,
    })
    activeRuntimes.push(runtime)

    const { sessionId, sessionBase } = await openGrantedTeamAgentSession(runtime)

    // Insert 16 distinct 1.8 MiB avatars sequentially so LRU eviction order is deterministic
    for (let i = 1; i <= 16; i += 1) {
      nextPayload = {
        members: [{ member: { user_id: i, avatar_url: `https://cdn.example.com/big-${i}.png` } }],
      }
      await queryTeamAgent(runtime, sessionId)
    }

    // Oldest entries (1, 2, 3) must have been evicted to stay within 24 MiB budget (max 13 * 1.8 MiB = 23.4 MiB)
    expect((await fetch(expectedUserAsset(sessionBase, 1, 'https://cdn.example.com/big-1.png'))).status).toBe(404)
    expect((await fetch(expectedUserAsset(sessionBase, 2, 'https://cdn.example.com/big-2.png'))).status).toBe(404)
    expect((await fetch(expectedUserAsset(sessionBase, 3, 'https://cdn.example.com/big-3.png'))).status).toBe(404)
    expect((await fetch(expectedUserAsset(sessionBase, 16, 'https://cdn.example.com/big-16.png'))).status).toBe(200)

    // Inspect internal session maps to verify byte cap invariant and close() full cleanup
    const internalSessions = (runtime as unknown as {
      sessions: Map<string, {
        proxiedAvatars: Map<string, { data: Buffer; mimeType: string }>
        proxiedAvatarBytes: number
        proxiedAvatarHandles: Map<string, string>
        failedAvatarAt: Map<string, number>
        inFlightAvatars: Map<string, Promise<unknown>>
      }>
    }).sessions
    const internal = internalSessions.get(sessionId)!
    expect(internal.proxiedAvatarBytes).toBeLessThanOrEqual(24 * 1024 * 1024)
    expect(internal.proxiedAvatars.size).toBe(13)

    // Seed a failed entry too, then close runtime and assert every avatar map/counter is cleared
    nextPayload = { members: [{ member: { user_id: 999, avatar_url: 'http://127.0.0.1/fail.png' } }] }
    await queryTeamAgent(runtime, sessionId)
    expect(internal.failedAvatarAt.size).toBeGreaterThan(0)

    await runtime.close()
    expect(internal.proxiedAvatars.size).toBe(0)
    expect(internal.proxiedAvatarBytes).toBe(0)
    expect(internal.proxiedAvatarHandles.size).toBe(0)
    expect(internal.failedAvatarAt.size).toBe(0)
    expect(internal.inFlightAvatars.size).toBe(0)
  })

  it('caps per-session avatar cache at 128 entries with LRU eviction and bounds fetch concurrency to 8', async () => {
    let active = 0
    let peakConcurrency = 0
    const fetchAvatar = vi.fn(async (_url: string) => {
      active += 1
      peakConcurrency = Math.max(peakConcurrency, active)
      await new Promise((r) => setTimeout(r, 5))
      active -= 1
      return { data: VALID_PNG, mimeType: 'image/png' }
    })

    let nextPayload: Record<string, unknown> = {}
    const runtime = new ArkmeDesktopMiniAppRuntime({
      extensionPost: vi.fn(async (endpoint: string) => {
        if (endpoint === '/api/v1/miniapps/grants/get') throw Object.assign(new Error('not found'), { upstreamStatus: 404 })
        return {} as never
      }),
      runtimeInvoke: vi.fn(async () => ({ ok: true as const, result: nextPayload })),
      currentUserId: async () => 18,
      webPort: 4173,
      fetchAvatar,
    })
    activeRuntimes.push(runtime)

    const { sessionId, sessionBase } = await openGrantedTeamAgentSession(runtime)

    // Load 128 avatars across 2 batches (64 each)
    for (let batch = 0; batch < 2; batch += 1) {
      const start = batch * 64 + 1
      nextPayload = {
        members: Array.from({ length: 64 }, (_, i) => ({
          member: { user_id: start + i, avatar_url: `https://cdn.example.com/u/${start + i}.png` },
        })),
      }
      await queryTeamAgent(runtime, sessionId)
    }
    expect(peakConcurrency).toBeLessThanOrEqual(8)
    expect(peakConcurrency).toBeGreaterThan(1)

    const u1Handle = expectedUserAsset(sessionBase, 1, 'https://cdn.example.com/u/1.png')
    const u2Handle = expectedUserAsset(sessionBase, 2, 'https://cdn.example.com/u/2.png')
    const u129Handle = expectedUserAsset(sessionBase, 129, 'https://cdn.example.com/u/129.png')

    // Touch user 1 via HTTP to refresh its LRU position so user 2 becomes the oldest entry
    const u1Before = await fetch(u1Handle)
    expect(u1Before.status).toBe(200)

    // Insert 129th avatar -> evicts user 2 (oldest), keeps user 1 (refreshed) and user 129
    nextPayload = {
      members: [{ member: { user_id: 129, avatar_url: 'https://cdn.example.com/u/129.png' } }],
    }
    await queryTeamAgent(runtime, sessionId)

    expect((await fetch(u1Handle)).status).toBe(200)
    expect((await fetch(u129Handle)).status).toBe(200)
    expect((await fetch(u2Handle)).status).toBe(404)
  })

  it('bounds batch avatar fetches to 4.5s, caches started-and-timed-out URLs for 60s, and leaves unstarted URLs retryable', async () => {
    let secondPass = false
    const seenUrls: string[] = []
    const fetchAvatar = vi.fn(async (url: string, signal?: AbortSignal) => {
      seenUrls.push(url)
      if (url.endsWith('/fast.png')) {
        return { data: VALID_PNG, mimeType: 'image/png' }
      }
      if (secondPass && url.endsWith('/queued-9.png')) {
        return { data: VALID_JPEG, mimeType: 'image/jpeg' }
      }
      return await new Promise<{ data: Buffer; mimeType: string } | null>((resolve) => {
        if (signal?.aborted) {
          resolve(null)
          return
        }
        signal?.addEventListener('abort', () => resolve(null), { once: true })
      })
    })

    const runtime = new ArkmeDesktopMiniAppRuntime({
      extensionPost: vi.fn(async (endpoint: string) => {
        if (endpoint === '/api/v1/miniapps/grants/get') throw Object.assign(new Error('not found'), { upstreamStatus: 404 })
        return {} as never
      }),
      runtimeInvoke: vi.fn(async () => ({
        ok: true as const,
        result: {
          members: [
            { member: { user_id: 1, avatar_url: 'https://cdn.example.com/fast.png' } },
            ...Array.from({ length: 8 }, (_, i) => ({
              member: { user_id: 10 + i, avatar_url: `https://cdn.example.com/slow-${i}.png` },
            })),
            { member: { user_id: 99, avatar_url: 'https://cdn.example.com/queued-9.png' } },
          ],
        },
      })),
      currentUserId: async () => 18,
      webPort: 4173,
      fetchAvatar,
    })
    activeRuntimes.push(runtime)

    const { sessionId, sessionBase } = await openGrantedTeamAgentSession(runtime)

    const startedAt = Date.now()
    const first = await queryTeamAgent(runtime, sessionId)
    const elapsedMs = Date.now() - startedAt
    expect(elapsedMs).toBeGreaterThanOrEqual(4_200)
    expect(elapsedMs).toBeLessThan(6_500)

    const firstMembers = first.members as Array<{ member: { user_id: number; avatar_url: string } }>
    expect(firstMembers[0]?.member.avatar_url).toBe(expectedUserAsset(sessionBase, 1, 'https://cdn.example.com/fast.png'))
    for (let i = 1; i < firstMembers.length; i += 1) {
      expect(firstMembers[i]?.member.avatar_url).toBe('')
    }

    // Worker 0 finished fast.png and started slow-7.png (so all 8 slow URLs started), while queued-9.png was never started.
    expect(seenUrls).not.toContain('https://cdn.example.com/queued-9.png')
    const callsAfterFirst = fetchAvatar.mock.calls.length

    // Second query: started-and-timed-out slow URLs stay in 60s failure cooldown, while unstarted queued-9.png succeeds!
    secondPass = true
    const second = await queryTeamAgent(runtime, sessionId)
    const secondMembers = second.members as Array<{ member: { user_id: number; avatar_url: string } }>
    expect(secondMembers[0]?.member.avatar_url).toBe(expectedUserAsset(sessionBase, 1, 'https://cdn.example.com/fast.png'))
    expect(secondMembers[9]?.member.avatar_url).toBe(expectedUserAsset(sessionBase, 99, 'https://cdn.example.com/queued-9.png'))
    for (let i = 1; i <= 8; i += 1) {
      expect(secondMembers[i]?.member.avatar_url).toBe('')
    }
    expect(fetchAvatar.mock.calls.length).toBe(callsAfterFirst + 1)
    expect(fetchAvatar.mock.calls.at(-1)?.[0]).toBe('https://cdn.example.com/queued-9.png')
  }, 12_000)

  it('scrubs evicted avatars to empty string within a single >128-avatar response so every emitted URL fetches 200', async () => {
    const fetchAvatar = vi.fn(async () => ({ data: VALID_PNG, mimeType: 'image/png' }))
    const totalCount = 140
    const runtime = new ArkmeDesktopMiniAppRuntime({
      extensionPost: vi.fn(async (endpoint: string) => {
        if (endpoint === '/api/v1/miniapps/grants/get') throw Object.assign(new Error('not found'), { upstreamStatus: 404 })
        return {} as never
      }),
      runtimeInvoke: vi.fn(async () => ({
        ok: true as const,
        result: {
          members: Array.from({ length: totalCount }, (_, i) => ({
            member: { user_id: i + 1, avatar_url: `https://cdn.example.com/batch140/u${i + 1}.png` },
          })),
        },
      })),
      currentUserId: async () => 18,
      webPort: 4173,
      fetchAvatar,
    })
    activeRuntimes.push(runtime)

    const { sessionId, sessionBase } = await openGrantedTeamAgentSession(runtime)
    const data = await queryTeamAgent(runtime, sessionId)
    const members = data.members as Array<{ member: { user_id: number; avatar_url: string } }>

    const liveUrls: string[] = []
    const scrubbedCount = members.filter((m) => {
      if (m.member.avatar_url === '') return true
      expect(m.member.avatar_url.startsWith(`${sessionBase}_media/avatar_`)).toBe(true)
      liveUrls.push(m.member.avatar_url)
      return false
    }).length

    expect(liveUrls.length).toBe(128)
    expect(scrubbedCount).toBe(totalCount - 128)

    // Every single non-empty rewritten URL MUST resolve to 200 (zero 404s!)
    const statuses = await Promise.all(liveUrls.map(async (u) => (await fetch(u)).status))
    expect(statuses.every((s) => s === 200)).toBe(true)
  })

  it('scrubs evicted avatars to empty string within a single >24 MiB response so every emitted URL fetches 200', async () => {
    const perAvatarBytes = Math.floor(1.8 * 1024 * 1024) // 16 * 1.8 MiB = 28.8 MiB > 24 MiB
    const fetchAvatar = vi.fn(async (url: string) => {
      const m = /single-big-(\d+)\.png$/.exec(url)
      const buf = Buffer.alloc(perAvatarBytes, (m ? Number(m[1]) : 0) & 0xff)
      VALID_PNG.copy(buf, 0)
      return { data: buf, mimeType: 'image/png' }
    })

    const runtime = new ArkmeDesktopMiniAppRuntime({
      extensionPost: vi.fn(async (endpoint: string) => {
        if (endpoint === '/api/v1/miniapps/grants/get') throw Object.assign(new Error('not found'), { upstreamStatus: 404 })
        return {} as never
      }),
      runtimeInvoke: vi.fn(async () => ({
        ok: true as const,
        result: {
          members: Array.from({ length: 16 }, (_, i) => ({
            member: { user_id: i + 1, avatar_url: `https://cdn.example.com/single-big-${i + 1}.png` },
          })),
        },
      })),
      currentUserId: async () => 18,
      webPort: 4173,
      fetchAvatar,
    })
    activeRuntimes.push(runtime)

    const { sessionId, sessionBase } = await openGrantedTeamAgentSession(runtime)
    const data = await queryTeamAgent(runtime, sessionId)
    const members = data.members as Array<{ member: { user_id: number; avatar_url: string } }>

    const liveUrls = members.map((m) => m.member.avatar_url).filter((u) => u !== '')
    const scrubbedCount = members.filter((m) => m.member.avatar_url === '').length

    expect(liveUrls.length).toBe(13)
    expect(scrubbedCount).toBe(3)
    for (const url of liveUrls) {
      expect(url.startsWith(`${sessionBase}_media/avatar_`)).toBe(true)
      expect((await fetch(url)).status).toBe(200)
    }
  })

  it('exercises DNS-pinned default transport directly: pins lookup, sets HTTPS SNI, re-validates relative redirects, aborts oversized chunked bodies, and destroys request on timeout/error/abort', async () => {
    interface CapturedCall {
      protocol: 'http:' | 'https:'
      url: URL
      options: https.RequestOptions
      reqDestroy: ReturnType<typeof vi.fn>
      resDestroy: ReturnType<typeof vi.fn>
    }
    const calls: CapturedCall[] = []
    let cdnLookupCount = 0

    const avatarDnsLookup = vi.fn(async (hostname: string) => {
      if (hostname === 'cdn.example.com') {
        cdnLookupCount += 1
        // Return a distinct validated public IP on hop 2 to prove relative redirect re-validates & re-pins DNS
        if (cdnLookupCount === 1) {
          return [
            { address: '93.184.216.34', family: 4 },
            { address: '2606:4700::1', family: 6 },
          ]
        }
        return [{ address: '93.184.216.35', family: 4 }]
      }
      if (hostname === 'evil-priv.example.com') {
        return [{ address: '10.0.0.8', family: 4 }]
      }
      return [{ address: '93.184.216.36', family: 4 }]
    })

    const makeMockRequest = (protocol: 'http:' | 'https:') => {
      return vi.fn(((
        rawUrl: string | URL,
        rawOptions: https.RequestOptions,
        cb?: (res: http.IncomingMessage) => void,
      ) => {
        const url = rawUrl instanceof URL ? rawUrl : new URL(rawUrl)
        const reqEmitter = new EventEmitter() as EventEmitter & {
          end: () => void
          destroy: ReturnType<typeof vi.fn>
          setTimeout: (ms: number, listener?: () => void) => unknown
        }
        const resDestroy = vi.fn()
        let timeoutListener: (() => void) | undefined
        const reqDestroy = vi.fn()
        reqEmitter.destroy = reqDestroy
        reqEmitter.setTimeout = (_ms: number, listener?: () => void) => {
          timeoutListener = listener
          return reqEmitter
        }
        calls.push({ protocol, url, options: rawOptions, reqDestroy, resDestroy })

        reqEmitter.end = () => {
          queueMicrotask(() => {
            const makeRes = (statusCode: number, headers: Record<string, string>) => {
              const res = new EventEmitter() as EventEmitter & {
                statusCode: number
                headers: Record<string, string>
                complete: boolean
                destroy: ReturnType<typeof vi.fn>
              }
              res.statusCode = statusCode
              res.headers = headers
              res.complete = false
              res.destroy = resDestroy
              return res
            }

            if (url.href === 'https://cdn.example.com/start.png') {
              const res = makeRes(302, { location: '/final.png' })
              cb?.(res as unknown as http.IncomingMessage)
              return
            }
            if (url.href === 'https://cdn.example.com/final.png') {
              const res = makeRes(200, { 'content-type': 'image/png' })
              cb?.(res as unknown as http.IncomingMessage)
              res.emit('data', VALID_PNG.subarray(0, 10))
              res.emit('data', VALID_PNG.subarray(10))
              res.complete = true
              res.emit('end')
              return
            }
            if (url.href === 'https://redir-priv.example.com/go.png') {
              const res = makeRes(302, { location: 'https://evil-priv.example.com/secret.png' })
              cb?.(res as unknown as http.IncomingMessage)
              return
            }
            if (url.href === 'https://chunked.example.com/huge.png') {
              // Chunked transfer with NO content-length header exceeding 2 MiB
              const res = makeRes(200, { 'content-type': 'image/png' })
              cb?.(res as unknown as http.IncomingMessage)
              const chunk = Buffer.alloc(600 * 1024, 0xaa)
              VALID_PNG.copy(chunk, 0)
              for (let i = 0; i < 5; i += 1) {
                res.emit('data', chunk)
              }
              return
            }
            if (url.href === 'https://timeout.example.com/slow.png') {
              const res = makeRes(200, { 'content-type': 'image/png' })
              cb?.(res as unknown as http.IncomingMessage)
              timeoutListener?.()
              return
            }
            if (url.href === 'https://err.example.com/broken.png') {
              reqEmitter.emit('error', new Error('ECONNRESET'))
              return
            }
            if (url.href === 'http://abort.example.com/hang.png') {
              // Leave in-flight until caller AbortController aborts
              return
            }
          })
        }

        return reqEmitter as unknown as http.ClientRequest
      }) as unknown as typeof https.request)
    }

    const httpsRequest = makeMockRequest('https:')
    const httpRequest = makeMockRequest('http:')

    const runtime = new ArkmeDesktopMiniAppRuntime({
      extensionPost: vi.fn(async (endpoint: string) => {
        if (endpoint === '/api/v1/miniapps/grants/get') throw Object.assign(new Error('not found'), { upstreamStatus: 404 })
        return {} as never
      }),
      runtimeInvoke: vi.fn(async () => ({
        ok: true as const,
        result: {
          members: [
            { member: { user_id: 1, avatar_url: 'https://cdn.example.com/start.png' } },
            { member: { user_id: 2, avatar_url: 'https://redir-priv.example.com/go.png' } },
            { member: { user_id: 3, avatar_url: 'https://chunked.example.com/huge.png' } },
            { member: { user_id: 4, avatar_url: 'https://timeout.example.com/slow.png' } },
            { member: { user_id: 5, avatar_url: 'https://err.example.com/broken.png' } },
          ],
        },
      })),
      currentUserId: async () => 18,
      webPort: 4173,
      // Explicitly omit fetchAvatar and custom fetchImpl so production pinned transport runs!
      avatarDnsLookup,
      avatarPinnedTransport: {
        httpRequest: httpRequest as unknown as typeof http.request,
        httpsRequest,
      },
    })
    activeRuntimes.push(runtime)

    const { sessionId, sessionBase } = await openGrantedTeamAgentSession(runtime)
    const data = await queryTeamAgent(runtime, sessionId)
    const members = data.members as Array<{ member: { user_id: number; avatar_url: string } }>

    // 1. Relative redirect succeeded and served exact PNG bytes
    const expectedStart = expectedUserAsset(sessionBase, 1, 'https://cdn.example.com/start.png')
    expect(members[0]?.member.avatar_url).toBe(expectedStart)
    const served = await fetch(expectedStart)
    expect(served.status).toBe(200)
    expect(Buffer.from(await served.arrayBuffer())).toEqual(VALID_PNG)

    // 2. Private-DNS redirect, >2 MiB chunked body, timeout, and socket error all scrubbed to ""
    expect(members[1]?.member.avatar_url).toBe('')
    expect(members[2]?.member.avatar_url).toBe('')
    expect(members[3]?.member.avatar_url).toBe('')
    expect(members[4]?.member.avatar_url).toBe('')

    // 3. Verify HTTPS SNI servername, Accept-Encoding: identity, and pinned lookup on hop 0 & hop 1
    const hop0 = calls.find((c) => c.url.href === 'https://cdn.example.com/start.png')!
    const hop1 = calls.find((c) => c.url.href === 'https://cdn.example.com/final.png')!
    expect(hop0).toBeDefined()
    expect(hop1).toBeDefined()
    expect(hop0.options.servername).toBe('cdn.example.com')
    expect((hop0.options.headers as Record<string, string>)['Accept-Encoding']).toBe('identity')
    expect(hop1.options.servername).toBe('cdn.example.com')

    const hop0Lookup = hop0.options.lookup as LookupFunction
    const singleResolved = await new Promise<{ address: string; family: number }>((resolve, reject) => {
      hop0Lookup('cdn.example.com', { all: false }, (err, address, family) => {
        if (err) reject(err)
        else resolve({ address: String(address), family: Number(family) })
      })
    })
    expect(singleResolved).toEqual({ address: '93.184.216.34', family: 4 })

    const allResolved = await new Promise<Array<{ address: string; family: number }>>((resolve, reject) => {
      hop0Lookup('cdn.example.com', { all: true }, (err, addresses) => {
        if (err) reject(err)
        else resolve(addresses as Array<{ address: string; family: number }>)
      })
    })
    expect(allResolved).toEqual([
      { address: '93.184.216.34', family: 4 },
      { address: '2606:4700::1', family: 6 },
    ])

    // Hop 1 after relative redirect MUST have re-validated DNS and pinned the new IP (93.184.216.35)
    expect(cdnLookupCount).toBe(2)
    const hop1Lookup = hop1.options.lookup as LookupFunction
    const hop1Resolved = await new Promise<{ address: string; family: number }>((resolve, reject) => {
      hop1Lookup('cdn.example.com', { all: false }, (err, address, family) => {
        if (err) reject(err)
        else resolve({ address: String(address), family: Number(family) })
      })
    })
    expect(hop1Resolved).toEqual({ address: '93.184.216.35', family: 4 })

    // 4. Redirect to private-DNS host must NEVER invoke httpsRequest for the private target
    expect(calls.some((c) => c.url.hostname === 'evil-priv.example.com')).toBe(false)

    // 5. Oversized chunked response & timeout both destroy response AND request
    const chunkedCall = calls.find((c) => c.url.href === 'https://chunked.example.com/huge.png')!
    expect(chunkedCall.resDestroy).toHaveBeenCalled()
    expect(chunkedCall.reqDestroy).toHaveBeenCalled()

    const timeoutCall = calls.find((c) => c.url.href === 'https://timeout.example.com/slow.png')!
    expect(timeoutCall.resDestroy).toHaveBeenCalled()
    expect(timeoutCall.reqDestroy).toHaveBeenCalled()

    // 6. Verify caller AbortSignal destroys an in-flight HTTP pinned request cleanly
    const abortRuntime = new ArkmeDesktopMiniAppRuntime({
      extensionPost: vi.fn(async (endpoint: string) => {
        if (endpoint === '/api/v1/miniapps/grants/get') throw Object.assign(new Error('not found'), { upstreamStatus: 404 })
        return {} as never
      }),
      runtimeInvoke: vi.fn(async () => ({
        ok: true as const,
        result: { member: { user_id: 77, avatar_url: 'http://abort.example.com/hang.png' } },
      })),
      currentUserId: async () => 18,
      webPort: 4173,
      avatarDnsLookup,
      avatarPinnedTransport: {
        httpRequest: httpRequest as unknown as typeof http.request,
        httpsRequest,
      },
    })
    activeRuntimes.push(abortRuntime)
    const abortSession = await openGrantedTeamAgentSession(abortRuntime)
    const callerAbort = new AbortController()
    const abortCallPromise = abortRuntime.handleBridgeCall({
      sessionId: abortSession.sessionId,
      signal: callerAbort.signal,
      envelope: {
        v: 1,
        type: 'request',
        id: 'req_abort_pinned',
        source: 'web',
        target: 'host',
        method: 'mp.data.teamAgent.query',
        params: { action: 'timeline/overview', payload: {} },
      },
    })
    await new Promise((r) => setTimeout(r, 15))
    callerAbort.abort(new Error('caller_cancelled'))
    const abortRes = await abortCallPromise
    const abortData = (abortRes.reply?.result as { ok: boolean; data?: { member: { avatar_url: string } } }).data
    expect(abortData?.member.avatar_url).toBe('')
    const abortHttpCall = calls.find((c) => c.url.href === 'http://abort.example.com/hang.png')!
    expect(abortHttpCall).toBeDefined()
    expect(abortHttpCall.protocol).toBe('http:')
    expect(abortHttpCall.reqDestroy).toHaveBeenCalled()
  })

  it('permits Fake-IP TUN (198.18.0.0/15, fc00::/18) exclusively for HTTPS DNS hostnames while keeping literals, plain HTTP, redirects to HTTP, ULA fd00::/8, >fc00::/18, NAT64/IPv4-mapped blocked', async () => {
    const httpsCalls: Array<{
      url: URL
      servername: string | undefined
      rejectUnauthorized: boolean | undefined
      primary: { address: string; family: number }
    }> = []

    const makeMockRequest = (
      protocol: 'http:' | 'https:',
      url: URL,
      options: https.RequestOptions,
      cb?: (res: http.IncomingMessage) => void,
    ): http.ClientRequest => {
      const req = new EventEmitter() as unknown as http.ClientRequest
      req.destroy = vi.fn(() => req) as unknown as http.ClientRequest['destroy']
      req.setTimeout = vi.fn(() => req) as unknown as http.ClientRequest['setTimeout']
      req.end = vi.fn(() => {
        const lookup = options.lookup as LookupFunction
        lookup(url.hostname, { all: false }, (_err, address, family) => {
          if (protocol === 'https:') {
            httpsCalls.push({
              url,
              servername: options.servername,
              rejectUnauthorized: options.rejectUnauthorized,
              primary: { address: String(address), family: Number(family) },
            })
          }
          queueMicrotask(() => {
            const res = new EventEmitter() as unknown as http.IncomingMessage
            res.complete = true
            res.destroy = vi.fn(() => res) as unknown as http.IncomingMessage['destroy']
            if (url.href === 'https://redir-ok.example.com/start') {
              res.statusCode = 302
              res.headers = { location: 'https://oss-fakeip-v4.example.com/after-redir.webp' }
              cb?.(res)
              res.emit('end')
              return
            }
            if (url.href === 'https://redir-downgrade.example.com/start') {
              res.statusCode = 302
              res.headers = { location: 'http://plain-http-fakeip.example.com/downgraded.webp' }
              cb?.(res)
              res.emit('end')
              return
            }
            res.statusCode = 200
            res.headers = { 'content-type': 'image/webp', 'content-length': String(VALID_WEBP.length) }
            cb?.(res)
            res.emit('data', VALID_WEBP)
            res.emit('end')
          })
        })
        return req
      }) as unknown as http.ClientRequest['end']
      return req
    }

    const httpsRequest = vi.fn((url: URL | string, options: https.RequestOptions, cb?: (res: http.IncomingMessage) => void) =>
      makeMockRequest('https:', typeof url === 'string' ? new URL(url) : url, options, cb),
    ) as unknown as typeof https.request
    const httpRequest = vi.fn((url: URL | string, options: http.RequestOptions, cb?: (res: http.IncomingMessage) => void) =>
      makeMockRequest('http:', typeof url === 'string' ? new URL(url) : url, options, cb),
    ) as unknown as typeof http.request

    const avatarDnsLookup = vi.fn(async (hostname: string) => {
      if (hostname === 'oss-fakeip-v4.example.com' || hostname === 'redir-ok.example.com' || hostname === 'redir-downgrade.example.com') {
        return [{ address: '198.18.0.197', family: 4 }]
      }
      if (hostname === 'oss-fakeip-dual.example.com') {
        return [
          { address: 'fc00::12', family: 6 },
          { address: '198.18.0.198', family: 4 },
        ]
      }
      if (hostname === 'oss-fakeip-v6only.example.com') {
        return [{ address: 'fc00:3fff:ffff:ffff:ffff:ffff:ffff:ffff', family: 6 }]
      }
      if (hostname === 'ula-fc-high.example.com') {
        return [{ address: 'fc00:4000::1', family: 6 }]
      }
      if (hostname === 'lan-ula.example.com') {
        return [{ address: 'fd00::1', family: 6 }]
      }
      if (hostname === 'v4mapped-fakeip.example.com') {
        return [{ address: '::ffff:198.18.0.197', family: 6 }]
      }
      if (hostname === 'nat64-fakeip.example.com') {
        return [{ address: '64:ff9b::198.18.0.197', family: 6 }]
      }
      if (hostname === 'v4compat-fakeip.example.com') {
        return [{ address: '::198.18.0.197', family: 6 }]
      }
      if (hostname === 'plain-http-fakeip.example.com') {
        return [{ address: '198.18.0.199', family: 4 }]
      }
      return [{ address: '127.0.0.1', family: 4 }]
    })

    const v4Url = 'https://oss-fakeip-v4.example.com/u11.webp'
    const dualUrl = 'https://oss-fakeip-dual.example.com/u12.webp'
    const v6OnlyUrl = 'https://oss-fakeip-v6only.example.com/u18.webp'
    const redirOkUrl = 'https://redir-ok.example.com/start'
    const redirDowngradeUrl = 'https://redir-downgrade.example.com/start'

    const runtime = new ArkmeDesktopMiniAppRuntime({
      extensionPost: vi.fn(async (endpoint: string) => {
        if (endpoint === '/api/v1/miniapps/grants/get') throw Object.assign(new Error('not found'), { upstreamStatus: 404 })
        return {} as never
      }),
      runtimeInvoke: vi.fn(async () => ({
        ok: true as const,
        result: {
          members: [
            { member: { user_id: 11, avatar_url: v4Url } },
            { member: { user_id: 12, avatar_url: dualUrl } },
            { member: { user_id: 18, avatar_url: v6OnlyUrl } },
            { member: { user_id: 19, avatar_url: redirOkUrl } },
            // Strictly rejected: HTTPS IP literals, plain HTTP Fake-IP, HTTPS->HTTP downgrade, >fc00::/18, LAN ULA fd00::/8, IPv4-mapped/NAT64/IPv4-compat
            { member: { user_id: 13, avatar_url: 'https://198.18.0.197/literal.png' } },
            { member: { user_id: 14, avatar_url: 'https://[fc00::12]/literal6.png' } },
            { member: { user_id: 15, avatar_url: 'http://plain-http-fakeip.example.com/plain.png' } },
            { member: { user_id: 16, avatar_url: 'https://lan-ula.example.com/ula.png' } },
            { member: { user_id: 17, avatar_url: 'https://v4mapped-fakeip.example.com/mapped.png' } },
            { member: { user_id: 20, avatar_url: 'https://ula-fc-high.example.com/high.png' } },
            { member: { user_id: 21, avatar_url: 'https://nat64-fakeip.example.com/nat64.png' } },
            { member: { user_id: 22, avatar_url: 'https://v4compat-fakeip.example.com/compat.png' } },
            { member: { user_id: 23, avatar_url: redirDowngradeUrl } },
          ],
        },
      })),
      currentUserId: async () => 11,
      webPort: 4173,
      avatarDnsLookup,
      avatarPinnedTransport: {
        httpRequest,
        httpsRequest,
      },
    })
    activeRuntimes.push(runtime)

    const { sessionId, sessionBase } = await openGrantedTeamAgentSession(runtime)
    const data = await queryTeamAgent(runtime, sessionId)
    const members = data.members as Array<{ member: { user_id: number; avatar_url: string } }>

    expect(members[0]?.member.avatar_url).toBe(expectedUserAsset(sessionBase, 11, v4Url))
    expect(members[1]?.member.avatar_url).toBe(expectedUserAsset(sessionBase, 12, dualUrl))
    expect(members[2]?.member.avatar_url).toBe(expectedUserAsset(sessionBase, 18, v6OnlyUrl))
    expect(members[3]?.member.avatar_url).toBe(expectedUserAsset(sessionBase, 19, redirOkUrl))
    for (let i = 4; i < members.length; i += 1) {
      expect(members[i]?.member.avatar_url).toBe('')
    }

    expect(httpRequest).not.toHaveBeenCalled()
    expect(httpsCalls.every((c) => c.rejectUnauthorized === true)).toBe(true)
    expect(httpsCalls.find((c) => c.url.href === v4Url)).toMatchObject({
      servername: 'oss-fakeip-v4.example.com',
      primary: { address: '198.18.0.197', family: 4 },
    })
    // Dual-stack Fake-IP must prioritize IPv4 198.18.0.198 over IPv6 fc00::12
    expect(httpsCalls.find((c) => c.url.href === dualUrl)).toMatchObject({
      servername: 'oss-fakeip-dual.example.com',
      primary: { address: '198.18.0.198', family: 4 },
    })
    // Pure IPv6 upper boundary of fc00::/18 succeeds
    expect(httpsCalls.find((c) => c.url.href === v6OnlyUrl)).toMatchObject({
      servername: 'oss-fakeip-v6only.example.com',
      primary: { address: 'fc00:3fff:ffff:ffff:ffff:ffff:ffff:ffff', family: 6 },
    })
  })

  it('deduplicates rotating OSS presigned avatar URLs across 15s polls, keeps distinct x-oss-process/generic params separate, honors cooldown on failed rotating URLs, and never throws on opaque schemes', async () => {
    const url1 = 'https://jotmo-userfiles.oss-cn-hangzhou.aliyuncs.com/records/files/11/images/01a03bce.jpg?x-oss-credential=AK1&x-oss-date=20261210T093737Z&x-oss-expires=3600&x-oss-process=image%2Fresize%2Cw_256&x-oss-signature=sig_1111&x-oss-signature-version=OSS4-HMAC-SHA256'
    const url2 = 'https://jotmo-userfiles.oss-cn-hangzhou.aliyuncs.com/records/files/11/images/01a03bce.jpg?x-oss-credential=AK1&x-oss-date=20261210T093754Z&x-oss-expires=3600&x-oss-process=image%2Fresize%2Cw_256&x-oss-signature=sig_2222&x-oss-signature-version=OSS4-HMAC-SHA256'
    const urlDifferentProcess = 'https://jotmo-userfiles.oss-cn-hangzhou.aliyuncs.com/records/files/11/images/01a03bce.jpg?x-oss-date=20261210T093754Z&x-oss-process=image%2Fresize%2Cw_64&x-oss-signature=sig_3333'
    const genericSig1 = 'https://cdn.example.com/avatar?signature=v1'
    const genericSig2 = 'https://cdn.example.com/avatar?signature=v2'
    const failing1 = 'https://jotmo-userfiles.oss-cn-hangzhou.aliyuncs.com/records/files/99/missing.jpg?x-oss-date=20261210T093737Z&x-oss-signature=sig_fail1'
    const failing2 = 'https://jotmo-userfiles.oss-cn-hangzhou.aliyuncs.com/records/files/99/missing.jpg?x-oss-date=20261210T093754Z&x-oss-signature=sig_fail2'
    const opaqueFile = 'file:///etc/passwd?x-oss-signature=1&x-oss-date=20261210'
    const opaqueDataSvg = 'data:image/svg+xml;base64,PHN2Zy8+?x-oss-signature=1'

    let poll = 0
    const fetchAvatar = vi.fn(async (url: string) => {
      if (url.includes('/missing.jpg')) return null
      return { data: VALID_WEBP, mimeType: 'image/webp' }
    })

    const runtime = new ArkmeDesktopMiniAppRuntime({
      extensionPost: vi.fn(async (endpoint: string) => {
        if (endpoint === '/api/v1/miniapps/grants/get') throw Object.assign(new Error('not found'), { upstreamStatus: 404 })
        return {} as never
      }),
      runtimeInvoke: vi.fn(async () => {
        poll += 1
        return {
          ok: true as const,
          result: {
            members: [
              { member: { user_id: 11, avatar_url: poll === 1 ? url1 : url2 } },
              { member: { user_id: 11, avatar_url: urlDifferentProcess } },
              { member: { user_id: 12, avatar_url: poll === 1 ? genericSig1 : genericSig2 } },
              { member: { user_id: 99, avatar_url: poll === 1 ? failing1 : failing2 } },
              { member: { user_id: 100, avatar_url: opaqueFile } },
              { member: { user_id: 101, avatar_url: opaqueDataSvg } },
            ],
          },
        }
      }),
      currentUserId: async () => 11,
      webPort: 4173,
      fetchAvatar,
    })
    activeRuntimes.push(runtime)

    const { sessionId } = await openGrantedTeamAgentSession(runtime)
    const first = await queryTeamAgent(runtime, sessionId)
    const second = await queryTeamAgent(runtime, sessionId)

    const m1 = first.members as Array<{ member: { avatar_url: string } }>
    const m2 = second.members as Array<{ member: { avatar_url: string } }>

    // Rotating OSS signature reuses identical handle & avoids re-download
    expect(m1[0]?.member.avatar_url).toContain('/_media/avatar_ta_u11_')
    expect(m2[0]?.member.avatar_url).toBe(m1[0]?.member.avatar_url)
    // Different x-oss-process produces a distinct handle
    expect(m1[1]?.member.avatar_url).toContain('/_media/avatar_ta_u11_')
    expect(m1[1]?.member.avatar_url).not.toBe(m1[0]?.member.avatar_url)
    // Generic `?signature=v1` vs `?signature=v2` without cloud markers stay distinct
    expect(m1[2]?.member.avatar_url).toContain('/_media/avatar_ta_u12_')
    expect(m2[2]?.member.avatar_url).toContain('/_media/avatar_ta_u12_')
    expect(m2[2]?.member.avatar_url).not.toBe(m1[2]?.member.avatar_url)
    // Failed rotating presigned URL hits cooldown on poll 2 (only 1 fetch total for /missing.jpg)
    expect(m1[3]?.member.avatar_url).toBe('')
    expect(m2[3]?.member.avatar_url).toBe('')
    // Opaque schemes with presigned query params scrub cleanly to "" without throwing
    expect(m1[4]?.member.avatar_url).toBe('')
    expect(m1[5]?.member.avatar_url).toBe('')

    const missingCalls = fetchAvatar.mock.calls.filter(([u]) => u.includes('/missing.jpg'))
    expect(missingCalls).toHaveLength(1)
    // Total fetches across 2 polls: url1 (1) + urlDifferentProcess (1) + genericSig1 (1) + genericSig2 (1) + failing1 (1) = 5
    expect(fetchAvatar).toHaveBeenCalledTimes(5)

    // Cancel-and-retry regression: aborting the last waiter on a presigned URL must evict dedupKey
    // immediately so a retry with a rotated signature starts a fresh fetch even before the aborted fetch settles.
    let releaseFirstAborted: (() => void) | undefined
    let cancelCalls = 0
    const cancelFetchAvatar = vi.fn(async (_url: string) => {
      cancelCalls += 1
      if (cancelCalls === 1) {
        await new Promise<void>((resolve) => {
          releaseFirstAborted = resolve
        })
        return null
      }
      return { data: VALID_WEBP, mimeType: 'image/webp' }
    })
    let cancelPoll = 0
    const cancelRuntime = new ArkmeDesktopMiniAppRuntime({
      extensionPost: vi.fn(async (endpoint: string) => {
        if (endpoint === '/api/v1/miniapps/grants/get') throw Object.assign(new Error('not found'), { upstreamStatus: 404 })
        return {} as never
      }),
      runtimeInvoke: vi.fn(async () => {
        cancelPoll += 1
        return {
          ok: true as const,
          result: { members: [{ member: { user_id: 11, avatar_url: cancelPoll === 1 ? url1 : url2 } }] },
        }
      }),
      currentUserId: async () => 11,
      webPort: 4173,
      fetchAvatar: cancelFetchAvatar,
    })
    activeRuntimes.push(cancelRuntime)
    const cancelSession = await openGrantedTeamAgentSession(cancelRuntime)
    const abortCtrl = new AbortController()
    const firstAbortedPromise = cancelRuntime.handleBridgeCall({
      sessionId: cancelSession.sessionId,
      signal: abortCtrl.signal,
      envelope: {
        v: 1,
        type: 'request',
        id: 'req_cancel_presigned_1',
        source: 'web',
        target: 'host',
        method: 'mp.data.teamAgent.query',
        params: { action: 'timeline/overview', payload: {} },
      },
    })
    await new Promise((r) => setTimeout(r, 15))
    abortCtrl.abort(new Error('caller_cancelled'))
    await firstAbortedPromise

    // Retry with rotated signature BEFORE the first aborted fetch settles
    const retried = await queryTeamAgent(cancelRuntime, cancelSession.sessionId)
    const retriedAvatar = (retried.members as Array<{ member: { avatar_url: string } }>)[0]?.member.avatar_url
    expect(retriedAvatar).toContain('/_media/avatar_ta_u11_')
    expect(cancelFetchAvatar).toHaveBeenCalledTimes(2)
    releaseFirstAborted?.()
    await new Promise((r) => setTimeout(r, 10))
    // Settling the stale aborted fetch must not break subsequent cached queries
    const afterSettle = await queryTeamAgent(cancelRuntime, cancelSession.sessionId)
    expect((afterSettle.members as Array<{ member: { avatar_url: string } }>)[0]?.member.avatar_url).toBe(retriedAvatar)
    expect(cancelFetchAvatar).toHaveBeenCalledTimes(2)
  })
})
