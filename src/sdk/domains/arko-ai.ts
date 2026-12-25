import { ArkmeClientError, ArkmeSdkCore, sdkScopedAccountSignal, sdkExportWithProgress } from '../core.js'
import type { ArkmeArkoLifecycleCommand, ArkmeArkoLifecycleResult, ArkmeArkoLifecycleSnapshot, ArkmeArkoDeletedPage } from '../../arko-lifecycle-contract.js'
import type { ArkmeArkoAskOptions, ArkmeArkoPendingTurn } from '../../arko-turn-contract.js'
import type { ArkmeArkoAskResult, ArkmeArkoModelCatalog, ArkmeArkoHistoryPage, ArkmeArkoRunStatus, ArkmeAiLetterPage, ArkmeAiLetterUnread } from '../../types.js'
import type { ArkmeArkoHistoryQuery, ArkmeArkoSearchQuery, ArkmeArkoMessagePage, ArkmeArkoSearchPage, ArkmeArkoContextQuery, ArkmeArkoContextWindow, ArkmeArkoExport, ArkmeArkoExportProgress } from '../../arko-history-contract.js'

async function requireArkoLifecycle(sdk: ArkmeSdkCore, signal?: AbortSignal): Promise<void> {
  if ((await sdk.capabilities(signal)).features.arkoLifecycleV1 !== true) throw new ArkmeClientError({ code: 'CAPABILITY_UNSUPPORTED', message: '当前 Provider 不支持消息删除与恢复，请升级', retryable: false })
}

async function requireArkoHistory(sdk: ArkmeSdkCore, signal?: AbortSignal): Promise<void> {
  if ((await sdk.capabilities(signal)).features.arkoHistoryReadsV1 !== true) throw new ArkmeClientError({ code: 'CAPABILITY_UNSUPPORTED', message: '当前 Provider 不支持 Arko 历史读取，请升级', retryable: false })
}

async function requireArkoTimeline(sdk: ArkmeSdkCore, signal?: AbortSignal) {
  if ((await sdk.capabilities(signal)).features.arkoInteractionTimelineV1 !== true) throw new ArkmeClientError({ code: 'CAPABILITY_UNSUPPORTED', message: '当前 Provider 不支持 Arko 互动时间线，请升级', retryable: false })
}

async function requireArkoImages(sdk: ArkmeSdkCore, signal?:AbortSignal):Promise<void> {
  if ((await sdk.capabilities(signal)).features.arkoImagesV1!==true) throw new Error('当前 Provider 不支持可靠 Arko 图文输入')
}

async function requireAccountModels(sdk: ArkmeSdkCore, signal?:AbortSignal){if((await sdk.capabilities(signal)).features.accountModelsV1!==true)throw new ArkmeClientError({code:'CAPABILITY_UNSUPPORTED',message:'当前 Provider 不支持账号模型，请升级',retryable:false})}

export class ArkoAiSdkDomain extends ArkmeSdkCore {
  async arkoLifecycle(messageRefs: readonly string[] = [], signal?: AbortSignal): Promise<ArkmeArkoLifecycleSnapshot> {
    await requireArkoLifecycle(this, signal)
    return this.call('arko.lifecycle.query', { messageRefs }, signal)
  }

  async arkoChangeLifecycle(command: ArkmeArkoLifecycleCommand, signal?: AbortSignal): Promise<ArkmeArkoLifecycleResult> {
    await requireArkoLifecycle(this, signal)
    return this.call('arko.lifecycle.change', { ...command }, signal)
  }

  async arkoRecentlyDeleted(cursor?: string, signal?: AbortSignal): Promise<ArkmeArkoDeletedPage> {
    await requireArkoLifecycle(this, signal)
    return this.call('arko.deleted', { ...(cursor ? { cursor } : {}) }, signal)
  }

  async arkoInteractions(query: import('../../arko-timeline-contract.js').ArkmeArkoInteractionQuery = {}, signal?: AbortSignal): Promise<import('../../arko-timeline-contract.js').ArkmeArkoInteractionPage> {
    await requireArkoTimeline(this, signal); return this.call('arko.interactions', { ...query }, signal)
  }

