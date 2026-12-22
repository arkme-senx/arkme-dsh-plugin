// PARITY_SPEC: docs/feature-parity/dsh-file-staging-and-markdown-write.md (跨端对齐必读：产品红线、已下线项与实测避坑清单)
import { execFile } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { constants as fsConstants } from 'node:fs'
import { lstat, open, readlink, realpath, stat, type FileHandle } from 'node:fs/promises'
import { isAbsolute, join, relative, sep, win32 } from 'node:path'
import { promisify } from 'node:util'
import type { Agent } from '@deepseek-ai/dsh-agent'
import type {
  AttachmentStore,
  FileAttachmentRef,
  ImageAttachmentRef,
  ImageMediaType,
} from '@deepseek-ai/dsh-attachment'
import { readSessionEvents } from './dsh-session-events.js'
import {
  arkmeNormalizedFileMimeType,
  type ArkmeFilePolicy,
  type ArkmeToolStagePreparedBatch,
  type ArkmeToolStagePreparedItem,
  type ArkmeToolStageSnapshotCreated,
} from './file-transfer-contract.js'
import { ArkmePluginError } from './services/service.js'

const execFileAsync = promisify(execFile)

export const DSH_FILE_STAGE_CONFIRMATION_TTL_MS = 10 * 60_000
export const DSH_FILE_STAGE_MAX_BATCH_BYTES = 500 * 1024 * 1024
const MAX_SESSION_ATTACHMENT_LIST = 50
const MAX_WORKSPACE_PATH_LENGTH = 1024
const READ_CHUNK_BYTES = 64 * 1024
const MAX_SAFE_SVG_BYTES = 2 * 1024 * 1024
const DARWIN_LSOF_PATH = '/usr/sbin/lsof'
const DARWIN_LSOF_TIMEOUT_MS = 5_000
const DARWIN_LSOF_MAX_BUFFER_BYTES = 512 * 1024

const SUPPORTED_DSH_IMAGE_MEDIA_TYPES = new Set<string>(['image/png', 'image/jpeg', 'image/webp', 'image/gif'])

const RASTER_IMAGE_EXTENSIONS = new Set([
  'jpg', 'jpeg', 'png', 'gif', 'webp', 'bmp', 'tif', 'tiff', 'avif', 'heic', 'heif',
])

const ZIP_DOCUMENT_MIME_BY_EXTENSION: Readonly<Record<string, string>> = {
  docx: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  xlsx: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  pptx: 'application/vnd.openxmlformats-officedocument.presentationml.presentation',
  odt: 'application/vnd.oasis.opendocument.text',
  ods: 'application/vnd.oasis.opendocument.spreadsheet',
  odp: 'application/vnd.oasis.opendocument.presentation',
  epub: 'application/epub+zip',
  jar: 'application/java-archive',
}

const SENSITIVE_PATH_SEGMENTS = new Set(['.git', '.ssh', '.gnupg', '.aws'])

const SENSITIVE_FILE_NAME_PATTERNS: readonly RegExp[] = [
  /^\.env(?:\..+)?$/i,
  /(?:^|\.)(?:pem|key|p12|pfx|jks|kdbx)$/i,
  /^(?:id_rsa|id_dsa|id_ecdsa|id_ed25519|authorized_keys|known_hosts|\.npmrc|\.netrc|\.pypirc|\.dockercfg)$/i,
]

export interface DshSessionImageAttachmentSummary {
  kind: 'image'
  messageId: string
  attachmentId: string
  position: number
  mediaType: ImageMediaType
  bytes: number
  width: number
  height: number
  name?: string
}

export interface DshSessionFileAttachmentSummary {
  kind: 'file'
  messageId: string
  attachmentId: string
  position: number
  bytes: number
  name: string
}

export type DshSessionAttachmentSummary = DshSessionImageAttachmentSummary | DshSessionFileAttachmentSummary

export interface DshAttachmentStageSelection {
  messageId: string
  attachmentId: string
  fileName?: string
}

export interface DshFileStageSnapshotPort {
  fileCapabilities(): ArkmeFilePolicy
  fileSessionUser(): Promise<number>
  fileStageSnapshotCreate(
    expectedUserId: number,
    batchId: string,
    source: Uint8Array | AsyncIterable<Uint8Array>,
    options: { maxBytes: number; expectedBytes?: number; signal?: AbortSignal },
  ): Promise<ArkmeToolStageSnapshotCreated>
  fileStageSnapshotDiscard(expectedUserId: number, batchId: string): Promise<void>
}

export interface WorkspaceOpenTestHooks {
  platform?: NodeJS.Platform
  lsofPath?: string
  beforeFinalOpen?: () => void | Promise<void>
  afterFinalOpen?: () => void | Promise<void>
}

export interface OpenedSafeWorkspaceFile {
  handle: FileHandle
  size: number
  fileName: string
  normalizedPath: string
  verifyStillContained(signal?: AbortSignal): Promise<void>
  close(): Promise<void>
}

type ResolvedSessionAttachment =
  | { kind: 'image'; messageId: string; ref: ImageAttachmentRef; position: number }
  | { kind: 'file'; messageId: string; ref: FileAttachmentRef; position: number }

function stagingError(code: string, message: string, httpStatus = 400): ArkmePluginError {
  return new ArkmePluginError(code, message, false, httpStatus)
}

function isAbortError(error: unknown): boolean {
  return error instanceof Error && error.name === 'AbortError'
}

function sanitizeDisplayLabel(raw: string | undefined): string {
  return typeof raw === 'string'
    ? raw.trim().replace(/[\u0000-\u001F\u007F/\\]/gu, '_').slice(0, 200)
    : ''
}

function parseImageAttachmentRef(value: unknown): ImageAttachmentRef | undefined {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) return undefined
  const block = value as { type?: unknown; attachment?: unknown }
  if (block.type !== 'image' || block.attachment === null || typeof block.attachment !== 'object') return undefined
  const ref = block.attachment as Partial<ImageAttachmentRef>
  if (typeof ref.attachmentId !== 'string' || ref.attachmentId.trim() === ''
    || !SUPPORTED_DSH_IMAGE_MEDIA_TYPES.has(String(ref.mediaType))
    || !Number.isSafeInteger(ref.bytes) || Number(ref.bytes) <= 0
    || !Number.isSafeInteger(ref.width) || Number(ref.width) <= 0
    || !Number.isSafeInteger(ref.height) || Number(ref.height) <= 0) return undefined
  return ref as ImageAttachmentRef
}

function parseFileAttachmentRef(value: unknown): FileAttachmentRef | undefined {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) return undefined
  const block = value as { type?: unknown; attachment?: unknown }
  if (block.type !== 'file' || block.attachment === null || typeof block.attachment !== 'object') return undefined
  const ref = block.attachment as Partial<FileAttachmentRef>
  if (typeof ref.attachmentId !== 'string' || ref.attachmentId.trim() === ''
    || typeof ref.name !== 'string' || ref.name.trim() === ''
    || !Number.isSafeInteger(ref.bytes) || Number(ref.bytes) <= 0) return undefined
  return ref as FileAttachmentRef
}

function parseSessionAttachmentBlock(value: unknown): { kind: 'image'; ref: ImageAttachmentRef } | { kind: 'file'; ref: FileAttachmentRef } | undefined {
  const image = parseImageAttachmentRef(value)
  if (image !== undefined) return { kind: 'image', ref: image }
  const file = parseFileAttachmentRef(value)
  if (file !== undefined) return { kind: 'file', ref: file }
  return undefined
}

