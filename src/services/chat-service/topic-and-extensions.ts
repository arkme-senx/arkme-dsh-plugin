import { currentProfileRecordSnapshot, firstHistoricalAvatarSnapshotRef } from '../../record-sender-snapshot.js'
import { projectRecordingShare } from '../recording-share.js'
import { withNotWrittenOutcome } from '../service-error.js'
import { readExtensionSummaryBatch } from '../../message-extension-summary.js'
import { thoughtReplyFromWire } from '../../thought-reply.js'
import { recordExcerptPresentation } from '../../record-excerpt.js'
import { requireFrozenTeamSendTime } from '../group-representation.js'
import { GroupRepresentationCodec, bindGroupSourceRepresentation } from '../group-representation.js'
import type { TeamRepresentationSnapshot } from '../../team-group-contract.js'
import { createMessageCopyLink } from '../message-copy-link-create.js'
import { projectedMessageQuote, readMessageQuote, quoteCapabilitiesFromWire, quoteCanonicalText, quoteMatchesCanonical, quoteSourceContent, type ArkmeMessageQuote, type ArkmeQuoteReplyCapabilities } from '../../message-quote.js'
import type { RecordEditHistoryTarget } from '../record-edit-history-service.js'
import { recordOwnerId, type RecordOwnerId } from '../../record-owner-id.js'
import { isDshAgentInputRawRecord } from '../../dsh-agent-input-source.js'
import { readTopicMetadata } from '../topic-metadata.js'
import { arkmeMarkdownHashTagRanges } from '../../markdown.js'
import { createHash, createHmac, randomUUID } from 'node:crypto'
import { projectOwnedRecordExtensions, projectOwnedRecordParent } from '../../record-extension-tree.js'
import type { ArkmeSessionCredentials } from '../../keychain-store.js'
import type { ArkmeTeamMentionInput, ArkmeBotMentionInput, ArkmeHumanMentionInput, ArkmeMessageCopyLinkExtendResult, ArkmeMessageCopyLinkExtensionItem, ArkmeMessageCopyLinkRecordContext, ArkmeMessageCopyLinkResult, ArkmeMessageCopyLinkResolveResult, ArkmeRichSendInput, ArkmeSourceMessageExtendResult, ArkmeSourceMessageExtensionContext, ArkmeTimelineItem, ArkmeTimelineExtensionParent, ArkmeTimelineMentionTarget, ArkmeUploadedAsset } from '../../types.js'
import { MediaService } from '../media-service.js'
import { arkmePrivacyLockedRecord } from '../privacy-visibility.js'
import { ArkmePluginError, ArkmeUpstreamResponseError, ServiceRuntime, objectValue, stringValue, type ArkmeRemoteRequestOptions } from '../service.js'
import { arkmeHashTagPayload } from '../../hashtag.js'
import type { ArkmeSourceRefPayload } from '../source-service.js'
import { type ChatServiceCore, type ArkmeExtensionMediaProjection, type ArkmeMessageActionRefPayload, CHAT_EXTENSION_PARENT_AUDIT_PENDING_ERROR_CODE, CHAT_EXTENSION_PARENT_AUDIT_PENDING_MESSAGE, CHAT_EXTENSION_PARENT_AUDIT_PENDING_RETRY_DELAY_MS, MAX_MESSAGE_COPY_LINK_ITEMS, RECORD_UID_PATTERN, chatExtensionMediaRecord, chatExtensionTreeItemFromData, encodeOpaqueJson, epochMillisValue, integerLikeValue, isChatExtensionParentAuditPendingError, isChatExtensionParentNotFoundError, listValue, mergeMessageCopyLinkRecordContexts, messageCopyLinkExtensionItemFromData, messageCopyLinkPresentationNodesFromData, messageCopyLinkRecordContextFromData, messageCopyLinkRecordUidCandidates, messageCopyLinkSnapshotItemFromData, messageCopyLinkSourceAnchorFromData, messageCopyLinkWorldTags, numberValue, publicExtensionMediaRecord, resolveDelegatedSendMode, sourceChatPost, sourceMessageCreation, timelineSenderIsBot, uploadedExtensionMediaRecord, waitWithAbort, withParentAuditPendingRetry } from './shared.js'

export interface TopicAndExtensionsHost extends ChatServiceCore {
  forwardReferencesOrderedForCommand(references: ArkmeMessageActionRefPayload[]): ArkmeMessageActionRefPayload[]
  hydrateExtensionMedia(projections: readonly ArkmeExtensionMediaProjection[], session: ArkmeSessionCredentials, signal?: AbortSignal): Promise<ArkmeMessageCopyLinkExtensionItem[]>
  hydrateTimelineExtensionParents(items: ArkmeTimelineItem[]): void
  hydrateUploadedExtension(extension: ArkmeMessageCopyLinkExtensionItem, assets: readonly ArkmeUploadedAsset[], session: ArkmeSessionCredentials, signal?: AbortSignal): Promise<ArkmeMessageCopyLinkExtensionItem>
  mentionContentPayload(source: ArkmeSourceRefPayload, rawText: string, normalizedText: string, humanInputs: readonly ArkmeHumanMentionInput[], botInputs: readonly ArkmeBotMentionInput[], session: ArkmeSessionCredentials, signal?: AbortSignal, textFormat?: 'plain' | 'markdown', teamInputs?: readonly ArkmeTeamMentionInput[]): Promise<Record<string, unknown>>
  openMessageActionRef(actionRef: string, expectedUserId: number, source: ArkmeSourceRefPayload): Promise<ArkmeMessageActionRefPayload>
  openMessageActionRefs(actionRefs: readonly string[], expectedUserId: number, source: ArkmeSourceRefPayload): Promise<ArkmeMessageActionRefPayload[]>
  openSignedOpaquePayload(reference: string, prefix: string, code: string, message: string): Promise<Record<string, unknown>>
  recordEditHistoryTarget(sourceRef: string, messageActionRef: string): Promise<RecordEditHistoryTarget>
  requireThoughtReplyCapability(sourceRef: string, signal?: AbortSignal): Promise<void>
  resolveMessageCopyLink(sid: string, options?: { signal?: AbortSignal }): Promise<ArkmeMessageCopyLinkResolveResult>
  sealChatMemberRef(viewerUserId: number, chatSessionUid: string, targetUserId: RecordOwnerId, signingKey?: string): Promise<string>
  sourceMessageExtensionCapabilities(sourceRef: string, signal?: AbortSignal): Promise<ArkmeQuoteReplyCapabilities>
  timelineMentionTargets(record: Record<string, unknown>, payload: Record<string, unknown>, viewerUserId: number, chatSessionUid: string): Promise<ArkmeTimelineMentionTarget[] | undefined>
  validateForwardReferences(references: readonly ArkmeMessageActionRefPayload[]): void
  validateQuoteReply(sourceRef: string, messageActionRef: string, value: unknown, signal?: AbortSignal): Promise<ArkmeMessageQuote>
  withRecordMessageActionRef(source: ArkmeSourceRefPayload, item: ArkmeTimelineItem, userId: number, signingKey: string): ArkmeTimelineItem
}

export async function hydrateExtensionMedia(host: TopicAndExtensionsHost, projections: readonly ArkmeExtensionMediaProjection[], session: ArkmeSessionCredentials, signal?: AbortSignal): Promise<ArkmeMessageCopyLinkExtensionItem[]> {
    const mediaProjections = projections.filter(({ extension }) => extension.mediaItems.length > 0)
    if (mediaProjections.length === 0) return projections.map(({ extension }) => extension)
    let directlyHydrated: Map<string, ReturnType<MediaService['richContentBlocks']>>
    try {
      directlyHydrated = new Map(mediaProjections.map(({ extension, mediaRecord }) => [
        extension.recordUid,
        host.media.richContentBlocks(mediaRecord, session.userId),
      ] as const))
    } catch (error) {
      if (signal?.aborted === true) throw error
      const mediaRecordUids = new Set(mediaProjections.map(({ extension }) => extension.recordUid))
      return projections.map(({ extension }) => mediaRecordUids.has(extension.recordUid)
        ? { ...extension, mediaUnavailable: true }
        : extension)
    }
    const unresolved = mediaProjections.filter(({ extension }) => (directlyHydrated.get(extension.recordUid)?.length ?? 0) === 0)
    if (unresolved.length === 0) {
      return projections.map(({ extension }) => {
        const contentBlocks = directlyHydrated.get(extension.recordUid)
        return contentBlocks === undefined ? extension : { ...extension, contentBlocks }
      })
    }
    try {
      const media = await host.media.hydrateRecordMediaPage(
        unresolved.map(({ mediaRecord }) => mediaRecord),
        session,
        signal,
      )
      const hydratedByRecordUid = new Map(mediaProjections.map(({ extension, mediaRecord }) => {
        const directContentBlocks = directlyHydrated.get(extension.recordUid) ?? []
        const displayItems = directContentBlocks.length > 0
          ? []
          : media.displayItemsByRecordUid.get(extension.recordUid) ?? []
        const contentBlocks = directContentBlocks.length > 0
          ? directContentBlocks
          : host.media.richContentBlocks(mediaRecord, session.userId, displayItems)
        return [extension.recordUid, {
          ...extension,
          ...(contentBlocks.length === 0 ? { mediaUnavailable: true } : { contentBlocks }),
        }] as const
      }))
      return projections.map(({ extension }) => hydratedByRecordUid.get(extension.recordUid) ?? extension)
    } catch (error) {
      if (signal?.aborted === true) throw error
      const mediaRecordUids = new Set(mediaProjections.map(({ extension }) => extension.recordUid))
      return projections.map(({ extension }) => {
        const contentBlocks = directlyHydrated.get(extension.recordUid) ?? []
        if (contentBlocks.length > 0) return { ...extension, contentBlocks }
        return mediaRecordUids.has(extension.recordUid) ? { ...extension, mediaUnavailable: true } : extension
      })
    }
  }

export async function hydrateUploadedExtension(host: TopicAndExtensionsHost, extension: ArkmeMessageCopyLinkExtensionItem, assets: readonly ArkmeUploadedAsset[], session: ArkmeSessionCredentials, signal?: AbortSignal): Promise<ArkmeMessageCopyLinkExtensionItem> {
    if (assets.length === 0) return extension
    const hydrated = await host.hydrateExtensionMedia([{
      extension,
      mediaRecord: uploadedExtensionMediaRecord(extension.recordUid, assets),
    }], session, signal)
    return hydrated[0] ?? { ...extension, mediaUnavailable: true }
  }

export async function copySourceMessageLink(host: TopicAndExtensionsHost, sourceRef: string, actionRefs: readonly string[], options: { signal?: AbortSignal } = {}): Promise<ArkmeMessageCopyLinkResult> {
      const session = await host.runtime.requireSession()
      const source = await host.source.openSourceRef(sourceRef, session.userId)
      const references = host.forwardReferencesOrderedForCommand(await host.openMessageActionRefs(actionRefs, session.userId, source))
      if (references.length === 0 || references.length > 100) {
        throw new ArkmePluginError('message-actions-selection-invalid', '请选择 1 至 100 条消息', false)
      }
      host.validateForwardReferences(references)
      const sources = references.map(reference => reference.sourceKind === 'chat_relation'
        ? {
          kind: 'chat_relation',
          chat_session_uid: reference.chatSessionUid,
          relation_uid: reference.relationUid,
        }
        : {
          kind: 'record',
          record_owner_user_id: reference.recordOwnerUserId,
          record_uid: reference.recordUid,
        })
      return await createMessageCopyLink(host.runtime, sources, session, options.signal, source.groupDelegation?.accessRef)
    }

