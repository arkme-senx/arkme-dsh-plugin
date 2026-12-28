import type { PendingAttachment, ProgressiveTarget } from '../progressive-attachments.js'
import { createHash, randomUUID } from 'node:crypto'
import { open } from 'node:fs/promises'
import { join } from 'node:path'
import type {
  ArkmeFileProgress,
  ArkmeFilePolicy,
  ArkmeFileReception,
  ArkmeFileSendInput,
  ArkmeFileSendTask,
  ArkmeLocalFile,
} from '../../file-transfer-contract.js'
import type { ArkmeUploadedAsset, ArkmeSourceSendResult } from '../../types.js'
import { ArkmePluginError } from '../service.js'
import { arkmeFileBackgroundSound, assertArkmeBackgroundSoundLocalFiles } from '../../record-background-sound.js'
import { isLongArticleImageMimeType } from '../../long-article-content.js'
import type { LocalFileRepository } from './local-repository.js'
import {
  MAX_CONCURRENT_RECEPTIONS,
  MAX_QUEUED_RECEPTIONS,
  RECEIVED_ACCESS_TOUCH_INTERVAL_MS,
  REF,
  UUID,
  allTasks,
  clone,
  contentDigest,
  fail,
  ignoreCleanupError,
  progressiveAttachmentUid,
  publicFile,
  taskListKey,
  tryCloseHandle,
  tryUnlink,
  validLocation,
  type FileState,
  type FileTransferPorts,
  type FileTransferSendOutcome,
  type StoredSendTask,
} from './shared.js'

export interface ReceptionAndUploadHost {
  ports: FileTransferPorts
  policy: ArkmeFilePolicy
  repo: LocalFileRepository
  controllers: Set<AbortController>
  isClosed(): boolean
  assertUser(userId: number, signal?: AbortSignal): Promise<void>
  pruneToolStagingSnapshots(userId: number): Promise<void>
}

/**
 * Coordinates send ledger scheduling, ordered text pipelines, progressive attachment uploads,
 * recovery backoff timers, direct uploads, and bounded reception downloads.
 */
export class ReceptionAndUploadCoordinator {
  private directUploads: Promise<unknown> = Promise.resolve()
  readonly uploadingRefs = new Set<string>()
  private readonly queuedBodies: Array<{ key: string; controller: AbortController; scope: string; task: StoredSendTask; state: FileState; work: () => Promise<void>; done: () => void }> = []
  private readonly activeBodyScopes = new Set<string>()
  private legacyFileQueue: Promise<void> = Promise.resolve()
  private photoThumbnailQueue: Promise<void> = Promise.resolve()
  private photoThumbnailDrain: AbortController | undefined
  private uploadQueue: Promise<void> = Promise.resolve()
  private readonly jobs = new Set<Promise<void>>()
  private readonly receptions = new Map<string, ArkmeFileReception>()
  private readonly controlledReceptions = new Set<string>()
  private activeReceptions = 0
  private readonly receptionWaiters: Array<{ wake: () => void; cancel: () => void }> = []
  private recoveryTimer: ReturnType<typeof setTimeout> | undefined
  private recovering: Promise<void> | undefined
  private recoveryUser: number | undefined
  private recoveryGeneration = 0
  private readonly scheduled = new Map<string, Promise<void>>()
  private readonly retryAfterReceipt = new WeakSet<StoredSendTask>()
  private readonly reconciling = new Map<string, Promise<ArkmeFileSendTask>>()

  constructor(private readonly host: ReceptionAndUploadHost) {}

  cancelActive(): void {
    ++this.recoveryGeneration
    clearTimeout(this.recoveryTimer)
    this.recoveryTimer = undefined
    this.recovering = undefined
    this.recoveryUser = undefined
    for (const controller of this.host.controllers) controller.abort()
    for (const job of this.queuedBodies.splice(0)) {
      this.scheduled.delete(job.key)
      this.host.controllers.delete(job.controller)
      job.done()
    }
    for (const waiter of this.receptionWaiters.splice(0)) waiter.cancel()
    this.receptions.clear()
    this.controlledReceptions.clear()
  }

  async settled(): Promise<void> {
    await this.recovering
    await Promise.allSettled(this.reconciling.values())
    await Promise.all(this.scheduled.values())
    await this.legacyFileQueue
    await this.uploadQueue
    await this.photoThumbnailQueue
    await this.directUploads.catch(() => undefined)
    await Promise.all(this.jobs)
    await this.host.repo.settledWrites()
  }

  async resume(): Promise<void> {
    if (this.host.isClosed()) return
    const user = await this.host.ports.currentUser()
    if (this.host.isClosed() || this.recoveryUser === user) return
    const generation = this.recoveryGeneration
    const state = await this.host.repo.state(user)
    await this.host.assertUser(user)
    if (generation !== this.recoveryGeneration) return
    this.activateRecovery(user, state)
    void this.host.pruneToolStagingSnapshots(user).catch(error => {
      ignoreCleanupError('resume-prune-tool-staging', error)
    })
  }

  private activateRecovery(user: number, state: FileState): void {
    if (this.recoveryUser === user || this.host.isClosed()) return
    if (this.recoveryUser !== undefined) this.cancelActive()
    this.recoveryUser = user
    for (const task of allTasks(state)) if (task.state === 'queued') this.schedule(user, state, task)
    this.armRecovery(user, state)
    this.resumePhotoThumbnails(user, state)
  }

  async resumeAfterReconnect(): Promise<void> {
    await this.resume()
    const user = this.recoveryUser
    if (user === undefined || this.host.isClosed()) return
    const generation = this.recoveryGeneration
    const state = await this.host.repo.state(user)
    await this.host.repo.exclusive(async () => {
      if (this.host.isClosed() || generation !== this.recoveryGeneration || this.recoveryUser !== user) return
      await this.host.assertUser(user)
      if (this.host.isClosed() || generation !== this.recoveryGeneration || this.recoveryUser !== user) return
      try {
        await this.wakeLedger(user, state, 'tasks')
        await this.wakeLedger(user, state, 'textTasks')
      } finally {
        this.armRecovery(user, state)
      }
      this.resumePhotoThumbnails(user, state)
    })
  }

  private async wakeLedger(user: number, state: FileState, key: 'tasks' | 'textTasks'): Promise<void> {
    const now = Date.now()
    const updates = new Map<StoredSendTask, { retryAttempts: number; nextRetryAtMillis: number; revision: number }>()
    for (const task of state[key]) {
      if (task.retryAttempts === undefined || task.retryAfterMillis !== undefined
        || task.retryable === false || !['failed', 'uncertain'].includes(task.state)) continue
      if (task.nextRetryAtMillis === undefined) {
        if (task.retryAttempts < 6 || !['arkme-network-error', 'arkme-timeout'].includes(task.errorCode ?? '')) continue
      } else if (task.nextRetryAtMillis <= now) continue
      updates.set(task, {
        retryAttempts: task.nextRetryAtMillis === undefined ? 0 : task.retryAttempts,
        nextRetryAtMillis: now,
        revision: (task.revision ?? 0) + 1,
      })
    }
    if (updates.size === 0) return
    const applyTo = (tasks: StoredSendTask[]) => tasks.map(task => {
      const patch = updates.get(task)
      return patch === undefined ? task : { ...task, ...patch }
    })
    const commitInMemory = () => {
      for (const [task, patch] of updates) {
        task.retryAttempts = patch.retryAttempts
        task.nextRetryAtMillis = patch.nextRetryAtMillis
        task.revision = patch.revision
      }
    }
    if (key === 'textTasks') {
      await this.host.repo.writeState(user, 'text-sends.json', () => ({ version: 1, tasks: applyTo(state.textTasks) }), { onCommitted: commitInMemory })
    } else {
      await this.host.repo.writeState(user, 'state.json', () => {
        const { textTasks: _text, ...file } = state
        return { ...file, tasks: applyTo(file.tasks) }
      }, { onCommitted: commitInMemory })
    }
  }

