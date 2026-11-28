// @vitest-environment jsdom
import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { execFileSync } from 'node:child_process'
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  ARKME_MINIAPP_ARKO_SKILL_MD,
  ArkmeDesktopMiniAppRuntime,
  MINIAPP_PLACEHOLDER_ICON_PNG_BASE64,
  MockMiniAppBridge,
  applyDeterministicManifestFixes,
  createMiniAppSDK,
  createNodeMockTransport,
  extractMiniAppScopesFromCode,
  generateMiniAppTemplateFiles,
  validateMiniAppManifest,
  verifyMiniAppDirectory,
  writeMiniAppTemplateProject,
} from '../../src/miniapps/index.js'
import { dispatchArkmeHostOperation } from '../../src/host-api.js'
import { createArkmeSdk } from '../../src/sdk/index.js'
import { registerArkmeMiniAppTools } from '../../src/tools/miniapps/index.js'
import type { ArkmeService } from '../../src/arkme-service.js'
import type { ArkmeMiniAppNotificationPort } from '../../src/miniapp-notification-contract.js'

const mocks = vi.hoisted(() => ({
  call: vi.fn(),
  recordingRead: vi.fn(),
  officialRead: vi.fn(),
  world: vi.fn(),
}))

vi.mock('../../src/client/api.js', () => ({
  callArkme: mocks.call,
  ArkmeClientError: class extends Error {},
}))
vi.mock('../../src/client/recording-notification-store.js', () => ({
  useRecordingNotifications: () => ({ items: [], total: 0, unreadCount: 0, ready: true, loading: false }),
  recordingNotifications: { read: mocks.recordingRead, refresh: vi.fn() },
}))
vi.mock('../../src/client/recording-favorite-notification-store.js', () => ({
  useRecordingFavoriteNotifications: () => ({ items: [], total: 0, unreadCount: 0, ready: true, loading: false }),
  recordingFavoriteNotifications: { read: vi.fn(), refresh: vi.fn() },
}))
vi.mock('../../src/client/official-notification-store.js', () => ({
  useOfficialNotifications: () => ({ items: [], summary: { total: 0, unreadCount: 0 }, nextCursor: '', ready: true, loading: false, foregroundLoading: false }),
  officialNotifications: { read: mocks.officialRead, refresh: vi.fn(), more: vi.fn() },
}))
vi.mock('../../src/client/world-notification-reader.js', () => ({
  readWorldNotifications: mocks.world,
}))

import { arkmeAuthStore } from '../../src/client/auth-store.js'
import { ArkmeMiniAppPlayerModal } from '../../src/client/ArkmeMiniAppPlayerModal.js'
import { ArkmeNotificationCenter } from '../../src/client/ArkmeNotificationCenter.js'
import { miniAppNotifications } from '../../src/client/miniapp-notification-store.js'

const VALID_EXT_ID = 'mp-11223344556677889900aabbccddeeff'

describe('MiniApp notifications: skill, validator, self-heal, template, and mock SDK', () => {
  const tempDirs: string[] = []
  afterEach(() => {
    for (const dir of tempDirs.splice(0)) rmSync(dir, { recursive: true, force: true })
  })

  it('documents notification:send and window.mp.notification.* in Arko Skill without arrangement workaround', () => {
    expect(ARKME_MINIAPP_ARKO_SKILL_MD).toContain('notification:send')
    expect(ARKME_MINIAPP_ARKO_SKILL_MD).toContain('mp.notification.requestPermission')
    expect(ARKME_MINIAPP_ARKO_SKILL_MD).toContain('mp.notification.schedule.upsert')
    expect(ARKME_MINIAPP_ARKO_SKILL_MD).toContain('anchor_at')
    expect(ARKME_MINIAPP_ARKO_SKILL_MD).toContain('required: false')
  })

  it('enforces notification:send as strictly optional with default_range="all" in validator and self-heal', () => {
    const base = {
      format: 'arkme-miniapp',
      format_version: 1,
      name: '喝水提醒',
      version: '1.0.0',
      min_bridge_version: '1.0.0',
      description: '定时喝水打卡并推送提醒',
      entry: 'index.html',
      icon: 'icon.png',
      allowed_external_urls: [],
    }
    const reqTrue = validateMiniAppManifest({
      ...base,
      permissions: [{ scope: 'notification:send', required: true, default_range: 'all', reason: '定时提醒喝水' }],
    })
    expect(reqTrue.errors.some((e) => e.code === 'manifest_permission_required')).toBe(true)

    const badRange = validateMiniAppManifest({
      ...base,
      permissions: [{ scope: 'notification:send', required: false, default_range: 'created_by_app', reason: '定时提醒喝水' }],
    })
    expect(badRange.errors.some((e) => e.code === 'manifest_permission_range')).toBe(true)

    const valid = validateMiniAppManifest({
      ...base,
      permissions: [{ scope: 'notification:send', required: false, default_range: 'all', reason: '定时提醒喝水' }],
    })
    expect(valid.errors).toEqual([])

    expect(extractMiniAppScopesFromCode('mp.notification.getPermissionStatus()')).toEqual([])
    expect(extractMiniAppScopesFromCode('mp.notification.requestPermission({ reason: "drink" })')).toEqual(['notification:send'])
    expect(extractMiniAppScopesFromCode('mp.notification.schedule.upsert({ rule_key: "r1" })')).toEqual(['notification:send'])
    expect(extractMiniAppScopesFromCode('window.mp.notification.send({ title: "hi" })')).toEqual(['notification:send'])

    const dir = mkdtempSync(path.join(os.tmpdir(), 'miniapp-notif-heal-'))
    tempDirs.push(dir)
    writeFileSync(path.join(dir, 'index.html'), '<!doctype html><html><body><script src="./app.js"></script></body></html>')
    writeFileSync(path.join(dir, 'app.js'), 'window.mp.notification.send({ title: "喝水" })')
    writeFileSync(path.join(dir, 'icon.png'), Buffer.from(MINIAPP_PLACEHOLDER_ICON_PNG_BASE64, 'base64'))
    writeFileSync(path.join(dir, 'manifest.json'), JSON.stringify({ ...base, permissions: [] }))

    const report1 = verifyMiniAppDirectory(dir)
    expect(report1.ok).toBe(false)
    const fixed1 = applyDeterministicManifestFixes(path.join(dir, 'manifest.json'), report1)
    expect(fixed1).toContain('undeclared_permission')
    const healed1 = JSON.parse(readFileSync(path.join(dir, 'manifest.json'), 'utf8'))
    expect(healed1.permissions).toContainEqual(expect.objectContaining({
      scope: 'notification:send',
      required: false,
      default_range: 'all',
    }))
    expect(verifyMiniAppDirectory(dir).ok).toBe(true)

    // Repair wrong required=true + wrong range on existing notification:send
    writeFileSync(path.join(dir, 'manifest.json'), JSON.stringify({
      ...base,
      permissions: [{ scope: 'notification:send', required: true, default_range: 'created_by_app', reason: '定时提醒喝水' }],
    }))
    const report2 = verifyMiniAppDirectory(dir)
    expect(report2.ok).toBe(false)
    const fixed2 = applyDeterministicManifestFixes(path.join(dir, 'manifest.json'), report2)
    expect(fixed2).toEqual(expect.arrayContaining(['manifest_permission_required', 'manifest_permission_range']))
    expect(verifyMiniAppDirectory(dir).ok).toBe(true)
  })

  it('template verify-bundle.mjs validates notification:send rules identically', () => {
    const dir = mkdtempSync(path.join(os.tmpdir(), 'miniapp-notif-tpl-'))
    tempDirs.push(dir)
    writeMiniAppTemplateProject(dir, { name: '喝水', description: '定时喝水打卡小程序' })
    const distDir = path.join(dir, 'dist')
    mkdirSync(distDir, { recursive: true })
    writeFileSync(path.join(distDir, 'index.html'), '<!doctype html><html><body><script src="./app.js"></script></body></html>')
    writeFileSync(path.join(distDir, 'app.js'), 'window.mp.notification.schedule.upsert({ rule_key: "water" })')
    writeFileSync(path.join(distDir, 'icon.png'), Buffer.from(MINIAPP_PLACEHOLDER_ICON_PNG_BASE64, 'base64'))
    writeFileSync(path.join(distDir, 'manifest.json'), JSON.stringify({
      format: 'arkme-miniapp',
      format_version: 1,
      name: '喝水',
      version: '1.0.0',
      min_bridge_version: '1.0.0',
      description: '定时喝水打卡小程序',
      entry: 'index.html',
      icon: 'icon.png',
      allowed_external_urls: [],
      permissions: [{ scope: 'notification:send', required: false, default_range: 'all', reason: '定时提醒你喝水' }],
    }))
    const files = generateMiniAppTemplateFiles({ name: '喝水', description: '定时喝水打卡小程序' })
    expect(files['src/sdk/mp.ts']).toContain('notificationScheduleUpsert')
    const out = execFileSync(process.execPath, [path.join(dir, 'scripts/verify-bundle.mjs'), distDir], { encoding: 'utf8' })
    expect(out).toContain('[verify-bundle] OK')
    expect(out).toContain('notification:send')
  })

  it('supports full notification flow & session decline cooldown in MockMiniAppBridge + SDK', async () => {
    let allowPrompt = false
    const bridge = new MockMiniAppBridge({
      declaredPermissions: ['notification:send'],
      grantedPermissions: [{ scope: 'storage:private' }],
      confirmNotificationPermission: () => allowPrompt,
    })
    const sdk = createMiniAppSDK(createNodeMockTransport(bridge))
    expect(await sdk.notification.getPermissionStatus()).toEqual({ status: 'denied', declared: true, system_push_enabled: true })
    await expect(sdk.notification.send({ title: '测试' })).rejects.toMatchObject({ code: 'permission_denied' })

    // First decline enters session cooldown
    expect(await sdk.notification.requestPermission({ reason: '喝水提醒' })).toEqual({ granted: false, status: 'denied', system_push_enabled: true })
    allowPrompt = true
    expect(await sdk.notification.requestPermission({ reason: '喝水提醒' })).toEqual({ granted: false, status: 'denied', cooldown: true, system_push_enabled: true })

    // Fresh session approves and sends + schedules
    const bridge2 = new MockMiniAppBridge({
      declaredPermissions: ['notification:send'],
      grantedPermissions: [{ scope: 'storage:private' }],
      confirmNotificationPermission: () => true,
    })
    const sdk2 = createMiniAppSDK(createNodeMockTransport(bridge2))
    expect(await sdk2.notification.requestPermission({ reason: '喝水提醒' })).toEqual({ granted: true, status: 'granted', system_push_enabled: true })
    const sent = await sdk2.notification.send({ title: '喝水啦', body: '已喝 1 杯', route: '/checkin' })
    expect(sent.sent).toBe(true)
    expect(sent.daily_sent_today).toBe(1)
    const upserted = await sdk2.notification.schedule.upsert({
      rule_key: 'drink_water',
      title: '该喝水了',
      schedule: { kind: 'interval', every_minutes: 120, window_start: '09:00', window_end: '21:00' },
    })
    expect(upserted.rule.rule_key).toBe('drink_water')
    expect((await sdk2.notification.schedule.list()).rules).toHaveLength(1)
    expect((await sdk2.notification.history()).items).toHaveLength(1)
    expect((await sdk2.notification.schedule.delete({ rule_key: 'drink_water' })).deleted).toBe(true)
    sdk.client.dispose()
    sdk2.client.dispose()
  })
})

