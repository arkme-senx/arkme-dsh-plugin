// PARITY_SPEC: docs/feature-parity/dingtalk-chat-archive.md (跨端对齐必读：产品红线、已下线项与实测避坑清单)

import {
  DINGTALK_ARCHIVE_CHUNK_BYTES,
  dingTalkImageMimeTypeForName,
  isDingTalkImageAttachmentCandidate,
  type ArkmeDingTalkArchiveAttachment,
  type ArkmeDingTalkArchiveBatch,
  type ArkmeDingTalkArchiveChat,
  type ArkmeDingTalkArchiveChatsParams,
  type ArkmeDingTalkArchiveContextParams,
  type ArkmeDingTalkArchiveDownloadChunkResult,
  type ArkmeDingTalkArchiveMessage,
  type ArkmeDingTalkArchiveMessagesParams,
  type ArkmeDingTalkArchivePage,
  type ArkmeDingTalkArchiveSummary,
  type ArkmeDingTalkChatKind,
} from '../dingtalk-archive-contract.js'
import {
  ArkmePluginError,
  ArkmeUpstreamResponseError,
  ServiceRuntime,
  objectValue,
  stringValue,
} from './service.js'
import type {
  ArkmeDingTalkBindNotice,
  ArkmeDingTalkBoundAttachment,
  ArkmeDingTalkBoundMessageItem,
  ArkmeDingTalkBoundMessagesPage,
  ArkmeDingTalkBoundStatusItem,
  ArkmeDingTalkPeerAction,
} from '../types.js'
import { isBackendRouteUnavailable } from './service-error.js'

const HEX_SHA256 = /^[0-9a-f]{64}$/
const CHUNK_SIZE = DINGTALK_ARCHIVE_CHUNK_BYTES

function intValue(value: unknown, fallback = 0): number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0 ? value : fallback
}

function optionalInt(value: unknown): number | undefined {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0 ? value : undefined
}

function normalizeKind(value: unknown): ArkmeDingTalkChatKind {
  return value === 'direct' || value === 'group' || value === 'unknown' ? value : 'unknown'
}

function normalizeBatch(raw: unknown): ArkmeDingTalkArchiveBatch | undefined {
  const row = objectValue(raw)
  const batchId = stringValue(row.batch_id).trim()
  const status = row.status
  if (batchId === '' || (status !== 'uploading' && status !== 'completed' && status !== 'deleting')) {
    return undefined
  }
  const updatedAt = optionalInt(row.updated_at)
  const verified = optionalInt(row.verified)
  const verifiedFiles = optionalInt(row.verified_files)
  return {
    batchId,
    status,
    digest: stringValue(row.digest),
    scope: stringValue(row.scope),
    cutoff: stringValue(row.cutoff),
    gaps: intValue(row.gaps),
    includeFiles: row.include_files === true,
    total: intValue(row.total),
    partCount: intValue(row.part_count),
    createdAt: intValue(row.created_at),
    ...(updatedAt !== undefined && updatedAt > 0 ? { updatedAt } : {}),
    received: intValue(row.received),
    added: intValue(row.added),
    existing: intValue(row.existing),
    placeholders: intValue(row.placeholders),
    files: intValue(row.files),
    bytes: intValue(row.bytes),
    ...(verified !== undefined ? { verified } : {}),
    ...(verifiedFiles !== undefined ? { verifiedFiles } : {}),
  }
}

function normalizeMessage(raw: unknown): ArkmeDingTalkArchiveMessage | undefined {
  const row = objectValue(raw)
  const scope = stringValue(row.scope)
  const cid = stringValue(row.cid)
  const mid = stringValue(row.mid)
  if (!HEX_SHA256.test(scope) || !HEX_SHA256.test(cid) || !HEX_SHA256.test(mid)) {
    return undefined
  }
  const filesAvailable = row.files_available === true
  const filesPending = !filesAvailable && row.files_pending === true
  const rawAssets = Array.isArray(row.assets) ? row.assets : []
  const attachments: ArkmeDingTalkArchiveAttachment[] = rawAssets.map(entry => {
    const item = objectValue(entry)
    const sha256 = stringValue(item.sha256)
    const gap = stringValue(item.gap)
    const available = filesAvailable && gap === '' && HEX_SHA256.test(sha256)
    const pending = !available && filesPending && gap === '' && HEX_SHA256.test(sha256)
    const reason = gap !== ''
      ? '来源未提供可用原件'
      : pending
        ? '原件待核验完成后可下载'
        : !available
          ? '该批次未包含原件'
          : undefined
    return {
      sha256,
      size: intValue(item.size),
      name: stringValue(item.name) || '附件',
      gap,
      available,
      pending,
      ...(reason !== undefined ? { reason } : {}),
    }
  })
  const display = row.display === 'placeholder' || row.display === 'media' ? row.display : 'text'
  const senderKey = stringValue(row.sender_key).trim()
  const replyTo = stringValue(row.reply_to).trim()
  const thread = stringValue(row.thread).trim()
  const forwardCount = optionalInt(row.forward_count)
  return {
    scope,
    cid,
    mid,
    chat: stringValue(row.chat),
    kind: normalizeKind(row.kind),
    sentAt: intValue(row.sent_at),
    typ: stringValue(row.typ) || 'text',
    sender: stringValue(row.sender),
    ...(senderKey !== '' ? { senderKey } : {}),
    text: stringValue(row.text),
    display,
    ...(replyTo !== '' ? { replyTo } : {}),
    ...(thread !== '' ? { thread } : {}),
    ...(forwardCount !== undefined && forwardCount > 0 ? { forwardCount } : {}),
    filesAvailable,
    filesPending,
    attachments,
  }
}

