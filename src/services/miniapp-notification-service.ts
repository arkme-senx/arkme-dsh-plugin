// PARITY_SPEC: docs/feature-parity/miniapp-notifications.md (跨端对齐必读：桌面端小程序通知与规则 Host 单一 Owner 服务)
import type {
  ArkmeMiniAppNotification,
  ArkmeMiniAppNotificationPage,
  ArkmeMiniAppNotificationReadInput,
  ArkmeMiniAppNotificationReadResult,
  ArkmeMiniAppNotificationRule,
  ArkmeMiniAppNotificationRuleDeleteInput,
  ArkmeMiniAppNotificationRulesResult,
  ArkmeMiniAppNotificationRuleToggleInput,
  ArkmeMiniAppNotificationSchedule,
  ArkmeMiniAppNotificationSummary,
} from '../miniapp-notification-contract.js'
import { ArkmePluginError, ServiceRuntime, objectValue, stringValue } from './service.js'

const MINIAPP_ID_RE = /^mp-[0-9a-f]{32}$/

const invalid = (message = '小程序通知数据无效，请重试') =>
  new ArkmePluginError('miniapp-notification-invalid', message, false, 400)

function nonNegativeInt(value: unknown): number {
  if (typeof value !== 'number' || !Number.isFinite(value) || value < 0) return 0
  return Math.trunc(value)
}

function millisValue(value: unknown): number {
  const numeric = nonNegativeInt(value)
  if (numeric <= 0) return 0
  return numeric < 1_000_000_000_000 ? numeric * 1000 : numeric
}

function normalizeNotification(raw: unknown): ArkmeMiniAppNotification | undefined {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return undefined
  const item = raw as Record<string, unknown>
  const notificationUid = stringValue(item.notification_uid ?? item.notificationUid).trim()
  const extensionId = stringValue(item.extension_id ?? item.extensionId).trim()
  if (!notificationUid || !extensionId) return undefined
  const installationId = stringValue(item.installation_id ?? item.installationId).trim()
  const appName = stringValue(item.app_name ?? item.appName).trim()
  const sourceKind = stringValue(item.source_kind ?? item.sourceKind).trim() || 'direct'
  const ruleKey = stringValue(item.rule_key ?? item.ruleKey).trim()
  const pipelineId = stringValue(item.pipeline_id ?? item.pipelineId).trim()
  const title = stringValue(item.title).trim()
  const body = stringValue(item.body).trim()
  const route = stringValue(item.route).trim()
  const createdAtMillis = millisValue(item.created_at ?? item.createdAt)
  const readAtMillis = millisValue(item.read_at ?? item.readAt)
  const unread = typeof item.unread === 'boolean' ? item.unread : readAtMillis <= 0
  return {
    notificationUid,
    extensionId,
    ...(installationId ? { installationId } : {}),
    appName: appName || '小程序',
    sourceKind,
    ...(ruleKey ? { ruleKey } : {}),
    ...(pipelineId ? { pipelineId } : {}),
    title: title || appName || '小程序通知',
    body,
    ...(route.startsWith('/') ? { route } : {}),
    createdAtMillis,
    readAtMillis,
    unread,
  }
}

function normalizeSchedule(raw: unknown): ArkmeMiniAppNotificationSchedule {
  const obj = raw && typeof raw === 'object' && !Array.isArray(raw) ? raw as Record<string, unknown> : {}
  const rawKind = stringValue(obj.kind).trim()
  const kind: ArkmeMiniAppNotificationSchedule['kind'] =
    rawKind === 'once' || rawKind === 'daily' || rawKind === 'interval' ? rawKind : 'daily'
  const fireAtMillis = millisValue(obj.fire_at ?? obj.fireAt)
  const times = Array.isArray(obj.times) ? obj.times.filter((t): t is string => typeof t === 'string' && t.trim() !== '') : undefined
  const everyMinutes = nonNegativeInt(obj.every_minutes ?? obj.everyMinutes)
  const windowStart = stringValue(obj.window_start ?? obj.windowStart).trim()
  const windowEnd = stringValue(obj.window_end ?? obj.windowEnd).trim()
  const weekdays = Array.isArray(obj.weekdays)
    ? obj.weekdays.map((d) => Math.trunc(Number(d))).filter((d) => Number.isInteger(d) && d >= 1 && d <= 7)
    : undefined
  const anchorAtMillis = millisValue(obj.anchor_at ?? obj.anchorAt)
  const timezone = stringValue(obj.timezone).trim()
  return {
    kind,
    ...(fireAtMillis > 0 ? { fireAtMillis } : {}),
    ...(times && times.length > 0 ? { times } : {}),
    ...(everyMinutes > 0 ? { everyMinutes } : {}),
    ...(windowStart ? { windowStart } : {}),
    ...(windowEnd ? { windowEnd } : {}),
    ...(weekdays && weekdays.length > 0 ? { weekdays } : {}),
    ...(anchorAtMillis > 0 ? { anchorAtMillis } : {}),
    ...(timezone ? { timezone } : {}),
  }
}

