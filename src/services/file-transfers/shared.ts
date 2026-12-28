import type { PendingAttachment, AttachmentReceipt, ProgressiveCapability, ProgressiveTarget } from '../progressive-attachments.js'
import type { ArkmeUploadCompletion, ArkmeUploadCompletionRecovery } from '../media-service.js'
import type { TeamSendTask } from '../../team-send-contract.js'
import { createHash } from 'node:crypto'
import { open, readFile, stat } from 'node:fs/promises'
import { CustomSource, Input, MATROSKA, MP4, QTFF, WEBM } from 'mediabunny'
import type {
  ArkmeFileProgress,
  ArkmeFileSendInput,
  ArkmeFileSendTask,
  ArkmeLocalFile,
} from '../../file-transfer-contract.js'
import type { ArkmeUploadedAsset, ArkmeSourceSendResult } from '../../types.js'
import { ArkmePluginError } from '../service.js'
import { inspectImageBytes, loadOptionalSharp, requestDesktopImageBridge } from '../sharp-loader.js'
import { rm, unlink } from 'node:fs/promises'

export type Metadata = Pick<ArkmeLocalFile, 'fileName' | 'mimeType' | 'size'>

export interface StoredFile extends ArkmeLocalFile {
  sha256: string
  createdAtMillis: number
  lastAccessedAtMillis?: number
  asset?: ArkmeUploadedAsset
  retention?: 'references'
  longArticle?: true
}

export interface StoredSendTask extends ArkmeFileSendTask {
  orderedPipeline?: true
  awaitingPipeline?: true
  inlinePhotoPreviewSupported?: true
  photoThumbnailSupported?: true
  photoThumbnails?: Record<string, ProgressiveTarget>
  completions?: Record<string, { generation: number; completion: ArkmeUploadCompletion }>
  retryAfterMillis?: number
  sourceKey?: string
  contentDigest?: string
}

export interface FileState {
  version: 1
  files: Record<string, StoredFile>
  tasks: StoredSendTask[]
  textTasks: StoredSendTask[]
  originals: Record<string, string>
  teamSends?: TeamSendTask[]
}

export type FileTransferSendOutcome =
  | { kind: 'owner_accepted'; result: ArkmeSourceSendResult }
  | { kind: 'owner_not_accepted'; message: string; code?: string; retryable?: boolean; retryAfterMillis?: number }
  | { kind: 'owner_outcome_unknown'; message?: string; code?: string; retryAfterMillis?: number }

export interface FileTransferPorts {
  onProgressChange?(userId: number, taskRef: string, task?: ArkmeFileSendTask): void
  orderedSendsReady?(): boolean
  runOrderedSends?(actions: readonly (() => Promise<void>)[]): Promise<void>
  currentUser(): Promise<number>
  retainedFileRefs?(userId: number): Promise<readonly string[]>
  validateSource(sourceRef: string, userId: number): Promise<string | void>
  upload(path: string, metadata: StoredFile, progress: (value: ArkmeFileProgress) => void, userId: number, signal: AbortSignal): Promise<ArkmeUploadedAsset>
  progressive?: {
    supported(userId: number, signal: AbortSignal): Promise<ProgressiveCapability>
    uploadPhotoThumbnail?(path: string, target: ProgressiveTarget, userId: number, signal: AbortSignal): Promise<void>
    reconcile(recordUid: string, userId: number, signal: AbortSignal): Promise<AttachmentReceipt[]>
    retry(target: ProgressiveTarget, userId: number, signal: AbortSignal): Promise<AttachmentReceipt[]>
    upload(path: string, metadata: StoredFile, progress: (value: ArkmeFileProgress) => void, userId: number, signal: AbortSignal, target: ProgressiveTarget, recovery: ArkmeUploadCompletionRecovery): Promise<ArkmeUploadedAsset>
  }
  send(
    input: ArkmeFileSendInput,
    assets: ArkmeUploadedAsset[],
    backgroundSound: import('../../types.js').ArkmeRichBackgroundSoundInput | undefined,
    userId: number,
    signal: AbortSignal,
    pending?: PendingAttachment[],
  ): Promise<FileTransferSendOutcome>
  fetchMedia(ref: string, signal: AbortSignal): Promise<{ response: Response; descriptor: Metadata & { controlledGrant?: true } }>
  verifyControlledMediaAccess?(ref: string, signal?: AbortSignal): Promise<boolean>
  openPath?(path: string, signal: AbortSignal): Promise<void>
  /** null is an exact negative owner receipt; undefined is inconclusive. */
  reconcile?(input: ArkmeFileSendInput, signal: AbortSignal): Promise<ArkmeSourceSendResult | undefined | null>
}

