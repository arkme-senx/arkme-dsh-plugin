// PARITY_SPEC: docs/feature-parity/group-anti-spam-governance.md
import { ConversationRecallOwner, recallChatCodec, recallUnavailableError } from '../conversation-recall-service.js'
import type { RecallCommand } from '../../conversation-recall.js'
import { GroupRepresentationCodec } from '../group-representation.js'
import { quoteContext, readMessageQuote, quoteCanonicalText, quoteMatchesCanonical, quoteSourceContent, type ArkmeMessageQuote } from '../../message-quote.js'
import { underlineCapabilities, underlineId, readUnderlineSnapshot, type MessageUnderlineCapabilities, type MessageUnderlineChange } from '../../message-annotations.js'
import type { RecordEditHistoryTarget } from '../record-edit-history-service.js'
import { recordOwnerId, type RecordOwnerId } from '../../record-owner-id.js'
import { recordDeletionCapability } from '../../record-deletion-ref.js'
import { sealRecordTopicAssignmentRef } from '../../record-topic-assignment-ref.js'
import { arkmeRecordTextFormat } from '../../markdown.js'
import { createHash, createHmac, randomUUID, timingSafeEqual } from 'node:crypto'
import { arkmeEmojiTokenSafePrefix } from '../../arkme-emoji-text.js'
import type { ArkmeSessionCredentials } from '../../keychain-store.js'
import type { ArkmeMessageSnapshotDetail, ArkmeMessageReportResult, ArkmeMessageWithdrawalResult, ArkmeRecordLocationCapture, ArkmeSourceSendResult, ArkmeTimelineItem, ArkmeUploadedAsset } from '../../types.js'
import { MediaService, type ArkmeChatMediaSource } from '../media-service.js'
import { arkmePrivacyLockedRecord } from '../privacy-visibility.js'
import { isAuthoritativeActiveV1Record, isRecordCreateRejection, isRecordStaleVersionError, parsePositiveRecordInt, readPersonalRecordWriteReceipt, reconcileSelfFeedSuperseded, STALE_PERSONAL_SEND_AT_MS, type PersonalRecordWriteReceipt } from '../record-service.js'
import { ArkmePluginError, objectValue, stringValue } from '../service.js'
import type { ArkmeSourceRefPayload } from '../source-service.js'
import { type ChatServiceCore, type ArkmeChatHumanMentionRefPayload, type ArkmeChatMemberRefPayload, type ArkmeJoinRestrictionCursorPayload, type ArkmeMessageActionRefPayload, type ArkmeMessageRefPayload, type ArkmeMessageWithdrawalRefPayload, type ArkmeModerationLogCursorPayload, type ArkmeRetroactivePurgeRefPayload, type ArkmeSentMessageActionInput, CHAT_HUMAN_MENTION_REF_PREFIX, CHAT_MEMBER_REF_PREFIX, JOIN_RESTRICTION_CURSOR_PREFIX, MESSAGE_WITHDRAWAL_REF_PREFIX, MODERATION_LOG_CURSOR_PREFIX, RETROACTIVE_PURGE_REF_PREFIX, arkmeReconcileCreationBackgroundPayload, decodeOpaqueJson, encodeOpaqueJson, firstSnapshotText, firstUsableChatMemberName, integerLikeValue, listValue, mergeSnapshotLocationContext, nonNegativeNumberValue, normalizePurgeStatus, normalizedJoinDisplayName, numberValue, parsedObject, projectChatMemberDisplayNames, snapshotBackgroundAmplitudes, snapshotBackgroundMediaAssets, snapshotBackgroundValuesFromChatRaw, snapshotDetailFromChatRaw, snapshotLocationContext, sourceChatPost } from './shared.js'

export interface MessageStateAndTokensHost extends ChatServiceCore {
  delegatedMediaSource(source: ArkmeSourceRefPayload, raw: Record<string,unknown>): Promise<ArkmeChatMediaSource|undefined>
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
  openMessageActionRef(actionRef: string, expectedUserId: number, source: ArkmeSourceRefPayload): Promise<ArkmeMessageActionRefPayload>
  openMessageRef(messageRef: string, expectedUserId: number): Promise<ArkmeMessageRefPayload>
  openSignedOpaquePayload(reference: string, prefix: string, code: string, message: string): Promise<Record<string, unknown>>
  rawChatMembers(source: ArkmeSourceRefPayload, activeOnly: boolean, session: ArkmeSessionCredentials, signal?: AbortSignal): Promise<Record<string, unknown>[]>
  scopedMessageSource(reference: {chatSessionUid:string;audienceKey?:string}, session: ArkmeSessionCredentials, sourceRef?: string): Promise<ArkmeSourceRefPayload|undefined>
  sealChatMemberRef(viewerUserId: number, chatSessionUid: string, targetUserId: RecordOwnerId, signingKey?: string): Promise<string>
  sealMessageActionRef(payload: ArkmeMessageActionRefPayload, signingKey: string): string
  sourceUnderlineCapabilities(sourceRef: string, signal?: AbortSignal): Promise<MessageUnderlineCapabilities>
  withConfirmedSendReferences(sent: ArkmeSourceSendResult, session: ArkmeSessionCredentials, input: ArkmeSentMessageActionInput): Promise<ArkmeSourceSendResult>
}

export async function scopedMessageSource(host: MessageStateAndTokensHost, reference:{chatSessionUid:string;audienceKey?:string}, session:ArkmeSessionCredentials, sourceRef?:string): Promise<ArkmeSourceRefPayload|undefined> {
    if(sourceRef===undefined) {
      if(reference.audienceKey!==undefined)throw new ArkmePluginError('message-source-required','该群消息操作需要原团队来源，请重新打开',false,403)
      return undefined
    }
    const source=await host.source.openSourceRef(sourceRef,session.userId)
    const audience=source.groupDelegation?await host.source.sourceScopeKey(source):undefined
    if(source.kind!=='group_chat'||source.ownerRef!==reference.chatSessionUid||audience!==reference.audienceKey)throw new ArkmePluginError('message-source-mismatch','消息操作与当前群来源不匹配，请刷新后重试',false,403)
    return source
  }

export async function reportMessage(host: MessageStateAndTokensHost, messageRef:string, reportType:1|2|3|4, options:{sourceRef?:string;reason?:string;requestUid?:string;signal?:AbortSignal}={}): Promise<ArkmeMessageReportResult> {
    const session=await host.runtime.requireSession(),reference=await host.openMessageRef(messageRef,session.userId)
    const source=await host.scopedMessageSource(reference,session,options.sourceRef),reason=options.reason?.trim()??''
    if(![1,2,3,4].includes(reportType)||(reportType===4&&reason==='')||[...reason].length>500)throw new ArkmePluginError('message-report-invalid','举报类型或补充说明无效',false)
    const body={chat_session_uid:reference.chatSessionUid,rel_uid:reference.relationUid,...(options.requestUid?.trim()?{request_uid:options.requestUid.trim()}:{}),report_type:reportType,...(reason?{reason}:{})}
    const data=source?await sourceChatPost<Record<string,unknown>>(host, source,'/api/v1/chats/report',body,session,options.signal):await host.runtime.authenticatedChatPost<Record<string,unknown>>('/api/v1/chats/report',body,session,options.signal)
    const report=objectValue(data.report),reportUid=stringValue(report.report_uid).trim()
    if(!reportUid)throw new ArkmePluginError('message-report-invalid-response','举报服务返回无效',true,502)
    return {messageRef,reportUid,status:numberValue(report.status)}
  }

export async function withChatRecall<T>(host: MessageStateAndTokensHost, sourceRef: string, signal: AbortSignal | undefined, run: (owner: ConversationRecallOwner, chatUid: string, userId: number) => Promise<T>): Promise<T> {
    const session = await host.runtime.requireSession()
    const source = await host.source.openSourceRef(sourceRef, session.userId)
    if ((source.kind !== 'private_chat' && source.kind !== 'group_chat') || source.groupDelegation) {
      throw new ArkmePluginError('recall-source-invalid', '此对话不支持查看或修改撤回设置', false, 403)
    }
    const assertCurrent = async () => {
      signal?.throwIfAborted()
      const current = await host.runtime.accountScopedSession()
      if (current?.userId !== session.userId || current.refreshToken !== session.refreshToken) {
        throw new ArkmePluginError('account-changed', '登录账号已变化，请重新打开对话', false, 409)
      }
    }
    const codec = recallChatCodec(await host.runtime.stateStore.uniqueCode(), host.runtime.config.environment, session.userId, source.ownerRef)
    const owner = new ConversationRecallOwner({ kind: source.kind, uid: source.ownerRef }, session.userId, async (path, body, read) => {
      await assertCurrent()
      const value = await sourceChatPost(host, source, '/api/v1/chats/messages/' + path, body, session, signal,
        read ? { lane: 'interactive-read', bypassCache: true, cancelWhenUnobserved: true, stringIdFields: ['actor_user_id'] }
          : { trackWriteOutcome: true, stringIdFields: ['actor_user_id'] })
      await assertCurrent()
      return value
    }, codec)
    return run(owner, source.ownerRef, session.userId)
  }

export async function recallPolicy(host: MessageStateAndTokensHost, sourceRef: string, signal?: AbortSignal) {
    return withChatRecall(host, sourceRef, signal, owner => owner.policy())
  }

export async function changeRecallPolicy(host: MessageStateAndTokensHost, sourceRef: string, command: RecallCommand, signal?: AbortSignal) {
    return withChatRecall(host, sourceRef, signal, async (owner, chatUid, userId) => {
      const sourceKey = await host.source.chatDirectorySourceKey(userId, chatUid)
      const event = await owner.change(command)
      host.realtime?.scheduleChatSessionProjection?.(chatUid, 0, undefined, false, true, 0, event.createdAtMillis || Date.now())
      return { event, sourceKey }
    })
  }

export async function recallSnapshot(host: MessageStateAndTokensHost, sourceRef: string, snapshotRef: string, signal?: AbortSignal) {
    return withChatRecall(host, sourceRef, signal, owner => owner.snapshot(snapshotRef))
  }

export async function changeChatMessage(host: MessageStateAndTokensHost, sourceRef: string, actionRef: string, action: 'delete' | 'recall', signal?: AbortSignal) {
    if (action !== 'delete' && action !== 'recall') throw new TypeError('Unsupported message action')
    const session = await host.runtime.requireSession()
    const source = await host.source.openSourceRef(sourceRef, session.userId)
    if (source.kind !== 'private_chat' && source.kind !== 'group_chat') throw new ArkmePluginError('chat-message-action-invalid', '仅支持私聊和群聊消息', false, 400)
    const reference = await host.openMessageActionRef(actionRef, session.userId, source)
    if (reference.sourceKind !== 'chat_relation' || !reference.relationUid || reference.chatSessionUid !== source.ownerRef) {
      throw new ArkmePluginError('chat-message-action-invalid', '请重新选择会话中的消息', false, 400)
    }
    if ((await host.runtime.requireSession()).userId !== session.userId) throw new ArkmePluginError('account-changed', '账号已切换', false, 409)
    const path = action === 'delete' ? '/api/v1/chats/messages/delete/v2' : '/api/v1/chats/messages/recall'
    const data = await sourceChatPost<Record<string, unknown>>(host, source, path,
      { chat_session_uid: reference.chatSessionUid, rel_uid: reference.relationUid }, session, signal, { trackWriteOutcome: true })
      .catch(error => { throw (action === 'recall' ? recallUnavailableError(error) : undefined) ?? error })
    const changedAtMillis = numberValue(action === 'delete' ? data.deleted_at : data.withdrawn_at)
    if (data.chat_session_uid !== reference.chatSessionUid || data.rel_uid !== reference.relationUid || !Number.isSafeInteger(changedAtMillis) || changedAtMillis <= 0) {
      throw new ArkmePluginError('chat-message-action-unconfirmed', '无法确认消息操作结果', true, 502)
    }
    if ((await host.runtime.requireSession()).userId !== session.userId) throw new ArkmePluginError('account-changed', '账号已切换', false, 409)
    if (!source.groupDelegation) {
      host.realtime?.scheduleChatSessionProjection?.(reference.chatSessionUid, reference.sourceSequence, undefined, false, true, 0, changedAtMillis)
    }
    return {
      timelineItemKey: await host.source.chatTimelineItemKey(session.userId, reference.chatSessionUid, reference.relationUid),
      sourceKey: await host.source.chatDirectorySourceKey(session.userId, reference.chatSessionUid),
      throughSequence: reference.sourceSequence,
      changedAtMillis,
      ...(action === 'recall' && !source.groupDelegation ? {
        snapshotRef: recallChatCodec(await host.runtime.stateStore.uniqueCode(), host.runtime.config.environment,
          session.userId, source.ownerRef).seal(reference.relationUid, 'snapshot'),
      } : {}),
    }
  }

