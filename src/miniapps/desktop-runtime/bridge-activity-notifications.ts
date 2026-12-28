import { randomBytes } from 'node:crypto'
import {
  ARKME_MINIAPP_LIMITS,
  type DesktopMiniAppCommonGroupTarget,
  type DesktopMiniAppConversationContext,
  type MiniAppConversationKind,
  type MiniAppNotificationRecord,
  type MiniAppNotificationRule,
  type MiniAppNotificationScheduleSpec,
} from '../types.js'
import {
  defaultDesktopTimeZone,
  extractActivityMetricAggRecord,
  extractActivityMetricsRecord,
  extractActivityTags,
  isPlainObject,
  mergeActivityTags,
  type ArkmeDesktopMiniAppRuntimeOptions,
  type DesktopMiniAppBridgeCallResult,
  type DesktopMiniAppGrantInput,
  type DesktopMiniAppMetricAggMode,
  type DesktopMiniAppSessionInternal,
} from './types.js'

export interface BridgeActivityHost {
  readonly options: Pick<ArkmeDesktopMiniAppRuntimeOptions, 'activityLedger'>
  hasActivityWriteGrant(session: DesktopMiniAppSessionInternal): boolean
  discardTrackedActivities(session: DesktopMiniAppSessionInternal, targetVisitId?: string): void
}

export interface BridgeCommonGroupsHost {
  readonly options: Pick<ArkmeDesktopMiniAppRuntimeOptions, 'runtimeInvoke'>
  authoritativeGrantsForSession(session: DesktopMiniAppSessionInternal): DesktopMiniAppGrantInput[]
}

