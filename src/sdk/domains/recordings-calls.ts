import { ArkmeClientError, ArkmeSdkCore, getSdkInternals, sdkScopedAccountSignal } from '../core.js'
import { recordingTimeZone } from '../../recording-import-time.js'
import type { RecordingFavoriteRequest, RecordingFavoriteResult } from '../../recording-favorite-contract.js'
import { recordingDeliveryQuery, type RecordingDeliveryQuery, type RecordingDeliveryPage } from '../../recording-delivery.js'
import type { TranscriptViewPort } from '../../transcript-view-contract.js'
import { recordingStorageSessionRefs, type RecordingFileStoragePage } from '../../recording-file-storage.js'
import type { RecordingFileImportInput, PublicRecordingImportJob } from '../../recording-import-contract.js'
import { isRecordingInstantOnOrAfterUnixEpoch, isRecordingLocalDateOnOrAfterMinimum } from '../../recording-time.js'
import type { ArkmeRecordingTranscriptPage, ArkmeRecordingTranscriptPageOptions, ArkmeRecordingSpeakerCorrectionPreview, ArkmeRecordingSpeakerCorrectionContext, ArkmeRecordingSpeakerCorrectionInput, ArkmeRecordingSpeakerCorrectionUndoInput, ArkmeRecordingSpeakerCorrectionResult, ArkmeRecordingSpeakerCorrectionResultQuery, ArkmeRecordingSpeakerCandidate, ArkmeRecordingSpeakerPresence, ArkmeRecordingSpeakerMembers, ArkmeCallDetail, ArkmeCallHistoryOptions, ArkmeCallHistoryPage, ArkmeCallSummaryRetryResult, ArkmeRelatedRecordingEligibility, ArkmeRelatedRecordingPage, ArkmeRelatedRecordingPageOptions } from '../../types.js'
import { connectRealtimeDictation, type RealtimeDictationOptions } from '../../realtime-dictation-client.js'
import type { RealtimeDictationRequest, RealtimeDictationSnapshot, RealtimeDictationHandle } from '../../realtime-dictation-contract.js'
import type { RecordingPersonReferencesQuery, RecordingPersonReferences, RecordingEntityStartQuery, RecordingEntityStartResult, RecordingEntityQuery, RecordingEntityDay, RecordingEntityOccurrenceQuery, RecordingEntityOccurrences } from '../../recording-entity-contract.js'
import type { OfflineContextRequest, OfflineContextPort } from '../../offline-context-contract.js'
import type { RecordingWorkflowPage } from '../../recording-workflow-contract.js'

function safeSdkCallDetail(detail: ArkmeCallDetail): ArkmeCallDetail {
  if (detail.videoRecord === undefined) return detail
  return {
    ...detail,
    videoRecord: {
      available: detail.videoRecord.available,
      source: detail.videoRecord.source,
    },
  }
}

async function requireRealtimeDictation(sdk: ArkmeSdkCore, signal?: AbortSignal) {
  if ((await sdk.capabilities(signal)).features.realtimeDictationV1 !== true) throw new ArkmeClientError({ code: 'CAPABILITY_UNSUPPORTED', message: '当前 Provider 不支持实时听写，请升级', retryable: false })
}

async function requireTranscriptViews(sdk: ArkmeSdkCore, signal?:AbortSignal) {
  if((await sdk.capabilities(signal)).features.personalTranscriptViewsV1!==true)throw new ArkmeClientError({code:'CAPABILITY_UNSUPPORTED',message:'当前 Provider 不支持跨设备个人转写更正，请升级',retryable:false})
}

async function requireSpeakerPresence(sdk: ArkmeSdkCore, signal?: AbortSignal): Promise<void> {
  if ((await sdk.capabilities(signal)).features.speakerPresence !== true) throw new Error('当前 Provider 不支持全历史说话人统计')
}

async function requireRecordingVoice(sdk: ArkmeSdkCore, signal?: AbortSignal) {
  if ((await sdk.capabilities(signal)).features.recordingVoiceTriggersV2 !== true) throw new Error('当前 Provider 不支持录音语音触发 v2')
}

async function requireRecordingFileImport(sdk: ArkmeSdkCore, signal?: AbortSignal): Promise<void> {
  if ((await sdk.capabilities(signal)).features.recordingFileImport !== true) throw new Error('当前 Provider 不支持录音文件导入')
  signal?.throwIfAborted()
}

