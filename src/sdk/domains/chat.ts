import { ArkmeSdkAuthAccount } from './auth-account.js'
import { ArkmeClientError, ArkmeSdkCore, expectedUserIdParam, getSdkInternals } from '../core.js'
import type { ArkmePluginOperation } from '../../types.js'
import type { RecallCommand, RecallPolicyEvent, RecallPolicyState, RecallSnapshot, RecallSnapshotTarget, RecallTarget } from '../../conversation-recall.js'
import type { TeamRepresentationSelection } from '../../team-group-contract.js'
import type { NativeAnnotationRequest, NativeAnnotationTarget, NativeAnnotationContext, NativeAnnotationSnapshot, NativeAnnotationCapabilities } from '../../native-annotations.js'
import type { ArkmeMessageSyncProgress } from '../../chat-message-sync.js'
import { connectArkmeRealtime } from '../../client/realtime-connection.js'
import type { ArkmeCommonGroupPage } from '../../common-groups.js'
import { recordOwnerId, type RecordOwnerId } from '../../record-owner-id.js'
import { ARKME_MESSAGE_READ_RECEIPT_MAX_ITEMS, type ArkmeBotList, type ArkmeBotMentionInput, type ArkmeBotProvider, type ArkmeBotSummary, type ArkmeFavoriteStickerList, type ArkmeFavoriteStickerAddInput, type ArkmeFavoriteStickerManageAction, type ArkmeConversationMemberList, type ArkmeConversationMemberPresentation, type ArkmeConversationMemberPage, type ArkmeConversationMemberCache, type ArkmeConversationMemberRecordMode, type ArkmeConversationMemberRecordPage, type ArkmeGroupMemberAddResult, type ArkmeGroupSelfNickname, type ArkmeGroupMemberRemoveResult, type ArkmeGroupJoinRestrictionMutationResult, type ArkmeGroupJoinRestrictionPage, type ArkmeGroupAiPolishMutationResult, type ArkmeGroupAiPolishRuleCandidate, type ArkmeGroupAiPolishSnapshot, type ArkmeGroupAiPolishThreadMessage, type ArkmeGroupMemberCandidateList, type ArkmeGroupInvitePreview, type ArkmeGroupMemberList, type ArkmeGroupBotAddResult, type ArkmeGroupBotCandidateList, type ArkmeHumanMentionInput, type ArkmeMessageReportResult, type ArkmeMessageWithdrawalResult, type ArkmeMessageReportType, type ArkmeMessageCopyLinkExtendResult, type ArkmeMessageCopyLinkResult, type ArkmeMessageCopyLinkResolveResult, type ArkmeSourceMessageExtendResult, type ArkmeSourceMessageExtensionContext, type ArkmeMessageReadReceiptDetail, type ArkmeMessageReadReceiptQueryItem, type ArkmeMessageReadReceiptSummaryList, type ArkmeRichSendInput, type ArkmeSourceDirectory, type ArkmeSourceItem, type ArkmeSourceList, type ArkmeSourceReadResult, type ArkmeSourceSendResult, type ArkmeTimelineCursor, type ArkmeTimelineAroundPage, type ArkmeTimelinePage } from '../../types.js'
import { isArkmeBotAvatarRef } from '../../bot-avatar-ref.js'
import type { ArkmeLinkMetadata } from '../../link-metadata.js'

interface MessageSyncState {
  observers: Set<(progress: ArkmeMessageSyncProgress) => void>
  connection: { close(): void } | undefined
  sequence: number
}

const messageSyncStateMap = new WeakMap<ArkmeSdkCore, MessageSyncState>()

function getMessageSyncState(sdk: ArkmeSdkCore): MessageSyncState {
  let state = messageSyncStateMap.get(sdk)
  if (!state) {
    state = { observers: new Set(), connection: undefined, sequence: 0 }
    messageSyncStateMap.set(sdk, state)
  }
  return state
}

async function requireConversationRecall(sdk: ArkmeSdkCore, signal?: AbortSignal): Promise<void> {
  if ((await sdk.capabilities(signal)).features.conversationRecallV1 !== true) {
    throw new ArkmeClientError({ code: 'CAPABILITY_UNSUPPORTED', message: '当前 Arkme Host 不支持撤回规则与详情', retryable: false })
  }
}

async function requireMessageTextAnchors(sdk: ArkmeSdkCore, signal?: AbortSignal): Promise<void> {
  if ((await sdk.capabilities(signal)).features.messageTextAnchorsV1 !== true) throw new ArkmeClientError({ code: 'CAPABILITY_UNSUPPORTED', message: '当前 Arkme Provider 不支持同步标记与局部引用，请升级', retryable: false })
}

async function requireSelectedTextForward(sdk: ArkmeSdkCore, signal?:AbortSignal):Promise<AbortSignal> {
  signal=AbortSignal.any([getSdkInternals(sdk).requestLifetime.signal,...(signal?[signal]:[])])
  signal.throwIfAborted()
  if((await sdk.capabilities(signal)).features.selectedTextForwardV1!==true)throw new ArkmeClientError({code:'CAPABILITY_UNSUPPORTED',message:'当前 Provider 不支持云端选段摘录，请升级',retryable:false})
  return signal
}

async function requireThoughtReplyProvider(sdk: ArkmeSdkCore, signal?: AbortSignal): Promise<void> {
  if ((await sdk.capabilities(signal)).features.arkoThoughtRepliesV1 !== true) {
    throw new ArkmeClientError({ code: 'CAPABILITY_UNSUPPORTED', message: '当前 Arkme Provider 不支持想法回复，请升级', retryable: false })
  }
}

export class ArkmeSdkChat extends ArkmeSdkAuthAccount {
  async nativeAnnotationCapabilities(signal?: AbortSignal): Promise<NativeAnnotationCapabilities> { return await this.call('native-chat.annotations', { request: { action: 'capabilities' } }, signal) }

  async nativeAnnotationContexts(targets: NativeAnnotationTarget[], signal?: AbortSignal): Promise<NativeAnnotationContext[]> { return await this.call('native-chat.annotations', { request: { action: 'contexts', targets } }, signal) }

  async listNativeAnnotations(messageRefs: string[], signal?: AbortSignal): Promise<NativeAnnotationSnapshot[]> { return await this.call('native-chat.annotations', { request: { action: 'list', messageRefs } }, signal) }

  async changeNativeAnnotation(request: Extract<NativeAnnotationRequest, { action: 'add' | 'remove' }>, signal?: AbortSignal): Promise<NativeAnnotationSnapshot> { return await this.call('native-chat.annotations', { request }, signal) }

  observeNativeAnnotations(messageRefs: string[], onChange: (rows: NativeAnnotationSnapshot[]) => void, onError: (error: unknown) => void, signal?: AbortSignal): () => void {
    const controller = new AbortController()
    const scoped = signal ? AbortSignal.any([controller.signal, signal]) : controller.signal
    let timer: ReturnType<typeof setTimeout> | undefined
    const read = async () => {
      try { const rows = await this.listNativeAnnotations(messageRefs, scoped); if (!scoped.aborted) onChange(rows) }
      catch (error) { if (!scoped.aborted) onError(error) }
      finally { if (!scoped.aborted) { timer = setTimeout(() => { void read() }, 15000); (timer as { unref?: () => void }).unref?.() } }
    }
    const dispose = () => { if (timer) clearTimeout(timer); controller.abort() }
    scoped.addEventListener('abort', () => { if (timer) clearTimeout(timer) }, { once: true })
    if (!scoped.aborted) void read()
    return dispose
  }

  /** Safe directory projection shared with the built-in UI; never an implicit full candidate baseline. */
  async listDirectory(
    section: import('../../types.js').ArkmeDirectorySectionKind,
    options: { limit?: number; cursor?: string; refresh?: boolean; signal?: AbortSignal } = {},
  ): Promise<import('../../types.js').ArkmeDirectoryPage> {
    if (!['groups', 'bots', 'unmarked-speakers', 'teams', 'contacts'].includes(section)) throw new TypeError('Unknown directory section')
    if (options.refresh === true && options.cursor !== undefined) throw new TypeError('Refresh must start a new directory page')
    if ((await this.capabilities(options.signal)).features.contactDirectoryReads !== true) throw new Error('当前 Provider 不支持联系人目录读取')
    return await this.call('directory.list', {
      section, ...(options.limit === undefined ? {} : { limit: options.limit }),
      ...(options.cursor === undefined ? {} : { cursor: options.cursor }),
      ...(options.refresh === undefined ? {} : { refresh: options.refresh }),
    }, options.signal)
  }

