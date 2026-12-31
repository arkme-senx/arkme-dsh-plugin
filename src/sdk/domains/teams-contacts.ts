import { ArkmeSdkRecords } from './records.js'
import { ArkmeClientError, ArkmeSdkCore } from '../core.js'
import type { TeamEntryReference, TeamEntryPreferencePage, TeamEntryPreferenceCommand } from '../../team-entry-preference-contract.js'
import type { TeamMessageReadOptions, TeamConversation, TeamPage, TeamSide, TeamTimeline, TeamSendInput, TeamSendTask } from '../../team-message-contract.js'
import type { TeamNotificationPage, TeamNotificationPolicy } from '../../team-notification-contract.js'
import type { ArkmeTeamProfile, ArkmeTeamProfileUpdate, ArkmeTeamProfileResult } from '../../team-profile-contract.js'
import { TEAM_MEMBER_NICKNAME_MAX_RUNES, isBlankTeamNicknameInput, sanitizeTeamMemberNickname } from '../../team-app-contract.js'
import type { ArkmeContactAddResult, ArkmeContactSearchResult, ArkmeMessageCopyLinkResult, ArkmeOpenPrivateChatResult, ArkmeSourceSendResult, ArkmeTeamCreateItem, ArkmeTeamCreateResult, ArkmeTeamJoinItem, ArkmeTeamJoinResult, ArkmeTeamMemberPage, ArkmeTeamPage, ArkmeTeamResolution, ArkmeTeamResolveItem } from '../../types.js'

async function requireTeamMentions(sdk: ArkmeSdkCore, signal?:AbortSignal):Promise<void>{if((await sdk.capabilities(signal)).features.teamPersonMentions!==1)throw new Error('当前 Provider 不支持 Team 人员提及，请升级')}

async function requireTeamMessages(sdk: ArkmeSdkCore, signal?:AbortSignal):Promise<void>{if((await sdk.capabilities(signal)).features.teamMessageInteractions!==1)throw new Error('当前 Provider 不支持 Team 消息交互，请升级')}

async function requireTeamSnapshot(sdk: ArkmeSdkCore, signal?:AbortSignal):Promise<void>{if((await sdk.capabilities(signal)).features.teamMessageSnapshot!==1)throw new Error('当前 Provider 不支持团队记忆快照，请升级')}

async function requireTeamHistory(sdk: ArkmeSdkCore, signal?:AbortSignal):Promise<void>{if((await sdk.capabilities(signal)).features.teamHistoryV1!==true)throw new Error('当前 Provider 不支持团队历史检索，请升级')}

async function requireTeamEntries(sdk: ArkmeSdkCore, signal?: AbortSignal): Promise<void> {
  if ((await sdk.capabilities(signal)).features.teamEntryPreferencesV1 !== true) throw new Error('当前 Provider 不支持团队入口同步')
}

async function requireTeamNotifications(sdk: ArkmeSdkCore, signal?:AbortSignal):Promise<void> {
  if ((await sdk.capabilities(signal)).features.teamNotificationPoliciesV1!==true) throw new Error('当前 Provider 不支持团队消息通知设置')
}

async function requireTeamProfiles(sdk: ArkmeSdkCore, signal?:AbortSignal):Promise<void>{if((await sdk.capabilities(signal)).features.teamProfiles!==true)throw new Error('当前 Provider 不支持团队资料编辑')}

export class ArkmeSdkTeamsContacts extends ArkmeSdkRecords {
  async externalChats<O extends import('../../team-external-chat-contract.js').ExternalChatOperation>(operation: O, params: import('../../team-external-chat-contract.js').ExternalChatParameters[O], signal?: AbortSignal): Promise<import('../../team-external-chat-contract.js').ExternalChatResults[O]> {
    if ((await this.capabilities(signal)).features.teamExternalChats !== true) throw new Error('当前 Provider 不支持对外私聊')
    return await this.call<import('../../team-external-chat-contract.js').ExternalChatResults[O]>('team.external', { operation, params }, signal)
  }

