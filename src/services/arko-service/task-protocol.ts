import { randomUUID } from 'node:crypto'
import { ArkmePluginError, stringValue } from '../service.js'
import { numberValue, type ArkoServiceHost } from './shared.js'

export type ArkoTaskSessionInput = {
  action:
    | 'meta'
    | 'startByCode'
    | 'detail'
    | 'message'
    | 'consent'
    | 'privacyIsolate'
    | 'defer'
    | 'confirmPrepare'
    | 'confirmSubmit'
    | 'myList'
    | 'mySubmission'
  shareCode?: string
  instanceUid?: string
  submissionUid?: string
  objectiveId?: string
  committed?: boolean
  expectedVersion?: number
  expectedUserId?: number
  respondentMode?: 'host_user' | 'host_isolated'
  forceRestart?: boolean
  includeMessages?: boolean
  isolate?: boolean
  text?: string
  confirmHash?: string
  saveToMemory?: boolean
  tab?: string
  beforeCreatedAt?: number
  beforeInstanceUid?: string
  limit?: number
  waitMillis?: number
}

/**
 * Isolated TaskProtocol / Conversational Form session proxy for desktop, web.jiwo.cc,
 * and desktop miniapp-host Arko floating windows.
 * SECURITY: Strictly forwards to /api/v1/tasks/sessions/* without main-chat session_id,
 * companion_screen_context, or client_capabilities so the memory firewall & Consent Air-Gap remain intact.
 */