export async function resolveMessageCopyLink(host: TopicAndExtensionsHost, sid: string, options: { signal?: AbortSignal } = {}): Promise<ArkmeMessageCopyLinkResolveResult> {
      const normalizedSid = sid.trim()
      if (!/^[0-9A-Za-z]{16}$/.test(normalizedSid)) {
        throw new ArkmePluginError('message-copy-link-unavailable', '链接暂不可用', false, 404)
      }
      const session = await host.runtime.requireSession()
      const data = await host.runtime.authenticatedChatPost<Record<string, unknown>>(
        '/api/v1/chats/messages/copy-link/resolve',
        { sid: normalizedSid },
        session,
        options.signal,
      )
      const rawItems = listValue(data.items)
      if (rawItems.length === 0 && stringValue(data.audit_status) === 'auditing') {
        throw new ArkmePluginError('message-copy-link-auditing', '审核中', true, 409)
      }
      const items = rawItems.map(raw => {
        const item = messageCopyLinkSnapshotItemFromData(raw)
        const structured = item.structuredContent
        if (structured?.longRecordingSegments?.length) {
          const path = `/api/public/v1/chats/messages/copy-link/${normalizedSid}/audio`
          try {
            const projected = projectRecordingShare(objectValue(raw).structured_content, item.sendAtMillis, path, session.userId, host.media)
            return { ...item, mediaItems: [], structuredContent: { ...structured, longRecordingSegments: projected.segments, recordingAudio: projected.audio,
              recordingAudioUrl: new URL(path, host.runtime.config.chatBaseUrl).href } }
          } catch (error) {
            if (!(error instanceof ArkmePluginError) || error.code !== 'recording-favorite-invalid') throw error
            // Older text-only shares remain readable; an invalid manifest never falls back to original audio.
            return { ...item, mediaItems: [], structuredContent: structured }
          }
        }
        if (item.displayKind !== 1 && item.templateKind !== 8 && !(item.templateKind === 5 && item.structuredContent?.structuredKind === 1)) return item
        const contentBlocks = host.media.forwardContentBlocks(listValue(objectValue(raw).media_items), session.userId, { longArticle: item.displayKind === 1 || item.templateKind === 8 })
        return { ...item, contentBlocks, ...(item.mediaItems.length > contentBlocks.length ? { mediaUnavailable: true } : {}) }
      })
      if (items.length === 0 || items.length > MAX_MESSAGE_COPY_LINK_ITEMS) {
        throw new ArkmePluginError('message-copy-link-unavailable', '链接暂不可用', false, 404)
      }
      const presentation = messageCopyLinkPresentationNodesFromData(data.presentation, items.length)
      const sourceContext = objectValue(data.source_context)
      const accessMode = stringValue(data.access_mode)
      if (accessMode !== 'normal' && accessMode !== 'link_read_only') {
        throw new ArkmePluginError('message-copy-link-unavailable', '链接暂不可用', false, 404)
      }
      const anchors = accessMode === 'normal'
        ? listValue(sourceContext.anchors).map(messageCopyLinkSourceAnchorFromData)
          .filter(anchor => anchor.relationUid.trim() !== '' && anchor.recordUid.trim() !== '' && anchor.recordOwnerUserId !== 0)
        : []
      const embeddedRecordContext = messageCopyLinkRecordContextFromData(data)
      const publicRecordContext = accessMode === 'normal'
        ? await loadMessageCopyLinkPublicExtensions(host, 
          messageCopyLinkRecordUidCandidates(items, anchors),
          session,
          options.signal,
        )
        : undefined
      const recordContext = mergeMessageCopyLinkRecordContexts(embeddedRecordContext, publicRecordContext)
      const result: ArkmeMessageCopyLinkResolveResult = {
        sid: stringValue(data.sid),
        displayTitle: stringValue(data.display_title),
        generatedAtMillis: epochMillisValue(data.generated_at),
        accessMode,
        items,
        presentation,
        ...(accessMode === 'normal' ? { sourceSessionUid: stringValue(sourceContext.chat_session_uid), sourceAnchors: anchors } : {}),
        ...(recordContext === undefined ? {} : { recordContext }),
      }
      if (result.sid !== normalizedSid
        || (accessMode === 'normal' && (result.sourceSessionUid === undefined || result.sourceSessionUid.trim() === '' || anchors.length === 0))) {
        throw new ArkmePluginError('message-copy-link-unavailable', '链接暂不可用', false, 404)
      }
      return result
    }

export async function loadMessageCopyLinkPublicExtensions(host: TopicAndExtensionsHost, recordUids: readonly string[], session: ArkmeSessionCredentials, signal?: AbortSignal, options: { strict?: boolean } = {}): Promise<ArkmeMessageCopyLinkRecordContext | undefined> {
      const worldPost = (host.runtime as Partial<Pick<ServiceRuntime, 'authenticatedWorldPost'>>).authenticatedWorldPost
      const candidates = recordUids
        .map(recordUid => recordUid.trim())
        .filter((recordUid, index, array) => recordUid !== '' && array.indexOf(recordUid) === index)
        .slice(0, 3)
      if (candidates.length === 0) return undefined
      if (worldPost === undefined) {
        if (options.strict === true) throw new ArkmePluginError('source-message-extension-reconcile-unavailable', '暂时无法确认快记延展状态，请稍后重试', true, 503)
        return undefined
      }
      for (const normalizedRecordUid of candidates) {
        const extensions: ArkmeMessageCopyLinkExtensionItem[] = []
        let offset = 0
        let total = 0
        let hasMore: boolean | undefined
        try {
          while (true) {
            const data = await worldPost.call(
              host.runtime,
              '/api/v1/public-record/extend-list',
              { record_uid: normalizedRecordUid, limit: 50, offset },
              session,
              signal,
              { lane: 'interactive-read', bypassCache: true },
            ) as Record<string, unknown>
            const rawItems = listValue(data.list ?? data.items)
            if (offset === 0) total = Math.max(0, integerLikeValue(data.total))
            const pageProjections = rawItems.flatMap((raw): ArkmeExtensionMediaProjection[] => {
              const extension = messageCopyLinkExtensionItemFromData(raw)
              return extension === undefined ? [] : [{
                extension,
                mediaRecord: publicExtensionMediaRecord(raw, extension.recordUid),
              }]
            })
            const pageItems = await host.hydrateExtensionMedia(pageProjections, session, signal)
            extensions.push(...pageItems)
            if (rawItems.length === 0) break
            offset += rawItems.length
            hasMore = data.has_more === true || data.hasMore === true
              ? true
              : data.has_more === false || data.hasMore === false ? false : undefined
            if (total > 0 && offset >= total) break
            if (hasMore === false) break
            if (hasMore === undefined && total <= 0) break
          }
        } catch (error) {
          if (options.strict === true) throw error
          continue
        }
        const extensionCount = Math.max(total, extensions.length)
        if (extensionCount <= 0 && extensions.length === 0) continue
        extensions.sort((left, right) => right.sendAtMillis - left.sendAtMillis)
        return { extensionCount, extensions }
      }
      return undefined
    }

export function chatExtensionPageCursor(host: TopicAndExtensionsHost, value: unknown): Record<string, unknown> {
    const raw = objectValue(value), createdAt = Number(raw.created_at), owner = recordOwnerId(raw.child_record_owner_user_id), uid = stringValue(raw.child_record_uid).trim()
    if (!Number.isSafeInteger(createdAt) || createdAt <= 0 || owner === 0 || !uid || uid.length > 256) {
      throw new ArkmePluginError('extension-pagination-invalid', '延展分页响应不完整，请重试', true, 502)
    }
    return { created_at: createdAt, child_record_owner_user_id: owner, child_record_uid: uid }
  }

export function chatExtensionSubtreeCursor(host: TopicAndExtensionsHost, value: unknown): Record<string, unknown> {
    const raw = objectValue(value), owner = recordOwnerId(raw.child_record_owner_user_id), uid = stringValue(raw.child_record_uid).trim()
    if (owner === 0 || !uid || uid.length > 256) {
      throw new ArkmePluginError('extension-pagination-invalid', '延展分页响应不完整，请重试', true, 502)
    }
    return { child_record_owner_user_id: owner, child_record_uid: uid }
  }

export function isSubtreeEndpointUnsupported(host: TopicAndExtensionsHost, error: unknown): boolean {
    if (error instanceof ArkmeUpstreamResponseError) {
      return error.httpStatus === 404 || error.httpStatus === 405 || error.httpStatus === 501
    }
    if (error instanceof ArkmePluginError) {
      const status = error.upstreamStatus ?? error.httpStatus
      return status === 404 || status === 405 || status === 501
    }
    return false
  }

export function isSubtreeCursorStale(host: TopicAndExtensionsHost, error: unknown): boolean {
    if (error instanceof ArkmeUpstreamResponseError) {
      const dataReason = objectValue(error.responseData).reason
      if (dataReason === 'extension_cursor_stale') return true
      if (error.reason === 'extension_cursor_stale') return true
    }
    if (error instanceof ArkmePluginError) {
      return error.code === 'extension-cursor-stale' || error.reason === 'extension_cursor_stale'
    }
    return false
  }

export async function probePendingNestedExtensionParent(host: TopicAndExtensionsHost, source: ArkmeSourceRefPayload, chatSessionUid: string, rootOwnerUserId: RecordOwnerId, rootRecordUid: string, targetChildRecordUid: string, session: ArkmeSessionCredentials, signal?: AbortSignal): Promise<'ready' | 'pending' | 'unavailable'> {
    try {
      await sourceChatPost<Record<string, unknown>>(host, 
        source,
        '/api/v1/chats/extensions/tree/page',
        {
          chat_session_uid: chatSessionUid,
          parent_record_owner_user_id: session.userId,
          parent_record_uid: targetChildRecordUid,
          expected_root_record_owner_user_id: rootOwnerUserId,
          expected_root_record_uid: rootRecordUid,
          limit: 1,
        },
        session,
        signal,
        { bypassCache: true, cacheMs: 0 },
      )
      return 'ready'
    } catch (error) {
      if (signal?.aborted) throw error
      if (isChatExtensionParentAuditPendingError(error)) return 'pending'
      if (error instanceof ArkmeUpstreamResponseError && error.code === 'arkme-code-2001') return 'unavailable'
      throw error
    }
  }