  async forwardTeamMessages(input:import('../../team-message-contract.js').TeamForwardInput,signal?:AbortSignal):Promise<import('../../types.js').ArkmeSourceSendResult>{await requireTeamMessages(this, signal);return await this.call('team.messages.forward',{input},signal)}

  async createTeamMessageCopyLink(conversationRef:string,selections:{messageRef:string;version:number}[],signal?:AbortSignal):Promise<import('../../types.js').ArkmeMessageCopyLinkResult>{await requireTeamMessages(this, signal);return await this.call('team.messages.copy-link',{conversationRef,selections},signal)}

  async recallTeamMessage(conversationRef:string,messageRef:string,signal?:AbortSignal):Promise<import('../../team-message-contract.js').TeamRecallResult>{
    if (!conversationRef.trim() || !messageRef.trim()) throw new TypeError('Team recall requires conversation and message references')
    if ((await this.capabilities(signal)).features.teamMessageRecall!==1) throw new ArkmeClientError({code:'CAPABILITY_UNSUPPORTED',message:'当前 Provider 不支持团队消息撤回，请升级',retryable:false})
    return await this.call('team.messages.recall',{conversationRef,messageRef},signal)
  }

  async reportTeamMessage(conversationRef:string,messageRef:string,version:number,reason:import('../../team-message-contract.js').TeamReportReason,description='',signal?:AbortSignal):Promise<import('../../team-message-contract.js').TeamReportResult>{await requireTeamMessages(this, signal);return await this.call('team.messages.report',{conversationRef,messageRef,version,reason,description},signal)}

  async preflightTeamMessages(conversationRef:string,selections:{messageRef:string;version:number}[],signal?:AbortSignal):Promise<import('../../team-app-contract.js').TeamMessage[]>{await requireTeamMessages(this, signal);return await this.call('team.messages.preflight',{conversationRef,selections},signal)}

  async readTeamMarks(conversationRef:string,audience:import('../../team-message-contract.js').TeamMarkAudience,markRefs:string[],signal?:AbortSignal):Promise<{actionRef:string;snapshot:import('../../message-annotations.js').MessageUnderlineSnapshot}[]>{await requireTeamMessages(this, signal);return await this.call('team.messages.marks-read',{conversationRef,audience,markRefs},signal)}

  async changeTeamMark(conversationRef:string,audience:import('../../team-message-contract.js').TeamMarkAudience,markRef:string,change:import('../../message-annotations.js').MessageUnderlineChange,signal?:AbortSignal):Promise<import('../../message-annotations.js').MessageUnderlineSnapshot>{await requireTeamMessages(this, signal);return await this.call('team.messages.marks-change',{conversationRef,audience,markRef,change},signal)}

  async editTeamMessage(command:import('../../team-snapshot-contract.js').TeamEditCommand,signal?:AbortSignal):Promise<{version:number}>{if((await this.teamSnapshotCapabilities(signal)).schemaVersion!==1)throw new Error('当前服务不支持准确编辑回执');return await this.call('team.messages.edit',{command},signal)}

  async readTeamEditReceipt(conversationRef:string,messageRef:string,revisionUid:string,signal?:AbortSignal):Promise<import('../../team-snapshot-contract.js').TeamEditReceipt>{await requireTeamSnapshot(this, signal);return await this.call('team.messages.edit-receipt',{conversationRef,messageRef,revisionUid},signal)}

  async freezeTeamEditMetadata(conversationRef:string,messageRef:string,metadata:import('../../team-snapshot-contract.js').TeamEditMetadata,signal?:AbortSignal):Promise<{metadataRef:string}>{if((await this.teamSnapshotCapabilities(signal)).recordPropertiesVersion!==1)throw new Error('当前服务不支持团队采集保存');return await this.call('team.messages.edit-metadata-freeze',{conversationRef,messageRef,metadata},signal)}

  async teamSnapshotCapabilities(signal?:AbortSignal):Promise<{schemaVersion:0|1;recordPropertiesVersion:0|1}>{await requireTeamSnapshot(this, signal);return await this.call('team.messages.snapshot-capabilities',{},signal)}

