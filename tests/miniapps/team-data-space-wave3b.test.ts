// @vitest-environment jsdom
import { mkdtempSync, rmSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { act, createElement } from 'react'
import { createRoot } from 'react-dom/client'
import { afterEach, describe, expect, it, vi } from 'vitest'
import * as clientApi from '../../src/client/api.js'
import { TeamDataSpaceModal } from '../../src/client/team-phase1/TeamDataSpaceModal.js'
import { ArkmeCloudMarketClient } from '../../src/extensions/cloud-market-client.js'
import { createTeamDataSpaceHostOwner, sanitizeCollectionGrants } from '../../src/extensions/team-data-spaces.js'
import type { ArkmeTeamDataSpaceBindingWire, ArkmeTeamDataSpaceWire } from '../../src/extensions/types.js'
import { extensionsMiniAppsRemoteHostRoutes } from '../../src/host-routes/extensions-miniapps-remote.js'
import type { HostRouteContext } from '../../src/host-routes/types.js'
import {
  buildDesktopBridgeScript,
} from '../../src/miniapps/desktop-runtime.js'
import { handleTeamCollectionMethod, mapTeamCollectionError } from '../../src/miniapps/desktop-runtime/bridge-storage.js'
import { verifyMiniAppSDKTypesUpToDate } from '../../src/miniapps/openapi-sync.js'
import { buildServerContractManifest } from '../../src/miniapps/publisher.js'
import { createMiniAppSDK } from '../../src/miniapps/sdk-runtime.js'
import type { MiniAppManifestV0 } from '../../src/miniapps/types.js'
import { extractMiniAppScopesFromCode, validateMiniAppManifest } from '../../src/miniapps/validator.js'
import { ArkmeUpstreamResponseError } from '../../src/services/service.js'
import { registerArkmeMiniAppTools } from '../../src/tools/miniapps/index.js'

const tempDirs: string[] = []
function makeTempDir(prefix: string): string {
  const dir = mkdtempSync(path.join(os.tmpdir(), prefix))
  tempDirs.push(dir)
  return dir
}

afterEach(() => {
  while (tempDirs.length > 0) rmSync(tempDirs.pop()!, { recursive: true, force: true })
  vi.restoreAllMocks()
})

const SRC_EXT = 'mp-11111111111111111111111111111111'
const DST_EXT = 'mp-22222222222222222222222222222222'
const SPACE_ID = 'tds_aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa'
const BINDING_ID = 'tdsb_bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb'

function makeManifest(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    format: 'arkme-miniapp',
    format_version: 2,
    name: '考勤协作扩展',
    version: '2.0.0',
    min_bridge_version: '2.15.0',
    description: '支持受控写入与考勤动作透传',
    entry: 'index.html',
    icon: 'icon.png',
    permissions: [
      { scope: 'storage:team', required: true, default_range: 'selected_teams', reason: '挂载团队共享数据空间' },
    ],
    team_data_mounts: [
      {
        mount_key: 'attendance_src',
        label: '考勤空间',
        suggested_slug: 'attendance-core',
        collections: [
          { name: 'checkin_rules', access: 'read_write', delete: true, future_flag: 'keep-me' },
          {
            name: 'attendance_punches',
            access: 'write',
            actions: ['attendance:punch', 'attendance:wifi-check', 'attendance:remind', 'future:custom_action'],
          },
          {
            name: 'ext_notes',
            access: 'read_write',
            create_if_absent: true,
            initial_policy: { write_policy: 'creator_or_admin', delete_policy: 'creator_or_admin', visibility_mode: 'team_all' },
          },
        ],
      },
    ],
    allowed_external_urls: [],
    ...overrides,
  }
}

