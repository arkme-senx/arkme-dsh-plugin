// PARITY_SPEC: docs/feature-parity/desktop-send-to-self-instant-offline.md (跨端对齐必读：发给自己离线落盘发送、个人待发任务聚合与联网重连自动唤醒)
import type { TeamSendTask } from '../team-send-contract.js'
import {
  arkmeNormalizedFileMimeType,
  type ArkmeFileOpenResult,
  type ArkmeFilePolicy,
  type ArkmeFileProgress,
  type ArkmeFileReception,
  type ArkmeFileSendInput,
  type ArkmeFileSendTask,
  type ArkmeLocalFile,
  type ArkmeToolStagePreparedBatch,
  type ArkmeToolStageSnapshotCreated,
} from '../file-transfer-contract.js'
import type { ArkmeUploadedAsset } from '../types.js'
import { isLongArticleImageMimeType } from '../long-article-content.js'
import { LocalFileRepository } from './file-transfers/local-repository.js'
import { ReceptionAndUploadCoordinator } from './file-transfers/reception-and-upload.js'
import {
  TOOL_STAGING_TTL_MS,
  allTasks,
  clone,
  fail,
  type FileState,
  type FileTransferPorts,
  type FileTransferSendOutcome,
  type FileTransfersOptions,
  type Metadata,
  type StoredSendTask,
} from './file-transfers/shared.js'
import { ToolStagingStore } from './file-transfers/tool-staging-store.js'

export type { FileTransferPorts, FileTransferSendOutcome, FileTransfersOptions }

/** Plugin-owned files, not DSH session attachments. No client-controlled path is persisted. */
export class FileTransfers {
  private readonly policy: ArkmeFilePolicy
  private readonly controllers = new Set<AbortController>()
  private readonly repo: LocalFileRepository
  private readonly toolStaging: ToolStagingStore
  private readonly coordinator: ReceptionAndUploadCoordinator
  private closed = false

  constructor(
    directory: string,
    private readonly ports: FileTransferPorts,
    maxBytes: number,
    options: FileTransfersOptions = {},
  ) {
    const toolStagingTtlMs = Math.max(1, Math.trunc(options.toolStagingTtlMs ?? TOOL_STAGING_TTL_MS))
    const now = options.now ?? Date.now
    this.policy = {
      version: 1,
      textMessagesVersion: 1,
      admissionRecoveryVersion: 1,
      maxFileBytes: maxBytes,
      maxImageBytes: Math.min(maxBytes, 50 * 1024 * 1024),
      maxAttachments: 9,
      ...(ports.progressive ? { metadataFirstVersion: 2 as const } : {}),
    }
    const assertUser = (userId: number, signal?: AbortSignal) => this.assertUser(userId, signal)
    this.repo = new LocalFileRepository({
      directory,
      ports,
      policy: this.policy,
      controllers: this.controllers,
      assertUser,
      isUploading: (userId, fileRef) => this.coordinator.uploadingRefs.has(`${userId}:${fileRef}`),
      pruneToolStagingSnapshots: userId => this.toolStaging.pruneSnapshots(userId),
      save: (userId, state) => this.save(userId, state),
      saveText: (userId, state) => this.saveText(userId, state),
      saveTask: (userId, state, task) => this.saveTask(userId, state, task),
      writeState: (userId, name, snapshot, options) => this.writeState(userId, name, snapshot, options),
    })
    this.toolStaging = new ToolStagingStore({
      directory,
      policy: this.policy,
      repo: this.repo,
      toolStagingTtlMs,
      now,
      isClosed: () => this.closed,
      assertUser,
    })
    this.coordinator = new ReceptionAndUploadCoordinator({
      ports,
      policy: this.policy,
      repo: this.repo,
      controllers: this.controllers,
      isClosed: () => this.closed,
      assertUser,
      pruneToolStagingSnapshots: userId => this.toolStaging.pruneSnapshots(userId),
    })
  }

  private get writes(): Promise<void> { return this.repo.writes }
  private set writes(value: Promise<void>) { this.repo.writes = value }
  private get textWrites(): Promise<void> { return this.repo.textWrites }
  private set textWrites(value: Promise<void>) { this.repo.textWrites = value }
  private state(userId: number): Promise<FileState> { return this.repo.state(userId) }
  private save(userId: number, state: FileState): Promise<void> { return this.repo.saveDirect(userId, state) }
  private saveText(userId: number, state: FileState): Promise<void> { return this.repo.saveTextDirect(userId, state) }
  private saveTask(userId: number, state: FileState, task: StoredSendTask): Promise<void> { return this.repo.saveTaskDirect(userId, state, task) }
  private writeState(
    userId: number,
    name: 'state.json' | 'text-sends.json',
    snapshot: () => object,
    options?: { beforeWrite?: () => Promise<void>; onCommitted?: () => void },
  ): Promise<void> { return this.repo.writeStateDirect(userId, name, snapshot, options) }