  async arkoInteractionOpen(interactionRef: string, signal?: AbortSignal): Promise<import('../../arko-timeline-contract.js').ArkmeArkoInteractionTarget> {
    await requireArkoTimeline(this, signal); return this.call('arko.interaction.open', { interactionRef }, signal)
  }

  async arkoTimelineCache(accountScope: string, value?: import('../../arko-timeline-contract.js').ArkmeArkoTimelineCache): Promise<import('../../arko-timeline-contract.js').ArkmeArkoTimelineCache | undefined> {
    await requireArkoTimeline(this); return (await this.call<import('../../arko-timeline-contract.js').ArkmeArkoTimelineCache | null>('arko.timeline.cache', { accountScope, ...(value ? { value } : {}) })) ?? undefined
  }

  async arkoMessages(query: ArkmeArkoHistoryQuery = {}, signal?: AbortSignal): Promise<ArkmeArkoMessagePage> {
    await requireArkoHistory(this, signal)
    return this.call('arko.messages', { ...query }, signal)
  }

  async arkoSearch(query: ArkmeArkoSearchQuery, signal?: AbortSignal): Promise<ArkmeArkoSearchPage> {
    await requireArkoHistory(this, signal)
    return this.call('arko.search', { ...query }, signal)
  }

  async arkoContext(query: ArkmeArkoContextQuery, signal?: AbortSignal): Promise<ArkmeArkoContextWindow> {
    await requireArkoHistory(this, signal)
    return this.call('arko.context', { ...query }, signal)
  }

  async arkoExport(signal?: AbortSignal, onProgress?: (progress: ArkmeArkoExportProgress) => void): Promise<ArkmeArkoExport> {
    await requireArkoHistory(this, signal)
    return sdkExportWithProgress<ArkmeArkoExport>(this, 'arko.export', {}, signal, onProgress)
  }

  async arkoModels(signal?:AbortSignal):Promise<ArkmeArkoModelCatalog> {
    await requireArkoImages(this, signal);return this.call('arko.models',{},signal)
  }

  /** Explicit human instruction. Images are owned staged file refs, never paths or URLs. */
  async arkoAsk(text:string,options:ArkmeArkoAskOptions={},signal?:AbortSignal):Promise<ArkmeArkoAskResult> {
    await requireArkoImages(this, signal);return this.call('arko.ask',{text,...options},signal)
  }

  async arkoPendingTurns(signal?:AbortSignal):Promise<ArkmeArkoPendingTurn[]> {
    await requireArkoImages(this, signal);return this.call('arko.pending.read',{},signal)
  }

  async arkoResumeTurn(clientTurnUid:string,signal?:AbortSignal):Promise<ArkmeArkoAskResult> {
    const turn=(await this.arkoPendingTurns(signal)).find(turn=>turn.clientTurnUid===clientTurnUid)
    if (!turn) throw new Error('待确认 Arko 消息不存在或账号已切换')
    return this.arkoAsk(turn.text,{sessionId:turn.sessionId,clientTurnUid:turn.clientTurnUid,expectedUserId:turn.userId,
      ...(turn.images ? {imageFileRefs:turn.images.map(file=>file.fileRef)} : {}),
      ...(turn.inputFile ? {inputFileRef:turn.inputFile.fileRef} : {}),
      ...(turn.modelRouteKey ? {modelRouteKey:turn.modelRouteKey} : {}),
      ...(turn.replyToRunUid ? {replyToRunUid:turn.replyToRunUid,replyToAssistantMsgId:turn.replyToAssistantMsgId!} : {})},signal)
  }

  async arkoHistory(limit=50,offset=0,signal?:AbortSignal):Promise<ArkmeArkoHistoryPage> {
    await requireArkoImages(this, signal);return this.call('arko.history',{limit,offset},signal)
  }

  async arkoRunStatus(sessionId:number,runUid:string,signal?:AbortSignal):Promise<ArkmeArkoRunStatus> {
    await requireArkoImages(this, signal);return this.call('arko.run.status',{sessionId,runUid},signal)
  }

