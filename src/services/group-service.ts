// PARITY_SPEC: docs/feature-parity/team-group-owner.md (跨端对齐必读：团队建群、能力驱动群设置与同归属转让默认转全历史)
import { patchChatPolicy } from './chat-policy.js'
import type { GroupGovernanceActingAs, GroupGovernanceCapabilities, GroupOwnerDisplay, GroupOwnerTransferInput, GroupOwnerTransferResult, InternalGroupConvertCandidatesResult, InternalGroupConvertResult, InternalGroupTeamSummary } from '../team-group-contract.js'
import { createHmac, randomUUID, timingSafeEqual } from 'node:crypto'
import type { ArkmeSessionCredentials } from '../keychain-store.js'
import type {
  ArkmeGroupCommandResult,
  ArkmeGroupMemberAddItemResult,
  ArkmeGroupMemberAddResult,
  ArkmeGroupMemberCandidate,
  ArkmeGroupMemberCandidateGroup,
  ArkmeGroupMemberCandidateList,
  ArkmeGroupInvitePreview,
  ArkmeGroupMemberItem,
  ArkmeGroupMemberList,
  ArkmeGroupMemberRole,
  ArkmeGroupMemberStatus,
  ArkmeGroupNotificationResult,
  ArkmeGroupProjectionResult,
  ArkmeGroupSettingsSnapshot,
  ArkmeSourceItem,
} from '../types.js'
import { ProfileService } from './profile-service.js'
import { resolveChatBundlePrivacyLocked } from '../message-preview.js'
import { SourceService, canPreserveChatPrivacyEpoch, type ArkmeSourceRefPayload } from './source-service.js'
import { ArkmePluginError, ServiceRuntime, objectValue, stringValue } from './service.js'
import { projectArkmeChatAttention } from '../chat-attention.js'

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i

function numberValue(value: unknown): number {
  return typeof value === 'number' && Number.isFinite(value) ? value : 0
}
function booleanValue(value: unknown): boolean { return value === true }
function listValue(value: unknown): unknown[] { return Array.isArray(value) ? value : [] }
function encodeOpaqueJson(value: unknown): string { return Buffer.from(JSON.stringify(value), 'utf8').toString('base64url') }
function decodeOpaqueJson(value: string): unknown { return JSON.parse(Buffer.from(value, 'base64url').toString('utf8')) }

interface GroupMemberCandidatePayload {
  version: 1
  userId: number
  groupChatSessionUid: string
  targetUserId: number
  displayName: string
  privateChatSessionUid?: string
  origin: 'private_chat' | 'group_chat'
}

export interface GroupInviteTextSender {
  sendPrivateText(
    sourceRef: string,
    chatSessionUid: string,
    text: string,
    recordUid: string,
    relationUid: string,
    session: ArkmeSessionCredentials,
    signal?: AbortSignal,
  ): Promise<void>
}

interface RawMemberCandidate {
  targetUserId: number
  displayName: string
  privateChatSessionUid?: string
  relation: 'contact' | 'stranger' | 'group'
  origin: 'private_chat' | 'group_chat'
}

function chatMemberRole(value: unknown): ArkmeGroupMemberRole {
  if (value === 'owner' || value === 1) return 'owner'
  if (value === 'admin' || value === 2) return 'admin'
  if (value === 'member' || value === 'participant' || value === 3) return 'member'
  return 'unknown'
}

function chatMemberStatus(value: unknown): ArkmeGroupMemberStatus {
  if (value === 'active' || value === 1) return 'active'
  if (value === 'left' || value === 2) return 'left'
  if (value === 'removed' || value === 3) return 'removed'
  return 'unknown'
}

function parseGroupOwnerDisplay(raw: unknown): GroupOwnerDisplay | undefined {
  if (!raw || typeof raw !== 'object') return undefined
  const obj = objectValue(raw)
  if (obj.kind !== 'team' && obj.kind !== 'user') return undefined
  const userId = numberValue(obj.user_id)
  const teamId = stringValue(obj.team_id).trim()
  const jotmoId = stringValue(obj.jotmo_id).trim()
  const avatarUrl = stringValue(obj.avatar_url).trim()
  return {
    kind: obj.kind,
    ...(userId > 0 ? { userId } : {}),
    ...(teamId !== '' ? { teamId } : {}),
    name: stringValue(obj.name).trim(),
    ...(jotmoId !== '' ? { jotmoId } : {}),
    ...(avatarUrl !== '' ? { avatarUrl } : {}),
  }
}

function parseGroupActingAs(raw: unknown): GroupGovernanceActingAs | undefined {
  if (!raw || typeof raw !== 'object') return undefined
  const obj = objectValue(raw)
  if (obj.kind !== 'team' && obj.kind !== 'personal') return undefined
  const teamId = stringValue(obj.team_id).trim()
  const teamName = stringValue(obj.team_name).trim()
  const teamJotmoId = stringValue(obj.team_jotmo_id).trim()
  const teamRole = numberValue(obj.team_role)
  const roleLabel = stringValue(obj.role_label).trim()
  return {
    kind: obj.kind,
    ...(teamId !== '' ? { teamId } : {}),
    ...(teamName !== '' ? { teamName } : {}),
    ...(teamJotmoId !== '' ? { teamJotmoId } : {}),
    ...(teamRole > 0 ? { teamRole } : {}),
    ...(roleLabel !== '' ? { roleLabel } : {}),
  }
}

function parseGroupCapabilities(raw: unknown): GroupGovernanceCapabilities | undefined {
  if (!raw || typeof raw !== 'object') return undefined
  const obj = objectValue(raw)
  if (typeof obj.can_rename !== 'boolean' && typeof obj.has_governance_access !== 'boolean') return undefined
  return {
    canViewConfig: obj.can_view_config === true,
    canEditConfig: obj.can_edit_config === true,
    canRename: obj.can_rename === true,
    canManageMembers: obj.can_manage_members === true,
    canManageTeams: obj.can_manage_teams === true,
    canManageApprovals: obj.can_manage_approvals === true,
    canManageAIPolishRules: obj.can_manage_ai_polish_rules === true,
    canManageAIPolishModel: obj.can_manage_ai_polish_model === true,
    canViewLeaveEvents: obj.can_view_leave_events === true,
    canWithdrawOthers: obj.can_withdraw_others === true,
    canTransferOwner: obj.can_transfer_owner === true,
    canDissolve: obj.can_dissolve === true,
    hasGovernanceAccess: obj.has_governance_access === true,
  }
}

function idStringValue(value: unknown): string {
  if (typeof value === 'number' && Number.isSafeInteger(value) && value > 0) return String(value)
  return stringValue(value).trim()
}

