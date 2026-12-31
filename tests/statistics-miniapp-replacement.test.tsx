// @vitest-environment jsdom
import { generateKeyPairSync, sign } from 'node:crypto'
import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { ArkmeDesktopMiniAppRuntime } from '../src/miniapps/desktop-runtime.js'
import { packMiniAppDirectoryToZip } from '../src/miniapps/publisher.js'
import { createMiniAppSDK, type MiniAppBridgeTransport } from '../src/miniapps/sdk-runtime.js'
import { MINIAPP_PLACEHOLDER_ICON_PNG_BASE64 } from '../src/miniapps/template.js'
import {
  buildMiniAppWindowKey,
  openMiniAppInWindowOrFallback,
  readLatestOfficialStatsLaunchParams,
  subscribeMiniAppHostEvents,
  type MiniAppHostBroadcastEvent,
  type MiniAppWindowBridge,
} from '../src/client/miniapp-window.js'
import {
  buildStatisticsMiniAppLaunchParams,
  STATISTICS_MINIAPP_PROD_EXTENSION_ID,
} from '../src/client/statistics-miniapp-config.js'
import { arkmeUi } from '../src/client/ui-controller.js'
import { arkmeAuthStore } from '../src/client/auth-store.js'
import { createArkmeSdk } from '../src/sdk/index.js'
import { analyticsReadTool } from '../src/tools/business/conversation/analytics.js'

const tempDirs: string[] = []

function makeSignedKeyPair() {
  const { publicKey, privateKey } = generateKeyPairSync('ed25519')
  const pubPem = publicKey.export({ type: 'spki', format: 'pem' }).toString()
  return {
    keyId: 'official-stats-ed25519-test-1',
    pubPem,
    signEnvelope(envelope: Record<string, unknown>): string {
      return sign(null, Buffer.from(JSON.stringify(envelope), 'utf8'), privateKey).toString('base64')
    },
  }
}

afterEach(() => {
  arkmeUi.dismissMiniAppLaunch()
  delete (globalThis as { arkmeMiniApp?: MiniAppWindowBridge }).arkmeMiniApp
  try {
    globalThis.localStorage?.clear()
  } catch {
    // Ignore storage cleanup errors.
  }
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()!
    rmSync(dir, { recursive: true, force: true })
  }
  vi.restoreAllMocks()
})