  private async assertUser(userId: number, signal?: AbortSignal): Promise<void> {
    signal?.throwIfAborted()
    if (this.closed || await this.ports.currentUser() !== userId) {
      throw fail('file-account-changed', '账号已切换，请在原账号中重试')
    }
    signal?.throwIfAborted()
  }

  capabilities(): ArkmeFilePolicy { return { ...this.policy } }

  cancelActive(): void {
    this.coordinator.cancelActive()
  }

  dispose(): void {
    this.closed = true
    this.cancelActive()
    this.toolStaging.dispose()
  }

  async settled(): Promise<void> {
    await this.coordinator.settled()
  }

  async resume(): Promise<void> {
    await this.coordinator.resume()
  }

  async resumeAfterReconnect(): Promise<void> {
    await this.coordinator.resumeAfterReconnect()
  }

  async stageLongArticleImage(temporaryPath: string, metadata: Metadata, expectedUserId?: number): Promise<ArkmeLocalFile> {
    const mime = arkmeNormalizedFileMimeType(metadata.mimeType, metadata.fileName)
    if (!isLongArticleImageMimeType(mime)) throw fail('long-article-image-invalid', '长文仅支持 JPG、PNG、GIF、WebP、AVIF、BMP 图片')
    return await this.repo.stageLocal(temporaryPath, metadata, expectedUserId, 'references', true, 'local')
  }

  async stage(temporaryPath: string, metadata: Metadata, expectedUserId?: number, retention?: 'references'): Promise<ArkmeLocalFile> {
    return await this.repo.stageLocal(temporaryPath, metadata, expectedUserId, retention, false, 'local')
  }

  async withReferences<T>(refs: readonly string[], userId: number, persist: () => Promise<T>): Promise<T> {
    return await this.repo.withReferences(refs, userId, persist)
  }

  async readLocal(ref: string): Promise<{ path: string; file: ArkmeLocalFile }> {
    return await this.repo.readLocal(ref)
  }

  async openLocal(ref: string, signal?: AbortSignal): Promise<ArkmeFileOpenResult> {
    return { opened: true, file: await this.repo.openLocalTarget(ref, 'file', signal) }
  }

  async openLocalFolder(ref: string, signal?: AbortSignal): Promise<{ folderOpened: true }> {
    await this.repo.openLocalTarget(ref, 'folder', signal)
    return { folderOpened: true }
  }

  async files(): Promise<ArkmeLocalFile[]> {
    return await this.repo.files()
  }

  async remove(ref: string): Promise<void> {
    await this.repo.remove(ref)
  }

  async retainedSendUids(userId: number): Promise<string[]> {
    const state = await this.repo.state(userId)
    await this.assertUser(userId)
    return allTasks(state).map(task => task.recordUid)
  }

  async tasks(sourceRef?: string, watchTaskRefs?: readonly string[]): Promise<ArkmeFileSendTask[]> {
    const user = await this.ports.currentUser()
    const state = await this.repo.state(user)
    const tasks = allTasks(state)
    const sourceKey = sourceRef && tasks.some(task => task.sourceRef !== sourceRef)
      ? await this.ports.validateSource(sourceRef, user)
      : undefined
    await this.assertUser(user)
    const aggregateSelfScope = sourceKey?.startsWith('send_to_self:') === true
    let resolvedLegacyKeys: Map<string, string | undefined> | undefined
    if (sourceRef && sourceKey !== undefined) {
      const legacyRefs = new Set<string>()
      for (const task of tasks) {
        if (task.sourceRef !== sourceRef && task.sourceKey === undefined) legacyRefs.add(task.sourceRef)
      }
      if (legacyRefs.size > 0) {
        resolvedLegacyKeys = new Map<string, string | undefined>()
        for (const legacyRef of legacyRefs) {
          resolvedLegacyKeys.set(legacyRef, await this.ports.validateSource(legacyRef, user).catch(() => undefined) || undefined)
        }
        await this.assertUser(user)
      }
    }
    const watched = watchTaskRefs === undefined ? undefined : new Set(watchTaskRefs)
    return tasks
      .filter(task => {
        if (!(watched === undefined || watched.has(task.taskRef)
          || task.state === 'queued' || task.state === 'uploading' || task.state === 'sending' || task.nextRetryAtMillis !== undefined)) {
          return false
        }
        if (!sourceRef || task.sourceRef === sourceRef) return true
        if (sourceKey === undefined) return false
        const taskKey = task.sourceKey ?? resolvedLegacyKeys?.get(task.sourceRef)
        if (taskKey === undefined) return false
        return taskKey === sourceKey
          || (aggregateSelfScope && (taskKey.startsWith('default_category:') || taskKey.startsWith('topic:')))
      })
      .map(task => this.coordinator.publicTask(watched?.has(task.taskRef) ? { ...task, content: {} } : task, sourceRef, state))
  }

