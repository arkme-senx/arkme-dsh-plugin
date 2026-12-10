/**
 * Official Team AI Ops MiniApp configuration (mirrors iOS `OfficialTeamAgentMiniAppConfig`).
 *
 * Extension IDs are populated once the official MiniApp is published to TEST / PROD.
 * Dev / QA / tests can inject any valid `mp-<32hex>` ID at runtime via localStorage:
 *   `arkme.teamAiMiniApp.overrideExtensionId.<prod|test>`
 */

// Published official Team AI Ops MiniApp ID in TEST (uid=2, audit_status=approved).
export const TEAM_AI_MINIAPP_TEST_EXTENSION_ID = 'mp-9b1a68c49db545678eabb51774b086a3'

// Published official Team AI Ops MiniApp ID in PROD (team_id=2, visibility=public, audit_status=approved).
export const TEAM_AI_MINIAPP_PROD_EXTENSION_ID = 'mp-f1e222aeeeed4138ad0c95f732c518c7'

export const TEAM_AI_MINIAPP_EXTENSION_ID_RE = /^mp-[0-9a-f]{32}$/

export type TeamAiMiniAppEnvironment = 'prod' | 'test'

export function teamAiMiniAppEnvironment(accountKey: string): TeamAiMiniAppEnvironment {
  return accountKey.trim().toLowerCase().startsWith('prod:') ? 'prod' : 'test'
}

export function teamAiMiniAppOverrideStorageKey(env: TeamAiMiniAppEnvironment): string {
  return `arkme.teamAiMiniApp.overrideExtensionId.${env}`
}

export function resolveTeamAiMiniAppExtensionId(
  accountKey: string,
  storage?: Pick<Storage, 'getItem'>,
): string | undefined {
  const env = teamAiMiniAppEnvironment(accountKey)
  try {
    const store = storage ?? (typeof window === 'undefined' ? undefined : window.localStorage)
    const override = store?.getItem(teamAiMiniAppOverrideStorageKey(env))?.trim() ?? ''
    if (TEAM_AI_MINIAPP_EXTENSION_ID_RE.test(override)) {
      return override
    }
  } catch {
    // Restricted environments may block localStorage access.
  }
  const configured = (
    env === 'prod' ? TEAM_AI_MINIAPP_PROD_EXTENSION_ID : TEAM_AI_MINIAPP_TEST_EXTENSION_ID
  ).trim()
  return TEAM_AI_MINIAPP_EXTENSION_ID_RE.test(configured) ? configured : undefined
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
