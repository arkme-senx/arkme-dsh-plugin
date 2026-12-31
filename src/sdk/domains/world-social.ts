import { ArkmeSdkRecordingsCalls } from './recordings-calls.js'
import { ArkmeClientError, ArkmeSdkCore } from '../core.js'
import type { ArkmePluginOperation } from '../../types.js'
import type { PublicSocialReadInput, PublicSocialWriteInput, PublicSocialReadResult, PublicSocialWriteResult } from '../../public-social-contract.js'
import type { ExploreQuery, ExplorePage, ExploreDetail } from '../../explore-contract.js'
import type { ArkmeImagePayload, ArkmeOfficialAuthorProfile, ArkmeOpenPrivateChatResult, ArkmeWorldAuthorLabel, ArkmeWorldFeedPage, ArkmeWorldFeedItem, ArkmeWorldVoiceprintAvailability, ArkmeWorldVoiceprintInviteResult, ArkmeWorldVoiceprintPlaybackChunk, ArkmeWorldVoiceprintSocialContext, ArkmeWorldInteractionCreateResult, ArkmeWorldInteractionPage, ArkmeWorldRepliesPage, ArkmeWorldCommentNotificationPage, ArkmeWorldInteractionSummary, ArkmeWorldPublishFileAssetsInput, ArkmeWorldPublishResult, ArkmeWorldPublishTextInput } from '../../types.js'

async function requireWorldReactions(sdk: ArkmeSdkCore, signal?: AbortSignal) {
  if ((await sdk.capabilities(signal)).features.worldReactionsV1 !== true) throw new ArkmeClientError({ code: 'CAPABILITY_UNSUPPORTED', message: '当前 Arkme Provider 不支持世界表态，请升级', retryable: false })
}

export class ArkmeSdkWorldSocial extends ArkmeSdkRecordingsCalls {
  async relationPage(query: Omit<ExploreQuery,'module'> = {}, signal?: AbortSignal): Promise<ExplorePage> {
    if ((await this.capabilities(signal)).features.relationPages !== true) throw new Error('当前 Provider 不支持关系分页')
    return this.call('relations.list',{...query},signal)
  }

  async relationRecords(query: {ref:string;cursor?:string}, signal?: AbortSignal): Promise<ExploreDetail> {
    if ((await this.capabilities(signal)).features.relationPages !== true) throw new Error('当前 Provider 不支持关系分页')
    return this.call('relations.records',{...query},signal)
  }

  /** Open an opaque public-note reference from World or a unified timeline. */
  async readWorldRecord(recordRef: string, signal?: AbortSignal): Promise<ArkmeWorldFeedItem> {
    const capabilities = await this.capabilities(signal)
    if (!capabilities.features.worldRecordRead) throw new Error('当前 Host 不支持公开快记详情')
    return await this.call<ArkmeWorldFeedItem>('world.record.read', { recordRef }, signal)
  }

  /** Batch-preview up to 12 opaque World record references in one request, returning `null` for unavailable entries. */
  async readWorldRecordPreviews(recordRefs: readonly string[], signal?: AbortSignal): Promise<(ArkmeWorldFeedItem | null)[]> {
    if (recordRefs.length === 0) return []
    const capabilities = await this.capabilities(signal)
    if (!capabilities.features.worldRecordPreviews) throw new Error('当前 Host 不支持批量公开快记预览')
    return await this.call<(ArkmeWorldFeedItem | null)[]>('world.record.previews', { recordRefs: [...recordRefs] }, signal)
  }

  /** Read the public World feed through the authenticated Provider boundary. */
  async worldFeed(
    options: { limit?: number; cursor?: string; signal?: AbortSignal } = {},
  ): Promise<ArkmeWorldFeedPage> {
    return await this.call<ArkmeWorldFeedPage>('world.feed', {
      ...(options.limit === undefined ? {} : { limit: options.limit }),
      ...(options.cursor === undefined ? {} : { cursor: options.cursor }),
    }, options.signal)
  }

  /** Read the current account's public World posts through the authenticated Provider boundary. */
  async myWorldFeed(
    options: { limit?: number; offset?: number; signal?: AbortSignal } = {},
  ): Promise<ArkmeWorldFeedPage> {
    return await this.call<ArkmeWorldFeedPage>('world.mine', {
      ...(options.limit === undefined ? {} : { limit: options.limit }),
      ...(options.offset === undefined ? {} : { offset: options.offset }),
    }, options.signal)
  }