export async function loadChatMessageExtensions(host: TopicAndExtensionsHost, source: ArkmeSourceRefPayload, reference: ArkmeMessageActionRefPayload, session: ArkmeSessionCredentials, signal?: AbortSignal, options: { paginated?: boolean; pageCursor?: string; parentRecordUid?: string } = {}): Promise<(ArkmeMessageCopyLinkRecordContext & { nextCursor?: string }) | undefined> {
    const chatSessionUid = reference.chatSessionUid.trim()
    const parentRecordUid = reference.recordUid.trim()
    const parentRecordOwnerUserId = recordOwnerId(reference.recordOwnerUserId)
    if (chatSessionUid === '' || parentRecordUid === '' || parentRecordOwnerUserId === 0) {
      throw new ArkmePluginError(
        'source-message-extension-context-invalid',
        '快记延展上下文无效，请刷新后重试',
        true,
        409,
      )
    }
    const scope = JSON.stringify([session.userId, chatSessionUid, String(parentRecordOwnerUserId), parentRecordUid, reference.relationUid, reference.sourceSequence, ...(source.groupDelegation ? [await host.source.sourceScopeKey(source)] : [])])
    let after: Record<string, unknown> | undefined
    let publicMode: 'subtree' | 'tree' = 'subtree'
    let privateAfter = '', privateVersion = '', privateSupported = false, privateDone = false, savedPrivateTotal = 0, publicDone = false, publicTotal = 0, truncated = false
    if (options.pageCursor) {
      if (!options.paginated) throw new ArkmePluginError('extension-cursor-invalid', '延展分页参数无效', false, 400)
      const parsed = await host.openSignedOpaquePayload(options.pageCursor, 'arkme-extension-page-v1', 'extension-cursor-invalid', '延展分页游标已失效，请重新打开详情')
      if (parsed.scope !== scope) throw new ArkmePluginError('extension-cursor-invalid', '延展分页游标与当前账号或消息不匹配', false, 403)
      // Legacy cursors issued before subtree support omitted `publicMode` and strictly carry `/tree/page` semantics.
      publicMode = parsed.publicMode === 'subtree' ? 'subtree' : 'tree'
      after = parsed.after
        ? (publicMode === 'subtree' ? chatExtensionSubtreeCursor(host, parsed.after) : chatExtensionPageCursor(host, parsed.after))
        : undefined
      privateAfter = stringValue(parsed.privateAfter); privateVersion = stringValue(parsed.privateVersion); publicDone = parsed.publicDone === true; publicTotal = numberValue(parsed.publicTotal); privateSupported = parsed.privateSupported === true; privateDone = parsed.privateDone === true; savedPrivateTotal = numberValue(parsed.privateTotal); truncated = parsed.truncated === true
    }
    const seen = new Set<string>(after ? [JSON.stringify(after)] : [])
    const children = new Map<string, unknown>()
    let total = publicTotal, nextCursor: string | undefined
    let nextPublic: Record<string, unknown> | undefined
    let auditPendingProtocol = false
    const collectPublicTree = async (bypassFirstPageCache: boolean) => {
      let staleCursorRetried = false
      let forceBypassFirstPageCache = bypassFirstPageCache
      if (!publicDone) do {
        signal?.throwIfAborted()
        const fetchLegacyTreePage = (attempt: number) => sourceChatPost<Record<string, unknown>>(host, 
          source,
          '/api/v1/chats/extensions/tree/page',
          {
            chat_session_uid: chatSessionUid, parent_record_owner_user_id: parentRecordOwnerUserId,
            parent_record_uid: parentRecordUid, limit: 100, ...(after ? { after_cursor: after } : {}),
          },
          session,
          signal,
          ...(attempt > 0 || (forceBypassFirstPageCache && after === undefined) ? [{ bypassCache: true, cacheMs: 0 }] : []),
        )
        const fetchSubtreePage = (attempt: number) => sourceChatPost<Record<string, unknown>>(host, 
          source,
          '/api/v1/chats/extensions/subtree/page',
          {
            chat_session_uid: chatSessionUid, anchor_record_owner_user_id: parentRecordOwnerUserId,
            anchor_record_uid: parentRecordUid, limit: 100, ...(after ? { after_cursor: after } : {}),
          },
          session,
          signal,
          ...(attempt > 0 || (forceBypassFirstPageCache && after === undefined) ? [{ bypassCache: true, cacheMs: 0 }] : []),
        )
        let data: Record<string, unknown>
        if (publicMode === 'subtree') {
          try {
            data = after === undefined && !forceBypassFirstPageCache
              ? await withParentAuditPendingRetry(host, fetchSubtreePage, session, signal)
              : await fetchSubtreePage(0)
          } catch (error) {
            if (isSubtreeEndpointUnsupported(host, error)) {
              if (after === undefined && !options.pageCursor) {
                publicMode = 'tree'
                data = !forceBypassFirstPageCache
                  ? await withParentAuditPendingRetry(host, fetchLegacyTreePage, session, signal)
                  : await fetchLegacyTreePage(0)
              } else if (!options.paginated && !staleCursorRetried) {
                // Rolling-deploy fallback mid-pagination: restart once cleanly on legacy `/tree/page`.
                staleCursorRetried = true
                forceBypassFirstPageCache = true
                publicMode = 'tree'
                after = undefined
                seen.clear()
                children.clear()
                total = 0
                truncated = false
                continue
              } else {
                throw new ArkmePluginError('extension-cursor-stale', '延展内容已更新，正在重新加载', true, 409, { reason: 'extension_cursor_stale' })
              }
            } else if (after !== undefined && isSubtreeCursorStale(host, error)) {
              if (!options.paginated && !staleCursorRetried) {
                staleCursorRetried = true
                forceBypassFirstPageCache = true
                after = undefined
                seen.clear()
                children.clear()
                total = 0
                truncated = false
                continue
              }
              throw new ArkmePluginError('extension-cursor-stale', '延展内容已变化，正在重新加载', true, 409, { reason: 'extension_cursor_stale' })
            } else {
              throw error
            }
          }
        } else {
          data = after === undefined && !forceBypassFirstPageCache
            ? await withParentAuditPendingRetry(host, fetchLegacyTreePage, session, signal)
            : await fetchLegacyTreePage(0)
        }
        signal?.throwIfAborted()
        privateSupported = !source.groupDelegation && data.private_thought_reply_protocol === 1
        if (data.audit_pending_protocol === 1) auditPendingProtocol = true
        if (data.truncated === true) truncated = true
        total = Math.max(total, integerLikeValue(data.total_visible_count ?? data.total))
        for (const child of listValue(data.children)) {
          const projected = chatExtensionTreeItemFromData(child, parentRecordUid)
          if (!projected) continue
          children.set(JSON.stringify([String(projected.recordOwnerUserId ?? ''), projected.recordUid, projected.sequence ?? '', projected.parentRecordUid]), child)
        }
        if (data.has_more !== true) { publicDone = true; break }
        const next = publicMode === 'subtree'
          ? chatExtensionSubtreeCursor(host, data.next_after_cursor)
          : chatExtensionPageCursor(host, data.next_after_cursor)
        const key = JSON.stringify(next)
        if (seen.has(key)) throw new ArkmePluginError('extension-pagination-invalid', '延展分页未前进，请重试', true, 502)
        seen.add(key)
        if (options.paginated) {
          nextPublic = next
          break
        }
        after = next
      } while (true)
    }
    await collectPublicTree(false)
    const requestedNestedParentUid = options.parentRecordUid?.trim() ?? ''
    const hasRequestedNestedParent = () => {
      for (const child of children.values()) {
        const projected = chatExtensionTreeItemFromData(child, parentRecordUid)
        if (projected?.recordUid === requestedNestedParentUid) return true
      }
      return false
    }
    if (
      requestedNestedParentUid !== ''
      && requestedNestedParentUid !== parentRecordUid
      && !source.groupDelegation
      && !options.paginated
      && auditPendingProtocol
      && !hasRequestedNestedParent()
    ) {
      const resetAndCollectPublicTree = async () => {
        after = undefined
        publicDone = false
        seen.clear()
        children.clear()
        total = 0
        await collectPublicTree(true)
      }
      const probe = await probePendingNestedExtensionParent(host, 
        source, chatSessionUid, parentRecordOwnerUserId, parentRecordUid, requestedNestedParentUid, session, signal,
      )
      if (probe === 'ready' || probe === 'pending') {
        if (probe === 'pending') {
          await waitWithAbort(CHAT_EXTENSION_PARENT_AUDIT_PENDING_RETRY_DELAY_MS, signal)
          const active = await host.runtime.requireSession()
          if (active !== undefined && (active.userId !== session.userId || active.refreshToken !== session.refreshToken)) {
            throw new ArkmePluginError('source-read-account-changed', '账号已切换，请重试', false, 409)
          }
        }
        await resetAndCollectPublicTree()
        if (!hasRequestedNestedParent() && probe === 'pending') {
          const nextProbe = await probePendingNestedExtensionParent(host, 
            source, chatSessionUid, parentRecordOwnerUserId, parentRecordUid, requestedNestedParentUid, session, signal,
          )
          if (nextProbe === 'pending') {
            throw new ArkmePluginError(
              CHAT_EXTENSION_PARENT_AUDIT_PENDING_ERROR_CODE,
              CHAT_EXTENSION_PARENT_AUDIT_PENDING_MESSAGE,
              false,
              409,
            )
          }
          if (nextProbe === 'ready') {
            await resetAndCollectPublicTree()
          }
        }
      }
    }
    if (!privateSupported) privateDone = true
    let privateTotal = savedPrivateTotal, nextPrivate = ''
    try {
      const visitedPrivate = new Set<string>()
      if (!privateDone) do {
        const page = await sourceChatPost<Record<string, unknown>>(host, source,'/api/v1/chats/extensions/private-thought-replies/page', {
          chat_session_uid: chatSessionUid, source_rel_uid: reference.relationUid,
          parent_record_owner_user_id: parentRecordOwnerUserId, parent_record_uid: parentRecordUid, limit: 50,
          ...(privateAfter ? { after: privateAfter, version: privateVersion } : {}),
        }, session, signal)
        privateTotal = Math.max(0, integerLikeValue(page.total)); privateVersion = stringValue(page.version)
        for (const raw of listValue(page.items)) {
          const row = objectValue(raw), record = objectValue(row.record), payload = objectValue(record.payload)
          const snapshot = thoughtReplyFromWire(row.thought_reply)
          if (recordOwnerId(row.record_owner_user_id) !== session.userId || typeof row.record_uid !== 'string'
            || typeof row.private_reply_ref !== 'string' || row.private_reply_ref.length > 4096) continue
          const child = { edge: { child_record_uid: row.record_uid, child_record_owner_user_id: session.userId,
            parent_record_uid: stringValue(row.reply_to_record_uid) || parentRecordUid, thought_reply: row.thought_reply },
            privateReplyRef: row.private_reply_ref, privateThoughtReply: true,
            item: { record, relation: { record_uid: row.record_uid, record_owner_user_id: session.userId,
              sender_user_id: session.userId, attach_at: payload.send_at, rel_uid: row.rel_uid } } }
          // Missing/protected bodies are retained as shells without exposing the frozen target.
          if (snapshot || record.status !== 1) children.set(JSON.stringify(['private', row.record_uid]), child)
        }
        nextPrivate = stringValue(page.next_after)
        if (!nextPrivate) { privateDone = true; break }
        if (visitedPrivate.has(nextPrivate)) throw new ArkmePluginError('extension-pagination-invalid', '私密回复分页未前进，请重试', true, 502)
        visitedPrivate.add(nextPrivate)
        if (options.paginated) break
        privateAfter = nextPrivate
      } while (true)
    } catch (error) {
      if (!(error instanceof ArkmePluginError && [404, 405, 501].includes(error.upstreamStatus ?? error.httpStatus))) throw error
      privateDone = true
    }
    if (nextPublic || nextPrivate) {
      const encoded = encodeOpaqueJson({ scope, publicMode, ...(nextPublic ? { after: nextPublic } : {}), publicDone,
        publicTotal: total, privateAfter: nextPrivate, privateVersion, privateDone, privateTotal, privateSupported,
        ...(truncated ? { truncated: true } : {}) })
      const signature = createHmac('sha256', await host.runtime.stateStore.uniqueCode()).update(encoded).digest('base64url')
      nextCursor = `arkme-extension-page-v1.${encoded}.${signature}`
    }
    total += privateTotal
    const projections: ArkmeExtensionMediaProjection[] = []
    for (const child of children.values()) {
      signal?.throwIfAborted()
      const extension = chatExtensionTreeItemFromData(child, parentRecordUid)
      if (extension === undefined) continue
      const childItem = objectValue(objectValue(child).item)
      const relation = objectValue(childItem.relation)
      const record = objectValue(childItem.record)
      const payload = objectValue(record.payload)
      const mentions = await host.timelineMentionTargets(record, payload, session.userId, chatSessionUid)
      const senderUserId = integerLikeValue(relation.sender_user_id ?? relation.senderUserId)
      const humanSender = senderUserId > 0 && !timelineSenderIsBot(relation)
      const senderMemberRef = humanSender
        ? await host.sealChatMemberRef(session.userId, chatSessionUid, senderUserId) : undefined
      const rawExtensionAvatarSnapshot = firstHistoricalAvatarSnapshotRef(
        extension.senderAvatarUrl,
        objectValue(payload.sender_snapshot).avatar,
        payload.avatar,
      )
      const extensionAvatarRef = humanSender
        ? (
          (rawExtensionAvatarSnapshot !== ''
            ? await host.profile.sealHistoricalAvatarRef(session.userId, senderUserId, rawExtensionAvatarSnapshot).catch(() => undefined)
            : undefined)
          ?? await host.profile.sealProfileImageRef(session.userId, senderUserId).catch(() => undefined)
        )
        : undefined
      projections.push({
        extension: {
          ...extension,
          ...(objectValue(child).privateThoughtReply === true ? { privateThoughtReply: true, privateThoughtReplyRef: stringValue(objectValue(child).privateReplyRef) } : {}),
          ...(mentions === undefined ? {} : { mentions }),
          ...(senderMemberRef === undefined ? {} : { senderMemberRef }),
          ...(humanSender ? { senderIsMe: senderUserId === session.userId } : {}),
          ...(extensionAvatarRef === undefined ? {} : { senderAvatarUrl: extensionAvatarRef }),
        },
        mediaRecord: chatExtensionMediaRecord(child, extension.recordUid),
      })
    }
    const extensions = (await host.hydrateExtensionMedia(projections, session, signal))
      .sort((left, right) => right.sendAtMillis - left.sendAtMillis)
    const extensionCount = Math.max(total, extensions.length)
    return extensionCount <= 0 && !nextCursor ? undefined : { extensionCount, extensions, ...(nextCursor ? { nextCursor } : {}), ...(truncated ? { truncated: true } : {}) }
  }