export async function handleActivityMethod(
  host: BridgeActivityHost,
  
  session: DesktopMiniAppSessionInternal,
  id: string,
  method: string,
  params: Record<string, unknown>,
  inputVisitId?: string,
  signal?: AbortSignal,
): Promise<DesktopMiniAppBridgeCallResult> {
  const ok = (data: unknown): DesktopMiniAppBridgeCallResult => ({
    reply: { v: 1, type: 'response', id, source: 'host', target: 'web', method, result: { ok: true, data, error: null, meta: {} } },
  })
  const fail = (code: string, message: string): DesktopMiniAppBridgeCallResult => ({
    reply: { v: 1, type: 'response', id, source: 'host', target: 'web', method, result: { ok: false, data: null, error: { code, message }, meta: {} } },
  })

  const ledger = host.options.activityLedger
  const targetId = session.extensionId !== '' ? session.extensionId : session.installationId
  const granted = host.hasActivityWriteGrant(session)
  const signedIn = session.userId !== undefined && session.userId > 0
  const explicitVisitId = inputVisitId?.trim() ?? ''
  const effectiveVisitId = explicitVisitId !== ''
    ? explicitVisitId
    : [...session.activeVisits.keys()].at(-1)
  const visitKey = effectiveVisitId ?? ''

  if (method === 'mp.activity.capabilities') {
    if (ledger && typeof ledger.syncPolicy === 'function' && signedIn) {
      let timer: ReturnType<typeof setTimeout> | undefined
      try {
        await Promise.race([
          ledger.syncPolicy(signal === undefined ? {} : { signal }).catch(() => undefined),
          new Promise<void>((resolve) => {
            timer = setTimeout(resolve, 1_000)
            timer.unref?.()
          }),
        ])
      } finally {
        if (timer !== undefined) clearTimeout(timer)
      }
    }
    const policy = ledger?.getPolicy?.()
    const policyPaused = policy?.paused === true
    const allowedByPolicy = ledger?.isRecordingAllowed
      ? ledger.isRecordingAllowed('miniapp', targetId)
      : !policyPaused
    return ok({
      supported: Boolean(ledger),
      version: 2,
      granted,
      paused: policyPaused || !allowedByPolicy,
    })
  }

  const policy = ledger?.getPolicy?.()
  const policyPaused = policy?.paused === true
  const allowedByPolicy = ledger?.isRecordingAllowed
    ? ledger.isRecordingAllowed('miniapp', targetId)
    : !policyPaused

  const denyGracefully = (reason: string, extra: Record<string, unknown> = {}): DesktopMiniAppBridgeCallResult =>
    ok({ ok: false, queued: false, granted, reason, ...extra })

  if (method === 'mp.activity.begin') {
    if (!granted) return denyGracefully('permission_denied')
    if (!ledger || typeof ledger.recordMiniAppActivitySummary !== 'function') return denyGracefully('unavailable')
    if (!signedIn) return denyGracefully('unauthenticated')
    if (policyPaused) return denyGracefully('policy_paused')
    if (!allowedByPolicy) return denyGracefully('policy_disabled')

    const kind = typeof params.kind === 'string' ? params.kind.trim().toLowerCase() : ''
    if (!/^[a-z0-9][a-z0-9._-]{0,63}$/.test(kind)) {
      return denyGracefully('invalid_kind')
    }
    const operationKey = typeof params.operation_key === 'string' && params.operation_key.trim() !== ''
      ? params.operation_key.trim().slice(0, 128)
      : undefined
    const summary = typeof params.summary === 'string' && params.summary.trim() !== ''
      ? params.summary.trim().slice(0, 240)
      : undefined
    const beginMetrics = extractActivityMetricsRecord(params.metrics)
    const beginMetricAgg = extractActivityMetricAggRecord(params.metric_agg)
    const beginTags = extractActivityTags(params.tags)
    const activityId = `act_${randomBytes(12).toString('hex')}`
    const startedAtMs = Date.now()

    if (session.activeActivities.size >= 32) {
      const oldestEnded = [...session.activeActivities.entries()].find(([, a]) => a.ended)?.[0]
        ?? session.activeActivities.keys().next().value
      if (oldestEnded !== undefined) {
        const evicted = session.activeActivities.get(oldestEnded)
        session.activeActivities.delete(oldestEnded)
        if (evicted) {
          const evictedVisitKey = evicted.visitId ?? ''
          if (session.latestActivityByVisit.get(evictedVisitKey) === oldestEnded) {
            session.latestActivityByVisit.delete(evictedVisitKey)
          }
        }
      }
    }
    session.activeActivities.set(activityId, {
      activityId,
      ...(effectiveVisitId === undefined ? {} : { visitId: effectiveVisitId }),
      kind,
      ...(operationKey === undefined ? {} : { operationKey }),
      startedAtMs,
      lastSeq: 0,
      totalActions: 0,
      ended: false,
      explicitBegin: true,
      ...(summary === undefined ? {} : { summary }),
      ...(beginMetrics === undefined ? {} : { beginMetrics }),
      ...(beginMetricAgg === undefined ? {} : { beginMetricAgg }),
      ...(beginTags === undefined ? {} : { beginTags }),
    })
    session.latestActivityByVisit.set(visitKey, activityId)
    return ok({ ok: true, activity_id: activityId, queued: true, granted: true })
  }

  if (method === 'mp.activity.emit') {
    if (!granted) return denyGracefully('permission_denied')
    if (!ledger) return denyGracefully('unavailable')
    if (!signedIn) return denyGracefully('unauthenticated')
    if (policyPaused) return denyGracefully('policy_paused')
    if (!allowedByPolicy) return denyGracefully('policy_disabled')

    const kind = typeof params.kind === 'string' ? params.kind.trim().toLowerCase() : ''
    if (!/^[a-z0-9][a-z0-9._-]{0,63}$/.test(kind)) {
      return denyGracefully('invalid_kind')
    }
    const requestedActivityId = typeof params.activity_id === 'string' ? params.activity_id.trim() : ''
    const nowMs = Date.now()
    const actionKey = typeof params.action_key === 'string' && params.action_key.trim() !== ''
      ? params.action_key.trim().slice(0, 128)
      : undefined
    const summary = typeof params.summary === 'string' && params.summary.trim() !== ''
      ? params.summary.trim().slice(0, 240)
      : undefined
    const rawDurationMs = typeof params.duration_ms === 'number' && Number.isFinite(params.duration_ms) && params.duration_ms >= 0
      ? Math.min(86_400_000, Math.round(params.duration_ms))
      : undefined
    const metrics = extractActivityMetricsRecord(params.metrics)
    const tags = extractActivityTags(params.tags)

    if (requestedActivityId === '') {
      // Standalone semantic tool action (activity_id omitted -> v2 event in user_activity_events,
      // aligned 1:1 with iOS `MiniAppBridge.handleActivityEmit` so summary & details share one real-time path).
      if (typeof ledger.recordMiniAppStandaloneEvent !== 'function') {
        return denyGracefully('unavailable')
      }
      const explicitMetricAgg = extractActivityMetricAggRecord(params.metric_agg)
      const baseStandaloneAgg = session.manifestMetricAgg || session.manifestActionMetricAgg?.[kind]
        ? {
            ...(session.manifestMetricAgg ?? {}),
            ...(session.manifestActionMetricAgg?.[kind] ?? {}),
          }
        : undefined
      const manifestAggForMetrics = baseStandaloneAgg && metrics
        ? Object.fromEntries(
            Object.entries(baseStandaloneAgg).filter(([k]) => Object.prototype.hasOwnProperty.call(metrics, k)),
          ) as Record<string, DesktopMiniAppMetricAggMode>
        : undefined
      const mergedStandaloneAgg: Record<string, DesktopMiniAppMetricAggMode> | undefined = (
        (manifestAggForMetrics && Object.keys(manifestAggForMetrics).length > 0) || explicitMetricAgg
      )
        ? {
            ...(manifestAggForMetrics ?? {}),
            ...(explicitMetricAgg ?? {}),
          }
        : undefined
      const queued = ledger.recordMiniAppStandaloneEvent({
        extensionId: targetId,
        targetName: session.name,
        sessionId: effectiveVisitId ?? session.sessionId,
        launchSource: session.launchSource,
        kind,
        ...(actionKey === undefined ? {} : { actionKey }),
        occurredAt: nowMs,
        ...(rawDurationMs === undefined ? {} : { durationMs: rawDurationMs }),
        ...(summary === undefined ? {} : { summary }),
        ...(metrics === undefined ? {} : { metrics }),
        ...(mergedStandaloneAgg === undefined ? {} : { metricAgg: mergedStandaloneAgg }),
        ...(tags === undefined ? {} : { tags }),
        manifestVersion: session.version,
        eventSpecVersion: session.eventSpecVersion ?? 1,
        origin: 'user',
        ...(session.userId === undefined ? {} : { userId: session.userId }),
        flushImmediately: true,
      })
      if (!queued) {
        return denyGracefully('rejected')
      }
      return ok({ ok: true, queued: true, granted: true })
    }

    if (typeof ledger.recordMiniAppActivityAction !== 'function') {
      return denyGracefully('unavailable')
    }
    const activity = session.activeActivities.get(requestedActivityId)
    if (!activity || activity.ended) {
      return denyGracefully('unknown_activity')
    }

    const nextSeq = activity.lastSeq + 1
    const queued = ledger.recordMiniAppActivityAction({
      extensionId: targetId,
      targetName: session.name,
      activityId: activity.activityId,
      activityKind: activity.kind,
      seq: nextSeq,
      kind,
      ...(actionKey === undefined ? {} : { actionKey }),
      occurredAt: nowMs,
      ...(rawDurationMs === undefined ? {} : { durationMs: rawDurationMs }),
      ...(summary === undefined ? {} : { summary }),
      ...(metrics === undefined ? {} : { metrics }),
      ...(tags === undefined ? {} : { tags }),
      manifestVersion: session.version,
      eventSpecVersion: session.eventSpecVersion ?? 1,
      origin: 'user',
      ...(session.userId === undefined ? {} : { userId: session.userId }),
    })
    if (!queued) {
      return denyGracefully('rejected')
    }
    activity.lastSeq = nextSeq
    activity.totalActions += 1
    return ok({ ok: true, queued: true, seq: nextSeq, granted: true })
  }

  if (method === 'mp.activity.end') {
    const requestedActivityId = typeof params.activity_id === 'string' ? params.activity_id.trim() : ''
    if (!granted) return denyGracefully('permission_denied', { activity_id: requestedActivityId })
    if (!ledger || typeof ledger.recordMiniAppActivitySummary !== 'function') {
      return denyGracefully('unavailable', { activity_id: requestedActivityId })
    }
    if (!signedIn) return denyGracefully('unauthenticated', { activity_id: requestedActivityId })
    if (policyPaused) return denyGracefully('policy_paused', { activity_id: requestedActivityId })
    if (!allowedByPolicy) return denyGracefully('policy_disabled', { activity_id: requestedActivityId })

    const activity = requestedActivityId !== '' ? session.activeActivities.get(requestedActivityId) : undefined
    if (!activity) {
      return denyGracefully('unknown_activity', { activity_id: requestedActivityId })
    }
    if (activity.ended) {
      return ok({
        ok: true,
        activity_id: activity.activityId,
        queued: false,
        total_actions: activity.totalActions,
        granted: true,
        reason: 'already_ended',
      })
    }
    activity.ended = true
    const actVisitKey = activity.visitId ?? ''
    if (session.latestActivityByVisit.get(actVisitKey) === activity.activityId) {
      session.latestActivityByVisit.delete(actVisitKey)
    }

    const nowMs = Date.now()
    const elapsedMs = Math.max(0, nowMs - activity.startedAtMs)
    const requestedDuration = typeof params.duration_ms === 'number' && Number.isFinite(params.duration_ms) && params.duration_ms >= 0
      ? Math.round(params.duration_ms)
      : undefined
    // Host-enforced timing ceiling: prevent arbitrary duration inflation beyond observed session wall time (+60s grace).
    const durationMs = requestedDuration !== undefined
      ? Math.min(requestedDuration, elapsedMs + 60_000, 86_400_000)
      : Math.min(elapsedMs, 86_400_000)
    const status = typeof params.status === 'string' && params.status.trim() !== ''
      ? params.status.trim().toLowerCase().slice(0, 32)
      : 'completed'
    const summary = typeof params.summary === 'string' && params.summary.trim() !== ''
      ? params.summary.trim().slice(0, 240)
      : activity.summary
    const endMetrics = extractActivityMetricsRecord(params.metrics)
    const mergedMetrics: Record<string, unknown> = {
      ...(activity.beginMetrics ?? {}),
      ...(endMetrics ?? {}),
    }
    if (status !== 'completed' && !Object.prototype.hasOwnProperty.call(endMetrics ?? {}, 'status')) {
      mergedMetrics.status = status
    }
    const endMetricAgg = extractActivityMetricAggRecord(params.metric_agg)
    const mergedMetricAgg = session.manifestMetricAgg || activity.beginMetricAgg || endMetricAgg
      ? {
          ...(session.manifestMetricAgg ?? {}),
          ...(activity.beginMetricAgg ?? {}),
          ...(endMetricAgg ?? {}),
        }
      : undefined
    const endTags = extractActivityTags(params.tags)
    const mergedTags = mergeActivityTags(activity.beginTags, endTags)

    const queued = ledger.recordMiniAppActivitySummary({
      extensionId: targetId,
      targetName: session.name,
      sessionId: activity.visitId ?? effectiveVisitId ?? session.sessionId,
      launchSource: session.launchSource,
      activityId: activity.activityId,
      ...(activity.operationKey === undefined ? {} : { operationId: activity.operationKey }),
      kind: activity.kind,
      ...(summary === undefined ? {} : { summary }),
      durationMs,
      occurredAt: nowMs,
      ...(Object.keys(mergedMetrics).length > 0 ? { metrics: mergedMetrics } : {}),
      ...(mergedMetricAgg === undefined ? {} : { metricAgg: mergedMetricAgg }),
      ...(mergedTags === undefined ? {} : { tags: mergedTags }),
      manifestVersion: session.version,
      eventSpecVersion: session.eventSpecVersion ?? 1,
      origin: 'user',
      ...(activity.totalActions > 0
        ? {
            actionStreamRef: {
              total_actions: activity.totalActions,
              max_seq: activity.lastSeq,
              status: 'complete' as const,
            },
          }
        : {}),
      ...(session.userId === undefined ? {} : { userId: session.userId }),
      flushImmediately: true,
    })
    void ledger.flushActivityActions?.(activity.activityId).catch(() => undefined)
    return ok({
      ok: queued,
      activity_id: activity.activityId,
      queued,
      total_actions: activity.totalActions,
      granted: true,
      ...(queued ? {} : { reason: 'rejected' }),
    })
  }

  return fail('method_not_found', `Unsupported activity method: ${method}`)
}