export interface ToolStagingBatchLedger {
  userId: number
  batchId: string
  committedBytes: number
  reservedBytes: number
  inFlightOps: number
  createdAtMillis: number
  timer?: ReturnType<typeof setTimeout> | undefined
}

export interface FileTransfersOptions {
  toolStagingTtlMs?: number
  maxControlledBytes?: number
  now?: () => number
}

export const REF = /^arkme-file-v1\.[0-9a-f-]{36}$/
export const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i
export const MAX_VIDEO_PROBE_READ_BYTES = 32 * 1024 * 1024
export const MAX_CONCURRENT_RECEPTIONS = 4
export const MAX_QUEUED_RECEPTIONS = 16
export const RECEIVED_ACCESS_TOUCH_INTERVAL_MS = 60 * 60_000
export const TOOL_STAGING_TTL_MS = 15 * 60_000
export const TOOL_STAGING_MAX_BATCHES_PER_USER = 16
export const TOOL_STAGING_MAX_BYTES_PER_USER = 1024 * 1024 * 1024
export const TOOL_STAGING_HEAD_BYTES = 4096
export const TOOL_STAGING_PRUNE_SCAN_LIMIT = 256
export const TOOL_STAGING_CONSUMED_HISTORY_LIMIT = 1024
export const TOOL_STAGING_COMMIT_REFS_FILE = 'commit-refs.json'

export function allTasks(state: FileState): StoredSendTask[] {
  return [...state.tasks, ...state.textTasks]
}

export function taskListKey(task: Pick<ArkmeFileSendInput, 'fileRefs'>): 'tasks' | 'textTasks' {
  return task.fileRefs.length ? 'tasks' : 'textTasks'
}

export const progressiveAttachmentUid = (recordUid: string, fileRef: string): string =>
  `pa-${createHash('sha256').update(`${recordUid}:${fileRef}`).digest('hex')}`

export const fail = (code: string, message: string) => new ArkmePluginError(code, message, false, 400)
export const clone = <T>(value: T): T => structuredClone(value)

export const validLocation = (location: ArkmeFileSendInput['location']): boolean => location === undefined || (
  Number.isFinite(location.latitude) && location.latitude >= -90 && location.latitude <= 90
  && Number.isFinite(location.longitude) && location.longitude >= -180 && location.longitude <= 180
  && Number.isSafeInteger(location.capturedAtMillis) && location.capturedAtMillis > 0
)

export function contentDigest(content: ArkmeFileSendInput['content']): string {
  return createHash('sha256').update(JSON.stringify(content)).digest('hex')
}

export const publicFile = (file: ArkmeLocalFile): ArkmeLocalFile => ({
  fileRef: file.fileRef,
  fileName: file.fileName,
  mimeType: file.mimeType,
  size: file.size,
  fileKind: file.fileKind,
  ...(file.imageDimensions ? { imageDimensions: file.imageDimensions } : {}),
  ...(file.inlinePhotoPreview ? { inlinePhotoPreview: file.inlinePhotoPreview } : {}),
  ...(file.durationSec && Number.isFinite(file.durationSec) && file.durationSec > 0 ? { durationSec: Math.round(file.durationSec) } : {}),
  ...(file.origin === 'local' || file.origin === 'received' ? { origin: file.origin } : {}),
})