  private planRecovery(task: StoredSendTask): void {
    delete task.nextRetryAtMillis
    if (task.retryAttempts === undefined || task.retryAttempts >= 6 || task.retryable === false
      || !['failed', 'uncertain'].includes(task.state)
      || task.state === 'failed' && task.retryable !== true) return
    task.nextRetryAtMillis = Date.now() + Math.max(Math.min(60_000, 2_000 * 2 ** task.retryAttempts), task.retryAfterMillis ?? 0)
  }

  private armRecovery(user: number, state: FileState): void {
    if (this.host.isClosed() || this.recoveryUser !== user || this.recovering) return
    clearTimeout(this.recoveryTimer)
    this.recoveryTimer = undefined
    const times = allTasks(state).flatMap(task => task.nextRetryAtMillis !== undefined && task.retryAttempts !== undefined
      && task.retryAttempts < 6 && ['failed', 'uncertain'].includes(task.state) && task.retryable !== false ? [task.nextRetryAtMillis] : [])
    if (!times.length) return
    this.recoveryTimer = setTimeout(() => {
      this.recoveryTimer = undefined
      const recovery = this.recover(user, state)
        .catch(error => ignoreCleanupError('recovery-tick', error))
        .finally(() => {
          if (this.recovering === recovery) {
            this.recovering = undefined
            this.armRecovery(user, state)
          }
        })
      this.recovering = recovery
    }, Math.min(2_147_483_647, Math.max(1, Math.min(...times) - Date.now())))
    this.recoveryTimer.unref?.()
  }

  private async recover(user: number, state: FileState): Promise<void> {
    const generation = this.recoveryGeneration
    const current = () => !this.host.isClosed() && this.recoveryUser === user && this.recoveryGeneration === generation
    const activeUser = await this.host.ports.currentUser().catch(() => undefined)
    if (!current()) return
    if (activeUser !== user) { this.cancelActive(); return }
    for (const task of allTasks(state)) {
      if (!current()) return
      if (task.nextRetryAtMillis === undefined || task.nextRetryAtMillis > Date.now() || (task.retryAttempts ?? 6) >= 6
        || !['failed', 'uncertain'].includes(task.state) || this.scheduled.has(`${user}:${task.taskRef}`)) continue
      const previousAttempts = task.retryAttempts ?? 0
      try {
        const checkReceipt = await this.host.repo.exclusive(async () => {
          await this.host.assertUser(user)
          if (!current() || !state[taskListKey(task)].includes(task) || task.nextRetryAtMillis === undefined || task.nextRetryAtMillis > Date.now()
            || !['failed', 'uncertain'].includes(task.state)) return false
          if (task.state === 'failed') {
            await this.queueRetry(user, state, task, previousAttempts + 1)
            return false
          }
          const nextAttempts = previousAttempts + 1
          const nextRevision = (task.revision ?? 0) + 1
          await this.host.repo.commitTaskMutation(
            user,
            state,
            task,
            currentTask => ({ ...currentTask, retryAttempts: nextAttempts, revision: nextRevision }),
            () => {
              task.retryAttempts = nextAttempts
              task.revision = nextRevision
            },
          )
          return true
        })
        if (!checkReceipt) continue
        await this.reconcile(task.taskRef)
        await this.host.repo.exclusive(async () => {
          await this.host.assertUser(user)
          if (!current() || !state[taskListKey(task)].includes(task)) return
          if (task.state === 'failed' && task.retryable !== false) {
            try { await this.queueRetry(user, state, task, previousAttempts + 1) }
            catch (error) {
              task.retryAttempts = previousAttempts
              throw error
            }
          } else if (task.state === 'uncertain') {
            this.planRecovery(task)
            await this.host.repo.saveTask(user, state, task)
          }
        })
      } catch (error) {
        if (!current() || !state[taskListKey(task)].includes(task)) return
        if (error instanceof ArkmePluginError && error.code === 'file-account-changed') { this.cancelActive(); return }
        if (error instanceof ArkmePluginError && !error.retryable) {
          task.retryable = false; task.errorCode = error.code; task.error = error.message
        }
        this.planRecovery(task)
        try { await this.host.repo.saveTask(user, state, task) }
        catch (saveError) { ignoreCleanupError('recovery-save-backoff', saveError) }
      }
    }
    this.drainBodies()
  }

  private isPolicyRecoverableTask(state: FileState, task: StoredSendTask): boolean {
    return task.state === 'failed'
      && task.retryable === false
      && task.errorCode === 'upload-metadata-invalid'
      && task.files.length > 0
      && task.files.every(file => {
        const stored = state.files[file.fileRef]
        if (!stored) return false
        const limit = stored.mimeType.toLowerCase().startsWith('image/')
          ? this.host.policy.maxImageBytes
          : this.host.policy.maxFileBytes
        return stored.size > 0 && stored.size <= limit
      })
  }

  publicTask(
    {
      orderedPipeline: _orderedPipeline,
      awaitingPipeline: _awaitingPipeline,
      completions: _completions,
      retryAfterMillis: _retryAfterMillis,
      sourceKey: _sourceKey,
      contentDigest: _contentDigest,
      inlinePhotoPreviewSupported: _inlinePhotoPreviewSupported,
      photoThumbnailSupported: _photoThumbnailSupported,
      photoThumbnails: _photoThumbnails,
      ...task
    }: StoredSendTask,
    sourceRef = task.sourceRef,
    state?: FileState,
  ): ArkmeFileSendTask {
    const recoveredRetryable = state !== undefined && this.isPolicyRecoverableTask(state, task as StoredSendTask)
    const projected = recoveredRetryable ? { ...task, retryable: true } : task
    return clone({ ...projected, sourceRef, ...(projected.result ? { result: { ...projected.result, sourceRef } } : {}) })
  }

  async discard(taskRef: string): Promise<void> {
    const userId = await this.host.ports.currentUser()
    await this.host.repo.exclusive(async () => {
      const state = await this.host.repo.state(userId)
      await this.host.assertUser(userId)
      const task = allTasks(state).find(value => value.taskRef === taskRef)
      if (!task) return
      if (['queued', 'uploading', 'sending'].includes(task.state)) throw fail('file-task-active', '任务仍在进行中，不能移除')
      const key = taskListKey(task)
      if (key === 'textTasks') {
        await this.host.repo.writeState(
          userId,
          'text-sends.json',
          () => ({ version: 1, tasks: state.textTasks.filter(value => value !== task) }),
          { onCommitted: () => { state.textTasks = state.textTasks.filter(value => value !== task) } },
        )
      } else {
        await this.host.repo.writeState(
          userId,
          'state.json',
          () => {
            const { textTasks: _text, ...file } = state
            return { ...file, tasks: file.tasks.filter(value => value !== task) }
          },
          { onCommitted: () => { state.tasks = state.tasks.filter(value => value !== task) } },
        )
      }
    })
    this.drainBodies()
  }