export async function withdrawGroupMessage(host: MessageStateAndTokensHost, messageWithdrawalRef:string, options:{sourceRef?:string;signal?:AbortSignal}={}): Promise<ArkmeMessageWithdrawalResult> {
    const session=await host.runtime.requireSession(),normalized=messageWithdrawalRef.trim(),reference=await openMessageWithdrawalRef(host, normalized,session.userId)
    const source=await host.scopedMessageSource(reference,session,options.sourceRef),body={chat_session_uid:reference.chatSessionUid,rel_uid:reference.relationUid}
    const data=source?await sourceChatPost<Record<string,unknown>>(host, source,'/api/v1/chats/messages/withdraw',body,session,options.signal):await host.runtime.authenticatedChatPost<Record<string,unknown>>('/api/v1/chats/messages/withdraw',body,session,options.signal)
    const at=numberValue(data.withdrawn_at)
    if(stringValue(data.chat_session_uid).trim()!==reference.chatSessionUid||stringValue(data.rel_uid).trim()!==reference.relationUid||!Number.isSafeInteger(at)||at<=0||typeof data.already_withdrawn!=='boolean')throw new ArkmePluginError('message-withdraw-invalid-response','撤回服务返回无效',true,502)
    if (!source?.groupDelegation) {
      host.realtime?.scheduleChatSessionProjection?.(reference.chatSessionUid, 0, undefined, false, true, 0, at)
    }
    return {messageWithdrawalRef:normalized,timelineItemKey:await host.source.chatTimelineItemKey(session.userId,reference.chatSessionUid,reference.relationUid),withdrawnAtMillis:at,alreadyWithdrawn:data.already_withdrawn}
  }

export async function reactionTarget(host: MessageStateAndTokensHost, sourceRef: string, messageActionRef: string): Promise<import('../reaction-service.js').ReactionWireTarget> {
    const session = await host.runtime.requireSession()
    const source = await host.source.openSourceRef(sourceRef.trim(), session.userId)
    const reference = await host.openMessageActionRef(messageActionRef, session.userId, source)
    if (reference.sourceKind === 'record') return { record_uid: reference.recordUid, owned: true }
    return { chat_session_uid: reference.chatSessionUid, rel_uid: reference.relationUid, ...(source.groupDelegation ? {chatAccessRef: source.groupDelegation.accessRef} : {}) }
  }

export async function reactionActorReferences(host: MessageStateAndTokensHost, sourceRef: string, userIds: readonly number[]): Promise<Map<number, string>> {
    const session = await host.runtime.requireSession()
    const source = await host.source.openSourceRef(sourceRef, session.userId)
    if (source.kind !== 'private_chat' && source.kind !== 'group_chat') return new Map()
    return new Map(await Promise.all([...new Set(userIds)].map(async id =>
      [id, await host.sealChatMemberRef(session.userId, source.ownerRef, id)] as const)))
  }

/** Keep viewer-owned remarks separate from group nicknames and public profiles. */
export async function reactionActorLabels(host: MessageStateAndTokensHost, sourceRef: string, userIds: readonly number[], signal?: AbortSignal): Promise<Map<number, { remark: string; groupNickname: string }>> {
    const session = await host.runtime.requireSession()
    const source = await host.source.openSourceRef(sourceRef.trim(), session.userId)
    const names = new Map<number, { remark: string; groupNickname: string }>()
    if (source.kind !== 'group_chat' && source.kind !== 'private_chat') return names
    const ids = [...new Set(userIds)].sort((left, right) => left - right)
    for (let offset = 0; offset < ids.length; offset += 50) {
      signal?.throwIfAborted()
      const batch = ids.slice(offset, offset + 50)
      const data = await host.memberRead(session, source, '/api/v1/chats/members/by-user-ids', {
        chat_session_uid: source.ownerRef, user_ids: batch, active_only: true, include_stats: false,
      }, signal, 5_000)
      const items = listValue(data.items).map(objectValue)
      if (stringValue(data.chat_session_uid) !== source.ownerRef || !Array.isArray(data.items)
        || items.length > batch.length || items.some(item => !batch.includes(numberValue(item.user_id)) || numberValue(item.status) !== 1)) {
        throw new ArkmePluginError('member-presentation-invalid-response', '成员资料响应无效', true, 502)
      }
      for (const item of items) {
        const userId = numberValue(item.user_id)
        const groupNickname = source.kind === 'group_chat' ? firstUsableChatMemberName([item.display_name_snapshot], userId) : ''
        const remark = userId === session.userId ? '' : normalizedJoinDisplayName(item.remark)
        names.set(userId, { remark, groupNickname })
      }
    }
    return names
  }

export async function underlineContext(host: MessageStateAndTokensHost, sourceRef: string) {
    const session = await host.runtime.requireSession()
    const source = await host.source.openSourceRef(sourceRef.trim(), session.userId)
    if (source.groupDelegation) await host.source.authorizeGroupDelegation(source,session)
    const chat = source.kind === 'private_chat' || source.kind === 'group_chat'
    if (!chat && !['send_to_self', 'default_category', 'topic'].includes(source.kind)) throw new ArkmePluginError('underline-source-invalid', '当前来源不支持标记', false, 403)
    const post = (action: string, body: Record<string, unknown>, signal?: AbortSignal) =>
      host.runtime.authenticatedPost<Record<string, unknown>>(`/api/v1/records/annotations/${action}`, body, session, signal,
        ...(source.groupDelegation ? [{ chatAccessRef: source.groupDelegation.accessRef, cacheMs: 0, bypassCache: true, ...(action === 'create' || action === 'remove' ? {trackWriteOutcome:true} : {}) }] : action === 'create' || action === 'remove' ? [{ trackWriteOutcome: true }] : []))
    return { session, source, chat, post }
  }

export async function localMarkContext(host: MessageStateAndTokensHost, sourceRef: string) {
    const { session, source, chat } = await underlineContext(host, sourceRef)
    const store = host.runtime.stateStore.messageMarks
    if (!store) throw new ArkmePluginError('local-mark-storage-unavailable', '本机标记存储暂不可用，请重试', true, 503)
    // Stable, authenticated identities survive signed-ref rotation and client port changes.
    const scope = JSON.stringify([host.runtime.config.environment, session.userId, chat ? 'chat' : 'self', chat ? source.ownerRef : '', ...(source.groupDelegation ? [await host.source.sourceScopeKey(source)] : [])])
    const resolve = async (actionRef: string) => {
      const target = await host.openMessageActionRef(actionRef, session.userId, source)
      const key = JSON.stringify([target.recordOwnerUserId, target.recordUid, chat ? target.relationUid : '', chat ? target.sourceSequence : ''])
      const content = { title: target.title, textContent: target.textContent, textFormat: target.textFormat ?? 'plain' }
      return { key, content, digest: createHash('sha256').update(quoteSourceContent(content)).digest('hex') }
    }
    const assertAccount = async () => {
      if (source.groupDelegation) await host.source.authorizeGroupDelegation(source,session)
      if ((await host.runtime.requireSession()).userId !== session.userId) throw new ArkmePluginError('local-mark-account-changed', '账号已切换，请重新选择', false, 403)
    }
    return { store, scope, session, resolve, assertAccount }
  }

export async function sourceLocalMarkCapabilities(host: MessageStateAndTokensHost, sourceRef: string) {
    await localMarkContext(host, sourceRef)
    return { supported: true, maxLength: 2000, storage: 'local' as const }
  }

export async function sourceLocalMarks(host: MessageStateAndTokensHost, sourceRef: string, actionRefs: readonly string[]) {
    if (!actionRefs.length || actionRefs.length > 40 || new Set(actionRefs).size !== actionRefs.length) throw new ArkmePluginError('local-mark-targets-invalid', '标记读取范围无效', false)
    const { store, scope, session, resolve, assertAccount } = await localMarkContext(host, sourceRef)
    const targets = await Promise.all(actionRefs.map(resolve))
    await assertAccount()
    return targets.map((target, index) => ({ actionRef: actionRefs[index]!, snapshot: store.read(scope, target.key, session.userId, target.digest) }))
  }

export async function changeSourceLocalMark(host: MessageStateAndTokensHost, sourceRef: string, actionRef: string, change: MessageUnderlineChange) {
    if (!change || !underlineId(change.operationId) || (change.kind !== 'add' && change.kind !== 'remove')
      || (change.kind === 'remove' && !underlineId(change.annotationId))) throw new ArkmePluginError('local-mark-change-invalid', '标记操作无效', false)
    const { store, scope, session, resolve, assertAccount } = await localMarkContext(host, sourceRef)
    const target = await resolve(actionRef)
    const anchor = change.kind === 'add' ? readMessageQuote(change.anchor) : undefined
    if (change.kind === 'add' && (!anchor || anchor.text.length > 2000 || anchor.sourceDigest !== target.digest
      || !quoteMatchesCanonical(anchor, quoteCanonicalText(target.content)))) throw new ArkmePluginError('local-mark-source-changed', '选区与原文不一致，请重新选择', false, 409)
    await assertAccount()
    try {
      return store.change(scope, target.key, session.userId, target.digest, change.kind === 'add'
        ? { kind: 'add', operationId: change.operationId, anchor: anchor! }
        : { kind: 'remove', operationId: change.operationId, annotationId: change.annotationId })
    } catch (error) {
      throw new ArkmePluginError('local-mark-save-failed', `本机标记未保存，已恢复。${error instanceof Error ? error.message : '请重试'}`, true, 500)
    }
  }

export async function captureSourceMessageAnchor(host: MessageStateAndTokensHost, sourceRef: string, actionRef: string, start: number, end: number): Promise<ArkmeMessageQuote> {
    const { session, source } = await underlineContext(host, sourceRef)
    const target = await host.openMessageActionRef(actionRef, session.userId, source)
    const content = { title: target.title, textContent: target.textContent, textFormat: target.textFormat ?? 'plain' }
    const canonical = quoteCanonicalText(content), text = canonical.slice(start, end)
    const bisects = (offset: number) => offset > 0 && offset < canonical.length
      && /[\uD800-\uDBFF]/u.test(canonical[offset - 1]!) && /[\uDC00-\uDFFF]/u.test(canonical[offset]!)
    if (!Number.isSafeInteger(start) || !Number.isSafeInteger(end) || start < 0 || end > canonical.length || end <= start || bisects(start) || bisects(end)) throw new ArkmePluginError('message-quote-range-invalid', '选区范围无效，请重新读取原文', false)
    const anchor = readMessageQuote({ version: 1, projection: 'arkme-text-v1', start, end, text,
      ...quoteContext(canonical, start, end), sourceDigest: createHash('sha256').update(quoteSourceContent(content)).digest('hex') })
    if (!anchor) throw new ArkmePluginError('message-quote-range-invalid', '选区需包含完整文字，最多 2000 字符', false)
    return anchor
  }

export async function sourceUnderlineCapabilities(host: MessageStateAndTokensHost, sourceRef: string, signal?: AbortSignal) {
    const { post } = await underlineContext(host, sourceRef)
    try { return { ...underlineCapabilities((await post('capabilities', {}, signal)).underline), storage: 'cloud' as const } }
    catch (error) {
      if (error instanceof ArkmePluginError && [404, 405, 501].includes(error.upstreamStatus ?? error.httpStatus)) return underlineCapabilities(undefined)
      throw error
    }
  }

export async function sourceUnderlines(host: MessageStateAndTokensHost, sourceRef: string, actionRefs: readonly string[], signal?: AbortSignal) {
    if (!actionRefs.length || actionRefs.length > 40 || new Set(actionRefs).size !== actionRefs.length) throw new ArkmePluginError('underline-targets-invalid', '标记读取范围无效', false)
    const { session, source, chat, post } = await underlineContext(host, sourceRef)
    const rawTargets = await Promise.all(actionRefs.map(async ref => {
      const target = await host.openMessageActionRef(ref, session.userId, source)
      return { record_uid: target.recordUid, record_owner_user_id: target.recordOwnerUserId,
        ...(chat ? { chat_session_uid: source.ownerRef, relation_uid: target.relationUid, sequence: target.sourceSequence } : {}) }
    }))
    // Different signed snapshots can refer to the same occurrence (list + detail).
    const indices = new Map<string, number>(), messages: (typeof rawTargets[number] & { target_index: number })[] = []
    const mapping = rawTargets.map(target => { const key = JSON.stringify(target); let index = indices.get(key)
      if (index === undefined) { index = messages.length; indices.set(key, index); messages.push({ ...target, target_index: index }) }; return index })
    const data = await post('list', { messages }, signal)
    if (!Array.isArray(data.items) || data.items.length !== messages.length) throw new ArkmePluginError('underline-response-invalid', '标记读取不完整，请重试', true, 502)
    const snapshots = new Map<number, ReturnType<typeof readUnderlineSnapshot>>()
    for (const raw of data.items) {
      const item = objectValue(raw), index = Number(item.target_index)
      if (!Number.isSafeInteger(item.target_index) || index < 0 || index >= messages.length || snapshots.has(index)) throw new ArkmePluginError('underline-response-invalid', '标记来源不匹配', true, 502)
      snapshots.set(index, readUnderlineSnapshot(item, session.userId))
    }
    const actors = [...new Set([...snapshots.values()].flatMap(snapshot => snapshot.items.map(item => item.actorId)))]
    if (actors.length) {
      // Reuse current-viewer name projection; names are never stored in mark state.
      const [profiles, labels, members] = await Promise.all([
        host.profile.publicProfileSummariesByUserIds(actors, session, signal).catch(() => new Map()),
        host.source.privateChatViewerLabelsByUserIds(actors, signal === undefined ? {} : { signal }).catch(() => new Map()),
        chat ? host.rawChatMembers(source, false, session, signal).catch(() => []) : Promise.resolve([]),
      ])
      signal?.throwIfAborted()
      for (const snapshot of snapshots.values()) for (const item of snapshot.items) {
        const member = members.find(raw => numberValue(raw.user_id) === item.actorId) ?? {}
        item.actorName = item.actorId === session.userId ? '你' : projectChatMemberDisplayNames(member, item.actorId, labels.get(item.actorId)?.remark, profiles.get(item.actorId)?.displayName).displayName
      }
    }
    if (source.groupDelegation) await host.source.authorizeGroupDelegation(source,session,signal)
    return actionRefs.map((actionRef, index) => ({ actionRef, snapshot: snapshots.get(mapping[index]!)! }))
  }

