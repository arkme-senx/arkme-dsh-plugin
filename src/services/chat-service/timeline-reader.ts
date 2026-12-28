import { parseArkmeMailCardMetadata } from '../../mail-card-metadata.js'
import { firstHistoricalAvatarSnapshotRef } from '../../record-sender-snapshot.js'
import { isBackendRouteUnavailable } from '../service-error.js'
import { thoughtReplyFromWire } from '../../thought-reply.js'
import { recordExcerptPresentation } from '../../record-excerpt.js'
import { GroupRepresentationCodec } from '../group-representation.js'
import type { TeamRepresentationSnapshot } from '../../team-group-contract.js'
import { projectedMessageQuote } from '../../message-quote.js'
import { chatTimelineEventId } from '../timeline-event-id.js'
import { recordManualEditFact } from '../../record-edit-history.js'
import { parseDingTalkBindNotice } from '../dingtalk-archive-service.js'
import { recordOwnerId, type RecordOwnerId } from '../../record-owner-id.js'
import { isDshAgentInputRawRecord } from '../../dsh-agent-input-source.js'
import { botDisplayName, type BotDisplayProfiles } from '../../chat-sender-display.js'
import { TimelineTokenCodec } from '../timeline-token.js'
import { botDisplaySnapshot } from '../chat-sender-display-reader.js'
import { recordDeletionCapability } from '../../record-deletion-ref.js'
import { arkmeTopicDisplayName, isArkmeDSHInputTopic, ARKME_DSH_INPUT_TOPIC_KIND } from '../../topic-policy.js'
import { readTopicMetadata } from '../topic-metadata.js'
import { readTopicRecordPage } from '../topic-record-page.js'
import { arkmeBotDirectoryKey } from '../../bot-directory-key.js'
import { arkmeRecordTextFormat } from '../../markdown.js'
import { createHmac, randomUUID, timingSafeEqual } from 'node:crypto'
import { projectForwardRecordsPreview, projectForwardRecordsWithAvatars } from '../../forward-records-presentation.js'
import type { ArkmeSessionCredentials } from '../../keychain-store.js'
import type { ArkmeGroupAiPolishNotice, ArkmeGroupAiPolishSnapshot, ArkmeSourceItem, ArkmeSourceReadResult, ArkmeSharedRecordingParticipant, ArkmeSharedRecordingPreview, ArkmeTimelineCursor, ArkmeTimelineAroundPage, ArkmeTimelineItem, ArkmeTimelineMentionTarget, ArkmeTimelinePage } from '../../types.js'
import type { ArkmeChatMediaSource } from '../media-service.js'
import { arkmePrivacyLockedRecord } from '../privacy-visibility.js'
import type { ArkmeRelatedQuickNoteSourceLocator } from '../related-quick-note-service.js'
import { ArkmePluginError, ServiceRuntime, objectValue, stringValue, waitForSharedRequest } from '../service.js'
import { arkmeMentionMetadataFromRecord, arkmeMentionMetadataMentionsViewer } from '../../mention-metadata.js'
import { arkmeChatConversationPreview, chatUnreadMentionKind, chatUnreadMentionState, type ArkmeSourceRefPayload } from '../source-service.js'
import { type ChatServiceCore, type ArkmeMessageActionRefPayload, type ArkmeSharedRecordingDetailRefPayload, type ArkmeTopicTimelineRawStream, TOPIC_SUBTREE_READ_CONCURRENCY, chatRecordOwnerUserId, chatTimelineItemSupportsQuickNoteDetails, decodeOpaqueJson, encodeOpaqueJson, integerLikeValue, listValue, numberValue, parsedObject, positiveNumberValue, selfTopicIdentityFromHomeFeed, sourceChatPost, timelineAgentSource, timelineCaptureContext, timelineSenderBotUid, timelineSenderIsBot, timelineSenderRelation } from './shared.js'

export interface TimelineReaderHost extends ChatServiceCore {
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
  openMessageActionRef(actionRef: string, expectedUserId: number, source: ArkmeSourceRefPayload): Promise<ArkmeMessageActionRefPayload>
  projectChatTimelineItems(rawItems: unknown[], source: ArkmeSourceRefPayload, session: ArkmeSessionCredentials, signal?: AbortSignal, options?: { basicPresentation?: boolean; deferHumanAvatars?: boolean; deferBotProfiles?: boolean }): Promise<ArkmeTimelineItem[]>
  scopedMessageSource(reference: {chatSessionUid:string;audienceKey?:string}, session: ArkmeSessionCredentials, sourceRef?: string): Promise<ArkmeSourceRefPayload|undefined>
  sealChatMemberRef(viewerUserId: number, chatSessionUid: string, targetUserId: RecordOwnerId, signingKey?: string): Promise<string>
  sealMessageActionRef(payload: ArkmeMessageActionRefPayload, signingKey: string): string
  sealMessageRef(userId: number, chatSessionUid: string, relationUid: string, signingKey: string, audienceKey?: string): string
  sealMessageWithdrawalRef(userId: number, chatSessionUid: string, relationUid: string, signingKey: string, audienceKey?: string): string
  timelineExtensionProjection(item: Record<string, unknown>, viewerUserId: number, botProfiles: BotDisplayProfiles, source?: ArkmeSourceRefPayload, audienceKey?: string, presentationRef?: (uid: string) => string | undefined, backgroundMediaProjection?: boolean): Pick<ArkmeTimelineItem, 'extensionParentRecordUid' | 'extensionParent'> | undefined
  timelineMentionTargets(record: Record<string, unknown>, payload: Record<string, unknown>, viewerUserId: number, chatSessionUid: string): Promise<ArkmeTimelineMentionTarget[] | undefined>
  withPersonalRecordCapabilities(source: ArkmeSourceRefPayload, item: ArkmeTimelineItem, userId: number, signingKey: string, recordOwnerUserId: number, sourceTopicUid: string | undefined): ArkmeTimelineItem
  withRecordMessageActionRef(source: ArkmeSourceRefPayload, item: ArkmeTimelineItem, userId: number, signingKey: string): ArkmeTimelineItem
}

export async function readTopicTimelineRawStream(host: TimelineReaderHost, topic: ArkmeSourceItem, session: ArkmeSessionCredentials, limit: number, cursor: ArkmeTimelineCursor | undefined, lockedRecordUids: ReadonlySet<string>, required: boolean, merged: boolean, signal?: AbortSignal): Promise<ArkmeTopicTimelineRawStream> {
    const opened = await host.source.openSourceRef(topic.sourceRef, session.userId)
    if (opened.kind !== 'topic') {
      throw new ArkmePluginError('topic-subtree-source-invalid', '下级主题信息无效，请刷新后重试', true, 409)
    }
    const records: unknown[] = []
    const visited = new Set<string>()
    let pageCursor = cursor
    for (let pageIndex = 0; pageIndex < 100; pageIndex += 1) {
      signal?.throwIfAborted()
      const key = JSON.stringify(pageCursor ?? {})
      if (visited.has(key)) throw new ArkmePluginError('topic-record-page-invalid', '主题快记分页未推进，请重试', true, 502)
      visited.add(key)
      const page = await readTopicRecordPage(host.runtime, session, opened.ownerRef, {
        limit,
        ...(pageCursor === undefined ? {} : { cursor: pageCursor }),
        ...(signal === undefined ? {} : { signal }),
      })
      if (page.privacyState === 2) {
        if (required) throw new ArkmePluginError('topic-privacy-locked', '隐私锁主题不能在 Arkme 插件中查看', false, 403)
        return { topic, topicUid: opened.ownerRef, records: [], hasMore: false }
      }
      let filtered = false
      const discoveredProtectedUids: string[] = []
      for (const raw of page.records) {
        const uid = host.record.recordUid(raw)
        const rawProtected = arkmePrivacyLockedRecord(raw)
        if (rawProtected && uid !== '' && !lockedRecordUids.has(uid)) {
          discoveredProtectedUids.push(uid)
        }
        if ((!isArkmeDSHInputTopic(topic) && isDshAgentInputRawRecord(raw)) || rawProtected || lockedRecordUids.has(uid)) {
          filtered = true
          continue
        }
        records.push(raw)
      }
      if (discoveredProtectedUids.length > 0) {
        host.privacy.observeProtectedRecords?.(session.userId, discoveredProtectedUids)
      }
      if (!merged && !filtered && records.length <= limit) {
        return {
          topic,
          topicUid: opened.ownerRef,
          records,
          hasMore: page.hasMore,
          ...(page.nextCursor === undefined ? {} : { nextCursor: page.nextCursor }),
        }
      }
      if (records.length >= limit) {
        const last = objectValue(records[limit - 1])
        const nextCursor = records.length > limit
          ? { sendAtMillis: numberValue(last.send_at ?? objectValue(last.record_core).send_at), itemUid: host.record.recordUid(last) }
          : page.nextCursor
        return {
          topic,
          topicUid: opened.ownerRef,
          records: records.slice(0, limit),
          hasMore: records.length > limit || page.hasMore,
          ...(nextCursor === undefined ? {} : { nextCursor }),
        }
      }
      if (!page.hasMore) return { topic, topicUid: opened.ownerRef, records, hasMore: false }
      if (page.nextCursor === undefined) {
        throw new ArkmePluginError('topic-record-page-invalid', '主题快记分页信息不完整，请重试', true, 502)
      }
      pageCursor = page.nextCursor
    }
    throw new ArkmePluginError('topic-record-pagination-limit', '主题快记加载页数过多，请稍后重试', true, 502)
  }

export async function readTopicTimelineRawStreams(host: TimelineReaderHost, topics: readonly ArkmeSourceItem[], session: ArkmeSessionCredentials, limit: number, cursor: ArkmeTimelineCursor | undefined, lockedRecordUids: ReadonlySet<string>, signal?: AbortSignal): Promise<ArkmeTopicTimelineRawStream[]> {
    const results = new Array<ArkmeTopicTimelineRawStream>(topics.length)
    let nextIndex = 0
    let failure: unknown
    const worker = async () => {
      while (failure === undefined) {
        const index = nextIndex
        nextIndex += 1
        if (index >= topics.length) return
        try {
          results[index] = await readTopicTimelineRawStream(host, 
            topics[index]!, session, limit, cursor, lockedRecordUids, index === 0, topics.length > 1, signal,
          )
        } catch (cause) {
          failure = cause
          return
        }
      }
    }
    await Promise.all(Array.from(
      { length: Math.min(TOPIC_SUBTREE_READ_CONCURRENCY, topics.length) },
      () => worker(),
    ))
    if (failure !== undefined) throw failure
    return results
  }

