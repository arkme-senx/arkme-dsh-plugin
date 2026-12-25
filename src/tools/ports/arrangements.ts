import type {
  ArkmeAgentArrangementCreateInput,
  ArkmeAgentArrangementCreateResult,
  ArkmeArrangementDetail,
  ArkmeArrangementEditInput,
  ArkmeArrangementEditResult,
  ArkmeArrangementListStatus,
  ArkmeArrangementMutationIntent,
  ArkmeArrangementMutationResult,
  ArkmeArrangementPage,
  ArkmeArrangementReminderPage,
  ArkmeArrangementReminderSummary,
  ArkmeArrangementReminderToggleResult,
  ArkmeArrangementReminderWriteResult,
} from '../../types.js'

export interface ArkmeArrangementToolPort {
  createAgentArrangement(input: ArkmeAgentArrangementCreateInput, signal?: AbortSignal): Promise<ArkmeAgentArrangementCreateResult>
  listArrangements(options?: {
    status?: ArkmeArrangementListStatus
    limit?: number
    offset?: number
    order?: 'board'
    boardVersion?: string
    dueStartAtMillis?: number
    dueEndAtMillis?: number
    signal?: AbortSignal
  }): Promise<ArkmeArrangementPage>
  arrangementDetail(arrangementRef: string, signal?: AbortSignal): Promise<ArkmeArrangementDetail>
  editArrangement(input: ArkmeArrangementEditInput, signal?: AbortSignal): Promise<ArkmeArrangementEditResult>
  mutateArrangement(
    arrangementRef: string,
    intent: ArkmeArrangementMutationIntent,
    signal?: AbortSignal,
  ): Promise<ArkmeArrangementMutationResult>
  setArrangementReminderEnabled(
    arrangementRef: string,
    enabled: boolean,
    signal?: AbortSignal,
  ): Promise<ArkmeArrangementReminderToggleResult>
  arrangementReminderSummary(signal?: AbortSignal): Promise<ArkmeArrangementReminderSummary>
  listArrangementReminders(options?: {
    unreadOnly?: boolean
    limit?: number
    offset?: number
    signal?: AbortSignal
  }): Promise<ArkmeArrangementReminderPage>
  markArrangementRemindersRead(
    eventRefs: readonly string[],
    signal?: AbortSignal,
  ): Promise<ArkmeArrangementReminderWriteResult>
  markAllArrangementRemindersRead(
    signal?: AbortSignal,
    expectedAccountScope?: string,
  ): Promise<ArkmeArrangementReminderWriteResult>
}