export async function changeSourceUnderline(host: MessageStateAndTokensHost, sourceRef: string, actionRef: string, change: MessageUnderlineChange, signal?: AbortSignal) {
    if (!change || !underlineId(change.operationId) || (change.kind !== 'add' && change.kind !== 'remove')
      || (change.kind === 'remove' && !underlineId(change.annotationId))) throw new ArkmePluginError('underline-change-invalid', '标记操作无效', false)
    const { session, source, chat, post } = await underlineContext(host, sourceRef)
    const target = await host.openMessageActionRef(actionRef, session.userId, source)
    const capability = await host.sourceUnderlineCapabilities(sourceRef, signal)
    if (!capability.supported) throw new ArkmePluginError('underline-unavailable', '标记尚待服务端接通，暂未保存', false, 409)
    const anchor = change.kind === 'add' ? readMessageQuote(change.anchor) : undefined
    if (change.kind === 'add') {
      const snapshot = { title: target.title, textContent: target.textContent, textFormat: target.textFormat ?? 'plain' }
      if (!anchor || anchor.text.length > capability.maxLength || createHash('sha256').update(quoteSourceContent(snapshot)).digest('hex') !== anchor.sourceDigest
        || !quoteMatchesCanonical(anchor, quoteCanonicalText(snapshot))) throw new ArkmePluginError('underline-source-changed', '选区与原文不一致，请重新选择', false, 409)
    }
    const data = await post(change.kind === 'add' ? 'create' : 'remove', {
      operation_uid: change.operationId, record_uid: target.recordUid, record_owner_user_id: target.recordOwnerUserId,
      ...(chat ? { chat_session_uid: source.ownerRef, relation_uid: target.relationUid, sequence: target.sourceSequence } : {}),
      ...(change.kind === 'add' ? { anchor } : { annotation_uid: change.annotationId }),
    }, signal)
    try {
      const snapshot = readUnderlineSnapshot(data, session.userId)
      if (data.operation_uid !== change.operationId || data.accepted !== true
        || !Number.isSafeInteger(data.accepted_revision) || Number(data.accepted_revision) < 0
        || (snapshot.accessible && Number(data.accepted_revision) > snapshot.revision) || !underlineId(data.annotation_uid)) throw new Error('invalid receipt')
      return snapshot
    } catch {
      throw new ArkmePluginError('underline-receipt-missing', '标记提交结果待核对，请刷新核对或重试', true, 502, { writeOutcomeUnknown: true })
    }
  }

export async function messageSnapshotDetail(host: MessageStateAndTokensHost, sourceRef: string, actionRef: string, options: { signal?: AbortSignal; includeAttachments?: boolean } = {}): Promise<ArkmeMessageSnapshotDetail> {
    const session = await host.runtime.requireSession()
    const source = await host.source.openSourceRef(sourceRef, session.userId)
    const isChatSource = source.kind === 'private_chat' || source.kind === 'group_chat'
    const isRecordSource = source.kind === 'send_to_self' || source.kind === 'default_category' || source.kind === 'topic'
    if (!isChatSource && !isRecordSource) {
      throw new ArkmePluginError('message-snapshot-source-unsupported', '当前对话暂不支持读取完整快记详情', false, 400)
    }
    // The detail endpoint is scoped to a concrete chat relation, not only to a
    // record uid.  Use the account-bound action reference that was issued with
    // the timeline item, so the UI cannot accidentally lose (or forge) the
    // relation and owner identities that Flutter sends to this endpoint.
    const reference = await host.openMessageActionRef(actionRef, session.userId, source)
    if (reference.recordUid === '') {
      throw new ArkmePluginError('message-snapshot-record-invalid', '快记记录身份无效，请刷新后重试', false, 400)
    }
    if (reference.senderUserId !== session.userId && !(options.includeAttachments && isChatSource && reference.sourceKind === 'chat_relation')) {
      throw new ArkmePluginError('message-snapshot-not-owned', '只能查看自己发送的快记详情', false, 403)
    }
    const recordOwnerUserId = reference.recordOwnerUserId !== 0
      ? reference.recordOwnerUserId
      : reference.senderUserId
    if (recordOwnerUserId === 0) {
      throw new ArkmePluginError('message-snapshot-owner-missing', '快记记录归属暂时无法确认，请刷新后重试', true, 502)
    }
    if (reference.sourceKind === 'record') {
      if (!isRecordSource) {
        throw new ArkmePluginError('message-snapshot-record-invalid', '快记记录身份与当前来源不匹配，请刷新后重试', false, 400)
      }
      return hydratedMessageSnapshotDetail(host, reference, session, options)
    }
    if (!isChatSource || reference.relationUid === '') {
      throw new ArkmePluginError('message-snapshot-record-invalid', '快记记录身份无效，请刷新后重试', false, 400)
    }
    const data = await sourceChatPost<Record<string, unknown>>(host, source,
      '/api/v1/chats/records/detail',
      {
        chat_session_uid: reference.chatSessionUid,
        record_uid: reference.recordUid,
        record_owner_user_id: recordOwnerUserId,
        rel_uid: reference.relationUid,
        ...(reference.sourceSequence <= 0 ? {} : { seq: reference.sourceSequence }),
      },
      session,
      options.signal,
      {
        lane: 'interactive-read',
        key: `message-snapshot-detail:${reference.chatSessionUid}:${reference.relationUid}:${reference.recordUid}:${String(reference.sourceSequence)}`,
        failureCooldownMs: 1_000,
      },
    )
    // This is the same mounted-record response used by the Flutter client.
    // It establishes the chat relation identity before the owner-record
    // hydration below supplies the full memory snapshot fields.
    const chatRaw = objectValue(data.item)
    if (Object.keys(chatRaw).length === 0) {
      throw new ArkmePluginError('message-snapshot-detail-unavailable', '完整快记详情暂时无法读取，请稍后重试', true, 502)
    }
    if(source.groupDelegation) {
      const mediaSource=await host.delegatedMediaSource(source,chatRaw)
      const core=objectValue(objectValue(chatRaw.record).payload),relation=objectValue(chatRaw.relation)
      if(stringValue(core.record_uid)!==reference.recordUid||recordOwnerId(core.owner_user_id)!==recordOwnerUserId||relation.rel_uid!==reference.relationUid)throw new ArkmePluginError('message-snapshot-detail-mismatch','快记来源已变化，请重新打开',false,403)
      const detail=snapshotDetailFromChatRaw(chatRaw,{itemUid:reference.recordUid,textContent:'',sendAtMillis:reference.sendAtMillis})
      if(options.includeAttachments) {
        detail.contentBlocks=host.media.richContentBlocks(chatRaw,session.userId,[],mediaSource)
        detail.mediaUnavailable=host.media.recordMediaUnavailable(chatRaw,detail.contentBlocks,true)
      }
      return detail
    }
    if (options.includeAttachments && recordOwnerUserId !== session.userId) {
      // Received notes are readable only through the signed chat relation. Never
      // query the author's private record or capture-context endpoints.
      const record = objectValue(chatRaw.record)
      const core = objectValue(record.payload ?? chatRaw.record_core ?? chatRaw.record)
      if (stringValue(core.record_uid) !== reference.recordUid
        || numberValue(core.owner_user_id) !== recordOwnerUserId
        || stringValue(objectValue(chatRaw.relation).rel_uid) !== reference.relationUid
        || (typeof core.text_content !== 'string' && !(core.text_content == null
          && Array.isArray(objectValue(core.content_payload).media_refs)
          && (objectValue(core.content_payload).media_refs as unknown[]).length > 0))) {
        throw new ArkmePluginError('message-snapshot-detail-unavailable', '完整快记详情身份或正文不完整，请刷新后重试', true, 502)
      }
      const [display] = await host.media.hydrateRecordSnapshotMediaPage([chatRaw], session, {
        chatSessionUid: reference.chatSessionUid, recordUid: reference.recordUid,
        recordOwnerUserId, relationUid: reference.relationUid,
      }, options.signal)
      const contentBlocks = host.media.richContentBlocks(chatRaw, session.userId, display ?? [], undefined, {
        kind: 'chat', chatSessionUid: reference.chatSessionUid, recordUid: reference.recordUid,
        recordOwnerUserId, relationUid: reference.relationUid,
      })
      return {
        ...snapshotDetailFromChatRaw(chatRaw, { itemUid: reference.recordUid, textContent: '', sendAtMillis: reference.sendAtMillis }),
        itemUid: reference.recordUid, title: stringValue(core.title), textContent: stringValue(core.text_content),
        textFormat: arkmeRecordTextFormat(core), contentBlocks,
        mediaUnavailable: host.media.recordMediaUnavailable(chatRaw, contentBlocks, true),
      }
    }
    return hydratedMessageSnapshotDetail(host, reference, session, options, chatRaw)
  }

