// PARITY_SPEC: docs/feature-parity/miniapp-chat-import-privacy.md (侧边栏原生入口已下线；保留官方微信导入小程序底座与 AI Tool 隔离服务)
import { createHash, createHmac, timingSafeEqual } from 'node:crypto'
import type {
  ArkmeSourceItem,
  ArkmeWechatCallFilter,
  ArkmeWechatCommonGroupPage,
  ArkmeWechatConversationDetail,
  ArkmeWechatConversationPage,
  ArkmeWechatGroupMember,
  ArkmeWechatGroupMemberPage,
  ArkmeWechatLocation,
  ArkmeWechatLocationPage,
  ArkmeWechatMessage,
  ArkmeWechatMessageFilter,
  ArkmeWechatMessagePage,
  ArkmeWechatMoneyFlow,
  ArkmeWechatMoneyFlowPage,
  ArkmeWechatPhonePage,
} from '../types.js'
import type {
  ArkmeWechatOpenBoundChatResult,
  ArkmeWechatQueryInput,
  ArkmeWechatQueryResult,
  ArkmeWechatUiCommonGroupFriend,
  ArkmeWechatUiCommonGroupPage,
  ArkmeWechatUiConversation,
  ArkmeWechatUiConversationCommonGroup,
  ArkmeWechatUiConversationCommonGroups,
  ArkmeWechatUiConversationDetail,
  ArkmeWechatUiConversationPage,
  ArkmeWechatUiConversationPhoneEvidence,
  ArkmeWechatUiConversationPhoneItem,
  ArkmeWechatUiConversationPhonePage,
  ArkmeWechatUiGroupMember,
  ArkmeWechatUiGroupMemberPage,
  ArkmeWechatUiMessage,
  ArkmeWechatUiMessagePage,
} from '../wechat-import-contract.js'
import { ArkmePluginError, ServiceRuntime, clippedText, objectValue, stringValue } from './service.js'

export interface WechatImportMediaRefPort {
  issueWechatImportAvatarRef(viewerUserId: number, raw: string): string | undefined
  issueWechatImportMediaRef(
    viewerUserId: number,
    input: { ossKey: string; mimeType?: string; fileName?: string; size?: number },
  ): string | undefined
}

export interface WechatImportBoundChatResolver {
  resolveBoundChatSource(chatSessionUid: string, signal?: AbortSignal): Promise<ArkmeSourceItem | undefined>
}

interface ArkmeWechatConversationRefPayload {
  version: 1
  userId: number
  importSessionKey: string
}

interface ArkmeWechatCursorPayload {
  version: 1
  userId: number
  scope: string
  offset: number
}

const WECHAT_MESSAGE_TYPES: Readonly<Record<number, string>> = {
  0: 'text', 1: 'image', 2: 'voice', 3: 'video', 5: 'emoji', 8: 'location',
  23: 'call', 25: 'reply', 49: 'chat_record', 81: 'location_share', 99: 'money_flow',
}

const WECHAT_FILTER_TYPES: Readonly<Record<Exclude<ArkmeWechatMessageFilter, 'all'>, number>> = {
  image: 1, voice: 2, video: 3, emoji: 5, location: 8,
  call: 23, reply: 25, chat_record: 49, location_share: 81,
}

function numberValue(value: unknown): number {
  return typeof value === 'number' && Number.isFinite(value) ? value : 0
}

function booleanValue(value: unknown): boolean {
  return value === true
}

function listValue(value: unknown): unknown[] {
  return Array.isArray(value) ? value : []
}

function optionalPositiveNumber(value: unknown): number | undefined {
  const number = numberValue(value)
  return number > 0 ? number : undefined
}

function optionalString(value: unknown): string | undefined {
  const text = stringValue(value).trim()
  return text === '' ? undefined : text
}

/** Defensively normalize Unix timestamps (seconds or milliseconds) to milliseconds. */
export function normalizeWechatTimestampMillis(value: unknown): number {
  const num = numberValue(value)
  if (num <= 0) return 0
  return num < 1_000_000_000_000 ? Math.trunc(num * 1000) : Math.trunc(num)
}

function optionalNormalizedTimestampMillis(value: unknown): number | undefined {
  const ms = normalizeWechatTimestampMillis(value)
  return ms > 0 ? ms : undefined
}

function isWxidPlaceholder(value: string): boolean {
  const normalized = value.trim().toLowerCase()
  return normalized.startsWith('wxid_') || normalized.endsWith('@chatroom')
}

export function resolveWechatDisplayName(
  candidates: readonly (string | undefined)[],
  fallback: string,
): string {
  for (const candidate of candidates) {
    const trimmed = candidate?.trim() ?? ''
    if (trimmed !== '' && !isWxidPlaceholder(trimmed)) return trimmed
  }
  for (const candidate of candidates) {
    const trimmed = candidate?.trim() ?? ''
    if (trimmed !== '') return trimmed
  }
  return fallback
}

function defaultWechatMediaMimeType(msgType: number, rawMime?: string): string {
  const trimmed = rawMime?.trim()
  if (trimmed) return trimmed
  if (msgType === 1) return 'image/jpeg'
  if (msgType === 5) return 'image/gif'
  if (msgType === 2) return 'audio/mpeg'
  if (msgType === 3) return 'video/mp4'
  return 'application/octet-stream'
}

function encodeOpaqueJson(value: unknown): string {
  return Buffer.from(JSON.stringify(value), 'utf8').toString('base64url')
}

function decodeOpaqueJson(value: string): unknown {
  return JSON.parse(Buffer.from(value, 'base64url').toString('utf8'))
}

const GROUP_MEMBER_CACHE_TTL_MS = 60_000
const GROUP_MEMBER_CACHE_MAX_ENTRIES = 16

export class WechatService {
  private readonly uiGroupMembersCache = new Map<string, { expiresAtMillis: number; members: readonly ArkmeWechatUiGroupMember[] }>()
  private epoch = 0

  constructor(
    private readonly runtime: ServiceRuntime,
    private readonly mediaPort?: () => WechatImportMediaRefPort | undefined,
    private readonly boundChatResolver?: () => WechatImportBoundChatResolver | undefined,
  ) {}

  clearAccountState(): void {
    this.epoch += 1
    this.uiGroupMembersCache.clear()
    this.commonGroupLookupCache = undefined
    this.commonGroupLookupInFlight = undefined
  }

  async queryUi(input: ArkmeWechatQueryInput, signal?: AbortSignal): Promise<ArkmeWechatQueryResult> {
    switch (input.op) {
      case 'conversations':
        return await this.listWechatUiConversations({
          ...(input.limit === undefined ? {} : { limit: input.limit }),
          ...(input.cursor === undefined ? {} : { cursor: input.cursor }),
          ...(input.includeBound === undefined ? {} : { includeBound: input.includeBound }),
          ...(signal === undefined ? {} : { signal }),
        })
      case 'messages':
        return await this.readWechatUiMessages(input.conversationRef, {
          ...(input.limit === undefined ? {} : { limit: input.limit }),
          ...(input.cursor === undefined ? {} : { cursor: input.cursor }),
          ...(input.messageType === undefined ? {} : { messageType: input.messageType }),
          ...(input.callType === undefined ? {} : { callType: input.callType }),
          ...(signal === undefined ? {} : { signal }),
        })
      case 'detail':
        return await this.getWechatUiConversationDetail(input.conversationRef, signal)
      case 'groupMembers':
        return await this.listWechatUiGroupMembers(input.conversationRef, {
          ...(input.limit === undefined ? {} : { limit: input.limit }),
          ...(input.cursor === undefined ? {} : { cursor: input.cursor }),
          ...(signal === undefined ? {} : { signal }),
        })
      case 'phones':
        return await this.listWechatPhones({
          ...(input.limit === undefined ? {} : { limit: input.limit }),
          ...(input.cursor === undefined ? {} : { cursor: input.cursor }),
          ...(signal === undefined ? {} : { signal }),
        })
      case 'commonGroups':
        return await this.listWechatUiCommonGroups({
          ...(input.limit === undefined ? {} : { limit: input.limit }),
          ...(input.cursor === undefined ? {} : { cursor: input.cursor }),
          ...(signal === undefined ? {} : { signal }),
        })
      case 'conversationPhones':
        return await this.listWechatUiConversationPhones(input.conversationRef, signal)
      case 'conversationCommonGroups':
        return await this.listWechatUiConversationCommonGroups(input.conversationRef, signal)
      case 'openBoundChat':
        return await this.openBoundChat(input.conversationRef, signal)
    }
  }

