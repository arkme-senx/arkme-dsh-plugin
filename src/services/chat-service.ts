// PARITY_SPEC: docs/feature-parity/background-sound-progressive-status.md@v1 | docs/feature-parity/member-join-display-name.md@v1 | docs/feature-parity/historical-sender-avatar.md@v2 | docs/feature-parity/desktop-proxy-im-latency.md@v3
import { ChatReadRecovery } from '../chat-read-recovery.js'
import type { StickerPackSendInput } from '../sticker-pack-contract.js'
import type { RecallCommand } from '../conversation-recall.js'
import type { PendingAttachment } from './progressive-attachments.js'
import type { RecordExcerpt } from '../record-excerpt.js'
import type { TeamRepresentationSelection } from '../team-group-contract.js'
import type { PersonRecordSourcesPage } from '../person-records.js'
import type { ArkmeTimelineMemberJoinEvent } from '../unified-chat-timeline.js'
import type { ArkmeMessageQuote } from '../message-quote.js'
import type { MessageUnderlineChange } from '../message-annotations.js'
import type { ResolvedMentions } from './mention-metadata-codec.js'
import type { RecordEditHistoryTarget } from './record-edit-history-service.js'
import type { RecordOwnerId } from '../record-owner-id.js'
import type { BotDisplayProfiles, BotDisplayProfilesReader } from '../chat-sender-display.js'
import { RuntimeBotDisplayProfilesReader } from './chat-sender-display-reader.js'
import { CallHistoryService } from './call-history-service.js'
import { MemberEventService } from './member-event-service.js'
import type { ArkmeSessionCredentials } from '../keychain-store.js'
import type { ArkmeChatNotificationResult, ArkmeConversationMemberList, ArkmeConversationMemberPage, ArkmeConversationMemberPresentation, ArkmeConversationMemberCache, ArkmeConversationMemberRecordMode, ArkmeConversationMemberRecordPage, ArkmeTeamMentionInput, ArkmeBotMentionInput, ArkmeBotConversation, ArkmeBotConversationReadResult, ArkmeBotConversationSendResult, ArkmeBotNotificationPreference, ArkmeDirectTextSendResult, ArkmeFavoriteStickerList, ArkmeFavoriteStickerAddInput, ArkmeFavoriteStickerManageAction, ArkmeGroupMemberPresenceBatch, ArkmeGroupJoinRestrictionMutationResult, ArkmeGroupJoinRestrictionPage, ArkmeGroupSelfNickname, ArkmeGroupMemberRemoveResult, ArkmeHumanMentionInput, ArkmeLongArticleDetail, ArkmeLongArticleDraft, ArkmeMessageCopyLinkExtendResult, ArkmeMessageCopyLinkExtensionItem, ArkmeMessageCopyLinkResult, ArkmeMessageCopyLinkResolveResult, ArkmeMessageSnapshotDetail, ArkmeMessageReadReceiptDetail, ArkmeMessageReadReceiptQueryItem, ArkmeMessageReadReceiptSummaryList, ArkmeMessageReportResult, ArkmeMessageWithdrawalResult, ArkmeOfficialAuthorProfile, ArkmeOpenPrivateChatResult, ArkmeRichSendInput, ArkmeRecordCaptureContext, ArkmeRecordLocationCapture, ArkmeSourceItem, ArkmeSourceReadResult, ArkmeSourceSendResult, ArkmeSourceMessageExtendResult, ArkmeSourceMessageExtensionContext, ArkmeSharedRecordingPreview, ArkmeTimelineCursor, ArkmeTimelineAroundPage, ArkmeTimelineItem, ArkmeTimelineMentionTarget, ArkmeTimelinePage, ArkmeUploadedAsset } from '../types.js'
import { ArkoService } from './arko-service.js'
import { BotService } from './bot-service.js'
import { GroupAiPolishService } from './group-ai-polish-service.js'
import { MediaService, type ArkmeMediaDescriptor, type ArkmeChatMediaSource } from './media-service.js'
import { MessageActionService } from './message-action-service.js'
import { ProfileService } from './profile-service.js'
import { ArkmePrivacyVisibilityService } from './privacy-visibility.js'
import { RecordService } from './record-service.js'
import type { ArkmeRelatedQuickNoteSourceLocator } from './related-quick-note-service.js'
import { ArkmePluginError, ServiceRuntime } from './service.js'
import { SourceService, type ArkmeSourceRefPayload } from './source-service.js'
import * as timelineReader from './chat-service/timeline-reader.js'
import * as messageWrites from './chat-service/message-writes.js'
import * as topicAndExtensions from './chat-service/topic-and-extensions.js'
import * as membershipAndReads from './chat-service/membership-and-reads.js'
import * as messageStateAndTokens from './chat-service/message-state-and-tokens.js'
import type {
  ArkmeChatHumanMentionRefPayload,
  ArkmeChatMemberRefPayload,
  ArkmeChatRealtimePort,
  ArkmeExtensionMediaProjection,
  ArkmeJoinRestrictionCursorPayload,
  ArkmeMessageActionRefPayload,
  ArkmeMessageRefPayload,
  ArkmeSentMessageActionInput,
} from './chat-service/shared.js'

export {
  arkmeRichContentPayload,
  arkmeReconcileCreationBackgroundPayload,
  arkmeSnapshotBackgroundSoundState,
  favoriteStickerPersistenceItem,
  projectArkmeConversationMemberJoinEvents,
  type ArkmeChatRealtimePort,
} from './chat-service/shared.js'

type ChatServiceHost = timelineReader.TimelineReaderHost
  & messageWrites.MessageWritesHost
  & topicAndExtensions.TopicAndExtensionsHost
  & membershipAndReads.MembershipAndReadsHost
  & messageStateAndTokens.MessageStateAndTokensHost

const CHAT_SERVICE_HOSTS = new WeakMap<object, ChatServiceHost>()

export class ChatService {
  readonly readRecovery?: ChatReadRecovery<ArkmeSourceReadResult>
  readonly memberEvents: MemberEventService
  private favoriteStickerMutationTail: Promise<void> = Promise.resolve()

  private async serializeFavoriteStickerMutation<T>(work: () => Promise<T>): Promise<T> {
    const pending = this.favoriteStickerMutationTail.then(work)
    this.favoriteStickerMutationTail = pending.then(() => undefined, () => undefined)
    return await pending
  }