/** Personal and topic notes share the record-owned tree, including replies outside the original topic. */
export async function ownedRecordParentFromTree(host: TopicAndExtensionsHost, data: unknown, recordUid: string, session: ArkmeSessionCredentials, signal?: AbortSignal): Promise<ArkmeTimelineExtensionParent | undefined> {
    const parent = projectOwnedRecordParent(data, recordUid)
    if (parent === undefined) return undefined
    const tree = objectValue(data)
    const edge = listValue(tree.edges).map(objectValue).find(edge => stringValue(edge.child_record_uid) === recordUid && stringValue(edge.parent_record_uid) === parent.recordUid && (edge.status === undefined || numberValue(edge.status) === 1))
    const quoteProjection = projectedMessageQuote(edge?.quote_reply ?? tree.quote_reply, edge?.quote_reply_state ?? tree.quote_reply_state)
    const owner = recordOwnerId(parent.record.owner_user_id)
    if (parent.protectedContent || (owner !== 0 && owner !== session.userId)
      || arkmePrivacyLockedRecord(parent.record)
      || (host.privacy !== undefined && (await host.privacy.lockedRecordUids(session, signal)).has(parent.recordUid))) {
      return { itemUid: parent.recordUid, senderName: '', title: '', textContent: '该延展源暂不可用', ...(quoteProjection.quoteState === undefined ? {} : { quoteState: 'unavailable' as const }) }
    }
    if (quoteProjection.quoteState === 'unavailable') return { itemUid: parent.recordUid, senderName: '', title: '', textContent: '', ...quoteProjection }
    const hydration = await host.media.hydrateRecordMediaPage([parent.record], session, signal)
    const item = host.record.recordTimelineItemFromRaw(parent.record, session.userId, {
      displayItems: hydration.displayItemsByRecordUid.get(parent.recordUid) ?? [],
      mediaUnavailable: hydration.unavailableRecordUids.has(parent.recordUid),
    })
    return { ...quoteProjection, itemUid: parent.recordUid, senderName: item.selfRole?.name ?? item.senderName, title: item.title,
      textContent: item.textContent, textFormat: item.textFormat ?? 'plain', sendAtMillis: item.sendAtMillis,
      ...(owner === 0 ? {} : { recordOwnerUserId: owner }),
      ...(item.contentBlocks === undefined ? {} : { contentBlocks: item.contentBlocks }) }
  }

/** Lightweight visible-row enrichment; never reads an entire topic before showing it. */
export async function sourceMessageExtensionParent(host: TopicAndExtensionsHost, sourceRef: string, actionRef: string, options: { signal?: AbortSignal } = {}) {
    const session = await host.runtime.requireSession()
    const source = await host.source.openSourceRef(sourceRef.trim(), session.userId)
    const reference = await host.openMessageActionRef(actionRef, session.userId, source)
    if (reference.sourceKind !== 'record' || !['send_to_self', 'default_category', 'topic'].includes(source.kind)) {
      throw new ArkmePluginError('record-extension-source-invalid', '当前来源不支持读取个人延展源', false, 403)
    }
    const data = await host.runtime.authenticatedPost<Record<string, unknown>>(
      '/api/v1/records/extensions/tree', { record_uid: reference.recordUid }, session, options.signal,
      { lane: 'background-read', key: `record-extension-parent:${reference.recordUid}`, cacheMs: 5_000, failureCooldownMs: 2_000 },
    )
    const extensionParent = await ownedRecordParentFromTree(host, data, reference.recordUid, session, options.signal)
    return { recordUid: reference.recordUid, ...(extensionParent === undefined ? {} : { extensionParent }) }
  }

export async function loadOwnedRecordExtensions(host: TopicAndExtensionsHost, recordUid: string, session: ArkmeSessionCredentials, signal?: AbortSignal): Promise<(ArkmeMessageCopyLinkRecordContext & { extensionParent?: ArkmeTimelineExtensionParent }) | undefined> {
    const data = await host.runtime.authenticatedPost<Record<string, unknown>>(
      '/api/v1/records/extensions/tree',
      { record_uid: recordUid },
      session,
      signal,
      { lane: 'interactive-read', bypassCache: true },
    )
    const nodes = projectOwnedRecordExtensions(data, recordUid)
    const extensionParent = await ownedRecordParentFromTree(host, data, recordUid, session, signal)
    if (nodes.length === 0) return extensionParent === undefined ? undefined : { extensionCount: 0, extensions: [], extensionParent }
    const readable = nodes.filter(node => !node.protectedContent)
    const hydration = await host.media.hydrateRecordMediaPage(readable.map(node => node.record), session, signal)
    const extensions: ArkmeMessageCopyLinkExtensionItem[] = nodes.map(node => {
      if (node.protectedContent) return {
        protectedContent: true,
        recordUid: node.recordUid,
        parentRecordUid: node.parentRecordUid,
        level: node.level,
        sourceKind: 'record_extension',
        senderDisplayName: '已保护',
        title: '',
        textContent: '该延展内容受隐私保护',
        sendAtMillis: node.createdAtMillis,
        templateKind: 1,
        displayKind: 0,
        officialMark: 0,
        mediaItems: [],
      }
      const recordUid = node.recordUid
      const item = host.record.recordTimelineItemFromRaw(node.record, session.userId, {
        displayItems: hydration.displayItemsByRecordUid.get(recordUid) ?? [],
        mediaUnavailable: hydration.unavailableRecordUids.has(recordUid),
      })
      const contentBlocks = item.contentBlocks ?? []
      const record = objectValue(node.record)
      const recordOwnerUserId = recordOwnerId(record.owner_user_id ?? record.creator_user_id)
      return {
        recordUid,
        parentRecordUid: node.parentRecordUid,
 ...(thoughtReplyFromWire(listValue(data.edges).map(objectValue).find(edge => edge.child_record_uid === recordUid)?.thought_reply) ? { thoughtReply: thoughtReplyFromWire(listValue(data.edges).map(objectValue).find(edge => edge.child_record_uid === recordUid)?.thought_reply)! } : {}),
        ...(recordOwnerUserId === 0 ? {} : { recordOwnerUserId }),
        level: node.level,
        sourceKind: 'record_extension',
        senderDisplayName: item.senderName,
        ...(item.senderNameSnapshot === true ? { senderNameSnapshot: true } : {}),
        ...(item.avatarRef === undefined ? {} : { senderAvatarUrl: item.avatarRef }),
        title: item.title,
        textContent: item.textContent || (item.title.trim() === '' && contentBlocks.length === 0 ? '该延展内容暂不可用' : ''),
        textFormat: item.textFormat ?? 'plain',
        sendAtMillis: item.sendAtMillis > 0 ? item.sendAtMillis : node.createdAtMillis,
        templateKind: item.templateKind ?? 1,
        displayKind: item.displayKind ?? 0,
        officialMark: 0,
        mediaItems: contentBlocks.map(block => ({
          fileKind: block.kind === 'image' ? 1 : block.kind === 'audio' ? 2 : block.kind === 'video' ? 3 : 4,
          fileName: block.fileName,
          size: block.size,
        })),
        contentBlocks,
        ...(item.mediaUnavailable === true ? { mediaUnavailable: true } : {}),
      }
    })
    extensions.sort((left, right) => right.sendAtMillis - left.sendAtMillis)
    return { extensionCount: extensions.length, extensions, ...(extensionParent === undefined ? {} : { extensionParent }) }
  }

export async function excerptOccurrence(host: TopicAndExtensionsHost, sourceRef:string, actionRef:string, recordUid:string, signal?:AbortSignal) {
    const session=await host.runtime.requireSession(),target=await host.recordEditHistoryTarget(sourceRef,actionRef)
    if(target.recordUid!==recordUid)throw new ArkmePluginError('excerpt-source-unavailable','摘录身份不匹配',false,404)
    if(target.kind==='owned')return (await host.record.personalRecordDetail(recordUid,signal)).localSelfQuote
    const raw=objectValue(await host.runtime.authenticatedChatPost('/api/v1/chats/records/detail',{chat_session_uid:target.chatSessionUid,rel_uid:target.relationUid,record_uid:recordUid,record_owner_user_id:target.recordOwnerUserId},session,signal,{bypassCache:true,cacheMs:0,lane:'interactive-read'}))
    const item=objectValue(raw.item),relation=objectValue(item.relation),record=objectValue(item.record),core=objectValue(record.payload)
    if(relation.rel_uid!==target.relationUid||core.record_uid!==recordUid||String(core.owner_user_id)!==String(target.recordOwnerUserId)||Number(record.status??core.status)!==1||Number(core.content_access_state??record.content_access_state)!==1)throw new ArkmePluginError('excerpt-source-unavailable','摘录已失效或无权查看',false,404)
    return recordExcerptPresentation(objectValue(core.content_payload).excerpt,stringValue(core.text_content))
  }

export async function recordEditHistoryTarget(host: TopicAndExtensionsHost, sourceRef: string, messageActionRef: string): Promise<RecordEditHistoryTarget> {
    const session = await host.runtime.requireSession()
    const source = await host.source.openSourceRef(sourceRef.trim(), session.userId)
    const reference = await host.openMessageActionRef(messageActionRef, session.userId, source)
    const identity = { viewerUserId: session.userId, recordUid: reference.recordUid }
    return reference.sourceKind === 'record' ? { ...identity, kind: 'owned' }
      : { ...identity, kind: 'chat', chatSessionUid: reference.chatSessionUid, relationUid: reference.relationUid, recordOwnerUserId: reference.recordOwnerUserId, ...(source.groupDelegation ? {chatAccessRef: source.groupDelegation.accessRef,audienceKey:await host.source.sourceScopeKey(source)} : {}) }
  }

export async function resolveTopicRecordArchiveTarget(host: TopicAndExtensionsHost, sourceRef: string, messageActionRef: string): Promise<{ viewerUserId: number; topicUid: string; recordUid: string; archiveRevision?: number }> {
    const session = await host.runtime.requireSession()
    const source = await host.source.openSourceRef(sourceRef.trim(), session.userId)
    if (source.kind !== 'topic') {
      throw new ArkmePluginError('archive-target-invalid', '仅支持个人主题内的快记归档', false, 400)
    }
    const reference = await host.openMessageActionRef(messageActionRef, session.userId, source)
    if (reference.sourceKind !== 'record' || reference.recordOwnerUserId !== session.userId || !reference.recordUid) {
      throw new ArkmePluginError('record-archive-unavailable', '这条快记暂不能归档', false, 403)
    }
    return {
      viewerUserId: session.userId,
      topicUid: source.ownerRef,
      recordUid: reference.recordUid,
      ...(reference.archiveRevision === undefined ? {} : { archiveRevision: reference.archiveRevision }),
    }
  }

