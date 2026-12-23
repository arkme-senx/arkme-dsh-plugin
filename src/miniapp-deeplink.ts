// PARITY_SPEC: docs/feature-parity/miniapp-page-deeplink.md (跨端对齐必读：通用小程序特定页面深链协议、参数清洗与宿主核权红线)

import {
  TEAM_AI_MINIAPP_PROD_EXTENSION_ID,
  TEAM_AI_MINIAPP_TEST_EXTENSION_ID,
  buildTeamAiActivityWebUrl,
  resolveTeamAiMiniAppExtensionId,
  teamAiMiniAppEnvironment,
  type TeamAiMiniAppEnvironment,
} from './client/team-ai-miniapp-config.js'

export const MINIAPP_DEEPLINK_EXTENSION_ID_RE = /^(?:mp-[0-9a-f]{32}|sys-[a-z0-9-]{1,124})$/
export const MINIAPP_DEEPLINK_PAGE_RE = /^[a-zA-Z0-9/_-]{1,128}$/
export const MINIAPP_DEEPLINK_KEY_RE = /^[a-zA-Z0-9_.-]{1,64}$/
export const MINIAPP_DEEPLINK_TEAM_JOTMO_ID_RE = /^[a-zA-Z0-9._-]{1,64}$/
export const MINIAPP_DEEPLINK_MAX_PARAMS = 16
export const MINIAPP_DEEPLINK_MAX_VALUE_LEN = 256

const PROD_ALLOWED_HOSTS = new Set([
  'jiwo.cc',
  'www.jiwo.cc',
  'app.jiwo.cc',
  'jotmo.cc',
  'www.jotmo.cc',
  'app.jotmo.cc',
  'arkme.ai',
  'app.arkme.ai',
])

const TEST_ALLOWED_HOSTS = new Set([
  'jotmo-app.senguo.me',
])

const ALL_ALLOWED_HOSTS = new Set([
  ...PROD_ALLOWED_HOSTS,
  ...TEST_ALLOWED_HOSTS,
])

const FORBIDDEN_RAW_PATTERNS = /\\|%25|%2f|%5c|%2e/i
// eslint-disable-next-line no-control-regex
const CONTROL_CHAR_RE = /[\x00-\x1f\x7f]/

const PROTO_POLLUTION_KEYS = new Set(['__proto__', 'constructor', 'prototype'])

/**
 * Keys that MUST NEVER be accepted from untrusted URL query strings into `window.mp.launchParams`.
 * Host-owned provenance, notification identity, credentials, and raw numeric `team_id` are stripped.
 */
const RESERVED_URL_PARAM_KEYS = new Set([
  'launch_source',
  'launchsource',
  'notification_uid',
  'notificationuid',
  'notification_route',
  'notificationroute',
  'space_id',
  'spaceid',
  'target_doc_id',
  'targetdocid',
  'team_id',
  'teamid',
  'team_ref',
  'teamref',
  'token',
  'access_token',
  'accesstoken',
  'refresh_token',
  'refreshtoken',
  'auth',
  'authorization',
  'cookie',
  'session',
  'session_id',
  'sessionid',
  'secret',
  'api_key',
  'apikey',
  'bot_token',
  'bottoken',
  'extension_id',
  'extensionid',
  'system_slug',
  'systemslug',
  'share_ref',
  'shareref',
  'v',
  'version',
  'type',
  'next',
  'sign',
  'nav_seq',
  'nav_id',
])

export interface MiniAppLaunchTeamHint {
  readonly teamId?: number
  readonly teamJotmoId?: string
  readonly expectedEnvironment?: TeamAiMiniAppEnvironment
}

export interface MiniAppLinkIntent {
  readonly kind: 'direct_miniapp' | 'team_ai_alias'
  readonly rawUrl: string
  readonly extensionId: string
  readonly version?: string
  readonly page?: string
  readonly launchParams: Readonly<Record<string, string>>
  readonly launchTeamHint?: MiniAppLaunchTeamHint
  readonly launchSource: 'miniapp_deeplink' | 'team_ai_deeplink'
  readonly expectedEnv?: TeamAiMiniAppEnvironment
  readonly fallbackWebUrl?: string
  readonly fallbackLabel?: string
}

export interface ParseMiniAppDeepLinkOptions {
  readonly accountKey?: string
  readonly storage?: Pick<Storage, 'getItem'>
}