export function finalizeOpenActivities(
  host: BridgeActivityHost,
  session: DesktopMiniAppSessionInternal, targetVisitId?: string): void {
  const ledger = host.options.activityLedger
  if (!ledger || session.activeActivities.size === 0) return
  // Security gate: if `activity:write` was revoked mid-session, discard tracked activities
  // and any unsealed local action buffers without emitting a post-revocation `abandoned` summary.
  if (!host.hasActivityWriteGrant(session)) {
    host.discardTrackedActivities(session, targetVisitId)
    return
  }
  const targetId = session.extensionId !== '' ? session.extensionId : session.installationId
  const nowMs = Date.now()
  for (const activity of session.activeActivities.values()) {
    if (activity.ended) continue
    // Scope closeSession(visitId) strictly to activities owned by that visitId so a delayed
    // close(V1) never abandons active activities in a newer visit V2.
    if (targetVisitId !== undefined && activity.visitId !== targetVisitId) continue
    activity.ended = true
    if (!activity.explicitBegin && activity.totalActions === 0) continue
    const rawBeginMetrics = activity.beginMetrics ?? {}
    const mergedMetrics: Record<string, unknown> = {}
    if (activity.totalActions > 0) {
      // Strip stale numeric initial placeholders passed at `mp.activity.begin()` time
      // (e.g. score: 0, range_switches: 0, records_opened: 0) so auto-finalized summaries
      // and daily rollups never report contradictory "0" counters alongside N real action items.
      for (const [k, v] of Object.entries(rawBeginMetrics)) {
        if (typeof v === 'number') continue
        mergedMetrics[k] = v
      }
      mergedMetrics.recorded_actions = activity.totalActions
    } else {
      Object.assign(mergedMetrics, rawBeginMetrics)
    }
    mergedMetrics.status = 'abandoned'
    const baseMetricAgg = session.manifestMetricAgg || activity.beginMetricAgg
      ? {
          ...(session.manifestMetricAgg ?? {}),
          ...(activity.beginMetricAgg ?? {}),
        }
      : undefined
    const mergedMetricAgg: Record<string, DesktopMiniAppMetricAggMode> | undefined = activity.totalActions > 0
      ? {
          ...Object.fromEntries(
            Object.entries(baseMetricAgg ?? {}).filter(([k]) => Object.prototype.hasOwnProperty.call(mergedMetrics, k)),
          ),
          recorded_actions: 'none' as const,
        }
      : baseMetricAgg
    if (typeof ledger.recordMiniAppActivitySummary === 'function' && session.userId !== undefined && session.userId > 0) {
      try {
        ledger.recordMiniAppActivitySummary({
          extensionId: targetId,
          targetName: session.name,
          sessionId: activity.visitId ?? targetVisitId ?? session.sessionId,
          launchSource: session.launchSource,
          activityId: activity.activityId,
          ...(activity.operationKey === undefined ? {} : { operationId: activity.operationKey }),
          kind: activity.kind,
          ...(activity.summary === undefined ? {} : { summary: activity.summary }),
          durationMs: Math.min(Math.max(0, nowMs - activity.startedAtMs), 86_400_000),
          occurredAt: nowMs,
          metrics: mergedMetrics,
          ...(mergedMetricAgg === undefined ? {} : { metricAgg: mergedMetricAgg }),
          ...(activity.beginTags === undefined ? {} : { tags: activity.beginTags }),
          manifestVersion: session.version,
          eventSpecVersion: session.eventSpecVersion ?? 1,
          origin: 'user',
          ...(activity.totalActions > 0
            ? {
                actionStreamRef: {
                  total_actions: activity.totalActions,
                  max_seq: activity.lastSeq,
                  status: 'partial' as const,
                },
              }
            : {}),
          userId: session.userId,
          flushImmediately: true,
        })
      } catch {
        // Non-blocking
      }
    }
    void ledger.flushActivityActions?.(activity.activityId).catch(() => undefined)
  }
  if (targetVisitId !== undefined) {
    session.latestActivityByVisit.delete(targetVisitId)
  } else {
    session.latestActivityByVisit.clear()
  }
}

