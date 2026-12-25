import { ArkmeClientError, ArkmeSdkCore, getSdkInternals, sdkScopedAccountSignal, sdkExportWithProgress } from '../core.js'
import type { ArkmeRecordReeditPrepareInput, ArkmeRecordReeditEditorSnapshot, ArkmeRecordReeditSubmissionView } from '../../record-reedit-contract.js'
import type { ArkmeRecordExportOptions, ArkmeRecordExport, ArkmeRecordExportProgress, ArkmeExportPreflight, ArkmeExportSelection, ArkmeRangeExportPreview } from '../../data-management.js'
import type { RecordManifestImportCancelResult, RecordManifestImportCapabilities, RecordManifestImportPreparedPlan, RecordManifestImportRunResult, RecordManifestImportStatus, RecordManifestPrepareTextInput, RecordManifestRunSdkInput } from '../../record-manifest-import-contract.js'
import type { ArkmeArchivePage, ArkmeArchiveState, ArkmeArchiveSetInput, ArkmeArchiveSetResult, ArkmeArchivedRecordPage, ArkmeArchivedRecordTopic, ArkmeRecordArchiveResult, ArkmeRecordArchiveState } from '../../archive-contract.js'
import type { ArkmeCachedSnapshot, ArkmeCreateTextResult, ArkmeLongArticleDetail, ArkmeLongArticlePublishInput, ArkmeLongArticleUpdateInput, ArkmeLongArticleDraft, ArkmePendingWrite, ArkmeRecordSearchResult, ArkmeRecordTagList, ArkmeSourceSendResult, ArkmeTimelineCursor } from '../../types.js'

async function requireArchiveCapability(sdk: ArkmeSdkCore, signal?: AbortSignal): Promise<void> {
  if ((await sdk.capabilities(signal)).features.entityArchive !== true) throw new Error('当前 Provider 不支持归档管理')
}

async function requireRecordReedit(sdk: ArkmeSdkCore, signal?: AbortSignal): Promise<void> {
  if ((await sdk.capabilities(signal)).features.recordReeditTimeOrderedV1 !== true) throw new ArkmeClientError({ code: 'CAPABILITY_UNSUPPORTED', message: '当前 Provider 不支持按完成时间编辑，请升级', retryable: false })
}

export class RecordsSdkDomain extends ArkmeSdkCore {
  async recordExportPreflight(expectedAccountScope: string, signal?: AbortSignal): Promise<ArkmeExportPreflight> {
    signal = AbortSignal.any([getSdkInternals(this).requestLifetime.signal, ...(signal ? [signal] : [])])
    if ((await this.capabilities(signal)).features.recordExportV1 !== true) throw new ArkmeClientError({ code: 'CAPABILITY_UNSUPPORTED', message: '当前版本不支持完整导出，请升级', retryable: false })
    return this.call('data.export.preflight', { expectedAccountScope }, signal)
  }

  async exportRecords(options: ArkmeRecordExportOptions, signal?: AbortSignal, onProgress?: (value: ArkmeRecordExportProgress) => void): Promise<ArkmeRecordExport> {
    const scoped = AbortSignal.any([getSdkInternals(this).requestLifetime.signal, ...(signal ? [signal] : [])])
    if ((await this.capabilities(scoped)).features.recordExportV1 !== true) throw new ArkmeClientError({ code: 'CAPABILITY_UNSUPPORTED', message: '当前版本不支持完整导出，请升级', retryable: false })
    const result = await sdkExportWithProgress<ArkmeRecordExport>(this, 'data.export', { ...options }, scoped, onProgress)
    if (result.accountScope !== options.expectedAccountScope || typeof result.quotaFinalized !== 'boolean') throw new ArkmeClientError({ code: 'local-response-invalid', message: '导出响应无效', retryable: false })
    if(options.destinationRef && (result.kind!=='directory'||result.directoryRef!==options.destinationRef||!Number.isSafeInteger(result.count)||result.count<0))throw new ArkmeClientError({code:'local-response-invalid',message:'目录导出响应无效',retryable:false})
    return result
  }