function normalizeRule(raw: unknown): ArkmeMiniAppNotificationRule | undefined {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return undefined
  const item = raw as Record<string, unknown>
  const installationId = stringValue(item.installation_id ?? item.installationId).trim()
  const extensionId = stringValue(item.extension_id ?? item.extensionId).trim()
  const ruleKey = stringValue(item.rule_key ?? item.ruleKey).trim()
  if (!installationId || !extensionId || !ruleKey) return undefined
  const appName = stringValue(item.app_name ?? item.appName).trim()
  const pausedReason = stringValue(item.paused_reason ?? item.pausedReason).trim()
  const title = stringValue(item.title).trim()
  const body = stringValue(item.body).trim()
  const route = stringValue(item.route).trim()
  const lastFiredAtMillis = millisValue(item.last_fired_at ?? item.lastFiredAt)
  return {
    installationId,
    extensionId,
    ruleKey,
    ...(appName ? { appName } : {}),
    enabled: item.enabled === true,
    ...(pausedReason ? { pausedReason } : {}),
    title: title || ruleKey,
    body,
    ...(route.startsWith('/') ? { route } : {}),
    schedule: normalizeSchedule(item.schedule),
    nextFireAtMillis: millisValue(item.next_fire_at ?? item.nextFireAt),
    ...(lastFiredAtMillis > 0 ? { lastFiredAtMillis } : {}),
    fireCount: nonNegativeInt(item.fire_count ?? item.fireCount),
    createdAtMillis: millisValue(item.created_at ?? item.createdAt),
    updatedAtMillis: millisValue(item.updated_at ?? item.updatedAt),
  }
}

export class MiniAppNotificationService {
  constructor(private readonly runtime: ServiceRuntime) {}

  private async request(
    path: string,
    body: Record<string, unknown>,
    options: {
      signal?: AbortSignal
      accountKey?: string
      lane?: 'interactive-read' | 'background-read' | 'write'
    } = {},
  ): Promise<Record<string, unknown>> {
    const session = await this.runtime.requireSession()
    if (
      options.accountKey !== undefined &&
      options.accountKey !== `${this.runtime.config.environment}:${session.userId}`
    ) {
      throw new ArkmePluginError('miniapp-notification-account-changed', '账号已变化，请重试', false, 409)
    }
    const data = await this.runtime.authenticatedIntelligentPost<Record<string, unknown>>(
      path,
      body,
      session,
      options.signal,
      options.lane ? { lane: options.lane } : {},
    )
    const current = await this.runtime.accountScopedSession()
    if (
      options.signal?.aborted ||
      current?.userId !== session.userId ||
      current.refreshToken !== session.refreshToken
    ) {
      throw new ArkmePluginError('miniapp-notification-account-changed', '账号已变化，请重试', false, 409)
    }
    return objectValue(data)
  }

  async list(
    options: { extensionId?: string; limit?: number; cursor?: string } = {},
    signal?: AbortSignal,
  ): Promise<ArkmeMiniAppNotificationPage> {
    const extensionId = options.extensionId?.trim() ?? ''
    if (extensionId !== '' && !MINIAPP_ID_RE.test(extensionId)) {
      throw invalid(`无效的小程序 ID：${extensionId}`)
    }
    const cursor = options.cursor?.trim() ?? ''
    const limit = Math.min(50, Math.max(1, Math.trunc(options.limit ?? 30)))
    return this.runtime.runCompositeOwnerRead(
      'miniapp-notifications',
      { extensionId, cursor, limit },
      async (readSignal) => {
        const value = await this.request(
          '/api/v1/miniapps/notifications/list',
          {
            ...(extensionId ? { extension_id: extensionId } : {}),
            limit,
            ...(cursor ? { cursor } : {}),
          },
          { signal: readSignal, lane: 'interactive-read' },
        )
        const rawItems = Array.isArray(value.items) ? value.items : []
        const items = rawItems
          .map(normalizeNotification)
          .filter((item): item is ArkmeMiniAppNotification => item !== undefined)
        const nextCursor = stringValue(value.next_cursor ?? value.nextCursor).trim()
        return {
          items,
          nextCursor: cursor !== '' && nextCursor === cursor ? '' : nextCursor,
          unreadCount: nonNegativeInt(value.unread_count ?? value.unreadCount),
        }
      },
      signal,
    )
  }

  async summary(signal?: AbortSignal): Promise<ArkmeMiniAppNotificationSummary> {
    const value = await this.request('/api/v1/miniapps/notifications/summary', {}, {
      ...(signal === undefined ? {} : { signal }),
      lane: 'interactive-read',
    })
    const latest = normalizeNotification(value.latest)
    return {
      unreadCount: nonNegativeInt(value.unread_count ?? value.unreadCount),
      ...(latest ? { latest } : {}),
    }
  }