export function withDefaultScheduleTimezone(params: Record<string, unknown>): Record<string, unknown> {
  if (!params.schedule || typeof params.schedule !== 'object' || Array.isArray(params.schedule)) {
    return params
  }
  const schedule = params.schedule as Record<string, unknown>
  if (typeof schedule.timezone === 'string' && schedule.timezone.trim() !== '') {
    return params
  }
  return {
    ...params,
    schedule: {
      ...schedule,
      timezone: defaultDesktopTimeZone(),
    },
  }
}

export function handleLocalNotificationMethod(
  session: DesktopMiniAppSessionInternal,
  id: string,
  method: string,
  params: Record<string, unknown>,
): DesktopMiniAppBridgeCallResult {
  const ok = (data: unknown): DesktopMiniAppBridgeCallResult => ({
    reply: { v: 1, type: 'response', id, source: 'host', target: 'web', method, result: { ok: true, data, error: null, meta: {} } },
  })
  const fail = (code: string, message: string): DesktopMiniAppBridgeCallResult => ({
    reply: { v: 1, type: 'response', id, source: 'host', target: 'web', method, result: { ok: false, data: null, error: { code, message }, meta: {} } },
  })
  const now = Date.now()
  if (method === 'mp.notification.send') {
    const title = typeof params.title === 'string' ? params.title.trim() : ''
    if (!title) return fail('invalid_request', '通知 title 不能为空')
    if (session.localNotifications.length >= ARKME_MINIAPP_LIMITS.maxDailyNotificationsPerApp) {
      return fail('notification_daily_limit_exceeded', '今日通知配额已满')
    }
    const record: MiniAppNotificationRecord = {
      notification_uid: `mpn_local_${now}_${session.localNotifications.length + 1}`,
      extension_id: session.extensionId || 'local-preview',
      installation_id: session.installationId,
      app_name: session.name,
      source_kind: 'direct',
      title: title.slice(0, ARKME_MINIAPP_LIMITS.maxNotificationTitleChars),
      ...(typeof params.body === 'string' && params.body.trim() !== '' ? { body: params.body.trim().slice(0, ARKME_MINIAPP_LIMITS.maxNotificationBodyChars) } : {}),
      ...(typeof params.route === 'string' && params.route.startsWith('/') ? { route: params.route } : {}),
      created_at: now,
      read_at: 0,
      unread: true,
    }
    session.localNotifications.unshift(record)
    return ok({
      sent: true,
      notification_uid: record.notification_uid,
      notification: record,
      daily_sent_today: session.localNotifications.length,
      daily_quota: ARKME_MINIAPP_LIMITS.maxDailyNotificationsPerApp,
    })
  }
  if (method === 'mp.notification.schedule.upsert') {
    const ruleKey = typeof params.rule_key === 'string' ? params.rule_key.trim() : ''
    const title = typeof params.title === 'string' ? params.title.trim() : ''
    const schedule = params.schedule && typeof params.schedule === 'object' ? params.schedule as MiniAppNotificationScheduleSpec : undefined
    if (!ruleKey || !title || !schedule?.kind) {
      return fail('invalid_request', 'schedule.upsert 缺少必填字段 rule_key / title / schedule')
    }
    const existing = session.localNotificationRules.get(ruleKey)
    if (!existing && session.localNotificationRules.size >= ARKME_MINIAPP_LIMITS.maxActiveNotificationRules) {
      return fail('notification_rule_limit_exceeded', '定时提醒规则数量已达上限')
    }
    const rule: MiniAppNotificationRule = {
      installation_id: session.installationId,
      extension_id: session.extensionId || 'local-preview',
      rule_key: ruleKey,
      app_name: session.name,
      enabled: params.enabled !== false,
      title: title.slice(0, ARKME_MINIAPP_LIMITS.maxNotificationTitleChars),
      ...(typeof params.body === 'string' && params.body.trim() !== '' ? { body: params.body.trim().slice(0, ARKME_MINIAPP_LIMITS.maxNotificationBodyChars) } : {}),
      ...(typeof params.route === 'string' && params.route.startsWith('/') ? { route: params.route } : {}),
      schedule,
      next_fire_at: schedule.kind === 'once' && typeof schedule.fire_at === 'number'
        ? schedule.fire_at
        : now + Math.max(ARKME_MINIAPP_LIMITS.minNotificationIntervalMinutes, schedule.every_minutes ?? 60) * 60_000,
      fire_count: existing?.fire_count ?? 0,
      created_at: existing?.created_at ?? now,
      updated_at: now,
    }
    session.localNotificationRules.set(ruleKey, rule)
    return ok({ rule })
  }
  if (method === 'mp.notification.schedule.list') {
    return ok({
      rules: [...session.localNotificationRules.values()],
      daily_sent_today: session.localNotifications.length,
      daily_quota: ARKME_MINIAPP_LIMITS.maxDailyNotificationsPerApp,
    })
  }
  if (method === 'mp.notification.schedule.delete') {
    const ruleKey = typeof params.rule_key === 'string' ? params.rule_key.trim() : ''
    if (!ruleKey) return fail('invalid_request', 'schedule.delete 需要非空 rule_key')
    return ok({ deleted: session.localNotificationRules.delete(ruleKey) })
  }
  if (method === 'mp.notification.history') {
    const limit = typeof params.limit === 'number' && params.limit > 0 ? Math.min(Math.trunc(params.limit), 50) : 30
    return ok({
      items: session.localNotifications.slice(0, limit),
      next_cursor: '',
      unread_count: session.localNotifications.filter((n) => n.unread).length,
    })
  }
  return fail('method_not_found', `Unsupported notification method: ${method}`)
}


