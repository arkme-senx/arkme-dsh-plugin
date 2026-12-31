import { once } from 'node:events'
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs'
import { createServer } from 'node:http'
import os from 'node:os'
import path from 'node:path'
import vm from 'node:vm'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { createArkmeHostApi, dispatchArkmeHostOperation } from '../../src/host-api.js'
import { ArkmeService } from '../../src/arkme-service.js'
import { ArkmeStateStore } from '../../src/state-store.js'
import type { ArkmeSessionStore } from '../../src/keychain-store.js'
import {
  ArkmeDesktopMiniAppRuntime,
  applyDeterministicManifestFixes,
  buildDesktopBridgeScript,
  buildServerContractManifest,
  defaultMiniAppGrantRangeForScope,
  extractMiniAppScopesFromCode,
  isValidMiniAppGrantRangeForScope,
  MiniAppPublishClient,
  packMiniAppDirectoryToZip,
  validateMiniAppManifest,
  verifyMiniAppDirectory,
  verifyMiniAppSDKTypesUpToDate,
  type DesktopMiniAppSessionSummary,
  type MiniAppManifest,
} from '../../src/miniapps/index.js'
import { MockMiniAppBridge } from '../helpers/miniapps-mock-bridge.js'
import { runCli } from '../../src/miniapps/cli.js'
import { MINIAPP_PLACEHOLDER_ICON_PNG_BASE64 } from '../../src/miniapps/template.js'
import { ServiceRuntime, type ArkmeServiceConfig, type StateStore } from '../../src/services/service.js'
import { TeamAppService } from '../../src/services/team-app-service.js'
import { parseOwnerJson, stringifyOwnerJson } from '../../src/record-owner-id.js'
import type { ArkmeTeam } from '../../src/types.js'

const tempDirs: string[] = []
const activeRuntimes: ArkmeDesktopMiniAppRuntime[] = []

function makeTempDir(prefix: string): string {
  const dir = mkdtempSync(path.join(os.tmpdir(), prefix))
  tempDirs.push(dir)
  return dir
}

function makeBaseManifest(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    format: 'arkme-miniapp',
    format_version: 1,
    name: '团队共享空间',
    version: '1.0.0',
    min_bridge_version: '1.0.0',
    description: '团队共享集合与团队 AI 看板小程序',
    entry: 'index.html',
    icon: 'icon.png',
    storage: { schema_version: 1 },
    permissions: [
      { scope: 'storage:team', required: true, default_range: 'selected_teams', reason: '在授权团队内读写共享集合数据' },
      { scope: 'team_agent:read', required: true, default_range: 'selected_teams', reason: '读取已授权团队 AI 作战看板数据' },
    ],
    team_storage: {
      collections: [
        { name: 'tasks', write_policy: 'any_member', delete_policy: 'creator_or_admin' },
        { name: 'settings', write_policy: 'admin_only', delete_policy: 'admin_only' },
      ],
    },
    allowed_external_urls: [],
    ...overrides,
  }
}

function writeTeamStorageMiniApp(dir: string, manifestOverrides: Record<string, unknown> = {}): void {
  mkdirSync(dir, { recursive: true })
  writeFileSync(path.join(dir, 'manifest.json'), JSON.stringify(makeBaseManifest(manifestOverrides), null, 2))
  writeFileSync(
    path.join(dir, 'index.html'),
    '<!doctype html><html lang="zh-CN"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1,viewport-fit=cover"><title>Team Space</title></head><body><main id="app">Team</main><script type="module" src="./app.js"></script></body></html>',
  )
  writeFileSync(
    path.join(dir, 'app.js'),
    [
      'async function boot() {',
      '  await window.mp.data.teamAgent.query({ action: "teams/list", payload: {} });',
      '  await window.mp.teamCollection.query({ team_id: 101, collection: "tasks", limit: 20 });',
      '}',
      'void boot();',
    ].join('\n'),
  )
  writeFileSync(path.join(dir, 'icon.png'), Buffer.from(MINIAPP_PLACEHOLDER_ICON_PNG_BASE64, 'base64'))
}

function createTeamAppFixture(
  getTeams: () => Array<{ team_id: number; name: string; jotmo_id: string; role: number }>,
  initialUserId = 11,
) {
  let session = { userId: initialUserId, accessToken: 'tok-1', refreshToken: 'ref-1' }
  const fetchImpl = vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
    const pathname = new URL(String(input)).pathname
    if (pathname === '/api/v1/team/list-mine') {
      const teams = getTeams().map((t) => ({
        team_id: t.team_id,
        name: t.name,
        jotmo_id: t.jotmo_id,
        role: t.role,
        profile_revision: 1,
        can_edit_profile: t.role === 1,
        avatar: { mode: 'default', key: `k_${t.team_id}` },
        ca: 1700000000000,
        ua: 1700000000000,
      }))
      return new Response(stringifyOwnerJson({ code: 200, data: { teams } }), {
        headers: { 'content-type': 'application/json' },
      })
    }
    const body = parseOwnerJson(String(init?.body || '{}'))
    return new Response(stringifyOwnerJson({ code: 200, data: { echo: body } }), {
      headers: { 'content-type': 'application/json' },
    })
  })
  const config = {
    environment: 'test',
    teamBaseUrl: 'https://team.test',
    authBaseUrl: 'https://auth.test',
    chatBaseUrl: 'https://chat.test',
    recordBaseUrl: 'https://record.test',
    subjectBaseUrl: 'https://subject.test',
    routePath: '/api/arkme',
    requestTimeoutMs: 500,
    shareWebsite: 'https://share.test',
    maxTextLength: 20000,
  } as ArkmeServiceConfig
  const runtime = new ServiceRuntime(
    config,
    {} as ArkmeSessionStore,
    { uniqueCode: async () => 'test-machine-secret-key' } as StateStore,
    fetchImpl as typeof fetch,
  )
  vi.spyOn(runtime, 'requireSession').mockImplementation(async () => ({ ...session }))
  vi.spyOn(runtime, 'accountScopedSession').mockImplementation(async () => ({ ...session }))
  const avatars = { publicAvatarPresentationsByArkmeIds: vi.fn(async () => new Map()) }
  const teamApp = new TeamAppService(runtime, avatars)
  return {
    teamApp,
    fetchImpl,
    setUser(userId: number) {
      session = { userId, accessToken: `tok-${userId}`, refreshToken: `ref-${userId}` }
    },
  }
}

afterEach(async () => {
  while (activeRuntimes.length > 0) {
    await activeRuntimes.pop()!.close()
  }
  while (tempDirs.length > 0) {
    rmSync(tempDirs.pop()!, { recursive: true, force: true })
  }
})