  async pickRecordExportDirectory(expectedAccountScope:string,signal?:AbortSignal):Promise<{accountScope:string;canceled:boolean;destinationRef?:string;displayName?:string;displayPath?:string}>{
    const value=await this.call<{accountScope:string;canceled:boolean;destinationRef?:string;displayName?:string;displayPath?:string}>('data.export.directory.pick',{expectedAccountScope},signal)
    if(value.accountScope!==expectedAccountScope||typeof value.canceled!=='boolean')throw new ArkmeClientError({code:'local-response-invalid',message:'目录选择响应无效',retryable:false})
    return value
  }

  async openRecordExportDirectory(expectedAccountScope:string,destinationRef:string,signal?:AbortSignal){return this.call('data.export.directory.open',{expectedAccountScope,destinationRef},signal)}

  async previewRecordExport(expectedAccountScope: string, selection: ArkmeExportSelection, orderKind: 1 | 2, signal?: AbortSignal, destinationRef?:string, options?: { directory?: boolean; refresh?: boolean }): Promise<ArkmeRangeExportPreview> {
    const scoped = AbortSignal.any([getSdkInternals(this).requestLifetime.signal, ...(signal ? [signal] : [])])
    const result = await this.call<ArkmeRangeExportPreview>('data.export.range.preview', { expectedAccountScope, selection, orderKind, ...(destinationRef?{destinationRef}:{}), directory: options?.directory, refresh: options?.refresh }, scoped)
    if (result.accountScope !== expectedAccountScope || result.supported !== true) throw new ArkmeClientError({ code: 'local-response-invalid', message: '导出范围响应无效', retryable: false })
    return result
  }

  async confirmRecordExportSaved(expectedAccountScope: string, confirmationRef: string, signal?: AbortSignal): Promise<{ accountScope: string; chainVersion: number; savedAtMillis: number }> {
    signal = AbortSignal.any([getSdkInternals(this).requestLifetime.signal, ...(signal ? [signal] : [])])
    const result = await this.call<{ accountScope: string; chainVersion: number; savedAtMillis: number }>('data.export.saved', { expectedAccountScope, confirmationRef, confirmed: true }, signal)
    if (result.accountScope !== expectedAccountScope) throw new ArkmeClientError({ code: 'local-response-invalid', message: '保存确认响应无效', retryable: false })
    return result
  }

  /** List effective archives, including topics covered by an ancestor. */
  async listArchives(cursor?: string, signal?: AbortSignal): Promise<ArkmeArchivePage> {
    await requireArchiveCapability(this, signal)
    return this.call('archives.list', { ...(cursor === undefined ? {} : { cursor }) }, signal)
  }

  async getArchiveStates(sourceRefs: readonly string[], signal?: AbortSignal): Promise<ArkmeArchiveState[]> {
    await requireArchiveCapability(this, signal)
    return this.call('archives.state', { sourceRefs }, signal)
  }

  async setArchiveState(input: ArkmeArchiveSetInput, signal?: AbortSignal): Promise<ArkmeArchiveSetResult> {
    await requireArchiveCapability(this, signal)
    if (!Number.isSafeInteger(input.expectedRevision) || input.expectedRevision < 0 || typeof input.selfArchived !== 'boolean') throw new TypeError('Invalid archive precondition')
    return this.call('archives.set', { ...input }, signal)
  }

  async archiveRecord(sourceRef: string, messageActionRef: string, signal?: AbortSignal): Promise<ArkmeRecordArchiveResult> {
    await requireArchiveCapability(this, signal)
    if (sourceRef.trim() === '' || messageActionRef.trim() === '') throw new TypeError('Invalid record archive target')
    return this.call('archives.records.archive', { sourceRef, messageActionRef }, signal)
  }

