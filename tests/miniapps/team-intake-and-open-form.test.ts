import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  ArkmeDesktopMiniAppRuntime,
  buildDesktopBridgeScript,
  MINIAPP_TASK_FORM_CODE_RE,
  MINIAPP_TRUSTED_TASK_FORM_URL_RE,
  openTrustedTaskFormExternalUrl,
  resolveMiniAppTaskFormUrl,
} from '../../src/miniapps/desktop-runtime.js'
import { MockMiniAppBridge } from '../helpers/miniapps-mock-bridge.js'
import { verifyMiniAppSDKTypesUpToDate } from '../../src/miniapps/openapi-sync.js'
import { createMiniAppSDK, createNodeMockTransport } from '../../src/miniapps/sdk-runtime.js'
import { applyDeterministicManifestFixes } from '../../src/miniapps/self-heal.js'
import {
  defaultMiniAppGrantRangeForScope,
  isValidMiniAppGrantRangeForScope,
} from '../../src/miniapps/types.js'
import {
  extractMiniAppScopesFromCode,
  validateMiniAppManifest,
  verifyMiniAppDirectory,
} from '../../src/miniapps/validator.js'
import { dispatchArkmeHostOperation } from '../../src/host-api.js'

const tempDirs: string[] = []
const activeRuntimes: ArkmeDesktopMiniAppRuntime[] = []

function makeTempDir(prefix: string): string {
  const dir = mkdtempSync(path.join(os.tmpdir(), prefix))
  tempDirs.push(dir)
  return dir
}

const MINIMAL_PNG = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==',
  'base64',
)

function writeTeamIntakeMiniApp(
  dir: string,
  opts?: {
    permissions?: Array<Record<string, unknown>>
    appJs?: string
    extraManifest?: Record<string, unknown>
  },
): void {
  mkdirSync(path.join(dir, 'assets'), { recursive: true })
  writeFileSync(path.join(dir, 'icon.png'), MINIMAL_PNG)
  writeFileSync(
    path.join(dir, 'manifest.json'),
    JSON.stringify(
      {
        format: 'arkme-miniapp',
        format_version: 2,
        name: '团队需求中枢',
        version: '1.0.0',
        min_bridge_version: '1.0.0',
        description: '团队需求收集、项目与知识库管理中枢',
        entry: 'index.html',
        icon: 'icon.png',
        display: { layout: 'responsive', ui_kit: 'arkme-v1' },
        permissions: opts?.permissions ?? [
          { scope: 'team_intake:read', required: true, default_range: 'selected_teams', reason: '读取已授权团队的需求池与知识库' },
          { scope: 'team_intake:write', required: false, default_range: 'selected_teams', reason: '在已授权团队中确认、流转和合并需求' },
          { scope: 'team_intake:manage', required: false, default_range: 'selected_teams', reason: '管理团队需求项目、知识库与表单绑定' },
          { scope: 'storage:team', required: false, default_range: 'selected_teams', reason: '保存团队自定义筛选视图' },
        ],
        allowed_external_urls: [],
        ...(opts?.extraManifest ?? {}),
      },
      null,
      2,
    ),
  )
  writeFileSync(
    path.join(dir, 'index.html'),
    `<!doctype html><html lang="zh-CN"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover"><title>团队需求中枢</title></head><body><main id="app">ok</main><script type="module" src="./assets/app.js"></script></body></html>`,
  )
  writeFileSync(
    path.join(dir, 'assets', 'app.js'),
    opts?.appJs ??
      `export async function boot() {
        await window.mp.data.teamIntake.query({ action: 'teams/list', payload: {} });
        await window.mp.data.teamIntake.mutate({ action: 'items/update', payload: { team_id: 101 } });
        await window.mp.data.teamIntake.manage({ action: 'projects/create', payload: { team_id: 101 } });
        await window.mp.teamCollection.query({ team_id: 101, collection: 'views' });
        await window.mp.ui.openTaskForm({ code: 'frm_intake_01' });
      }`,
  )
}

afterEach(async () => {
  while (activeRuntimes.length > 0) {
    const rt = activeRuntimes.pop()
    await rt?.close().catch(() => {})
  }
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()
    if (dir) rmSync(dir, { recursive: true, force: true })
  }
})

