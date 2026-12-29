// PARITY_SPEC: docs/feature-parity/retire-at-asen-mention.md
import { buildStickerMetaWire, validateStickerProvenanceWire, type StickerPackSendInput } from '../../sticker-pack-contract.js'
import { withNotWrittenOutcome } from '../service-error.js'
import type { PendingAttachment } from '../progressive-attachments.js'
import type { RecordExcerpt } from '../../record-excerpt.js'
import { requireFrozenTeamSendTime } from '../group-representation.js'
import { GroupRepresentationCodec, bindGroupSourceRepresentation } from '../group-representation.js'
import type { TeamRepresentationSelection } from '../../team-group-contract.js'
import { longArticleImageDestinations } from '../../long-article-content.js'
import { GroupTeamMentionCodec } from '../group-team-mention.js'
import { encodeMentionMetadata, type ResolvedMentions } from '../mention-metadata-codec.js'
import { recordOwnerId, type RecordOwnerId } from '../../record-owner-id.js'
import { recordDeletionCapability } from '../../record-deletion-ref.js'
import { arkmeEscapeMarkdownText, arkmeRecordTextFormat, arkmeMarkdownHashTagRanges, arkmeMarkdownPlainText, arkmeMarkdownTextRanges } from '../../markdown.js'
import { createHash, randomUUID } from 'node:crypto'
import type { ArkmeSessionCredentials } from '../../keychain-store.js'
import type { ArkmeTeamMentionInput, ArkmeBotMentionInput, ArkmeDirectTextSendResult, ArkmeFavoriteSticker, ArkmeFavoriteStickerList, ArkmeFavoriteStickerAddInput, ArkmeFavoriteStickerManageAction, ArkmeHumanMentionInput, ArkmeLongArticleDetail, ArkmeLongArticleDraft, ArkmeRichSendInput, ArkmeRecordCaptureContext, ArkmeSourceSendResult, ArkmeTimelineItem, ArkmeUploadedAsset } from '../../types.js'
import type { ArkmeMediaDescriptor, ArkmeChatMediaSource } from '../media-service.js'
import { arkmeRecordCaptureContextPayload, isAuthoritativeActiveV1Record, parsePositiveRecordInt, readPersonalRecordWriteReceipt, reconcileSelfFeedSuperseded } from '../record-service.js'
import { ArkmePluginError, objectValue, stringValue } from '../service.js'
import { arkmeRichBackgroundSound } from '../../record-background-sound.js'
import { arkmeHashTagContentPayload, arkmeHashTagPayload } from '../../hashtag.js'
import type { ArkmeSourceRefPayload } from '../source-service.js'
import { type ChatServiceCore, type ArkmeChatHumanMentionRefPayload, type ArkmeMessageActionRefPayload, type ArkmeSentMessageActionInput, RESERVED_ASEN_BOT_UID, arkmeRichContentPayload, booleanValue, favoriteStickerPersistenceItem, isAgentAuthoredChatSend, listValue, numberValue, resolveDelegatedSendMode, sourceChatPost, sourceMessageCreation } from './shared.js'

export interface MessageWritesHost extends ChatServiceCore {
  confirmSourceSend(input: import('../../file-transfer-contract.js').ArkmeFileSendInput, signal?: AbortSignal): Promise<ArkmeSourceSendResult|undefined|null|false>
  delegatedMediaSource(source: ArkmeSourceRefPayload, raw: Record<string,unknown>): Promise<ArkmeChatMediaSource|undefined>
  memberRead(session: ArkmeSessionCredentials, source: ArkmeSourceRefPayload, path: string, body: Record<string, unknown>, signal?: AbortSignal, cacheMs?: number): Promise<Record<string, unknown>>
  favoriteStickers(signal?: AbortSignal): Promise<ArkmeFavoriteStickerList>
  forwardClientRequestId(targetChatSessionUid: string, references: readonly ArkmeMessageActionRefPayload[], sendAtMillis: number): string
  forwardReferencesOrderedForCommand(references: ArkmeMessageActionRefPayload[]): ArkmeMessageActionRefPayload[]
  forwardSourceItemBody(reference: ArkmeMessageActionRefPayload, accessRef?: string): Record<string, unknown>
  groupBotMentionSend(sourceRef: string, source: ArkmeSourceRefPayload, text: string, botRefs: readonly string[], recordUid: string, relationUid: string, session: ArkmeSessionCredentials, signal?: AbortSignal, options?: { representation?: TeamRepresentationSelection; speakAsPersonal?: boolean; sendAtMillis?: number; agentAuthored?: boolean; recordDurationMillis?: number; captureContext?: ArkmeRecordCaptureContext; textFormat?: 'plain' | 'markdown' }): Promise<ArkmeSourceSendResult>
  mentionContentPayload(source: ArkmeSourceRefPayload, rawText: string, normalizedText: string, humanInputs: readonly ArkmeHumanMentionInput[], botInputs: readonly ArkmeBotMentionInput[], session: ArkmeSessionCredentials, signal?: AbortSignal, textFormat?: 'plain' | 'markdown', teamInputs?: readonly ArkmeTeamMentionInput[]): Promise<Record<string, unknown>>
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
  openChatHumanMentionRef(mentionRef: string, expectedViewerUserId: number, expectedChatSessionUid: string): Promise<ArkmeChatHumanMentionRefPayload>
  openMessageActionRef(actionRef: string, expectedUserId: number, source: ArkmeSourceRefPayload): Promise<ArkmeMessageActionRefPayload>
  openMessageActionRefs(actionRefs: readonly string[], expectedUserId: number, source: ArkmeSourceRefPayload): Promise<ArkmeMessageActionRefPayload[]>
  postChatTextRecord(chatSessionUid: string, text: string, recordUid: string, relationUid: string, sendAtMillis: number, session: ArkmeSessionCredentials, signal?: AbortSignal, options?: {
      representation?: TeamRepresentationSelection; speakAsPersonal?: boolean; sendAtMillis?: number; agentAuthored?: boolean
      recordDurationMillis?: number
      captureContext?: ArkmeRecordCaptureContext
      initialAiPolish?: Record<string, unknown>
      contentPayload?: Record<string, unknown>
      source?: ArkmeSourceRefPayload
    }): Promise<Record<string, unknown>>
  rawChatMembers(source: ArkmeSourceRefPayload, activeOnly: boolean, session: ArkmeSessionCredentials, signal?: AbortSignal): Promise<Record<string, unknown>[]>
  resolveMentions(source: ArkmeSourceRefPayload, rawText: string, normalizedText: string, humanInputs: readonly ArkmeHumanMentionInput[], botInputs: readonly ArkmeBotMentionInput[], session: ArkmeSessionCredentials, signal?: AbortSignal, textFormat?: 'plain' | 'markdown', teamInputs?: readonly ArkmeTeamMentionInput[]): Promise<ResolvedMentions>
  sealMessageActionRef(payload: ArkmeMessageActionRefPayload, signingKey: string): string
  sendChatSourceTextRaw(sourceRef: string, chatSessionUid: string, text: string, recordUid: string, relationUid: string, session: ArkmeSessionCredentials, initialAiPolish?: Record<string, unknown>, contentPayload?: Record<string, unknown>, signal?: AbortSignal, options?: { representation?: TeamRepresentationSelection; speakAsPersonal?: boolean; sendAtMillis?: number; agentAuthored?: boolean; recordDurationMillis?: number; captureContext?: ArkmeRecordCaptureContext; textFormat?: 'plain' | 'markdown' }): Promise<ArkmeSourceSendResult>
  sendPersonalRecordCreate(session: ArkmeSessionCredentials, sourceRef: string, source: ArkmeSourceRefPayload, input: {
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
    }): Promise<ArkmeSourceSendResult>
  sendSourceExcerpt(sourceRef: string, text: string, excerpt: RecordExcerpt, options: {recordUid:string;relationUid?:string;sendAtMillis?:number;expectedUserId:number;signal?:AbortSignal}): Promise<ArkmeSourceSendResult>
  sendSourceText(sourceRef: string, textContent: string, options?: {
        recordUid?: string
        excerpt?:RecordExcerpt
      relationUid?: string
        recordDurationMillis?: number
        captureContext?: ArkmeRecordCaptureContext
      botRefs?: readonly string[]
        teamMentions?: readonly ArkmeTeamMentionInput[]
        humanMentions?: readonly ArkmeHumanMentionInput[]
        botMentions?: readonly ArkmeBotMentionInput[]
        expectedUserId?: number
        signal?: AbortSignal
        representation?: TeamRepresentationSelection; speakAsPersonal?: boolean; sendAtMillis?: number; agentAuthored?: boolean
        textFormat?: 'plain' | 'markdown'
      }): Promise<ArkmeSourceSendResult>
  validateForwardReferences(references: readonly ArkmeMessageActionRefPayload[]): void
  withConfirmedSendReferences(sent: ArkmeSourceSendResult, session: ArkmeSessionCredentials, input: ArkmeSentMessageActionInput): Promise<ArkmeSourceSendResult>
  withPersonalRecordCapabilities(source: ArkmeSourceRefPayload, item: ArkmeTimelineItem, userId: number, signingKey: string, recordOwnerUserId: number, sourceTopicUid: string | undefined): ArkmeTimelineItem
  withRecordMessageActionRef(source: ArkmeSourceRefPayload, item: ArkmeTimelineItem, userId: number, signingKey: string): ArkmeTimelineItem
}

