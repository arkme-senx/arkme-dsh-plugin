import { generateKeyPairSync, sign } from 'node:crypto'
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs'
import http from 'node:http'
import os from 'node:os'
import path from 'node:path'
import vm from 'node:vm'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { ArkmeCloudMarketClient } from '../../src/extensions/cloud-market-client.js'
import { createArkmeHostApi } from '../../src/host-api.js'
import {
  ArkmeDesktopMiniAppRuntime,
  buildDesktopBridgeScript,
  type DesktopMiniAppActivityReporter,
  type DesktopMiniAppSessionEvictedEvent,
} from '../../src/miniapps/desktop-runtime.js'
import { packMiniAppDirectoryToZip } from '../../src/miniapps/publisher.js'
import { MINIAPP_PLACEHOLDER_ICON_PNG_BASE64 } from '../../src/miniapps/template.js'

const tempDirs: string[] = []
const activeRuntimes: ArkmeDesktopMiniAppRuntime[] = []
const activeServers: http.Server[] = []

function makeTempDir(prefix: string): string {
  const dir = mkdtempSync(path.join(os.tmpdir(), prefix))
  tempDirs.push(dir)
  return dir
}

function writeSampleMiniApp(dir: string, name = '测试小程序'): void {
  mkdirSync(dir, { recursive: true })
  writeFileSync(path.join(dir, 'manifest.json'), JSON.stringify({
    format: 'arkme-miniapp',
    format_version: 1,
    name,
    version: '1.0.0',
    min_bridge_version: '1.0.0',
    description: '桌面运行时加固单元测试',
    entry: 'index.html',
    icon: 'icon.png',
    display: { layout: 'responsive' },
    storage: { schema_version: 1 },
    permissions: [
      { scope: 'storage:private', required: true, default_range: 'created_by_app', reason: '私有数据存储' },
      { scope: 'arrangement:delete', required: false, default_range: 'created_by_app', reason: '删除安排' },
      { scope: 'notification:send', required: false, default_range: 'all', reason: '发送提醒' },
    ],
    allowed_external_urls: [],
  }))
  writeFileSync(path.join(dir, 'index.html'), '<!doctype html><html><head><title>Test</title></head><body><h1>Hardening</h1></body></html>')
  writeFileSync(path.join(dir, 'icon.png'), Buffer.from(MINIAPP_PLACEHOLDER_ICON_PNG_BASE64, 'base64'))
}

function makeSignedKeyPair() {
  const { publicKey, privateKey } = generateKeyPairSync('ed25519')
  const pubPem = publicKey.export({ type: 'spki', format: 'pem' }).toString()
  return {
    keyId: 'hardening-ed25519-1',
    pubPem,
    signEnvelope(envelope: Record<string, unknown>): string {
      return sign(null, Buffer.from(JSON.stringify(envelope), 'utf8'), privateKey).toString('base64')
    },
  }
}

afterEach(async () => {
  while (activeRuntimes.length > 0) {
    await activeRuntimes.pop()!.close()
  }
  while (activeServers.length > 0) {
    const srv = activeServers.pop()!
    await new Promise<void>((resolve) => srv.close(() => resolve()))
  }
  while (tempDirs.length > 0) {
    rmSync(tempDirs.pop()!, { recursive: true, force: true })
  }
})

