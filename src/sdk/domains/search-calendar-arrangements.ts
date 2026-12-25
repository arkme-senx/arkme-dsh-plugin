import { ArkmeClientError, ArkmeSdkCore, getSdkInternals } from '../core.js'
import type { ArkmeSearchOptions, ArkmeImageListOptions, ArkmeSubscribeOptions } from '../core.js'
import type { DayReviewQuery, DayReviewMonthQuery, DayReviewMonthStatus, DayReviewCreateInput, DayReviewState, DayReviewResult, DayReviewEvidenceQuery, DayReviewOriginalEvidence } from '../../calendar-day-review.js'
import type { ArkmeArrangementReorderInput, ArkmeArrangementReorderResult, ArkmeArrangementDetail, ArkmeArrangementListStatus, ArkmeArrangementMutationIntent, ArkmeArrangementMutationResult, ArkmeArrangementPage, ArkmeRecordingArrangementQuery, ArkmeRecordingArrangementPage, ArkmeArrangementReminderPage, ArkmeArrangementReminderSummary, ArkmeArrangementReminderToggleResult, ArkmeArrangementReminderWriteResult, ArkmeCalendarBucketPage, ArkmeCalendarDayRecordPage, ArkmeCalendarRecordCursor, ArkmeCachedQueryResult, ArkmeImageSearchResult, ArkmeRecordSearchResult, ArkmePluginErrorBody } from '../../types.js'

/** Read a device-location fact using a short-lived capability from the personal calendar. */
/** Call synchronously from a human click; the Host confirms the frozen intent. */
async function confirmDayReview(sdk: ArkmeSdkCore, action: 'create' | 'resume' | 'reconcile', input: Record<string, unknown>, signal?: AbortSignal): Promise<DayReviewState> {
  signal?.throwIfAborted()
  if (typeof window === 'undefined' || globalThis.navigator?.userActivation?.isActive !== true) throw new ArkmeClientError({ code: 'day-review-human-required', message: '请通过当前的人类点击发起生成', retryable: false })
  const id = crypto.randomUUID(), url = new URL(getSdkInternals(sdk).route, window.location.href)
  url.searchParams.set('dayReviewConfirmation', id)
  url.searchParams.set('intent', JSON.stringify(input))
  url.searchParams.set('action', action)
  if (typeof document !== 'undefined') url.searchParams.set('theme', document.body?.hasAttribute('data-ds-dark-theme') ? 'dark' : 'light')
  if (!window.open(url.href, '_blank')) throw new ArkmeClientError({ code: 'day-review-human-required', message: '确认页未打开，本次操作尚未提交。请允许弹窗，或更新桌面客户端后重试。', retryable: false })
  if ((await sdk.capabilities(signal)).features.calendarDayReviewHumanConfirmation !== true) throw new Error('当前 Provider 不支持日回顾宿主确认，请升级；仍可读取已有结果')
  const deadline = Date.now() + 5 * 60_000, initialDeadline = Date.now() + 15_000
  while (Date.now() < deadline) {
    signal?.throwIfAborted()
    await new Promise<void>((resolve, reject) => {
      const done = () => { signal?.removeEventListener('abort', abort); resolve() }
      const timer = setTimeout(done, 1000)
      ;(timer as { unref?: () => void }).unref?.()
      const abort = () => { clearTimeout(timer); signal?.removeEventListener('abort', abort); reject(signal?.reason ?? new Error('已取消等待')) }
      signal?.addEventListener('abort', abort, { once: true })
    })
    let status: { status: string; result?: DayReviewState; message?: string; error?: ArkmePluginErrorBody }
    try { status = await sdk.call('calendar.day-review.confirmation', { confirmationId: id }, signal) }
    catch (error) { if (error instanceof ArkmeClientError && error.body.code === 'day-review-human-required' && Date.now() < initialDeadline) continue; throw error }
    if (status.status === 'ready' && status.result) return status.result
    if (status.status === 'failed') throw status.error ? new ArkmeClientError(status.error) : new Error(status.message ?? '提交未确认，请查询状态后手动重试')
  }
  throw new Error('确认已过期，请重新发起；不会自动生成')
}

async function requireDayReview(sdk: ArkmeSdkCore, signal?: AbortSignal) {
  if ((await sdk.capabilities(signal)).features.calendarDayReview !== true) throw new Error('当前 Provider 不支持完整日回顾')
}