export async function arkoTaskSession(
  host: ArkoServiceHost,
  input: ArkoTaskSessionInput,
  signal?: AbortSignal,
): Promise<Record<string, unknown>> {
  const session = await host.runtime.requireSession()
  if (
    typeof input.expectedUserId === 'number' &&
    Number.isSafeInteger(input.expectedUserId) &&
    input.expectedUserId > 0 &&
    session.userId !== input.expectedUserId
  ) {
    throw new ArkmePluginError('arko-account-changed', '账号已切换，请重新操作', false, 409)
  }

  const codePattern = /^[A-Za-z0-9_-]{6,32}$/
  switch (input.action) {
    case 'meta': {
      const code = (input.shareCode || '').trim()
      if (!codePattern.test(code)) {
        throw new ArkmePluginError('invalid-task-code', '表单分享码格式无效', false, 400)
      }
      return await host.runtime.authenticatedIntelligentPost<Record<string, unknown>>(
        `/api/public/v1/tasks/${encodeURIComponent(code)}/meta`,
        {},
        session,
        signal,
      )
    }
    case 'startByCode': {
      const code = (input.shareCode || '').trim()
      if (!codePattern.test(code)) {
        throw new ArkmePluginError('invalid-task-code', '表单分享码格式无效', false, 400)
      }
      return await host.runtime.authenticatedIntelligentPost<Record<string, unknown>>(
        '/api/v1/tasks/sessions/start-by-code',
        {
          share_code: code,
          ...(input.respondentMode ? { respondent_mode: input.respondentMode } : {}),
          ...(input.forceRestart ? { force_restart: true } : {}),
        },
        session,
        signal,
      )
    }
    case 'detail': {
      const uid = (input.instanceUid || '').trim()
      if (!uid) throw new ArkmePluginError('invalid-task-instance', '缺少任务实例 ID', false, 400)
      return await host.runtime.authenticatedIntelligentPost<Record<string, unknown>>(
        '/api/v1/tasks/sessions/detail',
        { instance_uid: uid, include_messages: input.includeMessages !== false },
        session,
        signal,
      )
    }
    case 'consent': {
      const uid = (input.instanceUid || '').trim()
      const objId = (input.objectiveId || '').trim()
      if (!uid || !objId) throw new ArkmePluginError('invalid-task-consent', '缺少任务实例或授权项 ID', false, 400)
      return await host.runtime.authenticatedIntelligentPost<Record<string, unknown>>(
        '/api/v1/tasks/sessions/consent',
        {
          instance_uid: uid,
          ...(typeof input.expectedVersion === 'number' ? { expected_version: input.expectedVersion } : {}),
          objective_id: objId,
          committed: input.committed === true,
        },
        session,
        signal,
      )
    }
    case 'privacyIsolate': {
      const uid = (input.instanceUid || '').trim()
      if (!uid) throw new ArkmePluginError('invalid-task-instance', '缺少任务实例 ID', false, 400)
      return await host.runtime.authenticatedIntelligentPost<Record<string, unknown>>(
        '/api/v1/tasks/sessions/privacy/isolate',
        {
          instance_uid: uid,
          ...(typeof input.expectedVersion === 'number' ? { expected_version: input.expectedVersion } : {}),
          isolate: input.isolate === true,
        },
        session,
        signal,
      )
    }
    case 'defer': {
      const uid = (input.instanceUid || '').trim()
      if (!uid) throw new ArkmePluginError('invalid-task-instance', '缺少任务实例 ID', false, 400)
      return await host.runtime.authenticatedIntelligentPost<Record<string, unknown>>(
        '/api/v1/tasks/sessions/defer',
        {
          instance_uid: uid,
          ...(typeof input.expectedVersion === 'number' ? { expected_version: input.expectedVersion } : {}),
        },
        session,
        signal,
      )
    }
    case 'confirmPrepare': {
      const uid = (input.instanceUid || '').trim()
      if (!uid) throw new ArkmePluginError('invalid-task-instance', '缺少任务实例 ID', false, 400)
      return await host.runtime.authenticatedIntelligentPost<Record<string, unknown>>(
        '/api/v1/tasks/sessions/confirm/prepare',
        {
          instance_uid: uid,
          ...(typeof input.expectedVersion === 'number' ? { expected_version: input.expectedVersion } : {}),
        },
        session,
        signal,
      )
    }
    case 'confirmSubmit': {
      const uid = (input.instanceUid || '').trim()
      const hash = (input.confirmHash || '').trim()
      if (!uid || !hash) throw new ArkmePluginError('invalid-task-confirm', '缺少任务实例或确认摘要', false, 400)
      return await host.runtime.authenticatedIntelligentPost<Record<string, unknown>>(
        '/api/v1/tasks/sessions/confirm/submit',
        {
          instance_uid: uid,
          ...(typeof input.expectedVersion === 'number' ? { expected_version: input.expectedVersion } : {}),
          confirm_hash: hash,
          ...(typeof input.saveToMemory === 'boolean' ? { save_to_memory: input.saveToMemory } : {}),
        },
        session,
        signal,
      )
    }
    case 'myList': {
      const safeLimit =
        typeof input.limit === 'number' && Number.isFinite(input.limit) && input.limit > 0
          ? Math.min(50, Math.max(1, Math.trunc(input.limit)))
          : undefined
      return await host.runtime.authenticatedIntelligentPost<Record<string, unknown>>(
        '/api/v1/tasks/sessions/my-list',
        {
          ...(input.tab ? { tab: input.tab } : {}),
          ...(typeof input.beforeCreatedAt === 'number' && input.beforeCreatedAt > 0
            ? { before_created_at: input.beforeCreatedAt }
            : {}),
          ...(input.beforeInstanceUid ? { before_instance_uid: input.beforeInstanceUid } : {}),
          ...(safeLimit !== undefined ? { limit: safeLimit } : {}),
        },
        session,
        signal,
      )
    }
    case 'mySubmission': {
      const uid = (input.instanceUid || '').trim()
      const subUid = (input.submissionUid || '').trim()
      if (!uid && !subUid) throw new ArkmePluginError('invalid-task-submission', '缺少记录标识', false, 400)
      return await host.runtime.authenticatedIntelligentPost<Record<string, unknown>>(
        '/api/v1/tasks/sessions/my-submission',
        {
          ...(uid ? { instance_uid: uid } : {}),
          ...(subUid ? { submission_uid: subUid } : {}),
        },
        session,
        signal,
      )
    }
    case 'message': {
      const uid = (input.instanceUid || '').trim()
      const text = (input.text || '').trim()
      if (!uid || !text) {
        throw new ArkmePluginError('invalid-task-message', '请输入任务消息内容', false, 400)
      }
      const timezone =
        typeof Intl !== 'undefined'
          ? Intl.DateTimeFormat().resolvedOptions().timeZone || 'Asia/Shanghai'
          : 'Asia/Shanghai'
      const accepted = await host.runtime.authenticatedIntelligentPost<Record<string, unknown>>(
        '/api/v1/tasks/sessions/message',
        {
          instance_uid: uid,
          text,
          timezone,
          client_turn_uid: randomUUID(),
          client_context: {
            platform: process.platform === 'win32' ? 'windows' : process.platform === 'linux' ? 'linux' : 'macos',
            form_factor: 'desktop',
            runtime_flavor: 'desktop_dsh',
          },
        },
        session,
        signal,
      )
      const sessionId = numberValue(accepted.session_id)
      const userMsgId = numberValue(accepted.user_msg_id)
      const assistantMsgId = numberValue(accepted.assistant_msg_id)
      const runUid = stringValue(accepted.run_uid).trim()
      if (
        !Number.isSafeInteger(sessionId) || sessionId <= 0 ||
        !Number.isSafeInteger(userMsgId) || userMsgId <= 0 ||
        !Number.isSafeInteger(assistantMsgId) || assistantMsgId <= 0
      ) {
        throw new ArkmePluginError('task-message-contract-invalid', '任务消息响应不完整', true, 502)
      }
      const safeWaitMs =
        typeof input.waitMillis === 'number' && Number.isFinite(input.waitMillis)
          ? Math.min(55_000, Math.max(1_000, Math.trunc(input.waitMillis)))
          : 55_000
      let events: { events: string[]; timedOut: boolean }
      try {
        events = await host.authenticatedIntelligentSseEvents(
          '/api/v1/qa/stream-v2',
          { session_id: sessionId, user_msg_id: userMsgId, assistant_msg_id: assistantMsgId },
          safeWaitMs,
          session,
          signal,
        )
      } catch (error) {
        if (error instanceof ArkmePluginError && error.code === 'arko-stream-cancelled') throw error
        events = { events: [], timedOut: true }
      }
      const projected = host.projectArkoStreamEvents({
        sessionId,
        userMsgId,
        assistantMsgId,
        runUid,
        initialStatus: 'queued',
        events: events.events,
        timedOut: events.timedOut,
        userId: session.userId,
      })
      return {
        text: projected.text,
        status: projected.status,
        errorMessage: projected.errorMessage,
        sessionId,
        userMsgId,
        assistantMsgId,
        runUid,
        instance: accepted.instance,
        progress: accepted.progress,
        privacy_bar: accepted.privacy_bar,
      }
    }
  }
}
