import { randomUUID } from 'node:crypto'
import type { ArkmeSessionCredentials } from '../keychain-store.js'
import type {
  ArkmeBotConversation,
  ArkmeBotConversationMessage,
  ArkmeBotConversationReadResult,
  ArkmeBotConversationSendResult,
  ArkmeBotNotificationPreference,
  ArkmeRecordCaptureContext,
  ArkmeSourceReadResult,
} from '../types.js'
import type { TeamRepresentationSelection } from '../team-group-contract.js'
import { patchChatPolicy } from './chat-policy.js'
import { ArkmePluginError, objectValue, stringValue } from './service.js'
import type { ArkmeSourceRefPayload } from './source-service.js'
import { type ChatServiceCore, chatRecordOwnerUserId, listValue, numberValue } from './chat-service/shared.js'

export interface DirectBotConversationHost extends ChatServiceCore {
  advanceChatReadCursor(
    sourceRef: string,
    chatSessionUid: string,
    readSequence: number,
    session: ArkmeSessionCredentials,
    signal?: AbortSignal,
    identity?: { readAt: number; ackId: string },
  ): Promise<ArkmeSourceReadResult>
  postChatTextRecord(
    chatSessionUid: string,
    text: string,
    recordUid: string,
    relationUid: string,
    sendAtMillis: number,
    session: ArkmeSessionCredentials,
    signal?: AbortSignal,
    options?: {
      representation?: TeamRepresentationSelection
      speakAsPersonal?: boolean
      sendAtMillis?: number
      agentAuthored?: boolean
      recordDurationMillis?: number
      captureContext?: ArkmeRecordCaptureContext
      initialAiPolish?: Record<string, unknown>
      contentPayload?: Record<string, unknown>
      source?: ArkmeSourceRefPayload
    },
  ): Promise<Record<string, unknown>>
}