/** Service-owned daily chat counts and exact first-message anchors, shared with Flutter. */
async function requireAnalytics(sdk: ArkmeSdkCore, signal?: AbortSignal) {
  if ((await sdk.capabilities(signal)).features.analyticsV1 !== true) throw new ArkmeClientError({ code: 'CAPABILITY_UNSUPPORTED', message: '当前 Provider 不支持统计能力 v1', retryable: false })
}

export class SearchCalendarArrangementsSdkDomain extends ArkmeSdkCore {
  /** Read the current account's Arrangement owner projection. */
  async arrangements(
    options: { status?: ArkmeArrangementListStatus; limit?: number; offset?: number; order?: 'board'; boardVersion?: string; signal?: AbortSignal } = {},
  ): Promise<ArkmeArrangementPage> {
    return await this.call<ArkmeArrangementPage>('arrangements.list', {
      ...(options.status === undefined ? {} : { status: options.status }),
      ...(options.limit === undefined ? {} : { limit: options.limit }),
      ...(options.offset === undefined ? {} : { offset: options.offset }),
      ...(options.order === 'board' ? { order: 'board', ...(options.boardVersion ? { boardVersion: options.boardVersion } : {}) } : {}),
    }, options.signal)
  }

  /** Read plans by their source recording day, never by creation or due date. */
  async recordingDayArrangements(query: ArkmeRecordingArrangementQuery, signal?: AbortSignal): Promise<ArkmeRecordingArrangementPage> {
    return this.call<ArkmeRecordingArrangementPage>('arrangements.recording-day', { ...query }, signal)
  }

  /** Read one Arrangement through a Provider-issued, account-bound reference. */
  async reorderArrangement(input: ArkmeArrangementReorderInput, signal?: AbortSignal): Promise<ArkmeArrangementReorderResult> {
    if (!input.arrangementRef.trim() || !input.boardVersion.trim() || !input.requestId.trim()) throw new TypeError('Arrangement reorder requires reference, version and request id')
    return await this.call<ArkmeArrangementReorderResult>('arrangements.reorder', { ...input }, signal)
  }

  async conversationArrangements(sourceRef: string, options: { cursor?: string; signal?: AbortSignal } = {}): Promise<import('../../types.js').ArkmeConversationArrangementPage> {
    if (!sourceRef.trim()) throw new TypeError('Conversation source reference is required')
    return this.call('arrangements.conversation.list', { sourceRef, cursor: options.cursor ?? '' }, options.signal)
  }

  async conversationArrangementDetail(sourceRef: string, relatedRef: string, signal?: AbortSignal): Promise<import('../../types.js').ArkmeConversationArrangement> {
    if (!sourceRef.trim() || !relatedRef.trim()) throw new TypeError('Conversation and arrangement references are required')
    return this.call('arrangements.conversation.detail', { sourceRef, relatedRef }, signal)
  }

  async teamConversationArrangements(teamConversationRef: string, options: {cursor?:string;signal?:AbortSignal}={}):Promise<import('../../types.js').ArkmeConversationArrangementPage>{
    if(!teamConversationRef.trim())throw new TypeError('Team conversation reference is required')
    return this.call('arrangements.conversation.list',{teamConversationRef,cursor:options.cursor??''},options.signal)
  }

  async arrangementDetail(arrangementRef: string, signal?: AbortSignal): Promise<ArkmeArrangementDetail> {
    if (arrangementRef.trim() === '') throw new TypeError('Arrangement reference must not be empty')
    return await this.call<ArkmeArrangementDetail>('arrangements.detail', { arrangementRef }, signal)
  }

  async arrangementReminders(
    options: { unreadOnly?: boolean; limit?: number; offset?: number; signal?: AbortSignal } = {},
  ): Promise<ArkmeArrangementReminderPage> {
    return await this.call<ArkmeArrangementReminderPage>('arrangements.reminders.list', {
      ...(options.unreadOnly === undefined ? {} : { unreadOnly: options.unreadOnly }),
      ...(options.limit === undefined ? {} : { limit: options.limit }),
      ...(options.offset === undefined ? {} : { offset: options.offset }),
    }, options.signal)
  }

  async arrangementReminderSummary(signal?: AbortSignal): Promise<ArkmeArrangementReminderSummary> {
    return await this.call<ArkmeArrangementReminderSummary>('arrangements.reminders.summary', undefined, signal)
  }

  async editArrangement(input: import('../../types.js').ArkmeArrangementEditInput, signal?: AbortSignal): Promise<import('../../types.js').ArkmeArrangementEditResult> {
    return this.call<import('../../types.js').ArkmeArrangementEditResult>('arrangements.edit', { ...input }, signal)
  }