const SAMPLE_SPACE_W3: ArkmeTeamDataSpaceWire = {
  space_id: SPACE_ID,
  team_id: 901,
  team_epoch: 5,
  slug: 'attendance-core',
  display_name: '考勤核心数据',
  backing_namespace_key: 'secret_ns_never_leak',
  source_extension_id: SRC_EXT,
  schema_version: 2,
  policy_revision: 7,
  status: 'active',
  collection_names: ['checkin_rules', 'attendance_punches'],
  grantable_collections: [
    {
      name: 'checkin_rules',
      can_grant_read: true,
      can_grant_write: true,
      can_grant_delete: true,
      write_policy: 'admin_only',
      delete_policy: 'admin_only',
      visibility_mode: 'team_all',
      mountable: true,
      write_enabled_in_env: true,
    },
    {
      name: 'attendance_punches',
      can_grant_read: true,
      can_grant_write: false,
      can_grant_delete: false,
      available_actions: ['attendance:punch', 'attendance:wifi-check', 'attendance:remind'],
      write_policy: 'admin_only',
      delete_policy: 'admin_only',
      visibility_mode: 'participants',
      server_only_write: true,
      mountable: true,
      write_enabled_in_env: true,
    },
  ],
  created_by_user_id: 777,
  created_at: 1700000000000,
  updated_at: 1700000005000,
}

const SAMPLE_BINDING_W3: ArkmeTeamDataSpaceBindingWire = {
  binding_id: BINDING_ID,
  team_id: 901,
  team_epoch: 5,
  space_id: SPACE_ID,
  extension_id: DST_EXT,
  mount_key: 'attendance_src',
  collection_grants: {
    checkin_rules: { read: true, extra: { note: 'col-keep', nested: { a: 1 } } },
  },
  binding_revision: 3,
  status: 'active',
  granted_by_user_id: 777,
  extra: { ticket: 'REQ-42', meta: { source: 'admin-ui' } },
  created_at: 1700000010000,
  updated_at: 1700000010000,
}