  /** Only forward actual origin capture; automation must not manufacture human input time. */
  async freezeTeamMetadata(conversationRef:string,operationUid:string,metadata:import('../../team-snapshot-contract.js').TeamRecordMetadata,signal?:AbortSignal):Promise<{metadataRef:string}>{if((await this.teamSnapshotCapabilities(signal)).recordPropertiesVersion!==1)throw new Error('当前服务尚不支持团队采集保存');return await this.call('team.messages.metadata-freeze',{conversationRef,operationUid,metadata},signal)}

  async readTeamMessageSnapshot(conversationRef:string,messageRef:string,signal?:AbortSignal):Promise<import('../../team-snapshot-contract.js').TeamMessageSnapshot>{await requireTeamSnapshot(this, signal);return await this.call('team.messages.snapshot',{conversationRef,messageRef},signal)}

  async listTeamConversations(side:TeamSide,options:{cursor?:string;limit?:number}={},signal?:AbortSignal):Promise<TeamPage<TeamConversation>>{await requireTeamMessages(this, signal);return await this.call('team.messages.conversations',{side,options},signal)}

  async readTeamExtensions(conversationRef:string,messageRef:string,options:import('../../team-message-contract.js').TeamExtensionOptions={},signal?:AbortSignal):Promise<import('../../team-app-contract.js').TeamExtensionPage>{
    if((await this.capabilities(signal)).features.teamMessageExtensions!==1)throw new Error('当前 Provider 不支持团队延展浏览，请升级')
    return await this.call('team.messages.extensions',{conversationRef,messageRef,options},signal)
  }

  async teamHistory(conversationRef:string,action:import('../../team-history-contract.js').TeamHistoryAction,options:import('../../team-history-contract.js').TeamHistoryOptions={},signal?:AbortSignal):Promise<import('../../team-history-contract.js').TeamHistoryResponse>{await requireTeamHistory(this, signal);return await this.call('team.history',{conversationRef,action,options},signal)}

  async readTeamHistoryExportChunk(resultRef:string,cursor?:string,signal?:AbortSignal):Promise<import('../../team-history-contract.js').TeamHistoryExportChunk>{await requireTeamHistory(this, signal);return await this.call('team.history.export-chunk',{resultRef,...(cursor?{cursor}:{})},signal)}

  async readTeamMentionCandidates(conversationRef:string,teamRef:string,options:{cursor?:string;limit?:number}={},signal?:AbortSignal):Promise<import('../../team-message-contract.js').TeamMentionCandidatePage>{
    if ((await this.capabilities(signal)).features.teamMentionCandidates!==1) throw new Error('当前 Provider 不支持团队提及候选，请升级')
    return await this.call('team.messages.mention-candidates',{conversationRef,teamRef,options},signal)
  }

  async readTeamMessages(conversationRef:string,options:TeamMessageReadOptions={},signal?:AbortSignal):Promise<TeamTimeline>{await requireTeamMessages(this, signal);if(options.personRef)await requireTeamMentions(this, signal);return await this.call('team.messages.read',{conversationRef,options},signal)}

  async sendTeamMessage(command:TeamSendInput,signal?:AbortSignal):Promise<TeamSendTask>{await requireTeamMessages(this, signal);if(command.content.mentions?.length)await requireTeamMentions(this, signal);return await this.call('team.messages.send',{command},signal)}

  async teamMessageTasks(conversationRef:string,signal?:AbortSignal):Promise<TeamSendTask[]>{await requireTeamMessages(this, signal);return await this.call('team.messages.tasks',{conversationRef},signal)}

  async updateTeamSend(conversationRef:string,taskRef:string,action:'retry'|'cancel',signal?:AbortSignal):Promise<TeamSendTask>{await requireTeamMessages(this, signal);return await this.call('team.messages.task-update',{conversationRef,taskRef,action},signal)}

  async listTeamEntryPreferences(cursor?: string, signal?: AbortSignal, scope?:'workspace'): Promise<TeamEntryPreferencePage> {
    await requireTeamEntries(this, signal); if(scope&&(await this.capabilities(signal)).features.teamGroupWorkspace!==1)throw new Error('当前 Provider 不支持团队工作区入口'); return await this.call('team.entries.list', { ...(cursor ? { cursor } : {}),...(scope?{scope}:{}) }, signal)
  }