  /** Read one user's public World homepage through the authenticated Provider boundary. */
  async userWorldFeed(
    userId: number,
    options: { limit?: number; offset?: number; signal?: AbortSignal } = {},
  ): Promise<ArkmeWorldFeedPage> {
    if (!Number.isSafeInteger(userId) || userId <= 0) throw new TypeError('Arkme World userId must be a positive integer')
    return await this.call<ArkmeWorldFeedPage>('world.user', {
      userId,
      ...(options.limit === undefined ? {} : { limit: options.limit }),
      ...(options.offset === undefined ? {} : { offset: options.offset }),
    }, options.signal)
  }

  /** Open or reuse a private chat with a non-self World author from an unchanged authorRef. */
  async openWorldAuthorPrivateChat(authorRef: string, signal?: AbortSignal): Promise<ArkmeOpenPrivateChatResult> {
    if (authorRef.trim() === '') throw new TypeError('Arkme World author reference must not be empty')
    return await this.call<ArkmeOpenPrivateChatResult>('chat.world.private.open', { authorRef }, signal)
  }

  /** Open or reuse the same private chat used by the mobile "联系作者" entry. */
  async openOfficialAuthorPrivateChat(signal?: AbortSignal): Promise<ArkmeOpenPrivateChatResult> {
    return await this.call<ArkmeOpenPrivateChatResult>('chat.official-author.private.open', {}, signal)
  }

  /** Read the browser-safe public profile for the mobile "联系作者" entry without creating a chat. */
  async officialAuthorProfile(signal?: AbortSignal): Promise<ArkmeOfficialAuthorProfile> {
    return await this.call<ArkmeOfficialAuthorProfile>('chat.official-author.profile', {}, signal)
  }

  /** Resolve viewer-local labels for visible World authors without exposing their user IDs. */
  async worldAuthorLabels(authorRefs: readonly string[], signal?: AbortSignal): Promise<ArkmeWorldAuthorLabel[]> {
    const normalized = [...new Set(authorRefs.map(value => value.trim()).filter(value => value !== ''))]
    if (normalized.length === 0) return []
    return await this.call<ArkmeWorldAuthorLabel[]>('world.author-labels', { authorRefs: normalized.slice(0, 20) }, signal)
  }

  async worldVoiceprintPlaybackAvailability(
    recordRefs: readonly string[],
    signal?: AbortSignal,
  ): Promise<ArkmeWorldVoiceprintAvailability> {
    const normalized = [...new Set(recordRefs.map(value => value.trim()).filter(value => value !== ''))]
    if (normalized.length === 0) return { items: [] }
    return await this.call<ArkmeWorldVoiceprintAvailability>(
      'world.voiceprint.availability',
      { recordRefs: normalized.slice(0, 20) },
      signal,
    )
  }

  async generateWorldVoiceprintPlayback(
    input: { recordRef: string; chunkIndex?: number },
    signal?: AbortSignal,
  ): Promise<ArkmeWorldVoiceprintPlaybackChunk> {
    if (input.recordRef.trim() === '') throw new TypeError('Arkme World record reference must not be empty')
    return await this.call<ArkmeWorldVoiceprintPlaybackChunk>('world.voiceprint.playback.generate', {
      recordRef: input.recordRef,
      ...(input.chunkIndex === undefined ? {} : { chunkIndex: input.chunkIndex }),
    }, signal)
  }

  async inviteWorldVoiceprint(
    recordRef: string,
    signal?: AbortSignal,
  ): Promise<ArkmeWorldVoiceprintInviteResult> {
    if (recordRef.trim() === '') throw new TypeError('Arkme World record reference must not be empty')
    return await this.call<ArkmeWorldVoiceprintInviteResult>('world.voiceprint.invite', { recordRef }, signal)
  }

  async worldVoiceprintSocialContext(
    recordRef: string,
    options: { forceRefresh?: boolean; signal?: AbortSignal } = {},
  ): Promise<ArkmeWorldVoiceprintSocialContext> {
    if (recordRef.trim() === '') throw new TypeError('Arkme World record reference must not be empty')
    return await this.call<ArkmeWorldVoiceprintSocialContext>('world.voiceprint.social-context', {
      recordRef,
      ...(options.forceRefresh === undefined ? {} : { forceRefresh: options.forceRefresh }),
    }, options.signal)
  }