function extensionOf(fileName: string): string | undefined {
  const match = /\.([A-Za-z0-9]{1,16})$/u.exec(fileName.trim())
  return match?.[1]?.toLowerCase()
}

function extensionForImageMime(mediaType: ImageMediaType): string {
  switch (mediaType) {
    case 'image/jpeg': return 'jpg'
    case 'image/png': return 'png'
    case 'image/webp': return 'webp'
    case 'image/gif': return 'gif'
  }
}

export function sanitizeStageDisplayFileName(rawName: string | undefined, fallbackName: string): string {
  const candidate = (rawName ?? '').trim()
  if (candidate === '') return fallbackName
  if (candidate.length > 255 || /[\u0000-\u001F\u007F/\\]/u.test(candidate) || candidate === '.' || candidate === '..') {
    throw stagingError('file-stage-name-invalid', '文件名不能包含路径分隔符或控制字符')
  }
  return candidate
}

/** List direct-user image and file attachments from the current DSH session without exposing host paths. */
export function listSessionDirectUserAttachments(
  agent: Agent,
  maxItems = MAX_SESSION_ATTACHMENT_LIST,
): DshSessionAttachmentSummary[] {
  const limit = Math.max(1, Math.min(MAX_SESSION_ATTACHMENT_LIST, Math.trunc(maxItems)))
  const collected: DshSessionAttachmentSummary[] = []
  const events = readSessionEvents(agent.session)
  for (let eventIndex = events.length - 1; eventIndex >= 0 && collected.length < limit; eventIndex -= 1) {
    const event = events[eventIndex]!
    if (event.type !== 'user/message' || event.data.source.kind !== 'user') continue
    const messageId = typeof event.data.id === 'string' ? event.data.id.trim() : ''
    if (messageId === '') continue
    const entries = event.data.content
      .map(parseSessionAttachmentBlock)
      .filter((entry): entry is NonNullable<ReturnType<typeof parseSessionAttachmentBlock>> => entry !== undefined)
    for (let position = entries.length; position >= 1 && collected.length < limit; position -= 1) {
      const entry = entries[position - 1]!
      if (entry.kind === 'image') {
        const cleanName = sanitizeDisplayLabel(entry.ref.name)
        collected.push({
          kind: 'image',
          messageId,
          attachmentId: String(entry.ref.attachmentId),
          position,
          mediaType: entry.ref.mediaType,
          bytes: entry.ref.bytes,
          width: entry.ref.width,
          height: entry.ref.height,
          ...(cleanName === '' ? {} : { name: cleanName }),
        })
      } else {
        const cleanName = sanitizeDisplayLabel(entry.ref.name) || `dsh-file-${String(position)}`
        collected.push({
          kind: 'file',
          messageId,
          attachmentId: String(entry.ref.attachmentId),
          position,
          bytes: entry.ref.bytes,
          name: cleanName,
        })
      }
    }
  }
  return collected
}

/** Backwards-compatible alias listing direct-user image and file attachments. */
export const listSessionDirectUserImageAttachments = listSessionDirectUserAttachments

/** Resolve one exact direct-user image or file attachment by (messageId, attachmentId); never fall back to latest message. */
export function findSessionDirectUserAttachment(
  agent: Agent,
  messageId: string,
  attachmentId: string,
): ResolvedSessionAttachment {
  const normalizedMessageId = messageId.trim()
  const normalizedAttachmentId = attachmentId.trim()
  if (normalizedMessageId === '' || normalizedAttachmentId === '') {
    throw stagingError('file-stage-attachment-invalid', '必须提供精确的 message_id 和 attachment_id')
  }
  for (const event of readSessionEvents(agent.session)) {
    if (event.type !== 'user/message' || event.data.source.kind !== 'user') continue
    if (event.data.id !== normalizedMessageId) continue
    let position = 0
    for (const block of event.data.content) {
      const parsed = parseSessionAttachmentBlock(block)
      if (parsed === undefined) continue
      position += 1
      if (String(parsed.ref.attachmentId) === normalizedAttachmentId) {
        return parsed.kind === 'image'
          ? { kind: 'image', messageId: normalizedMessageId, ref: parsed.ref, position }
          : { kind: 'file', messageId: normalizedMessageId, ref: parsed.ref, position }
      }
    }
  }
  throw stagingError(
    'file-stage-attachment-not-found',
    '未在当前会话的直接用户消息中找到指定附件，请先调用 arkme_files_list(include_session_attachments=true) 获取准确引用',
    404,
  )
}

export function validateRelativeWorkspaceFilePath(rawPath: string): {
  normalizedPath: string
  segments: string[]
  fileName: string
} {
  if (typeof rawPath !== 'string' || rawPath === '' || rawPath !== rawPath.trim()
    || rawPath.length > MAX_WORKSPACE_PATH_LENGTH || /[\u0000-\u001F\u007F]/u.test(rawPath)) {
    throw stagingError('file-stage-path-invalid', 'workspace_paths 必须是非空的相对文件路径')
  }
  if (isAbsolute(rawPath) || win32.isAbsolute(rawPath)
    || rawPath.startsWith('/') || rawPath.startsWith('\\') || rawPath.startsWith('~') || /^[A-Za-z]:/u.test(rawPath)) {
    throw stagingError('file-stage-path-invalid', '禁止使用绝对路径或主目录路径，请使用当前工作区内的相对路径')
  }
  const segments = rawPath.split(/[\\/]/u)
  if (segments.length === 0 || segments.some(segment => segment === '' || segment === '.' || segment === '..')) {
    throw stagingError('file-stage-path-invalid', '工作区相对路径不允许包含 ..、. 或空路径段')
  }
  if (segments.some(segment => SENSITIVE_PATH_SEGMENTS.has(segment.toLowerCase()))) {
    throw stagingError('file-stage-path-forbidden', '为保护本机凭据安全，禁止暂存敏感目录中的文件', 403)
  }
  const fileName = segments[segments.length - 1]!
  if (fileName.length > 255 || SENSITIVE_FILE_NAME_PATTERNS.some(pattern => pattern.test(fileName))) {
    throw stagingError('file-stage-path-forbidden', '为保护本机凭据安全，禁止暂存密钥或敏感凭据文件', 403)
  }
  return { normalizedPath: segments.join('/'), segments, fileName }
}

function pathIsStrictlyInside(root: string, candidate: string): boolean {
  const rel = relative(root, candidate)
  return rel !== '' && rel !== '..' && !rel.startsWith(`..${sep}`) && !isAbsolute(rel)
}

function segmentMatchesExpected(actual: string, expected: string, platform: NodeJS.Platform): boolean {
  if (actual === expected) return true
  if (platform === 'darwin') {
    return actual.normalize('NFC').toLowerCase() === expected.normalize('NFC').toLowerCase()
  }
  return false
}

function assertKernelResolvedPathMatches(
  rootKernelPath: string,
  expectedRootRealPath: string,
  candidateKernelPath: string,
  expectedSegments: readonly string[],
  displayRelativePath: string,
  platform: NodeJS.Platform,
  validateLeafAsFile: boolean,
): void {
  if (!isAbsolute(rootKernelPath) || !isAbsolute(candidateKernelPath)) {
    throw stagingError('file-stage-path-forbidden', `无法核验工作区文件句柄边界：${displayRelativePath}`, 403)
  }
  if (rootKernelPath !== expectedRootRealPath) {
    throw stagingError('file-stage-file-changed', `工作区根目录在读取期间发生变化，请重试：${displayRelativePath}`, 409)
  }
  if (!pathIsStrictlyInside(rootKernelPath, candidateKernelPath)) {
    throw stagingError('file-stage-path-forbidden', `文件路径超出当前工作区范围：${displayRelativePath}`, 403)
  }
  const actualRelative = relative(rootKernelPath, candidateKernelPath)
  const actualSegments = actualRelative.split(sep)
  if (actualSegments.length !== expectedSegments.length
    || actualSegments.some((segment, index) => !segmentMatchesExpected(segment, expectedSegments[index]!, platform))) {
    throw stagingError('file-stage-path-forbidden', `文件句柄路径与授权工作区相对路径不一致：${displayRelativePath}`, 403)
  }
  if (validateLeafAsFile) {
    validateRelativeWorkspaceFilePath(actualSegments.join('/'))
  } else if (actualSegments.some(segment => SENSITIVE_PATH_SEGMENTS.has(segment.toLowerCase()))) {
    throw stagingError('file-stage-path-forbidden', '为保护本机凭据安全，禁止暂存敏感目录中的文件', 403)
  }
}