export class RecordingsCallsSdkDomain extends ArkmeSdkCore {
  async realtimeDictation(request: RealtimeDictationRequest, signal?: AbortSignal): Promise<RealtimeDictationSnapshot> {
    await requireRealtimeDictation(this, signal)
    return await this.call('dictation.realtime', { request }, signal)
  }

  async openRealtimeDictation(options: RealtimeDictationOptions): Promise<RealtimeDictationHandle> {
    await requireRealtimeDictation(this, options.signal)
    return await connectRealtimeDictation(getSdkInternals(this).route, options)
  }

  async transcriptViewCapabilities(signal?:AbortSignal):ReturnType<TranscriptViewPort['transcriptViewCapabilities']> {await requireTranscriptViews(this, signal);return this.call('transcript.views.capabilities',{},signal)}

  async readTranscriptViews(accountKey:string,scope:string,items:Parameters<TranscriptViewPort['readTranscriptViews']>[2],signal?:AbortSignal):ReturnType<TranscriptViewPort['readTranscriptViews']>{await requireTranscriptViews(this, signal);return this.call('transcript.views.read',{accountKey,scope,items},signal)}

  async changeTranscriptView(accountKey:string,ref:string,command:Parameters<TranscriptViewPort['changeTranscriptView']>[2],signal?:AbortSignal):ReturnType<TranscriptViewPort['changeTranscriptView']>{await requireTranscriptViews(this, signal);return this.call('transcript.views.change',{accountKey,ref,command},signal)}

  async transcriptViewReceipt(accountKey:string,operationId:string,signal?:AbortSignal):ReturnType<TranscriptViewPort['transcriptViewReceipt']>{await requireTranscriptViews(this, signal);return this.call('transcript.views.receipt',{accountKey,operationId},signal)}

  async savedTranscriptViews(accountKey:string,ref:string,after?:string,signal?:AbortSignal):ReturnType<TranscriptViewPort['savedTranscriptViews']>{await requireTranscriptViews(this, signal);return this.call('transcript.views.saved',{accountKey,ref,after},signal)}

  async importLocalTranscriptView(accountKey:string,scope:string,item:Parameters<TranscriptViewPort['importLocalTranscriptView']>[2],operationId:string,signal?:AbortSignal):ReturnType<TranscriptViewPort['importLocalTranscriptView']>{await requireTranscriptViews(this, signal);return this.call('transcript.views.import',{accountKey,scope,item,operationId},signal)}

  observeTranscriptViews(accountKey:string,scope:string,items:Parameters<TranscriptViewPort['readTranscriptViews']>[2],onChange:(entries:Awaited<ReturnType<TranscriptViewPort['readTranscriptViews']>>)=>void,onError:(error:unknown)=>void,signal?:AbortSignal):()=>void {
    const controller=new AbortController(),scoped=AbortSignal.any([controller.signal,getSdkInternals(this).requestLifetime.signal,...(signal?[signal]:[])])
    let timer:ReturnType<typeof setTimeout>|undefined
    const snapshots:Awaited<ReturnType<TranscriptViewPort['readTranscriptViews']>>={}
    const read=async()=>{try{const watched=items.map(item=>({...item,...(snapshots[item.id]?{knownRevision:snapshots[item.id]!.revision,knownOriginalVersion:snapshots[item.id]!.originalVersion,...(snapshots[item.id]!.pendingCommand?{knownPendingOperationId:snapshots[item.id]!.pendingCommand!.operation_id}:{})}:{})}));const entries=await this.readTranscriptViews(accountKey,scope,watched,scoped);if(!scoped.aborted){Object.assign(snapshots,entries);if(Object.keys(entries).length||!items.length)onChange({...snapshots})}}catch(error){if(!scoped.aborted)onError(error)}finally{if(!scoped.aborted){timer=setTimeout(()=>{void read()},15000);(timer as {unref?:()=>void}).unref?.()}}}
    const dispose=()=>{if(timer)clearTimeout(timer);controller.abort()};scoped.addEventListener('abort',()=>{if(timer)clearTimeout(timer)},{once:true});if(!scoped.aborted)void read();return dispose
  }

