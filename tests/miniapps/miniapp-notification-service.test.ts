import { describe, expect, it, vi } from 'vitest'
import { MiniAppNotificationService } from '../../src/services/miniapp-notification-service.js'
import type { ServiceRuntime } from '../../src/services/service.js'

const VALID_EXT_ID = 'mp-11223344556677889900aabbccddeeff'

function makeRuntime(overrides: Partial<Record<string, unknown>> = {}) {
  const session = { userId: 42, accessToken: 'tok-1', refreshToken: 'ref-1' }
  const authenticatedIntelligentPost = vi.fn(async () => ({}))
  const invalidateKey = vi.fn()
  const runCompositeOwnerRead = vi.fn(async (_key: string, _params: unknown, fn: (signal?: AbortSignal) => Promise<unknown>) => await fn(undefined))
  const runtime = {
    config: { environment: 'test' },
    requireSession: vi.fn(async () => session),
    accountScopedSession: vi.fn(async () => session),
    authenticatedIntelligentPost,
    invalidateKey,
    requestScope: (userId: number) => `test:${userId}`,
    runCompositeOwnerRead,
    ...overrides,
  } as unknown as ServiceRuntime
  return { runtime, authenticatedIntelligentPost, invalidateKey, runCompositeOwnerRead, session }
}

describe('MiniAppNotificationService (single Host owner)', () => {
  it('lists and normalizes MiniApp notifications via intelligent upstream without leaking user_id', async () => {
    const { runtime, authenticatedIntelligentPost } = makeRuntime()
    authenticatedIntelligentPost.mockResolvedValueOnce({
      items: [{
        notification_uid: 'mpn_1',
        user_id: 42,
        extension_id: VALID_EXT_ID,
        installation_id: 'inst_1',
        app_name: '喝水提醒 Pro',
        source_kind: 'schedule',
        rule_key: 'water',
        title: '该喝水了',
        body: '补一杯温水',
        route: '/checkin',
        created_at: 1795800000000,
        read_at: 0,
        unread: true,
      }],
      next_cursor: 'cursor_2',
      unread_count: 3,
    })

    const svc = new MiniAppNotificationService(runtime)
    const page = await svc.list({ extensionId: VALID_EXT_ID, limit: 20 })
    expect(authenticatedIntelligentPost).toHaveBeenCalledWith(
      '/api/v1/miniapps/notifications/list',
      { extension_id: VALID_EXT_ID, limit: 20 },
      expect.objectContaining({ userId: 42 }),
      undefined,
      { lane: 'interactive-read' },
    )
    expect(page).toEqual({
      items: [{
        notificationUid: 'mpn_1',
        extensionId: VALID_EXT_ID,
        installationId: 'inst_1',
        appName: '喝水提醒 Pro',
        sourceKind: 'schedule',
        ruleKey: 'water',
        title: '该喝水了',
        body: '补一杯温水',
        route: '/checkin',
        createdAtMillis: 1795800000000,
        readAtMillis: 0,
        unread: true,
      }],
      nextCursor: 'cursor_2',
      unreadCount: 3,
    })
    expect('user_id' in (page.items[0] as unknown as Record<string, unknown>)).toBe(false)
  })

  it('rejects accountKey mismatch and invalidates owner-read cache on markRead', async () => {
    const { runtime, authenticatedIntelligentPost, invalidateKey } = makeRuntime()
    const svc = new MiniAppNotificationService(runtime)

    await expect(svc.markRead({ accountKey: 'test:999', all: true })).rejects.toMatchObject({
      code: 'miniapp-notification-account-changed',
      httpStatus: 409,
    })
    expect(authenticatedIntelligentPost).not.toHaveBeenCalled()

    authenticatedIntelligentPost.mockResolvedValueOnce({ marked: 2, unread_count: 0 })
    const res = await svc.markRead({ accountKey: 'test:42', notificationUids: ['mpn_1', 'mpn_2'] })
    expect(res).toEqual({ marked: 2, unreadCount: 0 })
    expect(invalidateKey).toHaveBeenCalledWith('test:42', 'owner-read:miniapp-notifications:')
  })

  it('lists, toggles, and deletes cloud reminder rules with strict validation', async () => {
    const { runtime, authenticatedIntelligentPost } = makeRuntime()
    const svc = new MiniAppNotificationService(runtime)

    await expect(svc.listRules({ extensionId: 'not-a-valid-id' })).rejects.toMatchObject({
      code: 'miniapp-notification-invalid',
    })

    authenticatedIntelligentPost.mockResolvedValueOnce({
      daily_sent_today: 2,
      daily_quota: 12,
      rules: [{
        installation_id: 'inst_1',
        extension_id: VALID_EXT_ID,
        rule_key: 'drink_water',
        enabled: true,
        title: '喝水提醒',
        body: '记得喝水',
        schedule: { kind: 'interval', every_minutes: 120, window_start: '09:00', window_end: '21:00', timezone: 'Asia/Shanghai' },
        next_fire_at: 1795810000000,
        fire_count: 2,
        created_at: 1795800000000,
        updated_at: 1795805000000,
      }],
    })
    const rules = await svc.listRules({ extensionId: VALID_EXT_ID })
    expect(rules.dailySentToday).toBe(2)
    expect(rules.dailyQuota).toBe(12)
    expect(rules.rules[0]).toMatchObject({
      installationId: 'inst_1',
      ruleKey: 'drink_water',
      enabled: true,
      schedule: { kind: 'interval', everyMinutes: 120, windowStart: '09:00', windowEnd: '21:00', timezone: 'Asia/Shanghai' },
    })

    authenticatedIntelligentPost.mockResolvedValueOnce({
      rule: {
        installation_id: 'inst_1',
        extension_id: VALID_EXT_ID,
        rule_key: 'drink_water',
        enabled: false,
        title: '喝水提醒',
        body: '',
        schedule: { kind: 'interval', every_minutes: 120 },
        next_fire_at: 0,
        fire_count: 2,
        created_at: 1795800000000,
        updated_at: 1795806000000,
      },
    })
    const toggled = await svc.toggleRule({
      accountKey: 'test:42',
      extensionId: VALID_EXT_ID,
      installationId: 'inst_1',
      ruleKey: 'drink_water',
      enabled: false,
    })
    expect(toggled.rule.enabled).toBe(false)

    authenticatedIntelligentPost.mockResolvedValueOnce({ deleted: true })
    const deleted = await svc.deleteRule({
      accountKey: 'test:42',
      extensionId: VALID_EXT_ID,
      ruleKey: 'drink_water',
    })
    expect(deleted).toEqual({ deleted: true })
  })
})