describe('MiniApp storage:team, team_storage manifest & selected_teams validator/CLI/publisher', () => {
  it('validates storage:team & team_agent:* ranges, team_storage rules, coexistence, static scope extraction, and SDK types sync', () => {
    expect(isValidMiniAppGrantRangeForScope('storage:team', 'selected_teams')).toBe(true)
    expect(isValidMiniAppGrantRangeForScope('storage:team', 'all')).toBe(true)
    expect(isValidMiniAppGrantRangeForScope('storage:team', 'created_by_app')).toBe(false)
    expect(isValidMiniAppGrantRangeForScope('team_agent:read', 'selected_teams')).toBe(true)
    expect(isValidMiniAppGrantRangeForScope('team_agent:read', 'all')).toBe(true)
    expect(isValidMiniAppGrantRangeForScope('team_agent:write', 'selected_teams')).toBe(true)
    expect(isValidMiniAppGrantRangeForScope('team_agent:manage', 'selected_teams')).toBe(true)
    expect(isValidMiniAppGrantRangeForScope('team_agent:manage', 'topics')).toBe(false)
    expect(defaultMiniAppGrantRangeForScope('storage:team')).toBe('selected_teams')
    expect(defaultMiniAppGrantRangeForScope('team_agent:read')).toBe('selected_teams')

    // Valid storage:team + team_agent:* + team_storage coexistence
    const valid = validateMiniAppManifest(makeBaseManifest())
    expect(valid.errors).toEqual([])
    expect((valid.manifest as MiniAppManifest).team_storage?.collections).toHaveLength(2)

    // Preserved in Contract v4 server manifest
    const serverManifest = buildServerContractManifest(valid.manifest!)
    expect(serverManifest.team_storage).toEqual(valid.manifest!.team_storage)

    // Static scope extraction for mp.teamCollection.* & string literals
    expect(extractMiniAppScopesFromCode('window.mp.teamCollection.upsert({ team_id: 1, items: [] })')).toEqual(['storage:team'])
    expect(extractMiniAppScopesFromCode('mp?.teamCollection?.resync({ team_id: 1, collection: "tasks" })')).toEqual(['storage:team'])
    expect(extractMiniAppScopesFromCode('mp.call("mp.teamCollection.delete", { team_id: 1, items: [] })')).toEqual(['storage:team'])

    // Verify full directory
    const dir = makeTempDir('arkme-mp-team-storage-ok-')
    writeTeamStorageMiniApp(dir)
    const dirReport = verifyMiniAppDirectory(dir)
    expect(dirReport.ok).toBe(true)
    expect(dirReport.stats.detectedScopes).toEqual(['storage:team', 'team_agent:read'])

    // SDK generated types stay up to date and expose teamCollection
    const sdkCheck = verifyMiniAppSDKTypesUpToDate()
    expect(sdkCheck.ok).toBe(true)
    expect(sdkCheck.expected).toContain('teamCollection?:')
    expect(sdkCheck.expected).toContain('team_access_denied')

    // Missing storage:team when team_storage block is present
    const missingScope = validateMiniAppManifest(makeBaseManifest({
      permissions: [{ scope: 'storage:private', required: true, default_range: 'created_by_app', reason: '私有存储' }],
    }))
    expect(missingScope.errors.some((e) => e.code === 'manifest_team_storage_permission_missing')).toBe(true)

    // Too many collections (> 16)
    const tooMany = validateMiniAppManifest(makeBaseManifest({
      team_storage: {
        collections: Array.from({ length: 17 }, (_, i) => ({ name: `col_${i}` })),
      },
    }))
    expect(tooMany.errors.some((e) => e.code === 'manifest_team_storage_invalid' && e.message.includes('16'))).toBe(true)

    // Invalid collection name, duplicate name, invalid write/delete policies
    const badCollections = validateMiniAppManifest(makeBaseManifest({
      team_storage: {
        collections: [
          { name: 'bad name!', write_policy: 'unknown_write', delete_policy: 'unknown_delete' },
          { name: 'dup_col', write_policy: 'creator_or_admin', delete_policy: 'creator_only' },
          { name: 'dup_col', write_policy: 'any_member', delete_policy: 'any_member' },
        ],
      },
    }))
    const badMessages = badCollections.errors.map((e) => e.message).join('\n')
    expect(badMessages).toContain('集合名不合法')
    expect(badMessages).toContain('集合名重复')
    expect(badMessages).toContain('write_policy 不合法')
    expect(badMessages).toContain('delete_policy 不合法')

    // Strictly mutually exclusive with room:* and conversation:state
    const roomConflict = validateMiniAppManifest(makeBaseManifest({
      room: { min_seats: 2, max_seats: 4 },
      permissions: [
        { scope: 'room:session', required: true, default_range: 'room', reason: '加入多人房间' },
        { scope: 'storage:team', required: true, default_range: 'selected_teams', reason: '读写团队共享数据' },
      ],
    }))
    expect(roomConflict.errors.some((e) => e.code === 'manifest_room_personal_data_conflict')).toBe(true)

    const convConflict = validateMiniAppManifest(makeBaseManifest({
      conversation: { supported_kinds: ['group'] },
      permissions: [
        { scope: 'conversation:mount', required: true, default_range: 'conversation', reason: '挂载群聊' },
        { scope: 'conversation:state', required: true, default_range: 'conversation', reason: '读写群共享状态' },
        { scope: 'storage:team', required: true, default_range: 'selected_teams', reason: '读写团队共享数据' },
      ],
    }))
    expect(convConflict.errors.some((e) => e.code === 'manifest_conversation_personal_data_conflict')).toBe(true)

    // Self-heal preserves valid all/selected_teams and repairs invalid created_by_app -> selected_teams
    const healDir = makeTempDir('arkme-mp-team-heal-')
    writeTeamStorageMiniApp(healDir, {
      permissions: [
        { scope: 'team_agent:read', required: true, default_range: 'all', reason: '读取看板数据' },
      ],
      team_storage: undefined,
    })
    const manifestPath = path.join(healDir, 'manifest.json')
    const beforeHeal = verifyMiniAppDirectory(healDir)
    expect(beforeHeal.ok).toBe(false)
    applyDeterministicManifestFixes(manifestPath, beforeHeal)
    const afterHeal = verifyMiniAppDirectory(healDir)
    expect(afterHeal.ok).toBe(true)
  })

  it('supports visibility="team" in MiniAppPublishClient and --visibility team draft flow in CLI', async () => {
    const dir = makeTempDir('arkme-mp-team-pub-')
    writeTeamStorageMiniApp(dir)
    const packed = packMiniAppDirectoryToZip(dir)
    expect(JSON.parse(packed.serverManifestJSON).team_storage).toEqual(makeBaseManifest().team_storage)

    const postedBodies: Array<{ path: string; body: Record<string, unknown> }> = []
    const client = new MiniAppPublishClient(
      async <T>(p: string, body: Record<string, unknown>): Promise<T> => {
        postedBodies.push({ path: p, body })
        if (p === '/api/v1/extensions/publish-session/create') {
          return {
            publish_session_id: 'ps_team_1',
            extension_id: 'mp-11111111111111111111111111111111',
            version: '1.0.0',
            upload_url: 'https://upload.example.com/team.zip',
          } as T
        }
        return {
          extension_id: 'mp-11111111111111111111111111111111',
          version: '1.0.0',
          status: 'published',
          execution_state: 'published',
        } as T
      },
      async () => new Response('', { status: 200 }),
    )

    const result = await client.publishDirectory({
      distDir: dir,
      visibility: 'team',
    })
    expect(result.visibility).toBe('team')
    expect(postedBodies[0]?.body.visibility).toBe('team')

    // CLI rejects --visibility team with explicit --channel stable
    const stderrLines: string[] = []
    const badCode = await runCli(
      ['publish', dir, '--id', 'mp-11111111111111111111111111111111', '--visibility', 'team', '--channel', 'stable'],
      { stdout: () => {}, stderr: (s) => { stderrLines.push(s) }, cwd: () => dir },
    )
    expect(badCode).toBe(1)
    expect(stderrLines.join('\n')).toContain('--channel draft')
  })
})

