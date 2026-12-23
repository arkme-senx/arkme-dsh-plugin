// PARITY_SPEC: docs/feature-parity/miniapp-chat-import-privacy.md
// Desktop Phase 2 Local Import Job Engine for 钉钉聊天记录导入 & 微信聊天记录导入 MiniApps.
// Owns native OS file/directory selection, manifest preflight, SHA-256 verification, background chunk upload
// surviving MiniApp window close, server-authoritative resume, and instant abort/wipe on account switch.

import { createHash, randomUUID } from 'node:crypto'
import { execFile } from 'node:child_process'
import { open, readFile, realpath, stat } from 'node:fs/promises'
import path from 'node:path'
import { promisify } from 'node:util'
import type { DesktopMiniAppImportJobProgress } from './chat-import-host-bridge.js'

const execFileAsync = promisify(execFile)
const HEX_SHA256 = /^[0-9a-f]{64}$/
const CHUNK_SIZE = 512 * 1024
const MAX_PART_BYTES = 1024 * 1024
const MAX_MANIFEST_BYTES = 32 * 1024 * 1024
const MAX_WECHAT_JSON_BYTES = 64 * 1024 * 1024
const MAX_WECHAT_JSON_RECORDS = 200_000
const WECHAT_BATCH_SIZE = 200

export interface DesktopImportPreflightChat {
  id: string
  name: string
  kind?: 'direct' | 'group' | 'unknown'
  messages: number
  /** Latest message timestamp normalized to Unix milliseconds. */
  latest?: number
  gaps?: number
}

export interface DesktopImportPreflightResult {
  jobId: string
  source: 'dingtalk' | 'wechat'
  directoryLabel: string
  scope?: string
  cutoff?: string
  gaps?: number
  chats: DesktopImportPreflightChat[]
  totalMessages: number
  totalFiles: number
  missingFiles?: number
  totalBytes: number
}

interface DingTalkManifestPartDesc {
  path: string
  sha256: string
  count: number
  cid: string
  chat: string
  kind: 'direct' | 'group' | 'unknown'
}

interface DingTalkManifestFile {
  version: 1
  source: 'dingtalk'
  scope: string
  cutoff: string
  gaps: number
  parts: DingTalkManifestPartDesc[]
}

interface DingTalkLocalPartInfo {
  desc: DingTalkManifestPartDesc
  absPath: string
  assetHashes: string[]
  placeholders: number
}

interface WechatPreparedRecord {
  content_hash: string
  text_content: string
  send_at_utc: number
  ext_source: number
  ext_id: string
  ext_sender_id?: string
  ext_sender_name?: string
  ext_is_group: boolean
  ext_chat_name: string
  import_session_key: string
  msg_type: number
}

interface InternalJobState {
  ownerUserId: number
  progress: DesktopMiniAppImportJobProgress
  abortController?: AbortController | undefined
  runGeneration: number
  selectedChatIds: string[]
  includeFiles: boolean
  appliedSelectionKey?: string | undefined
  // DingTalk staging
  dingtalkDir?: string | undefined
  dingtalkManifest?: DingTalkManifestFile | undefined
  dingtalkParts?: DingTalkLocalPartInfo[] | undefined
  dingtalkAssets?: Map<string, { absPath: string; size: number }> | undefined
  // WeChat staging
  wechatFileName?: string | undefined
  wechatRecordsByChat?: Map<string, WechatPreparedRecord[]> | undefined
  wechatUploadedBatchIndices?: Set<number> | undefined
}

export interface DesktopImportJobHostPorts {
  currentUserId(): number | undefined
  authenticatedDataPost<T>(pathName: string, body: Record<string, unknown>, signal?: AbortSignal): Promise<T>
  pickDirectoryPath?: (prompt: string) => Promise<string | null>
  pickPackagePath?: (prompt: string) => Promise<string | null>
  onProgress?: (progress: DesktopMiniAppImportJobProgress) => void
}