  private issueAvatarRef(userId: number, raw: unknown): string | undefined {
    const value = stringValue(raw).trim()
    if (value === '') return undefined
    return this.mediaPort?.()?.issueWechatImportAvatarRef(userId, value)
  }

  private async listWechatUiConversations(
    options: { limit?: number; cursor?: string; includeBound?: boolean; signal?: AbortSignal } = {},
  ): Promise<ArkmeWechatUiConversationPage> {
    const session = await this.runtime.requireSession()
    const limit = Math.min(200, Math.max(1, Math.trunc(options.limit ?? 200)))
    const includeBound = options.includeBound !== false
    const scope = `ui-conversations:${includeBound ? 'all' : 'unbound'}`
    const offset = await this.wechatOffset(options.cursor, session.userId, scope)
    const data = await this.runtime.authenticatedRelationPost<Record<string, unknown>>(
      '/api/v1/entity/wechat-import-conversations/list',
      { limit, offset, include_bound: includeBound },
      session,
      options.signal,
    )
    const rawItems = listValue(data.conversations)
    const conversations: ArkmeWechatUiConversation[] = []
    for (const raw of rawItems) {
      const item = objectValue(raw)
      const importSessionKey = stringValue(item.import_session_key).trim()
      if (importSessionKey === '') continue
      const isGroup = booleanValue(item.ext_is_group)
      const remark = optionalString(item.remark)
      const nickname = optionalString(item.nickname)
      const rawName = optionalString(item.name)
      const name = resolveWechatDisplayName([remark, nickname, rawName], isGroup ? '未命名群聊' : '未命名私聊')
      const avatarRef = this.issueAvatarRef(session.userId, item.avatar)
      const boundChatSessionUid = stringValue(item.bound_chat_session_uid).trim()
      const boundRmSubjectId = numberValue(item.bound_rm_subject_id)
      conversations.push({
        conversationRef: await this.sealWechatConversationRef(session.userId, importSessionKey),
        name,
        ...(remark === undefined ? {} : { remark }),
        ...(nickname === undefined ? {} : { nickname }),
        ...(avatarRef === undefined ? {} : { avatarRef }),
        isGroup,
        messageCount: numberValue(item.message_count),
        lastSendAtMillis: normalizeWechatTimestampMillis(item.last_send_at),
        isBound: boundRmSubjectId > 0 || boundChatSessionUid !== '',
        hasBoundChat: boundChatSessionUid !== '',
      })
    }
    const rawNextOffset = numberValue(data.next_offset)
    const nextOffset = rawNextOffset > offset ? rawNextOffset : offset + rawItems.length
    const hasMore = data.has_more === true && nextOffset > offset && rawItems.length > 0
    return {
      conversations,
      total: numberValue(data.total),
      hasMore,
      ...(hasMore ? { nextCursor: await this.sealWechatCursor(session.userId, scope, nextOffset) } : {}),
    }
  }

  private async readWechatUiMessages(
    conversationRef: string,
    options: {
      limit?: number
      cursor?: string
      messageType?: ArkmeWechatMessageFilter
      callType?: ArkmeWechatCallFilter
      signal?: AbortSignal
    } = {},
  ): Promise<ArkmeWechatUiMessagePage> {
    const session = await this.runtime.requireSession()
    const conversation = await this.openWechatConversationRef(conversationRef, session.userId)
    const limit = Math.min(100, Math.max(1, Math.trunc(options.limit ?? 50)))
    const messageType = options.messageType ?? 'all'
    const callType = options.callType ?? 'all'
    if (callType !== 'all' && messageType !== 'call') {
      throw new ArkmePluginError('wechat-call-filter-invalid', '微信通话类型只能与通话消息筛选一起使用', false)
    }
    const scope = `ui-messages:${conversation.importSessionKey}:${messageType}:${callType}`
    const offset = await this.wechatOffset(options.cursor, session.userId, scope)
    const msgType = messageType === 'all' ? undefined : WECHAT_FILTER_TYPES[messageType]
    const data = await this.runtime.authenticatedRelationPost<Record<string, unknown>>(
      '/api/v1/entity/wechat-import-conversation-records/list',
      {
        import_session_key: conversation.importSessionKey,
        limit,
        offset,
        ...(msgType === undefined ? {} : { msg_type: msgType }),
        ...(callType === 'all' ? {} : { call_type: callType }),
      },
      session,
      options.signal,
    )
    const rawAvatarMap = objectValue(data.avatar_map)
    const avatarRefBySender = new Map<string, string>()
    for (const [senderKey, avatarRaw] of Object.entries(rawAvatarMap)) {
      const ref = this.issueAvatarRef(session.userId, avatarRaw)
      if (ref !== undefined) avatarRefBySender.set(senderKey.trim(), ref)
    }
    const rawRecords = listValue(data.records)
    const mediaPort = this.mediaPort?.()
    const messages: ArkmeWechatUiMessage[] = rawRecords.map((raw, index) => {
      const item = objectValue(raw)
      const msgTypeCode = numberValue(item.msg_type)
      const isMe = booleanValue(item.sender_is_self)
      const sentAtMillis = normalizeWechatTimestampMillis(item.send_at ?? item.created_at)
      const senderId = stringValue(item.sender_id).trim()
      const senderAvatarRef = senderId !== '' ? avatarRefBySender.get(senderId) : undefined
      const importRecordId = stringValue(item.import_record_id).trim()
      const recordUid = stringValue(item.record_uid).trim()
      const fallbackHash = createHash('sha256')
        .update(`${String(session.userId)}:${conversation.importSessionKey}:${String(offset + index)}:${String(sentAtMillis)}:${String(msgTypeCode)}`)
        .digest('hex')
        .slice(0, 24)
      const recordId = importRecordId || recordUid || `wechat-rec-${fallbackHash}`
      const ossKey = stringValue(item.oss_key).trim()
      const mediaPath = stringValue(item.media_path).trim()
      const rawMime = optionalString(item.mime_type)
      const mediaDuration = optionalPositiveNumber(item.media_duration)
      const mediaSize = optionalPositiveNumber(item.media_size)
      let mediaRef: string | undefined
      let imageRef: string | undefined
      if (ossKey !== '' && mediaPort !== undefined && (msgTypeCode === 1 || msgTypeCode === 2 || msgTypeCode === 3 || msgTypeCode === 5)) {
        const mimeType = defaultWechatMediaMimeType(msgTypeCode, rawMime)
        const issued = mediaPort.issueWechatImportMediaRef(session.userId, {
          ossKey,
          mimeType,
          fileName: mediaPath.split('/').pop() || '微信导入媒体',
          ...(mediaSize === undefined ? {} : { size: mediaSize }),
        })
        if (issued !== undefined) {
          mediaRef = issued
          if (msgTypeCode === 1 || msgTypeCode === 5) imageRef = issued
        }
      }
      return {
        recordId,
        content: clippedText(item.content, 8_000),
        senderName: optionalString(item.sender_display_name) ?? (isMe ? '我' : '未知发送者'),
        ...(senderAvatarRef === undefined ? {} : { senderAvatarRef }),
        isMe,
        sentAtMillis,
        messageType: WECHAT_MESSAGE_TYPES[msgTypeCode] ?? `other_${String(msgTypeCode)}`,
        msgTypeCode,
        hasMedia: ossKey !== '' || mediaPath !== '',
        ...(imageRef === undefined ? {} : { imageRef }),
        ...(mediaRef === undefined ? {} : { mediaRef }),
        ...(mediaDuration === undefined ? {} : { mediaDuration }),
        ...(mediaSize === undefined ? {} : { mediaSize }),
        ...(rawMime === undefined ? {} : { mimeType: rawMime }),
      }
    })
    const rawNextOffset = numberValue(data.next_offset)
    const nextOffset = rawNextOffset > offset ? rawNextOffset : offset + rawRecords.length
    const hasMore = data.has_more === true && nextOffset > offset && rawRecords.length > 0
    return {
      conversationRef,
      messages,
      total: numberValue(data.total),
      hasMore,
      ...(hasMore ? { nextCursor: await this.sealWechatCursor(session.userId, scope, nextOffset) } : {}),
    }
  }