export async function forwardSourceMessages(host: MessageWritesHost, sourceRef: string, actionRefs: readonly string[], options: { representation?:TeamRepresentationSelection; speakAsPersonal?: boolean; targetSourceRef?: string; targetConversationRef?: string; recordUid?: string; relationUid?: string; commentText?: string; expectedUserId?: number; sendAtMillis?: number; signal?: AbortSignal } = {}): Promise<ArkmeSourceSendResult> {
    requireFrozenTeamSendTime(options)
      const session = await host.runtime.requireSession()
      if (options.expectedUserId !== undefined && options.expectedUserId !== session.userId) throw new ArkmePluginError('file-account-changed', '账号已切换', false, 403)
      if (options.sendAtMillis !== undefined && (!Number.isSafeInteger(options.sendAtMillis) || options.sendAtMillis <= 0)) throw new ArkmePluginError('message-actions-time-invalid', '发送时间无效', false)
      const source = await host.source.openSourceRef(sourceRef, session.userId)
      if (options.targetConversationRef !== undefined) {
        if (!options.targetConversationRef.trim() || options.targetSourceRef !== undefined || options.representation !== undefined || !host.forwardToTeam) throw new ArkmePluginError('message-actions-target-invalid', '转发目标无效，请重新选择', false, 400)
        const references = host.forwardReferencesOrderedForCommand(await host.openMessageActionRefs(actionRefs, session.userId, source))
        if (!references.length || references.length > 100) throw new ArkmePluginError('message-actions-selection-invalid', '请选择 1 至 100 条消息', false)
        host.validateForwardReferences(references)
        return host.forwardToTeam({ targetConversationRef: options.targetConversationRef, expectedUserId: session.userId,
          requestId: options.recordUid?.trim() ?? '', sendAtMillis: options.sendAtMillis ?? 0,
          ...(options.commentText ? { commentText: options.commentText } : {}),
          sources: references.map(reference => ({ record_uid: reference.recordUid,
            ...(reference.sourceKind === 'record' ? { record_owner_user_id: session.userId } : {}),
            ...(reference.sourceKind === 'chat_relation' ? { chat_session_uid: reference.chatSessionUid, relation_uid: reference.relationUid, ...(source.groupDelegation?{access_ref:source.groupDelegation.accessRef}:{}) } : {}),
          })),
        }, options.signal)
      }
      const targetSourceRef = options.targetSourceRef?.trim() || sourceRef
      const targetSource = targetSourceRef === sourceRef ? source : await host.source.openSourceRef(targetSourceRef, session.userId)
      if(options.representation&&targetSource.kind!=='group_chat')throw new ArkmePluginError('team-identity-target-invalid','团队身份仅用于普通群',false,409)
      const commentText = options.commentText?.trim() ?? ''
      if (commentText.length > host.runtime.config.maxTextLength) {
        throw new ArkmePluginError('source-text-invalid', '发送内容超过长度限制', false)
      }
      if (targetSource.kind !== 'private_chat' && targetSource.kind !== 'group_chat'
        && targetSource.kind !== 'send_to_self' && targetSource.kind !== 'default_category' && targetSource.kind !== 'topic') {
        throw new ArkmePluginError('message-actions-source-invalid', '当前数据源暂不支持转发', false, 409)
      }
      const references = host.forwardReferencesOrderedForCommand(await host.openMessageActionRefs(actionRefs, session.userId, source))
      if (references.length === 0 || references.length > 100) {
        throw new ArkmePluginError('message-actions-selection-invalid', '请选择 1 至 100 条消息', false)
      }
      host.validateForwardReferences(references)
      const recordUid = options.recordUid?.trim() || randomUUID()
      const appendCommentWarning = async (sent: ArkmeSourceSendResult): Promise<ArkmeSourceSendResult> => {
        if (commentText === '') return sent
        try {
          const hex = createHash('sha256').update(`dsh-arkme:forward-comment:${recordUid}`).digest('hex')
          const commentRecordUid = `${hex.slice(0, 8)}-${hex.slice(8, 12)}-8${hex.slice(13, 16)}-a${hex.slice(17, 20)}-${hex.slice(20, 32)}`
          await host.sendSourceText(targetSourceRef, commentText, {
            recordUid: commentRecordUid,
            expectedUserId: session.userId,
            ...(options.signal === undefined ? {} : { signal: options.signal }),
          })
          return sent
        } catch {
          return { ...sent, warningText: '转发已完成，附言发送失败' }
        }
      }
      if (targetSource.kind === 'private_chat' || targetSource.kind === 'group_chat') {
        const sendAtMillis = options.sendAtMillis ?? Date.now()
        const clientRequestId = host.forwardClientRequestId(targetSource.ownerRef, references, sendAtMillis)
        const hasChatRecordSources = references.some(reference => reference.sourceKind === 'chat_relation')
        const sourceRecordUids = hasChatRecordSources
          ? []
          : references.map(reference => reference.recordUid).filter(recordUid => recordUid.trim() !== '')
        const data = await sourceMessageCreation<Record<string, unknown>>(host, targetSource,
          '/api/v1/chats/records/forward',
          {
            chat_session_uid: targetSource.ownerRef,
            ...(options.representation?{representation:await new GroupRepresentationCodec(host.runtime).selection(options.representation,session.userId)}:{}),
            client_request_id: clientRequestId,
            ...(sourceRecordUids.length === 0 ? {} : { source_record_uids: sourceRecordUids }),
            source_items: references.map(reference => host.forwardSourceItemBody(reference,source.groupDelegation?.accessRef)),
            ...(commentText === '' ? {} : { comment_text: commentText }),
            send_at: sendAtMillis,
          },
          session,
          options.signal,
          options.speakAsPersonal === true ? { speakAsPersonal: true } : undefined,
        )
        const sequence = numberValue(data.seq ?? data.sequence)
        if (!targetSource.groupDelegation) host.realtime.scheduleChatSessionProjection(targetSource.ownerRef, sequence)
        const representation = await new GroupRepresentationCodec(host.runtime).snapshot(data.representation,session.userId)
        const auditStatus = data.audit_status === undefined || data.audit_status === null ? undefined : numberValue(data.audit_status)
        return {
          ...(representation === undefined ? {} : { representation }),
          sourceRef: targetSourceRef,
          itemUid: stringValue(data.record_uid).trim() || recordUid,
          status: 1,
          ...(auditStatus === undefined ? {} : { auditStatus }),
          ...(sequence > 0 ? { sequence } : {}),
          localState: 'synced',
        }
      }
      const containsArticle = references.some(reference => reference.displayKind === 1 || reference.templateKind === 8)
      if (containsArticle) {
        let capability: Record<string, unknown>
        try { capability = await host.runtime.authenticatedPost<Record<string, unknown>>('/api/v1/records/forward/capability', {}, session, options.signal, { lane: 'interactive-read', bypassCache: true }) }
        catch (error) {
          if (error instanceof ArkmePluginError && [404,501].includes(error.upstreamStatus ?? error.httpStatus)) throw new ArkmePluginError('article-forward-unavailable', '服务端暂不支持保留完整长文副本，请升级后重试', false, 501)
          throw error
        }
        if (references.length > Math.min(20, numberValue(capability.max_items) || 20)) throw new ArkmePluginError('article-forward-selection-invalid', '一次最多转发 20 条含长文的消息', false, 400)
        if (capability.protocol_version !== 1 || capability.nested_display_kind !== true || capability.article_snapshot !== true) {
          throw new ArkmePluginError('article-forward-unavailable', '服务端暂不支持保留完整长文副本，请升级后重试', false, 501)
        }
      }
      const data = await host.record.createPersonalRecord<Record<string, unknown>>(
        targetSource.kind === 'topic' ? `/api/v1/topics/records/${containsArticle ? 'article-forward' : 'source-forward'}/create` : `/api/v1/records/${containsArticle ? 'article-forward' : 'source-forward'}/create`, {
          record_uid: recordUid,
          ...(targetSource.kind === 'topic' ? { topic_uid: targetSource.ownerRef } : {}),
          send_at: options.sendAtMillis ?? Date.now(),
          sources: references.map(reference => ({ record_uid: reference.recordUid,
            ...(reference.sourceKind==='record' ? {record_owner_user_id:session.userId} : {}),
            ...(reference.sourceKind === 'chat_relation' ? { chat_session_uid: reference.chatSessionUid, relation_uid: reference.relationUid, ...(source.groupDelegation ? {access_ref: source.groupDelegation.accessRef} : {}) } : {}),
          })),
        }, session, options.signal,
      )
      if (data.accepted !== true || data.record_uid !== recordUid) throw new ArkmePluginError('message-forward-outcome-unknown', '转发结果待确认，请用同一请求重试', true, 502)
      try { await host.realtime.invalidateRecordProjection({ contentOnly: true }) } catch { /* Accepted write remains successful if local refresh fails. */ }
      return await appendCommentWarning({ sourceRef: targetSourceRef, itemUid: recordUid, status: numberValue(data.status), localState: 'synced' })
    }

/** Selected prose is already final: no whole-message polish or quote-derived mentions. */
export async function sendSourceExcerpt(host: MessageWritesHost, sourceRef:string, text:string, excerpt:RecordExcerpt, options:{recordUid:string;relationUid?:string;sendAtMillis?:number;expectedUserId:number;signal?:AbortSignal}): Promise<ArkmeSourceSendResult> {
    const session=await host.runtime.requireSession()
    if(session.userId!==options.expectedUserId)throw new ArkmePluginError('selected-text-account-changed','账号已变化',false,409)
    const target=await host.source.openSourceRef(sourceRef,session.userId)
    options.signal?.throwIfAborted()
    const own=text.slice(excerpt.note_start)
    const tags=arkmeHashTagContentPayload(own)
    const payload={payload_kind:1,schema_version:1,text_state:1,text_format:'plain',...(tags??{}),...(tags?.hash_tags?{hash_tags:(tags.hash_tags as {start_index:number}[]).map(t=>({...t,start_index:t.start_index+excerpt.note_start}))}:{}),excerpt}
    if(target.kind==='send_to_self'||target.kind==='default_category') {
      const result=await host.record.createTextForConversation(options.recordUid,text,{expectedUserId:session.userId,excerpt,...(options.signal?{signal:options.signal}:{}),...(options.sendAtMillis===undefined?{}:{sendAtMillis:options.sendAtMillis})})
      if(result.localState==='synced') {
        try { await host.realtime.invalidateRecordProjection({contentOnly:true}) } catch { /* Accepted owner truth survives a local refresh failure. */ }
      }
      return {
        sourceRef,
        itemUid:result.recordUid,
        status:result.status,
        ...(result.sendAtMillis===undefined?{}:{sendAtMillis:result.sendAtMillis}),
        ...(result.recordVersion===undefined?{}:{recordVersion:result.recordVersion}),
        ...(result.contentSuperseded?{contentSuperseded:true as const}:{}),
        localState:result.localState,
      }
    }
    if(target.kind==='topic') {
      const senderSnapshot=await host.profile.recordSenderSnapshot?.(session)
      options.signal?.throwIfAborted()
      return await host.sendPersonalRecordCreate(session, sourceRef, target, {
        recordUid: options.recordUid,
        createPath: '/api/v1/topics/records/create',
        buildBody: sendAt => ({
          topic_uid: target.ownerRef,
          record_uid: options.recordUid,
          template_kind: 1,
          title: '',
          text_content: text,
          content_payload: payload,
          ...(senderSnapshot ? { sender_snapshot: senderSnapshot } : {}),
          send_at: sendAt,
        }),
        ...(options.sendAtMillis === undefined ? {} : { initialSendAtMillis: options.sendAtMillis }),
        canReconcileCreateRejection: false,
        title: '',
        textContent: text,
        tagText: own,
        tagStartOffset: excerpt.note_start,
        textFormat: 'plain',
        templateKind: 1,
        displayKind: 0,
        attachConfirmedReferences: false,
        swallowInvalidateError: true,
        ...(options.signal === undefined ? {} : { signal: options.signal }),
      })
    }
    if(target.kind!=='private_chat'&&target.kind!=='group_chat')throw new ArkmePluginError('selected-text-target-invalid','此目标不支持摘录',false,400)
    return host.sendChatSourceTextRaw(sourceRef,target.ownerRef,text,options.recordUid,options.relationUid??randomUUID(),session,undefined,payload,options.signal,options.sendAtMillis===undefined?{}:{sendAtMillis:options.sendAtMillis})
  }