function extractArchiveErrorCode(error: unknown): string {
  if (error instanceof ArkmeUpstreamResponseError) {
    const data = objectValue(error.responseData)
    const code = stringValue(data.error_code || data.reason).trim()
    if (code !== '') return code
  }
  return ''
}

function disabledSummary(): ArkmeDingTalkArchiveSummary {
  return {
    state: 'disabled',
    hasArchive: false,
    serverTime: Date.now(),
    activeBatches: [],
    completedBatches: 0,
    deletingBatches: 0,
    completedMessages: 0,
    completedMessagesExact: true,
    uploadingReceived: 0,
    uploadingTotal: 0,
    uploadingAdded: 0,
    canReadProgressive: false,
  }
}

export interface DingTalkArchiveImageMediaPort {
  issueDingTalkArchiveImageRef(
    viewerUserId: number,
    input: { sha256: string; size: number; fileName?: string; mimeType?: string },
  ): string | undefined
}

export class DingTalkArchiveService {
  constructor(
    private readonly runtime: ServiceRuntime,
    private readonly mediaPort?: () => DingTalkArchiveImageMediaPort | undefined,
  ) {}

  private attachImagePreviewRefs(
    viewerUserId: number,
    items: ArkmeDingTalkArchiveMessage[],
  ): ArkmeDingTalkArchiveMessage[] {
    const port = this.mediaPort?.()
    if (port === undefined) return items
    return items.map(msg => {
      let changed = false
      const attachments = msg.attachments.map(att => {
        if (!isDingTalkImageAttachmentCandidate(att, msg.typ)) return att
        const mimeType = dingTalkImageMimeTypeForName(att.name)
        const previewMediaRef = port.issueDingTalkArchiveImageRef(viewerUserId, {
          sha256: att.sha256,
          size: att.size,
          fileName: att.name,
          ...(mimeType === undefined ? {} : { mimeType }),
        })
        if (previewMediaRef === undefined) return att
        changed = true
        return { ...att, previewMediaRef }
      })
      return changed ? { ...msg, attachments } : msg
    })
  }

  async summary(signal?: AbortSignal): Promise<ArkmeDingTalkArchiveSummary> {
    const session = await this.runtime.requireSession()
    try {
      const raw = await this.runtime.authenticatedDataPost<Record<string, unknown>>(
        '/api/v1/import/dingtalk/summary',
        { owner_id: session.userId },
        session,
        signal,
        {
          scope: this.runtime.requestScope(session.userId),
          lane: 'interactive-read',
          service: 'data',
          key: 'dingtalk-archive-summary',
          cacheMs: 2_000,
          failureCooldownMs: 2_000,
          requestTimeoutMs: 8_000,
        },
      )
      const state = raw.state === 'importing' || raw.state === 'ready' || raw.state === 'empty'
        ? raw.state
        : 'empty'
      const activeBatches = (Array.isArray(raw.active_batches) ? raw.active_batches : [])
        .map(normalizeBatch)
        .filter((item): item is ArkmeDingTalkArchiveBatch => item !== undefined)
      const latestCompletedAt = optionalInt(raw.latest_completed_at)
      const latestCutoff = stringValue(raw.latest_cutoff).trim()
      return {
        state,
        hasArchive: raw.has_archive === true,
        serverTime: intValue(raw.server_time, Date.now()),
        activeBatches,
        completedBatches: intValue(raw.completed_batches),
        deletingBatches: intValue(raw.deleting_batches),
        ...(latestCompletedAt !== undefined && latestCompletedAt > 0 ? { latestCompletedAt } : {}),
        ...(latestCutoff !== '' ? { latestCutoff } : {}),
        completedMessages: intValue(raw.completed_messages),
        completedMessagesExact: raw.completed_messages_exact !== false,
        uploadingReceived: intValue(raw.uploading_received),
        uploadingTotal: intValue(raw.uploading_total),
        uploadingAdded: intValue(raw.uploading_added),
        canReadProgressive: raw.can_read_progressive === true,
      }
    } catch (error) {
      const code = extractArchiveErrorCode(error)
      if (code === 'archive_disabled') {
        return disabledSummary()
      }
      // Graceful downgrade if backend has not yet rolled out /summary.
      if ((error instanceof ArkmePluginError && error.code === 'data-service-disabled') || isBackendRouteUnavailable(error)) {
        return disabledSummary()
      }
      throw this.sanitizeError(error)
    }
  }

