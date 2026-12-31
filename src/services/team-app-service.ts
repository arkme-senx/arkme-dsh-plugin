// PARITY_SPEC: docs/feature-parity/chat-world-update-card.md
import { ConversationRecallOwner, recallUnavailableError } from './conversation-recall-service.js'
import { TimelineTokenCodec } from './timeline-token.js'
import { isBackendRouteUnavailable } from './service-error.js'
// PARITY_SPEC: docs/feature-parity/team-group-owner.md (跨端对齐必读：团队管理员设置、外部团队邀请、团队群待处理邀请与能力判定)
import {TeamMemberAddition} from './team-member-addition.js'
import { teamHistoryOperation, teamHistoryChunk, type TeamHistoryAdapter } from './team-history-service.js'
import type { TeamHistoryAction, TeamHistoryOptions } from '../team-history-contract.js'
import { GroupRepresentationCodec, readTeamRepresentationDisplay } from './group-representation.js'
import { readTeamRecordMetadata, readTeamEditMetadata, decodeTeamMessageSnapshot } from '../team-snapshot-contract.js'
import { encodeMentionMetadata } from './mention-metadata-codec.js'
import {GroupTeamMentionCodec} from './group-team-mention.js'
import { BUILTIN_TEAM_TEMPLATES_CATALOG, MAX_TEAM_RECOMMENDED_ENTRIES, MAX_USER_SHORTCUT_PINS, normalizeTeamScene, sanitizeRecommendedEntries, sanitizeShortcutPins, sanitizeTemplatesCatalog, type TeamRecommendedEntriesSnapshot, type TeamTemplateManifest, type UserShortcutPinsSnapshot } from '../team-phase1-contract.js'
import { readTeamFeatureLinks, teamFeatureLinkId, MAX_TEAM_FEATURE_LINKS, type TeamFeatureLinks } from '../team-feature-links-contract.js'
import { TeamEntryPreferenceService, teamEntryCloudKey } from './team-entry-preference-service.js'
import { retainedRecordMentionMetadata } from './record-reedit-mentions.js'
import {projectTeamForward} from '../team-forward-presentation.js'
import { mergeTeamNotificationPolicy, type TeamNotificationPolicy } from '../team-notification-contract.js'
import { arkmeEmojiPlainText, arkmeEmojiTokenSafePrefix } from '../arkme-emoji-text.js'
import { teamMessageProjection } from '../team-message-projection.js'
import type {ArkmeTeamAvatar, ArkmeTeamProfile, ArkmeTeamProfileResult} from '../team-profile-contract.js'
import {squareProfileImage,authorizedStorageURL,imagePresentationIdentity} from './profile-image.js'
import {avatarBackgroundRevalidateIntervalMs,parseTeamPhoneAvatarFallback,trustedAvatarImageUrl} from './avatar-url-policy.js'
import {avatarThumbnailStorageKey,createAvatarThumbnail} from './media-service.js'
import { createHash, createHmac } from 'node:crypto'
import { EncryptedReferenceCodec } from '../encrypted-reference.js'
import { recordOwnerId, stringifyOwnerJson } from '../record-owner-id.js'
import type { TeamMemberAvatarPort, TeamServicePort } from './team-service.js'
import type { ArkmeSessionCredentials } from '../keychain-store.js'
import type { ArkmeTeam, ArkmeTeamRole, ArkmeDirectoryPage } from '../types.js'
import type { TeamAvatarDescriptor, TeamChannel, TeamConversation, TeamConversationPreview, TeamIdentity, TeamMessage, TeamPeerTeam, TeamSide, TeamTimeline, TeamWorldPost, TeamAppOperation, TeamMembers } from '../team-app-contract.js'
import { TEAM_AVATAR_CACHE_BATCH_SIZE, TEAM_AVATAR_MANIFEST_LIMIT, TEAM_MEDIA_THUMB_BATCH_MAX_BYTES, TEAM_MEDIA_THUMB_BATCH_SIZE, TEAM_MEMBER_NICKNAME_MAX_RUNES, isBlankTeamNicknameInput, sanitizeTeamMemberNickname, type TeamAvatarCacheHit, type TeamMediaThumbCacheHit, type TeamMemberNicknameUpdateResult } from '../team-app-contract.js'
import { InMemoryMediaThumbnailCache, type MediaThumbnailEntry, type MediaThumbnailStorePort } from '../media-thumbnail-cache.js'
import { GALLERY_THUMBNAIL_MAX_INPUT_BYTES, deriveGalleryThumbnail } from './media-thumbnail-deriver.js'
import { validTeamOutboundRecipient } from '../team-outbound-contract.js'
import type { TeamGroupContext, TeamGroupPending, TeamGroupJoinContext, TeamGroupCommandResult, TeamPublicCard } from '../team-group-contract.js'
import { ArkmePluginError, ArkmeUpstreamResponseError, fetchWithRuntimePool, objectValue, stringValue, type ServiceRuntime } from './service.js'
import { invalidatesMemberSnapshot } from '../member-directory.js'
import {
  ARKME_GROUP_MEMBER_PRESENCE_MAX_TARGETS,
  ARKME_PRESENCE_BATCH_CHUNK_SIZE,
  isArkmePresenceDisplayModeActive,
  parseArkmeCounterpartPresence,
} from '../presence.js'
import type { ArkmeGroupMemberPresenceBatch } from '../types.js'
import { quoteSourceContent, quoteCanonicalText, quoteMatchesCanonical, readMessageQuote } from '../message-quote.js'
import { readTeamUnderlineSnapshot, underlineId, type MessageUnderlineChange } from '../message-annotations.js'
import { arkmePeerMemberType } from '../peer-membership.js'
import type { ChatService } from './chat-service.js'
import { arkmeChatActivityPreview, arkmeActivityPreviewWins } from '../chat-activity-preview.js'
import {
  ARKME_COUNTERPART_RECALLED_MESSAGE_PREVIEW,
  ARKME_PROTECTED_MESSAGE_PREVIEW,
  ARKME_SELF_RECALLED_MESSAGE_PREVIEW,
  compactVisiblePreviewText,
  formatRecallPolicyUpdatedPreview,
  formatWorldAlertPreviewText,
  isArkmeMutedPreviewText,
  normalizeLatestPreviewState,
  normalizePreviewDisplayText,
  resolveArkmeMessagePreview,
} from '../message-preview.js'
import { chatUnreadMentionKind, chatUnreadMentionState, type SourceService, type ArkmeGroupAvatarSnapshotProjection } from './source-service.js'
import type { TeamMemberCandidatePort, TeamMemberCandidatePage, TeamMemberCandidateSource, TeamMemberAddResult } from '../team-member-add-contract.js'
import { remapLongArticleAssets } from '../long-article-content.js'
import { parseArkmeMailCardMetadata } from '../mail-card-metadata.js'
import { sharedAttachments, sharedAttachmentAt, sharedContentBlock, sharedForwardPreview } from '../team-external-chat-presentation.js'

const obj = objectValue
const str = stringValue
function teamRecordPreview(raw: unknown, viewerUserId = 0): string {
  return resolveArkmeMessagePreview(obj(raw), viewerUserId).text
}

function projectTeamConversationPreview(
  raw: Record<string, unknown>,
  side: TeamSide,
  viewerUserId: number,
): TeamConversationPreview {
  const status = str(raw.status)
  const lowerStatus = status.toLowerCase()
  const rawText = str(raw.text)
  const templateKind = num(raw.template_kind ?? raw.templateKind)
  const eventKind = str(raw.event_kind ?? raw.eventKind)
  const recallPolicyMode = str(raw.recall_policy_mode ?? raw.recallPolicyMode)
  const recallOwn = raw.recall_own === true || raw.recallOwn === true || raw.own === true
  // External visitors converse with the Team entity; never leak individual member nicknames.
  const recallSenderName = side === 'team' && !recallOwn
    ? compactVisiblePreviewText(str(raw.recall_sender_name ?? raw.recallSenderName ?? raw.sender_nickname ?? raw.senderNickname ?? raw.sender_name ?? raw.senderName))
    : ''

  let summary: string | undefined
  if (lowerStatus === 'recalled') {
    summary = recallOwn
      ? ARKME_SELF_RECALLED_MESSAGE_PREVIEW
      : side === 'team' && recallSenderName !== ''
        ? arkmeEmojiTokenSafePrefix(`${recallSenderName}撤回了一条消息`, 300)
        : ARKME_COUNTERPART_RECALLED_MESSAGE_PREVIEW
  } else if (lowerStatus === 'protected' || lowerStatus === 'hidden') {
    summary = ARKME_PROTECTED_MESSAGE_PREVIEW
  } else if (lowerStatus === '' || lowerStatus === 'available') {
    if (eventKind.toLowerCase() === 'recall_policy' || recallPolicyMode !== '') {
      summary = formatRecallPolicyUpdatedPreview(recallPolicyMode)
    } else if (raw.record != null && Object.keys(obj(raw.record)).length > 0) {
      const record = { ...obj(raw.record) }
      if (record.template_kind === undefined && record.templateKind === undefined && templateKind > 0) {
        record.template_kind = templateKind
      }
      if (record.display_kind === undefined && record.displayKind === undefined && raw.display_kind !== undefined) {
        record.display_kind = raw.display_kind
      }
      const resolved = teamRecordPreview(record, viewerUserId)
      summary = resolved || (rawText ? normalizePreviewDisplayText(rawText, { maxLength: 300 }) : '')
    } else if (rawText !== '') {
      if (rawText.startsWith('[世界动态]')) {
        summary = formatWorldAlertPreviewText(rawText)
      } else {
        const normalized = normalizePreviewDisplayText(rawText, { maxLength: 300 })
        if (normalized !== rawText) summary = normalized
      }
    }
  }

  return {
    text: rawText,
    status,
    ...(typeof raw.retryable === 'boolean' ? { retryable: raw.retryable } : {}),
    hasMedia: raw.has_media === true,
    templateKind,
    ...(summary !== undefined ? { summary } : {}),
    ...(eventKind !== '' ? { eventKind } : {}),
    ...(recallPolicyMode !== '' ? { recallPolicyMode } : {}),
    ...(recallOwn ? { recallOwn: true } : {}),
    ...(recallSenderName !== '' ? { recallSenderName } : {}),
  }
}
const num = (v: unknown): number => typeof v === 'number' && Number.isSafeInteger(v) ? v : 0
const list = (v: unknown): Record<string, unknown>[] => Array.isArray(v) ? v.map(obj) : []
const role = (v: unknown): ArkmeTeamRole => v === 1 ? 'owner' : v === 2 ? 'admin' : 'member'
function notificationPolicy(raw: unknown, required = false): TeamNotificationPolicy {
  if (raw === undefined && !required) return {muted:false,policyVersion:0,notifyAfterSeq:0}
  const value = obj(raw)
  if (typeof value.muted !== 'boolean' || !Number.isSafeInteger(value.policy_version) || Number(value.policy_version) < 0 ||
      !Number.isSafeInteger(value.notify_after_seq) || Number(value.notify_after_seq) < 0) throw invalid()
  return {muted:value.muted,policyVersion:num(value.policy_version),notifyAfterSeq:num(value.notify_after_seq)}
}
function receiptCounts(raw: unknown) {
  const v = obj(raw), keys = ['recipient_count', 'read_count', 'unread_count'] as const
  if (keys.some(k => !Number.isSafeInteger(v[k]) || Number(v[k]) < 0) || Number(v.read_count) + Number(v.unread_count) !== Number(v.recipient_count)) throw new ArkmePluginError('team-receipts-incomplete', '阅读状态返回不完整，请重试', true, 502)
  return {total: Number(v.recipient_count), read: Number(v.read_count), unread: Number(v.unread_count)}
}
const invalid = (cause?: unknown) => new ArkmePluginError('team-reference-invalid', '团队消息引用无效，请重新打开', false, 409, { cause })
const reasons: Record<string, string> = {
  team_group_forbidden:'你已无权访问或操作该团队群，请重新打开',team_group_membership_stale:'团队群资格已变化，请刷新后重试',invalid_team_group_request:'团队群请求无效',team_group_request_conflict:'同一入群请求的内容不一致，请核对原请求',
  feature_links_forbidden: '仅团队所有者或管理员可管理团队入口',
  invalid_feature_links: '请检查入口名称和网址',
  feature_links_request_conflict: '重试内容已变化，请重新加载团队入口',
  feature_links_version_conflict: '团队入口已被其他人修改，请重新加载后核对',
  snapshot_expired: '历史内容已变化或结果已过期，请重新查询', cursor_invalid: '历史分页已失效，请重新查询', cancelled: '导出已取消',
  invalid_recipient: '请选择当前可联系的团队外部真人用户',
  external_chat_not_accessible: '这段对外私聊已不可访问，请检查共享状态与团队资格',
  invalid_external_chat: '对外私聊请求无效，请重新打开',
  conversation_blocked: '此对话已被屏蔽，双方暂时不能发送或编辑消息',
  official_unavailable: '暂时无法联系作者，请稍后重试',
  member_management_forbidden: '仅当前团队所有者或管理员可添加成员', request_conflict: '同一批次的成员不一致，请核对原批次', snapshot_stale: '团队成员已变化，请重新加载',
  not_owner:'仅团队所有者可以编辑资料', profile_edit_rejected:'本次编辑已过期，请重新打开编辑', invalid_team_profile:'团队资料无效',
  message_recalled:'消息已撤回', message_not_published:'消息尚未发布，请取消发送',
  entry_preference_version_conflict: '入口设置已在其他设备变化，请核对后重试',
  not_accessible: '你已无权访问该团队消息，请刷新列表', channel_paused: '团队已暂停接收新消息',
  reply_conflict: '服务暂时不可用，请使用原请求重试',
  version_conflict: '内容已被更新，请重新读取后编辑',
 content_too_large: '选中内容过大，请减少消息数量后重试',
  idempotency_conflict: '同一发送请求的内容不一致，请核对发送结果', invalid_request: '请求内容无效',
  annotation_limit:'这条消息的共享标记已达上限，请先取消不需要的标记',
  rate_limited: '操作过于频繁，请稍后使用原请求重试',
  dependency_unavailable: '服务暂时不可用，请使用原请求重试', approval_required: '已启用加入审批', already_member: '你已经是团队成员',
}

// Publication and frozen-capture persistence are separate acknowledgements.
function requireFrozenMetadataSaved(data: Record<string, unknown>, required: boolean): void {
  if (required && data.state === 'published' && data.metadata_saved !== true) {
    throw new ArkmePluginError('team-dependency_unavailable', reasons.dependency_unavailable!, true, 503, {writeOutcomeUnknown:true})
  }
}

/** App business adapter. Never uses Team OpenAPI or stores Chat session state. */
type TeamOwnerPost=(path:string,body?:Record<string,unknown>,read?:boolean,wire?:{stringIdFields?:readonly string[]})=>Promise<Record<string,unknown>>