function decodeStrictQueryComponent(raw: string): string | undefined {
  if (raw.includes('%')) {
    // Reject double-encoding or encoded path traversal inside query components.
    if (FORBIDDEN_RAW_PATTERNS.test(raw)) return undefined
  }
  try {
    const decoded = decodeURIComponent(raw.replace(/\+/g, ' '))
    if (CONTROL_CHAR_RE.test(decoded)) return undefined
    return decoded
  } catch {
    return undefined
  }
}

function parseStrictQueryPairs(rawQuery: string): Map<string, { rawKey: string; value: string }> | undefined {
  const result = new Map<string, { rawKey: string; value: string }>()
  const trimmed = rawQuery.startsWith('?') ? rawQuery.slice(1) : rawQuery
  if (trimmed === '') return result

  for (const segment of trimmed.split('&')) {
    if (segment === '') continue
    const eqIdx = segment.indexOf('=')
    const rawKeyPart = eqIdx >= 0 ? segment.slice(0, eqIdx) : segment
    const rawValPart = eqIdx >= 0 ? segment.slice(eqIdx + 1) : ''
    const decodedKey = decodeStrictQueryComponent(rawKeyPart)
    const decodedVal = decodeStrictQueryComponent(rawValPart)
    if (decodedKey === undefined || decodedVal === undefined) return undefined
    const key = decodedKey.trim()
    if (key === '') continue
    const lowerKey = key.toLowerCase()
    if (PROTO_POLLUTION_KEYS.has(lowerKey)) return undefined
    // Reject duplicate keys and case-folded key collisions.
    if (result.has(lowerKey)) return undefined
    result.set(lowerKey, { rawKey: key, value: decodedVal.trim() })
  }
  return result
}

function sanitizePageParam(rawPage: string): string | undefined {
  const cleaned = rawPage.trim().replace(/^\/+/, '')
  if (cleaned === '') return undefined
  if (cleaned.includes('..') || cleaned.includes('://')) return undefined
  if (!MINIAPP_DEEPLINK_PAGE_RE.test(cleaned)) return undefined
  return cleaned
}

function parsePositiveTeamId(raw: string): number | undefined {
  if (!/^[1-9][0-9]{0,14}$/.test(raw)) return undefined
  const num = Number(raw)
  return Number.isSafeInteger(num) && num > 0 ? num : undefined
}

function extractTeamHint(pairs: Map<string, { rawKey: string; value: string }>): {
  hint?: MiniAppLaunchTeamHint
  invalid?: boolean
} {
  let teamId: number | undefined
  let teamJotmoId: string | undefined

  const teamRefEntry = pairs.get('team_ref') ?? pairs.get('teamref')
  const teamIdEntry = pairs.get('team_id') ?? pairs.get('teamid')
  const teamJotmoEntry = pairs.get('team_jotmo_id') ?? pairs.get('teamjotmoid')

  if (teamIdEntry && teamIdEntry.value !== '') {
    const parsed = parsePositiveTeamId(teamIdEntry.value)
    if (parsed === undefined) return { invalid: true }
    teamId = parsed
  }

  if (teamRefEntry && teamRefEntry.value !== '') {
    const v = teamRefEntry.value
    const numericCandidate = v.startsWith('id:') ? v.slice(3) : v
    const parsedNum = parsePositiveTeamId(numericCandidate)
    if (parsedNum !== undefined) {
      if (teamId !== undefined && teamId !== parsedNum) return { invalid: true }
      teamId = parsedNum
    } else if (v.startsWith('jotmo:')) {
      const handle = v.slice(6).trim()
      if (!MINIAPP_DEEPLINK_TEAM_JOTMO_ID_RE.test(handle)) return { invalid: true }
      teamJotmoId = handle
    } else if (MINIAPP_DEEPLINK_TEAM_JOTMO_ID_RE.test(v)) {
      teamJotmoId = v
    } else {
      return { invalid: true }
    }
  }

  if (teamJotmoEntry && teamJotmoEntry.value !== '') {
    if (!MINIAPP_DEEPLINK_TEAM_JOTMO_ID_RE.test(teamJotmoEntry.value)) return { invalid: true }
    if (teamJotmoId !== undefined && teamJotmoId.toLowerCase() !== teamJotmoEntry.value.toLowerCase()) {
      return { invalid: true }
    }
    teamJotmoId = teamJotmoEntry.value
  }

  if (teamId === undefined && teamJotmoId === undefined) return {}
  return {
    hint: {
      ...(teamId === undefined ? {} : { teamId }),
      ...(teamJotmoId === undefined ? {} : { teamJotmoId }),
    },
  }
}

