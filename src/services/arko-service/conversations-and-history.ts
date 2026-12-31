import { consumeArkoExport } from '../../arko-history-export.js'
import type {
  ArkmeArkoContextQuery,
  ArkmeArkoContextWindow,
  ArkmeArkoExport,
  ArkmeArkoExportProgress,
  ArkmeArkoHistoryQuery,
  ArkmeArkoMessagePage,
  ArkmeArkoSearchPage,
  ArkmeArkoSearchQuery,
} from '../../arko-history-contract.js'
import { ARKO_IMAGE_MIME_TYPES } from '../../arko-image-contract.js'
import { isValidArkoThinkingMode } from '../../arko-turn-contract.js'
import type { ArkmeSessionCredentials } from '../../keychain-store.js'
import type {
  ArkmeArkoConversationPage,
  ArkmeArkoHistoryItem,
  ArkmeArkoHistoryPage,
  ArkmeArkoModelCatalog,
  ArkmeArkoPersona,
  ArkmeArkoProfile,
  ArkmeArkoSession,
  ArkmeArkoThinkingMode,
  ArkmeContentBlock,
  ArkmeTimelineItem,
} from '../../types.js'
import { ArkmePluginError, objectValue, stringValue } from '../service.js'
import {
  agentSourceLabel,
  ARKO_AGENT_DIRECT_SESSION_TYPE,
  ARKO_DEFAULT_SESSION_NAME,
  ARKO_DELEGATED_SESSION_CACHE_LIMIT,
  ARKO_DELEGATED_SESSION_NAME,
  ARKO_HISTORY_PAGE_LIMIT,
  ARKO_PROFILE_DISPLAY_NAME_CACHE_TTL_MS,
  arkoConversationPageFromData,
  arkoHistoryItemFromData,
  arkoModelCatalogFromData,
  arkoProfileFromData,
  emptyWorkroomSummary,
  isValidArkoModelRoute,
  listValue,
  normalizedAgentDisplayName,
  numberValue,
  optionalRecord,
  optionalString,
  seedArkoProfileAvatarHint,
  type ArkoServiceHost,
} from './shared.js'

export function arkoProfileDisplayName(profile: ArkmeArkoProfile): string {
  const displayName = normalizedAgentDisplayName(profile.displayName)
  return !displayName || displayName === 'Agent' ? 'Arko' : displayName
}

export function cacheArkoProfileDisplayName(host: ArkoServiceHost, userId: number, profile: ArkmeArkoProfile): string {
  const displayName = arkoProfileDisplayName(profile)
  host.arkoProfileDisplayNameCache.set(userId, {
    displayName,
    expiresAtMillis: Date.now() + ARKO_PROFILE_DISPLAY_NAME_CACHE_TTL_MS,
  })
  return displayName
}

export function cachedArkoProfileDisplayName(host: ArkoServiceHost, userId: number): string | undefined {
  const cached = host.arkoProfileDisplayNameCache.get(userId)
  if (cached === undefined) return undefined
  if (cached.expiresAtMillis <= Date.now()) {
    host.arkoProfileDisplayNameCache.delete(userId)
    return undefined
  }
  return cached.displayName
}

export function currentUserAgentSourceFallback(
  host: ArkoServiceHost,
  userId: number,
  source: ArkmeTimelineItem['agentSource'] | undefined,
): ArkmeTimelineItem['agentSource'] | undefined {
  if (source === undefined) return undefined
  if (source.displayName !== 'Agent') return source
  const displayName = cachedArkoProfileDisplayName(host, userId)
  if (displayName === undefined) return source
  return { kind: 'agent', displayName, label: agentSourceLabel(displayName) }
}

export async function agentSourceDisplayName(host: ArkoServiceHost, session: ArkmeSessionCredentials): Promise<string> {
  const cached = cachedArkoProfileDisplayName(host, session.userId)
  if (cached !== undefined) return cached
  try {
    const data = await host.runtime.authenticatedIntelligentPost<Record<string, unknown>>(
      '/api/v1/agent/profile/query',
      {},
      session,
      undefined,
      { lane: 'interactive-read', bypassCache: true },
    )
    const profile = arkoProfileFromData(data)
    seedArkoProfileAvatarHint(host.images, session.userId, data, profile)
    return cacheArkoProfileDisplayName(host, session.userId, profile)
  } catch {
    return 'Arko'
  }
}

