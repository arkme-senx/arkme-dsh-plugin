// PARITY_SPEC: docs/feature-parity/miniapp-chat-import-privacy.md
// Host-side chat-import bridge for 钉钉聊天记录导入 & 微信聊天记录导入 MiniApps.
// Strict action whitelist + opaque media ref rewriting into session-bound _media/archive_<token>.

import {
  DINGTALK_IMAGE_PREVIEW_MAX_BYTES,
  type ArkmeDingTalkArchiveBatch,
  type ArkmeDingTalkArchiveChat,
  type ArkmeDingTalkArchiveChatsParams,
  type ArkmeDingTalkArchiveContextParams,
  type ArkmeDingTalkArchiveMessage,
  type ArkmeDingTalkArchiveMessagesParams,
  type ArkmeDingTalkArchivePage,
  type ArkmeDingTalkArchiveSummary,
} from '../dingtalk-archive-contract.js'
import type {
  ArkmeWechatQueryInput,
  ArkmeWechatQueryResult,
} from '../wechat-import-contract.js'
import {
  DesktopImportJobManager,
  type DesktopImportPreflightResult,
} from './desktop-import-job-manager.js'

export interface DesktopMiniAppArchiveMediaPayload {
  data: Buffer
  mimeType: string
  filename?: string
}

export interface DesktopMiniAppImportJobProgress {
  jobId: string
  source: 'dingtalk' | 'wechat'
  state: 'idle' | 'scanning' | 'ready' | 'uploading' | 'verifying' | 'paused' | 'completed' | 'failed' | 'canceled'
  batchId?: string
  directoryLabel?: string
  cutoff?: string
  gaps?: number
  selectedChats?: number
  totalMessages: number
  uploadedMessages: number
  verifiedMessages: number
  totalFiles: number
  uploadedFiles: number
  verifiedFiles: number
  totalBytes: number
  uploadedBytes: number
  errorCode?: string
  errorMessage?: string
  updatedAt: number
}

export interface DesktopMiniAppChatArchiveBridge {
  queryDingtalkArchive(
    action: string,
    params: Record<string, unknown>,
    registerMediaRef: (opaqueRef: string, filename?: string) => string | undefined,
    signal?: AbortSignal,
  ): Promise<Record<string, unknown>>
  manageDingtalkArchive(
    action: string,
    params: Record<string, unknown>,
    signal?: AbortSignal,
  ): Promise<Record<string, unknown>>
  queryWechatImport(
    action: string,
    params: Record<string, unknown>,
    registerMediaRef: (opaqueRef: string, filename?: string) => string | undefined,
    signal?: AbortSignal,
  ): Promise<Record<string, unknown>>
  manageWechatImport(
    action: string,
    params: Record<string, unknown>,
    signal?: AbortSignal,
  ): Promise<Record<string, unknown>>
  readArchiveMedia(opaqueRef: string, signal?: AbortSignal): Promise<DesktopMiniAppArchiveMediaPayload | null>
  openBoundChat?(conversationRef: string, signal?: AbortSignal): Promise<Record<string, unknown>>
  pickImportDirectory?(source: 'dingtalk'): Promise<DesktopImportPreflightResult | null>
  pickImportPackage?(source: 'wechat'): Promise<DesktopImportPreflightResult | null>
  startImportJob?(params: {
    source: 'dingtalk' | 'wechat'
    jobId: string
    selectedChatIds?: string[]
    includeFiles?: boolean
  }): Promise<DesktopMiniAppImportJobProgress>
  pauseImportJob?(jobId: string): Promise<DesktopMiniAppImportJobProgress>
  resumeImportJob?(jobId: string): Promise<DesktopMiniAppImportJobProgress>
  cancelImportJob?(jobId: string): Promise<void>
  listImportJobs?(source: 'dingtalk' | 'wechat'): Promise<DesktopMiniAppImportJobProgress[]>
  abortAllImportJobsForAccountSwitch?(): void
}