  async queryTeamEntryPreferences(entries: TeamEntryReference[], signal?: AbortSignal, scope?:'workspace'): Promise<TeamEntryPreferencePage> {
    await requireTeamEntries(this, signal); if(scope&&(await this.capabilities(signal)).features.teamGroupWorkspace!==1)throw new Error('当前 Provider 不支持团队工作区入口'); return await this.call('team.entries.query', { entries,...(scope?{scope}:{}) }, signal)
  }

  async changeTeamEntryPreferences(command: TeamEntryPreferenceCommand, signal?: AbortSignal): Promise<TeamEntryPreferencePage> {
    await requireTeamEntries(this, signal); if(command.scope&&(await this.capabilities(signal)).features.teamGroupWorkspace!==1)throw new Error('当前 Provider 不支持团队工作区入口'); return await this.call('team.entries.change', { command }, signal)
  }

  async listTeamNotificationConversations(side:'team'|'external',cursor?:string,signal?:AbortSignal):Promise<TeamNotificationPage> {
    await requireTeamNotifications(this, signal); return await this.call('team.notifications.list',{side,...(cursor?{cursor}:{})},signal)
  }

  async getTeamNotificationPolicy(conversationRef:string,signal?:AbortSignal):Promise<TeamNotificationPolicy> {
    await requireTeamNotifications(this, signal); return await this.call('team.notifications.get',{conversationRef},signal)
  }

  async setTeamNotificationPolicy(conversationRef:string,muted:boolean,signal?:AbortSignal):Promise<TeamNotificationPolicy> {
    await requireTeamNotifications(this, signal); return await this.call('team.notifications.set',{conversationRef,muted},signal)
  }

  /** teamRef is the current account's getTeamProfile().profileRef, never an OpenAPI reference.
   * After applying a completed result, acknowledge its UID. On uncertain transport use recover/retry.
   */
  async teamMemberManagement(request: import('../../team-member-add-contract.js').TeamMemberManagementRequest, signal?: AbortSignal): Promise<import('../../team-member-add-contract.js').TeamMemberManagementResult> {
    if ((await this.capabilities(signal)).features.teamMemberManagementV1 !== true) throw new Error('当前 Provider 不支持批量添加团队成员')
    return this.call('team.members.manage', {request}, signal)
  }

  /** Read joined Team profile by its exact directory jotmoId; returns an account-scoped profileRef. */
  async getTeamProfile(jotmoId:string,signal?:AbortSignal):Promise<ArkmeTeamProfile>{await requireTeamProfiles(this, signal);return await this.call('team.profile.get',{jotmoId},signal)}

  async updateTeamProfile(profileRef:string,command:ArkmeTeamProfileUpdate,signal?:AbortSignal):Promise<ArkmeTeamProfileResult>{await requireTeamProfiles(this, signal);return await this.call('team.profile.update',{profileRef,command},signal)}

  /** Upload a normalized/cropped image <=2MiB. Use a stable UID when retrying. */
  async uploadTeamAvatar(profileRef:string,contentBase64:string,uploadUid:string,signal?:AbortSignal):Promise<{uploadRef:string}>{await requireTeamProfiles(this, signal);return await this.call('team.profile.avatar.upload',{profileRef,contentBase64,uploadUid},signal)}

  async abortTeamAvatar(uploadRef:string,signal?:AbortSignal):Promise<void>{await requireTeamProfiles(this, signal);await this.call('team.profile.avatar.abort',{uploadRef},signal)}

  /** List every Team visible to the current account using opaque OpenAPI references. */
  async listTeams(
    options: { limit?: number; pageCursor?: string; signal?: AbortSignal } = {},
  ): Promise<ArkmeTeamPage> {
    return await this.call<ArkmeTeamPage>('team.list', {
      ...(options.limit === undefined ? {} : { limit: options.limit }),
      ...(options.pageCursor === undefined ? {} : { pageCursor: options.pageCursor }),
    }, options.signal)
  }