  private static hostOf(self: ChatService): ChatServiceHost {
    const cached = CHAT_SERVICE_HOSTS.get(self)
    if (cached !== undefined) return cached
    const adapter: ChatServiceHost = {
      get runtime() { return self.runtime },
      get source() { return self.source },
      get profile() { return self.profile },
      get media() { return self.media },
      get record() { return self.record },
      get bot() { return self.bot },
      get arko() { return self.arko },
      get aiPolish() { return self.aiPolish },
      get realtime() { return self.realtime },
      get privacy() { return self.privacy },
      get messageActions() { return self.messageActions },
      get callHistory() { return self.callHistory },
      get senderProfiles() { return self.senderProfiles },
      get forwardToTeam() { return self.forwardToTeam },
      get readRecovery() { return self.readRecovery },
      get memberEvents() { return self.memberEvents },
      serializeFavoriteStickerMutation: work => self.serializeFavoriteStickerMutation(work),
      advanceChatReadCursor: (...args) => self.advanceChatReadCursor(...args),
      confirmSourceSend: (...args) => self.confirmSourceSend(...args),
      delegatedMediaSource: (...args) => self.delegatedMediaSource(...args),
      favoriteStickers: (...args) => self.favoriteStickers(...args),
      forwardClientRequestId: (...args) => self.forwardClientRequestId(...args),
      forwardReferencesOrderedForCommand: (...args) => self.forwardReferencesOrderedForCommand(...args),
      forwardSourceItemBody: (...args) => self.forwardSourceItemBody(...args),
      groupBotMentionSend: (...args) => self.groupBotMentionSend(...args),
      hydrateExtensionMedia: (...args) => self.hydrateExtensionMedia(...args),
      hydrateTimelineExtensionParents: (...args) => self.hydrateTimelineExtensionParents(...args),
      hydrateUploadedExtension: (...args) => self.hydrateUploadedExtension(...args),
      memberRead: (...args) => self.memberRead(...args),
      mentionContentPayload: (...args) => self.mentionContentPayload(...args),
      messageActionRefPayload: (...args) => self.messageActionRefPayload(...args),
      openChatHumanMentionRef: (...args) => self.openChatHumanMentionRef(...args),
      openChatMemberRef: (...args) => self.openChatMemberRef(...args),
      openJoinRestrictionCursor: (...args) => self.openJoinRestrictionCursor(...args),
      openMessageActionRef: (...args) => self.openMessageActionRef(...args),
      openMessageActionRefs: (...args) => self.openMessageActionRefs(...args),
      openMessageRef: (...args) => self.openMessageRef(...args),
      openPrivateChatFromUser: (...args) => self.openPrivateChatFromUser(...args),
      openSignedOpaquePayload: (...args) => self.openSignedOpaquePayload(...args),
      pageSourceMembers: (...args) => self.pageSourceMembers(...args),
      personRecordsPage: (...args) => self.personRecordsPage(...args),
      postChatTextRecord: (...args) => self.postChatTextRecord(...args),
      projectChatTimelineItems: (...args) => self.projectChatTimelineItems(...args),
      rawChatMembers: (...args) => self.rawChatMembers(...args),
      recordEditHistoryTarget: (...args) => self.recordEditHistoryTarget(...args),
      requireThoughtReplyCapability: (...args) => self.requireThoughtReplyCapability(...args),
      resolveMentions: (...args) => self.resolveMentions(...args),
      resolveMessageCopyLink: (...args) => self.resolveMessageCopyLink(...args),
      scopedMessageSource: (...args) => self.scopedMessageSource(...args),
      sealChatHumanMentionRef: (...args) => self.sealChatHumanMentionRef(...args),
      sealChatMemberRef: (...args) => self.sealChatMemberRef(...args),
      sealJoinRestrictionCursor: (...args) => self.sealJoinRestrictionCursor(...args),
      sealMessageActionRef: (...args) => self.sealMessageActionRef(...args),
      sealMessageRef: (...args) => self.sealMessageRef(...args),
      sealMessageWithdrawalRef: (...args) => self.sealMessageWithdrawalRef(...args),
      sendChatSourceTextRaw: (...args) => self.sendChatSourceTextRaw(...args),
      sendPersonalRecordCreate: (...args) => self.sendPersonalRecordCreate(...args),
      sendSourceExcerpt: (...args) => self.sendSourceExcerpt(...args),
      sendSourceText: (...args) => self.sendSourceText(...args),
      sourceMembersPresentation: (...args) => self.sourceMembersPresentation(...args),
      sourceMessageExtensionCapabilities: (...args) => self.sourceMessageExtensionCapabilities(...args),
      sourceUnderlineCapabilities: (...args) => self.sourceUnderlineCapabilities(...args),
      timelineExtensionProjection: (...args) => self.timelineExtensionProjection(...args),
      timelineMentionTargets: (...args) => self.timelineMentionTargets(...args),
      validateForwardReferences: (...args) => self.validateForwardReferences(...args),
      validateQuoteReply: (...args) => self.validateQuoteReply(...args),
      withConfirmedSendReferences: (...args) => self.withConfirmedSendReferences(...args),
      withPersonalRecordCapabilities: (...args) => self.withPersonalRecordCapabilities(...args),
      withRecordMessageActionRef: (...args) => self.withRecordMessageActionRef(...args),
    }
    CHAT_SERVICE_HOSTS.set(self, adapter)
    return adapter
  }

  constructor(
    private readonly runtime: ServiceRuntime,
    private readonly source: SourceService,
    private readonly profile: ProfileService,
    private readonly media: MediaService,
    private readonly record: RecordService,
    private readonly bot: BotService,
    private readonly arko: ArkoService,
    private readonly aiPolish: GroupAiPolishService,
    private readonly realtime: ArkmeChatRealtimePort,
    private readonly privacy = new ArkmePrivacyVisibilityService(runtime),
    private readonly messageActions?: MessageActionService,
    private readonly callHistory = new CallHistoryService(runtime, profile, media),
    private readonly senderProfiles: BotDisplayProfilesReader = new RuntimeBotDisplayProfilesReader(runtime, bot),
    private readonly forwardToTeam?: (input: import('./team-message-forward-service.js').RecordTeamForwardInput, signal?: AbortSignal) => Promise<ArkmeSourceSendResult>,
  ) {
    const readIntents = runtime.stateStore?.chatReadIntents
    if (readIntents) {
      this.readRecovery = new ChatReadRecovery(readIntents, async () => {
        const session = await runtime.accountScopedSession()
        return session ? `${runtime.config.environment}:${session.userId}` : undefined
      }, async (intent, signal) => {
        const session = await runtime.requireSession()
        if (`${runtime.config.environment}:${session.userId}` !== intent.scope) throw new ArkmePluginError('source-read-account-changed', '账号已切换', false, 409)
        const sourceRef = await source.sealSourceRef(session.userId, intent.kind, intent.chatUid, intent.kind === 'group_chat' ? '群聊' : '私聊')
        return timelineReader.advanceChatReadCursor(ChatService.hostOf(this), sourceRef, intent.chatUid, intent.readSequence, session, signal, intent)
      })
    }
    this.memberEvents = new MemberEventService(runtime, source, profile, (userId, options) => this.openPrivateChatFromUser(userId, options))
  }

  private async hydrateExtensionMedia(projections: readonly ArkmeExtensionMediaProjection[], session: ArkmeSessionCredentials, signal?: AbortSignal): Promise<ArkmeMessageCopyLinkExtensionItem[]> { return await topicAndExtensions.hydrateExtensionMedia(ChatService.hostOf(this), projections, session, signal) }

  private async hydrateUploadedExtension(extension: ArkmeMessageCopyLinkExtensionItem, assets: readonly ArkmeUploadedAsset[], session: ArkmeSessionCredentials, signal?: AbortSignal): Promise<ArkmeMessageCopyLinkExtensionItem> { return await topicAndExtensions.hydrateUploadedExtension(ChatService.hostOf(this), extension, assets, session, signal) }

  async readDirectBotConversation(botId: string, chatSessionUid: string, options: { signal?: AbortSignal } = {}): Promise<ArkmeBotConversation> { return await membershipAndReads.readDirectBotConversation(ChatService.hostOf(this), botId, chatSessionUid, options) }

  async sendDirectBotText(chatSessionUid: string, contentInput: string, options: { signal?: AbortSignal } = {}): Promise<ArkmeBotConversationSendResult> { return await membershipAndReads.sendDirectBotText(ChatService.hostOf(this), chatSessionUid, contentInput, options) }

  async conversationNotification(sourceRef: string, enabled?: boolean, signal?: AbortSignal): Promise<ArkmeChatNotificationResult> { return await membershipAndReads.conversationNotification(ChatService.hostOf(this), sourceRef, enabled, signal) }

