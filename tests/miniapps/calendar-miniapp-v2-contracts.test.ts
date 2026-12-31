import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { ArkmeDesktopMiniAppRuntime, type DesktopMiniAppSessionSummary } from '../../src/miniapps/desktop-runtime.js'
import { MINIAPP_PLACEHOLDER_ICON_PNG_BASE64 } from '../../src/miniapps/template.js'
import { extractMiniAppScopesFromCode, validateMiniAppManifest, verifyMiniAppDirectory } from '../../src/miniapps/validator.js'
import { buildInitialSelectedGrants } from '../../src/client/ArkmeMiniAppPlayerModal.js'
import { buildMiniAppWindowKey } from '../../src/client/miniapp-window.js'

const tempDirs: string[] = []
const activeRuntimes: ArkmeDesktopMiniAppRuntime[] = []

function makeTempDir(prefix: string): string {
  const dir = mkdtempSync(path.join(os.tmpdir(), prefix))
  tempDirs.push(dir)
  return dir
}

function writeCalendarMiniApp(dir: string): void {
  mkdirSync(dir, { recursive: true })
  writeFileSync(path.join(dir, 'manifest.json'), JSON.stringify({
    format: 'arkme-miniapp',
    format_version: 1,
    name: '即我日历',
    version: '2.0.0',
    min_bridge_version: '2.5.0',
    description: '即我日历 v2.0 响应式全源日历小程序',
    entry: 'index.html',
    icon: 'icon.png',
    display: { layout: 'responsive' },
    permissions: [
      { scope: 'record:read', required: true, default_range: 'all', reason: '读取日历热力图、当日快记与位置足迹' },
      { scope: 'day_review:read', required: true, default_range: 'all', reason: '读取全数据日回顾时间轴与月度状态' },
      { scope: 'day_review:write', required: false, default_range: 'all', reason: '生成或恢复全数据日回顾' },
      { scope: 'chat:read', required: false, default_range: 'direct_only', reason: '读取当日会话活动' },
    ],
    allowed_external_urls: [],
  }))
  writeFileSync(path.join(dir, 'index.html'), '<!doctype html><html><head><meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover"><title>Calendar</title></head><body><script type="module" src="./app.js"></script></body></html>')
  writeFileSync(path.join(dir, 'app.js'), [
    'async function boot() {',
    '  await window.mp.data.calendar.heat({ start_date: "2026-12-01", end_date: "2026-12-31", timezone: "Asia/Shanghai" });',
    '  await window.mp.data.calendar.firstRecord({});',
    '  await window.mp.data.calendar.dayRecords({ bucket_date: "2026-12-23", timezone: "Asia/Shanghai" });',
    '  await window.mp.data.location.query({ start_date: "2026-12-23", end_date: "2026-12-23", timezone: "Asia/Shanghai" });',
    '  await window.mp.data.dayReview.capabilities({});',
    '  await window.mp.data.dayReview.monthStatus({ year: 2026, month: 12, timezone: "Asia/Shanghai" });',
    '  await window.mp.data.dayReview.state({ date: "2026-12-23", timezone: "Asia/Shanghai" });',
    '  await window.mp.data.dayReview.result({ date: "2026-12-23", timezone: "Asia/Shanghai" });',
    '  await window.mp.data.dayReview.models({});',
    '  await window.mp.data.dayReview.prompts({});',
    '  await window.mp.data.dayReview.source({ date: "2026-12-23", source_kind: "record", timezone: "Asia/Shanghai" });',
    '  await window.mp.data.dayReview.evidence({ date: "2026-12-23", evidence_id: "ev_1", timezone: "Asia/Shanghai" });',
    '  await window.mp.data.dayReview.create({ date: "2026-12-23", timezone: "Asia/Shanghai", request_id: "req_1", source_kinds: ["record"], outputs: ["summary", "timeline"] });',
    '  await window.mp.data.dayReview.resume({ job_id: "job_1", request_id: "req_2" });',
    '  await window.mp.data.chat.listConversations({});',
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

describe('Calendar MiniApp v2.0 (14 primitives, chat:read range safety, single-instance window reuse)', () => {
  it('validates all 14 calendar/day-review/location primitives and enforces all-only day_review scopes', () => {
    const dir = makeTempDir('arkme-mp-cal-v2-valid-')
    writeCalendarMiniApp(dir)
    const report = verifyMiniAppDirectory(dir)
    expect(report.ok).toBe(true)
    expect(report.stats.detectedScopes).toEqual(['chat:read', 'day_review:read', 'day_review:write', 'record:read'])

    expect(extractMiniAppScopesFromCode('mp.call("mp.data.calendar.heat", {})')).toEqual(['record:read'])
    expect(extractMiniAppScopesFromCode('mp.call("mp.data.location.query", {})')).toEqual(['record:read'])
    expect(extractMiniAppScopesFromCode('mp.call("mp.data.dayReview.state", {})')).toEqual(['day_review:read'])
    expect(extractMiniAppScopesFromCode('mp.call("mp.data.dayReview.create", {})')).toEqual(['day_review:write'])

    const badRange = validateMiniAppManifest({
      format: 'arkme-miniapp',
      format_version: 1,
      name: '日历权限范围校验',
      version: '1.0.0',
      min_bridge_version: '2.5.0',
      description: '测试 day_review 非 all 拒绝',
      entry: 'index.html',
      icon: 'icon.png',
      permissions: [{ scope: 'day_review:read', required: true, default_range: 'created_by_app', reason: '读取日回顾' }],
      allowed_external_urls: [],
    })
    expect(badRange.errors.some((e) => e.code === 'manifest_permission_range')).toBe(true)
  })

  it('preserves restricted chat:read grant ranges without widening to all on re-confirmation', () => {
    const baseSession = (chatGrant?: DesktopMiniAppSessionSummary['grantedPermissions'][number]): DesktopMiniAppSessionSummary => ({
      sessionId: 'sess_chat_range',
      sourceKind: 'cloud',
      extensionId: 'mp-725b9b53e9084440afa721fb5081139e',
      name: '即我日历',
      version: '2.0.0',
      previewUrl: 'http://127.0.0.1:1/index.html',
      grantsConfirmed: true,
      permissions: [
        { scope: 'day_review:read', required: true, default_range: 'all', reason: '读取日回顾' },
        { scope: 'chat:read', required: false, default_range: 'selected_chats', reason: '读取会话' },
      ],
      grantedPermissions: [
        { scope: 'day_review:read', range: 'all' },
        ...(chatGrant ? [chatGrant] : []),
      ],
    })

    expect(buildInitialSelectedGrants(baseSession({ scope: 'chat:read', range: 'direct_only' }))['chat:read']).toEqual({
      enabled: true,
      range: 'direct_only',
    })
    expect(buildInitialSelectedGrants(baseSession({ scope: 'chat:read', range: 'group_only' }))['chat:read']).toEqual({
      enabled: true,
      range: 'group_only',
    })
    expect(
      buildInitialSelectedGrants(baseSession({
        scope: 'chat:read',
        range: 'selected_chats',
        allowed_chat_session_uids: ['chat_1', 'chat_2'],
      }))['chat:read'],
    ).toEqual({
      enabled: true,
      range: 'selected_chats',
      allowedChatSessionUids: ['chat_1', 'chat_2'],
    })
    expect(buildInitialSelectedGrants(baseSession(undefined))['chat:read']).toEqual({
      enabled: false,
      range: 'direct_only',
    })
  })

  it('reuses identical window key for singleInstance calendar launches across different dates', () => {
    const extId = 'mp-725b9b53e9084440afa721fb5081139e'
    const keyA = buildMiniAppWindowKey('prod:11', {
      sourceKind: 'cloud',
      extensionId: extId,
      singleInstance: true,
      launchParams: { date: '2026-12-01' },
    })
    const keyB = buildMiniAppWindowKey('prod:11', {
      sourceKind: 'cloud',
      extensionId: extId,
      singleInstance: true,
      launchParams: { date: '2026-12-23', tab: 'review' },
    })
    const keyNoParams = buildMiniAppWindowKey('prod:11', {
      sourceKind: 'cloud',
      extensionId: extId,
      singleInstance: true,
    })
    expect(keyA).toBe(keyB)
    expect(keyA).toBe(keyNoParams)
  })

  it('forwards all 14 calendar/day-review/location primitives in ArkmeDesktopMiniAppRuntime and enforces grants', async () => {
    const distDir = makeTempDir('arkme-mp-cal-v2-rt-')
    writeCalendarMiniApp(distDir)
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
      extensionId: 'mp-725b9b53e9084440afa721fb5081139e',
    })

    // Denied before grants confirmed
    const denied = await runtime.handleBridgeCall({
      sessionId: session.sessionId,
      envelope: {
        v: 1, type: 'request', id: 'cal_deny_1', source: 'web', target: 'host',
        method: 'mp.data.dayReview.state', params: { date: '2026-12-23', timezone: 'Asia/Shanghai' },
      },
    })
    expect(denied.reply?.result?.ok).toBe(false)
    expect(denied.reply?.result?.error?.code).toBe('permission_denied')

    // Confirm grants including restricted chat:read=direct_only
    await runtime.confirmGrants({
      sessionId: session.sessionId,
      grants: [
        { scope: 'record:read', range: 'all' },
        { scope: 'day_review:read', range: 'all' },
        { scope: 'day_review:write', range: 'all' },
        { scope: 'chat:read', range: 'direct_only' },
      ],
    })

    const cases: Array<[string, Record<string, unknown>, string]> = [
      ['mp.data.calendar.heat', { start_date: '2026-12-01', end_date: '2026-12-31', timezone: 'Asia/Shanghai' }, 'queryRecordCalendarHeat'],
      ['mp.data.calendar.firstRecord', {}, 'queryRecordCalendarFirstRecord'],
      ['mp.data.calendar.dayRecords', { bucket_date: '2026-12-23', timezone: 'Asia/Shanghai' }, 'queryRecordCalendarDayRecords'],
      ['mp.data.location.query', { start_date: '2026-12-23', end_date: '2026-12-23', timezone: 'Asia/Shanghai' }, 'queryRecordLocations'],
      ['mp.data.dayReview.capabilities', {}, 'getDayReviewCapabilities'],
      ['mp.data.dayReview.monthStatus', { year: 2026, month: 12, timezone: 'Asia/Shanghai' }, 'getDayReviewMonthStatus'],
      ['mp.data.dayReview.state', { date: '2026-12-23', timezone: 'Asia/Shanghai' }, 'getDayReviewState'],
      ['mp.data.dayReview.result', { date: '2026-12-23', timezone: 'Asia/Shanghai' }, 'getDayReviewResult'],
      ['mp.data.dayReview.models', {}, 'getDayReviewModels'],
      ['mp.data.dayReview.prompts', {}, 'getDayReviewPrompts'],
      ['mp.data.dayReview.source', { date: '2026-12-23', source_kind: 'record', timezone: 'Asia/Shanghai' }, 'getDayReviewSource'],
      ['mp.data.dayReview.evidence', { date: '2026-12-23', evidence_id: 'ev_1', timezone: 'Asia/Shanghai' }, 'getDayReviewEvidence'],
      ['mp.data.dayReview.create', { date: '2026-12-23', timezone: 'Asia/Shanghai', request_id: 'req_1', source_kinds: ['record'], outputs: ['summary', 'timeline'] }, 'createDayReview'],
      ['mp.data.dayReview.resume', { job_id: 'job_1', request_id: 'req_2' }, 'resumeDayReview'],
    ]

    for (const [idx, [method, params, expectedOp]] of cases.entries()) {
      const res = await runtime.handleBridgeCall({
        sessionId: session.sessionId,
        envelope: { v: 1, type: 'request', id: `cal_ok_${idx}`, source: 'web', target: 'host', method, params },
      })
      expect(res.reply?.result?.ok, `expected ${method} to succeed, got ${JSON.stringify(res.reply)}`).toBe(true)
      expect((res.reply?.result?.data as { operation_id?: string } | undefined)?.operation_id).toBe(expectedOp)
    }
    expect(runtimeInvoke).toHaveBeenCalledTimes(cases.length)
  })

  it('enforces per-method record:read range matrix for calendar & location primitives (R2 F3)', async () => {
    const distDir = makeTempDir('arkme-mp-cal-v2-range-')
    writeCalendarMiniApp(distDir)
    const runtimeInvoke = vi.fn(async (req: { operation_id: string }) => ({
      ok: true as const,
      result: { operation_id: req.operation_id },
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
      extensionId: 'mp-725b9b53e9084440afa721fb5081139e',
    })

    // 1. created_by_app must be rejected for ALL 4 calendar/location primitives
    await runtime.confirmGrants({
      sessionId: session.sessionId,
      grants: [
        { scope: 'record:read', range: 'created_by_app' },
        { scope: 'day_review:read', range: 'all' },
      ],
    })
    for (const method of ['mp.data.calendar.heat', 'mp.data.calendar.firstRecord', 'mp.data.calendar.dayRecords', 'mp.data.location.query']) {
      const res = await runtime.handleBridgeCall({
        sessionId: session.sessionId,
        envelope: { v: 1, type: 'request', id: `cba_${method}`, source: 'web', target: 'host', method, params: {} },
      })
      expect(res.reply?.result?.ok).toBe(false)
      expect(res.reply?.result?.error?.code).toBe('permission_denied')
    }
    expect(runtimeInvoke).not.toHaveBeenCalled()

    // 2. topics range rejects heat & firstRecord, allows dayRecords & location.query
    await runtime.confirmGrants({
      sessionId: session.sessionId,
      grants: [
        { scope: 'record:read', range: 'topics', allowed_topic_uids: ['topic_1'] },
        { scope: 'day_review:read', range: 'all' },
      ],
    })
    for (const method of ['mp.data.calendar.heat', 'mp.data.calendar.firstRecord']) {
      const res = await runtime.handleBridgeCall({
        sessionId: session.sessionId,
        envelope: { v: 1, type: 'request', id: `topics_deny_${method}`, source: 'web', target: 'host', method, params: {} },
      })
      expect(res.reply?.result?.ok).toBe(false)
      expect(res.reply?.result?.error?.code).toBe('permission_denied')
    }
    expect(runtimeInvoke).not.toHaveBeenCalled()

    for (const method of ['mp.data.calendar.dayRecords', 'mp.data.location.query']) {
      const res = await runtime.handleBridgeCall({
        sessionId: session.sessionId,
        envelope: { v: 1, type: 'request', id: `topics_ok_${method}`, source: 'web', target: 'host', method, params: {} },
      })
      expect(res.reply?.result?.ok).toBe(true)
    }
    expect(runtimeInvoke).toHaveBeenCalledTimes(2)
  })

  it('persists and restores restricted chat:read selected_chats + allowed_chat_session_uids across runtime restart (R2 F4)', async () => {
    const distDir = makeTempDir('arkme-mp-cal-v2-chatpersist-')
    const cacheDir = makeTempDir('arkme-mp-cal-v2-cache-')
    writeCalendarMiniApp(distDir)

    const rt1 = new ArkmeDesktopMiniAppRuntime({
      cacheDirectory: cacheDir,
      extensionPost: vi.fn(async (endpoint: string) => {
        if (endpoint === '/api/v1/miniapps/grants/get') throw Object.assign(new Error('not found'), { upstreamStatus: 404 })
        return {} as never
      }),
      runtimeInvoke: vi.fn(async () => ({ ok: true as const, result: {} })),
      currentUserId: async () => 11,
    })
    activeRuntimes.push(rt1)
    const s1 = await rt1.openLocal({ distDir, extensionId: 'mp-725b9b53e9084440afa721fb5081139e' })
    const updated1 = await rt1.confirmGrants({
      sessionId: s1.sessionId,
      grants: [
        { scope: 'record:read', range: 'all' },
        { scope: 'day_review:read', range: 'all' },
        { scope: 'chat:read', range: 'selected_chats', allowed_chat_session_uids: ['chat_a', 'chat_b'] },
      ],
    })
    expect(updated1.grantedPermissions.find((g) => g.scope === 'chat:read')).toEqual({
      scope: 'chat:read',
      range: 'selected_chats',
      allowed_chat_session_uids: ['chat_a', 'chat_b'],
    })

    // Reject empty selected_chats
    await expect(rt1.confirmGrants({
      sessionId: s1.sessionId,
      grants: [
        { scope: 'record:read', range: 'all' },
        { scope: 'day_review:read', range: 'all' },
        { scope: 'chat:read', range: 'selected_chats', allowed_chat_session_uids: [] },
      ],
    })).rejects.toThrow('selected_chats')
    await rt1.close()

    // Restart runtime from the same cacheDirectory and verify exact restoration
    const rt2 = new ArkmeDesktopMiniAppRuntime({
      cacheDirectory: cacheDir,
      extensionPost: vi.fn(async (endpoint: string) => {
        if (endpoint === '/api/v1/miniapps/grants/get') throw Object.assign(new Error('not found'), { upstreamStatus: 404 })
        return {} as never
      }),
      runtimeInvoke: vi.fn(async () => ({ ok: true as const, result: {} })),
      currentUserId: async () => 11,
    })
    activeRuntimes.push(rt2)
    const s2 = await rt2.openLocal({ distDir, extensionId: 'mp-725b9b53e9084440afa721fb5081139e' })
    expect(s2.grantsConfirmed).toBe(true)
    expect(s2.grantedPermissions.find((g) => g.scope === 'chat:read')).toEqual({
      scope: 'chat:read',
      range: 'selected_chats',
      allowed_chat_session_uids: ['chat_a', 'chat_b'],
    })
  })
})