export async function arkoProfile(host: ArkoServiceHost, signal?: AbortSignal): Promise<ArkmeArkoProfile> {
  const session = await host.runtime.requireSession()
  const data = await host.runtime.authenticatedIntelligentPost<Record<string, unknown>>(
    '/api/v1/agent/profile/query',
    {},
    session,
    signal,
    { lane: 'interactive-read', bypassCache: true },
  )
  const profile = arkoProfileFromData(data)
  seedArkoProfileAvatarHint(host.images, session.userId, data, profile)
  host.cacheArkoProfileDisplayName(session.userId, profile)
  return profile
}

export async function arkoUpdateThinkingMode(
  host: ArkoServiceHost,
  thinkingMode: ArkmeArkoThinkingMode,
  signal?: AbortSignal,
): Promise<ArkmeArkoProfile> {
  if (!isValidArkoThinkingMode(thinkingMode)) {
    throw new ArkmePluginError('arko-thinking-mode-invalid', '思考模式参数无效', false, 400)
  }
  const session = await host.runtime.requireSession()
  let baseRaw = await host.runtime.authenticatedIntelligentPost<Record<string, unknown>>(
    '/api/v1/agent/profile/query',
    {},
    session,
    signal,
    { lane: 'interactive-read', bypassCache: true },
  )
  for (let attempt = 0; ; attempt += 1) {
    const validatedBase = arkoProfileFromData(baseRaw)
    const result = await host.runtime.authenticatedIntelligentPost<Record<string, unknown>>(
      '/api/v1/agent/profile/update',
      {
        expected_version: validatedBase.version,
        display_name: validatedBase.displayName,
        tone: stringValue(baseRaw.tone),
        tone_note: stringValue(baseRaw.tone_note),
        call_me: stringValue(baseRaw.call_me),
        about_me: stringValue(baseRaw.about_me),
        thinking_mode: thinkingMode,
      },
      session,
      signal,
    )
    const outcome = stringValue(result.outcome).trim().toLowerCase()
    const nestedProfile = optionalRecord(result.profile)
    if (outcome === 'version_conflict') {
      if (nestedProfile && attempt === 0) {
        baseRaw = nestedProfile
        continue
      }
      throw new ArkmePluginError('arko-thinking-mode-version-conflict', '偏好设置已在其他设备更新，请重试', true, 409)
    }
    if (outcome !== '' && outcome !== 'updated') {
      throw new ArkmePluginError('arko-thinking-mode-update-failed', '思考模式保存失败，请重试', false, 400)
    }
    const targetRaw = nestedProfile ?? result
    const profile = arkoProfileFromData(
      targetRaw.thinking_mode !== undefined ? targetRaw : { ...targetRaw, thinking_mode: thinkingMode },
    )
    seedArkoProfileAvatarHint(host.images, session.userId, targetRaw, profile)
    host.cacheArkoProfileDisplayName(session.userId, profile)
    return profile
  }
}

export async function arkoPersona(host: ArkoServiceHost, signal?: AbortSignal): Promise<ArkmeArkoPersona> {
  const session = await host.runtime.requireSession()
  const data = await host.runtime.authenticatedIntelligentPost<Record<string, unknown>>(
    '/api/v1/agent/profile/query',
    { prompt: 'desktop' },
    session,
    signal,
    { lane: 'interactive-read', bypassCache: true },
  )
  const profile = arkoProfileFromData(data)
  seedArkoProfileAvatarHint(host.images, session.userId, data, profile)
  host.cacheArkoProfileDisplayName(session.userId, profile)
  return { profile, prompt: stringValue(data.persona_prompt), promptVersion: stringValue(data.persona_version) }
}

export async function arkoEnsureSession(host: ArkoServiceHost, signal?: AbortSignal): Promise<ArkmeArkoSession> {
  const session = await host.runtime.requireSession()
  const latest = await host.runtime.authenticatedIntelligentPost<Record<string, unknown>>(
    '/api/v1/qa/latest-session',
    { type: ARKO_AGENT_DIRECT_SESSION_TYPE },
    session,
    signal,
    { lane: 'interactive-read', bypassCache: true },
  )
  const latestSessionId = numberValue(latest.id)
  if (Number.isSafeInteger(latestSessionId) && latestSessionId > 0) {
    return {
      sessionId: latestSessionId,
      created: false,
      name: stringValue(latest.name).trim() || ARKO_DEFAULT_SESSION_NAME,
    }
  }
  return await host.arkoCreateSession(signal)
}