interface DarwinFdKernelInfo {
  fd: number
  type: string
  path: string
}

function parseDarwinLsofFftn0(stdout: string): Map<number, DarwinFdKernelInfo> {
  const result = new Map<number, DarwinFdKernelInfo>()
  let currentFd: number | undefined
  let currentType = ''
  let currentPath = ''
  const flush = () => {
    if (currentFd !== undefined && currentPath !== '') {
      result.set(currentFd, { fd: currentFd, type: currentType, path: currentPath })
    }
    currentFd = undefined
    currentType = ''
    currentPath = ''
  }
  for (const token of stdout.split('\0')) {
    const cleaned = token.replace(/^\r?\n/u, '')
    if (cleaned === '') continue
    const field = cleaned[0]
    const value = cleaned.slice(1)
    if (field === 'f') {
      flush()
      if (/^\d+$/u.test(value)) currentFd = Number(value)
    } else if (field === 't') {
      currentType = value
    } else if (field === 'n') {
      currentPath = value
    }
  }
  flush()
  return result
}

async function queryDarwinKernelFdPaths(
  fds: readonly number[],
  signal: AbortSignal | undefined,
  lsofPath: string,
): Promise<Map<number, DarwinFdKernelInfo>> {
  signal?.throwIfAborted()
  let stdout: string
  try {
    // Force a UTF-8 locale on macOS so lsof never octal/hex-escapes non-ASCII workspace paths when LC_ALL=C or unset.
    const lsofEnv: NodeJS.ProcessEnv = { ...process.env, LC_CTYPE: 'UTF-8', LANG: 'en_US.UTF-8' }
    delete lsofEnv.LC_ALL
    const executed = await execFileAsync(
      lsofPath,
      ['-nP', '-a', '-p', String(process.pid), '-d', fds.join(','), '-Fftn0'],
      {
        encoding: 'utf8',
        env: lsofEnv,
        timeout: DARWIN_LSOF_TIMEOUT_MS,
        maxBuffer: DARWIN_LSOF_MAX_BUFFER_BYTES,
        ...(signal === undefined ? {} : { signal }),
      },
    )
    stdout = executed.stdout
  } catch (error) {
    if (isAbortError(error)) throw error
    throw stagingError('file-stage-workspace-unsupported', '当前运行环境无法完成工作区文件句柄安全校验，请改用对话附件上传', 501)
  }
  return parseDarwinLsofFftn0(stdout)
}

async function readLinuxProcFdPath(fd: number, displayRelativePath: string): Promise<string> {
  try {
    return await readlink(`/proc/self/fd/${String(fd)}`)
  } catch {
    throw stagingError('file-stage-workspace-unsupported', `当前运行环境无法完成工作区文件句柄安全校验：${displayRelativePath}`, 501)
  }
}

function mapWorkspaceOpenErrno(error: unknown, normalizedPath: string, expectDirectory: boolean): ArkmePluginError {
  if (error instanceof ArkmePluginError) return error
  if (isAbortError(error)) throw error
  const code = (error as NodeJS.ErrnoException | undefined)?.code
  if (code === 'ELOOP') {
    return stagingError('file-stage-symlink-forbidden', `安全策略禁止通过符号链接读取文件：${normalizedPath}`, 403)
  }
  if (code === 'ENOTDIR') {
    return stagingError('file-stage-path-invalid', `路径中间段不是目录：${normalizedPath}`)
  }
  if (code === 'EISDIR') {
    return stagingError('file-stage-path-invalid', `只能暂存普通文件：${normalizedPath}`)
  }
  if (code === 'ENOENT') {
    return stagingError('file-stage-file-missing', `工作区文件不存在：${normalizedPath}`, 404)
  }
  if (code === 'EACCES' || code === 'EPERM') {
    return stagingError('file-stage-file-unreadable', `没有权限读取工作区${expectDirectory ? '目录' : '文件'}：${normalizedPath}`, 403)
  }
  return stagingError('file-stage-file-unreadable', `无法安全读取工作区文件：${normalizedPath}`, 400)
}

async function resolveWorkspaceRoot(agent: Agent, signal?: AbortSignal): Promise<string> {
  signal?.throwIfAborted()
  const cwd = agent.session.header?.cwd
  if (typeof cwd !== 'string' || cwd.trim() === '' || !isAbsolute(cwd)) {
    throw stagingError('file-stage-workspace-missing', '当前 DSH Agent 会话没有可用的工作区目录')
  }
  const rootRealPath = await realpath(cwd).catch(() => {
    throw stagingError('file-stage-workspace-missing', '当前工作区目录不存在或不可访问')
  })
  const rootInfo = await stat(rootRealPath).catch(() => undefined)
  if (!rootInfo?.isDirectory()) {
    throw stagingError('file-stage-workspace-missing', '当前工作区路径不是有效目录')
  }
  return rootRealPath
}

/**
 * Open a workspace regular file while binding every traversal step and the final
 * open FileHandle to kernel-verified workspace containment (rejecting symlinks,
 * ancestor directory swaps / ABA races, and unsupported platforms).
 */