export function hasCommonGroupsBridgeGrant(
  host: BridgeCommonGroupsHost,
  session: DesktopMiniAppSessionInternal): boolean {
  const grants = host.authoritativeGrantsForSession(session)
  const hasMount = grants.some((g) => g.scope === 'conversation:mount')
  const hasRead = grants.some((g) => g.scope === 'chat:common_groups.read' && g.range === 'all')
  return hasMount && hasRead
}

const OFFICIAL_CONVERSATION_CALENDAR_QUICK_NOTE_IDS: ReadonlySet<string> = new Set([
  'mp-ed1a7c71e6d94147aa2b65e903ce38ae', // 对话日历 (PROD)
  'mp-80db86f1f9af4a31b0e0b5effd508996', // 对话日历 (TEST)
])

function manifestSupportsQuickNoteCalendarFallback(
  manifest: Record<string, unknown>,
  extensionId?: string,
): boolean {
  const normalizedExtId = typeof extensionId === 'string' ? extensionId.trim().toLowerCase() : ''
  if (!OFFICIAL_CONVERSATION_CALENDAR_QUICK_NOTE_IDS.has(normalizedExtId)) return false
  if (!isPlainObject(manifest.conversation)) return false
  const perms = Array.isArray(manifest.permissions) ? manifest.permissions : []
  const scopes = new Set(
    perms
      .map((p) => (isPlainObject(p) && typeof p.scope === 'string' ? p.scope.trim() : ''))
      .filter((s) => s !== ''),
  )
  return scopes.has('conversation:mount') && scopes.has('chat:read') && !scopes.has('conversation:state')
}

