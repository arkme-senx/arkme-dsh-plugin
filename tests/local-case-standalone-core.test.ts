import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import type { ArkmeSessionCredentials, ArkmeSessionStore } from '../src/keychain-store.js'
import { startArkmeStandaloneCore, type StandaloneCoreHandle } from '../src/standalone-core.js'

function createMemorySessionStore(initial?: ArkmeSessionCredentials): ArkmeSessionStore {
  let stored: ArkmeSessionCredentials | undefined = initial ? { ...initial } : undefined
  return {
    async read() { return stored },
    async write(creds) { stored = { ...creds } },
    async delete() { stored = undefined },
  }
}

describe('Standalone Core desktop LocalCaseOwner integration', () => {
  let tmpDir: string | undefined
  let core: StandaloneCoreHandle | undefined

  afterEach(async () => {
    if (core) {
      await core.close()
      core = undefined
    }
    if (tmpDir) {
      rmSync(tmpDir, { recursive: true, force: true })
      tmpDir = undefined
    }
  })

  it('wires LocalCaseOwner in desktop standalone-core so local snapshot and case operations work without 501', async () => {
    tmpDir = mkdtempSync(join(tmpdir(), 'arkme-standalone-case-'))
    let assetDirectory: string | undefined
    if (!existsSync(join(process.cwd(), 'lib', 'standalone-shell.js'))) {
      assetDirectory = join(tmpDir, 'assets')
      mkdirSync(assetDirectory, { recursive: true })
      writeFileSync(join(assetDirectory, 'standalone-shell.js'), 'console.log("fixture");\n', 'utf8')
      writeFileSync(join(assetDirectory, 'standalone-shell.css'), 'body{margin:0;}\n', 'utf8')
    }

    const sessionStore = createMemorySessionStore({
      userId: 11,
      accessToken: 'tok-standalone-11',
      refreshToken: 'ref-standalone-11',
      expiresAtMillis: Date.now() + 3600_000,
    })

    core = await startArkmeStandaloneCore({
      environment: 'test',
      dshHome: tmpDir,
      stateDirectory: join(tmpDir, 'state'),
      controlToken: 'test-case-ctrl-token',
      sessionStore,
      pendingSessionStore: createMemorySessionStore(),
      ...(assetDirectory ? { assetDirectory } : {}),
    })

    const baseUrl = core.url.replace(/\/+$/, '')
    const callApi = async (operation: string, params: Record<string, unknown> = {}) => {
      return await fetch(`${baseUrl}/arkme-self/api`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Origin: baseUrl,
        },
        body: JSON.stringify({ operation, params }),
      })
    }

    // 1. recorders.local.snapshot MUST include `cases: []` from wired LocalCaseOwner!
    const snapRes = await callApi('recorders.local.snapshot')
    expect(snapRes.status).toBe(200)
    const snapBody = await snapRes.json() as { ok: boolean; value: { supported: boolean; devices: unknown[]; cases?: unknown[] } }
    expect(snapBody.ok).toBe(true)
    expect(Array.isArray(snapBody.value.cases)).toBe(true)

    // 2. recorders.local.case.refresh hits real LocalCaseOwner (409 not-connected, NEVER 501 unsupported!)
    const refreshRes = await callApi('recorders.local.case.refresh', { caseId: 'case_e83dc1e3f37c' })
    expect(refreshRes.status).toBe(409)
    const refreshBody = await refreshRes.json() as { ok: boolean; error?: { code?: string; message?: string } }
    expect(refreshBody.ok).toBe(false)
    expect(refreshBody.error?.code).toBe('local-case-unavailable')
    expect(refreshBody.error?.message).toContain('查找设备')

    // 3. busy-status endpoint remains clean when no upgrade is active
    const busyRes = await fetch(`${baseUrl}/_arkme-core/busy-status`, {
      headers: { 'x-arkme-core-control-token': 'test-case-ctrl-token' },
    })
    expect(busyRes.status).toBe(200)
    expect(await busyRes.json()).toEqual({ ok: true, busy: false, reasons: [] })
  })
})
