// @vitest-environment jsdom
import { act } from 'react'
import { createRoot } from 'react-dom/client'
;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => ({
  callArkme: vi.fn(),
}))

vi.mock('../../src/client/api.js', () => ({
  callArkme: mocks.callArkme,
}))

import { ArkmeMiniAppPlayerModal } from '../../src/client/ArkmeMiniAppPlayerModal.js'
import {
  buildInitialSelectedGrants,
  isConversationRangeGrantScope,
  isRoomRangeGrantScope,
} from '../../src/client/miniapp-player/miniapp-player-helpers.js'
import {
  buildLegacyGrantsSubmission,
  buildSingleCardGrantsSubmission,
} from '../../src/client/miniapp-player/miniapp-player-grant-actions.js'
import { ArkmeSelfCalendarChip, resetSelfCalendarChipCache } from '../../src/client/ArkmeSelfCalendarChip.js'
import {
  arkmeConversationCalendarMiniAppPref,
  OFFICIAL_CONVERSATION_CALENDAR_PROD_ID,
} from '../../src/client/conversation-calendar-miniapp-config.js'
import { arkmeCalendarInvalidations } from '../../src/client/calendar-invalidation-store.js'
import { arkmeUi } from '../../src/client/ui-controller.js'
import type { DesktopMiniAppSessionSummary } from '../../src/miniapps/desktop-runtime.js'
import { CalendarService } from '../../src/services/calendar-service.js'
import type { ArkmeSourceItem } from '../../src/types.js'

function makeConversationCalendarSession(
  overrides: Partial<DesktopMiniAppSessionSummary> = {},
): DesktopMiniAppSessionSummary {
  return {
    sessionId: 'sess_conv_cal_consent_1',
    sourceKind: 'cloud',
    extensionId: OFFICIAL_CONVERSATION_CALENDAR_PROD_ID,
    name: '对话日历',
    description: '双端多月热力日历',
    version: '2.0.2',
    entry: 'index.html',
    previewUrl: 'http://127.0.0.1:19999/miniapp-preview/sess_conv_cal_consent_1/index.html',
    display: { layout: 'responsive', ui_kit: 'arkme-v1', presentation: 'sheet', sheet_expandable: true },
    storageSchemaVersion: 1,
    grantsConfirmed: false,
    grantRevision: 0,
    grantedPermissions: [],
    permissions: [
      { scope: 'conversation:mount', required: true, default_range: 'conversation', reason: '在私聊与群聊中提供日历快捷入口' },
      { scope: 'chat:read', required: true, default_range: 'all', reason: '读取当前对话每日消息统计并支持按日期定位（不包含私密锁定对话）' },
      { scope: 'activity:write', required: false, default_range: 'all', reason: '记录个人在对话日历中的视图切换与按日定位操作' },
    ],
    createdAt: Date.now(),
    ...overrides,
  }
}

beforeEach(() => {
  mocks.callArkme.mockReset()
  resetSelfCalendarChipCache()
  arkmeConversationCalendarMiniAppPref.setUninstalled('prod:11', false)
})

afterEach(() => {
  document.body.innerHTML = ''
})