function parseInternalGroupTeamSummary(session: Record<string, unknown>): InternalGroupTeamSummary | undefined {
  const raw = session.internal_team && typeof session.internal_team === 'object' ? objectValue(session.internal_team) : undefined
  const teamId = idStringValue(raw?.team_id ?? session.internal_team_id)
  if (teamId === '') return undefined
  const name = stringValue(raw?.name ?? session.internal_team_name_snapshot).trim()
  const jotmoId = stringValue(raw?.jotmo_id ?? session.internal_team_jotmo_id_snapshot).trim()
  const avatarUrl = stringValue(raw?.avatar_url ?? session.internal_team_avatar_snapshot).trim()
  return {
    teamId,
    name,
    ...(jotmoId !== '' ? { jotmoId } : {}),
    ...(avatarUrl !== '' ? { avatarUrl } : {}),
  }
}

export class GroupService {
  constructor(
    private readonly runtime: ServiceRuntime,
    private readonly source: SourceService,
    private readonly profile: ProfileService,
    private readonly inviteSender?: GroupInviteTextSender,
    private readonly attentionInvalidated?: () => void,
    private readonly resolveTeamId?: (teamRef: string, actorUserId: number) => Promise<string>,
  ) {}

  private async openGroupSource(ref:string,session:ArkmeSessionCredentials):Promise<ArkmeSourceRefPayload> {
    const source=await this.source.openSourceRef(ref,session.userId)
    if(source.groupDelegation)await this.source.authorizeGroupDelegation(source,session)
    return source
  }

  async groupInvitePreview(sourceRef: string, signal?: AbortSignal): Promise<ArkmeGroupInvitePreview> {
    const session = await this.runtime.requireSession()
    const source = await this.openGroupSource(sourceRef, session)
    if (source.kind !== 'group_chat') throw new ArkmePluginError('group-source-invalid', '仅支持邀请群聊协作者', false)
    const data = await this.runtime.authenticatedChatPost<Record<string, unknown>>(
      '/api/v1/chats/governance/invite-preview', { chat_session_uid: source.ownerRef }, session, signal,
    )
    const preview = objectValue(data.preview)
    const inviteLink = stringValue(preview.invite_link).trim()
    if (inviteLink === '') throw new ArkmePluginError('group-invite-unavailable', '邀请链接生成失败，请重试', true)
    return {
      source: await this.source.sourceItem(source),
      title: stringValue(preview.title).trim() || source.displayName,
      inviterDisplayName: stringValue(preview.creator_display_name).trim() || 'Arkme',
      inviteLink,
      expireAtMillis: numberValue(preview.expire_at),
      mode: numberValue(preview.join_mode) === 2 ? 'approval_invite' : 'direct_add',
    }
  }