export async function readDirectBotConversation(
  host: DirectBotConversationHost,
  botId: string,
  chatSessionUid: string,
  options: { signal?: AbortSignal } = {},
): Promise<ArkmeBotConversation> {
  const normalizedBotId = botId.trim()
  const normalizedSessionUid = chatSessionUid.trim()
  if (normalizedBotId === '' || normalizedSessionUid === '') {
    throw new ArkmePluginError('bot-chat-target-invalid', 'Bot Chat 会话目标无效', false, 400)
  }
  const session = await host.runtime.requireSession()
  const data = await host.runtime.authenticatedChatPost<Record<string, unknown>>(
    '/api/v1/chat/timeline/page',
    { chat_session_uid: normalizedSessionUid, before_seq: 0, limit: 100 },
    session,
    options.signal,
    {
      lane: 'interactive-read',
      key: `bot-timeline:${normalizedSessionUid}`,
      failureCooldownMs: 2_000,
    },
  )
  if (stringValue(data.chat_session_uid).trim() !== normalizedSessionUid) {
    throw new ArkmePluginError('bot-chat-timeline-contract-invalid', 'Bot Chat 时间线返回了不匹配的会话', true, 502)
  }
  const projected: Array<ArkmeBotConversationMessage & { sequence: number }> = []
  let latestSequence = 0
  for (const raw of listValue(data.items)) {
    const item = objectValue(raw)
    const relation = objectValue(item.relation)
    const record = objectValue(item.record)
    const payload = objectValue(record.payload)
    const relationUid = stringValue(relation.rel_uid).trim()
    const recordUid = stringValue(relation.record_uid).trim()
    const hydratedRecordUid = stringValue(payload.record_uid).trim()
    const sequence = Math.trunc(numberValue(relation.seq))
    const actorKind = Math.trunc(numberValue(relation.sender_actor_kind))
    const senderUserId = Math.trunc(numberValue(relation.sender_user_id))
    const senderBotUid = stringValue(relation.sender_bot_uid).trim()
    const userActor = actorKind === 1 && senderUserId === session.userId && senderBotUid === ''
    const botActor = actorKind === 2 && senderBotUid === normalizedBotId
    if (relationUid === '' || recordUid === ''
      || (hydratedRecordUid !== '' && hydratedRecordUid !== recordUid)
      || !Number.isSafeInteger(sequence) || sequence <= 0
      || (!userActor && !botActor)) {
      throw new ArkmePluginError('bot-chat-timeline-contract-invalid', 'Bot Chat 时间线包含无效消息身份', true, 502)
    }
    latestSequence = Math.max(latestSequence, sequence)
    if (numberValue(record.status) !== 1) continue
    const botMediaRefresh = recordUid !== '' && relationUid !== '' && senderUserId !== 0
      ? { kind: 'chat' as const, chatSessionUid: normalizedSessionUid, recordUid, recordOwnerUserId: chatRecordOwnerUserId(relation, record, payload, senderUserId), relationUid }
      : undefined
    const contentBlocks = host.media.richContentBlocks(item, session.userId, [], undefined, botMediaRefresh)
    const role = userActor ? 'user' as const : 'assistant' as const
    const textContent = stringValue(payload.text_content)
    const createdAtMillis = Math.max(0, Math.trunc(numberValue(relation.attach_at ?? payload.send_at)))
    const action = await host.messageActions?.chatBotMessage({
      userId: session.userId,
      chatSessionUid: normalizedSessionUid,
      relationUid,
      recordUid,
      messageIdentity: relationUid,
      role,
      textContent,
      createdAtMillis,
      sequence,
      senderUserId,
      senderName: userActor ? '我' : 'Bot',
    })
    projected.push({
      messageId: relationUid,
      recordUid,
      role,
      content: textContent,
      status: 'sent',
      createdAtMillis,
      attachments: contentBlocks.map(block => ({
        kind: block.kind,
        fileName: block.fileName,
        mimeType: block.mimeType,
        size: block.size,
        durationMillis: Math.max(0, Math.trunc((block.durationSec ?? 0) * 1_000)),
        width: 0,
        height: 0,
        sortOrder: block.sortOrder,
      })),
      ...(action === undefined ? {} : action),
      sequence,
    })
  }
  projected.sort((left, right) => left.sequence - right.sequence
    || left.createdAtMillis - right.createdAtMillis
    || left.messageId.localeCompare(right.messageId))
  const seenRelationUids = new Set<string>()
  const messages: ArkmeBotConversationMessage[] = []
  for (const item of projected) {
    if (seenRelationUids.has(item.messageId)) continue
    seenRelationUids.add(item.messageId)
    const { sequence: _sequence, ...message } = item
    messages.push(message)
  }
  return { messages, ...(latestSequence > 0 ? { latestSequence } : {}) }
}

export async function sendDirectBotText(
  host: DirectBotConversationHost,
  chatSessionUid: string,
  contentInput: string,
  options: { signal?: AbortSignal } = {},
): Promise<ArkmeBotConversationSendResult> {
  const chatSessionUidValue = chatSessionUid.trim()
  const content = contentInput.trim()
  if (chatSessionUidValue === '' || content === '' || content.length > host.runtime.config.maxTextLength) {
    throw new ArkmePluginError('bot-conversation-content-invalid', 'Bot 消息为空或超过长度限制', false, 400)
  }
  const session = await host.runtime.requireSession()
  const recordUid = randomUUID()
  const relationUid = randomUUID()
  const sendAtMillis = Date.now()
  let result: Record<string, unknown>
  try {
    result = await host.postChatTextRecord(
      chatSessionUidValue, content, recordUid, relationUid, sendAtMillis, session, options.signal,
    )
  } catch (error) {
    if (error instanceof ArkmePluginError && (
      error.retryable || ['arkme-network-error', 'arkme-timeout', 'arkme-response-invalid'].includes(error.code)
    )) {
      throw new ArkmePluginError(
        'bot-conversation-send-outcome-unknown',
        '消息发送结果未知，请刷新会话确认；不会自动重试',
        false,
        409,
        { cause: error },
      )
    }
    throw error
  }
  const responseSessionUid = stringValue(result.chat_session_uid).trim()
  const responseRecordUid = stringValue(result.record_uid).trim()
  const responseRelationUid = stringValue(result.rel_uid).trim()
  const sequence = Math.trunc(numberValue(result.seq))
  if (responseSessionUid !== chatSessionUidValue || responseRecordUid !== recordUid
    || responseRelationUid !== relationUid || !Number.isSafeInteger(sequence) || sequence <= 0) {
    throw new ArkmePluginError(
      'bot-conversation-send-outcome-unknown',
      '消息可能已发送，但服务端确认不完整；请刷新会话确认',
      false,
      409,
    )
  }
  host.realtime.scheduleChatSessionProjection(chatSessionUidValue, sequence)
  return {
    userMessage: {
      messageId: responseRelationUid,
      recordUid: responseRecordUid,
      role: 'user',
      content,
      status: 'sent',
      createdAtMillis: sendAtMillis,
      attachments: [],
    },
    botMessages: [],
    status: 'ok',
  }
}