export async function openSafeWorkspaceFile(
  agent: Agent,
  rawPath: string,
  signal?: AbortSignal,
  hooks?: WorkspaceOpenTestHooks,
): Promise<OpenedSafeWorkspaceFile> {
  const validated = validateRelativeWorkspaceFilePath(rawPath)
  const platform = hooks?.platform ?? process.platform
  const noFollowFlag = fsConstants.O_NOFOLLOW
  const directoryFlag = fsConstants.O_DIRECTORY
  const nonBlockFlag = typeof fsConstants.O_NONBLOCK === 'number' ? fsConstants.O_NONBLOCK : 0
  if ((platform !== 'darwin' && platform !== 'linux')
    || typeof noFollowFlag !== 'number'
    || typeof directoryFlag !== 'number') {
    throw stagingError(
      'file-stage-workspace-unsupported',
      '当前运行平台暂不支持安全读取工作区文件，请改用对话附件上传',
      501,
    )
  }

  const rootRealPath = await resolveWorkspaceRoot(agent, signal)
  const dirOpenFlags = fsConstants.O_RDONLY | directoryFlag | noFollowFlag
  const fileOpenFlags = fsConstants.O_RDONLY | noFollowFlag | nonBlockFlag

  let rootHandle: FileHandle | undefined
  const ancestorHandles: FileHandle[] = []
  let fileHandle: FileHandle | undefined

  const closeAll = async () => {
    await fileHandle?.close().catch(() => {})
    for (const handle of ancestorHandles.splice(0).reverse()) {
      await handle.close().catch(() => {})
    }
    await rootHandle?.close().catch(() => {})
  }

  try {
    signal?.throwIfAborted()
    try {
      rootHandle = await open(rootRealPath, dirOpenFlags)
    } catch (error) {
      throw mapWorkspaceOpenErrno(error, validated.normalizedPath, true)
    }
    const rootStat = await rootHandle.stat().catch(error => {
      throw mapWorkspaceOpenErrno(error, validated.normalizedPath, true)
    })
    if (!rootStat.isDirectory()) {
      throw stagingError('file-stage-workspace-missing', '当前工作区路径不是有效目录')
    }

    const dirSegments = validated.segments.slice(0, -1)
    let finalLstat: Awaited<ReturnType<typeof lstat>> | undefined

    if (platform === 'linux') {
      let parentHandle = rootHandle
      for (const segment of dirSegments) {
        signal?.throwIfAborted()
        try {
          const nextDir = await open(`/proc/self/fd/${String(parentHandle.fd)}/${segment}`, dirOpenFlags)
          ancestorHandles.push(nextDir)
          parentHandle = nextDir
        } catch (error) {
          throw mapWorkspaceOpenErrno(error, validated.normalizedPath, true)
        }
      }
      await hooks?.beforeFinalOpen?.()
      signal?.throwIfAborted()
      try {
        fileHandle = await open(`/proc/self/fd/${String(parentHandle.fd)}/${validated.fileName}`, fileOpenFlags)
      } catch (error) {
        throw mapWorkspaceOpenErrno(error, validated.normalizedPath, false)
      }
      await hooks?.afterFinalOpen?.()
    } else {
      let currentPath = rootRealPath
      for (const segment of dirSegments) {
        signal?.throwIfAborted()
        currentPath = join(currentPath, segment)
        try {
          const nextDir = await open(currentPath, dirOpenFlags)
          ancestorHandles.push(nextDir)
        } catch (error) {
          throw mapWorkspaceOpenErrno(error, validated.normalizedPath, true)
        }
      }
      const finalPath = join(currentPath, validated.fileName)
      finalLstat = await lstat(finalPath).catch(error => {
        throw mapWorkspaceOpenErrno(error, validated.normalizedPath, false)
      })
      if (finalLstat.isSymbolicLink()) {
        throw stagingError('file-stage-symlink-forbidden', `安全策略禁止通过符号链接读取文件：${validated.normalizedPath}`, 403)
      }
      if (!finalLstat.isFile()) {
        throw stagingError('file-stage-path-invalid', `只能暂存普通文件：${validated.normalizedPath}`)
      }
      await hooks?.beforeFinalOpen?.()
      signal?.throwIfAborted()
      try {
        fileHandle = await open(finalPath, fileOpenFlags)
      } catch (error) {
        throw mapWorkspaceOpenErrno(error, validated.normalizedPath, false)
      }
      await hooks?.afterFinalOpen?.()
    }

    signal?.throwIfAborted()
    const openedHandle = fileHandle
    const openedRoot = rootHandle
    const handleStat = await openedHandle.stat().catch(error => {
      throw mapWorkspaceOpenErrno(error, validated.normalizedPath, false)
    })
    if (!handleStat.isFile()) {
      throw stagingError('file-stage-path-invalid', `只能暂存普通文件：${validated.normalizedPath}`)
    }
    if (finalLstat !== undefined && finalLstat.ino !== 0 && handleStat.ino !== 0
      && (handleStat.dev !== finalLstat.dev || handleStat.ino !== finalLstat.ino)) {
      throw stagingError('file-stage-file-changed', `文件在读取期间发生变化，请重试：${validated.normalizedPath}`, 409)
    }
    if (handleStat.size <= 0) {
      throw stagingError('file-stage-file-empty', `不能暂存空文件：${validated.normalizedPath}`)
    }

    const expectedDev = handleStat.dev
    const expectedIno = handleStat.ino
    const expectedSize = handleStat.size
    const lsofPath = hooks?.lsofPath ?? DARWIN_LSOF_PATH

    const verifyKernelContainment = async (verifySignal?: AbortSignal): Promise<void> => {
      verifySignal?.throwIfAborted()
      const currentStat = await openedHandle.stat().catch(error => {
        throw mapWorkspaceOpenErrno(error, validated.normalizedPath, false)
      })
      if (!currentStat.isFile() || currentStat.size !== expectedSize
        || (expectedIno !== 0 && currentStat.ino !== 0 && (currentStat.dev !== expectedDev || currentStat.ino !== expectedIno))) {
        throw stagingError('file-stage-file-changed', `文件在读取期间发生变化，请重试：${validated.normalizedPath}`, 409)
      }
      if (platform === 'linux') {
        const rootKernelPath = await readLinuxProcFdPath(openedRoot.fd, validated.normalizedPath)
        const fileKernelPath = await readLinuxProcFdPath(openedHandle.fd, validated.normalizedPath)
        assertKernelResolvedPathMatches(
          rootKernelPath,
          rootRealPath,
          fileKernelPath,
          validated.segments,
          validated.normalizedPath,
          platform,
          true,
        )
        for (let index = 0; index < ancestorHandles.length; index += 1) {
          const dirKernelPath = await readLinuxProcFdPath(ancestorHandles[index]!.fd, validated.normalizedPath)
          assertKernelResolvedPathMatches(
            rootKernelPath,
            rootRealPath,
            dirKernelPath,
            validated.segments.slice(0, index + 1),
            validated.normalizedPath,
            platform,
            false,
          )
        }
        return
      }
      const queryFds = [openedRoot.fd, ...ancestorHandles.map(item => item.fd), openedHandle.fd]
      const fdMap = await queryDarwinKernelFdPaths(queryFds, verifySignal, lsofPath)
      const rootInfo = fdMap.get(openedRoot.fd)
      const fileInfo = fdMap.get(openedHandle.fd)
      if (rootInfo === undefined || rootInfo.type !== 'DIR' || fileInfo === undefined || fileInfo.type !== 'REG') {
        throw stagingError('file-stage-file-changed', `工作区文件句柄核验失败，请重试：${validated.normalizedPath}`, 409)
      }
      assertKernelResolvedPathMatches(
        rootInfo.path,
        rootRealPath,
        fileInfo.path,
        validated.segments,
        validated.normalizedPath,
        platform,
        true,
      )
      for (let index = 0; index < ancestorHandles.length; index += 1) {
        const dirInfo = fdMap.get(ancestorHandles[index]!.fd)
        if (dirInfo === undefined || dirInfo.type !== 'DIR') {
          throw stagingError('file-stage-file-changed', `工作区目录在读取期间发生变化，请重试：${validated.normalizedPath}`, 409)
        }
        assertKernelResolvedPathMatches(
          rootInfo.path,
          rootRealPath,
          dirInfo.path,
          validated.segments.slice(0, index + 1),
          validated.normalizedPath,
          platform,
          false,
        )
      }
    }

    await verifyKernelContainment(signal)

    return {
      handle: openedHandle,
      size: expectedSize,
      fileName: validated.fileName,
      normalizedPath: validated.normalizedPath,
      verifyStillContained: verifyKernelContainment,
      close: closeAll,
    }
  } catch (error) {
    await closeAll()
    if (error instanceof ArkmePluginError || isAbortError(error)) throw error
    throw stagingError('file-stage-file-unreadable', `无法安全读取工作区文件：${validated.normalizedPath}`, 400)
  }
}