  private async getWechatUiConversationDetail(
    conversationRef: string,
    signal?: AbortSignal,
  ): Promise<ArkmeWechatUiConversationDetail> {
    const session = await this.runtime.requireSession()
    const conversation = await this.openWechatConversationRef(conversationRef, session.userId)
    const [data, bindStatus] = await Promise.all([
      this.runtime.authenticatedRelationPost<Record<string, unknown>>(
        '/api/v1/entity/wechat-import-conversation-detail',
        { import_session_key: conversation.importSessionKey },
        session,
        signal,
      ),
      this.runtime.authenticatedRelationPost<Record<string, unknown>>(
        '/api/v1/entity/wechat-private-chat-bind-status',
        { import_session_key: conversation.importSessionKey },
        session,
        signal,
      ).catch(() => ({} as Record<string, unknown>)),
    ])
    const isGroup = booleanValue(data.ext_is_group)
    const remark = optionalString(data.remark)
    const nickname = optionalString(data.nickname)
    const rawName = optionalString(data.name)
    const avatarRef = this.issueAvatarRef(session.userId, data.avatar)
    const wechatAlias = optionalString(data.wechat_alias)
    const wechatId = optionalString(data.wechat_id)
    const groupOwnerName = optionalString(data.group_owner_name)
    const firstSendAtMillis = optionalNormalizedTimestampMillis(data.first_send_at)
    const lastSendAtMillis = optionalNormalizedTimestampMillis(data.last_send_at)
    const importedAtMillis = optionalNormalizedTimestampMillis(data.imported_at)
    const commonGroupCount = optionalPositiveNumber(data.common_group_count)
    const groupMemberCount = optionalPositiveNumber(data.group_member_count)
    const groupCommonFriendCount = optionalPositiveNumber(data.group_common_friend_count)
    const boundChatUid = stringValue(bindStatus.bound_chat_session_uid).trim()
    const boundSubjectId = numberValue(bindStatus.bound_rm_subject_id)
    const statusText = stringValue(bindStatus.status).trim().toLowerCase()
    const isBound = (statusText === '' || statusText === 'success') && (boundSubjectId > 0 || boundChatUid !== '')
    const hasBoundChat = (statusText === '' || statusText === 'success') && boundChatUid !== ''
    return {
      conversationRef,
      name: resolveWechatDisplayName([remark, nickname, rawName], isGroup ? '未命名群聊' : '未命名私聊'),
      ...(remark === undefined ? {} : { remark }),
      ...(nickname === undefined ? {} : { nickname }),
      ...(avatarRef === undefined ? {} : { avatarRef }),
      isGroup,
      ...(wechatAlias === undefined ? {} : { wechatAlias }),
      ...(wechatId === undefined ? {} : { wechatId }),
      messageCount: numberValue(data.message_count),
      voiceCount: numberValue(data.voice_count),
      imageCount: numberValue(data.image_count),
      emojiCount: numberValue(data.emoji_count),
      videoCount: numberValue(data.video_count),
      ...(firstSendAtMillis === undefined ? {} : { firstSendAtMillis }),
      ...(lastSendAtMillis === undefined ? {} : { lastSendAtMillis }),
      ...(importedAtMillis === undefined ? {} : { importedAtMillis }),
      ...(commonGroupCount === undefined ? {} : { commonGroupCount }),
      ...(groupOwnerName === undefined ? {} : { groupOwnerName }),
      ...(groupMemberCount === undefined ? {} : { groupMemberCount }),
      ...(groupCommonFriendCount === undefined ? {} : { groupCommonFriendCount }),
      isBound,
      hasBoundChat,
    }
  }

  private async listWechatUiGroupMembers(
    conversationRef: string,
    options: { limit?: number; cursor?: string; signal?: AbortSignal } = {},
  ): Promise<ArkmeWechatUiGroupMemberPage> {
    const epoch = this.epoch
    const session = await this.runtime.requireSession()
    const conversation = await this.openWechatConversationRef(conversationRef, session.userId)
    const limit = Math.min(100, Math.max(1, Math.trunc(options.limit ?? 50)))
    const scope = `ui-group-members:${conversation.importSessionKey}`
    const offset = await this.wechatOffset(options.cursor, session.userId, scope)
    const cacheKey = `${String(session.userId)}:${conversation.importSessionKey}`
    const now = Date.now()
    const cached = offset > 0 ? this.uiGroupMembersCache.get(cacheKey) : undefined
    let combined: readonly ArkmeWechatUiGroupMember[]
    if (cached !== undefined && cached.expiresAtMillis > now) {
      combined = cached.members
    } else {
      const data = await this.runtime.authenticatedRelationPost<Record<string, unknown>>(
        '/api/v1/entity/wechat-import-group-members/list',
        { import_session_key: conversation.importSessionKey },
        session,
        options.signal,
      )
      const mapMember = (raw: unknown, defaultIsInGroup: boolean): ArkmeWechatUiGroupMember => {
        const item = objectValue(raw)
        const lastSendAtMillis = optionalNormalizedTimestampMillis(item.last_send_at)
        const avatarRef = this.issueAvatarRef(session.userId, item.avatar)
        return {
          name: resolveWechatDisplayName([optionalString(item.name)], '未命名群成员'),
          ...(avatarRef === undefined ? {} : { avatarRef }),
          messageCount: numberValue(item.message_count),
          ...(lastSendAtMillis === undefined ? {} : { lastSendAtMillis }),
          isOwner: booleanValue(item.is_owner),
          isFriend: booleanValue(item.is_friend),
          isMe: booleanValue(item.is_self),
          isInGroup: item.is_in_group === undefined ? defaultIsInGroup : booleanValue(item.is_in_group),
        }
      }
      combined = [
        ...listValue(data.members).map(raw => mapMember(raw, true)),
        ...listValue(data.inactive_speakers).map(raw => mapMember(raw, false)),
      ]
      if (epoch === this.epoch) {
        this.uiGroupMembersCache.delete(cacheKey)
        this.uiGroupMembersCache.set(cacheKey, {
          expiresAtMillis: Date.now() + GROUP_MEMBER_CACHE_TTL_MS,
          members: combined,
        })
        while (this.uiGroupMembersCache.size > GROUP_MEMBER_CACHE_MAX_ENTRIES) {
          const oldest = this.uiGroupMembersCache.keys().next().value as string | undefined
          if (oldest === undefined) break
          this.uiGroupMembersCache.delete(oldest)
        }
      }
    }
    const page = combined.slice(offset, offset + limit)
    const nextOffset = offset + page.length
    const hasMore = nextOffset < combined.length
    return {
      conversationRef,
      members: page,
      total: combined.length,
      hasMore,
      ...(hasMore ? { nextCursor: await this.sealWechatCursor(session.userId, scope, nextOffset) } : {}),
    }
  }

  private async listWechatUiCommonGroups(
    options: { limit?: number; cursor?: string; signal?: AbortSignal } = {},
  ): Promise<ArkmeWechatUiCommonGroupPage> {
    const session = await this.runtime.requireSession()
    const limit = Math.min(100, Math.max(1, Math.trunc(options.limit ?? 30)))
    const scope = 'ui-common-groups'
    const offset = await this.wechatOffset(options.cursor, session.userId, scope)
    const data = await this.runtime.authenticatedRelationPost<Record<string, unknown>>(
      '/api/v1/entity/wechat-import-common-groups/list',
      { limit, offset },
      session,
      options.signal,
    )
    const rawFriends = listValue(data.friends)
    const friends: ArkmeWechatUiCommonGroupFriend[] = []
    for (const raw of rawFriends) {
      const item = objectValue(raw)
      const rawKeys = listValue(item.sample_group_keys)
      const rawNames = listValue(item.sample_group_names)
      const pairedKeys: string[] = []
      const sampleGroupNames: string[] = []
      for (let idx = 0; idx < rawKeys.length; idx += 1) {
        const key = stringValue(rawKeys[idx]).trim()
        if (key === '') continue
        const name = stringValue(rawNames[idx]).trim() || `微信群聊 ${String(pairedKeys.length + 1)}`
        pairedKeys.push(key)
        sampleGroupNames.push(name)
      }
      const sampleConversationRefs = await Promise.all(pairedKeys.map(key => this.sealWechatConversationRef(session.userId, key)))
      const lastSendAtMillis = optionalNormalizedTimestampMillis(item.last_send_at)
      const avatarRef = this.issueAvatarRef(session.userId, item.avatar)
      friends.push({
        name: resolveWechatDisplayName([optionalString(item.name)], '未命名微信联系人'),
        ...(avatarRef === undefined ? {} : { avatarRef }),
        commonGroupCount: numberValue(item.common_group_count),
        ...(lastSendAtMillis === undefined ? {} : { lastSendAtMillis }),
        sampleGroupNames,
        sampleConversationRefs,
      })
    }
    const rawNextOffset = numberValue(data.next_offset)
    const nextOffset = rawNextOffset > offset ? rawNextOffset : offset + rawFriends.length
    const hasMore = data.has_more === true && nextOffset > offset && rawFriends.length > 0
    return {
      friends,
      total: numberValue(data.total),
      hasMore,
      ...(hasMore ? { nextCursor: await this.sealWechatCursor(session.userId, scope, nextOffset) } : {}),
    }
  }