  /** Resolve exact Team Jotmo IDs or names only within the current account's Teams. */
  async resolveTeams(items: readonly ArkmeTeamResolveItem[], signal?: AbortSignal): Promise<ArkmeTeamResolution[]> {
    return await this.call<ArkmeTeamResolution[]>('team.resolve', { items }, signal)
  }

  /** Read an authorized Team member page without exposing backend numeric identities. */
  async listTeamMembers(
    teamRef: string,
    options: { limit?: number; pageCursor?: string; signal?: AbortSignal } = {},
  ): Promise<ArkmeTeamMemberPage> {
    return await this.call<ArkmeTeamMemberPage>('team.members.list', {
      teamRef,
      ...(options.limit === undefined ? {} : { limit: options.limit }),
      ...(options.pageCursor === undefined ? {} : { pageCursor: options.pageCursor }),
    }, options.signal)
  }

  /** Create Teams as an explicit current-human mutation; each item is independently idempotent. */
  async createTeams(items: readonly ArkmeTeamCreateItem[], signal?: AbortSignal): Promise<ArkmeTeamCreateResult[]> {
    return await this.call<ArkmeTeamCreateResult[]>('team.create', { items }, signal)
  }

  /** Join Teams by exact public Jotmo ID as an explicit current-human mutation. */
  async joinTeamsByJotmoID(items: readonly ArkmeTeamJoinItem[], signal?: AbortSignal): Promise<ArkmeTeamJoinResult[]> {
    return await this.call<ArkmeTeamJoinResult[]>('team.join-by-jotmo-id', { items }, signal)
  }

  /** Join an open team or submit an approval request; reuse requestUid when retrying. */
  async joinContactTeam(jotmoId: string, requestUid: string, signal?: AbortSignal): Promise<{ state: string }> {
    if ((await this.capabilities(signal)).features.contactTeamDiscovery !== true) throw new Error('当前 Provider 不支持搜索团队并申请加入，请升级')
    const result = await this.call<{ state: string }>('contacts.team-join', { jotmoId, requestUid }, signal)
    return { state: result.state }
  }

  /** Search by an exact phone number or Arkme ID without exposing internal account identifiers. */
  async searchContact(identifier: string, signal?: AbortSignal): Promise<ArkmeContactSearchResult> {
    const value = identifier.trim()
    if (value === '' || value.length > 64) throw new TypeError('Arkme contact identifier is invalid')
    return await this.call<ArkmeContactSearchResult>('contacts.search', { identifier: value }, signal)
  }