export async function projectRecordRevisionSnapshot(host: MessageStateAndTokensHost, snapshot: Record<string, unknown>, target: import('../record-edit-history-service.js').RecordEditHistoryTarget, signal?: AbortSignal): Promise<import('../../record-edit-history.js').ArkmeRecordRevisionSnapshot> {
    const session = await host.runtime.requireSession()
    if (session.userId !== target.viewerUserId || snapshot.record_uid !== target.recordUid) {
      throw new ArkmePluginError('record-edit-history-invalid', '记忆快照与当前消息不一致', false, 403)
    }
    if (target.kind === 'chat' && target.chatAccessRef) {
      const clean={record_uid:target.recordUid,title:snapshot.title,text_content:snapshot.text_content,
        content_payload:snapshot.content_payload,template_kind:snapshot.edited_template_kind,version:snapshot.version}
      const detail=snapshotDetailFromChatRaw(clean,{itemUid:target.recordUid,textContent:stringValue(snapshot.text_content),sendAtMillis:numberValue(snapshot.edit_at)})
      return {...detail,revisionUid:stringValue(snapshot.revision_uid),captureUnavailable:'该版本未提供个人环境信息',
        ...(listValue(objectValue(snapshot.content_payload).media_refs).length ? {mediaUnavailable:true} : {})}
    }
    const original = snapshot.version === 1
    const context = objectValue(snapshot.edit_capture_context ?? (original ? snapshot.capture_context : undefined))
    const raw = { ...snapshot, record_uid: target.recordUid, capture_context: context,
      send_at: snapshot.edit_at, update_at: snapshot.edit_at, status: 1,
      extra: objectValue(snapshot.template_extra ?? snapshot.extra),
      location: context.automatic_location ?? listValue(snapshot.edit_locations)[0] ?? snapshot.location }
    let detail = snapshotDetailFromChatRaw(raw, {
      itemUid: target.recordUid, textContent: stringValue(snapshot.text_content), sendAtMillis: numberValue(snapshot.edit_at),
    })
    // Missing historical metadata never falls back to the current Record.
    const duration = nonNegativeNumberValue(snapshot.record_duration_millis, snapshot.cost_mill_sec)
    const editDuration = nonNegativeNumberValue(snapshot.edit_duration_millis, snapshot.incr_cost_mill_sec)
    const perEditDuration = !original && snapshot.edit_duration_known === true ? editDuration : undefined
    const { recordDurationMillis: _recordDuration, editDurationMillis: _editDuration, ...metadata } = detail
    detail = { ...metadata, durationState: original ? duration === undefined ? 'not-recorded' : 'complete'
      : perEditDuration !== undefined ? 'complete' : editDuration === undefined ? 'not-recorded' : 'partial',
      ...(original && duration !== undefined ? { recordDurationMillis: duration } : {}),
      ...(perEditDuration === undefined ? {} : { editDurationMillis: perEditDuration }),
      ...(Object.keys(context).length ? {} : { captureUnavailable: '该版本未记录设备等环境信息' }),
      ...(!original && Object.keys(context).length === 0 ? { backgroundSound: 'unknown' as const } : {}) }
    const revisionUid = stringValue(snapshot.revision_uid)
    const locationContext = await host.runtime.authenticatedPost<Record<string, unknown>>('/api/v1/records/location/context/get', {
      record_uid: target.recordUid, revision_uid: revisionUid,
    }, session, signal, { lane: 'interactive-read' }).catch(error => { if (signal?.aborted) throw error; return undefined })
    if (locationContext) {
      const identities = [locationContext, objectValue(locationContext.data), snapshotLocationContext(locationContext)]
      for (const identity of identities) {
        if (identity.record_uid !== undefined && identity.record_uid !== target.recordUid
          || identity.revision_uid !== undefined && identity.revision_uid !== revisionUid) throw new ArkmePluginError('record-edit-history-invalid', '历史位置与当前版本不一致', false, 502)
      }
      // Older deployments may ignore revision_uid and return today's context.
      // Only an explicitly revision-bound response may enrich historical facts.
      if (identities.some(identity => identity.record_uid === target.recordUid && identity.revision_uid === revisionUid)) {
        const enriched = snapshotDetailFromChatRaw(mergeSnapshotLocationContext(raw, snapshotLocationContext(locationContext)), {
          itemUid: target.recordUid, textContent: stringValue(snapshot.text_content), sendAtMillis: numberValue(snapshot.edit_at),
        })
        // This read owns location facts only. Re-projecting its merged raw
        // record must not replace the selected edit's duration or capture.
        const { locationCapture, locationLabel, weather, altitudeMeters, movement } = enriched
        detail = { ...detail,
          ...(locationCapture === undefined ? {} : { locationCapture }),
          ...(locationLabel === undefined ? {} : { locationLabel }),
          ...(weather === undefined ? {} : { weather }),
          ...(altitudeMeters === undefined ? {} : { altitudeMeters }),
          ...(movement === undefined ? {} : { movement }) }
      }
    }
    const revisionAtMillis = nonNegativeNumberValue(snapshot.edit_at)
    const captureAtMillis = nonNegativeNumberValue(context.captured_at)
    const completeAtMillis = captureAtMillis && captureAtMillis > 0 ? captureAtMillis : revisionAtMillis
    const versionDuration = original ? duration : perEditDuration
    const recordedStart = original ? nonNegativeNumberValue(snapshot.record_started_at) : undefined
    // An edit timestamp establishes completion, not when typing began.
    const startAtMillis = recordedStart && recordedStart > 0 && completeAtMillis && recordedStart <= completeAtMillis ? recordedStart
      : completeAtMillis && versionDuration !== undefined && completeAtMillis > versionDuration ? completeAtMillis - versionDuration : undefined
    const { startAtMillis: _start, ...versionDetail } = detail
    detail = { ...versionDetail, ...(startAtMillis === undefined ? {} : { startAtMillis }),
      ...(completeAtMillis && completeAtMillis > 0 ? { completeAtMillis } : {}) }
    const nativeRefs = host.media.recordBackgroundSoundRefs(raw)
    const refs = (original || Object.keys(context).length > 0 ? snapshotBackgroundMediaAssets(snapshotBackgroundValuesFromChatRaw(raw)) : []).map(asset => ({
      ...nativeRefs.find(ref => ref.file_asset_uid === asset.fileAssetUid),
      file_asset_uid: asset.fileAssetUid, content_file_role: 4, sort_order: asset.sortOrder,
    }))
    if (refs.length > 0) {
      // Content hydration normally omits ambient tracks. Project only these
      // revision-bound assets as audio for this dedicated playback request.
      const playbackRefs = refs.map(ref => ({ ...ref, content_file_role: 1 }))
      const [displays] = await host.media.hydrateRecordSnapshotMediaPage([{ record_uid: target.recordUid,
        media_display_items: snapshot.media_display_items, content_payload: { media_refs: playbackRefs } }], session, target.kind === 'chat' ? target : undefined, signal)
      const playable = host.media.richContentBlocks({ content_payload: { media_refs: playbackRefs } }, session.userId, displays)
      if (playable.length === refs.length) detail.backgroundSoundPlayback = {
        mediaRefs: playable.map(block => block.mediaRef), amplitudes: snapshotBackgroundAmplitudes(snapshotBackgroundValuesFromChatRaw(raw)),
        ...((detail.editDurationMillis ?? detail.recordDurationMillis ?? 0) > 0 ? { durationSeconds: (detail.editDurationMillis ?? detail.recordDurationMillis)! / 1000 } : {}),
      }
    }
    signal?.throwIfAborted()
    if ((await host.runtime.requireSession()).userId !== target.viewerUserId) throw new ArkmePluginError('record-account-changed', '登录账号已变化，请重新打开', false, 409)
    return { ...detail, revisionUid }
  }

export async function recordCreationSnapshot(host: MessageStateAndTokensHost, recordUid: string, session: ArkmeSessionCredentials, signal?: AbortSignal): Promise<Record<string, unknown> | undefined> {
    // Query version < 2 directly via the (owner, record, version) index so silent refreshes on
    // heavily edited records read at most 1 revision row instead of paging the full history.
    let cursor = 2
    let limit = 1
    for (;;) {
      const page = await host.runtime.authenticatedPost<Record<string, unknown>>('/api/v1/records/revisions/query',
        {record_uid:recordUid,limit,cursor_version:cursor},session,signal)
      if (typeof page.record_uid === 'string' && page.record_uid !== recordUid) throw new ArkmePluginError('message-snapshot-detail-mismatch','快记创建环境身份不一致',false,502)
      for (const row of listValue(page.items)) {
        const item = objectValue(row)
        if (typeof item.record_uid === 'string' && item.record_uid !== recordUid) throw new ArkmePluginError('message-snapshot-detail-mismatch','快记创建环境身份不一致',false,502)
        if (item.version === 1) return item
      }
      const next = numberValue(page.next_cursor_version)
      if (page.has_more !== true || next <= 0 || cursor > 0 && next >= cursor) return undefined
      cursor = next
      limit = 50
    }
  }

/** Same creation snapshot as the message dialog, without media decoration. */
export async function ownedRecordLocationSnapshot(host: MessageStateAndTokensHost, recordUid: string, signal?: AbortSignal) {
    const session = await host.runtime.requireSession()
    const detail = await hydratedMessageSnapshotDetail(host, { recordUid, recordOwnerUserId: session.userId,
      sourceKind: 'record', chatSessionUid: '', relationUid: '', sendAtMillis: 0, textContent: '', title: '' }, session,
    { ...(signal ? { signal } : {}), locationOnly: true })
    return { ...(detail.locationCapture ? { locationCapture: detail.locationCapture } : {}), ...(detail.locationLabel ? { locationLabel: detail.locationLabel } : {}) }
  }

export async function hydratedMessageSnapshotDetail(host: MessageStateAndTokensHost, reference: Pick<ArkmeMessageActionRefPayload, 'recordUid' | 'recordOwnerUserId' | 'sourceKind' | 'chatSessionUid' | 'relationUid' | 'sendAtMillis' | 'textContent' | 'title'>, session: ArkmeSessionCredentials, options: { signal?: AbortSignal; includeAttachments?: boolean; locationOnly?: boolean }, chatRaw: Record<string, unknown> = {}): Promise<ArkmeMessageSnapshotDetail> {
    // Flutter follows a verified chat-detail lookup with the owner's record
    // hydration. The second response is necessary for detail-only metadata
    // such as location, weather, device context and lifecycle timestamps.
    // Deliberately do not swallow this failure: showing a plausible but empty
    // snapshot is worse than telling the user that the full detail failed.
    const recordData = await host.runtime.authenticatedPost<Record<string, unknown>>(
      '/api/v1/records/detail',
      { record_uid: reference.recordUid },
      session,
      options.signal,
      {
        lane: 'interactive-read',
        key: `message-snapshot-record-core:${reference.recordUid}`,
        failureCooldownMs: 1_000,
      },
    )
    const recordRaw = objectValue(recordData)
    const chatRecord = objectValue(chatRaw.record)
    // Flutter treats a flat response as the record core when older services do
    // not wrap it in record_core. Keep that compatibility before hydrating the
    // snapshot projection.
    const recordCore = objectValue(recordRaw.record_core ?? recordRaw.recordCore ?? recordRaw.record ?? recordRaw)
    if (options.locationOnly && (recordOwnerId(recordCore.owner_user_id) !== session.userId || recordCore.status !== 1
      || recordCore.content_access_state !== 1 || arkmePrivacyLockedRecord(recordRaw))) {
      throw new ArkmePluginError('location-record-restricted', '当前记录位置不可访问', false, 403)
    }
    if (arkmePrivacyLockedRecord(recordRaw)) {
      throw new ArkmePluginError('record-privacy-locked', '隐私锁快记不能在 Arkme 插件中查看', false, 403)
    }
    if (recordCore.status !== undefined && numberValue(recordCore.status) !== 1) {
      throw new ArkmePluginError('record-unavailable', '当前快记不可访问', false, 404)
    }
    const detailRecordUid = firstSnapshotText(
      recordCore.record_uid, recordCore.recordUid, recordCore.uid,
      recordRaw.record_uid, recordRaw.recordUid, recordRaw.uid,
    )
    const hasDetailPayload = [
      recordRaw.payload, recordRaw.content_payload, recordRaw.contentPayload, recordRaw.record_payload, recordRaw.recordPayload,
      recordRaw.location, recordRaw.position_detail, recordRaw.positionDetail, recordRaw.extra, recordRaw.record_extra, recordRaw.recordExtra,
      recordRaw.weather, recordRaw.capture_context, recordRaw.captureContext, recordRaw.background_sound, recordRaw.backgroundSound,
    ].some(value => Object.keys(parsedObject(value)).length > 0 || listValue(value).length > 0)
    const hasRecordCoreDetail = Object.keys(recordCore).some(key => !['record_uid', 'recordUid', 'uid'].includes(key))
    if (!hasRecordCoreDetail && !hasDetailPayload) {
      throw new ArkmePluginError('message-snapshot-detail-unavailable', '完整快记详情暂时无法读取，请稍后重试', true, 502)
    }
    if (detailRecordUid !== reference.recordUid) {
      throw new ArkmePluginError('message-snapshot-detail-mismatch', '完整快记详情与当前消息不匹配，请刷新后重试', true, 502)
    }
    // Flutter keeps record-detail wrapper metadata (location, position_detail,
    // record_extra and content payload) alongside record_core. Preserve that
    // wrapper while overlaying the detailed core over the sparse chat record.
    // Older entries may have a wrapper without record_core, which must still
    // contribute its metadata instead of falling back to an empty chat card.
    const chatRecordPayload = {
      ...parsedObject(chatRecord.payload), ...parsedObject(chatRecord.content_payload), ...parsedObject(chatRecord.contentPayload),
      ...parsedObject(chatRecord.record_payload), ...parsedObject(chatRecord.recordPayload),
    }
    const detailPayload = {
      ...parsedObject(recordRaw.payload), ...parsedObject(recordRaw.content_payload), ...parsedObject(recordRaw.contentPayload),
      ...parsedObject(recordRaw.record_payload), ...parsedObject(recordRaw.recordPayload),
      ...parsedObject(recordCore.payload), ...parsedObject(recordCore.content_payload), ...parsedObject(recordCore.contentPayload),
      ...parsedObject(recordCore.record_payload), ...parsedObject(recordCore.recordPayload),
    }
    let raw: Record<string, unknown> = {
      ...chatRaw,
      ...recordRaw,
      // Chat identity is authoritative when available; record sources use a
      // synthetic relation only to retain the same detail projection shape.
      relation: Object.keys(chatRaw).length === 0
        ? { record_uid: reference.recordUid, record_owner_user_id: reference.recordOwnerUserId }
        : objectValue(chatRaw.relation),
      record: {
        ...chatRecord,
        ...recordCore,
        payload: {
          ...chatRecordPayload,
          ...detailPayload,
        },
      },
    }
    let environmentRevisionUid: string | undefined
    const needsOriginal = recordCore.has_manual_edit === true || recordCore.has_manual_edit === undefined && numberValue(recordCore.version) > 1
    if (!options.includeAttachments && needsOriginal) {
      const original = await recordCreationSnapshot(host, reference.recordUid,session,options.signal)
      environmentRevisionUid = typeof original?.revision_uid === 'string' ? original.revision_uid : undefined
      // Latest text stays visible. Only creation properties come from version 1;
      // an absent original never inherits the latest edit's device or location.
      const creationPayload = arkmeReconcileCreationBackgroundPayload(
        objectValue(original?.content_payload),
        detailPayload,
      )
      raw = {record:{record_uid:reference.recordUid,text_content:recordCore.text_content,
        text_format:recordCore.text_format,status:recordCore.status,
        record_started_at:recordCore.record_started_at,send_at:recordCore.send_at,
        server_synced_at:recordCore.server_synced_at,record_duration_millis:recordCore.record_duration_millis,
        edit_duration_millis:recordCore.edit_duration_millis,create_at:recordCore.create_at,
        view_times:recordCore.view_times,share_times:recordCore.share_times,
        capture_context:objectValue(original?.edit_capture_context),
        content_payload:creationPayload,extra:objectValue(original?.template_extra)},
        location:objectValue(objectValue(original?.edit_capture_context).automatic_location ?? listValue(original?.edit_locations)[0])}
    }
    // Flutter obtains weather and resolved place context from this record
    // service endpoint after the core record has been read. `records/detail`
    // alone frequently contains the coordinates but not the weather that the
    // desktop detail dialog shows. This enrichment is optional for legacy
    // records: an unavailable context must not hide the otherwise complete
    // snapshot.
    const locationContext = options.includeAttachments || needsOriginal && !environmentRevisionUid ? undefined : await host.runtime.authenticatedPost<Record<string, unknown>>(
      '/api/v1/records/location/context/get',
      { record_uid: reference.recordUid, ...(environmentRevisionUid ? {revision_uid:environmentRevisionUid} : {}) },
      session,
      options.signal,
      {
        lane: 'interactive-read',
        key: `message-snapshot-location-context:${reference.recordUid}:${environmentRevisionUid ?? 'current'}`,
        failureCooldownMs: 10_000,
      },
    ).catch(error => {
      if (options.signal?.aborted || options.locationOnly && !(error instanceof ArkmePluginError && (error.upstreamStatus ?? error.httpStatus) === 404)) throw error
      return undefined
    })
    if (locationContext !== undefined) {
      const context = snapshotLocationContext(locationContext)
      const contextEnvelope = objectValue(locationContext)
      const contextData = objectValue(contextEnvelope.data)
      // Depending on the record-service gateway, the identity can remain on
      // the outer envelope while location/weather live under `data`.
      const contextRecordUid = firstSnapshotText(
        contextEnvelope.record_uid, contextEnvelope.recordUid, contextEnvelope.uid,
        contextData.record_uid, contextData.recordUid, contextData.uid,
        context.record_uid, context.recordUid, context.uid,
      )
      if (contextRecordUid !== undefined && contextRecordUid !== reference.recordUid) {
        throw new ArkmePluginError('message-snapshot-detail-mismatch', '快记地点上下文与当前消息不匹配，请刷新后重试', true, 502)
      }
      raw = mergeSnapshotLocationContext(raw, context)
    }
    const detail = snapshotDetailFromChatRaw(
      raw,
      {
      itemUid: reference.recordUid,
      textContent: reference.textContent,
      sendAtMillis: reference.sendAtMillis,
      },
    )
    if (detail.itemUid !== reference.recordUid) {
      throw new ArkmePluginError('message-snapshot-detail-mismatch', '快记详情与当前消息不匹配，请刷新后重试', true, 502)
    }
    if (options.includeAttachments) {
      const snapshot = raw
      const chat = reference.sourceKind === 'chat_relation' ? {
        chatSessionUid: reference.chatSessionUid, recordUid: reference.recordUid,
        recordOwnerUserId: reference.recordOwnerUserId, relationUid: reference.relationUid,
      } : undefined
      const [display] = await host.media.hydrateRecordSnapshotMediaPage([snapshot], session, chat, options.signal)
      detail.contentBlocks = host.media.richContentBlocks(snapshot, session.userId, display ?? [], undefined, chat !== undefined
        ? { kind: 'chat', chatSessionUid: chat.chatSessionUid, recordUid: chat.recordUid, recordOwnerUserId: chat.recordOwnerUserId, relationUid: chat.relationUid }
        : undefined)
      detail.mediaUnavailable = host.media.recordMediaUnavailable(snapshot, detail.contentBlocks, true)
      detail.title = stringValue(objectValue(raw.record).title) || reference.title
      return detail
    }
    if (options.locationOnly) return detail
    const backgroundValues = snapshotBackgroundValuesFromChatRaw(raw)
    const backgroundAssets = snapshotBackgroundMediaAssets(backgroundValues)
    if (backgroundAssets.length === 0 || host.runtime.config?.richMediaRenderEnabled === false) return detail
    const hasProgressiveSlots = detail.backgroundSoundUnresolved === true
      || backgroundAssets.some(asset => asset.progressive)
    const recordVersion = Math.trunc(numberValue(recordCore.version))
    let issued: Awaited<ReturnType<MediaService['issueSearchAudioMedia']>>
    try {
      const requests = backgroundAssets.map(asset => ({ recordUid: reference.recordUid, fileAssetUid: asset.fileAssetUid }))
      issued = typeof host.media.issueSnapshotAudioMedia === 'function'
        ? await host.media.issueSnapshotAudioMedia(
          requests,
          options.signal,
          recordVersion > 0 ? { cacheKeySuffix: `v${String(recordVersion)}` } : undefined,
        )
        : await host.media.issueSearchAudioMedia(requests, options.signal)
    } catch (error) {
      // Caller cancellation, explicit access denial/unavailability, and transient
      // progressive media failures propagate instead of silently committing a degraded snapshot.
      if (options.signal?.aborted === true) throw error
      if (error instanceof ArkmePluginError && (
        !error.retryable
        || error.code === 'record-privacy-locked'
        || error.code === 'record-unavailable'
        || error.code === 'arkme-code-40001'
        || error.code === 'arkme-code-2001'
        || error.code === 'arkme-code-1000'
        || error.httpStatus === 401 || error.httpStatus === 403 || error.httpStatus === 404
        || error.upstreamStatus === 401 || error.upstreamStatus === 403 || error.upstreamStatus === 404
      )) {
        throw error
      }
      return hasProgressiveSlots ? { ...detail, backgroundSoundUnresolved: true } : detail
    }
    const orderedMedia = backgroundAssets.map(asset => issued.get(`${reference.recordUid}\0${asset.fileAssetUid}`))
    const missingAny = orderedMedia.some(item => item === undefined)
    if (!hasProgressiveSlots && missingAny) return detail
    const completeMedia = orderedMedia.filter((item): item is NonNullable<typeof item> => item !== undefined)
    if (completeMedia.length === 0) {
      return hasProgressiveSlots ? { ...detail, backgroundSoundUnresolved: true } : detail
    }
    const issuedDurationSeconds = completeMedia.every(item => item.durationSeconds !== undefined)
      ? completeMedia.reduce((total, item) => total + (item.durationSeconds ?? 0), 0)
      : undefined
    // Current generic-file display rows do not always retain media duration.
    // The record capture duration is the same owner fact used by the desktop
    // detail and is a better total fallback than one segment's metadata.
    const durationSeconds = issuedDurationSeconds
      ?? (detail.recordDurationMillis === undefined ? undefined : detail.recordDurationMillis / 1_000)
    return {
      ...detail,
      ...(hasProgressiveSlots && missingAny ? { backgroundSoundUnresolved: true } : {}),
      backgroundSoundPlayback: {
        mediaRefs: completeMedia.map(item => item.mediaRef),
        amplitudes: snapshotBackgroundAmplitudes(backgroundValues),
        ...(durationSeconds === undefined || durationSeconds <= 0 ? {} : { durationSeconds }),
      },
    }
  }