  private buildPhoneLocationLabel(item: Record<string, unknown>): string | undefined {
    const direct = optionalString(item.phone_location_label)
    if (direct !== undefined) return direct
    const province = optionalString(item.phone_province) ?? ''
    const city = optionalString(item.phone_city) ?? ''
    if (province !== '' && city !== '' && province !== city) return `${province} ${city}`
    if (province !== '') return province
    if (city !== '') return city
    return undefined
  }

  private async listWechatUiConversationPhones(
    conversationRef: string,
    signal?: AbortSignal,
  ): Promise<ArkmeWechatUiConversationPhonePage> {
    const session = await this.runtime.requireSession()
    const conversation = await this.openWechatConversationRef(conversationRef, session.userId)
    const targetSessionKey = conversation.importSessionKey.trim()
    const merged = new Map<string, ArkmeWechatUiConversationPhoneItem>()
    const mergedEvidenceKeys = new Map<string, Set<string>>()
    const evKey = (ev: ArkmeWechatUiConversationPhoneEvidence) =>
      `${String(ev.sentAtMillis ?? 0)}|${ev.content ?? ''}|${ev.why ?? ''}`
    const pageLimit = 50
    const maxPages = 40
    let offset = 0
    let hasMore = true
    let guard = 0
    while (hasMore && guard < maxPages) {
      signal?.throwIfAborted()
      guard += 1
      const data = await this.runtime.authenticatedRelationPost<Record<string, unknown>>(
        '/api/v1/entity/wechat-import-phones/list',
        { limit: pageLimit, offset },
        session,
        signal,
      )
      const rawPhones = listValue(data.phones)
      for (const raw of rawPhones) {
        const item = objectValue(raw)
        const phone = stringValue(item.phone).trim()
        if (phone === '') continue
        const matchedEvidence: ArkmeWechatUiConversationPhoneEvidence[] = []
        let latestEvMillis = 0
        for (const rawEv of listValue(item.evidence)) {
          const ev = objectValue(rawEv)
          if (stringValue(ev.window_id).trim() !== targetSessionKey) continue
          const sentAtMillis = optionalNormalizedTimestampMillis(ev.send_at)
          if (sentAtMillis !== undefined && sentAtMillis > latestEvMillis) {
            latestEvMillis = sentAtMillis
          }
          const why = optionalString(clippedText(ev.why, 200))
          const content = optionalString(clippedText(ev.content, 500))
          matchedEvidence.push({
            ...(why === undefined ? {} : { why }),
            ...(content === undefined ? {} : { content }),
            ...(sentAtMillis === undefined ? {} : { sentAtMillis }),
          })
        }
        if (matchedEvidence.length === 0) continue
        matchedEvidence.sort((left, right) => (right.sentAtMillis ?? 0) - (left.sentAtMillis ?? 0))
        const itemLastSend = normalizeWechatTimestampMillis(item.last_send_at)
        const lastSeenAtMillis = latestEvMillis > 0 ? latestEvMillis : itemLastSend
        const likelyOwner = optionalString(item.likely_owner)
        const reason = optionalString(clippedText(item.reason, 500))
        const taskStatus = optionalString(item.task_status)
        const location = this.buildPhoneLocationLabel(item)
        const registeredNickname = optionalString(item.registered_nick_name)
        const confidence = typeof item.confidence === 'number' && Number.isFinite(item.confidence)
          ? item.confidence
          : undefined
        const entry: ArkmeWechatUiConversationPhoneItem = {
          phone,
          ...(likelyOwner === undefined ? {} : { likelyOwner }),
          ...(confidence === undefined ? {} : { confidence }),
          ...(reason === undefined ? {} : { reason }),
          ...(taskStatus === undefined ? {} : { taskStatus }),
          ...(location === undefined ? {} : { location }),
          ...(item.is_registered === undefined ? {} : { isRegistered: booleanValue(item.is_registered) }),
          ...(registeredNickname === undefined ? {} : { registeredNickname }),
          occurrenceCount: matchedEvidence.length,
          lastSeenAtMillis,
          evidence: matchedEvidence.slice(0, 5),
        }
        const existing = merged.get(phone)
        if (existing === undefined) {
          const seenEv = new Set<string>()
          const uniqueEv: ArkmeWechatUiConversationPhoneEvidence[] = []
          for (const ev of matchedEvidence) {
            const key = evKey(ev)
            if (!seenEv.has(key)) {
              seenEv.add(key)
              uniqueEv.push(ev)
            }
          }
          mergedEvidenceKeys.set(phone, seenEv)
          merged.set(phone, {
            ...entry,
            occurrenceCount: seenEv.size,
            evidence: uniqueEv.slice(0, 5),
          })
        } else {
          const seenEv = mergedEvidenceKeys.get(phone) ?? new Set<string>(existing.evidence.map(evKey))
          mergedEvidenceKeys.set(phone, seenEv)
          const combinedEv = [...existing.evidence]
          for (const ev of matchedEvidence) {
            const key = evKey(ev)
            if (!seenEv.has(key)) {
              seenEv.add(key)
              combinedEv.push(ev)
            }
          }
          combinedEv.sort((left, right) => (right.sentAtMillis ?? 0) - (left.sentAtMillis ?? 0))
          const newer = entry.lastSeenAtMillis >= existing.lastSeenAtMillis ? entry : existing
          const older = newer === entry ? existing : entry
          merged.set(phone, {
            phone,
            ...(newer.likelyOwner ?? older.likelyOwner ? { likelyOwner: newer.likelyOwner ?? older.likelyOwner } : {}),
            ...(newer.confidence !== undefined || older.confidence !== undefined
              ? { confidence: newer.confidence ?? older.confidence }
              : {}),
            ...(newer.reason ?? older.reason ? { reason: newer.reason ?? older.reason } : {}),
            ...(newer.taskStatus ?? older.taskStatus ? { taskStatus: newer.taskStatus ?? older.taskStatus } : {}),
            ...(newer.location ?? older.location ? { location: newer.location ?? older.location } : {}),
            ...(newer.isRegistered !== undefined || older.isRegistered !== undefined
              ? { isRegistered: newer.isRegistered ?? older.isRegistered }
              : {}),
            ...(newer.registeredNickname ?? older.registeredNickname
              ? { registeredNickname: newer.registeredNickname ?? older.registeredNickname }
              : {}),
            occurrenceCount: seenEv.size,
            lastSeenAtMillis: Math.max(existing.lastSeenAtMillis, entry.lastSeenAtMillis),
            evidence: combinedEv.slice(0, 5),
          })
        }
      }
      const rawNextOffset = numberValue(data.next_offset)
      const nextOffset = rawNextOffset > offset ? rawNextOffset : offset + rawPhones.length
      hasMore = data.has_more === true && nextOffset > offset && rawPhones.length > 0
      offset = nextOffset
    }
    const phones = [...merged.values()].sort((left, right) => {
      if (right.lastSeenAtMillis !== left.lastSeenAtMillis) {
        return right.lastSeenAtMillis - left.lastSeenAtMillis
      }
      return left.phone.localeCompare(right.phone)
    })
    return {
      conversationRef,
      phones,
      truncated: hasMore,
    }
  }

  private commonGroupLookupCache: {
    userId: number
    expiresAtMillis: number
    friendsByWxid: Map<string, Record<string, unknown>>
    friendsTruncated: boolean
    importedGroupByKey: Map<string, { sessionKey: string; name: string; lastSendAtMillis?: number }>
    groupsTruncated: boolean
  } | undefined