describe('team_intake:* scopes, CLI validator, self-heal, and SDK types sync', () => {
  it('enforces selected_teams/all ranges, write/manage->read dependency, room/conversation conflicts, storage:team coexistence, and static scope detection', () => {
    for (const scope of ['team_intake:read', 'team_intake:write', 'team_intake:manage'] as const) {
      expect(isValidMiniAppGrantRangeForScope(scope, 'selected_teams')).toBe(true)
      expect(isValidMiniAppGrantRangeForScope(scope, 'all')).toBe(true)
      expect(isValidMiniAppGrantRangeForScope(scope, 'created_by_app')).toBe(false)
      expect(isValidMiniAppGrantRangeForScope(scope, 'topics')).toBe(false)
      expect(isValidMiniAppGrantRangeForScope(scope, 'room')).toBe(false)
      expect(isValidMiniAppGrantRangeForScope(scope, 'conversation')).toBe(false)
      expect(defaultMiniAppGrantRangeForScope(scope)).toBe('selected_teams')
    }

    // Valid directory with team_intake:{read,write,manage} + storage:team + mp.ui.openTaskForm
    const validDir = makeTempDir('arkme-mp-team-intake-valid-')
    writeTeamIntakeMiniApp(validDir)
    const validReport = verifyMiniAppDirectory(validDir)
    expect(validReport.ok).toBe(true)
    expect(validReport.errors).toEqual([])
    expect(validReport.stats.detectedScopes).toEqual([
      'storage:team',
      'team_intake:manage',
      'team_intake:read',
      'team_intake:write',
    ])

    // Static scope extraction for dot, optional chaining, and literal call styles; openTaskForm needs no scope
    expect(extractMiniAppScopesFromCode('window.mp?.data?.teamIntake?.query({ action: "teams/list" })')).toEqual(['team_intake:read'])
    expect(extractMiniAppScopesFromCode('mp.call("mp.data.teamIntake.mutate", { action: "items/confirm" })')).toEqual(['team_intake:write'])
    expect(extractMiniAppScopesFromCode('mp.call("mp.data.teamIntake.manage", { action: "projects/create" })')).toEqual(['team_intake:manage'])
    expect(extractMiniAppScopesFromCode('window.mp.ui.openTaskForm({ code: "form_1234" })')).toEqual([])

    // Reject created_by_app on team_intake:*
    const badRange = validateMiniAppManifest({
      format: 'arkme-miniapp',
      format_version: 2,
      name: '需求中枢测试',
      version: '1.0.0',
      min_bridge_version: '1.0.0',
      description: '校验 team_intake 不允许 created_by_app',
      entry: 'index.html',
      icon: 'icon.png',
      permissions: [
        { scope: 'team_intake:read', required: true, default_range: 'created_by_app', reason: '读取团队需求' },
      ],
      allowed_external_urls: [],
    })
    expect(badRange.errors.some((e) => e.code === 'manifest_permission_range')).toBe(true)

    // Enforce write & manage requiring read
    const writeWithoutRead = validateMiniAppManifest({
      format: 'arkme-miniapp',
      format_version: 2,
      name: '需求写无读',
      version: '1.0.0',
      min_bridge_version: '1.0.0',
      description: '校验 write 依赖 read',
      entry: 'index.html',
      icon: 'icon.png',
      permissions: [
        { scope: 'team_intake:write', required: true, default_range: 'selected_teams', reason: '协作处理团队需求' },
      ],
      allowed_external_urls: [],
    })
    expect(writeWithoutRead.errors.some((e) => e.code === 'manifest_team_intake_permission_missing')).toBe(true)

    const manageWithoutRead = validateMiniAppManifest({
      format: 'arkme-miniapp',
      format_version: 2,
      name: '需求管无读',
      version: '1.0.0',
      min_bridge_version: '1.0.0',
      description: '校验 manage 依赖 read',
      entry: 'index.html',
      icon: 'icon.png',
      permissions: [
        { scope: 'team_intake:manage', required: true, default_range: 'selected_teams', reason: '管理团队需求项目' },
      ],
      allowed_external_urls: [],
    })
    expect(manageWithoutRead.errors.some((e) => e.code === 'manifest_team_intake_permission_missing')).toBe(true)

    // F7: required transitivity — write/manage required:true requires read required:true
    const optionalReadRequiredWrite = validateMiniAppManifest({
      format: 'arkme-miniapp',
      format_version: 2,
      name: '需求必需传递校验',
      version: '1.0.0',
      min_bridge_version: '1.0.0',
      description: '校验 read 可选但 write 必需时报错',
      entry: 'index.html',
      icon: 'icon.png',
      permissions: [
        { scope: 'team_intake:read', required: false, default_range: 'selected_teams', reason: '读取团队需求与知识库' },
        { scope: 'team_intake:write', required: true, default_range: 'selected_teams', reason: '协作处理团队需求' },
      ],
      allowed_external_urls: [],
    })
    expect(optionalReadRequiredWrite.errors.some((e) => e.code === 'manifest_team_intake_permission_missing')).toBe(true)

    const optionalReadRequiredManage = validateMiniAppManifest({
      format: 'arkme-miniapp',
      format_version: 2,
      name: '需求管理必需传递校验',
      version: '1.0.0',
      min_bridge_version: '1.0.0',
      description: '校验 read 可选但 manage 必需时报错',
      entry: 'index.html',
      icon: 'icon.png',
      permissions: [
        { scope: 'team_intake:read', required: false, default_range: 'selected_teams', reason: '读取团队需求与知识库' },
        { scope: 'team_intake:manage', required: true, default_range: 'selected_teams', reason: '管理团队需求项目与知识库' },
      ],
      allowed_external_urls: [],
    })
    expect(optionalReadRequiredManage.errors.some((e) => e.code === 'manifest_team_intake_permission_missing')).toBe(true)

    // Reject room:* and conversation:* coexistence
    const roomConflict = validateMiniAppManifest({
      format: 'arkme-miniapp',
      format_version: 2,
      name: '房间冲突',
      version: '1.0.0',
      min_bridge_version: '1.0.0',
      description: '校验 room 与 team_intake 互斥',
      entry: 'index.html',
      icon: 'icon.png',
      permissions: [
        { scope: 'room:session', required: true, default_range: 'room', reason: '进入房间对局' },
        { scope: 'team_intake:read', required: true, default_range: 'selected_teams', reason: '读取团队需求' },
      ],
      allowed_external_urls: [],
    })
    expect(roomConflict.errors.some((e) => e.code === 'manifest_room_personal_data_conflict')).toBe(true)

    const convConflict = validateMiniAppManifest({
      format: 'arkme-miniapp',
      format_version: 2,
      name: '对话冲突',
      version: '1.0.0',
      min_bridge_version: '1.0.0',
      description: '校验 conversation 与 team_intake 互斥',
      entry: 'index.html',
      icon: 'icon.png',
      conversation: { supported_kinds: ['group'] },
      permissions: [
        { scope: 'conversation:mount', required: true, default_range: 'conversation', reason: '在群聊挂载协作' },
        { scope: 'team_intake:read', required: true, default_range: 'selected_teams', reason: '读取团队需求' },
      ],
      allowed_external_urls: [],
    })
    expect(convConflict.errors.some((e) => e.code === 'manifest_conversation_personal_data_conflict')).toBe(true)

    // Self-heal never auto-adds high-risk team_intake:manage, but auto-adds team_intake:write + team_intake:read
    const healDir = makeTempDir('arkme-mp-team-intake-heal-')
    writeTeamIntakeMiniApp(healDir, {
      permissions: [],
      appJs: `export async function go() {
        await window.mp.data.teamIntake.mutate({ action: 'items/update', payload: { team_id: 101 } });
        await window.mp.data.teamIntake.manage({ action: 'projects/create', payload: { team_id: 101 } });
      }`,
    })
    const beforeHeal = verifyMiniAppDirectory(healDir)
    expect(beforeHeal.ok).toBe(false)
    applyDeterministicManifestFixes(path.join(healDir, 'manifest.json'), beforeHeal)
    const afterHeal = verifyMiniAppDirectory(healDir)
    expect(afterHeal.errors.some((e) => e.code === 'undeclared_permission' && e.message.includes('team_intake:manage'))).toBe(true)
    expect(afterHeal.errors.some((e) => e.code === 'undeclared_permission' && e.message.includes('team_intake:write'))).toBe(false)
    expect(afterHeal.errors.some((e) => e.code === 'manifest_team_intake_permission_missing')).toBe(false)

    // Round 2 F2: when manifest already declares team_intake:manage (without team_intake:read),
    // self-heal adds team_intake:read (with matching required: true) so validation passes.
    const healManageOnlyDir = makeTempDir('arkme-mp-team-intake-heal-manage-')
    writeTeamIntakeMiniApp(healManageOnlyDir, {
      permissions: [
        { scope: 'team_intake:manage', required: true, default_range: 'selected_teams', reason: '管理团队需求项目与知识库' },
      ],
      appJs: `export async function go() {
        await window.mp.data.teamIntake.manage({ action: 'projects/create', payload: { team_id: 101 } });
      }`,
    })
    const beforeManageHeal = verifyMiniAppDirectory(healManageOnlyDir)
    expect(beforeManageHeal.ok).toBe(false)
    expect(beforeManageHeal.errors.some((e) => e.code === 'manifest_team_intake_permission_missing')).toBe(true)
    const manageFixedCodes = applyDeterministicManifestFixes(path.join(healManageOnlyDir, 'manifest.json'), beforeManageHeal)
    expect(manageFixedCodes).toContain('manifest_team_intake_permission_missing')
    const afterManageHeal = verifyMiniAppDirectory(healManageOnlyDir)
    expect(afterManageHeal.ok).toBe(true)
    expect(afterManageHeal.errors).toEqual([])

    // Also upgrades existing optional team_intake:read to required:true when team_intake:manage is required:true
    const healManageReqDir = makeTempDir('arkme-mp-team-intake-heal-req-')
    writeTeamIntakeMiniApp(healManageReqDir, {
      permissions: [
        { scope: 'team_intake:read', required: false, default_range: 'selected_teams', reason: '读取团队需求与知识库' },
        { scope: 'team_intake:manage', required: true, default_range: 'selected_teams', reason: '管理团队需求项目与知识库' },
      ],
      appJs: `export async function go() {
        await window.mp.data.teamIntake.manage({ action: 'projects/create', payload: { team_id: 101 } });
      }`,
    })
    const beforeReqHeal = verifyMiniAppDirectory(healManageReqDir)
    expect(beforeReqHeal.ok).toBe(false)
    applyDeterministicManifestFixes(path.join(healManageReqDir, 'manifest.json'), beforeReqHeal)
    const afterReqHeal = verifyMiniAppDirectory(healManageReqDir)
    expect(afterReqHeal.ok).toBe(true)
    expect(afterReqHeal.errors).toEqual([])

    // SDK .d.ts stays byte-synced with openapi-sync generator
    expect(verifyMiniAppSDKTypesUpToDate().ok).toBe(true)
  })
})