describe('ArkmeDesktopMiniAppRuntime notifications, launchParams, and permission modal handshake', () => {
  const tempDirs: string[] = []
  let runtime: ArkmeDesktopMiniAppRuntime | undefined

  afterEach(async () => {
    await runtime?.close()
    runtime = undefined
    for (const dir of tempDirs.splice(0)) rmSync(dir, { recursive: true, force: true })
  })

  it('normalizes notification:send optional, injects launchParams, enforces native requestPermission + cooldown, and forwards published ops', async () => {
    const dir = mkdtempSync(path.join(os.tmpdir(), 'miniapp-desktop-notif-'))
    tempDirs.push(dir)
    writeFileSync(path.join(dir, 'index.html'), '<!doctype html><html><head></head><body>ok</body></html>')
    writeFileSync(path.join(dir, 'manifest.json'), JSON.stringify({
      format: 'arkme-miniapp',
      format_version: 1,
      name: '喝水打卡',
      version: '1.0.0',
      min_bridge_version: '1.0.0',
      description: '喝水打卡提醒',
      entry: 'index.html',
      icon: 'icon.png',
      allowed_external_urls: [],
      // Deliberately set required=true & wrong range to verify runtime hard-normalization
      permissions: [{ scope: 'notification:send', required: true, default_range: 'created_by_app', reason: '定时喝水提醒' }],
    }))

    const grantCalls: Array<{ path: string; body: Record<string, unknown> }> = []
    const invokeCalls: Array<Record<string, unknown>> = []
    runtime = new ArkmeDesktopMiniAppRuntime({
      extensionPost: async <T,>(reqPath: string, body: Record<string, unknown>) => {
        grantCalls.push({ path: reqPath, body })
        return {} as T
      },
      runtimeInvoke: async (body) => {
        invokeCalls.push(body)
        return { ok: true, result: { sent: true, notification_uid: 'mpn_1', daily_sent_today: 1, daily_quota: 12 } }
      },
      currentUserId: async () => 42,
      webPort: 4173,
    })

    const session = await runtime.openLocal({
      distDir: dir,
      extensionId: VALID_EXT_ID,
      launchParams: { notification_uid: 'mpn_open_1', notification_route: '/water' },
    })
    expect(session.permissions[0]).toMatchObject({ scope: 'notification:send', required: false, default_range: 'all' })
    expect(session.launchParams).toEqual({ notification_uid: 'mpn_open_1', notification_route: '/water' })

    // Verify bridge script embeds launchParams and window.mp.notification
    const bridgeUrl = session.previewUrl.replace(/index\.html$/, '__arkme_desktop_mp_bridge__.js')
    const bridgeJs = await (await fetch(bridgeUrl)).text()
    expect(bridgeJs).toContain('"notification_uid":"mpn_open_1"')
    expect(bridgeJs).toContain('mp.notification.requestPermission')
    expect(bridgeJs).toContain('mp.notification.schedule.upsert')

    // Confirm grants WITHOUT notification:send (default OFF)
    await runtime.confirmGrants({ sessionId: session.sessionId, grants: [] })
    const status1 = await runtime.handleBridgeCall({
      sessionId: session.sessionId,
      envelope: { v: 1, type: 'request', id: 's1', source: 'web', method: 'mp.notification.getPermissionStatus', params: {} },
    })
    expect((status1.reply as any).result.data).toEqual({ status: 'denied', declared: true, system_push_enabled: true })

    // Sending without grant is fail-closed
    const blocked = await runtime.handleBridgeCall({
      sessionId: session.sessionId,
      envelope: { v: 1, type: 'request', id: 's2', source: 'web', method: 'mp.notification.send', params: { title: 'hi' } },
    })
    expect((blocked.reply as any).result.ok).toBe(false)
    expect((blocked.reply as any).result.error.code).toBe('permission_denied')

    // requestPermission prompts with unforgeable token
    const promptRes = await runtime.handleBridgeCall({
      sessionId: session.sessionId,
      envelope: { v: 1, type: 'request', id: 's3', source: 'web', method: 'mp.notification.requestPermission', params: { reason: '每2小时提醒喝水' } },
    })
    expect(promptRes.requiresConfirmation).toBe(true)
    expect(promptRes.confirmation?.kind).toBe('notification_permission')
    const token = promptRes.confirmation!.token

    // Approving with token persists grant & unlocks send + schedule.upsert (with default timezone)
    const approved = await runtime.handleBridgeCall({
      sessionId: session.sessionId,
      confirmationToken: token,
      envelope: { v: 1, type: 'request', id: 's3', source: 'web', method: 'mp.notification.requestPermission', params: { reason: '每2小时提醒喝水' } },
    })
    expect((approved.reply as any).result.ok).toBe(true)
    expect((approved.reply as any).result.data.granted).toBe(true)
    expect(approved.session?.grantedPermissions).toContainEqual({ scope: 'notification:send', range: 'all' })
    expect(grantCalls.at(-1)?.path).toBe('/api/v1/miniapps/grants/upsert')

    const upsertRes = await runtime.handleBridgeCall({
      sessionId: session.sessionId,
      envelope: {
        v: 1,
        type: 'request',
        id: 's4',
        source: 'web',
        method: 'mp.notification.schedule.upsert',
        params: { rule_key: 'water', title: '该喝水了', schedule: { kind: 'interval', every_minutes: 120, window_start: '09:00', window_end: '21:00' } },
      },
    })
    expect((upsertRes.reply as any).result.ok).toBe(true)
    expect(invokeCalls[0]?.operation_id).toBe('upsertMiniAppNotificationRule')
    expect((invokeCalls[0]?.input as any)?.schedule?.timezone).toBeTruthy()

    // Declining enters anti-nag cooldown on a new session
    const session2 = await runtime.openLocal({ distDir: dir })
    await runtime.confirmGrants({ sessionId: session2.sessionId, grants: [] })
    const p2 = await runtime.handleBridgeCall({
      sessionId: session2.sessionId,
      envelope: { v: 1, type: 'request', id: 'd1', source: 'web', method: 'mp.notification.requestPermission', params: {} },
    })
    runtime.declineNotificationPermission({ sessionId: session2.sessionId, confirmationToken: p2.confirmation!.token })
    const p3 = await runtime.handleBridgeCall({
      sessionId: session2.sessionId,
      envelope: { v: 1, type: 'request', id: 'd2', source: 'web', method: 'mp.notification.requestPermission', params: {} },
    })
    expect(p3.requiresConfirmation).toBeUndefined()
    expect((p3.reply as any).result.data).toEqual({ granted: false, status: 'denied', cooldown: true, system_push_enabled: true })
  })
})

describe('SDK, Host API, and DSH Tools coverage for MiniApp notifications', () => {
  it('SDK checks miniAppNotificationsV1 capability and forwards Host operations cleanly', async () => {
    const calls: unknown[] = []
    const ok = (value: unknown) => new Response(JSON.stringify({ ok: true, value }), { headers: { 'Content-Type': 'application/json' } })
    const sdk = createArkmeSdk({
      fetchImpl: async (_url, init) => {
        const body = JSON.parse(String(init?.body))
        calls.push(body)
        return ok(body.operation === 'provider.capabilities' ? { contractVersion: 1, features: { miniAppNotificationsV1: true } } : {})
      },
    })
    await sdk.listMiniAppNotifications({ extensionId: VALID_EXT_ID, limit: 20 })
    await sdk.miniAppNotificationSummary()
    await sdk.markMiniAppNotificationsRead({ accountKey: 'test:42', notificationUids: ['mpn_1'] })
    await sdk.listMiniAppNotificationRules({ extensionId: VALID_EXT_ID })
    await sdk.toggleMiniAppNotificationRule({ accountKey: 'test:42', extensionId: VALID_EXT_ID, installationId: 'inst_1', ruleKey: 'r1', enabled: false })
    await sdk.deleteMiniAppNotificationRule({ accountKey: 'test:42', extensionId: VALID_EXT_ID, ruleKey: 'r1' })

    expect(calls).toContainEqual({ operation: 'miniapps.notifications.list', params: { extensionId: VALID_EXT_ID, limit: 20 } })
    expect(calls).toContainEqual({ operation: 'miniapps.notifications.mark-read', params: { accountKey: 'test:42', notificationUids: ['mpn_1'] } })
    expect(calls).toContainEqual({ operation: 'miniapps.notifications.rules.toggle', params: { accountKey: 'test:42', extensionId: VALID_EXT_ID, installationId: 'inst_1', ruleKey: 'r1', enabled: false } })

    // Unsupported provider fails closed without calling business endpoints
    const unsupportedFetch = vi.fn(async () => ok({ contractVersion: 1, features: {} }))
    await expect(createArkmeSdk({ fetchImpl: unsupportedFetch }).listMiniAppNotifications()).rejects.toThrow('小程序通知')
    expect(unsupportedFetch).toHaveBeenCalledOnce()

    // Host dispatch forwards strictly sanitized fields
    const markMiniAppNotificationsRead = vi.fn(async () => ({ marked: 1, unreadCount: 0 }))
    await dispatchArkmeHostOperation(
      { markMiniAppNotificationsRead } as unknown as ArkmeService,
      'miniapps.notifications.mark-read',
      { accountKey: 'test:42', notificationUids: ['mpn_1'], userId: 999 },
    )
    expect(markMiniAppNotificationsRead).toHaveBeenCalledWith({ accountKey: 'test:42', notificationUids: ['mpn_1'] }, undefined)
  })

  it('registers DSH MiniApp notification tools sharing the same Host owner with two-turn write confirmation', async () => {
    const tools = new Map<string, any>()
    const ctx = {
      systemPrompt: { section: vi.fn() },
      tools: { register: (tool: any) => { tools.set(tool.name, tool) } },
    } as any
    const port: ArkmeMiniAppNotificationPort = {
      listMiniAppNotifications: vi.fn(async () => ({ items: [], nextCursor: '', unreadCount: 2 })),
      miniAppNotificationSummary: vi.fn(async () => ({ unreadCount: 2 })),
      markMiniAppNotificationsRead: vi.fn(async () => ({ marked: 2, unreadCount: 0 })),
      listMiniAppNotificationRules: vi.fn(async () => ({ rules: [], dailySentToday: 1, dailyQuota: 12 })),
      toggleMiniAppNotificationRule: vi.fn(async () => ({ rule: {} as any })),
      deleteMiniAppNotificationRule: vi.fn(async () => ({ deleted: true })),
    }
    registerArkmeMiniAppTools(ctx, vi.fn() as any, 'business', fetch, undefined, undefined, port)

    expect(tools.has('arkme_miniapp_notifications_list')).toBe(true)
    expect(tools.has('arkme_miniapp_notifications_read')).toBe(true)
    expect(tools.has('arkme_miniapp_notification_rules_list')).toBe(true)
    expect(tools.has('arkme_miniapp_notification_rule_manage')).toBe(true)

    const listOut = await tools.get('arkme_miniapp_notifications_list').execute({}, { signal: undefined })
    expect(listOut).toContain('"unreadCount": 2')
    expect(port.listMiniAppNotifications).toHaveBeenCalledOnce()

    // Write tool demands two-turn confirmation on first call
    const sessionEvents: any[] = []
    const fakeAgent = {
      id: 'agent-1',
      session: {
        id: 'sess-1',
        header: { id: 'sess-1' },
        snapshotEvents: () => sessionEvents,
      },
    }
    const firstRead = JSON.parse(await tools.get('arkme_miniapp_notifications_read').execute(
      { account_key: 'test:42', all: true },
      { agent: fakeAgent, callId: 'c1', rootCallId: 'c1' },
    ))
    expect(firstRead.status).toBe('confirmation_required')
    expect(port.markMiniAppNotificationsRead).not.toHaveBeenCalled()

    // Second turn after explicit human confirmation executes via the shared Host owner
    sessionEvents.push(
      {
        seq: 1,
        type: 'tool/result',
        surfaceOp: 'append',
        data: {
          message: {
            role: 'tool',
            toolCallId: 'c1',
            source: { callId: 'c1' },
            content: [{ type: 'text', text: JSON.stringify(firstRead) }],
            isError: false,
          },
        },
      },
      {
        seq: 2,
        type: 'user/message',
        data: { id: 'u1', source: { kind: 'user' }, content: [{ type: 'text', text: '确认全部标为已读' }] },
      },
    )
    const confirmedRead = await tools.get('arkme_miniapp_notifications_read').execute(
      { account_key: 'test:42', all: true },
      { agent: fakeAgent, callId: 'c2', rootCallId: 'c2' },
    )
    expect(confirmedRead).toContain('"marked": 2')
    expect(port.markMiniAppNotificationsRead).toHaveBeenCalledWith({ accountKey: 'test:42', all: true }, undefined)

    // Rule manage write tool also enforces two-turn confirmation before calling Host owner
    const firstRuleToggle = JSON.parse(await tools.get('arkme_miniapp_notification_rule_manage').execute(
      { account_key: 'test:42', action: 'toggle', extension_id: VALID_EXT_ID, installation_id: 'inst_1', rule_key: 'r1', enabled: false },
      { agent: fakeAgent, callId: 'c3', rootCallId: 'c3' },
    ))
    expect(firstRuleToggle.status).toBe('confirmation_required')
    expect(port.toggleMiniAppNotificationRule).not.toHaveBeenCalled()

    sessionEvents.push(
      {
        seq: 3,
        type: 'tool/result',
        surfaceOp: 'append',
        data: {
          message: {
            role: 'tool',
            toolCallId: 'c3',
            source: { callId: 'c3' },
            content: [{ type: 'text', text: JSON.stringify(firstRuleToggle) }],
            isError: false,
          },
        },
      },
      {
        seq: 4,
        type: 'user/message',
        data: { id: 'u2', source: { kind: 'user' }, content: [{ type: 'text', text: '确认暂停' }] },
      },
    )
    await tools.get('arkme_miniapp_notification_rule_manage').execute(
      { account_key: 'test:42', action: 'toggle', extension_id: VALID_EXT_ID, installation_id: 'inst_1', rule_key: 'r1', enabled: false },
      { agent: fakeAgent, callId: 'c4', rootCallId: 'c4' },
    )
    expect(port.toggleMiniAppNotificationRule).toHaveBeenCalledWith(
      { accountKey: 'test:42', extensionId: VALID_EXT_ID, installationId: 'inst_1', ruleKey: 'r1', enabled: false },
      undefined,
    )
  })
})