export class TeamAppService {
  private readonly entryPreferences: TeamEntryPreferenceService
  private readonly policies = new Map<string,TeamNotificationPolicy>()
  private policy(raw:unknown, actor:number, uid:string, required=false):TeamNotificationPolicy {
    const key=`${actor}:${uid}`, next=mergeTeamNotificationPolicy(this.policies.get(key),notificationPolicy(raw,required))
    this.policies.set(key,next)
    while(this.policies.size>2048)this.policies.delete(this.policies.keys().next().value!)
    return next
  }
  private readonly codec: EncryptedReferenceCodec
  private readonly memberAvatars = new Map<string, { expires: number; value: { avatarRef?: string; avatarFallback?: import('../types.js').ArkmeGroupAvatarFallback } }>()
  private readonly teamAvatarValidators = new Map<string, { validatedAt: number; etag?: string; lastModified?: string }>()
  private readonly teamAvatarValidatorScopesLoaded = new Set<string>()
  private readonly teamAvatarRevalidations = new Map<string, Promise<void>>()
  private readonly groupAvatarBackgroundFetches = new Map<string, Promise<void>>()
  private readonly fallbackMediaThumbnails = new InMemoryMediaThumbnailCache()
  /** Asset-version-level online verification: `${env}:${actor}:${cacheKey}` -> { scopes, version }. */
  private readonly onlineVerifiedAssets = new Map<string, { scopes: ReadonlySet<string>; version: number }>()
  /** Latest online-observed record version per message or external share seq (`${env}:${actor}:msg:${uid}` or `...:ext:${share}:${seq}`). */
  private readonly latestObservedVersions = new Map<string, { version: number; scopes: ReadonlySet<string> }>()
  private readonly inFlightThumbDerivations = new Map<string, {
    controller: AbortController
    scopes: ReadonlySet<string>
    version: number
    joiners: number
    promise: Promise<{ data: Uint8Array; mimeType: string; width: number; height: number; variant: 'thumb' | 'original' }>
  }>()
  private readonly activeScopeControllers = new Set<{
    prefix: string
    scopes: ReadonlySet<string>
    version: number
    controller: AbortController
  }>()
  /** Monotonic revocation clock so delayed page/locate/external.page responses can never re-verify scopes revoked while in flight. */
  private revocationSeq = 0
  private compactedRevocationSeq = 0
  private readonly accountRevokedAtSeq = new Map<string, number>()
  private readonly scopeRevokedAtSeq = new Map<string, number>()
  private readonly hardwareDoorRequiresNoCache = new Map<string, { capabilitiesVersion: string; doorOpenRequiresDoorNo: boolean }>()
  private teamDirectory?: Pick<TeamServicePort, 'listMembers'>
  private selfNicknameListener?: (event: { teamKey: string }) => void
  private rememberHardwareDoorCapability(
    actor: number,
    teamId: number | string,
    deviceId: string,
    capabilitiesVersion: string,
    doorOpenRequiresDoorNo: boolean,
  ): void {
    const key = `${this.runtime.config.environment}:${String(actor)}:${String(teamId)}:${deviceId}`
    if (this.hardwareDoorRequiresNoCache.has(key)) this.hardwareDoorRequiresNoCache.delete(key)
    this.hardwareDoorRequiresNoCache.set(key, { capabilitiesVersion, doorOpenRequiresDoorNo })
    while (this.hardwareDoorRequiresNoCache.size > 256) {
      const oldest = this.hardwareDoorRequiresNoCache.keys().next().value
      if (oldest === undefined) break
      this.hardwareDoorRequiresNoCache.delete(oldest)
    }
  }
  private lookupHardwareDoorRequiresNo(
    actor: number,
    teamId: number | string,
    deviceId: string,
    expectedCapabilitiesVersion: string,
  ): boolean | undefined {
    const key = `${this.runtime.config.environment}:${String(actor)}:${String(teamId)}:${deviceId}`
    const cached = this.hardwareDoorRequiresNoCache.get(key)
    if (!cached || cached.capabilitiesVersion !== expectedCapabilitiesVersion) return undefined
    return cached.doorOpenRequiresDoorNo
  }
  private forgetHardwareDoorCapability(
    actor: number,
    teamId: number | string,
    deviceId: string,
  ): void {
    this.hardwareDoorRequiresNoCache.delete(`${this.runtime.config.environment}:${String(actor)}:${String(teamId)}:${deviceId}`)
  }
  constructor(private readonly runtime: ServiceRuntime, private readonly avatars: TeamMemberAvatarPort,
    private readonly privateChat?: Pick<ChatService, 'openPrivateChatFromUser'> & Partial<Pick<ChatService, 'chatSharedRecordingPreview'|'readSourceAround'>>,
    private readonly contacts?: Pick<SourceService, 'privateRemarksByUserIds'> & Partial<Pick<SourceService, 'openSourceRef'|'sealSourceRef'|'sourceItem'|'groupDirectoryAvatars'|'cachedGroupDirectoryAvatars'|'chatDirectorySourceKey'>>,
    private readonly memberCandidates?: TeamMemberCandidatePort,
 private readonly outboundTargets?: import('../team-outbound-contract.js').TeamOutboundTargetPort) {
    this.codec = new EncryptedReferenceCodec(() => runtime.stateStore.uniqueCode(), invalid)
    this.entryPreferences = new TeamEntryPreferenceService(runtime.stateStore, { open: (kind, ref, actor) => this.open(kind, ref, actor), seal: (kind, value, actor) => this.ref(kind, value, actor) })

  }
  attachTeamDirectory(port: Pick<TeamServicePort, 'listMembers'>): void {
    this.teamDirectory = port
  }
  attachSelfNicknameListener(listener: (event: { teamKey: string }) => void): void {
    this.selfNicknameListener = listener
  }
  clearAccountMediaState(userIds: readonly number[]): void {
    const env = this.runtime.config.environment
    const revokeError = new ArkmePluginError('team-not_accessible', '附件已失效或无权访问，请刷新消息', false, 403)
    const seq = ++this.revocationSeq
    for (const userId of userIds) {
      const prefix = `${env}:${String(userId)}:`
      this.accountRevokedAtSeq.set(`${env}:${String(userId)}`, seq)
      for (const key of this.onlineVerifiedAssets.keys()) {
        if (key.startsWith(prefix)) this.onlineVerifiedAssets.delete(key)
      }
      for (const key of this.latestObservedVersions.keys()) {
        if (key.startsWith(prefix)) this.latestObservedVersions.delete(key)
      }
      for (const [key, entry] of this.inFlightThumbDerivations) {
        if (key.startsWith(prefix)) {
          this.inFlightThumbDerivations.delete(key)
          entry.controller.abort(revokeError)
        }
      }
      for (const entry of [...this.activeScopeControllers]) {
        if (entry.prefix === prefix) {
          this.activeScopeControllers.delete(entry)
          entry.controller.abort(revokeError)
        }
      }
      this.fallbackMediaThumbnails.invalidateAccount(env, userId)
    }
  }
  private wasRevokedSince(actor: number, scopes: readonly string[], startSeq: number): boolean {
    if (startSeq < this.compactedRevocationSeq) return true
    const env = this.runtime.config.environment
    const acctKey = `${env}:${String(actor)}`
    if ((this.accountRevokedAtSeq.get(acctKey) ?? 0) > startSeq) return true
    const prefix = `${acctKey}:`
    for (const scope of scopes) {
      if ((this.scopeRevokedAtSeq.get(`${prefix}${scope}`) ?? 0) > startSeq) return true
    }
    return false
  }
  private mediaThumbStore(): MediaThumbnailStorePort {
    return this.runtime.stateStore.mediaThumbnails ?? this.fallbackMediaThumbnails
  }
  private verifiedAssetKey(actor: number, cacheKey: string): string {
    return `${this.runtime.config.environment}:${String(actor)}:${cacheKey}`
  }
  private observedVersionKey(actor: number, ref: Record<string, unknown>): string | undefined {
    const prefix = `${this.runtime.config.environment}:${String(actor)}:`
    if (ref.share_uid) {
      const shareUid = str(ref.share_uid)
      const seq = num(ref.seq)
      return shareUid && seq > 0 ? `${prefix}ext:${shareUid}:${String(seq)}` : undefined
    }
    const msgUid = str(ref.message_uid)
    return msgUid ? `${prefix}msg:${msgUid}` : undefined
  }
  private recordObservedVersion(actor: number, versionKey: string, version: number, scopes: readonly string[]): void {
    if (version <= 0) return
    const existing = this.latestObservedVersions.get(versionKey)
    if (existing !== undefined && version < existing.version) return
    this.latestObservedVersions.delete(versionKey)
    this.latestObservedVersions.set(versionKey, { version, scopes: new Set(scopes) })
    while (this.latestObservedVersions.size > 8_192) {
      const oldest = this.latestObservedVersions.keys().next().value as string | undefined
      if (oldest === undefined) break
      this.latestObservedVersions.delete(oldest)
    }
  }
  private isMediaVersionCurrent(actor: number, ref: Record<string, unknown>): boolean {
    const versionKey = this.observedVersionKey(actor, ref)
    if (!versionKey) return true
    const latest = this.latestObservedVersions.get(versionKey)
    if (!latest) return true
    return num(ref.record_version) >= latest.version
  }
  private hasOlderVersionInFlightOrVerified(actor: number, itemScope: string, versionKey: string, currentVersion: number): boolean {
    const observed = this.latestObservedVersions.get(versionKey)
    if (observed !== undefined && observed.version < currentVersion) return true
    const prefix = `${this.runtime.config.environment}:${String(actor)}:`
    for (const [vKey, entry] of this.onlineVerifiedAssets) {
      if (vKey.startsWith(prefix) && entry.scopes.has(itemScope) && entry.version < currentVersion) return true
    }
    for (const [fKey, flight] of this.inFlightThumbDerivations) {
      if (fKey.startsWith(prefix) && flight.scopes.has(itemScope) && flight.version < currentVersion) return true
    }
    for (const entry of this.activeScopeControllers) {
      if (entry.prefix === prefix && entry.scopes.has(itemScope) && entry.version < currentVersion) return true
    }
    return false
  }
  private isExternalPageAccessDenied(caught: unknown): boolean {
    return (caught instanceof ArkmeUpstreamResponseError && (str(obj(caught.responseData).reason) === 'not_accessible' || [401, 403, 404].includes(caught.httpStatus)))
      || (caught instanceof ArkmePluginError && ['team-not_accessible', 'auth-http-401', 'auth-http-403'].includes(caught.code))
  }
  private markOnlineAssetVerified(actor: number, cacheKey: string, scopes: readonly string[], version: number): void {
    const key = this.verifiedAssetKey(actor, cacheKey)
    this.onlineVerifiedAssets.delete(key)
    this.onlineVerifiedAssets.set(key, { scopes: new Set(scopes), version })
    while (this.onlineVerifiedAssets.size > 4_096) {
      const oldest = this.onlineVerifiedAssets.keys().next().value as string | undefined
      if (oldest === undefined) break
      this.onlineVerifiedAssets.delete(oldest)
    }
  }
  private isOnlineAssetVerified(actor: number, cacheKey: string): boolean {
    return this.onlineVerifiedAssets.has(this.verifiedAssetKey(actor, cacheKey))
  }
  private revokeTeamThumbScope(actor: number, scopeKey: string, options?: { onlyOlderThanVersion?: number }): void {
    const env = this.runtime.config.environment
    const prefix = `${env}:${String(actor)}:`
    const maxVersion = options?.onlyOlderThanVersion
    const revokeError = new ArkmePluginError('team-not_accessible', '附件已失效或无权访问，请刷新消息', false, 403)
    const olderVersionScopes = new Set<string>()
    const collectVersionScopes = (scopes: ReadonlySet<string>) => {
      if (maxVersion === undefined) return
      for (const s of scopes) {
        if (s.startsWith('team_msg_ver:') || s.startsWith('team_ext_ver:')) olderVersionScopes.add(s)
      }
    }
    for (const [key, entry] of this.onlineVerifiedAssets) {
      if (key.startsWith(prefix) && entry.scopes.has(scopeKey) && (maxVersion === undefined || entry.version < maxVersion)) {
        collectVersionScopes(entry.scopes)
        this.onlineVerifiedAssets.delete(key)
      }
    }
    for (const [key, entry] of this.latestObservedVersions) {
      if (key.startsWith(prefix) && entry.scopes.has(scopeKey) && (maxVersion === undefined || entry.version < maxVersion)) {
        if (maxVersion !== undefined) {
          if (scopeKey.startsWith('team_msg:')) olderVersionScopes.add(`team_msg_ver:${scopeKey.slice('team_msg:'.length)}:${String(entry.version)}`)
          else if (scopeKey.startsWith('team_ext_seq:')) olderVersionScopes.add(`team_ext_ver:${scopeKey.slice('team_ext_seq:'.length)}:${String(entry.version)}`)
        }
        this.latestObservedVersions.delete(key)
      }
    }
    for (const [key, flight] of this.inFlightThumbDerivations) {
      if (key.startsWith(prefix) && flight.scopes.has(scopeKey) && (maxVersion === undefined || flight.version < maxVersion)) {
        collectVersionScopes(flight.scopes)
        this.inFlightThumbDerivations.delete(key)
        flight.controller.abort(revokeError)
      }
    }
    for (const entry of [...this.activeScopeControllers]) {
      if (entry.prefix === prefix && entry.scopes.has(scopeKey) && (maxVersion === undefined || entry.version < maxVersion)) {
        collectVersionScopes(entry.scopes)
        this.activeScopeControllers.delete(entry)
        entry.controller.abort(revokeError)
      }
    }
    if (maxVersion === undefined) {
      const seq = ++this.revocationSeq
      this.scopeRevokedAtSeq.set(`${prefix}${scopeKey}`, seq)
      if (this.scopeRevokedAtSeq.size > 16_384) {
        this.compactedRevocationSeq = seq
        this.scopeRevokedAtSeq.clear()
      }
      try { this.mediaThumbStore().invalidateScope(env, actor, scopeKey) } catch {}
    } else {
      for (const verScope of olderVersionScopes) {
        try { this.mediaThumbStore().invalidateScope(env, actor, verScope) } catch {}
      }
    }
  }
  private teamMediaCacheDescriptor(ref: Record<string, unknown>, actor: number): {
    cacheKey: string
    scopes: string[]
    isExternal: boolean
  } {
    if (ref.share_uid) {
      const shareUid = str(ref.share_uid)
      const seq = String(num(ref.seq))
      const version = String(num(ref.record_version))
      return {
        cacheKey: `team_ext:${shareUid}:${seq}:${version}:${str(ref.file_asset_uid)}:${str(ref.file_uid)}`,
        scopes: [`team_ext:${shareUid}`, `team_ext_seq:${shareUid}:${seq}`, `team_ext_ver:${shareUid}:${seq}:${version}`],
        isExternal: true,
      }
    }
    const side: TeamSide = ref.side === 'external' ? 'external' : 'team'
    const convUid = str(ref.conversation_uid)
    const msgUid = str(ref.message_uid)
    const version = String(num(ref.record_version))
    const snapTag = ref.private_snapshot === true ? 'snap' : 'live'
    const tid = recordOwnerId(ref.team_id)
    return {
      cacheKey: `team_media:${snapTag}:${convUid}:${side}:${msgUid}:${version}:${str(ref.file_asset_uid)}`,
      scopes: [
        `team_conv:${convUid}:${side}`,
        `team_msg:${msgUid}`,
        `team_msg_ver:${msgUid}:${version}`,
        ...(tid ? [`team:${String(tid)}`] : []),
      ],
      isExternal: false,
    }
  }
  private async ref(kind: string, value: Record<string, unknown>, actor: number): Promise<string> {
    return await this.codec.seal(`team-app-${kind}`, { ...value, viewer: actor, environment: this.runtime.config.environment })
  }
  private async open(kind: string, value: unknown, actor: number): Promise<Record<string, unknown>> {
    const decoded = await this.codec.open(`team-app-${kind}`, str(value))
    if (decoded.viewer !== actor || ['member-candidate','member-candidate-cursor','entry-group'].includes(kind) && decoded.environment !== this.runtime.config.environment) throw invalid()
    return decoded
  }
  async worldTeamID(ref: string, actor: number): Promise<import('../record-owner-id.js').RecordOwnerId> {
    const value = await this.open('team', ref, actor), id = recordOwnerId(value.team_id)
    if (!id) throw invalid()
    return id
  }
  async worldTeamRef(id: import('../record-owner-id.js').RecordOwnerId, actor: number): Promise<string> { return this.ref('team', { team_id: id }, actor) }
  private async mapWithControlledConcurrency<T, R>(
    items: readonly T[],
    concurrency: number,
    signal: AbortSignal | undefined,
    fn: (item: T) => Promise<R>,
  ): Promise<R[]> {
    const out: R[] = new Array(items.length)
    for (let i = 0; i < items.length; i += concurrency) {
      signal?.throwIfAborted()
      const slice = items.slice(i, i + concurrency)
      const chunk = await Promise.all(slice.map((item) => fn(item)))
      for (let j = 0; j < chunk.length; j++) {
        out[i + j] = chunk[j]!
      }
    }
    signal?.throwIfAborted()
    return out
  }
  /**
   * Host-only MiniApp grant helper: resolves multiple groups of opaque viewer-scoped `teamRef`s
   * against ONE shared `/api/v1/team/list-mine` membership snapshot so batch multi-scope grants
   * stay consistent even when the cross-grant union exceeds 200 refs. Each group is individually
   * enforced to contain 1..200 valid team refs. NEVER exposes raw numeric `team_id`s to the renderer.
   */
  async resolveMiniAppTeamRefGroups(
    groups: readonly (readonly string[])[],
    signal?: AbortSignal,
  ): Promise<Array<{ teamIds: number[]; validRefsByTeamId: Map<number, string>; teamIdByRef: Map<string, number> }>> {
    if (!Array.isArray(groups) || groups.length === 0) {
      throw new ArkmePluginError('miniapp-grant-team-required', '请至少选择 1 个团队', false, 400)
    }
    const normalizedGroups: string[][] = []
    const uniqueRefs: string[] = []
    const uniqueRefSet = new Set<string>()
    for (const group of groups) {
      if (!Array.isArray(group) || group.length === 0) {
        throw new ArkmePluginError('miniapp-grant-team-required', '请至少选择 1 个团队', false, 400)
      }
      if (group.length > 200) {
        throw new ArkmePluginError('miniapp-grant-team-limit', '单次最多选择 200 个团队', false, 400)
      }
      const cleaned: string[] = []
      for (const rawRef of group) {
        if (typeof rawRef !== 'string' || rawRef.trim() === '') {
          throw new ArkmePluginError('miniapp-grant-team-invalid', '团队引用无效，请刷新团队列表后重试', false, 400)
        }
        const trimmedRef = rawRef.trim()
        cleaned.push(trimmedRef)
        if (!uniqueRefSet.has(trimmedRef)) {
          uniqueRefSet.add(trimmedRef)
          uniqueRefs.push(trimmedRef)
        }
      }
      normalizedGroups.push(cleaned)
    }
    signal?.throwIfAborted()
    const session = await this.runtime.requireSession()
    const actor = session.userId
    const data = obj(await this.runtime.authenticatedTeamPost('/api/v1/team/list-mine', {}, session, signal, true))
    const memberTeamIds = new Set<number>()
    for (const rawTeam of list(data.teams)) {
      const id = recordOwnerId(rawTeam.team_id)
      if (typeof id === 'number' && Number.isSafeInteger(id) && id > 0) {
        memberTeamIds.add(id)
      }
    }
    const decodedIds = await this.mapWithControlledConcurrency(
      uniqueRefs,
      12,
      signal,
      async (trimmedRef) => {
        const decoded = await this.open('team', trimmedRef, actor)
        if (decoded.environment !== this.runtime.config.environment) {
          throw invalid()
        }
        const id = recordOwnerId(decoded.team_id)
        if (typeof id !== 'number' || !Number.isSafeInteger(id) || id <= 0 || !memberTeamIds.has(id)) {
          throw new ArkmePluginError('miniapp-grant-team-forbidden', '所选团队无效或你已不是该团队成员，请刷新团队列表后重试', false, 403)
        }
        return id
      },
    )
    const idByUniqueRef = new Map<string, number>()
    for (let i = 0; i < uniqueRefs.length; i++) {
      idByUniqueRef.set(uniqueRefs[i]!, decodedIds[i]!)
    }
    signal?.throwIfAborted()
    const current = await this.runtime.accountScopedSession()
    if (!current || current.userId !== actor || current.refreshToken !== session.refreshToken) {
      throw new ArkmePluginError('team-account-changed', '登录账号已变化，请重新打开授权页面', false, 409)
    }
    return normalizedGroups.map((cleaned) => {
      const validRefsByTeamId = new Map<number, string>()
      const teamIdByRef = new Map<string, number>()
      for (const trimmedRef of cleaned) {
        const id = idByUniqueRef.get(trimmedRef)!
        if (!validRefsByTeamId.has(id)) {
          validRefsByTeamId.set(id, trimmedRef)
        }
        teamIdByRef.set(trimmedRef, id)
      }
      const teamIds = [...validRefsByTeamId.keys()].sort((a, b) => a - b)
      if (teamIds.length === 0 || teamIds.length > 200) {
        throw new ArkmePluginError('miniapp-grant-team-invalid', '有效团队数量必须在 1..200 之间', false, 400)
      }
      return { teamIds, validRefsByTeamId, teamIdByRef }
    })
  }
  async resolveMiniAppTeamRefs(
    teamRefs: readonly string[],
    signal?: AbortSignal,
  ): Promise<{ teamIds: number[]; validRefsByTeamId: Map<number, string>; teamIdByRef: Map<string, number> }> {
    const [resolved] = await this.resolveMiniAppTeamRefGroups([teamRefs], signal)
    return resolved!
  }
  /**
   * Host-only MiniApp deep-link team membership check: verifies an untrusted deep-link team hint
   * (`teamId` and/or `teamJotmoId`) against the current account's real `/api/v1/team/list-mine`
   * teams. Throws 403 when the viewer is not a member of the target team (never silently falls back
   * to a default team, and never leaks numeric team IDs back to the renderer).
   */
  async resolveMiniAppDeepLinkTeamHint(
    hint: { teamId?: number; teamJotmoId?: string; expectedEnvironment?: 'prod' | 'test' },
    signal?: AbortSignal,
  ): Promise<{ teamId: number; teamJotmoId?: string }> {
    const runtimeEnv: 'prod' | 'test' = this.runtime.config.environment === 'prod' ? 'prod' : 'test'
    if (hint.expectedEnvironment !== undefined && hint.expectedEnvironment !== runtimeEnv) {
      throw new ArkmePluginError('miniapp-deeplink-env-mismatch', '该链接所属环境与当前登录账号不一致，请改用网页版打开。', false, 400)
    }
    const wantId = typeof hint.teamId === 'number' && Number.isSafeInteger(hint.teamId) && hint.teamId > 0
      ? hint.teamId
      : undefined
    const wantHandle = typeof hint.teamJotmoId === 'string' && hint.teamJotmoId.trim() !== ''
      ? hint.teamJotmoId.trim().toLowerCase()
      : undefined
    if (wantId === undefined && wantHandle === undefined) {
      throw new ArkmePluginError('miniapp-deeplink-team-invalid', '链接中的团队标识无效', false, 400)
    }
    signal?.throwIfAborted()
    const session = await this.runtime.requireSession()
    const actor = session.userId

    const lookupMatch = async (): Promise<{ teamId: number; teamJotmoId?: string } | undefined> => {
      const data = obj(await this.runtime.authenticatedTeamPost('/api/v1/team/list-mine', {}, session, signal, true))
      signal?.throwIfAborted()
      const current = await this.runtime.accountScopedSession()
      if (!current || current.userId !== actor || current.refreshToken !== session.refreshToken) {
        throw new ArkmePluginError('team-account-changed', '登录账号已变化，请重新打开链接', false, 409)
      }
      for (const rawTeam of list(data.teams)) {
        const id = recordOwnerId(rawTeam.team_id)
        if (typeof id !== 'number' || !Number.isSafeInteger(id) || id <= 0) continue
        const handleRaw = str(rawTeam.jotmo_id) || str(rawTeam.team_jotmo_id)
        const handleLower = handleRaw.trim().toLowerCase()
        const idMatches = wantId === undefined || id === wantId
        const handleMatches = wantHandle === undefined || (handleLower !== '' && handleLower === wantHandle)
        if (idMatches && handleMatches) {
          return { teamId: id, ...(handleRaw.trim() === '' ? {} : { teamJotmoId: handleRaw.trim() }) }
        }
      }
      return undefined
    }

    let matched = await lookupMatch()
    if (!matched) {
      // Retry once in case the user just joined this team on another device.
      matched = await lookupMatch()
    }
    if (!matched) {
      throw new ArkmePluginError('miniapp-deeplink-team-forbidden', '你当前不是该团队成员或无权访问该链接指定的团队', false, 403)
    }
    return matched
  }
  /**
   * Host-only MiniApp grant helper: reverse-maps stored numeric `allowed_team_ids`
   * against the current account's `list-mine` teams into opaque `teamRef`s for renderer UI
   * check-box hydration. NEVER exposes raw numeric `team_id`s to the renderer.
   */
  async projectMiniAppGrantedTeamRefs(
    input: {
      grantsByScope: ReadonlyMap<string, readonly number[]>
      candidateTeamRefs?: readonly string[]
    },
    signal?: AbortSignal,
  ): Promise<{ teams: Array<ArkmeTeam & { key: string }>; grantedTeamRefsByScope: Record<string, string[]> }> {
    signal?.throwIfAborted()
    const session = await this.runtime.requireSession()
    const actor = session.userId
    const data = obj(await this.runtime.authenticatedTeamPost('/api/v1/team/list-mine', {}, session, signal, true))
    const rawTeams = list(data.teams)
    const teams: Array<ArkmeTeam & { key: string }> = []
    const memberTeamIds = new Set<number>()
    const teamRefById = new Map<number, string>()
    const projectedTeams = await this.mapWithControlledConcurrency(
      rawTeams,
      12,
      signal,
      async (rawTeam) => ({ rawTeam, projected: await this.team(rawTeam, actor) }),
    )
    for (const { rawTeam, projected } of projectedTeams) {
      const id = recordOwnerId(rawTeam.team_id)
      teams.push(projected)
      if (typeof id === 'number' && Number.isSafeInteger(id) && id > 0) {
        memberTeamIds.add(id)
        teamRefById.set(id, projected.teamRef)
      }
    }
    if (Array.isArray(input.candidateTeamRefs) && input.candidateTeamRefs.length > 0) {
      const candidates = input.candidateTeamRefs
        .slice(0, 500)
        .filter((rawRef): rawRef is string => typeof rawRef === 'string' && rawRef.trim() !== '')
        .map((rawRef) => rawRef.trim())
      const decodedCandidates = await this.mapWithControlledConcurrency(
        candidates,
        12,
        signal,
        async (trimmedRef): Promise<{ id: number; ref: string } | undefined> => {
          try {
            const decoded = await this.open('team', trimmedRef, actor)
            if (decoded.environment !== this.runtime.config.environment) return undefined
            const id = recordOwnerId(decoded.team_id)
            if (typeof id === 'number' && Number.isSafeInteger(id) && id > 0 && memberTeamIds.has(id)) {
              return { id, ref: trimmedRef }
            }
          } catch {
            // Ignore stale or unrelated candidate teamRef entries
          }
          return undefined
        },
      )
      for (const entry of decodedCandidates) {
        if (entry) {
          teamRefById.set(entry.id, entry.ref)
        }
      }
    }
    signal?.throwIfAborted()
    const grantedTeamRefsByScope: Record<string, string[]> = {}
    for (const [scope, ids] of input.grantsByScope.entries()) {
      const refs: string[] = []
      const seen = new Set<string>()
      for (const id of ids) {
        const ref = teamRefById.get(id)
        if (ref && !seen.has(ref)) {
          seen.add(ref)
          refs.push(ref)
        }
      }
      grantedTeamRefsByScope[scope] = refs
    }
    return { teams, grantedTeamRefsByScope }
  }
  async resolveConversation(ref:string,actor:number):Promise<{conversation_uid:string;side:TeamSide}>{
    const value=await this.open('conversation',ref,actor)
    if(!str(value.conversation_uid)||!['team','external'].includes(str(value.side)))throw invalid()
    return {conversation_uid:str(value.conversation_uid),side:value.side as TeamSide}
  }
  async resolveOutboundCustomer(ref:string,session:ArkmeSessionCredentials,signal?:AbortSignal):Promise<import('../record-owner-id.js').RecordOwnerId> {
    const locator=await this.open('conversation',ref,session.userId)
    if(locator.side!=='team'||locator.environment!==this.runtime.config.environment)throw invalid()
    const raw=obj(await this.runtime.authenticatedTeamPost('/api/v1/team/conversations/timeline/page',{conversation_uid:locator.conversation_uid,side:'team',limit:1},session,signal,true))
    const c=obj(raw.conversation),visitor=obj(c.visitor),id=recordOwnerId(c.external_user_id)
    if(c.conversation_uid!==locator.conversation_uid||c.side!=='team'||!id||visitor.kind!=='person'||visitor.account_state!=='active')throw invalid()
    return id
  }
  async arrangementSource(uid: string, messageUid: string, side: string, version: number, signal?: AbortSignal): Promise<{conversation:TeamConversation;message:TeamMessage}> {
    if (!uid || !messageUid || !['team','external'].includes(side) || !Number.isSafeInteger(version) || version <= 0) throw invalid()
    const session = await this.runtime.requireSession(), actor = session.userId
    const context = obj(await this.runtime.authenticatedTeamPost('/api/v1/team/conversations/context', {conversation_uid:uid}, session, signal, true))
    if (context.conversation_uid !== uid) throw invalid()
    if (context.side !== side) {
      const policy=obj(await this.runtime.authenticatedTeamPost('/api/v1/team/conversations/notification-policy/get',{conversation_uid:uid,side},session,signal,true))
      if(typeof policy.muted!=='boolean'||!Number.isSafeInteger(policy.policy_version)||Number(policy.policy_version)<0||!Number.isSafeInteger(policy.notify_after_seq)||Number(policy.notify_after_seq)<0)throw invalid()
    }
    const data = obj(await this.runtime.authenticatedTeamPost('/api/v1/team/conversations/timeline/locate', {conversation_uid:uid,side,message_uid:messageUid,limit:1}, session, signal, true))
    const raw = list(data.messages).find(row => row.message_uid === messageUid)
    if (obj(data.conversation).conversation_uid !== uid || obj(data.conversation).side !== side || !raw || raw.state !== 'published' || obj(raw.record).status !== 'available' || obj(raw.record).version !== version) {
      throw new ArkmePluginError('arrangement-source-unavailable','原团队消息已变化或当前无权查看',false,404)
    }
    const locatedTeamId = recordOwnerId(obj(obj(data.conversation).channel).team_id)
    const result = {
      conversation: await this.conversation(data.conversation, actor),
      message: await this.message(raw, actor, { conversation_uid: uid, side, ...(locatedTeamId !== undefined ? { team_id: locatedTeamId } : {}) }),
    }
    signal?.throwIfAborted()
    const current = await this.runtime.requireSession()
    if (current.userId !== actor || current.refreshToken !== session.refreshToken) throw invalid()
    return result

  }
  async resolveMessageSelection(conversationRef:string,selections:unknown,actor:number):Promise<{conversation_uid:string;message_uid:string;side:TeamSide;expected_record_version:number}[]>{
    const context=await this.resolveConversation(conversationRef,actor)
    if(!Array.isArray(selections)||!selections.length||selections.length>100)throw invalid()
    const selected=await Promise.all(selections.map(async raw=>{const input=obj(raw),message=await this.open('message',input.messageRef,actor);if(message.conversation_uid!==context.conversation_uid||message.side!==context.side||num(input.version)<=0)throw invalid();return {...context,message_uid:str(message.message_uid),expected_record_version:num(input.version)}}))
    if(selected.some(item=>!item.message_uid)||new Set(selected.map(item=>item.message_uid)).size!==selected.length)throw invalid()
    return selected
  }
  async messageReceipt(raw:unknown,actor:number,context:{conversation_uid:string;side:TeamSide}):Promise<TeamMessage>{return this.message(raw,actor,context)}
  async conversationKey(ref: string, actor: number): Promise<string> {
    const context = await this.open('conversation', ref, actor)
    return await this.key(`${str(context.conversation_uid)}:${str(context.side)}`, actor)
  }
  async excerptSource(messageRef:string):Promise<import('../record-excerpt.js').RecordExcerptSource> {
    const actor=(await this.runtime.requireSession()).userId
    const value=await this.open('message',messageRef,actor)
    if(!str(value.conversation_uid)||!str(value.message_uid))throw invalid()
    return {kind:'team_message',team_conversation_uid:str(value.conversation_uid),team_message_uid:str(value.message_uid),side:value.side==='external'?'external':'team'}
  }
  async changeHint(hint:import('../chat-realtime.js').ArkmeTeamChangeHint,actor:number):Promise<import('../team-app-contract.js').TeamMessageChangeHint>{
    const timelineCache = this.runtime.stateStore.teamTimeline
    const readReceiptCache = this.runtime.stateStore.readReceipts
    const env = this.runtime.config.environment
    if (timelineCache) {
      try {
        if (hint.kind === 'team.access.revoked') {
          if (hint.conversationUid) timelineCache.invalidate(env, actor, hint.conversationUid, undefined, 'deny')
          else timelineCache.invalidateAccount(env, actor, 'deny')
        } else if (hint.kind === 'team.message.changed') {
          if (hint.conversationUid) timelineCache.invalidate(env, actor, hint.conversationUid, undefined, 'evict')
          else timelineCache.invalidateAccount(env, actor, 'evict')
        } else if (hint.kind === 'team.message.published' && hint.conversationUid) {
          timelineCache.invalidate(env, actor, hint.conversationUid, undefined, 'stale')
        }
      } catch { /* Local cache invalidation is best-effort and must not disrupt realtime delivery. */ }
    }
    if (readReceiptCache) {
      try {
        if (hint.kind === 'team.access.revoked') {
          readReceiptCache.denyTeamConversation(env, actor, hint.conversationUid)
        } else if (hint.kind === 'team.message.changed' && hint.conversationUid) {
          readReceiptCache.purgeTeamMessages(env, actor, hint.conversationUid, hint.messageUid)
        }
      } catch { /* Local read receipt cache invalidation is best-effort. */ }
    }
    try {
      if (hint.kind === 'team.access.revoked') {
        if (hint.conversationUid) {
          this.revokeTeamThumbScope(actor, `team_conv:${hint.conversationUid}:team`)
          this.revokeTeamThumbScope(actor, `team_conv:${hint.conversationUid}:external`)
        } else {
          this.clearAccountMediaState([actor])
          this.mediaThumbStore().invalidateAccount(env, actor)
        }
      } else if (hint.kind === 'team.message.changed') {
        if (hint.messageUid) {
          this.revokeTeamThumbScope(actor, `team_msg:${hint.messageUid}`)
        } else if (hint.conversationUid) {
          this.revokeTeamThumbScope(actor, `team_conv:${hint.conversationUid}:team`)
          this.revokeTeamThumbScope(actor, `team_conv:${hint.conversationUid}:external`)
        } else {
          this.clearAccountMediaState([actor])
          this.mediaThumbStore().invalidateAccount(env, actor)
        }
      }
    } catch { /* Local thumbnail cache invalidation is best-effort. */ }
    return {kind:hint.kind,
      ...(hint.groupUid&&this.contacts?.chatDirectorySourceKey?{canonicalChatSourceKey:await this.contacts.chatDirectorySourceKey(actor,hint.groupUid)}:{}),
      ...(hint.messageRevision?{messageRevision:hint.messageRevision}:{}),
      ...(hint.conversationRevision?{conversationRevision:hint.conversationRevision}:{}),
      ...(hint.sequence?{sequence:hint.sequence}:{}),
      ...(hint.messageUid?{messageKey:await this.key(hint.messageUid,actor)}:{}),
      ...(hint.conversationUid?{conversationKeys:await Promise.all(['team','external'].map(side=>this.key(`${hint.conversationUid}:${side}`,actor)))}:{})}
  }
  async reactionTarget(conversationRef:string,messageRef:string):Promise<import('./reaction-service.js').ReactionWireTarget>{
    const actor=(await this.runtime.requireSession()).userId
    const [context,message]=await Promise.all([this.open('conversation',conversationRef,actor),this.open('message',messageRef,actor)])
    if(message.conversation_uid!==context.conversation_uid||message.side!==context.side||!['team','external'].includes(str(context.side)))throw invalid()
    return {team_conversation_uid:str(context.conversation_uid),team_message_uid:str(message.message_uid),team_side:context.side as 'team'|'external'}
  }
  /** Presentation aliases for actors already authorized by the reaction owner. */
  async reactionActorKeys(conversationRef: string, ids: readonly number[]): Promise<Map<number, string>> {
    const actor = (await this.runtime.requireSession()).userId
    const context = await this.open('conversation', conversationRef, actor)
    if (context.side !== 'team') return new Map()
    return new Map(await Promise.all([...new Set(ids)].map(async id =>
      [id, await this.key(`person:${id}`, actor)] as const)))
  }
  async replyKey(conversationRef: string, messageRef: string, actor: number): Promise<string> {
    const context = await this.open('conversation', conversationRef, actor)
    const message = await this.open('message', messageRef, actor)
    if (message.conversation_uid !== context.conversation_uid || message.side !== context.side || !str(message.message_uid)) throw invalid()
    return await this.key(str(message.message_uid), actor)
  }
  private async mentionContent(raw: unknown, actor: number, context: Record<string, unknown>) {
    const content = {...obj(raw)}, payload = {...obj(content.content_payload)}, text = str(content.text_content)
    if (payload.mention_metadata || payload.mentionMetadata) throw invalid()
    const inputs = content.mentions
    delete content.mentions
    if (inputs === undefined) return content
    if (!Array.isArray(inputs) || inputs.length > 100 || inputs.length && context.side !== 'team') throw invalid()
    const humans = []
    let end = 0
    for (const input of inputs) {
      const m = obj(input), start = m.startIndex, length = m.length
      if (typeof start !== 'number' || !Number.isSafeInteger(start) || start < end || typeof length !== 'number' || !Number.isSafeInteger(length) || length <= 1 || start + length > text.length) throw invalid()
      const person = await this.open('person', m.personRef, actor), id = recordOwnerId(person.user_id)
      if (person.conversation_uid !== context.conversation_uid || person.side !== 'team' || typeof id !== 'number' || !Number.isSafeInteger(id) || id <= 0) throw invalid()
      const token = text.slice(start, start + length)
      if (token !== `@${str(m.displayName)}`) throw invalid()
      humans.push({user_id:id,display_name_snapshot:str(m.displayName),start_index:start,length})
      end = start + length
    }
    if (humans.length) content.content_payload = {...payload,payload_kind:payload.payload_kind ?? 1,schema_version:1,text_state:1,mention_metadata:encodeMentionMetadata(text,{humans,bots:[]})}
    return content
  }
  private async key(value: string, actor: number): Promise<string> {
    return createHmac('sha256', await this.runtime.stateStore.uniqueCode()).update(`team:${actor}:${value}`).digest('hex')
  }
  private async identity(raw: unknown, actor: number, person?: { id: unknown; context: Record<string, unknown>; presenceTeamId?: unknown }): Promise<TeamIdentity> {
    const v = obj(raw), rawUrl = str(v.avatar_url).trim()
    const rawFallback = str(v.avatar_fallback).trim()
    const isPhoneMarker = rawUrl.startsWith('phone_avatar://')
    const url = isPhoneMarker ? '' : rawUrl
    const avatarFallback = parseTeamPhoneAvatarFallback(rawFallback || (isPhoneMarker ? rawUrl : ''))
    const id = recordOwnerId(person?.id)
    const presenceTeamId = recordOwnerId(person?.presenceTeamId)
    const actionable = person?.context.side === 'team' && !!id && (typeof id === 'number' || v.kind === 'person') && (v.kind === undefined || v.kind === 'person') && v.account_state !== 'cancelled'
    return { nickname: str(v.nickname) || '用户', memberType: arkmePeerMemberType(v.member_type),
      ...(actionable ? { personKey: await this.key(`person:${id}`, actor), isMe: String(id) === String(actor),
        ...(presenceTeamId ? { presenceEligible: true } : {}),
        personRef: await this.ref('person', {
          conversation_uid: person!.context.conversation_uid,
          side: 'team',
          user_id: id,
          ...(presenceTeamId ? { team_id: presenceTeamId, presence_eligible: true } : {}),
        }, actor) } : {}),
      ...(url ? { imageRef: await this.ref('image', { url }, actor), imageKey: await this.key(`image:${imagePresentationIdentity(url)}`, actor) } : {}),
      ...(!url && avatarFallback ? { avatarFallback } : {}) }
  }
  async resolveRemarkTarget(
    conversationRef: string,
    personRef: string | undefined,
    signal?: AbortSignal,
  ): Promise<{
    targetUserId: number
    sourceKind: 'team_visitor' | 'team_colleague'
    sourceRef: string
    nickname: string
    currentRemark: string
  }> {
    const session = await this.runtime.requireSession()
    const actor = session.userId
    const opened = await this.open('conversation', conversationRef, actor)
    const uid = str(opened.conversation_uid)
    const side: TeamSide = opened.side === 'external' ? 'external' : 'team'
    // Privacy red line: side === 'external' may never read/resolve/edit personal remarks.
    if (side !== 'team' || !uid) {
      throw new ArkmePluginError('team-remark-forbidden', '外部团队视角不支持个人备注', false, 403)
    }
    const post = async (path: string, body: Record<string, unknown>) =>
      obj(await this.runtime.authenticatedTeamPost(`/api/v1/team/${path}`, body, session, signal, true))
    const context = { conversation_uid: uid, side: 'team' as const }
    if (personRef !== undefined && personRef.trim() !== '') {
      const person = await this.open('person', personRef.trim(), actor)
      const targetId = recordOwnerId(person.user_id)
      if (person.conversation_uid !== uid || person.side !== 'team' || typeof targetId !== 'number' || !Number.isSafeInteger(targetId) || targetId <= 0 || targetId === actor) {
        throw new ArkmePluginError('team-remark-target-invalid', '该成员不支持设置个人备注', false, 400)
      }
      const data = await post('conversations/timeline/page', { ...context, before_seq: 0, limit: 1 })
      const current = obj(data.conversation)
      if (str(current.conversation_uid) !== uid || current.side !== 'team') throw invalid()
      const currentVisitorId = recordOwnerId(current.external_user_id)
      const isVisitor = currentVisitorId === targetId
      const visitorObj = obj(current.visitor)
      if (isVisitor && (str(current.channel_kind ?? current.channelKind) === 'team_subscription' || visitorObj.kind !== 'person' || visitorObj.account_state !== 'active')) {
        throw new ArkmePluginError('team-remark-target-invalid', '当前对象不支持设置个人备注', false, 400)
      }
      const sourceKind: 'team_visitor' | 'team_colleague' = isVisitor ? 'team_visitor' : 'team_colleague'
      const nickname = isVisitor ? str(visitorObj.nickname).trim() : ''
      const currentRemark = isVisitor ? str(visitorObj.remark).trim() : ''
      return { targetUserId: targetId, sourceKind, sourceRef: uid, nickname, currentRemark }
    }
    const data = await post('conversations/timeline/page', { ...context, before_seq: 0, limit: 1 })
    const current = obj(data.conversation)
    const peer = recordOwnerId(current.external_user_id)
    const visitorObj = obj(current.visitor)
    const channelKind = str(current.channel_kind ?? current.channelKind)
    const externalEmail = str(current.external_email ?? current.externalEmail).trim()
    if (str(current.conversation_uid) !== uid || current.side !== 'team') throw invalid()
    if (channelKind === 'team_subscription'
      || (externalEmail !== '' && !peer)
      || typeof peer !== 'number' || !Number.isSafeInteger(peer) || peer <= 0
      || peer === actor
      || visitorObj.kind !== 'person'
      || visitorObj.account_state !== 'active') {
      throw new ArkmePluginError('team-remark-target-invalid', '当前访客无站内账号，不支持设置个人备注', false, 400)
    }
    return {
      targetUserId: peer,
      sourceKind: 'team_visitor',
      sourceRef: uid,
      nickname: str(visitorObj.nickname).trim(),
      currentRemark: str(visitorObj.remark).trim(),
    }
  }

  async searchContactTeam(jotmoId: string, session: ArkmeSessionCredentials, signal?: AbortSignal): Promise<import('../types.js').ArkmeContactTeamSearchResult | undefined> {
    const data = obj(await this.runtime.authenticatedTeamPost('/api/v1/team/discovery/search', { jotmo_id: jotmoId }, session, signal, true))
    if (data.team === null) return undefined
    const v = obj(data.team), avatar = obj(v.avatar)
    if (!str(v.name) || !str(v.jotmo_id) || typeof v.requires_approval !== 'boolean' || !['none', 'joined', 'pending', 'rejected', 'not_member'].includes(str(v.state))) throw invalid()
    const key = await this.key(`avatar:${str(avatar.key)}`, session.userId)
    return { name: str(v.name), jotmoId: str(v.jotmo_id), state: str(v.state), requiresApproval: v.requires_approval === true,
      avatar: { mode: avatar.mode === 'custom' ? 'custom' : 'default', key: avatar.mode === 'custom' ? `team_avatar_asset://${key}` : key,
        ...(avatar.mode === 'custom' ? { imageRef: await this.ref('profile-image', { jotmo_id: v.jotmo_id, key: avatar.key }, session.userId) } : {}) } }
  }

  private async team(raw: unknown, actor: number): Promise<ArkmeTeam & {key:string}> {
    const v = obj(raw)
    if (!recordOwnerId(v.team_id)) throw invalid()
    const scene = normalizeTeamScene(v.scene)
    const templateManifest = v.template_manifest && typeof v.template_manifest === 'object' ? v.template_manifest as TeamTemplateManifest : undefined
    return { key: await this.key(`team:${String(v.team_id)}`, actor), teamRef: await this.ref('team', { team_id: recordOwnerId(v.team_id) }, actor), name: str(v.name), jotmoId: str(v.jotmo_id),
      profileRevision:num(v.profile_revision),canEditProfile:v.can_edit_profile===true,avatar:await this.avatar(v,actor),
      currentUserRole: role(v.role),
      ...(scene ? { scene } : {}),
      ...(templateManifest ? { templateManifest } : {}),
      createdAtMillis: num(v.ca), updatedAtMillis: num(v.ua) }
  }
  private async avatar(raw:Record<string,unknown>,actor:number,publicRef?:string):Promise<ArkmeTeamAvatar> {
    const v=obj(raw.avatar),custom=v.mode==='custom', key=await this.key(`avatar:${str(v.key)}`,actor);
    return {mode:custom?'custom':'default',key:custom?`team_avatar_asset://${key}`:key,
      ...(custom?{imageRef:await this.ref('profile-image',{team_id:raw.team_id,key:v.key,...(publicRef?{public_ref:publicRef}:{})},actor)}:{})};
  }
  private async profile(raw:unknown,actor:number):Promise<ArkmeTeamProfile> {
    const v=obj(raw);if(!recordOwnerId(v.team_id))throw invalid();
    return {profileRef:await this.ref('team',{team_id:recordOwnerId(v.team_id)},actor),name:str(v.name),jotmoId:str(v.jotmo_id),
      profileRevision:num(v.profile_revision),canEditProfile:v.can_edit_profile===true,avatar:await this.avatar(v,actor)};
  }
  private async profileResult(raw:Record<string,unknown>,actor:number):Promise<ArkmeTeamProfileResult> {
    return {requestUid:str(raw.request_uid),acceptedRevision:num(raw.accepted_revision),...(raw.team?{profile:await this.profile(raw.team,actor)}:{})};
  }
  private async channel(raw: unknown, actor: number): Promise<TeamChannel> {
    const v = obj(raw)
    const entryKey = teamEntryCloudKey(actor, 'folder', String(v.team_id))
    const teamOwnerId = recordOwnerId(v.team_id)
    if (teamOwnerId) this.entryPreferences.register(actor, {entry_kind:'team_folder',team_id:teamOwnerId}, JSON.stringify(['folder', str(v.jotmo_id)]))
    const identity = await this.identity({ nickname: v.name, avatar_url: v.avatar_url }, actor)
    const publicRef = str(v.public_ref)
    const link = new URL('/team-message', this.runtime.config.shareWebsite || 'https://www.jotmo.cc')
    link.searchParams.set('channel', publicRef)
    return { entryKey, ...(teamOwnerId ? { teamKey: await this.key(`team:${String(teamOwnerId)}`, actor) } : {}), teamRef: await this.ref('team', { team_id: teamOwnerId }, actor), name: str(v.name), jotmoId: str(v.jotmo_id),
      avatar: await this.avatar(v,actor,publicRef),
      ...(identity.imageRef ? { imageRef: identity.imageRef, imageKey: identity.imageKey } : {}), publicRef, link: publicRef ? link.toString() : '',
      enabled: v.enabled === true, revision: num(v.revision), canManage: v.can_manage === true,
      canPause: v.can_pause === undefined ? v.can_manage === true : v.can_pause === true }
  }
  private async conversation(raw: unknown, actor: number): Promise<TeamConversation> {
    const v = obj(raw), uid = str(v.conversation_uid), side: TeamSide = v.side === 'team' ? 'team' : 'external'
    if (!uid) throw invalid()
    const legacyKey = await this.key(`${uid}:${side}`, actor)
    this.entryPreferences.register(actor, {entry_kind:'team_conversation',team_id: recordOwnerId(obj(v.channel).team_id),conversation_uid:uid,side}, JSON.stringify(['conversation',side,str(obj(v.channel).jotmo_id),legacyKey]))
    const visitor = obj(v.visitor)
    const availablePerson = visitor.kind === 'person' && visitor.account_state === 'active' && !!recordOwnerId(v.external_user_id)
    // A former visitor can also be a current member. Each side owns a different
    // composer and accepted send identity, even when the conversation is shared.
    const preview = obj(v.preview)
    const recalledPreview = obj(v.recalled_preview ?? v.recalledPreview)
    const latestPreviewState = normalizeLatestPreviewState(v.latest_preview_state ?? v.latestPreviewState)
    const rawWorldAlertPreview = str(v.world_alert_preview ?? v.worldAlertPreview)
    const worldAlertAt = num(v.world_alert_at ?? v.worldAlertAt)
    const worldAlertUnread = num(v.world_alert_unread ?? v.worldAlertUnread)
    const worldAlertPreview = rawWorldAlertPreview || worldAlertAt > 0
      ? formatWorldAlertPreviewText(rawWorldAlertPreview)
      : ''
    const rawUpdatedAt = num(v.updated_at)
    const updatedAt = Math.max(rawUpdatedAt, worldAlertAt)
    const projectedPreview = v.preview ? projectTeamConversationPreview(preview, side, actor) : undefined
    const projectedRecalledPreview = Object.keys(recalledPreview).length > 0
      ? projectTeamConversationPreview({ status: 'recalled', ...recalledPreview }, side, actor)
      : undefined
    const channelKind = str(v.channel_kind ?? v.channelKind)
    const rawPeerTeam = v.peer_team ?? v.peerTeam
    const peerTeamObj = rawPeerTeam && typeof rawPeerTeam === 'object' ? obj(rawPeerTeam) : undefined
    const peerTeamId = peerTeamObj ? String(recordOwnerId(peerTeamObj.team_id ?? peerTeamObj.teamId) ?? '') : ''
    const peerAvatarUrl = peerTeamObj ? str(peerTeamObj.avatar_url ?? peerTeamObj.avatarUrl).trim() : ''
    const peerAvatar = peerTeamId && peerAvatarUrl ? await this.identity({ avatar_url: peerAvatarUrl }, actor) : undefined
    const peerTeam: TeamPeerTeam | undefined = peerTeamObj && peerTeamId
      ? {
        teamId: peerTeamId,
        name: str(peerTeamObj.name).trim() || '即我团队',
        ...(str(peerTeamObj.jotmo_id ?? peerTeamObj.jotmoId).trim() ? { jotmoId: str(peerTeamObj.jotmo_id ?? peerTeamObj.jotmoId).trim() } : {}),
        ...(peerAvatarUrl ? { avatarUrl: peerAvatarUrl } : {}),
        ...(peerAvatar?.imageRef ? { imageRef: peerAvatar.imageRef, imageKey: peerAvatar.imageKey } : {}),
      }
      : undefined
    const channelTeamId = recordOwnerId(obj(v.channel).team_id)
    const externalEmail = str(v.external_email ?? v.externalEmail).trim().toLowerCase()
    const externalName = str(v.external_name ?? v.externalName).trim()
    const isExternalEmail = side === 'team' && externalEmail !== '' && !recordOwnerId(v.external_user_id)
    const rawCanSendTeamMail = v.can_send_team_mail ?? v.canSendTeamMail
    const canSendTeamMail = typeof rawCanSendTeamMail === 'boolean' ? rawCanSendTeamMail : undefined
    const visitorFallbackNickname = str(visitor.nickname).trim() || externalName || externalEmail
    // Privacy red line: only hydrate/emit visitor.remark on side === 'team' for active human accounts.
    const visitorRemark = side === 'team' && availablePerson && channelKind !== 'team_subscription' && !isExternalEmail
      ? str(visitor.remark).trim()
      : ''
    const visitorIdentity = v.visitor || isExternalEmail
      ? await this.identity(
        {
          ...visitor,
          ...(visitorFallbackNickname ? { nickname: visitorFallbackNickname } : {}),
          member_type: availablePerson ? visitor.member_type : 'unknown',
        },
        actor,
        availablePerson ? { id: v.external_user_id, context: { conversation_uid: uid, side } } : undefined,
      )
      : undefined
    const visitorWithRemark = visitorIdentity && visitorRemark !== ''
      ? { ...visitorIdentity, remark: visitorRemark }
      : visitorIdentity
    return { ...(v.source_only===true?{sourceOnly:true}:{}),entryKey: teamEntryCloudKey(actor,'conversation',uid,side), ref: await this.ref('conversation', { conversation_uid: uid, side, ...(channelTeamId ? { team_id: channelTeamId } : {}) }, actor), key: legacyKey,
      ...(channelKind ? { channelKind } : {}),
      ...(peerTeam ? { peerTeam } : {}),
      ...(externalEmail ? { externalEmail } : {}),
      ...(externalName ? { externalName } : {}),
      ...(isExternalEmail ? { isExternalEmail: true } : {}),
      ...(canSendTeamMail !== undefined ? { canSendTeamMail } : {}),
      channel: await this.channel(v.channel, actor), ...(visitorWithRemark ? { visitor: visitorWithRemark } : {}), side,
      lastSeq: num(v.last_seq), latestTeamReplySeq: num(v.latest_team_reply_seq), myReadSeq: num(v.my_read_seq), unread: num(v.unread),
      ...(side === 'team' && v.member_initiated === true ? { memberInitiated: true } : {}),
      notificationPolicy: this.policy(v.notification_policy,actor,uid), attentionUnread: this.policy(v.notification_policy,actor,uid).muted ? 0 : num(v.unread),
      needsReply: v.needs_reply === true, blocked: v.blocked === true, revision: num(v.revision), updatedAt,
      ...(projectedPreview ? { preview: projectedPreview } : {}),
      ...(projectedRecalledPreview ? { recalledPreview: projectedRecalledPreview } : {}),
      ...(latestPreviewState ? { latestPreviewState } : {}),
      ...(worldAlertPreview ? { worldAlertPreview } : {}),
      ...(worldAlertAt > 0 ? { worldAlertAt } : {}),
      ...(worldAlertUnread > 0 ? { worldAlertUnread } : {}),
    }
  }
  private async mediaItems(raw:unknown,actor:number,locator:Record<string,unknown>,version:number) {
    const env = this.runtime.config.environment
    const side: TeamSide = locator.side === 'external' ? 'external' : 'team'
    const convUid = str(locator.conversation_uid)
    const msgUid = str(locator.message_uid)
    const snapTag = locator.private_snapshot === true ? 'snap' : 'live'
    const store = this.mediaThumbStore()
    return await Promise.all(list(raw).map(async f => {
      const assetUid = str(f.file_asset_uid)
      const mimeType = str(f.mime_type)
      const ref=await this.ref('media',{...locator,record_version:version,file_asset_uid:assetUid,file_name:str(f.file_name),mime_type:mimeType,size:num(f.size)},actor)
      const dims = mimeType.startsWith('image/')
        ? store.peekDimensions(env, actor, `team_media:${snapTag}:${convUid}:${side}:${msgUid}:${String(version)}:${assetUid}`)
        : undefined
      return {key:await this.key(`media:${msgUid}:${version}:${assetUid}`,actor),ref,
        url:`${this.runtime.config.routePath}/team/media?ref=${encodeURIComponent(ref)}`,name:str(f.file_name)||'附件',mimeType,size:num(f.size),kind:num(f.file_kind),
        ...(dims ? { width: dims.width, height: dims.height } : {})}
    }))
  }
  private async message(raw: unknown, actor: number, context: Record<string, unknown>): Promise<TeamMessage> {
    const v = obj(raw), content = v.state === 'recalled' ? {} : obj(v.record), uid = str(v.message_uid)
    const messageTeamId = recordOwnerId(context.team_id)
    const locator = { conversation_uid: context.conversation_uid, side: context.side, message_uid: uid, message_side: v.side, sender_user_id: recordOwnerId(v.actor_user_id), ...(num(v.seq) > 0 ? { seq: num(v.seq) } : {}), ...(messageTeamId ? { team_id: messageTeamId } : {}), ...(obj(content.content_payload).mention_metadata ? { has_mentions: true } : {}) }
    const mentions = []
    if (context.side === 'team') {
      for (const m of list(obj(obj(content.content_payload).mention_metadata).human_mentions).slice(0, 100)) {
        const identity = await this.identity({}, actor, {id:m.user_id,context})
        if (identity.personRef) mentions.push({personRef:identity.personRef,displayName:str(m.display_name_snapshot) || str(content.text_content).slice(num(m.start_index)+1,num(m.start_index)+num(m.length)),startIndex:num(m.start_index),length:num(m.length)})
      }
    }
    const reply = obj(v.reply)
    const replyPreview = str(reply.message_uid) ? {
      ref: await this.ref('message', {conversation_uid:context.conversation_uid,side:context.side,message_uid:reply.message_uid},actor),
      key:await this.key(str(reply.message_uid),actor),seq:num(reply.seq),version:num(reply.record_version),
      state: ['available','edited'].includes(str(reply.state)) ? str(reply.state) as 'available'|'edited' : 'unavailable' as const,
      title: ['available','edited'].includes(str(reply.state)) ? str(reply.title) : '',
      media: ['available','edited'].includes(str(reply.state)) ? await this.mediaItems(reply.media,actor,{conversation_uid:context.conversation_uid,side:context.side,message_uid:reply.message_uid},num(reply.record_version)) : [],
      text: ['available','edited'].includes(str(reply.state)) ? str(reply.text) : '',sender:await this.identity(['available','edited'].includes(str(reply.state))?reply.sender:{},actor),
      ...(reply.state === 'available' && readMessageQuote(reply.quote) ? {quote:readMessageQuote(reply.quote)!} : {}),
    } : undefined
    const markContent = { title: str(content.title), textContent: str(content.text_content), textFormat: obj(content.content_payload).text_format === 'markdown' ? 'markdown' as const : 'plain' as const }
    const markable = v.state === 'published' && content.status === 'available' && !!(markContent.textContent || markContent.title)
    const projectedMedia = (await this.mediaItems(content.media, actor, locator, num(content.version))).map((media, index) => num(content.display_kind) === 1 ? { ...media, inlineRef: str(list(content.media)[index]?.file_asset_uid) } : media)
    const byAsset=new Map(list(content.media).map((file,index)=>[str(file.file_asset_uid),projectedMedia[index]!]))
    const payload = { ...obj(content.content_payload) }
    const avatarURLs: unknown[] = Array.isArray(payload.forward_sender_avatars) ? payload.forward_sender_avatars : []
    const cardAvatarURLs: unknown[] = Array.isArray(payload.forward_card_sender_avatars) ? payload.forward_card_sender_avatars : []
    delete payload.forward_sender_avatars
    delete payload.forward_card_sender_avatars
    delete payload.mention_metadata
    delete payload.mentionMetadata
    const avatars = new Map<string, Promise<TeamIdentity>>()
    const avatarTasks: Promise<void>[] = []
    const forwardRecords=projectTeamForward(payload,(files,longArticle)=>files.flatMap((file,index)=>{const asset=byAsset.get(str(file.media_key)||str(file.file_asset_uid));return asset?[{kind:asset.mimeType.startsWith('image/')?'image' as const:asset.mimeType.startsWith('video/')?'video' as const:asset.mimeType.startsWith('audio/')?'audio' as const:'file' as const,mediaRef:asset.ref,fileName:asset.name,mimeType:asset.mimeType,size:asset.size,sortOrder:index,...(longArticle?{fileAssetUid:`media-${index}`}:{})}]:[]}),
      avatarURLs.length || cardAvatarURLs.length ? (item, index, kind) => {
        const url = str((kind === 'card' ? cardAvatarURLs : avatarURLs)[index])
        if (!url) return
        let image = avatars.get(url)
        if (!image) {
          image = this.identity({ avatar_url: url }, actor)
          avatars.set(url, image)
        }
        avatarTasks.push(image.then(({ imageRef, imageKey }) => {
          if (imageRef) item.avatarRef = imageRef
          if (imageKey) item.avatarKey = imageKey
        }))
      } : undefined)
    if (avatarTasks.length) await Promise.all(avatarTasks)
    const topMailCard = v.mail_card && typeof v.mail_card === 'object' ? obj(v.mail_card) : undefined
    const hasRecord = v.record != null && typeof v.record === 'object'
    const mailCard = v.state === 'recalled' ? undefined
      : parseArkmeMailCardMetadata(payload)
        ?? parseArkmeMailCardMetadata(content)
        ?? (topMailCard ? parseArkmeMailCardMetadata({ mail_card: topMailCard }) : undefined)
    const isEmailMessage = v.state !== 'recalled' && (
      mailCard !== undefined || num(content.display_kind) === 2 || num(v.display_kind) === 2
    )
    const isRecordlessTopMail = !hasRecord && topMailCard !== undefined && v.state === 'published'
    const effectiveContentStatus = hasRecord ? str(content.status) : (isRecordlessTopMail ? 'available' : '')
    const effectiveVersion = num(content.version)
    const projectedContent = v.state !== 'recalled' && (hasRecord || isRecordlessTopMail) ? {
      ...(mentions.length ? { mentions } : {}),
      text_content: str(content.text_content) || (isRecordlessTopMail ? str(v.mail_snippet) : ''),
      title: str(content.title) || (isRecordlessTopMail ? str(v.mail_subject) : ''),
      template_kind: num(content.template_kind) || 1,
      display_kind: num(content.display_kind) || (isRecordlessTopMail ? 2 : 0),
      ...(content.content_payload ? { content_payload: payload } : {}),
    } : undefined
    return teamMessageProjection({ ...(v.own===true&&typeof v.metadata_saved==='boolean'?{metadataSaved:v.metadata_saved}:{}), ref: await this.ref('message', locator, actor), key: await this.key(uid, actor), seq: num(v.seq), revision: num(v.revision),
      ...(markable && !isEmailMessage ? { localMarkRef: await this.ref('local-mark', { ...locator, record_version: effectiveVersion,
        digest: createHash('sha256').update(quoteSourceContent(markContent)).digest('hex'), canonicalDigest: createHash('sha256').update(quoteCanonicalText(markContent)).digest('hex') }, actor) } : {}),
      side: v.side === 'team' ? 'team' : 'external', sender: await this.identity(v.sender, actor, { id: v.actor_user_id, context, ...(context.side === 'team' && v.side === 'team' && messageTeamId ? { presenceTeamId: messageTeamId } : {}) }), own: v.own === true,
      canRecall: !isEmailMessage && v.can_recall === true, ...(v.state === 'recalled' ? {recalledAt:num(v.recalled_at)} : {}),
      state: str(v.state), createdAt: num(v.created_at), canEdit: !isEmailMessage && v.can_edit === true, canDelete: !isEmailMessage && v.can_delete === true,
      ...(typeof v.recipient_read === 'boolean' ? { recipientRead: v.recipient_read } : {}),
      ...(replyPreview ? {reply:replyPreview} : {}),
      version: effectiveVersion, contentStatus: effectiveContentStatus, ...(projectedContent ? { content: projectedContent } : {}),
      ...(mailCard ? { mailCard } : {}),
      mediaComplete: (()=>{const payload=obj(content.content_payload),assets=new Set(list(content.media).map(media=>str(media.file_asset_uid)));return [...list(payload.media_refs).map(media=>str(media.file_asset_uid)),str(obj(payload.voice).file_asset_uid)].filter(Boolean).every(id=>assets.has(id))})(),
      media: projectedMedia,
      ...(forwardRecords?{forwardRecords}:{}),
    })
  }