  /** Internal Team delivery uses the existing account store and file-reference lock. */
  async teamSends(userId: number): Promise<TeamSendTask[]> {
    await this.assertUser(userId)
    return clone((await this.repo.state(userId)).teamSends ?? [])
  }

  async mutateTeamSends(userId: number, mutate: (tasks: TeamSendTask[]) => void): Promise<TeamSendTask[]> {
    return this.repo.exclusive(async () => {
      await this.assertUser(userId)
      const state = await this.repo.state(userId)
      const previous = state.teamSends
      const next = clone(previous ?? [])
      mutate(next)
      for (const task of next) if (!['sent', 'cancelled'].includes(task.state)) {
        for (const ref of task.fileRefs) {
          if (!previous?.find(old => old.taskRef === task.taskRef)?.fileRefs.includes(ref) && !state.files[ref]) {
            throw fail('file-local-missing', '本地附件已不存在')
          }
        }
      }
      await this.repo.writeState(
        userId,
        'state.json',
        () => {
          const { textTasks: _text, ...current } = state
          return { ...current, teamSends: next }
        },
        { onCommitted: () => { state.teamSends = next } },
      )
      return clone(next)
    })
  }

  async stageBytes(contentBase64: string, metadata: Omit<Metadata, 'size'>): Promise<ArkmeLocalFile> {
    return await this.repo.stageBytes(contentBase64, metadata)
  }

  async createToolStagingSnapshot(
    expectedUserId: number,
    batchId: string,
    source: Uint8Array | AsyncIterable<Uint8Array>,
    options: { maxBytes: number; expectedBytes?: number; signal?: AbortSignal },
  ): Promise<ArkmeToolStageSnapshotCreated> {
    return await this.toolStaging.createSnapshot(expectedUserId, batchId, source, options)
  }

  async commitToolStagingSnapshot(
    batch: ArkmeToolStagePreparedBatch,
    signal?: AbortSignal,
  ): Promise<ArkmeLocalFile[]> {
    return await this.toolStaging.commitSnapshot(batch, signal)
  }

  async discardToolStagingBatch(expectedUserId: number, batchId: string): Promise<void> {
    await this.toolStaging.discardBatch(expectedUserId, batchId)
  }

  async clearToolStagingSnapshotsForUser(userId: number): Promise<void> {
    await this.toolStaging.clearForUser(userId)
  }

  async discard(taskRef: string): Promise<void> {
    await this.coordinator.discard(taskRef)
  }

  async reconcile(taskRef: string): Promise<ArkmeFileSendTask> {
    return await this.coordinator.reconcile(taskRef)
  }

  async enqueue(input: ArkmeFileSendInput, recovery?: { signal?: AbortSignal }): Promise<ArkmeFileSendTask> {
    return await this.coordinator.enqueue(input, recovery)
  }

  async uploadLongArticleImages(fileRefs: readonly string[], signal?: AbortSignal): Promise<ArkmeUploadedAsset[]> {
    return await this.coordinator.uploadLongArticleImages(fileRefs, signal)
  }

  async uploadRefs(fileRefs: readonly string[], signal?: AbortSignal, progress?: (ref: string, value: ArkmeFileProgress) => void): Promise<ArkmeUploadedAsset[]> {
    return await this.coordinator.uploadRefs(fileRefs, signal, progress)
  }

  async retry(taskRef: string): Promise<ArkmeFileSendTask> {
    return await this.coordinator.retry(taskRef)
  }

  private schedule(userId: number, state: FileState, task: StoredSendTask): void {
    this.coordinator.schedule(userId, state, task)
  }

  async reception(mediaRef: string, start = false): Promise<ArkmeFileReception> {
    return await this.coordinator.reception(mediaRef, start)
  }
}