describe('Desktop runtime mp.data.teamIntake.* forwarding & selected_teams gating', () => {
  it('exposes window.mp.data.teamIntake & window.mp.ui.openTaskForm, enforces grants + selected_teams, and forwards to queryTeamIntake/mutateTeamIntake/manageTeamIntake', async () => {
    const bridgeScript = buildDesktopBridgeScript('sess_intake_1')
    expect(bridgeScript).toContain('teamIntake:')
    expect(bridgeScript).toContain("call('mp.data.teamIntake.query'")
    expect(bridgeScript).toContain("call('mp.data.teamIntake.mutate'")
    expect(bridgeScript).toContain("call('mp.data.teamIntake.manage'")
    expect(bridgeScript).toContain("openTaskForm: function (p) { return call('mp.ui.openTaskForm', p || {}); }")

    const distDir = makeTempDir('arkme-mp-team-intake-rt-')
    writeTeamIntakeMiniApp(distDir)
    const extId = 'mp-abababababababababababababababab'
    const invokeCalls: Array<Record<string, unknown>> = []
    const runtime = new ArkmeDesktopMiniAppRuntime({
      extensionPost: vi.fn(async (endpoint: string) => {
        if (endpoint === '/api/v1/miniapps/grants/get') throw Object.assign(new Error('not found'), { upstreamStatus: 404 })
        return {} as never
      }),
      runtimeInvoke: vi.fn(async (body) => {
        invokeCalls.push(body)
        return { ok: true as const, result: { ok: true, op: body.operation_id, input: body.input } }
      }),
      currentUserId: async () => 11,
      webPort: 34567,
      environment: 'test',
    })
    activeRuntimes.push(runtime)

    const session = await runtime.openLocal({ distDir, extensionId: extId })

    // Capabilities advertise teamIntake and openTaskForm
    const readyRes = await runtime.handleBridgeCall({
      sessionId: session.sessionId,
      envelope: { v: 1, type: 'ready', source: 'web', target: 'host' },
    })
    const caps = (readyRes.reply?.params as { capabilities: Array<{ method: string }> }).capabilities.map((c) => c.method)
    expect(caps).toContain('mp.data.teamIntake.query')
    expect(caps).toContain('mp.data.teamIntake.mutate')
    expect(caps).toContain('mp.data.teamIntake.manage')
    expect(caps).toContain('mp.ui.openTaskForm')

    // Reject created_by_app on team_intake:*
    await expect(runtime.confirmGrants({
      sessionId: session.sessionId,
      grants: [{ scope: 'team_intake:read', range: 'created_by_app' }],
    })).rejects.toThrow(/selected_teams|all/)

    // Reject granting team_intake:write without team_intake:read
    await expect(runtime.confirmGrants({
      sessionId: session.sessionId,
      grants: [{ scope: 'team_intake:write', range: 'selected_teams', allowed_team_ids: [101] }],
    })).rejects.toThrow(/team_intake:read/)

    // F5: reject team_intake:write / team_intake:manage exceeding team_intake:read's team set
    await expect(runtime.confirmGrants({
      sessionId: session.sessionId,
      grants: [
        { scope: 'team_intake:read', range: 'selected_teams', allowed_team_ids: [101] },
        { scope: 'team_intake:write', range: 'selected_teams', allowed_team_ids: [202] },
      ],
    })).rejects.toThrow(/team_intake_scope_exceeds_read/)

    await expect(runtime.confirmGrants({
      sessionId: session.sessionId,
      grants: [
        { scope: 'team_intake:read', range: 'selected_teams', allowed_team_ids: [101] },
        { scope: 'team_intake:manage', range: 'all' },
      ],
    })).rejects.toThrow(/team_intake_scope_exceeds_read/)

    // Confirm selected_teams=[101] for read + write + manage
    await runtime.confirmGrants({
      sessionId: session.sessionId,
      grants: [
        { scope: 'team_intake:read', range: 'selected_teams', allowed_team_ids: [101] },
        { scope: 'team_intake:write', range: 'selected_teams', allowed_team_ids: [101] },
        { scope: 'team_intake:manage', range: 'selected_teams', allowed_team_ids: [101] },
      ],
    })

    // Query teams/list allowed under selected_teams
    const listRes = await runtime.handleBridgeCall({
      sessionId: session.sessionId,
      envelope: {
        v: 1, type: 'request', id: 'ti_q_list', source: 'web', target: 'host',
        method: 'mp.data.teamIntake.query',
        params: { action: ' teams/list ' },
      },
    })
    expect((listRes.reply?.result as { ok: boolean }).ok).toBe(true)
    expect(invokeCalls.at(-1)).toMatchObject({
      operation_id: 'queryTeamIntake',
      input: { action: 'teams/list' },
    })

    // Query / mutate / manage with authorized team_id=101 forward properly
    for (const [method, expectedOp, action] of [
      ['mp.data.teamIntake.query', 'queryTeamIntake', 'items/list'],
      ['mp.data.teamIntake.mutate', 'mutateTeamIntake', 'items/confirm'],
      ['mp.data.teamIntake.manage', 'manageTeamIntake', 'projects/create'],
    ] as const) {
      const res = await runtime.handleBridgeCall({
        sessionId: session.sessionId,
        envelope: {
          v: 1, type: 'request', id: `ok_${expectedOp}`, source: 'web', target: 'host',
          method,
          params: { action, payload: { team_id: 101, name: '需求池' } },
        },
      })
      expect((res.reply?.result as { ok: boolean }).ok).toBe(true)
      expect(invokeCalls.at(-1)).toMatchObject({
        operation_id: expectedOp,
        input: { action, payload: { team_id: 101, name: '需求池' } },
      })
    }

    // Unauthorized team_id=202 denied across query / mutate / manage
    const beforeDenied = invokeCalls.length
    for (const method of ['mp.data.teamIntake.query', 'mp.data.teamIntake.mutate', 'mp.data.teamIntake.manage'] as const) {
      const denied = await runtime.handleBridgeCall({
        sessionId: session.sessionId,
        envelope: {
          v: 1, type: 'request', id: `deny_${method}`, source: 'web', target: 'host',
          method,
          params: { action: 'items/list', payload: { team_id: 202 } },
        },
      })
      expect((denied.reply?.result as { ok: boolean; error: { code: string } }).error.code).toBe('permission_denied')
    }

    // mutate/manage cannot bypass team_id check using teams/list
    const mutateListDenied = await runtime.handleBridgeCall({
      sessionId: session.sessionId,
      envelope: {
        v: 1, type: 'request', id: 'deny_mut_list', source: 'web', target: 'host',
        method: 'mp.data.teamIntake.mutate',
        params: { action: 'teams/list', payload: {} },
      },
    })
    expect((mutateListDenied.reply?.result as { error: { code: string } }).error.code).toBe('permission_denied')

    // Non-plain params / missing action / array payload rejected as invalid_request
    const badAction = await runtime.handleBridgeCall({
      sessionId: session.sessionId,
      envelope: {
        v: 1, type: 'request', id: 'bad_action', source: 'web', target: 'host',
        method: 'mp.data.teamIntake.query',
        params: { action: '   ' },
      },
    })
    expect((badAction.reply?.result as { error: { code: string } }).error.code).toBe('invalid_request')

    const badPayload = await runtime.handleBridgeCall({
      sessionId: session.sessionId,
      envelope: {
        v: 1, type: 'request', id: 'bad_payload', source: 'web', target: 'host',
        method: 'mp.data.teamIntake.query',
        params: { action: 'items/list', payload: ['not-an-object'] },
      },
    })
    expect((badPayload.reply?.result as { error: { code: string } }).error.code).toBe('invalid_request')
    expect(invokeCalls.length).toBe(beforeDenied)
  })
})