  async chats(
    params: ArkmeDingTalkArchiveChatsParams = {},
    signal?: AbortSignal,
  ): Promise<ArkmeDingTalkArchivePage<ArkmeDingTalkArchiveChat>> {
    const session = await this.runtime.requireSession()
    const body: Record<string, unknown> = {
      owner_id: session.userId,
      include_uploading: params.includeUploading !== false,
    }
    const q = params.q?.trim() ?? ''
    if (q !== '') body.q = q.slice(0, 200)
    if (params.kind === 'direct' || params.kind === 'group' || params.kind === 'unknown') {
      body.kind = params.kind
    }
    const cursor = params.cursor?.trim() ?? ''
    if (cursor !== '') body.cursor = cursor.slice(0, 1024)
    try {
      const raw = await this.runtime.authenticatedDataPost<Record<string, unknown>>(
        '/api/v1/import/dingtalk/chats',
        body,
        session,
        signal,
        {
          scope: this.runtime.requestScope(session.userId),
          lane: 'interactive-read',
          service: 'data',
          bypassCache: true,
          requestTimeoutMs: 18_000,
        },
      )
      const items: ArkmeDingTalkArchiveChat[] = (Array.isArray(raw.items) ? raw.items : [])
        .map(entry => {
          const item = objectValue(entry)
          const scope = stringValue(item.scope)
          const cid = stringValue(item.cid)
          if (!HEX_SHA256.test(scope) || !HEX_SHA256.test(cid)) return undefined
          const lastSender = stringValue(item.last_sender).trim()
          const lastSenderKey = stringValue(item.last_sender_key).trim()
          const lastText = stringValue(item.last_text)
          const lastTyp = stringValue(item.last_typ).trim()
          const lastDisplay = item.last_display === 'placeholder' || item.last_display === 'media' || item.last_display === 'text'
            ? item.last_display
            : undefined
          return {
            scope,
            cid,
            kind: normalizeKind(item.kind),
            chat: stringValue(item.chat),
            count: intValue(item.count),
            lastAt: intValue(item.last_at),
            ...(lastSender !== '' ? { lastSender } : {}),
            ...(lastSenderKey !== '' && HEX_SHA256.test(lastSenderKey) ? { lastSenderKey } : {}),
            ...(lastText !== '' ? { lastText } : {}),
            ...(lastTyp !== '' ? { lastTyp } : {}),
            ...(lastDisplay !== undefined ? { lastDisplay } : {}),
          } satisfies ArkmeDingTalkArchiveChat
        })
        .filter((item): item is ArkmeDingTalkArchiveChat => item !== undefined)
      const selfSenderByScope: Record<string, string> = {}
      const rawSelfMap = objectValue(raw.self_sender_by_scope)
      for (const [scopeKey, senderKey] of Object.entries(rawSelfMap)) {
        if (HEX_SHA256.test(scopeKey) && typeof senderKey === 'string' && HEX_SHA256.test(senderKey)) {
          selfSenderByScope[scopeKey] = senderKey
        }
      }
      const nextCursor = stringValue(raw.cursor).trim()
      if (nextCursor !== '' && nextCursor === cursor) {
        throw new ArkmePluginError('dingtalk-archive-cursor-invalid', '结果分页异常，请刷新重试', true, 502)
      }
      return {
        items,
        ...(nextCursor !== '' ? { cursor: nextCursor } : {}),
        ...(Object.keys(selfSenderByScope).length > 0 ? { selfSenderByScope } : {}),
      }
    } catch (error) {
      throw this.sanitizeError(error)
    }
  }

  async messages(
    params: ArkmeDingTalkArchiveMessagesParams = {},
    signal?: AbortSignal,
  ): Promise<ArkmeDingTalkArchivePage<ArkmeDingTalkArchiveMessage>> {
    const session = await this.runtime.requireSession()
    const body: Record<string, unknown> = {
      owner_id: session.userId,
      include_uploading: params.includeUploading !== false,
    }
    const scope = params.scope?.trim() ?? ''
    const cid = params.cid?.trim() ?? ''
    if (cid !== '' && !HEX_SHA256.test(scope)) {
      throw new ArkmePluginError('dingtalk-archive-invalid-param', '请选择会话所属的钉钉来源', false, 400)
    }
    if (scope !== '') {
      if (!HEX_SHA256.test(scope)) throw new ArkmePluginError('dingtalk-archive-invalid-param', '来源标识无效', false, 400)
      body.scope = scope
    }
    if (cid !== '') {
      if (!HEX_SHA256.test(cid)) throw new ArkmePluginError('dingtalk-archive-invalid-param', '会话标识无效', false, 400)
      body.cid = cid
    }
    const q = params.q?.trim() ?? ''
    if (q !== '') body.q = q.slice(0, 200)
    const sender = params.sender?.trim() ?? ''
    if (sender !== '') body.sender = sender.slice(0, 200)
    if (params.from !== undefined && Number.isSafeInteger(params.from) && params.from > 0) body.from = params.from
    if (params.to !== undefined && Number.isSafeInteger(params.to) && params.to > 0) body.to = params.to
    if (params.hideNotifications === true) body.hide_notifications = true
    const cursor = params.cursor?.trim() ?? ''
    if (cursor !== '') body.cursor = cursor.slice(0, 1024)
    try {
      const raw = await this.runtime.authenticatedDataPost<Record<string, unknown>>(
        '/api/v1/import/dingtalk/messages',
        body,
        session,
        signal,
        {
          scope: this.runtime.requestScope(session.userId),
          lane: 'interactive-read',
          service: 'data',
          bypassCache: true,
          requestTimeoutMs: 18_000,
        },
      )
      const items = this.attachImagePreviewRefs(
        session.userId,
        (Array.isArray(raw.items) ? raw.items : [])
          .map(normalizeMessage)
          .filter((item): item is ArkmeDingTalkArchiveMessage => item !== undefined),
      )
      const nextCursor = stringValue(raw.cursor).trim()
      if (nextCursor !== '' && nextCursor === cursor) {
        throw new ArkmePluginError('dingtalk-archive-cursor-invalid', '结果分页异常，请刷新重试', true, 502)
      }
      return { items, ...(nextCursor !== '' ? { cursor: nextCursor } : {}) }
    } catch (error) {
      throw this.sanitizeError(error)
    }
  }