export function validateManifestConversationContext(
  manifest: Record<string, unknown>,
  requested?: DesktopMiniAppConversationContext,
  extensionId?: string,
): DesktopMiniAppConversationContext | undefined {
  if (!requested) return undefined
  const conv = manifest.conversation
  const hasExplicitKinds = isPlainObject(conv) && Array.isArray(conv.supported_kinds)
  const supportedKinds = hasExplicitKinds
    ? (conv.supported_kinds as unknown[])
        .filter((k): k is string => typeof k === 'string')
        .map((k) => k.trim())
        .filter((k) => k !== '')
    : isPlainObject(conv)
      ? ['direct', 'group', 'quick_note']
      : []
  if (
    !supportedKinds.includes(requested.kind) &&
    !(requested.kind === 'quick_note' && manifestSupportsQuickNoteCalendarFallback(manifest, extensionId))
  ) {
    const err = new Error(`该小程序未声明支持 ${requested.kind} 对话挂载上下文`) as Error & { code?: string; httpStatus?: number }
    err.code = 'miniapp-conversation-kind-unsupported'
    err.httpStatus = 400
    throw err
  }
  return requested
}

export function parseCommonGroupItem(
  rawItem: Record<string, unknown>,
  token: string,
): { target: DesktopMiniAppCommonGroupTarget; safeItem: Record<string, unknown> } | undefined {
  const uid = typeof rawItem.chat_session_uid === 'string' ? rawItem.chat_session_uid.trim() : ''
  if (!uid) return undefined
  const title = typeof rawItem.title === 'string' ? rawItem.title.trim() : ''
  const memberCount = typeof rawItem.member_count === 'number' && Number.isFinite(rawItem.member_count)
    ? Math.max(0, Math.trunc(rawItem.member_count))
    : 0
  const hasPersonalMembership = rawItem.has_personal_membership === true
  const accessMode: 'personal' | 'team_delegated' = rawItem.access_mode === 'team_delegated' ? 'team_delegated' : 'personal'
  let teamDelegation: DesktopMiniAppCommonGroupTarget['teamDelegation']
  let viaTeamName = ''
  if (isPlainObject(rawItem.team_delegation)) {
    const td = rawItem.team_delegation
    const teamId = typeof td.team_id === 'string' ? td.team_id.trim() : ''
    const membershipUid = typeof td.membership_uid === 'string' ? td.membership_uid.trim() : ''
    const rev = typeof td.group_membership_revision === 'number' && Number.isFinite(td.group_membership_revision)
      ? Math.trunc(td.group_membership_revision)
      : 0
    const teamName = typeof td.team_name === 'string' ? td.team_name.trim() : ''
    const teamJotmoId = typeof td.team_jotmo_id === 'string' ? td.team_jotmo_id.trim() : ''
    if (teamId) {
      teamDelegation = {
        team_id: teamId,
        ...(teamJotmoId ? { team_jotmo_id: teamJotmoId } : {}),
        ...(teamName ? { team_name: teamName } : {}),
        membership_uid: membershipUid,
        group_membership_revision: rev,
      }
      if (accessMode === 'team_delegated' && teamName) {
        viaTeamName = teamName
      }
    }
  }
  const target: DesktopMiniAppCommonGroupTarget = {
    groupToken: token,
    chatSessionUid: uid,
    title: title || '群聊',
    accessMode,
    hasPersonalMembership,
    ...(teamDelegation ? { teamDelegation } : {}),
  }
  const safeItem: Record<string, unknown> = {
    group_token: token,
    title: title || '群聊',
    member_count: memberCount,
    access_mode: accessMode,
    has_personal_membership: hasPersonalMembership,
    ...(viaTeamName ? { via_team_name: viaTeamName } : {}),
  }
  return { target, safeItem }
}