  private commonGroupLookupInFlight: {
    userId: number
    promise: Promise<NonNullable<WechatService['commonGroupLookupCache']>>
  } | undefined

  private async getCommonGroupLookup(
    session: Awaited<ReturnType<ServiceRuntime['requireSession']>>,
    signal?: AbortSignal,
  ): Promise<NonNullable<WechatService['commonGroupLookupCache']>> {
    const now = Date.now()
    const cached = this.commonGroupLookupCache
    if (cached !== undefined && cached.userId === session.userId && cached.expiresAtMillis > now) {
      return cached
    }
    if (this.commonGroupLookupInFlight !== undefined && this.commonGroupLookupInFlight.userId === session.userId) {
      return await this.commonGroupLookupInFlight.promise
    }
    const epoch = this.epoch
    const buildPromise = (async () => {
      const friendsByWxid = new Map<string, Record<string, unknown>>()
      let friendOffset = 0
      let friendHasMore = true
      let friendGuard = 0
      while (friendHasMore && friendGuard < 40) {
        signal?.throwIfAborted()
        friendGuard += 1
        const page = await this.runtime.authenticatedRelationPost<Record<string, unknown>>(
          '/api/v1/entity/wechat-import-common-groups/list',
          { limit: 100, offset: friendOffset },
          session,
          signal,
        )
        const rawFriends = listValue(page.friends)
        for (const raw of rawFriends) {
          const item = objectValue(raw)
          const wxid = stringValue(item.wxid).trim()
          if (wxid !== '' && !friendsByWxid.has(wxid)) {
            friendsByWxid.set(wxid, item)
          }
        }
        const rawNext = numberValue(page.next_offset)
        const nextOffset = rawNext > friendOffset ? rawNext : friendOffset + rawFriends.length
        friendHasMore = page.has_more === true && nextOffset > friendOffset && rawFriends.length > 0
        friendOffset = nextOffset
      }

      const importedGroupByKey = new Map<string, { sessionKey: string; name: string; lastSendAtMillis?: number }>()
      let convOffset = 0
      let convHasMore = true
      let convGuard = 0
      while (convHasMore && convGuard < 20) {
        signal?.throwIfAborted()
        convGuard += 1
        const page = await this.runtime.authenticatedRelationPost<Record<string, unknown>>(
          '/api/v1/entity/wechat-import-conversations/list',
          { limit: 200, offset: convOffset, include_bound: true },
          session,
          signal,
        )
        const rawConvs = listValue(page.conversations)
        for (const raw of rawConvs) {
          const item = objectValue(raw)
          if (!booleanValue(item.ext_is_group)) continue
          const sessionKey = stringValue(item.import_session_key).trim()
          if (sessionKey === '') continue
          const name = resolveWechatDisplayName(
            [optionalString(item.remark), optionalString(item.nickname), optionalString(item.name)],
            '未命名群聊',
          )
          const lastSendAtMillis = optionalNormalizedTimestampMillis(item.last_send_at)
          const meta = {
            sessionKey,
            name,
            ...(lastSendAtMillis === undefined ? {} : { lastSendAtMillis }),
          }
          importedGroupByKey.set(sessionKey, meta)
          const extId = stringValue(item.ext_id).trim()
          if (extId !== '' && !importedGroupByKey.has(extId)) {
            importedGroupByKey.set(extId, meta)
          }
        }
        const rawNext = numberValue(page.next_offset)
        const nextOffset = rawNext > convOffset ? rawNext : convOffset + rawConvs.length
        convHasMore = page.has_more === true && nextOffset > convOffset && rawConvs.length > 0
        convOffset = nextOffset
      }
      const nextLookup = {
        userId: session.userId,
        expiresAtMillis: Date.now() + 30_000,
        friendsByWxid,
        friendsTruncated: friendHasMore,
        importedGroupByKey,
        groupsTruncated: convHasMore,
      }
      if (epoch === this.epoch) {
        this.commonGroupLookupCache = nextLookup
      }
      return nextLookup
    })()
    const inFlightEntry = { userId: session.userId, promise: buildPromise }
    this.commonGroupLookupInFlight = inFlightEntry
    try {
      return await buildPromise
    } finally {
      if (this.commonGroupLookupInFlight === inFlightEntry) {
        this.commonGroupLookupInFlight = undefined
      }
    }
  }

  private async listWechatUiConversationCommonGroups(
    conversationRef: string,
    signal?: AbortSignal,
  ): Promise<ArkmeWechatUiConversationCommonGroups> {
    const session = await this.runtime.requireSession()
    const conversation = await this.openWechatConversationRef(conversationRef, session.userId)
    const detailData = await this.runtime.authenticatedRelationPost<Record<string, unknown>>(
      '/api/v1/entity/wechat-import-conversation-detail',
      { import_session_key: conversation.importSessionKey },
      session,
      signal,
    )
    if (booleanValue(detailData.ext_is_group)) {
      return { conversationRef, totalCount: 0, groups: [], isPartial: false }
    }
    const hasExplicitCount = detailData.common_group_count !== undefined && detailData.common_group_count !== null
    const detailCommonGroupCount = Math.max(0, Math.trunc(numberValue(detailData.common_group_count)))
    if (hasExplicitCount && detailCommonGroupCount === 0) {
      return { conversationRef, totalCount: 0, groups: [], isPartial: false }
    }
    const peerWxid = stringValue(detailData.wechat_id).trim()
    if (peerWxid === '') {
      return {
        conversationRef,
        totalCount: detailCommonGroupCount,
        groups: [],
        isPartial: detailCommonGroupCount > 0,
      }
    }
    const lookup = await this.getCommonGroupLookup(session, signal)

    const matchedFriend = lookup.friendsByWxid.get(peerWxid)
    if (matchedFriend === undefined) {
      return {
        conversationRef,
        totalCount: detailCommonGroupCount,
        groups: [],
        isPartial: detailCommonGroupCount > 0 || lookup.friendsTruncated,
      }
    }
    const friendCommonCount = Math.max(0, Math.trunc(numberValue(matchedFriend.common_group_count)))
    const rawKeyEntries = listValue(matchedFriend.sample_group_keys)
    const rawNameEntries = listValue(matchedFriend.sample_group_names)
    const samplePairs: Array<{ key: string; name: string }> = []
    for (let idx = 0; idx < rawKeyEntries.length; idx += 1) {
      const key = stringValue(rawKeyEntries[idx]).trim()
      if (key === '') continue
      samplePairs.push({ key, name: stringValue(rawNameEntries[idx]).trim() })
    }
    const friendLastSend = optionalNormalizedTimestampMillis(matchedFriend.last_send_at)

    const groups: ArkmeWechatUiConversationCommonGroup[] = []
    const seenSessionKeys = new Set<string>()
    let hasUnresolvedWhileTruncated = false
    for (const pair of samplePairs) {
      const key = pair.key
      const imported = lookup.importedGroupByKey.get(key)
      const dedupeId = imported?.sessionKey ?? `unimported:${key}`
      if (seenSessionKeys.has(dedupeId)) continue
      seenSessionKeys.add(dedupeId)
      const fallbackName = pair.name && !isWxidPlaceholder(pair.name)
        ? pair.name
        : `微信群聊 ${String(groups.length + 1)}`
      if (imported !== undefined) {
        const sealedRef = await this.sealWechatConversationRef(session.userId, imported.sessionKey)
        const ts = imported.lastSendAtMillis ?? friendLastSend
        groups.push({
          name: imported.name,
          conversationRef: sealedRef,
          ...(ts === undefined ? {} : { lastSendAtMillis: ts }),
          isImported: true,
        })
      } else {
        if (lookup.groupsTruncated) hasUnresolvedWhileTruncated = true
        groups.push({
          name: fallbackName,
          ...(friendLastSend === undefined ? {} : { lastSendAtMillis: friendLastSend }),
          isImported: false,
        })
      }
    }
    const totalCount = Math.max(detailCommonGroupCount, friendCommonCount, groups.length)
    return {
      conversationRef,
      totalCount,
      groups,
      isPartial: groups.length < totalCount || hasUnresolvedWhileTruncated,
    }
  }