  async context(
    params: ArkmeDingTalkArchiveContextParams,
    signal?: AbortSignal,
  ): Promise<ArkmeDingTalkArchiveMessage[]> {
    const session = await this.runtime.requireSession()
    const scope = params.scope.trim()
    const cid = params.cid.trim()
    const around = params.around.trim()
    if (!HEX_SHA256.test(scope) || !HEX_SHA256.test(cid) || !HEX_SHA256.test(around)) {
      throw new ArkmePluginError('dingtalk-archive-invalid-param', '上下文定位参数无效', false, 400)
    }
    try {
      const raw = await this.runtime.authenticatedDataPost<Record<string, unknown>>(
        '/api/v1/import/dingtalk/messages',
        {
          owner_id: session.userId,
          scope,
          cid,
          around,
          include_uploading: params.includeUploading !== false,
        },
        session,
        signal,
        {
          scope: this.runtime.requestScope(session.userId),
          lane: 'interactive-read',
          service: 'data',
          bypassCache: true,
          requestTimeoutMs: 18_000,
        },
      )
      return this.attachImagePreviewRefs(
        session.userId,
        (Array.isArray(raw.items) ? raw.items : [])
          .map(normalizeMessage)
          .filter((item): item is ArkmeDingTalkArchiveMessage => item !== undefined && item.scope === scope && item.cid === cid),
      )
    } catch (error) {
      throw this.sanitizeError(error)
    }
  }

  async downloadChunk(
    sha256: string,
    offset: number,
    signal?: AbortSignal,
  ): Promise<ArkmeDingTalkArchiveDownloadChunkResult> {
    const session = await this.runtime.requireSession()
    const hash = sha256.trim()
    if (!HEX_SHA256.test(hash) || !Number.isSafeInteger(offset) || offset < 0 || offset % CHUNK_SIZE !== 0) {
      throw new ArkmePluginError('dingtalk-archive-invalid-param', '附件下载参数无效', false, 400)
    }
    try {
      const raw = await this.runtime.authenticatedDataPost<Record<string, unknown>>(
        '/api/v1/import/dingtalk/download',
        { owner_id: session.userId, sha256: hash, offset },
        session,
        signal,
        {
          scope: this.runtime.requestScope(session.userId),
          lane: 'interactive-read',
          service: 'data',
          bypassCache: true,
          requestTimeoutMs: 30_000,
        },
      )
      const nextOffset = intValue(raw.offset)
      const data = stringValue(raw.data)
      if (nextOffset <= offset || data === '') {
        throw new ArkmePluginError('dingtalk-archive-download-invalid', '附件数据不完整，未保存', true, 502)
      }
      return { offset: nextOffset, data }
    } catch (error) {
      throw this.sanitizeError(error)
    }
  }

  async boundStatus(bindingIds: string[], signal?: AbortSignal): Promise<ArkmeDingTalkBoundStatusItem[]> {
    const session = await this.runtime.requireSession()
    const normalized = Array.from(new Set(bindingIds.map(id => id.trim()).filter(Boolean))).sort()
    if (normalized.length === 0) return []
    try {
      const raw = await this.runtime.authenticatedDataPost<Record<string, unknown>>(
        '/api/v1/dingtalk-bound/status',
        { binding_ids: normalized },
        session,
        signal,
        {
          scope: this.runtime.requestScope(session.userId),
          lane: 'interactive-read',
          service: 'data',
          bypassCache: true,
          requestTimeoutMs: 10_000,
        },
      )
      return normalizeBoundStatusList(raw)
    } catch (error) {
      throw this.sanitizeError(error)
    }
  }