export async function readSource(host: TimelineReaderHost, sourceRef: string, options: { limit?: number; cursor?: ArkmeTimelineCursor; signal?: AbortSignal; deferBotProfiles?: boolean } = {}): Promise<ArkmeTimelinePage> {
      const session = await host.runtime.requireSession()
      const source = await host.source.openSourceRef(sourceRef, session.userId)
      const limit = Math.min(100, Math.max(1, Math.trunc(options.limit ?? 30)))
      if (source.kind === 'send_to_self') {
        const privacySnapshot = host.privacy.lockedRecordUidsSnapshot
          ? await host.privacy.lockedRecordUidsSnapshot(session, options.signal)
          : { lockedRecordUids: await host.privacy.lockedRecordUids(session, options.signal), epoch: undefined }
        const lockedRecordUids = privacySnapshot.lockedRecordUids
        const snapshotEpoch = privacySnapshot.epoch
        const rawRecords: unknown[] = []
        const seen = new Set<string>()
        const visited = new Set<string>()
        let cursor = options.cursor
        let hasMore = false
        let nextCursor: ArkmeTimelineCursor | undefined
        for (let pageIndex = 0; pageIndex < 100; pageIndex++) {
          options.signal?.throwIfAborted()
          const key = `${cursor?.sendAtMillis ?? 0}:${cursor?.itemUid ?? ''}`
          if (visited.has(key)) throw new ArkmePluginError('self-feed-cursor-invalid', '发给自己分页未推进，请重试', true, 502)
          visited.add(key)
          const data = await host.runtime.authenticatedPost<Record<string, unknown>>(
            '/api/v1/home/feed/query',
            {
              limit,
              source_kinds: [1, 2],
              ...(cursor?.sendAtMillis === undefined ? {} : { cursor_send_at: cursor.sendAtMillis }),
              ...(cursor?.itemUid === undefined ? {} : { cursor_record_uid: cursor.itemUid }),
            },
            session,
            options.signal,
          )
          // A damaged/partial upstream envelope cannot establish an empty home window.
          if (!Array.isArray(data.items) || typeof data.has_more !== 'boolean'
            || data.items.some(row => !host.record.recordUid(row))) {
            throw new ArkmePluginError('self-feed-response-incomplete', '发给自己记录未读取完整，请重试', true, 502)
          }
          const rows = listValue(data.items)
          let filtered = false
          const discoveredProtectedUids: string[] = []
          for (const raw of rows) {
            const uid = host.record.recordUid(raw)
            const rawProtected = arkmePrivacyLockedRecord(raw)
            if (rawProtected && uid !== '' && !lockedRecordUids.has(uid)) {
              discoveredProtectedUids.push(uid)
            }
            if (isDshAgentInputRawRecord(raw) || rawProtected || lockedRecordUids.has(uid) || seen.has(uid)) {
              filtered = true
              continue
            }
            seen.add(uid)
            rawRecords.push(raw)
          }
          if (discoveredProtectedUids.length > 0) {
            host.privacy.observeProtectedRecords?.(session.userId, discoveredProtectedUids)
          }
          hasMore = data.has_more === true
          const nextSendAt = numberValue(data.next_cursor_send_at)
          const nextUid = stringValue(data.next_cursor_record_uid).trim()
          nextCursor = nextSendAt > 0 && nextUid !== '' ? { sendAtMillis: nextSendAt, itemUid: nextUid } : undefined
          if (rawRecords.length >= limit || !hasMore || !filtered) break
          if (!nextCursor) throw new ArkmePluginError('self-feed-cursor-invalid', '发给自己分页信息缺失，请重试', true, 502)
          cursor = nextCursor
          if (pageIndex === 99) throw new ArkmePluginError('self-feed-pagination-limit', '发给自己加载未完成，请重试', true, 502)
        }
        if (rawRecords.length > limit) {
          rawRecords.length = limit
          const last = objectValue(rawRecords.at(-1))
          nextCursor = { sendAtMillis: numberValue(last.send_at ?? objectValue(last.record_core).send_at), itemUid: host.record.recordUid(last) }
          hasMore = true
        }
        const media = await host.media.hydrateRecordMediaPage(rawRecords, session, options.signal)
        const signingKey = await host.runtime.stateStore.uniqueCode()
        const items = (await Promise.all(rawRecords.map(async raw => {
          const recordUid = host.record.recordUid(raw)
          const displayItems = media.displayItemsByRecordUid.get(recordUid)
          const topic = selfTopicIdentityFromHomeFeed(raw)
          const item = host.record.recordTimelineItemFromRaw(raw, session.userId, {
            ...(displayItems === undefined ? {} : { displayItems }),
            isMe: true,
            ...(topic === undefined ? {} : { selfTopic: {
              topicHierarchyKey: await host.source.topicHierarchyKey(session.userId, topic.topicUid),
              ...(topic.title === '' ? {} : {
                title: topic.title,
                sourceRef: await host.source.sealSourceRef(session.userId, 'topic', topic.topicUid, topic.title),
              }),
            } }),
            mediaUnavailable: media.unavailableRecordUids.has(recordUid),
          })
          if (item.forwardRecords !== undefined) await host.record.hydrateForwardAvatars(raw, session.userId, item)
          const entry = objectValue(raw)
          const core = objectValue(entry.record_core)
          const sourceTopicUid = entry.source_kind === 1 ? ''
            : entry.source_kind === 2 ? stringValue(entry.source_uid).trim() || undefined : undefined
          const assignable = host.withPersonalRecordCapabilities(source, item, session.userId, signingKey,
            numberValue(core.owner_user_id), sourceTopicUid)
          if (!assignable.recordTopicAssignmentRef || !sourceTopicUid) return assignable
          return { ...assignable, recordTopicAssignmentTopicKey: await host.source.topicHierarchyKey(session.userId, sourceTopicUid) }
        }))).filter(item => item.itemUid !== '')
        hydrateTimelineExtensionParents(host, items)
        const projectedItems = items.map(item => host.withRecordMessageActionRef(source, item, session.userId, signingKey))
        const rawSource = await host.source.sourceItem(source)
        const sanitizedSource: ArkmeSourceItem = { ...rawSource }
        delete sanitizedSource.latestPreview
        return {
          source: sanitizedSource,
          items: projectedItems,
          hasMore,
          ...(nextCursor === undefined ? {} : { nextCursor }),
          ...(snapshotEpoch === undefined ? {} : { selfPrivacyEpoch: snapshotEpoch }),
        }
      }
      if (source.kind === 'default_category') {
        const page = await host.record.list(limit, options.cursor?.sendAtMillis !== undefined && options.cursor.itemUid !== undefined
          ? { sendAtMillis: options.cursor.sendAtMillis, recordUid: options.cursor.itemUid }
          : undefined)
        const signingKey = await host.runtime.stateStore.uniqueCode()
        const rawSource = await host.source.sourceItem(source)
        const sanitizedSource: ArkmeSourceItem = { ...rawSource }
        delete sanitizedSource.latestPreview
        return {
          source: sanitizedSource,
          items: page.items.map(item => host.withRecordMessageActionRef(
            source,
            host.withPersonalRecordCapabilities(source, host.record.recordTimelineItem(item), session.userId, signingKey, session.userId, ''),
            session.userId,
            signingKey,
          )),
          hasMore: page.hasMore,
          ...(page.nextCursor === undefined ? {} : {
            nextCursor: { sendAtMillis: page.nextCursor.sendAtMillis, itemUid: page.nextCursor.recordUid },
          }),
          ...(page.selfPrivacyEpoch === undefined ? {} : { selfPrivacyEpoch: page.selfPrivacyEpoch }),
        }
      }
      if (source.kind === 'topic') {
        const metadata = await readTopicMetadata(host.runtime, session, source.ownerRef, options.signal)
        if (metadata.privacyState === 2) {
          throw new ArkmePluginError('topic-privacy-locked', '隐私锁主题不能在 Arkme 插件中查看', false, 403)
        }
        const exactTopicSource = async (): Promise<ArkmeSourceItem[]> => [{
          ...await host.source.sourceItem(source),
          topicKind: metadata.topicKind,
          topicHierarchyKey: typeof host.source.topicHierarchyKey === 'function'
            ? await host.source.topicHierarchyKey(session.userId, source.ownerRef)
            : sourceRef,
        }]
        // System DSH archives are absent from the personal directory. Only
        // authoritative metadata may opt their exact source into archive reads.
        const subtreeSourcesPromise = metadata.topicKind === ARKME_DSH_INPUT_TOPIC_KIND
          ? exactTopicSource()
          : typeof host.source.topicSubtreeSources === 'function'
          ? host.source.topicSubtreeSources(sourceRef, options.signal).catch(async cause => {
            if (options.signal?.aborted === true) throw cause
            return await exactTopicSource()
          })
          : exactTopicSource()
        const [privacySnapshot, subtreeSources] = await Promise.all([
          host.privacy.lockedRecordUidsSnapshot
            ? host.privacy.lockedRecordUidsSnapshot(session, options.signal)
            : host.privacy.lockedRecordUids(session, options.signal).then(lockedRecordUids => ({ lockedRecordUids, epoch: undefined })),
          subtreeSourcesPromise,
        ])
        const lockedRecordUids = privacySnapshot.lockedRecordUids
        const snapshotEpoch = privacySnapshot.epoch
        const streams = await readTopicTimelineRawStreams(host, 
          subtreeSources, session, limit, options.cursor, lockedRecordUids, options.signal,
        )
        const candidates: Array<{
          raw: unknown
          topic: ArkmeSourceItem
          topicUid: string
          item: ArkmeTimelineItem
        }> = []
        const seenRecordUids = new Set<string>()
        for (const stream of streams) {
          const topicHierarchyKey = stream.topic.topicHierarchyKey
          if (topicHierarchyKey === undefined) continue
          for (const raw of stream.records) {
            const item = host.record.recordTimelineItemFromRaw(raw, session.userId, {
              isMe: true,
              selfTopic: {
                topicHierarchyKey,
                sourceRef: stream.topic.sourceRef,
                title: stream.topic.displayName,
              },
            })
            if (item.itemUid === '' || seenRecordUids.has(item.itemUid)) continue
            seenRecordUids.add(item.itemUid)
            candidates.push({ raw, topic: stream.topic, topicUid: stream.topicUid, item })
          }
        }
        candidates.sort((left, right) => right.item.sendAtMillis - left.item.sendAtMillis
          || right.item.itemUid.localeCompare(left.item.itemUid))
        const selected = candidates.slice(0, limit)
        const rawRecords = selected.map(candidate => candidate.raw)
        const media = await host.media.hydrateRecordMediaPage(rawRecords, session, options.signal)
        const signingKey = await host.runtime.stateStore.uniqueCode()
        const records: ArkmeTimelineItem[] = []
        for (const { raw, topic, topicUid } of selected) {
          const recordUid = host.record.recordUid(raw)
          const displayItems = media.displayItemsByRecordUid.get(recordUid)
          const topicHierarchyKey = topic.topicHierarchyKey!
          const item = host.record.recordTimelineItemFromRaw(raw, session.userId, {
            ...(displayItems === undefined ? {} : { displayItems }),
            isMe: true,
            selfTopic: {
              topicHierarchyKey,
              sourceRef: topic.sourceRef,
              title: topic.displayName,
            },
            mediaUnavailable: media.unavailableRecordUids.has(recordUid),
          })
          if (item.forwardRecords !== undefined) await host.record.hydrateForwardAvatars(raw, session.userId, item)
          const assignable = host.withPersonalRecordCapabilities(source, item, session.userId, signingKey,
            numberValue(objectValue(raw).owner_user_id), topicUid)
          records.push(assignable.recordTopicAssignmentRef === undefined
            ? assignable
            : { ...assignable, recordTopicAssignmentTopicKey: topicHierarchyKey })
        }
        const hasMore = candidates.length > limit || streams.some(stream => stream.hasMore)
        const lastItem = selected.at(-1)?.item
        if (hasMore && lastItem === undefined) {
          throw new ArkmePluginError('topic-subtree-page-invalid', '下级主题快记分页未推进，请重试', true, 502)
        }
        const currentSource = subtreeSources[0] ?? await host.source.sourceItem(source)
        const sanitizedTopicSource: ArkmeSourceItem = {
          ...currentSource,
          topicKind: metadata.topicKind,
          displayName: arkmeTopicDisplayName(currentSource.displayName, metadata.topicKind),
        }
        delete sanitizedTopicSource.latestPreview
        return {
          source: sanitizedTopicSource,
          items: records.map(item => host.withRecordMessageActionRef(source, item, session.userId, signingKey)),
          hasMore,
          ...(hasMore ? subtreeSources.length === 1 && streams[0]?.nextCursor !== undefined
            ? { nextCursor: streams[0].nextCursor }
            : lastItem === undefined ? {} : {
              nextCursor: { sendAtMillis: lastItem.sendAtMillis, itemUid: lastItem.itemUid },
            } : {}),
          ...(snapshotEpoch === undefined ? {} : { selfPrivacyEpoch: snapshotEpoch }),
        }
      }
      const aiPolishDecorations = source.kind === 'group_chat' && options.cursor === undefined
        ? Promise.allSettled([
          host.aiPolish.queryGroupAiPolishConfig(source.ownerRef, session, options.signal),
          host.aiPolish.queryGroupAiPolishNotices(source.ownerRef, session, options.signal),
        ])
        : undefined
      if (options.cursor?.afterSequence !== undefined) {
        const firstUnread = options.cursor.firstUnread === true
        if (firstUnread && source.groupDelegation) throw new ArkmePluginError('chat-unread-locate-unsupported', '当前会话需要按消息分页定位', false, 501)
        let afterSequence = options.cursor.afterSequence
        const pageLimit = firstUnread ? 1 : limit
        const signal = firstUnread ? AbortSignal.any([...(options.signal ? [options.signal] : []), AbortSignal.timeout(30_000)]) : options.signal
        for (;;) {
          signal?.throwIfAborted()
          const data = await sourceChatPost<Record<string, unknown>>(host, source,
            '/api/v1/chat/timeline/tail',
            { chat_session_uid: source.ownerRef, after_seq: afterSequence, limit: pageLimit, ...(firstUnread ? { first_unread: true } : {}) },
            session,
            signal,
            {
              lane: 'interactive-read',
              key: `timeline-tail:${source.ownerRef}:${String(afterSequence)}:${String(pageLimit)}${firstUnread ? ":first-unread" : ""}`,
              failureCooldownMs: 2_000,
            },
          ).catch(caught => {
            if (firstUnread && (isBackendRouteUnavailable(caught) || caught instanceof ArkmePluginError && (caught.upstreamStatus === 400 || caught.code === 'arkme-code-1001'))) {
              throw new ArkmePluginError('chat-unread-locate-unsupported', '当前服务需要按消息分页定位', false, 501)
            }
            throw caught
          })
          if (firstUnread && data.first_unread !== true) throw new ArkmePluginError('chat-unread-locate-unsupported', '当前服务需要按消息分页定位', false, 501)
          if (firstUnread && listValue(data.items).some(raw => ![1, 2, 4].includes(numberValue(objectValue(objectValue(raw).record).status)))) {
            throw new ArkmePluginError('chat-timeline-content-pending', '消息加载失败，请重试', true, 503)
          }
          const items = await host.projectChatTimelineItems(listValue(data.items), source, session, signal,
            { basicPresentation: true, ...(options.deferBotProfiles ? { deferBotProfiles: true } : {}) })
          const nextAfterSequence = Math.max(afterSequence, Math.trunc(numberValue(data.next_after_seq)))
          const hasMore = nextAfterSequence > afterSequence
          if (firstUnread) {
            const incoming = items.filter(item => (item.sequence ?? 0) > afterSequence && item.status === 1 && item.recordOwnerUserId && (item.isIncomingForRead ?? !item.isMe))
            if (incoming.length || !hasMore) return { source: await host.source.sourceItem(source), items: incoming, hasMore: false }
            afterSequence = nextAfterSequence
            continue
          }
          return {
            source: await host.source.sourceItem(source),
            items,
            hasMore,
            ...(hasMore ? { nextCursor: { afterSequence: nextAfterSequence } } : {}),
          }
        }
      }
      const data = await sourceChatPost<Record<string, unknown>>(host, source,
        '/api/v1/chat/timeline/page',
        {
          chat_session_uid: source.ownerRef,
          before_seq: Math.max(0, Math.trunc(options.cursor?.beforeSequence ?? 0)),
          limit,
        },
        session,
        options.signal,
        {
          lane: 'interactive-read',
          key: `timeline:${source.ownerRef}:${String(Math.max(0, Math.trunc(options.cursor?.beforeSequence ?? 0)))}:${String(limit)}`,
          failureCooldownMs: 2_000,
        },
      )
      const items = await host.projectChatTimelineItems(listValue(data.items), source, session, options.signal)
      const beforeSequence = numberValue(data.next_before_seq)
      let aiPolishSettings: ArkmeGroupAiPolishSnapshot | undefined
      let aiPolishNotices: ArkmeGroupAiPolishNotice[] | undefined
      if (aiPolishDecorations !== undefined) {
        const [settingsResult, noticesResult] = await aiPolishDecorations
        if (settingsResult.status === 'fulfilled') {
          aiPolishSettings = host.aiPolish.groupAiPolishSnapshot(sourceRef, source.displayName, settingsResult.value)
        }
        if (noticesResult.status === 'fulfilled') aiPolishNotices = noticesResult.value
      }
      return {
        source: await host.source.sourceItem(source),
        items,
        ...(aiPolishSettings === undefined ? {} : { aiPolishSettings }),
        ...(aiPolishNotices === undefined ? {} : { aiPolishNotices }),
        hasMore: data.has_more === true,
        ...(beforeSequence > 0 ? { nextCursor: { beforeSequence } } : {}),
      }
    }