/** Re-checks live topic/record privacy, ownership, and personal-topic eligibility before archive writes. */
export async function verifyTopicRecordArchivePolicy(host: TopicAndExtensionsHost, input: {
    session: ArkmeSessionCredentials
    topicUid: string
    recordUid: string
    action: 'archive' | 'unarchive'
    signal?: AbortSignal
  }): Promise<{ policyTopicUids: string[] }> {
    const topicUid = input.topicUid.trim()
    const recordUid = input.recordUid.trim()
    if (!topicUid || !recordUid) {
      throw new ArkmePluginError('archive-contract-invalid', '归档数据无效，请刷新后重试', false, 502)
    }
    const [topicMeta, recordRaw] = await Promise.all([
      readTopicMetadata(host.runtime, input.session, topicUid, input.signal, { bypassCache: true }),
      host.runtime.authenticatedPost<Record<string, unknown>>(
        '/api/v1/records/detail',
        { record_uid: recordUid },
        input.session,
        input.signal,
        { bypassCache: true, cacheMs: 0, lane: 'interactive-read' },
      ),
    ])
    if (topicMeta.privacyState === 2) {
      throw new ArkmePluginError('topic-privacy-locked', '隐私锁主题不能在 Arkme 插件中操作', false, 403)
    }
    if (topicMeta.topicKind !== 1) {
      throw new ArkmePluginError('archive-target-invalid', '仅支持个人主题内的快记归档', false, 400)
    }
    const core = objectValue(recordRaw.record_core)
    if (stringValue(core.record_uid).trim() !== recordUid || recordOwnerId(core.owner_user_id) !== input.session.userId) {
      throw new ArkmePluginError('record-archive-unavailable', input.action === 'archive' ? '这条快记暂不能归档' : '这条快记暂不能取消归档', false, 409)
    }
    const accessState = numberValue(core.content_access_state ?? recordRaw.content_access_state)
    if (arkmePrivacyLockedRecord(recordRaw) || accessState === 2) {
      throw new ArkmePluginError('record-privacy-locked', '隐私锁快记不能在 Arkme 插件中操作', false, 403)
    }
    if (numberValue(core.status) !== 1 || accessState !== 1 || isDshAgentInputRawRecord(recordRaw)) {
      throw new ArkmePluginError('record-archive-unavailable', input.action === 'archive' ? '这条快记暂不能归档' : '这条快记暂不能取消归档', false, 409)
    }
    const primaryTopicUid = stringValue(objectValue(recordRaw.topic_core).topic_uid).trim()
    const policyTopicUids = [topicUid]
    if (primaryTopicUid !== '' && primaryTopicUid !== topicUid) {
      const primaryMeta = await readTopicMetadata(host.runtime, input.session, primaryTopicUid, input.signal, { bypassCache: true })
      if (primaryMeta.privacyState === 2) {
        throw new ArkmePluginError('topic-privacy-locked', '隐私锁主题不能在 Arkme 插件中操作', false, 403)
      }
      if (primaryMeta.topicKind !== 1) {
        throw new ArkmePluginError('archive-target-invalid', '仅支持个人主题内的快记归档', false, 400)
      }
      policyTopicUids.push(primaryTopicUid)
    }
    return { policyTopicUids }
  }

export async function hydrateArchivedTopicRecords(host: TopicAndExtensionsHost, input: {
    session: ArkmeSessionCredentials
    sourceRef: string
    topicUid: string
    topicTitle: string
    rawRecords: readonly Record<string, unknown>[]
    signal?: AbortSignal
  }): Promise<ArkmeTimelineItem[]> {
    if (input.rawRecords.length === 0) return []
    const [lockedRecordUids, topicHierarchyKey, signingKey] = await Promise.all([
      host.privacy.lockedRecordUids(input.session, input.signal),
      host.source.topicHierarchyKey(input.session.userId, input.topicUid),
      host.runtime.stateStore.uniqueCode(),
    ])
    const visibleRaw: Record<string, unknown>[] = []
    for (const raw of input.rawRecords) {
      const uid = host.record.recordUid(raw)
      if (!uid || isDshAgentInputRawRecord(raw) || arkmePrivacyLockedRecord(raw) || lockedRecordUids.has(uid)) continue
      visibleRaw.push(raw)
    }
    if (visibleRaw.length === 0) return []
    const media = await host.media.hydrateRecordMediaPage(visibleRaw, input.session, input.signal)
    const topicSourcePayload: ArkmeSourceRefPayload = {
      version: 1,
      userId: input.session.userId,
      kind: 'topic',
      ownerRef: input.topicUid,
      displayName: input.topicTitle,
    }
    const items: ArkmeTimelineItem[] = []
    for (const raw of visibleRaw) {
      const recordUid = host.record.recordUid(raw)
      const displayItems = media.displayItemsByRecordUid.get(recordUid)
      const base = host.record.recordTimelineItemFromRaw(raw, input.session.userId, {
        ...(displayItems === undefined ? {} : { displayItems }),
        isMe: true,
        selfTopic: {
          topicHierarchyKey,
          sourceRef: input.sourceRef,
          title: input.topicTitle,
        },
        mediaUnavailable: media.unavailableRecordUids.has(recordUid),
      })
      if (base.itemUid === '') continue
      if (base.forwardRecords !== undefined) await host.record.hydrateForwardAvatars(raw, input.session.userId, base)
      items.push(host.withRecordMessageActionRef(topicSourcePayload, base, input.session.userId, signingKey))
    }
    host.hydrateTimelineExtensionParents(items)
    return items
  }

export async function sourceMessageExtensionCapabilities(host: TopicAndExtensionsHost, sourceRef: string, signal?: AbortSignal) {
    const session = await host.runtime.requireSession()
    const source = await host.source.openSourceRef(sourceRef.trim(), session.userId)
    const chat = source.kind === 'private_chat' || source.kind === 'group_chat'
    if (!chat && !['send_to_self', 'default_category', 'topic'].includes(source.kind)) return quoteCapabilitiesFromWire(undefined)
    try {
      const data = chat
        ? await sourceChatPost<Record<string, unknown>>(host, source,'/api/v1/chats/extensions/capabilities', { chat_session_uid: source.ownerRef }, session, signal)
        : await host.runtime.authenticatedPost<Record<string, unknown>>('/api/v1/records/extensions/capabilities', source.kind === 'topic' ? { topic_uid: source.ownerRef } : {}, session, signal)
      return quoteCapabilitiesFromWire(objectValue(data).quote_reply)
    } catch (error) {
      if (error instanceof ArkmePluginError && [404, 405, 501].includes(error.upstreamStatus ?? error.httpStatus)) return quoteCapabilitiesFromWire(undefined)
      throw error
    }
  }

export async function requireThoughtReplyCapability(host: TopicAndExtensionsHost, sourceRef: string, signal?: AbortSignal) {
    const session = await host.runtime.requireSession()
    const source = await host.source.openSourceRef(sourceRef.trim(), session.userId)
    const chat = source.kind === 'private_chat' || source.kind === 'group_chat'
    if (!chat && !['send_to_self', 'default_category', 'topic'].includes(source.kind)) throw new ArkmePluginError('thought-reply-unavailable', '此处暂不支持回复 Arko，内容已保留', false, 409)
    const data = chat
      ? await sourceChatPost<Record<string, unknown>>(host, source,'/api/v1/chats/extensions/capabilities', { chat_session_uid: source.ownerRef }, session, signal)
      : await host.runtime.authenticatedPost<Record<string, unknown>>('/api/v1/records/extensions/capabilities', source.kind === 'topic' ? { topic_uid: source.ownerRef } : {}, session, signal)
    const capability = objectValue(data.thought_reply)
    if (capability.enabled !== true || capability.protocol_version !== 1 || (chat && capability.private_overlay !== true)) throw new ArkmePluginError('thought-reply-unavailable', 'Arko 回复尚待服务端接通，内容已保留', false, 409)
  }

export async function validateQuoteReply(host: TopicAndExtensionsHost, sourceRef: string, messageActionRef: string, value: unknown, signal?: AbortSignal) {
    const quote = readMessageQuote(value)
    if (!quote) throw new ArkmePluginError('message-quote-invalid', '引用信息无效，请重新选择原文', false)
    const capability = await host.sourceMessageExtensionCapabilities(sourceRef, signal)
    if (!capability.supported) throw new ArkmePluginError('message-quote-unavailable', '局部回复尚待服务端接通，引用和正文已保留', false, 409)
    if (quote.text.length > capability.maxQuoteLength) throw new ArkmePluginError('message-quote-too-long', `引用最多 ${capability.maxQuoteLength} 个字符，请缩小选区`, false)
    const session = await host.runtime.requireSession()
    const source = await host.source.openSourceRef(sourceRef.trim(), session.userId)
    const reference = await host.openMessageActionRef(messageActionRef, session.userId, source)
    // The signed snapshot prevents a caller attaching arbitrary text to somebody else's message.
    const snapshot = { title: reference.title, textContent: reference.textContent, textFormat: reference.textFormat ?? 'plain' }
    if (createHash('sha256').update(quoteSourceContent(snapshot)).digest('hex') !== quote.sourceDigest
      || !quoteMatchesCanonical(quote, quoteCanonicalText(snapshot))) {
      throw new ArkmePluginError('message-quote-source-changed', '引用与原文不一致，请打开原消息重新选择；回复正文已保留', false, 409)
    }
    return quote
  }

export async function sourceMessageExtensionSummaries(host: TopicAndExtensionsHost, sourceRef: string, actionRefs: readonly string[], signal?: AbortSignal) {
    if (actionRefs.length < 1 || actionRefs.length > 40 || new Set(actionRefs).size !== actionRefs.length)
      throw new ArkmePluginError('extension-summary-targets-invalid', '评论汇总目标无效', false, 400)
    return host.runtime.runCompositeOwnerRead('source.message-extension.summaries', { sourceRef, actionRefs: [...actionRefs] }, async readSignal => {
      const session = await host.runtime.requireSession()
      const source = await host.source.openSourceRef(sourceRef.trim(), session.userId)
      if (source.kind !== 'private_chat' && source.kind !== 'group_chat')
        throw new ArkmePluginError('extension-summary-source-invalid', '此来源不是聊天消息', false, 400)
      const targets = [], refs: string[] = [], mapping: number[] = [], indices = new Map<string, number>()
      for (const ref of actionRefs) {
        const opened = await host.openMessageActionRef(ref, session.userId, source)
        if (opened.chatSessionUid !== source.ownerRef || !opened.relationUid || !opened.sourceSequence)
          throw new ArkmePluginError('extension-summary-occurrence-invalid', '消息来源已变化，请刷新', true, 409)
        const target = { record_owner_user_id: recordOwnerId(opened.recordOwnerUserId), record_uid: opened.recordUid,
          relation_uid: opened.relationUid, sequence: opened.sourceSequence }
        // List/detail snapshots can have different signatures for the same occurrence.
        const key = JSON.stringify(target)
        let index = indices.get(key)
        if (index === undefined) { index = targets.length; indices.set(key, index); targets.push(target); refs.push(ref) }
        mapping.push(index)
      }
      const data = await sourceChatPost<unknown>(host, source, '/api/v1/chats/extensions/summaries/batch',
        { chat_session_uid: source.ownerRef, targets }, session, readSignal)
      const summaries = new Map(readExtensionSummaryBatch(data, refs).map(row => [row.actionRef, row.summary]))
      return actionRefs.map((actionRef, index) => ({ actionRef, summary: summaries.get(refs[mapping[index]!]!)! }))
    }, signal)
  }

export async function sourceMessageExtensionContext(host: TopicAndExtensionsHost, sourceRef: string, messageActionRef: string, options: { signal?: AbortSignal; paginated?: boolean; pageCursor?: string; parentRecordUid?: string } = {}): Promise<ArkmeSourceMessageExtensionContext> {
    const session = await host.runtime.requireSession()
    const source = await host.source.openSourceRef(sourceRef.trim(), session.userId)
    const reference = await host.openMessageActionRef(messageActionRef, session.userId, source)
    const recordContext = source.kind === 'private_chat' || source.kind === 'group_chat'
      ? await loadChatMessageExtensions(host, source, reference, session, options.signal, options)
      : await loadOwnedRecordExtensions(host, reference.recordUid, session, options.signal)
    return {
      parentRecordUid: reference.recordUid,
      extensionCount: recordContext?.extensionCount ?? 0,
      extensions: recordContext?.extensions ?? [],
      ...(recordContext?.truncated ? { truncated: true } : {}),
      ...(recordContext && 'nextCursor' in recordContext && recordContext.nextCursor ? { nextCursor: String(recordContext.nextCursor) } : {}),
      ...(recordContext !== undefined && 'extensionParent' in recordContext
        ? { extensionParent: recordContext.extensionParent as ArkmeTimelineExtensionParent } : {}),
    }
  }