  private async externalShare(v: Record<string,unknown>, actor: number): Promise<import('../team-external-chat-contract.js').ExternalChatShare> {
    return { ref: await this.ref('external-share', { share_uid: str(v.share_uid), sharer_id: v.sharer_user_id, sharer_name: str(v.sharer_name), peer_name: str(v.peer_name) }, actor), key: await this.key(`external:${str(v.share_uid)}`, actor),
      teamKey: await this.key(`team:${String(v.team_id)}`, actor), teamRef: await this.ref('team', { team_id: v.team_id }, actor), sharerKey: await this.key(`person:${String(v.sharer_user_id)}`, actor),
      sharerName: str(v.sharer_name) || '团队成员', peerName: str(v.peer_name) || '外部联系人', own: recordOwnerId(v.sharer_user_id) === actor }
  }
  async resolveMessageNotification(hint: {eventUid:string;messageUid:string;conversationUid:string}, session:ArkmeSessionCredentials, signal:AbortSignal) {
    const raw = obj(await this.runtime.authenticatedTeamPost('/api/v1/team/conversations/notifications/resolve',
      {message_uid:hint.messageUid,event_uid:hint.eventUid}, session, signal, true))
    if (raw.notification == null) return undefined
    const n = obj(raw.notification)
    if (n.event_uid !== hint.eventUid || n.message_uid !== hint.messageUid || n.conversation_uid !== hint.conversationUid ||
        !['team','external'].includes(str(n.side)) || num(n.seq)<=0 || num(n.published_at)<=0 || num(n.expires_at)-num(n.published_at)!==3600000) throw invalid()
    const current = await this.runtime.accountScopedSession()
    if (signal.aborted || current?.userId!==session.userId || current.refreshToken!==session.refreshToken) throw invalid()
    const sender = n.side === 'team' ? str(n.preview_sender) : ''
    const preview = n.preview_record == null ? '' : teamRecordPreview(n.preview_record, session.userId)
    const fallbackBody = normalizePreviewDisplayText(str(n.body), { maxLength: 120 }) || str(n.body)
    const body = preview
      ? arkmeEmojiTokenSafePrefix(arkmeEmojiPlainText(sender ? `${sender}：${preview}` : preview), 120)
      : arkmeEmojiTokenSafePrefix(arkmeEmojiPlainText(fallbackBody), 120)
    return { eventUid:hint.eventUid, sourceRef:await this.ref('notification',{conversation_uid:n.conversation_uid},session.userId),
      sourceKey:await this.key(`${str(n.conversation_uid)}:${str(n.side)}`,session.userId), sourceKind:'team_conversation' as const,
      title:str(n.title), body, eventAtMillis:num(n.published_at), expiresAtMillis:num(n.published_at)+300000 }
  }

  private async frozenMetadata(ref: unknown, actor: number, context: Record<string, unknown>, uid: string, kind: 'send'|'edit', messageUid?: unknown) {
    const value = await this.codec.open('team-app-capture', str(ref))
    if (value.viewer !== actor || value.environment !== this.runtime.config.environment || value.conversation_uid !== context.conversation_uid || value.side !== context.side || value.operation_uid !== uid || value.kind !== kind || (kind === 'edit' && value.message_uid !== messageUid)) throw invalid()
    return kind === 'send' ? readTeamRecordMetadata(value.metadata) : readTeamEditMetadata(value.metadata)
  }
  async sendMetadataDigest(conversationRef: string, uid: string, ref: string, actor: number): Promise<string> {
    const session = await this.assertViewer(undefined)
    if (session.userId !== actor) throw invalid()
    const context = await this.resolveConversation(conversationRef, actor)
    const metadata = await this.frozenMetadata(ref, actor, context, uid, 'send')
    return createHash('sha256').update(JSON.stringify(metadata)).digest('hex')
  }
  async assertViewer(expectedAccountKey: unknown): Promise<ArkmeSessionCredentials> {
    const session = await this.runtime.requireSession()
    if (expectedAccountKey !== undefined && expectedAccountKey !== `${this.runtime.config.environment}:${session.userId}`) {
      throw new ArkmePluginError('team-account-changed', '登录账号已在其他页面切换，请重新打开团队消息', false, 409)
    }
    return session
  }

  /** Private annotations reuse the local SQLite store. No cloud write or Chat reference. */
  private async localMarks(operation: TeamAppOperation, p: Record<string, unknown>, session: ArkmeSessionCredentials, signal?: AbortSignal) {
    const actor = session.userId, context = await this.open('conversation', p.conversationRef, actor)
    const store = this.runtime.stateStore.messageMarks
    if (!store) throw new ArkmePluginError('team-local-mark-storage-unavailable', '本机标记存储暂不可用，请重试', true, 503)
    const scope = JSON.stringify([this.runtime.config.environment, actor, 'team', context.conversation_uid, context.side])
    const resolve = async (ref: string) => {
      const target = await this.open('local-mark', ref, actor)
      if (target.conversation_uid !== context.conversation_uid || target.side !== context.side
        || !str(target.message_uid) || !/^[a-f0-9]{64}$/u.test(str(target.digest)) || !/^[a-f0-9]{64}$/u.test(str(target.canonicalDigest))) throw invalid()
      return { key: str(target.message_uid), digest: str(target.digest), canonicalDigest: str(target.canonicalDigest), version: num(target.record_version) }
    }
    const assertAccount = async () => {
      signal?.throwIfAborted()
      const current = await this.runtime.accountScopedSession()
      if (current?.userId !== actor || current.refreshToken !== session.refreshToken) throw new ArkmePluginError('team-account-changed', '登录账号已变化，请重新打开团队消息', false, 409)
    }
    if (operation === 'team.app.local-mark.capabilities') {
      await assertAccount()
      return { supported: true, maxLength: 2000, storage: 'local', maxBatchSize: 4 }
    }
    if (operation === 'team.app.local-mark.list') {
      const refs = p.markRefs
      if (!Array.isArray(refs) || !refs.length || refs.length > 4 || refs.some(ref => typeof ref !== 'string') || new Set(refs).size !== refs.length) throw invalid()
      const targets = await Promise.all(refs.map(resolve))
      await assertAccount()
      return targets.map((target, index) => ({ actionRef: refs[index], snapshot: store.read(scope, target.key, actor, target.digest) }))
    }
    const target = await resolve(str(p.markRef)), change = obj(p.change)
    if (!underlineId(change.operationId) || !['add', 'remove'].includes(str(change.kind))
      || change.kind === 'remove' && !underlineId(change.annotationId)) throw invalid()
    const anchor = change.kind === 'add' ? readMessageQuote(change.anchor) : undefined
    const canonical = str(change.canonical)
    if (change.kind === 'add' && (!anchor || anchor.sourceDigest !== target.digest
      || anchor.recordVersion !== target.version || Buffer.byteLength(canonical, 'utf8') > 256_000
      || createHash('sha256').update(canonical).digest('hex') !== target.canonicalDigest || !quoteMatchesCanonical(anchor, canonical))) {
      throw new ArkmePluginError('team-local-mark-source-changed', '选区与原文不一致，请重新选择', false, 409)
    }
    await assertAccount()
    const mutation: MessageUnderlineChange = change.kind === 'add'
      ? { kind: 'add', operationId: change.operationId, anchor: anchor! }
      : { kind: 'remove', operationId: change.operationId, annotationId: str(change.annotationId) }
    return store.change(scope, target.key, actor, target.digest, mutation)
  }

  async execute(operation: TeamAppOperation, p: Record<string, unknown>, signal?: AbortSignal): Promise<unknown> {
    const session = await this.assertViewer(p.expectedAccountKey), actor = session.userId
    // Parallel candidate reads share only this consumer lifetime. On rejection,
    // detach its sibling through the existing read coordinator's AbortSignal.
    const candidates = operation === 'team.app.members' && p.mentionCandidates === true ? new AbortController() : undefined
    if (candidates) signal = signal ? AbortSignal.any([signal,candidates.signal]) : candidates.signal
    const assertAccount = async () => {
      signal?.throwIfAborted()
      const current = await this.runtime.accountScopedSession()
      if (!current || current.userId !== actor || current.refreshToken !== session.refreshToken) throw new ArkmePluginError('team-account-changed', '登录账号已变化，请重新打开团队消息', false, 409)
    }
    const background = p.background === true && (
      operation === 'team.app.conversations' || operation === 'team.app.read-states' || operation === 'team.app.timeline'
      || operation === 'team.app.entries.list' || operation === 'team.app.entries.query'
      || operation === 'team.app.workspace.request' && obj(p.request).operation === 'folders'
    )
    const post = async (path: string, body: Record<string, unknown> = {}, read = false,wire:{stringIdFields?:readonly string[]}={}): Promise<Record<string, unknown>> => {
      await assertAccount()
      let result: unknown
      try { result = await this.runtime.authenticatedTeamPost<unknown>(`/api/v1/team/${path}`, body, session, signal, read,wire,background) }
      catch (error) {
        if (read && /^(workspace|group-sources)\//.test(path) && isBackendRouteUnavailable(error)) {
          throw new ArkmePluginError('team-workspace-unsupported', '服务端尚未提供团队群工作区', false, 501)
        }
        throw error
      }
      await assertAccount()
      return obj(result)
    }
    try {
      const result = await this.dispatch(operation, p, session, post, signal)
      await assertAccount()
      return result
    } catch (error) {
      if (error instanceof ArkmeUpstreamResponseError) {
        const reason = str(obj(error.responseData).reason)
        if (reasons[reason]) throw new ArkmePluginError(`team-${reason}`, reasons[reason], ['dependency_unavailable', 'rate_limited', 'reply_conflict'].includes(reason), reason === 'dependency_unavailable' ? 503 : reason === 'rate_limited' ? 429 : 409, { cause: error })
      }
      throw error
    } finally {
      candidates?.abort()
    }
  }

  private async checkTeamJotmoId(name: string, session: ArkmeSessionCredentials, signal?: AbortSignal) {
    const data = await this.runtime.authenticatedAuthPost<Record<string, unknown>>(
      '/api/v1/auth/check-jotmo-id-available', { name, scene: 'team_create' }, session, signal,
    )
    return { available: data.available === true, reason: str(data.reason) }
  }

  async resolveTeamId(teamRef: string, actorUserId: number): Promise<string> {
    const opened = await this.open('team', teamRef, actorUserId)
    const id = String(recordOwnerId(opened.team_id))
    if (opened.environment !== this.runtime.config.environment || !/^[1-9][0-9]*$/.test(id)) throw invalid()
    return id
  }

  private async groupOperation(operation:TeamAppOperation,p:Record<string,unknown>,session:ArkmeSessionCredentials,signal?:AbortSignal):Promise<unknown> {
    const actor=session.userId
    const commandAction = operation==='team.app.group.join' ? 'join' : str(p.action)
    const isInviteRespond = operation==='team.app.group.command' && (commandAction==='accept_invite' || commandAction==='decline_invite')
    const needsSource = operation!=='team.app.group.directory' && operation!=='team.app.group.invites' && operation!=='team.app.group.status' && !isInviteRespond
    const source = needsSource ? await this.contacts?.openSourceRef?.(str(p.sourceRef),actor) : undefined
    if (source && source.kind!=='group_chat' || !source && needsSource) throw invalid()
    const call = async (path: string, body: Record<string, unknown>, read = true) => {
      try {
        return obj(await this.runtime.authenticatedChatPost(`/api/v1/chats/team-group/${path}`, body, session, signal,
          { lane: read ? 'interactive-read' : 'write', bypassCache: true, stringIdFields: ['team_id'], ...(source?.groupDelegation ? { chatAccessRef: source.groupDelegation.accessRef } : {}) }))
      } catch (error) {
        if (isBackendRouteUnavailable(error)) throw new ArkmePluginError('team-group-backend-pending', '服务端尚未提供团队入群能力', false, 501)
        throw error
      }
    }
    const group=source?.ownerRef
    if(operation==='team.app.group.join-context') {
      let raw: Record<string, unknown>
      try { raw = await call('context', { chat_session_uid: group }) }
      catch (error) {
        if (error instanceof ArkmePluginError && error.code === 'team-group-backend-pending') return { state: 'backend_pending', teams: [] } satisfies TeamGroupJoinContext
        throw error
      }
      if(raw.state!=='ready'||!Array.isArray(raw.teams)||!Array.isArray(raw.team_memberships))throw invalid()
      const memberships=new Map(list(raw.team_memberships).map(m=>[str(m.team_id),m]))
      const teams=await Promise.all(list(raw.teams).map(async t=>{
        const member=memberships.get(str(t.team_id)),team=await this.team(t,actor)
        const teamRole = num(t.team_role)
        const canManageTeam = teamRole === 1 || teamRole === 2 || (teamRole === 0 && (t.membership_kind === 'owner' || team.currentUserRole === 'owner' || team.currentUserRole === 'admin'))
        return {...team,joined:member?.active===true,revision:num(member?.revision),canManageTeam,...(teamRole > 0 ? { teamRole } : {})}
      }))
      const rawPolicy = str(raw.team_join_policy)
      const teamJoinPolicy = (rawPolicy === 'open' || rawPolicy === 'disabled' || rawPolicy === 'approval_required') ? rawPolicy : undefined
      const rawOwner = raw.owner_display && typeof raw.owner_display === 'object' ? obj(raw.owner_display) : undefined
      const ownerDisplay = rawOwner && (rawOwner.kind === 'team' || rawOwner.kind === 'user')
        ? {
          kind: rawOwner.kind as 'team' | 'user',
          ...(num(rawOwner.user_id) > 0 ? { userId: num(rawOwner.user_id) } : {}),
          ...(str(rawOwner.team_id) ? { teamId: str(rawOwner.team_id) } : {}),
          name: str(rawOwner.name),
          ...(str(rawOwner.jotmo_id) ? { jotmoId: str(rawOwner.jotmo_id) } : {}),
          ...(str(rawOwner.avatar_url) ? { avatarUrl: str(rawOwner.avatar_url) } : {}),
        }
        : undefined
      return {
        state:'ready',
        teams,
        ...(raw.can_invite_external_team === true ? { canInviteExternalTeam: true } : {}),
        ...(teamJoinPolicy ? { teamJoinPolicy } : {}),
        ...(ownerDisplay ? { ownerDisplay } : {}),
      } satisfies TeamGroupJoinContext
    }
    if(operation==='team.app.group.status') {
      if(!/^[A-Za-z0-9._:-]{1,128}$/.test(str(p.requestUid)))throw invalid()
      return this.groupCommandResult(await call('status',{request_uid:p.requestUid}),actor)
    }
    if(operation==='team.app.group.join'||operation==='team.app.group.command') {
      const action=commandAction
      const allowedActions = ['join','leave','remove','approve','reject','invite','accept_invite','decline_invite']
      if(!allowedActions.includes(action)||!/^[A-Za-z0-9._:-]{1,128}$/.test(str(p.requestUid))||!Number.isSafeInteger(p.expectedRevision)||Number(p.expectedRevision)<0)throw invalid()
      const admission=p.admissionRef?await this.open('group-admission',p.admissionRef,actor):undefined
      if(isInviteRespond) {
        if(!admission||admission.environment!==this.runtime.config.environment||!str(admission.group)||!str(admission.team)||!str(admission.admission_uid))throw invalid()
        return this.groupCommandResult(await call('command',{
          action,
          chat_session_uid:str(admission.group),
          team_id:str(admission.team),
          request_uid:p.requestUid,
          expected_revision:p.expectedRevision,
          target_request_uid:str(admission.admission_uid),
        },false),actor)
      }
      const targetJotmoId = str(p.targetTeamJotmoId).trim().replace(/^@+/, '')
      if (targetJotmoId && !/^[A-Za-z0-9_.-]{1,64}$/.test(targetJotmoId)) throw invalid()
      const inviteNote = Array.from(str(p.inviteNote).trim()).slice(0, 200).join('')
      let id = ''
      if (p.teamRef) {
        const team=await this.open('team',p.teamRef,actor)
        id=String(recordOwnerId(team.team_id))
        if(team.environment!==this.runtime.config.environment||!/^[1-9][0-9]*$/.test(id))throw invalid()
      } else if (action !== 'invite' || !targetJotmoId) {
        throw invalid()
      }
      if((action==='approve'||action==='reject')!==!!admission || admission&&(admission.environment!==this.runtime.config.environment||admission.group!==group||admission.team!==id||!str(admission.admission_uid)))throw invalid()
      return this.groupCommandResult(await call('command',{
        action,
        chat_session_uid:group,
        ...(id ? { team_id: id } : {}),
        ...(targetJotmoId ? { target_team_jotmo_id: targetJotmoId } : {}),
        ...(inviteNote ? { invite_note: inviteNote } : {}),
        request_uid:p.requestUid,
        expected_revision:p.expectedRevision,
        ...(admission?{target_request_uid:admission.admission_uid}:{}),
      },false),actor)
    }
    const kind=operation==='team.app.group.directory'?'directory':operation==='team.app.group.invites'?'invites':operation==='team.app.group.participants'?'participants':'approvals'
    const team=(kind==='directory'||kind==='invites')?await this.open('team',p.teamRef,actor):undefined
    if(team&&(team.environment!==this.runtime.config.environment||!/^[1-9][0-9]*$/.test(String(recordOwnerId(team.team_id)))))throw invalid()
    const scope=group??String(recordOwnerId(team?.team_id))
    const after=p.cursor?await this.open('group-page',p.cursor,actor):undefined
    if(after&&(after.environment!==this.runtime.config.environment||after.kind!==kind||after.scope!==scope))throw invalid()
    const limit=p.limit===undefined?30:p.limit
    if(!Number.isSafeInteger(limit)||Number(limit)<1||Number(limit)>100)throw invalid()
    const raw=await call(kind,{...(team?{team_id:String(recordOwnerId(team.team_id))}:{chat_session_uid:group}),limit,...(after?{[kind==='participants'?'after_team_id':'after']:after.after}:{})})
    if(!Array.isArray(raw.items)||typeof raw.has_more!=='boolean')throw invalid()
    if(kind==='directory' && raw.items.length) {
      const selected=list(raw.items)
      const response=await call('presentations/query',{team_id:String(recordOwnerId(team!.team_id)),items:selected.map(row=>({chat_session_uid:row.chat_session_uid,membership_uid:obj(row.membership).membership_uid,revision:obj(row.membership).revision}))})
      const presentations=new Map(list(response.items).map(row=>[str(row.chat_session_uid),row]))
      raw.items=selected.filter(row=>presentations.has(str(row.chat_session_uid))).map(row=>({...row,presentation:presentations.get(str(row.chat_session_uid))}))
    }
    let items=await Promise.all(list(raw.items).map(async row=>{
      if(kind==='directory')return this.groupSource(row,actor,String(recordOwnerId(team!.team_id)))
      const admission=obj(row.admission),display=kind==='approvals'||kind==='invites'?obj(row.team):row
      const id=kind==='approvals'||kind==='invites'?str(obj(admission.command).team_id):str(row.team_id)
      if(!/^[1-9][0-9]*$/.test(id))throw invalid()
      const teamRef=await this.ref('team',{team_id:id},actor)
      if(kind==='participants') {
        const isOwner = str(row.role) === 'owner'
        return {
          key:await new GroupTeamMentionCodec(this.runtime).key(source!,row),
          mentionRef:await new GroupTeamMentionCodec(this.runtime).seal(source!,row),
          teamRef,
          teamKey:await this.key(`team:${id}`,actor),
          name:str(row.team_name),
          jotmoId:str(row.team_jotmo_id),
          revision:num(row.revision),
          canLeave:row.can_leave===true,
          role:isOwner?'owner' as const:'member' as const,
          isOwner,
          ...(num(row.visible_from_seq) > 0 ? { visibleFromSeq: num(row.visible_from_seq) } : {}),
        }
      }
      if(kind==='invites') {
        const inviteChatUid = str(row.chat_session_uid) || str(obj(admission.command).chat_session_uid)
        const inviteNote = str(row.invite_note) || str(obj(admission.command).invite_note)
        return {
          key:await this.key(`group-invite:${str(admission.admission_uid)}`,actor),
          revision:num(row.expected_revision),
          admissionRef:await this.ref('group-admission',{group:inviteChatUid,team:id,admission_uid:admission.admission_uid},actor),
          chatSessionUid:inviteChatUid,
          groupTitle:str(row.group_title) || '群聊',
          teamRef,
          teamName:str(display.name),
          teamJotmoId:str(display.jotmo_id),
          ...(inviteNote ? { inviteNote } : {}),
          requestedAt:num(admission.accepted_at),
        }
      }
      const inviteNote = str(obj(admission.command).invite_note)
      return {
        key:await this.key(`group-approval:${str(admission.admission_uid)}`,actor),
        revision:num(row.expected_revision),
        teamRef,
        name:str(display.name),
        jotmoId:str(display.jotmo_id),
        requestedAt:num(admission.accepted_at),
        ...(inviteNote ? { inviteNote } : {}),
        admissionRef:await this.ref('group-admission',{group,team:id,admission_uid:admission.admission_uid},actor),
      }
    }))
    if(kind==='directory')items=await this.groupSourcesAvatars(items as import('../types.js').ArkmeSourceItem[],list(raw.items),actor,signal)
    const next=kind==='participants'?raw.next_team_id:raw.next_after
    if(raw.has_more&&!str(next))throw invalid()
    return {items,hasMore:raw.has_more,...(kind==='participants'?{canManage:raw.can_manage===true,leaveAvailable:raw.leave_available===true}:{}),...(raw.has_more?{nextCursor:await this.ref('group-page',{kind,scope,after:next},actor)}:{})}
  }

  private async groupCommandResult(raw:Record<string,unknown>,actor:number):Promise<TeamGroupCommandResult> {
    const states:Record<string,TeamGroupCommandResult['state']>={joined:'joined',already_joined:'joined',pending_approval:'pending',invited:'invited',rejected:'rejected',left:'left',removed:'removed',not_found:'not_found'}
    const state=states[str(raw.state)]
    if(!state)throw invalid()
    if(state==='not_found')return {state,accessStatus:'unavailable'}
    if(!['available','unavailable','unknown'].includes(str(raw.access_status)))throw invalid()
    return {state,accessStatus:raw.access_status as TeamGroupCommandResult['accessStatus'],receiptRef:await this.ref('group-receipt',{request_uid:obj(raw.command).request_uid},actor),...(num(obj(raw.current_membership).revision)>0?{revision:num(obj(raw.current_membership).revision)}:{})}
  }

  private async groupSource(row:Record<string,unknown>,actor:number,team:string) {
    const member=obj(row.membership),r=obj(row.representation)
    if(!this.contacts?.sourceItem||str(member.team_id)!==team||member.active!==true||str(row.access_kind)!=='team_delegation'
      ||str(row.membership_policy)!=='independent'||!str(row.access_ref)||!str(row.chat_session_uid))throw invalid()
    const snapshot=await new GroupRepresentationCodec(this.runtime).snapshot(r,actor)
    if(!snapshot||!snapshot.groupMembershipUid||snapshot.groupMembershipUid!==member.membership_uid||snapshot.groupMembershipRevision!==member.revision||str(r.team_id)!==team)throw invalid()
    const source=await this.contacts.sourceItem({version:1,userId:actor,kind:'group_chat',ownerRef:str(row.chat_session_uid),displayName:str(row.title)||'群聊',conversationListActivityAtMillis:num(row.activity_at),conversationListLatestSequence:num(row.activity_seq),
      groupDelegation:{accessRef:str(row.access_ref),teamId:team,membershipKind:snapshot.membershipKind,membershipRevision:snapshot.membershipRevision,groupMembershipUid:snapshot.groupMembershipUid,groupMembershipRevision:snapshot.groupMembershipRevision!,visibleFromSeq:num(member.visible_from_seq),workspace:{ref:snapshot.teamRef,jotmoId:snapshot.jotmoId}}})
    if(row.presentation===undefined)return source
    const presentation=obj(row.presentation),unread=obj(presentation.unread),latest=obj(presentation.latest),relation=obj(latest.relation)
    if(presentation.chat_session_uid!==row.chat_session_uid||presentation.membership_uid!==member.membership_uid||presentation.revision!==member.revision
      ||!Number.isSafeInteger(unread.unread_count)||Number(unread.unread_count)<0||!Number.isSafeInteger(unread.session_last_seq)||Number(unread.session_last_seq)<0)throw invalid()
    const latestRecord = obj(latest.record)
    const rawRecordStatus = latestRecord.status
    let preview = ''
    if (rawRecordStatus === 4 || rawRecordStatus === 'protected') {
      preview = ARKME_PROTECTED_MESSAGE_PREVIEW
    } else if (rawRecordStatus !== 2 && rawRecordStatus !== 'missing' && rawRecordStatus !== 3 && rawRecordStatus !== 'unavailable') {
      preview = resolveArkmeMessagePreview(latestRecord, actor, {
        unrecognizedFallback: rawRecordStatus === 1 || rawRecordStatus === 'hydrated',
      }).text
    }
    const activity = arkmeChatActivityPreview(
      { session: { session_kind: 2 }, latest_activity: presentation.latest_activity ?? presentation.latestActivity },
      actor,
    )
    const attachAt = num(relation.display_order_at ?? relation.attach_at)
    const activityWon = arkmeActivityPreviewWins(activity, preview, attachAt)
    if (activityWon && activity.latestPreview) {
      preview = activity.latestPreview
    }
    const representation = readTeamRepresentationDisplay(relation.representation)
    const senderName = str(relation.display_name_snapshot)
    const sender = representation ? `${senderName || '群成员'} [${representation.name}]` : senderName
    const omitSenderPrefix = activityWon || isArkmeMutedPreviewText(preview)
    const hasUnreadMention = num(unread.unread_count) > 0 && chatUnreadMentionState(unread) === true
    const latestPreviewState = normalizeLatestPreviewState(presentation.latest_preview_state ?? presentation.latestPreviewState)
    const readSequence = typeof unread.read_seq === 'number' && Number.isSafeInteger(unread.read_seq) && unread.read_seq >= 0
      ? unread.read_seq
      : undefined
    return {
      ...source,
      unreadCount: num(unread.unread_count),
      badgeUnreadCount: num(unread.unread_count),
      ...(readSequence === undefined ? {} : { readSequence }),
      hasUnreadMention,
      unreadMentionKind: hasUnreadMention ? chatUnreadMentionKind(unread) : undefined,
      latestPreview: preview ? (!omitSenderPrefix && sender ? `${sender}：${preview}` : preview) : '',
      ...(latestPreviewState === undefined ? {} : { latestPreviewState }),
      latestSequence: num(unread.session_last_seq),
      ...(Number.isSafeInteger(unread.read_seq) && Number(unread.read_seq) >= 0 ? { readSequence: Number(unread.read_seq) } : {}),
    }
  }