describe('Official Statistics MiniApp Desktop Replacement', () => {
  it('routes arkmeUi.showStatistics(month?) to official mp-9988... with normalized launchParams', () => {
    arkmeUi.openCalendarDate('2026-12-15')
    expect(arkmeUi.getViewSnapshot().calendarOpen).toBe(true)

    arkmeUi.showStatistics('2026-12')
    const snapMonth = arkmeUi.getViewSnapshot()
    expect(snapMonth.calendarOpen).toBeUndefined()
    expect(snapMonth.miniAppLaunchRequest).toMatchObject({
      extensionId: STATISTICS_MINIAPP_PROD_EXTENSION_ID,
      launchSource: 'statistics',
      launchParams: {
        scope: 'month',
        month: '2026-12',
        year: '2026',
        month_num: '12',
      },
    })

    arkmeUi.showStatistics()
    expect(arkmeUi.getViewSnapshot().miniAppLaunchRequest).toMatchObject({
      extensionId: STATISTICS_MINIAPP_PROD_EXTENSION_ID,
      launchSource: 'statistics',
      launchParams: { scope: 'all' },
    })

    expect(buildStatisticsMiniAppLaunchParams('invalid')).toEqual({ scope: 'all' })
  })

  it('keeps a singleton windowKey per account for official statistics, records versioned launchParams, and suppresses cross-window broadcast on regular MiniApps', async () => {
    const keyAll = buildMiniAppWindowKey('prod:11', {
      sourceKind: 'cloud',
      extensionId: STATISTICS_MINIAPP_PROD_EXTENSION_ID,
      launchParams: { scope: 'all' },
    })
    const keyMonth = buildMiniAppWindowKey('prod:11', {
      sourceKind: 'cloud',
      extensionId: STATISTICS_MINIAPP_PROD_EXTENSION_ID,
      launchParams: { scope: 'month', month: '2026-12', year: '2026', month_num: '12' },
    })
    expect(keyAll).toBe(`cloud:prod:11:${STATISTICS_MINIAPP_PROD_EXTENSION_ID}`)
    expect(keyMonth).toBe(keyAll)

    const regularId = 'mp-11111111111111111111111111111111'
    const otherA = buildMiniAppWindowKey('prod:11', {
      sourceKind: 'cloud',
      extensionId: regularId,
      launchParams: { month: '2026-11' },
    })
    const otherB = buildMiniAppWindowKey('prod:11', {
      sourceKind: 'cloud',
      extensionId: regularId,
      launchParams: { month: '2026-12' },
    })
    expect(otherA).not.toBe(otherB)

    vi.spyOn(arkmeAuthStore, 'getSnapshot').mockReturnValue({
      auth: { status: 'authenticated', environment: 'prod', userId: 11 },
    } as never)

    const bridgeMock: MiniAppWindowBridge = {
      version: 1,
      account: vi.fn().mockResolvedValue(true),
      focusExisting: vi.fn().mockResolvedValue(true),
      open: vi.fn().mockResolvedValue(true),
      context: vi.fn().mockResolvedValue(null),
      active: vi.fn().mockResolvedValue(true),
      visitStarted: vi.fn().mockResolvedValue(true),
      setTitle: vi.fn().mockResolvedValue(true),
      setBounds: vi.fn().mockResolvedValue(true),
      prefillArko: vi.fn().mockResolvedValue(true),
      close: vi.fn().mockResolvedValue(undefined),
      onContextChanged: () => () => {},
      onInvalidated: () => () => {},
      onPrefillArko: () => () => {},
      onClosed: () => () => {},
    }
    ;(globalThis as { arkmeMiniApp?: MiniAppWindowBridge }).arkmeMiniApp = bridgeMock

    const events: MiniAppHostBroadcastEvent[] = []
    const unsub = subscribeMiniAppHostEvents((ev) => events.push(ev))
    try {
      const res = await openMiniAppInWindowOrFallback({
        extensionId: STATISTICS_MINIAPP_PROD_EXTENSION_ID,
        launchSource: 'statistics',
        launchParams: { scope: 'month', month: '2026-12' },
        accountKey: 'prod:11',
      })
      expect(res).toEqual({ mode: 'window', reused: true })
      expect(bridgeMock.focusExisting).toHaveBeenCalledWith(
        'prod:11',
        `cloud:prod:11:${STATISTICS_MINIAPP_PROD_EXTENSION_ID}`,
      )
      expect(events).toHaveLength(1)
      expect(events[0]).toMatchObject({
        type: 'launch-params',
        windowKey: `cloud:prod:11:${STATISTICS_MINIAPP_PROD_EXTENSION_ID}`,
        accountKey: 'prod:11',
        extensionId: STATISTICS_MINIAPP_PROD_EXTENSION_ID,
        launchParams: { scope: 'month', month: '2026-12' },
      })
      const persisted = readLatestOfficialStatsLaunchParams(`cloud:prod:11:${STATISTICS_MINIAPP_PROD_EXTENSION_ID}`)
      expect(persisted?.launchParams).toEqual({ scope: 'month', month: '2026-12' })

      // Regular non-statistics MiniApp reuse must NOT emit cross-window launch-params broadcast
      events.length = 0
      const resRegular = await openMiniAppInWindowOrFallback({
        extensionId: regularId,
        launchParams: { month: '2026-12' },
        accountKey: 'prod:11',
      })
      expect(resRegular).toEqual({ mode: 'window', reused: true })
      expect(events).toHaveLength(0)
    } finally {
      unsub()
    }
  })

  it('registers mp.data.stats.*, mp.data.calendar.buckets, mp.ui.openEvidence, updateLaunchParams and enforces range="all" on stats', async () => {
    const rootDir = mkdtempSync(path.join(os.tmpdir(), 'stats-mp-test-'))
    tempDirs.push(rootDir)
    const appDir = path.join(rootDir, 'app')
    mkdirSync(appDir, { recursive: true })
    writeFileSync(
      path.join(appDir, 'manifest.json'),
      JSON.stringify({
        format: 'arkme-miniapp',
        format_version: 2,
        name: '即我统计',
        version: '2.0.0',
        entry: 'index.html',
        display: { layout: 'responsive', orientation: 'auto' },
        permissions: [
          { scope: 'record:read', default_range: 'all', reason: '统计全量非私密快记', required: true },
        ],
      }),
    )
    writeFileSync(path.join(appDir, 'index.html'), '<!doctype html><html><body>ok</body></html>')

    const runtimeInvocations: Array<{ operation_id: string; input: unknown }> = []
    const runtime = new ArkmeDesktopMiniAppRuntime({
      storageDir: path.join(rootDir, 'storage'),
      currentUserId: async () => 11,
      extensionPost: async (endpoint: string) => {
        if (endpoint === '/api/v1/miniapps/grants/get') throw Object.assign(new Error('not found'), { upstreamStatus: 404 })
        return {}
      },
      runtimeInvoke: async (req) => {
        runtimeInvocations.push({ operation_id: req.operation_id, input: req.input })
        return { ok: true, result: { echoed_op: req.operation_id } }
      },
    })

    try {
      const session = await runtime.openLocal({
        distDir: appDir,
        extensionId: STATISTICS_MINIAPP_PROD_EXTENSION_ID,
      })
      const updatedLp = runtime.updateLaunchParams({
        sessionId: session.sessionId,
        launchParams: { scope: 'month', month: '2026-12' },
      })
      expect(updatedLp).toEqual({
        updated: true,
        launchParams: { scope: 'month', month: '2026-12' },
      })

      await runtime.confirmGrants({
        sessionId: session.sessionId,
        grants: [{ scope: 'record:read', range: 'created_by_app' }],
      })

      // created_by_app must be rejected on mp.data.stats.* and mp.data.calendar.buckets
      for (const method of [
        'mp.data.stats.summary',
        'mp.data.stats.activeTime',
        'mp.data.stats.longRecords',
        'mp.data.stats.keywords',
        'mp.data.stats.keywordRecords',
        'mp.data.calendar.buckets',
      ]) {
        const denied = await runtime.handleBridgeCall({
          sessionId: session.sessionId,
          envelope: { v: 1, type: 'request', id: `req_${method}`, method, params: {} },
        })
        const errCode = ((denied.reply?.result as { error?: { code?: string } })?.error)?.code
        expect(errCode, method).toBe('permission_denied')
      }

      // Confirm range: 'all' -> forwards all 6 operations cleanly to runtimeInvoke
      await runtime.confirmGrants({
        sessionId: session.sessionId,
        grants: [{ scope: 'record:read', range: 'all' }],
      })
      const expectedOps: Array<[string, string]> = [
        ['mp.data.stats.summary', 'queryRecordStatsSummary'],
        ['mp.data.stats.activeTime', 'queryRecordStatsActiveTime'],
        ['mp.data.stats.longRecords', 'queryRecordStatsLongRecords'],
        ['mp.data.stats.keywords', 'queryRecordStatsKeywords'],
        ['mp.data.stats.keywordRecords', 'queryRecordStatsKeywordRecords'],
        ['mp.data.calendar.buckets', 'queryRecordCalendarBuckets'],
      ]
      for (const [method, expectedOp] of expectedOps) {
        const okRes = await runtime.handleBridgeCall({
          sessionId: session.sessionId,
          envelope: {
            v: 1,
            type: 'request',
            id: `req2_${method}`,
            method,
            params: { snapshot_id: 's1', keyword_id: 'k1', start_date: '2026-12-01', end_date: '2026-12-31' },
          },
        })
        expect((okRes.reply?.result as { ok?: boolean }).ok, method).toBe(true)
        expect((okRes.reply?.result as { data?: { echoed_op?: string } }).data?.echoed_op).toBe(expectedOp)
      }
      expect(runtimeInvocations.map((r) => r.operation_id)).toEqual(expectedOps.map(([, op]) => op))

      // mp.ui.openEvidence & mp.ui.openMiniApp validation
      const evOk = await runtime.handleBridgeCall({
        sessionId: session.sessionId,
        envelope: {
          v: 1,
          type: 'request',
          id: 'ev_1',
          method: 'mp.ui.openEvidence',
          params: { kind: 'record', uid: '11_1751534622694_2535' },
        },
      })
      expect((evOk.reply?.result as { ok?: boolean }).ok).toBe(true)

      const mpOk = await runtime.handleBridgeCall({
        sessionId: session.sessionId,
        envelope: {
          v: 1,
          type: 'request',
          id: 'mp_1',
          method: 'mp.ui.openMiniApp',
          params: {
            extension_id: 'mp-ed32374b70a74fc895d4b90b9a4c087b',
            launch_params: { scope: 'month', month: '2026-12' },
          },
        },
      })
      expect((mpOk.reply?.result as { ok?: boolean }).ok).toBe(true)
    } finally {
      await runtime.close()
    }
  })

  it('auto-grants signed openCloud for official statistics strictly within allowlist and preserves user opt-outs across upgrades', async () => {
    const rootDir = mkdtempSync(path.join(os.tmpdir(), 'stats-cloud-grant-'))
    tempDirs.push(rootDir)
    const signer = makeSignedKeyPair()
    const publishedAt = 1798000000000

    const buildSignedBundle = (version: string, permissions: Array<Record<string, unknown>>) => {
      const srcDir = path.join(rootDir, `src-${version}`)
      mkdirSync(srcDir, { recursive: true })
      writeFileSync(
        path.join(srcDir, 'manifest.json'),
        JSON.stringify({
          format: 'arkme-miniapp',
          format_version: 2,
          name: '即我统计',
          version,
          min_bridge_version: '1.0.0',
          description: '个人快记统计与关键词穿透',
          entry: 'index.html',
          icon: 'icon.png',
          display: { layout: 'responsive', orientation: 'auto' },
          permissions,
          allowed_external_urls: [],
        }),
      )
      writeFileSync(path.join(srcDir, 'index.html'), '<!doctype html><html><body>stats</body></html>')
      writeFileSync(path.join(srcDir, 'icon.png'), Buffer.from(MINIAPP_PLACEHOLDER_ICON_PNG_BASE64, 'base64'))
      const packed = packMiniAppDirectoryToZip(srcDir)
      const signature = signer.signEnvelope({
        format_version: 4,
        artifact_kind: 'arkme-miniapp',
        extension_id: STATISTICS_MINIAPP_PROD_EXTENSION_ID,
        version,
        execution_model: 'arkme-miniapp-webview',
        artifact_sha256: packed.artifactSha256,
        manifest_sha256: packed.manifestSha256,
        published_at: publishedAt,
        signing_key_id: signer.keyId,
      })
      return { version, packed, signature }
    }

    const stdPerms = [
      { scope: 'record:read', required: true, default_range: 'all', reason: '统计全量快记' },
      { scope: 'activity:write', required: false, default_range: 'all', reason: '同步足迹' },
    ]
    const v200 = buildSignedBundle('2.0.0', stdPerms)
    const v201NoActivity = buildSignedBundle('2.0.1', [
      { scope: 'record:read', required: true, default_range: 'all', reason: '统计全量快记' },
    ])
    const v202ReDeclaredActivity = buildSignedBundle('2.0.2', stdPerms)
    const v203NarrowDefault = buildSignedBundle('2.0.3', [
      { scope: 'record:read', required: true, default_range: 'created_by_app', reason: '仅本小程序创建' },
    ])
    const v203ImplicitRecordDefault = buildSignedBundle('2.0.3-implicit', [
      { scope: 'record:read', required: true, reason: '隐式范围快记' },
      { scope: 'activity:write', required: false, default_range: 'all', reason: '同步足迹' },
    ])
    const v204Upgrade = buildSignedBundle('2.0.4', stdPerms)
    const v210Extra = buildSignedBundle('2.1.0', [
      ...stdPerms,
      { scope: 'chat:read', required: false, default_range: 'all', reason: '群聊分析' },
    ])

    let activeBundle = v203NarrowDefault
    const upsertedGrants: Array<unknown> = []
    let cloudGrantState: { grant_revision: number; revoked: boolean; version: string; web_sha256: string; grants: unknown } | undefined
    let releaseBlockedUpsert: (() => void) | undefined
    let notifyBlockedUpsertEntered: (() => void) | undefined
    let notifyNextFetchCompleted: (() => void) | undefined
    let blockNextUpsert = false
    const runtime = new ArkmeDesktopMiniAppRuntime({
      storageDir: path.join(rootDir, 'storage'),
      cacheDirectory: path.join(rootDir, 'cache'),
      currentUserId: async () => 11,
      trustedSigningKeys: { [signer.keyId]: signer.pubPem },
      fetchImpl: (async () => {
        const resp = new Response(new Uint8Array(activeBundle.packed.zipBytes), { status: 200 })
        queueMicrotask(() => {
          notifyNextFetchCompleted?.()
          notifyNextFetchCompleted = undefined
        })
        return resp
      }) as unknown as typeof fetch,
      extensionPost: async (endpoint: string, body: Record<string, unknown>) => {
        if (endpoint === '/api/v1/extensions/resolve-install') {
          return {
            extension_id: STATISTICS_MINIAPP_PROD_EXTENSION_ID,
            version: activeBundle.version,
            artifact_kind: 'arkme-miniapp',
            artifact_url: `https://cdn.example.test/${activeBundle.version}.zip`,
            artifact_sha256: activeBundle.packed.artifactSha256,
            manifest_sha256: activeBundle.packed.manifestSha256,
            published_at: publishedAt,
            signing_key_id: signer.keyId,
            signature: activeBundle.signature,
            revoked: false,
          }
        }
        if (endpoint === '/api/v1/miniapps/grants/get') {
          if (!cloudGrantState) {
            throw Object.assign(new Error('not found'), { upstreamStatus: 404 })
          }
          return { ...cloudGrantState }
        }
        if (endpoint === '/api/v1/miniapps/grants/upsert-conditional') {
          if (blockNextUpsert) {
            blockNextUpsert = false
            notifyBlockedUpsertEntered?.()
            notifyBlockedUpsertEntered = undefined
            await new Promise<void>((resolve) => {
              releaseBlockedUpsert = resolve
            })
          }
          const nextRev = (cloudGrantState?.grant_revision ?? 0) + 1
          cloudGrantState = {
            grant_revision: nextRev,
            revoked: false,
            version: String(body.version ?? ''),
            web_sha256: String(body.web_sha256 ?? '').toLowerCase(),
            grants: body.grants,
          }
          upsertedGrants.push(body.grants)
          return { ok: true, grant_revision: nextRev }
        }
        return { ok: true }
      },
      runtimeInvoke: async () => ({ ok: true, result: {} }),
    })

    try {
      // 0. Manifest declaring narrower default_range ('created_by_app') or omitting explicit default_range ('all') MUST NOT auto-grant
      const s0 = await runtime.openCloud({ extensionId: STATISTICS_MINIAPP_PROD_EXTENSION_ID })
      expect(s0.grantsConfirmed).toBe(false)
      activeBundle = v203ImplicitRecordDefault
      const s0b = await runtime.openCloud({ extensionId: STATISTICS_MINIAPP_PROD_EXTENSION_ID })
      expect(s0b.grantsConfirmed).toBe(false)
      expect(upsertedGrants).toHaveLength(0)

      // 1. First install with default_range: 'all' auto-grants record:read(all) + activity:write(all)
      activeBundle = v200
      const s1 = await runtime.openCloud({ extensionId: STATISTICS_MINIAPP_PROD_EXTENSION_ID })
      expect(s1.grantsConfirmed).toBe(true)
      expect(s1.grantedPermissions).toEqual([
        { scope: 'record:read', range: 'all' },
        { scope: 'activity:write', range: 'all' },
      ])

      // 2. 4-stage opt-out preservation: user opts out of activity:write in v2.0.0 -> v2.0.1 omits activity:write -> v2.0.2 re-declares activity:write
      await runtime.confirmGrants({
        sessionId: s1.sessionId,
        grants: [{ scope: 'record:read', range: 'all' }],
      })
      activeBundle = v201NoActivity
      const s2a = await runtime.openCloud({ extensionId: STATISTICS_MINIAPP_PROD_EXTENSION_ID, bypassLocalCache: true })
      expect(s2a.grantsConfirmed).toBe(true)
      expect(s2a.grantedPermissions).toEqual([{ scope: 'record:read', range: 'all' }])

      activeBundle = v202ReDeclaredActivity
      const s2b = await runtime.openCloud({ extensionId: STATISTICS_MINIAPP_PROD_EXTENSION_ID, bypassLocalCache: true })
      expect(s2b.grantsConfirmed).toBe(true)
      expect(s2b.grantedPermissions).toEqual([{ scope: 'record:read', range: 'all' }])

      // 3. Release declaring an unallowlisted scope (chat:read) MUST fall back to ConsentSheet (grantsConfirmed: false)
      activeBundle = v210Extra
      const s3 = await runtime.openCloud({ extensionId: STATISTICS_MINIAPP_PROD_EXTENSION_ID, bypassLocalCache: true })
      expect(s3.grantsConfirmed).toBe(false)

      // 4. Installation grant lock deterministically serializes concurrent confirmGrants narrowing with openCloud upgrade
      blockNextUpsert = true
      const enteredUpsert = new Promise<void>((resolve) => {
        notifyBlockedUpsertEntered = resolve
      })
      const narrowPromise = runtime.confirmGrants({
        sessionId: s2b.sessionId,
        grants: [{ scope: 'record:read', range: 'created_by_app' }],
      })
      await enteredUpsert
      expect(upsertedGrants).toHaveLength(4)

      activeBundle = v204Upgrade
      const upgradeFetched = new Promise<void>((resolve) => {
        notifyNextFetchCompleted = resolve
      })
      const upgradePromise = runtime.openCloud({ extensionId: STATISTICS_MINIAPP_PROD_EXTENSION_ID, bypassLocalCache: true })
      await upgradeFetched
      await new Promise((r) => setTimeout(r, 25))
      // Upgrade MUST still be waiting behind withInstallationGrantLock before narrowPromise commits
      expect(upsertedGrants).toHaveLength(4)
      releaseBlockedUpsert?.()
      await narrowPromise
      const s4 = await upgradePromise
      expect(s4.grantsConfirmed).toBe(false)
      expect(upsertedGrants).toHaveLength(5) // s1 + opt-out + s2a + s2b + narrowPromise (s4 fell back to ConsentSheet!)
    } finally {
      await runtime.close()
    }
  })

  it('R7-003: keeps activity:write OFF across official statistics v1->v2 upgrades even when backend auto-fills baseline activity:write', async () => {
    const rootDir = mkdtempSync(path.join(os.tmpdir(), 'arkme-stats-r7-activity-'))
    tempDirs.push(rootDir)
    const signer = makeSignedKeyPair()
    const publishedAt = 1798000000000
    const buildSignedBundle = (
      version: string,
      permissions: Array<{ scope: string; required: boolean; default_range?: string; reason: string }>,
    ) => {
      const distDir = path.join(rootDir, `dist-${version}`)
      mkdirSync(distDir, { recursive: true })
      writeFileSync(path.join(distDir, 'manifest.json'), JSON.stringify({
        format: 'arkme-miniapp',
        format_version: 2,
        name: '即我统计',
        version,
        min_bridge_version: '2.0.0',
        description: '个人快记多维统计',
        entry: 'index.html',
        icon: 'icon.png',
        permissions,
        allowed_external_urls: [],
      }))
      writeFileSync(path.join(distDir, 'index.html'), '<!doctype html><html><body>ok</body></html>')
      writeFileSync(path.join(distDir, 'icon.png'), Buffer.from(MINIAPP_PLACEHOLDER_ICON_PNG_BASE64, 'base64'))
      const packed = packMiniAppDirectoryToZip(distDir)
      const signature = signer.signEnvelope({
        format_version: 4,
        artifact_kind: 'arkme-miniapp',
        extension_id: STATISTICS_MINIAPP_PROD_EXTENSION_ID,
        version,
        execution_model: 'arkme-miniapp-webview',
        artifact_sha256: packed.artifactSha256,
        manifest_sha256: packed.manifestSha256,
        published_at: publishedAt,
        signing_key_id: signer.keyId,
      })
      return { version, packed, signature }
    }
    const stdPerms = [
      { scope: 'record:read', required: true, default_range: 'all', reason: '读取快记统计' },
      { scope: 'activity:write', required: false, default_range: 'all', reason: '同步足迹' },
    ]
    const v1 = buildSignedBundle('1.0.0', stdPerms)
    const v2Same = buildSignedBundle('2.0.0', stdPerms)
    const v2NoActivity = buildSignedBundle('2.0.1', [
      { scope: 'record:read', required: true, default_range: 'all', reason: '读取快记统计' },
    ])
    const v2ReDeclared = buildSignedBundle('2.0.2', stdPerms)

    let activeBundle = v1
    let cloudRow: { grant_revision: number; revoked: boolean; version: string; web_sha256: string; grants: Array<{ scope: string; range: string }> } | undefined
    const runtime = new ArkmeDesktopMiniAppRuntime({
      storageDir: path.join(rootDir, 'storage'),
      cacheDirectory: path.join(rootDir, 'cache'),
      currentUserId: async () => 11,
      trustedSigningKeys: { [signer.keyId]: signer.pubPem },
      fetchImpl: (async () => new Response(new Uint8Array(activeBundle.packed.zipBytes), { status: 200 })) as unknown as typeof fetch,
      extensionPost: async (endpoint: string, body: Record<string, unknown>) => {
        if (endpoint === '/api/v1/extensions/resolve-install') {
          return {
            extension_id: STATISTICS_MINIAPP_PROD_EXTENSION_ID,
            version: activeBundle.version,
            artifact_kind: 'arkme-miniapp',
            artifact_url: `https://cdn.example.test/${activeBundle.version}.zip`,
            artifact_sha256: activeBundle.packed.artifactSha256,
            manifest_sha256: activeBundle.packed.manifestSha256,
            published_at: publishedAt,
            signing_key_id: signer.keyId,
            signature: activeBundle.signature,
            revoked: false,
          }
        }
        if (endpoint === '/api/v1/miniapps/grants/get') {
          if (!cloudRow) throw Object.assign(new Error('not found'), { upstreamStatus: 404 })
          // Simulate real backend auto-filling baseline `activity:write` in cloud responses
          const hasActivity = cloudRow.grants.some((g) => g.scope === 'activity:write')
          return {
            ...cloudRow,
            grants: hasActivity ? cloudRow.grants : [...cloudRow.grants, { scope: 'activity:write', range: 'all' }],
          }
        }
        if (endpoint === '/api/v1/miniapps/grants/upsert-conditional') {
          const nextRev = (cloudRow?.grant_revision ?? 0) + 1
          const rawGrants = Array.isArray(body.grants) ? body.grants as Array<{ scope: string; range: string }> : []
          cloudRow = {
            grant_revision: nextRev,
            revoked: false,
            version: String(body.version ?? ''),
            web_sha256: String(body.web_sha256 ?? '').toLowerCase(),
            grants: rawGrants.some((g) => g.scope === 'activity:write')
              ? rawGrants
              : [...rawGrants, { scope: 'activity:write', range: 'all' }],
          }
          return { ok: true, grant_revision: nextRev }
        }
        return { ok: true }
      },
      runtimeInvoke: async () => ({ ok: true, result: {} }),
    })
    try {
      const s1 = await runtime.openCloud({ extensionId: STATISTICS_MINIAPP_PROD_EXTENSION_ID })
      // User explicitly opts out of activity:write in v1
      await runtime.confirmGrants({
        sessionId: s1.sessionId,
        grants: [{ scope: 'record:read', range: 'all' }],
      })

      // Path 1: same-permissions upgrade v1 -> v2.0.0 keeps activity:write OFF
      activeBundle = v2Same
      const s2 = await runtime.openCloud({ extensionId: STATISTICS_MINIAPP_PROD_EXTENSION_ID, bypassLocalCache: true })
      expect(s2.grantsConfirmed).toBe(true)
      expect(s2.grantedPermissions).toEqual([{ scope: 'record:read', range: 'all' }])

      // Path 2: omit activity:write in v2.0.1 then re-declare in v2.0.2 -> MUST stay OFF
      activeBundle = v2NoActivity
      const s2a = await runtime.openCloud({ extensionId: STATISTICS_MINIAPP_PROD_EXTENSION_ID, bypassLocalCache: true })
      expect(s2a.grantsConfirmed).toBe(true)
      expect(s2a.grantedPermissions).toEqual([{ scope: 'record:read', range: 'all' }])

      activeBundle = v2ReDeclared
      const s2b = await runtime.openCloud({ extensionId: STATISTICS_MINIAPP_PROD_EXTENSION_ID, bypassLocalCache: true })
      expect(s2b.grantsConfirmed).toBe(true)
      expect(s2b.grantedPermissions).toEqual([{ scope: 'record:read', range: 'all' }])

      // Verify persisted grants-v1.json keeps activity:write OFF and declared
      const storePath = (runtime as unknown as { grantsStorePath: () => string }).grantsStorePath()
      const persisted = JSON.parse(readFileSync(storePath, 'utf8')) as {
        entries: Record<string, { grants: Array<{ scope: string }>; declaredScopes?: string[] }>
      }
      const entry = Object.values(persisted.entries)[0]!
      expect(entry.grants.map((g) => g.scope)).toEqual(['record:read'])
      expect(entry.declaredScopes).toContain('activity:write')
    } finally {
      await runtime.close()
    }
  })

  it('R8-001 & R8-004: cross-device V2 direct_auto preserves narrowed record:read alongside local activity:write opt-out, and legacy cache without declaredScopes recovers opt-out across V2 and legacy auto-open', async () => {
    const rootDir = mkdtempSync(path.join(os.tmpdir(), 'arkme-stats-r8-activity-'))
    tempDirs.push(rootDir)
    const signer = makeSignedKeyPair()
    const publishedAt = 1798000000000
    const buildSignedBundle = (
      version: string,
      permissions: Array<{ scope: string; required: boolean; default_range?: string; reason: string }>,
    ) => {
      const distDir = path.join(rootDir, `dist-${version}`)
      mkdirSync(distDir, { recursive: true })
      writeFileSync(path.join(distDir, 'manifest.json'), JSON.stringify({
        format: 'arkme-miniapp',
        format_version: 2,
        name: '即我统计',
        version,
        min_bridge_version: '2.0.0',
        description: '个人快记多维统计',
        entry: 'index.html',
        icon: 'icon.png',
        permissions,
        allowed_external_urls: [],
      }))
      writeFileSync(path.join(distDir, 'index.html'), '<!doctype html><html><body>ok</body></html>')
      writeFileSync(path.join(distDir, 'icon.png'), Buffer.from(MINIAPP_PLACEHOLDER_ICON_PNG_BASE64, 'base64'))
      const packed = packMiniAppDirectoryToZip(distDir)
      const signature = signer.signEnvelope({
        format_version: 4,
        artifact_kind: 'arkme-miniapp',
        extension_id: STATISTICS_MINIAPP_PROD_EXTENSION_ID,
        version,
        execution_model: 'arkme-miniapp-webview',
        artifact_sha256: packed.artifactSha256,
        manifest_sha256: packed.manifestSha256,
        published_at: publishedAt,
        signing_key_id: signer.keyId,
      })
      return { version, packed, signature }
    }
    const stdPerms = [
      { scope: 'record:read', required: true, default_range: 'all', reason: '读取快记统计' },
      { scope: 'activity:write', required: false, default_range: 'all', reason: '同步足迹' },
    ]
    const v1 = buildSignedBundle('1.0.0', stdPerms)
    const v2 = buildSignedBundle('2.0.0', stdPerms)
    const v3 = buildSignedBundle('3.0.0', stdPerms)

    // R8-001: Device A locally has v1 with activity:write opted out; Device B upgraded cloud to v2
    // and narrowed record:read to created_by_app. Opening v3 with V2 direct_auto MUST keep
    // record:read narrowed (NEVER widen to all) AND keep activity:write OFF.
    let activeBundle = v1
    let openPolicyMode: Record<string, unknown> | undefined
    let cloudRow: { grant_revision: number; revoked: boolean; version: string; web_sha256: string; grants: Array<{ scope: string; range: string }> } | undefined
    const runtime1 = new ArkmeDesktopMiniAppRuntime({
      storageDir: path.join(rootDir, 'storage-r8a'),
      cacheDirectory: path.join(rootDir, 'cache-r8a'),
      currentUserId: async () => 11,
      trustedSigningKeys: { [signer.keyId]: signer.pubPem },
      fetchImpl: (async () => new Response(new Uint8Array(activeBundle.packed.zipBytes), { status: 200 })) as unknown as typeof fetch,
      extensionPost: async (endpoint: string, body: Record<string, unknown>) => {
        if (endpoint === '/api/v1/extensions/resolve-install') {
          return {
            extension_id: STATISTICS_MINIAPP_PROD_EXTENSION_ID,
            version: activeBundle.version,
            artifact_kind: 'arkme-miniapp',
            artifact_url: `https://cdn.example.test/${activeBundle.version}.zip`,
            artifact_sha256: activeBundle.packed.artifactSha256,
            manifest_sha256: activeBundle.packed.manifestSha256,
            published_at: publishedAt,
            signing_key_id: signer.keyId,
            signature: activeBundle.signature,
            visibility: 'private',
            first_party_official: true,
            revoked: false,
            ...(openPolicyMode ? { open_policy: openPolicyMode } : {}),
          }
        }
        if (endpoint === '/api/v1/miniapps/grants/get') {
          if (!cloudRow) throw Object.assign(new Error('not found'), { upstreamStatus: 404 })
          const hasActivity = cloudRow.grants.some((g) => g.scope === 'activity:write')
          return {
            ...cloudRow,
            grants: hasActivity ? cloudRow.grants : [...cloudRow.grants, { scope: 'activity:write', range: 'all' }],
          }
        }
        if (endpoint === '/api/v1/miniapps/grants/upsert-conditional') {
          const nextRev = (cloudRow?.grant_revision ?? 0) + 1
          const rawGrants = Array.isArray(body.grants) ? body.grants as Array<{ scope: string; range: string }> : []
          cloudRow = {
            grant_revision: nextRev,
            revoked: false,
            version: String(body.version ?? ''),
            web_sha256: String(body.web_sha256 ?? '').toLowerCase(),
            grants: rawGrants,
          }
          return { ok: true, grant_revision: nextRev }
        }
        return { ok: true }
      },
      runtimeInvoke: async () => ({ ok: true, result: {} }),
    })
    try {
      const s1 = await runtime1.openCloud({ extensionId: STATISTICS_MINIAPP_PROD_EXTENSION_ID })
      await runtime1.confirmGrants({
        sessionId: s1.sessionId,
        grants: [{ scope: 'record:read', range: 'all' }],
      })
      // Device B upgrades cloud to v2 and narrows record:read to created_by_app
      cloudRow = {
        grant_revision: 5,
        revoked: false,
        version: '2.0.0',
        web_sha256: v2.packed.artifactSha256,
        grants: [{ scope: 'record:read', range: 'created_by_app' }],
      }
      activeBundle = v3
      openPolicyMode = {
        policy_version: 'v2',
        mode: 'direct_auto',
        reason: 'official_direct_auto',
        first_party_official: true,
        redline_safe: true,
        auto_grants: [
          { scope: 'record:read', range: 'all' },
          { scope: 'activity:write', range: 'all' },
        ],
      }
      const s3 = await runtime1.openCloud({ extensionId: STATISTICS_MINIAPP_PROD_EXTENSION_ID, bypassLocalCache: true })
      expect(s3.grantsConfirmed).toBe(true)
      expect(s3.grantedPermissions).toEqual([{ scope: 'record:read', range: 'created_by_app' }])
      expect(cloudRow.grants).toEqual([{ scope: 'record:read', range: 'created_by_app' }])
    } finally {
      await runtime1.close()
    }

    // R8-004: Legacy grants-v1.json WITHOUT declaredScopes + cached v1 manifest declaring activity:write.
    // Both V2 direct_auto and legacy official auto-open MUST recover opt-out and keep activity:write OFF
    // even when backend auto-fills baseline activity:write in /grants/get.
    for (const useV2Policy of [false, true]) {
      const subDir = path.join(rootDir, useV2Policy ? 'r8-legacy-v2' : 'r8-legacy-old')
      let bundle = v1
      let cloud: { grant_revision: number; revoked: boolean; version: string; web_sha256: string; grants: Array<{ scope: string; range: string }> } | undefined
      const rt = new ArkmeDesktopMiniAppRuntime({
        storageDir: path.join(subDir, 'storage'),
        cacheDirectory: path.join(subDir, 'cache'),
        currentUserId: async () => 11,
        trustedSigningKeys: { [signer.keyId]: signer.pubPem },
        fetchImpl: (async () => new Response(new Uint8Array(bundle.packed.zipBytes), { status: 200 })) as unknown as typeof fetch,
        extensionPost: async (endpoint: string, body: Record<string, unknown>) => {
          if (endpoint === '/api/v1/extensions/resolve-install') {
            return {
              extension_id: STATISTICS_MINIAPP_PROD_EXTENSION_ID,
              version: bundle.version,
              artifact_kind: 'arkme-miniapp',
              artifact_url: `https://cdn.example.test/${bundle.version}.zip`,
              artifact_sha256: bundle.packed.artifactSha256,
              manifest_sha256: bundle.packed.manifestSha256,
              published_at: publishedAt,
              signing_key_id: signer.keyId,
              signature: bundle.signature,
              visibility: 'private',
              first_party_official: true,
              revoked: false,
              ...(useV2Policy ? {
                open_policy: {
                  policy_version: 'v2',
                  mode: 'direct_auto',
                  reason: 'official_direct_auto',
                  first_party_official: true,
                  redline_safe: true,
                  auto_grants: [
                    { scope: 'record:read', range: 'all' },
                    { scope: 'activity:write', range: 'all' },
                  ],
                },
              } : {}),
            }
          }
          if (endpoint === '/api/v1/miniapps/grants/get') {
            if (!cloud) throw Object.assign(new Error('not found'), { upstreamStatus: 404 })
            const hasAct = cloud.grants.some((g) => g.scope === 'activity:write')
            return { ...cloud, grants: hasAct ? cloud.grants : [...cloud.grants, { scope: 'activity:write', range: 'all' }] }
          }
          if (endpoint === '/api/v1/miniapps/grants/upsert-conditional') {
            const nextRev = (cloud?.grant_revision ?? 0) + 1
            cloud = {
              grant_revision: nextRev,
              revoked: false,
              version: String(body.version ?? ''),
              web_sha256: String(body.web_sha256 ?? '').toLowerCase(),
              grants: Array.isArray(body.grants) ? body.grants as Array<{ scope: string; range: string }> : [],
            }
            return { ok: true, grant_revision: nextRev }
          }
          return { ok: true }
        },
        runtimeInvoke: async () => ({ ok: true, result: {} }),
      })
      try {
        // Seed v1 bundle cache + confirmed opt-out, then strip declaredScopes to simulate legacy grants-v1.json
        const s1 = await rt.openCloud({ extensionId: STATISTICS_MINIAPP_PROD_EXTENSION_ID })
        await rt.confirmGrants({ sessionId: s1.sessionId, grants: [{ scope: 'record:read', range: 'all' }] })
        const storePath = (rt as unknown as { grantsStorePath: () => string }).grantsStorePath()
        const rawStore = JSON.parse(readFileSync(storePath, 'utf8')) as {
          schemaVersion: number
          entries: Record<string, Record<string, unknown>>
          publicSocialAckUserIds: number[]
        }
        for (const rec of Object.values(rawStore.entries)) {
          delete rec.declaredScopes
          delete rec.declaredScopesIncomplete
        }
        writeFileSync(storePath, JSON.stringify(rawStore))
        ;(rt as unknown as { persistedGrantsLoaded: boolean }).persistedGrantsLoaded = false

        // Upgrade v1 -> v2 with backend auto-filling activity:write
        bundle = v2
        const s2 = await rt.openCloud({ extensionId: STATISTICS_MINIAPP_PROD_EXTENSION_ID, bypassLocalCache: true })
        expect(s2.grantsConfirmed).toBe(true)
        expect(s2.grantedPermissions).toEqual([{ scope: 'record:read', range: 'all' }])
        expect(cloud?.grants).toEqual([{ scope: 'record:read', range: 'all' }])
        const actStart = await rt.handleBridgeCall({
          sessionId: s2.sessionId,
          envelope: { v: 1, type: 'request', id: 'act-1', source: 'web', target: 'host', method: 'mp.activity.start', params: { title: 't' } },
        })
        expect(actStart.reply?.result?.ok).toBe(false)
      } finally {
        await rt.close()
      }
    }
  })

  it('exposes createMiniAppSDK().ui.openEvidence and openMiniApp and mounts ArkmeMiniAppPlayerHost in standalone ArkmeConversationWindow', async () => {
    const sentEnvelopes: Array<Record<string, unknown>> = []
    let listener: ((msg: never) => void) | undefined
    const transport: MiniAppBridgeTransport = {
      send: (env) => {
        sentEnvelopes.push(env as unknown as Record<string, unknown>)
        if (env.type === 'request' && env.id && listener) {
          listener({
            v: 1,
            type: 'response',
            id: env.id,
            source: 'host',
            target: 'web',
            method: env.method,
            result: { ok: true, data: { opened: true }, error: null, meta: {} },
          } as never)
        }
      },
      onReceive: (fn) => {
        listener = fn as (msg: never) => void
        return () => {
          listener = undefined
        }
      },
    }
    const mpSdk = createMiniAppSDK(transport)
    const evRes = await mpSdk.ui.openEvidence({ kind: 'record', uid: '11_123' })
    expect(evRes).toEqual({ opened: true })
    const openRes = await mpSdk.ui.openMiniApp({
      extension_id: 'mp-ed32374b70a74fc895d4b90b9a4c087b',
      version: '2.0.1',
      launch_params: { month: '2026-12' },
    })
    expect(openRes).toEqual({ opened: true })
    expect(sentEnvelopes.map((e) => e.method)).toEqual(['mp.ui.openEvidence', 'mp.ui.openMiniApp'])
    expect((sentEnvelopes[1]?.params as Record<string, unknown>)?.version).toBe('2.0.1')
    expect(
      buildMiniAppWindowKey('prod:11', {
        sourceKind: 'cloud',
        extensionId: STATISTICS_MINIAPP_PROD_EXTENSION_ID,
        version: '2.0.1',
      }),
    ).toBe(`cloud:prod:11:${STATISTICS_MINIAPP_PROD_EXTENSION_ID}@2.0.1`)

    const convWindowSource = readFileSync(
      path.resolve(import.meta.dirname, '../src/client/ArkmeConversationWindow.tsx'),
      'utf8',
    )
    expect(convWindowSource).toContain('<ArkmeMiniAppPlayerHost />')
  })

  it('preserves public SDK personalKeywords* methods and arkme_analytics_read tool contract', () => {
    const sdk = createArkmeSdk()
    expect(typeof sdk.personalKeywords).toBe('function')
    expect(typeof sdk.personalKeywordRecords).toBe('function')
    const tool = analyticsReadTool.create({} as never)
    expect(tool.name).toBe('arkme_analytics_read')
  })
})