export async function handleConversationListCommonGroups(
  host: BridgeCommonGroupsHost,
  
  session: DesktopMiniAppSessionInternal,
  id: string,
  params: Record<string, unknown>,
  signal?: AbortSignal,
): Promise<DesktopMiniAppBridgeCallResult> {
  const ok = (data: unknown): DesktopMiniAppBridgeCallResult => ({
    reply: { v: 1, type: 'response', id, source: 'host', target: 'web', method: 'mp.conversation.listCommonGroups', result: { ok: true, data, error: null, meta: {} } },
  })
  const fail = (code: string, message: string, meta: Record<string, unknown> = {}): DesktopMiniAppBridgeCallResult => ({
    reply: { v: 1, type: 'response', id, source: 'host', target: 'web', method: 'mp.conversation.listCommonGroups', result: { ok: false, data: null, error: { code, message }, meta } },
  })
  if (!session.grantsConfirmed && session.permissions.length > 0) {
    return fail('permission_denied', '请先完成小程序权限确认后再查看共同群聊')
  }
  if (!hasCommonGroupsBridgeGrant(host, session)) {
    return fail('permission_denied', '未授予查看共同群聊所需权限（conversation:mount + chat:common_groups.read）')
  }
  const convCtx = session.conversationContext
  if (!convCtx || (convCtx.kind !== 'direct' && convCtx.kind !== 'team_channel')) {
    return fail('invalid_request', '共同群聊仅支持在私聊与双向团队通道中使用')
  }
  const rawChatUid = (convCtx.chatSessionUid ?? '').trim()
  if (!rawChatUid) {
    return fail('invalid_request', '当前对话上下文缺少有效会话绑定')
  }
  const hostChatUid = convCtx.kind === 'team_channel' && !rawChatUid.startsWith('team_conv:')
    ? `team_conv:${rawChatUid}`
    : rawChatUid

  const rawAfterToken = typeof params.after === 'string' ? params.after.trim() : ''
  const rawKnownTokens = Array.isArray(params.known_group_tokens) ? params.known_group_tokens : undefined
  if (rawAfterToken !== '' && rawKnownTokens && rawKnownTokens.length > 0) {
    return fail('invalid_request', 'after 与 known_group_tokens 不能同时传入')
  }
  let resolvedAfter = ''
  if (rawAfterToken !== '') {
    const mapped = session.commonGroupCursors.get(rawAfterToken)
    if (!mapped) {
      return fail('invalid_request', '分页游标无效或已过期，请重新加载')
    }
    resolvedAfter = mapped
  }

  let knownGroupUids: string[] | undefined
  const unknownRemovedTokens: string[] = []
  if (rawKnownTokens !== undefined && rawKnownTokens.length > 0) {
    if (rawKnownTokens.length > 20) {
      return fail('invalid_request', 'known_group_tokens 最多支持 20 项')
    }
    knownGroupUids = []
    for (const entry of rawKnownTokens) {
      if (typeof entry !== 'string' || entry.trim() === '') {
        return fail('invalid_request', 'known_group_tokens 包含无效令牌')
      }
      const tok = entry.trim()
      const target = session.commonGroupTokens.get(tok)
      if (!target) {
        unknownRemovedTokens.push(tok)
      } else {
        knownGroupUids.push(target.chatSessionUid)
      }
    }
    if (knownGroupUids.length === 0) {
      return ok({
        conversation_kind: convCtx.kind,
        ...(convCtx.teamSide ? { viewer_side: convCtx.teamSide } : {}),
        items: [],
        removed: unknownRemovedTokens,
        has_more: false,
      })
    }
  }

  const runtimeInput: Record<string, unknown> = {
    chat_session_uid: hostChatUid,
    ...(convCtx.kind === 'team_channel' && convCtx.teamSide ? { team_side: convCtx.teamSide } : {}),
    ...(resolvedAfter !== '' ? { after: resolvedAfter } : {}),
    ...(knownGroupUids && knownGroupUids.length > 0 ? { known_group_uids: knownGroupUids } : {}),
  }
  const invokeRes = await host.options.runtimeInvoke(
    {
      installation_id: session.installationId,
      extension_id: session.extensionId,
      version: session.version,
      web_sha256: session.webSha256,
      operation_id: 'queryCommonGroups',
      input: runtimeInput,
      request_id: `dsh_${randomBytes(12).toString('hex')}`,
    },
    signal,
  )
  if (!invokeRes.ok) {
    return fail(
      invokeRes.code,
      invokeRes.message,
      invokeRes.retry_after_ms === undefined ? {} : { retry_after_ms: invokeRes.retry_after_ms },
    )
  }

  const resultObj = isPlainObject(invokeRes.result) ? invokeRes.result : {}
  const rawItems = Array.isArray(resultObj.items) ? resultObj.items : []
  const safeItems: Array<Record<string, unknown>> = []
  for (const rawItem of rawItems) {
    if (!isPlainObject(rawItem)) continue
    const uid = typeof rawItem.chat_session_uid === 'string' ? rawItem.chat_session_uid.trim() : ''
    if (!uid) continue
    let token = session.commonGroupTokenByUid.get(uid)
    if (!token) {
      token = `cg_${randomBytes(12).toString('hex')}`
      session.commonGroupTokenByUid.set(uid, token)
    }
    const parsed = parseCommonGroupItem(rawItem, token)
    if (!parsed) continue
    session.commonGroupTokens.set(token, parsed.target)
    safeItems.push(parsed.safeItem)
  }

  const removedTokens: string[] = [...unknownRemovedTokens]
  if (Array.isArray(resultObj.removed)) {
    for (const rawUid of resultObj.removed) {
      if (typeof rawUid !== 'string') continue
      const tok = session.commonGroupTokenByUid.get(rawUid.trim())
      if (tok) {
        removedTokens.push(tok)
        session.commonGroupTokens.delete(tok)
        session.commonGroupTokenByUid.delete(rawUid.trim())
      }
    }
  }

  const hasMore = resultObj.has_more === true
  let nextAfterToken: string | undefined
  const rawNextAfter = typeof resultObj.next_after === 'string' ? resultObj.next_after.trim() : ''
  if (hasMore && rawNextAfter !== '') {
    nextAfterToken = `cur_${randomBytes(8).toString('hex')}`
    session.commonGroupCursors.set(nextAfterToken, rawNextAfter)
    while (session.commonGroupCursors.size > 64) {
      const oldestKey = session.commonGroupCursors.keys().next().value
      if (oldestKey === undefined) break
      session.commonGroupCursors.delete(oldestKey)
    }
  }

  return ok({
    conversation_kind: typeof resultObj.conversation_kind === 'string' && resultObj.conversation_kind ? resultObj.conversation_kind : convCtx.kind,
    ...(typeof resultObj.viewer_side === 'string' && resultObj.viewer_side ? { viewer_side: resultObj.viewer_side } : {}),
    items: safeItems,
    removed: removedTokens,
    has_more: hasMore,
    ...(nextAfterToken ? { next_after: nextAfterToken } : {}),
  })
}