function sniffIsoBmffBrand(head: Uint8Array): string | undefined {
  if (head.byteLength < 12) return undefined
  if (Buffer.from(head.subarray(4, 8)).toString('ascii') !== 'ftyp') return undefined
  const boxEnd = Math.min(head.byteLength, 64)
  const brands: string[] = [Buffer.from(head.subarray(8, 12)).toString('ascii')]
  for (let offset = 16; offset + 4 <= boxEnd; offset += 4) {
    brands.push(Buffer.from(head.subarray(offset, offset + 4)).toString('ascii'))
  }
  if (brands.some(brand => brand === 'avif' || brand === 'avis')) return 'image/avif'
  if (brands.some(brand => brand === 'heic' || brand === 'heix' || brand === 'hevc' || brand === 'hevx')) return 'image/heic'
  if (brands.some(brand => brand === 'mif1' || brand === 'msf1' || brand === 'heif')) return 'image/heif'
  if (brands.some(brand => brand === 'qt  ')) return 'video/quicktime'
  if (brands.some(brand => brand === 'M4A ')) return 'audio/mp4'
  if (brands.some(brand => ['mp41', 'mp42', 'isom', 'iso2', 'avc1', 'M4V ', 'mp4v'].includes(brand))) return 'video/mp4'
  return undefined
}

export function sniffMagicMimeType(head: Uint8Array, fileName: string): string | undefined {
  if (head.byteLength >= 8
    && head[0] === 0x89 && head[1] === 0x50 && head[2] === 0x4e && head[3] === 0x47
    && head[4] === 0x0d && head[5] === 0x0a && head[6] === 0x1a && head[7] === 0x0a) return 'image/png'
  if (head.byteLength >= 3 && head[0] === 0xff && head[1] === 0xd8 && head[2] === 0xff) return 'image/jpeg'
  if (head.byteLength >= 6) {
    const ascii6 = Buffer.from(head.subarray(0, 6)).toString('ascii')
    if (ascii6 === 'GIF87a' || ascii6 === 'GIF89a') return 'image/gif'
  }
  if (head.byteLength >= 12 && Buffer.from(head.subarray(0, 4)).toString('ascii') === 'RIFF') {
    const fourcc = Buffer.from(head.subarray(8, 12)).toString('ascii')
    if (fourcc === 'WEBP') return 'image/webp'
    if (fourcc === 'WAVE') return 'audio/wav'
    if (fourcc === 'AVI ') return 'video/x-msvideo'
  }
  if (head.byteLength >= 2 && head[0] === 0x42 && head[1] === 0x4d) return 'image/bmp'
  if (head.byteLength >= 4 && ((head[0] === 0x49 && head[1] === 0x49 && head[2] === 0x2a && head[3] === 0x00)
    || (head[0] === 0x4d && head[1] === 0x4d && head[2] === 0x00 && head[3] === 0x2a))) return 'image/tiff'
  const isoBmff = sniffIsoBmffBrand(head)
  if (isoBmff !== undefined) return isoBmff
  if (head.byteLength >= 5 && Buffer.from(head.subarray(0, 5)).toString('ascii') === '%PDF-') return 'application/pdf'
  if (head.byteLength >= 4 && head[0] === 0x50 && head[1] === 0x4b
    && ((head[2] === 0x03 && head[3] === 0x04) || (head[2] === 0x05 && head[3] === 0x06) || (head[2] === 0x07 && head[3] === 0x08))) {
    const ext = extensionOf(fileName)
    return (ext !== undefined ? ZIP_DOCUMENT_MIME_BY_EXTENSION[ext] : undefined) ?? 'application/zip'
  }
  if (head.byteLength >= 4 && head[0] === 0x1a && head[1] === 0x45 && head[2] === 0xdf && head[3] === 0xa3) {
    return extensionOf(fileName) === 'mkv' ? 'video/x-matroska' : 'video/webm'
  }
  if (head.byteLength >= 4 && Buffer.from(head.subarray(0, 4)).toString('ascii') === 'OggS') return 'audio/ogg'
  if (head.byteLength >= 4 && Buffer.from(head.subarray(0, 4)).toString('ascii') === 'fLaC') return 'audio/flac'
  if (head.byteLength >= 3 && Buffer.from(head.subarray(0, 3)).toString('ascii') === 'ID3') return 'audio/mpeg'
  if (head.byteLength >= 2 && head[0] === 0xff && (head[1] === 0xfb || head[1] === 0xf3 || head[1] === 0xf2)) return 'audio/mpeg'
  return undefined
}

