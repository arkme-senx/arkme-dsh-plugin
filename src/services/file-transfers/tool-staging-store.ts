import { createHash, randomUUID } from 'node:crypto'
import { constants } from 'node:fs'
import { chmod, copyFile, lstat, mkdir, open, readdir, readFile, rename, unlink, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import {
  arkmeNormalizedFileMimeType,
  arkmePickedFileKind,
  type ArkmeFilePolicy,
  type ArkmeLocalFile,
  type ArkmeToolStagePreparedBatch,
  type ArkmeToolStageSnapshotCreated,
} from '../../file-transfer-contract.js'
import { ArkmePluginError } from '../service.js'
import type { LocalFileRepository } from './local-repository.js'
import {
  REF,
  TOOL_STAGING_COMMIT_REFS_FILE,
  TOOL_STAGING_CONSUMED_HISTORY_LIMIT,
  TOOL_STAGING_HEAD_BYTES,
  TOOL_STAGING_MAX_BATCHES_PER_USER,
  TOOL_STAGING_MAX_BYTES_PER_USER,
  TOOL_STAGING_PRUNE_SCAN_LIMIT,
  UUID,
  fail,
  ignoreCleanupError,
  publicFile,
  readPhotoPresentation,
  readVideoDurationSec,
  tryCloseHandle,
  tryRm,
  tryUnlink,
  type Metadata,
  type StoredFile,
  type ToolStagingBatchLedger,
} from './shared.js'

export interface ToolStagingStoreHost {
  directory: string
  policy: ArkmeFilePolicy
  repo: LocalFileRepository
  toolStagingTtlMs: number
  now: () => number
  isClosed(): boolean
  assertUser(userId: number, signal?: AbortSignal): Promise<void>
}

/**
 * Single owner for DSH tool staging snapshots, TTL timers, crash-leftover recovery,
 * and per-user serialized quota locking with guaranteed reservation/in-flight release.
 */
export class ToolStagingStore {
  private readonly toolStagingBatches = new Map<string, ToolStagingBatchLedger>()
  private readonly consumedToolStagingBatches = new Set<string>()
  private readonly toolStagingQuotaLocks = new Map<number, Promise<unknown>>()

  constructor(private readonly host: ToolStagingStoreHost) {}

  private toolStagingUserRoot(userId: number): string {
    return join(this.host.directory, '.tool-staging', String(userId))
  }

  private toolStagingBatchDirectory(userId: number, batchId: string): string {
    if (!UUID.test(batchId)) throw fail('file-stage-batch-invalid', '暂存快照批次标识无效')
    return join(this.toolStagingUserRoot(userId), batchId)
  }

  private toolStagingSnapshotPath(userId: number, batchId: string, snapshotId: string): string {
    if (!UUID.test(snapshotId)) throw fail('file-stage-snapshot-invalid', '暂存快照标识无效')
    return join(this.toolStagingBatchDirectory(userId, batchId), `${snapshotId}.snap`)
  }

  private toolStagingBatchKey(userId: number, batchId: string): string {
    return `${String(userId)}:${batchId}`
  }

  private withToolStagingQuotaLock<T>(userId: number, action: () => Promise<T>): Promise<T> {
    const previous = this.toolStagingQuotaLocks.get(userId) ?? Promise.resolve()
    const run = previous.catch(() => undefined).then(action)
    const tail = run.then(() => undefined, () => undefined)
    this.toolStagingQuotaLocks.set(userId, tail)
    void tail.finally(() => {
      if (this.toolStagingQuotaLocks.get(userId) === tail) this.toolStagingQuotaLocks.delete(userId)
    })
    return run
  }

  private mapToolStagingFsError(error: unknown, fallbackMessage: string): ArkmePluginError {
    if (error instanceof ArkmePluginError) return error
    if (error instanceof Error && error.name === 'AbortError') throw error
    const code = (error as NodeJS.ErrnoException | undefined)?.code
    if (code === 'ENOSPC') return fail('file-cache-full', '本地磁盘空间不足，请清理后重试')
    return fail('file-stage-io-failed', fallbackMessage)
  }

  private armToolStagingBatchTimer(entry: ToolStagingBatchLedger): void {
    if (entry.timer !== undefined) clearTimeout(entry.timer)
    if (this.host.isClosed()) {
      entry.timer = undefined
      return
    }
    const delayMs = Math.min(2_147_483_647, Math.max(1, entry.createdAtMillis + this.host.toolStagingTtlMs - this.host.now()))
    entry.timer = setTimeout(() => {
      entry.timer = undefined
      if (this.host.isClosed()) return
      const current = this.toolStagingBatches.get(this.toolStagingBatchKey(entry.userId, entry.batchId))
      if (current !== entry || current.inFlightOps > 0) return
      void this.discardBatch(entry.userId, entry.batchId).catch(error => {
        ignoreCleanupError('tool-staging-ttl-discard', error)
      })
    }, delayMs)
    entry.timer.unref?.()
  }

  private recordConsumedToolStagingBatch(batchKey: string): void {
    this.consumedToolStagingBatches.add(batchKey)
    if (this.consumedToolStagingBatches.size > TOOL_STAGING_CONSUMED_HISTORY_LIMIT) {
      const oldest = this.consumedToolStagingBatches.values().next().value
      if (oldest !== undefined) this.consumedToolStagingBatches.delete(oldest)
    }
  }

  dispose(): void {
    for (const entry of [...this.toolStagingBatches.values()]) {
      if (entry.timer !== undefined) {
        clearTimeout(entry.timer)
        entry.timer = undefined
      }
      if (entry.inFlightOps > 0) continue
      this.toolStagingBatches.delete(this.toolStagingBatchKey(entry.userId, entry.batchId))
      void tryRm(this.toolStagingBatchDirectory(entry.userId, entry.batchId), 'tool-staging-dispose-batch')
    }
  }

  async createSnapshot(
    expectedUserId: number,
    batchId: string,
    source: Uint8Array | AsyncIterable<Uint8Array>,
    options: { maxBytes: number; expectedBytes?: number; signal?: AbortSignal },
  ): Promise<ArkmeToolStageSnapshotCreated> {
    if (!Number.isSafeInteger(expectedUserId) || expectedUserId <= 0) throw fail('file-expected-user-invalid', '文件暂存的预期账号无效')
    await this.host.assertUser(expectedUserId, options.signal)
    if (!Number.isSafeInteger(options.maxBytes) || options.maxBytes <= 0) throw fail('file-input-invalid', '文件大小限制无效')
    const batchDir = this.toolStagingBatchDirectory(expectedUserId, batchId)
    const batchKey = this.toolStagingBatchKey(expectedUserId, batchId)

    const reservation = await this.withToolStagingQuotaLock(expectedUserId, async () => {
      options.signal?.throwIfAborted()
      await this.pruneUnlocked(expectedUserId)
      const usage = await this.measureUsageUnlocked(expectedUserId, batchId)
      if (!usage.hasCurrentBatch && usage.batchCount >= TOOL_STAGING_MAX_BATCHES_PER_USER) {
        throw fail('file-stage-busy', '等待确认的文件暂存批次过多，请先确认或稍后重试')
      }
      const remainingBudget = TOOL_STAGING_MAX_BYTES_PER_USER - usage.totalBytes
      const hasKnownBytes = options.expectedBytes !== undefined
        && Number.isSafeInteger(options.expectedBytes)
        && options.expectedBytes > 0
      if (hasKnownBytes && options.expectedBytes! > options.maxBytes) {
        throw fail('file-input-invalid', `文件超出大小限制（${Math.floor(options.maxBytes / 1024 / 1024)} MiB）`)
      }
      const requestedReserve = hasKnownBytes
        ? options.expectedBytes!
        : Math.min(options.maxBytes, remainingBudget)
      if (remainingBudget <= 0 || requestedReserve <= 0 || requestedReserve > remainingBudget) {
        throw fail('file-cache-full', '待确认暂存空间不足，请先处理或等待过期后重试')
      }
      let entry = this.toolStagingBatches.get(batchKey)
      if (entry === undefined) {
        entry = {
          userId: expectedUserId,
          batchId,
          committedBytes: 0,
          reservedBytes: 0,
          inFlightOps: 0,
          createdAtMillis: this.host.now(),
        }
        this.toolStagingBatches.set(batchKey, entry)
      }
      entry.reservedBytes += requestedReserve
      entry.inFlightOps += 1
      this.armToolStagingBatchTimer(entry)
      return {
        entry,
        reservedBytes: requestedReserve,
        effectiveMaxBytes: Math.min(options.maxBytes, requestedReserve),
      }
    })

    const snapshotId = randomUUID()
    const snapshotPath = this.toolStagingSnapshotPath(expectedUserId, batchId, snapshotId)
    let handle: Awaited<ReturnType<typeof open>> | undefined
    let committed = false
    let size = 0
    try {
      try {
        await mkdir(this.toolStagingUserRoot(expectedUserId), { recursive: true, mode: 0o700 })
        await mkdir(batchDir, { recursive: true, mode: 0o700 })
        handle = await open(snapshotPath, 'wx', 0o600)
      } catch (error) {
        throw this.mapToolStagingFsError(error, '无法创建本地临时文件快照，请检查本地目录权限与磁盘空间')
      }
      const hash = createHash('sha256')
      const headChunks: Uint8Array[] = []
      let headBytes = 0
      const appendChunk = async (chunk: Uint8Array) => {
        options.signal?.throwIfAborted()
        if (chunk.byteLength === 0) return
        size += chunk.byteLength
        if (size > reservation.effectiveMaxBytes) {
          throw fail('file-input-invalid', size > options.maxBytes
            ? `文件超出大小限制（${Math.floor(options.maxBytes / 1024 / 1024)} MiB）`
            : '待确认暂存空间不足，请先处理或等待过期后重试')
        }
        hash.update(chunk)
        if (headBytes < TOOL_STAGING_HEAD_BYTES) {
          const take = Math.min(chunk.byteLength, TOOL_STAGING_HEAD_BYTES - headBytes)
          headChunks.push(Uint8Array.from(chunk.subarray(0, take)))
          headBytes += take
        }
        try {
          await handle!.write(chunk)
        } catch (error) {
          throw this.mapToolStagingFsError(error, '写入本地临时文件快照失败，请检查磁盘空间后重试')
        }
      }
      if (source instanceof Uint8Array) {
        await appendChunk(source)
      } else {
        for await (const chunk of source) {
          await appendChunk(chunk)
        }
      }
      if (size <= 0) throw fail('file-input-invalid', '文件为空，无法暂存')
      await this.host.assertUser(expectedUserId, options.signal)
      committed = true
      return {
        snapshotId,
        size,
        sha256: hash.digest('hex'),
        head: headChunks.length === 1 ? headChunks[0]! : new Uint8Array(Buffer.concat(headChunks)),
      }
    } catch (error) {
      await tryCloseHandle(handle, 'tool-staging-create-handle')
      handle = undefined
      await tryUnlink(snapshotPath, 'tool-staging-create-rollback')
      throw this.mapToolStagingFsError(error, '暂存文件快照失败，请重试')
    } finally {
      await tryCloseHandle(handle, 'tool-staging-create-handle')
      let released = false
      const releaseReservation = () => {
        if (released) return
        released = true
        reservation.entry.reservedBytes = Math.max(0, reservation.entry.reservedBytes - reservation.reservedBytes)
        reservation.entry.inFlightOps = Math.max(0, reservation.entry.inFlightOps - 1)
      }
      try {
        await this.withToolStagingQuotaLock(expectedUserId, async () => {
          releaseReservation()
          const entry = this.toolStagingBatches.get(batchKey)
          if (entry !== reservation.entry) {
            // Batch was discarded/cleared while streaming; remove the detached snapshot file.
            await tryUnlink(snapshotPath, 'tool-staging-detached-snapshot')
            return
          }
          if (committed) {
            entry.committedBytes += size
            this.armToolStagingBatchTimer(entry)
          } else if (entry.committedBytes === 0 && entry.inFlightOps === 0) {
            if (entry.timer !== undefined) clearTimeout(entry.timer)
            this.toolStagingBatches.delete(batchKey)
            await tryRm(batchDir, 'tool-staging-create-empty-batch')
          }
        })
      } catch (error) {
        // Never allow reservation counters to leak if lock scheduling or timer/FS cleanup throws.
        releaseReservation()
        if (!committed && this.toolStagingBatches.get(batchKey) === reservation.entry
          && reservation.entry.committedBytes === 0 && reservation.entry.inFlightOps === 0) {
          if (reservation.entry.timer !== undefined) clearTimeout(reservation.entry.timer)
          this.toolStagingBatches.delete(batchKey)
        }
        ignoreCleanupError('tool-staging-create-release', error)
      }
    }
  }

  async commitSnapshot(
    batch: ArkmeToolStagePreparedBatch,
    signal?: AbortSignal,
  ): Promise<ArkmeLocalFile[]> {
    const batchDir = this.toolStagingBatchDirectory(batch.expectedUserId, batch.batchId)
    const batchKey = this.toolStagingBatchKey(batch.expectedUserId, batch.batchId)
    const publishedTargetPaths: string[] = []
    let batchCommitted = false
    let rollbackClean = true
    let rejectedAsConsumed = false
    let ledgerEntry: ToolStagingBatchLedger | undefined

    try {
      signal?.throwIfAborted()
      if (batch.version !== 1 || !Number.isSafeInteger(batch.expectedUserId) || batch.expectedUserId <= 0) {
        throw fail('file-stage-batch-invalid', '暂存确认上下文无效，请重新发起')
      }
      if (this.host.now() > batch.expiresAtMillis) {
        throw fail('file-stage-expired', '文件暂存确认已过期，请重新发起')
      }
      await this.host.assertUser(batch.expectedUserId, signal)
      if (!Array.isArray(batch.items) || batch.items.length === 0 || batch.items.length > this.host.policy.maxAttachments) {
        throw fail('file-stage-batch-invalid', `单次最多暂存 1 至 ${String(this.host.policy.maxAttachments)} 个文件`)
      }

      ledgerEntry = await this.withToolStagingQuotaLock(batch.expectedUserId, async () => {
        if (this.consumedToolStagingBatches.has(batchKey)) {
          rejectedAsConsumed = true
          throw fail('file-stage-batch-consumed', '该文件暂存批次已被消费，请勿重复提交')
        }
        let entry = this.toolStagingBatches.get(batchKey)
        if (entry === undefined) {
          entry = {
            userId: batch.expectedUserId,
            batchId: batch.batchId,
            committedBytes: 0,
            reservedBytes: 0,
            inFlightOps: 0,
            createdAtMillis: this.host.now(),
          }
          this.toolStagingBatches.set(batchKey, entry)
        }
        if (entry.timer !== undefined) {
          clearTimeout(entry.timer)
          entry.timer = undefined
        }
        entry.inFlightOps += 1
        this.recordConsumedToolStagingBatch(batchKey)
        return entry
      })

      try {
        await mkdir(this.host.repo.root(batch.expectedUserId), { recursive: true, mode: 0o700 })
      } catch (error) {
        throw this.mapToolStagingFsError(error, '无法准备当前账号本地附件目录')
      }

      const preparedFiles: Array<{ file: StoredFile; stagedPath: string; targetPath: string }> = []
      const seenSnapshotIds = new Set<string>()
      let batchSize = 0
      const openFlags = constants.O_RDONLY
        | (typeof constants.O_NOFOLLOW === 'number' ? constants.O_NOFOLLOW : 0)
        | (typeof constants.O_NONBLOCK === 'number' ? constants.O_NONBLOCK : 0)

      for (const item of batch.items) {
        signal?.throwIfAborted()
        if (seenSnapshotIds.has(item.snapshotId)) throw fail('file-stage-snapshot-invalid', '暂存快照标识重复')
        seenSnapshotIds.add(item.snapshotId)
        const snapshotPath = this.toolStagingSnapshotPath(batch.expectedUserId, batch.batchId, item.snapshotId)
        const normalizedMetadata: Metadata = {
          fileName: item.fileName,
          mimeType: arkmeNormalizedFileMimeType(item.mimeType, item.fileName),
          size: item.size,
        }
        this.host.repo.validateMetadata(normalizedMetadata, false)

        const ref = `arkme-file-v1.${randomUUID()}`
        const stagedPath = join(batchDir, `${ref}.commit`)
        const targetPath = this.host.repo.path(batch.expectedUserId, ref)
        let snapHandle: Awaited<ReturnType<typeof open>> | undefined
        let stagedHandle: Awaited<ReturnType<typeof open>> | undefined
        try {
          try {
            snapHandle = await open(snapshotPath, openFlags)
          } catch (error) {
            const code = (error as NodeJS.ErrnoException | undefined)?.code
            if (code === 'ENOENT') throw fail('file-stage-snapshot-missing', '已确认的临时文件快照已失效或被清理，请重新发起')
            if (code === 'ELOOP') throw fail('file-stage-snapshot-corrupt', '已确认的临时文件快照校验失败，请重新发起')
            throw this.mapToolStagingFsError(error, '无法读取已确认的临时文件快照，请重新发起')
          }
          const info = await snapHandle.stat().catch(error => {
            throw this.mapToolStagingFsError(error, '无法核验临时文件快照，请重新发起')
          })
          if (!info.isFile() || info.size !== item.size) {
            throw fail('file-stage-snapshot-corrupt', '已确认的临时文件快照大小校验失败，请重新发起')
          }
          try {
            stagedHandle = await open(stagedPath, 'wx', 0o600)
          } catch (error) {
            throw this.mapToolStagingFsError(error, '无法写入本地附件文件，请检查磁盘空间后重试')
          }

          const hash = createHash('sha256')
          const buffer = Buffer.allocUnsafe(64 * 1024)
          let copied = 0
          for (;;) {
            signal?.throwIfAborted()
            let bytesRead: number
            try {
              ;({ bytesRead } = await snapHandle.read(buffer, 0, buffer.length, copied))
            } catch (error) {
              throw this.mapToolStagingFsError(error, '读取已确认的临时文件快照失败，请重新发起')
            }
            if (bytesRead <= 0) break
            copied += bytesRead
            if (copied > item.size) {
              throw fail('file-stage-snapshot-corrupt', '已确认的临时文件快照大小校验失败，请重新发起')
            }
            const slice = buffer.subarray(0, bytesRead)
            hash.update(slice)
            let written = 0
            while (written < bytesRead) {
              signal?.throwIfAborted()
              let bytesWritten: number
              try {
                ;({ bytesWritten } = await stagedHandle.write(buffer, written, bytesRead - written))
              } catch (error) {
                throw this.mapToolStagingFsError(error, '写入本地附件文件失败，请检查磁盘空间后重试')
              }
              if (bytesWritten <= 0) throw fail('file-stage-io-failed', '写入本地附件文件未完成，请重试')
              written += bytesWritten
            }
          }
          await stagedHandle.close()
          stagedHandle = undefined
          await snapHandle.close()
          snapHandle = undefined

          if (copied !== item.size) {
            throw fail('file-stage-snapshot-corrupt', '已确认的临时文件快照大小校验失败，请重新发起')
          }
          const digest = hash.digest('hex')
          if (digest !== item.sha256) {
            throw fail('file-stage-snapshot-corrupt', '已确认的临时文件快照指纹不一致，请重新发起')
          }
          try {
            await chmod(stagedPath, 0o600)
          } catch (error) {
            throw this.mapToolStagingFsError(error, '设置本地附件权限失败，请重试')
          }

          const fileKind = arkmePickedFileKind(normalizedMetadata.mimeType, normalizedMetadata.fileName)
          const photoPresentation = fileKind === 1 ? await readPhotoPresentation(stagedPath) : {}
          const videoMetadata = fileKind === 3 ? await readVideoDurationSec(stagedPath) : {}
          batchSize += item.size
          preparedFiles.push({
            stagedPath,
            targetPath,
            file: {
              ...normalizedMetadata,
              origin: 'local',
              fileRef: ref,
              fileKind,
              ...photoPresentation,
              ...videoMetadata,
              sha256: digest,
              createdAtMillis: this.host.now(),
            },
          })
        } finally {
          await tryCloseHandle(stagedHandle, 'tool-staging-commit-staged-handle')
          await tryCloseHandle(snapHandle, 'tool-staging-commit-snap-handle')
        }
      }

      const published = await this.host.repo.exclusive(async () => {
        await this.host.assertUser(batch.expectedUserId, signal)
        const state = await this.host.repo.state(batch.expectedUserId)
        await this.host.repo.prune(batch.expectedUserId, state)
        const used = Object.values(state.files)
          .filter(file => file.longArticle !== true)
          .reduce((sum, file) => sum + file.size, 0)
        if (used + batchSize > Math.max(this.host.policy.maxFileBytes * 3, 1024 * 1024 * 1024)) {
          throw fail('file-cache-full', '本地附件空间不足，请移除不再需要的草稿或失败任务')
        }
        await this.host.assertUser(batch.expectedUserId, signal)
        const commitManifestPath = join(batchDir, TOOL_STAGING_COMMIT_REFS_FILE)
        try {
          await writeFile(
            commitManifestPath,
            JSON.stringify({ version: 1, refs: preparedFiles.map(entry => entry.file.fileRef) }),
            { mode: 0o600 },
          )
        } catch (error) {
          throw this.mapToolStagingFsError(error, '无法写入批次提交恢复清单，请重试')
        }
        for (const entry of preparedFiles) {
          try {
            await rename(entry.stagedPath, entry.targetPath)
          } catch (error) {
            if ((error as NodeJS.ErrnoException | undefined)?.code !== 'EXDEV') {
              throw this.mapToolStagingFsError(error, '发布本地附件文件失败，请重试')
            }
            try {
              await copyFile(entry.stagedPath, entry.targetPath)
              await chmod(entry.targetPath, 0o600)
            } catch (copyError) {
              throw this.mapToolStagingFsError(copyError, '发布本地附件文件失败，请重试')
            }
          }
          publishedTargetPaths.push(entry.targetPath)
        }
        const addedFiles: Record<string, StoredFile> = {}
        for (const entry of preparedFiles) addedFiles[entry.file.fileRef] = entry.file
        try {
          await this.host.repo.writeState(
            batch.expectedUserId,
            'state.json',
            () => {
              const { textTasks: _text, ...file } = state
              return { ...file, files: { ...file.files, ...addedFiles } }
            },
            {
              beforeWrite: () => this.host.assertUser(batch.expectedUserId, signal),
              onCommitted: () => { Object.assign(state.files, addedFiles) },
            },
          )
        } catch (error) {
          throw this.mapToolStagingFsError(error, '保存本地附件索引失败，请重试')
        }
        return preparedFiles.map(entry => publicFile(entry.file))
      })
      batchCommitted = true
      return published
    } catch (error) {
      if (!batchCommitted) {
        for (const targetPath of publishedTargetPaths) {
          try {
            await unlink(targetPath)
          } catch (unlinkError) {
            if ((unlinkError as NodeJS.ErrnoException | undefined)?.code !== 'ENOENT') {
              rollbackClean = false
            }
          }
        }
      }
      throw this.mapToolStagingFsError(error, '提交本地暂存文件失败，请重试')
    } finally {
      if (!rejectedAsConsumed) {
        let released = false
        const releaseInFlight = () => {
          if (released || ledgerEntry === undefined) return
          released = true
          ledgerEntry.inFlightOps = Math.max(0, ledgerEntry.inFlightOps - 1)
        }
        try {
          await this.withToolStagingQuotaLock(batch.expectedUserId, async () => {
            releaseInFlight()
            const entry = this.toolStagingBatches.get(batchKey)
            if (entry !== undefined && (ledgerEntry === undefined || entry === ledgerEntry)) {
              if (entry.inFlightOps === 0) {
                if (entry.timer !== undefined) clearTimeout(entry.timer)
                this.toolStagingBatches.delete(batchKey)
              }
            }
            if ((batchCommitted || rollbackClean) && (this.toolStagingBatches.get(batchKey)?.inFlightOps ?? 0) === 0) {
              await tryRm(batchDir, 'tool-staging-commit-cleanup')
            }
          })
        } catch (error) {
          // Guarantee inFlightOps release even if lock scheduling or cleanup throws unexpectedly.
          releaseInFlight()
          if (ledgerEntry !== undefined
            && this.toolStagingBatches.get(batchKey) === ledgerEntry
            && ledgerEntry.inFlightOps === 0) {
            if (ledgerEntry.timer !== undefined) clearTimeout(ledgerEntry.timer)
            this.toolStagingBatches.delete(batchKey)
          }
          ignoreCleanupError('tool-staging-commit-release', error)
        }
      }
    }
  }

  async discardBatch(expectedUserId: number, batchId: string): Promise<void> {
    if (!Number.isSafeInteger(expectedUserId) || expectedUserId <= 0 || !UUID.test(batchId)) return
    const batchKey = this.toolStagingBatchKey(expectedUserId, batchId)
    await this.withToolStagingQuotaLock(expectedUserId, async () => {
      const entry = this.toolStagingBatches.get(batchKey)
      if (entry !== undefined) {
        if (entry.timer !== undefined) clearTimeout(entry.timer)
        this.toolStagingBatches.delete(batchKey)
      }
      await tryRm(this.toolStagingBatchDirectory(expectedUserId, batchId), 'tool-staging-discard-batch')
    })
  }

  async clearForUser(userId: number): Promise<void> {
    if (!Number.isSafeInteger(userId) || userId <= 0) return
    await this.withToolStagingQuotaLock(userId, async () => {
      for (const [key, entry] of [...this.toolStagingBatches.entries()]) {
        if (entry.userId !== userId) continue
        if (entry.timer !== undefined) clearTimeout(entry.timer)
        this.toolStagingBatches.delete(key)
      }
      await tryRm(this.toolStagingUserRoot(userId), 'tool-staging-clear-user')
    })
  }

  async pruneSnapshots(userId: number): Promise<void> {
    if (!Number.isSafeInteger(userId) || userId <= 0) return
    await this.withToolStagingQuotaLock(userId, async () => {
      await this.pruneUnlocked(userId)
    })
  }

  private async recoverAbortedCommitManifest(userId: number, batchPath: string): Promise<boolean> {
    const manifestPath = join(batchPath, TOOL_STAGING_COMMIT_REFS_FILE)
    let raw: string
    try {
      raw = await readFile(manifestPath, 'utf8')
    } catch {
      return false
    }
    let refs: string[] = []
    try {
      const parsed = JSON.parse(raw) as { refs?: unknown }
      if (Array.isArray(parsed.refs)) {
        refs = parsed.refs.filter((value): value is string => typeof value === 'string' && REF.test(value))
      }
    } catch {
      // Invalid manifest still means this batch directory belongs to an aborted commit.
    }
    if (refs.length > 0) {
      const state = await this.host.repo.state(userId).catch(() => undefined)
      if (state === undefined) return true
      let allCleaned = true
      for (const ref of refs) {
        if (state.files[ref] === undefined) {
          try {
            await unlink(this.host.repo.path(userId, ref))
          } catch (error) {
            if ((error as NodeJS.ErrnoException | undefined)?.code !== 'ENOENT') {
              allCleaned = false
            }
          }
        }
      }
      if (!allCleaned) return true
    }
    await tryRm(batchPath, 'tool-staging-aborted-commit')
    return true
  }

  private async pruneUnlocked(userId: number): Promise<void> {
    const cutoff = this.host.now() - this.host.toolStagingTtlMs
    for (const [key, entry] of [...this.toolStagingBatches.entries()]) {
      if (entry.userId !== userId || entry.inFlightOps > 0) continue
      if (entry.createdAtMillis <= cutoff) {
        if (entry.timer !== undefined) clearTimeout(entry.timer)
        this.toolStagingBatches.delete(key)
        await tryRm(this.toolStagingBatchDirectory(userId, entry.batchId), 'tool-staging-prune-expired-ledger')
      }
    }
    const userRoot = this.toolStagingUserRoot(userId)
    const entries = await readdir(userRoot, { withFileTypes: true }).catch(() => [])
    let scanned = 0
    for (const entry of entries) {
      if (++scanned > TOOL_STAGING_PRUNE_SCAN_LIMIT) break
      const key = this.toolStagingBatchKey(userId, entry.name)
      const tracked = this.toolStagingBatches.get(key)
      if (tracked !== undefined && tracked.inFlightOps > 0) continue
      const fullPath = join(userRoot, entry.name)
      const info = await lstat(fullPath).catch(() => undefined)
      if (info === undefined) continue
      if (tracked === undefined && entry.isDirectory() && await this.recoverAbortedCommitManifest(userId, fullPath)) {
        continue
      }
      const expiredByLedger = tracked !== undefined && tracked.createdAtMillis <= cutoff
      const expiredByDisk = tracked === undefined && info.mtimeMs <= cutoff
      if (expiredByLedger || expiredByDisk || !entry.isDirectory()) {
        if (tracked?.timer !== undefined) clearTimeout(tracked.timer)
        this.toolStagingBatches.delete(key)
        await tryRm(fullPath, 'tool-staging-prune-expired-dir')
        continue
      }
      // Track unexpired crash-leftover batch directories so their TTL timer reclaims them without future tool calls.
      if (tracked === undefined && UUID.test(entry.name)) {
        let dirBytes = 0
        const files = await readdir(fullPath, { withFileTypes: true }).catch(() => [])
        for (const file of files) {
          if (!file.isFile()) continue
          const fileInfo = await lstat(join(fullPath, file.name)).catch(() => undefined)
          if (fileInfo?.isFile()) dirBytes += fileInfo.size
        }
        const orphan: ToolStagingBatchLedger = {
          userId,
          batchId: entry.name,
          committedBytes: dirBytes,
          reservedBytes: 0,
          inFlightOps: 0,
          createdAtMillis: Math.min(info.mtimeMs, this.host.now()),
        }
        this.toolStagingBatches.set(key, orphan)
        this.armToolStagingBatchTimer(orphan)
      }
    }
  }

  private async measureUsageUnlocked(userId: number, currentBatchId: string): Promise<{
    batchCount: number
    totalBytes: number
    hasCurrentBatch: boolean
  }> {
    let batchCount = 0
    let totalBytes = 0
    let hasCurrentBatch = false
    const knownBatchIds = new Set<string>()
    for (const entry of this.toolStagingBatches.values()) {
      if (entry.userId !== userId) continue
      knownBatchIds.add(entry.batchId)
      batchCount += 1
      totalBytes += entry.committedBytes + entry.reservedBytes
      if (entry.batchId === currentBatchId) hasCurrentBatch = true
    }
    const userRoot = this.toolStagingUserRoot(userId)
    const entries = await readdir(userRoot, { withFileTypes: true }).catch(() => [])
    for (const entry of entries) {
      if (!entry.isDirectory() || knownBatchIds.has(entry.name)) continue
      batchCount += 1
      if (entry.name === currentBatchId) hasCurrentBatch = true
      const batchPath = join(userRoot, entry.name)
      const files = await readdir(batchPath, { withFileTypes: true }).catch(() => [])
      for (const file of files) {
        if (!file.isFile()) continue
        const info = await lstat(join(batchPath, file.name)).catch(() => undefined)
        if (info?.isFile()) totalBytes += info.size
      }
    }
    return { batchCount, totalBytes, hasCurrentBatch }
  }
}