  async mutateArrangement(
    arrangementRef: string,
    intent: ArkmeArrangementMutationIntent,
    signal?: AbortSignal,
  ): Promise<ArkmeArrangementMutationResult> {
    const normalizedRef = arrangementRef.trim()
    if (normalizedRef === '') throw new TypeError('Arrangement reference must not be empty')
    if (!['start-follow', 'cancel-follow', 'complete', 'cancel-complete', 'delete'].includes(intent)) {
      throw new TypeError('Arrangement mutation intent is invalid')
    }
    return await this.call<ArkmeArrangementMutationResult>(
      'arrangements.mutate',
      { arrangementRef: normalizedRef, intent },
      signal,
    )
  }

  async setArrangementReminderEnabled(
    arrangementRef: string,
    enabled: boolean,
    signal?: AbortSignal,
  ): Promise<ArkmeArrangementReminderToggleResult> {
    const normalizedRef = arrangementRef.trim()
    if (normalizedRef === '') throw new TypeError('Arrangement reference must not be empty')
    return await this.call<ArkmeArrangementReminderToggleResult>(
      'arrangements.reminder-enabled',
      { arrangementRef: normalizedRef, enabled },
      signal,
    )
  }

  async markArrangementRemindersRead(
    eventRefs: readonly string[],
    signal?: AbortSignal,
  ): Promise<ArkmeArrangementReminderWriteResult> {
    const normalizedRefs = eventRefs.map(eventRef => eventRef.trim())
    if (normalizedRefs.length === 0 || normalizedRefs.some(eventRef => eventRef === '')) {
      throw new TypeError('Reminder references must not be empty')
    }
    if (new Set(normalizedRefs).size !== normalizedRefs.length) {
      throw new TypeError('Reminder references must be unique')
    }
    if (normalizedRefs.length > 50) throw new TypeError('At most 50 reminder references are allowed')
    return await this.call<ArkmeArrangementReminderWriteResult>(
      'arrangements.reminders.mark-read',
      { eventRefs: normalizedRefs },
      signal,
    )
  }

  async markAllArrangementRemindersRead(signal?: AbortSignal): Promise<ArkmeArrangementReminderWriteResult> {
    return await this.call<ArkmeArrangementReminderWriteResult>(
      'arrangements.reminders.mark-all-read',
      undefined,
      signal,
    )
  }

  async clearArrangementReminders(signal?: AbortSignal): Promise<ArkmeArrangementReminderWriteResult> {
    return await this.call<ArkmeArrangementReminderWriteResult>('arrangements.reminders.clear', undefined, signal)
  }

  async calendarBuckets(options: {
    startDate: string
    endDate: string
    sourceRef?: string
    timezone?: string
    signal?: AbortSignal
  }): Promise<ArkmeCalendarBucketPage> {
    return await this.call<ArkmeCalendarBucketPage>('calendar.buckets', {
      startDate: options.startDate,
      endDate: options.endDate,
      ...(options.sourceRef === undefined ? {} : { sourceRef: options.sourceRef }),
      ...(options.timezone === undefined ? {} : { timezone: options.timezone }),
    }, options.signal)
  }

  async calendarRecords(options: {
    bucketDate: string
    sourceRef?: string
    /** For scoped self/topic views; navigate to the start of the selected day. */
    oldestFirst?: boolean
    timezone?: string
    limit?: number
    cursor?: ArkmeCalendarRecordCursor
    signal?: AbortSignal
  }): Promise<ArkmeCalendarDayRecordPage> {
    return await this.call<ArkmeCalendarDayRecordPage>('calendar.records', {
      bucketDate: options.bucketDate,
      ...(options.sourceRef === undefined ? {} : { sourceRef: options.sourceRef }),
      ...(options.oldestFirst === undefined ? {} : { oldestFirst: options.oldestFirst }),
      ...(options.timezone === undefined ? {} : { timezone: options.timezone }),
      ...(options.limit === undefined ? {} : { limit: options.limit }),
      ...(options.cursor === undefined ? {} : { cursor: options.cursor }),
    }, options.signal)
  }