export async function arkoCreateSession(
  host: ArkoServiceHost,
  signal?: AbortSignal,
  options?: { thread?: boolean },
): Promise<ArkmeArkoSession> {
  const session = await host.runtime.requireSession()
  const isThread = options?.thread === true
  const created = await host.runtime.authenticatedIntelligentPost<Record<string, unknown>>(
    '/api/v1/qa/new-session',
    isThread
      ? { name: '', type: ARKO_AGENT_DIRECT_SESSION_TYPE, lane: 'thread' }
      : { name: ARKO_DEFAULT_SESSION_NAME, type: ARKO_AGENT_DIRECT_SESSION_TYPE },
    session,
    signal,
  )
  const createdSessionId = numberValue(created.session_id)
  if (!Number.isSafeInteger(createdSessionId) || createdSessionId <= 0) {
    throw new ArkmePluginError('arko-session-contract-invalid', 'Arko 会话响应不完整', true, 502)
  }
  return { sessionId: createdSessionId, created: true, name: isThread ? '' : ARKO_DEFAULT_SESSION_NAME }
}

export async function arkoEnsureDelegatedSession(
  host: ArkoServiceHost,
  session: ArkmeSessionCredentials,
  scope: string | undefined,
  name: string | undefined,
  signal?: AbortSignal,
): Promise<number> {
  const normalizedScope = scope?.trim()
  const cacheKey = normalizedScope ? `${session.userId}:${normalizedScope}` : undefined
  if (cacheKey !== undefined) {
    const cached = host.delegatedSessions.get(cacheKey)
    if (cached !== undefined) {
      host.delegatedSessions.delete(cacheKey)
      host.delegatedSessions.set(cacheKey, cached)
      return cached
    }
  }
  const sessionName = name?.trim() || ARKO_DELEGATED_SESSION_NAME
  const created = await host.runtime.authenticatedIntelligentPost<Record<string, unknown>>(
    '/api/v1/qa/new-session',
    { name: sessionName, type: ARKO_AGENT_DIRECT_SESSION_TYPE, lane: 'thread' },
    session,
    signal,
  )
  const createdSessionId = numberValue(created.session_id)
  if (!Number.isSafeInteger(createdSessionId) || createdSessionId <= 0) {
    throw new ArkmePluginError('arko-session-contract-invalid', 'Arko 会话响应不完整', true, 502)
  }
  if (cacheKey !== undefined) {
    const current = await host.runtime.requireSession().catch(() => undefined)
    if (current?.userId === session.userId) {
      if (host.delegatedSessions.size >= ARKO_DELEGATED_SESSION_CACHE_LIMIT) {
        const oldest = host.delegatedSessions.keys().next().value
        if (oldest !== undefined) host.delegatedSessions.delete(oldest)
      }
      host.delegatedSessions.set(cacheKey, createdSessionId)
    }
  }
  return createdSessionId
}

export async function arkoConversationsList(
  host: ArkoServiceHost,
  offset = 0,
  limit = 30,
  signal?: AbortSignal,
): Promise<ArkmeArkoConversationPage> {
  const normalizedOffset = Math.trunc(offset)
  const normalizedLimit = Math.trunc(limit)
  if (!Number.isSafeInteger(normalizedOffset) || normalizedOffset < 0
    || !Number.isSafeInteger(normalizedLimit) || normalizedLimit < 1 || normalizedLimit > 50) {
    throw new ArkmePluginError('arko-conversations-invalid', '分支对话查询参数无效', false, 400)
  }
  const session = await host.runtime.requireSession()
  try {
    const data = await host.runtime.authenticatedIntelligentPost<Record<string, unknown>>(
      '/api/v1/arko/conversations/list',
      { offset: normalizedOffset, limit: normalizedLimit },
      session,
      signal,
      { lane: 'interactive-read', bypassCache: true, cacheMs: 0 },
    )
    return arkoConversationPageFromData(data, normalizedOffset)
  } catch (error) {
    if (error instanceof ArkmePluginError && (error.httpStatus === 404 || error.upstreamStatus === 404)) {
      return {
        items: [],
        hasMore: false,
        nextOffset: normalizedOffset,
        summary: emptyWorkroomSummary(),
        unsupported: true,
      }
    }
    throw error
  }
}

