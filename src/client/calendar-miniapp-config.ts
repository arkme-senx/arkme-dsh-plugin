// PARITY_SPEC: docs/feature-parity/calendar-miniapp-v2.md (跨端对齐必读：官方公开「即我日历」小程序配置与环境路由)
/**
 * Official public 「即我日历」 MiniApp configuration (mirrors iOS `OfficialGlobalCalendarMiniAppConfig`).
 *
 * Dev / QA / tests can inject any valid `mp-<32hex>` ID at runtime via localStorage:
 *   `arkme.calendarMiniApp.overrideExtensionId.<prod|test>`
 */

import {
  BUILTIN_MINIAPP_EXTENSION_ID_RE,
  resolveBuiltinMiniAppEnvironment,
  resolveBuiltinMiniAppExtensionId,
  type BuiltinMiniAppEnvironment,
} from './builtin-miniapp-config-helper.js'

// Published official 「即我日历」 MiniApp ID in TEST.
export const CALENDAR_MINIAPP_TEST_EXTENSION_ID = 'mp-ba0e4e9480f94770b3bd221414c207fb'

// Published official 「即我日历」 MiniApp ID in PROD (visibility=public, can_customize=true).
export const CALENDAR_MINIAPP_PROD_EXTENSION_ID = 'mp-725b9b53e9084440afa721fb5081139e'

export const CALENDAR_MINIAPP_EXTENSION_ID_RE = BUILTIN_MINIAPP_EXTENSION_ID_RE

export type CalendarMiniAppEnvironment = BuiltinMiniAppEnvironment

export function calendarMiniAppEnvironment(accountKey: string): CalendarMiniAppEnvironment {
  return resolveBuiltinMiniAppEnvironment(accountKey, 'test')
}

export function calendarMiniAppOverrideStorageKey(env: CalendarMiniAppEnvironment): string {
  return `arkme.calendarMiniApp.overrideExtensionId.${env}`
}

export function resolveCalendarMiniAppExtensionId(
  accountKey: string,
  storage?: Pick<Storage, 'getItem'>,
): string | undefined {
  return resolveBuiltinMiniAppExtensionId({
    accountKey,
    storage,
    defaultEnv: 'test',
    overrideStorageKey: calendarMiniAppOverrideStorageKey,
    prodExtensionId: CALENDAR_MINIAPP_PROD_EXTENSION_ID,
    testExtensionId: CALENDAR_MINIAPP_TEST_EXTENSION_ID,
    pattern: CALENDAR_MINIAPP_EXTENSION_ID_RE,
  })
}
