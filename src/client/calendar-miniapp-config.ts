// PARITY_SPEC: docs/feature-parity/calendar-miniapp-v2.md (跨端对齐必读：官方公开「即我日历」小程序配置与环境路由)
/**
 * Official public 「即我日历」 MiniApp configuration (mirrors iOS `OfficialGlobalCalendarMiniAppConfig`).
 *
 * Dev / QA / tests can inject any valid `mp-<32hex>` ID at runtime via localStorage:
 *   `arkme.calendarMiniApp.overrideExtensionId.<prod|test>`
 */

// Published official 「即我日历」 MiniApp ID in TEST.
export const CALENDAR_MINIAPP_TEST_EXTENSION_ID = 'mp-ba0e4e9480f94770b3bd221414c207fb'

// Published official 「即我日历」 MiniApp ID in PROD (visibility=public, can_customize=true).
export const CALENDAR_MINIAPP_PROD_EXTENSION_ID = 'mp-725b9b53e9084440afa721fb5081139e'

export const CALENDAR_MINIAPP_EXTENSION_ID_RE = /^mp-[0-9a-f]{32}$/

export type CalendarMiniAppEnvironment = 'prod' | 'test'

export function calendarMiniAppEnvironment(accountKey: string): CalendarMiniAppEnvironment {
  return accountKey.trim().toLowerCase().startsWith('prod:') ? 'prod' : 'test'
}

export function calendarMiniAppOverrideStorageKey(env: CalendarMiniAppEnvironment): string {
  return `arkme.calendarMiniApp.overrideExtensionId.${env}`
}

export function resolveCalendarMiniAppExtensionId(
  accountKey: string,
  storage?: Pick<Storage, 'getItem'>,
): string | undefined {
  const env = calendarMiniAppEnvironment(accountKey)
  try {
    const store = storage ?? (typeof window === 'undefined' ? undefined : window.localStorage)
    const override = store?.getItem(calendarMiniAppOverrideStorageKey(env))?.trim() ?? ''
    if (CALENDAR_MINIAPP_EXTENSION_ID_RE.test(override)) {
      return override
    }
  } catch {
    // Restricted environments may block localStorage access.
  }
  const configured = (
    env === 'prod' ? CALENDAR_MINIAPP_PROD_EXTENSION_ID : CALENDAR_MINIAPP_TEST_EXTENSION_ID
  ).trim()
  return CALENDAR_MINIAPP_EXTENSION_ID_RE.test(configured) ? configured : undefined
}