function assertSafeSvgText(source: string, label: string): void {
  const withoutDeclaration = source.replace(/^\uFEFF?\s*<\?xml\s[^?]*\?>\s*/i, '')
  if (!/^<svg(?:\s|>)/i.test(withoutDeclaration)) {
    throw stagingError('file-stage-mime-mismatch', `文件内容不是有效的 SVG 图片：${label}`)
  }
  if (/<!DOCTYPE\b|<!ENTITY\b/i.test(source)
    || /<\s*(?:[\w.-]+:)?(?:script|style|foreignObject|image|use|a|iframe|object|embed|audio|video)\b/i.test(source)
    || /<\?(?!xml\s)/i.test(source)
    || /\s(?:on[a-z][\w:.-]*|style|(?:xlink:)?href|xml:base)\s*=/i.test(source)) {
    throw stagingError('file-stage-unsafe-svg', `SVG 包含不安全的脚本或外链元素，禁止暂存：${label}`)
  }
  for (const match of source.matchAll(/url\s*\(\s*([^)]*)\)/gi)) {
    const target = (match[1] ?? '').trim().replace(/^(['"])(.*)\1$/, '$2').trim()
    if (!/^#[A-Za-z_][\w:.-]*$/.test(target)) {
      throw stagingError('file-stage-unsafe-svg', `SVG 包含非本地资源引用，禁止暂存：${label}`)
    }
  }
}

export function resolveVerifiedWorkspaceMimeType(
  head: Uint8Array,
  fileName: string,
  fullSvgBytes?: Uint8Array,
): { mimeType: string; isImage: boolean } {
  const ext = extensionOf(fileName)
  const sniffed = sniffMagicMimeType(head, fileName)
  if (ext === 'svg') {
    if (fullSvgBytes === undefined) {
      throw stagingError('file-stage-unsafe-svg', `SVG 文件过大或无法安全校验：${fileName}`)
    }
    let decoded: string
    try {
      decoded = new TextDecoder('utf-8', { fatal: true }).decode(fullSvgBytes)
    } catch {
      throw stagingError('file-stage-mime-mismatch', `文件内容不是有效的 UTF-8 SVG：${fileName}`)
    }
    assertSafeSvgText(decoded, fileName)
    return { mimeType: 'image/svg+xml', isImage: true }
  }
  if (ext !== undefined && RASTER_IMAGE_EXTENSIONS.has(ext)) {
    if (sniffed === undefined || !sniffed.startsWith('image/')) {
      throw stagingError('file-stage-mime-mismatch', `文件内容与图片扩展名不匹配，无法暂存：${fileName}`)
    }
    return { mimeType: sniffed, isImage: true }
  }
  if (sniffed !== undefined) {
    return { mimeType: sniffed, isImage: sniffed.startsWith('image/') }
  }
  const byExt = arkmeNormalizedFileMimeType('', fileName)
  return { mimeType: byExt, isImage: byExt.startsWith('image/') }
}

async function* readFileHandleChunks(
  handle: FileHandle,
  displayRelativePath: string,
  signal?: AbortSignal,
): AsyncGenerator<Uint8Array> {
  const buffer = Buffer.allocUnsafe(READ_CHUNK_BYTES)
  let position = 0
  for (;;) {
    signal?.throwIfAborted()
    let bytesRead: number
    try {
      ;({ bytesRead } = await handle.read(buffer, 0, buffer.length, position))
    } catch (error) {
      if (isAbortError(error)) throw error
      throw stagingError('file-stage-file-unreadable', `读取工作区文件失败：${displayRelativePath}`, 500)
    }
    if (bytesRead <= 0) break
    position += bytesRead
    yield new Uint8Array(buffer.subarray(0, bytesRead))
  }
}

async function* sanitizeAttachmentFileStream(
  stream: AsyncIterable<Uint8Array>,
  fileName: string,
  signal?: AbortSignal,
): AsyncGenerator<Uint8Array> {
  try {
    for await (const chunk of stream) {
      signal?.throwIfAborted()
      yield chunk
    }
  } catch (error) {
    if (error instanceof ArkmePluginError || isAbortError(error)) throw error
    const code = (error as { code?: unknown } | undefined)?.code
    if (code === 'ATTACHMENT_FILES_UNSUPPORTED') {
      throw stagingError('file-stage-attachments-unavailable', '当前 DSH 运行环境不支持读取普通对话文件附件', 503)
    }
    if (code === 'ATTACHMENT_NOT_FOUND') {
      throw stagingError('file-stage-attachment-not-found', `对话文件附件已不存在：${fileName}`, 404)
    }
    if (code === 'ATTACHMENT_CORRUPT' || code === 'INVALID_ATTACHMENT_REF') {
      throw stagingError('file-stage-attachment-corrupt', `对话文件附件完整性校验失败，请重新发送文件：${fileName}`)
    }
    throw stagingError('file-stage-attachment-read-failed', `读取对话文件附件失败：${fileName}`, 500)
  }
}

async function collectBoundedBytes(
  stream: AsyncIterable<Uint8Array>,
  maxBytes: number,
  fileName: string,
  signal?: AbortSignal,
): Promise<Uint8Array> {
  const chunks: Uint8Array[] = []
  let total = 0
  for await (const chunk of stream) {
    signal?.throwIfAborted()
    if (chunk.byteLength === 0) continue
    total += chunk.byteLength
    if (total > maxBytes) {
      throw stagingError('file-stage-unsafe-svg', `SVG 文件过大或无法安全校验：${fileName}`)
    }
    chunks.push(Uint8Array.from(chunk))
  }
  return chunks.length === 1 ? chunks[0]! : new Uint8Array(Buffer.concat(chunks))
}

function formatByteSize(bytes: number): string {
  if (bytes >= 1024 * 1024) return `${(bytes / (1024 * 1024)).toFixed(2)} MiB`
  if (bytes >= 1024) return `${(bytes / 1024).toFixed(1)} KiB`
  return `${String(bytes)} B`
}

const REPLY_REJECT_PATTERN = /(?:取消|算了|不用|不要|不想|不打算|先别|别(?:暂存|导入|保存|执行|传|发|弄|做)?|拒绝|停止|放弃|不行|不可以|不对|不需要|不暂存|不导入|不确认|不同意|先不|暂不|撤回|停下|\b(?:no|nope|nah|cancel|cancelled|canceled|stop|abort|deny|denied|reject|rejected|decline|skip|never\s*mind|nevermind|don't|do\s+not)\b)/iu
const REPLY_QUESTION_PATTERN = /(?:[?？]|吗|么|什么|哪个|为什么|多大|多少|能否|是不是|\b(?:what|why|which|how|when|where)\b)/iu
const REPLY_CONFIRM_ACTION_ZH = /^(?:(?:嗯|好(?:的|吧)?|行|可以|没问题|是(?:的)?|对(?:的)?|请)[，,、\s]*)?(?:确认|同意|批准|允许)[，,、\s]*(?:暂存|导入)(?:[，,、\s]*(?:吧|呀|到本地|到即我|这些文件|这些图片|文件|图片|它们|谢谢))?$/u
const REPLY_CONFIRM_ACTION_EN = /^(?:(?:yes|yep|yeah|ok|okay|sure|please)[,\s]+)?(?:confirm|confirmed|approve|approved|allow)\s+(?:staging|stage|importing|import)(?:\s+(?:it|them|this|these|the\s+(?:file|files|image|images)))?(?:[,\s]+(?:please|thanks|thank\s+you))?$/iu
const PRESENTED_SURROUNDING_OVERRIDE_PATTERN = /(?:排除|跳过|不暂存|不导入|不要|改为|改成|换成|替换为|除了|仅暂存|只暂存|[\\/]|(?:\b(?:instead|exclude|excluded|skip|skipped|except|replace|only\s+stage|not\s+stage)\b)|(?:[A-Za-z0-9_-]+\.[A-Za-z0-9]{1,8}))/iu

function normalizeConfirmationText(raw: string): string {
  return raw
    .replace(/\r\n?/gu, '\n')
    .split('\n')
    .map(line => line.trimEnd())
    .join('\n')
    .trim()
}

/**
 * Verify that the single latest client-visible assistant message directly preceding the user's reply
 * presented the exact Host-generated confirmation block for this batch (including full workspace
 * relative paths or attachment origins, exact file names, count, and byte sizes), without surrounding
 * exclusion/override wording or substitute file targets.
 */
export function verifyDshFileStagePresentedPrompt(
  assistantTexts: readonly string[],
  batch: ArkmeToolStagePreparedBatch,
): boolean {
  if (assistantTexts.length !== 1 || batch.items.length === 0) return false
  const actual = normalizeConfirmationText(assistantTexts[0]!)
  const expected = normalizeConfirmationText(formatDshFileStageConfirmationQuestion(batch))
  if (actual === '' || expected === '') return false
  const index = actual.indexOf(expected)
  if (index === -1) return false
  const surrounding = `${actual.slice(0, index)}\n${actual.slice(index + expected.length)}`.trim()
  if (surrounding !== '' && PRESENTED_SURROUNDING_OVERRIDE_PATTERN.test(surrounding)) return false
  return true
}

/**
 * Host-side verification of direct human messages sent after a file-staging confirmation prompt.
 * - Any explicit refusal cancels the batch ('rejected').
 * - Any new attachment block (e.g. attaching file B while saying "导入这些文件") supersedes the
 *   pending batch ('superseded') so old batch A can never be committed.
 * - Bare generic affirmatives ("是的"/"好"/"yes"/"ok") and imperative new-file requests
 *   ("导入这些文件"/"stage these files") are never treated as confirmation; only a single
 *   text-only reply with an explicit confirmation verb + staging/import action approves execution.
 */
export function classifyDshFileStageUserReply(
  messages: readonly { text: string; hasAttachments?: boolean }[],
): 'approved' | 'rejected' | 'superseded' | 'unrelated' {
  if (messages.length === 0) return 'unrelated'
  for (const message of messages) {
    const trimmed = message.text.trim()
    if (trimmed !== '' && REPLY_REJECT_PATTERN.test(trimmed)) return 'rejected'
  }
  if (messages.some(message => message.hasAttachments === true)) return 'superseded'
  if (messages.length !== 1) return 'unrelated'
  const single = messages[0]!.text.trim()
  if (single === '' || single.length > 64 || /[\r\n]/u.test(single) || REPLY_QUESTION_PATTERN.test(single)) return 'unrelated'
  const stripped = single.replace(/^[\s"'`“”‘’【】[\]()（）!！。.,，~～]+|[\s"'`“”‘’【】[\]()（）!！。.,，~～]+$/gu, '')
  if (stripped === '') return 'unrelated'
  if (REPLY_CONFIRM_ACTION_ZH.test(stripped) || REPLY_CONFIRM_ACTION_EN.test(stripped)) return 'approved'
  return 'unrelated'
}

export function formatDshFileStageConfirmationQuestion(batch: ArkmeToolStagePreparedBatch): string {
  const lines = batch.items.map((item, index) => {
    const origin = item.sourceKind === 'dsh_attachment'
      ? (item.displayLabel.startsWith('消息文件') ? '对话文件附件' : '对话图片附件')
      : `工作区：${item.displayLabel}`
    return `${String(index + 1)}. ${item.fileName}（${origin}，${formatByteSize(item.size)}）`
  })
  return `是否确认将以下 ${String(batch.items.length)} 个文件（共 ${formatByteSize(batch.totalBytes)}）暂存到当前即我账号本地？\n${lines.join('\n')}\n这一步只暂存到本地，不会上传或发送。请回复「确认暂存」或「同意导入」以继续，或回复「取消」放弃。`
}

export async function prepareDshFileStaging(input: {
  agent: Agent
  ports: DshFileStageSnapshotPort
  attachments?: AttachmentStore
  dshAttachments?: readonly DshAttachmentStageSelection[]
  workspacePaths?: readonly string[]
  now?: () => number
  signal?: AbortSignal
  workspaceOpenHooks?: WorkspaceOpenTestHooks
}): Promise<ArkmeToolStagePreparedBatch> {
  const now = input.now ?? Date.now
  const hasDsh = input.dshAttachments !== undefined
  const hasWorkspace = input.workspacePaths !== undefined
  if (hasDsh === hasWorkspace) {
    throw stagingError('file-stage-source-invalid', '必须且只能指定一种暂存来源：dsh_attachments 或 workspace_paths')
  }
  const policy = input.ports.fileCapabilities()
  const maxBatchCount = Math.max(1, policy.maxAttachments)
  const maxBatchBytes = Math.min(policy.maxFileBytes * maxBatchCount, DSH_FILE_STAGE_MAX_BATCH_BYTES)
  const expectedUserId = await input.ports.fileSessionUser()
  const batchId = randomUUID()
  const items: ArkmeToolStagePreparedItem[] = []
  let totalBytes = 0

  try {
    if (input.dshAttachments !== undefined) {
      if (input.dshAttachments.length === 0 || input.dshAttachments.length > maxBatchCount) {
        throw stagingError('file-stage-batch-invalid', `单次最多暂存 1 至 ${String(maxBatchCount)} 个文件`)
      }
      if (input.attachments === undefined) {
        throw stagingError('file-stage-attachments-unavailable', '当前 DSH 运行环境未挂载附件服务，无法读取对话附件', 503)
      }
      const seenKeys = new Set<string>()
      for (const selection of input.dshAttachments) {
        input.signal?.throwIfAborted()
        const resolved = findSessionDirectUserAttachment(input.agent, selection.messageId, selection.attachmentId)
        const dedupeKey = `${resolved.messageId}:${String(resolved.ref.attachmentId)}`
        if (seenKeys.has(dedupeKey)) {
          throw stagingError('file-stage-duplicate', '同一对话附件不能在单次暂存中重复指定')
        }
        seenKeys.add(dedupeKey)

        if (resolved.kind === 'image') {
          if (resolved.ref.bytes > policy.maxImageBytes) {
            throw stagingError('file-input-invalid', `图片超出单图上限（${Math.floor(policy.maxImageBytes / 1024 / 1024)} MiB）`)
          }
          let stored: Awaited<ReturnType<AttachmentStore['readImage']>>
          try {
            stored = await input.attachments.readImage(resolved.ref, input.signal)
          } catch (error) {
            if (error instanceof ArkmePluginError || isAbortError(error)) throw error
            const code = (error as { code?: unknown } | undefined)?.code
            if (code === 'ATTACHMENT_NOT_FOUND') {
              throw stagingError('file-stage-attachment-not-found', '对话图片附件已不存在，请重新发送图片', 404)
            }
            throw stagingError('file-stage-attachment-corrupt', '对话图片附件读取或完整性校验失败，请重新发送图片')
          }
          if (String(stored.ref.attachmentId) !== String(resolved.ref.attachmentId)
            || stored.data.byteLength !== stored.ref.bytes
            || stored.data.byteLength <= 0
            || stored.data.byteLength > policy.maxImageBytes) {
            throw stagingError('file-stage-attachment-corrupt', '对话图片附件完整性校验失败，请重新发送图片')
          }
          const sniffed = sniffMagicMimeType(stored.data, stored.ref.name ?? '')
          if (sniffed !== stored.ref.mediaType) {
            throw stagingError('file-stage-mime-mismatch', '对话图片附件格式校验失败')
          }
          if (totalBytes + stored.data.byteLength > maxBatchBytes) {
            throw stagingError('file-stage-batch-too-large', `单批暂存总大小不能超过 ${Math.floor(maxBatchBytes / 1024 / 1024)} MiB`)
          }
          const fallbackName = `dsh-image-${String(resolved.position)}.${extensionForImageMime(stored.ref.mediaType)}`
          const preferredName = selection.fileName ?? stored.ref.name
          const fileName = sanitizeStageDisplayFileName(preferredName, fallbackName)
          const snapshot = await input.ports.fileStageSnapshotCreate(expectedUserId, batchId, stored.data, {
            maxBytes: policy.maxImageBytes,
            expectedBytes: stored.data.byteLength,
            ...(input.signal === undefined ? {} : { signal: input.signal }),
          })
          totalBytes += snapshot.size
          items.push({
            snapshotId: snapshot.snapshotId,
            sourceKind: 'dsh_attachment',
            displayLabel: `消息图片 #${String(resolved.position)}`,
            fileName,
            mimeType: stored.ref.mediaType,
            size: snapshot.size,
            sha256: snapshot.sha256,
            messageId: resolved.messageId,
            attachmentId: String(stored.ref.attachmentId),
          })
        } else {
          const fallbackName = `dsh-file-${String(resolved.position)}`
          const preferredName = selection.fileName ?? resolved.ref.name
          const fileName = sanitizeStageDisplayFileName(preferredName, fallbackName)
          const ext = extensionOf(fileName)
          const preliminaryIsImage = ext !== undefined && (RASTER_IMAGE_EXTENSIONS.has(ext) || ext === 'svg')
          const initialCap = ext === 'svg'
            ? Math.min(policy.maxImageBytes, MAX_SAFE_SVG_BYTES)
            : preliminaryIsImage ? policy.maxImageBytes : policy.maxFileBytes
          if (resolved.ref.bytes > initialCap) {
            throw stagingError('file-input-invalid', `文件 ${fileName} 超出大小上限（${Math.floor(initialCap / 1024 / 1024)} MiB）`)
          }
          const remainingBatchBudget = maxBatchBytes - totalBytes
          const streamMaxBytes = Math.min(initialCap, remainingBatchBudget)
          if (streamMaxBytes <= 0 || resolved.ref.bytes > streamMaxBytes) {
            throw stagingError('file-stage-batch-too-large', `单批暂存总大小不能超过 ${Math.floor(maxBatchBytes / 1024 / 1024)} MiB`)
          }
          if (typeof input.attachments.readFileStream !== 'function') {
            throw stagingError('file-stage-attachments-unavailable', '当前 DSH 运行环境不支持读取普通对话文件附件', 503)
          }
          let fileStream: AsyncIterable<Uint8Array>
          try {
            fileStream = input.attachments.readFileStream(resolved.ref, input.signal)
          } catch (error) {
            if (error instanceof ArkmePluginError || isAbortError(error)) throw error
            throw stagingError('file-stage-attachments-unavailable', '当前 DSH 运行环境不支持读取普通对话文件附件', 503)
          }
          const safeStream = sanitizeAttachmentFileStream(fileStream, fileName, input.signal)
          let fullSvgBytes: Uint8Array | undefined
          let snapshot: ArkmeToolStageSnapshotCreated
          if (ext === 'svg') {
            fullSvgBytes = await collectBoundedBytes(safeStream, streamMaxBytes, fileName, input.signal)
            if (fullSvgBytes.byteLength !== resolved.ref.bytes) {
              throw stagingError('file-stage-attachment-corrupt', `对话文件附件完整性校验失败，请重新发送文件：${fileName}`)
            }
            snapshot = await input.ports.fileStageSnapshotCreate(expectedUserId, batchId, fullSvgBytes, {
              maxBytes: streamMaxBytes,
              expectedBytes: fullSvgBytes.byteLength,
              ...(input.signal === undefined ? {} : { signal: input.signal }),
            })
          } else {
            snapshot = await input.ports.fileStageSnapshotCreate(expectedUserId, batchId, safeStream, {
              maxBytes: streamMaxBytes,
              expectedBytes: resolved.ref.bytes,
              ...(input.signal === undefined ? {} : { signal: input.signal }),
            })
          }
          if (snapshot.size !== resolved.ref.bytes) {
            throw stagingError('file-stage-attachment-corrupt', `对话文件附件完整性校验失败，请重新发送文件：${fileName}`)
          }
          const verified = resolveVerifiedWorkspaceMimeType(snapshot.head, fileName, fullSvgBytes)
          const effectiveLimit = verified.isImage ? policy.maxImageBytes : policy.maxFileBytes
          if (snapshot.size > effectiveLimit) {
            throw stagingError('file-input-invalid', `文件 ${fileName} 超出大小上限（${Math.floor(effectiveLimit / 1024 / 1024)} MiB）`)
          }
          totalBytes += snapshot.size
          if (totalBytes > maxBatchBytes) {
            throw stagingError('file-stage-batch-too-large', `单批暂存总大小不能超过 ${Math.floor(maxBatchBytes / 1024 / 1024)} MiB`)
          }
          items.push({
            snapshotId: snapshot.snapshotId,
            sourceKind: 'dsh_attachment',
            displayLabel: `消息文件 #${String(resolved.position)}`,
            fileName,
            mimeType: verified.mimeType,
            size: snapshot.size,
            sha256: snapshot.sha256,
            messageId: resolved.messageId,
            attachmentId: String(resolved.ref.attachmentId),
          })
        }
      }
    } else if (input.workspacePaths !== undefined) {
      if (input.workspacePaths.length === 0 || input.workspacePaths.length > maxBatchCount) {
        throw stagingError('file-stage-batch-invalid', `单次最多暂存 1 至 ${String(maxBatchCount)} 个文件`)
      }
      const seenNormalized = new Set<string>()
      for (const rawPath of input.workspacePaths) {
        input.signal?.throwIfAborted()
        const opened = await openSafeWorkspaceFile(input.agent, rawPath, input.signal, input.workspaceOpenHooks)
        try {
          if (seenNormalized.has(opened.normalizedPath)) {
            throw stagingError('file-stage-duplicate', `工作区文件重复：${opened.normalizedPath}`)
          }
          seenNormalized.add(opened.normalizedPath)
          const ext = extensionOf(opened.fileName)
          const preliminaryIsImage = ext !== undefined && (RASTER_IMAGE_EXTENSIONS.has(ext) || ext === 'svg')
          const initialCap = ext === 'svg'
            ? Math.min(policy.maxImageBytes, MAX_SAFE_SVG_BYTES)
            : preliminaryIsImage ? policy.maxImageBytes : policy.maxFileBytes
          if (opened.size > initialCap) {
            throw stagingError('file-input-invalid', `文件 ${opened.fileName} 超出大小上限（${Math.floor(initialCap / 1024 / 1024)} MiB）`)
          }
          const remainingBatchBudget = maxBatchBytes - totalBytes
          const streamMaxBytes = Math.min(initialCap, remainingBatchBudget)
          if (streamMaxBytes <= 0 || opened.size > streamMaxBytes) {
            throw stagingError('file-stage-batch-too-large', `单批暂存总大小不能超过 ${Math.floor(maxBatchBytes / 1024 / 1024)} MiB`)
          }
          let fullSvgBytes: Uint8Array | undefined
          let snapshot: ArkmeToolStageSnapshotCreated
          if (ext === 'svg') {
            const svgBuffer = Buffer.allocUnsafe(opened.size)
            let offset = 0
            while (offset < opened.size) {
              input.signal?.throwIfAborted()
              let bytesRead: number
              try {
                ;({ bytesRead } = await opened.handle.read(svgBuffer, offset, opened.size - offset, offset))
              } catch (error) {
                if (isAbortError(error)) throw error
                throw stagingError('file-stage-file-unreadable', `读取工作区文件失败：${opened.normalizedPath}`, 500)
              }
              if (bytesRead <= 0) break
              offset += bytesRead
            }
            if (offset !== opened.size) {
              throw stagingError('file-stage-file-changed', `文件在读取期间发生变化，请重试：${opened.normalizedPath}`, 409)
            }
            fullSvgBytes = new Uint8Array(svgBuffer)
            snapshot = await input.ports.fileStageSnapshotCreate(expectedUserId, batchId, fullSvgBytes, {
              maxBytes: streamMaxBytes,
              expectedBytes: fullSvgBytes.byteLength,
              ...(input.signal === undefined ? {} : { signal: input.signal }),
            })
          } else {
            snapshot = await input.ports.fileStageSnapshotCreate(
              expectedUserId,
              batchId,
              readFileHandleChunks(opened.handle, opened.normalizedPath, input.signal),
              {
                maxBytes: streamMaxBytes,
                expectedBytes: opened.size,
                ...(input.signal === undefined ? {} : { signal: input.signal }),
              },
            )
          }
          if (snapshot.size !== opened.size) {
            throw stagingError('file-stage-file-changed', `文件在读取期间发生变化，请重试：${opened.normalizedPath}`, 409)
          }
          // Re-verify the open handle's kernel containment and identity after reading all bytes.
          await opened.verifyStillContained(input.signal)
          const verified = resolveVerifiedWorkspaceMimeType(snapshot.head, opened.fileName, fullSvgBytes)
          const effectiveLimit = verified.isImage ? policy.maxImageBytes : policy.maxFileBytes
          if (snapshot.size > effectiveLimit) {
            throw stagingError('file-input-invalid', `文件 ${opened.fileName} 超出大小上限（${Math.floor(effectiveLimit / 1024 / 1024)} MiB）`)
          }
          totalBytes += snapshot.size
          if (totalBytes > maxBatchBytes) {
            throw stagingError('file-stage-batch-too-large', `单批暂存总大小不能超过 ${Math.floor(maxBatchBytes / 1024 / 1024)} MiB`)
          }
          items.push({
            snapshotId: snapshot.snapshotId,
            sourceKind: 'workspace_path',
            displayLabel: opened.normalizedPath,
            fileName: opened.fileName,
            mimeType: verified.mimeType,
            size: snapshot.size,
            sha256: snapshot.sha256,
            workspaceRelativePath: opened.normalizedPath,
          })
        } finally {
          await opened.close().catch(() => {})
        }
      }
    }

    return {
      version: 1,
      expectedUserId,
      batchId,
      expiresAtMillis: now() + DSH_FILE_STAGE_CONFIRMATION_TTL_MS,
      totalBytes,
      items,
    }
  } catch (error) {
    await input.ports.fileStageSnapshotDiscard(expectedUserId, batchId).catch(() => {})
    if (error instanceof ArkmePluginError || isAbortError(error)) throw error
    throw stagingError('file-stage-failed', '暂存文件失败，请重试', 500)
  }
}
