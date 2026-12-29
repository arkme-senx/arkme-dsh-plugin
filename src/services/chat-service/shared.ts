// PARITY_SPEC: docs/feature-parity/background-sound-progressive-status.md@v1 | docs/feature-parity/member-join-display-name.md@v1 | docs/feature-parity/historical-sender-avatar.md@v2 | docs/feature-parity/desktop-proxy-im-latency.md@v3 | docs/feature-parity/retire-at-asen-mention.md@v1
import { ChatReadRecovery } from '../../chat-read-recovery.js'
import { validateStickerProvenanceWire } from '../../sticker-pack-contract.js'
import { groupInteractionTrace, groupInteractionTraceKey, groupInteractionTraceEnabled } from '../../group-interaction-diagnostics.js'
import { thoughtReplyFromWire } from '../../thought-reply.js'
import { snapshotDateLabel, snapshotMovement, snapshotWeatherText, snapshotPositionLabel } from '../../record-snapshot-presentation.js'
import { readTeamRepresentationDisplay, bindGroupSourceRepresentation } from '../group-representation.js'
import type { TeamRepresentationSelection } from '../../team-group-contract.js'
import { projectedMessageQuote } from '../../message-quote.js'
import { selfRoleSnapshotFromCloud } from '../../self-role-sync-store.js'
import { recordOwnerId, type RecordOwnerId } from '../../record-owner-id.js'
import { identifyTimelineSender, type BotDisplayProfilesReader } from '../../chat-sender-display.js'
import { CallHistoryService } from '../call-history-service.js'
import { arkmeRecordTextFormat, arkmeMarkdownHashTagRanges } from '../../markdown.js'
import { MemberEventService } from '../member-event-service.js'
import { postChatMessageCreation } from '../direct-message-admission-service.js'
import type { ArkmeSessionCredentials } from '../../keychain-store.js'
import type { ArkmeConversationMemberJoinEvent, ArkmeGroupMemberRole, ArkmeGroupMemberStatus, ArkmeMessageCopyLinkExtensionItem, ArkmeMessageCopyLinkRecordContext, ArkmeMessageCopyLinkPresentationNode, ArkmeMessageCopyLinkSnapshotItem, ArkmeMessageCopyLinkSourceAnchor, ArkmeMessageSnapshotDetail, ArkmeRichSendInput, ArkmeRecordCaptureContext, ArkmeRecordLocationCapture, ArkmeSourceItem, ArkmeSourceReadResult, ArkmeSourceSendResult, ArkmeTimelineCursor, ArkmeTimelineItem, ArkmeUploadedAsset } from '../../types.js'
import { ArkoService } from '../arko-service.js'
import { BotService } from '../bot-service.js'
import { GroupAiPolishService } from '../group-ai-polish-service.js'
import { MediaService } from '../media-service.js'
import { MessageActionService } from '../message-action-service.js'
import { ProfileService } from '../profile-service.js'
import { ArkmePrivacyVisibilityService, arkmePrivacyLockedTopic } from '../privacy-visibility.js'
import { RecordService } from '../record-service.js'
import { ArkmePluginError, ArkmeUpstreamResponseError, ServiceRuntime, objectValue, stringValue, type ArkmeRemoteRequestOptions } from '../service.js'
import { arkmeRichBackgroundSound, arkmeBackgroundSoundContent } from '../../record-background-sound.js'
import { arkmeHashTagPayload } from '../../hashtag.js'
import { SourceService, type ArkmeSourceRefPayload } from '../source-service.js'

export interface ChatServiceCore {
  readonly runtime: ServiceRuntime
  readonly source: SourceService
  readonly profile: ProfileService
  readonly media: MediaService
  readonly record: RecordService
  readonly bot: BotService
  readonly arko: ArkoService
  readonly aiPolish: GroupAiPolishService
  readonly realtime: ArkmeChatRealtimePort
  readonly privacy: ArkmePrivacyVisibilityService
  readonly messageActions: MessageActionService | undefined
  readonly callHistory: CallHistoryService
  readonly senderProfiles: BotDisplayProfilesReader
  readonly forwardToTeam: ((input: import('../team-message-forward-service.js').RecordTeamForwardInput, signal?: AbortSignal) => Promise<ArkmeSourceSendResult>) | undefined
  readonly readRecovery: ChatReadRecovery<ArkmeSourceReadResult> | undefined
  readonly memberEvents: MemberEventService
  serializeFavoriteStickerMutation<T>(work: () => Promise<T>): Promise<T>
}



