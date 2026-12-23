import type {
  ArkmeCachedQueryResult, ArkmeConversationWriteResult, ArkmeImageSearchResult, ArkmeRecordSearchResult,
  ArkmeRecordingSearchResult, ArkmeSearchSceneKind,
} from '../../types.js'
import type {
  ArkmeRecordReeditCommitResult,
  ArkmeRecordReeditDiscardPreparedContext,
  ArkmeRecordReeditDiscardResult,
  ArkmeRecordReeditPrepareInput,
  ArkmeRecordReeditPreparedContext,
} from '../../record-reedit-contract.js'

import type { RecordManifestImportPort } from '../../record-manifest-import-contract.js'

export interface ArkmeRecordToolPort extends RecordManifestImportPort {
  recordEditHistoryPage(sourceRef: string, messageActionRef: string, cursorVersion?: number, signal?: AbortSignal): Promise<import('../../record-edit-history.js').ArkmeRecordEditHistoryPage>
  recordRevisionSnapshot(sourceRef: string, messageActionRef: string, revisionUid: string, signal?: AbortSignal): Promise<import('../../record-edit-history.js').ArkmeRecordRevisionSnapshot>
  refreshLatest(): Promise<void>
  syncHistory(maxPages?: number, signal?: AbortSignal): Promise<{ pages: number; complete: boolean }>
  queryCached(options: {
    query?: string
    limit: number
    beforeMillis?: number
  }): Promise<ArkmeCachedQueryResult>
  searchRemote(options: {
    sourceRef?: string
    query: string
    limit: number
    cursor?: string
    signal?: AbortSignal
  }): Promise<ArkmeRecordSearchResult>
  searchScene(options: {
    sourceRef?: string
    scene: ArkmeSearchSceneKind
    articleScope?: import('../../types.js').ArkmeLongArticleBrowseScope
    limit: number
    cursor?: string
    signal?: AbortSignal
  }): Promise<ArkmeRecordSearchResult>
  searchImages(options: {
    limit: number
    cursor?: string
    signal?: AbortSignal
  }): Promise<ArkmeImageSearchResult>
  searchRecordings(options: {
    query: string
    limit: number
    cursor?: string
    signal?: AbortSignal
  }): Promise<ArkmeRecordingSearchResult>
  createTextForConversation(
    recordUid: string,
    textContent: string,
    options?: { textFormat?: 'plain' | 'markdown' },
  ): Promise<ArkmeConversationWriteResult>
  prepareRecordReedit(input: ArkmeRecordReeditPrepareInput): Promise<ArkmeRecordReeditPreparedContext>
  commitRecordReedit(context: ArkmeRecordReeditPreparedContext): Promise<ArkmeRecordReeditCommitResult>
  prepareDiscardRecordReeditDraft(
    sourceRef: string,
    itemUid: string,
  ): Promise<ArkmeRecordReeditDiscardPreparedContext>
  discardRecordReeditDraft(context: ArkmeRecordReeditDiscardPreparedContext): Promise<ArkmeRecordReeditDiscardResult>
}