export async function sendSourceText(host: MessageWritesHost, sourceRef: string, textContent: string, options: {
        recordUid?: string
        excerpt?:RecordExcerpt
      relationUid?: string
        recordDurationMillis?: number
        captureContext?: ArkmeRecordCaptureContext
      botRefs?: readonly string[]
        teamMentions?: readonly ArkmeTeamMentionInput[]
        humanMentions?: readonly ArkmeHumanMentionInput[]
        botMentions?: readonly ArkmeBotMentionInput[]
        expectedUserId?: number
        signal?: AbortSignal
        representation?: TeamRepresentationSelection; speakAsPersonal?: boolean; sendAtMillis?: number; agentAuthored?: boolean
        textFormat?: 'plain' | 'markdown'
      } = {}): Promise<ArkmeSourceSendResult> {
    requireFrozenTeamSendTime(options)
      if (options.textFormat !== undefined && options.textFormat !== 'plain' && options.textFormat !== 'markdown') {
        throw new ArkmePluginError('text-format-invalid', '正文格式无效', false, 400)
      }
      if (options.textFormat === 'markdown' && host.runtime.config.markdownQuickNotesEnabled !== true) {
        throw new ArkmePluginError('markdown-send-disabled', 'Markdown 发送尚未开放，请稍后重试', false, 403)
      }
      const session = await host.runtime.requireSession()
      if (options.expectedUserId !== undefined && options.expectedUserId !== session.userId) {
        throw new ArkmePluginError('file-account-changed', '账号已切换，本次发送已取消', false, 409)
      }
      const source = await host.source.openSourceRef(sourceRef, session.userId)
      if(options.representation!==undefined&&source.kind!=='group_chat')throw new ArkmePluginError('team-identity-target-invalid','团队身份仅用于普通群',false,409)
      if(options.excerpt){
        if (options.textFormat === 'markdown') throw new ArkmePluginError('self-note-invalid', '摘录暂不支持 Markdown 格式', false, 400)
        return host.sendSourceExcerpt(sourceRef,textContent,options.excerpt,{recordUid:options.recordUid??randomUUID(),expectedUserId:session.userId,...(options.relationUid?{relationUid:options.relationUid}:{}),...(options.signal?{signal:options.signal}:{})})
      }
      const textFormat = options.textFormat === 'markdown' ? 'markdown' as const : undefined
      const text = textFormat === 'markdown' ? textContent : textContent.trim()
      if (text.trim() === '' || text.length > host.runtime.config.maxTextLength) {
        throw new ArkmePluginError('source-text-invalid', '发送内容为空或超过长度限制', false)
      }
      const recordUid = options.recordUid?.trim() || randomUUID()
      const hashTagContentPayload = textFormat === 'markdown'
        ? arkmeRichContentPayload({ textFormat: 'markdown' }, text)
        : arkmeHashTagContentPayload(text)
      if (source.kind === 'send_to_self' || source.kind === 'default_category') {
        const sendAtMillis = Date.now()
        const result = await host.record.createTextForConversation(recordUid, text, {
          expectedUserId: session.userId,
          ...(textFormat === undefined ? {} : { textFormat }),
          ...(options.excerpt?{excerpt:options.excerpt}:{}),
          ...(options.recordDurationMillis === undefined ? {} : { recordDurationMillis: options.recordDurationMillis }),
          ...(options.captureContext === undefined ? {} : { captureContext: options.captureContext }),
        })
        if (result.localState !== 'failed') await host.realtime.invalidateRecordProjection({ contentOnly: true })
        const confirmedSendAt = result.sendAtMillis ?? sendAtMillis
        return await host.withConfirmedSendReferences({
          sourceRef,
          itemUid: result.recordUid,
          status: result.status,
          ...(result.sendAtMillis === undefined ? {} : { sendAtMillis: result.sendAtMillis }),
          ...(result.recordVersion === undefined ? {} : { recordVersion: result.recordVersion }),
          ...(result.contentSuperseded ? { contentSuperseded: true as const } : {}),
          localState: result.localState,
          ...(result.error === undefined ? {} : { error: result.error }),
        }, session, {
          sourceKind: 'record',
          sourceOwnerRef: source.ownerRef,
          recordUid: result.recordUid,
          title: '',
          textContent: text,
          ...(textFormat === undefined ? {} : { textFormat }),
          sendAtMillis: confirmedSendAt,
          templateKind: 1,
          displayKind: 0,
        })
      }
      if (source.kind === 'topic') {
        const sendAtMillis = Date.now()
        const senderSnapshot = await host.profile.recordSenderSnapshot?.(session)
        const captureContext = options.captureContext === undefined
          ? undefined
          : arkmeRecordCaptureContextPayload(options.captureContext)
        return await host.sendPersonalRecordCreate(session, sourceRef, source, {
          recordUid,
          createPath: '/api/v1/topics/records/create',
          buildBody: sendAt => ({
            topic_uid: source.ownerRef, record_uid: recordUid, template_kind: 1, title: '', text_content: text,
            ...(senderSnapshot === undefined ? {} : { sender_snapshot: senderSnapshot }),
            ...(Math.max(0, Math.trunc(options.recordDurationMillis ?? 0)) === 0
              ? {}
              : { record_duration_millis: Math.max(0, Math.trunc(options.recordDurationMillis ?? 0)) }),
            ...(captureContext === undefined || Object.keys(captureContext).length === 0
              ? {}
              : { capture_context: captureContext }),
            ...(hashTagContentPayload === undefined ? {} : { content_payload: hashTagContentPayload }),
            send_at: sendAt,
          }),
          initialSendAtMillis: sendAtMillis,
          canReconcileCreateRejection: false,
          title: '',
          textContent: text,
          textFormat: textFormat ?? 'plain',
          templateKind: 1,
          displayKind: 0,
          ...(options.signal === undefined ? {} : { signal: options.signal }),
        })
      }
      const relationUid = options.relationUid?.trim() || randomUUID()
      const agentAuthored = isAgentAuthoredChatSend(options)
      let sent: ArkmeSourceSendResult
      if (source.kind === 'group_chat') {
        if ((options.botRefs?.length ?? 0) > 0
          && ((options.humanMentions?.length ?? 0) > 0 || (options.botMentions?.length ?? 0) > 0 || (options.teamMentions?.length ?? 0)>0)) {
          throw new ArkmePluginError('mention-kind-conflict', 'bot_refs 不能和结构化 mention 同时使用', false)
        }
        const rawBotRefs = options.botRefs ?? []
        if (rawBotRefs.some(ref => ref.trim() === '')) {
          throw new ArkmePluginError('bot-mention-ref-invalid', 'Bot mention 引用为空或重复', false)
        }
        const activeBotRefs = rawBotRefs.filter(ref => ref.trim().toLowerCase() !== RESERVED_ASEN_BOT_UID)
        const activeBotMentions = (options.botMentions ?? []).filter(input => input.botRef.trim().toLowerCase() !== RESERVED_ASEN_BOT_UID)
        if (activeBotRefs.length > 0) {
          sent = await host.groupBotMentionSend(
            sourceRef, source, text, activeBotRefs, recordUid, relationUid, session, options.signal,
            {
              ...options,
              agentAuthored,
              ...(textFormat === undefined ? {} : { textFormat }),
              ...(options.recordDurationMillis === undefined ? {} : { recordDurationMillis: options.recordDurationMillis }),
              ...(options.captureContext === undefined ? {} : { captureContext: options.captureContext }),
            },
          )
        } else if ((options.humanMentions?.length ?? 0) > 0 || activeBotMentions.length > 0 || (options.teamMentions?.length ?? 0)>0) {
          const contentPayload = await host.mentionContentPayload(
            source, textContent, text, options.humanMentions ?? [], activeBotMentions, session, options.signal, textFormat ?? 'plain', options.teamMentions,
          ).catch(error => {
            throw withNotWrittenOutcome(error)
          })
          sent = await host.sendChatSourceTextRaw(
            sourceRef, source.ownerRef, text, recordUid, relationUid, session, undefined, contentPayload,
            options.signal, {
              ...options,
              agentAuthored,
              ...(textFormat === undefined ? {} : { textFormat }),
              ...(options.recordDurationMillis === undefined ? {} : { recordDurationMillis: options.recordDurationMillis }),
              ...(options.captureContext === undefined ? {} : { captureContext: options.captureContext }),
            },
          )
        } else {
          sent = await host.aiPolish.sendGroupSourceTextWithAiPolish(
            sourceRef,
            source.ownerRef,
            text,
            recordUid,
            relationUid,
            session,
            {
              ...options,
              agentAuthored,
              ...(textFormat === undefined ? {} : { textFormat }),
              ...(options.recordDurationMillis === undefined ? {} : { recordDurationMillis: options.recordDurationMillis }),
              ...(options.captureContext === undefined ? {} : { captureContext: options.captureContext }),
              ...(hashTagContentPayload === undefined ? {} : { contentPayload: hashTagContentPayload }),
              ...(options.signal === undefined ? {} : { signal: options.signal }),
            },
          )
        }
      } else if ((options.humanMentions?.length ?? 0) > 0 || (options.teamMentions?.length??0)>0) {
        throw new ArkmePluginError('mention-group-required', '真人 mention 只能发送到群聊', false)
      } else if ((options.botRefs?.length ?? 0) > 0) {
        throw new ArkmePluginError('mention-group-required', 'bot_refs 只能发送到群聊', false)
      } else if ((options.botMentions?.filter(input => input.botRef.trim().toLowerCase() !== RESERVED_ASEN_BOT_UID).length ?? 0) > 0 || (options.teamMentions?.length ?? 0)>0) {
        const activeBotMentions = (options.botMentions ?? []).filter(input => input.botRef.trim().toLowerCase() !== RESERVED_ASEN_BOT_UID)
        const contentPayload = await host.mentionContentPayload(
          source, textContent, text, [], activeBotMentions, session, options.signal, textFormat ?? 'plain',
        ).catch(error => {
          throw withNotWrittenOutcome(error)
        })
        sent = await host.sendChatSourceTextRaw(
          sourceRef, source.ownerRef, text, recordUid, relationUid, session, undefined, contentPayload, options.signal,
          {
            agentAuthored,
            ...(textFormat === undefined ? {} : { textFormat }),
            ...(options.recordDurationMillis === undefined ? {} : { recordDurationMillis: options.recordDurationMillis }),
            ...(options.captureContext === undefined ? {} : { captureContext: options.captureContext }),
          },
        )
      } else {
        sent = await host.sendChatSourceTextRaw(
          sourceRef, source.ownerRef, text, recordUid, relationUid, session, undefined, hashTagContentPayload, options.signal,
          {
            agentAuthored,
            ...(textFormat === undefined ? {} : { textFormat }),
            ...(options.recordDurationMillis === undefined ? {} : { recordDurationMillis: options.recordDurationMillis }),
            ...(options.captureContext === undefined ? {} : { captureContext: options.captureContext }),
          },
        )
      }
      if (agentAuthored && sent.localState === 'synced') void host.arko.agentSourceDisplayName(session)
      return sent
    }

export async function mentionContentPayload(host: MessageWritesHost, source: ArkmeSourceRefPayload, rawText: string, normalizedText: string, humanInputs: readonly ArkmeHumanMentionInput[], botInputs: readonly ArkmeBotMentionInput[], session: ArkmeSessionCredentials, signal?: AbortSignal, textFormat: 'plain' | 'markdown' = 'plain', teamInputs:readonly ArkmeTeamMentionInput[]=[]): Promise<Record<string, unknown>> {
    const mentions = await host.resolveMentions(source, rawText, normalizedText, humanInputs, botInputs, session, signal, textFormat,teamInputs)
    const hashTags = textFormat === 'markdown'
      ? arkmeMarkdownHashTagRanges(normalizedText).map(tag => ({ tag: tag.tag, start_index: tag.startIndex, length: tag.length }))
      : arkmeHashTagPayload(normalizedText)
    const hasMentions = mentions.humans.length > 0 || mentions.bots.length > 0 || (mentions.teams?.length ?? 0) > 0
    return {
      payload_kind: 1,
      schema_version: 1,
      text_state: 1,
      ...(textFormat === 'markdown' ? { text_format: 'markdown' } : {}),
      ...(hashTags.length === 0 ? {} : { hash_tags: hashTags }),
      ...(hasMentions ? { mention_metadata: encodeMentionMetadata(normalizedText, mentions) } : {}),
    }
  }

export async function resolveMentions(host: MessageWritesHost, source: ArkmeSourceRefPayload, rawText: string, normalizedText: string, humanInputs: readonly ArkmeHumanMentionInput[], botInputs: readonly ArkmeBotMentionInput[], session: ArkmeSessionCredentials, signal?: AbortSignal, textFormat: 'plain' | 'markdown' = 'plain', teamInputs:readonly ArkmeTeamMentionInput[]=[]): Promise<ResolvedMentions> {
    if (humanInputs.length > 50) throw new ArkmePluginError('human-mention-invalid', '单条消息 mention 数量过多', false)
    if (botInputs.length > 50) throw new ArkmePluginError('bot-mention-invalid', '单条消息 Bot mention 数量过多', false)
    const [mentions, botMentions,teamMentions] = await Promise.all([
      humanMentionMetadata(host, source, rawText, normalizedText, humanInputs, session, signal, textFormat),
      botMentionMetadata(host, source, rawText, normalizedText, botInputs, session, signal, textFormat),
      teamMentionMetadata(host, source,rawText,normalizedText,teamInputs,session,signal,textFormat),
    ])
    const orderedRanges = [
      ...teamMentions.map(m=>({startIndex:m.start_index,length:m.length})),
      ...mentions.map(mention => ({ startIndex: mention.start_index, length: mention.length })),
      ...botMentions.map(mention => ({ startIndex: mention.start_index, length: mention.length })),
    ].sort((left, right) => left.startIndex - right.startIndex)
    if (textFormat === 'markdown') {
      const textRanges = arkmeMarkdownTextRanges(normalizedText)
      if (orderedRanges.some(range => !textRanges.some(text => range.startIndex >= text.start && range.startIndex + range.length <= text.end))) {
        throw new ArkmePluginError('mention-markdown-range-invalid', '代码或链接地址不能触发提醒', false)
      }
    }
    for (let index = 1; index < orderedRanges.length; index += 1) {
      const previous = orderedRanges[index - 1]!
      const current = orderedRanges[index]!
      if (previous.startIndex + previous.length > current.startIndex) {
        throw new ArkmePluginError('mention-overlap', 'Mention 文本区间重叠', false)
      }
    }
    return { humans: mentions, bots: botMentions,...(teamMentions.length?{teams:teamMentions}:{}) }
  }

export async function teamMentionMetadata(host: MessageWritesHost, source:ArkmeSourceRefPayload, rawText:string, text:string, inputs:readonly ArkmeTeamMentionInput[], session:ArkmeSessionCredentials, signal?:AbortSignal, textFormat:'plain'|'markdown'='plain') {
    if(!inputs.length)return []
    if(source.kind!=='group_chat'||inputs.length>50)throw new ArkmePluginError('team-mention-invalid','团队 @ 只能在群聊中使用，单条最多 50 个',false,400)
    const codec=new GroupTeamMentionCodec(host.runtime)
    const resolved=await Promise.all(inputs.map(async input=>({input,target:await codec.open(source,input.teamMentionRef)})))
    const current=new Map<string,Record<string,unknown>>()
    const wanted=new Set(resolved.map(r=>r.target.teamId)),seen=new Set<string>()
    let after=''
    while(wanted.size) {
      const page=await sourceChatPost<Record<string,unknown>>(host, source,'/api/v1/chats/team-group/participants',{chat_session_uid:source.ownerRef,after_team_id:after,limit:100},session,signal,{bypassCache:true,lane:'interactive-read'})
      for(const raw of listValue(page.items)) {const row=objectValue(raw),id=stringValue(row.team_id);if(wanted.has(id)){current.set(id,row);wanted.delete(id)}}
      if(page.has_more!==true)break
      const next=stringValue(page.next_team_id)
      if(!next||seen.has(next))throw new ArkmePluginError('team-mention-pagination-invalid','群团队列表暂不可用，请重试',true,502)
      seen.add(next);after=next
    }
    const leading=textFormat==='markdown'?0:rawText.length-rawText.trimStart().length
    return resolved.map(({input,target})=>{
      const row=current.get(target.teamId),start=input.startIndex-leading,length=input.length
      const span=text.slice(start,start+length),visible=textFormat==='markdown'?arkmeMarkdownPlainText(span):span
      if(!row||row.membership_uid!==target.membershipUid||row.revision!==target.revision||!Number.isSafeInteger(start)||!Number.isSafeInteger(length)||start<0||length<2||start+length>text.length||visible!==`@${target.name}`)throw new ArkmePluginError('team-mention-stale','被 @ 团队或文本已变化，请重新选择；内容已保留',false,409)
      return {team_id:target.teamId,display_name_snapshot:target.name,start_index:start,length}
    }).sort((a,b)=>a.start_index-b.start_index)
  }