export async function cachedExtensionSenderProfile(host: TopicAndExtensionsHost, session: ArkmeSessionCredentials): Promise<{
    displayName: string
    avatarRef: string
    stableAvatar: string | undefined
    senderSnapshot: { avatar?: string; nickname?: string } | undefined
  }> {
    if (typeof host.profile.cachedProfileForSend === 'function') {
      const cached = await host.profile.cachedProfileForSend(session.userId)
      const senderSnapshot = currentProfileRecordSnapshot(cached)
      const stableAvatar = senderSnapshot?.avatar
      return {
        displayName: cached?.nickname.trim() || cached?.displayName.trim() || '我',
        avatarRef: cached?.avatarRef.trim() ?? '',
        stableAvatar: stableAvatar && stableAvatar !== '' ? stableAvatar : undefined,
        senderSnapshot,
      }
    }
    const profileSnapshot = await host.profile.refreshProfile()
    const profile = profileSnapshot.profile
    if (profile === null) throw new ArkmePluginError('profile-unavailable', '无法读取当前 Arkme 账号资料', true, 400, { writeOutcome: 'not_written' })
    const senderSnapshot = currentProfileRecordSnapshot(profile)
    const stableAvatar = senderSnapshot?.avatar
    return {
      displayName: profile.nickname.trim() || profile.displayName.trim() || '我',
      avatarRef: profile.avatarRef.trim(),
      stableAvatar: stableAvatar && stableAvatar !== '' ? stableAvatar : undefined,
      senderSnapshot,
    }
  }

export async function reconcileUncertainChatExtensionCreate(host: TopicAndExtensionsHost, source: ArkmeSourceRefPayload, chatSessionUid: string, parentRecordUid: string, recordUid: string, relationUid: string, selectedRepresentation: Record<string, unknown> | undefined, options: {
      speakAsPersonal?: boolean
      thoughtReplyRef?: string
      privateThoughtReplyRef?: string
      signal?: AbortSignal
    }, session: ArkmeSessionCredentials, originalError: ArkmePluginError): Promise<Record<string, unknown> | undefined> {
    if (options.signal?.aborted) return undefined
    const receiptTimeout = AbortSignal.timeout(5_000)
    const receiptSignal = options.signal ? AbortSignal.any([options.signal, receiptTimeout]) : receiptTimeout
    const { useDelegation, speakAsPersonal } = resolveDelegatedSendMode(source, selectedRepresentation, options.speakAsPersonal)
    const receiptOptions: ArkmeRemoteRequestOptions & { refreshOnUnauthorized?: boolean } = {
      lane: 'interactive-read',
      bypassCache: true,
      cacheMs: 0,
      requestTimeoutMs: 5_000,
      refreshOnUnauthorized: false,
      ...(useDelegation || speakAsPersonal ? source.groupDelegation ? { chatAccessRef: source.groupDelegation.accessRef } : {} : {}),
    }
    let receipt: Record<string, unknown>
    try {
      receipt = await host.runtime.authenticatedChatPost<Record<string, unknown>>(
        '/api/v1/chats/records/receipt/get',
        { chat_session_uid: chatSessionUid, record_uid: recordUid, rel_uid: relationUid },
        session,
        receiptSignal,
        receiptOptions,
      )
    } catch {
      return undefined
    }
    const receiptSessionUid = stringValue(receipt.chat_session_uid).trim()
    const receiptRecordUid = stringValue(receipt.record_uid).trim()
    const receiptRelationUid = stringValue(receipt.rel_uid).trim()
    if (receiptSessionUid !== chatSessionUid || receiptRecordUid !== recordUid || receiptRelationUid !== relationUid) {
      return undefined
    }
    if (receipt.accepted === false) {
      throw new ArkmePluginError(
        originalError.code,
        originalError.message,
        originalError.retryable,
        originalError.httpStatus,
        {
          cause: originalError,
          writeOutcome: 'not_written',
          ...(originalError.upstreamStatus === undefined ? {} : { upstreamStatus: originalError.upstreamStatus }),
          ...(originalError.retryAfterMillis === undefined ? {} : { retryAfterMillis: originalError.retryAfterMillis }),
        },
      )
    }
    if (receipt.accepted !== true) return undefined
    if (options.thoughtReplyRef || options.privateThoughtReplyRef) return undefined
    const sequence = numberValue(receipt.seq)
    if (sequence <= 0) return undefined
    const edge = objectValue(receipt.extension_edge)
    const confirmedParentUid = stringValue(edge.parent_record_uid).trim()
    if (confirmedParentUid === '' || confirmedParentUid !== parentRecordUid) return undefined
    const expected = useDelegation ? bindGroupSourceRepresentation(source, selectedRepresentation) : selectedRepresentation
    const actual = objectValue(receipt.representation)
    const repMatches = expected
      ? Object.entries(expected).every(([key, value]) => actual[key] === value)
      : receipt.representation === undefined || receipt.representation === null
    if (!repMatches) return undefined
    try {
      await new GroupRepresentationCodec(host.runtime).snapshot(receipt.representation, session.userId)
    } catch {
      return undefined
    }
    return {
      child_record_uid: recordUid,
      seq: sequence,
      accepted: true,
      representation: receipt.representation,
      reply_to_record_uid: confirmedParentUid,
    }
  }