describe('ArkmeDesktopMiniAppRuntime multi-task hardening & isolation', () => {
  it('performs true LRU eviction with full cleanup (visits, waiters, confirmations, eviction callback & error)', async () => {
    const dirA = makeTempDir('arkme-lru-a-')
    const dirB = makeTempDir('arkme-lru-b-')
    const dirC = makeTempDir('arkme-lru-c-')
    writeSampleMiniApp(dirA, 'App A')
    writeSampleMiniApp(dirB, 'App B')
    writeSampleMiniApp(dirC, 'App C')

    const closedVisits: Array<{ extensionId: string; sessionId?: string }> = []
    const ledger: DesktopMiniAppActivityReporter = {
      recordMiniAppOpen: vi.fn(() => true),
      recordMiniAppClose: vi.fn((input) => {
        closedVisits.push({ extensionId: input.extensionId, ...(input.sessionId ? { sessionId: input.sessionId } : {}) })
        return true
      }),
      flushActivityActions: vi.fn(async () => undefined),
      flush: vi.fn(async () => undefined),
    }
    const evictedEvents: DesktopMiniAppSessionEvictedEvent[] = []
    let waitAborted = false

    const runtime = new ArkmeDesktopMiniAppRuntime({
      extensionPost: vi.fn(async (apiPath: string, _body: Record<string, unknown>, signal?: AbortSignal) => {
        if (apiPath === '/api/v1/miniapps/collection/events/wait') {
          return await new Promise((_resolve, reject) => {
            signal?.addEventListener('abort', () => {
              waitAborted = true
              reject(new DOMException('aborted', 'AbortError'))
            }, { once: true })
          })
        }
        return {} as never
      }),
      runtimeInvoke: vi.fn(async () => ({ ok: true as const, result: {} })),
      currentUserId: async () => 1001,
      webPort: 34567,
      maxSessions: 2,
      activityLedger: ledger,
      onSessionEvicted: (ev) => evictedEvents.push(ev),
    })
    activeRuntimes.push(runtime)

    const extA = 'mp-aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa'
    const extB = 'mp-bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb'
    const extC = 'mp-cccccccccccccccccccccccccccccccc'

    const sA = await runtime.openLocal({ distDir: dirA, extensionId: extA })
    const sB = await runtime.openLocal({ distDir: dirB, extensionId: extB })

    // Confirm storage:private on sB and start a long-poll waiter + active visit on sB
    await runtime.confirmGrants({
      sessionId: sB.sessionId,
      grants: [
        { scope: 'storage:private', range: 'created_by_app' },
        { scope: 'arrangement:delete', range: 'created_by_app' },
      ],
    })
    runtime.openUsageSession({ sessionId: sB.sessionId, visitId: 'visit-b-1' })

    // Touch sA AFTER sB so sB becomes the least recently used session!
    runtime.openUsageSession({ sessionId: sA.sessionId, visitId: 'visit-a-1' })

    // Trigger a pending confirmation token on sB so eviction must clean it up
    const pendingRes = await runtime.handleBridgeCall({
      sessionId: sB.sessionId,
      envelope: { v: 1, type: 'request', id: 'req-del-1', method: 'mp.data.arrangement.delete', params: { ids: ['a1'] } },
    })
    // Touch sA again right after so sB is still LRU
    await runtime.handleBridgeCall({
      sessionId: sA.sessionId,
      envelope: { v: 1, type: 'request', id: 'req-theme-a', method: 'mp.ui.getTheme', params: {} },
    })
    expect(pendingRes.requiresConfirmation).toBe(true)

    // Wait on sB in background; keep sA most recently used right before opening sC
    const waitPromise = runtime.waitCollectionChanges({ sessionId: sB.sessionId, lastKnownSeq: 7, timeoutMs: 20_000 })
    // Re-touch sA via openUsageSession / bridge call so sB is strictly LRU
    await runtime.handleBridgeCall({
      sessionId: sA.sessionId,
      envelope: { v: 1, type: 'request', id: 'req-theme-a2', method: 'mp.ui.getTheme', params: {} },
    })

    // Opening sC exceeds maxSessions=2 -> MUST evict sB (LRU), NOT sA!
    const sC = await runtime.openLocal({ distDir: dirC, extensionId: extC })

    expect(runtime.hasSession(sA.sessionId)).toBe(true)
    expect(runtime.hasSession(sB.sessionId)).toBe(false)
    expect(runtime.hasSession(sC.sessionId)).toBe(true)

    // 1. Waiter on evicted sB aborts cleanly and resolves with evicted=true, reason='lru'
    const waitResult = await waitPromise
    expect(waitAborted).toBe(true)
    expect(waitResult).toEqual({
      changed: false,
      latest_seq: 7,
      active: false,
      evicted: true,
      evictionReason: 'lru',
    })

    // 2. Active visit on sB was closed in activity ledger
    expect(closedVisits.some((v) => v.extensionId === extB && v.sessionId === 'visit-b-1')).toBe(true)

    // 3. Eviction listener & getSessionEviction recorded exact metadata
    expect(evictedEvents).toHaveLength(1)
    expect(evictedEvents[0]?.sessionId).toBe(sB.sessionId)
    expect(evictedEvents[0]?.reason).toBe('lru')
    expect(runtime.getSessionEviction(sB.sessionId)?.reason).toBe('lru')

    // 4. Subsequent bridge call on sB reports structured `session_evicted`
    const evictedReply = await runtime.handleBridgeCall({
      sessionId: sB.sessionId,
      envelope: { v: 1, type: 'request', id: 'req-after', method: 'mp.ui.getTheme', params: {} },
    })
    const errObj = (evictedReply.reply as { result?: { error?: { code?: string }; meta?: { evicted?: boolean; reason?: string } } }).result
    expect(errObj?.error?.code).toBe('session_evicted')
    expect(errObj?.meta?.evicted).toBe(true)
    expect(errObj?.meta?.reason).toBe('lru')
  })

  it('enforces strict userId ownership across HTTP preview assets, RPCs, and purges prior user sessions on switch', async () => {
    const dir = makeTempDir('arkme-owner-')
    writeSampleMiniApp(dir, 'Private Board')

    let activeUser: number | undefined = 1001
    const evicted: DesktopMiniAppSessionEvictedEvent[] = []
    const runtime = new ArkmeDesktopMiniAppRuntime({
      extensionPost: vi.fn(async () => ({}) as never),
      runtimeInvoke: vi.fn(async () => ({ ok: true as const, result: {} })),
      currentUserId: async () => activeUser,
      webPort: 34567,
      onSessionEvicted: (ev) => evicted.push(ev),
    })
    activeRuntimes.push(runtime)

    const sessionA = await runtime.openLocal({ distDir: dir, extensionId: 'mp-11111111111111111111111111111111' })

    // User 1001 can fetch preview assets & call bridge
    const okAsset = await fetch(sessionA.previewUrl, { headers: { 'Sec-Fetch-Dest': 'iframe' } })
    expect(okAsset.status).toBe(200)
    expect(runtime.getLatestSession({ expectedUserId: 1001 })?.sessionId).toBe(sessionA.sessionId)

    // Switch active user to 2002 WITHOUT calling closeSessionsForAccountSwitch yet
    activeUser = 2002

    // 1. Isolated HTTP asset server fails closed with 404
    const deniedAsset = await fetch(sessionA.previewUrl, { headers: { 'Sec-Fetch-Dest': 'iframe' } })
    expect(deniedAsset.status).toBe(404)

    // 2. handleBridgeCall returns structured account_mismatch
    const deniedBridge = await runtime.handleBridgeCall({
      sessionId: sessionA.sessionId,
      envelope: { v: 1, type: 'request', id: 'req-mismatch', method: 'mp.ui.getTheme', params: {} },
    })
    expect((deniedBridge.reply as { result?: { error?: { code?: string } } }).result?.error?.code).toBe('account_mismatch')

    // 3. confirmGrants rejects on mismatch
    await expect(runtime.confirmGrants({
      sessionId: sessionA.sessionId,
      grants: [{ scope: 'storage:private', range: 'created_by_app' }],
    })).rejects.toThrow(/不匹配/)

    // 4. waitCollectionChanges fails closed with account_switch
    const deniedWait = await runtime.waitCollectionChanges({ sessionId: sessionA.sessionId, lastKnownSeq: 0 })
    expect(deniedWait).toEqual({
      changed: false,
      latest_seq: 0,
      active: false,
      evicted: true,
      evictionReason: 'account_switch',
    })

    // 5. Synchronous methods honor expectedUserId
    expect(runtime.getLatestSession({ expectedUserId: 2002 })).toBeUndefined()
    expect(runtime.openUsageSession({ sessionId: sessionA.sessionId, expectedUserId: 2002 })).toEqual({ opened: false })
    expect(runtime.closeSession({ sessionId: sessionA.sessionId, expectedUserId: 2002 })).toEqual({ closed: false })

    // 6. Opening a session under user 2002 auto-evicts user 1001's session
    const sessionB = await runtime.openLocal({ distDir: dir, extensionId: 'mp-22222222222222222222222222222222' })
    expect(runtime.hasSession(sessionA.sessionId)).toBe(false)
    expect(runtime.hasSession(sessionB.sessionId)).toBe(true)
    expect(evicted.some((ev) => ev.sessionId === sessionA.sessionId && ev.reason === 'account_switch')).toBe(true)

    // 7. Logging out purges user 2002's session too
    expect(runtime.closeSessionsForAccountSwitch(undefined)).toBe(1)
    expect(runtime.hasSession(sessionB.sessionId)).toBe(false)
    expect(runtime.getLatestSession()).toBeUndefined()
  })

  it('forwards skip_recent and launch_source on openCloud and skip_recent=true on pullCloudBundle', async () => {
    const srcDir = makeTempDir('arkme-cloud-src-')
    writeSampleMiniApp(srcDir, 'Cloud App')
    const packed = packMiniAppDirectoryToZip(srcDir)
    const keys = makeSignedKeyPair()
    const extId = 'mp-33333333333333333333333333333333'
    const publishedAt = 1_760_000_000_000
    const signature = keys.signEnvelope({
      format_version: 4,
      artifact_kind: 'arkme-miniapp',
      extension_id: extId,
      version: '1.0.0',
      execution_model: 'arkme-miniapp-webview',
      artifact_sha256: packed.artifactSha256,
      manifest_sha256: packed.manifestSha256,
      published_at: publishedAt,
      signing_key_id: keys.keyId,
    })

    const resolvePayloads: Array<Record<string, unknown>> = []
    const runtime = new ArkmeDesktopMiniAppRuntime({
      extensionPost: vi.fn(async (apiPath: string, body: Record<string, unknown>) => {
        if (apiPath === '/api/v1/extensions/resolve-install') {
          resolvePayloads.push(body)
          return {
            extension_id: extId,
            version: '1.0.0',
            artifact_kind: 'arkme-miniapp',
            artifact_url: 'https://cdn.example.test/app.zip',
            artifact_sha256: packed.artifactSha256,
            manifest_sha256: packed.manifestSha256,
            published_at: publishedAt,
            signing_key_id: keys.keyId,
            signature,
          } as never
        }
        return {} as never
      }),
      runtimeInvoke: vi.fn(async () => ({ ok: true as const, result: {} })),
      currentUserId: async () => 1001,
      webPort: 34567,
      trustedSigningKeys: { [keys.keyId]: keys.pubPem },
      fetchImpl: vi.fn(async () => new Response(new Uint8Array(packed.zipBytes), { status: 200 })) as unknown as typeof fetch,
    })
    activeRuntimes.push(runtime)

    await runtime.openCloud({
      extensionId: extId,
      launchSource: 'command_palette',
      skipRecent: true,
    })
    expect(resolvePayloads[0]).toMatchObject({
      extension_id: extId,
      skip_recent: true,
      launch_source: 'command_palette',
    })

    const pullDest = path.join(makeTempDir('arkme-cloud-pull-'), 'out')
    await runtime.pullCloudBundle({ extensionId: extId, destDir: pullDest })
    expect(resolvePayloads[1]).toMatchObject({
      extension_id: extId,
      skip_recent: true,
    })
  })

  it('guards 0x0 hidden containers in bridge script and forwards Cmd/Ctrl+K shortcut safely', () => {
    const script = buildDesktopBridgeScript('aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa', {}, { layout: 'responsive' })
    const parentMessages: unknown[] = []
    const attrs = new Map<string, string>()
    const listeners = new Map<string, Array<(ev: unknown) => void>>()
    const removedListeners: Array<{ type: string; capture: boolean }> = []
    let resizeObserverCb: (() => void) | undefined

    const docEl = {
      clientWidth: 1120,
      clientHeight: 800,
      style: { setProperty: vi.fn() },
      setAttribute: (k: string, v: string) => attrs.set(k, v),
      getAttribute: (k: string) => attrs.get(k),
    }

    const sandboxWindow: Record<string, unknown> = {
      innerWidth: 1120,
      innerHeight: 800,
      devicePixelRatio: 2,
      parent: {
        postMessage: (payload: unknown) => parentMessages.push(payload),
      },
      matchMedia: () => ({ matches: true }),
      addEventListener: (type: string, fn: (ev: unknown) => void) => {
        const list = listeners.get(type) ?? []
        list.push(fn)
        listeners.set(type, list)
      },
      removeEventListener: (type: string, _fn: (ev: unknown) => void, capture?: boolean) => {
        removedListeners.push({ type, capture: Boolean(capture) })
      },
      requestAnimationFrame: (cb: () => void) => { cb(); return 1 },
      cancelAnimationFrame: vi.fn(),
    }

    class MockResizeObserver {
      constructor(cb: () => void) { resizeObserverCb = cb }
      observe = vi.fn()
      disconnect = vi.fn()
    }

    const ctx = vm.createContext({
      window: sandboxWindow,
      document: { documentElement: docEl, readyState: 'complete', addEventListener: vi.fn() },
      navigator: { platform: 'MacIntel', language: 'zh-CN', onLine: true },
      ResizeObserver: MockResizeObserver,
      TextEncoder,
      setTimeout,
      clearTimeout,
      Intl,
      Promise,
      Map,
      Set,
    })
    vm.runInContext(script, ctx)

    // Initial sync records expanded 1120x800
    expect(attrs.get('data-arkme-size-class')).toBe('expanded')
    const initialMetricsCount = parentMessages.filter((m) => (m as { __arkme_miniapp_layout_metrics__?: boolean }).__arkme_miniapp_layout_metrics__).length
    expect(initialMetricsCount).toBe(1)

    const layoutEvents: unknown[] = []
    const mp = sandboxWindow.mp as {
      onEvent: (name: string, fn: (ev: unknown) => void) => void
      device: { getLayout: () => Promise<Record<string, unknown>>; getInfo: () => Promise<Record<string, unknown>> }
    }
    mp.onEvent('layout.changed', (ev) => layoutEvents.push(ev))

    // Collapse container to 0x0 (hidden background tab) -> must NOT thrash size_class or fire layout.changed
    docEl.clientWidth = 0
    docEl.clientHeight = 0
    sandboxWindow.innerWidth = 0
    sandboxWindow.innerHeight = 0
    resizeObserverCb?.()

    expect(attrs.get('data-arkme-size-class')).toBe('expanded')
    expect(layoutEvents).toHaveLength(0)
    const metricsAfterCollapse = parentMessages.filter((m) => (m as { __arkme_miniapp_layout_metrics__?: boolean }).__arkme_miniapp_layout_metrics__)
    expect(metricsAfterCollapse).toHaveLength(1)

    // Cmd+K forwards safe read-only command_palette shortcut and calls preventDefault()
    const keydownHandlers = listeners.get('keydown') ?? []
    expect(keydownHandlers.length).toBeGreaterThan(0)

    const preventCmdK = vi.fn()
    keydownHandlers[0]!({ metaKey: true, ctrlKey: false, altKey: false, shiftKey: false, key: 'k', isComposing: false, repeat: false, defaultPrevented: false, preventDefault: preventCmdK })
    expect(preventCmdK).toHaveBeenCalledTimes(1)
    expect(parentMessages).toContainEqual({
      __arkme_miniapp_host_shortcut__: true,
      sessionId: 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa',
      shortcut: 'command_palette',
    })

    // IME composing Cmd+K must be ignored
    const preventIme = vi.fn()
    keydownHandlers[0]!({ metaKey: true, ctrlKey: false, altKey: false, shiftKey: false, key: 'k', isComposing: true, repeat: false, defaultPrevented: false, preventDefault: preventIme })
    expect(preventIme).not.toHaveBeenCalled()

    // pagehide removes capture keydown listener cleanly
    const pagehideHandlers = listeners.get('pagehide') ?? []
    pagehideHandlers.forEach((fn) => fn({}))
    expect(removedListeners.some((r) => r.type === 'keydown' && r.capture)).toBe(true)
  })
})