export async function humanMentionMetadata(host: MessageWritesHost, source: ArkmeSourceRefPayload, rawText: string, normalizedText: string, inputs: readonly ArkmeHumanMentionInput[], session: ArkmeSessionCredentials, signal?: AbortSignal, textFormat: 'plain' | 'markdown' = 'plain'): Promise<Array<{ user_id: number; display_name_snapshot: string; start_index: number; length: number }>> {
    const leadingTrim = textFormat === 'markdown' ? 0 : rawText.length - rawText.trimStart().length
    const requiresMemberDirectory = inputs.some(input => input.all !== true)
    const rawMembers = requiresMemberDirectory
      ? await host.rawChatMembers(source, true, session, signal)
      : []
    const membersByUserId = new Map(rawMembers.map(item => [Math.trunc(numberValue(item.user_id)), item]))
    const sortedInputs = [...inputs].sort((left, right) => left.startIndex - right.startIndex)
    const openedRefs = new Map<string, ArkmeChatHumanMentionRefPayload>()
    const missingTargetIds = new Set<number>()
    for (const input of sortedInputs) {
      if (input.all === true) continue
      const mentionRef = input.mentionRef?.trim() ?? ''
      const memberRef = stringValue((input as unknown as Record<string, unknown>).memberRef).trim()
      if (mentionRef === '' || memberRef !== '') continue
      const reference = await host.openChatHumanMentionRef(mentionRef, session.userId, source.ownerRef)
      openedRefs.set(mentionRef, reference)
      if (reference.targetUserId !== session.userId && !membersByUserId.has(reference.targetUserId)) {
        missingTargetIds.add(reference.targetUserId)
      }
    }
    if (missingTargetIds.size > 0 && source.kind === 'group_chat') {
      const idsToCheck = [...missingTargetIds]
      for (let offset = 0; offset < idsToCheck.length; offset += 50) {
        const batch = idsToCheck.slice(offset, offset + 50)
        const data = await host.memberRead(session, source, '/api/v1/chats/members/by-user-ids', {
          chat_session_uid: source.ownerRef,
          user_ids: batch,
          active_only: true,
          include_stats: false,
        }, signal)
        for (const item of listValue(data.items).map(objectValue)) {
          const userId = Math.trunc(numberValue(item.user_id))
          if (userId > 0 && batch.includes(userId) && (numberValue(item.status) === 1 || stringValue(item.status) === 'active')) {
            membersByUserId.set(userId, item)
          }
        }
      }
    }
    const mentions: Array<{ user_id: number; display_name_snapshot: string; start_index: number; length: number }> = []
    for (const input of sortedInputs) {
      const rawInput = input as unknown as Record<string, unknown>
      const mentionRef = input.mentionRef?.trim() ?? ''
      const memberRef = stringValue(rawInput.memberRef).trim()
      const startIndex = Math.trunc(input.startIndex) - leadingTrim
      const length = Math.trunc(input.length)
      if (startIndex < 0 || length < 2
        || startIndex + length > normalizedText.length) {
        throw new ArkmePluginError('human-mention-invalid', '真人 mention 引用或文本区间无效', false)
      }
      const sourceSpan = normalizedText.slice(startIndex, startIndex + length)
      const visible = textFormat === 'markdown' ? arkmeMarkdownPlainText(sourceSpan) : sourceSpan
      const displayName = visible.startsWith('@') ? visible.slice(1) : ''
      let userId: number
      if (input.all === true) {
        if (mentionRef !== '' || memberRef !== '') {
          throw new ArkmePluginError('human-mention-invalid', '@所有人不能携带成员引用', false)
        }
        if (displayName !== '所有人') {
          throw new ArkmePluginError('human-mention-text-mismatch', '真人 mention 文本已变化，请重新选择成员', false, 409)
        }
        userId = 0
      } else {
        if (mentionRef === '' || memberRef !== '') {
          throw new ArkmePluginError('human-mention-invalid', '真人 mention 必须且只能携带 mention 引用', false)
        }
        const reference = openedRefs.get(mentionRef) ?? await host.openChatHumanMentionRef(mentionRef, session.userId, source.ownerRef)
        const targetUserId = reference.targetUserId
        if (targetUserId === session.userId) {
          throw new ArkmePluginError('human-mention-self-invalid', '不能 @ 自己', false)
        }
        const rawMember = membersByUserId.get(targetUserId)
        if (rawMember === undefined) throw new ArkmePluginError('chat-member-ref-stale', '被 @ 成员已不在当前群聊', false, 409)
        if (displayName === '' || displayName !== reference.displayNameSnapshot) {
          throw new ArkmePluginError('human-mention-text-mismatch', '真人 mention 文本已变化，请重新选择成员', false, 409)
        }
        userId = targetUserId
      }
      const previous = mentions.at(-1)
      if (previous !== undefined && previous.start_index + previous.length > startIndex) {
        throw new ArkmePluginError('human-mention-overlap', '真人 mention 文本区间重叠', false)
      }
      mentions.push({
        user_id: userId,
        display_name_snapshot: displayName,
        start_index: startIndex,
        length,
      })
    }
    return mentions
  }

export async function botMentionMetadata(host: MessageWritesHost, source: ArkmeSourceRefPayload, rawText: string, normalizedText: string, inputs: readonly ArkmeBotMentionInput[], session: ArkmeSessionCredentials, signal?: AbortSignal, textFormat: 'plain' | 'markdown' = 'plain'): Promise<Array<{ bot_uid: string; display_name_snapshot: string; start_index: number; length: number }>> {
    // Gracefully strip retired @阿森 mentions (e.g. from pre-upgrade local drafts) so plain text still sends cleanly.
    const activeInputs = inputs.filter(input => input.botRef.trim().toLowerCase() !== RESERVED_ASEN_BOT_UID)
    if (activeInputs.length === 0) return []
    if (source.kind !== 'group_chat' && source.kind !== 'private_chat') {
      throw new ArkmePluginError('mention-chat-required', 'Bot mention 只能发送到聊天', false)
    }
    const leadingTrim = textFormat === 'markdown' ? 0 : rawText.length - rawText.trimStart().length
    const uniqueRefs = [...new Set(activeInputs.map(input => input.botRef.trim()))]
    if (uniqueRefs.some(ref => ref === '')) throw new ArkmePluginError('bot-mention-ref-invalid', 'Bot mention 引用为空', false)
    const references = await Promise.all(uniqueRefs.map(async ref => ({
      ref,
      value: await host.bot.openBotRef(ref, session.userId),
    })))
    const allowedByBotId = new Map<string, { bot_uid: string; display_name_snapshot: string }>()
    if (source.kind === 'group_chat') {
      if (references.length > 0) {
        const groupBots = await host.bot.listMentionableGroupBots(source, session, signal)
        const requested = new Set(references.map(item => item.value.botId))
        for (const { botId, name } of groupBots) {
          if (!requested.has(botId)) continue
          allowedByBotId.set(botId, { bot_uid: botId, display_name_snapshot: name })
        }
      }
    } else {
      if (references.length > 0) {
        const bots = (await host.bot.listBots(signal === undefined ? {} : { signal })).items
        const botNameByRef = new Map(bots
          .filter(bot => bot.provider === 'openclaw')
          .map(bot => [bot.botRef, bot.name]))
        for (const reference of references) {
          if (reference.value.provider !== 'openclaw') {
            throw new ArkmePluginError('bot-provider-mismatch', '只有 OpenClaw Bot 可以被 mention', false, 400)
          }
          const name = botNameByRef.get(reference.ref)
          if (name === undefined || name.trim() === '') {
            throw new ArkmePluginError('bot-mention-not-available', '所选 Bot 当前不可 mention', false, 409)
          }
          allowedByBotId.set(reference.value.botId, { bot_uid: reference.value.botId, display_name_snapshot: name.trim() })
        }
      }
    }
    const refToBotId = new Map(references.map(item => [item.ref, item.value.botId]))
    return [...activeInputs].sort((left, right) => left.startIndex - right.startIndex).map(input => {
      const botRef = input.botRef.trim()
      const botId = refToBotId.get(botRef)
      const bot = botId === undefined ? undefined : allowedByBotId.get(botId)
      if (bot === undefined) throw new ArkmePluginError('bot-mention-not-available', '所选 Bot 当前不可 mention', false, 409)
      const startIndex = Math.trunc(input.startIndex) - leadingTrim
      const length = Math.trunc(input.length)
      if (startIndex < 0 || length < 2 || startIndex + length > normalizedText.length) {
        throw new ArkmePluginError('bot-mention-invalid', 'Bot mention 引用或文本区间无效', false)
      }
      const sourceSpan = normalizedText.slice(startIndex, startIndex + length)
      const visible = textFormat === 'markdown' ? arkmeMarkdownPlainText(sourceSpan) : sourceSpan
      if (visible !== `@${bot.display_name_snapshot}`) {
        throw new ArkmePluginError('bot-mention-text-mismatch', 'Bot mention 文本已变化，请重新选择 Bot', false, 409)
      }
      return { ...bot, start_index: startIndex, length }
    })
  }

export async function groupBotMentionSend(host: MessageWritesHost, sourceRef: string, source: ArkmeSourceRefPayload, text: string, botRefs: readonly string[], recordUid: string, relationUid: string, session: ArkmeSessionCredentials, signal?: AbortSignal, options: { representation?: TeamRepresentationSelection; speakAsPersonal?: boolean; sendAtMillis?: number; agentAuthored?: boolean; recordDurationMillis?: number; captureContext?: ArkmeRecordCaptureContext; textFormat?: 'plain' | 'markdown' } = {}): Promise<ArkmeSourceSendResult> {
      const normalizedRefs = botRefs.map(ref => ref.trim())
      if (normalizedRefs.includes('')) {
        throw new ArkmePluginError('bot-mention-ref-invalid', 'Bot mention 引用为空或重复', false)
      }
      const activeRefs = normalizedRefs.filter(ref => ref.toLowerCase() !== RESERVED_ASEN_BOT_UID)
      const uniqueRefs = new Set(activeRefs)
      if (uniqueRefs.size !== activeRefs.length) {
        throw new ArkmePluginError('bot-mention-ref-invalid', 'Bot mention 引用为空或重复', false)
      }
      const regularRefs = [...uniqueRefs]
      const references = await Promise.all(regularRefs.map(async ref => ({
        ref,
        value: await host.bot.openBotRef(ref, session.userId),
      })))
      const requestedById = new Map(references.map(item => [item.value.botId, item.ref]))
      if (requestedById.size !== references.length) {
        throw new ArkmePluginError('bot-mention-ref-invalid', 'Bot mention 引用重复', false)
      }
      const mentions: Array<{ bot_uid: string; display_name_snapshot: string; start_index: number; length: number }> = []
      const isMarkdown = options.textFormat === 'markdown'
      const formatBotMention = (name: string) => isMarkdown ? arkmeEscapeMarkdownText(`@${name}`) : `@${name}`
      let visibleText = ''
      const appendBotMention = (botUid: string, name: string) => {
        const display = formatBotMention(name)
        if (isMarkdown) {
          if (visibleText !== '') visibleText += ' '
          const startIndex = visibleText.length
          visibleText += display
          mentions.push({
            bot_uid: botUid,
            display_name_snapshot: name,
            start_index: startIndex,
            length: display.length,
          })
          return
        }
        const startIndex = visibleText.length
        visibleText += `${display} `
        mentions.push({
          bot_uid: botUid,
          display_name_snapshot: name,
          start_index: startIndex,
          length: display.length,
        })
      }
      if (requestedById.size > 0) {
        const groupBots = await host.bot.listMentionableGroupBots(source, session, signal).catch(error => {
          throw withNotWrittenOutcome(error)
        })
        for (const { botId, name } of groupBots) {
          if (!requestedById.has(botId)) continue
          appendBotMention(botId, name)
          requestedById.delete(botId)
        }
      }
      if (requestedById.size > 0) {
        throw new ArkmePluginError('bot-mention-not-installed', '所选 Bot 未安装到该群聊', false, 409)
      }
      visibleText += isMarkdown && visibleText !== '' ? `\n\n${text}` : text
      if (visibleText.length > host.runtime.config.maxTextLength) {
        throw new ArkmePluginError('source-text-invalid', '发送内容超过长度限制', false)
      }
      const hashTags = options.textFormat === 'markdown'
        ? arkmeMarkdownHashTagRanges(visibleText).map(tag => ({ tag: tag.tag, start_index: tag.startIndex, length: tag.length }))
        : arkmeHashTagPayload(visibleText)
      const contentPayload = mentions.length === 0 && hashTags.length === 0 && options.textFormat !== 'markdown'
        ? undefined
        : {
          payload_kind: 1,
          schema_version: 1,
          text_state: 1,
          ...(options.textFormat === 'markdown' ? { text_format: 'markdown' } : {}),
          ...(hashTags.length === 0 ? {} : { hash_tags: hashTags }),
          ...(mentions.length === 0 ? {} : {
            mention_metadata: {
              ...encodeMentionMetadata(visibleText, { humans: [], bots: mentions }),
              bot_mentions: mentions,
            },
          }),
        }
      return await host.sendChatSourceTextRaw(
        sourceRef, source.ownerRef, visibleText, recordUid, relationUid, session, undefined, contentPayload, signal, options,
      )
    }