export async function arkoConversationRename(
  host: ArkoServiceHost,
  sessionId: number,
  title: string,
  signal?: AbortSignal,
): Promise<{ sessionId: number; title: string }> {
  const normalizedId = Math.trunc(sessionId)
  const trimmed = title.trim()
  if (!Number.isSafeInteger(normalizedId) || normalizedId <= 0 || trimmed === '' || [...trimmed].length > 80) {
    throw new ArkmePluginError('arko-conversation-rename-invalid', '请输入有效的对话名称', false, 400)
  }
  const session = await host.runtime.requireSession()
  const data = await host.runtime.authenticatedIntelligentPost<Record<string, unknown>>(
    '/api/v1/arko/conversations/rename',
    { session_id: normalizedId, title: trimmed },
    session,
    signal,
  )
  const saved = stringValue(data.title).trim() || trimmed
  return { sessionId: normalizedId, title: saved }
}

export async function arkoConversationDelete(
  host: ArkoServiceHost,
  sessionId: number,
  signal?: AbortSignal,
): Promise<{ sessionId: number; deleted: true }> {
  const normalizedId = Math.trunc(sessionId)
  if (!Number.isSafeInteger(normalizedId) || normalizedId <= 0) {
    throw new ArkmePluginError('arko-conversation-delete-invalid', '对话标识无效', false, 400)
  }
  const session = await host.runtime.requireSession()
  await host.runtime.authenticatedIntelligentPost<Record<string, unknown>>(
    '/api/v1/arko/conversations/delete',
    { session_id: normalizedId },
    session,
    signal,
  )
  return { sessionId: normalizedId, deleted: true }
}

export async function arkoConversationPresence(
  host: ArkoServiceHost,
  sessionId: number,
  viewing: boolean,
  signal?: AbortSignal,
): Promise<{ ok: true }> {
  const normalizedId = Math.trunc(sessionId)
  if (!Number.isSafeInteger(normalizedId) || normalizedId <= 0) return { ok: true }
  const session = await host.runtime.requireSession()
  try {
    await host.runtime.authenticatedIntelligentPost<Record<string, unknown>>(
      '/api/v1/arko/conversations/presence',
      { session_id: normalizedId, viewing: viewing === true },
      session,
      signal,
    )
  } catch (error) {
    if (error instanceof ArkmePluginError && (error.httpStatus === 404 || error.upstreamStatus === 404)) {
      return { ok: true }
    }
    throw error
  }
  return { ok: true }
}

export async function arkoConversationsMarkRead(
  host: ArkoServiceHost,
  sessionIds: readonly number[],
  signal?: AbortSignal,
): Promise<{ sessionIds: number[] }> {
  const valid = [...new Set(sessionIds.map(id => Math.trunc(id)).filter(id => Number.isSafeInteger(id) && id > 0))].slice(0, 50)
  if (valid.length === 0) return { sessionIds: [] }
  const session = await host.runtime.requireSession()
  try {
    await host.runtime.authenticatedIntelligentPost<Record<string, unknown>>(
      '/api/v1/arko/conversations/mark-read',
      { session_ids: valid },
      session,
      signal,
    )
  } catch (error) {
    if (error instanceof ArkmePluginError && (error.httpStatus === 404 || error.upstreamStatus === 404)) {
      return { sessionIds: [] }
    }
    throw error
  }
  return { sessionIds: valid }
}

export async function arkoModelCatalog(host: ArkoServiceHost, signal?: AbortSignal): Promise<ArkmeArkoModelCatalog> {
  const session = await host.runtime.requireSession()
  const data = await host.runtime.authenticatedIntelligentPost<Record<string, unknown>>(
    '/api/v1/agent/model/list',
    {},
    session,
    signal,
    { lane: 'interactive-read', bypassCache: true },
  )
  return arkoModelCatalogFromData(data)
}