  async boundListBySession(chatSessionUid: string, signal?: AbortSignal): Promise<ArkmeDingTalkBoundStatusItem[]> {
    const session = await this.runtime.requireSession()
    const trimmed = chatSessionUid.trim()
    if (trimmed === '') return []
    try {
      const raw = await this.runtime.authenticatedDataPost<Record<string, unknown>>(
        '/api/v1/dingtalk-bound/list-by-session',
        { chat_session_uid: trimmed },
        session,
        signal,
        {
          scope: this.runtime.requestScope(session.userId),
          lane: 'interactive-read',
          service: 'data',
          bypassCache: true,
          requestTimeoutMs: 10_000,
        },
      )
      return normalizeBoundStatusList(raw)
    } catch (error) {
      throw this.sanitizeError(error)
    }
  }

  async boundListBySpeaker(speakerId: string, signal?: AbortSignal): Promise<ArkmeDingTalkBoundStatusItem[]> {
    const session = await this.runtime.requireSession()
    const trimmed = speakerId.trim()
    if (trimmed === '') return []
    try {
      const raw = await this.runtime.authenticatedDataPost<Record<string, unknown>>(
        '/api/v1/dingtalk-bound/list-by-speaker',
        { speaker_id: trimmed },
        session,
        signal,
        {
          scope: this.runtime.requestScope(session.userId),
          lane: 'interactive-read',
          service: 'data',
          bypassCache: true,
          requestTimeoutMs: 10_000,
        },
      )
      return normalizeBoundStatusList(raw)
    } catch (error) {
      throw this.sanitizeError(error)
    }
  }

  async boundMessages(
    params: { bindingId: string; q?: string; from?: number; to?: number; cursor?: string; limit?: number },
    signal?: AbortSignal,
  ): Promise<ArkmeDingTalkBoundMessagesPage> {
    const session = await this.runtime.requireSession()
    const bindingId = params.bindingId.trim()
    if (bindingId === '') {
      throw new ArkmePluginError('dingtalk-archive-invalid-param', '关联标识无效', false, 400)
    }
    const body: Record<string, unknown> = {
      binding_id: bindingId,
      limit: Math.max(1, Math.min(200, Math.trunc(params.limit ?? 50))),
    }
    const q = params.q?.trim() ?? ''
    if (q !== '') body.q = q.slice(0, 200)
    if (params.from !== undefined && Number.isSafeInteger(params.from) && params.from > 0) body.from = params.from
    if (params.to !== undefined && Number.isSafeInteger(params.to) && params.to > 0) body.to = params.to
    const cursor = params.cursor?.trim() ?? ''
    if (cursor.length > 1024) {
      throw new ArkmePluginError('dingtalk-archive-invalid-param', '分页游标无效', false, 400)
    }
    const sentCursor = cursor
    if (sentCursor !== '') body.cursor = sentCursor
    try {
      const raw = await this.runtime.authenticatedDataPost<Record<string, unknown>>(
        '/api/v1/dingtalk-bound/messages',
        body,
        session,
        signal,
        {
          scope: this.runtime.requestScope(session.userId),
          lane: 'interactive-read',
          service: 'data',
          bypassCache: true,
          requestTimeoutMs: 18_000,
        },
      )
      const nextCursor = stringValue(raw.cursor).trim()
      if (nextCursor !== '' && nextCursor === sentCursor) {
        throw new ArkmePluginError('dingtalk-archive-cursor-invalid', '结果分页异常，请刷新重试', true, 502)
      }
      const binding = normalizeBoundStatusItem(raw.binding)
      const items = (Array.isArray(raw.items) ? raw.items : [])
        .map(normalizeBoundMessage)
        .filter((item): item is ArkmeDingTalkBoundMessageItem => item !== undefined)
      return {
        ...(binding ? { binding } : {}),
        items,
        ...(nextCursor !== '' ? { cursor: nextCursor } : {}),
      }
    } catch (error) {
      throw this.sanitizeError(error)
    }
  }

  async boundPeerAction(
    bindingId: string,
    action: ArkmeDingTalkPeerAction,
    signal?: AbortSignal,
  ): Promise<ArkmeDingTalkBoundStatusItem> {
    const session = await this.runtime.requireSession()
    const trimmed = bindingId.trim()
    if (trimmed === '' || !['hide', 'unhide', 'report_wrong_person'].includes(action)) {
      throw new ArkmePluginError('dingtalk-archive-invalid-param', '操作参数无效', false, 400)
    }
    try {
      const raw = await this.runtime.authenticatedDataPost<Record<string, unknown>>(
        '/api/v1/dingtalk-bound/peer-action',
        { binding_id: trimmed, action },
        session,
        signal,
        {
          scope: this.runtime.requestScope(session.userId),
          lane: 'interactive-read',
          service: 'data',
          bypassCache: true,
          requestTimeoutMs: 12_000,
        },
      )
      const updated = normalizeBoundStatusItem(raw.binding) ?? normalizeBoundStatusItem(raw)
      if (!updated) {
        throw new ArkmePluginError('dingtalk-archive-request-failed', '操作状态返回无效', true, 502)
      }
      return updated
    } catch (error) {
      throw this.sanitizeError(error)
    }
  }