  /** Add the exact candidate returned by searchContact and open its idempotent private/pending chat. */
  async addContact(
    contactRef: string,
    options: { remark?: string; requestUid?: string; signal?: AbortSignal } = {},
  ): Promise<ArkmeContactAddResult> {
    const ref = contactRef.trim()
    if (!/^arkme-contact-v1\.[0-9a-f-]{36}$/i.test(ref)) throw new TypeError('Arkme contact reference is invalid')
    const remark = options.remark?.trim() ?? ''
    if (Array.from(remark).length > 100) throw new TypeError('Arkme contact remark is too long')
    const requestUid = options.requestUid ?? crypto.randomUUID()
    if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(requestUid)) {
      throw new TypeError('Arkme contact request id must be a UUID')
    }
    return await this.call<ArkmeContactAddResult>('contacts.add', {
      contactRef: ref,
      ...(remark === '' ? {} : { remark }),
      requestUid,
    }, options.signal)
  }

  /** Open a private chat for a registered candidate returned by searchContact without adding it as a contact. */
  async openPrivateChatFromContact(contactRef: string, signal?: AbortSignal): Promise<ArkmeOpenPrivateChatResult> {
    const ref = contactRef.trim()
    if (!/^arkme-contact-v1\.[0-9a-f-]{36}$/i.test(ref)) throw new TypeError('Arkme contact reference is invalid')
    return await this.call<ArkmeOpenPrivateChatResult>('chat.private.open-from-contact', { contactRef: ref }, signal)
  }

  /** Promote or demote a team member's role as team owner ('admin' | 'member'). */
  async setTeamMemberRole(
    userRef: string,
    role: 'admin' | 'member',
    signal?: AbortSignal,
  ): Promise<{ status: 'ok' }> {
    const normalizedUserRef = userRef.trim()
    if (normalizedUserRef === '') throw new TypeError('Arkme team member userRef must not be empty')
    if (role !== 'admin' && role !== 'member') throw new TypeError('Arkme team member role must be admin or member')
    await this.call('team.app.member.set-role', { userRef: normalizedUserRef, role }, signal)
    return { status: 'ok' }
  }

  /** Set or clear the signed-in user's team-scoped nickname (max 20 Unicode characters; "" restores global nickname). */
  async setMyTeamNickname(
    teamRef: string,
    nickname: string,
    signal?: AbortSignal,
  ): Promise<import('../../team-app-contract.js').TeamMemberNicknameUpdateResult> {
    const normalizedTeamRef = teamRef.trim()
    if (normalizedTeamRef === '') throw new TypeError('Arkme teamRef must not be empty')
    if (typeof nickname !== 'string') throw new TypeError('Arkme team nickname must be a string')
    const sanitized = sanitizeTeamMemberNickname(nickname)
    if (!isBlankTeamNicknameInput(nickname) && sanitized === '') {
      throw new TypeError('Arkme team nickname must not contain only invisible control characters')
    }
    if (Array.from(sanitized).length > TEAM_MEMBER_NICKNAME_MAX_RUNES) throw new RangeError(`Arkme team nickname must be at most ${TEAM_MEMBER_NICKNAME_MAX_RUNES} Unicode characters`)
    return await this.call<import('../../team-app-contract.js').TeamMemberNicknameUpdateResult>(
      'team.app.member.self-nickname.set',
      { teamRef: normalizedTeamRef, nickname: sanitized },
      signal,
    )
  }

  /** Read the team's canonical external invitation link (/team/join?invite=...) and usage status. */
  async getTeamExternalInvite(
    teamRef: string,
    signal?: AbortSignal,
  ): Promise<import('../../team-app-contract.js').TeamExternalInviteResponse> {
    const normalizedTeamRef = teamRef.trim()
    if (normalizedTeamRef === '') throw new TypeError('Arkme teamRef must not be empty')
    return await this.call<import('../../team-app-contract.js').TeamExternalInviteResponse>(
      'team.app.invite.get',
      { teamRef: normalizedTeamRef },
      signal,
    )
  }

  /** Create, rotate, enable, disable, or adjust limits for a team's canonical external invite link (admin only). */
  async manageTeamExternalInvite(
    input: {
      teamRef: string
      action: 'create' | 'rotate' | 'enable' | 'disable' | 'update'
      maxUses?: number
      expiresDays?: number
    },
    signal?: AbortSignal,
  ): Promise<import('../../team-app-contract.js').TeamExternalInviteResponse> {
    const normalizedTeamRef = input.teamRef.trim()
    if (normalizedTeamRef === '') throw new TypeError('Arkme teamRef must not be empty')
    if (input.expiresDays !== undefined && (!Number.isSafeInteger(input.expiresDays) || input.expiresDays < 1 || input.expiresDays > 30)) {
      throw new RangeError('Arkme invite expiresDays must be an integer between 1 and 30')
    }
    if (input.maxUses !== undefined && (!Number.isSafeInteger(input.maxUses) || input.maxUses < 1 || input.maxUses > 1000)) {
      throw new RangeError('Arkme invite maxUses must be an integer between 1 and 1000')
    }
    return await this.call<import('../../team-app-contract.js').TeamExternalInviteResponse>(
      'team.app.invite.manage',
      { ...input, teamRef: normalizedTeamRef },
      signal,
    )
  }

  /** Read the signed-in member's face-enrollment status and door-open access across team hardware terminals. */
  async getTeamHardwareAccessStatus(
    teamRef: string,
    signal?: AbortSignal,
  ): Promise<import('../../team-app-contract.js').TeamHardwareSelfStatusResult> {
    const normalizedTeamRef = teamRef.trim()
    if (normalizedTeamRef === '') throw new TypeError('Arkme teamRef must not be empty')
    return await this.call<import('../../team-app-contract.js').TeamHardwareSelfStatusResult>(
      'team.app.hardware.self-status',
      { teamRef: normalizedTeamRef },
      signal,
    )
  }

  /** Send a single non-idempotent remote door.open command to an authorized team hardware terminal. */
  async openTeamHardwareDoor(
    input: {
      teamRef: string
      deviceId: string
      idempotencyKey: string
      expectedCapabilitiesVersion: string
      doorNo?: number
      timeoutMs?: number
    },
    signal?: AbortSignal,
  ): Promise<{ job: import('../../team-app-contract.js').TeamHardwareJobView }> {
    const normalizedTeamRef = input.teamRef.trim()
    const normalizedDeviceId = input.deviceId.trim()
    const normalizedIdem = input.idempotencyKey.trim()
    const normalizedCapVersion = input.expectedCapabilitiesVersion.trim()
    if (normalizedTeamRef === '') throw new TypeError('Arkme teamRef must not be empty')
    if (normalizedDeviceId === '') throw new TypeError('Arkme hardware deviceId must not be empty')
    if (normalizedIdem === '') throw new TypeError('Arkme hardware idempotencyKey must not be empty')
    if (normalizedCapVersion === '') throw new TypeError('Arkme hardware expectedCapabilitiesVersion must not be empty')
    if (input.doorNo !== undefined && (!Number.isSafeInteger(input.doorNo) || input.doorNo < 1 || input.doorNo > 64)) {
      throw new RangeError('Arkme hardware doorNo must be an integer between 1 and 64')
    }
    if (input.timeoutMs !== undefined && (!Number.isSafeInteger(input.timeoutMs) || input.timeoutMs < 1_000 || input.timeoutMs > 60_000)) {
      throw new RangeError('Arkme hardware timeoutMs must be an integer between 1000 and 60000')
    }
    return await this.call<{ job: import('../../team-app-contract.js').TeamHardwareJobView }>(
      'team.app.hardware.door-open',
      {
        ...input,
        teamRef: normalizedTeamRef,
        deviceId: normalizedDeviceId,
        idempotencyKey: normalizedIdem,
        expectedCapabilitiesVersion: normalizedCapVersion,
      },
      signal,
    )
  }

  /** Poll an already-dispatched remote door.open job without re-triggering the physical door lock. */
  async getTeamHardwareDoorJob(
    teamRef: string,
    jobId: string,
    signal?: AbortSignal,
  ): Promise<{ job: import('../../team-app-contract.js').TeamHardwareJobView }> {
    const normalizedTeamRef = teamRef.trim()
    const normalizedJobId = jobId.trim()
    if (normalizedTeamRef === '') throw new TypeError('Arkme teamRef must not be empty')
    if (normalizedJobId === '') throw new TypeError('Arkme hardware jobId must not be empty')
    return await this.call<{ job: import('../../team-app-contract.js').TeamHardwareJobView }>(
      'team.app.hardware.door-job',
      { teamRef: normalizedTeamRef, jobId: normalizedJobId },
      signal,
    )
  }

  /** Update a hardware device's remote door.open policy (admin only, CAS-checked by bindingEpoch & capabilitiesVersion). */
  async setTeamHardwareDoorPolicy(
    input: {
      teamRef: string
      deviceId: string
      expectedBindingEpoch: number
      expectedCapabilitiesVersion: string
      policy: import('../../team-app-contract.js').TeamHardwareDoorOpenPolicy
      allowedUserIds?: number[]
    },
    signal?: AbortSignal,
  ): Promise<{ deviceId: string; doorOpenPolicy: string; doorOpenAllowedUserIds?: number[] }> {
    const normalizedTeamRef = input.teamRef.trim()
    const normalizedDeviceId = input.deviceId.trim()
    if (normalizedTeamRef === '') throw new TypeError('Arkme teamRef must not be empty')
    if (normalizedDeviceId === '') throw new TypeError('Arkme hardware deviceId must not be empty')
    return await this.call<{ deviceId: string; doorOpenPolicy: string; doorOpenAllowedUserIds?: number[] }>(
      'team.app.hardware.door-policy',
      { ...input, teamRef: normalizedTeamRef, deviceId: normalizedDeviceId },
      signal,
    )
  }

  async groupIdentityContext(sourceRef:string,signal?:AbortSignal):Promise<import('../../team-group-contract.js').TeamGroupContext>{
    if((await this.capabilities(signal)).features.teamGroupRepresentation!==1)throw new Error('当前 Provider 不支持群内团队身份')
    return await this.call('team.app.group.context',{sourceRef},signal)
  }

  async teamGroups(request:import('../../team-group-contract.js').TeamGroupRequest,signal?:AbortSignal):Promise<import('../../team-group-contract.js').TeamGroupResponse>{
    if((await this.capabilities(signal)).features.teamGroupWorkspace!==1)throw new ArkmeClientError({code:'CAPABILITY_UNSUPPORTED',message:'当前 Provider 不支持团队群工作区，请升级',retryable:false})
    return await this.call('team.app.group.request',{request},signal)
  }

  async teamWorkspace(request:import('../../team-group-contract.js').TeamWorkspaceRequest,signal?:AbortSignal):Promise<import('../../team-group-contract.js').TeamWorkspaceResponse>{
    if((await this.capabilities(signal)).features.teamGroupWorkspace!==1)throw new ArkmeClientError({code:'CAPABILITY_UNSUPPORTED',message:'当前 Provider 不支持团队群工作区，请升级',retryable:false})
    return await this.call('team.app.workspace.request',{request},signal)
  }

  async teamOutboundOpen(teamRef:string,recipient:import('../../team-outbound-contract.js').TeamOutboundRecipient,requestUid:string,signal?:AbortSignal):Promise<import('../../team-outbound-contract.js').TeamOutboundOpenResult>{
    if((await this.capabilities(signal)).features.teamOutboundReception!==1)throw new Error('当前 Provider 不支持主动团队接待，请升级')
    return await this.call('team.app.outbound.open',{teamRef,recipient,requestUid},signal)
  }

  async teamPublicCard(jotmoId:string,signal?:AbortSignal):Promise<import('../../team-group-contract.js').TeamPublicCard>{
    if((await this.capabilities(signal)).features.teamGroupRepresentation!==1)throw new Error('当前 Provider 不支持公开团队名片')
    return await this.call('team.app.public-card',{jotmoId},signal)
  }

  /** Read unified viewer-only personal remarks for 1..200 registered user IDs (tombstone-authoritative). */
  async batchGetContactRemarks(
    userIds: readonly number[],
    signal?: AbortSignal,
  ): Promise<{ items: import('../../contracts/teams.js').ArkmeContactRemarkBatchItem[] }> {
    return await this.call('contacts.remarks.batch-get', { userIds: [...userIds] }, signal)
  }

  /** Read the current viewer-only personal remark and nickname for an opaque or user target. */
  async getContactRemark(
    target: import('../../contracts/teams.js').ArkmeContactRemarkTarget,
    signal?: AbortSignal,
  ): Promise<import('../../contracts/teams.js').ArkmeContactRemarkPreview> {
    return await this.call('contacts.remark.get', { target }, signal)
  }

  /** Set or clear a viewer-only personal remark (<= 40 extended grapheme clusters, no control chars). */
  async setContactRemark(
    input: {
      target: import('../../contracts/teams.js').ArkmeContactRemarkTarget
      action: import('../../contact-remark.js').ContactRemarkAction
      remark: string
      expectedRevision?: number | null
      requestId?: string
    },
    signal?: AbortSignal,
  ): Promise<import('../../contracts/teams.js').ArkmeContactRemarkSetResult> {
    return await this.call('contacts.remark.set', input, signal)
  }

  async deleteTeamMessage(conversationRef: string, messageRef: string, signal?: AbortSignal) {
    if ((await this.capabilities(signal)).features.personalMessageActionsV2 !== true) {
      throw new ArkmeClientError({ code: 'CAPABILITY_UNSUPPORTED', message: '当前 Provider 不支持本人删除或发送者撤回，请升级', retryable: false })
    }
    return await this.call<import('../../chat-message-actions.js').TeamMessageDeletionResult>('team.messages.delete', { conversationRef, messageRef }, signal)
  }
}
