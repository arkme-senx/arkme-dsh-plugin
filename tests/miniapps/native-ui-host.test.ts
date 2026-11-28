import { it, expect } from 'vitest'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { startArkmeStandaloneCore } from '../../src/standalone-core.js'
import { ArkmeDesktopMiniAppRuntime } from '../../src/miniapps/desktop-runtime.js'

it('uses an injected desktop owner without DSH and rejects sharing it across Web SIDs', async () => {
  const root = mkdtempSync(path.join(tmpdir(), 'miniapp-ui-host-'))
  const owner = new ArkmeDesktopMiniAppRuntime({ extensionPost: async () => { throw new Error('no cloud calls') }, runtimeInvoke: async () => { throw new Error('no cloud calls') }, currentUserId: async () => undefined, webPort: 0 })
  let core: Awaited<ReturnType<typeof startArkmeStandaloneCore>> | undefined
  try {
    await expect(startArkmeStandaloneCore({ webMode: true, miniAppDesktopRuntime: owner })).rejects.toThrow('cannot be shared')
    core = await startArkmeStandaloneCore({ port: 0, host: '127.0.0.1', environment: 'test', stateDirectory: root, dshHome: root, miniAppDesktopRuntime: owner, sessionStore: { read: async () => undefined, write: async () => {}, delete: async () => {} } })
    const response = await fetch(core.url + 'arkme-self/api', { method: 'POST', headers: { Origin: new URL(core.url).origin, 'Content-Type': 'application/json' }, body: JSON.stringify({ operation: 'miniapps.desktop.latest', params: {} }) })
    expect(response.status).toBe(200)
    expect(await response.json()).toMatchObject({ ok: true, value: null })
  } finally { await core?.close(); await owner.close(); rmSync(root, { recursive: true, force: true }) }
})