describe('Controlled universal bridge mp.ui.openTaskForm({ code })', () => {
  it('validates code strictly and resolves trusted prod/test URLs without requiring any permission scope', async () => {
    expect(MINIAPP_TASK_FORM_CODE_RE.test('frm_Ab09-xyz')).toBe(true)
    expect(resolveMiniAppTaskFormUrl('frm_Ab09-xyz', 'prod')).toBe('https://app.jotmo.cc/f/frm_Ab09-xyz')
    expect(resolveMiniAppTaskFormUrl('frm_Ab09-xyz', 'test')).toBe('https://jotmo-app.senguo.me/f/frm_Ab09-xyz')
    expect(MINIAPP_TRUSTED_TASK_FORM_URL_RE.test('https://app.jotmo.cc/f/frm_Ab09-xyz')).toBe(true)
    expect(MINIAPP_TRUSTED_TASK_FORM_URL_RE.test('https://jotmo-app.senguo.me/f/frm_Ab09-xyz')).toBe(true)
    expect(MINIAPP_TRUSTED_TASK_FORM_URL_RE.test('https://evil.com/f/frm_Ab09-xyz')).toBe(false)

    // F1: openTrustedTaskFormExternalUrl validates URL and constructs safe OS opener argv
    const execCalls: Array<{ file: string; args: readonly string[] }> = []
    await openTrustedTaskFormExternalUrl('https://app.jotmo.cc/f/frm_Ab09-xyz', {
      platform: 'darwin',
      execCommand: async (file, args) => { execCalls.push({ file, args }) },
    })
    await openTrustedTaskFormExternalUrl('https://jotmo-app.senguo.me/f/frm_Ab09-xyz', {
      platform: 'win32',
      execCommand: async (file, args) => { execCalls.push({ file, args }) },
    })
    await openTrustedTaskFormExternalUrl('https://app.jotmo.cc/f/frm_Ab09-xyz', {
      platform: 'linux',
      execCommand: async (file, args) => { execCalls.push({ file, args }) },
    })
    expect(execCalls).toEqual([
      { file: '/usr/bin/open', args: ['https://app.jotmo.cc/f/frm_Ab09-xyz'] },
      { file: 'rundll32.exe', args: ['url.dll,FileProtocolHandler', 'https://jotmo-app.senguo.me/f/frm_Ab09-xyz'] },
      { file: 'xdg-open', args: ['https://app.jotmo.cc/f/frm_Ab09-xyz'] },
    ])
    await expect(
      openTrustedTaskFormExternalUrl('https://evil.com/f/frm_Ab09-xyz', {
        execCommand: async () => {},
      }),
    ).rejects.toThrow(/非受信任/)

    const distDir = makeTempDir('arkme-mp-open-form-')
    writeTeamIntakeMiniApp(distDir, { permissions: [] })

    // 1. PROD zero-permission session with openExternalUrl hook -> auto-confirmed, calls hook directly, no openUrl fallback
    const openedUrls: string[] = []
    const prodRuntime = new ArkmeDesktopMiniAppRuntime({
      extensionPost: vi.fn(async (endpoint: string) => {
        if (endpoint === '/api/v1/miniapps/grants/get') throw Object.assign(new Error('not found'), { upstreamStatus: 404 })
        return {} as never
      }),
      runtimeInvoke: vi.fn(async () => ({ ok: true as const, result: {} })),
      currentUserId: async () => 11,
      webPort: 34567,
      environment: 'prod',
      openExternalUrl: (url) => { openedUrls.push(url) },
    })
    activeRuntimes.push(prodRuntime)
    const prodSession = await prodRuntime.openLocal({ distDir })
    expect(prodSession.grantsConfirmed).toBe(true)

    const prodOk = await prodRuntime.handleBridgeCall({
      sessionId: prodSession.sessionId,
      envelope: {
        v: 1, type: 'request', id: 'form_prod_1', source: 'web', target: 'host',
        method: 'mp.ui.openTaskForm',
        params: { code: 'intake_Form-2026' },
      },
    })
    expect(prodOk.reply?.result).toEqual({
      ok: true,
      data: { opened: true, code: 'intake_Form-2026', url: 'https://app.jotmo.cc/f/intake_Form-2026' },
      error: null,
      meta: {},
    })
    expect(prodOk.openUrl).toBeUndefined()
    expect(openedUrls).toEqual(['https://app.jotmo.cc/f/intake_Form-2026'])

    // 2. F3: TEST session with declared permissions -> blocked BEFORE grantsConfirmed, allowed AFTER grantsConfirmed
    const unconfirmedDir = makeTempDir('arkme-mp-open-form-test-')
    writeTeamIntakeMiniApp(unconfirmedDir)
    const testRuntime = new ArkmeDesktopMiniAppRuntime({
      extensionPost: vi.fn(async (endpoint: string) => {
        if (endpoint === '/api/v1/miniapps/grants/get') throw Object.assign(new Error('not found'), { upstreamStatus: 404 })
        return {} as never
      }),
      runtimeInvoke: vi.fn(async () => ({ ok: true as const, result: {} })),
      currentUserId: async () => 11,
      webPort: 34567,
      environment: 'test',
    })
    activeRuntimes.push(testRuntime)
    const testSession = await testRuntime.openLocal({ distDir: unconfirmedDir })
    expect(testSession.grantsConfirmed).toBe(false)

    const preConsentBlocked = await testRuntime.handleBridgeCall({
      sessionId: testSession.sessionId,
      envelope: {
        v: 1, type: 'request', id: 'form_pre_consent', source: 'web', target: 'host',
        method: 'mp.ui.openTaskForm',
        params: { code: 'Ab12' },
      },
    })
    expect((preConsentBlocked.reply?.result as { ok: boolean; error: { code: string } }).error.code).toBe('permission_denied')
    expect(preConsentBlocked.openUrl).toBeUndefined()

    await testRuntime.confirmGrants({
      sessionId: testSession.sessionId,
      grants: [{ scope: 'team_intake:read', range: 'selected_teams', allowed_team_ids: [101] }],
    })

    const testOk = await testRuntime.handleBridgeCall({
      sessionId: testSession.sessionId,
      envelope: {
        v: 1, type: 'request', id: 'form_test_1', source: 'web', target: 'host',
        method: 'mp.ui.openTaskForm',
        params: { code: 'Ab12' },
      },
    })
    expect(testOk.reply?.result).toEqual({
      ok: true,
      data: { opened: true, code: 'Ab12', url: 'https://jotmo-app.senguo.me/f/Ab12' },
      error: null,
      meta: {},
    })
    expect(testOk.openUrl).toBe('https://jotmo-app.senguo.me/f/Ab12')

    // 3. F3: Per-session sliding-window rate limiter (max 5 calls / 60s -> 6th returns rate_limited)
    for (let k = 2; k <= 5; k++) {
      const okCall = await testRuntime.handleBridgeCall({
        sessionId: testSession.sessionId,
        envelope: {
          v: 1, type: 'request', id: `form_rl_${k}`, source: 'web', target: 'host',
          method: 'mp.ui.openTaskForm',
          params: { code: `Ab12_${k}` },
        },
      })
      expect((okCall.reply?.result as { ok: boolean }).ok).toBe(true)
    }
    const rateLimited = await testRuntime.handleBridgeCall({
      sessionId: testSession.sessionId,
      envelope: {
        v: 1, type: 'request', id: 'form_rl_6', source: 'web', target: 'host',
        method: 'mp.ui.openTaskForm',
        params: { code: 'Ab12_6' },
      },
    })
    const rlResult = rateLimited.reply?.result as { ok: boolean; error: { code: string }; meta: { retry_after_ms?: number } }
    expect(rlResult.ok).toBe(false)
    expect(rlResult.error.code).toBe('rate_limited')
    expect(rlResult.meta.retry_after_ms).toBeGreaterThan(0)
    expect(rateLimited.openUrl).toBeUndefined()

    // 3. Fail-closed against malicious / malformed codes
    const maliciousCodes: unknown[] = [
      '',
      '   ',
      'abc',
      'a'.repeat(65),
      'https://evil.com/phish',
      'http://app.jotmo.cc/f/abcd',
      'javascript:alert(1)',
      'data:text/html,<h1>x</h1>',
      '../admin',
      '../../etc/passwd',
      'abcd/efgh',
      'abcd\\efgh',
      'abcd?redirect=https://evil.com',
      'abcd#frag',
      'abcd%2f..',
      ' abcd ',
      'abcd\nefgh',
      123456,
      null,
      undefined,
      { code: 'abcd' },
    ]
    for (let i = 0; i < maliciousCodes.length; i++) {
      const res = await prodRuntime.handleBridgeCall({
        sessionId: prodSession.sessionId,
        envelope: {
          v: 1, type: 'request', id: `bad_code_${i}`, source: 'web', target: 'host',
          method: 'mp.ui.openTaskForm',
          params: { code: maliciousCodes[i] },
        },
      })
      const result = res.reply?.result as { ok: boolean; error: { code: string } }
      expect(result.ok).toBe(false)
      expect(result.error.code).toBe('invalid_request')
      expect(res.openUrl).toBeUndefined()
    }
    expect(openedUrls).toHaveLength(1)

    // 4. MockMiniAppBridge + SDK facade support teamIntake & openTaskForm
    const mockBridge = new MockMiniAppBridge({
      extensionId: 'mp-11111111111111111111111111111111',
      grantedPermissions: [
        { scope: 'team_intake:read', range: 'selected_teams', allowed_team_ids: [101] },
        { scope: 'team_intake:write', range: 'selected_teams', allowed_team_ids: [101] },
      ],
    })
    const sdk = createMiniAppSDK(createNodeMockTransport(mockBridge))
    await expect(sdk.ui.openTaskForm({ code: 'task_9988' })).resolves.toEqual({
      opened: true,
      code: 'task_9988',
      url: 'https://app.jotmo.cc/f/task_9988',
    })
    await expect(sdk.ui.openTaskForm({ code: '../evil' })).rejects.toMatchObject({ code: 'invalid_request' })
    await expect(sdk.data.teamIntake.query({ action: 'teams/list' })).resolves.toEqual({ teams: [], total: 0 })
    await expect(sdk.data.teamIntake.mutate({ action: 'items/confirm', payload: { team_id: 101 } })).resolves.toEqual({
      ok: true,
      action: 'items/confirm',
      updated: true,
    })
    await expect(sdk.data.teamIntake.mutate({ action: 'items/confirm', payload: { team_id: 202 } })).rejects.toMatchObject({
      code: 'permission_denied',
    })
  })

  it('host-api miniapps.desktop.open resolves launchTeamRef into host launchParams.team_id while stripping raw team_id from renderer summary', async () => {
    const capturedOpenCalls: Array<Record<string, unknown>> = []
    const fakeRuntime = {
      openCloud: vi.fn(async (input: Record<string, unknown>) => {
        capturedOpenCalls.push(input)
        return {
          sessionId: 'sess_open_team_1',
          sourceKind: 'cloud' as const,
          extensionId: String(input.extensionId),
          name: '团队需求中枢',
          description: '团队需求中枢',
          version: '1.0.0',
          entry: 'index.html',
          previewUrl: 'http://127.0.0.1:19999/miniapp-preview/sess_open_team_1/index.html',
          storageSchemaVersion: 1,
          grantsConfirmed: true,
          grantedPermissions: [],
          permissions: [],
          launchParams: input.launchParams as Record<string, string>,
          createdAt: Date.now(),
        }
      }),
    }
    const fakeService = {
      resolveMiniAppTeamGrantRefs: vi.fn(async (refs: readonly string[]) => {
        expect(refs).toEqual(['team-app-team.opaque-101'])
        return {
          teamIds: [101],
          validRefsByTeamId: new Map([[101, 'team-app-team.opaque-101']]),
          teamIdByRef: new Map([['team-app-team.opaque-101', 101]]),
        }
      }),
    }
    const res = await dispatchArkmeHostOperation(
      fakeService as never,
      'miniapps.desktop.open',
      {
        extensionId: 'mp-abababababababababababababababab',
        launchSource: 'team_detail',
        launchTeamRef: 'team-app-team.opaque-101',
        launchParams: {
          team_id: '999999', // Forged renderer team_id must be stripped and replaced by host-resolved 101
          Team_ID: '888888', // F2: case-variant forged key must also be stripped
          ' team_id ': '777777', // F2: whitespace-variant forged key must also be stripped
          team_jotmo_id: 'core_dev',
          entry: 'team_detail',
        },
      },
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
      fakeRuntime as never,
    ) as { launchParams?: Record<string, string> }

    // Host runtime receives the verified numeric team_id for window.mp.launchParams inside the sandboxed iframe
    expect(capturedOpenCalls[0]?.launchParams).toEqual({
      team_id: '101',
      team_jotmo_id: 'core_dev',
      entry: 'team_detail',
    })
    // Renderer summary never receives raw numeric team_id
    expect(res.launchParams).toEqual({
      team_jotmo_id: 'core_dev',
      entry: 'team_detail',
    })

    // F2: sanitizeMiniAppSessionForRenderer strips case/whitespace variants on miniapps.desktop.latest too
    const latestRuntime = {
      getLatestSession: () => ({
        sessionId: 'sess_latest_1',
        sourceKind: 'cloud' as const,
        extensionId: 'mp-abababababababababababababababab',
        name: '团队需求中枢',
        description: '团队需求中枢',
        version: '1.0.0',
        entry: 'index.html',
        previewUrl: 'http://127.0.0.1:19999/miniapp-preview/sess_latest_1/index.html',
        storageSchemaVersion: 1,
        grantsConfirmed: true,
        grantedPermissions: [],
        permissions: [],
        launchParams: {
          Team_ID: '101',
          ' team_id ': '101',
          team_jotmo_id: 'core_dev',
        },
        createdAt: Date.now(),
      }),
    }
    const latestRes = await dispatchArkmeHostOperation(
      fakeService as never,
      'miniapps.desktop.latest',
      {},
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
      latestRuntime as never,
    ) as { launchParams?: Record<string, string> }
    expect(latestRes.launchParams).toEqual({ team_jotmo_id: 'core_dev' })

    // R2-002: launchTeamRef resolution error MUST fail closed (never fall back to personal/global open without team_id)
    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {})
    try {
      const failingService = {
        resolveMiniAppTeamGrantRefs: vi.fn(async () => { throw new Error('stale teamRef') }),
      }
      const openCountBefore = capturedOpenCalls.length
      await expect(dispatchArkmeHostOperation(
        failingService as never,
        'miniapps.desktop.open',
        {
          extensionId: 'mp-abababababababababababababababab',
          launchSource: 'team_detail',
          launchTeamRef: 'team-app-team.stale-ref',
          launchParams: { team_jotmo_id: 'core_dev', entry: 'team_detail' },
        },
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
        fakeRuntime as never,
      )).rejects.toMatchObject({ code: 'miniapp-team-launch-resolve-failed', httpStatus: 503 })
      expect(capturedOpenCalls.length).toBe(openCountBefore)
      expect(warnSpy).toHaveBeenCalledWith(
        expect.stringContaining('failed to resolve launchTeamRef'),
        'stale teamRef',
      )
    } finally {
      warnSpy.mockRestore()
    }
  })
})