export async function arkoActivateModel(
  host: ArkoServiceHost,
  routeKey: string,
  signal?: AbortSignal,
): Promise<ArkmeArkoModelCatalog> {
  const normalized = routeKey.trim()
  if (normalized !== routeKey || !isValidArkoModelRoute(normalized)) {
    throw new ArkmePluginError('arko-model-route-invalid', '请选择有效的 Arko 模型', false)
  }
  const session = await host.runtime.requireSession()
  const data = await host.runtime.authenticatedIntelligentPost<Record<string, unknown>>(
    '/api/v1/agent/model/activate',
    { route_key: normalized },
    session,
    signal,
  )
  return arkoModelCatalogFromData(data)
}

export async function arkoHistoryPage(
  host: ArkoServiceHost,
  limit = ARKO_HISTORY_PAGE_LIMIT,
  offset = 0,
  signal?: AbortSignal,
  sessionId?: number,
): Promise<ArkmeArkoHistoryPage> {
  const normalizedLimit = Math.min(ARKO_HISTORY_PAGE_LIMIT, Math.max(1, Math.trunc(limit)))
  const normalizedOffset = Math.max(0, Math.trunc(offset))
  const session = await host.runtime.requireSession()
  const payload: Record<string, unknown> = {
    limit: normalizedLimit,
    offset: normalizedOffset,
    session_type: ARKO_AGENT_DIRECT_SESSION_TYPE,
    client_capabilities: ['dsh.arko.images.v1'],
  }
  if (sessionId !== undefined && Number.isSafeInteger(sessionId) && sessionId > 0) {
    payload.session_id = sessionId
  }
  const data = await host.runtime.authenticatedIntelligentPost<Record<string, unknown>>(
    '/api/v1/qa/message-list',
    payload,
    session,
    signal,
    { lane: 'interactive-read', bypassCache: true, cacheMs: 0 },
  )
  const rawItems = listValue(data.message_ls)
  const items = await host.projectHistory(rawItems, session)
  const hasMore = rawItems.length === normalizedLimit
  return {
    items,
    hasMore,
    ...(hasMore ? { nextOffset: normalizedOffset + rawItems.length } : {}),
  }
}

export function historyFacts(
  host: ArkoServiceHost,
  rawItems: unknown[],
  session: ArkmeSessionCredentials,
  strict = false,
  maxItems = 50,
): ArkmeArkoHistoryItem[] {
  if (strict && rawItems.length > maxItems) {
    throw new ArkmePluginError('arko-history-contract-invalid', '历史窗口过大', true, 502)
  }
  return rawItems
    .map(raw => {
      const item = arkoHistoryItemFromData(raw)
      if (item === undefined) {
        if (strict) throw new ArkmePluginError('arko-history-contract-invalid', '历史消息无效', true, 502)
        return undefined
      }
      if (strict) {
        const wire = objectValue(raw)
        if (![1, 2].includes(numberValue(wire.source_type)) || ![1, 2, 3, 4].includes(numberValue(wire.type)) || ![1, 2, 3, 5].includes(item.status)
          || !Number.isSafeInteger(wire.created_at_ms) || !Number.isSafeInteger(wire.order_at_ms)) {
          throw new ArkmePluginError('arko-history-contract-invalid', '历史消息字段不完整', true, 502)
        }
        item.reasoning = ''
        item.createdAtMillis = numberValue(wire.created_at_ms)
        item.sourceType = numberValue(wire.source_type)
        item.messageType = numberValue(wire.type)
        item.orderAtMillis = numberValue(wire.order_at_ms)
      }
      const rawObj = objectValue(raw)
      const attachments = listValue(rawObj.attachments).map(objectValue).filter(attachment =>
        stringValue(attachment.file_asset_uid) !== ''
        && ARKO_IMAGE_MIME_TYPES.some(mime => mime === attachment.mime_type))
      const inputAttachment = objectValue(rawObj.input_attachment)
      const hasInputFile = stringValue(inputAttachment.type) === 'file'
        && stringValue(inputAttachment.file_asset_uid) !== ''
      if (attachments.length === 0 && !hasInputFile) return item
      const mediaItems = [
        ...attachments.map(attachment => ({ ...attachment, file_kind: 1 })),
        ...(hasInputFile ? [{ ...inputAttachment, file_kind: 4 }] : []),
      ]
      const blocks = host.images?.project({ media_display_items: mediaItems }, session.userId) ?? []
      const contentBlocks: ArkmeContentBlock[] = attachments.map((attachment, sortOrder): ArkmeContentBlock => {
        const block = attachment.availability === 'unavailable' ? undefined : blocks.find(candidate => candidate.fileAssetUid === attachment.file_asset_uid)
        return block ? { ...block, sortOrder } : {
          kind: 'image', mediaRef: '', fileAssetUid: stringValue(attachment.file_asset_uid),
          fileName: stringValue(attachment.file_name) || '图片', mimeType: stringValue(attachment.mime_type),
          size: numberValue(attachment.size), sortOrder,
        }
      })
      if (hasInputFile) {
        const sortOrder = contentBlocks.length
        const uid = stringValue(inputAttachment.file_asset_uid)
        const unavailable = stringValue(inputAttachment.availability) === 'unavailable'
        const block = unavailable ? undefined : blocks.find(candidate => candidate.fileAssetUid === uid)
        contentBlocks.push(block ? { ...block, kind: 'file', sortOrder } : {
          kind: 'file',
          mediaRef: '',
          // Keep fileAssetUid when available so UI resolves a fresh account-scoped signed preview on demand via files.asset.resolve;
          // clear fileAssetUid when wire marks availability='unavailable'.
          fileAssetUid: unavailable ? '' : uid,
          fileName: stringValue(inputAttachment.file_name) || '文件',
          mimeType: stringValue(inputAttachment.mime_type) || 'application/octet-stream',
          size: numberValue(inputAttachment.size),
          sortOrder,
        })
      }
      return { ...item, contentBlocks }
    })
    .filter((item): item is ArkmeArkoHistoryItem => item !== undefined)
}