export async function readSourceAround(host: TimelineReaderHost, sourceRef: string, itemUid: string, recordOwnerUserId: RecordOwnerId, options: { beforeLimit?: number; afterLimit?: number; signal?: AbortSignal } = {}): Promise<ArkmeTimelineAroundPage> {
    const normalizedItemUid = itemUid.trim()
    const normalizedOwnerUserId = recordOwnerId(recordOwnerUserId)
    if (normalizedItemUid === '' || normalizedOwnerUserId === 0) {
      throw new ArkmePluginError('chat-timeline-around-target-invalid', '要定位的快记信息不完整', false, 400)
    }
    const session = await host.runtime.requireSession()
    const source = await host.source.openSourceRef(sourceRef, session.userId)
    if (source.kind !== 'private_chat' && source.kind !== 'group_chat') {
      throw new ArkmePluginError('chat-timeline-around-source-invalid', '仅聊天中的快记支持精确定位', false, 400)
    }
    const beforeLimit = Math.min(50, Math.max(1, Math.trunc(options.beforeLimit ?? 20)))
    const afterLimit = Math.min(50, Math.max(1, Math.trunc(options.afterLimit ?? 20)))
    const data = await sourceChatPost<Record<string, unknown>>(host, source,
      '/api/v1/chat/timeline/around',
      {
        chat_session_uid: source.ownerRef,
        record_uid: normalizedItemUid,
        record_owner_user_id: normalizedOwnerUserId,
        before_limit: beforeLimit,
        after_limit: afterLimit,
      },
      session,
      options.signal,
      {
        lane: 'interactive-read',
        key: `timeline-around:${source.ownerRef}:${String(normalizedOwnerUserId)}:${normalizedItemUid}:${beforeLimit}:${afterLimit}`,
        cancelWhenUnobserved: true,
      },
    )
    const responseSessionUid = stringValue(data.chat_session_uid).trim()
    if (responseSessionUid !== '' && responseSessionUid !== source.ownerRef) {
      throw new ArkmePluginError('chat-timeline-around-contract-invalid', '定位结果不属于当前会话', true, 502)
    }
    const rawItems = listValue(data.items)
    const rawAnchor = objectValue(data.anchor)
    if (Object.keys(rawAnchor).length > 0) rawItems.push(rawAnchor)
    const items = await host.projectChatTimelineItems(rawItems, source, session, options.signal)
    const uniqueItems = [...new Map(items.map(item => [item.itemUid, item])).values()]
      .sort((left, right) => (left.sequence ?? 0) - (right.sequence ?? 0) || left.sendAtMillis - right.sendAtMillis)
    const anchorIndex = uniqueItems.findIndex(item => item.itemUid === normalizedItemUid)
    if (anchorIndex < 0) {
      throw new ArkmePluginError('chat-timeline-around-anchor-missing', '未找到要定位的快记', false, 404)
    }
    const anchorSequence = Math.max(0, Math.trunc(numberValue(data.anchor_seq))) || uniqueItems[anchorIndex]?.sequence || 0
    const olderCursorSequence = Math.max(0, Math.trunc(numberValue(data.older_cursor_seq)))
    const newerCursorSequence = Math.max(0, Math.trunc(numberValue(data.newer_cursor_seq)))
    const latestKnownSequence = Math.max(0, Math.trunc(numberValue(data.latest_known_seq)))
    return {
      source: await host.source.sourceItem(source),
      items: uniqueItems,
      anchorItemUid: normalizedItemUid,
      anchorSequence,
      anchorIndex,
      olderHasMore: data.older_has_more === true,
      newerHasMore: data.newer_has_more === true,
      ...(data.older_has_more === true && olderCursorSequence > 0 ? { olderCursor: { beforeSequence: olderCursorSequence } } : {}),
      ...(data.newer_has_more === true && newerCursorSequence > 0 ? { newerCursor: { afterSequence: newerCursorSequence } } : {}),
      ...(latestKnownSequence > 0 ? { latestKnownSequence } : {}),
    }
  }

export async function markSourceRead(host: TimelineReaderHost, sourceRef: string, readSequence: number, options: { signal?: AbortSignal } = {}): Promise<ArkmeSourceReadResult> {
      const session = await host.runtime.requireSession()
      const source = await host.source.openSourceRef(sourceRef, session.userId)
      if (source.kind !== 'private_chat' && source.kind !== 'group_chat') {
        throw new ArkmePluginError('source-read-unsupported', '当前数据源不支持聊天已读', false)
      }
      if (!Number.isSafeInteger(readSequence) || readSequence <= 0) {
        throw new ArkmePluginError('source-read-sequence-invalid', '聊天已读游标无效', false)
      }
      options.signal?.throwIfAborted()
      if (host.readRecovery && !source.groupDelegation) {
        const result = await waitForSharedRequest(host.readRecovery.submit({ scope: `${host.runtime.config.environment}:${session.userId}`,
          chatUid: source.ownerRef, kind: source.kind }, readSequence, (intent, signal) =>
          advanceChatReadCursor(host, sourceRef, source.ownerRef, intent.readSequence, session, signal, intent)), options.signal)
        return { ...result, sourceRef }
      }
      return await advanceChatReadCursor(host, sourceRef, source.ownerRef, readSequence, session, options.signal)
    }