function isTeamAiExtensionId(extensionId: string): boolean {
  return extensionId === TEAM_AI_MINIAPP_PROD_EXTENSION_ID || extensionId === TEAM_AI_MINIAPP_TEST_EXTENSION_ID
}

function expectedEnvForExtensionId(extensionId: string): TeamAiMiniAppEnvironment | undefined {
  if (extensionId === TEAM_AI_MINIAPP_PROD_EXTENSION_ID) return 'prod'
  if (extensionId === TEAM_AI_MINIAPP_TEST_EXTENSION_ID) return 'test'
  return undefined
}

function buildControlledTeamAiFallbackUrl(
  accountKey: string | undefined,
  env: TeamAiMiniAppEnvironment | undefined,
  teamHint: MiniAppLaunchTeamHint | undefined,
  launchParams: Record<string, string>,
): string {
  const effectiveAccount = accountKey ?? (env === 'test' ? 'test:0' : 'prod:0')
  const base = new URL(buildTeamAiActivityWebUrl(effectiveAccount, teamHint?.teamJotmoId ?? ''))
  if (teamHint?.teamId !== undefined) {
    base.searchParams.set('team_id', String(teamHint.teamId))
  }
  for (const key of ['ticket_uid', 'user_id', 'task_id', 'turn_id', 'tab', 'subtab', 'invite']) {
    const val = launchParams[key]
    if (val) base.searchParams.set(key, val)
  }
  return base.toString()
}

/**
 * Parses and strictly sanitizes a platform MiniApp page deep link (or legacy Team AI link)
 * into an untrusted `MiniAppLinkIntent` ready for host authorization.
 * Returns `undefined` when the URL is not a recognized MiniApp deep link or fails security validation.
 */