export async function projectHistory(
  host: ArkoServiceHost,
  rawItems: unknown[],
  session: ArkmeSessionCredentials,
  strict = false,
): Promise<ArkmeArkoHistoryItem[]> {
  const projectedItems = host.historyFacts(rawItems, session, strict)
  const conversationRefs = new Map<number, Promise<string>>()
  return await Promise.all(projectedItems.map(async original => {
    const localMarkRef = await host.localMarks.project(original, session.userId)
    const mappedAction = original.clientAction
      ? await host.projectClientAction(original.clientAction, session.userId)
      : undefined
    const item = {
      ...original,
      ...(mappedAction ? { clientAction: mappedAction } : {}),
      ...(localMarkRef ? { localMarkRef } : {}),
      ...(strict ? { messageRef: await host.messageRef(session.userId, original.sessionId, original.messageId) } : {}),
    }
    const action = await host.messageActions?.agentHistoryItem(item, session.userId)
    if (action?.messageActionRef === undefined) return item
    let itemConversationRef = conversationRefs.get(item.sessionId)
    if (itemConversationRef === undefined) {
      itemConversationRef = host.messageActions!.agentConversationRef(session.userId, item.sessionId)
      conversationRefs.set(item.sessionId, itemConversationRef)
    }
    return { ...item, ...action, messageActionConversationRef: await itemConversationRef }
  }))
}

function historyBody(query: ArkmeArkoHistoryQuery): Record<string, unknown> {
  const limit = query.limit ?? 50
  const direction = query.direction ?? 'desc'
  if (!Number.isInteger(limit) || limit < 1 || limit > 50 || !['asc', 'desc'].includes(direction)
    || (query.role !== undefined && query.role !== 'user' && query.role !== 'assistant')
    || (query.lane !== undefined && query.lane !== 'main' && query.lane !== 'session')
    || (query.sessionId !== undefined && (!Number.isSafeInteger(query.sessionId) || query.sessionId <= 0))
    || (query.cursor !== undefined && (typeof query.cursor !== 'string' || query.cursor.length > 4096))
    || [query.startAtMillis, query.endAtMillis].some(value => value !== undefined && (!Number.isSafeInteger(value) || value < 0))) {
    throw new ArkmePluginError('arko-history-invalid', '历史查询参数无效', false, 400)
  }
  return {
    limit,
    direction,
    ...(query.cursor ? { cursor: query.cursor } : {}),
    ...(query.role ? { role: query.role === 'user' ? 2 : 3 } : {}),
    ...(query.startAtMillis === undefined ? {} : { start_at: query.startAtMillis }),
    ...(query.endAtMillis === undefined ? {} : { end_at: query.endAtMillis }),
    ...(query.sessionId !== undefined
      ? { session_id: query.sessionId, ...(query.lane === undefined ? {} : { lane: query.lane }) }
      : query.lane === undefined ? {} : { lane: query.lane }),
  }
}