export async function advanceChatReadCursor(host: TimelineReaderHost, sourceRef: string, chatSessionUid: string, readSequence: number, session: ArkmeSessionCredentials, signal?: AbortSignal, identity?: { readAt: number; ackId: string }): Promise<ArkmeSourceReadResult> {
      if (!Number.isSafeInteger(readSequence) || readSequence <= 0) {
        throw new ArkmePluginError('source-read-sequence-invalid', '聊天已读游标无效', false)
      }
      const source = await host.source.openSourceRef(sourceRef, session.userId)
      const finishRead = host.realtime.beginLocalReadCursor(session.userId, chatSessionUid, readSequence)
      let confirmedSequence: number | undefined
      try {
        const data = await sourceChatPost<Record<string, unknown>>(host, source,
          '/api/v1/chats/cursor/update',
          {
            chat_session_uid: chatSessionUid,
            read_seq: readSequence,
            read_at: identity?.readAt ?? Date.now(),
            client_ack_id: identity?.ackId ?? randomUUID(),
            reason: 'arkme_dsh_open_chat',
          },
          session,
          signal,
        )
        signal?.throwIfAborted()
        const responseSessionUid = stringValue(data.chat_session_uid).trim()
        const responseUserId = numberValue(data.user_id)
        const snapshot = objectValue(data.unread_snapshot)
        // The snapshot is read after the cursor write and can include another device's newer read.
        const attention = chatUnreadMentionState(snapshot) === undefined ? data : snapshot
        const hasUnreadMention = chatUnreadMentionState(attention)
        const mention = source.kind === 'group_chat' && hasUnreadMention !== undefined
          ? { hasUnreadMention, unreadMentionKind: hasUnreadMention ? chatUnreadMentionKind(attention) : undefined }
          : undefined
        const effectiveReadSequence = numberValue(snapshot.read_seq ?? data.effective_read_seq)
        const readAt = numberValue(data.read_at)
        const sessionLastSequence = numberValue(data.session_last_seq)
        const unreadCount = numberValue(data.unread_count)
        if (responseSessionUid !== chatSessionUid || responseUserId !== session.userId
          || !Number.isSafeInteger(effectiveReadSequence)
          || effectiveReadSequence < readSequence || !Number.isSafeInteger(readAt) || readAt <= 0
          || !Number.isSafeInteger(sessionLastSequence) || sessionLastSequence < effectiveReadSequence
          || !Number.isSafeInteger(unreadCount) || unreadCount < 0) {
          throw new ArkmePluginError('source-read-ack-invalid', '聊天已读响应不完整', true, 502)
        }
        const sourceKey = await host.source.chatDirectorySourceKey(session.userId, chatSessionUid)
        if (identity && (await host.runtime.accountScopedSession())?.userId !== session.userId) {
          throw new ArkmePluginError('source-read-account-changed', '账号已切换', false, 409)
        }
        signal?.throwIfAborted()
        const cacheKey = `${String(session.userId)}:${chatSessionUid}`
        const cached = host.source.cachedChatSourceByKey(cacheKey)
        const delegatedPartialPersonalRead = Boolean(source.groupDelegation) && cached !== undefined
          && !(unreadCount === 0 && effectiveReadSequence >= sessionLastSequence)
        if (cached !== undefined) {
          const canApplyCounts = !source.groupDelegation || (unreadCount === 0 && effectiveReadSequence >= sessionLastSequence)
          if ((cached.readSequence ?? 0) <= effectiveReadSequence && (cached.latestSequence ?? 0) <= sessionLastSequence) {
            host.source.setChatSourceByKey(cacheKey, {
              ...cached,
              readSequence: effectiveReadSequence,
              latestSequence: sessionLastSequence,
              ...(canApplyCounts
                ? { unreadCount, ...(unreadCount <= 0 ? { hasUnreadMention: false, unreadMentionKind: undefined } : mention) }
                : {}),
            })
          }
        }
        const delegatedSourceKey = source.groupDelegation ? await host.source.sourceScopeKey(source) : undefined
        host.realtime.emitChatClientEvent({
          type: 'read-ack',
          revision: host.realtime.nextChatClientRevision(),
          sourceRef: source.groupDelegation && cached?.sourceRef ? cached.sourceRef : sourceRef,
          ...(source.kind === 'private_chat' || source.kind === 'group_chat' ? { sourceKind: source.kind } : {}),
          sourceKey,
          ...(source.groupDelegation ? {
            delegated: true,
            ...(source.groupDelegation.workspace?.jotmoId ? { teamJotmoId: source.groupDelegation.workspace.jotmoId } : {}),
            ...(delegatedSourceKey ? { delegatedSourceKey } : {}),
          } : {}),
          effectiveReadSequence,
          unreadCount,
          latestSequence: sessionLastSequence,
          ...(mention ? { mention } : {}),
        })
        if (delegatedPartialPersonalRead) {
          // Dual-membership partial delegated read: schedule a personal display-snapshot refresh so the personal
          // directory receives authoritative personal-scope unreadCount and mention without copying team counts.
          host.realtime.scheduleChatSessionProjection(chatSessionUid, sessionLastSequence, undefined, false)
        }
        void host.realtime.refreshAttentionSummary()
        confirmedSequence = effectiveReadSequence
        return { sourceRef, effectiveReadSequence, unreadCount, latestSequence: sessionLastSequence, ...(mention ? { mention } : {}) }
      } finally { finishRead(confirmedSequence) }
    }

export async function chatSourceFromBundle(host: TimelineReaderHost, bundle: Record<string, unknown>, session: ArkmeSessionCredentials, cached: ArkmeSourceItem | undefined, timelineItems: ArkmeTimelineItem[]): Promise<ArkmeSourceItem> {
      return await host.source.chatSourceFromBundle(bundle, session, cached, timelineItems)
    }

export async function timelineMentionTargets(host: TimelineReaderHost, record: Record<string, unknown>, payload: Record<string, unknown>, viewerUserId: number, chatSessionUid: string): Promise<ArkmeTimelineMentionTarget[] | undefined> {
    const metadata = arkmeMentionMetadataFromRecord(record, payload)
    const targets: ArkmeTimelineMentionTarget[] = []
    for (const rawMention of listValue(metadata.human_mentions ?? metadata.humanMentions)) {
      const mention = objectValue(rawMention)
      const startIndex = integerLikeValue(mention.start_index ?? mention.startIndex)
      const length = integerLikeValue(mention.length)
      const displayName = stringValue(mention.display_name_snapshot ?? mention.displayNameSnapshot).trim()
      const userId = integerLikeValue(mention.user_id ?? mention.userId)
      if (startIndex < 0 || length < 2 || displayName === '') continue
      if (userId === 0) {
        targets.push({ kind: 'all', startIndex, length, displayName })
        continue
      }
      if (userId > 0) {
        targets.push({
          kind: 'member',
          startIndex,
          length,
          displayName,
          memberRef: await host.sealChatMemberRef(viewerUserId, chatSessionUid, userId),
        })
      }
    }
    for (const rawMention of listValue(metadata.bot_mentions ?? metadata.botMentions)) {
      const mention = objectValue(rawMention)
      const startIndex = integerLikeValue(mention.start_index ?? mention.startIndex)
      const length = integerLikeValue(mention.length)
      const displayName = stringValue(mention.display_name_snapshot ?? mention.displayNameSnapshot).trim()
      const botRef = stringValue(mention.bot_uid ?? mention.botUid).trim()
      if (startIndex < 0 || length < 2 || displayName === '' || botRef === '') continue
      targets.push({ kind: 'bot', startIndex, length, displayName, botRef,
        botDirectoryKey: arkmeBotDirectoryKey(viewerUserId, botRef, await host.runtime.stateStore.uniqueCode()) })
    }
    for(const raw of listValue(metadata.team_mentions)) {
      const m=objectValue(raw),startIndex=integerLikeValue(m.start_index),length=integerLikeValue(m.length),displayName=stringValue(m.display_name_snapshot)
      if(startIndex>=0&&length>=2&&displayName&&recordOwnerId(m.team_id))targets.push({kind:'team',startIndex,length,displayName})
    }
    targets.sort((left, right) => left.startIndex - right.startIndex)
    return targets.length === 0 ? undefined : targets
  }

export async function resolveTimelineHumanAvatarSnapshot(host: TimelineReaderHost, session: ArkmeSessionCredentials, senderUserId: number, relation: Record<string, unknown>, payload: Record<string, unknown>, sendAtMillis: number, historicalAvatarsToPrefetch: Array<{ ownerUserId: number; avatarRef: string }>): Promise<{ avatarRef: string; avatarSnapshot: true } | undefined> {
    const rawSnapshotAvatar = firstHistoricalAvatarSnapshotRef(
      relation.sender_avatar_url,
      objectValue(relation.extra).sender_avatar_url,
      objectValue(payload.sender_snapshot).avatar,
      payload.avatar,
    )
    if (rawSnapshotAvatar === '') return undefined
    if (senderUserId === session.userId) {
      host.profile.observeSelfMessageAvatarSnapshot?.(session, rawSnapshotAvatar, sendAtMillis)
    }
    const sealedHistorical = typeof host.profile.sealHistoricalAvatarRef === 'function'
      ? await host.profile.sealHistoricalAvatarRef(session.userId, senderUserId, rawSnapshotAvatar).catch(() => undefined)
      : undefined
    if (sealedHistorical === undefined) return undefined
    historicalAvatarsToPrefetch.push({ ownerUserId: senderUserId, avatarRef: rawSnapshotAvatar })
    return { avatarRef: sealedHistorical, avatarSnapshot: true }
  }

interface TimelineProjectionCoreOptions {
  rawItems: unknown[]
  ownerRef: string
  sourceKind?: ArkmeSourceRefPayload['kind']
  source?: ArkmeSourceRefPayload
  session: ArkmeSessionCredentials
  signal?: AbortSignal
  bundle?: Record<string, unknown>
  filterRenderableOnly: boolean
  basicPresentation: boolean
  deferBotProfiles: boolean
  prefetchHistoricalAvatars: boolean
  backgroundMediaProjection: boolean
  includeRealtimeIdentity: boolean
  includeLocalSelfQuote: boolean
  strictOptionalDecorations: boolean
  avatarMode: 'eager-fallback' | 'deferred' | 'batch-profiles' | 'snapshot-only'
}

const LEGACY_SELF_NOTE_QUOTE_PREFIX = '引用 · '

