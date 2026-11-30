import { it, expect, vi } from 'vitest'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { startArkmeStandaloneCore } from '../../src/standalone-core.js'
import { ArkmeDesktopMiniAppRuntime } from '../../src/miniapps/desktop-runtime.js'

vi.mock('../../src/keychain-store.js', async (importOriginal) => ({
  ...await importOriginal<typeof import('../../src/keychain-store.js')>(),
  createArkmeSessionStore: () => { throw new Error('Native credential stores must not be used by this isolated test') },
}))

it('uses an injected desktop owner without DSH and rejects sharing it across Web SIDs', async () => {
  const root = mkdtempSync(path.join(tmpdir(), 'miniapp-ui-host-'))
  const owner = new ArkmeDesktopMiniAppRuntime({ extensionPost: async () => { throw new Error('no cloud calls') }, runtimeInvoke: async () => { throw new Error('no cloud calls') }, currentUserId: async () => undefined, webPort: 0 })
  const emptyStore = () => ({ read: async () => undefined, write: async () => {}, delete: async () => {} })
  let core: Awaited<ReturnType<typeof startArkmeStandaloneCore>> | undefined
  try {
    await expect(startArkmeStandaloneCore({ webMode: true, miniAppDesktopRuntime: owner })).rejects.toThrow('cannot be shared')
    core = await startArkmeStandaloneCore({ port: 0, host: '127.0.0.1', environment: 'test', stateDirectory: root, dshHome: root, miniAppDesktopRuntime: owner, sessionStore: emptyStore(), pendingSessionStore: emptyStore() })
    const response = await fetch(core.url + 'arkme-self/api', { method: 'POST', headers: { Origin: new URL(core.url).origin, 'Content-Type': 'application/json' }, body: JSON.stringify({ operation: 'miniapps.desktop.latest', params: {} }) })
    expect(response.status).toBe(200)
    expect(await response.json()).toMatchObject({ ok: true, value: null })
  } finally { await core?.close(); await owner.close(); rmSync(root, { recursive: true, force: true }) }
})
