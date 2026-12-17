import { describe, expect, it, vi } from 'vitest'
import { extractDesktopTaskFormLinks, parseDesktopTaskFormLink } from '../src/client/arko-task-link.js'
import { ArkmeDesktopMiniAppRuntime } from '../src/miniapps/desktop-runtime.js'
import { ArkoService } from '../src/services/arko-service.js'

describe('desktop task-form link parser', () => {
  it('recognizes official web /f/<code>, universal jump, and jotmo:// scheme links', () => {
    expect(parseDesktopTaskFormLink('https://app.jotmo.cc/f/TeamForm0001')).toEqual({
      code: 'TeamForm0001',
      rawUrl: 'https://app.jotmo.cc/f/TeamForm0001',
      source: 'web',
    })
    expect(parseDesktopTaskFormLink('https://jotmo-app.senguo.me/f/TestForm0002。')).toEqual({
      code: 'TestForm0002',
      rawUrl: 'https://jotmo-app.senguo.me/f/TestForm0002',
      source: 'web',
    })
    expect(parseDesktopTaskFormLink('jotmo://action?type=openTaskForm&code=Scheme0003')).toEqual({
      code: 'Scheme0003',
      rawUrl: 'jotmo://action?type=openTaskForm&code=Scheme0003',
      source: 'scheme',
    })
  })

  it('rejects arbitrary external sites, plain http, and malformed jotmo:// links', () => {
    expect(parseDesktopTaskFormLink('https://phishing.example.com/f/TeamForm0001')).toBeNull()
    expect(parseDesktopTaskFormLink('http://app.jotmo.cc/f/TeamForm0001')).toBeNull()
    expect(parseDesktopTaskFormLink('jotmo://evil/action?type=openTaskForm&code=Scheme0003')).toBeNull()
    expect(parseDesktopTaskFormLink('jotmo://action/extra?type=openTaskForm&code=Scheme0003')).toBeNull()
  })

  it('detects mixed text, CJK adjacent URLs, and ignores punctuation-only remainders', () => {
    const out = extractDesktopTaskFormLinks('请加载 https://jiwo.cc/f/CodeAlpha01 和 https://app.jotmo.cc/f/CodeBeta002 帮我填')
    expect(out.links.map(l => l.code)).toEqual(['CodeAlpha01', 'CodeBeta002'])
    expect(out.hasExtraText).toBe(true)

    const cjkGlued = extractDesktopTaskFormLinks('这个表单https://jiwo.cc/f/Abc123456帮我填一下')
    expect(cjkGlued.links.map(l => l.code)).toEqual(['Abc123456'])
    expect(cjkGlued.hasExtraText).toBe(true)
    expect(cjkGlued.remainingText).toContain('帮我填一下')

    const punctOnly = extractDesktopTaskFormLinks('https://app.jotmo.cc/f/CodeAlpha01。')
    expect(punctOnly.links.map(l => l.code)).toEqual(['CodeAlpha01'])
    expect(punctOnly.hasExtraText).toBe(false)
  })
})

