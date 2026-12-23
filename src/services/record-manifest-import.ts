import { createHash, randomUUID } from 'node:crypto'
import { appendFile, mkdir, open, readdir, readFile, rename, rm, stat, unlink, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import type { ArkmeSessionCredentials } from '../keychain-store.js'
import {
  computeManifestItemContentHash,
  deriveManifestRecordUid,
  parseManifestItemLine,
  RECORD_MANIFEST_IMPORT_CONTRACT_VERSION,
  RECORD_MANIFEST_IMPORT_MAX_ATTACHMENTS,
  RECORD_MANIFEST_IMPORT_MAX_CONCURRENT_WRITES,
  RECORD_MANIFEST_IMPORT_MAX_ERROR_SAMPLES,
  RECORD_MANIFEST_IMPORT_MAX_HTTP_REQUEST_BYTES,
  RECORD_MANIFEST_IMPORT_MAX_ITEMS,
  RECORD_MANIFEST_IMPORT_MAX_LINE_BYTES,
  RECORD_MANIFEST_IMPORT_MAX_MANIFEST_BYTES,
  RECORD_MANIFEST_IMPORT_PLAN_TTL_MS,
  recordManifestError,
  sanitizeManifestErrorCode,
  sanitizeManifestLabel,
  validateImportBatchId,
  type RecordManifestBatchStatus,
  type RecordManifestCheckpoint,
  type RecordManifestCheckpointItem,
  type RecordManifestImportCancelResult,
  type RecordManifestImportCapabilities,
  type RecordManifestImportCounts,
  type RecordManifestImportErrorSample,
  type RecordManifestImportItemInput,
  type RecordManifestImportPreparedPlan,
  type RecordManifestImportRunResult,
  type RecordManifestImportStatus,
  type RecordManifestImportTargetSummary,
  type RecordManifestNormalizedItem,
  type RecordManifestPrepareStreamInput,
  type RecordManifestPrepareTextInput,
  type RecordManifestStopReason,
  type RecordManifestUploadedAssetRecord,
} from '../record-manifest-import-contract.js'
import { arkmeRichContentPayload } from './chat-service.js'
import { arkmeHashTagContentPayload } from '../hashtag.js'
import { isRecordCreateRejection, type PersonalRecordWriteReceipt } from './record-service.js'
import type { ArkmeSourceRefPayload } from './source-service.js'
import { ArkmePluginError, ArkmeUpstreamResponseError } from './service.js'
import type { ArkmeEnvironment } from '../types.js'

const MAX_ACTIVE_PLANS = 32
const MAX_RETAINED_BATCHES_PER_USER = 50
const CHECKPOINT_COMPACT_EVERY_N = 100
const DEFAULT_MAX_ITEM_RETRIES = 3
const MAX_RETRY_BACKOFF_MS = 8_000
const SNAPSHOT_READ_CHUNK_BYTES = 64 * 1024
const TOPIC_REVERIFY_TTL_MS = 60_000

const AMBIGUOUS_RECORD_ENVELOPE_CODES = new Set([
  'arkme-code-50001',
  'arkme-code-500',
  'arkme-code-502',
  'arkme-code-503',
  'arkme-code-504',
])

interface CompactIdentityRecord {
  schemaVersion: 1
  environment: ArkmeEnvironment
  userId: number
  importBatchId: string
  manifestSha256: string
  updatedAtMillis: number
  totalItems?: number
  currentItemKeys?: string[]
  /** Compact tuple per synced itemKey: [recordUid, contentHash, targetKind, targetOwnerRef, sendAtMillis] */
  items: Record<string, [string, string, 'default' | 'topic', string, number]>
}

function createNullDict<T>(): Record<string, T> {
  return Object.create(null) as Record<string, T>
}

function dictGet<T>(dict: Record<string, T> | undefined, key: string): T | undefined {
  if (dict === undefined || !Object.hasOwn(dict, key)) return undefined
  return dict[key]
}

function dictSet<T>(dict: Record<string, T>, key: string, value: T): void {
  Object.defineProperty(dict, key, {
    value,
    enumerable: true,
    writable: true,
    configurable: true,
  })
}

function toNullDict<T>(raw: Record<string, T> | undefined): Record<string, T> {
  const result = createNullDict<T>()
  if (raw === undefined || raw === null || typeof raw !== 'object') return result
  for (const key of Object.keys(raw)) {
    if (Object.hasOwn(raw, key)) {
      dictSet(result, key, raw[key]!)
    }
  }
  return result
}

function normalizeCheckpoint(raw: RecordManifestCheckpoint): RecordManifestCheckpoint {
  const items = toNullDict<RecordManifestCheckpointItem>(raw.items)
  const uploadedAssetsBySha256 = toNullDict<RecordManifestUploadedAssetRecord>(raw.uploadedAssetsBySha256)
  const currentItemKeys = Array.isArray(raw.currentItemKeys)
    ? raw.currentItemKeys.filter((key): key is string => typeof key === 'string')
    : undefined
  return {
    ...raw,
    ...(currentItemKeys === undefined ? {} : { currentItemKeys }),
    uploadedAssetsBySha256,
    items,
  }
}

interface ResolvedTarget {
  kind: 'default' | 'topic'
  ownerRef: string
  displayName: string
  sourceRef?: string
}

interface InternalPreparedPlan {
  plan: RecordManifestImportPreparedPlan
  snapshotPath?: string
  noopCompleted: boolean
  defaultTargetSourceRef?: string
  resolvedTargetsByRef: Map<string, ResolvedTarget>
  currentItemKeys: string[]
  claimed: boolean
  expiryTimer?: ReturnType<typeof setTimeout> | undefined
}

interface ActiveBatchRun {
  userId: number
  importBatchId: string
  cancelRequested: boolean
  sleepAbortController: AbortController
  settledPromise: Promise<void>
  resolveSettled: () => void
  latestCheckpoint?: RecordManifestCheckpoint | undefined
}

export interface RecordManifestImportDependencies {
  environment: ArkmeEnvironment
  stateDirectory: string
  maxTextLength: number
  markdownQuickNotesEnabled: () => boolean
  requireSession: () => Promise<ArkmeSessionCredentials>
  openSourceRef: (sourceRef: string, expectedUserId: number) => Promise<ArkmeSourceRefPayload>
  verifyWritableTopics: (
    topicUids: ReadonlySet<string>,
    session: ArkmeSessionCredentials,
    signal?: AbortSignal,
  ) => Promise<Map<string, { displayName: string }>>
  currentSenderSnapshot?: (
    session: ArkmeSessionCredentials,
  ) => Promise<{ avatar?: string; nickname?: string } | undefined>
  createPersonalRecord: <T>(
    path: '/api/v1/records/create' | '/api/v1/topics/records/create',
    body: Record<string, unknown>,
    session: ArkmeSessionCredentials,
    signal?: AbortSignal,
    options?: { trackWriteOutcome?: boolean; omitSelfRoleSnapshot?: boolean },
  ) => Promise<T>
  readWriteReceipt: (
    session: ArkmeSessionCredentials,
    recordUid: string,
    signal?: AbortSignal,
  ) => Promise<PersonalRecordWriteReceipt>
  syncCreatedRecordTags?: (
    recordUid: string,
    textContent: string,
    expectedUserId: number,
    signal?: AbortSignal,
    textFormat?: 'plain' | 'markdown',
  ) => Promise<void>
  invalidateRecordProjection?: () => Promise<void>
  now?: () => number
  sleep?: (ms: number, signal?: AbortSignal) => Promise<void>
  concurrency?: number
  maxItemRetries?: number
  planTtlMs?: number
  topicReverifyTtlMs?: number
  maxRetainedBatches?: number
  /** Test-only hook invoked right before appending WAL lines. */
  beforeWalAppend?: () => Promise<void> | void
}

function isAbortError(error: unknown): boolean {
  return error instanceof Error && error.name === 'AbortError'
}

function defaultSleep(ms: number, signal?: AbortSignal): Promise<void> {
  if (signal?.aborted) return Promise.reject(Object.assign(new Error('Aborted'), { name: 'AbortError' }))
  return new Promise<void>((resolve, reject) => {
    const timer = setTimeout(() => {
      signal?.removeEventListener('abort', onAbort)
      resolve()
    }, Math.max(0, ms))
    timer.unref?.()
    const onAbort = () => {
      clearTimeout(timer)
      reject(Object.assign(new Error('Aborted'), { name: 'AbortError' }))
    }
    signal?.addEventListener('abort', onAbort, { once: true })
  })
}

function accountStopReasonFromError(error: unknown): 'account_changed' | 'authentication_required' | undefined {
  if (error instanceof ArkmePluginError) {
    if (error.code === 'record-manifest-account-mismatch') return 'account_changed'
    if (error.code === 'login-required' || error.code === 'login-expired' || error.code === 'account-unavailable'
      || error.httpStatus === 401) {
      return 'authentication_required'
    }
  }
  return undefined
}

function isReceiptCompleted(receipt: PersonalRecordWriteReceipt): boolean {
  return receipt.state === 'accepted' && receipt.completionStatus === 'completed'
}

function isReceiptActiveV1(receipt: Extract<PersonalRecordWriteReceipt, { state: 'accepted' }>): boolean {
  return receipt.recordStatus === 1 && receipt.currentVersion === 1
}

function isRetryableWriteError(error: unknown): { retryable: boolean; outcomeUnknown: boolean; code: string } {
  if (error instanceof ArkmeUpstreamResponseError) {
    const http = error.httpStatus
    const ambiguousEnvelope = AMBIGUOUS_RECORD_ENVELOPE_CODES.has(error.code)
    const outcomeUnknown = Boolean(
      error.writeOutcomeUnknown === true
      || ambiguousEnvelope
      || http === 408
      || http >= 500
      || error.upstreamStatus === 408
      || (error.upstreamStatus !== undefined && error.upstreamStatus >= 500),
    )
    const retryable = Boolean(error.retryable || http === 429 || http >= 500 || outcomeUnknown)
    return { retryable, outcomeUnknown, code: sanitizeManifestErrorCode(error.code) }
  }
  if (error instanceof ArkmePluginError) {
    const http = error.httpStatus
    const ambiguousEnvelope = AMBIGUOUS_RECORD_ENVELOPE_CODES.has(error.code)
    const outcomeUnknown = Boolean(
      error.writeOutcomeUnknown === true
      || ambiguousEnvelope
      || http === 408
      || http >= 500
      || error.upstreamStatus === 408
      || (error.upstreamStatus !== undefined && error.upstreamStatus >= 500),
    )
    const retryable = Boolean(error.retryable || http === 429 || http >= 500 || outcomeUnknown)
    return { retryable, outcomeUnknown, code: sanitizeManifestErrorCode(error.code) }
  }
  if (error instanceof Error) {
    return { retryable: true, outcomeUnknown: true, code: 'record-manifest-network-error' }
  }
  return { retryable: false, outcomeUnknown: false, code: 'record-manifest-write-failed' }
}

function recordErrorSample(
  errorCodeCounts: Record<string, number>,
  errorSamples: RecordManifestImportErrorSample[],
  sample: RecordManifestImportErrorSample,
): void {
  const code = sanitizeManifestErrorCode(sample.code)
  const prev = dictGet(errorCodeCounts, code) ?? 0
  dictSet(errorCodeCounts, code, prev + 1)
  if (errorSamples.length < RECORD_MANIFEST_IMPORT_MAX_ERROR_SAMPLES) {
    errorSamples.push({
      ...(sample.line === undefined ? {} : { line: sample.line }),
      ...(sample.itemKey === undefined ? {} : { itemKey: sample.itemKey }),
      code,
    })
  }
}

function plainErrorCodeCounts(dict: Record<string, number>): Record<string, number> {
  const out: Record<string, number> = {}
  for (const key of Object.keys(dict)) {
    if (Object.hasOwn(dict, key)) out[key] = dict[key]!
  }
  return out
}

function summarizeCheckpointCounts(
  checkpoint: RecordManifestCheckpoint,
): {
  counts: RecordManifestImportCounts
  errorCodeCounts: Record<string, number>
  errorSamples: RecordManifestImportErrorSample[]
} {
  const counts: RecordManifestImportCounts = {
    synced: 0,
    alreadySynced: 0,
    failed: 0,
    conflict: 0,
    uncertain: 0,
    pending: 0,
    cancelled: 0,
  }
  const errorCodeCounts = createNullDict<number>()
  const errorSamples: RecordManifestImportErrorSample[] = []
  const isCancelledBatch = checkpoint.status === 'cancelled'
  const scopedKeys = checkpoint.currentItemKeys !== undefined
    ? checkpoint.currentItemKeys
    : Object.keys(checkpoint.items)

  let accounted = 0
  for (const key of scopedKeys) {
    accounted += 1
    const item = dictGet(checkpoint.items, key)
    if (item === undefined || item.writeState === 'pending') {
      if (isCancelledBatch) counts.cancelled += 1
      else counts.pending += 1
      continue
    }
    if (item.writeState === 'synced') {
      counts.synced += 1
    } else if (item.writeState === 'failed') {
      counts.failed += 1
      recordErrorSample(errorCodeCounts, errorSamples, {
        itemKey: item.itemKey,
        code: item.lastErrorCode ?? 'record-manifest-write-failed',
      })
    } else if (item.writeState === 'conflict') {
      counts.conflict += 1
      recordErrorSample(errorCodeCounts, errorSamples, {
        itemKey: item.itemKey,
        code: item.lastErrorCode ?? 'record-manifest-conflict',
      })
    } else if (item.writeState === 'uncertain') {
      counts.uncertain += 1
      recordErrorSample(errorCodeCounts, errorSamples, {
        itemKey: item.itemKey,
        code: item.lastErrorCode ?? 'record-manifest-outcome-unknown',
      })
    }
  }

  const untracked = Math.max(0, checkpoint.totalItems - accounted)
  if (untracked > 0) {
    if (isCancelledBatch) counts.cancelled += untracked
    else counts.pending += untracked
  }

  return { counts, errorCodeCounts: plainErrorCodeCounts(errorCodeCounts), errorSamples }
}

/**
 * Stream raw UTF-8 byte chunks into individual JSONL lines without ever splitting
 * multi-byte UTF-8 sequences across chunk boundaries and while enforcing strict
 * per-line and total byte bounds before allocating unbounded buffers.
 */
async function* iterateBoundedUtf8Lines(
  stream: AsyncIterable<Uint8Array>,
  options: {
    maxLineBytes: number
    maxTotalBytes: number
    onChunk?: (chunk: Uint8Array) => Promise<void> | void
    signal?: AbortSignal
  },
): AsyncGenerator<{ lineNumber: number; text: string }> {
  const decoder = new TextDecoder('utf-8', { fatal: true })
  let lineChunks: Uint8Array[] = []
  let lineBytes = 0
  let totalBytes = 0
  let lineNumber = 0

  const flushLine = (): { lineNumber: number; text: string } | undefined => {
    lineNumber += 1
    if (lineBytes === 0) {
      lineChunks = []
      return undefined
    }
    const merged = lineChunks.length === 1 ? lineChunks[0]! : Buffer.concat(lineChunks)
    lineChunks = []
    lineBytes = 0
    // Strip trailing \r for CRLF line endings before UTF-8 decoding.
    const trimmedCr = merged.byteLength > 0 && merged[merged.byteLength - 1] === 0x0d
      ? merged.subarray(0, merged.byteLength - 1)
      : merged
    let text: string
    try {
      text = decoder.decode(trimmedCr)
    } catch {
      throw recordManifestError('record-manifest-utf8-invalid', `清单第 ${String(lineNumber)} 行包含无效 UTF-8 字节`)
    }
    if (lineNumber === 1 && text.startsWith('\uFEFF')) {
      text = text.slice(1)
    }
    if (text.trim() === '') return undefined
    return { lineNumber, text }
  }

  for await (const rawChunk of stream) {
    options.signal?.throwIfAborted()
    if (rawChunk.byteLength === 0) continue
    totalBytes += rawChunk.byteLength
    if (totalBytes > options.maxTotalBytes) {
      throw recordManifestError(
        'record-manifest-too-large',
        `清单大小超出上限（${String(Math.floor(options.maxTotalBytes / (1024 * 1024)))} MiB）`,
        false,
        413,
      )
    }
    await options.onChunk?.(rawChunk)

    let start = 0
    for (let index = 0; index < rawChunk.byteLength; index += 1) {
      if (rawChunk[index] === 0x0a) {
        const piece = rawChunk.subarray(start, index)
        if (piece.byteLength > 0) {
          lineBytes += piece.byteLength
          if (lineBytes > options.maxLineBytes) {
            throw recordManifestError(
              'record-manifest-line-too-large',
              `清单第 ${String(lineNumber + 1)} 行超出单行上限（${String(Math.floor(options.maxLineBytes / 1024))} KiB）`,
            )
          }
          lineChunks.push(Uint8Array.from(piece))
        }
        const emitted = flushLine()
        if (emitted !== undefined) yield emitted
        start = index + 1
      }
    }
    if (start < rawChunk.byteLength) {
      const tail = rawChunk.subarray(start)
      lineBytes += tail.byteLength
      if (lineBytes > options.maxLineBytes) {
        throw recordManifestError(
          'record-manifest-line-too-large',
          `清单第 ${String(lineNumber + 1)} 行超出单行上限（${String(Math.floor(options.maxLineBytes / 1024))} KiB）`,
        )
      }
      lineChunks.push(Uint8Array.from(tail))
    }
  }

  if (lineBytes > 0) {
    const emitted = flushLine()
    if (emitted !== undefined) yield emitted
  }
}

async function* streamSnapshotFileChunks(
  snapshotPath: string,
  signal?: AbortSignal,
): AsyncGenerator<Uint8Array> {
  const handle = await open(snapshotPath, 'r')
  try {
    const buffer = Buffer.allocUnsafe(SNAPSHOT_READ_CHUNK_BYTES)
    let position = 0
    for (;;) {
      signal?.throwIfAborted()
      const { bytesRead } = await handle.read(buffer, 0, buffer.length, position)
      if (bytesRead <= 0) break
      position += bytesRead
      yield Uint8Array.from(buffer.subarray(0, bytesRead))
    }
  } finally {
    await handle.close().catch(() => {})
  }
}

async function hashFileSha256(filePath: string, signal?: AbortSignal): Promise<{ sha256: string; bytes: number }> {
  const hash = createHash('sha256')
  let bytes = 0
  for await (const chunk of streamSnapshotFileChunks(filePath, signal)) {
    hash.update(chunk)
    bytes += chunk.byteLength
  }
  return { sha256: hash.digest('hex'), bytes }
}

async function* stringToByteChunks(text: string): AsyncGenerator<Uint8Array> {
  const buf = Buffer.from(text, 'utf8')
  for (let offset = 0; offset < buf.byteLength; offset += SNAPSHOT_READ_CHUNK_BYTES) {
    yield buf.subarray(offset, Math.min(buf.byteLength, offset + SNAPSHOT_READ_CHUNK_BYTES))
  }
}

function isCheckpointFullySettled(candidate: unknown): candidate is RecordManifestCheckpoint {
  if (candidate === null || typeof candidate !== 'object' || Array.isArray(candidate)) return false
  const cp = candidate as Partial<RecordManifestCheckpoint>
  if (cp.status !== 'completed' || cp.items === null || typeof cp.items !== 'object' || Array.isArray(cp.items)) return false
  for (const key of Object.keys(cp.items)) {
    const item = dictGet(cp.items, key)
    if (item === undefined || item.writeState !== 'synced') return false
  }
  return true
}

function toCompactIdentityRecord(cp: RecordManifestCheckpoint): CompactIdentityRecord {
  const compactItems = createNullDict<[string, string, 'default' | 'topic', string, number]>()
  for (const key of Object.keys(cp.items)) {
    const item = dictGet(cp.items, key)
    if (item === undefined || item.writeState !== 'synced') continue
    dictSet(compactItems, key, [
      item.recordUid,
      item.contentHash,
      item.targetKind,
      item.targetOwnerRef,
      item.sendAtMillis,
    ])
  }
  return {
    schemaVersion: 1,
    environment: cp.environment,
    userId: cp.userId,
    importBatchId: cp.importBatchId,
    manifestSha256: cp.manifestSha256,
    updatedAtMillis: cp.updatedAtMillis,
    totalItems: cp.totalItems,
    ...(cp.currentItemKeys === undefined ? {} : { currentItemKeys: [...cp.currentItemKeys] }),
    items: compactItems,
  }
}

function checkpointFromCompactIdentity(identity: CompactIdentityRecord): RecordManifestCheckpoint {
  const items = createNullDict<RecordManifestCheckpointItem>()
  const itemKeys: string[] = []
  for (const key of Object.keys(identity.items)) {
    if (!Object.hasOwn(identity.items, key)) continue
    const tuple = identity.items[key]
    if (!Array.isArray(tuple) || tuple.length < 5) continue
    const [recordUid, contentHash, targetKind, targetOwnerRef, sendAtMillis] = tuple
    dictSet(items, key, {
      itemKey: key,
      recordUid: String(recordUid),
      contentHash: String(contentHash),
      targetKind: targetKind === 'topic' ? 'topic' : 'default',
      targetOwnerRef: String(targetOwnerRef),
      sendAtMillis: Number(sendAtMillis),
      writeState: 'synced',
      attempts: 1,
      updatedAtMillis: identity.updatedAtMillis,
    })
    itemKeys.push(key)
  }
  const activeItemKeys = Array.isArray(identity.currentItemKeys)
    ? identity.currentItemKeys.filter((k): k is string => typeof k === 'string')
    : itemKeys
  const totalItems = typeof identity.totalItems === 'number' && Number.isFinite(identity.totalItems) && identity.totalItems >= 0
    ? Math.trunc(identity.totalItems)
    : activeItemKeys.length
  return {
    schemaVersion: 1,
    environment: identity.environment,
    userId: identity.userId,
    importBatchId: identity.importBatchId,
    manifestSha256: identity.manifestSha256,
    status: 'completed',
    createdAtMillis: identity.updatedAtMillis,
    updatedAtMillis: identity.updatedAtMillis,
    totalItems,
    currentItemKeys: activeItemKeys,
    uploadedAssetsBySha256: createNullDict<RecordManifestUploadedAssetRecord>(),
    items,
  }
}

export class RecordManifestImportOwner {
  private readonly plans = new Map<string, InternalPreparedPlan>()
  private readonly activeTempSnapshotPaths = new Set<string>()
  private readonly activeRuns = new Map<number, ActiveBatchRun>()
  private readonly scavengedUsers = new Set<number>()
  private readonly now: () => number
  private readonly sleep: (ms: number, signal?: AbortSignal) => Promise<void>
  private readonly concurrency: number
  private readonly maxItemRetries: number
  private readonly planTtlMs: number
  private readonly topicReverifyTtlMs: number
  private readonly maxRetainedBatches: number
  private inFlightPrepares = 0
  private disposed = false

  constructor(private readonly deps: RecordManifestImportDependencies) {
    this.now = deps.now ?? Date.now
    this.sleep = deps.sleep ?? defaultSleep
    this.concurrency = Math.max(1, Math.min(
      RECORD_MANIFEST_IMPORT_MAX_CONCURRENT_WRITES,
      Math.trunc(deps.concurrency ?? RECORD_MANIFEST_IMPORT_MAX_CONCURRENT_WRITES),
    ))
    this.maxItemRetries = Math.max(0, Math.min(5, Math.trunc(deps.maxItemRetries ?? DEFAULT_MAX_ITEM_RETRIES)))
    this.planTtlMs = Math.max(1_000, Math.trunc(deps.planTtlMs ?? RECORD_MANIFEST_IMPORT_PLAN_TTL_MS))
    this.topicReverifyTtlMs = Math.max(1_000, Math.trunc(deps.topicReverifyTtlMs ?? TOPIC_REVERIFY_TTL_MS))
    this.maxRetainedBatches = Math.max(1, Math.trunc(deps.maxRetainedBatches ?? MAX_RETAINED_BATCHES_PER_USER))
  }

  capabilities(): RecordManifestImportCapabilities {
    return {
      version: RECORD_MANIFEST_IMPORT_CONTRACT_VERSION,
      maxItems: RECORD_MANIFEST_IMPORT_MAX_ITEMS,
      maxLineBytes: RECORD_MANIFEST_IMPORT_MAX_LINE_BYTES,
      maxManifestBytes: RECORD_MANIFEST_IMPORT_MAX_MANIFEST_BYTES,
      maxHttpRequestBytes: RECORD_MANIFEST_IMPORT_MAX_HTTP_REQUEST_BYTES,
      maxAttachmentsPerItem: RECORD_MANIFEST_IMPORT_MAX_ATTACHMENTS,
      supportsAttachments: false,
    }
  }

  private userRootDir(userId: number): string {
    return join(this.deps.stateDirectory, this.deps.environment, String(userId))
  }

  private plansDir(userId: number): string {
    return join(this.userRootDir(userId), 'plans')
  }

  private batchesDir(userId: number): string {
    return join(this.userRootDir(userId), 'batches')
  }

  private identityDir(userId: number): string {
    return join(this.userRootDir(userId), 'identity')
  }

  private batchHash(importBatchId: string): string {
    return createHash('sha256').update(importBatchId).digest('hex')
  }

  private checkpointPath(userId: number, importBatchId: string): string {
    return join(this.batchesDir(userId), `${this.batchHash(importBatchId)}.json`)
  }

  private walPath(userId: number, importBatchId: string): string {
    return join(this.batchesDir(userId), `${this.batchHash(importBatchId)}.wal.jsonl`)
  }

  private identityPath(userId: number, importBatchId: string): string {
    return join(this.identityDir(userId), `${this.batchHash(importBatchId)}.json`)
  }

  private accountScope(userId: number): string {
    return `${this.deps.environment}:${String(userId)}`
  }

  private assertActive(): void {
    if (this.disposed) {
      throw recordManifestError('record-manifest-owner-disposed', '批量导入服务已停止，请重试', false, 503)
    }
  }

  private async scavengeOrphanPlanSnapshots(userId: number): Promise<void> {
    if (this.scavengedUsers.has(userId)) return
    this.scavengedUsers.add(userId)
    const dir = this.plansDir(userId)
    let entries: string[]
    try {
      entries = await readdir(dir)
    } catch {
      return
    }
    const retained = new Set<string>(this.activeTempSnapshotPaths)
    for (const plan of this.plans.values()) {
      if (plan.snapshotPath !== undefined) retained.add(plan.snapshotPath)
    }
    const cutoffMs = this.now() - this.planTtlMs
    for (const name of entries) {
      if (!name.endsWith('.jsonl.snap') && !name.includes('.jsonl.snap.tmp-')) continue
      const fullPath = join(dir, name)
      if (retained.has(fullPath)) continue
      try {
        const info = await stat(fullPath)
        // Never delete a fresh, un-expired plan snapshot that may belong to another live process/session (R3-001).
        if (info.mtimeMs > cutoffMs) continue
      } catch {
        continue
      }
      await unlink(fullPath).catch(() => {})
    }
  }

  private async requireScopedSession(expectedAccountScope?: string, expectedUserId?: number): Promise<ArkmeSessionCredentials> {
    this.assertActive()
    const session = await this.deps.requireSession()
    if (expectedUserId !== undefined && session.userId !== expectedUserId) {
      throw recordManifestError('record-manifest-account-mismatch', '当前登录账号已切换，已中止批量导入', false, 409)
    }
    if (expectedAccountScope !== undefined && expectedAccountScope.trim() !== this.accountScope(session.userId)) {
      throw recordManifestError('record-manifest-account-mismatch', '账号作用域与当前登录账号不一致，请重新预检', false, 409)
    }
    return session
  }

  private async replayWalOntoCheckpoint(userId: number, importBatchId: string, checkpoint: RecordManifestCheckpoint): Promise<void> {
    let walRaw: string
    try {
      walRaw = await readFile(this.walPath(userId, importBatchId), 'utf8')
    } catch (error) {
      if ((error as NodeJS.ErrnoException | undefined)?.code === 'ENOENT') return
      throw recordManifestError('record-manifest-checkpoint-unreadable', '读取导入增量日志失败', false, 500)
    }
    for (const rawLine of walRaw.split('\n')) {
      const line = rawLine.trim()
      if (line === '') continue
      let parsed: unknown
      try {
        parsed = JSON.parse(line)
      } catch {
        // A partially written trailing line from a hard power-off is ignored safely.
        continue
      }
      if (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed)) continue
      const rec = parsed as Partial<RecordManifestCheckpointItem> & { op?: string }
      if (typeof rec.itemKey !== 'string' || rec.itemKey === '' || typeof rec.recordUid !== 'string' || typeof rec.contentHash !== 'string') continue
      const nextEntry: RecordManifestCheckpointItem = {
        itemKey: rec.itemKey,
        recordUid: rec.recordUid,
        contentHash: rec.contentHash,
        targetKind: rec.targetKind === 'topic' ? 'topic' : 'default',
        targetOwnerRef: typeof rec.targetOwnerRef === 'string' ? rec.targetOwnerRef : '',
        sendAtMillis: typeof rec.sendAtMillis === 'number' ? rec.sendAtMillis : 0,
        writeState: rec.writeState === 'synced' || rec.writeState === 'uncertain' || rec.writeState === 'failed' || rec.writeState === 'conflict' || rec.writeState === 'pending'
          ? rec.writeState
          : 'uncertain',
        attempts: typeof rec.attempts === 'number' ? rec.attempts : 0,
        ...(typeof rec.lastErrorCode === 'string' ? { lastErrorCode: rec.lastErrorCode } : {}),
        updatedAtMillis: typeof rec.updatedAtMillis === 'number' ? rec.updatedAtMillis : checkpoint.updatedAtMillis,
      }
      dictSet(checkpoint.items, nextEntry.itemKey, nextEntry)
      if (nextEntry.updatedAtMillis > checkpoint.updatedAtMillis) {
        checkpoint.updatedAtMillis = nextEntry.updatedAtMillis
      }
    }
  }

  private async readCompactIdentity(userId: number, importBatchId: string): Promise<RecordManifestCheckpoint | undefined> {
    let raw: string
    try {
      raw = await readFile(this.identityPath(userId, importBatchId), 'utf8')
    } catch (error) {
      if ((error as NodeJS.ErrnoException | undefined)?.code === 'ENOENT') return undefined
      throw recordManifestError('record-manifest-checkpoint-unreadable', '读取历史批次幂等索引失败', false, 500)
    }
    let parsed: unknown
    try {
      parsed = JSON.parse(raw)
    } catch {
      throw recordManifestError('record-manifest-checkpoint-corrupt', '历史批次幂等索引已损坏', false, 500)
    }
    if (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed)) return undefined
    const id = parsed as CompactIdentityRecord
    if (id.schemaVersion !== 1 || id.environment !== this.deps.environment
      || id.userId !== userId || id.importBatchId !== importBatchId
      || typeof id.items !== 'object' || id.items === null) {
      throw recordManifestError('record-manifest-checkpoint-corrupt', '历史批次幂等索引元数据不匹配', false, 500)
    }
    return checkpointFromCompactIdentity(id)
  }

  private async readCheckpoint(userId: number, importBatchId: string): Promise<RecordManifestCheckpoint | undefined> {
    const filePath = this.checkpointPath(userId, importBatchId)
    let raw: string
    try {
      raw = await readFile(filePath, 'utf8')
    } catch (error) {
      if ((error as NodeJS.ErrnoException | undefined)?.code === 'ENOENT') {
        // Fall back to permanent compact identity ledger when verbose batch metadata was pruned.
        return await this.readCompactIdentity(userId, importBatchId)
      }
      throw recordManifestError('record-manifest-checkpoint-unreadable', '读取导入断点状态失败', false, 500)
    }
    let parsed: unknown
    try {
      parsed = JSON.parse(raw)
    } catch {
      throw recordManifestError('record-manifest-checkpoint-corrupt', '导入断点文件已损坏，请核对后使用新批次 ID', false, 500)
    }
    if (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed)) {
      throw recordManifestError('record-manifest-checkpoint-corrupt', '导入断点文件格式无效', false, 500)
    }
    const checkpoint = parsed as RecordManifestCheckpoint
    if (checkpoint.schemaVersion !== 1 || checkpoint.environment !== this.deps.environment
      || checkpoint.userId !== userId || checkpoint.importBatchId !== importBatchId
      || typeof checkpoint.items !== 'object' || checkpoint.items === null || Array.isArray(checkpoint.items)) {
      throw recordManifestError('record-manifest-checkpoint-corrupt', '导入断点元数据与当前批次不匹配', false, 500)
    }
    const normalized = normalizeCheckpoint(checkpoint)
    await this.replayWalOntoCheckpoint(userId, importBatchId, normalized)
    return normalized
  }

  private async writeCheckpointAtomicSerialized(userId: number, importBatchId: string, encoded: string, clearWal = false): Promise<void> {
    const dir = this.batchesDir(userId)
    await mkdir(dir, { recursive: true, mode: 0o700 })
    const target = this.checkpointPath(userId, importBatchId)
    const tempPath = `${target}.tmp-${randomUUID()}`
    try {
      await writeFile(tempPath, encoded, { encoding: 'utf8', mode: 0o600 })
      await rename(tempPath, target)
    } catch (error) {
      await unlink(tempPath).catch(() => {})
      throw error
    }
    if (clearWal) {
      await unlink(this.walPath(userId, importBatchId)).catch(() => {})
    }
  }

  private async appendWalChunk(userId: number, importBatchId: string, ndjsonChunk: string): Promise<void> {
    await this.deps.beforeWalAppend?.()
    const dir = this.batchesDir(userId)
    await mkdir(dir, { recursive: true, mode: 0o700 })
    await appendFile(this.walPath(userId, importBatchId), ndjsonChunk, { encoding: 'utf8', mode: 0o600 })
  }

  private async archiveCompactIdentity(cp: RecordManifestCheckpoint): Promise<void> {
    const dir = this.identityDir(cp.userId)
    await mkdir(dir, { recursive: true, mode: 0o700 })
    const target = this.identityPath(cp.userId, cp.importBatchId)
    const tempPath = `${target}.tmp-${randomUUID()}`
    const encoded = JSON.stringify(toCompactIdentityRecord(cp))
    try {
      await writeFile(tempPath, encoded, { encoding: 'utf8', mode: 0o600 })
      await rename(tempPath, target)
    } catch (error) {
      await unlink(tempPath).catch(() => {})
      throw error
    }
  }

  private async pruneOldCheckpoints(userId: number, keepBatchId: string): Promise<void> {
    const dir = this.batchesDir(userId)
    let entries: string[]
    try {
      entries = await readdir(dir)
    } catch {
      return
    }
    const keepFile = `${this.batchHash(keepBatchId)}.json`
    const jsonFiles = entries.filter(name => name.endsWith('.json') && !name.endsWith('.wal.jsonl'))
    if (jsonFiles.length <= this.maxRetainedBatches) return

    const candidates: Array<{ file: string; mtimeMs: number; checkpoint: RecordManifestCheckpoint }> = []
    for (const file of jsonFiles) {
      if (file === keepFile) continue
      const fullPath = join(dir, file)
      try {
        const info = await stat(fullPath)
        const raw = await readFile(fullPath, 'utf8')
        const parsed = JSON.parse(raw) as unknown
        if (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed)) continue
        const cp = parsed as RecordManifestCheckpoint
        if (cp.schemaVersion !== 1 || cp.environment !== this.deps.environment
          || cp.userId !== userId || typeof cp.importBatchId !== 'string') continue
        const normalized = normalizeCheckpoint(cp)
        await this.replayWalOntoCheckpoint(userId, normalized.importBatchId, normalized)
        // Never auto-prune unsettled, cancelled, failed, or uncertain batches.
        if (!isCheckpointFullySettled(normalized)) continue
        candidates.push({ file: fullPath, mtimeMs: info.mtimeMs, checkpoint: normalized })
      } catch {
        // Ignore unreadable/vanished entries during cleanup.
      }
    }
    candidates.sort((a, b) => a.mtimeMs - b.mtimeMs)
    const toRemove = Math.max(0, jsonFiles.length - this.maxRetainedBatches)
    for (let index = 0; index < Math.min(toRemove, candidates.length); index += 1) {
      const candidate = candidates[index]!
      // Preserve permanent compact identity facts (recordUid + contentHash + synced) BEFORE removing verbose batch file!
      try {
        await this.archiveCompactIdentity(candidate.checkpoint)
        await unlink(candidate.file).catch(() => {})
        await unlink(this.walPath(userId, candidate.checkpoint.importBatchId)).catch(() => {})
      } catch {
        // If identity archive fails, retain the original batch file untouched.
      }
    }
  }

  private clearExpiredPlans(): void {
    const now = this.now()
    for (const [planRef, entry] of [...this.plans.entries()]) {
      if (!entry.claimed && entry.plan.expiresAtMillis <= now) {
        this.deletePlanEntry(planRef, entry)
      }
    }
  }

  private deletePlanEntry(planRef: string, entry: InternalPreparedPlan): void {
    this.plans.delete(planRef)
    if (entry.expiryTimer !== undefined) {
      clearTimeout(entry.expiryTimer)
      entry.expiryTimer = undefined
    }
    if (entry.snapshotPath !== undefined) {
      void unlink(entry.snapshotPath).catch(() => {})
    }
  }

  async prepareFromText(input: RecordManifestPrepareTextInput, signal?: AbortSignal): Promise<RecordManifestImportPreparedPlan> {
    const hasJsonl = typeof input.manifestJsonl === 'string'
    const hasItems = Array.isArray(input.items)
    if (hasJsonl === hasItems) {
      throw recordManifestError('record-manifest-input-invalid', '必须且只能提供 manifestJsonl 或 items 之一')
    }
    let jsonlText: string
    if (hasJsonl) {
      jsonlText = input.manifestJsonl!
    } else {
      const items = input.items! as readonly RecordManifestImportItemInput[]
      if (items.length === 0) {
        throw recordManifestError('record-manifest-empty', '导入清单为空，至少需要 1 条记录')
      }
      if (items.length > RECORD_MANIFEST_IMPORT_MAX_ITEMS) {
        throw recordManifestError(
          'record-manifest-too-many-items',
          `单批最多支持导入 ${String(RECORD_MANIFEST_IMPORT_MAX_ITEMS)} 条记录`,
        )
      }
      jsonlText = items.map(item => JSON.stringify(item)).join('\n') + '\n'
    }
    const byteLength = Buffer.byteLength(jsonlText, 'utf8')
    if (byteLength === 0) {
      throw recordManifestError('record-manifest-empty', '导入清单为空，至少需要 1 条记录')
    }
    if (byteLength > RECORD_MANIFEST_IMPORT_MAX_MANIFEST_BYTES) {
      throw recordManifestError(
        'record-manifest-too-large',
        `清单大小超出上限（${String(Math.floor(RECORD_MANIFEST_IMPORT_MAX_MANIFEST_BYTES / (1024 * 1024)))} MiB）`,
        false,
        413,
      )
    }
    return await this.prepareFromStream({
      importBatchId: input.importBatchId,
      stream: stringToByteChunks(jsonlText),
      expectedBytes: byteLength,
      manifestLabel: sanitizeManifestLabel(input.manifestLabel, 'sdk-manifest.jsonl'),
      ...(input.defaultTargetSourceRef === undefined ? {} : { defaultTargetSourceRef: input.defaultTargetSourceRef }),
      ...(input.expectedAccountScope === undefined ? {} : { expectedAccountScope: input.expectedAccountScope }),
      ...(signal === undefined ? {} : { signal }),
    })
  }

  async prepareFromStream(input: RecordManifestPrepareStreamInput): Promise<RecordManifestImportPreparedPlan> {
    this.assertActive()
    this.clearExpiredPlans()
    input.signal?.throwIfAborted()

    // Synchronously reserve a plan capacity slot BEFORE any async boundary.
    if (this.plans.size + this.inFlightPrepares >= MAX_ACTIVE_PLANS) {
      throw recordManifestError('record-manifest-plans-limit', '待确认的批量导入计划过多，请先取消或等待过期', false, 429)
    }
    this.inFlightPrepares += 1

    let tempSnapshotPath: string | undefined
    let snapshotPath: string | undefined
    let snapshotHandle: Awaited<ReturnType<typeof open>> | undefined

    try {
      const importBatchId = validateImportBatchId(input.importBatchId)
      const session = await this.requireScopedSession(input.expectedAccountScope)
      const expectedUserId = session.userId
      const expectedAccountScope = this.accountScope(expectedUserId)

      await this.scavengeOrphanPlanSnapshots(expectedUserId)

      const existingCheckpoint = await this.readCheckpoint(expectedUserId, importBatchId)
      const plansDir = this.plansDir(expectedUserId)
      await mkdir(plansDir, { recursive: true, mode: 0o700 })

      const planRef = `arkme-manifest-plan-v1.${randomUUID()}`
      snapshotPath = join(plansDir, `${planRef}.jsonl.snap`)
      tempSnapshotPath = `${snapshotPath}.tmp-${randomUUID()}`
      this.activeTempSnapshotPaths.add(tempSnapshotPath)

      const hash = createHash('sha256')
      let manifestBytes = 0
      const seenItemKeys = new Set<string>()
      const orderedItemKeys: string[] = []
      const resolvedTargetsByRef = new Map<string, ResolvedTarget>()
      const targetCounts = new Map<string, {
        kind: 'default' | 'topic'
        ownerRef: string
        displayName: string
        sourceRef?: string
        itemCount: number
        pendingCount: number
        uncertainCount: number
      }>()
      const errorCodeCounts = createNullDict<number>()
      const errorSamples: RecordManifestImportErrorSample[] = []

      let totalItems = 0
      let pendingImportCount = 0
      let alreadySyncedCount = 0
      let uncertainCount = 0
      let conflictCount = 0
      let invalidCount = 0
      let markdownItemCount = 0

      const resolveTarget = async (rawSourceRef: string | undefined): Promise<ResolvedTarget | undefined> => {
        if (rawSourceRef === undefined) {
          return { kind: 'default', ownerRef: '', displayName: '默认分类' }
        }
        const cached = resolvedTargetsByRef.get(rawSourceRef)
        if (cached !== undefined) return cached
        let opened: ArkmeSourceRefPayload
        try {
          opened = await this.deps.openSourceRef(rawSourceRef, expectedUserId)
        } catch (error) {
          if (accountStopReasonFromError(error) !== undefined) throw error
          return undefined
        }
        if (opened.kind === 'send_to_self' || opened.kind === 'default_category') {
          const resolved: ResolvedTarget = { kind: 'default', ownerRef: '', displayName: '默认分类', sourceRef: rawSourceRef }
          resolvedTargetsByRef.set(rawSourceRef, resolved)
          return resolved
        }
        if (opened.kind === 'topic') {
          const ownerRef = opened.ownerRef.trim()
          if (ownerRef === '') return undefined
          const resolved: ResolvedTarget = {
            kind: 'topic',
            ownerRef,
            displayName: opened.displayName.trim() || '主题',
            sourceRef: rawSourceRef,
          }
          resolvedTargetsByRef.set(rawSourceRef, resolved)
          return resolved
        }
        return undefined
      }

      const nowMillis = this.now()
      const markdownEnabled = this.deps.markdownQuickNotesEnabled()
      const normalizedDefaultTarget = input.defaultTargetSourceRef?.trim() || undefined

      snapshotHandle = await open(tempSnapshotPath, 'wx', 0o600)
      const writableHandle = snapshotHandle

      for await (const { lineNumber, text } of iterateBoundedUtf8Lines(input.stream, {
        maxLineBytes: RECORD_MANIFEST_IMPORT_MAX_LINE_BYTES,
        maxTotalBytes: RECORD_MANIFEST_IMPORT_MAX_MANIFEST_BYTES,
        onChunk: async chunk => {
          hash.update(chunk)
          manifestBytes += chunk.byteLength
          let written = 0
          while (written < chunk.byteLength) {
            const res = await writableHandle.write(chunk, written, chunk.byteLength - written)
            written += res.bytesWritten
          }
        },
        ...(input.signal === undefined ? {} : { signal: input.signal }),
      })) {
        totalItems += 1
        if (totalItems > RECORD_MANIFEST_IMPORT_MAX_ITEMS) {
          throw recordManifestError(
            'record-manifest-too-many-items',
            `单批最多支持导入 ${String(RECORD_MANIFEST_IMPORT_MAX_ITEMS)} 条记录`,
          )
        }

        const parsed = parseManifestItemLine(text, lineNumber, {
          maxTextLength: this.deps.maxTextLength,
          markdownEnabled,
          supportsAttachments: false,
          nowMillis,
          ...(normalizedDefaultTarget === undefined ? {} : { defaultTargetSourceRef: normalizedDefaultTarget }),
        })
        if (!parsed.ok) {
          invalidCount += 1
          recordErrorSample(errorCodeCounts, errorSamples, {
            line: parsed.lineNumber,
            ...(parsed.itemKey === undefined ? {} : { itemKey: parsed.itemKey }),
            code: parsed.code,
          })
          continue
        }

        const item = parsed.item
        if (seenItemKeys.has(item.itemKey)) {
          invalidCount += 1
          recordErrorSample(errorCodeCounts, errorSamples, {
            line: item.lineNumber,
            itemKey: item.itemKey,
            code: 'record-manifest-duplicate-item-key',
          })
          continue
        }
        seenItemKeys.add(item.itemKey)
        orderedItemKeys.push(item.itemKey)

        const target = await resolveTarget(item.targetSourceRef)
        if (target === undefined) {
          invalidCount += 1
          recordErrorSample(errorCodeCounts, errorSamples, {
            line: item.lineNumber,
            itemKey: item.itemKey,
            code: 'record-manifest-target-unsupported',
          })
          continue
        }

        if (item.textFormat === 'markdown') markdownItemCount += 1

        const targetBucketKey = target.kind === 'default' ? 'default' : `topic:${target.ownerRef}`
        let targetBucket = targetCounts.get(targetBucketKey)
        if (targetBucket === undefined) {
          targetBucket = {
            kind: target.kind,
            ownerRef: target.ownerRef,
            displayName: target.displayName,
            ...(target.sourceRef === undefined ? {} : { sourceRef: target.sourceRef }),
            itemCount: 1,
            pendingCount: 0,
            uncertainCount: 0,
          }
          targetCounts.set(targetBucketKey, targetBucket)
        } else {
          targetBucket.itemCount += 1
        }

        const contentHash = computeManifestItemContentHash({
          targetKind: target.kind,
          targetOwnerRef: target.ownerRef,
          title: item.title,
          textContent: item.textContent,
          textFormat: item.textFormat,
          sendAtMillis: item.sendAtMillis,
        })

        const previous = dictGet(existingCheckpoint?.items, item.itemKey)
        if (previous !== undefined) {
          if (previous.contentHash !== contentHash) {
            conflictCount += 1
            recordErrorSample(errorCodeCounts, errorSamples, {
              line: item.lineNumber,
              itemKey: item.itemKey,
              code: 'record-manifest-item-conflict',
            })
          } else if (previous.writeState === 'synced') {
            alreadySyncedCount += 1
          } else if (previous.writeState === 'uncertain') {
            uncertainCount += 1
            targetBucket.uncertainCount += 1
          } else {
            pendingImportCount += 1
            targetBucket.pendingCount += 1
          }
        } else {
          pendingImportCount += 1
          targetBucket.pendingCount += 1
        }
      }

      if (input.expectedBytes !== undefined && manifestBytes !== input.expectedBytes) {
        throw recordManifestError('record-manifest-changed', '清单文件在预检读取期间发生变化，请重试', false, 409)
      }
      if (input.verifySourceAfterRead !== undefined) {
        await input.verifySourceAfterRead(input.signal)
      }
      await writableHandle.close()
      snapshotHandle = undefined

      if (totalItems === 0) {
        throw recordManifestError('record-manifest-empty', '导入清单为空，至少需要 1 条有效 JSONL 记录')
      }

      // Verify current session hasn't changed mid-scan.
      const verifiedSession = await this.requireScopedSession(expectedAccountScope, expectedUserId)

      // Verify ONLY topics that require NEW writes (`pendingCount > 0`).
      // Topics whose items are exclusively alreadySynced or uncertain (awaiting authoritative receipt
      // reconciliation) MUST NOT invoke live topic metadata lookups, so deleted topics or transient
      // metadata failures can never block settling accepted records (R4-005).
      const pendingTopicUids = new Set<string>()
      for (const bucket of targetCounts.values()) {
        if (bucket.kind === 'topic' && bucket.pendingCount > 0) {
          pendingTopicUids.add(bucket.ownerRef)
        }
      }
      if (pendingTopicUids.size > 0) {
        const verifiedTopics = await this.deps.verifyWritableTopics(pendingTopicUids, verifiedSession, input.signal)
        for (const topicUid of pendingTopicUids) {
          const verified = verifiedTopics.get(topicUid)
          const bucket = targetCounts.get(`topic:${topicUid}`)
          if (verified === undefined) {
            const blockedNewWrites = bucket?.pendingCount ?? 0
            if (blockedNewWrites > 0) {
              invalidCount += blockedNewWrites
              pendingImportCount = Math.max(0, pendingImportCount - blockedNewWrites)
              recordErrorSample(errorCodeCounts, errorSamples, {
                code: 'record-manifest-topic-unavailable',
              })
            }
          } else if (bucket !== undefined) {
            const displayName = verified.displayName.trim() || bucket.displayName
            bucket.displayName = displayName
            for (const target of resolvedTargetsByRef.values()) {
              if (target.kind === 'topic' && target.ownerRef === topicUid) {
                target.displayName = displayName
              }
            }
          }
        }
      }

      await this.requireScopedSession(expectedAccountScope, expectedUserId)

      const manifestSha256 = hash.digest('hex')
      const ready = invalidCount === 0 && conflictCount === 0
      const expiresAtMillis = this.now() + this.planTtlMs
      const targets: RecordManifestImportTargetSummary[] = [...targetCounts.values()]
        .sort((a, b) => (a.kind === b.kind ? a.displayName.localeCompare(b.displayName) : a.kind === 'default' ? -1 : 1))
        .map(entry => ({
          kind: entry.kind,
          displayName: entry.displayName,
          itemCount: entry.itemCount,
          ...(entry.sourceRef === undefined ? {} : { sourceRef: entry.sourceRef }),
        }))

      const plan: RecordManifestImportPreparedPlan = {
        contractVersion: RECORD_MANIFEST_IMPORT_CONTRACT_VERSION,
        planRef,
        importBatchId,
        expectedUserId,
        expectedAccountScope,
        manifestSha256,
        manifestBytes,
        manifestLabel: sanitizeManifestLabel(input.manifestLabel),
        expiresAtMillis,
        ready,
        totalItems,
        pendingImportCount,
        alreadySyncedCount,
        uncertainCount,
        conflictCount,
        invalidCount,
        markdownItemCount,
        targets,
        errorCodeCounts: plainErrorCodeCounts(errorCodeCounts),
        errorSamples,
      }

      if (ready) {
        const noopCompleted = pendingImportCount + uncertainCount === 0
        if (!noopCompleted) {
          await rename(tempSnapshotPath, snapshotPath)
        } else {
          await unlink(tempSnapshotPath).catch(() => {})
        }
        const internal: InternalPreparedPlan = {
          plan,
          ...(noopCompleted ? {} : { snapshotPath }),
          noopCompleted,
          ...(normalizedDefaultTarget === undefined ? {} : { defaultTargetSourceRef: normalizedDefaultTarget }),
          resolvedTargetsByRef,
          currentItemKeys: orderedItemKeys,
          claimed: false,
        }
        const delayMs = Math.min(2_147_483_647, Math.max(1, expiresAtMillis - this.now()))
        internal.expiryTimer = setTimeout(() => {
          internal.expiryTimer = undefined
          const current = this.plans.get(planRef)
          if (current === internal && !current.claimed) {
            this.deletePlanEntry(planRef, current)
          }
        }, delayMs)
        internal.expiryTimer.unref?.()
        this.plans.set(planRef, internal)
      } else {
        await unlink(tempSnapshotPath).catch(() => {})
      }

      return plan
    } catch (error) {
      if (snapshotHandle !== undefined) {
        await snapshotHandle.close().catch(() => {})
      }
      if (tempSnapshotPath !== undefined) {
        await unlink(tempSnapshotPath).catch(() => {})
      }
      if (snapshotPath !== undefined) {
        await unlink(snapshotPath).catch(() => {})
      }
      throw error
    } finally {
      if (tempSnapshotPath !== undefined) {
        this.activeTempSnapshotPaths.delete(tempSnapshotPath)
      }
      this.inFlightPrepares = Math.max(0, this.inFlightPrepares - 1)
    }
  }

  async discardPlan(expectedUserId: number, planRef: string): Promise<boolean> {
    const entry = this.plans.get(planRef)
    if (entry === undefined || entry.plan.expectedUserId !== expectedUserId) return false
    if (entry.claimed) return false
    this.deletePlanEntry(planRef, entry)
    return true
  }

  async runPrepared(input: {
    planRef: string
    expectedUserId: number
    verifyBeforeRun?: (expectedSha256: string, signal?: AbortSignal) => Promise<void>
    signal?: AbortSignal
  }): Promise<RecordManifestImportRunResult> {
    this.assertActive()
    this.clearExpiredPlans()
    input.signal?.throwIfAborted()

    // Perform synchronous plan claim and atomic account-level run reservation BEFORE any await.
    const entry = this.plans.get(input.planRef)
    if (entry === undefined || entry.plan.expectedUserId !== input.expectedUserId) {
      throw recordManifestError('record-manifest-plan-not-found', '批量导入预检计划不存在或已过期，请重新执行 prepare 预检', false, 404)
    }
    if (entry.claimed) {
      throw recordManifestError('record-manifest-plan-consumed', '该批量导入计划已在执行中或已消费，请勿重复提交', false, 409)
    }
    if (entry.plan.expiresAtMillis <= this.now()) {
      this.deletePlanEntry(input.planRef, entry)
      throw recordManifestError('record-manifest-plan-expired', '批量导入预检计划已过期，请重新执行 prepare 预检', false, 409)
    }
    if (!entry.plan.ready) {
      this.deletePlanEntry(input.planRef, entry)
      throw recordManifestError('record-manifest-not-ready', '预检发现无效行或内容冲突，禁止导入，请修正后重新预检', false, 409)
    }
    if (this.activeRuns.has(input.expectedUserId)) {
      throw recordManifestError('record-manifest-batch-already-running', '当前账号已有正在进行的批量导入任务，请等待完成或先取消', false, 409)
    }

    entry.claimed = true
    if (entry.expiryTimer !== undefined) {
      clearTimeout(entry.expiryTimer)
      entry.expiryTimer = undefined
    }

    const plan = entry.plan
    let resolveSettled!: () => void
    const settledPromise = new Promise<void>(resolve => { resolveSettled = resolve })
    const activeRun: ActiveBatchRun = {
      userId: input.expectedUserId,
      importBatchId: plan.importBatchId,
      cancelRequested: false,
      sleepAbortController: new AbortController(),
      settledPromise,
      resolveSettled,
    }
    this.activeRuns.set(input.expectedUserId, activeRun)

    const onExternalAbort = () => {
      activeRun.cancelRequested = true
      activeRun.sleepAbortController.abort()
    }
    if (input.signal?.aborted) onExternalAbort()
    else input.signal?.addEventListener('abort', onExternalAbort, { once: true })

    const cleanupPlanFile = async () => {
      this.plans.delete(input.planRef)
      if (entry.snapshotPath !== undefined) {
        await unlink(entry.snapshotPath).catch(() => {})
      }
    }

    try {
      const session = await this.requireScopedSession(plan.expectedAccountScope, input.expectedUserId)
      await this.scavengeOrphanPlanSnapshots(session.userId)

      // 1. TOCTOU guard: re-verify external source file (if any) BEFORE executing.
      if (input.verifyBeforeRun !== undefined) {
        await input.verifyBeforeRun(plan.manifestSha256, input.signal)
      }

      // 2. Host-owner unified idempotent settlement when every item is already synced.
      if (entry.noopCompleted) {
        await this.requireScopedSession(plan.expectedAccountScope, session.userId)
        const existingCheckpoint = await this.readCheckpoint(session.userId, plan.importBatchId)
        if (existingCheckpoint === undefined
          || entry.currentItemKeys.some(key => dictGet(existingCheckpoint.items, key)?.writeState !== 'synced')) {
          throw recordManifestError('record-manifest-checkpoint-missing', '历史同步事实已变化，请重新执行 prepare 预检', false, 409)
        }
        existingCheckpoint.currentItemKeys = [...entry.currentItemKeys]
        existingCheckpoint.totalItems = plan.totalItems
        existingCheckpoint.manifestSha256 = plan.manifestSha256
        existingCheckpoint.status = 'completed'
        existingCheckpoint.updatedAtMillis = this.now()
        await this.writeCheckpointAtomicSerialized(session.userId, plan.importBatchId, JSON.stringify(existingCheckpoint), true)
        return {
          contractVersion: RECORD_MANIFEST_IMPORT_CONTRACT_VERSION,
          importBatchId: plan.importBatchId,
          manifestSha256: plan.manifestSha256,
          status: 'completed',
          totalItems: plan.totalItems,
          counts: {
            synced: 0,
            alreadySynced: plan.alreadySyncedCount,
            failed: 0,
            conflict: 0,
            uncertain: 0,
            pending: 0,
            cancelled: 0,
          },
          errorCodeCounts: {},
          errorSamples: [],
        }
      }

      if (entry.snapshotPath === undefined) {
        throw recordManifestError('record-manifest-snapshot-tampered', '冻结的导入快照缺失，已中止导入，请重新预检', false, 409)
      }

      // 3. Verify private frozen snapshot integrity BEFORE sending a single record.
      const snapshotDigest = await hashFileSha256(entry.snapshotPath, input.signal)
      if (snapshotDigest.sha256 !== plan.manifestSha256 || snapshotDigest.bytes !== plan.manifestBytes) {
        throw recordManifestError('record-manifest-snapshot-tampered', '冻结的导入快照校验失败，已中止导入，请重新预检', false, 409)
      }

      await this.requireScopedSession(plan.expectedAccountScope, session.userId)

      // 4. Lazily re-verify each topic per topicUid right before dispatching NEW writes (single-flight
      // + TTL-cached), so pure alreadySynced/uncertain receipt reconciliation NEVER touches live topic
      // metadata and a transient metadata error on one topic never blocks other topics (R4-005).
      const writableTopicUids = new Set<string>()
      const topicVerifiedAt = new Map<string, number>()
      const pendingTopicVerifies = new Map<string, Promise<void>>()
      const ensureTopicFresh = async (topicUid: string, activeSession: ArkmeSessionCredentials): Promise<void> => {
        const lastVerified = topicVerifiedAt.get(topicUid)
        if (lastVerified !== undefined && this.now() - lastVerified < this.topicReverifyTtlMs) return
        let inFlight = pendingTopicVerifies.get(topicUid)
        if (inFlight === undefined) {
          inFlight = (async () => {
            const verified = await this.deps.verifyWritableTopics(new Set<string>([topicUid]), activeSession, input.signal)
            topicVerifiedAt.set(topicUid, this.now())
            if (verified.has(topicUid)) writableTopicUids.add(topicUid)
            else writableTopicUids.delete(topicUid)
          })().finally(() => {
            if (pendingTopicVerifies.get(topicUid) === inFlight) pendingTopicVerifies.delete(topicUid)
          })
          pendingTopicVerifies.set(topicUid, inFlight)
        }
        await inFlight
      }

      // 5. Re-read latest checkpoint inside the atomic account run lock.
      const existingCheckpoint = await this.readCheckpoint(session.userId, plan.importBatchId)
      const nowMillis = this.now()
      const checkpoint: RecordManifestCheckpoint = existingCheckpoint !== undefined
        ? {
            ...existingCheckpoint,
            manifestSha256: plan.manifestSha256,
            status: 'running',
            totalItems: plan.totalItems,
            currentItemKeys: [...entry.currentItemKeys],
            updatedAtMillis: nowMillis,
          }
        : {
            schemaVersion: 1,
            environment: this.deps.environment,
            userId: session.userId,
            importBatchId: plan.importBatchId,
            manifestSha256: plan.manifestSha256,
            status: 'running',
            createdAtMillis: nowMillis,
            updatedAtMillis: nowMillis,
            totalItems: plan.totalItems,
            currentItemKeys: [...entry.currentItemKeys],
            uploadedAssetsBySha256: createNullDict<RecordManifestUploadedAssetRecord>(),
            items: createNullDict<RecordManifestCheckpointItem>(),
          }
      activeRun.latestCheckpoint = checkpoint

      // O(N) incremental append-only WAL + periodic atomic checkpoint compaction.
      // Persistence errors NEVER poison the queue tail and NEVER disguise themselves as remote write failures.
      let persistenceError: unknown
      let persistQueue: Promise<void> = Promise.resolve()
      let walBuffer: string[] = []
      let walFlushWaiter: Promise<boolean> | undefined
      let eventsSinceCompact = 0

      const compactCheckpointAtomic = (): Promise<boolean> => {
        if (persistenceError !== undefined) return Promise.resolve(false)
        eventsSinceCompact = 0
        checkpoint.updatedAtMillis = this.now()
        const encoded = JSON.stringify(checkpoint)
        walBuffer = []
        walFlushWaiter = undefined
        const attempt = persistQueue.then(async (): Promise<boolean> => {
          if (persistenceError !== undefined) return false
          try {
            // Clear WAL after atomically replacing the compacted base checkpoint.
            await this.writeCheckpointAtomicSerialized(session.userId, plan.importBatchId, encoded, true)
            return true
          } catch (error) {
            if (persistenceError === undefined) persistenceError = error
            activeRun.sleepAbortController.abort()
            return false
          }
        })
        persistQueue = attempt.then(() => undefined, () => undefined)
        return attempt
      }

      /** Append one O(1) WAL transition record (coalesced within the same microtask tick across workers). */
      const appendItemWal = (itemEntry: RecordManifestCheckpointItem, immediate = true): Promise<boolean> => {
        if (persistenceError !== undefined) return Promise.resolve(false)
        walBuffer.push(`${JSON.stringify(itemEntry)}\n`)
        eventsSinceCompact += 1
        if (eventsSinceCompact >= CHECKPOINT_COMPACT_EVERY_N) {
          return compactCheckpointAtomic()
        }
        if (!immediate) {
          return persistQueue.then(() => persistenceError === undefined)
        }
        if (walFlushWaiter !== undefined) return walFlushWaiter
        const waiter = Promise.resolve().then(() => {
          if (walFlushWaiter === waiter) walFlushWaiter = undefined
          if (persistenceError !== undefined) return false
          if (walBuffer.length === 0) {
            // Another worker compacted walBuffer into persistQueue; wait for that compaction to land on disk.
            return persistQueue.then(() => persistenceError === undefined)
          }
          const chunk = walBuffer.join('')
          walBuffer = []
          const attempt = persistQueue.then(async (): Promise<boolean> => {
            if (persistenceError !== undefined) return false
            try {
              await this.appendWalChunk(session.userId, plan.importBatchId, chunk)
              return true
            } catch (error) {
              if (persistenceError === undefined) persistenceError = error
              activeRun.sleepAbortController.abort()
              return false
            }
          })
          persistQueue = attempt.then(() => undefined, () => undefined)
          return attempt
        })
        walFlushWaiter = waiter
        return waiter
      }

      // Persist base checkpoint metadata once before starting workers (clears any stale WAL already merged).
      const initialFlushed = await compactCheckpointAtomic()
      if (!initialFlushed) {
        throw recordManifestError(
          'record-manifest-checkpoint-write-failed',
          '写入导入断点文件失败，已中止导入，未向云端发送任何记录',
          true,
          500,
        )
      }

      // Fetch sender snapshot once per batch (avoids N+1 profile queries over 1,300+ records).
      let senderSnapshot: { avatar?: string; nickname?: string } | undefined
      try {
        senderSnapshot = await this.deps.currentSenderSnapshot?.(session)
      } catch {
        senderSnapshot = undefined
      }

      let stopReason: RecordManifestStopReason | undefined
      let newlySyncedCount = 0
      let alreadySyncedRunCount = 0
      let runFailedCount = 0
      let runConflictCount = 0
      let runUncertainCount = 0
      let processedCount = 0
      const runErrorCodeCounts = createNullDict<number>()
      const runErrorSamples: RecordManifestImportErrorSample[] = []

      const markdownEnabled = this.deps.markdownQuickNotesEnabled()
      const lineNowMillis = this.now()
      const streamHash = createHash('sha256')
      let readToEof = false
      const snapshotFilePath = entry.snapshotPath

      const itemIterator = (async function* (owner: RecordManifestImportOwner): AsyncGenerator<RecordManifestNormalizedItem> {
        const rawStream = (async function* () {
          for await (const chunk of streamSnapshotFileChunks(snapshotFilePath)) {
            streamHash.update(chunk)
            yield chunk
          }
          readToEof = true
        })()
        for await (const { lineNumber, text } of iterateBoundedUtf8Lines(rawStream, {
          maxLineBytes: RECORD_MANIFEST_IMPORT_MAX_LINE_BYTES,
          maxTotalBytes: RECORD_MANIFEST_IMPORT_MAX_MANIFEST_BYTES,
        })) {
          const parsed = parseManifestItemLine(text, lineNumber, {
            maxTextLength: owner.deps.maxTextLength,
            markdownEnabled,
            supportsAttachments: false,
            nowMillis: lineNowMillis,
            ...(entry.defaultTargetSourceRef === undefined ? {} : { defaultTargetSourceRef: entry.defaultTargetSourceRef }),
          })
          if (!parsed.ok) {
            throw recordManifestError('record-manifest-snapshot-tampered', '冻结快照解析异常，已中止导入', false, 409)
          }
          yield parsed.item
        }
      })(this)

      const shouldStopDispatch = (): boolean =>
        activeRun.cancelRequested || stopReason !== undefined || persistenceError !== undefined

      // Serialize pulls from the single async iterator across bounded workers (max `concurrency` items in RAM!).
      let nextPullLock: Promise<IteratorResult<RecordManifestNormalizedItem>> = Promise.resolve({
        done: false,
        value: undefined as unknown as RecordManifestNormalizedItem,
      })
      const pullNextItem = (): Promise<IteratorResult<RecordManifestNormalizedItem>> => {
        const pulled = nextPullLock.then(() => {
          if (shouldStopDispatch()) {
            return { done: true as const, value: undefined }
          }
          return itemIterator.next()
        })
        nextPullLock = pulled.catch(() => ({ done: true as const, value: undefined }))
        return pulled
      }

      const processItem = async (item: RecordManifestNormalizedItem): Promise<void> => {
        if (shouldStopDispatch()) return

        // Account fence before every record write.
        let currentSession: ArkmeSessionCredentials
        try {
          currentSession = await this.requireScopedSession(plan.expectedAccountScope, session.userId)
        } catch (error) {
          stopReason = accountStopReasonFromError(error) ?? 'account_changed'
          return
        }

        const resolvedTarget: ResolvedTarget = item.targetSourceRef === undefined
          ? { kind: 'default', ownerRef: '', displayName: '默认分类' }
          : (entry.resolvedTargetsByRef.get(item.targetSourceRef) ?? { kind: 'default', ownerRef: '', displayName: '默认分类' })

        const recordUid = deriveManifestRecordUid(session.userId, plan.importBatchId, item.itemKey)
        const contentHash = computeManifestItemContentHash({
          targetKind: resolvedTarget.kind,
          targetOwnerRef: resolvedTarget.ownerRef,
          title: item.title,
          textContent: item.textContent,
          textFormat: item.textFormat,
          sendAtMillis: item.sendAtMillis,
        })

        const prior = dictGet(checkpoint.items, item.itemKey)
        if (prior !== undefined) {
          if (prior.contentHash !== contentHash) {
            // Monotonic invariant: NEVER overwrite historical synced or uncertain recovery facts!
            if (prior.writeState !== 'synced' && prior.writeState !== 'uncertain') {
              prior.writeState = 'conflict'
              prior.lastErrorCode = 'record-manifest-item-conflict'
              prior.updatedAtMillis = this.now()
              await appendItemWal(prior, true)
            }
            runConflictCount += 1
            processedCount += 1
            recordErrorSample(runErrorCodeCounts, runErrorSamples, {
              line: item.lineNumber,
              itemKey: item.itemKey,
              code: 'record-manifest-item-conflict',
            })
            return
          }
          if (prior.writeState === 'synced') {
            alreadySyncedRunCount += 1
            processedCount += 1
            return
          }
        }

        const priorWasUncertain = prior?.writeState === 'uncertain'
        const checkpointEntry: RecordManifestCheckpointItem = prior ?? {
          itemKey: item.itemKey,
          recordUid,
          contentHash,
          targetKind: resolvedTarget.kind,
          targetOwnerRef: resolvedTarget.ownerRef,
          sendAtMillis: item.sendAtMillis,
          writeState: 'pending',
          attempts: 0,
          updatedAtMillis: this.now(),
        }
        dictSet(checkpoint.items, item.itemKey, checkpointEntry)

        const markUncertain = async (code: string): Promise<void> => {
          checkpointEntry.writeState = 'uncertain'
          checkpointEntry.lastErrorCode = code
          checkpointEntry.updatedAtMillis = this.now()
          runUncertainCount += 1
          processedCount += 1
          recordErrorSample(runErrorCodeCounts, runErrorSamples, {
            line: item.lineNumber,
            itemKey: item.itemKey,
            code,
          })
          await appendItemWal(checkpointEntry, true)
        }

        const markSynced = async (): Promise<void> => {
          checkpointEntry.writeState = 'synced'
          delete checkpointEntry.lastErrorCode
          checkpointEntry.updatedAtMillis = this.now()
          newlySyncedCount += 1
          processedCount += 1
          if (this.deps.syncCreatedRecordTags !== undefined) {
            await this.deps.syncCreatedRecordTags(recordUid, item.textContent, session.userId, undefined, item.textFormat).catch(() => {})
          }
          await appendItemWal(checkpointEntry, true)
        }

        // R3-003: Single authoritative receipt reconciliation helper shared by prior-uncertain resume
        // AND post-unknown-outcome retry loops. Never blindly replays createPersonalRecord when
        // authoritative receipt is unavailable (protects subsequent user edits/topic moves).
        type ReceiptReconcileOutcome =
          | { kind: 'synced' }
          | { kind: 'uncertain'; code: string }
          | { kind: 'not_accepted' }
          | { kind: 'retry_pending_v1' }
          | { kind: 'stopped' }
        const reconcileAuthoritativeReceipt = async (
          verifySession: ArkmeSessionCredentials,
          fallbackCode: string,
        ): Promise<ReceiptReconcileOutcome> => {
          try {
            const receipt = await this.deps.readWriteReceipt(verifySession, recordUid)
            if (isReceiptCompleted(receipt)) {
              return { kind: 'synced' }
            }
            if (receipt.state === 'accepted') {
              return isReceiptActiveV1(receipt)
                ? { kind: 'retry_pending_v1' }
                : { kind: 'uncertain', code: 'record-manifest-completion-pending' }
            }
            if (receipt.state === 'not_accepted') {
              return { kind: 'not_accepted' }
            }
            return { kind: 'uncertain', code: fallbackCode }
          } catch (receiptError) {
            const stop = accountStopReasonFromError(receiptError)
            if (stop !== undefined) {
              stopReason = stop
              return { kind: 'stopped' }
            }
            return { kind: 'uncertain', code: fallbackCode }
          }
        }

        const priorErrorCode = prior?.lastErrorCode
        let everOutcomeUnknown = priorWasUncertain

        // Reconcile prior uncertain entries via authoritative receipt FIRST (even before checking topic lock/deletion),
        // so an already-accepted record always settles cleanly even when its original topic is permanently unavailable.
        if (priorWasUncertain) {
          const reconciled = await reconcileAuthoritativeReceipt(
            currentSession,
            priorErrorCode ?? 'record-manifest-receipt-unavailable',
          )
          if (reconciled.kind === 'synced') {
            await markSynced()
            return
          }
          if (reconciled.kind === 'uncertain') {
            await markUncertain(reconciled.code)
            return
          }
          if (reconciled.kind === 'stopped') {
            return
          }
          if (reconciled.kind === 'not_accepted') {
            everOutcomeUnknown = false
          }
          if (shouldStopDispatch()) return
        }

        // Enforce live topic writability ONLY for items that actually need a new create (or v1 completion retry).
        if (resolvedTarget.kind === 'topic') {
          try {
            await ensureTopicFresh(resolvedTarget.ownerRef, currentSession)
          } catch (topicErr) {
            const stop = accountStopReasonFromError(topicErr)
            if (stop !== undefined) {
              stopReason = stop
              return
            }
            writableTopicUids.delete(resolvedTarget.ownerRef)
          }
          if (!writableTopicUids.has(resolvedTarget.ownerRef)) {
            if (everOutcomeUnknown) {
              // Preserve uncertain state for accepted-pending-v1 records when topic is currently unavailable.
              await markUncertain('record-manifest-completion-pending')
              return
            }
            checkpointEntry.writeState = 'failed'
            checkpointEntry.lastErrorCode = 'record-manifest-topic-unavailable'
            checkpointEntry.updatedAtMillis = this.now()
            runFailedCount += 1
            processedCount += 1
            recordErrorSample(runErrorCodeCounts, runErrorSamples, {
              line: item.lineNumber,
              itemKey: item.itemKey,
              code: 'record-manifest-topic-unavailable',
            })
            await appendItemWal(checkpointEntry, true)
            return
          }
        }

        // WAL: persist write intent (recordUid + contentHash + uncertain/in-flight) BEFORE first remote create.
        checkpointEntry.writeState = 'uncertain'
        checkpointEntry.lastErrorCode = 'record-manifest-in-flight'
        checkpointEntry.updatedAtMillis = this.now()
        const intentPersisted = await appendItemWal(checkpointEntry, true)
        if (!intentPersisted) {
          return
        }

        // R2-004: re-check cancellation & account fence RIGHT AFTER WAL append and BEFORE dispatching remote create.
        const revertPreDispatchStop = async (hadRemoteAttempt: boolean, fallbackCode: string): Promise<void> => {
          if (hadRemoteAttempt) {
            await markUncertain(fallbackCode)
          } else if (priorWasUncertain) {
            // Preserve prior uncertain state on disk without counting a non-dispatched stopped item as a new run error.
            checkpointEntry.writeState = 'uncertain'
            checkpointEntry.lastErrorCode = priorErrorCode ?? 'record-manifest-in-flight'
            checkpointEntry.updatedAtMillis = this.now()
            await appendItemWal(checkpointEntry, true)
          } else {
            checkpointEntry.writeState = 'pending'
            delete checkpointEntry.lastErrorCode
            checkpointEntry.updatedAtMillis = this.now()
            await appendItemWal(checkpointEntry, true)
          }
        }
        const checkPreDispatchFence = async (hadRemoteAttempt: boolean, fallbackCode: string): Promise<boolean> => {
          if (shouldStopDispatch()) {
            await revertPreDispatchStop(hadRemoteAttempt, fallbackCode)
            return false
          }
          try {
            currentSession = await this.requireScopedSession(plan.expectedAccountScope, session.userId)
          } catch (error) {
            stopReason = accountStopReasonFromError(error) ?? 'account_changed'
            await revertPreDispatchStop(hadRemoteAttempt, fallbackCode)
            return false
          }
          if (shouldStopDispatch()) {
            await revertPreDispatchStop(hadRemoteAttempt, fallbackCode)
            return false
          }
          return true
        }

        const contentPayload = item.textFormat === 'markdown'
          ? arkmeRichContentPayload({ textFormat: 'markdown' }, item.textContent)
          : arkmeHashTagContentPayload(item.textContent)

        const createPath: '/api/v1/records/create' | '/api/v1/topics/records/create' =
          resolvedTarget.kind === 'topic' ? '/api/v1/topics/records/create' : '/api/v1/records/create'
        const requestBody: Record<string, unknown> = {
          ...(resolvedTarget.kind === 'topic' ? { topic_uid: resolvedTarget.ownerRef } : {}),
          record_uid: recordUid,
          template_kind: 1,
          display_kind: 0,
          title: item.title,
          text_content: item.textContent,
          ...(senderSnapshot === undefined ? {} : { sender_snapshot: senderSnapshot }),
          ...(contentPayload === undefined ? {} : { content_payload: contentPayload }),
          send_at: item.sendAtMillis,
        }

        let lastErrorCode = 'record-manifest-write-failed'
        let writeSucceeded = false

        for (let attempt = 0; attempt <= this.maxItemRetries; attempt += 1) {
          if (attempt > 0) {
            if (shouldStopDispatch()) {
              if (everOutcomeUnknown) {
                await markUncertain(lastErrorCode)
              } else {
                checkpointEntry.writeState = 'pending'
                delete checkpointEntry.lastErrorCode
                checkpointEntry.updatedAtMillis = this.now()
                await appendItemWal(checkpointEntry, true)
              }
              return
            }
            const backoffMs = Math.min(MAX_RETRY_BACKOFF_MS, 250 * (2 ** (attempt - 1)))
            try {
              await this.sleep(backoffMs, activeRun.sleepAbortController.signal)
            } catch (sleepError) {
              if (isAbortError(sleepError) || shouldStopDispatch()) {
                if (everOutcomeUnknown) {
                  await markUncertain(lastErrorCode)
                } else {
                  checkpointEntry.writeState = 'pending'
                  delete checkpointEntry.lastErrorCode
                  checkpointEntry.updatedAtMillis = this.now()
                  await appendItemWal(checkpointEntry, true)
                }
                return
              }
              throw sleepError
            }
          }

          if (!(await checkPreDispatchFence(attempt > 0 && everOutcomeUnknown, lastErrorCode))) {
            return
          }

          checkpointEntry.attempts += 1
          try {
            // Do NOT pass external cancel signal into an already-dispatched HTTP create,
            // so graceful cancel lets active <=4 in-flight requests settle cleanly.
            await this.deps.createPersonalRecord<Record<string, unknown>>(
              createPath,
              requestBody,
              currentSession,
              undefined,
              { trackWriteOutcome: true, omitSelfRoleSnapshot: true },
            )
            writeSucceeded = true
            break
          } catch (writeError) {
            const accountStop = accountStopReasonFromError(writeError)
            if (accountStop !== undefined) {
              stopReason = accountStop
              if (everOutcomeUnknown) {
                await markUncertain(lastErrorCode)
              } else {
                checkpointEntry.writeState = 'pending'
                delete checkpointEntry.lastErrorCode
                checkpointEntry.updatedAtMillis = this.now()
                await appendItemWal(checkpointEntry, true)
              }
              return
            }

            if (isRecordCreateRejection(writeError)) {
              if (everOutcomeUnknown) {
                try {
                  const verifySession = await this.requireScopedSession(plan.expectedAccountScope, session.userId)
                  const receipt = await this.deps.readWriteReceipt(verifySession, recordUid)
                  if (isReceiptCompleted(receipt)) {
                    writeSucceeded = true
                    break
                  }
                  if (receipt.state === 'accepted') {
                    await markUncertain('record-manifest-completion-pending')
                    return
                  }
                  if (receipt.state === 'unavailable') {
                    await markUncertain(lastErrorCode)
                    return
                  }
                } catch (receiptError) {
                  const stop = accountStopReasonFromError(receiptError)
                  if (stop !== undefined) {
                    stopReason = stop
                    await markUncertain(lastErrorCode)
                    return
                  }
                  await markUncertain(lastErrorCode)
                  return
                }
              }
              checkpointEntry.writeState = 'conflict'
              checkpointEntry.lastErrorCode = 'record-manifest-remote-conflict'
              checkpointEntry.updatedAtMillis = this.now()
              runConflictCount += 1
              processedCount += 1
              recordErrorSample(runErrorCodeCounts, runErrorSamples, {
                line: item.lineNumber,
                itemKey: item.itemKey,
                code: 'record-manifest-remote-conflict',
              })
              await appendItemWal(checkpointEntry, true)
              return
            }

            const classified = isRetryableWriteError(writeError)
            lastErrorCode = classified.code
            everOutcomeUnknown = everOutcomeUnknown || classified.outcomeUnknown

            if (!classified.retryable || attempt === this.maxItemRetries) {
              break
            }

            // R3-003: Whenever a write attempt had an unknown outcome, consult the authoritative receipt
            // BEFORE dispatching another create retry (never blindly replay when receipt is unavailable).
            if (everOutcomeUnknown) {
              let verifySession: ArkmeSessionCredentials
              try {
                verifySession = await this.requireScopedSession(plan.expectedAccountScope, session.userId)
              } catch (sessionErr) {
                stopReason = accountStopReasonFromError(sessionErr) ?? 'account_changed'
                await markUncertain(lastErrorCode)
                return
              }
              const reconciled = await reconcileAuthoritativeReceipt(verifySession, lastErrorCode)
              if (reconciled.kind === 'synced') {
                writeSucceeded = true
                break
              }
              if (reconciled.kind === 'uncertain') {
                await markUncertain(reconciled.code)
                return
              }
              if (reconciled.kind === 'stopped') {
                await markUncertain(lastErrorCode)
                return
              }
              if (reconciled.kind === 'not_accepted') {
                everOutcomeUnknown = false
              }
            }
          }
        }

        // Completely decoupled from the remote create try/catch: persistence errors never replay cloud writes!
        if (writeSucceeded) {
          await markSynced()
          return
        }

        // Retries exhausted: if ANY attempt had an unknown write outcome, reconcile via authoritative receipt.
        if (everOutcomeUnknown) {
          let verifySession: ArkmeSessionCredentials
          try {
            verifySession = await this.requireScopedSession(plan.expectedAccountScope, session.userId)
          } catch (sessionErr) {
            stopReason = accountStopReasonFromError(sessionErr) ?? 'account_changed'
            await markUncertain(lastErrorCode)
            return
          }
          const reconciled = await reconcileAuthoritativeReceipt(verifySession, lastErrorCode)
          if (reconciled.kind === 'synced') {
            await markSynced()
            return
          }
          if (reconciled.kind === 'stopped') {
            await markUncertain(lastErrorCode)
            return
          }
          if (reconciled.kind === 'uncertain' || reconciled.kind === 'retry_pending_v1') {
            await markUncertain(reconciled.kind === 'uncertain' ? reconciled.code : 'record-manifest-completion-pending')
            return
          }
          // reconciled.kind === 'not_accepted': authoritative proof record was never created -> fall through to failed.
        }

        checkpointEntry.writeState = 'failed'
        checkpointEntry.lastErrorCode = lastErrorCode
        checkpointEntry.updatedAtMillis = this.now()
        runFailedCount += 1
        processedCount += 1
        recordErrorSample(runErrorCodeCounts, runErrorSamples, {
          line: item.lineNumber,
          itemKey: item.itemKey,
          code: lastErrorCode,
        })
        await appendItemWal(checkpointEntry, true)
      }

      let workerFatalError: unknown
      let unexpectedWorkerError: unknown
      const worker = async (): Promise<void> => {
        for (;;) {
          if (shouldStopDispatch() || workerFatalError !== undefined || unexpectedWorkerError !== undefined) break
          let next: IteratorResult<RecordManifestNormalizedItem>
          try {
            next = await pullNextItem()
          } catch (error) {
            workerFatalError = error
            break
          }
          if (next.done) break
          try {
            await processItem(next.value)
          } catch (error) {
            if (unexpectedWorkerError === undefined) unexpectedWorkerError = error
            activeRun.sleepAbortController.abort()
            break
          }
        }
      }

      // Wait for ALL workers to reach full quiescence before releasing activeRuns or cleaning up snapshots.
      try {
        await Promise.allSettled(Array.from({ length: this.concurrency }, () => worker()))
      } finally {
        await itemIterator.return?.(undefined).catch(() => {})
      }

      if (workerFatalError !== undefined) {
        stopReason = 'manifest_tampered'
      } else if (readToEof && streamHash.digest('hex') !== plan.manifestSha256) {
        stopReason = 'manifest_tampered'
      }

      if (stopReason === undefined && activeRun.cancelRequested) {
        stopReason = 'cancelled'
      }

      const remaining = Math.max(0, plan.totalItems - processedCount)
      const hasErrors = runFailedCount > 0 || runConflictCount > 0 || runUncertainCount > 0

      let finalStatus: RecordManifestBatchStatus
      if (stopReason === 'cancelled') finalStatus = 'cancelled'
      else if (stopReason === 'account_changed') finalStatus = 'stopped_account_changed'
      else if (stopReason === 'authentication_required') finalStatus = 'stopped_auth_required'
      else if (stopReason === 'manifest_tampered' || hasErrors || unexpectedWorkerError !== undefined) finalStatus = 'completed_with_errors'
      else finalStatus = 'completed'

      checkpoint.status = finalStatus
      await compactCheckpointAtomic()
      await persistQueue

      if (persistenceError !== undefined) {
        throw recordManifestError(
          'record-manifest-checkpoint-write-failed',
          '写入导入断点失败，已停止派发后续记录并等待在途请求收敛，请检查磁盘空间后重新预检恢复',
          true,
          500,
        )
      }

      if (unexpectedWorkerError !== undefined) {
        throw unexpectedWorkerError
      }

      await this.pruneOldCheckpoints(session.userId, plan.importBatchId)

      // Invalidate UI/feed projection once at batch end when new records were synced for the same account.
      if (newlySyncedCount > 0 && stopReason !== 'account_changed' && stopReason !== 'authentication_required') {
        try {
          const current = await this.deps.requireSession()
          if (current.userId === session.userId) {
            await this.deps.invalidateRecordProjection?.()
          }
        } catch {
          // Best-effort refresh must never mask accepted cloud writes.
        }
      }

      if (stopReason === 'manifest_tampered') {
        throw workerFatalError instanceof ArkmePluginError
          ? workerFatalError
          : recordManifestError('record-manifest-snapshot-tampered', '冻结的导入快照完整性校验失败', false, 409)
      }

      const counts: RecordManifestImportCounts = {
        synced: newlySyncedCount,
        alreadySynced: alreadySyncedRunCount,
        failed: runFailedCount,
        conflict: runConflictCount,
        uncertain: runUncertainCount,
        pending: stopReason === 'cancelled' ? 0 : remaining,
        cancelled: stopReason === 'cancelled' ? remaining : 0,
      }

      return {
        contractVersion: RECORD_MANIFEST_IMPORT_CONTRACT_VERSION,
        importBatchId: plan.importBatchId,
        manifestSha256: plan.manifestSha256,
        status: finalStatus,
        totalItems: plan.totalItems,
        counts,
        errorCodeCounts: plainErrorCodeCounts(runErrorCodeCounts),
        errorSamples: runErrorSamples,
        ...(stopReason === undefined ? {} : { stopped: stopReason }),
      }
    } finally {
      input.signal?.removeEventListener('abort', onExternalAbort)
      if (this.activeRuns.get(input.expectedUserId) === activeRun) {
        this.activeRuns.delete(input.expectedUserId)
      }
      resolveSettled()
      await cleanupPlanFile()
    }
  }

  async status(importBatchId: string, signal?: AbortSignal): Promise<RecordManifestImportStatus> {
    this.assertActive()
    signal?.throwIfAborted()
    const normalizedBatchId = validateImportBatchId(importBatchId)
    const session = await this.requireScopedSession()
    const active = this.activeRuns.get(session.userId)
    if (active !== undefined && active.importBatchId === normalizedBatchId && active.latestCheckpoint !== undefined) {
      const summarized = summarizeCheckpointCounts(active.latestCheckpoint)
      return {
        contractVersion: RECORD_MANIFEST_IMPORT_CONTRACT_VERSION,
        importBatchId: normalizedBatchId,
        found: true,
        active: true,
        status: active.latestCheckpoint.status,
        manifestSha256: active.latestCheckpoint.manifestSha256,
        totalItems: active.latestCheckpoint.totalItems,
        updatedAtMillis: active.latestCheckpoint.updatedAtMillis,
        counts: summarized.counts,
        errorCodeCounts: summarized.errorCodeCounts,
        errorSamples: summarized.errorSamples,
      }
    }
    const checkpoint = await this.readCheckpoint(session.userId, normalizedBatchId)
    if (checkpoint === undefined) {
      return {
        contractVersion: RECORD_MANIFEST_IMPORT_CONTRACT_VERSION,
        importBatchId: normalizedBatchId,
        found: false,
        active: false,
      }
    }
    const summarized = summarizeCheckpointCounts(checkpoint)
    return {
      contractVersion: RECORD_MANIFEST_IMPORT_CONTRACT_VERSION,
      importBatchId: normalizedBatchId,
      found: true,
      active: active !== undefined && active.importBatchId === normalizedBatchId,
      status: checkpoint.status,
      manifestSha256: checkpoint.manifestSha256,
      totalItems: checkpoint.totalItems,
      updatedAtMillis: checkpoint.updatedAtMillis,
      counts: summarized.counts,
      errorCodeCounts: summarized.errorCodeCounts,
      errorSamples: summarized.errorSamples,
    }
  }

  async cancel(importBatchId: string, signal?: AbortSignal): Promise<RecordManifestImportCancelResult> {
    this.assertActive()
    signal?.throwIfAborted()
    const normalizedBatchId = validateImportBatchId(importBatchId)
    const session = await this.requireScopedSession()
    const active = this.activeRuns.get(session.userId)
    if (active !== undefined && active.importBatchId === normalizedBatchId) {
      active.cancelRequested = true
      active.sleepAbortController.abort()
      await active.settledPromise
      const after = await this.readCheckpoint(session.userId, normalizedBatchId)
      const summarized = after === undefined ? undefined : summarizeCheckpointCounts(after)
      return {
        contractVersion: RECORD_MANIFEST_IMPORT_CONTRACT_VERSION,
        importBatchId: normalizedBatchId,
        found: true,
        cancelledActiveRun: true,
        ...(after === undefined ? {} : { status: after.status }),
        ...(summarized === undefined ? {} : { counts: summarized.counts }),
      }
    }
    const checkpoint = await this.readCheckpoint(session.userId, normalizedBatchId)
    if (checkpoint === undefined) {
      return {
        contractVersion: RECORD_MANIFEST_IMPORT_CONTRACT_VERSION,
        importBatchId: normalizedBatchId,
        found: false,
        cancelledActiveRun: false,
      }
    }
    const summarized = summarizeCheckpointCounts(checkpoint)
    return {
      contractVersion: RECORD_MANIFEST_IMPORT_CONTRACT_VERSION,
      importBatchId: normalizedBatchId,
      found: true,
      cancelledActiveRun: false,
      status: checkpoint.status,
      counts: summarized.counts,
    }
  }

  clearUser(userId: number): void {
    const active = this.activeRuns.get(userId)
    if (active !== undefined) {
      active.cancelRequested = true
      active.sleepAbortController.abort()
    }
    for (const [planRef, entry] of [...this.plans.entries()]) {
      if (entry.plan.expectedUserId === userId && !entry.claimed) {
        this.deletePlanEntry(planRef, entry)
      }
    }
    this.scavengedUsers.delete(userId)
    void rm(this.plansDir(userId), { recursive: true, force: true }).catch(() => {})
  }

  dispose(): void {
    this.disposed = true
    for (const active of this.activeRuns.values()) {
      active.cancelRequested = true
      active.sleepAbortController.abort()
    }
    for (const [planRef, entry] of [...this.plans.entries()]) {
      this.deletePlanEntry(planRef, entry)
    }
    this.scavengedUsers.clear()
  }
}
