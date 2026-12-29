// PARITY_SPEC: docs/feature-parity/miniapp-compliance-killswitch.md (跨端对齐必读：桌面端小程序监管应急关停策略与离线门禁)

export type MiniAppComplianceMode = 'normal' | 'games_only' | 'market_off'

export interface MiniAppCompliancePolicy {
  version: number
  mode: MiniAppComplianceMode
  effectiveForUser: boolean
  marketMiniAppEntryEnabled: boolean
  gameEntryEnabled: boolean
  includeTeamMiniApps: boolean
  takedownNotice: string
  offlineGraceSeconds: number
  exemptExtensionIds: string[]
  serverTimeMs: number
  fetchedAtMs: number
}

export interface MiniAppFeatureStateResponse {
  enabled: boolean
  policy: MiniAppCompliancePolicy
}

export type MiniAppComplianceLaunchDecision =
  | { kind: 'allowed' }
  | { kind: 'blocked'; notice: string }
  | { kind: 'requires_online_check' }

export const DEFAULT_MINIAPP_TAKEDOWN_NOTICE = '该小程序已下架，暂无法使用'
export const DEFAULT_MINIAPP_OFFLINE_GRACE_SECONDS = 86_400

export const KNOWN_LEGACY_GAME_EXTENSION_IDS: ReadonlySet<string> = new Set([
  'mp-b80a53a82fde42799a73d60fadaa0fb6', // 即我五子棋
  'mp-53dd04f8695044a38fb422c432224bd6', // 霓虹贪吃蛇
  'mp-664d5d7a69934dcd8c6a856ce5f32b72', // 跳一跳
])

export function createDefaultMiniAppCompliancePolicy(): MiniAppCompliancePolicy {
  return {
    version: 0,
    mode: 'normal',
    effectiveForUser: false,
    marketMiniAppEntryEnabled: true,
    gameEntryEnabled: true,
    includeTeamMiniApps: false,
    takedownNotice: DEFAULT_MINIAPP_TAKEDOWN_NOTICE,
    offlineGraceSeconds: DEFAULT_MINIAPP_OFFLINE_GRACE_SECONDS,
    exemptExtensionIds: [],
    serverTimeMs: 0,
    fetchedAtMs: 0,
  }
}

export function normalizeComplianceMode(raw: unknown): MiniAppComplianceMode {
  if (raw === 'games_only' || raw === 'market_off' || raw === 'normal') return raw
  return 'normal'
}

export function parseMiniAppFeatureStateResponse(
  raw: unknown,
  nowMs: number = Date.now(),
  existingPolicy?: MiniAppCompliancePolicy,
): MiniAppFeatureStateResponse {
  const obj = (raw && typeof raw === 'object' ? raw : {}) as Record<string, unknown>
  const enabled = typeof obj.enabled === 'boolean' ? obj.enabled : true
  const polRaw = (obj.policy && typeof obj.policy === 'object' ? obj.policy : null) as Record<string, unknown> | null
  if (!polRaw) {
    // Fail-closed: if a legacy/degraded backend omits `policy`, preserve existing persisted policy
    // (never silently clear an active regulatory lockdown back to normal v0).
    if (existingPolicy && existingPolicy.version > 0) {
      return {
        enabled,
        policy: {
          ...existingPolicy,
          marketMiniAppEntryEnabled: enabled && existingPolicy.marketMiniAppEntryEnabled,
          gameEntryEnabled: enabled && existingPolicy.gameEntryEnabled,
        },
      }
    }
    return {
      enabled,
      policy: {
        ...createDefaultMiniAppCompliancePolicy(),
        marketMiniAppEntryEnabled: enabled,
        gameEntryEnabled: enabled,
        fetchedAtMs: nowMs,
      },
    }
  }
  const mode = normalizeComplianceMode(polRaw.mode)
  const effectiveForUser = typeof polRaw.effective_for_user === 'boolean' ? polRaw.effective_for_user : mode !== 'normal'
  const rawMarket =
    typeof polRaw.market_miniapp_entry_enabled === 'boolean'
      ? polRaw.market_miniapp_entry_enabled
      : !(effectiveForUser && mode === 'market_off')
  const rawGame =
    typeof polRaw.game_entry_enabled === 'boolean'
      ? polRaw.game_entry_enabled
      : !(effectiveForUser && mode !== 'normal')
  const effectiveMarketDisabled = (effectiveForUser && mode === 'market_off') || !rawMarket
  const effectiveGameDisabled = (effectiveForUser && mode !== 'normal') || !rawGame || effectiveMarketDisabled
  const includeTeamMiniApps = polRaw.include_team_miniapps === true
  const rawNotice = typeof polRaw.takedown_notice === 'string' ? polRaw.takedown_notice.trim() : ''
  const rawGrace = typeof polRaw.offline_grace_seconds === 'number' && Number.isFinite(polRaw.offline_grace_seconds)
    ? Math.trunc(polRaw.offline_grace_seconds)
    : DEFAULT_MINIAPP_OFFLINE_GRACE_SECONDS
  const exemptExtensionIds = Array.isArray(polRaw.exempt_extension_ids)
    ? polRaw.exempt_extension_ids.filter((id): id is string => typeof id === 'string' && id.trim() !== '').map((id) => id.trim())
    : []
  const parsedVersion = typeof polRaw.version === 'number' && Number.isFinite(polRaw.version) ? Math.trunc(polRaw.version) : 0
  if (existingPolicy && parsedVersion < existingPolicy.version) {
    return {
      enabled,
      policy: existingPolicy,
    }
  }

  return {
    enabled,
    policy: {
      version: parsedVersion,
      mode,
      effectiveForUser,
      marketMiniAppEntryEnabled: enabled && !effectiveMarketDisabled,
      gameEntryEnabled: enabled && !effectiveGameDisabled,
      includeTeamMiniApps,
      takedownNotice: rawNotice || DEFAULT_MINIAPP_TAKEDOWN_NOTICE,
      offlineGraceSeconds: Math.max(60, rawGrace),
      exemptExtensionIds,
      serverTimeMs: typeof polRaw.server_time_ms === 'number' && Number.isFinite(polRaw.server_time_ms) ? Math.trunc(polRaw.server_time_ms) : 0,
      fetchedAtMs: nowMs,
    },
  }
}

