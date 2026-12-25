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

import {
  BUILTIN_MINIAPP_EXTENSION_ID_RE,
  resolveBuiltinMiniAppEnvironment,
  resolveBuiltinMiniAppExtensionId,
  type BuiltinMiniAppEnvironment,
} from './builtin-miniapp-config-helper.js'

export const TEAM_INTAKE_MINIAPP_TEST_EXTENSION_ID = 'mp-8b46f065b50e4e14a32ebd795339e3b9'

export const TEAM_INTAKE_MINIAPP_PROD_EXTENSION_ID = 'mp-fb9007be85ac40ef86feecd18100ba76'

export const TEAM_INTAKE_MINIAPP_EXTENSION_ID_RE = BUILTIN_MINIAPP_EXTENSION_ID_RE

export type TeamIntakeMiniAppEnvironment = BuiltinMiniAppEnvironment

export function teamIntakeMiniAppEnvironment(accountKey: string): TeamIntakeMiniAppEnvironment {
  return resolveBuiltinMiniAppEnvironment(accountKey, 'test')
}

export function teamIntakeMiniAppOverrideStorageKey(env: TeamIntakeMiniAppEnvironment): string {
  return `arkme.teamIntakeMiniApp.overrideExtensionId.${env}`
}

export function resolveTeamIntakeMiniAppExtensionId(
  accountKey: string,
  storage?: Pick<Storage, 'getItem'>,
): string | undefined {
  return resolveBuiltinMiniAppExtensionId({
    accountKey,
    storage,
    defaultEnv: 'test',
    overrideStorageKey: teamIntakeMiniAppOverrideStorageKey,
    prodExtensionId: TEAM_INTAKE_MINIAPP_PROD_EXTENSION_ID,
    testExtensionId: TEAM_INTAKE_MINIAPP_TEST_EXTENSION_ID,
    envKeys: {
      prod: 'ARKME_TEAM_INTAKE_MINIAPP_PROD_EXTENSION_ID',
      test: 'ARKME_TEAM_INTAKE_MINIAPP_TEST_EXTENSION_ID',
    },
    pattern: TEAM_INTAKE_MINIAPP_EXTENSION_ID_RE,
  })
}