export async function saveMessageLocation(host: MessageStateAndTokensHost, sourceRef: string, itemUid: string, location: ArkmeRecordLocationCapture, recordVersion: number | undefined, options: { signal?: AbortSignal } = {}): Promise<void> {
    const session = await host.runtime.requireSession()
    const source = await host.source.openSourceRef(sourceRef, session.userId)
    const recordUid = itemUid.trim()
    if (recordUid === '' || !['private_chat', 'group_chat', 'send_to_self', 'default_category', 'topic'].includes(source.kind)) {
      throw new ArkmePluginError('message-location-target-invalid', '当前消息不能写入位置快照', false, 400)
    }
    const latitude = location.latitude
    const longitude = location.longitude
    if (!Number.isFinite(latitude) || latitude < -90 || latitude > 90 || !Number.isFinite(longitude) || longitude < -180 || longitude > 180) {
      throw new ArkmePluginError('message-location-invalid', '位置坐标无效', false, 400)
    }
    const altitude = location.altitudeMeters
    const speed = location.speedMetersPerSecond
    // Browser accuracy remains useful in the local timeline/snapshot. The
    // record owner uses a strict request decoder and does not accept it in the
    // persisted location fact contract.
    await host.runtime.authenticatedPost<Record<string, unknown>>(
      '/api/v1/records/location/set',
      {
        record_uid: recordUid,
        ...(recordVersion === undefined || recordVersion <= 0 ? {} : { expected_record_version: Math.trunc(recordVersion) }),
        location: {
          source_kind: 1,
          lat: latitude,
          lon: longitude,
          ...(altitude === undefined || !Number.isFinite(altitude) ? {} : { alt: altitude }),
          ...(speed === undefined || !Number.isFinite(speed) || speed < 0 ? {} : { speed }),
          captured_at: Math.max(1, Math.trunc(location.capturedAtMillis)),
        },
      },
      session,
      options.signal,
    )
  }

/** Deterministic opaque memberRef for timeline rows in the same session, zero network I/O. */
export async function timelineMemberRef(host: MessageStateAndTokensHost, viewerUserId: number, chatSessionUid: string, targetUserId: RecordOwnerId, signingKey?: string): Promise<string> {
    return await host.sealChatMemberRef(viewerUserId, chatSessionUid, targetUserId, signingKey)
  }

export async function sealChatMemberRef(host: MessageStateAndTokensHost, viewerUserId: number, chatSessionUid: string, targetUserId: RecordOwnerId, signingKey?: string): Promise<string> {
    const encoded = encodeOpaqueJson({
      version: 1,
      viewerUserId,
      chatSessionUid,
      targetUserId,
    } satisfies ArkmeChatMemberRefPayload)
    const signature = createHmac('sha256', signingKey ?? await host.runtime.stateStore.uniqueCode()).update(encoded).digest('base64url')
    return `${CHAT_MEMBER_REF_PREFIX}.${encoded}.${signature}`
  }

export async function openChatMemberRef(host: MessageStateAndTokensHost, memberRef: string, expectedViewerUserId: number, expectedChatSessionUid: string, signingKey?: string): Promise<ArkmeChatMemberRefPayload> {
    const parts = memberRef.trim().split('.')
    if (parts.length !== 3 || parts[0] !== CHAT_MEMBER_REF_PREFIX) {
      throw new ArkmePluginError('chat-member-ref-invalid', '聊天成员引用无效', false)
    }
    const encoded = parts[1] ?? ''
    const supplied = Buffer.from(parts[2] ?? '', 'base64url')
    const expected = createHmac('sha256', signingKey ?? await host.runtime.stateStore.uniqueCode()).update(encoded).digest()
    if (supplied.length !== expected.length || !timingSafeEqual(supplied, expected)) {
      throw new ArkmePluginError('chat-member-ref-invalid', '聊天成员引用无效', false)
    }
    let raw: Record<string, unknown>
    try { raw = objectValue(decodeOpaqueJson(encoded)) }
    catch (error) { throw new ArkmePluginError('chat-member-ref-invalid', '聊天成员引用无效', false, 400, { cause: error }) }
    const result: ArkmeChatMemberRefPayload = {
      version: 1,
      viewerUserId: Math.trunc(numberValue(raw.viewerUserId)),
      chatSessionUid: stringValue(raw.chatSessionUid).trim(),
      targetUserId: recordOwnerId(raw.targetUserId),
    }
    if (raw.version !== 1 || result.viewerUserId !== expectedViewerUserId
      || result.chatSessionUid !== expectedChatSessionUid
      || !result.targetUserId) {
      throw new ArkmePluginError('chat-member-ref-invalid', '聊天成员引用与当前账号或会话不匹配', false, 403)
    }
    return result
  }

export async function sealChatHumanMentionRef(host: MessageStateAndTokensHost, viewerUserId: number, chatSessionUid: string, targetUserId: number, displayNameSnapshot: string): Promise<string> {
    const normalizedDisplayNameSnapshot = normalizedJoinDisplayName(displayNameSnapshot)
    if (normalizedDisplayNameSnapshot === '') {
      throw new ArkmePluginError('chat-mention-ref-invalid', '真人 mention 展示名无效', false)
    }
    const encoded = encodeOpaqueJson({
      version: 1,
      viewerUserId,
      chatSessionUid,
      targetUserId,
      displayNameSnapshot: normalizedDisplayNameSnapshot,
    } satisfies ArkmeChatHumanMentionRefPayload)
    const signature = createHmac('sha256', await host.runtime.stateStore.uniqueCode())
      .update(`${CHAT_HUMAN_MENTION_REF_PREFIX}.${encoded}`).digest('base64url')
    return `${CHAT_HUMAN_MENTION_REF_PREFIX}.${encoded}.${signature}`
  }

export async function openChatHumanMentionRef(host: MessageStateAndTokensHost, mentionRef: string, expectedViewerUserId: number, expectedChatSessionUid: string): Promise<ArkmeChatHumanMentionRefPayload> {
    const parts = mentionRef.trim().split('.')
    if (parts.length !== 3 || parts[0] !== CHAT_HUMAN_MENTION_REF_PREFIX) {
      throw new ArkmePluginError('chat-mention-ref-invalid', '真人 mention 引用无效', false)
    }
    const encoded = parts[1] ?? ''
    const supplied = Buffer.from(parts[2] ?? '', 'base64url')
    const expected = createHmac('sha256', await host.runtime.stateStore.uniqueCode())
      .update(`${CHAT_HUMAN_MENTION_REF_PREFIX}.${encoded}`).digest()
    if (supplied.length !== expected.length || !timingSafeEqual(supplied, expected)) {
      throw new ArkmePluginError('chat-mention-ref-invalid', '真人 mention 引用无效', false)
    }
    let raw: Record<string, unknown>
    try { raw = objectValue(decodeOpaqueJson(encoded)) }
    catch (error) { throw new ArkmePluginError('chat-mention-ref-invalid', '真人 mention 引用无效', false, 400, { cause: error }) }
    const result: ArkmeChatHumanMentionRefPayload = {
      version: 1,
      viewerUserId: Math.trunc(numberValue(raw.viewerUserId)),
      chatSessionUid: stringValue(raw.chatSessionUid).trim(),
      targetUserId: Math.trunc(numberValue(raw.targetUserId)),
      displayNameSnapshot: normalizedJoinDisplayName(raw.displayNameSnapshot),
    }
    if (raw.version !== 1 || result.viewerUserId !== expectedViewerUserId
      || result.chatSessionUid !== expectedChatSessionUid
      || !Number.isSafeInteger(result.targetUserId) || result.targetUserId <= 0
      || result.displayNameSnapshot === '') {
      throw new ArkmePluginError('chat-mention-ref-invalid', '真人 mention 引用与当前账号或会话不匹配', false, 403)
    }
    return result
  }