  async boundUpgrade(
    bindingId: string,
    counterpartUserId: number,
    signal?: AbortSignal,
  ): Promise<ArkmeDingTalkBoundStatusItem> {
    const session = await this.runtime.requireSession()
    const trimmed = bindingId.trim()
    if (trimmed === '' || !Number.isSafeInteger(counterpartUserId) || counterpartUserId <= 0) {
      throw new ArkmePluginError('dingtalk-archive-invalid-param', '升级参数无效', false, 400)
    }
    try {
      const raw = await this.runtime.authenticatedDataPost<Record<string, unknown>>(
        '/api/v1/import/dingtalk/bind-upgrade',
        { owner_id: session.userId, binding_id: trimmed, counterpart_user_id: counterpartUserId },
        session,
        signal,
        {
          scope: this.runtime.requestScope(session.userId),
          lane: 'interactive-read',
          service: 'data',
          bypassCache: true,
          requestTimeoutMs: 18_000,
        },
      )
      const updated = normalizeBoundStatusItem(raw.binding) ?? normalizeBoundStatusItem(raw)
      if (!updated) {
        throw new ArkmePluginError('dingtalk-archive-request-failed', '升级结果无效', true, 502)
      }
      return updated
    } catch (error) {
      throw this.sanitizeError(error)
    }
  }

  async boundUnbind(bindingId: string, signal?: AbortSignal): Promise<void> {
    const session = await this.runtime.requireSession()
    const trimmed = bindingId.trim()
    if (trimmed === '') {
      throw new ArkmePluginError('dingtalk-archive-invalid-param', '关联标识无效', false, 400)
    }
    try {
      await this.runtime.authenticatedDataPost<Record<string, unknown>>(
        '/api/v1/import/dingtalk/bind-unbind',
        { owner_id: session.userId, binding_id: trimmed },
        session,
        signal,
        {
          scope: this.runtime.requestScope(session.userId),
          lane: 'interactive-read',
          service: 'data',
          bypassCache: true,
          requestTimeoutMs: 12_000,
        },
      )
    } catch (error) {
      throw this.sanitizeError(error)
    }
  }

  async history(
    params: { cursor?: string } = {},
    signal?: AbortSignal,
  ): Promise<ArkmeDingTalkArchivePage<ArkmeDingTalkArchiveBatch>> {
    const session = await this.runtime.requireSession()
    const body: Record<string, unknown> = { owner_id: session.userId }
    const cursor = params.cursor?.trim() ?? ''
    if (cursor !== '') body.cursor = cursor.slice(0, 1024)
    try {
      const raw = await this.runtime.authenticatedDataPost<Record<string, unknown>>(
        '/api/v1/import/dingtalk/history',
        body,
        session,
        signal,
        {
          scope: this.runtime.requestScope(session.userId),
          lane: 'interactive-read',
          service: 'data',
          bypassCache: true,
          requestTimeoutMs: 18_000,
        },
      )
      const items = (Array.isArray(raw.items) ? raw.items : [])
        .map(normalizeBatch)
        .filter((item): item is ArkmeDingTalkArchiveBatch => item !== undefined)
      const nextCursor = stringValue(raw.cursor).trim()
      return { items, ...(nextCursor !== '' ? { cursor: nextCursor } : {}) }
    } catch (error) {
      throw this.sanitizeError(error)
    }
  }

  async rollbackPreview(
    batchId: string,
    signal?: AbortSignal,
  ): Promise<Record<string, unknown>> {
    const session = await this.runtime.requireSession()
    const id = batchId.trim()
    if (id === '' || id.length > 128) {
      throw new ArkmePluginError('dingtalk-archive-invalid-param', '批次标识无效', false, 400)
    }
    try {
      return await this.runtime.authenticatedDataPost<Record<string, unknown>>(
        '/api/v1/import/dingtalk/rollback/preview',
        { owner_id: session.userId, batch_id: id },
        session,
        signal,
        {
          scope: this.runtime.requestScope(session.userId),
          lane: 'interactive-read',
          service: 'data',
          bypassCache: true,
          requestTimeoutMs: 25_000,
        },
      )
    } catch (error) {
      throw this.sanitizeError(error)
    }
  }

  async rollbackExecute(
    batchId: string,
    token: string,
    signal?: AbortSignal,
  ): Promise<Record<string, unknown>> {
    const session = await this.runtime.requireSession()
    const id = batchId.trim()
    const tok = token.trim()
    if (id === '' || id.length > 128 || tok === '' || tok.length > 512) {
      throw new ArkmePluginError('dingtalk-archive-invalid-param', '撤回令牌或批次标识无效', false, 400)
    }
    try {
      return await this.runtime.authenticatedDataPost<Record<string, unknown>>(
        '/api/v1/import/dingtalk/rollback',
        { owner_id: session.userId, batch_id: id, token: tok },
        session,
        signal,
        {
          scope: this.runtime.requestScope(session.userId),
          lane: 'interactive-read',
          service: 'data',
          bypassCache: true,
          requestTimeoutMs: 30_000,
        },
      )
    } catch (error) {
      throw this.sanitizeError(error)
    }
  }

