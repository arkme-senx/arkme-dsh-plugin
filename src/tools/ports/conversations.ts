import type {TeamRepresentationSelection} from '../../team-group-contract.js'
import type {
  ArkmeConversationMemberPresentation, ArkmeConversationMemberPage, ArkmeConversationMemberCache, ArkmeConversationMemberList, ArkmeConversationMemberRecordMode, ArkmeConversationMemberRecordPage,
  ArkmeDirectTextSendResult, ArkmeGroupAiPolishMutationResult, ArkmeGroupAiPolishRuleCandidate,
  ArkmeMessageCopyLinkExtendResult,
  ArkmeGroupAiPolishSnapshot, ArkmeMessageReportResult, ArkmeSourceDirectory, ArkmeSourceList, ArkmeSourceReadResult, ArkmeSourceSendResult,
  ArkmeMessageWithdrawalResult,
  ArkmeMessageReadReceiptDetail, ArkmeMessageReadReceiptQueryItem, ArkmeMessageReadReceiptSummaryList,
  ArkmeRelatedRecordingPage, ArkmeRelatedRecordingPageOptions, ArkmeTimelineCursor, ArkmeTimelinePage,
  ArkmeFavoriteStickerAddInput, ArkmeFavoriteStickerList,
  ArkmeFavoriteStickerManageAction,
  ArkmeTopicCreateResult, ArkmeTopicDissolveResult, ArkmeTopicDissolveTask,
  ArkmeTopicHierarchyMoveResult, ArkmeTopicRenameResult, ArkmeSourceItem,
  ArkmeDingTalkBoundMessagesPage, ArkmeDingTalkBoundStatusItem, ArkmeDingTalkPeerAction,
} from '../../types.js'
import type {
  ArkmeDocsLinkPreview,
  ArkmeDocsNotificationPage,
  ArkmeDocsNotificationSummary,
} from '../../docs-contract.js'

export interface ArkmeConversationToolPort {
 prepareSelectedText(input:{expectedAccountKey:string;quote:unknown},signal?:AbortSignal):Promise<import('../../selected-text-note.js').SelectedTextNoteQuote>
 forwardSelectedText(input:import('../../selected-text-note.js').SelectedTextForwardInput,signal?:AbortSignal):Promise<ArkmeSourceSendResult>
 excerptOriginal(recordUid:string,signal?:AbortSignal,occurrence?:{sourceRef:string;messageActionRef:string}):Promise<import('../../record-excerpt.js').RecordExcerptOriginal>
 sourceMessageExtensionSummaries(sourceRef: string, actionRefs: readonly string[], signal?: AbortSignal): Promise<import('../../message-extension-summary.js').ArkmeMessageExtensionSummaryItem[]>

 teamOutboundOpen(teamRef:string,recipient:import('../../team-outbound-contract.js').TeamOutboundRecipient,requestUid:string,signal?:AbortSignal):Promise<import('../../team-outbound-contract.js').TeamOutboundOpenResult>