  async unarchiveRecord(sourceRef: string, messageActionRef: string, expectedRevision: number, signal?: AbortSignal): Promise<ArkmeRecordArchiveState> {
    await requireArchiveCapability(this, signal)
    if (sourceRef.trim() === '' || messageActionRef.trim() === '' || !Number.isSafeInteger(expectedRevision) || expectedRevision < 0) {
      throw new TypeError('Invalid record unarchive precondition')
    }
    return this.call('archives.records.unarchive', { sourceRef, messageActionRef, expectedRevision }, signal)
  }

  async listArchivedRecordTopics(signal?: AbortSignal): Promise<ArkmeArchivedRecordTopic[]> {
    await requireArchiveCapability(this, signal)
    return this.call('archives.records.topics', {}, signal)
  }

  async listArchivedTopicRecords(
    sourceRef: string,
    options: { cursor?: ArkmeTimelineCursor; limit?: number; signal?: AbortSignal } = {},
  ): Promise<ArkmeArchivedRecordPage> {
    await requireArchiveCapability(this, options.signal)
    if (sourceRef.trim() === '') throw new TypeError('Arkme topic source reference must not be empty')
    return this.call('archives.records.page', {
      sourceRef,
      ...(options.limit === undefined ? {} : { limit: options.limit }),
      ...(options.cursor === undefined ? {} : { cursor: options.cursor }),
    }, options.signal)
  }

  async listArchivedRecordUids(signal?: AbortSignal): Promise<string[]> {
    await requireArchiveCapability(this, signal)
    return this.call('archives.records.uids', {}, signal)
  }

  /** Read or explicitly set the existing topic home preference. */
  async topicHomeVisibility(sourceRef: string, showInHome?: boolean, signal?: AbortSignal): Promise<{ showInHome: boolean }> {
    if (sourceRef.trim() === '') throw new TypeError('Arkme topic source reference must not be empty')
    return await this.call('topic.home-visibility', {
      sourceRef, ...(showInHome === undefined ? {} : { showInHome }),
    }, signal)
  }

  async longArticleDetail(sourceRef: string, itemUid: string, signal?: AbortSignal): Promise<ArkmeLongArticleDetail> {
    if (sourceRef.trim() === '' || itemUid.trim() === '') throw new TypeError('Arkme source and article references must not be empty')
    return await this.call<ArkmeLongArticleDetail>('source.long-article.detail', { sourceRef, itemUid }, signal)
  }

  async publishLongArticle(sourceRef: string, input: import('../../types.js').ArkmeLongArticlePublishInput, signal?: AbortSignal): Promise<ArkmeSourceSendResult> {
    return await this.call<ArkmeSourceSendResult>('source.long-article.publish', { sourceRef, ...input }, signal)
  }

  async updateLongArticle(
    sourceRef: string,
    itemUid: string,
    input: import('../../types.js').ArkmeLongArticleUpdateInput,
    signal?: AbortSignal,
  ): Promise<ArkmeLongArticleDetail> {
    if (sourceRef.trim() === '' || itemUid.trim() === '') throw new TypeError('Arkme source and article references must not be empty')
    return await this.call<ArkmeLongArticleDetail>('source.long-article.update', { sourceRef, itemUid, ...input }, signal)
  }

  async longArticleDraft(
    sourceRef: string,
    itemUid?: string,
    signal?: AbortSignal,
    draftScope?: string,
  ): Promise<ArkmeLongArticleDraft | undefined> {
    return await this.call<ArkmeLongArticleDraft | undefined>('source.long-article.draft.get', {
      sourceRef, ...(itemUid === undefined ? {} : { itemUid }), ...(draftScope === undefined ? {} : { draftScope }),
    }, signal)
  }

  async saveLongArticleDraft(draft: Omit<ArkmeLongArticleDraft, 'updatedAtMillis'>, signal?: AbortSignal): Promise<void> {
    if (draft.sourceRef.trim() === '') throw new TypeError('Arkme source reference must not be empty')
    await this.call<void>('source.long-article.draft.put', draft, signal)
  }

