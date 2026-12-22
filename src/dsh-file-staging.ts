// PARITY_SPEC: docs/feature-parity/dsh-file-staging-and-markdown-write.md (跨端对齐必读：产品红线、已下线项与实测避坑清单)
import { randomUUID } from 'node:crypto'
import { constants as fsConstants } from 'node:fs'
import { lstat, open, realpath, stat, type FileHandle } from 'node:fs/promises'
import { isAbsolute, join, relative, sep, win32 } from 'node:path'
import type { Agent } from '@deepseek-ai/dsh-agent'
import type { AttachmentStore, ImageAttachmentRef, ImageMediaType } from '@deepseek-ai/dsh-attachment'
import { readSessionEvents } from './dsh-session-events.js'
import {
  arkmeNormalizedFileMimeType,
  type ArkmeFilePolicy,
  type ArkmeToolStagePreparedBatch,
  type ArkmeToolStagePreparedItem,
  type ArkmeToolStageSnapshotCreated,
} from './file-transfer-contract.js'
import { ArkmePluginError } from './services/service.js'

export const DSH_FILE_STAGE_CONFIRMATION_TTL_MS = 10 * 60_000
export const DSH_FILE_STAGE_MAX_BATCH_BYTES = 500 * 1024 * 1024
const MAX_SESSION_ATTACHMENT_LIST = 50
const MAX_WORKSPACE_PATH_LENGTH = 1024
const READ_CHUNK_BYTES = 64 * 1024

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
  messageId: string
  attachmentId: string
  position: number
  mediaType: ImageMediaType
  bytes: number
  width: number
  height: number
  name?: string
}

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
    options: { maxBytes: number; signal?: AbortSignal },
  ): Promise<ArkmeToolStageSnapshotCreated>
  fileStageSnapshotDiscard(expectedUserId: number, batchId: string): Promise<void>
}