export function messageActionRefPayload(host: MessageStateAndTokensHost, input: {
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
  }): ArkmeMessageActionRefPayload {
    const contentBlocks = input.contentBlocks ?? []
    const fileNames = contentBlocks
      .filter(block => block.kind === 'file' && block.fileName.trim() !== '')
      .slice(0, 5)
      .map(block => block.fileName.trim().slice(0, 256))
    const archiveRevision = typeof input.archiveRevision === 'number' && Number.isSafeInteger(input.archiveRevision) && input.archiveRevision >= 0
      ? input.archiveRevision
      : undefined
    return {
      version: 1,
      sourceKind: input.sourceKind,
      userId: input.userId,
      sourceOwnerRef: input.sourceOwnerRef,
      ...(input.audienceKey?{audienceKey:input.audienceKey}:{}),
      chatSessionUid: input.chatSessionUid,
      relationUid: input.relationUid,
      recordOwnerUserId: recordOwnerId(input.recordOwnerUserId),
      recordUid: input.recordUid,
      senderUserId: recordOwnerId(input.senderUserId),
      senderName: input.senderName.trim() || 'Arkme用户',
      title: arkmeEmojiTokenSafePrefix(input.title, 500, 'codeUnits'),
      textContent: arkmeEmojiTokenSafePrefix(input.textContent, input.displayKind === 1 || input.templateKind === 8 ? 40_000 : host.runtime.config.maxTextLength, 'codeUnits'),
      textFormat: input.textFormat ?? 'plain',
      sendAtMillis: Math.trunc(input.sendAtMillis),
      sourceSequence: Math.max(0, Math.trunc(numberValue(input.sourceSequence))),
      templateKind: Math.trunc(input.templateKind),
      displayKind: Math.trunc(input.displayKind),
      imageCount: contentBlocks.filter(block => block.kind === 'image').length,
      voiceCount: contentBlocks.filter(block => block.kind === 'audio').length,
      fileCount: contentBlocks.filter(block => block.kind === 'file').length,
      fileNames,
      ...(archiveRevision === undefined ? {} : { archiveRevision }),
    }
  }

/**
   * Attach the same signed action reference used by authoritative timeline reads
   * directly to a confirmed send result. Signing is best-effort after the remote
   * write: a local key-store failure must never turn an accepted write into a
   * retryable send failure.
   */
export async function sendPersonalRecordCreate(host: MessageStateAndTokensHost, session: ArkmeSessionCredentials, sourceRef: string, source: ArkmeSourceRefPayload, input: {
      recordUid: string
      createPath: '/api/v1/records/create' | '/api/v1/topics/records/create'
      buildBody: (sendAt: number | undefined) => Record<string, unknown>
      initialSendAtMillis?: number
      queuedSendAtMillis?: number
      refreshStalePersonalSendAt?: boolean
      canReconcileCreateRejection?: boolean
      trackWriteOutcome?: boolean
      title: string
      textContent: string
      tagText?: string
      tagStartOffset?: number
      textFormat: 'plain' | 'markdown'
      templateKind: number
      displayKind: number
      assets?: readonly ArkmeUploadedAsset[]
      attachConfirmedReferences?: boolean
      swallowInvalidateError?: boolean
      signal?: AbortSignal
    }): Promise<ArkmeSourceSendResult> {
    const createdRecordStatus = (raw: Record<string, unknown>, fallback = 0): number =>
      parsePositiveRecordInt(source.kind === 'topic' ? (raw.record_status ?? raw.status) : raw.status) ?? fallback
    const finish = async (
      confirmedRecordUid: string,
      status: number,
      version: number | undefined,
      confirmedSendAt: number | undefined,
    ) => await finishPersonalRecordSend(host, session, sourceRef, source, {
      recordUid: input.recordUid,
      confirmedRecordUid,
      status,
      version,
      ...(confirmedSendAt === undefined ? {} : { sendAtMillis: confirmedSendAt }),
      title: input.title,
      textContent: input.textContent,
      ...(input.tagText === undefined ? {} : { tagText: input.tagText }),
      ...(input.tagStartOffset === undefined ? {} : { tagStartOffset: input.tagStartOffset }),
      textFormat: input.textFormat,
      templateKind: input.templateKind,
      displayKind: input.displayKind,
      ...(input.assets === undefined ? {} : { assets: input.assets }),
      ...(input.attachConfirmedReferences === undefined ? {} : { attachConfirmedReferences: input.attachConfirmedReferences }),
      ...(input.swallowInvalidateError === undefined ? {} : { swallowInvalidateError: input.swallowInvalidateError }),
      ...(input.signal === undefined ? {} : { signal: input.signal }),
    })
    const settlePersonalReceipt = async (
      receipt: Extract<PersonalRecordWriteReceipt, { state: 'accepted' }>,
      mode: 'precheck' | 'after-rejection',
      attemptedSendAt?: number,
    ) => {
      const receiptActiveV1 = isAuthoritativeActiveV1Record(receipt.recordStatus, receipt.currentVersion)
      if (receipt.completionStatus === 'completed' && !receiptActiveV1) {
        return await finish(
          input.recordUid,
          receipt.recordStatus,
          receipt.currentVersion,
          receipt.acceptedAt,
        )
      }
      if (!receiptActiveV1) {
        // Record was edited or deleted while completion is still pending; do not replay v1 create.
        throw new ArkmePluginError('record-send-completion-pending', '记录已受理，服务端正在补齐同步，请稍后重试', true, 409, { writeOutcomeUnknown: true })
      }
      if (mode === 'after-rejection' && attemptedSendAt === receipt.acceptedAt) {
        throw new ArkmePluginError('record-create-conflict-unverified', '原快记内容冲突，未结案', false, 409)
      }
      let replayed: Record<string, unknown>
      try {
        replayed = await host.record.createPersonalRecord<Record<string, unknown>>(
          input.createPath,
          input.buildBody(receipt.acceptedAt),
          session,
          input.signal,
          { ...(input.trackWriteOutcome ? { trackWriteOutcome: true } : {}), omitSelfRoleSnapshot: true },
        )
      } catch (replayError) {
        if (!isRecordCreateRejection(replayError)) throw replayError
        let refreshedReceipt: PersonalRecordWriteReceipt
        try {
          refreshedReceipt = await readPersonalRecordWriteReceipt(host.runtime, session, input.recordUid, input.signal)
        } catch {
          throw replayError
        }
        if (refreshedReceipt.state === 'accepted') {
          const refreshedActiveV1 = isAuthoritativeActiveV1Record(refreshedReceipt.recordStatus, refreshedReceipt.currentVersion)
          if (refreshedReceipt.completionStatus === 'completed' && !refreshedActiveV1) {
            return await finish(
              input.recordUid,
              refreshedReceipt.recordStatus,
              refreshedReceipt.currentVersion,
              refreshedReceipt.acceptedAt,
            )
          }
          if (!refreshedActiveV1) {
            throw new ArkmePluginError('record-send-completion-pending', '记录已受理，服务端正在补齐同步，请稍后重试', true, 409, { writeOutcomeUnknown: true })
          }
        }
        throw replayError
      }
      return await finish(
        stringValue(replayed.record_uid).trim() || input.recordUid,
        createdRecordStatus(replayed, receipt.recordStatus),
        parsePositiveRecordInt(replayed.version),
        parsePositiveRecordInt(replayed.send_at) ?? receipt.acceptedAt,
      )
    }

    let sendAtMillis = input.initialSendAtMillis
    let refreshedSendAt = false
    if (
      input.refreshStalePersonalSendAt === true
      && input.queuedSendAtMillis !== undefined
      && Date.now() - input.queuedSendAtMillis > STALE_PERSONAL_SEND_AT_MS
    ) {
      const receipt = await readPersonalRecordWriteReceipt(host.runtime, session, input.recordUid, input.signal)
      if (receipt.state === 'accepted') {
        return await settlePersonalReceipt(receipt, 'precheck')
      }
      if (receipt.state === 'not_accepted') {
        sendAtMillis = Date.now()
        refreshedSendAt = sendAtMillis !== input.queuedSendAtMillis
      }
    }
    try {
      const result = await host.record.createPersonalRecord<Record<string, unknown>>(
        input.createPath,
        input.buildBody(sendAtMillis),
        session,
        input.signal,
        ...(input.trackWriteOutcome ? [{ trackWriteOutcome: true }] : []),
      )
      return await finish(
        stringValue(result.record_uid).trim() || input.recordUid,
        createdRecordStatus(result),
        parsePositiveRecordInt(result.version),
        parsePositiveRecordInt(result.send_at) ?? sendAtMillis,
      )
    } catch (error) {
      // Only reconcile a 40001 create rejection for a frozen durable task when either we just observed
      // not_accepted and refreshed send_at (race with an earlier attempt) or the backend explicitly
      // returned ErrRecordStaleVersion ("record version is stale", i.e. server record is already v2+/deleted).
      // Unfrozen direct sends and same-version payload/topic conflicts always preserve backend 40001 rejections.
      if (input.canReconcileCreateRejection !== true || (!refreshedSendAt && !isRecordStaleVersionError(error)) || !isRecordCreateRejection(error)) throw error
      let receipt: PersonalRecordWriteReceipt
      try {
        receipt = await readPersonalRecordWriteReceipt(host.runtime, session, input.recordUid, input.signal)
      } catch {
        throw error
      }
      if (receipt.state === 'accepted') {
        try {
          return await settlePersonalReceipt(receipt, 'after-rejection', sendAtMillis)
        } catch (settleError) {
          if (settleError instanceof ArkmePluginError && settleError.code === 'record-create-conflict-unverified') {
            throw error
          }
          throw settleError
        }
      }
      throw error
    }
  }

export async function finishPersonalRecordSend(host: MessageStateAndTokensHost, session: ArkmeSessionCredentials, sourceRef: string, source: ArkmeSourceRefPayload, input: {
      recordUid: string
      confirmedRecordUid: string
      status: number
      version: number | undefined
      sendAtMillis?: number
      title: string
      textContent: string
      tagText?: string
      tagStartOffset?: number
      textFormat: 'plain' | 'markdown'
      templateKind: number
      displayKind: number
      assets?: readonly ArkmeUploadedAsset[]
      attachConfirmedReferences?: boolean
      swallowInvalidateError?: boolean
      signal?: AbortSignal
    }): Promise<ArkmeSourceSendResult> {
    const activeV1 = isAuthoritativeActiveV1Record(input.status, input.version)
    if (activeV1) {
      await host.record.syncCreatedRecordTags?.(
        input.confirmedRecordUid,
        input.tagText ?? input.textContent,
        session.userId,
        input.signal,
        input.tagStartOffset === undefined ? input.textFormat : undefined,
        input.tagStartOffset,
      )
    } else {
      reconcileSelfFeedSuperseded(host.runtime, session.userId, input.confirmedRecordUid, input.status, input.version)
    }
    if (input.swallowInvalidateError) {
      try { await host.realtime.invalidateRecordProjection({ contentOnly: true }) } catch { /* Accepted owner truth survives a local refresh failure. */ }
    } else {
      await host.realtime.invalidateRecordProjection({ contentOnly: true })
    }
    const baseResult: ArkmeSourceSendResult = {
      sourceRef,
      itemUid: input.confirmedRecordUid,
      status: input.status,
      ...(input.sendAtMillis === undefined ? {} : { sendAtMillis: input.sendAtMillis }),
      ...(input.version === undefined ? {} : { recordVersion: input.version }),
      ...(activeV1 ? {} : { contentSuperseded: true as const }),
      localState: 'synced',
    }
    if (!activeV1 || input.attachConfirmedReferences === false) {
      return baseResult
    }
    return await host.withConfirmedSendReferences(baseResult, session, {
      sourceKind: 'record',
      sourceOwnerRef: source.ownerRef,
      recordUid: input.recordUid,
      title: input.title,
      textContent: input.textContent,
      textFormat: input.textFormat,
      sendAtMillis: input.sendAtMillis ?? Date.now(),
      templateKind: input.templateKind,
      displayKind: input.displayKind,
      ...(input.assets === undefined ? {} : { assets: input.assets }),
    })
  }