  async directBotNotificationPreference(chatSessionUid: string, options: { signal?: AbortSignal } = {}): Promise<ArkmeBotNotificationPreference> { return await membershipAndReads.directBotNotificationPreference(ChatService.hostOf(this), chatSessionUid, options) }

  async updateDirectBotNotificationPreference(chatSessionUid: string, muted: boolean, options: { signal?: AbortSignal } = {}): Promise<ArkmeBotNotificationPreference> { return await membershipAndReads.updateDirectBotNotificationPreference(ChatService.hostOf(this), chatSessionUid, muted, options) }

  async markDirectBotRead(chatSessionUid: string, readSequence: number, options: { signal?: AbortSignal } = {}): Promise<ArkmeBotConversationReadResult> { return await membershipAndReads.markDirectBotRead(ChatService.hostOf(this), chatSessionUid, readSequence, options) }

  async cachedSourceMembers(sourceRef: string, signal?: AbortSignal): Promise<ArkmeConversationMemberCache | undefined> { return await membershipAndReads.cachedSourceMembers(ChatService.hostOf(this), sourceRef, signal) }

  async teamMemberCandidates(sourceRef: string, options: { cursor?: string; signal?: AbortSignal } = {}): Promise<import('../team-member-add-contract.js').TeamMemberCandidateSourcePage> { return await membershipAndReads.teamMemberCandidates(ChatService.hostOf(this), sourceRef, options) }

  async pageSourceMembers(sourceRef: string, options: { cursor?: string; limit?: number; signal?: AbortSignal } = {}): Promise<ArkmeConversationMemberPage> { return await membershipAndReads.pageSourceMembers(ChatService.hostOf(this), sourceRef, options) }

  async sourceMembersPresentation(sourceRef: string, memberRefs: readonly string[], options: { signal?: AbortSignal } = {}): Promise<ArkmeConversationMemberPresentation> { return await membershipAndReads.sourceMembersPresentation(ChatService.hostOf(this), sourceRef, memberRefs, options) }

  async sourceMembersPresence(sourceRef: string, memberRefs: readonly string[], options: { signal?: AbortSignal } = {}): Promise<ArkmeGroupMemberPresenceBatch> { return await membershipAndReads.sourceMembersPresence(ChatService.hostOf(this), sourceRef, memberRefs, options) }

  private async memberRead(session: ArkmeSessionCredentials, source: ArkmeSourceRefPayload, path: string, body: Record<string, unknown>, signal?: AbortSignal, cacheMs?: number): Promise<Record<string, unknown>> { return await membershipAndReads.memberRead(ChatService.hostOf(this), session, source, path, body, signal, cacheMs) }

  async listSourceMembers(sourceRef: string, options: { activeOnly?: boolean; signal?: AbortSignal } = {}): Promise<ArkmeConversationMemberList> { return await membershipAndReads.listSourceMembers(ChatService.hostOf(this), sourceRef, options) }

  async articleSearchActionRef(raw: Record<string, unknown>, sourceRef: string, signal?: AbortSignal): Promise<string> { return await membershipAndReads.articleSearchActionRef(ChatService.hostOf(this), raw, sourceRef, signal) }

  async personRecordsForIdentity(chatSessionUid: string, targetUserId: number, cursor?: string, signal?: AbortSignal) { return await membershipAndReads.personRecordsForIdentity(ChatService.hostOf(this), chatSessionUid, targetUserId, cursor, signal) }

  async personRecordsPage(sourceRef: string, memberRef: string, options: { cursor?: string; limit?: number; knownEventRefs?: readonly string[]; validateOnly?: boolean; signal?: AbortSignal } = {}): Promise<import('../person-records.js').PersonRecordsPage> { return await membershipAndReads.personRecordsPage(ChatService.hostOf(this), sourceRef, memberRef, options) }

  async personRecordsCapabilities(sourceRef: string, memberRef: string, signal?: AbortSignal) { return await membershipAndReads.personRecordsCapabilities(ChatService.hostOf(this), sourceRef, memberRef, signal) }

  async personRecordSources(sourceRef: string, memberRef: string, cursor?: string, signal?: AbortSignal): Promise<PersonRecordSourcesPage> { return await membershipAndReads.personRecordSources(ChatService.hostOf(this), sourceRef, memberRef, cursor, signal) }

  async sourceMemberRecords(sourceRef: string, memberRef: string, mode: ArkmeConversationMemberRecordMode, options: { limit?: number; beforeSequence?: number; basicPresentation?: boolean; signal?: AbortSignal } = {}): Promise<ArkmeConversationMemberRecordPage> { return await membershipAndReads.sourceMemberRecords(ChatService.hostOf(this), sourceRef, memberRef, mode, options) }

  async cachedMemberPersonId(sourceRef: string, memberRef: string, signal?: AbortSignal): Promise<RecordOwnerId> { return await membershipAndReads.cachedMemberPersonId(ChatService.hostOf(this), sourceRef, memberRef, signal) }

  async memberWorldTarget(sourceRef: string, memberRef: string, signal?: AbortSignal): Promise<{ userId: RecordOwnerId }> { return await membershipAndReads.memberWorldTarget(ChatService.hostOf(this), sourceRef, memberRef, signal) }

  async openPrivateChatFromMember(sourceRef: string, memberRef: string, options: { signal?: AbortSignal } = {}): Promise<ArkmeOpenPrivateChatResult> { return await membershipAndReads.openPrivateChatFromMember(ChatService.hostOf(this), sourceRef, memberRef, options) }

  async openPrivateChatFromUser(peerUserId: RecordOwnerId, options: { presentationDisplayName?: string; expectedViewerUserId?: number; signal?: AbortSignal } = {}): Promise<ArkmeOpenPrivateChatResult> { return await membershipAndReads.openPrivateChatFromUser(ChatService.hostOf(this), peerUserId, options) }

  async openOfficialAuthorPrivateChat(options: { signal?: AbortSignal } = {}): Promise<ArkmeOpenPrivateChatResult> { return await membershipAndReads.openOfficialAuthorPrivateChat(ChatService.hostOf(this), options) }

  async officialAuthorProfile(options: { signal?: AbortSignal } = {}): Promise<ArkmeOfficialAuthorProfile> { return await membershipAndReads.officialAuthorProfile(ChatService.hostOf(this), options) }

  async readSource(sourceRef: string, options: { limit?: number; cursor?: ArkmeTimelineCursor; signal?: AbortSignal; deferBotProfiles?: boolean } = {}): Promise<ArkmeTimelinePage> { return await timelineReader.readSource(ChatService.hostOf(this), sourceRef, options) }

  async readSourceAround(sourceRef: string, itemUid: string, recordOwnerUserId: RecordOwnerId, options: { beforeLimit?: number; afterLimit?: number; signal?: AbortSignal } = {}): Promise<ArkmeTimelineAroundPage> { return await timelineReader.readSourceAround(ChatService.hostOf(this), sourceRef, itemUid, recordOwnerUserId, options) }

  private async scopedMessageSource(reference:{chatSessionUid:string;audienceKey?:string}, session:ArkmeSessionCredentials, sourceRef?:string): Promise<ArkmeSourceRefPayload|undefined> { return await messageStateAndTokens.scopedMessageSource(ChatService.hostOf(this), reference, session, sourceRef) }

  async reportMessage(messageRef:string, reportType:1|2|3|4, options:{sourceRef?:string;reason?:string;requestUid?:string;signal?:AbortSignal}={}): Promise<ArkmeMessageReportResult> { return await messageStateAndTokens.reportMessage(ChatService.hostOf(this), messageRef, reportType, options) }

  async recallPolicy(sourceRef: string, signal?: AbortSignal) { return await messageStateAndTokens.recallPolicy(ChatService.hostOf(this), sourceRef, signal) }