  async reconcile(taskRef: string): Promise<ArkmeFileSendTask> {
    const userId = await this.host.ports.currentUser()
    const state = await this.host.repo.state(userId)
    await this.host.assertUser(userId)
    const task = allTasks(state).find(value => value.taskRef === taskRef)
    if (!task) throw fail('file-task-missing', '发送任务不存在')
    if (task.state !== 'uncertain') return this.publicTask(task, task.sourceRef, state)
    const key = `${userId}:${taskRef}`
    const running = this.reconciling.get(key)
    if (running) return running
    const work = (async () => {
      const controller = new AbortController()
      this.host.controllers.add(controller)
      try {
        await this.host.assertUser(userId, controller.signal)
        const result = await this.host.ports.reconcile?.(task, controller.signal)
        return await this.host.repo.exclusive(async () => {
          await this.host.assertUser(userId, controller.signal)
          if (!state[taskListKey(task)].includes(task)) throw fail('file-task-missing', '发送任务不存在')
          if (task.state !== 'uncertain') return this.publicTask(task, task.sourceRef, state)
          if (result) {
            const nextState = task.delivery === 'progressive' ? 'queued' : 'sent'
            const nextRevision = (task.revision ?? 0) + 1
            await this.host.repo.commitTaskMutation(
              userId,
              state,
              task,
              current => {
                const candidate: StoredSendTask = { ...current, result, state: nextState, revision: nextRevision }
                if (candidate.state === 'sent') this.host.repo.compactTextReceipt(candidate)
                delete candidate.location; delete candidate.error; delete candidate.errorCode; delete candidate.nextRetryAtMillis
                return candidate
              },
              () => {
                task.result = result
                task.state = nextState
                task.revision = nextRevision
                if (task.state === 'sent') this.host.repo.compactTextReceipt(task)
                delete task.location; delete task.error; delete task.errorCode; delete task.nextRetryAtMillis
              },
            )
            if (task.delivery === 'progressive') this.schedule(userId, state, task)
          } else if (result === null) {
            if (this.retryAfterReceipt.has(task)) return await this.queueRetry(userId, state, task)
            const nextRevision = (task.revision ?? 0) + 1
            await this.host.repo.commitTaskMutation(
              userId,
              state,
              task,
              current => ({
                ...current,
                state: 'failed',
                retryable: true,
                error: '原发送尚未受理，可以重试',
                revision: nextRevision,
              }),
              () => {
                task.state = 'failed'
                task.retryable = true
                task.error = '原发送尚未受理，可以重试'
                task.revision = nextRevision
              },
            )
          }
          return this.publicTask(task, task.sourceRef, state)
        })
      } finally {
        this.host.controllers.delete(controller)
      }
    })().finally(() => {
      this.reconciling.delete(key)
      this.drainBodies()
    })
    this.reconciling.set(key, work)
    return work
  }

  async enqueue(input: ArkmeFileSendInput, recovery?: { signal?: AbortSignal }): Promise<ArkmeFileSendTask> {
    const userId = await this.host.ports.currentUser()
    if (input.expectedUserId !== undefined
      && (!Number.isSafeInteger(input.expectedUserId) || input.expectedUserId <= 0)) {
      throw fail('file-expected-user-invalid', '文件发送的预期账号无效')
    }
    if (input.expectedUserId !== undefined && input.expectedUserId !== userId) {
      throw fail('file-account-changed', '账号已切换，本次文件发送已取消')
    }
    if (!Array.isArray(input.fileRefs) || !input.content || !UUID.test(input.recordUid) || !UUID.test(input.relationUid) || !input.sourceRef.trim()
      || input.fileRefs.length + (input.content.assets?.length ?? 0) > this.host.policy.maxAttachments
      || (input.fileRefs.length === 0 && !input.content.assets?.length && !input.content.textContent?.trim())
      || new Set(input.fileRefs).size !== input.fileRefs.length || (input.content.textContent?.length ?? 0) > 20_000
      || (input.content.sendAtMillis !== undefined && (!Number.isSafeInteger(input.content.sendAtMillis) || input.content.sendAtMillis <= 0))
      || !validLocation(input.location)) {
      throw fail('file-send-invalid', '发送标识、正文或附件数量无效')
    }
    if (input.content.representation !== undefined && (!Number.isSafeInteger(input.content.sendAtMillis) || Number(input.content.sendAtMillis) <= 0)) {
      throw fail('team-identity-time-invalid', '团队发送必须保留原发送时间')
    }
    const backgroundSound = arkmeFileBackgroundSound(input.backgroundSound, input.fileRefs)
    if (backgroundSound !== undefined) {
      const backgroundRefs = new Set(backgroundSound.fileRefs)
      const hasOrdinaryFile = input.fileRefs.some(ref => !backgroundRefs.has(ref))
      const hasText = (input.content.textContent?.trim() ?? '') !== '' || (input.content.title?.trim() ?? '') !== ''
      if (!hasOrdinaryFile && !hasText) {
        throw fail('file-send-background-only-invalid', '背景音不能作为唯一发送内容')
      }
    }
    const { expectedUserId: _expectedUserId, ...persistedInput } = input
    const normalizedInput: ArkmeFileSendInput = {
      ...clone(persistedInput),
      ...(backgroundSound === undefined ? {} : { backgroundSound }),
    }
    const sourceKey = await this.host.ports.validateSource(input.sourceRef, userId)
    const state = await this.host.repo.state(userId)
    const findPrior = () => state.textTasks.find(task => task.recordUid === input.recordUid)
      ?? state.tasks.find(task => task.recordUid === input.recordUid)
    let existingReceipt: ArkmeSourceSendResult | undefined
    if (recovery && !findPrior()) {
      if (input.fileRefs.length) throw fail('file-send-invalid', '本机接收恢复仅用于文字消息')
      const { location: _location, ...receiptInput } = normalizedInput
      const signal = recovery.signal ?? new AbortController().signal
      await this.host.assertUser(userId, signal)
      const outcome = await this.host.ports.reconcile?.(receiptInput, signal)
      await this.host.assertUser(userId, signal)
      if (outcome === undefined) throw fail('file-send-uncertain', '暂时无法确认原消息是否送达')
      if (outcome !== null) existingReceipt = outcome
    }
    return this.host.repo.exclusive(async () => {
      await this.host.assertUser(userId, recovery?.signal)
      const prior = findPrior()
      const content = { ...normalizedInput.content, sendAtMillis: input.content.sendAtMillis ?? prior?.content.sendAtMillis ?? Date.now() }
      if (prior) {
        if ((prior.sourceRef !== input.sourceRef && (!sourceKey || prior.sourceKey !== sourceKey)) || prior.relationUid !== input.relationUid || JSON.stringify(prior.fileRefs) !== JSON.stringify(input.fileRefs)
          || (prior.contentDigest === undefined
            ? JSON.stringify(prior.content) !== JSON.stringify(prior.retryAttempts === undefined ? input.content : content)
            : prior.contentDigest !== contentDigest(content))
          || JSON.stringify(prior.attachmentOrder) !== JSON.stringify(input.attachmentOrder)
          || JSON.stringify(prior.backgroundSound) !== JSON.stringify(backgroundSound)
          || (prior.state !== 'sent' && JSON.stringify(prior.location) !== JSON.stringify(input.location))) {
          throw fail('file-send-conflict', '发送标识已用于另一份内容')
        }
        return this.publicTask(prior, input.sourceRef, state)
      }
      if (!existingReceipt && allTasks(state).filter(task => task.state !== 'sent').length >= 100) {
        throw fail('file-queue-full', '待发送文件过多，请先处理失败任务')
      }
      const files: ArkmeFileSendTask['files'] = []
      for (const ref of input.fileRefs) {
        const { file } = await this.host.repo.readLocal(ref)
        files.push({ ...file, progress: { phase: 'preparing', sentBytes: 0, totalBytes: file.size } })
      }
      assertArkmeBackgroundSoundLocalFiles(backgroundSound, files)
      await this.host.assertUser(userId)
      const task: StoredSendTask = {
        ...normalizedInput,
        content,
        ...(sourceKey ? { sourceKey } : {}),
        taskRef: `arkme-send-v1.${randomUUID()}`,
        createdAtMillis: Date.now(),
        state: 'queued',
        files,
        retryAttempts: 0,
        delivery: files.length && this.host.ports.progressive ? 'negotiating' : 'legacy',
      }
      if (task.delivery === 'negotiating') {
        for (const file of task.files) file.attachmentUid = progressiveAttachmentUid(task.recordUid, file.fileRef)
      }
      if (existingReceipt) {
        task.state = 'sent'
        task.result = existingReceipt
        delete task.location
        this.host.repo.compactTextReceipt(task)
      }
      const key = taskListKey(task)
      task.revision = (task.revision ?? 0) + 1
      const buildNextTasks = (current: StoredSendTask[]) => {
        const expired = key === 'textTasks' ? new Set(current.filter(item => item.state === 'sent').slice(0, -99)) : undefined
        return [...(expired ? current.filter(item => !expired.has(item)) : current), task]
      }
      let committedTasks: StoredSendTask[] | undefined
      if (key === 'textTasks') {
        await this.host.repo.writeState(
          userId,
          'text-sends.json',
          () => {
            committedTasks = buildNextTasks(state.textTasks)
            return { version: 1, tasks: committedTasks }
          },
          { onCommitted: () => { if (committedTasks !== undefined) state.textTasks = committedTasks } },
        )
      } else {
        await this.host.repo.writeState(
          userId,
          'state.json',
          () => {
            const { textTasks: _text, ...file } = state
            committedTasks = buildNextTasks(file.tasks)
            return { ...file, tasks: committedTasks }
          },
          { onCommitted: () => { if (committedTasks !== undefined) state.tasks = committedTasks } },
        )
      }
      this.activateRecovery(userId, state)
      if (!existingReceipt) this.schedule(userId, state, task)
      return this.publicTask(task, task.sourceRef, state)
    })
  }