  groupIdentityContext(sourceRef:string,signal?:AbortSignal):Promise<import('../../team-group-contract.js').TeamGroupContext>
  teamGroups(request:import('../../team-group-contract.js').TeamGroupRequest,signal?:AbortSignal):Promise<import('../../team-group-contract.js').TeamGroupResponse>
  teamWorkspace(request:import('../../team-group-contract.js').TeamWorkspaceRequest,signal?:AbortSignal):Promise<import('../../team-group-contract.js').TeamWorkspaceResponse>
  teamPublicCard(jotmoId:string,signal?:AbortSignal):Promise<import('../../team-group-contract.js').TeamPublicCard>
  personRecordsPage(sourceRef: string, memberRef: string, options?: { cursor?: string; limit?: number; knownEventRefs?: readonly string[]; validateOnly?: boolean; signal?: AbortSignal }): Promise<import('../../person-records.js').PersonRecordsPage>
  sourceUnderlineCapabilities(sourceRef: string, signal?: AbortSignal): Promise<import('../../message-annotations.js').MessageUnderlineCapabilities>
  sourceUnderlines(sourceRef: string, actionRefs: readonly string[], signal?: AbortSignal): Promise<{ actionRef: string; snapshot: import('../../message-annotations.js').MessageUnderlineSnapshot }[]>
  changeSourceUnderline(sourceRef: string, actionRef: string, change: import('../../message-annotations.js').MessageUnderlineChange, signal?: AbortSignal): Promise<import('../../message-annotations.js').MessageUnderlineSnapshot>
  captureSourceMessageAnchor(sourceRef: string, actionRef: string, start: number, end: number): Promise<import('../../message-quote.js').ArkmeMessageQuote>
  extendSourceMessage(sourceRef: string, actionRef: string, text: string, recordUid: string, fileRefs?: readonly string[], options?: { representation?: TeamRepresentationSelection; sendAtMillis?: number; relationUid?: string; thoughtReplyRef?: string; privateThoughtReplyRef?: string; quote?: import('../../message-quote.js').ArkmeMessageQuote; signal?: AbortSignal }): Promise<import('../../types.js').ArkmeSourceMessageExtendResult>
  sourceMessageThoughts(sourceRef: string, actionRef: string, signal?: AbortSignal): Promise<import('../../record-thought-contract.js').ArkmeRecordThoughts>
  sourceMessageThoughtContinuations(sourceRef: string, actionRef: string, options?: { cursor?: string; signal?: AbortSignal }): Promise<import('../../thought-continuation.js').ArkmeThoughtContinuationPage>
  retrySourceMessageThoughtContinuation(sourceRef: string, actionRef: string, id: string, signal?: AbortSignal): Promise<import('../../thought-continuation.js').ArkmeThoughtContinuationPage>
  sourceMessageExtensionContext(sourceRef: string, actionRef: string, options?: { paginated?: boolean; pageCursor?: string; signal?: AbortSignal }): Promise<import('../../types.js').ArkmeSourceMessageExtensionContext>

  analyticsRead(input: import('../../analytics-contract.js').AnalyticsReadInput, signal?: AbortSignal): Promise<unknown>
  conversationWordsCreate(input: import('../../conversation-word-frequency.js').ConversationWordsQuery & { requestId: string }, signal?: AbortSignal): Promise<import('../../conversation-word-frequency.js').ConversationWordsState>
  nativeAnnotations(request: import('../../native-annotations.js').NativeAnnotationRequest, signal?: AbortSignal): Promise<unknown>
  messageSyncStatus(signal?: AbortSignal): Promise<import('../../chat-message-sync.js').ArkmeMessageSyncProgress>
  retryMessageSync(signal?: AbortSignal): Promise<import('../../chat-message-sync.js').ArkmeMessageSyncProgress>
  sharedRecordingDetail(detailRef: string, options?: { sourceRef?: string; signal?: AbortSignal }): Promise<import('../../types.js').ArkmeSharedRecordingPreview>
  reactions(input: import('../../reaction-contract.js').ReactionRequest, signal?: AbortSignal): Promise<unknown>
  privateInteractionSummary(sourceRef: string, options?: Pick<import('../../types.js').ArkmePrivateInteractionQueryOptions, 'expectedVersion' | 'signal'>): Promise<import('../../types.js').ArkmePrivateInteractionSummary>
  queryPrivateInteractions(options?: import('../../types.js').ArkmePrivateInteractionQueryOptions): Promise<import('../../types.js').ArkmePrivateInteractionPage>