describe('mp.ui.openTaskForm in-host Arko float capability', () => {
  it('returns mountTaskFormCode for 6..32 codes and falls back to external browser for legacy/short codes', async () => {
    const openExternalUrl = vi.fn(async () => undefined)
    const runtime = new ArkmeDesktopMiniAppRuntime({
      dataDir: '/tmp/dsh-task-mount-test',
      environment: 'prod',
      openExternalUrl,
    })
    ;(runtime as unknown as { sessions: Map<string, unknown> }).sessions.set('sess-1', {
      sessionId: 'sess-1',
      extensionId: 'mp-demo',
      name: 'Demo',
      version: '1.0.0',
      permissions: [],
      grantsConfirmed: true,
      grantedPermissions: [],
      taskFormOpenTimestamps: [],
    })

    const inHost = await runtime.handleBridgeCall({
      sessionId: 'sess-1',
      preferInHostTaskForm: true,
      envelope: {
        v: 1,
        id: 'req-1',
        method: 'mp.ui.openTaskForm',
        params: { code: 'TeamForm0001' },
      },
    })
    expect(inHost.mountTaskFormCode).toBe('TeamForm0001')
    expect(inHost.openUrl).toBe('https://app.jotmo.cc/f/TeamForm0001')
    expect(openExternalUrl).not.toHaveBeenCalled()

    // 4-char legacy code falls back to external URL cleanly instead of silent failure in float
    const shortFallback = await runtime.handleBridgeCall({
      sessionId: 'sess-1',
      preferInHostTaskForm: true,
      envelope: {
        v: 1,
        id: 'req-short',
        method: 'mp.ui.openTaskForm',
        params: { code: 'ab12' },
      },
    })
    expect(shortFallback.mountTaskFormCode).toBeUndefined()
    expect(openExternalUrl).toHaveBeenCalledWith('https://app.jotmo.cc/f/ab12')

    // Legacy caller without preferInHostTaskForm preserves external browser fallback
    openExternalUrl.mockClear()
    const legacy = await runtime.handleBridgeCall({
      sessionId: 'sess-1',
      envelope: {
        v: 1,
        id: 'req-2',
        method: 'mp.ui.openTaskForm',
        params: { code: 'TeamForm0001' },
      },
    })
    expect(legacy.mountTaskFormCode).toBeUndefined()
    expect(openExternalUrl).toHaveBeenCalledWith('https://app.jotmo.cc/f/TeamForm0001')
  })
})

describe('ArkoService.arkoTaskSession firewall & contract invariants', () => {
  it('never leaks companion_screen_context, client_capabilities, or main session_id and clamps waitMillis/limit', async () => {
    const postCalls: Array<{ path: string; body: Record<string, unknown> }> = []
    const sseCalls: Array<{ path: string; waitMs: number }> = []
    const fakeRuntime = {
      config: { fileStateDirectory: '/tmp/dsh-task-mount-test' },
      stateStore: { uniqueCode: () => 'u1' },
      requireSession: vi.fn(async () => ({ userId: 11, environment: 'test' })),
      authenticatedIntelligentPost: vi.fn(async (path: string, body: Record<string, unknown>) => {
        postCalls.push({ path, body })
        if (path === '/api/v1/tasks/sessions/message') {
          return { session_id: 9001, user_msg_id: 101, assistant_msg_id: 102, run_uid: 'run-task-1' }
        }
        return { ok: true }
      }),
      authenticatedIntelligentGet: vi.fn(async () => ({})),
    }
    const svc = new ArkoService(fakeRuntime as never, {} as never)
    ;(svc as unknown as { authenticatedIntelligentSseEvents: (...args: unknown[]) => Promise<unknown> }).authenticatedIntelligentSseEvents =
      vi.fn(async (path: string, _query: unknown, waitMs: number) => {
        sseCalls.push({ path, waitMs })
        return {
          events: ['{"type":"message.delta","text":"已收到需求"}', '{"type":"done","status":"completed"}'],
          timedOut: false,
        }
      })

    const msgRes = await svc.arkoTaskSession({
      action: 'message',
      instanceUid: 'inst_abc',
      text: '我们需要导出报表',
      waitMillis: 999_999,
      expectedUserId: 11,
    })
    expect(msgRes.text).toBe('已收到需求')
    expect(postCalls[0].path).toBe('/api/v1/tasks/sessions/message')
    expect(postCalls[0].body).not.toHaveProperty('companion_screen_context')
    expect(postCalls[0].body).not.toHaveProperty('client_capabilities')
    expect(postCalls[0].body).not.toHaveProperty('session_id')
    expect(sseCalls[0].waitMs).toBe(55_000)

    await svc.arkoTaskSession({ action: 'myList', limit: 999, expectedUserId: 11 })
    expect(postCalls[1].path).toBe('/api/v1/tasks/sessions/my-list')
    expect(postCalls[1].body.limit).toBe(50)

    await svc.arkoTaskSession({ action: 'meta', shareCode: 'TeamForm0001', expectedUserId: 11 })
    expect(postCalls[2].path).toBe('/api/public/v1/tasks/TeamForm0001/meta')
  })
})
