import { type HostRouteContext, type HostRouteTable, MAX_MESSAGE_ACTION_REF_CHARS, arkoHistoryQueryParams, arkoWaitMillisParam, arrangementListStatusParam, arrangementMutationIntentParam, booleanParam, cursorParam, numberParam, optionalNumberParam, optionalPositiveIntegerParam, optionalTextFormatParam, requiredArrangementReminderEnabledParam, searchScopeParam, stringListParam, stringParam, timelineCursorParam, worldPublishFileAssetsParam, worldRecordPreviewRefsParam } from './types.js'
import { ARRANGEMENT_OCCURRENCE_ACTIONS } from '../arrangement-occurrence.js'
import type { RecordManifestImportItemInput } from '../record-manifest-import-contract.js'
import { parseDayReviewQuery, reviewText } from '../calendar-day-review.js'
import { parseArrangementBoardCachePages } from '../arrangement-board-cache.js'
import { ArkmePluginError } from '../arkme-service.js'
import type { ArkmeAiVideoJobStatus, ArkmeSearchSceneKind } from '../types.js'

function handleArrangementsOccurrencesEventsGroup(ctx: HostRouteContext): unknown {
const { service, operation, params, requestSignal } = ctx
const action = ARRANGEMENT_OCCURRENCE_ACTIONS[operation as keyof typeof ARRANGEMENT_OCCURRENCE_ACTIONS]
      const decision = params.action
      if (decision !== undefined && decision !== 'merge' && decision !== 'create' && decision !== 'ignore') {
        throw new ArkmePluginError('invalid-params', '确认操作无效', false, 400)
      }
      return service.arrangementOccurrenceRequest(action, stringParam(params, 'expectedAccountScope'), {
        ...(typeof params.arrangementRef === 'string' ? { arrangementRef: params.arrangementRef } : {}),
        ...(typeof params.reviewId === 'string' ? { reviewId: params.reviewId } : {}),
        ...(decision === undefined ? {} : { action: decision }),
        ...(typeof params.targetRef === 'string' ? { targetRef: params.targetRef } : {}),
        ...(typeof params.targetVersion === 'number' ? { targetVersion: params.targetVersion } : {}),
        ...(Array.isArray(params.selectedRefs) ? { selectedRefs: stringListParam(params, 'selectedRefs') } : {}),
        ...(typeof params.expectedRouteKey === 'string' ? { expectedRouteKey: params.expectedRouteKey } : {}),
      }, requestSignal)
}

function handleArrangementsRecognitionSettingsGetGroup(ctx: HostRouteContext): unknown {
const { service, operation, params, requestSignal } = ctx
if (operation === 'arrangements.recognition.settings.set' && (typeof params.source !== 'string' || typeof params.routeKey !== 'string')) throw new ArkmePluginError('invalid-params', '模型设置参数无效', false, 400)
      const action = operation.replace('arrangements.recognition.', '').replace('settings.', 'settings/') as 'settings/get' | 'settings/set' | 'trace' | 'preview' | 'apply'
      return service.arrangementRecognitionRequest(action, stringParam(params, 'expectedAccountScope'), {
        ...(typeof params.source === 'string' ? { source: params.source } : {}), ...(typeof params.routeKey === 'string' ? { routeKey: params.routeKey } : {}),
        ...(typeof params.arrangementRef === 'string' ? { arrangementRef: params.arrangementRef } : {}), ...(typeof params.previewId === 'string' ? { previewId: params.previewId } : {}), ...(typeof params.expectedRouteKey === 'string' ? { expectedRouteKey: params.expectedRouteKey } : {}), ...(typeof params.traceId === 'string' ? {traceId:params.traceId} : {}),
      }, requestSignal)
}

async function handleArrangementsRestoreGroup(ctx: HostRouteContext): Promise<unknown> {
const { service, operation, params, requestSignal } = ctx
return await service.restoreArrangement({ arrangementRef: stringParam(params, 'arrangementRef'), requestId: stringParam(params, 'requestId'), expectedVersion: numberParam(params, 'expectedVersion', Number.NaN) }, operation === 'arrangements.restore.result', requestSignal)
}

function handleArrangementsConversationRecognitionGetGroup(ctx: HostRouteContext): unknown {
const { service, operation, params, requestSignal } = ctx
const write = operation.endsWith('.set')
      if (write && (typeof params.enabled !== 'boolean' || !Number.isSafeInteger(params.expectedVersion) || Number(params.expectedVersion) < 0)) throw new ArkmePluginError('invalid-params', '安排识别开关参数无效', false, 400)
      return service.conversationArrangementRecognition(stringParam(params, 'expectedAccountScope'), stringParam(params, 'sourceRef'), stringParam(params, 'teamConversationRef'), write ? { enabled: params.enabled as boolean, version: Number(params.expectedVersion) } : undefined, requestSignal)
}