describe('Desktop MiniApp conversation:mount / room:* grant consent fix', () => {
  it('initializes and submits range="conversation" for conversation:* and range="room" for room:* in both legacy and single-card flows', () => {
    expect(isConversationRangeGrantScope('conversation:mount')).toBe(true)
    expect(isConversationRangeGrantScope('conversation:state')).toBe(true)
    expect(isConversationRangeGrantScope('chat:read')).toBe(false)
    expect(isRoomRangeGrantScope('room:session')).toBe(true)
    expect(isRoomRangeGrantScope('room:state')).toBe(true)

    const session = makeConversationCalendarSession({
      permissions: [
        { scope: 'conversation:mount', required: true, default_range: 'conversation', reason: '挂载入口' },
        { scope: 'conversation:state', required: false, default_range: 'conversation', reason: '协同状态' },
        { scope: 'room:session', required: true, default_range: 'room', reason: '联机房间' },
        { scope: 'room:state', required: false, default_range: 'room', reason: '房间状态' },
        { scope: 'chat:read', required: true, default_range: 'all', reason: '读取消息统计' },
        { scope: 'activity:write', required: false, default_range: 'all', reason: '活动足迹' },
      ],
      singleCardPickerScopes: ['conversation:mount', 'room:session', 'chat:read'],
      singleCardBaseGrants: [{ scope: 'activity:write', range: 'all' }],
    })

    const init = buildInitialSelectedGrants(session)
    expect(init['conversation:mount']?.range).toBe('conversation')
    expect(init['conversation:state']?.range).toBe('conversation')
    expect(init['room:session']?.range).toBe('room')
    expect(init['room:state']?.range).toBe('room')
    expect(init['chat:read']?.range).toBe('all')
    expect(init['activity:write']?.range).toBe('all')

    const legacy = buildLegacyGrantsSubmission(session, {
      ...init,
      'conversation:state': { enabled: true, range: 'created_by_app' },
      'room:state': { enabled: true, range: 'created_by_app' },
    })
    expect(legacy.ok).toBe(true)
    if (legacy.ok) {
      expect(legacy.grants).toEqual([
        { scope: 'conversation:mount', range: 'conversation' },
        { scope: 'conversation:state', range: 'conversation' },
        { scope: 'room:session', range: 'room' },
        { scope: 'room:state', range: 'room' },
        { scope: 'chat:read', range: 'all' },
        { scope: 'activity:write', range: 'all' },
      ])
    }

    const singleCard = buildSingleCardGrantsSubmission(session, init)
    expect(singleCard.ok).toBe(true)
    if (singleCard.ok) {
      expect(singleCard.grants).toEqual([
        { scope: 'activity:write', range: 'all' },
        { scope: 'conversation:mount', range: 'conversation' },
        { scope: 'room:session', range: 'room' },
        { scope: 'chat:read', range: 'all' },
      ])
    }
  })

  it('submits conversation:mount with range="conversation" when clicking 同意授权并启动 on 对话日历 v2.0.2', async () => {
    const session = makeConversationCalendarSession()
    mocks.callArkme.mockImplementation(async (op: string, params?: Record<string, unknown>) => {
      if (op === 'miniapps.desktop.grant') {
        return {
          ...session,
          grantsConfirmed: true,
          grantRevision: 1,
          grantedPermissions: params?.grants ?? [],
        }
      }
      return {}
    })

    const container = document.createElement('div')
    document.body.appendChild(container)
    const root = createRoot(container)
    await act(async () => {
      root.render(
        <ArkmeMiniAppPlayerModal
          session={session}
          accountKey="prod:11"
          presentation="sidebar"
          onClose={() => {}}
        />,
      )
    })

    const approveBtn = container.querySelector<HTMLButtonElement>('[data-miniapp-consent-approve="true"]')
    expect(approveBtn).not.toBeNull()
    await act(async () => {
      approveBtn!.click()
      await Promise.resolve()
    })

    expect(mocks.callArkme).toHaveBeenCalledWith(
      'miniapps.desktop.grant',
      expect.objectContaining({
        sessionId: session.sessionId,
        grants: [
          { scope: 'conversation:mount', range: 'conversation' },
          { scope: 'chat:read', range: 'all' },
          { scope: 'activity:write', range: 'all' },
        ],
      }),
    )

    await act(async () => { root.unmount() })
  })

  it('keeps conversation:mount fixed at range="conversation" in settings panel while toggling optional activity:write', async () => {
    const confirmedSession = makeConversationCalendarSession({
      grantsConfirmed: true,
      grantRevision: 1,
      grantedPermissions: [
        { scope: 'conversation:mount', range: 'conversation' },
        { scope: 'chat:read', range: 'all' },
        { scope: 'activity:write', range: 'all' },
      ],
    })
    mocks.callArkme.mockImplementation(async (op: string) => {
      if (op === 'miniapps.desktop.grant') {
        return {
          ...confirmedSession,
          grantRevision: 2,
          grantedPermissions: [
            { scope: 'conversation:mount', range: 'conversation' },
            { scope: 'chat:read', range: 'all' },
          ],
        }
      }
      return {}
    })

    const container = document.createElement('div')
    document.body.appendChild(container)
    const root = createRoot(container)
    try {
      await act(async () => {
        root.render(
          <ArkmeMiniAppPlayerModal
            session={confirmedSession}
            accountKey="prod:11"
            presentation="modal"
            onClose={() => {}}
          />,
        )
      })
      const settingsBtn = document.querySelector<HTMLButtonElement>('[data-miniapp-settings-toggle="true"]')
      expect(settingsBtn).not.toBeNull()
      await act(async () => { settingsBtn!.click() })

      const mountCheckbox = document.querySelector<HTMLInputElement>('[data-miniapp-settings-scope="conversation:mount"]')
      expect(mountCheckbox?.checked).toBe(true)
      expect(mountCheckbox?.disabled).toBe(true)

      const activityCheckbox = document.querySelector<HTMLInputElement>('[data-miniapp-settings-scope="activity:write"]')
      expect(activityCheckbox?.checked).toBe(true)
      await act(async () => {
        activityCheckbox!.click()
        await Promise.resolve()
      })
      expect(mocks.callArkme).toHaveBeenCalledWith(
        'miniapps.desktop.grant',
        expect.objectContaining({
          sessionId: confirmedSession.sessionId,
          toggle: { scope: 'activity:write', enabled: false },
        }),
      )
    } finally {
      await act(async () => { root.unmount() })
    }
  })
})