function stagingError(code: string, message: string, httpStatus = 400): ArkmePluginError {
  return new ArkmePluginError(code, message, false, httpStatus)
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

/** List direct-user image attachments from the current DSH session without exposing host paths. */
export function listSessionDirectUserImageAttachments(
  agent: Agent,
  maxItems = MAX_SESSION_ATTACHMENT_LIST,
): DshSessionImageAttachmentSummary[] {
  const limit = Math.max(1, Math.min(MAX_SESSION_ATTACHMENT_LIST, Math.trunc(maxItems)))
  const collected: DshSessionImageAttachmentSummary[] = []
  const events = readSessionEvents(agent.session)
  for (let eventIndex = events.length - 1; eventIndex >= 0 && collected.length < limit; eventIndex -= 1) {
    const event = events[eventIndex]!
    if (event.type !== 'user/message' || event.data.source.kind !== 'user') continue
    const messageId = typeof event.data.id === 'string' ? event.data.id.trim() : ''
    if (messageId === '') continue
    const refs = event.data.content
      .map(parseImageAttachmentRef)
      .filter((ref): ref is ImageAttachmentRef => ref !== undefined)
    for (let position = refs.length; position >= 1 && collected.length < limit; position -= 1) {
      const ref = refs[position - 1]!
      const cleanName = typeof ref.name === 'string'
        ? ref.name.trim().replace(/[\u0000-\u001F\u007F/\\]/gu, '_')
        : ''
      collected.push({
        messageId,
        attachmentId: String(ref.attachmentId),
        position,
        mediaType: ref.mediaType,
        bytes: ref.bytes,
        width: ref.width,
        height: ref.height,
        ...(cleanName === '' ? {} : { name: cleanName.slice(0, 200) }),
      })
    }
  }
  return collected
}

/** Resolve one exact direct-user image attachment by (messageId, attachmentId); never fall back to latest message. */
export function findSessionDirectUserImageAttachment(
  agent: Agent,
  messageId: string,
  attachmentId: string,
): { messageId: string; ref: ImageAttachmentRef; position: number } {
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
      const ref = parseImageAttachmentRef(block)
      if (ref === undefined) continue
      position += 1
      if (String(ref.attachmentId) === normalizedAttachmentId) {
        return { messageId: normalizedMessageId, ref, position }
      }
    }
  }
  throw stagingError(
    'file-stage-attachment-not-found',
    '未在当前会话的直接用户消息中找到指定图片附件，请先调用 arkme_files_list(include_session_attachments=true) 获取准确引用',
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

/** Open a workspace regular file while rejecting symlinks at every path segment and guarding against path escapes. */
export async function openSafeWorkspaceFile(
  agent: Agent,
  rawPath: string,
  signal?: AbortSignal,
): Promise<{ handle: FileHandle; size: number; fileName: string; normalizedPath: string }> {
  const validated = validateRelativeWorkspaceFilePath(rawPath)
  const rootRealPath = await resolveWorkspaceRoot(agent, signal)
  let current = rootRealPath
  let finalLstat: Awaited<ReturnType<typeof lstat>> | undefined
  for (let index = 0; index < validated.segments.length; index += 1) {
    signal?.throwIfAborted()
    const segment = validated.segments[index]!
    const isLast = index === validated.segments.length - 1
    current = join(current, segment)
    const info = await lstat(current).catch(() => {
      throw stagingError('file-stage-file-missing', `工作区文件不存在：${validated.normalizedPath}`, 404)
    })
    if (info.isSymbolicLink()) {
      throw stagingError('file-stage-symlink-forbidden', `安全策略禁止通过符号链接读取文件：${validated.normalizedPath}`, 403)
    }
    if (!isLast && !info.isDirectory()) {
      throw stagingError('file-stage-path-invalid', `路径中间段不是目录：${validated.normalizedPath}`)
    }
    if (isLast) {
      if (!info.isFile()) {
        throw stagingError('file-stage-path-invalid', `只能暂存普通文件：${validated.normalizedPath}`)
      }
      finalLstat = info
    }
  }
  const openFlags = fsConstants.O_RDONLY | (typeof fsConstants.O_NOFOLLOW === 'number' ? fsConstants.O_NOFOLLOW : 0)
  let handle: FileHandle
  try {
    handle = await open(current, openFlags)
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code
    if (code === 'ELOOP') {
      throw stagingError('file-stage-symlink-forbidden', `安全策略禁止通过符号链接读取文件：${validated.normalizedPath}`, 403)
    }
    throw stagingError('file-stage-file-missing', `无法读取工作区文件：${validated.normalizedPath}`, 404)
  }
  try {
    signal?.throwIfAborted()
    const handleStat = await handle.stat()
    if (!handleStat.isFile()) {
      throw stagingError('file-stage-path-invalid', `只能暂存普通文件：${validated.normalizedPath}`)
    }
    if (finalLstat !== undefined && finalLstat.ino !== 0 && handleStat.ino !== 0
      && (handleStat.dev !== finalLstat.dev || handleStat.ino !== finalLstat.ino)) {
      throw stagingError('file-stage-file-changed', `文件在读取期间发生变化，请重试：${validated.normalizedPath}`, 409)
    }
    const resolvedFinal = await realpath(current)
    if (!pathIsStrictlyInside(rootRealPath, resolvedFinal)) {
      throw stagingError('file-stage-path-forbidden', `文件路径超出当前工作区范围：${validated.normalizedPath}`, 403)
    }
    if (handleStat.size <= 0) {
      throw stagingError('file-stage-file-empty', `不能暂存空文件：${validated.normalizedPath}`)
    }
    return {
      handle,
      size: handleStat.size,
      fileName: validated.fileName,
      normalizedPath: validated.normalizedPath,
    }
  } catch (error) {
    await handle.close().catch(() => {})
    throw error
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

async function* readFileHandleChunks(handle: FileHandle, signal?: AbortSignal): AsyncGenerator<Uint8Array> {
  const buffer = Buffer.allocUnsafe(READ_CHUNK_BYTES)
  let position = 0
  for (;;) {
    signal?.throwIfAborted()
    const { bytesRead } = await handle.read(buffer, 0, buffer.length, position)
    if (bytesRead <= 0) break
    position += bytesRead
    yield new Uint8Array(buffer.subarray(0, bytesRead))
  }
}

function formatByteSize(bytes: number): string {
  if (bytes >= 1024 * 1024) return `${(bytes / (1024 * 1024)).toFixed(2)} MiB`
  if (bytes >= 1024) return `${(bytes / 1024).toFixed(1)} KiB`
  return `${String(bytes)} B`
}

export function formatDshFileStageConfirmationQuestion(batch: ArkmeToolStagePreparedBatch): string {
  const lines = batch.items.map((item, index) => {
    const origin = item.sourceKind === 'dsh_attachment'
      ? '对话图片附件'
      : `工作区：${item.displayLabel}`
    return `${String(index + 1)}. ${item.fileName}（${origin}，${formatByteSize(item.size)}）`
  })
  return `是否确认将以下 ${String(batch.items.length)} 个文件（共 ${formatByteSize(batch.totalBytes)}）暂存到当前即我账号本地？\n${lines.join('\n')}\n这一步只暂存到本地，不会上传或发送。`
}

const MAX_SAFE_SVG_BYTES = 2 * 1024 * 1024

export async function prepareDshFileStaging(input: {
  agent: Agent
  ports: DshFileStageSnapshotPort
  attachments?: AttachmentStore
  dshAttachments?: readonly DshAttachmentStageSelection[]
  workspacePaths?: readonly string[]
  now?: () => number
  signal?: AbortSignal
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
        throw stagingError('file-stage-attachments-unavailable', '当前 DSH 运行环境未挂载图片附件服务，无法读取对话图片附件', 503)
      }
      const seenKeys = new Set<string>()
      for (const selection of input.dshAttachments) {
        input.signal?.throwIfAborted()
        const resolved = findSessionDirectUserImageAttachment(input.agent, selection.messageId, selection.attachmentId)
        const dedupeKey = `${resolved.messageId}:${String(resolved.ref.attachmentId)}`
        if (seenKeys.has(dedupeKey)) {
          throw stagingError('file-stage-duplicate', '同一图片附件不能在单次暂存中重复指定')
        }
        seenKeys.add(dedupeKey)
        if (resolved.ref.bytes > policy.maxImageBytes) {
          throw stagingError('file-input-invalid', `图片超出单图上限（${Math.floor(policy.maxImageBytes / 1024 / 1024)} MiB）`)
        }
        const stored = await input.attachments.readImage(resolved.ref, input.signal)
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
        totalBytes += stored.data.byteLength
        if (totalBytes > maxBatchBytes) {
          throw stagingError('file-stage-batch-too-large', `单批暂存总大小不能超过 ${Math.floor(maxBatchBytes / 1024 / 1024)} MiB`)
        }
        const fallbackName = `dsh-image-${String(resolved.position)}.${extensionForImageMime(stored.ref.mediaType)}`
        const preferredName = selection.fileName ?? stored.ref.name
        const fileName = sanitizeStageDisplayFileName(preferredName, fallbackName)
        const snapshot = await input.ports.fileStageSnapshotCreate(expectedUserId, batchId, stored.data, {
          maxBytes: policy.maxImageBytes,
          ...(input.signal === undefined ? {} : { signal: input.signal }),
        })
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
      }
    } else if (input.workspacePaths !== undefined) {
      if (input.workspacePaths.length === 0 || input.workspacePaths.length > maxBatchCount) {
        throw stagingError('file-stage-batch-invalid', `单次最多暂存 1 至 ${String(maxBatchCount)} 个文件`)
      }
      const seenNormalized = new Set<string>()
      for (const rawPath of input.workspacePaths) {
        input.signal?.throwIfAborted()
        const opened = await openSafeWorkspaceFile(input.agent, rawPath, input.signal)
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
              const { bytesRead } = await opened.handle.read(svgBuffer, offset, opened.size - offset, offset)
              if (bytesRead <= 0) break
              offset += bytesRead
            }
            if (offset !== opened.size) {
              throw stagingError('file-stage-file-changed', `文件在读取期间发生变化，请重试：${opened.normalizedPath}`, 409)
            }
            fullSvgBytes = new Uint8Array(svgBuffer)
            snapshot = await input.ports.fileStageSnapshotCreate(expectedUserId, batchId, fullSvgBytes, {
              maxBytes: streamMaxBytes,
              ...(input.signal === undefined ? {} : { signal: input.signal }),
            })
          } else {
            snapshot = await input.ports.fileStageSnapshotCreate(
              expectedUserId,
              batchId,
              readFileHandleChunks(opened.handle, input.signal),
              {
                maxBytes: streamMaxBytes,
                ...(input.signal === undefined ? {} : { signal: input.signal }),
              },
            )
          }
          if (snapshot.size !== opened.size) {
            throw stagingError('file-stage-file-changed', `文件在读取期间发生变化，请重试：${opened.normalizedPath}`, 409)
          }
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
          await opened.handle.close().catch(() => {})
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
    throw error
  }
}
