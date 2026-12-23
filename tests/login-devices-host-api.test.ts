import { createServer } from 'node:http'
import { once } from 'node:events'
import { expect, it, vi } from 'vitest'
import { createArkmeHostApi } from '../src/host-api.js'

it('requires the same local page origin before dispatching device reads, summary, and writes', async () => {
  const service = {
    loginDevices: vi.fn(async () => ({ accountScope: 'test:1', items: [] })),
    systemAccountTransport: vi.fn(async () => ({
      environment: 'test',
      userId: 1,
      clientId: 10,
      status: 200,
      data: { counts: { total: 2 }, settings_surface: { title: '登录设备与授权' }, server_time: 1796711000000 },
    })),
    extensionPost: vi.fn(),
    lockDevice: vi.fn(),
    logout: vi.fn(),
  }
  const openCloud = vi.fn(async () => ({
    sessionId: 'sess_1',
    sourceKind: 'cloud',
    extensionId: 'mp-60a88847c5574056bf2c1bf1ae2340e5',
    systemSlug: 'account-devices',
    trustTier: 'system',
    name: '登录设备与授权',
    description: '',
    version: '1.0.5',
    entry: 'index.html',
    previewUrl: 'http://127.0.0.1:1/index.html',
    storageSchemaVersion: 1,
    grantsConfirmed: true,
    grantedPermissions: [{ scope: 'system:account.devices', range: 'all' }],
    permissions: [],
    createdAt: 1,
  }))
  const options = { expectedPort: 0, allowNonLoopback: false, miniAppDesktopRuntime: { openCloud } as never }
  const server = createServer(createArkmeHostApi(service as never, options))
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  const address = server.address()
  if (!address || typeof address === 'string') throw new Error('address missing')
  options.expectedPort = address.port
  const origin = `http://127.0.0.1:${address.port}`
  try {
    for (const action of ['list', 'confirm']) {
      for (const from of [undefined, `http://localhost:${address.port}`, 'https://example.com']) {
        const r = await fetch(`${origin}/arkme-self/api`, { method: 'POST', headers: { 'Content-Type': 'application/json', ...(from ? { Origin: from } : {}) }, body: JSON.stringify({ operation: 'account.devices', params: { accountScope: 'test:1', action } }) })
        expect(r.status).toBe(403)
      }
    }
    for (const from of [undefined, `http://localhost:${address.port}`, 'https://example.com']) {
      const r = await fetch(`${origin}/arkme-self/api`, { method: 'POST', headers: { 'Content-Type': 'application/json', ...(from ? { Origin: from } : {}) }, body: JSON.stringify({ operation: 'account.devices.summary', params: { accountScope: 'test:1' } }) })
      expect(r.status).toBe(403)
    }
    expect(service.loginDevices).not.toHaveBeenCalled()
    expect(service.systemAccountTransport).not.toHaveBeenCalled()
    const r = await fetch(`${origin}/arkme-self/api`, { method: 'POST', headers: { 'Content-Type': 'application/json', Origin: origin }, body: JSON.stringify({ operation: 'account.devices', params: { accountScope: 'test:1', action: 'list' } }) })
    expect(r.status).toBe(200)
    expect(service.loginDevices).toHaveBeenCalledExactlyOnceWith({ accountScope: 'test:1', action: 'list' }, expect.any(AbortSignal))

    const summaryRes = await fetch(`${origin}/arkme-self/api`, { method: 'POST', headers: { 'Content-Type': 'application/json', Origin: origin }, body: JSON.stringify({ operation: 'account.devices.summary', params: { accountScope: 'test:1' } }) })
    expect(summaryRes.status).toBe(200)
    expect((await summaryRes.json()).value).toMatchObject({ accountScope: 'test:1', total: 2 })

    const openRes = await fetch(`${origin}/arkme-self/api`, { method: 'POST', headers: { 'Content-Type': 'application/json', Origin: origin }, body: JSON.stringify({ operation: 'miniapps.desktop.open', params: { systemSlug: 'account-devices', launchSource: 'avatar_menu' } }) })
    expect(openRes.status).toBe(200)
    expect(openCloud).toHaveBeenCalledWith(expect.objectContaining({ systemSlug: 'account-devices', launchSource: 'avatar_menu' }))
  } finally { server.closeAllConnections(); server.close(); await once(server, 'close') }
})