  async postImportEndpoint<T>(
    pathName: string,
    body: Record<string, unknown>,
    signal?: AbortSignal,
  ): Promise<T> {
    if (!pathName.startsWith('/api/v1/import/')) {
      throw new ArkmePluginError('dingtalk-archive-invalid-param', '非法的导入接口路径', false, 400)
    }
    const session = await this.runtime.requireSession()
    return await this.runtime.authenticatedDataPost<T>(
      pathName,
      body,
      session,
      signal,
      {
        scope: this.runtime.requestScope(session.userId),
        lane: 'interactive-read',
        service: 'data',
        bypassCache: true,
        requestTimeoutMs: 30_000,
      },
    )
  }

  private sanitizeError(error: unknown): Error {
    if (error instanceof Error && error.name === 'AbortError') return error
    const code = extractArchiveErrorCode(error)
    switch (code) {
      case 'binding_revoked':
        return new ArkmePluginError('dingtalk-archive-revoked', '该钉钉聊天记录关联已撤销', false, 403)
      case 'forbidden':
        return new ArkmePluginError('dingtalk-archive-forbidden', '暂无权查看该钉钉关联记录', false, 403)
      case 'archive_disabled':
        return new ArkmePluginError('dingtalk-archive-disabled', '钉钉私人归档暂未开放', false, 403)
      case 'archive_busy':
        return new ArkmePluginError('dingtalk-archive-busy', '归档正在处理中，请稍后重试', true, 503)
      case 'stale_preview':
        return new ArkmePluginError('dingtalk-archive-stale', '归档列表已变化，请从头刷新后继续查阅', true, 409)
      case 'key_mismatch':
        return new ArkmePluginError('dingtalk-archive-key-mismatch', '归档服务密钥已变更，请联系管理员恢复原密钥', false, 500)
      case 'unavailable':
        return new ArkmePluginError('dingtalk-archive-unavailable', '所选记录或原件已不可用，请刷新', false, 404)
      case 'invalid_request':
        return new ArkmePluginError('dingtalk-archive-invalid-param', '查询条件不符合要求，请重新核对', false, 400)
    }
    if (error instanceof ArkmePluginError) {
      if (error.code === 'read-account-changed' || error.code === 'login-context-changed' || error.code === 'not-authenticated') {
        return error
      }
      return new ArkmePluginError(
        error.code.startsWith('dingtalk-archive-') ? error.code : 'dingtalk-archive-request-failed',
        error.code.startsWith('dingtalk-archive-') ? error.message : '暂时无法加载钉钉归档，请稍后重试',
        error.retryable,
        error.httpStatus,
      )
    }
    return new ArkmePluginError('dingtalk-archive-request-failed', '暂时无法加载钉钉归档，请稍后重试', true, 502)
  }
}

function sanitizeBoundMiniAppPath(raw: string): string {
  const trimmed = raw.trim()
  if (trimmed === '' || trimmed.length > 256 || /[\u0000-\u001F\u007F]/.test(trimmed)) {
    return ''
  }
  let current = trimmed
  const variants = [current]
  for (let i = 0; i < 3; i++) {
    try {
      const decoded = decodeURIComponent(current)
      if (decoded === current) break
      current = decoded
      variants.push(current)
    } catch {
      return ''
    }
  }
  if (current.includes('%')) return ''
  for (const candidate of variants) {
    if (
      !candidate.startsWith('/') ||
      candidate.startsWith('//') ||
      candidate.includes('..') ||
      candidate.includes('\\') ||
      candidate.includes(':') ||
      /[\u0000-\u001F\u007F]/.test(candidate)
    ) {
      return ''
    }
  }
  return trimmed
}

export function parseDingTalkBindNotice(payload: unknown, depth = 0): ArkmeDingTalkBindNotice | undefined {
  if (depth > 4) return undefined
  let candidate: unknown = payload
  if (typeof candidate === 'string') {
    try { candidate = JSON.parse(candidate) } catch { return undefined }
  }
  const row = objectValue(candidate)
  if (Object.keys(row).length === 0) return undefined
  const renderKind = stringValue(row.render_kind ?? row.renderKind).trim()
  if (renderKind === 'dingtalk_chat_bound' || renderKind === 'dingtalk_chat_bind_rejected') {
    const schemaVersion = intValue(row.schema_version ?? row.schemaVersion)
    const bindingId = stringValue(row.binding_id ?? row.bindingId).trim()
    if (schemaVersion !== 1 || bindingId === '' || bindingId.length > 128) return undefined
    return {
      kind: renderKind === 'dingtalk_chat_bound' ? 'bound' : 'rejected',
      bindingId,
      authVersion: intValue(row.auth_version ?? row.authVersion),
      ownerUserId: intValue(row.owner_user_id ?? row.ownerUserId),
      counterpartUserId: intValue(row.counterpart_user_id ?? row.counterpartUserId),
      messageCount: intValue(row.message_count ?? row.messageCount),
      earliestAt: intValue(row.earliest_at ?? row.earliestAt),
      latestAt: intValue(row.latest_at ?? row.latestAt),
      miniAppPath: sanitizeBoundMiniAppPath(stringValue(row.miniapp_path ?? row.miniAppPath)),
      reason: stringValue(row.reason).trim(),
    }
  }
  for (const key of ['render_content_payload', 'content_payload', 'contentPayload', 'record_payload', 'extra']) {
    if (row[key] !== undefined) {
      const nested = parseDingTalkBindNotice(row[key], depth + 1)
      if (nested) return nested
    }
  }
  return undefined
}

