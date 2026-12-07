import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import vm from 'node:vm'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { buildAuditMockBridgeScript } from '../../src/miniapps/audit.js'
import { ArkmeDesktopMiniAppRuntime } from '../../src/miniapps/desktop-runtime.js'
import { MockMiniAppBridge } from '../../src/miniapps/mock-bridge.js'
import { applyDeterministicManifestFixes } from '../../src/miniapps/self-heal.js'
import { MINIAPP_PLACEHOLDER_ICON_PNG_BASE64 } from '../../src/miniapps/template.js'
import { extractMiniAppScopesFromCode, validateMiniAppManifest, verifyMiniAppDirectory } from '../../src/miniapps/validator.js'
import { buildInitialSelectedGrants } from '../../src/client/ArkmeMiniAppPlayerModal.js'

const tempDirs: string[] = []
const activeRuntimes: ArkmeDesktopMiniAppRuntime[] = []

function makeTempDir(prefix: string): string {
  const dir = mkdtempSync(path.join(os.tmpdir(), prefix))
  tempDirs.push(dir)
  return dir
}

function writeAnniversaryMiniApp(dir: string): void {
  mkdirSync(dir, { recursive: true })
  writeFileSync(path.join(dir, 'manifest.json'), JSON.stringify({
    format: 'arkme-miniapp',
    format_version: 1,
    name: '纪念日',
    version: '1.0.0',
    min_bridge_version: '1.0.0',
    description: '官方多源纪念日识别、农历倒计时与手动管理小程序',
    entry: 'index.html',
    icon: 'icon.png',
    permissions: [
      { scope: 'anniversary:read', required: true, default_range: 'all', reason: '读取已保存纪念日、待确认发现与原文证据' },
      { scope: 'anniversary:write', required: true, default_range: 'all', reason: '新增、编辑、确认、忽略与移除纪念日' },
      { scope: 'anniversary:manage', required: true, default_range: 'all', reason: '管理多源纪念日分析任务与切换分析模型' },
    ],
    allowed_external_urls: [],
  }))
  writeFileSync(path.join(dir, 'index.html'), '<!doctype html><html><head><meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover"><title>Anniversary</title></head><body><script type="module" src="./app.js"></script></body></html>')
  writeFileSync(path.join(dir, 'app.js'), [
    'async function boot() {',
    '  await window.mp.data.anniversary.home.get({});',
    '  await window.mp.data.anniversary.detail.get({ candidate_id: "cand_1" });',
    '  await window.mp.data.anniversary.evidence.open({ candidate_id: "cand_1", message_id: "msg_1" });',
    '  await window.mp.data.anniversary.models.get();',
    '  await window.mp.data.anniversary.progress.get();',
    '  await window.mp.data.anniversary.candidate.confirm({ candidate_id: "cand_1", calendar_type: "solar", origin_month: 5, origin_day: 20 });',
    '  await window.mp.data.anniversary.candidate.dismiss({ candidate_id: "cand_2" });',
    '  await window.mp.data.anniversary.item.create({ title: "妈妈生日", calendar_type: "lunar", origin_month: 8, origin_day: 15 });',
    '  await window.mp.data.anniversary.item.delete({ candidate_id: "manual:1" });',
    '  await window.mp.data.anniversary.analysis.refresh({});',
    '  await window.mp.data.anniversary.analysis.stop();',
    '  await window.mp.data.anniversary.model.activate({ route_key: "dashscope/qwen" });',
    '}',
    'void boot();',
  ].join('\n'))
  writeFileSync(path.join(dir, 'icon.png'), Buffer.from(MINIAPP_PLACEHOLDER_ICON_PNG_BASE64, 'base64'))
}

afterEach(async () => {
  while (activeRuntimes.length > 0) {
    await activeRuntimes.pop()!.close()
  }
  while (tempDirs.length > 0) {
    rmSync(tempDirs.pop()!, { recursive: true, force: true })
  }
})

