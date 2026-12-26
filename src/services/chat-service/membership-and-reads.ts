// PARITY_SPEC: docs/feature-parity/group-anti-spam-governance.md
import type { TeamRepresentationSelection } from '../../team-group-contract.js'
import { commonGroupChanges } from '../common-group-service.js'
import { sealPersonSourcesCursor, openPersonSourcesCursor, type PersonRecordSourcesPage, type PersonSourcesCursor } from '../../person-records.js'
import type { ArkmeTimelineMemberJoinEvent } from '../../unified-chat-timeline.js'
import { recordOwnerId, type RecordOwnerId } from '../../record-owner-id.js'
import { patchChatPolicy, readChatPolicy } from '../chat-policy.js'
import { invalidatesMemberSnapshot } from '../../member-directory.js'
import { ARKME_GROUP_MEMBER_PRESENCE_MAX_TARGETS, ARKME_PRESENCE_BATCH_CHUNK_SIZE, isArkmePresenceDisplayModeActive, parseArkmeCounterpartPresence } from '../../presence.js'
import { arkmeRecordTextFormat } from '../../markdown.js'
import { createHmac, randomUUID, timingSafeEqual } from 'node:crypto'
import type { ArkmeSessionCredentials } from '../../keychain-store.js'
import type { ArkmeChatNotificationResult, ArkmeConversationMemberItem, ArkmeConversationMemberList, ArkmeConversationMemberPage, ArkmeConversationMemberPresentation, ArkmeConversationMemberCache, ArkmeConversationMemberRecordMode, ArkmeConversationMemberRecordPage, ArkmeBotConversation, ArkmeBotConversationMessage, ArkmeBotConversationReadResult, ArkmeBotConversationSendResult, ArkmeBotNotificationPreference, ArkmeGroupMemberPresenceBatch, ArkmeGroupJoinRestrictionMutationResult, ArkmeGroupJoinRestrictionPage, ArkmeGroupSelfNickname, ArkmeGroupMemberRemoveResult, ArkmeGroupMemberRole, ArkmeMessageReadReceiptDetail, ArkmeMessageReadReceiptQueryItem, ArkmeMessageReadReceiptSummary, ArkmeMessageReadReceiptSummaryList, ArkmeOfficialAuthorProfile, ArkmeOpenPrivateChatResult, ArkmeRecordCaptureContext, ArkmeSourceItem, ArkmeSourceReadResult, ArkmeTimelineItem } from '../../types.js'
import { ARKME_MESSAGE_READ_RECEIPT_MAX_ITEMS } from '../../types.js'
import { ProfileService } from '../profile-service.js'
import { ArkmePluginError, objectValue, stringValue } from '../service.js'
import type { ArkmePrivateChatViewerLabel, ArkmeSourceRefPayload } from '../source-service.js'
import { type ChatServiceCore, type ArkmeChatMemberRefPayload, type ArkmeJoinRestrictionCursorPayload, type ArkmeMessageActionRefPayload, type ChatMemberProjectionOptions, OFFICIAL_AUTHOR_FALLBACK_DISPLAY_NAME, OFFICIAL_AUTHOR_USER_ID, type OfficialAuthorPrivateChatCreateResult, booleanValue, chatMemberRole, chatMemberStatus, chatRecordOwnerUserId, decodeOpaqueJson, encodeOpaqueJson, firstJoinDisplayName, firstUsableChatMemberName, integerLikeValue, listValue, memberJoinSource, normalizedJoinTimestamp, numberValue, parsedObject, projectArkmeConversationMemberJoinEvents, projectChatMemberDisplayNames, projectChatMemberMentionDisplayNames, resolveChatMemberDisplayNames, sourceChatPost } from './shared.js'

export interface MembershipAndReadsHost extends ChatServiceCore {
  advanceChatReadCursor(sourceRef: string, chatSessionUid: string, readSequence: number, session: ArkmeSessionCredentials, signal?: AbortSignal, identity?: { readAt: number; ackId: string }): Promise<ArkmeSourceReadResult>
  memberRead(session: ArkmeSessionCredentials, source: ArkmeSourceRefPayload, path: string, body: Record<string, unknown>, signal?: AbortSignal, cacheMs?: number): Promise<Record<string, unknown>>
  messageActionRefPayload(input: {
    sourceKind: 'chat_relation' | 'record'
    userId: number
    sourceOwnerRef: string
    audienceKey?:string
    chatSessionUid: string
    relationUid: string
    recordOwnerUserId: RecordOwnerId
    recordUid: string
    senderUserId: RecordOwnerId
    senderName: string
    title: string
    textContent: string
    textFormat?: 'plain' | 'markdown'
    sendAtMillis: number
    templateKind: number
    displayKind: number
    sourceSequence?: number
    contentBlocks?: ArkmeTimelineItem['contentBlocks']
    archiveRevision?: number
  }): ArkmeMessageActionRefPayload
  openChatMemberRef(memberRef: string, expectedViewerUserId: number, expectedChatSessionUid: string, signingKey?: string): Promise<ArkmeChatMemberRefPayload>
  openJoinRestrictionCursor(cursor: string, expectedUserId: number, expectedChatSessionUid: string): Promise<ArkmeJoinRestrictionCursorPayload>
  openPrivateChatFromUser(peerUserId: RecordOwnerId, options?: { presentationDisplayName?: string; expectedViewerUserId?: number; signal?: AbortSignal }): Promise<ArkmeOpenPrivateChatResult>
  openSignedOpaquePayload(reference: string, prefix: string, code: string, message: string): Promise<Record<string, unknown>>
  pageSourceMembers(sourceRef: string, options?: { cursor?: string; limit?: number; signal?: AbortSignal }): Promise<ArkmeConversationMemberPage>
  personRecordsPage(sourceRef: string, memberRef: string, options?: { cursor?: string; limit?: number; knownEventRefs?: readonly string[]; validateOnly?: boolean; signal?: AbortSignal }): Promise<import('../../person-records.js').PersonRecordsPage>
  postChatTextRecord(chatSessionUid: string, text: string, recordUid: string, relationUid: string, sendAtMillis: number, session: ArkmeSessionCredentials, signal?: AbortSignal, options?: {
      representation?: TeamRepresentationSelection; speakAsPersonal?: boolean; sendAtMillis?: number; agentAuthored?: boolean
      recordDurationMillis?: number
      captureContext?: ArkmeRecordCaptureContext
      initialAiPolish?: Record<string, unknown>
      contentPayload?: Record<string, unknown>
      source?: ArkmeSourceRefPayload
    }): Promise<Record<string, unknown>>
  projectChatTimelineItems(rawItems: unknown[], source: ArkmeSourceRefPayload, session: ArkmeSessionCredentials, signal?: AbortSignal, options?: { basicPresentation?: boolean; deferHumanAvatars?: boolean; deferBotProfiles?: boolean }): Promise<ArkmeTimelineItem[]>
  rawChatMembers(source: ArkmeSourceRefPayload, activeOnly: boolean, session: ArkmeSessionCredentials, signal?: AbortSignal): Promise<Record<string, unknown>[]>
  sealChatHumanMentionRef(viewerUserId: number, chatSessionUid: string, targetUserId: number, displayNameSnapshot: string): Promise<string>
  sealChatMemberRef(viewerUserId: number, chatSessionUid: string, targetUserId: RecordOwnerId, signingKey?: string): Promise<string>
  sealJoinRestrictionCursor(payload: ArkmeJoinRestrictionCursorPayload): Promise<string>
  sealMessageActionRef(payload: ArkmeMessageActionRefPayload, signingKey: string): string
  sourceMembersPresentation(sourceRef: string, memberRefs: readonly string[], options?: { signal?: AbortSignal }): Promise<ArkmeConversationMemberPresentation>
}