export const nativeOpenFileName = (fileName: string): string => {
  const cleaned = fileName.replace(/[<>:"/\\|?*\u0000-\u001f\u007f]/g, '_').trim().replace(/^[. ]+|[. ]+$/g, '')
  const extension = /\.[a-zA-Z0-9]{1,16}$/.exec(cleaned)?.[0] ?? ''
  let stem = (extension === '' ? cleaned : cleaned.slice(0, -extension.length)).replace(/[. ]+$/g, '')
  if (stem === '' || stem === '.' || stem === '..') stem = 'file'
  stem = stem.slice(0, Math.max(1, 180 - extension.length))
  if (/^(?:CON|PRN|AUX|NUL|COM[1-9]|LPT[1-9])$/i.test(stem)) stem = `_${stem}`
  return `${stem}${extension}`
}

/** Explicit cleanup helper: ignores ENOENT and logs unexpected non-benign cleanup errors without hiding lock/state bugs. */
export function ignoreCleanupError(scope: string, error: unknown): void {
  const code = (error as NodeJS.ErrnoException | undefined)?.code
  if (code === 'ENOENT') return
  console.warn('dsh-arkme: file_transfer_cleanup_failed', JSON.stringify({
    scope,
    code: typeof code === 'string' ? code : (error instanceof Error ? error.name : 'unknown'),
  }))
}

export async function tryCleanup(scope: string, action: () => Promise<unknown>): Promise<void> {
  try {
    await action()
  } catch (error) {
    ignoreCleanupError(scope, error)
  }
}

export async function tryUnlink(path: string, scope: string): Promise<void> {
  await tryCleanup(scope, () => unlink(path))
}

export async function tryRm(path: string, scope: string): Promise<void> {
  await tryCleanup(scope, () => rm(path, { recursive: true, force: true }))
}

export async function tryCloseHandle(
  handle: { close(): Promise<void> } | undefined,
  scope: string,
): Promise<void> {
  if (handle === undefined) return
  await tryCleanup(scope, () => handle.close())
}

export async function readPhotoPresentation(path: string): Promise<Pick<ArkmeLocalFile, 'imageDimensions' | 'inlinePhotoPreview'>> {
  try {
    const sharp = await loadOptionalSharp()
    if (sharp !== undefined) {
      const image = sharp(path)
      const { autoOrient } = await image.metadata()
      const { width, height } = autoOrient
      if (width <= 0 || height <= 0) return {}
      const thumbnail = await image.rotate().resize(32, 32, { fit: 'inside', withoutEnlargement: true })
        .flatten({ background: '#eee' }).jpeg({ quality: 35 }).toBuffer().catch(() => undefined)
      return { imageDimensions: autoOrient, ...(thumbnail && thumbnail.length <= 1536 ? { inlinePhotoPreview: thumbnail.toString('base64') } : {}) }
    }
    const info = await stat(path)
    if (info.size <= 0 || info.size > 10 * 1024 * 1024) return {}
    const bytes = await readFile(path)
    const inspected = inspectImageBytes(bytes)
    if (inspected === undefined) return {}
    const imageDimensions = { width: inspected.orientedWidth, height: inspected.orientedHeight }
    let inlinePhotoPreview: string | undefined
    if (inspected.format === 'png' || inspected.format === 'jpeg') {
      const bridged = await requestDesktopImageBridge('image.thumbnail', {
        contentBase64: bytes.toString('base64'),
        maxSide: 32,
        quality: 35,
        maxBytes: 1536,
      }).catch(() => undefined)
      if (typeof bridged?.thumbnailBase64 === 'string' && bridged.thumbnailBase64 !== '') {
        inlinePhotoPreview = bridged.thumbnailBase64
      }
    }
    return { imageDimensions, ...(inlinePhotoPreview ? { inlinePhotoPreview } : {}) }
  } catch (error) {
    ignoreCleanupError('photo-presentation', error)
  }
  return {}
}

export async function readVideoDurationSec(filePath: string): Promise<Pick<ArkmeLocalFile, 'durationSec'>> {
  let handle: Awaited<ReturnType<typeof open>> | undefined
  let input: Input | undefined
  try {
    handle = await open(filePath, 'r')
    const fileSize = (await handle.stat()).size
    if (fileSize <= 0) return {}
    const fileHandle = handle
    input = new Input({
      source: new CustomSource({
        getSize: () => fileSize,
        read: async (start, end) => {
          const length = Math.max(0, end - start)
          if (length > MAX_VIDEO_PROBE_READ_BYTES) throw new Error('video-metadata-read-too-large')
          const bytes = new Uint8Array(length)
          const { bytesRead } = await fileHandle.read(bytes, 0, length, start)
          return bytes.subarray(0, bytesRead)
        },
        prefetchProfile: 'fileSystem',
      }),
      formats: [MP4, QTFF, WEBM, MATROSKA],
    })
    if (!await input.canRead()) return {}
    const tracks = await input.getTracks()
    const durationSeconds = await input.getDurationFromMetadata(tracks) ?? await input.computeDuration(tracks)
    if (typeof durationSeconds === 'number' && Number.isFinite(durationSeconds) && durationSeconds > 0) {
      return { durationSec: Math.max(1, Math.round(durationSeconds)) }
    }
  } catch (error) {
    ignoreCleanupError('video-duration-probe', error)
  } finally {
    input?.dispose()
    await tryCloseHandle(handle, 'video-duration-handle')
  }
  return {}
}