describe('Desktop Notification Center MiniApp aggregation & Player Modal rules UI', () => {
  let container: HTMLDivElement
  let root: Root

  beforeEach(() => {
    vi.useFakeTimers()
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
    vi.spyOn(document, 'hasFocus').mockReturnValue(true)
    Object.defineProperty(document, 'visibilityState', { configurable: true, value: 'visible' })
    vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(() => ({
      top: 0, bottom: 160, left: 0, right: 600, width: 600, height: 160, x: 0, y: 0, toJSON: () => ({}),
    }))
    mocks.world.mockReset().mockResolvedValue([])
    mocks.recordingRead.mockReset().mockResolvedValue(undefined)
    mocks.officialRead.mockReset().mockResolvedValue(undefined)
    mocks.call.mockReset()
    arkmeAuthStore.setAuth({ status: 'authenticated', environment: 'test', userId: 742 })
    container = document.createElement('div')
    document.body.appendChild(container)
    root = createRoot(container)
  })

  afterEach(async () => {
    await act(async () => {
      root.unmount()
      arkmeAuthStore.setAuth({ status: 'logged-out', environment: 'test' })
    })
    container.remove()
    vi.restoreAllMocks()
    vi.unstubAllGlobals()
    vi.useRealTimers()
  })

  it('aggregates MiniApp notifications, filters by 小程序, opens MiniApp with launchParams, and preserves history if unavailable', async () => {
    let failOpen = false
    mocks.call.mockImplementation(async (operation: string, params?: Record<string, unknown>) => {
      if (operation === 'miniapps.notifications.summary') {
        return {
          unreadCount: 1,
          latest: {
            notificationUid: 'mpn_water_1',
            extensionId: VALID_EXT_ID,
            appName: '喝水提醒 Pro',
            sourceKind: 'schedule',
            title: '该喝水啦',
            body: '今天已喝 1 杯，补一杯水～',
            route: '/checkin',
            createdAtMillis: 2000,
            readAtMillis: 0,
            unread: true,
          },
        }
      }
      if (operation === 'miniapps.notifications.list') {
        return {
          items: [{
            notificationUid: 'mpn_water_1',
            extensionId: VALID_EXT_ID,
            appName: '喝水提醒 Pro',
            sourceKind: 'schedule',
            title: '该喝水啦',
            body: '今天已喝 1 杯，补一杯水～',
            route: '/checkin',
            createdAtMillis: 2000,
            readAtMillis: 0,
            unread: true,
          }],
          nextCursor: '',
          unreadCount: 1,
        }
      }
      if (operation === 'miniapps.notifications.mark-read') {
        return { marked: 1, unreadCount: 0 }
      }
      if (operation === 'miniapps.desktop.open') {
        if (failOpen) throw new Error('revoked')
        return {
          sessionId: 'sess_open_from_notif',
          sourceKind: 'cloud',
          extensionId: String(params?.extensionId ?? VALID_EXT_ID),
          name: '喝水提醒 Pro',
          description: '喝水打卡',
          version: '1.0.1',
          entry: 'index.html',
          previewUrl: 'http://127.0.0.1:49999/miniapp-preview/sess_open_from_notif/index.html',
          storageSchemaVersion: 1,
          grantsConfirmed: true,
          grantedPermissions: [{ scope: 'notification:send', range: 'all' }],
          permissions: [{ scope: 'notification:send', default_range: 'all', reason: '定时喝水提醒', required: false }],
          launchParams: params?.launchParams,
          createdAt: 3000,
        }
      }
      return { items: [], unreadCount: 0, total: 0, seenThroughSequence: 0 }
    })

    await act(async () => { root.render(<ArkmeNotificationCenter />) })
    await act(async () => { await vi.advanceTimersByTimeAsync(350) })

    expect(container.textContent).toContain('喝水提醒 Pro')
    expect(container.textContent).toContain('该喝水啦')
    expect(container.textContent).toContain('打开小程序')
    expect(mocks.call.mock.calls.some(([op]) => op === 'miniapps.notifications.mark-read')).toBe(true)

    // Filter to 小程序
    await act(async () => { container.querySelector<HTMLButtonElement>('[aria-haspopup="menu"]')!.click() })
    const miniAppOpt = [...container.querySelectorAll<HTMLButtonElement>('[role="menuitemradio"]')].find((b) => b.textContent?.includes('小程序'))
    expect(miniAppOpt).toBeTruthy()
    await act(async () => { miniAppOpt!.click() })
    expect(container.textContent).toContain('喝水提醒 Pro')

    // Click 打开小程序 -> passes launchParams and renders ArkmeMiniAppPlayerModal
    const openBtn = [...container.querySelectorAll<HTMLButtonElement>('button')].find((b) => b.textContent?.includes('打开小程序'))!
    await act(async () => { openBtn.click() })
    expect(mocks.call).toHaveBeenCalledWith('miniapps.desktop.open', {
      extensionId: VALID_EXT_ID,
      launchParams: { notification_uid: 'mpn_water_1', notification_route: '/checkin' },
    })
    expect(document.querySelector('[data-miniapp-player="desktop"]')).not.toBeNull()

    // Close modal, simulate revoked MiniApp -> shows non-destructive notice and preserves history
    await act(async () => { document.querySelector<HTMLButtonElement>('[aria-label="关闭小程序体验"]')!.click() })
    failOpen = true
    await act(async () => { openBtn.click() })
    expect(container.textContent).toContain('历史通知已为你保留')
    expect(container.textContent).toContain('该喝水啦')
    await act(async () => { miniAppNotifications.invalidate('test:742') })
  })

  it('defaults optional notification:send OFF on consent screen and renders cloud rules in Settings drawer', async () => {
    let mockRules = [{
      installationId: 'dsh-preview-742-' + VALID_EXT_ID,
      extensionId: VALID_EXT_ID,
      ruleKey: 'water_interval',
      enabled: true,
      title: '喝水提醒',
      body: '记得补水',
      schedule: { kind: 'interval', everyMinutes: 120, windowStart: '09:00', windowEnd: '21:00' },
      nextFireAtMillis: 1795820000000,
      fireCount: 1,
      createdAtMillis: 1795800000000,
      updatedAtMillis: 1795800000000,
    }]
    mocks.call.mockImplementation(async (operation: string, params?: Record<string, unknown>) => {
      if (operation === 'miniapps.desktop.grant') {
        return {
          sessionId: 'sess_modal_1',
          sourceKind: 'cloud',
          extensionId: VALID_EXT_ID,
          name: '喝水提醒 Pro',
          description: '喝水',
          version: '1.0.1',
          entry: 'index.html',
          previewUrl: 'http://127.0.0.1:49999/miniapp-preview/sess_modal_1/index.html',
          storageSchemaVersion: 1,
          grantsConfirmed: true,
          grantedPermissions: [{ scope: 'storage:private', range: 'created_by_app' }],
          permissions: [
            { scope: 'storage:private', default_range: 'created_by_app', reason: '保存喝水记录', required: true },
            { scope: 'notification:send', default_range: 'all', reason: '定时提醒喝水', required: false },
          ],
          createdAt: 1000,
        }
      }
      if (operation === 'miniapps.notifications.rules.list') {
        return {
          dailySentToday: 1,
          dailyQuota: 12,
          rules: mockRules.map((r) => ({ ...r })),
        }
      }
      if (operation === 'miniapps.notifications.rules.toggle') {
        mockRules = mockRules.map((r) => r.ruleKey === params?.ruleKey
          ? { ...r, enabled: Boolean(params?.enabled), nextFireAtMillis: params?.enabled ? 1795820000000 : 0 }
          : r)
        return { rule: mockRules[0] }
      }
      if (operation === 'miniapps.notifications.rules.delete') {
        mockRules = mockRules.filter((r) => r.ruleKey !== params?.ruleKey)
        return { deleted: true }
      }
      return {}
    })

    await act(async () => {
      root.render(
        <ArkmeMiniAppPlayerModal
          session={{
            sessionId: 'sess_modal_1',
            sourceKind: 'cloud',
            extensionId: VALID_EXT_ID,
            name: '喝水提醒 Pro',
            description: '喝水',
            version: '1.0.1',
            entry: 'index.html',
            previewUrl: 'http://127.0.0.1:49999/miniapp-preview/sess_modal_1/index.html',
            storageSchemaVersion: 1,
            grantsConfirmed: false,
            grantedPermissions: [],
            permissions: [
              { scope: 'storage:private', default_range: 'created_by_app', reason: '保存喝水记录', required: true },
              { scope: 'notification:send', default_range: 'all', reason: '定时提醒喝水', required: false },
            ],
            createdAt: 1000,
          }}
          onClose={vi.fn()}
        />,
      )
    })

    const optCheckbox = document.querySelector<HTMLInputElement>('[data-miniapp-optional-scope="notification:send"]')!
    expect(optCheckbox).not.toBeNull()
    expect(optCheckbox.checked).toBe(false)

    // Launch with notification:send OFF
    await act(async () => { document.querySelector<HTMLButtonElement>('[data-miniapp-consent-approve="true"]')!.click() })
    expect(mocks.call).toHaveBeenCalledWith('miniapps.desktop.grant', {
      sessionId: 'sess_modal_1',
      grants: [{ scope: 'storage:private', range: 'created_by_app' }],
    })

    // Open 权限设置 drawer -> displays quota and cloud reminder rule
    await act(async () => { document.querySelector<HTMLButtonElement>('[data-miniapp-settings-toggle="true"]')!.click() })
    expect(document.body.textContent).toContain('今日已发 1/12 条')
    expect(document.body.textContent).toContain('每 2 小时 (09:00-21:00)')

    // Pause rule via Settings drawer
    const ruleRow = document.querySelector<HTMLElement>('[data-miniapp-rule-key="water_interval"]')!
    const pauseBtn = [...ruleRow.querySelectorAll<HTMLButtonElement>('button')].find((b) => b.textContent?.includes('暂停'))!
    await act(async () => { pauseBtn.click() })
    expect(mocks.call).toHaveBeenCalledWith('miniapps.notifications.rules.toggle', {
      accountKey: 'test:742',
      extensionId: VALID_EXT_ID,
      installationId: 'dsh-preview-742-' + VALID_EXT_ID,
      ruleKey: 'water_interval',
      enabled: false,
    })
    expect(document.body.textContent).toContain('已暂停')

    // Delete rule via Settings drawer
    const deleteBtn = [...document.querySelector<HTMLElement>('[data-miniapp-rule-key="water_interval"]')!.querySelectorAll<HTMLButtonElement>('button')].find((b) => b.textContent?.includes('删除'))!
    await act(async () => { deleteBtn.click() })
    expect(mocks.call).toHaveBeenCalledWith('miniapps.notifications.rules.delete', {
      accountKey: 'test:742',
      extensionId: VALID_EXT_ID,
      installationId: 'dsh-preview-742-' + VALID_EXT_ID,
      ruleKey: 'water_interval',
    })
    expect(document.querySelector('[data-miniapp-rule-key="water_interval"]')).toBeNull()
  })

  it('F1 & R2-F1 regression: Settings uses authoritative single-scope toggle and upgrade consent honors explicit topics -> created_by_app narrowing', async () => {
    const grantCalls: Array<Record<string, unknown>> = []
    const sessionPermissions = [
      { scope: 'record:read', default_range: 'all', reason: '读取快记', required: true },
      { scope: 'topic:read', default_range: 'all', reason: '读取主题', required: false },
      { scope: 'notification:send', default_range: 'all', reason: '发送提醒', required: false },
    ]
    let currentGrants: Array<{ scope: string; range: 'created_by_app' | 'all' | 'topics'; allowed_topic_uids?: string[] }> = [
      { scope: 'record:read', range: 'created_by_app' },
      { scope: 'topic:read', range: 'topics', allowed_topic_uids: ['topic_water'] },
    ]
    mocks.call.mockImplementation(async (operation: string, params?: Record<string, unknown>) => {
      if (operation === 'miniapps.desktop.grant') {
        grantCalls.push(params ?? {})
        const toggle = params?.toggle as { scope: string; enabled: boolean } | undefined
        if (toggle) {
          currentGrants = toggle.enabled
            ? [...currentGrants.filter((g) => g.scope !== toggle.scope), { scope: toggle.scope, range: 'all' }]
            : currentGrants.filter((g) => g.scope !== toggle.scope)
        } else if (Array.isArray(params?.grants)) {
          currentGrants = params.grants as typeof currentGrants
        }
        return {
          sessionId: String(params?.sessionId ?? 'sess_f1'),
          sourceKind: 'cloud',
          extensionId: VALID_EXT_ID,
          name: '喝水笔记',
          description: '记录与提醒',
          version: '1.0.0',
          entry: 'index.html',
          previewUrl: 'http://127.0.0.1:49999/miniapp-preview/sess_f1/index.html',
          storageSchemaVersion: 1,
          grantsConfirmed: true,
          grantRevision: grantCalls.length,
          grantedPermissions: currentGrants,
          permissions: sessionPermissions,
          createdAt: 1000,
        }
      }
      if (operation === 'miniapps.notifications.rules.list') {
        return { dailySentToday: 0, dailyQuota: 12, rules: [] }
      }
      return {}
    })

    await act(async () => {
      root.render(
        <ArkmeMiniAppPlayerModal
          session={{
            sessionId: 'sess_f1',
            sourceKind: 'cloud',
            extensionId: VALID_EXT_ID,
            name: '喝水笔记',
            description: '记录与提醒',
            version: '1.0.0',
            entry: 'index.html',
            previewUrl: 'http://127.0.0.1:49999/miniapp-preview/sess_f1/index.html',
            storageSchemaVersion: 1,
            grantsConfirmed: true,
            grantRevision: 0,
            grantedPermissions: currentGrants,
            permissions: sessionPermissions,
            createdAt: 1000,
          }}
          onClose={vi.fn()}
        />,
      )
    })

    await act(async () => { document.querySelector<HTMLButtonElement>('[data-miniapp-settings-toggle="true"]')!.click() })
    const notifToggle = document.querySelector<HTMLInputElement>('[data-miniapp-settings-scope="notification:send"]')!
    expect(notifToggle.checked).toBe(false)

    // Settings sends single-scope toggle (never rebuilds full grants from stale client snapshot)
    await act(async () => { notifToggle.click() })
    expect(grantCalls[0]).toEqual({ sessionId: 'sess_f1', toggle: { scope: 'notification:send', enabled: true } })

    await act(async () => { document.querySelector<HTMLInputElement>('[data-miniapp-settings-scope="notification:send"]')!.click() })
    expect(grantCalls[1]).toEqual({ sessionId: 'sess_f1', toggle: { scope: 'notification:send', enabled: false } })

    // R2-F1: Upgrade consent screen accurately displays existing `topics` grant and honors explicit narrowing to `created_by_app`
    await act(async () => {
      root.render(
        <ArkmeMiniAppPlayerModal
          session={{
            sessionId: 'sess_r2_f1_upgrade',
            sourceKind: 'cloud',
            extensionId: VALID_EXT_ID,
            name: '喝水笔记',
            description: '记录与提醒',
            version: '1.0.1',
            entry: 'index.html',
            previewUrl: 'http://127.0.0.1:49999/miniapp-preview/sess_r2_f1_upgrade/index.html',
            storageSchemaVersion: 1,
            grantsConfirmed: false,
            grantRevision: 2,
            grantedPermissions: [
              { scope: 'record:read', range: 'topics', allowed_topic_uids: ['topic_water'] },
              { scope: 'notification:send', range: 'all' },
            ],
            permissions: sessionPermissions,
            createdAt: 2000,
          }}
          onClose={vi.fn()}
        />,
      )
    })
    const rangeSelect = document.querySelector<HTMLSelectElement>('[data-miniapp-range-scope="record:read"]')!
    expect(rangeSelect).not.toBeNull()
    expect(rangeSelect.value).toBe('topics')

    // User switches topics -> all -> created_by_app (explicit narrowing)
    const setSelectValue = (el: HTMLSelectElement, val: string) => {
      const setter = Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, 'value')!.set!
      setter.call(el, val)
      el.dispatchEvent(new Event('change', { bubbles: true }))
    }
    await act(async () => { setSelectValue(rangeSelect, 'all') })
    expect(rangeSelect.value).toBe('all')
    await act(async () => { setSelectValue(rangeSelect, 'created_by_app') })
    expect(rangeSelect.value).toBe('created_by_app')

    await act(async () => { document.querySelector<HTMLButtonElement>('[data-miniapp-consent-approve="true"]')!.click() })
    expect(grantCalls[2]).toEqual({
      sessionId: 'sess_r2_f1_upgrade',
      expectedGrantRevision: 2,
      grants: [
        { scope: 'record:read', range: 'created_by_app' },
        { scope: 'notification:send', range: 'all' },
      ],
    })
  })

  it('R2-F2 regression: multi-session revoke + single-scope toggle preserves non-target narrowed grants and never resurrects revoked notification:send', async () => {
    const dir = mkdtempSync(path.join(os.tmpdir(), 'arkme-notif-r2f2-dist-'))
    const cacheDir = mkdtempSync(path.join(os.tmpdir(), 'arkme-notif-r2f2-cache-'))
    const runtimes: ArkmeDesktopMiniAppRuntime[] = []
    try {
      writeFileSync(path.join(dir, 'manifest.json'), JSON.stringify({
        format: 'arkme-miniapp',
        format_version: 1,
        name: '喝水提醒 Pro',
        version: '1.0.0',
        min_bridge_version: '1.0.0',
        description: '定时喝水提醒',
        entry: 'index.html',
        icon: 'icon.png',
        storage: { schema_version: 1 },
        permissions: [
          { scope: 'record:read', required: true, default_range: 'all', reason: '读取记录' },
          { scope: 'topic:read', required: false, default_range: 'all', reason: '读取主题' },
          { scope: 'arrangement:write', required: false, default_range: 'created_by_app', reason: '写入安排' },
          { scope: 'notification:send', required: false, default_range: 'all', reason: '定时提醒喝水' },
        ],
        allowed_external_urls: [],
      }))
      writeFileSync(path.join(dir, 'index.html'), '<!doctype html><html><head></head><body>OK</body></html>')
      writeFileSync(path.join(dir, 'icon.png'), Buffer.from(MINIAPP_PLACEHOLDER_ICON_PNG_BASE64, 'base64'))

      const upsertPayloads: Array<Record<string, unknown>> = []
      const extensionPost = vi.fn(async (endpoint: string, body: Record<string, unknown>) => {
        if (endpoint === '/api/v1/miniapps/grants/upsert') upsertPayloads.push(body)
        return { ok: true }
      })
      const runtime = new ArkmeDesktopMiniAppRuntime({
        extensionPost: extensionPost as never,
        runtimeInvoke: vi.fn(async () => ({ ok: true as const, result: {} })),
        currentUserId: async () => 742,
        webPort: 34567,
        cacheDirectory: cacheDir,
      })
      runtimes.push(runtime)

      // Open session A and confirm narrowed record:read + topics topic:read + notification:send
      const sessionA = await runtime.openLocal({ distDir: dir, extensionId: VALID_EXT_ID, version: '1.0.0' })
      const confirmedA = await runtime.confirmGrants({
        sessionId: sessionA.sessionId,
        grants: [
          { scope: 'record:read', range: 'created_by_app' },
          { scope: 'topic:read', range: 'topics', allowed_topic_uids: ['topic_water'] },
          { scope: 'notification:send', range: 'all' },
        ],
      })
      const staleRevisionA = confirmedA.grantRevision!

      // Open sibling session B on the SAME installationId, then revoke notification:send in session B
      const sessionB = await runtime.openLocal({ distDir: dir, extensionId: VALID_EXT_ID, version: '1.0.0' })
      const afterRevokeB = await runtime.confirmGrants({
        sessionId: sessionB.sessionId,
        toggle: { scope: 'notification:send', enabled: false },
      })
      expect(afterRevokeB.grantedPermissions).toEqual([
        { scope: 'record:read', range: 'created_by_app' },
        { scope: 'topic:read', range: 'topics', allowed_topic_uids: ['topic_water'] },
      ])

      // Stale session A now toggles unrelated `arrangement:write` ON -> MUST NOT resurrect revoked notification:send,
      // and MUST preserve narrowed record:read + topic:read (topics) verbatim!
      const afterToggleA = await runtime.confirmGrants({
        sessionId: sessionA.sessionId,
        toggle: { scope: 'arrangement:write', enabled: true },
      })
      expect(afterToggleA.grantedPermissions).toEqual([
        { scope: 'record:read', range: 'created_by_app' },
        { scope: 'topic:read', range: 'topics', allowed_topic_uids: ['topic_water'] },
        { scope: 'arrangement:write', range: 'created_by_app' },
      ])
      expect(upsertPayloads.at(-1)?.grants).toEqual([
        { scope: 'record:read', range: 'created_by_app' },
        { scope: 'topic:read', range: 'topics', allowed_topic_uids: ['topic_water'] },
        { scope: 'arrangement:write', range: 'created_by_app' },
      ])

      // Stale full-list confirmation carrying outdated grantRevision is rejected cleanly
      await expect(runtime.confirmGrants({
        sessionId: sessionA.sessionId,
        expectedGrantRevision: staleRevisionA,
        grants: [
          { scope: 'record:read', range: 'created_by_app' },
          { scope: 'notification:send', range: 'all' },
        ],
      })).rejects.toThrow('其他窗口')

      // R3-F1 regression: cross-version stale session v1 MUST NOT overwrite or widen v2 grants via toggle
      const dirV2 = mkdtempSync(path.join(os.tmpdir(), 'arkme-notif-r3f1-v2-'))
      try {
        writeFileSync(path.join(dirV2, 'manifest.json'), JSON.stringify({
          format: 'arkme-miniapp',
          format_version: 1,
          name: '喝水提醒 Pro',
          version: '2.0.0',
          min_bridge_version: '1.0.0',
          description: '定时喝水提醒 v2',
          entry: 'index.html',
          icon: 'icon.png',
          storage: { schema_version: 1 },
          permissions: [
            { scope: 'topic:read', required: false, default_range: 'all', reason: '读取主题' },
            { scope: 'notification:send', required: false, default_range: 'all', reason: '定时提醒喝水' },
          ],
          allowed_external_urls: [],
        }))
        writeFileSync(path.join(dirV2, 'index.html'), '<!doctype html><html><head></head><body>V2</body></html>')
        writeFileSync(path.join(dirV2, 'icon.png'), Buffer.from(MINIAPP_PLACEHOLDER_ICON_PNG_BASE64, 'base64'))

        const sessionV2 = await runtime.openLocal({ distDir: dirV2, extensionId: VALID_EXT_ID, version: '2.0.0' })
        await runtime.confirmGrants({
          sessionId: sessionV2.sessionId,
          grants: [
            { scope: 'topic:read', range: 'topics', allowed_topic_uids: ['topic_v2'] },
            { scope: 'notification:send', range: 'all' },
          ],
        })
        const upsertsBeforeStaleV1 = upsertPayloads.length

        // Old v1 session attempts single-scope toggle -> rejected with cross-version conflict, ZERO backend overwrite
        await expect(runtime.confirmGrants({
          sessionId: sessionA.sessionId,
          toggle: { scope: 'notification:send', enabled: false },
        })).rejects.toThrow('新版本')
        expect(upsertPayloads).toHaveLength(upsertsBeforeStaleV1)
        expect(upsertPayloads.at(-1)?.grants).toEqual([
          { scope: 'topic:read', range: 'topics', allowed_topic_uids: ['topic_v2'] },
          { scope: 'notification:send', range: 'all' },
        ])
      } finally {
        rmSync(dirV2, { recursive: true, force: true })
      }
    } finally {
      for (const rt of runtimes) await rt.close()
      rmSync(dir, { recursive: true, force: true })
      rmSync(cacheDir, { recursive: true, force: true })
    }
  })

  it('F2 regression: reopening MiniApp (and restarting runtime) preserves saved notification:send grant instead of wiping it', async () => {
    const dir = mkdtempSync(path.join(os.tmpdir(), 'arkme-notif-f2-dist-'))
    const cacheDir = mkdtempSync(path.join(os.tmpdir(), 'arkme-notif-f2-cache-'))
    const runtimes: ArkmeDesktopMiniAppRuntime[] = []
    try {
      writeFileSync(path.join(dir, 'manifest.json'), JSON.stringify({
        format: 'arkme-miniapp',
        format_version: 1,
        name: '喝水提醒 Pro',
        version: '1.0.0',
        min_bridge_version: '1.0.0',
        description: '定时喝水提醒',
        entry: 'index.html',
        icon: 'icon.png',
        storage: { schema_version: 1 },
        permissions: [
          { scope: 'storage:private', required: true, default_range: 'created_by_app', reason: '保存打卡记录' },
          { scope: 'record:read', required: true, default_range: 'all', reason: '读取记录' },
          { scope: 'notification:send', required: false, default_range: 'all', reason: '定时提醒喝水' },
        ],
        allowed_external_urls: [],
      }))
      writeFileSync(path.join(dir, 'index.html'), '<!doctype html><html><head></head><body>OK</body></html>')
      writeFileSync(path.join(dir, 'icon.png'), Buffer.from(MINIAPP_PLACEHOLDER_ICON_PNG_BASE64, 'base64'))

      const extensionPost = vi.fn(async () => ({ ok: true }))
      const runtime1 = new ArkmeDesktopMiniAppRuntime({
        extensionPost: extensionPost as never,
        runtimeInvoke: vi.fn(async () => ({ ok: true as const, result: {} })),
        currentUserId: async () => 742,
        webPort: 34567,
        cacheDirectory: cacheDir,
      })
      runtimes.push(runtime1)

      // 1. First open requires consent and starts with empty grants
      const first = await runtime1.openLocal({ distDir: dir, extensionId: VALID_EXT_ID, version: '1.0.0' })
      expect(first.grantsConfirmed).toBe(false)
      expect(first.grantedPermissions).toEqual([])

      // Confirm grants with narrowed record:read + notification:send ON
      await runtime1.confirmGrants({
        sessionId: first.sessionId,
        grants: [
          { scope: 'storage:private', range: 'created_by_app' },
          { scope: 'record:read', range: 'created_by_app' },
          { scope: 'notification:send', range: 'all' },
        ],
      })

      // 2. Reopen from notification card (same runtime) -> grantsConfirmed=true, notification:send preserved!
      const reopened = await runtime1.openLocal({
        distDir: dir,
        extensionId: VALID_EXT_ID,
        version: '1.0.0',
        launchParams: { notification_uid: 'mpn_1', notification_route: '/checkin' },
      })
      expect(reopened.grantsConfirmed).toBe(true)
      expect(reopened.grantedPermissions).toEqual([
        { scope: 'storage:private', range: 'created_by_app' },
        { scope: 'record:read', range: 'created_by_app' },
        { scope: 'notification:send', range: 'all' },
      ])

      // 3. Brand-new runtime instance (simulated restart) restores persisted grants from cacheDir
      const runtime2 = new ArkmeDesktopMiniAppRuntime({
        extensionPost: extensionPost as never,
        runtimeInvoke: vi.fn(async () => ({ ok: true as const, result: {} })),
        currentUserId: async () => 742,
        webPort: 34567,
        cacheDirectory: cacheDir,
      })
      runtimes.push(runtime2)
      const afterRestart = await runtime2.openLocal({ distDir: dir, extensionId: VALID_EXT_ID, version: '1.0.0' })
      expect(afterRestart.grantsConfirmed).toBe(true)
      expect(afterRestart.grantedPermissions.some((g) => g.scope === 'notification:send')).toBe(true)

      // 4. Permission-unchanged version upgrade (even with UI HTML change & user-narrowed record:read)
      //    silently renews server grants and opens directly WITHOUT re-prompting, keeping notification:send ON!
      writeFileSync(path.join(dir, 'index.html'), '<!doctype html><html><head></head><body>OK v1.0.1 tweaked UI</body></html>')
      const upsertCountBeforeUpgrade = extensionPost.mock.calls.filter(([p]) => p === '/api/v1/miniapps/grants/upsert').length
      const upgraded = await runtime2.openLocal({ distDir: dir, extensionId: VALID_EXT_ID, version: '1.0.1' })
      expect(upgraded.grantsConfirmed).toBe(true)
      expect(upgraded.isUpgradeReconsent).toBeUndefined()
      expect(upgraded.grantedPermissions).toEqual([
        { scope: 'storage:private', range: 'created_by_app' },
        { scope: 'record:read', range: 'created_by_app' },
        { scope: 'notification:send', range: 'all' },
      ])
      const upsertCallsAfterUpgrade = extensionPost.mock.calls.filter(([p]) => p === '/api/v1/miniapps/grants/upsert')
      expect(upsertCallsAfterUpgrade.length).toBe(upsertCountBeforeUpgrade + 1)
      expect(upsertCallsAfterUpgrade.at(-1)?.[1]).toMatchObject({
        extension_id: VALID_EXT_ID,
        version: '1.0.1',
        grants: [
          { scope: 'storage:private', range: 'created_by_app' },
          { scope: 'record:read', range: 'created_by_app' },
          { scope: 'notification:send', range: 'all' },
        ],
      })

      // 5. Permission-expanding upgrade (adds new required ai:complete) MUST require re-consent,
      //    show change badge, and STILL preserve prior notification:send ON + narrowed record:read!
      writeFileSync(path.join(dir, 'manifest.json'), JSON.stringify({
        format: 'arkme-miniapp',
        format_version: 1,
        name: '喝水提醒 Pro',
        version: '1.0.2',
        min_bridge_version: '1.0.0',
        description: '定时喝水提醒',
        entry: 'index.html',
        icon: 'icon.png',
        storage: { schema_version: 1 },
        permissions: [
          { scope: 'storage:private', required: true, default_range: 'created_by_app', reason: '保存打卡记录' },
          { scope: 'record:read', required: true, default_range: 'all', reason: '读取记录' },
          { scope: 'ai:complete', required: true, default_range: 'created_by_app', reason: '新增智能饮水建议' },
          { scope: 'notification:send', required: false, default_range: 'all', reason: '定时提醒喝水' },
        ],
        allowed_external_urls: [],
      }))
      const expanded = await runtime2.openLocal({ distDir: dir, extensionId: VALID_EXT_ID, version: '1.0.2' })
      expect(expanded.grantsConfirmed).toBe(false)
      expect(expanded.isUpgradeReconsent).toBe(true)
      expect(expanded.previousVersion).toBe('1.0.1')
      expect(expanded.permissionChanges).toEqual([
        { scope: 'ai:complete', kind: 'added', newDefaultRange: 'created_by_app' },
      ])
      expect(expanded.grantedPermissions).toEqual([
        { scope: 'storage:private', range: 'created_by_app' },
        { scope: 'record:read', range: 'created_by_app' },
        { scope: 'notification:send', range: 'all' },
      ])
      await act(async () => { root.render(<ArkmeMiniAppPlayerModal session={expanded} onClose={vi.fn()} />) })
      expect(document.querySelector('[data-miniapp-upgrade-reconsent="true"]')).not.toBeNull()
      expect(document.querySelector('[data-miniapp-perm-change="added"]')?.textContent).toContain('新增')
      const optCheckbox = document.querySelector<HTMLInputElement>('[data-miniapp-optional-scope="notification:send"]')!
      expect(optCheckbox.checked).toBe(true)
      const rangeSelect = document.querySelector<HTMLSelectElement>('[data-miniapp-range-scope="record:read"]')!
      expect(rangeSelect.value).toBe('created_by_app')

      // 6. Explicitly turning notification:send OFF persists removal across future reopens AND future silent upgrades
      await runtime2.confirmGrants({
        sessionId: expanded.sessionId,
        grants: [
          { scope: 'storage:private', range: 'created_by_app' },
          { scope: 'record:read', range: 'created_by_app' },
          { scope: 'ai:complete', range: 'created_by_app' },
        ],
      })
      const afterRevoke = await runtime2.openLocal({ distDir: dir, extensionId: VALID_EXT_ID, version: '1.0.3' })
      expect(afterRevoke.grantsConfirmed).toBe(true)
      expect(afterRevoke.grantedPermissions.some((g) => g.scope === 'notification:send')).toBe(false)
    } finally {
      for (const rt of runtimes) await rt.close()
      rmSync(dir, { recursive: true, force: true })
      rmSync(cacheDir, { recursive: true, force: true })
    }
  })

  it('seamless upgrade edge cases: newly added optional notification stays OFF silently, range expansion triggers re-consent, upsert failure fails closed, legacy v3.0.86 cache migrates, and supplied webSha256 matches cloud', async () => {
    const dir = mkdtempSync(path.join(os.tmpdir(), 'arkme-mp-seamless-edges-'))
    const cacheDir = mkdtempSync(path.join(os.tmpdir(), 'arkme-mp-seamless-edges-cache-'))
    const runtimes: ArkmeDesktopMiniAppRuntime[] = []
    try {
      writeFileSync(path.join(dir, 'index.html'), '<!doctype html><html><head></head><body>v1</body></html>')
      writeFileSync(path.join(dir, 'icon.png'), Buffer.from(MINIAPP_PLACEHOLDER_ICON_PNG_BASE64, 'base64'))
      const writeManifest = (version: string, permissions: Array<Record<string, unknown>>) => {
        writeFileSync(path.join(dir, 'manifest.json'), JSON.stringify({
          format: 'arkme-miniapp',
          format_version: 1,
          name: '习惯打卡',
          version,
          min_bridge_version: '1.0.0',
          description: '打卡',
          entry: 'index.html',
          icon: 'icon.png',
          storage: { schema_version: 1 },
          permissions,
          allowed_external_urls: [],
        }))
      }

      let failNextUpsert = false
      const extensionPost = vi.fn(async (endpoint: string, body: Record<string, unknown>) => {
        if (endpoint === '/api/v1/miniapps/grants/upsert' && failNextUpsert) {
          failNextUpsert = false
          throw new Error('network offline')
        }
        return { ok: true, body }
      })
      const runtime = new ArkmeDesktopMiniAppRuntime({
        extensionPost: extensionPost as never,
        runtimeInvoke: vi.fn(async () => ({ ok: true as const, result: {} })),
        currentUserId: async () => 742,
        webPort: 34567,
        cacheDirectory: cacheDir,
      })
      runtimes.push(runtime)

      // A. v1.0.0 has storage:private + arrangement:read(created_by_app)
      writeManifest('1.0.0', [
        { scope: 'storage:private', required: true, default_range: 'created_by_app', reason: '本地数据' },
        { scope: 'arrangement:read', required: true, default_range: 'created_by_app', reason: '读取安排' },
      ])
      const zipShaV1 = 'a'.repeat(64)
      const s1 = await runtime.openLocal({ distDir: dir, extensionId: VALID_EXT_ID, version: '1.0.0', webSha256: zipShaV1 })
      expect(s1.grantsConfirmed).toBe(false)
      await runtime.confirmGrants({
        sessionId: s1.sessionId,
        grants: [
          { scope: 'storage:private', range: 'created_by_app' },
          { scope: 'arrangement:read', range: 'created_by_app' },
        ],
      })

      // B. v1.0.1 adds optional notification:send ONLY -> silent upgrade, keeps notification:send OFF!
      writeManifest('1.0.1', [
        { scope: 'storage:private', required: true, default_range: 'created_by_app', reason: '本地数据' },
        { scope: 'arrangement:read', required: true, default_range: 'created_by_app', reason: '读取安排' },
        { scope: 'notification:send', required: false, default_range: 'all', reason: '按需开启提醒' },
      ])
      const zipShaV101 = 'b'.repeat(64)
      const s2 = await runtime.openLocal({ distDir: dir, extensionId: VALID_EXT_ID, version: '1.0.1', webSha256: zipShaV101 })
      expect(s2.grantsConfirmed).toBe(true)
      expect(s2.grantedPermissions.map((g) => g.scope)).toEqual(['storage:private', 'arrangement:read'])

      // C. v1.0.2 widens arrangement:read default_range created_by_app -> all -> MUST re-consent with range_expanded!
      writeManifest('1.0.2', [
        { scope: 'storage:private', required: true, default_range: 'created_by_app', reason: '本地数据' },
        { scope: 'arrangement:read', required: true, default_range: 'all', reason: '读取全部安排' },
        { scope: 'notification:send', required: false, default_range: 'all', reason: '按需开启提醒' },
      ])
      const s3 = await runtime.openLocal({ distDir: dir, extensionId: VALID_EXT_ID, version: '1.0.2', webSha256: 'c'.repeat(64) })
      expect(s3.grantsConfirmed).toBe(false)
      expect(s3.isUpgradeReconsent).toBe(true)
      expect(s3.permissionChanges).toEqual([
        {
          scope: 'arrangement:read',
          kind: 'range_expanded',
          previousDefaultRange: 'created_by_app',
          newDefaultRange: 'all',
        },
      ])
      // Confirm keeping narrowed created_by_app & enabling notification:send
      await runtime.confirmGrants({
        sessionId: s3.sessionId,
        grants: [
          { scope: 'storage:private', range: 'created_by_app' },
          { scope: 'arrangement:read', range: 'created_by_app' },
          { scope: 'notification:send', range: 'all' },
        ],
      })

      // D. v1.0.3 keeps manifest identical (default_range: all) while user kept narrowed created_by_app,
      //    but server upsert fails -> MUST fail closed (grantsConfirmed=false) while preserving all settings!
      failNextUpsert = true
      const s4Failed = await runtime.openLocal({ distDir: dir, extensionId: VALID_EXT_ID, version: '1.0.3', webSha256: 'd'.repeat(64) })
      expect(s4Failed.grantsConfirmed).toBe(false)
      expect(s4Failed.isUpgradeReconsent).toBe(true)
      expect(s4Failed.grantedPermissions).toEqual([
        { scope: 'storage:private', range: 'created_by_app' },
        { scope: 'arrangement:read', range: 'created_by_app' },
        { scope: 'notification:send', range: 'all' },
      ])

      // Retry when network recovers -> silently succeeds & opens directly!
      const s4Ok = await runtime.openLocal({ distDir: dir, extensionId: VALID_EXT_ID, version: '1.0.3', webSha256: 'd'.repeat(64) })
      expect(s4Ok.grantsConfirmed).toBe(true)
      expect(s4Ok.grantedPermissions).toEqual([
        { scope: 'storage:private', range: 'created_by_app' },
        { scope: 'arrangement:read', range: 'created_by_app' },
        { scope: 'notification:send', range: 'all' },
      ])

      // E. Legacy v3.0.86 grants-v1.json (no manifestPermissions field) migrates seamlessly when existing grants cover new manifest
      const legacyCacheDir = mkdtempSync(path.join(os.tmpdir(), 'arkme-mp-legacy-cache-'))
      try {
        writeFileSync(path.join(legacyCacheDir, 'grants-v1.json'), JSON.stringify({
          schemaVersion: 1,
          entries: {
            [`dsh-preview-742-${VALID_EXT_ID}`]: {
              installationId: `dsh-preview-742-${VALID_EXT_ID}`,
              extensionId: VALID_EXT_ID,
              version: '1.0.0',
              webSha256: '1'.repeat(64),
              grants: [
                { scope: 'storage:private', range: 'created_by_app' },
                { scope: 'notification:send', range: 'all' },
              ],
              updatedAt: 1795800000000,
            },
          },
        }))
        writeManifest('1.0.1', [
          { scope: 'storage:private', required: true, default_range: 'created_by_app', reason: '本地数据' },
          { scope: 'notification:send', required: false, default_range: 'all', reason: '按需开启提醒' },
        ])
        const legacyRuntime = new ArkmeDesktopMiniAppRuntime({
          extensionPost: extensionPost as never,
          runtimeInvoke: vi.fn(async () => ({ ok: true as const, result: {} })),
          currentUserId: async () => 742,
          webPort: 34567,
          cacheDirectory: legacyCacheDir,
        })
        runtimes.push(legacyRuntime)
        const migrated = await legacyRuntime.openLocal({ distDir: dir, extensionId: VALID_EXT_ID, version: '1.0.1', webSha256: '2'.repeat(64) })
        expect(migrated.grantsConfirmed).toBe(true)
        expect(migrated.grantedPermissions).toEqual([
          { scope: 'storage:private', range: 'created_by_app' },
          { scope: 'notification:send', range: 'all' },
        ])
      } finally {
        rmSync(legacyCacheDir, { recursive: true, force: true })
      }

      // F. Manifest v2 AI slot / pipeline / room capability expansion triggers re-consent while keeping prior settings
      const capDir = mkdtempSync(path.join(os.tmpdir(), 'arkme-mp-cap-diff-'))
      const capCacheDir = mkdtempSync(path.join(os.tmpdir(), 'arkme-mp-cap-cache-'))
      try {
        writeFileSync(path.join(capDir, 'index.html'), '<!doctype html><html><head></head><body>cap</body></html>')
        writeFileSync(path.join(capDir, 'icon.png'), Buffer.from(MINIAPP_PLACEHOLDER_ICON_PNG_BASE64, 'base64'))
        writeFileSync(path.join(capDir, 'manifest.json'), JSON.stringify({
          format: 'arkme-miniapp',
          format_version: 2,
          name: 'AI管线测试',
          version: '1.0.0',
          min_bridge_version: '1.0.0',
          description: 'v1',
          entry: 'index.html',
          icon: 'icon.png',
          storage: { schema_version: 1 },
          permissions: [
            { scope: 'ai:complete', required: true, default_range: 'all', reason: 'AI' },
            { scope: 'notification:send', required: false, default_range: 'all', reason: '提醒' },
          ],
          ai: { required_slots: ['text.fast'] },
          pipelines: [{
            id: 'daily_digest',
            name: '每日摘要',
            triggers: [{ type: 'manual_backfill' }],
            steps: [{ id: 's1', kind: 'llm_extract' }],
          }],
          allowed_external_urls: [],
        }))
        const capRt = new ArkmeDesktopMiniAppRuntime({
          extensionPost: extensionPost as never,
          runtimeInvoke: vi.fn(async () => ({ ok: true as const, result: {} })),
          currentUserId: async () => 742,
          webPort: 34567,
          cacheDirectory: capCacheDir,
        })
        runtimes.push(capRt)
        const c1 = await capRt.openLocal({ distDir: capDir, extensionId: VALID_EXT_ID, version: '1.0.0', webSha256: '3'.repeat(64) })
        await capRt.confirmGrants({
          sessionId: c1.sessionId,
          grants: [
            { scope: 'ai:complete', range: 'all' },
            { scope: 'notification:send', range: 'all' },
          ],
        })
        // Description/UI tweak with same AI slots & pipeline kinds -> silent upgrade!
        writeFileSync(path.join(capDir, 'manifest.json'), JSON.stringify({
          format: 'arkme-miniapp',
          format_version: 2,
          name: 'AI管线测试',
          version: '1.0.1',
          min_bridge_version: '1.0.0',
          description: 'v1.0.1 UI polish',
          entry: 'index.html',
          icon: 'icon.png',
          storage: { schema_version: 1 },
          permissions: [
            { scope: 'ai:complete', required: true, default_range: 'all', reason: 'AI' },
            { scope: 'notification:send', required: false, default_range: 'all', reason: '提醒' },
          ],
          ai: { required_slots: ['text.fast'] },
          pipelines: [{
            id: 'daily_digest',
            name: '每日摘要优化版',
            triggers: [{ type: 'manual_backfill' }],
            steps: [{ id: 's1', kind: 'llm_extract' }],
          }],
          allowed_external_urls: [],
        }))
        const c2 = await capRt.openLocal({ distDir: capDir, extensionId: VALID_EXT_ID, version: '1.0.1', webSha256: '4'.repeat(64) })
        expect(c2.grantsConfirmed).toBe(true)
        expect(c2.grantedPermissions.some((g) => g.scope === 'notification:send')).toBe(true)

        // Adding new AI slot + schedule trigger + notify step + room -> MUST trigger re-consent!
        writeFileSync(path.join(capDir, 'manifest.json'), JSON.stringify({
          format: 'arkme-miniapp',
          format_version: 2,
          name: 'AI管线测试',
          version: '1.1.0',
          min_bridge_version: '1.0.0',
          description: 'v1.1.0 capability expansion',
          entry: 'index.html',
          icon: 'icon.png',
          storage: { schema_version: 1 },
          permissions: [
            { scope: 'ai:complete', required: true, default_range: 'all', reason: 'AI' },
            { scope: 'notification:send', required: false, default_range: 'all', reason: '提醒' },
          ],
          ai: { required_slots: ['text.fast'], optional_slots: ['image.gen'] },
          pipelines: [{
            id: 'daily_digest',
            name: '每日摘要优化版',
            triggers: [{ type: 'manual_backfill' }, { type: 'schedule' }],
            steps: [{ id: 's1', kind: 'llm_extract' }, { id: 's2', kind: 'notify' }],
          }],
          room: { min_seats: 2, max_seats: 4 },
          allowed_external_urls: [],
        }))
        const c3 = await capRt.openLocal({ distDir: capDir, extensionId: VALID_EXT_ID, version: '1.1.0', webSha256: '5'.repeat(64) })
        expect(c3.grantsConfirmed).toBe(false)
        expect(c3.isUpgradeReconsent).toBe(true)
        expect(c3.capabilityChanges).toEqual({
          addedAISlots: ['image.gen'],
          addedOrExpandedPipelines: ['daily_digest'],
          addedRoomCapability: true,
        })
        expect(c3.grantedPermissions.some((g) => g.scope === 'notification:send')).toBe(true)

        // G. Codex R1-F2 regression: same pipeline ID, trigger type, and step kind, but widening fetch_source.sources
        //    or shortening debounce or changing cron or adding a 2nd step MUST require re-consent!
        await capRt.confirmGrants({
          sessionId: c3.sessionId,
          grants: [
            { scope: 'ai:complete', range: 'all' },
            { scope: 'notification:send', range: 'all' },
          ],
        })
        writeFileSync(path.join(capDir, 'manifest.json'), JSON.stringify({
          format: 'arkme-miniapp',
          format_version: 2,
          name: 'AI管线测试',
          version: '1.1.1',
          min_bridge_version: '1.0.0',
          description: 'v1.1.1 same kinds but expanded sources & cron',
          entry: 'index.html',
          icon: 'icon.png',
          storage: { schema_version: 1 },
          permissions: [
            { scope: 'ai:complete', required: true, default_range: 'all', reason: 'AI' },
            { scope: 'notification:send', required: false, default_range: 'all', reason: '提醒' },
          ],
          ai: { required_slots: ['text.fast'], optional_slots: ['image.gen'] },
          pipelines: [{
            id: 'daily_digest',
            name: '每日摘要优化版',
            triggers: [{ type: 'manual_backfill' }, { type: 'schedule', cron: '0 8 * * *' }],
            steps: [
              { id: 's1', kind: 'llm_extract', sources: ['record', 'recording'] },
              { id: 's2', kind: 'notify' },
            ],
          }],
          room: { min_seats: 2, max_seats: 4 },
          allowed_external_urls: [],
        }))
        const c4 = await capRt.openLocal({ distDir: capDir, extensionId: VALID_EXT_ID, version: '1.1.1', webSha256: '6'.repeat(64) })
        expect(c4.grantsConfirmed).toBe(false)
        expect(c4.capabilityChanges?.addedOrExpandedPipelines).toEqual(['daily_digest'])

        // G2. Removing or zeroing numeric upper-bound caps (top_k: 1 -> omitted / 0) MUST require re-consent!
        writeFileSync(path.join(capDir, 'manifest.json'), JSON.stringify({
          format: 'arkme-miniapp',
          format_version: 2,
          name: 'AI管线测试',
          version: '1.1.2',
          min_bridge_version: '1.0.0',
          description: 'v1.1.2 explicit top_k',
          entry: 'index.html',
          icon: 'icon.png',
          storage: { schema_version: 1 },
          permissions: [
            { scope: 'ai:complete', required: true, default_range: 'all', reason: 'AI' },
          ],
          ai: { required_slots: ['text.fast'] },
          pipelines: [{
            id: 'recall_pipe',
            name: '召回',
            triggers: [{ type: 'manual_backfill' }],
            steps: [{ id: 'r1', kind: 'semantic_recall', top_k: 1, limit: 5 }],
          }],
          allowed_external_urls: [],
        }))
        const c5 = await capRt.openLocal({ distDir: capDir, extensionId: VALID_EXT_ID, version: '1.1.2', webSha256: '61'.repeat(32) })
        await capRt.confirmGrants({ sessionId: c5.sessionId, grants: [{ scope: 'ai:complete', range: 'all' }] })
        writeFileSync(path.join(capDir, 'manifest.json'), JSON.stringify({
          format: 'arkme-miniapp',
          format_version: 2,
          name: 'AI管线测试',
          version: '1.1.3',
          min_bridge_version: '1.0.0',
          description: 'v1.1.3 omitted top_k falls back to server default',
          entry: 'index.html',
          icon: 'icon.png',
          storage: { schema_version: 1 },
          permissions: [
            { scope: 'ai:complete', required: true, default_range: 'all', reason: 'AI' },
          ],
          ai: { required_slots: ['text.fast'] },
          pipelines: [{
            id: 'recall_pipe',
            name: '召回',
            triggers: [{ type: 'manual_backfill' }],
            steps: [{ id: 'r1', kind: 'semantic_recall', limit: 5 }],
          }],
          allowed_external_urls: [],
        }))
        const c6 = await capRt.openLocal({ distDir: capDir, extensionId: VALID_EXT_ID, version: '1.1.3', webSha256: '62'.repeat(32) })
        expect(c6.grantsConfirmed).toBe(false)
        expect(c6.capabilityChanges?.addedOrExpandedPipelines).toEqual(['recall_pipe'])

        // G3. on_data_change wildcard sources (specific -> omitted/empty) & default debounce (omitted/0 == 15 -> 5)
        //     MUST require re-consent, while omitted -> 15 (server normalized) stays silent!
        writeFileSync(path.join(capDir, 'manifest.json'), JSON.stringify({
          format: 'arkme-miniapp',
          format_version: 2,
          name: 'AI管线测试',
          version: '1.1.4',
          min_bridge_version: '1.0.0',
          description: 'v1.1.4 specific sources + default debounce',
          entry: 'index.html',
          icon: 'icon.png',
          storage: { schema_version: 1 },
          permissions: [
            { scope: 'ai:complete', required: true, default_range: 'all', reason: 'AI' },
          ],
          ai: { required_slots: ['text.fast'] },
          pipelines: [{
            id: 'inc_pipe',
            name: '增量',
            triggers: [{ type: 'on_data_change', sources: ['record'] }],
            steps: [{ id: 's1', kind: 'notify' }],
          }],
          allowed_external_urls: [],
        }))
        const c7 = await capRt.openLocal({ distDir: capDir, extensionId: VALID_EXT_ID, version: '1.1.4', webSha256: '63'.repeat(32) })
        await capRt.confirmGrants({ sessionId: c7.sessionId, grants: [{ scope: 'ai:complete', range: 'all' }] })
        // Omitted debounce -> explicit 15 (same effective default) -> SILENT!
        writeFileSync(path.join(capDir, 'manifest.json'), JSON.stringify({
          format: 'arkme-miniapp',
          format_version: 2,
          name: 'AI管线测试',
          version: '1.1.5',
          min_bridge_version: '1.0.0',
          description: 'v1.1.5 explicit 15 debounce',
          entry: 'index.html',
          icon: 'icon.png',
          storage: { schema_version: 1 },
          permissions: [
            { scope: 'ai:complete', required: true, default_range: 'all', reason: 'AI' },
          ],
          ai: { required_slots: ['text.fast'] },
          pipelines: [{
            id: 'inc_pipe',
            name: '增量',
            triggers: [{ type: 'on_data_change', sources: ['record'], debounce_minutes: 15 }],
            steps: [{ id: 's1', kind: 'notify' }],
          }],
          allowed_external_urls: [],
        }))
        const c8 = await capRt.openLocal({ distDir: capDir, extensionId: VALID_EXT_ID, version: '1.1.5', webSha256: '64'.repeat(32) })
        expect(c8.grantsConfirmed).toBe(true)
        // Specific sources ["record"] -> omitted wildcard sources -> MUST require re-consent!
        writeFileSync(path.join(capDir, 'manifest.json'), JSON.stringify({
          format: 'arkme-miniapp',
          format_version: 2,
          name: 'AI管线测试',
          version: '1.1.6',
          min_bridge_version: '1.0.0',
          description: 'v1.1.6 wildcard sources',
          entry: 'index.html',
          icon: 'icon.png',
          storage: { schema_version: 1 },
          permissions: [
            { scope: 'ai:complete', required: true, default_range: 'all', reason: 'AI' },
          ],
          ai: { required_slots: ['text.fast'] },
          pipelines: [{
            id: 'inc_pipe',
            name: '增量',
            triggers: [{ type: 'on_data_change', debounce_minutes: 15 }],
            steps: [{ id: 's1', kind: 'notify' }],
          }],
          allowed_external_urls: [],
        }))
        const c9 = await capRt.openLocal({ distDir: capDir, extensionId: VALID_EXT_ID, version: '1.1.6', webSha256: '65'.repeat(32) })
        expect(c9.grantsConfirmed).toBe(false)
        expect(c9.capabilityChanges?.addedOrExpandedPipelines).toEqual(['inc_pipe'])
        // Default 15 -> 5 min debounce -> MUST require re-consent!
        writeFileSync(path.join(capDir, 'manifest.json'), JSON.stringify({
          format: 'arkme-miniapp',
          format_version: 2,
          name: 'AI管线测试',
          version: '1.1.7',
          min_bridge_version: '1.0.0',
          description: 'v1.1.7 shortened debounce 5',
          entry: 'index.html',
          icon: 'icon.png',
          storage: { schema_version: 1 },
          permissions: [
            { scope: 'ai:complete', required: true, default_range: 'all', reason: 'AI' },
          ],
          ai: { required_slots: ['text.fast'] },
          pipelines: [{
            id: 'inc_pipe',
            name: '增量',
            triggers: [{ type: 'on_data_change', sources: ['record'], debounce_minutes: 5 }],
            steps: [{ id: 's1', kind: 'notify' }],
          }],
          allowed_external_urls: [],
        }))
        const c10 = await capRt.openLocal({ distDir: capDir, extensionId: VALID_EXT_ID, version: '1.1.7', webSha256: '66'.repeat(32) })
        expect(c10.grantsConfirmed).toBe(false)
        expect(c10.capabilityChanges?.addedOrExpandedPipelines).toEqual(['inc_pipe'])
      } finally {
        rmSync(capDir, { recursive: true, force: true })
        rmSync(capCacheDir, { recursive: true, force: true })
      }

      // H. Codex R1-F1 + R1-F3 + stale cross-window consent regressions:
      //    (1) Already-enabled optional permission promoted to required MUST trigger became_required re-consent;
      //    (2) Shrinking permissions to [] when silent upsert fails MUST still render consent/retry UI and accept retry;
      //    (3) Stale unconfirmed consent session cannot resurrect a grant revoked in another window even without expectedGrantRevision.
      const edgeDir = mkdtempSync(path.join(os.tmpdir(), 'arkme-mp-r1-fixes-'))
      const edgeCacheDir = mkdtempSync(path.join(os.tmpdir(), 'arkme-mp-r1-fixes-cache-'))
      try {
        writeFileSync(path.join(edgeDir, 'index.html'), '<!doctype html><html><head></head><body>edge</body></html>')
        writeFileSync(path.join(edgeDir, 'icon.png'), Buffer.from(MINIAPP_PLACEHOLDER_ICON_PNG_BASE64, 'base64'))
        writeFileSync(path.join(edgeDir, 'manifest.json'), JSON.stringify({
          format: 'arkme-miniapp',
          format_version: 1,
          name: '升级边界测试',
          version: '1.0.0',
          min_bridge_version: '1.0.0',
          description: 'v1',
          entry: 'index.html',
          icon: 'icon.png',
          storage: { schema_version: 1 },
          permissions: [
            { scope: 'storage:private', required: true, default_range: 'created_by_app', reason: '存档' },
            { scope: 'record:read', required: false, default_range: 'created_by_app', reason: '可选读快记' },
            { scope: 'notification:send', required: false, default_range: 'all', reason: '提醒' },
          ],
          allowed_external_urls: [],
        }))
        const edgeRt = new ArkmeDesktopMiniAppRuntime({
          extensionPost: extensionPost as never,
          runtimeInvoke: vi.fn(async () => ({ ok: true as const, result: {} })),
          currentUserId: async () => 742,
          webPort: 34567,
          cacheDirectory: edgeCacheDir,
        })
        runtimes.push(edgeRt)
        const e1 = await edgeRt.openLocal({ distDir: edgeDir, extensionId: VALID_EXT_ID, version: '1.0.0', webSha256: '7'.repeat(64) })
        await edgeRt.confirmGrants({
          sessionId: e1.sessionId,
          grants: [
            { scope: 'storage:private', range: 'created_by_app' },
            { scope: 'record:read', range: 'created_by_app' },
            { scope: 'notification:send', range: 'all' },
          ],
        })

        // (1) Promote already-enabled optional record:read -> required: true
        writeFileSync(path.join(edgeDir, 'manifest.json'), JSON.stringify({
          format: 'arkme-miniapp',
          format_version: 1,
          name: '升级边界测试',
          version: '1.0.1',
          min_bridge_version: '1.0.0',
          description: 'v1.0.1',
          entry: 'index.html',
          icon: 'icon.png',
          storage: { schema_version: 1 },
          permissions: [
            { scope: 'storage:private', required: true, default_range: 'created_by_app', reason: '存档' },
            { scope: 'record:read', required: true, default_range: 'created_by_app', reason: '现在为必需' },
            { scope: 'notification:send', required: false, default_range: 'all', reason: '提醒' },
          ],
          allowed_external_urls: [],
        }))
        const promoted = await edgeRt.openLocal({ distDir: edgeDir, extensionId: VALID_EXT_ID, version: '1.0.1', webSha256: '8'.repeat(64) })
        expect(promoted.grantsConfirmed).toBe(false)
        expect(promoted.isUpgradeReconsent).toBe(true)
        expect(promoted.permissionChanges).toEqual([
          { scope: 'record:read', kind: 'became_required', previousDefaultRange: 'created_by_app', newDefaultRange: 'created_by_app' },
        ])

        // (3) While `promoted` consent screen is open, Window A (e1) revokes notification:send -> stale `promoted` cannot confirm
        //     either WITH expectedGrantRevision OR WITHOUT expectedGrantRevision!
        const promotedRevisionBeforeRevoke = promoted.grantRevision!
        await edgeRt.confirmGrants({ sessionId: e1.sessionId, toggle: { scope: 'notification:send', enabled: false } })
        await expect(edgeRt.confirmGrants({
          sessionId: promoted.sessionId,
          expectedGrantRevision: promotedRevisionBeforeRevoke,
          grants: [
            { scope: 'storage:private', range: 'created_by_app' },
            { scope: 'record:read', range: 'created_by_app' },
            { scope: 'notification:send', range: 'all' },
          ],
        })).rejects.toThrow('权限已在其他窗口更新')
        await expect(edgeRt.confirmGrants({
          sessionId: promoted.sessionId,
          grants: [
            { scope: 'storage:private', range: 'created_by_app' },
            { scope: 'record:read', range: 'created_by_app' },
            { scope: 'notification:send', range: 'all' },
          ],
        })).rejects.toThrow('权限已在其他窗口更新')

        // (3b) Codex R2-F1 concurrency regression: if a revoke interleaves while openLocal is awaiting
        //      (between grant snapshot evaluation and registerSession), snapshotGrantRevision MUST match the
        //      pre-revoke snapshot so BOTH expectedGrantRevision and omitted-revision submissions are rejected!
        await edgeRt.confirmGrants({ sessionId: e1.sessionId, toggle: { scope: 'notification:send', enabled: true } })
        let releaseRevoke!: () => void
        const revokeGate = new Promise<void>((resolve) => { releaseRevoke = resolve })
        const origRegister = (edgeRt as unknown as { registerSession: (...args: unknown[]) => unknown }).registerSession.bind(edgeRt)
        let intercepted = false
        ;(edgeRt as unknown as { registerSession: (...args: unknown[]) => unknown }).registerSession = (...args: unknown[]) => {
          if (!intercepted) {
            intercepted = true
            releaseRevoke()
          }
          return origRegister(...args)
        }
        const concurrentRevoke = revokeGate.then(async () => {
          await edgeRt.confirmGrants({ sessionId: e1.sessionId, toggle: { scope: 'notification:send', enabled: false } })
        })
        const racedPromoted = await edgeRt.openLocal({ distDir: edgeDir, extensionId: VALID_EXT_ID, version: '1.0.1', webSha256: '8'.repeat(64) })
        await concurrentRevoke
        await expect(edgeRt.confirmGrants({
          sessionId: racedPromoted.sessionId,
          expectedGrantRevision: racedPromoted.grantRevision!,
          grants: [
            { scope: 'storage:private', range: 'created_by_app' },
            { scope: 'record:read', range: 'created_by_app' },
            { scope: 'notification:send', range: 'all' },
          ],
        })).rejects.toThrow('权限已在其他窗口更新')
        await expect(edgeRt.confirmGrants({
          sessionId: racedPromoted.sessionId,
          grants: [
            { scope: 'storage:private', range: 'created_by_app' },
            { scope: 'record:read', range: 'created_by_app' },
            { scope: 'notification:send', range: 'all' },
          ],
        })).rejects.toThrow('权限已在其他窗口更新')

        // Re-open 1.0.1 fresh: notification:send stays OFF; confirm cleanly
        const promotedFresh = await edgeRt.openLocal({ distDir: edgeDir, extensionId: VALID_EXT_ID, version: '1.0.1', webSha256: '8'.repeat(64) })
        expect(promotedFresh.grantedPermissions.some((g) => g.scope === 'notification:send')).toBe(false)
        await edgeRt.confirmGrants({
          sessionId: promotedFresh.sessionId,
          grants: [
            { scope: 'storage:private', range: 'created_by_app' },
            { scope: 'record:read', range: 'created_by_app' },
          ],
        })

        // (2) Shrink to 0 permissions when upsert fails -> fail-closed consent/retry screen MUST render even with permissions=[]!
        writeFileSync(path.join(edgeDir, 'manifest.json'), JSON.stringify({
          format: 'arkme-miniapp',
          format_version: 1,
          name: '升级边界测试',
          version: '1.0.2',
          min_bridge_version: '1.0.0',
          description: 'zero permissions',
          entry: 'index.html',
          icon: 'icon.png',
          storage: { schema_version: 1 },
          permissions: [],
          allowed_external_urls: [],
        }))
        failNextUpsert = true
        const zeroFailed = await edgeRt.openLocal({ distDir: edgeDir, extensionId: VALID_EXT_ID, version: '1.0.2', webSha256: '9'.repeat(64) })
        expect(zeroFailed.grantsConfirmed).toBe(false)
        expect(zeroFailed.isUpgradeReconsent).toBe(true)
        expect(zeroFailed.permissions).toEqual([])
        await act(async () => { root.render(<ArkmeMiniAppPlayerModal session={zeroFailed} onClose={vi.fn()} />) })
        expect(document.querySelector('[data-miniapp-consent="true"]')).not.toBeNull()
        expect(document.querySelector('[data-miniapp-consent-approve="true"]')).not.toBeNull()
      } finally {
        rmSync(edgeDir, { recursive: true, force: true })
        rmSync(edgeCacheDir, { recursive: true, force: true })
      }
    } finally {
      for (const rt of runtimes) await rt.close()
      rmSync(dir, { recursive: true, force: true })
      rmSync(cacheDir, { recursive: true, force: true })
    }
  })

  it('F3 regression: stale out-of-order rules.list responses never overwrite newer rule deletions or toggles', async () => {
    const ruleA = {
      installationId: 'inst_1',
      extensionId: VALID_EXT_ID,
      ruleKey: 'rule_a',
      enabled: true,
      title: '晨起喝水',
      body: '喝水 A',
      schedule: { kind: 'daily' as const, times: ['09:00'] },
      nextFireAtMillis: 1795820000000,
      fireCount: 1,
      createdAtMillis: 1795800000000,
      updatedAtMillis: 1795800000000,
    }
    const ruleB = {
      ...ruleA,
      ruleKey: 'rule_b',
      title: '下午喝水',
      body: '喝水 B',
      schedule: { kind: 'daily' as const, times: ['15:00'] },
    }
    let listCallCount = 0
    let resolveStaleList!: (value: unknown) => void
    let resolveLatestList!: (value: unknown) => void

    mocks.call.mockImplementation(async (operation: string) => {
      if (operation === 'miniapps.notifications.rules.list') {
        listCallCount += 1
        if (listCallCount === 1) {
          return { dailySentToday: 1, dailyQuota: 12, rules: [ruleA, ruleB] }
        }
        if (listCallCount === 2) {
          // Stale response after pausing rule_a (still contains rule_b), intentionally delayed
          return await new Promise((resolve) => { resolveStaleList = resolve })
        }
        // Newer response after deleting rule_b (only rule_a paused remains)
        return await new Promise((resolve) => { resolveLatestList = resolve })
      }
      if (operation === 'miniapps.notifications.rules.toggle') return { rule: { ...ruleA, enabled: false } }
      if (operation === 'miniapps.notifications.rules.delete') return { deleted: true }
      return {}
    })

    await act(async () => {
      root.render(
        <ArkmeMiniAppPlayerModal
          session={{
            sessionId: 'sess_f3',
            sourceKind: 'cloud',
            extensionId: VALID_EXT_ID,
            name: '喝水提醒 Pro',
            description: '喝水',
            version: '1.0.0',
            entry: 'index.html',
            previewUrl: 'http://127.0.0.1:49999/miniapp-preview/sess_f3/index.html',
            storageSchemaVersion: 1,
            grantsConfirmed: true,
            grantedPermissions: [{ scope: 'notification:send', range: 'all' }],
            permissions: [{ scope: 'notification:send', default_range: 'all', reason: '定时提醒', required: false }],
            createdAt: 1000,
          }}
          onClose={vi.fn()}
        />,
      )
    })

    await act(async () => { document.querySelector<HTMLButtonElement>('[data-miniapp-settings-toggle="true"]')!.click() })
    expect(document.querySelector('[data-miniapp-rule-key="rule_a"]')).not.toBeNull()
    expect(document.querySelector('[data-miniapp-rule-key="rule_b"]')).not.toBeNull()

    // Click pause on rule_a (starts listCallCount=2, stays pending)
    const pauseABtn = [...document.querySelector<HTMLElement>('[data-miniapp-rule-key="rule_a"]')!.querySelectorAll<HTMLButtonElement>('button')].find((b) => b.textContent?.includes('暂停'))!
    await act(async () => { pauseABtn.click() })

    // Concurrently click delete on rule_b (starts listCallCount=3, aborts listCallCount=2)
    const deleteBBtn = [...document.querySelector<HTMLElement>('[data-miniapp-rule-key="rule_b"]')!.querySelectorAll<HTMLButtonElement>('button')].find((b) => b.textContent?.includes('删除'))!
    await act(async () => { deleteBBtn.click() })

    // Latest response resolves FIRST (rule_b gone, rule_a paused)
    await act(async () => {
      resolveLatestList({ dailySentToday: 1, dailyQuota: 12, rules: [{ ...ruleA, enabled: false, nextFireAtMillis: 0 }] })
    })
    expect(document.querySelector('[data-miniapp-rule-key="rule_b"]')).toBeNull()
    expect(document.body.textContent).toContain('已暂停')

    // Now the stale earlier response arrives LATE with rule_b still present -> MUST be ignored!
    await act(async () => {
      resolveStaleList({ dailySentToday: 1, dailyQuota: 12, rules: [{ ...ruleA, enabled: false, nextFireAtMillis: 0 }, ruleB] })
    })
    expect(document.querySelector('[data-miniapp-rule-key="rule_b"]')).toBeNull()
  })
})