export interface DesktopChatArchiveServicePorts {
  dingTalkArchiveSummary(signal?: AbortSignal): Promise<ArkmeDingTalkArchiveSummary>
  dingTalkArchiveChats(params?: ArkmeDingTalkArchiveChatsParams, signal?: AbortSignal): Promise<ArkmeDingTalkArchivePage<ArkmeDingTalkArchiveChat>>
  dingTalkArchiveMessages(params?: ArkmeDingTalkArchiveMessagesParams, signal?: AbortSignal): Promise<ArkmeDingTalkArchivePage<ArkmeDingTalkArchiveMessage>>
  dingTalkArchiveContext(params: ArkmeDingTalkArchiveContextParams, signal?: AbortSignal): Promise<ArkmeDingTalkArchiveMessage[]>
  dingTalkArchiveHistory(params?: { cursor?: string }, signal?: AbortSignal): Promise<ArkmeDingTalkArchivePage<ArkmeDingTalkArchiveBatch>>
  dingTalkArchiveRollbackPreview(batchId: string, signal?: AbortSignal): Promise<Record<string, unknown>>
  dingTalkArchiveRollbackExecute(batchId: string, token: string, signal?: AbortSignal): Promise<Record<string, unknown>>
  wechatQuery(input: ArkmeWechatQueryInput, signal?: AbortSignal): Promise<ArkmeWechatQueryResult>
  wechatImportBatches(signal?: AbortSignal): Promise<Record<string, unknown>>
  wechatDeleteImportBatch(batchId: string, signal?: AbortSignal): Promise<Record<string, unknown>>
  readImage(imageRef: string, options?: { maxBytes?: number; signal?: AbortSignal }): Promise<{ data: Uint8Array; mediaType: string }>
  chatImportDataPost?<T>(pathName: string, body: Record<string, unknown>, signal?: AbortSignal): Promise<T>
  accountScope?: {
    readyAccountUserId?: () => number | undefined
    current?: () => string | undefined
  }
}

function asStr(v: unknown): string {
  return typeof v === 'string' ? v.trim() : ''
}

function asBool(v: unknown): boolean | undefined {
  return typeof v === 'boolean' ? v : undefined
}

function asPosInt(v: unknown): number | undefined {
  return typeof v === 'number' && Number.isSafeInteger(v) && v > 0 ? v : undefined
}

function rewriteDingtalkMessageForBridge(
  msg: ArkmeDingTalkArchiveMessage,
  registerMediaRef: (opaqueRef: string, filename?: string) => string | undefined,
): Record<string, unknown> {
  return {
    scope: msg.scope,
    cid: msg.cid,
    mid: msg.mid,
    chat: msg.chat,
    kind: msg.kind,
    sent_at: msg.sentAt,
    typ: msg.typ,
    sender: msg.sender,
    ...(msg.senderKey ? { sender_key: msg.senderKey } : {}),
    text: msg.text,
    display: msg.display,
    ...(msg.replyTo ? { reply_to: msg.replyTo } : {}),
    ...(msg.thread ? { thread: msg.thread } : {}),
    ...(msg.forwardCount !== undefined ? { forward_count: msg.forwardCount } : {}),
    files_available: msg.filesAvailable,
    files_pending: msg.filesPending,
    attachments: msg.attachments.map((att) => {
      const proxyUrl = att.previewMediaRef ? registerMediaRef(att.previewMediaRef, att.name) : undefined
      return {
        sha256: att.sha256,
        size: att.size,
        name: att.name,
        ...(att.gap ? { gap: att.gap } : {}),
        available: att.available,
        pending: att.pending,
        ...(att.reason ? { reason: att.reason } : {}),
        ...(proxyUrl ? { preview_url: proxyUrl, media_handle: proxyUrl } : {}),
      }
    }),
  }
}