async function projectTimelineItemsCore(
  host: TimelineReaderHost,
  input: TimelineProjectionCoreOptions,
): Promise<ArkmeTimelineItem[]> {
  const items: ArkmeTimelineItem[] = []
  const candidateItems = input.filterRenderableOnly
    ? input.rawItems.filter(raw => numberValue(objectValue(objectValue(raw).record).status) === 1)
    : input.rawItems
  const deferBotProfiles = input.deferBotProfiles && !input.source?.groupDelegation && host.senderProfiles.cached !== undefined
  const botProfiles = await timelineBotDisplayProfiles(
    host, candidateItems, input.session, input.ownerRef, input.sourceKind, input.signal, input.bundle, deferBotProfiles,
  )
  const senderUserIdByIndex = new Map<number, number>()
  const historicalAvatarsToPrefetch: Array<{ ownerUserId: number; avatarRef: string }> = []
  const signingKey = await host.runtime.stateStore.uniqueCode()
  const audienceKey = input.source?.groupDelegation ? await host.source.sourceScopeKey(input.source) : undefined
  const botPresentation = deferBotProfiles ? botPresentationCodec(host, signingKey, input.session.userId, input.ownerRef) : undefined
  const botPresentationRefs = new Map<string, string>()
  const presentationRef = (uid: string) => {
    if (!botPresentation || !uid) return undefined
    const known = botPresentationRefs.get(uid)
    if (known) return known
    const ref = botPresentation.seal(uid, 'bot-sender')
    botPresentationRefs.set(uid, ref)
    return ref
  }
  const extensionSource = input.source ?? (input.ownerRef !== ''
    ? { kind: input.sourceKind ?? 'private_chat', ownerRef: input.ownerRef } as ArkmeSourceRefPayload
    : undefined)
  const backgroundMediaOption = input.backgroundMediaProjection ? { background: true } : undefined
  let representationCodec: GroupRepresentationCodec | undefined
  const readRepresentation = async (rawValue: unknown): Promise<TeamRepresentationSnapshot | undefined> => {
    if (rawValue === undefined || rawValue === null) return undefined
    representationCodec ??= new GroupRepresentationCodec(host.runtime)
    if (input.strictOptionalDecorations) {
      return await representationCodec.snapshot(rawValue, input.session.userId)
    }
    try {
      return await representationCodec.snapshot(rawValue, input.session.userId)
    } catch {
      return undefined
    }
  }
  for (const raw of candidateItems) {
    input.signal?.throwIfAborted()
    const item = objectValue(raw)
    const relation = timelineSenderRelation(item)
    const record = objectValue(item.record)
    const payload = objectValue(record.payload)
    const recordStatus = numberValue(record.status)
    const uid = stringValue(relation.record_uid ?? payload.record_uid).trim()
    if (uid === '') continue
    const relationUid = stringValue(relation.rel_uid ?? relation.relUid).trim()
    const senderUserId = recordOwnerId(relation.sender_user_id)
    const safeAvatarSenderUserId = typeof senderUserId === 'number' && senderUserId > 0 ? senderUserId : 0
    const isBot = timelineSenderIsBot(relation)
    const isMe = !isBot && senderUserId === input.session.userId
    const recordOwnerUserId = chatRecordOwnerUserId(relation, record, payload, senderUserId)
    const quickNoteDetailsSupported = chatTimelineItemSupportsQuickNoteDetails(relation, recordOwnerUserId)
    const aiPolish = host.aiPolish.timelineAiPolish(record, payload)
    const sendAtMillis = numberValue(relation.attach_at ?? payload.send_at)
    const mediaSource = input.source?.groupDelegation
      ? {
        accessRef: input.source.groupDelegation.accessRef,
        chatSessionUid: input.ownerRef,
        relationUid,
        recordOwnerUserId,
        recordUid: uid,
        version: numberValue(payload.version ?? record.version),
        audienceKey: audienceKey!,
      }
      : undefined
    const forwardChatContext = input.ownerRef !== '' && relationUid !== ''
      ? {
          chatSessionUid: input.ownerRef,
          relationUid,
          ...(recordOwnerUserId !== 0 ? { recordOwnerUserId } : {}),
        }
      : undefined
    const forwardRecords = input.basicPresentation
      ? projectForwardRecordsPreview(host.media.recordContentPayload(item), input.session.userId, sendAtMillis, host.media, undefined, mediaSource, forwardChatContext)
      : await chatForwardRecordsPreview(host, item, input.session.userId, sendAtMillis, mediaSource, forwardChatContext)
    const sharedRecording = withSharedRecordingDetailRef(host, chatSharedRecordingPreview(host, item), {
      viewerUserId: input.session.userId,
      ...(audienceKey ? { audienceKey } : {}),
      chatSessionUid: input.ownerRef,
      relationUid,
      recordOwnerUserId,
      recordUid: uid,
      senderUserId,
      sequence: integerLikeValue(relation.seq),
      signingKey,
    })
    const rawAgentSource = timelineAgentSource(relation, record, payload)
    const agentSource = isMe
      ? host.arko.currentUserAgentSourceFallback(input.session.userId, rawAgentSource)
      : rawAgentSource
    const mediaRefresh = !mediaSource && input.ownerRef !== '' && relationUid !== '' && recordOwnerUserId !== 0
      ? { kind: 'chat' as const, chatSessionUid: input.ownerRef, recordUid: uid, recordOwnerUserId, relationUid }
      : undefined
    const contentBlocks = host.media.richContentBlocks(item, input.session.userId, [], mediaSource, mediaRefresh, backgroundMediaOption)
    const extensionProjection = host.timelineExtensionProjection(
      item,
      input.session.userId,
      botProfiles,
      extensionSource,
      audienceKey,
      deferBotProfiles ? presentationRef : undefined,
      input.backgroundMediaProjection,
    )
    const senderBotPresentationRef = presentationRef(timelineSenderBotUid(relation))
    const senderName = timelineSenderName(host, relation, botProfiles)
    const mentions = await host.timelineMentionTargets(record, payload, input.session.userId, input.ownerRef)
    const captureContext = timelineCaptureContext({ ...record, ...payload })
    const recordDurationMillis = positiveNumberValue(
      payload.record_duration_millis, record.record_duration_millis,
      payload.recordDurationMillis, record.recordDurationMillis,
      payload.cost_mill_sec, record.cost_mill_sec, payload.costMillSec, record.costMillSec,
    )
    const editDurationMillis = positiveNumberValue(
      payload.edit_duration_millis, record.edit_duration_millis,
      payload.editDurationMillis, record.editDurationMillis,
      payload.incr_cost_mill_sec, record.incr_cost_mill_sec, payload.incrCostMillSec, record.incrCostMillSec,
    )
    const callRecord = await host.callHistory.timelineCallRecord(item, input.session.userId)
    const dingTalkBindNotice = parseDingTalkBindNotice(payload)
    const conversationPreview = arkmeChatConversationPreview(item, input.session.userId)
    const textContent = stringValue(payload.text_content)
    let localSelfQuote = recordExcerptPresentation(objectValue(payload.content_payload).excerpt, textContent)
    if (localSelfQuote === undefined
      && input.includeLocalSelfQuote
      && isMe
      && !input.source?.groupDelegation
      && recordStatus === 1
      && textContent.startsWith(LEGACY_SELF_NOTE_QUOTE_PREFIX)) {
      try {
        localSelfQuote = host.runtime.stateStore.selfNoteQuotes?.project(
          `${host.runtime.config.environment}:${input.session.userId}`, uid, textContent,
        )
      } catch {
        localSelfQuote = undefined
      }
    }
    const representation = await readRepresentation(relation.representation)
    const originRepresentation = await readRepresentation(payload.origin_representation)
    const mentionsViewer = !isMe
      && arkmeMentionMetadataMentionsViewer(record, payload, input.session.userId, input.source?.groupDelegation?.teamId)
    const itemIndex = items.push({
      ...(recordStatus === 1 ? recordDeletionCapability({
        userId: input.session.userId,
        sourceKind: input.sourceKind ?? '',
        sourceOwnerRef: input.ownerRef,
        ...(audienceKey ? { audienceKey } : {}),
        recordUid: uid,
        recordVersion: numberValue(payload.version),
        recordOwnerUserId: numberValue(payload.owner_user_id),
        isMe: senderUserId === input.session.userId,
        status: numberValue(payload.status),
      }, signingKey) : {}),
      itemUid: uid,
      ...(Number.isSafeInteger(Number(recordOwnerUserId)) && Number(recordOwnerUserId) > 0
        ? { excerptSource: { kind: 'record' as const, record_uid: uid, owner_user_id: Number(recordOwnerUserId), ...(relationUid ? { chat_session_uid: input.ownerRef, relation_uid: relationUid } : {}) } }
        : {}),
      ...(input.includeRealtimeIdentity && relationUid !== '' ? {
        timelineEventId: chatTimelineEventId(signingKey, input.session.userId, host.runtime.config.environment, input.ownerRef, `message:${input.ownerRef}:${relationUid}`),
        timelineOrderTie: relationUid,
      } : {}),
      ...((input.includeRealtimeIdentity ? relationUid !== '' : input.basicPresentation) && recordOwnerUserId !== 0 ? { recordOwnerUserId } : {}),
      ...(relationUid === '' ? {} : {
        timelineItemKey: await host.source.chatTimelineItemKey(input.session.userId, input.ownerRef, relationUid, signingKey),
      }),
      ...(input.sourceKind !== 'group_chat' || relationUid === '' || isMe ? {} : {
        messageRef: host.sealMessageRef(input.session.userId, input.ownerRef, relationUid, signingKey, audienceKey),
        messageWithdrawalRef: host.sealMessageWithdrawalRef(
          input.session.userId, input.ownerRef, relationUid, signingKey, audienceKey,
        ),
      }),
      ...(relationUid === '' ? {} : {
        messageActionRef: host.sealMessageActionRef(host.messageActionRefPayload({
          sourceKind: 'chat_relation',
          ...(audienceKey ? { audienceKey } : {}),
          userId: input.session.userId,
          sourceOwnerRef: input.ownerRef,
          chatSessionUid: input.ownerRef,
          relationUid,
          recordOwnerUserId,
          recordUid: uid,
          senderUserId,
          senderName,
          title: stringValue(payload.title),
          textContent,
          textFormat: isBot ? 'markdown' : arkmeRecordTextFormat(payload),
          sendAtMillis,
          sourceSequence: numberValue(relation.seq),
          templateKind: numberValue(payload.template_kind),
          displayKind: numberValue(payload.display_kind),
          contentBlocks,
        }), signingKey),
      }),
      ...(quickNoteDetailsSupported ? {} : { quickNoteDetailsSupported: false }),
      ...(!isBot && senderUserId !== 0 ? { memberRef: await host.sealChatMemberRef(input.session.userId, input.ownerRef, senderUserId) } : {}),
      senderName,
      ...(agentSource === undefined ? {} : { agentSource }),
      ...(isBot ? { senderKind: 'bot' as const } : {}),
      ...(isBot && timelineSenderBotUid(relation) ? {
        senderBotDirectoryKey: arkmeBotDirectoryKey(input.session.userId, timelineSenderBotUid(relation), signingKey),
        ...(senderBotPresentationRef ? { senderBotPresentationRef } : {}),
      } : {}),
      ...(isBot ? timelineBotAvatar(host, relation, botProfiles, input.session.userId) : {}),
      isMe,
      ...(isBot && senderUserId === input.session.userId ? { isIncomingForRead: false } : {}),
      ...(callRecord === undefined ? {} : { callRecord }),
      ...(mentionsViewer ? { mentionsViewer: true } : {}),
      ...(representation ? { representation } : {}),
      ...(originRepresentation ? { originRepresentation } : {}),
      ...(mentions === undefined ? {} : { mentions }),
      sendAtMillis,
      title: stringValue(payload.title),
      textContent,
      ...(localSelfQuote ? { localSelfQuote } : {}),
      textFormat: arkmeRecordTextFormat(payload),
      ...(conversationPreview === '' ? {} : { conversationPreview }),
      status: recordStatus,
      ...(relation.audit_status === undefined || relation.audit_status === null ? {} : { auditStatus: numberValue(relation.audit_status) }),
      sequence: numberValue(relation.seq),
      ...(numberValue(record.version ?? payload.version) > 0 ? { recordVersion: numberValue(record.version ?? payload.version) } : {}),
      ...(aiPolish === undefined ? {} : { aiPolish }),
      ...(recordManualEditFact(item) === undefined ? {} : { hasManualEdit: recordManualEditFact(item) }),
      ...(forwardRecords === undefined ? {} : { forwardRecords }),
      ...(sharedRecording === undefined ? {} : { sharedRecording }),
      ...(dingTalkBindNotice === undefined ? {} : { dingTalkBindNotice }),
      ...(extensionProjection === undefined ? {} : extensionProjection),
      templateKind: numberValue(payload.template_kind),
      displayKind: numberValue(payload.display_kind),
      ...(numberValue(payload.display_kind) === 2 ? (() => {
        const mailCard = parseArkmeMailCardMetadata(payload)
        return mailCard ? { mailCard } : {}
      })() : {}),
      version: numberValue(payload.version ?? record.version),
      updateAtMillis: numberValue(payload.update_at ?? record.update_at),
      ...(recordDurationMillis === undefined ? {} : { recordDurationMillis }),
      ...(editDurationMillis === undefined ? {} : { editDurationMillis }),
      ...(captureContext === undefined ? {} : { captureContext }),
      contentBlocks,
      ...(host.media.recordMediaUnavailable(item, contentBlocks) ? { mediaUnavailable: true } : {}),
      ...(host.media.recordMediaUnavailable(item, contentBlocks, true) ? { attachmentSnapshotUnavailable: true } : {}),
    }) - 1
    if (!isBot && safeAvatarSenderUserId > 0) {
      const snapshotAvatar = await resolveTimelineHumanAvatarSnapshot(
        host, input.session, safeAvatarSenderUserId, relation, payload, sendAtMillis, historicalAvatarsToPrefetch,
      )
      if (snapshotAvatar !== undefined) {
        items[itemIndex]!.avatarRef = snapshotAvatar.avatarRef
        items[itemIndex]!.avatarSnapshot = true
      } else if (input.avatarMode === 'eager-fallback') {
        items[itemIndex]!.avatarRef = await host.profile.sealProfileImageRef(input.session.userId, safeAvatarSenderUserId)
      } else {
        senderUserIdByIndex.set(itemIndex, safeAvatarSenderUserId)
      }
    }
  }
  if (historicalAvatarsToPrefetch.length > 0 && input.prefetchHistoricalAvatars) {
    host.profile.prefetchHistoricalAvatars?.(historicalAvatarsToPrefetch, input.session)
  }
  if (input.avatarMode === 'deferred') {
    const refs = new Map<number, string>()
    for (const [index, userId] of senderUserIdByIndex) {
      let ref = refs.get(userId)
      if (ref === undefined) {
        ref = await host.profile.sealProfileImageRef(input.session.userId, userId)
        refs.set(userId, ref)
      }
      items[index]!.avatarRef = ref
    }
    input.signal?.throwIfAborted()
    host.profile.prefetchTimelineAvatars(refs.keys(), input.session)
  } else if (input.avatarMode === 'batch-profiles') {
    try {
      const profiles = await host.profile.publicProfilesByUserIds([...new Set(senderUserIdByIndex.values())], input.session, input.signal)
      for (const [index, senderUserId] of senderUserIdByIndex) {
        const publicProfile = profiles.get(senderUserId)
        if (publicProfile === undefined || items[index] === undefined) continue
        items[index].avatarRef = await host.profile.sealProfileImageRef(input.session.userId, senderUserId, publicProfile.avatarUrl)
      }
    } catch {
      // Avatar decoration is optional; member references and record content remain usable.
    }
  }
  hydrateTimelineExtensionParents(host, items)
  return items
}