export async function extendSourceMessage(host: TopicAndExtensionsHost, sourceRef: string, messageActionRef: string, textContent: string, recordUid: string, assets: readonly ArkmeUploadedAsset[] = [], options: { relationUid?: string; parentRecordUid?: string; thoughtReplyRef?: string; privateThoughtReplyRef?: string; quote?: ArkmeMessageQuote; signal?: AbortSignal } & Pick<ArkmeRichSendInput, 'textFormat' | 'humanMentions' | 'botMentions' | 'teamMentions' | 'representation' | 'speakAsPersonal' | 'sendAtMillis'> = {}): Promise<ArkmeSourceMessageExtendResult> {
    requireFrozenTeamSendTime(options)
    if (options.textFormat === 'markdown' && host.runtime.config.markdownQuickNotesEnabled !== true) throw new ArkmePluginError('markdown-send-disabled', 'Markdown 发送尚未开放，请稍后重试', false, 403)
    const normalizedUid = recordUid.trim()
    const normalizedText = options.textFormat === 'markdown' ? textContent : textContent.trim()
    if (!RECORD_UID_PATTERN.test(normalizedUid)) {
      throw new ArkmePluginError('record-uid-invalid', '写入标识无效，请重试', false)
    }
    if (normalizedText === '' && assets.length === 0) {
      throw new ArkmePluginError('record-text-empty', '请输入延展内容或添加附件', false)
    }
    if (normalizedText.length > host.runtime.config.maxTextLength || assets.length > 9) {
      throw new ArkmePluginError('record-file-assets-invalid', '延展内容过长或附件数量超限', false)
    }
    const session = await host.runtime.requireSession().catch(error => {
      throw withNotWrittenOutcome(error)
    })
    const source = await host.source.openSourceRef(sourceRef.trim(), session.userId)
    const rootReference = await host.openMessageActionRef(messageActionRef, session.userId, source)
    if (options.privateThoughtReplyRef && source.kind !== 'private_chat' && source.kind !== 'group_chat') throw new ArkmePluginError('thought-reply-target-invalid','私密回复目标与当前对话不匹配',false,400)
    if (options.quote !== undefined) {
      if (options.parentRecordUid && options.parentRecordUid !== rootReference.recordUid) throw new ArkmePluginError('message-quote-target-invalid', '请直接选择要回复的原消息', false)
      try {
        await host.validateQuoteReply(sourceRef, messageActionRef, options.quote, options.signal)
      } catch (error) {
        throw withNotWrittenOutcome(error)
      }
    }
    if (options.thoughtReplyRef || options.privateThoughtReplyRef) {
 if (options.quote || (options.thoughtReplyRef && options.privateThoughtReplyRef) || (options.thoughtReplyRef?.length ?? 0)>4096 || (options.privateThoughtReplyRef?.length ?? 0)>4096) throw new ArkmePluginError('thought-reply-target-invalid','回复目标无效，请重新选择',false,400)
      try {
        await host.requireThoughtReplyCapability(sourceRef, options.signal)
      } catch (error) {
        throw withNotWrittenOutcome(error)
      }
 }
 const requestedParentRecordUid = options.thoughtReplyRef || options.privateThoughtReplyRef ? '' : options.parentRecordUid?.trim() ?? ''
    let reference = rootReference
    let extensionLevel = 2
    if (requestedParentRecordUid !== '' && requestedParentRecordUid !== rootReference.recordUid) {
      const rootContext = await (source.kind === 'private_chat' || source.kind === 'group_chat'
        ? loadChatMessageExtensions(host, source, rootReference, session, options.signal, { parentRecordUid: requestedParentRecordUid })
        : loadOwnedRecordExtensions(host, rootReference.recordUid, session, options.signal)
      ).catch(error => { throw withNotWrittenOutcome(error) })
      const target = rootContext?.extensions.find(extension => extension.recordUid === requestedParentRecordUid)
      if (target === undefined) {
        throw new ArkmePluginError('source-message-extension-target-invalid', '延展目标已变化，请刷新后重试', true, 409, { writeOutcome: 'not_written' })
      }
      const recordOwnerUserId = recordOwnerId(target.recordOwnerUserId)
      if (recordOwnerUserId === 0) {
        throw new ArkmePluginError('source-message-extension-target-owner-missing', '无法确认延展目标作者，请刷新后重试', true, 409, { writeOutcome: 'not_written' })
      }
      reference = {
        ...rootReference,
        recordUid: target.recordUid,
        recordOwnerUserId,
        senderUserId: recordOwnerUserId,
        senderName: target.senderDisplayName,
        title: target.title,
        textContent: target.textContent,
        sendAtMillis: target.sendAtMillis,
        templateKind: target.templateKind,
        displayKind: target.displayKind,
      }
      extensionLevel = Math.max(3, target.level + 1)
    }
    if (source.kind === 'private_chat' || source.kind === 'group_chat') {
      const relationUid = options.relationUid?.trim() || randomUUID()
      if (!RECORD_UID_PATTERN.test(relationUid)) {
        throw new ArkmePluginError('relation-uid-invalid', '发送关系标识无效，请重试', false)
      }
      const senderProfile = await cachedExtensionSenderProfile(host, session).catch(error => {
        throw withNotWrittenOutcome(error)
      })
      const sendAtMillis = options.sendAtMillis ?? Date.now()
      const hashTags = options.textFormat === 'markdown' ? arkmeMarkdownHashTagRanges(normalizedText).map(tag => ({ tag: tag.tag, start_index: tag.startIndex, length: tag.length })) : arkmeHashTagPayload(normalizedText)
      const contentPayload = options.textFormat === undefined && assets.length === 0 && hashTags.length === 0 && !(options.humanMentions?.length || options.botMentions?.length || options.teamMentions?.length) ? undefined : {
        payload_kind: assets.length === 0 ? 1 : 2,
        ...(options.textFormat === undefined ? {} : { text_format: options.textFormat }),
        schema_version: 1,
        text_state: normalizedText === '' ? 3 : 1,
        ...(hashTags.length === 0 ? {} : { hash_tags: hashTags }),
        ...(assets.length === 0 ? {} : {
          media_refs: assets.map((asset, index) => ({
            file_asset_uid: asset.fileAssetUid,
            content_file_role: 1,
            render_role: 1,
            sort_order: index,
            file_name: asset.fileName,
            file_kind: asset.fileKind,
            mime_type: asset.mimeType,
            size: asset.size,
          })),
        }),
      }
      if (contentPayload !== undefined && (options.humanMentions?.length || options.botMentions?.length || options.teamMentions?.length)) {
        try {
          const evidence = await host.mentionContentPayload(source, textContent, normalizedText, options.humanMentions ?? [], options.botMentions ?? [], session, options.signal, options.textFormat,options.teamMentions)
          if (evidence.mention_metadata !== undefined) {
            Object.assign(contentPayload, { mention_metadata: evidence.mention_metadata })
          }
        } catch (error) {
          throw withNotWrittenOutcome(error)
        }
      }
      const selectedRepresentation = options.representation === undefined
        ? undefined
        : await new GroupRepresentationCodec(host.runtime).selection(options.representation, session.userId).catch(error => {
          throw withNotWrittenOutcome(error)
        })
      const createBody: Record<string, unknown> = {
        chat_session_uid: reference.chatSessionUid,
        parent_record_owner_user_id: reference.recordOwnerUserId,
        parent_record_uid: reference.recordUid,
 ...(options.thoughtReplyRef ? { thought_reply_ref: options.thoughtReplyRef } : {}),
 ...(options.privateThoughtReplyRef ? { private_thought_reply_ref: options.privateThoughtReplyRef } : {}),
        ...(options.quote === undefined ? {} : { quote_reply: options.quote, quote_reply_source: { relation_uid: reference.relationUid, sequence: reference.sourceSequence } }),
        ...(selectedRepresentation === undefined ? {} : { representation: selectedRepresentation }),
        child_record_uid: normalizedUid,
        child_rel_uid: relationUid,
        template_kind: assets.length === 0 ? 1 : 2,
        ...(senderProfile.stableAvatar ? { sender_avatar_url: senderProfile.stableAvatar } : {}),
        text_content: normalizedText,
        ...(contentPayload === undefined ? {} : { content_payload: contentPayload }),
        create_at: sendAtMillis,
      }
      const createOptions = { trackWriteOutcome: true, ...(options.speakAsPersonal === true ? { speakAsPersonal: true } : {}) }
      let data: Record<string, unknown>
      try {
        data = await withParentAuditPendingRetry(host, 
          () => sourceMessageCreation<Record<string, unknown>>(host, 
            source,
            '/api/v1/chats/extensions/children/create',
            createBody,
            session,
            options.signal,
            createOptions,
          ),
          session,
          options.signal,
        )
      } catch (error) {
        if (isChatExtensionParentNotFoundError(error)) {
          throw new ArkmePluginError('source-message-extension-target-invalid', '延展目标已变化，请刷新后重试', false, 409)
        }
        if (error instanceof ArkmePluginError && error.writeOutcomeUnknown === true && !options.signal?.aborted) {
          const confirmed = await reconcileUncertainChatExtensionCreate(host, 
            source,
            reference.chatSessionUid,
            reference.recordUid,
            normalizedUid,
            relationUid,
            selectedRepresentation,
            options,
            session,
            error,
          )
          if (confirmed !== undefined) {
            data = confirmed
          } else {
            throw error
          }
        } else {
          throw error
        }
      }
      const createdRecordUid = stringValue(data.child_record_uid).trim() || normalizedUid
      const sequence = numberValue(data.seq)
      if (!source.groupDelegation) host.realtime.scheduleChatSessionProjection(reference.chatSessionUid, sequence)
      if ((options.quote !== undefined || options.representation !== undefined || options.thoughtReplyRef || options.privateThoughtReplyRef) && data.accepted !== true) {
        throw new ArkmePluginError('message-quote-receipt-missing', '消息提交结果需要核对：服务端没有确认引用内容，请刷新查看，勿重复发送', true, 502, { writeOutcomeUnknown: true })
      }
      let representation: TeamRepresentationSnapshot | undefined
      try {
        representation = await new GroupRepresentationCodec(host.runtime).snapshot(data.representation, session.userId)
      } catch (error) {
        throw new ArkmePluginError(
          'message-representation-receipt-invalid',
          '消息提交结果需要核对：团队身份回执格式异常，请刷新查看，勿重复发送',
          true,
          502,
          { cause: error, writeOutcomeUnknown: true },
        )
      }
      const extension = await host.hydrateUploadedExtension({
        ...(thoughtReplyFromWire(data.thought_reply) ? { thoughtReply:thoughtReplyFromWire(data.thought_reply)! } : {}),
 ...(data.visibility==='user' && typeof data.private_reply_ref==='string' ? {privateThoughtReply:true,privateThoughtReplyRef:data.private_reply_ref} : {}),
        recordUid: createdRecordUid,
        ...(representation === undefined ? {} : { representation: { name: representation.name, jotmoId: representation.jotmoId, ...(representation.avatarUrl ? { avatarUrl: representation.avatarUrl } : {}) } }),
        parentRecordUid: stringValue(data.reply_to_record_uid) || reference.recordUid,
        recordOwnerUserId: session.userId,
        level: extensionLevel,
        sourceKind: 'record_extension',
        senderDisplayName: senderProfile.displayName,
        ...(senderProfile.avatarRef === '' ? {} : { senderAvatarUrl: senderProfile.avatarRef }),
        title: '',
        textContent: normalizedText,
        textFormat: options.textFormat ?? 'plain',
        sendAtMillis,
        templateKind: assets.length === 0 ? 1 : 2,
        displayKind: 0,
        officialMark: 0,
        mediaItems: assets.map(asset => ({ fileKind: asset.fileKind, fileName: asset.fileName, size: asset.size })),
      }, assets, session, options.signal)
      return {
        ...(thoughtReplyFromWire(data.thought_reply) ? { thoughtReply:thoughtReplyFromWire(data.thought_reply)! } : {}),
 ...(data.visibility==='user' && typeof data.private_reply_ref==='string' ? {privateThoughtReply:true,privateThoughtReplyRef:data.private_reply_ref} : {}),
        recordUid: createdRecordUid,
        ...(representation === undefined ? {} : { representation }),
        parentRecordUid: stringValue(data.reply_to_record_uid) || reference.recordUid,
        relationUid,
        ...(sequence > 0 ? { sequence } : {}),
        status: 1,
        localState: 'synced',
        extension,
      }
    }
    if (source.kind === 'topic') {
      const senderProfile = await cachedExtensionSenderProfile(host, session).catch(error => {
        throw withNotWrittenOutcome(error)
      })
      const senderSnapshot = senderProfile.senderSnapshot
      const sendAtMillis = Date.now()
      const hashTags = options.textFormat === 'markdown' ? arkmeMarkdownHashTagRanges(normalizedText).map(tag => ({ tag: tag.tag, start_index: tag.startIndex, length: tag.length })) : arkmeHashTagPayload(normalizedText)
      const contentPayload = options.textFormat === undefined && assets.length === 0 && hashTags.length === 0 && !(options.humanMentions?.length || options.botMentions?.length || options.teamMentions?.length) ? undefined : {
        payload_kind: assets.length === 0 ? 1 : 2,
        ...(options.textFormat === undefined ? {} : { text_format: options.textFormat }),
        schema_version: 1,
        text_state: normalizedText === '' ? 3 : 1,
        ...(hashTags.length === 0 ? {} : { hash_tags: hashTags }),
        ...(assets.length === 0 ? {} : {
          media_refs: assets.map((asset, index) => ({
            file_asset_uid: asset.fileAssetUid,
            content_file_role: 1,
            render_role: 1,
            sort_order: index,
            file_name: asset.fileName,
            file_kind: asset.fileKind,
            mime_type: asset.mimeType,
            size: asset.size,
          })),
        }),
      }
      if (contentPayload !== undefined && (options.humanMentions?.length || options.botMentions?.length || options.teamMentions?.length)) {
        try {
          const evidence = await host.mentionContentPayload(source, textContent, normalizedText, options.humanMentions ?? [], options.botMentions ?? [], session, options.signal, options.textFormat,options.teamMentions)
          if (evidence.mention_metadata !== undefined) {
            Object.assign(contentPayload, { mention_metadata: evidence.mention_metadata })
          }
        } catch (error) {
          throw withNotWrittenOutcome(error)
        }
      }
      const data = await host.record.createPersonalRecord<Record<string, unknown>>(
        options.thoughtReplyRef ? '/api/v1/topics/records/extensions/thought-replies/create' : '/api/v1/topics/records/extensions/create',
        {
          topic_uid: source.ownerRef,
          ...(options.quote === undefined ? {} : { quote_reply: options.quote }),
          parent_record_uid: reference.recordUid,
 ...(options.thoughtReplyRef ? { thought_reply_ref: options.thoughtReplyRef } : {}),
 ...(options.privateThoughtReplyRef ? { private_thought_reply_ref: options.privateThoughtReplyRef } : {}),
          record_uid: normalizedUid,
          template_kind: assets.length === 0 ? 1 : 2,
          title: '',
          text_content: normalizedText,
          ...(senderSnapshot === undefined ? {} : { sender_snapshot: senderSnapshot }),
          ...(contentPayload === undefined ? {} : { content_payload: contentPayload }),
          send_at: sendAtMillis,
        },
        session,
        options.signal,
        { trackWriteOutcome: true },
      )
      if ((options.quote !== undefined || options.representation !== undefined || options.thoughtReplyRef || options.privateThoughtReplyRef) && data.accepted !== true) {
        throw new ArkmePluginError('message-quote-receipt-missing', '延展提交结果需要核对，请刷新查看，勿重复发送', true, 502, { writeOutcomeUnknown: true })
      }
      const createdRecordUid = stringValue(data.record_uid).trim()
      const createdParentUid = stringValue(data.parent_record_uid).trim()
      const createdTopicUid = stringValue(data.topic_uid).trim()
      const edgeUid = stringValue(data.edge_uid).trim()
      if (createdRecordUid !== normalizedUid || createdParentUid !== reference.recordUid
        || createdTopicUid !== source.ownerRef || edgeUid === '') {
        throw new ArkmePluginError('record-extension-response-invalid', '主题延展写入结果无效，请刷新后重试', true, 502)
      }
      await host.record.syncCreatedRecordTags?.(createdRecordUid, normalizedText, session.userId, options.signal, options.textFormat)
      const relationUid = stringValue(data.rel_uid).trim()
      host.source.invalidateSourceListCache(session.userId, 'send_to_self')
      host.realtime.emitChatClientEvent({
        type: 'projection-invalidated',
        revision: host.realtime.nextChatClientRevision(),
        projection: 'record',
      })
      const extension = await host.hydrateUploadedExtension({
        ...(thoughtReplyFromWire(data.thought_reply) ? { thoughtReply:thoughtReplyFromWire(data.thought_reply)! } : {}),
 ...(data.visibility==='user' && typeof data.private_reply_ref==='string' ? {privateThoughtReply:true,privateThoughtReplyRef:data.private_reply_ref} : {}),
 recordUid: createdRecordUid,
        parentRecordUid: reference.recordUid,
        recordOwnerUserId: session.userId,
        level: extensionLevel,
        sourceKind: 'record_extension',
        senderDisplayName: senderProfile.displayName,
        ...(senderProfile.avatarRef === '' ? {} : { senderAvatarUrl: senderProfile.avatarRef }),
        title: '',
        textContent: normalizedText,
        textFormat: options.textFormat ?? 'plain',
        sendAtMillis,
        templateKind: assets.length === 0 ? 1 : 2,
        displayKind: 0,
        officialMark: 0,
        mediaItems: assets.map(asset => ({ fileKind: asset.fileKind, fileName: asset.fileName, size: asset.size })),
      }, assets, session, options.signal)
      return {
        ...(thoughtReplyFromWire(data.thought_reply) ? { thoughtReply:thoughtReplyFromWire(data.thought_reply)! } : {}),
 ...(data.visibility==='user' && typeof data.private_reply_ref==='string' ? {privateThoughtReply:true,privateThoughtReplyRef:data.private_reply_ref} : {}),
 recordUid: createdRecordUid,
        parentRecordUid: createdParentUid,
        ...(relationUid === '' ? {} : { relationUid }),
        status: numberValue(data.record_status ?? data.status),
        localState: 'synced',
        extension,
      }
    }
    if (source.kind === 'send_to_self' || source.kind === 'default_category') {
      const senderProfile = await cachedExtensionSenderProfile(host, session).catch(error => {
        throw withNotWrittenOutcome(error)
      })
      const sendAtMillis = Date.now()
      let evidence: Record<string, unknown> | undefined
      if (options.botMentions?.length || options.teamMentions?.length) {
        try {
          evidence = await host.mentionContentPayload(source, textContent, normalizedText, [], options.botMentions??[], session, options.signal, options.textFormat,options.teamMentions)
        } catch (error) {
          throw withNotWrittenOutcome(error)
        }
      }
      const create = host.record.createExtensionForConversation.bind(host.record)
      const args = [reference.recordUid, normalizedUid, normalizedText, assets, options.textFormat, options.quote] as const
      const mentionMetadata = evidence?.mention_metadata === undefined ? undefined : objectValue(evidence.mention_metadata)
      const recordResult = options.thoughtReplyRef
        ? await create(...args, mentionMetadata, options.thoughtReplyRef)
        : mentionMetadata === undefined ? await create(...args) : await create(...args, mentionMetadata)

      host.source.invalidateSourceListCache(session.userId, 'send_to_self')
      host.realtime.emitChatClientEvent({
        type: 'projection-invalidated',
        revision: host.realtime.nextChatClientRevision(),
        projection: 'record',
      })
      const extension = await host.hydrateUploadedExtension({
        ...(recordResult.thoughtReply ? { thoughtReply: recordResult.thoughtReply } : {}),
 recordUid: recordResult.recordUid,
        parentRecordUid: reference.recordUid,
        recordOwnerUserId: session.userId,
        level: extensionLevel,
        sourceKind: 'record_extension',
        senderDisplayName: senderProfile.displayName,
        ...(senderProfile.avatarRef === '' ? {} : { senderAvatarUrl: senderProfile.avatarRef }),
        title: '',
        textContent: normalizedText,
        textFormat: options.textFormat ?? 'plain',
        sendAtMillis,
        templateKind: assets.length === 0 ? 1 : 2,
        displayKind: 0,
        officialMark: 0,
        mediaItems: assets.map(asset => ({ fileKind: asset.fileKind, fileName: asset.fileName, size: asset.size })),
      }, assets, session, options.signal)
      return {
        ...(recordResult.thoughtReply ? { thoughtReply: recordResult.thoughtReply } : {}),
 recordUid: recordResult.recordUid,
        parentRecordUid: reference.recordUid,
        status: recordResult.status,
        localState: recordResult.localState,
        ...(recordResult.error === undefined ? {} : { error: recordResult.error }),
        extension,
      }
    }
    const existingContext = await loadMessageCopyLinkPublicExtensions(host, 
      [reference.recordUid], session, options.signal, { strict: true },
    )
    const existingExtension = existingContext?.extensions.find(extension => extension.recordUid === normalizedUid)
    if (existingExtension !== undefined) {
      return {
        recordUid: normalizedUid,
        parentRecordUid: reference.recordUid,
        status: 1,
        localState: 'synced',
        extension: existingExtension,
      }
    }
    const profileSnapshot = await host.profile.refreshProfile()
    const profile = profileSnapshot.profile
    if (profile === null) throw new ArkmePluginError('profile-unavailable', '无法读取当前 Arkme 账号资料', true)
    if (profile.contact.phoneMasked === undefined) {
      throw new ArkmePluginError('world-phone-binding-required', '请先在 Arkme 客户端绑定手机号，再延展快记', false)
    }
    const sendAtMillis = Date.now()
    let createdRecordUid = normalizedUid
    let createdRecordStatus = 0
    if (assets.length === 0) {
      const recordResult = await host.record.createTextForConversation(normalizedUid, normalizedText)
      if (recordResult.localState !== 'synced') {
        throw new ArkmePluginError(
          'source-message-extension-record-pending',
          recordResult.error ?? '延展已保存到待重试队列，请稍后重试',
          true,
        )
      }
      createdRecordUid = recordResult.recordUid.trim() || normalizedUid
      createdRecordStatus = recordResult.status
    } else {
      const recordResult = await host.record.createFileAssetsForConversation(normalizedUid, normalizedText, assets)
      createdRecordUid = recordResult.recordUid.trim() || normalizedUid
      createdRecordStatus = recordResult.status
    }
    const body = {
      record_uid: createdRecordUid,
      content: normalizedText,
      text_content: normalizedText,
      tags: messageCopyLinkWorldTags(normalizedText),
      original_topic_id: 0,
      created_at: sendAtMillis,
      nick_name: profile.nickname || profile.displayName,
      avatar: currentProfileRecordSnapshot(profile)?.avatar ?? '',
      template_kind: assets.length === 0 ? 1 : 2,
      parent_record_uid: reference.recordUid,
 ...(options.thoughtReplyRef ? { thought_reply_ref: options.thoughtReplyRef } : {}),
 ...(options.privateThoughtReplyRef ? { private_thought_reply_ref: options.privateThoughtReplyRef } : {}),
      ...(assets.length === 0 ? {} : {
        file_assets: assets.map((asset, index) => ({
          file_asset_uid: asset.fileAssetUid,
          media_type: asset.fileKind === 1 ? 'image' : asset.fileKind === 2 ? 'voice' : asset.fileKind === 3 ? 'video' : 'file',
          file_kind: asset.fileKind,
          sort_order: index,
        })),
      }),
    }
    let data: Record<string, unknown>
    try {
      data = await host.runtime.authenticatedWorldPost<Record<string, unknown>>(
        assets.length === 0 ? '/api/v1/public-record/publish' : '/api/v1/public-record/publish-with-file-assets',
        body,
        session,
        options.signal,
      )
    } catch (publishError) {
      let reconciledContext: ArkmeMessageCopyLinkRecordContext | undefined
      try {
        reconciledContext = await loadMessageCopyLinkPublicExtensions(host, 
          [reference.recordUid], session, options.signal, { strict: true },
        )
      } catch (reconcileError) {
        throw new ArkmePluginError(
          'source-message-extension-publish-outcome-unknown',
          '延展发布结果未知，请稍后重试；系统会使用同一记录继续确认',
          true,
          409,
          { cause: reconcileError },
        )
      }
      const reconciledExtension = reconciledContext?.extensions.find(extension => extension.recordUid === normalizedUid)
      if (reconciledExtension === undefined) throw publishError
      host.source.invalidateSourceListCache(session.userId, 'send_to_self')
      host.realtime.emitChatClientEvent({
        type: 'projection-invalidated',
        revision: host.realtime.nextChatClientRevision(),
        projection: 'record',
      })
      return {
        recordUid: normalizedUid,
        parentRecordUid: reference.recordUid,
        status: 1,
        localState: 'synced',
        extension: reconciledExtension,
      }
    }
    const publishedRecordUid = stringValue(data.record_uid).trim() || createdRecordUid
    const senderDisplayName = profile.nickname.trim() || profile.displayName.trim() || '我'
    const senderAvatarUrl = profile.avatarRef.trim()
    host.source.invalidateSourceListCache(session.userId, 'send_to_self')
    host.realtime.emitChatClientEvent({
      type: 'projection-invalidated',
      revision: host.realtime.nextChatClientRevision(),
      projection: 'record',
    })
    const extension = await host.hydrateUploadedExtension({
      recordUid: publishedRecordUid,
      level: 2,
      sourceKind: 'record_extension',
      senderDisplayName,
      ...(senderAvatarUrl === '' ? {} : { senderAvatarUrl }),
      title: '',
      textContent: normalizedText,
        textFormat: options.textFormat ?? 'plain',
      sendAtMillis,
      templateKind: assets.length === 0 ? 1 : 2,
      displayKind: 0,
      officialMark: 0,
      mediaItems: assets.map(asset => ({ fileKind: asset.fileKind, fileName: asset.fileName, size: asset.size })),
    }, assets, session, options.signal)
    return {
      recordUid: publishedRecordUid,
      parentRecordUid: reference.recordUid,
      status: numberValue(data.status ?? data.check_status ?? createdRecordStatus),
      localState: 'synced',
      extension,
    }
  }