  async listGroupMemberCandidates(
    sourceRef: string,
    options: { query?: string; limit?: number; groupSourceRefs?: readonly string[]; signal?: AbortSignal } = {},
  ): Promise<ArkmeGroupMemberCandidateList> {
    const session = await this.runtime.requireSession()
    const source = await this.openGroupSource(sourceRef, session)
    if (source.kind !== 'group_chat') throw new ArkmePluginError('group-source-invalid', '仅支持向群聊添加成员', false)
    const limit = Math.min(50, Math.max(1, Math.trunc(options.limit ?? 20)))
    const query = options.query?.trim().toLocaleLowerCase() ?? ''
    const requestedGroupSourceRefs = [...new Set((options.groupSourceRefs ?? [])
      .map(value => value.trim()).filter(value => value !== ''))].slice(0, 20)
    const capturedEpoch = this.source.currentPrivacyEpoch?.(session.userId)
    const [membersData, directoryData, inviteData] = await Promise.all([
      this.runtime.authenticatedChatPost<Record<string, unknown>>(
        '/api/v1/chats/members/list', { chat_session_uid: source.ownerRef, active_only: true }, session, options.signal,
      ).catch(() => ({})),
      this.runtime.authenticatedChatPost<Record<string, unknown>>(
        '/api/v1/chats/list', { limit: 50 }, session, options.signal,
      ),
      this.runtime.authenticatedChatPost<Record<string, unknown>>(
        '/api/v1/chats/governance/invite-preview', { chat_session_uid: source.ownerRef }, session, options.signal,
      ).catch(() => ({})),
    ])
    const directoryBundles = listValue(directoryData.items)
    const privateBundles = directoryBundles.filter(raw => {
      const kind = numberValue(objectValue(objectValue(raw).session).session_kind)
      return kind === 1 || kind === 3
    })
    const privateTopicIds = privateBundles.map(raw => {
      const chatSession = objectValue(objectValue(raw).session)
      return numberValue(chatSession.shared_topic_id ?? chatSession.subject_id)
    }).filter(value => Number.isSafeInteger(value) && value > 0)
    const partnerData = privateTopicIds.length === 0 ? {} : await this.runtime.authenticatedSubjectPost<Record<string, unknown>>(
      '/api/v1/private/get-partner-info-v2', { rm_subject_ids: [...new Set(privateTopicIds)] }, session, options.signal,
    ).catch(() => ({}))
    const contactByTopicId = new Map<number, boolean>()
    for (const raw of listValue(partnerData.item_ls)) {
      const item = objectValue(raw)
      const topicId = numberValue(item.rm_subject_id ?? item.shared_topic_id)
      if (topicId > 0 && typeof item.is_contact === 'boolean') contactByTopicId.set(topicId, item.is_contact)
    }
    const existingMemberUserIds = new Set(listValue(objectValue(membersData).items).map(item => numberValue(objectValue(item).user_id)))
    const rawCandidates = new Map<number, RawMemberCandidate>()
    for (const raw of privateBundles) {
      const bundle = objectValue(raw)
      const chatSession = objectValue(bundle.session)
      if (numberValue(chatSession.session_kind) !== 1 && numberValue(chatSession.session_kind) !== 3) continue
      const counterpart = objectValue(bundle.private_counterpart)
      const supplement = objectValue(bundle.private_supplement)
      const targetUserId = numberValue(counterpart.user_id)
      const privateChatSessionUid = stringValue(chatSession.chat_session_uid).trim()
      const displayName = stringValue(
        supplement.remark ?? supplement.counterpart_name_snapshot ?? counterpart.display_name_snapshot
          ?? supplement.pending_name ?? counterpart.visible_phone,
      ).trim()
      const privateTopicId = numberValue(chatSession.shared_topic_id ?? chatSession.subject_id)
      const contactState = numberValue(supplement.contact_state)
      const relation = contactByTopicId.get(privateTopicId) === true || contactState === 1 || contactState === 3
        ? 'contact' as const : 'stranger' as const
      if (!Number.isSafeInteger(targetUserId) || targetUserId <= 0 || targetUserId === session.userId
        || privateChatSessionUid === '' || displayName === '' || (query !== '' && !displayName.toLocaleLowerCase().includes(query))) continue
      rawCandidates.set(targetUserId, { targetUserId, displayName, privateChatSessionUid, relation, origin: 'private_chat' })
    }
    const selected = [...rawCandidates.entries()].slice(0, limit)
    const sourceByGroupUid = new Map<string, ArkmeSourceItem>()
    const groupSessionUidByIndex = new Map<number, string>()
    const groups: ArkmeSourceItem[] = []
    for (const raw of directoryBundles) {
      const bundle = objectValue(raw)
      const chatSession = objectValue(bundle.session)
      if (numberValue(chatSession.session_kind) !== 2) continue
      const groupSessionUid = stringValue(chatSession.chat_session_uid).trim()
      if (groupSessionUid === '' || groupSessionUid === source.ownerRef) continue
      const displayName = stringValue(chatSession.title ?? chatSession.subject_title ?? objectValue(bundle.participant_summary).display_name).trim()
      const groupItem: ArkmeSourceItem = {
        sourceRef: await this.source.sealSourceRef(session.userId, 'group_chat', groupSessionUid, displayName || '群聊'),
        sourceKey: await this.source.chatDirectorySourceKey(session.userId, groupSessionUid),
        kind: 'group_chat', displayName: displayName || '群聊', activeAtMillis: numberValue(chatSession.updated_at), unreadCount: 0,
      }
      const groupIndex = groups.push(groupItem) - 1
      groupSessionUidByIndex.set(groupIndex, groupSessionUid)
      sourceByGroupUid.set(groupSessionUid, groupItem)
      this.source.setChatSource(session.userId, groupSessionUid, groupItem, capturedEpoch)
    }
    try {
      await this.source.hydrateSourceAvatars(groups, new Map(), groupSessionUidByIndex, session, options.signal)
    } catch {
      // Group rows stay usable if avatar decoration is temporarily unavailable.
    }
    const requestedGroupSources: ArkmeSourceRefPayload[] = []
    for (const groupSourceRef of requestedGroupSourceRefs) {
      const groupSource = await this.openGroupSource(groupSourceRef, session)
      if (groupSource.kind !== 'group_chat' || groupSource.ownerRef === source.ownerRef) continue
      requestedGroupSources.push(groupSource)
    }
    const groupRawByUid = new Map<string, { group: ArkmeSourceItem; raws: RawMemberCandidate[]; total: number; error?: string }>()
    const groupTargetUserIds = new Set<number>()
    for (const groupSource of requestedGroupSources) {
      const group = sourceByGroupUid.get(groupSource.ownerRef) ?? await this.source.sourceItem(groupSource)
      try {
        const groupMembersData = await this.runtime.authenticatedChatPost<Record<string, unknown>>(
          '/api/v1/chats/members/list',
          { chat_session_uid: groupSource.ownerRef, active_only: true },
          session,
          options.signal,
        )
        const raws: RawMemberCandidate[] = []
        const seenUserIds = new Set<number>()
        for (const rawMember of listValue(groupMembersData.items)) {
          const member = objectValue(rawMember)
          const targetUserId = numberValue(member.user_id)
          if (!Number.isSafeInteger(targetUserId) || targetUserId <= 0 || targetUserId === session.userId || seenUserIds.has(targetUserId)) continue
          if (chatMemberStatus(member.status) !== 'active') continue
          const privateCandidate = rawCandidates.get(targetUserId)
          if (privateCandidate !== undefined) {
            if (query === '' || privateCandidate.displayName.toLocaleLowerCase().includes(query)) {
              raws.push(privateCandidate)
              groupTargetUserIds.add(targetUserId)
              seenUserIds.add(targetUserId)
            }
            continue
          }
          const profileName = stringValue(member.profile_display_name).trim()
          const displayName = [
            stringValue(member.remark).trim(),
            stringValue(member.display_name_snapshot).trim(),
            profileName === `用户 ${String(targetUserId)}` ? '' : profileName,
            stringValue(objectValue(member.user_info).nick_name).trim(),
            String(targetUserId),
          ].find(value => value !== '' && value !== '成员' && value !== '群成员') ?? '群成员'
          if (query !== '' && !displayName.toLocaleLowerCase().includes(query)) continue
          raws.push({ targetUserId, displayName, relation: 'group', origin: 'group_chat' })
          groupTargetUserIds.add(targetUserId)
          seenUserIds.add(targetUserId)
        }
        groupRawByUid.set(groupSource.ownerRef, { group, raws: raws.slice(0, limit), total: raws.length })
      } catch (error) {
        groupRawByUid.set(groupSource.ownerRef, {
          group, raws: [], total: 0,
          error: error instanceof Error && error.message.trim() !== '' ? error.message : '群成员加载失败，请重试',
        })
      }
    }
    const profiles = await this.profile.publicProfileSummariesByUserIds(
      [...new Set([...selected.map(([userId]) => userId), ...groupTargetUserIds])],
      session,
      options.signal,
    ).catch(() => new Map())
    const preview = objectValue(objectValue(inviteData).preview)
    const approvalRequired = numberValue(preview.join_mode) === 2
    const candidateItem = async (targetUserId: number, candidate: RawMemberCandidate): Promise<ArkmeGroupMemberCandidate> => {
      const alreadyMember = existingMemberUserIds.has(targetUserId)
      const cannotInvite = approvalRequired && candidate.privateChatSessionUid === undefined
      return {
        candidateRef: await this.sealCandidateRef({
          version: 1, userId: session.userId, groupChatSessionUid: source.ownerRef, targetUserId, origin: candidate.origin,
          displayName: candidate.displayName, ...(candidate.privateChatSessionUid === undefined ? {} : { privateChatSessionUid: candidate.privateChatSessionUid }),
        }),
        displayName: candidate.displayName,
        ...(profiles.get(targetUserId)?.avatarUrl === undefined
          ? {} : { avatarRef: await this.profile.sealProfileImageRef(session.userId, targetUserId) }),
        origin: candidate.origin,
        relation: candidate.relation,
        ...(alreadyMember ? { disabled: true, alreadyMember: true } : {}),
        ...(!alreadyMember && cannotInvite ? { disabled: true, statusText: '无法邀请' } : {}),
      }
    }
    const items: ArkmeGroupMemberCandidate[] = await Promise.all(selected.map(async ([targetUserId, candidate]) => candidateItem(targetUserId, candidate)))
    const groupCandidates: ArkmeGroupMemberCandidateGroup[] = await Promise.all([...groupRawByUid.values()].map(async value => ({
      group: value.group,
      items: await Promise.all(value.raws.map(raw => candidateItem(raw.targetUserId, raw))),
      total: value.total,
      ...(value.error === undefined ? {} : { error: value.error }),
    })))
    return {
      source: await this.source.sourceItem(source), items, total: rawCandidates.size,
      hasMore: rawCandidates.size > items.length,
      mode: numberValue(preview.join_mode) === 2 ? 'approval_invite' : 'direct_add', groups, groupCandidates,
      contactCount: [...rawCandidates.values()].filter(item => item.relation === 'contact').length,
      strangerCount: [...rawCandidates.values()].filter(item => item.relation === 'stranger').length,
    }
  }