  private imageFailure(error: unknown, fileRef: string, file: ArkmeLocalFile | undefined, phase: 'validation' | 'upload'): ArkmePluginError {
    const known = error instanceof ArkmePluginError ? error : new ArkmePluginError('long-article-image-failed', '图片处理失败，请重试', true, 502, { cause: error })
    return new ArkmePluginError(known.code, `${file?.fileName ?? '图片'}：${known.message}`, known.retryable, known.httpStatus, {
      ...known, cause: known, imageFailures: [{ fileRef, fileName: file?.fileName ?? '图片', phase }],
    })
  }

  async uploadLongArticleImages(fileRefs: readonly string[], signal?: AbortSignal): Promise<ArkmeUploadedAsset[]> {
    for (const ref of fileRefs) {
      let file: ArkmeLocalFile | undefined
      try {
        const stored = (await this.host.repo.state(await this.host.ports.currentUser())).files[ref]
        if (stored !== undefined) file = publicFile(stored)
        if (file !== undefined) this.host.repo.validateMetadata(file, true)
        file = (await this.host.repo.readLocal(ref)).file
        if (file.fileKind !== 1 || !isLongArticleImageMimeType(file.mimeType)) {
          throw fail('long-article-image-invalid', '长文仅支持 JPG、PNG、GIF、WebP、AVIF、BMP 图片')
        }
        this.host.repo.validateMetadata(file, true)
      } catch (error) {
        throw this.imageFailure(error, ref, file, 'validation')
      }
    }
    return await this.uploadDirectRefs(fileRefs, signal, true)
  }

  async uploadRefs(fileRefs: readonly string[], signal?: AbortSignal, progress?: (ref: string, value: ArkmeFileProgress) => void): Promise<ArkmeUploadedAsset[]> {
    return await this.uploadDirectRefs(fileRefs, signal, false, progress)
  }

  private async uploadDirectRefs(
    fileRefs: readonly string[],
    signal: AbortSignal | undefined,
    longArticle: boolean,
    progress?: (ref: string, value: ArkmeFileProgress) => void,
  ): Promise<ArkmeUploadedAsset[]> {
    const userId = await this.host.ports.currentUser()
    if (fileRefs.length < 1 || (!longArticle && fileRefs.length > this.host.policy.maxAttachments)
      || new Set(fileRefs).size !== fileRefs.length || fileRefs.some(ref => !REF.test(ref))) {
      throw fail('file-upload-invalid', '请选择 1 至 9 个有效附件')
    }
    const controller = new AbortController()
    const abort = () => { controller.abort(signal?.reason) }
    signal?.addEventListener('abort', abort, { once: true })
    if (signal?.aborted) abort()
    this.host.controllers.add(controller)
    const work = this.directUploads.catch(() => undefined).then(async () => {
      const state = await this.host.repo.exclusive(async () => {
        await this.host.assertUser(userId, controller.signal)
        const current = await this.host.repo.state(userId)
        if (fileRefs.some(ref => !current.files[ref])) throw fail('file-local-missing', '本地附件已不存在')
        for (const ref of fileRefs) this.uploadingRefs.add(`${userId}:${ref}`)
        return current
      })
      try {
        const assets: ArkmeUploadedAsset[] = new Array(fileRefs.length)
        let cursor = 0
        const worker = async () => {
          while (cursor < fileRefs.length) {
            const index = cursor++
            const fileRef = fileRefs[index]!
            await this.host.assertUser(userId, controller.signal)
            const stored = state.files[fileRef]
            if (stored === undefined) throw fail('file-local-missing', '本地附件已不存在')
            let asset = stored.asset?.fileKind === stored.fileKind
              ? stored.asset
              : Object.values(state.files).find(other => other.sha256 === stored.sha256 && other.asset?.fileKind === stored.fileKind)?.asset
            if (asset === undefined) {
              try {
                asset = await this.host.ports.upload(
                  this.host.repo.path(userId, fileRef), stored, value => progress?.(fileRef, value), userId, controller.signal,
                )
              } catch (error) {
                if (!longArticle || controller.signal.aborted) throw error
                throw this.imageFailure(error, fileRef, stored, 'upload')
              }
            }
            await this.host.assertUser(userId, controller.signal)
            asset = {
              ...asset,
              fileName: stored.fileName,
              ...(stored.durationSec && stored.durationSec > 0 ? { durationSec: Math.round(stored.durationSec) } : {}),
            }
            await this.host.repo.exclusive(async () => {
              stored.asset = asset
              await this.host.repo.save(userId, state)
            })
            assets[index] = asset
          }
        }
        const outcomes = await Promise.allSettled(Array.from({ length: longArticle ? Math.min(3, fileRefs.length) : 1 }, worker))
        const failure = outcomes.find(result => result.status === 'rejected')
        if (failure?.status === 'rejected') {
          const first = failure.reason
          if (longArticle && first instanceof ArkmePluginError) {
            const imageFailures = outcomes.flatMap(result =>
              result.status === 'rejected' && result.reason instanceof ArkmePluginError ? result.reason.imageFailures ?? [] : [])
            if (imageFailures.length) {
              throw new ArkmePluginError(first.code, first.message, first.retryable, first.httpStatus, { ...first, cause: first, imageFailures })
            }
          }
          throw first
        }
        await this.host.assertUser(userId, controller.signal)
        return clone(assets)
      } finally {
        for (const ref of fileRefs) this.uploadingRefs.delete(`${userId}:${ref}`)
      }
    })
    this.directUploads = work
    try { return await work }
    finally {
      signal?.removeEventListener('abort', abort)
      this.host.controllers.delete(controller)
    }
  }