  async changeRecallPolicy(sourceRef: string, command: RecallCommand, signal?: AbortSignal) { return await messageStateAndTokens.changeRecallPolicy(ChatService.hostOf(this), sourceRef, command, signal) }

  async recallSnapshot(sourceRef: string, snapshotRef: string, signal?: AbortSignal) { return await messageStateAndTokens.recallSnapshot(ChatService.hostOf(this), sourceRef, snapshotRef, signal) }

  async changeChatMessage(sourceRef: string, actionRef: string, action: 'delete' | 'recall', signal?: AbortSignal) { return await messageStateAndTokens.changeChatMessage(ChatService.hostOf(this), sourceRef, actionRef, action, signal) }

  async withdrawGroupMessage(messageWithdrawalRef:string, options:{sourceRef?:string;signal?:AbortSignal}={}): Promise<ArkmeMessageWithdrawalResult> { return await messageStateAndTokens.withdrawGroupMessage(ChatService.hostOf(this), messageWithdrawalRef, options) }

  async groupSelfNickname(sourceRef: string, signal?: AbortSignal): Promise<ArkmeGroupSelfNickname> { return await membershipAndReads.groupSelfNickname(ChatService.hostOf(this), sourceRef, signal) }

  async setGroupSelfNickname(sourceRef: string, nickname: string, signal?: AbortSignal): Promise<ArkmeGroupSelfNickname> { return await membershipAndReads.setGroupSelfNickname(ChatService.hostOf(this), sourceRef, nickname, signal) }

  async removeGroupMember(sourceRef: string, memberRef: string, options: { preventRejoin?: boolean; purgeMessages?: boolean; clientOperationUid?: string; signal?: AbortSignal } = {}): Promise<ArkmeGroupMemberRemoveResult> { return await membershipAndReads.removeGroupMember(ChatService.hostOf(this), sourceRef, memberRef, options) }

  async purgeGroupMemberMessages(sourceRef: string, options: { memberRef?: string; retroactivePurgeRef?: string; clientOperationUid?: string; signal?: AbortSignal } = {}): Promise<import('../types.js').ArkmeGroupMemberMessagesPurgeResult> { return await messageStateAndTokens.purgeGroupMemberMessages(ChatService.hostOf(this), sourceRef, options) }

  async listGroupModerationLogs(sourceRef: string, options: { cursor?: string; limit?: number; signal?: AbortSignal } = {}): Promise<import('../types.js').ArkmeGroupModerationLogPage> { return await messageStateAndTokens.listGroupModerationLogs(ChatService.hostOf(this), sourceRef, options) }

  async listGroupJoinRestrictions(sourceRef: string, options: { cursor?: string; limit?: number; signal?: AbortSignal } = {}): Promise<ArkmeGroupJoinRestrictionPage> { return await membershipAndReads.listGroupJoinRestrictions(ChatService.hostOf(this), sourceRef, options) }

  async setGroupJoinRestriction(sourceRef: string, memberRef: string, restricted: boolean, options: { signal?: AbortSignal } = {}): Promise<ArkmeGroupJoinRestrictionMutationResult> { return await membershipAndReads.setGroupJoinRestriction(ChatService.hostOf(this), sourceRef, memberRef, restricted, options) }

  async messageReadReceiptLocalCache(sourceRef: string, rawItems: readonly ArkmeMessageReadReceiptQueryItem[], options: { signal?: AbortSignal } = {}) { return await membershipAndReads.messageReadReceiptLocalCache(ChatService.hostOf(this), sourceRef, rawItems, options) }

  async readLocalChatReadReceiptsForTimeline(source: import('./source-service.js').ArkmeSourceRefPayload, session: ArkmeSessionCredentials, items: readonly ArkmeTimelineItem[], options?: { readonly cacheOnly?: boolean }) { return await membershipAndReads.readLocalChatReadReceiptsForTimeline(ChatService.hostOf(this), source, session, items, options) }

  async messageReadReceiptSummaries(sourceRef: string, rawItems: readonly ArkmeMessageReadReceiptQueryItem[], options: { signal?: AbortSignal } = {}): Promise<ArkmeMessageReadReceiptSummaryList> { return await membershipAndReads.messageReadReceiptSummaries(ChatService.hostOf(this), sourceRef, rawItems, options) }

  async messageReadReceiptDetail(sourceRef: string, itemUid: string, sequence: number, options: { signal?: AbortSignal; basicOnly?: boolean } = {}): Promise<ArkmeMessageReadReceiptDetail> { return await membershipAndReads.messageReadReceiptDetail(ChatService.hostOf(this), sourceRef, itemUid, sequence, options) }

  async copySourceMessageLink(sourceRef: string, actionRefs: readonly string[], options: { signal?: AbortSignal } = {}): Promise<ArkmeMessageCopyLinkResult> { return await topicAndExtensions.copySourceMessageLink(ChatService.hostOf(this), sourceRef, actionRefs, options) }

  async resolveMessageCopyLink(sid: string, options: { signal?: AbortSignal } = {}): Promise<ArkmeMessageCopyLinkResolveResult> { return await topicAndExtensions.resolveMessageCopyLink(ChatService.hostOf(this), sid, options) }

  async sourceMessageExtensionParent(sourceRef: string, actionRef: string, options: { signal?: AbortSignal } = {}) { return await topicAndExtensions.sourceMessageExtensionParent(ChatService.hostOf(this), sourceRef, actionRef, options) }

  async excerptOccurrence(sourceRef:string, actionRef:string, recordUid:string, signal?:AbortSignal) { return await topicAndExtensions.excerptOccurrence(ChatService.hostOf(this), sourceRef, actionRef, recordUid, signal) }

  async recordEditHistoryTarget(sourceRef: string, messageActionRef: string): Promise<RecordEditHistoryTarget> { return await topicAndExtensions.recordEditHistoryTarget(ChatService.hostOf(this), sourceRef, messageActionRef) }

  async resolveTopicRecordArchiveTarget(sourceRef: string, messageActionRef: string): Promise<{ viewerUserId: number; topicUid: string; recordUid: string; archiveRevision?: number }> { return await topicAndExtensions.resolveTopicRecordArchiveTarget(ChatService.hostOf(this), sourceRef, messageActionRef) }

  async verifyTopicRecordArchivePolicy(input: {
    session: ArkmeSessionCredentials
    topicUid: string
    recordUid: string
    action: 'archive' | 'unarchive'
    signal?: AbortSignal
  }): Promise<{ policyTopicUids: string[] }> { return await topicAndExtensions.verifyTopicRecordArchivePolicy(ChatService.hostOf(this), input) }

  async hydrateArchivedTopicRecords(input: {
    session: ArkmeSessionCredentials
    sourceRef: string
    topicUid: string
    topicTitle: string
    rawRecords: readonly Record<string, unknown>[]
    signal?: AbortSignal
  }): Promise<ArkmeTimelineItem[]> { return await topicAndExtensions.hydrateArchivedTopicRecords(ChatService.hostOf(this), input) }

  async reactionTarget(sourceRef: string, messageActionRef: string): Promise<import('./reaction-service.js').ReactionWireTarget> { return await messageStateAndTokens.reactionTarget(ChatService.hostOf(this), sourceRef, messageActionRef) }

  async reactionActorReferences(sourceRef: string, userIds: readonly number[]): Promise<Map<number, string>> { return await messageStateAndTokens.reactionActorReferences(ChatService.hostOf(this), sourceRef, userIds) }

