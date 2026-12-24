// PARITY_SPEC: docs/feature-parity/background-sound-progressive-status.md@v1 | docs/feature-parity/member-join-display-name.md@v1 | docs/feature-parity/historical-sender-avatar.md@v2 | docs/feature-parity/desktop-proxy-im-latency.md@v3
import { parseArkmeMailCardMetadata } from '../mail-card-metadata.js'
import { currentProfileRecordSnapshot, firstHistoricalAvatarSnapshotRef } from '../record-sender-snapshot.js'
import { ChatReadRecovery } from '../chat-read-recovery.js'
import {
  buildStickerMetaWire,
  validateStickerProvenanceWire,
  type StickerPackSendInput,
} from '../sticker-pack-contract.js'
import { ConversationRecallOwner, recallChatCodec, recallUnavailableError } from './conversation-recall-service.js'
import type { RecallCommand } from '../conversation-recall.js'
import { projectRecordingShare } from './recording-share.js'
import { isBackendRouteUnavailable, withNotWrittenOutcome } from './service-error.js'
import { groupInteractionTrace, groupInteractionTraceKey, groupInteractionTraceEnabled } from '../group-interaction-diagnostics.js'
import { readExtensionSummaryBatch } from '../message-extension-summary.js'
import type { PendingAttachment } from './progressive-attachments.js'
import { thoughtReplyFromWire } from '../thought-reply.js'
import { recordExcerptPresentation, type RecordExcerpt } from '../record-excerpt.js'
import { snapshotDateLabel, snapshotMovement, snapshotWeatherText, snapshotPositionLabel } from '../record-snapshot-presentation.js'
import {requireFrozenTeamSendTime} from './group-representation.js'
import {GroupRepresentationCodec, readTeamRepresentationDisplay,bindGroupSourceRepresentation} from './group-representation.js'
import type { TeamRepresentationSelection, TeamRepresentationSnapshot } from '../team-group-contract.js'

import { commonGroupChanges } from './common-group-service.js'
import { sealPersonSourcesCursor, openPersonSourcesCursor, type PersonRecordSourcesPage, type PersonSourcesCursor } from '../person-records.js'
import { createMessageCopyLink } from './message-copy-link-create.js'
import type { ArkmeTimelineMemberJoinEvent } from '../unified-chat-timeline.js'
import { quoteContext, projectedMessageQuote, readMessageQuote, quoteCapabilitiesFromWire, quoteCanonicalText, quoteMatchesCanonical, quoteSourceContent, type ArkmeMessageQuote } from '../message-quote.js'
import { underlineCapabilities, underlineId, readUnderlineSnapshot, type MessageUnderlineChange } from '../message-annotations.js'
import { chatTimelineEventId } from './timeline-event-id.js'
import { selfRoleSnapshotFromCloud } from '../self-role-sync-store.js'
import { longArticleImageDestinations } from '../long-article-content.js'
import {GroupTeamMentionCodec} from './group-team-mention.js'
import { encodeMentionMetadata, type ResolvedMentions } from './mention-metadata-codec.js'
import { recordManualEditFact } from '../record-edit-history.js'
import { parseDingTalkBindNotice } from './dingtalk-archive-service.js'
import type { RecordEditHistoryTarget } from './record-edit-history-service.js'
import { recordOwnerId, type RecordOwnerId } from '../record-owner-id.js'
import { isDshAgentInputRawRecord } from '../dsh-agent-input-source.js'
import { identifyTimelineSender, botDisplayName, type BotDisplayProfiles, type BotDisplayProfilesReader } from '../chat-sender-display.js'
import { TimelineTokenCodec } from './timeline-token.js'
import { RuntimeBotDisplayProfilesReader, botDisplaySnapshot } from './chat-sender-display-reader.js'
import { recordDeletionCapability } from '../record-deletion-ref.js'
import { sealRecordTopicAssignmentRef } from '../record-topic-assignment-ref.js'
import { arkmeTopicDisplayName, isArkmeDSHInputTopic, ARKME_DSH_INPUT_TOPIC_KIND } from '../topic-policy.js'
import { CallHistoryService } from './call-history-service.js'
import { patchChatPolicy, readChatPolicy } from './chat-policy.js'
import { readTopicMetadata } from './topic-metadata.js'
import { readTopicRecordPage } from './topic-record-page.js'
import { invalidatesMemberSnapshot } from '../member-directory.js'
import {
  ARKME_GROUP_MEMBER_PRESENCE_MAX_TARGETS,
  ARKME_PRESENCE_BATCH_CHUNK_SIZE,
  isArkmePresenceDisplayModeActive,
  parseArkmeCounterpartPresence,
} from '../presence.js'
import { arkmeBotDirectoryKey } from '../bot-directory-key.js'
import { arkmeEscapeMarkdownText, arkmeRecordTextFormat, arkmeMarkdownHashTagRanges, arkmeMarkdownPlainText, arkmeMarkdownTextRanges } from '../markdown.js'
import { createHash, createHmac, randomUUID, timingSafeEqual } from 'node:crypto'
import { arkmeEmojiTokenSafePrefix } from '../arkme-emoji-text.js'
import { MemberEventService } from './member-event-service.js'
import { postChatMessageCreation } from './direct-message-admission-service.js'
import { projectForwardRecordsPreview, projectForwardRecordsWithAvatars } from '../forward-records-presentation.js'
import { projectOwnedRecordExtensions, projectOwnedRecordParent } from '../record-extension-tree.js'
import type { ArkmeSessionCredentials } from '../keychain-store.js'
import type {
  ArkmeChatNotificationResult,
  ArkmeConversationMemberJoinEvent,
  ArkmeConversationMemberItem,
  ArkmeConversationMemberList,
  ArkmeConversationMemberPage,
  ArkmeConversationMemberPresentation,
  ArkmeConversationMemberCache,
  ArkmeConversationMemberRecordMode,
  ArkmeConversationMemberRecordPage,
  ArkmeTeamMentionInput,
  ArkmeBotMentionInput,
  ArkmeBotConversation,
  ArkmeBotConversationMessage,
  ArkmeBotConversationReadResult,
  ArkmeBotConversationSendResult,
  ArkmeBotNotificationPreference,
  ArkmeDirectTextSendResult,
  ArkmeFavoriteSticker,
  ArkmeFavoriteStickerList,
  ArkmeFavoriteStickerAddInput,
  ArkmeFavoriteStickerManageAction,
  ArkmeGroupAiPolishNotice,
  ArkmeGroupAiPolishSnapshot,
  ArkmeGroupMemberPresenceBatch,
  ArkmeGroupJoinRestrictionMutationResult,
  ArkmeGroupJoinRestrictionPage,
  ArkmeGroupSelfNickname,
  ArkmeGroupMemberRemoveResult,
  ArkmeGroupMemberRole,
  ArkmeGroupMemberStatus,
  ArkmeHumanMentionInput,
  ArkmeLongArticleDetail,
  ArkmeLongArticleDraft,
  ArkmeMessageCopyLinkExtendResult,
  ArkmeMessageCopyLinkExtensionItem,
  ArkmeMessageCopyLinkRecordContext,
  ArkmeMessageCopyLinkResult,
  ArkmeMessageCopyLinkResolveResult,
  ArkmeMessageCopyLinkPresentationNode,
  ArkmeMessageCopyLinkSnapshotItem,
  ArkmeMessageCopyLinkSourceAnchor,
  ArkmeMessageSnapshotDetail,
  ArkmeMessageReadReceiptDetail,
  ArkmeMessageReadReceiptQueryItem,
  ArkmeMessageReadReceiptSummary,
  ArkmeMessageReadReceiptSummaryList,
  ArkmeMessageReportResult,
  ArkmeMessageWithdrawalResult,
  ArkmeOfficialAuthorProfile,
  ArkmeOpenPrivateChatResult,
  ArkmeRichSendInput,
  ArkmeRecordCaptureContext,
  ArkmeRecordLocationCapture,
  ArkmeSourceItem,
  ArkmeSourceReadResult,
  ArkmeSourceSendResult,
  ArkmeSourceMessageExtendResult,
  ArkmeSourceMessageExtensionContext,
  ArkmeSharedRecordingParticipant,
  ArkmeSharedRecordingPreview,
  ArkmeTimelineCursor,
  ArkmeTimelineAroundPage,
  ArkmeTimelineItem,
  ArkmeTimelineExtensionParent,
  ArkmeTimelineMentionTarget,
  ArkmeTimelinePage,
  ArkmeUploadedAsset,
} from '../types.js'
import { ARKME_MESSAGE_READ_RECEIPT_MAX_ITEMS } from '../types.js'
import { ArkoService } from './arko-service.js'
import { BotService } from './bot-service.js'
import { GroupAiPolishService } from './group-ai-polish-service.js'
import { MediaService, type ArkmeMediaDescriptor, type ArkmeChatMediaSource } from './media-service.js'
import { MessageActionService } from './message-action-service.js'
import { ProfileService } from './profile-service.js'
import { ArkmePrivacyVisibilityService, arkmePrivacyLockedRecord, arkmePrivacyLockedTopic } from './privacy-visibility.js'
import {
  arkmeRecordCaptureContextPayload,
  isAuthoritativeActiveV1Record,
  isRecordCreateRejection,
  isRecordStaleVersionError,
  parsePositiveRecordInt,
  readPersonalRecordWriteReceipt,
  reconcileSelfFeedSuperseded,
  RecordService,
  STALE_PERSONAL_SEND_AT_MS,
  type PersonalRecordWriteReceipt,
} from './record-service.js'
import type { ArkmeRelatedQuickNoteSourceLocator } from './related-quick-note-service.js'
import { ArkmePluginError, ArkmeUpstreamResponseError, ServiceRuntime, objectValue, stringValue, waitForSharedRequest, type ArkmeRemoteRequestOptions } from './service.js'
import { arkmeMentionMetadataFromRecord, arkmeMentionMetadataMentionsViewer } from '../mention-metadata.js'
import { arkmeRichBackgroundSound, arkmeBackgroundSoundContent } from '../record-background-sound.js'
import { arkmeHashTagContentPayload, arkmeHashTagPayload } from '../hashtag.js'
import {
  arkmeChatConversationPreview,
  chatUnreadMentionKind,
  chatUnreadMentionState,
  SourceService,
  type ArkmePrivateChatViewerLabel,
  type ArkmeSourceRefPayload,
} from './source-service.js'

interface ArkmeMessageRefPayload {
  audienceKey?:string
  version: 1
  userId: number
  chatSessionUid: string
  relationUid: string
}

/** Single owner for the provider-safe rich payload shared by UI, SDK, durable files and Tools. */
export function arkmeRichContentPayload(
  input: ArkmeRichSendInput,
  normalizedTextContent: string,
  mentionPayload?: Record<string, unknown>,
): Record<string, unknown> | undefined {
  const assets = input.assets ?? []
  const backgroundSound = arkmeRichBackgroundSound(input.backgroundSound)
  const mentionMetadata = mentionPayload?.mention_metadata
  const hashTags = input.textFormat === 'markdown'
    ? arkmeMarkdownHashTagRanges(normalizedTextContent).map(tag => ({ tag: tag.tag, start_index: tag.startIndex, length: tag.length }))
    : arkmeHashTagPayload(normalizedTextContent)
  if (input.textFormat === undefined && assets.length === 0 && backgroundSound === undefined && mentionMetadata === undefined && hashTags.length === 0) return undefined
  const mediaRefs = [
    ...assets.map((asset, index) => ({
      file_asset_uid: asset.fileAssetUid,
      content_file_role: 1,
      render_role: 1,
      sort_order: index,
      file_name: asset.fileName,
      ...(asset.durationSec && Number.isFinite(asset.durationSec) && asset.durationSec > 0 ? { duration_sec: Math.round(asset.durationSec) } : {}),
    })),
    ...arkmeBackgroundSoundContent(backgroundSound, assets.length).refs,
  ]
  return {
    payload_kind: assets.length === 0 ? 1 : 2,
    schema_version: 1,
    text_state: normalizedTextContent === '' ? 3 : 1,
    ...(input.textFormat === undefined ? {} : { text_format: input.textFormat }),
    ...(mediaRefs.length === 0 ? {} : { media_refs: mediaRefs }),
    ...(backgroundSound === undefined || backgroundSound.amplitudes.length === 0
      ? {}
      : { background_sound_amplitudes: backgroundSound.amplitudes }),
    ...(mentionMetadata === undefined ? {} : { mention_metadata: mentionMetadata }),
    ...(hashTags.length === 0 ? {} : { hash_tags: hashTags }),
  }
}

interface ArkmeMessageWithdrawalRefPayload {
  audienceKey?:string
  version: 1
  userId: number
  chatSessionUid: string
  relationUid: string
}

interface ArkmeJoinRestrictionCursorPayload {
  version: 1
  userId: number
  chatSessionUid: string
  updatedAt: number
  targetUserId: number
}

interface ArkmeMessageActionRefPayload {
  version: 1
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
  sourceSequence: number
  templateKind: number
  displayKind: number
  imageCount: number
  voiceCount: number
  fileCount: number
  fileNames: string[]
  archiveRevision?: number
}

interface ArkmeSentMessageActionInput {
  representation?: unknown
  sourceKind: 'chat_relation' | 'record'
  sourceOwnerRef: string
  recordUid: string
  relationUid?: string
  title: string
  textContent: string
  textFormat?: 'plain' | 'markdown'
  sendAtMillis: number
  templateKind: number
  displayKind: number
  assets?: readonly ArkmeUploadedAsset[]
}

interface ArkmeSharedRecordingDetailRefPayload {
  audienceKey?: string
  version: 1
  viewerUserId: number
  chatSessionUid: string
  relationUid: string
  recordOwnerUserId: RecordOwnerId
  recordUid: string
  sequence: number
}

interface ArkmeChatMemberRefPayload {
  version: 1
  viewerUserId: number
  chatSessionUid: string
  targetUserId: RecordOwnerId
}

interface ArkmeChatHumanMentionRefPayload {
  version: 1
  viewerUserId: number
  chatSessionUid: string
  targetUserId: number
  displayNameSnapshot: string
}

interface OfficialAuthorPrivateChatCreateResult {
  rm_subject_id?: unknown
  already_exist?: unknown
}

// Mirrors the mobile contact-author backend contract used by /api/v1/private/create-chat-ref-asen.
const OFFICIAL_AUTHOR_USER_ID = 11
const OFFICIAL_AUTHOR_FALLBACK_DISPLAY_NAME = '即' + '我作者'
const RESERVED_ASEN_BOT_UID = 'asen'
const RESERVED_ASEN_DISPLAY_NAME = '阿森'
const MAX_MESSAGE_COPY_LINK_ITEMS = 100
const TOPIC_SUBTREE_READ_CONCURRENCY = 6
const RECORD_UID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i
const CHAT_MEMBER_REF_PREFIX = 'arkme-chat-member-v1'
const MESSAGE_WITHDRAWAL_REF_PREFIX = 'arkme-message-withdrawal-v1'
const JOIN_RESTRICTION_CURSOR_PREFIX = 'arkme-join-restriction-cursor-v1'
const CHAT_HUMAN_MENTION_REF_PREFIX = 'arkme-chat-human-mention-v1'

interface ArkmeTopicTimelineRawStream {
  topic: ArkmeSourceItem
  topicUid: string
  records: unknown[]
  hasMore: boolean
  nextCursor?: ArkmeTimelineCursor
}

export interface ArkmeChatRealtimePort {
  beginLocalReadCursor(userId: number, sessionUid: string, sequence: number): (confirmedSequence?: number) => void
  emitChatClientEvent(event: Parameters<import('./chat-realtime-service.js').ChatRealtimeService['emitChatClientEvent']>[0]): void
  nextChatClientRevision(): number
  scheduleChatSessionProjection(
    chatSessionUid: string,
    latestSequence: number,
    notificationHint?: unknown,
    refreshTimeline?: boolean,
    refreshPreview?: boolean,
    minimumActivityAtMillis?: number,
    previewUpdatedAtMillis?: number,
  ): void
  invalidateRecordProjection(options?: { contentOnly?: boolean }): Promise<void>
  refreshAttentionSummary(): Promise<void>
}

function numberValue(value: unknown): number {
  return typeof value === 'number' && Number.isFinite(value) ? value : 0
}

function finiteNumberValue(value: unknown): number | undefined {
  if (typeof value === 'number' && Number.isFinite(value)) return value
  if (typeof value === 'string' && value.trim() !== '') {
    const parsed = Number(value)
    if (Number.isFinite(parsed)) return parsed
  }
  return undefined
}

function positiveNumberValue(...values: unknown[]): number | undefined {
  for (const value of values) {
    const parsed = finiteNumberValue(value)
    if (parsed !== undefined && parsed > 0) return parsed
  }
  return undefined
}

function nonNegativeNumberValue(...values: unknown[]): number | undefined {
  for (const value of values) {
    const parsed = finiteNumberValue(value)
    if (parsed !== undefined && parsed >= 0) return parsed
  }
  return undefined
}

function booleanValue(value: unknown): boolean { return value === true }

function timelineCaptureContext(payload: Record<string, unknown>): ArkmeRecordCaptureContext | undefined {
  const raw = objectValue(payload.capture_context ?? payload.captureContext)
  const clientName = stringValue(raw.client_name ?? raw.clientName ?? payload.client_name ?? payload.clientName ?? payload.device_name ?? payload.deviceName).trim()
  const networkName = stringValue(raw.network_name ?? raw.networkName ?? payload.network_name ?? payload.networkName ?? payload.network).trim()
  const electricity = objectValue(payload.electricity)
  const electricValue = finiteNumberValue(raw.electric ?? payload.electric ?? electricity.electric)
  const electric = electricValue === undefined ? undefined : Math.trunc(electricValue)
  const charge = Math.trunc(numberValue(raw.charge ?? payload.charge ?? electricity.charge))
  const context: ArkmeRecordCaptureContext = {
    ...(clientName === '' ? {} : { clientName }),
    ...(networkName === '' ? {} : { networkName }),
    ...(electric === undefined || electric < 0 || electric > 100 ? {} : { electric }),
    ...(charge < 1 || charge > 3 ? {} : { charge }),
  }
  return Object.keys(context).length === 0 ? undefined : context
}

function epochMillis(value: unknown): number | undefined {
  const parsed = finiteNumberValue(value)
  if (parsed === undefined || parsed <= 0) return undefined
  return Math.trunc(parsed < 100_000_000_000 ? parsed * 1_000 : parsed)
}

/**
 * Record lifecycle timestamps are canonical fields of the record itself.
 * Payload and extra metadata may carry stale (or zero) copies, so they can
 * only be used as a final fallback. This matches the Flutter record parser,
 * which creates the Record timestamp model from record_core first.
 */
function firstRecordEpochMillis(
  sources: readonly Record<string, unknown>[],
  keys: readonly string[],
): number | undefined {
  for (const source of sources) {
    for (const key of keys) {
      const value = epochMillis(source[key])
      if (value !== undefined) return value
    }
  }
  return undefined
}

function firstSnapshotText(...values: unknown[]): string | undefined {
  for (const value of values) {
    const text = stringValue(value).trim()
    if (text !== '') return text
  }
  return undefined
}



function snapshotLocationCapture(value: Record<string, unknown>): ArkmeRecordLocationCapture | undefined {
  const latitude = finiteNumberValue(value.lat ?? value.latitude)
  const longitude = finiteNumberValue(value.lon ?? value.lng ?? value.longitude)
  if (latitude === undefined || longitude === undefined || (latitude === 0 && longitude === 0)) return undefined
  const altitudeMeters = nonNegativeNumberValue(value.alt ?? value.altitude ?? value.altitude_meters)
  const accuracyMeters = nonNegativeNumberValue(value.accuracy ?? value.accuracy_meters ?? value.accuracyMeters)
  const speedMetersPerSecond = nonNegativeNumberValue(value.speed ?? value.speed_mps ?? value.speedMetersPerSecond)
  const capturedAtMillis = epochMillis(value.captured_at ?? value.capturedAt) ?? Date.now()
  return {
    latitude, longitude, capturedAtMillis,
    ...(accuracyMeters === undefined ? {} : { accuracyMeters }),
    ...(altitudeMeters === undefined ? {} : { altitudeMeters }),
    ...(speedMetersPerSecond === undefined ? {} : { speedMetersPerSecond }),
  }
}


function snapshotLocationContext(value: unknown): Record<string, unknown> {
  const root = objectValue(value)
  const nested = objectValue(root.data)
  const hasContext = (candidate: Record<string, unknown>): boolean => [
    candidate.location, candidate.position_detail, candidate.positionDetail, candidate.weather,
  ].some(entry => Object.keys(parsedObject(entry)).length > 0 || stringValue(entry).trim() !== '')
  return hasContext(root) || !hasContext(nested) ? root : nested
}

/**
 * `/records/detail` and `/records/location/context/get` intentionally split
 * their metadata. Flutter overlays the latter onto the former, retaining
 * every existing location field while allowing its resolved weather and
 * address to win. Keep that same shape before projecting the dialog detail.
 */
function mergeSnapshotLocationContext(
  raw: Record<string, unknown>,
  contextValue: unknown,
): Record<string, unknown> {
  const context = snapshotLocationContext(contextValue)
  if (Object.keys(context).length === 0) return raw
  const location = {
    ...parsedObject(raw.location), ...parsedObject(raw.location_detail),
    ...parsedObject(context.location), ...parsedObject(context.location_detail),
  }
  const position = {
    ...parsedObject(raw.position_detail), ...parsedObject(raw.positionDetail),
    ...parsedObject(context.position_detail), ...parsedObject(context.positionDetail),
  }
  const weather = context.weather ?? context.weather_text ?? context.weatherText ?? raw.weather
  return {
    ...raw,
    ...(Object.keys(location).length === 0 ? {} : { location }),
    ...(Object.keys(position).length === 0 ? {} : { position_detail: position }),
    ...(weather === undefined ? {} : { weather }),
  }
}

function snapshotMediaIdentity(media: Record<string, unknown>): string | undefined {
  for (const value of [
    media.file_asset_uid, media.fileAssetUid,
    media.media_id, media.mediaId, media.media_uid, media.mediaUid,
    media.source_file_asset_uid, media.sourceFileAssetUid,
    media.uid, media.file_id, media.fileId, media.id,
  ]) {
    const identity = typeof value === 'string'
      ? value.trim()
      : typeof value === 'number' && Number.isSafeInteger(value) && value > 0 ? String(value) : ''
    if (identity !== '' && identity !== '0' && identity.length <= 512
      && !/[\u0000-\u001f\u007f]/u.test(identity)) return identity
  }
  return undefined
}

function snapshotBackgroundMedia(values: Record<string, unknown>): Record<string, unknown>[] {
  const nestedBackground = parsedObject(values.background_sound ?? values.backgroundSound)
  return [
    ...(Object.keys(nestedBackground).length === 0 ? [] : [nestedBackground]),
    ...listValue(values.file_assets), ...listValue(values.fileAssets),
    ...listValue(values.media_items), ...listValue(values.mediaItems),
    ...listValue(values.media_refs), ...listValue(values.mediaRefs),
    ...listValue(values.media_display_items), ...listValue(values.mediaDisplayItems),
    ...listValue(values.files), ...listValue(values.attachments),
    ...listValue(values.background_sound_files), ...listValue(values.backgroundSoundFiles),
    ...listValue(nestedBackground.assets),
    ...listValue(nestedBackground.media_ls), ...listValue(nestedBackground.mediaLs),
    ...listValue(nestedBackground.media_items), ...listValue(nestedBackground.mediaItems),
    ...listValue(nestedBackground.media_refs), ...listValue(nestedBackground.mediaRefs),
    ...listValue(nestedBackground.files), ...listValue(nestedBackground.bg_file_ls),
  ].map(objectValue)
}

function isSnapshotBackgroundMedia(media: Record<string, unknown>): boolean {
  return integerLikeValue(media.content_file_role ?? media.contentFileRole) === 4
    || integerLikeValue(media.binding_type ?? media.bindingType) === 4
    || integerLikeValue(media.file_type ?? media.fileType ?? media.type) === 5
}

function snapshotBackgroundUploadState(media: Record<string, unknown>): 'pending' | 'failed' | 'ready' | undefined {
  const upload = objectValue(media.upload)
  if (Object.keys(upload).length === 0) return undefined
  const state = firstSnapshotText(upload.state)?.toLowerCase()
  if (state === 'pending' || state === 'failed' || state === 'ready') return state
  return undefined
}

interface ArkmeSnapshotBackgroundMediaAsset {
  fileAssetUid: string
  progressive: boolean
  sortOrder: number
}

function snapshotBackgroundMediaAssets(values: Record<string, unknown>): ArkmeSnapshotBackgroundMediaAsset[] {
  const ordered = snapshotBackgroundMedia(values).flatMap((media, index) => {
    if (!isSnapshotBackgroundMedia(media)) return []
    const uploadState = snapshotBackgroundUploadState(media)
    if (uploadState === 'pending' || uploadState === 'failed') return []
    const fileAssetUid = firstSnapshotText(
      media.file_asset_uid, media.fileAssetUid,
      media.source_file_asset_uid, media.sourceFileAssetUid,
    )
    if (fileAssetUid === undefined || fileAssetUid.length > 512
      || /[\u0000-\u001f\u007f]/u.test(fileAssetUid)) return []
    const explicitOrder = finiteNumberValue(media.sort_order ?? media.sortOrder)
    return [{
      fileAssetUid,
      progressive: uploadState === 'ready',
      sortOrder: explicitOrder === undefined ? index : Math.trunc(explicitOrder),
      index,
    }]
  }).sort((left, right) => left.sortOrder - right.sortOrder || left.index - right.index)
  const deduped = new Map<string, ArkmeSnapshotBackgroundMediaAsset>()
  for (const item of ordered) {
    const existing = deduped.get(item.fileAssetUid)
    if (existing === undefined) {
      deduped.set(item.fileAssetUid, {
        fileAssetUid: item.fileAssetUid,
        progressive: item.progressive,
        sortOrder: item.sortOrder,
      })
    } else if (item.progressive && !existing.progressive) {
      existing.progressive = true
    }
  }
  return [...deduped.values()]
}

function snapshotBackgroundHasReadyMedia(values: Record<string, unknown>): boolean {
  return snapshotBackgroundMedia(values).some(file => {
    if (!isSnapshotBackgroundMedia(file)) return false
    const uploadState = snapshotBackgroundUploadState(file)
    if (uploadState === 'pending' || uploadState === 'failed') return false
    return snapshotMediaIdentity(file) !== undefined
  })
}

function snapshotBackgroundAmplitudes(values: Record<string, unknown>): number[] {
  const nestedBackground = parsedObject(values.background_sound ?? values.backgroundSound)
  const candidates = [
    values.background_sound_amplitudes, values.backgroundSoundAmplitudes,
    nestedBackground.amplitudes, nestedBackground.background_sound_amplitudes,
    nestedBackground.backgroundSoundAmplitudes,
  ]
  const samples = candidates.find(value => Array.isArray(value) && value.length > 0)
  if (!Array.isArray(samples)) return []
  return samples.slice(0, 4_096).flatMap(value => {
    const sample = finiteNumberValue(value)
    return sample === undefined ? [] : [Math.max(0, Math.min(1, sample))]
  })
}

function snapshotBackgroundUploadInfo(
  values: Record<string, unknown>,
): { state: 'uploading' } | { state: 'failed'; failureCode?: string } | undefined {
  let failed: { state: 'failed'; failureCode?: string } | undefined
  for (const media of snapshotBackgroundMedia(values)) {
    if (!isSnapshotBackgroundMedia(media)) continue
    const state = snapshotBackgroundUploadState(media)
    if (state === 'pending') return { state: 'uploading' }
    if (state === 'failed' && failed === undefined) {
      const upload = objectValue(media.upload)
      const failureCode = firstSnapshotText(upload.failure_code, upload.failureCode)
      failed = failureCode === undefined ? { state: 'failed' } : { state: 'failed', failureCode }
    }
  }
  return failed
}

/**
 * Reconciles creation-time progressive role=4 slots in v1 `originalPayload` against the
 * latest authoritative `latestPayload` so edited messages never stay frozen in `pending`
 * once background sound upload finishes or fails, without mixing in later-added audio.
 */
export function arkmeReconcileCreationBackgroundPayload(
  originalPayload: Record<string, unknown>,
  latestPayload: Record<string, unknown>,
): Record<string, unknown> {
  const originalRefs = listValue(originalPayload.media_refs ?? originalPayload.mediaRefs)
  if (originalRefs.length === 0) return originalPayload
  const latestRefs = listValue(latestPayload.media_refs ?? latestPayload.mediaRefs)
  const latestBySlotUid = new Map<string, Record<string, unknown>>()
  for (const rawRef of latestRefs) {
    const ref = objectValue(rawRef)
    if (!isSnapshotBackgroundMedia(ref)) continue
    const upload = objectValue(ref.upload)
    const uid = firstSnapshotText(upload.attachment_uid, upload.attachmentUid)
    if (uid !== undefined) latestBySlotUid.set(uid, ref)
  }
  if (latestBySlotUid.size === 0) return originalPayload
  let changed = false
  const reconciled = originalRefs.map(rawRef => {
    const ref = objectValue(rawRef)
    if (!isSnapshotBackgroundMedia(ref)) return rawRef
    const origUpload = objectValue(ref.upload)
    const origState = firstSnapshotText(origUpload.state)?.toLowerCase()
    if (origState !== 'pending' && origState !== 'failed') return rawRef
    const uid = firstSnapshotText(origUpload.attachment_uid, origUpload.attachmentUid)
    if (uid === undefined) return rawRef
    const latest = latestBySlotUid.get(uid)
    if (latest === undefined) return rawRef
    const latestUpload = objectValue(latest.upload)
    const origKind = integerLikeValue(origUpload.kind)
    const latestKind = integerLikeValue(latestUpload.kind)
    const origSize = integerLikeValue(origUpload.size)
    const latestSize = integerLikeValue(latestUpload.size)
    const origGen = integerLikeValue(origUpload.generation)
    const latestGen = integerLikeValue(latestUpload.generation)
    if (origKind !== 2 || latestKind !== 2 || origSize <= 0 || origSize !== latestSize || origGen <= 0 || latestGen < origGen) {
      return rawRef
    }
    const latestState = firstSnapshotText(latestUpload.state)?.toLowerCase()
    if (latestState !== 'pending' && latestState !== 'failed' && latestState !== 'ready') {
      return rawRef
    }
    const latestFileAssetUid = firstSnapshotText(latest.file_asset_uid, latest.fileAssetUid)
    if (latestState === 'ready' && latestFileAssetUid === undefined) {
      return rawRef
    }
    changed = true
    const { fileAssetUid: _oldCamelAssetUid, ...restRef } = ref
    return {
      ...restRef,
      file_asset_uid: latestState === 'ready' ? latestFileAssetUid! : '',
      upload: latestUpload,
    }
  })
  if (!changed) return originalPayload
  // Clear camelCase `mediaRefs` when updating `media_refs` so old pending refs cannot coexist with reconciled refs.
  const { mediaRefs: _droppedCamelMediaRefs, ...restOriginal } = originalPayload
  return {
    ...restOriginal,
    media_refs: reconciled,
  }
}

/** Background availability is a media fact; waveform samples alone never manufacture it. */
export function arkmeSnapshotBackgroundSoundState(
  values: Record<string, unknown>,
): ArkmeMessageSnapshotDetail['backgroundSound'] {
  // Partial multi-segment readiness stays playable rather than hiding ready audio behind another pending/failed segment.
  if (snapshotBackgroundHasReadyMedia(values)) return 'available'
  const uploadInfo = snapshotBackgroundUploadInfo(values)
  if (uploadInfo !== undefined) return uploadInfo.state
  return values.background_sound_enabled === false || values.backgroundSoundEnabled === false
    ? 'disabled'
    : 'not-recorded'
}

/** Background playback reads the same metadata envelopes without taking over the dev snapshot projection. */
function snapshotBackgroundValuesFromChatRaw(raw: Record<string, unknown>): Record<string, unknown> {
  const recordCore = objectValue(raw.record_core ?? raw.recordCore ?? raw.record ?? raw)
  const nestedRecord = objectValue(raw.record)
  const record = { ...recordCore, ...nestedRecord }
  const payload = {
    ...parsedObject(raw.extra), ...parsedObject(raw.record_extra), ...parsedObject(raw.recordExtra),
    ...parsedObject(raw.e), ...parsedObject(raw.i),
    ...parsedObject(record.extra), ...parsedObject(record.record_extra), ...parsedObject(record.recordExtra),
    ...parsedObject(record.e), ...parsedObject(record.i),
    ...parsedObject(raw.payload), ...parsedObject(raw.content_payload), ...parsedObject(raw.contentPayload),
    ...parsedObject(raw.record_payload), ...parsedObject(raw.recordPayload),
    ...parsedObject(record.payload), ...parsedObject(record.content_payload), ...parsedObject(record.contentPayload),
    ...parsedObject(record.record_payload), ...parsedObject(record.recordPayload),
  }
  return { ...raw, ...record, ...payload }
}

function snapshotDetailFromChatRaw(raw: Record<string, unknown>, fallback: { itemUid: string; textContent: string; sendAtMillis: number }): ArkmeMessageSnapshotDetail {
  const relation = objectValue(raw.relation)
  // The mounted chat-record detail carries the complete record either at the
  // response root or inside `record`; retain both shapes for older messages.
  // Some older detail responses are the record itself rather than a wrapper
  // containing record_core. Flutter accepts that shape too.
  const recordCore = objectValue(raw.record_core ?? raw.recordCore ?? raw.record ?? raw)
  const nestedRecord = objectValue(raw.record)
  const record = { ...recordCore, ...nestedRecord }
  // The records/detail response intentionally keeps a few metadata families
  // at its root while the record core holds the normal timeline fields.  Do
  // not use nullish fallbacks here: several of those families can coexist.
  const rootPayload = {
    ...parsedObject(raw.payload), ...parsedObject(raw.content_payload), ...parsedObject(raw.contentPayload),
    ...parsedObject(raw.record_payload), ...parsedObject(raw.recordPayload),
  }
  const recordPayload = {
    ...parsedObject(record.payload), ...parsedObject(record.content_payload), ...parsedObject(record.contentPayload),
    ...parsedObject(record.record_payload), ...parsedObject(record.recordPayload),
  }
  const extra = {
    ...parsedObject(raw.extra), ...parsedObject(raw.record_extra), ...parsedObject(raw.recordExtra),
    ...parsedObject(raw.e), ...parsedObject(raw.i),
  }
  const recordExtra = {
    ...parsedObject(record.extra), ...parsedObject(record.record_extra), ...parsedObject(record.recordExtra),
    ...parsedObject(record.e), ...parsedObject(record.i),
  }
  const payload = { ...extra, ...recordExtra, ...rootPayload, ...recordPayload }
  // Root position/location data belongs to the hydrated records/detail
  // response and can be newer than the chat projection. Merge every variant
  // instead of letting a sparse nested object hide it.
  const position = {
    ...parsedObject(payload.position_detail), ...parsedObject(payload.positionDetail),
    ...parsedObject(record.position_detail), ...parsedObject(record.positionDetail),
    ...parsedObject(raw.position_detail), ...parsedObject(raw.positionDetail),
  }
  const location = { ...parsedObject(payload.location), ...parsedObject(record.location), ...parsedObject(raw.location) }
  const values = { ...raw, ...record, ...payload }
  const recordDurationMillis = positiveNumberValue(
    values.record_duration_millis, values.recordDurationMillis, values.cost_mill_sec, values.costMillSec,
  )
  const editDurationMillis = positiveNumberValue(
    values.edit_duration_millis, values.editDurationMillis, values.incr_cost_mill_sec, values.incrCostMillSec,
  )
  // Match Flutter's RecordTimestampPresenter: the record timestamps (rather
  // than the chat relation's attach time) describe the quick-memory lifecycle.
  // Crucially, the detailed core wins over any same-named entry embedded in
  // payload/extra metadata; those entries are frequently zero or stale.
  const lifecycleSources = [recordCore, nestedRecord, raw, payload]
  const frozen = objectValue(values.capture_context).schema_version === 1
  const recordMillis = (v: unknown) => typeof v === 'number' && Number.isSafeInteger(v) && v > 0 && v <= 8640000000000000 ? v : undefined
  const startAtMillis = frozen ? recordMillis(recordCore.record_started_at) : firstRecordEpochMillis(lifecycleSources, [
    // Match Flutter's canonical order exactly: create_at, then created_at,
    // then the send timestamp for older records that do not expose either.
    'create_at', 'created_at', 'createAt', 'createdAt', 'create_time', 'createTime',
    'create_time_stamp', 'createTimeStamp', 'create_timestamp', 'createTimestamp',
    'create_at_ms', 'createAtMillis', 'created_at_ms', 'createdAtMillis',
    // Flutter uses send_at as the last-resort create time for older records.
    'send_at', 'sendAt', 'send_time', 'sendTime', 'send_time_stamp', 'sendTimeStamp',
    'send_timestamp', 'sendTimestamp', 'send_at_ms', 'sendAtMillis',
  ]) ?? epochMillis(relation.attach_at ?? relation.attachAt)
  const sendAtMillis = firstRecordEpochMillis(lifecycleSources, [
    'send_at', 'sendAt', 'send_time', 'sendTime', 'send_time_stamp', 'sendTimeStamp',
    'send_timestamp', 'sendTimestamp', 'send_at_ms', 'sendAtMillis',
  ]) ?? epochMillis(relation.attach_at ?? relation.attachAt) ?? epochMillis(fallback.sendAtMillis)
  const updatedAtMillis = firstRecordEpochMillis(lifecycleSources, [
    'update_at', 'updated_at', 'updateAt', 'updatedAt', 'update_time_stamp', 'updateTimeStamp',
    'update_timestamp', 'updateTimestamp', 'update_at_ms', 'updateAtMillis',
  ])
  const completeAtMillis = frozen ? recordMillis(recordCore.send_at) : updatedAtMillis !== undefined && updatedAtMillis > (sendAtMillis ?? 0)
    ? updatedAtMillis
    : sendAtMillis
  // update time is completion, not synchronization. Flutter only renders a
  // concrete sync timestamp from the dedicated upload timestamp field.
  const syncedAtMillis = frozen ? recordMillis(recordCore.server_synced_at) : firstRecordEpochMillis(lifecycleSources, [
    'upload_at', 'uploadAt', 'upload_timestamp', 'uploadTimeStamp', 'upload_time_stamp_v2',
    'uploadTimeStampV2', 'upload_at_v2', 'uploadAtV2', 'upload_at_ms', 'uploadAtMillis',
  ])
  const captureContext = timelineCaptureContext(values)
  const locationCapture = snapshotLocationCapture({ ...location, ...position, ...objectValue(values.position) })
  // Match Flutter PositionDetail's city/county names and its road + POI suffix.
  const positionLabel = snapshotPositionLabel(position)
  const locationLabel = firstSnapshotText(
    positionLabel, position.address,
    location.poi_name, location.poiName, location.address, location.name,
  )
  const weather = snapshotWeatherText(position.weather, position.weatherText, location.weather, values.weather)
  const altitudeMeters = [location.altitude, location.alt, position.altitude, position.alt].map(finiteNumberValue).find(value => value !== undefined)
  const movement = snapshotMovement({ ...values, ...location, ...position })
  const backgroundSound = arkmeSnapshotBackgroundSoundState(values)
  const backgroundUploadInfo = snapshotBackgroundUploadInfo(values)
  const backgroundSoundFailureCode = backgroundSound === 'failed' && backgroundUploadInfo?.state === 'failed'
    ? backgroundUploadInfo.failureCode
    : undefined
  const backgroundSoundUnresolved = backgroundUploadInfo !== undefined ? true : undefined
  const status = numberValue(values.status)
  const syncState = status === 2 ? 'syncing' as const : status < 0 ? 'failed' as const : syncedAtMillis !== undefined || status === 1 ? 'synced' as const : 'not-synced' as const
  const belongDate = snapshotDateLabel(startAtMillis ?? completeAtMillis)
  return {
    itemUid: firstSnapshotText(relation.record_uid, values.record_uid, raw.record_uid) ?? fallback.itemUid,
    // Prefer complete record-core content; a chat relation can carry an older
    // render payload while the user has since revised the original record.
    textContent: firstSnapshotText(record.text_content, record.textContent, values.text_content, values.textContent) ?? fallback.textContent,
    textFormat: arkmeRecordTextFormat(record.text_content !== undefined ? record : values),
    ...(recordDurationMillis === undefined ? {} : { recordDurationMillis }),
    ...(editDurationMillis === undefined ? {} : { editDurationMillis }),
    ...(nonNegativeNumberValue(values.view_times, values.viewTimes) === undefined ? {} : {viewTimes:Math.trunc(nonNegativeNumberValue(values.view_times,values.viewTimes)!)}),
    ...(nonNegativeNumberValue(values.share_times, values.shareTimes) === undefined ? {} : {shareTimes:Math.trunc(nonNegativeNumberValue(values.share_times,values.shareTimes)!)}),
    ...(captureContext === undefined ? {} : { captureContext }),
    backgroundSound,
    ...(backgroundSoundFailureCode === undefined ? {} : { backgroundSoundFailureCode }),
    ...(backgroundSoundUnresolved === undefined ? {} : { backgroundSoundUnresolved }),
    ...(locationLabel === undefined ? {} : { locationLabel }),
    ...(weather === undefined ? {} : { weather }),
    ...(altitudeMeters === undefined ? {} : { altitudeMeters }),
    ...(movement === undefined ? {} : { movement }),
    ...(belongDate === undefined ? {} : { belongDate }),
    ...(startAtMillis === undefined ? {} : { startAtMillis }),
    ...(completeAtMillis === undefined ? {} : { completeAtMillis }),
    ...(syncedAtMillis === undefined ? {} : { syncedAtMillis }),
    syncState,
    ...(locationCapture === undefined ? {} : { locationCapture }),
  }
}

export function favoriteStickerPersistenceItem(item: Record<string, unknown>): Record<string, unknown> {
  const checked = validateStickerProvenanceWire({
    sticker_pack_id: stringValue(item.sticker_pack_id ?? item.stickerPackId),
    sticker_pack_version: stringValue(item.sticker_pack_version ?? item.stickerPackVersion),
    sticker_id: stringValue(item.sticker_id ?? item.stickerId),
    sticker_caption: stringValue(item.sticker_caption ?? item.stickerCaption),
  })
  if (!checked.ok) {
    throw new ArkmePluginError('favorite-sticker-invalid', checked.reason, false, 400)
  }
  return {
    file_asset_uid: stringValue(item.file_asset_uid).trim(),
    file_id: stringValue(item.file_id).trim(),
    file_hash: stringValue(item.file_hash).trim(),
    file_name: stringValue(item.file_name).trim(),
    mime_type: stringValue(item.mime_type).trim(),
    file_kind: Math.trunc(numberValue(item.file_kind)),
    file_type: Math.trunc(numberValue(item.file_type)),
    is_animated: booleanValue(item.is_animated),
    file_size: Math.max(0, Math.trunc(numberValue(item.file_size))),
    file_create_at: Math.max(0, Math.trunc(numberValue(item.file_create_at))),
    file_push_at: Math.max(0, Math.trunc(numberValue(item.file_push_at))),
    ...checked.value,
  }
}
function listValue(value: unknown): unknown[] { return Array.isArray(value) ? value : [] }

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

function integerLikeValue(value: unknown): number {
  if (typeof value === 'number' && Number.isFinite(value)) return Math.trunc(value)
  if (typeof value === 'string' && value.trim() !== '') {
    const parsed = Number(value.trim())
    if (Number.isFinite(parsed)) return Math.trunc(parsed)
  }
  return 0
}

function chatRecordOwnerUserId(
  relation: Record<string, unknown>,
  record: Record<string, unknown>,
  payload: Record<string, unknown>,
  senderUserId: RecordOwnerId,
): RecordOwnerId {
  // Flutter treats the relationship owner's id as authoritative for this
  // endpoint.  A record or payload can be a copied/embedded projection, so
  // consult those only if the relation has no owner, then fall back to the
  // human sender for older timeline payloads.
  const candidates = [
    relation.record_owner_user_id, relation.recordOwnerUserId, relation.owner_user_id, relation.ownerUserId,
    record.record_owner_user_id, record.recordOwnerUserId, record.owner_user_id, record.ownerUserId, record.user_id, record.userId,
    payload.record_owner_user_id, payload.recordOwnerUserId, payload.owner_user_id, payload.ownerUserId, payload.user_id, payload.userId,
    senderUserId,
  ]
  for (const candidate of candidates) {
    const userId = recordOwnerId(candidate)
    if (userId !== 0) return userId
  }
  return 0
}

function chatTimelineItemSupportsQuickNoteDetails(
  relation: Record<string, unknown>,
  recordOwnerUserId: RecordOwnerId,
): boolean {
  const senderActorKind = integerLikeValue(relation.sender_actor_kind ?? relation.senderActorKind)
  const senderBotUid = stringValue(relation.sender_bot_uid ?? relation.senderBotUid).trim()
  // Legacy webhook Bots can be projected as human actors with synthetic int64
  // owners. Match relatedQuickNoteLocator's identity requirements before the
  // drawer requests owner-scoped related notes or extensions.
  return senderActorKind !== 2 && senderBotUid === ''
    && typeof recordOwnerUserId === 'number'
    && Number.isSafeInteger(recordOwnerUserId) && recordOwnerUserId > 0
}

function epochMillisValue(value: unknown): number {
  const timestamp = integerLikeValue(value)
  return timestamp > 0 && timestamp < 100_000_000_000 ? timestamp * 1000 : timestamp
}

function messageCopyLinkMediaItemFromData(value: unknown): ArkmeMessageCopyLinkSnapshotItem['mediaItems'][number] {
  const data = objectValue(value)
  return {
    fileKind: integerLikeValue(data.file_kind),
    fileName: stringValue(data.file_name),
    size: Math.max(0, integerLikeValue(data.size)),
  }
}

function messageCopyLinkStructuredContentFromData(value: unknown): ArkmeMessageCopyLinkSnapshotItem['structuredContent'] | undefined {
  const data = objectValue(value)
  if (Object.keys(data).length === 0) return undefined
  let segments: NonNullable<ArkmeMessageCopyLinkSnapshotItem['structuredContent']>['longRecordingSegments']
  if (data.long_recording_segments !== undefined && data.long_recording_segments !== null) {
    if (!Array.isArray(data.long_recording_segments) || data.long_recording_segments.length > 150 || (data.long_recording_segments.length > 0 && integerLikeValue(data.structured_kind) !== 1)) {
      throw new ArkmePluginError('message-copy-link-unavailable', '录音分享内容无效', false, 502)
    }
    segments = data.long_recording_segments.map(raw => {
      const row = objectValue(raw)
      const start = row.start_millis, end = row.end_millis
      if (typeof start !== 'number' || typeof end !== 'number' || !Number.isSafeInteger(start) || !Number.isSafeInteger(end) || start < 0 || end < start || typeof row.text !== 'string') {
        throw new ArkmePluginError('message-copy-link-unavailable', '录音分享内容无效', false, 502)
      }
      const speakerNumber = Math.max(0, integerLikeValue(row.speaker_number))
      return { speakerNumber, speakerName: stringValue(row.speaker_label).trim() || `说话人 ${speakerNumber}`, textContent: row.text, startMillis: start, endMillis: end }
    })
  }
  return {
    structuredKind: integerLikeValue(data.structured_kind),
    durationMillis: Math.max(0, integerLikeValue(data.duration_millis)),
    ...(segments === undefined ? {} : { longRecordingSegments: segments }),
  }
}

function messageCopyLinkSnapshotItemFromData(value: unknown): ArkmeMessageCopyLinkSnapshotItem {
  const data = objectValue(value)
  const structuredContent = messageCopyLinkStructuredContentFromData(data.structured_content)
  const recordUid = stringValue(data.record_uid ?? data.recordUid ?? data.uid).trim()
  const item = {
    ...(recordUid === '' ? {} : { recordUid }),
    ...(data.representation == null ? {} : { representation: readTeamRepresentationDisplay(data.representation)! }),
    sourceKind: stringValue(data.source_kind),
    senderDisplayName: stringValue(data.sender_display_name),
    senderAvatarUrl: stringValue(data.sender_avatar_url),
    title: stringValue(data.title),
    textContent: stringValue(data.text_content),
    textFormat: arkmeRecordTextFormat(data),
    sendAtMillis: epochMillisValue(data.send_at),
    templateKind: integerLikeValue(data.template_kind),
    displayKind: integerLikeValue(data.display_kind),
    officialMark: integerLikeValue(data.official_mark),
    mediaItems: listValue(data.media_items).map(messageCopyLinkMediaItemFromData),
    ...(structuredContent === undefined ? {} : { structuredContent }),
  }
  if (item.sendAtMillis <= 0 || item.senderDisplayName.trim() === '' && item.sourceKind !== 'agent_message') {
    throw new ArkmePluginError('message-copy-link-unavailable', '链接暂不可用', false, 404)
  }
  if (item.title.trim() === '' && item.textContent.trim() === '' && item.mediaItems.length === 0 && item.structuredContent === undefined) {
    throw new ArkmePluginError('message-copy-link-unavailable', '链接暂不可用', false, 404)
  }
  return item
}

function messageCopyLinkPresentationNodesFromData(
  value: unknown,
  itemCount: number,
  depth = 1,
  seenItemIndexes: Set<number> = new Set(),
): ArkmeMessageCopyLinkPresentationNode[] {
  const rawNodes = listValue(value)
  if (rawNodes.length === 0) return []
  if (depth > 8) throw new ArkmePluginError('message-copy-link-unavailable', '链接暂不可用', false, 404)
  return rawNodes.map(rawNode => {
    const data = objectValue(rawNode)
    const kind = stringValue(data.kind)
    if (kind === 'item') {
      const itemIndex = integerLikeValue(data.item_index)
      if (itemIndex < 0 || itemIndex >= itemCount || seenItemIndexes.has(itemIndex)) {
        throw new ArkmePluginError('message-copy-link-unavailable', '链接暂不可用', false, 404)
      }
      seenItemIndexes.add(itemIndex)
      return { kind: 'item', itemIndex }
    }
    if (kind === 'forward_bundle') {
      return {
        kind: 'forward_bundle',
        ...(data.representation == null ? {} : { representation: readTeamRepresentationDisplay(data.representation)! }),
        title: stringValue(data.title),
        commentText: stringValue(data.comment_text),
        createdAtMillis: integerLikeValue(data.created_at),
        senderDisplayName: stringValue(data.sender_display_name),
        children: messageCopyLinkPresentationNodesFromData(data.children, itemCount, depth + 1, seenItemIndexes),
      }
    }
    throw new ArkmePluginError('message-copy-link-unavailable', '链接暂不可用', false, 404)
  })
}

function messageCopyLinkSourceAnchorFromData(value: unknown): ArkmeMessageCopyLinkSourceAnchor {
  const data = objectValue(value)
  return {
    relationUid: stringValue(data.rel_uid),
    recordUid: stringValue(data.record_uid),
    recordOwnerUserId: recordOwnerId(data.record_owner_user_id),
    sequence: integerLikeValue(data.seq),
  }
}

function firstTextValue(source: Record<string, unknown>, keys: readonly string[]): string {
  for (const key of keys) {
    const value = stringValue(source[key]).trim()
    if (value !== '') return value
  }
  return ''
}

function messageCopyLinkExtensionItemFromData(value: unknown): ArkmeMessageCopyLinkExtensionItem | undefined {
  const data = objectValue(value)
  const core = objectValue(data.record_core ?? data.recordCore)
  const recordUid = firstTextValue(data, ['record_uid', 'recordUid', 'uid'])
    || firstTextValue(core, ['record_uid', 'recordUid', 'uid'])
  const senderDisplayName = firstTextValue(data, [
    'sender_display_name', 'senderDisplayName', 'nickname', 'nick_name', 'nickName', 'owner_name', 'ownerName',
  ]) || firstTextValue(core, [
    'sender_display_name', 'senderDisplayName', 'nickname', 'nick_name', 'nickName', 'owner_name', 'ownerName',
  ]) || 'Arkme用户'
  const sendAtMillis = epochMillisValue(
    data.send_at ?? data.sendAt ?? data.created_at ?? data.createdAt ?? data.published_at ?? data.publishedAt
    ?? core.send_at ?? core.sendAt ?? core.created_at ?? core.createdAt ?? core.published_at ?? core.publishedAt,
  )
  const title = stringValue(data.title ?? core.title)
  const textContent = stringValue(data.text_content ?? data.textContent ?? data.content ?? core.text_content ?? core.textContent ?? core.content)
  const mediaItems = listValue(data.media_items ?? data.mediaItems ?? core.media_items ?? core.mediaItems)
    .map(messageCopyLinkMediaItemFromData)
  const structuredContent = messageCopyLinkStructuredContentFromData(data.structured_content ?? data.structuredContent ?? core.structured_content ?? core.structuredContent)
  if (recordUid === '' || sendAtMillis <= 0
    || (title.trim() === '' && textContent.trim() === '' && mediaItems.length === 0 && structuredContent === undefined)) {
    return undefined
  }
  return {
    recordUid,
    ...(selfRoleSnapshotFromCloud(core.self_role_snapshot ?? data.self_role_snapshot) ? { selfRole: selfRoleSnapshotFromCloud(core.self_role_snapshot ?? data.self_role_snapshot)! } : {}),
    ...(firstTextValue(data, ['parent_record_uid', 'parentRecordUid']) === '' ? {} : {
      parentRecordUid: firstTextValue(data, ['parent_record_uid', 'parentRecordUid']),
    }),
    ...(recordOwnerId(data.record_owner_user_id ?? data.recordOwnerUserId ?? data.user_id ?? data.userId
      ?? core.record_owner_user_id ?? core.recordOwnerUserId ?? core.user_id ?? core.userId) === 0 ? {} : {
      recordOwnerUserId: recordOwnerId(data.record_owner_user_id ?? data.recordOwnerUserId ?? data.user_id ?? data.userId
        ?? core.record_owner_user_id ?? core.recordOwnerUserId ?? core.user_id ?? core.userId),
    }),
    level: Math.max(2, integerLikeValue(data.level) || 2),
    sourceKind: stringValue(data.source_kind ?? data.sourceKind) || 'record_extension',
    senderDisplayName,
    senderAvatarUrl: firstTextValue(data, ['sender_avatar_url', 'senderAvatarUrl', 'avatar_ref', 'avatarRef', 'avatar_url', 'avatarUrl', 'avatar']),
    title,
    textContent,
    sendAtMillis,
    templateKind: integerLikeValue(data.template_kind ?? data.templateKind ?? core.template_kind ?? core.templateKind) || 1,
    displayKind: integerLikeValue(data.display_kind ?? data.displayKind ?? core.display_kind ?? core.displayKind),
    officialMark: integerLikeValue(data.official_mark ?? data.officialMark ?? core.official_mark ?? core.officialMark),
    mediaItems,
    ...(structuredContent === undefined ? {} : { structuredContent }),
  }
}

function chatExtensionTreeItemFromData(
  value: unknown,
  fallbackParentRecordUid: string,
): ArkmeMessageCopyLinkExtensionItem | undefined {
  const child = objectValue(value)
  const edge = objectValue(child.edge)
  const item = objectValue(child.item)
  const relation = objectValue(item.relation)
  const record = objectValue(item.record)
  const payload = objectValue(record.payload)
  const contentPayload = objectValue(payload.content_payload ?? payload.contentPayload
    ?? record.content_payload ?? record.contentPayload)
  const recordUid = firstTextValue(edge, ['child_record_uid', 'childRecordUid'])
    || firstTextValue(relation, ['record_uid', 'recordUid'])
    || firstTextValue(payload, ['record_uid', 'recordUid'])
  if (recordUid === '') return undefined
  const parentRecordUid = firstTextValue(edge, ['parent_record_uid', 'parentRecordUid'])
    || fallbackParentRecordUid
  const branchRootRecordUid = firstTextValue(child, ['branch_root_record_uid', 'branchRootRecordUid'])
  const rawDepth = integerLikeValue(child.depth)
  const depth = rawDepth >= 1 ? rawDepth : undefined
  const recordOwnerUserId = recordOwnerId(edge.child_record_owner_user_id ?? edge.childRecordOwnerUserId)
  const senderDisplayName = firstTextValue(relation, [
    'display_name_snapshot', 'displayNameSnapshot', 'sender_display_name', 'senderDisplayName',
  ]) || firstTextValue(payload, ['nick_name', 'nickName', 'nickname']) || 'Arkme用户'
  const mediaItems = listValue(contentPayload.media_refs ?? contentPayload.mediaRefs)
    .map(messageCopyLinkMediaItemFromData)
  const structuredContent = messageCopyLinkStructuredContentFromData(
    payload.structured_content ?? payload.structuredContent ?? record.structured_content ?? record.structuredContent,
  )
  return {
    ...(thoughtReplyFromWire(edge.thought_reply) ? { thoughtReply: thoughtReplyFromWire(edge.thought_reply)! } : {}),
    ...projectedMessageQuote(edge.quote_reply ?? objectValue(item.extension_edge).quote_reply ?? item.quote_reply,
      edge.quote_reply_state ?? objectValue(item.extension_edge).quote_reply_state ?? item.quote_reply_state),
    ...(stringValue(relation.rel_uid) ? { relationUid: stringValue(relation.rel_uid) } : {}),
    ...(numberValue(relation.seq) > 0 ? { sequence: numberValue(relation.seq) } : {}),
    recordUid,
    ...(parentRecordUid === '' ? {} : { parentRecordUid }),
    ...(branchRootRecordUid === '' ? {} : { branchRootRecordUid }),
    ...(depth === undefined ? {} : { depth }),
    ...(recordOwnerUserId === 0 ? {} : { recordOwnerUserId }),
    level: depth !== undefined ? depth + 1 : 2,
    sourceKind: 'record_extension',
    ...(relation.representation == null ? {} : { representation: readTeamRepresentationDisplay(relation.representation)! }),
    senderDisplayName,
    senderAvatarUrl: firstTextValue(relation, ['sender_avatar_url', 'senderAvatarUrl', 'avatar_ref', 'avatarRef'])
      || firstTextValue(payload, ['sender_avatar_url', 'senderAvatarUrl', 'avatar_ref', 'avatarRef']),
    title: stringValue(payload.title ?? record.title),
    textContent: stringValue(payload.text_content ?? payload.textContent ?? record.text_content ?? record.textContent),
    textFormat: arkmeRecordTextFormat(payload),
    sendAtMillis: epochMillisValue(relation.attach_at ?? relation.attachAt ?? payload.send_at ?? payload.sendAt
      ?? edge.created_at ?? edge.createdAt),
    templateKind: integerLikeValue(payload.template_kind ?? payload.templateKind ?? record.template_kind ?? record.templateKind) || 1,
    displayKind: integerLikeValue(payload.display_kind ?? payload.displayKind ?? record.display_kind ?? record.displayKind),
    officialMark: integerLikeValue(payload.official_mark ?? payload.officialMark ?? record.official_mark ?? record.officialMark),
    mediaItems,
    ...(structuredContent === undefined ? {} : { structuredContent }),
  }
}

interface ArkmeExtensionMediaProjection {
  extension: ArkmeMessageCopyLinkExtensionItem
  mediaRecord: Record<string, unknown>
}

function extensionMediaRecord(
  recordUid: string,
  contentPayload: Record<string, unknown>,
  displayItems: unknown[] = [],
): Record<string, unknown> {
  return {
    record_uid: recordUid,
    content_payload: contentPayload,
    ...(displayItems.length === 0 ? {} : { media_display_items: displayItems }),
  }
}

function publicExtensionMediaRecord(value: unknown, recordUid: string): Record<string, unknown> {
  const data = objectValue(value)
  const core = objectValue(data.record_core ?? data.recordCore)
  const contentPayload = objectValue(data.content_payload ?? data.contentPayload
    ?? core.content_payload ?? core.contentPayload)
  const mediaItems = listValue(data.media_items ?? data.mediaItems ?? core.media_items ?? core.mediaItems)
  const mediaRefs = listValue(contentPayload.media_refs ?? contentPayload.mediaRefs)
  const displayItems = [
    ...listValue(data.media_display_items ?? data.mediaDisplayItems),
    ...listValue(core.media_display_items ?? core.mediaDisplayItems),
    ...mediaItems,
  ]
  return extensionMediaRecord(recordUid, {
    ...contentPayload,
    ...((mediaRefs.length > 0 || mediaItems.length === 0) ? {} : { media_refs: mediaItems }),
  }, displayItems)
}

function chatExtensionMediaRecord(value: unknown, recordUid: string): Record<string, unknown> {
  const child = objectValue(value)
  const item = objectValue(child.item)
  const record = objectValue(item.record)
  const payload = objectValue(record.payload)
  const contentPayload = objectValue(payload.content_payload ?? payload.contentPayload
    ?? record.content_payload ?? record.contentPayload)
  const displayItems = [
    ...listValue(child.media_display_items ?? child.mediaDisplayItems),
    ...listValue(item.media_display_items ?? item.mediaDisplayItems),
    ...listValue(record.media_display_items ?? record.mediaDisplayItems),
    ...listValue(payload.media_display_items ?? payload.mediaDisplayItems),
  ]
  return extensionMediaRecord(recordUid, contentPayload, displayItems)
}

function uploadedExtensionMediaRecord(
  recordUid: string,
  assets: readonly ArkmeUploadedAsset[],
): Record<string, unknown> {
  return extensionMediaRecord(recordUid, {
    payload_kind: 2,
    schema_version: 1,
    media_refs: assets.map((asset, index) => ({
      file_asset_uid: asset.fileAssetUid,
      content_file_role: 1,
      render_role: 1,
      sort_order: index,
      file_name: asset.fileName,
      file_kind: asset.fileKind,
      mime_type: asset.mimeType,
      size: asset.size,
    })),
  })
}

function messageCopyLinkRecordContextFromData(data: Record<string, unknown>): ArkmeMessageCopyLinkRecordContext | undefined {
  const context = objectValue(data.record_context ?? data.recordContext)
  const rawExtensions = listValue(
    context.extensions ?? context.extend_records ?? context.extendRecords ?? context.list
    ?? data.extensions ?? data.extend_records ?? data.extendRecords ?? data.list,
  )
  const extensions = rawExtensions
    .map(messageCopyLinkExtensionItemFromData)
    .filter((item): item is ArkmeMessageCopyLinkExtensionItem => item !== undefined)
  const extensionCount = Math.max(
    integerLikeValue(context.extension_count ?? context.extensionCount ?? context.total ?? data.extension_count ?? data.extensionCount ?? data.total),
    extensions.length,
  )
  if (extensionCount <= 0 && extensions.length === 0) return undefined
  extensions.sort((left, right) => right.sendAtMillis - left.sendAtMillis)
  return { extensionCount, extensions }
}

function mergeMessageCopyLinkRecordContexts(
  left: ArkmeMessageCopyLinkRecordContext | undefined,
  right: ArkmeMessageCopyLinkRecordContext | undefined,
): ArkmeMessageCopyLinkRecordContext | undefined {
  if (left === undefined) return right
  if (right === undefined) return left
  const byUid = new Map<string, ArkmeMessageCopyLinkExtensionItem>()
  for (const item of [...left.extensions, ...right.extensions]) {
    byUid.set(item.recordUid, item)
  }
  const extensions = [...byUid.values()].sort((a, b) => b.sendAtMillis - a.sendAtMillis)
  return {
    extensionCount: Math.max(left.extensionCount, right.extensionCount, extensions.length),
    extensions,
  }
}

function messageCopyLinkWorldTags(text: string): string[] {
  return [...text.matchAll(/#(\S+)/gu)]
    .map(match => match[1]?.trim() ?? '')
    .filter(tag => tag !== '')
}

function messageCopyLinkRecordUidCandidates(
  items: readonly ArkmeMessageCopyLinkSnapshotItem[],
  anchors: readonly ArkmeMessageCopyLinkSourceAnchor[],
): string[] {
  const candidates: string[] = []
  const push = (value: string | undefined): void => {
    const normalized = value?.trim() ?? ''
    if (normalized !== '' && !candidates.includes(normalized)) candidates.push(normalized)
  }
  for (const item of items) push(item.recordUid)
  for (const anchor of anchors) push(anchor.recordUid)
  return candidates
}

function optionalString(value: unknown): string | undefined {
  const text = stringValue(value).trim()
  return text === '' ? undefined : text
}

function parsedObject(value: unknown): Record<string, unknown> {
  if (typeof value !== 'string') return objectValue(value)
  const raw = value.trim()
  if (raw === '') return {}
  try { return objectValue(JSON.parse(raw)) }
  catch { return {} }
}

function firstInteger(source: Record<string, unknown>, keys: readonly string[]): number {
  for (const key of keys) {
    const value = integerLikeValue(source[key])
    if (value > 0) return value
  }
  return 0
}

function normalizedJoinDisplayName(value: unknown): string {
  const text = stringValue(value).replace(/[\u0000-\u001F\u007F]/g, ' ').replace(/\s+/g, ' ').trim()
  return text.length <= 128 ? text : text.slice(0, 128).trimEnd()
}

function firstJoinDisplayName(source: Record<string, unknown>, keys: readonly string[]): string {
  for (const key of keys) {
    const value = normalizedJoinDisplayName(source[key])
    if (value !== '') return value
  }
  return ''
}

interface ChatMemberDisplayNames {
  displayName: string
  memberName: string
  userName: string
  secondaryName: string
}

interface ChatMemberMentionDisplayNames {
  mentionDisplayName: string
  mentionSecondaryName: string
}

interface ChatMemberProjectionOptions {
  basicOnly?: boolean
  profiles?: Awaited<ReturnType<ProfileService['publicProfileSummariesByUserIds']>>
  includeViewerLabels: boolean
  includeHumanMentionRefs: boolean
  signal?: AbortSignal
}

function isUsableChatMemberName(value: string, userId: RecordOwnerId): boolean {
  return value !== ''
    && value !== '成员'
    && value !== '群成员'
    && value !== `用户 ${String(userId)}`
}

function firstUsableChatMemberName(values: readonly unknown[], userId: RecordOwnerId): string {
  return values
    .map(normalizedJoinDisplayName)
    .find(value => isUsableChatMemberName(value, userId)) ?? ''
}

function resolveChatMemberDisplayNames(input: {
  userId: RecordOwnerId
  remarkCandidates?: readonly unknown[]
  memberNameCandidates?: readonly unknown[]
  userNameCandidates?: readonly unknown[]
}): ChatMemberDisplayNames {
  const remarkName = firstUsableChatMemberName(input.remarkCandidates ?? [], input.userId)
  const memberName = firstUsableChatMemberName(input.memberNameCandidates ?? [], input.userId)
  const userName = firstUsableChatMemberName(input.userNameCandidates ?? [], input.userId)
  const displayName = [remarkName, memberName, userName]
    .find(value => isUsableChatMemberName(value, input.userId)) ?? '群成员'
  const secondaryName = [memberName, userName, remarkName]
    .find(value => isUsableChatMemberName(value, input.userId) && value !== displayName) ?? ''
  return { displayName, memberName, userName, secondaryName }
}

function projectChatMemberDisplayNames(
  item: Record<string, unknown>,
  userId: RecordOwnerId,
  viewerRemark?: string,
  publicDisplayName?: string,
): ChatMemberDisplayNames {
  return resolveChatMemberDisplayNames({
    userId,
    remarkCandidates: [viewerRemark, item.remark],
    memberNameCandidates: [item.display_name_snapshot],
    userNameCandidates: [item.display_name, publicDisplayName],
  })
}

function projectChatMemberMentionDisplayNames(
  names: Pick<ChatMemberDisplayNames, 'memberName' | 'userName'>,
  remarkCandidates: readonly unknown[],
  userId: RecordOwnerId,
): ChatMemberMentionDisplayNames {
  // A mention is public in the group: only its supporting label may consume the viewer's exact private remark.
  const mentionDisplayName = names.memberName || names.userName || '群成员'
  const remarkName = firstUsableChatMemberName(remarkCandidates, userId)
  const mentionSecondaryName = remarkName !== mentionDisplayName ? remarkName : ''
  return { mentionDisplayName, mentionSecondaryName }
}

function normalizedJoinTimestamp(value: unknown): number {
  const raw = integerLikeValue(value)
  if (raw <= 0) return 0
  return raw < 100_000_000_000 ? raw * 1_000 : raw
}

function rawMemberDisplayName(item: Record<string, unknown>): string {
  return firstJoinDisplayName(item, ['remark', 'display_name_snapshot', 'displayNameSnapshot', 'display_name', 'displayName'])
}

interface ArkmeJoinEventProjectionOptions {
  viewerUserId: number
  memberRefForUserId(userId: number): Promise<string>
  eventIdForStableKey(stableKey: string): Promise<string>
}

interface MutableJoinEventGroup {
  action: ArkmeConversationMemberJoinEvent['action']
  occurredAtMillis: number
  inviterUserId: number
  inviterDisplayName: string
  inviteesByUserId: Map<number, string>
}

function memberJoinSource(extra: Record<string, unknown>) {
  const nested = ['inviter', 'invite_source', 'join_source']
    .map(key => parsedObject(extra[key])).find(value => Object.keys(value).length > 0) ?? {}
  const canonicalSource = stringValue(extra.join_source)
  const canonicalActor = ['direct_add', 'invite_accept'].includes(canonicalSource) ? integerLikeValue(extra.join_actor_user_id) : 0
  const userId = canonicalActor || firstInteger(extra, [
    'inviter_user_id', 'inviter_id', 'invite_from_user_id', 'creator_user_id', 'creator',
  ]) || firstInteger(nested, ['user_id', 'owner_id', 'sid', 'id', 'creator_user_id'])
  const displayName = firstJoinDisplayName(extra, [
    ...(['direct_add', 'invite_accept'].includes(canonicalSource) ? ['join_actor_display_name'] : []),
    'inviter_display_name', 'inviter_name', 'invite_from_display_name', 'creator_display_name', 'creator_name',
  ]) || firstJoinDisplayName(nested, ['display_name', 'nick_name', 'nickname', 'name'])
  const sourceType = canonicalSource || firstJoinDisplayName(extra, ['join_source_type', 'join_action', 'source_type', 'action']).toLowerCase()
  const action: ArkmeConversationMemberJoinEvent['action'] = new Set([
    'direct_add', 'add_member', 'add_members', 'manual_add', 'added_by_member',
  ]).has(sourceType) ? 'direct_add' : 'invite'
  return { userId, displayName, action }
}

/** Converts allowlisted member join metadata into a Browser-safe projection. */
export async function projectArkmeConversationMemberJoinEvents(
  rawItems: readonly Record<string, unknown>[],
  options: ArkmeJoinEventProjectionOptions,
): Promise<ArkmeConversationMemberJoinEvent[]> {
  const membersByUserId = new Map<number, Record<string, unknown>>()
  for (const item of rawItems) {
    const userId = integerLikeValue(item.user_id ?? item.userId)
    if (userId > 0) membersByUserId.set(userId, item)
  }
  const groups = new Map<string, MutableJoinEventGroup>()
  for (const item of rawItems) {
    const inviteeUserId = integerLikeValue(item.user_id ?? item.userId)
    if (inviteeUserId <= 0) continue
    const extra = parsedObject(item.extra)
    if (Object.keys(extra).length === 0) continue
    const joinSource = memberJoinSource(extra)
    const inviterUserId = joinSource.userId
    const inviterDisplayName = joinSource.displayName || rawMemberDisplayName(membersByUserId.get(inviterUserId) ?? {})
    if (inviterUserId <= 0 && inviterDisplayName === '') continue
    const occurredAtMillis = normalizedJoinTimestamp(
      extra.join_batch_at ?? extra.join_tip_at ?? extra.join_event_at ?? item.join_at ?? item.joinAt,
    )
    if (occurredAtMillis <= 0) continue
    const inviteeDisplayName = firstJoinDisplayName(extra, [
      'invitee_display_name', 'joined_display_name', 'join_display_name',
    ]) || rawMemberDisplayName(item)
    if (inviteeDisplayName === '') continue
    const action = joinSource.action
    const inviterKey = inviterUserId > 0 ? `id:${String(inviterUserId)}` : `unknown-inviter:${String(inviteeUserId)}`
    const groupKey = `${String(occurredAtMillis)}|${action}|${inviterKey}`
    const group = groups.get(groupKey) ?? {
      action,
      occurredAtMillis,
      inviterUserId,
      inviterDisplayName,
      inviteesByUserId: new Map<number, string>(),
    }
    group.inviteesByUserId.set(inviteeUserId, inviteeDisplayName)
    groups.set(groupKey, group)
  }
  const projected: ArkmeConversationMemberJoinEvent[] = []
  for (const [groupKey, group] of groups) {
    const invitees = [...group.inviteesByUserId.entries()]
      .sort((left, right) => (left[1] < right[1] ? -1 : left[1] > right[1] ? 1 : left[0] - right[0]))
    if (invitees.length === 0) continue
    const stableKey = `${groupKey}|${invitees.map(([userId]) => userId).join(',')}`
    projected.push({
      eventId: await options.eventIdForStableKey(stableKey),
      action: group.action,
      occurredAtMillis: group.occurredAtMillis,
      inviter: {
        ...(group.inviterUserId > 0 && membersByUserId.has(group.inviterUserId)
          ? { memberRef: await options.memberRefForUserId(group.inviterUserId) }
          : {}),
        displayName: group.inviterDisplayName,
        isSelf: group.inviterUserId > 0 && group.inviterUserId === options.viewerUserId,
      },
      invitees: await Promise.all(invitees.map(async ([userId, displayName]) => ({
        memberRef: await options.memberRefForUserId(userId),
        displayName,
        isSelf: userId === options.viewerUserId,
      }))),
    })
  }
  projected.sort((left, right) => left.occurredAtMillis - right.occurredAtMillis
    || (left.inviter.displayName < right.inviter.displayName ? -1 : left.inviter.displayName > right.inviter.displayName ? 1 : 0)
    || left.eventId.localeCompare(right.eventId))
  return projected
}

function isAgentAuthoredChatSend(options: { representation?: TeamRepresentationSelection; sendAtMillis?: number; agentAuthored?: boolean }): boolean {
  return options.agentAuthored === true
}

function normalizedAgentDisplayName(displayName: string | undefined): string | undefined {
  const normalized = displayName?.replace(/[\u0000-\u001F\u007F]/g, ' ').trim()
  if (normalized === undefined || normalized === '') return undefined
  return normalized.length <= 64 ? normalized : normalized.slice(0, 64).trimEnd()
}

function agentSourceLabel(displayName: string): string {
  const normalized = normalizedAgentDisplayName(displayName) ?? 'Agent'
  return normalized + '代发'
}

function isAgentCreationSource(
  relation: Record<string, unknown>,
  record: Record<string, unknown>,
  payload: Record<string, unknown>,
): boolean {
  const relationMetadata = objectValue(relation.metadata)
  const recordMetadata = objectValue(record.metadata)
  return integerLikeValue(payload.creation_source ?? payload.creationSource) === 1
    || integerLikeValue(record.creation_source ?? record.creationSource) === 1
    || integerLikeValue(relation.creation_source ?? relation.creationSource) === 1
    || integerLikeValue(recordMetadata.creation_source ?? recordMetadata.creationSource) === 1
    || integerLikeValue(relationMetadata.creation_source ?? relationMetadata.creationSource) === 1
}

function agentDisplayNameFromTimeline(
  relation: Record<string, unknown>,
  record: Record<string, unknown>,
  payload: Record<string, unknown>,
): string {
  const relationMetadata = objectValue(relation.metadata)
  const recordMetadata = objectValue(record.metadata)
  const profile = objectValue(
    payload.agent_profile ?? payload.agentProfile ?? payload.agent
    ?? record.agent_profile ?? record.agentProfile ?? record.agent
    ?? recordMetadata.agent_profile ?? recordMetadata.agentProfile ?? recordMetadata.agent
    ?? relation.agent_profile ?? relation.agentProfile ?? relation.agent
    ?? relationMetadata.agent_profile ?? relationMetadata.agentProfile ?? relationMetadata.agent
  )
  return optionalString(payload.agent_display_name)
    ?? optionalString(payload.agentDisplayName)
    ?? optionalString(payload.agent_name)
    ?? optionalString(payload.agentName)
    ?? optionalString(record.agent_display_name)
    ?? optionalString(record.agentDisplayName)
    ?? optionalString(record.agent_name)
    ?? optionalString(record.agentName)
    ?? optionalString(recordMetadata.agent_display_name)
    ?? optionalString(recordMetadata.agentDisplayName)
    ?? optionalString(recordMetadata.agent_name)
    ?? optionalString(recordMetadata.agentName)
    ?? optionalString(relationMetadata.agent_display_name)
    ?? optionalString(relationMetadata.agentDisplayName)
    ?? optionalString(relationMetadata.agent_name)
    ?? optionalString(relationMetadata.agentName)
    ?? optionalString(profile.display_name)
    ?? optionalString(profile.displayName)
    ?? optionalString(profile.name)
    ?? 'Agent'
}

function timelineAgentSource(
  relation: Record<string, unknown>,
  record: Record<string, unknown>,
  payload: Record<string, unknown>,
): ArkmeTimelineItem['agentSource'] | undefined {
  if (!isAgentCreationSource(relation, record, payload)) return undefined
  const displayName = agentDisplayNameFromTimeline(relation, record, payload)
  return { kind: 'agent', displayName, label: agentSourceLabel(displayName) }
}

function selfTopicIdentityFromHomeFeed(raw: unknown): { topicUid: string; title: string } | undefined {
  const item = objectValue(raw)
  const recordCore = objectValue(item.record_core)
  const topicCore = objectValue(item.topic_core ?? item.topicCore ?? recordCore.topic_core ?? recordCore.topicCore)
  const sourceKind = String(item.source_kind ?? item.sourceKind ?? recordCore.source_kind ?? recordCore.sourceKind ?? '').trim().toLowerCase()
  const sourceIsTopic = sourceKind === '2' || sourceKind === 'topic'
  const explicitTopicUid = stringValue(topicCore.topic_uid ?? topicCore.topicUid).trim()
  if ((!sourceIsTopic && explicitTopicUid === '') || arkmePrivacyLockedTopic({ topic_core: topicCore })) return undefined
  const topicUid = explicitTopicUid || stringValue(item.source_uid ?? item.sourceUid).trim()
  const title = stringValue(topicCore.title ?? item.topic_title ?? item.topicTitle).trim()
  return topicUid === '' ? undefined : { topicUid, title }
}

function encodeOpaqueJson(value: unknown): string {
  return Buffer.from(JSON.stringify(value), 'utf8').toString('base64url')
}

function decodeOpaqueJson(value: string): unknown {
  return JSON.parse(Buffer.from(value, 'base64url').toString('utf8')) as unknown
}

function timelineSenderRelation(item: Record<string, unknown>): Record<string, unknown> {
  const relation = objectValue(item.relation)
  return { ...relation, record_uid: relation.record_uid ?? objectValue(objectValue(item.record).payload).record_uid }
}

function timelineSender(relation: Record<string, unknown>) {
  return identifyTimelineSender({ recordUid: stringValue(relation.record_uid),
    actorKind: integerLikeValue(relation.sender_actor_kind), botUid: stringValue(relation.sender_bot_uid) })
}
function timelineSenderIsBot(relation: Record<string, unknown>): boolean {
  return timelineSender(relation).kind === 'bot'
}
function timelineSenderBotUid(relation: Record<string, unknown>): string {
  const sender = timelineSender(relation)
  return sender.kind === 'bot' ? sender.botUid : ''
}

const CHAT_EXTENSION_PARENT_AUDIT_PENDING_RETRY_DELAY_MS = 400
const CHAT_EXTENSION_PARENT_AUDIT_PENDING_ERROR_CODE = 'source-message-parent-audit-pending'
const CHAT_EXTENSION_PARENT_AUDIT_PENDING_MESSAGE = '原消息正在审核中，请稍后重试'

function isChatExtensionParentAuditPendingError(error: unknown): error is ArkmeUpstreamResponseError {
  if (!(error instanceof ArkmeUpstreamResponseError) || error.writeOutcomeUnknown === true) return false
  return error.code === 'arkme-code-2005'
    || stringValue(objectValue(error.responseData).reason).trim() === 'parent_audit_pending'
}

function isChatExtensionParentNotFoundError(error: unknown): error is ArkmeUpstreamResponseError {
  if (!(error instanceof ArkmeUpstreamResponseError) || error.writeOutcomeUnknown === true) return false
  return error.code === 'arkme-code-2001'
    && stringValue(objectValue(error.responseData).reason).trim() === 'parent_not_found'
}

function waitWithAbort(delayMs: number, signal?: AbortSignal): Promise<void> {
  signal?.throwIfAborted()
  if (delayMs <= 0) return Promise.resolve()
  return new Promise<void>((resolve, reject) => {
    const onAbort = () => {
      clearTimeout(timer)
      reject(signal?.reason ?? new DOMException('The operation was aborted', 'AbortError'))
    }
    const timer = setTimeout(() => {
      signal?.removeEventListener('abort', onAbort)
      resolve()
    }, delayMs)
    signal?.addEventListener('abort', onAbort, { once: true })
  })
}

export class ChatService {
  readonly readRecovery?: ChatReadRecovery<ArkmeSourceReadResult>
  readonly memberEvents: MemberEventService
  private favoriteStickerMutationTail: Promise<void> = Promise.resolve()

  /** Bounded 1-retry short backoff when the sender replies to or opens extensions on their own audit-pending message. */
  private async withParentAuditPendingRetry<T>(
    operation: (attempt: number) => Promise<T>,
    session: ArkmeSessionCredentials,
    signal?: AbortSignal,
  ): Promise<T> {
    try {
      return await operation(0)
    } catch (error) {
      if (!isChatExtensionParentAuditPendingError(error)) throw error
      await waitWithAbort(CHAT_EXTENSION_PARENT_AUDIT_PENDING_RETRY_DELAY_MS, signal)
      const active = await this.runtime.requireSession()
      if (active !== undefined && (active.userId !== session.userId || active.refreshToken !== session.refreshToken)) {
        throw new ArkmePluginError('source-read-account-changed', '账号已切换，请重试', false, 409)
      }
      try {
        return await operation(1)
      } catch (retryError) {
        if (isChatExtensionParentAuditPendingError(retryError)) {
          throw new ArkmePluginError(
            CHAT_EXTENSION_PARENT_AUDIT_PENDING_ERROR_CODE,
            CHAT_EXTENSION_PARENT_AUDIT_PENDING_MESSAGE,
            false,
            409,
            { cause: retryError },
          )
        }
        throw retryError
      }
    }
  }

  private sourceChatPost<T>(source:ArkmeSourceRefPayload,path:string,body:Record<string,unknown>,session?:ArkmeSessionCredentials,signal?:AbortSignal,options?:ArkmeRemoteRequestOptions & {refreshOnUnauthorized?:boolean}) {
    const request=source.groupDelegation?{...options,chatAccessRef:source.groupDelegation.accessRef,cacheMs:0,bypassCache:true}:options
    return this.runtime.authenticatedChatPost<T>(path,body,session,signal,...(request===undefined?[]:[request]))
  }

  private resolveDelegatedSendMode(
    source: Pick<ArkmeSourceRefPayload, 'groupDelegation'>,
    rawRep: Record<string, unknown> | undefined,
    speakAsPersonalFlag?: boolean,
  ): { useDelegation: boolean; speakAsPersonal: boolean; speakAsOtherTeam: boolean } {
    const delegation = source.groupDelegation
    if (!delegation) return { useDelegation: false, speakAsPersonal: false, speakAsOtherTeam: false }
    const speakAsPersonal = speakAsPersonalFlag === true && rawRep === undefined
    // Only personal-membership-backed secondary team representations (group_join_at > 0, no independent group_membership_uid)
    // may bypass the entered delegation's chatAccessRef; any forged/cross-team delegated representation stays bound and throws.
    const speakAsOtherTeam = rawRep !== undefined
      && stringValue(rawRep.team_id) !== ''
      && stringValue(rawRep.team_id) !== delegation.teamId
      && rawRep.group_membership_uid === undefined
      && rawRep.group_membership_revision === undefined
      && Number.isSafeInteger(rawRep.group_join_at)
      && Number(rawRep.group_join_at) > 0
    return {
      useDelegation: !speakAsPersonal && !speakAsOtherTeam,
      speakAsPersonal,
      speakAsOtherTeam,
    }
  }

  private sourceMessageCreation<T>(source:Pick<ArkmeSourceRefPayload,'groupDelegation'>,path:Parameters<typeof postChatMessageCreation>[1],body:Record<string,unknown>,session?:ArkmeSessionCredentials,signal?:AbortSignal,options?:ArkmeRemoteRequestOptions & {speakAsPersonal?:boolean}) {
    const rawRep=body.representation===undefined?undefined:objectValue(body.representation)
    const { useDelegation } = this.resolveDelegatedSendMode(source, rawRep, options?.speakAsPersonal)
    const representation=useDelegation?bindGroupSourceRepresentation(source,rawRep):rawRep
    const baseOptions=options===undefined?undefined:(()=>{const {speakAsPersonal:_ignore,...rest}=options;return rest})()
    const request=source.groupDelegation
      ? { ...baseOptions, ...(useDelegation ? { chatAccessRef: source.groupDelegation.accessRef } : {}), trackWriteOutcome: true }
      : baseOptions
    const payload=useDelegation?{...body,representation}:body
    const send = () => postChatMessageCreation<T>(this.runtime,path,payload,session,signal,request)
    if (!groupInteractionTraceEnabled()) return send()
    const mentions = listValue(objectValue(objectValue(body.content_payload).mention_metadata).human_mentions)
    if (!mentions.some(mention => integerLikeValue(objectValue(mention).user_id) > 0)) return send()
    const message = groupInteractionTraceKey(stringValue(body.record_uid))
    groupInteractionTrace('chat-write-start', { message })
    return send().then(result => {
      groupInteractionTrace('chat-write-ack', { message, sequence: numberValue(objectValue(result).seq) })
      return result
    }, error => {
      groupInteractionTrace('chat-write-failed', { message })
      throw error
    })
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
        return this.advanceChatReadCursor(sourceRef, intent.chatUid, intent.readSequence, session, signal, intent)
      })
    }
    this.memberEvents = new MemberEventService(runtime, source, profile, (userId, options) => this.openPrivateChatFromUser(userId, options))
  }

  private async hydrateExtensionMedia(
    projections: readonly ArkmeExtensionMediaProjection[],
    session: ArkmeSessionCredentials,
    signal?: AbortSignal,
  ): Promise<ArkmeMessageCopyLinkExtensionItem[]> {
    const mediaProjections = projections.filter(({ extension }) => extension.mediaItems.length > 0)
    if (mediaProjections.length === 0) return projections.map(({ extension }) => extension)
    let directlyHydrated: Map<string, ReturnType<MediaService['richContentBlocks']>>
    try {
      directlyHydrated = new Map(mediaProjections.map(({ extension, mediaRecord }) => [
        extension.recordUid,
        this.media.richContentBlocks(mediaRecord, session.userId),
      ] as const))
    } catch (error) {
      if (signal?.aborted === true) throw error
      const mediaRecordUids = new Set(mediaProjections.map(({ extension }) => extension.recordUid))
      return projections.map(({ extension }) => mediaRecordUids.has(extension.recordUid)
        ? { ...extension, mediaUnavailable: true }
        : extension)
    }
    const unresolved = mediaProjections.filter(({ extension }) => (directlyHydrated.get(extension.recordUid)?.length ?? 0) === 0)
    if (unresolved.length === 0) {
      return projections.map(({ extension }) => {
        const contentBlocks = directlyHydrated.get(extension.recordUid)
        return contentBlocks === undefined ? extension : { ...extension, contentBlocks }
      })
    }
    try {
      const media = await this.media.hydrateRecordMediaPage(
        unresolved.map(({ mediaRecord }) => mediaRecord),
        session,
        signal,
      )
      const hydratedByRecordUid = new Map(mediaProjections.map(({ extension, mediaRecord }) => {
        const directContentBlocks = directlyHydrated.get(extension.recordUid) ?? []
        const displayItems = directContentBlocks.length > 0
          ? []
          : media.displayItemsByRecordUid.get(extension.recordUid) ?? []
        const contentBlocks = directContentBlocks.length > 0
          ? directContentBlocks
          : this.media.richContentBlocks(mediaRecord, session.userId, displayItems)
        return [extension.recordUid, {
          ...extension,
          ...(contentBlocks.length === 0 ? { mediaUnavailable: true } : { contentBlocks }),
        }] as const
      }))
      return projections.map(({ extension }) => hydratedByRecordUid.get(extension.recordUid) ?? extension)
    } catch (error) {
      if (signal?.aborted === true) throw error
      const mediaRecordUids = new Set(mediaProjections.map(({ extension }) => extension.recordUid))
      return projections.map(({ extension }) => {
        const contentBlocks = directlyHydrated.get(extension.recordUid) ?? []
        if (contentBlocks.length > 0) return { ...extension, contentBlocks }
        return mediaRecordUids.has(extension.recordUid) ? { ...extension, mediaUnavailable: true } : extension
      })
    }
  }

  private async hydrateUploadedExtension(
    extension: ArkmeMessageCopyLinkExtensionItem,
    assets: readonly ArkmeUploadedAsset[],
    session: ArkmeSessionCredentials,
    signal?: AbortSignal,
  ): Promise<ArkmeMessageCopyLinkExtensionItem> {
    if (assets.length === 0) return extension
    const hydrated = await this.hydrateExtensionMedia([{
      extension,
      mediaRecord: uploadedExtensionMediaRecord(extension.recordUid, assets),
    }], session, signal)
    return hydrated[0] ?? { ...extension, mediaUnavailable: true }
  }

  async readDirectBotConversation(
    botId: string,
    chatSessionUid: string,
    options: { signal?: AbortSignal } = {},
  ): Promise<ArkmeBotConversation> {
    const normalizedBotId = botId.trim()
    const normalizedSessionUid = chatSessionUid.trim()
    if (normalizedBotId === '' || normalizedSessionUid === '') {
      throw new ArkmePluginError('bot-chat-target-invalid', 'Bot Chat 会话目标无效', false, 400)
    }
    const session = await this.runtime.requireSession()
    const data = await this.runtime.authenticatedChatPost<Record<string, unknown>>(
      '/api/v1/chat/timeline/page',
      { chat_session_uid: normalizedSessionUid, before_seq: 0, limit: 100 },
      session,
      options.signal,
      {
        lane: 'interactive-read',
        key: `bot-timeline:${normalizedSessionUid}`,
        failureCooldownMs: 2_000,
      },
    )
    if (stringValue(data.chat_session_uid).trim() !== normalizedSessionUid) {
      throw new ArkmePluginError('bot-chat-timeline-contract-invalid', 'Bot Chat 时间线返回了不匹配的会话', true, 502)
    }
    const projected: Array<ArkmeBotConversationMessage & { sequence: number }> = []
    let latestSequence = 0
    for (const raw of listValue(data.items)) {
      const item = objectValue(raw)
      const relation = objectValue(item.relation)
      const record = objectValue(item.record)
      const payload = objectValue(record.payload)
      const relationUid = stringValue(relation.rel_uid).trim()
      const recordUid = stringValue(relation.record_uid).trim()
      const hydratedRecordUid = stringValue(payload.record_uid).trim()
      const sequence = Math.trunc(numberValue(relation.seq))
      const actorKind = Math.trunc(numberValue(relation.sender_actor_kind))
      const senderUserId = Math.trunc(numberValue(relation.sender_user_id))
      const senderBotUid = stringValue(relation.sender_bot_uid).trim()
      const userActor = actorKind === 1 && senderUserId === session.userId && senderBotUid === ''
      const botActor = actorKind === 2 && senderBotUid === normalizedBotId
      if (relationUid === '' || recordUid === ''
        || (hydratedRecordUid !== '' && hydratedRecordUid !== recordUid)
        || !Number.isSafeInteger(sequence) || sequence <= 0
        || (!userActor && !botActor)) {
        throw new ArkmePluginError('bot-chat-timeline-contract-invalid', 'Bot Chat 时间线包含无效消息身份', true, 502)
      }
      latestSequence = Math.max(latestSequence, sequence)
      if (numberValue(record.status) !== 1) continue
      const botMediaRefresh = recordUid !== '' && relationUid !== '' && senderUserId !== 0
        ? { kind: 'chat' as const, chatSessionUid: normalizedSessionUid, recordUid, recordOwnerUserId: chatRecordOwnerUserId(relation, record, payload, senderUserId), relationUid }
        : undefined
      const contentBlocks = this.media.richContentBlocks(item, session.userId, [], undefined, botMediaRefresh)
      const role = userActor ? 'user' as const : 'assistant' as const
      const textContent = stringValue(payload.text_content)
      const createdAtMillis = Math.max(0, Math.trunc(numberValue(relation.attach_at ?? payload.send_at)))
      const action = await this.messageActions?.chatBotMessage({
        userId: session.userId,
        chatSessionUid: normalizedSessionUid,
        relationUid,
        recordUid,
        messageIdentity: relationUid,
        role,
        textContent,
        createdAtMillis,
        sequence,
        senderUserId,
        senderName: userActor ? '我' : 'Bot',
      })
      projected.push({
        messageId: relationUid,
        recordUid,
        role,
        content: textContent,
        status: 'sent',
        createdAtMillis,
        attachments: contentBlocks.map(block => ({
          kind: block.kind,
          fileName: block.fileName,
          mimeType: block.mimeType,
          size: block.size,
          durationMillis: Math.max(0, Math.trunc((block.durationSec ?? 0) * 1_000)),
          width: 0,
          height: 0,
          sortOrder: block.sortOrder,
        })),
        ...(action === undefined ? {} : action),
        sequence,
      })
    }
    projected.sort((left, right) => left.sequence - right.sequence
      || left.createdAtMillis - right.createdAtMillis
      || left.messageId.localeCompare(right.messageId))
    const seenRelationUids = new Set<string>()
    const messages: ArkmeBotConversationMessage[] = []
    for (const item of projected) {
      if (seenRelationUids.has(item.messageId)) continue
      seenRelationUids.add(item.messageId)
      const { sequence: _sequence, ...message } = item
      messages.push(message)
    }
    return { messages, ...(latestSequence > 0 ? { latestSequence } : {}) }
  }

  async sendDirectBotText(
    chatSessionUid: string,
    contentInput: string,
    options: { signal?: AbortSignal } = {},
  ): Promise<ArkmeBotConversationSendResult> {
    const chatSessionUidValue = chatSessionUid.trim()
    const content = contentInput.trim()
    if (chatSessionUidValue === '' || content === '' || content.length > this.runtime.config.maxTextLength) {
      throw new ArkmePluginError('bot-conversation-content-invalid', 'Bot 消息为空或超过长度限制', false, 400)
    }
    const session = await this.runtime.requireSession()
    const recordUid = randomUUID()
    const relationUid = randomUUID()
    const sendAtMillis = Date.now()
    let result: Record<string, unknown>
    try {
      result = await this.postChatTextRecord(
        chatSessionUidValue, content, recordUid, relationUid, sendAtMillis, session, options.signal,
      )
    } catch (error) {
      if (error instanceof ArkmePluginError && (
        error.retryable || ['arkme-network-error', 'arkme-timeout', 'arkme-response-invalid'].includes(error.code)
      )) {
        throw new ArkmePluginError(
          'bot-conversation-send-outcome-unknown',
          '消息发送结果未知，请刷新会话确认；不会自动重试',
          false,
          409,
          { cause: error },
        )
      }
      throw error
    }
    const responseSessionUid = stringValue(result.chat_session_uid).trim()
    const responseRecordUid = stringValue(result.record_uid).trim()
    const responseRelationUid = stringValue(result.rel_uid).trim()
    const sequence = Math.trunc(numberValue(result.seq))
    if (responseSessionUid !== chatSessionUidValue || responseRecordUid !== recordUid
      || responseRelationUid !== relationUid || !Number.isSafeInteger(sequence) || sequence <= 0) {
      throw new ArkmePluginError(
        'bot-conversation-send-outcome-unknown',
        '消息可能已发送，但服务端确认不完整；请刷新会话确认',
        false,
        409,
      )
    }
    this.realtime.scheduleChatSessionProjection(chatSessionUidValue, sequence)
    return {
      userMessage: {
        messageId: responseRelationUid,
        recordUid: responseRecordUid,
        role: 'user',
        content,
        status: 'sent',
        createdAtMillis: sendAtMillis,
        attachments: [],
      },
      botMessages: [],
      status: 'ok',
    }
  }

  async conversationNotification(
    sourceRef: string, enabled?: boolean, signal?: AbortSignal,
  ): Promise<ArkmeChatNotificationResult> {
    const session = await this.runtime.requireSession()
    const target = await this.source.openSourceRef(sourceRef, session.userId)
    if (target.kind !== 'private_chat' && target.kind !== 'group_chat') {
      throw new ArkmePluginError('chat-policy-source-invalid', '仅支持私聊和群聊的消息免打扰', false, 400)
    }
    const policy = enabled === undefined
      ? await readChatPolicy(this.runtime, session, target.ownerRef, signal)
      : await patchChatPolicy(this.runtime, session, target.ownerRef, {
        mute_state: enabled ? 2 : 1, notify_state: enabled ? 2 : 1,
      }, signal)
    // Project only these policy fields; never replace messages, unread cursors or the directory row.
    this.source.applyConfirmedChatPolicy(policy)
    if (enabled !== undefined) void this.realtime.refreshAttentionSummary()
    return { messageDnd: policy.mute_state === 2 || policy.notify_state === 2,
      chatNotificationPolicyUpdatedAtMillis: policy.update_at }
  }

  async directBotNotificationPreference(
    chatSessionUid: string,
    options: { signal?: AbortSignal } = {},
  ): Promise<ArkmeBotNotificationPreference> {
    const { policy } = await this.directBotPolicy(chatSessionUid, options.signal)
    return { muted: numberValue(policy.mute_state) === 2 || numberValue(policy.notify_state) === 2 }
  }

  async updateDirectBotNotificationPreference(
    chatSessionUid: string,
    muted: boolean,
    options: { signal?: AbortSignal } = {},
  ): Promise<ArkmeBotNotificationPreference> {
    const sessionUid = chatSessionUid.trim()
    if (sessionUid === '') throw new ArkmePluginError('bot-chat-target-invalid', 'Bot Chat 会话目标无效', false, 400)
    const session = await this.runtime.requireSession()
    const updated = await patchChatPolicy(this.runtime, session, sessionUid, { mute_state: muted ? 2 : 1, notify_state: muted ? 2 : 1 }, options.signal)
    this.source.applyConfirmedChatPolicy(updated)
    void this.realtime.refreshAttentionSummary()
    return { muted }
  }

  async markDirectBotRead(
    chatSessionUid: string,
    readSequence: number,
    options: { signal?: AbortSignal } = {},
  ): Promise<ArkmeBotConversationReadResult> {
    const sessionUid = chatSessionUid.trim()
    if (sessionUid === '') throw new ArkmePluginError('bot-chat-target-invalid', 'Bot Chat 会话目标无效', false, 400)
    const session = await this.runtime.requireSession()
    const sourceRef = await this.source.sealSourceRef(session.userId, 'private_chat', sessionUid, 'Bot')
    const result = await this.advanceChatReadCursor(sourceRef, sessionUid, readSequence, session, options.signal)
    return { effectiveReadSequence: result.effectiveReadSequence, unreadCount: result.unreadCount }
  }

  private async directBotPolicy(
    chatSessionUid: string,
    signal?: AbortSignal,
  ): Promise<{ session: ArkmeSessionCredentials; sessionUid: string; policy: Record<string, unknown> }> {
    const sessionUid = chatSessionUid.trim()
    if (sessionUid === '') throw new ArkmePluginError('bot-chat-target-invalid', 'Bot Chat 会话目标无效', false, 400)
    const session = await this.runtime.requireSession()
    const data = await this.runtime.authenticatedChatPost<Record<string, unknown>>(
      '/api/v1/chats/policy/get', { chat_session_uid: sessionUid }, session, signal,
    )
    const policy = data
    const updateAt = numberValue(policy.update_at)
    if (stringValue(policy.chat_session_uid).trim() !== sessionUid
      || numberValue(policy.user_id) !== session.userId
      || !['show_in_home_state', 'privacy_state', 'mute_state', 'pin_state', 'notify_state', 'status']
        .every(key => Number.isSafeInteger(numberValue(policy[key])) && numberValue(policy[key]) > 0)
      || !Number.isSafeInteger(updateAt) || updateAt <= 0 || updateAt >= Number.MAX_SAFE_INTEGER) {
      throw new ArkmePluginError('bot-chat-policy-contract-invalid', 'Bot Chat 通知策略响应不完整', true, 502)
    }
    return { session, sessionUid, policy }
  }

  private async serializeFavoriteStickerMutation<T>(work: () => Promise<T>): Promise<T> {
    const pending = this.favoriteStickerMutationTail.then(work)
    this.favoriteStickerMutationTail = pending.then(() => undefined, () => undefined)
    return await pending
  }

  private memberCacheScope(source:ArkmeSourceRefPayload):Promise<string> {
    return source.groupDelegation ? this.source.sourceScopeKey(source) : Promise.resolve(source.ownerRef)
  }

  async cachedSourceMembers(sourceRef: string, signal?: AbortSignal): Promise<ArkmeConversationMemberCache | undefined> {
    signal?.throwIfAborted()
    const session = await this.runtime.requireSession()
    const source = await this.requireReadReceiptChatSource(sourceRef, session.userId)
    if(source.groupDelegation)await this.source.authorizeGroupDelegation(source,session,signal)
    const cached = await this.runtime.stateStore.cachedConversationMembers?.(session.userId, await this.memberCacheScope(source)).catch(() => undefined)
    signal?.throwIfAborted()
    if (cached === undefined) return undefined
    const invalid: string[] = []
    for (const member of cached.items) {
      signal?.throwIfAborted()
      try { await this.openChatMemberRef(member.memberRef, session.userId, source.ownerRef) }
      catch (error) {
        if (!(error instanceof ArkmePluginError)) return undefined
        invalid.push(member.memberRef)
      }
    }
    signal?.throwIfAborted()
    if (invalid.length === 0) { if(source.groupDelegation)await this.source.authorizeGroupDelegation(source,session,signal); return cached }
    await this.runtime.stateStore.forgetCachedMembers?.(session.userId, await this.memberCacheScope(source), invalid).catch(() => undefined)
    return undefined
  }

  /** Read-only human candidates for team management, not group invitations. */
  async teamMemberCandidates(sourceRef: string, options: { cursor?: string; signal?: AbortSignal } = {}): Promise<import('../team-member-add-contract.js').TeamMemberCandidateSourcePage> {
    const session = await this.runtime.requireSession()
    const source = await this.requireReadReceiptChatSource(sourceRef, session.userId)
    if (source.kind !== 'group_chat') throw new ArkmePluginError('team-candidate-source-invalid', '请选择群聊', false, 400)
    const page = await this.pageSourceMembers(sourceRef, { ...options, limit: 50 })
    const presentation = page.items.length ? await this.sourceMembersPresentation(sourceRef, page.items.map(item => item.memberRef), options) : undefined
    const resolved = await Promise.all((presentation?.items ?? []).map(async item => ({
      item, userId: (await this.openChatMemberRef(item.memberRef, session.userId, source.ownerRef)).targetUserId,
    })))
    const remarks = await this.source.privateRemarksByUserIds(resolved.map(item => item.userId), options)
    return { items: resolved.flatMap(({ item, userId }) => typeof userId === 'number' ? [{ userId, displayName: remarks.get(userId) || item.displayName,
      nickname: item.memberName || item.displayName, ...(item.avatarRef ? { avatarRef: item.avatarRef } : {}),
    }] : []), hasMore: page.hasMore, ...(page.nextCursor ? { nextCursor: page.nextCursor } : {}) }
  }

  async pageSourceMembers(sourceRef: string, options: { cursor?: string; limit?: number; signal?: AbortSignal } = {}): Promise<ArkmeConversationMemberPage> {
    options.signal?.throwIfAborted()
    const session = await this.runtime.requireSession()
    const cacheEpoch = this.runtime.memberCacheEpoch?.() ?? 0
    const source = await this.requireReadReceiptChatSource(sourceRef, session.userId)
    const limit = options.limit ?? 50
    if (!Number.isSafeInteger(limit) || limit < 1 || limit > 100) throw new ArkmePluginError('member-page-invalid', '成员分页大小必须为 1 至 100', false, 400)
    const after = options.cursor === undefined ? 0 : await this.openMemberPageCursor(options.cursor, session.userId, source.ownerRef)
    const data = await this.memberRead(session, source, '/api/v1/chats/members/page', {
      chat_session_uid: source.ownerRef, after_user_id: after, limit, active_only: false,
    }, options.signal)
    options.signal?.throwIfAborted()
    const raw = listValue(data.items).map(objectValue)
    const ids = raw.map(item => recordOwnerId(item.user_id))
    const next = recordOwnerId(data.next_user_id)
    const selfRole = chatMemberRole(data.self_role)
    const validSelf = source.groupDelegation
      ? data.access_kind === 'team_delegation' && data.self_role == null
      : selfRole !== 'unknown'
    if (stringValue(data.chat_session_uid) !== source.ownerRef || !Array.isArray(data.items) || typeof data.has_more !== 'boolean' || !validSelf
      || raw.some(item => chatMemberStatus(item.status) === 'unknown')
      || raw.length > limit || ids.some((id, index) => !id || BigInt(id) <= BigInt(index === 0 ? after : ids[index - 1]!))
      || (data.has_more && (raw.length === 0 || next !== ids.at(-1)))) {
      throw new ArkmePluginError('member-page-invalid-response', '成员分页响应无效', true, 502)
    }
    const active = raw.filter(item => chatMemberStatus(item.status) === 'active')
    const items = await this.projectChatMembers(source.ownerRef, active, session, {
      includeViewerLabels: false, includeHumanMentionRefs: false, basicOnly: true,
      ...(options.signal === undefined ? {} : { signal: options.signal }),
    })
    const removedMemberRefs = await Promise.all(raw.filter(item => chatMemberStatus(item.status) !== 'active')
      .map(item => this.sealChatMemberRef(session.userId, source.ownerRef, recordOwnerId(item.user_id))))
    const signingKey = await this.runtime.stateStore.uniqueCode()
    const joinEvents = source.kind === 'group_chat' && this.runtime.config.chatMemberJoinEventsEnabled !== false
      ? await projectArkmeConversationMemberJoinEvents(raw, {
          viewerUserId: session.userId,
          memberRefForUserId: async id => await this.sealChatMemberRef(session.userId, source.ownerRef, id),
          eventIdForStableKey: async stableKey => `arkme-chat-join-v1.${createHmac('sha256', signingKey).update(`${session.userId}|${source.ownerRef}|${stableKey}`).digest('base64url')}`,
        }) : []
    const page: ArkmeConversationMemberPage = {
      kind: 'membership', selfRole, source: await this.source.sourceItem(source),
      items: items.map(({ memberRef, role, status, isSelf, isOwner, joinedAtMillis, memberName }) => ({ memberRef, role, status, isSelf, isOwner, joinedAtMillis, ...(memberName === undefined ? {} : { memberName }) })),
      removedMemberRefs, hasMore: data.has_more, joinEvents,
      ...(data.has_more ? { nextCursor: await this.sealMemberPageCursor(session.userId, source.ownerRef, next) } : {}),
    }
    if (!options.signal?.aborted && cacheEpoch === (this.runtime.memberCacheEpoch?.() ?? 0)) await this.runtime.stateStore.mergeConversationMembers?.(session.userId, await this.memberCacheScope(source), page).catch(() => undefined)
    return page
  }

  async sourceMembersPresentation(sourceRef: string, memberRefs: readonly string[], options: { signal?: AbortSignal } = {}): Promise<ArkmeConversationMemberPresentation> {
    options.signal?.throwIfAborted()
    const session = await this.runtime.requireSession()
    const cacheEpoch = this.runtime.memberCacheEpoch?.() ?? 0
    const source = await this.requireReadReceiptChatSource(sourceRef, session.userId)
    if (memberRefs.length < 1 || memberRefs.length > 50 || new Set(memberRefs).size !== memberRefs.length) {
      throw new ArkmePluginError('member-presentation-invalid', '每次需要 1 至 50 个不同成员引用', false, 400)
    }
    const references = await Promise.all(memberRefs.map(ref => this.openChatMemberRef(ref, session.userId, source.ownerRef)))
    const ids = references.map(ref => ref.targetUserId)
    const data = await this.memberRead(session, source, '/api/v1/chats/members/by-user-ids', {
      chat_session_uid: source.ownerRef, user_ids: ids, active_only: true, include_stats: true,
    }, options.signal)
    options.signal?.throwIfAborted()
    const raw = listValue(data.items).map(objectValue)
    const returnedIds = raw.map(item => recordOwnerId(item.user_id))
    if (stringValue(data.chat_session_uid) !== source.ownerRef || !Array.isArray(data.items) || raw.length > ids.length || new Set(returnedIds).size !== raw.length
      || returnedIds.some(id => !ids.includes(id)) || raw.some(item => chatMemberStatus(item.status) !== 'active')) {
      throw new ArkmePluginError('member-presentation-invalid-response', '成员资料响应无效', true, 502)
    }
    const profiles = await this.profile.publicProfileSummariesByUserIds(returnedIds.filter((id):id is number => typeof id === 'number'), session, options.signal).catch(error => {
      if (options.signal?.aborted) throw error
      return new Map()
    })
    const items = await this.projectChatMembers(source.ownerRef, raw, session, {
      includeViewerLabels: false, includeHumanMentionRefs: source.kind === 'group_chat', profiles,
      ...(options.signal === undefined ? {} : { signal: options.signal }),
    })
    options.signal?.throwIfAborted()
    const unavailableProfileMemberRefs = await Promise.all(returnedIds.filter(id => typeof id !== 'number' || !profiles.has(id)).map(id => this.sealChatMemberRef(session.userId, source.ownerRef, id)))
    const result: ArkmeConversationMemberPresentation = {
      kind: 'presentation', source: await this.source.sourceItem(source), items,
      unavailableProfileMemberRefs,
      removedMemberRefs: memberRefs.filter((_ref, index) => !returnedIds.includes(ids[index]!)),
    }
    if (!options.signal?.aborted && cacheEpoch === (this.runtime.memberCacheEpoch?.() ?? 0)) await this.runtime.stateStore.mergeConversationMembers?.(session.userId, await this.memberCacheScope(source), result).catch(() => undefined)
    return result
  }

  /**
   * Ephemeral group-member online/reachability lookup via POST /api/v1/chats/presence/batch-get.
   * Accepts opaque memberRefs only, enforces session+group binding, chunks at <=100 sequentially,
   * short-circuits on display_mode=off, and never writes to SQLite member caches.
   */
  async sourceMembersPresence(
    sourceRef: string,
    memberRefs: readonly string[],
    options: { signal?: AbortSignal } = {},
  ): Promise<ArkmeGroupMemberPresenceBatch> {
    options.signal?.throwIfAborted()
    const session = await this.runtime.requireSession()
    const source = await this.requireReadReceiptChatSource(sourceRef, session.userId)
    if (!Array.isArray(memberRefs) || memberRefs.length < 1 || memberRefs.length > ARKME_GROUP_MEMBER_PRESENCE_MAX_TARGETS) {
      throw new ArkmePluginError(
        'member-presence-invalid',
        `每次需要 1 至 ${String(ARKME_GROUP_MEMBER_PRESENCE_MAX_TARGETS)} 个成员引用`,
        false,
        400,
      )
    }
    if (source.kind !== 'group_chat' || source.groupDelegation) {
      return { displayMode: 'full', items: {}, failedMemberRefs: [] }
    }
    const uniqueRefs: string[] = []
    const seenRefs = new Set<string>()
    for (const ref of memberRefs) {
      if (typeof ref !== 'string' || ref.trim() === '') {
        throw new ArkmePluginError('member-presence-invalid', '成员引用必须为非空字符串', false, 400)
      }
      if (!seenRefs.has(ref)) {
        seenRefs.add(ref)
        uniqueRefs.push(ref)
      }
    }
    const signingKey = await this.runtime.stateStore.uniqueCode()
    const refsByUserId = new Map<number, string[]>()
    const orderedUserIds: number[] = []
    for (const ref of uniqueRefs) {
      options.signal?.throwIfAborted()
      const opened = await this.openChatMemberRef(ref, session.userId, source.ownerRef, signingKey)
      const targetUserId = opened.targetUserId
      if (typeof targetUserId !== 'number' || !Number.isSafeInteger(targetUserId) || targetUserId <= 0) continue
      if (targetUserId === session.userId) continue
      const existing = refsByUserId.get(targetUserId)
      if (existing === undefined) {
        refsByUserId.set(targetUserId, [ref])
        orderedUserIds.push(targetUserId)
      } else {
        existing.push(ref)
      }
    }
    if (orderedUserIds.length === 0) {
      return { displayMode: 'full', items: {}, failedMemberRefs: [] }
    }
    const items: ArkmeGroupMemberPresenceBatch['items'] = {}
    const failedMemberRefs: string[] = []
    let resolvedDisplayMode = 'full'
    let succeededChunks = 0
    let firstError: unknown
    for (let offset = 0; offset < orderedUserIds.length; offset += ARKME_PRESENCE_BATCH_CHUNK_SIZE) {
      options.signal?.throwIfAborted()
      const chunkUserIds = orderedUserIds.slice(offset, offset + ARKME_PRESENCE_BATCH_CHUNK_SIZE)
      const chunkMemberRefs = chunkUserIds.flatMap(uid => refsByUserId.get(uid) ?? [])
      try {
        const data = await this.runtime.authenticatedChatPost<Record<string, unknown>>(
          '/api/v1/chats/presence/batch-get',
          { user_ids: chunkUserIds, chat_session_uid: source.ownerRef },
          session,
          options.signal,
          {
            lane: 'background-read',
            key: `members:presence:${source.ownerRef}:${String(offset)}`,
            failureCooldownMs: 2_000,
            bypassCache: true,
            bypassInFlight: true,
          },
        )
        options.signal?.throwIfAborted()
        succeededChunks += 1
        const displayMode = stringValue(data.display_mode).trim() || 'full'
        resolvedDisplayMode = displayMode
        if (!isArkmePresenceDisplayModeActive(displayMode)) {
          return { displayMode, items: {}, failedMemberRefs: [] }
        }
        for (const rawItem of listValue(data.items)) {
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
        if (options.signal?.aborted || (error instanceof Error && error.name === 'AbortError')) throw error
        if (
          invalidatesMemberSnapshot(error)
          || (error instanceof ArkmePluginError && (error.upstreamStatus === 401 || error.upstreamStatus === 403 || error.code === 'auth-required'))
        ) {
          throw error
        }
        if (firstError === undefined) firstError = error
        failedMemberRefs.push(...chunkMemberRefs)
      }
    }
    if (succeededChunks === 0 && firstError !== undefined) throw firstError
    return { displayMode: resolvedDisplayMode, items, failedMemberRefs }
  }

  private async memberRead(session: ArkmeSessionCredentials, source: ArkmeSourceRefPayload, path: string, body: Record<string, unknown>, signal?: AbortSignal, cacheMs?: number): Promise<Record<string, unknown>> {
    try {
      return await this.sourceChatPost(source,path, body, session, signal, {
        lane: path.endsWith('/members/page') ? 'interactive-read' : 'background-read', key: `members:${this.runtime.memberCacheEpoch?.() ?? 0}:${path}:${JSON.stringify(body)}`, failureCooldownMs: 2_000,
        ...(cacheMs === undefined ? {} : { cacheMs }),
      })
    } catch (error) {
      if (invalidatesMemberSnapshot(error)) {
        this.runtime.invalidateMemberCache?.()
        await this.runtime.stateStore.clearConversationMembers?.(session.userId, await this.memberCacheScope(source)).catch(() => undefined)
      }
      throw error
    }
  }

  private async sealMemberPageCursor(userId: number, group: string, after: RecordOwnerId): Promise<string> {
    const encoded = encodeOpaqueJson({ userId, group, after })
    const signature = createHmac('sha256', await this.runtime.stateStore.uniqueCode()).update(encoded).digest('base64url')
    return `arkme-member-page-v1.${encoded}.${signature}`
  }

  private async openMemberPageCursor(cursor: string, userId: number, group: string): Promise<RecordOwnerId> {
    const [prefix, encoded, signature, extra] = cursor.split('.')
    if (cursor.length > 4096 || prefix !== 'arkme-member-page-v1' || !encoded || !signature || extra !== undefined) throw new ArkmePluginError('member-cursor-invalid', '成员分页游标无效', false, 400)
    const expected = createHmac('sha256', await this.runtime.stateStore.uniqueCode()).update(encoded).digest('base64url')
    if (Buffer.byteLength(signature) !== expected.length || !timingSafeEqual(Buffer.from(signature), Buffer.from(expected))) throw new ArkmePluginError('member-cursor-invalid', '成员分页游标无效', false, 400)
    let value: Record<string, unknown>
    try { value = objectValue(decodeOpaqueJson(encoded)) } catch { throw new ArkmePluginError('member-cursor-invalid', '成员分页游标无效', false, 400) }
    if (value.userId !== userId || value.group !== group || !recordOwnerId(value.after)) throw new ArkmePluginError('member-cursor-invalid', '成员分页游标与当前账号或群不匹配', false, 403)
    return recordOwnerId(value.after)
  }

  async listSourceMembers(
    sourceRef: string,
    options: { activeOnly?: boolean; signal?: AbortSignal } = {},
  ): Promise<ArkmeConversationMemberList> {
    const session = await this.runtime.requireSession()
    const source = await this.source.openSourceRef(sourceRef, session.userId)
    if (source.kind !== 'group_chat' && source.kind !== 'private_chat') {
      throw new ArkmePluginError('chat-members-source-invalid', '仅支持查看群聊或私聊成员', false)
    }
    const activeOnly = options.activeOnly !== false
    const joinEventsEnabled = source.kind === 'group_chat' && this.runtime.config.chatMemberJoinEventsEnabled !== false
    const rawItems = await this.rawChatMembers(source, joinEventsEnabled ? false : activeOnly, session, options.signal)
    const visibleRawItems = activeOnly
      ? rawItems.filter(item => chatMemberStatus(item.status) === 'active')
      : rawItems
    const members = await this.projectChatMembers(
      source.ownerRef,
      visibleRawItems,
      session,
      {
        includeViewerLabels: source.kind === 'group_chat',
        includeHumanMentionRefs: source.kind === 'group_chat',
        ...(options.signal === undefined ? {} : { signal: options.signal }),
      },
    )
    const signingKey = joinEventsEnabled ? await this.runtime.stateStore.uniqueCode() : ''
    const joinEvents = joinEventsEnabled
      ? await projectArkmeConversationMemberJoinEvents(rawItems, {
        viewerUserId: session.userId,
        memberRefForUserId: async userId => await this.sealChatMemberRef(session.userId, source.ownerRef, userId),
        eventIdForStableKey: async stableKey => `arkme-chat-join-v1.${createHmac('sha256', signingKey)
          .update(`${String(session.userId)}|${source.ownerRef}|${stableKey}`).digest('base64url')}`,
      })
      : undefined
    const result: ArkmeConversationMemberList = {
      source: await this.source.sourceItem(source),
      items: members,
      total: members.length,
      activeCount: members.filter(item => item.status === 'active').length,
      ...(joinEvents === undefined ? {} : { joinEvents }),
    }
    return result
  }

  /** Seal only an owner-authorized article source returned by Record's library. */
  async articleSearchActionRef(raw: Record<string, unknown>, sourceRef: string, signal?: AbortSignal): Promise<string> {
    const session = await this.runtime.requireSession()
    const source = await this.source.openSourceRef(sourceRef, session.userId)
    const share = objectValue(listValue(raw.article_shares)[0])
    const core = objectValue(raw.record_core)
    if(source.groupDelegation) {
      const chat=objectValue(raw.chat_core),occurrence=objectValue(chat.occurrence),owner=recordOwnerId(core.owner_user_id),sender=recordOwnerId(chat.sender_user_id),version=numberValue(core.version)
      if(source.kind!=='group_chat'||chat.chat_session_uid!==source.ownerRef||raw.source_uid!==source.ownerRef||numberValue(raw.source_kind)!==3||!stringValue(occurrence.relation_uid)
        ||!owner||!sender||numberValue(occurrence.sequence)<source.groupDelegation.visibleFromSeq||numberValue(occurrence.approved_record_version)!==version||version<1)throw new ArkmePluginError('long-article-source-invalid','长文群消息来源已变化，请重新搜索',false,403)
      signal?.throwIfAborted()
      return this.sealMessageActionRef(this.messageActionRefPayload({sourceKind:'chat_relation',userId:session.userId,sourceOwnerRef:source.ownerRef,chatSessionUid:source.ownerRef,
        relationUid:stringValue(occurrence.relation_uid),recordOwnerUserId:owner,recordUid:stringValue(raw.record_uid??core.record_uid),senderUserId:sender,senderName:stringValue(core.nickname),title:stringValue(core.title),textContent:stringValue(core.text_content),
        textFormat:arkmeRecordTextFormat(core),sendAtMillis:numberValue(raw.send_at),sourceSequence:numberValue(occurrence.sequence),templateKind:numberValue(core.template_kind),displayKind:numberValue(core.display_kind),audienceKey:await this.source.sourceScopeKey(source)}),await this.runtime.stateStore.uniqueCode())
    }
    if ((source.kind !== 'private_chat' && source.kind !== 'group_chat') || share.chat_session_uid !== source.ownerRef
      || !stringValue(share.relation_uid) || recordOwnerId(share.record_owner_user_id) !== recordOwnerId(core.owner_user_id)) {
      throw new ArkmePluginError('long-article-source-invalid', '长文共享来源无效，请刷新', false, 403)
    }
    signal?.throwIfAborted()
    return this.sealMessageActionRef(this.messageActionRefPayload({ sourceKind: 'chat_relation', userId: session.userId,
      sourceOwnerRef: source.ownerRef, chatSessionUid: source.ownerRef, relationUid: stringValue(share.relation_uid),
      recordOwnerUserId: recordOwnerId(core.owner_user_id), recordUid: stringValue(raw.record_uid), senderUserId: recordOwnerId(share.sender_user_id),
      senderName: stringValue(core.nickname) || 'Arkme用户', title: stringValue(core.title), textContent: stringValue(core.text_content),
      textFormat: arkmeRecordTextFormat(core), sendAtMillis: numberValue(share.activity_at), templateKind: numberValue(core.template_kind), displayKind: numberValue(core.display_kind),
    }), await this.runtime.stateStore.uniqueCode())
  }

  /** Read an existing verified contact conversation without creating or marking it read. */
  async personRecordsForIdentity(chatSessionUid: string, targetUserId: number, cursor?: string, signal?: AbortSignal) {
    const session=await this.runtime.requireSession()
    if(targetUserId===session.userId)return this.personRecordsPage('','',{...(cursor?{cursor}:{}),...(signal?{signal}:{})})
    if(!chatSessionUid||!Number.isSafeInteger(targetUserId)||targetUserId<=0)throw new ArkmePluginError('person-record-identity-invalid','联系人来源不可用',false,400)
    const source=(await this.source.chatSourcesBySessionUids([chatSessionUid],signal)).get(chatSessionUid)
    if(!source||source.kind!=='private_chat'||source.peerUserId!==targetUserId)throw new ArkmePluginError('person-record-identity-unavailable','联系人会话已变化，请重新读取',true,409)
    const memberRef=await this.sealChatMemberRef(session.userId,chatSessionUid,targetUserId)
    return this.personRecordsPage(source.sourceRef,memberRef,{...(cursor?{cursor}:{}),...(signal?{signal}:{})})
  }

  async personRecordsPage(sourceRef: string, memberRef: string, options: { cursor?: string; limit?: number; knownEventRefs?: readonly string[]; validateOnly?: boolean; signal?: AbortSignal } = {}): Promise<import('../person-records.js').PersonRecordsPage> {
    const session = await this.runtime.requireSession()
    const self=!sourceRef&&!memberRef
    const source = self?undefined:await this.source.openSourceRef(sourceRef, session.userId)
    if (!self && source?.kind !== 'group_chat' && source?.kind !== 'private_chat') throw new ArkmePluginError('person-record-source-invalid', '仅支持聊天成员内容', false, 400)
    const target = self?{targetUserId:session.userId}:await this.openChatMemberRef(memberRef, session.userId, source!.ownerRef)
    const eventScope = JSON.stringify([this.runtime.config.environment, this.runtime.config.chatBaseUrl, session.userId, target.targetUserId])
    if ((options.knownEventRefs?.length ?? 0) > 500) throw new ArkmePluginError('person-record-window-full', '已达阅读窗口上限，请重新打开', false, 400)
    const known = new Map<string, string>()
    for (const ref of options.knownEventRefs ?? []) {
      const value = await this.openSignedOpaquePayload(ref, 'arkme-person-event-v1', 'person-record-event-invalid', '消息来源引用已失效')
      if (value.scope !== eventScope || !stringValue(value.uid)) throw new ArkmePluginError('person-record-event-invalid', '消息来源与当前账号或人物不符', false, 403)
      known.set(stringValue(value.uid), ref)
    }
    let data: Record<string, unknown>
    try {
      const body = {
        ...(self?{}:{chat_session_uid:source!.ownerRef}), target_user_id: target.targetUserId, scope:self?'self':'shared', limit: Math.min(50,Math.max(1,Math.trunc(options.limit ?? 20))),
        ...(options.cursor ? { cursor: options.cursor } : {}), known_relations: [...known.keys()], ...(options.validateOnly ? { validate_only: true } : {}),
      }
      data=source?await this.sourceChatPost(source,'/api/v1/chats/members/records/aggregate',body,session,options.signal,{lane:'interactive-read',bypassCache:true}):await this.runtime.authenticatedChatPost('/api/v1/chats/members/records/aggregate',body,session,options.signal,{lane:'interactive-read',bypassCache:true})
    } catch (error) {
      if (!options.cursor && error instanceof ArkmePluginError && [404,501].includes(error.upstreamStatus ?? error.httpStatus)) {
        return { version: 1, supported: false, items: [], hasMore: false, removedEventRefs: [], coverage: 'current_chat_relations' }
      }
      throw error
    }
    if (data.protocol_version !== 1 || data.applied_scope !== (self?'self':'shared')) throw new ArkmePluginError('person-record-protocol-unsupported', '人物内容汇总协议不兼容，请升级服务', false, 501)
    const groups = new Map<string, { source: ArkmeSourceRefPayload; rows: unknown[] }>()
    for (const raw of listValue(data.items)) {
      const row = objectValue(raw); const origin = objectValue(row.source); const relation = objectValue(row.relation)
      const uid = stringValue(origin.chat_session_uid)
      if (!uid || ![1,2].includes(numberValue(origin.kind)) || uid !== relation.chat_session_uid || recordOwnerId(relation.sender_user_id) !== target.targetUserId) throw new ArkmePluginError('person-record-source-invalid', '服务端返回了不匹配的消息来源', false, 502)
      const group = groups.get(uid) ?? { source: { version: 1, userId: session.userId, kind: origin.kind === 1 ? 'private_chat' : 'group_chat', ownerRef: uid, displayName: stringValue(origin.title) || (origin.kind === 1 ? '双方私聊' : '群聊') }, rows: [] }
      group.rows.push(raw); groups.set(uid, group)
    }
    const items: import('../person-records.js').PersonRecordsPage['items'] = []
    const eventOrder = new Map(listValue(data.items).map((raw,index) => [`${stringValue(objectValue(objectValue(raw).relation).chat_session_uid)}\u0000${stringValue(objectValue(objectValue(raw).relation).rel_uid)}`,index]))
    const projectedOrder = new Map<string,number>()
    const secret = await this.runtime.stateStore.uniqueCode()
    for (const group of groups.values()) {
      options.signal?.throwIfAborted()
      const origin = await this.source.sourceItem(group.source)
      const projected = await this.projectChatTimelineItems(group.rows, group.source, session, options.signal, { basicPresentation: true })
      const eventByRecord = new Map(group.rows.map(raw => { const row = objectValue(raw); const relation = objectValue(row.relation); return [stringValue(relation.rel_uid), row] }))
      for (const item of projected) {
        const raw = group.rows.map(objectValue).find(row => stringValue(objectValue(row.relation).record_uid) === item.itemUid && numberValue(objectValue(row.relation).seq) === item.sequence)
        if (!raw) continue
        const uid = stringValue(objectValue(raw.relation).rel_uid)
        if (!eventByRecord.has(uid)) continue
        const encoded = encodeOpaqueJson({ scope: eventScope, uid: `${group.source.ownerRef}\u0000${uid}` })
        const eventRef = `arkme-person-event-v1.${encoded}.${createHmac('sha256',secret).update(encoded).digest('base64url')}`
        projectedOrder.set(eventRef,eventOrder.get(`${group.source.ownerRef}\u0000${uid}`) ?? 0)
        items.push({ ...item, personSource: origin, eventRef, sendAtMillis: numberValue(raw.event_at) })
      }
    }
    const active = await this.runtime.requireSession()
    if (active.userId !== session.userId || active.refreshToken !== session.refreshToken) throw new ArkmePluginError('person-record-account-changed', '账号已切换', false, 403)
    return { version: 1, supported: true, items: items.sort((a,b) => (projectedOrder.get(a.eventRef) ?? 0) - (projectedOrder.get(b.eventRef) ?? 0)), hasMore: data.has_more === true,
      ...(stringValue(data.next_cursor) ? { nextCursor: stringValue(data.next_cursor) } : {}), removedEventRefs: listValue(data.removed_relations).map(uid => known.get(stringValue(uid))).filter((ref): ref is string => ref !== undefined), coverage: 'current_chat_relations' }
  }

  async personRecordsCapabilities(sourceRef: string, memberRef: string, signal?: AbortSignal) {
    const session = await this.runtime.requireSession()
    signal?.throwIfAborted()
    const source = await this.source.openSourceRef(sourceRef, session.userId)
    if (source.kind !== 'group_chat' && source.kind !== 'private_chat') throw new ArkmePluginError('chat-members-source-invalid', '仅支持聊天成员内容', false, 400)
    await this.openChatMemberRef(memberRef, session.userId, source.ownerRef)
    // Existing cloud reads are composed locally; no aggregate cloud endpoint is claimed.
    return { version: 1 as const, shared: true, strategy: 'existing-conversations' as const }
  }

  /** Discover bounded batches; reading this view never creates a chat or marks it read. */
  async personRecordSources(sourceRef: string, memberRef: string, cursor?: string, signal?: AbortSignal): Promise<PersonRecordSourcesPage> {
    signal?.throwIfAborted()
    const session = await this.runtime.requireSession()
    const source = await this.source.openSourceRef(sourceRef, session.userId)
    if (source.kind !== 'group_chat' && source.kind !== 'private_chat') throw new ArkmePluginError('chat-members-source-invalid', '仅支持聊天成员内容', false, 400)
    const target = await this.openChatMemberRef(memberRef, session.userId, source.ownerRef)
    // Signed references identify a person; fresh membership is still required.
    const membership = await this.rawChatMembers(source, false, session, signal)
    if (!membership.some(raw => recordOwnerId(raw.user_id) === target.targetUserId)) {
      throw new ArkmePluginError('chat-member-ref-stale', '该成员已不属于当前会话，请刷新后重试', false, 409)
    }
    const context = { scope: JSON.stringify([this.runtime.config.environment, this.runtime.config.chatBaseUrl, session.userId]), target: target.targetUserId, entry: source.ownerRef }
    const secret = await this.runtime.stateStore.uniqueCode()
    const page: PersonSourcesCursor = cursor ? openPersonSourcesCursor(cursor, secret, context) : { ...context, phase: 'groups', at: Date.now() }
    const items: PersonRecordSourcesPage['items'] = []
    let next: PersonSourcesCursor | undefined
    if (page.phase === 'groups') {
      const after = page.after ?? ''
      const raw = await this.sourceChatPost(source,'/api/v1/chats/common-group/query', { target_user_id: target.targetUserId, after }, session, signal, { lane: 'interactive-read', bypassCache: true })
      const groups = commonGroupChanges(raw, [], after)
      for (const group of groups.items) {
        if (group.uid === source.ownerRef) continue
        items.push({ source: await this.source.sourceItem({ version: 1, userId: session.userId, kind: 'group_chat', ownerRef: group.uid, displayName: group.title || '群聊' }), memberRef: await this.sealChatMemberRef(session.userId, group.uid, target.targetUserId) })
      }
      if (groups.hasMore) next = { ...page, after: groups.next }
      else if (source.kind !== 'private_chat') next = { ...context, phase: 'private', at: page.at }
    } else {
      const raw = await this.sourceChatPost<Record<string, unknown>>(source,'/api/v1/chats/list', { limit: 50, ...(page.directory ? { page_cursor: page.directory } : {}) }, session, signal, { lane: 'interactive-read' })
      if (!Array.isArray(raw.items) || typeof raw.has_more !== 'boolean') throw new ArkmePluginError('person-sources-response-invalid', '共同对话列表响应不完整，请重试', true, 502)
      let found = false
      for (const value of raw.items) {
        const bundle = objectValue(value)
        const chat = objectValue(bundle.session)
        if (![1, 3].includes(numberValue(chat.session_kind)) || recordOwnerId(objectValue(bundle.private_counterpart).user_id) !== target.targetUserId) continue
        const uid = stringValue(chat.chat_session_uid)
        if (!uid) throw new ArkmePluginError('person-sources-response-invalid', '共同对话列表响应不完整，请重试', true, 502)
        const displayName = stringValue(objectValue(bundle.private_supplement).remark).trim() || stringValue(objectValue(bundle.private_supplement).counterpart_name_snapshot).trim() || stringValue(objectValue(bundle.private_counterpart).display_name_snapshot).trim() || '与TA的私聊'
        items.push({ source: { ...await this.source.sourceItem({ version: 1, userId: session.userId, kind: 'private_chat', ownerRef: uid, displayName }), ...(typeof target.targetUserId === 'number' ? {peerUserId: target.targetUserId} : {}) }, memberRef: await this.sealChatMemberRef(session.userId, uid, target.targetUserId) })
        found = true
      }
      if (!found && raw.has_more) {
        const directory = objectValue(raw.next_page_cursor)
        if (!Object.keys(directory).length || JSON.stringify(directory) === JSON.stringify(page.directory)) throw new ArkmePluginError('person-sources-response-invalid', '共同对话分页未推进，请重试', true, 502)
        next = { ...page, directory }
      }
    }
    signal?.throwIfAborted()
    if ((await this.runtime.requireSession()).userId !== session.userId) throw new ArkmePluginError('person-sources-account-changed', '账号已切换，请重新打开', false, 409)
    return { items, hasMore: !!next, ...(next ? { nextCursor: sealPersonSourcesCursor(next, secret) } : {}) }
  }

  async sourceMemberRecords(
    sourceRef: string,
    memberRef: string,
    mode: ArkmeConversationMemberRecordMode,
    options: { limit?: number; beforeSequence?: number; basicPresentation?: boolean; signal?: AbortSignal } = {},
  ): Promise<ArkmeConversationMemberRecordPage> {
    const session = await this.runtime.requireSession()
    const source = await this.source.openSourceRef(sourceRef, session.userId)
    if (source.kind !== 'group_chat' && source.kind !== 'private_chat') {
      throw new ArkmePluginError('chat-members-source-invalid', '仅支持查看群聊或私聊成员快记', false)
    }
    if (mode !== 'owner' && mode !== 'mentioned') {
      throw new ArkmePluginError('chat-member-record-mode-invalid', '成员快记模式无效', false)
    }
    const reference = await this.openChatMemberRef(memberRef, session.userId, source.ownerRef)
    const rawMembers = await this.rawChatMembers(source, false, session, options.signal)
    const members = await this.projectChatMembers(
      source.ownerRef,
      options.basicPresentation ? rawMembers.filter(item => recordOwnerId(item.user_id) === reference.targetUserId) : rawMembers,
      session,
      {
        includeViewerLabels: !options.basicPresentation && source.kind === 'group_chat',
        includeHumanMentionRefs: !options.basicPresentation && source.kind === 'group_chat',
        ...(options.basicPresentation ? { basicOnly: true } : {}),
        ...(options.signal === undefined ? {} : { signal: options.signal }),
      },
    )
    const member = members.find(item => item.memberRef === memberRef)
    if (member === undefined) {
      throw new ArkmePluginError('chat-member-ref-stale', '该成员已不属于当前会话，请刷新后重试', false, 409)
    }
    const limit = Math.min(50, Math.max(1, Math.trunc(options.limit ?? 30)))
    const data = await this.sourceChatPost<Record<string, unknown>>(source,
      '/api/v1/chats/members/records/page',
      {
        chat_session_uid: source.ownerRef,
        member_user_id: reference.targetUserId,
        mode: mode === 'owner' ? 'sent' : 'mentioned',
        before_seq: Math.max(0, Math.trunc(options.beforeSequence ?? 0)),
        limit,
      },
      session,
      options.signal,
      {
        lane: 'interactive-read',
        key: `member-records:${source.ownerRef}:${String(reference.targetUserId)}:${mode}:${String(Math.max(0, Math.trunc(options.beforeSequence ?? 0)))}:${limit}`,
        failureCooldownMs: 2_000,
      },
    )
    const items = await this.projectChatTimelineItems(listValue(data.items), source, session, options.signal, { basicPresentation: options.basicPresentation === true })
    const nextBeforeSequence = Math.max(0, Math.trunc(numberValue(data.next_before_seq)))
    return {
      source: await this.source.sourceItem(source),
      member,
      mode,
      items,
      hasMore: data.has_more === true,
      ...(nextBeforeSequence > 0 ? { nextCursor: { beforeSequence: nextBeforeSequence } } : {}),
    }
  }

  private async requireActiveMemberTarget(source: ArkmeSourceRefPayload, targetUserId: RecordOwnerId, session: ArkmeSessionCredentials, signal?: AbortSignal): Promise<void> {
    signal?.throwIfAborted()
    const data = await this.sourceChatPost<Record<string, unknown>>(source,
      '/api/v1/chats/members/by-user-ids',
      { chat_session_uid: source.ownerRef, user_ids: [targetUserId], active_only: true, include_stats: false },
      session, signal, { lane: 'interactive-read', bypassCache: true },
    )
    signal?.throwIfAborted()
    const raw = listValue(data.items).map(objectValue)
    if (stringValue(data.chat_session_uid) !== source.ownerRef || !Array.isArray(data.items) || raw.length > 1
      || raw.some(member => String(recordOwnerId(member.user_id)) !== String(targetUserId) || chatMemberStatus(member.status) !== 'active')) {
      throw new ArkmePluginError('member-target-invalid-response', '成员身份返回异常，请重试', true, 502)
    }
    if ((await this.runtime.requireSession()).userId !== session.userId) throw new ArkmePluginError('chat-member-account-changed', '账号已切换，请重新打开用户卡片', false, 409)
    signal?.throwIfAborted()
    if (!raw.length) throw new ArkmePluginError('chat-member-ref-stale', '该成员已不属于当前会话，请刷新后重试', false, 409)
  }

  /** Local identity resolution for already-cached public display data. Never authorizes an action. */
  async cachedMemberPersonId(sourceRef: string, memberRef: string, signal?: AbortSignal): Promise<RecordOwnerId> {
    signal?.throwIfAborted()
    const session = await this.runtime.requireSession()
    const source = await this.source.openSourceRef(sourceRef, session.userId)
    if (source.kind !== 'group_chat' && source.kind !== 'private_chat') throw new ArkmePluginError('chat-members-source-invalid', '聊天成员来源无效', false, 400)
    const target = await this.openChatMemberRef(memberRef, session.userId, source.ownerRef)
    signal?.throwIfAborted()
    if ((await this.runtime.requireSession()).userId !== session.userId) throw new ArkmePluginError('chat-member-account-changed', '账号已切换，请重新打开用户卡片', false, 409)
    return target.targetUserId
  }

  async memberWorldTarget(sourceRef: string, memberRef: string, signal?: AbortSignal): Promise<{ userId: RecordOwnerId }> {
    const session = await this.runtime.requireSession()
    signal?.throwIfAborted()
    const source = await this.source.openSourceRef(sourceRef, session.userId)
    if (source.kind !== 'group_chat' && source.kind !== 'private_chat') throw new ArkmePluginError('chat-members-source-invalid', '仅支持从聊天成员查看世界', false, 400)
    const reference = await this.openChatMemberRef(memberRef, session.userId, source.ownerRef)
    await this.requireActiveMemberTarget(source, reference.targetUserId, session, signal)
    return { userId: reference.targetUserId }
  }

  async openPrivateChatFromMember(
    sourceRef: string,
    memberRef: string,
    options: { signal?: AbortSignal } = {},
  ): Promise<ArkmeOpenPrivateChatResult> {
    const session = await this.runtime.requireSession()
    const source = await this.source.openSourceRef(sourceRef, session.userId)
    if (source.kind !== 'group_chat' && source.kind !== 'private_chat') {
      throw new ArkmePluginError('chat-members-source-invalid', '仅支持从聊天成员发起私聊', false)
    }
    const reference = await this.openChatMemberRef(memberRef, session.userId, source.ownerRef)
    if (reference.targetUserId === session.userId) {
      throw new ArkmePluginError('private-chat-self-invalid', '不能给自己发起私聊', false, 409)
    }
    await this.requireActiveMemberTarget(source, reference.targetUserId, session, options.signal)
    return await this.openPrivateChatFromUser(reference.targetUserId, {
      expectedViewerUserId: session.userId,
      ...(options.signal === undefined ? {} : { signal: options.signal }),
    })
  }

  async openPrivateChatFromUser(
    peerUserId: RecordOwnerId,
    options: { presentationDisplayName?: string; expectedViewerUserId?: number; signal?: AbortSignal } = {},
  ): Promise<ArkmeOpenPrivateChatResult> {
    peerUserId=recordOwnerId(peerUserId)
    const session = await this.runtime.requireSession()
    if (options.expectedViewerUserId !== undefined && options.expectedViewerUserId !== session.userId) {
      throw new ArkmePluginError('member-events-unavailable', '账号已切换，请重新打开用户卡片', false, 403)
    }
    if (!recordOwnerId(peerUserId)) {
      throw new ArkmePluginError('private-chat-peer-invalid', '私聊用户参数无效', false)
    }
    if (String(peerUserId) === String(session.userId)) {
      throw new ArkmePluginError('private-chat-self-invalid', '不能给自己发起私聊', false, 409)
    }
    const profile = typeof peerUserId === 'number' ? (await this.profile.publicProfileSummariesByUserIds([peerUserId], session, options.signal).catch(() => new Map())).get(peerUserId) : undefined
    const displayName = options.presentationDisplayName?.trim() || profile?.displayName.trim() || '群成员'
    const data = await this.runtime.authenticatedChatPost<Record<string, unknown>>(
      '/api/v1/chats/create-private',
      {
        chat_session_uid: `chat_session_${randomUUID()}`,
        peer_user_id: peerUserId,
        create_at: Date.now(),
      },
      session,
      options.signal,
    )
    const chatSession = objectValue(data.session)
    const uid = stringValue(chatSession.chat_session_uid).trim()
    if (uid === '') {
      throw new ArkmePluginError('private-chat-contract-invalid', '私聊会话响应不完整', true, 502)
    }
    const existingSource = this.source.cachedChatSource(session.userId, uid)
    const existingPrivateSource = existingSource?.kind === 'private_chat' ? existingSource : undefined
    const unread = objectValue(data.unread_snapshot)
    const latestSequence = numberValue(unread.session_last_seq ?? chatSession.last_seq)
      || existingPrivateSource?.latestSequence
      || 0
    const source: ArkmeSourceItem = {
      sourceRef: existingPrivateSource?.sourceRef
        ?? await this.source.sealSourceRef(session.userId, 'private_chat', uid, displayName),
      sourceKey: existingPrivateSource?.sourceKey
        ?? await this.source.chatDirectorySourceKey(session.userId, uid),
      ...(typeof peerUserId === 'number' ? {peerUserId} : {}),
      kind: 'private_chat',
      displayName: existingPrivateSource?.displayName ?? displayName,
      ...(existingPrivateSource?.avatarRef !== undefined
        ? { avatarRef: existingPrivateSource.avatarRef }
        : profile?.avatarUrl === undefined || typeof peerUserId !== 'number'
          ? {}
          : { avatarRef: await this.profile.sealProfileImageRef(session.userId, peerUserId) }),
      activeAtMillis: numberValue(chatSession.last_active_at) || existingPrivateSource?.activeAtMillis || Date.now(),
      unreadCount: unread.unread_count === undefined
        ? existingPrivateSource?.unreadCount ?? 0
        : numberValue(unread.unread_count),
      ...(latestSequence > 0 ? { latestSequence } : {}),
    }
    this.source.setChatSourceByKey(`${String(session.userId)}:${uid}`, source)
    return { source }
  }

  async openOfficialAuthorPrivateChat(
    options: { signal?: AbortSignal } = {},
  ): Promise<ArkmeOpenPrivateChatResult> {
    const session = await this.runtime.requireSession()
    const existing = await this.findPrivateChatByPeerUserId(OFFICIAL_AUTHOR_USER_ID, session, options.signal)
    if (existing !== undefined) return { source: existing }
    const created = await this.runtime.authenticatedSubjectPost<OfficialAuthorPrivateChatCreateResult>(
      '/api/v1/private/create-chat-ref-asen',
      {
        subject_uid: `dsh_official_author_${randomUUID().replace(/-/g, '')}`,
        network: 'dsh',
        client_name: 'DSH',
        locs: [],
      },
      session,
      options.signal,
    )
    const rmSubjectId = Math.trunc(numberValue(created.rm_subject_id))
    if (!Number.isSafeInteger(rmSubjectId) || rmSubjectId <= 0) {
      if (booleanValue(created.already_exist)) {
        throw new ArkmePluginError('private-chat-self-invalid', '不能给自己发起私聊', false, 409)
      }
      throw new ArkmePluginError('official-author-chat-contract-invalid', '联系作者私聊响应不完整', true, 502)
    }
    const partnerData = await this.runtime.authenticatedSubjectPost<Record<string, unknown>>(
      '/api/v1/private/get-partner-info-v2',
      { rm_subject_ids: [rmSubjectId] },
      session,
      options.signal,
    )
    const partner = listValue(partnerData.item_ls)
      .map(item => objectValue(item))
      .find(item => Math.trunc(numberValue(item.rm_subject_id)) === rmSubjectId)
    if (partner === undefined) {
      throw new ArkmePluginError('official-author-chat-contract-invalid', '联系作者私聊资料缺失，请稍后重试', true, 502)
    }
    const peerUserId = Math.trunc(numberValue(partner.user_id))
    if (!recordOwnerId(peerUserId)) {
      throw new ArkmePluginError('official-author-chat-contract-invalid', '联系作者账号资料缺失，请稍后重试', true, 502)
    }
    const displayName = stringValue(partner.mark).trim()
      || stringValue(partner.nick_name).trim()
      || '作者'
    return await this.openPrivateChatFromUser(peerUserId, {
      presentationDisplayName: displayName,
      ...(options.signal === undefined ? {} : { signal: options.signal }),
    })
  }

  /**
   * Contact-author is an entry point, not a second conversation type. Scan the
   * ordinary directory first so repeated clicks always reuse the existing chat.
   */
  private async findPrivateChatByPeerUserId(
    peerUserId: number,
    session: ArkmeSessionCredentials,
    signal?: AbortSignal,
  ): Promise<ArkmeSourceItem | undefined> {
    let cursor: string | undefined
    for (let pageIndex = 0; pageIndex < 10; pageIndex += 1) {
      const page = await this.source.listSources('root', {
        limit: 50,
        refresh: true,
        ...(cursor === undefined ? {} : { cursor }),
        ...(signal === undefined ? {} : { signal }),
      })
      const existing = page.items.find(source => source.kind === 'private_chat' && source.peerUserId === peerUserId)
      if (existing !== undefined) return existing
      if (!page.hasMore || page.nextCursor === undefined) return undefined
      cursor = page.nextCursor
    }
    return undefined
  }

  async officialAuthorProfile(
    options: { signal?: AbortSignal } = {},
  ): Promise<ArkmeOfficialAuthorProfile> {
    const session = await this.runtime.requireSession()
    const profile = (await this.profile.publicProfileSummariesByUserIds(
      [OFFICIAL_AUTHOR_USER_ID],
      session,
      options.signal,
    )).get(OFFICIAL_AUTHOR_USER_ID)
    if (profile === undefined) {
      return { userId: OFFICIAL_AUTHOR_USER_ID, displayName: OFFICIAL_AUTHOR_FALLBACK_DISPLAY_NAME }
    }
    const displayName = profile.displayName.trim()
      || profile.accountName?.trim()
      || OFFICIAL_AUTHOR_FALLBACK_DISPLAY_NAME
    return {
      userId: OFFICIAL_AUTHOR_USER_ID,
      displayName,
      ...(profile.avatarUrl === undefined ? {} : {
        avatarRef: await this.profile.sealProfileImageRef(session.userId, OFFICIAL_AUTHOR_USER_ID),
      }),
    }
  }

  private async readTopicTimelineRawStream(
    topic: ArkmeSourceItem,
    session: ArkmeSessionCredentials,
    limit: number,
    cursor: ArkmeTimelineCursor | undefined,
    lockedRecordUids: ReadonlySet<string>,
    required: boolean,
    merged: boolean,
    signal?: AbortSignal,
  ): Promise<ArkmeTopicTimelineRawStream> {
    const opened = await this.source.openSourceRef(topic.sourceRef, session.userId)
    if (opened.kind !== 'topic') {
      throw new ArkmePluginError('topic-subtree-source-invalid', '下级主题信息无效，请刷新后重试', true, 409)
    }
    const records: unknown[] = []
    const visited = new Set<string>()
    let pageCursor = cursor
    for (let pageIndex = 0; pageIndex < 100; pageIndex += 1) {
      signal?.throwIfAborted()
      const key = JSON.stringify(pageCursor ?? {})
      if (visited.has(key)) throw new ArkmePluginError('topic-record-page-invalid', '主题快记分页未推进，请重试', true, 502)
      visited.add(key)
      const page = await readTopicRecordPage(this.runtime, session, opened.ownerRef, {
        limit,
        ...(pageCursor === undefined ? {} : { cursor: pageCursor }),
        ...(signal === undefined ? {} : { signal }),
      })
      if (page.privacyState === 2) {
        if (required) throw new ArkmePluginError('topic-privacy-locked', '隐私锁主题不能在 Arkme 插件中查看', false, 403)
        return { topic, topicUid: opened.ownerRef, records: [], hasMore: false }
      }
      let filtered = false
      const discoveredProtectedUids: string[] = []
      for (const raw of page.records) {
        const uid = this.record.recordUid(raw)
        const rawProtected = arkmePrivacyLockedRecord(raw)
        if (rawProtected && uid !== '' && !lockedRecordUids.has(uid)) {
          discoveredProtectedUids.push(uid)
        }
        if ((!isArkmeDSHInputTopic(topic) && isDshAgentInputRawRecord(raw)) || rawProtected || lockedRecordUids.has(uid)) {
          filtered = true
          continue
        }
        records.push(raw)
      }
      if (discoveredProtectedUids.length > 0) {
        this.privacy.observeProtectedRecords?.(session.userId, discoveredProtectedUids)
      }
      if (!merged && !filtered && records.length <= limit) {
        return {
          topic,
          topicUid: opened.ownerRef,
          records,
          hasMore: page.hasMore,
          ...(page.nextCursor === undefined ? {} : { nextCursor: page.nextCursor }),
        }
      }
      if (records.length >= limit) {
        const last = objectValue(records[limit - 1])
        const nextCursor = records.length > limit
          ? { sendAtMillis: numberValue(last.send_at ?? objectValue(last.record_core).send_at), itemUid: this.record.recordUid(last) }
          : page.nextCursor
        return {
          topic,
          topicUid: opened.ownerRef,
          records: records.slice(0, limit),
          hasMore: records.length > limit || page.hasMore,
          ...(nextCursor === undefined ? {} : { nextCursor }),
        }
      }
      if (!page.hasMore) return { topic, topicUid: opened.ownerRef, records, hasMore: false }
      if (page.nextCursor === undefined) {
        throw new ArkmePluginError('topic-record-page-invalid', '主题快记分页信息不完整，请重试', true, 502)
      }
      pageCursor = page.nextCursor
    }
    throw new ArkmePluginError('topic-record-pagination-limit', '主题快记加载页数过多，请稍后重试', true, 502)
  }

  private async readTopicTimelineRawStreams(
    topics: readonly ArkmeSourceItem[],
    session: ArkmeSessionCredentials,
    limit: number,
    cursor: ArkmeTimelineCursor | undefined,
    lockedRecordUids: ReadonlySet<string>,
    signal?: AbortSignal,
  ): Promise<ArkmeTopicTimelineRawStream[]> {
    const results = new Array<ArkmeTopicTimelineRawStream>(topics.length)
    let nextIndex = 0
    let failure: unknown
    const worker = async () => {
      while (failure === undefined) {
        const index = nextIndex
        nextIndex += 1
        if (index >= topics.length) return
        try {
          results[index] = await this.readTopicTimelineRawStream(
            topics[index]!, session, limit, cursor, lockedRecordUids, index === 0, topics.length > 1, signal,
          )
        } catch (cause) {
          failure = cause
          return
        }
      }
    }
    await Promise.all(Array.from(
      { length: Math.min(TOPIC_SUBTREE_READ_CONCURRENCY, topics.length) },
      () => worker(),
    ))
    if (failure !== undefined) throw failure
    return results
  }

  async readSource(
      sourceRef: string,
      options: { limit?: number; cursor?: ArkmeTimelineCursor; signal?: AbortSignal; deferBotProfiles?: boolean } = {},
    ): Promise<ArkmeTimelinePage> {
      const session = await this.runtime.requireSession()
      const source = await this.source.openSourceRef(sourceRef, session.userId)
      const limit = Math.min(100, Math.max(1, Math.trunc(options.limit ?? 30)))
      if (source.kind === 'send_to_self') {
        const privacySnapshot = this.privacy.lockedRecordUidsSnapshot
          ? await this.privacy.lockedRecordUidsSnapshot(session, options.signal)
          : { lockedRecordUids: await this.privacy.lockedRecordUids(session, options.signal), epoch: undefined }
        const lockedRecordUids = privacySnapshot.lockedRecordUids
        const snapshotEpoch = privacySnapshot.epoch
        const rawRecords: unknown[] = []
        const seen = new Set<string>()
        const visited = new Set<string>()
        let cursor = options.cursor
        let hasMore = false
        let nextCursor: ArkmeTimelineCursor | undefined
        for (let pageIndex = 0; pageIndex < 100; pageIndex++) {
          options.signal?.throwIfAborted()
          const key = `${cursor?.sendAtMillis ?? 0}:${cursor?.itemUid ?? ''}`
          if (visited.has(key)) throw new ArkmePluginError('self-feed-cursor-invalid', '发给自己分页未推进，请重试', true, 502)
          visited.add(key)
          const data = await this.runtime.authenticatedPost<Record<string, unknown>>(
            '/api/v1/home/feed/query',
            {
              limit,
              source_kinds: [1, 2],
              ...(cursor?.sendAtMillis === undefined ? {} : { cursor_send_at: cursor.sendAtMillis }),
              ...(cursor?.itemUid === undefined ? {} : { cursor_record_uid: cursor.itemUid }),
            },
            session,
            options.signal,
          )
          // A damaged/partial upstream envelope cannot establish an empty home window.
          if (!Array.isArray(data.items) || typeof data.has_more !== 'boolean'
            || data.items.some(row => !this.record.recordUid(row))) {
            throw new ArkmePluginError('self-feed-response-incomplete', '发给自己记录未读取完整，请重试', true, 502)
          }
          const rows = listValue(data.items)
          let filtered = false
          const discoveredProtectedUids: string[] = []
          for (const raw of rows) {
            const uid = this.record.recordUid(raw)
            const rawProtected = arkmePrivacyLockedRecord(raw)
            if (rawProtected && uid !== '' && !lockedRecordUids.has(uid)) {
              discoveredProtectedUids.push(uid)
            }
            if (isDshAgentInputRawRecord(raw) || rawProtected || lockedRecordUids.has(uid) || seen.has(uid)) {
              filtered = true
              continue
            }
            seen.add(uid)
            rawRecords.push(raw)
          }
          if (discoveredProtectedUids.length > 0) {
            this.privacy.observeProtectedRecords?.(session.userId, discoveredProtectedUids)
          }
          hasMore = data.has_more === true
          const nextSendAt = numberValue(data.next_cursor_send_at)
          const nextUid = stringValue(data.next_cursor_record_uid).trim()
          nextCursor = nextSendAt > 0 && nextUid !== '' ? { sendAtMillis: nextSendAt, itemUid: nextUid } : undefined
          if (rawRecords.length >= limit || !hasMore || !filtered) break
          if (!nextCursor) throw new ArkmePluginError('self-feed-cursor-invalid', '发给自己分页信息缺失，请重试', true, 502)
          cursor = nextCursor
          if (pageIndex === 99) throw new ArkmePluginError('self-feed-pagination-limit', '发给自己加载未完成，请重试', true, 502)
        }
        if (rawRecords.length > limit) {
          rawRecords.length = limit
          const last = objectValue(rawRecords.at(-1))
          nextCursor = { sendAtMillis: numberValue(last.send_at ?? objectValue(last.record_core).send_at), itemUid: this.record.recordUid(last) }
          hasMore = true
        }
        const media = await this.media.hydrateRecordMediaPage(rawRecords, session, options.signal)
        const signingKey = await this.runtime.stateStore.uniqueCode()
        const items = (await Promise.all(rawRecords.map(async raw => {
          const recordUid = this.record.recordUid(raw)
          const displayItems = media.displayItemsByRecordUid.get(recordUid)
          const topic = selfTopicIdentityFromHomeFeed(raw)
          const item = this.record.recordTimelineItemFromRaw(raw, session.userId, {
            ...(displayItems === undefined ? {} : { displayItems }),
            isMe: true,
            ...(topic === undefined ? {} : { selfTopic: {
              topicHierarchyKey: await this.source.topicHierarchyKey(session.userId, topic.topicUid),
              ...(topic.title === '' ? {} : {
                title: topic.title,
                sourceRef: await this.source.sealSourceRef(session.userId, 'topic', topic.topicUid, topic.title),
              }),
            } }),
            mediaUnavailable: media.unavailableRecordUids.has(recordUid),
          })
          if (item.forwardRecords !== undefined) await this.record.hydrateForwardAvatars(raw, session.userId, item)
          const entry = objectValue(raw)
          const core = objectValue(entry.record_core)
          const sourceTopicUid = entry.source_kind === 1 ? ''
            : entry.source_kind === 2 ? stringValue(entry.source_uid).trim() || undefined : undefined
          const assignable = this.withPersonalRecordCapabilities(source, item, session.userId, signingKey,
            numberValue(core.owner_user_id), sourceTopicUid)
          if (!assignable.recordTopicAssignmentRef || !sourceTopicUid) return assignable
          return { ...assignable, recordTopicAssignmentTopicKey: await this.source.topicHierarchyKey(session.userId, sourceTopicUid) }
        }))).filter(item => item.itemUid !== '')
        this.hydrateTimelineExtensionParents(items)
        const projectedItems = items.map(item => this.withRecordMessageActionRef(source, item, session.userId, signingKey))
        const rawSource = await this.source.sourceItem(source)
        const sanitizedSource: ArkmeSourceItem = { ...rawSource }
        delete sanitizedSource.latestPreview
        return {
          source: sanitizedSource,
          items: projectedItems,
          hasMore,
          ...(nextCursor === undefined ? {} : { nextCursor }),
          ...(snapshotEpoch === undefined ? {} : { selfPrivacyEpoch: snapshotEpoch }),
        }
      }
      if (source.kind === 'default_category') {
        const page = await this.record.list(limit, options.cursor?.sendAtMillis !== undefined && options.cursor.itemUid !== undefined
          ? { sendAtMillis: options.cursor.sendAtMillis, recordUid: options.cursor.itemUid }
          : undefined)
        const signingKey = await this.runtime.stateStore.uniqueCode()
        const rawSource = await this.source.sourceItem(source)
        const sanitizedSource: ArkmeSourceItem = { ...rawSource }
        delete sanitizedSource.latestPreview
        return {
          source: sanitizedSource,
          items: page.items.map(item => this.withRecordMessageActionRef(
            source,
            this.withPersonalRecordCapabilities(source, this.record.recordTimelineItem(item), session.userId, signingKey, session.userId, ''),
            session.userId,
            signingKey,
          )),
          hasMore: page.hasMore,
          ...(page.nextCursor === undefined ? {} : {
            nextCursor: { sendAtMillis: page.nextCursor.sendAtMillis, itemUid: page.nextCursor.recordUid },
          }),
          ...(page.selfPrivacyEpoch === undefined ? {} : { selfPrivacyEpoch: page.selfPrivacyEpoch }),
        }
      }
      if (source.kind === 'topic') {
        const metadata = await readTopicMetadata(this.runtime, session, source.ownerRef, options.signal)
        if (metadata.privacyState === 2) {
          throw new ArkmePluginError('topic-privacy-locked', '隐私锁主题不能在 Arkme 插件中查看', false, 403)
        }
        const exactTopicSource = async (): Promise<ArkmeSourceItem[]> => [{
          ...await this.source.sourceItem(source),
          topicKind: metadata.topicKind,
          topicHierarchyKey: typeof this.source.topicHierarchyKey === 'function'
            ? await this.source.topicHierarchyKey(session.userId, source.ownerRef)
            : sourceRef,
        }]
        // System DSH archives are absent from the personal directory. Only
        // authoritative metadata may opt their exact source into archive reads.
        const subtreeSourcesPromise = metadata.topicKind === ARKME_DSH_INPUT_TOPIC_KIND
          ? exactTopicSource()
          : typeof this.source.topicSubtreeSources === 'function'
          ? this.source.topicSubtreeSources(sourceRef, options.signal).catch(async cause => {
            if (options.signal?.aborted === true) throw cause
            return await exactTopicSource()
          })
          : exactTopicSource()
        const [privacySnapshot, subtreeSources] = await Promise.all([
          this.privacy.lockedRecordUidsSnapshot
            ? this.privacy.lockedRecordUidsSnapshot(session, options.signal)
            : this.privacy.lockedRecordUids(session, options.signal).then(lockedRecordUids => ({ lockedRecordUids, epoch: undefined })),
          subtreeSourcesPromise,
        ])
        const lockedRecordUids = privacySnapshot.lockedRecordUids
        const snapshotEpoch = privacySnapshot.epoch
        const streams = await this.readTopicTimelineRawStreams(
          subtreeSources, session, limit, options.cursor, lockedRecordUids, options.signal,
        )
        const candidates: Array<{
          raw: unknown
          topic: ArkmeSourceItem
          topicUid: string
          item: ArkmeTimelineItem
        }> = []
        const seenRecordUids = new Set<string>()
        for (const stream of streams) {
          const topicHierarchyKey = stream.topic.topicHierarchyKey
          if (topicHierarchyKey === undefined) continue
          for (const raw of stream.records) {
            const item = this.record.recordTimelineItemFromRaw(raw, session.userId, {
              isMe: true,
              selfTopic: {
                topicHierarchyKey,
                sourceRef: stream.topic.sourceRef,
                title: stream.topic.displayName,
              },
            })
            if (item.itemUid === '' || seenRecordUids.has(item.itemUid)) continue
            seenRecordUids.add(item.itemUid)
            candidates.push({ raw, topic: stream.topic, topicUid: stream.topicUid, item })
          }
        }
        candidates.sort((left, right) => right.item.sendAtMillis - left.item.sendAtMillis
          || right.item.itemUid.localeCompare(left.item.itemUid))
        const selected = candidates.slice(0, limit)
        const rawRecords = selected.map(candidate => candidate.raw)
        const media = await this.media.hydrateRecordMediaPage(rawRecords, session, options.signal)
        const signingKey = await this.runtime.stateStore.uniqueCode()
        const records: ArkmeTimelineItem[] = []
        for (const { raw, topic, topicUid } of selected) {
          const recordUid = this.record.recordUid(raw)
          const displayItems = media.displayItemsByRecordUid.get(recordUid)
          const topicHierarchyKey = topic.topicHierarchyKey!
          const item = this.record.recordTimelineItemFromRaw(raw, session.userId, {
            ...(displayItems === undefined ? {} : { displayItems }),
            isMe: true,
            selfTopic: {
              topicHierarchyKey,
              sourceRef: topic.sourceRef,
              title: topic.displayName,
            },
            mediaUnavailable: media.unavailableRecordUids.has(recordUid),
          })
          if (item.forwardRecords !== undefined) await this.record.hydrateForwardAvatars(raw, session.userId, item)
          const assignable = this.withPersonalRecordCapabilities(source, item, session.userId, signingKey,
            numberValue(objectValue(raw).owner_user_id), topicUid)
          records.push(assignable.recordTopicAssignmentRef === undefined
            ? assignable
            : { ...assignable, recordTopicAssignmentTopicKey: topicHierarchyKey })
        }
        const hasMore = candidates.length > limit || streams.some(stream => stream.hasMore)
        const lastItem = selected.at(-1)?.item
        if (hasMore && lastItem === undefined) {
          throw new ArkmePluginError('topic-subtree-page-invalid', '下级主题快记分页未推进，请重试', true, 502)
        }
        const currentSource = subtreeSources[0] ?? await this.source.sourceItem(source)
        const sanitizedTopicSource: ArkmeSourceItem = {
          ...currentSource,
          topicKind: metadata.topicKind,
          displayName: arkmeTopicDisplayName(currentSource.displayName, metadata.topicKind),
        }
        delete sanitizedTopicSource.latestPreview
        return {
          source: sanitizedTopicSource,
          items: records.map(item => this.withRecordMessageActionRef(source, item, session.userId, signingKey)),
          hasMore,
          ...(hasMore ? subtreeSources.length === 1 && streams[0]?.nextCursor !== undefined
            ? { nextCursor: streams[0].nextCursor }
            : lastItem === undefined ? {} : {
              nextCursor: { sendAtMillis: lastItem.sendAtMillis, itemUid: lastItem.itemUid },
            } : {}),
          ...(snapshotEpoch === undefined ? {} : { selfPrivacyEpoch: snapshotEpoch }),
        }
      }
      const aiPolishDecorations = source.kind === 'group_chat' && options.cursor === undefined
        ? Promise.allSettled([
          this.aiPolish.queryGroupAiPolishConfig(source.ownerRef, session, options.signal),
          this.aiPolish.queryGroupAiPolishNotices(source.ownerRef, session, options.signal),
        ])
        : undefined
      if (options.cursor?.afterSequence !== undefined) {
        const firstUnread = options.cursor.firstUnread === true
        if (firstUnread && source.groupDelegation) throw new ArkmePluginError('chat-unread-locate-unsupported', '当前会话需要按消息分页定位', false, 501)
        let afterSequence = options.cursor.afterSequence
        const pageLimit = firstUnread ? 1 : limit
        const signal = firstUnread ? AbortSignal.any([...(options.signal ? [options.signal] : []), AbortSignal.timeout(30_000)]) : options.signal
        for (;;) {
          signal?.throwIfAborted()
          const data = await this.sourceChatPost<Record<string, unknown>>(source,
            '/api/v1/chat/timeline/tail',
            { chat_session_uid: source.ownerRef, after_seq: afterSequence, limit: pageLimit, ...(firstUnread ? { first_unread: true } : {}) },
            session,
            signal,
            {
              lane: 'interactive-read',
              key: `timeline-tail:${source.ownerRef}:${String(afterSequence)}:${String(pageLimit)}${firstUnread ? ":first-unread" : ""}`,
              failureCooldownMs: 2_000,
            },
          ).catch(caught => {
            if (firstUnread && (isBackendRouteUnavailable(caught) || caught instanceof ArkmePluginError && (caught.upstreamStatus === 400 || caught.code === 'arkme-code-1001'))) {
              throw new ArkmePluginError('chat-unread-locate-unsupported', '当前服务需要按消息分页定位', false, 501)
            }
            throw caught
          })
          if (firstUnread && data.first_unread !== true) throw new ArkmePluginError('chat-unread-locate-unsupported', '当前服务需要按消息分页定位', false, 501)
          if (firstUnread && listValue(data.items).some(raw => ![1, 2, 4].includes(numberValue(objectValue(objectValue(raw).record).status)))) {
            throw new ArkmePluginError('chat-timeline-content-pending', '消息加载失败，请重试', true, 503)
          }
          const items = await this.projectChatTimelineItems(listValue(data.items), source, session, signal,
            { basicPresentation: true, ...(options.deferBotProfiles ? { deferBotProfiles: true } : {}) })
          const nextAfterSequence = Math.max(afterSequence, Math.trunc(numberValue(data.next_after_seq)))
          const hasMore = nextAfterSequence > afterSequence
          if (firstUnread) {
            const incoming = items.filter(item => (item.sequence ?? 0) > afterSequence && item.status === 1 && item.recordOwnerUserId && (item.isIncomingForRead ?? !item.isMe))
            if (incoming.length || !hasMore) return { source: await this.source.sourceItem(source), items: incoming, hasMore: false }
            afterSequence = nextAfterSequence
            continue
          }
          return {
            source: await this.source.sourceItem(source),
            items,
            hasMore,
            ...(hasMore ? { nextCursor: { afterSequence: nextAfterSequence } } : {}),
          }
        }
      }
      const data = await this.sourceChatPost<Record<string, unknown>>(source,
        '/api/v1/chat/timeline/page',
        {
          chat_session_uid: source.ownerRef,
          before_seq: Math.max(0, Math.trunc(options.cursor?.beforeSequence ?? 0)),
          limit,
        },
        session,
        options.signal,
        {
          lane: 'interactive-read',
          key: `timeline:${source.ownerRef}:${String(Math.max(0, Math.trunc(options.cursor?.beforeSequence ?? 0)))}:${String(limit)}`,
          failureCooldownMs: 2_000,
        },
      )
      const items = await this.projectChatTimelineItems(listValue(data.items), source, session, options.signal)
      const beforeSequence = numberValue(data.next_before_seq)
      let aiPolishSettings: ArkmeGroupAiPolishSnapshot | undefined
      let aiPolishNotices: ArkmeGroupAiPolishNotice[] | undefined
      if (aiPolishDecorations !== undefined) {
        const [settingsResult, noticesResult] = await aiPolishDecorations
        if (settingsResult.status === 'fulfilled') {
          aiPolishSettings = this.aiPolish.groupAiPolishSnapshot(sourceRef, source.displayName, settingsResult.value)
        }
        if (noticesResult.status === 'fulfilled') aiPolishNotices = noticesResult.value
      }
      return {
        source: await this.source.sourceItem(source),
        items,
        ...(aiPolishSettings === undefined ? {} : { aiPolishSettings }),
        ...(aiPolishNotices === undefined ? {} : { aiPolishNotices }),
        hasMore: data.has_more === true,
        ...(beforeSequence > 0 ? { nextCursor: { beforeSequence } } : {}),
      }
    }

  async readSourceAround(
    sourceRef: string,
    itemUid: string,
    recordOwnerUserId: RecordOwnerId,
    options: { beforeLimit?: number; afterLimit?: number; signal?: AbortSignal } = {},
  ): Promise<ArkmeTimelineAroundPage> {
    const normalizedItemUid = itemUid.trim()
    const normalizedOwnerUserId = recordOwnerId(recordOwnerUserId)
    if (normalizedItemUid === '' || normalizedOwnerUserId === 0) {
      throw new ArkmePluginError('chat-timeline-around-target-invalid', '要定位的快记信息不完整', false, 400)
    }
    const session = await this.runtime.requireSession()
    const source = await this.source.openSourceRef(sourceRef, session.userId)
    if (source.kind !== 'private_chat' && source.kind !== 'group_chat') {
      throw new ArkmePluginError('chat-timeline-around-source-invalid', '仅聊天中的快记支持精确定位', false, 400)
    }
    const beforeLimit = Math.min(50, Math.max(1, Math.trunc(options.beforeLimit ?? 20)))
    const afterLimit = Math.min(50, Math.max(1, Math.trunc(options.afterLimit ?? 20)))
    const data = await this.sourceChatPost<Record<string, unknown>>(source,
      '/api/v1/chat/timeline/around',
      {
        chat_session_uid: source.ownerRef,
        record_uid: normalizedItemUid,
        record_owner_user_id: normalizedOwnerUserId,
        before_limit: beforeLimit,
        after_limit: afterLimit,
      },
      session,
      options.signal,
      {
        lane: 'interactive-read',
        key: `timeline-around:${source.ownerRef}:${String(normalizedOwnerUserId)}:${normalizedItemUid}:${beforeLimit}:${afterLimit}`,
        cancelWhenUnobserved: true,
      },
    )
    const responseSessionUid = stringValue(data.chat_session_uid).trim()
    if (responseSessionUid !== '' && responseSessionUid !== source.ownerRef) {
      throw new ArkmePluginError('chat-timeline-around-contract-invalid', '定位结果不属于当前会话', true, 502)
    }
    const rawItems = listValue(data.items)
    const rawAnchor = objectValue(data.anchor)
    if (Object.keys(rawAnchor).length > 0) rawItems.push(rawAnchor)
    const items = await this.projectChatTimelineItems(rawItems, source, session, options.signal)
    const uniqueItems = [...new Map(items.map(item => [item.itemUid, item])).values()]
      .sort((left, right) => (left.sequence ?? 0) - (right.sequence ?? 0) || left.sendAtMillis - right.sendAtMillis)
    const anchorIndex = uniqueItems.findIndex(item => item.itemUid === normalizedItemUid)
    if (anchorIndex < 0) {
      throw new ArkmePluginError('chat-timeline-around-anchor-missing', '未找到要定位的快记', false, 404)
    }
    const anchorSequence = Math.max(0, Math.trunc(numberValue(data.anchor_seq))) || uniqueItems[anchorIndex]?.sequence || 0
    const olderCursorSequence = Math.max(0, Math.trunc(numberValue(data.older_cursor_seq)))
    const newerCursorSequence = Math.max(0, Math.trunc(numberValue(data.newer_cursor_seq)))
    const latestKnownSequence = Math.max(0, Math.trunc(numberValue(data.latest_known_seq)))
    return {
      source: await this.source.sourceItem(source),
      items: uniqueItems,
      anchorItemUid: normalizedItemUid,
      anchorSequence,
      anchorIndex,
      olderHasMore: data.older_has_more === true,
      newerHasMore: data.newer_has_more === true,
      ...(data.older_has_more === true && olderCursorSequence > 0 ? { olderCursor: { beforeSequence: olderCursorSequence } } : {}),
      ...(data.newer_has_more === true && newerCursorSequence > 0 ? { newerCursor: { afterSequence: newerCursorSequence } } : {}),
      ...(latestKnownSequence > 0 ? { latestKnownSequence } : {}),
    }
  }

  private async scopedMessageSource(reference:{chatSessionUid:string;audienceKey?:string},session:ArkmeSessionCredentials,sourceRef?:string):Promise<ArkmeSourceRefPayload|undefined> {
    if(sourceRef===undefined) {
      if(reference.audienceKey!==undefined)throw new ArkmePluginError('message-source-required','该群消息操作需要原团队来源，请重新打开',false,403)
      return undefined
    }
    const source=await this.source.openSourceRef(sourceRef,session.userId)
    const audience=source.groupDelegation?await this.source.sourceScopeKey(source):undefined
    if(source.kind!=='group_chat'||source.ownerRef!==reference.chatSessionUid||audience!==reference.audienceKey)throw new ArkmePluginError('message-source-mismatch','消息操作与当前群来源不匹配，请刷新后重试',false,403)
    return source
  }

  async reportMessage(messageRef:string,reportType:1|2|3|4,options:{sourceRef?:string;reason?:string;requestUid?:string;signal?:AbortSignal}={}):Promise<ArkmeMessageReportResult> {
    const session=await this.runtime.requireSession(),reference=await this.openMessageRef(messageRef,session.userId)
    const source=await this.scopedMessageSource(reference,session,options.sourceRef),reason=options.reason?.trim()??''
    if(![1,2,3,4].includes(reportType)||(reportType===4&&reason==='')||[...reason].length>500)throw new ArkmePluginError('message-report-invalid','举报类型或补充说明无效',false)
    const body={chat_session_uid:reference.chatSessionUid,rel_uid:reference.relationUid,...(options.requestUid?.trim()?{request_uid:options.requestUid.trim()}:{}),report_type:reportType,...(reason?{reason}:{})}
    const data=source?await this.sourceChatPost<Record<string,unknown>>(source,'/api/v1/chats/report',body,session,options.signal):await this.runtime.authenticatedChatPost<Record<string,unknown>>('/api/v1/chats/report',body,session,options.signal)
    const report=objectValue(data.report),reportUid=stringValue(report.report_uid).trim()
    if(!reportUid)throw new ArkmePluginError('message-report-invalid-response','举报服务返回无效',true,502)
    return {messageRef,reportUid,status:numberValue(report.status)}
  }

  private async withChatRecall<T>(sourceRef: string, signal: AbortSignal | undefined,
    run: (owner: ConversationRecallOwner, chatUid: string, userId: number) => Promise<T>): Promise<T> {
    const session = await this.runtime.requireSession()
    const source = await this.source.openSourceRef(sourceRef, session.userId)
    if ((source.kind !== 'private_chat' && source.kind !== 'group_chat') || source.groupDelegation) {
      throw new ArkmePluginError('recall-source-invalid', '此对话不支持查看或修改撤回设置', false, 403)
    }
    const assertCurrent = async () => {
      signal?.throwIfAborted()
      const current = await this.runtime.accountScopedSession()
      if (current?.userId !== session.userId || current.refreshToken !== session.refreshToken) {
        throw new ArkmePluginError('account-changed', '登录账号已变化，请重新打开对话', false, 409)
      }
    }
    const codec = recallChatCodec(await this.runtime.stateStore.uniqueCode(), this.runtime.config.environment, session.userId, source.ownerRef)
    const owner = new ConversationRecallOwner({ kind: source.kind, uid: source.ownerRef }, session.userId, async (path, body, read) => {
      await assertCurrent()
      const value = await this.sourceChatPost(source, '/api/v1/chats/messages/' + path, body, session, signal,
        read ? { lane: 'interactive-read', bypassCache: true, cancelWhenUnobserved: true, stringIdFields: ['actor_user_id'] }
          : { trackWriteOutcome: true, stringIdFields: ['actor_user_id'] })
      await assertCurrent()
      return value
    }, codec)
    return run(owner, source.ownerRef, session.userId)
  }

  async recallPolicy(sourceRef: string, signal?: AbortSignal) {
    return this.withChatRecall(sourceRef, signal, owner => owner.policy())
  }

  async changeRecallPolicy(sourceRef: string, command: RecallCommand, signal?: AbortSignal) {
    return this.withChatRecall(sourceRef, signal, async (owner, chatUid, userId) => {
      const sourceKey = await this.source.chatDirectorySourceKey(userId, chatUid)
      const event = await owner.change(command)
      this.realtime?.scheduleChatSessionProjection?.(chatUid, 0, undefined, false, true, 0, event.createdAtMillis || Date.now())
      return { event, sourceKey }
    })
  }

  async recallSnapshot(sourceRef: string, snapshotRef: string, signal?: AbortSignal) {
    return this.withChatRecall(sourceRef, signal, owner => owner.snapshot(snapshotRef))
  }

  async changeChatMessage(sourceRef: string, actionRef: string, action: 'delete' | 'recall', signal?: AbortSignal) {
    if (action !== 'delete' && action !== 'recall') throw new TypeError('Unsupported message action')
    const session = await this.runtime.requireSession()
    const source = await this.source.openSourceRef(sourceRef, session.userId)
    if (source.kind !== 'private_chat' && source.kind !== 'group_chat') throw new ArkmePluginError('chat-message-action-invalid', '仅支持私聊和群聊消息', false, 400)
    const reference = await this.openMessageActionRef(actionRef, session.userId, source)
    if (reference.sourceKind !== 'chat_relation' || !reference.relationUid || reference.chatSessionUid !== source.ownerRef) {
      throw new ArkmePluginError('chat-message-action-invalid', '请重新选择会话中的消息', false, 400)
    }
    if ((await this.runtime.requireSession()).userId !== session.userId) throw new ArkmePluginError('account-changed', '账号已切换', false, 409)
    const path = action === 'delete' ? '/api/v1/chats/messages/delete/v2' : '/api/v1/chats/messages/recall'
    const data = await this.sourceChatPost<Record<string, unknown>>(source, path,
      { chat_session_uid: reference.chatSessionUid, rel_uid: reference.relationUid }, session, signal, { trackWriteOutcome: true })
      .catch(error => { throw (action === 'recall' ? recallUnavailableError(error) : undefined) ?? error })
    const changedAtMillis = numberValue(action === 'delete' ? data.deleted_at : data.withdrawn_at)
    if (data.chat_session_uid !== reference.chatSessionUid || data.rel_uid !== reference.relationUid || !Number.isSafeInteger(changedAtMillis) || changedAtMillis <= 0) {
      throw new ArkmePluginError('chat-message-action-unconfirmed', '无法确认消息操作结果', true, 502)
    }
    if ((await this.runtime.requireSession()).userId !== session.userId) throw new ArkmePluginError('account-changed', '账号已切换', false, 409)
    if (!source.groupDelegation) {
      this.realtime?.scheduleChatSessionProjection?.(reference.chatSessionUid, reference.sourceSequence, undefined, false, true, 0, changedAtMillis)
    }
    return {
      timelineItemKey: await this.source.chatTimelineItemKey(session.userId, reference.chatSessionUid, reference.relationUid),
      sourceKey: await this.source.chatDirectorySourceKey(session.userId, reference.chatSessionUid),
      throughSequence: reference.sourceSequence,
      changedAtMillis,
      ...(action === 'recall' && !source.groupDelegation ? {
        snapshotRef: recallChatCodec(await this.runtime.stateStore.uniqueCode(), this.runtime.config.environment,
          session.userId, source.ownerRef).seal(reference.relationUid, 'snapshot'),
      } : {}),
    }
  }

  async withdrawGroupMessage(messageWithdrawalRef:string,options:{sourceRef?:string;signal?:AbortSignal}={}):Promise<ArkmeMessageWithdrawalResult> {
    const session=await this.runtime.requireSession(),normalized=messageWithdrawalRef.trim(),reference=await this.openMessageWithdrawalRef(normalized,session.userId)
    const source=await this.scopedMessageSource(reference,session,options.sourceRef),body={chat_session_uid:reference.chatSessionUid,rel_uid:reference.relationUid}
    const data=source?await this.sourceChatPost<Record<string,unknown>>(source,'/api/v1/chats/messages/withdraw',body,session,options.signal):await this.runtime.authenticatedChatPost<Record<string,unknown>>('/api/v1/chats/messages/withdraw',body,session,options.signal)
    const at=numberValue(data.withdrawn_at)
    if(stringValue(data.chat_session_uid).trim()!==reference.chatSessionUid||stringValue(data.rel_uid).trim()!==reference.relationUid||!Number.isSafeInteger(at)||at<=0||typeof data.already_withdrawn!=='boolean')throw new ArkmePluginError('message-withdraw-invalid-response','撤回服务返回无效',true,502)
    return {messageWithdrawalRef:normalized,timelineItemKey:await this.source.chatTimelineItemKey(session.userId,reference.chatSessionUid,reference.relationUid),withdrawnAtMillis:at,alreadyWithdrawn:data.already_withdrawn}
  }

  async groupSelfNickname(sourceRef: string, signal?: AbortSignal): Promise<ArkmeGroupSelfNickname> {
    const session = await this.runtime.requireSession()
    const source = await this.source.openSourceRef(sourceRef.trim(), session.userId)
    if (source.kind !== 'group_chat') throw new ArkmePluginError('group-source-invalid', '仅支持群聊昵称', false, 400)
    const data = await this.memberRead(session, source, '/api/v1/chats/members/by-user-ids', {
      chat_session_uid: source.ownerRef, user_ids: [session.userId], active_only: true, include_stats: false,
    }, signal)
    const items = listValue(data.items).map(objectValue)
    if (stringValue(data.chat_session_uid) !== source.ownerRef || items.length !== 1
      || numberValue(items[0]!.user_id) !== session.userId || numberValue(items[0]!.status) !== 1) {
      throw new ArkmePluginError('group-self-nickname-unavailable', '当前群成员信息不可用', false, 403)
    }
    return { sourceRef: sourceRef.trim(), memberRef: await this.sealChatMemberRef(session.userId, source.ownerRef, session.userId),
      nickname: stringValue(items[0]!.display_name_snapshot).trim() }
  }

  async setGroupSelfNickname(sourceRef: string, nickname: string, signal?: AbortSignal): Promise<ArkmeGroupSelfNickname> {
    const value = nickname.trim()
    if (!value || [...value].length > 10) throw new ArkmePluginError('group-self-nickname-invalid', '昵称不能为空，且不能超过10个字', false, 400)
    const session = await this.runtime.requireSession()
    const source = await this.source.openSourceRef(sourceRef.trim(), session.userId)
    if (source.kind !== 'group_chat') throw new ArkmePluginError('group-source-invalid', '仅支持群聊昵称', false, 400)
    const data = await this.sourceChatPost<Record<string, unknown>>(source,'/api/v1/chats/members/update', {
      chat_session_uid: source.ownerRef, target_user_id: session.userId, action: 4, display_name_snapshot: value,
    }, session, signal)
    const item = objectValue(data.item)
    const accepted = stringValue(item.display_name_snapshot).trim()
    if (stringValue(data.chat_session_uid) !== source.ownerRef || numberValue(item.user_id) !== session.userId
      || numberValue(item.status) !== 1 || !accepted || [...accepted].length > 10) {
      throw new ArkmePluginError('group-self-nickname-invalid-response', '群昵称保存响应无效，请重新读取后重试', true, 502)
    }
    this.runtime.invalidateMemberCache?.()
    const memberRef = await this.sealChatMemberRef(session.userId, source.ownerRef, session.userId)
    const cached = await this.runtime.stateStore.cachedConversationMembers?.(session.userId, await this.memberCacheScope(source)).catch(() => undefined)
    const previous = cached?.items.find(member => member.memberRef === memberRef)
    if (previous !== undefined) {
      await this.runtime.stateStore.mergeConversationMembers?.(session.userId, await this.memberCacheScope(source), {
        kind: 'presentation', source: await this.source.sourceItem(source),
        items: [{ ...previous, memberName: accepted, displayName: accepted }],
        removedMemberRefs: [], unavailableProfileMemberRefs: [],
      }).catch(async () => { await this.runtime.stateStore.forgetCachedMembers?.(session.userId, await this.memberCacheScope(source), [memberRef]) })
    }
    return { sourceRef: sourceRef.trim(), memberRef, nickname: accepted }
  }

  async removeGroupMember(
    sourceRef: string,
    memberRef: string,
    options: { preventRejoin?: boolean; signal?: AbortSignal } = {},
  ): Promise<ArkmeGroupMemberRemoveResult> {
    const session = await this.runtime.requireSession()
    const normalizedSourceRef = sourceRef.trim()
    const normalizedMemberRef = memberRef.trim()
    const source = await this.source.openSourceRef(normalizedSourceRef, session.userId)
    if (source.kind !== 'group_chat') {
      throw new ArkmePluginError('group-source-invalid', '仅支持移除群聊成员', false)
    }
    const member = await this.openChatMemberRef(normalizedMemberRef, session.userId, source.ownerRef)
    const data = await this.sourceChatPost<Record<string, unknown>>(source,
      '/api/v1/chats/members/update',
      {
        chat_session_uid: source.ownerRef,
        target_user_id: member.targetUserId,
        action: 2,
        prevent_rejoin: options.preventRejoin === true,
      },
      session,
      options.signal,
    )
    const item = objectValue(data.item)
    if (stringValue(data.chat_session_uid).trim() !== source.ownerRef
      || !Number.isSafeInteger(numberValue(item.user_id))
      || numberValue(item.user_id) !== member.targetUserId
      || !Number.isSafeInteger(numberValue(item.status))
      || numberValue(item.status) !== 3
      || typeof item.join_restricted !== 'boolean'
      || (options.preventRejoin === true && item.join_restricted !== true)) {
      throw new ArkmePluginError('group-member-remove-invalid-response', '移除成员服务返回无效', true, 502)
    }
    this.runtime.invalidateMemberCache?.()
    await this.runtime.stateStore.mergeConversationMembers?.(session.userId, await this.memberCacheScope(source), {
      kind: 'presentation', source: await this.source.sourceItem(source), items: [], removedMemberRefs: [normalizedMemberRef], unavailableProfileMemberRefs: [],
    }).catch(() => undefined)
    return {
      sourceRef: normalizedSourceRef,
      memberRef: normalizedMemberRef,
      status: 'removed',
      joinRestricted: item.join_restricted,
    }
  }

  async listGroupJoinRestrictions(
    sourceRef: string,
    options: { cursor?: string; limit?: number; signal?: AbortSignal } = {},
  ): Promise<ArkmeGroupJoinRestrictionPage> {
    const session = await this.runtime.requireSession()
    const normalizedSourceRef = sourceRef.trim()
    const source = await this.source.openSourceRef(normalizedSourceRef, session.userId)
    if (source.kind !== 'group_chat') {
      throw new ArkmePluginError('group-source-invalid', '仅支持查看群聊限制名单', false)
    }
    const cursor = options.cursor === undefined
      ? undefined
      : await this.openJoinRestrictionCursor(options.cursor, session.userId, source.ownerRef)
    const limit = Math.min(100, Math.max(1, Math.trunc(options.limit ?? 30)))
    const data = await this.sourceChatPost<Record<string, unknown>>(source,
      '/api/v1/chats/governance/join-restriction/page',
      {
        chat_session_uid: source.ownerRef,
        limit,
        ...(cursor === undefined ? {} : {
          cursor: { updated_at: cursor.updatedAt, user_id: cursor.targetUserId },
        }),
      },
      session,
      options.signal,
    )
    if (stringValue(data.chat_session_uid).trim() !== source.ownerRef || !Array.isArray(data.items)) {
      throw new ArkmePluginError('join-restrictions-invalid-response', '限制名单服务返回无效', true, 502)
    }
    const rawItems = listValue(data.items).map(objectValue)
    for (const raw of rawItems) {
      const userId = numberValue(raw.user_id)
      const restrictedAtMillis = numberValue(objectValue(raw.restriction).updated_at)
      if (!Number.isSafeInteger(userId) || userId <= 0
        || !Number.isSafeInteger(restrictedAtMillis) || restrictedAtMillis <= 0) {
        throw new ArkmePluginError('join-restrictions-invalid-response', '限制名单服务返回无效', true, 502)
      }
    }
    const projected = await this.projectChatMembers(source.ownerRef, rawItems, session, {
      includeViewerLabels: true,
      includeHumanMentionRefs: false,
      ...(options.signal === undefined ? {} : { signal: options.signal }),
    })
    const projectedByRef = new Map(projected.map(item => [item.memberRef, item]))
    const items = [] as ArkmeGroupJoinRestrictionPage['items']
    for (const raw of rawItems) {
      const userId = numberValue(raw.user_id)
      const memberRef = await this.sealChatMemberRef(session.userId, source.ownerRef, userId)
      const member = projectedByRef.get(memberRef)
      const restriction = objectValue(raw.restriction)
      const restrictedAtMillis = numberValue(restriction.updated_at)
      if (member === undefined) {
        throw new ArkmePluginError('join-restrictions-invalid-response', '限制名单服务返回无效', true, 502)
      }
      items.push({
        memberRef,
        displayName: member.displayName,
        ...(member.memberName === undefined ? {} : { memberName: member.memberName }),
        ...(member.secondaryName === undefined ? {} : { secondaryName: member.secondaryName }),
        ...(member.avatarRef === undefined ? {} : { avatarRef: member.avatarRef }),
        restrictedAtMillis,
      })
    }
    const hasNextCursor = data.next_cursor !== undefined && data.next_cursor !== null
    const rawNextCursor = objectValue(data.next_cursor)
    const nextUpdatedAt = numberValue(rawNextCursor.updated_at)
    const nextUserId = numberValue(rawNextCursor.user_id)
    if (hasNextCursor && (!Number.isSafeInteger(nextUpdatedAt) || nextUpdatedAt <= 0
      || !Number.isSafeInteger(nextUserId) || nextUserId <= 0)) {
      throw new ArkmePluginError('join-restrictions-invalid-response', '限制名单服务返回无效', true, 502)
    }
    return {
      sourceRef: normalizedSourceRef,
      items,
      ...(!hasNextCursor ? {} : {
        nextCursor: await this.sealJoinRestrictionCursor({
          version: 1,
          userId: session.userId,
          chatSessionUid: source.ownerRef,
          updatedAt: nextUpdatedAt,
          targetUserId: nextUserId,
        }),
      }),
    }
  }

  async setGroupJoinRestriction(
    sourceRef: string,
    memberRef: string,
    restricted: boolean,
    options: { signal?: AbortSignal } = {},
  ): Promise<ArkmeGroupJoinRestrictionMutationResult> {
    const session = await this.runtime.requireSession()
    const normalizedSourceRef = sourceRef.trim()
    const normalizedMemberRef = memberRef.trim()
    const source = await this.source.openSourceRef(normalizedSourceRef, session.userId)
    if (source.kind !== 'group_chat') {
      throw new ArkmePluginError('group-source-invalid', '仅支持设置群聊加入限制', false)
    }
    const member = await this.openChatMemberRef(normalizedMemberRef, session.userId, source.ownerRef)
    const data = await this.sourceChatPost<Record<string, unknown>>(source,
      '/api/v1/chats/governance/join-restriction/set',
      { chat_session_uid: source.ownerRef, target_user_id: member.targetUserId, restricted },
      session,
      options.signal,
    )
    const updatedAtMillis = numberValue(data.updated_at)
    if (stringValue(data.chat_session_uid).trim() !== source.ownerRef
      || !Number.isSafeInteger(numberValue(data.user_id))
      || numberValue(data.user_id) !== member.targetUserId
      || data.restricted !== restricted
      || !Number.isSafeInteger(updatedAtMillis)
      || (restricted ? updatedAtMillis <= 0 : updatedAtMillis !== 0)) {
      throw new ArkmePluginError('join-restriction-invalid-response', '加入限制服务返回无效', true, 502)
    }
    return {
      sourceRef: normalizedSourceRef,
      memberRef: normalizedMemberRef,
      restricted,
      ...(updatedAtMillis <= 0 ? {} : { updatedAtMillis }),
    }
  }

  async messageReadReceiptSummaries(
    sourceRef: string,
    rawItems: readonly ArkmeMessageReadReceiptQueryItem[],
    options: { signal?: AbortSignal } = {},
  ): Promise<ArkmeMessageReadReceiptSummaryList> {
    const session = await this.runtime.requireSession()
    const source = await this.requirePersonalReadReceiptSource(sourceRef, session.userId)
    const items = this.requireReadReceiptItems(rawItems)
    const data = await this.sourceChatPost<Record<string, unknown>>(source,
      '/api/v1/chats/read-receipts/summary-list',
      {
        chat_session_uid: source.ownerRef,
        items: items.map(item => ({ record_uid: item.itemUid, seq: item.sequence })),
      },
      session,
      options.signal,
    )
    if (stringValue(data.chat_session_uid).trim() !== source.ownerRef) {
      throw new ArkmePluginError('message-read-receipt-invalid-response', '消息已读状态服务返回了不匹配的会话', true, 502)
    }
    const requestedKeys = new Set(items.map(item => this.readReceiptItemKey(item.itemUid, item.sequence)))
    const summaries = new Map<string, ArkmeMessageReadReceiptSummary>()
    for (const raw of listValue(data.items)) {
      const item = objectValue(raw)
      const itemUid = stringValue(item.record_uid).trim()
      const sequence = Math.trunc(numberValue(item.seq))
      const key = this.readReceiptItemKey(itemUid, sequence)
      const rowSessionUid = stringValue(item.chat_session_uid).trim()
      const readCount = Math.trunc(numberValue(item.read_count))
      const unreadCount = Math.trunc(numberValue(item.unread_count))
      const totalMemberCount = Math.trunc(numberValue(item.total_member_count))
      if (!requestedKeys.has(key) || summaries.has(key) || rowSessionUid !== source.ownerRef
        || typeof item.seq !== 'number' || !Number.isSafeInteger(item.seq)
        || typeof item.read_count !== 'number' || !Number.isSafeInteger(item.read_count)
        || typeof item.unread_count !== 'number' || !Number.isSafeInteger(item.unread_count)
        || typeof item.total_member_count !== 'number' || !Number.isSafeInteger(item.total_member_count)
        || readCount < 0 || unreadCount < 0 || totalMemberCount < 0
        || readCount + unreadCount !== totalMemberCount) {
        throw new ArkmePluginError('message-read-receipt-invalid-response', '消息已读状态服务返回无效', true, 502)
      }
      summaries.set(key, {
        itemUid,
        sequence,
        readCount,
        unreadCount,
        totalMemberCount,
        status: unreadCount === 0 ? 'read' : readCount === 0 ? 'unread' : 'partially_read',
      })
    }
    if (summaries.size !== items.length) {
      throw new ArkmePluginError('message-read-receipt-invalid-response', '消息已读状态服务返回不完整', true, 502)
    }
    return {
      sourceRef,
      conversationKind: source.kind,
      items: items.map(item => summaries.get(this.readReceiptItemKey(item.itemUid, item.sequence))!),
    }
  }

  async messageReadReceiptDetail(
    sourceRef: string,
    itemUid: string,
    sequence: number,
    options: { signal?: AbortSignal; basicOnly?: boolean } = {},
  ): Promise<ArkmeMessageReadReceiptDetail> {
    const session = await this.runtime.requireSession()
    const source = await this.requirePersonalReadReceiptSource(sourceRef, session.userId)
    if (source.kind !== 'group_chat') {
      throw new ArkmePluginError('message-read-receipt-group-required', '成员已读详情只支持群聊消息；私聊请查询消息已读状态', false, 400)
    }
    const [message] = this.requireReadReceiptItems([{ itemUid, sequence }])
    const data = await this.sourceChatPost<Record<string, unknown>>(source,
      '/api/v1/chats/read-receipts/detail',
      { chat_session_uid: source.ownerRef, record_uid: message!.itemUid, seq: message!.sequence },
      session,
      options.signal,
    )
    if (stringValue(data.chat_session_uid).trim() !== source.ownerRef
      || stringValue(data.record_uid).trim() !== message!.itemUid
      || typeof data.seq !== 'number' || !Number.isSafeInteger(data.seq)
      || Math.trunc(numberValue(data.seq)) !== message!.sequence) {
      throw new ArkmePluginError('message-read-receipt-invalid-response', '成员已读详情服务返回了不匹配的消息', true, 502)
    }
    const rawMembers = listValue(data.items).map(objectValue)
    const seenUserIds = new Set<number>()
    const receiptMembers = rawMembers.map(item => {
      const userId = Math.trunc(numberValue(item.user_id))
      const readStatus = stringValue(item.read_status).trim()
      const readAtMillis = Math.trunc(numberValue(item.read_at))
      if (typeof item.user_id !== 'number' || !Number.isSafeInteger(item.user_id)
        || typeof item.read_at !== 'number' || !Number.isSafeInteger(item.read_at)
        || !Number.isSafeInteger(userId) || userId <= 0 || userId === session.userId || seenUserIds.has(userId)
        || (readStatus !== 'read' && readStatus !== 'unread') || readAtMillis < 0
        || (readStatus === 'unread' && readAtMillis !== 0)) {
        throw new ArkmePluginError('message-read-receipt-invalid-response', '成员已读详情服务返回无效', true, 502)
      }
      seenUserIds.add(userId)
      return {
        userId,
        readStatus: readStatus === 'read' ? 'read' as const : 'unread' as const,
        readAtMillis,
        remarkName: firstJoinDisplayName(item, [
          'remark', 'remark_name', 'remarkName', 'contact_remark', 'contactRemark',
          'member_remark', 'memberRemark',
        ]),
        memberName: firstJoinDisplayName(item, [
          'member_name', 'memberName', 'nickname', 'nick_name', 'nickName', 'name',
          'user_name', 'userName', 'display_name_snapshot', 'displayNameSnapshot',
        ]),
        userName: firstJoinDisplayName(item, ['display_name', 'displayName']),
      }
    })
    if (options.basicOnly === true) {
      const cache = await this.runtime.stateStore.cachedConversationMembers?.(session.userId, await this.memberCacheScope(source)).catch(() => undefined)
      const cached = new Map(cache?.items.map(member => [member.memberRef, member]))
      const items: ArkmeMessageReadReceiptDetail['items'] = []
      for (const member of receiptMembers) {
        const memberRef = await this.sealChatMemberRef(session.userId, source.ownerRef, member.userId)
        const known = cached.get(memberRef)
        const names = resolveChatMemberDisplayNames({ userId: member.userId,
          remarkCandidates: [member.remarkName], memberNameCandidates: [member.memberName],
          userNameCandidates: [member.userName] })
        const currentName = names.displayName !== '群成员'
        items.push({ memberRef, displayName: currentName ? names.displayName : known?.displayName ?? names.displayName, displayNameIsCurrent: currentName,
          ...(known?.avatarRef === undefined ? {} : { avatarRef: known.avatarRef }), readStatus: member.readStatus,
          ...(member.readStatus === 'read' && member.readAtMillis > 0 ? { readAtMillis: member.readAtMillis } : {}) })
      }
      const readCount = items.filter(member => member.readStatus === 'read').length
      return { sourceRef, itemUid: message!.itemUid, sequence: message!.sequence, items, readCount,
        unreadCount: items.length - readCount, totalMemberCount: items.length, presentationComplete: false }
    }
    const userIds = receiptMembers.map(item => item.userId)
    const missingRemarkUserIds = receiptMembers
      .filter(item => item.remarkName === '')
      .map(item => item.userId)
    const [profiles, privateRemarks] = await Promise.all([
      this.profile.publicProfileSummariesByUserIds(
        userIds, session, options.signal,
      ).catch(() => new Map()),
      missingRemarkUserIds.length === 0
        ? Promise.resolve(new Map<number, string>())
        : this.source.privateRemarksByUserIds(
            missingRemarkUserIds,
            options.signal === undefined ? {} : { signal: options.signal },
          ).catch(() => new Map<number, string>()),
    ])
    const members = [] as ArkmeMessageReadReceiptDetail['items']
    for (const item of receiptMembers) {
      const profile = profiles.get(item.userId)
      const { displayName } = resolveChatMemberDisplayNames({
        userId: item.userId,
        remarkCandidates: [item.remarkName, privateRemarks.get(item.userId)],
        memberNameCandidates: [item.memberName],
        userNameCandidates: [item.userName, profile?.displayName],
      })
      members.push({
        memberRef: await this.sealChatMemberRef(session.userId, source.ownerRef, item.userId),
        displayName,
        ...(profile?.avatarUrl === undefined ? {} : {
          avatarRef: await this.profile.sealProfileImageRef(session.userId, item.userId),
        }),
        readStatus: item.readStatus,
        ...(item.readStatus === 'read' && item.readAtMillis > 0 ? { readAtMillis: item.readAtMillis } : {}),
      })
    }
    const readCount = members.filter(member => member.readStatus === 'read').length
    return {
      sourceRef,
      itemUid: message!.itemUid,
      sequence: message!.sequence,
      readCount,
      unreadCount: members.length - readCount,
      totalMemberCount: members.length,
      items: members,
    }
  }

  private async requirePersonalReadReceiptSource(sourceRef: string, userId: number) {
    const source = await this.requireReadReceiptChatSource(sourceRef, userId)
    if (source.groupDelegation) throw new ArkmePluginError('message-read-receipt-unavailable', '团队代理来源不提供个人群成员的已读状态', false, 403)
    return source
  }

  private async requireReadReceiptChatSource(sourceRef: string, userId: number): Promise<ArkmeSourceRefPayload & {
    kind: 'private_chat' | 'group_chat'
  }> {
    const source = await this.source.openSourceRef(sourceRef, userId)
    if (source.kind !== 'private_chat' && source.kind !== 'group_chat') {
      throw new ArkmePluginError('message-read-receipt-chat-required', '消息已读状态只支持私聊或群聊', false, 400)
    }
    return source as ArkmeSourceRefPayload & { kind: 'private_chat' | 'group_chat' }
  }

  private requireReadReceiptItems(rawItems: readonly ArkmeMessageReadReceiptQueryItem[]): ArkmeMessageReadReceiptQueryItem[] {
    if (rawItems.length < 1 || rawItems.length > ARKME_MESSAGE_READ_RECEIPT_MAX_ITEMS) {
      throw new ArkmePluginError(
        'message-read-receipt-items-invalid',
        `消息已读状态每次需要 1 至 ${String(ARKME_MESSAGE_READ_RECEIPT_MAX_ITEMS)} 条消息`,
        false,
        400,
      )
    }
    const seen = new Set<string>()
    return rawItems.map(raw => {
      const itemUid = raw.itemUid.trim()
      const sequence = Math.trunc(raw.sequence)
      const key = this.readReceiptItemKey(itemUid, sequence)
      if (itemUid === '' || itemUid.length > 256 || !Number.isSafeInteger(raw.sequence) || sequence <= 0 || seen.has(key)) {
        throw new ArkmePluginError('message-read-receipt-items-invalid', '消息已读状态参数无效或重复', false, 400)
      }
      seen.add(key)
      return { itemUid, sequence }
    })
  }

  private readReceiptItemKey(itemUid: string, sequence: number): string {
    return `${itemUid}\u0000${String(sequence)}`
  }

  async copySourceMessageLink(
      sourceRef: string,
      actionRefs: readonly string[],
      options: { signal?: AbortSignal } = {},
    ): Promise<ArkmeMessageCopyLinkResult> {
      const session = await this.runtime.requireSession()
      const source = await this.source.openSourceRef(sourceRef, session.userId)
      const references = this.forwardReferencesOrderedForCommand(await this.openMessageActionRefs(actionRefs, session.userId, source))
      if (references.length === 0 || references.length > 100) {
        throw new ArkmePluginError('message-actions-selection-invalid', '请选择 1 至 100 条消息', false)
      }
      this.validateForwardReferences(references)
      const sources = references.map(reference => reference.sourceKind === 'chat_relation'
        ? {
          kind: 'chat_relation',
          chat_session_uid: reference.chatSessionUid,
          relation_uid: reference.relationUid,
        }
        : {
          kind: 'record',
          record_owner_user_id: reference.recordOwnerUserId,
          record_uid: reference.recordUid,
        })
      return await createMessageCopyLink(this.runtime, sources, session, options.signal, source.groupDelegation?.accessRef)
    }

  async resolveMessageCopyLink(
      sid: string,
      options: { signal?: AbortSignal } = {},
    ): Promise<ArkmeMessageCopyLinkResolveResult> {
      const normalizedSid = sid.trim()
      if (!/^[0-9A-Za-z]{16}$/.test(normalizedSid)) {
        throw new ArkmePluginError('message-copy-link-unavailable', '链接暂不可用', false, 404)
      }
      const session = await this.runtime.requireSession()
      const data = await this.runtime.authenticatedChatPost<Record<string, unknown>>(
        '/api/v1/chats/messages/copy-link/resolve',
        { sid: normalizedSid },
        session,
        options.signal,
      )
      const rawItems = listValue(data.items)
      if (rawItems.length === 0 && stringValue(data.audit_status) === 'auditing') {
        throw new ArkmePluginError('message-copy-link-auditing', '审核中', true, 409)
      }
      const items = rawItems.map(raw => {
        const item = messageCopyLinkSnapshotItemFromData(raw)
        const structured = item.structuredContent
        if (structured?.longRecordingSegments?.length) {
          const path = `/api/public/v1/chats/messages/copy-link/${normalizedSid}/audio`
          try {
            const projected = projectRecordingShare(objectValue(raw).structured_content, item.sendAtMillis, path, session.userId, this.media)
            return { ...item, mediaItems: [], structuredContent: { ...structured, longRecordingSegments: projected.segments, recordingAudio: projected.audio,
              recordingAudioUrl: new URL(path, this.runtime.config.chatBaseUrl).href } }
          } catch (error) {
            if (!(error instanceof ArkmePluginError) || error.code !== 'recording-favorite-invalid') throw error
            // Older text-only shares remain readable; an invalid manifest never falls back to original audio.
            return { ...item, mediaItems: [], structuredContent: structured }
          }
        }
        if (item.displayKind !== 1 && item.templateKind !== 8 && !(item.templateKind === 5 && item.structuredContent?.structuredKind === 1)) return item
        const contentBlocks = this.media.forwardContentBlocks(listValue(objectValue(raw).media_items), session.userId, { longArticle: item.displayKind === 1 || item.templateKind === 8 })
        return { ...item, contentBlocks, ...(item.mediaItems.length > contentBlocks.length ? { mediaUnavailable: true } : {}) }
      })
      if (items.length === 0 || items.length > MAX_MESSAGE_COPY_LINK_ITEMS) {
        throw new ArkmePluginError('message-copy-link-unavailable', '链接暂不可用', false, 404)
      }
      const presentation = messageCopyLinkPresentationNodesFromData(data.presentation, items.length)
      const sourceContext = objectValue(data.source_context)
      const accessMode = stringValue(data.access_mode)
      if (accessMode !== 'normal' && accessMode !== 'link_read_only') {
        throw new ArkmePluginError('message-copy-link-unavailable', '链接暂不可用', false, 404)
      }
      const anchors = accessMode === 'normal'
        ? listValue(sourceContext.anchors).map(messageCopyLinkSourceAnchorFromData)
          .filter(anchor => anchor.relationUid.trim() !== '' && anchor.recordUid.trim() !== '' && anchor.recordOwnerUserId !== 0)
        : []
      const embeddedRecordContext = messageCopyLinkRecordContextFromData(data)
      const publicRecordContext = accessMode === 'normal'
        ? await this.loadMessageCopyLinkPublicExtensions(
          messageCopyLinkRecordUidCandidates(items, anchors),
          session,
          options.signal,
        )
        : undefined
      const recordContext = mergeMessageCopyLinkRecordContexts(embeddedRecordContext, publicRecordContext)
      const result: ArkmeMessageCopyLinkResolveResult = {
        sid: stringValue(data.sid),
        displayTitle: stringValue(data.display_title),
        generatedAtMillis: epochMillisValue(data.generated_at),
        accessMode,
        items,
        presentation,
        ...(accessMode === 'normal' ? { sourceSessionUid: stringValue(sourceContext.chat_session_uid), sourceAnchors: anchors } : {}),
        ...(recordContext === undefined ? {} : { recordContext }),
      }
      if (result.sid !== normalizedSid
        || (accessMode === 'normal' && (result.sourceSessionUid === undefined || result.sourceSessionUid.trim() === '' || anchors.length === 0))) {
        throw new ArkmePluginError('message-copy-link-unavailable', '链接暂不可用', false, 404)
      }
      return result
    }

  private async loadMessageCopyLinkPublicExtensions(
      recordUids: readonly string[],
      session: ArkmeSessionCredentials,
      signal?: AbortSignal,
      options: { strict?: boolean } = {},
    ): Promise<ArkmeMessageCopyLinkRecordContext | undefined> {
      const worldPost = (this.runtime as Partial<Pick<ServiceRuntime, 'authenticatedWorldPost'>>).authenticatedWorldPost
      const candidates = recordUids
        .map(recordUid => recordUid.trim())
        .filter((recordUid, index, array) => recordUid !== '' && array.indexOf(recordUid) === index)
        .slice(0, 3)
      if (candidates.length === 0) return undefined
      if (worldPost === undefined) {
        if (options.strict === true) throw new ArkmePluginError('source-message-extension-reconcile-unavailable', '暂时无法确认快记延展状态，请稍后重试', true, 503)
        return undefined
      }
      for (const normalizedRecordUid of candidates) {
        const extensions: ArkmeMessageCopyLinkExtensionItem[] = []
        let offset = 0
        let total = 0
        let hasMore: boolean | undefined
        try {
          while (true) {
            const data = await worldPost.call(
              this.runtime,
              '/api/v1/public-record/extend-list',
              { record_uid: normalizedRecordUid, limit: 50, offset },
              session,
              signal,
              { lane: 'interactive-read', bypassCache: true },
            ) as Record<string, unknown>
            const rawItems = listValue(data.list ?? data.items)
            if (offset === 0) total = Math.max(0, integerLikeValue(data.total))
            const pageProjections = rawItems.flatMap((raw): ArkmeExtensionMediaProjection[] => {
              const extension = messageCopyLinkExtensionItemFromData(raw)
              return extension === undefined ? [] : [{
                extension,
                mediaRecord: publicExtensionMediaRecord(raw, extension.recordUid),
              }]
            })
            const pageItems = await this.hydrateExtensionMedia(pageProjections, session, signal)
            extensions.push(...pageItems)
            if (rawItems.length === 0) break
            offset += rawItems.length
            hasMore = data.has_more === true || data.hasMore === true
              ? true
              : data.has_more === false || data.hasMore === false ? false : undefined
            if (total > 0 && offset >= total) break
            if (hasMore === false) break
            if (hasMore === undefined && total <= 0) break
          }
        } catch (error) {
          if (options.strict === true) throw error
          continue
        }
        const extensionCount = Math.max(total, extensions.length)
        if (extensionCount <= 0 && extensions.length === 0) continue
        extensions.sort((left, right) => right.sendAtMillis - left.sendAtMillis)
        return { extensionCount, extensions }
      }
      return undefined
    }

  private chatExtensionPageCursor(value: unknown): Record<string, unknown> {
    const raw = objectValue(value), createdAt = Number(raw.created_at), owner = recordOwnerId(raw.child_record_owner_user_id), uid = stringValue(raw.child_record_uid).trim()
    if (!Number.isSafeInteger(createdAt) || createdAt <= 0 || owner === 0 || !uid || uid.length > 256) {
      throw new ArkmePluginError('extension-pagination-invalid', '延展分页响应不完整，请重试', true, 502)
    }
    return { created_at: createdAt, child_record_owner_user_id: owner, child_record_uid: uid }
  }

  private chatExtensionSubtreeCursor(value: unknown): Record<string, unknown> {
    const raw = objectValue(value), owner = recordOwnerId(raw.child_record_owner_user_id), uid = stringValue(raw.child_record_uid).trim()
    if (owner === 0 || !uid || uid.length > 256) {
      throw new ArkmePluginError('extension-pagination-invalid', '延展分页响应不完整，请重试', true, 502)
    }
    return { child_record_owner_user_id: owner, child_record_uid: uid }
  }

  private isSubtreeEndpointUnsupported(error: unknown): boolean {
    if (error instanceof ArkmeUpstreamResponseError) {
      return error.httpStatus === 404 || error.httpStatus === 405 || error.httpStatus === 501
    }
    if (error instanceof ArkmePluginError) {
      const status = error.upstreamStatus ?? error.httpStatus
      return status === 404 || status === 405 || status === 501
    }
    return false
  }

  private isSubtreeCursorStale(error: unknown): boolean {
    if (error instanceof ArkmeUpstreamResponseError) {
      const dataReason = objectValue(error.responseData).reason
      if (dataReason === 'extension_cursor_stale') return true
      if (error.reason === 'extension_cursor_stale') return true
    }
    if (error instanceof ArkmePluginError) {
      return error.code === 'extension-cursor-stale' || error.reason === 'extension_cursor_stale'
    }
    return false
  }

  private async probePendingNestedExtensionParent(
    source: ArkmeSourceRefPayload,
    chatSessionUid: string,
    rootOwnerUserId: RecordOwnerId,
    rootRecordUid: string,
    targetChildRecordUid: string,
    session: ArkmeSessionCredentials,
    signal?: AbortSignal,
  ): Promise<'ready' | 'pending' | 'unavailable'> {
    try {
      await this.sourceChatPost<Record<string, unknown>>(
        source,
        '/api/v1/chats/extensions/tree/page',
        {
          chat_session_uid: chatSessionUid,
          parent_record_owner_user_id: session.userId,
          parent_record_uid: targetChildRecordUid,
          expected_root_record_owner_user_id: rootOwnerUserId,
          expected_root_record_uid: rootRecordUid,
          limit: 1,
        },
        session,
        signal,
        { bypassCache: true, cacheMs: 0 },
      )
      return 'ready'
    } catch (error) {
      if (signal?.aborted) throw error
      if (isChatExtensionParentAuditPendingError(error)) return 'pending'
      if (error instanceof ArkmeUpstreamResponseError && error.code === 'arkme-code-2001') return 'unavailable'
      throw error
    }
  }

  private async loadChatMessageExtensions(
    source: ArkmeSourceRefPayload,
    reference: ArkmeMessageActionRefPayload,
    session: ArkmeSessionCredentials,
    signal?: AbortSignal,
    options: { paginated?: boolean; pageCursor?: string; parentRecordUid?: string } = {},
  ): Promise<(ArkmeMessageCopyLinkRecordContext & { nextCursor?: string }) | undefined> {
    const chatSessionUid = reference.chatSessionUid.trim()
    const parentRecordUid = reference.recordUid.trim()
    const parentRecordOwnerUserId = recordOwnerId(reference.recordOwnerUserId)
    if (chatSessionUid === '' || parentRecordUid === '' || parentRecordOwnerUserId === 0) {
      throw new ArkmePluginError(
        'source-message-extension-context-invalid',
        '快记延展上下文无效，请刷新后重试',
        true,
        409,
      )
    }
    const scope = JSON.stringify([session.userId, chatSessionUid, String(parentRecordOwnerUserId), parentRecordUid, reference.relationUid, reference.sourceSequence, ...(source.groupDelegation ? [await this.source.sourceScopeKey(source)] : [])])
    let after: Record<string, unknown> | undefined
    let publicMode: 'subtree' | 'tree' = 'subtree'
    let privateAfter = '', privateVersion = '', privateSupported = false, privateDone = false, savedPrivateTotal = 0, publicDone = false, publicTotal = 0, truncated = false
    if (options.pageCursor) {
      if (!options.paginated) throw new ArkmePluginError('extension-cursor-invalid', '延展分页参数无效', false, 400)
      const parsed = await this.openSignedOpaquePayload(options.pageCursor, 'arkme-extension-page-v1', 'extension-cursor-invalid', '延展分页游标已失效，请重新打开详情')
      if (parsed.scope !== scope) throw new ArkmePluginError('extension-cursor-invalid', '延展分页游标与当前账号或消息不匹配', false, 403)
      // Legacy cursors issued before subtree support omitted `publicMode` and strictly carry `/tree/page` semantics.
      publicMode = parsed.publicMode === 'subtree' ? 'subtree' : 'tree'
      after = parsed.after
        ? (publicMode === 'subtree' ? this.chatExtensionSubtreeCursor(parsed.after) : this.chatExtensionPageCursor(parsed.after))
        : undefined
      privateAfter = stringValue(parsed.privateAfter); privateVersion = stringValue(parsed.privateVersion); publicDone = parsed.publicDone === true; publicTotal = numberValue(parsed.publicTotal); privateSupported = parsed.privateSupported === true; privateDone = parsed.privateDone === true; savedPrivateTotal = numberValue(parsed.privateTotal); truncated = parsed.truncated === true
    }
    const seen = new Set<string>(after ? [JSON.stringify(after)] : [])
    const children = new Map<string, unknown>()
    let total = publicTotal, nextCursor: string | undefined
    let nextPublic: Record<string, unknown> | undefined
    let auditPendingProtocol = false
    const collectPublicTree = async (bypassFirstPageCache: boolean) => {
      let staleCursorRetried = false
      let forceBypassFirstPageCache = bypassFirstPageCache
      if (!publicDone) do {
        signal?.throwIfAborted()
        const fetchLegacyTreePage = (attempt: number) => this.sourceChatPost<Record<string, unknown>>(
          source,
          '/api/v1/chats/extensions/tree/page',
          {
            chat_session_uid: chatSessionUid, parent_record_owner_user_id: parentRecordOwnerUserId,
            parent_record_uid: parentRecordUid, limit: 100, ...(after ? { after_cursor: after } : {}),
          },
          session,
          signal,
          ...(attempt > 0 || (forceBypassFirstPageCache && after === undefined) ? [{ bypassCache: true, cacheMs: 0 }] : []),
        )
        const fetchSubtreePage = (attempt: number) => this.sourceChatPost<Record<string, unknown>>(
          source,
          '/api/v1/chats/extensions/subtree/page',
          {
            chat_session_uid: chatSessionUid, anchor_record_owner_user_id: parentRecordOwnerUserId,
            anchor_record_uid: parentRecordUid, limit: 100, ...(after ? { after_cursor: after } : {}),
          },
          session,
          signal,
          ...(attempt > 0 || (forceBypassFirstPageCache && after === undefined) ? [{ bypassCache: true, cacheMs: 0 }] : []),
        )
        let data: Record<string, unknown>
        if (publicMode === 'subtree') {
          try {
            data = after === undefined && !forceBypassFirstPageCache
              ? await this.withParentAuditPendingRetry(fetchSubtreePage, session, signal)
              : await fetchSubtreePage(0)
          } catch (error) {
            if (this.isSubtreeEndpointUnsupported(error)) {
              if (after === undefined && !options.pageCursor) {
                publicMode = 'tree'
                data = !forceBypassFirstPageCache
                  ? await this.withParentAuditPendingRetry(fetchLegacyTreePage, session, signal)
                  : await fetchLegacyTreePage(0)
              } else if (!options.paginated && !staleCursorRetried) {
                // Rolling-deploy fallback mid-pagination: restart once cleanly on legacy `/tree/page`.
                staleCursorRetried = true
                forceBypassFirstPageCache = true
                publicMode = 'tree'
                after = undefined
                seen.clear()
                children.clear()
                total = 0
                truncated = false
                continue
              } else {
                throw new ArkmePluginError('extension-cursor-stale', '延展内容已更新，正在重新加载', true, 409, { reason: 'extension_cursor_stale' })
              }
            } else if (after !== undefined && this.isSubtreeCursorStale(error)) {
              if (!options.paginated && !staleCursorRetried) {
                staleCursorRetried = true
                forceBypassFirstPageCache = true
                after = undefined
                seen.clear()
                children.clear()
                total = 0
                truncated = false
                continue
              }
              throw new ArkmePluginError('extension-cursor-stale', '延展内容已变化，正在重新加载', true, 409, { reason: 'extension_cursor_stale' })
            } else {
              throw error
            }
          }
        } else {
          data = after === undefined && !forceBypassFirstPageCache
            ? await this.withParentAuditPendingRetry(fetchLegacyTreePage, session, signal)
            : await fetchLegacyTreePage(0)
        }
        signal?.throwIfAborted()
        privateSupported = !source.groupDelegation && data.private_thought_reply_protocol === 1
        if (data.audit_pending_protocol === 1) auditPendingProtocol = true
        if (data.truncated === true) truncated = true
        total = Math.max(total, integerLikeValue(data.total_visible_count ?? data.total))
        for (const child of listValue(data.children)) {
          const projected = chatExtensionTreeItemFromData(child, parentRecordUid)
          if (!projected) continue
          children.set(JSON.stringify([String(projected.recordOwnerUserId ?? ''), projected.recordUid, projected.sequence ?? '', projected.parentRecordUid]), child)
        }
        if (data.has_more !== true) { publicDone = true; break }
        const next = publicMode === 'subtree'
          ? this.chatExtensionSubtreeCursor(data.next_after_cursor)
          : this.chatExtensionPageCursor(data.next_after_cursor)
        const key = JSON.stringify(next)
        if (seen.has(key)) throw new ArkmePluginError('extension-pagination-invalid', '延展分页未前进，请重试', true, 502)
        seen.add(key)
        if (options.paginated) {
          nextPublic = next
          break
        }
        after = next
      } while (true)
    }
    await collectPublicTree(false)
    const requestedNestedParentUid = options.parentRecordUid?.trim() ?? ''
    const hasRequestedNestedParent = () => {
      for (const child of children.values()) {
        const projected = chatExtensionTreeItemFromData(child, parentRecordUid)
        if (projected?.recordUid === requestedNestedParentUid) return true
      }
      return false
    }
    if (
      requestedNestedParentUid !== ''
      && requestedNestedParentUid !== parentRecordUid
      && !source.groupDelegation
      && !options.paginated
      && auditPendingProtocol
      && !hasRequestedNestedParent()
    ) {
      const resetAndCollectPublicTree = async () => {
        after = undefined
        publicDone = false
        seen.clear()
        children.clear()
        total = 0
        await collectPublicTree(true)
      }
      const probe = await this.probePendingNestedExtensionParent(
        source, chatSessionUid, parentRecordOwnerUserId, parentRecordUid, requestedNestedParentUid, session, signal,
      )
      if (probe === 'ready' || probe === 'pending') {
        if (probe === 'pending') {
          await waitWithAbort(CHAT_EXTENSION_PARENT_AUDIT_PENDING_RETRY_DELAY_MS, signal)
          const active = await this.runtime.requireSession()
          if (active !== undefined && (active.userId !== session.userId || active.refreshToken !== session.refreshToken)) {
            throw new ArkmePluginError('source-read-account-changed', '账号已切换，请重试', false, 409)
          }
        }
        await resetAndCollectPublicTree()
        if (!hasRequestedNestedParent() && probe === 'pending') {
          const nextProbe = await this.probePendingNestedExtensionParent(
            source, chatSessionUid, parentRecordOwnerUserId, parentRecordUid, requestedNestedParentUid, session, signal,
          )
          if (nextProbe === 'pending') {
            throw new ArkmePluginError(
              CHAT_EXTENSION_PARENT_AUDIT_PENDING_ERROR_CODE,
              CHAT_EXTENSION_PARENT_AUDIT_PENDING_MESSAGE,
              false,
              409,
            )
          }
          if (nextProbe === 'ready') {
            await resetAndCollectPublicTree()
          }
        }
      }
    }
    if (!privateSupported) privateDone = true
    let privateTotal = savedPrivateTotal, nextPrivate = ''
    try {
      const visitedPrivate = new Set<string>()
      if (!privateDone) do {
        const page = await this.sourceChatPost<Record<string, unknown>>(source,'/api/v1/chats/extensions/private-thought-replies/page', {
          chat_session_uid: chatSessionUid, source_rel_uid: reference.relationUid,
          parent_record_owner_user_id: parentRecordOwnerUserId, parent_record_uid: parentRecordUid, limit: 50,
          ...(privateAfter ? { after: privateAfter, version: privateVersion } : {}),
        }, session, signal)
        privateTotal = Math.max(0, integerLikeValue(page.total)); privateVersion = stringValue(page.version)
        for (const raw of listValue(page.items)) {
          const row = objectValue(raw), record = objectValue(row.record), payload = objectValue(record.payload)
          const snapshot = thoughtReplyFromWire(row.thought_reply)
          if (recordOwnerId(row.record_owner_user_id) !== session.userId || typeof row.record_uid !== 'string'
            || typeof row.private_reply_ref !== 'string' || row.private_reply_ref.length > 4096) continue
          const child = { edge: { child_record_uid: row.record_uid, child_record_owner_user_id: session.userId,
            parent_record_uid: stringValue(row.reply_to_record_uid) || parentRecordUid, thought_reply: row.thought_reply },
            privateReplyRef: row.private_reply_ref, privateThoughtReply: true,
            item: { record, relation: { record_uid: row.record_uid, record_owner_user_id: session.userId,
              sender_user_id: session.userId, attach_at: payload.send_at, rel_uid: row.rel_uid } } }
          // Missing/protected bodies are retained as shells without exposing the frozen target.
          if (snapshot || record.status !== 1) children.set(JSON.stringify(['private', row.record_uid]), child)
        }
        nextPrivate = stringValue(page.next_after)
        if (!nextPrivate) { privateDone = true; break }
        if (visitedPrivate.has(nextPrivate)) throw new ArkmePluginError('extension-pagination-invalid', '私密回复分页未前进，请重试', true, 502)
        visitedPrivate.add(nextPrivate)
        if (options.paginated) break
        privateAfter = nextPrivate
      } while (true)
    } catch (error) {
      if (!(error instanceof ArkmePluginError && [404, 405, 501].includes(error.upstreamStatus ?? error.httpStatus))) throw error
      privateDone = true
    }
    if (nextPublic || nextPrivate) {
      const encoded = encodeOpaqueJson({ scope, publicMode, ...(nextPublic ? { after: nextPublic } : {}), publicDone,
        publicTotal: total, privateAfter: nextPrivate, privateVersion, privateDone, privateTotal, privateSupported,
        ...(truncated ? { truncated: true } : {}) })
      const signature = createHmac('sha256', await this.runtime.stateStore.uniqueCode()).update(encoded).digest('base64url')
      nextCursor = `arkme-extension-page-v1.${encoded}.${signature}`
    }
    total += privateTotal
    const projections: ArkmeExtensionMediaProjection[] = []
    for (const child of children.values()) {
      signal?.throwIfAborted()
      const extension = chatExtensionTreeItemFromData(child, parentRecordUid)
      if (extension === undefined) continue
      const childItem = objectValue(objectValue(child).item)
      const relation = objectValue(childItem.relation)
      const record = objectValue(childItem.record)
      const payload = objectValue(record.payload)
      const mentions = await this.timelineMentionTargets(record, payload, session.userId, chatSessionUid)
      const senderUserId = integerLikeValue(relation.sender_user_id ?? relation.senderUserId)
      const humanSender = senderUserId > 0 && !timelineSenderIsBot(relation)
      const senderMemberRef = humanSender
        ? await this.sealChatMemberRef(session.userId, chatSessionUid, senderUserId) : undefined
      const rawExtensionAvatarSnapshot = firstHistoricalAvatarSnapshotRef(
        extension.senderAvatarUrl,
        objectValue(payload.sender_snapshot).avatar,
        payload.avatar,
      )
      const extensionAvatarRef = humanSender
        ? (
          (rawExtensionAvatarSnapshot !== ''
            ? await this.profile.sealHistoricalAvatarRef(session.userId, senderUserId, rawExtensionAvatarSnapshot).catch(() => undefined)
            : undefined)
          ?? await this.profile.sealProfileImageRef(session.userId, senderUserId).catch(() => undefined)
        )
        : undefined
      projections.push({
        extension: {
          ...extension,
          ...(objectValue(child).privateThoughtReply === true ? { privateThoughtReply: true, privateThoughtReplyRef: stringValue(objectValue(child).privateReplyRef) } : {}),
          ...(mentions === undefined ? {} : { mentions }),
          ...(senderMemberRef === undefined ? {} : { senderMemberRef }),
          ...(humanSender ? { senderIsMe: senderUserId === session.userId } : {}),
          ...(extensionAvatarRef === undefined ? {} : { senderAvatarUrl: extensionAvatarRef }),
        },
        mediaRecord: chatExtensionMediaRecord(child, extension.recordUid),
      })
    }
    const extensions = (await this.hydrateExtensionMedia(projections, session, signal))
      .sort((left, right) => right.sendAtMillis - left.sendAtMillis)
    const extensionCount = Math.max(total, extensions.length)
    return extensionCount <= 0 && !nextCursor ? undefined : { extensionCount, extensions, ...(nextCursor ? { nextCursor } : {}), ...(truncated ? { truncated: true } : {}) }
  }

  /** Personal and topic notes share the record-owned tree, including replies outside the original topic. */
  private async ownedRecordParentFromTree(
    data: unknown, recordUid: string, session: ArkmeSessionCredentials, signal?: AbortSignal,
  ): Promise<ArkmeTimelineExtensionParent | undefined> {
    const parent = projectOwnedRecordParent(data, recordUid)
    if (parent === undefined) return undefined
    const tree = objectValue(data)
    const edge = listValue(tree.edges).map(objectValue).find(edge => stringValue(edge.child_record_uid) === recordUid && stringValue(edge.parent_record_uid) === parent.recordUid && (edge.status === undefined || numberValue(edge.status) === 1))
    const quoteProjection = projectedMessageQuote(edge?.quote_reply ?? tree.quote_reply, edge?.quote_reply_state ?? tree.quote_reply_state)
    const owner = recordOwnerId(parent.record.owner_user_id)
    if (parent.protectedContent || (owner !== 0 && owner !== session.userId)
      || arkmePrivacyLockedRecord(parent.record)
      || (this.privacy !== undefined && (await this.privacy.lockedRecordUids(session, signal)).has(parent.recordUid))) {
      return { itemUid: parent.recordUid, senderName: '', title: '', textContent: '该延展源暂不可用', ...(quoteProjection.quoteState === undefined ? {} : { quoteState: 'unavailable' as const }) }
    }
    if (quoteProjection.quoteState === 'unavailable') return { itemUid: parent.recordUid, senderName: '', title: '', textContent: '', ...quoteProjection }
    const hydration = await this.media.hydrateRecordMediaPage([parent.record], session, signal)
    const item = this.record.recordTimelineItemFromRaw(parent.record, session.userId, {
      displayItems: hydration.displayItemsByRecordUid.get(parent.recordUid) ?? [],
      mediaUnavailable: hydration.unavailableRecordUids.has(parent.recordUid),
    })
    return { ...quoteProjection, itemUid: parent.recordUid, senderName: item.selfRole?.name ?? item.senderName, title: item.title,
      textContent: item.textContent, textFormat: item.textFormat ?? 'plain', sendAtMillis: item.sendAtMillis,
      ...(owner === 0 ? {} : { recordOwnerUserId: owner }),
      ...(item.contentBlocks === undefined ? {} : { contentBlocks: item.contentBlocks }) }
  }

  /** Lightweight visible-row enrichment; never reads an entire topic before showing it. */
  async sourceMessageExtensionParent(sourceRef: string, actionRef: string, options: { signal?: AbortSignal } = {}) {
    const session = await this.runtime.requireSession()
    const source = await this.source.openSourceRef(sourceRef.trim(), session.userId)
    const reference = await this.openMessageActionRef(actionRef, session.userId, source)
    if (reference.sourceKind !== 'record' || !['send_to_self', 'default_category', 'topic'].includes(source.kind)) {
      throw new ArkmePluginError('record-extension-source-invalid', '当前来源不支持读取个人延展源', false, 403)
    }
    const data = await this.runtime.authenticatedPost<Record<string, unknown>>(
      '/api/v1/records/extensions/tree', { record_uid: reference.recordUid }, session, options.signal,
      { lane: 'background-read', key: `record-extension-parent:${reference.recordUid}`, cacheMs: 5_000, failureCooldownMs: 2_000 },
    )
    const extensionParent = await this.ownedRecordParentFromTree(data, reference.recordUid, session, options.signal)
    return { recordUid: reference.recordUid, ...(extensionParent === undefined ? {} : { extensionParent }) }
  }

  private async loadOwnedRecordExtensions(
    recordUid: string,
    session: ArkmeSessionCredentials,
    signal?: AbortSignal,
  ): Promise<(ArkmeMessageCopyLinkRecordContext & { extensionParent?: ArkmeTimelineExtensionParent }) | undefined> {
    const data = await this.runtime.authenticatedPost<Record<string, unknown>>(
      '/api/v1/records/extensions/tree',
      { record_uid: recordUid },
      session,
      signal,
      { lane: 'interactive-read', bypassCache: true },
    )
    const nodes = projectOwnedRecordExtensions(data, recordUid)
    const extensionParent = await this.ownedRecordParentFromTree(data, recordUid, session, signal)
    if (nodes.length === 0) return extensionParent === undefined ? undefined : { extensionCount: 0, extensions: [], extensionParent }
    const readable = nodes.filter(node => !node.protectedContent)
    const hydration = await this.media.hydrateRecordMediaPage(readable.map(node => node.record), session, signal)
    const extensions: ArkmeMessageCopyLinkExtensionItem[] = nodes.map(node => {
      if (node.protectedContent) return {
        protectedContent: true,
        recordUid: node.recordUid,
        parentRecordUid: node.parentRecordUid,
        level: node.level,
        sourceKind: 'record_extension',
        senderDisplayName: '已保护',
        title: '',
        textContent: '该延展内容受隐私保护',
        sendAtMillis: node.createdAtMillis,
        templateKind: 1,
        displayKind: 0,
        officialMark: 0,
        mediaItems: [],
      }
      const recordUid = node.recordUid
      const item = this.record.recordTimelineItemFromRaw(node.record, session.userId, {
        displayItems: hydration.displayItemsByRecordUid.get(recordUid) ?? [],
        mediaUnavailable: hydration.unavailableRecordUids.has(recordUid),
      })
      const contentBlocks = item.contentBlocks ?? []
      const record = objectValue(node.record)
      const recordOwnerUserId = recordOwnerId(record.owner_user_id ?? record.creator_user_id)
      return {
        recordUid,
        parentRecordUid: node.parentRecordUid,
 ...(thoughtReplyFromWire(listValue(data.edges).map(objectValue).find(edge => edge.child_record_uid === recordUid)?.thought_reply) ? { thoughtReply: thoughtReplyFromWire(listValue(data.edges).map(objectValue).find(edge => edge.child_record_uid === recordUid)?.thought_reply)! } : {}),
        ...(recordOwnerUserId === 0 ? {} : { recordOwnerUserId }),
        level: node.level,
        sourceKind: 'record_extension',
        senderDisplayName: item.senderName,
        ...(item.senderNameSnapshot === true ? { senderNameSnapshot: true } : {}),
        ...(item.avatarRef === undefined ? {} : { senderAvatarUrl: item.avatarRef }),
        title: item.title,
        textContent: item.textContent || (item.title.trim() === '' && contentBlocks.length === 0 ? '该延展内容暂不可用' : ''),
        textFormat: item.textFormat ?? 'plain',
        sendAtMillis: item.sendAtMillis > 0 ? item.sendAtMillis : node.createdAtMillis,
        templateKind: item.templateKind ?? 1,
        displayKind: item.displayKind ?? 0,
        officialMark: 0,
        mediaItems: contentBlocks.map(block => ({
          fileKind: block.kind === 'image' ? 1 : block.kind === 'audio' ? 2 : block.kind === 'video' ? 3 : 4,
          fileName: block.fileName,
          size: block.size,
        })),
        contentBlocks,
        ...(item.mediaUnavailable === true ? { mediaUnavailable: true } : {}),
      }
    })
    extensions.sort((left, right) => right.sendAtMillis - left.sendAtMillis)
    return { extensionCount: extensions.length, extensions, ...(extensionParent === undefined ? {} : { extensionParent }) }
  }

  async excerptOccurrence(sourceRef:string,actionRef:string,recordUid:string,signal?:AbortSignal) {
    const session=await this.runtime.requireSession(),target=await this.recordEditHistoryTarget(sourceRef,actionRef)
    if(target.recordUid!==recordUid)throw new ArkmePluginError('excerpt-source-unavailable','摘录身份不匹配',false,404)
    if(target.kind==='owned')return (await this.record.personalRecordDetail(recordUid,signal)).localSelfQuote
    const raw=objectValue(await this.runtime.authenticatedChatPost('/api/v1/chats/records/detail',{chat_session_uid:target.chatSessionUid,rel_uid:target.relationUid,record_uid:recordUid,record_owner_user_id:target.recordOwnerUserId},session,signal,{bypassCache:true,cacheMs:0,lane:'interactive-read'}))
    const item=objectValue(raw.item),relation=objectValue(item.relation),record=objectValue(item.record),core=objectValue(record.payload)
    if(relation.rel_uid!==target.relationUid||core.record_uid!==recordUid||String(core.owner_user_id)!==String(target.recordOwnerUserId)||Number(record.status??core.status)!==1||Number(core.content_access_state??record.content_access_state)!==1)throw new ArkmePluginError('excerpt-source-unavailable','摘录已失效或无权查看',false,404)
    return recordExcerptPresentation(objectValue(core.content_payload).excerpt,stringValue(core.text_content))
  }

  async recordEditHistoryTarget(sourceRef: string, messageActionRef: string): Promise<RecordEditHistoryTarget> {
    const session = await this.runtime.requireSession()
    const source = await this.source.openSourceRef(sourceRef.trim(), session.userId)
    const reference = await this.openMessageActionRef(messageActionRef, session.userId, source)
    const identity = { viewerUserId: session.userId, recordUid: reference.recordUid }
    return reference.sourceKind === 'record' ? { ...identity, kind: 'owned' }
      : { ...identity, kind: 'chat', chatSessionUid: reference.chatSessionUid, relationUid: reference.relationUid, recordOwnerUserId: reference.recordOwnerUserId, ...(source.groupDelegation ? {chatAccessRef: source.groupDelegation.accessRef,audienceKey:await this.source.sourceScopeKey(source)} : {}) }
  }

  async resolveTopicRecordArchiveTarget(sourceRef: string, messageActionRef: string): Promise<{ viewerUserId: number; topicUid: string; recordUid: string; archiveRevision?: number }> {
    const session = await this.runtime.requireSession()
    const source = await this.source.openSourceRef(sourceRef.trim(), session.userId)
    if (source.kind !== 'topic') {
      throw new ArkmePluginError('archive-target-invalid', '仅支持个人主题内的快记归档', false, 400)
    }
    const reference = await this.openMessageActionRef(messageActionRef, session.userId, source)
    if (reference.sourceKind !== 'record' || reference.recordOwnerUserId !== session.userId || !reference.recordUid) {
      throw new ArkmePluginError('record-archive-unavailable', '这条快记暂不能归档', false, 403)
    }
    return {
      viewerUserId: session.userId,
      topicUid: source.ownerRef,
      recordUid: reference.recordUid,
      ...(reference.archiveRevision === undefined ? {} : { archiveRevision: reference.archiveRevision }),
    }
  }

  /** Re-checks live topic/record privacy, ownership, and personal-topic eligibility before archive writes. */
  async verifyTopicRecordArchivePolicy(input: {
    session: ArkmeSessionCredentials
    topicUid: string
    recordUid: string
    action: 'archive' | 'unarchive'
    signal?: AbortSignal
  }): Promise<{ policyTopicUids: string[] }> {
    const topicUid = input.topicUid.trim()
    const recordUid = input.recordUid.trim()
    if (!topicUid || !recordUid) {
      throw new ArkmePluginError('archive-contract-invalid', '归档数据无效，请刷新后重试', false, 502)
    }
    const [topicMeta, recordRaw] = await Promise.all([
      readTopicMetadata(this.runtime, input.session, topicUid, input.signal, { bypassCache: true }),
      this.runtime.authenticatedPost<Record<string, unknown>>(
        '/api/v1/records/detail',
        { record_uid: recordUid },
        input.session,
        input.signal,
        { bypassCache: true, cacheMs: 0, lane: 'interactive-read' },
      ),
    ])
    if (topicMeta.privacyState === 2) {
      throw new ArkmePluginError('topic-privacy-locked', '隐私锁主题不能在 Arkme 插件中操作', false, 403)
    }
    if (topicMeta.topicKind !== 1) {
      throw new ArkmePluginError('archive-target-invalid', '仅支持个人主题内的快记归档', false, 400)
    }
    const core = objectValue(recordRaw.record_core)
    if (stringValue(core.record_uid).trim() !== recordUid || recordOwnerId(core.owner_user_id) !== input.session.userId) {
      throw new ArkmePluginError('record-archive-unavailable', input.action === 'archive' ? '这条快记暂不能归档' : '这条快记暂不能取消归档', false, 409)
    }
    const accessState = numberValue(core.content_access_state ?? recordRaw.content_access_state)
    if (arkmePrivacyLockedRecord(recordRaw) || accessState === 2) {
      throw new ArkmePluginError('record-privacy-locked', '隐私锁快记不能在 Arkme 插件中操作', false, 403)
    }
    if (numberValue(core.status) !== 1 || accessState !== 1 || isDshAgentInputRawRecord(recordRaw)) {
      throw new ArkmePluginError('record-archive-unavailable', input.action === 'archive' ? '这条快记暂不能归档' : '这条快记暂不能取消归档', false, 409)
    }
    const primaryTopicUid = stringValue(objectValue(recordRaw.topic_core).topic_uid).trim()
    const policyTopicUids = [topicUid]
    if (primaryTopicUid !== '' && primaryTopicUid !== topicUid) {
      const primaryMeta = await readTopicMetadata(this.runtime, input.session, primaryTopicUid, input.signal, { bypassCache: true })
      if (primaryMeta.privacyState === 2) {
        throw new ArkmePluginError('topic-privacy-locked', '隐私锁主题不能在 Arkme 插件中操作', false, 403)
      }
      if (primaryMeta.topicKind !== 1) {
        throw new ArkmePluginError('archive-target-invalid', '仅支持个人主题内的快记归档', false, 400)
      }
      policyTopicUids.push(primaryTopicUid)
    }
    return { policyTopicUids }
  }

  async hydrateArchivedTopicRecords(input: {
    session: ArkmeSessionCredentials
    sourceRef: string
    topicUid: string
    topicTitle: string
    rawRecords: readonly Record<string, unknown>[]
    signal?: AbortSignal
  }): Promise<ArkmeTimelineItem[]> {
    if (input.rawRecords.length === 0) return []
    const [lockedRecordUids, topicHierarchyKey, signingKey] = await Promise.all([
      this.privacy.lockedRecordUids(input.session, input.signal),
      this.source.topicHierarchyKey(input.session.userId, input.topicUid),
      this.runtime.stateStore.uniqueCode(),
    ])
    const visibleRaw: Record<string, unknown>[] = []
    for (const raw of input.rawRecords) {
      const uid = this.record.recordUid(raw)
      if (!uid || isDshAgentInputRawRecord(raw) || arkmePrivacyLockedRecord(raw) || lockedRecordUids.has(uid)) continue
      visibleRaw.push(raw)
    }
    if (visibleRaw.length === 0) return []
    const media = await this.media.hydrateRecordMediaPage(visibleRaw, input.session, input.signal)
    const topicSourcePayload: ArkmeSourceRefPayload = {
      version: 1,
      userId: input.session.userId,
      kind: 'topic',
      ownerRef: input.topicUid,
      displayName: input.topicTitle,
    }
    const items: ArkmeTimelineItem[] = []
    for (const raw of visibleRaw) {
      const recordUid = this.record.recordUid(raw)
      const displayItems = media.displayItemsByRecordUid.get(recordUid)
      const base = this.record.recordTimelineItemFromRaw(raw, input.session.userId, {
        ...(displayItems === undefined ? {} : { displayItems }),
        isMe: true,
        selfTopic: {
          topicHierarchyKey,
          sourceRef: input.sourceRef,
          title: input.topicTitle,
        },
        mediaUnavailable: media.unavailableRecordUids.has(recordUid),
      })
      if (base.itemUid === '') continue
      if (base.forwardRecords !== undefined) await this.record.hydrateForwardAvatars(raw, input.session.userId, base)
      items.push(this.withRecordMessageActionRef(topicSourcePayload, base, input.session.userId, signingKey))
    }
    this.hydrateTimelineExtensionParents(items)
    return items
  }

  async reactionTarget(sourceRef: string, messageActionRef: string): Promise<import('./reaction-service.js').ReactionWireTarget> {
    const session = await this.runtime.requireSession()
    const source = await this.source.openSourceRef(sourceRef.trim(), session.userId)
    const reference = await this.openMessageActionRef(messageActionRef, session.userId, source)
    if (reference.sourceKind === 'record') return { record_uid: reference.recordUid, owned: true }
    return { chat_session_uid: reference.chatSessionUid, rel_uid: reference.relationUid, ...(source.groupDelegation ? {chatAccessRef: source.groupDelegation.accessRef} : {}) }
  }

  async reactionActorReferences(sourceRef: string, userIds: readonly number[]): Promise<Map<number, string>> {
    const session = await this.runtime.requireSession()
    const source = await this.source.openSourceRef(sourceRef, session.userId)
    if (source.kind !== 'private_chat' && source.kind !== 'group_chat') return new Map()
    return new Map(await Promise.all([...new Set(userIds)].map(async id =>
      [id, await this.sealChatMemberRef(session.userId, source.ownerRef, id)] as const)))
  }

  /** Keep viewer-owned remarks separate from group nicknames and public profiles. */
  async reactionActorLabels(sourceRef: string, userIds: readonly number[], signal?: AbortSignal): Promise<Map<number, { remark: string; groupNickname: string }>> {
    const session = await this.runtime.requireSession()
    const source = await this.source.openSourceRef(sourceRef.trim(), session.userId)
    const names = new Map<number, { remark: string; groupNickname: string }>()
    if (source.kind !== 'group_chat' && source.kind !== 'private_chat') return names
    const ids = [...new Set(userIds)].sort((left, right) => left - right)
    for (let offset = 0; offset < ids.length; offset += 50) {
      signal?.throwIfAborted()
      const batch = ids.slice(offset, offset + 50)
      const data = await this.memberRead(session, source, '/api/v1/chats/members/by-user-ids', {
        chat_session_uid: source.ownerRef, user_ids: batch, active_only: true, include_stats: false,
      }, signal, 5_000)
      const items = listValue(data.items).map(objectValue)
      if (stringValue(data.chat_session_uid) !== source.ownerRef || !Array.isArray(data.items)
        || items.length > batch.length || items.some(item => !batch.includes(numberValue(item.user_id)) || numberValue(item.status) !== 1)) {
        throw new ArkmePluginError('member-presentation-invalid-response', '成员资料响应无效', true, 502)
      }
      for (const item of items) {
        const userId = numberValue(item.user_id)
        const groupNickname = source.kind === 'group_chat' ? firstUsableChatMemberName([item.display_name_snapshot], userId) : ''
        const remark = userId === session.userId ? '' : normalizedJoinDisplayName(item.remark)
        names.set(userId, { remark, groupNickname })
      }
    }
    return names
  }

  private async underlineContext(sourceRef: string) {
    const session = await this.runtime.requireSession()
    const source = await this.source.openSourceRef(sourceRef.trim(), session.userId)
    if (source.groupDelegation) await this.source.authorizeGroupDelegation(source,session)
    const chat = source.kind === 'private_chat' || source.kind === 'group_chat'
    if (!chat && !['send_to_self', 'default_category', 'topic'].includes(source.kind)) throw new ArkmePluginError('underline-source-invalid', '当前来源不支持标记', false, 403)
    const post = (action: string, body: Record<string, unknown>, signal?: AbortSignal) =>
      this.runtime.authenticatedPost<Record<string, unknown>>(`/api/v1/records/annotations/${action}`, body, session, signal,
        ...(source.groupDelegation ? [{ chatAccessRef: source.groupDelegation.accessRef, cacheMs: 0, bypassCache: true, ...(action === 'create' || action === 'remove' ? {trackWriteOutcome:true} : {}) }] : action === 'create' || action === 'remove' ? [{ trackWriteOutcome: true }] : []))
    return { session, source, chat, post }
  }

  private async localMarkContext(sourceRef: string) {
    const { session, source, chat } = await this.underlineContext(sourceRef)
    const store = this.runtime.stateStore.messageMarks
    if (!store) throw new ArkmePluginError('local-mark-storage-unavailable', '本机标记存储暂不可用，请重试', true, 503)
    // Stable, authenticated identities survive signed-ref rotation and client port changes.
    const scope = JSON.stringify([this.runtime.config.environment, session.userId, chat ? 'chat' : 'self', chat ? source.ownerRef : '', ...(source.groupDelegation ? [await this.source.sourceScopeKey(source)] : [])])
    const resolve = async (actionRef: string) => {
      const target = await this.openMessageActionRef(actionRef, session.userId, source)
      const key = JSON.stringify([target.recordOwnerUserId, target.recordUid, chat ? target.relationUid : '', chat ? target.sourceSequence : ''])
      const content = { title: target.title, textContent: target.textContent, textFormat: target.textFormat ?? 'plain' }
      return { key, content, digest: createHash('sha256').update(quoteSourceContent(content)).digest('hex') }
    }
    const assertAccount = async () => {
      if (source.groupDelegation) await this.source.authorizeGroupDelegation(source,session)
      if ((await this.runtime.requireSession()).userId !== session.userId) throw new ArkmePluginError('local-mark-account-changed', '账号已切换，请重新选择', false, 403)
    }
    return { store, scope, session, resolve, assertAccount }
  }

  async sourceLocalMarkCapabilities(sourceRef: string) {
    await this.localMarkContext(sourceRef)
    return { supported: true, maxLength: 2000, storage: 'local' as const }
  }

  async sourceLocalMarks(sourceRef: string, actionRefs: readonly string[]) {
    if (!actionRefs.length || actionRefs.length > 40 || new Set(actionRefs).size !== actionRefs.length) throw new ArkmePluginError('local-mark-targets-invalid', '标记读取范围无效', false)
    const { store, scope, session, resolve, assertAccount } = await this.localMarkContext(sourceRef)
    const targets = await Promise.all(actionRefs.map(resolve))
    await assertAccount()
    return targets.map((target, index) => ({ actionRef: actionRefs[index]!, snapshot: store.read(scope, target.key, session.userId, target.digest) }))
  }

  async changeSourceLocalMark(sourceRef: string, actionRef: string, change: MessageUnderlineChange) {
    if (!change || !underlineId(change.operationId) || (change.kind !== 'add' && change.kind !== 'remove')
      || (change.kind === 'remove' && !underlineId(change.annotationId))) throw new ArkmePluginError('local-mark-change-invalid', '标记操作无效', false)
    const { store, scope, session, resolve, assertAccount } = await this.localMarkContext(sourceRef)
    const target = await resolve(actionRef)
    const anchor = change.kind === 'add' ? readMessageQuote(change.anchor) : undefined
    if (change.kind === 'add' && (!anchor || anchor.text.length > 2000 || anchor.sourceDigest !== target.digest
      || !quoteMatchesCanonical(anchor, quoteCanonicalText(target.content)))) throw new ArkmePluginError('local-mark-source-changed', '选区与原文不一致，请重新选择', false, 409)
    await assertAccount()
    try {
      return store.change(scope, target.key, session.userId, target.digest, change.kind === 'add'
        ? { kind: 'add', operationId: change.operationId, anchor: anchor! }
        : { kind: 'remove', operationId: change.operationId, annotationId: change.annotationId })
    } catch (error) {
      throw new ArkmePluginError('local-mark-save-failed', `本机标记未保存，已恢复。${error instanceof Error ? error.message : '请重试'}`, true, 500)
    }
  }

  async captureSourceMessageAnchor(sourceRef: string, actionRef: string, start: number, end: number): Promise<ArkmeMessageQuote> {
    const { session, source } = await this.underlineContext(sourceRef)
    const target = await this.openMessageActionRef(actionRef, session.userId, source)
    const content = { title: target.title, textContent: target.textContent, textFormat: target.textFormat ?? 'plain' }
    const canonical = quoteCanonicalText(content), text = canonical.slice(start, end)
    const bisects = (offset: number) => offset > 0 && offset < canonical.length
      && /[\uD800-\uDBFF]/u.test(canonical[offset - 1]!) && /[\uDC00-\uDFFF]/u.test(canonical[offset]!)
    if (!Number.isSafeInteger(start) || !Number.isSafeInteger(end) || start < 0 || end > canonical.length || end <= start || bisects(start) || bisects(end)) throw new ArkmePluginError('message-quote-range-invalid', '选区范围无效，请重新读取原文', false)
    const anchor = readMessageQuote({ version: 1, projection: 'arkme-text-v1', start, end, text,
      ...quoteContext(canonical, start, end), sourceDigest: createHash('sha256').update(quoteSourceContent(content)).digest('hex') })
    if (!anchor) throw new ArkmePluginError('message-quote-range-invalid', '选区需包含完整文字，最多 2000 字符', false)
    return anchor
  }

  async sourceUnderlineCapabilities(sourceRef: string, signal?: AbortSignal) {
    const { post } = await this.underlineContext(sourceRef)
    try { return { ...underlineCapabilities((await post('capabilities', {}, signal)).underline), storage: 'cloud' as const } }
    catch (error) {
      if (error instanceof ArkmePluginError && [404, 405, 501].includes(error.upstreamStatus ?? error.httpStatus)) return underlineCapabilities(undefined)
      throw error
    }
  }

  async sourceUnderlines(sourceRef: string, actionRefs: readonly string[], signal?: AbortSignal) {
    if (!actionRefs.length || actionRefs.length > 40 || new Set(actionRefs).size !== actionRefs.length) throw new ArkmePluginError('underline-targets-invalid', '标记读取范围无效', false)
    const { session, source, chat, post } = await this.underlineContext(sourceRef)
    const rawTargets = await Promise.all(actionRefs.map(async ref => {
      const target = await this.openMessageActionRef(ref, session.userId, source)
      return { record_uid: target.recordUid, record_owner_user_id: target.recordOwnerUserId,
        ...(chat ? { chat_session_uid: source.ownerRef, relation_uid: target.relationUid, sequence: target.sourceSequence } : {}) }
    }))
    // Different signed snapshots can refer to the same occurrence (list + detail).
    const indices = new Map<string, number>(), messages: (typeof rawTargets[number] & { target_index: number })[] = []
    const mapping = rawTargets.map(target => { const key = JSON.stringify(target); let index = indices.get(key)
      if (index === undefined) { index = messages.length; indices.set(key, index); messages.push({ ...target, target_index: index }) }; return index })
    const data = await post('list', { messages }, signal)
    if (!Array.isArray(data.items) || data.items.length !== messages.length) throw new ArkmePluginError('underline-response-invalid', '标记读取不完整，请重试', true, 502)
    const snapshots = new Map<number, ReturnType<typeof readUnderlineSnapshot>>()
    for (const raw of data.items) {
      const item = objectValue(raw), index = Number(item.target_index)
      if (!Number.isSafeInteger(item.target_index) || index < 0 || index >= messages.length || snapshots.has(index)) throw new ArkmePluginError('underline-response-invalid', '标记来源不匹配', true, 502)
      snapshots.set(index, readUnderlineSnapshot(item, session.userId))
    }
    const actors = [...new Set([...snapshots.values()].flatMap(snapshot => snapshot.items.map(item => item.actorId)))]
    if (actors.length) {
      // Reuse current-viewer name projection; names are never stored in mark state.
      const [profiles, labels, members] = await Promise.all([
        this.profile.publicProfileSummariesByUserIds(actors, session, signal).catch(() => new Map()),
        this.source.privateChatViewerLabelsByUserIds(actors, signal === undefined ? {} : { signal }).catch(() => new Map()),
        chat ? this.rawChatMembers(source, false, session, signal).catch(() => []) : Promise.resolve([]),
      ])
      signal?.throwIfAborted()
      for (const snapshot of snapshots.values()) for (const item of snapshot.items) {
        const member = members.find(raw => numberValue(raw.user_id) === item.actorId) ?? {}
        item.actorName = item.actorId === session.userId ? '你' : projectChatMemberDisplayNames(member, item.actorId, labels.get(item.actorId)?.remark, profiles.get(item.actorId)?.displayName).displayName
      }
    }
    if (source.groupDelegation) await this.source.authorizeGroupDelegation(source,session,signal)
    return actionRefs.map((actionRef, index) => ({ actionRef, snapshot: snapshots.get(mapping[index]!)! }))
  }

  async changeSourceUnderline(sourceRef: string, actionRef: string, change: MessageUnderlineChange, signal?: AbortSignal) {
    if (!change || !underlineId(change.operationId) || (change.kind !== 'add' && change.kind !== 'remove')
      || (change.kind === 'remove' && !underlineId(change.annotationId))) throw new ArkmePluginError('underline-change-invalid', '标记操作无效', false)
    const { session, source, chat, post } = await this.underlineContext(sourceRef)
    const target = await this.openMessageActionRef(actionRef, session.userId, source)
    const capability = await this.sourceUnderlineCapabilities(sourceRef, signal)
    if (!capability.supported) throw new ArkmePluginError('underline-unavailable', '标记尚待服务端接通，暂未保存', false, 409)
    const anchor = change.kind === 'add' ? readMessageQuote(change.anchor) : undefined
    if (change.kind === 'add') {
      const snapshot = { title: target.title, textContent: target.textContent, textFormat: target.textFormat ?? 'plain' }
      if (!anchor || anchor.text.length > capability.maxLength || createHash('sha256').update(quoteSourceContent(snapshot)).digest('hex') !== anchor.sourceDigest
        || !quoteMatchesCanonical(anchor, quoteCanonicalText(snapshot))) throw new ArkmePluginError('underline-source-changed', '选区与原文不一致，请重新选择', false, 409)
    }
    const data = await post(change.kind === 'add' ? 'create' : 'remove', {
      operation_uid: change.operationId, record_uid: target.recordUid, record_owner_user_id: target.recordOwnerUserId,
      ...(chat ? { chat_session_uid: source.ownerRef, relation_uid: target.relationUid, sequence: target.sourceSequence } : {}),
      ...(change.kind === 'add' ? { anchor } : { annotation_uid: change.annotationId }),
    }, signal)
    try {
      const snapshot = readUnderlineSnapshot(data, session.userId)
      if (data.operation_uid !== change.operationId || data.accepted !== true
        || !Number.isSafeInteger(data.accepted_revision) || Number(data.accepted_revision) < 0
        || (snapshot.accessible && Number(data.accepted_revision) > snapshot.revision) || !underlineId(data.annotation_uid)) throw new Error('invalid receipt')
      return snapshot
    } catch {
      throw new ArkmePluginError('underline-receipt-missing', '标记提交结果待核对，请刷新核对或重试', true, 502, { writeOutcomeUnknown: true })
    }
  }

  async sourceMessageExtensionCapabilities(sourceRef: string, signal?: AbortSignal) {
    const session = await this.runtime.requireSession()
    const source = await this.source.openSourceRef(sourceRef.trim(), session.userId)
    const chat = source.kind === 'private_chat' || source.kind === 'group_chat'
    if (!chat && !['send_to_self', 'default_category', 'topic'].includes(source.kind)) return quoteCapabilitiesFromWire(undefined)
    try {
      const data = chat
        ? await this.sourceChatPost<Record<string, unknown>>(source,'/api/v1/chats/extensions/capabilities', { chat_session_uid: source.ownerRef }, session, signal)
        : await this.runtime.authenticatedPost<Record<string, unknown>>('/api/v1/records/extensions/capabilities', source.kind === 'topic' ? { topic_uid: source.ownerRef } : {}, session, signal)
      return quoteCapabilitiesFromWire(objectValue(data).quote_reply)
    } catch (error) {
      if (error instanceof ArkmePluginError && [404, 405, 501].includes(error.upstreamStatus ?? error.httpStatus)) return quoteCapabilitiesFromWire(undefined)
      throw error
    }
  }

  async requireThoughtReplyCapability(sourceRef: string, signal?: AbortSignal) {
    const session = await this.runtime.requireSession()
    const source = await this.source.openSourceRef(sourceRef.trim(), session.userId)
    const chat = source.kind === 'private_chat' || source.kind === 'group_chat'
    if (!chat && !['send_to_self', 'default_category', 'topic'].includes(source.kind)) throw new ArkmePluginError('thought-reply-unavailable', '此处暂不支持回复 Arko，内容已保留', false, 409)
    const data = chat
      ? await this.sourceChatPost<Record<string, unknown>>(source,'/api/v1/chats/extensions/capabilities', { chat_session_uid: source.ownerRef }, session, signal)
      : await this.runtime.authenticatedPost<Record<string, unknown>>('/api/v1/records/extensions/capabilities', source.kind === 'topic' ? { topic_uid: source.ownerRef } : {}, session, signal)
    const capability = objectValue(data.thought_reply)
    if (capability.enabled !== true || capability.protocol_version !== 1 || (chat && capability.private_overlay !== true)) throw new ArkmePluginError('thought-reply-unavailable', 'Arko 回复尚待服务端接通，内容已保留', false, 409)
  }

  async validateQuoteReply(sourceRef: string, messageActionRef: string, value: unknown, signal?: AbortSignal) {
    const quote = readMessageQuote(value)
    if (!quote) throw new ArkmePluginError('message-quote-invalid', '引用信息无效，请重新选择原文', false)
    const capability = await this.sourceMessageExtensionCapabilities(sourceRef, signal)
    if (!capability.supported) throw new ArkmePluginError('message-quote-unavailable', '局部回复尚待服务端接通，引用和正文已保留', false, 409)
    if (quote.text.length > capability.maxQuoteLength) throw new ArkmePluginError('message-quote-too-long', `引用最多 ${capability.maxQuoteLength} 个字符，请缩小选区`, false)
    const session = await this.runtime.requireSession()
    const source = await this.source.openSourceRef(sourceRef.trim(), session.userId)
    const reference = await this.openMessageActionRef(messageActionRef, session.userId, source)
    // The signed snapshot prevents a caller attaching arbitrary text to somebody else's message.
    const snapshot = { title: reference.title, textContent: reference.textContent, textFormat: reference.textFormat ?? 'plain' }
    if (createHash('sha256').update(quoteSourceContent(snapshot)).digest('hex') !== quote.sourceDigest
      || !quoteMatchesCanonical(quote, quoteCanonicalText(snapshot))) {
      throw new ArkmePluginError('message-quote-source-changed', '引用与原文不一致，请打开原消息重新选择；回复正文已保留', false, 409)
    }
    return quote
  }

  async sourceMessageExtensionSummaries(sourceRef: string, actionRefs: readonly string[], signal?: AbortSignal) {
    if (actionRefs.length < 1 || actionRefs.length > 40 || new Set(actionRefs).size !== actionRefs.length)
      throw new ArkmePluginError('extension-summary-targets-invalid', '评论汇总目标无效', false, 400)
    return this.runtime.runCompositeOwnerRead('source.message-extension.summaries', { sourceRef, actionRefs: [...actionRefs] }, async readSignal => {
      const session = await this.runtime.requireSession()
      const source = await this.source.openSourceRef(sourceRef.trim(), session.userId)
      if (source.kind !== 'private_chat' && source.kind !== 'group_chat')
        throw new ArkmePluginError('extension-summary-source-invalid', '此来源不是聊天消息', false, 400)
      const targets = [], refs: string[] = [], mapping: number[] = [], indices = new Map<string, number>()
      for (const ref of actionRefs) {
        const opened = await this.openMessageActionRef(ref, session.userId, source)
        if (opened.chatSessionUid !== source.ownerRef || !opened.relationUid || !opened.sourceSequence)
          throw new ArkmePluginError('extension-summary-occurrence-invalid', '消息来源已变化，请刷新', true, 409)
        const target = { record_owner_user_id: recordOwnerId(opened.recordOwnerUserId), record_uid: opened.recordUid,
          relation_uid: opened.relationUid, sequence: opened.sourceSequence }
        // List/detail snapshots can have different signatures for the same occurrence.
        const key = JSON.stringify(target)
        let index = indices.get(key)
        if (index === undefined) { index = targets.length; indices.set(key, index); targets.push(target); refs.push(ref) }
        mapping.push(index)
      }
      const data = await this.sourceChatPost<unknown>(source, '/api/v1/chats/extensions/summaries/batch',
        { chat_session_uid: source.ownerRef, targets }, session, readSignal)
      const summaries = new Map(readExtensionSummaryBatch(data, refs).map(row => [row.actionRef, row.summary]))
      return actionRefs.map((actionRef, index) => ({ actionRef, summary: summaries.get(refs[mapping[index]!]!)! }))
    }, signal)
  }

  async sourceMessageExtensionContext(
    sourceRef: string,
    messageActionRef: string,
    options: { signal?: AbortSignal; paginated?: boolean; pageCursor?: string; parentRecordUid?: string } = {},
  ): Promise<ArkmeSourceMessageExtensionContext> {
    const session = await this.runtime.requireSession()
    const source = await this.source.openSourceRef(sourceRef.trim(), session.userId)
    const reference = await this.openMessageActionRef(messageActionRef, session.userId, source)
    const recordContext = source.kind === 'private_chat' || source.kind === 'group_chat'
      ? await this.loadChatMessageExtensions(source, reference, session, options.signal, options)
      : await this.loadOwnedRecordExtensions(reference.recordUid, session, options.signal)
    return {
      parentRecordUid: reference.recordUid,
      extensionCount: recordContext?.extensionCount ?? 0,
      extensions: recordContext?.extensions ?? [],
      ...(recordContext?.truncated ? { truncated: true } : {}),
      ...(recordContext && 'nextCursor' in recordContext && recordContext.nextCursor ? { nextCursor: String(recordContext.nextCursor) } : {}),
      ...(recordContext !== undefined && 'extensionParent' in recordContext
        ? { extensionParent: recordContext.extensionParent as ArkmeTimelineExtensionParent } : {}),
    }
  }

  private async cachedExtensionSenderProfile(session: ArkmeSessionCredentials): Promise<{
    displayName: string
    avatarRef: string
    stableAvatar: string | undefined
    senderSnapshot: { avatar?: string; nickname?: string } | undefined
  }> {
    if (typeof this.profile.cachedProfileForSend === 'function') {
      const cached = await this.profile.cachedProfileForSend(session.userId)
      const senderSnapshot = currentProfileRecordSnapshot(cached)
      const stableAvatar = senderSnapshot?.avatar
      return {
        displayName: cached?.nickname.trim() || cached?.displayName.trim() || '我',
        avatarRef: cached?.avatarRef.trim() ?? '',
        stableAvatar: stableAvatar && stableAvatar !== '' ? stableAvatar : undefined,
        senderSnapshot,
      }
    }
    const profileSnapshot = await this.profile.refreshProfile()
    const profile = profileSnapshot.profile
    if (profile === null) throw new ArkmePluginError('profile-unavailable', '无法读取当前 Arkme 账号资料', true, 400, { writeOutcome: 'not_written' })
    const senderSnapshot = currentProfileRecordSnapshot(profile)
    const stableAvatar = senderSnapshot?.avatar
    return {
      displayName: profile.nickname.trim() || profile.displayName.trim() || '我',
      avatarRef: profile.avatarRef.trim(),
      stableAvatar: stableAvatar && stableAvatar !== '' ? stableAvatar : undefined,
      senderSnapshot,
    }
  }

  private async reconcileUncertainChatExtensionCreate(
    source: ArkmeSourceRefPayload,
    chatSessionUid: string,
    parentRecordUid: string,
    recordUid: string,
    relationUid: string,
    selectedRepresentation: Record<string, unknown> | undefined,
    options: {
      speakAsPersonal?: boolean
      thoughtReplyRef?: string
      privateThoughtReplyRef?: string
      signal?: AbortSignal
    },
    session: ArkmeSessionCredentials,
    originalError: ArkmePluginError,
  ): Promise<Record<string, unknown> | undefined> {
    if (options.signal?.aborted) return undefined
    const receiptTimeout = AbortSignal.timeout(5_000)
    const receiptSignal = options.signal ? AbortSignal.any([options.signal, receiptTimeout]) : receiptTimeout
    const { useDelegation } = this.resolveDelegatedSendMode(source, selectedRepresentation, options.speakAsPersonal)
    const receiptOptions: ArkmeRemoteRequestOptions & { refreshOnUnauthorized?: boolean } = {
      lane: 'interactive-read',
      bypassCache: true,
      cacheMs: 0,
      requestTimeoutMs: 5_000,
      refreshOnUnauthorized: false,
      ...(useDelegation && source.groupDelegation ? { chatAccessRef: source.groupDelegation.accessRef } : {}),
    }
    let receipt: Record<string, unknown>
    try {
      receipt = await this.runtime.authenticatedChatPost<Record<string, unknown>>(
        '/api/v1/chats/records/receipt/get',
        { chat_session_uid: chatSessionUid, record_uid: recordUid, rel_uid: relationUid },
        session,
        receiptSignal,
        receiptOptions,
      )
    } catch {
      return undefined
    }
    const receiptSessionUid = stringValue(receipt.chat_session_uid).trim()
    const receiptRecordUid = stringValue(receipt.record_uid).trim()
    const receiptRelationUid = stringValue(receipt.rel_uid).trim()
    if (receiptSessionUid !== chatSessionUid || receiptRecordUid !== recordUid || receiptRelationUid !== relationUid) {
      return undefined
    }
    if (receipt.accepted === false) {
      throw new ArkmePluginError(
        originalError.code,
        originalError.message,
        originalError.retryable,
        originalError.httpStatus,
        {
          cause: originalError,
          writeOutcome: 'not_written',
          ...(originalError.upstreamStatus === undefined ? {} : { upstreamStatus: originalError.upstreamStatus }),
          ...(originalError.retryAfterMillis === undefined ? {} : { retryAfterMillis: originalError.retryAfterMillis }),
        },
      )
    }
    if (receipt.accepted !== true) return undefined
    if (options.thoughtReplyRef || options.privateThoughtReplyRef) return undefined
    const sequence = numberValue(receipt.seq)
    if (sequence <= 0) return undefined
    const edge = objectValue(receipt.extension_edge)
    const confirmedParentUid = stringValue(edge.parent_record_uid).trim()
    if (confirmedParentUid === '' || confirmedParentUid !== parentRecordUid) return undefined
    const expected = useDelegation ? bindGroupSourceRepresentation(source, selectedRepresentation) : selectedRepresentation
    const actual = objectValue(receipt.representation)
    const repMatches = expected
      ? Object.entries(expected).every(([key, value]) => actual[key] === value)
      : receipt.representation === undefined || receipt.representation === null
    if (!repMatches) return undefined
    try {
      await new GroupRepresentationCodec(this.runtime).snapshot(receipt.representation, session.userId)
    } catch {
      return undefined
    }
    return {
      child_record_uid: recordUid,
      seq: sequence,
      accepted: true,
      representation: receipt.representation,
      reply_to_record_uid: confirmedParentUid,
    }
  }

  async extendSourceMessage(
    sourceRef: string,
    messageActionRef: string,
    textContent: string,
    recordUid: string,
    assets: readonly ArkmeUploadedAsset[] = [],
    options: { relationUid?: string; parentRecordUid?: string; thoughtReplyRef?: string; privateThoughtReplyRef?: string; quote?: ArkmeMessageQuote; signal?: AbortSignal } & Pick<ArkmeRichSendInput, 'textFormat' | 'humanMentions' | 'botMentions' | 'teamMentions' | 'representation' | 'speakAsPersonal' | 'sendAtMillis'> = {},
  ): Promise<ArkmeSourceMessageExtendResult> {
    requireFrozenTeamSendTime(options)
    if (options.textFormat === 'markdown' && this.runtime.config.markdownQuickNotesEnabled !== true) throw new ArkmePluginError('markdown-send-disabled', 'Markdown 发送尚未开放，请稍后重试', false, 403)
    const normalizedUid = recordUid.trim()
    const normalizedText = options.textFormat === 'markdown' ? textContent : textContent.trim()
    if (!RECORD_UID_PATTERN.test(normalizedUid)) {
      throw new ArkmePluginError('record-uid-invalid', '写入标识无效，请重试', false)
    }
    if (normalizedText === '' && assets.length === 0) {
      throw new ArkmePluginError('record-text-empty', '请输入延展内容或添加附件', false)
    }
    if (normalizedText.length > this.runtime.config.maxTextLength || assets.length > 9) {
      throw new ArkmePluginError('record-file-assets-invalid', '延展内容过长或附件数量超限', false)
    }
    const session = await this.runtime.requireSession().catch(error => {
      throw withNotWrittenOutcome(error)
    })
    const source = await this.source.openSourceRef(sourceRef.trim(), session.userId)
    const rootReference = await this.openMessageActionRef(messageActionRef, session.userId, source)
    if (options.privateThoughtReplyRef && source.kind !== 'private_chat' && source.kind !== 'group_chat') throw new ArkmePluginError('thought-reply-target-invalid','私密回复目标与当前对话不匹配',false,400)
    if (options.quote !== undefined) {
      if (options.parentRecordUid && options.parentRecordUid !== rootReference.recordUid) throw new ArkmePluginError('message-quote-target-invalid', '请直接选择要回复的原消息', false)
      try {
        await this.validateQuoteReply(sourceRef, messageActionRef, options.quote, options.signal)
      } catch (error) {
        throw withNotWrittenOutcome(error)
      }
    }
    if (options.thoughtReplyRef || options.privateThoughtReplyRef) {
 if (options.quote || (options.thoughtReplyRef && options.privateThoughtReplyRef) || (options.thoughtReplyRef?.length ?? 0)>4096 || (options.privateThoughtReplyRef?.length ?? 0)>4096) throw new ArkmePluginError('thought-reply-target-invalid','回复目标无效，请重新选择',false,400)
      try {
        await this.requireThoughtReplyCapability(sourceRef, options.signal)
      } catch (error) {
        throw withNotWrittenOutcome(error)
      }
 }
 const requestedParentRecordUid = options.thoughtReplyRef || options.privateThoughtReplyRef ? '' : options.parentRecordUid?.trim() ?? ''
    let reference = rootReference
    let extensionLevel = 2
    if (requestedParentRecordUid !== '' && requestedParentRecordUid !== rootReference.recordUid) {
      const rootContext = await (source.kind === 'private_chat' || source.kind === 'group_chat'
        ? this.loadChatMessageExtensions(source, rootReference, session, options.signal, { parentRecordUid: requestedParentRecordUid })
        : this.loadOwnedRecordExtensions(rootReference.recordUid, session, options.signal)
      ).catch(error => { throw withNotWrittenOutcome(error) })
      const target = rootContext?.extensions.find(extension => extension.recordUid === requestedParentRecordUid)
      if (target === undefined) {
        throw new ArkmePluginError('source-message-extension-target-invalid', '延展目标已变化，请刷新后重试', true, 409, { writeOutcome: 'not_written' })
      }
      const recordOwnerUserId = recordOwnerId(target.recordOwnerUserId)
      if (recordOwnerUserId === 0) {
        throw new ArkmePluginError('source-message-extension-target-owner-missing', '无法确认延展目标作者，请刷新后重试', true, 409, { writeOutcome: 'not_written' })
      }
      reference = {
        ...rootReference,
        recordUid: target.recordUid,
        recordOwnerUserId,
        senderUserId: recordOwnerUserId,
        senderName: target.senderDisplayName,
        title: target.title,
        textContent: target.textContent,
        sendAtMillis: target.sendAtMillis,
        templateKind: target.templateKind,
        displayKind: target.displayKind,
      }
      extensionLevel = Math.max(3, target.level + 1)
    }
    if (source.kind === 'private_chat' || source.kind === 'group_chat') {
      const relationUid = options.relationUid?.trim() || randomUUID()
      if (!RECORD_UID_PATTERN.test(relationUid)) {
        throw new ArkmePluginError('relation-uid-invalid', '发送关系标识无效，请重试', false)
      }
      const senderProfile = await this.cachedExtensionSenderProfile(session).catch(error => {
        throw withNotWrittenOutcome(error)
      })
      const sendAtMillis = options.sendAtMillis ?? Date.now()
      const hashTags = options.textFormat === 'markdown' ? arkmeMarkdownHashTagRanges(normalizedText).map(tag => ({ tag: tag.tag, start_index: tag.startIndex, length: tag.length })) : arkmeHashTagPayload(normalizedText)
      const contentPayload = options.textFormat === undefined && assets.length === 0 && hashTags.length === 0 && !(options.humanMentions?.length || options.botMentions?.length || options.teamMentions?.length) ? undefined : {
        payload_kind: assets.length === 0 ? 1 : 2,
        ...(options.textFormat === undefined ? {} : { text_format: options.textFormat }),
        schema_version: 1,
        text_state: normalizedText === '' ? 3 : 1,
        ...(hashTags.length === 0 ? {} : { hash_tags: hashTags }),
        ...(assets.length === 0 ? {} : {
          media_refs: assets.map((asset, index) => ({
            file_asset_uid: asset.fileAssetUid,
            content_file_role: 1,
            render_role: 1,
            sort_order: index,
            file_name: asset.fileName,
            file_kind: asset.fileKind,
            mime_type: asset.mimeType,
            size: asset.size,
          })),
        }),
      }
      if (contentPayload !== undefined && (options.humanMentions?.length || options.botMentions?.length || options.teamMentions?.length)) {
        try {
          const evidence = await this.mentionContentPayload(source, textContent, normalizedText, options.humanMentions ?? [], options.botMentions ?? [], session, options.signal, options.textFormat,options.teamMentions)
          Object.assign(contentPayload, { mention_metadata: evidence.mention_metadata })
        } catch (error) {
          throw withNotWrittenOutcome(error)
        }
      }
      const selectedRepresentation = options.representation === undefined
        ? undefined
        : await new GroupRepresentationCodec(this.runtime).selection(options.representation, session.userId).catch(error => {
          throw withNotWrittenOutcome(error)
        })
      const createBody: Record<string, unknown> = {
        chat_session_uid: reference.chatSessionUid,
        parent_record_owner_user_id: reference.recordOwnerUserId,
        parent_record_uid: reference.recordUid,
 ...(options.thoughtReplyRef ? { thought_reply_ref: options.thoughtReplyRef } : {}),
 ...(options.privateThoughtReplyRef ? { private_thought_reply_ref: options.privateThoughtReplyRef } : {}),
        ...(options.quote === undefined ? {} : { quote_reply: options.quote, quote_reply_source: { relation_uid: reference.relationUid, sequence: reference.sourceSequence } }),
        ...(selectedRepresentation === undefined ? {} : { representation: selectedRepresentation }),
        child_record_uid: normalizedUid,
        child_rel_uid: relationUid,
        template_kind: assets.length === 0 ? 1 : 2,
        ...(senderProfile.stableAvatar ? { sender_avatar_url: senderProfile.stableAvatar } : {}),
        text_content: normalizedText,
        ...(contentPayload === undefined ? {} : { content_payload: contentPayload }),
        create_at: sendAtMillis,
      }
      const createOptions = { trackWriteOutcome: true, ...(options.speakAsPersonal === true ? { speakAsPersonal: true } : {}) }
      let data: Record<string, unknown>
      try {
        data = await this.withParentAuditPendingRetry(
          () => this.sourceMessageCreation<Record<string, unknown>>(
            source,
            '/api/v1/chats/extensions/children/create',
            createBody,
            session,
            options.signal,
            createOptions,
          ),
          session,
          options.signal,
        )
      } catch (error) {
        if (isChatExtensionParentNotFoundError(error)) {
          throw new ArkmePluginError('source-message-extension-target-invalid', '延展目标已变化，请刷新后重试', false, 409)
        }
        if (error instanceof ArkmePluginError && error.writeOutcomeUnknown === true && !options.signal?.aborted) {
          const confirmed = await this.reconcileUncertainChatExtensionCreate(
            source,
            reference.chatSessionUid,
            reference.recordUid,
            normalizedUid,
            relationUid,
            selectedRepresentation,
            options,
            session,
            error,
          )
          if (confirmed !== undefined) {
            data = confirmed
          } else {
            throw error
          }
        } else {
          throw error
        }
      }
      const createdRecordUid = stringValue(data.child_record_uid).trim() || normalizedUid
      const sequence = numberValue(data.seq)
      if (!source.groupDelegation) this.realtime.scheduleChatSessionProjection(reference.chatSessionUid, sequence)
      if ((options.quote !== undefined || options.representation !== undefined || options.thoughtReplyRef || options.privateThoughtReplyRef) && data.accepted !== true) {
        throw new ArkmePluginError('message-quote-receipt-missing', '消息提交结果需要核对：服务端没有确认引用内容，请刷新查看，勿重复发送', true, 502, { writeOutcomeUnknown: true })
      }
      let representation: TeamRepresentationSnapshot | undefined
      try {
        representation = await new GroupRepresentationCodec(this.runtime).snapshot(data.representation, session.userId)
      } catch (error) {
        throw new ArkmePluginError(
          'message-representation-receipt-invalid',
          '消息提交结果需要核对：团队身份回执格式异常，请刷新查看，勿重复发送',
          true,
          502,
          { cause: error, writeOutcomeUnknown: true },
        )
      }
      const extension = await this.hydrateUploadedExtension({
        ...(thoughtReplyFromWire(data.thought_reply) ? { thoughtReply:thoughtReplyFromWire(data.thought_reply)! } : {}),
 ...(data.visibility==='user' && typeof data.private_reply_ref==='string' ? {privateThoughtReply:true,privateThoughtReplyRef:data.private_reply_ref} : {}),
        recordUid: createdRecordUid,
        ...(representation === undefined ? {} : { representation: { name: representation.name, jotmoId: representation.jotmoId, ...(representation.avatarUrl ? { avatarUrl: representation.avatarUrl } : {}) } }),
        parentRecordUid: stringValue(data.reply_to_record_uid) || reference.recordUid,
        recordOwnerUserId: session.userId,
        level: extensionLevel,
        sourceKind: 'record_extension',
        senderDisplayName: senderProfile.displayName,
        ...(senderProfile.avatarRef === '' ? {} : { senderAvatarUrl: senderProfile.avatarRef }),
        title: '',
        textContent: normalizedText,
        textFormat: options.textFormat ?? 'plain',
        sendAtMillis,
        templateKind: assets.length === 0 ? 1 : 2,
        displayKind: 0,
        officialMark: 0,
        mediaItems: assets.map(asset => ({ fileKind: asset.fileKind, fileName: asset.fileName, size: asset.size })),
      }, assets, session, options.signal)
      return {
        ...(thoughtReplyFromWire(data.thought_reply) ? { thoughtReply:thoughtReplyFromWire(data.thought_reply)! } : {}),
 ...(data.visibility==='user' && typeof data.private_reply_ref==='string' ? {privateThoughtReply:true,privateThoughtReplyRef:data.private_reply_ref} : {}),
        recordUid: createdRecordUid,
        ...(representation === undefined ? {} : { representation }),
        parentRecordUid: stringValue(data.reply_to_record_uid) || reference.recordUid,
        relationUid,
        ...(sequence > 0 ? { sequence } : {}),
        status: 1,
        localState: 'synced',
        extension,
      }
    }
    if (source.kind === 'topic') {
      const senderProfile = await this.cachedExtensionSenderProfile(session).catch(error => {
        throw withNotWrittenOutcome(error)
      })
      const senderSnapshot = senderProfile.senderSnapshot
      const sendAtMillis = Date.now()
      const hashTags = options.textFormat === 'markdown' ? arkmeMarkdownHashTagRanges(normalizedText).map(tag => ({ tag: tag.tag, start_index: tag.startIndex, length: tag.length })) : arkmeHashTagPayload(normalizedText)
      const contentPayload = options.textFormat === undefined && assets.length === 0 && hashTags.length === 0 && !(options.humanMentions?.length || options.botMentions?.length || options.teamMentions?.length) ? undefined : {
        payload_kind: assets.length === 0 ? 1 : 2,
        ...(options.textFormat === undefined ? {} : { text_format: options.textFormat }),
        schema_version: 1,
        text_state: normalizedText === '' ? 3 : 1,
        ...(hashTags.length === 0 ? {} : { hash_tags: hashTags }),
        ...(assets.length === 0 ? {} : {
          media_refs: assets.map((asset, index) => ({
            file_asset_uid: asset.fileAssetUid,
            content_file_role: 1,
            render_role: 1,
            sort_order: index,
            file_name: asset.fileName,
            file_kind: asset.fileKind,
            mime_type: asset.mimeType,
            size: asset.size,
          })),
        }),
      }
      if (contentPayload !== undefined && (options.humanMentions?.length || options.botMentions?.length || options.teamMentions?.length)) {
        try {
          const evidence = await this.mentionContentPayload(source, textContent, normalizedText, options.humanMentions ?? [], options.botMentions ?? [], session, options.signal, options.textFormat,options.teamMentions)
          Object.assign(contentPayload, { mention_metadata: evidence.mention_metadata })
        } catch (error) {
          throw withNotWrittenOutcome(error)
        }
      }
      const data = await this.record.createPersonalRecord<Record<string, unknown>>(
        options.thoughtReplyRef ? '/api/v1/topics/records/extensions/thought-replies/create' : '/api/v1/topics/records/extensions/create',
        {
          topic_uid: source.ownerRef,
          ...(options.quote === undefined ? {} : { quote_reply: options.quote }),
          parent_record_uid: reference.recordUid,
 ...(options.thoughtReplyRef ? { thought_reply_ref: options.thoughtReplyRef } : {}),
 ...(options.privateThoughtReplyRef ? { private_thought_reply_ref: options.privateThoughtReplyRef } : {}),
          record_uid: normalizedUid,
          template_kind: assets.length === 0 ? 1 : 2,
          title: '',
          text_content: normalizedText,
          ...(senderSnapshot === undefined ? {} : { sender_snapshot: senderSnapshot }),
          ...(contentPayload === undefined ? {} : { content_payload: contentPayload }),
          send_at: sendAtMillis,
        },
        session,
        options.signal,
        { trackWriteOutcome: true },
      )
      if ((options.quote !== undefined || options.representation !== undefined || options.thoughtReplyRef || options.privateThoughtReplyRef) && data.accepted !== true) {
        throw new ArkmePluginError('message-quote-receipt-missing', '延展提交结果需要核对，请刷新查看，勿重复发送', true, 502, { writeOutcomeUnknown: true })
      }
      const createdRecordUid = stringValue(data.record_uid).trim()
      const createdParentUid = stringValue(data.parent_record_uid).trim()
      const createdTopicUid = stringValue(data.topic_uid).trim()
      const edgeUid = stringValue(data.edge_uid).trim()
      if (createdRecordUid !== normalizedUid || createdParentUid !== reference.recordUid
        || createdTopicUid !== source.ownerRef || edgeUid === '') {
        throw new ArkmePluginError('record-extension-response-invalid', '主题延展写入结果无效，请刷新后重试', true, 502)
      }
      await this.record.syncCreatedRecordTags?.(createdRecordUid, normalizedText, session.userId, options.signal, options.textFormat)
      const relationUid = stringValue(data.rel_uid).trim()
      this.source.invalidateSourceListCache(session.userId, 'send_to_self')
      this.realtime.emitChatClientEvent({
        type: 'projection-invalidated',
        revision: this.realtime.nextChatClientRevision(),
        projection: 'record',
      })
      const extension = await this.hydrateUploadedExtension({
        ...(thoughtReplyFromWire(data.thought_reply) ? { thoughtReply:thoughtReplyFromWire(data.thought_reply)! } : {}),
 ...(data.visibility==='user' && typeof data.private_reply_ref==='string' ? {privateThoughtReply:true,privateThoughtReplyRef:data.private_reply_ref} : {}),
 recordUid: createdRecordUid,
        parentRecordUid: reference.recordUid,
        recordOwnerUserId: session.userId,
        level: extensionLevel,
        sourceKind: 'record_extension',
        senderDisplayName: senderProfile.displayName,
        ...(senderProfile.avatarRef === '' ? {} : { senderAvatarUrl: senderProfile.avatarRef }),
        title: '',
        textContent: normalizedText,
        textFormat: options.textFormat ?? 'plain',
        sendAtMillis,
        templateKind: assets.length === 0 ? 1 : 2,
        displayKind: 0,
        officialMark: 0,
        mediaItems: assets.map(asset => ({ fileKind: asset.fileKind, fileName: asset.fileName, size: asset.size })),
      }, assets, session, options.signal)
      return {
        ...(thoughtReplyFromWire(data.thought_reply) ? { thoughtReply:thoughtReplyFromWire(data.thought_reply)! } : {}),
 ...(data.visibility==='user' && typeof data.private_reply_ref==='string' ? {privateThoughtReply:true,privateThoughtReplyRef:data.private_reply_ref} : {}),
 recordUid: createdRecordUid,
        parentRecordUid: createdParentUid,
        ...(relationUid === '' ? {} : { relationUid }),
        status: numberValue(data.record_status ?? data.status),
        localState: 'synced',
        extension,
      }
    }
    if (source.kind === 'send_to_self' || source.kind === 'default_category') {
      const senderProfile = await this.cachedExtensionSenderProfile(session).catch(error => {
        throw withNotWrittenOutcome(error)
      })
      const sendAtMillis = Date.now()
      let evidence: Record<string, unknown> | undefined
      if (options.botMentions?.length || options.teamMentions?.length) {
        try {
          evidence = await this.mentionContentPayload(source, textContent, normalizedText, [], options.botMentions??[], session, options.signal, options.textFormat,options.teamMentions)
        } catch (error) {
          throw withNotWrittenOutcome(error)
        }
      }
      const create = this.record.createExtensionForConversation.bind(this.record)
      const args = [reference.recordUid, normalizedUid, normalizedText, assets, options.textFormat, options.quote] as const
      const recordResult = options.thoughtReplyRef
        ? await create(...args, evidence === undefined ? undefined : objectValue(evidence.mention_metadata), options.thoughtReplyRef)
        : evidence === undefined ? await create(...args) : await create(...args, objectValue(evidence.mention_metadata))

      this.source.invalidateSourceListCache(session.userId, 'send_to_self')
      this.realtime.emitChatClientEvent({
        type: 'projection-invalidated',
        revision: this.realtime.nextChatClientRevision(),
        projection: 'record',
      })
      const extension = await this.hydrateUploadedExtension({
        ...(recordResult.thoughtReply ? { thoughtReply: recordResult.thoughtReply } : {}),
 recordUid: recordResult.recordUid,
        parentRecordUid: reference.recordUid,
        recordOwnerUserId: session.userId,
        level: extensionLevel,
        sourceKind: 'record_extension',
        senderDisplayName: senderProfile.displayName,
        ...(senderProfile.avatarRef === '' ? {} : { senderAvatarUrl: senderProfile.avatarRef }),
        title: '',
        textContent: normalizedText,
        textFormat: options.textFormat ?? 'plain',
        sendAtMillis,
        templateKind: assets.length === 0 ? 1 : 2,
        displayKind: 0,
        officialMark: 0,
        mediaItems: assets.map(asset => ({ fileKind: asset.fileKind, fileName: asset.fileName, size: asset.size })),
      }, assets, session, options.signal)
      return {
        ...(recordResult.thoughtReply ? { thoughtReply: recordResult.thoughtReply } : {}),
 recordUid: recordResult.recordUid,
        parentRecordUid: reference.recordUid,
        status: recordResult.status,
        localState: recordResult.localState,
        ...(recordResult.error === undefined ? {} : { error: recordResult.error }),
        extension,
      }
    }
    const existingContext = await this.loadMessageCopyLinkPublicExtensions(
      [reference.recordUid], session, options.signal, { strict: true },
    )
    const existingExtension = existingContext?.extensions.find(extension => extension.recordUid === normalizedUid)
    if (existingExtension !== undefined) {
      return {
        recordUid: normalizedUid,
        parentRecordUid: reference.recordUid,
        status: 1,
        localState: 'synced',
        extension: existingExtension,
      }
    }
    const profileSnapshot = await this.profile.refreshProfile()
    const profile = profileSnapshot.profile
    if (profile === null) throw new ArkmePluginError('profile-unavailable', '无法读取当前 Arkme 账号资料', true)
    if (profile.contact.phoneMasked === undefined) {
      throw new ArkmePluginError('world-phone-binding-required', '请先在 Arkme 客户端绑定手机号，再延展快记', false)
    }
    const sendAtMillis = Date.now()
    let createdRecordUid = normalizedUid
    let createdRecordStatus = 0
    if (assets.length === 0) {
      const recordResult = await this.record.createTextForConversation(normalizedUid, normalizedText)
      if (recordResult.localState !== 'synced') {
        throw new ArkmePluginError(
          'source-message-extension-record-pending',
          recordResult.error ?? '延展已保存到待重试队列，请稍后重试',
          true,
        )
      }
      createdRecordUid = recordResult.recordUid.trim() || normalizedUid
      createdRecordStatus = recordResult.status
    } else {
      const recordResult = await this.record.createFileAssetsForConversation(normalizedUid, normalizedText, assets)
      createdRecordUid = recordResult.recordUid.trim() || normalizedUid
      createdRecordStatus = recordResult.status
    }
    const body = {
      record_uid: createdRecordUid,
      content: normalizedText,
      text_content: normalizedText,
      tags: messageCopyLinkWorldTags(normalizedText),
      original_topic_id: 0,
      created_at: sendAtMillis,
      nick_name: profile.nickname || profile.displayName,
      avatar: currentProfileRecordSnapshot(profile)?.avatar ?? '',
      template_kind: assets.length === 0 ? 1 : 2,
      parent_record_uid: reference.recordUid,
 ...(options.thoughtReplyRef ? { thought_reply_ref: options.thoughtReplyRef } : {}),
 ...(options.privateThoughtReplyRef ? { private_thought_reply_ref: options.privateThoughtReplyRef } : {}),
      ...(assets.length === 0 ? {} : {
        file_assets: assets.map((asset, index) => ({
          file_asset_uid: asset.fileAssetUid,
          media_type: asset.fileKind === 1 ? 'image' : asset.fileKind === 2 ? 'voice' : asset.fileKind === 3 ? 'video' : 'file',
          file_kind: asset.fileKind,
          sort_order: index,
        })),
      }),
    }
    let data: Record<string, unknown>
    try {
      data = await this.runtime.authenticatedWorldPost<Record<string, unknown>>(
        assets.length === 0 ? '/api/v1/public-record/publish' : '/api/v1/public-record/publish-with-file-assets',
        body,
        session,
        options.signal,
      )
    } catch (publishError) {
      let reconciledContext: ArkmeMessageCopyLinkRecordContext | undefined
      try {
        reconciledContext = await this.loadMessageCopyLinkPublicExtensions(
          [reference.recordUid], session, options.signal, { strict: true },
        )
      } catch (reconcileError) {
        throw new ArkmePluginError(
          'source-message-extension-publish-outcome-unknown',
          '延展发布结果未知，请稍后重试；系统会使用同一记录继续确认',
          true,
          409,
          { cause: reconcileError },
        )
      }
      const reconciledExtension = reconciledContext?.extensions.find(extension => extension.recordUid === normalizedUid)
      if (reconciledExtension === undefined) throw publishError
      this.source.invalidateSourceListCache(session.userId, 'send_to_self')
      this.realtime.emitChatClientEvent({
        type: 'projection-invalidated',
        revision: this.realtime.nextChatClientRevision(),
        projection: 'record',
      })
      return {
        recordUid: normalizedUid,
        parentRecordUid: reference.recordUid,
        status: 1,
        localState: 'synced',
        extension: reconciledExtension,
      }
    }
    const publishedRecordUid = stringValue(data.record_uid).trim() || createdRecordUid
    const senderDisplayName = profile.nickname.trim() || profile.displayName.trim() || '我'
    const senderAvatarUrl = profile.avatarRef.trim()
    this.source.invalidateSourceListCache(session.userId, 'send_to_self')
    this.realtime.emitChatClientEvent({
      type: 'projection-invalidated',
      revision: this.realtime.nextChatClientRevision(),
      projection: 'record',
    })
    const extension = await this.hydrateUploadedExtension({
      recordUid: publishedRecordUid,
      level: 2,
      sourceKind: 'record_extension',
      senderDisplayName,
      ...(senderAvatarUrl === '' ? {} : { senderAvatarUrl }),
      title: '',
      textContent: normalizedText,
        textFormat: options.textFormat ?? 'plain',
      sendAtMillis,
      templateKind: assets.length === 0 ? 1 : 2,
      displayKind: 0,
      officialMark: 0,
      mediaItems: assets.map(asset => ({ fileKind: asset.fileKind, fileName: asset.fileName, size: asset.size })),
    }, assets, session, options.signal)
    return {
      recordUid: publishedRecordUid,
      parentRecordUid: reference.recordUid,
      status: numberValue(data.status ?? data.check_status ?? createdRecordStatus),
      localState: 'synced',
      extension,
    }
  }

  async extendMessageCopyLink(
      sid: string,
      itemIndex: number,
      textContent: string,
      recordUid: string,
      options: { signal?: AbortSignal } = {},
    ): Promise<ArkmeMessageCopyLinkExtendResult> {
      const normalizedSid = sid.trim()
      const normalizedIndex = Math.trunc(itemIndex)
      const normalizedUid = recordUid.trim()
      const normalizedText = textContent.trim()
      if (!/^[0-9A-Za-z]{16}$/.test(normalizedSid) || normalizedIndex < 0 || normalizedIndex >= MAX_MESSAGE_COPY_LINK_ITEMS) {
        throw new ArkmePluginError('message-copy-link-unavailable', '链接暂不可用', false, 404)
      }
      if (!RECORD_UID_PATTERN.test(normalizedUid)) {
        throw new ArkmePluginError('record-uid-invalid', '写入标识无效，请重试', false)
      }
      if (normalizedText === '') throw new ArkmePluginError('record-text-empty', '请输入延展内容', false)
      if (normalizedText.length > this.runtime.config.maxTextLength) {
        throw new ArkmePluginError(
          'record-text-too-long',
          `内容不能超过 ${this.runtime.config.maxTextLength} 个字符`,
          false,
        )
      }
      const session = await this.runtime.requireSession()
      const detail = await this.resolveMessageCopyLink(normalizedSid, options)
      const item = detail.items[normalizedIndex]
      const anchor = detail.accessMode === 'normal' ? detail.sourceAnchors?.[normalizedIndex] : undefined
      const parentRecordUid = item === undefined
        ? ''
        : messageCopyLinkRecordUidCandidates([item], anchor === undefined ? [] : [anchor])[0] ?? ''
      if (item === undefined || parentRecordUid === '') {
        throw new ArkmePluginError('message-copy-link-extension-unavailable', '链接暂不可延展', false, 409)
      }
      const profileSnapshot = await this.profile.refreshProfile()
      const profile = profileSnapshot.profile
      if (profile === null) throw new ArkmePluginError('profile-unavailable', '无法读取当前 Arkme 账号资料', true)
      if (profile.contact.phoneMasked === undefined) {
        throw new ArkmePluginError('world-phone-binding-required', '请先在 Arkme 客户端绑定手机号，再延展快记', false)
      }
      const sendAtMillis = Date.now()
      const recordResult = await this.record.createTextForConversation(normalizedUid, normalizedText)
      if (recordResult.localState !== 'synced') {
        throw new ArkmePluginError(
          'message-copy-link-extension-record-pending',
          recordResult.error ?? '延展已保存到待重试队列，请稍后重试',
          true,
        )
      }
      const createdRecordUid = recordResult.recordUid.trim() || normalizedUid
      const data = await this.runtime.authenticatedWorldPost<Record<string, unknown>>(
        '/api/v1/public-record/publish',
        {
          record_uid: createdRecordUid,
          content: normalizedText,
          text_content: normalizedText,
          tags: messageCopyLinkWorldTags(normalizedText),
          original_topic_id: 0,
          created_at: sendAtMillis,
          nick_name: profile.nickname || profile.displayName,
          avatar: currentProfileRecordSnapshot(profile)?.avatar ?? '',
          template_kind: 1,
          parent_record_uid: parentRecordUid,
        },
        session,
        options.signal,
      )
      const publishedRecordUid = stringValue(data.record_uid).trim() || createdRecordUid
      const senderDisplayName = profile.nickname.trim() || profile.displayName.trim() || '我'
      const senderAvatarUrl = profile.avatarRef.trim()
      await this.realtime.invalidateRecordProjection({ contentOnly: true })
      return {
        sid: detail.sid,
        recordUid: publishedRecordUid,
        parentRecordUid,
        status: numberValue(data.status ?? data.check_status ?? recordResult.status),
        localState: 'synced',
        extension: {
          recordUid: publishedRecordUid,
          level: 2,
          sourceKind: 'record_extension',
          senderDisplayName,
          ...(senderAvatarUrl === '' ? {} : { senderAvatarUrl }),
          title: '',
          textContent: normalizedText,
          sendAtMillis,
          templateKind: 1,
          displayKind: 0,
          officialMark: 0,
          mediaItems: [],
        },
      }
    }

  async forwardSourceMessages(
      sourceRef: string,
      actionRefs: readonly string[],
      options: { representation?:TeamRepresentationSelection; speakAsPersonal?: boolean; targetSourceRef?: string; targetConversationRef?: string; recordUid?: string; relationUid?: string; commentText?: string; expectedUserId?: number; sendAtMillis?: number; signal?: AbortSignal } = {},
    ): Promise<ArkmeSourceSendResult> {
    requireFrozenTeamSendTime(options)
      const session = await this.runtime.requireSession()
      if (options.expectedUserId !== undefined && options.expectedUserId !== session.userId) throw new ArkmePluginError('file-account-changed', '账号已切换', false, 403)
      if (options.sendAtMillis !== undefined && (!Number.isSafeInteger(options.sendAtMillis) || options.sendAtMillis <= 0)) throw new ArkmePluginError('message-actions-time-invalid', '发送时间无效', false)
      const source = await this.source.openSourceRef(sourceRef, session.userId)
      if (options.targetConversationRef !== undefined) {
        if (!options.targetConversationRef.trim() || options.targetSourceRef !== undefined || options.representation !== undefined || !this.forwardToTeam) throw new ArkmePluginError('message-actions-target-invalid', '转发目标无效，请重新选择', false, 400)
        const references = this.forwardReferencesOrderedForCommand(await this.openMessageActionRefs(actionRefs, session.userId, source))
        if (!references.length || references.length > 100) throw new ArkmePluginError('message-actions-selection-invalid', '请选择 1 至 100 条消息', false)
        this.validateForwardReferences(references)
        return this.forwardToTeam({ targetConversationRef: options.targetConversationRef, expectedUserId: session.userId,
          requestId: options.recordUid?.trim() ?? '', sendAtMillis: options.sendAtMillis ?? 0,
          ...(options.commentText ? { commentText: options.commentText } : {}),
          sources: references.map(reference => ({ record_uid: reference.recordUid,
            ...(reference.sourceKind === 'record' ? { record_owner_user_id: session.userId } : {}),
            ...(reference.sourceKind === 'chat_relation' ? { chat_session_uid: reference.chatSessionUid, relation_uid: reference.relationUid, ...(source.groupDelegation?{access_ref:source.groupDelegation.accessRef}:{}) } : {}),
          })),
        }, options.signal)
      }
      const targetSourceRef = options.targetSourceRef?.trim() || sourceRef
      const targetSource = targetSourceRef === sourceRef ? source : await this.source.openSourceRef(targetSourceRef, session.userId)
      if(options.representation&&targetSource.kind!=='group_chat')throw new ArkmePluginError('team-identity-target-invalid','团队身份仅用于普通群',false,409)
      const commentText = options.commentText?.trim() ?? ''
      if (commentText.length > this.runtime.config.maxTextLength) {
        throw new ArkmePluginError('source-text-invalid', '发送内容超过长度限制', false)
      }
      if (targetSource.kind !== 'private_chat' && targetSource.kind !== 'group_chat'
        && targetSource.kind !== 'send_to_self' && targetSource.kind !== 'default_category' && targetSource.kind !== 'topic') {
        throw new ArkmePluginError('message-actions-source-invalid', '当前数据源暂不支持转发', false, 409)
      }
      const references = this.forwardReferencesOrderedForCommand(await this.openMessageActionRefs(actionRefs, session.userId, source))
      if (references.length === 0 || references.length > 100) {
        throw new ArkmePluginError('message-actions-selection-invalid', '请选择 1 至 100 条消息', false)
      }
      this.validateForwardReferences(references)
      const recordUid = options.recordUid?.trim() || randomUUID()
      const appendCommentWarning = async (sent: ArkmeSourceSendResult): Promise<ArkmeSourceSendResult> => {
        if (commentText === '') return sent
        try {
          const hex = createHash('sha256').update(`dsh-arkme:forward-comment:${recordUid}`).digest('hex')
          const commentRecordUid = `${hex.slice(0, 8)}-${hex.slice(8, 12)}-8${hex.slice(13, 16)}-a${hex.slice(17, 20)}-${hex.slice(20, 32)}`
          await this.sendSourceText(targetSourceRef, commentText, {
            recordUid: commentRecordUid,
            expectedUserId: session.userId,
            ...(options.signal === undefined ? {} : { signal: options.signal }),
          })
          return sent
        } catch {
          return { ...sent, warningText: '转发已完成，附言发送失败' }
        }
      }
      if (targetSource.kind === 'private_chat' || targetSource.kind === 'group_chat') {
        const sendAtMillis = options.sendAtMillis ?? Date.now()
        const clientRequestId = this.forwardClientRequestId(targetSource.ownerRef, references, sendAtMillis)
        const hasChatRecordSources = references.some(reference => reference.sourceKind === 'chat_relation')
        const sourceRecordUids = hasChatRecordSources
          ? []
          : references.map(reference => reference.recordUid).filter(recordUid => recordUid.trim() !== '')
        const data = await this.sourceMessageCreation<Record<string, unknown>>(targetSource,
          '/api/v1/chats/records/forward',
          {
            chat_session_uid: targetSource.ownerRef,
            ...(options.representation?{representation:await new GroupRepresentationCodec(this.runtime).selection(options.representation,session.userId)}:{}),
            client_request_id: clientRequestId,
            ...(sourceRecordUids.length === 0 ? {} : { source_record_uids: sourceRecordUids }),
            source_items: references.map(reference => this.forwardSourceItemBody(reference,source.groupDelegation?.accessRef)),
            ...(commentText === '' ? {} : { comment_text: commentText }),
            send_at: sendAtMillis,
          },
          session,
          options.signal,
          options.speakAsPersonal === true ? { speakAsPersonal: true } : undefined,
        )
        const sequence = numberValue(data.seq ?? data.sequence)
        if (!targetSource.groupDelegation) this.realtime.scheduleChatSessionProjection(targetSource.ownerRef, sequence)
        const representation = await new GroupRepresentationCodec(this.runtime).snapshot(data.representation,session.userId)
        const auditStatus = data.audit_status === undefined || data.audit_status === null ? undefined : numberValue(data.audit_status)
        return {
          ...(representation === undefined ? {} : { representation }),
          sourceRef: targetSourceRef,
          itemUid: stringValue(data.record_uid).trim() || recordUid,
          status: 1,
          ...(auditStatus === undefined ? {} : { auditStatus }),
          ...(sequence > 0 ? { sequence } : {}),
          localState: 'synced',
        }
      }
      const containsArticle = references.some(reference => reference.displayKind === 1 || reference.templateKind === 8)
      if (containsArticle) {
        let capability: Record<string, unknown>
        try { capability = await this.runtime.authenticatedPost<Record<string, unknown>>('/api/v1/records/forward/capability', {}, session, options.signal, { lane: 'interactive-read', bypassCache: true }) }
        catch (error) {
          if (error instanceof ArkmePluginError && [404,501].includes(error.upstreamStatus ?? error.httpStatus)) throw new ArkmePluginError('article-forward-unavailable', '服务端暂不支持保留完整长文副本，请升级后重试', false, 501)
          throw error
        }
        if (references.length > Math.min(20, numberValue(capability.max_items) || 20)) throw new ArkmePluginError('article-forward-selection-invalid', '一次最多转发 20 条含长文的消息', false, 400)
        if (capability.protocol_version !== 1 || capability.nested_display_kind !== true || capability.article_snapshot !== true) {
          throw new ArkmePluginError('article-forward-unavailable', '服务端暂不支持保留完整长文副本，请升级后重试', false, 501)
        }
      }
      const data = await this.record.createPersonalRecord<Record<string, unknown>>(
        targetSource.kind === 'topic' ? `/api/v1/topics/records/${containsArticle ? 'article-forward' : 'source-forward'}/create` : `/api/v1/records/${containsArticle ? 'article-forward' : 'source-forward'}/create`, {
          record_uid: recordUid,
          ...(targetSource.kind === 'topic' ? { topic_uid: targetSource.ownerRef } : {}),
          send_at: options.sendAtMillis ?? Date.now(),
          sources: references.map(reference => ({ record_uid: reference.recordUid,
            ...(reference.sourceKind==='record' ? {record_owner_user_id:session.userId} : {}),
            ...(reference.sourceKind === 'chat_relation' ? { chat_session_uid: reference.chatSessionUid, relation_uid: reference.relationUid, ...(source.groupDelegation ? {access_ref: source.groupDelegation.accessRef} : {}) } : {}),
          })),
        }, session, options.signal,
      )
      if (data.accepted !== true || data.record_uid !== recordUid) throw new ArkmePluginError('message-forward-outcome-unknown', '转发结果待确认，请用同一请求重试', true, 502)
      try { await this.realtime.invalidateRecordProjection({ contentOnly: true }) } catch { /* Accepted write remains successful if local refresh fails. */ }
      return await appendCommentWarning({ sourceRef: targetSourceRef, itemUid: recordUid, status: numberValue(data.status), localState: 'synced' })
    }
  /** Selected prose is already final: no whole-message polish or quote-derived mentions. */
  async sendSourceExcerpt(sourceRef:string,text:string,excerpt:RecordExcerpt,options:{recordUid:string;relationUid?:string;sendAtMillis?:number;expectedUserId:number;signal?:AbortSignal}):Promise<ArkmeSourceSendResult> {
    const session=await this.runtime.requireSession()
    if(session.userId!==options.expectedUserId)throw new ArkmePluginError('selected-text-account-changed','账号已变化',false,409)
    const target=await this.source.openSourceRef(sourceRef,session.userId)
    options.signal?.throwIfAborted()
    const own=text.slice(excerpt.note_start)
    const tags=arkmeHashTagContentPayload(own)
    const payload={payload_kind:1,schema_version:1,text_state:1,text_format:'plain',...(tags??{}),...(tags?.hash_tags?{hash_tags:(tags.hash_tags as {start_index:number}[]).map(t=>({...t,start_index:t.start_index+excerpt.note_start}))}:{}),excerpt}
    if(target.kind==='send_to_self'||target.kind==='default_category') {
      const result=await this.record.createTextForConversation(options.recordUid,text,{expectedUserId:session.userId,excerpt,...(options.signal?{signal:options.signal}:{}),...(options.sendAtMillis===undefined?{}:{sendAtMillis:options.sendAtMillis})})
      if(result.localState==='synced') {
        try { await this.realtime.invalidateRecordProjection({contentOnly:true}) } catch { /* Accepted owner truth survives a local refresh failure. */ }
      }
      return {
        sourceRef,
        itemUid:result.recordUid,
        status:result.status,
        ...(result.sendAtMillis===undefined?{}:{sendAtMillis:result.sendAtMillis}),
        ...(result.recordVersion===undefined?{}:{recordVersion:result.recordVersion}),
        ...(result.contentSuperseded?{contentSuperseded:true as const}:{}),
        localState:result.localState,
      }
    }
    if(target.kind==='topic') {
      const senderSnapshot=await this.profile.recordSenderSnapshot?.(session)
      options.signal?.throwIfAborted()
      return await this.sendPersonalRecordCreate(session, sourceRef, target, {
        recordUid: options.recordUid,
        createPath: '/api/v1/topics/records/create',
        buildBody: sendAt => ({
          topic_uid: target.ownerRef,
          record_uid: options.recordUid,
          template_kind: 1,
          title: '',
          text_content: text,
          content_payload: payload,
          ...(senderSnapshot ? { sender_snapshot: senderSnapshot } : {}),
          send_at: sendAt,
        }),
        ...(options.sendAtMillis === undefined ? {} : { initialSendAtMillis: options.sendAtMillis }),
        canReconcileCreateRejection: false,
        title: '',
        textContent: text,
        tagText: own,
        tagStartOffset: excerpt.note_start,
        textFormat: 'plain',
        templateKind: 1,
        displayKind: 0,
        attachConfirmedReferences: false,
        swallowInvalidateError: true,
        ...(options.signal === undefined ? {} : { signal: options.signal }),
      })
    }
    if(target.kind!=='private_chat'&&target.kind!=='group_chat')throw new ArkmePluginError('selected-text-target-invalid','此目标不支持摘录',false,400)
    return this.sendChatSourceTextRaw(sourceRef,target.ownerRef,text,options.recordUid,options.relationUid??randomUUID(),session,undefined,payload,options.signal,options.sendAtMillis===undefined?{}:{sendAtMillis:options.sendAtMillis})
  }

  async sendSourceText(
      sourceRef: string,
      textContent: string,
      options: {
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
      } = {},
    ): Promise<ArkmeSourceSendResult> {
    requireFrozenTeamSendTime(options)
      if (options.textFormat !== undefined && options.textFormat !== 'plain' && options.textFormat !== 'markdown') {
        throw new ArkmePluginError('text-format-invalid', '正文格式无效', false, 400)
      }
      if (options.textFormat === 'markdown' && this.runtime.config.markdownQuickNotesEnabled !== true) {
        throw new ArkmePluginError('markdown-send-disabled', 'Markdown 发送尚未开放，请稍后重试', false, 403)
      }
      const session = await this.runtime.requireSession()
      if (options.expectedUserId !== undefined && options.expectedUserId !== session.userId) {
        throw new ArkmePluginError('file-account-changed', '账号已切换，本次发送已取消', false, 409)
      }
      const source = await this.source.openSourceRef(sourceRef, session.userId)
      if(options.representation!==undefined&&source.kind!=='group_chat')throw new ArkmePluginError('team-identity-target-invalid','团队身份仅用于普通群',false,409)
      if(options.excerpt){
        if (options.textFormat === 'markdown') throw new ArkmePluginError('self-note-invalid', '摘录暂不支持 Markdown 格式', false, 400)
        return this.sendSourceExcerpt(sourceRef,textContent,options.excerpt,{recordUid:options.recordUid??randomUUID(),expectedUserId:session.userId,...(options.relationUid?{relationUid:options.relationUid}:{}),...(options.signal?{signal:options.signal}:{})})
      }
      const textFormat = options.textFormat === 'markdown' ? 'markdown' as const : undefined
      const text = textFormat === 'markdown' ? textContent : textContent.trim()
      if (text.trim() === '' || text.length > this.runtime.config.maxTextLength) {
        throw new ArkmePluginError('source-text-invalid', '发送内容为空或超过长度限制', false)
      }
      const recordUid = options.recordUid?.trim() || randomUUID()
      const hashTagContentPayload = textFormat === 'markdown'
        ? arkmeRichContentPayload({ textFormat: 'markdown' }, text)
        : arkmeHashTagContentPayload(text)
      if (source.kind === 'send_to_self' || source.kind === 'default_category') {
        const sendAtMillis = Date.now()
        const result = await this.record.createTextForConversation(recordUid, text, {
          expectedUserId: session.userId,
          ...(textFormat === undefined ? {} : { textFormat }),
          ...(options.excerpt?{excerpt:options.excerpt}:{}),
          ...(options.recordDurationMillis === undefined ? {} : { recordDurationMillis: options.recordDurationMillis }),
          ...(options.captureContext === undefined ? {} : { captureContext: options.captureContext }),
        })
        if (result.localState !== 'failed') await this.realtime.invalidateRecordProjection({ contentOnly: true })
        const confirmedSendAt = result.sendAtMillis ?? sendAtMillis
        return await this.withConfirmedSendReferences({
          sourceRef,
          itemUid: result.recordUid,
          status: result.status,
          ...(result.sendAtMillis === undefined ? {} : { sendAtMillis: result.sendAtMillis }),
          ...(result.recordVersion === undefined ? {} : { recordVersion: result.recordVersion }),
          ...(result.contentSuperseded ? { contentSuperseded: true as const } : {}),
          localState: result.localState,
          ...(result.error === undefined ? {} : { error: result.error }),
        }, session, {
          sourceKind: 'record',
          sourceOwnerRef: source.ownerRef,
          recordUid: result.recordUid,
          title: '',
          textContent: text,
          ...(textFormat === undefined ? {} : { textFormat }),
          sendAtMillis: confirmedSendAt,
          templateKind: 1,
          displayKind: 0,
        })
      }
      if (source.kind === 'topic') {
        const sendAtMillis = Date.now()
        const senderSnapshot = await this.profile.recordSenderSnapshot?.(session)
        const captureContext = options.captureContext === undefined
          ? undefined
          : arkmeRecordCaptureContextPayload(options.captureContext)
        return await this.sendPersonalRecordCreate(session, sourceRef, source, {
          recordUid,
          createPath: '/api/v1/topics/records/create',
          buildBody: sendAt => ({
            topic_uid: source.ownerRef, record_uid: recordUid, template_kind: 1, title: '', text_content: text,
            ...(senderSnapshot === undefined ? {} : { sender_snapshot: senderSnapshot }),
            ...(Math.max(0, Math.trunc(options.recordDurationMillis ?? 0)) === 0
              ? {}
              : { record_duration_millis: Math.max(0, Math.trunc(options.recordDurationMillis ?? 0)) }),
            ...(captureContext === undefined || Object.keys(captureContext).length === 0
              ? {}
              : { capture_context: captureContext }),
            ...(hashTagContentPayload === undefined ? {} : { content_payload: hashTagContentPayload }),
            send_at: sendAt,
          }),
          initialSendAtMillis: sendAtMillis,
          canReconcileCreateRejection: false,
          title: '',
          textContent: text,
          textFormat: textFormat ?? 'plain',
          templateKind: 1,
          displayKind: 0,
          ...(options.signal === undefined ? {} : { signal: options.signal }),
        })
      }
      const relationUid = options.relationUid?.trim() || randomUUID()
      const agentAuthored = isAgentAuthoredChatSend(options)
      let sent: ArkmeSourceSendResult
      if (source.kind === 'group_chat') {
        if ((options.botRefs?.length ?? 0) > 0
          && ((options.humanMentions?.length ?? 0) > 0 || (options.botMentions?.length ?? 0) > 0 || (options.teamMentions?.length ?? 0)>0)) {
          throw new ArkmePluginError('mention-kind-conflict', 'bot_refs 不能和结构化 mention 同时使用', false)
        }
        if (options.botRefs !== undefined && options.botRefs.length > 0) {
          sent = await this.groupBotMentionSend(
            sourceRef, source, text, options.botRefs, recordUid, relationUid, session, options.signal,
            {
              ...options,
              agentAuthored,
              ...(textFormat === undefined ? {} : { textFormat }),
              ...(options.recordDurationMillis === undefined ? {} : { recordDurationMillis: options.recordDurationMillis }),
              ...(options.captureContext === undefined ? {} : { captureContext: options.captureContext }),
            },
          )
        } else if ((options.humanMentions?.length ?? 0) > 0 || (options.botMentions?.length ?? 0) > 0 || (options.teamMentions?.length ?? 0)>0) {
          const contentPayload = await this.mentionContentPayload(
            source, textContent, text, options.humanMentions ?? [], options.botMentions ?? [], session, options.signal, textFormat ?? 'plain', options.teamMentions,
          ).catch(error => {
            throw withNotWrittenOutcome(error)
          })
          sent = await this.sendChatSourceTextRaw(
            sourceRef, source.ownerRef, text, recordUid, relationUid, session, undefined, contentPayload,
            options.signal, {
              ...options,
              agentAuthored,
              ...(textFormat === undefined ? {} : { textFormat }),
              ...(options.recordDurationMillis === undefined ? {} : { recordDurationMillis: options.recordDurationMillis }),
              ...(options.captureContext === undefined ? {} : { captureContext: options.captureContext }),
            },
          )
        } else {
          sent = await this.aiPolish.sendGroupSourceTextWithAiPolish(
            sourceRef,
            source.ownerRef,
            text,
            recordUid,
            relationUid,
            session,
            {
              ...options,
              agentAuthored,
              ...(textFormat === undefined ? {} : { textFormat }),
              ...(options.recordDurationMillis === undefined ? {} : { recordDurationMillis: options.recordDurationMillis }),
              ...(options.captureContext === undefined ? {} : { captureContext: options.captureContext }),
              ...(hashTagContentPayload === undefined ? {} : { contentPayload: hashTagContentPayload }),
              ...(options.signal === undefined ? {} : { signal: options.signal }),
            },
          )
        }
      } else if ((options.humanMentions?.length ?? 0) > 0 || (options.teamMentions?.length??0)>0) {
        throw new ArkmePluginError('mention-group-required', '真人 mention 只能发送到群聊', false)
      } else if ((options.botRefs?.length ?? 0) > 0) {
        throw new ArkmePluginError('mention-group-required', 'bot_refs 只能发送到群聊', false)
      } else if ((options.botMentions?.length ?? 0) > 0 || (options.teamMentions?.length ?? 0)>0) {
        const contentPayload = await this.mentionContentPayload(
          source, textContent, text, [], options.botMentions ?? [], session, options.signal, textFormat ?? 'plain',
        ).catch(error => {
          throw withNotWrittenOutcome(error)
        })
        sent = await this.sendChatSourceTextRaw(
          sourceRef, source.ownerRef, text, recordUid, relationUid, session, undefined, contentPayload, options.signal,
          {
            agentAuthored,
            ...(textFormat === undefined ? {} : { textFormat }),
            ...(options.recordDurationMillis === undefined ? {} : { recordDurationMillis: options.recordDurationMillis }),
            ...(options.captureContext === undefined ? {} : { captureContext: options.captureContext }),
          },
        )
      } else {
        sent = await this.sendChatSourceTextRaw(
          sourceRef, source.ownerRef, text, recordUid, relationUid, session, undefined, hashTagContentPayload, options.signal,
          {
            agentAuthored,
            ...(textFormat === undefined ? {} : { textFormat }),
            ...(options.recordDurationMillis === undefined ? {} : { recordDurationMillis: options.recordDurationMillis }),
            ...(options.captureContext === undefined ? {} : { captureContext: options.captureContext }),
          },
        )
      }
      if (agentAuthored && sent.localState === 'synced') void this.arko.agentSourceDisplayName(session)
      return sent
    }
  private async mentionContentPayload(
    source: ArkmeSourceRefPayload,
    rawText: string,
    normalizedText: string,
    humanInputs: readonly ArkmeHumanMentionInput[],
    botInputs: readonly ArkmeBotMentionInput[],
    session: ArkmeSessionCredentials,
    signal?: AbortSignal,
    textFormat: 'plain' | 'markdown' = 'plain',
    teamInputs:readonly ArkmeTeamMentionInput[]=[],
  ): Promise<Record<string, unknown>> {
    const mentions = await this.resolveMentions(source, rawText, normalizedText, humanInputs, botInputs, session, signal, textFormat,teamInputs)
    const hashTags = textFormat === 'markdown'
      ? arkmeMarkdownHashTagRanges(normalizedText).map(tag => ({ tag: tag.tag, start_index: tag.startIndex, length: tag.length }))
      : arkmeHashTagPayload(normalizedText)
    return {
      payload_kind: 1,
      schema_version: 1,
      text_state: 1,
      ...(textFormat === 'markdown' ? { text_format: 'markdown' } : {}),
      ...(hashTags.length === 0 ? {} : { hash_tags: hashTags }),
      mention_metadata: encodeMentionMetadata(normalizedText, mentions),
    }
  }

  async resolveMentions(
    source: ArkmeSourceRefPayload,
    rawText: string,
    normalizedText: string,
    humanInputs: readonly ArkmeHumanMentionInput[],
    botInputs: readonly ArkmeBotMentionInput[],
    session: ArkmeSessionCredentials,
    signal?: AbortSignal,
    textFormat: 'plain' | 'markdown' = 'plain',
    teamInputs:readonly ArkmeTeamMentionInput[]=[],
  ): Promise<ResolvedMentions> {
    if (humanInputs.length > 50) throw new ArkmePluginError('human-mention-invalid', '单条消息 mention 数量过多', false)
    if (botInputs.length > 50) throw new ArkmePluginError('bot-mention-invalid', '单条消息 Bot mention 数量过多', false)
    const [mentions, botMentions,teamMentions] = await Promise.all([
      this.humanMentionMetadata(source, rawText, normalizedText, humanInputs, session, signal, textFormat),
      this.botMentionMetadata(source, rawText, normalizedText, botInputs, session, signal, textFormat),
      this.teamMentionMetadata(source,rawText,normalizedText,teamInputs,session,signal,textFormat),
    ])
    const orderedRanges = [
      ...teamMentions.map(m=>({startIndex:m.start_index,length:m.length})),
      ...mentions.map(mention => ({ startIndex: mention.start_index, length: mention.length })),
      ...botMentions.map(mention => ({ startIndex: mention.start_index, length: mention.length })),
    ].sort((left, right) => left.startIndex - right.startIndex)
    if (textFormat === 'markdown') {
      const textRanges = arkmeMarkdownTextRanges(normalizedText)
      if (orderedRanges.some(range => !textRanges.some(text => range.startIndex >= text.start && range.startIndex + range.length <= text.end))) {
        throw new ArkmePluginError('mention-markdown-range-invalid', '代码或链接地址不能触发提醒', false)
      }
    }
    for (let index = 1; index < orderedRanges.length; index += 1) {
      const previous = orderedRanges[index - 1]!
      const current = orderedRanges[index]!
      if (previous.startIndex + previous.length > current.startIndex) {
        throw new ArkmePluginError('mention-overlap', 'Mention 文本区间重叠', false)
      }
    }
    return { humans: mentions, bots: botMentions,...(teamMentions.length?{teams:teamMentions}:{}) }
  }

  private async teamMentionMetadata(source:ArkmeSourceRefPayload,rawText:string,text:string,inputs:readonly ArkmeTeamMentionInput[],session:ArkmeSessionCredentials,signal?:AbortSignal,textFormat:'plain'|'markdown'='plain') {
    if(!inputs.length)return []
    if(source.kind!=='group_chat'||inputs.length>50)throw new ArkmePluginError('team-mention-invalid','团队 @ 只能在群聊中使用，单条最多 50 个',false,400)
    const codec=new GroupTeamMentionCodec(this.runtime)
    const resolved=await Promise.all(inputs.map(async input=>({input,target:await codec.open(source,input.teamMentionRef)})))
    const current=new Map<string,Record<string,unknown>>()
    const wanted=new Set(resolved.map(r=>r.target.teamId)),seen=new Set<string>()
    let after=''
    while(wanted.size) {
      const page=await this.sourceChatPost<Record<string,unknown>>(source,'/api/v1/chats/team-group/participants',{chat_session_uid:source.ownerRef,after_team_id:after,limit:100},session,signal,{bypassCache:true,lane:'interactive-read'})
      for(const raw of listValue(page.items)) {const row=objectValue(raw),id=stringValue(row.team_id);if(wanted.has(id)){current.set(id,row);wanted.delete(id)}}
      if(page.has_more!==true)break
      const next=stringValue(page.next_team_id)
      if(!next||seen.has(next))throw new ArkmePluginError('team-mention-pagination-invalid','群团队列表暂不可用，请重试',true,502)
      seen.add(next);after=next
    }
    const leading=textFormat==='markdown'?0:rawText.length-rawText.trimStart().length
    return resolved.map(({input,target})=>{
      const row=current.get(target.teamId),start=input.startIndex-leading,length=input.length
      const span=text.slice(start,start+length),visible=textFormat==='markdown'?arkmeMarkdownPlainText(span):span
      if(!row||row.membership_uid!==target.membershipUid||row.revision!==target.revision||!Number.isSafeInteger(start)||!Number.isSafeInteger(length)||start<0||length<2||start+length>text.length||visible!==`@${target.name}`)throw new ArkmePluginError('team-mention-stale','被 @ 团队或文本已变化，请重新选择；内容已保留',false,409)
      return {team_id:target.teamId,display_name_snapshot:target.name,start_index:start,length}
    }).sort((a,b)=>a.start_index-b.start_index)
  }

  private async humanMentionMetadata(
    source: ArkmeSourceRefPayload,
    rawText: string,
    normalizedText: string,
    inputs: readonly ArkmeHumanMentionInput[],
    session: ArkmeSessionCredentials,
    signal?: AbortSignal,
    textFormat: 'plain' | 'markdown' = 'plain',
  ): Promise<Array<{ user_id: number; display_name_snapshot: string; start_index: number; length: number }>> {
    const leadingTrim = textFormat === 'markdown' ? 0 : rawText.length - rawText.trimStart().length
    const requiresMemberDirectory = inputs.some(input => input.all !== true)
    const rawMembers = requiresMemberDirectory
      ? await this.rawChatMembers(source, true, session, signal)
      : []
    const membersByUserId = new Map(rawMembers.map(item => [Math.trunc(numberValue(item.user_id)), item]))
    const mentions: Array<{ user_id: number; display_name_snapshot: string; start_index: number; length: number }> = []
    for (const input of [...inputs].sort((left, right) => left.startIndex - right.startIndex)) {
      const rawInput = input as unknown as Record<string, unknown>
      const mentionRef = input.mentionRef?.trim() ?? ''
      const memberRef = stringValue(rawInput.memberRef).trim()
      const startIndex = Math.trunc(input.startIndex) - leadingTrim
      const length = Math.trunc(input.length)
      if (startIndex < 0 || length < 2
        || startIndex + length > normalizedText.length) {
        throw new ArkmePluginError('human-mention-invalid', '真人 mention 引用或文本区间无效', false)
      }
      const sourceSpan = normalizedText.slice(startIndex, startIndex + length)
      const visible = textFormat === 'markdown' ? arkmeMarkdownPlainText(sourceSpan) : sourceSpan
      const displayName = visible.startsWith('@') ? visible.slice(1) : ''
      let userId: number
      if (input.all === true) {
        if (mentionRef !== '' || memberRef !== '') {
          throw new ArkmePluginError('human-mention-invalid', '@所有人不能携带成员引用', false)
        }
        if (displayName !== '所有人') {
          throw new ArkmePluginError('human-mention-text-mismatch', '真人 mention 文本已变化，请重新选择成员', false, 409)
        }
        userId = 0
      } else {
        if (mentionRef === '' || memberRef !== '') {
          throw new ArkmePluginError('human-mention-invalid', '真人 mention 必须且只能携带 mention 引用', false)
        }
        const reference = await this.openChatHumanMentionRef(mentionRef, session.userId, source.ownerRef)
        const targetUserId = reference.targetUserId
        if (targetUserId === session.userId) {
          throw new ArkmePluginError('human-mention-self-invalid', '不能 @ 自己', false)
        }
        const rawMember = membersByUserId.get(targetUserId)
        if (rawMember === undefined) throw new ArkmePluginError('chat-member-ref-stale', '被 @ 成员已不在当前群聊', false, 409)
        if (displayName === '' || displayName !== reference.displayNameSnapshot) {
          throw new ArkmePluginError('human-mention-text-mismatch', '真人 mention 文本已变化，请重新选择成员', false, 409)
        }
        userId = targetUserId
      }
      const previous = mentions.at(-1)
      if (previous !== undefined && previous.start_index + previous.length > startIndex) {
        throw new ArkmePluginError('human-mention-overlap', '真人 mention 文本区间重叠', false)
      }
      mentions.push({
        user_id: userId,
        display_name_snapshot: displayName,
        start_index: startIndex,
        length,
      })
    }
    return mentions
  }

  private async botMentionMetadata(
    source: ArkmeSourceRefPayload,
    rawText: string,
    normalizedText: string,
    inputs: readonly ArkmeBotMentionInput[],
    session: ArkmeSessionCredentials,
    signal?: AbortSignal,
    textFormat: 'plain' | 'markdown' = 'plain',
  ): Promise<Array<{ bot_uid: string; display_name_snapshot: string; start_index: number; length: number }>> {
    if (inputs.length === 0) return []
    if (source.kind !== 'group_chat' && source.kind !== 'private_chat'
      && (!['send_to_self', 'default_category', 'topic'].includes(source.kind) || inputs.some(input => input.botRef.trim().toLowerCase() !== RESERVED_ASEN_BOT_UID))) {
      throw new ArkmePluginError('mention-chat-required', '当前会话仅支持 @阿森', false)
    }
    const leadingTrim = textFormat === 'markdown' ? 0 : rawText.length - rawText.trimStart().length
    const uniqueRefs = [...new Set(inputs.map(input => input.botRef.trim()))]
    if (uniqueRefs.some(ref => ref === '')) throw new ArkmePluginError('bot-mention-ref-invalid', 'Bot mention 引用为空', false)
    const requestedReservedAsen = uniqueRefs.some(ref => ref.toLowerCase() === RESERVED_ASEN_BOT_UID)
    const regularRefs = uniqueRefs.filter(ref => ref.toLowerCase() !== RESERVED_ASEN_BOT_UID)
    const references = await Promise.all(regularRefs.map(async ref => ({
      ref,
      value: await this.bot.openBotRef(ref, session.userId),
    })))
    const allowedByBotId = new Map<string, { bot_uid: string; display_name_snapshot: string }>()
    const reservedAsen = requestedReservedAsen
      ? { bot_uid: RESERVED_ASEN_BOT_UID, display_name_snapshot: RESERVED_ASEN_DISPLAY_NAME }
      : undefined
    if (source.kind === 'group_chat') {
      if (references.length > 0) {
        const groupBots = await this.bot.listMentionableGroupBots(source, session, signal)
        const requested = new Set(references.map(item => item.value.botId))
        for (const { botId, name } of groupBots) {
          if (!requested.has(botId)) continue
          allowedByBotId.set(botId, { bot_uid: botId, display_name_snapshot: name })
        }
      }
    } else {
      if (references.length > 0) {
        const bots = (await this.bot.listBots(signal === undefined ? {} : { signal })).items
        const botNameByRef = new Map(bots
          .filter(bot => bot.provider === 'openclaw')
          .map(bot => [bot.botRef, bot.name]))
        for (const reference of references) {
          if (reference.value.provider !== 'openclaw') {
            throw new ArkmePluginError('bot-provider-mismatch', '只有 OpenClaw Bot 可以被 mention', false, 400)
          }
          const name = botNameByRef.get(reference.ref)
          if (name === undefined || name.trim() === '') {
            throw new ArkmePluginError('bot-mention-not-available', '所选 Bot 当前不可 mention', false, 409)
          }
          allowedByBotId.set(reference.value.botId, { bot_uid: reference.value.botId, display_name_snapshot: name.trim() })
        }
      }
    }
    const refToBotId = new Map(references.map(item => [item.ref, item.value.botId]))
    return [...inputs].sort((left, right) => left.startIndex - right.startIndex).map(input => {
      const botRef = input.botRef.trim()
      const isReservedAsen = botRef.toLowerCase() === RESERVED_ASEN_BOT_UID
      const botId = isReservedAsen ? undefined : refToBotId.get(botRef)
      const bot = isReservedAsen ? reservedAsen : botId === undefined ? undefined : allowedByBotId.get(botId)
      if (bot === undefined) throw new ArkmePluginError('bot-mention-not-available', '所选 Bot 当前不可 mention', false, 409)
      const startIndex = Math.trunc(input.startIndex) - leadingTrim
      const length = Math.trunc(input.length)
      if (startIndex < 0 || length < 2 || startIndex + length > normalizedText.length) {
        throw new ArkmePluginError('bot-mention-invalid', 'Bot mention 引用或文本区间无效', false)
      }
      const sourceSpan = normalizedText.slice(startIndex, startIndex + length)
      const visible = textFormat === 'markdown' ? arkmeMarkdownPlainText(sourceSpan) : sourceSpan
      if (visible !== `@${bot.display_name_snapshot}`) {
        throw new ArkmePluginError('bot-mention-text-mismatch', 'Bot mention 文本已变化，请重新选择 Bot', false, 409)
      }
      return { ...bot, start_index: startIndex, length }
    })
  }

  async groupBotMentionSend(
      sourceRef: string,
      source: ArkmeSourceRefPayload,
      text: string,
      botRefs: readonly string[],
      recordUid: string,
      relationUid: string,
      session: ArkmeSessionCredentials,
      signal?: AbortSignal,
      options: { representation?: TeamRepresentationSelection; speakAsPersonal?: boolean; sendAtMillis?: number; agentAuthored?: boolean; recordDurationMillis?: number; captureContext?: ArkmeRecordCaptureContext; textFormat?: 'plain' | 'markdown' } = {},
    ): Promise<ArkmeSourceSendResult> {
      const normalizedRefs = botRefs.map(ref => {
        const normalized = ref.trim()
        return normalized.toLowerCase() === RESERVED_ASEN_BOT_UID ? RESERVED_ASEN_BOT_UID : normalized
      })
      const uniqueRefs = new Set(normalizedRefs)
      if (uniqueRefs.has('') || uniqueRefs.size !== botRefs.length) {
        throw new ArkmePluginError('bot-mention-ref-invalid', 'Bot mention 引用为空或重复', false)
      }
      const requestedReservedAsen = [...uniqueRefs].some(ref => ref.toLowerCase() === RESERVED_ASEN_BOT_UID)
      const regularRefs = [...uniqueRefs].filter(ref => ref.toLowerCase() !== RESERVED_ASEN_BOT_UID)
      const references = await Promise.all(regularRefs.map(async ref => ({
        ref,
        value: await this.bot.openBotRef(ref, session.userId),
      })))
      const requestedById = new Map(references.map(item => [item.value.botId, item.ref]))
      if (requestedById.size !== references.length) {
        throw new ArkmePluginError('bot-mention-ref-invalid', 'Bot mention 引用重复', false)
      }
      const mentions: Array<{ bot_uid: string; display_name_snapshot: string; start_index: number; length: number }> = []
      const isMarkdown = options.textFormat === 'markdown'
      const formatBotMention = (name: string) => isMarkdown ? arkmeEscapeMarkdownText(`@${name}`) : `@${name}`
      let visibleText = ''
      const appendBotMention = (botUid: string, name: string) => {
        const display = formatBotMention(name)
        if (isMarkdown) {
          if (visibleText !== '') visibleText += ' '
          const startIndex = visibleText.length
          visibleText += display
          mentions.push({
            bot_uid: botUid,
            display_name_snapshot: name,
            start_index: startIndex,
            length: display.length,
          })
          return
        }
        const startIndex = visibleText.length
        visibleText += `${display} `
        mentions.push({
          bot_uid: botUid,
          display_name_snapshot: name,
          start_index: startIndex,
          length: display.length,
        })
      }
      if (requestedById.size > 0) {
        const groupBots = await this.bot.listMentionableGroupBots(source, session, signal).catch(error => {
          throw withNotWrittenOutcome(error)
        })
        for (const { botId, name } of groupBots) {
          if (!requestedById.has(botId)) continue
          appendBotMention(botId, name)
          requestedById.delete(botId)
        }
      }
      if (requestedReservedAsen) {
        appendBotMention(RESERVED_ASEN_BOT_UID, RESERVED_ASEN_DISPLAY_NAME)
      }
      if (requestedById.size > 0) {
        throw new ArkmePluginError('bot-mention-not-installed', '所选 Bot 未安装到该群聊', false, 409)
      }
      visibleText += isMarkdown && visibleText !== '' ? `\n\n${text}` : text
      if (visibleText.length > this.runtime.config.maxTextLength) {
        throw new ArkmePluginError('source-text-invalid', '发送内容超过长度限制', false)
      }
      const hashTags = options.textFormat === 'markdown'
        ? arkmeMarkdownHashTagRanges(visibleText).map(tag => ({ tag: tag.tag, start_index: tag.startIndex, length: tag.length }))
        : arkmeHashTagPayload(visibleText)
      const contentPayload = {
        payload_kind: 1,
        schema_version: 1,
        text_state: 1,
        ...(options.textFormat === 'markdown' ? { text_format: 'markdown' } : {}),
        ...(hashTags.length === 0 ? {} : { hash_tags: hashTags }),
        mention_metadata: {
          ...encodeMentionMetadata(visibleText, { humans: [], bots: mentions }),
          bot_mentions: mentions,
        },
      }
      return await this.sendChatSourceTextRaw(
        sourceRef, source.ownerRef, visibleText, recordUid, relationUid, session, undefined, contentPayload, signal, options,
      )
    }

  async sendChatSourceTextRaw(
      sourceRef: string,
      chatSessionUid: string,
      text: string,
      recordUid: string,
      relationUid: string,
      session: ArkmeSessionCredentials,
      initialAiPolish?: Record<string, unknown>,
      contentPayload?: Record<string, unknown>,
      signal?: AbortSignal,
      options: { representation?: TeamRepresentationSelection; speakAsPersonal?: boolean; sendAtMillis?: number; agentAuthored?: boolean; recordDurationMillis?: number; captureContext?: ArkmeRecordCaptureContext; textFormat?: 'plain' | 'markdown' } = {},
    ): Promise<ArkmeSourceSendResult> {
      const source=await this.source.openSourceRef(sourceRef,session.userId)
      if(source.ownerRef!==chatSessionUid)throw new ArkmePluginError('source-ref-invalid','发送来源与目的群不一致',false,409)
      const sendAtMillis = options.sendAtMillis ?? Date.now()
      const result = await this.postChatTextRecord(
        chatSessionUid,
        text,
        recordUid,
        relationUid,
        sendAtMillis,
        session,
        signal,
        {
          ...options,
          source,
          ...(initialAiPolish === undefined ? {} : { initialAiPolish }),
          ...(contentPayload === undefined ? {} : { contentPayload }),
        },
      )
      const sequence = numberValue(result.seq)
      const auditStatus = result.audit_status === undefined || result.audit_status === null ? undefined : numberValue(result.audit_status)
      if (!source.groupDelegation) this.realtime.scheduleChatSessionProjection(chatSessionUid, sequence)
      return await this.withConfirmedSendReferences({
        sourceRef,
        itemUid: stringValue(result.record_uid).trim() || recordUid,
        status: 1,
        ...(auditStatus === undefined ? {} : { auditStatus }),
        sequence,
        localState: 'synced',
      }, session, {
        sourceKind: 'chat_relation',
        sourceOwnerRef: chatSessionUid,
        representation: result.representation,
        recordUid,
        relationUid: stringValue(result.rel_uid ?? result.relUid).trim() || relationUid,
        title: '',
        textContent: text,
        ...(options.textFormat === undefined ? {} : { textFormat: options.textFormat }),
        sendAtMillis,
        templateKind: 1,
        displayKind: 0,
      })
    }

  private async stableChatSenderAvatarHint(session: ArkmeSessionCredentials): Promise<string | undefined> {
    if (typeof this.profile.cachedStableAvatarRef !== 'function') return undefined
    return await this.profile.cachedStableAvatarRef(session.userId).catch(() => undefined)
  }

  private async postChatTextRecord(
    chatSessionUid: string,
    text: string,
    recordUid: string,
    relationUid: string,
    sendAtMillis: number,
    session: ArkmeSessionCredentials,
    signal?: AbortSignal,
    options: {
      representation?: TeamRepresentationSelection; speakAsPersonal?: boolean; sendAtMillis?: number; agentAuthored?: boolean
      recordDurationMillis?: number
      captureContext?: ArkmeRecordCaptureContext
      initialAiPolish?: Record<string, unknown>
      contentPayload?: Record<string, unknown>
      source?: ArkmeSourceRefPayload
    } = {},
  ): Promise<Record<string, unknown>> {
    const source=options.source??{}
    const senderAvatarUrl = await this.stableChatSenderAvatarHint(session)
    const selectedRepresentation = options.representation === undefined
      ? undefined
      : await new GroupRepresentationCodec(this.runtime).selection(options.representation, session.userId).catch(error => {
        throw withNotWrittenOutcome(error)
      })
    return await this.sourceMessageCreation<Record<string, unknown>>(source,
      '/api/v1/chats/records/send',
      {
        chat_session_uid: chatSessionUid,
        ...(selectedRepresentation === undefined ? {} : { representation: selectedRepresentation }),
        record_uid: recordUid,
        rel_uid: relationUid,
        template_kind: 1,
        ...(senderAvatarUrl === undefined ? {} : { sender_avatar_url: senderAvatarUrl }),
        text_content: text,
        ...(Math.max(0, Math.trunc(options.recordDurationMillis ?? 0)) === 0 ? {} : { record_duration_millis: Math.max(0, Math.trunc(options.recordDurationMillis ?? 0)) }),
        ...(options.captureContext === undefined ? {} : { capture_context: arkmeRecordCaptureContextPayload(options.captureContext) }),
        ...(options.agentAuthored === true ? { creation_source: 1 } : {}),
        ...(options.initialAiPolish === undefined ? {} : { initial_ai_polish: options.initialAiPolish }),
        ...(options.contentPayload === undefined ? {} : { content_payload: options.contentPayload }),
        send_at: sendAtMillis,
      },
      session,
      signal,
      { trackWriteOutcome: true, ...(options.speakAsPersonal === true ? { speakAsPersonal: true } : {}) },
    )
  }
  async sendSourceRich(
      sourceRef: string,
      input: ArkmeRichSendInput,
      options: { recordUid?: string; relationUid?: string; expectedUserId?: number; signal?: AbortSignal; sendAtMillis?: number; pendingAttachments?: PendingAttachment[]; attachmentOrder?: string[]; backgroundAmplitudes?: number[]; allowPlainText?: true; refreshStalePersonalSendAt?: boolean } = {},
    ): Promise<ArkmeSourceSendResult> {
    requireFrozenTeamSendTime(input)
      if (this.runtime.config.richMediaSendEnabled === false && (
        !options.allowPlainText || input.textFormat === 'markdown' || input.displayKind === 1 || input.title?.trim()
        || input.assets?.length || options.pendingAttachments?.length || input.backgroundSound !== undefined || input.botMentions?.length
      )) {
        throw new ArkmePluginError('rich-content-disabled', '富内容发送已被插件配置关闭', false, 403)
      }
      if (input.textFormat === 'markdown' && (input.displayKind === 1 ? this.runtime.config.markdownLongArticlesEnabled : this.runtime.config.markdownQuickNotesEnabled) !== true) throw new ArkmePluginError('markdown-send-disabled', 'Markdown 发送尚未开放，请稍后重试', false, 403)
      const session = await this.runtime.requireSession()
      if (options.expectedUserId !== undefined && options.expectedUserId !== session.userId) throw new ArkmePluginError('file-account-changed', '账号已切换', false, 403)
      options.signal?.throwIfAborted()
      const source = await this.source.openSourceRef(sourceRef, session.userId)
      if(input.representation!==undefined&&source.kind!=='group_chat')throw new ArkmePluginError('team-identity-target-invalid','团队身份仅用于普通群',false,409)
      const title = input.title?.trim() ?? ''
      const textContent = input.textFormat === 'markdown' ? (input.textContent ?? '') : (input.textContent?.trim() ?? '')
      const assets = input.assets ?? []
      const pending = options.pendingAttachments ?? []
      const mediaCount = assets.length + pending.length
      if (pending.length && (input.displayKind === 1 || pending.some(file => !/^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/.test(file.attachmentUid) || file.generation !== 1
        || !Number.isSafeInteger(file.size) || file.size <= 0 || !file.fileName || /[\/\\\x00\r\n]/.test(file.fileName) || ![1, 2, 3, 4].includes(file.fileKind)
        || (file.fileKind === 2) !== (file.backgroundSound === true)))) throw new ArkmePluginError('attachment-metadata-invalid', '附件占位参数无效', false, 400)
      const backgroundSound = arkmeRichBackgroundSound(input.backgroundSound)
      const displayKind = input.displayKind === 1 ? 1 : 0
      const longArticle = displayKind === 1
      const maxContentLength = longArticle ? 40000 : this.runtime.config.maxTextLength
      const thinkingDurationMillis = Math.max(0, Math.trunc(input.thinkingDurationMillis ?? 0))
      const recordDurationMillis = Math.max(0, Math.trunc(input.recordDurationMillis ?? (longArticle ? thinkingDurationMillis : 0)))
      const captureContext = input.captureContext === undefined ? undefined : arkmeRecordCaptureContextPayload(input.captureContext)
      if (title.length > (longArticle ? 100 : 500) || textContent.length > maxContentLength
        || (!longArticle && mediaCount + (backgroundSound?.assets.length ?? 0) > 20)
        || (textContent === '' && title === '' && mediaCount === 0)) {
        throw new ArkmePluginError('rich-content-invalid', '富内容为空、过长或附件数量超限', false)
      }
      if (longArticle && (title === '' || textContent === '')) {
        throw new ArkmePluginError('long-article-invalid', '长文标题和正文不能为空', false)
      }
      if (longArticle && assets.length > 0) {
        const referenced = new Set(longArticleImageDestinations(textContent).filter(node => node.url.startsWith('arkme-asset:')).map(node => node.url.slice('arkme-asset:'.length)))
        const limit = Math.min(this.runtime.config.maxUploadBytes ?? 50 * 1024 * 1024, 50 * 1024 * 1024)
        if (input.textFormat !== 'markdown' || backgroundSound !== undefined || assets.some(asset => asset.fileKind !== 1 || asset.size <= 0 || asset.size > limit || !referenced.has(asset.fileAssetUid))
          || [...referenced].some(uid => !assets.some(asset => asset.fileAssetUid === uid))) {
          throw new ArkmePluginError('long-article-images-invalid', '正文图片引用或大小无效', false)
        }
      }
      for (const asset of assets) {
        if (!/^[A-Za-z0-9._:-]{8,256}$/.test(asset.fileAssetUid) || asset.size < 0
          || ![1, 2, 3, 4].includes(asset.fileKind)) {
          throw new ArkmePluginError('rich-asset-invalid', '附件资产参数无效', false)
        }
      }
      const recordUid = options.recordUid?.trim() || randomUUID()
      const relationUid = options.relationUid?.trim() || randomUUID()
      const templateKind = mediaCount === 0 ? 1 : 2
      let mentionPayload: Record<string, unknown> | undefined
      if ((input.humanMentions?.length ?? 0) > 0 || (input.botMentions?.length ?? 0) > 0 || (input.teamMentions?.length??0)>0) {
        if (((input.humanMentions?.length ?? 0) > 0 || (input.teamMentions?.length??0)>0) && source.kind !== 'group_chat') {
          throw new ArkmePluginError('mention-group-required', '真人 mention 只能发送到群聊', false)
        }
        if ((input.botMentions?.length ?? 0) > 0 && source.kind !== 'group_chat' && source.kind !== 'private_chat' && !['send_to_self', 'default_category', 'topic'].includes(source.kind)) {
          throw new ArkmePluginError('mention-chat-required', 'Bot mention 只能发送到聊天', false)
        }
        if (longArticle) throw new ArkmePluginError('mention-rich-invalid', '长文暂不支持 mention', false)
        try {
          mentionPayload = await this.mentionContentPayload(
            source, input.textContent ?? '', textContent, input.humanMentions ?? [], input.botMentions ?? [], session,
            options.signal, input.textFormat,input.teamMentions,
          )
        } catch (error) {
          throw withNotWrittenOutcome(error)
        }
      }
      let contentPayload = arkmeRichContentPayload(
        { ...input, assets, ...(backgroundSound === undefined ? {} : { backgroundSound }) },
        textContent,
        mentionPayload,
      )
      if (pending.length) {
        const order = new Map((options.attachmentOrder ?? assets.map(asset => asset.fileAssetUid)).map((key, index) => [key, index]))
        const refs = [
          ...listValue(contentPayload?.media_refs).map(objectValue).map(ref => ({ ...ref, sort_order: order.get(stringValue(ref.file_asset_uid)) ?? numberValue(ref.sort_order) })),
          ...pending.map(file => ({ file_asset_uid: '', file_name: file.fileName, content_file_role: file.backgroundSound ? 4 : 1,
            ...(file.backgroundSound ? { binding_type: 4 } : {}), render_role: 1, sort_order: file.sortOrder,
            ...(file.durationSec && Number.isFinite(file.durationSec) && file.durationSec > 0 ? { duration_sec: Math.round(file.durationSec) } : {}),
            upload: { attachment_uid: file.attachmentUid, generation: file.generation, state: 'pending', kind: file.fileKind, size: file.size,
              ...(file.fileKind === 1 && file.imageDimensions && file.imageDimensions.width <= 65535 && file.imageDimensions.height <= 65535
                ? { width: file.imageDimensions.width, height: file.imageDimensions.height, ...(file.inlinePhotoPreview ? { inline_preview: file.inlinePhotoPreview } : {}) }
                : {}) } })),
        ].sort((a, b) => a.sort_order - b.sort_order).map((ref, index) => ({ ...ref, sort_order: index }))
        contentPayload = { schema_version: 1, text_state: textContent === '' ? 3 : 1, ...contentPayload, payload_kind: 2, media_refs: refs,
          ...(options.backgroundAmplitudes?.length ? { background_sound_amplitudes: options.backgroundAmplitudes } : {}),
        }
      }
      const queuedSendAtMillis = options.sendAtMillis ?? input.sendAtMillis
      let sendAtMillis = queuedSendAtMillis ?? Date.now()
      const isPersonalRecordSource = source.kind === 'send_to_self' || source.kind === 'default_category' || source.kind === 'topic'
      const senderSnapshot = isPersonalRecordSource
        ? await this.profile.recordSenderSnapshot?.(session) : undefined
      const buildCommonBody = (sendAt: number) => ({
        record_uid: recordUid,
        template_kind: templateKind,
        display_kind: displayKind,
        title,
        text_content: textContent,
        ...(senderSnapshot === undefined ? {} : { sender_snapshot: senderSnapshot }),
        ...(recordDurationMillis === 0 ? {} : { record_duration_millis: recordDurationMillis }),
        ...(captureContext === undefined || Object.keys(captureContext).length === 0 ? {} : { capture_context: captureContext }),
        ...(contentPayload === undefined ? {} : { content_payload: contentPayload }),
        send_at: sendAt,
      })
      if (isPersonalRecordSource) {
        const createPath = source.kind === 'topic' ? '/api/v1/topics/records/create' : '/api/v1/records/create'
        const personalBody = (sendAt: number | undefined) => source.kind === 'topic'
          ? { topic_uid: source.ownerRef, ...buildCommonBody(sendAt ?? sendAtMillis) }
          : buildCommonBody(sendAt ?? sendAtMillis)
        return await this.sendPersonalRecordCreate(session, sourceRef, source, {
          recordUid,
          createPath,
          buildBody: personalBody,
          initialSendAtMillis: sendAtMillis,
          ...(queuedSendAtMillis === undefined ? {} : { queuedSendAtMillis }),
          ...(options.refreshStalePersonalSendAt === true ? { refreshStalePersonalSendAt: true, canReconcileCreateRejection: true } : { canReconcileCreateRejection: false }),
          trackWriteOutcome: true,
          title,
          textContent,
          textFormat: input.textFormat ?? 'plain',
          templateKind,
          displayKind,
          assets,
          ...(options.signal === undefined ? {} : { signal: options.signal }),
        })
      }
      const commonBody = buildCommonBody(sendAtMillis)
      const chatSenderAvatarUrl = await this.stableChatSenderAvatarHint(session)
      const selectedRichRep = input.representation === undefined
        ? undefined
        : await new GroupRepresentationCodec(this.runtime).selection(input.representation, session.userId).catch(error => {
          throw withNotWrittenOutcome(error)
        })
      const result = await this.sourceMessageCreation<Record<string, unknown>>(source,
        '/api/v1/chats/records/send',
        { chat_session_uid: source.ownerRef, rel_uid: relationUid, ...commonBody, ...(chatSenderAvatarUrl === undefined ? {} : { sender_avatar_url: chatSenderAvatarUrl }), ...(selectedRichRep === undefined ? {} : { representation: selectedRichRep }) },
        session,
        options.signal,
        { trackWriteOutcome: true, ...(input.speakAsPersonal === true ? { speakAsPersonal: true } : {}) },
      )
      const sequence = numberValue(result.seq)
      const auditStatus = result.audit_status === undefined || result.audit_status === null ? undefined : numberValue(result.audit_status)
      if (!source.groupDelegation) this.realtime.scheduleChatSessionProjection(source.ownerRef, sequence)
      return await this.withConfirmedSendReferences({
        sourceRef,
        itemUid: stringValue(result.record_uid).trim() || recordUid,
        status: 1,
        ...(auditStatus === undefined ? {} : { auditStatus }),
        sequence,
        localState: 'synced',
      }, session, {
        sourceKind: 'chat_relation',
        sourceOwnerRef: source.ownerRef,
        representation: result.representation,
        recordUid,
        relationUid: stringValue(result.rel_uid ?? result.relUid).trim() || relationUid,
        title,
        textContent,
        textFormat: input.textFormat ?? 'plain',
        sendAtMillis,
        templateKind,
        displayKind,
        assets,
      })
    }

  private async favoriteStickerDocument(
    session: ArkmeSessionCredentials,
    signal?: AbortSignal,
  ): Promise<{ root: Record<string, unknown>; items: Record<string, unknown>[] }> {
    const root = await this.runtime.authenticatedChatPost<Record<string, unknown>>(
      '/api/v1/chats/favorite-stickers/get', {}, session, signal,
    )
    return { root, items: listValue(root.items).map(objectValue) }
  }

  private favoriteStickerView(raw: Record<string, unknown>, viewerUserId: number): ArkmeFavoriteSticker | undefined {
    const fileAssetUid = stringValue(raw.file_asset_uid).trim()
    if (fileAssetUid === '') return undefined
    const mimeType = stringValue(raw.mime_type).trim() || 'image/*'
    const fileName = stringValue(raw.file_name).trim() || '收藏表情'
    const mediaRef = this.media.favoriteStickerMediaRef(raw, viewerUserId)
    const serverAvailable = raw.is_available !== false
    const stickerPackId = stringValue(raw.sticker_pack_id).trim()
    const stickerPackVersion = stringValue(raw.sticker_pack_version).trim()
    const stickerId = stringValue(raw.sticker_id).trim()
    const stickerCaption = stringValue(raw.sticker_caption).trim()
    return {
      fileAssetUid,
      fileName,
      mimeType,
      size: Math.max(0, Math.trunc(numberValue(raw.file_size ?? raw.size))),
      fileKind: 1,
      isAnimated: booleanValue(raw.is_animated) || mimeType.toLowerCase() === 'image/gif',
      isAvailable: serverAvailable && mediaRef !== undefined,
      ...(mediaRef === undefined ? {} : { mediaRef }),
      ...(!serverAvailable || mediaRef === undefined
        ? { unavailableReason: stringValue(raw.unavailable_reason).trim() || '表情已不可用' }
        : {}),
      ...(stickerPackId === '' ? {} : { stickerPackId }),
      ...(stickerPackVersion === '' ? {} : { stickerPackVersion }),
      ...(stickerId === '' ? {} : { stickerId }),
      ...(stickerCaption === '' ? {} : { stickerCaption }),
    }
  }

  async favoriteStickers(signal?: AbortSignal): Promise<ArkmeFavoriteStickerList> {
    const session = await this.runtime.requireSession()
    const { root, items } = await this.favoriteStickerDocument(session, signal)
    const projected = items.flatMap(item => {
      const view = this.favoriteStickerView(item, session.userId)
      return view === undefined ? [] : [view]
    })
    return {
      items: projected,
      itemCount: projected.length,
      updatedAtMillis: Math.max(0, Math.trunc(numberValue(root.updated_at_millis ?? root.updated_at))),
    }
  }

  async addFavoriteSticker(
    item: ArkmeFavoriteStickerAddInput,
    signal?: AbortSignal,
  ): Promise<ArkmeFavoriteStickerList> {
    const fileAssetUid = item.fileAssetUid.trim()
    if (!/^[A-Za-z0-9._:-]{8,256}$/.test(fileAssetUid) || item.fileKind !== 1 || !item.mimeType.toLowerCase().startsWith('image/')) {
      throw new ArkmePluginError('favorite-sticker-invalid', '收藏表情参数无效', false, 400)
    }
    const checkedProvenance = validateStickerProvenanceWire({
      ...(item.stickerPackId === undefined ? {} : { sticker_pack_id: item.stickerPackId }),
      ...(item.stickerPackVersion === undefined ? {} : { sticker_pack_version: item.stickerPackVersion }),
      ...(item.stickerId === undefined ? {} : { sticker_id: item.stickerId }),
      ...(item.stickerCaption === undefined ? {} : { sticker_caption: item.stickerCaption }),
    })
    if (!checkedProvenance.ok) {
      throw new ArkmePluginError('favorite-sticker-invalid', checkedProvenance.reason, false, 400)
    }
    return await this.serializeFavoriteStickerMutation(async () => {
      const session = await this.runtime.requireSession()
      const { items } = await this.favoriteStickerDocument(session, signal)
      const remaining = items.filter(existing => stringValue(existing.file_asset_uid).trim() !== fileAssetUid)
      if (remaining.length >= 200) throw new ArkmePluginError('favorite-stickers-limit', '收藏表情最多 200 个', false, 400)
      const normalized = {
        file_asset_uid: fileAssetUid,
        file_name: item.fileName.trim() || '收藏表情',
        mime_type: item.mimeType.trim().toLowerCase(),
        file_kind: 1,
        file_size: Math.max(0, Math.trunc(item.size)),
        is_animated: item.isAnimated === true || item.mimeType.toLowerCase() === 'image/gif',
        ...checkedProvenance.value,
      }
      await this.runtime.authenticatedChatPost<Record<string, unknown>>(
        '/api/v1/chats/favorite-stickers/set', { items: [normalized, ...remaining.map(favoriteStickerPersistenceItem)] }, session, signal,
      )
      return await this.favoriteStickers(signal)
    })
  }

  async manageFavoriteSticker(
    fileAssetUid: string,
    action: ArkmeFavoriteStickerManageAction,
    signal?: AbortSignal,
  ): Promise<ArkmeFavoriteStickerList> {
    const normalizedUid = fileAssetUid.trim()
    if (!/^[A-Za-z0-9._:-]{8,256}$/.test(normalizedUid) || (action !== 'move-to-front' && action !== 'delete')) {
      throw new ArkmePluginError('favorite-sticker-manage-invalid', '收藏表情管理参数无效', false, 400)
    }
    return await this.serializeFavoriteStickerMutation(async () => {
      const session = await this.runtime.requireSession()
      const { items } = await this.favoriteStickerDocument(session, signal)
      const targetIndex = items.findIndex(item => stringValue(item.file_asset_uid).trim() === normalizedUid)
      if (targetIndex < 0) throw new ArkmePluginError('favorite-sticker-not-found', '收藏表情不存在', false, 404)
      const nextItems = [...items]
      const [target] = nextItems.splice(targetIndex, 1)
      if (action === 'move-to-front' && target !== undefined) nextItems.unshift(target)
      await this.runtime.authenticatedChatPost<Record<string, unknown>>(
        '/api/v1/chats/favorite-stickers/set', { items: nextItems.map(favoriteStickerPersistenceItem) }, session, signal,
      )
      return await this.favoriteStickers(signal)
    })
  }

  async sendFavoriteSticker(
    sourceRef: string,
    fileAssetUid: string,
    options: { recordUid?: string; relationUid?: string; signal?: AbortSignal } & import('./../team-group-contract.js').TeamRepresentationSendOptions = {},
  ): Promise<ArkmeSourceSendResult> {
    requireFrozenTeamSendTime(options)
    const session = await this.runtime.requireSession()
    const source = await this.source.openSourceRef(sourceRef, session.userId)
    if (source.kind !== 'private_chat' && source.kind !== 'group_chat') {
      throw new ArkmePluginError('favorite-sticker-chat-required', '收藏表情只能发送到聊天', false, 400)
    }
    if(options.representation && source.kind!=='group_chat')throw new ArkmePluginError('team-identity-chat-required','请在普通群内选择代表身份',false,400)
    const { items } = await this.favoriteStickerDocument(session, options.signal)
    const sticker = items.find(item => stringValue(item.file_asset_uid).trim() === fileAssetUid.trim())
    if (sticker === undefined || sticker.is_available === false) {
      throw new ArkmePluginError('favorite-sticker-unavailable', '该收藏表情已不可用', false, 404)
    }
    const recordUid = options.recordUid?.trim() || randomUUID()
    const relationUid = options.relationUid?.trim() || randomUUID()
    const stickerPackId = stringValue(sticker.sticker_pack_id).trim()
    const stickerPackVersion = stringValue(sticker.sticker_pack_version).trim()
    const stickerId = stringValue(sticker.sticker_id).trim()
    const stickerCaption = stringValue(sticker.sticker_caption).trim()
    const stickerIsAnimated = booleanValue(sticker.is_animated) || stringValue(sticker.mime_type).trim().toLowerCase() === 'image/gif'
    let stickerMetaWire: ReturnType<typeof buildStickerMetaWire>
    if (stickerPackId !== '') {
      try {
        stickerMetaWire = buildStickerMetaWire({
          packId: stickerPackId,
          ...(stickerPackVersion === '' ? {} : { packVersion: stickerPackVersion }),
          stickerId,
          ...(stickerCaption === '' ? {} : { caption: stickerCaption }),
          isAnimated: stickerIsAnimated,
        })
      } catch (error) {
        throw new ArkmePluginError('favorite-sticker-invalid', error instanceof Error ? error.message : '表情包溯源元数据无效', false, 400)
      }
    }
    const favoriteSenderAvatarUrl = await this.stableChatSenderAvatarHint(session)
    const result = await this.sourceMessageCreation<Record<string, unknown>>(source,
      '/api/v1/chats/records/send', {
        chat_session_uid: source.ownerRef,
        record_uid: recordUid,
        rel_uid: relationUid,
        template_kind: 2,
        ...(favoriteSenderAvatarUrl === undefined ? {} : { sender_avatar_url: favoriteSenderAvatarUrl }),
        text_content: '',
        content_payload: {
          payload_kind: 2,
          schema_version: 1,
          text_state: 4,
          media_refs: [{
            file_asset_uid: stringValue(sticker.file_asset_uid).trim(),
            ...(stringValue(sticker.file_id).trim() === '' ? {} : { file_id: stringValue(sticker.file_id).trim() }),
            content_file_role: 1,
            render_role: 3,
            sort_order: 0,
            file_kind: 1,
            file_type: Math.trunc(numberValue(sticker.file_type)),
            mime_type: stringValue(sticker.mime_type).trim(),
            file_name: stringValue(sticker.file_name).trim(),
            ...(stickerMetaWire === undefined ? {} : { sticker_meta: stickerMetaWire }),
          }],
        },
        ...(options.representation===undefined?{}:{representation:await new GroupRepresentationCodec(this.runtime).selection(options.representation,session.userId)}),
        send_at: options.sendAtMillis ?? Date.now(),
      }, session, options.signal, options.speakAsPersonal === true ? { speakAsPersonal: true } : undefined,
    )
    const representation = await new GroupRepresentationCodec(this.runtime).snapshot(result.representation, session.userId)
    const auditStatus = result.audit_status === undefined || result.audit_status === null ? undefined : numberValue(result.audit_status)
    return {
      sourceRef,
      itemUid: stringValue(result.record_uid).trim() || recordUid,
      status: 1,
      ...(auditStatus === undefined ? {} : { auditStatus }),
      sequence: numberValue(result.seq),
      localState: 'synced',
      ...(representation === undefined ? {} : { representation }),
    }
  }

  async sendPackSticker(
    input: StickerPackSendInput,
    signal?: AbortSignal,
  ): Promise<ArkmeSourceSendResult> {
    requireFrozenTeamSendTime(input)
    const fileAssetUid = input.fileAssetUid.trim()
    if (!/^[A-Za-z0-9._:-]{8,256}$/.test(fileAssetUid)) {
      throw new ArkmePluginError('sticker-pack-asset-invalid', '表情包贴纸资产标识无效', false, 400)
    }
    const session = await this.runtime.requireSession()
    const source = await this.source.openSourceRef(input.sourceRef, session.userId)
    if (source.kind !== 'private_chat' && source.kind !== 'group_chat') {
      throw new ArkmePluginError('favorite-sticker-chat-required', '表情包只能发送到聊天', false, 400)
    }
    if (input.representation && source.kind !== 'group_chat') {
      throw new ArkmePluginError('team-identity-chat-required', '请在普通群内选择代表身份', false, 400)
    }
    let stickerMetaWire: ReturnType<typeof buildStickerMetaWire>
    if (input.stickerMeta !== undefined) {
      try {
        stickerMetaWire = buildStickerMetaWire(input.stickerMeta)
      } catch (error) {
        throw new ArkmePluginError('sticker-pack-meta-invalid', error instanceof Error ? error.message : '表情包溯源元数据无效', false, 400)
      }
    }
    const recordUid = input.recordUid?.trim() || randomUUID()
    const relationUid = input.relationUid?.trim() || randomUUID()
    const mimeType = input.mimeType?.trim().toLowerCase() || 'image/webp'
    const fileName = input.fileName?.trim() || (stickerMetaWire?.sticker_id ? `${stickerMetaWire.sticker_id}.webp` : 'sticker.webp')
    const packSenderAvatarUrl = await this.stableChatSenderAvatarHint(session)
    const result = await this.sourceMessageCreation<Record<string, unknown>>(source,
      '/api/v1/chats/records/send', {
        chat_session_uid: source.ownerRef,
        record_uid: recordUid,
        rel_uid: relationUid,
        template_kind: 2,
        ...(packSenderAvatarUrl === undefined ? {} : { sender_avatar_url: packSenderAvatarUrl }),
        text_content: '',
        content_payload: {
          payload_kind: 2,
          schema_version: 1,
          text_state: 4,
          media_refs: [{
            file_asset_uid: fileAssetUid,
            content_file_role: 1,
            render_role: 3,
            sort_order: 0,
            file_kind: 1,
            file_type: 1,
            mime_type: mimeType,
            file_name: fileName,
            ...(stickerMetaWire === undefined ? {} : { sticker_meta: stickerMetaWire }),
          }],
        },
        ...(input.representation === undefined ? {} : { representation: await new GroupRepresentationCodec(this.runtime).selection(input.representation, session.userId) }),
        send_at: input.sendAtMillis ?? Date.now(),
      }, session, signal, input.speakAsPersonal === true ? { speakAsPersonal: true } : undefined,
    )
    const representation = await new GroupRepresentationCodec(this.runtime).snapshot(result.representation, session.userId)
    const auditStatus = result.audit_status === undefined || result.audit_status === null ? undefined : numberValue(result.audit_status)
    return {
      sourceRef: input.sourceRef,
      itemUid: stringValue(result.record_uid).trim() || recordUid,
      status: 1,
      ...(auditStatus === undefined ? {} : { auditStatus }),
      sequence: numberValue(result.seq),
      localState: 'synced',
      ...(representation === undefined ? {} : { representation }),
    }
  }
  async confirmSourceSend(input:import('../file-transfer-contract.js').ArkmeFileSendInput,signal?:AbortSignal):Promise<ArkmeSourceSendResult|undefined|null|false>{
    const session=await this.runtime.requireSession(),source=await this.source.openSourceRef(input.sourceRef,session.userId)
    if (source.kind === 'send_to_self' || source.kind === 'default_category' || source.kind === 'topic') {
      const receipt = await readPersonalRecordWriteReceipt(this.runtime, session, input.recordUid, signal)
      if (receipt.state === 'not_accepted') return false
      if (receipt.state === 'accepted') {
        if (receipt.completionStatus === 'pending') {
          // Only active v1 pending records can be safely completed via idempotent v1 create replay;
          // edited (v2+) or deleted records remain uncertain until server worker marks completion.
          return receipt.currentVersion === 1 && receipt.recordStatus === 1 ? false : undefined
        }
        const activeV1 = isAuthoritativeActiveV1Record(receipt.recordStatus, receipt.currentVersion)
        if (!activeV1) {
          reconcileSelfFeedSuperseded(this.runtime, session.userId, input.recordUid, receipt.recordStatus, receipt.currentVersion)
        }
        await this.realtime?.invalidateRecordProjection?.({ contentOnly: true })
        return {
          sourceRef: input.sourceRef,
          itemUid: input.recordUid,
          status: receipt.recordStatus,
          sendAtMillis: receipt.acceptedAt,
          recordVersion: receipt.currentVersion,
          ...(activeV1 ? {} : { contentSuperseded: true as const }),
          localState: 'synced',
        }
      }
      let data: Record<string, unknown>
      try {
        data = await this.runtime.authenticatedPost<Record<string, unknown>>('/api/v1/records/detail',
          { record_uid: input.recordUid }, session, signal, { lane: 'interactive-read', bypassCache: true, cacheMs: 0 })
      } catch (error) {
        // Record's legacy detail endpoint uses InvalidParam for several rejections.
        if (error instanceof ArkmePluginError && error.code === 'arkme-code-40001'
          && /^record is not found(?:（服务错误码 40001）)?$/.test(error.message)) return false
        throw error
      }
      const core = objectValue(data.record_core)
      if (stringValue(core.record_uid) !== input.recordUid || Number(core.owner_user_id) !== session.userId || numberValue(core.status) !== 1) {
        throw new ArkmePluginError('record-send-receipt-unverified', '原快记状态无法核对，请勿重复发送', false, 409)
      }
      const detailSendAt = parsePositiveRecordInt(core.send_at)
      const detailVersion = parsePositiveRecordInt(core.version)
      const detailActiveV1 = isAuthoritativeActiveV1Record(1, detailVersion)
      if (!detailActiveV1) {
        reconcileSelfFeedSuperseded(this.runtime, session.userId, input.recordUid, 1, detailVersion)
      }
      return {
        sourceRef: input.sourceRef,
        itemUid: input.recordUid,
        status: 1,
        ...(detailSendAt === undefined ? {} : { sendAtMillis: detailSendAt }),
        ...(detailVersion === undefined ? {} : { recordVersion: detailVersion }),
        ...(detailActiveV1 ? {} : { contentSuperseded: true as const }),
        localState: 'synced',
      }
    }
    if(source.kind!=='group_chat'&&source.kind!=='private_chat')return null
    const result=await this.sourceChatPost<Record<string,unknown>>(source,'/api/v1/chats/records/receipt/get',{chat_session_uid:source.ownerRef,record_uid:input.recordUid,rel_uid:input.relationUid},session,signal,{lane:'interactive-read',bypassCache:true})
    if(result.accepted===false)return false
    if(result.accepted!==true)return undefined
    const rawExpectedRep=await new GroupRepresentationCodec(this.runtime).selection(input.content.representation,session.userId)
    const { useDelegation } = this.resolveDelegatedSendMode(source, rawExpectedRep, input.content.speakAsPersonal)
    const expected=useDelegation?bindGroupSourceRepresentation(source,rawExpectedRep):rawExpectedRep
    const actual=objectValue(result.representation)
    if(expected?Object.entries(expected).some(([key,value])=>actual[key]!==value):result.representation!==undefined&&result.representation!==null)throw new ArkmePluginError('team-identity-receipt-conflict','该发送标识已接受另一身份，请核对原消息',false,409)
    const representation=await new GroupRepresentationCodec(this.runtime).snapshot(result.representation,session.userId)
    const auditStatus=result.audit_status===undefined||result.audit_status===null?undefined:numberValue(result.audit_status)
    return {sourceRef:input.sourceRef,itemUid:input.recordUid,status:1,...(auditStatus===undefined?{}:{auditStatus}),sequence:numberValue(result.seq),localState:'synced',...(representation===undefined?{}:{representation})}
  }
  async confirmLongArticlePublication(sourceRef: string, input: import('../types.js').ArkmeLongArticlePublishInput, userId: number, signal?: AbortSignal): Promise<ArkmeSourceSendResult> {
    const session = await this.runtime.requireSession()
    if (session.userId !== userId) throw new ArkmePluginError('file-account-changed', '账号已切换', false, 403)
    const source = await this.source.openSourceRef(sourceRef, userId)
    if (source.kind !== 'private_chat' && source.kind !== 'group_chat') return { sourceRef, itemUid: input.recordUid, status: 1, localState: 'synced' }
    const confirmed = await this.confirmSourceSend({
      sourceRef, recordUid: input.recordUid, relationUid: input.relationUid, fileRefs: [],
      content: {
        textContent: input.textContent,
        ...(input.representation === undefined ? {} : { representation: input.representation }),
        ...(input.speakAsPersonal === true ? { speakAsPersonal: true } : {}),
      },
    }, signal)
    if (!confirmed) throw new ArkmePluginError('long-article-outcome-unknown', '长文已保存，聊天发送结果待确认，草稿已保留', false, 409)
    return confirmed
  }

  private async delegatedMediaSource(source:ArkmeSourceRefPayload,raw:Record<string,unknown>):Promise<ArkmeChatMediaSource|undefined> {
    if(!source.groupDelegation)return undefined
    const relation=objectValue(raw.relation),record=objectValue(raw.record),core=objectValue(record.payload),version=numberValue(core.version)
    const recordUid=stringValue(core.record_uid),owner=recordOwnerId(core.owner_user_id),relationUid=stringValue(relation.rel_uid)
    if(numberValue(record.status)!==1||!recordUid||!owner||!relationUid||relation.chat_session_uid!==source.ownerRef||relation.record_uid!==recordUid
      ||recordOwnerId(relation.record_owner_user_id)!==owner||numberValue(relation.seq)<source.groupDelegation.visibleFromSeq||!Number.isSafeInteger(version)||version<1)throw new ArkmePluginError('source-media-unavailable','群消息正文或附件来源已变化，请刷新后重试',false,403)
    return {accessRef:source.groupDelegation.accessRef,chatSessionUid:source.ownerRef,relationUid,recordOwnerUserId:owner,recordUid,version,audienceKey:await this.source.sourceScopeKey(source)}
  }

  async longArticleDetail(sourceRef: string, itemUid: string, signal?: AbortSignal, actionRef?: string): Promise<ArkmeLongArticleDetail> {
    const session = await this.runtime.requireSession()
    const source = await this.source.openSourceRef(sourceRef, session.userId)
    if ((!actionRef&&!source.groupDelegation)||(source.kind !== 'private_chat' && source.kind !== 'group_chat')) {
      return await this.withLongArticleActions(await this.record.longArticleDetail(sourceRef, itemUid, signal))
    }
    let reference = actionRef?await this.openMessageActionRef(actionRef, session.userId, source):undefined
    if (reference&&(reference.sourceKind !== 'chat_relation' || reference.recordUid !== itemUid.trim() || !reference.relationUid || !reference.recordOwnerUserId)) {
      throw new ArkmePluginError('long-article-target-invalid', '长文消息身份无效，请刷新后重试', false, 403)
    }
    const data = await this.sourceChatPost<Record<string, unknown>>(source,
      '/api/v1/chats/records/detail', {
        chat_session_uid: source.ownerRef, record_uid: itemUid.trim(),
        record_owner_user_id: reference?.recordOwnerUserId??session.userId,
        ...(reference?{rel_uid:reference.relationUid,...(reference.sourceSequence>0?{seq:reference.sourceSequence}:{})}:{}),
      }, session, signal, { lane: 'interactive-read', bypassCache: true },
    )
    const raw = objectValue(data.item)
    const relation = objectValue(raw.relation)
    const record = objectValue(raw.record)
    if ([2, 4].includes(numberValue(record.status))) throw new ArkmePluginError('long-article-access-revoked', '当前无权读取此长文，请刷新列表', false, 403)
    if (numberValue(record.status) === 3) throw new ArkmePluginError('long-article-detail-unavailable', '长文正文暂不可用，请重试', true, 503)
    const core = objectValue(record.payload)
    if (stringValue(core.record_uid) !== itemUid.trim() || !stringValue(relation.rel_uid) || reference&&stringValue(relation.rel_uid) !== reference.relationUid
      || recordOwnerId(core.owner_user_id) !== (reference?.recordOwnerUserId??session.userId)
      || (numberValue(core.template_kind) !== 8 && numberValue(core.display_kind) !== 1)) {
      throw new ArkmePluginError('long-article-detail-unavailable', '未找到可用的长文详情，请刷新后重试', true, 502)
    }
    const recordDurationMillis = Math.max(0, numberValue(core.record_duration_millis))
    const editDurationMillis = Math.max(0, numberValue(core.edit_duration_millis))
    const mediaSource=await this.delegatedMediaSource(source,raw)
    const mediaRefresh = !mediaSource && stringValue(relation.chat_session_uid).trim() === '' && stringValue(relation.rel_uid) !== '' && recordOwnerId(core.owner_user_id) !== 0
      ? { kind: 'chat' as const, chatSessionUid: source.ownerRef, recordUid: itemUid.trim(), recordOwnerUserId: recordOwnerId(core.owner_user_id), relationUid: stringValue(relation.rel_uid) }
      : undefined
    const contentBlocks = mediaSource
      ? this.media.richContentBlocks(raw,session.userId,[],mediaSource)
      : mediaRefresh !== undefined
        ? this.media.richContentBlocks(raw,session.userId,[],undefined,mediaRefresh)
        : this.media.richContentBlocks(raw,session.userId)
    reference??=this.messageActionRefPayload({sourceKind:'chat_relation',userId:session.userId,sourceOwnerRef:source.ownerRef,chatSessionUid:source.ownerRef,
      relationUid:stringValue(relation.rel_uid),recordOwnerUserId:recordOwnerId(core.owner_user_id),recordUid:itemUid.trim(),senderUserId:recordOwnerId(relation.sender_user_id),
      senderName:stringValue(relation.display_name_snapshot),title:stringValue(core.title),textContent:stringValue(core.text_content),textFormat:arkmeRecordTextFormat(core),sendAtMillis:numberValue(relation.attach_at),sourceSequence:numberValue(relation.seq),
      templateKind:numberValue(core.template_kind),displayKind:numberValue(core.display_kind),contentBlocks,...(mediaSource?{audienceKey:mediaSource.audienceKey}:{})})
    const signingKey = await this.runtime.stateStore.uniqueCode()
    const representation = await new GroupRepresentationCodec(this.runtime).snapshot(relation.representation, session.userId)
    const actionItem: ArkmeTimelineItem = {
      ...this.record.recordTimelineItemFromRaw({ record_core: core }, session.userId), contentBlocks,
      ...(data.message_actions_v2 === true ? { messageActionsV2: true } : {}),
      ...(representation ? { representation } : {}),
      ...(relation.audit_status === undefined || relation.audit_status === null ? {} : { auditStatus: numberValue(relation.audit_status) }),
      senderName: stringValue(relation.display_name_snapshot)||reference.senderName, isMe: reference.senderUserId === session.userId,
      recordOwnerUserId: reference.recordOwnerUserId,
      messageActionRef: this.sealMessageActionRef(this.messageActionRefPayload({ ...reference,
        title: stringValue(core.title), textContent: stringValue(core.text_content),
        textFormat: arkmeRecordTextFormat(core), contentBlocks,
      }), signingKey),
      ...recordDeletionCapability({ userId: session.userId, sourceKind: source.kind, sourceOwnerRef: source.ownerRef,...(reference.audienceKey?{audienceKey:reference.audienceKey}:{}),
        recordUid: itemUid, recordVersion: numberValue(core.version), recordOwnerUserId: numberValue(core.owner_user_id),
        isMe: reference.senderUserId === session.userId, status: numberValue(core.status) }, signingKey),
    }
    return {
      actionItem,
      ...(numberValue(core.create_at ?? core.created_at) > 0 ? { createdAtMillis: numberValue(core.create_at ?? core.created_at) } : {}),
      sourceRef, itemUid: reference.recordUid, title: stringValue(core.title),
      textContent: stringValue(core.text_content), textFormat: arkmeRecordTextFormat(core),
      contentBlocks,
      sendAtMillis: numberValue(core.send_at), updateAtMillis: numberValue(core.update_at),
      recordDurationMillis, editDurationMillis, thinkingDurationMillis: recordDurationMillis + editDurationMillis,
      version: numberValue(core.version),
      editable: numberValue(core.owner_user_id) === session.userId && numberValue(core.creator_user_id) === session.userId,
    }
  }

  private async withLongArticleActions(detail: ArkmeLongArticleDetail): Promise<ArkmeLongArticleDetail> {
    const session = await this.runtime.requireSession()
    const source = await this.source.openSourceRef(detail.sourceRef, session.userId)
    if(source.groupDelegation)return detail
    const item = detail.actionItem
    if (!item || item.recordOwnerUserId !== session.userId || item.status !== 1) return detail
    const signingKey = await this.runtime.stateStore.uniqueCode()
    return { ...detail, actionItem: this.withRecordMessageActionRef(source,
      this.withPersonalRecordCapabilities(source, item, session.userId, signingKey, session.userId, undefined), session.userId, signingKey) }
  }

  /** Resolve a complete, owned article, never trust a search excerpt as send content. */
  async ownLongArticle(itemUid: string, expectedUserId: number, signal?: AbortSignal): Promise<{ detail: ArkmeLongArticleDetail; messageActionRef: string }> {
    const session = await this.runtime.requireSession()
    if (session.userId !== expectedUserId) throw new ArkmePluginError('file-account-changed', '账号已切换', false, 403)
    const target = await this.source.selfTarget(signal)
    const source = await this.source.openSourceRef(target.sourceRef, session.userId)
    const detail = await this.record.longArticleDetail(target.sourceRef, itemUid, signal)
    if (!detail.editable) throw new ArkmePluginError('long-article-not-owned', '只能添加自己创建的长文', false, 403)
    if ((await this.runtime.requireSession()).userId !== session.userId) throw new ArkmePluginError('file-account-changed', '账号已切换', false, 403)
    const item = this.withRecordMessageActionRef(source, {
      ...detail, isMe: true, senderName: '我', status: 1, templateKind: 8, displayKind: 1,
    }, session.userId, await this.runtime.stateStore.uniqueCode())
    if (!item.messageActionRef) throw new ArkmePluginError('long-article-ref-invalid', '长文暂不可添加，请重试', true)
    return { detail, messageActionRef: item.messageActionRef }
  }
  async updateLongArticle(
      sourceRef: string,
      itemUid: string,
      input: import('../types.js').ArkmeLongArticleUpdateInput & { assets?: import('../types.js').ArkmeUploadedAsset[] },
    ): Promise<ArkmeLongArticleDetail> {
      return await this.withLongArticleActions(await this.record.updateLongArticle(sourceRef, itemUid, input))
    }
  async getLongArticleDraft(sourceRef: string, itemUid?: string, draftScope?:string): Promise<ArkmeLongArticleDraft | undefined> {
      return await this.record.getLongArticleDraft(sourceRef, itemUid, draftScope)
    }
  async putLongArticleDraft(draft: ArkmeLongArticleDraft): Promise<void> {
      return await this.record.putLongArticleDraft(draft)
    }
  async removeLongArticleDraft(sourceRef: string, itemUid?: string, expectedRecordUid?: string, draftScope?:string): Promise<void> {
      return await this.record.removeLongArticleDraft(sourceRef, itemUid, expectedRecordUid, draftScope)
    }
  async uploadLocalFile(
      filePath: string,
      metadata: { size: number; sha256: string; mimeType: string; fileName: string; fileKind: 1 | 2 | 3 | 4 },
      options: { expectedUserId?: number; signal?: AbortSignal } = {},
    ): Promise<ArkmeUploadedAsset> {
      return await this.media.uploadLocalFile(filePath, metadata, options)
    }
  async fetchMedia(
      mediaRef: string,
      range?: string,
      signal?: AbortSignal,
      method: 'GET' | 'HEAD' = 'GET',
    ): Promise<{ response: Response; descriptor: ArkmeMediaDescriptor }> {
      return await this.media.fetchMedia(mediaRef, range, signal, false, method)
    }
  async sendDirectText(
      recipientArkmeId: string,
      textContent: string,
      options: {
        recordUid?: string
        relationUid?: string
        sendAtMillis?: number
        signal?: AbortSignal
      } = {},
    ): Promise<ArkmeDirectTextSendResult> {
      const session = await this.runtime.requireSession()
      const recipient = recipientArkmeId.trim()
      if (recipient === '') {
        throw new ArkmePluginError('direct-recipient-invalid', '接收方 Arkme ID 不能为空', false)
      }
      const text = textContent.trim()
      if (text === '' || text.length > this.runtime.config.maxTextLength) {
        throw new ArkmePluginError('direct-text-invalid', '发送内容为空或超过长度限制', false)
      }
      const recordUid = options.recordUid?.trim() || randomUUID()
      const relationUid = options.relationUid?.trim() || randomUUID()
      const sendAtMillis = options.sendAtMillis ?? Date.now()
      if (!Number.isSafeInteger(sendAtMillis) || sendAtMillis <= 0) {
        throw new ArkmePluginError('direct-send-at-invalid', '发送时间无效', false)
      }
      const result = await this.runtime.authenticatedChatPost<Record<string, unknown>>(
        '/api/v1/chats/agent/records/send',
        {
          recipient_jotmo_id: recipient,
          record_uid: recordUid,
          rel_uid: relationUid,
          text_content: text,
          creation_source: 1,
          send_at: sendAtMillis,
        },
        session,
        options.signal,
      )
      const chatSessionUid = stringValue(result.chat_session_uid).trim()
      const sequence = numberValue(result.seq)
      const targetKind = stringValue(result.target_kind).trim()
      if (chatSessionUid === '' || !Number.isSafeInteger(sequence) || sequence <= 0 || targetKind !== 'direct') {
        throw new ArkmePluginError('direct-send-response-invalid', 'Chat Agent 发送返回了无效响应', true, 502)
      }
      const responseRecordUid = stringValue(result.record_uid).trim() || recordUid
      const responseRelationUid = stringValue(result.rel_uid).trim() || relationUid
      void this.arko.agentSourceDisplayName(session)
      return {
        recipientArkmeId: recipient,
        chatSessionUid,
        recordUid: responseRecordUid,
        relationUid: responseRelationUid,
        sequence,
        targetKind: 'direct',
      }
    }
  async reportMessagePreparing(
    sourceRef: string, prepareAtMillis: number, options: { signal?: AbortSignal } = {},
  ): Promise<void> {
    await this.writeMessagePreparing(sourceRef, prepareAtMillis, false, options.signal)
  }

  async cancelMessagePreparing(
    sourceRef: string, cancelAtMillis: number, options: { signal?: AbortSignal } = {},
  ): Promise<void> {
    await this.writeMessagePreparing(sourceRef, cancelAtMillis, true, options.signal)
  }

  private async writeMessagePreparing(
    sourceRef: string, stateAtMillis: number, cancel: boolean, signal?: AbortSignal,
  ): Promise<void> {
    if (!Number.isSafeInteger(stateAtMillis) || stateAtMillis <= 0
      || !Number.isSafeInteger(stateAtMillis + 5_000)) {
      throw new ArkmePluginError('message-preparing-time-invalid', '正在输入时间无效', false, 400)
    }
    signal?.throwIfAborted()
    const session = await this.runtime.requireSession()
    const source = await this.source.openSourceRef(sourceRef, session.userId)
    if (source.kind !== 'private_chat' && source.kind !== 'group_chat') {
      throw new ArkmePluginError('message-preparing-unsupported', '当前会话不支持正在输入', false, 400)
    }
    const activeSession = await this.runtime.sessionStore.read()
    if (activeSession?.userId !== session.userId) {
      throw new ArkmePluginError('source-ref-invalid', 'Arkme 数据源引用无效', false, 400)
    }
    const now = Date.now()
    // Browser and Host share the device clock. Reject forged future versions that
    // would suppress legitimate hints or extend their lifetime on native clients.
    if (stateAtMillis > now + 5_000) {
      throw new ArkmePluginError('message-preparing-time-invalid', '正在输入时间无效', false, 400)
    }
    const remainingMillis = stateAtMillis + 5_000 - now
    if (!cancel && remainingMillis <= 0) {
      throw new ArkmePluginError('message-preparing-expired', '正在输入状态已过期', false, 400)
    }
    const controller = new AbortController()
    const abort = () => { controller.abort(signal?.reason) }
    signal?.addEventListener('abort', abort, { once: true })
    if (signal?.aborted === true) abort()
    // The existing request coordinator may queue this mutation. Abort at its lease deadline, not after admission.
    const timer = setTimeout(() => { controller.abort() }, cancel ? 5_000 : Math.min(5_000, remainingMillis))
    try {
      await this.sourceChatPost(source,
        cancel ? '/api/v1/chats/messages/preparing/cancel' : '/api/v1/chats/messages/preparing',
        { chat_session_uid: source.ownerRef, ...(cancel ? { cancel_at: stateAtMillis }
          : { prepare_at: stateAtMillis, expire_at: stateAtMillis + 5_000 }) },
        // Optional presence must neither extend its lease into credential refresh
        // nor publish a cooldown that blocks ordinary Chat actions.
        session, controller.signal, { publishServiceCooldown: false, refreshOnUnauthorized: false },
      )
    } finally {
      clearTimeout(timer)
      signal?.removeEventListener('abort', abort)
    }
  }

  async markSourceRead(
    sourceRef: string,
    readSequence: number,
    options: { signal?: AbortSignal } = {},
  ): Promise<ArkmeSourceReadResult> {
      const session = await this.runtime.requireSession()
      const source = await this.source.openSourceRef(sourceRef, session.userId)
      if (source.kind !== 'private_chat' && source.kind !== 'group_chat') {
        throw new ArkmePluginError('source-read-unsupported', '当前数据源不支持聊天已读', false)
      }
      if (!Number.isSafeInteger(readSequence) || readSequence <= 0) {
        throw new ArkmePluginError('source-read-sequence-invalid', '聊天已读游标无效', false)
      }
      options.signal?.throwIfAborted()
      if (this.readRecovery && !source.groupDelegation) {
        const result = await waitForSharedRequest(this.readRecovery.submit({ scope: `${this.runtime.config.environment}:${session.userId}`,
          chatUid: source.ownerRef, kind: source.kind }, readSequence, (intent, signal) =>
          this.advanceChatReadCursor(sourceRef, source.ownerRef, intent.readSequence, session, signal, intent)), options.signal)
        return { ...result, sourceRef }
      }
      return await this.advanceChatReadCursor(sourceRef, source.ownerRef, readSequence, session, options.signal)
    }

  private async advanceChatReadCursor(
    sourceRef: string,
    chatSessionUid: string,
    readSequence: number,
    session: ArkmeSessionCredentials,
    signal?: AbortSignal,
    identity?: { readAt: number; ackId: string },
  ): Promise<ArkmeSourceReadResult> {
      if (!Number.isSafeInteger(readSequence) || readSequence <= 0) {
        throw new ArkmePluginError('source-read-sequence-invalid', '聊天已读游标无效', false)
      }
      const source = await this.source.openSourceRef(sourceRef, session.userId)
      const finishRead = this.realtime.beginLocalReadCursor(session.userId, chatSessionUid, readSequence)
      let confirmedSequence: number | undefined
      try {
        const data = await this.sourceChatPost<Record<string, unknown>>(source,
          '/api/v1/chats/cursor/update',
          {
            chat_session_uid: chatSessionUid,
            read_seq: readSequence,
            read_at: identity?.readAt ?? Date.now(),
            client_ack_id: identity?.ackId ?? randomUUID(),
            reason: 'arkme_dsh_open_chat',
          },
          session,
          signal,
        )
        signal?.throwIfAborted()
        const responseSessionUid = stringValue(data.chat_session_uid).trim()
        const responseUserId = numberValue(data.user_id)
        const snapshot = objectValue(data.unread_snapshot)
        // The snapshot is read after the cursor write and can include another device's newer read.
        const attention = chatUnreadMentionState(snapshot) === undefined ? data : snapshot
        const hasUnreadMention = chatUnreadMentionState(attention)
        const mention = source.kind === 'group_chat' && hasUnreadMention !== undefined
          ? { hasUnreadMention, unreadMentionKind: hasUnreadMention ? chatUnreadMentionKind(attention) : undefined }
          : undefined
        const effectiveReadSequence = numberValue(snapshot.read_seq ?? data.effective_read_seq)
        const readAt = numberValue(data.read_at)
        const sessionLastSequence = numberValue(data.session_last_seq)
        const unreadCount = numberValue(data.unread_count)
        if (responseSessionUid !== chatSessionUid || responseUserId !== session.userId
          || !Number.isSafeInteger(effectiveReadSequence)
          || effectiveReadSequence < readSequence || !Number.isSafeInteger(readAt) || readAt <= 0
          || !Number.isSafeInteger(sessionLastSequence) || sessionLastSequence < effectiveReadSequence
          || !Number.isSafeInteger(unreadCount) || unreadCount < 0) {
          throw new ArkmePluginError('source-read-ack-invalid', '聊天已读响应不完整', true, 502)
        }
        const sourceKey = await this.source.chatDirectorySourceKey(session.userId, chatSessionUid)
        if (identity && (await this.runtime.accountScopedSession())?.userId !== session.userId) {
          throw new ArkmePluginError('source-read-account-changed', '账号已切换', false, 409)
        }
        signal?.throwIfAborted()
        const cacheKey = `${String(session.userId)}:${chatSessionUid}`
        const cached = this.source.cachedChatSourceByKey(cacheKey)
        const delegatedPartialPersonalRead = Boolean(source.groupDelegation) && cached !== undefined
          && !(unreadCount === 0 && effectiveReadSequence >= sessionLastSequence)
        if (cached !== undefined) {
          const canApplyCounts = !source.groupDelegation || (unreadCount === 0 && effectiveReadSequence >= sessionLastSequence)
          if ((cached.readSequence ?? 0) <= effectiveReadSequence && (cached.latestSequence ?? 0) <= sessionLastSequence) {
            this.source.setChatSourceByKey(cacheKey, {
              ...cached,
              readSequence: effectiveReadSequence,
              latestSequence: sessionLastSequence,
              ...(canApplyCounts
                ? { unreadCount, ...(unreadCount <= 0 ? { hasUnreadMention: false, unreadMentionKind: undefined } : mention) }
                : {}),
            })
          }
        }
        const delegatedSourceKey = source.groupDelegation ? await this.source.sourceScopeKey(source) : undefined
        this.realtime.emitChatClientEvent({
          type: 'read-ack',
          revision: this.realtime.nextChatClientRevision(),
          sourceRef: source.groupDelegation && cached?.sourceRef ? cached.sourceRef : sourceRef,
          ...(source.kind === 'private_chat' || source.kind === 'group_chat' ? { sourceKind: source.kind } : {}),
          sourceKey,
          ...(source.groupDelegation ? {
            delegated: true,
            ...(source.groupDelegation.workspace?.jotmoId ? { teamJotmoId: source.groupDelegation.workspace.jotmoId } : {}),
            ...(delegatedSourceKey ? { delegatedSourceKey } : {}),
          } : {}),
          effectiveReadSequence,
          unreadCount,
          latestSequence: sessionLastSequence,
          ...(mention ? { mention } : {}),
        })
        if (delegatedPartialPersonalRead) {
          // Dual-membership partial delegated read: schedule a personal display-snapshot refresh so the personal
          // directory receives authoritative personal-scope unreadCount and mention without copying team counts.
          this.realtime.scheduleChatSessionProjection(chatSessionUid, sessionLastSequence, undefined, false)
        }
        void this.realtime.refreshAttentionSummary()
        confirmedSequence = effectiveReadSequence
        return { sourceRef, effectiveReadSequence, unreadCount, latestSequence: sessionLastSequence, ...(mention ? { mention } : {}) }
      } finally { finishRead(confirmedSequence) }
    }
  async chatSourceFromBundle(
      bundle: Record<string, unknown>,
      session: ArkmeSessionCredentials,
      cached: ArkmeSourceItem | undefined,
      timelineItems: ArkmeTimelineItem[],
    ): Promise<ArkmeSourceItem> {
      return await this.source.chatSourceFromBundle(bundle, session, cached, timelineItems)
    }

  private async timelineMentionTargets(
    record: Record<string, unknown>,
    payload: Record<string, unknown>,
    viewerUserId: number,
    chatSessionUid: string,
  ): Promise<ArkmeTimelineMentionTarget[] | undefined> {
    const metadata = arkmeMentionMetadataFromRecord(record, payload)
    const targets: ArkmeTimelineMentionTarget[] = []
    for (const rawMention of listValue(metadata.human_mentions ?? metadata.humanMentions)) {
      const mention = objectValue(rawMention)
      const startIndex = integerLikeValue(mention.start_index ?? mention.startIndex)
      const length = integerLikeValue(mention.length)
      const displayName = stringValue(mention.display_name_snapshot ?? mention.displayNameSnapshot).trim()
      const userId = integerLikeValue(mention.user_id ?? mention.userId)
      if (startIndex < 0 || length < 2 || displayName === '') continue
      if (userId === 0) {
        targets.push({ kind: 'all', startIndex, length, displayName })
        continue
      }
      if (userId > 0) {
        targets.push({
          kind: 'member',
          startIndex,
          length,
          displayName,
          memberRef: await this.sealChatMemberRef(viewerUserId, chatSessionUid, userId),
        })
      }
    }
    for (const rawMention of listValue(metadata.bot_mentions ?? metadata.botMentions)) {
      const mention = objectValue(rawMention)
      const startIndex = integerLikeValue(mention.start_index ?? mention.startIndex)
      const length = integerLikeValue(mention.length)
      const displayName = stringValue(mention.display_name_snapshot ?? mention.displayNameSnapshot).trim()
      const botRef = stringValue(mention.bot_uid ?? mention.botUid).trim()
      if (startIndex < 0 || length < 2 || displayName === '' || botRef === '') continue
      targets.push({ kind: 'bot', startIndex, length, displayName, botRef,
        botDirectoryKey: arkmeBotDirectoryKey(viewerUserId, botRef, await this.runtime.stateStore.uniqueCode()) })
    }
    for(const raw of listValue(metadata.team_mentions)) {
      const m=objectValue(raw),startIndex=integerLikeValue(m.start_index),length=integerLikeValue(m.length),displayName=stringValue(m.display_name_snapshot)
      if(startIndex>=0&&length>=2&&displayName&&recordOwnerId(m.team_id))targets.push({kind:'team',startIndex,length,displayName})
    }
    targets.sort((left, right) => left.startIndex - right.startIndex)
    return targets.length === 0 ? undefined : targets
  }

  private async resolveTimelineHumanAvatarSnapshot(
    session: ArkmeSessionCredentials,
    senderUserId: number,
    relation: Record<string, unknown>,
    payload: Record<string, unknown>,
    sendAtMillis: number,
    historicalAvatarsToPrefetch: Array<{ ownerUserId: number; avatarRef: string }>,
  ): Promise<{ avatarRef: string; avatarSnapshot: true } | undefined> {
    const rawSnapshotAvatar = firstHistoricalAvatarSnapshotRef(
      relation.sender_avatar_url,
      objectValue(relation.extra).sender_avatar_url,
      objectValue(payload.sender_snapshot).avatar,
      payload.avatar,
    )
    if (rawSnapshotAvatar === '') return undefined
    if (senderUserId === session.userId) {
      this.profile.observeSelfMessageAvatarSnapshot?.(session, rawSnapshotAvatar, sendAtMillis)
    }
    const sealedHistorical = typeof this.profile.sealHistoricalAvatarRef === 'function'
      ? await this.profile.sealHistoricalAvatarRef(session.userId, senderUserId, rawSnapshotAvatar).catch(() => undefined)
      : undefined
    if (sealedHistorical === undefined) return undefined
    historicalAvatarsToPrefetch.push({ ownerUserId: senderUserId, avatarRef: rawSnapshotAvatar })
    return { avatarRef: sealedHistorical, avatarSnapshot: true }
  }

  async chatTimelineItems(
      data: Record<string, unknown>,
      session: ArkmeSessionCredentials,
      chatSessionUid: string,
      projectedSourceKind?: 'private_chat' | 'group_chat',
      bundle?: Record<string, unknown>,
      signal?: AbortSignal,
      options: { prefetchHistoricalAvatars?: boolean; backgroundMediaProjection?: boolean } = {},
    ): Promise<ArkmeTimelineItem[]> {
      const items: ArkmeTimelineItem[] = []
      const historicalAvatarsToPrefetch: Array<{ ownerUserId: number; avatarRef: string }> = []
      const botProfiles = await this.timelineBotDisplayProfiles(listValue(data.items), session, chatSessionUid, projectedSourceKind, signal, bundle)
      const signingKey = await this.runtime.stateStore.uniqueCode()
      const sourceKind = projectedSourceKind
      for (const raw of listValue(data.items)) {
        signal?.throwIfAborted()
        const item = objectValue(raw)
        const relation = timelineSenderRelation(item)
        const record = objectValue(item.record)
        const payload = objectValue(record.payload)
        const uid = stringValue(relation.record_uid ?? payload.record_uid).trim()
        if (uid === '') continue
        const senderUserId = integerLikeValue(relation.sender_user_id)
        const isBot = timelineSenderIsBot(relation)
        const isMe = !isBot && senderUserId === session.userId
        const relationUid = stringValue(relation.rel_uid ?? relation.relUid).trim()
        const recordOwnerUserId = chatRecordOwnerUserId(relation, record, payload, senderUserId)
        const quickNoteDetailsSupported = chatTimelineItemSupportsQuickNoteDetails(relation, recordOwnerUserId)
        const aiPolish = this.aiPolish.timelineAiPolish(record, payload)
        const sendAtMillis = numberValue(relation.attach_at ?? payload.send_at)
        const forwardRecords = await this.chatForwardRecordsPreview(item, session.userId, sendAtMillis)
        const sharedRecording = this.withSharedRecordingDetailRef(this.chatSharedRecordingPreview(item), {
          viewerUserId: session.userId,
          chatSessionUid,
          relationUid,
          recordOwnerUserId,
          recordUid: uid,
          senderUserId: integerLikeValue(relation.sender_user_id),
          sequence: integerLikeValue(relation.seq),
          signingKey,
        })
        const rawAgentSource = timelineAgentSource(relation, record, payload)
        const agentSource = isMe
          ? this.arko.currentUserAgentSourceFallback(session.userId, rawAgentSource)
          : rawAgentSource
        const mediaRefresh = chatSessionUid !== '' && relationUid !== '' && recordOwnerUserId !== 0
          ? { kind: 'chat' as const, chatSessionUid, recordUid: uid, recordOwnerUserId, relationUid }
          : undefined
        const contentBlocks = this.media.richContentBlocks(
          item,
          session.userId,
          [],
          undefined,
          mediaRefresh,
          options.backgroundMediaProjection === true ? { background: true } : undefined,
        )
        const extensionSource = chatSessionUid !== ''
          ? { kind: sourceKind ?? 'private_chat', ownerRef: chatSessionUid } as ArkmeSourceRefPayload
          : undefined
        const extensionProjection = this.timelineExtensionProjection(
          item,
          session.userId,
          botProfiles,
          extensionSource,
          undefined,
          undefined,
          options.backgroundMediaProjection === true,
        )
        const conversationPreview = arkmeChatConversationPreview(item, session.userId)
        const callRecord = await this.callHistory.timelineCallRecord(item, session.userId)
        const senderName = this.timelineSenderName(relation, botProfiles)
        const mentions = await this.timelineMentionTargets(record, payload, session.userId, chatSessionUid)
        const mentionsViewer = !isMe
          && arkmeMentionMetadataMentionsViewer(record, payload, session.userId)
        const humanAvatar = !isBot && senderUserId > 0
          ? (
            await this.resolveTimelineHumanAvatarSnapshot(
              session, senderUserId, relation, payload, sendAtMillis, historicalAvatarsToPrefetch,
            )
            ?? { avatarRef: await this.profile.sealProfileImageRef(session.userId, senderUserId) }
          )
          : undefined
        items.push({
          ...(numberValue(record.status) === 1 ? recordDeletionCapability({ userId: session.userId, sourceKind: sourceKind ?? '', sourceOwnerRef: chatSessionUid,
            recordUid: uid, recordVersion: numberValue(payload.version), recordOwnerUserId: numberValue(payload.owner_user_id),
            isMe: senderUserId === session.userId, status: numberValue(payload.status) }, signingKey) : {}),
          itemUid: uid,
          ...(relationUid === '' ? {} : {
            timelineEventId: chatTimelineEventId(signingKey, session.userId, this.runtime.config.environment, chatSessionUid, `message:${chatSessionUid}:${relationUid}`),
            timelineOrderTie: relationUid,
            ...(recordOwnerUserId !== 0 ? { recordOwnerUserId } : {}),
            timelineItemKey: await this.source.chatTimelineItemKey(session.userId, chatSessionUid, relationUid),
          }),
          ...(sourceKind !== 'group_chat' || relationUid === '' || isMe ? {} : {
            messageRef: this.sealMessageRef(session.userId, chatSessionUid, relationUid, signingKey),
            messageWithdrawalRef: this.sealMessageWithdrawalRef(
              session.userId, chatSessionUid, relationUid, signingKey,
            ),
          }),
          ...(relationUid === '' ? {} : {
            messageActionRef: this.sealMessageActionRef(this.messageActionRefPayload({
              sourceKind: 'chat_relation',
              userId: session.userId,
              sourceOwnerRef: chatSessionUid,
              chatSessionUid,
              relationUid,
              recordOwnerUserId,
              recordUid: uid,
              senderUserId: recordOwnerId(relation.sender_user_id),
              senderName,
              title: stringValue(payload.title),
              textContent: stringValue(payload.text_content),
              textFormat: isBot ? 'markdown' : arkmeRecordTextFormat(payload),
              sendAtMillis,
              sourceSequence: numberValue(relation.seq),
              templateKind: numberValue(payload.template_kind),
              displayKind: numberValue(payload.display_kind),
              contentBlocks,
            }), signingKey),
          }),
          ...(quickNoteDetailsSupported ? {} : { quickNoteDetailsSupported: false }),
          ...(!isBot && senderUserId > 0 ? { memberRef: await this.sealChatMemberRef(session.userId, chatSessionUid, senderUserId) } : {}),
          senderName,
          ...(agentSource === undefined ? {} : { agentSource }),
          ...(isBot ? { senderKind: 'bot' as const } : {}),
          ...(isBot && timelineSenderBotUid(relation) ? {
            senderBotDirectoryKey: arkmeBotDirectoryKey(session.userId, timelineSenderBotUid(relation), signingKey),
          } : {}),
          ...(isBot ? this.timelineBotAvatar(relation, botProfiles, session.userId)
            : humanAvatar ?? {}),
          isMe,
          ...(isBot && senderUserId === session.userId ? { isIncomingForRead: false } : {}),
          ...(callRecord === undefined ? {} : { callRecord }),
          ...(mentionsViewer ? { mentionsViewer: true } : {}),
          ...(mentions === undefined ? {} : { mentions }),
          sendAtMillis,
          title: stringValue(payload.title),
          textContent: stringValue(payload.text_content),
          textFormat: arkmeRecordTextFormat(payload),
          ...(conversationPreview === '' ? {} : { conversationPreview }),
          status: numberValue(record.status),
          ...(relation.audit_status === undefined || relation.audit_status === null ? {} : { auditStatus: numberValue(relation.audit_status) }),
          sequence: numberValue(relation.seq),
          ...(numberValue(record.version ?? payload.version) > 0 ? { recordVersion: numberValue(record.version ?? payload.version) } : {}),
          ...(aiPolish === undefined ? {} : { aiPolish }),
          ...(recordManualEditFact(item) === undefined ? {} : { hasManualEdit: recordManualEditFact(item) }),
          ...(forwardRecords === undefined ? {} : { forwardRecords }),
          ...(sharedRecording === undefined ? {} : { sharedRecording }),
          ...(extensionProjection === undefined ? {} : extensionProjection),
          templateKind: numberValue(payload.template_kind),
          displayKind: numberValue(payload.display_kind),
          ...(numberValue(payload.display_kind) === 2 ? (() => {
            const mailCard = parseArkmeMailCardMetadata(payload)
            return mailCard ? { mailCard } : {}
          })() : {}),
          contentBlocks,
          ...(this.media.recordMediaUnavailable(item, contentBlocks) ? { mediaUnavailable: true } : {}),
          ...(this.media.recordMediaUnavailable(item, contentBlocks, true) ? { attachmentSnapshotUnavailable: true } : {}),
        })
      }
      if (historicalAvatarsToPrefetch.length > 0 && options.prefetchHistoricalAvatars !== false) {
        this.profile.prefetchHistoricalAvatars?.(historicalAvatarsToPrefetch, session)
      }
      this.hydrateTimelineExtensionParents(items)
      return items
    }

  async relatedQuickNoteLocator(
      sourceRef: string,
      messageActionRef: string,
    ): Promise<ArkmeRelatedQuickNoteSourceLocator> {
      const session = await this.runtime.requireSession()
      const normalizedSourceRef = sourceRef.trim()
      const source = await this.source.openSourceRef(normalizedSourceRef, session.userId)
      const reference = await this.openMessageActionRef(messageActionRef, session.userId, source)
      const ownerUserId = reference.recordOwnerUserId !== 0
        ? reference.recordOwnerUserId
        : reference.senderUserId
      if (recordOwnerId(ownerUserId) === 0) {
        throw new ArkmePluginError('related-quick-note-source-invalid', '当前快记缺少作者定位，请刷新后重试', false, 409)
      }
      return {
        viewerUserId: session.userId,
        sourceRef: normalizedSourceRef,
        sourceOwnerRef: source.ownerRef,
        contextType: reference.sourceKind === 'chat_relation' ? 'chat' : 'record',
        recordUid: reference.recordUid,
        recordOwnerUserId: ownerUserId,
        chatSessionUid: reference.sourceKind === 'chat_relation' ? reference.chatSessionUid : '',
      }
    }
  async chatForwardRecordsPreview(
    raw: unknown,
    viewerUserId: number,
    fallbackCreatedAtMillis: number,
    source?: ArkmeChatMediaSource,
  ): Promise<ArkmeTimelineItem['forwardRecords'] | undefined> {
    return await projectForwardRecordsWithAvatars(this.media.recordContentPayload(raw), viewerUserId,
      fallbackCreatedAtMillis, this.media, this.profile, source)
  }

  chatSharedRecordingPreview(raw: unknown): ArkmeTimelineItem['sharedRecording'] | undefined {
    const contentPayload = this.media.recordContentPayload(raw)
    const direct = this.sharedRecordingPreviewFromPayload(contentPayload)
    if (direct !== undefined) return direct

    const root = objectValue(raw)
    const relation = objectValue(root.relation)
    const relationPayload = parsedObject(
      relation.render_content_payload ?? relation.renderContentPayload
        ?? root.render_content_payload ?? root.renderContentPayload,
    )
    const relationDirect = this.sharedRecordingPreviewFromPayload(relationPayload)
    if (relationDirect !== undefined) return relationDirect
    const relationRenderKind = stringValue(relationPayload.render_kind ?? relationPayload.renderKind).trim()
    if (relationRenderKind !== 'shared_recording_memory') return undefined

    const record = objectValue(root.record)
    const recordPayload = parsedObject(record.payload)
    const recordPayloadContent = parsedObject(recordPayload.content_payload ?? recordPayload.contentPayload)
    const recordContentPayload = parsedObject(record.content_payload ?? record.contentPayload)
    const rootPayload = parsedObject(root.payload)
    const rootContentPayload = parsedObject(root.content_payload ?? root.contentPayload)
    const candidates = [
      contentPayload,
      recordPayload,
      recordPayloadContent,
      recordContentPayload,
      rootPayload,
      rootContentPayload,
    ]
    for (const candidate of candidates) {
      const body = objectValue(candidate.shared_recording ?? candidate.sharedRecording)
      const payload = Object.keys(body).length === 0 ? candidate : body
      if (!this.sharedRecordingSourceDigestCompatible(payload, relationPayload)) continue
      const projection = this.sharedRecordingPreviewFromPayload({
        ...payload,
        ...relationPayload,
        render_kind: 'shared_recording_memory',
      })
      if (projection !== undefined) return projection
    }
    return undefined
  }

  private sharedRecordingParticipantsFromPayload(payload: Record<string, unknown>): ArkmeSharedRecordingParticipant[] {
    const participants = listValue(payload.participants)
    const mobileParticipants = listValue(payload.participant_ls ?? payload.participantLs)
    const speakers = listValue(payload.speaker_ls ?? payload.speakerLs ?? payload.speakers)
    const values = participants.length > 0 ? participants : mobileParticipants.length > 0 ? mobileParticipants : speakers
    return values.flatMap(value => {
      if (typeof value === 'string') {
        const displayName = value.trim()
        return displayName === '' ? [] : [{ displayName, role: 0 } satisfies ArkmeSharedRecordingParticipant]
      }
      const participant = objectValue(value)
      const displayName = stringValue(
        participant.display_name ?? participant.displayName
        ?? participant.nick_name ?? participant.nickName
        ?? participant.speaker_name ?? participant.speakerName
        ?? participant.name,
      ).trim()
      if (displayName === '') return []
      const refUserId = integerLikeValue(
        participant.ref_user_id ?? participant.refUserId ?? participant.ref_usr_id ?? participant.refUsrId,
      )
      return [{
        ...(refUserId > 0 ? { refUserId } : {}),
        displayName,
        role: Math.max(0, integerLikeValue(participant.role)),
      } satisfies ArkmeSharedRecordingParticipant]
    })
  }

  private sharedRecordingTranscriptFromPayload(payload: Record<string, unknown>): string {
    const direct = stringValue(
      payload.transcript ?? payload.transcript_text ?? payload.transcriptText
      ?? payload.original_text ?? payload.originalText,
    ).trim()
    if (direct !== '') return direct
    for (const key of ['transcript_ls', 'transcriptLs', 'transcript_segments', 'transcriptSegments', 'asr_ls', 'asrLs']) {
      const lines = listValue(payload[key]).flatMap(value => {
        if (typeof value === 'string') {
          const line = value.trim()
          return line === '' ? [] : [line]
        }
        const segment = objectValue(value)
        const text = stringValue(
          segment.text ?? segment.text_content ?? segment.textContent
          ?? segment.transcript ?? segment.content,
        ).trim()
        if (text === '') return []
        const speakerName = stringValue(
          segment.speaker_name ?? segment.speakerName
          ?? segment.speaker_label ?? segment.speakerLabel
          ?? segment.nick_name ?? segment.nickName
          ?? segment.display_name ?? segment.displayName,
        ).trim()
        return [speakerName === '' ? text : `${speakerName}：${text}`]
      })
      if (lines.length > 0) return lines.join('\n')
    }
    return ''
  }

  private sharedRecordingPreviewFromPayload(payload: Record<string, unknown>, depth = 0): ArkmeTimelineItem['sharedRecording'] | undefined {
    const renderKind = stringValue(payload.render_kind ?? payload.renderKind).trim()
    if (renderKind === 'shared_recording_memory') {
      const sourceDigest = stringValue(payload.source_digest ?? payload.sourceDigest).trim()
      const title = stringValue(payload.title ?? payload.orig_name ?? payload.origName).trim()
      const summary = stringValue(
        payload.summary ?? payload.summary_text ?? payload.summaryText ?? payload.content_summary ?? payload.contentSummary,
      ).trim()
      const displayAtMillis = integerLikeValue(payload.display_at ?? payload.displayAt)
      if (sourceDigest === '' || title === '' || summary === '' || displayAtMillis <= 0) return undefined
      const transcript = this.sharedRecordingTranscriptFromPayload(payload)
      return {
        sourceDigest,
        sharedByUserId: Math.max(0, integerLikeValue(payload.shared_by_user_id ?? payload.sharedByUserId)),
        sharedAtMillis: Math.max(0, integerLikeValue(payload.shared_at ?? payload.sharedAt)),
        displayAtMillis,
        endAtMillis: Math.max(0, integerLikeValue(payload.end_at ?? payload.endAt)),
        timeRangeText: stringValue(payload.time_range_text ?? payload.timeRangeText).trim(),
        title,
        summary,
        ...(transcript === '' ? {} : { transcript }),
        transcriptAvailable: transcript !== '',
        participants: this.sharedRecordingParticipantsFromPayload(payload),
      }
    }
    if (renderKind !== '' || depth >= 4) return undefined
    for (const key of [
      'shared_recording', 'sharedRecording',
      'content_payload', 'contentPayload',
      'record_payload', 'recordPayload',
      'fallback_content_payload', 'fallbackContentPayload',
      'payload', 'extra',
    ]) {
      const nested = parsedObject(payload[key])
      if (Object.keys(nested).length === 0) continue
      const projection = this.sharedRecordingPreviewFromPayload(nested, depth + 1)
      if (projection !== undefined) return projection
    }
    return undefined
  }

  private sharedRecordingSourceDigestCompatible(
    left: Record<string, unknown>,
    right: Record<string, unknown>,
  ): boolean {
    const leftDigest = stringValue(left.source_digest ?? left.sourceDigest).trim()
    const rightDigest = stringValue(right.source_digest ?? right.sourceDigest).trim()
    return leftDigest === '' || rightDigest === '' || leftDigest === rightDigest
  }

  private withSharedRecordingDetailRef(
    recording: ArkmeSharedRecordingPreview | undefined,
    input: {
      viewerUserId: number
      audienceKey?: string
      chatSessionUid: string
      relationUid: string
      recordOwnerUserId: RecordOwnerId
      recordUid: string
      senderUserId: RecordOwnerId
      sequence: number
      signingKey: string
    },
  ): ArkmeSharedRecordingPreview | undefined {
    if (recording === undefined) return undefined
    const recordUid = input.recordUid.trim()
    const recordOwnerUserId = input.recordOwnerUserId !== 0
      ? input.recordOwnerUserId
      : recording.sharedByUserId > 0
        ? recording.sharedByUserId
        : input.senderUserId
    const chatSessionUid = input.chatSessionUid.trim()
    if (chatSessionUid === '' || recordUid === '' || recordOwnerUserId === 0) return recording
    return {
      ...recording,
      detailRef: this.sealSharedRecordingDetailRef({
        version: 1,
        viewerUserId: input.viewerUserId,
        ...(input.audienceKey ? { audienceKey: input.audienceKey } : {}),
        chatSessionUid,
        relationUid: input.relationUid.trim(),
        recordOwnerUserId: recordOwnerId(recordOwnerUserId),
        recordUid,
        sequence: Math.max(0, Math.trunc(input.sequence)),
      }, input.signingKey),
    }
  }

  private sealSharedRecordingDetailRef(payload: ArkmeSharedRecordingDetailRefPayload, signingKey: string): string {
    const encoded = encodeOpaqueJson(payload)
    const signature = createHmac('sha256', signingKey).update(encoded).digest('base64url')
    return `arkme-shared-recording-detail-v1.${encoded}.${signature}`
  }

  private async openSharedRecordingDetailRef(
    detailRef: string,
    expectedViewerUserId: number,
  ): Promise<ArkmeSharedRecordingDetailRefPayload> {
    const parts = detailRef.trim().split('.')
    if (parts.length !== 3 || parts[0] !== 'arkme-shared-recording-detail-v1') {
      throw new ArkmePluginError('shared-recording-detail-ref-invalid', '共享录音详情引用无效，请刷新后重试', false)
    }
    const encoded = parts[1] ?? ''
    const supplied = Buffer.from(parts[2] ?? '', 'base64url')
    const expected = createHmac('sha256', await this.runtime.stateStore.uniqueCode()).update(encoded).digest()
    if (supplied.length !== expected.length || !timingSafeEqual(supplied, expected)) {
      throw new ArkmePluginError('shared-recording-detail-ref-invalid', '共享录音详情引用无效，请刷新后重试', false)
    }
    let parsed: Record<string, unknown>
    try { parsed = objectValue(decodeOpaqueJson(encoded)) }
    catch (error) {
      throw new ArkmePluginError('shared-recording-detail-ref-invalid', '共享录音详情引用无效，请刷新后重试', false, 400, { cause: error })
    }
    const result: ArkmeSharedRecordingDetailRefPayload = {
      ...(parsed.audienceKey === undefined ? {} : { audienceKey: stringValue(parsed.audienceKey) }),
      version: 1,
      viewerUserId: integerLikeValue(parsed.viewerUserId),
      chatSessionUid: stringValue(parsed.chatSessionUid).trim(),
      relationUid: stringValue(parsed.relationUid).trim(),
      recordOwnerUserId: recordOwnerId(parsed.recordOwnerUserId),
      recordUid: stringValue(parsed.recordUid).trim(),
      sequence: Math.max(0, integerLikeValue(parsed.sequence)),
    }
    if ((parsed.audienceKey !== undefined && (!result.audienceKey || result.audienceKey.length > 256)) || parsed.version !== 1 || result.viewerUserId !== expectedViewerUserId || result.chatSessionUid === ''
      || result.recordUid === '' || result.recordOwnerUserId === 0) {
      throw new ArkmePluginError('shared-recording-detail-ref-invalid', '共享录音详情引用与当前账号不匹配，请刷新后重试', false, 403)
    }
    return result
  }

  async calendarSharedRecordingPreview(raw: unknown, session: ArkmeSessionCredentials): Promise<ArkmeSharedRecordingPreview | undefined> {
    // Record stores a strict text envelope without Chat's relation-only render_kind.
    // Recognize that documented shape explicitly instead of requiring a chat card DTO.
    const payload = this.media.recordContentPayload(raw)
    const snapshot = objectValue(payload.shared_recording)
    const canonical = integerLikeValue(payload.payload_kind) === 1 && integerLikeValue(payload.schema_version) === 1
      && integerLikeValue(payload.text_state) === 1 && integerLikeValue(snapshot.schema_version) === 1
      && integerLikeValue(snapshot.shared_by_user_id) > 0
      ? this.sharedRecordingPreviewFromPayload({ ...snapshot, render_kind: 'shared_recording_memory' }) : undefined
    const recording = canonical ?? this.chatSharedRecordingPreview(raw)
    if (!recording) return undefined
    const item = objectValue(raw), core = objectValue(item.record_core), chat = objectValue(item.chat_core)
    // The detail endpoint checks the live Chat relation, even for a calendar-visible Record.
    const { transcript: _transcript, ...summary } = recording
    const signingKey = await this.runtime.stateStore.uniqueCode()
    if ((await this.runtime.requireSession()).userId !== session.userId) throw new ArkmePluginError('account-changed', '账号已变化，请重新打开日历', false, 409)
    return this.withSharedRecordingDetailRef(summary, {
      viewerUserId: session.userId,
      chatSessionUid: stringValue(chat.chat_session_uid || core.origin_container_ref),
      recordUid: stringValue(item.record_uid ?? core.record_uid),
      recordOwnerUserId: recordOwnerId(core.owner_user_id ?? item.owner_user_id),
      senderUserId: recordOwnerId(core.creator_user_id ?? item.creator_user_id),
      relationUid: '', sequence: 0,
      signingKey,
    })
  }

  async sharedRecordingDetail(
    detailRef: string,
    options: { sourceRef?: string; signal?: AbortSignal } = {},
  ): Promise<ArkmeSharedRecordingPreview> {
    const session = await this.runtime.requireSession()
    const reference = await this.openSharedRecordingDetailRef(detailRef, session.userId)
    const source = await this.scopedMessageSource(reference, session, options.sourceRef)
    const read = (path:string, body:Record<string,unknown>, actor:ArkmeSessionCredentials, signal?:AbortSignal, options?:Parameters<ServiceRuntime['authenticatedChatPost']>[4]) => source ? this.sourceChatPost<Record<string,unknown>>(source,path,body,actor,signal,options) : this.runtime.authenticatedChatPost<Record<string,unknown>>(path,body,actor,signal,options)
    const data = await read(
      '/api/v1/chats/records/detail',
      {
        chat_session_uid: reference.chatSessionUid,
        record_uid: reference.recordUid,
        record_owner_user_id: reference.recordOwnerUserId,
        ...(reference.relationUid === '' ? {} : { rel_uid: reference.relationUid }),
        ...(reference.sequence <= 0 ? {} : { seq: reference.sequence }),
      },
      session,
      options.signal,
      {
        lane: 'interactive-read',
        key: `shared-recording-detail:${reference.chatSessionUid}:${reference.recordUid}:${String(reference.sequence)}`,
        cacheMs: 0,
        failureCooldownMs: 2_000,
      },
    )
    options.signal?.throwIfAborted()
    if ((await this.runtime.requireSession()).userId !== session.userId) throw new ArkmePluginError('account-changed', '账号已变化，请重新读取共享录音', false, 409)
    const projection = this.chatSharedRecordingPreview(objectValue(data.item)) ?? this.chatSharedRecordingPreview(data)
    if (projection === undefined) {
      throw new ArkmePluginError('shared-recording-detail-unavailable', '共享录音详情暂时无法读取，请稍后重试', true, 502)
    }
    return { ...projection, detailRef }
  }

  async messageSnapshotDetail(
    sourceRef: string,
    actionRef: string,
    options: { signal?: AbortSignal; includeAttachments?: boolean } = {},
  ): Promise<ArkmeMessageSnapshotDetail> {
    const session = await this.runtime.requireSession()
    const source = await this.source.openSourceRef(sourceRef, session.userId)
    const isChatSource = source.kind === 'private_chat' || source.kind === 'group_chat'
    const isRecordSource = source.kind === 'send_to_self' || source.kind === 'default_category' || source.kind === 'topic'
    if (!isChatSource && !isRecordSource) {
      throw new ArkmePluginError('message-snapshot-source-unsupported', '当前对话暂不支持读取完整快记详情', false, 400)
    }
    // The detail endpoint is scoped to a concrete chat relation, not only to a
    // record uid.  Use the account-bound action reference that was issued with
    // the timeline item, so the UI cannot accidentally lose (or forge) the
    // relation and owner identities that Flutter sends to this endpoint.
    const reference = await this.openMessageActionRef(actionRef, session.userId, source)
    if (reference.recordUid === '') {
      throw new ArkmePluginError('message-snapshot-record-invalid', '快记记录身份无效，请刷新后重试', false, 400)
    }
    if (reference.senderUserId !== session.userId && !(options.includeAttachments && isChatSource && reference.sourceKind === 'chat_relation')) {
      throw new ArkmePluginError('message-snapshot-not-owned', '只能查看自己发送的快记详情', false, 403)
    }
    const recordOwnerUserId = reference.recordOwnerUserId !== 0
      ? reference.recordOwnerUserId
      : reference.senderUserId
    if (recordOwnerUserId === 0) {
      throw new ArkmePluginError('message-snapshot-owner-missing', '快记记录归属暂时无法确认，请刷新后重试', true, 502)
    }
    if (reference.sourceKind === 'record') {
      if (!isRecordSource) {
        throw new ArkmePluginError('message-snapshot-record-invalid', '快记记录身份与当前来源不匹配，请刷新后重试', false, 400)
      }
      return this.hydratedMessageSnapshotDetail(reference, session, options)
    }
    if (!isChatSource || reference.relationUid === '') {
      throw new ArkmePluginError('message-snapshot-record-invalid', '快记记录身份无效，请刷新后重试', false, 400)
    }
    const data = await this.sourceChatPost<Record<string, unknown>>(source,
      '/api/v1/chats/records/detail',
      {
        chat_session_uid: reference.chatSessionUid,
        record_uid: reference.recordUid,
        record_owner_user_id: recordOwnerUserId,
        rel_uid: reference.relationUid,
        ...(reference.sourceSequence <= 0 ? {} : { seq: reference.sourceSequence }),
      },
      session,
      options.signal,
      {
        lane: 'interactive-read',
        key: `message-snapshot-detail:${reference.chatSessionUid}:${reference.relationUid}:${reference.recordUid}:${String(reference.sourceSequence)}`,
        failureCooldownMs: 1_000,
      },
    )
    // This is the same mounted-record response used by the Flutter client.
    // It establishes the chat relation identity before the owner-record
    // hydration below supplies the full memory snapshot fields.
    const chatRaw = objectValue(data.item)
    if (Object.keys(chatRaw).length === 0) {
      throw new ArkmePluginError('message-snapshot-detail-unavailable', '完整快记详情暂时无法读取，请稍后重试', true, 502)
    }
    if(source.groupDelegation) {
      const mediaSource=await this.delegatedMediaSource(source,chatRaw)
      const core=objectValue(objectValue(chatRaw.record).payload),relation=objectValue(chatRaw.relation)
      if(stringValue(core.record_uid)!==reference.recordUid||recordOwnerId(core.owner_user_id)!==recordOwnerUserId||relation.rel_uid!==reference.relationUid)throw new ArkmePluginError('message-snapshot-detail-mismatch','快记来源已变化，请重新打开',false,403)
      const detail=snapshotDetailFromChatRaw(chatRaw,{itemUid:reference.recordUid,textContent:'',sendAtMillis:reference.sendAtMillis})
      if(options.includeAttachments) {
        detail.contentBlocks=this.media.richContentBlocks(chatRaw,session.userId,[],mediaSource)
        detail.mediaUnavailable=this.media.recordMediaUnavailable(chatRaw,detail.contentBlocks,true)
      }
      return detail
    }
    if (options.includeAttachments && recordOwnerUserId !== session.userId) {
      // Received notes are readable only through the signed chat relation. Never
      // query the author's private record or capture-context endpoints.
      const record = objectValue(chatRaw.record)
      const core = objectValue(record.payload ?? chatRaw.record_core ?? chatRaw.record)
      if (stringValue(core.record_uid) !== reference.recordUid
        || numberValue(core.owner_user_id) !== recordOwnerUserId
        || stringValue(objectValue(chatRaw.relation).rel_uid) !== reference.relationUid
        || (typeof core.text_content !== 'string' && !(core.text_content == null
          && Array.isArray(objectValue(core.content_payload).media_refs)
          && (objectValue(core.content_payload).media_refs as unknown[]).length > 0))) {
        throw new ArkmePluginError('message-snapshot-detail-unavailable', '完整快记详情身份或正文不完整，请刷新后重试', true, 502)
      }
      const [display] = await this.media.hydrateRecordSnapshotMediaPage([chatRaw], session, {
        chatSessionUid: reference.chatSessionUid, recordUid: reference.recordUid,
        recordOwnerUserId, relationUid: reference.relationUid,
      }, options.signal)
      const contentBlocks = this.media.richContentBlocks(chatRaw, session.userId, display ?? [], undefined, {
        kind: 'chat', chatSessionUid: reference.chatSessionUid, recordUid: reference.recordUid,
        recordOwnerUserId, relationUid: reference.relationUid,
      })
      return {
        ...snapshotDetailFromChatRaw(chatRaw, { itemUid: reference.recordUid, textContent: '', sendAtMillis: reference.sendAtMillis }),
        itemUid: reference.recordUid, title: stringValue(core.title), textContent: stringValue(core.text_content),
        textFormat: arkmeRecordTextFormat(core), contentBlocks,
        mediaUnavailable: this.media.recordMediaUnavailable(chatRaw, contentBlocks, true),
      }
    }
    return this.hydratedMessageSnapshotDetail(reference, session, options, chatRaw)
  }

  async projectRecordRevisionSnapshot(snapshot: Record<string, unknown>, target: import('./record-edit-history-service.js').RecordEditHistoryTarget, signal?: AbortSignal): Promise<import('../record-edit-history.js').ArkmeRecordRevisionSnapshot> {
    const session = await this.runtime.requireSession()
    if (session.userId !== target.viewerUserId || snapshot.record_uid !== target.recordUid) {
      throw new ArkmePluginError('record-edit-history-invalid', '记忆快照与当前消息不一致', false, 403)
    }
    if (target.kind === 'chat' && target.chatAccessRef) {
      const clean={record_uid:target.recordUid,title:snapshot.title,text_content:snapshot.text_content,
        content_payload:snapshot.content_payload,template_kind:snapshot.edited_template_kind,version:snapshot.version}
      const detail=snapshotDetailFromChatRaw(clean,{itemUid:target.recordUid,textContent:stringValue(snapshot.text_content),sendAtMillis:numberValue(snapshot.edit_at)})
      return {...detail,revisionUid:stringValue(snapshot.revision_uid),captureUnavailable:'该版本未提供个人环境信息',
        ...(listValue(objectValue(snapshot.content_payload).media_refs).length ? {mediaUnavailable:true} : {})}
    }
    const original = snapshot.version === 1
    const context = objectValue(snapshot.edit_capture_context ?? (original ? snapshot.capture_context : undefined))
    const raw = { ...snapshot, record_uid: target.recordUid, capture_context: context,
      send_at: snapshot.edit_at, update_at: snapshot.edit_at, status: 1,
      extra: objectValue(snapshot.template_extra ?? snapshot.extra),
      location: context.automatic_location ?? listValue(snapshot.edit_locations)[0] ?? snapshot.location }
    let detail = snapshotDetailFromChatRaw(raw, {
      itemUid: target.recordUid, textContent: stringValue(snapshot.text_content), sendAtMillis: numberValue(snapshot.edit_at),
    })
    // Missing historical metadata never falls back to the current Record.
    const duration = nonNegativeNumberValue(snapshot.record_duration_millis, snapshot.cost_mill_sec)
    const editDuration = nonNegativeNumberValue(snapshot.edit_duration_millis, snapshot.incr_cost_mill_sec)
    const perEditDuration = !original && snapshot.edit_duration_known === true ? editDuration : undefined
    const { recordDurationMillis: _recordDuration, editDurationMillis: _editDuration, ...metadata } = detail
    detail = { ...metadata, durationState: original ? duration === undefined ? 'not-recorded' : 'complete'
      : perEditDuration !== undefined ? 'complete' : editDuration === undefined ? 'not-recorded' : 'partial',
      ...(original && duration !== undefined ? { recordDurationMillis: duration } : {}),
      ...(perEditDuration === undefined ? {} : { editDurationMillis: perEditDuration }),
      ...(Object.keys(context).length ? {} : { captureUnavailable: '该版本未记录设备等环境信息' }),
      ...(!original && Object.keys(context).length === 0 ? { backgroundSound: 'unknown' as const } : {}) }
    const revisionUid = stringValue(snapshot.revision_uid)
    const locationContext = await this.runtime.authenticatedPost<Record<string, unknown>>('/api/v1/records/location/context/get', {
      record_uid: target.recordUid, revision_uid: revisionUid,
    }, session, signal, { lane: 'interactive-read' }).catch(error => { if (signal?.aborted) throw error; return undefined })
    if (locationContext) {
      const identities = [locationContext, objectValue(locationContext.data), snapshotLocationContext(locationContext)]
      for (const identity of identities) {
        if (identity.record_uid !== undefined && identity.record_uid !== target.recordUid
          || identity.revision_uid !== undefined && identity.revision_uid !== revisionUid) throw new ArkmePluginError('record-edit-history-invalid', '历史位置与当前版本不一致', false, 502)
      }
      // Older deployments may ignore revision_uid and return today's context.
      // Only an explicitly revision-bound response may enrich historical facts.
      if (identities.some(identity => identity.record_uid === target.recordUid && identity.revision_uid === revisionUid)) {
        const enriched = snapshotDetailFromChatRaw(mergeSnapshotLocationContext(raw, snapshotLocationContext(locationContext)), {
          itemUid: target.recordUid, textContent: stringValue(snapshot.text_content), sendAtMillis: numberValue(snapshot.edit_at),
        })
        // This read owns location facts only. Re-projecting its merged raw
        // record must not replace the selected edit's duration or capture.
        const { locationCapture, locationLabel, weather, altitudeMeters, movement } = enriched
        detail = { ...detail,
          ...(locationCapture === undefined ? {} : { locationCapture }),
          ...(locationLabel === undefined ? {} : { locationLabel }),
          ...(weather === undefined ? {} : { weather }),
          ...(altitudeMeters === undefined ? {} : { altitudeMeters }),
          ...(movement === undefined ? {} : { movement }) }
      }
    }
    const revisionAtMillis = nonNegativeNumberValue(snapshot.edit_at)
    const captureAtMillis = nonNegativeNumberValue(context.captured_at)
    const completeAtMillis = captureAtMillis && captureAtMillis > 0 ? captureAtMillis : revisionAtMillis
    const versionDuration = original ? duration : perEditDuration
    const recordedStart = original ? nonNegativeNumberValue(snapshot.record_started_at) : undefined
    // An edit timestamp establishes completion, not when typing began.
    const startAtMillis = recordedStart && recordedStart > 0 && completeAtMillis && recordedStart <= completeAtMillis ? recordedStart
      : completeAtMillis && versionDuration !== undefined && completeAtMillis > versionDuration ? completeAtMillis - versionDuration : undefined
    const { startAtMillis: _start, ...versionDetail } = detail
    detail = { ...versionDetail, ...(startAtMillis === undefined ? {} : { startAtMillis }),
      ...(completeAtMillis && completeAtMillis > 0 ? { completeAtMillis } : {}) }
    const nativeRefs = this.media.recordBackgroundSoundRefs(raw)
    const refs = (original || Object.keys(context).length > 0 ? snapshotBackgroundMediaAssets(snapshotBackgroundValuesFromChatRaw(raw)) : []).map(asset => ({
      ...nativeRefs.find(ref => ref.file_asset_uid === asset.fileAssetUid),
      file_asset_uid: asset.fileAssetUid, content_file_role: 4, sort_order: asset.sortOrder,
    }))
    if (refs.length > 0) {
      // Content hydration normally omits ambient tracks. Project only these
      // revision-bound assets as audio for this dedicated playback request.
      const playbackRefs = refs.map(ref => ({ ...ref, content_file_role: 1 }))
      const [displays] = await this.media.hydrateRecordSnapshotMediaPage([{ record_uid: target.recordUid,
        media_display_items: snapshot.media_display_items, content_payload: { media_refs: playbackRefs } }], session, target.kind === 'chat' ? target : undefined, signal)
      const playable = this.media.richContentBlocks({ content_payload: { media_refs: playbackRefs } }, session.userId, displays)
      if (playable.length === refs.length) detail.backgroundSoundPlayback = {
        mediaRefs: playable.map(block => block.mediaRef), amplitudes: snapshotBackgroundAmplitudes(snapshotBackgroundValuesFromChatRaw(raw)),
        ...((detail.editDurationMillis ?? detail.recordDurationMillis ?? 0) > 0 ? { durationSeconds: (detail.editDurationMillis ?? detail.recordDurationMillis)! / 1000 } : {}),
      }
    }
    signal?.throwIfAborted()
    if ((await this.runtime.requireSession()).userId !== target.viewerUserId) throw new ArkmePluginError('record-account-changed', '登录账号已变化，请重新打开', false, 409)
    return { ...detail, revisionUid }
  }

  private async recordCreationSnapshot(recordUid: string, session: ArkmeSessionCredentials, signal?: AbortSignal): Promise<Record<string, unknown> | undefined> {
    // Query version < 2 directly via the (owner, record, version) index so silent refreshes on
    // heavily edited records read at most 1 revision row instead of paging the full history.
    let cursor = 2
    let limit = 1
    for (;;) {
      const page = await this.runtime.authenticatedPost<Record<string, unknown>>('/api/v1/records/revisions/query',
        {record_uid:recordUid,limit,cursor_version:cursor},session,signal)
      if (typeof page.record_uid === 'string' && page.record_uid !== recordUid) throw new ArkmePluginError('message-snapshot-detail-mismatch','快记创建环境身份不一致',false,502)
      for (const row of listValue(page.items)) {
        const item = objectValue(row)
        if (typeof item.record_uid === 'string' && item.record_uid !== recordUid) throw new ArkmePluginError('message-snapshot-detail-mismatch','快记创建环境身份不一致',false,502)
        if (item.version === 1) return item
      }
      const next = numberValue(page.next_cursor_version)
      if (page.has_more !== true || next <= 0 || cursor > 0 && next >= cursor) return undefined
      cursor = next
      limit = 50
    }
  }

  /** Same creation snapshot as the message dialog, without media decoration. */
  async ownedRecordLocationSnapshot(recordUid: string, signal?: AbortSignal) {
    const session = await this.runtime.requireSession()
    const detail = await this.hydratedMessageSnapshotDetail({ recordUid, recordOwnerUserId: session.userId,
      sourceKind: 'record', chatSessionUid: '', relationUid: '', sendAtMillis: 0, textContent: '', title: '' }, session,
    { ...(signal ? { signal } : {}), locationOnly: true })
    return { ...(detail.locationCapture ? { locationCapture: detail.locationCapture } : {}), ...(detail.locationLabel ? { locationLabel: detail.locationLabel } : {}) }
  }

  private async hydratedMessageSnapshotDetail(
    reference: Pick<ArkmeMessageActionRefPayload, 'recordUid' | 'recordOwnerUserId' | 'sourceKind' | 'chatSessionUid' | 'relationUid' | 'sendAtMillis' | 'textContent' | 'title'>,
    session: ArkmeSessionCredentials,
    options: { signal?: AbortSignal; includeAttachments?: boolean; locationOnly?: boolean },
    chatRaw: Record<string, unknown> = {},
  ): Promise<ArkmeMessageSnapshotDetail> {
    // Flutter follows a verified chat-detail lookup with the owner's record
    // hydration. The second response is necessary for detail-only metadata
    // such as location, weather, device context and lifecycle timestamps.
    // Deliberately do not swallow this failure: showing a plausible but empty
    // snapshot is worse than telling the user that the full detail failed.
    const recordData = await this.runtime.authenticatedPost<Record<string, unknown>>(
      '/api/v1/records/detail',
      { record_uid: reference.recordUid },
      session,
      options.signal,
      {
        lane: 'interactive-read',
        key: `message-snapshot-record-core:${reference.recordUid}`,
        failureCooldownMs: 1_000,
      },
    )
    const recordRaw = objectValue(recordData)
    const chatRecord = objectValue(chatRaw.record)
    // Flutter treats a flat response as the record core when older services do
    // not wrap it in record_core. Keep that compatibility before hydrating the
    // snapshot projection.
    const recordCore = objectValue(recordRaw.record_core ?? recordRaw.recordCore ?? recordRaw.record ?? recordRaw)
    if (options.locationOnly && (recordOwnerId(recordCore.owner_user_id) !== session.userId || recordCore.status !== 1
      || recordCore.content_access_state !== 1 || arkmePrivacyLockedRecord(recordRaw))) {
      throw new ArkmePluginError('location-record-restricted', '当前记录位置不可访问', false, 403)
    }
    if (arkmePrivacyLockedRecord(recordRaw)) {
      throw new ArkmePluginError('record-privacy-locked', '隐私锁快记不能在 Arkme 插件中查看', false, 403)
    }
    if (recordCore.status !== undefined && numberValue(recordCore.status) !== 1) {
      throw new ArkmePluginError('record-unavailable', '当前快记不可访问', false, 404)
    }
    const detailRecordUid = firstSnapshotText(
      recordCore.record_uid, recordCore.recordUid, recordCore.uid,
      recordRaw.record_uid, recordRaw.recordUid, recordRaw.uid,
    )
    const hasDetailPayload = [
      recordRaw.payload, recordRaw.content_payload, recordRaw.contentPayload, recordRaw.record_payload, recordRaw.recordPayload,
      recordRaw.location, recordRaw.position_detail, recordRaw.positionDetail, recordRaw.extra, recordRaw.record_extra, recordRaw.recordExtra,
      recordRaw.weather, recordRaw.capture_context, recordRaw.captureContext, recordRaw.background_sound, recordRaw.backgroundSound,
    ].some(value => Object.keys(parsedObject(value)).length > 0 || listValue(value).length > 0)
    const hasRecordCoreDetail = Object.keys(recordCore).some(key => !['record_uid', 'recordUid', 'uid'].includes(key))
    if (!hasRecordCoreDetail && !hasDetailPayload) {
      throw new ArkmePluginError('message-snapshot-detail-unavailable', '完整快记详情暂时无法读取，请稍后重试', true, 502)
    }
    if (detailRecordUid !== reference.recordUid) {
      throw new ArkmePluginError('message-snapshot-detail-mismatch', '完整快记详情与当前消息不匹配，请刷新后重试', true, 502)
    }
    // Flutter keeps record-detail wrapper metadata (location, position_detail,
    // record_extra and content payload) alongside record_core. Preserve that
    // wrapper while overlaying the detailed core over the sparse chat record.
    // Older entries may have a wrapper without record_core, which must still
    // contribute its metadata instead of falling back to an empty chat card.
    const chatRecordPayload = {
      ...parsedObject(chatRecord.payload), ...parsedObject(chatRecord.content_payload), ...parsedObject(chatRecord.contentPayload),
      ...parsedObject(chatRecord.record_payload), ...parsedObject(chatRecord.recordPayload),
    }
    const detailPayload = {
      ...parsedObject(recordRaw.payload), ...parsedObject(recordRaw.content_payload), ...parsedObject(recordRaw.contentPayload),
      ...parsedObject(recordRaw.record_payload), ...parsedObject(recordRaw.recordPayload),
      ...parsedObject(recordCore.payload), ...parsedObject(recordCore.content_payload), ...parsedObject(recordCore.contentPayload),
      ...parsedObject(recordCore.record_payload), ...parsedObject(recordCore.recordPayload),
    }
    let raw: Record<string, unknown> = {
      ...chatRaw,
      ...recordRaw,
      // Chat identity is authoritative when available; record sources use a
      // synthetic relation only to retain the same detail projection shape.
      relation: Object.keys(chatRaw).length === 0
        ? { record_uid: reference.recordUid, record_owner_user_id: reference.recordOwnerUserId }
        : objectValue(chatRaw.relation),
      record: {
        ...chatRecord,
        ...recordCore,
        payload: {
          ...chatRecordPayload,
          ...detailPayload,
        },
      },
    }
    let environmentRevisionUid: string | undefined
    const needsOriginal = recordCore.has_manual_edit === true || recordCore.has_manual_edit === undefined && numberValue(recordCore.version) > 1
    if (!options.includeAttachments && needsOriginal) {
      const original = await this.recordCreationSnapshot(reference.recordUid,session,options.signal)
      environmentRevisionUid = typeof original?.revision_uid === 'string' ? original.revision_uid : undefined
      // Latest text stays visible. Only creation properties come from version 1;
      // an absent original never inherits the latest edit's device or location.
      const creationPayload = arkmeReconcileCreationBackgroundPayload(
        objectValue(original?.content_payload),
        detailPayload,
      )
      raw = {record:{record_uid:reference.recordUid,text_content:recordCore.text_content,
        text_format:recordCore.text_format,status:recordCore.status,
        record_started_at:recordCore.record_started_at,send_at:recordCore.send_at,
        server_synced_at:recordCore.server_synced_at,record_duration_millis:recordCore.record_duration_millis,
        edit_duration_millis:recordCore.edit_duration_millis,create_at:recordCore.create_at,
        view_times:recordCore.view_times,share_times:recordCore.share_times,
        capture_context:objectValue(original?.edit_capture_context),
        content_payload:creationPayload,extra:objectValue(original?.template_extra)},
        location:objectValue(objectValue(original?.edit_capture_context).automatic_location ?? listValue(original?.edit_locations)[0])}
    }
    // Flutter obtains weather and resolved place context from this record
    // service endpoint after the core record has been read. `records/detail`
    // alone frequently contains the coordinates but not the weather that the
    // desktop detail dialog shows. This enrichment is optional for legacy
    // records: an unavailable context must not hide the otherwise complete
    // snapshot.
    const locationContext = options.includeAttachments || needsOriginal && !environmentRevisionUid ? undefined : await this.runtime.authenticatedPost<Record<string, unknown>>(
      '/api/v1/records/location/context/get',
      { record_uid: reference.recordUid, ...(environmentRevisionUid ? {revision_uid:environmentRevisionUid} : {}) },
      session,
      options.signal,
      {
        lane: 'interactive-read',
        key: `message-snapshot-location-context:${reference.recordUid}:${environmentRevisionUid ?? 'current'}`,
        failureCooldownMs: 10_000,
      },
    ).catch(error => {
      if (options.signal?.aborted || options.locationOnly && !(error instanceof ArkmePluginError && (error.upstreamStatus ?? error.httpStatus) === 404)) throw error
      return undefined
    })
    if (locationContext !== undefined) {
      const context = snapshotLocationContext(locationContext)
      const contextEnvelope = objectValue(locationContext)
      const contextData = objectValue(contextEnvelope.data)
      // Depending on the record-service gateway, the identity can remain on
      // the outer envelope while location/weather live under `data`.
      const contextRecordUid = firstSnapshotText(
        contextEnvelope.record_uid, contextEnvelope.recordUid, contextEnvelope.uid,
        contextData.record_uid, contextData.recordUid, contextData.uid,
        context.record_uid, context.recordUid, context.uid,
      )
      if (contextRecordUid !== undefined && contextRecordUid !== reference.recordUid) {
        throw new ArkmePluginError('message-snapshot-detail-mismatch', '快记地点上下文与当前消息不匹配，请刷新后重试', true, 502)
      }
      raw = mergeSnapshotLocationContext(raw, context)
    }
    const detail = snapshotDetailFromChatRaw(
      raw,
      {
      itemUid: reference.recordUid,
      textContent: reference.textContent,
      sendAtMillis: reference.sendAtMillis,
      },
    )
    if (detail.itemUid !== reference.recordUid) {
      throw new ArkmePluginError('message-snapshot-detail-mismatch', '快记详情与当前消息不匹配，请刷新后重试', true, 502)
    }
    if (options.includeAttachments) {
      const snapshot = raw
      const chat = reference.sourceKind === 'chat_relation' ? {
        chatSessionUid: reference.chatSessionUid, recordUid: reference.recordUid,
        recordOwnerUserId: reference.recordOwnerUserId, relationUid: reference.relationUid,
      } : undefined
      const [display] = await this.media.hydrateRecordSnapshotMediaPage([snapshot], session, chat, options.signal)
      detail.contentBlocks = this.media.richContentBlocks(snapshot, session.userId, display ?? [], undefined, chat !== undefined
        ? { kind: 'chat', chatSessionUid: chat.chatSessionUid, recordUid: chat.recordUid, recordOwnerUserId: chat.recordOwnerUserId, relationUid: chat.relationUid }
        : undefined)
      detail.mediaUnavailable = this.media.recordMediaUnavailable(snapshot, detail.contentBlocks, true)
      detail.title = stringValue(objectValue(raw.record).title) || reference.title
      return detail
    }
    if (options.locationOnly) return detail
    const backgroundValues = snapshotBackgroundValuesFromChatRaw(raw)
    const backgroundAssets = snapshotBackgroundMediaAssets(backgroundValues)
    if (backgroundAssets.length === 0 || this.runtime.config?.richMediaRenderEnabled === false) return detail
    const hasProgressiveSlots = detail.backgroundSoundUnresolved === true
      || backgroundAssets.some(asset => asset.progressive)
    const recordVersion = Math.trunc(numberValue(recordCore.version))
    let issued: Awaited<ReturnType<MediaService['issueSearchAudioMedia']>>
    try {
      const requests = backgroundAssets.map(asset => ({ recordUid: reference.recordUid, fileAssetUid: asset.fileAssetUid }))
      issued = typeof this.media.issueSnapshotAudioMedia === 'function'
        ? await this.media.issueSnapshotAudioMedia(
          requests,
          options.signal,
          recordVersion > 0 ? { cacheKeySuffix: `v${String(recordVersion)}` } : undefined,
        )
        : await this.media.issueSearchAudioMedia(requests, options.signal)
    } catch (error) {
      // Caller cancellation, explicit access denial/unavailability, and transient
      // progressive media failures propagate instead of silently committing a degraded snapshot.
      if (options.signal?.aborted === true) throw error
      if (error instanceof ArkmePluginError && (
        !error.retryable
        || error.code === 'record-privacy-locked'
        || error.code === 'record-unavailable'
        || error.code === 'arkme-code-40001'
        || error.code === 'arkme-code-2001'
        || error.code === 'arkme-code-1000'
        || error.httpStatus === 401 || error.httpStatus === 403 || error.httpStatus === 404
        || error.upstreamStatus === 401 || error.upstreamStatus === 403 || error.upstreamStatus === 404
      )) {
        throw error
      }
      return hasProgressiveSlots ? { ...detail, backgroundSoundUnresolved: true } : detail
    }
    const orderedMedia = backgroundAssets.map(asset => issued.get(`${reference.recordUid}\0${asset.fileAssetUid}`))
    const missingAny = orderedMedia.some(item => item === undefined)
    if (!hasProgressiveSlots && missingAny) return detail
    const completeMedia = orderedMedia.filter((item): item is NonNullable<typeof item> => item !== undefined)
    if (completeMedia.length === 0) {
      return hasProgressiveSlots ? { ...detail, backgroundSoundUnresolved: true } : detail
    }
    const issuedDurationSeconds = completeMedia.every(item => item.durationSeconds !== undefined)
      ? completeMedia.reduce((total, item) => total + (item.durationSeconds ?? 0), 0)
      : undefined
    // Current generic-file display rows do not always retain media duration.
    // The record capture duration is the same owner fact used by the desktop
    // detail and is a better total fallback than one segment's metadata.
    const durationSeconds = issuedDurationSeconds
      ?? (detail.recordDurationMillis === undefined ? undefined : detail.recordDurationMillis / 1_000)
    return {
      ...detail,
      ...(hasProgressiveSlots && missingAny ? { backgroundSoundUnresolved: true } : {}),
      backgroundSoundPlayback: {
        mediaRefs: completeMedia.map(item => item.mediaRef),
        amplitudes: snapshotBackgroundAmplitudes(backgroundValues),
        ...(durationSeconds === undefined || durationSeconds <= 0 ? {} : { durationSeconds }),
      },
    }
  }

  async saveMessageLocation(
    sourceRef: string,
    itemUid: string,
    location: ArkmeRecordLocationCapture,
    recordVersion: number | undefined,
    options: { signal?: AbortSignal } = {},
  ): Promise<void> {
    const session = await this.runtime.requireSession()
    const source = await this.source.openSourceRef(sourceRef, session.userId)
    const recordUid = itemUid.trim()
    if (recordUid === '' || !['private_chat', 'group_chat', 'send_to_self', 'default_category', 'topic'].includes(source.kind)) {
      throw new ArkmePluginError('message-location-target-invalid', '当前消息不能写入位置快照', false, 400)
    }
    const latitude = location.latitude
    const longitude = location.longitude
    if (!Number.isFinite(latitude) || latitude < -90 || latitude > 90 || !Number.isFinite(longitude) || longitude < -180 || longitude > 180) {
      throw new ArkmePluginError('message-location-invalid', '位置坐标无效', false, 400)
    }
    const altitude = location.altitudeMeters
    const speed = location.speedMetersPerSecond
    // Browser accuracy remains useful in the local timeline/snapshot. The
    // record owner uses a strict request decoder and does not accept it in the
    // persisted location fact contract.
    await this.runtime.authenticatedPost<Record<string, unknown>>(
      '/api/v1/records/location/set',
      {
        record_uid: recordUid,
        ...(recordVersion === undefined || recordVersion <= 0 ? {} : { expected_record_version: Math.trunc(recordVersion) }),
        location: {
          source_kind: 1,
          lat: latitude,
          lon: longitude,
          ...(altitude === undefined || !Number.isFinite(altitude) ? {} : { alt: altitude }),
          ...(speed === undefined || !Number.isFinite(speed) || speed < 0 ? {} : { speed }),
          captured_at: Math.max(1, Math.trunc(location.capturedAtMillis)),
        },
      },
      session,
      options.signal,
    )
  }

  async resolvePrivateChatPeer(
    sourceRef: string,
    signal?: AbortSignal,
  ): Promise<{ userId: number; displayName: string }> {
    const session = await this.runtime.requireSession()
    const source = await this.source.openSourceRef(sourceRef, session.userId)
    if (source.kind !== 'private_chat') {
      throw new ArkmePluginError('user-ban-private-chat-required', '封禁操作仅支持一对一私聊用户', false)
    }
    const peerIds = [...new Set((await this.rawChatMembers(source, true, session, signal))
      .map(item => Math.trunc(numberValue(item.user_id)))
      .filter(userId => Number.isSafeInteger(userId) && userId > 0 && userId !== session.userId))]
    if (peerIds.length !== 1) {
      throw new ArkmePluginError('user-ban-peer-invalid', '无法确认当前私聊用户，请刷新会话后重试', true, 409)
    }
    return { userId: peerIds[0]!, displayName: source.displayName }
  }
  private async rawChatMembers(
    source: ArkmeSourceRefPayload,
    activeOnly: boolean,
    session: ArkmeSessionCredentials,
    signal?: AbortSignal,
  ): Promise<Record<string, unknown>[]> {
    const data = await this.sourceChatPost<Record<string, unknown>>(source,
      '/api/v1/chats/members/list',
      { chat_session_uid: source.ownerRef, active_only: activeOnly },
      session,
      signal,
    )
    return listValue(data.items).map(objectValue)
  }

  private async projectChatMembers(
    chatSessionUid: string,
    rawItems: Record<string, unknown>[],
    session: ArkmeSessionCredentials,
    options: ChatMemberProjectionOptions,
  ): Promise<ArkmeConversationMemberItem[]> {
    const userIds = rawItems.map(item => Math.trunc(numberValue(item.user_id)))
      .filter(userId => Number.isSafeInteger(userId) && userId > 0)
    const [profiles, viewerLabels] = await Promise.all([
      options.basicOnly ? Promise.resolve(new Map()) : options.profiles !== undefined ? Promise.resolve(options.profiles)
        : this.profile.publicProfileSummariesByUserIds(userIds, session, options.signal).catch(() => new Map()),
      options.includeViewerLabels
        ? this.source.privateChatViewerLabelsByUserIds(userIds, {
            ...(options.signal === undefined ? {} : { signal: options.signal }),
          }).catch(() => new Map())
        : Promise.resolve(new Map<number, ArkmePrivateChatViewerLabel>()),
    ])
    const members: ArkmeConversationMemberItem[] = []
    for (const item of rawItems) {
      const userId = recordOwnerId(item.user_id)
      if (!userId) continue
      const profile = typeof userId === 'number' ? profiles.get(userId) : undefined
      const viewerLabel = typeof userId === 'number' ? viewerLabels.get(userId) : undefined
      const names = projectChatMemberDisplayNames(
        item, userId, viewerLabel?.remark, profile?.displayName,
      )
      const { displayName, memberName, secondaryName } = names
      const { mentionDisplayName, mentionSecondaryName } = projectChatMemberMentionDisplayNames(
        names, [viewerLabel?.remark, item.remark], userId,
      )
      const role = chatMemberRole(item.role)
      const status = chatMemberStatus(item.status)
      const extra = parsedObject(item.extra)
      const statsKnown = Number.isSafeInteger(extra.record_count) && numberValue(extra.record_count) >= 0
        && Number.isSafeInteger(extra.mention_count) && numberValue(extra.mention_count) >= 0
      members.push({
        memberRef: await this.sealChatMemberRef(session.userId, chatSessionUid, userId),
        ...(options.includeHumanMentionRefs && typeof userId === 'number' && status === 'active' && userId !== session.userId ? {
          mentionRef: await this.sealChatHumanMentionRef(session.userId, chatSessionUid, userId, mentionDisplayName),
          mentionDisplayName,
          ...(mentionSecondaryName === '' ? {} : { mentionSecondaryName }),
        } : {}),
        displayName,
        ...(memberName === '' ? {} : { memberName }),
        ...(secondaryName === '' ? {} : { secondaryName }),
        ...(profile?.avatarUrl === undefined || typeof userId !== 'number' ? {} : { avatarRef: await this.profile.sealProfileImageRef(session.userId, userId) }),
        role,
        status,
        isSelf: userId === session.userId,
        isOwner: role === 'owner',
        joinedAtMillis: Math.max(0, Math.trunc(numberValue(item.join_at))),
        statsKnown,
        recordCount: statsKnown ? numberValue(extra.record_count) : 0,
        mentionCount: statsKnown ? numberValue(extra.mention_count) : 0,
      })
    }
    const roleRank = (role: ArkmeGroupMemberRole) => role === 'owner' ? 0 : role === 'admin' ? 1 : role === 'member' ? 2 : 3
    members.sort((left, right) => roleRank(left.role) - roleRank(right.role)
      || (right.status === 'active' ? 1 : 0) - (left.status === 'active' ? 1 : 0)
      || left.joinedAtMillis - right.joinedAtMillis
      || left.displayName.localeCompare(right.displayName))
    return members
  }

  async projectUnifiedMemberJoins(
    payloads: Record<string, unknown>[], source: ArkmeSourceRefPayload, session: ArkmeSessionCredentials, signal?: AbortSignal,
    profileBudgetMillis = 400, onProfileTimeout?: () => void,
  ): Promise<(ArkmeTimelineMemberJoinEvent | undefined)[]> {
    signal?.throwIfAborted()
    const MEMBER_JOIN_PROFILE_BACKFILL_TIMEOUT_MS = 10_000
    // Only the current page is hydrated. ProfileService owns caching and 50-user batches.
    const rows = payloads.map(payload => {
      const userId = integerLikeValue(payload.user_id)
      const extra = parsedObject(payload.extra_json)
      const displayName = firstUsableChatMemberName([
        payload.group_display_name, payload.display_name, payload.display_name_snapshot,
        extra.invitee_display_name, extra.joined_display_name, extra.join_display_name,
      ], userId)
      return { payload, userId, displayName, inviter: memberJoinSource(extra) }
    })
    const names = new Map(rows.filter(row => row.displayName && row.userId > 0).map(row => [row.userId, row.displayName]))
    for (const row of rows) {
      if (row.inviter.userId > 0 && row.inviter.displayName && !names.has(row.inviter.userId)) names.set(row.inviter.userId, row.inviter.displayName)
    }
    const missingIds = [...new Set(rows.flatMap(row => [row.userId, row.inviter.userId]).filter(id => id > 0 && !names.has(id)))]
    if (missingIds.length) {
      const backfillController = new AbortController()
      const backfillTimeoutMs = Math.max(profileBudgetMillis, MEMBER_JOIN_PROFILE_BACKFILL_TIMEOUT_MS)
      const backfillTimer = setTimeout(() => {
        backfillController.abort(new DOMException('TimeoutError', 'TimeoutError'))
      }, backfillTimeoutMs)
      backfillTimer.unref?.()
      const onCallerAbort = () => {
        backfillController.abort(signal?.reason)
      }
      if (signal?.aborted) {
        clearTimeout(backfillTimer)
        signal.throwIfAborted()
      }
      signal?.addEventListener('abort', onCallerAbort, { once: true })

      let lookupFailed = false
      let rawLookup: ReturnType<ProfileService['publicProfileSummariesByUserIds']>
      try {
        rawLookup = this.profile.publicProfileSummariesByUserIds(missingIds, session, backfillController.signal)
      } catch (err) {
        clearTimeout(backfillTimer)
        signal?.removeEventListener('abort', onCallerAbort)
        rawLookup = Promise.reject(err)
      }
      const lookupPromise = rawLookup
        .catch(() => {
          lookupFailed = true
          return new Map<number, { displayName?: string }>()
        })
        .finally(() => {
          clearTimeout(backfillTimer)
          signal?.removeEventListener('abort', onCallerAbort)
        })

      let budgetTimedOut = false
      const profiles = await new Promise<ReadonlyMap<number, { displayName?: string }>>(resolve => {
        let settled = false
        const finish = (value: ReadonlyMap<number, { displayName?: string }>, timedOut: boolean) => {
          if (settled) return
          settled = true
          clearTimeout(budgetTimer)
          signal?.removeEventListener('abort', onWaitAbort)
          if (timedOut) {
            budgetTimedOut = true
            // Detach per-request abort once we return early so response teardown does not
            // kill the bounded background cache fill needed by the next compensation refresh.
            signal?.removeEventListener('abort', onCallerAbort)
          }
          resolve(value)
        }
        const budgetTimer = setTimeout(() => {
          finish(new Map(), true)
        }, profileBudgetMillis)
        const onWaitAbort = () => {
          finish(new Map(), false)
        }
        signal?.addEventListener('abort', onWaitAbort, { once: true })
        void lookupPromise.then(result => {
          finish(result, false)
        })
      })

      for (const [id, profile] of profiles) {
        const name = firstUsableChatMemberName([profile.displayName], id)
        if (name) names.set(id, name)
      }
      if ((lookupFailed || budgetTimedOut) && !signal?.aborted && missingIds.some(id => !names.has(id))) onProfileTimeout?.()
    }
    signal?.throwIfAborted()
    const signingKey = await this.runtime.stateStore.uniqueCode()
    const results: (ArkmeTimelineMemberJoinEvent | undefined)[] = []
    for (const row of rows) {
      signal?.throwIfAborted()
      if (row.userId <= 0) { results.push(undefined); continue }
      const occurredAtMillis = normalizedJoinTimestamp(row.payload.join_at)
      const eventId = `arkme-chat-join-v1.${createHmac('sha256', signingKey).update(`${session.userId}|${source.ownerRef}|${row.userId}|${occurredAtMillis}`).digest('base64url')}`
      const invitees = [{ memberRef: await this.sealChatMemberRef(session.userId, source.ownerRef, row.userId),
        displayName: names.get(row.userId) || '群成员', isSelf: row.userId === session.userId }]
      const base = { eventId, occurredAtMillis, invitees }
      const inviterId = row.inviter.userId
      results.push(inviterId > 0 || row.inviter.displayName ? {
        ...base, action: row.inviter.action,
        inviter: { ...(inviterId > 0 ? { memberRef: await this.sealChatMemberRef(session.userId, source.ownerRef, inviterId) } : {}),
          displayName: names.get(inviterId) || row.inviter.displayName || '群成员', isSelf: inviterId === session.userId },
      } : { ...base, action: 'join' })
    }
    return results
  }

  async projectChatRecallSender(payload: Record<string, unknown>, source: ArkmeSourceRefPayload, session: ArkmeSessionCredentials, signingKey?: string) {
    const senderUserId = recordOwnerId(payload.sender_user_id)
    return {
      senderName: this.timelineSenderName(payload, new Map()), isMe: payload.own === true,
      ...(senderUserId ? { memberRef: await this.sealChatMemberRef(session.userId, source.ownerRef, senderUserId, signingKey) } : {}),
    }
  }

  async projectChatTimelineItems(
    rawItems: unknown[],
    source: ArkmeSourceRefPayload,
    session: ArkmeSessionCredentials,
    signal?: AbortSignal,
    options: { basicPresentation?: boolean; deferHumanAvatars?: boolean; deferBotProfiles?: boolean } = {},
  ): Promise<ArkmeTimelineItem[]> {
    const items: ArkmeTimelineItem[] = []
    const renderableItems = rawItems.filter(raw => numberValue(objectValue(objectValue(raw).record).status) === 1)
    const deferBotProfiles = options.deferBotProfiles === true && !source.groupDelegation && this.senderProfiles.cached !== undefined
    const botProfiles = await this.timelineBotDisplayProfiles(renderableItems, session, source.ownerRef, source.kind, signal, undefined, deferBotProfiles)
    const senderUserIdByIndex = new Map<number, number>()
    const historicalAvatarsToPrefetch: Array<{ ownerUserId: number; avatarRef: string }> = []
    const signingKey = await this.runtime.stateStore.uniqueCode()
    const audienceKey=source.groupDelegation?await this.source.sourceScopeKey(source):undefined
    const botPresentation = deferBotProfiles ? this.botPresentationCodec(signingKey, session.userId, source.ownerRef) : undefined
    const botPresentationRefs = new Map<string, string>()
    const presentationRef = (uid: string) => {
      if (!botPresentation || !uid) return undefined
      const known = botPresentationRefs.get(uid)
      if (known) return known
      const ref = botPresentation.seal(uid, 'bot-sender')
      botPresentationRefs.set(uid, ref)
      return ref
    }
    for (const raw of renderableItems) {
      const item = objectValue(raw)
      const relation = timelineSenderRelation(item)
      const record = objectValue(item.record)
      const payload = objectValue(record.payload)
      const recordStatus = numberValue(record.status)
      const uid = stringValue(relation.record_uid ?? payload.record_uid).trim()
      if (uid === '') continue
      const relationUid = stringValue(relation.rel_uid).trim()
      const senderUserId = Math.trunc(numberValue(relation.sender_user_id))
      const isBot = timelineSenderIsBot(relation)
      const isMe = !isBot && senderUserId === session.userId
      const recordOwnerUserId = chatRecordOwnerUserId(relation, record, payload, senderUserId)
      const quickNoteDetailsSupported = chatTimelineItemSupportsQuickNoteDetails(relation, recordOwnerUserId)
      const aiPolish = this.aiPolish.timelineAiPolish(record, payload)
      const sendAtMillis = numberValue(relation.attach_at ?? payload.send_at)
      const mediaSource=source.groupDelegation?{accessRef:source.groupDelegation.accessRef,chatSessionUid:source.ownerRef,relationUid,recordOwnerUserId,recordUid:uid,version:numberValue(payload.version??record.version),audienceKey:audienceKey!}:undefined
      const forwardRecords = options.basicPresentation
        ? projectForwardRecordsPreview(this.media.recordContentPayload(item), session.userId, sendAtMillis, this.media, undefined, mediaSource)
        : await this.chatForwardRecordsPreview(item, session.userId, sendAtMillis, mediaSource)
      const sharedRecording = this.withSharedRecordingDetailRef(this.chatSharedRecordingPreview(item), {
        viewerUserId: session.userId,
        ...(audienceKey ? { audienceKey } : {}),
        chatSessionUid: source.ownerRef,
        relationUid,
        recordOwnerUserId,
        recordUid: uid,
        senderUserId,
        sequence: integerLikeValue(relation.seq),
        signingKey,
      })
      const rawAgentSource = timelineAgentSource(relation, record, payload)
      const agentSource = isMe
        ? this.arko.currentUserAgentSourceFallback(session.userId, rawAgentSource)
        : rawAgentSource
      const mediaRefresh = !mediaSource && source.ownerRef !== '' && relationUid !== '' && recordOwnerUserId !== 0
        ? { kind: 'chat' as const, chatSessionUid: source.ownerRef, recordUid: uid, recordOwnerUserId, relationUid }
        : undefined
      const contentBlocks = this.media.richContentBlocks(item, session.userId, [], mediaSource, mediaRefresh)
      const extensionProjection = this.timelineExtensionProjection(item, session.userId, botProfiles,source,audienceKey,presentationRef)
      const senderBotPresentationRef = presentationRef(timelineSenderBotUid(relation))
      const senderName = this.timelineSenderName(relation, botProfiles)
      const mentions = await this.timelineMentionTargets(record, payload, session.userId, source.ownerRef)
      const captureContext = timelineCaptureContext({ ...record, ...payload })
      const recordDurationMillis = positiveNumberValue(
        payload.record_duration_millis, record.record_duration_millis,
        payload.recordDurationMillis, record.recordDurationMillis,
        payload.cost_mill_sec, record.cost_mill_sec, payload.costMillSec, record.costMillSec,
      )
      const editDurationMillis = positiveNumberValue(
        payload.edit_duration_millis, record.edit_duration_millis,
        payload.editDurationMillis, record.editDurationMillis,
        payload.incr_cost_mill_sec, record.incr_cost_mill_sec, payload.incrCostMillSec, record.incrCostMillSec,
      )
      const callRecord = await this.callHistory.timelineCallRecord(item, session.userId)
      const dingTalkBindNotice = parseDingTalkBindNotice(payload)
      const conversationPreview = arkmeChatConversationPreview(item, session.userId)
      const localSelfQuote = recordExcerptPresentation(objectValue(payload.content_payload).excerpt,stringValue(payload.text_content)) ?? (isMe && !source.groupDelegation && recordStatus === 1 ? this.runtime.stateStore.selfNoteQuotes?.project(`${this.runtime.config.environment}:${session.userId}`, uid, stringValue(payload.text_content)) : undefined)
      const representation=await new GroupRepresentationCodec(this.runtime).snapshot(relation.representation,session.userId)
      const originRepresentation=await new GroupRepresentationCodec(this.runtime).snapshot(payload.origin_representation,session.userId)

      const mentionsViewer=!isMe&&arkmeMentionMetadataMentionsViewer(record,payload,session.userId,source.groupDelegation?.teamId)
      const itemIndex = items.push({
        ...(mentionsViewer?{mentionsViewer:true}:{}),
        ...(representation?{representation}:{}),...(originRepresentation?{originRepresentation}:{}),
        ...recordDeletionCapability({ userId: session.userId, sourceKind: source.kind, sourceOwnerRef: source.ownerRef,...(audienceKey?{audienceKey}:{}),
          recordUid: uid, recordVersion: numberValue(payload.version), recordOwnerUserId: numberValue(payload.owner_user_id),
          isMe: senderUserId === session.userId, status: numberValue(payload.status) }, signingKey),
        itemUid: uid,
        ...(Number.isSafeInteger(Number(recordOwnerUserId))&&Number(recordOwnerUserId)>0?{excerptSource:{kind:'record' as const,record_uid:uid,owner_user_id:Number(recordOwnerUserId),...(relationUid?{chat_session_uid:source.ownerRef,relation_uid:relationUid}:{})}}:{}),
        ...(options.basicPresentation && recordOwnerUserId !== 0 ? { recordOwnerUserId } : {}),
        ...(relationUid === '' ? {} : {
          timelineItemKey: await this.source.chatTimelineItemKey(session.userId, source.ownerRef, relationUid, signingKey),
        }),
        ...(source.kind !== 'group_chat' || relationUid === '' || isMe ? {} : {
          messageRef: this.sealMessageRef(session.userId, source.ownerRef, relationUid, signingKey,audienceKey),
          messageWithdrawalRef: this.sealMessageWithdrawalRef(
            session.userId, source.ownerRef, relationUid, signingKey,audienceKey,
          ),
        }),
        ...(relationUid === '' ? {} : {
          messageActionRef: this.sealMessageActionRef(this.messageActionRefPayload({
            sourceKind: 'chat_relation',
            ...(audienceKey?{audienceKey}:{}),
            userId: session.userId,
            sourceOwnerRef: source.ownerRef,
            chatSessionUid: source.ownerRef,
            relationUid,
            recordOwnerUserId,
            recordUid: uid,
            senderUserId: recordOwnerId(relation.sender_user_id),
            senderName,
            title: stringValue(payload.title),
            textContent: stringValue(payload.text_content),
            textFormat: isBot ? 'markdown' : arkmeRecordTextFormat(payload),
            sendAtMillis,
            sourceSequence: numberValue(relation.seq),
            templateKind: numberValue(payload.template_kind),
            displayKind: numberValue(payload.display_kind),
            contentBlocks,
          }), signingKey),
        }),
        ...(quickNoteDetailsSupported ? {} : { quickNoteDetailsSupported: false }),
        ...(!isBot && senderUserId > 0 ? { memberRef: await this.sealChatMemberRef(session.userId, source.ownerRef, senderUserId) } : {}),
        senderName,
        ...(isBot ? { senderKind: 'bot' as const } : {}),
        ...(isBot && timelineSenderBotUid(relation) ? {
          senderBotDirectoryKey: arkmeBotDirectoryKey(session.userId, timelineSenderBotUid(relation), signingKey),
          ...(senderBotPresentationRef ? { senderBotPresentationRef } : {}),
        } : {}),
        ...(isBot ? this.timelineBotAvatar(relation, botProfiles, session.userId) : {}),
        ...(agentSource === undefined ? {} : { agentSource }),
        isMe,
        ...(isBot && senderUserId === session.userId ? { isIncomingForRead: false } : {}),
        ...(callRecord === undefined ? {} : { callRecord }),
        ...(mentions === undefined ? {} : { mentions }),
        sendAtMillis,
        title: stringValue(payload.title),
        textContent: stringValue(payload.text_content),
        ...(localSelfQuote ? { localSelfQuote } : {}),
        textFormat: arkmeRecordTextFormat(payload),
        ...(conversationPreview === '' ? {} : { conversationPreview }),
        status: recordStatus,
        ...(relation.audit_status === undefined || relation.audit_status === null ? {} : { auditStatus: numberValue(relation.audit_status) }),
        sequence: numberValue(relation.seq),
        ...(numberValue(record.version ?? payload.version) > 0 ? { recordVersion: numberValue(record.version ?? payload.version) } : {}),
        ...(aiPolish === undefined ? {} : { aiPolish }),
        ...(recordManualEditFact(item) === undefined ? {} : { hasManualEdit: recordManualEditFact(item) }),
        templateKind: numberValue(payload.template_kind),
        displayKind: numberValue(payload.display_kind),
        ...(numberValue(payload.display_kind) === 2 ? (() => {
          const mailCard = parseArkmeMailCardMetadata(payload)
          return mailCard ? { mailCard } : {}
        })() : {}),
        version: numberValue(payload.version ?? record.version),
        updateAtMillis: numberValue(payload.update_at ?? record.update_at),
        ...(recordDurationMillis === undefined ? {} : { recordDurationMillis }),
        ...(editDurationMillis === undefined ? {} : { editDurationMillis }),
        ...(captureContext === undefined ? {} : { captureContext }),
        contentBlocks,
        ...(forwardRecords === undefined ? {} : { forwardRecords }),
        ...(this.media.recordMediaUnavailable(item, contentBlocks) ? { mediaUnavailable: true } : {}),
          ...(this.media.recordMediaUnavailable(item, contentBlocks, true) ? { attachmentSnapshotUnavailable: true } : {}),
        ...(sharedRecording === undefined ? {} : { sharedRecording }),
        ...(dingTalkBindNotice === undefined ? {} : { dingTalkBindNotice }),
        ...(extensionProjection === undefined ? {} : extensionProjection),
      }) - 1
      if (!isBot && senderUserId > 0) {
        const snapshotAvatar = await this.resolveTimelineHumanAvatarSnapshot(
          session, senderUserId, relation, payload, sendAtMillis, historicalAvatarsToPrefetch,
        )
        if (snapshotAvatar !== undefined) {
          items[itemIndex]!.avatarRef = snapshotAvatar.avatarRef
          items[itemIndex]!.avatarSnapshot = true
        } else {
          senderUserIdByIndex.set(itemIndex, senderUserId)
        }
      }
    }
    if (historicalAvatarsToPrefetch.length > 0 && !options.basicPresentation) {
      this.profile.prefetchHistoricalAvatars?.(historicalAvatarsToPrefetch, session)
    }
    if (options.deferHumanAvatars) {
      const refs = new Map<number, string>()
      for (const [index, userId] of senderUserIdByIndex) {
        let ref = refs.get(userId)
        if (ref === undefined) {
          ref = await this.profile.sealProfileImageRef(session.userId, userId)
          refs.set(userId, ref)
        }
        items[index]!.avatarRef = ref
      }
      signal?.throwIfAborted()
      this.profile.prefetchTimelineAvatars(refs.keys(), session)
    } else if (!options.basicPresentation) try {
      const profiles = await this.profile.publicProfilesByUserIds([...new Set(senderUserIdByIndex.values())], session, signal)
      for (const [index, senderUserId] of senderUserIdByIndex) {
        const publicProfile = profiles.get(senderUserId)
        if (publicProfile === undefined || items[index] === undefined) continue
        items[index].avatarRef = await this.profile.sealProfileImageRef(session.userId, senderUserId, publicProfile.avatarUrl)
      }
    } catch {
      // Avatar decoration is optional; member references and record content remain usable.
    }
    this.hydrateTimelineExtensionParents(items)
    return items
  }

  private async timelineBotDisplayProfiles(
    rawItems: unknown[], session: ArkmeSessionCredentials, chatSessionUid: string,
    sourceKind: ArkmeSourceRefPayload['kind'] | undefined, signal?: AbortSignal,
    knownBundle?: Record<string, unknown>, cacheOnly = false, uncached = false,
  ): Promise<BotDisplayProfiles> {
    const botIds = new Set(rawItems.flatMap(raw => {
      const item = objectValue(raw)
      if (numberValue(objectValue(item.record).status) !== 1) return []
      const preview = objectValue(item.extension_parent_preview ?? item.extensionParentPreview)
      return [timelineSenderBotUid(timelineSenderRelation(item)), timelineSenderBotUid(timelineSenderRelation(preview))].filter(Boolean)
    }))
    const input = { botUids: botIds, chatSessionUid, isGroup: sourceKind === 'group_chat', ...(uncached ? { uncached: true } : {}),
      ...(knownBundle === undefined ? {} : { snapshot: botDisplaySnapshot(knownBundle) }) }
    return cacheOnly && this.senderProfiles.cached
      ? await this.senderProfiles.cached(input, session)
      : await this.senderProfiles.read(input, session, signal)
  }

  private botPresentationCodec(key: string, userId: number, chatSessionUid: string): TimelineTokenCodec {
    return new TimelineTokenCodec(key, JSON.stringify([this.runtime.config.environment, userId, chatSessionUid]))
  }

  async timelineBotPresentations(sourceRef: string, refs: unknown, signal?: AbortSignal) {
    if (!Array.isArray(refs) || refs.length === 0 || refs.length > 100
      || refs.some(ref => typeof ref !== 'string' || !ref || ref.length > 4096)) {
      throw new ArkmePluginError('bot-senders-invalid', '机器人资料引用无效', false, 400)
    }
    const session = await this.runtime.requireSession()
    const source = await this.source.openSourceRef(sourceRef, session.userId)
    if (source.groupDelegation || source.kind !== 'private_chat' && source.kind !== 'group_chat') {
      throw new ArkmePluginError('bot-senders-source-invalid', '会话不支持读取机器人资料', false, 400)
    }
    const codec = this.botPresentationCodec(await this.runtime.stateStore.uniqueCode(), session.userId, source.ownerRef)
    const entries = [...new Set<string>(refs)].map(ref => ({ ref, uid: codec.open(ref, 'bot-sender') }))
    const profiles = await this.senderProfiles.read({
      botUids: new Set(entries.map(({ uid }) => uid)), chatSessionUid: source.ownerRef, isGroup: source.kind === 'group_chat',
    }, session, signal)
    signal?.throwIfAborted()
    const current = await this.runtime.requireSession()
    if (current.userId !== session.userId || current.refreshToken !== session.refreshToken) {
      throw new ArkmePluginError('read-account-changed', '登录账号已变化，请重新读取', false, 409)
    }
    return entries.flatMap(({ ref, uid }) => {
      const profile = profiles.get(uid)
      return profile ? [{ ref, senderName: profile.displayName,
        ...this.bot.botAvatarProjection({ avatar_url: profile.avatarUrl }, session.userId, uid) }] : []
    })
  }

  private timelineSenderName(relation: Record<string, unknown>, profiles: BotDisplayProfiles): string {
    if (!timelineSenderIsBot(relation)) return stringValue(relation.display_name_snapshot ?? relation.displayNameSnapshot).trim() || 'Arkme用户'
    return botDisplayName(profiles, timelineSenderBotUid(relation))
  }

  private timelineBotAvatar(
    relation: Record<string, unknown>,
    profiles: BotDisplayProfiles,
    viewerUserId: number,
  ): { avatarRef?: string } {
    const botUid = timelineSenderBotUid(relation)
    if (botUid === '') return {}
    const avatarUrl = stringValue(relation.sender_avatar_url).trim()
      || profiles.get(botUid)?.avatarUrl || ''
    return avatarUrl === '' ? {} : this.bot.botAvatarProjection({ avatar_url: avatarUrl }, viewerUserId, botUid)
  }

  private timelineExtensionProjection(
    item: Record<string, unknown>,
    viewerUserId: number,
    botProfiles: BotDisplayProfiles,
    source?:ArkmeSourceRefPayload,
    audienceKey?:string,
    presentationRef?: (uid: string) => string | undefined,
    backgroundMediaProjection = false,
  ): Pick<ArkmeTimelineItem, 'extensionParentRecordUid' | 'extensionParent'> | undefined {
    const edge = objectValue(item.extension_edge ?? item.extensionEdge)
    const quoteProjection = projectedMessageQuote(edge.quote_reply ?? item.quote_reply, item.extension_projection_state === 'unavailable' ? 'unavailable' : edge.quote_reply_state ?? item.quote_reply_state)
    const preview = objectValue(item.extension_parent_preview ?? item.extensionParentPreview)
    const previewRelation = timelineSenderRelation(preview)
    const senderBotPresentationRef = presentationRef?.(timelineSenderBotUid(previewRelation))
    const previewRecord = objectValue(preview.record)
    const previewPayload = objectValue(previewRecord.payload)
    const parentRecordUid = stringValue(
      edge.parent_record_uid ?? edge.parentRecordUid
      ?? previewRelation.record_uid ?? previewRelation.recordUid
      ?? previewPayload.record_uid ?? previewPayload.recordUid,
    ).trim()
    if (parentRecordUid === '') return undefined
    const thought = thoughtReplyFromWire(edge.thought_reply)
    if (thought) return { extensionParentRecordUid: parentRecordUid, extensionParent: {
      itemUid: parentRecordUid, senderName:'Arko', title:'', textContent:thought.content, textFormat:'plain',
      ...(recordOwnerId(edge.parent_record_owner_user_id) ? { recordOwnerUserId: recordOwnerId(edge.parent_record_owner_user_id) } : {}),
    } }
    const previewRecordUid = stringValue(
      previewRelation.record_uid ?? previewRelation.recordUid
      ?? previewPayload.record_uid ?? previewPayload.recordUid,
    ).trim()
    if (previewRecordUid === '' || previewRecordUid !== parentRecordUid) {
      return { extensionParentRecordUid: parentRecordUid, ...(quoteProjection.quoteState === undefined ? {} : { extensionParent: {
        itemUid: parentRecordUid, senderName: this.timelineSenderName(previewRelation, botProfiles), title: '', textContent: '',
        ...(senderBotPresentationRef ? { senderBotPresentationRef } : {}),
        ...quoteProjection,
        ...(recordOwnerId(edge.parent_record_owner_user_id) ? { recordOwnerUserId: recordOwnerId(edge.parent_record_owner_user_id) } : {}),
      } }) }
    }
    const recordOwnerUserId = recordOwnerId(
      previewRelation.record_owner_user_id ?? previewRelation.recordOwnerUserId
      ?? edge.parent_record_owner_user_id ?? edge.parentRecordOwnerUserId,
    )
    const mediaSource=source?.groupDelegation?{accessRef:source.groupDelegation.accessRef,chatSessionUid:source.ownerRef,relationUid:stringValue(previewRelation.rel_uid),recordOwnerUserId,recordUid:previewRecordUid,version:numberValue(previewPayload.version??previewRecord.version),audienceKey:audienceKey??''}:undefined
    const previewRelUid = stringValue(previewRelation.rel_uid ?? previewRelation.relUid).trim()
    const mediaRefresh = !mediaSource && source?.ownerRef && previewRelUid !== '' && recordOwnerUserId !== 0
      ? { kind: 'chat' as const, chatSessionUid: source.ownerRef, recordUid: previewRecordUid, recordOwnerUserId, relationUid: previewRelUid }
      : undefined
    const contentBlocks = this.media.richContentBlocks(
      preview,
      viewerUserId,
      [],
      mediaSource,
      mediaRefresh,
      backgroundMediaProjection ? { background: true } : undefined,
    )
    const sequence = Math.trunc(numberValue(previewRelation.seq))
    const sendAtMillis = numberValue(previewRelation.attach_at ?? previewRelation.attachAt)
    return {
      extensionParentRecordUid: parentRecordUid,
      extensionParent: {
        ...quoteProjection,
        itemUid: parentRecordUid,
        senderName: this.timelineSenderName(previewRelation, botProfiles),
        ...(senderBotPresentationRef ? { senderBotPresentationRef } : {}),
        title: quoteProjection.quoteState === 'unavailable' ? '' : stringValue(previewPayload.title),
        textContent: quoteProjection.quoteState === 'unavailable' ? '' : stringValue(previewPayload.text_content ?? previewPayload.textContent),
        ...(recordOwnerUserId !== 0 ? { recordOwnerUserId } : {}),
        ...(sequence > 0 ? { sequence } : {}),
        ...(sendAtMillis > 0 ? { sendAtMillis } : {}),
        contentBlocks: quoteProjection.quoteState === 'unavailable' ? [] : contentBlocks,
      },
    }
  }

  private hydrateTimelineExtensionParents(items: ArkmeTimelineItem[]): void {
    const itemByUid = new Map(items.map(item => [item.itemUid, item]))
    for (const item of items) {
      const parentRecordUid = item.extensionParentRecordUid?.trim() ?? ''
      if (parentRecordUid === '' || item.extensionParent !== undefined) continue
      const parent = itemByUid.get(parentRecordUid)
      if (parent === undefined || parent.itemUid === item.itemUid) continue
      item.extensionParent = {
        itemUid: parent.itemUid,
        senderName: parent.senderName,
        ...(parent.senderBotPresentationRef ? { senderBotPresentationRef: parent.senderBotPresentationRef } : {}),
        title: parent.title,
        textContent: parent.textContent,
        textFormat: parent.textFormat ?? 'plain',
        ...(parent.contentBlocks === undefined ? {} : { contentBlocks: parent.contentBlocks }),
      }
    }
  }

  /** Deterministic opaque memberRef for timeline rows in the same session, zero network I/O. */
  async timelineMemberRef(
    viewerUserId: number,
    chatSessionUid: string,
    targetUserId: RecordOwnerId,
    signingKey?: string,
  ): Promise<string> {
    return await this.sealChatMemberRef(viewerUserId, chatSessionUid, targetUserId, signingKey)
  }

  private async sealChatMemberRef(
    viewerUserId: number,
    chatSessionUid: string,
    targetUserId: RecordOwnerId,
    signingKey?: string,
  ): Promise<string> {
    const encoded = encodeOpaqueJson({
      version: 1,
      viewerUserId,
      chatSessionUid,
      targetUserId,
    } satisfies ArkmeChatMemberRefPayload)
    const signature = createHmac('sha256', signingKey ?? await this.runtime.stateStore.uniqueCode()).update(encoded).digest('base64url')
    return `${CHAT_MEMBER_REF_PREFIX}.${encoded}.${signature}`
  }

  private async openChatMemberRef(
    memberRef: string,
    expectedViewerUserId: number,
    expectedChatSessionUid: string,
    signingKey?: string,
  ): Promise<ArkmeChatMemberRefPayload> {
    const parts = memberRef.trim().split('.')
    if (parts.length !== 3 || parts[0] !== CHAT_MEMBER_REF_PREFIX) {
      throw new ArkmePluginError('chat-member-ref-invalid', '聊天成员引用无效', false)
    }
    const encoded = parts[1] ?? ''
    const supplied = Buffer.from(parts[2] ?? '', 'base64url')
    const expected = createHmac('sha256', signingKey ?? await this.runtime.stateStore.uniqueCode()).update(encoded).digest()
    if (supplied.length !== expected.length || !timingSafeEqual(supplied, expected)) {
      throw new ArkmePluginError('chat-member-ref-invalid', '聊天成员引用无效', false)
    }
    let raw: Record<string, unknown>
    try { raw = objectValue(decodeOpaqueJson(encoded)) }
    catch (error) { throw new ArkmePluginError('chat-member-ref-invalid', '聊天成员引用无效', false, 400, { cause: error }) }
    const result: ArkmeChatMemberRefPayload = {
      version: 1,
      viewerUserId: Math.trunc(numberValue(raw.viewerUserId)),
      chatSessionUid: stringValue(raw.chatSessionUid).trim(),
      targetUserId: recordOwnerId(raw.targetUserId),
    }
    if (raw.version !== 1 || result.viewerUserId !== expectedViewerUserId
      || result.chatSessionUid !== expectedChatSessionUid
      || !result.targetUserId) {
      throw new ArkmePluginError('chat-member-ref-invalid', '聊天成员引用与当前账号或会话不匹配', false, 403)
    }
    return result
  }

  private async sealChatHumanMentionRef(
    viewerUserId: number,
    chatSessionUid: string,
    targetUserId: number,
    displayNameSnapshot: string,
  ): Promise<string> {
    const normalizedDisplayNameSnapshot = normalizedJoinDisplayName(displayNameSnapshot)
    if (normalizedDisplayNameSnapshot === '') {
      throw new ArkmePluginError('chat-mention-ref-invalid', '真人 mention 展示名无效', false)
    }
    const encoded = encodeOpaqueJson({
      version: 1,
      viewerUserId,
      chatSessionUid,
      targetUserId,
      displayNameSnapshot: normalizedDisplayNameSnapshot,
    } satisfies ArkmeChatHumanMentionRefPayload)
    const signature = createHmac('sha256', await this.runtime.stateStore.uniqueCode())
      .update(`${CHAT_HUMAN_MENTION_REF_PREFIX}.${encoded}`).digest('base64url')
    return `${CHAT_HUMAN_MENTION_REF_PREFIX}.${encoded}.${signature}`
  }

  private async openChatHumanMentionRef(
    mentionRef: string,
    expectedViewerUserId: number,
    expectedChatSessionUid: string,
  ): Promise<ArkmeChatHumanMentionRefPayload> {
    const parts = mentionRef.trim().split('.')
    if (parts.length !== 3 || parts[0] !== CHAT_HUMAN_MENTION_REF_PREFIX) {
      throw new ArkmePluginError('chat-mention-ref-invalid', '真人 mention 引用无效', false)
    }
    const encoded = parts[1] ?? ''
    const supplied = Buffer.from(parts[2] ?? '', 'base64url')
    const expected = createHmac('sha256', await this.runtime.stateStore.uniqueCode())
      .update(`${CHAT_HUMAN_MENTION_REF_PREFIX}.${encoded}`).digest()
    if (supplied.length !== expected.length || !timingSafeEqual(supplied, expected)) {
      throw new ArkmePluginError('chat-mention-ref-invalid', '真人 mention 引用无效', false)
    }
    let raw: Record<string, unknown>
    try { raw = objectValue(decodeOpaqueJson(encoded)) }
    catch (error) { throw new ArkmePluginError('chat-mention-ref-invalid', '真人 mention 引用无效', false, 400, { cause: error }) }
    const result: ArkmeChatHumanMentionRefPayload = {
      version: 1,
      viewerUserId: Math.trunc(numberValue(raw.viewerUserId)),
      chatSessionUid: stringValue(raw.chatSessionUid).trim(),
      targetUserId: Math.trunc(numberValue(raw.targetUserId)),
      displayNameSnapshot: normalizedJoinDisplayName(raw.displayNameSnapshot),
    }
    if (raw.version !== 1 || result.viewerUserId !== expectedViewerUserId
      || result.chatSessionUid !== expectedChatSessionUid
      || !Number.isSafeInteger(result.targetUserId) || result.targetUserId <= 0
      || result.displayNameSnapshot === '') {
      throw new ArkmePluginError('chat-mention-ref-invalid', '真人 mention 引用与当前账号或会话不匹配', false, 403)
    }
    return result
  }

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
  }): ArkmeMessageActionRefPayload {
    const contentBlocks = input.contentBlocks ?? []
    const fileNames = contentBlocks
      .filter(block => block.kind === 'file' && block.fileName.trim() !== '')
      .slice(0, 5)
      .map(block => block.fileName.trim().slice(0, 256))
    const archiveRevision = typeof input.archiveRevision === 'number' && Number.isSafeInteger(input.archiveRevision) && input.archiveRevision >= 0
      ? input.archiveRevision
      : undefined
    return {
      version: 1,
      sourceKind: input.sourceKind,
      userId: input.userId,
      sourceOwnerRef: input.sourceOwnerRef,
      ...(input.audienceKey?{audienceKey:input.audienceKey}:{}),
      chatSessionUid: input.chatSessionUid,
      relationUid: input.relationUid,
      recordOwnerUserId: recordOwnerId(input.recordOwnerUserId),
      recordUid: input.recordUid,
      senderUserId: recordOwnerId(input.senderUserId),
      senderName: input.senderName.trim() || 'Arkme用户',
      title: arkmeEmojiTokenSafePrefix(input.title, 500, 'codeUnits'),
      textContent: arkmeEmojiTokenSafePrefix(input.textContent, input.displayKind === 1 || input.templateKind === 8 ? 40_000 : this.runtime.config.maxTextLength, 'codeUnits'),
      textFormat: input.textFormat ?? 'plain',
      sendAtMillis: Math.trunc(input.sendAtMillis),
      sourceSequence: Math.max(0, Math.trunc(numberValue(input.sourceSequence))),
      templateKind: Math.trunc(input.templateKind),
      displayKind: Math.trunc(input.displayKind),
      imageCount: contentBlocks.filter(block => block.kind === 'image').length,
      voiceCount: contentBlocks.filter(block => block.kind === 'audio').length,
      fileCount: contentBlocks.filter(block => block.kind === 'file').length,
      fileNames,
      ...(archiveRevision === undefined ? {} : { archiveRevision }),
    }
  }

  /**
   * Attach the same signed action reference used by authoritative timeline reads
   * directly to a confirmed send result. Signing is best-effort after the remote
   * write: a local key-store failure must never turn an accepted write into a
   * retryable send failure.
   */
  private async sendPersonalRecordCreate(
    session: ArkmeSessionCredentials,
    sourceRef: string,
    source: ArkmeSourceRefPayload,
    input: {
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
    },
  ): Promise<ArkmeSourceSendResult> {
    const createdRecordStatus = (raw: Record<string, unknown>, fallback = 0): number =>
      parsePositiveRecordInt(source.kind === 'topic' ? (raw.record_status ?? raw.status) : raw.status) ?? fallback
    const finish = async (
      confirmedRecordUid: string,
      status: number,
      version: number | undefined,
      confirmedSendAt: number | undefined,
    ) => await this.finishPersonalRecordSend(session, sourceRef, source, {
      recordUid: input.recordUid,
      confirmedRecordUid,
      status,
      version,
      ...(confirmedSendAt === undefined ? {} : { sendAtMillis: confirmedSendAt }),
      title: input.title,
      textContent: input.textContent,
      ...(input.tagText === undefined ? {} : { tagText: input.tagText }),
      ...(input.tagStartOffset === undefined ? {} : { tagStartOffset: input.tagStartOffset }),
      textFormat: input.textFormat,
      templateKind: input.templateKind,
      displayKind: input.displayKind,
      ...(input.assets === undefined ? {} : { assets: input.assets }),
      ...(input.attachConfirmedReferences === undefined ? {} : { attachConfirmedReferences: input.attachConfirmedReferences }),
      ...(input.swallowInvalidateError === undefined ? {} : { swallowInvalidateError: input.swallowInvalidateError }),
      ...(input.signal === undefined ? {} : { signal: input.signal }),
    })
    const settlePersonalReceipt = async (
      receipt: Extract<PersonalRecordWriteReceipt, { state: 'accepted' }>,
      mode: 'precheck' | 'after-rejection',
      attemptedSendAt?: number,
    ) => {
      const receiptActiveV1 = isAuthoritativeActiveV1Record(receipt.recordStatus, receipt.currentVersion)
      if (receipt.completionStatus === 'completed' && !receiptActiveV1) {
        return await finish(
          input.recordUid,
          receipt.recordStatus,
          receipt.currentVersion,
          receipt.acceptedAt,
        )
      }
      if (!receiptActiveV1) {
        // Record was edited or deleted while completion is still pending; do not replay v1 create.
        throw new ArkmePluginError('record-send-completion-pending', '记录已受理，服务端正在补齐同步，请稍后重试', true, 409, { writeOutcomeUnknown: true })
      }
      if (mode === 'after-rejection' && attemptedSendAt === receipt.acceptedAt) {
        throw new ArkmePluginError('record-create-conflict-unverified', '原快记内容冲突，未结案', false, 409)
      }
      let replayed: Record<string, unknown>
      try {
        replayed = await this.record.createPersonalRecord<Record<string, unknown>>(
          input.createPath,
          input.buildBody(receipt.acceptedAt),
          session,
          input.signal,
          { ...(input.trackWriteOutcome ? { trackWriteOutcome: true } : {}), omitSelfRoleSnapshot: true },
        )
      } catch (replayError) {
        if (!isRecordCreateRejection(replayError)) throw replayError
        let refreshedReceipt: PersonalRecordWriteReceipt
        try {
          refreshedReceipt = await readPersonalRecordWriteReceipt(this.runtime, session, input.recordUid, input.signal)
        } catch {
          throw replayError
        }
        if (refreshedReceipt.state === 'accepted') {
          const refreshedActiveV1 = isAuthoritativeActiveV1Record(refreshedReceipt.recordStatus, refreshedReceipt.currentVersion)
          if (refreshedReceipt.completionStatus === 'completed' && !refreshedActiveV1) {
            return await finish(
              input.recordUid,
              refreshedReceipt.recordStatus,
              refreshedReceipt.currentVersion,
              refreshedReceipt.acceptedAt,
            )
          }
          if (!refreshedActiveV1) {
            throw new ArkmePluginError('record-send-completion-pending', '记录已受理，服务端正在补齐同步，请稍后重试', true, 409, { writeOutcomeUnknown: true })
          }
        }
        throw replayError
      }
      return await finish(
        stringValue(replayed.record_uid).trim() || input.recordUid,
        createdRecordStatus(replayed, receipt.recordStatus),
        parsePositiveRecordInt(replayed.version),
        parsePositiveRecordInt(replayed.send_at) ?? receipt.acceptedAt,
      )
    }

    let sendAtMillis = input.initialSendAtMillis
    let refreshedSendAt = false
    if (
      input.refreshStalePersonalSendAt === true
      && input.queuedSendAtMillis !== undefined
      && Date.now() - input.queuedSendAtMillis > STALE_PERSONAL_SEND_AT_MS
    ) {
      const receipt = await readPersonalRecordWriteReceipt(this.runtime, session, input.recordUid, input.signal)
      if (receipt.state === 'accepted') {
        return await settlePersonalReceipt(receipt, 'precheck')
      }
      if (receipt.state === 'not_accepted') {
        sendAtMillis = Date.now()
        refreshedSendAt = sendAtMillis !== input.queuedSendAtMillis
      }
    }
    try {
      const result = await this.record.createPersonalRecord<Record<string, unknown>>(
        input.createPath,
        input.buildBody(sendAtMillis),
        session,
        input.signal,
        ...(input.trackWriteOutcome ? [{ trackWriteOutcome: true }] : []),
      )
      return await finish(
        stringValue(result.record_uid).trim() || input.recordUid,
        createdRecordStatus(result),
        parsePositiveRecordInt(result.version),
        parsePositiveRecordInt(result.send_at) ?? sendAtMillis,
      )
    } catch (error) {
      // Only reconcile a 40001 create rejection for a frozen durable task when either we just observed
      // not_accepted and refreshed send_at (race with an earlier attempt) or the backend explicitly
      // returned ErrRecordStaleVersion ("record version is stale", i.e. server record is already v2+/deleted).
      // Unfrozen direct sends and same-version payload/topic conflicts always preserve backend 40001 rejections.
      if (input.canReconcileCreateRejection !== true || (!refreshedSendAt && !isRecordStaleVersionError(error)) || !isRecordCreateRejection(error)) throw error
      let receipt: PersonalRecordWriteReceipt
      try {
        receipt = await readPersonalRecordWriteReceipt(this.runtime, session, input.recordUid, input.signal)
      } catch {
        throw error
      }
      if (receipt.state === 'accepted') {
        try {
          return await settlePersonalReceipt(receipt, 'after-rejection', sendAtMillis)
        } catch (settleError) {
          if (settleError instanceof ArkmePluginError && settleError.code === 'record-create-conflict-unverified') {
            throw error
          }
          throw settleError
        }
      }
      throw error
    }
  }

  private async finishPersonalRecordSend(
    session: ArkmeSessionCredentials,
    sourceRef: string,
    source: ArkmeSourceRefPayload,
    input: {
      recordUid: string
      confirmedRecordUid: string
      status: number
      version: number | undefined
      sendAtMillis?: number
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
    },
  ): Promise<ArkmeSourceSendResult> {
    const activeV1 = isAuthoritativeActiveV1Record(input.status, input.version)
    if (activeV1) {
      await this.record.syncCreatedRecordTags?.(
        input.confirmedRecordUid,
        input.tagText ?? input.textContent,
        session.userId,
        input.signal,
        input.tagStartOffset === undefined ? input.textFormat : undefined,
        input.tagStartOffset,
      )
    } else {
      reconcileSelfFeedSuperseded(this.runtime, session.userId, input.confirmedRecordUid, input.status, input.version)
    }
    if (input.swallowInvalidateError) {
      try { await this.realtime.invalidateRecordProjection({ contentOnly: true }) } catch { /* Accepted owner truth survives a local refresh failure. */ }
    } else {
      await this.realtime.invalidateRecordProjection({ contentOnly: true })
    }
    const baseResult: ArkmeSourceSendResult = {
      sourceRef,
      itemUid: input.confirmedRecordUid,
      status: input.status,
      ...(input.sendAtMillis === undefined ? {} : { sendAtMillis: input.sendAtMillis }),
      ...(input.version === undefined ? {} : { recordVersion: input.version }),
      ...(activeV1 ? {} : { contentSuperseded: true as const }),
      localState: 'synced',
    }
    if (!activeV1 || input.attachConfirmedReferences === false) {
      return baseResult
    }
    return await this.withConfirmedSendReferences(baseResult, session, {
      sourceKind: 'record',
      sourceOwnerRef: source.ownerRef,
      recordUid: input.recordUid,
      title: input.title,
      textContent: input.textContent,
      textFormat: input.textFormat,
      sendAtMillis: input.sendAtMillis ?? Date.now(),
      templateKind: input.templateKind,
      displayKind: input.displayKind,
      ...(input.assets === undefined ? {} : { assets: input.assets }),
    })
  }

  private async withConfirmedSendReferences(
    sent: ArkmeSourceSendResult,
    session: ArkmeSessionCredentials,
    input: ArkmeSentMessageActionInput,
  ): Promise<ArkmeSourceSendResult> {
    if (sent.localState !== 'synced' || sent.contentSuperseded) return sent
    const recordUid = sent.itemUid.trim() || input.recordUid.trim()
    const relationUid = input.relationUid?.trim() ?? ''
    if (recordUid === '' || (input.sourceKind === 'chat_relation' && relationUid === '')) return sent
    const contentBlocks: ArkmeTimelineItem['contentBlocks'] = input.assets?.map((asset, sortOrder) => ({
      kind: asset.fileKind === 1 ? 'image' : asset.fileKind === 2 ? 'audio' : asset.fileKind === 3 ? 'video' : 'file',
      mediaRef: '',
      fileAssetUid: asset.fileAssetUid,
      fileName: asset.fileName,
      mimeType: asset.mimeType,
      size: asset.size,
      sortOrder,
    }))
    try {
      const signingKey = await this.runtime.stateStore.uniqueCode()
      const source=input.sourceKind==='chat_relation'?await this.source.openSourceRef(sent.sourceRef,session.userId):undefined
      const audienceKey=source?.groupDelegation?await this.source.sourceScopeKey(source):undefined
      const representation = input.sourceKind === 'chat_relation'
        ? await new GroupRepresentationCodec(this.runtime).snapshot(input.representation, session.userId) : undefined
      const withAction: ArkmeSourceSendResult = {
        ...sent,
        ...(representation === undefined ? {} : { representation }),
        messageActionRef: this.sealMessageActionRef(this.messageActionRefPayload({
          sourceKind: input.sourceKind,
          ...(audienceKey?{audienceKey}:{}),
          userId: session.userId,
          sourceOwnerRef: input.sourceOwnerRef,
          chatSessionUid: input.sourceKind === 'chat_relation' ? input.sourceOwnerRef : '',
          relationUid: input.sourceKind === 'chat_relation' ? relationUid : '',
          recordOwnerUserId: session.userId,
          recordUid,
          senderUserId: session.userId,
          senderName: '我',
          title: input.title,
          textContent: input.textContent,
          textFormat: input.textFormat ?? 'plain',
          sendAtMillis: input.sendAtMillis,
          ...(sent.sequence === undefined ? {} : { sourceSequence: sent.sequence }),
          templateKind: input.templateKind,
          displayKind: input.displayKind,
          ...(contentBlocks === undefined ? {} : { contentBlocks }),
        }), signingKey),
      }
      if (input.sourceKind !== 'record' || sent.status !== 1) return withAction
      try {
        const source = await this.source.openSourceRef(sent.sourceRef, session.userId)
        if (source.kind !== 'send_to_self' && source.kind !== 'default_category' && source.kind !== 'topic') return withAction
        return { ...withAction, recordTopicAssignmentRef: sealRecordTopicAssignmentRef({
          userId: session.userId, sourceKind: source.kind, sourceOwnerRef: source.ownerRef,
          recordUid, sourceTopicUid: source.kind === 'topic' ? source.ownerRef : '',
        }, signingKey) }
      } catch { return withAction }
    } catch {
      return sent
    }
  }

  private withPersonalRecordCapabilities(
    source: ArkmeSourceRefPayload, item: ArkmeTimelineItem, userId: number, signingKey: string,
    recordOwnerUserId: number, sourceTopicUid: string | undefined,
  ): ArkmeTimelineItem {
    item = { ...item, ...recordDeletionCapability({ userId, sourceKind: source.kind, sourceOwnerRef: source.ownerRef,
      recordUid: item.itemUid, recordVersion: item.recordVersion ?? 0, recordOwnerUserId,
      isMe: item.isMe === true, status: item.status }, signingKey) }
    if ((source.kind !== 'send_to_self' && source.kind !== 'default_category' && source.kind !== 'topic')
      || recordOwnerUserId !== userId || item.status !== 1 || item.itemUid.trim() === '' || sourceTopicUid === undefined) return item
    return { ...item, recordTopicAssignmentRef: sealRecordTopicAssignmentRef({
      userId, sourceKind: source.kind, sourceOwnerRef: source.ownerRef, recordUid: item.itemUid, sourceTopicUid,
    }, signingKey) }
  }

  private withRecordMessageActionRef(
    source: ArkmeSourceRefPayload,
    item: ArkmeTimelineItem,
    userId: number,
    signingKey: string,
  ): ArkmeTimelineItem {
    if ((source.kind !== 'send_to_self' && source.kind !== 'default_category' && source.kind !== 'topic')
      || item.itemUid.trim() === '' || !item.isMe) {
      return item
    }
    return {
      ...item,
      messageActionRef: this.sealMessageActionRef(this.messageActionRefPayload({
        sourceKind: 'record',
        userId,
        sourceOwnerRef: source.ownerRef,
        chatSessionUid: '',
        relationUid: '',
        recordOwnerUserId: userId,
        recordUid: item.itemUid,
        senderUserId: userId,
        senderName: item.senderName,
        title: item.title,
        textContent: item.textContent,
      textFormat: item.textFormat ?? 'plain',
        sendAtMillis: item.sendAtMillis,
        templateKind: item.templateKind ?? 1,
        displayKind: item.displayKind ?? 0,
        contentBlocks: item.contentBlocks,
        ...(item.archiveRevision === undefined ? {} : { archiveRevision: item.archiveRevision }),
      }), signingKey),
    }
  }

  private sealMessageActionRef(payload: ArkmeMessageActionRefPayload, signingKey: string): string {
    const encoded = encodeOpaqueJson(payload)
    const signature = createHmac('sha256', signingKey).update(encoded).digest('base64url')
    return `arkme-message-action-v1.${encoded}.${signature}`
  }

  private async openMessageActionRefs(
    actionRefs: readonly string[],
    expectedUserId: number,
    source: ArkmeSourceRefPayload,
  ): Promise<ArkmeMessageActionRefPayload[]> {
    const normalizedRefs = actionRefs.map(value => value.trim()).filter(value => value !== '')
    const uniqueRefs = new Set(normalizedRefs)
    if (normalizedRefs.length !== uniqueRefs.size) {
      throw new ArkmePluginError('message-actions-selection-invalid', '不能选择重复消息', false)
    }
    const references: ArkmeMessageActionRefPayload[] = []
    const relationIdentities = new Set<string>()
    for (const actionRef of normalizedRefs) {
      const reference = await this.openMessageActionRef(actionRef, expectedUserId, source)
      const relationIdentity = reference.sourceKind === 'chat_relation'
        ? `chat_relation\u0000${reference.chatSessionUid}\u0000${reference.relationUid}`
        : `record\u0000${String(reference.recordOwnerUserId)}\u0000${reference.recordUid}`
      if (!relationIdentities.add(relationIdentity)) {
        throw new ArkmePluginError('message-actions-selection-invalid', '不能选择重复消息', false)
      }
      references.push(reference)
    }
    return references
  }

  private async openMessageActionRef(
    actionRef: string,
    expectedUserId: number,
    source: ArkmeSourceRefPayload,
  ): Promise<ArkmeMessageActionRefPayload> {
    const parts = actionRef.trim().split('.')
    if (parts.length !== 3 || parts[0] !== 'arkme-message-action-v1') {
      throw new ArkmePluginError('message-action-ref-invalid', '消息操作引用无效，请刷新后重试', false)
    }
    const payload = parts[1] ?? ''
    const supplied = Buffer.from(parts[2] ?? '', 'base64url')
    const expected = createHmac('sha256', await this.runtime.stateStore.uniqueCode()).update(payload).digest()
    if (supplied.length !== expected.length || !timingSafeEqual(supplied, expected)) {
      throw new ArkmePluginError('message-action-ref-invalid', '消息操作引用无效，请刷新后重试', false)
    }
    let parsed: Record<string, unknown>
    try { parsed = objectValue(decodeOpaqueJson(payload)) }
    catch (error) {
      throw new ArkmePluginError('message-action-ref-invalid', '消息操作引用无效，请刷新后重试', false, 400, { cause: error })
    }
    const fileNames = listValue(parsed.fileNames).map(value => stringValue(value).trim()).filter(value => value !== '').slice(0, 5)
    const sourceKind = stringValue(parsed.sourceKind).trim()
    const result: ArkmeMessageActionRefPayload = {
      version: 1,
      sourceKind: sourceKind === 'record' ? 'record' : 'chat_relation',
      userId: Math.trunc(numberValue(parsed.userId)),
      sourceOwnerRef: stringValue(parsed.sourceOwnerRef).trim(),
      ...(parsed.audienceKey!==undefined?{audienceKey:stringValue(parsed.audienceKey)}:{}),
      chatSessionUid: stringValue(parsed.chatSessionUid).trim(),
      relationUid: stringValue(parsed.relationUid).trim(),
      recordOwnerUserId: recordOwnerId(parsed.recordOwnerUserId),
      recordUid: stringValue(parsed.recordUid).trim(),
      senderUserId: recordOwnerId(parsed.senderUserId),
      senderName: stringValue(parsed.senderName).trim() || 'Arkme用户',
      title: stringValue(parsed.title),
      textContent: stringValue(parsed.textContent),
      textFormat: arkmeRecordTextFormat(parsed),
      sendAtMillis: Math.trunc(numberValue(parsed.sendAtMillis)),
      sourceSequence: Math.max(0, Math.trunc(numberValue(parsed.sourceSequence))),
      templateKind: Math.trunc(numberValue(parsed.templateKind)),
      displayKind: Math.trunc(numberValue(parsed.displayKind)),
      imageCount: Math.max(0, Math.trunc(numberValue(parsed.imageCount))),
      voiceCount: Math.max(0, Math.trunc(numberValue(parsed.voiceCount))),
      fileCount: Math.max(0, Math.trunc(numberValue(parsed.fileCount))),
      fileNames,
      ...(typeof parsed.archiveRevision === 'number' && Number.isSafeInteger(parsed.archiveRevision) && parsed.archiveRevision >= 0
        ? { archiveRevision: parsed.archiveRevision }
        : {}),
    }
    const matchesChatSource = result.sourceKind === 'chat_relation'
      && (source.kind === 'private_chat' || source.kind === 'group_chat')
      && result.sourceOwnerRef === source.ownerRef
      && result.chatSessionUid === source.ownerRef
      && result.relationUid !== ''
      && result.recordUid !== ''
    const matchesRecordSource = result.sourceKind === 'record'
      && (source.kind === 'send_to_self' || source.kind === 'default_category' || source.kind === 'topic')
      && result.sourceOwnerRef === source.ownerRef
      && result.chatSessionUid === ''
      && result.relationUid === ''
      && result.recordOwnerUserId === expectedUserId
      && result.recordUid !== ''
    const audienceKey=source.groupDelegation?await this.source.sourceScopeKey(source):undefined
    if (parsed.version !== 1 || result.userId !== expectedUserId || result.audienceKey!==audienceKey || (!matchesChatSource && !matchesRecordSource)) {
      throw new ArkmePluginError('message-action-ref-invalid', '消息操作引用与当前账号或会话不匹配，请刷新后重试', false, 403)
    }
    return result
  }


  private forwardClientRequestId(targetChatSessionUid: string, references: readonly ArkmeMessageActionRefPayload[], sendAtMillis: number): string {
    const sourceIdentity = references.map(reference => reference.sourceKind === 'chat_relation'
      ? `chat_record:${reference.chatSessionUid}:${reference.relationUid}`
      : reference.recordUid).join('|')
    const sourceHash = createHash('sha256').update(sourceIdentity).digest('hex').slice(0, 16)
    return `forward_${targetChatSessionUid}_${String(Math.trunc(sendAtMillis))}_${sourceHash}`
  }

  private forwardReferencesOrderedForCommand(references: ArkmeMessageActionRefPayload[]): ArkmeMessageActionRefPayload[] {
    if (references.length < 2 || !references.every(reference =>
      reference.sourceKind === 'chat_relation' && reference.sourceSequence > 0 && reference.chatSessionUid.trim() !== '',
    )) {
      return references
    }
    const sourceSessionUid = references[0]?.chatSessionUid.trim() ?? ''
    if (sourceSessionUid === '' || !references.every(reference => reference.chatSessionUid.trim() === sourceSessionUid)) {
      return references
    }
    const ordered = references.map((reference, index) => ({ reference, index }))
      .sort((left, right) => {
        const sequenceCompare = left.reference.sourceSequence - right.reference.sourceSequence
        return sequenceCompare === 0 ? left.index - right.index : sequenceCompare
      })
      .map(item => item.reference)
    return ordered.every((reference, index) => reference === references[index]) ? references : ordered
  }

  private validateForwardReferences(references: readonly ArkmeMessageActionRefPayload[]): void {
    const sourceTypes = new Set(references.map(reference => reference.sourceKind))
    if (sourceTypes.size > 1) {
      throw new ArkmePluginError('message-actions-selection-invalid', '暂不支持混合转发不同类型的消息', false)
    }
    if (!sourceTypes.has('chat_relation')) return
    const sourceChatSessionUids = new Set(references.map(reference => reference.chatSessionUid.trim()).filter(value => value !== ''))
    if (sourceChatSessionUids.size > 1) {
      throw new ArkmePluginError('message-actions-selection-invalid', '暂不支持跨会话转发聊天消息', false)
    }
  }

  private forwardSourceItemBody(reference: ArkmeMessageActionRefPayload,accessRef?:string): Record<string, unknown> {
    if (reference.sourceKind === 'chat_relation') {
      return {
        source_type: 'chat_record',
        record_uid: reference.recordUid,
        source_chat_session_uid: reference.chatSessionUid,
        source_rel_uid: reference.relationUid,
        ...(accessRef?{access_ref:accessRef}:{}),
        ...(reference.sourceSequence > 0 ? { source_seq: reference.sourceSequence } : {}),
      }
    }
    return {
      source_type: 'record',
      record_uid: reference.recordUid,
    }
  }

  sealMessageRef(userId: number, chatSessionUid: string, relationUid: string, signingKey: string,audienceKey?:string): string {
      const payload = encodeOpaqueJson({ version: 1, userId, chatSessionUid, relationUid,...(audienceKey?{audienceKey}:{}) } satisfies ArkmeMessageRefPayload)
      const signature = createHmac('sha256', signingKey).update(payload).digest('base64url')
      return `arkme-message-v1.${payload}.${signature}`
    }

  private sealMessageWithdrawalRef(
    userId: number,
    chatSessionUid: string,
    relationUid: string,
    signingKey: string,
    audienceKey?:string,
  ): string {
    const payload = encodeOpaqueJson({
      version: 1, userId, chatSessionUid, relationUid,...(audienceKey?{audienceKey}:{}),
    } satisfies ArkmeMessageWithdrawalRefPayload)
    const signature = createHmac('sha256', signingKey).update(payload).digest('base64url')
    return `${MESSAGE_WITHDRAWAL_REF_PREFIX}.${payload}.${signature}`
  }

  private async openMessageWithdrawalRef(
    messageWithdrawalRef: string,
    expectedUserId: number,
  ): Promise<ArkmeMessageWithdrawalRefPayload> {
    const parsed = await this.openSignedOpaquePayload(
      messageWithdrawalRef,
      MESSAGE_WITHDRAWAL_REF_PREFIX,
      'message-withdrawal-ref-invalid',
      '消息撤回引用无效，请刷新后重试',
    )
    const result: ArkmeMessageWithdrawalRefPayload = {
        ...(parsed.audienceKey===undefined?{}:{audienceKey:stringValue(parsed.audienceKey)}),
      version: 1,
      userId: Math.trunc(numberValue(parsed.userId)),
      chatSessionUid: stringValue(parsed.chatSessionUid).trim(),
      relationUid: stringValue(parsed.relationUid).trim(),
    }
    if (parsed.audienceKey!==undefined&&(!result.audienceKey||result.audienceKey.length>256) || parsed.version !== 1 || result.userId !== expectedUserId
      || result.chatSessionUid === '' || result.relationUid === '') {
      throw new ArkmePluginError('message-withdrawal-ref-invalid', '消息撤回引用与当前账号不匹配', false, 403)
    }
    return result
  }

  private async sealJoinRestrictionCursor(payload: ArkmeJoinRestrictionCursorPayload): Promise<string> {
    const encoded = encodeOpaqueJson(payload)
    const signature = createHmac('sha256', await this.runtime.stateStore.uniqueCode()).update(encoded).digest('base64url')
    return `${JOIN_RESTRICTION_CURSOR_PREFIX}.${encoded}.${signature}`
  }

  private async openJoinRestrictionCursor(
    cursor: string,
    expectedUserId: number,
    expectedChatSessionUid: string,
  ): Promise<ArkmeJoinRestrictionCursorPayload> {
    const parsed = await this.openSignedOpaquePayload(
      cursor,
      JOIN_RESTRICTION_CURSOR_PREFIX,
      'join-restriction-cursor-invalid',
      '限制名单游标无效，请重新打开',
    )
    const result: ArkmeJoinRestrictionCursorPayload = {
      version: 1,
      userId: Math.trunc(numberValue(parsed.userId)),
      chatSessionUid: stringValue(parsed.chatSessionUid).trim(),
      updatedAt: Math.trunc(numberValue(parsed.updatedAt)),
      targetUserId: Math.trunc(numberValue(parsed.targetUserId)),
    }
    if (parsed.version !== 1 || result.userId !== expectedUserId
      || result.chatSessionUid !== expectedChatSessionUid
      || result.updatedAt <= 0 || result.targetUserId <= 0) {
      throw new ArkmePluginError('join-restriction-cursor-invalid', '限制名单游标与当前账号或群聊不匹配', false, 403)
    }
    return result
  }

  private async openSignedOpaquePayload(
    reference: string,
    prefix: string,
    code: string,
    message: string,
  ): Promise<Record<string, unknown>> {
    const parts = reference.trim().split('.')
    if (parts.length !== 3 || parts[0] !== prefix) throw new ArkmePluginError(code, message, false)
    const encoded = parts[1] ?? ''
    const supplied = Buffer.from(parts[2] ?? '', 'base64url')
    const expected = createHmac('sha256', await this.runtime.stateStore.uniqueCode()).update(encoded).digest()
    if (supplied.length !== expected.length || !timingSafeEqual(supplied, expected)) {
      throw new ArkmePluginError(code, message, false)
    }
    try { return objectValue(decodeOpaqueJson(encoded)) }
    catch (error) { throw new ArkmePluginError(code, message, false, 400, { cause: error }) }
  }
  async openMessageRef(messageRef: string, expectedUserId: number): Promise<ArkmeMessageRefPayload> {
      const parts = messageRef.trim().split('.')
      if (parts.length !== 3 || parts[0] !== 'arkme-message-v1') {
        throw new ArkmePluginError('message-ref-invalid', 'Arkme 消息引用无效', false)
      }
      const payload = parts[1] ?? ''
      const supplied = Buffer.from(parts[2] ?? '', 'base64url')
      const expected = createHmac('sha256', await this.runtime.stateStore.uniqueCode()).update(payload).digest()
      if (supplied.length !== expected.length || !timingSafeEqual(supplied, expected)) {
        throw new ArkmePluginError('message-ref-invalid', 'Arkme 消息引用无效', false)
      }
      let parsed: Record<string, unknown>
      try {
        parsed = objectValue(decodeOpaqueJson(payload))
      } catch (error) {
        throw new ArkmePluginError('message-ref-invalid', 'Arkme 消息引用无效', false, 400, { cause: error })
      }
      const result: ArkmeMessageRefPayload = {
        ...(parsed.audienceKey===undefined?{}:{audienceKey:stringValue(parsed.audienceKey)}),
        version: 1,
        userId: numberValue(parsed.userId),
        chatSessionUid: stringValue(parsed.chatSessionUid).trim(),
        relationUid: stringValue(parsed.relationUid).trim(),
      }
      if (parsed.audienceKey!==undefined&&(!result.audienceKey||result.audienceKey.length>256) || parsed.version !== 1 || result.userId !== expectedUserId || result.chatSessionUid === ''
        || result.relationUid === '') {
        throw new ArkmePluginError('message-ref-invalid', 'Arkme 消息引用与当前账号不匹配', false, 403)
      }
      return result
    }
}