export async function chatTimelineItems(
  host: TimelineReaderHost,
  data: Record<string, unknown>,
  session: ArkmeSessionCredentials,
  chatSessionUid: string,
  projectedSourceKind?: 'private_chat' | 'group_chat',
  bundle?: Record<string, unknown>,
  signal?: AbortSignal,
  options: { prefetchHistoricalAvatars?: boolean; backgroundMediaProjection?: boolean } = {},
): Promise<ArkmeTimelineItem[]> {
  return await projectTimelineItemsCore(host, {
    rawItems: listValue(data.items),
    ownerRef: chatSessionUid,
    ...(projectedSourceKind === undefined ? {} : { sourceKind: projectedSourceKind }),
    session,
    ...(signal === undefined ? {} : { signal }),
    ...(bundle === undefined ? {} : { bundle }),
    filterRenderableOnly: false,
    basicPresentation: false,
    deferBotProfiles: false,
    prefetchHistoricalAvatars: options.prefetchHistoricalAvatars !== false,
    backgroundMediaProjection: options.backgroundMediaProjection === true,
    includeRealtimeIdentity: true,
    includeLocalSelfQuote: false,
    strictOptionalDecorations: false,
    avatarMode: 'eager-fallback',
  })
}

export async function relatedQuickNoteLocator(host: TimelineReaderHost, sourceRef: string, messageActionRef: string): Promise<ArkmeRelatedQuickNoteSourceLocator> {
      const session = await host.runtime.requireSession()
      const normalizedSourceRef = sourceRef.trim()
      const source = await host.source.openSourceRef(normalizedSourceRef, session.userId)
      const reference = await host.openMessageActionRef(messageActionRef, session.userId, source)
      const ownerUserId = reference.recordOwnerUserId !== 0
        ? reference.recordOwnerUserId
        : reference.senderUserId
      if (recordOwnerId(ownerUserId) === 0) {
        throw new ArkmePluginError('related-quick-note-source-invalid', '当前快记缺少作者定位，请刷新后重试', false, 409)
      }
      return {
        viewerUserId: session.userId,
        sourceRef: normalizedSourceRef,
        sourceOwnerRef: source.ownerRef,
        contextType: reference.sourceKind === 'chat_relation' ? 'chat' : 'record',
        recordUid: reference.recordUid,
        recordOwnerUserId: ownerUserId,
        chatSessionUid: reference.sourceKind === 'chat_relation' ? reference.chatSessionUid : '',
      }
    }

export async function chatForwardRecordsPreview(
  host: TimelineReaderHost,
  raw: unknown,
  viewerUserId: number,
  fallbackCreatedAtMillis: number,
  source?: ArkmeChatMediaSource,
  forwardChatContext?: { readonly chatSessionUid: string; readonly relationUid: string },
): Promise<ArkmeTimelineItem['forwardRecords'] | undefined> {
    return await projectForwardRecordsWithAvatars(host.media.recordContentPayload(raw), viewerUserId,
      fallbackCreatedAtMillis, host.media, host.profile, source, forwardChatContext)
  }

export function chatSharedRecordingPreview(host: TimelineReaderHost, raw: unknown): ArkmeTimelineItem['sharedRecording'] | undefined {
    const contentPayload = host.media.recordContentPayload(raw)
    const direct = sharedRecordingPreviewFromPayload(host, contentPayload)
    if (direct !== undefined) return direct

    const root = objectValue(raw)
    const relation = objectValue(root.relation)
    const relationPayload = parsedObject(
      relation.render_content_payload ?? relation.renderContentPayload
        ?? root.render_content_payload ?? root.renderContentPayload,
    )
    const relationDirect = sharedRecordingPreviewFromPayload(host, relationPayload)
    if (relationDirect !== undefined) return relationDirect
    const relationRenderKind = stringValue(relationPayload.render_kind ?? relationPayload.renderKind).trim()
    if (relationRenderKind !== 'shared_recording_memory') return undefined

    const record = objectValue(root.record)
    const recordPayload = parsedObject(record.payload)
    const recordPayloadContent = parsedObject(recordPayload.content_payload ?? recordPayload.contentPayload)
    const recordContentPayload = parsedObject(record.content_payload ?? record.contentPayload)
    const rootPayload = parsedObject(root.payload)
    const rootContentPayload = parsedObject(root.content_payload ?? root.contentPayload)
    const candidates = [
      contentPayload,
      recordPayload,
      recordPayloadContent,
      recordContentPayload,
      rootPayload,
      rootContentPayload,
    ]
    for (const candidate of candidates) {
      const body = objectValue(candidate.shared_recording ?? candidate.sharedRecording)
      const payload = Object.keys(body).length === 0 ? candidate : body
      if (!sharedRecordingSourceDigestCompatible(host, payload, relationPayload)) continue
      const projection = sharedRecordingPreviewFromPayload(host, {
        ...payload,
        ...relationPayload,
        render_kind: 'shared_recording_memory',
      })
      if (projection !== undefined) return projection
    }
    return undefined
  }

export function sharedRecordingParticipantsFromPayload(host: TimelineReaderHost, payload: Record<string, unknown>): ArkmeSharedRecordingParticipant[] {
    const participants = listValue(payload.participants)
    const mobileParticipants = listValue(payload.participant_ls ?? payload.participantLs)
    const speakers = listValue(payload.speaker_ls ?? payload.speakerLs ?? payload.speakers)
    const values = participants.length > 0 ? participants : mobileParticipants.length > 0 ? mobileParticipants : speakers
    return values.flatMap(value => {
      if (typeof value === 'string') {
        const displayName = value.trim()
        return displayName === '' ? [] : [{ displayName, role: 0 } satisfies ArkmeSharedRecordingParticipant]
      }
      const participant = objectValue(value)
      const displayName = stringValue(
        participant.display_name ?? participant.displayName
        ?? participant.nick_name ?? participant.nickName
        ?? participant.speaker_name ?? participant.speakerName
        ?? participant.name,
      ).trim()
      if (displayName === '') return []
      const refUserId = integerLikeValue(
        participant.ref_user_id ?? participant.refUserId ?? participant.ref_usr_id ?? participant.refUsrId,
      )
      return [{
        ...(refUserId > 0 ? { refUserId } : {}),
        displayName,
        role: Math.max(0, integerLikeValue(participant.role)),
      } satisfies ArkmeSharedRecordingParticipant]
    })
  }

export function sharedRecordingTranscriptFromPayload(host: TimelineReaderHost, payload: Record<string, unknown>): string {
    const direct = stringValue(
      payload.transcript ?? payload.transcript_text ?? payload.transcriptText
      ?? payload.original_text ?? payload.originalText,
    ).trim()
    if (direct !== '') return direct
    for (const key of ['transcript_ls', 'transcriptLs', 'transcript_segments', 'transcriptSegments', 'asr_ls', 'asrLs']) {
      const lines = listValue(payload[key]).flatMap(value => {
        if (typeof value === 'string') {
          const line = value.trim()
          return line === '' ? [] : [line]
        }
        const segment = objectValue(value)
        const text = stringValue(
          segment.text ?? segment.text_content ?? segment.textContent
          ?? segment.transcript ?? segment.content,
        ).trim()
        if (text === '') return []
        const speakerName = stringValue(
          segment.speaker_name ?? segment.speakerName
          ?? segment.speaker_label ?? segment.speakerLabel
          ?? segment.nick_name ?? segment.nickName
          ?? segment.display_name ?? segment.displayName,
        ).trim()
        return [speakerName === '' ? text : `${speakerName}：${text}`]
      })
      if (lines.length > 0) return lines.join('\n')
    }
    return ''
  }