  async deleteLongArticleDraft(sourceRef: string, itemUid?: string, signal?: AbortSignal, draftScope?: string): Promise<void> {
    if (sourceRef.trim() === '') throw new TypeError('Arkme source reference must not be empty')
    await this.call<void>('source.long-article.draft.delete', {
      sourceRef, ...(itemUid === undefined ? {} : { itemUid }), ...(draftScope === undefined ? {} : { draftScope }),
    }, signal)
  }

  /** Browse authorized articles by actual sharing direction. Unsupported servers fail explicitly. */
  async listArticles(options: { scope?: import('../../types.js').ArkmeLongArticleBrowseScope; limit?: number; cursor?: string; signal?: AbortSignal } = {}): Promise<import('../../types.js').ArkmeRecordSearchResult> {
    const scope = options.scope ?? 'recent'
    if (!['recent', 'shared_by_me', 'shared_with_me'].includes(scope)) throw new TypeError('Invalid article scope')
    if ((await this.capabilities(options.signal)).features.articleLibraryV1 !== true) throw new Error('Unsupported Arkme article library contract')
    const result = await this.call<import('../../types.js').ArkmeRecordSearchResult>('articles.list', { scope, limit: options.limit ?? 30, ...(options.cursor ? { cursor: options.cursor } : {}) }, options.signal)
    if (scope !== 'recent' && result.appliedArticleScope !== scope) throw new Error('Unsupported Arkme article sharing contract')
    return result
  }

  async snapshot(options: { refresh?: boolean; signal?: AbortSignal } = {}): Promise<ArkmeCachedSnapshot> {
    return await this.call<ArkmeCachedSnapshot>(
      options.refresh === true ? 'records.refresh' : 'records.cache',
      undefined,
      options.signal,
    )
  }

  async recordReeditDetail(sourceRef: string, itemUid: string, signal?: AbortSignal): Promise<ArkmeRecordReeditEditorSnapshot> {
    signal = sdkScopedAccountSignal(this, signal); await requireRecordReedit(this, signal)
    return await this.call('source.record-reedit.detail', { sourceRef, itemUid }, signal)
  }

  async submitRecordReedit(input: Omit<ArkmeRecordReeditPrepareInput, 'expectedVersion'>, signal?: AbortSignal): Promise<ArkmeRecordReeditSubmissionView> {
    signal = sdkScopedAccountSignal(this, signal); await requireRecordReedit(this, signal)
    return await this.call('source.record-reedit.submit', input, signal)
  }

  async recordReeditSubmissions(sourceRef: string, signal?: AbortSignal): Promise<ArkmeRecordReeditSubmissionView[]> {
    signal = sdkScopedAccountSignal(this, signal); await requireRecordReedit(this, signal)
    return await this.call('source.record-reedit.submissions', { sourceRef }, signal)
  }

  async resumeRecordReeditSubmissions(sourceRef: string, reconcile = false, signal?: AbortSignal): Promise<void> {
    signal = sdkScopedAccountSignal(this, signal); await requireRecordReedit(this, signal)
    await this.call('source.record-reedit.resume', { sourceRef, reconcile }, signal)
  }

  async recordEditHistory(sourceRef: string, messageActionRef: string, cursorVersion = 0, signal?: AbortSignal): Promise<import('../../record-edit-history.js').ArkmeRecordEditHistoryPage> {
    const scoped = AbortSignal.any([getSdkInternals(this).requestLifetime.signal, ...(signal ? [signal] : [])])
    scoped.throwIfAborted()
    if ((await this.capabilities(scoped)).features.recordEditHistoryV1 !== true) throw new ArkmeClientError({ code: 'CAPABILITY_UNSUPPORTED', message: '当前 Provider 不支持编辑历史，请升级', retryable: false })
    scoped.throwIfAborted()
    const result = await this.call<import('../../record-edit-history.js').ArkmeRecordEditHistoryPage>('source.record-edit-history', { sourceRef, messageActionRef, cursorVersion }, scoped)
    scoped.throwIfAborted()
    return result
  }