  async retry(taskRef: string): Promise<ArkmeFileSendTask> {
    const userId = await this.host.ports.currentUser()
    const current = allTasks(await this.host.repo.state(userId)).find(value => value.taskRef === taskRef)
    if (current?.state === 'failed' || current?.state === 'uncertain') await this.scheduled.get(`${userId}:${taskRef}`)
    if (current?.state === 'uncertain' && current.retryable !== false) {
      await this.host.assertUser(userId)
      this.retryAfterReceipt.add(current)
      try {
        const checked = await this.reconcile(taskRef)
        if (checked.state === 'uncertain') throw fail('file-send-uncertain', '发送结果待确认，请先核对原会话，不能自动重复发送')
        if (checked.state !== 'failed') return checked
      } finally {
        this.retryAfterReceipt.delete(current)
      }
    }
    return this.host.repo.exclusive(async () => {
      const state = await this.host.repo.state(userId)
      const task = allTasks(state).find(value => value.taskRef === taskRef)
      if (!task) throw fail('file-task-missing', '发送任务不存在')
      await this.host.assertUser(userId)
      if (task.state === 'uncertain') throw fail('file-send-uncertain', '发送结果待确认，请先核对原会话，不能自动重复发送')
      if (task.state !== 'failed') return this.publicTask(task, task.sourceRef, state)
      if (task.retryable === false && !this.isPolicyRecoverableTask(state, task)) {
        throw fail(task.errorCode ?? 'file-send-rejected', task.error ?? '该发送已被拒绝，不能重试')
      }
      return await this.queueRetry(userId, state, task)
    })
  }

  private async queueRetry(userId: number, state: FileState, task: StoredSendTask, retryAttempts = 0): Promise<ArkmeFileSendTask> {
    const nextRevision = (task.revision ?? 0) + 1
    const nextFiles = task.files.map(file => file.asset ? file : {
      ...file, progress: { phase: 'preparing' as const, sentBytes: 0, totalBytes: file.size },
    })
    await this.host.repo.commitTaskMutation(
      userId,
      state,
      task,
      current => {
        const candidate: StoredSendTask = {
          ...current,
          state: 'queued',
          retryAttempts,
          revision: nextRevision,
          files: nextFiles,
        }
        delete candidate.error
        delete candidate.errorCode
        delete candidate.retryable
        delete candidate.nextRetryAtMillis
        delete candidate.retryAfterMillis
        return candidate
      },
      () => {
        task.state = 'queued'
        delete task.error
        delete task.errorCode
        delete task.retryable
        task.retryAttempts = retryAttempts
        task.revision = nextRevision
        delete task.nextRetryAtMillis
        delete task.retryAfterMillis
        task.files = nextFiles
      },
    )
    this.schedule(userId, state, task)
    this.activateRecovery(userId, state)
    this.armRecovery(userId, state)
    return this.publicTask(task, task.sourceRef, state)
  }

  private resumePhotoThumbnails(userId: number, state: FileState): void {
    const upload = this.host.ports.progressive?.uploadPhotoThumbnail
    if (!upload || this.host.isClosed() || (this.photoThumbnailDrain && !this.photoThumbnailDrain.signal.aborted)
      || !state.tasks.some(task => task.photoThumbnails)) return
    const controller = new AbortController()
    this.photoThumbnailDrain = controller
    this.host.controllers.add(controller)
    this.photoThumbnailQueue = this.photoThumbnailQueue.then(async () => {
      const attempted = new Set<ProgressiveTarget>()
      for (;;) {
        await this.host.assertUser(userId, controller.signal)
        const isPending = ([ref, target]: [string, ProgressiveTarget]) => state.files[ref] && !attempted.has(target)
        const task = state.tasks.find(t => t.photoThumbnails &&
          Date.now() - t.createdAtMillis < 7 * 24 * 3600_000 &&
          Object.entries(t.photoThumbnails).some(isPending))
        if (!task?.photoThumbnails) return
        const [ref, target] = Object.entries(task.photoThumbnails).find(isPending)!
        attempted.add(target)
        const signal = AbortSignal.any([controller.signal, AbortSignal.timeout(30_000)])
        try {
          await upload(this.host.repo.path(userId, ref), target, userId, signal)
          delete task.photoThumbnails![ref]
          if (Object.keys(task.photoThumbnails!).length === 0) delete task.photoThumbnails
          await this.host.repo.save(userId, state)
        } catch (error) {
          ignoreCleanupError('photo-thumbnail-upload', error)
        }
      }
    }).catch(error => ignoreCleanupError('photo-thumbnail-drain', error)).finally(() => {
      this.host.controllers.delete(controller)
      if (this.photoThumbnailDrain === controller) this.photoThumbnailDrain = undefined
    })
  }

  private observeUpload(userId: number, task: StoredSendTask, file: StoredSendTask['files'][number]) {
    let lastUpdate = 0
    return (progress: ArkmeFileProgress) => {
      const changedPhase = file.progress.phase !== progress.phase
      file.progress = progress
      const now = Date.now()
      if (changedPhase || now - lastUpdate >= 250) {
        lastUpdate = now
        this.host.ports.onProgressChange?.(userId, task.taskRef)
      }
    }
  }

