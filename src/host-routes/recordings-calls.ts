import { type HostRouteContext, type HostRouteTable, directoryLimitParam, numberParam, outgoingDiagTextParam, outgoingFailureCodeParam, outgoingMediaTypeParam, recordingImportOwnershipParam, recordingProjectionKindParam, recordingSpeakerScopeParam, recordingSummaryModelRouteParam, recordingWindowParam, requiredCallParam, stringListParam, stringParam, unmarkedSpeakerMarkInputParam } from './types.js'
import { localRecordingDevice } from '../recording-device.js'
import { normalizeRecordingSourceTag } from '../recording-origin.js'
import { MAX_RECORDING_ORIGIN_FILTER_KEYS } from '../recording-origin-shared.js'
import { recordingDeliveryQuery } from '../recording-delivery.js'
import { recordingStrategy } from '../recording-strategy-contract.js'
import type { ArkmeRecordingWindow } from '../types.js'
import { ArkmePluginError } from '../arkme-service.js'

export const recordingsCallsHostRoutes: HostRouteTable = {
  'voiceprint.status': async (ctx) => {
const { service } = ctx
return await service.myVoiceprint()
  },
  'voiceprint.grants': async (ctx) => {
const { service, params } = ctx
return await service.outboundVoiceprintGrants({
      cursor: stringParam(params, 'cursor').trim(),
      limit: Math.min(100, Math.max(1, Math.trunc(numberParam(params, 'limit', 20)))),
    })
  },
  'voiceprint.people': async (ctx) => {
const { service, params } = ctx
return await service.recognizedVoiceprintPeople({
      cursor: stringParam(params, 'cursor').trim(),
      limit: Math.min(50, Math.max(1, Math.trunc(numberParam(params, 'limit', 20)))),
    })
  },
  'voiceprint.person': async (ctx) => {
const { service, params } = ctx
return await service.recognizedVoiceprintPerson(
      stringParam(params, 'personRef').trim(),
    )
  },
  'voiceprint.person.voiceprints': async (ctx) => {
const { service, params } = ctx
return await service.recognizedPersonVoiceprints(
      stringParam(params, 'personRef').trim(),
    )
  },
  'voiceprint.person.invite': async (ctx) => {
const { service, params } = ctx
return await service.createRecognizedPersonVoiceprintInvitation(
      stringParam(params, 'personRef').trim(), stringParam(params, 'targetContactRef').trim() || undefined,
    )
  },
  'voiceprint.invite': async (ctx) => {
const { service } = ctx
return await service.createVoiceprintInvitation()
  },
  'voiceprint.revoke': async (ctx) => {
const { service, params } = ctx
return await service.revokeVoiceprintPlaybackGrant(
      stringParam(params, 'grantRef').trim(),
    )
  },
  'voiceprint.restore': async (ctx) => {
const { service } = ctx
return await service.restoreVoiceprintPlayback()
  },
  'unmarked-speakers.options': async (ctx) => {
const { service, params } = ctx
return await service.unmarkedSpeakerOptions(
      stringParam(params, 'candidateRef').trim(),
    )
  },
  'unmarked-speakers.retry-inference': async (ctx) => {
const { service, params } = ctx
return await service.retryUnmarkedSpeakerInference(
      stringParam(params, 'candidateRef').trim(),
    )
  },
  'unmarked-speakers.segments': async (ctx) => {
const { service, params } = ctx
const cursor = stringParam(params, 'cursor').trim()
      return await service.unmarkedSpeakerSegments(
        stringParam(params, 'candidateRef').trim(),
        { limit: directoryLimitParam(params), ...(cursor === '' ? {} : { cursor }) },
      )
  },
  'unmarked-speakers.mark': async (ctx) => {
const { service, params } = ctx
return await service.markUnmarkedSpeaker(
      unmarkedSpeakerMarkInputParam(params),
    )
  },
  'recordings.history': async (ctx) => {
const { service, params, requestSignal } = ctx
return await service.recordingHistory({ cursor: stringParam(params, 'cursor') }, requestSignal)
  },
  'recordings.presence': async (ctx) => {
const { service, requestSignal } = ctx
return await service.recordingPresence(requestSignal)
  },
  'recordings.presence.capture': async (ctx) => {
const { service, params } = ctx
return await service.reportRecordingPresence(
      stringParam(params, 'accountKey'), { operation: stringParam(params, 'operation') as 'start' | 'update' | 'stop',
        recordingId: stringParam(params, 'recordingId'), startedAt: numberParam(params, 'startedAt', 0),
        elapsedMillis: numberParam(params, 'elapsedMillis', 0), reason: stringParam(params, 'reason') },
    )
  },
  'recordings.totals.index': async (ctx) => {
const { service, params, requestSignal } = ctx
return await service.recordingTotalsIndex(stringParam(params, 'account'), numberParam(params, 'toMillis', Number.NaN), numberParam(params, 'offset', Number.NaN), requestSignal)
  },
  'recordings.totals.bucket': async (ctx) => {
const { service, params, requestSignal } = ctx
return await service.recordingTotalsBucket(stringParam(params, 'account'), numberParam(params, 'dateStamp', Number.NaN), requestSignal)
  },
  'recordings.totals.day': async (ctx) => {
const { service, params, requestSignal } = ctx
return await service.recordingTotalsDay(stringParam(params, 'account'), numberParam(params, 'dateStamp', Number.NaN), requestSignal,
      ...(params.window === undefined ? [] as const : [recordingWindowParam(params.window)] as const))
  },
  'recordings.calendar': async (ctx) => {
const { service, params, requestSignal } = ctx
return await service.recordingCalendar(
      numberParam(params, 'fromStamp', Number.NaN),
      numberParam(params, 'toStamp', Number.NaN),
      requestSignal,
      ...(params.timeZone === undefined ? [] as const : [stringParam(params, 'timeZone')] as const),
    )
  },
  'recordings.day.review': async (ctx) => {
const { service, params, requestSignal } = ctx
return await service.recordingDayReview(numberParam(params, 'dateStamp', Number.NaN), stringParam(params, 'viewRef'), stringParam(params, 'cursor'), requestSignal)
  },
  'recordings.watch': async (ctx) => {
const { service, params, requestSignal } = ctx
if (params.cursor !== undefined && typeof params.cursor !== 'string') {
        throw new ArkmePluginError('recording-watch-input-invalid', '录音监听分页参数无效', false, 400)
      }
      if (params.pendingSessionRefs !== undefined) {
        if (!Array.isArray(params.pendingSessionRefs) || params.pendingSessionRefs.length > 20
          || params.pendingSessionRefs.some(item => typeof item !== 'string' || item.trim() === '')) {
          throw new ArkmePluginError('recording-watch-input-invalid', '录音监听会话参数无效', false, 400)
        }
      }
      return await service.recordingWatch({
        dateStamp: numberParam(params, 'dateStamp', Number.NaN),
        ...(params.window === undefined ? {} : { window: recordingWindowParam(params.window) }),
        ...(typeof params.cursor === 'string' && params.cursor ? { cursor: params.cursor } : {}),
        ...(Array.isArray(params.pendingSessionRefs) && params.pendingSessionRefs.length > 0
          ? { pendingSessionRefs: params.pendingSessionRefs as string[] }
          : {}),
      }, requestSignal)
  },
  'recordings.day.overview': async (ctx) => {
const { service, params, requestSignal } = ctx
const source = params.source === undefined ? undefined : params.source
      if (source !== undefined && source !== 'system' && source !== 'doubao') {
        throw new ArkmePluginError('recording-source-invalid', '转写来源无效', false, 400)
      }
      const hasOptions = params.window !== undefined || source !== undefined || params.retainedSnapshot === true
      return hasOptions
        ? await service.recordingDayOverview(
          numberParam(params, 'dateStamp', Number.NaN),
          stringParam(params, 'viewRef'),
          stringParam(params, 'cursor'),
          requestSignal,
          {
            ...(params.window === undefined ? {} : { window: recordingWindowParam(params.window) }),
            ...(source === undefined ? {} : { source }),
            ...(params.retainedSnapshot === true ? { retainedSnapshot: true } : {}),
          },
        )
        : await service.recordingDayOverview(
          numberParam(params, 'dateStamp', Number.NaN),
          stringParam(params, 'viewRef'),
          stringParam(params, 'cursor'),
          requestSignal,
        )
  },
  'recordings.transcript.seek': async (ctx) => {
const { service, params, requestSignal } = ctx
const source = params.source ?? 'system'
      if (source !== 'system' && source !== 'doubao') {
        throw new ArkmePluginError('recording-source-invalid', '转写来源无效', false, 400)
      }
      const direction = params.direction === undefined ? 'around' : params.direction
      if (direction !== 'around' && direction !== 'before' && direction !== 'after') {
        throw new ArkmePluginError('recording-seek-input-invalid', '转写定位方向无效', false, 400)
      }
      if (params.cursor !== undefined && typeof params.cursor !== 'string') {
        throw new ArkmePluginError('recording-seek-input-invalid', '转写定位分页参数无效', false, 400)
      }
      return await service.recordingTranscriptSeek({
        dateStamp: numberParam(params, 'dateStamp', Number.NaN),
        source,
        direction,
        ...(params.targetAtMillis === undefined ? {} : { targetAtMillis: numberParam(params, 'targetAtMillis', Number.NaN) }),
        ...(typeof params.cursor === 'string' && params.cursor ? { cursor: params.cursor } : {}),
        ...(params.beforeCount === undefined ? {} : { beforeCount: numberParam(params, 'beforeCount', 20) }),
        ...(params.limit === undefined ? {} : { limit: numberParam(params, 'limit', 80) }),
        ...(params.window === undefined ? {} : { window: recordingWindowParam(params.window) }),
        ...(params.bypassCache === true ? { bypassCache: true } : {}),
      }, requestSignal)
  },
  'recordings.cache.read': async (ctx) => {
const { service, params, requestSignal } = ctx
return await service.readCachedRecordingDay(
      numberParam(params, 'dateStamp', Number.NaN),
      params.window === undefined ? undefined : recordingWindowParam(params.window),
      params.limit === undefined ? 120 : numberParam(params, 'limit', 120),
      requestSignal,
    )
  },
  'recordings.cache.calendar': async (ctx) => {
const { service, params, requestSignal } = ctx
return await service.readCachedRecordingCalendar(
      numberParam(params, 'fromStamp', Number.NaN),
      numberParam(params, 'toStamp', Number.NaN),
      requestSignal,
      ...(params.timeZone === undefined ? [] as const : [stringParam(params, 'timeZone')] as const),
    )
  },
  'recordings.cache.surface-state': async (ctx) => {
const { service, params, requestSignal } = ctx
return await service.accessRecordingSurfaceState(
      params.state === undefined ? undefined : params.state as import('../types.js').ArkmeRecordingSurfaceState,
      requestSignal,
      ...(params.expectedAccountKey === undefined ? [] as const : [stringParam(params, 'expectedAccountKey')] as const),
    )
  },
  'recordings.transcript.locate': async (ctx) => {
const { service, params, requestSignal } = ctx
if (params.version !== undefined && (typeof params.version !== 'string' || !params.version.trim())) {
        throw new ArkmePluginError('recording-location-input-invalid', '原句定位参数无效', false, 400)
      }
      return await service.locateRecordingTranscript(
        numberParam(params, 'dateStamp', Number.NaN), numberParam(params, 'startAtMillis', Number.NaN),
        stringParam(params, 'identityHash'), stringParam(params, 'version'), requestSignal,
        ...(params.window === undefined ? [] as const : [recordingWindowParam(params.window)] as const),
      )
  },
  'recordings.transcript.context': async (ctx) => {
const { service, params, requestSignal } = ctx
return await service.recordingTranscriptContext(
      numberParam(params, 'dateStamp', Number.NaN), numberParam(params, 'startAtMillis', Number.NaN),
      numberParam(params, 'endAtMillis', Number.NaN), requestSignal,
      ...(params.window === undefined ? [] as const : [recordingWindowParam(params.window)] as const),
    )
  },
  'recordings.transcript.search': async (ctx) => {
const { service, params, requestSignal } = ctx
return await service.searchRecordingDayTranscript(
      numberParam(params, 'dateStamp', Number.NaN), stringParam(params, 'query'), requestSignal,
    )
  },
  'recordings.transcript.versions': async (ctx) => {
const { service, params, requestSignal } = ctx
const source = params.source ?? 'system'
      if (source !== 'system' && source !== 'doubao' || params.cursor !== undefined && typeof params.cursor !== 'string') {
        throw new ArkmePluginError('recording-page-input-invalid', '录音版本参数无效', false, 400)
      }
      return await service.recordingTranscriptVersions(numberParam(params, 'dateStamp', Number.NaN), {
        source, cursor: stringParam(params, 'cursor'), signal: requestSignal,
        ...(params.window === undefined ? {} : { window: recordingWindowParam(params.window) }),
      })
  },
  'recordings.transcript.page': async (ctx) => {
const { service, params, requestSignal } = ctx
const source = params.source ?? 'system'
      if (source !== 'system' && source !== 'doubao' || params.cursor !== undefined && typeof params.cursor !== 'string'
        || params.versionRef !== undefined && typeof params.versionRef !== 'string') {
        throw new ArkmePluginError('recording-page-input-invalid', '录音分页参数无效', false, 400)
      }
      let originKeys: string[] | undefined
      if (params.originKeys !== undefined) {
        if (!Array.isArray(params.originKeys) || params.originKeys.length > MAX_RECORDING_ORIGIN_FILTER_KEYS
          || !params.originKeys.every((entry): entry is string => typeof entry === 'string' && entry.trim() !== '')) {
          throw new ArkmePluginError('recording-origin-invalid', '录音来源筛选参数无效', false, 400)
        }
        originKeys = params.originKeys
      }
      return await service.recordingTranscriptPage(numberParam(params, 'dateStamp', Number.NaN), {
        source, cursor: stringParam(params, 'cursor'), signal: requestSignal,
        ...(typeof params.versionRef === 'string' && params.versionRef ? { versionRef: params.versionRef } : {}),
        ...(originKeys && originKeys.length > 0 ? { originKeys } : {}),
        ...(params.window === undefined ? {} : { window: recordingWindowParam(params.window) }),
      })
  },
  'recordings.entities.start': async (ctx) => {
const { service, params, requestSignal } = ctx
return await service.startRecordingEntities({
      dateStamp: numberParam(params, 'dateStamp', Number.NaN),
      transcriptSource: (params.transcriptSource ?? 'system') as 'system' | 'doubao',
    }, requestSignal)
  },
  'recordings.entities': async (ctx) => {
const { service, params, requestSignal } = ctx
return await service.recordingEntities({
      dateStamp: numberParam(params, 'dateStamp', Number.NaN),
      transcriptSource: (params.transcriptSource ?? 'system') as 'system' | 'doubao',
      knownStateRevision: numberParam(params, 'knownStateRevision', 0),
      knownProjectionRevision: numberParam(params, 'knownProjectionRevision', 0),
      ...(params.knownPersonalizationRevision === undefined ? {} : { knownPersonalizationRevision: numberParam(params, 'knownPersonalizationRevision', 0) }),
    }, requestSignal)
  },
  'recordings.person-references': async (ctx) => {
const { service, params, requestSignal } = ctx
return await service.recordingPersonReferences({
      dateStamp: numberParam(params, 'dateStamp', Number.NaN),
      transcriptSource: (params.transcriptSource ?? 'system') as 'system' | 'doubao',
      identityHash: stringParam(params, 'identityHash'), transcriptVersion: stringParam(params, 'transcriptVersion'),
    }, requestSignal)
  },
  'recordings.entities.occurrences': async (ctx) => {
const { service, params, requestSignal } = ctx
return await service.recordingEntityOccurrences({
      entityRef: stringParam(params, 'entityRef'), offset: numberParam(params, 'offset', 0), limit: numberParam(params, 'limit', 50),
      ...(params.participantKey === undefined ? {} : { participantKey: stringParam(params, 'participantKey') }),
    }, requestSignal)
  },
  'recordings.entities.feedback': async (ctx) => {
const { service, params, requestSignal } = ctx
return await service.recordingEntityFeedback({
      feedbackRef: stringParam(params, 'feedbackRef'), requestId: stringParam(params, 'requestId'),
      action: stringParam(params, 'action') as import('../recording-entity-contract.js').RecordingEntityFeedbackAction,
    }, requestSignal)
  },
  'recordings.entities.feedback.undo': async (ctx) => {
const { service, params, requestSignal } = ctx
return await service.undoRecordingEntityFeedback({
      undoRef: stringParam(params, 'undoRef'), requestId: stringParam(params, 'requestId'),
    }, requestSignal)
  },
  'recordings.day': async (ctx) => {
const { service, params, requestSignal } = ctx
const window = params.window === undefined ? undefined : recordingWindowParam(params.window)
      const dateStamp = numberParam(params, 'dateStamp', Number.NaN)
      if (params.part !== undefined) {
        if (typeof params.part !== 'string' || !['transcript', 'coverage', 'metrics', 'summary', 'timeline'].includes(params.part)) throw new ArkmePluginError('recording-day-part-invalid', '录音读取分区无效', false, 400)
        return await service.recordingDayPart(dateStamp, params.part as import('../types.js').ArkmeRecordingDayPart, requestSignal, window)
      }
      return window === undefined ? await service.recordingDay(dateStamp, requestSignal) : await service.recordingDay(dateStamp, requestSignal, window)
  },
  'recordings.strategies': (ctx) => {
const { service, params, requestSignal } = ctx
if (params.action === 'start' || params.action === 'preference-set') throw new ArkmePluginError('recording-strategy-write-required', '请使用策略处理入口', false, 400)
      return service.recordingStrategies(params, requestSignal)
  },
  'recordings.voice-triggers': (ctx) => {
const { service, params, requestSignal } = ctx
if (params.action !== 'settings' && params.action !== 'page' && params.action !== 'detail') throw new ArkmePluginError('voice-trigger-read-required', '不支持的语音触发读取操作', false, 400)
      return service.recordingVoiceTriggers(params.action, params, requestSignal)
  },
  'recordings.voice-triggers.rules.set': (ctx) => {
const { service, params, requestSignal } = ctx
return service.recordingVoiceTriggers('save', params, requestSignal)
  },
  'recordings.voice-triggers.decide': (ctx) => {
const { service, params, requestSignal } = ctx
return service.recordingVoiceTriggers('decide', params, requestSignal)
  },
  'recordings.strategies.preference.set': (ctx) => {
const { service, params, requestSignal } = ctx
return service.recordingStrategies({ ...params, action: 'preference-set' }, requestSignal)
  },
  'recordings.strategies.start': (ctx) => {
const { service, params, requestSignal } = ctx
return service.recordingStrategies({ ...params, action: 'start' }, requestSignal)
  },
  'recordings.compare': async (ctx) => {
const { service, params, requestSignal } = ctx
return await service.recordingComparison(numberParam(params, 'dateStamp', Number.NaN), requestSignal)
  },
  'recordings.compare.start': async (ctx) => {
const { service, params, requestSignal } = ctx
return await service.startRecordingComparison(numberParam(params, 'dateStamp', Number.NaN), requestSignal)
  },
  'recordings.forward.capabilities': async (ctx) => {
const { service, requestSignal } = ctx
return await service.recordingForwardCapabilities(requestSignal)
  },
  'recordings.copy-link': async (ctx) => {
const { service, params, requestSignal } = ctx
const refs = params.itemRefs
      if (!Array.isArray(refs) || !refs.every((ref): ref is string => typeof ref === 'string')) throw new ArkmePluginError('recording-share-selection-invalid', '录音片段选择无效', false, 400)
      return await service.copyRecordingLink(refs, requestSignal)
  },
  'recordings.forward': async (ctx) => {
const { service, params, requestSignal } = ctx
const itemRefs = params.itemRefs
      if (!Array.isArray(itemRefs) || !itemRefs.every((item): item is string => typeof item === 'string')) {
        throw new ArkmePluginError('recording-forward-selection-invalid', '录音片段选择无效', false, 400)
      }
      if ((params.commentText !== undefined && typeof params.commentText !== 'string') || (params.commentRecordUid !== undefined && typeof params.commentRecordUid !== 'string')) {
        throw new ArkmePluginError('recording-forward-input-invalid', '录音附言参数无效', false, 400)
      }
      return await service.forwardRecording({
        itemRefs, targetSourceRef: stringParam(params, 'targetSourceRef'),
        requestId: stringParam(params, 'requestId'), recordUid: stringParam(params, 'recordUid'), sendAtMillis: numberParam(params, 'sendAtMillis', Number.NaN),
        ...(params.commentText === undefined ? {} : { commentText: stringParam(params, 'commentText') }),
        ...(params.commentRecordUid === undefined ? {} : { commentRecordUid: stringParam(params, 'commentRecordUid') }),
      }, requestSignal)
  },
  'recordings.analysis': async (ctx) => {
const { service, params, requestSignal } = ctx
return await service.recordingAnalysis(params as unknown as import('../recording-analysis-contract.js').RecordingAnalysisInput, requestSignal)
  },
  'recordings.summary-model-config': async (ctx) => {
const { service, params, requestSignal } = ctx
return await service.recordingSummaryModelConfig(requestSignal, params.kind === undefined ? 'summary' : recordingProjectionKindParam(params))
  },
  'recordings.summary-model-config.set': async (ctx) => {
const { service, params, requestSignal } = ctx
return await service.setRecordingSummaryModelRoute(
      recordingSummaryModelRouteParam(params, true),
      requestSignal,
params.kind === undefined ? 'summary' : recordingProjectionKindParam(params),
    )
  },
  'recordings.generate': async (ctx) => {
const { service, params, requestSignal } = ctx
return await service.generateRecordingProjection(
      numberParam(params, 'dateStamp', Number.NaN),
      recordingProjectionKindParam(params),
      recordingSummaryModelRouteParam(params, false),
      requestSignal,
      ...(params.window === undefined ? [] : [params.window as ArkmeRecordingWindow]),
    )
  },
  'recordings.import.file': async (ctx) => {
const { service, params, requestSignal } = ctx
const sourceTag = normalizeRecordingSourceTag(params.sourceTag)
      return await service.importRecordingFile({
        ...(params.strategy === undefined ? {} : { strategy: recordingStrategy(params.strategy) }),
        fileRef: stringParam(params, 'fileRef').trim(),
        ...(params.timeZone === undefined ? {} : { timeZone: stringParam(params, 'timeZone') }),
        startAtMillis: numberParam(params, 'startAtMillis', Number.NaN),
        ownership: recordingImportOwnershipParam(params),
        ...(sourceTag === undefined ? {} : { sourceTag }),
      }, requestSignal)
  },
  'recordings.delivery.page': (ctx) => {
const { service, params, requestSignal } = ctx
return service.recordingDeliveryPage(recordingDeliveryQuery(params), requestSignal)
  },
  'recordings.device.get': async (ctx) => {
const { service } = ctx
return typeof service.desktopRecordingDevice === 'function' ? await service.desktopRecordingDevice() : await localRecordingDevice({ uploadChannel: 'pc_direct' })
  },
  'recordings.snapshot.get': (ctx) => {
const { service, params, requestSignal } = ctx
return service.recordingSnapshot(params as unknown as import('../recording-snapshot.js').RecordingSnapshotInput, false, requestSignal)
  },
  'recordings.snapshot.save': (ctx) => {
const { service, params, requestSignal } = ctx
return service.recordingSnapshot(params as unknown as import('../recording-snapshot.js').RecordingSnapshotInput, true, requestSignal)
  },
  'recordings.files.storage': (ctx) => {
const { service, params, requestSignal } = ctx
return service.recordingFileStorage({ sessionRefs: params.sessionRefs as string[] }, requestSignal)
  },
  'recordings.ai-deletion.settings': async (ctx) => {
const { service, params, requestSignal } = ctx
if (params.enabled !== undefined && typeof params.enabled !== 'boolean' || params.enabled !== undefined && typeof params.timeZone !== 'string') {
        throw new ArkmePluginError('invalid-params', '录音删除设置参数无效', false, 400)
      }
      return await service.recordingDeletionSettings(stringParam(params, 'accountScope'),
        typeof params.timeZone === 'string' ? { timeZone: params.timeZone, ...(typeof params.enabled === 'boolean' ? { enabled: params.enabled } : {}) } : undefined,
        requestSignal)
  },
  'recordings.favorites': async (ctx) => {
const { service, params, requestSignal } = ctx
return await service.recordingFavorites(params as unknown as import('../recording-favorite-contract.js').RecordingFavoriteRequest, requestSignal)
  },
  'recordings.workflow': async (ctx) => {
const { service, params, requestSignal } = ctx
return await service.recordingWorkflow(params, requestSignal)
  },
  'recordings.import.preflight': async (ctx) => {
const { service, params, requestSignal } = ctx
return await service.recordingImportPreflight(
      stringListParam(params, 'fileNames'), requestSignal,
    )
  },
  'recordings.import.tasks.fail': async (ctx) => {
const { service, params } = ctx
return await service.failRecordingImportTask(stringParam(params, 'taskId'), numberParam(params, 'expectedUserId', Number.NaN))
  },
  'recordings.import.tasks.cancel': async (ctx) => {
const { service, params } = ctx
return await service.cancelRecordingImportTask(stringParam(params, 'taskId'), numberParam(params, 'expectedUserId', Number.NaN))
  },
  'recordings.import.tasks.register': async (ctx) => {
const { service, params, requestSignal } = ctx
return await service.registerRecordingImportTasks(params.tasks, numberParam(params, 'expectedUserId', Number.NaN), requestSignal)
  },
  'recordings.import.strategies.register': async (ctx) => {
const { service, params, requestSignal } = ctx
return await service.registerRecordingImportStrategies(
      params.tasks, numberParam(params, 'expectedUserId', Number.NaN), requestSignal,
    )
  },
  'recordings.import.source-tags.register': async (ctx) => {
const { service, params, requestSignal } = ctx
return await service.registerRecordingImportSourceTags(
      params.tasks, numberParam(params, 'expectedUserId', Number.NaN), requestSignal,
    )
  },
  'recordings.import.list': async (ctx) => {
const { service, params, requestSignal } = ctx
return await service.recordingImportList(requestSignal, params.limit === undefined ? undefined : {
      ...(params.includeLongRecordings === true ? { includeLongRecordings: true } : {}),
      toMillis: numberParam(params, 'toMillis', Number.NaN),
      limit: Math.trunc(numberParam(params, 'limit', 50)),
      offset: Math.trunc(numberParam(params, 'offset', 0)),
    })
  },
  'recordings.import.history': async (ctx) => {
const { service, params, requestSignal } = ctx
return await service.recordingImportHistory({
      ...(params.includeLongRecordings === true ? { includeLongRecordings: true } : {}),
      toMillis: numberParam(params, 'toMillis', Number.NaN),
      limit: Math.trunc(numberParam(params, 'limit', 50)),
      offset: Math.trunc(numberParam(params, 'offset', 0)),
    }, requestSignal)
  },
  'recordings.import.status': async (ctx) => {
const { service, params } = ctx
return await service.recordingImportStatus(stringParam(params, 'importRef').trim())
  },
  'recordings.import.retry': async (ctx) => {
const { service, params, requestSignal } = ctx
return await service.retryRecordingImport(
      stringParam(params, 'importRef').trim(), Math.trunc(numberParam(params, 'expectedRevision', 0)), requestSignal,
    )
  },
  'recordings.import.cancel': async (ctx) => {
const { service, params } = ctx
return await service.cancelRecordingImport(
      stringParam(params, 'importRef').trim(), Math.trunc(numberParam(params, 'expectedRevision', 0)),
    )
  },
  'recordings.import.session.update-start': async (ctx) => {
const { service, params, requestSignal } = ctx
return await service.updateRecordingImportSessionStart(
      stringParam(params, 'sessionRef').trim(), Math.trunc(numberParam(params, 'startAtMillis', Number.NaN)), requestSignal,
      params.timeZone === undefined ? undefined : stringParam(params, 'timeZone'),
    )
  },
  'recordings.import.session.update-ownership': async (ctx) => {
const { service, params, requestSignal } = ctx
return await service.updateRecordingImportSessionOwnership(
      stringParam(params, 'sessionRef').trim(), recordingImportOwnershipParam(params), requestSignal,
    )
  },
  'recordings.import.transcription.retry': async (ctx) => {
const { service, params, requestSignal } = ctx
return await service.retryRecordingTranscription(stringParam(params, 'sessionRef').trim(), requestSignal)
  },
  'recordings.import.session.delete': async (ctx) => {
const { service, params, requestSignal } = ctx
return await service.deleteRecordingImportSession(
      stringParam(params, 'sessionRef').trim(), requestSignal,
    )
  },
  'recordings.playback.open': async (ctx) => {
const { service, params, requestSignal } = ctx
return await service.recordingPlayback(
      stringParam(params, 'itemRef').trim(), requestSignal,
    )
  },
  'recordings.speaker.cached-options': async (ctx) => {
const { service, requestSignal } = ctx
return await service.cachedRecordingSpeakerOptions(requestSignal)
  },
  'speaker-directory.summary': async (ctx) => {
const { service, params, requestSignal } = ctx
return await service.speakerDirectorySummary(params, requestSignal)
  },
  'speaker-directory.list': async (ctx) => {
const { service, params, requestSignal } = ctx
return await service.speakerDirectoryList(params, requestSignal)
  },
  'speaker-directory.seen': async (ctx) => {
const { service, params, requestSignal } = ctx
return await service.speakerDirectorySeen(params, requestSignal)
  },
  'speaker-directory.open': async (ctx) => {
const { service, params, requestSignal } = ctx
return await service.speakerDirectoryOpen(params, requestSignal)
  },
  'speaker-directory.group-members': async (ctx) => {
const { service, params, requestSignal } = ctx
return await service.speakerGroupMembers(params, requestSignal)
  },
  'speaker-directory.group-action': async (ctx) => {
const { service, params, requestSignal } = ctx
return await service.speakerGroupAction(params, requestSignal)
  },
  'speaker-directory.similar': async (ctx) => {
const { service, params, requestSignal } = ctx
return await service.speakerDirectorySimilar(params, requestSignal)
  },
  'speaker-directory.correction-items': async (ctx) => {
const { service, params, requestSignal } = ctx
return await service.speakerDirectoryCorrectionItems(params, requestSignal)
  },
  'speaker-directory.voice-samples': async (ctx) => {
const { service, params, requestSignal } = ctx
return await service.speakerDirectoryVoiceSamples(params, requestSignal)
  },
  'speaker-directory.avatars': async (ctx) => {
const { service, params, requestSignal } = ctx
return await service.speakerDirectoryAvatars(params, requestSignal)
  },
  'recordings.speaker.options': async (ctx) => {
const { service, requestSignal } = ctx
return await service.recordingSpeakerOptions(requestSignal)
  },
  'recordings.speaker.presence': async (ctx) => {
const { service, requestSignal } = ctx
return await service.recordingSpeakerPresence(requestSignal)
  },
  'recordings.speaker.members': async (ctx) => {
const { service, params, requestSignal } = ctx
return await service.recordingSpeakerMembers(
      stringParam(params, 'speakerRef').trim(), requestSignal, stringParam(params, 'expectedVersion').trim() || undefined,
    )
  },
  'recordings.speaker.recommendation': async (ctx) => {
const { service, params, requestSignal } = ctx
return await service.recordingSpeakerRecommendation(
      stringParam(params, 'itemRef').trim(), requestSignal,
    )
  },
  'recordings.speaker.evidence.query': async (ctx) => {
const { service, params, requestSignal } = ctx
return await service.recordingSpeakerEvidenceQuery(params as unknown as import('../recording-evidence-contract.js').RecordingEvidenceQuery, requestSignal)
  },
  'recordings.speaker.correction.preview': async (ctx) => {
const { service, params, requestSignal } = ctx
return await service.previewRecordingSpeakerCorrection(params as unknown as import('../types.js').ArkmeRecordingSpeakerCorrectionInput, requestSignal)
  },
  'recordings.speaker.evidence': async (ctx) => {
const { service, params, requestSignal } = ctx
if ([params.itemRefs, params.referenceA, params.referenceB].some(list => !Array.isArray(list) || list.some(value => typeof value !== 'string'))) {
        throw new ArkmePluginError('invalid-params', '声纹对比参数无效', false)
      }
      if (params.crossDateSelection !== undefined && typeof params.crossDateSelection !== 'boolean') throw new ArkmePluginError('invalid-params', '比较范围无效', false)
      return await service.recordingSpeakerEvidence({ itemRefs: params.itemRefs as string[], referenceA: params.referenceA as string[], referenceB: params.referenceB as string[], ...(params.crossDateSelection === true ? { crossDateSelection: true } : {}) }, requestSignal)
  },
  'recordings.speaker.consistency': async (ctx) => {
const { service, params, requestSignal } = ctx
if ([params.anchorRefs, params.itemRefs].some(list => !Array.isArray(list) || list.some(value => typeof value !== 'string'))) throw new ArkmePluginError('invalid-params', '一致性查询参数无效', false)
      return await service.recordingSpeakerConsistency({ anchorRefs: params.anchorRefs as string[], itemRefs: params.itemRefs as string[] }, requestSignal)
  },
  'recordings.speaker.correction.items': async (ctx) => {
const { service, params, requestSignal } = ctx
return await service.recordingSpeakerCorrectionItems({ dateStamp: numberParam(params, 'dateStamp', Number.NaN), atMillis: numberParam(params, 'atMillis', Number.NaN), transcriptSource: stringParam(params, 'transcriptSource') as 'system' | 'doubao' }, requestSignal)
  },
  'recordings.speaker.correction.learning': async (ctx) => {
const { service, params, requestSignal } = ctx
return await service.recordingSpeakerLearning(stringParam(params, 'learningRef'), undefined, requestSignal)
  },
  'recordings.speaker.correction.learning.retry': async (ctx) => {
const { service, params, requestSignal } = ctx
return await service.recordingSpeakerLearning(stringParam(params, 'learningRef'), stringParam(params, 'retryRef'), requestSignal)
  },
  'recordings.speaker.correction.context': async (ctx) => {
const { service, params, requestSignal } = ctx
return await service.recordingSpeakerCorrectionContext(stringParam(params, 'itemRef').trim(), requestSignal)
  },
  'recordings.speaker.correction.result': async (ctx) => {
const { service, params, requestSignal } = ctx
return await service.recordingSpeakerCorrectionResult({ itemRef: stringParam(params, 'itemRef').trim(), action: stringParam(params, 'action') as 'apply' | 'undo', idempotencyKey: stringParam(params, 'idempotencyKey') }, requestSignal)
  },
  'recordings.speaker.correction.apply': async (ctx) => {
const { service, params, requestSignal } = ctx
if (!Array.isArray(params.itemRefs) || !params.itemRefs.every(value => typeof value === 'string')
        || (params.crossDateSelection !== undefined && typeof params.crossDateSelection !== 'boolean')
        || (params.preserveAssignment !== undefined && typeof params.preserveAssignment !== 'boolean')
        || (params.rejectedCandidateItemRef !== undefined && typeof params.rejectedCandidateItemRef !== 'string')
        || typeof params.detach !== 'boolean' || (params.rejectCurrent !== undefined && typeof params.rejectCurrent !== 'boolean')
        || (params.soundSource !== undefined && !['unknown', 'in_person', 'playback'].includes(String(params.soundSource)))) {
        throw new ArkmePluginError('invalid-params', '纠错参数无效', false)
      }
      return await service.applyRecordingSpeakerCorrection({
        itemRef: stringParam(params, 'itemRef'), itemRefs: params.itemRefs as string[], detach: params.detach,
        ...(params.selections === undefined ? {} : { selections: params.selections as NonNullable<import('../types.js').ArkmeRecordingSpeakerCorrectionInput['selections']> }),
        ...(params.crossDateSelection === undefined ? {} : { crossDateSelection: params.crossDateSelection as boolean }),
        ...(params.preserveAssignment === undefined ? {} : { preserveAssignment: params.preserveAssignment as boolean }),
        ...(params.rejectedCandidateItemRef === undefined ? {} : { rejectedCandidateItemRef: params.rejectedCandidateItemRef as string }),
        ...(params.intentToken === undefined ? {} : { intentToken: params.intentToken as string }),
        ...(params.target === undefined ? {} : { target: params.target as NonNullable<import('../types.js').ArkmeRecordingSpeakerCorrectionInput['target']> }),
        expectedVersion: stringParam(params, 'expectedVersion'), idempotencyKey: stringParam(params, 'idempotencyKey'),
        ...(params.rejectCurrent === true ? { rejectCurrent: true } : {}),
        ...(params.soundSource === undefined ? {} : { soundSource: params.soundSource as 'unknown' | 'in_person' | 'playback' }),
        ...(params.rejectedSpeakerRef === undefined ? {} : { rejectedSpeakerRef: stringParam(params, 'rejectedSpeakerRef') }),
      }, requestSignal)
  },
  'recordings.speaker.correction.undo': async (ctx) => {
const { service, params, requestSignal } = ctx
return await service.undoRecordingSpeakerCorrection({
      itemRef: stringParam(params, 'itemRef'), undoRef: stringParam(params, 'undoRef'),
      expectedVersion: stringParam(params, 'expectedVersion'), idempotencyKey: stringParam(params, 'idempotencyKey'),
    }, requestSignal)
  },
  'recordings.speaker.unassign-item': async (ctx) => {
const { service, params, requestSignal } = ctx
return await service.unassignRecordingSpeaker({
      itemRef: stringParam(params, 'itemRef').trim(),
      expectedCount: numberParam(params, 'expectedCount', 0),
      scope: recordingSpeakerScopeParam(params),
    }, requestSignal)
  },
  'recordings.speaker.assign-item': async (ctx) => {
const { service, params, requestSignal } = ctx
return await service.assignRecordingSpeaker({
      ...(params?.explicitNewPerson === true ? { explicitNewPerson: true } : {}),
      itemRef: stringParam(params, 'itemRef').trim(),
      ...(stringParam(params, 'speakerRef').trim() === '' ? {} : { speakerRef: stringParam(params, 'speakerRef').trim() }),
      ...(stringParam(params, 'newSpeakerName').trim() === '' ? {} : { newSpeakerName: stringParam(params, 'newSpeakerName').trim() }),
      scope: recordingSpeakerScopeParam(params),
    }, requestSignal)
  },
  'recordings.speech-statistics.state': async (ctx) => {
const { service, params, requestSignal } = ctx
return await service.recordingSpeechState(params, requestSignal)
  },
  'recordings.speech-statistics.create': async (ctx) => {
const { service, params, requestSignal } = ctx
return await service.recordingSpeechCreate(params, requestSignal)
  },
  'recordings.speech-statistics.occurrences': async (ctx) => {
const { service, params, requestSignal } = ctx
return await service.recordingSpeechOccurrences(params, requestSignal)
  },
  'recordings.speech-statistics.source': async (ctx) => {
const { service, params, requestSignal } = ctx
return await service.recordingSpeechSource(params, requestSignal)
  },
  'calls.outgoing.intent.claim': async (ctx) => {
const { service } = ctx
return await service.claimOutgoingCallIntent()
  },
  'calls.outgoing.intent.resolve': async (ctx) => {
const { service, params } = ctx
const intentId = requiredCallParam(params, 'intentId', 'call-intent-invalid')
      const claimToken = requiredCallParam(params, 'claimToken', 'call-intent-invalid')
      const status = stringParam(params, 'status')
      if (status === 'calling') {
        return await service.resolveOutgoingCallIntent({
          intentId,
          claimToken,
          outcome: { status: 'calling' },
        })
      }
      if (status !== 'failed') {
        throw new ArkmePluginError('call-intent-invalid', '呼叫意图状态无效', false)
      }
      return await service.resolveOutgoingCallIntent({
        intentId,
        claimToken,
        outcome: {
          status: 'failed',
          code: outgoingFailureCodeParam(params),
          message: requiredCallParam(params, 'message', 'call-failure-invalid', 500),
        },
      })
  },
  'calls.invite.create': async (ctx) => {
const { service, params } = ctx
return await service.createShareCallLink(outgoingMediaTypeParam(params))
  },
  'calls.receiver.im-ready': async (ctx) => {
const { service, params } = ctx
return await service.reportIMReady(Number(params.accountUserId), requiredCallParam(params, 'registrationId', 'im-registration-invalid', 128))
  },
  'calls.receiver.activity': (ctx) => {
const { service } = ctx
return service.reportDeviceActivity()
  },
  'calls.receiver.prepare': async (ctx) => {
const { service } = ctx
return await service.prepareCallReceiver()
  },
  'calls.receiver.claim': async (ctx) => {
const { service, params } = ctx
return await service.claimIncomingCall(requiredCallParam(params, 'callRequestId', 'call-request-invalid'))
  },
  'calls.outgoing.prepare': async (ctx) => {
const { service, params } = ctx
return await service.prepareOutgoingCall({
      sourceRef: requiredCallParam(params, 'sourceRef', 'call-source-invalid', 4096),
      mediaType: outgoingMediaTypeParam(params),
      callRequestId: requiredCallParam(params, 'callRequestId', 'call-request-invalid'),
    })
  },
  'calls.outgoing.heartbeat': async (ctx) => {
const { service, params } = ctx
return await service.heartbeatOutgoingCall(
      requiredCallParam(params, 'callRequestId', 'call-request-invalid'),
    )
  },
  'calls.outgoing.release': async (ctx) => {
const { service, params } = ctx
return await service.releaseOutgoingCall(
      requiredCallParam(params, 'callRequestId', 'call-request-invalid'),
    )
  },
  'calls.outgoing.diag': (ctx) => {
const { params } = ctx
console.info('dsh-arkme: call_diag browser', {
        label: outgoingDiagTextParam(params, 'label', 200),
        detail: outgoingDiagTextParam(params, 'detail', 4_000),
      })
      return { ok: true }
  },
  'calls.history.list': async (ctx) => {
const { service, params } = ctx
return await service.listCallHistory({
      limit: numberParam(params, 'limit', 20),
      ...(stringParam(params, 'cursor').trim() === '' ? {} : { cursor: stringParam(params, 'cursor').trim() }),
      includeRecentContacts: params.includeRecentContacts !== false,
    })
  },
  'calls.presence.batch': async (ctx) => {
const { service, params, requestSignal } = ctx
const refs = Array.isArray(params.presenceRefs)
      ? params.presenceRefs.filter((value): value is string => typeof value === 'string' && value.trim() !== '')
      : []
return await service.callsPresenceBatch(refs, requestSignal)
  },
  'calls.history.detail': async (ctx) => {
const { service, params } = ctx
return await service.callDetail(
      requiredCallParam(params, 'callRef', 'call-ref-invalid', 4096),
    )
  },
  'calls.share.ensure': async (ctx) => {
const { service, params, requestSignal } = ctx
return await service.callShareLink(
      requiredCallParam(params, 'callRef', 'call-ref-invalid', 4096),
      requestSignal,
    )
  },
  'calls.share.viewers': async (ctx) => {
const { service, params, requestSignal } = ctx
return await service.callShareViewers(
      requiredCallParam(params, 'callRef', 'call-ref-invalid', 4096),
      stringParam(params, 'cursor').slice(0, 128),
      requestSignal,
    )
  },
  'calls.history.summary.retry': async (ctx) => {
const { service, params } = ctx
return await service.retryCallSummary(
      requiredCallParam(params, 'callRef', 'call-ref-invalid', 4096),
    )
  },
}