export async function sendChatSourceTextRaw(host: MessageWritesHost, sourceRef: string, chatSessionUid: string, text: string, recordUid: string, relationUid: string, session: ArkmeSessionCredentials, initialAiPolish?: Record<string, unknown>, contentPayload?: Record<string, unknown>, signal?: AbortSignal, options: { representation?: TeamRepresentationSelection; speakAsPersonal?: boolean; sendAtMillis?: number; agentAuthored?: boolean; recordDurationMillis?: number; captureContext?: ArkmeRecordCaptureContext; textFormat?: 'plain' | 'markdown' } = {}): Promise<ArkmeSourceSendResult> {
      const source=await host.source.openSourceRef(sourceRef,session.userId)
      if(source.ownerRef!==chatSessionUid)throw new ArkmePluginError('source-ref-invalid','发送来源与目的群不一致',false,409)
      const sendAtMillis = options.sendAtMillis ?? Date.now()
      const result = await host.postChatTextRecord(
        chatSessionUid,
        text,
        recordUid,
        relationUid,
        sendAtMillis,
        session,
        signal,
        {
          ...options,
          source,
          ...(initialAiPolish === undefined ? {} : { initialAiPolish }),
          ...(contentPayload === undefined ? {} : { contentPayload }),
        },
      )
      const sequence = numberValue(result.seq)
      const auditStatus = result.audit_status === undefined || result.audit_status === null ? undefined : numberValue(result.audit_status)
      if (!source.groupDelegation) host.realtime.scheduleChatSessionProjection(chatSessionUid, sequence)
      return await host.withConfirmedSendReferences({
        sourceRef,
        itemUid: stringValue(result.record_uid).trim() || recordUid,
        status: 1,
        ...(auditStatus === undefined ? {} : { auditStatus }),
        sequence,
        localState: 'synced',
      }, session, {
        sourceKind: 'chat_relation',
        sourceOwnerRef: chatSessionUid,
        representation: result.representation,
        recordUid,
        relationUid: stringValue(result.rel_uid ?? result.relUid).trim() || relationUid,
        title: '',
        textContent: text,
        ...(options.textFormat === undefined ? {} : { textFormat: options.textFormat }),
        sendAtMillis,
        templateKind: 1,
        displayKind: 0,
      })
    }

export async function stableChatSenderAvatarHint(host: MessageWritesHost, session: ArkmeSessionCredentials): Promise<string | undefined> {
    if (typeof host.profile.cachedStableAvatarRef !== 'function') return undefined
    return await host.profile.cachedStableAvatarRef(session.userId).catch(() => undefined)
  }

export async function postChatTextRecord(host: MessageWritesHost, chatSessionUid: string, text: string, recordUid: string, relationUid: string, sendAtMillis: number, session: ArkmeSessionCredentials, signal?: AbortSignal, options: {
      representation?: TeamRepresentationSelection; speakAsPersonal?: boolean; sendAtMillis?: number; agentAuthored?: boolean
      recordDurationMillis?: number
      captureContext?: ArkmeRecordCaptureContext
      initialAiPolish?: Record<string, unknown>
      contentPayload?: Record<string, unknown>
      source?: ArkmeSourceRefPayload
    } = {}): Promise<Record<string, unknown>> {
    const source=options.source??{}
    const senderAvatarUrl = await stableChatSenderAvatarHint(host, session)
    const selectedRepresentation = options.representation === undefined
      ? undefined
      : await new GroupRepresentationCodec(host.runtime).selection(options.representation, session.userId).catch(error => {
        throw withNotWrittenOutcome(error)
      })
    return await sourceMessageCreation<Record<string, unknown>>(host, source,
      '/api/v1/chats/records/send',
      {
        chat_session_uid: chatSessionUid,
        ...(selectedRepresentation === undefined ? {} : { representation: selectedRepresentation }),
        record_uid: recordUid,
        rel_uid: relationUid,
        template_kind: 1,
        ...(senderAvatarUrl === undefined ? {} : { sender_avatar_url: senderAvatarUrl }),
        text_content: text,
        ...(Math.max(0, Math.trunc(options.recordDurationMillis ?? 0)) === 0 ? {} : { record_duration_millis: Math.max(0, Math.trunc(options.recordDurationMillis ?? 0)) }),
        ...(options.captureContext === undefined ? {} : { capture_context: arkmeRecordCaptureContextPayload(options.captureContext) }),
        ...(options.agentAuthored === true ? { creation_source: 1 } : {}),
        ...(options.initialAiPolish === undefined ? {} : { initial_ai_polish: options.initialAiPolish }),
        ...(options.contentPayload === undefined ? {} : { content_payload: options.contentPayload }),
        send_at: sendAtMillis,
      },
      session,
      signal,
      { trackWriteOutcome: true, ...(options.speakAsPersonal === true ? { speakAsPersonal: true } : {}) },
    )
  }

export async function sendSourceRich(host: MessageWritesHost, sourceRef: string, input: ArkmeRichSendInput, options: { recordUid?: string; relationUid?: string; expectedUserId?: number; signal?: AbortSignal; sendAtMillis?: number; pendingAttachments?: PendingAttachment[]; attachmentOrder?: string[]; backgroundAmplitudes?: number[]; allowPlainText?: true; refreshStalePersonalSendAt?: boolean } = {}): Promise<ArkmeSourceSendResult> {
    requireFrozenTeamSendTime(input)
      if (host.runtime.config.richMediaSendEnabled === false && (
        !options.allowPlainText || input.textFormat === 'markdown' || input.displayKind === 1 || input.title?.trim()
        || input.assets?.length || options.pendingAttachments?.length || input.backgroundSound !== undefined || input.botMentions?.length
      )) {
        throw new ArkmePluginError('rich-content-disabled', '富内容发送已被插件配置关闭', false, 403)
      }
      if (input.textFormat === 'markdown' && (input.displayKind === 1 ? host.runtime.config.markdownLongArticlesEnabled : host.runtime.config.markdownQuickNotesEnabled) !== true) throw new ArkmePluginError('markdown-send-disabled', 'Markdown 发送尚未开放，请稍后重试', false, 403)
      const session = await host.runtime.requireSession()
      if (options.expectedUserId !== undefined && options.expectedUserId !== session.userId) throw new ArkmePluginError('file-account-changed', '账号已切换', false, 403)
      options.signal?.throwIfAborted()
      const source = await host.source.openSourceRef(sourceRef, session.userId)
      if(input.representation!==undefined&&source.kind!=='group_chat')throw new ArkmePluginError('team-identity-target-invalid','团队身份仅用于普通群',false,409)
      const title = input.title?.trim() ?? ''
      const textContent = input.textFormat === 'markdown' ? (input.textContent ?? '') : (input.textContent?.trim() ?? '')
      const assets = input.assets ?? []
      const pending = options.pendingAttachments ?? []
      const mediaCount = assets.length + pending.length
      if (pending.length && (input.displayKind === 1 || pending.some(file => !/^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/.test(file.attachmentUid) || file.generation !== 1
        || !Number.isSafeInteger(file.size) || file.size <= 0 || !file.fileName || /[\/\\\x00\r\n]/.test(file.fileName) || ![1, 2, 3, 4].includes(file.fileKind)
        || (file.fileKind === 2) !== (file.backgroundSound === true)))) throw new ArkmePluginError('attachment-metadata-invalid', '附件占位参数无效', false, 400)
      const backgroundSound = arkmeRichBackgroundSound(input.backgroundSound)
      const displayKind = input.displayKind === 1 ? 1 : 0
      const longArticle = displayKind === 1
      const maxContentLength = longArticle ? 40000 : host.runtime.config.maxTextLength
      const thinkingDurationMillis = Math.max(0, Math.trunc(input.thinkingDurationMillis ?? 0))
      const recordDurationMillis = Math.max(0, Math.trunc(input.recordDurationMillis ?? (longArticle ? thinkingDurationMillis : 0)))
      const captureContext = input.captureContext === undefined ? undefined : arkmeRecordCaptureContextPayload(input.captureContext)
      if (title.length > (longArticle ? 100 : 500) || textContent.length > maxContentLength
        || (!longArticle && mediaCount + (backgroundSound?.assets.length ?? 0) > 20)
        || (textContent === '' && title === '' && mediaCount === 0)) {
        throw new ArkmePluginError('rich-content-invalid', '富内容为空、过长或附件数量超限', false)
      }
      if (longArticle && (title === '' || textContent === '')) {
        throw new ArkmePluginError('long-article-invalid', '长文标题和正文不能为空', false)
      }
      if (longArticle && assets.length > 0) {
        const referenced = new Set(longArticleImageDestinations(textContent).filter(node => node.url.startsWith('arkme-asset:')).map(node => node.url.slice('arkme-asset:'.length)))
        const limit = Math.min(host.runtime.config.maxUploadBytes ?? 50 * 1024 * 1024, 50 * 1024 * 1024)
        if (input.textFormat !== 'markdown' || backgroundSound !== undefined || assets.some(asset => asset.fileKind !== 1 || asset.size <= 0 || asset.size > limit || !referenced.has(asset.fileAssetUid))
          || [...referenced].some(uid => !assets.some(asset => asset.fileAssetUid === uid))) {
          throw new ArkmePluginError('long-article-images-invalid', '正文图片引用或大小无效', false)
        }
      }
      for (const asset of assets) {
        if (!/^[A-Za-z0-9._:-]{8,256}$/.test(asset.fileAssetUid) || asset.size < 0
          || ![1, 2, 3, 4].includes(asset.fileKind)) {
          throw new ArkmePluginError('rich-asset-invalid', '附件资产参数无效', false)
        }
      }
      const recordUid = options.recordUid?.trim() || randomUUID()
      const relationUid = options.relationUid?.trim() || randomUUID()
      const templateKind = mediaCount === 0 ? 1 : 2
      let mentionPayload: Record<string, unknown> | undefined
      if ((input.humanMentions?.length ?? 0) > 0 || (input.botMentions?.length ?? 0) > 0 || (input.teamMentions?.length??0)>0) {
        if (((input.humanMentions?.length ?? 0) > 0 || (input.teamMentions?.length??0)>0) && source.kind !== 'group_chat') {
          throw new ArkmePluginError('mention-group-required', '真人 mention 只能发送到群聊', false)
        }
        if ((input.botMentions?.length ?? 0) > 0 && source.kind !== 'group_chat' && source.kind !== 'private_chat' && !['send_to_self', 'default_category', 'topic'].includes(source.kind)) {
          throw new ArkmePluginError('mention-chat-required', 'Bot mention 只能发送到聊天', false)
        }
        if (longArticle) throw new ArkmePluginError('mention-rich-invalid', '长文暂不支持 mention', false)
        try {
          mentionPayload = await host.mentionContentPayload(
            source, input.textContent ?? '', textContent, input.humanMentions ?? [], input.botMentions ?? [], session,
            options.signal, input.textFormat,input.teamMentions,
          )
        } catch (error) {
          throw withNotWrittenOutcome(error)
        }
      }
      let contentPayload = arkmeRichContentPayload(
        { ...input, assets, ...(backgroundSound === undefined ? {} : { backgroundSound }) },
        textContent,
        mentionPayload,
      )
      if (pending.length) {
        const order = new Map((options.attachmentOrder ?? assets.map(asset => asset.fileAssetUid)).map((key, index) => [key, index]))
        const refs = [
          ...listValue(contentPayload?.media_refs).map(objectValue).map(ref => ({ ...ref, sort_order: order.get(stringValue(ref.file_asset_uid)) ?? numberValue(ref.sort_order) })),
          ...pending.map(file => ({ file_asset_uid: '', file_name: file.fileName, content_file_role: file.backgroundSound ? 4 : 1,
            ...(file.backgroundSound ? { binding_type: 4 } : {}), render_role: 1, sort_order: file.sortOrder,
            ...(file.durationSec && Number.isFinite(file.durationSec) && file.durationSec > 0 ? { duration_sec: Math.round(file.durationSec) } : {}),
            upload: { attachment_uid: file.attachmentUid, generation: file.generation, state: 'pending', kind: file.fileKind, size: file.size,
              ...(file.fileKind === 1 && file.imageDimensions && file.imageDimensions.width <= 65535 && file.imageDimensions.height <= 65535
                ? { width: file.imageDimensions.width, height: file.imageDimensions.height, ...(file.inlinePhotoPreview ? { inline_preview: file.inlinePhotoPreview } : {}) }
                : {}) } })),
        ].sort((a, b) => a.sort_order - b.sort_order).map((ref, index) => ({ ...ref, sort_order: index }))
        contentPayload = { schema_version: 1, text_state: textContent === '' ? 3 : 1, ...contentPayload, payload_kind: 2, media_refs: refs,
          ...(options.backgroundAmplitudes?.length ? { background_sound_amplitudes: options.backgroundAmplitudes } : {}),
        }
      }
      const queuedSendAtMillis = options.sendAtMillis ?? input.sendAtMillis
      let sendAtMillis = queuedSendAtMillis ?? Date.now()
      const isPersonalRecordSource = source.kind === 'send_to_self' || source.kind === 'default_category' || source.kind === 'topic'
      const senderSnapshot = isPersonalRecordSource
        ? await host.profile.recordSenderSnapshot?.(session) : undefined
      const buildCommonBody = (sendAt: number) => ({
        record_uid: recordUid,
        template_kind: templateKind,
        display_kind: displayKind,
        title,
        text_content: textContent,
        ...(senderSnapshot === undefined ? {} : { sender_snapshot: senderSnapshot }),
        ...(recordDurationMillis === 0 ? {} : { record_duration_millis: recordDurationMillis }),
        ...(captureContext === undefined || Object.keys(captureContext).length === 0 ? {} : { capture_context: captureContext }),
        ...(contentPayload === undefined ? {} : { content_payload: contentPayload }),
        send_at: sendAt,
      })
      if (isPersonalRecordSource) {
        const createPath = source.kind === 'topic' ? '/api/v1/topics/records/create' : '/api/v1/records/create'
        const personalBody = (sendAt: number | undefined) => source.kind === 'topic'
          ? { topic_uid: source.ownerRef, ...buildCommonBody(sendAt ?? sendAtMillis) }
          : buildCommonBody(sendAt ?? sendAtMillis)
        return await host.sendPersonalRecordCreate(session, sourceRef, source, {
          recordUid,
          createPath,
          buildBody: personalBody,
          initialSendAtMillis: sendAtMillis,
          ...(queuedSendAtMillis === undefined ? {} : { queuedSendAtMillis }),
          ...(options.refreshStalePersonalSendAt === true ? { refreshStalePersonalSendAt: true, canReconcileCreateRejection: true } : { canReconcileCreateRejection: false }),
          trackWriteOutcome: true,
          title,
          textContent,
          textFormat: input.textFormat ?? 'plain',
          templateKind,
          displayKind,
          assets,
          ...(options.signal === undefined ? {} : { signal: options.signal }),
        })
      }
      const commonBody = buildCommonBody(sendAtMillis)
      const chatSenderAvatarUrl = await stableChatSenderAvatarHint(host, session)
      const selectedRichRep = input.representation === undefined
        ? undefined
        : await new GroupRepresentationCodec(host.runtime).selection(input.representation, session.userId).catch(error => {
          throw withNotWrittenOutcome(error)
        })
      const result = await sourceMessageCreation<Record<string, unknown>>(host, source,
        '/api/v1/chats/records/send',
        { chat_session_uid: source.ownerRef, rel_uid: relationUid, ...commonBody, ...(chatSenderAvatarUrl === undefined ? {} : { sender_avatar_url: chatSenderAvatarUrl }), ...(selectedRichRep === undefined ? {} : { representation: selectedRichRep }) },
        session,
        options.signal,
        { trackWriteOutcome: true, ...(input.speakAsPersonal === true ? { speakAsPersonal: true } : {}) },
      )
      const sequence = numberValue(result.seq)
      const auditStatus = result.audit_status === undefined || result.audit_status === null ? undefined : numberValue(result.audit_status)
      if (!source.groupDelegation) host.realtime.scheduleChatSessionProjection(source.ownerRef, sequence)
      return await host.withConfirmedSendReferences({
        sourceRef,
        itemUid: stringValue(result.record_uid).trim() || recordUid,
        status: 1,
        ...(auditStatus === undefined ? {} : { auditStatus }),
        sequence,
        localState: 'synced',
      }, session, {
        sourceKind: 'chat_relation',
        sourceOwnerRef: source.ownerRef,
        representation: result.representation,
        recordUid,
        relationUid: stringValue(result.rel_uid ?? result.relUid).trim() || relationUid,
        title,
        textContent,
        textFormat: input.textFormat ?? 'plain',
        sendAtMillis,
        templateKind,
        displayKind,
        assets,
      })
    }