  private async openBoundChat(
    conversationRef: string,
    signal?: AbortSignal,
  ): Promise<ArkmeWechatOpenBoundChatResult> {
    const session = await this.runtime.requireSession()
    const conversation = await this.openWechatConversationRef(conversationRef, session.userId)
    const bindStatus = await this.runtime.authenticatedRelationPost<Record<string, unknown>>(
      '/api/v1/entity/wechat-private-chat-bind-status',
      { import_session_key: conversation.importSessionKey },
      session,
      signal,
    )
    const statusText = stringValue(bindStatus.status).trim().toLowerCase()
    const boundChatSessionUid = stringValue(bindStatus.bound_chat_session_uid).trim()
    if ((statusText !== '' && statusText !== 'success') || boundChatSessionUid === '') {
      return { available: false, reason: '该微信导入会话尚未绑定可用的即我私聊' }
    }
    const resolver = this.boundChatResolver?.()
    if (resolver === undefined) {
      return { available: false, reason: '当前客户端暂不支持直接跳转已绑定会话' }
    }
    const source = await resolver.resolveBoundChatSource(boundChatSessionUid, signal)
    if (source === undefined) {
      return { available: false, reason: '关联的即我会话已不可用或已移出会话列表' }
    }
    return { available: true, source }
  }

  async listWechatConversations(
    options: { limit?: number; cursor?: string; signal?: AbortSignal } = {},
  ): Promise<ArkmeWechatConversationPage> {
    const session = await this.runtime.requireSession()
    const limit = Math.min(50, Math.max(1, Math.trunc(options.limit ?? 30)))
    const scope = 'conversations'
    const offset = await this.wechatOffset(options.cursor, session.userId, scope)
    const data = await this.runtime.authenticatedRelationPost<Record<string, unknown>>(
      '/api/v1/entity/wechat-import-conversations/list',
      { limit, offset, include_bound: true },
      session,
      options.signal,
    )
    const conversations = []
    for (const raw of listValue(data.conversations)) {
      const item = objectValue(raw)
      const importSessionKey = stringValue(item.import_session_key).trim()
      if (importSessionKey === '') continue
      const remark = optionalString(item.remark)
      const nickname = optionalString(item.nickname)
      conversations.push({
        conversationRef: await this.sealWechatConversationRef(session.userId, importSessionKey),
        name: optionalString(item.name) ?? remark ?? nickname ?? '未命名微信会话',
        ...(remark === undefined ? {} : { remark }),
        ...(nickname === undefined ? {} : { nickname }),
        isGroup: booleanValue(item.ext_is_group),
        messageCount: numberValue(item.message_count),
        lastSendAtMillis: numberValue(item.last_send_at),
        isBound: numberValue(item.bound_rm_subject_id) > 0
          || stringValue(item.bound_chat_session_uid).trim() !== '',
      })
    }
    const hasMore = data.has_more === true
    const nextOffset = numberValue(data.next_offset) || offset + conversations.length
    return {
      conversations,
      total: numberValue(data.total),
      hasMore,
      ...(hasMore && nextOffset > offset
        ? { nextCursor: await this.sealWechatCursor(session.userId, scope, nextOffset) }
        : {}),
    }
  }

  async readWechatMessages(
    conversationRef: string,
    options: {
      limit?: number
      cursor?: string
      messageType?: ArkmeWechatMessageFilter
      callType?: ArkmeWechatCallFilter
      signal?: AbortSignal
    } = {},
  ): Promise<ArkmeWechatMessagePage> {
    const session = await this.runtime.requireSession()
    const conversation = await this.openWechatConversationRef(conversationRef, session.userId)
    const limit = Math.min(50, Math.max(1, Math.trunc(options.limit ?? 30)))
    const messageType = options.messageType ?? 'all'
    const callType = options.callType ?? 'all'
    if (callType !== 'all' && messageType !== 'call') {
      throw new ArkmePluginError('wechat-call-filter-invalid', '微信通话类型只能与通话消息筛选一起使用', false)
    }
    const scope = `messages:${conversation.importSessionKey}:${messageType}:${callType}`
    const offset = await this.wechatOffset(options.cursor, session.userId, scope)
    const msgType = messageType === 'all' ? undefined : WECHAT_FILTER_TYPES[messageType]
    const data = await this.runtime.authenticatedRelationPost<Record<string, unknown>>(
      '/api/v1/entity/wechat-import-conversation-records/list',
      {
        import_session_key: conversation.importSessionKey,
        limit,
        offset,
        ...(msgType === undefined ? {} : { msg_type: msgType }),
        ...(callType === 'all' ? {} : { call_type: callType }),
      },
      session,
      options.signal,
    )
    const messages = listValue(data.records).map(raw => this.wechatMessage(raw))
    const hasMore = data.has_more === true
    const nextOffset = numberValue(data.next_offset) || offset + messages.length
    return {
      conversationRef,
      messages,
      total: numberValue(data.total),
      hasMore,
      ...(hasMore && nextOffset > offset
        ? { nextCursor: await this.sealWechatCursor(session.userId, scope, nextOffset) }
        : {}),
    }
  }

  async getWechatConversationDetail(
    conversationRef: string,
    options: { signal?: AbortSignal } = {},
  ): Promise<ArkmeWechatConversationDetail> {
    const session = await this.runtime.requireSession()
    const conversation = await this.openWechatConversationRef(conversationRef, session.userId)
    const data = await this.runtime.authenticatedRelationPost<Record<string, unknown>>(
      '/api/v1/entity/wechat-import-conversation-detail',
      { import_session_key: conversation.importSessionKey },
      session,
      options.signal,
    )
    const remark = optionalString(data.remark)
    const nickname = optionalString(data.nickname)
    const wechatAlias = optionalString(data.wechat_alias)
    const wechatId = optionalString(data.wechat_id)
    const groupOwnerName = optionalString(data.group_owner_name)
    const firstSendAtMillis = optionalPositiveNumber(data.first_send_at)
    const lastSendAtMillis = optionalPositiveNumber(data.last_send_at)
    const importedAtMillis = optionalPositiveNumber(data.imported_at)
    const commonGroupCount = optionalPositiveNumber(data.common_group_count)
    const groupMemberCount = optionalPositiveNumber(data.group_member_count)
    const groupCommonFriendCount = optionalPositiveNumber(data.group_common_friend_count)
    return {
      conversationRef,
      name: optionalString(data.name) ?? remark ?? nickname ?? '未命名微信会话',
      ...(remark === undefined ? {} : { remark }),
      ...(nickname === undefined ? {} : { nickname }),
      isGroup: booleanValue(data.ext_is_group),
      ...(wechatAlias === undefined ? {} : { wechatAlias }),
      ...(wechatId === undefined ? {} : { wechatId }),
      messageCount: numberValue(data.message_count),
      voiceCount: numberValue(data.voice_count),
      imageCount: numberValue(data.image_count),
      emojiCount: numberValue(data.emoji_count),
      videoCount: numberValue(data.video_count),
      ...(firstSendAtMillis === undefined ? {} : { firstSendAtMillis }),
      ...(lastSendAtMillis === undefined ? {} : { lastSendAtMillis }),
      ...(importedAtMillis === undefined ? {} : { importedAtMillis }),
      ...(commonGroupCount === undefined ? {} : { commonGroupCount }),
      ...(groupOwnerName === undefined ? {} : { groupOwnerName }),
      ...(groupMemberCount === undefined ? {} : { groupMemberCount }),
      ...(groupCommonFriendCount === undefined ? {} : { groupCommonFriendCount }),
    }
  }

  async listWechatGroupMembers(
    conversationRef: string,
    options: { limit?: number; cursor?: string; signal?: AbortSignal } = {},
  ): Promise<ArkmeWechatGroupMemberPage> {
    const session = await this.runtime.requireSession()
    const conversation = await this.openWechatConversationRef(conversationRef, session.userId)
    const limit = Math.min(100, Math.max(1, Math.trunc(options.limit ?? 50)))
    const scope = `group-members:${conversation.importSessionKey}`
    const offset = await this.wechatOffset(options.cursor, session.userId, scope)
    const data = await this.runtime.authenticatedRelationPost<Record<string, unknown>>(
      '/api/v1/entity/wechat-import-group-members/list',
      { import_session_key: conversation.importSessionKey },
      session,
      options.signal,
    )
    const members = [
      ...listValue(data.members).map(raw => this.wechatGroupMember(raw, true)),
      ...listValue(data.inactive_speakers).map(raw => this.wechatGroupMember(raw, false)),
    ]
    const page = members.slice(offset, offset + limit)
    const nextOffset = offset + page.length
    const hasMore = nextOffset < members.length
    return {
      conversationRef,
      members: page,
      total: numberValue(data.total_speakers) || members.length,
      hasMore,
      ...(hasMore ? { nextCursor: await this.sealWechatCursor(session.userId, scope, nextOffset) } : {}),
    }
  }

