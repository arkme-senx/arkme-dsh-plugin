import { projectTeamForward } from './team-forward-presentation.js'
import type { ArkmeForwardRecordsPreview, ArkmeForwardRecordPreviewItem, ArkmeForwardTranscriptSegment } from './types.js'
import type { ArkmeChatMediaSource, MediaService } from './services/media-service.js'
import type { ProfileService } from './services/profile-service.js'
import { objectValue, stringValue } from './services/service.js'
import { arkmeRecordTextFormat } from './markdown.js'
import { remapLongArticleAssets } from './long-article-content.js'
import { projectForwardRecordingSegment } from './recording-forward-presentation.js'
import { recordOwnerId, type RecordOwnerId } from './record-owner-id.js'

function numberValue(value: unknown): number {
  return typeof value === 'number' && Number.isFinite(value) ? value : 0
}

function firstPositiveOwnerId(...candidates: unknown[]): RecordOwnerId {
  for (const candidate of candidates) {
    const resolved = recordOwnerId(candidate)
    if (resolved !== 0) return resolved
  }
  return 0
}

function listValue(value: unknown): unknown[] {
  return Array.isArray(value) ? value : []
}

export interface ForwardChatContext {
  readonly chatSessionUid: string
  readonly relationUid: string
  readonly recordOwnerUserId?: RecordOwnerId
}

export async function projectForwardRecordsWithAvatars(
  contentPayload: Record<string, unknown>, viewerUserId: number, fallbackCreatedAtMillis: number,
  media: Pick<MediaService, 'forwardContentBlocks'> & Partial<Pick<MediaService, 'issueForwardContextRef'>>, profile: Pick<ProfileService, 'sealProfileImageRef'>, source?: ArkmeChatMediaSource,
  forwardChatContext?: ForwardChatContext,
): Promise<ArkmeForwardRecordsPreview | undefined> {
  const senders = new Map<number, ArkmeForwardRecordPreviewItem[]>()
  const preview = projectForwardRecordsPreview(contentPayload, viewerUserId, fallbackCreatedAtMillis, media,
    (item, userId) => {
      const items = senders.get(userId) ?? []
      items.push(item)
      senders.set(userId, items)
    }, source, forwardChatContext)
  for (const [userId, items] of senders) {
    const avatarRef = await profile.sealProfileImageRef(viewerUserId, userId)
    for (const item of items) item.avatarRef = avatarRef
  }
  return preview
}