export function evaluateDesktopMiniAppLaunchCompliance(input: {
  policy: MiniAppCompliancePolicy
  extensionId: string
  trustTier?: string | undefined
  declaredMiniAppKind?: string | undefined
  hasRoomCapability?: boolean | undefined
  isTeamCapableApp?: boolean | undefined
  visibility?: string | undefined
  nowMs?: number | undefined
}): MiniAppComplianceLaunchDecision {
  const { policy, extensionId } = input
  const nowMs = input.nowMs ?? Date.now()
  const normKind = (input.declaredMiniAppKind ?? '').trim().toLowerCase()
  const isDefinitelyGame =
    normKind === 'game' ||
    input.hasRoomCapability === true ||
    KNOWN_LEGACY_GAME_EXTENSION_IDS.has(extensionId)
  const isSystem = input.trustTier === 'system' || extensionId.startsWith('sys-')
  const isOfficial = input.trustTier === 'official'
  const isExplicitlyExempt = policy.exemptExtensionIds.includes(extensionId)

  const effectiveMarketBlocked = (policy.effectiveForUser && policy.mode === 'market_off') || !policy.marketMiniAppEntryEnabled
  const effectiveGamesBlocked = (policy.effectiveForUser && policy.mode !== 'normal') || !policy.gameEntryEnabled || effectiveMarketBlocked

  // System apps and explicitly exempt IDs are exempt (unless definitely a game).
  // Under active lockdown, non-system official apps with unknown kind must verify online
  // rather than being blindly treated as non-game.
  const isCoreExemptNonGame = !isDefinitelyGame && (
    isSystem ||
    isExplicitlyExempt ||
    (isOfficial && (!effectiveGamesBlocked || normKind === 'app'))
  )

  if (!effectiveGamesBlocked && !effectiveMarketBlocked) {
    if (!isCoreExemptNonGame && policy.fetchedAtMs > 0 && policy.offlineGraceSeconds > 0) {
      const elapsedMs = nowMs - policy.fetchedAtMs
      if (elapsedMs < -60_000 || elapsedMs > policy.offlineGraceSeconds * 1000) {
        return { kind: 'requires_online_check' }
      }
    }
    return { kind: 'allowed' }
  }

  if (isDefinitelyGame && effectiveGamesBlocked) {
    return { kind: 'blocked', notice: policy.takedownNotice || DEFAULT_MINIAPP_TAKEDOWN_NOTICE }
  }
  if (isCoreExemptNonGame) {
    return { kind: 'allowed' }
  }

  if (effectiveMarketBlocked) {
    const isTeamVisibility = input.visibility === 'team' || input.isTeamCapableApp === true
    if (isTeamVisibility && !policy.includeTeamMiniApps) {
      return { kind: 'requires_online_check' }
    }
    return { kind: 'blocked', notice: policy.takedownNotice || DEFAULT_MINIAPP_TAKEDOWN_NOTICE }
  }

  // games_only (or explicit gameEntryEnabled=false):
  if (normKind === 'app') return { kind: 'allowed' }
  return { kind: 'requires_online_check' }
}