  /** Explicit user command; idempotently starts recognition for the current account/day. */
  async startRecordingEntities(query: RecordingEntityStartQuery, signal?: AbortSignal): Promise<RecordingEntityStartResult> {
    if ((await this.capabilities(signal)).features.recordingEntityStart !== true) throw new Error('当前 Provider 不支持开始实体识别')
    return this.call('recordings.entities.start', { ...query }, signal)
  }

  /** Existing recognition for one recording day. Does not start an extraction job. */
  async recordingEntities(query: RecordingEntityQuery, signal?: AbortSignal): Promise<RecordingEntityDay> {
    if ((await this.capabilities(signal)).features.recordingEntities !== true) throw new Error('当前 Provider 不支持录音实体')
    return this.call('recordings.entities', { ...query }, signal)
  }

  /** Account-bound mention page; refresh the list when its opaque reference becomes stale. */
  async recordingPersonReferences(query: RecordingPersonReferencesQuery, signal?: AbortSignal): Promise<RecordingPersonReferences> {
    if ((await this.capabilities(signal)).features.recordingPersonReferences !== true) throw new Error('当前 Provider 不支持录音人物指代')
    return this.call('recordings.person-references', { ...query }, signal)
  }

  async recordingEntityOccurrences(query: RecordingEntityOccurrenceQuery, signal?: AbortSignal): Promise<RecordingEntityOccurrences> {
    if ((await this.capabilities(signal)).features.recordingEntities !== true) throw new Error('当前 Provider 不支持录音实体')
    return this.call('recordings.entities.occurrences', { ...query }, signal)
  }

  async offlineContext(input:OfflineContextRequest,signal?:AbortSignal):ReturnType<OfflineContextPort['offlineContext']> {
    if((await this.capabilities(signal)).features.offlineContextV1!==true)throw new Error('当前服务不支持录音聊天上下文')
    return this.call('offline-context',input,signal)
  }

  async recordingStrategies<T extends import('../../recording-strategy-contract.js').RecordingStrategyRequest>(input: T, signal?: AbortSignal): Promise<import('../../recording-strategy-contract.js').RecordingStrategyResponse<T>> {
    const features = (await this.capabilities(signal)).features
    if (input.action === 'recordings') {
      if (features.recordingStrategyRecordingsV1 !== true) throw new Error('当前 Provider 不支持按日期选择策略对比录音')
    } else if (input.action === 'preference' || input.action === 'preference-set') {
      if (features.recordingProcessingPreferenceV1 !== true) throw new Error('当前 Provider 不支持统一录音处理设置')
    } else if (features.recordingStrategiesV1 !== true) throw new Error('当前 Provider 不支持录音策略对比')
    return this.call(input.action === 'start' ? 'recordings.strategies.start' : input.action === 'preference-set' ? 'recordings.strategies.preference.set' : 'recordings.strategies', { ...input }, signal)
  }

  async recordingDeliveryPage(input: RecordingDeliveryQuery, signal?: AbortSignal): Promise<RecordingDeliveryPage> {
    const query = recordingDeliveryQuery(input)
    const scoped = AbortSignal.any([getSdkInternals(this).requestLifetime.signal, ...(signal ? [signal] : [])])
    scoped.throwIfAborted()
    if ((await this.capabilities(scoped)).features.recordingDeliveryV1 !== true) throw new Error('当前服务不支持录音接收查询')
    const page = await this.call<RecordingDeliveryPage>('recordings.delivery.page', { ...query }, scoped)
    scoped.throwIfAborted()
    return page
  }

  async recordingFileStorage(input: { sessionRefs: string[] }, signal?: AbortSignal): Promise<RecordingFileStoragePage> {
    const sessionRefs = recordingStorageSessionRefs(input.sessionRefs)
    const scoped = AbortSignal.any([getSdkInternals(this).requestLifetime.signal, ...(signal ? [signal] : [])])
    scoped.throwIfAborted()
    if ((await this.capabilities(scoped)).features.recordingFileStorageV1 !== true) throw new Error('当前服务不支持录音存储统计')
    scoped.throwIfAborted()
    const page = await this.call<RecordingFileStoragePage>('recordings.files.storage', { sessionRefs }, scoped)
    scoped.throwIfAborted()
    return page
  }