export function parseMiniAppPageDeepLink(
  rawUrl: string,
  options: ParseMiniAppDeepLinkOptions = {},
): MiniAppLinkIntent | undefined {
  const trimmed = rawUrl.trim()
  if (trimmed === '' || trimmed.length > 4096) return undefined
  if (CONTROL_CHAR_RE.test(trimmed) || FORBIDDEN_RAW_PATTERNS.test(trimmed)) return undefined

  let parsed: URL
  try {
    parsed = new URL(trimmed)
  } catch {
    return undefined
  }

  const protocol = parsed.protocol.toLowerCase()
  const host = parsed.hostname.toLowerCase()
  if (parsed.username !== '' || parsed.password !== '') return undefined

  let kind: 'direct_miniapp' | 'team_ai_alias' | undefined
  let extensionId = ''
  let expectedEnv: TeamAiMiniAppEnvironment | undefined

  const pairs = parseStrictQueryPairs(parsed.search)
  if (pairs === undefined) return undefined

  if (protocol === 'https:') {
    if (parsed.port !== '' && parsed.port !== '443') return undefined
    if (!ALL_ALLOWED_HOSTS.has(host)) return undefined
    expectedEnv = TEST_ALLOWED_HOSTS.has(host) ? 'test' : 'prod'

    const normalizedPath = parsed.pathname.replace(/\/+$/, '') || '/'
    if (normalizedPath === '/team/ai-activity' || normalizedPath === '/app/team/ai-activity') {
      kind = 'team_ai_alias'
    } else if (normalizedPath.startsWith('/app/miniapp/')) {
      const rest = normalizedPath.slice('/app/miniapp/'.length)
      if (rest.includes('/')) return undefined
      extensionId = rest.trim()
      kind = 'direct_miniapp'
    } else if (normalizedPath === '/app/jump' || normalizedPath === '/jotmo/jump') {
      const jumpType = pairs.get('type')?.value
      const jumpExt = pairs.get('extension_id')?.value ?? pairs.get('system_slug')?.value ?? ''
      if (jumpType !== 'openMiniApp' || jumpExt === '') return undefined
      extensionId = jumpExt
      kind = 'direct_miniapp'
    } else {
      return undefined
    }
  } else if (protocol === 'jotmo:') {
    const normalizedPath = parsed.pathname.replace(/\/+$/, '')
    if (host === 'team' && normalizedPath === '/ai-activity') {
      kind = 'team_ai_alias'
    } else if (host === 'action' && (normalizedPath === '' || normalizedPath === '/')) {
      const actionType = pairs.get('type')?.value
      const actionExt = pairs.get('extension_id')?.value ?? pairs.get('system_slug')?.value ?? ''
      if (actionType !== 'openMiniApp' || actionExt === '') return undefined
      extensionId = actionExt
      kind = 'direct_miniapp'
    } else {
      return undefined
    }
  } else if (protocol === 'arkme-miniapp:') {
    const normalizedPath = parsed.pathname.replace(/\/+$/, '')
    if (host === 'open' && normalizedPath.startsWith('/')) {
      const rest = normalizedPath.slice(1)
      if (rest === '' || rest.includes('/')) return undefined
      extensionId = rest.trim()
      kind = 'direct_miniapp'
    } else {
      return undefined
    }
  } else {
    return undefined
  }

  if (kind === 'team_ai_alias') {
    const effectiveAccount = options.accountKey ?? (expectedEnv === 'test' ? 'test:0' : 'prod:0')
    const resolved = resolveTeamAiMiniAppExtensionId(effectiveAccount, options.storage)
    if (!resolved) return undefined
    extensionId = resolved
  } else {
    if (!MINIAPP_DEEPLINK_EXTENSION_ID_RE.test(extensionId)) return undefined
    const extEnv = expectedEnvForExtensionId(extensionId)
    if (extEnv !== undefined) {
      if (expectedEnv !== undefined && expectedEnv !== extEnv) return undefined
      expectedEnv = extEnv
    }
  }

  const isTeamAi = kind === 'team_ai_alias' || isTeamAiExtensionId(extensionId)
  if (isTeamAi) {
    // Team invite acceptance is owned by the Web app (Official Team AI MiniApp v1.3.3 has no invite flow).
    const inviteVal =
      pairs.get('invite')?.value ||
      pairs.get('invite_code')?.value ||
      pairs.get('invitecode')?.value ||
      ''
    if (inviteVal !== '') return undefined
  }

  // Enforce environment isolation when caller supplies current account scope.
  if (options.accountKey && expectedEnv !== undefined) {
    const currentEnv = teamAiMiniAppEnvironment(options.accountKey)
    if (currentEnv !== expectedEnv) return undefined
  }

  const versionRaw = pairs.get('v')?.value ?? pairs.get('version')?.value
  if (versionRaw !== undefined && versionRaw !== '' && !/^[a-zA-Z0-9._-]{1,32}$/.test(versionRaw)) {
    return undefined
  }

  const teamCheck = extractTeamHint(pairs)
  if (teamCheck.invalid) return undefined

  // Sanitize optional `page` (alias `route`).
  const pageEntry = pairs.get('page') ?? pairs.get('route')
  let page: string | undefined
  if (pageEntry && pageEntry.value !== '') {
    page = sanitizePageParam(pageEntry.value)
    if (page === undefined) return undefined
  }

  const launchParams: Record<string, string> = {}
  let count = 0
  const setParam = (key: string, value: string): boolean => {
    if (value.length === 0 || value.length > MINIAPP_DEEPLINK_MAX_VALUE_LEN) return false
    if (!MINIAPP_DEEPLINK_KEY_RE.test(key)) return false
    if (!(key in launchParams)) {
      if (count >= MINIAPP_DEEPLINK_MAX_PARAMS) return false
      count += 1
    }
    launchParams[key] = value
    return true
  }

  if (page !== undefined) {
    if (!setParam('page', page)) return undefined
  }

  for (const [lowerKey, entry] of pairs.entries()) {
    if (lowerKey === 'page' || lowerKey === 'route') continue
    if (RESERVED_URL_PARAM_KEYS.has(lowerKey)) continue
    if (entry.value === '') continue
    if (entry.value.length > MINIAPP_DEEPLINK_MAX_VALUE_LEN) return undefined

    let targetKey = entry.rawKey
    let targetVal = entry.value

    // Legacy Team AI alias parameter normalizations (1:1 parity with iOS & team-ai-miniapp).
    if (lowerKey === 'teamjotmoid' || lowerKey === 'team_jotmo_id') {
      targetKey = 'team_jotmo_id'
    } else if (isTeamAi && (lowerKey === 'ticketuid' || lowerKey === 'ticket_uid')) {
      targetKey = 'ticket_uid'
    } else if (isTeamAi && (lowerKey === 'taskid' || lowerKey === 'task_id')) {
      targetKey = 'task_id'
    } else if (isTeamAi && (lowerKey === 'turnid' || lowerKey === 'turn_id')) {
      targetKey = 'turn_id'
    } else if (isTeamAi && (lowerKey === 'userid' || lowerKey === 'user_id')) {
      const parsedUid = parsePositiveTeamId(targetVal)
      if (parsedUid === undefined) return undefined
      targetKey = 'user_id'
      targetVal = String(parsedUid)
    } else if (lowerKey === 'invite_code' || lowerKey === 'invitecode') {
      targetKey = 'invite'
    } else if (isTeamAi && lowerKey === 'tab' && targetVal.toLowerCase() === 'activity') {
      targetKey = 'tab'
      targetVal = 'realtime'
    }

    if (targetKey in launchParams && launchParams[targetKey] !== targetVal) return undefined
    if (!setParam(targetKey, targetVal)) return undefined
  }

  if (teamCheck.hint?.teamJotmoId && !('team_jotmo_id' in launchParams)) {
    // Non-sensitive handle hint helps UI display while host resolves authoritative numeric team_id.
    if (!setParam('team_jotmo_id', teamCheck.hint.teamJotmoId)) return undefined
  }

  const launchTeamHint: MiniAppLaunchTeamHint | undefined = teamCheck.hint === undefined
    ? undefined
    : {
        ...teamCheck.hint,
        ...(expectedEnv === undefined ? {} : { expectedEnvironment: expectedEnv }),
      }

  const fallbackWebUrl = isTeamAi
    ? buildControlledTeamAiFallbackUrl(options.accountKey, expectedEnv, launchTeamHint, launchParams)
    : `https://${expectedEnv === 'test' ? 'jotmo-app.senguo.me' : 'app.jiwo.cc'}/app/miniapp/${encodeURIComponent(extensionId)}`

  return {
    kind,
    rawUrl: trimmed,
    extensionId,
    ...(versionRaw ? { version: versionRaw } : {}),
    ...(page === undefined ? {} : { page }),
    launchParams,
    ...(launchTeamHint === undefined ? {} : { launchTeamHint }),
    launchSource: kind === 'team_ai_alias' ? 'team_ai_deeplink' : 'miniapp_deeplink',
    ...(expectedEnv === undefined ? {} : { expectedEnv }),
    fallbackWebUrl,
    fallbackLabel: isTeamAi ? '在网页版查看看板' : '在浏览器查看小程序详情',
  }
}