describe('MiniApp Anniversary Platform (12 primitives & anniversary:* scopes)', () => {
  it('validates anniversary:* scopes as all-only, blocks room/conversation coexistence, and extracts all 12 calls', () => {
    const dir = makeTempDir('arkme-mp-annv-valid-')
    writeAnniversaryMiniApp(dir)
    const report = verifyMiniAppDirectory(dir)
    expect(report.ok).toBe(true)
    expect(report.stats.detectedScopes).toEqual(['anniversary:manage', 'anniversary:read', 'anniversary:write'])

    // Static extraction for string literal invocations
    expect(extractMiniAppScopesFromCode('mp.call("mp.data.anniversary.home.get", {})')).toEqual(['anniversary:read'])
    expect(extractMiniAppScopesFromCode('mp.call("mp.data.anniversary.item.create", {})')).toEqual(['anniversary:write'])
    expect(extractMiniAppScopesFromCode('mp.call("mp.data.anniversary.analysis.refresh", {})')).toEqual(['anniversary:manage'])

    // Reject non-all default_range
    const badRange = validateMiniAppManifest({
      format: 'arkme-miniapp',
      format_version: 1,
      name: '纪念日测试',
      version: '1.0.0',
      min_bridge_version: '1.0.0',
      description: '测试纪念日权限范围',
      entry: 'index.html',
      icon: 'icon.png',
      permissions: [{ scope: 'anniversary:read', required: true, default_range: 'created_by_app', reason: '读取纪念日' }],
      allowed_external_urls: [],
    })
    expect(badRange.errors.some((e) => e.code === 'manifest_permission_range')).toBe(true)

    // Reject room:* coexistence with anniversary:*
    const roomConflict = validateMiniAppManifest({
      format: 'arkme-miniapp',
      format_version: 1,
      name: '房间冲突',
      version: '1.0.0',
      min_bridge_version: '1.0.0',
      description: '测试房间隔离',
      entry: 'index.html',
      icon: 'icon.png',
      room: { min_seats: 2, max_seats: 4 },
      permissions: [
        { scope: 'room:session', required: true, default_range: 'room', reason: '房间' },
        { scope: 'anniversary:read', required: true, default_range: 'all', reason: '纪念日' },
      ],
      allowed_external_urls: [],
    })
    expect(roomConflict.errors.some((e) => e.code === 'manifest_room_personal_data_conflict')).toBe(true)

    // Reject conversation:* coexistence with anniversary:*
    const convConflict = validateMiniAppManifest({
      format: 'arkme-miniapp',
      format_version: 1,
      name: '对话冲突',
      version: '1.0.0',
      min_bridge_version: '1.0.0',
      description: '测试对话隔离',
      entry: 'index.html',
      icon: 'icon.png',
      conversation: { supported_kinds: ['group'] },
      permissions: [
        { scope: 'conversation:mount', required: true, default_range: 'conversation', reason: '挂载' },
        { scope: 'anniversary:manage', required: true, default_range: 'all', reason: '管理纪念日' },
      ],
      allowed_external_urls: [],
    })
    expect(convConflict.errors.some((e) => e.code === 'manifest_conversation_personal_data_conflict')).toBe(true)

    // Self-heal never auto-adds high-risk anniversary:manage
    const healDir = makeTempDir('arkme-mp-annv-heal-')
    writeAnniversaryMiniApp(healDir)
    const manifestPath = path.join(healDir, 'manifest.json')
    writeFileSync(manifestPath, JSON.stringify({
      format: 'arkme-miniapp',
      format_version: 1,
      name: '自愈测试',
      version: '1.0.0',
      min_bridge_version: '1.0.0',
      description: '高敏权限不自动补写',
      entry: 'index.html',
      icon: 'icon.png',
      permissions: [],
      allowed_external_urls: [],
    }))
    const beforeHeal = verifyMiniAppDirectory(healDir)
    expect(beforeHeal.ok).toBe(false)
    applyDeterministicManifestFixes(manifestPath, beforeHeal)
    const afterHeal = verifyMiniAppDirectory(healDir)
    expect(afterHeal.errors.some((e) => e.code === 'undeclared_permission' && e.message.includes('anniversary:manage'))).toBe(true)
  })

  it('forwards all 12 mp.data.anniversary.* primitives in ArkmeDesktopMiniAppRuntime with validation & native confirmations', async () => {
    const distDir = makeTempDir('arkme-mp-annv-rt-')
    writeAnniversaryMiniApp(distDir)
    const runtimeInvoke = vi.fn(async (req: { operation_id: string; input: Record<string, unknown> }) => ({
      ok: true as const,
      result: { operation_id: req.operation_id, echoed: req.input },
    }))
    const runtime = new ArkmeDesktopMiniAppRuntime({
      extensionPost: vi.fn(async () => ({}) as never),
      runtimeInvoke,
      currentUserId: async () => 11,
    })
    activeRuntimes.push(runtime)

    const session = await runtime.openLocal({
      distDir,
      extensionId: 'mp-47fcb615044c4a8daa6f2d7b78137d6b',
    })
    expect(session.grantsConfirmed).toBe(false)
    expect(session.permissions.every((p) => p.default_range === 'all')).toBe(true)

    const initialGrants = buildInitialSelectedGrants(session)
    expect(initialGrants['anniversary:read']).toEqual({ enabled: true, range: 'all' })
    expect(initialGrants['anniversary:write']).toEqual({ enabled: true, range: 'all' })
    expect(initialGrants['anniversary:manage']).toEqual({ enabled: true, range: 'all' })

    // Injected bridge shim exposes window.mp.data.anniversary.* and modal timeouts
    const bridgeScriptRes = await fetch(new URL('./__arkme_desktop_mp_bridge__.js', session.previewUrl), {
      headers: { 'Sec-Fetch-Dest': 'script' },
    })
    expect(bridgeScriptRes.status).toBe(200)
    const bridgeJs = await bridgeScriptRes.text()
    expect(bridgeJs).toContain('mp.data.anniversary.home.get')
    expect(bridgeJs).toContain('mp.data.anniversary.item.delete')
    expect(bridgeJs).toContain('mp.data.anniversary.analysis.stop')
    expect(bridgeJs).toContain('mp.data.anniversary.model.activate')

    // Reject non-all grant range
    await expect(runtime.confirmGrants({
      sessionId: session.sessionId,
      grants: [{ scope: 'anniversary:read', range: 'created_by_app' }],
    })).rejects.toThrow('range="all"')

    // Unconfirmed session cannot call anniversary primitives
    const denied = await runtime.handleBridgeCall({
      sessionId: session.sessionId,
      envelope: { v: 1, type: 'request', id: 'deny_1', source: 'web', target: 'host', method: 'mp.data.anniversary.home.get', params: {} },
    })
    expect(denied.reply?.result?.ok).toBe(false)
    expect(denied.reply?.result?.error?.code).toBe('permission_denied')

    // Confirm all three anniversary:* grants with range="all"
    await runtime.confirmGrants({
      sessionId: session.sessionId,
      grants: [
        { scope: 'anniversary:read', range: 'all' },
        { scope: 'anniversary:write', range: 'all' },
        { scope: 'anniversary:manage', range: 'all' },
      ],
    })

    // Capabilities payload advertises all 12 methods
    const caps = await runtime.handleBridgeCall({
      sessionId: session.sessionId,
      envelope: { v: 1, type: 'ready', source: 'web', target: 'host' },
    })
    const capMethods = ((caps.reply?.params as { capabilities: Array<{ method: string }> }).capabilities).map((c) => c.method)
    expect(capMethods).toContain('mp.data.anniversary.home.get')
    expect(capMethods).toContain('mp.data.anniversary.model.activate')

    // Input validation fails fast with invalid_request BEFORE confirmation or runtimeInvoke
    const invalidCases: Array<[string, Record<string, unknown>]> = [
      ['mp.data.anniversary.detail.get', { candidate_id: '  ' }],
      ['mp.data.anniversary.evidence.open', { candidate_id: 'cand_1', message_id: '' }],
      ['mp.data.anniversary.models.get', { extra: 1 }],
      ['mp.data.anniversary.progress.get', { extra: 1 }],
      ['mp.data.anniversary.candidate.confirm', { candidate_id: 'cand_1', calendar_type: 'solar', origin_month: 13, origin_day: 1 }],
      ['mp.data.anniversary.candidate.confirm', { candidate_id: 'cand_1', calendar_type: 'solar', origin_year: 2026, origin_month: 2, origin_day: 29 }],
      ['mp.data.anniversary.candidate.confirm', { candidate_id: 'cand_1', calendar_type: 'lunar', origin_month: 8, origin_day: 31 }],
      ['mp.data.anniversary.candidate.dismiss', { candidate_id: '' }],
      ['mp.data.anniversary.item.create', { title: '', calendar_type: 'lunar', origin_month: 8, origin_day: 15 }],
      ['mp.data.anniversary.item.create', { title: '非法公历', calendar_type: 'solar', origin_year: 2026, origin_month: 2, origin_day: 30 }],
      ['mp.data.anniversary.item.create', { title: '非法小月', calendar_type: 'solar', origin_year: 2026, origin_month: 4, origin_day: 31 }],
      ['mp.data.anniversary.item.create', { title: '公历闰月', calendar_type: 'solar', origin_year: 2024, origin_month: 2, origin_day: 29, is_lunar_leap_month: true }],
      ['mp.data.anniversary.item.create', { title: '非法农历', calendar_type: 'lunar', origin_month: 8, origin_day: 31 }],
      ['mp.data.anniversary.item.delete', { candidate_id: '' }],
      ['mp.data.anniversary.analysis.refresh', { extra: true }],
      ['mp.data.anniversary.analysis.stop', { extra: 1 }],
      ['mp.data.anniversary.model.activate', { route_key: '' }],
    ]
    for (const [idx, [method, params]] of invalidCases.entries()) {
      const res = await runtime.handleBridgeCall({
        sessionId: session.sessionId,
        envelope: { v: 1, type: 'request', id: `inv_${idx}`, source: 'web', target: 'host', method, params },
      })
      expect(res.requiresConfirmation).toBeUndefined()
      expect(res.reply?.result?.ok).toBe(false)
      expect(res.reply?.result?.error?.code).toBe('invalid_request')
    }
    expect(runtimeInvoke).not.toHaveBeenCalled()

    // Normal calls forward directly to runtimeInvoke with exact operation_id
    const directCalls: Array<[string, Record<string, unknown>, string]> = [
      ['mp.data.anniversary.home.get', {}, 'getAnniversaryHome'],
      ['mp.data.anniversary.detail.get', { candidate_id: 'cand_1' }, 'getAnniversaryDetail'],
      ['mp.data.anniversary.evidence.open', { candidate_id: 'cand_1', message_id: 'msg_1' }, 'openAnniversaryEvidence'],
      ['mp.data.anniversary.models.get', {}, 'getAnniversaryModels'],
      ['mp.data.anniversary.progress.get', {}, 'getAnniversaryProgress'],
      ['mp.data.anniversary.candidate.confirm', { candidate_id: 'cand_1', calendar_type: 'lunar', origin_month: 8, origin_day: 15, is_lunar_leap_month: false }, 'confirmAnniversaryCandidate'],
      ['mp.data.anniversary.candidate.dismiss', { candidate_id: 'cand_2' }, 'dismissAnniversaryCandidate'],
      ['mp.data.anniversary.item.create', { title: '妈妈生日', calendar_type: 'solar', origin_month: 5, origin_day: 20 }, 'createManualAnniversary'],
      ['mp.data.anniversary.item.create', { title: '闰年周期纪念日', calendar_type: 'solar', origin_year: 0, origin_month: 2, origin_day: 29 }, 'createManualAnniversary'],
      ['mp.data.anniversary.item.create', { title: '农历三十', calendar_type: 'lunar', origin_month: 12, origin_day: 30 }, 'createManualAnniversary'],
      ['mp.data.anniversary.analysis.refresh', {}, 'refreshAnniversaryAnalysis'],
    ]
    for (const [idx, [method, params, expectedOp]] of directCalls.entries()) {
      const res = await runtime.handleBridgeCall({
        sessionId: session.sessionId,
        envelope: { v: 1, type: 'request', id: `ok_${idx}`, source: 'web', target: 'host', method, params },
      })
      expect(res.requiresConfirmation).toBeUndefined()
      expect(res.reply?.result?.ok).toBe(true)
      expect((res.reply?.result?.data as { operation_id: string }).operation_id).toBe(expectedOp)
    }

    // High-risk calls require confirmation token before forwarding
    const gatedCalls: Array<[string, Record<string, unknown>, string, boolean]> = [
      ['mp.data.anniversary.item.delete', { candidate_id: 'manual:1' }, 'deleteSavedAnniversary', true],
      ['mp.data.anniversary.analysis.stop', {}, 'stopAnniversaryAnalysis', false],
      ['mp.data.anniversary.model.activate', { route_key: 'dashscope/qwen' }, 'activateAnniversaryModel', false],
    ]
    for (const [idx, [method, params, expectedOp, destructive]] of gatedCalls.entries()) {
      const first = await runtime.handleBridgeCall({
        sessionId: session.sessionId,
        envelope: { v: 1, type: 'request', id: `gate_${idx}`, source: 'web', target: 'host', method, params },
      })
      expect(first.requiresConfirmation).toBe(true)
      expect(first.confirmation?.isDestructive).toBe(destructive)
      const second = await runtime.handleBridgeCall({
        sessionId: session.sessionId,
        confirmationToken: first.confirmation!.token,
        envelope: { v: 1, type: 'request', id: `gate_${idx}_ok`, source: 'web', target: 'host', method, params },
      })
      expect(second.requiresConfirmation).toBeUndefined()
      expect(second.reply?.result?.ok).toBe(true)
      expect((second.reply?.result?.data as { operation_id: string }).operation_id).toBe(expectedOp)
    }

    // MockMiniAppBridge enforces all-only grants and confirmations too
    const mock = new MockMiniAppBridge({
      extensionId: 'mp-47fcb615044c4a8daa6f2d7b78137d6b',
      grantedPermissions: [
        { scope: 'anniversary:read', range: 'all' },
        { scope: 'anniversary:write', range: 'all' },
        { scope: 'anniversary:manage', range: 'all' },
      ],
      confirmAction: () => false,
    })
    const mockHome = mock.receive({ v: 1, type: 'request', id: 'm1', source: 'web', target: 'host', method: 'mp.data.anniversary.home.get', params: {} })
    expect(mockHome.result?.ok).toBe(true)
    const mockDelRejected = mock.receive({ v: 1, type: 'request', id: 'm2', source: 'web', target: 'host', method: 'mp.data.anniversary.item.delete', params: { candidate_id: 'manual:1' } })
    expect(mockDelRejected.result?.ok).toBe(false)
    expect(mockDelRejected.result?.error?.code).toBe('confirmation_rejected')
    const mockBadDate = mock.receive({ v: 1, type: 'request', id: 'm3', source: 'web', target: 'host', method: 'mp.data.anniversary.item.create', params: { title: '非法', calendar_type: 'solar', origin_year: 2026, origin_month: 2, origin_day: 30 } })
    expect(mockBadDate.result?.ok).toBe(false)
    expect(mockBadDate.result?.error?.code).toBe('invalid_request')
    const mockBadLunar = mock.receive({ v: 1, type: 'request', id: 'm4', source: 'web', target: 'host', method: 'mp.data.anniversary.item.create', params: { title: '非法农历', calendar_type: 'lunar', origin_month: 8, origin_day: 31 } })
    expect(mockBadLunar.result?.ok).toBe(false)
    expect(mockBadLunar.result?.error?.code).toBe('invalid_request')

    // Audit mock bridge script matches MockMiniAppBridge top-level response contract across all 12 anniversary primitives
    const mockApprove = new MockMiniAppBridge({
      extensionId: 'mp-47fcb615044c4a8daa6f2d7b78137d6b',
      grantedPermissions: [
        { scope: 'anniversary:read', range: 'all' },
        { scope: 'anniversary:write', range: 'all' },
        { scope: 'anniversary:manage', range: 'all' },
      ],
      confirmAction: () => true,
    })
    const auditScript = buildAuditMockBridgeScript({
      manifest: {
        format: 'arkme-miniapp',
        format_version: 1,
        name: '纪念日',
        version: '1.0.3',
        min_bridge_version: '1.0.0',
        description: '官方多源纪念日识别小程序',
        entry: 'index.html',
        icon: 'icon.png',
        permissions: [
          { scope: 'anniversary:read', required: true, default_range: 'all', reason: '读取纪念日' },
          { scope: 'anniversary:write', required: true, default_range: 'all', reason: '保存纪念日' },
          { scope: 'anniversary:manage', required: true, default_range: 'all', reason: '分析与模型管理' },
        ],
        allowed_external_urls: [],
      } as any,
      themeMode: 'light',
    })
    const auditCtx: any = {
      window: {},
      addEventListener() {},
      removeEventListener() {},
      document: { documentElement: { style: { setProperty() {} }, setAttribute() {} }, addEventListener() {} },
      console,
      Promise,
      Date,
      setTimeout,
      clearTimeout,
    }
    auditCtx.window = auditCtx
    vm.runInNewContext(auditScript, auditCtx)
    const parityCases: Array<[string, () => Promise<any>, Record<string, unknown>]> = [
      ['mp.data.anniversary.home.get', () => auditCtx.window.mp.data.anniversary.home.get({}), {}],
      ['mp.data.anniversary.detail.get', () => auditCtx.window.mp.data.anniversary.detail.get({ candidate_id: 'cand_1' }), { candidate_id: 'cand_1' }],
      ['mp.data.anniversary.evidence.open', () => auditCtx.window.mp.data.anniversary.evidence.open({ candidate_id: 'cand_1', message_id: 'msg_1' }), { candidate_id: 'cand_1', message_id: 'msg_1' }],
      ['mp.data.anniversary.models.get', () => auditCtx.window.mp.data.anniversary.models.get({}), {}],
      ['mp.data.anniversary.progress.get', () => auditCtx.window.mp.data.anniversary.progress.get({}), {}],
      ['mp.data.anniversary.candidate.confirm', () => auditCtx.window.mp.data.anniversary.candidate.confirm({ candidate_id: 'cand_1' }), { candidate_id: 'cand_1' }],
      ['mp.data.anniversary.candidate.dismiss', () => auditCtx.window.mp.data.anniversary.candidate.dismiss({ candidate_id: 'cand_1' }), { candidate_id: 'cand_1' }],
      ['mp.data.anniversary.item.create', () => auditCtx.window.mp.data.anniversary.item.create({ title: '测试', calendar_type: 'solar', origin_month: 5, origin_day: 20 }), { title: '测试', calendar_type: 'solar', origin_month: 5, origin_day: 20 }],
      ['mp.data.anniversary.item.delete', () => auditCtx.window.mp.data.anniversary.item.delete({ candidate_id: 'manual:1' }), { candidate_id: 'manual:1' }],
      ['mp.data.anniversary.analysis.refresh', () => auditCtx.window.mp.data.anniversary.analysis.refresh({}), {}],
      ['mp.data.anniversary.analysis.stop', () => auditCtx.window.mp.data.anniversary.analysis.stop({}), {}],
      ['mp.data.anniversary.model.activate', () => auditCtx.window.mp.data.anniversary.model.activate({ route_key: 'default' }), { route_key: 'default' }],
    ]
    for (const [idx, [method, invokeAudit, params]] of parityCases.entries()) {
      const auditData = await invokeAudit()
      const mockRes = mockApprove.receive({ v: 1, type: 'request', id: `p_${idx}`, source: 'web', target: 'host', method, params })
      expect(mockRes.result?.ok).toBe(true)
      expect(Object.keys(auditData).sort()).toEqual(Object.keys(mockRes.result!.data as Record<string, unknown>).sort())
    }
  })
})