describe('Host API & CloudMarketClient recent/team MiniApp plumbing + logout purge', () => {
  it('routes miniapps.recent.*, miniapps.team.*, enforces origin-required, and purges desktop sessions on auth.logout', async () => {
    const dir = makeTempDir('arkme-host-api-')
    writeSampleMiniApp(dir, 'Ops Board')

    const posted: Array<{ path: string; body: Record<string, unknown> }> = []
    const cloudMarket = new ArkmeCloudMarketClient(async <T>(apiPath: string, body: Record<string, unknown>) => {
      posted.push({ path: apiPath, body })
      if (apiPath === '/api/v1/miniapps/recent/list') {
        return { items: [{ extension_id: 'mp-aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa', name: 'Ops Board', description: '', visibility: 'team', publisher_type: 'team', publisher_team_id: 77, latest_version: '1.0.0', last_opened_at: 123, open_count: 2 }] } as T
      }
      if (apiPath === '/api/v1/miniapps/recent/touch') {
        return { extension_id: body.extension_id, last_opened_at: 456, recorded: true } as T
      }
      if (apiPath === '/api/v1/miniapps/recent/remove') {
        return { removed: true } as T
      }
      if (apiPath === '/api/v1/miniapps/team/list') {
        return { team_id: body.team_id, can_manage_team: true, can_update_team: true, total: 1, items: [], has_more: false } as T
      }
      if (apiPath === '/api/v1/miniapps/visibility/publish-team') {
        return { extension_id: body.extension_id, version: '1.0.0', visibility: 'team', publisher_type: 'team', team_id: body.team_id, latest_stable_version: '1.0.0', published: true, updated_at: 789 } as T
      }
      return {} as T
    })

    const runtime = new ArkmeDesktopMiniAppRuntime({
      extensionPost: vi.fn(async () => ({}) as never),
      runtimeInvoke: vi.fn(async () => ({ ok: true as const, result: {} })),
      currentUserId: async () => 1001,
      webPort: 34567,
    })
    activeRuntimes.push(runtime)
    const opened = await runtime.openLocal({ distDir: dir, extensionId: 'mp-aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa' })
    expect(runtime.hasSession(opened.sessionId)).toBe(true)

    const fakeService = {
      accountScope: { readyAccountUserId: () => 1001 },
      authStatus: async () => ({ status: 'authenticated', environment: 'test', userId: 1001 }),
      logout: vi.fn(async () => ({ status: 'unauthenticated', environment: 'test' })),
    } as never

    let serverPort = 0
    const server = http.createServer((req, res) => {
      const handler = createArkmeHostApi(fakeService, {
        expectedPort: serverPort,
        miniAppDesktopRuntime: runtime,
        cloudMarketClient: () => cloudMarket,
      })
      void handler(req, res)
    })
    activeServers.push(server)
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()))
    serverPort = (server.address() as { port: number }).port
    const baseUrl = `http://127.0.0.1:${serverPort}`

    const callHost = async (operation: string, params: Record<string, unknown>, includeOrigin = true) => {
      const res = await fetch(`${baseUrl}/api`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          ...(includeOrigin ? { Origin: baseUrl } : {}),
        },
        body: JSON.stringify({ operation, params }),
      })
      return { status: res.status, body: await res.json() as { ok: boolean; value?: unknown; error?: { code?: string } } }
    }

    // 1. Read operations work via cloudMarketClient (Web BFF / standalone parity)
    const recentList = await callHost('miniapps.recent.list', { limit: 10, teamId: 77 })
    expect(recentList.status).toBe(200)
    expect(recentList.body.ok).toBe(true)
    expect(posted[0]).toEqual({ path: '/api/v1/miniapps/recent/list', body: { limit: 10, team_id: 77 } })

    const teamList = await callHost('miniapps.team.list', { teamId: 77, includePublic: true, limit: 20 })
    expect(teamList.status).toBe(200)
    expect(teamList.body.ok).toBe(true)
    expect(posted[1]).toEqual({ path: '/api/v1/miniapps/team/list', body: { team_id: 77, include_public: true, limit: 20 } })

    // 2. Mutating operations enforce origin-required (403 without Origin)
    for (const op of ['miniapps.recent.touch', 'miniapps.recent.remove', 'miniapps.team.publish', 'miniapps.desktop.close-all']) {
      const noOrigin = await callHost(op, { extensionId: 'mp-aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa', teamId: 77 }, false)
      expect(noOrigin.status).toBe(403)
      expect(noOrigin.body.error?.code).toBe('origin-required')
    }

    // 3. Mutating operations succeed with trusted Origin
    const touched = await callHost('miniapps.recent.touch', { extensionId: 'mp-aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa', source: 'command_palette' })
    expect(touched.status).toBe(200)
    expect(touched.body.ok).toBe(true)

    const removed = await callHost('miniapps.recent.remove', { extensionId: 'mp-aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa' })
    expect(removed.status).toBe(200)
    expect(removed.body.ok).toBe(true)

    const published = await callHost('miniapps.team.publish', { extensionId: 'mp-aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa', teamId: 77, version: '1.0.0' })
    expect(published.status).toBe(200)
    expect(published.body.ok).toBe(true)

    // 4. auth.logout purges active desktop MiniApp sessions immediately
    const logoutRes = await callHost('auth.logout', {})
    expect(logoutRes.status).toBe(200)
    expect(logoutRes.body.ok).toBe(true)
    expect(runtime.hasSession(opened.sessionId)).toBe(false)
    expect(runtime.getSessionEviction(opened.sessionId)?.reason).toBe('account_switch')

    // 5. F3 regression: invalid teamId on miniapps.recent.list fails closed with 400 (never silently returns personal recents)
    const badTeamRes = await callHost('miniapps.recent.list', { teamId: '77' })
    expect(badTeamRes.status).toBe(400)
    expect(badTeamRes.body.error?.code).toBe('miniapp-team-id-invalid')
  })

  it('covers F4/F5/F9/F10/F11: guest session, currentUserId throw fail-closed, in-flight bridge eviction race, and factory peek logout', async () => {
    const dir = makeTempDir('arkme-edge-')
    writeSampleMiniApp(dir, 'Edge App')

    // 1. Guest session (userId undefined) works for asset fetch & bridge, then fails closed if currentUserId throws
    let guestMode: 'guest' | 'throw' | 'user' = 'guest'
    const guestRuntime = new ArkmeDesktopMiniAppRuntime({
      extensionPost: vi.fn(async () => ({}) as never),
      runtimeInvoke: vi.fn(async () => ({ ok: true as const, result: {} })),
      currentUserId: async () => {
        if (guestMode === 'throw') throw new Error('keychain locked')
        return guestMode === 'user' ? 1001 : undefined
      },
      webPort: 34567,
    })
    activeRuntimes.push(guestRuntime)
    const guestSession = await guestRuntime.openLocal({ distDir: dir })
    expect((await fetch(guestSession.previewUrl, { headers: { 'Sec-Fetch-Dest': 'iframe' } })).status).toBe(200)
    guestMode = 'user'
    expect((await fetch(guestSession.previewUrl, { headers: { 'Sec-Fetch-Dest': 'iframe' } })).status).toBe(404)
    expect(guestRuntime.declineNotificationPermission({ sessionId: guestSession.sessionId, expectedUserId: 1001 })).toMatchObject({
      granted: false,
      status: 'denied',
      account_mismatch: true,
    })
    const loggedSession = await guestRuntime.openLocal({ distDir: dir })
    guestMode = 'throw'
    expect((await fetch(loggedSession.previewUrl, { headers: { 'Sec-Fetch-Dest': 'iframe' } })).status).toBe(404)

    // 2. F5 regression: eviction during `await currentUserId()` returns session_evicted instead of executing on cleared maps
    let releaseUserId!: (v: number | undefined) => void
    let gateNextUserRead = false
    const raceRuntime = new ArkmeDesktopMiniAppRuntime({
      extensionPost: vi.fn(async () => ({}) as never),
      runtimeInvoke: vi.fn(async () => ({ ok: true as const, result: {} })),
      currentUserId: async () => {
        if (!gateNextUserRead) return 1001
        gateNextUserRead = false
        return await new Promise<number | undefined>((resolve) => { releaseUserId = resolve })
      },
      webPort: 34567,
    })
    activeRuntimes.push(raceRuntime)
    const raceSession = await raceRuntime.openLocal({ distDir: dir })
    gateNextUserRead = true
    const inFlightBridge = raceRuntime.handleBridgeCall({
      sessionId: raceSession.sessionId,
      envelope: { v: 1, type: 'request', id: 'race-1', method: 'mp.local.set', params: { items: { k: 'v' } } },
    })
    // Evict while resolveActiveUserId is suspended
    raceRuntime.closeAllSessions('closed')
    releaseUserId(1001)
    const raceReply = await inFlightBridge
    expect((raceReply.reply as { result?: { error?: { code?: string } } }).result?.error?.code).toBe('session_evicted')

    // 3. F4 regression: factory runtime with peekMiniAppDesktopRuntime preserves sessions when logout fails, purges when logout succeeds
    let shouldFailLogout = true
    let factoryCalled = 0
    const peekRuntime = new ArkmeDesktopMiniAppRuntime({
      extensionPost: vi.fn(async () => ({}) as never),
      runtimeInvoke: vi.fn(async () => ({ ok: true as const, result: {} })),
      currentUserId: async () => 1001,
      webPort: 34567,
    })
    activeRuntimes.push(peekRuntime)
    const peekSession = await peekRuntime.openLocal({ distDir: dir })
    const fakeService = {
      logout: vi.fn(async () => {
        if (shouldFailLogout) throw new Error('network down')
        return { status: 'unauthenticated', environment: 'test' }
      }),
    } as never
    let port = 0
    const srv = http.createServer((req, res) => {
      const h = createArkmeHostApi(fakeService, {
        expectedPort: port,
        miniAppDesktopRuntime: () => { factoryCalled += 1; return peekRuntime },
        peekMiniAppDesktopRuntime: () => peekRuntime,
      })
      void h(req, res)
    })
    activeServers.push(srv)
    await new Promise<void>((resolve) => srv.listen(0, '127.0.0.1', () => resolve()))
    port = (srv.address() as { port: number }).port
    const base = `http://127.0.0.1:${port}`

    const failLogout = await fetch(`${base}/api`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Origin: base },
      body: JSON.stringify({ operation: 'auth.logout', params: {} }),
    })
    expect(failLogout.status).toBe(500)
    expect(peekRuntime.hasSession(peekSession.sessionId)).toBe(true)
    expect(factoryCalled).toBe(0)

    shouldFailLogout = false
    const okLogout = await fetch(`${base}/api`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Origin: base },
      body: JSON.stringify({ operation: 'auth.logout', params: {} }),
    })
    expect(okLogout.status).toBe(200)
    expect(peekRuntime.hasSession(peekSession.sessionId)).toBe(false)
    expect(factoryCalled).toBe(0)
  })
})