  async addGroupMembers(
    sourceRef: string,
    candidateRefs: readonly string[],
    signal?: AbortSignal,
  ): Promise<ArkmeGroupMemberAddResult> {
    const session = await this.runtime.requireSession()
    const source = await this.openGroupSource(sourceRef, session)
    if (source.kind !== 'group_chat') throw new ArkmePluginError('group-source-invalid', '仅支持向群聊添加成员', false)
    const refs = candidateRefs.map(value => value.trim())
    if (refs.length === 0 || refs.length > 20 || refs.some(value => value === '') || new Set(refs).size !== refs.length) {
      throw new ArkmePluginError('group-member-candidates-invalid', '请选择 1-20 个不重复的成员候选项', false)
    }
    const inviteData = await this.runtime.authenticatedChatPost<Record<string, unknown>>(
      '/api/v1/chats/governance/invite-preview', { chat_session_uid: source.ownerRef }, session, signal,
    )
    const preview = objectValue(objectValue(inviteData).preview)
    const approvalRequired = numberValue(preview.join_mode) === 2
    const inviteLink = stringValue(preview.invite_link).trim()
    const results: ArkmeGroupMemberAddItemResult[] = []
    for (const candidateRef of refs) {
      let candidate: GroupMemberCandidatePayload | undefined
      try {
        candidate = await this.openCandidateRef(candidateRef, session.userId, source.ownerRef)
        if (approvalRequired) {
          if (candidate.privateChatSessionUid === undefined) throw new ArkmePluginError('group-candidate-invite-unavailable', '该对象暂时无法发送群聊邀请', false)
          if (this.inviteSender === undefined || inviteLink === '') throw new ArkmePluginError('group-invite-unavailable', '该群需要发送邀请，但邀请链接暂不可用', true)
          const privateSourceRef = await this.source.sealSourceRef(
            session.userId, 'private_chat', candidate.privateChatSessionUid, candidate.displayName,
          )
          await this.inviteSender.sendPrivateText(
            privateSourceRef, candidate.privateChatSessionUid,
            `邀请你加入群聊“${source.displayName}”：${inviteLink}`,
            `chat_record_${randomUUID()}`, `chat_rel_${randomUUID()}`, session, signal,
          )
          results.push({ candidateRef, displayName: candidate.displayName, status: 'invite_sent' })
          continue
        }
        const data = await this.runtime.authenticatedChatPost<Record<string, unknown>>(
          '/api/v1/chats/members/add',
          {
            chat_session_uid: source.ownerRef, target_user_id: candidate.targetUserId,
            join_at: Date.now(), display_name_snapshot: candidate.displayName,
            extra: { source: 'dsh_arkme_candidate' },
          },
          session, signal,
        )
        this.runtime.invalidateMemberCache?.()
        const outcome = stringValue(objectValue(data.item).outcome)
        results.push({
          candidateRef, displayName: candidate.displayName,
          status: outcome === 'idempotent_hit' ? 'already_member' : outcome === 'updated' ? 'reactivated' : 'added',
        })
      } catch (error) {
        results.push({
          candidateRef, displayName: candidate?.displayName ?? '成员', status: 'failed',
          error: error instanceof Error && error.message.trim() !== '' ? error.message : '添加成员失败',
        })
      }
    }
    return {
      source: await this.source.sourceItem(source), results,
      succeededCount: results.filter(item => item.status !== 'failed').length,
      failedCount: results.filter(item => item.status === 'failed').length,
    }
  }

  private async sealCandidateRef(payload: GroupMemberCandidatePayload): Promise<string> {
    const encoded = encodeOpaqueJson(payload)
    const signature = createHmac('sha256', await this.runtime.stateStore.uniqueCode()).update(encoded).digest('base64url')
    return `arkme-group-candidate-v1.${encoded}.${signature}`
  }

  private async openCandidateRef(
    candidateRef: string,
    expectedUserId: number,
    expectedGroupChatSessionUid: string,
  ): Promise<GroupMemberCandidatePayload> {
    const parts = candidateRef.split('.')
    if (parts.length !== 3 || parts[0] !== 'arkme-group-candidate-v1') throw new ArkmePluginError('group-candidate-ref-invalid', '群成员候选引用无效', false)
    const encoded = parts[1] ?? ''
    const supplied = Buffer.from(parts[2] ?? '', 'base64url')
    const expected = createHmac('sha256', await this.runtime.stateStore.uniqueCode()).update(encoded).digest()
    if (supplied.length !== expected.length || !timingSafeEqual(supplied, expected)) throw new ArkmePluginError('group-candidate-ref-invalid', '群成员候选引用无效', false)
    let raw: Record<string, unknown>
    try { raw = objectValue(decodeOpaqueJson(encoded)) }
    catch (error) { throw new ArkmePluginError('group-candidate-ref-invalid', '群成员候选引用无效', false, 400, { cause: error }) }
    const result: GroupMemberCandidatePayload = {
      version: 1, userId: numberValue(raw.userId), groupChatSessionUid: stringValue(raw.groupChatSessionUid).trim(),
      targetUserId: numberValue(raw.targetUserId),
      displayName: stringValue(raw.displayName).trim(),
      ...(stringValue(raw.privateChatSessionUid).trim() === '' ? {} : { privateChatSessionUid: stringValue(raw.privateChatSessionUid).trim() }),
      origin: raw.origin === 'group_chat' ? 'group_chat' : 'private_chat',
    }
    if (raw.version !== 1 || result.userId !== expectedUserId || result.groupChatSessionUid !== expectedGroupChatSessionUid
      || !Number.isSafeInteger(result.targetUserId)
      || result.targetUserId <= 0 || result.targetUserId === expectedUserId || result.displayName === '') {
      throw new ArkmePluginError('group-candidate-ref-invalid', '群成员候选引用与当前账号不匹配', false, 403)
    }
    return result
  }