  setBotDirectoryPin(botRef: string, pinned: boolean): Promise<void>
  cachedSourceMembers(sourceRef: string, signal?: AbortSignal): Promise<ArkmeConversationMemberCache | undefined>
  pageSourceMembers(sourceRef: string, options?: { cursor?: string; limit?: number; signal?: AbortSignal }): Promise<ArkmeConversationMemberPage>
  sourceMembersPresentation(sourceRef: string, memberRefs: readonly string[], options?: { signal?: AbortSignal }): Promise<ArkmeConversationMemberPresentation>
  topicHomeVisibility(sourceRef: string, showInHome?: boolean): Promise<{ showInHome: boolean }>
  listSources(
    directory: ArkmeSourceDirectory,
    options?: { limit?: number; cursor?: string; signal?: AbortSignal; refresh?: boolean; localFirst?: boolean },
  ): Promise<ArkmeSourceList>
  readSource(
    sourceRef: string,
    options?: { limit?: number; cursor?: ArkmeTimelineCursor; signal?: AbortSignal },
  ): Promise<ArkmeTimelinePage>
  messageReadReceiptSummaries(
    sourceRef: string,
    items: readonly ArkmeMessageReadReceiptQueryItem[],
    options?: { signal?: AbortSignal },
  ): Promise<ArkmeMessageReadReceiptSummaryList>
  messageReadReceiptDetail(
    sourceRef: string,
    itemUid: string,
    sequence: number,
    options?: { signal?: AbortSignal; basicOnly?: boolean },
  ): Promise<ArkmeMessageReadReceiptDetail>
  markSourceRead(
    sourceRef: string,
    readSequence: number,
    options?: { signal?: AbortSignal },
  ): Promise<ArkmeSourceReadResult>
  listSourceMembers(sourceRef: string, options?: { activeOnly?: boolean; signal?: AbortSignal }): Promise<ArkmeConversationMemberList>
  sourceMemberRecords(
    sourceRef: string,
    memberRef: string,
    mode: ArkmeConversationMemberRecordMode,
    options?: { limit?: number; beforeSequence?: number; signal?: AbortSignal },
  ): Promise<ArkmeConversationMemberRecordPage>
  relatedRecordings(
    sourceRef: string,
    options?: ArkmeRelatedRecordingPageOptions,
  ): Promise<ArkmeRelatedRecordingPage>
  recordRelatedRecordingsToolEvent?(event: {
    result: 'success' | 'error'
    durationMs: number
    itemCount?: number
    cursorPresent?: boolean
    transcriptRequested?: boolean
    transcriptTruncated?: boolean
  }): void
  sendSourceText(
    sourceRef: string,
    textContent: string,
    options?: {
      recordUid?: string
      relationUid?: string
      teamMentions?:readonly import('../../types.js').ArkmeTeamMentionInput[]
      botRefs?: readonly string[]
      signal?: AbortSignal
      representation?: TeamRepresentationSelection; sendAtMillis?: number; agentAuthored?: boolean
      textFormat?: 'plain' | 'markdown'
    },
  ): Promise<ArkmeSourceSendResult>
  extendMessageCopyLink(
    sid: string,
    itemIndex: number,
    textContent: string,
    recordUid: string,
    options?: { signal?: AbortSignal },
  ): Promise<ArkmeMessageCopyLinkExtendResult>
  favoriteStickers(signal?: AbortSignal): Promise<ArkmeFavoriteStickerList>
  addFavoriteSticker(item: ArkmeFavoriteStickerAddInput, signal?: AbortSignal): Promise<ArkmeFavoriteStickerList>
  sendFavoriteSticker(
    sourceRef: string,
    fileAssetUid: string,
    options?: { recordUid?: string; relationUid?: string; signal?: AbortSignal },
  ): Promise<ArkmeSourceSendResult>
  manageFavoriteSticker(
    fileAssetUid: string,
    action: ArkmeFavoriteStickerManageAction,
    signal?: AbortSignal,
  ): Promise<ArkmeFavoriteStickerList>
  sendDirectText(
    recipientArkmeId: string,
    textContent: string,
    options?: {
      recordUid?: string
      relationUid?: string
      sendAtMillis?: number
      signal?: AbortSignal
    },
  ): Promise<ArkmeDirectTextSendResult>
  /** Report one concrete group-chat message selected from readSource output. */
  reportMessage(
    messageRef: string,
    reportType: 1 | 2 | 3 | 4,
    options?: { sourceRef?:string;reason?: string; requestUid?: string; signal?: AbortSignal },
  ): Promise<ArkmeMessageReportResult>
  recallPolicy(target: import('../../conversation-recall.js').RecallTarget, signal?: AbortSignal): Promise<import('../../conversation-recall.js').RecallPolicyState>
  changeRecallPolicy(target: import('../../conversation-recall.js').RecallTarget, command: import('../../conversation-recall.js').RecallCommand, signal?: AbortSignal): Promise<import('../../conversation-recall.js').RecallPolicyEvent>
  recallSnapshot(target: import('../../conversation-recall.js').RecallSnapshotTarget, signal?: AbortSignal): Promise<import('../../conversation-recall.js').RecallSnapshot>
  changeChatMessage(sourceRef: string, actionRef: string, action: 'delete' | 'recall', signal?: AbortSignal): Promise<import('../../chat-message-actions.js').ChatMessageActionResult>
  /** Withdraw one other member's group message after an explicit owner request. */
  withdrawGroupMessage(
    messageWithdrawalRef: string,
    options?: {sourceRef?:string;signal?:AbortSignal},
  ): Promise<ArkmeMessageWithdrawalResult>
  inspectGroupAiPolishByName(
    groupName: string,
    options?: { signal?: AbortSignal },
  ): Promise<ArkmeGroupAiPolishSnapshot>
  generateGroupAiPolishRule(
    groupName: string,
    requirement: string,
    options?: { signal?: AbortSignal },
  ): Promise<ArkmeGroupAiPolishRuleCandidate>
  prepareEnableGroupAiPolish(
    groupName: string,
    ruleName?: string,
    options?: { signal?: AbortSignal },
  ): Promise<ArkmeGroupAiPolishRuleCandidate>
  confirmEnableGroupAiPolish(
    confirmationRef: string,
    options?: { signal?: AbortSignal },
  ): Promise<ArkmeGroupAiPolishMutationResult>
  prepareDisableGroupAiPolish(
    groupName: string,
    options?: { signal?: AbortSignal },
  ): Promise<ArkmeGroupAiPolishRuleCandidate>
  confirmDisableGroupAiPolish(
    confirmationRef: string,
    options?: { signal?: AbortSignal },
  ): Promise<ArkmeGroupAiPolishMutationResult>
  // Topic governance
  createTopic(
    titleInput: string,
    parentSourceRef?: string,
    options?: { contextSourceRef?: string; signal?: AbortSignal },
  ): Promise<ArkmeTopicCreateResult>
  renameTopic(sourceRef: string, title: string): Promise<ArkmeTopicRenameResult>
  dissolveTopic(
    sourceRef: string,
    parentSourceRef: string | undefined,
    childSourceRefs: readonly string[],
    requestId?: string,
    expectedRecordCount?: number,
  ): Promise<ArkmeTopicDissolveResult>
  topicDissolveStatus(requestId: string): Promise<ArkmeTopicDissolveTask | undefined>
  activeTopicDissolve(): Promise<ArkmeTopicDissolveTask | undefined>
  moveTopicHierarchy(
    sourceRef: string,
    currentParentSourceRef?: string,
    nextParentSourceRef?: string,
    insertBeforeSourceRef?: string,
  ): Promise<ArkmeTopicHierarchyMoveResult>
  listTopicCandidates(
    keyword: string,
    cursor?: string,
    signal?: AbortSignal,
  ): Promise<Pick<ArkmeSourceList, 'items' | 'hasMore' | 'nextCursor'>>
  hiddenTopicSource(sourceRef: string, signal?: AbortSignal): Promise<ArkmeSourceItem | null>
  // DingTalk bound records
  dingTalkBoundStatus(bindingIds: string[], signal?: AbortSignal): Promise<ArkmeDingTalkBoundStatusItem[]>
  dingTalkBoundListBySession(sourceRef: string, signal?: AbortSignal): Promise<ArkmeDingTalkBoundStatusItem[]>
  dingTalkBoundListBySpeaker(speakerRef: string, signal?: AbortSignal): Promise<ArkmeDingTalkBoundStatusItem[]>
  dingTalkBoundMessages(
    params: { bindingId: string; q?: string; from?: number; to?: number; cursor?: string; limit?: number },
    signal?: AbortSignal,
  ): Promise<ArkmeDingTalkBoundMessagesPage>
  dingTalkBoundPeerAction(
    bindingId: string,
    action: ArkmeDingTalkPeerAction,
    signal?: AbortSignal,
  ): Promise<ArkmeDingTalkBoundStatusItem>
  dingTalkBoundUnbind(bindingId: string, signal?: AbortSignal): Promise<void>
  // Docs safe link preview & notifications (docs.open SSO handoff is intentionally excluded)
  previewDocsLink(url: string, signal?: AbortSignal): Promise<ArkmeDocsLinkPreview | null>
  docsNotificationSummary(signal?: AbortSignal, accountKey?: string): Promise<ArkmeDocsNotificationSummary>
  listDocsNotifications(
    input?: { unreadOnly?: boolean; limit?: number; accountKey?: string },
    signal?: AbortSignal,
  ): Promise<ArkmeDocsNotificationPage>
  markDocsNotificationsRead(
    input?: { notificationIds?: readonly string[]; threadId?: string; markAll?: boolean; accountKey?: string },
    signal?: AbortSignal,
  ): Promise<{ updatedCount: number }>
}
