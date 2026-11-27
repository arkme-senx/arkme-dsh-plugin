import { createServer } from 'node:http'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { assertExternalAiGrantId, parseExternalAiGrantPage } from '../src/external-ai.js'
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
  it('preserves known and legacy grants, validates cursors and drops excess fields', async () => {
    const raw = { items: [
      { id, platform: 'workbuddy', approved_at: approvedAt, access_token: 'must-not-leak' },
      { id: 'b'.repeat(43), platform: 'unrecognized', approved_at: approvedAt },
    ], next: id }
    await expect(parseExternalAiGrantPage(Response.json(raw), manageUrl)).resolves.toEqual({
      grants: [known, { id: 'b'.repeat(43), platform: 'unknown', approvedAt }], next: id, manageUrl,
    })
    await expect(parseExternalAiGrantPage(Response.json({ items: null, next: '' }), manageUrl)).resolves.toEqual({ grants: [], manageUrl })
    await expect(parseExternalAiGrantPage(Response.json({ ...raw, next: 'bad' }), manageUrl)).rejects.toMatchObject({ code: 'external-ai-contract' })
    expect(() => assertExternalAiGrantId('bad')).toThrow()
  })

  it('allows only the local same-origin UI to revoke and forwards its expected account', async () => {
    const revoke = vi.fn(async () => undefined)
    const opts = { expectedPort: 0, allowNonLoopback: false }
    const server = createServer(createArkmeHostApi({ revokeExternalAiGrant: revoke } as never, opts))
    servers.push(server)
    await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve))
    const address = server.address()
    if (!address || typeof address === 'string') throw new Error('missing test address')
    opts.expectedPort = address.port
    const endpoint = `http://127.0.0.1:${address.port}`
    const body = JSON.stringify({ operation: 'external-ai.grants.revoke', params: { expectedAccountScope: 'prod:42', id, userId: 99 } })
    expect((await fetch(endpoint, { method: 'POST', body })).status).toBe(403)
    expect((await fetch(endpoint, { method: 'POST', headers: { Origin: 'https://other.example' }, body })).status).toBe(403)
    expect((await fetch(endpoint, { method: 'POST', headers: { Origin: endpoint }, body })).status).toBe(200)
    expect(revoke).toHaveBeenCalledExactlyOnceWith('prod:42', id, expect.any(AbortSignal))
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