  /** Read comments and replies for one Provider-issued World record reference. */
  async worldReplies(recordRef: string, options: { limit?: number; cursor?: string; signal?: AbortSignal } = {}): Promise<import('../../types.js').ArkmeWorldRepliesPage> {
    if ((await this.capabilities(options.signal)).features.teamWorldV1 !== true) throw new ArkmeClientError({ code: 'CAPABILITY_UNSUPPORTED', message: '当前 Arkme Provider 不支持世界回复分页，请升级', retryable: false })
    return await this.call('world.replies', { recordRef, ...(options.limit === undefined ? {} : { limit: options.limit }), ...(options.cursor ? { cursor: options.cursor } : {}) }, options.signal)
  }

  async worldCommentNotifications(options: { limit?: number; cursor?: string; signal?: AbortSignal } = {}): Promise<import('../../types.js').ArkmeWorldCommentNotificationPage> {
    if ((await this.capabilities(options.signal)).features.teamWorldV1 !== true) throw new ArkmeClientError({ code: 'CAPABILITY_UNSUPPORTED', message: '当前 Arkme Provider 不支持世界通知分页，请升级', retryable: false })
    return this.call('world.comment-notifications', { ...(options.limit === undefined ? {} : { limit: options.limit }), ...(options.cursor ? { cursor: options.cursor } : {}) }, options.signal)
  }

  async worldInteractions(
    recordRef: string,
    options: { limit?: number; offset?: number; signal?: AbortSignal } = {},
  ): Promise<ArkmeWorldInteractionPage> {
    if (recordRef.trim() === '') throw new TypeError('Arkme World record reference must not be empty')
    return await this.call<ArkmeWorldInteractionPage>('world.interactions.list', {
      recordRef,
      ...(options.limit === undefined ? {} : { limit: options.limit }),
      ...(options.offset === undefined ? {} : { offset: options.offset }),
    }, options.signal)
  }

  /** Read the server-owned aggregate unread state for World interactions. */
  async worldInteractionSummary(signal?: AbortSignal): Promise<ArkmeWorldInteractionSummary> {
    return await this.call<ArkmeWorldInteractionSummary>('world.interactions.summary', undefined, signal)
  }

  /** Advance the server-owned World interaction read cursor. */
  async markWorldInteractionsViewed(seenThroughSequence: number, signal?: AbortSignal): Promise<ArkmeWorldInteractionSummary> {
    const sequence = Math.trunc(seenThroughSequence)
    if (!Number.isSafeInteger(sequence) || sequence <= 0) {
      throw new TypeError('Arkme World interaction read sequence must be a positive integer')
    }
    return await this.call<ArkmeWorldInteractionSummary>('world.interactions.mark-viewed', {
      seenThroughSequence: sequence,
    }, signal)
  }

  /** Publish a text comment or reply using a caller-stable mutation id. */
  async createWorldTextInteraction(
    input: { targetRef: string; textContent: string; clientMutationId: string },
    signal?: AbortSignal,
  ): Promise<ArkmeWorldInteractionCreateResult> {
    if (input.targetRef.trim() === '' || input.textContent.trim() === '' || input.clientMutationId.trim() === '') {
      throw new TypeError('Arkme World interaction target, text, and mutation id must not be empty')
    }
    return await this.call<ArkmeWorldInteractionCreateResult>('world.interactions.create-text', {
      targetRef: input.targetRef,
      textContent: input.textContent,
      clientMutationId: input.clientMutationId,
    }, signal)
  }

  async publishWorldText(
    input: ArkmeWorldPublishTextInput,
    signal?: AbortSignal,
  ): Promise<ArkmeWorldPublishResult> {
    if (input.clientMutationId.trim() === '' || input.textContent.trim() === '') {
      throw new TypeError('Arkme World publish text and mutation id must not be empty')
    }
    return await this.call<ArkmeWorldPublishResult>('world.publish-text', {
      clientMutationId: input.clientMutationId,
      textContent: input.textContent,
    }, signal)
  }

  async publishWorldFileAssets(
    input: ArkmeWorldPublishFileAssetsInput,
    signal?: AbortSignal,
  ): Promise<ArkmeWorldPublishResult> {
    if (input.clientMutationId.trim() === '' || input.textContent.trim() === '' || input.fileAssets.length === 0) {
      throw new TypeError('Arkme World publish text, mutation id, and file assets must not be empty')
    }
    return await this.call<ArkmeWorldPublishResult>('world.publish-file-assets', {
      clientMutationId: input.clientMutationId,
      textContent: input.textContent,
      fileAssets: input.fileAssets,
    }, signal)
  }