  async recordingAnalysis(input: import('../../recording-analysis-contract.js').RecordingAnalysisInput, signal?: AbortSignal): Promise<import('../../recording-analysis-contract.js').RecordingAnalysisResult> {
    if ((await this.capabilities(signal)).features.recordingAnalysisV1 !== true) throw new ArkmeClientError({ code: 'CAPABILITY_UNSUPPORTED', message: '当前 Provider 不支持录音模型执行与原任务继续，请升级', retryable: false })
    return this.call('recordings.analysis', input, signal)
  }

  async recordingFavorites<T extends RecordingFavoriteRequest>(input: T, signal?: AbortSignal): Promise<RecordingFavoriteResult<T>> {
    signal = sdkScopedAccountSignal(this, signal)
    if ((await this.capabilities(signal)).features.recordingFavoritesV1 !== true) throw new ArkmeClientError({ code: 'CAPABILITY_UNSUPPORTED', message: '当前 Provider 不支持录音收藏，请升级', retryable: false })
    signal.throwIfAborted()
    const result = await this.call<RecordingFavoriteResult<T>>('recordings.favorites', input, signal)
    signal.throwIfAborted()
    return result
  }

  async recordingWorkflowCapabilities(signal?: AbortSignal): Promise<{ supported: boolean }> {
    if ((await this.capabilities(signal)).features.recordingWorkflowV2 !== true) return { supported: false }
    return this.call('recordings.workflow', { operation: 'capabilities' }, signal)
  }

  async recordingNotifications(cursor = '', signal?: AbortSignal): Promise<RecordingWorkflowPage> {
    if (!(await this.recordingWorkflowCapabilities(signal)).supported) throw new Error('当前服务不支持录音批次通知')
    return this.call('recordings.workflow', { operation: 'query', cursor }, signal)
  }

  async readRecordingNotifications(input: { accountKey: string; items?: Array<{ id: string; sequence: string }>; readThrough?: string }, signal?: AbortSignal): Promise<void> {
    if (!(await this.recordingWorkflowCapabilities(signal)).supported) throw new Error('当前服务不支持录音批次通知')
    await this.call('recordings.workflow', { ...input, operation: 'read' }, signal)
  }

  async recordingNotificationVersion(versionId: string, kind: 'summary' | 'timeline', signal?: AbortSignal): Promise<{ version: import('../../types.js').ArkmeRecordingVersion | null }> {
    if (!(await this.recordingWorkflowCapabilities(signal)).supported) throw new Error('当前服务不支持录音批次通知')
    return this.call('recordings.workflow', { operation: 'version', versionId, kind }, signal)
  }

  /** Account-scoped marked speaker candidates; refs can be used only with this provider/account. */
  async recordingSpeakerCandidates(signal?: AbortSignal): Promise<ArkmeRecordingSpeakerCandidate[]> {
    await requireSpeakerPresence(this, signal)
    return await this.call('recordings.speaker.options', {}, signal)
  }

  async recordingPlayback(itemRef: string, signal?: AbortSignal): Promise<import('../../types.js').ArkmeRecordingPlayback> {
    return this.call('recordings.playback.open', { itemRef }, signal)
  }

  async recordingSpeakerEvidenceQuery(query: import('../../recording-evidence-contract.js').RecordingEvidenceQuery, signal?: AbortSignal): Promise<import('../../recording-evidence-contract.js').RecordingEvidenceResult> {
    return this.call('recordings.speaker.evidence.query', { ...query }, signal)
  }

  async previewRecordingSpeakerCorrection(input: ArkmeRecordingSpeakerCorrectionInput, signal?: AbortSignal): Promise<ArkmeRecordingSpeakerCorrectionPreview> {
    return this.call('recordings.speaker.correction.preview', { ...input }, signal)
  }

  async recordingSpeakerCorrectionItems(query: { dateStamp: number; atMillis: number; transcriptSource: 'system' | 'doubao' }, signal?: AbortSignal): Promise<{ items: import('../../types.js').ArkmeRecordingWorkbenchItem[] }> {
    return this.call('recordings.speaker.correction.items', { ...query }, signal)
  }

  /** Human correction uses the same account-bound item references as the UI. */
  /** Read only: null means no committed receipt was observed, not a failed write. */
  async recordingSpeakerCorrectionResult(query: ArkmeRecordingSpeakerCorrectionResultQuery, signal?: AbortSignal): Promise<ArkmeRecordingSpeakerCorrectionResult | null> {
    return this.call('recordings.speaker.correction.result', { ...query }, signal)
  }

