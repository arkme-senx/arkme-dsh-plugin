import type {
  ArkmeFilePolicy,
  ArkmeFileSendInput,
  ArkmeFileSendTask,
  ArkmeFileReception,
  ArkmeLocalFile,
  ArkmeToolStagePreparedBatch,
  ArkmeToolStageSnapshotCreated,
} from '../../file-transfer-contract.js'
import type { ArkmeAssetLinkResolveInput, ArkmeRecordSearchResult, ArkmeResolvedAssetLink } from '../../types.js'
export interface ArkmeFileToolPort {
  fileCapabilities(): ArkmeFilePolicy
  fileSessionUser(): Promise<number>
  fileList(): Promise<ArkmeLocalFile[]>
  fileOpenLocal(fileRef: string): Promise<import('../../file-transfer-contract.js').ArkmeFileOpenResult>
  fileSearch(options: { query?: string; limit: number; cursor?: string; signal?: AbortSignal }): Promise<ArkmeRecordSearchResult>
  fileStageBytes(contentBase64: string, metadata: Pick<ArkmeLocalFile, 'fileName' | 'mimeType'>): Promise<ArkmeLocalFile>
  fileStageSnapshotCreate(
    expectedUserId: number,
    batchId: string,
    source: Uint8Array | AsyncIterable<Uint8Array>,
    options: { maxBytes: number; expectedBytes?: number; signal?: AbortSignal },
  ): Promise<ArkmeToolStageSnapshotCreated>
  fileStageSnapshotCommit(batch: ArkmeToolStagePreparedBatch, signal?: AbortSignal): Promise<ArkmeLocalFile[]>
  fileStageSnapshotDiscard(expectedUserId: number, batchId: string): Promise<void>
  fileRemove(fileRef: string): Promise<void>
  fileSend(input: ArkmeFileSendInput): Promise<ArkmeFileSendTask>
  fileSendTasks(sourceRef?: string): Promise<ArkmeFileSendTask[]>
  fileSendRetry(taskRef: string): Promise<ArkmeFileSendTask>
  fileSendDiscard(taskRef: string): Promise<void>
  fileSendReconcile(taskRef: string): Promise<ArkmeFileSendTask>
  fileReceive(mediaRef: string, start?: boolean): Promise<ArkmeFileReception>
  resolveAssetLink(input: ArkmeAssetLinkResolveInput, signal?: AbortSignal): Promise<ArkmeResolvedAssetLink>
}