describe('ArkmeDesktopMiniAppRuntime teamCollection & selected_teams isolation', () => {
  it('enforces selected_teams on published mp.teamCollection.* (with X-Arkme-MiniApp-Bridge: 1) and mp.data.teamAgent.*', async () => {
    const distDir = makeTempDir('arkme-mp-team-rt-pub-')
    const cacheDir = makeTempDir('arkme-mp-team-rt-cache-')
    writeTeamStorageMiniApp(distDir)

    const extCalls: Array<{ path: string; body: Record<string, unknown>; headers?: Record<string, string> }> = []
    const runtimeInvoke = vi.fn(async (req: Record<string, unknown>) => ({
      ok: true as const,
      result: { operation_id: req.operation_id, input: req.input },
    }))
    const extensionPost = vi.fn(async (
      endpoint: string,
      body: Record<string, unknown>,
      _signal?: AbortSignal,
      opts?: { headers?: Record<string, string> },
    ) => {
      extCalls.push({ path: endpoint, body, ...(opts?.headers ? { headers: opts.headers } : {}) })
      if (endpoint === '/api/v1/miniapps/grants/get') {
        throw Object.assign(new Error('not found'), { upstreamStatus: 404 })
      }
      if (endpoint.startsWith('/api/v1/miniapps/team-collection/')) {
        return { ok: true, endpoint, team_id: body.team_id, items: [] } as never
      }
      return {} as never
    })

    const runtime = new ArkmeDesktopMiniAppRuntime({
      extensionPost: extensionPost as never,
      runtimeInvoke,
      currentUserId: async () => 11,
      webPort: 34567,
      cacheDirectory: cacheDir,
    })
    activeRuntimes.push(runtime)

    const extId = 'mp-aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa'
    const session = await runtime.openLocal({ distDir, extensionId: extId })
    expect(session.permissions.find((p) => p.scope === 'storage:team')?.default_range).toBe('selected_teams')

    // Injected bridge exposes window.mp.teamCollection.{upsert,delete,query,sync,resync}
    const bridgeJs = buildDesktopBridgeScript(session.sessionId, undefined, session.display)
    expect(bridgeJs).toContain("call('mp.teamCollection.upsert'")
    expect(bridgeJs).toContain("call('mp.teamCollection.delete'")
    expect(bridgeJs).toContain("call('mp.teamCollection.query'")
    expect(bridgeJs).toContain("call('mp.teamCollection.sync'")
    expect(bridgeJs).toContain('mp.teamCollection.resync()')

    // Reject empty selected_teams and range=all with allowed_team_ids
    await expect(runtime.confirmGrants({
      sessionId: session.sessionId,
      grants: [{ scope: 'storage:team', range: 'selected_teams', allowed_team_ids: [] }],
    })).rejects.toThrow('allowed_team_ids')
    await expect(runtime.confirmGrants({
      sessionId: session.sessionId,
      grants: [{ scope: 'storage:team', range: 'all', allowed_team_ids: [101] }],
    })).rejects.toThrow('不可附带')

    // Confirm selected_teams with unsorted duplicates -> deduplicated & sorted ascending
    const confirmed = await runtime.confirmGrants({
      sessionId: session.sessionId,
      grants: [
        { scope: 'storage:team', range: 'selected_teams', allowed_team_ids: [202, 101, 101] },
        { scope: 'team_agent:read', range: 'selected_teams', allowed_team_ids: [101] },
      ],
    })
    expect(confirmed.grantsConfirmed).toBe(true)
    const grantUpsertCall = extCalls.find((c) => c.path === '/api/v1/miniapps/grants/upsert-conditional')
    expect(grantUpsertCall?.body.grants).toEqual([
      { scope: 'storage:team', range: 'selected_teams', allowed_team_ids: [101, 202] },
      { scope: 'team_agent:read', range: 'selected_teams', allowed_team_ids: [101] },
    ])

    // Capabilities advertises mp.teamCollection.* and grants[].allowed_team_ids
    const caps = await runtime.handleBridgeCall({
      sessionId: session.sessionId,
      envelope: { v: 1, type: 'request', id: 'cap_1', source: 'web', target: 'host', method: '__bridge.capabilities.get', params: {} },
    })
    const capData = (caps.reply?.result as { data: { capabilities: Array<{ method: string }>; grants: Array<{ scope: string; range: string; allowed_team_ids?: number[] }> } }).data
    expect(capData.capabilities.map((c) => c.method)).toEqual(
      expect.arrayContaining(['mp.teamCollection.upsert', 'mp.teamCollection.delete', 'mp.teamCollection.query', 'mp.teamCollection.sync']),
    )
    expect(capData.grants).toEqual([
      { scope: 'storage:team', range: 'selected_teams', allowed_team_ids: [101, 202] },
      { scope: 'team_agent:read', range: 'selected_teams', allowed_team_ids: [101] },
    ])

    // Authorized team_id=101 -> forwarded to /api/v1/miniapps/team-collection/upsert WITH X-Arkme-MiniApp-Bridge: 1
    const okUpsert = await runtime.handleBridgeCall({
      sessionId: session.sessionId,
      envelope: {
        v: 1, type: 'request', id: 'tc_1', source: 'web', target: 'host',
        method: 'mp.teamCollection.upsert',
        params: { team_id: 101, items: [{ collection: 'tasks', doc_id: 'd1', payload: { title: 'hi' } }] },
      },
    })
    expect((okUpsert.reply?.result as { ok: boolean }).ok).toBe(true)
    const tcCall = extCalls.find((c) => c.path === '/api/v1/miniapps/team-collection/upsert')
    expect(tcCall?.headers?.['X-Arkme-MiniApp-Bridge']).toBe('1')
    expect(tcCall?.headers?.['X-Arkme-MiniApp-Version']).toBe('1.0.0')
    expect(tcCall?.headers?.['X-Arkme-MiniApp-Web-SHA256']).toMatch(/^[a-f0-9]{64}$/)
    expect(tcCall?.body.client_version).toBeUndefined()
    expect(tcCall?.body.client_web_sha256).toBeUndefined()
    expect(tcCall?.body.team_id).toBe(101)
    expect(tcCall?.body.extension_id).toBe(extId)
    expect(tcCall?.body.client_schema_version).toBe(1)

    // Unauthorized team_id=999 -> rejected fast BEFORE calling extensionPost
    const callCountBefore = extCalls.length
    const deniedTeam = await runtime.handleBridgeCall({
      sessionId: session.sessionId,
      envelope: {
        v: 1, type: 'request', id: 'tc_deny', source: 'web', target: 'host',
        method: 'mp.teamCollection.query',
        params: { team_id: 999, collection: 'tasks' },
      },
    })
    expect((deniedTeam.reply?.result as { ok: boolean; error: { code: string } }).error.code).toBe('permission_denied')
    expect(extCalls.length).toBe(callCountBefore)

    // Invalid team_id <= 0 -> invalid_request
    const invalidTeam = await runtime.handleBridgeCall({
      sessionId: session.sessionId,
      envelope: {
        v: 1, type: 'request', id: 'tc_inv', source: 'web', target: 'host',
        method: 'mp.teamCollection.query',
        params: { team_id: 0, collection: 'tasks' },
      },
    })
    expect((invalidTeam.reply?.result as { error: { code: string } }).error.code).toBe('invalid_request')

    // team_agent:* under selected_teams=[101]: teams/list allowed, team_id=101 allowed, team_id=202 denied, missing team_id denied
    const listOk = await runtime.handleBridgeCall({
      sessionId: session.sessionId,
      envelope: {
        v: 1, type: 'request', id: 'ta_list', source: 'web', target: 'host',
        method: 'mp.data.teamAgent.query', params: { action: 'teams/list', payload: {} },
      },
    })
    expect((listOk.reply?.result as { ok: boolean }).ok).toBe(true)

    const overviewOk = await runtime.handleBridgeCall({
      sessionId: session.sessionId,
      envelope: {
        v: 1, type: 'request', id: 'ta_101', source: 'web', target: 'host',
        method: 'mp.data.teamAgent.query', params: { action: 'timeline/overview', payload: { team_id: 101 } },
      },
    })
    expect((overviewOk.reply?.result as { ok: boolean }).ok).toBe(true)

    const overviewDenied = await runtime.handleBridgeCall({
      sessionId: session.sessionId,
      envelope: {
        v: 1, type: 'request', id: 'ta_202', source: 'web', target: 'host',
        method: 'mp.data.teamAgent.query', params: { action: 'timeline/overview', payload: { team_id: 202 } },
      },
    })
    expect((overviewDenied.reply?.result as { error: { code: string } }).error.code).toBe('permission_denied')

    const missingTeamIdDenied = await runtime.handleBridgeCall({
      sessionId: session.sessionId,
      envelope: {
        v: 1, type: 'request', id: 'ta_missing', source: 'web', target: 'host',
        method: 'mp.data.teamAgent.query', params: { action: 'timeline/overview', payload: {} },
      },
    })
    expect((missingTeamIdDenied.reply?.result as { error: { code: string } }).error.code).toBe('permission_denied')

    // Reopen persisted session from disk cache restores selected_teams allowed_team_ids cleanly
    const runtime2 = new ArkmeDesktopMiniAppRuntime({
      extensionPost: extensionPost as never,
      runtimeInvoke,
      currentUserId: async () => 11,
      webPort: 34567,
      cacheDirectory: cacheDir,
    })
    activeRuntimes.push(runtime2)
    const reopened = await runtime2.openLocal({ distDir, extensionId: extId })
    expect(reopened.grantsConfirmed).toBe(true)
    expect(runtime2.getSessionGrantedTeamIds(reopened.sessionId).get('storage:team')).toEqual([101, 202])
  })

  it('simulates localTeamCollections in local dev preview isolated by (extensionId, team_id) with version & sync tracking', async () => {
    const dirA = makeTempDir('arkme-mp-local-team-a-')
    const dirB = makeTempDir('arkme-mp-local-team-b-')
    writeTeamStorageMiniApp(dirA)
    writeTeamStorageMiniApp(dirB, { name: '另一团队应用' })

    const runtime = new ArkmeDesktopMiniAppRuntime({
      extensionPost: vi.fn(async () => ({}) as never),
      runtimeInvoke: vi.fn(async () => ({ ok: true as const, result: {} })),
      currentUserId: async () => 11,
      webPort: 34567,
    })
    activeRuntimes.push(runtime)

    const sessionA = await runtime.openLocal({ distDir: dirA })
    const sessionB = await runtime.openLocal({ distDir: dirB })
    await runtime.confirmGrants({
      sessionId: sessionA.sessionId,
      grants: [{ scope: 'storage:team', range: 'selected_teams', allowed_team_ids: [101, 202] }],
    })
    await runtime.confirmGrants({
      sessionId: sessionB.sessionId,
      grants: [{ scope: 'storage:team', range: 'all' }],
    })

    // Upsert doc in App A / Team 101 (v1 -> v2) and App A / Team 202
    const u1 = await runtime.handleBridgeCall({
      sessionId: sessionA.sessionId,
      envelope: {
        v: 1, type: 'request', id: 'l1', source: 'web', target: 'host',
        method: 'mp.teamCollection.upsert',
        params: {
          team_id: 101,
          items: [{ collection: 'tasks', doc_id: 't1', expected_version: 0, idempotency_key: 'k1', sort_key: '01', tags: ['p0'], payload: { title: 'A-101-v1' } }],
        },
      },
    })
    const u1Data = (u1.reply?.result as { ok: boolean; data: { latest_seq: number; results: Array<{ status: string; version: number }> } }).data
    expect(u1Data.results[0]).toMatchObject({ status: 'applied', version: 1, seq: 1 })

    // Idempotent replay
    const u1Replay = await runtime.handleBridgeCall({
      sessionId: sessionA.sessionId,
      envelope: {
        v: 1, type: 'request', id: 'l1r', source: 'web', target: 'host',
        method: 'mp.teamCollection.upsert',
        params: {
          team_id: 101,
          items: [{ collection: 'tasks', doc_id: 't1', expected_version: 0, idempotency_key: 'k1', payload: { title: 'A-101-v1' } }],
        },
      },
    })
    expect((u1Replay.reply?.result as { data: { results: Array<{ idempotent_replay?: boolean }> } }).data.results[0]?.idempotent_replay).toBe(true)

    // CAS mismatch rejected; matching version=1 -> version=2
    const uBadCas = await runtime.handleBridgeCall({
      sessionId: sessionA.sessionId,
      envelope: {
        v: 1, type: 'request', id: 'l2bad', source: 'web', target: 'host',
        method: 'mp.teamCollection.upsert',
        params: { team_id: 101, items: [{ collection: 'tasks', doc_id: 't1', expected_version: 9, payload: { title: 'stale' } }] },
      },
    })
    expect((uBadCas.reply?.result as { data: { results: Array<{ status: string; reason: string; current_version: number }> } }).data.results[0]).toMatchObject({
      status: 'rejected', reason: 'version_changed', current_version: 1,
    })

    const u2 = await runtime.handleBridgeCall({
      sessionId: sessionA.sessionId,
      envelope: {
        v: 1, type: 'request', id: 'l2', source: 'web', target: 'host',
        method: 'mp.teamCollection.upsert',
        params: { team_id: 101, items: [{ collection: 'tasks', doc_id: 't1', expected_version: 1, sort_key: '01', tags: ['p0'], payload: { title: 'A-101-v2' } }] },
      },
    })
    expect((u2.reply?.result as { data: { results: Array<{ version: number; seq: number }> } }).data.results[0]).toMatchObject({ version: 2, seq: 2 })

    // Team 202 in App A and Team 101 in App B are completely isolated
    const qA202 = await runtime.handleBridgeCall({
      sessionId: sessionA.sessionId,
      envelope: { v: 1, type: 'request', id: 'q202', source: 'web', target: 'host', method: 'mp.teamCollection.query', params: { team_id: 202, collection: 'tasks' } },
    })
    expect((qA202.reply?.result as { data: { items: unknown[] } }).data.items).toHaveLength(0)

    const qB101 = await runtime.handleBridgeCall({
      sessionId: sessionB.sessionId,
      envelope: { v: 1, type: 'request', id: 'qb101', source: 'web', target: 'host', method: 'mp.teamCollection.query', params: { team_id: 101, collection: 'tasks' } },
    })
    expect((qB101.reply?.result as { data: { items: unknown[] } }).data.items).toHaveLength(0)

    // Delete doc -> tombstone version=3, seq=3; query returns empty; sync since_seq=2 returns tombstone
    const delRes = await runtime.handleBridgeCall({
      sessionId: sessionA.sessionId,
      envelope: {
        v: 1, type: 'request', id: 'd1', source: 'web', target: 'host',
        method: 'mp.teamCollection.delete',
        params: { team_id: 101, items: [{ collection: 'tasks', doc_id: 't1', expected_version: 2 }] },
      },
    })
    expect((delRes.reply?.result as { data: { results: Array<{ version: number; seq: number }> } }).data.results[0]).toMatchObject({ version: 3, seq: 3 })

    const syncRes = await runtime.handleBridgeCall({
      sessionId: sessionA.sessionId,
      envelope: { v: 1, type: 'request', id: 's1', source: 'web', target: 'host', method: 'mp.teamCollection.sync', params: { team_id: 101, collection: 'tasks', since_seq: 2 } },
    })
    const syncItems = (syncRes.reply?.result as { data: { items: Array<{ doc_id: string; deleted: boolean; version: number; seq: number }> } }).data.items
    expect(syncItems).toHaveLength(1)
    expect(syncItems[0]).toMatchObject({ doc_id: 't1', deleted: true, version: 3, seq: 3 })

    // MockMiniAppBridge also enforces storage:team & selected_teams
    const mockBridge = new MockMiniAppBridge({
      grantedPermissions: [
        { scope: 'storage:team', range: 'selected_teams', allowed_team_ids: [101] },
        { scope: 'team_agent:read', range: 'selected_teams', allowed_team_ids: [101] },
      ],
    })
    expect(mockBridge.receive({
      v: 1, type: 'request', id: 'mb_tc_ok', source: 'web', target: 'host',
      method: 'mp.teamCollection.upsert', params: { team_id: 101, items: [{ collection: 'tasks', doc_id: 'x', payload: {} }] },
    }).result?.ok).toBe(true)
    expect(mockBridge.receive({
      v: 1, type: 'request', id: 'mb_tc_deny', source: 'web', target: 'host',
      method: 'mp.teamCollection.query', params: { team_id: 202, collection: 'tasks' },
    }).result?.error?.code).toBe('permission_denied')
    expect(mockBridge.receive({
      v: 1, type: 'request', id: 'mb_ta_deny', source: 'web', target: 'host',
      method: 'mp.data.teamAgent.query', params: { action: 'timeline/overview', payload: { team_id: 202 } },
    }).result?.error?.code).toBe('permission_denied')
  })
})

