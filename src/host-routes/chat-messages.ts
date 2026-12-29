import { type HostRouteContext, type HostRouteTable, MAX_MESSAGE_ACTION_REF_CHARS, MAX_MESSAGE_WITHDRAWAL_REF_CHARS, aiPolishThreadMessagesParam, booleanParam, botMentionsParam, botRefsParam, captureContextParam, conversationDirectoryEntryKindParam, conversationMemberRecordModeParam, favoriteStickerItemParam, favoriteStickerManageActionParam, fileBackgroundSoundParam, fileExpectedUserIdParam, humanMentionsParam, longArticleImagesParam, messageActionRefsParam, messageReadReceiptItemsParam, messageReportParam, numberParam, optionalTextFormatParam, recordLocationCaptureParam, requiredBooleanParam, requiredInterwovenParam, requiredRelatedQuickNoteParam, resolveArkmeLinkMetadata, richSendParam, stringListParam, stringParam, teamMentionsParam, timelineCursorParam } from './types.js'
import { readTeamRepresentationSelection } from '../services/group-representation.js'
import type { OfflineContextRequest } from '../offline-context-contract.js'
import { parseArkmeRecordReeditMentions, parseArkmeRecordReeditCapture } from '../record-reedit-contract.js'
import { recordOwnerId } from '../record-owner-id.js'
import { ArkmePluginError } from '../arkme-service.js'
import { readMessageQuote } from '../message-quote.js'
import type { ArkmeSourceDirectory } from '../types.js'
import { ARKME_RUNTIME_INSTANCE_ID } from '../runtime-instance.js'
import { arkmeRequiredLinkMetadataFallback } from '../link-metadata.js'
import { parseArkmeRecordReeditAttachments } from '../record-reedit-contract.js'

async function handleSourceMessagePreparingReportGroup(ctx: HostRouteContext): Promise<unknown> {
const { service, operation, params, requestSignal } = ctx
const sourceRef = typeof params.sourceRef === 'string' ? params.sourceRef.trim() : ''
      const timestampKey = operation === 'source.message-preparing.report' ? 'prepareAtMillis' : 'cancelAtMillis'
      const stateAtMillis = params[timestampKey]
      if (Object.keys(params).some(key => key !== 'sourceRef' && key !== timestampKey)
        || sourceRef === '' || typeof stateAtMillis !== 'number' || !Number.isSafeInteger(stateAtMillis)
        || stateAtMillis <= 0 || !Number.isSafeInteger(stateAtMillis + 5_000)) {
        throw new ArkmePluginError('message-preparing-invalid', '正在输入参数无效', false, 400)
      }
      const options = requestSignal === undefined ? {} : { signal: requestSignal }
      if (operation === 'source.message-preparing.report') await service.reportMessagePreparing(sourceRef, stateAtMillis, options)
      else await service.cancelMessagePreparing(sourceRef, stateAtMillis, options)
      return null
}

async function handleConversationRecallPolicyQueryGroup(ctx: HostRouteContext): Promise<unknown> {
const { service, operation, params, requestSignal } = ctx
const chat = typeof params.sourceRef === 'string' && params.sourceRef.length > 0
      const team = typeof params.conversationRef === 'string' && params.conversationRef.length > 0
      if (chat === team) throw new ArkmePluginError('recall-request-invalid', '请选择一个对话', false, 400)
      const target = chat ? { sourceRef: stringParam(params, 'sourceRef') } : { conversationRef: stringParam(params, 'conversationRef') }
      if (operation === 'conversation.recall-snapshot') return await service.recallSnapshot('sourceRef' in target
        ? { sourceRef: target.sourceRef!, snapshotRef: stringParam(params, 'snapshotRef') }
        : { conversationRef: target.conversationRef, messageRef: stringParam(params, 'messageRef') }, requestSignal)
      if (operation === 'conversation.recall-policy.query') return await service.recallPolicy(target, requestSignal)
      return await service.changeRecallPolicy(target, params.command as import('../conversation-recall.js').RecallCommand, requestSignal)
}

async function handleSourceRecordReeditSubmitGroup(ctx: HostRouteContext): Promise<unknown> {
const { service, operation, params } = ctx
const input = {
        ...(params.capture === undefined ? {} : { capture: parseArkmeRecordReeditCapture(params.capture) }),
        sourceRef: stringParam(params, 'sourceRef'),
        itemUid: stringParam(params, 'itemUid'),
        ...(params.newText === undefined ? {} : { newText: stringParam(params, 'newText') }),
        ...(params.mentions === undefined ? {} : { mentions: parseArkmeRecordReeditMentions(params.mentions) }),
        ...(params.newTitle === undefined ? {} : { newTitle: stringParam(params, 'newTitle') }),
        ...(params.attachments === undefined ? {} : { attachments: parseArkmeRecordReeditAttachments(params.attachments) }),
        ...(params.expectedDraftRevision === undefined ? {} : { expectedDraftRevision: numberParam(params, 'expectedDraftRevision', -1) }),
      }
      if (operation === 'source.record-reedit.submit') return await service.submitRecordReedit(input)
      const prepared = await service.prepareRecordReedit(input)
      return await service.commitRecordReedit(prepared)
}