export async function favoriteStickerDocument(host: MessageWritesHost, session: ArkmeSessionCredentials, signal?: AbortSignal): Promise<{ root: Record<string, unknown>; items: Record<string, unknown>[] }> {
    const root = await host.runtime.authenticatedChatPost<Record<string, unknown>>(
      '/api/v1/chats/favorite-stickers/get', {}, session, signal,
    )
    return { root, items: listValue(root.items).map(objectValue) }
  }

export function favoriteStickerView(host: MessageWritesHost, raw: Record<string, unknown>, viewerUserId: number): ArkmeFavoriteSticker | undefined {
    const fileAssetUid = stringValue(raw.file_asset_uid).trim()
    if (fileAssetUid === '') return undefined
    const mimeType = stringValue(raw.mime_type).trim() || 'image/*'
    const fileName = stringValue(raw.file_name).trim() || '收藏表情'
    const mediaRef = host.media.favoriteStickerMediaRef(raw, viewerUserId)
    const serverAvailable = raw.is_available !== false
    const stickerPackId = stringValue(raw.sticker_pack_id).trim()
    const stickerPackVersion = stringValue(raw.sticker_pack_version).trim()
    const stickerId = stringValue(raw.sticker_id).trim()
    const stickerCaption = stringValue(raw.sticker_caption).trim()
    return {
      fileAssetUid,
      fileName,
      mimeType,
      size: Math.max(0, Math.trunc(numberValue(raw.file_size ?? raw.size))),
      fileKind: 1,
      isAnimated: booleanValue(raw.is_animated) || mimeType.toLowerCase() === 'image/gif',
      isAvailable: serverAvailable && mediaRef !== undefined,
      ...(mediaRef === undefined ? {} : { mediaRef }),
      ...(!serverAvailable || mediaRef === undefined
        ? { unavailableReason: stringValue(raw.unavailable_reason).trim() || '表情已不可用' }
        : {}),
      ...(stickerPackId === '' ? {} : { stickerPackId }),
      ...(stickerPackVersion === '' ? {} : { stickerPackVersion }),
      ...(stickerId === '' ? {} : { stickerId }),
      ...(stickerCaption === '' ? {} : { stickerCaption }),
    }
  }

export async function favoriteStickers(host: MessageWritesHost, signal?: AbortSignal): Promise<ArkmeFavoriteStickerList> {
    const session = await host.runtime.requireSession()
    const { root, items } = await favoriteStickerDocument(host, session, signal)
    const projected = items.flatMap(item => {
      const view = favoriteStickerView(host, item, session.userId)
      return view === undefined ? [] : [view]
    })
    return {
      items: projected,
      itemCount: projected.length,
      updatedAtMillis: Math.max(0, Math.trunc(numberValue(root.updated_at_millis ?? root.updated_at))),
    }
  }

export async function addFavoriteSticker(host: MessageWritesHost, item: ArkmeFavoriteStickerAddInput, signal?: AbortSignal): Promise<ArkmeFavoriteStickerList> {
    const fileAssetUid = item.fileAssetUid.trim()
    if (!/^[A-Za-z0-9._:-]{8,256}$/.test(fileAssetUid) || item.fileKind !== 1 || !item.mimeType.toLowerCase().startsWith('image/')) {
      throw new ArkmePluginError('favorite-sticker-invalid', '收藏表情参数无效', false, 400)
    }
    const checkedProvenance = validateStickerProvenanceWire({
      ...(item.stickerPackId === undefined ? {} : { sticker_pack_id: item.stickerPackId }),
      ...(item.stickerPackVersion === undefined ? {} : { sticker_pack_version: item.stickerPackVersion }),
      ...(item.stickerId === undefined ? {} : { sticker_id: item.stickerId }),
      ...(item.stickerCaption === undefined ? {} : { sticker_caption: item.stickerCaption }),
    })
    if (!checkedProvenance.ok) {
      throw new ArkmePluginError('favorite-sticker-invalid', checkedProvenance.reason, false, 400)
    }
    return await host.serializeFavoriteStickerMutation(async () => {
      const session = await host.runtime.requireSession()
      const { items } = await favoriteStickerDocument(host, session, signal)
      const remaining = items.filter(existing => stringValue(existing.file_asset_uid).trim() !== fileAssetUid)
      if (remaining.length >= 200) throw new ArkmePluginError('favorite-stickers-limit', '收藏表情最多 200 个', false, 400)
      const normalized = {
        file_asset_uid: fileAssetUid,
        file_name: item.fileName.trim() || '收藏表情',
        mime_type: item.mimeType.trim().toLowerCase(),
        file_kind: 1,
        file_size: Math.max(0, Math.trunc(item.size)),
        is_animated: item.isAnimated === true || item.mimeType.toLowerCase() === 'image/gif',
        ...checkedProvenance.value,
      }
      await host.runtime.authenticatedChatPost<Record<string, unknown>>(
        '/api/v1/chats/favorite-stickers/set', { items: [normalized, ...remaining.map(favoriteStickerPersistenceItem)] }, session, signal,
      )
      return await host.favoriteStickers(signal)
    })
  }

export async function manageFavoriteSticker(host: MessageWritesHost, fileAssetUid: string, action: ArkmeFavoriteStickerManageAction, signal?: AbortSignal): Promise<ArkmeFavoriteStickerList> {
    const normalizedUid = fileAssetUid.trim()
    if (!/^[A-Za-z0-9._:-]{8,256}$/.test(normalizedUid) || (action !== 'move-to-front' && action !== 'delete')) {
      throw new ArkmePluginError('favorite-sticker-manage-invalid', '收藏表情管理参数无效', false, 400)
    }
    return await host.serializeFavoriteStickerMutation(async () => {
      const session = await host.runtime.requireSession()
      const { items } = await favoriteStickerDocument(host, session, signal)
      const targetIndex = items.findIndex(item => stringValue(item.file_asset_uid).trim() === normalizedUid)
      if (targetIndex < 0) throw new ArkmePluginError('favorite-sticker-not-found', '收藏表情不存在', false, 404)
      const nextItems = [...items]
      const [target] = nextItems.splice(targetIndex, 1)
      if (action === 'move-to-front' && target !== undefined) nextItems.unshift(target)
      await host.runtime.authenticatedChatPost<Record<string, unknown>>(
        '/api/v1/chats/favorite-stickers/set', { items: nextItems.map(favoriteStickerPersistenceItem) }, session, signal,
      )
      return await host.favoriteStickers(signal)
    })
  }

export async function sendFavoriteSticker(host: MessageWritesHost, sourceRef: string, fileAssetUid: string, options: { recordUid?: string; relationUid?: string; signal?: AbortSignal } & import('../../team-group-contract.js').TeamRepresentationSendOptions = {}): Promise<ArkmeSourceSendResult> {
    requireFrozenTeamSendTime(options)
    const session = await host.runtime.requireSession()
    const source = await host.source.openSourceRef(sourceRef, session.userId)
    if (source.kind !== 'private_chat' && source.kind !== 'group_chat') {
      throw new ArkmePluginError('favorite-sticker-chat-required', '收藏表情只能发送到聊天', false, 400)
    }
    if(options.representation && source.kind!=='group_chat')throw new ArkmePluginError('team-identity-chat-required','请在普通群内选择代表身份',false,400)
    const { items } = await favoriteStickerDocument(host, session, options.signal)
    const sticker = items.find(item => stringValue(item.file_asset_uid).trim() === fileAssetUid.trim())
    if (sticker === undefined || sticker.is_available === false) {
      throw new ArkmePluginError('favorite-sticker-unavailable', '该收藏表情已不可用', false, 404)
    }
    const recordUid = options.recordUid?.trim() || randomUUID()
    const relationUid = options.relationUid?.trim() || randomUUID()
    const stickerPackId = stringValue(sticker.sticker_pack_id).trim()
    const stickerPackVersion = stringValue(sticker.sticker_pack_version).trim()
    const stickerId = stringValue(sticker.sticker_id).trim()
    const stickerCaption = stringValue(sticker.sticker_caption).trim()
    const stickerIsAnimated = booleanValue(sticker.is_animated) || stringValue(sticker.mime_type).trim().toLowerCase() === 'image/gif'
    let stickerMetaWire: ReturnType<typeof buildStickerMetaWire>
    if (stickerPackId !== '') {
      try {
        stickerMetaWire = buildStickerMetaWire({
          packId: stickerPackId,
          ...(stickerPackVersion === '' ? {} : { packVersion: stickerPackVersion }),
          stickerId,
          ...(stickerCaption === '' ? {} : { caption: stickerCaption }),
          isAnimated: stickerIsAnimated,
        })
      } catch (error) {
        throw new ArkmePluginError('favorite-sticker-invalid', error instanceof Error ? error.message : '表情包溯源元数据无效', false, 400)
      }
    }
    const favoriteSenderAvatarUrl = await stableChatSenderAvatarHint(host, session)
    const result = await sourceMessageCreation<Record<string, unknown>>(host, source,
      '/api/v1/chats/records/send', {
        chat_session_uid: source.ownerRef,
        record_uid: recordUid,
        rel_uid: relationUid,
        template_kind: 2,
        ...(favoriteSenderAvatarUrl === undefined ? {} : { sender_avatar_url: favoriteSenderAvatarUrl }),
        text_content: '',
        content_payload: {
          payload_kind: 2,
          schema_version: 1,
          text_state: 4,
          media_refs: [{
            file_asset_uid: stringValue(sticker.file_asset_uid).trim(),
            ...(stringValue(sticker.file_id).trim() === '' ? {} : { file_id: stringValue(sticker.file_id).trim() }),
            content_file_role: 1,
            render_role: 3,
            sort_order: 0,
            file_kind: 1,
            file_type: Math.trunc(numberValue(sticker.file_type)),
            mime_type: stringValue(sticker.mime_type).trim(),
            file_name: stringValue(sticker.file_name).trim(),
            ...(stickerMetaWire === undefined ? {} : { sticker_meta: stickerMetaWire }),
          }],
        },
        ...(options.representation===undefined?{}:{representation:await new GroupRepresentationCodec(host.runtime).selection(options.representation,session.userId)}),
        send_at: options.sendAtMillis ?? Date.now(),
      }, session, options.signal, options.speakAsPersonal === true ? { speakAsPersonal: true } : undefined,
    )
    const representation = await new GroupRepresentationCodec(host.runtime).snapshot(result.representation, session.userId)
    const auditStatus = result.audit_status === undefined || result.audit_status === null ? undefined : numberValue(result.audit_status)
    return {
      sourceRef,
      itemUid: stringValue(result.record_uid).trim() || recordUid,
      status: 1,
      ...(auditStatus === undefined ? {} : { auditStatus }),
      sequence: numberValue(result.seq),
      localState: 'synced',
      ...(representation === undefined ? {} : { representation }),
    }
  }

