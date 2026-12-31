import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { ArkmeDesktopMiniAppRuntime } from '../../src/miniapps/desktop-runtime.js'
import { MockMiniAppBridge } from '../helpers/miniapps-mock-bridge.js'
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

function writeEventMiniApp(dir: string): void {
  mkdirSync(dir, { recursive: true })
  writeFileSync(path.join(dir, 'manifest.json'), JSON.stringify({
    format: 'arkme-miniapp',
    format_version: 1,
    name: '事件订阅',
    version: '1.0.1',
    min_bridge_version: '1.0.0',
    description: '官方事件订阅与规则管理小程序',
    entry: 'index.html',
    icon: 'icon.png',
    permissions: [
      { scope: 'event:read', required: true, default_range: 'all', reason: '读取事件广场与事件流' },
      { scope: 'event:write', required: true, default_range: 'all', reason: '订阅事件与创建规则' },
      { scope: 'event:manage', required: true, default_range: 'all', reason: '管理识别渠道与事件模型' },
    ],
    allowed_external_urls: [],
  }))
  writeFileSync(path.join(dir, 'index.html'), '<!doctype html><html><head><meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover"><title>Events</title></head><body><script type="module" src="./app.js"></script></body></html>')
  writeFileSync(path.join(dir, 'app.js'), [
    'async function boot() {',
    '  await window.mp.data.event.catalog.list({});',
    '  await window.mp.data.event.stream.query({});',
    '  await window.mp.data.event.detail.get({ event_id: "study" });',
    '  await window.mp.data.event.note.create({ text: "记一笔" });',
    '  await window.mp.data.event.record.feedback({ event_record_id: "rec_1", action: "dismiss" });',
    '  await window.mp.data.event.subscription.set({ event_id: "study", subscribed: true });',
    '  await window.mp.data.event.rule.draft({ message: "每天喝水" });',
    '  await window.mp.data.event.rule.confirm({ draft_id: "d1", request_id: "r1" });',
    '  await window.mp.data.event.rule.update({ event_id: "custom_1" });',
    '  await window.mp.data.event.rule.delete({ event_id: "custom_1" });',
    '  await window.mp.data.event.settings.getSourceScope();',
    '  await window.mp.data.event.settings.setSourceScope({ source_channels: ["quick_note"] });',
    '  await window.mp.data.event.model.list();',
    '  await window.mp.data.event.model.mutate({ action: "activate", route_key: "dashscope/qwen" });',
    '  await window.mp.data.event.process.trigger({});',
    '  await window.mp.data.event.process.recalibrate({ range_key: "30d" });',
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

describe('MiniApp Event Platform (16 primitives & event:* scopes)', () => {
  it('validates event:* scopes as all-only, blocks room/conversation coexistence, and extracts all 16 calls', () => {
    const dir = makeTempDir('arkme-mp-event-valid-')
    writeEventMiniApp(dir)
    const report = verifyMiniAppDirectory(dir)
    expect(report.ok).toBe(true)
    expect(report.stats.detectedScopes).toEqual(['event:manage', 'event:read', 'event:write'])

    // Static extraction for string literal invocations as well
    expect(extractMiniAppScopesFromCode('mp.call("mp.data.event.catalog.list", {})')).toEqual(['event:read'])
    expect(extractMiniAppScopesFromCode('mp.call("mp.data.event.rule.confirm", {})')).toEqual(['event:write'])
    expect(extractMiniAppScopesFromCode('mp.call("mp.data.event.process.recalibrate", {})')).toEqual(['event:manage'])

    // Reject non-all default_range
    const badRange = validateMiniAppManifest({
      format: 'arkme-miniapp',
      format_version: 1,
      name: '事件测试',
      version: '1.0.0',
      min_bridge_version: '1.0.0',
      description: '测试事件权限范围',
      entry: 'index.html',
      icon: 'icon.png',
      permissions: [{ scope: 'event:read', required: true, default_range: 'created_by_app', reason: '读取事件' }],
      allowed_external_urls: [],
    })
    expect(badRange.errors.some((e) => e.code === 'manifest_permission_range')).toBe(true)

    // Reject room:* coexistence with event:*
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
        { scope: 'event:read', required: true, default_range: 'all', reason: '事件' },
      ],
      allowed_external_urls: [],
    })
    expect(roomConflict.errors.some((e) => e.code === 'manifest_room_personal_data_conflict')).toBe(true)

    // Reject conversation:* coexistence with event:*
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
        { scope: 'event:manage', required: true, default_range: 'all', reason: '管理事件' },
      ],
      allowed_external_urls: [],
    })
    expect(convConflict.errors.some((e) => e.code === 'manifest_conversation_personal_data_conflict')).toBe(true)

    // Self-heal never auto-adds high-risk event:manage
    const healDir = makeTempDir('arkme-mp-event-heal-')
    writeEventMiniApp(healDir)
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
    expect(afterHeal.errors.some((e) => e.code === 'undeclared_permission' && e.message.includes('event:manage'))).toBe(true)
  })

  it('forwards all 16 mp.data.event.* primitives in ArkmeDesktopMiniAppRuntime with validation & native confirmations', async () => {
    const distDir = makeTempDir('arkme-mp-event-rt-')
    writeEventMiniApp(distDir)
    const runtimeInvoke = vi.fn(async (req: { operation_id: string; input: Record<string, unknown> }) => ({
      ok: true as const,
      result: { operation_id: req.operation_id, echoed: req.input },
    }))
    const runtime = new ArkmeDesktopMiniAppRuntime({
      extensionPost: vi.fn(async (endpoint: string) => {
        if (endpoint === '/api/v1/miniapps/grants/get') throw Object.assign(new Error('not found'), { upstreamStatus: 404 })
        return {} as never
      }),
      runtimeInvoke,
      currentUserId: async () => 11,
    })
    activeRuntimes.push(runtime)

    const session = await runtime.openLocal({
      distDir,
      extensionId: 'mp-47fcb615044c4a8daa6f2d7b78137d6a',
    })
    expect(session.grantsConfirmed).toBe(false)
    expect(session.permissions.every((p) => p.default_range === 'all')).toBe(true)

    // buildInitialSelectedGrants defaults all event:* permissions to range="all"
    const initialGrants = buildInitialSelectedGrants(session)
    expect(initialGrants['event:read']).toEqual({ enabled: true, range: 'all' })
    expect(initialGrants['event:write']).toEqual({ enabled: true, range: 'all' })
    expect(initialGrants['event:manage']).toEqual({ enabled: true, range: 'all' })

    // Injected bridge shim exposes window.mp.data.event.* and modal timeouts
    const bridgeScriptRes = await fetch(new URL('./__arkme_desktop_mp_bridge__.js', session.previewUrl), {
      headers: { 'Sec-Fetch-Dest': 'script' },
    })
    expect(bridgeScriptRes.status).toBe(200)
    const bridgeJs = await bridgeScriptRes.text()
    expect(bridgeJs).toContain('mp.data.event.catalog.list')
    expect(bridgeJs).toContain('mp.data.event.rule.confirm')
    expect(bridgeJs).toContain('mp.data.event.rule.delete')
    expect(bridgeJs).toContain('mp.data.event.process.recalibrate')

    // Reject non-all grant range
    await expect(runtime.confirmGrants({
      sessionId: session.sessionId,
      grants: [{ scope: 'event:read', range: 'created_by_app' }],
    })).rejects.toThrow('range="all"')

    // Unconfirmed session cannot call event primitives
    const denied = await runtime.handleBridgeCall({
      sessionId: session.sessionId,
      envelope: { v: 1, type: 'request', id: 'deny_1', source: 'web', target: 'host', method: 'mp.data.event.catalog.list', params: {} },
    })
    expect(denied.reply?.result?.ok).toBe(false)
    expect(denied.reply?.result?.error?.code).toBe('permission_denied')

    // Confirm all three event:* grants with range="all"
    await runtime.confirmGrants({
      sessionId: session.sessionId,
      grants: [
        { scope: 'event:read', range: 'all' },
        { scope: 'event:write', range: 'all' },
        { scope: 'event:manage', range: 'all' },
      ],
    })

    // Capabilities payload advertises all 16 methods
    const caps = await runtime.handleBridgeCall({
      sessionId: session.sessionId,
      envelope: { v: 1, type: 'ready', source: 'web', target: 'host' },
    })
    const capMethods = ((caps.reply?.params as { capabilities: Array<{ method: string }> }).capabilities).map((c) => c.method)
    expect(capMethods).toContain('mp.data.event.catalog.list')
    expect(capMethods).toContain('mp.data.event.process.recalibrate')

    // Input validation fails fast with invalid_request BEFORE confirmation or runtimeInvoke
    const invalidCases: Array<[string, Record<string, unknown>]> = [
      ['mp.data.event.detail.get', { event_id: '  ' }],
      ['mp.data.event.note.create', { text: '' }],
      ['mp.data.event.record.feedback', { event_record_id: 'r1', action: 'invalid' }],
      ['mp.data.event.subscription.set', { event_id: 'study', subscribed: 'yes' }],
      ['mp.data.event.rule.draft', { message: '' }],
      ['mp.data.event.rule.confirm', { draft_id: 'd1' }],
      ['mp.data.event.rule.update', { event_id: '' }],
      ['mp.data.event.rule.delete', { event_id: '' }],
      ['mp.data.event.settings.getSourceScope', { extra: 1 }],
      ['mp.data.event.settings.setSourceScope', { source_channels: [] }],
      ['mp.data.event.settings.setSourceScope', { source_channels: [''] }],
      ['mp.data.event.settings.setSourceScope', { source_channels: ['quick_note', null] }],
      ['mp.data.event.model.list', { extra: 1 }],
      ['mp.data.event.model.mutate', { action: 'drop', route_key: 'dashscope/qwen' }],
      ['mp.data.event.process.recalibrate', { range_key: '365d' }],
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

    // Non-object params are rejected cleanly before runtimeInvoke
    const nonObjRes = await runtime.handleBridgeCall({
      sessionId: session.sessionId,
      envelope: { v: 1, type: 'request', id: 'inv_nonobj', source: 'web', target: 'host', method: 'mp.data.event.catalog.list', params: ['bad'] as unknown as Record<string, unknown> },
    })
    expect(nonObjRes.reply?.result?.ok).toBe(false)
    expect(nonObjRes.reply?.result?.error?.code).toBe('invalid_request')
    expect(runtimeInvoke).not.toHaveBeenCalled()

    // Non-confirmation methods forward directly with exact operation_id
    const directCases: Array<[string, Record<string, unknown>, string]> = [
      ['mp.data.event.catalog.list', {}, 'listEventCatalog'],
      ['mp.data.event.stream.query', { filter: 'all', limit: 20 }, 'queryEventStream'],
      ['mp.data.event.detail.get', { event_id: 'study' }, 'getEventDetail'],
      ['mp.data.event.note.create', { text: '今天跑了 5 公里' }, 'createEventNote'],
      ['mp.data.event.record.feedback', { event_record_id: 'er_1', action: 'edit_fields', fields: { KM: 5 } }, 'submitEventRecordFeedback'],
      ['mp.data.event.subscription.set', { event_id: 'study', subscribed: true }, 'setEventSubscription'],
      ['mp.data.event.rule.draft', { message: '记录每次喝咖啡' }, 'draftCustomEventRule'],
      ['mp.data.event.rule.update', { event_id: 'custom_1', name: '喝咖啡' }, 'updateCustomEventRule'],
      ['mp.data.event.settings.getSourceScope', {}, 'getEventSourceScope'],
      ['mp.data.event.settings.setSourceScope', { source_channels: ['quick_note', 'audio'] }, 'setEventSourceScope'],
      ['mp.data.event.model.list', {}, 'listEventModels'],
      ['mp.data.event.model.mutate', { action: 'activate', route_key: 'dashscope/deepseek-v4.1-flash' }, 'mutateEventModel'],
      ['mp.data.event.process.trigger', {}, 'triggerEventProcess'],
    ]
    for (const [idx, [method, params, expectedOp]] of directCases.entries()) {
      const res = await runtime.handleBridgeCall({
        sessionId: session.sessionId,
        envelope: { v: 1, type: 'request', id: `ok_${idx}`, source: 'web', target: 'host', method, params },
      })
      expect(res.requiresConfirmation).toBeUndefined()
      expect(res.reply?.result?.ok).toBe(true)
      expect((res.reply?.result?.data as { operation_id: string }).operation_id).toBe(expectedOp)
    }

    // Modal-gated methods require native confirmation first, then execute with single-use token
    const gatedCases: Array<[string, Record<string, unknown>, string, boolean, string]> = [
      ['mp.data.event.rule.confirm', { draft_id: 'd_1', request_id: 'req_1', overrides: { name: '喝咖啡' } }, 'confirmCustomEventRule', false, '喝咖啡'],
      ['mp.data.event.rule.delete', { event_id: 'custom_1', delete_records: true }, 'deleteCustomEventRule', true, '不可撤销'],
      ['mp.data.event.process.recalibrate', { range_key: '7d' }, 'recalibrateEvents', false, '近 7 天'],
    ]
    for (const [idx, [method, params, expectedOp, destructive, summaryFragment]] of gatedCases.entries()) {
      const first = await runtime.handleBridgeCall({
        sessionId: session.sessionId,
        envelope: { v: 1, type: 'request', id: `gate_${idx}_a`, source: 'web', target: 'host', method, params },
      })
      expect(first.requiresConfirmation).toBe(true)
      expect(first.confirmation?.isDestructive).toBe(destructive)
      expect(first.confirmation?.summary).toContain(summaryFragment)
      const token = first.confirmation!.token

      const second = await runtime.handleBridgeCall({
        sessionId: session.sessionId,
        envelope: { v: 1, type: 'request', id: `gate_${idx}_b`, source: 'web', target: 'host', method, params },
        confirmationToken: token,
      })
      expect(second.requiresConfirmation).toBeUndefined()
      expect(second.reply?.result?.ok).toBe(true)
      expect((second.reply?.result?.data as { operation_id: string }).operation_id).toBe(expectedOp)

      // Token is single-use: replaying it triggers confirmation again
      const replay = await runtime.handleBridgeCall({
        sessionId: session.sessionId,
        envelope: { v: 1, type: 'request', id: `gate_${idx}_c`, source: 'web', target: 'host', method, params },
        confirmationToken: token,
      })
      expect(replay.requiresConfirmation).toBe(true)
    }
    expect(runtimeInvoke).toHaveBeenCalledTimes(16)
  })

  it('enforces all-only grants and confirmation checks in MockMiniAppBridge', () => {
    const confirmMock = vi.fn(() => true)
    const bridge = new MockMiniAppBridge({
      grantedPermissions: [
        { scope: 'event:read', range: 'all' },
        { scope: 'event:write', range: 'all' },
        { scope: 'event:manage', range: 'all' },
      ],
      confirmAction: confirmMock,
    })

    const listRes = bridge.receive({ v: 1, type: 'request', id: 'e1', source: 'web', target: 'host', method: 'mp.data.event.catalog.list', params: {} })
    expect(listRes.result?.ok).toBe(true)

    const delRes = bridge.receive({ v: 1, type: 'request', id: 'e2', source: 'web', target: 'host', method: 'mp.data.event.rule.delete', params: { event_id: 'c1' } })
    expect(delRes.result?.ok).toBe(true)
    expect(confirmMock).toHaveBeenCalledWith('delete', expect.objectContaining({ count: 1 }))

    const restrictedBridge = new MockMiniAppBridge({
      grantedPermissions: [{ scope: 'event:read', range: 'created_by_app' }],
    })
    const denied = restrictedBridge.receive({ v: 1, type: 'request', id: 'e3', source: 'web', target: 'host', method: 'mp.data.event.catalog.list', params: {} })
    expect(denied.result?.ok).toBe(false)
    expect(denied.result?.error?.code).toBe('permission_denied')
  })
})
