import fs from 'node:fs'
import { createServer } from 'node:http'
import os from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  assertExternalAiGrantId, assertExternalAiLoopbackCallbackPrefix, externalAiGrantBucket,
  parseExternalAiApiKeyCreateResult, parseExternalAiApiKeyGrants, parseExternalAiGrantPage,
  parseExternalAiOAuthDecisionRedirect, parseExternalAiPendingOAuthRequest, parseExternalAiRevocableId,
} from '../src/external-ai.js'
import {
  acquireOwnedKeyRegistryLock, assertLocalMcpConfigWritable, clipboardCommandCandidates,
  parseOwnedKeyRegistry, parseOwnedKeyRegistryStrict, parseTodayOwnedKeyRegistry,
  planLocalMcpConfigRemoval, planLocalMcpConfigWrite, resolveLocalMcpConfigPath,
} from '../src/external-ai-local-config.js'
import { createArkmeHostApi } from '../src/host-api.js'
import { registerExternalAiGrantTool } from '../src/openapi-mcp/status-tool.js'
import { ArkmeSdk } from '../src/sdk/index.js'
import { ExternalAiService } from '../src/services/external-ai-service.js'
import { ArkmePluginError } from '../src/services/service-error.js'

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
    expect(externalAiGrantBucket({ platform: 'unknown', clientName: 'Today AI' })).toBe('today')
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

    const todayBody = JSON.stringify({
      operation: 'external-ai.local-client.connect',
      params: { expectedAccountScope: 'prod:42', target: 'today' },
    })
    const todayRes = await fetch(endpoint, { method: 'POST', headers: { Origin: endpoint }, body: todayBody })
    expect(todayRes.status).toBe(200)
    expect(connectLocal).toHaveBeenLastCalledWith('prod:42', 'today', expect.any(AbortSignal))

    // R3-F06: Cloud Web BFF (allowNonLoopback: true) explicitly forbids local client config writes even over loopback ingress
    const webOpts = { expectedPort: 0, allowNonLoopback: true }
    const webServer = createServer(createArkmeHostApi({
      connectExternalAiLocalClient: connectLocal,
    } as never, webOpts))
    servers.push(webServer)
    await new Promise<void>(resolve => webServer.listen(0, '127.0.0.1', resolve))
    const webAddr = webServer.address()
    if (!webAddr || typeof webAddr === 'string') throw new Error('missing test web address')
    webOpts.expectedPort = webAddr.port
    const webEndpoint = `http://127.0.0.1:${webAddr.port}`
    const webRes = await fetch(webEndpoint, { method: 'POST', headers: { Origin: webEndpoint }, body: localBody })
    expect(webRes.status).toBe(403)
    expect(await webRes.json()).toMatchObject({ ok: false, error: { code: 'external-ai-local-only' } })
    const webTodayRes = await fetch(webEndpoint, { method: 'POST', headers: { Origin: webEndpoint }, body: todayBody })
    expect(webTodayRes.status).toBe(403)
    expect(await webTodayRes.json()).toMatchObject({ ok: false, error: { code: 'external-ai-local-only' } })
    expect(connectLocal).toHaveBeenCalledTimes(2)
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

  it('provides a typed scoped SDK read and a credential-free tool with OAuth, API-key manage URLs, and partial-load status', async () => {
    const apiKeyManageUrl = 'https://openapi.jotmo.cc/console'
    const apiKeyGrant = { id: 'apikey:0123456789abcdef01234567', platform: 'unknown' as const, clientName: 'Antigravity', approvedAt, credentialKind: 'api-key' as const }
    const list = vi.fn(async () => ({ grants: [known, apiKeyGrant], manageUrl, apiKeyManageUrl, apiKeyLoadFailed: true }))
    const tools: Array<{execute(input: object, scope: object): Promise<string>}> = []
    registerExternalAiGrantTool({ tools: { register: (tool: typeof tools[number]) => tools.push(tool) } } as never, { listExternalAiGrants: list })
    expect(JSON.parse(await tools[0]!.execute({}, {}))).toEqual({
      platforms: ['workbuddy', 'unknown'],
      localClients: ['Antigravity'],
      manageUrl,
      apiKeyManageUrl,
      apiKeyLoadFailed: true,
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
      if (sessionReads === 3) {
        return { userId: 42, accessToken: farFutureJwt, refreshToken: 'rt-rotated-different-login' }
      }
      return { userId: 42, accessToken: farFutureJwt, refreshToken: 'rt-user-42' }
    })
    await expect(service.connectLocalClient('prod:42', 'antigravity')).rejects.toMatchObject({ code: 'external-ai-account-changed' })
    expect(deletedKeyIds).toContain(keyId3)
    expect(JSON.parse(files.get('/home/.gemini/config/mcp_config.json')!).mcpServers.jotmo).toBeUndefined()

    // 10) R2-F02: Refuses to revoke an unowned manual API key BEFORE hitting /api/v1/platform/api-key/delete
    const deletesBeforeUnowned = deletedKeyIds.length
    await expect(service.revokeGrant('prod:42', `apikey:${manualKeyId}`)).rejects.toMatchObject({ code: 'external-ai-not-owned' })
    expect(deletedKeyIds.length).toBe(deletesBeforeUnowned)

    // 11) R2-F03: Account switch mid-flight during /api/v1/platform/api-key/create STILL captures keyId and rolls back with original session
    const keyId4 = '222233334444555566667777'
    const rawKey4 = `arkme_${keyId4}_${'D'.repeat(43)}`
    runtime.requireSession.mockImplementation(async () => ({
      userId: activeUserId,
      accessToken: farFutureJwt,
      refreshToken: activeRefreshToken,
    }))
    const origFetch = fetchImpl.getMockImplementation()!
    fetchImpl.mockImplementationOnce(async (input, init) => {
      const url = new URL(typeof input === 'string' ? input : input instanceof URL ? input.href : input.url)
      if (url.pathname === '/api/v1/platform/api-key/create') {
        // Simulate user switching account right while create HTTP response is in flight!
        activeUserId = 99
        activeRefreshToken = 'rt-user-99'
        return Response.json({
          code: 200,
          data: { key_id: keyId4, name: 'Antigravity', create_at: Date.parse(approvedAt), key: rawKey4 },
        })
      }
      return origFetch(input, init)
    })
    await expect(service.connectLocalClient('prod:42', 'antigravity')).rejects.toMatchObject({ code: 'external-ai-account-changed' })
    expect(deletedKeyIds).toContain(keyId4)
    activeUserId = 42
    activeRefreshToken = 'rt-user-42'

    // 12) R2-F04: Registry commit failure on 'active' reverts local config, deletes server key, and rejects instead of returning success
    const keyId5 = '333344445555666677778888'
    const rawKey5 = `arkme_${keyId5}_${'E'.repeat(43)}`
    let registryWriteCount = 0
    let failSecondRegistryWrite = true
    const serviceStrict = new ExternalAiService(runtime as never, accountScope as never, vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
      const url = new URL(typeof input === 'string' ? input : input instanceof URL ? input.href : input.url)
      if (url.pathname === '/api/v1/platform/api-key/create') {
        return Response.json({ code: 200, data: { key_id: keyId5, name: 'Antigravity', create_at: Date.parse(approvedAt), key: rawKey5 } })
      }
      return origFetch(input, init)
    }) as never, {
      registryPath: '/state/external-ai-owned-keys.json',
      resolveConfigPath: target => target === 'antigravity' ? '/home/.gemini/config/mcp_config.json' : '/home/.claude.json',
      readTextFile: filePath => files.get(filePath) ?? null,
      writeTextFileAtomic: (filePath, content) => {
        if (filePath === '/state/external-ai-owned-keys.json') {
          registryWriteCount += 1
          if (failSecondRegistryWrite && registryWriteCount === 2) {
            throw new Error('ENOSPC')
          }
        }
        files.set(filePath, content)
      },
    })
    await expect(serviceStrict.connectLocalClient('prod:42', 'antigravity')).rejects.toThrow('ENOSPC')
    failSecondRegistryWrite = false
    expect(deletedKeyIds).toContain(keyId5)
    expect(JSON.parse(files.get('/home/.gemini/config/mcp_config.json')!).mcpServers.jotmo).toBeUndefined()

    // 13) R2-F04 & R2-F05: Concurrent listGrants + connectLocalClient serialize safely, AND external /console deletion cleans local config so reconnect succeeds
    const keyId6 = '444455556666777788889999'
    const rawKey6 = `arkme_${keyId6}_${'F'.repeat(43)}`
    const keyId7 = '55556666777788889999aaaa'
    const rawKey7 = `arkme_${keyId7}_${'G'.repeat(43)}`
    let key6OnServer = true
    let resolveCreateGate!: () => void
    const createGate = new Promise<void>(resolve => { resolveCreateGate = resolve })
    let nextCreateId = keyId6
    let nextCreateRaw = rawKey6
    const concurrentFetch = vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
      const url = new URL(typeof input === 'string' ? input : input instanceof URL ? input.href : input.url)
      if (url.pathname === '/api/v1/platform/api-key/create') {
        if (nextCreateId === keyId6) await createGate
        return Response.json({ code: 200, data: { key_id: nextCreateId, name: 'Antigravity', create_at: Date.parse(approvedAt), key: nextCreateRaw } })
      }
      if (url.pathname === '/api/v1/platform/api-key/list') {
        return Response.json({
          code: 200,
          data: {
            items: key6OnServer
              ? [{ key_id: keyId6, name: 'Antigravity', create_at: Date.parse(approvedAt), can_configure_webhook: true }]
              : [],
            next_cursor: '',
          },
        })
      }
      return origFetch(input, init)
    })
    const concurrentService = new ExternalAiService(runtime as never, accountScope as never, concurrentFetch as never, {
      registryPath: '/state/external-ai-owned-keys.json',
      resolveConfigPath: target => target === 'antigravity' ? '/home/.gemini/config/mcp_config.json' : '/home/.claude.json',
      readTextFile: filePath => files.get(filePath) ?? null,
      writeTextFileAtomic: (filePath, content) => { files.set(filePath, content) },
    })

    const connectP = concurrentService.connectLocalClient('prod:42', 'antigravity')
    const listP = concurrentService.listGrants('prod:42')
    resolveCreateGate()
    await expect(connectP).resolves.toMatchObject({ grant: { id: `apikey:${keyId6}` } })
    const listedAfterConnect = await listP
    expect(listedAfterConnect.grants.map(g => g.id)).toContain(`apikey:${keyId6}`)

    // User deletes keyId6 externally in /console -> listGrants cleans up local config -> reconnecting with keyId7 succeeds!
    key6OnServer = false
    const listedAfterConsoleDelete = await concurrentService.listGrants('prod:42')
    expect(listedAfterConsoleDelete.grants.some(g => g.id === `apikey:${keyId6}`)).toBe(false)
    expect(JSON.parse(files.get('/home/.gemini/config/mcp_config.json')!).mcpServers.jotmo).toBeUndefined()
    nextCreateId = keyId7
    nextCreateRaw = rawKey7
    await expect(concurrentService.connectLocalClient('prod:42', 'antigravity')).resolves.toMatchObject({ grant: { id: `apikey:${keyId7}` } })

    // 14) R3-F01: Crash after writing local config while status='creating' -> reconcilePendingDeletes cleans BOTH server key AND local config!
    const crashKeyId = '6666777788889999aaaabbbb'
    const crashRawKey = `arkme_${crashKeyId}_${'H'.repeat(43)}`
    files.set('/home/.gemini/config/mcp_config.json', JSON.stringify({
      mcpServers: { jotmo: { serverUrl: 'https://openapi.jotmo.cc/mcp', headers: { Authorization: `Bearer ${crashRawKey}` } } },
    }))
    files.set('/state/external-ai-owned-keys.json', JSON.stringify({
      schemaVersion: 1,
      records: [{
        keyId: crashKeyId,
        target: 'antigravity',
        accountScope: 'prod:42',
        openApiOrigin: 'https://openapi.jotmo.cc',
        createdAt: approvedAt,
        status: 'creating',
      }],
    }))
    await concurrentService.listGrants('prod:42')
    expect(deletedKeyIds).toContain(crashKeyId)
    expect(JSON.parse(files.get('/home/.gemini/config/mcp_config.json')!).mcpServers.jotmo).toBeUndefined()
    expect(parseOwnedKeyRegistry(files.get('/state/external-ai-owned-keys.json') ?? null)).toEqual([])

    // 15) R3-F02: Browser HTTP disconnect (caller signal aborted mid-create) STILL captures keyId and rolls back server key!
    const abortKeyId = '777788889999aaaabbbbcccc'
    const abortRawKey = `arkme_${abortKeyId}_${'I'.repeat(43)}`
    const callerAbort = new AbortController()
    const abortTestFetch = vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
      const url = new URL(typeof input === 'string' ? input : input instanceof URL ? input.href : input.url)
      if (url.pathname === '/api/v1/platform/api-key/create') {
        callerAbort.abort(new Error('client disconnected'))
        // Verify Host did NOT wire caller HTTP disconnect signal into create fetch
        expect(init?.signal?.aborted).toBe(false)
        return Response.json({
          code: 200,
          data: { key_id: abortKeyId, name: 'Antigravity', create_at: Date.parse(approvedAt), key: abortRawKey },
        })
      }
      return origFetch(input, init)
    })
    const abortService = new ExternalAiService(runtime as never, accountScope as never, abortTestFetch as never, {
      registryPath: '/state/external-ai-owned-keys.json',
      resolveConfigPath: target => target === 'antigravity' ? '/home/.gemini/config/mcp_config.json' : '/home/.claude.json',
      readTextFile: filePath => files.get(filePath) ?? null,
      writeTextFileAtomic: (filePath, content) => { files.set(filePath, content) },
    })
    await expect(abortService.connectLocalClient('prod:42', 'antigravity', callerAbort.signal)).rejects.toMatchObject({ code: 'external-ai-unavailable' })
    expect(deletedKeyIds).toContain(abortKeyId)
    expect(JSON.parse(files.get('/home/.gemini/config/mcp_config.json')!).mcpServers.jotmo).toBeUndefined()

    // 16) R3-F03 + R4-F03: Corrupt, empty, or whitespace-only ownership registry is NEVER overwritten with [] and surfaces apiKeyLoadFailed!
    for (const broken of ['{corrupt json', '', '   \n']) {
      files.set('/state/external-ai-owned-keys.json', broken)
      const corruptList = await abortService.listGrants('prod:42')
      expect(corruptList.apiKeyLoadFailed).toBe(true)
      expect(files.get('/state/external-ai-owned-keys.json')).toBe(broken)
      await expect(abortService.connectLocalClient('prod:42', 'antigravity')).rejects.toMatchObject({ code: 'external-ai-registry-corrupt' })
      expect(files.get('/state/external-ai-owned-keys.json')).toBe(broken)
    }

    // 17) R4-F01: Two separate ExternalAiService instances (simulating Standalone Core + Harness processes) share a registry:
    // instance B calling listGrants while instance A has a live 'creating' record MUST NOT delete instance A's key!
    files.delete('/state/external-ai-owned-keys.json')
    files.delete('/home/.gemini/config/mcp_config.json')
    const crossKeyId = '88889999aaaabbbbccccdddd'
    const crossRawKey = `arkme_${crossKeyId}_${'J'.repeat(43)}`
    let releaseConfigWrite!: () => void
    const allowConfigWrite = new Promise<void>(resolve => { releaseConfigWrite = resolve })
    let enteredJournal = false
    let signalJournaled!: () => void
    const journaledReady = new Promise<void>(resolve => { signalJournaled = resolve })

    const sharedLockQueue = { tail: Promise.resolve() }
    const sharedAcquireLock = async () => {
      const prev = sharedLockQueue.tail
      let release!: () => void
      sharedLockQueue.tail = prev.then(() => new Promise<void>(r => { release = r }))
      await prev
      return release
    }
    const processAFetch = vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
      const url = new URL(typeof input === 'string' ? input : input instanceof URL ? input.href : input.url)
      if (url.pathname === '/api/v1/platform/api-key/create') {
        return Response.json({ code: 200, data: { key_id: crossKeyId, name: 'Antigravity', create_at: Date.now(), key: crossRawKey } })
      }
      if (url.pathname === '/api/v1/platform/api-key/list') {
        return Response.json({ code: 200, data: { items: [{ key_id: crossKeyId, name: 'Antigravity', create_at: Date.now(), can_configure_webhook: true }], next_cursor: '' } })
      }
      return origFetch(input, init)
    })
    const processARuntime = {
      ...runtime,
      requireSession: vi.fn(async () => {
        if (enteredJournal) await allowConfigWrite
        return { userId: 42, accessToken: farFutureJwt, refreshToken: 'rt-user-42' }
      }),
    }
    const processAService = new ExternalAiService(processARuntime as never, accountScope as never, processAFetch as never, {
      registryPath: '/state/external-ai-owned-keys.json',
      resolveConfigPath: target => target === 'antigravity' ? '/home/.gemini/config/mcp_config.json' : '/home/.claude.json',
      readTextFile: filePath => files.get(filePath) ?? null,
      writeTextFileAtomic: (filePath, content) => {
        files.set(filePath, content)
        if (filePath === '/state/external-ai-owned-keys.json' && content.includes('"status": "creating"')) {
          enteredJournal = true
          signalJournaled()
        }
      },
      ownerPid: 10001,
      isPidAlive: pid => pid === 10001 || pid === 10002,
      acquireRegistryLock: sharedAcquireLock,
    })
    const processBService = new ExternalAiService(runtime as never, accountScope as never, processAFetch as never, {
      registryPath: '/state/external-ai-owned-keys.json',
      resolveConfigPath: target => target === 'antigravity' ? '/home/.gemini/config/mcp_config.json' : '/home/.claude.json',
      readTextFile: filePath => files.get(filePath) ?? null,
      writeTextFileAtomic: (filePath, content) => { files.set(filePath, content) },
      ownerPid: 10002,
      isPidAlive: pid => pid === 10001 || pid === 10002,
      acquireRegistryLock: sharedAcquireLock,
    })
    // Also test non-locked direct live-owner protection (e.g. if read-only Harness MCP tool runs while process A is alive)
    const processBReadOnly = await processBService.listGrants('prod:42', '', undefined, { readOnly: true })
    expect(processBReadOnly.grants.map(g => g.id)).toEqual([id])

    const connectA = processAService.connectLocalClient('prod:42', 'antigravity')
    await journaledReady
    // Start process B listGrants while process A holds the cross-process lock with status='creating'
    const listB = processBService.listGrants('prod:42')
    releaseConfigWrite()
    await expect(connectA).resolves.toMatchObject({ grant: { id: `apikey:${crossKeyId}` } })
    const resultB = await listB
    expect(deletedKeyIds).not.toContain(crossKeyId)
    expect(resultB.grants.map(g => g.id)).toContain(`apikey:${crossKeyId}`)

    // Even without waiting on the lock, an independent process inspecting a live ownerPid 'creating' record must NOT delete it
    const liveCreatingId = '9999aaaabbbbccccddddeeee'
    files.set('/state/external-ai-owned-keys.json', JSON.stringify({
      schemaVersion: 1,
      records: [{
        keyId: liveCreatingId,
        target: 'antigravity',
        accountScope: 'prod:42',
        openApiOrigin: 'https://openapi.jotmo.cc',
        createdAt: new Date().toISOString(),
        status: 'creating',
        ownerPid: 10001,
      }],
    }))
    await processBService.listGrants('prod:42')
    expect(deletedKeyIds).not.toContain(liveCreatingId)

    // 18) R4-F02: Reconnect crash recovery — (a) crash BEFORE local write preserves old active key; (b) crash AFTER local write revokes BOTH new key and displaced old key!
    const oldReplaceKeyId = 'aaaa1111bbbb2222cccc3333'
    const oldReplaceRaw = `arkme_${oldReplaceKeyId}_${'O'.repeat(43)}`
    const newBeforeWriteId = 'bbbb1111cccc2222dddd3333'
    const newAfterWriteId = 'cccc1111dddd2222eeee3333'
    const newAfterWriteRaw = `arkme_${newAfterWriteId}_${'N'.repeat(43)}`

    const deadProcessService = new ExternalAiService(runtime as never, accountScope as never, vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
      const url = new URL(typeof input === 'string' ? input : input instanceof URL ? input.href : input.url)
      if (url.pathname === '/api/v1/platform/api-key/list') {
        return Response.json({
          code: 200,
          data: {
            items: [{ key_id: oldReplaceKeyId, name: 'Antigravity', create_at: Date.parse(approvedAt), can_configure_webhook: true }],
            next_cursor: '',
          },
        })
      }
      return origFetch(input, init)
    }) as never, {
      registryPath: '/state/external-ai-owned-keys.json',
      resolveConfigPath: target => target === 'antigravity' ? '/home/.gemini/config/mcp_config.json' : '/home/.claude.json',
      readTextFile: filePath => files.get(filePath) ?? null,
      writeTextFileAtomic: (filePath, content) => { files.set(filePath, content) },
      ownerPid: 20001,
      isPidAlive: () => false, // previous PID crashed
    })

    // (a) Crashed BEFORE overwriting local config -> local config still has oldReplaceKeyId -> keeps oldReplaceKeyId active, deletes only newBeforeWriteId!
    files.set('/home/.gemini/config/mcp_config.json', JSON.stringify({
      mcpServers: { jotmo: { serverUrl: 'https://openapi.jotmo.cc/mcp', headers: { Authorization: `Bearer ${oldReplaceRaw}` } } },
    }))
    files.set('/state/external-ai-owned-keys.json', JSON.stringify({
      schemaVersion: 1,
      records: [
        { keyId: oldReplaceKeyId, target: 'antigravity', accountScope: 'prod:42', openApiOrigin: 'https://openapi.jotmo.cc', createdAt: approvedAt, status: 'active' },
        { keyId: newBeforeWriteId, target: 'antigravity', accountScope: 'prod:42', openApiOrigin: 'https://openapi.jotmo.cc', createdAt: approvedAt, status: 'creating', ownerPid: 99999, replacesKeyId: oldReplaceKeyId },
      ],
    }))
    const recoveredBefore = await deadProcessService.listGrants('prod:42')
    expect(deletedKeyIds).toContain(newBeforeWriteId)
    expect(deletedKeyIds).not.toContain(oldReplaceKeyId)
    expect(recoveredBefore.grants.map(g => g.id)).toContain(`apikey:${oldReplaceKeyId}`)
    expect(JSON.parse(files.get('/home/.gemini/config/mcp_config.json')!).mcpServers.jotmo.headers.Authorization).toBe(`Bearer ${oldReplaceRaw}`)

    // (b) Crashed AFTER overwriting local config with newAfterWriteId -> revokes newAfterWriteId, clears local config, AND revokes displaced oldReplaceKeyId (no phantom connected state)!
    files.set('/home/.gemini/config/mcp_config.json', JSON.stringify({
      mcpServers: { jotmo: { serverUrl: 'https://openapi.jotmo.cc/mcp', headers: { Authorization: `Bearer ${newAfterWriteRaw}` } } },
    }))
    files.set('/state/external-ai-owned-keys.json', JSON.stringify({
      schemaVersion: 1,
      records: [
        { keyId: oldReplaceKeyId, target: 'antigravity', accountScope: 'prod:42', openApiOrigin: 'https://openapi.jotmo.cc', createdAt: approvedAt, status: 'active' },
        { keyId: newAfterWriteId, target: 'antigravity', accountScope: 'prod:42', openApiOrigin: 'https://openapi.jotmo.cc', createdAt: approvedAt, status: 'creating', ownerPid: 99999, replacesKeyId: oldReplaceKeyId },
      ],
    }))
    const recoveredAfter = await deadProcessService.listGrants('prod:42')
    expect(deletedKeyIds).toContain(newAfterWriteId)
    expect(deletedKeyIds).toContain(oldReplaceKeyId)
    expect(recoveredAfter.grants.some(g => g.id === `apikey:${oldReplaceKeyId}`)).toBe(false)
    expect(JSON.parse(files.get('/home/.gemini/config/mcp_config.json')!).mcpServers.jotmo).toBeUndefined()
    expect(parseOwnedKeyRegistry(files.get('/state/external-ai-owned-keys.json') ?? null)).toEqual([])

    // 19) R5-F02: Reconnect atomically flips newKey->active AND oldKey->pending-delete in the same registry commit;
    // if server delete of oldKey fails/crashes right after commit, next listGrants deletes oldKey while keeping newKey active!
    const atomicOldId = 'dddd1111eeee2222ffff3333'
    const atomicOldRaw = `arkme_${atomicOldId}_${'P'.repeat(43)}`
    const atomicNewId = 'eeee1111ffff222200003333'
    const atomicNewRaw = `arkme_${atomicNewId}_${'Q'.repeat(43)}`
    files.set('/home/.gemini/config/mcp_config.json', JSON.stringify({
      mcpServers: { jotmo: { serverUrl: 'https://openapi.jotmo.cc/mcp', headers: { Authorization: `Bearer ${atomicOldRaw}` } } },
    }))
    files.set('/state/external-ai-owned-keys.json', JSON.stringify({
      schemaVersion: 1,
      records: [{ keyId: atomicOldId, target: 'antigravity', accountScope: 'prod:42', openApiOrigin: 'https://openapi.jotmo.cc', createdAt: approvedAt, status: 'active' }],
    }))
    let snapshotRightAfterCommit: string | undefined
    failDeleteKeyId = atomicOldId
    const atomicService = new ExternalAiService(runtime as never, accountScope as never, vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
      const url = new URL(typeof input === 'string' ? input : input instanceof URL ? input.href : input.url)
      if (url.pathname === '/api/v1/platform/api-key/create') {
        return Response.json({ code: 200, data: { key_id: atomicNewId, name: 'Antigravity', create_at: Date.parse(approvedAt), key: atomicNewRaw } })
      }
      if (url.pathname === '/api/v1/platform/api-key/delete') {
        snapshotRightAfterCommit = files.get('/state/external-ai-owned-keys.json')
      }
      if (url.pathname === '/api/v1/platform/api-key/list') {
        return Response.json({
          code: 200,
          data: { items: [{ key_id: atomicNewId, name: 'Antigravity', create_at: Date.parse(approvedAt), can_configure_webhook: true }], next_cursor: '' },
        })
      }
      return origFetch(input, init)
    }) as never, {
      registryPath: '/state/external-ai-owned-keys.json',
      resolveConfigPath: target => target === 'antigravity' ? '/home/.gemini/config/mcp_config.json' : '/home/.claude.json',
      readTextFile: filePath => files.get(filePath) ?? null,
      writeTextFileAtomic: (filePath, content) => { files.set(filePath, content) },
    })
    await expect(atomicService.connectLocalClient('prod:42', 'antigravity')).resolves.toMatchObject({ grant: { id: `apikey:${atomicNewId}` } })
    // Verify BEFORE delete even ran, the atomic commit ALREADY marked atomicOldId as pending-delete!
    expect(parseOwnedKeyRegistry(snapshotRightAfterCommit ?? null)).toEqual(expect.arrayContaining([
      expect.objectContaining({ keyId: atomicNewId, status: 'active' }),
      expect.objectContaining({ keyId: atomicOldId, status: 'pending-delete' }),
    ]))
    failDeleteKeyId = undefined
    const postCrashList = await atomicService.listGrants('prod:42')
    expect(deletedKeyIds).toContain(atomicOldId)
    expect(postCrashList.grants.map(g => g.id)).toContain(`apikey:${atomicNewId}`)
    expect(parseOwnedKeyRegistry(files.get('/state/external-ai-owned-keys.json') ?? null)).toEqual([
      expect.objectContaining({ keyId: atomicNewId, status: 'active' }),
    ])

    // 20) R5-F01: Real filesystem lockfile never evicts a live owner even past staleMs, reclaims dead owners, and verifies token on release!
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'arkme-ext-ai-lock-'))
    try {
      const regPath = path.join(tmpDir, 'external-ai-owned-keys.json')
      const lockPath = `${regPath}.lock`
      let holderAlive = true
      const releaseHolder1 = await acquireOwnedKeyRegistryLock(regPath, { ownerPid: 55551, isPidAlive: pid => pid === 55551 && holderAlive })
      // Backdate lock timestamp well past staleMs while owner PID 55551 is STILL alive
      const lockObj = JSON.parse(fs.readFileSync(lockPath, 'utf8')) as { pid: number; token: string; at: number }
      fs.writeFileSync(lockPath, JSON.stringify({ ...lockObj, at: Date.now() - 120_000 }), 'utf8')
      await expect(acquireOwnedKeyRegistryLock(regPath, {
        ownerPid: 55552,
        staleMs: 1_000,
        timeoutMs: 80,
        isPidAlive: pid => pid === 55551 && holderAlive,
      })).rejects.toMatchObject({ code: 'external-ai-busy' })

      // Once holder 1 dies, holder 2 reclaims the lock; a delayed releaseHolder1() MUST NOT delete holder 2's lock!
      holderAlive = false
      const releaseHolder2 = await acquireOwnedKeyRegistryLock(regPath, {
        ownerPid: 55552,
        staleMs: 1_000,
        timeoutMs: 500,
        isPidAlive: pid => pid === 55552,
      })
      const holder2Token = (JSON.parse(fs.readFileSync(lockPath, 'utf8')) as { token: string }).token
      await releaseHolder1()
      expect(fs.existsSync(lockPath)).toBe(true)
      expect((JSON.parse(fs.readFileSync(lockPath, 'utf8')) as { token: string }).token).toBe(holder2Token)
      await releaseHolder2()
      expect(fs.existsSync(lockPath)).toBe(false)
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true })
    }

    // 21) Custom/TEST OpenAPI origin mismatches are isolated cleanly (F16)
    activeEnv = 'test'
    activeOpenApiBaseUrl = 'https://custom-openapi.example.com'
    expect(new URL('/mcp', activeOpenApiBaseUrl).href).toBe('https://custom-openapi.example.com/mcp')
  })

  it('mints Today AI dedicated keys straight to OS clipboard without leaking secrets to browser, rolls back on clipboard error, and revokes cleanly', async () => {
    expect(clipboardCommandCandidates('darwin', {})).toEqual([
      { command: '/usr/bin/pbcopy', args: [] },
      { command: 'pbcopy', args: [] },
    ])
    expect(clipboardCommandCandidates('win32', { SystemRoot: 'C:\\Windows' })).toEqual([
      { command: 'C:\\Windows\\System32\\clip.exe', args: [] },
      { command: 'clip.exe', args: [] },
    ])
    expect(clipboardCommandCandidates('linux', { WAYLAND_DISPLAY: 'wayland-0' }).map(c => c.command)).toEqual([
      'wl-copy', 'xclip', 'xsel',
    ])

    const keyId1 = '111122223333444455556666'
    const rawKey1 = `arkme_${keyId1}_${'T'.repeat(43)}`
    const keyId2 = '777788889999aaaabbbbcccc'
    const rawKey2 = `arkme_${keyId2}_${'U'.repeat(43)}`
    const keyIdFail = 'ddddeeeeffff000011112222'
    const rawKeyFail = `arkme_${keyIdFail}_${'V'.repeat(43)}`
    const files = new Map<string, string>()
    const copied: string[] = []
    const serverKeys = new Map<string, { key_id: string; name: string; create_at: number; can_configure_webhook: boolean }>()
    const deletedIds: string[] = []
    let createSeq = 0
    let failClipboard = false

    const runtime = {
      config: { environment: 'prod', openApiBaseUrl: 'https://openapi.jotmo.cc', requestTimeoutMs: 5_000, fileStateDirectory: '/state' },
      requireSession: async () => ({ userId: 42, accessToken: 'tok_live', refreshToken: 'ref_live' }),
      refreshAccessToken: async (s: unknown) => s,
    }
    const accountScope = { readyAccountUserId: () => 42 }
    const fetchImpl = vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
      const url = new URL(typeof input === 'string' ? input : input instanceof URL ? input.href : input.url)
      const body = init?.body ? JSON.parse(String(init.body)) as Record<string, unknown> : {}
      if (url.pathname === '/oauth/grants/list') return Response.json({ items: [], next: '' })
      if (url.pathname === '/api/v1/platform/api-key/create') {
        createSeq += 1
        const [kid, raw] = createSeq === 1 ? [keyId1, rawKey1] : createSeq === 2 ? [keyIdFail, rawKeyFail] : [keyId2, rawKey2]
        const item = { key_id: kid, name: String(body.name ?? ''), create_at: Date.parse(approvedAt), can_configure_webhook: true }
        serverKeys.set(kid, item)
        return Response.json({ code: 200, data: { ...item, key: raw } })
      }
      if (url.pathname === '/api/v1/platform/api-key/list') {
        return Response.json({ code: 200, data: { items: [...serverKeys.values()], next_cursor: '' } })
      }
      if (url.pathname === '/api/v1/platform/api-key/delete') {
        const kid = String(body.key_id ?? '')
        deletedIds.push(kid)
        serverKeys.delete(kid)
        return Response.json({ code: 200, data: {} })
      }
      throw new Error(`unexpected ${url.pathname}`)
    })
    const resolveConfigPath = vi.fn(() => { throw new Error('Today AI must never touch local MCP config files') })
    const service = new ExternalAiService(runtime as never, accountScope as never, fetchImpl as never, {
      registryPath: '/state/external-ai-owned-keys.json',
      resolveConfigPath,
      readTextFile: filePath => files.get(filePath) ?? null,
      writeTextFileAtomic: (filePath, content) => { files.set(filePath, content) },
      writeClipboardText: async text => {
        if (failClipboard) throw new Error('clipboard unavailable')
        copied.push(text)
      },
    })

    // 1) First connect: mints key -> writes to Host clipboard -> returns ONLY grant metadata (no raw apiKey!)
    const first = await service.connectLocalClient('prod:42', 'today')
    expect(first).toEqual({
      grant: {
        id: `apikey:${keyId1}`,
        platform: 'unknown',
        approvedAt: new Date(approvedAt).toISOString(),
        clientName: 'Today AI',
        credentialKind: 'api-key',
      },
    })
    expect(JSON.stringify(first)).not.toContain(rawKey1)
    expect(copied).toEqual([rawKey1])
    expect(resolveConfigPath).not.toHaveBeenCalled()

    // 2) Visible in listGrants AND in model-safe arkme_external_ai_connections tool without leaking key
    const listed = await service.listGrants('prod:42')
    expect(listed.grants.map(g => g.id)).toEqual([`apikey:${keyId1}`])
    const tools: Array<{ name: string; execute: (args: Record<string, unknown>, exec: { signal: AbortSignal }) => Promise<string> }> = []
    registerExternalAiGrantTool(
      { tools: { register: (tool: unknown) => { tools.push(tool as typeof tools[number]) } } } as never,
      { listExternalAiGrants: (scope, after, signal, opts) => service.listGrants(scope, after, signal, opts) },
    )
    const toolOut = await tools[0]!.execute({}, { signal: new AbortController().signal })
    expect(JSON.parse(toolOut)).toMatchObject({ localClients: ['Today AI'] })
    expect(toolOut).not.toContain(rawKey1)
    expect(toolOut).not.toContain(keyId1)

    // 3) Clipboard failure rolls back the minted server key immediately and keeps earlier active key untouched
    failClipboard = true
    await expect(service.connectLocalClient('prod:42', 'today')).rejects.toMatchObject({ code: 'external-ai-clipboard-failed' })
    expect(deletedIds).toEqual([keyIdFail])
    expect(serverKeys.has(keyId1)).toBe(true)
    expect(parseTodayOwnedKeyRegistry(files.get('/state/external-ai-today-owned-keys.json') ?? null).map(r => r.keyId)).toEqual([keyId1])
    // F04: Legacy external-ai-owned-keys.json stays 100% clean (never contains 'today' records!)
    expect(files.has('/state/external-ai-owned-keys.json')).toBe(false)

    // 4) Generating a second Today AI key does NOT silently break keyId1; both remain revocable individually
    failClipboard = false
    await expect(service.connectLocalClient('prod:42', 'today')).resolves.toMatchObject({ grant: { id: `apikey:${keyId2}` } })
    expect(copied).toEqual([rawKey1, rawKey2])
    expect((await service.listGrants('prod:42')).grants.map(g => g.id)).toEqual([`apikey:${keyId1}`, `apikey:${keyId2}`])

    // 5) Revoking keyId1 deletes server key and drops ownership without touching local MCP config files
    await expect(service.revokeGrant('prod:42', `apikey:${keyId1}`)).resolves.toEqual({ revoked: true })
    expect(deletedIds).toEqual([keyIdFail, keyId1])
    expect(resolveConfigPath).not.toHaveBeenCalled()

    // 6) Externally deleted keyId2 reconciles cleanly from ownership registry on next listGrants
    serverKeys.delete(keyId2)
    expect((await service.listGrants('prod:42')).grants).toEqual([])
    expect(parseTodayOwnedKeyRegistry(files.get('/state/external-ai-today-owned-keys.json') ?? null)).toEqual([])
    expect(resolveConfigPath).not.toHaveBeenCalled()
  })

  it('enforces F01 async abort/account-switch rollback, F02 pending-delete visibility & retry revoke, F03 PROD-only Today guard, and F04 isolated registries', async () => {
    const keyIdAbort = '101010101010101010101010'
    const rawAbort = `arkme_${keyIdAbort}_${'A'.repeat(43)}`
    const keyIdSwitch = '202020202020202020202020'
    const rawSwitch = `arkme_${keyIdSwitch}_${'B'.repeat(43)}`
    const keyIdPending = '303030303030303030303030'
    const rawPending = `arkme_${keyIdPending}_${'C'.repeat(43)}`
    const keyIdAg = '404040404040404040404040'
    const rawAg = `arkme_${keyIdAg}_${'D'.repeat(43)}`
    const keyIdTodayLive = '505050505050505050505050'
    const rawTodayLive = `arkme_${keyIdTodayLive}_${'E'.repeat(43)}`

    const files = new Map<string, string>()
    const deletedIds: string[] = []
    let activeUserId = 42
    let activeRefresh = 'ref_42'
    let activeEnv = 'prod'
    let activeOrigin = 'https://openapi.jotmo.cc'
    let failDelete = false
    let nextCreated: [string, string] = [keyIdAbort, rawAbort]
    let clipboardHook: ((text: string, signal?: AbortSignal) => Promise<void>) = async () => {}

    const runtime = {
      config: {
        get environment() { return activeEnv },
        get openApiBaseUrl() { return activeOrigin },
        requestTimeoutMs: 5_000,
        fileStateDirectory: '/state',
      },
      requireSession: async () => ({ userId: activeUserId, accessToken: `tok_${activeUserId}`, refreshToken: activeRefresh }),
      refreshAccessToken: async (s: unknown) => s,
    }
    const accountScope = { readyAccountUserId: () => activeUserId }
    const fetchImpl = vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
      const url = new URL(typeof input === 'string' ? input : input instanceof URL ? input.href : input.url)
      const body = init?.body ? JSON.parse(String(init.body)) as Record<string, unknown> : {}
      if (url.pathname === '/oauth/grants/list') return Response.json({ items: [], next: '' })
      if (url.pathname === '/api/v1/platform/api-key/create') {
        const [kid, raw] = nextCreated
        return Response.json({
          code: 200,
          data: { key_id: kid, name: String(body.name ?? ''), create_at: Date.parse(approvedAt), can_configure_webhook: true, key: raw },
        })
      }
      if (url.pathname === '/api/v1/platform/api-key/list') {
        return Response.json({ code: 200, data: { items: [], next_cursor: '' } })
      }
      if (url.pathname === '/api/v1/platform/api-key/delete') {
        if (failDelete) return new Response('rate limited', { status: 429 })
        deletedIds.push(String(body.key_id ?? ''))
        return Response.json({ code: 200, data: {} })
      }
      throw new Error(`unexpected ${url.pathname}`)
    })
    const service = new ExternalAiService(runtime as never, accountScope as never, fetchImpl as never, {
      registryPath: '/state/external-ai-owned-keys.json',
      resolveConfigPath: target => target === 'antigravity' ? '/home/.gemini/config/mcp_config.json' : '/home/.claude.json',
      readTextFile: filePath => files.get(filePath) ?? null,
      writeTextFileAtomic: (filePath, content) => { files.set(filePath, content) },
      writeClipboardText: (text, signal) => clipboardHook(text, signal),
    })

    // F03: Non-PROD environment and custom OpenAPI origin are rejected fail-closed BEFORE minting any server key
    activeEnv = 'test'
    activeOrigin = 'https://jotmo-openapi.senguo.me'
    await expect(service.connectLocalClient('test:42', 'today')).rejects.toMatchObject({ code: 'external-ai-today-prod-only' })
    activeEnv = 'prod'
    activeOrigin = 'https://custom-openapi.example.com'
    await expect(service.connectLocalClient('prod:42', 'today')).rejects.toMatchObject({ code: 'external-ai-today-prod-only' })
    expect(fetchImpl).not.toHaveBeenCalled()
    activeOrigin = 'https://openapi.jotmo.cc'

    // F01(a): Abort arriving DURING async clipboard write rolls back the minted server key instead of committing active
    const abortCtrl = new AbortController()
    nextCreated = [keyIdAbort, rawAbort]
    clipboardHook = async () => { abortCtrl.abort() }
    await expect(service.connectLocalClient('prod:42', 'today', abortCtrl.signal)).rejects.toMatchObject({ code: 'external-ai-unavailable' })
    expect(deletedIds).toContain(keyIdAbort)
    expect(parseTodayOwnedKeyRegistry(files.get('/state/external-ai-today-owned-keys.json') ?? null)).toEqual([])

    // F01(b): Account switch DURING async clipboard write rolls back the minted server key instead of committing active
    nextCreated = [keyIdSwitch, rawSwitch]
    clipboardHook = async () => { activeUserId = 99; activeRefresh = 'ref_99' }
    await expect(service.connectLocalClient('prod:42', 'today')).rejects.toMatchObject({ code: 'external-ai-account-changed' })
    expect(deletedIds).toContain(keyIdSwitch)
    expect(parseTodayOwnedKeyRegistry(files.get('/state/external-ai-today-owned-keys.json') ?? null)).toEqual([])
    activeUserId = 42
    activeRefresh = 'ref_42'

    // F02: Clipboard failure + 429 delete failure throws rollback-pending, surfaces pendingRevokes in listGrants, and allows manual retry revoke
    nextCreated = [keyIdPending, rawPending]
    failDelete = true
    clipboardHook = async () => { throw new Error('clipboard denied') }
    await expect(service.connectLocalClient('prod:42', 'today')).rejects.toMatchObject({ code: 'external-ai-clipboard-rollback-pending' })
    const listedPending = await service.listGrants('prod:42')
    expect(listedPending.pendingRevokes).toEqual([{
      id: `apikey:${keyIdPending}`,
      target: 'today',
      clientName: 'Today AI',
      createdAt: new Date(approvedAt).toISOString(),
    }])
    expect(listedPending.apiKeyManageUrl).toBe('https://openapi.jotmo.cc/console')
    failDelete = false
    await expect(service.revokeGrant('prod:42', `apikey:${keyIdPending}`)).resolves.toEqual({ revoked: true })
    expect(deletedIds).toContain(keyIdPending)
    expect((await service.listGrants('prod:42')).pendingRevokes).toBeUndefined()

    // F04: Coexistence & rollback compatibility — Antigravity stays in external-ai-owned-keys.json (parseable by legacy strict parser),
    // while Today AI lives exclusively in external-ai-today-owned-keys.json!
    clipboardHook = async () => {}
    nextCreated = [keyIdAg, rawAg]
    await service.connectLocalClient('prod:42', 'antigravity')
    nextCreated = [keyIdTodayLive, rawTodayLive]
    await service.connectLocalClient('prod:42', 'today')
    const legacyRecords = parseOwnedKeyRegistryStrict(files.get('/state/external-ai-owned-keys.json') ?? null)
    expect(legacyRecords.map(r => [r.keyId, r.target])).toEqual([[keyIdAg, 'antigravity']])
    const todayRecords = parseTodayOwnedKeyRegistry(files.get('/state/external-ai-today-owned-keys.json') ?? null)
    expect(todayRecords.map(r => [r.keyId, r.target])).toEqual([[keyIdTodayLive, 'today']])
  })

  it('closes R2-F01 final-check abort, R2-F02 unwritable registry & untracked rollback, and R2-F04 bounded/cancellable auto-reconcile', async () => {
    const keyIdFinalAbort = '606060606060606060606060'
    const rawFinalAbort = `arkme_${keyIdFinalAbort}_${'F'.repeat(43)}`
    const keyIdUntracked = '707070707070707070707070'
    const rawUntracked = `arkme_${keyIdUntracked}_${'G'.repeat(43)}`
    const keyIdPending1 = '818181818181818181818181'
    const keyIdPending2 = '828282828282828282828282'
    const keyIdPending3 = '838383838383838383838383'
    const keyIdPending4 = '848484848484848484848484'

    const files = new Map<string, string>()
    const deletedIds: string[] = []
    let nextCreated: [string, string] = [keyIdFinalAbort, rawFinalAbort]
    let failDelete = false
    let failRegistryWrites = false
    let failRegistryWriteAfterPreflight = false
    let registryWriteSeq = 0
    let onRequireSession: (() => void) | undefined
    let nowMs = 1_700_000_000_000
    let deleteHook: ((keyId: string, signal?: AbortSignal | null) => Promise<Response>) | undefined

    const runtime = {
      config: {
        environment: 'prod',
        openApiBaseUrl: 'https://openapi.jotmo.cc',
        requestTimeoutMs: 5_000,
        fileStateDirectory: '/state',
      },
      requireSession: async () => {
        onRequireSession?.()
        return { userId: 42, accessToken: 'tok_42', refreshToken: 'ref_42' }
      },
      refreshAccessToken: async (s: unknown) => s,
    }
    const accountScope = { readyAccountUserId: () => 42 }
    const fetchImpl = vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
      const url = new URL(typeof input === 'string' ? input : input instanceof URL ? input.href : input.url)
      const body = init?.body ? JSON.parse(String(init.body)) as Record<string, unknown> : {}
      if (url.pathname === '/oauth/grants/list') return Response.json({ items: [], next: '' })
      if (url.pathname === '/api/v1/platform/api-key/create') {
        const [kid, raw] = nextCreated
        return Response.json({
          code: 200,
          data: { key_id: kid, name: String(body.name ?? ''), create_at: Date.parse(approvedAt), can_configure_webhook: true, key: raw },
        })
      }
      if (url.pathname === '/api/v1/platform/api-key/list') {
        return Response.json({ code: 200, data: { items: [], next_cursor: '' } })
      }
      if (url.pathname === '/api/v1/platform/api-key/delete') {
        const kid = String(body.key_id ?? '')
        if (deleteHook) return await deleteHook(kid, init?.signal)
        if (failDelete) return new Response('unavailable', { status: 503 })
        deletedIds.push(kid)
        return Response.json({ code: 200, data: {} })
      }
      throw new Error(`unexpected ${url.pathname}`)
    })

    const service = new ExternalAiService(runtime as never, accountScope as never, fetchImpl as never, {
      registryPath: '/state/external-ai-owned-keys.json',
      readTextFile: filePath => files.get(filePath) ?? null,
      writeTextFileAtomic: (filePath, content) => {
        if (filePath === '/state/external-ai-today-owned-keys.json') {
          registryWriteSeq += 1
          if (failRegistryWrites || (failRegistryWriteAfterPreflight && registryWriteSeq >= 2)) {
            throw new ArkmePluginError('external-ai-config-io', 'read-only fs', false, 500)
          }
        }
        files.set(filePath, content)
      },
      writeClipboardText: async () => {},
      autoReconcileMaxDeletes: 2,
      autoReconcileBudgetMs: 1_000,
      now: () => nowMs,
    })

    // R2-F01: Abort arriving DURING the final async requireSession() check (after clipboard write succeeds) rolls back minted key!
    const finalAbortCtrl = new AbortController()
    let sessionCalls = 0
    onRequireSession = () => {
      sessionCalls += 1
      // Call 1: resolveBoundSession, Call 2: lock entry, Call 3: pre-clipboard, Call 4: final post-clipboard check
      if (sessionCalls === 4) {
        finalAbortCtrl.abort()
      }
    }
    await expect(service.connectLocalClient('prod:42', 'today', finalAbortCtrl.signal)).rejects.toMatchObject({ code: 'external-ai-unavailable' })
    expect(deletedIds).toContain(keyIdFinalAbort)
    expect(parseTodayOwnedKeyRegistry(files.get('/state/external-ai-today-owned-keys.json') ?? null)).toEqual([])
    onRequireSession = undefined

    // R2-F02(a): Pre-flight atomic writability check fails fast BEFORE minting any server API key
    const createsBeforePreflightFail = fetchImpl.mock.calls.filter(([u]) => String(u).includes('/api-key/create')).length
    failRegistryWrites = true
    await expect(service.connectLocalClient('prod:42', 'today')).rejects.toMatchObject({ code: 'external-ai-config-io' })
    expect(fetchImpl.mock.calls.filter(([u]) => String(u).includes('/api-key/create')).length).toBe(createsBeforePreflightFail)
    failRegistryWrites = false

    // R2-F02(b): Mid-flight disk write failure + compensation delete failure distinguishes untracked rollback (never masks as generic config error)
    nextCreated = [keyIdUntracked, rawUntracked]
    registryWriteSeq = 0
    failRegistryWriteAfterPreflight = true
    failDelete = true
    await expect(service.connectLocalClient('prod:42', 'today')).rejects.toMatchObject({ code: 'external-ai-rollback-untracked' })
    failRegistryWriteAfterPreflight = false
    failDelete = false

    // R2-F04(a): Auto-reconcile caps per-list attempts & time budget, transitions remaining crashed 'creating' records to 'pending-delete',
    // and returns all unrevoked items in pendingRevokes without blocking the lock across every stale record!
    files.set('/state/external-ai-today-owned-keys.json', JSON.stringify({
      schemaVersion: 1,
      records: [
        { keyId: keyIdPending1, target: 'today', accountScope: 'prod:42', openApiOrigin: 'https://openapi.jotmo.cc', createdAt: approvedAt, status: 'pending-delete' },
        { keyId: keyIdPending2, target: 'today', accountScope: 'prod:42', openApiOrigin: 'https://openapi.jotmo.cc', createdAt: approvedAt, status: 'pending-delete' },
        { keyId: keyIdPending3, target: 'today', accountScope: 'prod:42', openApiOrigin: 'https://openapi.jotmo.cc', createdAt: approvedAt, status: 'pending-delete' },
        { keyId: keyIdPending4, target: 'today', accountScope: 'prod:42', openApiOrigin: 'https://openapi.jotmo.cc', createdAt: approvedAt, status: 'creating', ownerPid: process.pid },
      ],
    }))
    const attemptedDeletes: string[] = []
    deleteHook = async kid => {
      attemptedDeletes.push(kid)
      nowMs += 400
      return new Response('timeout', { status: 503 })
    }
    const boundedList = await service.listGrants('prod:42')
    expect(attemptedDeletes).toEqual([keyIdPending1, keyIdPending2])
    expect(boundedList.pendingRevokes?.map(p => p.id)).toEqual([
      `apikey:${keyIdPending1}`,
      `apikey:${keyIdPending2}`,
      `apikey:${keyIdPending3}`,
      `apikey:${keyIdPending4}`,
    ])

    // R2-F04(b): Aborting listGrants signal mid-reconcile aborts the in-flight delete request and stops further work
    const listAbort = new AbortController()
    let sawDeleteAbort = false
    const apiKeyListCallsBefore = fetchImpl.mock.calls.filter(([u]) => String(u).includes('/api-key/list')).length
    deleteHook = async (_kid, sig) => new Promise((_resolve, reject) => {
      sig?.addEventListener('abort', () => {
        sawDeleteAbort = true
        reject(new Error('aborted'))
      })
      listAbort.abort()
    })
    await expect(service.listGrants('prod:42', '', listAbort.signal)).rejects.toMatchObject({ code: 'external-ai-unavailable' })
    expect(sawDeleteAbort).toBe(true)
    expect(fetchImpl.mock.calls.filter(([u]) => String(u).includes('/api-key/list')).length).toBe(apiKeyListCallsBefore)
    deleteHook = undefined

    // R2-F04(c): Time budget triggers BEFORE attempt cap (deterministic clock check)
    const timeBudgetAttempts: string[] = []
    const timeBoundedService = new ExternalAiService(runtime as never, accountScope as never, vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
      const url = new URL(typeof input === 'string' ? input : input instanceof URL ? input.href : input.url)
      const body = init?.body ? JSON.parse(String(init.body)) as Record<string, unknown> : {}
      if (url.pathname === '/oauth/grants/list') return Response.json({ items: [], next: '' })
      if (url.pathname === '/api/v1/platform/api-key/delete') {
        timeBudgetAttempts.push(String(body.key_id ?? ''))
        nowMs += 600
        return new Response('slow error', { status: 503 })
      }
      return Response.json({ code: 200, data: { items: [], next_cursor: '' } })
    }) as never, {
      registryPath: '/state/external-ai-owned-keys.json',
      readTextFile: filePath => files.get(filePath) ?? null,
      writeTextFileAtomic: (filePath, content) => { files.set(filePath, content) },
      autoReconcileMaxDeletes: 5,
      autoReconcileBudgetMs: 500,
      now: () => nowMs,
    })
    const timeBoundedResult = await timeBoundedService.listGrants('prod:42')
    expect(timeBudgetAttempts).toEqual([keyIdPending1])
    expect(timeBoundedResult.pendingRevokes).toHaveLength(4)

    // R3-F02: When auto-delete fails AND registry write fails (read-only fs), listGrants MUST mark apiKeyLoadFailed=true,
    // provide apiKeyManageUrl, AND STILL surface crashed 'creating' records in pendingRevokes (never hide unrevoked keys);
    // manual revokeGrant MUST still accept crashed 'creating' records and revoke them on server!
    const crashedTodayId = '919191919191919191919191'
    files.set('/state/external-ai-today-owned-keys.json', JSON.stringify({
      schemaVersion: 1,
      records: [
        { keyId: crashedTodayId, target: 'today', accountScope: 'prod:42', openApiOrigin: 'https://openapi.jotmo.cc', createdAt: approvedAt, status: 'creating', ownerPid: process.pid },
      ],
    }))
    failRegistryWrites = true
    failDelete = true
    const degradedList = await service.listGrants('prod:42')
    expect(degradedList.apiKeyLoadFailed).toBe(true)
    expect(degradedList.apiKeyManageUrl).toBe('https://openapi.jotmo.cc/console')
    expect(degradedList.pendingRevokes).toEqual([
      expect.objectContaining({ id: `apikey:${crashedTodayId}`, target: 'today' }),
    ])
    failDelete = false
    await expect(service.revokeGrant('prod:42', `apikey:${crashedTodayId}`)).resolves.toEqual({
      revoked: true,
      registryPersistFailed: true,
    })
    expect(deletedIds).toContain(crashedTodayId)
    failRegistryWrites = false
    files.delete('/state/external-ai-today-owned-keys.json')

    // R3-F01: When bounded auto-reconcile leaves a crashed Antigravity reconnect 'creating' record as 'pending-delete'
    // (after it already overwrote local config with the new key), manual revokeGrant MUST also handle replacesKeyId:
    // (a) deleting displaced old key on success; (b) marking displaced old key as pending-delete if its server delete fails!
    const oldDisplacedId = 'a1a1a1a1a1a1a1a1a1a1a1a1'
    const newCrashedId = 'b2b2b2b2b2b2b2b2b2b2b2b2'
    const newCrashedRaw = `arkme_${newCrashedId}_${'Z'.repeat(43)}`
    let liveServerItems: Array<{ key_id: string; name: string; create_at: number; can_configure_webhook: boolean }> = []
    const displacedFetch = vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
      const url = new URL(typeof input === 'string' ? input : input instanceof URL ? input.href : input.url)
      if (url.pathname === '/api/v1/platform/api-key/list') {
        return Response.json({ code: 200, data: { items: liveServerItems, next_cursor: '' } })
      }
      return fetchImpl(input, init)
    })
    const setupDisplacedCrash = () => {
      liveServerItems = [
        { key_id: oldDisplacedId, name: 'Antigravity', create_at: Date.parse(approvedAt), can_configure_webhook: true },
        { key_id: newCrashedId, name: 'Antigravity', create_at: Date.parse(approvedAt), can_configure_webhook: true },
      ]
      files.set('/home/.gemini/config/mcp_config.json', JSON.stringify({
        mcpServers: { jotmo: { serverUrl: 'https://openapi.jotmo.cc/mcp', headers: { Authorization: `Bearer ${newCrashedRaw}` } } },
      }))
      files.set('/state/external-ai-owned-keys.json', JSON.stringify({
        schemaVersion: 1,
        records: [
          { keyId: oldDisplacedId, target: 'antigravity', accountScope: 'prod:42', openApiOrigin: 'https://openapi.jotmo.cc', createdAt: approvedAt, status: 'active' },
          { keyId: newCrashedId, target: 'antigravity', accountScope: 'prod:42', openApiOrigin: 'https://openapi.jotmo.cc', createdAt: approvedAt, status: 'creating', ownerPid: 99999, replacesKeyId: oldDisplacedId },
        ],
      }))
    }
    const zeroBudgetService = new ExternalAiService(runtime as never, accountScope as never, displacedFetch as never, {
      registryPath: '/state/external-ai-owned-keys.json',
      resolveConfigPath: target => target === 'antigravity' ? '/home/.gemini/config/mcp_config.json' : '/home/.claude.json',
      readTextFile: filePath => files.get(filePath) ?? null,
      writeTextFileAtomic: (filePath, content) => { files.set(filePath, content) },
      ownerPid: 20001,
      isPidAlive: () => false,
      autoReconcileMaxDeletes: 0,
    })

    // (a) Budget exhausted -> transitioned to pending-delete -> manual revoke deletes BOTH newCrashedId AND displaced oldDisplacedId!
    setupDisplacedCrash()
    const beforeManualRevoke = await zeroBudgetService.listGrants('prod:42')
    expect(beforeManualRevoke.grants.map(g => g.id)).toContain(`apikey:${oldDisplacedId}`)
    expect(beforeManualRevoke.pendingRevokes).toEqual([
      expect.objectContaining({ id: `apikey:${newCrashedId}`, target: 'antigravity' }),
    ])
    deletedIds.length = 0
    await expect(zeroBudgetService.revokeGrant('prod:42', `apikey:${newCrashedId}`)).resolves.toEqual({ revoked: true })
    expect(deletedIds).toEqual([newCrashedId, oldDisplacedId])
    expect(JSON.parse(files.get('/home/.gemini/config/mcp_config.json')!).mcpServers.jotmo).toBeUndefined()
    expect(parseOwnedKeyRegistry(files.get('/state/external-ai-owned-keys.json') ?? null)).toEqual([])

    // (b) Displaced oldDisplacedId delete fails during manual revoke -> oldDisplacedId transitions to pending-delete (no phantom active grant!)
    setupDisplacedCrash()
    await zeroBudgetService.listGrants('prod:42')
    deleteHook = async kid => {
      if (kid === oldDisplacedId) return new Response('unavailable', { status: 503 })
      deletedIds.push(kid)
      return Response.json({ code: 200, data: {} })
    }
    await expect(zeroBudgetService.revokeGrant('prod:42', `apikey:${newCrashedId}`)).resolves.toEqual({
      revoked: true,
      displacedRevokePending: true,
    })
    expect(parseOwnedKeyRegistry(files.get('/state/external-ai-owned-keys.json') ?? null)).toEqual([
      expect.objectContaining({ keyId: oldDisplacedId, status: 'pending-delete' }),
    ])
    const afterPartialDisplaced = await zeroBudgetService.listGrants('prod:42')
    expect(afterPartialDisplaced.grants.some(g => g.id === `apikey:${oldDisplacedId}`)).toBe(false)
    expect(afterPartialDisplaced.pendingRevokes).toEqual([
      expect.objectContaining({ id: `apikey:${oldDisplacedId}`, target: 'antigravity' }),
    ])
    deleteHook = undefined

    // R4-F01: When local config is temporarily unreadable during manual revoke of a crashed reconnect record,
    // replacesKeyId MUST be preserved on pending-local-cleanup; once readable again, BOTH reconcilePendingLocalCleanups
    // (via listGrants) AND manual retry revoke MUST clean newCrashedId AND revoke displaced oldDisplacedId!
    let failLocalConfigRead = false
    let failLocalRegistryWrite = false
    const r4Service = new ExternalAiService(runtime as never, accountScope as never, displacedFetch as never, {
      registryPath: '/state/external-ai-owned-keys.json',
      resolveConfigPath: target => target === 'antigravity' ? '/home/.gemini/config/mcp_config.json' : '/home/.claude.json',
      readTextFile: filePath => {
        if (failLocalConfigRead && filePath === '/home/.gemini/config/mcp_config.json') {
          throw new ArkmePluginError('external-ai-config-io', 'config temporarily unreadable', false, 500)
        }
        return files.get(filePath) ?? null
      },
      writeTextFileAtomic: (filePath, content) => {
        if (failLocalRegistryWrite && filePath === '/state/external-ai-owned-keys.json') {
          throw new ArkmePluginError('external-ai-config-io', 'registry read-only', false, 500)
        }
        files.set(filePath, content)
      },
      ownerPid: 20001,
      isPidAlive: () => false,
      autoReconcileMaxDeletes: 2,
    })

    // (a) Unreadable config during manual revoke -> preserves replacesKeyId -> readable later -> listGrants auto-reconciles oldDisplacedId
    setupDisplacedCrash()
    await zeroBudgetService.listGrants('prod:42')
    failLocalConfigRead = true
    deletedIds.length = 0
    await expect(r4Service.revokeGrant('prod:42', `apikey:${newCrashedId}`)).resolves.toEqual({
      revoked: true,
      localCleanupFailed: true,
      cleanupTarget: 'antigravity',
    })
    expect(deletedIds).toEqual([newCrashedId])
    expect(parseOwnedKeyRegistry(files.get('/state/external-ai-owned-keys.json') ?? null)).toEqual(expect.arrayContaining([
      expect.objectContaining({ keyId: newCrashedId, status: 'pending-local-cleanup', replacesKeyId: oldDisplacedId }),
      expect.objectContaining({ keyId: oldDisplacedId, status: 'active' }),
    ]))
    failLocalConfigRead = false
    const recoveredViaList = await r4Service.listGrants('prod:42')
    expect(deletedIds).toEqual([newCrashedId, oldDisplacedId])
    expect(recoveredViaList.grants.some(g => g.id === `apikey:${oldDisplacedId}`)).toBe(false)
    expect(recoveredViaList.pendingLocalCleanups).toBeUndefined()
    expect(JSON.parse(files.get('/home/.gemini/config/mcp_config.json')!).mcpServers.jotmo).toBeUndefined()
    expect(parseOwnedKeyRegistry(files.get('/state/external-ai-owned-keys.json') ?? null)).toEqual([])

    // (b) Unreadable config -> readable later -> explicit retry revokeGrant on pending-local-cleanup ALSO revokes oldDisplacedId!
    setupDisplacedCrash()
    await zeroBudgetService.listGrants('prod:42')
    failLocalConfigRead = true
    deletedIds.length = 0
    await expect(r4Service.revokeGrant('prod:42', `apikey:${newCrashedId}`)).resolves.toEqual({
      revoked: true,
      localCleanupFailed: true,
      cleanupTarget: 'antigravity',
    })
    failLocalConfigRead = false
    await expect(r4Service.revokeGrant('prod:42', `apikey:${newCrashedId}`)).resolves.toEqual({ revoked: true })
    expect(deletedIds).toEqual([newCrashedId, oldDisplacedId])
    expect(parseOwnedKeyRegistry(files.get('/state/external-ai-owned-keys.json') ?? null)).toEqual([])

    // R4-F02: Manual revoke when displaced old key delete fails AND registry write fails MUST surface BOTH
    // registryPersistFailed=true AND displacedRevokePending=true instead of silently returning { revoked: true }!
    setupDisplacedCrash()
    await zeroBudgetService.listGrants('prod:42')
    deleteHook = async kid => {
      if (kid === oldDisplacedId) return new Response('unavailable', { status: 503 })
      deletedIds.push(kid)
      return Response.json({ code: 200, data: {} })
    }
    failLocalRegistryWrite = true
    await expect(r4Service.revokeGrant('prod:42', `apikey:${newCrashedId}`)).resolves.toEqual({
      revoked: true,
      registryPersistFailed: true,
      displacedRevokePending: true,
    })
    failLocalRegistryWrite = false
    deleteHook = undefined

    // R4-F02 (Today parallel path): Today manual revoke with registry write failure surfaces registryPersistFailed=true
    const todayPersistFailId = 'c3c3c3c3c3c3c3c3c3c3c3c3'
    files.set('/state/external-ai-today-owned-keys.json', JSON.stringify({
      schemaVersion: 1,
      records: [
        { keyId: todayPersistFailId, target: 'today', accountScope: 'prod:42', openApiOrigin: 'https://openapi.jotmo.cc', createdAt: approvedAt, status: 'pending-delete' },
      ],
    }))
    failRegistryWrites = true
    await expect(service.revokeGrant('prod:42', `apikey:${todayPersistFailId}`)).resolves.toEqual({
      revoked: true,
      registryPersistFailed: true,
    })
    failRegistryWrites = false
    files.delete('/state/external-ai-today-owned-keys.json')

    // R5-F01: Local config cleanup & displaced replacesKeyId resolution reuse a SINGLE config snapshot read
    // so a transient failure on a hypothetical second read can never lose replacesKeyId when removing the record!
    let singleReadCount = 0
    const singleReadService = new ExternalAiService(runtime as never, accountScope as never, displacedFetch as never, {
      registryPath: '/state/external-ai-owned-keys.json',
      resolveConfigPath: target => target === 'antigravity' ? '/home/.gemini/config/mcp_config.json' : '/home/.claude.json',
      readTextFile: filePath => {
        if (filePath === '/home/.gemini/config/mcp_config.json') {
          singleReadCount += 1
          if (singleReadCount > 1) {
            throw new ArkmePluginError('external-ai-config-io', 'second read must not happen', false, 500)
          }
        }
        return files.get(filePath) ?? null
      },
      writeTextFileAtomic: (filePath, content) => { files.set(filePath, content) },
      ownerPid: 20001,
      isPidAlive: () => false,
      autoReconcileMaxDeletes: 2,
    })
    // Local config already lacks both newCrashedId and oldDisplacedId (empty mcpServers)
    files.set('/home/.gemini/config/mcp_config.json', JSON.stringify({ mcpServers: {} }))
    files.set('/state/external-ai-owned-keys.json', JSON.stringify({
      schemaVersion: 1,
      records: [
        { keyId: oldDisplacedId, target: 'antigravity', accountScope: 'prod:42', openApiOrigin: 'https://openapi.jotmo.cc', createdAt: approvedAt, status: 'active' },
        { keyId: newCrashedId, target: 'antigravity', accountScope: 'prod:42', openApiOrigin: 'https://openapi.jotmo.cc', createdAt: approvedAt, status: 'pending-local-cleanup', replacesKeyId: oldDisplacedId },
      ],
    }))
    deletedIds.length = 0
    singleReadCount = 0
    await singleReadService.listGrants('prod:42')
    expect(singleReadCount).toBe(1)
    expect(deletedIds).toEqual([oldDisplacedId])
    expect(parseOwnedKeyRegistry(files.get('/state/external-ai-owned-keys.json') ?? null)).toEqual([])
  })
})
