/**
 * Official Team AI Ops MiniApp configuration (mirrors iOS `OfficialTeamAgentMiniAppConfig`).
 *
 * Extension IDs are populated once the official MiniApp is published to TEST / PROD.
 * Dev / QA / tests can inject any valid `mp-<32hex>` ID at runtime via localStorage:
 *   `arkme.teamAiMiniApp.overrideExtensionId.<prod|test>`
 */

import {
  BUILTIN_MINIAPP_EXTENSION_ID_RE,
  resolveBuiltinMiniAppEnvironment,
  resolveBuiltinMiniAppExtensionId,
  type BuiltinMiniAppEnvironment,
} from './builtin-miniapp-config-helper.js'

// Published official Team AI Ops MiniApp ID in TEST (uid=2, audit_status=approved).
export const TEAM_AI_MINIAPP_TEST_EXTENSION_ID = 'mp-9b1a68c49db545678eabb51774b086a3'

// Published official Team AI Ops MiniApp ID in PROD (team_id=2, visibility=public, audit_status=approved).
export const TEAM_AI_MINIAPP_PROD_EXTENSION_ID = 'mp-f1e222aeeeed4138ad0c95f732c518c7'

export const TEAM_AI_MINIAPP_EXTENSION_ID_RE = BUILTIN_MINIAPP_EXTENSION_ID_RE

export type TeamAiMiniAppEnvironment = BuiltinMiniAppEnvironment

export function teamAiMiniAppEnvironment(accountKey: string): TeamAiMiniAppEnvironment {
  return resolveBuiltinMiniAppEnvironment(accountKey, 'test')
}

export function teamAiMiniAppOverrideStorageKey(env: TeamAiMiniAppEnvironment): string {
  return `arkme.teamAiMiniApp.overrideExtensionId.${env}`
}

export function resolveTeamAiMiniAppExtensionId(
  accountKey: string,
  storage?: Pick<Storage, 'getItem'>,
): string | undefined {
  return resolveBuiltinMiniAppExtensionId({
    accountKey,
    storage,
    defaultEnv: 'test',
    overrideStorageKey: teamAiMiniAppOverrideStorageKey,
    prodExtensionId: TEAM_AI_MINIAPP_PROD_EXTENSION_ID,
    testExtensionId: TEAM_AI_MINIAPP_TEST_EXTENSION_ID,
    pattern: TEAM_AI_MINIAPP_EXTENSION_ID_RE,
  })
}

export function buildTeamAiActivityWebUrl(accountKey: string, teamJotmoId: string): string {
  const env = teamAiMiniAppEnvironment(accountKey)
  const origin = env === 'prod' ? 'https://app.jiwo.cc' : 'https://jotmo-app.senguo.me'
  const url = new URL('/team/ai-activity', origin)
  const trimmed = teamJotmoId.trim()
  if (trimmed !== '') {
    url.searchParams.set('team_jotmo_id', trimmed)
  }
  return url.toString()
}