  async createGroup(
    title: string,
    clientMutationId: string,
    options: { signal?: AbortSignal; isPublic?: boolean; introduction?: string; accountScope?: string; memberUserIds?: readonly number[]; ownerTeamRef?: string; internalTeamRef?: string } = {},
  ): Promise<ArkmeSourceItem> {
    const normalizedTitle = title.trim()
    if (normalizedTitle === '' || Array.from(normalizedTitle).length > 80) {
      throw new ArkmePluginError('group-title-invalid', '群聊名称需为 1-80 个字符', false)
    }
    if (!UUID.test(clientMutationId)) {
      throw new ArkmePluginError('client-mutation-id-invalid', '群聊操作标识无效', false)
    }
    const session = await this.runtime.requireSession()
    const memberUserIds = [...new Set(options.memberUserIds ?? [])]
    if (memberUserIds.length > 99 || memberUserIds.some(id => !Number.isSafeInteger(id) || id <= 0 || id === session.userId)) throw new ArkmePluginError('group-members-invalid', '群成员无效，请重新选择', false, 400)
    if (options.accountScope !== undefined && options.accountScope !== `${this.runtime.config.environment}:${session.userId}`) throw new ArkmePluginError('group-create-account-changed', '账号已切换，请重新打开创建群聊', false, 409)
    if (Array.from(options.introduction ?? '').length > 500) throw new ArkmePluginError('group-introduction-invalid', '群介绍最多 500 个字符', false, 400)
    const hasOwnerTeam = options.ownerTeamRef !== undefined && options.ownerTeamRef.trim() !== ''
    const hasInternalTeam = options.internalTeamRef !== undefined && options.internalTeamRef.trim() !== ''
    if (hasOwnerTeam && hasInternalTeam) {
      throw new ArkmePluginError('group-create-conflict', '团队内部群与团队对外群不可同时指定', false, 400)
    }
    let ownerTeamId: string | undefined
    let internalTeamId: string | undefined
    if (hasOwnerTeam) {
      if (!this.resolveTeamId) throw new ArkmePluginError('group-owner-team-unavailable', '当前环境不支持以团队身份建群', false, 501)
      ownerTeamId = await this.resolveTeamId(options.ownerTeamRef!.trim(), session.userId)
    }
    if (hasInternalTeam) {
      if (!this.resolveTeamId) throw new ArkmePluginError('group-internal-team-unavailable', '当前环境不支持创建团队内部群', false, 501)
      internalTeamId = await this.resolveTeamId(options.internalTeamRef!.trim(), session.userId)
    }
    let data: Record<string, unknown>
    try {
      data = await this.runtime.authenticatedChatPost<Record<string, unknown>>(
        '/api/v1/chats/create-group',
        {
          chat_session_uid: clientMutationId,
          title: normalizedTitle,
          ...(internalTeamId ? { internal_team_id: internalTeamId, is_public: false } : {}),
          ...(ownerTeamId ? { owner_kind: 'team', owner_team_id: ownerTeamId } : {}),
          ...(!internalTeamId && options.isPublic !== undefined ? { is_public: options.isPublic } : {}),
          ...(options.introduction === undefined ? {} : { introduction: options.introduction.trim() }),
          member_user_ids: memberUserIds,
          create_at: Date.now(),
        },
        session,
        options.signal,
      )
    } catch (error) {
      if (error instanceof ArkmePluginError && ['arkme-network-error', 'arkme-timeout'].includes(error.code)) {
        throw new ArkmePluginError(
          'group-create-outcome-unknown',
          '群聊创建结果未知，请刷新会话列表确认；不会自动重试',
          false,
          409,
          { cause: error },
        )
      }
      throw error
    }
    if (options.accountScope !== undefined) {
      const current = await this.runtime.requireSession()
      if (options.accountScope !== `${this.runtime.config.environment}:${current.userId}`) throw new ArkmePluginError('group-create-account-changed', '账号已切换，请刷新后确认创建结果', false, 409)
    }
    const rawAccessRef = stringValue(data.access_ref).trim()
    const rawDelegation = data.delegation && typeof data.delegation === 'object' ? objectValue(data.delegation) : undefined
    let source: ArkmeSourceItem
    if (ownerTeamId && rawAccessRef && rawDelegation) {
      const ownerDisplay = parseGroupOwnerDisplay(data.owner_display)
      source = await this.source.sourceItem({
        version: 1,
        userId: session.userId,
        kind: 'group_chat',
        ownerRef: clientMutationId,
        displayName: normalizedTitle,
        groupDelegation: {
          accessRef: rawAccessRef,
          teamId: ownerTeamId,
          membershipKind: 'owner',
          membershipRevision: Math.max(1, numberValue(rawDelegation.revision)),
          groupMembershipUid: stringValue(rawDelegation.membership_uid).trim() || `team-owner-${clientMutationId}-${ownerTeamId}`,
          groupMembershipRevision: Math.max(1, numberValue(rawDelegation.revision)),
          visibleFromSeq: Math.max(1, numberValue(rawDelegation.visible_from_seq)),
          workspace: { ref: options.ownerTeamRef!.trim(), jotmoId: ownerDisplay?.jotmoId ?? '' },
        },
      })
    } else {
      source = await this.source.chatSourceFromBundle(data, session, undefined, [])
      this.source.setChatSourceByKey(`${String(session.userId)}:${clientMutationId}`, source)
    }
    return source
  }