export function sharedRecordingPreviewFromPayload(host: TimelineReaderHost, payload: Record<string, unknown>, depth = 0): ArkmeTimelineItem['sharedRecording'] | undefined {
    const renderKind = stringValue(payload.render_kind ?? payload.renderKind).trim()
    if (renderKind === 'shared_recording_memory') {
      const sourceDigest = stringValue(payload.source_digest ?? payload.sourceDigest).trim()
      const title = stringValue(payload.title ?? payload.orig_name ?? payload.origName).trim()
      const summary = stringValue(
        payload.summary ?? payload.summary_text ?? payload.summaryText ?? payload.content_summary ?? payload.contentSummary,
      ).trim()
      const displayAtMillis = integerLikeValue(payload.display_at ?? payload.displayAt)
      if (sourceDigest === '' || title === '' || summary === '' || displayAtMillis <= 0) return undefined
      const transcript = sharedRecordingTranscriptFromPayload(host, payload)
      return {
        sourceDigest,
        sharedByUserId: Math.max(0, integerLikeValue(payload.shared_by_user_id ?? payload.sharedByUserId)),
        sharedAtMillis: Math.max(0, integerLikeValue(payload.shared_at ?? payload.sharedAt)),
        displayAtMillis,
        endAtMillis: Math.max(0, integerLikeValue(payload.end_at ?? payload.endAt)),
        timeRangeText: stringValue(payload.time_range_text ?? payload.timeRangeText).trim(),
        title,
        summary,
        ...(transcript === '' ? {} : { transcript }),
        transcriptAvailable: transcript !== '',
        participants: sharedRecordingParticipantsFromPayload(host, payload),
      }
    }
    if (renderKind !== '' || depth >= 4) return undefined
    for (const key of [
      'shared_recording', 'sharedRecording',
      'content_payload', 'contentPayload',
      'record_payload', 'recordPayload',
      'fallback_content_payload', 'fallbackContentPayload',
      'payload', 'extra',
    ]) {
      const nested = parsedObject(payload[key])
      if (Object.keys(nested).length === 0) continue
      const projection = sharedRecordingPreviewFromPayload(host, nested, depth + 1)
      if (projection !== undefined) return projection
    }
    return undefined
  }

export function sharedRecordingSourceDigestCompatible(host: TimelineReaderHost, left: Record<string, unknown>, right: Record<string, unknown>): boolean {
    const leftDigest = stringValue(left.source_digest ?? left.sourceDigest).trim()
    const rightDigest = stringValue(right.source_digest ?? right.sourceDigest).trim()
    return leftDigest === '' || rightDigest === '' || leftDigest === rightDigest
  }

export function withSharedRecordingDetailRef(host: TimelineReaderHost, recording: ArkmeSharedRecordingPreview | undefined, input: {
      viewerUserId: number
      audienceKey?: string
      chatSessionUid: string
      relationUid: string
      recordOwnerUserId: RecordOwnerId
      recordUid: string
      senderUserId: RecordOwnerId
      sequence: number
      signingKey: string
    }): ArkmeSharedRecordingPreview | undefined {
    if (recording === undefined) return undefined
    const recordUid = input.recordUid.trim()
    const recordOwnerUserId = input.recordOwnerUserId !== 0
      ? input.recordOwnerUserId
      : recording.sharedByUserId > 0
        ? recording.sharedByUserId
        : input.senderUserId
    const chatSessionUid = input.chatSessionUid.trim()
    if (chatSessionUid === '' || recordUid === '' || recordOwnerUserId === 0) return recording
    return {
      ...recording,
      detailRef: sealSharedRecordingDetailRef(host, {
        version: 1,
        viewerUserId: input.viewerUserId,
        ...(input.audienceKey ? { audienceKey: input.audienceKey } : {}),
        chatSessionUid,
        relationUid: input.relationUid.trim(),
        recordOwnerUserId: recordOwnerId(recordOwnerUserId),
        recordUid,
        sequence: Math.max(0, Math.trunc(input.sequence)),
      }, input.signingKey),
    }
  }

export function sealSharedRecordingDetailRef(host: TimelineReaderHost, payload: ArkmeSharedRecordingDetailRefPayload, signingKey: string): string {
    const encoded = encodeOpaqueJson(payload)
    const signature = createHmac('sha256', signingKey).update(encoded).digest('base64url')
    return `arkme-shared-recording-detail-v1.${encoded}.${signature}`
  }

export async function openSharedRecordingDetailRef(host: TimelineReaderHost, detailRef: string, expectedViewerUserId: number): Promise<ArkmeSharedRecordingDetailRefPayload> {
    const parts = detailRef.trim().split('.')
    if (parts.length !== 3 || parts[0] !== 'arkme-shared-recording-detail-v1') {
      throw new ArkmePluginError('shared-recording-detail-ref-invalid', '共享录音详情引用无效，请刷新后重试', false)
    }
    const encoded = parts[1] ?? ''
    const supplied = Buffer.from(parts[2] ?? '', 'base64url')
    const expected = createHmac('sha256', await host.runtime.stateStore.uniqueCode()).update(encoded).digest()
    if (supplied.length !== expected.length || !timingSafeEqual(supplied, expected)) {
      throw new ArkmePluginError('shared-recording-detail-ref-invalid', '共享录音详情引用无效，请刷新后重试', false)
    }
    let parsed: Record<string, unknown>
    try { parsed = objectValue(decodeOpaqueJson(encoded)) }
    catch (error) {
      throw new ArkmePluginError('shared-recording-detail-ref-invalid', '共享录音详情引用无效，请刷新后重试', false, 400, { cause: error })
    }
    const result: ArkmeSharedRecordingDetailRefPayload = {
      ...(parsed.audienceKey === undefined ? {} : { audienceKey: stringValue(parsed.audienceKey) }),
      version: 1,
      viewerUserId: integerLikeValue(parsed.viewerUserId),
      chatSessionUid: stringValue(parsed.chatSessionUid).trim(),
      relationUid: stringValue(parsed.relationUid).trim(),
      recordOwnerUserId: recordOwnerId(parsed.recordOwnerUserId),
      recordUid: stringValue(parsed.recordUid).trim(),
      sequence: Math.max(0, integerLikeValue(parsed.sequence)),
    }
    if ((parsed.audienceKey !== undefined && (!result.audienceKey || result.audienceKey.length > 256)) || parsed.version !== 1 || result.viewerUserId !== expectedViewerUserId || result.chatSessionUid === ''
      || result.recordUid === '' || result.recordOwnerUserId === 0) {
      throw new ArkmePluginError('shared-recording-detail-ref-invalid', '共享录音详情引用与当前账号不匹配，请刷新后重试', false, 403)
    }
    return result
  }

export async function calendarSharedRecordingPreview(host: TimelineReaderHost, raw: unknown, session: ArkmeSessionCredentials): Promise<ArkmeSharedRecordingPreview | undefined> {
    // Record stores a strict text envelope without Chat's relation-only render_kind.
    // Recognize that documented shape explicitly instead of requiring a chat card DTO.
    const payload = host.media.recordContentPayload(raw)
    const snapshot = objectValue(payload.shared_recording)
    const canonical = integerLikeValue(payload.payload_kind) === 1 && integerLikeValue(payload.schema_version) === 1
      && integerLikeValue(payload.text_state) === 1 && integerLikeValue(snapshot.schema_version) === 1
      && integerLikeValue(snapshot.shared_by_user_id) > 0
      ? sharedRecordingPreviewFromPayload(host, { ...snapshot, render_kind: 'shared_recording_memory' }) : undefined
    const recording = canonical ?? chatSharedRecordingPreview(host, raw)
    if (!recording) return undefined
    const item = objectValue(raw), core = objectValue(item.record_core), chat = objectValue(item.chat_core)
    // The detail endpoint checks the live Chat relation, even for a calendar-visible Record.
    const { transcript: _transcript, ...summary } = recording
    const signingKey = await host.runtime.stateStore.uniqueCode()
    if ((await host.runtime.requireSession()).userId !== session.userId) throw new ArkmePluginError('account-changed', '账号已变化，请重新打开日历', false, 409)
    return withSharedRecordingDetailRef(host, summary, {
      viewerUserId: session.userId,
      chatSessionUid: stringValue(chat.chat_session_uid || core.origin_container_ref),
      recordUid: stringValue(item.record_uid ?? core.record_uid),
      recordOwnerUserId: recordOwnerId(core.owner_user_id ?? item.owner_user_id),
      senderUserId: recordOwnerId(core.creator_user_id ?? item.creator_user_id),
      relationUid: '', sequence: 0,
      signingKey,
    })
  }

export async function sharedRecordingDetail(host: TimelineReaderHost, detailRef: string, options: { sourceRef?: string; signal?: AbortSignal } = {}): Promise<ArkmeSharedRecordingPreview> {
    const session = await host.runtime.requireSession()
    const reference = await openSharedRecordingDetailRef(host, detailRef, session.userId)
    const source = await host.scopedMessageSource(reference, session, options.sourceRef)
    const read = (path:string, body:Record<string,unknown>, actor:ArkmeSessionCredentials, signal?:AbortSignal, options?:Parameters<ServiceRuntime['authenticatedChatPost']>[4]) => source ? sourceChatPost<Record<string,unknown>>(host, source,path,body,actor,signal,options) : host.runtime.authenticatedChatPost<Record<string,unknown>>(path,body,actor,signal,options)
    const data = await read(
      '/api/v1/chats/records/detail',
      {
        chat_session_uid: reference.chatSessionUid,
        record_uid: reference.recordUid,
        record_owner_user_id: reference.recordOwnerUserId,
        ...(reference.relationUid === '' ? {} : { rel_uid: reference.relationUid }),
        ...(reference.sequence <= 0 ? {} : { seq: reference.sequence }),
      },
      session,
      options.signal,
      {
        lane: 'interactive-read',
        key: `shared-recording-detail:${reference.chatSessionUid}:${reference.recordUid}:${String(reference.sequence)}`,
        cacheMs: 0,
        failureCooldownMs: 2_000,
      },
    )
    options.signal?.throwIfAborted()
    if ((await host.runtime.requireSession()).userId !== session.userId) throw new ArkmePluginError('account-changed', '账号已变化，请重新读取共享录音', false, 409)
    const projection = chatSharedRecordingPreview(host, objectValue(data.item)) ?? chatSharedRecordingPreview(host, data)
    if (projection === undefined) {
      throw new ArkmePluginError('shared-recording-detail-unavailable', '共享录音详情暂时无法读取，请稍后重试', true, 502)
    }
    return { ...projection, detailRef }
  }

export async function projectChatRecallSender(host: TimelineReaderHost, payload: Record<string, unknown>, source: ArkmeSourceRefPayload, session: ArkmeSessionCredentials, signingKey?: string) {
    const senderUserId = recordOwnerId(payload.sender_user_id)
    return {
      senderName: timelineSenderName(host, payload, new Map()), isMe: payload.own === true,
      ...(senderUserId ? { memberRef: await host.sealChatMemberRef(session.userId, source.ownerRef, senderUserId, signingKey) } : {}),
    }
  }