describe('ArkmeSelfCalendarChip', () => {
  const selfSource: ArkmeSourceItem = {
    kind: 'send_to_self',
    sourceRef: 'self-ref-1',
    sourceKey: 'self:1',
    displayName: '发给自己',
    activeAtMillis: 1000,
    unreadCount: 0,
  }

  it('shows 日期 while loading, updates to N个日期, preserves stale count without flashing during debounced revalidation, opens shared 对话日历 sidebar, and hides when uninstalled', async () => {
    vi.useFakeTimers()
    let callCount = 0
    mocks.callArkme.mockImplementation(async (op: string) => {
      if (op === 'calendar.self-statistics') {
        callCount += 1
        return {
          scope: 'send_to_self',
          startDate: '2021-12-28',
          endDate: '2026-12-28',
          timezone: 'Asia/Shanghai',
          refreshedAtMillis: Date.now(),
          days: Array.from({ length: callCount === 1 ? 12 : 13 }, (_, idx) => ({
            bucketDate: `2026-12-${String(idx + 1).padStart(2, '0')}`,
            count: 2,
            hasRecords: true,
            protectedCount: 0,
          })),
          totalDayCount: callCount === 1 ? 12 : 13,
        }
      }
      return {}
    })

    const onOpenSidebar = vi.fn()
    const parentClick = vi.fn()
    const container = document.createElement('div')
    document.body.appendChild(container)
    const root = createRoot(container)
    try {
      await act(async () => {
        root.render(
          <div onClick={parentClick}>
            <ArkmeSelfCalendarChip
              accountKey="prod:11"
              active
              source={selfSource}
              onOpenSidebar={onOpenSidebar}
            />
          </div>,
        )
        await Promise.resolve()
        await Promise.resolve()
      })

      const btn = container.querySelector<HTMLButtonElement>('[data-arkme-self-calendar-entry="true"]')
      expect(btn).not.toBeNull()
      expect(btn!.textContent).toBe('12个日期')
      expect(btn!.getAttribute('aria-label')).toBe('按日期查看发给自己')

      await act(async () => { btn!.click() })
      expect(parentClick).not.toHaveBeenCalled()
      expect(onOpenSidebar).toHaveBeenCalledWith({
        extensionId: OFFICIAL_CONVERSATION_CALENDAR_PROD_ID,
        name: '对话日历',
      })

      // Invalidation keeps showing "12个日期" (no flash back to "日期") and debounces burst events into one refresh.
      await act(async () => {
        arkmeCalendarInvalidations.publishAll()
        arkmeUi.recordChanged()
      })
      expect(container.querySelector<HTMLButtonElement>('[data-arkme-self-calendar-entry="true"]')?.textContent).toBe('12个日期')
      expect(callCount).toBe(1)

      await act(async () => {
        vi.advanceTimersByTime(360)
        await Promise.resolve()
        await Promise.resolve()
      })
      expect(callCount).toBe(2)
      expect(container.querySelector<HTMLButtonElement>('[data-arkme-self-calendar-entry="true"]')?.textContent).toBe('13个日期')

      await act(async () => {
        arkmeConversationCalendarMiniAppPref.setUninstalled('prod:11', true)
      })
      expect(container.querySelector('[data-arkme-self-calendar-entry="true"]')).toBeNull()

      await act(async () => {
        arkmeConversationCalendarMiniAppPref.setUninstalled('prod:11', false)
      })
      expect(container.querySelector('[data-arkme-self-calendar-entry="true"]')).not.toBeNull()
    } finally {
      await act(async () => { root.unmount() })
      vi.useRealTimers()
    }
  })
})