describe('Team Data Space Wave 3B', () => {
  it('relaxes manifest team_data_mounts validation to format-only & preserves unknown fields + keeps SDK DTS synced', () => {
    expect(verifyMiniAppSDKTypesUpToDate().ok).toBe(true)

    const valid = makeManifest()
    expect(validateMiniAppManifest(valid).errors).toEqual([])
    const contract = buildServerContractManifest(valid as unknown as MiniAppManifestV0)
    expect(contract.team_data_mounts).toEqual(valid.team_data_mounts)

    // Future snake_case access passes locally for backend authoritative check
    expect(validateMiniAppManifest(makeManifest({
      team_data_mounts: [{
        mount_key: 'ext_slot',
        label: '未来权限测试',
        collections: [{ name: 'c1', access: 'append_only', actions: ['domain:do_thing'] }],
      }],
    })).errors).toEqual([])

    // Invalid formats fail locally
    for (const badCol of [
      { name: 'c1', access: '' },
      { name: 'c1', access: 'READ' },
      { name: 'c1', access: 'bad access!' },
      { name: 'c1', access: 'read', delete: 'yes' },
      { name: 'c1', access: 'read', actions: 'attendance:punch' },
      { name: 'c1', access: 'read', actions: ['BAD ACTION'] },
      { name: 'c1', access: 'read', actions: Array.from({ length: 17 }, (_, i) => `a:b_${i}`) },
      { name: 'c1', access: 'read', create_if_absent: 'true' },
      { name: 'c1', access: 'read', initial_policy: ['bad'] },
    ]) {
      const res = validateMiniAppManifest(makeManifest({
        team_data_mounts: [{ mount_key: 'ok_slot', label: 'A', collections: [badCol] }],
      }))
      expect(res.errors.some(e => e.code === 'manifest_team_data_mounts_invalid')).toBe(true)
    }

    // Scope detection recognizes new attendance methods
    expect(extractMiniAppScopesFromCode('window.mp.teamCollection.attendanceWifiCheck({ team_id: 1 })')).toContain('storage:team')
    expect(extractMiniAppScopesFromCode("window.mp['teamCollection']['attendancePunch']({ team_id: 1, punch_type: 'wifi' })")).toContain('storage:team')
  })

  it('maps ArkmeUpstreamResponseError responseData (409 version_conflict meta & Wave 3A codes) without leaking extras', () => {
    const conflictErr = new ArkmeUpstreamResponseError(
      'version_conflict',
      '共享数据已被其他人更新，请刷新后重试',
      false,
      409,
      {
        error_code: 'version_conflict',
        collection: 'checkin_rules',
        doc_id: 'rule_1',
        expected_version: 2,
        current_version: 3,
        internal_secret: 'must-not-leak',
      },
    )
    expect(mapTeamCollectionError(conflictErr)).toEqual({
      code: 'version_conflict',
      message: '共享数据已被其他人更新，请刷新后重试',
      meta: {
        collection: 'checkin_rules',
        doc_id: 'rule_1',
        expected_version: 2,
        current_version: 3,
      },
    })

    for (const code of [
      'team_data_space_write_disabled',
      'team_data_space_mount_write_denied',
      'team_data_space_mount_action_denied',
      'team_data_space_mount_collection_reserved',
      'team_data_space_binding_revision_conflict',
      'team_data_space_collection_conflict',
      'team_data_space_collection_limit_exceeded',
      'team_data_space_policy_revision_conflict',
      'team_data_space_future_new_code',
    ]) {
      expect(mapTeamCollectionError(new ArkmeUpstreamResponseError(code, 'msg', false, 409, { error_code: code })).code).toBe(code)
    }
  })

  it('forwards optional mount + artifact headers for all 3 attendance actions, keeps auto-punch exclusive, and removes local preview read-only block', async () => {
    const calls: Array<{ path: string; body: Record<string, unknown>; headers?: Record<string, string> }> = []
    const sha = 'cafebabe'.repeat(8)
    const dir = makeTempDir('tds-w3b-storage-')
    const storageHost = {
      options: {
        extensionPost: async <T>(p: string, body: Record<string, unknown>, _sig?: AbortSignal, opts?: { headers?: Record<string, string> }) => {
          calls.push({ path: p, body, ...(opts?.headers ? { headers: opts.headers } : {}) })
          return { ok: true } as T
        },
      },
      sessions: new Map(),
      localTeamCollections: new Map(),
    }
    const cloudSession = {
      sessionId: 'sc3',
      installationId: 'inst_3',
      extensionId: DST_EXT,
      userId: 1,
      version: '2.1.0',
      webSha256: sha.toUpperCase(),
      storageSchemaVersion: 2,
      rootDir: dir,
    } as never

    await handleTeamCollectionMethod(storageHost, cloudSession, 'mp.teamCollection.attendanceWifiCheck', 101, {
      team_id: 101,
      mount: 'attendance_src',
      wifi_bssid: '00:11:22:33:44:55',
      wifi_ssid: 'Office-WiFi',
      client_version: '9.9.9',
      extra_drop: true,
    })
    await handleTeamCollectionMethod(storageHost, cloudSession, 'mp.teamCollection.attendancePunch', 101, {
      team_id: 101,
      mount: 'attendance_src',
      punch_type: 'wifi',
      direction: 'in',
      note: '上班打卡',
      native_location: { latitude: 30.2, longitude: 120.1, mock_status: 'none' },
      wifi_bssid: '00:11:22:33:44:55',
      wifi_ssid: 'Office-WiFi',
      idempotency_key: 'idem-12345678',
      client_web_sha256: 'spoofed',
    })
    await handleTeamCollectionMethod(storageHost, cloudSession, 'mp.teamCollection.upsert', 101, {
      team_id: 101,
      mount: 'attendance_src',
      items: [{ collection: 'checkin_rules', doc_id: 'd1', payload: { ok: true } }],
    })
    await handleTeamCollectionMethod(storageHost, cloudSession, 'mp.teamCollection.delete', 101, {
      team_id: 101,
      mount: 'attendance_src',
      items: [{ collection: 'checkin_rules', doc_id: 'd1' }],
    })
    await handleTeamCollectionMethod(storageHost, cloudSession, 'mp.teamCollection.upsert', 101, {
      team_id: 101,
      items: [{ collection: 'checkin_rules', doc_id: 'd2', payload: { ok: true } }],
    })
    await handleTeamCollectionMethod(storageHost, cloudSession, 'mp.teamCollection.attendanceRemind', 101, {
      team_id: 101,
      mount: 'attendance_src',
      target_user_id: 2,
      date: '2026-12-31',
      slot: 'in',
    })

    const expectedHeaders = {
      'X-Arkme-MiniApp-Bridge': '1',
      'X-Arkme-MiniApp-Version': '2.1.0',
      'X-Arkme-MiniApp-Web-SHA256': sha,
    }
    expect(calls).toEqual([
      {
        path: '/api/v1/miniapps/team-collection/attendance/wifi-check',
        headers: expectedHeaders,
        body: { installation_id: 'inst_3', extension_id: DST_EXT, team_id: 101, mount: 'attendance_src' },
      },
      {
        path: '/api/v1/miniapps/team-collection/attendance/punch',
        headers: expectedHeaders,
        body: {
          installation_id: 'inst_3',
          extension_id: DST_EXT,
          team_id: 101,
          mount: 'attendance_src',
          punch_type: 'wifi',
          direction: 'in',
          note: '上班打卡',
          idempotency_key: 'idem-12345678',
        },
      },
      {
        path: '/api/v1/miniapps/team-collection/upsert',
        headers: expectedHeaders,
        body: {
          installation_id: 'inst_3',
          extension_id: DST_EXT,
          team_id: 101,
          mount: 'attendance_src',
          items: [{ collection: 'checkin_rules', doc_id: 'd1', payload: { ok: true } }],
        },
      },
      {
        path: '/api/v1/miniapps/team-collection/delete',
        headers: expectedHeaders,
        body: {
          installation_id: 'inst_3',
          extension_id: DST_EXT,
          team_id: 101,
          mount: 'attendance_src',
          items: [{ collection: 'checkin_rules', doc_id: 'd1' }],
        },
      },
      {
        path: '/api/v1/miniapps/team-collection/upsert',
        headers: expectedHeaders,
        body: {
          installation_id: 'inst_3',
          extension_id: DST_EXT,
          team_id: 101,
          items: [{ collection: 'checkin_rules', doc_id: 'd2', payload: { ok: true } }],
          client_schema_version: 2,
        },
      },
      {
        path: '/api/v1/miniapps/team-collection/attendance/remind',
        headers: expectedHeaders,
        body: {
          installation_id: 'inst_3',
          extension_id: DST_EXT,
          team_id: 101,
          mount: 'attendance_src',
          target_user_id: 2,
          date: '2026-12-31',
          slot: 'in',
        },
      },
    ])

    // Reject reserved mount 'default' and keep auto-punch completely absent
    await expect(handleTeamCollectionMethod(storageHost, cloudSession, 'mp.teamCollection.attendancePunch', 101, {
      team_id: 101,
      mount: 'default',
      punch_type: 'wifi',
    })).rejects.toMatchObject({ code: 'invalid_request' })
    await expect(handleTeamCollectionMethod(storageHost, cloudSession, 'mp.teamCollection.attendanceAutoPunch', 101, {
      team_id: 101,
      mount: 'attendance_src',
    })).rejects.toMatchObject({ code: 'invalid_request' })

    // Verify bridge script & SDK expose the 3 attendance methods and NEVER autoPunch
    const script = buildDesktopBridgeScript({ sessionId: 's', extensionId: DST_EXT, version: '2.0.0', name: 'W3', grantedPermissions: ['storage:team'] })
    expect(script).toContain('attendanceWifiCheck')
    expect(script).toContain('attendancePunch')
    expect(script).toContain('attendanceRemind')
    expect(script).not.toMatch(/autoPunch|auto-punch/)
    const sdk = createMiniAppSDK({
      send: () => {},
      onReceive: () => () => {},
    }) as unknown as { teamCollection?: Record<string, unknown> }
    expect(typeof sdk.teamCollection?.attendanceWifiCheck).toBe('function')
    expect(typeof sdk.teamCollection?.attendancePunch).toBe('function')
    expect(typeof sdk.teamCollection?.attendanceRemind).toBe('function')
    expect(sdk.teamCollection?.autoPunch).toBeUndefined()

    // Local preview: mounted write no longer returns team_data_space_mount_read_only
    const localSession = { sessionId: 'sl', installationId: '', extensionId: '', storageSchemaVersion: 1, rootDir: dir } as never
    await expect(handleTeamCollectionMethod(storageHost, localSession, 'mp.teamCollection.upsert', 101, {
      team_id: 101,
      mount: 'attendance_src',
      items: [{ collection: 'checkin_rules', doc_id: 'd1', payload: {} }],
    })).rejects.toMatchObject({ code: 'team_data_space_mount_not_bound' })
    await expect(handleTeamCollectionMethod(storageHost, localSession, 'mp.teamCollection.attendanceWifiCheck', 101, {
      team_id: 101,
      mount: 'attendance_src',
    })).rejects.toMatchObject({ code: 'upstream_unavailable' })
  })

  it('projects grantable_collections, round-trips extra & expected_binding_revision across owner/routes/tools', async () => {
    const sent: Array<{ path: string; body: Record<string, unknown> }> = []
    const fakePost = async <T>(p: string, body: Record<string, unknown>) => {
      sent.push({ path: p, body })
      if (p.endsWith('/list')) return { team_id: 901, can_manage_team: true, items: [SAMPLE_SPACE_W3], has_more: false } as T
      if (p.endsWith('/bindings/grant')) return { team_id: 901, created: false, binding: SAMPLE_BINDING_W3 } as T
      return {} as T
    }
    const cloudClient = new ArkmeCloudMarketClient(fakePost)
    const resolveTeamRefs = async () => ({ teamIds: [901] })
    const owner = createTeamDataSpaceHostOwner({ resolveTeamRefs, client: cloudClient })

    const listed = await owner.list({ teamRef: 'teamref_ok' })
    expect(listed.items[0]?.grantable_collections).toHaveLength(2)
    expect(JSON.stringify(listed)).not.toContain('secret_ns_never_leak')
    expect(JSON.stringify(listed)).not.toContain('901')

    // sanitizeCollectionGrants allows write/delete/actions/extra & strips prototype keys
    const sanitized = sanitizeCollectionGrants({
      checkin_rules: {
        read: true,
        write: true,
        delete: true,
        extra: JSON.parse('{"keep":1,"__proto__":{"polluted":true}}'),
      },
      attendance_punches: {
        actions: ['attendance:punch', 'attendance:punch', 'future:act'],
      },
    })
    expect(sanitized.checkin_rules).toEqual({ read: true, write: true, delete: true, extra: { keep: 1 } })
    expect(sanitized.attendance_punches).toEqual({ actions: ['attendance:punch', 'future:act'] })

    const routeRes = await extensionsMiniAppsRemoteHostRoutes['miniapps.team.data-spaces.bindings.grant']!({
      params: {
        teamRef: 'teamref_ok',
        spaceId: SPACE_ID,
        extensionId: DST_EXT,
        mountKey: 'attendance_src',
        expectedBindingRevision: 3,
        extra: { ticket: 'REQ-42' },
        collectionGrants: {
          checkin_rules: { read: true, write: true, extra: { note: 'col-keep' } },
          attendance_punches: { actions: ['attendance:punch'] },
        },
      },
      service: { resolveMiniAppTeamGrantRefs: resolveTeamRefs },
      cloudMarketClient: cloudClient,
      requestSignal: undefined,
    } as unknown as HostRouteContext) as { binding: { extra?: Record<string, unknown>; collection_grants: Record<string, { extra?: Record<string, unknown> }> } }

    expect(sent.find(c => c.path.endsWith('/bindings/grant'))?.body).toMatchObject({
      expected_binding_revision: 3,
      extra: { ticket: 'REQ-42' },
      collection_grants: {
        checkin_rules: { read: true, write: true, extra: { note: 'col-keep' } },
        attendance_punches: { actions: ['attendance:punch'] },
      },
    })
    expect(routeRes.binding.extra).toEqual({ ticket: 'REQ-42', meta: { source: 'admin-ui' } })
    expect(routeRes.binding.collection_grants.checkin_rules?.extra).toEqual({ note: 'col-keep', nested: { a: 1 } })

    // Invalid expectedBindingRevision rejected
    await expect(owner.grantBinding({
      teamRef: 'teamref_ok',
      spaceId: SPACE_ID,
      extensionId: DST_EXT,
      mountKey: 'attendance_src',
      expectedBindingRevision: -1,
      collectionGrants: { checkin_rules: { read: true } },
    })).rejects.toMatchObject({ code: 'team-data-space-binding-revision-invalid' })

    // Tool requires confirmation summarizing write/actions
    const registered = new Map<string, { execute: (args: Record<string, unknown>, exec: Record<string, unknown>) => Promise<unknown> }>()
    registerArkmeMiniAppTools(
      { systemPrompt: { section: () => {} }, tools: { register: (t: { name: string; execute: (args: Record<string, unknown>, exec: Record<string, unknown>) => Promise<unknown> }) => { registered.set(t.name, t) } }, on: () => {} } as never,
      fakePost,
      'full',
      fetch,
      undefined,
      undefined,
      undefined,
      { resolveTeamRefs },
    )
    const confirmOut = JSON.parse(await registered.get('arkme_miniapp_team_data_spaces_binding_grant')!.execute(
      {
        team_ref: 'teamref_ok',
        space_id: SPACE_ID,
        extension_id: DST_EXT,
        mount_key: 'attendance_src',
        expected_binding_revision: 3,
        collection_grants_json: JSON.stringify({ checkin_rules: { read: true, write: true } }),
        extra_json: JSON.stringify({ ticket: 'REQ-42' }),
      },
      { agent: { id: 'a1', session: { id: 's1', header: { id: 's1' }, events: [] } }, callId: 'c1', rootCallId: 'r1' },
    ) as string) as { status: string; question: string }
    expect(confirmOut.status).toBe('confirmation_required')
    expect(confirmOut.question).toContain('write')
  })

  it('TeamDataSpaceModal renders grantable_collections dynamically, defaults write/delete/actions unchecked, confirms elevated grants, preserves extra, and auto-refreshes on 409 conflict', async () => {
    const prevActEnv = (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT
    ;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

    const listCalls: number[] = []
    const grantPayloads: Array<Record<string, unknown>> = []
    let failGrantWithConflict = true
    let bindingListMode: 'rev3' | 'rev4' | 'revoked' = 'rev3'
    const prodModeSpace = {
      ...SAMPLE_SPACE_W3,
      grantable_collections: SAMPLE_SPACE_W3.grantable_collections!.map(g => ({
        ...g,
        can_grant_write: false,
        can_grant_delete: false,
        available_actions: [],
        write_enabled_in_env: false,
      })),
    }
    let currentSpace = SAMPLE_SPACE_W3

    vi.spyOn(clientApi, 'callArkme').mockImplementation(async (op: string, params: Record<string, unknown> = {}) => {
      if (op === 'miniapps.team.data-spaces.list') {
        listCalls.push(Date.now())
        return {
          team_ref: 'teamref_ok',
          can_manage_team: true,
          items: [currentSpace],
          has_more: false,
        } as never
      }
      if (op === 'miniapps.team.data-spaces.bindings.list') {
        if (bindingListMode === 'revoked') {
          return { team_ref: 'teamref_ok', can_manage_team: true, items: [], has_more: false } as never
        }
        return {
          team_ref: 'teamref_ok',
          can_manage_team: true,
          items: [{
            binding_id: BINDING_ID,
            team_ref: 'teamref_ok',
            space_id: SPACE_ID,
            extension_id: DST_EXT,
            mount_key: 'attendance_src',
            collection_grants: bindingListMode === 'rev4'
              ? { checkin_rules: { read: true, write: true, extra: { note: 'col-rev4' } } }
              : { checkin_rules: { read: true, extra: { note: 'col-keep' } } },
            binding_revision: bindingListMode === 'rev4' ? 4 : 3,
            status: 'active',
            extra: bindingListMode === 'rev4' ? { ticket: 'REQ-99' } : { ticket: 'REQ-42' },
            created_at: 1,
            updated_at: 1,
          }],
          has_more: false,
        } as never
      }
      if (op === 'miniapps.team.data-spaces.bindings.grant') {
        grantPayloads.push(params)
        if (failGrantWithConflict) {
          failGrantWithConflict = false
          if (bindingListMode === 'rev3') bindingListMode = 'rev4'
          throw Object.assign(new Error('revision conflict'), {
            body: { code: 'team_data_space_binding_revision_conflict', message: '版本冲突' },
          })
        }
        return { team_ref: 'teamref_ok', created: false, binding: SAMPLE_BINDING_W3 } as never
      }
      return {} as never
    })

    const flush = async () => {
      await act(async () => { await new Promise(r => setTimeout(r, 20)) })
    }

    const container = document.createElement('div')
    document.body.appendChild(container)
    const root = createRoot(container)
    try {
      // 1. PROD write-disabled state renders cleanly without errors
      currentSpace = prodModeSpace
      await act(async () => {
        root.render(createElement(TeamDataSpaceModal, {
          accountKey: 'test:1',
          teamRef: 'teamref_ok',
          teamName: '测试团队',
          teamMiniApps: [],
          onClose: () => {},
        }))
      })
      await flush()
      await act(async () => {
        container.querySelector<HTMLButtonElement>('[data-team-data-space-open-grant="true"]')?.click()
      })
      expect(container.querySelector('[data-team-data-space-write-disabled-notice="true"]')).not.toBeNull()
      expect(container.querySelector<HTMLInputElement>('[data-grant-col="checkin_rules"][data-grant-perm="write"]')?.disabled).toBe(true)
      expect(container.querySelector<HTMLInputElement>('[data-grant-col="checkin_rules"][data-grant-perm="read"]')?.disabled).toBe(false)

      // 2. TEST write-enabled state: edit existing binding, check write/action -> secondary confirm -> CAS + extra -> 409 auto-refresh
      await act(async () => { root.unmount() })
      const root2 = createRoot(container)
      currentSpace = SAMPLE_SPACE_W3
      try {
        await act(async () => {
          root2.render(createElement(TeamDataSpaceModal, {
            accountKey: 'test:1',
            teamRef: 'teamref_ok',
            teamName: '测试团队',
            teamMiniApps: [],
            onClose: () => {},
          }))
        })
        await flush()
        await act(async () => {
          container.querySelector<HTMLButtonElement>(`[data-team-data-space-edit="${BINDING_ID}"]`)?.click()
        })
        // Defaults: write/delete/actions are unchecked
        expect(container.querySelector<HTMLInputElement>('[data-grant-col="checkin_rules"][data-grant-perm="write"]')?.checked).toBe(false)
        expect(container.querySelector<HTMLInputElement>('[data-grant-col="attendance_punches"][data-grant-action="attendance:punch"]')?.checked).toBe(false)
        expect(container.querySelector<HTMLInputElement>('[data-team-data-space-enable-new-col="true"]')?.checked).toBe(false)

        // Check write + action
        await act(async () => {
          container.querySelector<HTMLInputElement>('[data-grant-col="checkin_rules"][data-grant-perm="write"]')?.click()
          container.querySelector<HTMLInputElement>('[data-grant-col="attendance_punches"][data-grant-action="attendance:punch"]')?.click()
        })
        await act(async () => {
          container.querySelector<HTMLButtonElement>('[data-team-data-space-grant-submit="true"]')?.click()
        })
        // Must show secondary confirmation before sending RPC
        expect(grantPayloads).toHaveLength(0)
        expect(container.querySelector('[data-team-data-space-grant-confirm-box="true"]')).not.toBeNull()

        const listCountBefore = listCalls.length
        await act(async () => {
          container.querySelector<HTMLButtonElement>('[data-team-data-space-grant-confirm-submit="true"]')?.click()
        })
        await flush()

        expect(grantPayloads).toHaveLength(1)
        expect(grantPayloads[0]).toMatchObject({
          expectedBindingRevision: 3,
          extra: { ticket: 'REQ-42' },
          collectionGrants: {
            checkin_rules: { read: true, write: true, extra: { note: 'col-keep' } },
            attendance_punches: { actions: ['attendance:punch'] },
          },
        })
        // On 409 conflict: friendly message, auto-refresh, and form synced to latest rev 4 / extra / grants
        expect(container.textContent).toContain('rev 4')
        expect(listCalls.length).toBeGreaterThan(listCountBefore)

        // Verify duplicate existing collection name in enableNewCol is blocked without clobbering existing extra
        await act(async () => {
          container.querySelector<HTMLInputElement>('[data-team-data-space-enable-new-col="true"]')?.click()
        })
        await act(async () => {
          const input = container.querySelector<HTMLInputElement>('[data-team-data-space-new-col-name="true"]')!
          const setter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value')!.set!
          setter.call(input, 'checkin_rules')
          input.dispatchEvent(new Event('input', { bubbles: true }))
        })
        await act(async () => {
          container.querySelector<HTMLButtonElement>('[data-team-data-space-grant-submit="true"]')?.click()
        })
        expect(grantPayloads).toHaveLength(1)
        expect(container.textContent).toContain('已存在于该空间')

        // Uncheck enableNewCol, confirm secondary prompt invalidates on newColGrant toggle, then retry saves rev 4
        await act(async () => {
          const input = container.querySelector<HTMLInputElement>('[data-team-data-space-new-col-name="true"]')!
          const setter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value')!.set!
          setter.call(input, 'custom_ext_col')
          input.dispatchEvent(new Event('input', { bubbles: true }))
        })
        await act(async () => {
          container.querySelector<HTMLButtonElement>('[data-team-data-space-grant-submit="true"]')?.click()
        })
        expect(container.querySelector('[data-team-data-space-grant-confirm-box="true"]')).not.toBeNull()
        await act(async () => {
          container.querySelector<HTMLInputElement>('[data-team-data-space-new-col-perm="write"]')?.click()
        })
        expect(container.querySelector('[data-team-data-space-grant-confirm-box="true"]')).toBeNull()

        await act(async () => {
          container.querySelector<HTMLInputElement>('[data-team-data-space-enable-new-col="true"]')?.click()
        })
        await act(async () => {
          container.querySelector<HTMLButtonElement>('[data-team-data-space-grant-submit="true"]')?.click()
        })
        await act(async () => {
          container.querySelector<HTMLButtonElement>('[data-team-data-space-grant-confirm-submit="true"]')?.click()
        })
        await flush()
        expect(grantPayloads).toHaveLength(2)
        expect(grantPayloads[1]).toMatchObject({
          expectedBindingRevision: 4,
          extra: { ticket: 'REQ-99' },
          collectionGrants: {
            checkin_rules: { read: true, write: true, extra: { note: 'col-rev4' } },
          },
        })

        // Verify concurrent revoke on 409 exits edit mode cleanly
        failGrantWithConflict = true
        bindingListMode = 'revoked'
        await act(async () => {
          container.querySelector<HTMLButtonElement>(`[data-team-data-space-edit="${BINDING_ID}"]`)?.click()
        })
        await act(async () => {
          container.querySelector<HTMLButtonElement>('[data-team-data-space-grant-submit="true"]')?.click()
        })
        await act(async () => {
          container.querySelector<HTMLButtonElement>('[data-team-data-space-grant-confirm-submit="true"]')?.click()
        })
        await flush()
        expect(container.querySelector('[data-team-data-space-grant-form="true"]')).toBeNull()
        expect(container.textContent).toContain('已被并发撤销或移除')
      } finally {
        await act(async () => { root2.unmount() })
      }
    } finally {
      container.remove()
      ;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = prevActEnv
    }
  })
})