function normalizeBoundStatusItem(raw: unknown): ArkmeDingTalkBoundStatusItem | undefined {
  const row = objectValue(raw)
  const bindingId = stringValue(row.binding_id ?? row.bindingId ?? row.id).trim()
  if (bindingId === '') return undefined
  const targetKind = stringValue(row.target_kind ?? row.targetKind) === 'manual_speaker' ? 'manual_speaker' : 'private_chat'
  const rawStatus = stringValue(row.status).trim()
  const status = rawStatus === '' ? 'unknown_revoked' : rawStatus
  const isActive = status === 'active'
  const canView = typeof row.can_view === 'boolean'
    ? row.can_view
    : typeof row.canView === 'boolean'
      ? row.canView
      : isActive
  const isOwner = row.is_owner === true || row.isOwner === true
  const targetDisplayName = stringValue(row.target_speaker_name ?? row.targetSpeakerName ?? row.target_display_name ?? row.targetDisplayName).trim()
  const dingtalkChatName = stringValue(row.dingtalk_chat_name ?? row.dingtalkChatName ?? row.peer_sender_name ?? row.peerSenderName ?? row.target_speaker_name ?? row.chat_name).trim()
  return {
    bindingId,
    targetKind,
    status,
    isActive,
    peerHidden: row.peer_hidden === true || row.peerHidden === true,
    canView,
    isOwner,
    ownerUserId: intValue(row.owner_user_id ?? row.ownerUserId ?? row.owner),
    counterpartUserId: intValue(row.counterpart_user_id ?? row.counterpartUserId),
    targetDisplayName,
    dingtalkChatName,
    authVersion: intValue(row.auth_version ?? row.authVersion),
    messageCount: intValue(row.message_count ?? row.messageCount),
    earliestAt: intValue(row.earliest_at ?? row.earliestAt),
    latestAt: intValue(row.latest_at ?? row.latestAt),
    noticeState: stringValue(row.notice_state ?? row.noticeState).trim(),
    upgradeReady: row.upgrade_ready === true || row.upgradeReady === true,
    upgradeCounterpartUserId: intValue(row.linked_user_id ?? row.linkedUserId ?? row.upgrade_counterpart_user_id ?? row.upgradeCounterpartUserId),
    upgradeCounterpartName: stringValue(row.upgrade_counterpart_name ?? row.upgradeCounterpartName ?? row.target_speaker_name).trim(),
  }
}

function normalizeBoundStatusList(raw: Record<string, unknown>): ArkmeDingTalkBoundStatusItem[] {
  const list = Array.isArray(raw.items) ? raw.items : []
  return list
    .map(normalizeBoundStatusItem)
    .filter((item): item is ArkmeDingTalkBoundStatusItem => item !== undefined)
}

function normalizeBoundMessage(raw: unknown): ArkmeDingTalkBoundMessageItem | undefined {
  const row = objectValue(raw)
  const mid = stringValue(row.mid).trim()
  if (mid === '') return undefined
  const rawSide = stringValue(row.sender_side ?? row.senderSide).trim()
  const senderSide = rawSide === 'self' || rawSide === 'peer' ? rawSide : 'neutral'
  const filesAvailable = row.files_available === true
  const filesPending = !filesAvailable && row.files_pending === true
  const assets = Array.isArray(row.assets) ? row.assets : []
  const attachments: ArkmeDingTalkBoundAttachment[] = assets.map(entry => {
    const a = objectValue(entry)
    const sha256 = stringValue(a.sha256).trim()
    const gap = stringValue(a.gap).trim()
    const available = filesAvailable && gap === '' && HEX_SHA256.test(sha256)
    const pending = !available && filesPending && gap === '' && HEX_SHA256.test(sha256)
    const reason = gap !== '' ? '来源未提供可用原件' : pending ? '原件待核验完成后可下载' : !available ? '该批次未包含原件' : undefined
    return {
      sha256,
      size: intValue(a.size),
      name: stringValue(a.name).trim() || '附件',
      gap,
      available,
      pending,
      ...(reason ? { reason } : {}),
    }
  })
  const replyTo = stringValue(row.reply_to ?? row.replyTo).trim()
  return {
    mid,
    sentAt: intValue(row.sent_at ?? row.sentAt),
    typ: stringValue(row.typ).trim() || 'text',
    sender: stringValue(row.sender).trim() || '成员',
    senderSide,
    text: stringValue(row.text),
    display: stringValue(row.display).trim() || 'text',
    ...(replyTo !== '' ? { replyTo } : {}),
    forwardCount: intValue(row.forward_count ?? row.forwardCount),
    filesAvailable,
    filesPending,
    attachments,
  }
}