  /** Resolve one Provider-issued World image ref without exposing its signed source URL. */
  async readWorldImage(
    imageRef: string,
    signalOrOptions?: AbortSignal | { signal?: AbortSignal; thumbnail?: boolean },
  ): Promise<ArkmeImagePayload> {
    if (imageRef.trim() === '') throw new TypeError('Arkme World image reference must not be empty')
    const isSignal = signalOrOptions !== undefined && typeof (signalOrOptions as AbortSignal).aborted === 'boolean'
    const signal = isSignal ? signalOrOptions as AbortSignal : (signalOrOptions as { signal?: AbortSignal } | undefined)?.signal
    const thumbnail = !isSignal && (signalOrOptions as { thumbnail?: boolean } | undefined)?.thumbnail === true
    return await this.call<ArkmeImagePayload>(
      'world.image.read',
      thumbnail ? { imageRef, thumbnail: true } : { imageRef },
      signal,
    )
  }

  async publicSocialRead(input: PublicSocialReadInput, signal?: AbortSignal): Promise<PublicSocialReadResult> { if ((await this.capabilities(signal)).features.publicSocialV1 !== true) throw new ArkmeClientError({code:'CAPABILITY_UNSUPPORTED',message:'当前 Arkme Provider 不支持公开社交，请升级',retryable:false}); return await this.call('social.read', { ...input }, signal) }

  async publicSocialWrite(input: PublicSocialWriteInput, signal?: AbortSignal): Promise<PublicSocialWriteResult> { if ((await this.capabilities(signal)).features.publicSocialV1 !== true) throw new ArkmeClientError({code:'CAPABILITY_UNSUPPORTED',message:'当前 Arkme Provider 不支持公开社交，请升级',retryable:false}); return await this.call('social.write', { ...input }, signal) }

  /** Query readPriority:'interactive' keeps explicit fact reads ahead of passive previews; actorPresentation controls enrichment separately. */
  async reactions<R extends import('../../reaction-contract.js').ReactionRequest>(input: R, signal?: AbortSignal): Promise<import('../../reaction-contract.js').ReactionResponse<R>> {
    if ((await this.capabilities(signal)).features.reactionsV1 !== true) throw new ArkmeClientError({ code: 'CAPABILITY_UNSUPPORTED', message: '当前 Arkme Provider 不支持表态，请升级', retryable: false })
    return await this.call('reactions', input, signal)
  }

  async worldPublications<R extends import('../../world-publication-contract.js').WorldPublicationRequest>(input: R, signal?: AbortSignal): Promise<import('../../world-publication-contract.js').WorldPublicationResponse<R>> {
    return this.call('world.publications', input, signal)
  }

  async worldSuggestions<R extends import('../../world-suggestions-contract.js').WorldSuggestionsRequest>(input: R, signal?: AbortSignal): Promise<import('../../world-suggestions-contract.js').WorldSuggestionsResponse<R>> {
    if ((await this.capabilities(signal)).features.worldSuggestionsV1 !== true) throw new ArkmeClientError({ code: 'CAPABILITY_UNSUPPORTED', message: '当前 Arkme Provider 不支持分享建议，请升级', retryable: false })
    return this.call('world.suggestions', input, signal)
  }

  async worldSoundExcerpts<R extends import('../../world-sound-contract.js').WorldSoundRequest>(input:R,signal?:AbortSignal):Promise<import('../../world-sound-contract.js').WorldSoundResponse<R>>{
    if((await this.capabilities(signal)).features.worldSoundExcerptsV1!==true)throw new ArkmeClientError({code:'CAPABILITY_UNSUPPORTED',message:'当前 Arkme Provider 不支持声音摘录，请升级',retryable:false})
    return this.call('world.sound-excerpts',input,signal)
  }

  async teamWorld<R extends import('../../team-world-contract.js').TeamWorldRequest>(input: R, signal?: AbortSignal): Promise<import('../../team-world-contract.js').TeamWorldResponse<R>> {
    if ((await this.capabilities(signal)).features.teamWorldV1 !== true) throw new ArkmeClientError({ code: 'CAPABILITY_UNSUPPORTED', message: '当前 Arkme Provider 不支持团队世界，请升级', retryable: false })
    return this.call('team.world', input, signal)
  }