  /** Read AI letters for the current account. */
  async aiLetters(options: {
    periodType?: number
    cursorStartAt?: number
    limit?: number
    signal?: AbortSignal
  } = {}): Promise<ArkmeAiLetterPage> {
    return await this.call<ArkmeAiLetterPage>('ai-letter.list', {
      ...(options.periodType === undefined ? {} : { periodType: options.periodType }),
      ...(options.cursorStartAt === undefined ? {} : { cursorStartAt: options.cursorStartAt }),
      ...(options.limit === undefined ? {} : { limit: options.limit }),
    }, options.signal)
  }

  /** Read the AI letter unread badge and latest unread item. */
  async aiLetterUnread(signal?: AbortSignal): Promise<ArkmeAiLetterUnread> {
    return await this.call<ArkmeAiLetterUnread>('ai-letter.unread', undefined, signal)
  }

  /** Mark AI letters read. */
  async markAiLettersRead(letterIds: readonly string[], signal?: AbortSignal): Promise<ArkmeAiLetterUnread> {
    const ids = [...new Set(letterIds.map(value => value.trim()).filter(value => value !== ''))].slice(0, 50)
    return await this.call<ArkmeAiLetterUnread>('ai-letter.mark-read', { letterIds: ids }, signal)
  }

  async accountModels(expectedAccountScope:string,signal?:AbortSignal):Promise<import('../../account-models.js').AccountModelSettings>{signal=sdkScopedAccountSignal(this, signal);await requireAccountModels(this, signal);return this.call('models.account.query',{expectedAccountScope},signal)}

  async saveAccountModel(expectedAccountScope:string,input:import('../../account-models.js').AccountModelSave,signal?:AbortSignal):Promise<import('../../account-models.js').AccountModelSettings>{signal=sdkScopedAccountSignal(this, signal);await requireAccountModels(this, signal);return this.call('models.account.save',{expectedAccountScope,input},signal)}

  async accountModelPreferences(expectedAccountScope:string,revision:number,preferences:import('../../account-models.js').AccountModelPreferences,signal?:AbortSignal):Promise<import('../../account-models.js').AccountModelSettings>{signal=sdkScopedAccountSignal(this, signal);await requireAccountModels(this, signal);return this.call('models.preferences.save',{expectedAccountScope,revision,preferences},signal)}

  async disableAccountModel(expectedAccountScope:string,revision:number,uid:string,disabled:boolean,signal?:AbortSignal):Promise<import('../../account-models.js').AccountModelSettings>{signal=sdkScopedAccountSignal(this, signal);await requireAccountModels(this, signal);return this.call('models.account.disable',{expectedAccountScope,revision,uid,disabled},signal)}

  async accountModelUsage(expectedAccountScope:string,query:import('../../account-models.js').ModelUsageQuery,signal?:AbortSignal):Promise<import('../../account-models.js').ModelUsagePage>{signal=sdkScopedAccountSignal(this, signal);await requireAccountModels(this, signal);return this.call('models.usage.query',{expectedAccountScope,query},signal)}

  async modelDirectory(expectedAccountScope: string, signal?: AbortSignal, options?: { officialOnly?: boolean }): Promise<import('../../model-directory.js').UnifiedModelCatalog> {
    return this.call('models.directory', { expectedAccountScope, ...(options?.officialOnly === true ? { officialOnly: true } : {}) }, signal)
  }

  async modelHubCatalog(expectedAccountScope: string, signal?: AbortSignal): Promise<import('../../model-hub.js').CatalogQueryResponse> {
    return this.call('models.hub.catalog', { expectedAccountScope }, sdkScopedAccountSignal(this, signal))
  }

  async saveModelHubPlatform(expectedAccountScope: string, input: import('../../model-hub.js').ModelHubPlatformSaveRequest, signal?: AbortSignal): Promise<import('../../model-hub.js').CatalogQueryResponse> {
    return this.call('models.hub.platform.save', { expectedAccountScope, input }, sdkScopedAccountSignal(this, signal))
  }

  async testModelHubPlatform(expectedAccountScope: string, input: import('../../model-hub.js').ModelHubPlatformTestRequest, signal?: AbortSignal): Promise<import('../../model-hub.js').ModelHubPlatformTestResponse> {
    return this.call('models.hub.platform.test', { expectedAccountScope, input }, sdkScopedAccountSignal(this, signal))
  }