  async markRead(
    input: ArkmeMiniAppNotificationReadInput,
    signal?: AbortSignal,
  ): Promise<ArkmeMiniAppNotificationReadResult> {
    const accountKey = typeof input.accountKey === 'string' ? input.accountKey.trim() : ''
    if (accountKey === '') {
      throw invalid('accountKey 不能为空')
    }
    const all = input.all === true
    const uids = all
      ? []
      : [...new Set((input.notificationUids ?? []).map((v) => v.trim()).filter((v) => v !== ''))]
    if (!all && (uids.length < 1 || uids.length > 100)) {
      throw invalid('notificationUids 必须为 1..100 条通知 ID')
    }
    try {
      const value = await this.request(
        '/api/v1/miniapps/notifications/mark-read',
        all ? { all: true } : { notification_uids: uids },
        {
          ...(signal === undefined ? {} : { signal }),
          accountKey,
          lane: 'write',
        },
      )
      return {
        marked: nonNegativeInt(value.marked),
        unreadCount: nonNegativeInt(value.unread_count ?? value.unreadCount),
      }
    } finally {
      const session = await this.runtime.accountScopedSession()
      if (session) {
        this.runtime.invalidateKey(
          this.runtime.requestScope(session.userId),
          'owner-read:miniapp-notifications:',
        )
      }
    }
  }

  async listRules(
    input: { extensionId: string; installationId?: string },
    signal?: AbortSignal,
  ): Promise<ArkmeMiniAppNotificationRulesResult> {
    const extensionId = input.extensionId.trim()
    if (!MINIAPP_ID_RE.test(extensionId)) {
      throw invalid(`无效的小程序 ID：${extensionId}`)
    }
    const installationId = input.installationId?.trim() ?? ''
    const value = await this.request(
      '/api/v1/miniapps/notifications/rules/list',
      {
        extension_id: extensionId,
        ...(installationId ? { installation_id: installationId } : {}),
      },
      {
        ...(signal === undefined ? {} : { signal }),
        lane: 'interactive-read',
      },
    )
    const rawRules = Array.isArray(value.rules) ? value.rules : []
    const rules = rawRules
      .map(normalizeRule)
      .filter((r): r is ArkmeMiniAppNotificationRule => r !== undefined)
    return {
      rules,
      dailySentToday: nonNegativeInt(value.daily_sent_today ?? value.dailySentToday),
      dailyQuota: nonNegativeInt(value.daily_quota ?? value.dailyQuota) || 12,
    }
  }

  async toggleRule(
    input: ArkmeMiniAppNotificationRuleToggleInput,
    signal?: AbortSignal,
  ): Promise<{ rule: ArkmeMiniAppNotificationRule }> {
    const accountKey = typeof input.accountKey === 'string' ? input.accountKey.trim() : ''
    if (accountKey === '') {
      throw invalid('accountKey 不能为空')
    }
    const extensionId = input.extensionId.trim()
    const installationId = input.installationId.trim()
    const ruleKey = input.ruleKey.trim()
    if (!MINIAPP_ID_RE.test(extensionId) || !installationId || !ruleKey || typeof input.enabled !== 'boolean') {
      throw invalid('切换通知规则参数无效')
    }
    const value = await this.request(
      '/api/v1/miniapps/notifications/rules/toggle',
      {
        extension_id: extensionId,
        installation_id: installationId,
        rule_key: ruleKey,
        enabled: input.enabled,
      },
      {
        ...(signal === undefined ? {} : { signal }),
        accountKey,
        lane: 'write',
      },
    )
    const rule = normalizeRule(value.rule)
    if (!rule) throw invalid('服务端返回了无效的通知规则')
    return { rule }
  }

  async deleteRule(
    input: ArkmeMiniAppNotificationRuleDeleteInput,
    signal?: AbortSignal,
  ): Promise<{ deleted: boolean }> {
    const accountKey = typeof input.accountKey === 'string' ? input.accountKey.trim() : ''
    if (accountKey === '') {
      throw invalid('accountKey 不能为空')
    }
    const extensionId = input.extensionId.trim()
    const installationId = input.installationId?.trim() ?? ''
    const ruleKey = input.ruleKey.trim()
    if (!MINIAPP_ID_RE.test(extensionId) || !ruleKey) {
      throw invalid('删除通知规则参数无效')
    }
    const value = await this.request(
      '/api/v1/miniapps/notifications/rules/delete',
      {
        extension_id: extensionId,
        ...(installationId ? { installation_id: installationId } : {}),
        rule_key: ruleKey,
      },
      {
        ...(signal === undefined ? {} : { signal }),
        accountKey,
        lane: 'write',
      },
    )
    return { deleted: value.deleted === true }
  }
}
