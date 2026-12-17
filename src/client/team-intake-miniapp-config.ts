/**
 * Official Team Intake Hub («团队需求中枢») MiniApp configuration.
 *
 * Extension IDs remain empty until the official MiniApp is published to TEST / PROD,
 * causing the Team Detail entry to hide gracefully when unconfigured.
 * Dev / QA / tests can inject any valid `mp-<32hex>` ID at runtime via localStorage:
 *   `arkme.teamIntakeMiniApp.overrideExtensionId.<prod|test>`
 * or via environment variables:
 *   `ARKME_TEAM_INTAKE_MINIAPP_PROD_EXTENSION_ID` / `ARKME_TEAM_INTAKE_MINIAPP_TEST_EXTENSION_ID`
 */

export const TEAM_INTAKE_MINIAPP_TEST_EXTENSION_ID = 'mp-8b46f065b50e4e14a32ebd795339e3b9'

export const TEAM_INTAKE_MINIAPP_PROD_EXTENSION_ID = 'mp-fb9007be85ac40ef86feecd18100ba76'

export const TEAM_INTAKE_MINIAPP_EXTENSION_ID_RE = /^mp-[0-9a-f]{32}$/

export type TeamIntakeMiniAppEnvironment = 'prod' | 'test'

export function teamIntakeMiniAppEnvironment(accountKey: string): TeamIntakeMiniAppEnvironment {
  return accountKey.trim().toLowerCase().startsWith('prod:') ? 'prod' : 'test'
}

export function teamIntakeMiniAppOverrideStorageKey(env: TeamIntakeMiniAppEnvironment): string {
  return `arkme.teamIntakeMiniApp.overrideExtensionId.${env}`
}

function readEnvExtensionId(env: TeamIntakeMiniAppEnvironment): string {
  try {
    const proc = (globalThis as { process?: { env?: Record<string, string | undefined> } }).process
    const raw = env === 'prod'
      ? proc?.env?.ARKME_TEAM_INTAKE_MINIAPP_PROD_EXTENSION_ID
      : proc?.env?.ARKME_TEAM_INTAKE_MINIAPP_TEST_EXTENSION_ID
    return typeof raw === 'string' ? raw.trim() : ''
  } catch {
    return ''
  }
}

export function resolveTeamIntakeMiniAppExtensionId(
  accountKey: string,
  storage?: Pick<Storage, 'getItem'>,
): string | undefined {
  const env = teamIntakeMiniAppEnvironment(accountKey)
  try {
    const store = storage ?? (typeof window === 'undefined' ? undefined : window.localStorage)
    const override = store?.getItem(teamIntakeMiniAppOverrideStorageKey(env))?.trim() ?? ''
    if (TEAM_INTAKE_MINIAPP_EXTENSION_ID_RE.test(override)) {
      return override
    }
  } catch {
    // Restricted environments may block localStorage access.
  }
  const envConfigured = readEnvExtensionId(env)
  if (TEAM_INTAKE_MINIAPP_EXTENSION_ID_RE.test(envConfigured)) {
    return envConfigured
  }
  const configured = (
    env === 'prod' ? TEAM_INTAKE_MINIAPP_PROD_EXTENSION_ID : TEAM_INTAKE_MINIAPP_TEST_EXTENSION_ID
  ).trim()
  return TEAM_INTAKE_MINIAPP_EXTENSION_ID_RE.test(configured) ? configured : undefined
}