  async recordingSpeakerCorrectionContext(itemRef: string, signal?: AbortSignal): Promise<ArkmeRecordingSpeakerCorrectionContext> {
    return this.call('recordings.speaker.correction.context', { itemRef }, signal)
  }

  async applyRecordingSpeakerCorrection(input: ArkmeRecordingSpeakerCorrectionInput, signal?: AbortSignal): Promise<ArkmeRecordingSpeakerCorrectionResult> {
    return this.call('recordings.speaker.correction.apply', { ...input }, signal)
  }

  async undoRecordingSpeakerCorrection(input: ArkmeRecordingSpeakerCorrectionUndoInput, signal?: AbortSignal): Promise<ArkmeRecordingSpeakerCorrectionResult> {
    return this.call('recordings.speaker.correction.undo', { ...input }, signal)
  }

  async recordingSpeakerPresence(signal?: AbortSignal): Promise<ArkmeRecordingSpeakerPresence> {
    await requireSpeakerPresence(this, signal)
    return await this.call('recordings.speaker.presence', {}, signal)
  }

  async recordingSpeakerMembers(speakerRef: string, options: { expectedVersion?: string; signal?: AbortSignal } = {}): Promise<ArkmeRecordingSpeakerMembers> {
    if (speakerRef.trim() === '') throw new TypeError('speakerRef is required')
    await requireSpeakerPresence(this, options.signal)
    return await this.call('recordings.speaker.members', { speakerRef, ...(options.expectedVersion === undefined ? {} : { expectedVersion: options.expectedVersion }) }, options.signal)
  }

  async voiceTriggerSettings(expectedAccountScope: string, signal?: AbortSignal): Promise<import('../../recording-voice-trigger-contract.js').RecordingVoiceSettings> {
    await requireRecordingVoice(this, signal); return this.call('recordings.voice-triggers', { action: 'settings', accountKey: expectedAccountScope }, signal)
  }

  async voiceTriggerPage(expectedAccountScope: string, cursor?: string, signal?: AbortSignal): Promise<import('../../recording-voice-trigger-contract.js').RecordingVoicePage> {
    await requireRecordingVoice(this, signal); return this.call('recordings.voice-triggers', { action: 'page', accountKey: expectedAccountScope, ...(cursor ? { cursor } : {}) }, signal)
  }

  async voiceTriggerDetail(expectedAccountScope: string, candidateRef: string, signal?: AbortSignal): Promise<import('../../recording-voice-trigger-contract.js').RecordingVoiceDetail> {
    await requireRecordingVoice(this, signal); return this.call('recordings.voice-triggers', { action: 'detail', accountKey: expectedAccountScope, candidateRef }, signal)
  }

  /** Rules do not enable the separate ongoing AI-usage authorization. */
  async setVoiceTriggerRules(expectedAccountScope: string, input: { rules: import('../../recording-voice-trigger-contract.js').RecordingVoiceRule[]; revision: number; localRevision: number }, signal?: AbortSignal): Promise<import('../../recording-voice-trigger-contract.js').RecordingVoiceSettings> {
    await requireRecordingVoice(this, signal); return this.call('recordings.voice-triggers.rules.set', { accountKey: expectedAccountScope, ...input }, signal)
  }

  async decideVoiceTrigger(expectedAccountScope: string, input: { candidateRef: string; decision: 'save' | 'ignore'; confirmedRange?: boolean }, signal?: AbortSignal): Promise<import('../../recording-voice-trigger-contract.js').RecordingVoiceCandidate> {
    await requireRecordingVoice(this, signal); return this.call('recordings.voice-triggers.decide', { accountKey: expectedAccountScope, ...input }, signal)
  }

  /** Read recent call history through Browser-safe opaque call references. */
  async callHistory(options: ArkmeCallHistoryOptions = {}, signal?: AbortSignal): Promise<ArkmeCallHistoryPage> {
    const limit = options.limit === undefined ? undefined : Math.trunc(options.limit)
    if (limit !== undefined && (!Number.isSafeInteger(limit) || limit <= 0 || limit > 50)) {
      throw new TypeError('Arkme call history limit must be 1-50')
    }
    const cursor = options.cursor?.trim() ?? ''
    return await this.call<ArkmeCallHistoryPage>('calls.history.list', {
      ...(limit === undefined ? {} : { limit }),
      ...(cursor === '' ? {} : { cursor }),
      ...(options.includeRecentContacts === undefined ? {} : { includeRecentContacts: options.includeRecentContacts }),
    }, signal)
  }