describe('CalendarService.selfStatistics & resolveQuickNoteMiniAppSource', () => {
  function makeCalendarService(options: {
    opened: { kind: string; ownerRef: string; displayName: string }
    topicPrivacyState?: number
    topicKind?: number
    dailyData?: Array<Record<string, unknown>>
  }) {
    let revision = 'rev-1'
    const calendarPost = vi.fn(async (path: string, body: Record<string, unknown>) => {
      if (path === '/api/v1/calendar/buckets/query') {
        return {
          timezone: body.timezone,
          belong_date_policy: { kind: 1 },
          daily_data: options.dailyData ?? [
            { bucket_date: '2026-12-20', count: 3, has_records: true, protected_count: 0 },
            { bucket_date: '2026-12-21', count: 0, has_records: false, protected_count: 0 },
            { bucket_date: '2026-12-26', count: 1, has_records: true, protected_count: 0 },
          ],
        }
      }
      throw new Error(`unexpected calendar post: ${path}`)
    })
    const topicMetaPost = vi.fn(async (_path: string, body: Record<string, unknown>) => ({
      topic_core: {
        topic_uid: String(body.topic_uid ?? options.opened.ownerRef),
        kind: options.topicKind ?? 1,
        privacy_state: options.topicPrivacyState ?? 1,
        show_in_home: true,
      },
    }))
    const runtime = {
      requireSession: vi.fn(async () => ({ userId: 11 })),
      authenticatedCalendarPost: calendarPost,
      authenticatedPost: topicMetaPost,
      calendarReadRevision: vi.fn(() => revision),
      config: { selfCalendarViewsEnabled: true },
    }
    const source = {
      openSourceRef: vi.fn(async () => options.opened),
    }
    const svc = new CalendarService(
      runtime as never,
      {} as never,
      {} as never,
      {} as never,
      source as never,
    )
    return {
      svc,
      calendarPost,
      topicMetaPost,
      bumpRevision: () => { revision = 'rev-2' },
    }
  }

  it('queries 5-year daily buckets for send_to_self, default_category, and ordinary topic, filters zero-count days, and honors cache invalidation', async () => {
    const selfHarness = makeCalendarService({
      opened: { kind: 'send_to_self', ownerRef: 'self', displayName: '发给自己' },
    })
    const first = await selfHarness.svc.selfStatistics({ sourceRef: 'ref-self', timezone: 'Asia/Shanghai' })
    expect(first.scope).toBe('send_to_self')
    expect(first.totalDayCount).toBe(2)
    expect(first.days.map((d) => [d.bucketDate, d.count])).toEqual([
      ['2026-12-20', 3],
      ['2026-12-26', 1],
    ])
    expect(selfHarness.calendarPost).toHaveBeenCalledTimes(1)
    expect(selfHarness.calendarPost).toHaveBeenCalledWith(
      '/api/v1/calendar/buckets/query',
      expect.objectContaining({
        bucket_scope_kind: 1,
        view_scope_kind: 1,
        include_descendants: false,
        timezone: 'Asia/Shanghai',
        belong_date_policy: { kind: 1 },
      }),
      expect.anything(),
      expect.anything(),
      expect.anything(),
    )

    // Cache hit under same revision.
    await selfHarness.svc.selfStatistics({ sourceRef: 'ref-self', timezone: 'Asia/Shanghai' })
    expect(selfHarness.calendarPost).toHaveBeenCalledTimes(1)

    // Revision bump triggers fresh read.
    selfHarness.bumpRevision()
    await selfHarness.svc.selfStatistics({ sourceRef: 'ref-self', timezone: 'Asia/Shanghai' })
    expect(selfHarness.calendarPost).toHaveBeenCalledTimes(2)

    const defaultHarness = makeCalendarService({
      opened: { kind: 'default_category', ownerRef: 'default', displayName: '默认分类' },
    })
    const defPage = await defaultHarness.svc.selfStatistics({ sourceRef: 'ref-default', timezone: 'Asia/Shanghai' })
    expect(defPage.scope).toBe('uncategorized')
    expect(defaultHarness.calendarPost).toHaveBeenCalledWith(
      '/api/v1/calendar/buckets/query',
      expect.objectContaining({ bucket_scope_kind: 1, view_scope_kind: 2, include_descendants: false }),
      expect.anything(),
      expect.anything(),
      expect.anything(),
    )

    const topicHarness = makeCalendarService({
      opened: { kind: 'topic', ownerRef: 'topic-uid-9', displayName: '工作周报' },
    })
    const topicPage = await topicHarness.svc.selfStatistics({ sourceRef: 'ref-topic', timezone: 'Asia/Shanghai' })
    expect(topicPage.scope).toBe('topic')
    expect(topicHarness.calendarPost).toHaveBeenCalledWith(
      '/api/v1/calendar/buckets/query',
      expect.objectContaining({
        bucket_scope_kind: 2,
        bucket_scope_uid: 'topic-uid-9',
        view_scope_kind: 3,
        include_descendants: true,
      }),
      expect.anything(),
      expect.anything(),
      expect.anything(),
    )
  })

  it('fails closed (403 topic-privacy-locked) for private topics in both selfStatistics and resolveQuickNoteMiniAppSource', async () => {
    const privateHarness = makeCalendarService({
      opened: { kind: 'topic', ownerRef: 'topic-priv-1', displayName: '隐私主题' },
      topicPrivacyState: 2,
    })
    await expect(
      privateHarness.svc.selfStatistics({ sourceRef: 'ref-priv', timezone: 'Asia/Shanghai' }),
    ).rejects.toThrow(/隐私锁主题/)
    await expect(
      privateHarness.svc.resolveQuickNoteMiniAppSource('ref-priv', { userId: 11 } as never),
    ).rejects.toThrow(/隐私锁主题/)
    expect(privateHarness.calendarPost).not.toHaveBeenCalled()
  })
})
