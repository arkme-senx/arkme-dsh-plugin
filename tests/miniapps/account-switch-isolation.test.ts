import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { ArkmeDesktopMiniAppRuntime } from '../../src/miniapps/desktop-runtime.js'

const tempDirs: string[] = []
const runtimes: ArkmeDesktopMiniAppRuntime[] = []

afterEach(async () => {
  for (const rt of runtimes.splice(0)) await rt.close()
  for (const dir of tempDirs.splice(0)) rmSync(dir, { recursive: true, force: true })
})

function makeStandardPersonalMiniAppDir(): string {
  const dir = mkdtempSync(join(tmpdir(), 'arkme-mp-personal-'))
  tempDirs.push(dir)
  writeFileSync(join(dir, 'index.html'), '<!doctype html><html><body>ok</body></html>', 'utf8')
  writeFileSync(join(dir, 'icon.png'), Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))
  writeFileSync(
    join(dir, 'manifest.json'),
    JSON.stringify({
      format: 'arkme-miniapp',
      format_version: 2,
      name: '个人数据小程序',
      version: '1.0.0',
      min_bridge_version: '2.5.0',
      description: '标准个人数据权限测试',
      entry: 'index.html',
      icon: 'icon.png',
      age_rating: '4+',
      allowed_external_urls: [],
      permissions: [
        { scope: 'record:read', required: true, default_range: 'all', reason: '读取快记' },
      ],
    }),
    'utf8',
  )
  return dir
}

describe('miniapp desktop runtime account-switch isolation', () => {
  it('purges standard personal-data sessions on account switch and rejects handleBridgeCall when currentUserId mismatches', async () => {
    let activeUserId: number | undefined = 11
    const distDir = makeStandardPersonalMiniAppDir()
    const runtime = new ArkmeDesktopMiniAppRuntime({
      extensionPost: vi.fn(async () => ({}) as never),
      runtimeInvoke: vi.fn(async () => ({ ok: true as const, result: {} })),
      currentUserId: async () => activeUserId,
    })
    runtimes.push(runtime)

    const sessionA = await runtime.openLocal({ distDir, extensionId: 'mp-11111111111111111111111111111111' })
    const sessionB = await runtime.openLocal({ distDir, extensionId: 'mp-22222222222222222222222222222222' })
    expect(runtime.hasSession(sessionA.sessionId)).toBe(true)
    expect(runtime.hasSession(sessionB.sessionId)).toBe(true)

    // Switch account without calling purge first -> handleBridgeCall must fail closed and evict sessionA.
    activeUserId = 22
    const blocked = await runtime.handleBridgeCall({
      sessionId: sessionA.sessionId,
      envelope: { v: 1, type: 'request', id: 'bridge-1', source: 'web', target: 'host', method: 'mp.ui.getTheme', params: {} },
    })
    expect((blocked.reply?.result as { ok: boolean; error?: { code: string } })?.ok).toBe(false)
    expect((blocked.reply?.result as { error?: { code: string } })?.error?.code).toBe('account_changed')
    expect(runtime.hasSession(sessionA.sessionId)).toBe(false)

    // Purge clears ALL remaining standard personal-data sessions (sessionB included).
    runtime.purgeSessionsForAccountSwitch()
    expect(runtime.hasSession(sessionB.sessionId)).toBe(false)
  })
})
