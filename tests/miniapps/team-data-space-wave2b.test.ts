// @vitest-environment jsdom
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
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

    // reserved 'default', duplicate mount_key, label > 40, bad suggested_slug, attendance_devices, non-read access
    for (const badMount of [
      [{ mount_key: 'default', label: 'A', collections: [{ name: 'c1', access: 'read' }] }],
      [
        { mount_key: 'dup_slot', label: 'A', collections: [{ name: 'c1', access: 'read' }] },
        { mount_key: 'dup_slot', label: 'B', collections: [{ name: 'c2', access: 'read' }] },
      ],
      [{ mount_key: 'ok_slot', label: 'x'.repeat(41), collections: [{ name: 'c1', access: 'read' }] }],
      [{ mount_key: 'ok_slot', label: 'A', suggested_slug: 'BAD SLUG', collections: [{ name: 'c1', access: 'read' }] }],
      [{ mount_key: 'ok_slot', label: 'A', collections: [{ name: 'attendance_devices', access: 'read' }] }],
      [{ mount_key: 'ok_slot', label: 'A', collections: [{ name: 'c1', access: 'write' }] }],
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

    // Code detection + directory bridge floor
    expect(extractMiniAppScopesFromCode('window.mp.teamCollection.listMounts({ team_id: 1 })')).toContain('storage:team')
    const bundleDir = makeTempDir('tds-w2b-bundle-')
    createMinimalBundle(bundleDir, {
      ...makeValidManifest({ min_bridge_version: '2.14.0' }),
      team_data_mounts: undefined,
    }, 'window.mp.teamCollection.listMounts({ team_id: 1 });')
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
      const cloudSession = {
        sessionId: 's_cloud',
        installationId: 'inst_1',
        extensionId: SAMPLE_DST_EXT,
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
      })
      const mountsReq = extCalls.find(c => c.path === '/api/v1/miniapps/team-collection/mounts')!
      expect(mountsReq.headers).toEqual({ 'X-Arkme-MiniApp-Bridge': '1' })
      expect(mountsReq.body).toEqual({
        installation_id: 'inst_1',
        extension_id: SAMPLE_DST_EXT,
        team_id: 101,
      })

      await handleTeamCollectionMethod(storageHost, cloudSession, 'mp.teamCollection.sync', 101, {
        team_id: 101,
        mount: 'attendance_src',
        acl_version: 'acl_v1',
        collection: 'checkin_rules',
        since_seq: 0,
        OWNER_KEY: 'evil',
      })
      const syncReq = extCalls.find(c => c.path === '/api/v1/miniapps/team-collection/sync')!
      expect(syncReq.body.mount).toBe('attendance_src')
      expect(syncReq.body.acl_version).toBe('acl_v1')
      expect(syncReq.body.OWNER_KEY).toBeUndefined()
      expect(syncReq.body.installation_id).toBe('inst_1')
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

    // 1. Single Host Owner rejects write grants and strips raw fields
    const owner = createTeamDataSpaceHostOwner({ resolveTeamRefs, client: cloudClient })
    await expect(owner.grantBinding({
      teamRef: 'teamref_ok',
      spaceId: SAMPLE_SPACE_ID,
      extensionId: SAMPLE_DST_EXT,
      mountKey: 'attendance_src',
      collectionGrants: { checkin_rules: { read: true, write: true } },
    })).rejects.toMatchObject({ code: 'team-data-space-mount-read-only' })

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
})