  async prepareNoteWorldReactions(accountKey: string, sourceRef: string, messageActionRef: string, signal?: AbortSignal): Promise<import('../../world-reaction-contract.js').WorldReactionContextPage> {
    await requireWorldReactions(this, signal)
    return this.call('world.reactions.from-note', { accountKey, sourceRef, messageActionRef }, signal)
  }

  async worldReactionVersions(input: import('../../world-reaction-contract.js').WorldReactionVersionsRequest, signal?: AbortSignal): Promise<import('../../world-reaction-contract.js').WorldReactionVersionsPage> {
    if ((await this.capabilities(signal)).features.worldReactionArchiveVersionsV1 !== true) throw new ArkmeClientError({ code: 'CAPABILITY_UNSUPPORTED', message: '当前 Arkme Provider 不支持历史世界版本归档，请升级', retryable: false })
    return await this.call('world.reactions.versions', { ...input }, signal)
  }

  async prepareWorldReactions(accountKey: string, recordRefs: readonly string[], signal?: AbortSignal): Promise<import('../../world-reaction-contract.js').WorldReactionContextPage> {
    await requireWorldReactions(this, signal)
    return await this.call('world.reactions.prepare', { accountKey, recordRefs }, signal)
  }

  async worldReactions<R extends import('../../world-reaction-contract.js').WorldReactionRequest>(input: R, signal?: AbortSignal): Promise<import('../../world-reaction-contract.js').WorldReactionResponse<R>> {
    await requireWorldReactions(this, signal)
    return await this.call('world.reactions', input, signal)
  }

  async worldReactionArchive<R extends import('../../world-reaction-contract.js').WorldReactionArchiveRequest>(input: R, signal?: AbortSignal): Promise<import('../../reaction-contract.js').ReactionResponse<R>> {
    await requireWorldReactions(this, signal)
    return await this.call('world.reactions.archive', input, signal)
  }

  // Music Works
  async listPublicMusicWorks(
    options: { sort?: import('../../music-work-contract.js').MusicWorkPublicSort; query?: string; cursor?: string; limit?: number } = {},
    signal?: AbortSignal,
  ): Promise<import('../../music-work-contract.js').MusicWorkListPage> {
    return await this.call('music-works.public.list' as ArkmePluginOperation, {
      ...(options.sort === undefined ? {} : { sort: options.sort }),
      ...(options.query === undefined ? {} : { query: options.query }),
      ...(options.cursor === undefined ? {} : { cursor: options.cursor }),
      ...(options.limit === undefined ? {} : { limit: options.limit }),
    }, signal)
  }

  async listMyMusicWorks(
    options: { visibility?: '' | 'all' | 'public' | 'private'; cursor?: string; limit?: number } = {},
    signal?: AbortSignal,
  ): Promise<import('../../music-work-contract.js').MusicWorkListPage> {
    return await this.call('music-works.mine.list' as ArkmePluginOperation, {
      ...(options.visibility === undefined ? {} : { visibility: options.visibility }),
      ...(options.cursor === undefined ? {} : { cursor: options.cursor }),
      ...(options.limit === undefined ? {} : { limit: options.limit }),
    }, signal)
  }

  async musicWorkDetail(
    workId: string,
    signal?: AbortSignal,
  ): Promise<import('../../music-work-contract.js').MusicWorkDetailView> {
    const trimmed = workId.trim()
    if (trimmed === '') throw new TypeError('Arkme music workId must not be empty')
    return await this.call('music-works.detail' as ArkmePluginOperation, { work_id: trimmed }, signal)
  }

  async publishMusicWork(
    input: import('../../music-work-contract.js').MusicWorkPublishInput,
    signal?: AbortSignal,
  ): Promise<import('../../music-work-contract.js').MusicWorkPublishResult> {
    const workId = input.work_id.trim()
    if (workId === '') throw new TypeError('Arkme music work_id must not be empty')
    return await this.call('music-works.publish' as ArkmePluginOperation, { ...input, work_id: workId }, signal)
  }

  async unpublishMusicWork(
    workId: string,
    signal?: AbortSignal,
  ): Promise<import('../../music-work-contract.js').MusicWorkDetailView | undefined> {
    const trimmed = workId.trim()
    if (trimmed === '') throw new TypeError('Arkme music workId must not be empty')
    return await this.call('music-works.unpublish' as ArkmePluginOperation, { work_id: trimmed }, signal)
  }
}