  private async deliverProgressive(userId: number, state: FileState, task: StoredSendTask, controller: AbortController): Promise<boolean> {
    const signal = controller.signal
    const ports = this.host.ports.progressive
    if (!ports) throw fail('attachment-protocol-unavailable', '附件补传需要更新插件')
    const background = new Set(task.backgroundSound?.fileRefs ?? [])
    const order = new Map((task.attachmentOrder ?? [...(task.content.assets ?? []).map(asset => asset.fileAssetUid), ...task.fileRefs]).map((ref, index) => [ref, index]))
    const pending: PendingAttachment[] = task.files.map(({ inlinePhotoPreview, ...file }, index) => ({
      ...publicFile(file),
      ...(task.inlinePhotoPreviewSupported && inlinePhotoPreview ? { inlinePhotoPreview } : {}),
      attachmentUid: progressiveAttachmentUid(task.recordUid, file.fileRef),
      generation: 1,
      sortOrder: order.get(file.fileRef) ?? index,
      ...(background.has(file.fileRef) ? { backgroundSound: true, fileKind: 2 as const } : {}),
    }))
    for (const [index, file] of task.files.entries()) file.attachmentUid = pending[index]!.attachmentUid
    if (!task.result) {
      task.state = 'sending'
      await this.host.repo.save(userId, state)
      let outcome: FileTransferSendOutcome
      try { outcome = await this.host.ports.send(task, [], undefined, userId, signal, pending) }
      catch { outcome = { kind: 'owner_outcome_unknown' } }
      if (outcome.kind !== 'owner_accepted') {
        task.state = outcome.kind === 'owner_not_accepted' ? 'failed' : 'uncertain'
        task.error = outcome.message ?? '发送结果待确认，请先核对会话，避免重复发送'
        if (outcome.code) task.errorCode = outcome.code
        else delete task.errorCode
        if (outcome.kind === 'owner_not_accepted' && outcome.retryable !== undefined) task.retryable = outcome.retryable
        else delete task.retryable
        if (outcome.retryAfterMillis === undefined) delete task.retryAfterMillis
        else task.retryAfterMillis = outcome.retryAfterMillis
        return false
      }
      task.result = outcome.result
      delete task.location
    }
    task.state = 'uploading'
    delete task.error
    delete task.errorCode
    await this.host.repo.save(userId, state)
    const recordUid = task.result.itemUid
    this.uploadQueue = this.uploadQueue.catch(() => undefined).then(async () => {
      await this.host.assertUser(userId, signal)
      let receipts = await ports.reconcile(recordUid, userId, signal)
      for (const descriptor of pending) {
        await this.host.assertUser(userId, signal)
        const file = task.files.find(value => value.fileRef === descriptor.fileRef)!
        let receipt = receipts.find(value => value.attachmentUid === descriptor.attachmentUid)
        if (!receipt) continue
        let target = { record_uid: recordUid, attachment_uid: receipt.attachmentUid, generation: receipt.generation }
        if (receipt.state === 'failed') {
          receipts = await ports.retry(target, userId, signal)
          receipt = receipts.find(value => value.attachmentUid === descriptor.attachmentUid)
          if (!receipt) continue
          target = { ...target, generation: receipt.generation }
          delete task.completions?.[file.fileRef]
        }
        if (receipt.state !== 'ready') {
          const stored = state.files[file.fileRef]
          if (!stored) throw fail('file-local-missing', '消息已发送，本地附件已不存在')
          file.asset = await ports.upload(
            this.host.repo.path(userId, file.fileRef),
            { ...stored, fileKind: descriptor.fileKind },
            this.observeUpload(userId, task, file),
            userId,
            signal,
            target,
            {
              read: () => task.completions?.[file.fileRef]?.generation === target.generation ? task.completions[file.fileRef]!.completion : undefined,
              save: async completion => {
                task.completions ??= {}
                task.completions[file.fileRef] = { generation: target.generation, completion }
                await this.host.repo.save(userId, state)
              },
            },
          )
          await this.host.assertUser(userId, signal)
          receipts = await ports.reconcile(recordUid, userId, signal)
          receipt = receipts.find(value => value.attachmentUid === descriptor.attachmentUid)
          if (receipt && receipt.state !== 'ready') {
            throw new ArkmePluginError('attachment-completion-pending', '消息已发送，附件完成状态待确认，请重试补传', true, 409)
          }
          const dimensions = descriptor.imageDimensions
          if (task.photoThumbnailSupported && receipt?.state === 'ready' && descriptor.fileKind === 1
            && ['image/jpeg', 'image/png'].includes(descriptor.mimeType) && dimensions
            && Math.max(dimensions.width, dimensions.height) > 720 && file.size > 128 * 1024 && file.size <= 20 * 1024 * 1024) {
            task.photoThumbnails ??= {}
            task.photoThumbnails[file.fileRef] = target
          }
        }
        if (receipt?.fileAssetUid) {
          file.asset = { fileAssetUid: receipt.fileAssetUid, fileName: file.fileName, mimeType: file.mimeType, size: file.size, fileKind: descriptor.fileKind }
          const stored = state.files[file.fileRef]
          if (stored) stored.asset = file.asset
        }
        file.progress = { phase: 'ready', sentBytes: file.size, totalBytes: file.size }
        delete task.completions?.[file.fileRef]
        await this.host.repo.save(userId, state)
      }
      task.state = 'sent'
      delete task.error
      delete task.errorCode
      delete task.completions
    }).catch(error => {
      task.state = 'failed'
      task.error = error instanceof ArkmePluginError ? error.message : '附件补传中断，请重试'
      if (error instanceof ArkmePluginError) {
        task.errorCode = error.code
        task.retryable = error.retryable
        if (error.retryAfterMillis !== undefined) task.retryAfterMillis = error.retryAfterMillis
      } else if (signal.aborted) task.retryable = true
      else delete task.retryable
    }).finally(async () => {
      this.host.controllers.delete(controller)
      this.planRecovery(task)
      await this.host.repo.save(userId, state)
      if (!signal.aborted) this.host.ports.onProgressChange?.(userId, task.taskRef)
      this.armRecovery(userId, state)
      if (!signal.aborted && task.photoThumbnails) this.resumePhotoThumbnails(userId, state)
    }).catch(() => {
      task.state = 'failed'
      task.error = '附件状态保存失败，请重试补传'
    })
    return true
  }

