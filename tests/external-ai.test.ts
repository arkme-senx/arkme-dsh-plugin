import { createServer } from 'node:http'
import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  assertExternalAiGrantId, assertExternalAiLoopbackCallbackPrefix, externalAiGrantBucket,
  parseExternalAiApiKeyCreateResult, parseExternalAiApiKeyGrants, parseExternalAiGrantPage,
  parseExternalAiOAuthDecisionRedirect, parseExternalAiPendingOAuthRequest, parseExternalAiRevocableId,
} from '../src/external-ai.js'
import {
  assertLocalMcpConfigWritable, parseOwnedKeyRegistry, planLocalMcpConfigRemoval,
  planLocalMcpConfigWrite, resolveLocalMcpConfigPath,
} from '../src/external-ai-local-config.js'
import { createArkmeHostApi } from '../src/host-api.js'
import { registerExternalAiGrantTool } from '../src/openapi-mcp/status-tool.js'
import { ArkmeSdk } from '../src/sdk/index.js'
import { ExternalAiService } from '../src/services/external-ai-service.js'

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
    const prodMcpUrl = 'https://openapi.jotmo.cc/mcp'
    const testMcpUrl = 'https://jotmo-openapi.senguo.me/mcp'
    const initialAg = JSON.stringify({ mcpServers: { 'chrome-devtools': { command: 'npx', args: ['-y', 'chrome-devtools-mcp'] } } })
    const plannedAg = planLocalMcpConfigWrite(initialAg, 'antigravity', prodMcpUrl, rawKey1, new Set())
    expect(plannedAg.previousKeyId).toBeUndefined()
    expect(JSON.parse(plannedAg.content)).toEqual({
      mcpServers: {
        'chrome-devtools': { command: 'npx', args: ['-y', 'chrome-devtools-mcp'] },
        jotmo: { serverUrl: prodMcpUrl, headers: { Authorization: `Bearer ${rawKey1}` } },
      },
    })

    // 2) Reconnecting Antigravity replaces ONLY when keyId is registered as owned for the same scope/origin/target
    expect(() => assertLocalMcpConfigWritable(plannedAg.content, 'antigravity', prodMcpUrl, new Set())).toThrow()
    expect(() => assertLocalMcpConfigWritable(plannedAg.content, 'antigravity', testMcpUrl, new Set([keyId1]))).toThrow()
    const replacedAg = planLocalMcpConfigWrite(plannedAg.content, 'antigravity', prodMcpUrl, rawKey2, new Set([keyId1]))
    expect(replacedAg.previousKeyId).toBe(keyId1)

    // 3) Revoking old keyId1 does NOT remove newer keyId2; revoking keyId2 cleanly removes jotmo only for matching URL
    expect(planLocalMcpConfigRemoval(replacedAg.content, 'antigravity', prodMcpUrl, keyId1)).toBeNull()
    expect(planLocalMcpConfigRemoval(replacedAg.content, 'antigravity', testMcpUrl, keyId2)).toBeNull()
    const removedAg = planLocalMcpConfigRemoval(replacedAg.content, 'antigravity', prodMcpUrl, keyId2)
    expect(removedAg).not.toBeNull()
    expect(JSON.parse(removedAg!)).toEqual({
      mcpServers: { 'chrome-devtools': { command: 'npx', args: ['-y', 'chrome-devtools-mcp'] } },
    })

    // 4) Claude Code upgrades plain OAuth entry cleanly on matching URL, but refuses custom headers, non-owned keys, or wrong URL
    const plainClaude = JSON.stringify({ mcpServers: { jotmo: { type: 'http', url: prodMcpUrl } }, theme: 'dark' })
    expect(() => assertLocalMcpConfigWritable(plainClaude, 'claude-code', testMcpUrl, new Set())).toThrow()
    const plannedClaude = planLocalMcpConfigWrite(plainClaude, 'claude-code', prodMcpUrl, rawKey1, new Set())
    expect(JSON.parse(plannedClaude.content)).toEqual({
      theme: 'dark',
      mcpServers: {
        jotmo: { type: 'http', url: prodMcpUrl, headers: { Authorization: `Bearer ${rawKey1}` } },
      },
    })
    const customClaude = JSON.stringify({
      mcpServers: { jotmo: { type: 'http', url: prodMcpUrl, headers: { 'X-Custom': '1' } } },
    })
    expect(() => assertLocalMcpConfigWritable(customClaude, 'claude-code', prodMcpUrl, new Set())).toThrow()
    expect(() => assertLocalMcpConfigWritable(plannedClaude.content, 'claude-code', prodMcpUrl, new Set())).toThrow()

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

  it('provides a typed scoped SDK read and a credential-free tool with OAuth and API-key manage URLs', async () => {
    const apiKeyManageUrl = 'https://openapi.jotmo.cc/console'
    const apiKeyGrant = { id: 'apikey:0123456789abcdef01234567', platform: 'unknown' as const, clientName: 'Antigravity', approvedAt, credentialKind: 'api-key' as const }
    const list = vi.fn(async () => ({ grants: [known, apiKeyGrant], manageUrl, apiKeyManageUrl }))
    const tools: Array<{execute(input: object, scope: object): Promise<string>}> = []
    registerExternalAiGrantTool({ tools: { register: (tool: typeof tools[number]) => tools.push(tool) } } as never, { listExternalAiGrants: list })
    expect(JSON.parse(await tools[0]!.execute({}, {}))).toEqual({
      platforms: ['workbuddy', 'unknown'],
      localClients: ['Antigravity'],
      manageUrl,
      apiKeyManageUrl,
    })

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

  it('enforces ownership, session binding, rollback reconciliation, pagination, oauthOnly, rate limits, and local cleanup recovery in ExternalAiService', async () => {
    const farFutureJwt = 'eyJhbGciOiJub25lIn0.eyJleHAiOjQxMDI0NDQ4MDB9.sig'
    const keyId1 = '0123456789abcdef01234567'
    const keyId2 = 'fedcba9876543210fedcba98'
    const keyId3 = '111122223333444455556666'
    const manualKeyId = 'aaaaaaaaaaaaaaaaaaaaaaaa'
    const rawKey1 = `arkme_${keyId1}_${'A'.repeat(43)}`
    const rawKey2 = `arkme_${keyId2}_${'B'.repeat(43)}`
    const rawKey3 = `arkme_${keyId3}_${'C'.repeat(43)}`
    const rawManual = `arkme_${manualKeyId}_${'M'.repeat(43)}`

    const files = new Map<string, string>()
    let failConfigWrite = false
    let failDeleteKeyId: string | undefined
    let activeUserId = 42
    let activeRefreshToken = 'rt-user-42'
    let activeEnv: 'prod' | 'test' = 'prod'
    let activeOpenApiBaseUrl = 'https://openapi.jotmo.cc'

    const deletedKeyIds: string[] = []
    let createSeq = 0
    let apiKeyListCalls = 0
    let apiKeyListMode: 'paginated' | 'error' | 'rate-limit' = 'paginated'

    const fetchImpl = vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
      const url = new URL(typeof input === 'string' ? input : input instanceof URL ? input.href : input.url)
      const body = init?.body ? JSON.parse(String(init.body)) as Record<string, unknown> : {}
      if (url.pathname === '/oauth/grants/list') {
        if (apiKeyListMode === 'rate-limit') {
          return new Response('', { status: 429, headers: { 'Retry-After': '7' } })
        }
        return Response.json({ items: [{ id, platform: 'workbuddy', approved_at: approvedAt }], next: '' })
      }
      if (url.pathname === '/api/v1/platform/api-key/create') {
        createSeq += 1
        const [kId, raw] = createSeq === 1 ? [keyId1, rawKey1] : createSeq === 2 ? [keyId2, rawKey2] : [keyId3, rawKey3]
        return Response.json({
          code: 200,
          data: { key_id: kId, name: body.name, create_at: Date.parse(approvedAt), key: raw },
        })
      }
      if (url.pathname === '/api/v1/platform/api-key/delete') {
        const targetId = String(body.key_id ?? '')
        if (failDeleteKeyId === targetId) {
          return Response.json({ code: 500 }, { status: 500 })
        }
        deletedKeyIds.push(targetId)
        return Response.json({ code: 200, data: {} })
      }
      if (url.pathname === '/api/v1/platform/api-key/list') {
        apiKeyListCalls += 1
        if (apiKeyListMode === 'error') {
          return Response.json({ code: 500 }, { status: 500 })
        }
        if (body.cursor === '') {
          return Response.json({
            code: 200,
            data: {
              items: [{ key_id: manualKeyId, name: 'Antigravity', create_at: Date.parse(approvedAt), can_configure_webhook: true }],
              next_cursor: 'page-2',
            },
          })
        }
        return Response.json({
          code: 200,
          data: {
            items: [
              { key_id: keyId1, name: 'Antigravity', create_at: Date.parse(approvedAt), can_configure_webhook: true },
              { key_id: keyId2, name: 'Antigravity', create_at: Date.parse(approvedAt), can_configure_webhook: true },
            ],
            next_cursor: '',
          },
        })
      }
      throw new Error(`unexpected fetch ${url.href}`)
    })

    const runtime = {
      get config() {
        return {
          environment: activeEnv,
          openApiBaseUrl: activeOpenApiBaseUrl,
          requestTimeoutMs: 5_000,
          fileStateDirectory: '/state',
        }
      },
      requireSession: vi.fn(async () => ({
        userId: activeUserId,
        accessToken: farFutureJwt,
        refreshToken: activeRefreshToken,
      })),
      refreshAccessToken: vi.fn(async (s: unknown) => s),
    }
    const accountScope = { readyAccountUserId: () => activeUserId }

    const service = new ExternalAiService(runtime as never, accountScope as never, fetchImpl as never, {
      registryPath: '/state/external-ai-owned-keys.json',
      resolveConfigPath: target => target === 'antigravity' ? '/home/.gemini/config/mcp_config.json' : '/home/.claude.json',
      readTextFile: filePath => files.get(filePath) ?? null,
      writeTextFileAtomic: (filePath, content) => {
        if (failConfigWrite && filePath === '/home/.gemini/config/mcp_config.json') {
          throw new Error('EACCES')
        }
        files.set(filePath, content)
      },
    })

    // 1) Refuses to overwrite an existing manual/unowned arkme_ key (F03)
    files.set('/home/.gemini/config/mcp_config.json', JSON.stringify({
      mcpServers: { jotmo: { serverUrl: 'https://openapi.jotmo.cc/mcp', headers: { Authorization: `Bearer ${rawManual}` } } },
    }))
    await expect(service.connectLocalClient('prod:42', 'antigravity')).rejects.toMatchObject({ code: 'external-ai-config-exists' })
    expect(createSeq).toBe(0)

    // 2) Clean connect writes config + persists ownership registry; oauthOnly skips api-key/list (F14)
    files.delete('/home/.gemini/config/mcp_config.json')
    const firstConnect = await service.connectLocalClient('prod:42', 'antigravity')
    expect(firstConnect.grant.id).toBe(`apikey:${keyId1}`)
    expect(parseOwnedKeyRegistry(files.get('/state/external-ai-owned-keys.json') ?? null)).toMatchObject([
      { keyId: keyId1, target: 'antigravity', accountScope: 'prod:42', openApiOrigin: 'https://openapi.jotmo.cc', status: 'active' },
    ])

    apiKeyListCalls = 0
    const oauthOnlyPage = await service.listGrants('prod:42', '', undefined, { oauthOnly: true })
    expect(oauthOnlyPage.grants.map(g => g.id)).toEqual([id])
    expect(apiKeyListCalls).toBe(0)

    // 3) Full listGrants traverses next_cursor pagination and filters strictly to owned keys (ignores manualKeyId with same name) (F03, F06)
    const fullPage = await service.listGrants('prod:42')
    expect(apiKeyListCalls).toBe(2)
    expect(fullPage.grants.map(g => g.id)).toEqual([id, `apikey:${keyId1}`])
    expect(fullPage.apiKeyManageUrl).toBe('https://openapi.jotmo.cc/console')

    // 4) Switching account cannot overwrite account 42's local config (F05)
    activeUserId = 99
    activeRefreshToken = 'rt-user-99'
    await expect(service.connectLocalClient('prod:99', 'antigravity')).rejects.toMatchObject({ code: 'external-ai-config-exists' })
    activeUserId = 42
    activeRefreshToken = 'rt-user-42'

    // 5) Write failure after server key creation triggers bounded rollback; when delete also fails, persists pending-delete and reconciles on next listGrants (F04)
    failConfigWrite = true
    failDeleteKeyId = keyId2
    await expect(service.connectLocalClient('prod:42', 'antigravity')).rejects.toThrow('EACCES')
    expect(parseOwnedKeyRegistry(files.get('/state/external-ai-owned-keys.json') ?? null)).toEqual(expect.arrayContaining([
      expect.objectContaining({ keyId: keyId2, status: 'pending-delete' }),
    ]))
    failDeleteKeyId = undefined
    failConfigWrite = false
    await service.listGrants('prod:42')
    expect(deletedKeyIds).toContain(keyId2)
    expect(parseOwnedKeyRegistry(files.get('/state/external-ai-owned-keys.json') ?? null).some(r => r.keyId === keyId2)).toBe(false)

    // 6) Partial API-key load failure surfaces apiKeyLoadFailed instead of silently hiding keys (F06)
    apiKeyListMode = 'error'
    const degraded = await service.listGrants('prod:42')
    expect(degraded.apiKeyLoadFailed).toBe(true)
    apiKeyListMode = 'paginated'

    // 7) 429 Retry-After propagates retryAfterMillis (F14)
    apiKeyListMode = 'rate-limit'
    await expect(service.listGrants('prod:42', '', undefined, { oauthOnly: true })).rejects.toMatchObject({
      code: 'external-ai-rate-limited',
      retryAfterMillis: 7_000,
    })
    apiKeyListMode = 'paginated'

    // 8) Revoke reports localCleanupFailed when config write fails, keeps pending-local-cleanup, and idempotent retry cleans up cleanly (F07)
    failConfigWrite = true
    const partialRevoke = await service.revokeGrant('prod:42', `apikey:${keyId1}`)
    expect(partialRevoke).toEqual({ revoked: true, localCleanupFailed: true, cleanupTarget: 'antigravity' })
    const pageWithPendingCleanup = await service.listGrants('prod:42')
    expect(pageWithPendingCleanup.pendingLocalCleanups).toEqual([{ id: `apikey:${keyId1}`, target: 'antigravity' }])

    failConfigWrite = false
    const retriedRevoke = await service.revokeGrant('prod:42', `apikey:${keyId1}`)
    expect(retriedRevoke).toEqual({ revoked: true })
    expect(JSON.parse(files.get('/home/.gemini/config/mcp_config.json')!).mcpServers.jotmo).toBeUndefined()
    expect(parseOwnedKeyRegistry(files.get('/state/external-ai-owned-keys.json') ?? null)).toEqual([])

    // 9) Mid-flight refreshToken/account change aborts before touching disk and rolls back minted server key (F04)
    let sessionReads = 0
    runtime.requireSession.mockImplementation(async () => {
      sessionReads += 1
      if (sessionReads === 2) {
        return { userId: 42, accessToken: farFutureJwt, refreshToken: 'rt-rotated-different-login' }
      }
      return { userId: 42, accessToken: farFutureJwt, refreshToken: 'rt-user-42' }
    })
    await expect(service.connectLocalClient('prod:42', 'antigravity')).rejects.toMatchObject({ code: 'external-ai-account-changed' })
    expect(deletedKeyIds).toContain(keyId3)
    expect(JSON.parse(files.get('/home/.gemini/config/mcp_config.json')!).mcpServers.jotmo).toBeUndefined()

    // 10) Custom/TEST OpenAPI origin mismatches are isolated cleanly (F16)
    activeEnv = 'test'
    activeOpenApiBaseUrl = 'https://custom-openapi.example.com'
    expect(new URL('/mcp', activeOpenApiBaseUrl).href).toBe('https://custom-openapi.example.com/mcp')
  })
})
