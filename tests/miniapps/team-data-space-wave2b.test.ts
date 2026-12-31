// @vitest-environment jsdom
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import vm from 'node:vm'
import { act, createElement } from 'react'
import { createRoot } from 'react-dom/client'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { ArkmePluginError } from '../../src/arkme-service.js'
import { ArkmeCloudMarketClient } from '../../src/extensions/cloud-market-client.js'
import { ExtensionPublishClient } from '../../src/extensions/publish-client.js'
import { createTeamDataSpaceHostOwner } from '../../src/extensions/team-data-spaces.js'
import type { ArkmeTeamDataSpaceBindingWire, ArkmeTeamDataSpaceWire } from '../../src/extensions/types.js'
import { extensionsMiniAppsRemoteHostRoutes } from '../../src/host-routes/extensions-miniapps-remote.js'
import type { HostRouteContext } from '../../src/host-routes/types.js'
import {
  ArkmeDesktopMiniAppRuntime,
  buildDesktopBridgeScript,
} from '../../src/miniapps/desktop-runtime.js'
import { mapTeamCollectionError } from '../../src/miniapps/desktop-runtime/bridge-storage.js'
import { verifyMiniAppSDKTypesUpToDate } from '../../src/miniapps/openapi-sync.js'
import { buildServerContractManifest } from '../../src/miniapps/publisher.js'
import { createMiniAppSDK } from '../../src/miniapps/sdk-runtime.js'
import { DESKTOP_MINIAPP_BRIDGE_VERSION, type MiniAppManifestV0 } from '../../src/miniapps/types.js'
import { extractMiniAppScopesFromCode, validateMiniAppManifest, verifyMiniAppDirectory } from '../../src/miniapps/validator.js'
import { ArkmeSdk } from '../../src/sdk/index.js'
import { ARKME_SDK_METHOD_CAPABILITY_REQUIREMENTS, ARKME_SDK_PUBLIC_METHODS } from '../../src/sdk/public-methods.js'
import { registerArkmeMiniAppTools } from '../../src/tools/miniapps/index.js'
import * as clientApi from '../../src/client/api.js'
import { TeamDataSpaceModal } from '../../src/client/team-phase1/TeamDataSpaceModal.js'

const tempDirs: string[] = []
function makeTempDir(prefix: string): string {
  const dir = mkdtempSync(path.join(os.tmpdir(), prefix))
  tempDirs.push(dir)
  return dir
}

afterEach(() => {
  while (tempDirs.length > 0) {
    rmSync(tempDirs.pop()!, { recursive: true, force: true })
  }
  vi.restoreAllMocks()
})

const SAMPLE_SRC_EXT = 'mp-11111111111111111111111111111111'
const SAMPLE_DST_EXT = 'mp-22222222222222222222222222222222'
const SAMPLE_SPACE_ID = 'tds_aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa'
const SAMPLE_BINDING_ID = 'tdsb_bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb'

const SAMPLE_SPACE_WIRE: ArkmeTeamDataSpaceWire = {
  space_id: SAMPLE_SPACE_ID,
  team_id: 901,
  team_epoch: 3,
  slug: 'attendance-core',
  display_name: '考勤核心数据',
  description: '团队统一考勤数据源',
  backing_namespace_key: 'secret_ns_key_never_expose',
  source_extension_id: SAMPLE_SRC_EXT,
  adopted_from_version: '1.2.0',
  schema_version: 2,
  policy_revision: 4,
  status: 'active',
  collection_names: ['checkin_rules', 'staff_roster'],
  stats: { stored_schema_version: 2, committed_seq: 42, doc_count: 18, total_bytes: 4096 },
  created_by_user_id: 777,
  created_at: 1700000000000,
  updated_at: 1700000005000,
}

const SAMPLE_BINDING_WIRE: ArkmeTeamDataSpaceBindingWire = {
  binding_id: SAMPLE_BINDING_ID,
  team_id: 901,
  team_epoch: 3,
  space_id: SAMPLE_SPACE_ID,
  extension_id: SAMPLE_DST_EXT,
  mount_key: 'attendance_src',
  collection_grants: { checkin_rules: { read: true } },
  approved_version: '1.0.0',
  approved_manifest_sha256: 'abc123',
  binding_revision: 2,
  status: 'active',
  granted_by_user_id: 777,
  created_at: 1700000010000,
  updated_at: 1700000010000,
}

function makeValidManifest(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    format: 'arkme-miniapp',
    format_version: 2,
    name: '共享挂载报表',
    version: '1.0.0',
    min_bridge_version: '2.15.0',
    description: '只读消费团队共享数据空间',
    entry: 'index.html',
    icon: 'icon.png',
    permissions: [
      { scope: 'storage:team', required: true, default_range: 'selected_teams', reason: '只读挂载团队数据空间' },
    ],
    team_data_mounts: [
      {
        mount_key: 'attendance_src',
        label: '考勤数据',
        suggested_slug: 'attendance-core',
        collections: [
          { name: 'checkin_rules', access: 'read' },
          { name: 'staff_roster', access: 'read' },
        ],
      },
    ],
    allowed_external_urls: [],
    ...overrides,
  }
}

function createMinimalBundle(dir: string, manifest: Record<string, unknown>, appJs = 'console.log("ok")') {
  writeFileSync(path.join(dir, 'manifest.json'), JSON.stringify(manifest, null, 2))
  writeFileSync(path.join(dir, 'index.html'), '<!doctype html><html><head></head><body><script src="./app.js"></script></body></html>')
  writeFileSync(path.join(dir, 'app.js'), appJs)
  // Minimal valid 1x1 PNG
  const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==', 'base64')
  writeFileSync(path.join(dir, 'icon.png'), png)
}

function createSandboxMp(script: string, handler: (method: string, params: Record<string, unknown>) => unknown) {
  const calls: Array<{ method: string; params: Record<string, unknown> }> = []
  const sandboxWindow: Record<string, unknown> = {
    addEventListener: () => {},
    removeEventListener: () => {},
    dispatchEvent: () => true,
    parent: {
      postMessage: (raw: Record<string, unknown>) => {
        if (!raw || raw.__arkme_miniapp_bridge_req__ !== true) return
        const msg = raw.envelope as Record<string, unknown>
        if (!msg || msg.type !== 'request') return
        const method = String(msg.method ?? '')
        const params = (msg.params ?? {}) as Record<string, unknown>
        calls.push({ method, params })
        const data = handler(method, params)
        queueMicrotask(() => {
          const receiver = sandboxWindow.__ARKME_BRIDGE_RECEIVE__ as (env: Record<string, unknown>) => void
          receiver({
            v: 1,
            type: 'response',
            id: msg.id,
            source: 'host',
            target: 'web',
            method,
            result: { ok: true, data, error: null, meta: {} },
          })
        })
      },
    },
  }
  sandboxWindow.window = sandboxWindow
  sandboxWindow.self = sandboxWindow
  const ctx = vm.createContext({
    window: sandboxWindow,
    self: sandboxWindow,
    document: {
      documentElement: { style: { setProperty: () => {} }, dataset: {} },
      addEventListener: () => {},
      createElement: () => ({ style: {}, setAttribute: () => {}, appendChild: () => {} }),
      head: { appendChild: () => {} },
    },
    navigator: { userAgent: 'vitest' },
    location: { href: 'http://127.0.0.1/' },
    CustomEvent: class { constructor(public type: string, public detail?: unknown) {} },
    console,
    setTimeout,
    clearTimeout,
    Promise,
    URL,
  })
  vm.runInContext(script, ctx)
  return {
    calls,
    mp: sandboxWindow.mp as {
      teamCollection: {
        listMounts(p: { team_id: number }): Promise<unknown>
        resync(p: Record<string, unknown>): Promise<Record<string, unknown>>
      }
    },
  }
}