  /** Subscribe by bounded reads only; disposing aborts the current read. */
  subscribeDayReview(query: DayReviewQuery, listener: (state: DayReviewState) => void, options: ArkmeSubscribeOptions = {}): () => void {
    const controller = new AbortController()
    let timer: ReturnType<typeof setTimeout> | undefined
    const interval = typeof options.intervalMs === 'number' && Number.isFinite(options.intervalMs)
      ? Math.min(60000, Math.max(3000, options.intervalMs)) : undefined
    let nextRead = interval ?? 5000
    const poll = async () => {
      try {
        if (typeof document !== 'undefined' && document.visibilityState === 'hidden') { nextRead = 60000; return }
        const state = await this.dayReviewState(query, controller.signal)
        nextRead = interval ?? (state.job && state.job.status !== 'failed' ? 5000 : 60000)
        if (!controller.signal.aborted) listener(state)
      }
      catch (error) { nextRead = Math.min(60000, nextRead * 2); if (!controller.signal.aborted) options.onError?.(error) }
      finally { if (!controller.signal.aborted) { timer = setTimeout(() => { void poll() }, nextRead); (timer as { unref?: () => void }).unref?.() } }
    }
    if (options.immediate === false) { timer = setTimeout(() => { void poll() }, nextRead); (timer as { unref?: () => void }).unref?.() }
    else void poll()
    return () => { controller.abort(); if (timer !== undefined) clearTimeout(timer) }
  }

  async dayReviewState(query: DayReviewQuery, signal?: AbortSignal): Promise<DayReviewState> { await requireDayReview(this, signal); return this.call('calendar.day-review.state', { ...query }, signal) }

  async dayReviewMonthStatus(query: DayReviewMonthQuery, signal?: AbortSignal): Promise<DayReviewMonthStatus> { await requireDayReview(this, signal); return this.call('calendar.day-review.month-status', { ...query }, signal) }

  async createDayReview(input: DayReviewCreateInput, signal?: AbortSignal): Promise<DayReviewState> { return confirmDayReview(this, 'create', { ...input }, signal) }

  async reconcileDayReview(query: DayReviewQuery, signal?: AbortSignal): Promise<DayReviewState> { return confirmDayReview(this, 'reconcile', { ...query }, signal) }

  async resumeDayReview(query: DayReviewQuery & { jobId: string }, signal?: AbortSignal): Promise<DayReviewState> { return confirmDayReview(this, 'resume', { ...query }, signal) }

  async dayReviewResult(query: DayReviewQuery & { resultId: string }, signal?: AbortSignal): Promise<DayReviewResult> { await requireDayReview(this, signal); return this.call('calendar.day-review.result', { ...query }, signal) }

  async dayReviewModels(query: DayReviewQuery, signal?: AbortSignal): Promise<import('../../calendar-day-review.js').DayReviewModels> { await requireDayReview(this, signal); return this.call('calendar.day-review.models', { ...query }, signal) }

  async dayReviewPrompts(query: DayReviewQuery, signal?: AbortSignal): Promise<import('../../calendar-day-review-prompts.js').ReviewPromptSupport> { await requireDayReview(this, signal); return this.call('calendar.day-review.prompts', { ...query }, signal) }

  /** Permission-checked original evidence. Raw navigation locators remain Host-only. */
  async dayReviewEvidence(query: DayReviewEvidenceQuery, signal?: AbortSignal): Promise<DayReviewOriginalEvidence> { await requireDayReview(this, signal); return this.call('calendar.day-review.evidence', { ...query }, signal) }

  async calendarRecordLocation(locationRef: string, signal?: AbortSignal): Promise<import('../../types.js').ArkmeCalendarRecordLocation> {
    return await this.call('calendar.record-location', { locationRef }, signal)
  }

  async personalKeywords(query: import('../../statistics-contract.js').StatisticsQuery, signal?: AbortSignal): Promise<import('../../analytics-contract.js').PersonalKeywordSummary> { await requireAnalytics(this, signal); return this.call('statistics.keywords', { ...query }, signal) }

  async personalKeywordRecords(query: import('../../analytics-contract.js').PersonalKeywordRecordsQuery, signal?: AbortSignal): Promise<import('../../analytics-contract.js').PersonalKeywordRecords> { await requireAnalytics(this, signal); return this.call('statistics.keyword-records', { ...query }, signal) }

  async conversationWordsState(query: import('../../conversation-word-frequency.js').ConversationWordsQuery, signal?: AbortSignal): Promise<import('../../conversation-word-frequency.js').ConversationWordsState> { await requireAnalytics(this, signal); return this.call('chat.word-frequency.state', { ...query }, signal) }

  async conversationWordsCreate(query: import('../../conversation-word-frequency.js').ConversationWordsQuery & { requestId: string }, signal?: AbortSignal): Promise<import('../../conversation-word-frequency.js').ConversationWordsState> { await requireAnalytics(this, signal); return this.call('chat.word-frequency.create', { ...query }, signal) }