  private async groupSourcesAvatars(sources:import('../types.js').ArkmeSourceItem[],rawRows:Record<string,unknown>[],actor:number,signal?:AbortSignal) {
    if(!this.contacts?.groupDirectoryAvatars||!sources.length)return sources
    const rows=sources.flatMap((source,index)=>{
      const raw=obj(obj(rawRows[index]?.presentation).avatar)
      if(!Array.isArray(raw.member_ids)||!Number.isSafeInteger(raw.member_count)||Number(raw.member_count)<0)return []
      const memberIds=raw.member_ids.filter((id):id is number=>typeof id==='number'&&Number.isSafeInteger(id)&&id>0).slice(0,5)
      const snapshot:ArkmeGroupAvatarSnapshotProjection={memberIds,memberCount:num(raw.member_count),strategy:str(raw.strategy),computedAtMillis:num(raw.computed_at)}
      return [{source,snapshot}]
    })
    if(!rows.length)return sources
    try {
      signal?.throwIfAborted()
      const memberKey = `${this.runtime.config.environment}:${actor}:${rows.map(r => `${r.source.sourceKey}:${r.snapshot.memberIds.join(',')}`).join('|')}`
      let fgTimer: ReturnType<typeof setTimeout> | undefined
      let bgTimer: ReturnType<typeof setTimeout> | undefined
      const bgController = new AbortController()
      bgTimer = setTimeout(() => { bgController.abort() }, 6_000)
      const livePromise = this.contacts.groupDirectoryAvatars(rows, actor, bgController.signal)
        .finally(() => { if (bgTimer !== undefined) clearTimeout(bgTimer) })
      // Keep the slow profile fetch alive in the background (deduplicated, bounded to 6s) so SQLite
      // public-person cache warms up even when the 1.2s foreground directory budget expires.
      if (!this.groupAvatarBackgroundFetches.has(memberKey) && this.groupAvatarBackgroundFetches.size < 32) {
        const bgTracked = livePromise.then(() => undefined, () => undefined).finally(() => {
          this.groupAvatarBackgroundFetches.delete(memberKey)
        })
        this.groupAvatarBackgroundFetches.set(memberKey, bgTracked)
      }
      let onParentAbort: (() => void) | undefined
      let timedOut = false
      const values = await Promise.race([
        livePromise.catch(error => {
          if (bgController.signal.aborted && !signal?.aborted) return undefined
          throw error
        }),
        new Promise<undefined>(resolve => {
          fgTimer = setTimeout(() => { timedOut = true; resolve(undefined) }, 1_200)
        }),
        ...(signal ? [new Promise<undefined>((_resolve, reject) => {
          onParentAbort = () => {
            if (fgTimer !== undefined) clearTimeout(fgTimer)
            reject(signal.reason)
          }
          if (signal.aborted) { onParentAbort(); return }
          signal.addEventListener('abort', onParentAbort, { once: true })
        })] : []),
      ]).finally(() => {
        if (fgTimer !== undefined) clearTimeout(fgTimer)
        if (onParentAbort !== undefined) signal?.removeEventListener('abort', onParentAbort)
      })
      signal?.throwIfAborted()
      const resolved = values
        ?? (timedOut && this.contacts.cachedGroupDirectoryAvatars
          ? await this.contacts.cachedGroupDirectoryAvatars(rows, actor).catch(() => undefined)
          : undefined)
      if (!resolved) return sources
      const byKey=new Map(resolved.map(source=>[source.sourceKey,source]))
      return sources.map(source=>byKey.get(source.sourceKey)??source)
    } catch(error) {
      signal?.throwIfAborted()
      if(error instanceof ArkmePluginError&&error.code==='team-account-changed')throw error
      if (this.contacts.cachedGroupDirectoryAvatars) {
        const fallback = await this.contacts.cachedGroupDirectoryAvatars(rows, actor).catch(() => undefined)
        if (fallback) {
          const byKey=new Map(fallback.map(source=>[source.sourceKey,source]))
          return sources.map(source=>byKey.get(source.sourceKey)??source)
        }
      }
      return sources
    }
  }

  private async sourceCard(raw:Record<string,unknown>,actor:number,conversation:string):Promise<import('../team-group-contract.js').TeamGroupSourceCard> {
    const group=obj(raw.group),latest=obj(raw.latest),member=obj(group.membership)
    if(str(raw.conversation_uid)!==conversation||!str(raw.card_uid)||str(raw.group_uid)!==group.chat_session_uid||str(raw.membership_uid)!==member.membership_uid
      ||str(latest.membership_uid)!==member.membership_uid||str(latest.group_uid)!==group.chat_session_uid||latest.active!==true||num(latest.sequence)<num(member.visible_from_seq))throw invalid()
    return {ref:await this.ref('source-card',{conversation,card:raw.card_uid,team:member.team_id,group:raw.group_uid,membership:raw.membership_uid},actor),key:await this.key(`source-card:${str(raw.card_uid)}`,actor),source:await this.groupSource(group,actor,str(member.team_id)),activityAt:num(raw.activity_at),
      latestRef:await this.ref('source-anchor',{conversation,card:raw.card_uid,team:member.team_id,group:raw.group_uid,membership:raw.membership_uid,sequence:latest.sequence,relation:latest.relation_uid},actor)}
  }

  private async workspaceRows(raw:Record<string,unknown>,actor:number,teamId:string,signal?:AbortSignal):Promise<import('../team-group-contract.js').TeamWorkspaceEntry[]> {
    const items=await Promise.all(list(raw.items).map(async row=>{
        const key=await this.key(`workspace:${str(row.key)}`,actor),activityAt=num(row.activity_at)
        if(row.conversation_kind==='team_group'){
          const rawGroup=obj(row.group)
          const ownerTeamId=typeof rawGroup.owner_team_id==='number'&&Number.isFinite(rawGroup.owner_team_id)?String(rawGroup.owner_team_id):str(rawGroup.owner_team_id).trim()
          const isOwner=(str(rawGroup.owner_kind)==='team'&&ownerTeamId===teamId)||str(obj(rawGroup.membership).role)==='owner'
          return {kind:'group' as const,key,activityAt,source:await this.groupSource(rawGroup,actor,teamId),entryKey:teamEntryCloudKey(actor,'group',`${teamId}:${str(rawGroup.chat_session_uid)}`),entryRef:await this.ref('entry-group',{team_id:recordOwnerId(teamId),group_uid:rawGroup.chat_session_uid},actor),...(isOwner?{isOwner:true}:{})}
        }
        const c=obj(row.conversation)
        if(row.conversation_kind!=='team_direct'||String(recordOwnerId(c.team_id))!==teamId||c.side!=='team')throw invalid()
        return {kind:'customer' as const,key,activityAt,conversation:{...await this.conversation(c,actor),...(row.source_card?{hasGroupSources:true}:{})},...(row.source_card?{sourceCard:await this.sourceCard(obj(row.source_card),actor,str(c.conversation_uid))}:{})}
    }))
    const groups=items.filter(item=>item.kind==='group')
    const rawGroups=list(raw.items).filter(row=>row.conversation_kind==='team_group').map(row=>obj(row.group))
    const decorated=await this.groupSourcesAvatars(groups.map(item=>item.source),rawGroups,actor,signal)
    let index=0
    return items.map(item=>item.kind==='group'?{...item,source:decorated[index++]!}:item)
  }

  private async workspaceOperation(operation:TeamAppOperation,p:Record<string,unknown>,actor:number,post:TeamOwnerPost,signal?:AbortSignal):Promise<unknown> {
    if(operation==='team.app.workspace.folders') {
      let selectedTeamId:string|undefined
      if(p.teamRef!==undefined) {
        const team=await this.open('team',p.teamRef,actor)
        selectedTeamId=String(recordOwnerId(team.team_id))
        if(team.environment!==this.runtime.config.environment||!/^[1-9][0-9]*$/.test(selectedTeamId))throw invalid()
      }
      const raw=await post('workspace/folders/query',{},true)
      if(!Array.isArray(raw.items)||!this.contacts?.chatDirectorySourceKey)throw invalid()
      const rows=list(raw.items).filter(row=>selectedTeamId===undefined||String(recordOwnerId(row.team_id))===selectedTeamId)
      return await Promise.all(rows.map(async row=>{
        const teamId=String(recordOwnerId(row.team_id)),group=obj(row.latest_group)
        if(!/^[1-9][0-9]*$/.test(teamId)||num(row.group_count)<1||!Array.isArray(row.groups)||num(row.unread_count)<0)throw invalid()
        const source=await this.groupSource(group,actor,teamId)
        const groups=await Promise.all(list(row.groups).map(async item=>{
          const groupUid=str(item.chat_session_uid)
          if(!groupUid||num(item.unread_count)<0||num(item.visible_from_seq)<1)throw invalid()
          const unread=num(item.unread_count)
          const effectiveUnread=typeof item.effective_unread_count==='number'&&Number.isSafeInteger(item.effective_unread_count)
            ?Math.max(0,Math.min(unread,item.effective_unread_count)):undefined
          const ownerKind=item.owner_kind==='team'||item.owner_kind==='user'?item.owner_kind:undefined
          const ownerTeamId=str(item.owner_team_id).trim()
          const membershipRole=item.membership_role==='owner'||item.membership_role==='member'?item.membership_role:undefined
          const isOwnerTeam = ownerKind === 'team' && ownerTeamId === teamId
            ? true
            : ownerKind === 'user' || (ownerKind === 'team' && ownerTeamId !== '' && ownerTeamId !== teamId)
              ? false
              : membershipRole === 'owner'
                ? true
                : membershipRole === 'member'
                  ? false
                  : undefined
          const title=str(item.title).trim()
          const activityAt=typeof item.activity_at==='number'&&Number.isSafeInteger(item.activity_at)&&item.activity_at>0?item.activity_at:undefined
          return {
            sourceKey:await this.contacts!.chatDirectorySourceKey!(actor,groupUid),
            unread,
            lastSeq:num(item.last_seq),
            ...(title?{title}:{}),
            ...(activityAt!==undefined?{activityAt}:{}),
            ...(typeof item.muted==='boolean'?{muted:item.muted}:{}),
            ...(typeof item.privacy_locked==='boolean'?{privacyLocked:item.privacy_locked}:{}),
            ...(effectiveUnread!==undefined?{effectiveUnread}:{}),
            ...(typeof item.has_personal_membership==='boolean'?{hasPersonalMembership:item.has_personal_membership}:{}),
            ...(ownerKind!==undefined?{ownerKind}:{}),
            ...(membershipRole!==undefined?{membershipRole}:{}),
            ...(isOwnerTeam!==undefined?{isOwnerTeam}:{}),
          } satisfies import('../team-group-contract.js').TeamWorkspaceFolderGroup
        }))
        if(groups.length!==row.group_count||groups.reduce((sum,item)=>sum+item.unread,0)!==row.unread_count)throw invalid()
        const folderEffectiveUnread=typeof row.effective_unread_count==='number'&&Number.isSafeInteger(row.effective_unread_count)
          ?Math.max(0,Math.min(num(row.unread_count),row.effective_unread_count)):undefined
        return {
          channel:await this.channel(row.channel,actor),
          activityAt:num(row.activity_at),
          preview:source.latestPreview??'',
          unread:num(row.unread_count),
          ...(folderEffectiveUnread!==undefined?{effectiveUnread:folderEffectiveUnread}:{}),
          ...(typeof row.has_muted_unread==='boolean'?{hasMutedUnread:row.has_muted_unread}:{}),
          groupCount:num(row.group_count),
          hasPublished:list(row.groups).some(item=>num(item.last_seq)>=num(item.visible_from_seq)),
          groups,
        } satisfies import('../team-group-contract.js').TeamWorkspaceFolder
      }))
    }
    if(operation==='team.app.workspace') {
      const team=await this.open('team',p.teamRef,actor),teamId=String(recordOwnerId(team.team_id))
      if(team.environment!==this.runtime.config.environment||!/^[1-9][0-9]*$/.test(teamId))throw invalid()
      const cursor=p.cursor?await this.open('workspace-page',p.cursor,actor):undefined
      if(cursor&&(cursor.team!==teamId||cursor.environment!==this.runtime.config.environment))throw invalid()
      const raw=await post('workspace/page',{team_id:teamId,cursor:cursor?.cursor??'',limit:p.limit??30},true,{stringIdFields:['team_id']})
      if(!Array.isArray(raw.items)||typeof raw.has_more!=='boolean'||typeof raw.complete!=='boolean'||!Array.isArray(raw.unavailable_sources)||raw.has_more&&!str(raw.next_cursor))throw invalid()
      const items=await this.workspaceRows(raw,actor,teamId,signal)
      if (!p.cursor && this.runtime.stateStore.teamAvatarManifest) {
        const descriptors: TeamAvatarDescriptor[] = []
        for (const row of items) {
          if (row.kind !== 'customer') continue
          for (const identity of [row.conversation.peerTeam, row.conversation.visitor, row.conversation.channel]) {
            if (identity?.imageRef && identity.imageKey) descriptors.push({ ref: identity.imageRef, key: identity.imageKey })
          }
        }
        if (descriptors.length > 0) {
          await this.recordTeamAvatarManifest(actor, 'team', descriptors).catch(() => undefined)
        }
      }
      return {items,hasMore:raw.has_more,complete:raw.complete,unavailableSources:raw.unavailable_sources.map(str),resetRequired:raw.reset_required===true,...(raw.has_more?{nextCursor:await this.ref('workspace-page',{team:teamId,cursor:raw.next_cursor},actor)}:{})} satisfies import('../team-group-contract.js').TeamWorkspacePage
    }
    if(operation==='team.app.sources.cards') {
      const c=await this.resolveConversation(str(p.conversationRef),actor)
      if(c.side!=='team')throw invalid()
      const cursor=p.cursor?await this.open('source-cards-page',p.cursor,actor):undefined
      if(cursor&&(cursor.conversation!==c.conversation_uid||cursor.environment!==this.runtime.config.environment))throw invalid()
      const raw=await post('group-sources/cards',{conversation_uid:c.conversation_uid,cursor:cursor?.cursor??'',limit:p.limit??30},true)
      if(!Array.isArray(raw.items)||typeof raw.has_more!=='boolean'||raw.has_more&&!str(raw.next_cursor))throw invalid()
      return {items:await Promise.all(list(raw.items).map(row=>this.sourceCard(row,actor,c.conversation_uid))),hasMore:raw.has_more,...(raw.has_more?{nextCursor:await this.ref('source-cards-page',{conversation:c.conversation_uid,cursor:raw.next_cursor},actor)}:{})}
    }
    const locating=operation==='team.app.sources.locate'
    const target=await this.open(locating?'source-anchor':'source-card',locating?p.anchorRef:p.cardRef,actor)
    if(target.environment!==this.runtime.config.environment)throw invalid()
    if(!locating) {
      const c=await this.resolveConversation(str(p.conversationRef),actor)
      if(c.side!=='team'||c.conversation_uid!==target.conversation)throw invalid()
    }
    const cursor=p.cursor?await this.open('source-occurrences-page',p.cursor,actor):undefined
    if(cursor&&(cursor.card!==target.card||cursor.environment!==this.runtime.config.environment))throw invalid()
    const raw=await post('group-sources/occurrences',{conversation_uid:target.conversation,card_uid:target.card,before_seq:locating?num(target.sequence)+1:num(cursor?.before),limit:locating?1:p.limit??30},true)
    const group=obj(raw.group),member=obj(group.membership)
    if(str(member.team_id)!==target.team||group.chat_session_uid!==target.group||member.membership_uid!==target.membership||!Array.isArray(raw.items)||typeof raw.has_more!=='boolean')throw invalid()
    const source=await this.groupSource(group,actor,str(member.team_id)),rows=list(raw.items)
    if(rows.some(row=>row.conversation_uid!==target.conversation||row.group_uid!==target.group||row.membership_uid!==target.membership||row.active!==true||num(row.sequence)<num(member.visible_from_seq)))throw invalid()
    if(locating) {
      const row=rows[0],record=obj(row?.record_ref)
      if(!row||row.relation_uid!==target.relation||row.sequence!==target.sequence||!this.privateChat?.readSourceAround)throw invalid()
      const page=await this.privateChat.readSourceAround(source.sourceRef,str(record.record_uid),recordOwnerId(record.owner_user_id),{beforeLimit:1,afterLimit:1,...(signal?{signal}:{})})
      const item=page.items.find(i=>i.sequence===row.sequence&&i.itemUid===record.record_uid)
      if(!item)throw invalid()
      const fresh=await post('group-sources/occurrences',{conversation_uid:target.conversation,card_uid:target.card,before_seq:num(target.sequence)+1,limit:1},true)
      const current=list(fresh.items)[0],freshGroup=obj(fresh.group)
      if(!current||current.relation_uid!==row.relation_uid||current.sequence!==row.sequence||current.record_version!==row.record_version||freshGroup.chat_session_uid!==target.group||obj(freshGroup.membership).membership_uid!==target.membership)throw invalid()
      return {source:page.source,item}
    }
    if(raw.has_more&&num(raw.before_seq)<1)throw invalid()
    return {source,items:await Promise.all(rows.map(async row=>({ref:await this.ref('source-anchor',{conversation:target.conversation,card:target.card,team:target.team,group:target.group,membership:target.membership,sequence:row.sequence,relation:row.relation_uid},actor),key:await this.key(`source-occurrence:${str(row.source_uid)}`,actor),sequence:num(row.sequence),occurredAt:num(row.occurred_at)}))),hasMore:raw.has_more,...(raw.has_more?{nextCursor:await this.ref('source-occurrences-page',{card:target.card,before:raw.before_seq},actor)}:{})}
  }