  /** Read one call detail using an unchanged callRef returned by callHistory(). */
  async callDetail(callRef: string, signal?: AbortSignal): Promise<ArkmeCallDetail> {
    const normalized = callRef.trim()
    if (normalized === '') throw new TypeError('Arkme call reference must not be empty')
    return safeSdkCallDetail(await this.call<ArkmeCallDetail>('calls.history.detail', { callRef: normalized }, signal))
  }

  /** Retry call summary generation only from an explicit current human action. */
  async retryCallSummary(callRef: string, signal?: AbortSignal): Promise<ArkmeCallSummaryRetryResult> {
    const normalized = callRef.trim()
    if (normalized === '') throw new TypeError('Arkme call reference must not be empty')
    return await this.call<ArkmeCallSummaryRetryResult>('calls.history.summary.retry', { callRef: normalized }, signal)
  }

  /** Import a staged, account-bound file; cloud credentials and object keys stay in Host. */
  async importRecordingFile(input: RecordingFileImportInput, signal?: AbortSignal): Promise<PublicRecordingImportJob> {
    signal?.throwIfAborted()
    if (!/^arkme-file-v1\.[0-9a-f-]{36}$/.test(input.fileRef)
      || !Number.isSafeInteger(input.startAtMillis)
      || !isRecordingInstantOnOrAfterUnixEpoch(input.startAtMillis)
      || !['self', 'other'].includes(input.ownership)) throw new TypeError('Invalid recording import input')
    const timeZone = input.timeZone === undefined ? undefined : recordingTimeZone(input.timeZone)
    await requireRecordingFileImport(this, signal)
    const { features } = await this.capabilities(signal)
    if (input.strategy !== undefined && features.recordingStrategiesV1 !== true) throw new Error('当前 Provider 不支持选择录音策略')
    if (input.sourceTag !== undefined && features.recordingOriginTraceability !== true) throw new Error('当前 Provider 不支持录音来源备注')
    return this.call('recordings.import.file', {
      ...(input.strategy === undefined ? {} : { strategy: input.strategy }),
      ...(timeZone === undefined ? {} : { timeZone }),
      ...(input.sourceTag === undefined ? {} : { sourceTag: input.sourceTag }),
      fileRef: input.fileRef, startAtMillis: input.startAtMillis, ownership: input.ownership,
    }, signal)
  }

  /** Local same-origin desktop access; device operations never expose ports or file paths. */
  async localRecorders(signal?: AbortSignal): Promise<import('../../local-recorder/contract.js').LocalRecorderSnapshot> {
    return this.call('recorders.local.snapshot', {}, signal)
  }

  async discoverLocalRecorders(signal?: AbortSignal): Promise<import('../../local-recorder/contract.js').LocalRecorderSnapshot> {
    return this.call('recorders.local.discover', {}, signal)
  }

  async syncLocalRecorder(deviceId: string, signal?: AbortSignal): Promise<import('../../local-recorder/contract.js').LocalRecorderSnapshot> {
    return this.call('recorders.local.sync', { deviceId }, signal)
  }

  async stopLocalRecorder(deviceId: string, signal?: AbortSignal): Promise<import('../../local-recorder/contract.js').LocalRecorderSnapshot> {
    return this.call('recorders.local.stop', { deviceId }, signal)
  }

  async prepareLocalRecorderAudio(deviceId: string, recordingId: string, signal?: AbortSignal): Promise<import('../../local-recorder/contract.js').LocalRecorderAudio> {
    return this.call('recorders.local.prepare', { deviceId, recordingId }, signal)
  }

  async importLocalRecorderAudio(input: { deviceId: string; recordingId: string; startAtMillis: number; ownership: 'self' | 'other' }, signal?: AbortSignal): Promise<PublicRecordingImportJob> {
    return this.call('recorders.local.import', input, signal)
  }

  async recordingImportStatus(importRef: string, signal?: AbortSignal): Promise<PublicRecordingImportJob> {
    signal?.throwIfAborted()
    if (importRef.trim() === '') throw new TypeError('A recording import reference is required')
    await requireRecordingFileImport(this, signal)
    return this.call('recordings.import.status', { importRef }, signal)
  }