  schedule(userId: number, state: FileState, task: StoredSendTask): void {
    const key = `${userId}:${task.taskRef}`
    if (this.host.isClosed() || this.scheduled.has(key)) return
    const controller = new AbortController()
    this.host.controllers.add(controller)
    let ownerOutcome: FileTransferSendOutcome | undefined
    let deferred = false
    let unattempted = false
    const lane = task.fileRefs.length > 0 && task.delivery !== 'progressive' ? 'legacyFileQueue' : 'queue'

    const work = () => (async () => {
      try {
        await this.host.assertUser(userId, controller.signal)
        if (task.delivery === undefined || task.delivery === 'negotiating') {
          const capability = await this.host.ports.progressive?.supported(userId, controller.signal)
          task.delivery = capability ? 'progressive' : 'legacy'
          if (capability === 'inline-photo-preview' || capability === 'photo-thumbnail') task.inlinePhotoPreviewSupported = true
          if (capability === 'photo-thumbnail') task.photoThumbnailSupported = true
          await this.host.repo.saveTask(userId, state, task)
        }
        if (task.delivery === 'progressive') {
          deferred = await this.deliverProgressive(userId, state, task, controller)
          return
        }
        if (task.files.length) {
          task.state = 'uploading'
          await this.host.repo.saveTask(userId, state, task)
        }
        const backgroundRefs = new Set(task.backgroundSound?.fileRefs ?? [])
        for (const file of task.files) {
          await this.host.assertUser(userId, controller.signal)
          const stored = state.files[file.fileRef]
          if (!stored) throw fail('file-local-missing', '本地附件已不存在')
          if (!file.asset) {
            const uploadFileKind = backgroundRefs.has(file.fileRef) ? 2 : stored.fileKind
            const cached = stored.asset?.fileKind === uploadFileKind
              ? stored.asset
              : Object.values(state.files).find(other => other.sha256 === stored.sha256
                && other.asset?.fileKind === uploadFileKind)?.asset
            if (cached) file.asset = cached
            if (!file.asset) file.asset = await this.host.ports.upload(
              this.host.repo.path(userId, file.fileRef),
              { ...stored, fileKind: uploadFileKind },
              this.observeUpload(userId, task, file),
              userId,
              controller.signal,
            )
            file.asset = {
              ...file.asset,
              fileName: file.fileName,
              ...(stored.durationSec && stored.durationSec > 0 ? { durationSec: Math.round(stored.durationSec) } : {}),
            }
            stored.asset = file.asset
            file.progress = { phase: 'ready', sentBytes: file.size, totalBytes: file.size }
            await this.host.repo.saveTask(userId, state, task)
          }
        }
        await this.host.assertUser(userId, controller.signal)
        delete task.awaitingPipeline
        task.state = 'sending'
        await this.host.repo.saveTask(userId, state, task)
        const assets = task.files.map(file => file.asset!)
        const assetByRef = new Map(task.fileRefs.map((ref, index) => [ref, assets[index]!]))
        const backgroundSound = task.backgroundSound === undefined ? undefined : {
          assets: task.backgroundSound.fileRefs.map(ref => assetByRef.get(ref)!),
          amplitudes: [...task.backgroundSound.amplitudes],
        }
        try {
          ownerOutcome = await this.host.ports.send(task, assets, backgroundSound, userId, controller.signal)
        } catch {
          ownerOutcome = { kind: 'owner_outcome_unknown' }
        }
        if (ownerOutcome.kind === 'owner_accepted') {
          task.result = ownerOutcome.result
          delete task.location
          task.state = 'sent'
          delete task.error
          delete task.errorCode
          this.host.repo.compactTextReceipt(task)
        } else if (ownerOutcome.kind === 'owner_not_accepted' && ownerOutcome.code === 'send-order-unattempted') {
          task.state = 'queued'
          task.awaitingPipeline = true
          unattempted = true
          delete task.error
          delete task.errorCode
          delete task.nextRetryAtMillis
        } else if (ownerOutcome.kind === 'owner_not_accepted') {
          task.state = 'failed'
          task.error = ownerOutcome.message
          if (ownerOutcome.retryable !== undefined) task.retryable = ownerOutcome.retryable
          else delete task.retryable
          if (ownerOutcome.code === undefined) delete task.errorCode
          else task.errorCode = ownerOutcome.code
          if (ownerOutcome.retryAfterMillis === undefined) delete task.retryAfterMillis
          else task.retryAfterMillis = ownerOutcome.retryAfterMillis
        } else {
          task.state = 'uncertain'
          task.error = ownerOutcome.message ?? '发送结果待确认，请先核对会话，避免重复发送'
          if (ownerOutcome.code === undefined) delete task.errorCode
          else task.errorCode = ownerOutcome.code
          if (ownerOutcome.retryAfterMillis === undefined) delete task.retryAfterMillis
          else task.retryAfterMillis = ownerOutcome.retryAfterMillis
        }
      } catch (error) {
        task.state = 'failed'
        task.error = error instanceof ArkmePluginError ? error.message : '文件传输中断，请重试'
        if (error instanceof ArkmePluginError) task.errorCode = error.code
        else delete task.errorCode
        if (controller.signal.aborted) task.retryable = true
        else if (error instanceof ArkmePluginError) task.retryable = error.retryable
        else delete task.retryable
      } finally {
        if (!deferred) {
          this.host.controllers.delete(controller)
          this.planRecovery(task)
          await this.host.repo.saveTask(userId, state, task)
          if (!controller.signal.aborted) {
            try { this.host.ports.onProgressChange?.(userId, task.taskRef, this.publicTask(task, task.sourceRef, state)) }
            catch (notifyError) { ignoreCleanupError('progress-notify', notifyError) }
          }
        }
      }
    })().catch(() => {
      if (task.delivery === 'progressive' && task.state === 'uncertain') return
      if (ownerOutcome?.kind === 'owner_accepted') {
        task.state = 'sent'
        delete task.error
        delete task.errorCode
      } else if (ownerOutcome?.kind === 'owner_outcome_unknown') {
        task.state = 'uncertain'
        task.error = ownerOutcome.message ?? '发送结果待确认，请先核对会话，避免重复发送'
        if (ownerOutcome.code === undefined) delete task.errorCode
        else task.errorCode = ownerOutcome.code
      } else {
        task.state = 'failed'
        task.error ??= '本地发送状态保存失败，请重试'
      }
    }).finally(() => {
      this.scheduled.delete(key)
      if (unattempted && !controller.signal.aborted) this.schedule(userId, state, task)
      this.armRecovery(userId, state)
    })

    if (lane === 'legacyFileQueue') {
      this.legacyFileQueue = this.legacyFileQueue.catch(() => undefined).then(work)
      this.scheduled.set(key, this.legacyFileQueue)
    } else {
      let done!: () => void
      this.scheduled.set(key, new Promise<void>(resolve => { done = resolve }))
      const scope = `${userId}:${task.sourceKey ?? task.sourceRef}`
      const order = allTasks(state)
      const before = this.queuedBodies.findIndex(job => job.scope === scope && order.indexOf(job.task) > order.indexOf(task))
      this.queuedBodies.splice(before < 0 ? this.queuedBodies.length : before, 0, { key, controller, scope, task, state, work, done })
      queueMicrotask(() => this.drainBodies())
    }
  }

  private drainBodies(): void {
    const plainKeys = new Set(['textContent', 'textFormat', 'sendAtMillis', 'title', 'displayKind', 'thinkingDurationMillis', 'recordDurationMillis', 'captureContext'])
    const batchable = (task: StoredSendTask) => task.fileRefs.length === 0 && !task.backgroundSound && /^(?:private_chat|group_chat):/.test(task.sourceKey ?? '')
      && Object.keys(task.content).every(key => plainKeys.has(key))
      && this.host.ports.runOrderedSends && this.host.ports.orderedSendsReady?.()
    const orders = new Map<string, StoredSendTask[]>()
    const orderFor = (job: typeof this.queuedBodies[number]) => {
      if (job.task.fileRefs.length || !/^(?:private_chat|group_chat):/.test(job.task.sourceKey ?? '')) return
      let order = orders.get(job.scope)
      if (!order) {
        order = job.state.textTasks.filter(task => task.sourceKey === job.task.sourceKey
          && (task.state === 'queued' || task.state === 'uncertain' && task.retryable !== false
            || task.state === 'failed' && task.nextRetryAtMillis !== undefined && task.retryable !== false))
        orders.set(job.scope, order)
      }
      return order
    }
    while (this.activeBodyScopes.size < 2) {
      const index = this.queuedBodies.findIndex(job => {
        if (this.activeBodyScopes.has(job.scope)) return false
        const order = orderFor(job)
        return !order || order[0] === job.task
      })
      if (index < 0) return
      const first = this.queuedBodies.splice(index, 1)[0]!
      const group = [first]
      if (batchable(first.task)) {
        for (let i = 0; i < this.queuedBodies.length && group.length < 5;) {
          const next = this.queuedBodies[i]!
          if (next.scope !== first.scope) { i++; continue }
          if (!batchable(next.task) || orderFor(first)?.[group.length] !== next.task) break
          group.push(...this.queuedBodies.splice(i, 1))
        }
      }
      this.activeBodyScopes.add(first.scope)
      if (group.length > 1) for (const job of group) job.task.orderedPipeline = true
      const flight = (group.length > 1 ? this.host.ports.runOrderedSends!(group.map(job => job.work)) : first.work())
        .catch(error => ignoreCleanupError('drain-bodies-flight', error))
        .finally(() => {
          this.activeBodyScopes.delete(first.scope)
          for (const job of group) job.done()
          this.drainBodies()
        })
      this.jobs.add(flight)
      void flight.finally(() => this.jobs.delete(flight))
    }
  }

  private async acquireReceptionSlot(signal: AbortSignal): Promise<void> {
    signal.throwIfAborted()
    if (this.activeReceptions < MAX_CONCURRENT_RECEPTIONS) {
      this.activeReceptions += 1
      return
    }
    await new Promise<void>((resolve, reject) => {
      const waiter = {
        wake: () => {
          signal.removeEventListener('abort', onAbort)
          if (signal.aborted) {
            this.receptionWaiters.shift()?.wake()
            reject(signal.reason ?? new DOMException('Aborted', 'AbortError'))
            return
          }
          this.activeReceptions += 1
          resolve()
        },
        cancel: () => {
          signal.removeEventListener('abort', onAbort)
          reject(signal.reason ?? new DOMException('Aborted', 'AbortError'))
        },
      }
      const onAbort = () => {
        const index = this.receptionWaiters.indexOf(waiter)
        if (index >= 0) this.receptionWaiters.splice(index, 1)
        reject(signal.reason ?? new DOMException('Aborted', 'AbortError'))
      }
      signal.addEventListener('abort', onAbort, { once: true })
      this.receptionWaiters.push(waiter)
    })
  }

  private releaseReceptionSlot(): void {
    this.activeReceptions = Math.max(0, this.activeReceptions - 1)
    if (this.activeReceptions < MAX_CONCURRENT_RECEPTIONS) {
      this.receptionWaiters.shift()?.wake()
    }
  }