function historyContinuation(data: Record<string, unknown>) {
  const hasMore = data.has_more === true
  const nextCursor = optionalString(data.next_cursor)
  if (typeof data.has_more !== 'boolean' || (hasMore && !nextCursor) || !Number.isSafeInteger(data.scanned) || numberValue(data.scanned) < 0 || numberValue(data.scanned) > 500 || data.consistency !== 'live') {
    throw new ArkmePluginError('arko-history-contract-invalid', '历史分页响应不完整', true, 502)
  }
  return { hasMore, ...(hasMore ? { nextCursor: nextCursor! } : {}), scanned: numberValue(data.scanned), consistency: 'live' as const }
}

export async function readMessages(
  host: ArkoServiceHost,
  query: ArkmeArkoHistoryQuery = {},
  signal?: AbortSignal,
): Promise<ArkmeArkoMessagePage> {
  const session = await host.runtime.requireSession()
  const data = await host.runtime.authenticatedIntelligentPost<Record<string, unknown>>(
    '/api/v1/arko/messages/query',
    historyBody(query),
    session,
    signal,
    { lane: query.cursor ? 'background-read' : 'interactive-read', bypassCache: true, cacheMs: 0 },
  )
  const items = await host.projectHistory(listValue(data.items), session, true)
  return {
    items,
    ...historyContinuation(data),
    ...(optionalString(data.before_cursor) ? { beforeCursor: stringValue(data.before_cursor) } : {}),
    ...(optionalString(data.after_cursor) ? { afterCursor: stringValue(data.after_cursor) } : {}),
  }
}

export async function readSearch(
  host: ArkoServiceHost,
  query: ArkmeArkoSearchQuery,
  signal?: AbortSignal,
): Promise<ArkmeArkoSearchPage> {
  if (typeof query.keyword !== 'string' || query.keyword.trim() === '' || [...query.keyword.trim()].length > 200) {
    throw new ArkmePluginError('arko-history-invalid', '请输入不超过 200 字的搜索词', false, 400)
  }
  const session = await host.runtime.requireSession()
  const data = await host.runtime.authenticatedIntelligentPost<Record<string, unknown>>(
    '/api/v1/arko/messages/search',
    { ...historyBody(query), keyword: query.keyword.trim() },
    session,
    signal,
    { lane: query.cursor ? 'background-read' : 'interactive-read', bypassCache: true, cacheMs: 0 },
  )
  if (!Array.isArray(data.items) || data.items.length > 50) {
    throw new ArkmePluginError('arko-history-contract-invalid', '搜索响应无效', true, 502)
  }
  const items = await Promise.all(data.items.map(async raw => {
    const item = objectValue(raw)
    if (!Number.isSafeInteger(item.id) || numberValue(item.id) < 1 || !Number.isSafeInteger(item.session_id) || numberValue(item.session_id) < 1
      || ![2, 3].includes(numberValue(item.role)) || ![1, 2, 3, 5].includes(numberValue(item.status))
      || typeof item.snippet !== 'string' || item.snippet.length > 1024
      || typeof item.created_at_ms !== 'number' || typeof item.order_at_ms !== 'number') {
      throw new ArkmePluginError('arko-history-contract-invalid', '搜索响应无效', true, 502)
    }
    return {
      messageKey: `${numberValue(item.session_id)}:${numberValue(item.id)}`,
      messageRef: await host.messageRef(session.userId, numberValue(item.session_id), numberValue(item.id)),
      role: item.role === 2 ? 'user' as const : 'assistant' as const,
      snippet: item.snippet,
      createdAtMillis: item.created_at_ms,
      orderAtMillis: item.order_at_ms,
      status: numberValue(item.status),
    }
  }))
  return { items, ...historyContinuation(data) }
}