  async reactionActorLabels(sourceRef: string, userIds: readonly number[], signal?: AbortSignal): Promise<Map<number, { remark: string; groupNickname: string }>> { return await messageStateAndTokens.reactionActorLabels(ChatService.hostOf(this), sourceRef, userIds, signal) }

  async sourceLocalMarkCapabilities(sourceRef: string) { return await messageStateAndTokens.sourceLocalMarkCapabilities(ChatService.hostOf(this), sourceRef) }

  async sourceLocalMarks(sourceRef: string, actionRefs: readonly string[]) { return await messageStateAndTokens.sourceLocalMarks(ChatService.hostOf(this), sourceRef, actionRefs) }

  async changeSourceLocalMark(sourceRef: string, actionRef: string, change: MessageUnderlineChange) { return await messageStateAndTokens.changeSourceLocalMark(ChatService.hostOf(this), sourceRef, actionRef, change) }

  async captureSourceMessageAnchor(sourceRef: string, actionRef: string, start: number, end: number): Promise<ArkmeMessageQuote> { return await messageStateAndTokens.captureSourceMessageAnchor(ChatService.hostOf(this), sourceRef, actionRef, start, end) }

  async sourceUnderlineCapabilities(sourceRef: string, signal?: AbortSignal) { return await messageStateAndTokens.sourceUnderlineCapabilities(ChatService.hostOf(this), sourceRef, signal) }

  async sourceUnderlines(sourceRef: string, actionRefs: readonly string[], signal?: AbortSignal) { return await messageStateAndTokens.sourceUnderlines(ChatService.hostOf(this), sourceRef, actionRefs, signal) }

  async changeSourceUnderline(sourceRef: string, actionRef: string, change: MessageUnderlineChange, signal?: AbortSignal) { return await messageStateAndTokens.changeSourceUnderline(ChatService.hostOf(this), sourceRef, actionRef, change, signal) }

  async sourceMessageExtensionCapabilities(sourceRef: string, signal?: AbortSignal) { return await topicAndExtensions.sourceMessageExtensionCapabilities(ChatService.hostOf(this), sourceRef, signal) }

  async requireThoughtReplyCapability(sourceRef: string, signal?: AbortSignal) { return await topicAndExtensions.requireThoughtReplyCapability(ChatService.hostOf(this), sourceRef, signal) }

  async validateQuoteReply(sourceRef: string, messageActionRef: string, value: unknown, signal?: AbortSignal) { return await topicAndExtensions.validateQuoteReply(ChatService.hostOf(this), sourceRef, messageActionRef, value, signal) }

  async sourceMessageExtensionSummaries(sourceRef: string, actionRefs: readonly string[], signal?: AbortSignal) { return await topicAndExtensions.sourceMessageExtensionSummaries(ChatService.hostOf(this), sourceRef, actionRefs, signal) }

  async sourceMessageExtensionContext(sourceRef: string, messageActionRef: string, options: { signal?: AbortSignal; paginated?: boolean; pageCursor?: string; parentRecordUid?: string } = {}): Promise<ArkmeSourceMessageExtensionContext> { return await topicAndExtensions.sourceMessageExtensionContext(ChatService.hostOf(this), sourceRef, messageActionRef, options) }

  async extendSourceMessage(sourceRef: string, messageActionRef: string, textContent: string, recordUid: string, assets: readonly ArkmeUploadedAsset[] = [], options: { relationUid?: string; parentRecordUid?: string; thoughtReplyRef?: string; privateThoughtReplyRef?: string; quote?: ArkmeMessageQuote; signal?: AbortSignal } & Pick<ArkmeRichSendInput, 'textFormat' | 'humanMentions' | 'botMentions' | 'teamMentions' | 'representation' | 'speakAsPersonal' | 'sendAtMillis'> = {}): Promise<ArkmeSourceMessageExtendResult> { return await topicAndExtensions.extendSourceMessage(ChatService.hostOf(this), sourceRef, messageActionRef, textContent, recordUid, assets, options) }

  async extendMessageCopyLink(sid: string, itemIndex: number, textContent: string, recordUid: string, options: { signal?: AbortSignal } = {}): Promise<ArkmeMessageCopyLinkExtendResult> { return await topicAndExtensions.extendMessageCopyLink(ChatService.hostOf(this), sid, itemIndex, textContent, recordUid, options) }

  async forwardSourceMessages(sourceRef: string, actionRefs: readonly string[], options: { representation?:TeamRepresentationSelection; speakAsPersonal?: boolean; targetSourceRef?: string; targetConversationRef?: string; recordUid?: string; relationUid?: string; commentText?: string; expectedUserId?: number; sendAtMillis?: number; signal?: AbortSignal } = {}): Promise<ArkmeSourceSendResult> { return await messageWrites.forwardSourceMessages(ChatService.hostOf(this), sourceRef, actionRefs, options) }

  async sendSourceExcerpt(sourceRef:string, text:string, excerpt:RecordExcerpt, options:{recordUid:string;relationUid?:string;sendAtMillis?:number;expectedUserId:number;signal?:AbortSignal}): Promise<ArkmeSourceSendResult> { return await messageWrites.sendSourceExcerpt(ChatService.hostOf(this), sourceRef, text, excerpt, options) }

  async sendSourceText(sourceRef: string, textContent: string, options: {
        recordUid?: string
        excerpt?:RecordExcerpt
      relationUid?: string
        recordDurationMillis?: number
        captureContext?: ArkmeRecordCaptureContext
      botRefs?: readonly string[]
        teamMentions?: readonly ArkmeTeamMentionInput[]
        humanMentions?: readonly ArkmeHumanMentionInput[]
        botMentions?: readonly ArkmeBotMentionInput[]
        expectedUserId?: number
        signal?: AbortSignal
        representation?: TeamRepresentationSelection; speakAsPersonal?: boolean; sendAtMillis?: number; agentAuthored?: boolean
        textFormat?: 'plain' | 'markdown'
      } = {}): Promise<ArkmeSourceSendResult> { return await messageWrites.sendSourceText(ChatService.hostOf(this), sourceRef, textContent, options) }

  private async mentionContentPayload(source: ArkmeSourceRefPayload, rawText: string, normalizedText: string, humanInputs: readonly ArkmeHumanMentionInput[], botInputs: readonly ArkmeBotMentionInput[], session: ArkmeSessionCredentials, signal?: AbortSignal, textFormat: 'plain' | 'markdown' = 'plain', teamInputs:readonly ArkmeTeamMentionInput[]=[]): Promise<Record<string, unknown>> { return await messageWrites.mentionContentPayload(ChatService.hostOf(this), source, rawText, normalizedText, humanInputs, botInputs, session, signal, textFormat, teamInputs) }

  async resolveMentions(source: ArkmeSourceRefPayload, rawText: string, normalizedText: string, humanInputs: readonly ArkmeHumanMentionInput[], botInputs: readonly ArkmeBotMentionInput[], session: ArkmeSessionCredentials, signal?: AbortSignal, textFormat: 'plain' | 'markdown' = 'plain', teamInputs:readonly ArkmeTeamMentionInput[]=[]): Promise<ResolvedMentions> { return await messageWrites.resolveMentions(ChatService.hostOf(this), source, rawText, normalizedText, humanInputs, botInputs, session, signal, textFormat, teamInputs) }

  async groupBotMentionSend(sourceRef: string, source: ArkmeSourceRefPayload, text: string, botRefs: readonly string[], recordUid: string, relationUid: string, session: ArkmeSessionCredentials, signal?: AbortSignal, options: { representation?: TeamRepresentationSelection; speakAsPersonal?: boolean; sendAtMillis?: number; agentAuthored?: boolean; recordDurationMillis?: number; captureContext?: ArkmeRecordCaptureContext; textFormat?: 'plain' | 'markdown' } = {}): Promise<ArkmeSourceSendResult> { return await messageWrites.groupBotMentionSend(ChatService.hostOf(this), sourceRef, source, text, botRefs, recordUid, relationUid, session, signal, options) }