export interface ArkmeMessageRefPayload {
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

export interface ArkmeMessageWithdrawalRefPayload {
  audienceKey?:string
  version: 1
  userId: number
  chatSessionUid: string
  relationUid: string
}

export interface ArkmeJoinRestrictionCursorPayload {
  version: 1
  userId: number
  chatSessionUid: string
  updatedAt: number
  targetUserId: number
}

export interface ArkmeMessageActionRefPayload {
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

export interface ArkmeSentMessageActionInput {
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

export interface ArkmeSharedRecordingDetailRefPayload {
  audienceKey?: string
  version: 1
  viewerUserId: number
  chatSessionUid: string
  relationUid: string
  recordOwnerUserId: RecordOwnerId
  recordUid: string
  sequence: number
}

export interface ArkmeChatMemberRefPayload {
  version: 1
  viewerUserId: number
  chatSessionUid: string
  targetUserId: RecordOwnerId
}

export interface ArkmeChatHumanMentionRefPayload {
  version: 1
  viewerUserId: number
  chatSessionUid: string
  targetUserId: number
  displayNameSnapshot: string
}

export interface OfficialAuthorPrivateChatCreateResult {
  rm_subject_id?: unknown
  already_exist?: unknown
}

// Mirrors the mobile contact-author backend contract used by /api/v1/private/create-chat-ref-asen.
export const OFFICIAL_AUTHOR_USER_ID = 11

export const OFFICIAL_AUTHOR_FALLBACK_DISPLAY_NAME = '即' + '我作者'

// Retired legacy @阿森 bot_uid retained solely for graceful stripping of pre-upgrade local drafts/requests.
export const RESERVED_ASEN_BOT_UID = 'asen'

export const MAX_MESSAGE_COPY_LINK_ITEMS = 100

export const TOPIC_SUBTREE_READ_CONCURRENCY = 6

export const RECORD_UID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i

export const CHAT_MEMBER_REF_PREFIX = 'arkme-chat-member-v1'

export const MESSAGE_WITHDRAWAL_REF_PREFIX = 'arkme-message-withdrawal-v1'

export const JOIN_RESTRICTION_CURSOR_PREFIX = 'arkme-join-restriction-cursor-v1'

export const CHAT_HUMAN_MENTION_REF_PREFIX = 'arkme-chat-human-mention-v1'

export interface ArkmeTopicTimelineRawStream {
  topic: ArkmeSourceItem
  topicUid: string
  records: unknown[]
  hasMore: boolean
  nextCursor?: ArkmeTimelineCursor
}

export interface ArkmeChatRealtimePort {
  beginLocalReadCursor(userId: number, sessionUid: string, sequence: number): (confirmedSequence?: number) => void
  emitChatClientEvent(event: Parameters<import('../chat-realtime-service.js').ChatRealtimeService['emitChatClientEvent']>[0]): void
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

export function numberValue(value: unknown): number {
  return typeof value === 'number' && Number.isFinite(value) ? value : 0
}

export function finiteNumberValue(value: unknown): number | undefined {
  if (typeof value === 'number' && Number.isFinite(value)) return value
  if (typeof value === 'string' && value.trim() !== '') {
    const parsed = Number(value)
    if (Number.isFinite(parsed)) return parsed
  }
  return undefined
}

export function positiveNumberValue(...values: unknown[]): number | undefined {
  for (const value of values) {
    const parsed = finiteNumberValue(value)
    if (parsed !== undefined && parsed > 0) return parsed
  }
  return undefined
}

export function nonNegativeNumberValue(...values: unknown[]): number | undefined {
  for (const value of values) {
    const parsed = finiteNumberValue(value)
    if (parsed !== undefined && parsed >= 0) return parsed
  }
  return undefined
}

export function booleanValue(value: unknown): boolean { return value === true }

export function timelineCaptureContext(payload: Record<string, unknown>): ArkmeRecordCaptureContext | undefined {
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

export function epochMillis(value: unknown): number | undefined {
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
export function firstRecordEpochMillis(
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

export function firstSnapshotText(...values: unknown[]): string | undefined {
  for (const value of values) {
    const text = stringValue(value).trim()
    if (text !== '') return text
  }
  return undefined
}

export function snapshotLocationCapture(value: Record<string, unknown>): ArkmeRecordLocationCapture | undefined {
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

export function snapshotLocationContext(value: unknown): Record<string, unknown> {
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
export function mergeSnapshotLocationContext(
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

export function snapshotMediaIdentity(media: Record<string, unknown>): string | undefined {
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

export function snapshotBackgroundMedia(values: Record<string, unknown>): Record<string, unknown>[] {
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

export function isSnapshotBackgroundMedia(media: Record<string, unknown>): boolean {
  return integerLikeValue(media.content_file_role ?? media.contentFileRole) === 4
    || integerLikeValue(media.binding_type ?? media.bindingType) === 4
    || integerLikeValue(media.file_type ?? media.fileType ?? media.type) === 5
}

export function snapshotBackgroundUploadState(media: Record<string, unknown>): 'pending' | 'failed' | 'ready' | undefined {
  const upload = objectValue(media.upload)
  if (Object.keys(upload).length === 0) return undefined
  const state = firstSnapshotText(upload.state)?.toLowerCase()
  if (state === 'pending' || state === 'failed' || state === 'ready') return state
  return undefined
}

export interface ArkmeSnapshotBackgroundMediaAsset {
  fileAssetUid: string
  progressive: boolean
  sortOrder: number
}

export function snapshotBackgroundMediaAssets(values: Record<string, unknown>): ArkmeSnapshotBackgroundMediaAsset[] {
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

export function snapshotBackgroundHasReadyMedia(values: Record<string, unknown>): boolean {
  return snapshotBackgroundMedia(values).some(file => {
    if (!isSnapshotBackgroundMedia(file)) return false
    const uploadState = snapshotBackgroundUploadState(file)
    if (uploadState === 'pending' || uploadState === 'failed') return false
    return snapshotMediaIdentity(file) !== undefined
  })
}

export function snapshotBackgroundAmplitudes(values: Record<string, unknown>): number[] {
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

export function snapshotBackgroundUploadInfo(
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
export function snapshotBackgroundValuesFromChatRaw(raw: Record<string, unknown>): Record<string, unknown> {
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

export function snapshotDetailFromChatRaw(raw: Record<string, unknown>, fallback: { itemUid: string; textContent: string; sendAtMillis: number }): ArkmeMessageSnapshotDetail {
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

export function listValue(value: unknown): unknown[] { return Array.isArray(value) ? value : [] }

export function chatMemberRole(value: unknown): ArkmeGroupMemberRole {
  if (value === 'owner' || value === 1) return 'owner'
  if (value === 'admin' || value === 2) return 'admin'
  if (value === 'member' || value === 'participant' || value === 3) return 'member'
  return 'unknown'
}

export function chatMemberStatus(value: unknown): ArkmeGroupMemberStatus {
  if (value === 'active' || value === 1) return 'active'
  if (value === 'left' || value === 2) return 'left'
  if (value === 'removed' || value === 3) return 'removed'
  return 'unknown'
}

export function integerLikeValue(value: unknown): number {
  if (typeof value === 'number' && Number.isFinite(value)) return Math.trunc(value)
  if (typeof value === 'string' && value.trim() !== '') {
    const parsed = Number(value.trim())
    if (Number.isFinite(parsed)) return Math.trunc(parsed)
  }
  return 0
}

export function chatRecordOwnerUserId(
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

export function chatTimelineItemSupportsQuickNoteDetails(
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

export function epochMillisValue(value: unknown): number {
  const timestamp = integerLikeValue(value)
  return timestamp > 0 && timestamp < 100_000_000_000 ? timestamp * 1000 : timestamp
}

export function messageCopyLinkMediaItemFromData(value: unknown): ArkmeMessageCopyLinkSnapshotItem['mediaItems'][number] {
  const data = objectValue(value)
  return {
    fileKind: integerLikeValue(data.file_kind),
    fileName: stringValue(data.file_name),
    size: Math.max(0, integerLikeValue(data.size)),
  }
}

export function messageCopyLinkStructuredContentFromData(value: unknown): ArkmeMessageCopyLinkSnapshotItem['structuredContent'] | undefined {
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

export function messageCopyLinkSnapshotItemFromData(value: unknown): ArkmeMessageCopyLinkSnapshotItem {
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

export function messageCopyLinkPresentationNodesFromData(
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

export function messageCopyLinkSourceAnchorFromData(value: unknown): ArkmeMessageCopyLinkSourceAnchor {
  const data = objectValue(value)
  return {
    relationUid: stringValue(data.rel_uid),
    recordUid: stringValue(data.record_uid),
    recordOwnerUserId: recordOwnerId(data.record_owner_user_id),
    sequence: integerLikeValue(data.seq),
  }
}

export function firstTextValue(source: Record<string, unknown>, keys: readonly string[]): string {
  for (const key of keys) {
    const value = stringValue(source[key]).trim()
    if (value !== '') return value
  }
  return ''
}

export function messageCopyLinkExtensionItemFromData(value: unknown): ArkmeMessageCopyLinkExtensionItem | undefined {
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

export function chatExtensionTreeItemFromData(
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

export interface ArkmeExtensionMediaProjection {
  extension: ArkmeMessageCopyLinkExtensionItem
  mediaRecord: Record<string, unknown>
}

export function extensionMediaRecord(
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

export function publicExtensionMediaRecord(value: unknown, recordUid: string): Record<string, unknown> {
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

export function chatExtensionMediaRecord(value: unknown, recordUid: string): Record<string, unknown> {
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

export function uploadedExtensionMediaRecord(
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

export function messageCopyLinkRecordContextFromData(data: Record<string, unknown>): ArkmeMessageCopyLinkRecordContext | undefined {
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

export function mergeMessageCopyLinkRecordContexts(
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

export function messageCopyLinkWorldTags(text: string): string[] {
  return [...text.matchAll(/#(\S+)/gu)]
    .map(match => match[1]?.trim() ?? '')
    .filter(tag => tag !== '')
}

export function messageCopyLinkRecordUidCandidates(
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

export function optionalString(value: unknown): string | undefined {
  const text = stringValue(value).trim()
  return text === '' ? undefined : text
}

export function parsedObject(value: unknown): Record<string, unknown> {
  if (typeof value !== 'string') return objectValue(value)
  const raw = value.trim()
  if (raw === '') return {}
  try { return objectValue(JSON.parse(raw)) }
  catch { return {} }
}

export function firstInteger(source: Record<string, unknown>, keys: readonly string[]): number {
  for (const key of keys) {
    const value = integerLikeValue(source[key])
    if (value > 0) return value
  }
  return 0
}

export function normalizedJoinDisplayName(value: unknown): string {
  const text = stringValue(value).replace(/[\u0000-\u001F\u007F]/g, ' ').replace(/\s+/g, ' ').trim()
  return text.length <= 128 ? text : text.slice(0, 128).trimEnd()
}

export function firstJoinDisplayName(source: Record<string, unknown>, keys: readonly string[]): string {
  for (const key of keys) {
    const value = normalizedJoinDisplayName(source[key])
    if (value !== '') return value
  }
  return ''
}

export interface ChatMemberDisplayNames {
  displayName: string
  memberName: string
  userName: string
  secondaryName: string
}

export interface ChatMemberMentionDisplayNames {
  mentionDisplayName: string
  mentionSecondaryName: string
}

export interface ChatMemberProjectionOptions {
  basicOnly?: boolean
  profiles?: Awaited<ReturnType<ProfileService['publicProfileSummariesByUserIds']>>
  includeViewerLabels: boolean
  includeHumanMentionRefs: boolean
  signal?: AbortSignal
}

export function isUsableChatMemberName(value: string, userId: RecordOwnerId): boolean {
  return value !== ''
    && value !== '成员'
    && value !== '群成员'
    && value !== `用户 ${String(userId)}`
}

export function firstUsableChatMemberName(values: readonly unknown[], userId: RecordOwnerId): string {
  return values
    .map(normalizedJoinDisplayName)
    .find(value => isUsableChatMemberName(value, userId)) ?? ''
}

export function resolveChatMemberDisplayNames(input: {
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

export function projectChatMemberDisplayNames(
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

export function projectChatMemberMentionDisplayNames(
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

export function normalizedJoinTimestamp(value: unknown): number {
  const raw = integerLikeValue(value)
  if (raw <= 0) return 0
  return raw < 100_000_000_000 ? raw * 1_000 : raw
}

export function rawMemberDisplayName(item: Record<string, unknown>): string {
  return firstJoinDisplayName(item, ['remark', 'display_name_snapshot', 'displayNameSnapshot', 'display_name', 'displayName'])
}

export interface ArkmeJoinEventProjectionOptions {
  viewerUserId: number
  memberRefForUserId(userId: number): Promise<string>
  eventIdForStableKey(stableKey: string): Promise<string>
}

export interface MutableJoinEventGroup {
  action: ArkmeConversationMemberJoinEvent['action']
  occurredAtMillis: number
  inviterUserId: number
  inviterDisplayName: string
  inviteesByUserId: Map<number, string>
}

export function memberJoinSource(extra: Record<string, unknown>) {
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

export function isAgentAuthoredChatSend(options: { representation?: TeamRepresentationSelection; sendAtMillis?: number; agentAuthored?: boolean }): boolean {
  return options.agentAuthored === true
}

export function normalizedAgentDisplayName(displayName: string | undefined): string | undefined {
  const normalized = displayName?.replace(/[\u0000-\u001F\u007F]/g, ' ').trim()
  if (normalized === undefined || normalized === '') return undefined
  return normalized.length <= 64 ? normalized : normalized.slice(0, 64).trimEnd()
}

export function agentSourceLabel(displayName: string): string {
  const normalized = normalizedAgentDisplayName(displayName) ?? 'Agent'
  return normalized + '代发'
}

export function isAgentCreationSource(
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

export function agentDisplayNameFromTimeline(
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

export function timelineAgentSource(
  relation: Record<string, unknown>,
  record: Record<string, unknown>,
  payload: Record<string, unknown>,
): ArkmeTimelineItem['agentSource'] | undefined {
  if (!isAgentCreationSource(relation, record, payload)) return undefined
  const displayName = agentDisplayNameFromTimeline(relation, record, payload)
  return { kind: 'agent', displayName, label: agentSourceLabel(displayName) }
}

export function selfTopicIdentityFromHomeFeed(raw: unknown): { topicUid: string; title: string } | undefined {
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

export function encodeOpaqueJson(value: unknown): string {
  return Buffer.from(JSON.stringify(value), 'utf8').toString('base64url')
}

export function decodeOpaqueJson(value: string): unknown {
  return JSON.parse(Buffer.from(value, 'base64url').toString('utf8')) as unknown
}

export function timelineSenderRelation(item: Record<string, unknown>): Record<string, unknown> {
  const relation = objectValue(item.relation)
  return { ...relation, record_uid: relation.record_uid ?? objectValue(objectValue(item.record).payload).record_uid }
}

export function timelineSender(relation: Record<string, unknown>) {
  return identifyTimelineSender({ recordUid: stringValue(relation.record_uid),
    actorKind: integerLikeValue(relation.sender_actor_kind), botUid: stringValue(relation.sender_bot_uid) })
}

export function timelineSenderIsBot(relation: Record<string, unknown>): boolean {
  return timelineSender(relation).kind === 'bot'
}

export function timelineSenderBotUid(relation: Record<string, unknown>): string {
  const sender = timelineSender(relation)
  return sender.kind === 'bot' ? sender.botUid : ''
}

export const CHAT_EXTENSION_PARENT_AUDIT_PENDING_RETRY_DELAY_MS = 400

export const CHAT_EXTENSION_PARENT_AUDIT_PENDING_ERROR_CODE = 'source-message-parent-audit-pending'

export const CHAT_EXTENSION_PARENT_AUDIT_PENDING_MESSAGE = '原消息正在审核中，请稍后重试'

export function isChatExtensionParentAuditPendingError(error: unknown): error is ArkmeUpstreamResponseError {
  if (!(error instanceof ArkmeUpstreamResponseError) || error.writeOutcomeUnknown === true) return false
  return error.code === 'arkme-code-2005'
    || stringValue(objectValue(error.responseData).reason).trim() === 'parent_audit_pending'
}

export function isChatExtensionParentNotFoundError(error: unknown): error is ArkmeUpstreamResponseError {
  if (!(error instanceof ArkmeUpstreamResponseError) || error.writeOutcomeUnknown === true) return false
  return error.code === 'arkme-code-2001'
    && stringValue(objectValue(error.responseData).reason).trim() === 'parent_not_found'
}

export function waitWithAbort(delayMs: number, signal?: AbortSignal): Promise<void> {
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



/** Bounded 1-retry short backoff when the sender replies to or opens extensions on their own audit-pending message. */
export async function withParentAuditPendingRetry<T>(host: Pick<ChatServiceCore, 'runtime'>, operation: (attempt: number) => Promise<T>, session: ArkmeSessionCredentials, signal?: AbortSignal): Promise<T> {
    try {
      return await operation(0)
    } catch (error) {
      if (!isChatExtensionParentAuditPendingError(error)) throw error
      await waitWithAbort(CHAT_EXTENSION_PARENT_AUDIT_PENDING_RETRY_DELAY_MS, signal)
      const active = await host.runtime.requireSession()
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

export function sourceChatPost<T>(host: Pick<ChatServiceCore, 'runtime'>, source:ArkmeSourceRefPayload, path:string, body:Record<string,unknown>, session?:ArkmeSessionCredentials, signal?:AbortSignal, options?:ArkmeRemoteRequestOptions & {refreshOnUnauthorized?:boolean}) {
    const request=source.groupDelegation?{...options,chatAccessRef:source.groupDelegation.accessRef,cacheMs:0,bypassCache:true}:options
    return host.runtime.authenticatedChatPost<T>(path,body,session,signal,...(request===undefined?[]:[request]))
  }

export function resolveDelegatedSendMode(source: Pick<ArkmeSourceRefPayload, 'groupDelegation'>, rawRep: Record<string, unknown> | undefined, speakAsPersonalFlag?: boolean): { useDelegation: boolean; speakAsPersonal: boolean; speakAsOtherTeam: boolean } {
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

export function sourceMessageCreation<T>(host: Pick<ChatServiceCore, 'runtime'>, source:Pick<ArkmeSourceRefPayload,'groupDelegation'>, path:Parameters<typeof postChatMessageCreation>[1], body:Record<string,unknown>, session?:ArkmeSessionCredentials, signal?:AbortSignal, options?:ArkmeRemoteRequestOptions & {speakAsPersonal?:boolean}) {
    const rawRep=body.representation===undefined?undefined:objectValue(body.representation)
    const { useDelegation, speakAsPersonal } = resolveDelegatedSendMode(source, rawRep, options?.speakAsPersonal)
    const representation=useDelegation?bindGroupSourceRepresentation(source,rawRep):rawRep
    const baseOptions=options===undefined?undefined:(()=>{const {speakAsPersonal:_ignore,...rest}=options;return rest})()
    const request=source.groupDelegation
      ? {
          ...baseOptions,
          ...(useDelegation || speakAsPersonal ? { chatAccessRef: source.groupDelegation.accessRef } : {}),
          ...(speakAsPersonal ? { extraHeaders: { ...(baseOptions?.extraHeaders ?? {}), 'X-Chat-Send-Identity': 'personal' } } : {}),
          trackWriteOutcome: true,
        }
      : baseOptions
    const payload=useDelegation
      ? {...body,representation}
      : speakAsPersonal
        ? {...body,send_identity:'personal'}
        : body
    const send = () => postChatMessageCreation<T>(host.runtime,path,payload,session,signal,request)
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

export const RETROACTIVE_PURGE_REF_PREFIX = 'arkme-retroactive-purge-v1'
export const MODERATION_LOG_CURSOR_PREFIX = 'arkme-moderation-log-cursor-v1'

export interface ArkmeRetroactivePurgeRefPayload {
  version: 1
  userId: number
  chatSessionUid: string
  targetUserId: number
  sourceOperationUid: string
}

export interface ArkmeModerationLogCursorPayload {
  version: 1
  userId: number
  chatSessionUid: string
  cursor: string
}

export function normalizePurgeStatus(value: unknown): import('../../types.js').ArkmeGroupModerationPurgeStatus {
  const status = stringValue(value).trim()
  return status === 'completed' || status === 'purging' || status === 'none' ? status : 'none'
}