  async recordRevisionSnapshot(sourceRef: string, messageActionRef: string, revisionUid: string, signal?: AbortSignal): Promise<import('../../record-edit-history.js').ArkmeRecordRevisionSnapshot> {
    const scoped = AbortSignal.any([getSdkInternals(this).requestLifetime.signal, ...(signal ? [signal] : [])])
    scoped.throwIfAborted()
    if ((await this.capabilities(scoped)).features.recordEditHistoryV1 !== true) throw new ArkmeClientError({ code: 'CAPABILITY_UNSUPPORTED', message: '当前 Provider 不支持编辑快照，请升级', retryable: false })
    scoped.throwIfAborted()
    const result = await this.call<import('../../record-edit-history.js').ArkmeRecordRevisionSnapshot>('source.record-revision-snapshot', { sourceRef, messageActionRef, revisionUid }, scoped)
    scoped.throwIfAborted()
    return result
  }

  async createText(
    textContent: string,
    options: { recordUid?: string; textFormat?: 'plain' | 'markdown'; signal?: AbortSignal } = {},
  ): Promise<ArkmeCreateTextResult> {
    if (options.textFormat !== undefined && options.textFormat !== 'plain' && options.textFormat !== 'markdown') {
      throw new TypeError('Invalid Arkme textFormat')
    }
    if (options.textFormat === 'markdown') {
      const scoped = AbortSignal.any([getSdkInternals(this).requestLifetime.signal, ...(options.signal ? [options.signal] : [])])
      scoped.throwIfAborted()
      if ((await this.capabilities(scoped)).features.markdownTextSendV1 !== true) {
        throw new ArkmeClientError({
          code: 'CAPABILITY_UNSUPPORTED',
          message: '当前 Provider 不支持 Markdown 快记写入，请升级或开启 Markdown 能力',
          retryable: false,
        })
      }
      scoped.throwIfAborted()
    }
    return await this.call<ArkmeCreateTextResult>('records.create', {
      recordUid: options.recordUid ?? crypto.randomUUID(),
      textContent,
      ...(options.textFormat === undefined ? {} : { textFormat: options.textFormat }),
    }, options.signal)
  }

  async recordManifestImportCapabilities(signal?: AbortSignal): Promise<RecordManifestImportCapabilities | null> {
    const isCapabilities = (value: unknown): value is RecordManifestImportCapabilities =>
      value !== null
      && typeof value === 'object'
      && !Array.isArray(value)
      && typeof (value as Record<string, unknown>).version === 'number'
      && typeof (value as Record<string, unknown>).maxItems === 'number'
    const caps = await this.capabilities(signal)
    if (isCapabilities(caps.features.recordManifestImport)) {
      return caps.features.recordManifestImport
    }
    try {
      const probed = await this.call<unknown>('records.import-manifest.capabilities', undefined, signal)
      return isCapabilities(probed) ? probed : null
    } catch (error) {
      if (error instanceof ArkmeClientError) {
        const code = error.body?.code
        if (code === 'operation-unknown' || code === 'unsupported-operation' || code === 'record-manifest-import-unsupported') {
          return null
        }
      }
      throw error
    }
  }