  async sendChatSourceTextRaw(sourceRef: string, chatSessionUid: string, text: string, recordUid: string, relationUid: string, session: ArkmeSessionCredentials, initialAiPolish?: Record<string, unknown>, contentPayload?: Record<string, unknown>, signal?: AbortSignal, options: { representation?: TeamRepresentationSelection; speakAsPersonal?: boolean; sendAtMillis?: number; agentAuthored?: boolean; recordDurationMillis?: number; captureContext?: ArkmeRecordCaptureContext; textFormat?: 'plain' | 'markdown' } = {}): Promise<ArkmeSourceSendResult> { return await messageWrites.sendChatSourceTextRaw(ChatService.hostOf(this), sourceRef, chatSessionUid, text, recordUid, relationUid, session, initialAiPolish, contentPayload, signal, options) }

  private async postChatTextRecord(chatSessionUid: string, text: string, recordUid: string, relationUid: string, sendAtMillis: number, session: ArkmeSessionCredentials, signal?: AbortSignal, options: {
      representation?: TeamRepresentationSelection; speakAsPersonal?: boolean; sendAtMillis?: number; agentAuthored?: boolean
      recordDurationMillis?: number
      captureContext?: ArkmeRecordCaptureContext
      initialAiPolish?: Record<string, unknown>
      contentPayload?: Record<string, unknown>
      source?: ArkmeSourceRefPayload
    } = {}): Promise<Record<string, unknown>> { return await messageWrites.postChatTextRecord(ChatService.hostOf(this), chatSessionUid, text, recordUid, relationUid, sendAtMillis, session, signal, options) }

  async sendSourceRich(sourceRef: string, input: ArkmeRichSendInput, options: { recordUid?: string; relationUid?: string; expectedUserId?: number; signal?: AbortSignal; sendAtMillis?: number; pendingAttachments?: PendingAttachment[]; attachmentOrder?: string[]; backgroundAmplitudes?: number[]; allowPlainText?: true; refreshStalePersonalSendAt?: boolean } = {}): Promise<ArkmeSourceSendResult> { return await messageWrites.sendSourceRich(ChatService.hostOf(this), sourceRef, input, options) }

  async favoriteStickers(signal?: AbortSignal): Promise<ArkmeFavoriteStickerList> { return await messageWrites.favoriteStickers(ChatService.hostOf(this), signal) }

  async addFavoriteSticker(item: ArkmeFavoriteStickerAddInput, signal?: AbortSignal): Promise<ArkmeFavoriteStickerList> { return await messageWrites.addFavoriteSticker(ChatService.hostOf(this), item, signal) }

  async manageFavoriteSticker(fileAssetUid: string, action: ArkmeFavoriteStickerManageAction, signal?: AbortSignal): Promise<ArkmeFavoriteStickerList> { return await messageWrites.manageFavoriteSticker(ChatService.hostOf(this), fileAssetUid, action, signal) }

  async sendFavoriteSticker(sourceRef: string, fileAssetUid: string, options: { recordUid?: string; relationUid?: string; signal?: AbortSignal } & import('./../team-group-contract.js').TeamRepresentationSendOptions = {}): Promise<ArkmeSourceSendResult> { return await messageWrites.sendFavoriteSticker(ChatService.hostOf(this), sourceRef, fileAssetUid, options) }

  async sendPackSticker(input: StickerPackSendInput, signal?: AbortSignal): Promise<ArkmeSourceSendResult> { return await messageWrites.sendPackSticker(ChatService.hostOf(this), input, signal) }

  async confirmSourceSend(input:import('../file-transfer-contract.js').ArkmeFileSendInput, signal?:AbortSignal): Promise<ArkmeSourceSendResult|undefined|null|false> { return await messageWrites.confirmSourceSend(ChatService.hostOf(this), input, signal) }

  async confirmLongArticlePublication(sourceRef: string, input: import('../types.js').ArkmeLongArticlePublishInput, userId: number, signal?: AbortSignal): Promise<ArkmeSourceSendResult> { return await messageWrites.confirmLongArticlePublication(ChatService.hostOf(this), sourceRef, input, userId, signal) }

  private async delegatedMediaSource(source:ArkmeSourceRefPayload, raw:Record<string,unknown>): Promise<ArkmeChatMediaSource|undefined> { return await messageWrites.delegatedMediaSource(ChatService.hostOf(this), source, raw) }

  async longArticleDetail(sourceRef: string, itemUid: string, signal?: AbortSignal, actionRef?: string): Promise<ArkmeLongArticleDetail> { return await messageWrites.longArticleDetail(ChatService.hostOf(this), sourceRef, itemUid, signal, actionRef) }

  async ownLongArticle(itemUid: string, expectedUserId: number, signal?: AbortSignal): Promise<{ detail: ArkmeLongArticleDetail; messageActionRef: string }> { return await messageWrites.ownLongArticle(ChatService.hostOf(this), itemUid, expectedUserId, signal) }

  async updateLongArticle(sourceRef: string, itemUid: string, input: import('../types.js').ArkmeLongArticleUpdateInput & { assets?: import('../types.js').ArkmeUploadedAsset[] }): Promise<ArkmeLongArticleDetail> { return await messageWrites.updateLongArticle(ChatService.hostOf(this), sourceRef, itemUid, input) }

  async getLongArticleDraft(sourceRef: string, itemUid?: string, draftScope?:string): Promise<ArkmeLongArticleDraft | undefined> { return await messageWrites.getLongArticleDraft(ChatService.hostOf(this), sourceRef, itemUid, draftScope) }

  async putLongArticleDraft(draft: ArkmeLongArticleDraft): Promise<void> { await messageWrites.putLongArticleDraft(ChatService.hostOf(this), draft) }

  async removeLongArticleDraft(sourceRef: string, itemUid?: string, expectedRecordUid?: string, draftScope?:string): Promise<void> { await messageWrites.removeLongArticleDraft(ChatService.hostOf(this), sourceRef, itemUid, expectedRecordUid, draftScope) }

  async uploadLocalFile(filePath: string, metadata: { size: number; sha256: string; mimeType: string; fileName: string; fileKind: 1 | 2 | 3 | 4 }, options: { expectedUserId?: number; signal?: AbortSignal } = {}): Promise<ArkmeUploadedAsset> { return await messageWrites.uploadLocalFile(ChatService.hostOf(this), filePath, metadata, options) }

  async fetchMedia(mediaRef: string, range?: string, signal?: AbortSignal, method: 'GET' | 'HEAD' = 'GET'): Promise<{ response: Response; descriptor: ArkmeMediaDescriptor }> { return await messageWrites.fetchMedia(ChatService.hostOf(this), mediaRef, range, signal, method) }

  async sendDirectText(recipientArkmeId: string, textContent: string, options: {
        recordUid?: string
        relationUid?: string
        sendAtMillis?: number
        signal?: AbortSignal
      } = {}): Promise<ArkmeDirectTextSendResult> { return await messageWrites.sendDirectText(ChatService.hostOf(this), recipientArkmeId, textContent, options) }

  async reportMessagePreparing(sourceRef: string, prepareAtMillis: number, options: { signal?: AbortSignal } = {}): Promise<void> { await messageWrites.reportMessagePreparing(ChatService.hostOf(this), sourceRef, prepareAtMillis, options) }