export async function extendMessageCopyLink(host: TopicAndExtensionsHost, sid: string, itemIndex: number, textContent: string, recordUid: string, options: { signal?: AbortSignal } = {}): Promise<ArkmeMessageCopyLinkExtendResult> {
      const normalizedSid = sid.trim()
      const normalizedIndex = Math.trunc(itemIndex)
      const normalizedUid = recordUid.trim()
      const normalizedText = textContent.trim()
      if (!/^[0-9A-Za-z]{16}$/.test(normalizedSid) || normalizedIndex < 0 || normalizedIndex >= MAX_MESSAGE_COPY_LINK_ITEMS) {
        throw new ArkmePluginError('message-copy-link-unavailable', '链接暂不可用', false, 404)
      }
      if (!RECORD_UID_PATTERN.test(normalizedUid)) {
        throw new ArkmePluginError('record-uid-invalid', '写入标识无效，请重试', false)
      }
      if (normalizedText === '') throw new ArkmePluginError('record-text-empty', '请输入延展内容', false)
      if (normalizedText.length > host.runtime.config.maxTextLength) {
        throw new ArkmePluginError(
          'record-text-too-long',
          `内容不能超过 ${host.runtime.config.maxTextLength} 个字符`,
          false,
        )
      }
      const session = await host.runtime.requireSession()
      const detail = await host.resolveMessageCopyLink(normalizedSid, options)
      const item = detail.items[normalizedIndex]
      const anchor = detail.accessMode === 'normal' ? detail.sourceAnchors?.[normalizedIndex] : undefined
      const parentRecordUid = item === undefined
        ? ''
        : messageCopyLinkRecordUidCandidates([item], anchor === undefined ? [] : [anchor])[0] ?? ''
      if (item === undefined || parentRecordUid === '') {
        throw new ArkmePluginError('message-copy-link-extension-unavailable', '链接暂不可延展', false, 409)
      }
      const profileSnapshot = await host.profile.refreshProfile()
      const profile = profileSnapshot.profile
      if (profile === null) throw new ArkmePluginError('profile-unavailable', '无法读取当前 Arkme 账号资料', true)
      if (profile.contact.phoneMasked === undefined) {
        throw new ArkmePluginError('world-phone-binding-required', '请先在 Arkme 客户端绑定手机号，再延展快记', false)
      }
      const sendAtMillis = Date.now()
      const recordResult = await host.record.createTextForConversation(normalizedUid, normalizedText)
      if (recordResult.localState !== 'synced') {
        throw new ArkmePluginError(
          'message-copy-link-extension-record-pending',
          recordResult.error ?? '延展已保存到待重试队列，请稍后重试',
          true,
        )
      }
      const createdRecordUid = recordResult.recordUid.trim() || normalizedUid
      const data = await host.runtime.authenticatedWorldPost<Record<string, unknown>>(
        '/api/v1/public-record/publish',
        {
          record_uid: createdRecordUid,
          content: normalizedText,
          text_content: normalizedText,
          tags: messageCopyLinkWorldTags(normalizedText),
          original_topic_id: 0,
          created_at: sendAtMillis,
          nick_name: profile.nickname || profile.displayName,
          avatar: currentProfileRecordSnapshot(profile)?.avatar ?? '',
          template_kind: 1,
          parent_record_uid: parentRecordUid,
        },
        session,
        options.signal,
      )
      const publishedRecordUid = stringValue(data.record_uid).trim() || createdRecordUid
      const senderDisplayName = profile.nickname.trim() || profile.displayName.trim() || '我'
      const senderAvatarUrl = profile.avatarRef.trim()
      await host.realtime.invalidateRecordProjection({ contentOnly: true })
      return {
        sid: detail.sid,
        recordUid: publishedRecordUid,
        parentRecordUid,
        status: numberValue(data.status ?? data.check_status ?? recordResult.status),
        localState: 'synced',
        extension: {
          recordUid: publishedRecordUid,
          level: 2,
          sourceKind: 'record_extension',
          senderDisplayName,
          ...(senderAvatarUrl === '' ? {} : { senderAvatarUrl }),
          title: '',
          textContent: normalizedText,
          sendAtMillis,
          templateKind: 1,
          displayKind: 0,
          officialMark: 0,
          mediaItems: [],
        },
      }
    }