  async prepareRecordManifestImport(
    input: RecordManifestPrepareTextInput,
    signal?: AbortSignal,
  ): Promise<RecordManifestImportPreparedPlan> {
    const caps = await this.recordManifestImportCapabilities(signal)
    if (caps === null || caps.version !== 1) {
      throw new ArkmeClientError({
        code: 'record-manifest-import-unsupported',
        message: '当前 Arkme 宿主版本不支持批量清单导入，请升级插件',
        retryable: false,
      })
    }
    const params: Record<string, unknown> = {
      importBatchId: input.importBatchId,
      ...(input.manifestJsonl === undefined ? {} : { manifestJsonl: input.manifestJsonl }),
      ...(input.items === undefined ? {} : { items: input.items }),
      ...(input.manifestLabel === undefined ? {} : { manifestLabel: input.manifestLabel }),
      ...(input.defaultTargetSourceRef === undefined ? {} : { defaultTargetSourceRef: input.defaultTargetSourceRef }),
      ...(input.expectedAccountScope === undefined ? {} : { expectedAccountScope: input.expectedAccountScope }),
    }
    const maxHttpRequestBytes = caps.maxHttpRequestBytes ?? 16 * 1024 * 1024
    const encodedBytes = new TextEncoder().encode(JSON.stringify({
      operation: 'records.import-manifest.prepare',
      params,
    })).byteLength
    if (encodedBytes > maxHttpRequestBytes) {
      throw new ArkmeClientError({
        code: 'record-manifest-http-request-too-large',
        message: `SDK 请求体（${String(encodedBytes)} 字节）超出 Host HTTP 单次上限（${String(maxHttpRequestBytes)} 字节），请拆分批次后重试`,
        retryable: false,
      })
    }
    return await this.call<RecordManifestImportPreparedPlan>('records.import-manifest.prepare', params, signal)
  }

  async runRecordManifestImport(
    input: RecordManifestRunSdkInput,
    signal?: AbortSignal,
  ): Promise<RecordManifestImportRunResult> {
    if (input.confirmed !== true) {
      throw new ArkmeClientError({
        code: 'confirmation-required',
        message: '批量导入需要显式确认（confirmed=true）',
        retryable: false,
      })
    }
    return await this.call<RecordManifestImportRunResult>('records.import-manifest.run', {
      planRef: input.planRef,
      expectedAccountScope: input.expectedAccountScope,
      confirmed: true,
    }, signal)
  }

  async recordManifestImportStatus(
    importBatchId: string,
    signal?: AbortSignal,
  ): Promise<RecordManifestImportStatus> {
    return await this.call<RecordManifestImportStatus>('records.import-manifest.status', { importBatchId }, signal)
  }

  async cancelRecordManifestImport(
    importBatchId: string,
    signal?: AbortSignal,
  ): Promise<RecordManifestImportCancelResult> {
    return await this.call<RecordManifestImportCancelResult>('records.import-manifest.cancel', { importBatchId }, signal)
  }

  async discardRecordManifestImportPlan(
    planRef: string,
    expectedAccountScope: string,
    signal?: AbortSignal,
  ): Promise<{ discarded: boolean }> {
    return await this.call<{ discarded: boolean }>('records.import-manifest.discard', {
      planRef,
      expectedAccountScope,
    }, signal)
  }

  async tags(options: { limit?: number; query?: string; cursor?: string; signal?: AbortSignal } = {}): Promise<ArkmeRecordTagList> {
    return await this.call<ArkmeRecordTagList>('records.tags.list', {
      limit: options.limit ?? 100,
      ...(options.query === undefined ? {} : { query: options.query }),
      ...(options.cursor === undefined ? {} : { cursor: options.cursor }),
    }, options.signal)
  }

  async tagRecords(normalizedTag: string, options: {
    limit?: number
    cursorSendAt?: number
    cursorRecordUid?: string
    signal?: AbortSignal
  } = {}): Promise<ArkmeRecordSearchResult> {
    return await this.call<ArkmeRecordSearchResult>('records.tags.query', {
      normalizedTag,
      limit: options.limit ?? 50,
      ...(options.cursorSendAt === undefined ? {} : { cursorSendAt: options.cursorSendAt }),
      ...(options.cursorRecordUid?.trim() ? { cursorRecordUid: options.cursorRecordUid.trim() } : {}),
    }, options.signal)
  }

  async outbox(signal?: AbortSignal): Promise<ArkmePendingWrite[]> {
    return await this.call<ArkmePendingWrite[]>('records.outbox', undefined, signal)
  }

  async retry(recordUid: string, signal?: AbortSignal): Promise<ArkmeCreateTextResult> {
    return await this.call<ArkmeCreateTextResult>('records.retry', { recordUid }, signal)
  }
}

export type RecordsSdkMethods = Omit<RecordsSdkDomain, keyof ArkmeSdkCore>