  async cancelMessagePreparing(sourceRef: string, cancelAtMillis: number, options: { signal?: AbortSignal } = {}): Promise<void> { await messageWrites.cancelMessagePreparing(ChatService.hostOf(this), sourceRef, cancelAtMillis, options) }

  async markSourceRead(sourceRef: string, readSequence: number, options: { signal?: AbortSignal } = {}): Promise<ArkmeSourceReadResult> { return await timelineReader.markSourceRead(ChatService.hostOf(this), sourceRef, readSequence, options) }

  private async advanceChatReadCursor(sourceRef: string, chatSessionUid: string, readSequence: number, session: ArkmeSessionCredentials, signal?: AbortSignal, identity?: { readAt: number; ackId: string }): Promise<ArkmeSourceReadResult> { return await timelineReader.advanceChatReadCursor(ChatService.hostOf(this), sourceRef, chatSessionUid, readSequence, session, signal, identity) }

  async chatSourceFromBundle(bundle: Record<string, unknown>, session: ArkmeSessionCredentials, cached: ArkmeSourceItem | undefined, timelineItems: ArkmeTimelineItem[]): Promise<ArkmeSourceItem> { return await timelineReader.chatSourceFromBundle(ChatService.hostOf(this), bundle, session, cached, timelineItems) }

  private async timelineMentionTargets(record: Record<string, unknown>, payload: Record<string, unknown>, viewerUserId: number, chatSessionUid: string): Promise<ArkmeTimelineMentionTarget[] | undefined> { return await timelineReader.timelineMentionTargets(ChatService.hostOf(this), record, payload, viewerUserId, chatSessionUid) }

  async chatTimelineItems(data: Record<string, unknown>, session: ArkmeSessionCredentials, chatSessionUid: string, projectedSourceKind?: 'private_chat' | 'group_chat', bundle?: Record<string, unknown>, signal?: AbortSignal, options: { prefetchHistoricalAvatars?: boolean; backgroundMediaProjection?: boolean } = {}): Promise<ArkmeTimelineItem[]> { return await timelineReader.chatTimelineItems(ChatService.hostOf(this), data, session, chatSessionUid, projectedSourceKind, bundle, signal, options) }

  async relatedQuickNoteLocator(sourceRef: string, messageActionRef: string): Promise<ArkmeRelatedQuickNoteSourceLocator> { return await timelineReader.relatedQuickNoteLocator(ChatService.hostOf(this), sourceRef, messageActionRef) }

  async chatForwardRecordsPreview(raw: unknown, viewerUserId: number, fallbackCreatedAtMillis: number, source?: ArkmeChatMediaSource): Promise<ArkmeTimelineItem['forwardRecords'] | undefined> { return await timelineReader.chatForwardRecordsPreview(ChatService.hostOf(this), raw, viewerUserId, fallbackCreatedAtMillis, source) }

  chatSharedRecordingPreview(raw: unknown): ArkmeTimelineItem['sharedRecording'] | undefined { return timelineReader.chatSharedRecordingPreview(ChatService.hostOf(this), raw) }

  async calendarSharedRecordingPreview(raw: unknown, session: ArkmeSessionCredentials): Promise<ArkmeSharedRecordingPreview | undefined> { return await timelineReader.calendarSharedRecordingPreview(ChatService.hostOf(this), raw, session) }

  async sharedRecordingDetail(detailRef: string, options: { sourceRef?: string; signal?: AbortSignal } = {}): Promise<ArkmeSharedRecordingPreview> { return await timelineReader.sharedRecordingDetail(ChatService.hostOf(this), detailRef, options) }

  async messageSnapshotDetail(sourceRef: string, actionRef: string, options: { signal?: AbortSignal; includeAttachments?: boolean } = {}): Promise<ArkmeMessageSnapshotDetail> { return await messageStateAndTokens.messageSnapshotDetail(ChatService.hostOf(this), sourceRef, actionRef, options) }

  async projectRecordRevisionSnapshot(snapshot: Record<string, unknown>, target: import('./record-edit-history-service.js').RecordEditHistoryTarget, signal?: AbortSignal): Promise<import('../record-edit-history.js').ArkmeRecordRevisionSnapshot> { return await messageStateAndTokens.projectRecordRevisionSnapshot(ChatService.hostOf(this), snapshot, target, signal) }

  async ownedRecordLocationSnapshot(recordUid: string, signal?: AbortSignal) { return await messageStateAndTokens.ownedRecordLocationSnapshot(ChatService.hostOf(this), recordUid, signal) }

  async saveMessageLocation(sourceRef: string, itemUid: string, location: ArkmeRecordLocationCapture, recordVersion: number | undefined, options: { signal?: AbortSignal } = {}): Promise<void> { await messageStateAndTokens.saveMessageLocation(ChatService.hostOf(this), sourceRef, itemUid, location, recordVersion, options) }

  async resolvePrivateChatPeer(sourceRef: string, signal?: AbortSignal): Promise<{ userId: number; displayName: string }> { return await membershipAndReads.resolvePrivateChatPeer(ChatService.hostOf(this), sourceRef, signal) }

  private async rawChatMembers(source: ArkmeSourceRefPayload, activeOnly: boolean, session: ArkmeSessionCredentials, signal?: AbortSignal): Promise<Record<string, unknown>[]> { return await membershipAndReads.rawChatMembers(ChatService.hostOf(this), source, activeOnly, session, signal) }

  async projectUnifiedMemberJoins(payloads: Record<string, unknown>[], source: ArkmeSourceRefPayload, session: ArkmeSessionCredentials, signal?: AbortSignal, profileBudgetMillis = 400, onProfileTimeout?: () => void): Promise<(ArkmeTimelineMemberJoinEvent | undefined)[]> { return await membershipAndReads.projectUnifiedMemberJoins(ChatService.hostOf(this), payloads, source, session, signal, profileBudgetMillis, onProfileTimeout) }

  async projectChatRecallSender(payload: Record<string, unknown>, source: ArkmeSourceRefPayload, session: ArkmeSessionCredentials, signingKey?: string) { return await timelineReader.projectChatRecallSender(ChatService.hostOf(this), payload, source, session, signingKey) }

  async projectChatTimelineItems(rawItems: unknown[], source: ArkmeSourceRefPayload, session: ArkmeSessionCredentials, signal?: AbortSignal, options: { basicPresentation?: boolean; deferHumanAvatars?: boolean; deferBotProfiles?: boolean } = {}): Promise<ArkmeTimelineItem[]> { return await timelineReader.projectChatTimelineItems(ChatService.hostOf(this), rawItems, source, session, signal, options) }

  async timelineBotPresentations(sourceRef: string, refs: unknown, signal?: AbortSignal) { return await timelineReader.timelineBotPresentations(ChatService.hostOf(this), sourceRef, refs, signal) }

  private timelineExtensionProjection(item: Record<string, unknown>, viewerUserId: number, botProfiles: BotDisplayProfiles, source?:ArkmeSourceRefPayload, audienceKey?:string, presentationRef?: (uid: string) => string | undefined, backgroundMediaProjection = false): Pick<ArkmeTimelineItem, 'extensionParentRecordUid' | 'extensionParent'> | undefined { return timelineReader.timelineExtensionProjection(ChatService.hostOf(this), item, viewerUserId, botProfiles, source, audienceKey, presentationRef, backgroundMediaProjection) }

  private hydrateTimelineExtensionParents(items: ArkmeTimelineItem[]): void { timelineReader.hydrateTimelineExtensionParents(ChatService.hostOf(this), items) }