export const recordsCalendarArrangementsHostRoutes: HostRouteTable = {
  'statistics.keywords': (ctx) => {
const { service, params, requestSignal } = ctx
return service.personalKeywordsRead(params, requestSignal)
  },
  'statistics.keyword-records': (ctx) => {
const { service, params, requestSignal } = ctx
return service.personalKeywordRecords(params, requestSignal)
  },
  'statistics.detail': (ctx) => {
const { service, params, requestSignal } = ctx
return service.statisticsRead('detail', params, requestSignal)
  },
  'statistics.active': (ctx) => {
const { service, params, requestSignal } = ctx
return service.statisticsRead('active', params, requestSignal)
  },
  'statistics.long': (ctx) => {
const { service, params, requestSignal } = ctx
return service.statisticsRead('long', params, requestSignal)
  },
  'record.app.detail': async (ctx) => {
const { service, params, requestSignal } = ctx
return await service.personalRecordDetail(String(params.recordUid ?? ''), requestSignal)
  },
  'calendar.chat-statistics': async (ctx) => {
const { service, params, requestSignal } = ctx
return await service.calendarChatStatistics({
      ...(params?.background === true ? { background: true } : {}),
      sourceRef: stringParam(params, 'sourceRef'),
      timezone: stringParam(params, 'timezone'),
      timezoneOffsetMillis: numberParam(params, 'timezoneOffsetMillis', 0),
      ...(requestSignal === undefined ? {} : { signal: requestSignal }),
    })
  },
  'calendar.self-statistics': async (ctx) => {
const { service, params, requestSignal } = ctx
return await service.calendarBuckets({
      selfStatistics: true,
      ...(params?.background === true ? { background: true } : {}),
      sourceRef: stringParam(params, 'sourceRef'),
      ...(stringParam(params, 'timezone') === '' ? {} : { timezone: stringParam(params, 'timezone') }),
      ...(requestSignal === undefined ? {} : { signal: requestSignal }),
    })
  },
  'calendar.buckets': async (ctx) => {
const { service, params, requestSignal } = ctx
return await service.calendarBuckets({
      ...(params?.background === true ? { background: true } : {}),
      startDate: stringParam(params, 'startDate'),
      ...(params?.sourceRef === undefined ? {} : { sourceRef: stringParam(params, 'sourceRef') }),
      ...(requestSignal === undefined ? {} : { signal: requestSignal }),
      endDate: stringParam(params, 'endDate'),
      ...(stringParam(params, 'timezone') === '' ? {} : { timezone: stringParam(params, 'timezone') }),
    })
  },
  'calendar.activity': async (ctx) => {
const { service, params, requestSignal } = ctx
const source = params?.source
      const mode = params?.mode
      if (!['record', 'chat', 'call', 'audio', 'arko', 'bot'].includes(source as string)
        || !['buckets', 'details', 'coverage', 'transcripts'].includes(mode as string)) {
        throw new ArkmePluginError('calendar-activity-invalid', '我的一天数据源或读取模式无效', false, 400)
      }
      const body = params?.body
      if (body === null || typeof body !== 'object' || Array.isArray(body)) {
        throw new ArkmePluginError('calendar-activity-body-invalid', '我的一天请求参数无效', false, 400)
      }
      return await service.calendarBuckets({
        activity: {
          source: source as 'record' | 'chat' | 'call' | 'audio' | 'arko' | 'bot',
          mode: mode as 'buckets' | 'details' | 'coverage' | 'transcripts',
          body: body as Record<string, unknown>,
        },
        ...(requestSignal === undefined ? {} : { signal: requestSignal }),
      })
  },
  'calendar.day-recap': async (ctx) => {
const { service, params, requestSignal } = ctx
return await service.generateDayRecap(params, requestSignal)
  },
  'calendar.day-review.reconcile': async (ctx) => {
const { service, params, requestSignal } = ctx
return await service.reconcileDayReview(params, requestSignal)
  },
  'calendar.day-review.resume': async (ctx) => {
const { service, params, requestSignal } = ctx
return await service.resumeDayReview(params, requestSignal)
  },
  'calendar.day-review.evidence': async (ctx) => {
const { service, params, requestSignal } = ctx
return await service.dayReviewEvidence({ ...parseDayReviewQuery(params), resultId: reviewText(params.resultId), sourceRef: reviewText(params.sourceRef, 4096) }, requestSignal)
  },
  'calendar.day-review.state': async (ctx) => {
const { service, params, requestSignal } = ctx
return await service.dayReviewState(params, requestSignal)
  },
  'calendar.day-review.month-status': async (ctx) => {
const { service, params, requestSignal } = ctx
return await service.dayReviewMonthStatus(params, requestSignal)
  },
  'calendar.day-review.create': async (ctx) => {
const { service, params, requestSignal } = ctx
return await service.createDayReview(params, requestSignal)
  },
  'calendar.day-review.result': async (ctx) => {
const { service, params, requestSignal } = ctx
return await service.dayReviewResult(params, requestSignal)
  },
  'calendar.day-review.source': async (ctx) => {
const { service, params, requestSignal } = ctx
return await service.dayReviewSource(params, requestSignal)
  },
  'calendar.day-review.models': async (ctx) => {
const { service, params, requestSignal } = ctx
return await service.dayReviewModels(params, requestSignal)
  },
  'calendar.day-review.prompts': async (ctx) => {
const { service, params, requestSignal } = ctx
return await service.dayReviewPrompts(params, requestSignal)
  },
  'calendar.record-location': async (ctx) => {
const { service, params, requestSignal } = ctx
return await service.calendarRecordLocation(stringParam(params, 'locationRef'), requestSignal)
  },
  'calendar.records': async (ctx) => {
const { service, params, requestSignal } = ctx
const cursor = cursorParam(params)
      if (params?.cursor !== undefined && (cursor === undefined || !Number.isSafeInteger(cursor.sendAtMillis))) {
        throw new ArkmePluginError('calendar-cursor-invalid', '日历分页游标必须同时包含时间和记录 ID', false, 400)
      }
      return await service.calendarRecords({
        bucketDate: stringParam(params, 'bucketDate'),
        ...(params?.sourceRef === undefined ? {} : { sourceRef: stringParam(params, 'sourceRef') }),
        ...(requestSignal === undefined ? {} : { signal: requestSignal }),
        limit: numberParam(params, 'limit', 20),
        ...(params?.oldestFirst === undefined ? {} : { oldestFirst: booleanParam(params, 'oldestFirst') }),
        ...(stringParam(params, 'timezone') === '' ? {} : { timezone: stringParam(params, 'timezone') }),
        ...(cursor === undefined ? {} : { cursor }),
      })
  },
  'search.conversations': async (ctx) => {
const { service, params, requestSignal } = ctx
return await service.searchConversationNames({
      query: stringParam(params, 'query'),
      ...(stringParam(params, 'cursor') === '' ? {} : { cursor: stringParam(params, 'cursor') }),
      ...(requestSignal === undefined ? {} : { signal: requestSignal }),
    })
  },
  'search.records': async (ctx) => {
const { service, params, requestSignal } = ctx
return await service.searchRemote({
      query: stringParam(params, 'query'),
      limit: numberParam(params, 'limit', 20),
      ...(stringParam(params, 'cursor') === '' ? {} : { cursor: stringParam(params, 'cursor') }),
      ...searchScopeParam(params),
      ...(stringParam(params, 'sourceUid') === '' ? {} : { sourceUid: stringParam(params, 'sourceUid') }),
      ...(params?.sourceRef === undefined ? {} : { sourceRef: stringParam(params, 'sourceRef') }),
      ...(requestSignal === undefined ? {} : { signal: requestSignal }),
    })
  },
  'images.list': async (ctx) => {
const { service, params } = ctx
return await service.searchImages({
      limit: numberParam(params, 'limit', 20),
      ...(stringParam(params, 'cursor') === '' ? {} : { cursor: stringParam(params, 'cursor') }),
    })
  },
  'search.locations': async (ctx) => {
const { service, params, requestSignal } = ctx
return await service.searchLocations(params as unknown as import('../location-search.js').LocationQuery, requestSignal)
  },
  'search.conversation-locations': async (ctx) => {
const { service, params, requestSignal } = ctx
return await service.searchConversationLocations({ sourceRef: stringParam(params, 'sourceRef'),
      ...(params?.cursor !== undefined ? { cursor: stringParam(params, 'cursor') } : {}) }, requestSignal)
  },
  'articles.list': async (ctx) => {
const { service, params, requestSignal } = ctx
return await service.searchScene({ scene: 'long_article', articleScope: (typeof params.scope === 'string' ? params.scope : 'recent') as import('../types.js').ArkmeLongArticleBrowseScope, limit: typeof params.limit === 'number' ? params.limit : 30, ...(typeof params.cursor === 'string' ? { cursor: params.cursor } : {}), ...(requestSignal ? { signal: requestSignal } : {}) })
  },
  'search.scene': async (ctx) => {
const { service, params, requestSignal } = ctx
const scene = stringParam(params, 'scene') as ArkmeSearchSceneKind
      const limit = numberParam(params, 'limit', 20)
      const cursor = stringParam(params, 'cursor')
      return await service.searchScene({ scene, limit, ...(cursor === '' ? {} : { cursor }),
        ...(params?.articleScope === undefined ? {} : { articleScope: stringParam(params, 'articleScope') as import('../types.js').ArkmeLongArticleBrowseScope }),
        ...searchScopeParam(params),
        ...(stringParam(params, 'sourceUid') === '' ? {} : { sourceUid: stringParam(params, 'sourceUid') }),
        ...(params?.sourceRef === undefined ? {} : { sourceRef: stringParam(params, 'sourceRef') }),
        ...(requestSignal === undefined ? {} : { signal: requestSignal }),
      })
  },
  'search.recordings': async (ctx) => {
const { service, params } = ctx
return await service.searchRecordings({
      query: stringParam(params, 'query'),
      limit: numberParam(params, 'limit', 20),
      ...(stringParam(params, 'cursor') === '' ? {} : { cursor: stringParam(params, 'cursor') }),
    })
  },
  'search.history': async (ctx) => {
const { service, params } = ctx
return await service.searchHistory(numberParam(params, 'limit', 10))
  },
  'search.history.create': async (ctx) => {
const { service, params } = ctx
return await service.createSearchHistory(stringParam(params, 'query'))
  },
  'ai-video.list': async (ctx) => {
const { service, params } = ctx
return await service.aiVideoList({
      limit: numberParam(params, 'limit', 20),
      ...(stringParam(params, 'cursor') === '' ? {} : { cursor: stringParam(params, 'cursor') }),
      ...(stringListParam(params, 'statuses').length === 0
        ? {}
        : { statuses: stringListParam(params, 'statuses') as ArkmeAiVideoJobStatus[] }),
    })
  },
  'ai-letter.list': async (ctx) => {
const { service, params, requestSignal } = ctx
return await service.listAiLetters({
      periodType: numberParam(params, 'periodType', 0),
      cursorStartAt: numberParam(params, 'cursorStartAt', 0),
      limit: Math.min(50, Math.max(1, Math.trunc(numberParam(params, 'limit', 20)))),
      ...(requestSignal === undefined ? {} : { signal: requestSignal }),
    })
  },
  'ai-letter.unread': async (ctx) => {
const { service, requestSignal } = ctx
return await service.aiLetterUnread(requestSignal)
  },
  'ai-letter.mark-read': async (ctx) => {
const { service, params, requestSignal } = ctx
const letterIds = [...new Set(stringListParam(params, 'letterIds').map(value => value.trim()).filter(value => value !== ''))].slice(0, 50)
      return await service.markAiLettersRead(letterIds, requestSignal)
  },
  'arko.pending.read': async (ctx) => {
const { service, params } = ctx
return await service.arkoPendingTurns(optionalPositiveIntegerParam(params,'expectedUserId'))
  },
  'arko.pending.prepare': async (ctx) => {
const { service, params } = ctx
await service.arkoPrepareTurn(params.turn as import('../arko-turn-contract.js').ArkmeArkoPendingTurn);
return {saved:true}
  },
  'arko.pending.acknowledge': async (ctx) => {
const { service, params } = ctx
await service.arkoAcknowledgeTurn(stringParam(params,'clientTurnUid'),optionalPositiveIntegerParam(params,'expectedUserId'));
return {saved:true}
  },
  'arko.profile': async (ctx) => {
const { service } = ctx
return await service.arkoProfile()
  },
  'arko.profile.thinking-mode': async (ctx) => {
const { service, params, requestSignal } = ctx
const rawMode = stringParam(params, 'thinkingMode').trim().toLowerCase()
      if (rawMode !== 'auto' && rawMode !== 'fast' && rawMode !== 'deep') {
        throw new ArkmePluginError('arko-thinking-mode-invalid', '思考模式参数无效', false, 400)
      }
      return await service.arkoUpdateThinkingMode(rawMode, requestSignal)
  },
  'arko.local-mark.capabilities': async (ctx) => {
const { service, params, requestSignal } = ctx
return await service.arkoLocalMarkCapabilities(stringParam(params, 'sourceRef'), requestSignal)
  },
  'arko.local-mark.list': async (ctx) => {
const { service, params, requestSignal } = ctx
return await service.arkoLocalMarks(stringParam(params, 'sourceRef'), stringListParam(params, 'markRefs'), requestSignal)
  },
  'arko.local-mark.change': async (ctx) => {
const { service, params, requestSignal } = ctx
return await service.changeArkoLocalMark(stringParam(params, 'sourceRef'), stringParam(params, 'markRef'), params.change as import('../message-annotations.js').MessageUnderlineChange, requestSignal)
  },
  'arko.session': async (ctx) => {
const { service } = ctx
return await service.arkoEnsureSession()
  },
  'arko.new-session': async (ctx) => {
const { service, params, requestSignal } = ctx
return await service.arkoCreateSession(requestSignal, params.thread === true ? { thread: true } : undefined)
  },
  'arko.conversations.list': async (ctx) => {
const { service, params, requestSignal } = ctx
return await service.arkoConversationsList(
      numberParam(params, 'offset', 0),
      numberParam(params, 'limit', 30),
      requestSignal,
    )
  },
  'arko.conversations.rename': async (ctx) => {
const { service, params, requestSignal } = ctx
return await service.arkoConversationRename(
      numberParam(params, 'sessionId', 0),
      stringParam(params, 'title'),
      requestSignal,
    )
  },
  'arko.conversations.delete': async (ctx) => {
const { service, params, requestSignal } = ctx
return await service.arkoConversationDelete(
      numberParam(params, 'sessionId', 0),
      requestSignal,
    )
  },
  'arko.conversations.presence': async (ctx) => {
const { service, params, requestSignal } = ctx
return await service.arkoConversationPresence(
      numberParam(params, 'sessionId', 0),
      params.viewing === true,
      requestSignal,
    )
  },
  'arko.conversations.mark-read': async (ctx) => {
const { service, params, requestSignal } = ctx
const ids = Array.isArray(params.sessionIds)
        ? params.sessionIds.filter((value): value is number => typeof value === 'number' && Number.isSafeInteger(value) && value > 0)
        : []
      return await service.arkoConversationsMarkRead(ids, requestSignal)
  },
  'arko.client-action.submit': async (ctx) => {
const { service, params, requestSignal } = ctx
return await service.arkoSubmitClientAction({
      sessionId: numberParam(params, 'sessionId', 0),
      assistantMsgId: numberParam(params, 'assistantMsgId', 0),
      runUid: stringParam(params, 'runUid'),
      actionUid: stringParam(params, 'actionUid'),
      ...(typeof params.resultUid === 'string' && params.resultUid.trim() !== '' ? { resultUid: params.resultUid.trim() } : {}),
      toolCallId: stringParam(params, 'toolCallId'),
      toolName: stringParam(params, 'toolName'),
      clientActionKind: stringParam(params, 'clientActionKind'),
      clientResult: (params.clientResult && typeof params.clientResult === 'object' ? params.clientResult : {}) as Record<string, unknown>,
    }, requestSignal)
  },
  'arko.call.start': async (ctx) => {
const { service, params, requestSignal } = ctx
return await service.arkoStartCallAction({
      sessionId: numberParam(params, 'sessionId', 0),
      assistantMsgId: numberParam(params, 'assistantMsgId', 0),
      runUid: stringParam(params, 'runUid'),
      actionUid: stringParam(params, 'actionUid'),
      toolCallId: stringParam(params, 'toolCallId'),
      toolName: stringParam(params, 'toolName') || 'start_call',
      clientActionKind: stringParam(params, 'clientActionKind') || 'client.call.start.v1',
      policy: (params.policy && typeof params.policy === 'object' ? params.policy : {}) as Record<string, unknown>,
    }, requestSignal)
  },
  'appearance.theme.share.create': async (ctx) => {
const { service, params, requestSignal } = ctx
return await service.createAppearanceThemeShare(
      (params.theme && typeof params.theme === 'object' ? params.theme : {}) as Record<string, unknown>,
      params.cardLayout && typeof params.cardLayout === 'object' ? (params.cardLayout as Record<string, unknown>) : undefined,
      requestSignal,
    )
  },
  'appearance.theme.share.resolve': async (ctx) => {
const { service, params, requestSignal } = ctx
return await service.resolveAppearanceThemeShare(
      stringParam(params, 'sid'),
      requestSignal,
    )
  },
  'appearance.theme.market.query': async (ctx) => {
const { service, params, requestSignal } = ctx
return await service.queryAppearanceThemeMarket({
      ...(typeof params.limit === 'number' ? { limit: params.limit } : {}),
      ...(typeof params.beforeAt === 'number' ? { beforeAt: params.beforeAt } : {}),
      ...(typeof params.afterUid === 'string' ? { afterUid: params.afterUid } : {}),
      ...(typeof params.userId === 'number' ? { userId: params.userId } : {}),
    }, requestSignal)
  },
  'appearance.theme.market.publish': async (ctx) => {
const { service, params, requestSignal } = ctx
return await service.publishAppearanceThemeMarket({
      shareSid: stringParam(params, 'shareSid'),
      name: stringParam(params, 'name'),
      theme: (params.theme && typeof params.theme === 'object' ? params.theme : {}) as Record<string, unknown>,
      cardLayout: params.cardLayout && typeof params.cardLayout === 'object' ? (params.cardLayout as Record<string, unknown>) : null,
      ...(typeof params.caption === 'string' ? { caption: params.caption } : {}),
    }, requestSignal)
  },
  'appearance.theme.market.unpublish': async (ctx) => {
const { service, params, requestSignal } = ctx
return await service.unpublishAppearanceThemeMarket(
      stringParam(params, 'recordUid'),
      requestSignal,
    )
  },
  'music-works.public.list': async (ctx) => {
const { service, params, requestSignal } = ctx
return await service.listPublicMusicWorks({
      ...(params.sort === 'latest' || params.sort === 'recommend' || params.sort === 'hot' ? { sort: params.sort } : {}),
      ...(typeof params.query === 'string' ? { query: params.query } : {}),
      ...(typeof params.cursor === 'string' ? { cursor: params.cursor } : {}),
      ...(typeof params.limit === 'number' ? { limit: params.limit } : {}),
    }, requestSignal)
  },
  'music-works.mine.list': async (ctx) => {
const { service, params, requestSignal } = ctx
return await service.listMyMusicWorks({
      ...(params.visibility === 'all' || params.visibility === 'public' || params.visibility === 'private' ? { visibility: params.visibility } : {}),
      ...(typeof params.cursor === 'string' ? { cursor: params.cursor } : {}),
      ...(typeof params.limit === 'number' ? { limit: params.limit } : {}),
    }, requestSignal)
  },
  'music-works.detail': async (ctx) => {
const { service, params, requestSignal } = ctx
return await service.getMusicWorkDetail(
      stringParam(params, 'work_id') || stringParam(params, 'workId'),
      requestSignal,
    )
  },
  'music-works.publish': async (ctx) => {
const { service, params, requestSignal } = ctx
return await service.publishMusicWork({
      work_id: stringParam(params, 'work_id') || stringParam(params, 'workId'),
      ...(typeof params.title === 'string' ? { title: params.title } : {}),
      ...(typeof params.description === 'string' ? { description: params.description } : {}),
      ...(typeof params.cover_url === 'string' ? { cover_url: params.cover_url } : {}),
      ...(typeof params.cover_style === 'string' ? { cover_style: params.cover_style } : {}),
      ...(Array.isArray(params.style_tags) ? { style_tags: params.style_tags.filter((v): v is string => typeof v === 'string') } : {}),
      ...(params.publisher_type === 'person' || params.publisher_type === 'team' ? { publisher_type: params.publisher_type } : {}),
      ...(typeof params.team_id === 'number' ? { team_id: params.team_id } : {}),
    }, requestSignal)
  },
  'music-works.unpublish': async (ctx) => {
const { service, params, requestSignal } = ctx
return await service.unpublishMusicWork(
      stringParam(params, 'work_id') || stringParam(params, 'workId'),
      requestSignal,
    )
  },
  'arko.models': async (ctx) => {
const { service } = ctx
return await service.arkoModelCatalog()
  },
  'arko.model.activate': async (ctx) => {
const { service, params } = ctx
return await service.arkoActivateModel(stringParam(params, 'routeKey'))
  },
  'arko.lifecycle.query': async (ctx) => {
const { service, params, requestSignal } = ctx
return await service.arkoLifecycle(stringListParam(params, 'messageRefs'), requestSignal)
  },
  'arko.lifecycle.change': async (ctx) => {
const { service, params, requestSignal } = ctx
return await service.arkoChangeLifecycle(params as unknown as import('../arko-lifecycle-contract.js').ArkmeArkoLifecycleCommand, requestSignal)
  },
  'arko.deleted': async (ctx) => {
const { service, params, requestSignal } = ctx
return await service.arkoRecentlyDeleted(stringParam(params, 'cursor') || undefined, requestSignal)
  },
  'arko.interactions': (ctx) => {
const { service, params, requestSignal } = ctx
return service.arkoInteractions(params as import('../arko-timeline-contract.js').ArkmeArkoInteractionQuery, requestSignal)
  },
  'arko.interaction.open': (ctx) => {
const { service, params, requestSignal } = ctx
return service.arkoInteractionOpen(stringParam(params, 'interactionRef'), requestSignal)
  },
  'arko.timeline.cache': async (ctx) => {
const { service, params } = ctx
return (await service.arkoTimelineCache(stringParam(params, 'accountScope'), params?.value as import('../arko-timeline-contract.js').ArkmeArkoTimelineCache | undefined)) ?? null
  },
  'arko.messages': async (ctx) => {
const { service, params, requestSignal } = ctx
return await service.arkoMessages(arkoHistoryQueryParams(params), requestSignal)
  },
  'arko.search': async (ctx) => {
const { service, params, requestSignal } = ctx
return await service.arkoSearch({ ...arkoHistoryQueryParams(params), keyword: stringParam(params, 'keyword') }, requestSignal)
  },
  'arko.context': async (ctx) => {
const { service, params, requestSignal } = ctx
return await service.arkoContext({
      messageRef: stringParam(params, 'messageRef'),
      before: numberParam(params, 'before', 20),
      after: numberParam(params, 'after', 20),
      ...(params.lane === 'main' || params.lane === 'session' ? { lane: params.lane } : {}),
    }, requestSignal)
  },
  'arko.export': async (ctx) => {
const { service, requestSignal } = ctx
return await service.arkoExport(requestSignal)
  },
  'arko.history': async (ctx) => {
const { service, params, requestSignal } = ctx
const limit = numberParam(params, 'limit', 50)
      const offset = numberParam(params, 'offset', 0)
      const sessionId = optionalPositiveIntegerParam(params, 'sessionId')
      return sessionId === undefined
        ? await service.arkoHistoryPage(limit, offset, requestSignal)
        : await service.arkoHistoryPage(limit, offset, requestSignal, sessionId)
  },
  'arko.ask': async (ctx) => {
const { service, params } = ctx
if (params.imageFileRefs !== undefined && (!Array.isArray(params.imageFileRefs)
        || params.imageFileRefs.some(ref => typeof ref !== 'string'))) {
        throw new ArkmePluginError('arko-image-invalid', '图片附件参数无效', false)
      }
      if (params.inputFileRef !== undefined && typeof params.inputFileRef !== 'string') {
        throw new ArkmePluginError('arko-file-invalid', '文件附件参数无效', false)
      }
      const imageFileRefs = stringListParam(params, 'imageFileRefs')
      const inputFileRef = stringParam(params, 'inputFileRef').trim()
      const expectedUserId = optionalPositiveIntegerParam(params, 'expectedUserId')
      const sessionId = optionalPositiveIntegerParam(params, 'sessionId')
      const clientTurnUid = stringParam(params, 'clientTurnUid')
      const replyToAssistantMsgId = optionalPositiveIntegerParam(params, 'replyToAssistantMsgId')
      const replyToRunUid = stringParam(params, 'replyToRunUid')
      const modelRouteKey = stringParam(params, 'modelRouteKey')
      const rawThinkingMode = stringParam(params, 'thinkingMode').trim().toLowerCase()
      const thinkingMode = rawThinkingMode === 'auto' || rawThinkingMode === 'fast' || rawThinkingMode === 'deep'
        ? rawThinkingMode
        : undefined
      const rawExecutionMode = stringParam(params, 'executionMode').trim().toLowerCase()
      const executionMode = rawExecutionMode === 'auto'
        || rawExecutionMode === 'cloud'
        || rawExecutionMode === 'local'
        || rawExecutionMode === 'cloud_workspace'
        ? rawExecutionMode
        : undefined
      const selfRuntimeRef = stringParam(params, 'selfRuntimeRef').trim()
      const rawLocalEngineState = stringParam(params, 'localEngineState').trim().toLowerCase()
      const normalizedLocalEngineState = rawLocalEngineState === 'not-installed' ? 'not_installed' : rawLocalEngineState
      const localEngineState = (
        normalizedLocalEngineState === 'ready'
        || normalizedLocalEngineState === 'idle'
        || normalizedLocalEngineState === 'starting'
        || normalizedLocalEngineState === 'not_installed'
        || normalizedLocalEngineState === 'downloading'
        || normalizedLocalEngineState === 'installing'
        || normalizedLocalEngineState === 'failed'
      ) ? normalizedLocalEngineState : undefined
      const executionModesSupported = params.executionModesSupported === true
      const companionScreenContext = params.companionScreenContext && typeof params.companionScreenContext === 'object' && !Array.isArray(params.companionScreenContext)
        ? params.companionScreenContext as Record<string, unknown>
        : undefined
      return await service.arkoAsk(stringParam(params, 'text'), {
        waitMillis: arkoWaitMillisParam(params),
        ...(imageFileRefs.length === 0 ? {} : { imageFileRefs }),
        ...(inputFileRef === '' ? {} : { inputFileRef }),
        ...(expectedUserId === undefined ? {} : { expectedUserId }),
        ...(sessionId === undefined ? {} : { sessionId }),
        ...(clientTurnUid === '' ? {} : { clientTurnUid }),
        ...(modelRouteKey === '' ? {} : { modelRouteKey }),
        ...(thinkingMode === undefined ? {} : { thinkingMode }),
        ...(executionMode === undefined ? {} : { executionMode }),
        ...(selfRuntimeRef === '' ? {} : { selfRuntimeRef }),
        ...(localEngineState === undefined ? {} : { localEngineState }),
        ...(executionModesSupported ? { executionModesSupported: true } : {}),
        ...(replyToRunUid === '' ? {} : { replyToRunUid }),
        ...(replyToAssistantMsgId === undefined ? {} : { replyToAssistantMsgId }),
        ...(companionScreenContext === undefined ? {} : { companionScreenContext }),
      })
  },
  'arko.companion.eligibility': async (ctx) => {
const { service, params, requestSignal } = ctx
const rawDomain = stringParam(params, 'domain')
      return await service.arkoCompanionEligibility(rawDomain === 'web' ? 'web' : 'desktop', requestSignal)
  },
  'arko.task.session': async (ctx) => {
const { service, params, requestSignal } = ctx
const action = stringParam(params, 'action').trim()
      const allowedActions = [
        'meta', 'startByCode', 'detail', 'message', 'consent', 'privacyIsolate',
        'defer', 'confirmPrepare', 'confirmSubmit', 'myList', 'mySubmission',
      ] as const
      if (!(allowedActions as readonly string[]).includes(action)) {
        throw new ArkmePluginError('invalid-task-action', '不支持的任务会话动作', false, 400)
      }
      const shareCode = stringParam(params, 'shareCode').trim()
      const instanceUid = stringParam(params, 'instanceUid').trim()
      const submissionUid = stringParam(params, 'submissionUid').trim()
      const objectiveId = stringParam(params, 'objectiveId').trim()
      const expectedVersion = optionalNumberParam(params, 'expectedVersion')
      const expectedUserId = optionalNumberParam(params, 'expectedUserId')
      const rawRespMode = stringParam(params, 'respondentMode').trim()
      const respondentMode = rawRespMode === 'host_isolated' ? 'host_isolated' : rawRespMode === 'host_user' ? 'host_user' : undefined
      const text = typeof params.text === 'string' ? params.text : undefined
      const confirmHash = stringParam(params, 'confirmHash').trim()
      const tab = stringParam(params, 'tab').trim()
      const beforeCreatedAt = optionalNumberParam(params, 'beforeCreatedAt')
      const beforeInstanceUid = stringParam(params, 'beforeInstanceUid').trim()
      const rawLimit = optionalNumberParam(params, 'limit')
      const limit = rawLimit !== undefined && Number.isFinite(rawLimit)
        ? Math.min(50, Math.max(1, Math.trunc(rawLimit)))
        : undefined
      const rawWaitMillis = optionalNumberParam(params, 'waitMillis')
      const waitMillis = rawWaitMillis !== undefined && Number.isSafeInteger(Math.trunc(rawWaitMillis))
        ? Math.min(55_000, Math.max(1_000, Math.trunc(rawWaitMillis)))
        : undefined
      return await service.arkoTaskSession({
        action: action as (typeof allowedActions)[number],
        ...(shareCode ? { shareCode } : {}),
        ...(instanceUid ? { instanceUid } : {}),
        ...(submissionUid ? { submissionUid } : {}),
        ...(objectiveId ? { objectiveId } : {}),
        ...(typeof params.committed === 'boolean' ? { committed: params.committed } : {}),
        ...(expectedVersion !== undefined ? { expectedVersion } : {}),
        ...(expectedUserId !== undefined ? { expectedUserId } : {}),
        ...(respondentMode ? { respondentMode } : {}),
        ...(params.forceRestart === true ? { forceRestart: true } : {}),
        ...(typeof params.includeMessages === 'boolean' ? { includeMessages: params.includeMessages } : {}),
        ...(typeof params.isolate === 'boolean' ? { isolate: params.isolate } : {}),
        ...(text !== undefined ? { text } : {}),
        ...(confirmHash ? { confirmHash } : {}),
        ...(typeof params.saveToMemory === 'boolean' ? { saveToMemory: params.saveToMemory } : {}),
        ...(tab ? { tab } : {}),
        ...(beforeCreatedAt !== undefined ? { beforeCreatedAt } : {}),
        ...(beforeInstanceUid ? { beforeInstanceUid } : {}),
        ...(limit !== undefined ? { limit } : {}),
        ...(waitMillis !== undefined ? { waitMillis } : {}),
      }, requestSignal)
  },
  'arko.run.status': async (ctx) => {
const { service, params } = ctx
return await service.arkoRunStatus(
      numberParam(params, 'sessionId', 0),
      stringParam(params, 'runUid'),
    )
  },
  'arko.cancel': async (ctx) => {
const { service, params } = ctx
return await service.arkoCancel(
      numberParam(params, 'sessionId', 0),
      numberParam(params, 'assistantMsgId', 0),
      stringParam(params, 'runUid'),
    )
  },
  'self-roles.list': async (ctx) => {
const { service, params } = ctx
return await service.listSelfRoles(numberParam(params, 'expectedUserId', 0))
  },
  'self-roles.create': async (ctx) => {
const { service, params } = ctx
return await service.createSelfRole(
      numberParam(params, 'expectedUserId', 0), stringParam(params, 'name'),
      params.avatarRef === undefined ? undefined : stringParam(params, 'avatarRef'),
    )
  },
  'self-roles.update': async (ctx) => {
const { service, params } = ctx
return await service.updateSelfRole(
      numberParam(params, 'expectedUserId', 0), stringParam(params, 'roleId'), params.name === undefined ? undefined : stringParam(params, 'name'),
      params.avatarRef === undefined ? undefined : stringParam(params, 'avatarRef'),
    )
  },
  'self-roles.delete': async (ctx) => {
const { service, params } = ctx
return await service.deleteSelfRole(
      numberParam(params, 'expectedUserId', 0), stringParam(params, 'roleId'),
    )
  },
  'self-roles.bind': async (ctx) => {
const { service, params } = ctx
return await service.bindSelfRole(
      numberParam(params, 'expectedUserId', 0), stringParam(params, 'sourceRef'),
      stringParam(params, 'recordUid'), stringParam(params, 'roleId'),
    )
  },
  'self-roles.unbind': async (ctx) => {
const { service, params } = ctx
return await service.unbindSelfRole(
      numberParam(params, 'expectedUserId', 0), stringParam(params, 'recordUid'), stringParam(params, 'roleId'),
    )
  },
  'self-roles.rebind': async (ctx) => {
const { service, params } = ctx
return await service.rebindSelfRole(
      numberParam(params, 'expectedUserId', 0), stringParam(params, 'recordUid'), stringParam(params, 'newRecordUid'),
    )
  },
  'records.cache': async (ctx) => {
const { service } = ctx
return await service.cachedSnapshot()
  },
  'records.refresh': async (ctx) => {
const { service } = ctx
return await service.refreshSnapshot()
  },
  'records.search': async (ctx) => {
const { service, params } = ctx
const beforeMillis = numberParam(params, 'beforeMillis', 0)
      return await service.searchRecords({
        query: stringParam(params, 'query'),
        limit: numberParam(params, 'limit', 10),
        ...(beforeMillis > 0 ? { beforeMillis } : {}),
        syncAll: booleanParam(params, 'syncAll'),
      })
  },
  'records.summary': async (ctx) => {
const { service } = ctx
return await service.summary()
  },
  'records.list': async (ctx) => {
const { service, params } = ctx
return await service.list(numberParam(params, 'limit', 30), cursorParam(params))
  },
  'records.tags.list': async (ctx) => {
const { service, params, requestSignal } = ctx
return await service.listRecordTags({
      limit: numberParam(params, 'limit', 100),
      ...(typeof params?.query === 'string' ? { query: params.query } : {}),
      ...(typeof params?.cursor === 'string' ? { cursor: params.cursor } : {}),
    }, requestSignal)
  },
  'records.tags.query': async (ctx) => {
const { service, params, requestSignal } = ctx
const cursorSendAt = numberParam(params, 'cursorSendAt', 0)
      const cursorRecordUid = stringParam(params, 'cursorRecordUid').trim()
      return await service.searchTagRecords({
        normalizedTag: stringParam(params, 'normalizedTag'),
        limit: numberParam(params, 'limit', 50),
        ...(cursorSendAt <= 0 ? {} : { cursorSendAt }),
        ...(cursorRecordUid === '' ? {} : { cursorRecordUid }),
        ...(requestSignal === undefined ? {} : { signal: requestSignal }),
      })
  },
  'records.create': async (ctx) => {
const { service, params } = ctx
const textFormat = optionalTextFormatParam(params)
      return textFormat === undefined
        ? await service.createText(stringParam(params, 'recordUid'), stringParam(params, 'textContent'))
        : await service.createText(stringParam(params, 'recordUid'), stringParam(params, 'textContent'), { textFormat })
  },
  'records.import-manifest.capabilities': (ctx) => {
const { service } = ctx
return service.recordManifestImportCapabilities() ?? null
  },
  'records.import-manifest.prepare': async (ctx) => {
const { service, params, requestSignal } = ctx
const importBatchId = stringParam(params, 'importBatchId')
      const manifestJsonl = typeof params.manifestJsonl === 'string' ? params.manifestJsonl : undefined
      const items = Array.isArray(params.items) ? params.items as RecordManifestImportItemInput[] : undefined
      const manifestLabel = typeof params.manifestLabel === 'string' ? params.manifestLabel : undefined
      const defaultTargetSourceRef = typeof params.defaultTargetSourceRef === 'string' ? params.defaultTargetSourceRef : undefined
      const expectedAccountScope = typeof params.expectedAccountScope === 'string' ? params.expectedAccountScope : undefined
      return await service.prepareRecordManifestImportText({
        importBatchId,
        ...(manifestJsonl === undefined ? {} : { manifestJsonl }),
        ...(items === undefined ? {} : { items }),
        ...(manifestLabel === undefined ? {} : { manifestLabel }),
        ...(defaultTargetSourceRef === undefined ? {} : { defaultTargetSourceRef }),
        ...(expectedAccountScope === undefined ? {} : { expectedAccountScope }),
      }, requestSignal)
  },
  'records.import-manifest.run': async (ctx) => {
const { service, params, requestSignal } = ctx
if (params.confirmed !== true) {
        throw new ArkmePluginError('confirmation-required', '批量导入需要显式确认（confirmed=true）', false, 400)
      }
      const planRef = stringParam(params, 'planRef')
      const expectedAccountScope = stringParam(params, 'expectedAccountScope')
      const state = await service.providerState()
      const currentScope = state.userId === undefined ? '' : `${state.environment}:${String(state.userId)}`
      if (state.authStatus !== 'authenticated' || state.userId === undefined || currentScope !== expectedAccountScope) {
        throw new ArkmePluginError('record-manifest-account-mismatch', '账号作用域与当前登录账号不一致，请重新预检', false, 409)
      }
      return await service.runPreparedRecordManifestImport({
        planRef,
        expectedUserId: state.userId,
        ...(requestSignal === undefined ? {} : { signal: requestSignal }),
      })
  },
  'records.import-manifest.status': async (ctx) => {
const { service, params, requestSignal } = ctx
return await service.recordManifestImportStatus(stringParam(params, 'importBatchId'), requestSignal)
  },
  'records.import-manifest.cancel': async (ctx) => {
const { service, params, requestSignal } = ctx
return await service.cancelRecordManifestImport(stringParam(params, 'importBatchId'), requestSignal)
  },
  'records.import-manifest.discard': async (ctx) => {
const { service, params } = ctx
const planRef = stringParam(params, 'planRef')
      const expectedAccountScope = stringParam(params, 'expectedAccountScope')
      const state = await service.providerState()
      const currentScope = state.userId === undefined ? '' : `${state.environment}:${String(state.userId)}`
      if (state.authStatus !== 'authenticated' || state.userId === undefined || currentScope !== expectedAccountScope) {
        throw new ArkmePluginError('record-manifest-account-mismatch', '账号作用域与当前登录账号不一致', false, 409)
      }
      return { discarded: await service.discardRecordManifestImportPlan(state.userId, planRef) }
  },
  'records.outbox': async (ctx) => {
const { service } = ctx
return await service.pendingWrites()
  },
  'records.retry': async (ctx) => {
const { service, params } = ctx
return await service.retryPending(stringParam(params, 'recordUid'))
  },
  'image.read': async (ctx) => {
const { service, params, requestSignal } = ctx
const thumbnail = params.thumbnail === true
      const image = params.cacheOnly === true
        ? await service.readImage(stringParam(params, 'imageRef'), { cacheOnly: true, ...(thumbnail ? { thumbnail: true } : {}), ...(requestSignal ? { signal: requestSignal } : {}) })
        : await service.readImage(stringParam(params, 'imageRef'), { ...(params.refresh === true ? { refresh: true } : {}), ...(thumbnail ? { thumbnail: true } : {}), ...(requestSignal ? { signal: requestSignal } : {}) })
      return {
        mediaType: image.mediaType,
        bytes: image.bytes,
        dataBase64: Buffer.from(image.data).toString('base64'),
      }
  },
  'image.cache.batch': async (ctx) => {
const { service, params, requestSignal } = ctx
if (!Array.isArray(params.imageRefs)) {
        throw new ArkmePluginError('image-batch-invalid', '批量读取本地头像参数无效', false, 400)
      }
      const imageRefs = params.imageRefs.map(item => typeof item === 'string' ? item : '')
      const thumbnail = params.thumbnail === true
      const rawMaxBytes = typeof params.maxBytes === 'number' && Number.isFinite(params.maxBytes) && params.maxBytes > 0
        ? Math.trunc(params.maxBytes)
        : undefined
      const images = await service.readCachedImages(imageRefs, {
        ...(thumbnail ? { thumbnail: true } : {}),
        ...(rawMaxBytes === undefined ? {} : { maxBytes: rawMaxBytes }),
        ...(requestSignal ? { signal: requestSignal } : {}),
      })
      return images.map(image => image === null ? null : {
        mediaType: image.mediaType,
        bytes: image.bytes,
        dataBase64: Buffer.from(image.data).toString('base64'),
      })
  },
  'arrangements.occurrences.events': handleArrangementsOccurrencesEventsGroup,
  'arrangements.occurrences.reviews.summary': handleArrangementsOccurrencesEventsGroup,
  'arrangements.occurrences.reviews.list': handleArrangementsOccurrencesEventsGroup,
  'arrangements.occurrences.reviews.decide': handleArrangementsOccurrencesEventsGroup,
  'arrangements.occurrences.history.preview': handleArrangementsOccurrencesEventsGroup,
  'arrangements.occurrences.history.apply': handleArrangementsOccurrencesEventsGroup,
  'arrangements.recognition.settings.get': handleArrangementsRecognitionSettingsGetGroup,
  'arrangements.recognition.settings.set': handleArrangementsRecognitionSettingsGetGroup,
  'arrangements.recognition.trace': handleArrangementsRecognitionSettingsGetGroup,
  'arrangements.recognition.preview': handleArrangementsRecognitionSettingsGetGroup,
  'arrangements.recognition.apply': handleArrangementsRecognitionSettingsGetGroup,
  'arrangements.board-cache': async (ctx) => {
const { service, params } = ctx
let pages
      if (Object.hasOwn(params, 'pages')) {
        try { pages = parseArrangementBoardCachePages(params.pages) }
        catch { throw new ArkmePluginError('invalid-params', '安排看板缓存格式无效', false, 400) }
      }
      return await service.arrangementBoardCache(stringParam(params, 'accountScope'), pages)
  },
  'arrangements.create': (ctx) => {
const { service, params, requestSignal } = ctx
if (!Array.isArray(params.texts) || params.texts.some(text => typeof text !== 'string')) throw new ArkmePluginError('arrangement-create-invalid', '安排输入无效', false, 400)
      if (params.dueAtMillis !== undefined || (params.dateContext !== undefined && (!params.dateContext || typeof params.dateContext !== 'object' || Array.isArray(params.dateContext)))) throw new ArkmePluginError('arrangement-create-invalid', '安排日期参数无效，请刷新后重试', false, 400)
      const context = params.dateContext === undefined ? undefined : params.dateContext as Record<string, unknown>
      return service.createArrangement({ requestId: stringParam(params, 'requestId'), texts: params.texts as string[],
        ...(context ? { dateContext: { defaultDate: stringParam(context, 'defaultDate'), timezone: stringParam(context, 'timezone') } } : {}) }, requestSignal)
  },
  'arrangements.recognition': (ctx) => {
const { service, params } = ctx
if (!Array.isArray(params.arrangementRefs) || params.arrangementRefs.some(ref => typeof ref !== 'string')) throw new ArkmePluginError('arrangement-read-invalid', '安排引用无效', false, 400)
      return service.arrangementRecognition(params.arrangementRefs as string[])
  },
  'arrangements.list': async (ctx) => {
const { service, params } = ctx
return await service.listArrangements({
      status: arrangementListStatusParam(params),
      ...(params.dueStartAtMillis === undefined ? {} : { dueStartAtMillis: numberParam(params, 'dueStartAtMillis', 0) }),
      ...(params.dueEndAtMillis === undefined ? {} : { dueEndAtMillis: numberParam(params, 'dueEndAtMillis', 0) }),
      ...(params.order === 'board' ? { order: 'board' as const, ...(stringParam(params, 'boardVersion') ? { boardVersion: stringParam(params, 'boardVersion') } : {}) } : {}),
      limit: Math.min(50, Math.max(1, Math.trunc(numberParam(params, 'limit', 20)))),
      offset: Math.max(0, Math.trunc(numberParam(params, 'offset', 0))),
    })
  },
  'arrangements.deleted.list': async (ctx) => {
const { service, params, requestSignal } = ctx
return await service.deletedArrangements({
      limit: Math.min(50, Math.max(1, Math.trunc(numberParam(params, 'limit', 20)))),
      offset: Math.max(0, Math.trunc(numberParam(params, 'offset', 0))), ...(requestSignal ? { signal: requestSignal } : {}),
    })
  },
  'arrangements.restore': handleArrangementsRestoreGroup,
  'arrangements.restore.result': handleArrangementsRestoreGroup,
  'arrangements.deleted.detail': async (ctx) => {
const { service, params, requestSignal } = ctx
return await service.deletedArrangementDetail(stringParam(params, 'arrangementRef'), requestSignal)
  },
  'arrangements.recording-day': async (ctx) => {
const { service, params, requestSignal } = ctx
return await service.recordingDayArrangements({
      dateStamp: numberParam(params, 'dateStamp', 0), tzOffsetMillis: numberParam(params, 'tzOffsetMillis', Number.NaN),
      limit: Math.min(50, Math.max(1, Math.trunc(numberParam(params, 'limit', 20)))),
      offset: Math.max(0, Math.trunc(numberParam(params, 'offset', 0))),
      ...(stringParam(params, 'snapshotVersion') ? { snapshotVersion: stringParam(params, 'snapshotVersion') } : {}),
    }, requestSignal)
  },
  'arrangements.reorder': async (ctx) => {
const { service, params } = ctx
const status = arrangementListStatusParam(params)
      if (status === 'all') throw new ArkmePluginError('arrangement-order-invalid', '安排排序状态无效', false, 400)
      return await service.reorderArrangement({
        arrangementRef: stringParam(params, 'arrangementRef'), status,
        ...(stringParam(params, 'beforeRef') ? { beforeRef: stringParam(params, 'beforeRef') } : {}),
        ...(stringParam(params, 'afterRef') ? { afterRef: stringParam(params, 'afterRef') } : {}),
        boardVersion: stringParam(params, 'boardVersion'), requestId: stringParam(params, 'requestId'),
      })
  },
  'arrangements.conversation.recognition.get': handleArrangementsConversationRecognitionGetGroup,
  'arrangements.conversation.recognition.set': handleArrangementsConversationRecognitionGetGroup,
  'arrangements.conversation.list': (ctx) => {
const { service, params, requestSignal } = ctx
return service.conversationArrangements(stringParam(params, 'sourceRef'), stringParam(params, 'cursor'), requestSignal, stringParam(params, 'teamConversationRef'))
  },
  'arrangements.conversation.detail': (ctx) => {
const { service, params, requestSignal } = ctx
return service.conversationArrangementDetail(stringParam(params, 'sourceRef'), stringParam(params, 'relatedRef'), requestSignal, stringParam(params, 'teamConversationRef'))
  },
  'arrangements.source.open': async (ctx) => {
const { service, params, requestSignal } = ctx
return await service.arrangementSourceOpen(stringParam(params, 'arrangementRef'), stringParam(params, 'evidenceId'), requestSignal)
  },
  'arrangements.source.read': async (ctx) => {
const { service, params, requestSignal } = ctx
return await service.arrangementSourceRead(stringParam(params, 'arrangementRef'), stringParam(params, 'evidenceId'), requestSignal)
  },
  'arrangements.detail': async (ctx) => {
const { service, params } = ctx
return await service.arrangementDetail(stringParam(params, 'arrangementRef'))
  },
  'arrangements.edit': (ctx) => {
const { service, params, requestSignal } = ctx
return service.editArrangement({
      arrangementRef: stringParam(params, 'arrangementRef'),
      expectedVersion: params.expectedVersion as number,
      ...(params.title !== undefined ? { title: params.title as string } : {}),
      ...(params.remindAtMillis !== undefined ? { remindAtMillis: params.remindAtMillis as number } : {}),
    }, requestSignal)
  },
  'arrangements.mutate': async (ctx) => {
const { service, params } = ctx
return await service.mutateArrangement(
      stringParam(params, 'arrangementRef'),
      arrangementMutationIntentParam(params),
    )
  },
  'arrangements.reminder-enabled': async (ctx) => {
const { service, params } = ctx
return await service.setArrangementReminderEnabled(
      stringParam(params, 'arrangementRef'),
      requiredArrangementReminderEnabledParam(params),
    )
  },
  'arrangements.reminders.summary': async (ctx) => {
const { service } = ctx
return await service.arrangementReminderSummary()
  },
  'arrangements.reminders.list': async (ctx) => {
const { service, params } = ctx
return await service.listArrangementReminders({
      unreadOnly: booleanParam(params, 'unreadOnly'),
      limit: Math.min(50, Math.max(1, Math.trunc(numberParam(params, 'limit', 20)))),
      offset: Math.max(0, Math.trunc(numberParam(params, 'offset', 0))),
    })
  },
  'arrangements.reminders.mark-read': async (ctx) => {
const { service, params } = ctx
const eventRefs = [...new Set(stringListParam(params, 'eventRefs')
        .map(value => value.trim())
        .filter(value => value !== ''))]
      if (eventRefs.length === 0 || eventRefs.length > 50) {
        throw new ArkmePluginError('arrangement-reminder-refs-invalid', '请选择 1 至 50 条安排提醒', false)
      }
      return await service.markArrangementRemindersRead(eventRefs)
  },
  'arrangements.reminders.mark-all-read': async (ctx) => {
const { service } = ctx
return await service.markAllArrangementRemindersRead()
  },
  'arrangements.reminders.clear': async (ctx) => {
const { service } = ctx
return await service.clearArrangementReminders()
  },
  'world.sound-excerpts': async (ctx) => {
const { service, params, requestSignal } = ctx
return await service.worldSoundExcerpts(params as unknown as import('../world-sound-contract.js').WorldSoundRequest,requestSignal)
  },
  'world.suggestions': async (ctx) => {
const { service, params, requestSignal } = ctx
return await service.worldSuggestions(params as unknown as import('../world-suggestions-contract.js').WorldSuggestionsRequest, requestSignal)
  },
  'world.subscriptions': async (ctx) => {
const { service, params, requestSignal } = ctx
return await service.worldSubscriptions(params as unknown as import('../world-subscription-contract.js').WorldSubscriptionRequest, requestSignal)
  },
  'world.publications': async (ctx) => {
const { service, params, requestSignal } = ctx
return await service.worldPublications(params as unknown as import('../world-publication-contract.js').WorldPublicationRequest, requestSignal)
  },
  'world.record.read': async (ctx) => {
const { service, params, requestSignal } = ctx
return await service.readWorldRecord(stringParam(params, 'recordRef'), requestSignal)
  },
  'world.record.previews': async (ctx) => {
const { service, params, requestSignal } = ctx
return await service.readWorldRecordPreviews(worldRecordPreviewRefsParam(params), requestSignal)
  },
  'world.share': async (ctx) => {
const { service, params, requestSignal } = ctx
return await service.shareWorldRecord(stringParam(params, 'recordRef'), numberParam(params, 'expectedUserId', 0), requestSignal)
  },
  'world.external-index-setting.get': async (ctx) => {
const { service, params, requestSignal } = ctx
const expectedUserId = numberParam(params, 'expectedUserId', 0)
      return await service.worldExternalIndexSetting(expectedUserId > 0 ? expectedUserId : undefined, requestSignal)
  },
  'world.external-index-setting.set': async (ctx) => {
const { service, params, requestSignal } = ctx
if (typeof params.allowExternalIndex !== 'boolean') {
        throw new ArkmePluginError('world-external-index-setting-invalid', '外部检索设置参数无效', false, 400)
      }
      const expectedUserId = numberParam(params, 'expectedUserId', 0)
      return await service.setWorldExternalIndexSetting(
        params.allowExternalIndex,
        expectedUserId > 0 ? expectedUserId : undefined,
        requestSignal,
      )
  },
  'world.record.external-index-policy.set': async (ctx) => {
const { service, params, requestSignal } = ctx
const policy = stringParam(params, 'policy').trim()
      if (policy !== 'inherit' && policy !== 'allow' && policy !== 'deny') {
        throw new ArkmePluginError('world-external-index-policy-invalid', '外部检索策略无效，请重试', false, 400)
      }
      const expectedUserId = numberParam(params, 'expectedUserId', 0)
      return await service.setWorldRecordExternalIndexPolicy(
        stringParam(params, 'recordRef'),
        policy,
        expectedUserId > 0 ? expectedUserId : undefined,
        requestSignal,
      )
  },
  'world.forward': async (ctx) => {
const { service, params, requestSignal } = ctx
return await service.forwardWorldRecord(stringParam(params, 'recordRef'), numberParam(params, 'expectedUserId', 0), {
      targetSourceRef: stringParam(params, 'targetSourceRef'), recordUid: stringParam(params, 'recordUid'), commentText: stringParam(params, 'commentText'),
      ...(requestSignal === undefined ? {} : { signal: requestSignal }),
    })
  },
  'world.feed': async (ctx) => {
const { service, params, requestSignal } = ctx
return await service.listWorldFeed({
      limit: Math.min(20, Math.max(1, Math.trunc(numberParam(params, 'limit', 20)))),
      ...(typeof params.cursor === 'string' ? { cursor: params.cursor } : {}),
      ...(requestSignal ? { signal: requestSignal } : {}),
    })
  },
  'world.mine': async (ctx) => {
const { service, params } = ctx
return await service.listMyWorldFeed({
      limit: Math.min(20, Math.max(1, Math.trunc(numberParam(params, 'limit', 20)))),
      offset: Math.max(0, Math.trunc(numberParam(params, 'offset', 0))),
    })
  },
  'world.user': async (ctx) => {
const { service, params } = ctx
const userId = Math.trunc(numberParam(params, 'userId', 0))
      if (!Number.isSafeInteger(userId) || userId <= 0) {
        throw new ArkmePluginError('world-user-id-invalid', '世界用户 ID 无效，请刷新后重试', false, 400)
      }
      return await service.listUserWorldFeed(userId, {
        limit: Math.min(20, Math.max(1, Math.trunc(numberParam(params, 'limit', 20)))),
        offset: Math.max(0, Math.trunc(numberParam(params, 'offset', 0))),
      })
  },
  'world.author-labels': async (ctx) => {
const { service, params, requestSignal } = ctx
return await service.worldAuthorLabels(
      [...new Set(stringListParam(params, 'authorRefs').map(value => value.trim()).filter(value => value !== ''))].slice(0, 20),
      requestSignal,
    )
  },
  'world.voiceprint.availability': async (ctx) => {
const { service, params } = ctx
return await service.worldVoiceprintPlaybackAvailability(
      [...new Set(stringListParam(params, 'recordRefs').map(value => value.trim()).filter(value => value !== ''))].slice(0, 20),
    )
  },
  'world.voiceprint.playback.generate': async (ctx) => {
const { service, params, requestSignal } = ctx
return await service.generateWorldVoiceprintPlayback({
      recordRef: stringParam(params, 'recordRef').trim(),
      chunkIndex: Math.min(333, Math.max(0, Math.trunc(numberParam(params, 'chunkIndex', 0)))),
      ...(requestSignal === undefined ? {} : { signal: requestSignal }),
    })
  },
  'world.voiceprint.social-context': async (ctx) => {
const { service, params } = ctx
return await service.worldVoiceprintSocialContext(
      stringParam(params, 'recordRef').trim(),
      { forceRefresh: params?.forceRefresh === true },
    )
  },
  'world.voiceprint.invite': async (ctx) => {
const { service, params } = ctx
return await service.inviteWorldVoiceprint(
      stringParam(params, 'recordRef').trim(),
    )
  },
  'world.replies': async (ctx) => {
const { service, params, requestSignal } = ctx
return await service.listWorldReplies(stringParam(params, 'recordRef'), {
      limit: Math.min(50, Math.max(1, Math.trunc(numberParam(params, 'limit', 20)))),
      ...(typeof params.cursor === 'string' ? { cursor: params.cursor } : {}),
      ...(requestSignal ? { signal: requestSignal } : {}),
    })
  },
  'world.interactions.list': async (ctx) => {
const { service, params, requestSignal } = ctx
return await service.listWorldInteractions(
      stringParam(params, 'recordRef'),
      {
        limit: Math.min(50, Math.max(1, Math.trunc(numberParam(params, 'limit', 50)))),
        offset: Math.max(0, Math.trunc(numberParam(params, 'offset', 0))),
        ...(requestSignal === undefined ? {} : { signal: requestSignal }),
      },
    )
  },
  'world.notification-sources': async (ctx) => {
const { service, params, requestSignal } = ctx
return await service.worldNotificationSources(Math.max(0, Math.trunc(numberParam(params, 'offset', 0))), requestSignal)
  },
  'world.comment-notifications': async (ctx) => {
const { service, params, requestSignal } = ctx
return await service.worldCommentNotifications({ limit: Math.min(50, Math.max(1, Math.trunc(numberParam(params, 'limit', 20)))), ...(typeof params.cursor === 'string' ? { cursor: params.cursor } : {}), ...(requestSignal ? { signal: requestSignal } : {}) })
  },
  'world.notification-target': async (ctx) => {
const { service, params, requestSignal } = ctx
return await service.worldNotificationTarget(stringParam(params, 'interactionRef'), requestSignal)
  },
  'world.interactions.summary': async (ctx) => {
const { service, requestSignal } = ctx
return await service.worldInteractionSummary(requestSignal)
  },
  'world.interactions.mark-viewed': async (ctx) => {
const { service, params, requestSignal } = ctx
const sequence = Math.max(0, Math.trunc(numberParam(params, 'seenThroughSequence', 0)))
      if (sequence <= 0) throw new ArkmePluginError('world-interaction-sequence-invalid', '世界互动已读位置无效', false, 400)
      return await service.markWorldInteractionsViewed(sequence, requestSignal)
  },
  'world.interactions.create-text': async (ctx) => {
const { service, params } = ctx
return await service.createWorldTextInteraction({
      targetRef: stringParam(params, 'targetRef'),
      textContent: stringParam(params, 'textContent'),
      clientMutationId: stringParam(params, 'clientMutationId'),
    })
  },
  'world.image.read': async (ctx) => {
const { service, params, requestSignal } = ctx
const thumbnail = params.thumbnail === true
const image = (thumbnail || requestSignal)
      ? await service.readWorldImage(stringParam(params, 'imageRef'), {
          ...(thumbnail ? { thumbnail: true } : {}),
          ...(requestSignal ? { signal: requestSignal } : {}),
        })
      : await service.readWorldImage(stringParam(params, 'imageRef'))
      return {
        mediaType: image.mediaType,
        bytes: image.bytes,
        dataBase64: Buffer.from(image.data).toString('base64'),
      }
  },
  'world.arko-source-draft': async (ctx) => {
const { service, params, requestSignal } = ctx
return await service.worldArkoPublishSource(numberParam(params, 'sessionId', 0), numberParam(params, 'messageId', 0), requestSignal)
  },
  'world.message-source-draft': async (ctx) => {
const { service, params, requestSignal } = ctx
return await service.worldMessagePublishSource(stringParam(params, 'conversationRef'), stringParam(params, 'actionRef'), requestSignal)
  },
  'world.source-draft': async (ctx) => {
const { service, params, requestSignal } = ctx
return params.kind === 'suggestion'
      ? await service.worldSuggestionDraft(params as unknown as import('../world-publish-source.js').WorldPublishOrigin, requestSignal)
      : await service.worldPublishSource(stringParam(params, 'sourceRef'), stringParam(params, 'itemUid'), requestSignal)
  },
  'world.publish-text': async (ctx) => {
const { service, params } = ctx
if (params.publisher !== undefined || params.teamRef !== undefined) throw new ArkmePluginError('world-publisher-unsupported', '团队发布接口开发中，不能改为个人发布', false, 409)
      return await service.publishWorldText({
      clientMutationId: stringParam(params, 'clientMutationId'),
      textContent: stringParam(params, 'textContent'),
      })
  },
  'world.publish-file-assets': async (ctx) => {
const { service, params } = ctx
if (params.publisher !== undefined || params.teamRef !== undefined) throw new ArkmePluginError('world-publisher-unsupported', '团队发布接口开发中，不能改为个人发布', false, 409)
      return await service.publishWorldFileAssets({
      clientMutationId: stringParam(params, 'clientMutationId'),
      textContent: stringParam(params, 'textContent'),
      fileAssets: worldPublishFileAssetsParam(params),
      })
  },
  'topic.create': async (ctx) => {
const { service, params, requestSignal } = ctx
return await service.createTopic(
      stringParam(params, 'title'),
      stringParam(params, 'parentSourceRef') || undefined,
      {
        ...(params.contextSourceRef === undefined ? {} : { contextSourceRef: stringParam(params, 'contextSourceRef') }),
        ...(requestSignal === undefined ? {} : { signal: requestSignal }),
      },
    )
  },
  'topic.rename': async (ctx) => {
const { service, params } = ctx
return await service.renameTopic(
      stringParam(params, 'sourceRef'),
      stringParam(params, 'title'),
    )
  },
  'archives.list': (ctx) => {
const { service, params, requestSignal } = ctx
return service.listArchives(stringParam(params, 'cursor') || undefined, requestSignal)
  },
  'archives.state': (ctx) => {
const { service, params, requestSignal } = ctx
return service.getArchiveStates(stringListParam(params, 'sourceRefs'), requestSignal)
  },
  'archives.set': (ctx) => {
const { service, params, requestSignal } = ctx
if (typeof params.selfArchived !== 'boolean' || !Number.isSafeInteger(params.expectedRevision) || Number(params.expectedRevision) < 0) {
        throw new ArkmePluginError('archive-input-invalid', '归档参数不完整，请刷新重试', false, 400)
      }
      return service.setArchiveState({ sourceRef: stringParam(params, 'sourceRef'), selfArchived: params.selfArchived, expectedRevision: Number(params.expectedRevision) }, requestSignal)
  },
  'archives.records.archive': (ctx) => {
const { service, params, requestSignal } = ctx
const sourceRef = stringParam(params, 'sourceRef')
      const messageActionRef = stringParam(params, 'messageActionRef')
      if (!sourceRef || !messageActionRef || messageActionRef.length > MAX_MESSAGE_ACTION_REF_CHARS) {
        throw new ArkmePluginError('archive-input-invalid', '归档参数不完整，请刷新重试', false, 400)
      }
      return service.archiveRecord(sourceRef, messageActionRef, requestSignal)
  },
  'archives.records.unarchive': (ctx) => {
const { service, params, requestSignal } = ctx
const sourceRef = stringParam(params, 'sourceRef')
      const messageActionRef = stringParam(params, 'messageActionRef')
      if (!sourceRef || !messageActionRef || messageActionRef.length > MAX_MESSAGE_ACTION_REF_CHARS
        || !Number.isSafeInteger(params.expectedRevision) || Number(params.expectedRevision) < 0) {
        throw new ArkmePluginError('archive-input-invalid', '取消归档参数不完整，请刷新重试', false, 400)
      }
      return service.unarchiveRecord(sourceRef, messageActionRef, Number(params.expectedRevision), requestSignal)
  },
  'archives.records.topics': (ctx) => {
const { service, requestSignal } = ctx
return service.listArchivedRecordTopics(requestSignal)
  },
  'archives.records.page': (ctx) => {
const { service, params, requestSignal } = ctx
const sourceRef = stringParam(params, 'sourceRef')
      if (!sourceRef) {
        throw new ArkmePluginError('archive-input-invalid', '缺少主题引用，请刷新重试', false, 400)
      }
      const cursor = timelineCursorParam(params)
      const limit = numberParam(params, 'limit', 50)
      return service.listArchivedTopicRecords(sourceRef, {
        limit,
        ...(cursor === undefined ? {} : { cursor }),
        ...(requestSignal === undefined ? {} : { signal: requestSignal }),
      })
  },
  'archives.records.uids': (ctx) => {
const { service, requestSignal } = ctx
return service.listArchivedRecordUids(requestSignal)
  },
  'topic.hidden-source': async (ctx) => {
const { service, params, requestSignal } = ctx
return await service.hiddenTopicSource(stringParam(params, 'sourceRef'), requestSignal)
  },
  'topic.home-visibility': async (ctx) => {
const { service, params, requestSignal } = ctx
if (params.showInHome !== undefined && typeof params.showInHome !== 'boolean') {
        throw new ArkmePluginError('topic-policy-invalid', '首页展示开关必须为布尔值', false)
      }
      return await service.topicHomeVisibility(stringParam(params, 'sourceRef'), params.showInHome as boolean | undefined, requestSignal)
  },
  'topic.dissolve': async (ctx) => {
const { service, params } = ctx
return await service.dissolveTopic(
      stringParam(params, 'sourceRef'),
      stringParam(params, 'parentSourceRef') || undefined,
      stringListParam(params, 'childSourceRefs'),
      stringParam(params, 'requestId') || undefined,
      numberParam(params, 'expectedRecordCount', 0),
    )
  },
  'topic.dissolve.status': async (ctx) => {
const { service, params } = ctx
return await service.topicDissolveStatus(stringParam(params, 'requestId')) ?? null
  },
  'topic.dissolve.active': async (ctx) => {
const { service } = ctx
return await service.activeTopicDissolve() ?? null
  },
  'topic.hierarchy.move': async (ctx) => {
const { service, params } = ctx
return await service.moveTopicHierarchy(
      stringParam(params, 'sourceRef'),
      stringParam(params, 'currentParentSourceRef') || undefined,
      stringParam(params, 'nextParentSourceRef') || undefined,
      stringParam(params, 'insertBeforeSourceRef') || undefined,
    )
  },
  'topic.candidates': async (ctx) => {
const { service, params, requestSignal } = ctx
return await service.listTopicCandidates(
      stringParam(params, 'keyword'), stringParam(params, 'cursor') || undefined, requestSignal,
    )
  },
  'transcript.views.saved': (ctx) => {
const { service, params, requestSignal } = ctx
return service.savedTranscriptViews(stringParam(params,'accountKey'),stringParam(params,'ref'),typeof params.after==='string'?params.after:undefined,requestSignal)
  },
  'transcript.views.receipt': (ctx) => {
const { service, params, requestSignal } = ctx
return service.transcriptViewReceipt(stringParam(params,'accountKey'),stringParam(params,'operationId'),requestSignal)
  },
  'transcript.views.capabilities': (ctx) => {
const { service, requestSignal } = ctx
return service.transcriptViewCapabilities(requestSignal)
  },
  'transcript.views.read': (ctx) => {
const { service, params, requestSignal } = ctx
return service.readTranscriptViews(stringParam(params,'accountKey'),stringParam(params,'scope'),params.items as import('../transcript-view-contract.js').TranscriptViewReadItem[],requestSignal)
  },
  'transcript.views.change': (ctx) => {
const { service, params, requestSignal } = ctx
return service.changeTranscriptView(stringParam(params,'accountKey'),stringParam(params,'ref'),params.command as import('../transcript-view-contract.js').TranscriptViewCommand,requestSignal)
  },
  'transcript.views.import': (ctx) => {
const { service, params, requestSignal } = ctx
return service.importLocalTranscriptView(stringParam(params,'accountKey'),stringParam(params,'scope'),params.item as import('../transcript-view-contract.js').TranscriptViewReadItem,stringParam(params,'operationId'),requestSignal)
  },
  'world.reactions.versions': async (ctx) => {
const { service, params, requestSignal } = ctx
return await service.worldReactionVersions(params as unknown as import('../world-reaction-contract.js').WorldReactionVersionsRequest, requestSignal)
  },
  'world.reactions.archive': async (ctx) => {
const { service, params, requestSignal } = ctx
return await service.worldReactionArchive(params as unknown as import('../world-reaction-contract.js').WorldReactionArchiveRequest, requestSignal)
  },
  'world.reactions': async (ctx) => {
const { service, params, requestSignal } = ctx
return await service.worldReactions(params as unknown as import('../reaction-contract.js').ReactionRequest, requestSignal)
  },
  'world.reactions.local': async (ctx) => {
const { service, params, requestSignal } = ctx
return await service.localWorldReactions(params as unknown as import('../reaction-contract.js').ReactionRequest, requestSignal)
  },
  'world.reactions.from-note': async (ctx) => {
const { service, params, requestSignal } = ctx
return await service.prepareNoteWorldReactions(stringParam(params, 'accountKey'), stringParam(params, 'sourceRef'), stringParam(params, 'messageActionRef'), requestSignal)
  },
  'world.reactions.prepare': async (ctx) => {
const { service, params, requestSignal } = ctx
return await service.prepareWorldReactions(stringParam(params, 'accountKey'), stringListParam(params, 'recordRefs'), requestSignal)
  },
}