  /** Create an initially owner-only group chat (personal or team-owned) with an idempotent client mutation id. */
  async createGroup(
    title: string,
    options: { clientMutationId?: string; ownerTeamRef?: string; signal?: AbortSignal } = {},
  ): Promise<ArkmeSourceItem> {
    const normalizedTitle = title.trim()
    if (normalizedTitle === '' || Array.from(normalizedTitle).length > 80) {
      throw new TypeError('Arkme group title is invalid')
    }
    const clientMutationId = options.clientMutationId ?? crypto.randomUUID()
    if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(clientMutationId)) {
      throw new TypeError('Arkme group mutation id must be a UUID')
    }
    return await this.call<ArkmeSourceItem>('group.create', {
      title: normalizedTitle,
      clientMutationId,
      ...(options.ownerTeamRef?.trim() ? { ownerTeamRef: options.ownerTeamRef.trim() } : {}),
    }, options.signal)
  }

  /** Same-owner group ownership transfer (personal <-> team). Defaults shareHistoryWithTeam to true. */
  async transferGroupOwner(
    sourceRef: string,
    input: import('../../team-group-contract.js').GroupOwnerTransferInput,
    signal?: AbortSignal,
  ): Promise<import('../../team-group-contract.js').GroupOwnerTransferResult> {
    const normalizedSourceRef = sourceRef.trim()
    if (normalizedSourceRef === '') throw new TypeError('Arkme group sourceRef must not be empty')
    return await this.call<import('../../team-group-contract.js').GroupOwnerTransferResult>('group.owner.transfer', {
      sourceRef: normalizedSourceRef,
      targetOwnerKind: input.targetOwnerKind,
      ...(input.targetTeamRef?.trim() ? { targetTeamRef: input.targetTeamRef.trim() } : {}),
      shareHistoryWithTeam: input.shareHistoryWithTeam !== false,
      ...(typeof input.keepPersonalMember === 'boolean' ? { keepPersonalMember: input.keepPersonalMember } : {}),
      ...(typeof input.keepOldTeamMember === 'boolean' ? { keepOldTeamMember: input.keepOldTeamMember } : {}),
    }, signal)
  }

  async listBots(signal?: AbortSignal): Promise<ArkmeBotList> {
    return await this.call<ArkmeBotList>('bots.list', undefined, signal)
  }

  /** Create a Bot without exposing the Host-owned one-time credential to the Consumer. */
  async createBot(
    input: { name: string; provider: ArkmeBotProvider; description?: string; avatar?: string },
    signal?: AbortSignal,
  ): Promise<ArkmeBotSummary> {
    const name = input.name.trim()
    if (name === '') throw new TypeError('Arkme Bot name must not be empty')
    if (input.provider !== 'openclaw' && input.provider !== 'webhook') {
      throw new TypeError('Arkme Bot provider is unsupported')
    }
    const description = input.description?.trim() ?? ''
    const avatar = input.avatar?.trim() ?? ''
    if (avatar !== '' && !isArkmeBotAvatarRef(avatar)) {
      throw new TypeError('Arkme Bot avatar must be a file_asset reference')
    }
    return await this.call<ArkmeBotSummary>('bots.create', {
      name,
      provider: input.provider,
      ...(description === '' ? {} : { description }),
      ...(avatar === '' ? {} : { avatar }),
    }, signal)
  }

  async listSources(
    directory: ArkmeSourceDirectory,
    options: { limit?: number; cursor?: string; signal?: AbortSignal; localFirst?: boolean; refresh?: boolean } = {},
  ): Promise<ArkmeSourceList> {
    if (options.localFirst === true && (await this.capabilities(options.signal)).features.localFirstDirectory !== true) throw new Error('当前 Provider 不支持本地会话目录')
    return await this.call<ArkmeSourceList>('sources.list', {
      directory,
      ...(options.localFirst === undefined ? {} : { localFirst: options.localFirst }),
      ...(options.refresh === undefined ? {} : { refresh: options.refresh }),
      ...(options.limit === undefined ? {} : { limit: options.limit }),
      ...(options.cursor === undefined ? {} : { cursor: options.cursor }),
    }, options.signal)
  }

  async setBotDirectoryPin(botRef: string, pinned: boolean, signal?: AbortSignal): Promise<void> {
    if ((await this.capabilities(signal)).features.localFirstDirectory !== true) throw new Error('当前 Provider 不支持本地会话目录')
    await this.call('conversation.directory.bot-pin', { botRef, pinned }, signal)
  }

  async listCommonGroups(sourceRef: string, options: { cursor?: string; signal?: AbortSignal } = {}): Promise<ArkmeCommonGroupPage> {
    if (!sourceRef.trim()) throw new TypeError('Private chat reference is required')
    if ((await this.capabilities(options.signal)).features.commonGroups !== true) throw new Error('当前 Provider 不支持共同群聊')
    return await this.call('group.common.list', { sourceRef, ...(options.cursor ? { cursor: options.cursor } : {}) }, options.signal)
  }

  async syncCommonGroups(sourceRef: string, signal?: AbortSignal): Promise<ArkmeCommonGroupPage> {
    if (!sourceRef.trim()) throw new TypeError('Private chat reference is required')
    if ((await this.capabilities(signal)).features.commonGroups !== true) throw new Error('当前 Provider 不支持共同群聊')
    return await this.call('group.common.sync', { sourceRef }, signal)
  }

  async listGroupMembers(sourceRef: string, signal?: AbortSignal): Promise<ArkmeGroupMemberList> {
    if (sourceRef.trim() === '') throw new TypeError('Arkme group source reference must not be empty')
    return await this.call<ArkmeGroupMemberList>('group.members', { sourceRef, activeOnly: true }, signal)
  }

  async groupAiPolishSettings(sourceRef: string, signal?: AbortSignal): Promise<ArkmeGroupAiPolishSnapshot> {
    if (sourceRef.trim() === '') throw new TypeError('Arkme group source reference must not be empty')
    return await this.call<ArkmeGroupAiPolishSnapshot>('source.ai-polish.settings', { sourceRef }, signal)
  }

  async generateGroupAiPolishRule(
    sourceRef: string,
    requirement: string,
    options: { threadMessages?: readonly ArkmeGroupAiPolishThreadMessage[]; targetRuleRef?: string; signal?: AbortSignal } = {},
  ): Promise<ArkmeGroupAiPolishRuleCandidate> {
    if (sourceRef.trim() === '' || requirement.trim() === '') {
      throw new TypeError('Arkme group source reference and polish requirement must not be empty')
    }
    return await this.call<ArkmeGroupAiPolishRuleCandidate>('source.ai-polish.generate-rule', {
      sourceRef, requirement,
      ...(options.threadMessages === undefined ? {} : { threadMessages: options.threadMessages }),
      ...(options.targetRuleRef === undefined || options.targetRuleRef.trim() === '' ? {} : { targetRuleRef: options.targetRuleRef.trim() }),
    }, options.signal)
  }

  async prepareEnableGroupAiPolishRule(
    sourceRef: string,
    ruleRef: string,
    signal?: AbortSignal,
  ): Promise<ArkmeGroupAiPolishRuleCandidate> {
    if (sourceRef.trim() === '' || ruleRef.trim() === '') {
      throw new TypeError('Arkme group source and AI polish rule references must not be empty')
    }
    return await this.call<ArkmeGroupAiPolishRuleCandidate>('source.ai-polish.prepare-enable', {
      sourceRef, ruleRef,
    }, signal)
  }

  async confirmEnableGroupAiPolish(
    confirmationRef: string,
    signal?: AbortSignal,
  ): Promise<ArkmeGroupAiPolishMutationResult> {
    if (confirmationRef.trim() === '') throw new TypeError('Arkme AI polish confirmation reference must not be empty')
    return await this.call<ArkmeGroupAiPolishMutationResult>('source.ai-polish.confirm-enable', { confirmationRef }, signal)
  }

  async prepareDisableGroupAiPolish(
    sourceRef: string,
    signal?: AbortSignal,
  ): Promise<ArkmeGroupAiPolishRuleCandidate> {
    if (sourceRef.trim() === '') throw new TypeError('Arkme group source reference must not be empty')
    return await this.call<ArkmeGroupAiPolishRuleCandidate>('source.ai-polish.prepare-disable', { sourceRef }, signal)
  }

  async confirmDisableGroupAiPolish(
    confirmationRef: string,
    signal?: AbortSignal,
  ): Promise<ArkmeGroupAiPolishMutationResult> {
    if (confirmationRef.trim() === '') throw new TypeError('Arkme AI polish confirmation reference must not be empty')
    return await this.call<ArkmeGroupAiPolishMutationResult>('source.ai-polish.confirm-disable', { confirmationRef }, signal)
  }

  async cachedSourceMembers(sourceRef: string, signal?: AbortSignal): Promise<ArkmeConversationMemberCache | null> {
    if (sourceRef.trim() === '') throw new TypeError('Arkme source reference must not be empty')
    return await this.call('source.members.cached', { sourceRef }, signal)
  }

  async pageSourceMembers(sourceRef: string, options: { cursor?: string; limit?: number; signal?: AbortSignal } = {}): Promise<ArkmeConversationMemberPage> {
    if (sourceRef.trim() === '') throw new TypeError('Arkme source reference must not be empty')
    if (options.limit !== undefined && (!Number.isSafeInteger(options.limit) || options.limit < 1 || options.limit > 100)) throw new TypeError('Arkme member page limit must be 1-100')
    return await this.call('source.members.page', { sourceRef,
      ...(options.cursor === undefined ? {} : { cursor: options.cursor }), ...(options.limit === undefined ? {} : { limit: options.limit }),
    }, options.signal)
  }

  async sourceMembersPresentation(sourceRef: string, memberRefs: readonly string[], signal?: AbortSignal): Promise<ArkmeConversationMemberPresentation> {
    if (!sourceRef.trim() || memberRefs.length < 1 || memberRefs.length > 50 || memberRefs.some(ref => !ref.trim())) throw new TypeError('Arkme member presentation needs 1-50 member references')
    return await this.call('source.members.presentation', { sourceRef, memberRefs: [...memberRefs] }, signal)
  }

  async listSourceMembers(sourceRef: string, signal?: AbortSignal): Promise<ArkmeConversationMemberList> {
    if (sourceRef.trim() === '') throw new TypeError('Arkme chat source reference must not be empty')
    return await this.call<ArkmeConversationMemberList>('source.members', { sourceRef, activeOnly: true }, signal)
  }

  /** One server page across current common chats; no read state mutation. */
  async personRecordsPage(sourceRef: string, memberRef: string, options: { cursor?: string; limit?: number; knownEventRefs?: readonly string[]; validateOnly?: boolean; signal?: AbortSignal } = {}): Promise<import('../../person-records.js').PersonRecordsPage> {
    const { signal, ...params } = options
    if ((await this.capabilities(options.signal)).features.personRecordsV1 !== true) throw new Error('Unsupported Arkme person records contract')
    const result = await this.call<import('../../person-records.js').PersonRecordsPage>('source.person-records.page', { sourceRef, memberRef, ...params }, signal)
    if (result.version !== 1) throw new Error('Unsupported Arkme person records contract')
    return result
  }

  async sourceMemberRecords(
    sourceRef: string,
    memberRef: string,
    mode: ArkmeConversationMemberRecordMode,
    options: { limit?: number; beforeSequence?: number; signal?: AbortSignal } = {},
  ): Promise<ArkmeConversationMemberRecordPage> {
    if (sourceRef.trim() === '' || memberRef.trim() === '' || !['owner', 'mentioned'].includes(mode)) {
      throw new TypeError('Arkme source, member reference, and member-record mode must be valid')
    }
    return await this.call<ArkmeConversationMemberRecordPage>('source.member-records', {
      sourceRef,
      memberRef,
      mode,
      ...(options.limit === undefined ? {} : { limit: options.limit }),
      ...(options.beforeSequence === undefined ? {} : { beforeSequence: options.beforeSequence }),
    }, options.signal)
  }

  async listGroupMemberCandidates(
    sourceRef: string,
    options: { query?: string; limit?: number; groupSourceRefs?: readonly string[]; signal?: AbortSignal } = {},
  ): Promise<ArkmeGroupMemberCandidateList> {
    if (sourceRef.trim() === '') throw new TypeError('Arkme group source reference must not be empty')
    return await this.call<ArkmeGroupMemberCandidateList>('group.member-candidates', {
      sourceRef,
      ...(options.query === undefined ? {} : { query: options.query }),
      ...(options.limit === undefined ? {} : { limit: options.limit }),
      ...(options.groupSourceRefs === undefined ? {} : { groupSourceRefs: options.groupSourceRefs.map(value => value.trim()).filter(value => value !== '') }),
    }, options.signal)
  }

  async groupInvitePreview(sourceRef: string, signal?: AbortSignal): Promise<ArkmeGroupInvitePreview> {
    if (sourceRef.trim() === '') throw new TypeError('Arkme group source reference must not be empty')
    return await this.call<ArkmeGroupInvitePreview>('group.invite-preview', { sourceRef }, signal)
  }

  async addGroupMembers(
    sourceRef: string,
    candidateRefs: readonly string[],
    signal?: AbortSignal,
  ): Promise<ArkmeGroupMemberAddResult> {
    const refs = candidateRefs.map(value => value.trim())
    if (sourceRef.trim() === '' || refs.length === 0 || refs.some(value => value === '')) {
      throw new TypeError('Arkme group source and candidate references must not be empty')
    }
    return await this.call<ArkmeGroupMemberAddResult>('group.members.add', { sourceRef, candidateRefs: refs }, signal)
  }

  async groupSelfNickname(sourceRef: string, signal?: AbortSignal): Promise<ArkmeGroupSelfNickname> {
    if ((await this.capabilities(signal)).features.groupSelfNickname !== true) throw new Error('当前 Provider 不支持群昵称')
    return await this.call<ArkmeGroupSelfNickname>('group.self-nickname', { sourceRef: sourceRef.trim() }, signal)
  }

  async setGroupSelfNickname(sourceRef: string, nickname: string, signal?: AbortSignal): Promise<ArkmeGroupSelfNickname> {
    if ((await this.capabilities(signal)).features.groupSelfNickname !== true) throw new Error('当前 Provider 不支持群昵称')
    return await this.call<ArkmeGroupSelfNickname>('group.self-nickname.set', { sourceRef: sourceRef.trim(), nickname }, signal)
  }

  async removeGroupMember(
    sourceRef: string,
    memberRef: string,
    options: { preventRejoin?: boolean; signal?: AbortSignal } = {},
  ): Promise<ArkmeGroupMemberRemoveResult> {
    if (sourceRef.trim() === '' || memberRef.trim() === '') {
      throw new TypeError('Arkme group source and member references must not be empty')
    }
    return await this.call<ArkmeGroupMemberRemoveResult>('group.member-remove', {
      sourceRef: sourceRef.trim(), memberRef: memberRef.trim(), preventRejoin: options.preventRejoin === true,
    }, options.signal)
  }

  async listGroupJoinRestrictions(
    sourceRef: string,
    options: { cursor?: string; limit?: number; signal?: AbortSignal } = {},
  ): Promise<ArkmeGroupJoinRestrictionPage> {
    if (sourceRef.trim() === '') throw new TypeError('Arkme group source reference must not be empty')
    return await this.call<ArkmeGroupJoinRestrictionPage>('group.join-restrictions', {
      sourceRef: sourceRef.trim(),
      ...(options.cursor === undefined ? {} : { cursor: options.cursor.trim() }),
      ...(options.limit === undefined ? {} : { limit: options.limit }),
    }, options.signal)
  }

  async setGroupJoinRestriction(
    sourceRef: string,
    memberRef: string,
    restricted: boolean,
    signal?: AbortSignal,
  ): Promise<ArkmeGroupJoinRestrictionMutationResult> {
    if (sourceRef.trim() === '' || memberRef.trim() === '' || typeof restricted !== 'boolean') {
      throw new TypeError('Arkme group source, member reference, and restriction are required')
    }
    return await this.call<ArkmeGroupJoinRestrictionMutationResult>('group.join-restriction.set', {
      sourceRef: sourceRef.trim(), memberRef: memberRef.trim(), restricted,
    }, signal)
  }

  async listGroupBots(sourceRef: string, signal?: AbortSignal): Promise<ArkmeGroupBotCandidateList> {
    if (sourceRef.trim() === '') throw new TypeError('Arkme group source reference must not be empty')
    return await this.call<ArkmeGroupBotCandidateList>('group.bots', { sourceRef }, signal)
  }

  async addGroupBot(sourceRef: string, botRef: string, signal?: AbortSignal): Promise<ArkmeGroupBotAddResult> {
    if (sourceRef.trim() === '' || botRef.trim() === '') {
      throw new TypeError('Arkme group source and Bot references must not be empty')
    }
    return await this.call<ArkmeGroupBotAddResult>('group.bot.add', { sourceRef, botRef }, signal)
  }

  async removeGroupBot(sourceRef: string, botRef: string, signal?: AbortSignal): Promise<ArkmeGroupBotAddResult> {
    if (sourceRef.trim() === '' || botRef.trim() === '') {
      throw new TypeError('Arkme group source and Bot references must not be empty')
    }
    return await this.call<ArkmeGroupBotAddResult>('group.bot.remove', { sourceRef, botRef }, signal)
  }

  async messageSyncStatus(signal?: AbortSignal): Promise<ArkmeMessageSyncProgress> {
    if ((await this.capabilities(signal)).features.accountMessageSync !== true) throw new ArkmeClientError({ code: 'CAPABILITY_UNSUPPORTED', message: '当前 Provider 不支持账号消息同步', retryable: false })
    return this.call('chat.sync.status', {}, signal)
  }

  async retryMessageSync(signal?: AbortSignal): Promise<ArkmeMessageSyncProgress> {
    if ((await this.capabilities(signal)).features.accountMessageSync !== true) throw new ArkmeClientError({ code: 'CAPABILITY_UNSUPPORTED', message: '当前 Provider 不支持账号消息同步', retryable: false })
    return this.call('chat.sync.retry', {}, signal)
  }

  /** One bounded subscription per SDK instance; returned dispose/AbortSignal releases it. No polling. */
  observeMessageSync(changed: (progress: ArkmeMessageSyncProgress) => void, options: { signal?: AbortSignal; onError?: (error: unknown) => void } = {}): () => void {
    if (getMessageSyncState(this).observers.size >= 64) throw new Error('Message sync observer capacity exceeded')
    const controller = new AbortController()
    let active = true
    const listener = (progress: ArkmeMessageSyncProgress) => { if (active) changed(progress) }
    getMessageSyncState(this).observers.add(listener)
    const stop = () => {
      if (!active) return
      active = false; controller.abort(); options.signal?.removeEventListener('abort', stop); getMessageSyncState(this).observers.delete(listener)
      if (!getMessageSyncState(this).observers.size) { getMessageSyncState(this).connection?.close(); getMessageSyncState(this).connection = undefined; getMessageSyncState(this).sequence++ }
    }
    options.signal?.addEventListener('abort', stop, { once: true })
    if (options.signal?.aborted) { stop(); return stop }
    const sequence = getMessageSyncState(this).sequence
    void this.messageSyncStatus(controller.signal).then(progress => {
      if (!active) return
      if (sequence === getMessageSyncState(this).sequence) listener(progress)
      if (!getMessageSyncState(this).connection) getMessageSyncState(this).connection = connectArkmeRealtime({
        onOpen: () => {}, onDisconnect: () => {},
        onMessage: event => {
          try {
            const update = JSON.parse(event.data) as import('../../types.js').ArkmeChatClientEvent
            if (update.type === 'message-sync-progress') {
              getMessageSyncState(this).sequence++
              for (const notify of getMessageSyncState(this).observers) { try { notify(update.progress) } catch { /* A consumer cannot disrupt another listener. */ } }
            } else if (update.type === 'reconcile') {
              const sequence = ++getMessageSyncState(this).sequence
              void this.messageSyncStatus().then(progress => {
                if (!getMessageSyncState(this).connection || sequence !== getMessageSyncState(this).sequence) return
                for (const notify of getMessageSyncState(this).observers) { try { notify(progress) } catch { /* Consumer isolation. */ } }
              }).catch(error => options.onError?.(error))
            }
          } catch (error) { options.onError?.(error) }
        },
      }, `${getSdkInternals(this).route}/events`)
    }).catch(error => { if (active) { options.onError?.(error); stop() } })
    return stop
  }

  /** Resolves only after server acknowledgement. source-read-pending means the Host saved the observed cursor for recovery. */
  async markSourceRead(sourceRef: string, readSequence: number, signal?: AbortSignal): Promise<ArkmeSourceReadResult> {
    if ((await this.capabilities(signal)).features.durableChatReadCursor !== true) {
      throw new ArkmeClientError({ code: 'CAPABILITY_UNSUPPORTED', message: '当前 Provider 不支持已读游标的离线恢复', retryable: false })
    }
    return await this.call('source.mark-read', { sourceRef, readSequence }, signal)
  }

  async readChatTimeline(sourceRef: string, query: import('../../unified-chat-timeline.js').ArkmeUnifiedTimelineQuery = {}, signal?: AbortSignal): Promise<ArkmeTimelinePage> {
    const features = (await this.capabilities(signal)).features
    if (features.unifiedChatTimeline !== true || (query.reconcile || query.anchorId) && features.durableChatTimeline !== true) throw new ArkmeClientError({ code: 'CAPABILITY_UNSUPPORTED', message: '当前 Provider 不支持所请求的聊天时间线能力', retryable: false })
    return await this.readSource(sourceRef, { cursor: { unified: query }, ...(query.limit === undefined ? {} : { limit: query.limit }), ...(signal === undefined ? {} : { signal }) })
  }

  async readSource(
    sourceRef: string,
    options: { limit?: number; cursor?: ArkmeTimelineCursor; signal?: AbortSignal; background?: boolean } = {},
  ): Promise<ArkmeTimelinePage> {
    if (sourceRef.trim() === '') throw new TypeError('Arkme source reference must not be empty')
    return await this.call<ArkmeTimelinePage>('source.timeline', {
      sourceRef,
      ...(options.limit === undefined ? {} : { limit: options.limit }),
      ...(options.cursor === undefined ? {} : { cursor: options.cursor }),
      ...(options.background === true ? { background: true } : {}),
    }, options.signal)
  }

  async readSourceAround(
    sourceRef: string,
    itemUid: string,
    recordOwnerUserId: RecordOwnerId,
    options: { beforeLimit?: number; afterLimit?: number; signal?: AbortSignal; deferBotProfiles?: boolean } = {},
  ): Promise<ArkmeTimelineAroundPage> {
    if (sourceRef.trim() === '' || itemUid.trim() === '' || recordOwnerId(recordOwnerUserId) === 0) {
      throw new TypeError('Arkme timeline around requires a source, record uid, and record owner')
    }
    return await this.call<ArkmeTimelineAroundPage>('source.timeline-around', {
      sourceRef,
      itemUid,
      recordOwnerUserId,
      ...(options.beforeLimit === undefined ? {} : { beforeLimit: options.beforeLimit }),
      ...(options.afterLimit === undefined ? {} : { afterLimit: options.afterLimit }),
      ...(options.deferBotProfiles === true ? { deferBotProfiles: true } : {}),
    }, options.signal)
  }

  async messageReadReceiptSummaries(
    sourceRef: string,
    items: readonly ArkmeMessageReadReceiptQueryItem[],
    signal?: AbortSignal,
  ): Promise<ArkmeMessageReadReceiptSummaryList> {
    const normalizedSourceRef = sourceRef.trim()
    if (normalizedSourceRef === '' || items.length < 1 || items.length > ARKME_MESSAGE_READ_RECEIPT_MAX_ITEMS) {
      throw new TypeError(`Arkme message read receipts require one source and 1-${String(ARKME_MESSAGE_READ_RECEIPT_MAX_ITEMS)} messages`)
    }
    const seen = new Set<string>()
    const normalizedItems = items.map(item => {
      const itemUid = item.itemUid.trim()
      const sequence = Math.trunc(item.sequence)
      const key = `${itemUid}\u0000${String(sequence)}`
      if (itemUid === '' || !Number.isSafeInteger(item.sequence) || sequence <= 0 || seen.has(key)) {
        throw new TypeError('Arkme message read receipt item identity is invalid or duplicated')
      }
      seen.add(key)
      return { itemUid, sequence }
    })
    return await this.call<ArkmeMessageReadReceiptSummaryList>(
      'source.read-receipts.summary-list',
      { sourceRef: normalizedSourceRef, items: normalizedItems },
      signal,
    )
  }

  async messageReadReceiptDetail(
    sourceRef: string,
    itemUid: string,
    sequence: number,
    signal?: AbortSignal,
    options: { basicOnly?: boolean } = {},
  ): Promise<ArkmeMessageReadReceiptDetail> {
    const normalizedSourceRef = sourceRef.trim()
    const normalizedItemUid = itemUid.trim()
    if (normalizedSourceRef === '' || normalizedItemUid === '' || !Number.isSafeInteger(sequence) || sequence <= 0) {
      throw new TypeError('Arkme group message read receipt identity is invalid')
    }
    return await this.call<ArkmeMessageReadReceiptDetail>(
      'source.read-receipts.detail',
      { sourceRef: normalizedSourceRef, itemUid: normalizedItemUid, sequence, ...(options.basicOnly === undefined ? {} : { basicOnly: options.basicOnly }) },
      signal,
    )
  }

  async sendText(
    sourceRef: string,
    textContent: string,
    options: {
      recordUid?: string
      relationUid?: string
      representation?: TeamRepresentationSelection; sendAtMillis?: number; agentAuthored?: boolean
      teamMentions?: readonly import('../../types.js').ArkmeTeamMentionInput[]
      humanMentions?: readonly ArkmeHumanMentionInput[]
      botMentions?: readonly ArkmeBotMentionInput[]
      botRefs?: readonly string[]
      expectedUserId?: number
      textFormat?: 'plain' | 'markdown'
      signal?: AbortSignal
    } = {},
  ): Promise<ArkmeSourceSendResult> {
    if (sourceRef.trim() === '' || textContent.trim() === '') {
      throw new TypeError('Arkme source reference and text must not be empty')
    }
    if (options.textFormat !== undefined && options.textFormat !== 'plain' && options.textFormat !== 'markdown') {
      throw new TypeError('Invalid Arkme textFormat')
    }
    if (options.textFormat === 'markdown') {
      const scoped = AbortSignal.any([getSdkInternals(this).requestLifetime.signal, ...(options.signal ? [options.signal] : [])])
      scoped.throwIfAborted()
      if ((await this.capabilities(scoped)).features.markdownTextSendV1 !== true) {
        throw new ArkmeClientError({
          code: 'CAPABILITY_UNSUPPORTED',
          message: '当前 Provider 不支持 Markdown 文本发送，请升级或开启 Markdown 能力',
          retryable: false,
        })
      }
      scoped.throwIfAborted()
    }
    return await this.call<ArkmeSourceSendResult>('source.send-text', {
      sourceRef,
      textContent,
      recordUid: options.recordUid ?? crypto.randomUUID(),
      relationUid: options.relationUid ?? crypto.randomUUID(),
      ...(options.representation===undefined?{}:{representation:options.representation}),
      ...(options.sendAtMillis===undefined?{}:{sendAtMillis:options.sendAtMillis}),
      ...(options.agentAuthored === true ? { agentAuthored: true } : {}),
      ...(options.teamMentions === undefined ? {} : { teamMentions: options.teamMentions }),
      ...(options.humanMentions === undefined ? {} : { humanMentions: options.humanMentions }),
      ...(options.botMentions === undefined ? {} : { botMentions: options.botMentions }),
      ...(options.botRefs === undefined ? {} : { botRefs: options.botRefs }),
      ...(options.textFormat === undefined ? {} : { textFormat: options.textFormat }),
      ...expectedUserIdParam(options.expectedUserId),
    }, options.signal)
  }

  async copyMessageLink(
    sourceRef: string,
    actionRefs: readonly string[],
    signal?: AbortSignal,
  ): Promise<ArkmeMessageCopyLinkResult> {
    const refs = actionRefs.map(value => value.trim()).filter(value => value !== '')
    if (sourceRef.trim() === '' || refs.length === 0 || refs.length > 100 || new Set(refs).size !== refs.length) {
      throw new TypeError('Arkme message link action references must be 1-100 unique values')
    }
    return await this.call<ArkmeMessageCopyLinkResult>('source.message-copy-link', { sourceRef, actionRefs: refs }, signal)
  }

  async sharedRecordingDetail(detailRef: string, options: { sourceRef?: string; signal?: AbortSignal } = {}): Promise<import('../../types.js').ArkmeSharedRecordingPreview> {
    if (!detailRef.trim() || detailRef.length > 4096) throw new TypeError('Arkme shared recording reference is invalid')
    return this.call('source.shared-recording-detail', { detailRef: detailRef.trim(), ...(options.sourceRef === undefined ? {} : { sourceRef: options.sourceRef }) }, options.signal)
  }

  async reportMessage(
    messageRef: string,
    reportType: ArkmeMessageReportType,
    options: { sourceRef?:string;reason?: string; requestUid?: string; signal?: AbortSignal } = {},
  ): Promise<ArkmeMessageReportResult> {
    const normalizedMessageRef = messageRef.trim()
    const reason = options.reason?.trim() ?? ''
    if (normalizedMessageRef === '' || normalizedMessageRef.length > 4_096) {
      throw new TypeError('Arkme message reference must not be empty or exceed 4096 characters')
    }
    if (![1, 2, 3, 4].includes(reportType) || (reportType === 4 && reason === '') || [...reason].length > 500) {
      throw new TypeError('Arkme message report type or reason is invalid')
    }
    const requestUid = (options.requestUid ?? crypto.randomUUID()).trim().toLowerCase()
    if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/.test(requestUid)) {
      throw new TypeError('Arkme message report request UID is invalid')
    }
    return await this.call<ArkmeMessageReportResult>('source.message-report', {
      messageRef: normalizedMessageRef,
      reportType,
      ...(options.sourceRef===undefined?{}:{sourceRef:options.sourceRef}),
      ...(reason === '' ? {} : { reason }),
      requestUid,
    }, options.signal)
  }

  async recallPolicy(target: RecallTarget, signal?: AbortSignal): Promise<RecallPolicyState> {
    await requireConversationRecall(this, signal)
    return this.call('conversation.recall-policy.query', { ...target }, signal)
  }

  async changeRecallPolicy(target: RecallTarget, command: RecallCommand, signal?: AbortSignal): Promise<RecallPolicyEvent> {
    await requireConversationRecall(this, signal)
    return this.call('conversation.recall-policy.change', { ...target, command }, signal)
  }

  async recallSnapshot(target: RecallSnapshotTarget, signal?: AbortSignal): Promise<RecallSnapshot> {
    await requireConversationRecall(this, signal)
    return this.call('conversation.recall-snapshot', { ...target }, signal)
  }

  async changeChatMessage(sourceRef: string, actionRef: string, action: 'delete' | 'recall', signal?: AbortSignal) {
    if ((await this.capabilities(signal)).features.personalMessageActionsV2 !== true) {
      throw new ArkmeClientError({ code: 'CAPABILITY_UNSUPPORTED', message: '当前 Provider 不支持本人删除或发送者撤回，请升级', retryable: false })
    }
    return await this.call<import('../../chat-message-actions.js').ChatMessageActionResult>('source.chat-message-action', { sourceRef, actionRef, action }, signal)
  }

  async withdrawGroupMessage(
    messageWithdrawalRef: string,
    signal?: AbortSignal,
    sourceRef?:string,
  ): Promise<ArkmeMessageWithdrawalResult> {
    const normalized = messageWithdrawalRef.trim()
    if (normalized === '' || normalized.length > 4_096) {
      throw new TypeError('Arkme message withdrawal reference must not be empty or exceed 4096 characters')
    }
    return await this.call<ArkmeMessageWithdrawalResult>('source.message-withdraw', {
      messageWithdrawalRef: normalized,
      ...(sourceRef===undefined?{}:{sourceRef}),
    }, signal)
  }

  async resolveMessageCopyLink(
    sid: string,
    signal?: AbortSignal,
  ): Promise<ArkmeMessageCopyLinkResolveResult> {
    const normalizedSid = sid.trim()
    if (!/^[0-9A-Za-z]{16}$/.test(normalizedSid)) {
      throw new TypeError('Arkme message copy-link sid must be 16 alphanumeric characters')
    }
    return await this.call<ArkmeMessageCopyLinkResolveResult>('source.message-copy-link.resolve', { sid: normalizedSid }, signal)
  }

  async extendMessageCopyLink(
    sid: string,
    textContent: string,
    options: { itemIndex?: number; recordUid?: string; signal?: AbortSignal } = {},
  ): Promise<ArkmeMessageCopyLinkExtendResult> {
    const normalizedSid = sid.trim()
    const text = textContent.trim()
    const itemIndex = Math.trunc(options.itemIndex ?? 0)
    if (!/^[0-9A-Za-z]{16}$/.test(normalizedSid)) {
      throw new TypeError('Arkme message copy-link sid must be 16 alphanumeric characters')
    }
    if (text === '') throw new TypeError('Arkme message copy-link extension text must not be empty')
    if (itemIndex < 0 || itemIndex >= 100) throw new TypeError('Arkme message copy-link item index must be 0-99')
    return await this.call<ArkmeMessageCopyLinkExtendResult>('source.message-copy-link.extend', {
      sid: normalizedSid,
      itemIndex,
      textContent: text,
      recordUid: options.recordUid ?? crypto.randomUUID(),
    }, options.signal)
  }

  async messageMarkCapabilities(sourceRef: string, signal?: AbortSignal): Promise<import('../../message-annotations.js').MessageUnderlineCapabilities> {
    await requireMessageTextAnchors(this, signal)
    return this.call('source.message-underline.capabilities', { sourceRef }, signal)
  }

  async messageMarks(sourceRef: string, actionRefs: readonly string[], signal?: AbortSignal): Promise<{ actionRef: string; snapshot: import('../../message-annotations.js').MessageUnderlineSnapshot }[]> {
    await requireMessageTextAnchors(this, signal)
    if (actionRefs.length < 1 || actionRefs.length > 40) throw new TypeError('Expected 1-40 signed message action references')
    return this.call('source.message-underline.list', { sourceRef, actionRefs }, signal)
  }

  async changeMessageMark(sourceRef: string, messageActionRef: string, change: import('../../message-annotations.js').MessageUnderlineChange, signal?: AbortSignal): Promise<import('../../message-annotations.js').MessageUnderlineSnapshot> {
    await requireMessageTextAnchors(this, signal)
    return this.call('source.message-underline.change', { sourceRef, messageActionRef, change }, signal)
  }

  async captureMessageQuote(sourceRef: string, messageActionRef: string, start: number, end: number, signal?: AbortSignal): Promise<import('../../message-quote.js').ArkmeMessageQuote> {
    await requireMessageTextAnchors(this, signal)
    return this.call('source.message-anchor.capture', { sourceRef, messageActionRef, start, end }, signal)
  }

  async messageQuoteCapabilities(sourceRef: string, signal?: AbortSignal): Promise<import('../../message-quote.js').ArkmeQuoteReplyCapabilities> {
    await requireMessageTextAnchors(this, signal)
    return this.call('source.message-extension.capabilities', { sourceRef }, signal)
  }

  async prepareSelectedText(input:{expectedAccountKey:string;quote:import('../../selected-text-note.js').SelectedTextNoteQuote},signal?:AbortSignal):Promise<import('../../selected-text-note.js').SelectedTextNoteQuote>{const scoped=await requireSelectedTextForward(this, signal);return this.call('selected-text.prepare',input,scoped)}

  async forwardSelectedText(input:import('../../selected-text-note.js').SelectedTextForwardInput,signal?:AbortSignal):Promise<ArkmeSourceSendResult>{const scoped=await requireSelectedTextForward(this, signal);return this.call('selected-text.forward',{...input},scoped)}

  async excerptOriginal(recordUid:string,options:{sourceRef?:string;messageActionRef?:string;signal?:AbortSignal}={}):Promise<import('../../record-excerpt.js').RecordExcerptOriginal>{const {signal,...occurrence}=options;const scoped=await requireSelectedTextForward(this, signal);return this.call('excerpt.original',{recordUid,...occurrence},scoped)}

  async sourceMessageExtensionSummaries(sourceRef: string, actionRefs: readonly string[], signal?: AbortSignal): Promise<import('../../message-extension-summary.js').ArkmeMessageExtensionSummaryItem[]> {
    const scoped = AbortSignal.any([getSdkInternals(this).requestLifetime.signal, ...(signal ? [signal] : [])])
    scoped.throwIfAborted()
    if ((await this.capabilities(scoped)).features.messageExtensionSummariesV1 !== true) throw new ArkmeClientError({ code: 'CAPABILITY_UNSUPPORTED', message: '当前 Arkme Provider 不支持完整评论汇总，请升级', retryable: false })
    if (!sourceRef.trim() || !actionRefs.length || actionRefs.length > 40 || actionRefs.some(ref => !ref.trim())) throw new TypeError('Expected authorized source and message action references')
    scoped.throwIfAborted()
    const result = await this.call<import('../../message-extension-summary.js').ArkmeMessageExtensionSummaryItem[]>('source.message-extension.summaries', { sourceRef, actionRefs }, scoped)
    scoped.throwIfAborted()
    return result
  }

  async sourceMessageExtensionContext(
    sourceRef: string,
    messageActionRef: string,
    signal?: AbortSignal,
  ): Promise<ArkmeSourceMessageExtensionContext> {
    if (sourceRef.trim() === '' || messageActionRef.trim() === '') {
      throw new TypeError('Arkme source message extension requires a source and action reference')
    }
    return await this.call<ArkmeSourceMessageExtensionContext>('source.message-extension.context', {
      sourceRef, messageActionRef,
    }, signal)
  }

  async sourceMessageThoughts(sourceRef: string, messageActionRef: string, signal?: AbortSignal): Promise<import('../../record-thought-contract.js').ArkmeRecordThoughts> {
    if (!sourceRef.trim() || !messageActionRef.trim()) throw new TypeError('Expected signed source and message references')
    await requireThoughtReplyProvider(this, signal)
    return this.call('source.message-thoughts.query', { sourceRef, messageActionRef }, signal)
  }

  async sourceMessageThoughtContinuations(sourceRef: string, messageActionRef: string, options: { cursor?: string; signal?: AbortSignal } = {}): Promise<import('../../thought-continuation.js').ArkmeThoughtContinuationPage> {
    if ((await this.capabilities(options.signal)).features.arkoThoughtContinuationsV1 !== true)
      throw new ArkmeClientError({ code: 'CAPABILITY_UNSUPPORTED', message: '当前 Arkme Provider 不支持评论续答，请升级', retryable: false })
    return this.call('source.message-thought-continuations.query', { sourceRef, messageActionRef, ...(options.cursor ? { cursor: options.cursor } : {}) }, options.signal)
  }

  async retrySourceMessageThoughtContinuation(sourceRef: string, messageActionRef: string, id: string, signal?: AbortSignal): Promise<import('../../thought-continuation.js').ArkmeThoughtContinuationPage> {
    if ((await this.capabilities(signal)).features.arkoThoughtContinuationsV1 !== true)
      throw new ArkmeClientError({ code: 'CAPABILITY_UNSUPPORTED', message: '当前 Arkme Provider 不支持评论续答，请升级', retryable: false })
    return this.call('source.message-thought-continuations.retry', { sourceRef, messageActionRef, id }, signal)
  }

  /** Read a single comment page; the existing context method reads the complete tree. */
  async sourceMessageExtensionPage(sourceRef: string, messageActionRef: string, options: { cursor?: string; signal?: AbortSignal } = {}): Promise<ArkmeSourceMessageExtensionContext> {
    if (!sourceRef.trim() || !messageActionRef.trim()) throw new TypeError('Arkme source message extension requires a source and action reference')
    return this.call('source.message-extension.context', { sourceRef, messageActionRef, paginated: true,
      ...(options.cursor ? { pageCursor: options.cursor } : {}) }, options.signal)
  }

  async extendSourceMessage(
    sourceRef: string,
    messageActionRef: string,
    textContent: string,
    options: { representation?: TeamRepresentationSelection; sendAtMillis?: number; recordUid?: string; relationUid?: string; parentRecordUid?: string; thoughtReplyRef?: string; privateThoughtReplyRef?: string; quote?: import('../../message-quote.js').ArkmeMessageQuote; fileRefs?: readonly string[]; signal?: AbortSignal } = {},
  ): Promise<ArkmeSourceMessageExtendResult> {
    if (options.thoughtReplyRef || options.privateThoughtReplyRef) await requireThoughtReplyProvider(this, options.signal)
    if (options.quote !== undefined) await requireMessageTextAnchors(this, options.signal)
    const fileRefs = [...new Set((options.fileRefs ?? []).map(value => value.trim()).filter(value => value !== ''))]
    if (sourceRef.trim() === '' || messageActionRef.trim() === '' || (textContent.trim() === '' && fileRefs.length === 0)) {
      throw new TypeError('Arkme source message extension requires a target and text or attachments')
    }
    if (fileRefs.length > 9) throw new TypeError('Arkme source message extension accepts at most 9 attachments')
    return await this.call<ArkmeSourceMessageExtendResult>('source.message-extension.extend', {
      sourceRef, messageActionRef, textContent,
      ...(options.representation === undefined ? {} : { representation: options.representation }),
      ...(options.sendAtMillis === undefined ? {} : { sendAtMillis: options.sendAtMillis }),
      recordUid: options.recordUid ?? crypto.randomUUID(),
      relationUid: options.relationUid ?? crypto.randomUUID(),
      ...(options.parentRecordUid?.trim() ? { parentRecordUid: options.parentRecordUid.trim() } : {}),
 ...(options.thoughtReplyRef ? { thoughtReplyRef: options.thoughtReplyRef } : {}),
 ...(options.privateThoughtReplyRef ? { privateThoughtReplyRef: options.privateThoughtReplyRef } : {}),
      ...(options.quote === undefined ? {} : { quote: options.quote }),
      fileRefs,
    }, options.signal)
  }

  async resolveLinkMetadata(
    url: string,
    signal?: AbortSignal,
  ): Promise<ArkmeLinkMetadata> {
    const normalizedUrl = url.trim()
    if (normalizedUrl === '' || normalizedUrl.length > 2_048) {
      throw new TypeError('Arkme link metadata URL must not be empty')
    }
    return await this.call<ArkmeLinkMetadata>('source.link-metadata.resolve', { url: normalizedUrl }, signal)
  }

  async forwardMessages(
    sourceRef: string,
    actionRefs: readonly string[],
    options: { representation?:TeamRepresentationSelection; sendAtMillis?:number; targetSourceRef?: string; recordUid?: string; relationUid?: string; commentText?: string; signal?: AbortSignal } = {},
  ): Promise<ArkmeSourceSendResult> {
    const refs = actionRefs.map(value => value.trim()).filter(value => value !== '')
    if (sourceRef.trim() === '' || refs.length === 0 || refs.length > 100 || new Set(refs).size !== refs.length) {
      throw new TypeError('Arkme forward action references must be 1-100 unique values')
    }
    return await this.call<ArkmeSourceSendResult>('source.forward-messages', {
      sourceRef,
      ...(options.representation?{representation:options.representation}:{}),
      ...(options.sendAtMillis===undefined?{}:{sendAtMillis:options.sendAtMillis}),
      ...(options.targetSourceRef === undefined || options.targetSourceRef.trim() === '' ? {} : { targetSourceRef: options.targetSourceRef.trim() }),
      actionRefs: refs,
      recordUid: options.recordUid ?? crypto.randomUUID(),
      relationUid: options.relationUid ?? crypto.randomUUID(),
      ...(options.commentText === undefined || options.commentText.trim() === '' ? {} : { commentText: options.commentText.trim() }),
    }, options.signal)
  }

  async sendRich(
    sourceRef: string,
    input: ArkmeRichSendInput,
    options: { recordUid?: string; relationUid?: string; expectedUserId?: number; signal?: AbortSignal } = {},
  ): Promise<ArkmeSourceSendResult> {
    if (sourceRef.trim() === '') throw new TypeError('Arkme source reference must not be empty')
    return await this.call<ArkmeSourceSendResult>('source.send-rich', {
      sourceRef,
      ...input,
      recordUid: options.recordUid ?? crypto.randomUUID(),
      relationUid: options.relationUid ?? crypto.randomUUID(),
      ...expectedUserIdParam(options.expectedUserId),
    }, options.signal)
  }

  async favoriteStickers(signal?: AbortSignal): Promise<ArkmeFavoriteStickerList> {
    return await this.call<ArkmeFavoriteStickerList>('favorite-stickers.list', undefined, signal)
  }

  async addFavoriteSticker(
    item: ArkmeFavoriteStickerAddInput,
    signal?: AbortSignal,
  ): Promise<ArkmeFavoriteStickerList> {
    if (item.fileAssetUid.trim() === '') throw new TypeError('Arkme favorite sticker asset must not be empty')
    return await this.call<ArkmeFavoriteStickerList>('favorite-stickers.add', { item }, signal)
  }

  async sendFavoriteSticker(
    sourceRef: string,
    fileAssetUid: string,
    options: { recordUid?: string; relationUid?: string; signal?: AbortSignal } & import('../../team-group-contract.js').TeamRepresentationSendOptions = {},
  ): Promise<ArkmeSourceSendResult> {
    if (sourceRef.trim() === '' || fileAssetUid.trim() === '') throw new TypeError('Arkme sticker destination and asset must not be empty')
    return await this.call<ArkmeSourceSendResult>('favorite-stickers.send', {
      sourceRef,
      ...(options.representation===undefined?{}:{representation:options.representation}),
      ...(options.sendAtMillis===undefined?{}:{sendAtMillis:options.sendAtMillis}),
      fileAssetUid,
      recordUid: options.recordUid ?? crypto.randomUUID(),
      relationUid: options.relationUid ?? crypto.randomUUID(),
    }, options.signal)
  }

  async manageFavoriteSticker(
    fileAssetUid: string,
    action: ArkmeFavoriteStickerManageAction,
    signal?: AbortSignal,
  ): Promise<ArkmeFavoriteStickerList> {
    if (fileAssetUid.trim() === '') throw new TypeError('Arkme favorite sticker asset must not be empty')
    return await this.call<ArkmeFavoriteStickerList>('favorite-stickers.manage', { fileAssetUid, action }, signal)
  }

  async stickerPackDetail(
    request: import('../../sticker-pack-contract.js').StickerPackDetailRequest,
    signal?: AbortSignal,
  ): Promise<import('../../sticker-pack-contract.js').StickerPackDetailResponse> {
    return await this.call('sticker-packs.detail', { ...request }, signal)
  }

  async stickerPackMarketList(
    request: import('../../sticker-pack-contract.js').StickerPackMarketListRequest = {},
    signal?: AbortSignal,
  ): Promise<import('../../sticker-pack-contract.js').StickerPackMarketListResponse> {
    return await this.call('sticker-packs.market.list', { ...request }, signal)
  }

  async stickerPackVisibilityUpdate(
    request: import('../../sticker-pack-contract.js').StickerPackVisibilityUpdateRequest,
    signal?: AbortSignal,
  ): Promise<import('../../sticker-pack-contract.js').StickerPackVisibilityUpdateResponse> {
    return await this.call('sticker-packs.visibility.update', { ...request }, signal)
  }

  async stickerPackSubscriptionsList(
    signal?: AbortSignal,
  ): Promise<import('../../sticker-pack-contract.js').StickerPackSubscriptionsListResponse> {
    return await this.call('sticker-packs.subscriptions.list', undefined, signal)
  }

  async stickerPackSubscriptionsMutate(
    request: import('../../sticker-pack-contract.js').StickerPackSubscriptionMutateRequest,
    signal?: AbortSignal,
  ): Promise<import('../../sticker-pack-contract.js').StickerPackSubscriptionMutateResponse> {
    return await this.call('sticker-packs.subscriptions.mutate', { ...request }, signal)
  }

  async stickerPackAuthorList(
    request: import('../../sticker-pack-contract.js').StickerPackAuthorListRequest,
    signal?: AbortSignal,
  ): Promise<import('../../sticker-pack-contract.js').StickerPackAuthorListResponse> {
    return await this.call('sticker-packs.author.list', { ...request }, signal)
  }

  async stickerPackDerivativesList(
    request: import('../../sticker-pack-contract.js').StickerPackDerivativesListRequest,
    signal?: AbortSignal,
  ): Promise<import('../../sticker-pack-contract.js').StickerPackDerivativesListResponse> {
    return await this.call('sticker-packs.derivatives.list', { ...request }, signal)
  }

  async stickerWorkshopJobQuery(
    request: import('../../sticker-pack-contract.js').StickerWorkshopJobQueryRequest,
    signal?: AbortSignal,
  ): Promise<import('../../sticker-pack-contract.js').StickerWorkshopJobQueryResponse> {
    return await this.call('sticker-workshop.jobs.query', { ...request }, signal)
  }

  async sendPackSticker(
    input: import('../../sticker-pack-contract.js').StickerPackSendInput,
    signal?: AbortSignal,
  ): Promise<ArkmeSourceSendResult> {
    if (input.sourceRef.trim() === '' || input.fileAssetUid.trim() === '') {
      throw new TypeError('Arkme sticker destination and asset must not be empty')
    }
    return await this.call<ArkmeSourceSendResult>('sticker-packs.send', {
      ...input,
      recordUid: input.recordUid ?? crypto.randomUUID(),
      relationUid: input.relationUid ?? crypto.randomUUID(),
    }, signal)
  }

  /** Rename one group chat via the shared Host group owner. */
  async renameGroup(
    sourceRef: string,
    title: string,
    signal?: AbortSignal,
  ): Promise<import('../../types.js').ArkmeGroupProjectionResult> {
    const normalizedRef = sourceRef.trim()
    const normalizedTitle = title.trim()
    if (normalizedRef === '') throw new TypeError('Arkme group sourceRef must not be empty')
    if (normalizedTitle === '' || Array.from(normalizedTitle).length > 80) {
      throw new TypeError('Arkme group title is invalid')
    }
    return await this.call('group.rename', { sourceRef: normalizedRef, title: normalizedTitle }, signal)
  }

  /** Read managed Bot profile settings without exposing plaintext Bot tokens. */
  async manageBotProfile(
    botRef: string,
    signal?: AbortSignal,
  ): Promise<import('../../types.js').ArkmeBotManageProfile> {
    const normalizedRef = botRef.trim()
    if (normalizedRef === '') throw new TypeError('Arkme botRef must not be empty')
    return await this.call('bots.manage.profile', { botRef: normalizedRef }, signal)
  }

  /** Update managed Bot settings. Plaintext token reveal remains intentionally blocked. */
  async updateManagedBot(
    botRef: string,
    input: {
      name: string
      description: string
      avatar?: string
      mentionEntryEnabled?: boolean
      webhookSecurity?: import('../../types.js').ArkmeBotWebhookSecurity
    },
    signal?: AbortSignal,
  ): Promise<import('../../types.js').ArkmeBotManageProfile> {
    const normalizedRef = botRef.trim()
    if (normalizedRef === '') throw new TypeError('Arkme botRef must not be empty')
    const name = input.name.trim()
    if (name === '' || Array.from(name).length > 50) throw new TypeError('Arkme Bot name must be 1-50 characters')
    const description = input.description.trim()
    if (Array.from(description).length > 200) throw new TypeError('Arkme Bot description must not exceed 200 characters')
    const avatar = input.avatar?.trim() ?? ''
    if (avatar !== '' && !isArkmeBotAvatarRef(avatar)) {
      throw new TypeError('Arkme Bot avatar must be a file_asset reference')
    }
    return await this.call('bots.manage.update', {
      botRef: normalizedRef,
      name,
      description,
      ...(avatar === '' ? {} : { avatar }),
      ...(input.mentionEntryEnabled === undefined ? {} : { mentionEntryEnabled: input.mentionEntryEnabled }),
      ...(input.webhookSecurity === undefined ? {} : { webhookSecurity: input.webhookSecurity }),
    }, signal)
  }

  /** Delete one managed Bot using its exact confirmation name. */
  async deleteManagedBot(
    botRef: string,
    confirmationName: string,
    signal?: AbortSignal,
  ): Promise<void> {
    const normalizedRef = botRef.trim()
    const normalizedName = confirmationName.trim()
    if (normalizedRef === '' || normalizedName === '') {
      throw new TypeError('Arkme botRef and confirmationName must not be empty')
    }
    await this.call('bots.manage.delete', { botRef: normalizedRef, confirmationName: normalizedName }, signal)
  }

  // Topic governance
  async createTopic(
    title: string,
    options: { parentSourceRef?: string; contextSourceRef?: string; signal?: AbortSignal } = {},
  ): Promise<import('../../types.js').ArkmeTopicCreateResult> {
    const normalizedTitle = title.trim()
    if (normalizedTitle === '') throw new TypeError('Arkme topic title must not be empty')
    return await this.call('topic.create' as ArkmePluginOperation, {
      title: normalizedTitle,
      ...(options.parentSourceRef?.trim() ? { parentSourceRef: options.parentSourceRef.trim() } : {}),
      ...(options.contextSourceRef?.trim() ? { contextSourceRef: options.contextSourceRef.trim() } : {}),
    }, options.signal)
  }

  async renameTopic(
    sourceRef: string,
    title: string,
    signal?: AbortSignal,
  ): Promise<import('../../types.js').ArkmeTopicRenameResult> {
    const normalizedRef = sourceRef.trim()
    const normalizedTitle = title.trim()
    if (normalizedRef === '' || normalizedTitle === '') {
      throw new TypeError('Arkme topic sourceRef and title must not be empty')
    }
    return await this.call('topic.rename', { sourceRef: normalizedRef, title: normalizedTitle }, signal)
  }

  async dissolveTopic(
    input: {
      sourceRef: string
      parentSourceRef?: string
      childSourceRefs?: readonly string[]
      requestId?: string
      expectedRecordCount?: number
    },
    signal?: AbortSignal,
  ): Promise<import('../../types.js').ArkmeTopicDissolveResult> {
    const sourceRef = input.sourceRef.trim()
    if (sourceRef === '') throw new TypeError('Arkme topic sourceRef must not be empty')
    return await this.call('topic.dissolve', {
      sourceRef,
      ...(input.parentSourceRef?.trim() ? { parentSourceRef: input.parentSourceRef.trim() } : {}),
      childSourceRefs: [...(input.childSourceRefs ?? [])],
      ...(input.requestId?.trim() ? { requestId: input.requestId.trim() } : {}),
      ...(input.expectedRecordCount === undefined ? {} : { expectedRecordCount: input.expectedRecordCount }),
    }, signal)
  }

  async topicDissolveStatus(
    requestId: string,
    signal?: AbortSignal,
  ): Promise<import('../../types.js').ArkmeTopicDissolveTask | null> {
    const normalizedId = requestId.trim()
    if (normalizedId === '') throw new TypeError('Arkme topic dissolve requestId must not be empty')
    return await this.call('topic.dissolve.status', { requestId: normalizedId }, signal)
  }

  async activeTopicDissolve(
    signal?: AbortSignal,
  ): Promise<import('../../types.js').ArkmeTopicDissolveTask | null> {
    return await this.call('topic.dissolve.active', undefined, signal)
  }

  async moveTopicHierarchy(
    input: {
      sourceRef: string
      currentParentSourceRef?: string
      nextParentSourceRef?: string
      insertBeforeSourceRef?: string
    },
    signal?: AbortSignal,
  ): Promise<import('../../types.js').ArkmeTopicHierarchyMoveResult> {
    const sourceRef = input.sourceRef.trim()
    if (sourceRef === '') throw new TypeError('Arkme topic sourceRef must not be empty')
    return await this.call('topic.hierarchy.move', {
      sourceRef,
      ...(input.currentParentSourceRef?.trim() ? { currentParentSourceRef: input.currentParentSourceRef.trim() } : {}),
      ...(input.nextParentSourceRef?.trim() ? { nextParentSourceRef: input.nextParentSourceRef.trim() } : {}),
      ...(input.insertBeforeSourceRef?.trim() ? { insertBeforeSourceRef: input.insertBeforeSourceRef.trim() } : {}),
    }, signal)
  }

  async listTopicCandidates(
    keyword: string,
    options: { cursor?: string; signal?: AbortSignal } = {},
  ): Promise<Pick<ArkmeSourceList, 'items' | 'hasMore' | 'nextCursor'>> {
    return await this.call('topic.candidates' as ArkmePluginOperation, {
      keyword: keyword.trim(),
      ...(options.cursor?.trim() ? { cursor: options.cursor.trim() } : {}),
    }, options.signal)
  }

  async hiddenTopicSource(
    sourceRef: string,
    signal?: AbortSignal,
  ): Promise<ArkmeSourceItem | null> {
    const normalizedRef = sourceRef.trim()
    if (normalizedRef === '') throw new TypeError('Arkme topic sourceRef must not be empty')
    return await this.call('topic.hidden-source', { sourceRef: normalizedRef }, signal)
  }

  // DingTalk bound records (dingtalk.bound.upgrade is intentionally blocked: requires raw counterpartUserId)
  async dingTalkBoundStatus(
    bindingIds: readonly string[],
    signal?: AbortSignal,
  ): Promise<import('../../types.js').ArkmeDingTalkBoundStatusItem[]> {
    const normalized = bindingIds.map(id => id.trim()).filter(Boolean)
    if (normalized.length === 0) return []
    return await this.call('dingtalk.bound.status', { bindingIds: normalized }, signal)
  }

  async dingTalkBoundListBySession(
    sourceRef: string,
    signal?: AbortSignal,
  ): Promise<import('../../types.js').ArkmeDingTalkBoundStatusItem[]> {
    const normalizedRef = sourceRef.trim()
    if (normalizedRef === '') throw new TypeError('Arkme session sourceRef must not be empty')
    return await this.call('dingtalk.bound.list-by-session', { sourceRef: normalizedRef }, signal)
  }

  async dingTalkBoundListBySpeaker(
    speakerRef: string,
    signal?: AbortSignal,
  ): Promise<import('../../types.js').ArkmeDingTalkBoundStatusItem[]> {
    const normalizedRef = speakerRef.trim()
    if (normalizedRef === '') throw new TypeError('Arkme speakerRef must not be empty')
    return await this.call('dingtalk.bound.list-by-speaker', { speakerRef: normalizedRef }, signal)
  }

  async dingTalkBoundMessages(
    params: { bindingId: string; q?: string; from?: number; to?: number; cursor?: string; limit?: number },
    signal?: AbortSignal,
  ): Promise<import('../../types.js').ArkmeDingTalkBoundMessagesPage> {
    const bindingId = params.bindingId.trim()
    if (bindingId === '') throw new TypeError('Arkme DingTalk bindingId must not be empty')
    return await this.call('dingtalk.bound.messages', {
      bindingId,
      ...(params.q?.trim() ? { q: params.q.trim() } : {}),
      ...(params.from === undefined ? {} : { from: params.from }),
      ...(params.to === undefined ? {} : { to: params.to }),
      ...(params.cursor?.trim() ? { cursor: params.cursor.trim() } : {}),
      ...(params.limit === undefined ? {} : { limit: params.limit }),
    }, signal)
  }

  async dingTalkBoundPeerAction(
    bindingId: string,
    action: import('../../types.js').ArkmeDingTalkPeerAction,
    signal?: AbortSignal,
  ): Promise<import('../../types.js').ArkmeDingTalkBoundStatusItem> {
    const normalizedId = bindingId.trim()
    if (normalizedId === '') throw new TypeError('Arkme DingTalk bindingId must not be empty')
    if (action !== 'hide' && action !== 'unhide' && action !== 'report_wrong_person') {
      throw new TypeError('Arkme DingTalk peer action is invalid')
    }
    return await this.call('dingtalk.bound.peer-action', { bindingId: normalizedId, action }, signal)
  }

  async dingTalkBoundUnbind(
    bindingId: string,
    signal?: AbortSignal,
  ): Promise<void> {
    const normalizedId = bindingId.trim()
    if (normalizedId === '') throw new TypeError('Arkme DingTalk bindingId must not be empty')
    await this.call('dingtalk.bound.unbind', { bindingId: normalizedId }, signal)
  }

  // Docs safe link preview & notifications (docs.open SSO handoff is intentionally blocked)
  async previewDocsLink(
    url: string,
    signal?: AbortSignal,
  ): Promise<import('../../docs-contract.js').ArkmeDocsLinkPreview | null> {
    const trimmed = url.trim()
    if (trimmed === '') throw new TypeError('Arkme docs url must not be empty')
    return await this.call('docs.link.preview' as ArkmePluginOperation, { url: trimmed }, signal)
  }

  async docsNotificationSummary(
    accountKey?: string,
    signal?: AbortSignal,
  ): Promise<import('../../docs-contract.js').ArkmeDocsNotificationSummary> {
    const normalizedKey = accountKey?.trim()
    return await this.call(
      'docs.notifications.summary' as ArkmePluginOperation,
      normalizedKey ? { accountKey: normalizedKey } : undefined,
      signal,
    )
  }

  async listDocsNotifications(
    input: { unreadOnly?: boolean; limit?: number; accountKey?: string } = {},
    signal?: AbortSignal,
  ): Promise<import('../../docs-contract.js').ArkmeDocsNotificationPage> {
    const normalizedKey = input.accountKey?.trim()
    return await this.call('docs.notifications.list' as ArkmePluginOperation, {
      ...(input.unreadOnly === true ? { unreadOnly: true } : {}),
      ...(input.limit === undefined ? {} : { limit: input.limit }),
      ...(normalizedKey ? { accountKey: normalizedKey } : {}),
    }, signal)
  }

  async markDocsNotificationsRead(
    input: { notificationIds?: readonly string[]; threadId?: string; markAll?: boolean; accountKey?: string } = {},
    signal?: AbortSignal,
  ): Promise<{ updatedCount: number }> {
    const notificationIds = input.notificationIds?.map(id => id.trim()).filter(Boolean)
    const threadId = input.threadId?.trim()
    const markAll = input.markAll === true
    if (!notificationIds?.length && !threadId && !markAll) {
      throw new TypeError('markDocsNotificationsRead requires notificationIds, threadId, or markAll')
    }
    const normalizedKey = input.accountKey?.trim()
    return await this.call('docs.notifications.mark-read' as ArkmePluginOperation, {
      ...(notificationIds?.length ? { notificationIds } : {}),
      ...(threadId ? { threadId } : {}),
      ...(markAll ? { markAll: true } : {}),
      ...(normalizedKey ? { accountKey: normalizedKey } : {}),
    }, signal)
  }
}