  async timelineMemberRef(viewerUserId: number, chatSessionUid: string, targetUserId: RecordOwnerId, signingKey?: string): Promise<string> { return await messageStateAndTokens.timelineMemberRef(ChatService.hostOf(this), viewerUserId, chatSessionUid, targetUserId, signingKey) }

  private async sealChatMemberRef(viewerUserId: number, chatSessionUid: string, targetUserId: RecordOwnerId, signingKey?: string): Promise<string> { return await messageStateAndTokens.sealChatMemberRef(ChatService.hostOf(this), viewerUserId, chatSessionUid, targetUserId, signingKey) }

  private async openChatMemberRef(memberRef: string, expectedViewerUserId: number, expectedChatSessionUid: string, signingKey?: string): Promise<ArkmeChatMemberRefPayload> { return await messageStateAndTokens.openChatMemberRef(ChatService.hostOf(this), memberRef, expectedViewerUserId, expectedChatSessionUid, signingKey) }

  private async sealChatHumanMentionRef(viewerUserId: number, chatSessionUid: string, targetUserId: number, displayNameSnapshot: string): Promise<string> { return await messageStateAndTokens.sealChatHumanMentionRef(ChatService.hostOf(this), viewerUserId, chatSessionUid, targetUserId, displayNameSnapshot) }

  private async openChatHumanMentionRef(mentionRef: string, expectedViewerUserId: number, expectedChatSessionUid: string): Promise<ArkmeChatHumanMentionRefPayload> { return await messageStateAndTokens.openChatHumanMentionRef(ChatService.hostOf(this), mentionRef, expectedViewerUserId, expectedChatSessionUid) }

  private messageActionRefPayload(input: {
    sourceKind: 'chat_relation' | 'record'
    userId: number
    sourceOwnerRef: string
    audienceKey?:string
    chatSessionUid: string
    relationUid: string
    recordOwnerUserId: RecordOwnerId
    recordUid: string
    senderUserId: RecordOwnerId
    senderName: string
    title: string
    textContent: string
    textFormat?: 'plain' | 'markdown'
    sendAtMillis: number
    templateKind: number
    displayKind: number
    sourceSequence?: number
    contentBlocks?: ArkmeTimelineItem['contentBlocks']
    archiveRevision?: number
  }): ArkmeMessageActionRefPayload { return messageStateAndTokens.messageActionRefPayload(ChatService.hostOf(this), input) }

  private async sendPersonalRecordCreate(session: ArkmeSessionCredentials, sourceRef: string, source: ArkmeSourceRefPayload, input: {
      recordUid: string
      createPath: '/api/v1/records/create' | '/api/v1/topics/records/create'
      buildBody: (sendAt: number | undefined) => Record<string, unknown>
      initialSendAtMillis?: number
      queuedSendAtMillis?: number
      refreshStalePersonalSendAt?: boolean
      canReconcileCreateRejection?: boolean
      trackWriteOutcome?: boolean
      title: string
      textContent: string
      tagText?: string
      tagStartOffset?: number
      textFormat: 'plain' | 'markdown'
      templateKind: number
      displayKind: number
      assets?: readonly ArkmeUploadedAsset[]
      attachConfirmedReferences?: boolean
      swallowInvalidateError?: boolean
      signal?: AbortSignal
    }): Promise<ArkmeSourceSendResult> { return await messageStateAndTokens.sendPersonalRecordCreate(ChatService.hostOf(this), session, sourceRef, source, input) }

  private async withConfirmedSendReferences(sent: ArkmeSourceSendResult, session: ArkmeSessionCredentials, input: ArkmeSentMessageActionInput): Promise<ArkmeSourceSendResult> { return await messageStateAndTokens.withConfirmedSendReferences(ChatService.hostOf(this), sent, session, input) }

  private withPersonalRecordCapabilities(source: ArkmeSourceRefPayload, item: ArkmeTimelineItem, userId: number, signingKey: string, recordOwnerUserId: number, sourceTopicUid: string | undefined): ArkmeTimelineItem { return messageStateAndTokens.withPersonalRecordCapabilities(ChatService.hostOf(this), source, item, userId, signingKey, recordOwnerUserId, sourceTopicUid) }

  private withRecordMessageActionRef(source: ArkmeSourceRefPayload, item: ArkmeTimelineItem, userId: number, signingKey: string): ArkmeTimelineItem { return messageStateAndTokens.withRecordMessageActionRef(ChatService.hostOf(this), source, item, userId, signingKey) }

  private sealMessageActionRef(payload: ArkmeMessageActionRefPayload, signingKey: string): string { return messageStateAndTokens.sealMessageActionRef(ChatService.hostOf(this), payload, signingKey) }

  private async openMessageActionRefs(actionRefs: readonly string[], expectedUserId: number, source: ArkmeSourceRefPayload): Promise<ArkmeMessageActionRefPayload[]> { return await messageStateAndTokens.openMessageActionRefs(ChatService.hostOf(this), actionRefs, expectedUserId, source) }

  private async openMessageActionRef(actionRef: string, expectedUserId: number, source: ArkmeSourceRefPayload): Promise<ArkmeMessageActionRefPayload> { return await messageStateAndTokens.openMessageActionRef(ChatService.hostOf(this), actionRef, expectedUserId, source) }

  private forwardClientRequestId(targetChatSessionUid: string, references: readonly ArkmeMessageActionRefPayload[], sendAtMillis: number): string { return messageStateAndTokens.forwardClientRequestId(ChatService.hostOf(this), targetChatSessionUid, references, sendAtMillis) }

  private forwardReferencesOrderedForCommand(references: ArkmeMessageActionRefPayload[]): ArkmeMessageActionRefPayload[] { return messageStateAndTokens.forwardReferencesOrderedForCommand(ChatService.hostOf(this), references) }

  private validateForwardReferences(references: readonly ArkmeMessageActionRefPayload[]): void { messageStateAndTokens.validateForwardReferences(ChatService.hostOf(this), references) }

  private forwardSourceItemBody(reference: ArkmeMessageActionRefPayload, accessRef?:string): Record<string, unknown> { return messageStateAndTokens.forwardSourceItemBody(ChatService.hostOf(this), reference, accessRef) }

  sealMessageRef(userId: number, chatSessionUid: string, relationUid: string, signingKey: string, audienceKey?:string): string { return messageStateAndTokens.sealMessageRef(ChatService.hostOf(this), userId, chatSessionUid, relationUid, signingKey, audienceKey) }

  private sealMessageWithdrawalRef(userId: number, chatSessionUid: string, relationUid: string, signingKey: string, audienceKey?:string): string { return messageStateAndTokens.sealMessageWithdrawalRef(ChatService.hostOf(this), userId, chatSessionUid, relationUid, signingKey, audienceKey) }

  private async sealJoinRestrictionCursor(payload: ArkmeJoinRestrictionCursorPayload): Promise<string> { return await messageStateAndTokens.sealJoinRestrictionCursor(ChatService.hostOf(this), payload) }

  private async openJoinRestrictionCursor(cursor: string, expectedUserId: number, expectedChatSessionUid: string): Promise<ArkmeJoinRestrictionCursorPayload> { return await messageStateAndTokens.openJoinRestrictionCursor(ChatService.hostOf(this), cursor, expectedUserId, expectedChatSessionUid) }

  private async openSignedOpaquePayload(reference: string, prefix: string, code: string, message: string): Promise<Record<string, unknown>> { return await messageStateAndTokens.openSignedOpaquePayload(ChatService.hostOf(this), reference, prefix, code, message) }

  async openMessageRef(messageRef: string, expectedUserId: number): Promise<ArkmeMessageRefPayload> { return await messageStateAndTokens.openMessageRef(ChatService.hostOf(this), messageRef, expectedUserId) }
}