export async function withConfirmedSendReferences(host: MessageStateAndTokensHost, sent: ArkmeSourceSendResult, session: ArkmeSessionCredentials, input: ArkmeSentMessageActionInput): Promise<ArkmeSourceSendResult> {
    if (sent.localState !== 'synced' || sent.contentSuperseded) return sent
    const recordUid = sent.itemUid.trim() || input.recordUid.trim()
    const relationUid = input.relationUid?.trim() ?? ''
    if (recordUid === '' || (input.sourceKind === 'chat_relation' && relationUid === '')) return sent
    const contentBlocks: ArkmeTimelineItem['contentBlocks'] = input.assets?.map((asset, sortOrder) => ({
      kind: asset.fileKind === 1 ? 'image' : asset.fileKind === 2 ? 'audio' : asset.fileKind === 3 ? 'video' : 'file',
      mediaRef: '',
      fileAssetUid: asset.fileAssetUid,
      fileName: asset.fileName,
      mimeType: asset.mimeType,
      size: asset.size,
      sortOrder,
    }))
    try {
      const signingKey = await host.runtime.stateStore.uniqueCode()
      const source=input.sourceKind==='chat_relation'?await host.source.openSourceRef(sent.sourceRef,session.userId):undefined
      const audienceKey=source?.groupDelegation?await host.source.sourceScopeKey(source):undefined
      const representation = input.sourceKind === 'chat_relation'
        ? await new GroupRepresentationCodec(host.runtime).snapshot(input.representation, session.userId) : undefined
      const withAction: ArkmeSourceSendResult = {
        ...sent,
        ...(representation === undefined ? {} : { representation }),
        messageActionRef: host.sealMessageActionRef(host.messageActionRefPayload({
          sourceKind: input.sourceKind,
          ...(audienceKey?{audienceKey}:{}),
          userId: session.userId,
          sourceOwnerRef: input.sourceOwnerRef,
          chatSessionUid: input.sourceKind === 'chat_relation' ? input.sourceOwnerRef : '',
          relationUid: input.sourceKind === 'chat_relation' ? relationUid : '',
          recordOwnerUserId: session.userId,
          recordUid,
          senderUserId: session.userId,
          senderName: '我',
          title: input.title,
          textContent: input.textContent,
          textFormat: input.textFormat ?? 'plain',
          sendAtMillis: input.sendAtMillis,
          ...(sent.sequence === undefined ? {} : { sourceSequence: sent.sequence }),
          templateKind: input.templateKind,
          displayKind: input.displayKind,
          ...(contentBlocks === undefined ? {} : { contentBlocks }),
        }), signingKey),
      }
      if (input.sourceKind !== 'record' || sent.status !== 1) return withAction
      try {
        const source = await host.source.openSourceRef(sent.sourceRef, session.userId)
        if (source.kind !== 'send_to_self' && source.kind !== 'default_category' && source.kind !== 'topic') return withAction
        return { ...withAction, recordTopicAssignmentRef: sealRecordTopicAssignmentRef({
          userId: session.userId, sourceKind: source.kind, sourceOwnerRef: source.ownerRef,
          recordUid, sourceTopicUid: source.kind === 'topic' ? source.ownerRef : '',
        }, signingKey) }
      } catch { return withAction }
    } catch {
      return sent
    }
  }

export function withPersonalRecordCapabilities(host: MessageStateAndTokensHost, source: ArkmeSourceRefPayload, item: ArkmeTimelineItem, userId: number, signingKey: string, recordOwnerUserId: number, sourceTopicUid: string | undefined): ArkmeTimelineItem {
    item = { ...item, ...recordDeletionCapability({ userId, sourceKind: source.kind, sourceOwnerRef: source.ownerRef,
      recordUid: item.itemUid, recordVersion: item.recordVersion ?? 0, recordOwnerUserId,
      isMe: item.isMe === true, status: item.status }, signingKey) }
    if ((source.kind !== 'send_to_self' && source.kind !== 'default_category' && source.kind !== 'topic')
      || recordOwnerUserId !== userId || item.status !== 1 || item.itemUid.trim() === '' || sourceTopicUid === undefined) return item
    return { ...item, recordTopicAssignmentRef: sealRecordTopicAssignmentRef({
      userId, sourceKind: source.kind, sourceOwnerRef: source.ownerRef, recordUid: item.itemUid, sourceTopicUid,
    }, signingKey) }
  }

export function withRecordMessageActionRef(host: MessageStateAndTokensHost, source: ArkmeSourceRefPayload, item: ArkmeTimelineItem, userId: number, signingKey: string): ArkmeTimelineItem {
    if ((source.kind !== 'send_to_self' && source.kind !== 'default_category' && source.kind !== 'topic')
      || item.itemUid.trim() === '' || !item.isMe) {
      return item
    }
    return {
      ...item,
      messageActionRef: host.sealMessageActionRef(host.messageActionRefPayload({
        sourceKind: 'record',
        userId,
        sourceOwnerRef: source.ownerRef,
        chatSessionUid: '',
        relationUid: '',
        recordOwnerUserId: userId,
        recordUid: item.itemUid,
        senderUserId: userId,
        senderName: item.senderName,
        title: item.title,
        textContent: item.textContent,
      textFormat: item.textFormat ?? 'plain',
        sendAtMillis: item.sendAtMillis,
        templateKind: item.templateKind ?? 1,
        displayKind: item.displayKind ?? 0,
        contentBlocks: item.contentBlocks,
        ...(item.archiveRevision === undefined ? {} : { archiveRevision: item.archiveRevision }),
      }), signingKey),
    }
  }

export function sealMessageActionRef(host: MessageStateAndTokensHost, payload: ArkmeMessageActionRefPayload, signingKey: string): string {
    const encoded = encodeOpaqueJson(payload)
    const signature = createHmac('sha256', signingKey).update(encoded).digest('base64url')
    return `arkme-message-action-v1.${encoded}.${signature}`
  }

export async function openMessageActionRefs(host: MessageStateAndTokensHost, actionRefs: readonly string[], expectedUserId: number, source: ArkmeSourceRefPayload): Promise<ArkmeMessageActionRefPayload[]> {
    const normalizedRefs = actionRefs.map(value => value.trim()).filter(value => value !== '')
    const uniqueRefs = new Set(normalizedRefs)
    if (normalizedRefs.length !== uniqueRefs.size) {
      throw new ArkmePluginError('message-actions-selection-invalid', '不能选择重复消息', false)
    }
    const references: ArkmeMessageActionRefPayload[] = []
    const relationIdentities = new Set<string>()
    for (const actionRef of normalizedRefs) {
      const reference = await host.openMessageActionRef(actionRef, expectedUserId, source)
      const relationIdentity = reference.sourceKind === 'chat_relation'
        ? `chat_relation\u0000${reference.chatSessionUid}\u0000${reference.relationUid}`
        : `record\u0000${String(reference.recordOwnerUserId)}\u0000${reference.recordUid}`
      if (!relationIdentities.add(relationIdentity)) {
        throw new ArkmePluginError('message-actions-selection-invalid', '不能选择重复消息', false)
      }
      references.push(reference)
    }
    return references
  }

export async function openMessageActionRef(host: MessageStateAndTokensHost, actionRef: string, expectedUserId: number, source: ArkmeSourceRefPayload): Promise<ArkmeMessageActionRefPayload> {
    const parts = actionRef.trim().split('.')
    if (parts.length !== 3 || parts[0] !== 'arkme-message-action-v1') {
      throw new ArkmePluginError('message-action-ref-invalid', '消息操作引用无效，请刷新后重试', false)
    }
    const payload = parts[1] ?? ''
    const supplied = Buffer.from(parts[2] ?? '', 'base64url')
    const expected = createHmac('sha256', await host.runtime.stateStore.uniqueCode()).update(payload).digest()
    if (supplied.length !== expected.length || !timingSafeEqual(supplied, expected)) {
      throw new ArkmePluginError('message-action-ref-invalid', '消息操作引用无效，请刷新后重试', false)
    }
    let parsed: Record<string, unknown>
    try { parsed = objectValue(decodeOpaqueJson(payload)) }
    catch (error) {
      throw new ArkmePluginError('message-action-ref-invalid', '消息操作引用无效，请刷新后重试', false, 400, { cause: error })
    }
    const fileNames = listValue(parsed.fileNames).map(value => stringValue(value).trim()).filter(value => value !== '').slice(0, 5)
    const sourceKind = stringValue(parsed.sourceKind).trim()
    const result: ArkmeMessageActionRefPayload = {
      version: 1,
      sourceKind: sourceKind === 'record' ? 'record' : 'chat_relation',
      userId: Math.trunc(numberValue(parsed.userId)),
      sourceOwnerRef: stringValue(parsed.sourceOwnerRef).trim(),
      ...(parsed.audienceKey!==undefined?{audienceKey:stringValue(parsed.audienceKey)}:{}),
      chatSessionUid: stringValue(parsed.chatSessionUid).trim(),
      relationUid: stringValue(parsed.relationUid).trim(),
      recordOwnerUserId: recordOwnerId(parsed.recordOwnerUserId),
      recordUid: stringValue(parsed.recordUid).trim(),
      senderUserId: recordOwnerId(parsed.senderUserId),
      senderName: stringValue(parsed.senderName).trim() || 'Arkme用户',
      title: stringValue(parsed.title),
      textContent: stringValue(parsed.textContent),
      textFormat: arkmeRecordTextFormat(parsed),
      sendAtMillis: Math.trunc(numberValue(parsed.sendAtMillis)),
      sourceSequence: Math.max(0, Math.trunc(numberValue(parsed.sourceSequence))),
      templateKind: Math.trunc(numberValue(parsed.templateKind)),
      displayKind: Math.trunc(numberValue(parsed.displayKind)),
      imageCount: Math.max(0, Math.trunc(numberValue(parsed.imageCount))),
      voiceCount: Math.max(0, Math.trunc(numberValue(parsed.voiceCount))),
      fileCount: Math.max(0, Math.trunc(numberValue(parsed.fileCount))),
      fileNames,
      ...(typeof parsed.archiveRevision === 'number' && Number.isSafeInteger(parsed.archiveRevision) && parsed.archiveRevision >= 0
        ? { archiveRevision: parsed.archiveRevision }
        : {}),
    }
    const matchesChatSource = result.sourceKind === 'chat_relation'
      && (source.kind === 'private_chat' || source.kind === 'group_chat')
      && result.sourceOwnerRef === source.ownerRef
      && result.chatSessionUid === source.ownerRef
      && result.relationUid !== ''
      && result.recordUid !== ''
    const matchesRecordSource = result.sourceKind === 'record'
      && (source.kind === 'send_to_self' || source.kind === 'default_category' || source.kind === 'topic')
      && result.sourceOwnerRef === source.ownerRef
      && result.chatSessionUid === ''
      && result.relationUid === ''
      && result.recordOwnerUserId === expectedUserId
      && result.recordUid !== ''
    const audienceKey=source.groupDelegation?await host.source.sourceScopeKey(source):undefined
    if (parsed.version !== 1 || result.userId !== expectedUserId || result.audienceKey!==audienceKey || (!matchesChatSource && !matchesRecordSource)) {
      throw new ArkmePluginError('message-action-ref-invalid', '消息操作引用与当前账号或会话不匹配，请刷新后重试', false, 403)
    }
    return result
  }

export function forwardClientRequestId(host: MessageStateAndTokensHost, targetChatSessionUid: string, references: readonly ArkmeMessageActionRefPayload[], sendAtMillis: number): string {
    const sourceIdentity = references.map(reference => reference.sourceKind === 'chat_relation'
      ? `chat_record:${reference.chatSessionUid}:${reference.relationUid}`
      : reference.recordUid).join('|')
    const sourceHash = createHash('sha256').update(sourceIdentity).digest('hex').slice(0, 16)
    return `forward_${targetChatSessionUid}_${String(Math.trunc(sendAtMillis))}_${sourceHash}`
  }

export function forwardReferencesOrderedForCommand(host: MessageStateAndTokensHost, references: ArkmeMessageActionRefPayload[]): ArkmeMessageActionRefPayload[] {
    if (references.length < 2 || !references.every(reference =>
      reference.sourceKind === 'chat_relation' && reference.sourceSequence > 0 && reference.chatSessionUid.trim() !== '',
    )) {
      return references
    }
    const sourceSessionUid = references[0]?.chatSessionUid.trim() ?? ''
    if (sourceSessionUid === '' || !references.every(reference => reference.chatSessionUid.trim() === sourceSessionUid)) {
      return references
    }
    const ordered = references.map((reference, index) => ({ reference, index }))
      .sort((left, right) => {
        const sequenceCompare = left.reference.sourceSequence - right.reference.sourceSequence
        return sequenceCompare === 0 ? left.index - right.index : sequenceCompare
      })
      .map(item => item.reference)
    return ordered.every((reference, index) => reference === references[index]) ? references : ordered
  }

export function validateForwardReferences(host: MessageStateAndTokensHost, references: readonly ArkmeMessageActionRefPayload[]): void {
    const sourceTypes = new Set(references.map(reference => reference.sourceKind))
    if (sourceTypes.size > 1) {
      throw new ArkmePluginError('message-actions-selection-invalid', '暂不支持混合转发不同类型的消息', false)
    }
    if (!sourceTypes.has('chat_relation')) return
    const sourceChatSessionUids = new Set(references.map(reference => reference.chatSessionUid.trim()).filter(value => value !== ''))
    if (sourceChatSessionUids.size > 1) {
      throw new ArkmePluginError('message-actions-selection-invalid', '暂不支持跨会话转发聊天消息', false)
    }
  }

