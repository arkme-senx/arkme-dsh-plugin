// PARITY_SPEC: docs/feature-parity/miniapp-notifications.md (跨端对齐必读：桌面端小程序通知中心与规则管理契约)
// PARITY_SPEC: docs/feature-parity/miniapp-capability-compat.md (跨端对齐必读：平台作者升级兼容通知路由识别与拦截)

export const MINIAPP_PLATFORM_CAPABILITIES_EXTENSION_ID = 'platform-miniapp-capabilities' as const
export const MINIAPP_PLATFORM_AUTHOR_UPGRADES_ROUTE_PREFIX = '/platform/author-upgrades' as const

export function parsePlatformCapabilityNoticeRoute(route?: string): { capabilityId?: string } | undefined {
  if (typeof route !== 'string') return undefined
  const trimmed = route.trim()
  if (!trimmed.startsWith(MINIAPP_PLATFORM_AUTHOR_UPGRADES_ROUTE_PREFIX)) return undefined
  const nextChar = trimmed.charAt(MINIAPP_PLATFORM_AUTHOR_UPGRADES_ROUTE_PREFIX.length)
  if (nextChar !== '' && nextChar !== '?' && nextChar !== '/' && nextChar !== '#') return undefined
  try {
    const parsed = new URL(trimmed, 'https://arkme.invalid')
    if (
      parsed.pathname !== MINIAPP_PLATFORM_AUTHOR_UPGRADES_ROUTE_PREFIX &&
      !parsed.pathname.startsWith(`${MINIAPP_PLATFORM_AUTHOR_UPGRADES_ROUTE_PREFIX}/`)
    ) {
      return undefined
    }
    const capabilityId = parsed.searchParams.get('capability')?.trim()
    return capabilityId ? { capabilityId } : {}
  } catch {
    return undefined
  }
}

export function isPlatformCapabilityNotice(notice: { extensionId?: string; route?: string }): boolean {
  if (notice.extensionId === MINIAPP_PLATFORM_CAPABILITIES_EXTENSION_ID) return true
  return parsePlatformCapabilityNoticeRoute(notice.route) !== undefined
}

export interface ArkmeMiniAppNotificationSchedule {
  kind: 'once' | 'daily' | 'interval'
  fireAtMillis?: number
  times?: string[]
  everyMinutes?: number
  windowStart?: string
  windowEnd?: string
  weekdays?: number[]
  anchorAtMillis?: number
  timezone?: string
}

export interface ArkmeMiniAppNotification {
  notificationUid: string
  extensionId: string
  installationId?: string
  appName: string
  sourceKind: 'direct' | 'schedule' | 'pipeline' | 'platform' | string
  ruleKey?: string
  pipelineId?: string
  title: string
  body: string
  route?: string
  createdAtMillis: number
  readAtMillis: number
  unread: boolean
}

export interface ArkmeMiniAppNotificationPage {
  items: ArkmeMiniAppNotification[]
  nextCursor: string
  unreadCount: number
}

export interface ArkmeMiniAppNotificationSummary {
  unreadCount: number
  latest?: ArkmeMiniAppNotification
}

export interface ArkmeMiniAppNotificationReadInput {
  accountKey: string
  notificationUids?: readonly string[]
  all?: boolean
}

export interface ArkmeMiniAppNotificationReadResult {
  marked: number
  unreadCount: number
}

export interface ArkmeMiniAppNotificationRule {
  installationId: string
  extensionId: string
  ruleKey: string
  appName?: string
  enabled: boolean
  pausedReason?: string
  title: string
  body: string
  route?: string
  schedule: ArkmeMiniAppNotificationSchedule
  nextFireAtMillis: number
  lastFiredAtMillis?: number
  fireCount: number
  createdAtMillis: number
  updatedAtMillis: number
}

export interface ArkmeMiniAppNotificationRulesResult {
  rules: ArkmeMiniAppNotificationRule[]
  dailySentToday: number
  dailyQuota: number
}

export interface ArkmeMiniAppNotificationRuleToggleInput {
  accountKey: string
  extensionId: string
  installationId: string
  ruleKey: string
  enabled: boolean
}

export interface ArkmeMiniAppNotificationRuleDeleteInput {
  accountKey: string
  extensionId: string
  installationId?: string
  ruleKey: string
}

export interface ArkmeMiniAppNotificationPort {
  listMiniAppNotifications(
    options?: { extensionId?: string; limit?: number; cursor?: string },
    signal?: AbortSignal,
  ): Promise<ArkmeMiniAppNotificationPage>
  miniAppNotificationSummary(signal?: AbortSignal): Promise<ArkmeMiniAppNotificationSummary>
  markMiniAppNotificationsRead(
    input: ArkmeMiniAppNotificationReadInput,
    signal?: AbortSignal,
  ): Promise<ArkmeMiniAppNotificationReadResult>
  listMiniAppNotificationRules(
    input: { extensionId: string; installationId?: string },
    signal?: AbortSignal,
  ): Promise<ArkmeMiniAppNotificationRulesResult>
  toggleMiniAppNotificationRule(
    input: ArkmeMiniAppNotificationRuleToggleInput,
    signal?: AbortSignal,
  ): Promise<{ rule: ArkmeMiniAppNotificationRule }>
  deleteMiniAppNotificationRule(
    input: ArkmeMiniAppNotificationRuleDeleteInput,
    signal?: AbortSignal,
  ): Promise<{ deleted: boolean }>
}