async function defaultPickDirectoryMacOS(prompt: string): Promise<string | null> {
  if (process.platform !== 'darwin') {
    throw new Error('当前操作系统暂未配置原生目录选择器')
  }
  const safePrompt = prompt.replace(/["\\]/g, '')
  try {
    const { stdout } = await execFileAsync('/usr/bin/osascript', [
      '-e',
      `POSIX path of (choose folder with prompt "${safePrompt}")`,
    ])
    const selected = stdout.trim()
    return selected === '' ? null : selected
  } catch (error) {
    const msg = error instanceof Error ? error.message : String(error)
    if (msg.includes('-128') || msg.toLowerCase().includes('canceled') || msg.toLowerCase().includes('cancelled')) {
      return null
    }
    throw new Error('打开目录选择器失败，请重试')
  }
}

async function defaultPickFileMacOS(prompt: string): Promise<string | null> {
  if (process.platform !== 'darwin') {
    throw new Error('当前操作系统暂未配置原生文件选择器')
  }
  const safePrompt = prompt.replace(/["\\]/g, '')
  try {
    const { stdout } = await execFileAsync('/usr/bin/osascript', [
      '-e',
      `POSIX path of (choose file of type {"public.json", "com.pkware.zip-archive"} with prompt "${safePrompt}")`,
    ])
    const selected = stdout.trim()
    return selected === '' ? null : selected
  } catch (error) {
    const msg = error instanceof Error ? error.message : String(error)
    if (msg.includes('-128') || msg.toLowerCase().includes('canceled') || msg.toLowerCase().includes('cancelled')) {
      return null
    }
    throw new Error('打开文件选择器失败，请重试')
  }
}

function sha256Hex(buf: Buffer | Uint8Array): string {
  return createHash('sha256').update(buf).digest('hex')
}

async function ensureInsideRoot(rootRealDir: string, relPath: string): Promise<string> {
  const normalizedRoot = path.resolve(rootRealDir)
  const resolved = path.resolve(normalizedRoot, relPath)
  const prefix = normalizedRoot.endsWith(path.sep) ? normalizedRoot : `${normalizedRoot}${path.sep}`
  if (!resolved.startsWith(prefix)) {
    throw new Error('目录包含越界相对路径，已拒绝读取')
  }
  const realTarget = await realpath(resolved)
  if (!realTarget.startsWith(prefix)) {
    throw new Error('目录包含指向外部路径的符号链接，已拒绝读取')
  }
  return realTarget
}

async function computeFileSha256(filePath: string, expectedSize: number, signal?: AbortSignal): Promise<string> {
  const fh = await open(filePath, 'r')
  const hash = createHash('sha256')
  let totalRead = 0
  try {
    const buf = Buffer.allocUnsafe(CHUNK_SIZE)
    while (totalRead < expectedSize) {
      signal?.throwIfAborted()
      const len = Math.min(CHUNK_SIZE, expectedSize - totalRead)
      const { bytesRead } = await fh.read(buf, 0, len, totalRead)
      if (bytesRead <= 0) {
        throw new Error('本地附件读取提前结束，文件可能已变更')
      }
      hash.update(bytesRead === len ? buf.subarray(0, len) : buf.subarray(0, bytesRead))
      totalRead += bytesRead
    }
  } finally {
    await fh.close()
  }
  return hash.digest('hex')
}

async function sleepAbortable(ms: number, signal: AbortSignal): Promise<void> {
  if (ms <= 0) return
  signal.throwIfAborted()
  await new Promise<void>((resolve, reject) => {
    const onAbort = () => {
      clearTimeout(timer)
      const err = new Error('The operation was aborted')
      err.name = 'AbortError'
      reject(err)
    }
    const timer = setTimeout(() => {
      signal.removeEventListener('abort', onAbort)
      resolve()
    }, ms)
    timer.unref?.()
    signal.addEventListener('abort', onAbort, { once: true })
  })
}

function selectionSignature(selectedChatIds: string[], includeFiles: boolean): string {
  return JSON.stringify({ chats: [...selectedChatIds].sort(), includeFiles })
}

function normalizeUnixMillis(raw: unknown): number {
  if (typeof raw === 'number' && Number.isFinite(raw) && raw > 0) {
    return raw < 1e12 ? Math.floor(raw * 1000) : Math.floor(raw)
  }
  if (typeof raw === 'string') {
    const trimmed = raw.trim()
    if (!trimmed) return 0
    const asNum = Number(trimmed)
    if (Number.isFinite(asNum) && asNum > 0) {
      return asNum < 1e12 ? Math.floor(asNum * 1000) : Math.floor(asNum)
    }
    const parsedMs = Date.parse(trimmed)
    if (Number.isFinite(parsedMs) && parsedMs > 0) {
      return Math.floor(parsedMs)
    }
  }
  return 0
}

function releaseHeavyStaging(state: InternalJobState): void {
  state.dingtalkParts = undefined
  state.dingtalkAssets = undefined
  state.dingtalkManifest = undefined
  state.wechatRecordsByChat = undefined
  state.wechatUploadedBatchIndices = undefined
}

export class DesktopImportJobManager {
  private readonly jobs = new Map<string, InternalJobState>()

  constructor(private readonly ports: DesktopImportJobHostPorts) {}

  private requireUserId(): number {
    const uid = this.ports.currentUserId()
    if (typeof uid !== 'number' || !Number.isSafeInteger(uid) || uid <= 0) {
      throw new Error('请先登录即我账号后再执行导入')
    }
    return uid
  }

  private isRunActive(state: InternalJobState, signal: AbortSignal, runGeneration: number): boolean {
    return (
      this.jobs.get(state.progress.jobId) === state &&
      state.runGeneration === runGeneration &&
      state.abortController?.signal === signal &&
      this.ports.currentUserId() === state.ownerUserId
    )
  }

  private pruneJobsForOwner(uid: number, source: 'dingtalk' | 'wechat'): void {
    const matching = Array.from(this.jobs.values())
      .filter((j) => j.ownerUserId === uid && j.progress.source === source)
      .sort((a, b) => b.progress.updatedAt - a.progress.updatedAt)
    if (matching.length <= 10) return
    for (const old of matching.slice(10)) {
      if (old.progress.state === 'uploading' || old.progress.state === 'verifying') continue
      releaseHeavyStaging(old)
      this.jobs.delete(old.progress.jobId)
    }
  }

  private emitProgress(state: InternalJobState, expectedSignal?: AbortSignal, runGeneration?: number): void {
    if (expectedSignal && runGeneration !== undefined && !this.isRunActive(state, expectedSignal, runGeneration)) return
    state.progress.updatedAt = Date.now()
    this.ports.onProgress?.({ ...state.progress })
  }

  list(source: 'dingtalk' | 'wechat'): DesktopMiniAppImportJobProgress[] {
    const uid = this.ports.currentUserId()
    if (typeof uid !== 'number' || uid <= 0) return []
    const out: DesktopMiniAppImportJobProgress[] = []
    for (const job of this.jobs.values()) {
      if (job.ownerUserId === uid && job.progress.source === source) {
        out.push({ ...job.progress })
      }
    }
    return out.sort((a, b) => b.updatedAt - a.updatedAt)
  }

  abortAllForAccountSwitch(): void {
    const snapshot = Array.from(this.jobs.values())
    this.jobs.clear()
    for (const job of snapshot) {
      job.progress.state = 'canceled'
      const ctrl = job.abortController
      job.abortController = undefined
      job.dingtalkParts = undefined
      job.dingtalkAssets = undefined
      job.dingtalkManifest = undefined
      job.wechatRecordsByChat = undefined
      job.wechatUploadedBatchIndices = undefined
      try {
        ctrl?.abort()
      } catch {
        // ignore abort error
      }
    }
  }

  async pickDirectory(source: 'dingtalk', explicitDirPath?: string): Promise<DesktopImportPreflightResult | null> {
    if (source !== 'dingtalk') throw new Error('仅钉钉聊天记录导入支持目录选择')
    const uid = this.requireUserId()
    const rawDirPath = explicitDirPath
      ? path.resolve(explicitDirPath)
      : await (this.ports.pickDirectoryPath ?? defaultPickDirectoryMacOS)('选择钉钉聊天记录迁移目录')
    if (!rawDirPath) return null
    const dirPath = await realpath(rawDirPath)

    let manifestPath = ''
    try {
      manifestPath = await ensureInsideRoot(dirPath, 'manifest.json')
    } catch (err) {
      if ((err as NodeJS.ErrnoException)?.code !== 'ENOENT') {
        throw err
      }
    }
    const manifestStat = manifestPath ? await stat(manifestPath).catch(() => null) : null
    if (!manifestStat || !manifestStat.isFile() || manifestStat.size <= 0 || manifestStat.size > MAX_MANIFEST_BYTES) {
      throw new Error('未找到有效的 manifest.json，请选择转换后的完整钉钉迁移目录')
    }
    const manifestRaw = JSON.parse(await readFile(manifestPath, 'utf8')) as Partial<DingTalkManifestFile>
    if (
      manifestRaw.version !== 1 ||
      manifestRaw.source !== 'dingtalk' ||
      typeof manifestRaw.scope !== 'string' ||
      !HEX_SHA256.test(manifestRaw.scope) ||
      typeof manifestRaw.cutoff !== 'string' ||
      !Array.isArray(manifestRaw.parts) ||
      manifestRaw.parts.length === 0
    ) {
      throw new Error('manifest.json 格式无效，请使用本地转换器生成的迁移目录')
    }

    const chatsMap = new Map<string, DesktopImportPreflightChat>()
    const parts: DingTalkLocalPartInfo[] = []
    const assetsMap = new Map<string, { absPath: string; size: number }>()
    const missingAssetHashes = new Set<string>()
    let totalMessages = 0
    let totalBytes = 0

    for (const desc of manifestRaw.parts) {
      if (
        typeof desc.path !== 'string' ||
        !/^parts\/\d+\.json$/.test(desc.path) ||
        !HEX_SHA256.test(desc.sha256) ||
        !HEX_SHA256.test(desc.cid) ||
        !Number.isSafeInteger(desc.count) ||
        desc.count <= 0
      ) {
        throw new Error('迁移目录分片声明格式无效')
      }
      let partAbs = ''
      try {
        partAbs = await ensureInsideRoot(dirPath, desc.path)
      } catch (err) {
        if ((err as NodeJS.ErrnoException)?.code === 'ENOENT') {
          throw new Error(`消息分片文件缺失：${desc.path}`)
        }
        throw err
      }
      const partBytes = await readFile(partAbs)
      if (partBytes.byteLength === 0 || partBytes.byteLength > MAX_PART_BYTES) {
        throw new Error(`消息分片大小异常：${desc.path}`)
      }
      if (sha256Hex(partBytes) !== desc.sha256) {
        throw new Error(`消息分片 SHA-256 校验失败：${desc.path}`)
      }
      const rows = JSON.parse(partBytes.toString('utf8')) as Array<{
        sent_at?: number
        display?: string
        assets?: Array<{ sha256?: string; size?: number; gap?: string }>
      }>
      if (!Array.isArray(rows) || rows.length !== desc.count) {
        throw new Error(`消息分片条数与清单不一致：${desc.path}`)
      }
      const kind = desc.kind === 'direct' || desc.kind === 'group' ? desc.kind : 'unknown'
      const chat = chatsMap.get(desc.cid) ?? {
        id: desc.cid,
        name: desc.chat || '未命名会话',
        kind,
        messages: 0,
        latest: 0,
        gaps: 0,
      }
      const partAssetHashes: string[] = []
      let placeholders = 0
      for (const row of rows) {
        chat.messages += 1
        totalMessages += 1
        const sentAtMs = normalizeUnixMillis(row.sent_at)
        if (sentAtMs > (chat.latest ?? 0)) {
          chat.latest = sentAtMs
        }
        if (row.display === 'placeholder') placeholders += 1
        if (Array.isArray(row.assets)) {
          for (const a of row.assets) {
            if (a.gap) {
              chat.gaps = (chat.gaps ?? 0) + 1
              continue
            }
            if (typeof a.sha256 === 'string' && HEX_SHA256.test(a.sha256) && typeof a.size === 'number' && a.size > 0) {
              partAssetHashes.push(a.sha256)
              if (!assetsMap.has(a.sha256) && !missingAssetHashes.has(a.sha256)) {
                const relAsset = `files/${a.sha256.slice(0, 2)}/${a.sha256}`
                let absAsset = ''
                try {
                  absAsset = await ensureInsideRoot(dirPath, relAsset)
                } catch (err) {
                  const code = (err as NodeJS.ErrnoException)?.code
                  if (code !== 'ENOENT') {
                    throw err
                  }
                }
                const st = absAsset ? await stat(absAsset).catch(() => null) : null
                if (st && st.isFile() && st.size === a.size) {
                  assetsMap.set(a.sha256, { absPath: absAsset, size: a.size })
                  totalBytes += a.size
                } else {
                  missingAssetHashes.add(a.sha256)
                  chat.gaps = (chat.gaps ?? 0) + 1
                }
              }
            }
          }
        }
      }
      chatsMap.set(desc.cid, chat)
      parts.push({ desc: { ...desc, kind }, absPath: partAbs, assetHashes: Array.from(new Set(partAssetHashes)), placeholders })
    }

    const jobId = `dt-${randomUUID().slice(0, 12)}`
    const label = path.basename(dirPath) || 'dingtalk-migration'
    const chats = Array.from(chatsMap.values()).sort((a, b) => (b.latest ?? 0) - (a.latest ?? 0))
    const totalGaps = (typeof manifestRaw.gaps === 'number' ? manifestRaw.gaps : 0) + missingAssetHashes.size
    const manifest: DingTalkManifestFile = {
      version: 1,
      source: 'dingtalk',
      scope: manifestRaw.scope,
      cutoff: manifestRaw.cutoff,
      gaps: totalGaps,
      parts: manifestRaw.parts,
    }
    const progress: DesktopMiniAppImportJobProgress = {
      jobId,
      source: 'dingtalk',
      state: 'ready',
      directoryLabel: label,
      cutoff: manifest.cutoff,
      gaps: totalGaps,
      selectedChats: chats.length,
      totalMessages,
      uploadedMessages: 0,
      verifiedMessages: 0,
      totalFiles: assetsMap.size,
      uploadedFiles: 0,
      verifiedFiles: 0,
      totalBytes,
      uploadedBytes: 0,
      updatedAt: Date.now(),
    }
    const state: InternalJobState = {
      ownerUserId: uid,
      progress,
      runGeneration: 0,
      selectedChatIds: chats.map((c) => c.id),
      includeFiles: true,
      dingtalkDir: dirPath,
      dingtalkManifest: manifest,
      dingtalkParts: parts,
      dingtalkAssets: assetsMap,
    }
    this.jobs.set(jobId, state)
    this.pruneJobsForOwner(uid, 'dingtalk')
    this.emitProgress(state)
    return {
      jobId,
      source: 'dingtalk',
      directoryLabel: label,
      scope: manifest.scope,
      cutoff: manifest.cutoff,
      gaps: totalGaps,
      chats,
      totalMessages,
      totalFiles: assetsMap.size,
      ...(missingAssetHashes.size > 0 ? { missingFiles: missingAssetHashes.size } : {}),
      totalBytes,
    }
  }

  async pickPackage(source: 'wechat', explicitFilePath?: string): Promise<DesktopImportPreflightResult | null> {
    if (source !== 'wechat') throw new Error('仅微信聊天记录导入支持备份包选择')
    const uid = this.requireUserId()
    const filePath = explicitFilePath
      ? path.resolve(explicitFilePath)
      : await (this.ports.pickPackagePath ?? defaultPickFileMacOS)('选择微信聊天记录导出文件（JSON）')
    if (!filePath) return null

    const fileStat = await stat(filePath).catch(() => null)
    if (!fileStat || !fileStat.isFile() || fileStat.size <= 0) {
      throw new Error('所选备份文件不存在或为空')
    }
    if (fileStat.size > MAX_WECHAT_JSON_BYTES) {
      throw new Error(`微信 JSON 备份体积超出单次导入上限（最大 ${Math.round(MAX_WECHAT_JSON_BYTES / (1024 * 1024))} MB），请拆分后分批导入`)
    }
    const fileName = path.basename(filePath)
    if (!fileName.toLowerCase().endsWith('.json')) {
      throw new Error('桌面端直传当前支持标准微信导出的 JSON 文件（ZIP 媒体包请解压后选择 JSON 清单）')
    }
    const rawText = await readFile(filePath, 'utf8')
    const parsed = JSON.parse(rawText) as unknown
    const rawItems: Array<Record<string, unknown>> = Array.isArray(parsed)
      ? (parsed as Array<Record<string, unknown>>)
      : (parsed && typeof parsed === 'object' && Array.isArray((parsed as { messages?: unknown[] }).messages))
        ? ((parsed as { messages: Array<Record<string, unknown>> }).messages)
        : []
    if (rawItems.length === 0) {
      throw new Error('未在所选 JSON 文件中解析到微信聊天消息')
    }
    if (rawItems.length > MAX_WECHAT_JSON_RECORDS) {
      throw new Error(`单次微信 JSON 备份最多支持 ${MAX_WECHAT_JSON_RECORDS} 条消息，请分批导出后导入`)
    }

    const byChat = new Map<string, WechatPreparedRecord[]>()
    const chatInfo = new Map<string, DesktopImportPreflightChat>()
    for (let idx = 0; idx < rawItems.length; idx += 1) {
      const item = rawItems[idx] ?? {}
      const chatKey = String(item.import_session_key ?? item.chat_id ?? item.talker ?? item.conversation_id ?? 'default_chat').trim() || 'default_chat'
      const chatName = String(item.ext_chat_name ?? item.chat_name ?? item.talker_name ?? chatKey).trim() || '未命名会话'
      const isGroup = Boolean(item.ext_is_group ?? item.is_group ?? chatKey.endsWith('@chatroom'))
      const textContent = String(item.text_content ?? item.content ?? item.message ?? '')
      const sendAtMs = normalizeUnixMillis(item.send_at_utc ?? item.send_at ?? item.createTime ?? item.timestamp)
      const sendAtSec = Math.floor(sendAtMs / 1000)
      const senderId = typeof item.ext_sender_id === 'string' ? item.ext_sender_id : typeof item.sender_id === 'string' ? item.sender_id : undefined
      const senderName = typeof item.ext_sender_name === 'string' ? item.ext_sender_name : typeof item.sender_name === 'string' ? item.sender_name : undefined
      const msgType = typeof item.msg_type === 'number' && Number.isFinite(item.msg_type) ? item.msg_type : 1
      const extId = String(item.ext_id ?? item.msg_id ?? item.id ?? `${chatKey}:${idx}:${sendAtSec}`)
      const contentHash = sha256Hex(Buffer.from(`${chatKey}|${extId}|${sendAtSec}|${textContent}`, 'utf8'))
      const rec: WechatPreparedRecord = {
        content_hash: contentHash,
        text_content: textContent,
        send_at_utc: sendAtSec,
        ext_source: 1,
        ext_id: extId,
        ...(senderId ? { ext_sender_id: senderId } : {}),
        ...(senderName ? { ext_sender_name: senderName } : {}),
        ext_is_group: isGroup,
        ext_chat_name: chatName,
        import_session_key: chatKey,
        msg_type: msgType,
      }
      const list = byChat.get(chatKey) ?? []
      list.push(rec)
      byChat.set(chatKey, list)
      const info = chatInfo.get(chatKey) ?? {
        id: chatKey,
        name: chatName,
        kind: isGroup ? 'group' : 'direct',
        messages: 0,
        latest: 0,
      }
      info.messages += 1
      if (sendAtSec * 1000 > (info.latest ?? 0)) info.latest = sendAtSec * 1000
      chatInfo.set(chatKey, info)
    }

    const jobId = `wx-${randomUUID().slice(0, 12)}`
    const chats = Array.from(chatInfo.values()).sort((a, b) => (b.latest ?? 0) - (a.latest ?? 0))
    const progress: DesktopMiniAppImportJobProgress = {
      jobId,
      source: 'wechat',
      state: 'ready',
      directoryLabel: fileName,
      selectedChats: chats.length,
      totalMessages: rawItems.length,
      uploadedMessages: 0,
      verifiedMessages: 0,
      totalFiles: 0,
      uploadedFiles: 0,
      verifiedFiles: 0,
      totalBytes: fileStat.size,
      uploadedBytes: 0,
      updatedAt: Date.now(),
    }
    const state: InternalJobState = {
      ownerUserId: uid,
      progress,
      runGeneration: 0,
      selectedChatIds: chats.map((c) => c.id),
      includeFiles: false,
      wechatFileName: fileName,
      wechatRecordsByChat: byChat,
      wechatUploadedBatchIndices: new Set<number>(),
    }
    this.jobs.set(jobId, state)
    this.pruneJobsForOwner(uid, 'wechat')
    this.emitProgress(state)
    return {
      jobId,
      source: 'wechat',
      directoryLabel: fileName,
      chats,
      totalMessages: rawItems.length,
      totalFiles: 0,
      totalBytes: fileStat.size,
    }
  }

  async start(params: {
    source: 'dingtalk' | 'wechat'
    jobId: string
    selectedChatIds?: string[]
    includeFiles?: boolean
  }): Promise<DesktopMiniAppImportJobProgress> {
    const uid = this.requireUserId()
    const state = this.jobs.get(params.jobId)
    if (!state || state.ownerUserId !== uid || state.progress.source !== params.source) {
      throw new Error('找不到对应的导入任务，请重新选择本地导入目录或文件')
    }
    if (state.progress.state === 'completed') {
      return { ...state.progress }
    }
    if ((state.progress.state === 'uploading' || state.progress.state === 'verifying') && state.abortController && !state.abortController.signal.aborted) {
      return { ...state.progress }
    }
    if (params.selectedChatIds !== undefined) {
      if (!Array.isArray(params.selectedChatIds) || params.selectedChatIds.length === 0) {
        throw new Error('请至少选择一个要导入的会话')
      }
      const cleaned = Array.from(new Set(params.selectedChatIds.map((id) => String(id).trim()).filter(Boolean)))
      if (cleaned.length === 0) {
        throw new Error('请至少选择一个要导入的会话')
      }
      state.selectedChatIds = cleaned
    }
    if (state.selectedChatIds.length === 0) {
      throw new Error('请至少选择一个要导入的会话')
    }
    if (typeof params.includeFiles === 'boolean') {
      state.includeFiles = params.includeFiles
    }
    const nextSig = selectionSignature(state.selectedChatIds, state.includeFiles)
    if (state.appliedSelectionKey && state.appliedSelectionKey !== nextSig) {
      // Selection changed between paused/failed retries -> reset batch state so we never mix batches.
      delete state.progress.batchId
      state.wechatUploadedBatchIndices = new Set<number>()
      state.progress.uploadedMessages = 0
      state.progress.verifiedMessages = 0
      state.progress.uploadedFiles = 0
      state.progress.verifiedFiles = 0
      state.progress.uploadedBytes = 0
    }
    state.appliedSelectionKey = nextSig
    state.abortController?.abort()
    state.runGeneration += 1
    const runGeneration = state.runGeneration
    state.progress.selectedChats = state.selectedChatIds.length
    state.progress.state = 'uploading'
    delete state.progress.errorCode
    delete state.progress.errorMessage
    const controller = new AbortController()
    state.abortController = controller
    this.emitProgress(state, controller.signal, runGeneration)

    const runner = params.source === 'dingtalk'
      ? this.runDingtalkUpload(state, controller.signal, runGeneration)
      : this.runWechatUpload(state, controller.signal, runGeneration)
    void runner.catch((err) => {
      if (!this.isRunActive(state, controller.signal, runGeneration)) return
      state.progress.state = 'failed'
      state.progress.errorCode = 'import_upload_failed'
      state.progress.errorMessage = err instanceof Error ? err.message : String(err)
      this.emitProgress(state, controller.signal, runGeneration)
    })
    return { ...state.progress }
  }

  pause(jobId: string): DesktopMiniAppImportJobProgress {
    const uid = this.requireUserId()
    const state = this.jobs.get(jobId)
    if (!state || state.ownerUserId !== uid) throw new Error('导入任务不存在')
    state.abortController?.abort()
    state.abortController = undefined
    if (state.progress.state === 'uploading' || state.progress.state === 'verifying') {
      state.progress.state = 'paused'
      this.emitProgress(state)
    }
    return { ...state.progress }
  }

  async resume(jobId: string): Promise<DesktopMiniAppImportJobProgress> {
    const uid = this.requireUserId()
    const state = this.jobs.get(jobId)
    if (!state || state.ownerUserId !== uid) throw new Error('导入任务不存在')
    if (state.progress.state === 'completed') return { ...state.progress }
    return await this.start({
      source: state.progress.source,
      jobId,
      selectedChatIds: state.selectedChatIds,
      includeFiles: state.includeFiles,
    })
  }

  cancel(jobId: string): void {
    const uid = this.requireUserId()
    const state = this.jobs.get(jobId)
    if (!state || state.ownerUserId !== uid) return
    state.progress.state = 'canceled'
    const ctrl = state.abortController
    state.abortController = undefined
    this.jobs.delete(jobId)
    try {
      ctrl?.abort()
    } catch {
      // ignore abort error
    }
    state.progress.updatedAt = Date.now()
    this.ports.onProgress?.({ ...state.progress })
  }

  private async runDingtalkUpload(state: InternalJobState, signal: AbortSignal, runGeneration: number): Promise<void> {
    const uid = state.ownerUserId
    try {
      const manifest = state.dingtalkManifest
      const allParts = state.dingtalkParts ?? []
      const allAssets = state.dingtalkAssets ?? new Map()
      if (!manifest) throw new Error('钉钉导入任务数据已释放，请重新选择迁移目录')

      const selectedSet = new Set(state.selectedChatIds)
      if (selectedSet.size === 0) throw new Error('请至少选择一个要导入的会话')
      const parts = allParts.filter((p) => selectedSet.has(p.desc.cid))
      const neededAssets = new Map<string, { absPath: string; size: number }>()
      let totalMessages = 0
      let totalBytes = 0
      for (const p of parts) {
        totalMessages += p.desc.count
        if (state.includeFiles) {
          for (const h of p.assetHashes) {
            const asset = allAssets.get(h)
            if (asset && !neededAssets.has(h)) {
              neededAssets.set(h, asset)
              totalBytes += asset.size
            }
          }
        }
      }
      if (!this.isRunActive(state, signal, runGeneration)) return
      state.progress.totalMessages = totalMessages
      state.progress.totalFiles = neededAssets.size
      state.progress.totalBytes = totalBytes
      this.emitProgress(state, signal, runGeneration)

      const cap = await this.ports.authenticatedDataPost<{ status_batch_size?: number }>(
        '/api/v1/import/dingtalk/capabilities',
        { owner_id: uid },
        signal,
      )
      if (!this.isRunActive(state, signal, runGeneration)) return
      const batchLimit = typeof cap.status_batch_size === 'number' && cap.status_batch_size > 0 ? cap.status_batch_size : 1

      let batchId = state.progress.batchId ?? ''
      if (!batchId) {
        const initResp = await this.ports.authenticatedDataPost<{ batch_id: string; status?: string; received?: number }>(
          '/api/v1/import/dingtalk/init',
          {
            owner_id: uid,
            scope: manifest.scope,
            cutoff: manifest.cutoff,
            gaps: manifest.gaps,
            include_files: state.includeFiles,
            parts: parts.map((p) => ({ sha256: p.desc.sha256, count: p.desc.count, cid: p.desc.cid })),
          },
          signal,
        )
        if (!this.isRunActive(state, signal, runGeneration)) return
        batchId = String(initResp.batch_id || '').trim()
        if (!batchId) throw new Error('服务端未返回有效 batch_id')
        state.progress.batchId = batchId
        if (initResp.status === 'completed') {
          state.progress.uploadedMessages = totalMessages
          state.progress.verifiedMessages = totalMessages
          state.progress.uploadedFiles = neededAssets.size
          state.progress.verifiedFiles = neededAssets.size
          state.progress.uploadedBytes = totalBytes
          state.progress.state = 'completed'
          releaseHeavyStaging(state)
          this.emitProgress(state, signal, runGeneration)
          return
        }
      }

      const st = await this.ports.authenticatedDataPost<{
        status?: string
        indices?: number[] | null
        files_uploaded?: boolean
        received?: number
        verified?: number
        verified_files?: number
      }>('/api/v1/import/dingtalk/status', { owner_id: uid, batch_id: batchId }, signal)
      if (!this.isRunActive(state, signal, runGeneration)) return
      if (st.status === 'completed') {
        state.progress.uploadedMessages = totalMessages
        state.progress.verifiedMessages = totalMessages
        state.progress.uploadedFiles = neededAssets.size
        state.progress.verifiedFiles = neededAssets.size
        state.progress.uploadedBytes = totalBytes
        state.progress.state = 'completed'
        releaseHeavyStaging(state)
        this.emitProgress(state, signal, runGeneration)
        return
      }
      const receivedIndices = new Set<number>(Array.isArray(st.indices) ? st.indices : [])
      let uploadedMessages = typeof st.received === 'number' ? st.received : 0
      state.progress.uploadedMessages = uploadedMessages
      if (typeof st.verified === 'number') state.progress.verifiedMessages = st.verified
      if (typeof st.verified_files === 'number') state.progress.verifiedFiles = st.verified_files
      if (st.files_uploaded === true) {
        state.progress.uploadedFiles = neededAssets.size
        state.progress.uploadedBytes = totalBytes
      }
      this.emitProgress(state, signal, runGeneration)

      for (let i = 0; i < parts.length; i += 1) {
        signal.throwIfAborted()
        if (!this.isRunActive(state, signal, runGeneration)) return
        if (receivedIndices.has(i)) continue
        const p = parts[i]!
        const bytes = await readFile(p.absPath)
        if (sha256Hex(bytes) !== p.desc.sha256) {
          throw new Error(`分片校验失败：${p.desc.path}`)
        }
        await this.ports.authenticatedDataPost(
          '/api/v1/import/dingtalk/part',
          { owner_id: uid, batch_id: batchId, index: i, data: bytes.toString('base64') },
          signal,
        )
        if (!this.isRunActive(state, signal, runGeneration)) return
        uploadedMessages += p.desc.count
        state.progress.uploadedMessages = uploadedMessages
        this.emitProgress(state, signal, runGeneration)
      }

      if (state.includeFiles && neededAssets.size > 0 && st.files_uploaded !== true) {
        const entries = Array.from(neededAssets.entries())
        let uploadedFiles = 0
        let uploadedBytes = 0
        for (let g = 0; g < entries.length; g += batchLimit) {
          signal.throwIfAborted()
          if (!this.isRunActive(state, signal, runGeneration)) return
          const slice = entries.slice(g, g + batchLimit)
          let offsets: number[]
          if (batchLimit > 1) {
            const resp = await this.ports.authenticatedDataPost<{ offsets?: number[] }>(
              '/api/v1/import/dingtalk/file-status-batch',
              { owner_id: uid, batch_id: batchId, sha256s: slice.map(([sha]) => sha) },
              signal,
            )
            offsets = Array.isArray(resp.offsets) ? resp.offsets : slice.map(() => 0)
          } else {
            const resp = await this.ports.authenticatedDataPost<{ offset?: number }>(
              '/api/v1/import/dingtalk/file-status',
              { owner_id: uid, batch_id: batchId, sha256: slice[0]![0] },
              signal,
            )
            offsets = [typeof resp.offset === 'number' ? resp.offset : 0]
          }
          if (!this.isRunActive(state, signal, runGeneration)) return
          for (let j = 0; j < slice.length; j += 1) {
            const [sha, meta] = slice[j]!
            let offset = offsets[j] ?? 0
            if (!Number.isSafeInteger(offset) || offset < 0 || offset > meta.size) {
              throw new Error(`附件断点偏移异常（${sha.slice(0, 8)}）`)
            }
            uploadedBytes += offset
            if (offset < meta.size) {
              const actualSha = await computeFileSha256(meta.absPath, meta.size, signal)
              if (actualSha !== sha) {
                throw new Error(`附件 SHA-256 校验失败（${sha.slice(0, 8)}）`)
              }
              const fh = await open(meta.absPath, 'r')
              try {
                while (offset < meta.size) {
                  signal.throwIfAborted()
                  if (!this.isRunActive(state, signal, runGeneration)) return
                  const len = Math.min(CHUNK_SIZE, meta.size - offset)
                  const chunk = Buffer.allocUnsafe(len)
                  const { bytesRead } = await fh.read(chunk, 0, len, offset)
                  if (bytesRead <= 0) {
                    throw new Error(`本地附件读取失败（${sha.slice(0, 8)}）`)
                  }
                  const payloadBuf = bytesRead === len ? chunk : chunk.subarray(0, bytesRead)
                  const receipt = await this.ports.authenticatedDataPost<{ offset: number }>(
                    '/api/v1/import/dingtalk/file',
                    { owner_id: uid, batch_id: batchId, sha256: sha, offset, data: payloadBuf.toString('base64') },
                    signal,
                  )
                  if (!this.isRunActive(state, signal, runGeneration)) return
                  const nextOffset = typeof receipt.offset === 'number' ? receipt.offset : offset + bytesRead
                  if (!Number.isSafeInteger(nextOffset) || nextOffset <= offset || nextOffset > meta.size) {
                    throw new Error(`服务端附件上传偏移未推进（${sha.slice(0, 8)}）`)
                  }
                  uploadedBytes += nextOffset - offset
                  offset = nextOffset
                  state.progress.uploadedBytes = uploadedBytes
                  this.emitProgress(state, signal, runGeneration)
                }
              } finally {
                await fh.close()
              }
            }
            uploadedFiles += 1
            state.progress.uploadedFiles = uploadedFiles
            state.progress.uploadedBytes = uploadedBytes
            this.emitProgress(state, signal, runGeneration)
          }
        }
      }

      if (!this.isRunActive(state, signal, runGeneration)) return
      state.progress.state = 'verifying'
      this.emitProgress(state, signal, runGeneration)
      for (let guard = 0; guard < 200; guard += 1) {
        signal.throwIfAborted()
        if (!this.isRunActive(state, signal, runGeneration)) return
        const fin = await this.ports.authenticatedDataPost<{
          status?: string
          verified?: number
          verified_files?: number
        }>('/api/v1/import/dingtalk/finish', { owner_id: uid, batch_id: batchId }, signal)
        if (!this.isRunActive(state, signal, runGeneration)) return
        if (typeof fin.verified === 'number') state.progress.verifiedMessages = fin.verified
        if (typeof fin.verified_files === 'number') state.progress.verifiedFiles = fin.verified_files
        if (fin.status === 'completed') {
          state.progress.verifiedMessages = totalMessages
          state.progress.verifiedFiles = neededAssets.size
          state.progress.state = 'completed'
          releaseHeavyStaging(state)
          this.emitProgress(state, signal, runGeneration)
          return
        }
        this.emitProgress(state, signal, runGeneration)
        await sleepAbortable(Math.min(1500, 300 + guard * 100), signal)
      }
      throw new Error('服务端校验步数超限，请稍后刷新批次状态')
    } catch (error) {
      if (!this.isRunActive(state, signal, runGeneration)) return
      if (signal.aborted || (error instanceof Error && error.name === 'AbortError')) {
        if (state.progress.state !== 'canceled') {
          state.progress.state = 'paused'
          this.emitProgress(state, signal, runGeneration)
        }
        return
      }
      state.progress.state = 'failed'
      state.progress.errorCode = 'import_upload_failed'
      state.progress.errorMessage = error instanceof Error ? error.message : String(error)
      this.emitProgress(state, signal, runGeneration)
    } finally {
      if (state.abortController?.signal === signal && state.runGeneration === runGeneration) {
        state.abortController = undefined
        if (this.jobs.get(state.progress.jobId) === state && (state.progress.state === 'uploading' || state.progress.state === 'verifying')) {
          state.progress.state = 'paused'
        }
      }
    }
  }

  private async runWechatUpload(state: InternalJobState, signal: AbortSignal, runGeneration: number): Promise<void> {
    try {
      const byChat = state.wechatRecordsByChat
      if (!byChat) throw new Error('微信导入任务数据已释放，请重新选择备份文件')
      const selectedSet = new Set(state.selectedChatIds)
      if (selectedSet.size === 0) throw new Error('请至少选择一个要导入的会话')
      const allRecords: WechatPreparedRecord[] = []
      for (const [chatId, recs] of byChat.entries()) {
        if (selectedSet.has(chatId)) {
          for (const rec of recs) {
            allRecords.push(rec)
          }
        }
      }
      if (!this.isRunActive(state, signal, runGeneration)) return
      const totalBatches = Math.max(1, Math.ceil(allRecords.length / WECHAT_BATCH_SIZE))
      state.progress.totalMessages = allRecords.length
      this.emitProgress(state, signal, runGeneration)

      let batchId = state.progress.batchId ?? ''
      if (!batchId) {
        const initResp = await this.ports.authenticatedDataPost<{ batch_id: string }>(
          '/api/v1/import/init',
          {
            source_type: 1,
            total_count: allRecords.length,
            total_batches: totalBatches,
            file_name: state.wechatFileName ?? 'wechat-import.json',
          },
          signal,
        )
        if (!this.isRunActive(state, signal, runGeneration)) return
        batchId = String(initResp.batch_id || '').trim()
        if (!batchId) throw new Error('服务端未返回微信导入 batch_id')
        state.progress.batchId = batchId
        this.emitProgress(state, signal, runGeneration)
      }
      const doneSet = state.wechatUploadedBatchIndices ?? new Set<number>()
      state.wechatUploadedBatchIndices = doneSet
      for (let b = 0; b < totalBatches; b += 1) {
        signal.throwIfAborted()
        if (!this.isRunActive(state, signal, runGeneration)) return
        if (doneSet.has(b)) continue
        const chunk = allRecords.slice(b * WECHAT_BATCH_SIZE, (b + 1) * WECHAT_BATCH_SIZE)
        await this.ports.authenticatedDataPost(
          '/api/v1/import/batch',
          { batch_id: batchId, batch_index: b, records: chunk },
          signal,
        )
        if (!this.isRunActive(state, signal, runGeneration)) return
        doneSet.add(b)
        state.progress.uploadedMessages = Math.min(allRecords.length, doneSet.size * WECHAT_BATCH_SIZE)
        this.emitProgress(state, signal, runGeneration)
      }
      if (!this.isRunActive(state, signal, runGeneration)) return
      state.progress.state = 'verifying'
      this.emitProgress(state, signal, runGeneration)
      const finishResp = await this.ports.authenticatedDataPost<{
        status?: string
        total_success?: number
        total_duplicate?: number
        total_existing?: number
        total_failed?: number
        failed_count?: number
        error?: string
        message?: string
      }>('/api/v1/import/finish', { batch_id: batchId }, signal)
      if (!this.isRunActive(state, signal, runGeneration)) return
      const finStatus = typeof finishResp?.status === 'string' ? finishResp.status.trim().toLowerCase() : ''
      if (finStatus !== '' && finStatus !== 'completed' && finStatus !== 'success' && finStatus !== 'done' && finStatus !== 'ok') {
        throw new Error(finishResp?.message || finishResp?.error || `服务端返回非完成状态：${finStatus}`)
      }
      const totalFailed = typeof finishResp?.total_failed === 'number'
        ? finishResp.total_failed
        : typeof finishResp?.failed_count === 'number'
          ? finishResp.failed_count
          : 0
      if (!Number.isFinite(totalFailed) || totalFailed > 0) {
        throw new Error(`服务端存在 ${Math.max(1, Math.trunc(totalFailed))} 条微信消息导入失败，可稍后重试该批次`)
      }
      if (typeof finishResp?.total_success !== 'number' || !Number.isSafeInteger(finishResp.total_success) || finishResp.total_success < 0) {
        throw new Error('服务端完成响应缺少有效的 total_success 计数')
      }
      const dup = typeof finishResp.total_duplicate === 'number' && Number.isFinite(finishResp.total_duplicate) ? Math.max(0, Math.trunc(finishResp.total_duplicate)) : 0
      const existing = typeof finishResp.total_existing === 'number' && Number.isFinite(finishResp.total_existing) ? Math.max(0, Math.trunc(finishResp.total_existing)) : 0
      const accounted = finishResp.total_success + dup + existing
      if (accounted < allRecords.length) {
        throw new Error(`服务端校验计数不足（已入库/去重 ${accounted}/${allRecords.length} 条），请重试或查看批次历史`)
      }
      state.progress.uploadedMessages = allRecords.length
      state.progress.verifiedMessages = Math.min(allRecords.length, accounted)
      state.progress.state = 'completed'
      releaseHeavyStaging(state)
      this.emitProgress(state, signal, runGeneration)
    } catch (error) {
      if (!this.isRunActive(state, signal, runGeneration)) return
      if (signal.aborted || (error instanceof Error && error.name === 'AbortError')) {
        if (state.progress.state !== 'canceled') {
          state.progress.state = 'paused'
          this.emitProgress(state, signal, runGeneration)
        }
        return
      }
      state.progress.state = 'failed'
      state.progress.errorCode = 'import_upload_failed'
      state.progress.errorMessage = error instanceof Error ? error.message : String(error)
      this.emitProgress(state, signal, runGeneration)
    } finally {
      if (state.abortController?.signal === signal && state.runGeneration === runGeneration) {
        state.abortController = undefined
        if (this.jobs.get(state.progress.jobId) === state && (state.progress.state === 'uploading' || state.progress.state === 'verifying')) {
          state.progress.state = 'paused'
        }
      }
    }
  }
}