export async function projectChatTimelineItems(
  host: TimelineReaderHost,
  rawItems: unknown[],
  source: ArkmeSourceRefPayload,
  session: ArkmeSessionCredentials,
  signal?: AbortSignal,
  options: { basicPresentation?: boolean; deferHumanAvatars?: boolean; deferBotProfiles?: boolean } = {},
): Promise<ArkmeTimelineItem[]> {
  return await projectTimelineItemsCore(host, {
    rawItems,
    ownerRef: source.ownerRef,
    sourceKind: source.kind,
    source,
    session,
    ...(signal === undefined ? {} : { signal }),
    filterRenderableOnly: true,
    basicPresentation: options.basicPresentation === true,
    deferBotProfiles: options.deferBotProfiles === true,
    prefetchHistoricalAvatars: options.basicPresentation !== true,
    backgroundMediaProjection: false,
    includeRealtimeIdentity: false,
    includeLocalSelfQuote: true,
    strictOptionalDecorations: true,
    avatarMode: options.deferHumanAvatars
      ? 'deferred'
      : options.basicPresentation
        ? 'snapshot-only'
        : 'batch-profiles',
  })
}

export async function timelineBotDisplayProfiles(host: TimelineReaderHost, rawItems: unknown[], session: ArkmeSessionCredentials, chatSessionUid: string, sourceKind: ArkmeSourceRefPayload['kind'] | undefined, signal?: AbortSignal, knownBundle?: Record<string, unknown>, cacheOnly = false, uncached = false): Promise<BotDisplayProfiles> {
    const botIds = new Set(rawItems.flatMap(raw => {
      const item = objectValue(raw)
      if (numberValue(objectValue(item.record).status) !== 1) return []
      const preview = objectValue(item.extension_parent_preview ?? item.extensionParentPreview)
      return [timelineSenderBotUid(timelineSenderRelation(item)), timelineSenderBotUid(timelineSenderRelation(preview))].filter(Boolean)
    }))
    const input = { botUids: botIds, chatSessionUid, isGroup: sourceKind === 'group_chat', ...(uncached ? { uncached: true } : {}),
      ...(knownBundle === undefined ? {} : { snapshot: botDisplaySnapshot(knownBundle) }) }
    return cacheOnly && host.senderProfiles.cached
      ? await host.senderProfiles.cached(input, session)
      : await host.senderProfiles.read(input, session, signal)
  }

export function botPresentationCodec(host: TimelineReaderHost, key: string, userId: number, chatSessionUid: string): TimelineTokenCodec {
    return new TimelineTokenCodec(key, JSON.stringify([host.runtime.config.environment, userId, chatSessionUid]))
  }

export async function timelineBotPresentations(host: TimelineReaderHost, sourceRef: string, refs: unknown, signal?: AbortSignal) {
    if (!Array.isArray(refs) || refs.length === 0 || refs.length > 100
      || refs.some(ref => typeof ref !== 'string' || !ref || ref.length > 4096)) {
      throw new ArkmePluginError('bot-senders-invalid', '机器人资料引用无效', false, 400)
    }
    const session = await host.runtime.requireSession()
    const source = await host.source.openSourceRef(sourceRef, session.userId)
    if (source.groupDelegation || source.kind !== 'private_chat' && source.kind !== 'group_chat') {
      throw new ArkmePluginError('bot-senders-source-invalid', '会话不支持读取机器人资料', false, 400)
    }
    const codec = botPresentationCodec(host, await host.runtime.stateStore.uniqueCode(), session.userId, source.ownerRef)
    const entries = [...new Set<string>(refs)].map(ref => ({ ref, uid: codec.open(ref, 'bot-sender') }))
    const profiles = await host.senderProfiles.read({
      botUids: new Set(entries.map(({ uid }) => uid)), chatSessionUid: source.ownerRef, isGroup: source.kind === 'group_chat',
    }, session, signal)
    signal?.throwIfAborted()
    const current = await host.runtime.requireSession()
    if (current.userId !== session.userId || current.refreshToken !== session.refreshToken) {
      throw new ArkmePluginError('read-account-changed', '登录账号已变化，请重新读取', false, 409)
    }
    return entries.flatMap(({ ref, uid }) => {
      const profile = profiles.get(uid)
      return profile ? [{ ref, senderName: profile.displayName,
        ...host.bot.botAvatarProjection({ avatar_url: profile.avatarUrl }, session.userId, uid) }] : []
    })
  }

export function timelineSenderName(host: TimelineReaderHost, relation: Record<string, unknown>, profiles: BotDisplayProfiles): string {
    if (!timelineSenderIsBot(relation)) return stringValue(relation.display_name_snapshot ?? relation.displayNameSnapshot).trim() || 'Arkme用户'
    return botDisplayName(profiles, timelineSenderBotUid(relation))
  }

export function timelineBotAvatar(host: TimelineReaderHost, relation: Record<string, unknown>, profiles: BotDisplayProfiles, viewerUserId: number): { avatarRef?: string } {
    const botUid = timelineSenderBotUid(relation)
    if (botUid === '') return {}
    const avatarUrl = stringValue(relation.sender_avatar_url).trim()
      || profiles.get(botUid)?.avatarUrl || ''
    return avatarUrl === '' ? {} : host.bot.botAvatarProjection({ avatar_url: avatarUrl }, viewerUserId, botUid)
  }

export function timelineExtensionProjection(host: TimelineReaderHost, item: Record<string, unknown>, viewerUserId: number, botProfiles: BotDisplayProfiles, source?:ArkmeSourceRefPayload, audienceKey?:string, presentationRef?: (uid: string) => string | undefined, backgroundMediaProjection = false): Pick<ArkmeTimelineItem, 'extensionParentRecordUid' | 'extensionParent'> | undefined {
    const edge = objectValue(item.extension_edge ?? item.extensionEdge)
    const quoteProjection = projectedMessageQuote(edge.quote_reply ?? item.quote_reply, item.extension_projection_state === 'unavailable' ? 'unavailable' : edge.quote_reply_state ?? item.quote_reply_state)
    const preview = objectValue(item.extension_parent_preview ?? item.extensionParentPreview)
    const previewRelation = timelineSenderRelation(preview)
    const senderBotPresentationRef = presentationRef?.(timelineSenderBotUid(previewRelation))
    const previewRecord = objectValue(preview.record)
    const previewPayload = objectValue(previewRecord.payload)
    const parentRecordUid = stringValue(
      edge.parent_record_uid ?? edge.parentRecordUid
      ?? previewRelation.record_uid ?? previewRelation.recordUid
      ?? previewPayload.record_uid ?? previewPayload.recordUid,
    ).trim()
    if (parentRecordUid === '') return undefined
    const thought = thoughtReplyFromWire(edge.thought_reply)
    if (thought) return { extensionParentRecordUid: parentRecordUid, extensionParent: {
      itemUid: parentRecordUid, senderName:'Arko', title:'', textContent:thought.content, textFormat:'plain',
      ...(recordOwnerId(edge.parent_record_owner_user_id) ? { recordOwnerUserId: recordOwnerId(edge.parent_record_owner_user_id) } : {}),
    } }
    const previewRecordUid = stringValue(
      previewRelation.record_uid ?? previewRelation.recordUid
      ?? previewPayload.record_uid ?? previewPayload.recordUid,
    ).trim()
    if (previewRecordUid === '' || previewRecordUid !== parentRecordUid) {
      return { extensionParentRecordUid: parentRecordUid, ...(quoteProjection.quoteState === undefined ? {} : { extensionParent: {
        itemUid: parentRecordUid, senderName: timelineSenderName(host, previewRelation, botProfiles), title: '', textContent: '',
        ...(senderBotPresentationRef ? { senderBotPresentationRef } : {}),
        ...quoteProjection,
        ...(recordOwnerId(edge.parent_record_owner_user_id) ? { recordOwnerUserId: recordOwnerId(edge.parent_record_owner_user_id) } : {}),
      } }) }
    }
    const recordOwnerUserId = recordOwnerId(
      previewRelation.record_owner_user_id ?? previewRelation.recordOwnerUserId
      ?? edge.parent_record_owner_user_id ?? edge.parentRecordOwnerUserId,
    )
    const mediaSource=source?.groupDelegation?{accessRef:source.groupDelegation.accessRef,chatSessionUid:source.ownerRef,relationUid:stringValue(previewRelation.rel_uid),recordOwnerUserId,recordUid:previewRecordUid,version:numberValue(previewPayload.version??previewRecord.version),audienceKey:audienceKey??''}:undefined
    const previewRelUid = stringValue(previewRelation.rel_uid ?? previewRelation.relUid).trim()
    const mediaRefresh = !mediaSource && source?.ownerRef && previewRelUid !== '' && recordOwnerUserId !== 0
      ? { kind: 'chat' as const, chatSessionUid: source.ownerRef, recordUid: previewRecordUid, recordOwnerUserId, relationUid: previewRelUid }
      : undefined
    const contentBlocks = host.media.richContentBlocks(
      preview,
      viewerUserId,
      [],
      mediaSource,
      mediaRefresh,
      backgroundMediaProjection ? { background: true } : undefined,
    )
    const sequence = Math.trunc(numberValue(previewRelation.seq))
    const sendAtMillis = numberValue(previewRelation.attach_at ?? previewRelation.attachAt)
    return {
      extensionParentRecordUid: parentRecordUid,
      extensionParent: {
        ...quoteProjection,
        itemUid: parentRecordUid,
        senderName: timelineSenderName(host, previewRelation, botProfiles),
        ...(senderBotPresentationRef ? { senderBotPresentationRef } : {}),
        title: quoteProjection.quoteState === 'unavailable' ? '' : stringValue(previewPayload.title),
        textContent: quoteProjection.quoteState === 'unavailable' ? '' : stringValue(previewPayload.text_content ?? previewPayload.textContent),
        ...(recordOwnerUserId !== 0 ? { recordOwnerUserId } : {}),
        ...(sequence > 0 ? { sequence } : {}),
        ...(sendAtMillis > 0 ? { sendAtMillis } : {}),
        contentBlocks: quoteProjection.quoteState === 'unavailable' ? [] : contentBlocks,
      },
    }
  }

export function hydrateTimelineExtensionParents(host: TimelineReaderHost, items: ArkmeTimelineItem[]): void {
    const itemByUid = new Map(items.map(item => [item.itemUid, item]))
    for (const item of items) {
      const parentRecordUid = item.extensionParentRecordUid?.trim() ?? ''
      if (parentRecordUid === '' || item.extensionParent !== undefined) continue
      const parent = itemByUid.get(parentRecordUid)
      if (parent === undefined || parent.itemUid === item.itemUid) continue
      item.extensionParent = {
        itemUid: parent.itemUid,
        senderName: parent.senderName,
        ...(parent.senderBotPresentationRef ? { senderBotPresentationRef: parent.senderBotPresentationRef } : {}),
        title: parent.title,
        textContent: parent.textContent,
        textFormat: parent.textFormat ?? 'plain',
        ...(parent.contentBlocks === undefined ? {} : { contentBlocks: parent.contentBlocks }),
      }
    }
  }