export async function readContext(
  host: ArkoServiceHost,
  query: ArkmeArkoContextQuery,
  signal?: AbortSignal,
): Promise<ArkmeArkoContextWindow> {
  const before = query.before ?? 20
  const after = query.after ?? 20
  if (!Number.isInteger(before) || !Number.isInteger(after) || before < 0 || after < 0 || before + after > 49 || typeof query.messageRef !== 'string') {
    throw new ArkmePluginError('arko-history-invalid', '上下文窗口参数无效', false, 400)
  }
  const session = await host.runtime.requireSession()
  const ref = await host.historyCodec.open('arkme-arko-message-v1', query.messageRef)
  if (ref.userId !== session.userId || numberValue(ref.expiresAtMillis) <= Date.now() || !Number.isSafeInteger(ref.messageId) || !Number.isSafeInteger(ref.sessionId)) {
    throw new ArkmePluginError('arko-message-unavailable', '消息已不可查看，请重新搜索', false, 404)
  }
  const data = await host.runtime.authenticatedIntelligentPost<Record<string, unknown>>(
    '/api/v1/arko/messages/context',
    {
      session_id: ref.sessionId,
      message_id: ref.messageId,
      before,
      after,
      ...(query.lane === undefined ? {} : { lane: query.lane }),
    },
    session,
    signal,
    { lane: 'interactive-read', bypassCache: true, cacheMs: 0 },
  )
  const items = await host.projectHistory(listValue(data.items), session, true)
  if (typeof data.has_before !== 'boolean' || typeof data.has_after !== 'boolean'
    || (data.has_before && !optionalString(data.before_cursor)) || (data.has_after && !optionalString(data.after_cursor))
    || !items.some(item => item.sessionId === ref.sessionId && item.messageId === ref.messageId)) {
    throw new ArkmePluginError('arko-history-contract-invalid', '上下文响应不完整', true, 502)
  }
  const anchor = items.find(item => item.sessionId === ref.sessionId && item.messageId === ref.messageId)!
  anchor.messageRef = query.messageRef
  return {
    items,
    anchorMessageRef: query.messageRef,
    hasBefore: data.has_before,
    hasAfter: data.has_after,
    ...(data.has_before ? { beforeCursor: stringValue(data.before_cursor) } : {}),
    ...(data.has_after ? { afterCursor: stringValue(data.after_cursor) } : {}),
  }
}

export async function arkoExport(
  host: ArkoServiceHost,
  signal?: AbortSignal,
  onProgress?: (progress: ArkmeArkoExportProgress) => void,
): Promise<ArkmeArkoExport> {
  const session = await host.runtime.requireSession()
  const name = host.arkoProfileDisplayNameCache.get(session.userId)?.displayName ?? 'Arko'
  const fileName = `${name.replace(/[\\/:*?"<>|\r\n]/g, '_')}-对话-${new Date().toISOString().slice(0, 10)}.md`
  let lastProgress = 0
  const report = (progress: ArkmeArkoExportProgress, force = false) => {
    const now = Date.now()
    if (force || now - lastProgress >= 100) {
      lastProgress = now
      try { onProgress?.(progress) } catch { /* Progress observers cannot affect export integrity. */ }
    }
  }
  report({ count: 0 }, true)
  const result = await host.generated.create(
    session.userId,
    fileName,
    write => host.runtime.intelligentExportStream(session, (body, streamSignal) => consumeArkoExport(body, streamSignal, write, name, report), signal),
    signal,
  )
  report({ count: result.result }, true)
  return { ...result.file, count: result.result }
}

export async function actionMessages(
  host: ArkoServiceHost,
  anchors: readonly { sessionId: number; messageId: number }[],
  userId: number,
  signal?: AbortSignal,
): Promise<ArkmeArkoHistoryItem[]> {
  return host.runtime.runCompositeOwnerRead('arko.action-messages', { anchors }, async scoped => {
    const session = await host.runtime.requireSession()
    if (session.userId !== userId) throw new ArkmePluginError('arko-account-changed', '账号已切换，请重新读取', false, 409)
    const data = await host.runtime.authenticatedIntelligentPost<Record<string, unknown>>(
      '/api/v1/arko/messages/details',
      { anchors: anchors.map(anchor => ({ session_id: anchor.sessionId, message_id: anchor.messageId })) },
      session,
      scoped,
      { lane: 'interactive-read', bypassCache: true, cacheMs: 0 },
    )
    if (!Array.isArray(data.items)) throw new ArkmePluginError('arko-history-contract-invalid', '消息读取不完整', true, 502)
    return host.historyFacts(data.items, session, true, 100)
  }, signal)
}