export async function sendPackSticker(host: MessageWritesHost, input: StickerPackSendInput, signal?: AbortSignal): Promise<ArkmeSourceSendResult> {
    requireFrozenTeamSendTime(input)
    const fileAssetUid = input.fileAssetUid.trim()
    if (!/^[A-Za-z0-9._:-]{8,256}$/.test(fileAssetUid)) {
      throw new ArkmePluginError('sticker-pack-asset-invalid', '表情包贴纸资产标识无效', false, 400)
    }
    const session = await host.runtime.requireSession()
    const source = await host.source.openSourceRef(input.sourceRef, session.userId)
    if (source.kind !== 'private_chat' && source.kind !== 'group_chat') {
      throw new ArkmePluginError('favorite-sticker-chat-required', '表情包只能发送到聊天', false, 400)
    }
    if (input.representation && source.kind !== 'group_chat') {
      throw new ArkmePluginError('team-identity-chat-required', '请在普通群内选择代表身份', false, 400)
    }
    let stickerMetaWire: ReturnType<typeof buildStickerMetaWire>
    if (input.stickerMeta !== undefined) {
      try {
        stickerMetaWire = buildStickerMetaWire(input.stickerMeta)
      } catch (error) {
        throw new ArkmePluginError('sticker-pack-meta-invalid', error instanceof Error ? error.message : '表情包溯源元数据无效', false, 400)
      }
    }
    const recordUid = input.recordUid?.trim() || randomUUID()
    const relationUid = input.relationUid?.trim() || randomUUID()
    const mimeType = input.mimeType?.trim().toLowerCase() || 'image/webp'
    const fileName = input.fileName?.trim() || (stickerMetaWire?.sticker_id ? `${stickerMetaWire.sticker_id}.webp` : 'sticker.webp')
    const packSenderAvatarUrl = await stableChatSenderAvatarHint(host, session)
    const result = await sourceMessageCreation<Record<string, unknown>>(host, source,
      '/api/v1/chats/records/send', {
        chat_session_uid: source.ownerRef,
        record_uid: recordUid,
        rel_uid: relationUid,
        template_kind: 2,
        ...(packSenderAvatarUrl === undefined ? {} : { sender_avatar_url: packSenderAvatarUrl }),
        text_content: '',
        content_payload: {
          payload_kind: 2,
          schema_version: 1,
          text_state: 4,
          media_refs: [{
            file_asset_uid: fileAssetUid,
            content_file_role: 1,
            render_role: 3,
            sort_order: 0,
            file_kind: 1,
            file_type: 1,
            mime_type: mimeType,
            file_name: fileName,
            ...(stickerMetaWire === undefined ? {} : { sticker_meta: stickerMetaWire }),
          }],
        },
        ...(input.representation === undefined ? {} : { representation: await new GroupRepresentationCodec(host.runtime).selection(input.representation, session.userId) }),
        send_at: input.sendAtMillis ?? Date.now(),
      }, session, signal, input.speakAsPersonal === true ? { speakAsPersonal: true } : undefined,
    )
    const representation = await new GroupRepresentationCodec(host.runtime).snapshot(result.representation, session.userId)
    const auditStatus = result.audit_status === undefined || result.audit_status === null ? undefined : numberValue(result.audit_status)
    return {
      sourceRef: input.sourceRef,
      itemUid: stringValue(result.record_uid).trim() || recordUid,
      status: 1,
      ...(auditStatus === undefined ? {} : { auditStatus }),
      sequence: numberValue(result.seq),
      localState: 'synced',
      ...(representation === undefined ? {} : { representation }),
    }
  }

export async function confirmSourceSend(host: MessageWritesHost, input:import('../../file-transfer-contract.js').ArkmeFileSendInput, signal?:AbortSignal): Promise<ArkmeSourceSendResult|undefined|null|false> {
    const session=await host.runtime.requireSession(),source=await host.source.openSourceRef(input.sourceRef,session.userId)
    if (source.kind === 'send_to_self' || source.kind === 'default_category' || source.kind === 'topic') {
      const receipt = await readPersonalRecordWriteReceipt(host.runtime, session, input.recordUid, signal)
      if (receipt.state === 'not_accepted') return false
      if (receipt.state === 'accepted') {
        if (receipt.completionStatus === 'pending') {
          // Only active v1 pending records can be safely completed via idempotent v1 create replay;
          // edited (v2+) or deleted records remain uncertain until server worker marks completion.
          return receipt.currentVersion === 1 && receipt.recordStatus === 1 ? false : undefined
        }
        const activeV1 = isAuthoritativeActiveV1Record(receipt.recordStatus, receipt.currentVersion)
        if (!activeV1) {
          reconcileSelfFeedSuperseded(host.runtime, session.userId, input.recordUid, receipt.recordStatus, receipt.currentVersion)
        }
        await host.realtime?.invalidateRecordProjection?.({ contentOnly: true })
        return {
          sourceRef: input.sourceRef,
          itemUid: input.recordUid,
          status: receipt.recordStatus,
          sendAtMillis: receipt.acceptedAt,
          recordVersion: receipt.currentVersion,
          ...(activeV1 ? {} : { contentSuperseded: true as const }),
          localState: 'synced',
        }
      }
      let data: Record<string, unknown>
      try {
        data = await host.runtime.authenticatedPost<Record<string, unknown>>('/api/v1/records/detail',
          { record_uid: input.recordUid }, session, signal, { lane: 'interactive-read', bypassCache: true, cacheMs: 0 })
      } catch (error) {
        // Record's legacy detail endpoint uses InvalidParam for several rejections.
        if (error instanceof ArkmePluginError && error.code === 'arkme-code-40001'
          && /^record is not found(?:（服务错误码 40001）)?$/.test(error.message)) return false
        throw error
      }
      const core = objectValue(data.record_core)
      if (stringValue(core.record_uid) !== input.recordUid || Number(core.owner_user_id) !== session.userId || numberValue(core.status) !== 1) {
        throw new ArkmePluginError('record-send-receipt-unverified', '原快记状态无法核对，请勿重复发送', false, 409)
      }
      const detailSendAt = parsePositiveRecordInt(core.send_at)
      const detailVersion = parsePositiveRecordInt(core.version)
      const detailActiveV1 = isAuthoritativeActiveV1Record(1, detailVersion)
      if (!detailActiveV1) {
        reconcileSelfFeedSuperseded(host.runtime, session.userId, input.recordUid, 1, detailVersion)
      }
      return {
        sourceRef: input.sourceRef,
        itemUid: input.recordUid,
        status: 1,
        ...(detailSendAt === undefined ? {} : { sendAtMillis: detailSendAt }),
        ...(detailVersion === undefined ? {} : { recordVersion: detailVersion }),
        ...(detailActiveV1 ? {} : { contentSuperseded: true as const }),
        localState: 'synced',
      }
    }
    if(source.kind!=='group_chat'&&source.kind!=='private_chat')return null
    const result=await sourceChatPost<Record<string,unknown>>(host, source,'/api/v1/chats/records/receipt/get',{chat_session_uid:source.ownerRef,record_uid:input.recordUid,rel_uid:input.relationUid},session,signal,{lane:'interactive-read',bypassCache:true})
    if(result.accepted===false)return false
    if(result.accepted!==true)return undefined
    const rawExpectedRep=await new GroupRepresentationCodec(host.runtime).selection(input.content.representation,session.userId)
    const { useDelegation } = resolveDelegatedSendMode(source, rawExpectedRep, input.content.speakAsPersonal)
    const expected=useDelegation?bindGroupSourceRepresentation(source,rawExpectedRep):rawExpectedRep
    const actual=objectValue(result.representation)
    if(expected?Object.entries(expected).some(([key,value])=>actual[key]!==value):result.representation!==undefined&&result.representation!==null)throw new ArkmePluginError('team-identity-receipt-conflict','该发送标识已接受另一身份，请核对原消息',false,409)
    const representation=await new GroupRepresentationCodec(host.runtime).snapshot(result.representation,session.userId)
    const auditStatus=result.audit_status===undefined||result.audit_status===null?undefined:numberValue(result.audit_status)
    return {sourceRef:input.sourceRef,itemUid:input.recordUid,status:1,...(auditStatus===undefined?{}:{auditStatus}),sequence:numberValue(result.seq),localState:'synced',...(representation===undefined?{}:{representation})}
  }

export async function confirmLongArticlePublication(host: MessageWritesHost, sourceRef: string, input: import('../../types.js').ArkmeLongArticlePublishInput, userId: number, signal?: AbortSignal): Promise<ArkmeSourceSendResult> {
    const session = await host.runtime.requireSession()
    if (session.userId !== userId) throw new ArkmePluginError('file-account-changed', '账号已切换', false, 403)
    const source = await host.source.openSourceRef(sourceRef, userId)
    if (source.kind !== 'private_chat' && source.kind !== 'group_chat') return { sourceRef, itemUid: input.recordUid, status: 1, localState: 'synced' }
    const confirmed = await host.confirmSourceSend({
      sourceRef, recordUid: input.recordUid, relationUid: input.relationUid, fileRefs: [],
      content: {
        textContent: input.textContent,
        ...(input.representation === undefined ? {} : { representation: input.representation }),
        ...(input.speakAsPersonal === true ? { speakAsPersonal: true } : {}),
      },
    }, signal)
    if (!confirmed) throw new ArkmePluginError('long-article-outcome-unknown', '长文已保存，聊天发送结果待确认，草稿已保留', false, 409)
    return confirmed
  }

export async function delegatedMediaSource(host: MessageWritesHost, source:ArkmeSourceRefPayload, raw:Record<string,unknown>): Promise<ArkmeChatMediaSource|undefined> {
    if(!source.groupDelegation)return undefined
    const relation=objectValue(raw.relation),record=objectValue(raw.record),core=objectValue(record.payload),version=numberValue(core.version)
    const recordUid=stringValue(core.record_uid),owner=recordOwnerId(core.owner_user_id),relationUid=stringValue(relation.rel_uid)
    if(numberValue(record.status)!==1||!recordUid||!owner||!relationUid||relation.chat_session_uid!==source.ownerRef||relation.record_uid!==recordUid
      ||recordOwnerId(relation.record_owner_user_id)!==owner||numberValue(relation.seq)<source.groupDelegation.visibleFromSeq||!Number.isSafeInteger(version)||version<1)throw new ArkmePluginError('source-media-unavailable','群消息正文或附件来源已变化，请刷新后重试',false,403)
    return {accessRef:source.groupDelegation.accessRef,chatSessionUid:source.ownerRef,relationUid,recordOwnerUserId:owner,recordUid,version,audienceKey:await host.source.sourceScopeKey(source)}
  }