describe('Host API teamRef boundary (ZERO raw team_id exposure to renderer)', () => {
  it('resolves opaque teamRefs to verified numeric allowed_team_ids, rejects raw team_ids & unauthorized refs, and reverse-maps via miniapps.desktop.grant-teams', async () => {
    let memberTeams = [
      { team_id: 202, name: '研发二组', jotmo_id: 'team_dev2', role: 2 },
      { team_id: 101, name: '研发一组', jotmo_id: 'team_dev1', role: 1 },
    ]
    const teamFixture = createTeamAppFixture(() => memberTeams, 11)
    const fakeService = {
      resolveMiniAppTeamGrantRefs: (refs: readonly string[], sig?: AbortSignal) => teamFixture.teamApp.resolveMiniAppTeamRefs(refs, sig),
      projectMiniAppGrantedTeamRefs: (input: { grantsByScope: ReadonlyMap<string, readonly number[]>; candidateTeamRefs?: readonly string[] }, sig?: AbortSignal) =>
        teamFixture.teamApp.projectMiniAppGrantedTeamRefs(input, sig),
    } as unknown as ArkmeService

    const distDir = makeTempDir('arkme-mp-host-boundary-')
    writeTeamStorageMiniApp(distDir)
    const upsertCalls: Array<Record<string, unknown>> = []
    const miniAppRuntime = new ArkmeDesktopMiniAppRuntime({
      extensionPost: vi.fn(async (endpoint: string, body: Record<string, unknown>) => {
        if (endpoint === '/api/v1/miniapps/grants/get') throw Object.assign(new Error('not found'), { upstreamStatus: 404 })
        if (endpoint === '/api/v1/miniapps/grants/upsert-conditional') {
          upsertCalls.push(body)
          return { ok: true, grant_revision: upsertCalls.length } as never
        }
        return {} as never
      }),
      runtimeInvoke: vi.fn(async () => ({ ok: true as const, result: {} })),
      currentUserId: async () => 11,
      webPort: 34567,
    })
    activeRuntimes.push(miniAppRuntime)
    const opened = await miniAppRuntime.openLocal({
      distDir,
      extensionId: 'mp-22222222222222222222222222222222',
    })

    const callHost = (
      operation: Parameters<typeof dispatchArkmeHostOperation>[1],
      params: Record<string, unknown>,
    ) => dispatchArkmeHostOperation(
      fakeService,
      operation,
      params,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      miniAppRuntime,
    )

    // 1. Renderer fetches opaque teams via team.app.teams
    const teams = await teamFixture.teamApp.execute('team.app.teams', {}) as ArkmeTeam[]
    expect(teams).toHaveLength(2)
    const ref202 = teams.find((t) => t.jotmoId === 'team_dev2')!.teamRef
    const ref101 = teams.find((t) => t.jotmoId === 'team_dev1')!.teamRef

    // 2. Host rejects raw allowed_team_ids submitted directly from renderer
    await expect(callHost('miniapps.desktop.grant', {
      sessionId: opened.sessionId,
      grants: [{ scope: 'storage:team', range: 'selected_teams', allowed_team_ids: [101] }],
    })).rejects.toThrow('裸数字 team_id')

    // 3. Host rejects tampered teamRef
    await expect(callHost('miniapps.desktop.grant', {
      sessionId: opened.sessionId,
      grants: [{ scope: 'storage:team', range: 'selected_teams', allowedTeamRefs: ['team-app-team.bad.bad.bad'] }],
    })).rejects.toThrow()

    // 4. Host accepts valid opaque teamRefs, deduplicates & sorts ascending -> allowed_team_ids=[101, 202] upstream,
    //    and strips allowed_team_ids from the response returned to renderer!
    const grantedSummary = await callHost('miniapps.desktop.grant', {
      sessionId: opened.sessionId,
      grants: [
        { scope: 'storage:team', range: 'selected_teams', allowedTeamRefs: [ref202, ref101, ref202] },
        { scope: 'team_agent:read', range: 'selected_teams', allowedTeamRefs: [ref101] },
      ],
    }) as DesktopMiniAppSessionSummary

    // Upstream received sorted numeric allowed_team_ids
    expect(upsertCalls).toHaveLength(1)
    expect(upsertCalls[0]?.grants).toEqual([
      { scope: 'storage:team', range: 'selected_teams', allowed_team_ids: [101, 202] },
      { scope: 'team_agent:read', range: 'selected_teams', allowed_team_ids: [101] },
    ])

    // Renderer summary NEVER contains allowed_team_ids
    const serialized = JSON.stringify(grantedSummary)
    expect(serialized).not.toContain('allowed_team_ids')
    expect(grantedSummary.grantedPermissions).toEqual([
      { scope: 'storage:team', range: 'selected_teams', allowedTeamRefs: [ref101, ref202], allowedTeamCount: 2 },
      { scope: 'team_agent:read', range: 'selected_teams', allowedTeamRefs: [ref101], allowedTeamCount: 1 },
    ])

    // miniapps.desktop.latest ALSO strips allowed_team_ids
    const latestSummary = await callHost('miniapps.desktop.latest', {}) as DesktopMiniAppSessionSummary
    expect(JSON.stringify(latestSummary)).not.toContain('allowed_team_ids')
    expect(latestSummary.grantedPermissions.find((g) => g.scope === 'storage:team')?.allowedTeamCount).toBe(2)

    // 5. miniapps.desktop.grant-teams reverse-maps stored allowed_team_ids -> exact candidate teamRefs (no raw IDs)
    const projected = await callHost('miniapps.desktop.grant-teams', {
      sessionId: opened.sessionId,
      teamRefs: [ref202, ref101],
    }) as { teams: ArkmeTeam[]; grantedTeamRefsByScope: Record<string, string[]> }
    expect(JSON.stringify(projected)).not.toContain('"team_id"')
    expect(JSON.stringify(projected)).not.toContain('allowed_team_ids')
    expect(projected.grantedTeamRefsByScope['storage:team']).toEqual([ref101, ref202])
    expect(projected.grantedTeamRefsByScope['team_agent:read']).toEqual([ref101])

    // 6. If user leaves team 202, submitting ref202 is REJECTED (403) and grant-teams omits departed team 202
    memberTeams = [{ team_id: 101, name: '研发一组', jotmo_id: 'team_dev1', role: 1 }]
    await expect(callHost('miniapps.desktop.grant', {
      sessionId: opened.sessionId,
      grants: [{ scope: 'storage:team', range: 'selected_teams', allowedTeamRefs: [ref202] }],
    })).rejects.toThrow('不是该团队成员')

    const projectedAfterLeave = await callHost('miniapps.desktop.grant-teams', {
      sessionId: opened.sessionId,
      teamRefs: [ref101, ref202],
    }) as { grantedTeamRefsByScope: Record<string, string[]> }
    expect(projectedAfterLeave.grantedTeamRefsByScope['storage:team']).toEqual([ref101])
  })

  it('F2/F3/F4/F6: enforces toggle expectedGrantRevision conflict (409), deduplicates batch scopes, strips unverified refs on latest, and forbids implicit sibling inheritance', async () => {
    const memberTeams = [
      { team_id: 101, name: '研发一组', jotmo_id: 'team_dev1', role: 1 },
      { team_id: 202, name: '研发二组', jotmo_id: 'team_dev2', role: 2 },
    ]
    const teamFixture = createTeamAppFixture(() => memberTeams, 11)
    const fakeService = {
      resolveMiniAppTeamGrantRefs: (refs: readonly string[], sig?: AbortSignal) => teamFixture.teamApp.resolveMiniAppTeamRefs(refs, sig),
      resolveMiniAppTeamGrantRefGroups: (groups: readonly (readonly string[])[], sig?: AbortSignal) => teamFixture.teamApp.resolveMiniAppTeamRefGroups(groups, sig),
      projectMiniAppGrantedTeamRefs: (input: { grantsByScope: ReadonlyMap<string, readonly number[]>; candidateTeamRefs?: readonly string[] }, sig?: AbortSignal) =>
        teamFixture.teamApp.projectMiniAppGrantedTeamRefs(input, sig),
    } as unknown as ArkmeService

    const distDir = makeTempDir('arkme-mp-r1-fixes-')
    writeTeamStorageMiniApp(distDir)
    const upsertCalls: Array<Record<string, unknown>> = []
    const miniAppRuntime = new ArkmeDesktopMiniAppRuntime({
      extensionPost: vi.fn(async (endpoint: string, body: Record<string, unknown>) => {
        if (endpoint === '/api/v1/miniapps/grants/get') throw Object.assign(new Error('not found'), { upstreamStatus: 404 })
        if (endpoint === '/api/v1/miniapps/grants/upsert-conditional') {
          upsertCalls.push(body)
          return { ok: true, grant_revision: upsertCalls.length } as never
        }
        return {} as never
      }),
      runtimeInvoke: vi.fn(async () => ({ ok: true as const, result: {} })),
      currentUserId: async () => 11,
      webPort: 34568,
    })
    activeRuntimes.push(miniAppRuntime)
    const opened = await miniAppRuntime.openLocal({
      distDir,
      extensionId: 'mp-33333333333333333333333333333333',
    })

    const callHost = (
      operation: Parameters<typeof dispatchArkmeHostOperation>[1],
      params: Record<string, unknown>,
    ) => dispatchArkmeHostOperation(
      fakeService,
      operation,
      params,
      undefined, undefined, undefined, undefined, undefined, undefined, undefined, undefined, undefined, undefined, undefined, undefined,
      miniAppRuntime,
    )

    const teams = await teamFixture.teamApp.execute('team.app.teams', {}) as ArkmeTeam[]
    const ref101 = teams.find((t) => t.jotmoId === 'team_dev1')!.teamRef
    const ref202 = teams.find((t) => t.jotmoId === 'team_dev2')!.teamRef

    // F3: duplicate scope in batch grants keeps first occurrence consistently in BOTH renderer response and upstream upsert
    const firstGrant = await callHost('miniapps.desktop.grant', {
      sessionId: opened.sessionId,
      grants: [
        { scope: 'storage:team', range: 'selected_teams', allowedTeamRefs: [ref101] },
        { scope: 'storage:team', range: 'selected_teams', allowedTeamRefs: [ref202] },
      ],
    }) as DesktopMiniAppSessionSummary
    expect(upsertCalls[0]?.grants).toEqual([
      { scope: 'storage:team', range: 'selected_teams', allowed_team_ids: [101] },
    ])
    expect(firstGrant.grantedPermissions).toEqual([
      { scope: 'storage:team', range: 'selected_teams', allowedTeamRefs: [ref101], allowedTeamCount: 1 },
    ])

    // F6: toggling team_agent:read ON without explicit range/teamIds does NOT implicitly inherit storage:team's [101]
    await expect(callHost('miniapps.desktop.grant', {
      sessionId: opened.sessionId,
      toggle: { scope: 'team_agent:read', enabled: true },
    })).rejects.toThrow('开启 team_agent:read 权限前请先选择授权团队')

    // F2: dual-window concurrent toggle with stale expectedGrantRevision returns 409 conflict and preserves newer team set
    const rev1 = firstGrant.grantRevision!
    const winA = await callHost('miniapps.desktop.grant', {
      sessionId: opened.sessionId,
      toggle: { scope: 'storage:team', enabled: true, range: 'selected_teams', allowedTeamRefs: [ref202] },
      expectedGrantRevision: rev1,
    }) as DesktopMiniAppSessionSummary
    expect(winA.grantRevision).toBe(rev1 + 1)
    expect(miniAppRuntime.getSessionGrantedTeamIds(opened.sessionId).get('storage:team')).toEqual([202])

    await expect(callHost('miniapps.desktop.grant', {
      sessionId: opened.sessionId,
      toggle: { scope: 'storage:team', enabled: true, range: 'selected_teams', allowedTeamRefs: [ref101] },
      expectedGrantRevision: rev1,
    })).rejects.toMatchObject({ code: 'miniapp-grant-conflict', httpStatus: 409 })
    // Team set must remain [202] untouched
    expect(miniAppRuntime.getSessionGrantedTeamIds(opened.sessionId).get('storage:team')).toEqual([202])

    // F4: sanitizeMiniAppSessionForRenderer on miniapps.desktop.latest never returns unverified allowedTeamRefs
    const rawSession = (miniAppRuntime as unknown as { sessions: Map<string, { grantedPermissions: Array<Record<string, unknown>> }> }).sessions.get(opened.sessionId)!
    rawSession.grantedPermissions[0]!.allowedTeamRefs = ['stale-unverified-ref']
    const latest = await callHost('miniapps.desktop.latest', {}) as DesktopMiniAppSessionSummary
    expect(latest.grantedPermissions[0]?.allowedTeamRefs).toBeUndefined()
    expect(latest.grantedPermissions[0]?.allowedTeamCount).toBe(1)
    expect(JSON.stringify(latest)).not.toContain('stale-unverified-ref')
    expect(JSON.stringify(latest)).not.toContain('allowed_team_ids')
  })

  it('F5/F10: resolves multi-grant union > 200 unique teamRefs in ONE list-mine snapshot and honors AbortSignal', async () => {
    const memberTeams = Array.from({ length: 300 }, (_, idx) => ({
      team_id: idx + 1,
      name: `团队${idx + 1}`,
      jotmo_id: `team_${idx + 1}`,
      role: 2,
    }))
    let listMineCalls = 0
    const baseFixture = createTeamAppFixture(() => {
      listMineCalls += 1
      return memberTeams
    }, 11)
    const teams = await baseFixture.teamApp.execute('team.app.teams', {}) as ArkmeTeam[]
    expect(teams).toHaveLength(300)
    listMineCalls = 0

    const groupA = teams.slice(0, 150).map((t) => t.teamRef)
    const groupB = teams.slice(150, 300).map((t) => t.teamRef)

    const fakeService = {
      resolveMiniAppTeamGrantRefs: (refs: readonly string[], sig?: AbortSignal) => baseFixture.teamApp.resolveMiniAppTeamRefs(refs, sig),
      resolveMiniAppTeamGrantRefGroups: (groups: readonly (readonly string[])[], sig?: AbortSignal) => baseFixture.teamApp.resolveMiniAppTeamRefGroups(groups, sig),
      projectMiniAppGrantedTeamRefs: (input: { grantsByScope: ReadonlyMap<string, readonly number[]>; candidateTeamRefs?: readonly string[] }, sig?: AbortSignal) =>
        baseFixture.teamApp.projectMiniAppGrantedTeamRefs(input, sig),
    } as unknown as ArkmeService

    const distDir = makeTempDir('arkme-mp-batch-300-')
    writeTeamStorageMiniApp(distDir)
    const upsertCalls: Array<Record<string, unknown>> = []
    const miniAppRuntime = new ArkmeDesktopMiniAppRuntime({
      extensionPost: vi.fn(async (endpoint: string, body: Record<string, unknown>) => {
        if (endpoint === '/api/v1/miniapps/grants/get') throw Object.assign(new Error('not found'), { upstreamStatus: 404 })
        if (endpoint === '/api/v1/miniapps/grants/upsert-conditional') {
          upsertCalls.push(body)
          return { ok: true, grant_revision: upsertCalls.length } as never
        }
        return {} as never
      }),
      runtimeInvoke: vi.fn(async () => ({ ok: true as const, result: {} })),
      currentUserId: async () => 11,
      webPort: 34569,
    })
    activeRuntimes.push(miniAppRuntime)
    const opened = await miniAppRuntime.openLocal({
      distDir,
      extensionId: 'mp-44444444444444444444444444444444',
    })

    const summary = await dispatchArkmeHostOperation(
      fakeService,
      'miniapps.desktop.grant',
      {
        sessionId: opened.sessionId,
        grants: [
          { scope: 'storage:team', range: 'selected_teams', allowedTeamRefs: groupA },
          { scope: 'team_agent:read', range: 'selected_teams', allowedTeamRefs: groupB },
        ],
      },
      undefined, undefined, undefined, undefined, undefined, undefined, undefined, undefined, undefined, undefined, undefined, undefined,
      miniAppRuntime,
    ) as DesktopMiniAppSessionSummary

    // Exactly ONE list-mine snapshot despite 300 unique refs across 2 grants!
    expect(listMineCalls).toBe(1)
    expect(summary.grantedPermissions.find((g) => g.scope === 'storage:team')?.allowedTeamCount).toBe(150)
    expect(summary.grantedPermissions.find((g) => g.scope === 'team_agent:read')?.allowedTeamCount).toBe(150)
    expect((upsertCalls[0]?.grants as Array<{ allowed_team_ids: number[] }>)[0]?.allowed_team_ids).toHaveLength(150)
    expect((upsertCalls[0]?.grants as Array<{ allowed_team_ids: number[] }>)[1]?.allowed_team_ids).toHaveLength(150)

    // F10: pre-aborted signal aborts both resolveMiniAppTeamRefGroups and projectMiniAppGrantedTeamRefs
    const aborted = new AbortController()
    aborted.abort(new Error('cancelled'))
    await expect(baseFixture.teamApp.resolveMiniAppTeamRefGroups([groupA.slice(0, 2)], aborted.signal)).rejects.toThrow('cancelled')
    await expect(
      baseFixture.teamApp.projectMiniAppGrantedTeamRefs({ grantsByScope: new Map([['storage:team', [1]]]), candidateTeamRefs: groupA.slice(0, 2) }, aborted.signal),
    ).rejects.toThrow('cancelled')
  })

  it('F7/F8/F9: enforces local teamCollection quotas, FIFO idempotency cap, non-existent delete without cache poisoning, and seq rollback resync', async () => {
    const dir = makeTempDir('arkme-mp-local-quotas-')
    writeTeamStorageMiniApp(dir)
    const runtime = new ArkmeDesktopMiniAppRuntime({
      extensionPost: vi.fn(async () => ({} as never)),
      runtimeInvoke: vi.fn(async () => ({ ok: true as const, result: {} })),
      currentUserId: async () => 11,
      webPort: 34570,
    })
    activeRuntimes.push(runtime)
    const opened = await runtime.openLocal({ distDir: dir })
    await runtime.confirmGrants({
      sessionId: opened.sessionId,
      grants: [{ scope: 'storage:team', range: 'selected_teams', allowed_team_ids: [101, 202, 303] }],
    })

    const bridgeCall = async (id: string, method: string, params: Record<string, unknown>) => {
      const res = await runtime.handleBridgeCall({
        sessionId: opened.sessionId,
        envelope: { v: 1, type: 'request', id, source: 'web', target: 'host', method, params },
      })
      return res.reply.result as { ok: boolean; data: unknown; error: { code: string; message: string } | null }
    }

    // F7a: batch > 50 items -> invalid_request
    const tooMany = Array.from({ length: 51 }, (_, i) => ({ collection: 'tasks', doc_id: `b_${i}`, payload: { i } }))
    const batchTooLarge = await bridgeCall('f7_batch', 'mp.teamCollection.upsert', { team_id: 101, items: tooMany })
    expect(batchTooLarge.ok).toBe(false)
    expect(batchTooLarge.error?.code).toBe('invalid_request')

    const delTooLarge = await bridgeCall('f7_del_batch', 'mp.teamCollection.delete', {
      team_id: 101,
      items: Array.from({ length: 51 }, (_, i) => ({ collection: 'tasks', doc_id: `d_${i}` })),
    })
    expect(delTooLarge.ok).toBe(false)
    expect(delTooLarge.error?.code).toBe('invalid_request')

    // F7b: single doc payload > 64 KiB -> quota_exceeded
    const bigPayload = await bridgeCall('f7_doc64k', 'mp.teamCollection.upsert', {
      team_id: 101,
      items: [{ collection: 'tasks', doc_id: 'huge', payload: { blob: 'a'.repeat(65 * 1024) } }],
    })
    expect(bigPayload.ok).toBe(false)
    expect(bigPayload.error?.code).toBe('quota_exceeded')

    // F7c: active docs > 2000 -> quota_exceeded (team 101)
    for (let batch = 0; batch < 40; batch++) {
      const items = Array.from({ length: 50 }, (_, j) => ({
        collection: 'tasks',
        doc_id: `doc_${batch * 50 + j}`,
        payload: { n: j },
      }))
      const res = await bridgeCall(`f7_fill_${batch}`, 'mp.teamCollection.upsert', { team_id: 101, items })
      expect(res.ok).toBe(true)
    }
    const over2000 = await bridgeCall('f7_over2000', 'mp.teamCollection.upsert', {
      team_id: 101,
      items: [{ collection: 'tasks', doc_id: 'doc_2001', payload: { n: 1 } }],
    })
    expect(over2000.ok).toBe(false)
    expect(over2000.error?.code).toBe('quota_exceeded')

    // F7d: bucket bytes > 10 MiB -> quota_exceeded (team 202: 170 * 60 KiB = 10.2 MiB)
    const chunk60k = 'b'.repeat(60 * 1024)
    let hitByteLimit = false
    for (let batch = 0; batch < 4 && !hitByteLimit; batch++) {
      const items = Array.from({ length: 50 }, (_, j) => ({
        collection: 'blobs',
        doc_id: `blob_${batch * 50 + j}`,
        payload: { data: chunk60k },
      }))
      const res = await bridgeCall(`f7_bytes_${batch}`, 'mp.teamCollection.upsert', { team_id: 202, items })
      if (!res.ok) {
        expect(res.error?.code).toBe('quota_exceeded')
        hitByteLimit = true
      }
    }
    expect(hitByteLimit).toBe(true)

    // F8: delete non-existent doc with idempotency_key must NOT pollute idempotency cache
    const ghostDel = await bridgeCall('f8_ghost', 'mp.teamCollection.delete', {
      team_id: 303,
      items: [{ collection: 'tasks', doc_id: 'ghost_1', idempotency_key: 'idem_ghost_1' }],
    })
    expect(ghostDel.ok).toBe(true)
    expect((ghostDel.data as { results: Array<Record<string, unknown>> }).results[0]).toMatchObject({
      status: 'applied',
      version: 0,
      seq: 0,
    })
    const createdGhost = await bridgeCall('f8_create', 'mp.teamCollection.upsert', {
      team_id: 303,
      items: [{ collection: 'tasks', doc_id: 'ghost_1', payload: { title: 'now real' } }],
    })
    expect(createdGhost.ok).toBe(true)
    const realDel = await bridgeCall('f8_real_del', 'mp.teamCollection.delete', {
      team_id: 303,
      items: [{ collection: 'tasks', doc_id: 'ghost_1', idempotency_key: 'idem_ghost_1' }],
    })
    expect(realDel.ok).toBe(true)
    const realDelItem = (realDel.data as { results: Array<Record<string, unknown>> }).results[0]!
    expect(realDelItem.idempotent_replay).toBeUndefined()
    expect(Number(realDelItem.seq)).toBeGreaterThan(0)
    const afterDelQuery = await bridgeCall('f8_query', 'mp.teamCollection.query', { team_id: 303, collection: 'tasks' })
    expect((afterDelQuery.data as { items: unknown[] }).items).toHaveLength(0)

    // F7e: idempotency cache capped at 2048 entries via FIFO eviction (team 303)
    for (let batch = 0; batch < 42; batch++) {
      const items = Array.from({ length: 50 }, (_, j) => ({
        collection: 'idem',
        doc_id: 'single',
        idempotency_key: `k_${batch * 50 + j}`,
        payload: { v: batch * 50 + j },
      }))
      const res = await bridgeCall(`f7_idem_${batch}`, 'mp.teamCollection.upsert', { team_id: 303, items })
      expect(res.ok).toBe(true)
    }
    const localBuckets = (runtime as unknown as { localTeamCollections: Map<string, { idempotency: Map<string, unknown> }> }).localTeamCollections
    const bucket303 = [...localBuckets.entries()].find(([k]) => k.endsWith('\x00303'))![1]
    expect(bucket303.idempotency.size).toBe(2048)

    // F9a: local sync with since_seq > bucket.seq returns full_resync_required: true
    const syncFuture = await bridgeCall('f9_future', 'mp.teamCollection.sync', {
      team_id: 303,
      collection: 'idem',
      since_seq: 999_999,
    })
    expect(syncFuture.ok).toBe(true)
    expect(syncFuture.data).toMatchObject({
      items: [],
      has_more: false,
      full_resync_required: true,
    })

    // F9b: buildDesktopBridgeScript mp.teamCollection.resync restarts runPass when catchUp observes latest_seq < anchor
    const script = buildDesktopBridgeScript({
      sessionId: 'sess_resync',
      extensionId: 'local-test',
      version: '1.0.0',
      name: 'ResyncTest',
      grantedPermissions: ['storage:team'],
      grants: [{ scope: 'storage:team', range: 'selected_teams', allowed_team_ids: [101] }],
    })
    let syncCallCount = 0
    let queryCallCount = 0
    const sandboxWindow: Record<string, unknown> = {
      addEventListener: () => {},
      removeEventListener: () => {},
      dispatchEvent: () => true,
      parent: {
        postMessage: (raw: Record<string, unknown>) => {
          if (!raw || raw.__arkme_miniapp_bridge_req__ !== true) return
          const msg = raw.envelope as Record<string, unknown>
          if (!msg || msg.type !== 'request') return
          let data: unknown = {}
          if (msg.method === 'mp.teamCollection.sync') {
            syncCallCount += 1
            if (syncCallCount === 1) {
              // First pass head check -> anchor = 50
              data = { team_id: 101, latest_seq: 50, items: [], has_more: false, full_resync_required: false }
            } else if (syncCallCount === 2) {
              // First pass catchUp sees rollback latest_seq = 5 (< anchor 50) without full_resync_required flag
              data = { team_id: 101, latest_seq: 5, items: [], has_more: false, full_resync_required: false }
            } else {
              // Second pass catchUp succeeds at latest_seq = 6
              data = {
                team_id: 101,
                latest_seq: 6,
                items: [{ collection: 'tasks', doc_id: 'fresh_doc', seq: 6, version: 1, payload: { ok: true }, deleted: false }],
                has_more: false,
                full_resync_required: false,
              }
            }
          } else if (msg.method === 'mp.teamCollection.query') {
            queryCallCount += 1
            data = {
              team_id: 101,
              latest_seq: queryCallCount === 1 ? 50 : 5,
              items: queryCallCount === 1
                ? [{ collection: 'tasks', doc_id: 'stale_doc', seq: 40, version: 1, payload: {}, deleted: false }]
                : [],
              has_more: false,
            }
          }
          queueMicrotask(() => {
            const receiver = sandboxWindow.__ARKME_BRIDGE_RECEIVE__ as (env: Record<string, unknown>) => void
            receiver({
              v: 1,
              type: 'response',
              id: msg.id,
              source: 'host',
              target: 'web',
              method: msg.method,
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
    const mp = sandboxWindow.mp as { teamCollection: { resync: (p: { team_id: number; collection: string }) => Promise<{ items: Array<{ doc_id: string }>; latest_seq: number }> } }
    const resynced = await mp.teamCollection.resync({ team_id: 101, collection: 'tasks' })
    expect(queryCallCount).toBe(2)
    expect(syncCallCount).toBe(3)
    expect(resynced.latest_seq).toBe(6)
    expect(resynced.items.map((d) => d.doc_id)).toEqual(['fresh_doc'])
  })

  it('F11: integrates real ArkmeService + TeamAppService through createArkmeHostApi HTTP endpoint (positive selected_teams grant & 403 non-member rejection)', async () => {
    const stateDir = makeTempDir('arkme-mp-real-service-state-')
    const distDir = makeTempDir('arkme-mp-real-service-dist-')
    writeTeamStorageMiniApp(distDir)

    let memberTeams = [
      { team_id: 701, name: '产品设计组', jotmo_id: 'team_design', role: 1 },
      { team_id: 702, name: '测试保障组', jotmo_id: 'team_qa', role: 2 },
    ]
    const base = 'http://127.0.0.1:9'
    const config = {
      environment: 'test',
      routePath: '/arkme-self/api',
      requestTimeoutMs: 5000,
      maxTextLength: 20000,
      interwovenMomentsEnabled: false,
      shareWebsite: base,
      authBaseUrl: base,
      subjectBaseUrl: base,
      teamBaseUrl: base,
      chatBaseUrl: base,
      recordBaseUrl: base,
      botBaseUrl: base,
      imBaseUrl: base,
      webrtcBaseUrl: base,
      worldBaseUrl: base,
      relationBaseUrl: base,
      intelligentBaseUrl: base,
      audioBaseUrl: base,
    } as ArkmeServiceConfig

    const sessionStore: ArkmeSessionStore = {
      read: async () => ({ userId: 11, accessToken: 'tok-real-11', refreshToken: 'ref-real-11' }),
      write: async () => {},
      delete: async () => {},
    }
    const mockFetch: typeof fetch = async (input) => {
      const url = new URL(String(input))
      if (url.pathname === '/api/v1/team/list-mine') {
        return new Response(
          stringifyOwnerJson({ code: 200, message: 'ok', data: { teams: memberTeams } }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        )
      }
      throw new Error(`Unexpected remote fetch: ${url.pathname}`)
    }
    const realService = new ArkmeService(config, sessionStore, new ArkmeStateStore(stateDir), mockFetch)

    const upsertCalls: Array<Record<string, unknown>> = []
    const miniAppRuntime = new ArkmeDesktopMiniAppRuntime({
      extensionPost: vi.fn(async (endpoint: string, body: Record<string, unknown>) => {
        if (endpoint === '/api/v1/miniapps/grants/get') throw Object.assign(new Error('not found'), { upstreamStatus: 404 })
        if (endpoint === '/api/v1/miniapps/grants/upsert-conditional') {
          upsertCalls.push(body)
          return { ok: true, grant_revision: upsertCalls.length } as never
        }
        return {} as never
      }),
      runtimeInvoke: vi.fn(async () => ({ ok: true as const, result: {} })),
      currentUserId: async () => 11,
      webPort: 34571,
    })
    activeRuntimes.push(miniAppRuntime)
    const opened = await miniAppRuntime.openLocal({
      distDir,
      extensionId: 'mp-55555555555555555555555555555555',
    })

    const server = createServer(createArkmeHostApi(realService, { miniAppDesktopRuntime: miniAppRuntime, expectedPort: 0 }))
    server.listen(0, '127.0.0.1')
    await once(server, 'listening')
    const port = (server.address() as { port: number }).port

    const postApi = async (operation: string, params: Record<string, unknown>) => {
      const resp = await fetch(`http://127.0.0.1:${port}/arkme-self/api`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ operation, params }),
      })
      const json = await resp.json() as { ok: boolean; value?: unknown; error?: { code: string; message: string } }
      return { status: resp.status, json }
    }

    try {
      // 1. Fetch teams via real ArkmeService -> TeamAppService over HTTP
      const teamsRes = await postApi('team.app.teams', {})
      expect(teamsRes.status).toBe(200)
      expect(teamsRes.json.ok).toBe(true)
      const teams = teamsRes.json.value as ArkmeTeam[]
      expect(teams).toHaveLength(2)
      const ref701 = teams.find((t) => t.jotmoId === 'team_design')!.teamRef
      const ref702 = teams.find((t) => t.jotmoId === 'team_qa')!.teamRef

      // 2. Grant selected_teams via HTTP -> createArkmeHostApi -> real ArkmeService.resolveMiniAppTeamGrantRefGroups
      const grantRes = await postApi('miniapps.desktop.grant', {
        sessionId: opened.sessionId,
        grants: [
          { scope: 'storage:team', range: 'selected_teams', allowedTeamRefs: [ref702, ref701] },
          { scope: 'team_agent:read', range: 'selected_teams', allowedTeamRefs: [ref701] },
        ],
      })
      expect(grantRes.status).toBe(200)
      expect(grantRes.json.ok).toBe(true)
      expect(JSON.stringify(grantRes.json.value)).not.toContain('allowed_team_ids')
      expect(upsertCalls[0]?.grants).toEqual([
        { scope: 'storage:team', range: 'selected_teams', allowed_team_ids: [701, 702] },
        { scope: 'team_agent:read', range: 'selected_teams', allowed_team_ids: [701] },
      ])

      // 3. Hydrate granted teamRefs via HTTP miniapps.desktop.grant-teams
      const hydrateRes = await postApi('miniapps.desktop.grant-teams', {
        sessionId: opened.sessionId,
        teamRefs: [ref701, ref702],
      })
      expect(hydrateRes.status).toBe(200)
      expect(hydrateRes.json.ok).toBe(true)
      expect(JSON.stringify(hydrateRes.json.value)).not.toContain('allowed_team_ids')
      expect(JSON.stringify(hydrateRes.json.value)).not.toContain('"team_id"')
      const hydrated = hydrateRes.json.value as { grantedTeamRefsByScope: Record<string, string[]> }
      expect(hydrated.grantedTeamRefsByScope['storage:team']).toEqual([ref701, ref702])
      expect(hydrated.grantedTeamRefsByScope['team_agent:read']).toEqual([ref701])

      // 4. Negative: user leaves team 702 -> HTTP 403 miniapp-grant-team-forbidden
      memberTeams = [{ team_id: 701, name: '产品设计组', jotmo_id: 'team_design', role: 1 }]
      const deniedRes = await postApi('miniapps.desktop.grant', {
        sessionId: opened.sessionId,
        grants: [{ scope: 'storage:team', range: 'selected_teams', allowedTeamRefs: [ref702] }],
      })
      expect(deniedRes.status).toBe(403)
      expect(deniedRes.json.ok).toBe(false)
      expect(deniedRes.json.error?.code).toBe('miniapp-grant-team-forbidden')
    } finally {
      server.close()
    }
  })
})
