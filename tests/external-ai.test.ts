import { createServer } from 'node:http'
import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  assertExternalAiGrantId, assertExternalAiLoopbackCallbackPrefix, externalAiGrantBucket,
  parseExternalAiApiKeyCreateResult, parseExternalAiApiKeyGrants, parseExternalAiGrantPage,
  parseExternalAiOAuthDecisionRedirect, parseExternalAiPendingOAuthRequest, parseExternalAiRevocableId,
} from '../src/external-ai.js'
import {
  assertLocalMcpConfigWritable, planLocalMcpConfigRemoval, planLocalMcpConfigWrite,
  resolveLocalMcpConfigPath,
} from '../src/external-ai-local-config.js'
import { createArkmeHostApi } from '../src/host-api.js'
import { registerExternalAiGrantTool } from '../src/openapi-mcp/status-tool.js'
import { ArkmeSdk } from '../src/sdk/index.js'

const id = 'a'.repeat(43)
const approvedAt = '2026-11-23T07:00:00Z'
const manageUrl = 'https://openapi.jotmo.cc/oauth/connections'
const known = { id, platform: 'workbuddy' as const, approvedAt }
const servers: ReturnType<typeof createServer>[] = []
afterEach(async () => { for (const server of servers.splice(0)) await new Promise<void>(resolve => server.close(() => resolve())) })