  async listGroupMembers(
    sourceRef: string,
    options: { activeOnly?: boolean; signal?: AbortSignal } = {},
  ): Promise<ArkmeGroupMemberList> {
    const session = await this.runtime.requireSession()
    const source = await this.openGroupSource(sourceRef, session)
    if (source.kind !== 'group_chat') {
      throw new ArkmePluginError('group-source-invalid', '仅支持查看群聊成员', false)
    }
    const capturedEpoch = this.source.currentPrivacyEpoch?.(session.userId)
    const data = await this.runtime.authenticatedChatPost<Record<string, unknown>>(
      '/api/v1/chats/members/list',
      { chat_session_uid: source.ownerRef, active_only: options.activeOnly !== false },
      session,
      options.signal,
    )
    const rawItems = listValue(data.items).map(objectValue)
    const userIds = rawItems
      .map(item => numberValue(item.user_id))
      .filter(userId => Number.isSafeInteger(userId) && userId > 0)
    const profiles = await this.profile.publicProfileSummariesByUserIds(userIds, session, options.signal).catch(() => new Map())
    const members: ArkmeGroupMemberItem[] = []
    for (const item of rawItems) {
      const userId = numberValue(item.user_id)
      if (!Number.isSafeInteger(userId) || userId <= 0) continue
      const profile = profiles.get(userId)
      const remarkName = stringValue(item.remark).trim()
      const memberName = stringValue(item.display_name_snapshot).trim()
      const profileDisplayName = profile?.displayName.trim() ?? ''
      const publicDisplayName = profileDisplayName === `用户 ${String(userId)}` ? '' : profileDisplayName
      const displayName = [remarkName, memberName, publicDisplayName]
        .find(value => value !== '' && value !== '成员' && value !== '群成员')
        ?? '群成员'
      const secondaryName = [memberName, publicDisplayName, remarkName]
        .find(value => value !== '' && value !== '成员' && value !== '群成员' && value !== displayName)
        ?? ''
      const role = chatMemberRole(item.role)
      const status = chatMemberStatus(item.status)
      members.push({
        userId,
        displayName,
        ...(memberName === '' ? {} : { memberName }),
        ...(secondaryName === '' ? {} : { secondaryName }),
        ...(profile?.avatarUrl === undefined ? {} : { avatarRef: await this.profile.sealProfileImageRef(session.userId, userId) }),
        role,
        status,
        isSelf: userId === session.userId,
        isOwner: role === 'owner',
        joinedAtMillis: numberValue(item.join_at),
        recordCount: Math.max(0, Math.trunc(numberValue(objectValue(item.extra).record_count))),
        mentionCount: Math.max(0, Math.trunc(numberValue(objectValue(item.extra).mention_count))),
      })
    }
    const roleRank = (role: ArkmeGroupMemberRole) => role === 'owner' ? 0 : role === 'admin' ? 1 : role === 'member' ? 2 : 3
    members.sort((left, right) => roleRank(left.role) - roleRank(right.role)
      || (right.status === 'active' ? 1 : 0) - (left.status === 'active' ? 1 : 0)
      || left.joinedAtMillis - right.joinedAtMillis
      || left.userId - right.userId)
    const self = members.find(item => item.isSelf)
    const resultSource = await this.source.sourceItem(source)
    this.source.setChatSourceByKey(source.groupDelegation?await this.source.sourceScopeKey(source):`${String(session.userId)}:${source.ownerRef}`, resultSource, capturedEpoch)
    return {
      source: resultSource,
      items: members,
      total: members.length,
      activeCount: members.filter(item => item.status === 'active').length,
      selfRole: self?.role ?? 'unknown',
      selfStatus: self?.status ?? 'unknown',
    }
  }

  async groupSettings(sourceRef: string, signal?: AbortSignal): Promise<ArkmeGroupSettingsSnapshot> {
    const session = await this.runtime.requireSession()
    const source = await this.openGroupSource(sourceRef, session)
    if (source.kind !== 'group_chat') {
      throw new ArkmePluginError('group-source-invalid', '仅支持查看群聊设置', false)
    }
    const data = await this.runtime.authenticatedChatPost<Record<string, unknown>>(
      '/api/v1/chats/detail',
      { chat_session_uid: source.ownerRef },
      session,
      signal,
      {
        lane: 'interactive-read',
        ...(source.groupDelegation ? { chatAccessRef: source.groupDelegation.accessRef, bypassCache: true, cacheMs: 0 } : {}),
      },
    )
    if(source.groupDelegation)await this.source.authorizeGroupDelegation(source,session,signal)
    const chatSession = objectValue(data.session)
    const currentMember = objectValue(data.current_member)
    const title = stringValue(chatSession.title).trim() || source.displayName
    const attention = projectArkmeChatAttention(
      objectValue(data.unread_snapshot).unread_count,
      data.current_policy,
    )
    const messageDnd = attention.isMuted
    const target: ArkmeGroupSettingsSnapshot['target'] = {
      sourceRef: source.groupDelegation?sourceRef:await this.source.sealSourceRef(session.userId, 'group_chat', source.ownerRef, title),
      sourceKey: source.groupDelegation?await this.source.sourceScopeKey(source):await this.source.chatDirectorySourceKey(session.userId, source.ownerRef),
      kind: 'group_chat',
      displayName: title,
    }
    const selfRole = chatMemberRole(currentMember.role)
    const selfStatus = chatMemberStatus(currentMember.status)
    const active = selfStatus === 'active'
    const ownerDisplay = parseGroupOwnerDisplay(data.owner_display)
    const actingAs = parseGroupActingAs(data.acting_as)
    const capabilities = parseGroupCapabilities(data.capabilities)
    const internalTeam = parseInternalGroupTeamSummary(chatSession)
    const isInternalGroup = internalTeam !== undefined
    const isDepartedSelfOnly = data.access_kind === 'departed_self_only'
    const hasDepartedSelfArchive = currentMember.has_departed_self_archive === true || isDepartedSelfOnly
    const teamCount = Math.max(0, Math.trunc(numberValue(data.team_count)))
    const canRename = isDepartedSelfOnly ? false : (capabilities ? capabilities.canRename : (active && selfRole === 'owner'))
    const canDissolve = isDepartedSelfOnly ? false : (capabilities ? capabilities.canDissolve : (active && selfRole === 'owner'))
    const canTransferOwner = isDepartedSelfOnly || isInternalGroup ? false : (capabilities ? capabilities.canTransferOwner : (active && selfRole === 'owner'))
    const canLeave = !isDepartedSelfOnly && active && (ownerDisplay?.kind === 'team' ? true : selfRole !== 'owner')
    return {
      target,
      selfRole,
      selfStatus,
      canRename,
      canDissolve,
      canLeave,
      ...(capabilities || ownerDisplay?.kind === 'team' || canTransferOwner || isInternalGroup || isDepartedSelfOnly ? { canTransferOwner } : {}),
      ...(ownerDisplay ? { ownerDisplay } : {}),
      ...(actingAs ? { actingAs } : {}),
      ...(capabilities ? { capabilities } : {}),
      ...(teamCount > 0 ? { teamCount } : {}),
      ...(internalTeam ? { internalTeam, isInternalGroup: true } : {}),
      ...(isDepartedSelfOnly ? { isDepartedSelfOnly: true } : {}),
      ...(hasDepartedSelfArchive ? { hasDepartedSelfArchive: true } : {}),
      messageDnd,
      chatNotificationPolicyUpdatedAtMillis: numberValue(objectValue(data.current_policy).update_at),
    }
  }