  async identifyModelHubKey(expectedAccountScope: string, input: import('../../model-hub.js').ModelHubIdentifyKeyRequest, signal?: AbortSignal): Promise<import('../../model-hub.js').ModelHubIdentifyKeyResponse> {
    return this.call('models.hub.platform.identifyKey', { expectedAccountScope, input }, sdkScopedAccountSignal(this, signal))
  }

  async deleteModelHubPlatform(expectedAccountScope: string, input: import('../../model-hub.js').ModelHubPlatformDeleteRequest, signal?: AbortSignal): Promise<import('../../model-hub.js').CatalogQueryResponse> {
    return this.call('models.hub.platform.delete', { expectedAccountScope, input }, sdkScopedAccountSignal(this, signal))
  }

  async saveModelHubCustomModel(expectedAccountScope: string, input: import('../../model-hub.js').ModelHubCustomModelSaveRequest, signal?: AbortSignal): Promise<import('../../model-hub.js').CatalogQueryResponse> {
    return this.call('models.hub.custom.save', { expectedAccountScope, input }, sdkScopedAccountSignal(this, signal))
  }

  async deleteModelHubCustomModel(expectedAccountScope: string, input: import('../../model-hub.js').ModelHubCustomModelDeleteRequest, signal?: AbortSignal): Promise<import('../../model-hub.js').CatalogQueryResponse> {
    return this.call('models.hub.custom.delete', { expectedAccountScope, input }, sdkScopedAccountSignal(this, signal))
  }

  async saveModelHubPreferences(expectedAccountScope: string, input: import('../../model-hub.js').ModelHubPreferencesSaveRequest, signal?: AbortSignal): Promise<import('../../model-hub.js').CatalogQueryResponse> {
    return this.call('models.hub.preferences.save', { expectedAccountScope, input }, sdkScopedAccountSignal(this, signal))
  }

  async applyModelHubMigration(expectedAccountScope: string, input: import('../../model-hub.js').ModelHubMigrationApplyRequest, signal?: AbortSignal): Promise<import('../../model-hub.js').CatalogQueryResponse> {
    return this.call('models.hub.migration.apply', { expectedAccountScope, input }, sdkScopedAccountSignal(this, signal))
  }

  async executeModelHubMedia(input: import('../../model-hub.js').ModelHubMediaExecuteRequest, expectedAccountScope?: string, signal?: AbortSignal): Promise<import('../../model-hub.js').ModelHubMediaExecuteResponse> {
    return this.call('models.hub.media.execute', { ...(expectedAccountScope ? { expectedAccountScope } : {}), input }, sdkScopedAccountSignal(this, signal))
  }

  async queryModelHubMediaJobs(input: import('../../model-hub.js').ModelHubMediaJobsQueryRequest, expectedAccountScope?: string, signal?: AbortSignal): Promise<import('../../model-hub.js').ModelHubMediaJobsQueryResponse> {
    return this.call('models.hub.media.jobs', { ...(expectedAccountScope ? { expectedAccountScope } : {}), input }, sdkScopedAccountSignal(this, signal))
  }

  async cancelModelHubMediaJob(input: import('../../model-hub.js').ModelHubMediaJobCancelRequest, expectedAccountScope?: string, signal?: AbortSignal): Promise<import('../../model-hub.js').ModelHubMediaJobCancelResponse> {
    return this.call('models.hub.media.cancel', { ...(expectedAccountScope ? { expectedAccountScope } : {}), input }, sdkScopedAccountSignal(this, signal))
  }

  async modelHubArkoCapabilities(expectedAccountScope?: string, signal?: AbortSignal): Promise<import('../../model-hub.js').ModelHubArkoCapabilitiesResponse> {
    return this.call('models.hub.arkoCapabilities', { ...(expectedAccountScope ? { expectedAccountScope } : {}) }, sdkScopedAccountSignal(this, signal))
  }
}

export type ArkoAiSdkMethods = Omit<ArkoAiSdkDomain, keyof ArkmeSdkCore>