/** Project the stored snapshot only; reading a forward never reopens its original sources. */
export function projectForwardRecordsPreview(
  contentPayload: Record<string, unknown>,
  viewerUserId: number,
  fallbackCreatedAtMillis: number,
  media: Pick<MediaService, 'forwardContentBlocks'> & Partial<Pick<MediaService, 'issueForwardContextRef'>>,
  onSender?: (item: ArkmeForwardRecordPreviewItem, userId: number) => void,
  source?: ArkmeChatMediaSource,
  forwardChatContext?: ForwardChatContext,
): ArkmeForwardRecordsPreview | undefined {
  const nested = objectValue(contentPayload.forward_records ?? contentPayload.forwardRecords)
  const payload = Object.keys(nested).length > 0 ? nested : contentPayload
  if (payload.source_type === 'team_message') {
    return projectTeamForward({ forward_records: payload },
      (files, longArticle) => media.forwardContentBlocks(files, viewerUserId, { longArticle, source }))
  }
  if (stringValue(payload.render_kind ?? payload.renderKind).trim() !== 'forward_records') return undefined
  const topForwardId = stringValue(payload.forward_id ?? payload.forwardId).trim()

  let remainingItems = 100
  let remainingSegments = 2_000
  const epochMillis = (value: unknown): number => {
    const time = numberValue(value)
    return Number.isFinite(time) && time > 0 && time < 8.64e15
      ? Math.trunc(time < 1e12 ? time * 1000 : time) : 0
  }
  const projectCard = (node: Record<string, unknown>, depth: number, fallbackAt: number, fallbackTitle = '转发快记', teamSnapshot = false): ArkmeForwardRecordsPreview => {
    const projectedItems: ArkmeForwardRecordPreviewItem[] = []
    const values = listValue(node.items)
    let truncated = values.length > 100 || depth > 4
    const createdAtMillis = epochMillis(node.created_at ?? node.createdAt) || epochMillis(fallbackAt)
    const ownerBlind = teamSnapshot || (node.source_type ?? node.sourceType) === 'team_message'
    const sorted = (depth <= 4 ? values.slice(0, 100) : []).map((value, index) => ({ value, index, order: numberValue(objectValue(value).item_order) }))
      .sort((left, right) => (left.order || left.index) - (right.order || right.index))
    for (const entry of sorted) {
      if (remainingItems === 0) { truncated = true; break }
      remainingItems--
      const item = objectValue(entry.value)
      const nestedForward = objectValue(item.forward_records ?? item.forwardRecords)
      const isForward = stringValue(nestedForward.render_kind ?? nestedForward.renderKind).trim() === 'forward_records'
        || Array.isArray(nestedForward.items)
      const sourceTypeValue = stringValue(item.source_type ?? item.sourceType ?? node.source_type ?? node.sourceType ?? payload.source_type ?? payload.sourceType)
      const rawType = sourceTypeValue === 'quick_records'
        ? stringValue(item.source_chat_session_uid ?? item.sourceChatSessionUid).trim() ? 'chat_record' : 'record'
        : sourceTypeValue
      const sourceSender = item.source_sender_user_id ?? item.sourceSenderUserId
      const isDeepSeekReply = rawType === 'agent'
        && numberValue(sourceSender) === 0 && stringValue(item.source_avatar_kind ?? item.sourceAvatarKind) === 'deepseek'
      // Chat omits the zero AI speaker ID; content ownership must not turn that reply into a human speaker.
      const isCodexReply=rawType==='codex'&&numberValue(sourceSender)===0
      const senderUserId = ownerBlind || rawType === 'team_message' || isDeepSeekReply || isCodexReply ? 0 : numberValue(sourceSender ?? item.owner_id ?? item.ownerId)
      const senderName = isCodexReply?'Codex':isDeepSeekReply ? 'DeepSeek Harness' : stringValue(
        item.owner_name ?? item.ownerName ?? item.source_display_name ?? item.sourceDisplayName,
      ).trim() || 'Arkme用户'
      const title = stringValue(item.title).trim()
      const sendAtMillis = epochMillis(item.send_at ?? item.sendAt)
      if (isForward) {
        const row: ArkmeForwardRecordPreviewItem = {
          senderName, sendAtMillis, title, textContent: '',
          forwardRecords: projectCard(nestedForward, depth + 1, sendAtMillis || createdAtMillis, title || '转发快记', ownerBlind),
        }
        projectedItems.push(row)
        if (senderUserId > 0) onSender?.(row, senderUserId)
        continue
      }
      // Agent forward snapshots use render_format; ordinary Record text_format has a separate contract.
      const textFormat = (rawType === 'agent'||rawType==='codex')
        && stringValue(item.render_format ?? item.renderFormat) === 'markdown' ? 'markdown' : arkmeRecordTextFormat(item)
      const rawText = stringValue(item.text ?? item.text_preview ?? item.textPreview)
      let textContent = textFormat === 'markdown' ? rawText : rawText.trim()
      const displayKind = numberValue(item.display_kind ?? item.displayKind)
      const sourceType: ArkmeForwardRecordPreviewItem['sourceType'] =
        rawType === 'record' || rawType === 'chat_record' || rawType === 'long_recording_segments'
          || rawType === 'agent' || rawType === 'codex' || rawType === 'ai_letter' ? rawType : 'unknown'
      const files = listValue(item.files)
      const longArticle = displayKind === 1
      const contentBlocks = media.forwardContentBlocks(files, viewerUserId, { longArticle, source })
      if (longArticle && textFormat === 'markdown') {
        const aliases = new Map(files.map((value, index) => [`arkme-asset:${stringValue(objectValue(value).file_asset_uid)}`, `arkme-asset:media-${index}`]))
        textContent = remapLongArticleAssets(textContent, aliases)
      }
      const call = objectValue(item.call_record_snapshot ?? item.callRecordSnapshot)
      const recordingSegments = listValue(item.long_recording_segments ?? item.longRecordingSegments)
      const rawSegments = recordingSegments.length > 0 ? recordingSegments : listValue(call.transcript_segments ?? call.transcriptSegments)
      const segmentValues = rawSegments.slice(0, Math.min(500, remainingSegments))
      remainingSegments -= segmentValues.length
      const segments: ArkmeForwardTranscriptSegment[] = segmentValues.map(value => {
        if (recordingSegments.length > 0) return projectForwardRecordingSegment(value, senderName)
        const segment = objectValue(value)
        const offset = (value: unknown) => Math.max(0, Math.trunc(numberValue(value)))
        const startMillis = offset(segment.start_millis ?? segment.startMillis ?? segment.start_ms ?? segment.startMs)
        const endMillis = Math.max(startMillis, offset(segment.end_millis ?? segment.endMillis ?? segment.end_ms ?? segment.endMs))
        const speakerNumber = offset(segment.speaker_number ?? segment.speakerNumber)
        const speakerName = stringValue(segment.speaker_label ?? segment.speakerLabel ?? segment.speaker_name ?? segment.speakerName).trim()
          || (speakerNumber > 0 ? `说话人 ${String(speakerNumber)}` : senderName)
        const audioUrl = stringValue(segment.audio_url ?? segment.audioUrl).trim()
        const segmentMedia = audioUrl === '' ? [] : media.forwardContentBlocks([{
          type: 2, name: '通话片段', mime_type: 'audio/wav', download_url: audioUrl,
          duration_sec: (endMillis - startMillis) / 1000,
        }], viewerUserId, { source })
        return {
          speakerName, textContent: stringValue(segment.text ?? segment.text_content ?? segment.textContent), startMillis, endMillis,
          ...(segmentMedia.length === 0 ? {} : { contentBlocks: segmentMedia }),
          ...(audioUrl !== '' && segmentMedia.length === 0 ? { mediaUnavailable: true as const } : {}),
        }
      })
      const imageCount = Math.max(0, Math.trunc(numberValue(item.image_count ?? item.imageCount)))
      const voiceCount = Math.max(0, Math.trunc(numberValue(item.voice_count ?? item.voiceCount)))
      const fileCount = Math.max(0, Math.trunc(numberValue(item.file_count ?? item.fileCount)))
      const fileName = listValue(item.file_names ?? item.fileNames)
        .map(value => stringValue(value).trim()).find(value => value !== '')
      const contentLabel = imageCount > 0
        ? imageCount > 1 ? `[${String(imageCount)}张图片]` : '[图片]'
        : voiceCount > 0 ? '[语音]'
          : fileCount > 0 ? fileName === undefined ? '[文件]' : `[文件] ${fileName}`
            : stringValue(item.availability).trim() !== '' ? '原快记暂不可查看' : undefined
      const sourceTeam=objectValue(item.source_representation),originTeam=objectValue(item.origin_representation)
      // Align exact owner fallback precedence with jotmo-chat/internal/chat/forward_media.go:379
      // (item.owner_id > item.source_sender_user_id > outer relation record_owner_user_id), skipping explicit 0
      // and preserving stringified int64 IDs.
      const resolvedOwnerUserId = firstPositiveOwnerId(
        item.owner_id,
        item.ownerId,
        sourceSender,
        source?.recordOwnerUserId,
        forwardChatContext?.recordOwnerUserId,
      )
      const containsAssetLink = textContent.includes('#arkme_asset=') || textContent.includes('/asset/v1.')
        || title.includes('#arkme_asset=') || title.includes('/asset/v1.')
      const chatCtx = source ?? forwardChatContext
      const assetForwardContextRef = containsAssetLink
        && !ownerBlind
        && chatCtx !== undefined
        && chatCtx.chatSessionUid !== ''
        && chatCtx.relationUid !== ''
        && topForwardId !== ''
        && resolvedOwnerUserId !== 0
        ? media.issueForwardContextRef?.(viewerUserId, {
            chatSessionUid: chatCtx.chatSessionUid,
            relationUid: chatCtx.relationUid,
            forwardId: topForwardId,
            ownerUserId: resolvedOwnerUserId,
          })
        : undefined
      projectedItems.push({
        senderName,
        ...(stringValue(sourceTeam.name)&&stringValue(sourceTeam.jotmo_id)?{sourceTeam:{name:stringValue(sourceTeam.name),jotmoId:stringValue(sourceTeam.jotmo_id)}}:{}),
        ...(stringValue(originTeam.name)&&stringValue(originTeam.jotmo_id)?{originTeam:{name:stringValue(originTeam.name),jotmoId:stringValue(originTeam.jotmo_id)}}:{}),
        ...(isDeepSeekReply ? { avatarKind: 'deepseek' as const } : {}),
        // Only a resolved other account gets an actionable identity; the
        // viewer's own id and unresolved senders stay off the wire.
        ...(senderUserId > 0 && senderUserId !== viewerUserId ? { senderUserId } : {}),
        ...(assetForwardContextRef === undefined ? {} : { assetForwardContextRef }),
        sendAtMillis: recordingSegments.length > 0 ? numberValue(item.send_at ?? item.sendAt) : sendAtMillis,
        title,
        textContent,
        textFormat,
        displayKind,
        sourceType,
        templateKind: numberValue(item.template_kind ?? item.templateKind),
        ...(contentBlocks.length === 0 ? {} : { contentBlocks }),
        ...(files.length > contentBlocks.length ? { mediaUnavailable: true } : {}),
        ...(segments.length === 0 ? {} : { segments }),
        ...(recordingSegments.length === 0 ? {} : { segmentCount: recordingSegments.length }),
        ...(segmentValues.length < rawSegments.length || (!longArticle && files.length > 32) ? { truncated: true } : {}),
        ...(contentLabel === undefined ? {} : { contentLabel }),
      })
      if (senderUserId > 0) onSender?.(projectedItems[projectedItems.length - 1]!, senderUserId)
    }
    return {
      title: stringValue(node.title).trim() || fallbackTitle,
      createdAtMillis,
      summaryLines: listValue(node.summary_lines ?? node.summaryLines).map(value => stringValue(value).trim()).filter(Boolean),
      items: projectedItems,
      ...(truncated ? { truncated: true } : {}),
    }
  }
  return projectCard(payload, 0, fallbackCreatedAtMillis)
}