  private assertAccountScope(session: ArkmeSessionCredentials, accountScope?: string): void {
    if (accountScope !== undefined && accountScope !== `${this.runtime.config.environment}:${session.userId}`) {
      throw new ArkmePluginError('group-internal-account-changed', '账号已切换，请刷新后重试', false, 409)
    }
  }

  async listInternalGroupCandidates(
    sourceRef: string,
    signal?: AbortSignal,
    options: { accountScope?: string } = {},
  ): Promise<InternalGroupConvertCandidatesResult> {
    const session = await this.runtime.requireSession()
    this.assertAccountScope(session, options.accountScope)
    const source = await this.openGroupSource(sourceRef, session)
    if (source.kind !== 'group_chat') {
      throw new ArkmePluginError('group-source-invalid', '仅支持对群聊执行内部群转换检查', false)
    }
    if (source.groupDelegation) {
      throw new ArkmePluginError('group-internal-delegation-forbidden', '团队代理视图下不支持内部群双向转换，请切换为个人身份操作', false, 403)
    }
    const data = await this.runtime.authenticatedChatPost<Record<string, unknown>>(
      '/api/v1/chats/groups/internal/candidates',
      { chat_session_uid: source.ownerRef },
      session,
      signal,
    )
    const candidates = listValue(data.candidates).map(raw => {
      const item = objectValue(raw)
      return {
        teamId: idStringValue(item.team_id),
        name: stringValue(item.name).trim(),
        jotmoId: stringValue(item.jotmo_id).trim(),
        ...(stringValue(item.avatar_url).trim() !== '' ? { avatarUrl: stringValue(item.avatar_url).trim() } : {}),
        groupMemberCount: numberValue(item.group_member_count),
      }
    }).filter(item => item.teamId !== '')
    const reason = stringValue(data.reason).trim()
    return {
      chatSessionUid: stringValue(data.chat_session_uid).trim() || source.ownerRef,
      eligible: data.eligible === true,
      ...(reason !== '' ? { reason } : {}),
      groupMemberCount: numberValue(data.group_member_count),
      candidates,
    }
  }

  async bindInternalGroup(
    sourceRef: string,
    teamId: string,
    signal?: AbortSignal,
    options: { accountScope?: string } = {},
  ): Promise<InternalGroupConvertResult> {
    const session = await this.runtime.requireSession()
    this.assertAccountScope(session, options.accountScope)
    const source = await this.openGroupSource(sourceRef, session)
    if (source.kind !== 'group_chat') {
      throw new ArkmePluginError('group-source-invalid', '仅支持将群聊转为团队内部群', false)
    }
    if (source.groupDelegation) {
      throw new ArkmePluginError('group-internal-delegation-forbidden', '团队代理视图下不支持内部群双向转换，请切换为个人身份操作', false, 403)
    }
    const cleanTeamId = teamId.trim()
    if (!/^[1-9]\d*$/.test(cleanTeamId)) {
      throw new ArkmePluginError('group-internal-team-invalid', '目标团队无效', false, 400)
    }
    const data = await this.runtime.authenticatedChatPost<Record<string, unknown>>(
      '/api/v1/chats/groups/internal/bind',
      { chat_session_uid: source.ownerRef, team_id: cleanTeamId },
      session,
      signal,
    )
    this.source.invalidateSourceListCache(session.userId, 'root')
    const internalTeam = parseInternalGroupTeamSummary({ internal_team: data.internal_team, ...objectValue(data.session) })
    return {
      action: 'bind',
      ...(internalTeam ? { internalTeam } : {}),
      ...(numberValue(data.bound_at) > 0 ? { boundAt: numberValue(data.bound_at) } : {}),
      activeMemberCount: numberValue(data.active_member_count),
    }
  }

  async unbindInternalGroup(
    sourceRef: string,
    signal?: AbortSignal,
    options: { accountScope?: string } = {},
  ): Promise<InternalGroupConvertResult> {
    const session = await this.runtime.requireSession()
    this.assertAccountScope(session, options.accountScope)
    const source = await this.openGroupSource(sourceRef, session)
    if (source.kind !== 'group_chat') {
      throw new ArkmePluginError('group-source-invalid', '仅支持将团队内部群转为普通群', false)
    }
    if (source.groupDelegation) {
      throw new ArkmePluginError('group-internal-delegation-forbidden', '团队代理视图下不支持内部群双向转换，请切换为个人身份操作', false, 403)
    }
    const data = await this.runtime.authenticatedChatPost<Record<string, unknown>>(
      '/api/v1/chats/groups/internal/unbind',
      { chat_session_uid: source.ownerRef },
      session,
      signal,
    )
    this.source.invalidateSourceListCache(session.userId, 'root')
    return {
      action: 'unbind',
      activeMemberCount: numberValue(data.active_member_count),
    }
  }

  async setGroupMessageDnd(
    sourceRef: string,
    enabled: boolean,
    signal?: AbortSignal,
  ): Promise<ArkmeGroupNotificationResult> {
    const session = await this.runtime.requireSession()
    const source = await this.openGroupSource(sourceRef, session)
    if (source.kind !== 'group_chat') {
      throw new ArkmePluginError('group-source-invalid', '仅支持设置群聊消息免打扰', false)
    }
    const updated = await patchChatPolicy(this.runtime, session, source.ownerRef, { mute_state: enabled ? 2 : 1, notify_state: enabled ? 2 : 1 }, signal, source.groupDelegation?.accessRef)
    this.source.applyConfirmedChatPolicy(updated)
    this.attentionInvalidated?.()
    return {
      messageDnd: enabled,
      chatNotificationPolicyUpdatedAtMillis: updated.update_at,
    }
  }