/**
 * Builds the canonical HTTPS Universal Link for opening a MiniApp at a specific page.
 */
export function buildMiniAppPageDeepLink(input: {
  extensionId: string
  origin?: string
  page?: string
  teamId?: number
  teamJotmoId?: string
  params?: Readonly<Record<string, string | number | undefined>>
}): string {
  const ext = input.extensionId.trim()
  if (!MINIAPP_DEEPLINK_EXTENSION_ID_RE.test(ext)) {
    throw new TypeError(`Invalid MiniApp extensionId: ${ext}`)
  }
  const baseOrigin = (input.origin?.trim() || 'https://app.jiwo.cc').replace(/\/+$/, '')
  const url = new URL(`/app/miniapp/${encodeURIComponent(ext)}`, baseOrigin)

  if (input.page && input.page.trim() !== '') {
    const cleanPage = sanitizePageParam(input.page)
    if (!cleanPage) throw new TypeError(`Invalid MiniApp page: ${input.page}`)
    url.searchParams.set('page', cleanPage)
  }
  if (typeof input.teamId === 'number' && Number.isSafeInteger(input.teamId) && input.teamId > 0) {
    url.searchParams.set('team_ref', String(input.teamId))
  } else if (input.teamJotmoId && MINIAPP_DEEPLINK_TEAM_JOTMO_ID_RE.test(input.teamJotmoId.trim())) {
    url.searchParams.set('team_jotmo_id', input.teamJotmoId.trim())
  }
  if (input.params) {
    for (const [k, rawVal] of Object.entries(input.params)) {
      if (rawVal === undefined) continue
      const key = k.trim()
      const lower = key.toLowerCase()
      if (!MINIAPP_DEEPLINK_KEY_RE.test(key) || RESERVED_URL_PARAM_KEYS.has(lower) || PROTO_POLLUTION_KEYS.has(lower)) {
        continue
      }
      const val = String(rawVal).trim()
      if (val === '' || val.length > MINIAPP_DEEPLINK_MAX_VALUE_LEN) continue
      url.searchParams.set(key, val)
    }
  }
  return url.toString()
}
