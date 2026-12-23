// PARITY_SPEC: docs/feature-parity/statistics-miniapp-platform.md (跨端对齐必读：即我统计小程序替代原生个人统计模块、首开免弹窗授权与宽屏单例窗口契约)
/**
 * Official "即我统计" MiniApp configuration (mirrors iOS `OfficialStatisticsMiniAppConfig`).
 *
 * Dev / QA / tests can inject any valid `mp-<32hex>` ID at runtime via localStorage:
 *   `arkme.statisticsMiniApp.overrideExtensionId.<prod|test>`
 */

// Published official "即我统计" MiniApp ID (team_id=2 "即我", visibility=public, audit_status=approved).
export const STATISTICS_MINIAPP_PROD_EXTENSION_ID = 'mp-9988b4abbde24a98abe4bf97c6403b73'
export const STATISTICS_MINIAPP_TEST_EXTENSION_ID = 'mp-9988b4abbde24a98abe4bf97c6403b73'

export const STATISTICS_MINIAPP_EXTENSION_ID_RE = /^mp-[0-9a-f]{32}$/

export type StatisticsMiniAppEnvironment = 'prod' | 'test'

export function statisticsMiniAppEnvironment(accountKey?: string): StatisticsMiniAppEnvironment {
  const normalized = (accountKey ?? '').trim().toLowerCase()
  if (normalized.startsWith('test:')) return 'test'
  return 'prod'
}

export function statisticsMiniAppOverrideStorageKey(env: StatisticsMiniAppEnvironment): string {
  return `arkme.statisticsMiniApp.overrideExtensionId.${env}`
}

export function resolveStatisticsMiniAppExtensionId(
  accountKey?: string,
  storage?: Pick<Storage, 'getItem'>,
): string {
  const env = statisticsMiniAppEnvironment(accountKey)
  try {
    const store = storage ?? (typeof window === 'undefined' ? undefined : window.localStorage)
    const override = store?.getItem(statisticsMiniAppOverrideStorageKey(env))?.trim().toLowerCase() ?? ''
    if (STATISTICS_MINIAPP_EXTENSION_ID_RE.test(override)) {
      return override
    }
    if (!accountKey) {
      const altOverride = store?.getItem(statisticsMiniAppOverrideStorageKey('test'))?.trim().toLowerCase() ?? ''
      if (STATISTICS_MINIAPP_EXTENSION_ID_RE.test(altOverride)) {
        return altOverride
      }
    }
  } catch {
    // Restricted environments may block localStorage access.
  }
  return env === 'prod' ? STATISTICS_MINIAPP_PROD_EXTENSION_ID : STATISTICS_MINIAPP_TEST_EXTENSION_ID
}

export function isOfficialStatisticsMiniAppId(
  extensionId: string | null | undefined,
  accountKey = 'prod:0',
  storage?: Pick<Storage, 'getItem'>,
): boolean {
  const normalized = (extensionId ?? '').trim().toLowerCase()
  if (!STATISTICS_MINIAPP_EXTENSION_ID_RE.test(normalized)) return false
  if (normalized === STATISTICS_MINIAPP_PROD_EXTENSION_ID || normalized === STATISTICS_MINIAPP_TEST_EXTENSION_ID) {
    return true
  }
  return normalized === resolveStatisticsMiniAppExtensionId(accountKey, storage)
}

const YEAR_MONTH_RE = /^(\d{4})-(0[1-9]|1[0-2])$/

export function buildStatisticsMiniAppLaunchParams(month?: string): Record<string, string> {
  const trimmed = (month ?? '').trim()
  const match = YEAR_MONTH_RE.exec(trimmed)
  if (!match) {
    return { scope: 'all' }
  }
  const year = match[1]!
  const monthNum = String(Number(match[2]!))
  return {
    scope: 'month',
    month: trimmed,
    year,
    month_num: monthNum,
  }
}
