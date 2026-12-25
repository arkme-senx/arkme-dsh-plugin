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

  it('rejects an in-flight handleBridgeCall with account_changed when destroySession runs during await currentUserId()', async () => {
    let resolveUid!: (value: number | undefined) => void
    let callCount = 0
    const distDir = makeStandardPersonalMiniAppDir()
    const runtime = new ArkmeDesktopMiniAppRuntime({
      extensionPost: vi.fn(async () => ({}) as never),
      runtimeInvoke: vi.fn(async () => ({ ok: true as const, result: {} })),
      currentUserId: () => {
        callCount += 1
        if (callCount === 1) return Promise.resolve(11)
        return new Promise<number | undefined>(resolve => { resolveUid = resolve })
      },
    })
    runtimes.push(runtime)

    const session = await runtime.openLocal({ distDir, extensionId: 'mp-33333333333333333333333333333333' })
    const inFlight = runtime.handleBridgeCall({
      sessionId: session.sessionId,
      envelope: { v: 1, type: 'request', id: 'race-1', source: 'web', target: 'host', method: 'mp.local.set', params: { key: 'k', value: 'v' } },
    })
    runtime.purgeSessionsForAccountSwitch()
    resolveUid(11)
    const result = await inFlight
    expect((result.reply?.result as { ok: boolean; error?: { code: string } })?.ok).toBe(false)
    expect((result.reply?.result as { error?: { code: string } })?.error?.code).toBe('account_changed')
  })

  it('rejects unsafe mp.ui.saveImage data_url inside the injected iframe bridge before returning success', async () => {
    const vm = await import('node:vm')
    const distDir = makeStandardPersonalMiniAppDir()
    const runtime = new ArkmeDesktopMiniAppRuntime({
      extensionPost: vi.fn(async () => ({}) as never),
      runtimeInvoke: vi.fn(async () => ({ ok: true as const, result: {} })),
      currentUserId: async () => 11,
    })
    runtimes.push(runtime)
    const session = await runtime.openLocal({ distDir, extensionId: 'mp-44444444444444444444444444444444' })
    const bridgeScript = await (await fetch(new URL('./__arkme_desktop_mp_bridge__.js', session.previewUrl))).text()
    expect(bridgeScript).toContain('ArkmeMiniAppBridge')

    const parentNotifications: Array<Record<string, unknown>> = []
    const dispatched: Array<Record<string, unknown>> = []
    const sandbox = {
      location: { origin: new URL(session.previewUrl).origin, href: session.previewUrl, pathname: '/', search: '', hash: '' },
      parent: { postMessage: (msg: Record<string, unknown>) => { parentNotifications.push(msg) } },
      document: {
        readyState: 'complete',
        documentElement: { style: { setProperty: vi.fn() }, clientWidth: 390, clientHeight: 844, scrollHeight: 844, dataset: {} },
        body: { style: {}, scrollHeight: 844, classList: { add: vi.fn(), remove: vi.fn() } },
        addEventListener: vi.fn(),
        removeEventListener: vi.fn(),
        querySelector: vi.fn(() => null),
        querySelectorAll: vi.fn(() => []),
        createElement: vi.fn(() => ({ style: {}, setAttribute: vi.fn(), appendChild: vi.fn() })),
        head: { appendChild: vi.fn() },
      },
      navigator: { userAgent: 'test', language: 'zh-CN', platform: 'MacIntel' },
      screen: { width: 390, height: 844 },
      innerWidth: 390,
      innerHeight: 844,
      devicePixelRatio: 2,
      matchMedia: () => ({ matches: false, addEventListener: vi.fn(), removeEventListener: vi.fn() }),
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
      dispatchEvent: vi.fn(),
      CustomEvent: class CustomEvent { constructor(public type: string, public detail?: unknown) {} },
      setTimeout,
      clearTimeout,
      setInterval,
      clearInterval,
      requestAnimationFrame: (fn: () => void) => setTimeout(fn, 0),
      cancelAnimationFrame: (id: ReturnType<typeof setTimeout>) => clearTimeout(id),
      ResizeObserver: undefined,
      MutationObserver: undefined,
      console: { log: vi.fn(), warn: vi.fn(), error: vi.fn(), info: vi.fn() },
      performance: { now: () => Date.now() },
      __ARKME_BRIDGE_RECEIVE__: (msg: Record<string, unknown>) => { dispatched.push(msg) },
      window: undefined as unknown,
    }
    sandbox.window = sandbox
    const ctx = vm.createContext(sandbox)
    vm.runInContext(bridgeScript, ctx)
    const bridge = sandbox as unknown as {
      webkit?: { messageHandlers?: { ArkmeMiniAppBridge?: { postMessage(payload: unknown): void } } }
    }

    bridge.webkit!.messageHandlers!.ArkmeMiniAppBridge!.postMessage({
      v: 1, type: 'request', id: 'save-bad', source: 'web', target: 'host',
      method: 'mp.ui.saveImage', params: { data_url: 'javascript:alert(1)', filename: 'x.png' },
    })
    await Promise.resolve()
    await Promise.resolve()
    expect(parentNotifications.some(n => n.__arkme_miniapp_ui__ === true && n.method === 'mp.ui.saveImage')).toBe(false)
    const badReply = dispatched.find(d => d.id === 'save-bad')
    expect(badReply).toMatchObject({ result: { ok: false, error: { code: 'invalid_request' } } })

    const validPng = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg=='
    bridge.webkit!.messageHandlers!.ArkmeMiniAppBridge!.postMessage({
      v: 1, type: 'request', id: 'save-ok', source: 'web', target: 'host',
      method: 'mp.ui.saveImage', params: { data_url: validPng, filename: 'ok.png' },
    })
    await Promise.resolve()
    await Promise.resolve()
    expect(parentNotifications.some(n => n.__arkme_miniapp_ui__ === true && n.method === 'mp.ui.saveImage')).toBe(true)
    const okReply = dispatched.find(d => d.id === 'save-ok')
    expect(okReply).toMatchObject({ result: { ok: true, data: { saved: true } } })
  })
})
