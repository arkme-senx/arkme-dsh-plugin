import { act, create, type ReactTestRenderer } from 'react-test-renderer'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  CALENDAR_MINIAPP_PROD_EXTENSION_ID,
  CALENDAR_MINIAPP_TEST_EXTENSION_ID,
  resolveCalendarMiniAppExtensionId,
} from '../../src/client/calendar-miniapp-config.js'
import { arkmeAuthStore } from '../../src/client/auth-store.js'
import { arkmeUi } from '../../src/client/ui-controller.js'
import { ArkmeMiniAppPlayerHost } from '../../src/client/ArkmeMiniAppPlayerHost.js'

const { openMock } = vi.hoisted(() => ({ openMock: vi.fn() }))

vi.mock('../../src/client/miniapp-window.js', () => ({
  miniAppWindowBridge: () => ({}),
  openMiniAppInWindowOrFallback: (...args: unknown[]) => openMock(...args),
}))

vi.mock('../../src/client/api.js', async (original) => ({
  ...(await original<object>()),
  callArkme: vi.fn().mockResolvedValue({}),
}))

describe('Calendar MiniApp desktop routing & config', () => {
  beforeEach(() => {
    openMock.mockReset()
    openMock.mockResolvedValue({ mode: 'window' })
    arkmeUi.hideCalendar()
    arkmeUi.dismissMiniAppLaunch()
  })

  afterEach(() => {
    arkmeUi.hideCalendar()
    arkmeUi.dismissMiniAppLaunch()
  })

  it('resolves prod, test, and localStorage override extension IDs cleanly', () => {
    expect(resolveCalendarMiniAppExtensionId('prod:11', { getItem: () => null })).toBe(CALENDAR_MINIAPP_PROD_EXTENSION_ID)
    expect(resolveCalendarMiniAppExtensionId('test:11', { getItem: () => null })).toBe(CALENDAR_MINIAPP_TEST_EXTENSION_ID)
    const customId = 'mp-11223344556677889900aabbccddeeff'
    expect(resolveCalendarMiniAppExtensionId('prod:11', { getItem: () => customId })).toBe(customId)
    expect(resolveCalendarMiniAppExtensionId('prod:11', { getItem: () => 'invalid-id' })).toBe(CALENDAR_MINIAPP_PROD_EXTENSION_ID)
  })

  it('routes showCalendar and openCalendarDate to single-instance 「即我日历」 MiniApp window', async () => {
    arkmeAuthStore.setAuth({ status: 'authenticated', environment: 'prod', userId: 11 })
    let tree!: ReactTestRenderer
    await act(async () => {
      tree = create(<ArkmeMiniAppPlayerHost />)
    })
    try {
      await act(async () => {
        arkmeUi.showCalendar()
      })
      expect(arkmeUi.getViewSnapshot().calendarOpen).toBeUndefined()
      expect(openMock).toHaveBeenCalledWith(expect.objectContaining({
        extensionId: CALENDAR_MINIAPP_PROD_EXTENSION_ID,
        singleInstance: true,
        launchSource: 'desktop_calendar',
        accountKey: 'prod:11',
      }))

      openMock.mockClear()
      await act(async () => {
        arkmeUi.openCalendarDate('2026-12-02')
      })
      expect(openMock).toHaveBeenCalledWith(expect.objectContaining({
        extensionId: CALENDAR_MINIAPP_PROD_EXTENSION_ID,
        singleInstance: true,
        launchSource: 'desktop_calendar',
        accountKey: 'prod:11',
        launchParams: { date: '2026-12-02' },
      }))
    } finally {
      await act(async () => { tree.unmount() })
    }
  })
})