  async retryRecordingImport(importRef: string, expectedRevision: number, signal?: AbortSignal): Promise<PublicRecordingImportJob> {
    signal?.throwIfAborted()
    if (importRef.trim() === '' || !Number.isSafeInteger(expectedRevision) || expectedRevision <= 0) {
      throw new TypeError('A recording import reference and positive revision are required')
    }
    await requireRecordingFileImport(this, signal)
    return this.call('recordings.import.retry', { importRef, expectedRevision }, signal)
  }

  async recordingTranscriptVersions(dateStamp: number, options: Pick<ArkmeRecordingTranscriptPageOptions, 'cursor' | 'window' | 'source' | 'signal'> = {}): Promise<import('../../types.js').ArkmeRecordingTranscriptVersionPage> {
    if (!Number.isSafeInteger(dateStamp) || (options.window ? dateStamp < -26 * 3600_000 : !isRecordingLocalDateOnOrAfterMinimum(dateStamp))) throw new TypeError('A recording date timestamp is required')
    if ((await this.capabilities(options.signal)).features.recordingTranscriptVersions !== true) return { supported: false, versions: [], nextCursor: '' }
    return this.call('recordings.transcript.versions', {
      dateStamp, ...(options.source ? { source: options.source } : {}), ...(options.window ? { window: options.window } : {}), ...(options.cursor ? { cursor: options.cursor } : {}),
    }, options.signal)
  }

  async recordingTranscriptPage(dateStamp: number, options: ArkmeRecordingTranscriptPageOptions = {}): Promise<ArkmeRecordingTranscriptPage> {
    if (!Number.isSafeInteger(dateStamp) || (options.window ? dateStamp < -26 * 3600_000 : !isRecordingLocalDateOnOrAfterMinimum(dateStamp))) throw new TypeError('A recording date timestamp is required')
    const { features } = await this.capabilities(options.signal)
    if (features.recordingTranscriptPages !== true) throw new Error('当前 Provider 不支持录音分页读取')
    if (options.versionRef && features.recordingTranscriptVersions !== true) throw new Error('当前 Provider 不支持转写历史版本')
    if (options.originKeys && options.originKeys.length > 0 && features.recordingOriginTraceability !== true) {
      throw new Error('当前 Provider 不支持按录音设备来源筛选')
    }
    return await this.call<ArkmeRecordingTranscriptPage>('recordings.transcript.page', {
      dateStamp, ...(options.window === undefined ? {} : {window: options.window}), ...(options.source === undefined ? {} : { source: options.source }),
      ...(options.cursor === undefined ? {} : { cursor: options.cursor }),
      ...(options.versionRef ? { versionRef: options.versionRef } : {}),
      ...(options.originKeys && options.originKeys.length > 0 ? { originKeys: options.originKeys } : {}),
    }, options.signal)
  }

  async relatedRecordingEligibility(
    sourceRef: string,
    signal?: AbortSignal,
  ): Promise<ArkmeRelatedRecordingEligibility> {
    if (sourceRef.trim() === '') throw new TypeError('Arkme private-chat source reference must not be empty')
    return await this.call<ArkmeRelatedRecordingEligibility>(
      'related-recordings.eligibility', { sourceRef }, signal,
    )
  }

  async relatedRecordings(
    sourceRef: string,
    options: ArkmeRelatedRecordingPageOptions = {},
  ): Promise<ArkmeRelatedRecordingPage> {
    if (sourceRef.trim() === '') throw new TypeError('Arkme private-chat source reference must not be empty')
    return await this.call<ArkmeRelatedRecordingPage>('related-recordings.page', {
      sourceRef,
      ...(options.limit === undefined ? {} : { limit: options.limit }),
      ...(options.cursor === undefined ? {} : { cursor: options.cursor }),
      ...(options.monthKey === undefined ? {} : { monthKey: options.monthKey }),
      ...(options.timezoneOffsetMillis === undefined ? {} : { timezoneOffsetMillis: options.timezoneOffsetMillis }),
      ...(options.includeTimeIndex === undefined ? {} : { includeTimeIndex: options.includeTimeIndex }),
    }, options.signal)
  }
}

export type RecordingsCallsSdkMethods = Omit<RecordingsCallsSdkDomain, keyof ArkmeSdkCore>