export const chatMessagesHostRoutes: HostRouteTable = {
  'chat.sync.status': async (ctx) => {
const { service, requestSignal } = ctx
return await service.messageSyncStatus(requestSignal)
  },
  'chat.sync.retry': async (ctx) => {
const { service, requestSignal } = ctx
return await service.retryMessageSync(requestSignal)
  },
  'chat.realtime.state': (ctx) => {
const { service } = ctx
return service.chatRealtimeState()
  },
  'link.metadata': async (ctx) => {
const { service, params, extensionManager, requestSignal, cloudMarketClient } = ctx
return await resolveArkmeLinkMetadata(
      service, stringParam(params, 'url'), requestSignal === undefined ? {} : { signal: requestSignal }, extensionManager ?? cloudMarketClient,
    )
  },
  'share.preview': async (ctx) => {
const { service, params, requestSignal } = ctx
return await service.resolveSharePreview(stringParam(params, 'url'), requestSignal)
  },
  'docs.link.preview': async (ctx) => {
const { service, params, requestSignal } = ctx
return await service.previewDocsLink(stringParam(params, 'url'), requestSignal)
  },
  'docs.open': async (ctx) => {
const { service, params, docsOpenHandoff } = ctx
const readOpt = (key: string): string | undefined => {
        const val = params[key]
        if (val === undefined || val === '') return undefined
        if (typeof val !== 'string') throw new ArkmePluginError('docs-input-invalid', '文档参数无效', false, 400)
        return val
      }
      const url = readOpt('url')
      const path = readOpt('path')
      const teamJotmoId = readOpt('teamJotmoId')
      const nodeId = readOpt('nodeId')
      const threadId = readOpt('threadId')
      const openInBrowser = params.openInBrowser === undefined ? true : booleanParam(params, 'openInBrowser')
      const result = await service.prepareDocsOpen(
        {
          ...(url ? { url } : {}),
          ...(path ? { path } : {}),
          ...(teamJotmoId ? { teamJotmoId } : {}),
          ...(nodeId ? { nodeId } : {}),
          ...(threadId ? { threadId } : {}),
        },
        docsOpenHandoff?.handoffOrigin ? { handoffOrigin: docsOpenHandoff.handoffOrigin } : {},
      )
      if (openInBrowser && docsOpenHandoff?.openExternal) {
        await docsOpenHandoff.openExternal(result.url)
        return { ...result, openedInBrowser: true }
      }
      return { ...result, openedInBrowser: false }
  },
  'docs.notifications.summary': async (ctx) => {
const { service, params, requestSignal } = ctx
const accountKey = typeof params.accountKey === 'string' && params.accountKey.trim() !== '' ? params.accountKey.trim() : undefined
      return await service.docsNotificationSummary(requestSignal, accountKey)
  },
  'docs.notifications.list': async (ctx) => {
const { service, params, requestSignal } = ctx
const accountKey = typeof params.accountKey === 'string' && params.accountKey.trim() !== '' ? params.accountKey.trim() : undefined
      const limit = params.limit === undefined ? undefined : numberParam(params, 'limit', 30)
      return await service.listDocsNotifications(
        {
          ...(booleanParam(params, 'unreadOnly') ? { unreadOnly: true } : {}),
          ...(limit !== undefined ? { limit } : {}),
          ...(accountKey ? { accountKey } : {}),
        },
        requestSignal,
      )
  },
  'docs.notifications.mark-read': async (ctx) => {
const { service, params, requestSignal } = ctx
const accountKey = typeof params.accountKey === 'string' && params.accountKey.trim() !== '' ? params.accountKey.trim() : undefined
      const threadId = typeof params.threadId === 'string' && params.threadId.trim() !== '' ? params.threadId.trim() : undefined
      const notificationIds = Array.isArray(params.notificationIds)
        ? params.notificationIds.filter((v): v is string => typeof v === 'string' && v.trim() !== '')
        : undefined
      const markAll = booleanParam(params, 'markAll')
      if (!notificationIds?.length && !threadId && !markAll) {
        throw new ArkmePluginError('docs-input-invalid', '必须提供要标为已读的通知参数', false, 400)
      }
      return await service.markDocsNotificationsRead(
        {
          ...(notificationIds?.length ? { notificationIds } : {}),
          ...(threadId ? { threadId } : {}),
          ...(markAll ? { markAll: true } : {}),
          ...(accountKey ? { accountKey } : {}),
        },
        requestSignal,
      )
  },
  'source.link-metadata.resolve': async (ctx) => {
const { service, params, extensionManager, requestSignal, cloudMarketClient } = ctx
const url = stringParam(params, 'url')
      return await resolveArkmeLinkMetadata(
        service, url, requestSignal === undefined ? {} : { signal: requestSignal }, extensionManager ?? cloudMarketClient,
      ) ?? arkmeRequiredLinkMetadataFallback(url)
  },
  'chat.notification.get': async (ctx) => {
const { service, params, requestSignal } = ctx
return await service.conversationNotification(stringParam(params, 'sourceRef'), undefined, requestSignal)
  },
  'chat.notification.set': async (ctx) => {
const { service, params, requestSignal } = ctx
return await service.conversationNotification(stringParam(params, 'sourceRef'), requiredBooleanParam(params, 'enabled'), requestSignal)
  },
  'chat.direct-message-admission': async (ctx) => {
const { service, params, requestSignal } = ctx
return await service.directMessageAdmission(stringParam(params, 'sourceRef'), requestSignal)
  },
  'chat.direct-message-refusal.set': async (ctx) => {
const { service, params, requestSignal } = ctx
return await service.setDirectMessageRefusal(stringParam(params, 'sourceRef'), requiredBooleanParam(params, 'refused'), numberParam(params, 'expectedRevision', -1), requestSignal)
  },
  'offline-context': async (ctx) => {
const { service, params, requestSignal } = ctx
return await service.offlineContext(params as unknown as OfflineContextRequest,requestSignal)
  },
  'chat.activity.read': async (ctx) => {
const { service, params, requestSignal } = ctx
return await service.conversationActivityRead(params, requestSignal)
  },
  'chat.activity.participants': async (ctx) => {
const { service, params, requestSignal } = ctx
return await service.conversationActivityParticipants(params, requestSignal)
  },
  'chat.activity.messages': async (ctx) => {
const { service, params, requestSignal } = ctx
return await service.conversationActivityMessages(params, requestSignal)
  },
  'chat.activity.source': async (ctx) => {
const { service, params, requestSignal } = ctx
return await service.conversationActivitySource(params, requestSignal)
  },
  'chat.word-frequency.state': async (ctx) => {
const { service, params, requestSignal } = ctx
return await service.conversationWordsState(params, requestSignal)
  },
  'chat.word-frequency.create': async (ctx) => {
const { service, params, requestSignal } = ctx
return await service.conversationWordsCreate(params, requestSignal)
  },
  'chat.word-frequency.participants': async (ctx) => {
const { service, params, requestSignal } = ctx
return await service.conversationWordsParticipants(params, requestSignal)
  },
  'chat.word-frequency.messages': async (ctx) => {
const { service, params, requestSignal } = ctx
return await service.conversationWordsMessages(params, requestSignal)
  },
  'chat.word-frequency.source': async (ctx) => {
const { service, params, requestSignal } = ctx
return await service.conversationWordsSource(params, requestSignal)
  },
  'official-notifications.list': (ctx) => {
const { service, params, requestSignal } = ctx
return service.listOfficialNotifications(stringParam(params, 'cursor'), requestSignal)
  },
  'official-notifications.summary': (ctx) => {
const { service, requestSignal } = ctx
return service.officialNotificationSummary(requestSignal)
  },
  'official-notifications.detail': (ctx) => {
const { service, params, requestSignal } = ctx
return service.officialNotificationDetail(stringParam(params, 'id'), requestSignal)
  },
  'official-notifications.read': (ctx) => {
const { service, params, requestSignal } = ctx
return service.readOfficialNotifications({ accountKey: stringParam(params, 'accountKey'), ...(params?.all === true ? { all: true } : { ids: stringListParam(params, 'ids') }) }, requestSignal)
  },
  'files.assets': async (ctx) => {
const { service, params, requestSignal } = ctx
return await service.queryFileAssets(stringListParam(params, 'fileAssetUids'), requestSignal)
  },
  'chat.world.private.open': async (ctx) => {
const { service, params, requestSignal } = ctx
return await service.openPrivateChatFromWorldAuthor(
      stringParam(params, 'authorRef').trim(),
      requestSignal,
    )
  },
  'sources.self-target': async (ctx) => {
const { service, requestSignal } = ctx
return await service.selfTarget(requestSignal)
  },
  'sources.list': async (ctx) => {
const { service, params, requestSignal } = ctx
return {
      ...(await service.listSources(
        stringParam(params, 'directory') as ArkmeSourceDirectory,
        {
          limit: numberParam(params, 'limit', 30),
          ...(stringParam(params, 'cursor') === '' ? {} : { cursor: stringParam(params, 'cursor') }),
          refresh: booleanParam(params, 'refresh'),
          localFirst: booleanParam(params, 'localFirst'),
          ...(requestSignal === undefined ? {} : { signal: requestSignal }),
        },
      )),
      providerInstanceId: ARKME_RUNTIME_INSTANCE_ID,
    }
  },
  'conversation.directory.bot-pin': async (ctx) => {
const { service, params } = ctx
return await service.setBotDirectoryPin(stringParam(params, 'botRef'), booleanParam(params, 'pinned'))
  },
  'conversation.directory.visibility.query': async (ctx) => {
const { service, params, requestSignal } = ctx
return await service.conversationDirectoryVisibilitySnapshot(
      stringListParam(params, 'sourceRefs').map(value => value.trim()).filter(value => value !== ''),
      stringListParam(params, 'botRefs').map(value => value.trim()).filter(value => value !== ''),
      requestSignal,
    )
  },
  'conversation.directory.visibility.set': async (ctx) => {
const { service, params, requestSignal } = ctx
return await service.setConversationDirectoryVisibility(
      conversationDirectoryEntryKindParam(params),
      stringParam(params, 'entryRef').trim(),
      requiredBooleanParam(params, 'hidden'),
      requestSignal,
    )
  },
  'source.directory.policy.set': async (ctx) => {
const { service, params, requestSignal } = ctx
if (Object.hasOwn(params, 'hidden')) {
        throw new ArkmePluginError(
          'conversation-directory-command-ambiguous',
          '置顶与移除必须分别提交',
          false,
          400,
        )
      }
      return await service.setChatDirectoryPin(
        stringParam(params, 'sourceRef'),
        requiredBooleanParam(params, 'pinned'),
        requestSignal,
      )
  },
  'record.thoughts.query': async (ctx) => {
const { service, params, requestSignal } = ctx
return await service.recordThoughts(stringParam(params, 'expectedAccountScope'), params.recordUids, requestSignal)
  },
  'chat.thoughts.query': async (ctx) => {
const { service, params, requestSignal } = ctx
return await service.chatThoughts(stringParam(params, 'expectedAccountScope'), stringParam(params, 'sourceRef'), params.messageActionRefs, requestSignal)
  },
  'source.bot-senders.presentation': async (ctx) => {
const { service, params, requestSignal } = ctx
return await service.timelineBotPresentations(stringParam(params, 'sourceRef'), params.refs, requestSignal)
  },
  'source.timeline': async (ctx) => {
const { service, params, requestSignal } = ctx
const cursor = timelineCursorParam(params)
      return {
        ...(await service.readSource(
          stringParam(params, 'sourceRef'),
          { limit: numberParam(params, 'limit', 30), ...(cursor === undefined ? {} : { cursor }),
            ...(params?.background === true ? { background: true } : {}),
            ...(params?.firstPaint === true ? { firstPaint: true } : {}),
            ...(params?.deferBotProfiles === true ? { deferBotProfiles: true } : {}),
            ...(params.desktopLocal === true ? { desktopLocal: true } : {}),
            ...(requestSignal === undefined ? {} : { signal: requestSignal }) },
        )),
        providerInstanceId: ARKME_RUNTIME_INSTANCE_ID,
      }
  },
  'source.timeline-around': async (ctx) => {
const { service, params, requestSignal } = ctx
return await service.readSourceAround(
      stringParam(params, 'sourceRef'),
      stringParam(params, 'itemUid'),
      recordOwnerId(params.recordOwnerUserId),
      {
        beforeLimit: numberParam(params, 'beforeLimit', 20),
        afterLimit: numberParam(params, 'afterLimit', 20),
        ...(params?.deferBotProfiles === true ? { deferBotProfiles: true } : {}),
        ...(params?.firstPaint === true ? { firstPaint: true } : {}),
        ...(requestSignal === undefined ? {} : { signal: requestSignal }),
      },
    )
  },
  'source.members.cached': async (ctx) => {
const { service, params, requestSignal } = ctx
return await service.cachedSourceMembers(stringParam(params, 'sourceRef'), requestSignal) ?? null
  },
  'source.members.page': async (ctx) => {
const { service, params, requestSignal } = ctx
return await service.pageSourceMembers(stringParam(params, 'sourceRef'), {
      limit: numberParam(params, 'limit', 50),
      ...(typeof params.cursor === 'string' ? { cursor: params.cursor } : {}),
      ...(requestSignal === undefined ? {} : { signal: requestSignal }),
    })
  },
  'source.members.presentation': async (ctx) => {
const { service, params, requestSignal } = ctx
if (!Array.isArray(params.memberRefs) || params.memberRefs.some(value => typeof value !== 'string')) throw new ArkmePluginError('member-presentation-invalid', '成员引用必须为字符串列表', false, 400)
      return await service.sourceMembersPresentation(stringParam(params, 'sourceRef'), params.memberRefs as string[],
        requestSignal === undefined ? {} : { signal: requestSignal })
  },
  'source.members.presence': async (ctx) => {
const { service, params, requestSignal } = ctx
if (!Array.isArray(params.memberRefs) || params.memberRefs.some(value => typeof value !== 'string')) throw new ArkmePluginError('member-presence-invalid', '成员引用必须为字符串列表', false, 400)
      return await service.sourceMembersPresence(stringParam(params, 'sourceRef'), params.memberRefs as string[],
        requestSignal === undefined ? {} : { signal: requestSignal })
  },
  'source.members': async (ctx) => {
const { service, params, requestSignal } = ctx
return await service.listSourceMembers(
      stringParam(params, 'sourceRef'),
      { activeOnly: params.activeOnly !== false, ...(requestSignal === undefined ? {} : { signal: requestSignal }) },
    )
  },
  'source.member-events': async (ctx) => {
const { service, params, requestSignal } = ctx
return await service.memberEvents(stringParam(params, 'sourceRef'), {
      fromAtMillis: numberParam(params, 'fromAtMillis', 0),
      toAtMillis: numberParam(params, 'toAtMillis', 0),
      limit: numberParam(params, 'limit', 50),
      ...(typeof params.cursor === 'string' ? { cursor: params.cursor } : {}),
    }, requestSignal)
  },
  'source.member-event.profile': async (ctx) => {
const { service, params, requestSignal } = ctx
return await service.memberEventProfile(stringParam(params, 'sourceRef'), stringParam(params, 'eventId'), requestSignal)
  },
  'source.member-event.private.open': async (ctx) => {
const { service, params, requestSignal } = ctx
return await service.memberEventPrivateChat(stringParam(params, 'sourceRef'), stringParam(params, 'eventId'), requestSignal)
  },
  'source.person-records.page': async (ctx) => {
const { service, params, requestSignal } = ctx
return await service.personRecordsPage(stringParam(params, 'sourceRef'), stringParam(params, 'memberRef'), { ...(typeof params.cursor === 'string' ? { cursor: params.cursor } : {}), ...(typeof params.limit === 'number' ? { limit: params.limit } : {}), ...(Array.isArray(params.knownEventRefs) ? { knownEventRefs: params.knownEventRefs.filter((ref): ref is string => typeof ref === 'string') } : {}), ...(params.validateOnly === true ? { validateOnly: true } : {}), ...(requestSignal ? { signal: requestSignal } : {}) })
  },
  'source.person-records.sources': async (ctx) => {
const { service, params, requestSignal } = ctx
return await service.personRecordSources(stringParam(params, 'sourceRef'), stringParam(params, 'memberRef'), typeof params.cursor === 'string' ? params.cursor : undefined, requestSignal)
  },
  'source.person-records.capabilities': async (ctx) => {
const { service, params, requestSignal } = ctx
return await service.personRecordsCapabilities(stringParam(params, 'sourceRef'), stringParam(params, 'memberRef'), requestSignal)
  },
  'source.member-records': async (ctx) => {
const { service, params, requestSignal } = ctx
return await service.sourceMemberRecords(
      stringParam(params, 'sourceRef'),
      stringParam(params, 'memberRef'),
      conversationMemberRecordModeParam(params),
      {
        limit: numberParam(params, 'limit', 30),
        beforeSequence: numberParam(params, 'beforeSequence', 0),
        ...(booleanParam(params, 'basicPresentation') ? { basicPresentation: true } : {}),
        ...(requestSignal ? { signal: requestSignal } : {}),
      },
    )
  },
  'source.interwoven-moments': async (ctx) => {
const { service, params } = ctx
return await service.interwovenMoments(
      requiredInterwovenParam(params, 'sourceRef'),
    )
  },
  'source.interwoven-detail': async (ctx) => {
const { service, params } = ctx
return await service.interwovenMomentDetail(
      requiredInterwovenParam(params, 'sourceRef'),
      requiredInterwovenParam(params, 'momentRef'),
    )
  },
  'source.interwoven-read-receipts': async (ctx) => {
const { service, params, requestSignal } = ctx
if (!Array.isArray(params.momentRefs) || !params.momentRefs.every(ref => typeof ref === 'string')) {
        throw new ArkmePluginError('interwoven-param-invalid', '群互动已读查询参数无效', false, 400)
      }
      return await service.interwovenReadReceipts(requiredInterwovenParam(params, 'sourceRef'), params.momentRefs, requestSignal)
  },
  'source.related-quick-notes.from-message': async (ctx) => {
const { service, params, requestSignal } = ctx
return await service.relatedQuickNotesFromMessage(
      requiredRelatedQuickNoteParam(params, 'sourceRef'),
      requiredRelatedQuickNoteParam(params, 'messageActionRef', MAX_MESSAGE_ACTION_REF_CHARS),
      requestSignal,
    )
  },
  'source.related-quick-notes.from-moment': async (ctx) => {
const { service, params, requestSignal } = ctx
return await service.relatedQuickNotesFromMoment(
      requiredRelatedQuickNoteParam(params, 'sourceRef'),
      requiredRelatedQuickNoteParam(params, 'momentRef'),
      requestSignal,
    )
  },
  'source.record-edit-history': async (ctx) => {
const { service, params, requestSignal } = ctx
return await service.recordEditHistoryPage(
      stringParam(params, 'sourceRef'), stringParam(params, 'messageActionRef'), numberParam(params, 'cursorVersion', 0), requestSignal,
    )
  },
  'source.record-revision-snapshot': async (ctx) => {
const { service, params, requestSignal } = ctx
return await service.recordRevisionSnapshot(
      stringParam(params, 'sourceRef'), stringParam(params, 'messageActionRef'), stringParam(params, 'revisionUid'), requestSignal,
    )
  },
  'source.related-quick-note.detail': async (ctx) => {
const { service, params, requestSignal } = ctx
return await service.relatedQuickNoteDetail(
      requiredRelatedQuickNoteParam(params, 'sourceRef'),
      requiredRelatedQuickNoteParam(params, 'relatedRef'),
      requestSignal,
    )
  },
  'source.message-preparing.report': handleSourceMessagePreparingReportGroup,
  'source.message-preparing.cancel': handleSourceMessagePreparingReportGroup,
  'source.mark-read': async (ctx) => {
const { service, params, requestSignal } = ctx
return await service.markSourceRead(
      stringParam(params, 'sourceRef'),
      numberParam(params, 'readSequence', 0),
      requestSignal === undefined ? {} : { signal: requestSignal },
    )
  },
  'source.read-receipts.local-cache': async (ctx) => {
const { service, params, requestSignal } = ctx
return await service.messageReadReceiptLocalCache(
      stringParam(params, 'sourceRef'),
      messageReadReceiptItemsParam(params),
      requestSignal === undefined ? {} : { signal: requestSignal },
    )
  },
  'source.read-receipts.summary-list': async (ctx) => {
const { service, params, requestSignal } = ctx
return await service.messageReadReceiptSummaries(
      stringParam(params, 'sourceRef'),
      messageReadReceiptItemsParam(params),
      requestSignal === undefined ? {} : { signal: requestSignal },
    )
  },
  'source.read-receipts.detail': async (ctx) => {
const { service, params, requestSignal } = ctx
return await service.messageReadReceiptDetail(
      stringParam(params, 'sourceRef'),
      stringParam(params, 'itemUid'),
      numberParam(params, 'sequence', 0),
      { ...(params.basicOnly === undefined ? {} : { basicOnly: params.basicOnly === true }), ...(requestSignal === undefined ? {} : { signal: requestSignal }) },
    )
  },
  'source.message-report': async (ctx) => {
const { service, params, requestSignal } = ctx
const report = messageReportParam(params)
      return await service.reportMessage(report.messageRef, report.reportType, {
        ...(params.sourceRef===undefined?{}:{sourceRef:stringParam(params,'sourceRef')}),
        ...(report.reason === undefined ? {} : { reason: report.reason }),
        ...(report.requestUid === undefined ? {} : { requestUid: report.requestUid }),
        ...(requestSignal === undefined ? {} : { signal: requestSignal }),
      })
  },
  'conversation.recall-policy.query': handleConversationRecallPolicyQueryGroup,
  'conversation.recall-policy.change': handleConversationRecallPolicyQueryGroup,
  'conversation.recall-snapshot': handleConversationRecallPolicyQueryGroup,
  'source.chat-message-action': async (ctx) => {
const { service, params, requestSignal } = ctx
const action = stringParam(params, 'action')
      const ref = messageActionRefsParam({ actionRefs: [stringParam(params, 'actionRef')] })[0]
      if (!ref || (action !== 'delete' && action !== 'recall')) throw new ArkmePluginError('chat-message-action-invalid', '消息操作无效', false, 400)
      return await service.changeChatMessage(stringParam(params, 'sourceRef'), ref, action, requestSignal)
  },
  'source.message-withdraw': async (ctx) => {
const { service, params, requestSignal } = ctx
const messageWithdrawalRef = stringParam(params, 'messageWithdrawalRef').trim()
      if (messageWithdrawalRef === '' || messageWithdrawalRef.length > MAX_MESSAGE_WITHDRAWAL_REF_CHARS) {
        throw new ArkmePluginError('message-withdrawal-ref-invalid', '消息撤回引用无效', false, 400)
      }
      return await service.withdrawGroupMessage(messageWithdrawalRef, {
        ...(params.sourceRef===undefined?{}:{sourceRef:stringParam(params,'sourceRef')}),
        ...(requestSignal === undefined ? {} : { signal: requestSignal }),
      })
  },
  'source.message-copy-link': async (ctx) => {
const { service, params, requestSignal } = ctx
return await service.copySourceMessageLink(
      stringParam(params, 'sourceRef'),
      messageActionRefsParam(params),
      requestSignal === undefined ? {} : { signal: requestSignal },
    )
  },
  'message-actions.copy-link': async (ctx) => {
const { service, params, requestSignal } = ctx
return await service.copyMessageActionsLink(
      stringParam(params, 'conversationRef').trim(),
      messageActionRefsParam(params),
      requestSignal === undefined ? {} : { signal: requestSignal },
    )
  },
  'source.message-copy-link.resolve': async (ctx) => {
const { service, params, requestSignal } = ctx
return await service.resolveMessageCopyLink(
      stringParam(params, 'sid'),
      requestSignal === undefined ? {} : { signal: requestSignal },
    )
  },
  'source.message-copy-link.extend': async (ctx) => {
const { service, params, requestSignal } = ctx
return await service.extendMessageCopyLink(
      stringParam(params, 'sid'),
      numberParam(params, 'itemIndex', 0),
      stringParam(params, 'textContent'),
      stringParam(params, 'recordUid'),
      requestSignal === undefined ? {} : { signal: requestSignal },
    )
  },
  'source.message-extension.parent': async (ctx) => {
const { service, params, requestSignal } = ctx
return await service.sourceMessageExtensionParent(
      stringParam(params, 'sourceRef'), stringParam(params, 'messageActionRef'),
      requestSignal === undefined ? {} : { signal: requestSignal },
    )
  },
  'source.local-message-mark.capabilities': async (ctx) => {
const { service, params } = ctx
return await service.sourceLocalMarkCapabilities(stringParam(params, 'sourceRef'))
  },
  'source.local-message-mark.list': async (ctx) => {
const { service, params } = ctx
return await service.sourceLocalMarks(stringParam(params, 'sourceRef'), stringListParam(params, 'actionRefs'))
  },
  'source.local-message-mark.change': async (ctx) => {
const { service, params } = ctx
return await service.changeSourceLocalMark(stringParam(params, 'sourceRef'), stringParam(params, 'messageActionRef'), params.change as import('../message-annotations.js').MessageUnderlineChange)
  },
  'source.message-anchor.capture': async (ctx) => {
const { service, params } = ctx
return await service.captureSourceMessageAnchor(stringParam(params, 'sourceRef'), stringParam(params, 'messageActionRef'), numberParam(params, 'start', -1), numberParam(params, 'end', -1))
  },
  'source.message-underline.capabilities': async (ctx) => {
const { service, params, requestSignal } = ctx
return await service.sourceUnderlineCapabilities(stringParam(params, 'sourceRef'), requestSignal)
  },
  'source.message-underline.list': async (ctx) => {
const { service, params, requestSignal } = ctx
return await service.sourceUnderlines(stringParam(params, 'sourceRef'), stringListParam(params, 'actionRefs'), requestSignal)
  },
  'source.message-underline.change': async (ctx) => {
const { service, params, requestSignal } = ctx
return await service.changeSourceUnderline(stringParam(params, 'sourceRef'), stringParam(params, 'messageActionRef'), params.change as import('../message-annotations.js').MessageUnderlineChange, requestSignal)
  },
  'source.message-extension.capabilities': async (ctx) => {
const { service, params, requestSignal } = ctx
return await service.sourceMessageExtensionCapabilities(stringParam(params, 'sourceRef'), requestSignal)
  },
  'source.message-thoughts.query': async (ctx) => {
const { service, params, requestSignal } = ctx
return await service.sourceMessageThoughts(stringParam(params, 'sourceRef'), stringParam(params, 'messageActionRef'), requestSignal)
  },
  'source.message-thought-continuations.query': async (ctx) => {
const { service, params, requestSignal } = ctx
return await service.sourceMessageThoughtContinuations(stringParam(params, 'sourceRef'), stringParam(params, 'messageActionRef'), {
      ...(typeof params.cursor === 'string' ? { cursor: params.cursor } : {}),
    }, requestSignal)
  },
  'source.message-thought-continuations.retry': async (ctx) => {
const { service, params, requestSignal } = ctx
return await service.sourceMessageThoughtContinuations(stringParam(params, 'sourceRef'), stringParam(params, 'messageActionRef'), {
      retryId: stringParam(params, 'id'),
    }, requestSignal)
  },
  'source.message-extension.summaries': async (ctx) => {
const { service, params, requestSignal } = ctx
return await service.sourceMessageExtensionSummaries(stringParam(params, 'sourceRef'), stringListParam(params, 'actionRefs'), requestSignal)
  },
  'source.message-extension.context': async (ctx) => {
const { service, params, requestSignal } = ctx
return await service.sourceMessageExtensionContext(
      stringParam(params, 'sourceRef'),
      stringParam(params, 'messageActionRef'),
      { ...(requestSignal === undefined ? {} : { signal: requestSignal }),
        ...(params.paginated === true ? { paginated: true } : {}),
        ...(stringParam(params, 'pageCursor') ? { pageCursor: stringParam(params, 'pageCursor') } : {}) },
    )
  },
  'source.message-extension.extend': async (ctx) => {
const { service, params, requestSignal } = ctx
const quote = readMessageQuote(params.quote)
      if (params.quote !== undefined && quote === undefined) throw new ArkmePluginError('message-quote-invalid', '引用信息无效，请重新选择原文', false)
      return await service.extendSourceMessage(
      stringParam(params, 'sourceRef'),
      stringParam(params, 'messageActionRef'),
      stringParam(params, 'textContent'),
      stringParam(params, 'recordUid'),
      [...new Set(stringListParam(params, 'fileRefs').map(value => value.trim()).filter(value => value !== ''))],
      {
        ...richSendParam(params),
        ...(Array.isArray(params.attachmentOrder) ? { attachmentOrder: stringListParam(params, 'attachmentOrder') } : {}),
        ...(quote === undefined ? {} : { quote }),
        ...(stringParam(params, 'relationUid') === '' ? {} : { relationUid: stringParam(params, 'relationUid') }),
        ...(stringParam(params, 'parentRecordUid') === '' ? {} : { parentRecordUid: stringParam(params, 'parentRecordUid') }),
 ...(stringParam(params, 'thoughtReplyRef') === '' ? {} : { thoughtReplyRef: stringParam(params, 'thoughtReplyRef') }),
 ...(stringParam(params, 'privateThoughtReplyRef') === '' ? {} : { privateThoughtReplyRef: stringParam(params, 'privateThoughtReplyRef') }),
        ...(requestSignal === undefined ? {} : { signal: requestSignal }),
      },
    )
  },
  'source.shared-recording-detail': async (ctx) => {
const { service, params, requestSignal } = ctx
return await service.sharedRecordingDetail(
      stringParam(params, 'detailRef'),
      { ...(stringParam(params, 'sourceRef') === '' ? {} : { sourceRef: stringParam(params, 'sourceRef') }), ...(requestSignal === undefined ? {} : { signal: requestSignal }) },
    )
  },
  'source.message-snapshot.detail': async (ctx) => {
const { service, params, requestSignal } = ctx
return await service.messageSnapshotDetail(
      stringParam(params, 'sourceRef'),
      stringParam(params, 'actionRef'),
      { ...(requestSignal === undefined ? {} : { signal: requestSignal }), includeAttachments: params.includeAttachments === true },
    )
  },
  'source.message-location.set': async (ctx) => {
const { service, params, requestSignal } = ctx
await service.saveMessageLocation(
        stringParam(params, 'sourceRef'),
        stringParam(params, 'itemUid'),
        recordLocationCaptureParam(params),
        numberParam(params, 'recordVersion', 0) || undefined,
        requestSignal === undefined ? {} : { signal: requestSignal },
      )
      return { ok: true }
  },
  'source.record-delete': async (ctx) => {
const { service, params, requestSignal } = ctx
const refs = params.deletionRefs
      if (!Array.isArray(refs) || refs.length < 1 || refs.length > 100 || refs.some(ref => typeof ref !== 'string' || ref.length > 2048)) {
        throw new ArkmePluginError('record-delete-selection-invalid', '删除选择无效', false, 400)
      }
      return await service.deleteSourceRecords(stringParam(params, 'sourceRef'), refs as string[], requestSignal)
  },
  'source.record-topic.assign': async (ctx) => {
const { service, params, requestSignal } = ctx
if (!Array.isArray(params.assignmentRefs) || params.assignmentRefs.some(ref => typeof ref !== 'string')) {
        throw new ArkmePluginError('record-topic-selection-invalid', '快记归属引用无效', false, 400)
      }
      if (params.targetSourceRef !== undefined && typeof params.targetSourceRef !== 'string') {
        throw new ArkmePluginError('record-topic-target-invalid', '主题引用无效', false, 400)
      }
      return await service.assignRecordTopic({
        sourceRef: stringParam(params, 'sourceRef'),
        assignmentRefs: params.assignmentRefs as string[],
        ...(typeof params.targetSourceRef === 'string' ? { targetSourceRef: params.targetSourceRef } : {}),
      }, requestSignal)
  },
  'source.forward-messages': async (ctx) => {
const { service, params, requestSignal } = ctx
if (params.targetConversationRef !== undefined && (typeof params.targetConversationRef !== 'string' || !params.targetConversationRef.trim() || params.targetSourceRef !== undefined)) throw new ArkmePluginError('message-actions-target-invalid', '转发目标无效，请重新选择', false, 400)
      return await service.forwardSourceMessages(
      stringParam(params, 'sourceRef'),
      messageActionRefsParam(params),
      {
        ...(params.representation===undefined?{}:{representation:readTeamRepresentationSelection(params.representation)!}),
        ...(booleanParam(params, 'speakAsPersonal') ? { speakAsPersonal: true } : {}),
        ...(stringParam(params, 'targetSourceRef') === '' ? {} : { targetSourceRef: stringParam(params, 'targetSourceRef') }),
        ...(params.targetConversationRef === undefined ? {} : { targetConversationRef: params.targetConversationRef as string }),
        ...(stringParam(params, 'recordUid') === '' ? {} : { recordUid: stringParam(params, 'recordUid') }),
        ...(stringParam(params, 'relationUid') === '' ? {} : { relationUid: stringParam(params, 'relationUid') }),
        ...(stringParam(params, 'commentText') === '' ? {} : { commentText: stringParam(params, 'commentText') }),
        ...(params.expectedUserId === undefined ? {} : { expectedUserId: numberParam(params, 'expectedUserId', 0) }),
        ...(params.sendAtMillis === undefined ? {} : { sendAtMillis: numberParam(params, 'sendAtMillis', 0) }),
        ...(requestSignal === undefined ? {} : { signal: requestSignal }),
      },
    )
  },
  'native-chat.annotations': async (ctx) => {
const { service, params, requestSignal } = ctx
return await service.nativeAnnotations(params.request as import('../native-annotations.js').NativeAnnotationRequest, requestSignal)
  },
  'native-chat.local-mark.capabilities': async (ctx) => {
const { service, params, requestSignal } = ctx
return await service.nativeLocalMarkCapabilities(stringParam(params, 'sourceRef'), requestSignal)
  },
  'native-chat.local-mark.list': async (ctx) => {
const { service, params, requestSignal } = ctx
return await service.nativeLocalMarks(stringParam(params, 'sourceRef'), stringListParam(params, 'markRefs'), requestSignal)
  },
  'native-chat.local-mark.change': async (ctx) => {
const { service, params, requestSignal } = ctx
return await service.changeNativeLocalMark(stringParam(params, 'sourceRef'), stringParam(params, 'markRef'), params.change as import('../message-annotations.js').MessageUnderlineChange, requestSignal)
  },
  'native-chat.copy-link': async (ctx) => {
const { service, params, requestSignal } = ctx
return await service.copyNativeChatLink(params.snapshot, numberParam(params, 'expectedUserId', 0), requestSignal)
  },
  'native-chat.forward': async (ctx) => {
const { service, params, requestSignal } = ctx
return await service.forwardNativeChat(params.snapshot, numberParam(params, 'expectedUserId', 0), {
      targetSourceRef: stringParam(params, 'targetSourceRef').trim(),
      requestId: stringParam(params, 'requestId').trim(), recordUid: stringParam(params, 'recordUid').trim(),
      sendAtMillis: numberParam(params, 'sendAtMillis', 0),
      commentRecordUid: stringParam(params, 'commentRecordUid').trim(), commentText: stringParam(params, 'commentText').trim(),
      ...(requestSignal === undefined ? {} : { signal: requestSignal }),
    })
  },
  'message-actions.forward': async (ctx) => {
const { service, params, requestSignal } = ctx
return await service.forwardMessageActions(
      stringParam(params, 'conversationRef').trim(),
      messageActionRefsParam(params),
      {
        targetSourceRef: stringParam(params, 'targetSourceRef').trim(),
        requestId: stringParam(params, 'requestId').trim(),
        recordUid: stringParam(params, 'recordUid').trim(),
        sendAtMillis: numberParam(params, 'sendAtMillis', 0),
        ...(stringParam(params, 'commentRecordUid').trim() === '' ? {} : { commentRecordUid: stringParam(params, 'commentRecordUid').trim() }),
        ...(stringParam(params, 'commentText').trim() === '' ? {} : { commentText: stringParam(params, 'commentText').trim() }),
        ...(requestSignal === undefined ? {} : { signal: requestSignal }),
      },
    )
  },
  'selected-text.prepare': async (ctx) => {
const { service, params, requestSignal } = ctx
return await service.prepareSelectedText({expectedAccountKey:stringParam(params,'expectedAccountKey'),quote:params.quote},requestSignal)
  },
  'selected-text.forward': async (ctx) => {
const { service, params, requestSignal } = ctx
return await service.forwardSelectedText({
      expectedAccountKey: stringParam(params, 'expectedAccountKey'), targetSourceRef: stringParam(params, 'targetSourceRef'),
      recordUid: stringParam(params, 'recordUid'), relationUid: stringParam(params, 'relationUid'),
      commentText: stringParam(params, 'commentText'), quote: params.quote, sendAtMillis:numberParam(params,'sendAtMillis',0),
    }, requestSignal)
  },
  'excerpt.original': async (ctx) => {
const { service, params, requestSignal } = ctx
return await service.excerptOriginal(stringParam(params,'recordUid'),requestSignal,params.sourceRef&&params.messageActionRef?{sourceRef:stringParam(params,'sourceRef'),messageActionRef:stringParam(params,'messageActionRef')}:undefined)
  },
  'self-note.quote.send': async (ctx) => {
const { service, params, requestSignal } = ctx
return await service.sendQuotedSelfNote({
      expectedAccountKey: stringParam(params, 'expectedAccountKey'), recordUid: stringParam(params, 'recordUid'),
      noteText: stringParam(params, 'noteText'), quote: params.quote,
    }, requestSignal)
  },
  'source.send-text': async (ctx) => {
const { service, params } = ctx
const botRefs = botRefsParam(params)
      const teamMentions=teamMentionsParam(params)
  const humanMentions = humanMentionsParam(params)
      const botMentions = botMentionsParam(params)
      const captureContext = captureContextParam(params)
      const expectedUserId = fileExpectedUserIdParam(params)
      const textFormat = optionalTextFormatParam(params)
      return await service.sendSourceText(
        stringParam(params, 'sourceRef'),
        stringParam(params, 'textContent'),
        {
          ...(params.representation===undefined?{}:{representation:readTeamRepresentationSelection(params.representation)!}),
          ...(booleanParam(params, 'speakAsPersonal') ? { speakAsPersonal: true } : {}),
          ...(params.sendAtMillis===undefined?{}:{sendAtMillis:numberParam(params,'sendAtMillis',0)}),
          ...(stringParam(params, 'recordUid') === '' ? {} : { recordUid: stringParam(params, 'recordUid') }),
          ...(stringParam(params, 'relationUid') === '' ? {} : { relationUid: stringParam(params, 'relationUid') }),
          ...(numberParam(params, 'recordDurationMillis', 0) <= 0 ? {} : { recordDurationMillis: Math.max(0, Math.trunc(numberParam(params, 'recordDurationMillis', 0))) }),
          ...(captureContext === undefined ? {} : { captureContext }),
          ...(booleanParam(params, 'agentAuthored') ? { agentAuthored: true } : {}),
          ...(botRefs.length === 0 ? {} : { botRefs }),
          ...(teamMentions.length===0?{}:{teamMentions}),
    ...(humanMentions.length === 0 ? {} : { humanMentions }),
          ...(botMentions.length === 0 ? {} : { botMentions }),
          ...(expectedUserId === undefined ? {} : { expectedUserId }),
          ...(textFormat === undefined ? {} : { textFormat }),
        },
      )
  },
  'related-recordings.eligibility': async (ctx) => {
const { service, params, requestSignal } = ctx
return await service.relatedRecordingEligibility(
      stringParam(params, 'sourceRef'),
      requestSignal,
    )
  },
  'related-recordings.share': async (ctx) => {
const { service, params } = ctx
return await service.shareRelatedRecording(
      stringParam(params, 'sourceRef'), stringParam(params, 'actionRef'),
    )
  },
  'related-recordings.withdraw': async (ctx) => {
const { service, params } = ctx
return await service.withdrawRelatedRecording(
      stringParam(params, 'sourceRef'), stringParam(params, 'actionRef'),
    )
  },
  'related-recordings.page': async (ctx) => {
const { service, params, requestSignal } = ctx
return await service.relatedRecordings(
      stringParam(params, 'sourceRef'),
      {
        limit: numberParam(params, 'limit', 10),
        ...(stringParam(params, 'cursor') === '' ? {} : { cursor: stringParam(params, 'cursor') }),
        ...(stringParam(params, 'monthKey') === '' ? {} : { monthKey: stringParam(params, 'monthKey') }),
        timezoneOffsetMillis: numberParam(params, 'timezoneOffsetMillis', 0),
        includeTimeIndex: booleanParam(params, 'includeTimeIndex'),
        ...(requestSignal === undefined ? {} : { signal: requestSignal }),
      },
    )
  },
  'source.ai-polish.settings': async (ctx) => {
const { service, params } = ctx
return await service.inspectGroupAiPolish(
      stringParam(params, 'sourceRef'),
    )
  },
  'source.ai-polish.notices': async (ctx) => {
const { service, params } = ctx
return await service.readGroupAiPolishNotices(
      stringParam(params, 'sourceRef'),
    )
  },
  'source.ai-polish.generate-rule': async (ctx) => {
const { service, params } = ctx
return await service.generateGroupAiPolishRuleForSource(
      stringParam(params, 'sourceRef'),
      stringParam(params, 'requirement'),
      {
        threadMessages: aiPolishThreadMessagesParam(params),
        ...(stringParam(params, 'targetRuleRef').trim() === '' ? {} : { targetRuleRef: stringParam(params, 'targetRuleRef').trim() }),
      },
    )
  },
  'source.ai-polish.prepare-enable': async (ctx) => {
const { service, params } = ctx
return await service.prepareEnableGroupAiPolishRuleForSource(
      stringParam(params, 'sourceRef'),
      stringParam(params, 'ruleRef'),
    )
  },
  'source.ai-polish.confirm-enable': async (ctx) => {
const { service, params } = ctx
return await service.confirmEnableGroupAiPolish(
      stringParam(params, 'confirmationRef'),
    )
  },
  'source.ai-polish.prepare-disable': async (ctx) => {
const { service, params } = ctx
return await service.prepareDisableGroupAiPolishForSource(
      stringParam(params, 'sourceRef'),
    )
  },
  'source.ai-polish.confirm-disable': async (ctx) => {
const { service, params } = ctx
return await service.confirmDisableGroupAiPolish(
      stringParam(params, 'confirmationRef'),
    )
  },
  'source.ai-polish.retry': async (ctx) => {
const { service, params } = ctx
return await service.retryGroupAiPolish(
      stringParam(params, 'retryRef'),
    )
  },
  'source.ai-polish.models': async (ctx) => {
const { service, params } = ctx
return await service.listGroupAiPolishModels(
      stringParam(params, 'sourceRef'),
    )
  },
  'source.ai-polish.update-owner-options': async (ctx) => {
const { service, params } = ctx
return await service.updateGroupAiPolishOwnerOptions(
      stringParam(params, 'sourceRef'),
      {
        ...(typeof params.allowMemberManage === 'boolean' ? { allowMemberManage: params.allowMemberManage } : {}),
        ...(typeof params.modelRoute === 'string' ? { modelRoute: params.modelRoute } : {}),
      },
    )
  },
  'source.ai-polish.delete-rule': async (ctx) => {
const { service, params } = ctx
return await service.deleteGroupAiPolishRule(
      stringParam(params, 'sourceRef'),
      stringParam(params, 'ruleRef'),
    )
  },
  'source.ai-polish.preview': async (ctx) => {
const { service, params } = ctx
return await service.previewGroupAiPolishText(
      stringParam(params, 'sourceRef'),
      {
        sampleText: stringParam(params, 'sampleText'),
        ...(stringParam(params, 'ruleRef').trim() === '' ? {} : { ruleRef: stringParam(params, 'ruleRef').trim() }),
        ...(stringParam(params, 'ruleText').trim() === '' ? {} : { ruleText: stringParam(params, 'ruleText').trim() }),
        ...(stringParam(params, 'modelRoute').trim() === '' ? {} : { modelRoute: stringParam(params, 'modelRoute').trim() }),
      },
    )
  },
  'chat.private.open': async (ctx) => {
const { service, params, requestSignal } = ctx
return await service.openPrivateChatFromUser(
      numberParam(params, 'peerUserId', 0),
      {
        presentationDisplayName: stringParam(params, 'displayName'),
        ...(requestSignal === undefined ? {} : { signal: requestSignal }),
      },
    )
  },
  'chat.private.open-from-contact': async (ctx) => {
const { service, params } = ctx
return await service.openPrivateChatFromContact(
      stringParam(params, 'contactRef'),
    )
  },
  'chat.official-author.profile': async (ctx) => {
const { service } = ctx
return await service.officialAuthorProfile()
  },
  'chat.official-author.private.open': async (ctx) => {
const { service } = ctx
return await service.openOfficialAuthorPrivateChat()
  },
  'chat.member.world-target': async (ctx) => {
const { service, params, requestSignal } = ctx
return await service.memberWorldTarget(stringParam(params, 'sourceRef'), stringParam(params, 'memberRef'), requestSignal)
  },
  'chat.member.private.open': async (ctx) => {
const { service, params, requestSignal } = ctx
return await service.openPrivateChatFromMember(
      stringParam(params, 'sourceRef'),
      stringParam(params, 'memberRef'),
      requestSignal === undefined ? {} : { signal: requestSignal },
    )
  },
  'files.capabilities': (ctx) => {
const { service } = ctx
return service.fileCapabilities()
  },
  'files.local.list': async (ctx) => {
const { service } = ctx
return await service.fileList()
  },
  'files.local.open-folder': async (ctx) => {
const { service, params, requestSignal } = ctx
return await service.fileOpenLocalFolder(stringParam(params, 'fileRef'), requestSignal)
  },
  'files.local.open': async (ctx) => {
const { service, params, requestSignal } = ctx
return await service.fileOpenLocal(stringParam(params, 'fileRef'), requestSignal)
  },
  'files.local.remove': async (ctx) => {
const { service, params } = ctx
await service.fileRemove(stringParam(params, 'fileRef'));
return { removed: true }
  },
  'composer.document.prepare': async (ctx) => {
const { service, params, requestSignal } = ctx
return await service.prepareComposerDocument({
      expectedUserId: numberParam(params, 'expectedUserId', 0), kind: stringParam(params, 'kind') as 'new' | 'existing',
      itemUid: stringParam(params, 'itemUid'), version: numberParam(params, 'version', 0), title: stringParam(params, 'title'),
      textContent: stringParam(params, 'textContent'), ...(params.textFormat === 'markdown' ? { textFormat: 'markdown' } : { textFormat: 'plain' }),
      ...(params.images === undefined ? {} : { images: longArticleImagesParam(params)! }),
    }, requestSignal)
  },
  'composer.resources.list': async (ctx) => {
const { service, params, requestSignal } = ctx
return await service.composerResources({
      kind: stringParam(params, 'kind') as 'file' | 'gallery', query: stringParam(params, 'query'), limit: numberParam(params, 'limit', 30),
      expectedUserId: numberParam(params, 'expectedUserId', 0), ...(stringParam(params, 'cursor') ? { cursor: stringParam(params, 'cursor') } : {}),
      ...(requestSignal ? { signal: requestSignal } : {}),
    })
  },
  'files.search': async (ctx) => {
const { service, params } = ctx
return await service.fileSearch({ query: stringParam(params, 'query'), limit: numberParam(params, 'limit', 30), cursor: stringParam(params, 'cursor') })
  },
  'files.send.tasks': async (ctx) => {
const { service, params } = ctx
const watchTaskRefs = params.watchTaskRefs
      const wake = params.wake === true
      if (watchTaskRefs === undefined) return await service.fileSendTasks(stringParam(params, 'sourceRef') || undefined, undefined, wake)
      if (!Array.isArray(watchTaskRefs) || watchTaskRefs.length > 100 || watchTaskRefs.some(ref => typeof ref !== 'string' || ref.length > 80)) {
        throw new ArkmePluginError('file-task-watch-invalid', '发送任务订阅无效', false, 400)
      }
      return await service.fileSendTasks(stringParam(params, 'sourceRef') || undefined, watchTaskRefs, wake)
  },
  'files.send.retry': async (ctx) => {
const { service, params } = ctx
return await service.fileSendRetry(stringParam(params, 'taskRef'))
  },
  'files.send.discard': async (ctx) => {
const { service, params } = ctx
return await service.fileSendDiscard(stringParam(params, 'taskRef'))
  },
  'files.send.reconcile': async (ctx) => {
const { service, params } = ctx
return await service.fileSendReconcile(stringParam(params, 'taskRef'))
  },
  'files.stage-bytes': async (ctx) => {
const { service, params } = ctx
return await service.fileStageBytes(stringParam(params, 'contentBase64'), { fileName: stringParam(params, 'fileName'), mimeType: stringParam(params, 'mimeType') || 'application/octet-stream' })
  },
  'files.receive': async (ctx) => {
const { service, params } = ctx
return await service.fileReceive(stringParam(params, 'mediaRef'), booleanParam(params, 'start'))
  },
  'files.asset.resolve': async (ctx) => {
const { service, params, requestSignal } = ctx
const url = stringParam(params, 'url')
const fileAssetUid = stringParam(params, 'fileAssetUid')
const grantToken = stringParam(params, 'grantToken')
const forwardContextRef = stringParam(params, 'forwardContextRef')
const fileNameHint = stringParam(params, 'fileNameHint')
const mimeHint = stringParam(params, 'mimeHint')
return await service.resolveAssetLink({
      ...(url === '' ? {} : { url }),
      ...(fileAssetUid === '' ? {} : { fileAssetUid }),
      ...(grantToken === '' ? {} : { grantToken }),
      ...(forwardContextRef === '' ? {} : { forwardContextRef }),
      ...(fileNameHint === '' ? {} : { fileNameHint }),
      ...(mimeHint === '' ? {} : { mimeHint }),
    }, requestSignal)
  },
  'files.send': async (ctx) => {
const { service, params, requestSignal } = ctx
const fileRefs = stringListParam(params, 'fileRefs')
      if (!Array.isArray(params.fileRefs) || params.fileRefs.length !== fileRefs.length) throw new ArkmePluginError('file-send-invalid', '附件引用列表无效', false, 400)
      const backgroundSound = fileBackgroundSoundParam(params, fileRefs)
      const location = params.location === undefined ? undefined : recordLocationCaptureParam(params)
      const expectedUserId = fileExpectedUserIdParam(params)
      const input = {
        sourceRef: stringParam(params, 'sourceRef'), recordUid: stringParam(params, 'recordUid'), relationUid: stringParam(params, 'relationUid'),
        fileRefs,
        ...(Array.isArray(params.attachmentOrder) ? { attachmentOrder: stringListParam(params, 'attachmentOrder') } : {}),
        ...(expectedUserId === undefined ? {} : { expectedUserId }),
        ...(backgroundSound === undefined ? {} : { backgroundSound }),
        ...(location === undefined ? {} : { location }),
        content: richSendParam({ ...params, backgroundSound: undefined }),
      }
      return booleanParam(params, 'recoverAdmission')
        ? await service.fileSend(input, requestSignal ? { signal: requestSignal } : {})
        : await service.fileSend(input)
  },
  'source.send-rich': async (ctx) => {
const { service, params } = ctx
const expectedUserId = fileExpectedUserIdParam(params)
      return await service.sendSourceRich(
        stringParam(params, 'sourceRef'),
        richSendParam(params),
        {
          ...(stringParam(params, 'recordUid') === '' ? {} : { recordUid: stringParam(params, 'recordUid') }),
          ...(stringParam(params, 'relationUid') === '' ? {} : { relationUid: stringParam(params, 'relationUid') }),
          ...(expectedUserId === undefined ? {} : { expectedUserId }),
        },
      )
  },
  'emoji.recent.list': async (ctx) => {
const { service, params, requestSignal } = ctx
return await service.recentEmojiIds(stringParam(params, 'accountKey'), requestSignal)
  },
  'conversation.viewport.read': async (ctx) => {
const { service, params, requestSignal } = ctx
return await service.conversationViewports(stringParam(params, 'accountKey'), stringParam(params, 'surface'), undefined, requestSignal)
  },
  'conversation.viewport.write': async (ctx) => {
const { service, params, requestSignal } = ctx
return await service.conversationViewports(stringParam(params, 'accountKey'), stringParam(params, 'surface'), params.entries ?? [], requestSignal)
  },
  'emoji.recent.record': async (ctx) => {
const { service, params, requestSignal } = ctx
return await service.recordRecentEmoji(stringParam(params, 'accountKey'), stringParam(params, 'emojiId'), requestSignal)
  },
  'favorite-stickers.list': async (ctx) => {
const { service } = ctx
return await service.favoriteStickers()
  },
  'reactions': async (ctx) => {
const { service, params, requestSignal } = ctx
return await service.reactions(params as unknown as import('../reaction-contract.js').ReactionRequest, requestSignal)
  },
  'favorite-stickers.add': async (ctx) => {
const { service, params } = ctx
return await service.addFavoriteSticker(favoriteStickerItemParam(params))
  },
  'favorite-stickers.send': async (ctx) => {
const { service, params } = ctx
return await service.sendFavoriteSticker(
      stringParam(params, 'sourceRef'),
      stringParam(params, 'fileAssetUid'),
      {
        ...(params.representation===undefined?{}:{representation:readTeamRepresentationSelection(params.representation)!}),
        ...(booleanParam(params, 'speakAsPersonal') ? { speakAsPersonal: true } : {}),
        ...(params.sendAtMillis===undefined?{}:{sendAtMillis:numberParam(params,'sendAtMillis',0)}),
        ...(stringParam(params, 'recordUid') === '' ? {} : { recordUid: stringParam(params, 'recordUid') }),
        ...(stringParam(params, 'relationUid') === '' ? {} : { relationUid: stringParam(params, 'relationUid') }),
      },
    )
  },
  'favorite-stickers.manage': async (ctx) => {
const { service, params } = ctx
return await service.manageFavoriteSticker(
      stringParam(params, 'fileAssetUid'), favoriteStickerManageActionParam(params),
    )
  },
  'sticker-packs.detail': async (ctx) => {
const { service, params, requestSignal } = ctx
return await service.stickerPackDetail({
      pack_id: stringParam(params, 'pack_id') || stringParam(params, 'packId'),
      ...((stringParam(params, 'pack_version') || stringParam(params, 'packVersion')) === ''
        ? {}
        : { pack_version: stringParam(params, 'pack_version') || stringParam(params, 'packVersion') }),
    }, requestSignal)
  },
  'sticker-packs.market.list': async (ctx) => {
const { service, params, requestSignal } = ctx
return await service.stickerPackMarketList({
      ...(stringParam(params, 'style_tag') === '' ? {} : { style_tag: stringParam(params, 'style_tag') }),
      ...(params.pack_mode === 'static' || params.pack_mode === 'animated' || params.pack_mode === 'all'
        ? { pack_mode: params.pack_mode }
        : {}),
      ...(params.sort === 'popular' || params.sort === 'latest' ? { sort: params.sort } : {}),
      ...(stringParam(params, 'query') === '' ? {} : { query: stringParam(params, 'query') }),
      ...(stringParam(params, 'cursor') === '' ? {} : { cursor: stringParam(params, 'cursor') }),
      ...(params.limit === undefined ? {} : { limit: numberParam(params, 'limit', 20) }),
    }, requestSignal)
  },
  'sticker-packs.visibility.update': async (ctx) => {
const { service, params, requestSignal } = ctx
return await service.stickerPackVisibilityUpdate({
      pack_id: stringParam(params, 'pack_id') || stringParam(params, 'packId'),
      target_version: stringParam(params, 'target_version') || stringParam(params, 'targetVersion'),
      target_visibility: (stringParam(params, 'target_visibility') || stringParam(params, 'targetVisibility')) as 'public' | 'private',
      ...(typeof params.name === 'string' ? { name: params.name } : {}),
      ...(typeof params.description === 'string' ? { description: params.description } : {}),
      ...(typeof params.public_recipe_visible === 'boolean' ? { public_recipe_visible: params.public_recipe_visible } : {}),
      ...(typeof params.public_recipe_prompt === 'string' ? { public_recipe_prompt: params.public_recipe_prompt } : {}),
      ...(typeof params.show_creation_context === 'boolean' ? { show_creation_context: params.show_creation_context } : {}),
      ...(Array.isArray(params.selected_context_message_ids)
        ? {
          selected_context_message_ids: params.selected_context_message_ids.filter(
            (item): item is string => typeof item === 'string',
          ),
        }
        : {}),
      ...(typeof params.portrait_rights_confirmed === 'boolean' ? { portrait_rights_confirmed: params.portrait_rights_confirmed } : {}),
    }, requestSignal)
  },
  'sticker-packs.subscriptions.list': async (ctx) => {
const { service, requestSignal } = ctx
return await service.stickerPackSubscriptionsList(requestSignal)
  },
  'sticker-packs.subscriptions.mutate': async (ctx) => {
const { service, params, requestSignal } = ctx
return await service.stickerPackSubscriptionsMutate({
      action: stringParam(params, 'action') as import('../sticker-pack-contract.js').StickerPackSubscriptionAction,
      ...((stringParam(params, 'pack_id') || stringParam(params, 'packId')) === ''
        ? {}
        : { pack_id: stringParam(params, 'pack_id') || stringParam(params, 'packId') }),
      ...(Array.isArray(params.ordered_pack_ids)
        ? { ordered_pack_ids: params.ordered_pack_ids.filter((item): item is string => typeof item === 'string') }
        : {}),
    }, requestSignal)
  },
  'sticker-packs.author.list': async (ctx) => {
const { service, params, requestSignal } = ctx
return await service.stickerPackAuthorList({
      author_user_id: numberParam(params, 'author_user_id', numberParam(params, 'authorUserId', 0)),
      ...(stringParam(params, 'cursor') === '' ? {} : { cursor: stringParam(params, 'cursor') }),
      ...(params.limit === undefined ? {} : { limit: numberParam(params, 'limit', 20) }),
    }, requestSignal)
  },
  'sticker-packs.derivatives.list': async (ctx) => {
const { service, params, requestSignal } = ctx
return await service.stickerPackDerivativesList({
      parentPackId: stringParam(params, 'parentPackId') || stringParam(params, 'parent_pack_id'),
      ...(stringParam(params, 'cursor') === '' ? {} : { cursor: stringParam(params, 'cursor') }),
      ...(params.limit === undefined ? {} : { limit: numberParam(params, 'limit', 20) }),
    }, requestSignal)
  },
  'sticker-workshop.jobs.query': async (ctx) => {
const { service, params, requestSignal } = ctx
const payload = params.input !== undefined && params.input !== null && typeof params.input === 'object' && !Array.isArray(params.input)
        ? params.input as Record<string, unknown>
        : params
      return await service.stickerWorkshopJobQuery({
        job_uid: stringParam(payload, 'job_uid') || stringParam(payload, 'jobId'),
      }, requestSignal)
  },
  'sticker-packs.send': async (ctx) => {
const { service, params, requestSignal } = ctx
const rawMeta = params.stickerMeta !== null && typeof params.stickerMeta === 'object' && !Array.isArray(params.stickerMeta)
        ? params.stickerMeta as Record<string, unknown>
        : params.sticker_meta !== null && typeof params.sticker_meta === 'object' && !Array.isArray(params.sticker_meta)
          ? params.sticker_meta as Record<string, unknown>
          : undefined
      const metaPackId = rawMeta ? (stringParam(rawMeta, 'packId') || stringParam(rawMeta, 'pack_id')) : ''
      const metaPackVersion = rawMeta ? (stringParam(rawMeta, 'packVersion') || stringParam(rawMeta, 'pack_version')) : ''
      const metaStickerId = rawMeta ? (stringParam(rawMeta, 'stickerId') || stringParam(rawMeta, 'sticker_id')) : ''
      const metaCaption = rawMeta ? stringParam(rawMeta, 'caption') : ''
      const metaAnimated = rawMeta ? (rawMeta.isAnimated === true || rawMeta.is_animated === true) : false
      return await service.sendPackSticker({
        sourceRef: stringParam(params, 'sourceRef'),
        fileAssetUid: stringParam(params, 'fileAssetUid'),
        ...(stringParam(params, 'fileName') === '' ? {} : { fileName: stringParam(params, 'fileName') }),
        ...(stringParam(params, 'mimeType') === '' ? {} : { mimeType: stringParam(params, 'mimeType') }),
        ...(rawMeta !== undefined && (metaPackId !== '' || metaStickerId !== '')
          ? {
            stickerMeta: {
              packId: metaPackId,
              ...(metaPackVersion === '' ? {} : { packVersion: metaPackVersion }),
              stickerId: metaStickerId,
              ...(metaCaption === '' ? {} : { caption: metaCaption }),
              isAnimated: metaAnimated,
            },
          }
          : {}),
        ...(params.representation === undefined ? {} : { representation: readTeamRepresentationSelection(params.representation)! }),
        ...(booleanParam(params, 'speakAsPersonal') ? { speakAsPersonal: true } : {}),
        ...(params.sendAtMillis === undefined ? {} : { sendAtMillis: numberParam(params, 'sendAtMillis', 0) }),
        ...(stringParam(params, 'recordUid') === '' ? {} : { recordUid: stringParam(params, 'recordUid') }),
        ...(stringParam(params, 'relationUid') === '' ? {} : { relationUid: stringParam(params, 'relationUid') }),
      }, requestSignal)
  },
  'source.long-article.own': async (ctx) => {
const { service, params, requestSignal } = ctx
return await service.ownLongArticle(stringParam(params, 'itemUid'), numberParam(params, 'expectedUserId', 0), requestSignal)
  },
  'source.long-article.publish': async (ctx) => {
const { service, params, requestSignal } = ctx
return await service.publishLongArticle(stringParam(params, 'sourceRef'), {
      ...(params.representation===undefined?{}:{representation:readTeamRepresentationSelection(params.representation)!}),
      ...(booleanParam(params, 'speakAsPersonal') ? { speakAsPersonal: true } : {}),
      ...(params.sendAtMillis===undefined?{}:{sendAtMillis:numberParam(params,'sendAtMillis',0)}),
      ...(params.expectedUserId === undefined ? {} : { expectedUserId: numberParam(params, 'expectedUserId', 0) }),
      title: stringParam(params, 'title'), textContent: stringParam(params, 'textContent'),
      textFormat: params.textFormat === 'markdown' ? 'markdown' : 'plain',
      ...(params.images === undefined ? {} : { images: longArticleImagesParam(params)! }),
      recordUid: stringParam(params, 'recordUid'), relationUid: stringParam(params, 'relationUid'),
      recordDurationMillis: Math.max(0, Math.trunc(numberParam(params, 'recordDurationMillis', 0))),
      ...(captureContextParam(params) === undefined ? {} : { captureContext: captureContextParam(params)! }),
    }, requestSignal)
  },
  'source.long-article.detail': async (ctx) => {
const { service, params, requestSignal } = ctx
return await service.longArticleDetail(
      stringParam(params, 'sourceRef'),
      stringParam(params, 'itemUid'),
      requestSignal,
      stringParam(params, 'messageActionRef'),
    )
  },
  'source.long-article.update': async (ctx) => {
const { service, params } = ctx
return await service.updateLongArticle(
      stringParam(params, 'sourceRef'),
      stringParam(params, 'itemUid'),
      {
        title: stringParam(params, 'title'),
        textContent: stringParam(params, 'textContent'),
        ...(params.textFormat === 'markdown' || params.textFormat === 'plain' ? { textFormat: params.textFormat } : {}),
        ...(params.images === undefined ? {} : { images: longArticleImagesParam(params)! }),
        ...(params.editAtMillis === undefined ? {} : { editAtMillis: numberParam(params, 'editAtMillis', 0) }),
        ...(params.revisionUid === undefined ? {} : { revisionUid: stringParam(params, 'revisionUid') }),
        editDurationMillis: Math.max(0, Math.trunc(numberParam(params, 'editDurationMillis', 0))),
      },
    )
  },
  'source.long-article.draft.get': async (ctx) => {
const { service, params } = ctx
return await service.getLongArticleDraft(
      stringParam(params, 'sourceRef'),
      stringParam(params, 'itemUid') || undefined,
      stringParam(params,'draftScope') || undefined,
    )
  },
  'source.long-article.draft.put': async (ctx) => {
const { service, params } = ctx
return await service.putLongArticleDraft({
      ...(params.editAtMillis === undefined ? {} : { editAtMillis: numberParam(params, 'editAtMillis', 0) }),
      ...(params.revisionUid === undefined ? {} : { revisionUid: stringParam(params, 'revisionUid') }),
      ...(params.sendAtMillis===undefined?{}:{sendAtMillis:numberParam(params,'sendAtMillis',0)}),
      ...(stringParam(params,'draftScope')?{draftScope:stringParam(params,'draftScope')} : {}),
      ...(params.autoPublish === true ? { autoPublish: true } : {}),
      ...(typeof params.baseVersion === 'number' && Number.isSafeInteger(params.baseVersion) && params.baseVersion > 0 ? { baseVersion: params.baseVersion } : {}),
      ...(params.textFormat === 'markdown' || params.textFormat === 'plain' ? { textFormat: params.textFormat } : {}),
      ...(params.images === undefined ? {} : { images: longArticleImagesParam(params)! }),
      ...(params.document && typeof params.document === 'object' && !Array.isArray(params.document) ? { document: params.document as Record<string, unknown> } : {}),
      ...(typeof params.recordUid === 'string' ? { recordUid: params.recordUid } : {}),
      ...(typeof params.relationUid === 'string' ? { relationUid: params.relationUid } : {}),
      sourceRef: stringParam(params, 'sourceRef'),
      ...(stringParam(params, 'itemUid') === '' ? {} : { itemUid: stringParam(params, 'itemUid') }),
      title: stringParam(params, 'title'),
      textContent: stringParam(params, 'textContent'),
      durationMillis: Math.max(0, Math.trunc(numberParam(params, 'durationMillis', 0))),
      updatedAtMillis: Date.now(),
    })
  },
  'source.long-article.draft.delete': async (ctx) => {
const { service, params } = ctx
return await service.removeLongArticleDraft(
      stringParam(params, 'sourceRef'),
      stringParam(params, 'itemUid') || undefined,
      stringParam(params,'expectedRecordUid') || undefined,
      stringParam(params,'draftScope') || undefined,
    )
  },
  'source.record-reedit.detail': async (ctx) => {
const { service, params } = ctx
return await service.recordReeditEditor(
      stringParam(params, 'sourceRef'),
      stringParam(params, 'itemUid'),
    )
  },
  'source.record-reedit.draft.put': async (ctx) => {
const { service, params } = ctx
const prepared = await service.saveRecordReeditDraft({
        sourceRef: stringParam(params, 'sourceRef'),
        itemUid: stringParam(params, 'itemUid'),
        ...(params.newText === undefined ? {} : { newText: stringParam(params, 'newText') }),
        ...(params.mentions === undefined ? {} : { mentions: parseArkmeRecordReeditMentions(params.mentions) }),
        ...(params.newTitle === undefined ? {} : { newTitle: stringParam(params, 'newTitle') }),
        ...(params.attachments === undefined ? {} : { attachments: parseArkmeRecordReeditAttachments(params.attachments) }),
        ...(params.expectedDraftRevision === undefined ? {} : { expectedDraftRevision: numberParam(params, 'expectedDraftRevision', -1) }),
        ...(params.expectedVersion === undefined ? {} : { expectedVersion: Math.trunc(numberParam(params, 'expectedVersion', 0)) }),
      })
      return { saved: true, draftRevision: prepared.draftRevision }
  },
  'source.record-reedit.submissions': async (ctx) => {
const { service, params } = ctx
return await service.recordReeditSubmissions(stringParam(params, 'sourceRef'))
  },
  'source.record-reedit.resume': async (ctx) => {
const { service, params } = ctx
await service.resumeRecordReeditSubmissions(stringParam(params, 'sourceRef'), params.reconcile === true)
return { resumed: true }
  },
  'source.record-reedit.acknowledge': async (ctx) => {
const { service, params } = ctx
await service.acknowledgeRecordReeditSubmission(stringParam(params, 'sourceRef'), stringParam(params, 'submissionId'), numberParam(params, 'version', 0))
      return { acknowledged: true }
  },
  'source.record-reedit.submit': handleSourceRecordReeditSubmitGroup,
  'source.record-reedit.update': handleSourceRecordReeditSubmitGroup,
  'source.record-reedit.draft.delete': async (ctx) => {
const { service, params } = ctx
const prepared = await service.prepareDiscardRecordReeditDraft(
        stringParam(params, 'sourceRef'), stringParam(params, 'itemUid'),
      )
      if (params.expectedDraftRevision !== undefined
        && params.expectedDraftRevision !== prepared.draftRevision) {
        throw new ArkmePluginError('record-reedit-draft-changed', '草稿已变化，请重新读取后再确认放弃', false, 409)
      }
      return await service.discardRecordReeditDraft(prepared)
  },
}