  async listWechatPhones(
    options: { limit?: number; cursor?: string; signal?: AbortSignal } = {},
  ): Promise<ArkmeWechatPhonePage> {
    const session = await this.runtime.requireSession()
    const limit = Math.min(50, Math.max(1, Math.trunc(options.limit ?? 20)))
    const scope = 'phones'
    const offset = await this.wechatOffset(options.cursor, session.userId, scope)
    const data = await this.runtime.authenticatedRelationPost<Record<string, unknown>>(
      '/api/v1/entity/wechat-import-phones/list',
      { limit, offset },
      session,
      options.signal,
    )
    const phones = listValue(data.phones).map(raw => {
      const item = objectValue(raw)
      const likelyOwner = optionalString(item.likely_owner)
      const reason = optionalString(clippedText(item.reason, 500))
      const registeredNickname = optionalString(item.registered_nick_name)
      const location = optionalString(item.phone_location_label)
      const taskStatus = optionalString(item.task_status)
      const evidence = listValue(item.evidence).slice(0, 2).map(rawEvidence => {
        const value = objectValue(rawEvidence)
        const why = optionalString(clippedText(value.why, 200))
        const content = optionalString(clippedText(value.content, 500))
        const sentAtMillis = optionalPositiveNumber(value.send_at)
        return {
          ...(why === undefined ? {} : { why }),
          ...(content === undefined ? {} : { content }),
          ...(sentAtMillis === undefined ? {} : { sentAtMillis }),
        }
      })
      return {
        phone: stringValue(item.phone).trim(),
        ...(likelyOwner === undefined ? {} : { likelyOwner }),
        ...(typeof item.confidence === 'number' && Number.isFinite(item.confidence)
          ? { confidence: item.confidence }
          : {}),
        ...(reason === undefined ? {} : { reason }),
        occurrenceCount: numberValue(item.record_count),
        lastSeenAtMillis: numberValue(item.last_send_at),
        evidence,
        isRegistered: booleanValue(item.is_registered),
        ...(registeredNickname === undefined ? {} : { registeredNickname }),
        ...(location === undefined ? {} : { location }),
        ...(taskStatus === undefined ? {} : { taskStatus }),
      }
    }).filter(item => item.phone !== '')
    const hasMore = data.has_more === true
    const nextOffset = numberValue(data.next_offset) || offset + phones.length
    return {
      phones,
      total: numberValue(data.total),
      hasMore,
      ...(hasMore && nextOffset > offset
        ? { nextCursor: await this.sealWechatCursor(session.userId, scope, nextOffset) }
        : {}),
    }
  }

  async listWechatCommonGroups(
    options: { limit?: number; cursor?: string; signal?: AbortSignal } = {},
  ): Promise<ArkmeWechatCommonGroupPage> {
    const session = await this.runtime.requireSession()
    const limit = Math.min(50, Math.max(1, Math.trunc(options.limit ?? 20)))
    const scope = 'common-groups'
    const offset = await this.wechatOffset(options.cursor, session.userId, scope)
    const data = await this.runtime.authenticatedRelationPost<Record<string, unknown>>(
      '/api/v1/entity/wechat-import-common-groups/list',
      { limit, offset },
      session,
      options.signal,
    )
    const friends = []
    for (const raw of listValue(data.friends)) {
      const item = objectValue(raw)
      const sampleConversationRefs = await Promise.all(listValue(item.sample_group_keys)
        .map(key => stringValue(key).trim())
        .filter(key => key !== '')
        .map(key => this.sealWechatConversationRef(session.userId, key)))
      const lastSendAtMillis = optionalPositiveNumber(item.last_send_at)
      friends.push({
        name: optionalString(item.name) ?? '未命名微信联系人',
        commonGroupCount: numberValue(item.common_group_count),
        ...(lastSendAtMillis === undefined ? {} : { lastSendAtMillis }),
        sampleConversationRefs,
      })
    }
    const hasMore = data.has_more === true
    const nextOffset = numberValue(data.next_offset) || offset + friends.length
    return {
      friends,
      total: numberValue(data.total),
      hasMore,
      ...(hasMore && nextOffset > offset
        ? { nextCursor: await this.sealWechatCursor(session.userId, scope, nextOffset) }
        : {}),
    }
  }

  async listWechatMoneyFlows(
    options: { limit?: number; cursor?: string; signal?: AbortSignal } = {},
  ): Promise<ArkmeWechatMoneyFlowPage> {
    const session = await this.runtime.requireSession()
    const limit = Math.min(50, Math.max(1, Math.trunc(options.limit ?? 20)))
    const scope = 'money-flows'
    const offset = await this.wechatOffset(options.cursor, session.userId, scope)
    const data = await this.runtime.authenticatedRelationPost<Record<string, unknown>>(
      '/api/v1/entity/wechat-import-money-flows/list',
      { limit, offset },
      session,
      options.signal,
    )
    const moneyFlows: ArkmeWechatMoneyFlow[] = []
    for (const raw of listValue(data.records)) {
      const item = objectValue(raw)
      const importSessionKey = stringValue(item.import_session_key).trim()
      moneyFlows.push({
        ...(importSessionKey === '' ? {} : {
          conversationRef: await this.sealWechatConversationRef(session.userId, importSessionKey),
        }),
        content: clippedText(item.content, 1_500),
        senderName: optionalString(item.sender_display_name) ?? (booleanValue(item.sender_is_self) ? '我' : '未知发送者'),
        isMe: booleanValue(item.sender_is_self),
        sentAtMillis: numberValue(item.send_at ?? item.created_at),
      })
    }
    const hasMore = data.has_more === true
    const nextOffset = numberValue(data.next_offset) || offset + moneyFlows.length
    return {
      moneyFlows,
      total: numberValue(data.total),
      hasMore,
      ...(hasMore && nextOffset > offset
        ? { nextCursor: await this.sealWechatCursor(session.userId, scope, nextOffset) }
        : {}),
    }
  }

  async listWechatLocations(
    options: { limit?: number; cursor?: string; signal?: AbortSignal } = {},
  ): Promise<ArkmeWechatLocationPage> {
    const session = await this.runtime.requireSession()
    const limit = Math.min(100, Math.max(1, Math.trunc(options.limit ?? 30)))
    const scope = 'locations'
    const offset = await this.wechatOffset(options.cursor, session.userId, scope)
    const data = await this.runtime.authenticatedRelationPost<Record<string, unknown>>(
      '/api/v1/entity/wechat-import-location-entries',
      {},
      session,
      options.signal,
    )
    const locations: ArkmeWechatLocation[] = []
    for (const raw of listValue(data.entry_ls)) {
      const item = objectValue(raw)
      const conversation = objectValue(item.conversation)
      const importSessionKey = stringValue(item.import_session_key ?? conversation.import_session_key).trim()
      const poiName = optionalString(item.poi_name)
      const address = optionalString(item.address)
      const senderName = optionalString(item.sender_display_name)
      const sentAtMillis = optionalPositiveNumber(item.send_at)
      locations.push({
        ...(importSessionKey === '' ? {} : {
          conversationRef: await this.sealWechatConversationRef(session.userId, importSessionKey),
        }),
        conversationName: optionalString(conversation.name) ?? '未命名微信会话',
        entryType: optionalString(item.entry_type) ?? 'location',
        latitude: numberValue(item.lat),
        longitude: numberValue(item.lon),
        ...(poiName === undefined ? {} : { poiName }),
        ...(address === undefined ? {} : { address }),
        ...(senderName === undefined ? {} : { senderName }),
        isMe: booleanValue(item.sender_is_self),
        ...(sentAtMillis === undefined ? {} : { sentAtMillis }),
      })
    }
    const page = locations.slice(offset, offset + limit)
    const nextOffset = offset + page.length
    const hasMore = nextOffset < locations.length
    return {
      locations: page,
      total: locations.length,
      hasMore,
      ...(hasMore ? { nextCursor: await this.sealWechatCursor(session.userId, scope, nextOffset) } : {}),
    }
  }