  async renameGroup(sourceRef: string, title: string, signal?: AbortSignal): Promise<ArkmeGroupProjectionResult> {
    const session = await this.runtime.requireSession()
    const source = await this.openGroupSource(sourceRef, session)
    const normalizedTitle = title.trim()
    if (source.kind !== 'group_chat') {
      throw new ArkmePluginError('group-source-invalid', '仅支持重命名群聊', false)
    }
    if (normalizedTitle === '' || normalizedTitle.length > 80) {
      throw new ArkmePluginError('group-title-invalid', '群聊名称需为 1-80 个字符', false)
    }
    const data = await this.runtime.authenticatedChatPost<Record<string, unknown>>(
      '/api/v1/chats/rename',
      { chat_session_uid: source.ownerRef, title: normalizedTitle, update_at: Date.now() },
      session,
      signal,
      ...(source.groupDelegation ? [{ chatAccessRef: source.groupDelegation.accessRef, bypassCache: true }] as const : [] as const),
    )
    const cacheKey = `${String(session.userId)}:${source.ownerRef}`
    const previousCached = this.source.cachedChatSourceByKey(cacheKey)
    const nextSource = await this.source.chatSourceFromBundle(data, session, previousCached, [])
    try {
      await this.source.hydrateSourceAvatars([nextSource], new Map(), new Map([[0, source.ownerRef]]), session, signal)
    } catch {
      // Rename success is authoritative; avatar refresh is optional.
    }
    const currentBeforeWrite = this.source.cachedChatSourceByKey(cacheKey)
    this.source.setChatSourceByKey(cacheKey, nextSource)
    const preservePrivacyEpoch = canPreserveChatPrivacyEpoch(nextSource, currentBeforeWrite ?? previousCached, {
      explicitBundlePrivacyLocked: resolveChatBundlePrivacyLocked(data),
    }) && (previousCached === undefined || previousCached.privacyLocked === false)
    if (preservePrivacyEpoch) {
      this.source.invalidateSourceListCache(session.userId, 'root', { preservePrivacyEpoch: true })
    } else {
      this.source.invalidateSourceListCache(session.userId, 'root')
    }
    return { source: nextSource, status: 'ok' }
  }

  async leaveGroup(sourceRef: string, signal?: AbortSignal): Promise<ArkmeGroupCommandResult> {
    const session = await this.runtime.requireSession()
    const source = await this.openGroupSource(sourceRef, session)
    if (source.kind !== 'group_chat') {
      throw new ArkmePluginError('group-source-invalid', '仅支持退出群聊', false)
    }
    await this.runtime.authenticatedChatPost<Record<string, unknown>>(
      '/api/v1/chats/members/update',
      { chat_session_uid: source.ownerRef, target_user_id: session.userId, action: 1 },
      session,
      signal,
    )
    this.runtime.invalidateMemberCache?.()
    await this.runtime.stateStore.clearConversationMembers?.(session.userId, source.ownerRef).catch(() => undefined)
    this.source.invalidateSourceListCache(session.userId, 'root')
    return { status: 'ok' }
  }

  async dissolveGroup(sourceRef: string, signal?: AbortSignal): Promise<ArkmeGroupCommandResult> {
    const session = await this.runtime.requireSession()
    const source = await this.openGroupSource(sourceRef, session)
    if (source.kind !== 'group_chat') {
      throw new ArkmePluginError('group-source-invalid', '仅支持解散群聊', false)
    }
    await this.runtime.authenticatedChatPost<Record<string, unknown>>(
      '/api/v1/chats/dissolve',
      { chat_session_uid: source.ownerRef, update_at: Date.now() },
      session,
      signal,
      {
        preserveHttpError: true,
        ...(source.groupDelegation ? { chatAccessRef: source.groupDelegation.accessRef, bypassCache: true } : {}),
      },
    )
    this.runtime.invalidateMemberCache?.()
    await this.runtime.stateStore.clearConversationMembers?.(session.userId, source.ownerRef).catch(() => undefined)
    this.source.invalidateSourceListCache(session.userId, 'root')
    return { status: 'ok' }
  }

  async transferGroupOwner(
    sourceRef: string,
    input: GroupOwnerTransferInput,
    signal?: AbortSignal,
  ): Promise<GroupOwnerTransferResult> {
    const session = await this.runtime.requireSession()
    const source = await this.openGroupSource(sourceRef, session)
    if (source.kind !== 'group_chat') {
      throw new ArkmePluginError('group-source-invalid', '仅支持群聊转让群主', false)
    }
    if (input.targetOwnerKind !== 'team' && input.targetOwnerKind !== 'user') {
      throw new ArkmePluginError('group-transfer-invalid', '目标群主类型无效', false, 400)
    }
    let targetTeamId: string | undefined
    if (input.targetOwnerKind === 'team') {
      if (!input.targetTeamRef?.trim() || !this.resolveTeamId) {
        throw new ArkmePluginError('group-transfer-invalid', '请选择要转入的团队', false, 400)
      }
      targetTeamId = await this.resolveTeamId(input.targetTeamRef.trim(), session.userId)
    }
    const shareHistoryWithTeam = input.shareHistoryWithTeam !== false
    const data = await this.runtime.authenticatedChatPost<Record<string, unknown>>(
      '/api/v1/chats/governance/owner/transfer',
      {
        chat_session_uid: source.ownerRef,
        target_owner_kind: input.targetOwnerKind,
        ...(targetTeamId ? { target_team_id: targetTeamId } : {}),
        share_history_with_team: shareHistoryWithTeam,
        keep_personal_membership: input.keepPersonalMember !== false,
        keep_team_membership: input.keepOldTeamMember !== false,
      },
      session,
      signal,
      ...(source.groupDelegation ? [{ chatAccessRef: source.groupDelegation.accessRef, bypassCache: true }] as const : [] as const),
    )
    this.runtime.invalidateMemberCache?.()
    this.source.invalidateSourceListCache(session.userId, 'root')
    const ownerDisplay = parseGroupOwnerDisplay(data.owner_display) ?? {
      kind: input.targetOwnerKind,
      ...(targetTeamId ? { teamId: targetTeamId } : { userId: session.userId }),
      name: source.displayName || '群主',
    }
    let updatedSource: ArkmeSourceItem | undefined
    if (data.session && typeof data.session === 'object') {
      try {
        updatedSource = await this.source.chatSourceFromBundle(data, session, undefined, [])
        if (!source.groupDelegation) {
          this.source.setChatSourceByKey(`${String(session.userId)}:${source.ownerRef}`, updatedSource)
        }
      } catch { /* best-effort source refresh */ }
    }
    return { status: 'ok', ownerDisplay, ...(updatedSource ? { source: updatedSource } : {}) }
  }

  async reportGroup(sourceRef: string, reason: string, signal?: AbortSignal): Promise<ArkmeGroupCommandResult> {
    const session = await this.runtime.requireSession()
    const source = await this.openGroupSource(sourceRef, session)
    if (source.kind !== 'group_chat') {
      throw new ArkmePluginError('group-source-invalid', '仅支持举报群聊', false)
    }
    await this.runtime.authenticatedChatPost<Record<string, unknown>>(
      '/api/v1/chats/report',
      {
        chat_session_uid: source.ownerRef,
        report_type: 2,
        reason: reason.trim().slice(0, 200),
        created_at: Date.now(),
      },
      session,
      signal,
    )
    return { status: 'ok' }
  }
}