export async function directBotNotificationPreference(
  host: DirectBotConversationHost,
  chatSessionUid: string,
  options: { signal?: AbortSignal } = {},
): Promise<ArkmeBotNotificationPreference> {
  const { policy } = await directBotPolicy(host, chatSessionUid, options.signal)
  return { muted: numberValue(policy.mute_state) === 2 || numberValue(policy.notify_state) === 2 }
}

export async function updateDirectBotNotificationPreference(
  host: DirectBotConversationHost,
  chatSessionUid: string,
  muted: boolean,
  options: { signal?: AbortSignal } = {},
): Promise<ArkmeBotNotificationPreference> {
  const sessionUid = chatSessionUid.trim()
  if (sessionUid === '') throw new ArkmePluginError('bot-chat-target-invalid', 'Bot Chat 会话目标无效', false, 400)
  const session = await host.runtime.requireSession()
  const updated = await patchChatPolicy(host.runtime, session, sessionUid, { mute_state: muted ? 2 : 1, notify_state: muted ? 2 : 1 }, options.signal)
  host.source.applyConfirmedChatPolicy(updated)
  void host.realtime.refreshAttentionSummary()
  return { muted }
}

export async function markDirectBotRead(
  host: DirectBotConversationHost,
  chatSessionUid: string,
  readSequence: number,
  options: { signal?: AbortSignal } = {},
): Promise<ArkmeBotConversationReadResult> {
  const sessionUid = chatSessionUid.trim()
  if (sessionUid === '') throw new ArkmePluginError('bot-chat-target-invalid', 'Bot Chat 会话目标无效', false, 400)
  const session = await host.runtime.requireSession()
  const sourceRef = await host.source.sealSourceRef(session.userId, 'private_chat', sessionUid, 'Bot')
  const result = await host.advanceChatReadCursor(sourceRef, sessionUid, readSequence, session, options.signal)
  return { effectiveReadSequence: result.effectiveReadSequence, unreadCount: result.unreadCount }
}

export async function directBotPolicy(
  host: DirectBotConversationHost,
  chatSessionUid: string,
  signal?: AbortSignal,
): Promise<{ session: ArkmeSessionCredentials; sessionUid: string; policy: Record<string, unknown> }> {
  const sessionUid = chatSessionUid.trim()
  if (sessionUid === '') throw new ArkmePluginError('bot-chat-target-invalid', 'Bot Chat 会话目标无效', false, 400)
  const session = await host.runtime.requireSession()
  const data = await host.runtime.authenticatedChatPost<Record<string, unknown>>(
    '/api/v1/chats/policy/get', { chat_session_uid: sessionUid }, session, signal,
  )
  const policy = data
  const updateAt = numberValue(policy.update_at)
  if (stringValue(policy.chat_session_uid).trim() !== sessionUid
    || numberValue(policy.user_id) !== session.userId
    || !['show_in_home_state', 'privacy_state', 'mute_state', 'pin_state', 'notify_state', 'status']
      .every(key => Number.isSafeInteger(numberValue(policy[key])) && numberValue(policy[key]) > 0)
    || !Number.isSafeInteger(updateAt) || updateAt <= 0 || updateAt >= Number.MAX_SAFE_INTEGER) {
    throw new ArkmePluginError('bot-chat-policy-contract-invalid', 'Bot Chat 通知策略响应不完整', true, 502)
  }
  return { session, sessionUid, policy }
}