  async conversationWordParticipants(query: import('../../conversation-word-frequency.js').ConversationWordsQuery & { search?: string; cursor?: string }, signal?: AbortSignal): Promise<import('../../conversation-word-frequency.js').ConversationWordParticipants> { await requireAnalytics(this, signal); return this.call('chat.word-frequency.participants', { ...query }, signal) }

  async conversationWordMessages(query: import('../../conversation-word-frequency.js').ConversationWordsQuery & { resultId: string; wordKey: string; cursor?: string }, signal?: AbortSignal): Promise<import('../../conversation-word-frequency.js').ConversationWordMessages> { await requireAnalytics(this, signal); return this.call('chat.word-frequency.messages', { ...query }, signal) }

  async conversationActivity(query: import('../../conversation-word-frequency.js').ConversationWordsQuery, signal?: AbortSignal): Promise<import('../../conversation-activity.js').ConversationActivityState> { await requireAnalytics(this, signal); return this.call('chat.activity.read', { ...query }, signal) }

  async conversationActivityParticipants(query: import('../../conversation-word-frequency.js').ConversationWordsQuery & { search?: string; cursor?: string }, signal?: AbortSignal): Promise<import('../../conversation-word-frequency.js').ConversationWordParticipants> { await requireAnalytics(this, signal); return this.call('chat.activity.participants', { ...query }, signal) }

  async conversationActivityMessages(query: import('../../conversation-word-frequency.js').ConversationWordsQuery & { resultId: string; hour: number; weekday: number | null; cursor?: string }, signal?: AbortSignal): Promise<import('../../conversation-activity.js').ConversationActivityMessages> { await requireAnalytics(this, signal); return this.call('chat.activity.messages', { ...query }, signal) }

  async calendarChatStatistics(options: {
    sourceRef: string; timezone: string; timezoneOffsetMillis: number; signal?: AbortSignal; background?: boolean
  }): Promise<ArkmeCalendarBucketPage> {
    const { signal, ...params } = options
    return await this.call<ArkmeCalendarBucketPage>('calendar.chat-statistics', params, signal)
  }

  /** Search one viewer-owned conversation directory page by remark or nickname. */
  async searchConversationNames(query: string, options: { cursor?: string; signal?: AbortSignal } = {}): Promise<import('../../types.js').ArkmeConversationNameSearchResult> {
    const { signal, ...params } = options
    return await this.call('search.conversations', { query, ...params }, signal)
  }

  /** Search current-account server records, including retained DSH navigation identity. */
  async searchRemote(query: string, options: { limit?: number; cursor?: string; sourceRef?: string; signal?: AbortSignal } = {}): Promise<ArkmeRecordSearchResult> {
    const { signal, ...params } = options
    if ((await this.capabilities(signal)).features.remoteRecordSearch !== true) throw new Error('当前 Provider 不支持远端快记搜索')
    return await this.call<ArkmeRecordSearchResult>('search.records', { query, ...params }, signal)
  }

  /** Browse one existing record scene, optionally within an opaque conversation frame. */
  async searchScene(scene: import('../../types.js').ArkmeSearchSceneKind, options: {limit?: number; cursor?: string; sourceRef?: string; signal?: AbortSignal} = {}): Promise<ArkmeRecordSearchResult> {
    if(!['audio','link','image_video','file','long_article'].includes(scene)) throw new TypeError('Unknown record search scene')
    const {signal,...params}=options
    if((await this.capabilities(signal)).features.remoteRecordSearch!==true) throw new Error('当前 Provider 不支持远端快记搜索')
    return this.call('search.scene',{scene,...params},signal)
  }

  async search(query: string, options: ArkmeSearchOptions & { signal?: AbortSignal } = {}): Promise<ArkmeCachedQueryResult> {
    return await this.call<ArkmeCachedQueryResult>('records.search', {
      query,
      ...(options.limit === undefined ? {} : { limit: options.limit }),
      ...(options.beforeMillis === undefined ? {} : { beforeMillis: options.beforeMillis }),
      ...(options.syncAll === undefined ? {} : { syncAll: options.syncAll }),
    }, options.signal)
  }

  /** List the signed-in user's image library without exposing storage URLs. */
  async images(options: ArkmeImageListOptions = {}): Promise<ArkmeImageSearchResult> {
    return await this.call<ArkmeImageSearchResult>('images.list', {
      ...(options.limit === undefined ? {} : { limit: options.limit }),
      ...(options.cursor?.trim() ? { cursor: options.cursor.trim() } : {}),
    }, options.signal)
  }
}

export type SearchCalendarArrangementsSdkMethods = Omit<SearchCalendarArrangementsSdkDomain, keyof ArkmeSdkCore>