describe('external AI authorization surfaces', () => {
  it('preserves known and legacy grants, parses client_name, validates cursors and drops excess fields', async () => {
    const raw = { items: [
      { id, platform: 'workbuddy', approved_at: approvedAt, access_token: 'must-not-leak' },
      { id: 'b'.repeat(43), platform: 'unrecognized', approved_at: approvedAt },
      { id: 'c'.repeat(43), platform: 'unknown', client_name: 'Codex', approved_at: approvedAt },
      { id: 'd'.repeat(43), platform: 'unknown', client_name: 'Claude Code (jotmo)', approved_at: approvedAt },
      { id: 'e'.repeat(43), platform: 'unknown', client_name: 'bad\nname', approved_at: approvedAt },
    ], next: id }
    await expect(parseExternalAiGrantPage(Response.json(raw), manageUrl)).resolves.toEqual({
      grants: [
        known,
        { id: 'b'.repeat(43), platform: 'unknown', approvedAt },
        { id: 'c'.repeat(43), platform: 'unknown', clientName: 'Codex', approvedAt },
        { id: 'd'.repeat(43), platform: 'unknown', clientName: 'Claude Code (jotmo)', approvedAt },
        { id: 'e'.repeat(43), platform: 'unknown', approvedAt },
      ],
      next: id,
      manageUrl,
    })
    expect(externalAiGrantBucket({ platform: 'unknown', clientName: 'Codex' })).toBe('codex')
    expect(externalAiGrantBucket({ platform: 'unknown', clientName: 'Claude Code (jotmo)' })).toBe('claude')
    expect(externalAiGrantBucket({ platform: 'unknown', clientName: 'Antigravity' })).toBe('antigravity')
    expect(externalAiGrantBucket({ platform: 'unknown', clientName: 'Google Antigravity' })).toBe('antigravity')
    expect(externalAiGrantBucket({ platform: 'unknown', clientName: 'Cursor' })).toBeUndefined()
    expect(externalAiGrantBucket({ platform: 'claude' })).toBe('claude')
    await expect(parseExternalAiGrantPage(Response.json({ items: null, next: '' }), manageUrl)).resolves.toEqual({ grants: [], manageUrl })
    await expect(parseExternalAiGrantPage(Response.json({ ...raw, next: 'bad' }), manageUrl)).rejects.toMatchObject({ code: 'external-ai-contract' })
    expect(() => assertExternalAiGrantId('bad')).toThrow()
  })

  it('allows only the local same-origin UI to revoke, decide OAuth, or connect local API-key clients', async () => {
    const revoke = vi.fn(async () => undefined)
    const getPending = vi.fn(async () => ({ nickname: '林小满', scope: 'mcp:full', platform: 'unknown', clientName: 'Codex', clientVerified: false, workBuddyMarket: false }))
    const decide = vi.fn(async () => ({ approved: true, callbackDelivered: true }))
    const connectLocal = vi.fn(async () => ({
      grant: { id: 'apikey:0123456789abcdef01234567', platform: 'unknown', approvedAt, clientName: 'Antigravity', credentialKind: 'api-key' },
    }))
    const opts = { expectedPort: 0, allowNonLoopback: false }
    const server = createServer(createArkmeHostApi({
      revokeExternalAiGrant: revoke,
      getExternalAiPendingOAuthRequest: getPending,
      decideExternalAiOAuth: decide,
      connectExternalAiLocalClient: connectLocal,
    } as never, opts))
    servers.push(server)
    await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve))
    const address = server.address()
    if (!address || typeof address === 'string') throw new Error('missing test address')
    opts.expectedPort = address.port
    const endpoint = `http://127.0.0.1:${address.port}`
    const revokeBody = JSON.stringify({ operation: 'external-ai.grants.revoke', params: { expectedAccountScope: 'prod:42', id, userId: 99 } })
    expect((await fetch(endpoint, { method: 'POST', body: revokeBody })).status).toBe(403)
    expect((await fetch(endpoint, { method: 'POST', headers: { Origin: 'https://other.example' }, body: revokeBody })).status).toBe(403)
    expect((await fetch(endpoint, { method: 'POST', headers: { Origin: endpoint }, body: revokeBody })).status).toBe(200)
    expect(revoke).toHaveBeenCalledExactlyOnceWith('prod:42', id, expect.any(AbortSignal))

    const reqBody = JSON.stringify({ operation: 'external-ai.oauth.request', params: { expectedAccountScope: 'prod:42', id } })
    expect((await fetch(endpoint, { method: 'POST', body: reqBody })).status).toBe(403)
    expect((await fetch(endpoint, { method: 'POST', headers: { Origin: 'https://other.example' }, body: reqBody })).status).toBe(403)
    expect((await fetch(endpoint, { method: 'POST', headers: { Origin: endpoint }, body: reqBody })).status).toBe(200)
    expect(getPending).toHaveBeenCalledExactlyOnceWith('prod:42', id, expect.any(AbortSignal))

    const cbPrefix = 'http://127.0.0.1:54321/callback/abc123'
    const decideBody = JSON.stringify({
      operation: 'external-ai.oauth.decide',
      params: { expectedAccountScope: 'prod:42', id, approve: true, scope: 'mcp:full', expectedCallbackPrefix: cbPrefix },
    })
    expect((await fetch(endpoint, { method: 'POST', body: decideBody })).status).toBe(403)
    expect((await fetch(endpoint, { method: 'POST', headers: { Origin: 'https://other.example' }, body: decideBody })).status).toBe(403)
    const decideRes = await fetch(endpoint, { method: 'POST', headers: { Origin: endpoint }, body: decideBody })
    expect(decideRes.status).toBe(200)
    expect(await decideRes.json()).toEqual({ ok: true, value: { approved: true, callbackDelivered: true } })
    expect(decide).toHaveBeenCalledExactlyOnceWith('prod:42', id, true, 'mcp:full', cbPrefix, expect.any(AbortSignal))

    const localBody = JSON.stringify({
      operation: 'external-ai.local-client.connect',
      params: { expectedAccountScope: 'prod:42', target: 'antigravity' },
    })
    expect((await fetch(endpoint, { method: 'POST', body: localBody })).status).toBe(403)
    expect((await fetch(endpoint, { method: 'POST', headers: { Origin: 'https://other.example' }, body: localBody })).status).toBe(403)
    const badTarget = JSON.stringify({
      operation: 'external-ai.local-client.connect',
      params: { expectedAccountScope: 'prod:42', target: 'cursor' },
    })
    expect((await fetch(endpoint, { method: 'POST', headers: { Origin: endpoint }, body: badTarget })).status).toBe(400)
    const localRes = await fetch(endpoint, { method: 'POST', headers: { Origin: endpoint }, body: localBody })
    expect(localRes.status).toBe(200)
    expect(connectLocal).toHaveBeenCalledExactlyOnceWith('prod:42', 'antigravity', expect.any(AbortSignal))
  })

  it('safely plans Claude Code & Antigravity local MCP writes, protects custom configs, and removes only matching revoked keys', async () => {
    const keyId1 = '0123456789abcdef01234567'
    const keyId2 = 'fedcba9876543210fedcba98'
    const rawKey1 = `arkme_${keyId1}_${'A'.repeat(43)}`
    const rawKey2 = `arkme_${keyId2}_${'B'.repeat(43)}`

    expect(parseExternalAiRevocableId(id)).toEqual({ kind: 'oauth', id })
    expect(parseExternalAiRevocableId(`apikey:${keyId1}`)).toEqual({ kind: 'api-key', keyId: keyId1 })
    expect(() => parseExternalAiRevocableId('apikey:invalid')).toThrow()

    expect(resolveLocalMcpConfigPath('claude-code', { platform: 'darwin', env: {}, homeDir: '/Users/alice' }))
      .toBe('/Users/alice/.claude.json')
    expect(resolveLocalMcpConfigPath('antigravity', { platform: 'darwin', env: {}, homeDir: '/Users/alice' }))
      .toBe('/Users/alice/.gemini/config/mcp_config.json')

    // 1) Antigravity write preserves unrelated servers
    const initialAg = JSON.stringify({ mcpServers: { 'chrome-devtools': { command: 'npx', args: ['-y', 'chrome-devtools-mcp'] } } })
    const plannedAg = planLocalMcpConfigWrite(initialAg, 'antigravity', 'https://openapi.jotmo.cc/mcp', rawKey1)
    expect(plannedAg.previousKeyId).toBeUndefined()
    expect(JSON.parse(plannedAg.content)).toEqual({
      mcpServers: {
        'chrome-devtools': { command: 'npx', args: ['-y', 'chrome-devtools-mcp'] },
        jotmo: { serverUrl: 'https://openapi.jotmo.cc/mcp', headers: { Authorization: `Bearer ${rawKey1}` } },
      },
    })

    // 2) Reconnecting Antigravity replaces managed key and returns previousKeyId for server cleanup
    const replacedAg = planLocalMcpConfigWrite(plannedAg.content, 'antigravity', 'https://openapi.jotmo.cc/mcp', rawKey2)
    expect(replacedAg.previousKeyId).toBe(keyId1)

    // 3) Revoking old keyId1 does NOT remove newer keyId2; revoking keyId2 cleanly removes jotmo
    expect(planLocalMcpConfigRemoval(replacedAg.content, 'antigravity', keyId1)).toBeNull()
    const removedAg = planLocalMcpConfigRemoval(replacedAg.content, 'antigravity', keyId2)
    expect(removedAg).not.toBeNull()
    expect(JSON.parse(removedAg!)).toEqual({
      mcpServers: { 'chrome-devtools': { command: 'npx', args: ['-y', 'chrome-devtools-mcp'] } },
    })

    // 4) Claude Code upgrades plain OAuth entry cleanly, but refuses custom headers
    const plainClaude = JSON.stringify({ mcpServers: { jotmo: { type: 'http', url: 'https://openapi.jotmo.cc/mcp' } }, theme: 'dark' })
    const plannedClaude = planLocalMcpConfigWrite(plainClaude, 'claude-code', 'https://openapi.jotmo.cc/mcp', rawKey1)
    expect(JSON.parse(plannedClaude.content)).toEqual({
      theme: 'dark',
      mcpServers: {
        jotmo: { type: 'http', url: 'https://openapi.jotmo.cc/mcp', headers: { Authorization: `Bearer ${rawKey1}` } },
      },
    })
    const customClaude = JSON.stringify({
      mcpServers: { jotmo: { type: 'http', url: 'https://openapi.jotmo.cc/mcp', headers: { 'X-Custom': '1' } } },
    })
    expect(() => assertLocalMcpConfigWritable(customClaude, 'claude-code')).toThrow()

    // 5) API key create & list parsers filter strictly to managed Claude Code / Antigravity keys
    const created = await parseExternalAiApiKeyCreateResult(Response.json({
      code: 200,
      data: { key_id: keyId1, name: 'Antigravity', create_at: Date.parse(approvedAt), key: rawKey1 },
    }), 'Antigravity')
    expect(created.grant).toEqual({
      id: `apikey:${keyId1}`,
      platform: 'unknown',
      approvedAt: new Date(approvedAt).toISOString(),
      clientName: 'Antigravity',
      credentialKind: 'api-key',
    })

    const listed = await parseExternalAiApiKeyGrants(Response.json({
      code: 200,
      data: {
        items: [
          { key_id: keyId1, name: 'Antigravity', create_at: Date.parse(approvedAt), can_configure_webhook: true },
          { key_id: keyId2, name: 'Claude Code', create_at: Date.parse(approvedAt), can_configure_webhook: true },
          { key_id: 'aaaaaaaaaaaaaaaaaaaaaaaa', name: 'My Personal Script', create_at: Date.parse(approvedAt), can_configure_webhook: true },
          { key_id: 'bbbbbbbbbbbbbbbbbbbbbbbb', name: 'Antigravity', create_at: Date.parse(approvedAt), can_configure_webhook: false },
        ],
      },
    }))
    expect(listed.map(g => g.clientName)).toEqual(['Antigravity', 'Claude Code'])
  })

  it('strictly validates native OAuth pending requests, loopback prefixes, and decision callbacks without leaking codes', async () => {
    const prefix = assertExternalAiLoopbackCallbackPrefix('http://127.0.0.1:54321/callback/nonce1')
    expect(prefix).toBe('http://127.0.0.1:54321/callback/nonce1')
    expect(() => assertExternalAiLoopbackCallbackPrefix('https://evil.example/callback')).toThrow()
    expect(() => assertExternalAiLoopbackCallbackPrefix('http://127.0.0.1:54321/callback/nonce1?x=1')).toThrow()
    expect(() => assertExternalAiLoopbackCallbackPrefix('http://127.0.0.1/callback')).toThrow()

    await expect(parseExternalAiPendingOAuthRequest(Response.json({
      nickname: '林小满',
      scope: 'mcp:full',
      platform: 'unknown',
      client_name: 'Codex',
      client_verified: false,
      workbuddy_market: false,
      secret_field: 'dropped',
    }))).resolves.toEqual({
      nickname: '林小满',
      scope: 'mcp:full',
      platform: 'unknown',
      clientName: 'Codex',
      clientVerified: false,
      workBuddyMarket: false,
    })

    const validCallback = `${prefix}?code=wb_code_secret&state=st1`
    await expect(parseExternalAiOAuthDecisionRedirect(Response.json({ redirect: validCallback }), prefix, true))
      .resolves.toBe(validCallback)
    await expect(parseExternalAiOAuthDecisionRedirect(Response.json({ redirect: 'http://127.0.0.1:9999/callback/other?code=abc' }), prefix, true))
      .rejects.toMatchObject({ code: 'external-ai-contract' })
    await expect(parseExternalAiOAuthDecisionRedirect(Response.json({ redirect: `${prefix}?error=access_denied` }), prefix, true))
      .rejects.toMatchObject({ code: 'external-ai-contract' })
  })

  it('provides a typed scoped SDK read and a credential-free tool with a user confirmation destination', async () => {
    const list = vi.fn(async () => ({ grants: [known], manageUrl }))
    const tools: Array<{execute(input: object, scope: object): Promise<string>}> = []
    registerExternalAiGrantTool({ tools: { register: (tool: typeof tools[number]) => tools.push(tool) } } as never, { listExternalAiGrants: list })
    expect(JSON.parse(await tools[0]!.execute({}, {}))).toEqual({ platforms: ['workbuddy'], manageUrl })

    const requests: unknown[] = []
    const sdk = new ArkmeSdk({ fetchImpl: vi.fn(async (_url, init) => {
      const request = JSON.parse(String(init?.body))
      requests.push(request)
      return Response.json({ ok: true, value: request.operation === 'provider.capabilities'
        ? { contractVersion: 1, features: { externalAiGrantsV1: true } } : { grants: [known], manageUrl } })
    }) })
    await expect(sdk.externalAiGrants('prod:42', id)).resolves.toEqual({ grants: [known], manageUrl })
    expect(requests).toContainEqual({ operation: 'external-ai.grants.list', params: { expectedAccountScope: 'prod:42', after: id } })
  })
})