export async function longArticleDetail(host: MessageWritesHost, sourceRef: string, itemUid: string, signal?: AbortSignal, actionRef?: string): Promise<ArkmeLongArticleDetail> {
    const session = await host.runtime.requireSession()
    const source = await host.source.openSourceRef(sourceRef, session.userId)
    if ((!actionRef&&!source.groupDelegation)||(source.kind !== 'private_chat' && source.kind !== 'group_chat')) {
      return await withLongArticleActions(host, await host.record.longArticleDetail(sourceRef, itemUid, signal))
    }
    let reference = actionRef?await host.openMessageActionRef(actionRef, session.userId, source):undefined
    if (reference&&(reference.sourceKind !== 'chat_relation' || reference.recordUid !== itemUid.trim() || !reference.relationUid || !reference.recordOwnerUserId)) {
      throw new ArkmePluginError('long-article-target-invalid', '长文消息身份无效，请刷新后重试', false, 403)
    }
    const data = await sourceChatPost<Record<string, unknown>>(host, source,
      '/api/v1/chats/records/detail', {
        chat_session_uid: source.ownerRef, record_uid: itemUid.trim(),
        record_owner_user_id: reference?.recordOwnerUserId??session.userId,
        ...(reference?{rel_uid:reference.relationUid,...(reference.sourceSequence>0?{seq:reference.sourceSequence}:{})}:{}),
      }, session, signal, { lane: 'interactive-read', bypassCache: true },
    )
    const raw = objectValue(data.item)
    const relation = objectValue(raw.relation)
    const record = objectValue(raw.record)
    if ([2, 4].includes(numberValue(record.status))) throw new ArkmePluginError('long-article-access-revoked', '当前无权读取此长文，请刷新列表', false, 403)
    if (numberValue(record.status) === 3) throw new ArkmePluginError('long-article-detail-unavailable', '长文正文暂不可用，请重试', true, 503)
    const core = objectValue(record.payload)
    if (stringValue(core.record_uid) !== itemUid.trim() || !stringValue(relation.rel_uid) || reference&&stringValue(relation.rel_uid) !== reference.relationUid
      || recordOwnerId(core.owner_user_id) !== (reference?.recordOwnerUserId??session.userId)
      || (numberValue(core.template_kind) !== 8 && numberValue(core.display_kind) !== 1)) {
      throw new ArkmePluginError('long-article-detail-unavailable', '未找到可用的长文详情，请刷新后重试', true, 502)
    }
    const recordDurationMillis = Math.max(0, numberValue(core.record_duration_millis))
    const editDurationMillis = Math.max(0, numberValue(core.edit_duration_millis))
    const mediaSource=await host.delegatedMediaSource(source,raw)
    const mediaRefresh = !mediaSource && stringValue(relation.chat_session_uid).trim() === '' && stringValue(relation.rel_uid) !== '' && recordOwnerId(core.owner_user_id) !== 0
      ? { kind: 'chat' as const, chatSessionUid: source.ownerRef, recordUid: itemUid.trim(), recordOwnerUserId: recordOwnerId(core.owner_user_id), relationUid: stringValue(relation.rel_uid) }
      : undefined
    const contentBlocks = mediaSource
      ? host.media.richContentBlocks(raw,session.userId,[],mediaSource)
      : mediaRefresh !== undefined
        ? host.media.richContentBlocks(raw,session.userId,[],undefined,mediaRefresh)
        : host.media.richContentBlocks(raw,session.userId)
    reference??=host.messageActionRefPayload({sourceKind:'chat_relation',userId:session.userId,sourceOwnerRef:source.ownerRef,chatSessionUid:source.ownerRef,
      relationUid:stringValue(relation.rel_uid),recordOwnerUserId:recordOwnerId(core.owner_user_id),recordUid:itemUid.trim(),senderUserId:recordOwnerId(relation.sender_user_id),
      senderName:stringValue(relation.display_name_snapshot),title:stringValue(core.title),textContent:stringValue(core.text_content),textFormat:arkmeRecordTextFormat(core),sendAtMillis:numberValue(relation.attach_at),sourceSequence:numberValue(relation.seq),
      templateKind:numberValue(core.template_kind),displayKind:numberValue(core.display_kind),contentBlocks,...(mediaSource?{audienceKey:mediaSource.audienceKey}:{})})
    const signingKey = await host.runtime.stateStore.uniqueCode()
    const representation = await new GroupRepresentationCodec(host.runtime).snapshot(relation.representation, session.userId)
    const actionItem: ArkmeTimelineItem = {
      ...host.record.recordTimelineItemFromRaw({ record_core: core }, session.userId), contentBlocks,
      ...(data.message_actions_v2 === true ? { messageActionsV2: true } : {}),
      ...(representation ? { representation } : {}),
      ...(relation.audit_status === undefined || relation.audit_status === null ? {} : { auditStatus: numberValue(relation.audit_status) }),
      senderName: stringValue(relation.display_name_snapshot)||reference.senderName, isMe: reference.senderUserId === session.userId,
      recordOwnerUserId: reference.recordOwnerUserId,
      messageActionRef: host.sealMessageActionRef(host.messageActionRefPayload({ ...reference,
        title: stringValue(core.title), textContent: stringValue(core.text_content),
        textFormat: arkmeRecordTextFormat(core), contentBlocks,
      }), signingKey),
      ...recordDeletionCapability({ userId: session.userId, sourceKind: source.kind, sourceOwnerRef: source.ownerRef,...(reference.audienceKey?{audienceKey:reference.audienceKey}:{}),
        recordUid: itemUid, recordVersion: numberValue(core.version), recordOwnerUserId: numberValue(core.owner_user_id),
        isMe: reference.senderUserId === session.userId, status: numberValue(core.status) }, signingKey),
    }
    return {
      actionItem,
      ...(numberValue(core.create_at ?? core.created_at) > 0 ? { createdAtMillis: numberValue(core.create_at ?? core.created_at) } : {}),
      sourceRef, itemUid: reference.recordUid, title: stringValue(core.title),
      textContent: stringValue(core.text_content), textFormat: arkmeRecordTextFormat(core),
      contentBlocks,
      sendAtMillis: numberValue(core.send_at), updateAtMillis: numberValue(core.update_at),
      recordDurationMillis, editDurationMillis, thinkingDurationMillis: recordDurationMillis + editDurationMillis,
      version: numberValue(core.version),
      editable: numberValue(core.owner_user_id) === session.userId && numberValue(core.creator_user_id) === session.userId,
    }
  }

export async function withLongArticleActions(host: MessageWritesHost, detail: ArkmeLongArticleDetail): Promise<ArkmeLongArticleDetail> {
    const session = await host.runtime.requireSession()
    const source = await host.source.openSourceRef(detail.sourceRef, session.userId)
    if(source.groupDelegation)return detail
    const item = detail.actionItem
    if (!item || item.recordOwnerUserId !== session.userId || item.status !== 1) return detail
    const signingKey = await host.runtime.stateStore.uniqueCode()
    return { ...detail, actionItem: host.withRecordMessageActionRef(source,
      host.withPersonalRecordCapabilities(source, item, session.userId, signingKey, session.userId, undefined), session.userId, signingKey) }
  }

/** Resolve a complete, owned article, never trust a search excerpt as send content. */
export async function ownLongArticle(host: MessageWritesHost, itemUid: string, expectedUserId: number, signal?: AbortSignal): Promise<{ detail: ArkmeLongArticleDetail; messageActionRef: string }> {
    const session = await host.runtime.requireSession()
    if (session.userId !== expectedUserId) throw new ArkmePluginError('file-account-changed', '账号已切换', false, 403)
    const target = await host.source.selfTarget(signal)
    const source = await host.source.openSourceRef(target.sourceRef, session.userId)
    const detail = await host.record.longArticleDetail(target.sourceRef, itemUid, signal)
    if (!detail.editable) throw new ArkmePluginError('long-article-not-owned', '只能添加自己创建的长文', false, 403)
    if ((await host.runtime.requireSession()).userId !== session.userId) throw new ArkmePluginError('file-account-changed', '账号已切换', false, 403)
    const item = host.withRecordMessageActionRef(source, {
      ...detail, isMe: true, senderName: '我', status: 1, templateKind: 8, displayKind: 1,
    }, session.userId, await host.runtime.stateStore.uniqueCode())
    if (!item.messageActionRef) throw new ArkmePluginError('long-article-ref-invalid', '长文暂不可添加，请重试', true)
    return { detail, messageActionRef: item.messageActionRef }
  }

export async function updateLongArticle(host: MessageWritesHost, sourceRef: string, itemUid: string, input: import('../../types.js').ArkmeLongArticleUpdateInput & { assets?: import('../../types.js').ArkmeUploadedAsset[] }): Promise<ArkmeLongArticleDetail> {
      return await withLongArticleActions(host, await host.record.updateLongArticle(sourceRef, itemUid, input))
    }

export async function getLongArticleDraft(host: MessageWritesHost, sourceRef: string, itemUid?: string, draftScope?:string): Promise<ArkmeLongArticleDraft | undefined> {
      return await host.record.getLongArticleDraft(sourceRef, itemUid, draftScope)
    }

export async function putLongArticleDraft(host: MessageWritesHost, draft: ArkmeLongArticleDraft): Promise<void> {
      return await host.record.putLongArticleDraft(draft)
    }

export async function removeLongArticleDraft(host: MessageWritesHost, sourceRef: string, itemUid?: string, expectedRecordUid?: string, draftScope?:string): Promise<void> {
      return await host.record.removeLongArticleDraft(sourceRef, itemUid, expectedRecordUid, draftScope)
    }

export async function uploadLocalFile(host: MessageWritesHost, filePath: string, metadata: { size: number; sha256: string; mimeType: string; fileName: string; fileKind: 1 | 2 | 3 | 4 }, options: { expectedUserId?: number; signal?: AbortSignal } = {}): Promise<ArkmeUploadedAsset> {
      return await host.media.uploadLocalFile(filePath, metadata, options)
    }

export async function fetchMedia(host: MessageWritesHost, mediaRef: string, range?: string, signal?: AbortSignal, method: 'GET' | 'HEAD' = 'GET'): Promise<{ response: Response; descriptor: ArkmeMediaDescriptor }> {
      return await host.media.fetchMedia(mediaRef, range, signal, false, method)
    }

export async function sendDirectText(host: MessageWritesHost, recipientArkmeId: string, textContent: string, options: {
        recordUid?: string
        relationUid?: string
        sendAtMillis?: number
        signal?: AbortSignal
      } = {}): Promise<ArkmeDirectTextSendResult> {
      const session = await host.runtime.requireSession()
      const recipient = recipientArkmeId.trim()
      if (recipient === '') {
        throw new ArkmePluginError('direct-recipient-invalid', '接收方 Arkme ID 不能为空', false)
      }
      const text = textContent.trim()
      if (text === '' || text.length > host.runtime.config.maxTextLength) {
        throw new ArkmePluginError('direct-text-invalid', '发送内容为空或超过长度限制', false)
      }
      const recordUid = options.recordUid?.trim() || randomUUID()
      const relationUid = options.relationUid?.trim() || randomUUID()
      const sendAtMillis = options.sendAtMillis ?? Date.now()
      if (!Number.isSafeInteger(sendAtMillis) || sendAtMillis <= 0) {
        throw new ArkmePluginError('direct-send-at-invalid', '发送时间无效', false)
      }
      const result = await host.runtime.authenticatedChatPost<Record<string, unknown>>(
        '/api/v1/chats/agent/records/send',
        {
          recipient_jotmo_id: recipient,
          record_uid: recordUid,
          rel_uid: relationUid,
          text_content: text,
          creation_source: 1,
          send_at: sendAtMillis,
        },
        session,
        options.signal,
      )
      const chatSessionUid = stringValue(result.chat_session_uid).trim()
      const sequence = numberValue(result.seq)
      const targetKind = stringValue(result.target_kind).trim()
      if (chatSessionUid === '' || !Number.isSafeInteger(sequence) || sequence <= 0 || targetKind !== 'direct') {
        throw new ArkmePluginError('direct-send-response-invalid', 'Chat Agent 发送返回了无效响应', true, 502)
      }
      const responseRecordUid = stringValue(result.record_uid).trim() || recordUid
      const responseRelationUid = stringValue(result.rel_uid).trim() || relationUid
      void host.arko.agentSourceDisplayName(session)
      return {
        recipientArkmeId: recipient,
        chatSessionUid,
        recordUid: responseRecordUid,
        relationUid: responseRelationUid,
        sequence,
        targetKind: 'direct',
      }
    }

export async function reportMessagePreparing(host: MessageWritesHost, sourceRef: string, prepareAtMillis: number, options: { signal?: AbortSignal } = {}): Promise<void> {
    await writeMessagePreparing(host, sourceRef, prepareAtMillis, false, options.signal)
  }

export async function cancelMessagePreparing(host: MessageWritesHost, sourceRef: string, cancelAtMillis: number, options: { signal?: AbortSignal } = {}): Promise<void> {
    await writeMessagePreparing(host, sourceRef, cancelAtMillis, true, options.signal)
  }

export async function writeMessagePreparing(host: MessageWritesHost, sourceRef: string, stateAtMillis: number, cancel: boolean, signal?: AbortSignal): Promise<void> {
    if (!Number.isSafeInteger(stateAtMillis) || stateAtMillis <= 0
      || !Number.isSafeInteger(stateAtMillis + 5_000)) {
      throw new ArkmePluginError('message-preparing-time-invalid', '正在输入时间无效', false, 400)
    }
    signal?.throwIfAborted()
    const session = await host.runtime.requireSession()
    const source = await host.source.openSourceRef(sourceRef, session.userId)
    if (source.kind !== 'private_chat' && source.kind !== 'group_chat') {
      throw new ArkmePluginError('message-preparing-unsupported', '当前会话不支持正在输入', false, 400)
    }
    const activeSession = await host.runtime.sessionStore.read()
    if (activeSession?.userId !== session.userId) {
      throw new ArkmePluginError('source-ref-invalid', 'Arkme 数据源引用无效', false, 400)
    }
    const now = Date.now()
    // Browser and Host share the device clock. Reject forged future versions that
    // would suppress legitimate hints or extend their lifetime on native clients.
    if (stateAtMillis > now + 5_000) {
      throw new ArkmePluginError('message-preparing-time-invalid', '正在输入时间无效', false, 400)
    }
    const remainingMillis = stateAtMillis + 5_000 - now
    if (!cancel && remainingMillis <= 0) {
      throw new ArkmePluginError('message-preparing-expired', '正在输入状态已过期', false, 400)
    }
    const controller = new AbortController()
    const abort = () => { controller.abort(signal?.reason) }
    signal?.addEventListener('abort', abort, { once: true })
    if (signal?.aborted === true) abort()
    // The existing request coordinator may queue this mutation. Abort at its lease deadline, not after admission.
    const timer = setTimeout(() => { controller.abort() }, cancel ? 5_000 : Math.min(5_000, remainingMillis))
    try {
      await sourceChatPost(host, source,
        cancel ? '/api/v1/chats/messages/preparing/cancel' : '/api/v1/chats/messages/preparing',
        { chat_session_uid: source.ownerRef, ...(cancel ? { cancel_at: stateAtMillis }
          : { prepare_at: stateAtMillis, expire_at: stateAtMillis + 5_000 }) },
        // Optional presence must neither extend its lease into credential refresh
        // nor publish a cooldown that blocks ordinary Chat actions.
        session, controller.signal, { publishServiceCooldown: false, refreshOnUnauthorized: false },
      )
    } finally {
      clearTimeout(timer)
      signal?.removeEventListener('abort', abort)
    }
  }