export async function readDirectBotConversation(host: MembershipAndReadsHost, botId: string, chatSessionUid: string, options: { signal?: AbortSignal } = {}): Promise<ArkmeBotConversation> {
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

export async function sendDirectBotText(host: MembershipAndReadsHost, chatSessionUid: string, contentInput: string, options: { signal?: AbortSignal } = {}): Promise<ArkmeBotConversationSendResult> {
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

export async function conversationNotification(host: MembershipAndReadsHost, sourceRef: string, enabled?: boolean, signal?: AbortSignal): Promise<ArkmeChatNotificationResult> {
    const session = await host.runtime.requireSession()
    const target = await host.source.openSourceRef(sourceRef, session.userId)
    if (target.kind !== 'private_chat' && target.kind !== 'group_chat') {
      throw new ArkmePluginError('chat-policy-source-invalid', '仅支持私聊和群聊的消息免打扰', false, 400)
    }
    const policy = enabled === undefined
      ? await readChatPolicy(host.runtime, session, target.ownerRef, signal)
      : await patchChatPolicy(host.runtime, session, target.ownerRef, {
        mute_state: enabled ? 2 : 1, notify_state: enabled ? 2 : 1,
      }, signal)
    // Project only these policy fields; never replace messages, unread cursors or the directory row.
    host.source.applyConfirmedChatPolicy(policy)
    if (enabled !== undefined) void host.realtime.refreshAttentionSummary()
    return { messageDnd: policy.mute_state === 2 || policy.notify_state === 2,
      chatNotificationPolicyUpdatedAtMillis: policy.update_at }
  }

export async function directBotNotificationPreference(host: MembershipAndReadsHost, chatSessionUid: string, options: { signal?: AbortSignal } = {}): Promise<ArkmeBotNotificationPreference> {
    const { policy } = await directBotPolicy(host, chatSessionUid, options.signal)
    return { muted: numberValue(policy.mute_state) === 2 || numberValue(policy.notify_state) === 2 }
  }

export async function updateDirectBotNotificationPreference(host: MembershipAndReadsHost, chatSessionUid: string, muted: boolean, options: { signal?: AbortSignal } = {}): Promise<ArkmeBotNotificationPreference> {
    const sessionUid = chatSessionUid.trim()
    if (sessionUid === '') throw new ArkmePluginError('bot-chat-target-invalid', 'Bot Chat 会话目标无效', false, 400)
    const session = await host.runtime.requireSession()
    const updated = await patchChatPolicy(host.runtime, session, sessionUid, { mute_state: muted ? 2 : 1, notify_state: muted ? 2 : 1 }, options.signal)
    host.source.applyConfirmedChatPolicy(updated)
    void host.realtime.refreshAttentionSummary()
    return { muted }
  }

export async function markDirectBotRead(host: MembershipAndReadsHost, chatSessionUid: string, readSequence: number, options: { signal?: AbortSignal } = {}): Promise<ArkmeBotConversationReadResult> {
    const sessionUid = chatSessionUid.trim()
    if (sessionUid === '') throw new ArkmePluginError('bot-chat-target-invalid', 'Bot Chat 会话目标无效', false, 400)
    const session = await host.runtime.requireSession()
    const sourceRef = await host.source.sealSourceRef(session.userId, 'private_chat', sessionUid, 'Bot')
    const result = await host.advanceChatReadCursor(sourceRef, sessionUid, readSequence, session, options.signal)
    return { effectiveReadSequence: result.effectiveReadSequence, unreadCount: result.unreadCount }
  }

export async function directBotPolicy(host: MembershipAndReadsHost, chatSessionUid: string, signal?: AbortSignal): Promise<{ session: ArkmeSessionCredentials; sessionUid: string; policy: Record<string, unknown> }> {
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

export function memberCacheScope(host: MembershipAndReadsHost, source:ArkmeSourceRefPayload): Promise<string> {
    return source.groupDelegation ? host.source.sourceScopeKey(source) : Promise.resolve(source.ownerRef)
  }

export async function cachedSourceMembers(host: MembershipAndReadsHost, sourceRef: string, signal?: AbortSignal): Promise<ArkmeConversationMemberCache | undefined> {
    signal?.throwIfAborted()
    const session = await host.runtime.requireSession()
    const source = await requireReadReceiptChatSource(host, sourceRef, session.userId)
    if(source.groupDelegation)await host.source.authorizeGroupDelegation(source,session,signal)
    const cached = await host.runtime.stateStore.cachedConversationMembers?.(session.userId, await memberCacheScope(host, source)).catch(() => undefined)
    signal?.throwIfAborted()
    if (cached === undefined) return undefined
    const invalid: string[] = []
    for (const member of cached.items) {
      signal?.throwIfAborted()
      try { await host.openChatMemberRef(member.memberRef, session.userId, source.ownerRef) }
      catch (error) {
        if (!(error instanceof ArkmePluginError)) return undefined
        invalid.push(member.memberRef)
      }
    }
    signal?.throwIfAborted()
    if (invalid.length === 0) { if(source.groupDelegation)await host.source.authorizeGroupDelegation(source,session,signal); return cached }
    await host.runtime.stateStore.forgetCachedMembers?.(session.userId, await memberCacheScope(host, source), invalid).catch(() => undefined)
    return undefined
  }

/** Read-only human candidates for team management, not group invitations. */
export async function teamMemberCandidates(host: MembershipAndReadsHost, sourceRef: string, options: { cursor?: string; signal?: AbortSignal } = {}): Promise<import('../../team-member-add-contract.js').TeamMemberCandidateSourcePage> {
    const session = await host.runtime.requireSession()
    const source = await requireReadReceiptChatSource(host, sourceRef, session.userId)
    if (source.kind !== 'group_chat') throw new ArkmePluginError('team-candidate-source-invalid', '请选择群聊', false, 400)
    const page = await host.pageSourceMembers(sourceRef, { ...options, limit: 50 })
    const presentation = page.items.length ? await host.sourceMembersPresentation(sourceRef, page.items.map(item => item.memberRef), options) : undefined
    const resolved = await Promise.all((presentation?.items ?? []).map(async item => ({
      item, userId: (await host.openChatMemberRef(item.memberRef, session.userId, source.ownerRef)).targetUserId,
    })))
    const remarks = await host.source.privateRemarksByUserIds(resolved.map(item => item.userId), options)
    return { items: resolved.flatMap(({ item, userId }) => typeof userId === 'number' ? [{ userId, displayName: remarks.get(userId) || item.displayName,
      nickname: item.memberName || item.displayName, ...(item.avatarRef ? { avatarRef: item.avatarRef } : {}),
    }] : []), hasMore: page.hasMore, ...(page.nextCursor ? { nextCursor: page.nextCursor } : {}) }
  }

export async function pageSourceMembers(host: MembershipAndReadsHost, sourceRef: string, options: { cursor?: string; limit?: number; signal?: AbortSignal } = {}): Promise<ArkmeConversationMemberPage> {
    options.signal?.throwIfAborted()
    const session = await host.runtime.requireSession()
    const cacheEpoch = host.runtime.memberCacheEpoch?.() ?? 0
    const source = await requireReadReceiptChatSource(host, sourceRef, session.userId)
    const limit = options.limit ?? 50
    if (!Number.isSafeInteger(limit) || limit < 1 || limit > 100) throw new ArkmePluginError('member-page-invalid', '成员分页大小必须为 1 至 100', false, 400)
    const after = options.cursor === undefined ? 0 : await openMemberPageCursor(host, options.cursor, session.userId, source.ownerRef)
    const data = await host.memberRead(session, source, '/api/v1/chats/members/page', {
      chat_session_uid: source.ownerRef, after_user_id: after, limit, active_only: false,
    }, options.signal)
    options.signal?.throwIfAborted()
    const raw = listValue(data.items).map(objectValue)
    const ids = raw.map(item => recordOwnerId(item.user_id))
    const next = recordOwnerId(data.next_user_id)
    const selfRole = chatMemberRole(data.self_role)
    const validSelf = source.groupDelegation
      ? data.access_kind === 'team_delegation' && data.self_role == null
      : selfRole !== 'unknown'
    if (stringValue(data.chat_session_uid) !== source.ownerRef || !Array.isArray(data.items) || typeof data.has_more !== 'boolean' || !validSelf
      || raw.some(item => chatMemberStatus(item.status) === 'unknown')
      || raw.length > limit || ids.some((id, index) => !id || BigInt(id) <= BigInt(index === 0 ? after : ids[index - 1]!))
      || (data.has_more && (raw.length === 0 || next !== ids.at(-1)))) {
      throw new ArkmePluginError('member-page-invalid-response', '成员分页响应无效', true, 502)
    }
    const active = raw.filter(item => chatMemberStatus(item.status) === 'active')
    const items = await projectChatMembers(host, source.ownerRef, active, session, {
      includeViewerLabels: false, includeHumanMentionRefs: false, basicOnly: true,
      ...(options.signal === undefined ? {} : { signal: options.signal }),
    })
    const removedMemberRefs = await Promise.all(raw.filter(item => chatMemberStatus(item.status) !== 'active')
      .map(item => host.sealChatMemberRef(session.userId, source.ownerRef, recordOwnerId(item.user_id))))
    const signingKey = await host.runtime.stateStore.uniqueCode()
    const joinEvents = source.kind === 'group_chat' && host.runtime.config.chatMemberJoinEventsEnabled !== false
      ? await projectArkmeConversationMemberJoinEvents(raw, {
          viewerUserId: session.userId,
          memberRefForUserId: async id => await host.sealChatMemberRef(session.userId, source.ownerRef, id),
          eventIdForStableKey: async stableKey => `arkme-chat-join-v1.${createHmac('sha256', signingKey).update(`${session.userId}|${source.ownerRef}|${stableKey}`).digest('base64url')}`,
        }) : []
    const page: ArkmeConversationMemberPage = {
      kind: 'membership', selfRole, source: await host.source.sourceItem(source),
      items: items.map(({ memberRef, role, status, isSelf, isOwner, joinedAtMillis, memberName }) => ({ memberRef, role, status, isSelf, isOwner, joinedAtMillis, ...(memberName === undefined ? {} : { memberName }) })),
      removedMemberRefs, hasMore: data.has_more, joinEvents,
      ...(data.has_more ? { nextCursor: await sealMemberPageCursor(host, session.userId, source.ownerRef, next) } : {}),
    }
    if (!options.signal?.aborted && cacheEpoch === (host.runtime.memberCacheEpoch?.() ?? 0)) await host.runtime.stateStore.mergeConversationMembers?.(session.userId, await memberCacheScope(host, source), page).catch(() => undefined)
    return page
  }

export async function sourceMembersPresentation(host: MembershipAndReadsHost, sourceRef: string, memberRefs: readonly string[], options: { signal?: AbortSignal } = {}): Promise<ArkmeConversationMemberPresentation> {
    options.signal?.throwIfAborted()
    const session = await host.runtime.requireSession()
    const cacheEpoch = host.runtime.memberCacheEpoch?.() ?? 0
    const source = await requireReadReceiptChatSource(host, sourceRef, session.userId)
    if (memberRefs.length < 1 || memberRefs.length > 50 || new Set(memberRefs).size !== memberRefs.length) {
      throw new ArkmePluginError('member-presentation-invalid', '每次需要 1 至 50 个不同成员引用', false, 400)
    }
    const references = await Promise.all(memberRefs.map(ref => host.openChatMemberRef(ref, session.userId, source.ownerRef)))
    const ids = references.map(ref => ref.targetUserId)
    const data = await host.memberRead(session, source, '/api/v1/chats/members/by-user-ids', {
      chat_session_uid: source.ownerRef, user_ids: ids, active_only: true, include_stats: true,
    }, options.signal)
    options.signal?.throwIfAborted()
    const raw = listValue(data.items).map(objectValue)
    const returnedIds = raw.map(item => recordOwnerId(item.user_id))
    if (stringValue(data.chat_session_uid) !== source.ownerRef || !Array.isArray(data.items) || raw.length > ids.length || new Set(returnedIds).size !== raw.length
      || returnedIds.some(id => !ids.includes(id)) || raw.some(item => chatMemberStatus(item.status) !== 'active')) {
      throw new ArkmePluginError('member-presentation-invalid-response', '成员资料响应无效', true, 502)
    }
    const profiles = await host.profile.publicProfileSummariesByUserIds(returnedIds.filter((id):id is number => typeof id === 'number'), session, options.signal).catch(error => {
      if (options.signal?.aborted) throw error
      return new Map()
    })
    const items = await projectChatMembers(host, source.ownerRef, raw, session, {
      includeViewerLabels: false, includeHumanMentionRefs: source.kind === 'group_chat', profiles,
      ...(options.signal === undefined ? {} : { signal: options.signal }),
    })
    options.signal?.throwIfAborted()
    const unavailableProfileMemberRefs = await Promise.all(returnedIds.filter(id => typeof id !== 'number' || !profiles.has(id)).map(id => host.sealChatMemberRef(session.userId, source.ownerRef, id)))
    const result: ArkmeConversationMemberPresentation = {
      kind: 'presentation', source: await host.source.sourceItem(source), items,
      unavailableProfileMemberRefs,
      removedMemberRefs: memberRefs.filter((_ref, index) => !returnedIds.includes(ids[index]!)),
    }
    if (!options.signal?.aborted && cacheEpoch === (host.runtime.memberCacheEpoch?.() ?? 0)) await host.runtime.stateStore.mergeConversationMembers?.(session.userId, await memberCacheScope(host, source), result).catch(() => undefined)
    return result
  }

/**
   * Ephemeral group-member online/reachability lookup via POST /api/v1/chats/presence/batch-get.
   * Accepts opaque memberRefs only, enforces session+group binding, chunks at <=100 sequentially,
   * short-circuits on display_mode=off, and never writes to SQLite member caches.
   */
export async function sourceMembersPresence(host: MembershipAndReadsHost, sourceRef: string, memberRefs: readonly string[], options: { signal?: AbortSignal } = {}): Promise<ArkmeGroupMemberPresenceBatch> {
    options.signal?.throwIfAborted()
    const session = await host.runtime.requireSession()
    const source = await requireReadReceiptChatSource(host, sourceRef, session.userId)
    if (!Array.isArray(memberRefs) || memberRefs.length < 1 || memberRefs.length > ARKME_GROUP_MEMBER_PRESENCE_MAX_TARGETS) {
      throw new ArkmePluginError(
        'member-presence-invalid',
        `每次需要 1 至 ${String(ARKME_GROUP_MEMBER_PRESENCE_MAX_TARGETS)} 个成员引用`,
        false,
        400,
      )
    }
    if (source.kind !== 'group_chat' || source.groupDelegation) {
      return { displayMode: 'full', items: {}, failedMemberRefs: [] }
    }
    const uniqueRefs: string[] = []
    const seenRefs = new Set<string>()
    for (const ref of memberRefs) {
      if (typeof ref !== 'string' || ref.trim() === '') {
        throw new ArkmePluginError('member-presence-invalid', '成员引用必须为非空字符串', false, 400)
      }
      if (!seenRefs.has(ref)) {
        seenRefs.add(ref)
        uniqueRefs.push(ref)
      }
    }
    const signingKey = await host.runtime.stateStore.uniqueCode()
    const refsByUserId = new Map<number, string[]>()
    const orderedUserIds: number[] = []
    for (const ref of uniqueRefs) {
      options.signal?.throwIfAborted()
      const opened = await host.openChatMemberRef(ref, session.userId, source.ownerRef, signingKey)
      const targetUserId = opened.targetUserId
      if (typeof targetUserId !== 'number' || !Number.isSafeInteger(targetUserId) || targetUserId <= 0) continue
      if (targetUserId === session.userId) continue
      const existing = refsByUserId.get(targetUserId)
      if (existing === undefined) {
        refsByUserId.set(targetUserId, [ref])
        orderedUserIds.push(targetUserId)
      } else {
        existing.push(ref)
      }
    }
    if (orderedUserIds.length === 0) {
      return { displayMode: 'full', items: {}, failedMemberRefs: [] }
    }
    const items: ArkmeGroupMemberPresenceBatch['items'] = {}
    const failedMemberRefs: string[] = []
    let resolvedDisplayMode = 'full'
    let succeededChunks = 0
    let firstError: unknown
    for (let offset = 0; offset < orderedUserIds.length; offset += ARKME_PRESENCE_BATCH_CHUNK_SIZE) {
      options.signal?.throwIfAborted()
      const chunkUserIds = orderedUserIds.slice(offset, offset + ARKME_PRESENCE_BATCH_CHUNK_SIZE)
      const chunkMemberRefs = chunkUserIds.flatMap(uid => refsByUserId.get(uid) ?? [])
      try {
        const data = await host.runtime.authenticatedChatPost<Record<string, unknown>>(
          '/api/v1/chats/presence/batch-get',
          { user_ids: chunkUserIds, chat_session_uid: source.ownerRef },
          session,
          options.signal,
          {
            lane: 'background-read',
            key: `members:presence:${source.ownerRef}:${String(offset)}`,
            failureCooldownMs: 2_000,
            bypassCache: true,
            bypassInFlight: true,
          },
        )
        options.signal?.throwIfAborted()
        succeededChunks += 1
        const displayMode = stringValue(data.display_mode).trim() || 'full'
        resolvedDisplayMode = displayMode
        if (!isArkmePresenceDisplayModeActive(displayMode)) {
          return { displayMode, items: {}, failedMemberRefs: [] }
        }
        for (const rawItem of listValue(data.items)) {
          const entry = objectValue(rawItem)
          const uid = recordOwnerId(entry.user_id)
          if (typeof uid !== 'number') continue
          const parsed = parseArkmeCounterpartPresence(entry)
          if (parsed === undefined) continue
          for (const ref of refsByUserId.get(uid) ?? []) {
            items[ref] = parsed
          }
        }
      } catch (error) {
        if (options.signal?.aborted || (error instanceof Error && error.name === 'AbortError')) throw error
        if (
          invalidatesMemberSnapshot(error)
          || (error instanceof ArkmePluginError && (error.upstreamStatus === 401 || error.upstreamStatus === 403 || error.code === 'auth-required'))
        ) {
          throw error
        }
        if (firstError === undefined) firstError = error
        failedMemberRefs.push(...chunkMemberRefs)
      }
    }
    if (succeededChunks === 0 && firstError !== undefined) throw firstError
    return { displayMode: resolvedDisplayMode, items, failedMemberRefs }
  }

export async function memberRead(host: MembershipAndReadsHost, session: ArkmeSessionCredentials, source: ArkmeSourceRefPayload, path: string, body: Record<string, unknown>, signal?: AbortSignal, cacheMs?: number): Promise<Record<string, unknown>> {
    try {
      return await sourceChatPost(host, source,path, body, session, signal, {
        lane: path.endsWith('/members/page') ? 'interactive-read' : 'background-read', key: `members:${host.runtime.memberCacheEpoch?.() ?? 0}:${path}:${JSON.stringify(body)}`, failureCooldownMs: 2_000,
        ...(cacheMs === undefined ? {} : { cacheMs }),
      })
    } catch (error) {
      if (invalidatesMemberSnapshot(error)) {
        host.runtime.invalidateMemberCache?.()
        await host.runtime.stateStore.clearConversationMembers?.(session.userId, await memberCacheScope(host, source)).catch(() => undefined)
      }
      throw error
    }
  }

export async function sealMemberPageCursor(host: MembershipAndReadsHost, userId: number, group: string, after: RecordOwnerId): Promise<string> {
    const encoded = encodeOpaqueJson({ userId, group, after })
    const signature = createHmac('sha256', await host.runtime.stateStore.uniqueCode()).update(encoded).digest('base64url')
    return `arkme-member-page-v1.${encoded}.${signature}`
  }

export async function openMemberPageCursor(host: MembershipAndReadsHost, cursor: string, userId: number, group: string): Promise<RecordOwnerId> {
    const [prefix, encoded, signature, extra] = cursor.split('.')
    if (cursor.length > 4096 || prefix !== 'arkme-member-page-v1' || !encoded || !signature || extra !== undefined) throw new ArkmePluginError('member-cursor-invalid', '成员分页游标无效', false, 400)
    const expected = createHmac('sha256', await host.runtime.stateStore.uniqueCode()).update(encoded).digest('base64url')
    if (Buffer.byteLength(signature) !== expected.length || !timingSafeEqual(Buffer.from(signature), Buffer.from(expected))) throw new ArkmePluginError('member-cursor-invalid', '成员分页游标无效', false, 400)
    let value: Record<string, unknown>
    try { value = objectValue(decodeOpaqueJson(encoded)) } catch { throw new ArkmePluginError('member-cursor-invalid', '成员分页游标无效', false, 400) }
    if (value.userId !== userId || value.group !== group || !recordOwnerId(value.after)) throw new ArkmePluginError('member-cursor-invalid', '成员分页游标与当前账号或群不匹配', false, 403)
    return recordOwnerId(value.after)
  }

export async function listSourceMembers(host: MembershipAndReadsHost, sourceRef: string, options: { activeOnly?: boolean; signal?: AbortSignal } = {}): Promise<ArkmeConversationMemberList> {
    const session = await host.runtime.requireSession()
    const source = await host.source.openSourceRef(sourceRef, session.userId)
    if (source.kind !== 'group_chat' && source.kind !== 'private_chat') {
      throw new ArkmePluginError('chat-members-source-invalid', '仅支持查看群聊或私聊成员', false)
    }
    const activeOnly = options.activeOnly !== false
    const joinEventsEnabled = source.kind === 'group_chat' && host.runtime.config.chatMemberJoinEventsEnabled !== false
    const rawItems = await host.rawChatMembers(source, joinEventsEnabled ? false : activeOnly, session, options.signal)
    const visibleRawItems = activeOnly
      ? rawItems.filter(item => chatMemberStatus(item.status) === 'active')
      : rawItems
    const members = await projectChatMembers(host, 
      source.ownerRef,
      visibleRawItems,
      session,
      {
        includeViewerLabels: source.kind === 'group_chat',
        includeHumanMentionRefs: source.kind === 'group_chat',
        ...(options.signal === undefined ? {} : { signal: options.signal }),
      },
    )
    const signingKey = joinEventsEnabled ? await host.runtime.stateStore.uniqueCode() : ''
    const joinEvents = joinEventsEnabled
      ? await projectArkmeConversationMemberJoinEvents(rawItems, {
        viewerUserId: session.userId,
        memberRefForUserId: async userId => await host.sealChatMemberRef(session.userId, source.ownerRef, userId),
        eventIdForStableKey: async stableKey => `arkme-chat-join-v1.${createHmac('sha256', signingKey)
          .update(`${String(session.userId)}|${source.ownerRef}|${stableKey}`).digest('base64url')}`,
      })
      : undefined
    const result: ArkmeConversationMemberList = {
      source: await host.source.sourceItem(source),
      items: members,
      total: members.length,
      activeCount: members.filter(item => item.status === 'active').length,
      ...(joinEvents === undefined ? {} : { joinEvents }),
    }
    return result
  }

/** Seal only an owner-authorized article source returned by Record's library. */
export async function articleSearchActionRef(host: MembershipAndReadsHost, raw: Record<string, unknown>, sourceRef: string, signal?: AbortSignal): Promise<string> {
    const session = await host.runtime.requireSession()
    const source = await host.source.openSourceRef(sourceRef, session.userId)
    const share = objectValue(listValue(raw.article_shares)[0])
    const core = objectValue(raw.record_core)
    if(source.groupDelegation) {
      const chat=objectValue(raw.chat_core),occurrence=objectValue(chat.occurrence),owner=recordOwnerId(core.owner_user_id),sender=recordOwnerId(chat.sender_user_id),version=numberValue(core.version)
      if(source.kind!=='group_chat'||chat.chat_session_uid!==source.ownerRef||raw.source_uid!==source.ownerRef||numberValue(raw.source_kind)!==3||!stringValue(occurrence.relation_uid)
        ||!owner||!sender||numberValue(occurrence.sequence)<source.groupDelegation.visibleFromSeq||numberValue(occurrence.approved_record_version)!==version||version<1)throw new ArkmePluginError('long-article-source-invalid','长文群消息来源已变化，请重新搜索',false,403)
      signal?.throwIfAborted()
      return host.sealMessageActionRef(host.messageActionRefPayload({sourceKind:'chat_relation',userId:session.userId,sourceOwnerRef:source.ownerRef,chatSessionUid:source.ownerRef,
        relationUid:stringValue(occurrence.relation_uid),recordOwnerUserId:owner,recordUid:stringValue(raw.record_uid??core.record_uid),senderUserId:sender,senderName:stringValue(core.nickname),title:stringValue(core.title),textContent:stringValue(core.text_content),
        textFormat:arkmeRecordTextFormat(core),sendAtMillis:numberValue(raw.send_at),sourceSequence:numberValue(occurrence.sequence),templateKind:numberValue(core.template_kind),displayKind:numberValue(core.display_kind),audienceKey:await host.source.sourceScopeKey(source)}),await host.runtime.stateStore.uniqueCode())
    }
    if ((source.kind !== 'private_chat' && source.kind !== 'group_chat') || share.chat_session_uid !== source.ownerRef
      || !stringValue(share.relation_uid) || recordOwnerId(share.record_owner_user_id) !== recordOwnerId(core.owner_user_id)) {
      throw new ArkmePluginError('long-article-source-invalid', '长文共享来源无效，请刷新', false, 403)
    }
    signal?.throwIfAborted()
    return host.sealMessageActionRef(host.messageActionRefPayload({ sourceKind: 'chat_relation', userId: session.userId,
      sourceOwnerRef: source.ownerRef, chatSessionUid: source.ownerRef, relationUid: stringValue(share.relation_uid),
      recordOwnerUserId: recordOwnerId(core.owner_user_id), recordUid: stringValue(raw.record_uid), senderUserId: recordOwnerId(share.sender_user_id),
      senderName: stringValue(core.nickname) || 'Arkme用户', title: stringValue(core.title), textContent: stringValue(core.text_content),
      textFormat: arkmeRecordTextFormat(core), sendAtMillis: numberValue(share.activity_at), templateKind: numberValue(core.template_kind), displayKind: numberValue(core.display_kind),
    }), await host.runtime.stateStore.uniqueCode())
  }

/** Read an existing verified contact conversation without creating or marking it read. */
export async function personRecordsForIdentity(host: MembershipAndReadsHost, chatSessionUid: string, targetUserId: number, cursor?: string, signal?: AbortSignal) {
    const session=await host.runtime.requireSession()
    if(targetUserId===session.userId)return host.personRecordsPage('','',{...(cursor?{cursor}:{}),...(signal?{signal}:{})})
    if(!chatSessionUid||!Number.isSafeInteger(targetUserId)||targetUserId<=0)throw new ArkmePluginError('person-record-identity-invalid','联系人来源不可用',false,400)
    const source=(await host.source.chatSourcesBySessionUids([chatSessionUid],signal)).get(chatSessionUid)
    if(!source||source.kind!=='private_chat'||source.peerUserId!==targetUserId)throw new ArkmePluginError('person-record-identity-unavailable','联系人会话已变化，请重新读取',true,409)
    const memberRef=await host.sealChatMemberRef(session.userId,chatSessionUid,targetUserId)
    return host.personRecordsPage(source.sourceRef,memberRef,{...(cursor?{cursor}:{}),...(signal?{signal}:{})})
  }

export async function personRecordsPage(host: MembershipAndReadsHost, sourceRef: string, memberRef: string, options: { cursor?: string; limit?: number; knownEventRefs?: readonly string[]; validateOnly?: boolean; signal?: AbortSignal } = {}): Promise<import('../../person-records.js').PersonRecordsPage> {
    const session = await host.runtime.requireSession()
    const self=!sourceRef&&!memberRef
    const source = self?undefined:await host.source.openSourceRef(sourceRef, session.userId)
    if (!self && source?.kind !== 'group_chat' && source?.kind !== 'private_chat') throw new ArkmePluginError('person-record-source-invalid', '仅支持聊天成员内容', false, 400)
    const target = self?{targetUserId:session.userId}:await host.openChatMemberRef(memberRef, session.userId, source!.ownerRef)
    const eventScope = JSON.stringify([host.runtime.config.environment, host.runtime.config.chatBaseUrl, session.userId, target.targetUserId])
    if ((options.knownEventRefs?.length ?? 0) > 500) throw new ArkmePluginError('person-record-window-full', '已达阅读窗口上限，请重新打开', false, 400)
    const known = new Map<string, string>()
    for (const ref of options.knownEventRefs ?? []) {
      const value = await host.openSignedOpaquePayload(ref, 'arkme-person-event-v1', 'person-record-event-invalid', '消息来源引用已失效')
      if (value.scope !== eventScope || !stringValue(value.uid)) throw new ArkmePluginError('person-record-event-invalid', '消息来源与当前账号或人物不符', false, 403)
      known.set(stringValue(value.uid), ref)
    }
    let data: Record<string, unknown>
    try {
      const body = {
        ...(self?{}:{chat_session_uid:source!.ownerRef}), target_user_id: target.targetUserId, scope:self?'self':'shared', limit: Math.min(50,Math.max(1,Math.trunc(options.limit ?? 20))),
        ...(options.cursor ? { cursor: options.cursor } : {}), known_relations: [...known.keys()], ...(options.validateOnly ? { validate_only: true } : {}),
      }
      data=source?await sourceChatPost(host, source,'/api/v1/chats/members/records/aggregate',body,session,options.signal,{lane:'interactive-read',bypassCache:true}):await host.runtime.authenticatedChatPost('/api/v1/chats/members/records/aggregate',body,session,options.signal,{lane:'interactive-read',bypassCache:true})
    } catch (error) {
      if (!options.cursor && error instanceof ArkmePluginError && [404,501].includes(error.upstreamStatus ?? error.httpStatus)) {
        return { version: 1, supported: false, items: [], hasMore: false, removedEventRefs: [], coverage: 'current_chat_relations' }
      }
      throw error
    }
    if (data.protocol_version !== 1 || data.applied_scope !== (self?'self':'shared')) throw new ArkmePluginError('person-record-protocol-unsupported', '人物内容汇总协议不兼容，请升级服务', false, 501)
    const groups = new Map<string, { source: ArkmeSourceRefPayload; rows: unknown[] }>()
    for (const raw of listValue(data.items)) {
      const row = objectValue(raw); const origin = objectValue(row.source); const relation = objectValue(row.relation)
      const uid = stringValue(origin.chat_session_uid)
      if (!uid || ![1,2].includes(numberValue(origin.kind)) || uid !== relation.chat_session_uid || recordOwnerId(relation.sender_user_id) !== target.targetUserId) throw new ArkmePluginError('person-record-source-invalid', '服务端返回了不匹配的消息来源', false, 502)
      const group = groups.get(uid) ?? { source: { version: 1, userId: session.userId, kind: origin.kind === 1 ? 'private_chat' : 'group_chat', ownerRef: uid, displayName: stringValue(origin.title) || (origin.kind === 1 ? '双方私聊' : '群聊') }, rows: [] }
      group.rows.push(raw); groups.set(uid, group)
    }
    const items: import('../../person-records.js').PersonRecordsPage['items'] = []
    const eventOrder = new Map(listValue(data.items).map((raw,index) => [`${stringValue(objectValue(objectValue(raw).relation).chat_session_uid)}\u0000${stringValue(objectValue(objectValue(raw).relation).rel_uid)}`,index]))
    const projectedOrder = new Map<string,number>()
    const secret = await host.runtime.stateStore.uniqueCode()
    for (const group of groups.values()) {
      options.signal?.throwIfAborted()
      const origin = await host.source.sourceItem(group.source)
      const projected = await host.projectChatTimelineItems(group.rows, group.source, session, options.signal, { basicPresentation: true })
      const eventByRecord = new Map(group.rows.map(raw => { const row = objectValue(raw); const relation = objectValue(row.relation); return [stringValue(relation.rel_uid), row] }))
      for (const item of projected) {
        const raw = group.rows.map(objectValue).find(row => stringValue(objectValue(row.relation).record_uid) === item.itemUid && numberValue(objectValue(row.relation).seq) === item.sequence)
        if (!raw) continue
        const uid = stringValue(objectValue(raw.relation).rel_uid)
        if (!eventByRecord.has(uid)) continue
        const encoded = encodeOpaqueJson({ scope: eventScope, uid: `${group.source.ownerRef}\u0000${uid}` })
        const eventRef = `arkme-person-event-v1.${encoded}.${createHmac('sha256',secret).update(encoded).digest('base64url')}`
        projectedOrder.set(eventRef,eventOrder.get(`${group.source.ownerRef}\u0000${uid}`) ?? 0)
        items.push({ ...item, personSource: origin, eventRef, sendAtMillis: numberValue(raw.event_at) })
      }
    }
    const active = await host.runtime.requireSession()
    if (active.userId !== session.userId || active.refreshToken !== session.refreshToken) throw new ArkmePluginError('person-record-account-changed', '账号已切换', false, 403)
    return { version: 1, supported: true, items: items.sort((a,b) => (projectedOrder.get(a.eventRef) ?? 0) - (projectedOrder.get(b.eventRef) ?? 0)), hasMore: data.has_more === true,
      ...(stringValue(data.next_cursor) ? { nextCursor: stringValue(data.next_cursor) } : {}), removedEventRefs: listValue(data.removed_relations).map(uid => known.get(stringValue(uid))).filter((ref): ref is string => ref !== undefined), coverage: 'current_chat_relations' }
  }

export async function personRecordsCapabilities(host: MembershipAndReadsHost, sourceRef: string, memberRef: string, signal?: AbortSignal) {
    const session = await host.runtime.requireSession()
    signal?.throwIfAborted()
    const source = await host.source.openSourceRef(sourceRef, session.userId)
    if (source.kind !== 'group_chat' && source.kind !== 'private_chat') throw new ArkmePluginError('chat-members-source-invalid', '仅支持聊天成员内容', false, 400)
    await host.openChatMemberRef(memberRef, session.userId, source.ownerRef)
    // Existing cloud reads are composed locally; no aggregate cloud endpoint is claimed.
    return { version: 1 as const, shared: true, strategy: 'existing-conversations' as const }
  }

/** Discover bounded batches; reading this view never creates a chat or marks it read. */
export async function personRecordSources(host: MembershipAndReadsHost, sourceRef: string, memberRef: string, cursor?: string, signal?: AbortSignal): Promise<PersonRecordSourcesPage> {
    signal?.throwIfAborted()
    const session = await host.runtime.requireSession()
    const source = await host.source.openSourceRef(sourceRef, session.userId)
    if (source.kind !== 'group_chat' && source.kind !== 'private_chat') throw new ArkmePluginError('chat-members-source-invalid', '仅支持聊天成员内容', false, 400)
    const target = await host.openChatMemberRef(memberRef, session.userId, source.ownerRef)
    // Signed references identify a person; fresh membership is still required.
    const membership = await host.rawChatMembers(source, false, session, signal)
    if (!membership.some(raw => recordOwnerId(raw.user_id) === target.targetUserId)) {
      throw new ArkmePluginError('chat-member-ref-stale', '该成员已不属于当前会话，请刷新后重试', false, 409)
    }
    const context = { scope: JSON.stringify([host.runtime.config.environment, host.runtime.config.chatBaseUrl, session.userId]), target: target.targetUserId, entry: source.ownerRef }
    const secret = await host.runtime.stateStore.uniqueCode()
    const page: PersonSourcesCursor = cursor ? openPersonSourcesCursor(cursor, secret, context) : { ...context, phase: 'groups', at: Date.now() }
    const items: PersonRecordSourcesPage['items'] = []
    let next: PersonSourcesCursor | undefined
    if (page.phase === 'groups') {
      const after = page.after ?? ''
      const raw = await sourceChatPost(host, source,'/api/v1/chats/common-group/query', { target_user_id: target.targetUserId, after }, session, signal, { lane: 'interactive-read', bypassCache: true })
      const groups = commonGroupChanges(raw, [], after)
      for (const group of groups.items) {
        if (group.uid === source.ownerRef) continue
        items.push({ source: await host.source.sourceItem({ version: 1, userId: session.userId, kind: 'group_chat', ownerRef: group.uid, displayName: group.title || '群聊' }), memberRef: await host.sealChatMemberRef(session.userId, group.uid, target.targetUserId) })
      }
      if (groups.hasMore) next = { ...page, after: groups.next }
      else if (source.kind !== 'private_chat') next = { ...context, phase: 'private', at: page.at }
    } else {
      const raw = await sourceChatPost<Record<string, unknown>>(host, source,'/api/v1/chats/list', { limit: 50, ...(page.directory ? { page_cursor: page.directory } : {}) }, session, signal, { lane: 'interactive-read' })
      if (!Array.isArray(raw.items) || typeof raw.has_more !== 'boolean') throw new ArkmePluginError('person-sources-response-invalid', '共同对话列表响应不完整，请重试', true, 502)
      let found = false
      for (const value of raw.items) {
        const bundle = objectValue(value)
        const chat = objectValue(bundle.session)
        if (![1, 3].includes(numberValue(chat.session_kind)) || recordOwnerId(objectValue(bundle.private_counterpart).user_id) !== target.targetUserId) continue
        const uid = stringValue(chat.chat_session_uid)
        if (!uid) throw new ArkmePluginError('person-sources-response-invalid', '共同对话列表响应不完整，请重试', true, 502)
        const displayName = stringValue(objectValue(bundle.private_supplement).remark).trim() || stringValue(objectValue(bundle.private_supplement).counterpart_name_snapshot).trim() || stringValue(objectValue(bundle.private_counterpart).display_name_snapshot).trim() || '与TA的私聊'
        items.push({ source: { ...await host.source.sourceItem({ version: 1, userId: session.userId, kind: 'private_chat', ownerRef: uid, displayName }), ...(typeof target.targetUserId === 'number' ? {peerUserId: target.targetUserId} : {}) }, memberRef: await host.sealChatMemberRef(session.userId, uid, target.targetUserId) })
        found = true
      }
      if (!found && raw.has_more) {
        const directory = objectValue(raw.next_page_cursor)
        if (!Object.keys(directory).length || JSON.stringify(directory) === JSON.stringify(page.directory)) throw new ArkmePluginError('person-sources-response-invalid', '共同对话分页未推进，请重试', true, 502)
        next = { ...page, directory }
      }
    }
    signal?.throwIfAborted()
    if ((await host.runtime.requireSession()).userId !== session.userId) throw new ArkmePluginError('person-sources-account-changed', '账号已切换，请重新打开', false, 409)
    return { items, hasMore: !!next, ...(next ? { nextCursor: sealPersonSourcesCursor(next, secret) } : {}) }
  }

export async function sourceMemberRecords(host: MembershipAndReadsHost, sourceRef: string, memberRef: string, mode: ArkmeConversationMemberRecordMode, options: { limit?: number; beforeSequence?: number; basicPresentation?: boolean; signal?: AbortSignal } = {}): Promise<ArkmeConversationMemberRecordPage> {
    const session = await host.runtime.requireSession()
    const source = await host.source.openSourceRef(sourceRef, session.userId)
    if (source.kind !== 'group_chat' && source.kind !== 'private_chat') {
      throw new ArkmePluginError('chat-members-source-invalid', '仅支持查看群聊或私聊成员快记', false)
    }
    if (mode !== 'owner' && mode !== 'mentioned') {
      throw new ArkmePluginError('chat-member-record-mode-invalid', '成员快记模式无效', false)
    }
    const reference = await host.openChatMemberRef(memberRef, session.userId, source.ownerRef)
    const rawMembers = await host.rawChatMembers(source, false, session, options.signal)
    const members = await projectChatMembers(host, 
      source.ownerRef,
      options.basicPresentation ? rawMembers.filter(item => recordOwnerId(item.user_id) === reference.targetUserId) : rawMembers,
      session,
      {
        includeViewerLabels: !options.basicPresentation && source.kind === 'group_chat',
        includeHumanMentionRefs: !options.basicPresentation && source.kind === 'group_chat',
        ...(options.basicPresentation ? { basicOnly: true } : {}),
        ...(options.signal === undefined ? {} : { signal: options.signal }),
      },
    )
    const member = members.find(item => item.memberRef === memberRef)
    if (member === undefined) {
      throw new ArkmePluginError('chat-member-ref-stale', '该成员已不属于当前会话，请刷新后重试', false, 409)
    }
    const limit = Math.min(50, Math.max(1, Math.trunc(options.limit ?? 30)))
    const data = await sourceChatPost<Record<string, unknown>>(host, source,
      '/api/v1/chats/members/records/page',
      {
        chat_session_uid: source.ownerRef,
        member_user_id: reference.targetUserId,
        mode: mode === 'owner' ? 'sent' : 'mentioned',
        before_seq: Math.max(0, Math.trunc(options.beforeSequence ?? 0)),
        limit,
      },
      session,
      options.signal,
      {
        lane: 'interactive-read',
        key: `member-records:${source.ownerRef}:${String(reference.targetUserId)}:${mode}:${String(Math.max(0, Math.trunc(options.beforeSequence ?? 0)))}:${limit}`,
        failureCooldownMs: 2_000,
      },
    )
    const items = await host.projectChatTimelineItems(listValue(data.items), source, session, options.signal, { basicPresentation: options.basicPresentation === true })
    const nextBeforeSequence = Math.max(0, Math.trunc(numberValue(data.next_before_seq)))
    return {
      source: await host.source.sourceItem(source),
      member,
      mode,
      items,
      hasMore: data.has_more === true,
      ...(nextBeforeSequence > 0 ? { nextCursor: { beforeSequence: nextBeforeSequence } } : {}),
    }
  }

export async function requireActiveMemberTarget(host: MembershipAndReadsHost, source: ArkmeSourceRefPayload, targetUserId: RecordOwnerId, session: ArkmeSessionCredentials, signal?: AbortSignal): Promise<void> {
    signal?.throwIfAborted()
    const data = await sourceChatPost<Record<string, unknown>>(host, source,
      '/api/v1/chats/members/by-user-ids',
      { chat_session_uid: source.ownerRef, user_ids: [targetUserId], active_only: true, include_stats: false },
      session, signal, { lane: 'interactive-read', bypassCache: true },
    )
    signal?.throwIfAborted()
    const raw = listValue(data.items).map(objectValue)
    if (stringValue(data.chat_session_uid) !== source.ownerRef || !Array.isArray(data.items) || raw.length > 1
      || raw.some(member => String(recordOwnerId(member.user_id)) !== String(targetUserId) || chatMemberStatus(member.status) !== 'active')) {
      throw new ArkmePluginError('member-target-invalid-response', '成员身份返回异常，请重试', true, 502)
    }
    if ((await host.runtime.requireSession()).userId !== session.userId) throw new ArkmePluginError('chat-member-account-changed', '账号已切换，请重新打开用户卡片', false, 409)
    signal?.throwIfAborted()
    if (!raw.length) throw new ArkmePluginError('chat-member-ref-stale', '该成员已不属于当前会话，请刷新后重试', false, 409)
  }

/** Local identity resolution for already-cached public display data. Never authorizes an action. */
export async function cachedMemberPersonId(host: MembershipAndReadsHost, sourceRef: string, memberRef: string, signal?: AbortSignal): Promise<RecordOwnerId> {
    signal?.throwIfAborted()
    const session = await host.runtime.requireSession()
    const source = await host.source.openSourceRef(sourceRef, session.userId)
    if (source.kind !== 'group_chat' && source.kind !== 'private_chat') throw new ArkmePluginError('chat-members-source-invalid', '聊天成员来源无效', false, 400)
    const target = await host.openChatMemberRef(memberRef, session.userId, source.ownerRef)
    signal?.throwIfAborted()
    if ((await host.runtime.requireSession()).userId !== session.userId) throw new ArkmePluginError('chat-member-account-changed', '账号已切换，请重新打开用户卡片', false, 409)
    return target.targetUserId
  }

export async function memberWorldTarget(host: MembershipAndReadsHost, sourceRef: string, memberRef: string, signal?: AbortSignal): Promise<{ userId: RecordOwnerId }> {
    const session = await host.runtime.requireSession()
    signal?.throwIfAborted()
    const source = await host.source.openSourceRef(sourceRef, session.userId)
    if (source.kind !== 'group_chat' && source.kind !== 'private_chat') throw new ArkmePluginError('chat-members-source-invalid', '仅支持从聊天成员查看世界', false, 400)
    const reference = await host.openChatMemberRef(memberRef, session.userId, source.ownerRef)
    await requireActiveMemberTarget(host, source, reference.targetUserId, session, signal)
    return { userId: reference.targetUserId }
  }

export async function openPrivateChatFromMember(host: MembershipAndReadsHost, sourceRef: string, memberRef: string, options: { signal?: AbortSignal } = {}): Promise<ArkmeOpenPrivateChatResult> {
    const session = await host.runtime.requireSession()
    const source = await host.source.openSourceRef(sourceRef, session.userId)
    if (source.kind !== 'group_chat' && source.kind !== 'private_chat') {
      throw new ArkmePluginError('chat-members-source-invalid', '仅支持从聊天成员发起私聊', false)
    }
    const reference = await host.openChatMemberRef(memberRef, session.userId, source.ownerRef)
    if (reference.targetUserId === session.userId) {
      throw new ArkmePluginError('private-chat-self-invalid', '不能给自己发起私聊', false, 409)
    }
    await requireActiveMemberTarget(host, source, reference.targetUserId, session, options.signal)
    return await host.openPrivateChatFromUser(reference.targetUserId, {
      expectedViewerUserId: session.userId,
      ...(options.signal === undefined ? {} : { signal: options.signal }),
    })
  }

export async function openPrivateChatFromUser(host: MembershipAndReadsHost, peerUserId: RecordOwnerId, options: { presentationDisplayName?: string; expectedViewerUserId?: number; signal?: AbortSignal } = {}): Promise<ArkmeOpenPrivateChatResult> {
    peerUserId=recordOwnerId(peerUserId)
    const session = await host.runtime.requireSession()
    if (options.expectedViewerUserId !== undefined && options.expectedViewerUserId !== session.userId) {
      throw new ArkmePluginError('member-events-unavailable', '账号已切换，请重新打开用户卡片', false, 403)
    }
    if (!recordOwnerId(peerUserId)) {
      throw new ArkmePluginError('private-chat-peer-invalid', '私聊用户参数无效', false)
    }
    if (String(peerUserId) === String(session.userId)) {
      throw new ArkmePluginError('private-chat-self-invalid', '不能给自己发起私聊', false, 409)
    }
    const profile = typeof peerUserId === 'number' ? (await host.profile.publicProfileSummariesByUserIds([peerUserId], session, options.signal).catch(() => new Map())).get(peerUserId) : undefined
    const displayName = options.presentationDisplayName?.trim() || profile?.displayName.trim() || '群成员'
    const data = await host.runtime.authenticatedChatPost<Record<string, unknown>>(
      '/api/v1/chats/create-private',
      {
        chat_session_uid: `chat_session_${randomUUID()}`,
        peer_user_id: peerUserId,
        create_at: Date.now(),
      },
      session,
      options.signal,
    )
    const chatSession = objectValue(data.session)
    const uid = stringValue(chatSession.chat_session_uid).trim()
    if (uid === '') {
      throw new ArkmePluginError('private-chat-contract-invalid', '私聊会话响应不完整', true, 502)
    }
    const existingSource = host.source.cachedChatSource(session.userId, uid)
    const existingPrivateSource = existingSource?.kind === 'private_chat' ? existingSource : undefined
    const unread = objectValue(data.unread_snapshot)
    const latestSequence = numberValue(unread.session_last_seq ?? chatSession.last_seq)
      || existingPrivateSource?.latestSequence
      || 0
    const source: ArkmeSourceItem = {
      sourceRef: existingPrivateSource?.sourceRef
        ?? await host.source.sealSourceRef(session.userId, 'private_chat', uid, displayName),
      sourceKey: existingPrivateSource?.sourceKey
        ?? await host.source.chatDirectorySourceKey(session.userId, uid),
      ...(typeof peerUserId === 'number' ? {peerUserId} : {}),
      kind: 'private_chat',
      displayName: existingPrivateSource?.displayName ?? displayName,
      ...(existingPrivateSource?.avatarRef !== undefined
        ? { avatarRef: existingPrivateSource.avatarRef }
        : profile?.avatarUrl === undefined || typeof peerUserId !== 'number'
          ? {}
          : { avatarRef: await host.profile.sealProfileImageRef(session.userId, peerUserId) }),
      activeAtMillis: numberValue(chatSession.last_active_at) || existingPrivateSource?.activeAtMillis || Date.now(),
      unreadCount: unread.unread_count === undefined
        ? existingPrivateSource?.unreadCount ?? 0
        : numberValue(unread.unread_count),
      ...(latestSequence > 0 ? { latestSequence } : {}),
    }
    host.source.setChatSourceByKey(`${String(session.userId)}:${uid}`, source)
    return { source }
  }

export async function openOfficialAuthorPrivateChat(host: MembershipAndReadsHost, options: { signal?: AbortSignal } = {}): Promise<ArkmeOpenPrivateChatResult> {
    const session = await host.runtime.requireSession()
    const existing = await findPrivateChatByPeerUserId(host, OFFICIAL_AUTHOR_USER_ID, session, options.signal)
    if (existing !== undefined) return { source: existing }
    const created = await host.runtime.authenticatedSubjectPost<OfficialAuthorPrivateChatCreateResult>(
      '/api/v1/private/create-chat-ref-asen',
      {
        subject_uid: `dsh_official_author_${randomUUID().replace(/-/g, '')}`,
        network: 'dsh',
        client_name: 'DSH',
        locs: [],
      },
      session,
      options.signal,
    )
    const rmSubjectId = Math.trunc(numberValue(created.rm_subject_id))
    if (!Number.isSafeInteger(rmSubjectId) || rmSubjectId <= 0) {
      if (booleanValue(created.already_exist)) {
        throw new ArkmePluginError('private-chat-self-invalid', '不能给自己发起私聊', false, 409)
      }
      throw new ArkmePluginError('official-author-chat-contract-invalid', '联系作者私聊响应不完整', true, 502)
    }
    const partnerData = await host.runtime.authenticatedSubjectPost<Record<string, unknown>>(
      '/api/v1/private/get-partner-info-v2',
      { rm_subject_ids: [rmSubjectId] },
      session,
      options.signal,
    )
    const partner = listValue(partnerData.item_ls)
      .map(item => objectValue(item))
      .find(item => Math.trunc(numberValue(item.rm_subject_id)) === rmSubjectId)
    if (partner === undefined) {
      throw new ArkmePluginError('official-author-chat-contract-invalid', '联系作者私聊资料缺失，请稍后重试', true, 502)
    }
    const peerUserId = Math.trunc(numberValue(partner.user_id))
    if (!recordOwnerId(peerUserId)) {
      throw new ArkmePluginError('official-author-chat-contract-invalid', '联系作者账号资料缺失，请稍后重试', true, 502)
    }
    const displayName = stringValue(partner.mark).trim()
      || stringValue(partner.nick_name).trim()
      || '作者'
    return await host.openPrivateChatFromUser(peerUserId, {
      presentationDisplayName: displayName,
      ...(options.signal === undefined ? {} : { signal: options.signal }),
    })
  }

/**
   * Contact-author is an entry point, not a second conversation type. Scan the
   * ordinary directory first so repeated clicks always reuse the existing chat.
   */
export async function findPrivateChatByPeerUserId(host: MembershipAndReadsHost, peerUserId: number, session: ArkmeSessionCredentials, signal?: AbortSignal): Promise<ArkmeSourceItem | undefined> {
    let cursor: string | undefined
    for (let pageIndex = 0; pageIndex < 10; pageIndex += 1) {
      const page = await host.source.listSources('root', {
        limit: 50,
        refresh: true,
        ...(cursor === undefined ? {} : { cursor }),
        ...(signal === undefined ? {} : { signal }),
      })
      const existing = page.items.find(source => source.kind === 'private_chat' && source.peerUserId === peerUserId)
      if (existing !== undefined) return existing
      if (!page.hasMore || page.nextCursor === undefined) return undefined
      cursor = page.nextCursor
    }
    return undefined
  }

export async function officialAuthorProfile(host: MembershipAndReadsHost, options: { signal?: AbortSignal } = {}): Promise<ArkmeOfficialAuthorProfile> {
    const session = await host.runtime.requireSession()
    const profile = (await host.profile.publicProfileSummariesByUserIds(
      [OFFICIAL_AUTHOR_USER_ID],
      session,
      options.signal,
    )).get(OFFICIAL_AUTHOR_USER_ID)
    if (profile === undefined) {
      return { userId: OFFICIAL_AUTHOR_USER_ID, displayName: OFFICIAL_AUTHOR_FALLBACK_DISPLAY_NAME }
    }
    const displayName = profile.displayName.trim()
      || profile.accountName?.trim()
      || OFFICIAL_AUTHOR_FALLBACK_DISPLAY_NAME
    return {
      userId: OFFICIAL_AUTHOR_USER_ID,
      displayName,
      ...(profile.avatarUrl === undefined ? {} : {
        avatarRef: await host.profile.sealProfileImageRef(session.userId, OFFICIAL_AUTHOR_USER_ID),
      }),
    }
  }

export async function groupSelfNickname(host: MembershipAndReadsHost, sourceRef: string, signal?: AbortSignal): Promise<ArkmeGroupSelfNickname> {
    const session = await host.runtime.requireSession()
    const source = await host.source.openSourceRef(sourceRef.trim(), session.userId)
    if (source.kind !== 'group_chat') throw new ArkmePluginError('group-source-invalid', '仅支持群聊昵称', false, 400)
    const data = await host.memberRead(session, source, '/api/v1/chats/members/by-user-ids', {
      chat_session_uid: source.ownerRef, user_ids: [session.userId], active_only: true, include_stats: false,
    }, signal)
    const items = listValue(data.items).map(objectValue)
    if (stringValue(data.chat_session_uid) !== source.ownerRef || items.length !== 1
      || numberValue(items[0]!.user_id) !== session.userId || numberValue(items[0]!.status) !== 1) {
      throw new ArkmePluginError('group-self-nickname-unavailable', '当前群成员信息不可用', false, 403)
    }
    return { sourceRef: sourceRef.trim(), memberRef: await host.sealChatMemberRef(session.userId, source.ownerRef, session.userId),
      nickname: stringValue(items[0]!.display_name_snapshot).trim() }
  }

export async function setGroupSelfNickname(host: MembershipAndReadsHost, sourceRef: string, nickname: string, signal?: AbortSignal): Promise<ArkmeGroupSelfNickname> {
    const value = nickname.trim()
    if (!value || [...value].length > 10) throw new ArkmePluginError('group-self-nickname-invalid', '昵称不能为空，且不能超过10个字', false, 400)
    const session = await host.runtime.requireSession()
    const source = await host.source.openSourceRef(sourceRef.trim(), session.userId)
    if (source.kind !== 'group_chat') throw new ArkmePluginError('group-source-invalid', '仅支持群聊昵称', false, 400)
    const data = await sourceChatPost<Record<string, unknown>>(host, source,'/api/v1/chats/members/update', {
      chat_session_uid: source.ownerRef, target_user_id: session.userId, action: 4, display_name_snapshot: value,
    }, session, signal)
    const item = objectValue(data.item)
    const accepted = stringValue(item.display_name_snapshot).trim()
    if (stringValue(data.chat_session_uid) !== source.ownerRef || numberValue(item.user_id) !== session.userId
      || numberValue(item.status) !== 1 || !accepted || [...accepted].length > 10) {
      throw new ArkmePluginError('group-self-nickname-invalid-response', '群昵称保存响应无效，请重新读取后重试', true, 502)
    }
    host.runtime.invalidateMemberCache?.()
    const memberRef = await host.sealChatMemberRef(session.userId, source.ownerRef, session.userId)
    const cached = await host.runtime.stateStore.cachedConversationMembers?.(session.userId, await memberCacheScope(host, source)).catch(() => undefined)
    const previous = cached?.items.find(member => member.memberRef === memberRef)
    if (previous !== undefined) {
      await host.runtime.stateStore.mergeConversationMembers?.(session.userId, await memberCacheScope(host, source), {
        kind: 'presentation', source: await host.source.sourceItem(source),
        items: [{ ...previous, memberName: accepted, displayName: accepted }],
        removedMemberRefs: [], unavailableProfileMemberRefs: [],
      }).catch(async () => { await host.runtime.stateStore.forgetCachedMembers?.(session.userId, await memberCacheScope(host, source), [memberRef]) })
    }
    return { sourceRef: sourceRef.trim(), memberRef, nickname: accepted }
  }

const RETROACTIVE_PURGE_REF_PREFIX = 'arkme-retroactive-purge-v1'
const MODERATION_LOG_CURSOR_PREFIX = 'arkme-moderation-log-cursor-v1'

interface ArkmeRetroactivePurgeRefPayload {
  version: 1
  userId: number
  chatSessionUid: string
  targetUserId: number
  sourceOperationUid: string
}

interface ArkmeModerationLogCursorPayload {
  version: 1
  userId: number
  chatSessionUid: string
  cursor: string
}

function normalizePurgeStatus(value: unknown): import('../../types.js').ArkmeGroupModerationPurgeStatus {
  const status = stringValue(value).trim()
  if (status === 'completed' || status === 'purging' || status === 'none') return status
  return 'none'
}

async function sealRetroactivePurgeRef(
  host: MembershipAndReadsHost,
  payload: ArkmeRetroactivePurgeRefPayload,
): Promise<string> {
  const encoded = encodeOpaqueJson(payload)
  const signature = createHmac('sha256', await host.runtime.stateStore.uniqueCode()).update(encoded).digest('base64url')
  return `${RETROACTIVE_PURGE_REF_PREFIX}.${encoded}.${signature}`
}

async function openRetroactivePurgeRef(
  host: MembershipAndReadsHost,
  reference: string,
  expectedUserId: number,
  expectedChatSessionUid: string,
): Promise<ArkmeRetroactivePurgeRefPayload> {
  const parsed = await host.openSignedOpaquePayload(
    reference,
    RETROACTIVE_PURGE_REF_PREFIX,
    'retroactive-purge-ref-invalid',
    '补撤回引用无效，请刷新操作记录后重试',
  )
  const result: ArkmeRetroactivePurgeRefPayload = {
    version: 1,
    userId: Math.trunc(numberValue(parsed.userId)),
    chatSessionUid: stringValue(parsed.chatSessionUid).trim(),
    targetUserId: Math.trunc(numberValue(parsed.targetUserId)),
    sourceOperationUid: stringValue(parsed.sourceOperationUid).trim(),
  }
  if (parsed.version !== 1 || result.userId !== expectedUserId
    || result.chatSessionUid !== expectedChatSessionUid
    || !Number.isSafeInteger(result.targetUserId) || result.targetUserId <= 0
    || result.sourceOperationUid === '') {
    throw new ArkmePluginError('retroactive-purge-ref-invalid', '补撤回引用与当前群聊不匹配', false, 403)
  }
  return result
}

async function sealModerationLogCursor(
  host: MembershipAndReadsHost,
  payload: ArkmeModerationLogCursorPayload,
): Promise<string> {
  const encoded = encodeOpaqueJson(payload)
  const signature = createHmac('sha256', await host.runtime.stateStore.uniqueCode()).update(encoded).digest('base64url')
  return `${MODERATION_LOG_CURSOR_PREFIX}.${encoded}.${signature}`
}

async function openModerationLogCursor(
  host: MembershipAndReadsHost,
  cursor: string,
  expectedUserId: number,
  expectedChatSessionUid: string,
): Promise<string> {
  const parsed = await host.openSignedOpaquePayload(
    cursor,
    MODERATION_LOG_CURSOR_PREFIX,
    'moderation-log-cursor-invalid',
    '操作记录游标无效，请重新打开',
  )
  const userId = Math.trunc(numberValue(parsed.userId))
  const chatSessionUid = stringValue(parsed.chatSessionUid).trim()
  const rawCursor = stringValue(parsed.cursor).trim()
  if (parsed.version !== 1 || userId !== expectedUserId || chatSessionUid !== expectedChatSessionUid || rawCursor === '') {
    throw new ArkmePluginError('moderation-log-cursor-invalid', '操作记录游标与当前群聊不匹配', false, 403)
  }
  return rawCursor
}

export async function removeGroupMember(host: MembershipAndReadsHost, sourceRef: string, memberRef: string, options: { preventRejoin?: boolean; purgeMessages?: boolean; clientOperationUid?: string; signal?: AbortSignal } = {}): Promise<ArkmeGroupMemberRemoveResult> {
    const session = await host.runtime.requireSession()
    const normalizedSourceRef = sourceRef.trim()
    const normalizedMemberRef = memberRef.trim()
    const source = await host.source.openSourceRef(normalizedSourceRef, session.userId)
    if (source.kind !== 'group_chat') {
      throw new ArkmePluginError('group-source-invalid', '仅支持移除群聊成员', false)
    }
    const member = await host.openChatMemberRef(normalizedMemberRef, session.userId, source.ownerRef)
    const clientOperationUid = options.clientOperationUid?.trim() || randomUUID()
    const data = await sourceChatPost<Record<string, unknown>>(host, source,
      '/api/v1/chats/members/update',
      {
        chat_session_uid: source.ownerRef,
        target_user_id: member.targetUserId,
        action: 2,
        prevent_rejoin: options.preventRejoin === true,
        ...(options.purgeMessages === undefined ? {} : { purge_messages: options.purgeMessages === true }),
        client_operation_uid: clientOperationUid,
      },
      session,
      options.signal,
    )
    const item = objectValue(data.item)
    if (stringValue(data.chat_session_uid).trim() !== source.ownerRef
      || !Number.isSafeInteger(numberValue(item.user_id))
      || numberValue(item.user_id) !== member.targetUserId
      || !Number.isSafeInteger(numberValue(item.status))
      || numberValue(item.status) !== 3
      || typeof item.join_restricted !== 'boolean'
      || (options.preventRejoin === true && item.join_restricted !== true)) {
      throw new ArkmePluginError('group-member-remove-invalid-response', '移除成员服务返回无效', true, 502)
    }
    host.runtime.invalidateMemberCache?.()
    await host.runtime.stateStore.mergeConversationMembers?.(session.userId, await memberCacheScope(host, source), {
      kind: 'presentation', source: await host.source.sourceItem(source), items: [], removedMemberRefs: [normalizedMemberRef], unavailableProfileMemberRefs: [],
    }).catch(() => undefined)
    const operationUid = stringValue(item.operation_uid).trim()
    const purgeMessages = typeof item.purge_messages === 'boolean' ? item.purge_messages : undefined
    const recalledCount = numberValue(item.recalled_message_count)
    if (purgeMessages === true && !source.groupDelegation) {
      host.realtime?.scheduleChatSessionProjection?.(source.ownerRef, 0, undefined, false, true, 0, Date.now())
    }
    return {
      sourceRef: normalizedSourceRef,
      memberRef: normalizedMemberRef,
      status: 'removed',
      joinRestricted: item.join_restricted,
      ...(operationUid === '' ? {} : { operationUid }),
      ...(purgeMessages === undefined ? {} : { purgeMessages }),
      ...(item.purge_status === undefined ? {} : { purgeStatus: normalizePurgeStatus(item.purge_status) }),
      ...(Number.isSafeInteger(recalledCount) && recalledCount >= 0 ? { recalledMessageCount: recalledCount } : {}),
    }
  }

export async function purgeGroupMemberMessages(
  host: MembershipAndReadsHost,
  sourceRef: string,
  options: {
    memberRef?: string
    retroactivePurgeRef?: string
    clientOperationUid?: string
    signal?: AbortSignal
  } = {},
): Promise<import('../../types.js').ArkmeGroupMemberMessagesPurgeResult> {
  const session = await host.runtime.requireSession()
  const normalizedSourceRef = sourceRef.trim()
  const source = await host.source.openSourceRef(normalizedSourceRef, session.userId)
  if (source.kind !== 'group_chat') {
    throw new ArkmePluginError('group-source-invalid', '仅支持撤回群聊成员消息', false)
  }
  const normalizedRetroactiveRef = options.retroactivePurgeRef?.trim() ?? ''
  const normalizedMemberRef = options.memberRef?.trim() ?? ''
  let targetUserId: number
  let sourceOperationUid: string | undefined
  let resolvedMemberRef: string | undefined
  if (normalizedRetroactiveRef !== '') {
    const opened = await openRetroactivePurgeRef(host, normalizedRetroactiveRef, session.userId, source.ownerRef)
    targetUserId = opened.targetUserId
    sourceOperationUid = opened.sourceOperationUid
    resolvedMemberRef = await host.sealChatMemberRef(session.userId, source.ownerRef, targetUserId)
  } else if (normalizedMemberRef !== '') {
    const member = await host.openChatMemberRef(normalizedMemberRef, session.userId, source.ownerRef)
    if (typeof member.targetUserId !== 'number' || !Number.isSafeInteger(member.targetUserId) || member.targetUserId <= 0) {
      throw new ArkmePluginError('group-member-purge-invalid', '目标成员引用无效', false, 400)
    }
    targetUserId = member.targetUserId
    resolvedMemberRef = normalizedMemberRef
  } else {
    throw new ArkmePluginError('group-member-purge-invalid', '缺少目标成员引用', false, 400)
  }
  const clientOperationUid = options.clientOperationUid?.trim() || randomUUID()
  const data = await sourceChatPost<Record<string, unknown>>(
    host,
    source,
    '/api/v1/chats/governance/moderation/purge-member-messages',
    {
      chat_session_uid: source.ownerRef,
      target_user_id: targetUserId,
      ...(sourceOperationUid === undefined ? {} : { source_operation_uid: sourceOperationUid }),
      client_operation_uid: clientOperationUid,
    },
    session,
    options.signal,
  )
  const operationUid = stringValue(data.operation_uid).trim()
  const recalledCount = numberValue(data.recalled_message_count)
  if (stringValue(data.chat_session_uid).trim() !== source.ownerRef
    || numberValue(data.target_user_id) !== targetUserId
    || operationUid === ''
    || !Number.isSafeInteger(recalledCount) || recalledCount < 0
    || typeof data.already_purged !== 'boolean') {
    throw new ArkmePluginError('group-member-purge-invalid-response', '撤回成员消息服务返回无效', true, 502)
  }
  if (!source.groupDelegation) {
    host.realtime?.scheduleChatSessionProjection?.(source.ownerRef, 0, undefined, false, true, 0, Date.now())
  }
  return {
    sourceRef: normalizedSourceRef,
    ...(resolvedMemberRef === undefined ? {} : { memberRef: resolvedMemberRef }),
    operationUid,
    purgeStatus: normalizePurgeStatus(data.purge_status),
    recalledMessageCount: recalledCount,
    alreadyPurged: data.already_purged,
  }
}

export async function listGroupModerationLogs(
  host: MembershipAndReadsHost,
  sourceRef: string,
  options: { cursor?: string; limit?: number; signal?: AbortSignal } = {},
): Promise<import('../../types.js').ArkmeGroupModerationLogPage> {
  const session = await host.runtime.requireSession()
  const normalizedSourceRef = sourceRef.trim()
  const source = await host.source.openSourceRef(normalizedSourceRef, session.userId)
  if (source.kind !== 'group_chat') {
    throw new ArkmePluginError('group-source-invalid', '仅支持查看群聊管理操作记录', false)
  }
  const rawCursor = options.cursor === undefined || options.cursor.trim() === ''
    ? ''
    : await openModerationLogCursor(host, options.cursor.trim(), session.userId, source.ownerRef)
  const limit = Math.min(100, Math.max(1, Math.trunc(options.limit ?? 30)))
  const data = await sourceChatPost<Record<string, unknown>>(
    host,
    source,
    '/api/v1/chats/governance/moderation/logs',
    {
      chat_session_uid: source.ownerRef,
      cursor: rawCursor,
      limit,
    },
    session,
    options.signal,
  )
  if (stringValue(data.chat_session_uid).trim() !== source.ownerRef || !Array.isArray(data.items) || typeof data.has_more !== 'boolean') {
    throw new ArkmePluginError('group-moderation-logs-invalid-response', '管理操作记录服务返回无效', true, 502)
  }
  const signingKey = await host.runtime.stateStore.uniqueCode()
  const items: import('../../types.js').ArkmeGroupModerationLogItem[] = []
  for (const rawEntry of listValue(data.items)) {
    const raw = objectValue(rawEntry)
    const operationUid = stringValue(raw.operation_uid).trim()
    const actionKind = stringValue(raw.action_kind).trim()
    const occurredAtMillis = numberValue(raw.occurred_at)
    if (operationUid === '' || actionKind === '' || !Number.isSafeInteger(occurredAtMillis) || occurredAtMillis <= 0) {
      throw new ArkmePluginError('group-moderation-logs-invalid-response', '管理操作记录服务返回无效', true, 502)
    }
    const targetUserId = integerLikeValue(raw.target_user_id)
    const canRetroactivePurge = raw.can_retroactive_purge === true && targetUserId > 0
    const memberRef = targetUserId > 0
      ? await host.sealChatMemberRef(session.userId, source.ownerRef, targetUserId, signingKey)
      : undefined
    const retroactivePurgeRef = canRetroactivePurge
      ? await sealRetroactivePurgeRef(host, {
        version: 1,
        userId: session.userId,
        chatSessionUid: source.ownerRef,
        targetUserId,
        sourceOperationUid: operationUid,
      })
      : undefined
    const recalledCount = numberValue(raw.recalled_message_count)
    items.push({
      operationUid,
      actionKind,
      ...(memberRef === undefined ? {} : { memberRef }),
      targetDisplayName: firstUsableChatMemberName([raw.target_display_name], targetUserId) || '群成员',
      actorDisplayName: stringValue(raw.actor_display_name).trim() || '群主',
      purgeMessages: raw.purge_messages === true,
      purgeStatus: normalizePurgeStatus(raw.purge_status),
      recalledMessageCount: Number.isSafeInteger(recalledCount) && recalledCount >= 0 ? recalledCount : 0,
      preventRejoin: raw.prevent_rejoin === true,
      canRetroactivePurge,
      ...(retroactivePurgeRef === undefined ? {} : { retroactivePurgeRef }),
      occurredAtMillis,
    })
  }
  const nextRawCursor = stringValue(data.next_cursor).trim()
  const hasMore = data.has_more === true && nextRawCursor !== ''
  return {
    sourceRef: normalizedSourceRef,
    items,
    hasMore,
    ...(!hasMore ? {} : {
      nextCursor: await sealModerationLogCursor(host, {
        version: 1,
        userId: session.userId,
        chatSessionUid: source.ownerRef,
        cursor: nextRawCursor,
      }),
    }),
  }
}

export async function listGroupJoinRestrictions(host: MembershipAndReadsHost, sourceRef: string, options: { cursor?: string; limit?: number; signal?: AbortSignal } = {}): Promise<ArkmeGroupJoinRestrictionPage> {
    const session = await host.runtime.requireSession()
    const normalizedSourceRef = sourceRef.trim()
    const source = await host.source.openSourceRef(normalizedSourceRef, session.userId)
    if (source.kind !== 'group_chat') {
      throw new ArkmePluginError('group-source-invalid', '仅支持查看群聊限制名单', false)
    }
    const cursor = options.cursor === undefined
      ? undefined
      : await host.openJoinRestrictionCursor(options.cursor, session.userId, source.ownerRef)
    const limit = Math.min(100, Math.max(1, Math.trunc(options.limit ?? 30)))
    const data = await sourceChatPost<Record<string, unknown>>(host, source,
      '/api/v1/chats/governance/join-restriction/page',
      {
        chat_session_uid: source.ownerRef,
        limit,
        ...(cursor === undefined ? {} : {
          cursor: { updated_at: cursor.updatedAt, user_id: cursor.targetUserId },
        }),
      },
      session,
      options.signal,
    )
    if (stringValue(data.chat_session_uid).trim() !== source.ownerRef || !Array.isArray(data.items)) {
      throw new ArkmePluginError('join-restrictions-invalid-response', '限制名单服务返回无效', true, 502)
    }
    const rawItems = listValue(data.items).map(objectValue)
    for (const raw of rawItems) {
      const userId = numberValue(raw.user_id)
      const restrictedAtMillis = numberValue(objectValue(raw.restriction).updated_at)
      if (!Number.isSafeInteger(userId) || userId <= 0
        || !Number.isSafeInteger(restrictedAtMillis) || restrictedAtMillis <= 0) {
        throw new ArkmePluginError('join-restrictions-invalid-response', '限制名单服务返回无效', true, 502)
      }
    }
    const projected = await projectChatMembers(host, source.ownerRef, rawItems, session, {
      includeViewerLabels: true,
      includeHumanMentionRefs: false,
      ...(options.signal === undefined ? {} : { signal: options.signal }),
    })
    const projectedByRef = new Map(projected.map(item => [item.memberRef, item]))
    const items = [] as ArkmeGroupJoinRestrictionPage['items']
    for (const raw of rawItems) {
      const userId = numberValue(raw.user_id)
      const memberRef = await host.sealChatMemberRef(session.userId, source.ownerRef, userId)
      const member = projectedByRef.get(memberRef)
      const restriction = objectValue(raw.restriction)
      const restrictedAtMillis = numberValue(restriction.updated_at)
      if (member === undefined) {
        throw new ArkmePluginError('join-restrictions-invalid-response', '限制名单服务返回无效', true, 502)
      }
      items.push({
        memberRef,
        displayName: member.displayName,
        ...(member.memberName === undefined ? {} : { memberName: member.memberName }),
        ...(member.secondaryName === undefined ? {} : { secondaryName: member.secondaryName }),
        ...(member.avatarRef === undefined ? {} : { avatarRef: member.avatarRef }),
        restrictedAtMillis,
      })
    }
    const hasNextCursor = data.next_cursor !== undefined && data.next_cursor !== null
    const rawNextCursor = objectValue(data.next_cursor)
    const nextUpdatedAt = numberValue(rawNextCursor.updated_at)
    const nextUserId = numberValue(rawNextCursor.user_id)
    if (hasNextCursor && (!Number.isSafeInteger(nextUpdatedAt) || nextUpdatedAt <= 0
      || !Number.isSafeInteger(nextUserId) || nextUserId <= 0)) {
      throw new ArkmePluginError('join-restrictions-invalid-response', '限制名单服务返回无效', true, 502)
    }
    return {
      sourceRef: normalizedSourceRef,
      items,
      ...(!hasNextCursor ? {} : {
        nextCursor: await host.sealJoinRestrictionCursor({
          version: 1,
          userId: session.userId,
          chatSessionUid: source.ownerRef,
          updatedAt: nextUpdatedAt,
          targetUserId: nextUserId,
        }),
      }),
    }
  }

export async function setGroupJoinRestriction(host: MembershipAndReadsHost, sourceRef: string, memberRef: string, restricted: boolean, options: { signal?: AbortSignal } = {}): Promise<ArkmeGroupJoinRestrictionMutationResult> {
    const session = await host.runtime.requireSession()
    const normalizedSourceRef = sourceRef.trim()
    const normalizedMemberRef = memberRef.trim()
    const source = await host.source.openSourceRef(normalizedSourceRef, session.userId)
    if (source.kind !== 'group_chat') {
      throw new ArkmePluginError('group-source-invalid', '仅支持设置群聊加入限制', false)
    }
    const member = await host.openChatMemberRef(normalizedMemberRef, session.userId, source.ownerRef)
    const data = await sourceChatPost<Record<string, unknown>>(host, source,
      '/api/v1/chats/governance/join-restriction/set',
      { chat_session_uid: source.ownerRef, target_user_id: member.targetUserId, restricted },
      session,
      options.signal,
    )
    const updatedAtMillis = numberValue(data.updated_at)
    if (stringValue(data.chat_session_uid).trim() !== source.ownerRef
      || !Number.isSafeInteger(numberValue(data.user_id))
      || numberValue(data.user_id) !== member.targetUserId
      || data.restricted !== restricted
      || !Number.isSafeInteger(updatedAtMillis)
      || (restricted ? updatedAtMillis <= 0 : updatedAtMillis !== 0)) {
      throw new ArkmePluginError('join-restriction-invalid-response', '加入限制服务返回无效', true, 502)
    }
    return {
      sourceRef: normalizedSourceRef,
      memberRef: normalizedMemberRef,
      restricted,
      ...(updatedAtMillis <= 0 ? {} : { updatedAtMillis }),
    }
  }

function isReadReceiptAccessRevokedError(error: unknown): boolean {
  if (!(error instanceof ArkmePluginError)) return false
  if (error.httpStatus === 401 || error.httpStatus === 403) return true
  return /not_accessible|revoked|forbidden|denied|membership_stale/u.test(error.code)
}

export async function messageReadReceiptLocalCache(
  host: MembershipAndReadsHost,
  sourceRef: string,
  rawItems: readonly ArkmeMessageReadReceiptQueryItem[],
  options: { signal?: AbortSignal } = {},
): Promise<import('../../contracts/chat-records.js').ArkmeLocalChatReadReceipts & { sourceRef: string; conversationKind: 'private_chat' | 'group_chat' }> {
  const session = await host.runtime.requireSession()
  const source = await requireReadReceiptChatSource(host, sourceRef, session.userId)
  const items = requireReadReceiptItems(host, rawItems)
  const cache = host.runtime.stateStore.readReceipts
  if (!cache) {
    return { sourceRef, conversationKind: source.kind, summaries: [] }
  }
  const scopeKey = await memberCacheScope(host, source)
  let visibleFromSeq: number | undefined
  if (source.groupDelegation) {
    try {
      const grant = await host.source.authorizeGroupDelegation(source, session, options.signal) as { visibleFromSeq?: number } | undefined
      if (typeof grant?.visibleFromSeq === 'number' && Number.isSafeInteger(grant.visibleFromSeq) && grant.visibleFromSeq > 0) {
        visibleFromSeq = grant.visibleFromSeq
      }
    } catch (error) {
      if (isReadReceiptAccessRevokedError(error)) {
        try { cache.purgeChatScope(host.runtime.config.environment, session.userId, scopeKey) } catch {}
      }
      throw error
    }
  }
  const local = cache.readChatReceipts(host.runtime.config.environment, session.userId, {
    conversationKind: source.kind,
    chatSessionUid: source.ownerRef,
    scopeKey,
    items,
    ...(visibleFromSeq === undefined ? {} : { visibleFromSeq }),
  })
  return {
    sourceRef,
    conversationKind: source.kind,
    ...local,
  }
}

export async function readLocalChatReadReceiptsForTimeline(
  host: MembershipAndReadsHost,
  source: ArkmeSourceRefPayload,
  session: ArkmeSessionCredentials,
  items: readonly ArkmeTimelineItem[],
  options: { readonly cacheOnly?: boolean } = {},
): Promise<import('../../contracts/chat-records.js').ArkmeLocalChatReadReceipts | undefined> {
  if (source.kind !== 'private_chat' && source.kind !== 'group_chat') return undefined
  // Fail-closed: never hydrate cached read receipts for an unverified optimistic team_delegation cacheOnly read
  // before authorizeGroupDelegation has confirmed active delegated membership.
  if (source.groupDelegation && options.cacheOnly === true) return undefined
  const cache = host.runtime.stateStore.readReceipts
  if (!cache) return undefined
  const queryItems: ArkmeMessageReadReceiptQueryItem[] = []
  for (const item of items) {
    if (!item.isMe || item.status !== 1 || item.localState !== undefined || item.awaitingTimelineProjection === true) continue
    if (item.sequence === undefined || !Number.isSafeInteger(item.sequence) || item.sequence <= 0) continue
    if (item.itemUid.trim() === '') continue
    queryItems.push({ itemUid: item.itemUid, sequence: item.sequence })
  }
  if (queryItems.length === 0) {
    if (source.kind === 'private_chat') {
      const peerSeq = cache.readDirectPeerWatermark(host.runtime.config.environment, session.userId, source.ownerRef)
      return peerSeq === undefined ? undefined : { directPeerReadSequence: peerSeq, summaries: [] }
    }
    return undefined
  }
  const scopeKey = await memberCacheScope(host, source)
  const rawVisibleFromSeq = (source.groupDelegation as { visibleFromSeq?: unknown } | undefined)?.visibleFromSeq
  const visibleFromSeq = typeof rawVisibleFromSeq === 'number' && Number.isSafeInteger(rawVisibleFromSeq) && rawVisibleFromSeq > 0
    ? rawVisibleFromSeq
    : undefined
  const local = cache.readChatReceipts(host.runtime.config.environment, session.userId, {
    conversationKind: source.kind,
    chatSessionUid: source.ownerRef,
    scopeKey,
    items: queryItems,
    ...(visibleFromSeq === undefined ? {} : { visibleFromSeq }),
  })
  if (local.directPeerReadSequence === undefined && local.summaries.length === 0) return undefined
  return local
}

export async function messageReadReceiptSummaries(host: MembershipAndReadsHost, sourceRef: string, rawItems: readonly ArkmeMessageReadReceiptQueryItem[], options: { signal?: AbortSignal } = {}): Promise<ArkmeMessageReadReceiptSummaryList> {
    const session = await host.runtime.requireSession()
    const source = await requireReadReceiptChatSource(host, sourceRef, session.userId)
    const items = requireReadReceiptItems(host, rawItems)
    let data: Record<string, unknown>
    try {
      data = await sourceChatPost<Record<string, unknown>>(host, source,
        '/api/v1/chats/read-receipts/summary-list',
        {
          chat_session_uid: source.ownerRef,
          items: items.map(item => ({ record_uid: item.itemUid, seq: item.sequence })),
        },
        session,
        options.signal,
      )
    } catch (error) {
      if (isReadReceiptAccessRevokedError(error) && host.runtime.stateStore.readReceipts) {
        try {
          if (source.groupDelegation) {
            host.runtime.stateStore.readReceipts.purgeChatScope(host.runtime.config.environment, session.userId, await memberCacheScope(host, source))
          } else {
            host.runtime.stateStore.readReceipts.purgeChatSession(host.runtime.config.environment, session.userId, source.ownerRef)
          }
        } catch {}
      }
      throw error
    }
    if (stringValue(data.chat_session_uid).trim() !== source.ownerRef) {
      throw new ArkmePluginError('message-read-receipt-invalid-response', '消息已读状态服务返回了不匹配的会话', true, 502)
    }
    const requestedKeys = new Set(items.map(item => readReceiptItemKey(host, item.itemUid, item.sequence)))
    const summaries = new Map<string, ArkmeMessageReadReceiptSummary>()
    for (const raw of listValue(data.items)) {
      const item = objectValue(raw)
      const itemUid = stringValue(item.record_uid).trim()
      const sequence = Math.trunc(numberValue(item.seq))
      const key = readReceiptItemKey(host, itemUid, sequence)
      const rowSessionUid = stringValue(item.chat_session_uid).trim()
      const readCount = Math.trunc(numberValue(item.read_count))
      const unreadCount = Math.trunc(numberValue(item.unread_count))
      const totalMemberCount = Math.trunc(numberValue(item.total_member_count))
      if (!requestedKeys.has(key) || summaries.has(key) || rowSessionUid !== source.ownerRef
        || typeof item.seq !== 'number' || !Number.isSafeInteger(item.seq)
        || typeof item.read_count !== 'number' || !Number.isSafeInteger(item.read_count)
        || typeof item.unread_count !== 'number' || !Number.isSafeInteger(item.unread_count)
        || typeof item.total_member_count !== 'number' || !Number.isSafeInteger(item.total_member_count)
        || readCount < 0 || unreadCount < 0 || totalMemberCount < 0
        || readCount + unreadCount !== totalMemberCount) {
        throw new ArkmePluginError('message-read-receipt-invalid-response', '消息已读状态服务返回无效', true, 502)
      }
      summaries.set(key, {
        itemUid,
        sequence,
        readCount,
        unreadCount,
        totalMemberCount,
        status: totalMemberCount === 0 ? 'unread' : unreadCount === 0 ? 'read' : readCount === 0 ? 'unread' : 'partially_read',
      })
    }
    if (summaries.size !== items.length) {
      throw new ArkmePluginError('message-read-receipt-invalid-response', '消息已读状态服务返回不完整', true, 502)
    }
    const orderedSummaries = items.map(item => summaries.get(readReceiptItemKey(host, item.itemUid, item.sequence))!)
    if (host.runtime.stateStore.readReceipts) {
      try {
        const scopeKey = await memberCacheScope(host, source)
        host.runtime.stateStore.readReceipts.writeChatSummaries(host.runtime.config.environment, session.userId, {
          conversationKind: source.kind,
          chatSessionUid: source.ownerRef,
          scopeKey,
          summaries: orderedSummaries,
        })
      } catch { /* Local read receipt cache persistence must not disrupt authoritative server response. */ }
    }
    return {
      sourceRef,
      conversationKind: source.kind,
      items: orderedSummaries,
    }
  }

export async function messageReadReceiptDetail(host: MembershipAndReadsHost, sourceRef: string, itemUid: string, sequence: number, options: { signal?: AbortSignal; basicOnly?: boolean } = {}): Promise<ArkmeMessageReadReceiptDetail> {
    const session = await host.runtime.requireSession()
    const source = await requireReadReceiptChatSource(host, sourceRef, session.userId)
    if (source.kind !== 'group_chat') {
      throw new ArkmePluginError('message-read-receipt-group-required', '成员已读详情只支持群聊消息；私聊请查询消息已读状态', false, 400)
    }
    const [message] = requireReadReceiptItems(host, [{ itemUid, sequence }])
    const data = await sourceChatPost<Record<string, unknown>>(host, source,
      '/api/v1/chats/read-receipts/detail',
      { chat_session_uid: source.ownerRef, record_uid: message!.itemUid, seq: message!.sequence },
      session,
      options.signal,
    )
    if (stringValue(data.chat_session_uid).trim() !== source.ownerRef
      || stringValue(data.record_uid).trim() !== message!.itemUid
      || typeof data.seq !== 'number' || !Number.isSafeInteger(data.seq)
      || Math.trunc(numberValue(data.seq)) !== message!.sequence) {
      throw new ArkmePluginError('message-read-receipt-invalid-response', '成员已读详情服务返回了不匹配的消息', true, 502)
    }
    const rawMembers = listValue(data.items).map(objectValue)
    const seenUserIds = new Set<number>()
    const receiptMembers = rawMembers.map(item => {
      const userId = Math.trunc(numberValue(item.user_id))
      const readStatus = stringValue(item.read_status).trim()
      const readAtMillis = Math.trunc(numberValue(item.read_at))
      if (typeof item.user_id !== 'number' || !Number.isSafeInteger(item.user_id)
        || typeof item.read_at !== 'number' || !Number.isSafeInteger(item.read_at)
        || !Number.isSafeInteger(userId) || userId <= 0 || userId === session.userId || seenUserIds.has(userId)
        || (readStatus !== 'read' && readStatus !== 'unread') || readAtMillis < 0
        || (readStatus === 'unread' && readAtMillis !== 0)) {
        throw new ArkmePluginError('message-read-receipt-invalid-response', '成员已读详情服务返回无效', true, 502)
      }
      seenUserIds.add(userId)
      return {
        userId,
        readStatus: readStatus === 'read' ? 'read' as const : 'unread' as const,
        readAtMillis,
        remarkName: firstJoinDisplayName(item, [
          'remark', 'remark_name', 'remarkName', 'contact_remark', 'contactRemark',
          'member_remark', 'memberRemark',
        ]),
        memberName: firstJoinDisplayName(item, [
          'member_name', 'memberName', 'nickname', 'nick_name', 'nickName', 'name',
          'user_name', 'userName', 'display_name_snapshot', 'displayNameSnapshot',
        ]),
        userName: firstJoinDisplayName(item, ['display_name', 'displayName']),
      }
    })
    if (options.basicOnly === true) {
      const cache = await host.runtime.stateStore.cachedConversationMembers?.(session.userId, await memberCacheScope(host, source)).catch(() => undefined)
      const cached = new Map(cache?.items.map(member => [member.memberRef, member]))
      const items: ArkmeMessageReadReceiptDetail['items'] = []
      for (const member of receiptMembers) {
        const memberRef = await host.sealChatMemberRef(session.userId, source.ownerRef, member.userId)
        const known = cached.get(memberRef)
        const names = resolveChatMemberDisplayNames({ userId: member.userId,
          remarkCandidates: [member.remarkName], memberNameCandidates: [member.memberName],
          userNameCandidates: [member.userName] })
        const currentName = names.displayName !== '群成员'
        items.push({ memberRef, displayName: currentName ? names.displayName : known?.displayName ?? names.displayName, displayNameIsCurrent: currentName,
          ...(known?.avatarRef === undefined ? {} : { avatarRef: known.avatarRef }), readStatus: member.readStatus,
          ...(member.readStatus === 'read' && member.readAtMillis > 0 ? { readAtMillis: member.readAtMillis } : {}) })
      }
      const readCount = items.filter(member => member.readStatus === 'read').length
      const unreadCount = items.length - readCount
      if (host.runtime.stateStore.readReceipts) {
        try {
          const scopeKey = await memberCacheScope(host, source)
          host.runtime.stateStore.readReceipts.writeChatSummaries(host.runtime.config.environment, session.userId, {
            conversationKind: source.kind,
            chatSessionUid: source.ownerRef,
            scopeKey,
            summaries: [{
              itemUid: message!.itemUid,
              sequence: message!.sequence,
              readCount,
              unreadCount,
              totalMemberCount: items.length,
              status: items.length === 0 ? 'unread' : unreadCount === 0 ? 'read' : readCount === 0 ? 'unread' : 'partially_read',
            }],
          })
        } catch {}
      }
      return { sourceRef, itemUid: message!.itemUid, sequence: message!.sequence, items, readCount,
        unreadCount, totalMemberCount: items.length, presentationComplete: false }
    }
    const userIds = receiptMembers.map(item => item.userId)
    const missingRemarkUserIds = receiptMembers
      .filter(item => item.remarkName === '')
      .map(item => item.userId)
    const [profiles, privateRemarks] = await Promise.all([
      host.profile.publicProfileSummariesByUserIds(
        userIds, session, options.signal,
      ).catch(() => new Map()),
      missingRemarkUserIds.length === 0
        ? Promise.resolve(new Map<number, string>())
        : host.source.privateRemarksByUserIds(
            missingRemarkUserIds,
            options.signal === undefined ? {} : { signal: options.signal },
          ).catch(() => new Map<number, string>()),
    ])
    const members = [] as ArkmeMessageReadReceiptDetail['items']
    for (const item of receiptMembers) {
      const profile = profiles.get(item.userId)
      const { displayName } = resolveChatMemberDisplayNames({
        userId: item.userId,
        remarkCandidates: [item.remarkName, privateRemarks.get(item.userId)],
        memberNameCandidates: [item.memberName],
        userNameCandidates: [item.userName, profile?.displayName],
      })
      members.push({
        memberRef: await host.sealChatMemberRef(session.userId, source.ownerRef, item.userId),
        displayName,
        ...(profile?.avatarUrl === undefined ? {} : {
          avatarRef: await host.profile.sealProfileImageRef(session.userId, item.userId),
        }),
        readStatus: item.readStatus,
        ...(item.readStatus === 'read' && item.readAtMillis > 0 ? { readAtMillis: item.readAtMillis } : {}),
      })
    }
    const readCount = members.filter(member => member.readStatus === 'read').length
    const unreadCount = members.length - readCount
    if (host.runtime.stateStore.readReceipts) {
      try {
        const scopeKey = await memberCacheScope(host, source)
        host.runtime.stateStore.readReceipts.writeChatSummaries(host.runtime.config.environment, session.userId, {
          conversationKind: source.kind,
          chatSessionUid: source.ownerRef,
          scopeKey,
          summaries: [{
            itemUid: message!.itemUid,
            sequence: message!.sequence,
            readCount,
            unreadCount,
            totalMemberCount: members.length,
            status: members.length === 0 ? 'unread' : unreadCount === 0 ? 'read' : readCount === 0 ? 'unread' : 'partially_read',
          }],
        })
      } catch {}
    }
    return {
      sourceRef,
      itemUid: message!.itemUid,
      sequence: message!.sequence,
      readCount,
      unreadCount,
      totalMemberCount: members.length,
      items: members,
    }
  }

export async function requireReadReceiptChatSource(host: MembershipAndReadsHost, sourceRef: string, userId: number): Promise<ArkmeSourceRefPayload & {
    kind: 'private_chat' | 'group_chat'
  }> {
    const source = await host.source.openSourceRef(sourceRef, userId)
    if (source.kind !== 'private_chat' && source.kind !== 'group_chat') {
      throw new ArkmePluginError('message-read-receipt-chat-required', '消息已读状态只支持私聊或群聊', false, 400)
    }
    return source as ArkmeSourceRefPayload & { kind: 'private_chat' | 'group_chat' }
  }

export function requireReadReceiptItems(host: MembershipAndReadsHost, rawItems: readonly ArkmeMessageReadReceiptQueryItem[]): ArkmeMessageReadReceiptQueryItem[] {
    if (rawItems.length < 1 || rawItems.length > ARKME_MESSAGE_READ_RECEIPT_MAX_ITEMS) {
      throw new ArkmePluginError(
        'message-read-receipt-items-invalid',
        `消息已读状态每次需要 1 至 ${String(ARKME_MESSAGE_READ_RECEIPT_MAX_ITEMS)} 条消息`,
        false,
        400,
      )
    }
    const seen = new Set<string>()
    return rawItems.map(raw => {
      const itemUid = raw.itemUid.trim()
      const sequence = Math.trunc(raw.sequence)
      const key = readReceiptItemKey(host, itemUid, sequence)
      if (itemUid === '' || itemUid.length > 256 || !Number.isSafeInteger(raw.sequence) || sequence <= 0 || seen.has(key)) {
        throw new ArkmePluginError('message-read-receipt-items-invalid', '消息已读状态参数无效或重复', false, 400)
      }
      seen.add(key)
      return { itemUid, sequence }
    })
  }

export function readReceiptItemKey(host: MembershipAndReadsHost, itemUid: string, sequence: number): string {
    return `${itemUid}\u0000${String(sequence)}`
  }

export async function resolvePrivateChatPeer(host: MembershipAndReadsHost, sourceRef: string, signal?: AbortSignal): Promise<{ userId: number; displayName: string }> {
    const session = await host.runtime.requireSession()
    const source = await host.source.openSourceRef(sourceRef, session.userId)
    if (source.kind !== 'private_chat') {
      throw new ArkmePluginError('user-ban-private-chat-required', '封禁操作仅支持一对一私聊用户', false)
    }
    const peerIds = [...new Set((await host.rawChatMembers(source, true, session, signal))
      .map(item => Math.trunc(numberValue(item.user_id)))
      .filter(userId => Number.isSafeInteger(userId) && userId > 0 && userId !== session.userId))]
    if (peerIds.length !== 1) {
      throw new ArkmePluginError('user-ban-peer-invalid', '无法确认当前私聊用户，请刷新会话后重试', true, 409)
    }
    return { userId: peerIds[0]!, displayName: source.displayName }
  }

export async function rawChatMembers(host: MembershipAndReadsHost, source: ArkmeSourceRefPayload, activeOnly: boolean, session: ArkmeSessionCredentials, signal?: AbortSignal): Promise<Record<string, unknown>[]> {
    const data = await sourceChatPost<Record<string, unknown>>(host, source,
      '/api/v1/chats/members/list',
      { chat_session_uid: source.ownerRef, active_only: activeOnly },
      session,
      signal,
    )
    return listValue(data.items).map(objectValue)
  }

export async function projectChatMembers(host: MembershipAndReadsHost, chatSessionUid: string, rawItems: Record<string, unknown>[], session: ArkmeSessionCredentials, options: ChatMemberProjectionOptions): Promise<ArkmeConversationMemberItem[]> {
    const userIds = rawItems.map(item => Math.trunc(numberValue(item.user_id)))
      .filter(userId => Number.isSafeInteger(userId) && userId > 0)
    const [profiles, viewerLabels] = await Promise.all([
      options.basicOnly ? Promise.resolve(new Map()) : options.profiles !== undefined ? Promise.resolve(options.profiles)
        : host.profile.publicProfileSummariesByUserIds(userIds, session, options.signal).catch(() => new Map()),
      options.includeViewerLabels
        ? host.source.privateChatViewerLabelsByUserIds(userIds, {
            ...(options.signal === undefined ? {} : { signal: options.signal }),
          }).catch(() => new Map())
        : Promise.resolve(new Map<number, ArkmePrivateChatViewerLabel>()),
    ])
    const members: ArkmeConversationMemberItem[] = []
    for (const item of rawItems) {
      const userId = recordOwnerId(item.user_id)
      if (!userId) continue
      const profile = typeof userId === 'number' ? profiles.get(userId) : undefined
      const viewerLabel = typeof userId === 'number' ? viewerLabels.get(userId) : undefined
      const names = projectChatMemberDisplayNames(
        item, userId, viewerLabel?.remark, profile?.displayName,
      )
      const { displayName, memberName, secondaryName } = names
      const { mentionDisplayName, mentionSecondaryName } = projectChatMemberMentionDisplayNames(
        names, [viewerLabel?.remark, item.remark], userId,
      )
      const role = chatMemberRole(item.role)
      const status = chatMemberStatus(item.status)
      const extra = parsedObject(item.extra)
      const statsKnown = Number.isSafeInteger(extra.record_count) && numberValue(extra.record_count) >= 0
        && Number.isSafeInteger(extra.mention_count) && numberValue(extra.mention_count) >= 0
      members.push({
        memberRef: await host.sealChatMemberRef(session.userId, chatSessionUid, userId),
        ...(options.includeHumanMentionRefs && typeof userId === 'number' && status === 'active' && userId !== session.userId ? {
          mentionRef: await host.sealChatHumanMentionRef(session.userId, chatSessionUid, userId, mentionDisplayName),
          mentionDisplayName,
          ...(mentionSecondaryName === '' ? {} : { mentionSecondaryName }),
        } : {}),
        displayName,
        ...(memberName === '' ? {} : { memberName }),
        ...(secondaryName === '' ? {} : { secondaryName }),
        ...(profile?.avatarUrl === undefined || typeof userId !== 'number' ? {} : { avatarRef: await host.profile.sealProfileImageRef(session.userId, userId) }),
        role,
        status,
        isSelf: userId === session.userId,
        isOwner: role === 'owner',
        joinedAtMillis: Math.max(0, Math.trunc(numberValue(item.join_at))),
        statsKnown,
        recordCount: statsKnown ? numberValue(extra.record_count) : 0,
        mentionCount: statsKnown ? numberValue(extra.mention_count) : 0,
      })
    }
    const roleRank = (role: ArkmeGroupMemberRole) => role === 'owner' ? 0 : role === 'admin' ? 1 : role === 'member' ? 2 : 3
    members.sort((left, right) => roleRank(left.role) - roleRank(right.role)
      || (right.status === 'active' ? 1 : 0) - (left.status === 'active' ? 1 : 0)
      || left.joinedAtMillis - right.joinedAtMillis
      || left.displayName.localeCompare(right.displayName))
    return members
  }

export async function projectUnifiedMemberJoins(host: MembershipAndReadsHost, payloads: Record<string, unknown>[], source: ArkmeSourceRefPayload, session: ArkmeSessionCredentials, signal?: AbortSignal, profileBudgetMillis = 400, onProfileTimeout?: () => void): Promise<(ArkmeTimelineMemberJoinEvent | undefined)[]> {
    signal?.throwIfAborted()
    const MEMBER_JOIN_PROFILE_BACKFILL_TIMEOUT_MS = 10_000
    // Only the current page is hydrated. ProfileService owns caching and 50-user batches.
    const rows = payloads.map(payload => {
      const userId = integerLikeValue(payload.user_id)
      const extra = parsedObject(payload.extra_json)
      const displayName = firstUsableChatMemberName([
        payload.group_display_name, payload.display_name, payload.display_name_snapshot,
        extra.invitee_display_name, extra.joined_display_name, extra.join_display_name,
      ], userId)
      return { payload, userId, displayName, inviter: memberJoinSource(extra) }
    })
    const names = new Map(rows.filter(row => row.displayName && row.userId > 0).map(row => [row.userId, row.displayName]))
    for (const row of rows) {
      if (row.inviter.userId > 0 && row.inviter.displayName && !names.has(row.inviter.userId)) names.set(row.inviter.userId, row.inviter.displayName)
    }
    const missingIds = [...new Set(rows.flatMap(row => [row.userId, row.inviter.userId]).filter(id => id > 0 && !names.has(id)))]
    if (missingIds.length) {
      const backfillController = new AbortController()
      const backfillTimeoutMs = Math.max(profileBudgetMillis, MEMBER_JOIN_PROFILE_BACKFILL_TIMEOUT_MS)
      const backfillTimer = setTimeout(() => {
        backfillController.abort(new DOMException('TimeoutError', 'TimeoutError'))
      }, backfillTimeoutMs)
      backfillTimer.unref?.()
      const onCallerAbort = () => {
        backfillController.abort(signal?.reason)
      }
      if (signal?.aborted) {
        clearTimeout(backfillTimer)
        signal.throwIfAborted()
      }
      signal?.addEventListener('abort', onCallerAbort, { once: true })

      let lookupFailed = false
      let rawLookup: ReturnType<ProfileService['publicProfileSummariesByUserIds']>
      try {
        rawLookup = host.profile.publicProfileSummariesByUserIds(missingIds, session, backfillController.signal)
      } catch (err) {
        clearTimeout(backfillTimer)
        signal?.removeEventListener('abort', onCallerAbort)
        rawLookup = Promise.reject(err)
      }
      const lookupPromise = rawLookup
        .catch(() => {
          lookupFailed = true
          return new Map<number, { displayName?: string }>()
        })
        .finally(() => {
          clearTimeout(backfillTimer)
          signal?.removeEventListener('abort', onCallerAbort)
        })

      let budgetTimedOut = false
      const profiles = await new Promise<ReadonlyMap<number, { displayName?: string }>>(resolve => {
        let settled = false
        const finish = (value: ReadonlyMap<number, { displayName?: string }>, timedOut: boolean) => {
          if (settled) return
          settled = true
          clearTimeout(budgetTimer)
          signal?.removeEventListener('abort', onWaitAbort)
          if (timedOut) {
            budgetTimedOut = true
            // Detach per-request abort once we return early so response teardown does not
            // kill the bounded background cache fill needed by the next compensation refresh.
            signal?.removeEventListener('abort', onCallerAbort)
          }
          resolve(value)
        }
        const budgetTimer = setTimeout(() => {
          finish(new Map(), true)
        }, profileBudgetMillis)
        const onWaitAbort = () => {
          finish(new Map(), false)
        }
        signal?.addEventListener('abort', onWaitAbort, { once: true })
        void lookupPromise.then(result => {
          finish(result, false)
        })
      })

      for (const [id, profile] of profiles) {
        const name = firstUsableChatMemberName([profile.displayName], id)
        if (name) names.set(id, name)
      }
      if ((lookupFailed || budgetTimedOut) && !signal?.aborted && missingIds.some(id => !names.has(id))) onProfileTimeout?.()
    }
    signal?.throwIfAborted()
    const signingKey = await host.runtime.stateStore.uniqueCode()
    const results: (ArkmeTimelineMemberJoinEvent | undefined)[] = []
    for (const row of rows) {
      signal?.throwIfAborted()
      if (row.userId <= 0) { results.push(undefined); continue }
      const occurredAtMillis = normalizedJoinTimestamp(row.payload.join_at)
      const eventId = `arkme-chat-join-v1.${createHmac('sha256', signingKey).update(`${session.userId}|${source.ownerRef}|${row.userId}|${occurredAtMillis}`).digest('base64url')}`
      const inviteeMemberRef = await host.sealChatMemberRef(session.userId, source.ownerRef, row.userId)
      const inviteeDisplayName = names.get(row.userId) || '群成员'
      const invitees = [{ memberRef: inviteeMemberRef,
        displayName: inviteeDisplayName, isSelf: row.userId === session.userId }]
      const rawWarning = objectValue(row.payload.moderation_warning)
      const moderationWarning = rawWarning.active === true ? (() => {
        const selfView = rawWarning.self_view === true
        const text = (selfView
          ? stringValue(rawWarning.self_notice_text).trim() || '因你近期多次被移出群聊并撤回消息，本次入群已向群主及全体群成员展示风险提示，请遵守群聊规范'
          : stringValue(rawWarning.notice_text).trim() || '该用户近期多次因群内消息违规被其他群主移出，请注意甄别')
        return {
          active: true,
          selfView,
          viewerCanRemove: !selfView && rawWarning.viewer_can_remove === true,
          text,
          targetMemberRef: inviteeMemberRef,
          targetDisplayName: inviteeDisplayName,
        }
      })() : undefined
      const base = { eventId, occurredAtMillis, invitees, ...(moderationWarning === undefined ? {} : { moderationWarning }) }
      const inviterId = row.inviter.userId
      results.push(inviterId > 0 || row.inviter.displayName ? {
        ...base, action: row.inviter.action,
        inviter: { ...(inviterId > 0 ? { memberRef: await host.sealChatMemberRef(session.userId, source.ownerRef, inviterId) } : {}),
          displayName: names.get(inviterId) || row.inviter.displayName || '群成员', isSelf: inviterId === session.userId },
      } : { ...base, action: 'join' })
    }
    return results
  }