export function forwardSourceItemBody(host: MessageStateAndTokensHost, reference: ArkmeMessageActionRefPayload, accessRef?:string): Record<string, unknown> {
    if (reference.sourceKind === 'chat_relation') {
      return {
        source_type: 'chat_record',
        record_uid: reference.recordUid,
        source_chat_session_uid: reference.chatSessionUid,
        source_rel_uid: reference.relationUid,
        ...(accessRef?{access_ref:accessRef}:{}),
        ...(reference.sourceSequence > 0 ? { source_seq: reference.sourceSequence } : {}),
      }
    }
    return {
      source_type: 'record',
      record_uid: reference.recordUid,
    }
  }

export function sealMessageRef(host: MessageStateAndTokensHost, userId: number, chatSessionUid: string, relationUid: string, signingKey: string, audienceKey?:string): string {
      const payload = encodeOpaqueJson({ version: 1, userId, chatSessionUid, relationUid,...(audienceKey?{audienceKey}:{}) } satisfies ArkmeMessageRefPayload)
      const signature = createHmac('sha256', signingKey).update(payload).digest('base64url')
      return `arkme-message-v1.${payload}.${signature}`
    }

export function sealMessageWithdrawalRef(host: MessageStateAndTokensHost, userId: number, chatSessionUid: string, relationUid: string, signingKey: string, audienceKey?:string): string {
    const payload = encodeOpaqueJson({
      version: 1, userId, chatSessionUid, relationUid,...(audienceKey?{audienceKey}:{}),
    } satisfies ArkmeMessageWithdrawalRefPayload)
    const signature = createHmac('sha256', signingKey).update(payload).digest('base64url')
    return `${MESSAGE_WITHDRAWAL_REF_PREFIX}.${payload}.${signature}`
  }

export async function openMessageWithdrawalRef(host: MessageStateAndTokensHost, messageWithdrawalRef: string, expectedUserId: number): Promise<ArkmeMessageWithdrawalRefPayload> {
    const parsed = await host.openSignedOpaquePayload(
      messageWithdrawalRef,
      MESSAGE_WITHDRAWAL_REF_PREFIX,
      'message-withdrawal-ref-invalid',
      '消息撤回引用无效，请刷新后重试',
    )
    const result: ArkmeMessageWithdrawalRefPayload = {
        ...(parsed.audienceKey===undefined?{}:{audienceKey:stringValue(parsed.audienceKey)}),
      version: 1,
      userId: Math.trunc(numberValue(parsed.userId)),
      chatSessionUid: stringValue(parsed.chatSessionUid).trim(),
      relationUid: stringValue(parsed.relationUid).trim(),
    }
    if (parsed.audienceKey!==undefined&&(!result.audienceKey||result.audienceKey.length>256) || parsed.version !== 1 || result.userId !== expectedUserId
      || result.chatSessionUid === '' || result.relationUid === '') {
      throw new ArkmePluginError('message-withdrawal-ref-invalid', '消息撤回引用与当前账号不匹配', false, 403)
    }
    return result
  }

export async function sealJoinRestrictionCursor(host: MessageStateAndTokensHost, payload: ArkmeJoinRestrictionCursorPayload): Promise<string> {
    const encoded = encodeOpaqueJson(payload)
    const signature = createHmac('sha256', await host.runtime.stateStore.uniqueCode()).update(encoded).digest('base64url')
    return `${JOIN_RESTRICTION_CURSOR_PREFIX}.${encoded}.${signature}`
  }

export async function openJoinRestrictionCursor(host: MessageStateAndTokensHost, cursor: string, expectedUserId: number, expectedChatSessionUid: string): Promise<ArkmeJoinRestrictionCursorPayload> {
    const parsed = await host.openSignedOpaquePayload(
      cursor,
      JOIN_RESTRICTION_CURSOR_PREFIX,
      'join-restriction-cursor-invalid',
      '限制名单游标无效，请重新打开',
    )
    const result: ArkmeJoinRestrictionCursorPayload = {
      version: 1,
      userId: Math.trunc(numberValue(parsed.userId)),
      chatSessionUid: stringValue(parsed.chatSessionUid).trim(),
      updatedAt: Math.trunc(numberValue(parsed.updatedAt)),
      targetUserId: Math.trunc(numberValue(parsed.targetUserId)),
    }
    if (parsed.version !== 1 || result.userId !== expectedUserId
      || result.chatSessionUid !== expectedChatSessionUid
      || result.updatedAt <= 0 || result.targetUserId <= 0) {
      throw new ArkmePluginError('join-restriction-cursor-invalid', '限制名单游标与当前账号或群聊不匹配', false, 403)
    }
    return result
  }

export async function openSignedOpaquePayload(host: MessageStateAndTokensHost, reference: string, prefix: string, code: string, message: string): Promise<Record<string, unknown>> {
    const parts = reference.trim().split('.')
    if (parts.length !== 3 || parts[0] !== prefix) throw new ArkmePluginError(code, message, false)
    const encoded = parts[1] ?? ''
    const supplied = Buffer.from(parts[2] ?? '', 'base64url')
    const expected = createHmac('sha256', await host.runtime.stateStore.uniqueCode()).update(encoded).digest()
    if (supplied.length !== expected.length || !timingSafeEqual(supplied, expected)) {
      throw new ArkmePluginError(code, message, false)
    }
    try { return objectValue(decodeOpaqueJson(encoded)) }
    catch (error) { throw new ArkmePluginError(code, message, false, 400, { cause: error }) }
  }

export async function openMessageRef(host: MessageStateAndTokensHost, messageRef: string, expectedUserId: number): Promise<ArkmeMessageRefPayload> {
      const parts = messageRef.trim().split('.')
      if (parts.length !== 3 || parts[0] !== 'arkme-message-v1') {
        throw new ArkmePluginError('message-ref-invalid', 'Arkme 消息引用无效', false)
      }
      const payload = parts[1] ?? ''
      const supplied = Buffer.from(parts[2] ?? '', 'base64url')
      const expected = createHmac('sha256', await host.runtime.stateStore.uniqueCode()).update(payload).digest()
      if (supplied.length !== expected.length || !timingSafeEqual(supplied, expected)) {
        throw new ArkmePluginError('message-ref-invalid', 'Arkme 消息引用无效', false)
      }
      let parsed: Record<string, unknown>
      try {
        parsed = objectValue(decodeOpaqueJson(payload))
      } catch (error) {
        throw new ArkmePluginError('message-ref-invalid', 'Arkme 消息引用无效', false, 400, { cause: error })
      }
      const result: ArkmeMessageRefPayload = {
        ...(parsed.audienceKey===undefined?{}:{audienceKey:stringValue(parsed.audienceKey)}),
        version: 1,
        userId: numberValue(parsed.userId),
        chatSessionUid: stringValue(parsed.chatSessionUid).trim(),
        relationUid: stringValue(parsed.relationUid).trim(),
      }
      if (parsed.audienceKey!==undefined&&(!result.audienceKey||result.audienceKey.length>256) || parsed.version !== 1 || result.userId !== expectedUserId || result.chatSessionUid === ''
        || result.relationUid === '') {
        throw new ArkmePluginError('message-ref-invalid', 'Arkme 消息引用与当前账号不匹配', false, 403)
      }
      return result
    }

async function sealRetroactivePurgeRef(host: MessageStateAndTokensHost, payload: ArkmeRetroactivePurgeRefPayload): Promise<string> {
  const encoded = encodeOpaqueJson(payload)
  const signature = createHmac('sha256', await host.runtime.stateStore.uniqueCode()).update(encoded).digest('base64url')
  return `${RETROACTIVE_PURGE_REF_PREFIX}.${encoded}.${signature}`
}

async function openRetroactivePurgeRef(host: MessageStateAndTokensHost, reference: string, expectedUserId: number, expectedChatSessionUid: string): Promise<ArkmeRetroactivePurgeRefPayload> {
  const parsed = await host.openSignedOpaquePayload(reference, RETROACTIVE_PURGE_REF_PREFIX, 'retroactive-purge-ref-invalid', '补撤回引用无效，请刷新操作记录后重试')
  const result: ArkmeRetroactivePurgeRefPayload = {
    version: 1,
    userId: Math.trunc(numberValue(parsed.userId)),
    chatSessionUid: stringValue(parsed.chatSessionUid).trim(),
    targetUserId: Math.trunc(numberValue(parsed.targetUserId)),
    sourceOperationUid: stringValue(parsed.sourceOperationUid).trim(),
  }
  if (parsed.version !== 1 || result.userId !== expectedUserId || result.chatSessionUid !== expectedChatSessionUid
    || !Number.isSafeInteger(result.targetUserId) || result.targetUserId <= 0 || result.sourceOperationUid === '') {
    throw new ArkmePluginError('retroactive-purge-ref-invalid', '补撤回引用与当前群聊不匹配', false, 403)
  }
  return result
}

async function sealModerationLogCursor(host: MessageStateAndTokensHost, payload: ArkmeModerationLogCursorPayload): Promise<string> {
  const encoded = encodeOpaqueJson(payload)
  const signature = createHmac('sha256', await host.runtime.stateStore.uniqueCode()).update(encoded).digest('base64url')
  return `${MODERATION_LOG_CURSOR_PREFIX}.${encoded}.${signature}`
}

async function openModerationLogCursor(host: MessageStateAndTokensHost, cursor: string, expectedUserId: number, expectedChatSessionUid: string): Promise<string> {
  const parsed = await host.openSignedOpaquePayload(cursor, MODERATION_LOG_CURSOR_PREFIX, 'moderation-log-cursor-invalid', '操作记录游标无效，请重新打开')
  const userId = Math.trunc(numberValue(parsed.userId))
  const chatSessionUid = stringValue(parsed.chatSessionUid).trim()
  const rawCursor = stringValue(parsed.cursor).trim()
  if (parsed.version !== 1 || userId !== expectedUserId || chatSessionUid !== expectedChatSessionUid || rawCursor === '') {
    throw new ArkmePluginError('moderation-log-cursor-invalid', '操作记录游标与当前群聊不匹配', false, 403)
  }
  return rawCursor
}

export async function purgeGroupMemberMessages(
  host: MessageStateAndTokensHost,
  sourceRef: string,
  options: { memberRef?: string; retroactivePurgeRef?: string; clientOperationUid?: string; signal?: AbortSignal } = {},
): Promise<import('../../types.js').ArkmeGroupMemberMessagesPurgeResult> {
  const session = await host.runtime.requireSession()
  const normalizedSourceRef = sourceRef.trim()
  const source = await host.source.openSourceRef(normalizedSourceRef, session.userId)
  if (source.kind !== 'group_chat') throw new ArkmePluginError('group-source-invalid', '仅支持撤回群聊成员消息', false)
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
  const data = await sourceChatPost<Record<string, unknown>>(host, source, '/api/v1/chats/governance/moderation/purge-member-messages', {
    chat_session_uid: source.ownerRef,
    target_user_id: targetUserId,
    ...(sourceOperationUid === undefined ? {} : { source_operation_uid: sourceOperationUid }),
    client_operation_uid: clientOperationUid,
  }, session, options.signal)
  const operationUid = stringValue(data.operation_uid).trim()
  const recalledCount = numberValue(data.recalled_message_count)
  if (stringValue(data.chat_session_uid).trim() !== source.ownerRef || numberValue(data.target_user_id) !== targetUserId
    || operationUid === '' || !Number.isSafeInteger(recalledCount) || recalledCount < 0 || typeof data.already_purged !== 'boolean') {
    throw new ArkmePluginError('group-member-purge-invalid-response', '撤回成员消息服务返回无效', true, 502)
  }
  if (!source.groupDelegation) host.realtime?.scheduleChatSessionProjection?.(source.ownerRef, 0, undefined, false, true, 0, Date.now())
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
  host: MessageStateAndTokensHost,
  sourceRef: string,
  options: { cursor?: string; limit?: number; signal?: AbortSignal } = {},
): Promise<import('../../types.js').ArkmeGroupModerationLogPage> {
  const session = await host.runtime.requireSession()
  const normalizedSourceRef = sourceRef.trim()
  const source = await host.source.openSourceRef(normalizedSourceRef, session.userId)
  if (source.kind !== 'group_chat') throw new ArkmePluginError('group-source-invalid', '仅支持查看群聊管理操作记录', false)
  const rawCursor = options.cursor === undefined || options.cursor.trim() === ''
    ? ''
    : await openModerationLogCursor(host, options.cursor.trim(), session.userId, source.ownerRef)
  const limit = Math.min(100, Math.max(1, Math.trunc(options.limit ?? 30)))
  const data = await sourceChatPost<Record<string, unknown>>(host, source, '/api/v1/chats/governance/moderation/logs', {
    chat_session_uid: source.ownerRef, cursor: rawCursor, limit,
  }, session, options.signal)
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
    const memberRef = targetUserId > 0 ? await host.sealChatMemberRef(session.userId, source.ownerRef, targetUserId, signingKey) : undefined
    const retroactivePurgeRef = canRetroactivePurge
      ? await sealRetroactivePurgeRef(host, { version: 1, userId: session.userId, chatSessionUid: source.ownerRef, targetUserId, sourceOperationUid: operationUid })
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
      nextCursor: await sealModerationLogCursor(host, { version: 1, userId: session.userId, chatSessionUid: source.ownerRef, cursor: nextRawCursor }),
    }),
  }
}