export function createDesktopChatArchiveBridge(
  ports: DesktopChatArchiveServicePorts,
  options: {
    currentUserId?: () => number | undefined
    onImportProgress?: (progress: DesktopMiniAppImportJobProgress) => void
    pickDirectoryPath?: (prompt: string) => Promise<string | null>
    pickPackagePath?: (prompt: string) => Promise<string | null>
  } = {},
): DesktopMiniAppChatArchiveBridge {
  const resolveUserId = (): number | undefined => {
    if (options.currentUserId) return options.currentUserId()
    const readyUid = ports.accountScope?.readyAccountUserId?.()
    if (typeof readyUid === 'number' && Number.isSafeInteger(readyUid) && readyUid > 0) return readyUid
    const raw = ports.accountScope?.current?.()
    if (!raw) return undefined
    const colon = raw.lastIndexOf(':')
    const parsed = Number(colon >= 0 ? raw.slice(colon + 1) : raw)
    return Number.isSafeInteger(parsed) && parsed > 0 ? parsed : undefined
  }
  const importJobs = ports.chatImportDataPost
    ? new DesktopImportJobManager({
        currentUserId: resolveUserId,
        authenticatedDataPost: async <T>(pathName: string, body: Record<string, unknown>, signal?: AbortSignal) =>
          await ports.chatImportDataPost!<T>(pathName, body, signal),
        ...(options.pickDirectoryPath ? { pickDirectoryPath: options.pickDirectoryPath } : {}),
        ...(options.pickPackagePath ? { pickPackagePath: options.pickPackagePath } : {}),
        ...(options.onImportProgress ? { onProgress: options.onImportProgress } : {}),
      })
    : undefined

  return {
    async queryDingtalkArchive(action, params, registerMediaRef, signal) {
      switch (action) {
        case 'summary': {
          const s = await ports.dingTalkArchiveSummary(signal)
          return {
            state: s.state,
            has_archive: s.hasArchive,
            server_time: s.serverTime,
            active_batches: s.activeBatches,
            completed_batches: s.completedBatches,
            deleting_batches: s.deletingBatches,
            ...(s.latestCompletedAt !== undefined ? { latest_completed_at: s.latestCompletedAt } : {}),
            ...(s.latestCutoff !== undefined ? { latest_cutoff: s.latestCutoff } : {}),
            completed_messages: s.completedMessages,
            completed_messages_exact: s.completedMessagesExact,
            uploading_received: s.uploadingReceived,
            uploading_total: s.uploadingTotal,
            uploading_added: s.uploadingAdded,
            can_read_progressive: s.canReadProgressive,
          }
        }
        case 'chats': {
          const kindRaw = asStr(params.kind)
          const kind = kindRaw === 'direct' || kindRaw === 'group' || kindRaw === 'unknown' ? kindRaw : undefined
          const page = await ports.dingTalkArchiveChats(
            {
              ...(asStr(params.q) ? { q: asStr(params.q) } : {}),
              ...(kind ? { kind } : {}),
              includeUploading: asBool(params.include_uploading) ?? false,
              ...(asStr(params.cursor) ? { cursor: asStr(params.cursor) } : {}),
            },
            signal,
          )
          return {
            items: page.items,
            ...(page.cursor ? { cursor: page.cursor } : {}),
            ...(page.selfSenderByScope ? { self_sender_by_scope: page.selfSenderByScope } : {}),
          }
        }
        case 'messages': {
          const around = asStr(params.around)
          const scope = asStr(params.scope)
          const cid = asStr(params.cid)
          if (around && scope && cid) {
            const items = await ports.dingTalkArchiveContext(
              {
                scope,
                cid,
                around,
                includeUploading: asBool(params.include_uploading) ?? false,
              },
              signal,
            )
            return { items: items.map((m) => rewriteDingtalkMessageForBridge(m, registerMediaRef)) }
          }
          const page = await ports.dingTalkArchiveMessages(
            {
              ...(scope ? { scope } : {}),
              ...(cid ? { cid } : {}),
              ...(asStr(params.q) ? { q: asStr(params.q) } : {}),
              ...(asBool(params.hide_notifications) ? { hideNotifications: true } : {}),
              includeUploading: asBool(params.include_uploading) ?? false,
              ...(asStr(params.cursor) ? { cursor: asStr(params.cursor) } : {}),
            },
            signal,
          )
          return {
            items: page.items.map((m) => rewriteDingtalkMessageForBridge(m, registerMediaRef)),
            ...(page.cursor ? { cursor: page.cursor } : {}),
          }
        }
        case 'history': {
          const page = await ports.dingTalkArchiveHistory(
            asStr(params.cursor) ? { cursor: asStr(params.cursor) } : {},
            signal,
          )
          return {
            items: page.items,
            ...(page.cursor ? { cursor: page.cursor } : {}),
          }
        }
        default:
          throw new Error(`Unsupported dingtalkArchive.query action: ${action}`)
      }
    },

    async manageDingtalkArchive(action, params, signal) {
      switch (action) {
        case 'preview': {
          const batchId = asStr(params.batch_id)
          if (!batchId) throw new Error('batch_id is required')
          return await ports.dingTalkArchiveRollbackPreview(batchId, signal)
        }
        case 'rollback': {
          const batchId = asStr(params.batch_id)
          const token = asStr(params.token)
          if (!batchId || !token) throw new Error('batch_id and token are required')
          return await ports.dingTalkArchiveRollbackExecute(batchId, token, signal)
        }
        default:
          throw new Error(`Unsupported dingtalkArchive.manage action: ${action}`)
      }
    },

    async queryWechatImport(action, params, registerMediaRef, signal) {
      const rewriteMediaFields = (obj: Record<string, unknown>): Record<string, unknown> => {
        const out: Record<string, unknown> = { ...obj }
        for (const [refKey, targetKey] of [
          ['avatarRef', 'avatar_url'],
          ['senderAvatarRef', 'sender_avatar_url'],
          ['imageRef', 'image_url'],
          ['mediaRef', 'media_url'],
        ] as const) {
          const refVal = asStr(out[refKey])
          if (refVal) {
            const url = registerMediaRef(refVal)
            if (url) {
              out[targetKey] = url
              if (refKey === 'imageRef' || refKey === 'mediaRef') out.media_handle = url
            }
          }
        }
        return out
      }

      switch (action) {
        case 'conversations': {
          const pageSize = Math.min(200, Math.max(1, asPosInt(params.page_size) ?? 50))
          const cursor = asStr(params.cursor)
          const keyword = asStr(params.keyword).toLowerCase()
          const isGroupFilter = asBool(params.is_group)
          if (!keyword && isGroupFilter === undefined) {
            const res = (await ports.wechatQuery(
              { op: 'conversations', limit: pageSize, ...(cursor ? { cursor } : {}), includeBound: true },
              signal,
            )) as unknown as { conversations?: Array<Record<string, unknown>>; hasMore?: boolean; nextCursor?: string; total?: number }
            const list = (res.conversations ?? []).map(rewriteMediaFields)
            return {
              items: list,
              total: typeof res.total === 'number' ? res.total : list.length,
              has_more: Boolean(res.hasMore),
              ...(res.nextCursor ? { next_cursor: res.nextCursor } : {}),
            }
          }
          // Bounded multi-page scan aligned on whole upstream page boundaries so next_cursor never skips matched rows.
          const matched: Array<Record<string, unknown>> = []
          let scanCursor = cursor
          let upstreamHasMore = false
          let truncated = false
          const scanLimit = Math.min(200, Math.max(pageSize, 50))
          for (let pageIdx = 0; pageIdx < 15; pageIdx += 1) {
            const res = (await ports.wechatQuery(
              { op: 'conversations', limit: scanLimit, ...(scanCursor ? { cursor: scanCursor } : {}), includeBound: true },
              signal,
            )) as unknown as { conversations?: Array<Record<string, unknown>>; hasMore?: boolean; nextCursor?: string }
            const raw = res.conversations ?? []
            for (const c of raw) {
              if (isGroupFilter !== undefined && Boolean(c.isGroup ?? c.is_group) !== isGroupFilter) continue
              if (keyword) {
                const hay = `${asStr(c.name)} ${asStr(c.remark)} ${asStr(c.nickname)}`.toLowerCase()
                if (!hay.includes(keyword)) continue
              }
              matched.push(c)
            }
            upstreamHasMore = Boolean(res.hasMore && res.nextCursor)
            scanCursor = res.nextCursor ?? ''
            if (!upstreamHasMore || matched.length >= pageSize || raw.length === 0) {
              break
            }
            if (pageIdx === 14) {
              truncated = true
            }
          }
          const finalItems = matched.map(rewriteMediaFields)
          return {
            items: finalItems,
            total: finalItems.length,
            has_more: upstreamHasMore,
            ...(upstreamHasMore && scanCursor ? { next_cursor: scanCursor } : {}),
            ...(truncated ? { truncated: true } : {}),
          }
        }
        case 'messages': {
          const conversationRef = asStr(params.conversation_ref)
          if (!conversationRef) throw new Error('conversation_ref is required')
          const pageSize = Math.min(100, asPosInt(params.page_size) ?? 50)
          const kw = asStr(params.keyword).toLowerCase()
          const msgType = asStr(params.message_type)
          if (!kw) {
            const res = (await ports.wechatQuery(
              {
                op: 'messages',
                conversationRef,
                limit: pageSize,
                ...(asStr(params.cursor) ? { cursor: asStr(params.cursor) } : {}),
                ...(msgType ? { messageType: msgType as never } : {}),
              },
              signal,
            )) as unknown as { messages?: Array<Record<string, unknown>>; hasMore?: boolean; nextCursor?: string }
            return {
              items: (res.messages ?? []).map(rewriteMediaFields),
              has_more: Boolean(res.hasMore),
              ...(res.nextCursor ? { next_cursor: res.nextCursor } : {}),
            }
          }
          // Bounded multi-page scan aligned on whole upstream page boundaries so next_cursor never skips matched rows
          // and page size never degrades to limit=1 when matched.length approaches pageSize.
          const matched: Array<Record<string, unknown>> = []
          let scanCursor = asStr(params.cursor)
          let upstreamHasMore = false
          let truncated = false
          const scanLimit = Math.min(100, Math.max(pageSize, 50))
          for (let pageIdx = 0; pageIdx < 10; pageIdx += 1) {
            const res = (await ports.wechatQuery(
              {
                op: 'messages',
                conversationRef,
                limit: scanLimit,
                ...(scanCursor ? { cursor: scanCursor } : {}),
                ...(msgType ? { messageType: msgType as never } : {}),
              },
              signal,
            )) as unknown as { messages?: Array<Record<string, unknown>>; hasMore?: boolean; nextCursor?: string }
            const raw = res.messages ?? []
            for (const m of raw) {
              if (asStr(m.content).toLowerCase().includes(kw) || asStr(m.senderName).toLowerCase().includes(kw)) {
                matched.push(m)
              }
            }
            upstreamHasMore = Boolean(res.hasMore && res.nextCursor)
            scanCursor = res.nextCursor ?? ''
            if (!upstreamHasMore || matched.length >= pageSize || raw.length === 0) {
              break
            }
            if (pageIdx === 9) {
              truncated = true
            }
          }
          return {
            items: matched.map(rewriteMediaFields),
            has_more: upstreamHasMore,
            ...(upstreamHasMore && scanCursor ? { next_cursor: scanCursor } : {}),
            ...(truncated ? { truncated: true } : {}),
          }
        }
        case 'detail': {
          const conversationRef = asStr(params.conversation_ref)
          if (!conversationRef) throw new Error('conversation_ref is required')
          const res = (await ports.wechatQuery({ op: 'detail', conversationRef }, signal)) as unknown as Record<string, unknown>
          return rewriteMediaFields(res)
        }
        case 'group_members': {
          const conversationRef = asStr(params.conversation_ref)
          if (!conversationRef) throw new Error('conversation_ref is required')
          const res = (await ports.wechatQuery({ op: 'groupMembers', conversationRef, limit: 200 }, signal)) as unknown as {
            members?: Array<Record<string, unknown>>
          }
          return { items: (res.members ?? []).map(rewriteMediaFields) }
        }
        case 'phones': {
          const conversationRef = asStr(params.conversation_ref)
          if (conversationRef) {
            const res = (await ports.wechatQuery({ op: 'conversationPhones', conversationRef }, signal)) as unknown as {
              phones?: Array<Record<string, unknown>>
            }
            return { items: res.phones ?? [], has_more: false }
          }
          const res = (await ports.wechatQuery(
            { op: 'phones', limit: asPosInt(params.page_size) ?? 50 },
            signal,
          )) as unknown as { phones?: Array<Record<string, unknown>>; hasMore?: boolean }
          return { items: res.phones ?? [], has_more: Boolean(res.hasMore) }
        }
        case 'common_groups': {
          const conversationRef = asStr(params.conversation_ref)
          if (!conversationRef) throw new Error('conversation_ref is required')
          const res = (await ports.wechatQuery({ op: 'conversationCommonGroups', conversationRef }, signal)) as unknown as {
            groups?: Array<Record<string, unknown>>
          }
          return { items: res.groups ?? [] }
        }
        case 'common_friends': {
          const res = (await ports.wechatQuery(
            { op: 'commonGroups', limit: asPosInt(params.page_size) ?? 50 },
            signal,
          )) as unknown as { friends?: Array<Record<string, unknown>>; items?: Array<Record<string, unknown>>; hasMore?: boolean }
          return {
            items: (res.friends ?? res.items ?? []).map(rewriteMediaFields),
            has_more: Boolean(res.hasMore),
          }
        }
        case 'batches': {
          return await ports.wechatImportBatches(signal)
        }
        default:
          throw new Error(`Unsupported wechatImport.query action: ${action}`)
      }
    },

    async manageWechatImport(action, params, signal) {
      if (action === 'delete_batch') {
        const batchId = asStr(params.batch_id)
        if (!batchId) throw new Error('batch_id is required')
        return await ports.wechatDeleteImportBatch(batchId, signal)
      }
      throw new Error(`Unsupported wechatImport.manage action: ${action}`)
    },

    async readArchiveMedia(opaqueRef, signal) {
      const ref = opaqueRef.trim()
      if (!ref) return null
      const img = await ports.readImage(ref, {
        maxBytes: DINGTALK_IMAGE_PREVIEW_MAX_BYTES,
        ...(signal ? { signal } : {}),
      })
      return {
        data: Buffer.from(img.data),
        mimeType: img.mediaType || 'application/octet-stream',
      }
    },

    async openBoundChat(conversationRef, signal) {
      const res = await ports.wechatQuery({ op: 'openBoundChat', conversationRef }, signal)
      return (res as unknown as Record<string, unknown>) ?? { ok: true }
    },

    async pickImportDirectory(source) {
      if (!importJobs) throw new Error('当前桌面宿主未启用本地导入引擎')
      return await importJobs.pickDirectory(source)
    },

    async pickImportPackage(source) {
      if (!importJobs) throw new Error('当前桌面宿主未启用本地导入引擎')
      return await importJobs.pickPackage(source)
    },

    async startImportJob(params) {
      if (!importJobs) throw new Error('当前桌面宿主未启用本地导入引擎')
      return await importJobs.start(params)
    },

    async pauseImportJob(jobId) {
      if (!importJobs) throw new Error('当前桌面宿主未启用本地导入引擎')
      return importJobs.pause(jobId)
    },

    async resumeImportJob(jobId) {
      if (!importJobs) throw new Error('当前桌面宿主未启用本地导入引擎')
      return await importJobs.resume(jobId)
    },

    async cancelImportJob(jobId) {
      importJobs?.cancel(jobId)
    },

    async listImportJobs(source) {
      return importJobs ? importJobs.list(source) : []
    },

    abortAllImportJobsForAccountSwitch() {
      importJobs?.abortAllForAccountSwitch()
    },
  }
}