describe('Team Data Space Wave 2B', () => {
  it('advertises bridge 2.15.0 everywhere and keeps sdk-types.generated.d.ts in sync', async () => {
    expect(DESKTOP_MINIAPP_BRIDGE_VERSION).toBe('2.15.0')
    expect(verifyMiniAppSDKTypesUpToDate().ok).toBe(true)

    const resolveCalls: Array<Record<string, unknown>> = []
    const client = new ExtensionPublishClient(async <T>(p: string, body: Record<string, unknown>) => {
      resolveCalls.push({ path: p, body })
      return {} as T
    })
    await client.resolveInstall(SAMPLE_SRC_EXT, undefined, undefined, { teamId: 901 })
    expect(resolveCalls[0]).toEqual({
      path: '/api/v1/extensions/resolve-install',
      body: {
        extension_id: SAMPLE_SRC_EXT,
        client_bridge_version: '2.15.0',
        team_id: 901,
      },
    })
  })

  it('validates team_data_mounts, detects listMounts scope & bridge floor, and forwards team_data_mounts in publisher', () => {
    const valid = validateMiniAppManifest(makeValidManifest())
    expect(valid.errors).toEqual([])
    expect(buildServerContractManifest(makeValidManifest() as unknown as MiniAppManifestV0).team_data_mounts).toEqual(
      makeValidManifest().team_data_mounts,
    )

    // >8 slots fails (matches PROD jotmo-extension-publish MiniAppTeamDataMaxMounts=8)
    const tooMany = validateMiniAppManifest(makeValidManifest({
      team_data_mounts: Array.from({ length: 9 }, (_, i) => ({
        mount_key: `slot_${i}`,
        label: `槽位 ${i}`,
        collections: [{ name: 'c1', access: 'read' }],
      })),
    }))
    expect(tooMany.errors.some(e => e.code === 'manifest_team_data_mounts_invalid')).toBe(true)

    // 64-char label passes (matches PROD miniapp_validator.go:1996); 65-char fails
    expect(validateMiniAppManifest(makeValidManifest({
      team_data_mounts: [{ mount_key: 'ok_slot', label: 'x'.repeat(64), collections: [{ name: 'c1', access: 'read' }] }],
    })).errors).toEqual([])

    // reserved 'default', duplicate mount_key, label > 64, bad suggested_slug, attendance_devices, non-read access
    for (const badMount of [
      [{ mount_key: 'default', label: 'A', collections: [{ name: 'c1', access: 'read' }] }],
      [
        { mount_key: 'dup_slot', label: 'A', collections: [{ name: 'c1', access: 'read' }] },
        { mount_key: 'dup_slot', label: 'B', collections: [{ name: 'c2', access: 'read' }] },
      ],
      [{ mount_key: 'ok_slot', label: 'x'.repeat(65), collections: [{ name: 'c1', access: 'read' }] }],
      [{ mount_key: 'ok_slot', label: 'A', suggested_slug: 'BAD SLUG', collections: [{ name: 'c1', access: 'read' }] }],
      [{ mount_key: 'ok_slot', label: 'A', collections: [{ name: 'attendance_devices', access: 'read' }] }],
      [{ mount_key: 'ok_slot', label: 'A', collections: [{ name: 'c1', access: 'BAD ACCESS' }] }],
    ]) {
      expect(validateMiniAppManifest(makeValidManifest({ team_data_mounts: badMount })).errors.length).toBeGreaterThan(0)
    }

    // Missing storage:team, low bridge version, room/conversation conflict, strict_isolated
    expect(validateMiniAppManifest(makeValidManifest({ permissions: [] })).errors.some(e => e.code === 'manifest_team_data_mount_permission_missing')).toBe(true)
    expect(validateMiniAppManifest(makeValidManifest({ min_bridge_version: '2.14.0' })).errors.some(e => e.code === 'manifest_team_data_mount_min_bridge_too_low')).toBe(true)
    expect(validateMiniAppManifest(makeValidManifest({
      permissions: [
        { scope: 'storage:team', required: true, default_range: 'selected_teams', reason: 'r' },
        { scope: 'conversation:state', required: true, default_range: 'conversation', reason: 'r' },
      ],
    })).errors.some(e => e.code === 'manifest_team_data_mount_scope_conflict')).toBe(true)
    expect(validateMiniAppManifest(makeValidManifest({ privacy_tier: 'strict_isolated' })).errors.some(e => e.code === 'manifest_strict_isolated_decl_forbidden')).toBe(true)

    // Code detection (dot & bracket notation) + directory bridge floor
    expect(extractMiniAppScopesFromCode('window.mp.teamCollection.listMounts({ team_id: 1 })')).toContain('storage:team')
    expect(extractMiniAppScopesFromCode("window.mp['teamCollection']['listMounts']({ team_id: 1 })")).toContain('storage:team')
    expect(extractMiniAppScopesFromCode("window.mp.teamCollection['listMounts']({ team_id: 1 })")).toContain('storage:team')
    expect(extractMiniAppScopesFromCode("window.mp['location']['attest']({})")).toContain('location:attest')
    const bundleDir = makeTempDir('tds-w2b-bundle-')
    createMinimalBundle(bundleDir, {
      ...makeValidManifest({ min_bridge_version: '2.14.0' }),
      team_data_mounts: undefined,
    }, "window.mp['teamCollection']['listMounts']({ team_id: 1 });")
    const report = verifyMiniAppDirectory(bundleDir)
    expect(report.errors.some(e => e.code === 'manifest_team_data_mount_min_bridge_too_low')).toBe(true)
  })

  it('handles listMounts allowlist, local fallback, mount/acl_version forwarding, and team_data_space_* errors', async () => {
    for (const code of [
      'team_data_space_schema_locked',
      'team_data_space_schema_incompatible',
      'team_data_space_conflict',
      'team_data_space_not_found',
      'team_data_space_adopt_disabled',
      'team_data_space_binding_not_found',
      'team_data_space_binding_conflict',
      'team_data_space_mount_read_only',
      'team_data_space_mount_not_bound',
      'team_data_space_mount_reapproval_required',
      'team_data_space_mount_collection_denied',
      'team_data_space_store_unavailable',
    ]) {
      expect(mapTeamCollectionError({ code, message: 'err' }).code).toBe(code)
    }

    const distDir = makeTempDir('tds-runtime-local-')
    createMinimalBundle(distDir, makeValidManifest())
    const extCalls: Array<{ path: string; body: Record<string, unknown>; headers?: Record<string, string> }> = []
    const runtime = new ArkmeDesktopMiniAppRuntime({
      webPort: 4173,
      environment: 'test',
      stateDirectory: makeTempDir('tds-runtime-state-'),
      currentUserId: async () => 1,
      extensionPost: async <T>(p: string, body: Record<string, unknown>, _sig?: AbortSignal, opts?: { headers?: Record<string, string> }) => {
        extCalls.push({ path: p, body, ...(opts?.headers ? { headers: opts.headers } : {}) })
        if (p === '/api/v1/miniapps/team-collection/mounts') {
          return { team_id: 101, mounts: [{ mount_key: 'attendance_src', label: '考勤', status: 'bound', space_id: SAMPLE_SPACE_ID, granted_collections: ['checkin_rules'] }] } as T
        }
        return { team_id: 101, stored_schema_version: 1, latest_seq: 5, scanned_seq: 5, items: [], has_more: false, full_resync_required: false } as T
      },
    })
    try {
      const localSession = await runtime.openLocal({ distDir })
      await runtime.confirmGrants({
        sessionId: localSession.sessionId,
        grants: [{ scope: 'storage:team', range: 'selected_teams', allowed_team_ids: [101] }],
      })
      const localMounts = await runtime.handleBridgeCall({
        sessionId: localSession.sessionId,
        envelope: { v: 1, type: 'request', id: 'lm1', source: 'web', target: 'host', method: 'mp.teamCollection.listMounts', params: { team_id: 101 } },
      })
      expect(localMounts.reply?.result?.ok).toBe(true)
      expect(localMounts.reply?.result?.data).toEqual({ team_id: 101, mounts: [] })

      const deniedLocal = await runtime.handleBridgeCall({
        sessionId: localSession.sessionId,
        envelope: { v: 1, type: 'request', id: 'lm2', source: 'web', target: 'host', method: 'mp.teamCollection.listMounts', params: { team_id: 202 } },
      })
      expect(deniedLocal.reply?.result?.ok).toBe(false)
      expect(deniedLocal.reply?.result?.error?.code).toBe('permission_denied')

      const caps = await runtime.handleBridgeCall({
        sessionId: localSession.sessionId,
        envelope: { v: 1, type: 'request', id: 'caps', source: 'web', target: 'host', method: '__bridge.capabilities.get', params: {} },
      })
      const capData = caps.reply?.result?.data as { bridgeVersion: string; capabilities: Array<{ method: string }> }
      expect(capData.bridgeVersion).toBe('2.15.0')
      expect(capData.capabilities.some(c => c.method === 'mp.teamCollection.listMounts')).toBe(true)

      // Direct handleTeamCollectionMethod test for cloud allowlist & key stripping
      const { handleTeamCollectionMethod } = await import('../../src/miniapps/desktop-runtime/bridge-storage.js')
      const trustedSha = 'deadbeef'.repeat(8)
      const cloudSession = {
        sessionId: 's_cloud',
        installationId: 'inst_1',
        extensionId: SAMPLE_DST_EXT,
        version: '2.0.0',
        webSha256: trustedSha.toUpperCase(),
        storageSchemaVersion: 2,
        rootDir: distDir,
      } as never
      const storageHost = {
        options: {
          extensionPost: async <T>(p: string, body: Record<string, unknown>, _sig?: AbortSignal, opts?: { headers?: Record<string, string> }) => {
            extCalls.push({ path: p, body, ...(opts?.headers ? { headers: opts.headers } : {}) })
            return { team_id: 101, mounts: [] } as T
          },
        },
        sessions: new Map(),
        localTeamCollections: new Map(),
      }
      await handleTeamCollectionMethod(storageHost, cloudSession, 'mp.teamCollection.listMounts', 101, {
        team_id: 101,
        smuggled_key: 'bad',
        max_age_rating: '17+',
        client_version: '9.9.9',
        client_web_sha256: 'spoofed',
      })
      const mountsReq = extCalls.find(c => c.path === '/api/v1/miniapps/team-collection/mounts')!
      expect(mountsReq.headers).toEqual({
        'X-Arkme-MiniApp-Bridge': '1',
        'X-Arkme-MiniApp-Version': '2.0.0',
        'X-Arkme-MiniApp-Web-SHA256': trustedSha,
      })
      expect(mountsReq.body).toEqual({
        installation_id: 'inst_1',
        extension_id: SAMPLE_DST_EXT,
        team_id: 101,
      })

      for (const op of ['query', 'sync', 'upsert', 'delete'] as const) {
        await handleTeamCollectionMethod(storageHost, cloudSession, `mp.teamCollection.${op}`, 101, {
          team_id: 101,
          mount: 'attendance_src',
          acl_version: 'acl_v1',
          collection: 'checkin_rules',
          since_seq: 0,
          OWNER_KEY: 'evil',
          CLIENT_VERSION: '0.0.1',
          Client_Web_Sha256: '0'.repeat(64),
        })
        const req = extCalls.find(c => c.path === `/api/v1/miniapps/team-collection/${op}`)!
        expect(req.headers).toEqual({
          'X-Arkme-MiniApp-Bridge': '1',
          'X-Arkme-MiniApp-Version': '2.0.0',
          'X-Arkme-MiniApp-Web-SHA256': trustedSha,
        })
        expect(req.body.mount).toBe('attendance_src')
        expect(req.body.OWNER_KEY).toBeUndefined()
        expect(req.body.CLIENT_VERSION).toBeUndefined()
        expect(req.body.Client_Web_Sha256).toBeUndefined()
        expect(req.body.client_version).toBeUndefined()
        expect(req.body.client_web_sha256).toBeUndefined()
        expect(req.body.installation_id).toBe('inst_1')
      }
    } finally {
      runtime.close()
    }
  })

  it('supports scanned_seq anti-stall and full_resync_required ACL refresh in both bridge-script and sdk-runtime resync()', async () => {
    const script = buildDesktopBridgeScript({
      sessionId: 'sess_tds',
      extensionId: SAMPLE_DST_EXT,
      version: '1.0.0',
      name: 'TDS',
      grantedPermissions: ['storage:team'],
      grants: [{ scope: 'storage:team', range: 'selected_teams', allowed_team_ids: [101] }],
    })
    let syncStep = 0
    let queryStep = 0
    const { mp, calls } = createSandboxMp(script, (method, params) => {
      if (method === 'mp.teamCollection.sync') {
        syncStep += 1
        if (syncStep === 1) return { team_id: 101, latest_seq: 10, scanned_seq: 0, acl_version: 'acl_1', stored_schema_version: 2, items: [], has_more: false }
        if (syncStep === 2) return { team_id: 101, latest_seq: 20, scanned_seq: 15, acl_version: 'acl_1', items: [], has_more: true }
        if (syncStep === 3) {
          expect(params.since_seq).toBe(15)
          expect(params.mount).toBe('attendance_src')
          expect(params.acl_version).toBe('acl_1')
          return { team_id: 101, latest_seq: 20, scanned_seq: 20, acl_version: 'acl_2', full_resync_required: true, items: [], has_more: false }
        }
        expect(params.acl_version).toBe('acl_2')
        return {
          team_id: 101,
          latest_seq: 21,
          scanned_seq: 21,
          acl_version: 'acl_2',
          items: [{ collection: 'checkin_rules', doc_id: 'd2', seq: 21, version: 1, deleted: false }],
          has_more: false,
        }
      }
      if (method === 'mp.teamCollection.query') {
        queryStep += 1
        expect(params.mount).toBe('attendance_src')
        return {
          team_id: 101,
          latest_seq: 10,
          items: queryStep === 1 ? [{ collection: 'checkin_rules', doc_id: 'stale', seq: 1, version: 1, deleted: false }] : [],
          has_more: false,
        }
      }
      return { team_id: 101, mounts: [] }
    })

    const out = await mp.teamCollection.resync({
      team_id: 101,
      mount: 'attendance_src',
      collection: 'checkin_rules',
    })
    expect(out.items).toEqual([{ collection: 'checkin_rules', doc_id: 'd2', seq: 21, version: 1, deleted: false }])
    expect(out.acl_version).toBe('acl_2')
    expect(out.scanned_seq).toBe(21)
    expect(out.stored_schema_version).toBe(2)
    expect(calls.some(c => c.method === 'mp.teamCollection.query' && c.params.mount === 'attendance_src')).toBe(true)

    // sdk-runtime resync parity
    let sdkSyncStep = 0
    let sdkListener: ((msg: Record<string, unknown>) => void) | undefined
    const sdk = createMiniAppSDK({
      send: (env) => {
        if (env.type !== 'request') return
        const method = env.method ?? ''
        const p = env.params ?? {}
        let data: unknown = { team_id: 101, mounts: [] }
        if (method === 'mp.teamCollection.sync') {
          sdkSyncStep += 1
          if (sdkSyncStep === 1) data = { team_id: 101, latest_seq: 5, acl_version: 'v1', stored_schema_version: 3, items: [], has_more: false }
          else if (sdkSyncStep === 2) data = { team_id: 101, latest_seq: 10, scanned_seq: 8, acl_version: 'v1', items: [], has_more: true }
          else data = { team_id: 101, latest_seq: 10, scanned_seq: 10, acl_version: 'v1', items: [{ collection: 'c', doc_id: 'x', seq: 10, version: 1, deleted: false }], has_more: false }
        } else if (method === 'mp.teamCollection.query') {
          data = { team_id: 101, latest_seq: 5, items: [], has_more: false }
        }
        queueMicrotask(() => {
          sdkListener?.({
            v: 1,
            type: 'response',
            id: env.id,
            source: 'host',
            target: 'web',
            method,
            result: { ok: true, data, error: null, meta: {} },
          })
        })
      },
      onReceive: (l) => {
        sdkListener = l
        return () => { sdkListener = undefined }
      },
    })
    const sdkResync = await sdk.teamCollection!.resync({ team_id: 101, mount: 'attendance_src', collection: 'c' })
    expect(sdkResync.scanned_seq).toBe(10)
    expect(sdkResync.acl_version).toBe('v1')
    expect(sdkResync.stored_schema_version).toBe(3)
    expect(sdkResync.items.map(i => i.doc_id)).toEqual(['x'])
  })

  it('enforces full Host Owner / Host Routes / Tools / Public SDK / UI Capability Matrix parity with zero raw ID leaks', async () => {
    const wireCalls: Array<{ path: string; body: Record<string, unknown> }> = []
    const fakePost = async <T>(p: string, body: Record<string, unknown>): Promise<T> => {
      wireCalls.push({ path: p, body })
      if (p.endsWith('/team-data-spaces/list')) {
        return { team_id: 901, can_manage_team: true, items: [SAMPLE_SPACE_WIRE], has_more: false } as T
      }
      if (p.endsWith('/team-data-spaces/get')) {
        return { team_id: 901, can_manage_team: true, space: SAMPLE_SPACE_WIRE } as T
      }
      if (p.endsWith('/team-data-spaces/adopt')) {
        return { space: SAMPLE_SPACE_WIRE, created: true, already_adopted: false } as T
      }
      if (p.endsWith('/team-data-spaces/bindings/list')) {
        return { team_id: 901, can_manage_team: true, items: [SAMPLE_BINDING_WIRE], has_more: false } as T
      }
      if (p.endsWith('/team-data-spaces/bindings/grant')) {
        return { team_id: 901, created: true, binding: SAMPLE_BINDING_WIRE } as T
      }
      if (p.endsWith('/team-data-spaces/bindings/revoke')) {
        return { team_id: 901, revoked: true, binding: { ...SAMPLE_BINDING_WIRE, status: 'revoked' } } as T
      }
      throw new Error(`unexpected path: ${p}`)
    }
    const cloudClient = new ArkmeCloudMarketClient(fakePost)
    const resolveTeamRefs = async (refs: readonly string[]) => {
      if (refs[0] === 'teamref_ok') return { teamIds: [901] }
      return { teamIds: [] }
    }

    // 1. Single Host Owner forwards write grants (backend authoritative) and strips raw fields
    const owner = createTeamDataSpaceHostOwner({ resolveTeamRefs, client: cloudClient })
    await expect(owner.grantBinding({
      teamRef: 'teamref_ok',
      spaceId: SAMPLE_SPACE_ID,
      extensionId: SAMPLE_DST_EXT,
      mountKey: 'attendance_src',
      collectionGrants: { checkin_rules: {} },
    })).rejects.toMatchObject({ code: 'team-data-space-grants-invalid' })

    const listRes = await owner.list({ teamRef: 'teamref_ok' })
    expect(JSON.stringify(listRes)).not.toContain('901')
    expect(JSON.stringify(listRes)).not.toContain('secret_ns_key_never_expose')
    expect(JSON.stringify(listRes)).not.toContain('777')
    expect(listRes.items[0]?.team_ref).toBe('teamref_ok')

    // 2. Host Routes share exact same owner & zero-leak projection
    const routeCtx = (params: Record<string, unknown>) => ({
      params,
      service: {
        resolveMiniAppTeamGrantRefs: resolveTeamRefs,
      },
      cloudMarketClient: cloudClient,
      requestSignal: undefined,
    }) as unknown as HostRouteContext

    const routeList = await extensionsMiniAppsRemoteHostRoutes['miniapps.team.data-spaces.list']!(routeCtx({ teamRef: 'teamref_ok' }))
    expect(routeList).toEqual(listRes)
    const routeGrant = await extensionsMiniAppsRemoteHostRoutes['miniapps.team.data-spaces.bindings.grant']!(routeCtx({
      teamRef: 'teamref_ok',
      spaceId: SAMPLE_SPACE_ID,
      extensionId: SAMPLE_DST_EXT,
      mountKey: 'attendance_src',
      collectionGrants: { checkin_rules: { read: true } },
    }))
    expect(JSON.stringify(routeGrant)).not.toContain('901')
    expect(JSON.stringify(routeGrant)).not.toContain('777')

    // 3. DSH Session Tools register cleanly and enforce confirmation on writes
    const registeredTools = new Map<string, { execute: (args: Record<string, unknown>, exec: Record<string, unknown>) => Promise<unknown> }>()
    const fakeCtx = {
      systemPrompt: { section: () => {} },
      tools: { register: (t: { name: string; execute: (args: Record<string, unknown>, exec: Record<string, unknown>) => Promise<unknown> }) => { registeredTools.set(t.name, t) } },
      on: () => {},
    } as never
    registerArkmeMiniAppTools(
      fakeCtx,
      fakePost,
      'full',
      fetch,
      undefined,
      undefined,
      undefined,
      { resolveTeamRefs },
    )
    for (const toolName of [
      'arkme_miniapp_team_data_spaces_list',
      'arkme_miniapp_team_data_spaces_get',
      'arkme_miniapp_team_data_spaces_bindings_list',
      'arkme_miniapp_team_data_spaces_adopt',
      'arkme_miniapp_team_data_spaces_binding_grant',
      'arkme_miniapp_team_data_spaces_binding_revoke',
    ]) {
      expect(registeredTools.has(toolName)).toBe(true)
    }
    const toolListText = await registeredTools.get('arkme_miniapp_team_data_spaces_list')!.execute(
      { team_ref: 'teamref_ok' },
      {},
    ) as string
    expect(toolListText).not.toContain('secret_ns_key_never_expose')
    expect(toolListText).not.toContain('901')
    expect(toolListText).toContain('attendance-core')

    const toolAdoptConfirm = JSON.parse(await registeredTools.get('arkme_miniapp_team_data_spaces_adopt')!.execute(
      { team_ref: 'teamref_ok', source_extension_id: SAMPLE_SRC_EXT, slug: 'attendance-core' },
      { agent: { id: 'agent_1', session: { id: 's1', header: { id: 's1' }, events: [] } }, callId: 'c1', rootCallId: 'r1' },
    ) as string) as { status: string }
    expect(toolAdoptConfirm.status).toBe('confirmation_required')

    // 4. Public Arkme SDK capability gate & route alignment
    for (const methodName of [
      'listTeamDataSpaces',
      'getTeamDataSpace',
      'adoptTeamDataSpace',
      'listTeamDataSpaceBindings',
      'grantTeamDataSpaceBinding',
      'revokeTeamDataSpaceBinding',
    ] as const) {
      expect(ARKME_SDK_PUBLIC_METHODS).toContain(methodName)
      expect(ARKME_SDK_METHOD_CAPABILITY_REQUIREMENTS[methodName]).toEqual(['teamDataSpacesV1'])
    }
    const sdkUnsupported = new ArkmeSdk({
      route: '/arkme',
      fetchImpl: async () => new Response(JSON.stringify({ ok: true, value: { contractVersion: 1, features: {} } })),
    })
    await expect(sdkUnsupported.listTeamDataSpaces({ teamRef: 'teamref_ok' })).rejects.toMatchObject({ body: { code: 'CAPABILITY_UNSUPPORTED' } })

    const sdkCalls: Array<{ op: string; params: unknown }> = []
    const sdkSupported = new ArkmeSdk({
      route: '/arkme',
      fetchImpl: async (_url, init) => {
        const body = JSON.parse(String(init?.body ?? '{}')) as { operation?: string; params?: unknown }
        if (body.operation === 'provider.capabilities') {
          return new Response(JSON.stringify({ ok: true, value: { contractVersion: 1, features: { teamDataSpacesV1: true } } }))
        }
        sdkCalls.push({ op: String(body.operation), params: body.params })
        return new Response(JSON.stringify({ ok: true, value: listRes }))
      },
    })
    const sdkList = await sdkSupported.listTeamDataSpaces({ teamRef: 'teamref_ok' })
    expect(sdkList.team_ref).toBe('teamref_ok')
    expect(sdkCalls[0]?.op).toBe('miniapps.team.data-spaces.list')

    // 5. Desktop UI modal renders spaces & bindings via opaque teamRef
    const prevActEnv = (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT
    ;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
    const callArkmeSpy = vi.spyOn(clientApi, 'callArkme').mockImplementation(async (operation: string) => {
      if (operation === 'miniapps.team.data-spaces.list') return listRes as never
      if (operation === 'miniapps.team.data-spaces.bindings.list') {
        return {
          team_ref: 'teamref_ok',
          can_manage_team: true,
          items: [{
            binding_id: SAMPLE_BINDING_ID,
            team_ref: 'teamref_ok',
            space_id: SAMPLE_SPACE_ID,
            extension_id: SAMPLE_DST_EXT,
            mount_key: 'attendance_src',
            collection_grants: { checkin_rules: { read: true } },
            binding_revision: 1,
            status: 'active',
            created_at: 1,
            updated_at: 1,
          }],
          has_more: false,
        } as never
      }
      return {} as never
    })
    const container = document.createElement('div')
    document.body.appendChild(container)
    const root = createRoot(container)
    try {
      await act(async () => {
        root.render(createElement(TeamDataSpaceModal, {
          accountKey: 'test:1',
          teamRef: 'teamref_ok',
          teamName: '测试团队',
          initialCanManageTeam: true,
          teamMiniApps: [
            { extension_id: SAMPLE_SRC_EXT, name: '考勤助手', description: '', latest_version: '1.2.0', visibility: 'team', publisher_team_id: 901 } as never,
          ],
          onClose: () => {},
        }))
      })
      await act(async () => { await new Promise(r => setTimeout(r, 20)) })
      expect(callArkmeSpy).toHaveBeenCalledWith('miniapps.team.data-spaces.list', expect.objectContaining({ teamRef: 'teamref_ok' }), expect.anything())
      expect(callArkmeSpy).toHaveBeenCalledWith('miniapps.team.data-spaces.bindings.list', expect.objectContaining({ teamRef: 'teamref_ok', spaceId: SAMPLE_SPACE_ID }), expect.anything())
      expect(container.textContent).toContain('考勤核心数据')
      expect(container.textContent).toContain('attendance-core')
      expect(container.textContent).toContain('mount:attendance_src')
      expect(container.textContent).toContain('撤销绑定')
    } finally {
      await act(async () => { root.unmount() })
      container.remove()
      callArkmeSpy.mockRestore()
      ;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = prevActEnv
    }

    // Verify ArkmePluginError compatibility
    expect(new ArkmePluginError('x', 'y', false, 400).code).toBe('x')
  })

  it('R1 fixes: leading-_ collection, expectedUserId pinning, mid-query ACL restart, >200 pages resync, member read-only & pagination, stale-version guard, location:attest & attendanceRemind', async () => {
    // R1-001: leading-_ collection name allowed in Host Owner
    const pinnedCalls: Array<{ path: string; opts?: { expectedUserId?: number } }> = []
    const pinnedClient = new ArkmeCloudMarketClient(async <T>(p: string, _body: Record<string, unknown>, _sig?: AbortSignal, opts?: { expectedUserId?: number }) => {
      pinnedCalls.push({ path: p, ...(opts ? { opts } : {}) })
      if (p.endsWith('/bindings/grant')) return { team_id: 901, created: true, binding: SAMPLE_BINDING_WIRE } as T
      return { team_id: 901, can_manage_team: true, items: [SAMPLE_SPACE_WIRE], has_more: false } as T
    })
    const owner = createTeamDataSpaceHostOwner({ resolveTeamRefs: async () => ({ teamIds: [901] }), client: pinnedClient })
    await owner.grantBinding({
      teamRef: 'teamref_ok',
      spaceId: SAMPLE_SPACE_ID,
      extensionId: SAMPLE_DST_EXT,
      mountKey: 'attendance_src',
      collectionGrants: { _internal_records: { read: true } },
    })
    // R1-017/R1-019: expectedAccountKey threads expectedUserId
    await extensionsMiniAppsRemoteHostRoutes['miniapps.team.data-spaces.list']!({
      params: { teamRef: 'teamref_ok', expectedAccountKey: 'test:42' },
      service: { resolveMiniAppTeamGrantRefs: async () => ({ teamIds: [901] }) },
      cloudMarketClient: pinnedClient,
      requestSignal: undefined,
    } as unknown as HostRouteContext)
    expect(pinnedCalls.some(c => c.path.endsWith('/team-data-spaces/list') && c.opts?.expectedUserId === 42)).toBe(true)

    // R1-002 & R1-003: mid-query ACL change restarts & discards stale docs; 205 pages succeed without truncation
    const script = buildDesktopBridgeScript({
      sessionId: 'sess_r1',
      extensionId: SAMPLE_DST_EXT,
      version: '1.0.0',
      name: 'R1',
      grantedPermissions: ['storage:team'],
      grants: [{ scope: 'storage:team', range: 'selected_teams', allowed_team_ids: [101] }],
    })
    let qCall = 0
    const aclSandbox = createSandboxMp(script, (method, params) => {
      if (method === 'mp.teamCollection.sync') {
        const s = params.since_seq as number
        return { team_id: 101, latest_seq: 10, scanned_seq: 10, acl_version: s === 0 && qCall === 0 ? 'acl_v1' : 'acl_v2', items: [], has_more: false }
      }
      if (method === 'mp.teamCollection.query') {
        qCall += 1
        if (qCall === 1) return { team_id: 101, latest_seq: 10, acl_version: 'acl_v1', items: [{ doc_id: 'old_acl_doc', seq: 1 }], has_more: true, next_cursor: 'p2' }
        if (qCall === 2) return { team_id: 101, latest_seq: 10, acl_version: 'acl_v2', items: [{ doc_id: 'mixed_doc', seq: 2 }], has_more: false }
        return { team_id: 101, latest_seq: 10, acl_version: 'acl_v2', items: [{ doc_id: 'clean_v2_doc', seq: 3 }], has_more: false }
      }
      return {}
    })
    const aclOut = await aclSandbox.mp.teamCollection.resync({ team_id: 101, mount: 'attendance_src', collection: 'c' })
    expect(aclOut.acl_version).toBe('acl_v2')
    expect((aclOut.items as Array<{ doc_id: string }>).map(i => i.doc_id)).toEqual(['clean_v2_doc'])

    // >200 pages (205 query + 205 sync) in both bridge-script and sdk-runtime
    let qPage = 0
    let sPage = 0
    const bigSandbox = createSandboxMp(script, (method, params) => {
      if (method === 'mp.teamCollection.query') {
        qPage += 1
        return {
          team_id: 101,
          latest_seq: 205,
          items: [{ doc_id: `q_${qPage}`, seq: qPage }],
          has_more: qPage < 205,
          ...(qPage < 205 ? { next_cursor: `c_${qPage + 1}` } : {}),
        }
      }
      if (method === 'mp.teamCollection.sync') {
        if ((params.since_seq as number) === 0 && params.limit === 1) {
          return { team_id: 101, latest_seq: 0, scanned_seq: 0, items: [], has_more: false }
        }
        sPage += 1
        return {
          team_id: 101,
          latest_seq: 205,
          scanned_seq: sPage,
          items: [{ doc_id: `s_${sPage}`, seq: sPage }],
          has_more: sPage < 205,
        }
      }
      return {}
    })
    const bigOut = await bigSandbox.mp.teamCollection.resync({ team_id: 101, collection: 'big' })
    expect(qPage).toBe(205)
    expect(sPage).toBe(205)
    expect(bigOut.scanned_seq).toBe(205)

    // sdk-runtime: 205 pages + mid-query ACL restart
    let sdkListener: ((msg: Record<string, unknown>) => void) | undefined
    let sdkQ = 0
    const sdk = createMiniAppSDK({
      send: (env) => {
        if (env.type !== 'request') return
        const method = env.method ?? ''
        let data: unknown = {}
        if (method === 'mp.teamCollection.sync') {
          data = { team_id: 101, latest_seq: 205, scanned_seq: 205, acl_version: sdkQ >= 2 ? 'v2' : 'v1', items: [], has_more: false }
        } else if (method === 'mp.teamCollection.query') {
          sdkQ += 1
          if (sdkQ === 1) data = { team_id: 101, latest_seq: 205, acl_version: 'v1', items: [{ doc_id: 'stale' }], has_more: true, next_cursor: 'p2' }
          else if (sdkQ === 2) data = { team_id: 101, latest_seq: 205, acl_version: 'v2', items: [], has_more: false }
          else data = { team_id: 101, latest_seq: 205, acl_version: 'v2', items: [{ doc_id: `d_${sdkQ}` }], has_more: sdkQ < 207, ...(sdkQ < 207 ? { next_cursor: `p_${sdkQ}` } : {}) }
        }
        queueMicrotask(() => {
          sdkListener?.({ v: 1, type: 'response', id: env.id, source: 'host', target: 'web', method, result: { ok: true, data, error: null, meta: {} } })
        })
      },
      onReceive: (l) => { sdkListener = l; return () => { sdkListener = undefined } },
    })
    const sdkOut = await sdk.teamCollection!.resync({ team_id: 101, mount: 'm', collection: 'c' })
    expect(sdkOut.acl_version).toBe('v2')
    expect(sdkOut.items.length).toBe(205)

    // R1-004/R1-005/R1-006/R1-014: TeamDataSpaceModal member read-only skips bindings.list & no catalog.detail
    const prevActEnv = (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT
    ;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
    const modalOps: string[] = []
    const callSpy = vi.spyOn(clientApi, 'callArkme').mockImplementation(async (op: string) => {
      modalOps.push(op)
      if (op === 'miniapps.team.data-spaces.list') {
        return {
          team_ref: 'teamref_ok',
          can_manage_team: false,
          items: [{
            space_id: SAMPLE_SPACE_ID,
            team_ref: 'teamref_ok',
            slug: 'attendance-core',
            display_name: '考勤核心数据',
            schema_version: 2,
            policy_revision: 1,
            status: 'active',
            collection_names: ['checkin_rules'],
            created_at: 1,
            updated_at: 1,
          }],
          has_more: true,
          next_cursor: 'cur_2',
        } as never
      }
      return {} as never
    })
    const container = document.createElement('div')
    document.body.appendChild(container)
    const root = createRoot(container)
    try {
      await act(async () => {
        root.render(createElement(TeamDataSpaceModal, {
          accountKey: 'test:1',
          teamRef: 'teamref_ok',
          teamName: '测试团队',
          initialCanManageTeam: true,
          teamMiniApps: [],
          onClose: () => {},
        }))
      })
      await act(async () => { await new Promise(r => setTimeout(r, 20)) })
      expect(modalOps).toEqual(['miniapps.team.data-spaces.list'])
      expect(container.textContent).toContain('只读成员视图')
      expect(container.textContent).toContain('加载更多')
    } finally {
      await act(async () => { root.unmount() })
      container.remove()
      callSpy.mockRestore()
      ;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = prevActEnv
    }

    // R1-008: stale-version window guard rejects cloud mp.teamCollection.* before hitting extensionPost
    const { handleTeamCollectionMethod } = await import('../../src/miniapps/desktop-runtime/bridge-storage.js')
    const guardCalls: string[] = []
    await expect(handleTeamCollectionMethod(
      {
        options: { extensionPost: async <T>(p: string) => { guardCalls.push(p); return {} as T } },
        sessions: new Map(),
        localTeamCollections: new Map(),
        assertSessionArtifactMatchesInstallation: () => {
          throw Object.assign(new Error('stale version'), { code: 'team_data_space_mount_reapproval_required' })
        },
      },
      { sessionId: 's_old', installationId: 'inst_shared', extensionId: SAMPLE_DST_EXT, version: '1.0.0', webSha256: 'aaa', storageSchemaVersion: 1, rootDir: '' } as never,
      'mp.teamCollection.listMounts',
      101,
      { team_id: 101 },
    )).rejects.toMatchObject({ code: 'team_data_space_mount_reapproval_required' })
    expect(guardCalls).toEqual([])

    // R1-009: location:attest (2.12.0 optional) & attendanceRemind (2.14.0 strict allowlist)
    const locManifest = {
      ...makeValidManifest({ min_bridge_version: '2.12.0' }),
      team_data_mounts: undefined,
      permissions: [
        { scope: 'storage:team', required: true, default_range: 'selected_teams', reason: 'team' },
        { scope: 'location:attest', required: false, default_range: 'all', reason: 'field checkin' },
      ],
    }
    expect(validateMiniAppManifest(locManifest).errors).toEqual([])
    expect(validateMiniAppManifest({
      ...locManifest,
      permissions: [{ scope: 'location:attest', required: true, default_range: 'all', reason: 'forced' }],
    }).errors.some(e => e.code === 'manifest_location_attest_must_be_optional')).toBe(true)

    const locDir = makeTempDir('tds-loc-')
    createMinimalBundle(locDir, locManifest)
    const remindCalls: Array<{ path: string; body: Record<string, unknown> }> = []
    const rt = new ArkmeDesktopMiniAppRuntime({
      webPort: 4173,
      environment: 'test',
      stateDirectory: makeTempDir('tds-loc-state-'),
      currentUserId: async () => 1,
      extensionPost: async <T>(p: string, body: Record<string, unknown>) => {
        remindCalls.push({ path: p, body })
        return { ok: true } as T
      },
    })
    try {
      const s = await rt.openLocal({ distDir: locDir })
      const status = await rt.handleBridgeCall({
        sessionId: s.sessionId,
        envelope: { v: 1, type: 'request', id: 'l1', source: 'web', target: 'host', method: 'mp.location.getPermissionStatus', params: {} },
      })
      expect(status.reply?.result?.data).toEqual({
        declared: true,
        granted: false,
        miniapp_granted: false,
        os_status: 'unsupported',
        supported: false,
      })
      const attest = await rt.handleBridgeCall({
        sessionId: s.sessionId,
        envelope: { v: 1, type: 'request', id: 'l2', source: 'web', target: 'host', method: 'mp.location.attest', params: {} },
      })
      expect(attest.reply?.result?.ok).toBe(false)
      expect(attest.reply?.result?.error?.code).toBe('location_unavailable')

      // attendanceRemind allowlist & validation + host-exclusive identity headers (R4-001)
      const remindSha = 'cafebabe'.repeat(8)
      const remindCallsWithHeaders: Array<{ path: string; body: Record<string, unknown>; headers?: Record<string, string> }> = []
      await handleTeamCollectionMethod(
        {
          options: {
            extensionPost: async <T>(p: string, body: Record<string, unknown>, _sig?: AbortSignal, opts?: { headers?: Record<string, string> }) => {
              remindCallsWithHeaders.push({ path: p, body, ...(opts?.headers ? { headers: opts.headers } : {}) })
              return { sent: true } as T
            },
          },
          sessions: new Map(),
          localTeamCollections: new Map(),
        },
        { sessionId: 'sc', installationId: 'ic', extensionId: SAMPLE_DST_EXT, userId: 1, version: '2.1.0', webSha256: remindSha.toUpperCase(), storageSchemaVersion: 1, rootDir: locDir } as never,
        'mp.teamCollection.attendanceRemind',
        101,
        { team_id: 101, target_user_id: 2, date: '2026-12-30', slot: 'in', kind: 'punch', extra: 'drop', client_version: '9.9.9', client_web_sha256: 'bad' },
      )
      expect(remindCallsWithHeaders[0]).toEqual({
        path: '/api/v1/miniapps/team-collection/attendance/remind',
        headers: {
          'X-Arkme-MiniApp-Bridge': '1',
          'X-Arkme-MiniApp-Version': '2.1.0',
          'X-Arkme-MiniApp-Web-SHA256': remindSha,
        },
        body: {
          installation_id: 'ic',
          extension_id: SAMPLE_DST_EXT,
          team_id: 101,
          target_user_id: 2,
          date: '2026-12-30',
          slot: 'in',
          kind: 'punch',
        },
      })
      await expect(handleTeamCollectionMethod(
        { options: { extensionPost: async <T>() => ({} as T) }, sessions: new Map(), localTeamCollections: new Map() },
        { sessionId: 'sc', installationId: 'ic', extensionId: SAMPLE_DST_EXT, userId: 2, storageSchemaVersion: 1, rootDir: locDir } as never,
        'mp.teamCollection.attendanceRemind',
        101,
        { team_id: 101, target_user_id: 2, date: '2026-12-30', slot: 'in' },
      )).rejects.toMatchObject({ code: 'invalid_request' })

      // R1-007: openCloud with launchParams.team_id skips local cache and passes team_id to resolve-install
      const resolveReqs: Array<Record<string, unknown>> = []
      const teamRt = new ArkmeDesktopMiniAppRuntime({
        webPort: 4173,
        environment: 'test',
        stateDirectory: makeTempDir('tds-open-state-'),
        currentUserId: async () => 1,
        extensionPost: async <T>(p: string, body: Record<string, unknown>) => {
          if (p === '/api/v1/extensions/resolve-install') resolveReqs.push(body)
          throw new Error('stop_after_resolve')
        },
      })
      try {
        await expect(teamRt.openCloud({ extensionId: SAMPLE_DST_EXT, launchParams: { team_id: 901 } })).rejects.toThrow('stop_after_resolve')
        expect(resolveReqs[0]?.team_id).toBe(901)
      } finally {
        teamRt.close()
      }
    } finally {
      rt.close()
    }

    // R1-010: standalone-core unattached gate excludes miniapps.team.data-spaces.*
    const scSrc = readFileSync(path.resolve(process.cwd(), 'src/standalone-core.ts'), 'utf8')
    expect(scSrc).toContain("!parsedOp.startsWith('miniapps.team.data-spaces.')")
  })

  it('R2/R3 fixes: launchTeamRef fails closed (or falls back to launchTeamHint), canonical installationId inherits narrowed storage:team grants across v1->v2 mounts, and stale windows are blocked locally', async () => {
    // R2-002a: missing resolveMiniAppTeamGrantRefs without launchTeamHint fails closed with 503
    const openCalls: Array<Record<string, unknown>> = []
    const mockRuntime = {
      openCloud: async (input: Record<string, unknown>) => {
        openCalls.push(input)
        return { sessionId: 's_1', extensionId: SAMPLE_DST_EXT, grantedPermissions: [], permissions: [] }
      },
    }
    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {})
    try {
      await expect(extensionsMiniAppsRemoteHostRoutes['miniapps.desktop.open']!({
        params: { extensionId: SAMPLE_DST_EXT, launchTeamRef: 'teamref_opaque' },
        service: {},
        miniAppDesktopRuntime: mockRuntime,
      } as unknown as HostRouteContext)).rejects.toMatchObject({
        code: 'miniapp-team-launch-resolve-failed',
        httpStatus: 503,
      })
      expect(openCalls).toEqual([])

      // R2-002b: launchTeamRef failure falls back to launchTeamHint validation when provided
      await extensionsMiniAppsRemoteHostRoutes['miniapps.desktop.open']!({
        params: {
          extensionId: SAMPLE_DST_EXT,
          launchTeamRef: 'teamref_stale',
          launchTeamHint: { teamId: 901 },
        },
        service: {
          resolveMiniAppTeamGrantRefs: async () => { throw new Error('expired ref') },
          resolveMiniAppDeepLinkTeamHint: async (hint: { teamId: number }) => ({ teamId: hint.teamId }),
        },
        miniAppDesktopRuntime: mockRuntime,
      } as unknown as HostRouteContext)
      expect(openCalls.length).toBe(1)
      expect((openCalls[0]?.launchParams as Record<string, unknown>)?.team_id).toBe('901')
    } finally {
      warnSpy.mockRestore()
    }

    // R2-003 & R2-004: mounted cloud MiniApps get artifact-pinned dsh-tds-... installationId
    // distinct across unmounted v1, mounted v1, and mounted v2 (plus grants-v1.json reload on external change)
    const { generateKeyPairSync, sign } = await import('node:crypto')
    const { packMiniAppDirectoryToZip } = await import('../../src/miniapps/publisher.js')
    const { publicKey, privateKey } = generateKeyPairSync('ed25519')
    const pubDer = publicKey.export({ type: 'spki', format: 'der' })
    const rawPubKey = pubDer.subarray(pubDer.length - 32).toString('base64')
    const keyId = 'test-tds-pin-key'

    type MockCloudGrantRow = {
      grant_revision: number
      revoked: boolean
      cas_protected: boolean
      version: string
      web_sha256: string
      grants: Array<Record<string, unknown>>
    }
    const makeCloudGrantStore = () => {
      const rows = new Map<string, MockCloudGrantRow>()
      const calls: Array<{ path: string; body: Record<string, unknown> }> = []
      let getOverride: ((body: Record<string, unknown>) => unknown) | undefined
      const handle = (p: string, body: Record<string, unknown>): unknown => {
        calls.push({ path: p, body })
        const key = `${String(body.installation_id ?? '')}\0${String(body.extension_id ?? '')}`
        if (p === '/api/v1/miniapps/grants/get') {
          if (getOverride) return getOverride(body)
          const row = rows.get(key)
          if (!row) {
            throw Object.assign(new Error('not found'), { upstreamStatus: 404 })
          }
          return { ...row, grants: row.grants.map(g => ({ ...g })) }
        }
        if (p === '/api/v1/miniapps/grants/upsert') {
          const prev = rows.get(key)
          // Match real jotmo-extension-publish MongoDB invariant: once CAS-protected,
          // unconditional /grants/upsert is permanently rejected with 409 grant_conflict.
          if (prev?.cas_protected) {
            throw Object.assign(new Error('grant_conflict'), { code: 'grant_conflict', upstreamStatus: 409 })
          }
          const nextRev = prev ? prev.grant_revision + 1 : 1
          rows.set(key, {
            grant_revision: nextRev,
            revoked: false,
            cas_protected: false,
            version: String(body.version ?? ''),
            web_sha256: String(body.web_sha256 ?? '').toLowerCase(),
            grants: Array.isArray(body.grants) ? (body.grants as Array<Record<string, unknown>>).map(g => ({ ...g })) : [],
          })
          return { ok: true, grant_revision: nextRev }
        }
        if (p === '/api/v1/miniapps/grants/upsert-conditional') {
          const expected = Number(body.expected_grant_revision)
          const prev = rows.get(key)
          if (expected === -1) {
            if (prev) throw Object.assign(new Error('grant_conflict'), { code: 'grant_conflict', upstreamStatus: 409 })
          } else {
            if (!prev || prev.revoked || prev.grant_revision !== expected) {
              throw Object.assign(new Error('grant_conflict'), { code: 'grant_conflict', upstreamStatus: 409 })
            }
          }
          const nextRev = prev ? prev.grant_revision + 1 : 1
          rows.set(key, {
            grant_revision: nextRev,
            revoked: false,
            cas_protected: true,
            version: String(body.version ?? ''),
            web_sha256: String(body.web_sha256 ?? '').toLowerCase(),
            grants: Array.isArray(body.grants) ? (body.grants as Array<Record<string, unknown>>).map(g => ({ ...g })) : [],
          })
          return { ok: true, grant_revision: nextRev }
        }
        return { ok: true }
      }
      return {
        rows,
        calls,
        handle,
        setGetOverride: (fn: ((body: Record<string, unknown>) => unknown) | undefined) => { getOverride = fn },
      }
    }

    const openWithBundle = async (
      sharedStateDir: string,
      opts: {
        version: string
        manifest: Record<string, unknown>
        appJs: string
        firstPartyOfficial?: boolean
        openPolicy?: Record<string, unknown>
        cloudStore: ReturnType<typeof makeCloudGrantStore>
      },
    ) => {
      const bDir = makeTempDir('tds-canon-bundle-')
      createMinimalBundle(bDir, opts.manifest, opts.appJs)
      const packed = packMiniAppDirectoryToZip(bDir)
      const zipBytes = packed.zipBytes
      const artifactSha = packed.artifactSha256
      const manifestSha = packed.manifestSha256
      const publishedAt = 1700000000
      const canonical = JSON.stringify({
        format_version: 4,
        artifact_kind: 'arkme-miniapp',
        extension_id: SAMPLE_DST_EXT,
        version: opts.version,
        execution_model: 'arkme-miniapp-webview',
        artifact_sha256: artifactSha,
        manifest_sha256: manifestSha,
        published_at: publishedAt,
        signing_key_id: keyId,
      })
      const sig = sign(null, Buffer.from(canonical, 'utf8'), privateKey).toString('base64')
      const rt = new ArkmeDesktopMiniAppRuntime({
        webPort: 4173,
        environment: 'test',
        cacheDirectory: sharedStateDir,
        trustedSigningKeys: { [keyId]: rawPubKey },
        currentUserId: async () => 7,
        fetchImpl: async () => new Response(new Uint8Array(zipBytes), { status: 200 }),
        extensionPost: async <T>(p: string, body: Record<string, unknown>) => {
          if (p === '/api/v1/extensions/resolve-install') {
            return {
              extension_id: SAMPLE_DST_EXT,
              version: opts.version,
              artifact_kind: 'arkme-miniapp',
              artifact_url: 'http://127.0.0.1/mock.zip',
              artifact_sha256: artifactSha,
              manifest_sha256: manifestSha,
              published_at: publishedAt,
              signing_key_id: keyId,
              signature: sig,
              visibility: 'team',
              ...(opts.firstPartyOfficial ? { first_party_official: true } : {}),
              ...(opts.openPolicy ? { open_policy: opts.openPolicy } : {}),
            } as T
          }
          return opts.cloudStore.handle(p, body) as T
        },
      })
      const s = await rt.openCloud({ extensionId: SAMPLE_DST_EXT, launchParams: { team_id: 901 } })
      const internal = (rt as unknown as { sessions: Map<string, { installationId: string; version: string; webSha256: string; grantsConfirmed: boolean; openPlanMode?: string; grantedPermissions: Array<{ scope: string; range: string; allowed_team_ids?: number[] }> }> }).sessions.get(s.sessionId)!
      return { rt, sessionId: s.sessionId, installationId: internal.installationId, webSha256: internal.webSha256, summary: internal }
    }

    // R3-001: unmounted v1 and mounted v2 share ONE canonical installationId so narrowed
    // storage:team grants (selected_teams: [901]) are inherited and never silently widened to `all`.
    const sharedState = makeTempDir('tds-canon-state-')
    const sharedCloud = makeCloudGrantStore()
    const v1Open = await openWithBundle(sharedState, {
      version: '1.0.0',
      manifest: { ...makeValidManifest({ version: '1.0.0' }), team_data_mounts: undefined },
      appJs: 'console.log("unmounted-v1")',
      cloudStore: sharedCloud,
    })
    let v2LegacyOpen: Awaited<ReturnType<typeof openWithBundle>> | undefined
    let v2Open: Awaited<ReturnType<typeof openWithBundle>> | undefined
    try {
      expect(v1Open.installationId).toBe(`dsh-preview-7-${SAMPLE_DST_EXT}`)
      await v1Open.rt.confirmGrants({
        sessionId: v1Open.sessionId,
        grants: [{ scope: 'storage:team', range: 'selected_teams', allowed_team_ids: [901] }],
      })

      // Without open_policy, version bump requires re-consent (grantsConfirmed=false) while inheriting narrowed [901]
      v2LegacyOpen = await openWithBundle(sharedState, {
        version: '2.0.0',
        manifest: makeValidManifest({
          version: '2.0.0',
          permissions: [
            { scope: 'storage:team', required: true, default_range: 'all', reason: '宽默认范围升级测试' },
          ],
        }),
        appJs: 'console.log("mounted-v2")',
        cloudStore: sharedCloud,
      })
      expect(v2LegacyOpen.installationId).toBe(`dsh-preview-7-${SAMPLE_DST_EXT}`)
      expect(v2LegacyOpen.installationId).toBe(v1Open.installationId)
      expect(v2LegacyOpen.summary.grantsConfirmed).toBe(false)
      expect(v2LegacyOpen.summary.grantedPermissions).toEqual([
        { scope: 'storage:team', range: 'selected_teams', allowed_team_ids: [901] },
      ])

      // With official direct_auto open_policy requesting range='all', prior narrowed [901] is preserved and NEVER widened to 'all'
      v2Open = await openWithBundle(sharedState, {
        version: '2.0.0',
        manifest: makeValidManifest({
          version: '2.0.0',
          permissions: [
            { scope: 'storage:team', required: true, default_range: 'all', reason: '宽默认范围升级测试' },
          ],
        }),
        appJs: 'console.log("mounted-v2")',
        firstPartyOfficial: true,
        openPolicy: {
          policy_version: 'v2',
          mode: 'direct_auto',
          redline_safe: true,
          first_party_official: true,
          auto_grants: [{ scope: 'storage:team', range: 'all' }],
        },
        cloudStore: sharedCloud,
      })
      expect(v2Open.installationId).toBe(`dsh-preview-7-${SAMPLE_DST_EXT}`)
      expect(v2Open.summary.grantsConfirmed).toBe(true)
      expect(v2Open.summary.grantedPermissions).toEqual([
        { scope: 'storage:team', range: 'selected_teams', allowed_team_ids: [901] },
      ])

      // Confirming v2 on disk makes v1's stale-version local guard fail closed immediately
      const v1StaleCall = await v1Open.rt.handleBridgeCall({
        sessionId: v1Open.sessionId,
        envelope: {
          v: 1,
          type: 'request',
          id: 'stale_v1',
          source: 'web',
          target: 'host',
          method: 'mp.teamCollection.listMounts',
          params: { team_id: 901 },
        },
      })
      expect(v1StaleCall.reply?.result?.ok).toBe(false)
      expect(v1StaleCall.reply?.result?.error?.code).toBe('team_data_space_mount_reapproval_required')
    } finally {
      v1Open.rt.close()
      v2LegacyOpen?.rt.close()
      v2Open?.rt.close()
    }

    // R4-002 (1): Dual independent cache dirs sharing one cloud grant store.
    // Device A narrows v1 to [901] (rev=1); Device B (empty cache) opens official mounted v2 requesting `all`.
    const dualCloud = makeCloudGrantStore()
    const deviceADir = makeTempDir('tds-r4-devA-')
    const deviceBDir = makeTempDir('tds-r4-devB-')
    const devA = await openWithBundle(deviceADir, {
      version: '1.0.0',
      manifest: { ...makeValidManifest({ version: '1.0.0' }), team_data_mounts: undefined },
      appJs: 'console.log("devA-v1")',
      cloudStore: dualCloud,
    })
    let devB: Awaited<ReturnType<typeof openWithBundle>> | undefined
    try {
      await devA.rt.confirmGrants({
        sessionId: devA.sessionId,
        grants: [{ scope: 'storage:team', range: 'selected_teams', allowed_team_ids: [901] }],
      })
      const key = `${devA.installationId}\0${SAMPLE_DST_EXT}`
      expect(dualCloud.rows.get(key)?.grant_revision).toBe(1)

      dualCloud.calls.length = 0
      devB = await openWithBundle(deviceBDir, {
        version: '2.0.0',
        manifest: makeValidManifest({
          version: '2.0.0',
          permissions: [
            { scope: 'storage:team', required: true, default_range: 'all', reason: '双设备升级测试' },
          ],
        }),
        appJs: 'console.log("devB-v2")',
        firstPartyOfficial: true,
        openPolicy: {
          policy_version: 'v2',
          mode: 'direct_auto',
          redline_safe: true,
          first_party_official: true,
          auto_grants: [{ scope: 'storage:team', range: 'all' }],
        },
        cloudStore: dualCloud,
      })
      expect(devB.summary.grantsConfirmed).toBe(true)
      expect(devB.summary.grantedPermissions).toEqual([
        { scope: 'storage:team', range: 'selected_teams', allowed_team_ids: [901] },
      ])
      expect(dualCloud.calls.some(c => c.path === '/api/v1/miniapps/grants/get')).toBe(true)
      const casCall = dualCloud.calls.find(c => c.path === '/api/v1/miniapps/grants/upsert-conditional')!
      expect(casCall.body.expected_grant_revision).toBe(1)
      expect(casCall.body.grants).toEqual([
        { scope: 'storage:team', range: 'selected_teams', allowed_team_ids: [901] },
      ])
      expect(dualCloud.rows.get(key)?.grant_revision).toBe(2)
      expect(dualCloud.rows.get(key)?.grants).toEqual([
        { scope: 'storage:team', range: 'selected_teams', allowed_team_ids: [901] },
      ])
    } finally {
      devA.rt.close()
      devB?.rt.close()
    }

    // R4-002 (2): Concurrent narrowing between /grants/get (rev=1) and /grants/upsert-conditional(expected=1)
    // yields 409 grant_conflict -> Device B fails closed to explicit consent, cloud rev=2 stays intact.
    const casCloud = makeCloudGrantStore()
    const casKey = `dsh-preview-7-${SAMPLE_DST_EXT}\0${SAMPLE_DST_EXT}`
    casCloud.rows.set(casKey, {
      grant_revision: 1,
      revoked: false,
      cas_protected: true,
      version: '1.0.0',
      web_sha256: 'b'.repeat(64),
      grants: [{ scope: 'storage:team', range: 'selected_teams', allowed_team_ids: [901] }],
    })
    casCloud.setGetOverride(() => {
      // Simulate Device A concurrently narrowing to [902] at rev=2 right after Device B reads rev=1
      const snapshot = {
        grant_revision: 1,
        revoked: false,
        cas_protected: true,
        version: '1.0.0',
        web_sha256: 'b'.repeat(64),
        grants: [{ scope: 'storage:team', range: 'selected_teams', allowed_team_ids: [901] }],
      }
      casCloud.rows.set(casKey, {
        grant_revision: 2,
        revoked: false,
        cas_protected: true,
        version: '1.0.0',
        web_sha256: 'b'.repeat(64),
        grants: [{ scope: 'storage:team', range: 'selected_teams', allowed_team_ids: [902] }],
      })
      return snapshot
    })
    const casConflictDev = await openWithBundle(makeTempDir('tds-r4-cas-'), {
      version: '2.0.0',
      manifest: makeValidManifest({
        version: '2.0.0',
        permissions: [{ scope: 'storage:team', required: true, default_range: 'all', reason: '并发冲突测试' }],
      }),
      appJs: 'console.log("cas-conflict")',
      firstPartyOfficial: true,
      openPolicy: {
        policy_version: 'v2',
        mode: 'direct_auto',
        redline_safe: true,
        first_party_official: true,
        auto_grants: [{ scope: 'storage:team', range: 'all' }],
      },
      cloudStore: casCloud,
    })
    try {
      expect(casConflictDev.summary.grantsConfirmed).toBe(false)
      expect(casConflictDev.summary.openPlanMode).toBe('legacy')
      expect(casCloud.rows.get(casKey)?.grant_revision).toBe(2)
      expect(casCloud.rows.get(casKey)?.grants).toEqual([
        { scope: 'storage:team', range: 'selected_teams', allowed_team_ids: [902] },
      ])
    } finally {
      casConflictDev.rt.close()
    }

    // R4-002 (3): Cloud unavailable (503) or revoked=true MUST fail closed (no auto-grant write).
    for (const scenario of ['503', 'revoked'] as const) {
      const failCloud = makeCloudGrantStore()
      failCloud.setGetOverride(() => {
        if (scenario === '503') {
          throw Object.assign(new Error('service unavailable'), { upstreamStatus: 503 })
        }
        return {
          grant_revision: 3,
          revoked: true,
          version: '1.0.0',
          web_sha256: 'c'.repeat(64),
          grants: [{ scope: 'storage:team', range: 'selected_teams', allowed_team_ids: [901] }],
        }
      })
      const failDev = await openWithBundle(makeTempDir(`tds-r4-${scenario}-`), {
        version: '2.0.0',
        manifest: makeValidManifest({
          version: '2.0.0',
          permissions: [{ scope: 'storage:team', required: true, default_range: 'all', reason: 'FailClosed测试' }],
        }),
        appJs: `console.log("fail-${scenario}")`,
        firstPartyOfficial: true,
        openPolicy: {
          policy_version: 'v2',
          mode: 'direct_auto',
          redline_safe: true,
          first_party_official: true,
          auto_grants: [{ scope: 'storage:team', range: 'all' }],
        },
        cloudStore: failCloud,
      })
      try {
        expect(failDev.summary.grantsConfirmed).toBe(false)
        expect(failDev.summary.openPlanMode).toBe('legacy')
        expect(failCloud.calls.some(c => c.path === '/api/v1/miniapps/grants/upsert-conditional')).toBe(false)
        expect(failCloud.calls.some(c => c.path === '/api/v1/miniapps/grants/upsert')).toBe(false)
      } finally {
        failDev.rt.close()
      }
    }

    // R5-001: Once auto-grant writes via upsert-conditional (cas_protected=true), ALL subsequent
    // confirmGrants (permission narrowing, delayed notification toggle, and stale-rev conflict refresh)
    // MUST also go through /upsert-conditional and never regress to unconditional /upsert.
    const r5Cloud = makeCloudGrantStore()
    const r5Key = `dsh-preview-7-${SAMPLE_DST_EXT}\0${SAMPLE_DST_EXT}`
    const r5Dev = await openWithBundle(makeTempDir('tds-r5-cas-'), {
      version: '2.0.0',
      manifest: makeValidManifest({
        version: '2.0.0',
        permissions: [
          { scope: 'storage:team', required: true, default_range: 'all', reason: 'CAS 收窄测试' },
          { scope: 'notification:send', required: false, default_range: 'all', reason: '延迟通知测试' },
        ],
      }),
      appJs: 'console.log("r5-cas")',
      firstPartyOfficial: true,
      openPolicy: {
        policy_version: 'v2',
        mode: 'direct_auto',
        redline_safe: true,
        first_party_official: true,
        auto_grants: [{ scope: 'storage:team', range: 'all' }],
      },
      cloudStore: r5Cloud,
    })
    try {
      expect(r5Dev.summary.grantsConfirmed).toBe(true)
      expect(r5Cloud.rows.get(r5Key)?.cas_protected).toBe(true)
      expect(r5Cloud.rows.get(r5Key)?.grant_revision).toBe(1)

      // 1) User narrows storage:team to [901] via confirmGrants
      const narrowed = await r5Dev.rt.confirmGrants({
        sessionId: r5Dev.sessionId,
        grants: [{ scope: 'storage:team', range: 'selected_teams', allowed_team_ids: [901] }],
      })
      expect(narrowed.grantedPermissions).toEqual([
        { scope: 'storage:team', range: 'selected_teams', allowed_team_ids: [901] },
      ])
      expect(r5Cloud.rows.get(r5Key)?.grant_revision).toBe(2)

      // 2) Delayed notification:send incremental toggle succeeds via CAS
      const notifEnabled = await r5Dev.rt.confirmGrants({
        sessionId: r5Dev.sessionId,
        toggle: { scope: 'notification:send', enabled: true },
      })
      expect(notifEnabled.grantedPermissions).toEqual([
        { scope: 'storage:team', range: 'selected_teams', allowed_team_ids: [901] },
        { scope: 'notification:send', range: 'all' },
      ])
      expect(r5Cloud.rows.get(r5Key)?.grant_revision).toBe(3)

      // 3) Device B concurrently narrows cloud to rev=4 ([902]); Device A submitting stale rev=3
      // MUST fail with grant_conflict (409), leave rev=4 intact, and refresh local session to [902] at rev=4.
      r5Cloud.rows.set(r5Key, {
        grant_revision: 4,
        revoked: false,
        cas_protected: true,
        version: '2.0.0',
        web_sha256: r5Dev.webSha256.toLowerCase(),
        grants: [{ scope: 'storage:team', range: 'selected_teams', allowed_team_ids: [902] }],
      })
      await expect(r5Dev.rt.confirmGrants({
        sessionId: r5Dev.sessionId,
        grants: [{ scope: 'storage:team', range: 'all' }],
      })).rejects.toMatchObject({ code: 'grant_conflict', status: 409 })
      expect(r5Cloud.rows.get(r5Key)?.grant_revision).toBe(4)
      expect(r5Cloud.rows.get(r5Key)?.grants).toEqual([
        { scope: 'storage:team', range: 'selected_teams', allowed_team_ids: [902] },
      ])
      expect(r5Dev.summary.grantedPermissions).toEqual([
        { scope: 'storage:team', range: 'selected_teams', allowed_team_ids: [902] },
      ])
      expect(r5Cloud.calls.some(c => c.path === '/api/v1/miniapps/grants/upsert')).toBe(false)
    } finally {
      r5Dev.rt.close()
    }

    // R6-001a: Cold reopen single-scope notification toggle MUST merge onto fresh cloud grants ([901]),
    // never writing stale local `storage:team=all` with the new cloud revision.
    const r6aCloud = makeCloudGrantStore()
    const r6aKey = `dsh-preview-7-${SAMPLE_DST_EXT}\0${SAMPLE_DST_EXT}`
    const r6aDirA = makeTempDir('tds-r6a-devA-')
    const r6aManifest = makeValidManifest({
      version: '2.0.0',
      permissions: [
        { scope: 'storage:team', required: true, default_range: 'all', reason: '团队共享' },
        { scope: 'notification:send', required: false, default_range: 'all', reason: '通知提醒' },
      ],
    })
    const r6aFirst = await openWithBundle(r6aDirA, { version: '2.0.0', manifest: r6aManifest, appJs: 'console.log("r6a")', cloudStore: r6aCloud })
    let r6aReopen: Awaited<ReturnType<typeof openWithBundle>> | undefined
    try {
      await r6aFirst.rt.confirmGrants({
        sessionId: r6aFirst.sessionId,
        grants: [{ scope: 'storage:team', range: 'all' }],
      })
      r6aFirst.rt.close()
      // Device B narrows cloud to [901] at rev=2
      r6aCloud.rows.set(r6aKey, {
        grant_revision: 2,
        revoked: false,
        cas_protected: true,
        version: '2.0.0',
        web_sha256: r6aFirst.webSha256.toLowerCase(),
        grants: [{ scope: 'storage:team', range: 'selected_teams', allowed_team_ids: [901] }],
      })
      // Device A cold-reopens from disk cache (cloudGrantRevision undefined, local cache still has `all`)
      r6aReopen = await openWithBundle(r6aDirA, { version: '2.0.0', manifest: r6aManifest, appJs: 'console.log("r6a")', cloudStore: r6aCloud })
      expect(r6aReopen.summary.grantsConfirmed).toBe(true)
      const afterNotif = await r6aReopen.rt.confirmGrants({
        sessionId: r6aReopen.sessionId,
        toggle: { scope: 'notification:send', enabled: true },
      })
      expect(afterNotif.grantedPermissions).toEqual([
        { scope: 'storage:team', range: 'selected_teams', allowed_team_ids: [901] },
        { scope: 'notification:send', range: 'all' },
      ])
      expect(r6aCloud.rows.get(r6aKey)?.grant_revision).toBe(3)
      expect(r6aCloud.rows.get(r6aKey)?.grants).toEqual([
        { scope: 'storage:team', range: 'selected_teams', allowed_team_ids: [901] },
        { scope: 'notification:send', range: 'all' },
      ])
    } finally {
      r6aReopen?.rt.close()
    }

    // R6-001b: Full-form cold save against diverged cloud returns HTTP 409 (never 400),
    // advances local grantRevision so retrying the stale form is blocked again.
    const r6bCloud = makeCloudGrantStore()
    const r6bKey = `dsh-preview-7-${SAMPLE_DST_EXT}\0${SAMPLE_DST_EXT}`
    const r6bDirA = makeTempDir('tds-r6b-devA-')
    const r6bManifest = makeValidManifest({
      version: '2.0.0',
      permissions: [{ scope: 'storage:team', required: true, default_range: 'all', reason: '整组冲突测试' }],
    })
    const r6bFirst = await openWithBundle(r6bDirA, { version: '2.0.0', manifest: r6bManifest, appJs: 'console.log("r6b")', cloudStore: r6bCloud })
    let r6bReopen: Awaited<ReturnType<typeof openWithBundle>> | undefined
    try {
      await r6bFirst.rt.confirmGrants({
        sessionId: r6bFirst.sessionId,
        grants: [{ scope: 'storage:team', range: 'all' }],
      })
      r6bFirst.rt.close()
      r6bCloud.rows.set(r6bKey, {
        grant_revision: 2,
        revoked: false,
        cas_protected: true,
        version: '2.0.0',
        web_sha256: r6bFirst.webSha256.toLowerCase(),
        grants: [{ scope: 'storage:team', range: 'selected_teams', allowed_team_ids: [901] }],
      })
      r6bReopen = await openWithBundle(r6bDirA, { version: '2.0.0', manifest: r6bManifest, appJs: 'console.log("r6b")', cloudStore: r6bCloud })
      const staleFormRev = r6bReopen.rt.getSessionSummary(r6bReopen.sessionId)!.grantRevision!
      await expect(extensionsMiniAppsRemoteHostRoutes['miniapps.desktop.grant']!({
        params: {
          sessionId: r6bReopen.sessionId,
          grants: [{ scope: 'storage:team', range: 'all' }],
          expectedGrantRevision: staleFormRev,
        },
        service: {},
        miniAppDesktopRuntime: r6bReopen.rt,
      } as unknown as HostRouteContext)).rejects.toMatchObject({ httpStatus: 409, reason: 'grant_conflict' })
      // Cloud rev=2 untouched; local grantRevision advanced so submitting stale form again still gets 409
      expect(r6bCloud.rows.get(r6bKey)?.grant_revision).toBe(2)
      expect(r6bCloud.rows.get(r6bKey)?.grants).toEqual([
        { scope: 'storage:team', range: 'selected_teams', allowed_team_ids: [901] },
      ])
      const afterConflictRev = r6bReopen.rt.getSessionSummary(r6bReopen.sessionId)!.grantRevision!
      expect(afterConflictRev).toBeGreaterThan(staleFormRev)
      await expect(extensionsMiniAppsRemoteHostRoutes['miniapps.desktop.grant']!({
        params: {
          sessionId: r6bReopen.sessionId,
          grants: [{ scope: 'storage:team', range: 'all' }],
          expectedGrantRevision: staleFormRev,
        },
        service: {},
        miniAppDesktopRuntime: r6bReopen.rt,
      } as unknown as HostRouteContext)).rejects.toMatchObject({ httpStatus: 409, reason: 'grant_conflict' })
      expect(r6bCloud.rows.get(r6bKey)?.grants).toEqual([
        { scope: 'storage:team', range: 'selected_teams', allowed_team_ids: [901] },
      ])
      // `miniapps.desktop.latest` with `{ sessionId }` returns the refreshed session summary
      const latestRefreshed = await extensionsMiniAppsRemoteHostRoutes['miniapps.desktop.latest']!({
        params: { sessionId: r6bReopen.sessionId },
        service: {},
        miniAppDesktopRuntime: r6bReopen.rt,
      } as unknown as HostRouteContext) as { sessionId: string; grantRevision: number }
      expect(latestRefreshed.sessionId).toBe(r6bReopen.sessionId)
      expect(latestRefreshed.grantRevision).toBe(afterConflictRev)
    } finally {
      r6bReopen?.rt.close()
    }

    // R6-002: 409 refresh MUST preserve user's explicit opt-out of `activity:write` across
    // current session, sibling window, and reopened local cache even when backend auto-fills it.
    const r6cCloud = makeCloudGrantStore()
    const r6cKey = `dsh-preview-7-${SAMPLE_DST_EXT}\0${SAMPLE_DST_EXT}`
    const r6cDir = makeTempDir('tds-r6c-activity-')
    const r6cManifest = makeValidManifest({
      version: '2.0.0',
      permissions: [
        { scope: 'storage:team', required: true, default_range: 'all', reason: '团队共享' },
        { scope: 'activity:write', required: false, default_range: 'all', reason: '操作足迹' },
      ],
    })
    const r6cMain = await openWithBundle(r6cDir, { version: '2.0.0', manifest: r6cManifest, appJs: 'console.log("r6c")', cloudStore: r6cCloud })
    let r6cReopen: Awaited<ReturnType<typeof openWithBundle>> | undefined
    try {
      await r6cMain.rt.confirmGrants({
        sessionId: r6cMain.sessionId,
        grants: [{ scope: 'storage:team', range: 'all' }],
      })
      const r6cSiblingOpen = await r6cMain.rt.openCloud({ extensionId: SAMPLE_DST_EXT, launchParams: { team_id: 901 } })
      const r6cSiblingSummary = r6cMain.rt.getSessionSummary(r6cSiblingOpen.sessionId)!
      expect(r6cSiblingSummary.grantedPermissions).toEqual([{ scope: 'storage:team', range: 'all' }])
      // Backend returns rev=2 with [902] AND auto-filled baseline `activity:write`
      r6cCloud.rows.set(r6cKey, {
        grant_revision: 2,
        revoked: false,
        cas_protected: true,
        version: '2.0.0',
        web_sha256: r6cMain.webSha256.toLowerCase(),
        grants: [
          { scope: 'storage:team', range: 'selected_teams', allowed_team_ids: [902] },
          { scope: 'activity:write', range: 'all' },
        ],
      })
      await expect(r6cMain.rt.confirmGrants({
        sessionId: r6cMain.sessionId,
        grants: [{ scope: 'storage:team', range: 'all' }],
      })).rejects.toMatchObject({ code: 'grant_conflict', status: 409 })
      expect(r6cMain.summary.grantedPermissions).toEqual([
        { scope: 'storage:team', range: 'selected_teams', allowed_team_ids: [902] },
      ])
      expect(r6cMain.rt.getSessionSummary(r6cSiblingOpen.sessionId)?.grantedPermissions).toEqual([
        { scope: 'storage:team', range: 'selected_teams', allowed_team_ids: [902] },
      ])
      r6cReopen = await openWithBundle(r6cDir, { version: '2.0.0', manifest: r6cManifest, appJs: 'console.log("r6c")', cloudStore: r6cCloud })
      expect(r6cReopen.summary.grantedPermissions).toEqual([
        { scope: 'storage:team', range: 'selected_teams', allowed_team_ids: [902] },
      ])
    } finally {
      r6cMain.rt.close()
      r6cReopen?.rt.close()
    }

    // R7-001: Failed single-scope toggle (non-409 network error) MUST NOT publish cloudGrantRevision
    // early, and unconfirmed stale full-form saves MUST also fail closed with 409 on diverged cloud.
    const r7aCloud = makeCloudGrantStore()
    const r7aKey = `dsh-preview-7-${SAMPLE_DST_EXT}\0${SAMPLE_DST_EXT}`
    const r7aDirA = makeTempDir('tds-r7a-devA-')
    const r7aManifest = makeValidManifest({
      version: '2.0.0',
      permissions: [
        { scope: 'storage:team', required: true, default_range: 'all', reason: '团队共享' },
        { scope: 'notification:send', required: false, default_range: 'all', reason: '通知提醒' },
      ],
    })
    const r7aFirst = await openWithBundle(r7aDirA, { version: '2.0.0', manifest: r7aManifest, appJs: 'console.log("r7a")', cloudStore: r7aCloud })
    let r7aReopen: Awaited<ReturnType<typeof openWithBundle>> | undefined
    try {
      await r7aFirst.rt.confirmGrants({
        sessionId: r7aFirst.sessionId,
        grants: [{ scope: 'storage:team', range: 'all' }],
      })
      r7aFirst.rt.close()
      // Device B narrows cloud to [901] at rev=2
      r7aCloud.rows.set(r7aKey, {
        grant_revision: 2,
        revoked: false,
        cas_protected: true,
        version: '2.0.0',
        web_sha256: r7aFirst.webSha256.toLowerCase(),
        grants: [{ scope: 'storage:team', range: 'selected_teams', allowed_team_ids: [901] }],
      })
      // Wrap cloud store so the next upsert-conditional throws a non-409 network error
      let failNextWrite = true
      const origHandle = r7aCloud.handle
      r7aCloud.handle = (p, body) => {
        if (failNextWrite && p === '/api/v1/miniapps/grants/upsert-conditional') {
          failNextWrite = false
          throw new Error('network_timeout')
        }
        return origHandle(p, body)
      }
      r7aReopen = await openWithBundle(r7aDirA, { version: '2.0.0', manifest: r7aManifest, appJs: 'console.log("r7a")', cloudStore: r7aCloud })
      const internalR7a = (r7aReopen.rt as unknown as { sessions: Map<string, { cloudGrantRevision?: number }> }).sessions.get(r7aReopen.sessionId)!
      expect(internalR7a.cloudGrantRevision).toBeUndefined()
      await expect(r7aReopen.rt.confirmGrants({
        sessionId: r7aReopen.sessionId,
        toggle: { scope: 'notification:send', enabled: true },
      })).rejects.toThrow('network_timeout')
      // cloudGrantRevision MUST remain undefined after failed preflighted write
      expect(internalR7a.cloudGrantRevision).toBeUndefined()
      // Subsequent stale full-form save MUST fail closed with 409 and leave cloud [901] intact
      await expect(r7aReopen.rt.confirmGrants({
        sessionId: r7aReopen.sessionId,
        grants: [{ scope: 'storage:team', range: 'all' }],
      })).rejects.toMatchObject({ code: 'grant_conflict', status: 409 })
      expect(r7aCloud.rows.get(r7aKey)?.grant_revision).toBe(2)
      expect(r7aCloud.rows.get(r7aKey)?.grants).toEqual([
        { scope: 'storage:team', range: 'selected_teams', allowed_team_ids: [901] },
      ])

      // Unconfirmed fresh form (grantsConfirmed=false, local grants=[]) against diverged cloud MUST 409
      const r7aUnconfirmedDir = makeTempDir('tds-r7a-unconf-')
      const r7aUnconfirmed = await openWithBundle(r7aUnconfirmedDir, { version: '2.0.0', manifest: r7aManifest, appJs: 'console.log("r7a")', cloudStore: r7aCloud })
      try {
        expect(r7aUnconfirmed.summary.grantsConfirmed).toBe(false)
        await expect(r7aUnconfirmed.rt.confirmGrants({
          sessionId: r7aUnconfirmed.sessionId,
          grants: [{ scope: 'storage:team', range: 'all' }],
        })).rejects.toMatchObject({ code: 'grant_conflict', status: 409 })
        expect(r7aCloud.rows.get(r7aKey)?.grants).toEqual([
          { scope: 'storage:team', range: 'selected_teams', allowed_team_ids: [901] },
        ])
      } finally {
        r7aUnconfirmed.rt.close()
      }
    } finally {
      r7aReopen?.rt.close()
    }

    // R7-002: Once Device B upgrades cloud installation to v2, running v1 and cold-reopened v1
    // MUST NEVER downgrade cloud back to v1 via single-scope toggle or same-grants full-form save.
    const r7bCloud = makeCloudGrantStore()
    const r7bKey = `dsh-preview-7-${SAMPLE_DST_EXT}\0${SAMPLE_DST_EXT}`
    const r7bDirA = makeTempDir('tds-r7b-v1-')
    const r7bDirB = makeTempDir('tds-r7b-v2-')
    const r7bV1Manifest = makeValidManifest({
      version: '1.0.0',
      permissions: [
        { scope: 'storage:team', required: true, default_range: 'all', reason: '团队共享' },
        { scope: 'notification:send', required: false, default_range: 'all', reason: '通知提醒' },
      ],
    })
    const r7bV2Manifest = makeValidManifest({
      version: '2.0.0',
      permissions: [
        { scope: 'storage:team', required: true, default_range: 'all', reason: '团队共享' },
        { scope: 'notification:send', required: false, default_range: 'all', reason: '通知提醒' },
      ],
    })
    const r7bRunningV1 = await openWithBundle(r7bDirA, { version: '1.0.0', manifest: r7bV1Manifest, appJs: 'console.log("r7b-v1")', cloudStore: r7bCloud })
    const r7bDevBV2 = await openWithBundle(r7bDirB, { version: '2.0.0', manifest: r7bV2Manifest, appJs: 'console.log("r7b-v2")', cloudStore: r7bCloud })
    let r7bColdV1: Awaited<ReturnType<typeof openWithBundle>> | undefined
    try {
      await r7bRunningV1.rt.confirmGrants({
        sessionId: r7bRunningV1.sessionId,
        grants: [{ scope: 'storage:team', range: 'all' }],
      })
      // Device B upgrades cloud installation to v2 (rev=2).
      // Because Device B started with an empty local cache (`[]`) while cloud has v1 `[all]`,
      // first submit surfaces 409 to hydrate the cloud baseline; confirming the refreshed sheet commits v2.
      await expect(r7bDevBV2.rt.confirmGrants({
        sessionId: r7bDevBV2.sessionId,
        grants: [{ scope: 'storage:team', range: 'all' }],
      })).rejects.toMatchObject({ code: 'grant_conflict', status: 409 })
      await r7bDevBV2.rt.confirmGrants({
        sessionId: r7bDevBV2.sessionId,
        grants: [{ scope: 'storage:team', range: 'all' }],
      })
      const v2CloudSnapshot = { ...r7bCloud.rows.get(r7bKey)! }
      expect(v2CloudSnapshot.version).toBe('2.0.0')
      expect(v2CloudSnapshot.grant_revision).toBe(2)

      // 1) Running v1 toggles notification:send -> hits 409, retry sees v2 mismatch -> MUST NOT write v1
      await expect(r7bRunningV1.rt.confirmGrants({
        sessionId: r7bRunningV1.sessionId,
        toggle: { scope: 'notification:send', enabled: true },
      })).rejects.toMatchObject({ code: 'grant_conflict', status: 409 })
      expect(r7bRunningV1.summary.grantsConfirmed).toBe(false)
      expect(r7bCloud.rows.get(r7bKey)).toEqual(v2CloudSnapshot)

      // R8-002a: After 409 refresh, re-submitting full-form grants from the stale v1 window using the
      // refreshed grantRevision MUST STILL reject 409 and leave cloud v2 version/SHA/revision untouched.
      const r8aRefreshed = r7bRunningV1.rt.getSessionSummary(r7bRunningV1.sessionId)!
      expect(r8aRefreshed.grantsConfirmed).toBe(false)
      await expect(r7bRunningV1.rt.confirmGrants({
        sessionId: r7bRunningV1.sessionId,
        grants: [{ scope: 'storage:team', range: 'all' }],
        expectedGrantRevision: r8aRefreshed.grantRevision,
      })).rejects.toMatchObject({ code: 'grant_conflict', status: 409 })
      expect(r7bCloud.rows.get(r7bKey)).toEqual(v2CloudSnapshot)

      // R8-002b: Same-runtime v1 sibling window MUST have its cloudGrantRevision cleared when v2 confirms,
      // so re-submitting full-form grants from the v1 sibling NEVER downgrades cloud v2 back to v1.
      const r8bDir = makeTempDir('tds-r8b-sibling-')
      const r8bCloud = makeCloudGrantStore()
      const r8bKey = `dsh-preview-7-${SAMPLE_DST_EXT}\0${SAMPLE_DST_EXT}`
      const r8bPublishedAt = 1798000000000
      const r8bSignBundle = (ver: string, manifest: ReturnType<typeof makeValidManifest>, js: string) => {
        const d = makeTempDir(`tds-r8b-${ver}-`)
        createMinimalBundle(d, manifest, js)
        const p = packMiniAppDirectoryToZip(d)
        const canonical = JSON.stringify({
          format_version: 4,
          artifact_kind: 'arkme-miniapp',
          extension_id: SAMPLE_DST_EXT,
          version: ver,
          execution_model: 'arkme-miniapp-webview',
          artifact_sha256: p.artifactSha256,
          manifest_sha256: p.manifestSha256,
          published_at: r8bPublishedAt,
          signing_key_id: keyId,
        })
        const s = sign(null, Buffer.from(canonical, 'utf8'), privateKey).toString('base64')
        return { version: ver, packed: p, sig: s }
      }
      const r8bV1Bundle = r8bSignBundle('1.0.0', r7bV1Manifest, 'console.log("r8b-v1")')
      const r8bV2Bundle = r8bSignBundle('2.0.0', r7bV2Manifest, 'console.log("r8b-v2")')
      let r8bActive = r8bV1Bundle
      const r8bRt = new ArkmeDesktopMiniAppRuntime({
        webPort: 4173,
        environment: 'test',
        cacheDirectory: r8bDir,
        currentUserId: async () => 7,
        trustedSigningKeys: { [keyId]: rawPubKey },
        fetchImpl: (async () => new Response(new Uint8Array(r8bActive.packed.zipBytes), { status: 200 })) as unknown as typeof fetch,
        extensionPost: async <T>(p: string, body: Record<string, unknown>) => {
          if (p === '/api/v1/extensions/resolve-install') {
            return {
              extension_id: SAMPLE_DST_EXT,
              version: r8bActive.version,
              artifact_kind: 'arkme-miniapp',
              artifact_url: `https://cdn.example.test/${r8bActive.version}.zip`,
              artifact_sha256: r8bActive.packed.artifactSha256,
              manifest_sha256: r8bActive.packed.manifestSha256,
              published_at: r8bPublishedAt,
              signing_key_id: keyId,
              signature: r8bActive.sig,
              visibility: 'team',
            } as T
          }
          return r8bCloud.handle(p, body) as T
        },
      })
      try {
        const sibV1 = await r8bRt.openCloud({ extensionId: SAMPLE_DST_EXT, launchParams: { team_id: 901 } })
        await r8bRt.confirmGrants({ sessionId: sibV1.sessionId, grants: [{ scope: 'storage:team', range: 'all' }] })
        r8bActive = r8bV2Bundle
        const sibV2 = await r8bRt.openCloud({ extensionId: SAMPLE_DST_EXT, launchParams: { team_id: 901 }, bypassLocalCache: true })
        await r8bRt.confirmGrants({ sessionId: sibV2.sessionId, grants: [{ scope: 'storage:team', range: 'all' }] })
        const r8bV2Snapshot = { ...r8bCloud.rows.get(r8bKey)! }
        expect(r8bV2Snapshot.version).toBe('2.0.0')
        const sibV1After = r8bRt.getSessionSummary(sibV1.sessionId)!
        expect(sibV1After.grantsConfirmed).toBe(false)
        await expect(r8bRt.confirmGrants({
          sessionId: sibV1.sessionId,
          grants: [{ scope: 'storage:team', range: 'all' }],
          expectedGrantRevision: sibV1After.grantRevision,
        })).rejects.toMatchObject({ code: 'grant_conflict', status: 409 })
        expect(r8bCloud.rows.get(r8bKey)).toEqual(r8bV2Snapshot)
      } finally {
        r8bRt.close()
      }

      // R8-003: Fresh Desktop v2 with single_card plan (default_range=all) hits 409 against cloud v1
      // narrowed to team [901]. Conflict refresh MUST drop single_card -> legacy, clear singleCardBaseGrants,
      // and hydrate [901] so the next confirmation preserves [901] instead of silently writing all.
      const r8cCloud = makeCloudGrantStore()
      const r8cKey = `dsh-preview-7-${SAMPLE_DST_EXT}\0${SAMPLE_DST_EXT}`
      const r8cDirV1 = makeTempDir('tds-r8c-v1-')
      const r8cDirV2 = makeTempDir('tds-r8c-v2-')
      const r8cV1 = await openWithBundle(r8cDirV1, { version: '1.0.0', manifest: r7bV1Manifest, appJs: 'console.log("r8c-v1")', cloudStore: r8cCloud })
      const r8cV2 = await openWithBundle(r8cDirV2, {
        version: '2.0.0',
        manifest: r7bV2Manifest,
        appJs: 'console.log("r8c-v2")',
        cloudStore: r8cCloud,
        openPolicy: {
          policy_version: 'v2',
          mode: 'single_card',
          reason: 'team_single_card',
          redline_safe: true,
        },
      })
      try {
        await r8cV1.rt.confirmGrants({
          sessionId: r8cV1.sessionId,
          grants: [{ scope: 'storage:team', range: 'selected_teams', allowed_team_ids: [901] }],
        })
        const beforeConflict = r8cV2.rt.getSessionSummary(r8cV2.sessionId)!
        expect(beforeConflict.openPlanMode).toBe('single_card')
        expect(beforeConflict.singleCardBaseGrants).toEqual([{ scope: 'storage:team', range: 'all' }])
        await expect(r8cV2.rt.confirmGrants({
          sessionId: r8cV2.sessionId,
          grants: beforeConflict.singleCardBaseGrants ?? [],
          expectedGrantRevision: beforeConflict.grantRevision,
        })).rejects.toMatchObject({ code: 'grant_conflict', status: 409 })
        const afterConflict = r8cV2.rt.getSessionSummary(r8cV2.sessionId)!
        expect(afterConflict.openPlanMode).toBe('legacy')
        expect(afterConflict.singleCardBaseGrants).toBeUndefined()
        expect(afterConflict.grantedPermissions).toEqual([
          { scope: 'storage:team', range: 'selected_teams', allowed_team_ids: [901] },
        ])
        await r8cV2.rt.confirmGrants({
          sessionId: r8cV2.sessionId,
          grants: afterConflict.grantedPermissions,
          expectedGrantRevision: afterConflict.grantRevision,
        })
        expect(r8cCloud.rows.get(r8cKey)?.version).toBe('2.0.0')
        expect(r8cCloud.rows.get(r8cKey)?.grants).toEqual([
          { scope: 'storage:team', range: 'selected_teams', allowed_team_ids: [901] },
        ])
      } finally {
        r8cV1.rt.close()
        r8cV2.rt.close()
      }

      // R9-001: First-install single_card MUST NOT write `storage:team=all` when cloud already holds
      // an active empty-grants record (user opted out of optional storage:team) or matching-baseline record.
      const r9aManifest = makeValidManifest({
        version: '1.0.0',
        permissions: [
          { scope: 'storage:team', required: false, default_range: 'all', reason: '可选团队共享' },
        ],
      })
      const r9aCloud = makeCloudGrantStore()
      const r9aKey = `dsh-preview-7-${SAMPLE_DST_EXT}\0${SAMPLE_DST_EXT}`
      const r9aDevA = await openWithBundle(makeTempDir('tds-r9a-a-'), { version: '1.0.0', manifest: r9aManifest, appJs: 'console.log("r9a")', cloudStore: r9aCloud })
      const r9aDevB = await openWithBundle(makeTempDir('tds-r9a-b-'), {
        version: '1.0.0',
        manifest: r9aManifest,
        appJs: 'console.log("r9a")',
        cloudStore: r9aCloud,
        openPolicy: {
          policy_version: 'v2',
          mode: 'single_card',
          reason: 'team_single_card',
          redline_safe: true,
        },
      })
      try {
        // Device A turns OFF optional storage:team -> active cloud record with grants: []
        await r9aDevA.rt.confirmGrants({ sessionId: r9aDevA.sessionId, grants: [] })
        expect(r9aCloud.rows.get(r9aKey)?.grants).toEqual([])
        const bBefore = r9aDevB.rt.getSessionSummary(r9aDevB.sessionId)!
        expect(bBefore.openPlanMode).toBe('single_card')
        expect(bBefore.singleCardBaseGrants).toEqual([{ scope: 'storage:team', range: 'all' }])
        await expect(r9aDevB.rt.confirmGrants({
          sessionId: r9aDevB.sessionId,
          grants: bBefore.singleCardBaseGrants ?? [],
          expectedGrantRevision: bBefore.grantRevision,
        })).rejects.toMatchObject({ code: 'grant_conflict', status: 409 })
        // Cloud MUST remain empty (storage:team stays OFF) and Dev B drops single_card -> legacy
        expect(r9aCloud.rows.get(r9aKey)?.grants).toEqual([])
        expect(r9aCloud.rows.get(r9aKey)?.grant_revision).toBe(1)
        const bAfter = r9aDevB.rt.getSessionSummary(r9aDevB.sessionId)!
        expect(bAfter.openPlanMode).toBe('legacy')
        expect(bAfter.singleCardBaseGrants).toBeUndefined()
        expect(bAfter.grantedPermissions).toEqual([])
      } finally {
        r9aDevA.rt.close()
        r9aDevB.rt.close()
      }

      // R9-002: Public community one_time_social with permissions switches to legacy on 409 (preserving
      // optional grants & allowing required grants to confirm), while zero-permission public notice stays one_time_social.
      const r9bCases = [
        {
          label: 'optional-perm',
          perms: [{ scope: 'storage:private', required: false, default_range: 'created_by_app', reason: '保存个人数据' }],
          cloudGrants: [{ scope: 'storage:private', range: 'created_by_app' }],
          expectLegacyAfter409: true,
        },
        {
          label: 'required-perm',
          perms: [{ scope: 'storage:private', required: true, default_range: 'created_by_app', reason: '必需本地存储' }],
          cloudGrants: [{ scope: 'storage:private', range: 'created_by_app' }],
          expectLegacyAfter409: true,
        },
        {
          label: 'zero-perm',
          perms: [] as Array<{ scope: string; required: boolean; default_range: string; reason: string }>,
          cloudGrants: [] as Array<{ scope: string; range: string }>,
          expectLegacyAfter409: false,
        },
      ]
      for (const tc of r9bCases) {
        const tcCloud = makeCloudGrantStore()
        const tcKey = `dsh-preview-7-${SAMPLE_DST_EXT}\0${SAMPLE_DST_EXT}`
        const mV1 = { ...makeValidManifest({ version: '1.0.0', permissions: tc.perms }), team_data_mounts: undefined }
        const mV2 = { ...makeValidManifest({ version: '2.0.0', permissions: tc.perms }), team_data_mounts: undefined }
        const b1 = r8bSignBundle('1.0.0', mV1, `console.log("r9b-${tc.label}-v1")`)
        const b2 = r8bSignBundle('2.0.0', mV2, `console.log("r9b-${tc.label}-v2")`)
        const makeSocialRt = (bundle: typeof b1, dir: string, includePolicy: boolean) => new ArkmeDesktopMiniAppRuntime({
          webPort: 4173,
          environment: 'test',
          cacheDirectory: dir,
          currentUserId: async () => 7,
          trustedSigningKeys: { [keyId]: rawPubKey },
          fetchImpl: (async () => new Response(new Uint8Array(bundle.packed.zipBytes), { status: 200 })) as unknown as typeof fetch,
          extensionPost: async <T>(p: string, body: Record<string, unknown>) => {
            if (p === '/api/v1/extensions/resolve-install') {
              return {
                extension_id: SAMPLE_DST_EXT,
                version: bundle.version,
                artifact_kind: 'arkme-miniapp',
                artifact_url: `https://cdn.example.test/${bundle.version}.zip`,
                artifact_sha256: bundle.packed.artifactSha256,
                manifest_sha256: bundle.packed.manifestSha256,
                published_at: r8bPublishedAt,
                signing_key_id: keyId,
                signature: bundle.sig,
                visibility: 'public',
                first_party_official: false,
                ...(includePolicy ? {
                  open_policy: {
                    policy_version: 'v2',
                    mode: 'direct_auto',
                    reason: 'public_l1_sandbox',
                    redline_safe: true,
                    auto_grants: tc.cloudGrants,
                  },
                } : {}),
              } as T
            }
            return tcCloud.handle(p, body) as T
          },
        })
        const rt1 = makeSocialRt(b1, makeTempDir(`tds-r9b-${tc.label}-1-`), false)
        const rt2 = makeSocialRt(b2, makeTempDir(`tds-r9b-${tc.label}-2-`), true)
        try {
          const s1 = await rt1.openCloud({ extensionId: SAMPLE_DST_EXT })
          await rt1.confirmGrants({ sessionId: s1.sessionId, grants: tc.cloudGrants as never, acknowledgePublicSocial: true })
          const s2 = await rt2.openCloud({ extensionId: SAMPLE_DST_EXT })
          expect(s2.openPlanMode).toBe('one_time_social')
          if (tc.expectLegacyAfter409) {
            await expect(rt2.confirmGrants({
              sessionId: s2.sessionId,
              grants: s2.singleCardBaseGrants ?? [],
              acknowledgePublicSocial: true,
              expectedGrantRevision: s2.grantRevision,
            })).rejects.toMatchObject({ code: 'grant_conflict', status: 409 })
            const s2After = rt2.getSessionSummary(s2.sessionId)!
            expect(s2After.openPlanMode).toBe('legacy')
            expect(s2After.singleCardBaseGrants).toBeUndefined()
            expect(s2After.grantedPermissions).toEqual(tc.cloudGrants)
            const confirmed = await rt2.confirmGrants({
              sessionId: s2.sessionId,
              grants: s2After.grantedPermissions,
              acknowledgePublicSocial: true,
              expectedGrantRevision: s2After.grantRevision,
            })
            expect(confirmed.grantsConfirmed).toBe(true)
            expect(tcCloud.rows.get(tcKey)?.version).toBe('2.0.0')
            expect(tcCloud.rows.get(tcKey)?.grants).toEqual(tc.cloudGrants)
          } else {
            // Zero-permission public notice completes cleanly without dropping one_time_social
            const confirmed = await rt2.confirmGrants({
              sessionId: s2.sessionId,
              grants: s2.singleCardBaseGrants ?? [],
              acknowledgePublicSocial: true,
              expectedGrantRevision: s2.grantRevision,
            })
            expect(confirmed.grantsConfirmed).toBe(true)
            expect(tcCloud.rows.get(tcKey)?.version).toBe('2.0.0')
          }
        } finally {
          rt1.close()
          rt2.close()
        }
      }

      // 2) Cold-reopened v1 (separate stale cache dir) toggles notification:send -> preflight sees cloud v2 mismatch -> MUST NOT write v1
      const r7bDirColdV1 = makeTempDir('tds-r7b-cold-v1-')
      const r7bSeedCold = await openWithBundle(r7bDirColdV1, { version: '1.0.0', manifest: r7bV1Manifest, appJs: 'console.log("r7b-v1")', cloudStore: makeCloudGrantStore() })
      await r7bSeedCold.rt.confirmGrants({ sessionId: r7bSeedCold.sessionId, grants: [{ scope: 'storage:team', range: 'all' }] })
      r7bSeedCold.rt.close()
      r7bColdV1 = await openWithBundle(r7bDirColdV1, { version: '1.0.0', manifest: r7bV1Manifest, appJs: 'console.log("r7b-v1")', cloudStore: r7bCloud })
      await expect(r7bColdV1.rt.confirmGrants({
        sessionId: r7bColdV1.sessionId,
        toggle: { scope: 'notification:send', enabled: true },
      })).rejects.toMatchObject({ code: 'grant_conflict', status: 409 })
      expect(r7bCloud.rows.get(r7bKey)).toEqual(v2CloudSnapshot)

      // 3) Cold-reopened v1 submits identical full-form grants -> MUST NOT downgrade v2 back to v1
      const r7bDirColdV1Form = makeTempDir('tds-r7b-cold-v1-form-')
      const r7bSeedForm = await openWithBundle(r7bDirColdV1Form, { version: '1.0.0', manifest: r7bV1Manifest, appJs: 'console.log("r7b-v1")', cloudStore: makeCloudGrantStore() })
      await r7bSeedForm.rt.confirmGrants({ sessionId: r7bSeedForm.sessionId, grants: [{ scope: 'storage:team', range: 'all' }] })
      r7bSeedForm.rt.close()
      r7bColdV1.rt.close()
      r7bColdV1 = await openWithBundle(r7bDirColdV1Form, { version: '1.0.0', manifest: r7bV1Manifest, appJs: 'console.log("r7b-v1")', cloudStore: r7bCloud })
      await expect(r7bColdV1.rt.confirmGrants({
        sessionId: r7bColdV1.sessionId,
        grants: [{ scope: 'storage:team', range: 'all' }],
      })).rejects.toMatchObject({ code: 'grant_conflict', status: 409 })
      expect(r7bCloud.rows.get(r7bKey)).toEqual(v2CloudSnapshot)
    } finally {
      r7bRunningV1.rt.close()
      r7bDevBV2.rt.close()
      r7bColdV1?.rt.close()
    }

    // External grants-v1.json update is picked up on next ensurePersistedGrantsLoaded() check
    const rtCheck = new ArkmeDesktopMiniAppRuntime({
      webPort: 4173,
      environment: 'test',
      cacheDirectory: sharedState,
      currentUserId: async () => 7,
      extensionPost: async <T>() => ({} as T),
    })
    try {
      const storePath = (rtCheck as unknown as { grantsStorePath: () => string }).grantsStorePath()
      const canonicalId = `dsh-preview-7-${SAMPLE_DST_EXT}`
      const extHash = 'a'.repeat(64)
      ;(rtCheck as unknown as { ensurePersistedGrantsLoaded: () => void }).ensurePersistedGrantsLoaded()
      const { mkdirSync } = await import('node:fs')
      mkdirSync(path.dirname(storePath), { recursive: true })
      writeFileSync(storePath, JSON.stringify({
        schemaVersion: 1,
        entries: {
          [canonicalId]: {
            installationId: canonicalId,
            extensionId: SAMPLE_DST_EXT,
            version: '3.0.0',
            webSha256: extHash,
            grants: [{ scope: 'storage:team', range: 'selected_teams', allowed_team_ids: [901] }],
            updatedAt: Date.now(),
          },
        },
        publicSocialAckUserIds: [],
      }))
      ;(rtCheck as unknown as { ensurePersistedGrantsLoaded: () => void }).ensurePersistedGrantsLoaded()
      const loaded = (rtCheck as unknown as { persistedGrants: Map<string, { version: string; webSha256: string }> }).persistedGrants.get(canonicalId)
      expect(loaded?.version).toBe('3.0.0')
      expect(loaded?.webSha256).toBe(extHash)
    } finally {
      rtCheck.close()
    }
  })
})
