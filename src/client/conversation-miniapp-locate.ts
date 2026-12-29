// PARITY_SPEC: docs/feature-parity/conversation-calendar-and-statistics-miniapps.md
import type { RecordOwnerId } from '../record-owner-id.js'
import { recordingBatchOffset } from '../recording-time.js'
import type { ArkmeSourceItem } from '../types.js'
import { callArkme } from './api.js'
import { tr } from './locale.js'
import { arkmeUi } from './ui-controller.js'

function asTrimmedString(v: unknown): string {
  return typeof v === 'string' ? v.trim() : ''
}

export interface ResolvedConversationLocateTarget {
  mode: 'date' | 'analysis_source' | 'record' | 'sequence'
  messageUid: string
  sendAtMillis: number
  recordOwnerUserId?: RecordOwnerId
  systemRef?: string
}

export interface LocateConversationMessageInput {
  sessionId: string
  payload: Record<string, unknown>
  dismiss: boolean
  timezone: string
  getCurrentSource: () => ArkmeSourceItem | undefined
  isStillCurrent: () => boolean
  signal?: AbortSignal | undefined
  onDismiss?: () => void
}

export function mapConversationLocateErrorCode(err: unknown): string {
  const rawCode = typeof (err as { code?: unknown })?.code === 'string'
    ? String((err as { code: string }).code).trim().toLowerCase()
    : ''
  const status = typeof (err as { status?: unknown })?.status === 'number'
    ? (err as { status: number }).status
    : undefined
  if ((err instanceof Error && err.name === 'AbortError') || rawCode.includes('abort') || rawCode.includes('cancel')) {
    return 'cancelled'
  }
  if (status === 403 || rawCode.includes('session-required') || rawCode.includes('permission') || rawCode.includes('denied')) {
    return 'permission_denied'
  }
  if (status === 400 || rawCode.includes('invalid')) {
    return 'invalid_request'
  }
  if (status === 404 || rawCode.includes('not-found') || rawCode.includes('not_found') || rawCode.includes('empty')) {
    return 'not_found'
  }
  if (status === 503 || status === 502 || rawCode.includes('unavailable')) {
    return 'upstream_unavailable'
  }
  return 'locate_failed'
}

/**
 * Shared trusted host locate handler for conversation-bound MiniApps (both official
 * 「对话日历」/「对话统计」 and user-customized forks holding `conversation:mount` + `chat:read`).
 *
 * Raw chat UIDs and locate coordinates stay inside trusted Node host memory; this helper
 * delegates resolution to `miniapps.desktop.resolve-conversation-locate` and navigates the
 * active conversation viewport without dismissing the sidebar unless `dismiss: true`.
 */
export async function resolveAndLocateConversationMessage({
  sessionId,
  payload,
  dismiss,
  timezone,
  getCurrentSource,
  isStillCurrent,
  signal,
  onDismiss,
}: LocateConversationMessageInput): Promise<{ status: string }> {
  if (!isStillCurrent()) return { status: 'cancelled' }

  const mode = asTrimmedString(payload.mode)
  let resolved: ResolvedConversationLocateTarget

  if (mode === 'date' || (!mode && asTrimmedString(payload.date) !== '')) {
    const date = asTrimmedString(payload.date)
    if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) {
      throw new Error(tr('无效的定位日期'))
    }
    const rawOffset = typeof payload.tz_offset_millis === 'number' && Number.isSafeInteger(payload.tz_offset_millis)
      ? payload.tz_offset_millis
      : recordingBatchOffset(Date.now(), timezone)
    resolved = await callArkme<ResolvedConversationLocateTarget>(
      'miniapps.desktop.resolve-conversation-locate',
      {
        sessionId,
        mode: 'date',
        date,
        timezone,
        timezoneOffsetMillis: rawOffset,
      },
      signal,
    )
  } else if (mode === 'analysis_source') {
    const scope = asTrimmedString(payload.scope)
    const resultId = asTrimmedString(payload.result_id)
    const messageSourceRef = asTrimmedString(payload.source_ref)
    const tz = asTrimmedString(payload.time_zone) || timezone
    const sender = asTrimmedString(payload.sender) || 'all'
    const fromDate = typeof payload.from_date === 'string' && payload.from_date.trim() !== '' ? payload.from_date.trim() : null
    const toDate = typeof payload.to_date === 'string' && payload.to_date.trim() !== '' ? payload.to_date.trim() : null
    const hour = typeof payload.hour === 'number' && Number.isInteger(payload.hour) ? payload.hour : undefined
    const weekday = typeof payload.weekday === 'number' && Number.isInteger(payload.weekday) ? payload.weekday : null
    resolved = await callArkme<ResolvedConversationLocateTarget>(
      'miniapps.desktop.resolve-conversation-locate',
      {
        sessionId,
        mode: 'analysis_source',
        scope,
        resultId,
        messageSourceRef,
        timezone: tz,
        fromDate,
        toDate,
        sender,
        ...(hour === undefined ? {} : { hour }),
        weekday,
      },
      signal,
    )
  } else if (mode === 'record') {
    const recordUid = asTrimmedString(payload.record_uid)
    if (!recordUid) {
      throw new Error(tr('缺少可定位的快记标识'))
    }
    resolved = await callArkme<ResolvedConversationLocateTarget>(
      'miniapps.desktop.resolve-conversation-locate',
      {
        sessionId,
        mode: 'record',
        recordUid,
      },
      signal,
    )
  } else if (mode === 'sequence') {
    const rawSeq = payload.sequence
    const seq = typeof rawSeq === 'number' ? Math.trunc(rawSeq) : Number.parseInt(String(rawSeq ?? ''), 10)
    if (!Number.isSafeInteger(seq) || seq <= 0) {
      throw new Error(tr('无效的定位消息序号'))
    }
    resolved = await callArkme<ResolvedConversationLocateTarget>(
      'miniapps.desktop.resolve-conversation-locate',
      {
        sessionId,
        mode: 'sequence',
        sequence: seq,
      },
      signal,
    )
  } else {
    return { status: 'unsupported' }
  }

  if (!isStillCurrent()) return { status: 'cancelled' }

  const currentSource = getCurrentSource()
  if (!currentSource) return { status: 'cancelled' }

  if (resolved.systemRef) {
    arkmeUi.showConversationTarget(
      currentSource,
      resolved.messageUid,
      resolved.sendAtMillis,
      undefined,
      undefined,
      false,
      false,
      undefined,
      resolved.systemRef,
    )
  } else {
    arkmeUi.showConversationTarget(
      currentSource,
      resolved.messageUid,
      resolved.sendAtMillis,
      resolved.recordOwnerUserId,
    )
  }
  if (dismiss) {
    onDismiss?.()
  }
  return { status: 'executed' }
}