  private async dispatch(operation: TeamAppOperation, p: Record<string, unknown>, session: ArkmeSessionCredentials,
    post: TeamOwnerPost, signal?: AbortSignal): Promise<unknown> {
    const actor = session.userId
    if (operation === 'team.app.group.request') {
      const request=obj(p.request), kind=str(request.operation)
      if (!['join-context','command','status','participants','approvals','directory','invites'].includes(kind)) throw invalid()
      return this.dispatch(`team.app.group.${kind}` as TeamAppOperation, {...(kind==='command'?obj(request.command):request),expectedAccountKey:p.expectedAccountKey},session,post,signal)
    }
    if(operation==='team.app.workspace.request') {
      const request=obj(p.request),kind=str(request.operation)
      if(kind==='preferences') {
        const action=str(request.action)
        if(!['query','list','change'].includes(action))throw invalid()
        return this.entryPreferences.execute(`team.app.entries.${action}`,{...obj(request.params),scope:'workspace'},actor,this.runtime.config.environment,post)
      }
      if(kind==='resolve-entries') {
        const team=await this.open('team',request.teamRef,actor),teamId=String(recordOwnerId(team.team_id))
        if(team.environment!==this.runtime.config.environment||!Array.isArray(request.entries)||!request.entries.length||request.entries.length>100)throw invalid()
        const entries=await Promise.all(request.entries.map(e=>this.entryPreferences.resolve(e,actor)))
        const raw=await post('workspace/entries/query',{team_id:teamId,entries},true,{stringIdFields:['team_id']})
        if(!Array.isArray(raw.items)||typeof raw.complete!=='boolean')throw invalid()
        return {items:await this.workspaceRows(raw,actor,teamId,signal),complete:raw.complete,resetRequired:raw.reset_required===true,hasMore:false,unavailableSources:[]} satisfies import('../team-group-contract.js').TeamWorkspacePage
      }
      if(!['folders','page','cards','occurrences','locate'].includes(kind))throw invalid()
      return this.dispatch(kind==='folders'?'team.app.workspace.folders':kind==='page'?'team.app.workspace':`team.app.sources.${kind}` as TeamAppOperation,{...request,expectedAccountKey:p.expectedAccountKey},session,post,signal)
    }
    if(operation==='team.app.workspace'||operation==='team.app.workspace.folders'||operation.startsWith('team.app.sources.'))return this.workspaceOperation(operation,p,actor,post,signal)
    if (operation.startsWith('team.app.entries.')) return this.entryPreferences.execute(operation, p, actor, this.runtime.config.environment, post)
    if (operation === 'team.app.local-mark.capabilities' || operation === 'team.app.local-mark.list' || operation === 'team.app.local-mark.change') {
      return await this.localMarks(operation, p, session, signal)
    }
    const teamID = async () => {
      const value = await this.open('team', p.teamRef, actor)
      if ((operation === 'team.app.member-candidates' || operation.startsWith('team.app.members.add') || operation === 'team.app.member.self-nickname.set' || operation.startsWith('team.app.invite.') || operation.startsWith('team.app.hardware.')) && value.environment !== this.runtime.config.environment) throw invalid()
      const id = recordOwnerId(value.team_id)
      if (!id) throw invalid()
      return id
    }
    const conversation = async () => {
      const v = await this.open('conversation', p.conversationRef, actor)
      return { conversation_uid: v.conversation_uid, side: v.side }
    }
    const conversationProjection = async () => {
      const v = await this.open('conversation', p.conversationRef, actor)
      const teamId = recordOwnerId(v.team_id)
      return { conversation_uid: v.conversation_uid, side: v.side, ...(teamId !== undefined ? { team_id: teamId } : {}) }
    }
    const message = async () => {
      const v = await this.open('message', p.messageRef, actor)
      return { conversation_uid: v.conversation_uid, message_uid: v.message_uid, side: v.side }
    }
    const messageProjection = async () => {
      const v = await this.open('message', p.messageRef, actor)
      const teamId = recordOwnerId(v.team_id)
      return { conversation_uid: v.conversation_uid, message_uid: v.message_uid, side: v.side, ...(teamId !== undefined ? { team_id: teamId } : {}) }
    }
    if (operation === 'team.app.history' || operation === 'team.app.history.chunk') {
      let context: {conversation_uid:string;side:TeamSide}
      if (operation === 'team.app.history.chunk') {
        const value = await this.open('history-result', p.resultRef, actor)
        if (!str(value.conversation_uid) || !['team','external'].includes(str(value.side))) throw invalid()
        context = {conversation_uid:str(value.conversation_uid),side:value.side as TeamSide}
      } else context = await this.resolveConversation(str(p.conversationRef), actor)
      const adapter: TeamHistoryAdapter = {
        viewer:actor,context,routePath:this.runtime.config.routePath,post,
        seal:(kind,value)=>this.ref(kind,value,actor),open:(kind,ref)=>this.open(kind,ref,actor),
        identity:(value,id)=>this.identity(value,actor,{id,context}),
        preview:async raw=>{
          if (!str(raw.message_uid) || num(raw.seq)<=0 || !['team','external'].includes(str(raw.side))) throw invalid()
          return {historyPreview:true,historyMedia:list(raw.media).map(v=>({name:str(v.name),kind:str(v.kind)})),
            ref:await this.ref('message',{...context,message_uid:raw.message_uid},actor),key:await this.key(str(raw.message_uid),actor),
            seq:num(raw.seq),revision:num(raw.revision),version:num(raw.version),side:raw.side as TeamSide,
            sender:await this.identity(raw.sender,actor,{id:raw.actor_user_id,context}),own:raw.own===true,
            state:'published',createdAt:num(raw.created_at),canEdit:false,canDelete:false,contentStatus:'available',media:[],
            content:{text_content:str(raw.text),title:str(raw.title),template_kind:1,content_payload:{text_format:'plain'}}}
        },
      }
      return operation === 'team.app.history.chunk'
        ? await teamHistoryChunk(adapter,str(p.resultRef),str(p.cursor)||undefined)
        : await teamHistoryOperation(adapter,p.action as TeamHistoryAction,(p.options ?? {}) as TeamHistoryOptions)
    }
    switch (operation) {
      case 'team.app.snapshot.capabilities': {
        try { const data = await post('conversations/messages/metadata/capabilities', {}, true); return { schemaVersion: data.schema_version === 1 ? 1 : 0, recordPropertiesVersion: data.schema_version === 1 && data.record_properties_version === 1 ? 1 : 0 } }
        catch (error) { if (error instanceof ArkmePluginError && error.upstreamStatus === 404) return {schemaVersion: 0,recordPropertiesVersion:0}; throw error }
      }
      case 'team.app.snapshot.seal': {
        const capability = obj(await this.dispatch('team.app.snapshot.capabilities',{},session,post,signal))
        if (capability.recordPropertiesVersion !== 1) throw new ArkmePluginError('team-snapshot-unsupported','当前服务尚不支持完整快记属性',false,409)
        if(p.kind!=='send'&&p.kind!=='edit')throw invalid()
        const context = await conversation(), uid = str(p.operationUid), kind = p.kind === 'edit' ? 'edit' : 'send'
        if (!/^[\da-f]{8}(-[\da-f]{4}){3}-[\da-f]{12}$/iu.test(uid) || !await this.runtime.stateStore.uniqueCode()) throw invalid()
        const target = kind === 'edit' ? await message() : undefined
        if (target && (target.conversation_uid !== context.conversation_uid || target.side !== context.side)) throw invalid()
        const metadata = kind === 'send' ? readTeamRecordMetadata(p.metadata) : readTeamEditMetadata(p.metadata)
        if (kind === 'edit' && (metadata as import('../team-snapshot-contract.js').TeamEditMetadata).revision_uid !== uid) throw invalid()
        return { metadataRef: await this.codec.seal('team-app-capture', {viewer:actor, environment:this.runtime.config.environment, ...context, operation_uid:uid, kind, ...(target ? {message_uid:target.message_uid} : {}), metadata}) }
      }
      case 'team.app.snapshot.read': case 'team.app.snapshot.receipt': {
        const context = await conversation(), target = await message()
        if (target.conversation_uid !== context.conversation_uid || target.side !== context.side) throw invalid()
        const capability=obj(await this.dispatch('team.app.snapshot.capabilities',{},session,post,signal))
        if(capability.schemaVersion!==1)throw new ArkmePluginError('team-snapshot-unsupported','当前服务尚不支持团队记忆快照',false,409)
        if (operation === 'team.app.snapshot.receipt') {
          const data = await post('conversations/messages/edit-receipt/get', {...target, revision_uid:str(p.revisionUid)}, true)
          return {revisionUid:str(data.revision_uid), accepted:data.accepted===true, ...(num(data.accepted_version)>0?{acceptedVersion:num(data.accepted_version)}:{}), ...(num(data.current_version)>0?{currentVersion:num(data.current_version)}:{})}
        }
        const raw = await post('conversations/messages/snapshot/get', target, true)
        const snapshot = decodeTeamMessageSnapshot(raw, str(p.messageRef))
        const background = await this.mediaItems(Array.isArray(raw.background_sound) ? raw.background_sound.filter(file => obj(file).delivery_state === 1) : [], actor, {...target,private_snapshot:true}, snapshot.version)
        if (background.length) {
          snapshot.detail.backgroundSound = 'available'
          snapshot.detail.backgroundSoundPlayback = {mediaRefs:[],mediaUrls:background.map(file => file.url),amplitudes:(Array.isArray(raw.background_sound_amplitudes) ? raw.background_sound_amplitudes : []).filter((n):n is number => typeof n === 'number' && Number.isFinite(n) && n >= 0 && n <= 1).slice(-4096)}
        }
        return snapshot
      }

      case 'team.app.external.mine': case 'team.app.external.share': {
        const source = await this.contacts?.openSourceRef?.(str(p.sourceRef), actor)
        if (!source || source.kind !== 'private_chat') throw invalid()
        const data = operation === 'team.app.external.share'
          ? await post('external-chats/share', { team_id: await teamID(), chat_session_uid: source.ownerRef })
          : await post('external-chats/mine', { chat_session_uid: source.ownerRef }, true)
        const rows = operation === 'team.app.external.share' ? [data] : list(data.items)
        return { items: await Promise.all(rows.map(v => this.externalShare(v, actor))), hasMore: false }
      }
      case 'team.app.external.unshare': {
        const v = await this.open('external-share', p.shareRef, actor)
        const result = await post('external-chats/unshare', { share_uid: v.share_uid })
        this.revokeTeamThumbScope(actor, `team_ext:${str(v.share_uid)}`)
        return result
      }
      case 'team.app.external.list': {
        const data = await post('external-chats/list', { team_id: await teamID(), limit: 50,
          ...(p.cursor ? { page_cursor: (await this.open('external-cursor', p.cursor, actor)).cursor } : {}) }, true)
        return { items: await Promise.all(list(data.items).map(v => this.externalShare(v, actor))), hasMore: data.has_more === true,
          ...(data.next_page_cursor ? { nextCursor: await this.ref('external-cursor', { cursor: data.next_page_cursor }, actor) } : {}) }
      }
      case 'team.app.external.page': {
        const grant = await this.open('external-share', p.shareRef, actor)
        const extShareUid = str(grant.share_uid)
        const extStartSeq = this.revocationSeq
        const extThumbFence = extShareUid
          ? this.mediaThumbStore().captureFence(this.runtime.config.environment, actor, [`team_ext:${extShareUid}`])
          : undefined
        let data: Record<string, unknown>
        try {
          data = await post('external-chats/page', { share_uid: grant.share_uid, before_seq: num(p.beforeSeq), limit: 50 }, true)
        } catch (caught) {
          if (this.isExternalPageAccessDenied(caught)) this.revokeTeamThumbScope(actor, `team_ext:${extShareUid}`)
          throw caught
        }
        const mediaUrls: Record<string,string> = {}
        const items = await Promise.all(list(data.items).map(async v => {
          const rel = obj(v.relation), record = obj(v.record), body = num(record.status) === 1 ? obj(record.payload) : {}
          const shareUid = extShareUid, seqNum = num(rel.seq)
          const seqScope = `team_ext_seq:${shareUid}:${String(seqNum)}`
          const extVer = num(body.version)
          const extVerKey = `${this.runtime.config.environment}:${String(actor)}:ext:${shareUid}:${String(seqNum)}`
          const itemStillValid = () => {
            if (extThumbFence !== undefined && !this.mediaThumbStore().isFenceValid(extThumbFence)) return false
            if (this.wasRevokedSince(actor, [`team_ext:${shareUid}`, seqScope], extStartSeq)) return false
            const observed = this.latestObservedVersions.get(extVerKey)
            return !(observed !== undefined && extVer > 0 && extVer < observed.version)
          }
          if (num(record.status) !== 1) {
            this.revokeTeamThumbScope(actor, seqScope)
          } else if (itemStillValid()) {
            if (this.hasOlderVersionInFlightOrVerified(actor, seqScope, extVerKey, extVer)) {
              this.revokeTeamThumbScope(actor, seqScope, { onlyOlderThanVersion: extVer })
            }
            this.recordObservedVersion(actor, extVerKey, extVer, [`team_ext:${shareUid}`, seqScope])
          }
          const attachments = sharedAttachments(body)
          const blocks = await Promise.all(attachments.map(async ({file: f, path}, sortOrder) => {
            const payload = { share_uid: grant.share_uid, seq: seqNum, media_path: path, record_version: extVer, file_asset_uid: str(f.file_asset_uid), file_uid: str(f.file_uid), file_name: str(f.file_name) || str(f.name), mime_type: str(f.mime_type) }
            const ref = await this.ref('media', payload, actor)
            // Re-verify share/seq revocation & monotonic version AFTER async ref sealing so revocations during seal never re-verify stale assets.
            if (num(record.status) === 1 && str(f.mime_type).startsWith('image/') && itemStillValid()) {
              const desc = this.teamMediaCacheDescriptor(payload, actor)
              this.markOnlineAssetVerified(actor, desc.cacheKey, desc.scopes, extVer)
            }
            mediaUrls[ref] = `${this.runtime.config.routePath}/team/media?ref=${encodeURIComponent(ref)}`
            return sharedContentBlock(f, ref, sortOrder)
          }))
          const contentBlocks = blocks.filter((_, index) => attachments[index]?.path[0] === 'media_display_items')
          const forwardRecords = sharedForwardPreview(body, attachments, blocks, actor, num(rel.attach_at))
          const sharedRecording = this.privateChat?.chatSharedRecordingPreview?.(v)
          const sender = recordOwnerId(rel.sender_user_id), sharer = recordOwnerId(grant.sharer_id)
          return { itemUid: await this.key(`external:${String(grant.share_uid)}:${str(rel.rel_uid)}`, actor),
            senderSide: sender !== 0 && sharer !== 0 ? sender === sharer ? 'sharer' as const : 'peer' as const : 'unknown' as const,
            senderName: str(rel.display_name_snapshot) || (recordOwnerId(rel.sender_user_id) === recordOwnerId(grant.sharer_id) ? str(grant.sharer_name) || '分享成员' : str(grant.peer_name) || '聊天对方'), isMe: false,
            sendAtMillis: num(rel.attach_at), title: str(body.title), textContent: num(record.status) === 1 ? remapLongArticleAssets(str(body.text_content), new Map(list(body.media_display_items).map((f, index) => [`arkme-asset:${str(f.file_asset_uid)}`, `arkme-asset:media-${index}`]))) : '内容当前不可用',
            textFormat: obj(body.content_payload).text_format === 'markdown' ? 'markdown' as const : 'plain' as const,
            status: 1, version: num(body.version), templateKind: num(body.template_kind), displayKind: num(body.display_kind), contentBlocks,
            ...(forwardRecords ? {forwardRecords} : {}), ...(sharedRecording ? {sharedRecording} : {}) }
        }))
        return { items, hasMore: data.has_more === true, beforeSeq: num(data.next_before_seq), mediaUrls }
      }
      case 'team.app.feature-links.get':
      case 'team.app.feature-links.save': {
        const id = await teamID(), save = operation === 'team.app.feature-links.save'
        const items = save ? readTeamFeatureLinks(p.items) : undefined
        if (save && (!items || !Number.isSafeInteger(p.expectedRevision) || Number(p.expectedRevision) < 0 || !teamFeatureLinkId(p.requestUid))) throw invalid()
        const data = await post(`feature-links/${save ? 'save' : 'get'}`, { team_id: id,
          ...(save ? { expected_revision: p.expectedRevision, request_uid: p.requestUid, items } : {}) }, !save)
        const rows = readTeamFeatureLinks(data.items)
        if (data.schema_version !== 1 || !Number.isSafeInteger(data.revision) || Number(data.revision) < 0
          || typeof data.can_manage !== 'boolean' || data.max_items !== MAX_TEAM_FEATURE_LINKS || !rows
          || save && data.revision !== Number(p.expectedRevision) + 1) throw invalid()
        return { schemaVersion: 1, revision: Number(data.revision), canManage: data.can_manage, maxItems: MAX_TEAM_FEATURE_LINKS, items: rows } satisfies TeamFeatureLinks
      }
      case 'team.app.templates.list': {
        try {
          const data = await post('templates/list', {}, true)
          return sanitizeTemplatesCatalog(data) ?? BUILTIN_TEAM_TEMPLATES_CATALOG
        } catch {
          return BUILTIN_TEAM_TEMPLATES_CATALOG
        }
      }
      case 'team.app.recommended-entries.get':
      case 'team.app.recommended-entries.save': {
        const id = await teamID(), save = operation === 'team.app.recommended-entries.save'
        const items = save ? sanitizeRecommendedEntries(p.items) : undefined
        if (save && (!items || !Number.isSafeInteger(p.expectedRevision) || Number(p.expectedRevision) < 0 || !teamFeatureLinkId(p.requestUid))) throw invalid()
        const data = await post(`recommended-entries/${save ? 'save' : 'get'}`, { team_id: id,
          ...(save ? { expected_revision: p.expectedRevision, request_uid: p.requestUid, items } : {}) }, !save)
        const parsedRows = sanitizeRecommendedEntries(data.items)
        if (!parsedRows) {
          return {
            schemaVersion: 1,
            revision: -1,
            canManage: false,
            maxItems: MAX_TEAM_RECOMMENDED_ENTRIES,
            items: [],
            degraded: true,
          } satisfies TeamRecommendedEntriesSnapshot
        }
        return {
          schemaVersion: 1,
          revision: Number.isSafeInteger(data.revision) && Number(data.revision) >= 0 ? Number(data.revision) : 0,
          canManage: data.can_manage === true,
          maxItems: MAX_TEAM_RECOMMENDED_ENTRIES,
          items: parsedRows,
        } satisfies TeamRecommendedEntriesSnapshot
      }
      case 'team.app.shortcut-pins.get':
      case 'team.app.shortcut-pins.save': {
        const save = operation === 'team.app.shortcut-pins.save'
        const items = save ? sanitizeShortcutPins(p.items) : undefined
        if (save && (!items || !Number.isSafeInteger(p.expectedRevision) || Number(p.expectedRevision) < 0 || !teamFeatureLinkId(p.requestUid))) throw invalid()
        const raw = await this.runtime.authenticatedTeamPost<unknown>(
          `/api/v1/user/shortcut-pins/${save ? 'save' : 'get'}`,
          save ? { expected_revision: p.expectedRevision, request_uid: p.requestUid, items } : {},
          session,
          signal,
          !save,
        )
        const current = await this.runtime.accountScopedSession()
        if (!current || current.userId !== actor || current.refreshToken !== session.refreshToken) {
          throw new ArkmePluginError('team-account-changed', '登录账号已变化，请重试', false, 409)
        }
        const data = obj(raw)
        const parsedRows = sanitizeShortcutPins(data.items)
        if (!parsedRows) {
          return {
            schemaVersion: 1,
            revision: -1,
            maxItems: MAX_USER_SHORTCUT_PINS,
            items: [],
            degraded: true,
          } satisfies UserShortcutPinsSnapshot
        }
        return {
          schemaVersion: 1,
          revision: Number.isSafeInteger(data.revision) && Number(data.revision) >= 0 ? Number(data.revision) : 0,
          maxItems: MAX_USER_SHORTCUT_PINS,
          items: parsedRows,
        } satisfies UserShortcutPinsSnapshot
      }
      case 'team.app.profile.get':return await this.profile((await post('profile/get',{team_id:await teamID()},true)).team,actor)
      case 'team.app.profile.status':return await this.profileResult(await post('profile/update/status',{team_id:await teamID(),request_uid:str(p.requestUid)},true),actor)
      case 'team.app.profile.update': {
        const id=await teamID(),patch=obj(p.avatar);
        if(!Number.isSafeInteger(p.expectedRevision)||Number(p.expectedRevision)<0||!str(p.requestUid)||str(p.requestUid).length>128)throw invalid()
        if(p.name!==undefined&&(typeof p.name!=='string'||[...p.name.trim()].length<1||[...p.name.trim()].length>64))throw invalid()
        const body:Record<string,unknown>={team_id:id,expected_revision:p.expectedRevision,request_uid:p.requestUid,...(p.name===undefined?{}:{name:str(p.name).trim()})}
        if(p.avatar!==undefined){
          if(patch.action==='default')body.avatar={action:'default'}
          else if(patch.action==='custom') {const upload=await this.open('profile-upload',patch.uploadRef,actor);if(String(upload.team_id)!==String(id))throw invalid();body.avatar={action:'custom',upload_uid:upload.upload_uid}}
          else throw invalid()
        }
        let result:Record<string,unknown>
        try{result=await post('profile/update',body)}catch(error){
          // A definitive rejection must not be replaced by an older receipt for
          // the same UID with different command contents or authority.
          if(error instanceof ArkmeUpstreamResponseError &&
            ['not_owner','not_accessible','version_conflict','idempotency_conflict','invalid_team_profile','profile_edit_rejected'].includes(str(obj(error.responseData).reason)))throw error
          const status=await post('profile/update/status',{team_id:id,request_uid:p.requestUid},true).catch(()=>undefined)
          if(!status||num(status.accepted_revision)<=0)throw error
          result=status
        }
        return await this.profileResult(result,actor)
      }
      case 'team.app.profile.avatar.upload': {
        const id=await teamID(),uploadUid=str(p.uploadUid)
        if(!/^[A-Za-z0-9._:-]{1,128}$/.test(uploadUid))throw invalid()
        // Authority is checked before decoding bytes, and again when accepting the candidate.
        const current=await post('profile/get',{team_id:id},true);if(obj(current.team).can_edit_profile!==true)throw new ArkmePluginError('team-not_owner',reasons.not_owner!,false,403)
        const bytes=await squareProfileImage(str(p.contentBase64));signal?.throwIfAborted()
        const prepared=await post('profile/avatar/prepare-upload',{team_id:id,upload_uid:uploadUid,planned_size:bytes.length,file_hash:createHash('sha256').update(bytes).digest('hex'),mime_type:'image/jpeg'})
        if(!str(prepared.file_asset_uid)) {
          const headers=Object.fromEntries(Object.entries(obj(prepared.upload_headers)).filter((entry):entry is [string,string]=>typeof entry[1]==='string'))
          const response=await this.runtime.fetchImpl(authorizedStorageURL(str(prepared.upload_url)),{method:'PUT',body:Uint8Array.from(bytes),headers,redirect:'error',signal:AbortSignal.any([AbortSignal.timeout(120_000),...(signal?[signal]:[])])})
          await response.body?.cancel();if(!response.ok)throw new ArkmePluginError('team-avatar-upload-failed','头像上传失败，请重试',true,502)
        }
        await post('profile/avatar/complete-upload',{team_id:id,upload_uid:uploadUid})
        return {uploadRef:await this.ref('profile-upload',{team_id:id,upload_uid:uploadUid},actor)}
      }
      case 'team.app.profile.avatar.abort': {const upload=await this.open('profile-upload',p.uploadRef,actor);return await post('profile/avatar/abort-upload',{team_id:upload.team_id,upload_uid:upload.upload_uid})}
      case 'team.app.attention': {
        const data = await post('conversations/attention', {}, true)
        return { external: data.external === true, team: data.team === true, applications: data.applications === true }
      }
      case 'team.app.teams': case 'team.app.directory': {
        const data = await post('list-mine', {}, true)
        const teams = await Promise.all(list(data.teams).map(v => this.team(v, actor)))
        if (operation === 'team.app.teams') return teams
        const offset = p.cursor ? num((await this.open('directory-cursor', p.cursor, actor)).offset) : 0
        const limit = Math.min(100, Math.max(1, num(p.limit) || 50))
        const hasMore = offset + limit < teams.length
        const items = p.countOnly === true ? [] : teams.slice(offset, offset + limit).map(v => ({ kind: 'team' as const, teamRef: v.teamRef, displayName: v.name, publicId: v.jotmoId, role: v.currentUserRole, ...(v.avatar?{avatar:v.avatar}:{}) }))
        return { section: 'teams', items, total: teams.length, hasMore: p.countOnly === true ? false : hasMore,
          ...(hasMore ? { nextCursor: await this.ref('directory-cursor', { offset: offset + limit }, actor) } : {}) } satisfies ArkmeDirectoryPage
      }
      case 'team.app.members': {
        const id = await teamID()
        const mentionsOnly = p.mentionCandidates === true
        if (mentionsOnly && p.conversationRef === undefined) throw invalid()
        let context: Record<string, unknown> | undefined, visitor: TeamIdentity | undefined
        if (p.conversationRef !== undefined) {
          context = await this.open('conversation', p.conversationRef, actor)
          const team = await this.open('team', p.teamRef, actor)
          if (context.side !== 'team' || context.environment !== this.runtime.config.environment || team.environment !== this.runtime.config.environment
            || p.limit !== undefined && (!Number.isSafeInteger(p.limit) || Number(p.limit) < 1 || Number(p.limit) > 100)) throw invalid()
        }
        const readContext = async () => {
          if (!context) return
          const data = await post('conversations/timeline/page', { conversation_uid: context.conversation_uid, side: 'team', before_seq: 0, limit: 1 }, true)
          const current = obj(data.conversation), peer = obj(current.visitor)
          if (current.conversation_uid !== context.conversation_uid || current.side !== 'team' || String(obj(current.channel).team_id) !== String(id)) throw invalid()
          if (peer.kind === 'person' && peer.account_state === 'active' && recordOwnerId(current.external_user_id)) {
            visitor = await this.identity(peer, actor, {id: current.external_user_id, context})
          }
        }
        const cursor = p.pageCursor ? await this.open('member-cursor', p.pageCursor, actor) : undefined
        if (cursor && (context ? cursor.environment !== this.runtime.config.environment || String(cursor.team_id) !== String(id) || cursor.conversation_uid !== context.conversation_uid : cursor.conversation_uid !== undefined)) throw invalid()
        const readMembers = () => post('members/snapshot', { team_id: id, limit: num(p.limit) || 50, ...(cursor ? { cursor: cursor.cursor } : {}) }, true)
        // Each endpoint authorizes this viewer independently. Candidates leave this
        // owner only after both the current conversation and membership agree.
        const [data, mine] = mentionsOnly
          ? await Promise.all([readMembers(), readContext().then(() => ({}))])
          : (await readContext(), await Promise.all([readMembers(), post('list-mine', {}, true)]))
        if (!Number.isSafeInteger(data.member_count) || Number(data.member_count) < 1 || !Number.isSafeInteger(data.membership_revision) || Number(data.membership_revision) < 0 || typeof data.can_add_members !== 'boolean' || typeof data.has_more !== 'boolean' || !Array.isArray(data.items) || data.has_more && !str(data.next_cursor)) throw invalid()
        if (mentionsOnly) {
          const items = await Promise.all(list(data.items).filter(v => recordOwnerId(v.user_id)).map(v => this.identity({kind:'person',nickname:str(v.display_name)||'用户',avatar_url:v.avatar_url}, actor, {id:v.user_id,context:context!})))
          if (!cursor && visitor?.personRef && !items.some(v => v.personKey === visitor!.personKey)) items.push(visitor)
          return {items,hasMore:data.has_more,...(data.next_cursor ? {nextCursor:await this.ref('member-cursor',{cursor:data.next_cursor,team_id:id,conversation_uid:context!.conversation_uid},actor)} : {})} satisfies import('../team-message-contract.js').TeamMentionCandidatePage
        }
        const selected = list((mine as Record<string, unknown>).teams).find(v => String(v.team_id) === String(id))
        if (!selected) throw new ArkmePluginError('team-not_accessible', reasons.not_accessible!, false, 403)
        const members = list(data.items)
        // Membership renders immediately; the App can enrich this page separately.
        // Cache only decoration, scoped to the viewer. Membership/permissions are
        // still obtained above on every request, never from this cache.
        const ids = [...new Set(members.flatMap(v => v.jotmo_id ? [str(v.jotmo_id)] : []))]
        const presentations = new Map<string, { avatarRef?: string; avatarFallback?: import('../types.js').ArkmeGroupAvatarFallback }>()
        for (const [key, cached] of this.memberAvatars) if (cached.expires <= Date.now()) this.memberAvatars.delete(key)
        for (const id of ids) {
          const cached = this.memberAvatars.get(`${actor}:${id}`)
          if (cached) presentations.set(id, cached.value)
        }
        let avatarState: TeamMembers['avatarState'] = ids.length ? 'pending' : 'ready'
        if (ids.length && p.avatarMode !== 'deferred') {
          const avatarSignal = AbortSignal.any([AbortSignal.timeout(p.avatarMode === 'wait' ? 8_000 : 1_500), ...(signal ? [signal] : [])])
          try {
            const fresh = await this.avatars.publicAvatarPresentationsByArkmeIds(ids, avatarSignal)
            avatarState = 'ready'
            for (const id of ids) {
              const value = fresh.get(id)
              // Missing entries are not evidence of a removed avatar.
              if (value === undefined) { avatarState = 'unavailable'; continue }
              presentations.set(id, value)
              this.memberAvatars.delete(`${actor}:${id}`)
              this.memberAvatars.set(`${actor}:${id}`, { value, expires: Date.now() + 5 * 60_000 })
            }
            while (this.memberAvatars.size > 1_000) this.memberAvatars.delete(this.memberAvatars.keys().next().value!)
          } catch (error) {
            if (signal?.aborted) throw error
            avatarState = 'unavailable'
          }
        }
        const authoritativelyResolved = p.avatarMode !== 'deferred' && avatarState === 'ready'
        return { ...(visitor ? {visitor} : {}), team: await this.team(selected, actor), totalCount: num(data.member_count), membershipRevision:num(data.membership_revision), canAddMembers:data.can_add_members===true, hasMore: data.has_more === true, avatarState,
          ...(data.next_cursor ? { nextPageCursor: await this.ref('member-cursor', { cursor: data.next_cursor, ...(context ? {team_id: id, conversation_uid: context.conversation_uid} : {}) }, actor) } : {}),
          items: await Promise.all(members.map(async v => {
            const memberOwnerId = recordOwnerId(v.user_id)
            const jotmoId = v.jotmo_id ? str(v.jotmo_id) : ''
            const cachedOrFresh = jotmoId !== '' ? presentations.get(jotmoId) : undefined
            // On deferred reads, prefer the fresh snapshot avatar_url sealed via Team's own image channel
            // so first paint shows real avatars without writing into ProfileService's shared avatar cache
            // or letting stale 5m memberAvatars cache mask a newly uploaded photo.
            let teamImage: { ref: string; key: string } | undefined
            let snapshotFallback: import('../types.js').ArkmeGroupAvatarFallback | undefined
            const rawUrl = str(v.avatar_url).trim()
            if (!authoritativelyResolved && rawUrl !== '') {
              if (rawUrl.startsWith('phone_avatar://')) {
                snapshotFallback = parseTeamPhoneAvatarFallback(rawUrl)
              } else {
                try {
                  const trustedUrl = trustedAvatarImageUrl(this.runtime.config.environment, rawUrl).toString()
                  teamImage = {
                    ref: await this.ref('image', { url: trustedUrl }, actor),
                    key: await this.key(`image:${imagePresentationIdentity(trustedUrl)}`, actor),
                  }
                } catch { /* Reject untrusted optional avatar URLs cleanly. */ }
              }
            }
            const avatarPresentation = teamImage !== undefined
              ? { teamImage }
              : snapshotFallback !== undefined
                ? { avatarFallback: snapshotFallback }
                : (cachedOrFresh ?? {})
            const identityState = v.identity_state === 'ready' ? 'ready' as const : v.identity_state === 'unavailable' ? 'unavailable' as const : 'incomplete' as const
            const teamNickname = Object.hasOwn(v, 'team_nickname') && typeof v.team_nickname === 'string'
              ? sanitizeTeamMemberNickname(v.team_nickname)
              : undefined
            const explicitArkmeNickname = Object.hasOwn(v, 'arkme_nickname') && typeof v.arkme_nickname === 'string'
              ? v.arkme_nickname.trim()
              : ''
            const rawDisplayName = str(v.display_name).trim()
            const fallbackGlobalNickname = identityState !== 'unavailable'
              && rawDisplayName !== ''
              && !(identityState === 'incomplete' && (rawDisplayName === '用户' || rawDisplayName === '团队成员'))
              ? rawDisplayName
              : ''
            const arkmeNickname = explicitArkmeNickname || fallbackGlobalNickname || undefined
            return {
              ...(memberOwnerId ? {
                personKey: await this.key(`person:${memberOwnerId}`, actor),
                isMe: String(memberOwnerId) === String(actor),
              } : {}),
              ...(context && memberOwnerId ? {
                personRef: await this.ref('person', {conversation_uid: context.conversation_uid, side: 'team', user_id: memberOwnerId, team_id: id, presence_eligible: true}, actor),
              } : {}),
              key: await this.key(`member:${String(id)}:${memberOwnerId}`, actor),
              userRef: await this.ref('member', { team_id: id, user_id: memberOwnerId }, actor), displayName: str(v.display_name) || '用户',
              ...(teamNickname === undefined ? {} : { teamNickname }),
              ...(arkmeNickname === undefined ? {} : { arkmeNickname }),
              ...(jotmoId !== '' ? { jotmoId } : {}),
              ...avatarPresentation,
              identityState,
              role: role(v.role), joinedAtMillis: num(v.joined_at), canRemove: v.can_remove === true, canSetRole: v.can_set_role === true,
            }
          })),
        } satisfies TeamMembers
      }
      case 'team.app.presence': {
        signal?.throwIfAborted()
        const teamPayload = await this.open('team', p.teamRef, actor)
        if (teamPayload.environment !== this.runtime.config.environment) throw invalid()
        const rawTeamId = recordOwnerId(teamPayload.team_id)
        const parsedTeamId: number | string | undefined = typeof rawTeamId === 'number'
          ? (Number.isSafeInteger(rawTeamId) && rawTeamId > 0 ? rawTeamId : undefined)
          : (typeof rawTeamId === 'string' && /^[1-9]\d*$/.test(rawTeamId.trim()) ? rawTeamId.trim() : undefined)
        if (parsedTeamId === undefined) throw invalid()
        let conversationContext: Record<string, unknown> | undefined
        if (p.conversationRef !== undefined) {
          conversationContext = await this.open('conversation', p.conversationRef, actor)
          if (conversationContext.environment !== this.runtime.config.environment) throw invalid()
          if (conversationContext.side !== 'team') {
            return { displayMode: 'full', items: {}, failedMemberRefs: [] } satisfies ArkmeGroupMemberPresenceBatch
          }
          const convTeamId = recordOwnerId(conversationContext.team_id)
          if (convTeamId === undefined || String(convTeamId) !== String(rawTeamId)) {
            throw invalid()
          }
        }
        const rawRefs = p.targetRefs
        if (!Array.isArray(rawRefs) || rawRefs.length < 1 || rawRefs.length > ARKME_GROUP_MEMBER_PRESENCE_MAX_TARGETS) {
          throw new ArkmePluginError(
            'member-presence-invalid',
            `每次需要 1 至 ${String(ARKME_GROUP_MEMBER_PRESENCE_MAX_TARGETS)} 个成员引用`,
            false,
            400,
          )
        }
        const uniqueRefs: string[] = []
        const seenRefs = new Set<string>()
        for (const ref of rawRefs) {
          if (typeof ref !== 'string' || ref.trim() === '') {
            throw new ArkmePluginError('member-presence-invalid', '成员引用必须为非空字符串', false, 400)
          }
          if (!seenRefs.has(ref)) {
            seenRefs.add(ref)
            uniqueRefs.push(ref)
          }
        }
        const refsByUserId = new Map<number, string[]>()
        const orderedUserIds: number[] = []
        for (const ref of uniqueRefs) {
          signal?.throwIfAborted()
          let targetIdRaw: unknown
          if (conversationContext !== undefined) {
            const person = await this.open('person', ref, actor)
            if (person.environment !== this.runtime.config.environment) throw invalid()
            const personTeamId = recordOwnerId(person.team_id)
            if (
              person.side !== 'team'
              || person.conversation_uid !== conversationContext.conversation_uid
              || person.presence_eligible !== true
              || personTeamId === undefined
              || String(personTeamId) !== String(rawTeamId)
            ) {
              throw invalid()
            }
            targetIdRaw = person.user_id
          } else {
            const member = await this.open('member', ref, actor)
            if (member.environment !== this.runtime.config.environment) throw invalid()
            if (String(member.team_id) !== String(rawTeamId)) throw invalid()
            targetIdRaw = member.user_id
          }
          const targetUserId = recordOwnerId(targetIdRaw)
          if (typeof targetUserId !== 'number' || !Number.isSafeInteger(targetUserId) || targetUserId <= 0) continue
          if (targetUserId === actor) continue
          const existing = refsByUserId.get(targetUserId)
          if (existing === undefined) {
            refsByUserId.set(targetUserId, [ref])
            orderedUserIds.push(targetUserId)
          } else {
            existing.push(ref)
          }
        }
        if (orderedUserIds.length === 0) {
          return { displayMode: 'full', items: {}, failedMemberRefs: [] } satisfies ArkmeGroupMemberPresenceBatch
        }
        const items: ArkmeGroupMemberPresenceBatch['items'] = {}
        const failedMemberRefs: string[] = []
        let resolvedDisplayMode = 'full'
        let succeededChunks = 0
        let firstError: unknown
        for (let offset = 0; offset < orderedUserIds.length; offset += ARKME_PRESENCE_BATCH_CHUNK_SIZE) {
          signal?.throwIfAborted()
          const chunkUserIds = orderedUserIds.slice(offset, offset + ARKME_PRESENCE_BATCH_CHUNK_SIZE)
          const chunkRefs = chunkUserIds.flatMap(uid => refsByUserId.get(uid) ?? [])
          try {
            const data = await this.runtime.authenticatedChatPost<Record<string, unknown>>(
              '/api/v1/chats/presence/batch-get',
              { user_ids: chunkUserIds, team_id: parsedTeamId },
              session,
              signal,
              {
                lane: 'background-read',
                key: `team:presence:${String(parsedTeamId)}:${String(offset)}`,
                failureCooldownMs: 2_000,
                bypassCache: true,
                bypassInFlight: true,
              },
            )
            signal?.throwIfAborted()
            succeededChunks += 1
            const displayMode = stringValue(data.display_mode).trim() || 'full'
            resolvedDisplayMode = displayMode
            if (data.scope_revoked === true) {
              return { displayMode, scopeRevoked: true, items: {}, failedMemberRefs: [] } satisfies ArkmeGroupMemberPresenceBatch
            }
            if (!isArkmePresenceDisplayModeActive(displayMode)) {
              return { displayMode, items: {}, failedMemberRefs: [] } satisfies ArkmeGroupMemberPresenceBatch
            }
            for (const rawItem of list(data.items)) {
              const entry = objectValue(rawItem)
              const uid = recordOwnerId(entry.user_id)
              if (typeof uid !== 'number') continue
              const parsed = parseArkmeCounterpartPresence(entry)
              if (parsed === undefined) continue
              for (const ref of refsByUserId.get(uid) ?? []) {
                items[ref] = parsed
              }
            }
          } catch (error) {
            if (signal?.aborted || (error instanceof Error && error.name === 'AbortError')) throw error
            if (
              invalidatesMemberSnapshot(error)
              || (
                error instanceof ArkmePluginError
                && (
                  error.httpStatus === 401
                  || error.httpStatus === 403
                  || error.upstreamStatus === 401
                  || error.upstreamStatus === 403
                  || error.code === 'auth-http-401'
                  || error.code === 'auth-http-403'
                  || error.code === 'auth-required'
                  || error.code === 'arkme-code-401'
                  || error.code === 'arkme-code-403'
                  || error.code === 'arkme-code-1001'
                )
              )
            ) {
              throw error
            }
            if (firstError === undefined) firstError = error
            failedMemberRefs.push(...chunkRefs)
          }
        }
        if (succeededChunks === 0 && firstError !== undefined) throw firstError
        return { displayMode: resolvedDisplayMode, items, failedMemberRefs } satisfies ArkmeGroupMemberPresenceBatch
      }
      case 'team.app.member.remove': {
        const ref = await this.open('member', p.userRef, actor)
        const result = await post('members/remove', { team_id: ref.team_id, target_user_id: ref.user_id })
        if (String(recordOwnerId(ref.user_id)) === String(actor)) {
          const tid = recordOwnerId(ref.team_id)
          if (tid) this.revokeTeamThumbScope(actor, `team:${String(tid)}`)
        }
        return result
      }
      case 'team.app.member.set-role': {
        const ref = await this.open('member', p.userRef, actor)
        const targetUserId = String(recordOwnerId(ref.user_id))
        if (targetUserId === String(actor)) throw invalid()
        const targetRole = p.role === 'admin' || p.role === 2 ? 2 : p.role === 'member' || p.role === 3 ? 3 : 0
        if (targetRole !== 2 && targetRole !== 3) throw invalid()
        return await post('members/set-role', { team_id: String(recordOwnerId(ref.team_id)), target_user_id: targetUserId, role: targetRole }, false, { stringIdFields: ['team_id', 'target_user_id'] })
      }
      case 'team.app.member.self-nickname.set': {
        const rawTeamRef = str(p.teamRef).trim()
        if (rawTeamRef === '') throw invalid()
        if (typeof p.nickname !== 'string') throw invalid()
        const sanitized = sanitizeTeamMemberNickname(p.nickname)
        if (!isBlankTeamNicknameInput(p.nickname) && sanitized === '') {
          throw new ArkmePluginError('team-nickname-invalid', '我在本团队的名称包含无效控制字符，请重新输入', false, 400)
        }
        if (Array.from(sanitized).length > TEAM_MEMBER_NICKNAME_MAX_RUNES) {
          throw new ArkmePluginError('team-nickname-invalid', `我在本团队的名称不能超过 ${TEAM_MEMBER_NICKNAME_MAX_RUNES} 个字符`, false, 400)
        }
        const assertViewerUnchanged = async () => {
          signal?.throwIfAborted()
          const current = await this.runtime.accountScopedSession()
          if (!current || current.userId !== actor || current.refreshToken !== session.refreshToken) {
            throw new ArkmePluginError('team-account-changed', '登录账号已变化，请重新打开团队消息', false, 409)
          }
        }
        await assertViewerUnchanged()
        let id: import('../record-owner-id.js').RecordOwnerId
        if (rawTeamRef.startsWith('team_v1_')) {
          if (!this.teamDirectory) {
            throw new ArkmePluginError('team-openapi-unavailable', '团队目录服务尚未就绪，请稍后重试或改用团队资料引用', false, 503)
          }
          const page = await this.teamDirectory.listMembers(rawTeamRef, { limit: 1, ...(signal ? { signal } : {}) })
          await assertViewerUnchanged()
          const jotmoId = str(page.team?.jotmoId).trim()
          if (jotmoId === '') throw invalid()
          const mine = await post('list-mine', {}, true)
          const matches = list(mine.teams).filter(v => str(v.jotmo_id).trim() === jotmoId)
          if (matches.length !== 1) throw invalid()
          const matchedId = recordOwnerId(matches[0]!.team_id)
          if (!matchedId) throw invalid()
          id = matchedId
        } else {
          id = await teamID()
        }
        await assertViewerUnchanged()
        const raw = await this.runtime.authenticatedTeamPost<unknown>(
          '/api/v1/team-agent/members/nickname',
          { team_id: id, nickname: sanitized },
          session,
          signal,
          false,
          sanitized !== '' ? { extraHeaders: { 'X-Skip-Roster-Hydration': '1' } } : {},
        )
        await assertViewerUnchanged()
        const data = obj(raw)
        if (
          (data.team_id !== undefined && String(recordOwnerId(data.team_id)) !== String(id))
          || (data.user_id !== undefined && String(recordOwnerId(data.user_id)) !== String(actor))
          || typeof data.team_nickname !== 'string'
        ) {
          throw new ArkmePluginError('team-nickname-invalid-response', '团队名称保存响应无效，请刷新后重试', true, 502)
        }
        const teamNickname = sanitizeTeamMemberNickname(data.team_nickname)
        const arkmeNickname = str(data.arkme_nickname).trim()
        const displayName = str(data.display_name).trim() || teamNickname || arkmeNickname
        const responseOwnerId = recordOwnerId(data.user_id) || actor
        const updatedAtMillis = num(data.updated_at)
        const result: TeamMemberNicknameUpdateResult = {
          teamRef: rawTeamRef,
          userRef: await this.ref('member', { team_id: id, user_id: responseOwnerId }, actor),
          teamNickname,
          arkmeNickname,
          displayName,
          updatedAtMillis,
        }
        const teamKey = await this.key(`team:${String(id)}`, actor)
        this.selfNicknameListener?.({ teamKey })
        return result
      }
      case 'team.app.leave': {
        const id = await teamID()
        const result = await post('members/leave', { team_id: id })
        this.revokeTeamThumbScope(actor, `team:${String(id)}`)
        return result
      }
      case 'team.app.invite.get':
      case 'team.app.invite.manage': {
        const id = await teamID()
        const isManage = operation === 'team.app.invite.manage'
        const shareOrigin = this.runtime.config.environment === 'prod' ? 'https://jiwo.cc' : 'https://jotmo-app.senguo.me'
        const body: Record<string, unknown> = { team_id: id }
        if (isManage) {
          const action = str(p.action)
          if (!['create', 'rotate', 'enable', 'disable', 'update'].includes(action)) throw invalid()
          body.action = action
          if (p.expiresDays !== undefined) {
            if (typeof p.expiresDays !== 'number' || !Number.isSafeInteger(p.expiresDays) || p.expiresDays < 1 || p.expiresDays > 30) {
              throw invalid()
            }
            body.expires_days = p.expiresDays
          }
          if (p.maxUses !== undefined) {
            if (typeof p.maxUses !== 'number' || !Number.isSafeInteger(p.maxUses) || p.maxUses < 1 || p.maxUses > 1000) {
              throw invalid()
            }
            body.max_uses = p.maxUses
          }
        }
        const subPath = isManage ? 'invites/manage' : 'invites/get'
        let raw: Record<string, unknown>
        try {
          raw = await post(subPath, body, !isManage)
        } catch (error) {
          if (!isBackendRouteUnavailable(error)) throw error
          raw = obj(await this.runtime.authenticatedTeamPost<unknown>(
            `/api/v1/team-agent/${subPath}`,
            body,
            session,
            signal,
            !isManage,
          ))
        }
        if (!('invite' in raw)) {
          throw new ArkmePluginError('team-invite-invalid-response', '团队邀请链接响应格式异常，请稍后重试', true, 502)
        }
        if (raw.invite === null) {
          if (isManage) {
            throw new ArkmePluginError('team-invite-invalid-response', '团队邀请链接更新响应缺少有效链接，请刷新确认', true, 502)
          }
          return { invite: null } satisfies import('../team-app-contract.js').TeamExternalInviteResponse
        }
        if (typeof raw.invite !== 'object' || Array.isArray(raw.invite)) {
          throw new ArkmePluginError('team-invite-invalid-response', '团队邀请链接响应格式异常，请稍后重试', true, 502)
        }
        const inv = obj(raw.invite)
        const code = str(inv.code).trim()
        if (!code) {
          throw new ArkmePluginError('team-invite-invalid-response', '团队邀请链接缺少有效邀请码，请稍后重试', true, 502)
        }
        return {
          invite: {
            inviteId: str(inv.invite_id),
            code,
            shareUrl: `${shareOrigin}/team/join?invite=${encodeURIComponent(code)}`,
            status: str(inv.status),
            effectiveStatus: str(inv.effective_status) || str(inv.status),
            inviterName: str(inv.inviter_name),
            expiresAt: num(inv.expires_at),
            maxUses: num(inv.max_uses),
            usedCount: num(inv.used_count),
            createdAt: num(inv.created_at),
            updatedAt: num(inv.updated_at),
          },
        } satisfies import('../team-app-contract.js').TeamExternalInviteResponse
      }
      case 'team.app.hardware.self-status': {
        const id = await teamID()
        const shareOrigin = this.runtime.config.environment === 'prod' ? 'https://jiwo.cc' : 'https://jotmo-app.senguo.me'
        const raw = obj(await this.runtime.extensionPost<unknown>(
          '/api/v1/hardware/self-enroll/status',
          { team_id: id },
          signal,
          { expectedUserId: actor, lane: 'interactive-read' },
        ))
        const devices = list(raw.devices).map(row => {
          const d = obj(row)
          const allowed = Array.isArray(d.door_open_allowed_user_ids)
            ? d.door_open_allowed_user_ids.map(v => num(v)).filter(v => v > 0)
            : undefined
          const mapped = {
            deviceId: str(d.device_id),
            name: str(d.name),
            location: str(d.location),
            online: d.online === true,
            bindingEpoch: num(d.binding_epoch),
            capabilitiesVersion: str(d.capabilities_version),
            supportsSelfEnroll: d.supports_self_enroll === true,
            supportsSelfDelete: d.supports_self_delete === true,
            supportsDoorOpen: d.supports_door_open === true,
            doorOpenRequiresDoorNo: d.door_open_requires_door_no === true,
            canOpenDoor: d.can_open_door === true,
            doorOpenPolicy: str(d.door_open_policy) || 'admin_only',
            ...(allowed && allowed.length > 0 ? { doorOpenAllowedUserIds: allowed } : {}),
            faceStatus: str(d.face_status) || 'not_enrolled',
            displayName: str(d.display_name),
            enrolledAt: num(d.enrolled_at),
            lastErrorCode: str(d.last_error_code),
            lastErrorMessage: str(d.last_error_message),
          }
          if (mapped.deviceId !== '') {
            // Backend Go struct uses `json:"door_open_requires_door_no,omitempty"` (omitted == false),
            // but non-boolean malformed values or missing capabilities_version must invalidate cache.
            const rawReqDoor = d.door_open_requires_door_no
            const validDoorNoCap = mapped.supportsDoorOpen && mapped.capabilitiesVersion !== '' &&
              (rawReqDoor === undefined || typeof rawReqDoor === 'boolean')
            if (validDoorNoCap) {
              this.rememberHardwareDoorCapability(actor, id, mapped.deviceId, mapped.capabilitiesVersion, rawReqDoor === true)
            } else {
              this.forgetHardwareDoorCapability(actor, id, mapped.deviceId)
            }
          }
          return mapped
        }).filter(d => d.deviceId !== '')
        return {
          isAdmin: raw.is_admin === true,
          webFaceEnrollUrl: `${shareOrigin}/team/face-enroll?team_id=${encodeURIComponent(String(id))}`,
          devices,
        } satisfies import('../team-app-contract.js').TeamHardwareSelfStatusResult
      }
      case 'team.app.hardware.door-open': {
        const id = await teamID()
        const deviceId = str(p.deviceId).trim()
        const idempotencyKey = str(p.idempotencyKey).trim()
        const expectedCapabilitiesVersion = str(p.expectedCapabilitiesVersion).trim()
        if (!deviceId || !idempotencyKey || !expectedCapabilitiesVersion) throw invalid()
        let timeoutMs = 15_000
        if (p.timeoutMs !== undefined) {
          if (typeof p.timeoutMs !== 'number' || !Number.isSafeInteger(p.timeoutMs) || p.timeoutMs < 1_000 || p.timeoutMs > 60_000) {
            throw invalid()
          }
          timeoutMs = p.timeoutMs
        }
        const body: Record<string, unknown> = {
          team_id: id,
          device_id: deviceId,
          idempotency_key: idempotencyKey,
          expected_capabilities_version: expectedCapabilitiesVersion,
          timeout_ms: timeoutMs,
        }
        if (p.doorNo !== undefined) {
          if (typeof p.doorNo !== 'number' || !Number.isSafeInteger(p.doorNo) || p.doorNo < 1 || p.doorNo > 64) {
            throw invalid()
          }
          body.door_no = p.doorNo
        } else {
          // Verify trusted device capability before allowing omitted door_no (multi-door controllers MUST specify doorNo).
          let requiresDoorNo = this.lookupHardwareDoorRequiresNo(actor, id, deviceId, expectedCapabilitiesVersion)
          if (requiresDoorNo === undefined) {
            const statusRaw = obj(await this.runtime.extensionPost<unknown>(
              '/api/v1/hardware/self-enroll/status',
              { team_id: id },
              signal,
              { expectedUserId: actor, lane: 'interactive-read' },
            ))
            for (const row of list(statusRaw.devices)) {
              const d = obj(row)
              const did = str(d.device_id)
              if (did !== '') {
                const capVer = str(d.capabilities_version)
                const rawReqDoor = d.door_open_requires_door_no
                if (d.supports_door_open === true && capVer !== '' && (rawReqDoor === undefined || typeof rawReqDoor === 'boolean')) {
                  this.rememberHardwareDoorCapability(actor, id, did, capVer, rawReqDoor === true)
                } else {
                  this.forgetHardwareDoorCapability(actor, id, did)
                }
              }
            }
            requiresDoorNo = this.lookupHardwareDoorRequiresNo(actor, id, deviceId, expectedCapabilitiesVersion)
          }
          if (requiresDoorNo === undefined) {
            throw new ArkmePluginError('hardware-capability-unverified', '无法确认目标门禁设备能力或版本已过期，请刷新设备状态后重试', false, 409)
          }
          if (requiresDoorNo) {
            throw new ArkmePluginError('hardware-door-no-required', '该多门控制器必须显式指定目标门号（1~64）', false, 400)
          }
        }
        const raw = obj(await this.runtime.extensionPost<unknown>(
          '/api/v1/hardware/door/open',
          body,
          signal,
          { expectedUserId: actor, lane: 'write' },
        ))
        const j = obj(raw.job)
        return {
          job: {
            jobId: str(j.job_id),
            deviceId: str(j.device_id) || deviceId,
            action: str(j.action) || 'door.open',
            status: str(j.status) || 'queued',
            errorCode: str(j.error_code),
            errorMessage: str(j.error_message),
            deadlineAt: num(j.deadline_at),
            createdAt: num(j.created_at),
            updatedAt: num(j.updated_at),
          } satisfies import('../team-app-contract.js').TeamHardwareJobView,
        }
      }
      case 'team.app.hardware.door-job': {
        const id = await teamID()
        const jobId = str(p.jobId).trim()
        if (!jobId) throw invalid()
        const raw = obj(await this.runtime.extensionPost<unknown>(
          '/api/v1/hardware/door/job',
          { team_id: id, job_id: jobId },
          signal,
          { expectedUserId: actor, lane: 'interactive-read' },
        ))
        const j = obj(raw.job)
        return {
          job: {
            jobId: str(j.job_id) || jobId,
            deviceId: str(j.device_id),
            action: str(j.action) || 'door.open',
            status: str(j.status) || 'queued',
            errorCode: str(j.error_code),
            errorMessage: str(j.error_message),
            deadlineAt: num(j.deadline_at),
            createdAt: num(j.created_at),
            updatedAt: num(j.updated_at),
          } satisfies import('../team-app-contract.js').TeamHardwareJobView,
        }
      }
      case 'team.app.hardware.door-policy': {
        const id = await teamID()
        const deviceId = str(p.deviceId).trim()
        const policy = str(p.policy).trim()
        const expectedBindingEpoch = num(p.expectedBindingEpoch)
        const expectedCapabilitiesVersion = str(p.expectedCapabilitiesVersion).trim()
        if (!deviceId || !Number.isSafeInteger(expectedBindingEpoch) || expectedBindingEpoch <= 0 || !expectedCapabilitiesVersion || !['admin_only', 'whitelist', 'all_members'].includes(policy)) {
          throw invalid()
        }
        const body: Record<string, unknown> = {
          team_id: id,
          device_id: deviceId,
          expected_binding_epoch: expectedBindingEpoch,
          expected_capabilities_version: expectedCapabilitiesVersion,
          policy,
        }
        if (policy === 'whitelist' && Array.isArray(p.allowedUserIds)) {
          const validIds: number[] = []
          for (const v of p.allowedUserIds) {
            if (typeof v !== 'number' || !Number.isSafeInteger(v) || v <= 0) throw invalid()
            validIds.push(v)
          }
          body.allowed_user_ids = validIds
        }
        const raw = obj(await this.runtime.extensionPost<unknown>(
          '/api/v1/hardware/devices/door-policy/set',
          body,
          signal,
          { expectedUserId: actor, lane: 'write' },
        ))
        const dev = raw.device && typeof raw.device === 'object' ? obj(raw.device) : raw
        const allowed = Array.isArray(dev.door_open_allowed_user_ids)
          ? dev.door_open_allowed_user_ids.map(v => num(v)).filter(v => v > 0)
          : undefined
        return {
          deviceId: str(dev.device_id) || deviceId,
          doorOpenPolicy: str(dev.door_open_policy) || policy,
          ...(allowed && allowed.length > 0 ? { doorOpenAllowedUserIds: allowed } : {}),
        }
      }
      case 'team.app.create.check': return await this.checkTeamJotmoId(str(p.jotmoId).trim(), session, signal)
      case 'team.app.create': {
        const scene = normalizeTeamScene(p.scene)
        try { return await this.team((await post('create', { name: str(p.name), jotmo_id: str(p.jotmoId), request_uid: str(p.requestUid), ...(scene ? { scene } : {}) })).team, actor) }
        catch (error) {
          if (!(error instanceof ArkmePluginError) || error.code !== 'arkme-code-1001') throw error
          // Availability can change between checking the form and claiming the ID.
          // Recheck only; never repeat the creation mutation or change its request UID.
          const availability = await this.checkTeamJotmoId(str(p.jotmoId).trim(), session, signal).catch(() => undefined)
          const reason = availability?.reason
          throw new ArkmePluginError('team-create-rejected', reason === 'taken' ? '该即我号已被占用' : reason === 'invalid' ? '即我号格式不正确' : '创建未完成，请检查团队名称和即我号后重试', false, 400, { cause: error })
        }
      }
      case 'team.app.join.status': {
        const data = await post('join-requests/status', { jotmo_id: str(p.jotmoId) }, true)
        return { state: str(data.state) }
      }
      case 'team.app.join': {
        try { return { state: 'joined', team: await this.team((await post('join-by-jotmo-id', { jotmo_id: str(p.jotmoId) })).team, actor) } }
        catch (error) {
          if (!(error instanceof ArkmeUpstreamResponseError) || obj(error.responseData).reason !== 'approval_required') throw error
          try {
            const result = await post('join-requests/create', { jotmo_id: str(p.jotmoId), request_uid: str(p.requestUid) })
            if (result.state === 'pending' || result.state === 'rejected') return { state: result.state }
            // A retry may replay an old approved application after the member left.
            // Resolve current membership; approval history alone never means joined.
            if (result.state === 'approved') {
              const status = await post('join-requests/status', { jotmo_id: str(p.jotmoId) }, true)
              if (['joined', 'not_member'].includes(str(status.state))) return { state: str(status.state) }
            }
            throw invalid()
          } catch (applyError) {
            if (applyError instanceof ArkmeUpstreamResponseError && obj(applyError.responseData).reason === 'already_member') return { state: 'joined' }
            throw applyError
          }
        }
      }
      case 'team.app.channel': return await this.channel(await post('message-channel/get', { team_id: await teamID() }, true), actor)
      case 'team.app.public-card': {
        const requestedJotmoId = str(p.jotmoId).trim()
        const target=p.teamRef?await this.open('team',p.teamRef,actor):undefined
        if(target&&(target.environment!==this.runtime.config.environment||!recordOwnerId(target.team_id)))throw invalid()
        if (!target&&(!requestedJotmoId || requestedJotmoId.length > 64)) throw invalid()
        const raw = await post('public-card/get', target?{team_id:String(recordOwnerId(target.team_id))}:{jotmo_id:requestedJotmoId}, true,{stringIdFields:['team_id']})
        const contact=obj(raw.contact), navigation=obj(raw.navigation)
        if(contact.state==='unavailable')return {name:'',jotmoId:requestedJotmoId,contact:{state:'unavailable'},navigation:{kind:'none'}} satisfies TeamPublicCard
        const jotmoId=str(raw.jotmo_id)
        if(!jotmoId||(target?recordOwnerId(raw.team_id)!==recordOwnerId(target.team_id):jotmoId!==requestedJotmoId)||!str(raw.name)||!['available','disabled'].includes(str(contact.state))||!['contact','inbox','none'].includes(str(navigation.kind))||contact.state==='available'&&!str(contact.public_ref))throw invalid()
        const teamId = recordOwnerId(raw.team_id)
        if (navigation.kind === 'inbox' && !teamId) throw invalid()
        const teamRef = navigation.kind === 'inbox' ? await this.ref('team', {team_id:teamId}, actor) : undefined
        const avatar=await this.avatar({...raw,avatar:{...obj(raw.avatar),mode:'default'}},actor)
        if(obj(raw.avatar).mode==='custom')Object.assign(avatar,{mode:'custom',key:`team_avatar_asset://${avatar.key}`,imageRef:await this.ref('profile-image',{team_id:recordOwnerId(raw.team_id),public_card:true,key:obj(raw.avatar).key},actor)})
        return {name:str(raw.name),jotmoId,avatar,description:str(raw.description),
          contact:contact.state==='available'?{state:'available',publicRef:str(contact.public_ref)}:{state:'disabled'},
          navigation:{kind:navigation.kind as 'contact'|'inbox'|'none',...(teamRef ? {teamRef} : {})}} satisfies TeamPublicCard
      }
      case 'team.app.channel.configure': { const id = await teamID(), channel = await post('message-channel/get', { team_id: id }, true); return await this.channel(await post('message-channel/configure', { team_id: id, expected_revision: num(p.revision), enabled: p.enabled === true, rotate_link: p.rotate === true, avatar_url: str(channel.avatar_url) }), actor) }
      case 'team.app.official': return await this.channel(await post('official-feedback-target', {}, true), actor)
      case 'team.app.official.membership': {
        const [official, mine] = await Promise.all([post('official-feedback-target', {}, true), post('list-mine', {}, true)])
        const officialId = recordOwnerId(official.team_id), jotmoId = str(official.jotmo_id).trim()
        if (!officialId || !jotmoId || !Array.isArray(mine.teams)
          || mine.teams.some(raw => !recordOwnerId(obj(raw).team_id))) throw invalid()
        // Compare provider-owned IDs here, never names or rotating encrypted refs.
        return { jotmoId, isMember: mine.teams.some(raw => String(recordOwnerId(obj(raw).team_id)) === String(officialId)) }
      }
      case 'team.app.group.context': {
        if(!this.contacts?.openSourceRef||!str(p.sourceRef))throw invalid()
        const source=await this.contacts.openSourceRef(str(p.sourceRef),actor)
        if(source.kind!=='group_chat')throw invalid()
        if(source.groupDelegation) {
          const raw=obj(await this.runtime.authenticatedChatPost('/api/v1/chats/team-group/access',{chat_session_uid:source.ownerRef},session,signal,{lane:'interactive-read',bypassCache:true,chatAccessRef:source.groupDelegation.accessRef}))
          if(raw.state!=='ready'||raw.access_kind!=='team_delegation'||raw.membership_policy!=='independent')throw invalid()
          const r=obj(raw.representation),codec=new GroupRepresentationCodec(this.runtime),snapshot=await codec.snapshot(r,actor)
          if(!snapshot||!snapshot.groupMembershipUid||snapshot.groupMembershipUid!==source.groupDelegation.groupMembershipUid||snapshot.groupMembershipRevision!==source.groupDelegation.groupMembershipRevision||str(r.team_id)!==source.groupDelegation.teamId)throw invalid()
          const team=await this.team(r,actor),{name:_name,jotmoId:_id,...selection}=snapshot
          const hasPersonal=raw.has_personal_membership===true
          const teamsByJotmo=new Map<string,ArkmeTeam&{representation?:import('../team-group-contract.js').TeamRepresentationSelection}>()
          teamsByJotmo.set(team.jotmoId,{...team,representation:selection})
          if(hasPersonal) {
            try {
              const personalRaw=await this.runtime.authenticatedChatPost<Record<string,unknown>>('/api/v1/chats/group-identity/context',{chat_session_uid:source.ownerRef},session,signal,{lane:'interactive-read',bypassCache:true})
              if(personalRaw.state==='ready'&&personalRaw.membership_policy==='independent'&&Number.isSafeInteger(personalRaw.group_join_at)&&Array.isArray(personalRaw.teams)) {
                for(const candidate of list(personalRaw.teams)) {
                  const candSnap=await codec.snapshot({...candidate,group_join_at:personalRaw.group_join_at},actor)
                  const candTeam=await this.team(candidate,actor)
                  if(candSnap&&!teamsByJotmo.has(candTeam.jotmoId)) {
                    teamsByJotmo.set(candTeam.jotmoId,{...candTeam,representation:{teamRef:candSnap.teamRef,membershipKind:candSnap.membershipKind,membershipRevision:candSnap.membershipRevision,groupJoinAt:candSnap.groupJoinAt}})
                  }
                }
              }
            } catch { /* fallback to current delegated team + personal speaking toggle */ }
          }
          return {state:'ready',membershipPolicy:'independent',teams:[...teamsByJotmo.values()],canSpeakPersonal:true} satisfies TeamGroupContext
        }
        const raw=await this.runtime.authenticatedChatPost<Record<string,unknown>>('/api/v1/chats/group-identity/context',{chat_session_uid:source.ownerRef},session,signal,{lane:'interactive-read',bypassCache:true})
        const policy=raw.membership_policy==='team_internal'?'team_internal' as const:raw.membership_policy==='independent'?'independent' as const:undefined
        if(raw.state!=='ready'||!policy||!Number.isSafeInteger(raw.group_join_at)||!Array.isArray(raw.teams))throw invalid()
        const isInternalGroup=policy==='team_internal'||raw.is_internal_group===true
        const canSelectIdentity=raw.can_select_identity===false||isInternalGroup?false:true
        const rawInternalTeam=raw.internal_team&&typeof raw.internal_team==='object'?obj(raw.internal_team):undefined
        const rawInternalTeamId=rawInternalTeam
          ? (typeof rawInternalTeam.team_id==='number'&&Number.isSafeInteger(rawInternalTeam.team_id)&&rawInternalTeam.team_id>0
            ? String(rawInternalTeam.team_id)
            : str(rawInternalTeam.team_id).trim())
          : ''
        const internalTeam=rawInternalTeam&&rawInternalTeamId?{
          teamId:rawInternalTeamId,
          name:str(rawInternalTeam.name).trim(),
          ...(str(rawInternalTeam.jotmo_id).trim()?{jotmoId:str(rawInternalTeam.jotmo_id).trim()}:{}),
          ...(str(rawInternalTeam.avatar_url).trim()?{avatarUrl:str(rawInternalTeam.avatar_url).trim()}:{}),
        }:undefined
        if(isInternalGroup) {
          return {
            state:'ready',
            membershipPolicy:'team_internal',
            isInternalGroup:true,
            canSelectIdentity:false,
            ...(internalTeam?{internalTeam}:{}),
            groupJoinAt:num(raw.group_join_at),
            teams:[],
          } satisfies TeamGroupContext
        }
        const codec=new GroupRepresentationCodec(this.runtime)
        const teams=await Promise.all(list(raw.teams).map(async candidate=>{
          const snapshot=await codec.snapshot({...candidate,group_join_at:raw.group_join_at},actor)
          const team=await this.team(candidate,actor)
          if(!snapshot)throw invalid()
          return {...team,representation:{teamRef:snapshot.teamRef,membershipKind:snapshot.membershipKind,membershipRevision:snapshot.membershipRevision,groupJoinAt:snapshot.groupJoinAt}}
        }))
        return {state:'ready',membershipPolicy:policy,canSelectIdentity,groupJoinAt:num(raw.group_join_at),teams} satisfies TeamGroupContext
      }
      case 'team.app.group.join-context': case 'team.app.group.join': case 'team.app.group.directory': case 'team.app.group.invites':
      case 'team.app.group.command': case 'team.app.group.status': case 'team.app.group.participants': case 'team.app.group.approvals':
        return this.groupOperation(operation,p,session,signal)
      case 'team.app.members.add': case 'team.app.members.add-recover': case 'team.app.members.add-retry': case 'team.app.members.add-ack': {
        const teamId = String(await teamID()), scope = `${this.runtime.config.environment}:${actor}`
        const journal = this.runtime.stateStore.teamMemberAddition
        if (!journal) throw new ArkmePluginError('team-member-storage-unavailable', '成员添加恢复存储不可用', true, 503)
        const owner = new TeamMemberAddition({actor, teamId, post,
          open: ref => this.open('member-candidate', ref, actor), key: userId => this.key(`member-candidate:${teamId}:${userId}`, actor),
          journal: change => journal.call(this.runtime.stateStore, scope, teamId, change)})
        if (operation === 'team.app.members.add-recover') return owner.recover()
        if (operation === 'team.app.members.add-retry') return owner.retry()
        if (operation === 'team.app.members.add-ack') return owner.ack(p.requestUid)
        return owner.add(p.requestUid, p.candidateRefs)
      }
      case 'team.app.member-candidates': {
        const id = await teamID()
        if (!this.memberCandidates || !['contacts', 'conversations', 'group'].includes(str(p.source))) throw invalid()
        const source = p.source as TeamMemberCandidateSource, sourceRef = str(p.sourceRef)
        if (source === 'group' && !sourceRef) throw invalid()
        const after = p.cursor ? await this.open('member-candidate-cursor', p.cursor, actor) : undefined
        if (after && (String(after.team_id) !== String(id) || after.source !== source || after.source_ref !== sourceRef)) throw invalid()
        const data = await this.memberCandidates.list(source, {
          ...(sourceRef ? { sourceRef } : {}), ...(after ? { cursor: str(after.cursor) } : {}), ...(signal ? { signal } : {}), ...(p.refresh === true && !after ? { refresh: true } : {}),
        })
        if (data.hasMore && !data.nextCursor) throw invalid()
        const unique = new Map(data.items.map(item => [item.userId, item]))
        const members = new Set<string>(), candidates = [...unique.values()]
        // Only resolve the current candidate page; no full-roster scan.
        for (let offset = 0; offset < candidates.length; offset += 50) {
          const ids = candidates.slice(offset, offset + 50).map(row => {
            if (!Number.isSafeInteger(row.userId) || row.userId <= 0) throw invalid()
            return String(row.userId)
          })
          const state = await post('members/query', {team_id: id, user_ids: ids}, true)
          if (state.can_add_members !== true || !Array.isArray(state.items) || state.items.length !== ids.length) throw invalid()
          const seen = new Set<string>()
          for (const raw of list(state.items)) {
            const key = String(recordOwnerId(raw.user_id))
            if (!ids.includes(key) || seen.has(key) || typeof raw.active !== 'boolean') throw invalid()
            seen.add(key); if (raw.active) members.add(key)
          }
        }
        if (!candidates.length) {
          const state = await post('members/query', {team_id: id, user_ids: [String(actor)]}, true)
          if (state.can_add_members !== true || !Array.isArray(state.items) || state.items.length !== 1) throw invalid()
        }
        const items = await Promise.all([...unique.values()].map(async ({ userId, ...identity }) => {
          if (!Number.isSafeInteger(userId) || userId <= 0) throw invalid()
          return { ...identity, key: await this.key(`member-candidate:${id}:${userId}`, actor),
            candidateRef: await this.ref('member-candidate', { team_id: id, user_id: userId, display_name: identity.displayName, expires: Date.now() + 60 * 60_000 }, actor),
            alreadyMember: members.has(String(userId)), isSelf: userId === actor }
        }))
        return { items, groups: data.groups ?? [], hasMore: data.hasMore,
          ...(data.coverage ? { coverage: data.coverage } : {}),
          ...(data.hasMore ? { nextCursor: await this.ref('member-candidate-cursor', { team_id: id, source, source_ref: sourceRef, cursor: data.nextCursor }, actor) } : {}),
        } satisfies TeamMemberCandidatePage
      }
      case 'team.app.internal-group-policy.get': {
        const id = await teamID()
        const data = await post('internal-group-policy/get', { team_id: id }, true)
        return {
          teamId: String(data.team_id ?? id),
          allowConvertInternalToNormal: data.allow_convert_internal_to_normal !== false,
          ...(typeof data.updated_by_user_id === 'number' ? { updatedByUserId: data.updated_by_user_id } : {}),
          ...(typeof data.updated_at === 'number' ? { updatedAt: data.updated_at } : {}),
          canManage: data.can_manage === true,
        } satisfies import('../team-group-contract.js').TeamInternalGroupPolicy
      }
      case 'team.app.internal-group-policy.update': {
        const id = await teamID()
        if (typeof p.allowConvertInternalToNormal !== 'boolean') throw invalid()
        const data = await post('internal-group-policy/update', {
          team_id: id,
          allow_convert_internal_to_normal: p.allowConvertInternalToNormal,
        })
        return {
          teamId: String(data.team_id ?? id),
          allowConvertInternalToNormal: data.allow_convert_internal_to_normal !== false,
          ...(typeof data.updated_by_user_id === 'number' ? { updatedByUserId: data.updated_by_user_id } : {}),
          ...(typeof data.updated_at === 'number' ? { updatedAt: data.updated_at } : {}),
          canManage: data.can_manage === true,
        } satisfies import('../team-group-contract.js').TeamInternalGroupPolicy
      }
      case 'team.app.internal-group.prepare': {
        // Preparation only. Never use personal create/add/remove to emulate a
        // roster binding; backend must atomically preview and confirm its delta.
        if (!['create', 'link'].includes(str(p.mode)) || !/^[A-Za-z0-9._:-]{1,128}$/.test(str(p.requestUid))) throw invalid()
        if (p.mode === 'create') {
          if (!str(p.name).trim() || str(p.name).trim().length > 120) throw invalid()
        } else {
          if (!this.contacts?.openSourceRef || !str(p.sourceRef)) throw invalid()
          const source = await this.contacts.openSourceRef(str(p.sourceRef), actor)
          if (source.kind !== 'group_chat') throw invalid()
        }
        const id = await teamID(), mine = list((await post('list-mine', {}, true)).teams)
        if (!mine.some(team => String(team.team_id) === String(id))) {
          throw new ArkmePluginError('team-not_accessible', reasons.not_accessible!, false, 403)
        }
        const currentTeam = mine.find(team => String(team.team_id) === String(id))!
        if (!['owner', 'admin'].includes(role(currentTeam.role))) {
          throw new ArkmePluginError('team-not_accessible', '仅团队所有者或管理员可创建或关联内部群', false, 403)
        }
        return { state: 'backend_pending' } satisfies TeamGroupPending
      }
      case 'team.app.outbound.open': {
        if (!validTeamOutboundRecipient(p.recipient) || !/^[A-Za-z0-9._:-]{1,128}$/.test(str(p.requestUid))) throw invalid()
        const id=await teamID(), mine=list((await post('list-mine',{},true)).teams)
        if(!mine.some(team=>String(team.team_id)===String(id)))throw new ArkmePluginError('team-not_accessible',reasons.not_accessible!,false,403)
        const scope=`${this.runtime.config.environment}:${actor}`, requestUid=str(p.requestUid)
        const selection=createHash('sha256').update(JSON.stringify(p.recipient)).digest('hex')
        const saved=await this.runtime.stateStore.teamOutboundTarget(scope,requestUid)
        if(saved && (saved.teamId!==String(id)||saved.selection!==selection))throw invalid()
        let target=recordOwnerId(saved?.targetId)
        if(!target){
          if(!this.outboundTargets)throw new ArkmePluginError('team-recipient-unavailable','无法解析联系用户，请重新选择',true,503)
          target=recordOwnerId(await this.outboundTargets.resolve(p.recipient,session,signal))
          if(!target || String(target)===String(actor))throw invalid()
          await this.runtime.stateStore.retainTeamOutboundTarget(scope,requestUid,{teamId:String(id),targetId:String(target),selection})
        }
        const data=await post('conversations/open-by-member',{team_id:id,external_user_id:String(target)})
        const current=obj(data.conversation)
        if(current.side!=='team'||String(obj(current.channel).team_id)!==String(id)||String(current.external_user_id)!==String(target))throw invalid()
        return {state:'ready' as const,conversation:await this.conversation(current,actor)}
      }
      case 'team.app.open': {
        const data = await post('conversations/open', { public_ref: str(p.publicRef) })
        return { channel: await this.channel(data.channel, actor), openInbox: data.open_inbox === true,
          ...(data.conversation ? { conversation: await this.conversation(data.conversation, actor) } : {}) }
      }
      case 'team.app.conversations': {
        const side = p.side === 'team' ? 'team' : 'external'
        const data = await post('conversations/list', { side, ...(p.teamRef ? { team_id: await teamID() } : {}),
          cursor: p.cursor ? str((await this.open('conversation-cursor', p.cursor, actor)).cursor) : '', limit: num(p.limit) || 30 }, true)
        const items = await Promise.all(list(data.items).map(v => this.conversation(v, actor)))
        if (!p.teamRef && !p.cursor && !p.limit && this.runtime.stateStore.teamAvatarManifest) {
          const descriptors: TeamAvatarDescriptor[] = []
          for (const row of items) {
            for (const identity of [row.peerTeam, row.visitor, row.channel]) {
              if (identity?.imageRef && identity.imageKey) descriptors.push({ ref: identity.imageRef, key: identity.imageKey })
            }
          }
          await this.recordTeamAvatarManifest(actor, side, descriptors).catch(() => undefined)
        }
        return { items, hasMore: data.has_more === true,
          ...(data.next_cursor ? { nextCursor: await this.ref('conversation-cursor', { cursor: data.next_cursor }, actor) } : {}) }
      }
      case 'team.app.source': {
        const data = await post('conversations/context', { conversation_uid: str(p.conversationUid) }, true)
        if (!str(data.conversation_uid) || !['team', 'external'].includes(str(data.side)) || !str(data.team_name)) throw invalid()
        return { name: str(data.team_name), conversationRef: await this.ref('conversation',
          { conversation_uid: str(data.conversation_uid), side: str(data.side) }, actor) }
      }
      case 'team.app.report': {
        const context=await conversation(),m=await message()
        if(m.conversation_uid!==context.conversation_uid||m.side!==context.side||!Number.isSafeInteger(p.version)||num(p.version)<=0||!['spam','harassment','illegal','privacy','other'].includes(str(p.reason)))throw invalid()
        const result=await post('conversations/messages/reports/create',{...context,message_uid:m.message_uid,expected_record_version:p.version,reason:p.reason,description:str(p.description)})
        if(!str(result.report_uid))throw invalid()
        return {reportUid:str(result.report_uid)}
      }
      case 'team.app.copy-link': {
        const selected=await this.resolveMessageSelection(str(p.conversationRef),p.selections,actor)
        const sources=selected.map(source=>({kind:'team_message',team_source:source}))
        const result=obj(await this.runtime.authenticatedChatPost('/api/v1/chats/messages/copy-link/get-or-create',{sources},session,signal))
        if(!str(result.sid)||!/^https?:\/\//u.test(str(result.url)))throw invalid()
        return {sid:str(result.sid),url:str(result.url)}
      }
      case 'team.app.preflight': {
        const context=await conversation(), projection=await conversationProjection()
        const sources=await this.resolveMessageSelection(str(p.conversationRef),p.selections,actor)
        const selected=sources.map(source=>({message_uid:source.message_uid,expected_record_version:source.expected_record_version}))
        const data=await post('conversations/messages/batch-get',{...context,items:selected},true),rows=list(data.messages)
        if(rows.length!==selected.length||rows.some((row,index)=>row.message_uid!==selected[index]!.message_uid||obj(row.record).version!==selected[index]!.expected_record_version||obj(row.record).status!=='available'))throw invalid()
        return await Promise.all(rows.map(row=>this.message(row,actor,projection)))
      }
      case 'team.app.mark.capabilities': {const context=await conversation();if(!['team','conversation'].includes(str(p.audience))||p.audience==='team'&&context.side!=='team')throw invalid();return {supported:true,maxLength:2000,storage:'cloud',maxBatchSize:4}}
      case 'team.app.mark.list':
      case 'team.app.mark.change': {
        const context=await conversation(),audience=p.audience
        if(!['team','conversation'].includes(str(audience))||audience==='team'&&context.side!=='team')throw invalid()
        const refs=operation==='team.app.mark.list'?p.markRefs:[p.markRef]
        if(!Array.isArray(refs)||!refs.length||refs.length>4)throw invalid()
        const targets=await Promise.all(refs.map(ref=>this.open('message',ref,actor)))
        if(targets.some(target=>target.conversation_uid!==context.conversation_uid||target.side!==context.side||!str(target.message_uid)))throw invalid()
        if(operation==='team.app.mark.list'){
          const messageUIDs=[...new Set(targets.map(target=>target.message_uid))]
          const data=await post('conversations/messages/annotations/batch-query',{...context,audience,message_uids:messageUIDs},true)
          const rows=list(data.items)
          if(rows.length!==messageUIDs.length)throw invalid()
          return targets.map((target,index)=>{const row=rows.find(row=>row.message_uid===target.message_uid&&row.audience===audience);if(!row)throw invalid();return {actionRef:refs[index],snapshot:readTeamUnderlineSnapshot(row)}})
        }
        const change=obj(p.change),kind=change.kind
        if(kind!=='add'&&kind!=='remove')throw invalid()
        const anchor=kind==='add'?readMessageQuote(change.anchor):undefined
        if(kind==='add'&&(!anchor||!str(change.operationId))||kind==='remove'&&!underlineId(change.annotationId))throw invalid()
        const data=await post('conversations/messages/annotations/change',{...context,audience,message_uid:targets[0]!.message_uid,action:kind,...(anchor?{operation_uid:change.operationId,anchor}:{annotation_uid:change.annotationId})})
        return readTeamUnderlineSnapshot(data)
      }
      case 'team.app.extensions': {
        const context=await conversation(), projection=await conversationProjection(), target=await this.open('message',p.messageRef,actor)
        if(target.conversation_uid!==context.conversation_uid||target.side!==context.side)throw invalid()
        const data=await post('conversations/messages/extensions',{...context,message_uid:target.message_uid,after_seq:num(p.afterSeq),through_seq:num(p.throughSeq),limit:num(p.limit)||30},true)
        return {message:await this.message(data.message,actor,projection),items:await Promise.all(list(data.items).map(row=>this.message(row,actor,projection))),
          totalCount:num(data.total_count),hasMore:data.has_more===true,nextSeq:num(data.next_seq),throughSeq:num(data.through_seq)} satisfies import('../team-app-contract.js').TeamExtensionPage
      }
      case 'team.app.locate':
      case 'team.app.timeline': {
        const context = await conversation()
        const cacheOnly = p.cacheOnly
        if (cacheOnly !== undefined && typeof cacheOnly !== 'boolean') {
          throw new ArkmePluginError('team-timeline-query-invalid', '团队时间线读取参数无效', false, 400)
        }
        const beforeSeq = num(p.beforeSeq)
        const limit = Math.max(1, Math.min(100, num(p.limit) || 50))
        if (cacheOnly === true) {
          if (operation === 'team.app.locate' || beforeSeq > 0 || p.personRef !== undefined) {
            throw new ArkmePluginError('team-timeline-query-invalid', '仅首页团队时间线支持本地缓存读取', false, 400)
          }
          const uid = str(context.conversation_uid)
          const side: TeamSide = context.side === 'external' ? 'external' : 'team'
          const cached = this.runtime.stateStore.teamTimeline?.read(
            this.runtime.config.environment,
            actor,
            uid,
            side,
            this.runtime.config.routePath,
          )
          if (!cached) {
            throw new ArkmePluginError('team-timeline-cache-miss', '没有已确认的本地团队对话缓存', false, 404)
          }
          let page = cached.page
          if (page.messages.length > limit) {
            const sliced = page.messages.slice(-limit)
            page = {
              ...page,
              messages: sliced,
              hasMore: true,
              beforeSeq: sliced[0]?.seq ?? page.beforeSeq,
            }
          }
          const localReceiptSummaries = await this.readLocalTeamReceiptCache(actor, uid, side).catch(() => undefined)
          if (localReceiptSummaries && side === 'external' && localReceiptSummaries.teamSeenSeq > 0) {
            page = {
              ...page,
              messages: page.messages.map(m => (
                m.own && m.seq > 0 && m.seq <= localReceiptSummaries.teamSeenSeq && m.recipientRead !== true
                  ? { ...m, recipientRead: true }
                  : m
              )),
            }
          }
          return {
            ...page,
            ...(localReceiptSummaries ? { localReceiptSummaries } : {}),
            cache: { origin: 'local' as const, stale: true },
          } satisfies TeamTimeline
        }
        const target = operation === 'team.app.locate' ? await this.open('message', p.messageRef, actor) : undefined
        if (target && (target.conversation_uid !== context.conversation_uid || target.side !== context.side)) throw invalid()
        const canPersistHead = operation === 'team.app.timeline' && beforeSeq === 0 && p.personRef === undefined
        const uid = str(context.conversation_uid)
        const side: TeamSide = context.side === 'external' ? 'external' : 'team'
        const cacheTicket = canPersistHead ? this.runtime.stateStore.teamTimeline?.reserve() : undefined
        const receiptTicket = uid ? this.runtime.stateStore.readReceipts?.reserveTeamReceiptTicket() : undefined
        const pageStartSeq = this.revocationSeq
        const thumbPageFence = uid ? this.mediaThumbStore().captureFence(this.runtime.config.environment, actor, [`team_conv:${uid}:${side}`]) : undefined
        let data: Record<string, unknown>
        try {
          data = await post(operation === 'team.app.locate' ? 'conversations/timeline/locate' : 'conversations/timeline/page', { ...context, ...(target ? {message_uid:target.message_uid} : {before_seq:beforeSeq}), limit }, true)
        } catch (caught) {
          const accessDenied = uid && (
            caught instanceof ArkmeUpstreamResponseError && (str(obj(caught.responseData).reason) === 'not_accessible' || caught.httpStatus === 401 || caught.httpStatus === 403)
            || caught instanceof ArkmePluginError && ['team-not_accessible', 'auth-http-401', 'auth-http-403'].includes(caught.code)
          )
          if (accessDenied) {
            this.revokeTeamThumbScope(actor, `team_conv:${uid}:${side}`)
          }
          if (canPersistHead && accessDenied) {
            try { this.runtime.stateStore.teamTimeline?.invalidate(this.runtime.config.environment, actor, uid, side, 'deny') } catch {}
            try { this.runtime.stateStore.readReceipts?.denyTeamConversation(this.runtime.config.environment, actor, uid, side) } catch {}
          }
          throw caught
        }
        if (uid && (thumbPageFence === undefined || this.mediaThumbStore().isFenceValid(thumbPageFence))) {
          const tid = recordOwnerId(obj(obj(data.conversation).channel).team_id)
          const envPrefix = `${this.runtime.config.environment}:${String(actor)}:`
          for (const rawRow of list(data.messages)) {
            const rowUid = str(rawRow.message_uid).trim()
            if (!rowUid) continue
            const rec = obj(rawRow.record)
            const recVersion = num(rec.version)
            if (rawRow.state !== 'published' || rec.status !== 'available' || recVersion <= 0) {
              this.revokeTeamThumbScope(actor, `team_msg:${rowUid}`)
              continue
            }
            const rowScopes = [
              `team_conv:${uid}:${side}`,
              `team_msg:${rowUid}`,
              ...(tid ? [`team:${String(tid)}`] : []),
            ]
            // Reject delayed timeline/locate rows whose message, conversation, or team was revoked while this request was in flight.
            if (this.wasRevokedSince(actor, rowScopes, pageStartSeq)) continue
            const msgVerKey = `${envPrefix}msg:${rowUid}`
            const observed = this.latestObservedVersions.get(msgVerKey)
            // Enforce monotonic version progression: never let a delayed older timeline/locate response roll back a newer version.
            if (observed !== undefined && recVersion < observed.version) continue
            if (this.hasOlderVersionInFlightOrVerified(actor, `team_msg:${rowUid}`, msgVerKey, recVersion)) {
              this.revokeTeamThumbScope(actor, `team_msg:${rowUid}`, { onlyOlderThanVersion: recVersion })
            }
            this.recordObservedVersion(actor, msgVerKey, recVersion, rowScopes)
            for (const f of list(rec.media)) {
              const assetUid = str(f.file_asset_uid)
              if (!assetUid || !str(f.mime_type).startsWith('image/')) continue
              const desc = this.teamMediaCacheDescriptor({
                conversation_uid: uid,
                side,
                message_uid: rowUid,
                record_version: recVersion,
                file_asset_uid: assetUid,
                ...(tid ? { team_id: tid } : {}),
              }, actor)
              this.markOnlineAssetVerified(actor, desc.cacheKey, desc.scopes, recVersion)
            }
          }
        }
        let rows = list(data.messages)
        if (p.personRef !== undefined) {
          const person = await this.open('person',p.personRef,actor)
          if (context.side !== 'team' || person.side !== 'team' || person.conversation_uid !== context.conversation_uid || !['owner','mentioned'].includes(str(p.personMode))) throw invalid()
          rows = rows.filter(row => row.state === 'published' && obj(row.record).status === 'available' && (p.personMode === 'owner'
            ? String(row.actor_user_id) === String(person.user_id)
            : list(obj(obj(obj(row.record).content_payload).mention_metadata).human_mentions).some(m => String(m.user_id) === String(person.user_id))))
        }
        const current = await this.conversation(data.conversation, actor)
        const rawWorldPosts = list(data.world_posts ?? data.worldPosts)
        let worldPosts: TeamWorldPost[] | undefined
        if (rawWorldPosts.length > 0) {
          const worldCodec = new TimelineTokenCodec(
            await this.runtime.stateStore.uniqueCode(),
            JSON.stringify([this.runtime.config.environment, actor]),
          )
          const mapped: TeamWorldPost[] = []
          for (const rawPost of rawWorldPosts) {
            const recordUid = str(rawPost.record_uid ?? rawPost.recordUid).trim()
            if (!recordUid) continue
            const authorKind: 'person' | 'team' = str(rawPost.author_kind ?? rawPost.authorKind) === 'team' ? 'team' : 'person'
            const rawAuthorName = str(rawPost.author_name ?? rawPost.authorName).trim()
            const authorName = rawAuthorName && rawAuthorName !== 'Arkme用户'
              ? rawAuthorName
              : authorKind === 'team' ? '即我团队' : '即我用户'
            mapped.push({
              recordRef: worldCodec.seal(recordUid, 'world-record'),
              authorKind,
              authorName,
              publishedAt: num(rawPost.published_at ?? rawPost.publishedAt),
              previewText: str(rawPost.preview_text ?? rawPost.previewText),
              alertSeq: num(rawPost.alert_seq ?? rawPost.alertSeq),
            })
          }
          if (mapped.length > 0) worldPosts = mapped
        }
        const hasExplicitReadOnly = typeof data.read_only === 'boolean' || typeof data.readOnly === 'boolean'
        const readOnly = data.read_only === true || data.readOnly === true
        const timelineTeamId = recordOwnerId(obj(obj(data.conversation).channel).team_id)
        const messageContext = timelineTeamId ? { ...context, team_id: timelineTeamId } : context
        const result: TeamTimeline = {
          conversation: current,
          messages: await Promise.all(rows.map(v => this.message(v, actor, messageContext))),
          ...(worldPosts ? { worldPosts } : {}),
          ...(hasExplicitReadOnly ? { readOnly } : {}),
          hasMore: data.has_more === true,
          beforeSeq: num(data.before_seq),
          cache: { origin: 'network', stale: false },
        }
        if (uid && this.runtime.stateStore.readReceipts) {
          try {
            const receiptWrites = rows.flatMap(v => {
              const messageUid = str(v.message_uid).trim()
              // Only own messages authored on the active viewer's side have recipient_read meaning counterpart read.
              if (!messageUid || v.own !== true || v.side !== side || typeof v.recipient_read !== 'boolean') return []
              const seq = num(v.seq)
              return [{
                messageUid,
                sequence: seq,
                ...(side === 'external'
                  ? { teamRead: v.recipient_read, advancesTeamSeen: v.recipient_read }
                  : { visitorRead: v.recipient_read, advancesVisitorRead: v.recipient_read }),
              }]
            })
            this.runtime.stateStore.readReceipts.writeTeamReceipts(this.runtime.config.environment, actor, uid, side, {
              lastSeq: current.lastSeq,
              myReadSeq: current.myReadSeq,
              unread: current.unread,
              revision: current.revision,
              ...(receiptTicket === undefined ? {} : { ticket: receiptTicket }),
              ...(receiptWrites.length ? { items: receiptWrites } : {}),
            })
          } catch {}
        }
        const localReceiptSummaries = uid ? await this.readLocalTeamReceiptCache(actor, uid, side).catch(() => undefined) : undefined
        const hydratedResult: TeamTimeline = localReceiptSummaries ? { ...result, localReceiptSummaries } : result
        if (canPersistHead && cacheTicket !== undefined && uid && limit >= 30) {
          try {
            this.runtime.stateStore.teamTimeline?.write(
              this.runtime.config.environment,
              actor,
              uid,
              side,
              cacheTicket,
              this.runtime.config.routePath,
              result,
            )
          } catch { /* Local cache write failure must not fail authoritative network read. */ }
        }
        return hydratedResult
      }
      case 'team.app.person.world-target':
      case 'team.app.person.private.open':
      case 'team.app.people.remarks': {
        const context = await conversation()
        if (context.side !== 'team') throw invalid()
        const refs = operation === 'team.app.people.remarks' ? p.personRefs : [p.personRef]
        if (!Array.isArray(refs) || !refs.length || refs.length > 50) throw invalid()
        const people = await Promise.all(refs.map(async ref => {
          const person = await this.open('person', ref, actor), id = recordOwnerId(person.user_id)
          if (person.conversation_uid !== context.conversation_uid || person.side !== 'team'
            || !id) throw invalid()
          return id
        }))
        const data = await post('conversations/timeline/page', { ...context, before_seq: 0, limit: 1 }, true)
        if (obj(data.conversation).conversation_uid !== context.conversation_uid || obj(data.conversation).side !== 'team') throw invalid()
        if (operation === 'team.app.person.world-target') return { userId: people[0]! }
        if (operation === 'team.app.person.private.open') {
          if (!this.privateChat || String(people[0]) === String(actor)) throw invalid()
          return await this.privateChat.openPrivateChatFromUser(people[0]!, { expectedViewerUserId: actor, ...(signal ? { signal } : {}) })
        }
        if (!this.contacts) throw new ArkmePluginError('team-remarks-unavailable', '备注暂时无法读取', true, 503)
        const remarks = await this.contacts.privateRemarksByUserIds(people, signal ? { signal } : {})
        return { items: await Promise.all([...new Set(people)].map(async id => ({ personKey: await this.key(`person:${id}`, actor), remark: remarks.get(id) ?? '' }))) }
      }
      case 'team.app.visitor.world-target':
      case 'team.app.visitor.private.open': {
        const context = await conversation()
        if (context.side !== 'team') throw invalid()
        // Resolve from a fresh authorized conversation, never a client-supplied name/id.
        const data = await post('conversations/timeline/page', { ...context, before_seq: 0, limit: 1 }, true)
        const current = obj(data.conversation)
        const peer = recordOwnerId(current.external_user_id)
        if (current.conversation_uid !== context.conversation_uid || current.side !== 'team') throw invalid()
        if (!peer || (operation === 'team.app.visitor.private.open' && (String(peer) === String(actor) || !this.privateChat)) || obj(current.visitor).kind !== 'person' || obj(current.visitor).account_state !== 'active') {
          throw new ArkmePluginError('team-visitor-identity-unavailable', '暂时无法确认外部用户的私聊账号，请稍后重试', true, 409)
        }
        if (operation === 'team.app.visitor.world-target') return { userId: peer }
        return await this.privateChat!.openPrivateChatFromUser(peer, {
          presentationDisplayName: str(obj(current.visitor).nickname), expectedViewerUserId: actor,
          ...(signal ? { signal } : {}),
        })
      }
      case 'team.app.send': {
        const context = await conversation(), projection = await conversationProjection()
        const reply = p.replyToRef ? await this.open('message',p.replyToRef,actor) : undefined
        if (reply && (reply.conversation_uid !== context.conversation_uid || reply.side !== context.side)) throw invalid()
        const quote = p.quote === undefined ? undefined : readMessageQuote(p.quote)
        if (p.quote !== undefined && (!quote || !reply || quote.recordVersion !== num(p.replyRecordVersion))) throw invalid()
        try {
          const data = await post('conversations/messages/send', { ...context, client_message_uid: str(p.clientUid), expected_reply_seq: num(p.expectedReplySeq), content: await this.mentionContent(p.content,actor,context),
            ...(p.metadataRef ? {record_metadata:await this.frozenMetadata(p.metadataRef,actor,context,str(p.clientUid),'send')} : {}),
            ...(reply ? {reply_to:reply.message_uid,...(num(p.replyRecordVersion)>0 ? {reply_record_version:num(p.replyRecordVersion)} : {}),...(quote ? {quote} : {})} : {}) })
          requireFrozenMetadataSaved(data, !!p.metadataRef)
          try { this.runtime.stateStore.teamTimeline?.invalidate(this.runtime.config.environment, actor, str(context.conversation_uid), context.side === 'external' ? 'external' : 'team', 'stale') } catch {}
          return { message: await this.message(data, actor, projection) }
        } catch (error) {
          if (!(error instanceof ArkmeUpstreamResponseError)) throw error
          const data = obj(error.responseData), pending = obj(data.operation)
          if (!pending.message_uid) throw error
          requireFrozenMetadataSaved(pending, !!p.metadataRef)
          return { reason: str(data.reason), message: await this.message(pending, actor, projection) }
        }
      }
      case 'team.app.send.status': {
        const m = await messageProjection()
        const data = await post('conversations/messages/send-status', { message_uid: m.message_uid, side: m.side })
        return { message: await this.message(data, actor, m) }
      }
      case 'team.app.edit': {
        const m = await this.open('message', p.messageRef, actor), explicitMentions = obj(p.content).mentions !== undefined, content = await this.mentionContent(p.content,actor,m), payload = {...obj(content.content_payload)}
        if (p.conversationRef) {const context=await conversation();if(context.conversation_uid!==m.conversation_uid||context.side!==m.side)throw invalid()}
        if (m.has_mentions === true && !explicitMentions) {
          const data = await post('conversations/messages/batch-get', {conversation_uid:m.conversation_uid,side:m.side,items:[{message_uid:m.message_uid,expected_record_version:num(p.version)}]}, true)
          const rows = list(data.messages), row = rows[0], original = obj(row?.record)
          if (rows.length !== 1 || row?.message_uid !== m.message_uid || original.version !== num(p.version) || original.status !== 'available') throw invalid()
          const mentions = await retainedRecordMentionMetadata(obj(original.content_payload), str(original.text_content), str(content.text_content))
          if (mentions) payload.mention_metadata = mentions
          if (Object.keys(payload).length) content.content_payload = {...payload, payload_kind:payload.payload_kind ?? 1, schema_version:1, text_state:1}
        }
        const updated = await post('conversations/messages/update', {message_uid:m.message_uid,side:m.side,expected_record_version:num(p.version),content,
          ...(p.metadataRef ? await this.frozenMetadata(p.metadataRef,actor,m,str(p.revisionUid),'edit',m.message_uid) : p.revisionUid ? {revision_uid:str(p.revisionUid)} : {})})
        this.revokeTeamThumbScope(actor, `team_msg:${str(m.message_uid)}`)
        try { this.runtime.stateStore.teamTimeline?.invalidate(this.runtime.config.environment, actor, str(m.conversation_uid), m.side === 'external' ? 'external' : 'team', 'evict') } catch {}
        return updated
      }
      case 'team.app.cancel': {
        if (p.conversationRef !== undefined) {
          const context = await conversation(), projection = await conversationProjection()
          const data = await post('conversations/messages/cancel', { ...context, client_message_uid: str(p.clientUid) })
          return { message: await this.message(data, actor, projection) }
        }
        const m = await message()
        return await post('conversations/messages/cancel', { message_uid: m.message_uid, side: m.side })
      }
      case 'team.app.recall-policy.query':
      case 'team.app.recall-policy.change':
      case 'team.app.recall-snapshot': {
        const context = await conversation()
        const uid = str(context.conversation_uid)
        const side = context.side
        if (!uid || side !== 'team' && side !== 'external') throw invalid()
        const owner = new ConversationRecallOwner({ kind: 'team', uid, side }, actor, (path, body, read) =>
          post('conversations/' + path, body, read, { stringIdFields: ['actor_user_id'] }))
        if (operation === 'team.app.recall-policy.query') return owner.policy()
        if (operation === 'team.app.recall-policy.change') return owner.change(p.command as import('../conversation-recall.js').RecallCommand)
        const target = await message()
        if (target.conversation_uid !== uid || target.side !== side) throw invalid()
        return owner.snapshot(str(target.message_uid))
      }
      case 'team.app.recall': {
        const context=await conversation(), projection=await conversationProjection(), m=await message()
        if (m.conversation_uid!==context.conversation_uid || m.side!==context.side) throw invalid()
        try {
          const data=await post('conversations/messages/recall',{...context,message_uid:m.message_uid})
          this.revokeTeamThumbScope(actor, `team_msg:${str(m.message_uid)}`)
          try { this.runtime.stateStore.teamTimeline?.invalidate(this.runtime.config.environment, actor, str(context.conversation_uid), context.side === 'external' ? 'external' : 'team', 'evict') } catch {}
          try { this.runtime.stateStore.readReceipts?.purgeTeamMessages(this.runtime.config.environment, actor, str(context.conversation_uid), str(m.message_uid), context.side === 'external' ? 'external' : 'team') } catch {}
          return {message:await this.message(data.message,actor,projection),changed:data.changed===true}
        } catch (error) {
          const unavailable = recallUnavailableError(error)
          if (unavailable) throw unavailable
          signal?.throwIfAborted()
          const current=await post('conversations/messages/send-status',{message_uid:m.message_uid,side:m.side})
          if (current.state !== 'recalled') throw error
          this.revokeTeamThumbScope(actor, `team_msg:${str(m.message_uid)}`)
          try { this.runtime.stateStore.teamTimeline?.invalidate(this.runtime.config.environment, actor, str(context.conversation_uid), context.side === 'external' ? 'external' : 'team', 'evict') } catch {}
          try { this.runtime.stateStore.readReceipts?.purgeTeamMessages(this.runtime.config.environment, actor, str(context.conversation_uid), str(m.message_uid), context.side === 'external' ? 'external' : 'team') } catch {}
          return {message:await this.message(current,actor,projection),changed:false}
        }
      }
      case 'team.app.delete': {
        const context = await conversation(), m = await message()
        if (m.conversation_uid !== context.conversation_uid || m.side !== context.side) throw invalid()
        const data = await post('conversations/messages/delete/v2', { ...context, message_uid: m.message_uid })
        const changedAtMillis = num(data.deleted_at)
        if (data.conversation_uid !== context.conversation_uid || data.message_uid !== m.message_uid || !Number.isSafeInteger(changedAtMillis) || changedAtMillis <= 0) throw invalid()
        this.revokeTeamThumbScope(actor, `team_msg:${str(m.message_uid)}`)
        try { this.runtime.stateStore.teamTimeline?.invalidate(this.runtime.config.environment, actor, str(context.conversation_uid), context.side === 'external' ? 'external' : 'team', 'evict') } catch {}
        try { this.runtime.stateStore.readReceipts?.purgeTeamMessages(this.runtime.config.environment, actor, str(context.conversation_uid), str(m.message_uid), context.side === 'external' ? 'external' : 'team') } catch {}
        return { changedAtMillis }
      }
      case 'team.app.notification-policy.get': {
        const context=await conversation()
        return this.policy(await post('conversations/notification-policy/get',context,true),actor,str(context.conversation_uid),true)
      }
      case 'team.app.notification-policy.set': {
        if (typeof p.muted !== 'boolean') throw invalid()
        const context = await conversation()
        try { return this.policy(await post('conversations/notification-policy/set', {...context, muted:p.muted}),actor,str(context.conversation_uid),true) }
        catch (error) {
          const current = this.policy(await post('conversations/notification-policy/get', context, true),actor,str(context.conversation_uid),true)
          if (current.muted !== p.muted) throw error
          return current
        }
      }
      case 'team.app.notification.open': {
        const target = await this.open('notification', p.notificationRef, actor)
        const current = await post('conversations/context', {conversation_uid:target.conversation_uid}, true)
        if (str(current.conversation_uid) !== target.conversation_uid || !['team','external'].includes(str(current.side))) throw invalid()
        const data = await post('conversations/timeline/page', {conversation_uid:target.conversation_uid,side:current.side,limit:1}, true)
        return await this.conversation(data.conversation, actor)
      }
      case 'team.app.home.visibility': {
        const data = await post('conversations/home-visibility', { ...await conversation(), expected_version: num(p.version), ...(typeof p.showInHome === 'boolean' ? {show_in_home:p.showInHome} : {}) })
        if (typeof data.show_in_home !== 'boolean' || !Number.isSafeInteger(data.version) || num(data.version) < 0) throw invalid()
        return {showInHome:data.show_in_home,version:num(data.version)}
      }
      case 'team.app.read': {
        const context = await conversation()
        const result = await post('conversations/read/advance', { ...context, read_seq: num(p.readSeq) })
        try { this.runtime.stateStore.teamTimeline?.invalidate(this.runtime.config.environment, actor, str(context.conversation_uid), context.side === 'external' ? 'external' : 'team', 'stale') } catch {}
        return result
      }
      case 'team.app.read-states': {
        if (!Array.isArray(p.conversationRefs) || !p.conversationRefs.length || p.conversationRefs.length > 100) throw invalid()
        const contexts = await Promise.all(p.conversationRefs.map(ref => this.open('conversation', ref, actor)))
        const first = contexts[0]!, ids = contexts.map(v => str(v.conversation_uid))
        if (new Set(ids).size !== ids.length || contexts.some(v => v.side !== first.side)) throw invalid()
        const data = await post('conversations/read-state/query-list', {side: first.side, conversation_uids: ids}, true)
        const rows = list(data.items), byId = new Map(rows.map(v => [str(v.conversation_uid), v]))
        if (!Array.isArray(data.items) || rows.length !== ids.length || byId.size !== ids.length) throw invalid()
        return await Promise.all(ids.map(async id => {
          const row = byId.get(id)
          if (!row || typeof row.accessible !== 'boolean') throw invalid()
          const key = await this.key(`${id}:${str(first.side)}`, actor)
          if (!row.accessible) {
            const revokedSide: TeamSide = first.side === 'external' ? 'external' : 'team'
            this.revokeTeamThumbScope(actor, `team_conv:${id}:${revokedSide}`)
            try { this.runtime.stateStore.teamTimeline?.invalidate(this.runtime.config.environment, actor, id, revokedSide, 'deny') } catch {}
            try { this.runtime.stateStore.readReceipts?.denyTeamConversation(this.runtime.config.environment, actor, id, revokedSide) } catch {}
            return {key, accessible: false}
          }
          if (['last_seq', 'my_read_seq', 'unread'].some(k => !Number.isSafeInteger(row[k]) || Number(row[k]) < 0)) throw invalid()
          return {key, accessible: true, notificationPolicy:this.policy(row.notification_policy,actor,id), lastSeq: num(row.last_seq), myReadSeq: num(row.my_read_seq), unread: num(row.unread)}
        }))
      }
      case 'team.app.receipt-summaries.local-cache': {
        const context = await conversation()
        const uid = str(context.conversation_uid)
        const side: TeamSide = context.side === 'external' ? 'external' : 'team'
        let messageUids: string[] | undefined
        if (Array.isArray(p.messageRefs) && p.messageRefs.length > 0) {
          if (p.messageRefs.length > 50) throw invalid()
          const opened = await Promise.all(p.messageRefs.map(ref => this.open('message', ref, actor)))
          if (opened.some(v => v.conversation_uid !== uid || v.side !== side)) throw invalid()
          messageUids = [...new Set(opened.map(v => str(v.message_uid)).filter(Boolean))]
        }
        return await this.readLocalTeamReceiptCache(actor, uid, side, messageUids) ?? {
          teamSeenSeq: 0,
          visitorReadSeq: 0,
          revision: 0,
          items: [],
        }
      }
      case 'team.app.receipt-summaries': {
        if (!Array.isArray(p.messageRefs) || !p.messageRefs.length || p.messageRefs.length > 50) throw invalid()
        const contexts = await Promise.all(p.messageRefs.map(ref => this.open('message', ref, actor)))
        const first = contexts[0]!, ids = contexts.map(v => str(v.message_uid))
        if (new Set(ids).size !== ids.length || contexts.some(v => v.conversation_uid !== first.conversation_uid || v.side !== first.side)) throw invalid()
        const uid = str(first.conversation_uid)
        const side: TeamSide = first.side === 'external' ? 'external' : 'team'
        const receiptTicket = this.runtime.stateStore.readReceipts?.reserveTeamReceiptTicket()
        let data: Record<string, unknown>
        try {
          data = await post('conversations/read-receipts/summary-list', { conversation_uid: first.conversation_uid, side: first.side, message_uids: ids }, true)
        } catch (caught) {
          if (caught instanceof ArkmeUpstreamResponseError && (str(obj(caught.responseData).reason) === 'not_accessible' || caught.httpStatus === 401 || caught.httpStatus === 403)
            || caught instanceof ArkmePluginError && ['team-not_accessible', 'auth-http-401', 'auth-http-403'].includes(caught.code)) {
            try { this.runtime.stateStore.readReceipts?.denyTeamConversation(this.runtime.config.environment, actor, uid, side) } catch {}
          }
          throw caught
        }
        const rows = list(data.items), byId = new Map(rows.map(v => [str(v.message_uid), v]))
        if (!Array.isArray(data.items) || rows.length !== ids.length || byId.size !== ids.length || !Number.isSafeInteger(data.last_seq) || num(data.last_seq) < 0 || !Number.isSafeInteger(data.my_read_seq) || num(data.my_read_seq) < 0 || !Number.isSafeInteger(data.unread) || num(data.unread) < 0) throw invalid()
        const seqById = new Map(contexts.map(v => [str(v.message_uid), num(v.seq)]))
        const msgSideById = new Map(contexts.map(v => [str(v.message_uid), str(v.message_side)]))
        const revision = Number.isSafeInteger(data.revision) && num(data.revision) >= 0 ? num(data.revision) : undefined
        const projectedItems = await Promise.all(ids.map(async id => {
          const row = byId.get(id)
          if (!row) throw invalid()
          if (row.unavailable_reason === 'message_recalled') return {key:await this.key(id,actor),unavailableReason:'message_recalled'}
          if (typeof row.team_read !== 'boolean') throw invalid()
          return { key: await this.key(id, actor), teamRead: row.team_read,
            ...(first.side === 'team' ? { summary: receiptCounts(row.summary), ...(typeof row.visitor_read === 'boolean' ? {visitorRead: row.visitor_read} : {}) } : {}) }
        }))
        if (this.runtime.stateStore.readReceipts) {
          try {
            this.runtime.stateStore.readReceipts.writeTeamReceipts(this.runtime.config.environment, actor, uid, side, {
              lastSeq: num(data.last_seq),
              myReadSeq: num(data.my_read_seq),
              unread: num(data.unread),
              ...(revision === undefined ? {} : { revision }),
              ...(receiptTicket === undefined ? {} : { ticket: receiptTicket }),
              items: ids.map(id => {
                const row = byId.get(id)!
                if (row.unavailable_reason === 'message_recalled') return { messageUid: id, recalled: true }
                const summary = first.side === 'team' ? receiptCounts(row.summary) : undefined
                const msgSide = msgSideById.get(id)
                return {
                  messageUid: id,
                  sequence: seqById.get(id) ?? 0,
                  teamRead: row.team_read === true,
                  advancesTeamSeen: side === 'external' && msgSide === 'external' && row.team_read === true,
                  ...(first.side === 'team' && typeof row.visitor_read === 'boolean' ? {
                    visitorRead: row.visitor_read,
                    advancesVisitorRead: msgSide === 'team' && row.visitor_read === true,
                  } : {}),
                  ...(summary ? { summary } : {}),
                }
              }),
            })
          } catch {}
        }
        return { items: projectedItems, lastSeq: num(data.last_seq), myReadSeq: num(data.my_read_seq), unread: num(data.unread), ...(revision === undefined ? {} : { revision }) }
      }
      case 'team.app.receipts': {
        const context = await this.open('message', p.messageRef, actor)
        const cursor = p.cursor ? await this.open('receipt-cursor', p.cursor, actor) : {}
        if (p.cursor && cursor.message_uid !== context.message_uid) throw invalid()
        const receiptTicket = !p.cursor ? this.runtime.stateStore.readReceipts?.reserveTeamReceiptTicket() : undefined
        const data = await post('conversations/read-receipts/query', { conversation_uid: context.conversation_uid,
          message_uid: context.message_uid, side: context.side, cursor: str(cursor.cursor), limit: 50 }, true)
        const internal = context.side === 'team', senderId = recordOwnerId(context.sender_user_id)
        if (internal && (!Array.isArray(data.members) || typeof data.has_more !== 'boolean'
          || (data.has_more && (!str(data.next_cursor) || data.next_cursor === cursor.cursor)))) throw new ArkmePluginError('team-receipts-incomplete', '阅读状态返回不完整，请重试', true, 502)
        const rows = internal ? list(data.members) : []
        const seen = new Set<string>()
        const members = []
        for (const v of rows) {
          const id = recordOwnerId(v.user_id)
          if (id && (String(id) === String(senderId) || seen.has(String(id)))) continue
          if (id) seen.add(String(id))
          const receiptTeamId = internal ? recordOwnerId(context.team_id) : undefined
          members.push({ ...await this.identity(v.identity, actor, { id, context, ...(receiptTeamId ? { presenceTeamId: receiptTeamId } : {}) }),
            ...(id ? { key: await this.key(`receipt-member:${id}`, actor), isMe: String(id) === String(actor) } : {}),
            ...(typeof v.read === 'boolean' ? { read: v.read } : {}),
            ...(num(v.read_at) > 0 ? { readAt: num(v.read_at) } : {}) })
        }
        const summary = internal && data.summary !== undefined ? receiptCounts(data.summary) : undefined
        if (this.runtime.stateStore.readReceipts && !p.cursor) {
          try {
            const side: TeamSide = internal ? 'team' : 'external'
            this.runtime.stateStore.readReceipts.writeTeamReceipts(this.runtime.config.environment, actor, str(context.conversation_uid), side, {
              ...(receiptTicket === undefined ? {} : { ticket: receiptTicket }),
              items: [{
                messageUid: str(context.message_uid),
                sequence: num(context.seq),
                ...(typeof data.team_read === 'boolean' ? {
                  teamRead: data.team_read,
                  advancesTeamSeen: !internal && context.message_side === 'external' && data.team_read === true,
                } : {}),
                ...(internal && typeof data.visitor_read === 'boolean' ? {
                  visitorRead: data.visitor_read,
                  advancesVisitorRead: context.message_side === 'team' && data.visitor_read === true,
                } : {}),
                ...(summary ? { summary } : {}),
              }],
            })
          } catch {}
        }
        return { ...(typeof data.team_read === 'boolean' ? { teamRead: data.team_read } : {}),
          ...(internal && typeof data.visitor_read === 'boolean' ? { visitorRead: data.visitor_read } : {}),
          ...(summary !== undefined ? { summary } : {}),
          senderExcluded: context.message_side === 'external' || !!senderId,
          ...(internal ? { hasMore: data.has_more } : { hasMore: false }),
          ...(internal && data.next_cursor ? { nextCursor: await this.ref('receipt-cursor', { message_uid: context.message_uid, cursor: data.next_cursor }, actor) } : {}), members }
      }
      case 'team.app.block': {
        const context = await conversation()
        const result = await post('conversations/block', { conversation_uid: context.conversation_uid, blocked: p.blocked === true })
        const side: TeamSide = context.side === 'external' ? 'external' : 'team'
        if (p.blocked === true) {
          this.revokeTeamThumbScope(actor, `team_conv:${str(context.conversation_uid)}:${side}`)
        }
        try { this.runtime.stateStore.teamTimeline?.invalidate(this.runtime.config.environment, actor, str(context.conversation_uid), side, 'stale') } catch {}
        return result
      }
      case 'team.app.applications': {
        const id = await teamID(), cursor = p.cursor ? await this.open('application-cursor', p.cursor, actor) : {}
        const data = await post('join-requests/list', { team_id: id, after_at: num(cursor.at), after_user_id: cursor.user_id ?? 0, limit: 50 }, true)
        const rows = list(data.items), last = rows.at(-1)
        return { items: await Promise.all(rows.map(async v => ({ ref: await this.ref('application', { team_id: id, user_id: recordOwnerId(v.user_id), revision: num(v.revision) }, actor),
          name: str(v.display_name) || '申请人', state: str(v.state), revision: num(v.revision), requestedAt: num(v.requested_at) }))), hasMore: rows.length === 50,
          ...(last && rows.length === 50 ? { nextCursor: await this.ref('application-cursor', { at: last.requested_at, user_id: last.user_id }, actor) } : {}) }
      }
      case 'team.app.application.decide': {
        const v = await this.open('application', p.applicationRef, actor)
        const data = await post('join-requests/decide', { team_id: v.team_id, user_id: v.user_id, revision: v.revision, approve: p.approve === true })
        return { state: str(data.state) }
      }
      case 'team.app.image': return await this.image(p, session, signal)
      case 'team.app.image-cache.batch': {
        if (!Array.isArray(p.imageRefs) || p.imageRefs.length > TEAM_AVATAR_CACHE_BATCH_SIZE) throw invalid()
        const images: Array<TeamAvatarCacheHit | null> = []
        let remaining = 3 * 1024 * 1024
        for (const imageRef of p.imageRefs) {
          signal?.throwIfAborted()
          let hit: TeamAvatarCacheHit | null = null
          if (typeof imageRef === 'string' && imageRef.length <= 8192 && imageRef.startsWith('team-app-image.')) {
            const image = await this.image({ imageRef, cacheOnly: true, thumbnail: true }, session, signal).catch(() => undefined)
            if (image?.imageKey && image.base64.length <= remaining) {
              hit = { ...image, imageKey: image.imageKey }
              remaining -= image.base64.length
            }
          }
          images.push(hit)
        }
        signal?.throwIfAborted()
        const current = await this.runtime.accountScopedSession()
        if (!current || current.userId !== actor || current.refreshToken !== session.refreshToken) throw invalid()
        return images
      }
      case 'team.app.image-manifest': {
        const scope = `${this.runtime.config.environment}:${actor}`
        const read = (side: TeamSide) => this.runtime.stateStore.teamAvatarManifest?.(scope, side).catch(() => []) ?? []
        const [team, external] = await Promise.all([read('team'), read('external')])
        return [...new Map([...team, ...external].map(image => [image.key, image])).values()]
      }
      case 'team.app.media-thumb.batch': {
        if (!Array.isArray(p.mediaRefs) || p.mediaRefs.length > TEAM_MEDIA_THUMB_BATCH_SIZE) throw invalid()
        const env = this.runtime.config.environment
        const store = this.mediaThumbStore()
        const results: Array<TeamMediaThumbCacheHit | null> = []
        let remaining = TEAM_MEDIA_THUMB_BATCH_MAX_BYTES
        const pendingHits: Array<{ index: number; cacheKey: string; fence: import('../media-thumbnail-cache.js').MediaThumbnailWriteFence }> = []
        for (const mediaRef of p.mediaRefs) {
          signal?.throwIfAborted()
          let hit: TeamMediaThumbCacheHit | null = null
          if (typeof mediaRef === 'string' && mediaRef.length <= 8192 && mediaRef.startsWith('team-app-media.')) {
            const opened = await this.open('media', mediaRef, actor).catch(() => undefined)
            if (opened && opened.private_snapshot !== true && str(opened.mime_type).startsWith('image/')) {
              const desc = this.teamMediaCacheDescriptor(opened, actor)
              if (this.isOnlineAssetVerified(actor, desc.cacheKey) && this.isMediaVersionCurrent(actor, opened)) {
                const fence = store.captureFence(env, actor, desc.scopes)
                const entry = await store.read(env, actor, desc.cacheKey).catch(() => undefined)
                if (entry && entry.bytes <= remaining && store.isFenceValid(fence) && this.isOnlineAssetVerified(actor, desc.cacheKey) && this.isMediaVersionCurrent(actor, opened)) {
                  const mediaKey = desc.isExternal
                    ? await this.key(`ext-media:${str(opened.share_uid)}:${String(num(opened.seq))}:${String(num(opened.record_version))}:${str(opened.file_asset_uid)}`, actor)
                    : await this.key(`media:${str(opened.message_uid)}:${String(num(opened.record_version))}:${str(opened.file_asset_uid)}`, actor)
                  remaining -= entry.bytes
                  pendingHits.push({ index: results.length, cacheKey: desc.cacheKey, fence })
                  hit = {
                    mediaKey,
                    mimeType: entry.mediaType,
                    base64: Buffer.from(entry.data).toString('base64'),
                    ...(entry.width > 0 && entry.height > 0 ? { width: entry.width, height: entry.height } : {}),
                  }
                }
              }
            }
          }
          results.push(hit)
        }
        signal?.throwIfAborted()
        const current = await this.runtime.accountScopedSession()
        if (!current || current.userId !== actor || current.refreshToken !== session.refreshToken) throw invalid()
        // Synchronously re-verify every hit after the final await so revocations during later reads never leak earlier hits.
        for (const pendingHit of pendingHits) {
          if (!store.isFenceValid(pendingHit.fence) || !this.isOnlineAssetVerified(actor, pendingHit.cacheKey)) {
            results[pendingHit.index] = null
          }
        }
        return results
      }
      default: throw new ArkmePluginError('operation-unsupported', '不支持该团队操作', false)
    }
  }

  private async readBytes(response: Response, maximum: number): Promise<Buffer> {
    if (!response.ok || !response.body) {
      await response.body?.cancel().catch(() => undefined)
      throw new ArkmePluginError('team-media-unavailable', '附件暂不可用，请重新打开消息', true, 502)
    }
    const reader = response.body.getReader(), chunks: Uint8Array[] = []; let length = 0
    try { for (;;) { const part = await reader.read(); if (part.done) break; length += part.value.byteLength
      if (length > maximum) throw new ArkmePluginError('team-media-too-large', '附件超过浏览器预览大小限制', false, 413)
      chunks.push(part.value)
    } } finally { await reader.cancel().catch(() => {}) }
    return Buffer.concat(chunks)
  }
  async fetchMedia(
    mediaRef: string,
    range: string | undefined,
    signal: AbortSignal,
    options?: { variant?: 'original' | 'thumb' },
  ): Promise<{
    response: Response
    fileName: string
    mimeType: string
    size: number
    width?: number
    height?: number
    resolvedVariant?: 'original' | 'thumb'
  }> {
    const initial = await this.runtime.requireSession()
    const ref = await this.open('media', mediaRef, initial.userId)
    const env = this.runtime.config.environment
    const fileName = str(ref.file_name) || (ref.share_uid ? '附件' : 'attachment')
    const declaredMime = str(ref.mime_type) || 'application/octet-stream'
    const wantThumb = options?.variant === 'thumb' && !range && declaredMime.startsWith('image/') && ref.private_snapshot !== true
    const desc = this.teamMediaCacheDescriptor(ref, initial.userId)
    const store = this.mediaThumbStore()

    // Reject known-stale version refs immediately before any upstream fetch so old refs can never disturb newer active versions.
    if (wantThumb && !this.isMediaVersionCurrent(initial.userId, ref)) {
      throw new ArkmePluginError('team-not_accessible', '附件已失效或无权访问，请刷新消息', false, 403)
    }

    if (wantThumb && this.isOnlineAssetVerified(initial.userId, desc.cacheKey) && this.isMediaVersionCurrent(initial.userId, ref)) {
      const readFence = store.captureFence(env, initial.userId, desc.scopes)
      const cached = await store.read(env, initial.userId, desc.cacheKey).catch(() => undefined)
      if (cached) {
        signal.throwIfAborted()
        const current = await this.runtime.accountScopedSession()
        if (!current || current.userId !== initial.userId || current.refreshToken !== initial.refreshToken) throw invalid()
        if (!store.isFenceValid(readFence) || !this.isOnlineAssetVerified(initial.userId, desc.cacheKey) || !this.isMediaVersionCurrent(initial.userId, ref)) {
          throw new ArkmePluginError('team-not_accessible', '附件已失效或无权访问，请刷新消息', false, 403)
        }
        return {
          response: new Response(Buffer.from(cached.data), {
            status: 200,
            headers: { 'Content-Type': cached.mediaType, 'Content-Length': String(cached.bytes) },
          }),
          fileName,
          mimeType: cached.mediaType,
          size: cached.bytes,
          ...(cached.width > 0 && cached.height > 0 ? { width: cached.width, height: cached.height } : {}),
          resolvedVariant: 'thumb',
        }
      }
    }

    const fetchUpstream = async (upstreamSignal: AbortSignal): Promise<{ response: Response; size: number; mimeType: string }> => {
      if (ref.share_uid) {
        let data: Record<string, unknown>
        try {
          data = obj(await this.runtime.authenticatedTeamPost('/api/v1/team/external-chats/page', { share_uid: ref.share_uid, before_seq: num(ref.seq) + 1, limit: 1 }, initial, upstreamSignal, true))
        } catch (caught) {
          if (this.isExternalPageAccessDenied(caught)) {
            this.revokeTeamThumbScope(initial.userId, `team_ext:${str(ref.share_uid)}`)
          }
          throw caught
        }
        const item = list(data.items).find(v => num(obj(v.relation).seq) === num(ref.seq))
        const record = obj(obj(item).record)
        const liveVersion = num(obj(record.payload).version)
        const reqVersion = num(ref.record_version)
        const asset = num(record.status) === 1 && liveVersion === reqVersion
          ? sharedAttachmentAt(obj(record.payload), ref.media_path) : undefined
        if (!asset || str(asset.file_asset_uid) !== str(ref.file_asset_uid) || str(asset.file_uid) !== str(ref.file_uid)) {
          const seqScope = `team_ext_seq:${str(ref.share_uid)}:${String(num(ref.seq))}`
          if (num(record.status) === 1 && liveVersion > reqVersion) {
            this.revokeTeamThumbScope(initial.userId, seqScope, { onlyOlderThanVersion: liveVersion })
            const extVerKey = this.observedVersionKey(initial.userId, ref)
            if (extVerKey) this.recordObservedVersion(initial.userId, extVerKey, liveVersion, [`team_ext:${str(ref.share_uid)}`, seqScope])
          } else if (!this.isMediaVersionCurrent(initial.userId, ref)) {
            this.revokeTeamThumbScope(initial.userId, seqScope, { onlyOlderThanVersion: reqVersion + 1 })
          } else {
            this.revokeTeamThumbScope(initial.userId, seqScope)
          }
          throw invalid()
        }
        const url = wantThumb ? (str(asset?.preview_url) || str(asset?.download_url)) : (str(asset?.download_url) || str(asset?.preview_url))
        if (!url) throw invalid()
        const response = await fetchWithRuntimePool(this.runtime, 'background', authorizedStorageURL(url), { signal: upstreamSignal, redirect: 'error', retryOnStaleSocket: true, backgroundPriority: 'bulk', ...(range ? { headers: { Range: range } } : {}) })
        const current = await this.runtime.accountScopedSession()
        if (!response.ok || !current || current.userId !== initial.userId || current.refreshToken !== initial.refreshToken) { await response.body?.cancel(); throw invalid() }
        return { response, size: num(asset.size), mimeType: declaredMime }
      }
      const body = { message_uid: ref.message_uid, side: ref.side, file_asset_uid: ref.file_asset_uid, record_version: ref.record_version, preview: false, ...(ref.private_snapshot === true ? { private_snapshot: true } : {}) }
      if (!this.runtime.config.teamBaseUrl) throw invalid()
      let session = initial
      const runFetch = () => fetchWithRuntimePool(this.runtime, 'background', `${this.runtime.config.teamBaseUrl}/api/v1/team/conversations/messages/media`, {
        method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${session.accessToken}`, ...(range ? { Range: range } : {}) },
        body: stringifyOwnerJson(body), redirect: 'error', signal: upstreamSignal, backgroundPriority: 'bulk',
      })
      let response = await runFetch()
      if (response.status === 401 || response.status === 403) { await response.body?.cancel(); session = await this.runtime.refreshAccessToken(session, upstreamSignal); response = await runFetch() }
      const current = await this.runtime.accountScopedSession()
      if (upstreamSignal.aborted || !current || current.userId !== initial.userId || current.refreshToken !== initial.refreshToken) { await response.body?.cancel(); throw invalid() }
      if (response.headers.get('content-type')?.includes('application/json')) {
        const failure = obj(await response.json())
        const msgScope = `team_msg:${str(ref.message_uid)}`
        if (obj(failure.data).reason === 'message_recalled') {
          this.revokeTeamThumbScope(initial.userId, msgScope)
          throw new ArkmePluginError('team-message_recalled', '消息已撤回', false, 409)
        }
        if (!this.isMediaVersionCurrent(initial.userId, ref)) {
          this.revokeTeamThumbScope(initial.userId, msgScope, { onlyOlderThanVersion: num(ref.record_version) + 1 })
        } else {
          this.revokeTeamThumbScope(initial.userId, msgScope)
        }
        throw new ArkmePluginError('team-not_accessible', '附件已失效或无权访问，请刷新消息', false, 403)
      }
      if (!response.ok) {
        await response.body?.cancel()
        if (response.status === 403 || response.status === 404 || response.status === 409) {
          const msgScope = `team_msg:${str(ref.message_uid)}`
          if (!this.isMediaVersionCurrent(initial.userId, ref)) {
            this.revokeTeamThumbScope(initial.userId, msgScope, { onlyOlderThanVersion: num(ref.record_version) + 1 })
          } else {
            this.revokeTeamThumbScope(initial.userId, msgScope)
          }
        }
        throw new ArkmePluginError('team-not_accessible', '附件已失效或无权访问，请刷新消息', false, 403)
      }
      return { response, size: num(ref.size), mimeType: declaredMime }
    }

    if (!wantThumb) {
      const { response, size, mimeType } = await fetchUpstream(signal)
      return { response, fileName, mimeType, size, resolvedVariant: 'original' }
    }

    // Single-flight thumbnail fetch + derivation with ref-counted shared abort controller
    // so one caller detaching never aborts another active joiner, while scope revocation
    // aborts and rejects delivery immediately.
    const flightKey = `${env}:${String(initial.userId)}:${desc.cacheKey}`
    const callerFence = store.captureFence(env, initial.userId, desc.scopes)
    let flight = this.inFlightThumbDerivations.get(flightKey)
    if (!flight || flight.controller.signal.aborted) {
      const sharedController = new AbortController()
      const fence = store.captureFence(env, initial.userId, desc.scopes)
      const promise = (async () => {
        const { response, mimeType } = await fetchUpstream(sharedController.signal)
        const contentLen = Number(response.headers.get('content-length') ?? '0')
        if (contentLen > GALLERY_THUMBNAIL_MAX_INPUT_BYTES) {
          await response.body?.cancel().catch(() => undefined)
          throw new ArkmePluginError('team-thumb-oversized', 'oversized', true, 413)
        }
        const raw = await this.readBytes(response, GALLERY_THUMBNAIL_MAX_INPUT_BYTES)
        sharedController.signal.throwIfAborted()
        const currentAfterRead = await this.runtime.accountScopedSession()
        if (!currentAfterRead || currentAfterRead.userId !== initial.userId || currentAfterRead.refreshToken !== initial.refreshToken) throw invalid()
        if (!store.isFenceValid(fence) || !this.isMediaVersionCurrent(initial.userId, ref)) throw new ArkmePluginError('team-not_accessible', '附件已失效或无权访问，请刷新消息', false, 403)
        const derived = await deriveGalleryThumbnail(
          { data: Uint8Array.from(raw), bytes: raw.byteLength, mediaType: mimeType as import('../types.js').ArkmeImageMediaType },
          { signal: sharedController.signal },
        )
        sharedController.signal.throwIfAborted()
        const currentAfterDerive = await this.runtime.accountScopedSession()
        if (!currentAfterDerive || currentAfterDerive.userId !== initial.userId || currentAfterDerive.refreshToken !== initial.refreshToken) throw invalid()
        if (!store.isFenceValid(fence) || !this.isMediaVersionCurrent(initial.userId, ref)) throw new ArkmePluginError('team-not_accessible', '附件已失效或无权访问，请刷新消息', false, 403)
        if (derived) {
          const committed = await store.write(env, initial.userId, desc.cacheKey, desc.scopes, derived satisfies MediaThumbnailEntry, fence).catch(() => false)
          const currentAfterWrite = await this.runtime.accountScopedSession()
          if (!currentAfterWrite || currentAfterWrite.userId !== initial.userId || currentAfterWrite.refreshToken !== initial.refreshToken) throw invalid()
          if (!store.isFenceValid(fence) || !this.isMediaVersionCurrent(initial.userId, ref)) throw new ArkmePluginError('team-not_accessible', '附件已失效或无权访问，请刷新消息', false, 403)
          if (committed) {
            const verKey = this.observedVersionKey(initial.userId, ref)
            if (verKey) this.recordObservedVersion(initial.userId, verKey, num(ref.record_version), desc.scopes)
            this.markOnlineAssetVerified(initial.userId, desc.cacheKey, desc.scopes, num(ref.record_version))
          }
          return { data: derived.data, mimeType: derived.mediaType, width: derived.width, height: derived.height, variant: 'thumb' as const }
        }
        return { data: Uint8Array.from(raw), mimeType, width: 0, height: 0, variant: 'original' as const }
      })()
      flight = { controller: sharedController, scopes: new Set(desc.scopes), version: num(ref.record_version), joiners: 0, promise }
      this.inFlightThumbDerivations.set(flightKey, flight)
      void promise.finally(() => {
        if (this.inFlightThumbDerivations.get(flightKey) === flight) this.inFlightThumbDerivations.delete(flightKey)
      }).catch(() => undefined)
    }

    const activeFlight = flight
    activeFlight.joiners += 1
    let detached = false
    const detach = () => {
      if (detached) return
      detached = true
      activeFlight.joiners = Math.max(0, activeFlight.joiners - 1)
      if (activeFlight.joiners === 0) {
        if (this.inFlightThumbDerivations.get(flightKey) === activeFlight) {
          this.inFlightThumbDerivations.delete(flightKey)
        }
        activeFlight.controller.abort()
      }
    }
    try {
      const result = await new Promise<{ data: Uint8Array; mimeType: string; width: number; height: number; variant: 'thumb' | 'original' }>((resolve, reject) => {
        if (signal.aborted) { detach(); reject(signal.reason); return }
        const onAbort = () => { detach(); reject(signal.reason) }
        signal.addEventListener('abort', onAbort, { once: true })
        activeFlight.promise.then(
          val => { signal.removeEventListener('abort', onAbort); detach(); resolve(val) },
          err => { signal.removeEventListener('abort', onAbort); detach(); reject(err) },
        )
      })
      signal.throwIfAborted()
      const finalSession = await this.runtime.accountScopedSession()
      if (!finalSession || finalSession.userId !== initial.userId || finalSession.refreshToken !== initial.refreshToken) throw invalid()
      if (!store.isFenceValid(callerFence) || !this.isMediaVersionCurrent(initial.userId, ref)) {
        throw new ArkmePluginError('team-not_accessible', '附件已失效或无权访问，请刷新消息', false, 403)
      }
      return {
        response: new Response(Buffer.from(result.data), {
          status: 200,
          headers: { 'Content-Type': result.mimeType, 'Content-Length': String(result.data.byteLength) },
        }),
        fileName,
        mimeType: result.mimeType,
        size: result.data.byteLength,
        ...(result.width > 0 && result.height > 0 ? { width: result.width, height: result.height } : {}),
        resolvedVariant: result.variant,
      }
    } catch (error) {
      if (!signal.aborted && (!store.isFenceValid(callerFence) || !this.isMediaVersionCurrent(initial.userId, ref))) {
        throw new ArkmePluginError('team-not_accessible', '附件已失效或无权访问，请刷新消息', false, 403)
      }
      if (
        error instanceof ArkmePluginError
        && (error.code === 'team-thumb-oversized' || error.code === 'team-media-too-large')
        && !signal.aborted
        && store.isFenceValid(callerFence)
        && this.isMediaVersionCurrent(initial.userId, ref)
      ) {
        const fallbackController = new AbortController()
        const trackedScope = {
          prefix: `${env}:${String(initial.userId)}:`,
          scopes: new Set(desc.scopes),
          version: num(ref.record_version),
          controller: fallbackController,
        }
        this.activeScopeControllers.add(trackedScope)
        let fallbackResponse: Response | undefined
        let handedOffToStream = false
        try {
          const combinedSignal = AbortSignal.any([signal, fallbackController.signal])
          const { response, size, mimeType } = await fetchUpstream(combinedSignal)
          fallbackResponse = response
          signal.throwIfAborted()
          const postFallbackSession = await this.runtime.accountScopedSession()
          if (!postFallbackSession || postFallbackSession.userId !== initial.userId || postFallbackSession.refreshToken !== initial.refreshToken) {
            await response.body?.cancel().catch(() => undefined)
            throw invalid()
          }
          if (fallbackController.signal.aborted || !store.isFenceValid(callerFence) || !this.isMediaVersionCurrent(initial.userId, ref)) {
            await response.body?.cancel().catch(() => undefined)
            throw new ArkmePluginError('team-not_accessible', '附件已失效或无权访问，请刷新消息', false, 403)
          }
          if (!response.body) {
            return { response, fileName, mimeType, size, resolvedVariant: 'original' }
          }
          // Keep trackedScope registered across the full body streaming lifetime and synchronously error the wrapped stream on revocation so even pre-buffered chunks are discarded immediately.
          const reader = response.body.getReader()
          let outerStreamController: ReadableStreamDefaultController<Uint8Array> | undefined
          let cleaned = false
          const cleanupScope = () => {
            if (cleaned) return
            cleaned = true
            fallbackController.signal.removeEventListener('abort', onScopeRevoked)
            this.activeScopeControllers.delete(trackedScope)
          }
          const isRevoked = () => fallbackController.signal.aborted
            || !store.isFenceValid(callerFence)
            || !this.isMediaVersionCurrent(initial.userId, ref)
          const onScopeRevoked = () => {
            const err = new ArkmePluginError('team-not_accessible', '附件已失效或无权访问，请刷新消息', false, 403)
            try { outerStreamController?.error(err) } catch {}
            void reader.cancel(err).catch(() => undefined)
            cleanupScope()
          }
          fallbackController.signal.addEventListener('abort', onScopeRevoked, { once: true })
          const wrappedBody = new ReadableStream<Uint8Array>({
            start: ctrl => {
              outerStreamController = ctrl
              if (isRevoked()) onScopeRevoked()
            },
            pull: async streamController => {
              if (isRevoked()) {
                onScopeRevoked()
                return
              }
              try {
                const part = await reader.read()
                if (isRevoked()) {
                  onScopeRevoked()
                  return
                }
                if (part.done) {
                  cleanupScope()
                  streamController.close()
                } else {
                  streamController.enqueue(part.value)
                }
              } catch (readError) {
                if (isRevoked()) {
                  onScopeRevoked()
                  return
                }
                cleanupScope()
                try { streamController.error(readError) } catch {}
              }
            },
            cancel: async reason => {
              cleanupScope()
              await reader.cancel(reason).catch(() => undefined)
            },
          }, { highWaterMark: 0 })
          handedOffToStream = true
          return {
            response: new Response(wrappedBody, { status: response.status, headers: response.headers }),
            fileName,
            mimeType,
            size,
            resolvedVariant: 'original',
          }
        } catch (fallbackError) {
          if (fallbackResponse && !handedOffToStream) await fallbackResponse.body?.cancel().catch(() => undefined)
          if (!signal.aborted && (fallbackController.signal.aborted || !store.isFenceValid(callerFence) || !this.isMediaVersionCurrent(initial.userId, ref))) {
            throw new ArkmePluginError('team-not_accessible', '附件已失效或无权访问，请刷新消息', false, 403)
          }
          throw fallbackError
        } finally {
          if (!handedOffToStream) this.activeScopeControllers.delete(trackedScope)
        }
      }
      throw error
    }
  }
  private async image(p: Record<string, unknown>, session: ArkmeSessionCredentials, signal?: AbortSignal): Promise<{ base64: string; mimeType: string; imageKey?: string }> {
    if(str(p.imageRef).startsWith('team-app-profile-image.')){
      if (p.cacheOnly === true) throw new ArkmePluginError('image-cache-miss', '本地没有可用的团队头像', false, 404)
      const ref=await this.open('profile-image',p.imageRef,session.userId)
      const result=obj(await this.runtime.authenticatedTeamPost(
        ref.public_card ? '/api/v1/team/public-card/get' : ref.jotmo_id ? '/api/v1/team/discovery/search' : ref.public_ref?'/api/public/v1/team/message-channel/resolve':'/api/v1/team/profile/get',
        ref.jotmo_id ? {jotmo_id:ref.jotmo_id} : ref.public_ref?{public_ref:ref.public_ref}:{team_id:ref.team_id},session,signal,true))
      const avatar=obj((ref.public_card||ref.public_ref?result:obj(result.team)).avatar)
      if(avatar.mode!=='custom'||str(avatar.key)!==str(ref.key))throw invalid()
      const cacheKey=`team_avatar_asset://${await this.key(`avatar:${str(ref.key)}`,session.userId)}`
      const cached=await this.runtime.stateStore.readAvatarCache?.(session.userId,cacheKey).catch(()=>undefined)
      if(cached)return {base64:Buffer.from(cached.data).toString('base64'),mimeType:cached.mediaType}
      const response=await fetchWithRuntimePool(this.runtime,'background',authorizedStorageURL(str(avatar.url)),{redirect:'error',retryOnStaleSocket:true,backgroundPriority:'short',signal:AbortSignal.any([AbortSignal.timeout(15_000),...(signal?[signal]:[])])})
      const mimeType=response.headers.get('content-type')?.split(';')[0]??''
      if(!response.ok||!['image/png','image/jpeg'].includes(mimeType)){await response.body?.cancel();throw invalid()}
      const bytes=await this.readBytes(response,2*1024*1024)
      const current=await this.runtime.accountScopedSession();if(!current||current.userId!==session.userId||current.refreshToken!==session.refreshToken)throw invalid()
      await this.runtime.stateStore.writeAvatarCache?.(session.userId,cacheKey,{data:Uint8Array.from(bytes),bytes:bytes.length,mediaType:mimeType as 'image/png'|'image/jpeg'}).catch(()=>undefined)
      return {base64:bytes.toString('base64'),mimeType}
    }
    const ref = await this.open('image', p.imageRef, session.userId)
    if (ref.environment !== this.runtime.config.environment) throw invalid()
    const url = trustedAvatarImageUrl(this.runtime.config.environment, str(ref.url), {
      requireStorageSignature: false,
      invalidUrlError: invalid,
      rejectError: invalid,
    })
    const identity = imagePresentationIdentity(url.href)
    const cacheKey = `team_url_avatar:${await this.key(`image:${this.runtime.config.environment}:${identity}`, session.userId)}`
    const assertCurrentSession = async () => {
      signal?.throwIfAborted()
      const current = await this.runtime.accountScopedSession()
      if (!current || current.userId !== session.userId || current.refreshToken !== session.refreshToken) throw invalid()
    }
    const wantThumbnail = p.thumbnail === true
    let cachedEntry: { image: import('../types.js').ArkmeImageBytes; touchedAt?: number } | undefined
    if (wantThumbnail) {
      const thumbKey = avatarThumbnailStorageKey(cacheKey)
      if (this.runtime.stateStore.readAvatarCacheEntry) {
        cachedEntry = await this.runtime.stateStore.readAvatarCacheEntry(session.userId, thumbKey).catch(() => undefined)
      } else {
        const thumb = await this.runtime.stateStore.readAvatarCache?.(session.userId, thumbKey).catch(() => undefined)
        if (thumb) cachedEntry = { image: thumb }
      }
    }
    if (!cachedEntry) {
      // Retention and freshness are decoupled: never drop persisted avatar bytes after 24h on read.
      // Return cached bytes immediately and silently revalidate stale entries in the background.
      if (this.runtime.stateStore.readAvatarCacheEntry) {
        cachedEntry = await this.runtime.stateStore.readAvatarCacheEntry(session.userId, cacheKey).catch(() => undefined)
      } else {
        const full = await this.runtime.stateStore.readAvatarCache?.(session.userId, cacheKey).catch(() => undefined)
        if (full) cachedEntry = { image: full }
      }
      if (cachedEntry && wantThumbnail) {
        const thumb = await createAvatarThumbnail(cachedEntry.image).catch(() => undefined)
        if (thumb) {
          void this.runtime.stateStore.writeAvatarCache?.(session.userId, avatarThumbnailStorageKey(cacheKey), thumb).catch(() => undefined)
          cachedEntry = { image: thumb, ...(cachedEntry.touchedAt !== undefined ? { touchedAt: cachedEntry.touchedAt } : {}) }
        }
      }
    }
    if (cachedEntry) {
      await assertCurrentSession()
      if (cachedEntry.touchedAt !== undefined) {
        this.maybeRevalidateTeamAvatarInBackground(session, cacheKey, url, cachedEntry.touchedAt)
      }
      return { base64: Buffer.from(cachedEntry.image.data).toString('base64'), mimeType: cachedEntry.image.mediaType,
        ...(p.cacheOnly === true ? { imageKey: await this.key(`image:${identity}`, session.userId) } : {}) }
    }
    if (p.cacheOnly === true) throw new ArkmePluginError('image-cache-miss', '本地没有可用的团队头像', false, 404)
    const response = await fetchWithRuntimePool(this.runtime, 'background', url, { redirect: 'error', retryOnStaleSocket: true, backgroundPriority: 'short', signal: signal ? AbortSignal.any([signal, AbortSignal.timeout(15_000)]) : AbortSignal.timeout(15_000) })
    const mimeType = response.headers.get('content-type')?.split(';')[0] ?? ''
    if (mimeType !== 'image/png' && mimeType !== 'image/jpeg' && mimeType !== 'image/webp' && mimeType !== 'image/gif') {
      await response.body?.cancel()
      throw invalid()
    }
    const bytes = await this.readBytes(response, 5 * 1024 * 1024)
    await assertCurrentSession()
    const stored: import('../types.js').ArkmeImageBytes = { data: bytes, bytes: bytes.length, mediaType: mimeType }
    await this.runtime.stateStore.writeAvatarCache?.(session.userId, cacheKey, stored).catch(() => undefined)
    void this.recordTeamAvatarValidator(session.userId, cacheKey, {
      validatedAt: Date.now(),
      ...(response.headers.get('etag')?.trim() ? { etag: response.headers.get('etag')!.trim() } : {}),
      ...(response.headers.get('last-modified')?.trim() ? { lastModified: response.headers.get('last-modified')!.trim() } : {}),
    })
    void createAvatarThumbnail(stored).then(thumb => {
      if (thumb) void this.runtime.stateStore.writeAvatarCache?.(session.userId, avatarThumbnailStorageKey(cacheKey), thumb).catch(() => undefined)
    }).catch(() => undefined)
    return { base64: bytes.toString('base64'), mimeType }
  }

  private async recordTeamAvatarManifest(actor: number, side: TeamSide, fresh: readonly TeamAvatarDescriptor[]): Promise<void> {
    if (!this.runtime.stateStore.teamAvatarManifest) return
    const scope = `${this.runtime.config.environment}:${actor}`
    const existing = await this.runtime.stateStore.teamAvatarManifest(scope, side).catch(() => [])
    const merged = new Map<string, TeamAvatarDescriptor>()
    for (const item of fresh) {
      if (item.ref && item.key) merged.set(item.key, item)
      if (merged.size >= TEAM_AVATAR_MANIFEST_LIMIT) break
    }
    for (const item of existing) {
      if (merged.size >= TEAM_AVATAR_MANIFEST_LIMIT) break
      if (item.ref && item.key && !merged.has(item.key)) merged.set(item.key, item)
    }
    await this.runtime.stateStore.teamAvatarManifest(scope, side, [...merged.values()])
  }

  private async loadTeamAvatarValidatorsIfNeeded(userId: number): Promise<void> {
    const scope = `${this.runtime.config.environment}:${userId}`
    if (this.teamAvatarValidatorScopesLoaded.has(scope)) return
    this.teamAvatarValidatorScopesLoaded.add(scope)
    const persisted = await this.runtime.stateStore.teamAvatarValidators?.(scope).catch(() => undefined)
    if (!persisted) return
    for (const [k, v] of Object.entries(persisted)) {
      if (!this.teamAvatarValidators.has(`${scope}:${k}`)) {
        this.teamAvatarValidators.set(`${scope}:${k}`, v)
      }
    }
  }

  private async recordTeamAvatarValidator(userId: number, cacheKey: string, validator: { validatedAt: number; etag?: string; lastModified?: string }): Promise<void> {
    const scope = `${this.runtime.config.environment}:${userId}`
    await this.loadTeamAvatarValidatorsIfNeeded(userId)
    const scopedKey = `${scope}:${cacheKey}`
    this.teamAvatarValidators.delete(scopedKey)
    this.teamAvatarValidators.set(scopedKey, validator)
    while (this.teamAvatarValidators.size > 512) {
      const oldest = this.teamAvatarValidators.keys().next().value
      if (oldest === undefined) break
      this.teamAvatarValidators.delete(oldest)
    }
    if (!this.runtime.stateStore.teamAvatarValidators) return
    const prefix = `${scope}:`
    const payload: Record<string, { validatedAt: number; etag?: string; lastModified?: string }> = {}
    for (const [k, v] of this.teamAvatarValidators) {
      if (k.startsWith(prefix)) payload[k.slice(prefix.length)] = v
    }
    await this.runtime.stateStore.teamAvatarValidators(scope, payload).catch(() => undefined)
  }

  private maybeRevalidateTeamAvatarInBackground(
    session: ArkmeSessionCredentials,
    cacheKey: string,
    url: URL,
    fallbackTimestamp: number,
  ): void {
    const scope = `${this.runtime.config.environment}:${session.userId}`
    const flightKey = `${scope}:${cacheKey}`
    if (this.teamAvatarRevalidations.has(flightKey) || this.teamAvatarRevalidations.size >= 32) return
    const revalidateMs = avatarBackgroundRevalidateIntervalMs(url)
    const task = (async () => {
      await this.loadTeamAvatarValidatorsIfNeeded(session.userId)
      const validator = this.teamAvatarValidators.get(flightKey)
      const lastValidated = validator?.validatedAt ?? fallbackTimestamp
      if (Date.now() - lastValidated < revalidateMs) return
      const headers: Record<string, string> = {}
      if (validator?.etag) headers['If-None-Match'] = validator.etag
      if (validator?.lastModified) headers['If-Modified-Since'] = validator.lastModified
      const response = await fetchWithRuntimePool(this.runtime, 'background', url, {
        redirect: 'error',
        headers,
        retryOnStaleSocket: true,
        backgroundPriority: 'bulk',
        signal: AbortSignal.timeout(15_000),
      })
      const current = await this.runtime.accountScopedSession()
      if (!current || current.userId !== session.userId || current.refreshToken !== session.refreshToken) {
        await response.body?.cancel().catch(() => undefined)
        return
      }
      if (response.status === 304) {
        await response.body?.cancel().catch(() => undefined)
        await this.recordTeamAvatarValidator(session.userId, cacheKey, {
          validatedAt: Date.now(),
          ...(response.headers.get('etag')?.trim() || validator?.etag ? { etag: (response.headers.get('etag')?.trim() || validator?.etag)! } : {}),
          ...(response.headers.get('last-modified')?.trim() || validator?.lastModified ? { lastModified: (response.headers.get('last-modified')?.trim() || validator?.lastModified)! } : {}),
        })
        return
      }
      if (!response.ok) {
        await response.body?.cancel().catch(() => undefined)
        return
      }
      const mimeType = response.headers.get('content-type')?.split(';')[0] ?? ''
      if (mimeType !== 'image/png' && mimeType !== 'image/jpeg' && mimeType !== 'image/webp' && mimeType !== 'image/gif') {
        await response.body?.cancel().catch(() => undefined)
        return
      }
      const bytes = await this.readBytes(response, 5 * 1024 * 1024)
      const stillCurrent = await this.runtime.accountScopedSession()
      if (!stillCurrent || stillCurrent.userId !== session.userId || stillCurrent.refreshToken !== session.refreshToken) return
      const stored: import('../types.js').ArkmeImageBytes = { data: bytes, bytes: bytes.length, mediaType: mimeType }
      await this.runtime.stateStore.writeAvatarCache?.(session.userId, cacheKey, stored).catch(() => undefined)
      const thumb = await createAvatarThumbnail(stored).catch(() => undefined)
      if (thumb) {
        await this.runtime.stateStore.writeAvatarCache?.(session.userId, avatarThumbnailStorageKey(cacheKey), thumb).catch(() => undefined)
      }
      await this.recordTeamAvatarValidator(session.userId, cacheKey, {
        validatedAt: Date.now(),
        ...(response.headers.get('etag')?.trim() ? { etag: response.headers.get('etag')!.trim() } : {}),
        ...(response.headers.get('last-modified')?.trim() ? { lastModified: response.headers.get('last-modified')!.trim() } : {}),
      })
    })().catch(() => undefined).finally(() => {
      this.teamAvatarRevalidations.delete(flightKey)
    })
    this.teamAvatarRevalidations.set(flightKey, task)
  }

  private async readLocalTeamReceiptCache(
    actor: number,
    conversationUid: string,
    side: TeamSide,
    messageUids?: readonly string[],
  ): Promise<import('../team-app-contract.js').TeamLocalReceiptCache | undefined> {
    const cache = this.runtime.stateStore.readReceipts
    if (!cache) return undefined
    const snapshot = cache.readTeamReceipts(this.runtime.config.environment, actor, conversationUid, side, messageUids)
    if (!snapshot.meta && snapshot.items.length === 0) return undefined
    const items = await Promise.all(snapshot.items.map(async item => ({
      key: await this.key(item.messageUid, actor),
      ...(typeof item.teamRead === 'boolean' ? { teamRead: item.teamRead } : {}),
      ...(side === 'team' ? {
        ...(item.summary ? { summary: item.summary } : {}),
        ...(typeof item.visitorRead === 'boolean' ? { visitorRead: item.visitorRead } : {}),
      } : {}),
    })))
    return {
      teamSeenSeq: snapshot.meta?.teamSeenSeq ?? 0,
      visitorReadSeq: snapshot.meta?.visitorReadSeq ?? 0,
      revision: snapshot.meta?.revision ?? 0,
      items,
    }
  }

  /**
   * Reads cached team manifest avatar thumbnails for synchronous startup bootstrap hydration.
   * Never triggers network I/O; strictly bounded by byte budget and account session verification.
   */
  async readCachedBootstrapAvatars(
    session: ArkmeSessionCredentials,
    signal?: AbortSignal,
    maxBytes = 512 * 1024,
  ): Promise<Record<string, import('../types.js').ArkmeImagePayload>> {
    const scope = `${this.runtime.config.environment}:${session.userId}`
    const readManifest = (side: TeamSide) => this.runtime.stateStore.teamAvatarManifest?.(scope, side).catch(() => []) ?? []
    const [team, external] = await Promise.all([readManifest('team'), readManifest('external')])
    const descriptors = [...new Map([...team, ...external].map(item => [item.key, item])).values()]
    const out: Record<string, import('../types.js').ArkmeImagePayload> = {}
    let usedBytes = 0
    for (const item of descriptors) {
      signal?.throwIfAborted()
      const hit = await this.image({ imageRef: item.ref, cacheOnly: true, thumbnail: true }, session, signal).catch(() => undefined)
      if (!hit || hit.imageKey !== item.key) continue
      const approxBytes = Math.ceil((hit.base64.length * 3) / 4)
      if (usedBytes + approxBytes > maxBytes) continue
      out[item.key] = {
        mediaType: hit.mimeType as import('../types.js').ArkmeImageMediaType,
        bytes: approxBytes,
        dataBase64: hit.base64,
      }
      usedBytes += approxBytes
    }
    return out
  }

  /**
   * Bounded conversation-name search across authorized team workspace groups.
   * Uses one workspace/folders/query call to find title matches, then hydrates
   * only matched teams via team-group/directory (capped to prevent fan-out).
   */
  async searchWorkspaceGroupSources(
    normalizedKeyword: string,
    signal?: AbortSignal,
  ): Promise<Array<{ sourceUid: string; title: string; targetSource: import('../types.js').ArkmeSourceItem; isOwnerTeam?: boolean; teamName?: string }>> {
    const keyword = normalizedKeyword.trim().normalize('NFKC').toLocaleLowerCase()
    if (!keyword || !this.contacts?.chatDirectorySourceKey) return []
    const session = await this.runtime.requireSession()
    const actor = session.userId
    const rawFolders = await this.runtime.authenticatedTeamPost<Record<string, unknown>>(
      '/api/v1/team/workspace/folders/query',
      {},
      session,
      signal,
      true,
    )
    if (!Array.isArray(rawFolders.items)) return []
    const MAX_MATCHED_TEAMS = 5
    const MAX_MATCHED_GROUPS = 20
    const matchedByTeam = new Map<string, { teamName: string; matches: Map<string, { title: string; isOwnerTeam: boolean }> }>()
    for (const row of list(rawFolders.items)) {
      const teamId = String(recordOwnerId(row.team_id))
      if (!/^[1-9][0-9]*$/.test(teamId)) continue
      const channelObj = obj(row.channel)
      const teamName = str(channelObj.name).trim()
      for (const item of list(row.groups)) {
        const groupUid = str(item.chat_session_uid).trim()
        const title = str(item.title).trim()
        if (!groupUid || !title) continue
        if (!title.normalize('NFKC').toLocaleLowerCase().includes(keyword)) continue
        const ownerKind = item.owner_kind === 'team' || item.owner_kind === 'user' ? item.owner_kind : undefined
        const ownerTeamId = str(item.owner_team_id).trim()
        const membershipRole = item.membership_role === 'owner' || item.membership_role === 'member' ? item.membership_role : undefined
        const isOwnerTeam = membershipRole === 'owner' || (ownerKind === 'team' && ownerTeamId === teamId)
        let bucket = matchedByTeam.get(teamId)
        if (!bucket) {
          if (matchedByTeam.size >= MAX_MATCHED_TEAMS) continue
          bucket = { teamName, matches: new Map() }
          matchedByTeam.set(teamId, bucket)
        }
        bucket.matches.set(groupUid, { title, isOwnerTeam })
      }
    }
    if (matchedByTeam.size === 0) return []
    const out: Array<{ sourceUid: string; title: string; targetSource: import('../types.js').ArkmeSourceItem; isOwnerTeam?: boolean; teamName?: string }> = []
    for (const [teamId, bucket] of matchedByTeam) {
      if (out.length >= MAX_MATCHED_GROUPS) break
      signal?.throwIfAborted()
      try {
        const rawDir = await this.runtime.authenticatedChatPost<Record<string, unknown>>(
          '/api/v1/chats/team-group/directory',
          { team_id: teamId, after: '', limit: 100 },
          session,
          signal,
          { lane: 'interactive-read', bypassCache: true },
        )
        for (const rawGroup of list(rawDir.items)) {
          if (out.length >= MAX_MATCHED_GROUPS) break
          const groupUid = str(rawGroup.chat_session_uid).trim()
          const match = bucket.matches.get(groupUid)
          if (!match) continue
          const targetSource = await this.groupSource(rawGroup, actor, teamId)
          out.push({
            sourceUid: groupUid,
            title: match.title || targetSource.displayName,
            targetSource,
            isOwnerTeam: match.isOwnerTeam,
            ...(bucket.teamName ? { teamName: bucket.teamName } : {}),
          })
        }
      } catch {
        // Best-effort team group search; never block personal conversation search.
      }
    }
    return out
  }

  /**
   * Resolves a team-delegated group chat source for an active team member given
   * a verified (teamId, chatSessionUid) pair from `queryCommonGroups`.
   */
  async resolveDelegatedTeamGroupSource(
    teamId: string,
    chatSessionUid: string,
    signal?: AbortSignal,
  ): Promise<import('../types.js').ArkmeSourceItem | undefined> {
    const cleanTeamId = teamId.trim()
    const cleanGroupUid = chatSessionUid.trim()
    if (!/^[1-9][0-9]*$/.test(cleanTeamId) || !cleanGroupUid) return undefined
    const session = await this.runtime.requireSession()
    const actor = session.userId
    let after = ''
    let truncated = false
    const maxPages = 10
    for (let page = 0; page < maxPages; page += 1) {
      signal?.throwIfAborted()
      const rawDir = await this.runtime.authenticatedChatPost<Record<string, unknown>>(
        '/api/v1/chats/team-group/directory',
        { team_id: cleanTeamId, after, limit: 100 },
        session,
        signal,
        { lane: 'interactive-read', bypassCache: true },
      )
      const items = list(rawDir.items)
      for (const rawGroup of items) {
        if (str(rawGroup.chat_session_uid).trim() === cleanGroupUid) {
          return await this.groupSource(rawGroup, actor, cleanTeamId)
        }
      }
      const nextAfter = str(rawDir.next_after).trim()
      if (rawDir.has_more !== true || !nextAfter || nextAfter === after) {
        truncated = false
        break
      }
      after = nextAfter
      if (page === maxPages - 1) {
        truncated = true
      }
    }
    if (truncated) {
      throw new ArkmePluginError(
        'common-group-lookup-truncated',
        '团队群聊目录过多，暂未定位到目标群聊，请稍后重试',
        true,
        503,
      )
    }
    return undefined
  }
}
