import { createHash, randomUUID } from 'node:crypto'
import { constants, createReadStream } from 'node:fs'
import { chmod, copyFile, lstat, mkdir, readFile, rename, rm, stat, writeFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import {
  ARKME_TOOL_FILE_MAX_BYTES,
  arkmeNormalizedFileMimeType,
  arkmePickedFileKind,
  type ArkmeFilePolicy,
  type ArkmeLocalFile,
} from '../../file-transfer-contract.js'
import { LONG_ARTICLE_IMAGE_MAX_BYTES } from '../../long-article-content.js'
import { ArkmePluginError } from '../service.js'
import {
  REF,
  allTasks,
  contentDigest,
  fail,
  nativeOpenFileName,
  publicFile,
  readPhotoPresentation,
  readVideoDurationSec,
  taskListKey,
  tryUnlink,
  tryRm,
  type FileState,
  type FileTransferPorts,
  type Metadata,
  type StoredFile,
  type StoredSendTask,
} from './shared.js'

export interface LocalFileRepositoryHost {
  directory: string
  ports: FileTransferPorts
  policy: ArkmeFilePolicy
  controllers: Set<AbortController>
  maxControlledBytes?: number
  assertUser(userId: number, signal?: AbortSignal): Promise<void>
  isUploading(userId: number, fileRef: string): boolean
  pruneToolStagingSnapshots(userId: number): Promise<void>
  save(userId: number, state: FileState): Promise<void>
  saveText(userId: number, state: FileState): Promise<void>
  saveTask(userId: number, state: FileState, task: StoredSendTask): Promise<void>
  writeState(
    userId: number,
    name: 'state.json' | 'text-sends.json',
    snapshot: () => object,
    options?: { beforeWrite?: () => Promise<void>; onCommitted?: () => void },
  ): Promise<void>
}

/**
 * Single owner for per-account local file state persistence, atomic JSON writes,
 * native-open copies, staging, and 7-day retention pruning.
 */
export class LocalFileRepository {
  private readonly states = new Map<number, Promise<FileState>>()
  private readonly controlledFiles = new Map<string, { userId: number; mediaRef: string; file: ArkmeLocalFile; path: string; openCopyBytes: number }>()
  private readonly controlledUsers = new Set<number>()
  writes: Promise<void> = Promise.resolve()
  textWrites: Promise<void> = Promise.resolve()
  private mutations: Promise<unknown> = Promise.resolve()
  private readonly pendingTaskTransactions = new WeakMap<StoredSendTask, {
    replaceTarget: StoredSendTask
    project: (current: StoredSendTask) => StoredSendTask
    applyCommitted: () => void
  }>()

  constructor(private readonly host: LocalFileRepositoryHost) {}

  async settledWrites(): Promise<void> {
    await Promise.all([this.writes, this.textWrites])
  }

  root(userId: number): string {
    return join(this.host.directory, String(userId))
  }

  path(userId: number, ref: string): string {
    if (!REF.test(ref)) throw fail('file-ref-invalid', '文件引用无效或不属于当前账号')
    return join(this.root(userId), ref)
  }

  openDirectory(userId: number, ref: string): string {
    if (!REF.test(ref)) throw fail('file-ref-invalid', '文件引用无效或不属于当前账号')
    return join(this.root(userId), '.open', ref)
  }

  controlledRoot(userId: number): string {
    return join(this.root(userId), '.controlled')
  }

  controlledOpenDirectory(userId: number, ref: string): string {
    if (!REF.test(ref)) throw fail('file-ref-invalid', '文件引用无效或不属于当前账号')
    return join(this.controlledRoot(userId), '.open', ref)
  }

  isControlledFile(ref: string): boolean {
    return this.controlledFiles.has(ref)
  }

  dispose(): void {
    this.controlledFiles.clear()
    for (const userId of this.controlledUsers) {
      void tryRm(this.controlledRoot(userId), 'dispose-purge-controlled')
    }
    this.controlledUsers.clear()
  }

  private async nativeOpenPath(userId: number, ref: string, file: ArkmeLocalFile): Promise<string> {
    return await this.nativeOpenPathFrom(this.path(userId, ref), this.openDirectory(userId, ref), file, false)
  }

  private async nativeOpenPathFrom(source: string, directory: string, file: ArkmeLocalFile, readOnly = false): Promise<string> {
    const target = join(directory, nativeOpenFileName(file.fileName))
    await mkdir(directory, { recursive: true, mode: 0o700 })
    const sourceInfo = await stat(source)
    const targetInfo = await lstat(target).catch(error => {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return undefined
      throw error
    })
    if (targetInfo !== undefined && !targetInfo.isFile()) throw fail('file-open-target-invalid', '本地打开副本不是普通文件')
    // Editable copies must never share the attachment's bytes; independent user edits are retained.
    if (!readOnly && targetInfo !== undefined && (targetInfo.dev !== sourceInfo.dev || targetInfo.ino !== sourceInfo.ino)) return target
    if (readOnly && targetInfo !== undefined) return target
    const temporary = join(directory, `${randomUUID()}.tmp`)
    try {
      await copyFile(source, temporary, constants.COPYFILE_FICLONE)
      await chmod(temporary, readOnly ? 0o400 : 0o600)
      await rename(temporary, target)
    } finally {
      await tryUnlink(temporary, 'native-open-temp')
    }
    return target
  }

  /** Confirmed text receipts keep identity for idempotency; visibility belongs to the timeline. */
  compactTextReceipt(task: StoredSendTask): boolean {
    if (task.fileRefs.length || task.contentDigest !== undefined) return false
    task.contentDigest = contentDigest(task.content)
    const { sendAtMillis } = task.content
    task.content = sendAtMillis === undefined ? {} : { sendAtMillis }
    if (task.result) {
      const { messageActionRef: _action, recordTopicAssignmentRef: _topic, ...receipt } = task.result
      task.result = receipt
    }
    return true
  }

  state(userId: number): Promise<FileState> {
    let loaded = this.states.get(userId)
    if (loaded === undefined) {
      loaded = (async () => {
        await mkdir(this.root(userId), { recursive: true, mode: 0o700 })
        // Controlled preview copies are strictly ephemeral and must never survive restart.
        await tryRm(this.controlledRoot(userId), 'startup-purge-controlled')
        const load = async (name: string) => {
          try { return JSON.parse(await readFile(join(this.root(userId), name), 'utf8')) as unknown }
          catch (error) {
            if ((error as NodeJS.ErrnoException).code === 'ENOENT') return undefined
            throw fail('file-state-invalid', '本地发送状态无法读取，请勿重复发送')
          }
        }
        const [fileData, textData] = await Promise.all([load('state.json'), load('text-sends.json')])
        const file: Omit<FileState, 'textTasks'> = fileData === undefined
          ? { version: 1, files: {}, tasks: [], originals: {} } : fileData as Omit<FileState, 'textTasks'>
        if (!file || file.version !== 1 || !file.files || !Array.isArray(file.tasks) || !file.originals
          || file.tasks.some(task => !task || !Array.isArray(task.fileRefs))
          || (file.teamSends !== undefined && (!Array.isArray(file.teamSends) || file.teamSends.some(task => !task || !Array.isArray(task.fileRefs) || !Array.isArray(task.files) || typeof task.taskRef !== 'string')))) {
          throw fail('file-state-invalid', '本地文件状态版本无效')
        }
        const text = textData as { version: number; tasks: StoredSendTask[] } | undefined
        if (textData !== undefined && (!text || text.version !== 1 || !Array.isArray(text.tasks)
          || text.tasks.some(task => !task || !Array.isArray(task.fileRefs) || task.fileRefs.length !== 0))) {
          throw fail('file-state-invalid', '本地文字发送状态版本无效')
        }
        const migrated = file.tasks.filter(task => taskListKey(task) === 'textTasks')
        const textIds = new Set(text?.tasks.map(task => task.recordUid))
        const state: FileState = {
          ...file,
          tasks: file.tasks.filter(task => taskListKey(task) === 'tasks'),
          textTasks: [...migrated.filter(task => !textIds.has(task.recordUid)), ...(text?.tasks ?? [])],
        }
        let redacted = false
        for (const task of allTasks(state)) {
          if (task.state === 'sent') redacted = this.compactTextReceipt(task) || redacted
          task.delivery ??= 'legacy'
          if ((task.retryAttempts ?? 0) >= 6) delete task.nextRetryAtMillis
          const interrupted = ['sending', 'queued', 'uploading'].includes(task.state)
          if (task.state === 'sending') { task.state = 'uncertain'; task.error = '发送结果待确认，请先核对会话，避免重复发送' }
          else if ((task.state === 'queued' && !task.awaitingPipeline) || task.state === 'uploading') { task.state = 'failed'; task.error = '上次传输已中断，请重试' }
          if (interrupted && task.retryAttempts !== undefined && task.retryAttempts < 6 && task.retryable !== false) {
            task.retryable = true; task.nextRetryAtMillis = Date.now()
          }
        }
        // Save migrated text first. A restart between writes prefers the new ledger.
        if (redacted || migrated.length) await this.saveText(userId, state)
        if (migrated.length) await this.save(userId, state)
        return state
      })()
      this.states.set(userId, loaded)
      void loaded.catch(() => {
        if (this.states.get(userId) === loaded) this.states.delete(userId)
      })
    }
    return loaded
  }

  save(userId: number, state: FileState): Promise<void> {
    return this.host.save(userId, state)
  }

  saveDirect(userId: number, state: FileState): Promise<void> {
    return this.writeState(userId, 'state.json', () => {
      const { textTasks: _text, ...file } = state
      return file
    })
  }

  saveText(userId: number, state: FileState): Promise<void> {
    return this.host.saveText(userId, state)
  }

  saveTextDirect(userId: number, state: FileState): Promise<void> {
    return this.writeState(userId, 'text-sends.json', () => ({ version: 1, tasks: state.textTasks }))
  }

  saveTask(userId: number, state: FileState, task: StoredSendTask): Promise<void> {
    return this.host.saveTask(userId, state, task)
  }

  saveTaskDirect(userId: number, state: FileState, task: StoredSendTask): Promise<void> {
    const transaction = this.pendingTaskTransactions.get(task)
    if (transaction !== undefined) {
      this.pendingTaskTransactions.delete(task)
      const key = taskListKey(transaction.replaceTarget)
      if (key === 'textTasks') {
        return this.writeState(
          userId,
          'text-sends.json',
          () => ({ version: 1, tasks: state.textTasks.map(item => (item === transaction.replaceTarget ? transaction.project(item) : item)) }),
          { onCommitted: transaction.applyCommitted },
        )
      }
      return this.writeState(
        userId,
        'state.json',
        () => {
          const { textTasks: _text, ...file } = state
          return { ...file, tasks: file.tasks.map(item => (item === transaction.replaceTarget ? transaction.project(item) : item)) }
        },
        { onCommitted: transaction.applyCommitted },
      )
    }
    task.revision = (task.revision ?? 0) + 1
    return taskListKey(task) === 'textTasks' ? this.saveText(userId, state) : this.save(userId, state)
  }

  async commitTaskMutation(
    userId: number,
    state: FileState,
    task: StoredSendTask,
    project: (current: StoredSendTask) => StoredSendTask,
    applyCommitted: () => void,
  ): Promise<void> {
    const candidate = project(task)
    this.pendingTaskTransactions.set(candidate, { replaceTarget: task, project, applyCommitted })
    try {
      await this.saveTask(userId, state, candidate)
    } finally {
      this.pendingTaskTransactions.delete(candidate)
    }
  }

  writeState(
    userId: number,
    name: 'state.json' | 'text-sends.json',
    snapshot: () => object,
    options?: { beforeWrite?: () => Promise<void>; onCommitted?: () => void },
  ): Promise<void> {
    return this.host.writeState(userId, name, snapshot, options)
  }

  writeStateDirect(
    userId: number,
    name: 'state.json' | 'text-sends.json',
    snapshot: () => object,
    options?: { beforeWrite?: () => Promise<void>; onCommitted?: () => void },
  ): Promise<void> {
    const lane = name === 'text-sends.json' ? 'textWrites' : 'writes'
    const write = this[lane].catch(() => undefined).then(async () => {
      if (options?.beforeWrite !== undefined) await options.beforeWrite()
      const data = JSON.stringify(snapshot())
      const target = join(this.root(userId), name)
      const temporary = `${target}.${randomUUID()}.tmp`
      try {
        await writeFile(temporary, data, { mode: 0o600 })
        await rename(temporary, target)
      } finally {
        await tryUnlink(temporary, `write-state-temp:${name}`)
      }
      options?.onCommitted?.()
    })
    this[lane] = write
    return write
  }

  exclusive<T>(action: () => Promise<T>): Promise<T> {
    const work = this.mutations.catch(() => undefined).then(action)
    this.mutations = work
    return work
  }

  validateMetadata(metadata: Metadata, longArticle = false): void {
    const limit = longArticle
      ? LONG_ARTICLE_IMAGE_MAX_BYTES
      : metadata.mimeType.startsWith('image/')
        ? this.host.policy.maxImageBytes
        : this.host.policy.maxFileBytes
    if (!metadata.fileName.trim() || metadata.fileName.length > 255 || /[\u0000-\u001f]/.test(metadata.fileName)
      || metadata.mimeType.length > 200 || !/^[a-zA-Z0-9!#$&^_.+-]+\/[a-zA-Z0-9!#$&^_.+-]+$/.test(metadata.mimeType)
      || !Number.isSafeInteger(metadata.size) || metadata.size <= 0 || metadata.size > limit) {
      throw fail('file-input-invalid', `文件为空或超出限制（${Math.floor(limit / 1024 / 1024)} MiB）`)
    }
  }

  async stageLocal(
    temporaryPath: string,
    metadata: Metadata,
    expectedUserId: number | undefined,
    retention: 'references' | undefined,
    longArticle: boolean,
    origin: 'local' | 'received',
    options?: { precomputedSha256?: string; moveSource?: boolean; originalMediaRef?: string; signal?: AbortSignal },
  ): Promise<ArkmeLocalFile> {
    const userId = await this.host.ports.currentUser()
    if (expectedUserId !== undefined && expectedUserId !== userId) throw fail('file-account-changed', '账号已切换，本次文件导入已取消')
    const normalizedMetadata = { ...metadata, mimeType: arkmeNormalizedFileMimeType(metadata.mimeType, metadata.fileName) }
    this.validateMetadata(normalizedMetadata, longArticle)
    return this.exclusive(async () => {
      const state = await this.state(userId)
      await this.prune(userId, state)
      const ordinaryFiles = Object.values(state.files).filter(file => file.longArticle !== true)
      const used = ordinaryFiles.reduce((sum, file) => sum + file.size, 0)
      if (!longArticle && used + metadata.size > Math.max(this.host.policy.maxFileBytes * 3, 1024 * 1024 * 1024)) {
        throw fail('file-cache-full', '本地附件空间不足，请移除不再需要的草稿或失败任务')
      }
      const info = await stat(temporaryPath)
      if (!info.isFile() || info.size !== metadata.size) throw fail('file-size-mismatch', '本地文件不完整')
      let sha256 = options?.precomputedSha256
      if (sha256 === undefined) {
        const hash = createHash('sha256')
        for await (const chunk of createReadStream(temporaryPath)) hash.update(chunk)
        sha256 = hash.digest('hex')
      }
      const fileKind = arkmePickedFileKind(normalizedMetadata.mimeType, normalizedMetadata.fileName)
      const photoPresentation = fileKind === 1 && origin === 'local' && !longArticle ? await readPhotoPresentation(temporaryPath) : {}
      const videoMetadata = fileKind === 3 && origin === 'local' && !longArticle ? await readVideoDurationSec(temporaryPath) : {}
      await this.host.assertUser(userId, options?.signal)
      const now = Date.now()
      const ref = `arkme-file-v1.${randomUUID()}`
      const file: StoredFile = {
        ...normalizedMetadata,
        origin,
        fileRef: ref,
        fileKind,
        ...photoPresentation,
        ...videoMetadata,
        sha256,
        createdAtMillis: now,
        ...(origin === 'received' ? { lastAccessedAtMillis: now } : {}),
        ...(retention ? { retention } : {}),
        ...(longArticle ? { longArticle: true as const } : {}),
      }
      const targetPath = this.path(userId, ref)
      if (options?.moveSource === true) {
        try { await rename(temporaryPath, targetPath) }
        catch (error) {
          if ((error as NodeJS.ErrnoException).code !== 'EXDEV') throw error
          await copyFile(temporaryPath, targetPath)
        }
      } else {
        await copyFile(temporaryPath, targetPath)
      }
      try {
        await chmod(targetPath, 0o600)
        await this.writeState(
          userId,
          'state.json',
          () => {
            const { textTasks: _text, ...current } = state
            return {
              ...current,
              files: { ...current.files, [ref]: file },
              ...(options?.originalMediaRef === undefined
                ? {}
                : { originals: { ...current.originals, [options.originalMediaRef]: ref } }),
            }
          },
          {
            onCommitted: () => {
              state.files[ref] = file
              if (options?.originalMediaRef !== undefined) state.originals[options.originalMediaRef] = ref
            },
          },
        )
      } catch (error) {
        await tryUnlink(targetPath, 'stage-local-rollback')
        throw error
      }
      return publicFile(file)
    })
  }

  private controlledBudgetBytes(): number {
    return Math.max(1, Math.trunc(this.host.maxControlledBytes ?? Math.min(Math.max(this.host.policy.maxFileBytes * 2, 512 * 1024 * 1024), 1024 * 1024 * 1024)))
  }

  private controlledUsedBytes(): number {
    let total = 0
    for (const entry of this.controlledFiles.values()) {
      total += entry.file.size + entry.openCopyBytes
    }
    return total
  }

  private async evictControlledForBytes(additionalBytes: number, preserveRef?: string): Promise<void> {
    const budget = this.controlledBudgetBytes()
    while (this.controlledFiles.size > 0 && this.controlledUsedBytes() + additionalBytes > budget) {
      const candidate = [...this.controlledFiles.keys()].find(key => key !== preserveRef)
      if (candidate === undefined) break
      await this.purgeControlledFile(candidate)
    }
    if (this.controlledUsedBytes() + additionalBytes > budget) {
      throw fail('file-cache-full', '受控预览缓存空间不足，请稍后重试')
    }
  }

  /**
   * Ephemeral storage for controlled shared/forwarded previews.
   * Never persisted to `state.json`, swept on startup/dispose, bounded by byte budget (including native-open copies),
   * and re-authorized live on every read/open.
   */
  async stageControlledLocal(
    temporaryPath: string,
    metadata: Metadata,
    expectedUserId: number,
    mediaRef: string,
    options?: { moveSource?: boolean; signal?: AbortSignal },
  ): Promise<ArkmeLocalFile> {
    const userId = await this.host.ports.currentUser()
    if (expectedUserId !== userId) throw fail('file-account-changed', '账号已切换，本次文件接收已取消')
    const normalizedMetadata = { ...metadata, mimeType: arkmeNormalizedFileMimeType(metadata.mimeType, metadata.fileName) }
    this.validateMetadata(normalizedMetadata, false)
    // Serialize controlled quota check, LRU eviction, move, and registration on the same repository queue
    // as native-open copy creation so concurrent downloads never exceed maxControlledBytes.
    return await this.exclusive(async () => {
      await this.state(userId)
      const info = await stat(temporaryPath)
      if (!info.isFile() || info.size !== metadata.size) throw fail('file-size-mismatch', '本地文件不完整')
      await this.host.assertUser(userId, options?.signal)
      await this.evictControlledForBytes(normalizedMetadata.size)
      const ref = `arkme-file-v1.${randomUUID()}`
      const fileKind = arkmePickedFileKind(normalizedMetadata.mimeType, normalizedMetadata.fileName)
      const file: ArkmeLocalFile = {
        ...normalizedMetadata,
        origin: 'received',
        fileRef: ref,
        fileKind,
      }
      const dir = this.controlledRoot(userId)
      await mkdir(dir, { recursive: true, mode: 0o700 })
      const targetPath = join(dir, ref)
      if (options?.moveSource === true) {
        try { await rename(temporaryPath, targetPath) }
        catch (error) {
          if ((error as NodeJS.ErrnoException).code !== 'EXDEV') throw error
          await copyFile(temporaryPath, targetPath)
        }
      } else {
        await copyFile(temporaryPath, targetPath)
      }
      try {
        await chmod(targetPath, 0o600)
        await this.host.assertUser(userId, options?.signal)
      } catch (error) {
        await tryUnlink(targetPath, 'stage-controlled-rollback')
        throw error
      }
      this.controlledUsers.add(userId)
      this.controlledFiles.set(ref, { userId, mediaRef, file, path: targetPath, openCopyBytes: 0 })
      while (this.controlledFiles.size > 128) {
        const oldestRef = this.controlledFiles.keys().next().value as string | undefined
        if (oldestRef === undefined || oldestRef === ref) break
        await this.purgeControlledFile(oldestRef)
      }
      return publicFile(file)
    })
  }

  async purgeControlledFile(ref: string): Promise<void> {
    const entry = this.controlledFiles.get(ref)
    if (entry === undefined) return
    this.controlledFiles.delete(ref)
    await tryUnlink(entry.path, 'purge-controlled-file')
    await tryRm(this.controlledOpenDirectory(entry.userId, ref), 'purge-controlled-open-dir')
  }

  async purgeControlledByMediaRef(userId: number, mediaRef: string): Promise<void> {
    const refs: string[] = []
    for (const [ref, entry] of this.controlledFiles) {
      if (entry.userId === userId && entry.mediaRef === mediaRef) refs.push(ref)
    }
    for (const ref of refs) {
      await this.purgeControlledFile(ref)
    }
  }

  async prune(userId: number, state: FileState): Promise<void> {
    const retained = new Set((state.teamSends ?? []).filter(task => !['sent', 'cancelled'].includes(task.state)
      || Date.now() - (task.completedAtMillis ?? task.createdAtMillis) < 7 * 24 * 3600_000).flatMap(task => task.fileRefs))
    for (const ref of state.tasks.filter(task => task.state !== 'sent').flatMap(task => task.fileRefs)) retained.add(ref)
    // Cleanup is optional; unavailable retention evidence must neither delete
    // a possibly referenced file nor prevent ordinary staging and sending.
    let editRefs: readonly string[]
    try { editRefs = await this.host.ports.retainedFileRefs?.(userId) ?? [] }
    catch { return }
    for (const ref of editRefs) retained.add(ref)
    const completed = new Set([
      ...state.tasks.filter(task => task.state === 'sent').flatMap(task => task.fileRefs),
      ...(state.teamSends ?? []).filter(task => ['sent', 'cancelled'].includes(task.state)).flatMap(task => task.fileRefs),
    ])
    const expired = Object.values(state.files).filter(file => {
      const lastActivityMillis = file.lastAccessedAtMillis ?? file.createdAtMillis
      if (Date.now() - lastActivityMillis < 7 * 24 * 3600_000 || retained.has(file.fileRef)
        || this.host.isUploading(userId, file.fileRef)) return false
      if (file.retention === 'references') return this.host.ports.retainedFileRefs !== undefined
      return completed.has(file.fileRef) || file.origin === 'received'
    })
    const expiredRefs = new Set(expired.map(file => file.fileRef))
    const tasks = state.tasks.filter(task => task.state !== 'sent' || Date.now() - task.createdAtMillis < 7 * 24 * 3600_000
      || task.fileRefs.some(ref => state.files[ref] !== undefined && !expiredRefs.has(ref)))
    const teamSends = state.teamSends?.filter(task => !['sent', 'cancelled'].includes(task.state) || Date.now() - (task.completedAtMillis ?? task.createdAtMillis) < 7 * 24 * 3600_000
      || task.fileRefs.some(ref => state.files[ref] !== undefined && !expiredRefs.has(ref)))
    const originalsEntries = Object.entries(state.originals).filter(([, localRef]) => !expiredRefs.has(localRef))
    const originalsRemoved = originalsEntries.length !== Object.keys(state.originals).length
    if (expired.length === 0 && !originalsRemoved && tasks.length === state.tasks.length && teamSends?.length === state.teamSends?.length) {
      await this.host.pruneToolStagingSnapshots(userId).catch(() => undefined)
      return
    }
    const nextFiles = Object.fromEntries(Object.entries(state.files).filter(([ref]) => !expiredRefs.has(ref)))
    const nextOriginals = Object.fromEntries(originalsEntries)
    await this.writeState(
      userId,
      'state.json',
      () => {
        const { textTasks: _text, ...current } = state
        return {
          ...current,
          files: nextFiles,
          originals: nextOriginals,
          tasks,
          ...(teamSends ? { teamSends } : {}),
        }
      },
      {
        onCommitted: () => {
          state.files = nextFiles
          state.originals = nextOriginals
          state.tasks = tasks
          if (teamSends) state.teamSends = teamSends
        },
      },
    )
    for (const file of expired) {
      await tryUnlink(this.path(userId, file.fileRef), 'prune-expired-file')
      await tryRm(this.openDirectory(userId, file.fileRef), 'prune-expired-open-dir')
    }
    await this.host.pruneToolStagingSnapshots(userId).catch(() => undefined)
  }

  async withReferences<T>(refs: readonly string[], userId: number, persist: () => Promise<T>): Promise<T> {
    return this.exclusive(async () => {
      await this.host.assertUser(userId)
      const retained = new Set(await this.host.ports.retainedFileRefs?.(userId) ?? [])
      // Existing unavailable attachments must not prevent saving/removing their draft.
      for (const ref of new Set(refs)) if (!retained.has(ref)) await this.readLocal(ref)
      await this.host.assertUser(userId)
      return await persist()
    })
  }

  async readLocal(
    ref: string,
    options?: { allowControlled?: boolean; signal?: AbortSignal },
  ): Promise<{ path: string; file: ArkmeLocalFile }> {
    const userId = await this.host.ports.currentUser()
    const controlled = this.controlledFiles.get(ref)
    if (controlled !== undefined) {
      if (options?.allowControlled !== true || controlled.userId !== userId) {
        throw fail('file-ref-invalid', '文件引用无效或不属于当前账号')
      }
      if (this.host.ports.verifyControlledMediaAccess === undefined) {
        await this.purgeControlledFile(ref)
        throw new ArkmePluginError('media-ref-invalid', '媒体引用已失效，请刷新对话后重试', false, 404)
      }
      let verified = false
      try {
        verified = await this.host.ports.verifyControlledMediaAccess(controlled.mediaRef, options.signal)
      } catch (error) {
        if (!options.signal?.aborted && !(error instanceof ArkmePluginError && error.retryable)) {
          await this.purgeControlledFile(ref)
        }
        throw error
      }
      if (!verified || this.controlledFiles.get(ref) !== controlled) {
        await this.purgeControlledFile(ref)
        throw new ArkmePluginError('media-ref-invalid', '媒体引用已失效，请刷新对话后重试', false, 404)
      }
      const info = await stat(controlled.path).catch(() => undefined)
      if (!info?.isFile() || info.size !== controlled.file.size) {
        await this.purgeControlledFile(ref)
        throw fail('file-local-missing', '本地文件已不存在，请重新添加或接收')
      }
      await this.host.assertUser(userId, options.signal)
      return { path: controlled.path, file: publicFile(controlled.file) }
    }
    const state = await this.state(userId)
    const file = state.files[ref]
    if (file === undefined) throw fail('file-ref-invalid', '文件引用无效或不属于当前账号')
    const path = this.path(userId, ref)
    const info = await stat(path).catch(() => undefined)
    if (!info?.isFile() || info.size !== file.size) throw fail('file-local-missing', '本地文件已不存在，请重新添加或接收')
    await this.host.assertUser(userId, options?.signal)
    return { path, file: publicFile(file) }
  }

  async openLocalTarget(ref: string, target: 'file' | 'folder', signal?: AbortSignal): Promise<ArkmeLocalFile> {
    if (this.host.ports.openPath === undefined) {
      throw fail('file-open-unavailable', target === 'folder' ? '当前宿主不能打开本机文件夹' : '当前宿主不能使用本机应用打开文件')
    }
    const controller = new AbortController()
    this.host.controllers.add(controller)
    const operationSignal = signal === undefined ? controller.signal : AbortSignal.any([signal, controller.signal])
    try {
      operationSignal.throwIfAborted()
      const userId = await this.host.ports.currentUser()
      // Perform live controlled authorization outside the file mutation mutex.
      const preRead = await this.readLocal(ref, { allowControlled: true, signal: operationSignal })
      const { file, path } = await this.exclusive(async () => {
        await this.host.assertUser(userId, operationSignal)
        const controlled = this.controlledFiles.get(ref)
        if (controlled !== undefined) {
          if (controlled.userId !== userId) throw fail('file-ref-invalid', '文件引用无效或不属于当前账号')
          const info = await stat(controlled.path).catch(() => undefined)
          if (!info?.isFile() || info.size !== controlled.file.size) {
            await this.purgeControlledFile(ref)
            throw fail('file-local-missing', '本地文件已不存在，请重新添加或接收')
          }
          if (controlled.openCopyBytes === 0) {
            await this.evictControlledForBytes(controlled.file.size, ref)
          }
          // Controlled native-open preview copies are strictly read-only (0o400) so user edits
          // must go through explicit Save As and cannot be silently lost on LRU cache eviction.
          const openPath = await this.nativeOpenPathFrom(controlled.path, this.controlledOpenDirectory(userId, ref), controlled.file, true)
          controlled.openCopyBytes = controlled.file.size
          return {
            file: publicFile(controlled.file),
            path: openPath,
          }
        }
        const state = await this.state(userId)
        if (state.files[ref] === undefined) throw fail('file-ref-invalid', '文件引用无效或不属于当前账号')
        if (state.files[ref]?.origin === 'received') {
          state.files[ref].lastAccessedAtMillis = Date.now()
          await this.save(userId, state).catch(() => undefined)
        }
        return { file: preRead.file, path: await this.nativeOpenPath(userId, ref, preRead.file) }
      })
      await this.host.assertUser(userId, operationSignal)
      await this.host.ports.openPath(target === 'folder' ? dirname(path) : path, operationSignal)
      await this.host.assertUser(userId, operationSignal)
      return file
    } catch (error) {
      if (error instanceof ArkmePluginError) throw error
      throw target === 'folder'
        ? fail('file-folder-open-failed', '文件夹打开失败，请重试')
        : fail('file-open-failed', '文件打开失败，请重试')
    } finally {
      this.host.controllers.delete(controller)
    }
  }

  async files(): Promise<ArkmeLocalFile[]> {
    const state = await this.state(await this.host.ports.currentUser())
    return Object.values(state.files).map(publicFile)
  }

  async remove(ref: string): Promise<void> {
    const userId = await this.host.ports.currentUser()
    await this.exclusive(async () => {
      const state = await this.state(userId)
      await this.host.assertUser(userId)
      if (state.tasks.some(task => task.fileRefs.includes(ref)) || (state.teamSends ?? []).some(task => task.state !== 'cancelled' && task.fileRefs.includes(ref))) {
        throw fail('file-in-use', '文件仍被本地发送任务引用，请先移除该任务')
      }
      if (this.host.isUploading(userId, ref)) throw fail('file-in-use', '文件正在上传，请稍后移除')
      if ((await this.host.ports.retainedFileRefs?.(userId))?.includes(ref)) throw fail('file-in-use', '文件仍被重新编辑草稿引用，请先从草稿移除')
      if (!state.files[ref]) return
      await this.writeState(
        userId,
        'state.json',
        () => {
          const { textTasks: _text, ...current } = state
          const nextFiles = { ...current.files }
          delete nextFiles[ref]
          return { ...current, files: nextFiles }
        },
        { onCommitted: () => { delete state.files[ref] } },
      )
      await tryUnlink(this.path(userId, ref), 'remove-local-file')
      await rm(this.openDirectory(userId, ref), { recursive: true, force: true })
    })
  }

  async stageBytes(contentBase64: string, metadata: Omit<Metadata, 'size'>): Promise<ArkmeLocalFile> {
    if (contentBase64.length > Math.ceil(ARKME_TOOL_FILE_MAX_BYTES / 3) * 4 || !/^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/.test(contentBase64)) {
      throw fail('file-tool-input-invalid', '工具暂存只接受最多 64 KiB 的 Base64 内容，不接受本机路径')
    }
    const data = Buffer.from(contentBase64, 'base64')
    if (data.length > ARKME_TOOL_FILE_MAX_BYTES) throw fail('file-tool-input-invalid', '工具暂存文件超过 64 KiB')
    const userId = await this.host.ports.currentUser()
    await this.state(userId)
    const temporary = join(this.root(userId), `${randomUUID()}.import`)
    try {
      await writeFile(temporary, data, { mode: 0o600, flag: 'wx' })
      await this.host.assertUser(userId)
      return await this.stageLocal(temporary, { ...metadata, size: data.length }, userId, undefined, false, 'local')
    } finally {
      await tryUnlink(temporary, 'stage-bytes-temp')
    }
  }
}