  async reception(mediaRef: string, start = false): Promise<ArkmeFileReception> {
    const userId = await this.host.ports.currentUser()
    const ordinary = mediaRef.startsWith('arkme-media-v1.') && mediaRef.length <= 100
    const team = mediaRef.startsWith('team-app-media.') && mediaRef.length <= 16_384
    if (!ordinary && !team) throw fail('media-ref-invalid', '原文件引用无效')
    const state = await this.host.repo.state(userId)
    const key = `${userId}:${mediaRef}`
    const localRef = state.originals[mediaRef]
    const trackedControlled = this.controlledReceptions.has(key)
    const purgeControlledDerived = async () => {
      const existingEntry = this.receptions.get(key)
      this.receptions.delete(key)
      this.controlledReceptions.delete(key)
      const fileRefsToDrop = new Set<string>()
      if (localRef) fileRefsToDrop.add(localRef)
      if (existingEntry?.file?.fileRef) fileRefsToDrop.add(existingEntry.file.fileRef)
      if (localRef) {
        await this.host.repo.exclusive(async () => {
          const latest = await this.host.repo.state(userId)
          if (latest.originals[mediaRef] === localRef) {
            delete latest.originals[mediaRef]
            await this.host.repo.save(userId, latest)
          }
        }).catch(error => ignoreCleanupError('reception-drop-revoked-original', error))
      }
      for (const staleFileRef of fileRefsToDrop) {
        await this.host.repo.remove(staleFileRef).catch(error => ignoreCleanupError('reception-drop-revoked-file', error))
      }
    }
    if (this.host.ports.verifyControlledMediaAccess !== undefined) {
      let verifiedControlled = false
      try {
        verifiedControlled = await this.host.ports.verifyControlledMediaAccess(mediaRef)
      } catch (error) {
        if (!(error instanceof ArkmePluginError && error.retryable)) {
          await purgeControlledDerived()
        }
        throw error
      }
      if (trackedControlled && !verifiedControlled) {
        await purgeControlledDerived()
        throw fail('media-ref-invalid', '原文件引用已失效，请重新打开链接')
      }
    }
    if (localRef) {
      try {
        const { file } = await this.host.repo.readLocal(localRef)
        const stored = state.files[localRef]
        if (stored?.origin === 'received'
          && Date.now() - (stored.lastAccessedAtMillis ?? stored.createdAtMillis) >= RECEIVED_ACCESS_TOUCH_INTERVAL_MS) {
          await this.host.repo.exclusive(async () => {
            const latest = await this.host.repo.state(userId)
            if (latest.files[localRef]?.origin === 'received') {
              latest.files[localRef].lastAccessedAtMillis = Date.now()
              await this.host.repo.save(userId, latest)
            }
          }).catch(error => ignoreCleanupError('reception-touch-atime', error))
        }
        return { state: 'ready', receivedBytes: file.size, totalBytes: file.size, file }
      } catch {
        await this.host.repo.exclusive(async () => {
          const latest = await this.host.repo.state(userId)
          if (latest.originals[mediaRef] === localRef) {
            delete latest.originals[mediaRef]
            await this.host.repo.save(userId, latest)
          }
        }).catch(error => ignoreCleanupError('reception-drop-stale-original', error))
      }
    }
    const existing = this.receptions.get(key)
    if (existing?.state === 'receiving' || !start) return clone(existing ?? { state: 'missing', receivedBytes: 0, totalBytes: 0 })
    const inFlightCount = [...this.receptions.values()].filter(value => value.state === 'receiving').length
    if (inFlightCount >= MAX_CONCURRENT_RECEPTIONS + MAX_QUEUED_RECEPTIONS) {
      throw fail('file-download-busy', '已有较多文件正在接收，请稍后重试')
    }
    const progress: ArkmeFileReception = { state: 'receiving', receivedBytes: 0, totalBytes: 0 }
    this.receptions.set(key, progress)
    const controller = new AbortController()
    this.host.controllers.add(controller)
    const temporary = join(this.host.repo.root(userId), `${randomUUID()}.download`)
    const job = (async () => {
      let slotAcquired = false
      try {
        await this.acquireReceptionSlot(controller.signal)
        slotAcquired = true
        await this.host.assertUser(userId, controller.signal)
        const { response, descriptor } = await this.host.ports.fetchMedia(mediaRef, controller.signal)
        if (!response.ok || !response.body) {
          await response.body?.cancel().catch(() => undefined)
          throw fail('file-download-failed', '原文件接收失败')
        }
        const declared = Number(response.headers.get('content-length')) || descriptor.size
        if (declared > this.host.policy.maxFileBytes) {
          await response.body.cancel().catch(() => undefined)
          throw fail('file-download-too-large', '原文件超出本地文件大小限制')
        }
        progress.totalBytes = Math.max(0, declared)
        const hash = createHash('sha256')
        let bytesSinceUserCheck = 0
        let lastUserCheckAt = 0
        let handle: Awaited<ReturnType<typeof open>> | undefined
        try {
          handle = await open(temporary, 'wx', 0o600)
        } catch (error) {
          await response.body.cancel().catch(() => undefined)
          throw error
        }
        let streamFinished = false
        try {
          for await (const chunk of response.body as unknown as AsyncIterable<Uint8Array>) {
            controller.signal.throwIfAborted()
            const now = Date.now()
            if (bytesSinceUserCheck === 0 || bytesSinceUserCheck >= 256 * 1024 || now - lastUserCheckAt >= 200) {
              await this.host.assertUser(userId, controller.signal)
              bytesSinceUserCheck = 0
              lastUserCheckAt = now
            }
            progress.receivedBytes += chunk.length
            bytesSinceUserCheck += chunk.length
            if (progress.receivedBytes > this.host.policy.maxFileBytes) throw fail('file-download-too-large', '原文件超出本地文件大小限制')
            hash.update(chunk)
            await handle.write(chunk)
          }
          streamFinished = true
          // Flush/close errors on the normal completion path (e.g. EIO) must fail reception rather than publish corrupt bytes.
          const completedHandle = handle
          handle = undefined
          await completedHandle.close()
        } finally {
          if (!streamFinished) await response.body.cancel().catch(() => undefined)
          if (handle !== undefined) await tryCloseHandle(handle, 'reception-temp-handle')
        }
        if (!progress.receivedBytes || (declared > 0 && progress.receivedBytes !== declared) || (descriptor.size > 0 && progress.receivedBytes !== descriptor.size)) {
          throw fail('file-download-incomplete', '原文件接收不完整，请重试')
        }
        await this.host.assertUser(userId, controller.signal)
        const isControlledGrant = descriptor.controlledGrant === true
        const file = await this.host.repo.stageLocal(
          temporary,
          { fileName: descriptor.fileName, mimeType: descriptor.mimeType, size: progress.receivedBytes },
          userId,
          undefined,
          false,
          'received',
          {
            precomputedSha256: hash.digest('hex'),
            moveSource: true,
            ...(isControlledGrant ? {} : { originalMediaRef: mediaRef }),
            signal: controller.signal,
          },
        )
        if (isControlledGrant) {
          this.controlledReceptions.add(key)
        }
        progress.file = file
        progress.state = 'ready'
      } catch (error) {
        progress.state = 'failed'
        progress.error = error instanceof ArkmePluginError ? error.message : '文件接收失败，请重试'
      } finally {
        if (slotAcquired) this.releaseReceptionSlot()
        await tryUnlink(temporary, 'reception-temp-file')
        this.host.controllers.delete(controller)
      }
    })()
    this.jobs.add(job)
    void job.finally(() => this.jobs.delete(job))
    return clone(progress)
  }
}