  async listImportBatches(signal?: AbortSignal): Promise<Record<string, unknown>> {
    const session = await this.runtime.requireSession()
    const raw = await this.runtime.authenticatedDataPost<Record<string, unknown>>(
      '/api/v1/import/history',
      { user_id: session.userId, page: 1, page_size: 50 },
      session,
      signal,
    )
    const list = Array.isArray(raw.items) ? raw.items : Array.isArray(raw.list) ? raw.list : []
    return { items: list }
  }

  async deleteImportBatch(batchId: string, signal?: AbortSignal): Promise<Record<string, unknown>> {
    const session = await this.runtime.requireSession()
    const id = batchId.trim()
    if (id === '' || id.length > 128) {
      throw new ArkmePluginError('wechat-import-invalid-param', '批次标识无效', false, 400)
    }
    const extractToken = (raw: Record<string, unknown>): string => {
      const direct = stringValue(raw.confirm_token).trim()
      if (direct !== '') return direct
      const result = objectValue(raw.result)
      return stringValue(result.confirm_token).trim()
    }
    const preview = await this.runtime.authenticatedDataPost<Record<string, unknown>>(
      '/api/v1/import/history/delete/preview',
      { batch_id: id },
      session,
      signal,
    )
    let confirmToken = extractToken(preview)
    for (let attempt = 0; confirmToken === '' && attempt < 15; attempt += 1) {
      signal?.throwIfAborted()
      await new Promise(resolve => setTimeout(resolve, 500))
      const status = await this.runtime.authenticatedDataPost<Record<string, unknown>>(
        '/api/v1/import/history/delete/preview/status',
        { batch_id: id },
        session,
        signal,
      )
      confirmToken = extractToken(status)
      const taskStatus = stringValue(status.task_status).toLowerCase()
      if (confirmToken === '' && (taskStatus === 'failed' || taskStatus === 'canceled')) {
        throw new ArkmePluginError('wechat-import-delete-preview-failed', '删除预检失败，请稍后重试', true, 502)
      }
    }
    if (confirmToken === '') {
      throw new ArkmePluginError('wechat-import-delete-preview-timeout', '删除预检超时，请稍后重试', true, 504)
    }
    return await this.runtime.authenticatedDataPost<Record<string, unknown>>(
      '/api/v1/import/history/delete/execute',
      { batch_id: id, confirm_token: confirmToken, extra_confirm: true },
      session,
      signal,
    )
  }

  private wechatMessage(raw: unknown): ArkmeWechatMessage {
    const item = objectValue(raw)
    const msgType = numberValue(item.msg_type)
    const mediaDuration = optionalPositiveNumber(item.media_duration)
    const mimeType = optionalString(item.mime_type)
    const isMe = booleanValue(item.sender_is_self)
    return {
      content: clippedText(item.content, 1_500),
      senderName: optionalString(item.sender_display_name) ?? (isMe ? '我' : '未知发送者'),
      isMe,
      sentAtMillis: numberValue(item.send_at ?? item.created_at),
      messageType: WECHAT_MESSAGE_TYPES[msgType] ?? `other_${String(msgType)}`,
      hasMedia: stringValue(item.oss_key).trim() !== '' || stringValue(item.media_path).trim() !== '',
      ...(mediaDuration === undefined ? {} : { mediaDuration }),
      ...(mimeType === undefined ? {} : { mimeType }),
    }
  }

  private wechatGroupMember(raw: unknown, defaultIsInGroup: boolean): ArkmeWechatGroupMember {
    const item = objectValue(raw)
    const lastSendAtMillis = optionalPositiveNumber(item.last_send_at)
    return {
      name: optionalString(item.name) ?? '未命名群成员',
      messageCount: numberValue(item.message_count),
      ...(lastSendAtMillis === undefined ? {} : { lastSendAtMillis }),
      isOwner: booleanValue(item.is_owner),
      isFriend: booleanValue(item.is_friend),
      isMe: booleanValue(item.is_self),
      isInGroup: item.is_in_group === undefined ? defaultIsInGroup : booleanValue(item.is_in_group),
    }
  }

  private async sealWechatConversationRef(userId: number, importSessionKey: string): Promise<string> {
    const payload = encodeOpaqueJson({ version: 1, userId, importSessionKey } satisfies ArkmeWechatConversationRefPayload)
    const signature = createHmac('sha256', await this.runtime.stateStore.uniqueCode()).update(payload).digest('base64url')
    return `arkme-wechat-conversation-v1.${payload}.${signature}`
  }

  private async openWechatConversationRef(
    conversationRef: string,
    expectedUserId: number,
  ): Promise<ArkmeWechatConversationRefPayload> {
    const parts = conversationRef.trim().split('.')
    if (parts.length !== 3 || parts[0] !== 'arkme-wechat-conversation-v1') {
      throw new ArkmePluginError('wechat-conversation-ref-invalid', '微信会话引用无效，请先重新查询微信会话列表', false)
    }
    const payload = parts[1] ?? ''
    const supplied = Buffer.from(parts[2] ?? '', 'base64url')
    const expected = createHmac('sha256', await this.runtime.stateStore.uniqueCode()).update(payload).digest()
    if (supplied.length !== expected.length || !timingSafeEqual(supplied, expected)) {
      throw new ArkmePluginError('wechat-conversation-ref-invalid', '微信会话引用无效，请先重新查询微信会话列表', false)
    }
    let parsed: Record<string, unknown>
    try {
      parsed = objectValue(decodeOpaqueJson(payload))
    } catch (error) {
      throw new ArkmePluginError(
        'wechat-conversation-ref-invalid',
        '微信会话引用无效，请先重新查询微信会话列表',
        false,
        400,
        { cause: error },
      )
    }
    const result: ArkmeWechatConversationRefPayload = {
      version: 1,
      userId: numberValue(parsed.userId),
      importSessionKey: stringValue(parsed.importSessionKey).trim(),
    }
    if (parsed.version !== 1 || result.userId !== expectedUserId || result.importSessionKey === '') {
      throw new ArkmePluginError('wechat-conversation-ref-invalid', '微信会话引用与当前账号不匹配', false, 403)
    }
    return result
  }

  private async sealWechatCursor(userId: number, scope: string, offset: number): Promise<string> {
    const payload = encodeOpaqueJson({ version: 1, userId, scope, offset } satisfies ArkmeWechatCursorPayload)
    const signature = createHmac('sha256', await this.runtime.stateStore.uniqueCode()).update(payload).digest('base64url')
    return `arkme-wechat-cursor-v1.${payload}.${signature}`
  }

  private async wechatOffset(cursor: string | undefined, expectedUserId: number, expectedScope: string): Promise<number> {
    if (cursor === undefined || cursor.trim() === '') return 0
    const parts = cursor.trim().split('.')
    if (parts.length !== 3 || parts[0] !== 'arkme-wechat-cursor-v1') {
      throw new ArkmePluginError('wechat-cursor-invalid', '微信数据分页游标无效，请从第一页重新查询', false)
    }
    const payload = parts[1] ?? ''
    const supplied = Buffer.from(parts[2] ?? '', 'base64url')
    const expected = createHmac('sha256', await this.runtime.stateStore.uniqueCode()).update(payload).digest()
    if (supplied.length !== expected.length || !timingSafeEqual(supplied, expected)) {
      throw new ArkmePluginError('wechat-cursor-invalid', '微信数据分页游标无效，请从第一页重新查询', false)
    }
    let parsed: Record<string, unknown>
    try {
      parsed = objectValue(decodeOpaqueJson(payload))
    } catch (error) {
      throw new ArkmePluginError(
        'wechat-cursor-invalid',
        '微信数据分页游标无效，请从第一页重新查询',
        false,
        400,
        { cause: error },
      )
    }
    const result: ArkmeWechatCursorPayload = {
      version: 1,
      userId: numberValue(parsed.userId),
      scope: stringValue(parsed.scope),
      offset: numberValue(parsed.offset),
    }
    if (parsed.version !== 1 || result.userId !== expectedUserId || result.scope !== expectedScope
      || !Number.isSafeInteger(result.offset) || result.offset < 0) {
      throw new ArkmePluginError('wechat-cursor-invalid', '微信数据分页游标与当前查询不匹配', false, 403)
    }
    return result.offset
  }
}
